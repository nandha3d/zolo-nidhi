import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, NidhiReleaseManifest } from '@prisma/client';
import { nidhiPostingMatrixHash, type NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import type { NidhiPolicyActor } from '../policyStore';
import { formatIndiaBusinessDate, resolveEffectivePolicyContextInTx } from '../regulatory/effectiveContext';
import { resolveNidhiStaffAuthoritiesInTx } from '../authority';
import { NIDHI_APP_TYPE } from '../edition';
import { COMPANY_PRODUCT_POLICY_FLAG } from '../companyPolicyFlag';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const reference = z.string().trim().min(1).max(191);
const releaseScope = z.object({
  channel:z.literal('MANUAL_BANK'),
  commands:z.array(reference).min(1),
  matrix:z.object({version:reference,accounts:z.record(reference,reference)}).strict(),
  matrixHash:digest,
  overrideInstruments:z.array(z.object({overrideId:reference,overrideDigest:digest,
    instrumentId:reference,instrumentDigest:digest,opinionDigest:digest}).strict()),
}).strict();
type Scope = z.output<typeof releaseScope>;
type Context = { actor:Actor; command:string; reviewer:'maker'|'checker'|null; date:string; releaseId:string;
  scope:Scope; matrix:NidhiPostingMatrix; policyId:string };
const context = new AsyncLocalStorage<Context>();
export const bankSession = () => context.getStore();
const refuse = () => { throw Error('NIDHI_MANUAL_RELEASE_REQUIRED'); };

export function verifyBankRuntime(env:NodeJS.ProcessEnv, actor:Actor) {
  if (env.NODE_ENV !== 'production' || env.NIDHI_ENVIRONMENT !== 'production' ||
      env.DEPLOYMENT_EDITION !== 'ZOLOFUND' || env.NIDHI_CUSTOMER_WORKSPACE || env.NIDHI_ORIGIN || env.NIDHI_TENANT_ID ||
      env.NIDHI_PRODUCTION_FINANCIAL_EXECUTION !== 'true' || env.NIDHI_MANUAL_BANK_OPERATIONS !== 'true' ||
      env.NIDHI_EMERGENCY_FINANCIAL_STOP !== 'false' || env.NIDHI_RELEASE_APPROVED !== 'true' ||
      !env.NIDHI_RELEASE_AUTHORIZATION_TOKEN?.trim() || !env.NIDHI_MANUAL_RELEASE_ID ||
      !env.NIDHI_BUILD_SHA || !env.NIDHI_MIGRATION_VERSION || !env.NIDHI_POLICY_ADMIN_TENANT_ID ||
      env.NIDHI_POLICY_ADMIN_TENANT_ID !== actor.tenantId || actor.appType !== NIDHI_APP_TYPE || !actor.branchId ||
      !['admin','superadmin'].includes(actor.role) || env.NIDHI_INTERNAL_PRODUCTS_BRANCH ||
      env.NIDHI_POLICY_MAKER_ID || env.NIDHI_POLICY_CHECKER_ID || env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 ||
      env.NIDHI_LIVE_PAYMENT_GATEWAY_KEY || env.NIDHI_LIVE_WEBHOOK_SIGNING_SECRET || env.NIDHI_LIVE_BANK_ADAPTER_SECRET ||
      !env.DATABASE_URL || env.DATABASE_URL !== env.NIDHI_PROD_DATABASE_URL) return refuse();
  const db = new URL(env.DATABASE_URL);
  if (db.protocol !== 'mysql:' || !db.pathname.slice(1) || /sandbox|demo|test|training/i.test(decodeURIComponent(db.pathname))) return refuse();
}

export function manualReleaseDigest(row:NidhiReleaseManifest) {
  // Stable across JSON key ordering and database timezone serialization.
  const canonical = (value:unknown):unknown => Array.isArray(value) ? value.map(canonical) :
    value instanceof Date ? value.toISOString() : value && typeof value==='object'
      ? Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)])) : value;
  const {digest:ignored,createdAt,updatedAt,...bound}=row;
  void ignored; void createdAt; void updatedAt;
  return createHash('sha256').update(JSON.stringify(canonical(bound))).digest('hex');
}

