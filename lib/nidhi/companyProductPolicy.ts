import { Prisma, type NidhiCompanyProductPolicy } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { COMPANY_PRODUCT_POLICY_FLAG } from './companyPolicyFlag';
import { resolveNidhiStaffAuthoritiesInTx } from './authority';
import { formatIndiaBusinessDate } from './regulatory/effectiveContext';
import { STARTER_STATUTORY_CLAUSES } from './regulatory/clauseCatalogue';
import { resolveReviewedFinancialClause } from './regulatory/financialClause';
import { depositMonths, depositRate, type NidhiDepositTerms } from './deposits/terms';
import { NIDHI_APP_TYPE } from './edition';
import type { NidhiPolicyActor } from './policyStore';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;
const product = z.enum(['FD', 'RD', 'LOAN']);
type Product = z.infer<typeof product>;
const months = depositMonths;
const note = z.string().trim().min(1).max(500);
export const proposal = z.object({
  action: z.literal('SUBMIT'), product, maximumRate: depositRate,
  minimumMonths: months, maximumMonths: months, reason: note,
}).strict().refine(v => v.maximumMonths >= v.minimumMonths);
const decision = z.object({
  action: z.enum(['ENDORSE','APPROVE','REJECT']), id: z.string().min(1).max(128),
  stage: z.enum(['MANAGEMENT','CHECKER']), reason: note,
}).strict();
const command = z.union([proposal, decision]);

function scope({ tenantId, appType, branchId }: Actor) {
  if (!tenantId || !branchId || appType !== NIDHI_APP_TYPE) throw Error('NIDHI_POLICY_AUTHORITY_DENIED');
  return { tenantId, appType, branchId };
}

export async function companyPolicyEnabled(tx: Tx, tenantId: string) {
  const flag = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: COMPANY_PRODUCT_POLICY_FLAG } }, select: { value: true },
  });
  return flag?.value === '1';
}

async function roles(tx: Tx, actor: Actor) {
  if (!['admin','superadmin'].includes(actor.role)) return { maker:false,management:false,checker:false };
  const { activeGrants, reviewerRole } = await resolveNidhiStaffAuthoritiesInTx(tx, actor);
  const grants = activeGrants.map(g => g.role);
  return { maker: reviewerRole === 'maker' && grants.includes('maker'), management: grants.includes('management_authority'),
    checker: reviewerRole === 'checker' && grants.includes('checker') };
}

export function canReview(row: Pick<NidhiCompanyProductPolicy,'makerId'|'managementId'|'stage'>,
  userId: string, rights: Awaited<ReturnType<typeof roles>>) {
  if (row.makerId === userId || row.managementId === userId) return false;
  return row.stage === 'MANAGEMENT' ? rights.management : row.stage === 'CHECKER' && rights.checker;
}

// The catalogue identifies the handler only. Every parameter and source must be professionally reviewed.
async function basis(tx: Tx, actor: Actor, kind: Product, date: string, policyId: string | null = null) {
  const loan = kind === 'LOAN';
  const handlers = loan ? ['E06_LOAN_INTEREST_SPREAD_EQUALITY'] :
    ['D07_DEPOSIT_PRODUCT_TENURE', 'D09_FD_RD_RATE_CEILING', 'D10_PREMATURE_CLOSURE_DEATH_CLAIM'];
  const clauses = [];
  for (const handlerKey of handlers) {
    const clause = STARTER_STATUTORY_CLAUSES.find(c => c.handlerKey === handlerKey);
    if (!clause) return null;
    const reviewed = await resolveReviewedFinancialClause(tx, actor, date, policyId, {
      clauseCode: clause.clauseCode, handlerKey, command: loan ? 'sanctionSecuredLoan' : 'publishDepositProduct',
    });
    if (!reviewed) return null;
    const { evidence } = reviewed;
    const first = clauses[0];
    if (first && (first.bundleId !== evidence.bundleId || first.profileId !== evidence.profileId ||
      first.policyDigest !== evidence.policyDigest)) return null;
    clauses.push({ ...evidence, clauseCode: clause.clauseCode });
  }
  return { clauses };
}