export function verifyBankManifest(row:NidhiReleaseManifest,command:string,env:NodeJS.ProcessEnv,now:Date) {
  const result = releaseScope.safeParse(row.enabledScopeJson);
  if (row.hostedParityStatus!=='VERIFIED' || row.environment !== 'PRODUCTION' || !row.productionAuthorized || row.status !== 'APPROVED_SCOPED' ||
      row.id !== env.NIDHI_MANUAL_RELEASE_ID || row.revokedAt || !row.approvedAt || !row.submittedAt ||
      row.approvedAt > now || row.submittedAt > row.approvedAt || !row.expiresAt || row.expiresAt <= now ||
      !row.approvedById || !row.submittedById || row.approvedById === row.submittedById ||
      row.buildSha !== env.NIDHI_BUILD_SHA || row.migrationVersion !== env.NIDHI_MIGRATION_VERSION ||
      !digest.safeParse(row.digest).success || row.digest !== env.NIDHI_MANUAL_RELEASE_DIGEST || row.digest !== manualReleaseDigest(row) ||
      !Array.isArray(row.excludedScopeJson) || row.excludedScopeJson.includes(command) ||
      !result.success || result.data.matrixHash!==nidhiPostingMatrixHash(result.data.matrix as NidhiPostingMatrix) || !result.data.commands.includes(command) || /sandbox|synthetic/i.test(result.data.matrix.version)) return refuse();
  const qa = z.object({openCriticalDefects:z.literal(0),mandatoryCriteriaPassed:z.literal(true),
    exactBuildAccepted:z.literal(true),manualBankCertified:z.literal(true),evidenceHash:digest}).safeParse(row.qaSummaryJson);
  const rec = z.object({reconciliationReady:z.literal(true),accountingConfigured:z.literal(true),evidenceHash:digest}).safeParse(row.reconciliationSummaryJson);
  if (!qa.success || !rec.success || !env.NIDHI_RELEASE_AUTHORIZATION_TOKEN ||
      createHash('sha256').update(env.NIDHI_RELEASE_AUTHORIZATION_TOKEN).digest('hex') !==
      z.object({authorizationHash:digest}).safeParse(row.upstreamSnapshotsJson).data?.authorizationHash) return refuse();
  return result.data;
}

const releaseTime=z.iso.datetime().transform(v=>new Date(v));
export const releaseFile=z.object({
  id:reference,tenantId:reference,appType:reference,branchId:reference,manifestCode:reference,
  revision:z.number().int().positive(),environment:z.literal('PRODUCTION'),buildSha:reference,
  migrationVersion:reference,hostedParityStatus:z.literal('VERIFIED'),enabledScopeJson:releaseScope,
  excludedScopeJson:z.array(reference),upstreamSnapshotsJson:z.object({authorizationHash:digest}).strict(),
  qaSummaryJson:z.record(z.string(),z.json()),reconciliationSummaryJson:z.record(z.string(),z.json()),
  digest,status:z.literal('APPROVED_SCOPED'),productionAuthorized:z.literal(true),
  submittedById:reference,approvedById:reference,submittedAt:releaseTime,approvedAt:releaseTime,
  revokedAt:z.null(),revokedById:z.null(),revokedReason:z.null(),expiresAt:releaseTime,
  createdAt:releaseTime,updatedAt:releaseTime,
}).strict();

export function verifyReleaseSignatures(hash:string, signatures:unknown, env:NodeJS.ProcessEnv) {
  const pair=z.tuple([reference,reference]).parse(signatures);
  const keys=[env.NIDHI_RELEASE_SUBMITTER_KEY,env.NIDHI_RELEASE_APPROVER_KEY].map((encoded,i)=>{
    if (!encoded) return refuse();
    const key=createPublicKey({key:Buffer.from(encoded,'base64'),format:'der',type:'spki'});
    if (key.asymmetricKeyType!=='ed25519' || !verify(null,Buffer.from(hash),key,Buffer.from(pair[i],'base64'))) return refuse();
    return key;
  });
  if (keys[0].equals(keys[1])) return refuse();
}