export async function companyPolicyQueue(tx: Tx, actor: Actor, now = new Date()) {
  const where = scope(actor);
  if (!await companyPolicyEnabled(tx, actor.tenantId)) return null;
  const rights = await roles(tx, actor);
  if (!rights.maker && !rights.management && !rights.checker) return null;
  const rows = await tx.nidhiCompanyProductPolicy.findMany({ where, orderBy: { submittedAt: 'desc' } });
  const people = await tx.user.findMany({ where: { ...where, id: { in: rows.flatMap(r =>
    [r.makerId, r.managementId, r.checkerId].filter((id): id is string => !!id)) } }, select: { id:true, username:true } });
  const names = new Map(people.map(p => [p.id,p.username]));
  const date = formatIndiaBusinessDate(now);
  const fd = await basis(tx, actor, 'FD', date);
  const evidence = { FD: fd, RD: fd, LOAN: await basis(tx, actor, 'LOAN', date) };
  return {
    products: product.options.map(kind => ({
      kind, clause: evidence[kind]?.clauses.map(c => c.clauseCode).join(' · '),
      source: evidence[kind]?.clauses.map(c => c.sourceDigest).join(' · '),
      submit: rights.maker && !!evidence[kind] && !rows.some(r => r.product === kind && ['MANAGEMENT','CHECKER'].includes(r.stage)),
    })),
    rows: rows.map(r => {
      const kind = product.parse(r.product);
      return { id: r.id, kind, revision: r.revision, stage:r.stage,
        maximumRate:r.maximumRate.toFixed(6), minimumMonths:r.minimumMonths, maximumMonths:r.maximumMonths,
        reason:r.reason, reviewNote:r.reviewNote, review:canReview(r,actor.userId,rights),
        people:[r.makerId,r.managementId,r.checkerId].map(id => id && names.get(id)).filter(Boolean),
        current:!!evidence[kind] && isDeepStrictEqual(evidence[kind],r.evidence) };
    }),
  };
}

export async function changeCompanyPolicy(tx: Tx, actor: Actor, raw: unknown, now = new Date()) {
  const where = scope(actor);
  const input = command.parse(raw);
  await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
  if (!await companyPolicyEnabled(tx,actor.tenantId)) throw Error('NIDHI_POLICY_DISABLED');
  const rights = await roles(tx, actor);
  const today = formatIndiaBusinessDate(now);
  const policies = tx.nidhiCompanyProductPolicy;
  let id: string;
  if (input.action === 'SUBMIT') {
    if (!rights.maker) throw Error('NIDHI_POLICY_AUTHORITY_DENIED');
    const latest = await policies.findFirst({ where:{ ...where, product:input.product }, orderBy:{ revision:'desc' } });
    if (latest && ['MANAGEMENT','CHECKER'].includes(latest.stage)) throw Error('NIDHI_POLICY_CONFLICT');
    const evidence = await basis(tx,actor,input.product,today);
    if (!evidence) throw Error('NIDHI_POLICY_EVIDENCE_STALE');
    const created = await policies.create({ data: { ...where, product:input.product, maximumRate:input.maximumRate,
      minimumMonths:input.minimumMonths, maximumMonths:input.maximumMonths, reason:input.reason,
      revision:(latest?.revision ?? 0)+1, makerId:actor.userId, stage:'MANAGEMENT', evidence } });
    id = created.id;
  } else {
    id = input.id;
    const row = await policies.findFirstOrThrow({ where:{ ...where,id,stage:input.stage } });
    const management = row.stage === 'MANAGEMENT';
    if (!canReview(row,actor.userId,rights) ||
        (input.action !== 'REJECT' && input.action !== (management ? 'ENDORSE' : 'APPROVE'))) {
      throw Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }
    const reject = input.action === 'REJECT';
    if (!reject) {
      const evidence = await basis(tx,actor,product.parse(row.product),today);
      if (!evidence || !isDeepStrictEqual(row.evidence,evidence)) throw Error('NIDHI_POLICY_EVIDENCE_STALE');
      if (!management) {
        if (!row.managementId || row.managementId === row.makerId || !row.endorsedAt) throw Error('NIDHI_POLICY_CONFLICT');
        await policies.updateMany({ where:{ ...where,product:row.product,stage:'ACTIVE' },data:{stage:'SUPERSEDED'} });
      }
    }
    await policies.update({ where:{ id,...where,stage:input.stage }, data:{
      stage:reject ? 'REJECTED' : management ? 'CHECKER' : 'ACTIVE', reviewNote:input.reason,
      ...(management ? { managementId:actor.userId, endorsedAt:reject ? null : new Date() } : { checkerId:actor.userId }),
      ...(!management || reject ? { decidedAt:new Date() } : {}),
    } });
  }
  await tx.auditLog.create({ data:{ tenantId:actor.tenantId,userId:actor.userId,entityType:'NidhiCompanyProductPolicy',
    entityId:id,action:'nidhi_company_policy_'+input.action.toLowerCase(),newValue:JSON.stringify({ ...where,...input }) } });
  return id;
}

export function checkLimits(policy: Pick<NidhiCompanyProductPolicy,'minimumMonths'|'maximumMonths'|'maximumRate'>,
  min:number,max:number,rates:string[]) {
  if (min < policy.minimumMonths || max > policy.maximumMonths || !rates.length ||
      rates.some(rate => policy.maximumRate.lt(rate))) throw Error('NIDHI_COMPANY_POLICY_LIMIT');
}

export async function enforceCompanyPolicy(tx:Tx,actor:Actor,kind:Product,effectiveFrom:Date,
  terms:NidhiDepositTerms | { minTenureMonths:number;maxTenureMonths:number;annualRatePct:Prisma.Decimal;calculationTermsJson?:unknown },
  policyId:string | null = null, now = new Date()) {
  if (!await companyPolicyEnabled(tx,actor.tenantId)) return;
  const active = await tx.nidhiCompanyProductPolicy.findMany({
    where:{ ...scope(actor),product:kind,stage:'ACTIVE' },take:2,
  });
  const row = active[0];
  if (active.length !== 1 || !row.managementId || !row.checkerId || !row.endorsedAt || !row.decidedAt ||
      new Set([row.makerId,row.managementId,row.checkerId]).size !== 3) throw Error('NIDHI_COMPANY_POLICY_REQUIRED');
  for (const date of new Set([formatIndiaBusinessDate(now),effectiveFrom.toISOString().slice(0,10)])) {
    const evidence = await basis(tx,actor,kind,date,policyId);
    if (!evidence || !isDeepStrictEqual(row.evidence,evidence)) throw Error('NIDHI_POLICY_EVIDENCE_STALE');
  }
  if ('rateBands' in terms) {
    const rates = terms.rateBands.map(b => b.annualRate);
    const closure = terms.settlementPolicy?.prematureClosure;
    if (closure?.policyMode === 'CLIENT_CUSTOM_SLAB') {
      rates.push(...closure.elapsedRates.map(slab => slab.annualRate));
      if ('closureChartDraft' in terms && terms.closureChartDraft) {
        rates.push(...terms.closureChartDraft.rows.map(slab => slab.ratePct));
      }
    }
    checkLimits(row,terms.minimumMonths,terms.maximumMonths,rates);
  } else {
    const rates = [terms.annualRatePct.toFixed(6)];
    const calc = terms.calculationTermsJson && typeof terms.calculationTermsJson === 'object'
      ? (terms.calculationTermsJson as { rateSlabs?: { policyMode?: string; tiers?: Array<{ annualRatePct?: string }> } }).rateSlabs
      : undefined;
    if (calc?.policyMode === 'CLIENT_CUSTOM_SLAB' && Array.isArray(calc.tiers)) {
      for (const tier of calc.tiers) {
        if (typeof tier.annualRatePct === 'string') rates.push(tier.annualRatePct);
      }
    }
    checkLimits(row,terms.minTenureMonths,terms.maxTenureMonths,rates);
  }
}