export async function readBankRelease(tx:Tx, actor:Actor, command:string) {
  const env = process.env;
  verifyBankRuntime(env,actor);
  const {tenantId,appType,branchId}=actor;
  const now = new Date();
  const date = formatIndiaBusinessDate(now);
  if (!env.NIDHI_MANUAL_RELEASE_FILE) return refuse();
  const {row,signatures}=z.object({row:releaseFile,signatures:z.array(reference)}).strict()
    .parse(JSON.parse(await readFile(env.NIDHI_MANUAL_RELEASE_FILE,'utf8')));
  if (row.tenantId!==tenantId || row.branchId!==branchId || row.appType!==appType) return refuse();
  verifyReleaseSignatures(row.digest,signatures,env);
  const scope = verifyBankManifest(row,command,env,now);
  const enabled = await tx.appSetting.findUnique({where:{tenantId_key:{tenantId,key:COMPANY_PRODUCT_POLICY_FLAG}}});
  if (enabled?.value !== '1') return refuse();
  const current = await resolveEffectivePolicyContextInTx(tx,actor,{valueDate:date,mode:'PROFESSIONAL'});
  if (!current.policy || current.operationalEligibility !== 'ELIGIBLE_PROFESSIONAL' ||
      current.policy.isSyntheticTraining || current.reasonCodes.includes('SOURCE_ARCHIVE_PENDING') ||
      !current.applicabilityProfile || current.applicabilityProfile.operatingStatus !== 'OPERATING') return refuse();
  const profile = await tx.nidhiCompanyApplicabilityProfile.findFirst({where:{tenantId,appType,
    id:current.applicabilityProfile.id,isSyntheticTraining:false,approvedAt:{lte:now}}});
  if (!profile?.checkerId || profile.makerId === profile.checkerId) return refuse();
  const {reviewerRole,activeGrants}=await resolveNidhiStaffAuthoritiesInTx(tx,actor,now);
  if (command==='signOffClosure' || (command==='inspectWorkflow' && !reviewerRole)) {
    if (!activeGrants.some(g=>g.role==='management_authority' || g.role==='branch_manager')) return refuse();
  } else if (!reviewerRole || !activeGrants.some(g=>g.role===reviewerRole)) return refuse();
  return { actor,command,scope,reviewer:reviewerRole,date,releaseId:row.id,
    matrix:scope.matrix as NidhiPostingMatrix,policyId:current.policy.id };
}

export async function runBankOperation<T>(tx:Tx,actor:Actor,command:string,run:()=>Promise<T>) {
  const session=await readBankRelease(tx,actor,command);
  return context.run(session,run);
}

export function sameBankScope(actor:Pick<Actor,'tenantId'|'appType'|'branchId'>) {
  const active=bankSession()?.actor;
  return !!active && actor.tenantId===active.tenantId && actor.appType===active.appType && actor.branchId===active.branchId;
}

export async function recheckBankOperation(tx:Tx,actor:Actor) {
  const active=bankSession();
  if (!active || !sameBankScope(actor)) return refuse();
  // The Checker recomputes the stored Maker's intent during independent review.
  if (actor.userId!==active.actor.userId && active.command!=='reviewWorkflow') return refuse();
  const current=await readBankRelease(tx,active.actor,active.command);
  if (current.releaseId!==active.releaseId || current.date!==active.date || current.policyId!==active.policyId ||
      current.reviewer!==active.reviewer || JSON.stringify(current.scope)!==JSON.stringify(active.scope)) return refuse();
}

export async function verifyManualBankLine(tx:Tx,actor:Actor,lineId:string) {
  const active=bankSession();
  if (!active) return;
  const {tenantId,appType,branchId}=actor;
  const line=await tx.bankStatementLine.findFirstOrThrow({where:{id:lineId,
    statement:{bankAccount:{tenantId,appType,branchId,isActive:true}}},include:{statement:true}});
  const proof=await tx.nidhiEncryptedEvidence.findFirst({where:{tenantId,appType,branchId,category:'DOCUMENT',
    mimeType:'application/pdf',subjectRef:line.statement.bankAccountId,checksumSha256:line.statement.fileHash??'',
    uploadedById:line.statement.importedById},select:{id:true}});
  if (!proof || line.statement.fileFormat!=='pdf' || line.statement.importedById===actor.userId || !line.reference?.trim() ||
      !digest.safeParse(line.statement.fileHash).success || /sandbox|synthetic|virtual/i.test(line.statement.fileFormat) ||
      /sandbox|synthetic|virtual/i.test(line.statement.fileName) ||
      await tx.bankStatementLine.count({where:{reference:line.reference,
        statement:{bankAccountId:line.statement.bankAccountId}}})!==1) throw Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
}

/** Each exception is bound to the release, its reviewed legal instrument and an archived opinion. */
export async function requireLiveInstruments(tx:Tx, ids:string[]) {
  const session=bankSession();
  if (!session || !ids.length) return;
  const {tenantId,appType,branchId}=session.actor;
  const deny=()=>{throw Error('NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE')};
  const setting=await tx.appSetting.findUnique({where:{tenantId_key:{tenantId,key:'nidhi_fd_v2_verified_closure_overrides'}}});
  if (setting?.value!=='1') return deny();
  if (ids.length!==4 || new Set(ids).size!==4) return deny();
  for (const id of ids) {
    const pins=session.scope.overrideInstruments.filter(pin=>pin.overrideId===id);
    const pin=pins[0];
    if (pins.length!==1) return deny();
    const row=await tx.nidhiStatutoryOverride.findFirst({where:{
      id,tenantId,appType,canonicalDigest:pin.overrideDigest,workflowStatus:'ACTIVE',
      complianceStatus:'VERIFIED_STATUTORY_EXCEPTION',liveTransactionEligible:true,revokedAt:null,
      OR:[{branchId},{branchId:null}],
    }});
    if (!row?.legalRegulatoryBasis?.trim() || !row.activatedAt || !row.approvedAt || row.activatedAt>new Date() || row.approvedAt>new Date() ||
        !row.companyAuthorityApproverId || !row.checkerApproverId ||
        new Set([row.initiatorId,row.companyAuthorityApproverId,row.checkerApproverId]).size!==3 ||
        row.effectiveFrom.toISOString().slice(0,10)>session.date ||
        (row.effectiveTo && row.effectiveTo.toISOString().slice(0,10)<=session.date)) return deny();
    const reviews=z.array(z.object({discipline:z.string(),registrationNo:z.string().nullable(),
      decision:z.string(),opinionSupportsLegality:z.boolean(),evidenceHash:z.string().nullable()})).safeParse(row.professionalReviewsJson);
    if (!reviews.success || !reviews.data.filter(r=>['CS','LEGAL'].includes(r.discipline)).slice(-1).some(r=>['CS','LEGAL'].includes(r.discipline) && r.decision==='APPROVED' &&
        r.opinionSupportsLegality && r.registrationNo?.trim() && !/synth|demo|test/i.test(r.registrationNo) &&
        r.evidenceHash===pin.opinionDigest)) return deny();
    const instrument=await tx.nidhiRegulatorySourceArtifact.findFirst({where:{id:pin.instrumentId,tenantId,appType,
      checksumSha256:pin.instrumentDigest,verificationState:'ARCHIVED_BYTES_VERIFIED',reviewState:'PROFESSIONALLY_REVIEWED'}});
    const opinion=await tx.nidhiEncryptedEvidence.findFirst({where:{tenantId,appType,branchId,checksumSha256:pin.opinionDigest}});
    if (!instrument?.reviewerId || instrument.reviewerId===instrument.curatorId || !opinion ||
        /synthetic|sandbox|fixture/i.test(instrument.sourceCode)) return deny();
  }
}
