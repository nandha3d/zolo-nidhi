import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { assertCurrentNidhiLedgerMaker, lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { decryptField } from '@/lib/pii';
import { formatBusinessDate } from '@/lib/businessTime';
import { nidhiMoney, nidhiReference } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import { ageOn } from '../membership/members';
import { lockNidhiMemberAndDeposits } from './accountLocks';
import { scopedDepositAccount } from './accounts';
import { DepositDecimal } from './terms';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;
type Scope = Pick<Actor, 'tenantId' | 'appType' | 'branchId'>;
const scopeOf = ({ tenantId, appType, branchId }: Scope) => ({ tenantId, appType, branchId });
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const NIDHI_V2_DEATH_CLAIM_FLAG = 'nidhi_v2_death_claim';
export const NIDHI_V2_EXTENDED_DEATH_CLAIM_FLAG = 'nidhi_v2_extended_death_claim';
export const NIDHI_V2_EXCEPTIONAL_DEATH_CLAIM_FLAG = 'nidhi_v2_exceptional_death_claim';

export const NIDHI_V2_MULTI_BENEFICIARY_TAX_FLAG = 'nidhi_v2_multi_beneficiary_withholding';

const payeeSchema = z.object({
  memberId: nidhiReference,
  amount: nidhiMoney,
  interest: nidhiMoney.optional(),
  panEvidenceId: nidhiReference.optional(),
  identityEvidenceId: nidhiReference,
  destinationEvidenceId: nidhiReference,
  bankReference: nidhiReference,
}).strict();

const proofSchema = z.object({
  nomineeId: nidhiReference.optional(),
  deathDate: z.iso.date(),
  deathCertificateId: nidhiReference,
  claimantIdentityId: nidhiReference,
  entitlementEvidenceId: nidhiReference,
  destinationEvidenceId: nidhiReference,
  bankReference: nidhiReference.optional(),
  resolvedEntitlement: z.object({
    resolutionEvidenceId: nidhiReference,
    withholding: z.object({ policyId: nidhiReference, evidenceId: nidhiReference }).strict().optional(),
    payees: z.array(payeeSchema).min(1).max(20),
  }).strict().optional(),
  postMaturity: z.object({
    evidenceId: nidhiReference,
    settlementId: nidhiReference.optional(),
  }).strict().optional(),
  entitlement: z.object({
    kind: z.enum(['SURVIVOR', 'LEGAL_HEIR']),
    beneficiaryMemberId: nidhiReference,
    authorityEvidenceId: nidhiReference,
  }).strict().optional(),
  withholding: z.object({
    beneficiaryMemberId: nidhiReference,
    panEvidenceId: nidhiReference,
    taxReviewEvidenceId: nidhiReference,
    withholdingPolicyId: nidhiReference,
  }).strict().optional(),
}).strict();

export const proposeV2DeathClaimSchema = proofSchema.extend({ accountId: nidhiReference, requestKey: nidhiReference });
export const reviewV2DeathClaimSchema = z.object({
  claimId: nidhiReference, action: z.enum(['APPROVE', 'REJECT']), notes: z.string().trim().min(8).max(500),
}).strict();

async function requireEnabled(tx: Tx, scope: Scope) {
  const setting = await tx.appSetting.findUnique({ where: { tenantId_key: { tenantId: scope.tenantId, key: NIDHI_V2_DEATH_CLAIM_FLAG } } });
  if (setting?.value !== '1') throw new Error('NIDHI_V2_DEATH_CLAIM_DISABLED');
}

async function extendedClaimsEnabled(tx: Tx, scope: Scope) {
  const setting = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId: scope.tenantId, key: NIDHI_V2_EXTENDED_DEATH_CLAIM_FLAG } },
    select: { value: true },
  });
  return setting?.value === '1';
}

async function exceptionalClaimsEnabled(tx: Tx, { tenantId }: Scope) {
  const setting = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: NIDHI_V2_EXCEPTIONAL_DEATH_CLAIM_FLAG } },
    select: { value: true },
  });
  return setting?.value === '1';
}

async function multiBeneficiaryTaxEnabled(tx: Tx, tenantId: string) {
  const setting = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: NIDHI_V2_MULTI_BENEFICIARY_TAX_FLAG } }, select: { value: true },
  });
  return setting?.value === '1';
}

async function requireClaimCapabilities(tx: Tx, scope: Scope, proof: z.output<typeof proofSchema>) {
  if (proof.resolvedEntitlement?.withholding && !await multiBeneficiaryTaxEnabled(tx, scope.tenantId)) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_WITHHOLDING_REVIEW_REQUIRED');
  }
  if ((proof.entitlement || proof.withholding) && !await extendedClaimsEnabled(tx, scope)) {
    throw new Error('NIDHI_V2_EXTENDED_DEATH_CLAIM_DISABLED');
  }
  if ((proof.resolvedEntitlement || proof.postMaturity) && !await exceptionalClaimsEnabled(tx, scope)) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
  }
}

export async function hasV2DeathClaimHold(tx: Pick<Tx, 'nidhiDepositDeathClaim'>, scope: Scope, accountId: string,
  includeApproved = true) {
  return Boolean(await tx.nidhiDepositDeathClaim.findFirst({ where: { ...scopeOf(scope), accountId, OR: [
    ...(includeApproved ? [{ status: 'APPROVED' }] : []),
    { status: 'PENDING', OR: [
      { proof: { path: '$.resolvedEntitlement.resolutionEvidenceId', not: Prisma.AnyNull } },
      { proof: { path: '$.postMaturity.evidenceId', not: Prisma.AnyNull } },
    ] },
  ] }, select: { id: true } }));
}

async function assertClaimAccountState(tx: Tx, scope: Scope, account: Awaited<ReturnType<typeof scopedDepositAccount>>,
  proof: z.output<typeof proofSchema>) {
  const settlementId = proof.postMaturity?.settlementId;
  if (!settlementId && account.status === 'active') return;
  if (settlementId && account.status === 'matured' && await tx.nidhiDepositSettlement.findFirst({
    where: { ...scope, id: settlementId, accountId: account.id, settlementType: 'MATURITY',
      status: { in: ['PAYMENT_PENDING', 'UNCLAIMED'] }, liabilityEventId: { not: null }, payoutEventId: null },
    select: { id: true },
  })) return;
  throw new Error('NIDHI_SETTLEMENT_ACCOUNT_STATE');
}

async function inspectClaim(tx: Tx, actor: Scope, account: Awaited<ReturnType<typeof scopedDepositAccount>>,
  proof: z.output<typeof proofSchema>) {
  const scope = scopeOf(actor);
  const { entitlement, withholding, resolvedEntitlement, postMaturity } = proof;
  const entitlementCount = [proof.nomineeId, entitlement, resolvedEntitlement].filter(Boolean).length;
  if ((account.productVersion.terms as { calculation?: string } | null)?.calculation !== 'DEPOSIT_V2' ||
      new Date(proof.deathDate) < account.openedOn || entitlementCount !== 1 ||
      (resolvedEntitlement ? Boolean(proof.bankReference || withholding) : !proof.bankReference) ||
      (entitlement && withholding && entitlement.beneficiaryMemberId !== withholding.beneficiaryMemberId)) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
  }

  const [jointHolders, nominees] = await Promise.all([tx.nidhiDepositJointHolder.findMany({
    where: { ...scope, accountId: account.id },
    select: { id: true, memberProfileId: true, isPrimary: true, createdAt: true },
    orderBy: { holderOrder: 'asc' },
  }), tx.nidhiMemberNominee.findMany({
    where: { ...scope, memberProfileId: account.memberProfileId, depositAccountId: account.id, scopeType: 'ACCOUNT',
      status: 'VERIFIED', verifiedAt: { not: null }, supersededAt: null },
    select: { id: true, revision: true, nomineeName: true, relationship: true, evidenceHash: true,
      effectiveFrom: true, sharePct: true, isMinor: true, makerId: true, checkerId: true, verifiedAt: true },
    take: 2,
  })]);
  const otherHolders = jointHolders.filter(row => !row.isPrimary);
  const nominee = nominees[0];
  let verifiedPayees: unknown;
  let payeeTaxes: { memberId: string; panDigest: string }[] | undefined;
  if (resolvedEntitlement) {
    const { payees, withholding: splitTax } = resolvedEntitlement;
    const members = await tx.nidhiMemberProfile.findMany({
      where: { ...scope, id: { in: payees.map(payee => payee.memberId), not: account.memberProfileId },
        membershipStatus: 'approved', customer: { ...scope, deletedAt: null, status: 'active', kycStatus: 'verified',
          kycVerifiedAt: { not: null }, OR: [{ businessType: 'individual' }, { businessType: null }] } },
      select: { id: true, dateOfBirth: true, customer: { select: { kycVerifiedAt: true, ...(splitTax ? { pan: true } : {}) } } },
      orderBy: { id: 'asc' },
    });
    const agePolicy = await tx.nidhiShareTerms.findFirst({
      where: { ...scope, id: account.shareTermsId, approvedAt: { not: null } }, select: { minimumAge: true },
    });
    if (!agePolicy || payees.length !== members.length ||
        new Set(payees.map(payee => payee.bankReference)).size !== payees.length ||
        payees.some(payee => !new DepositDecimal(payee.amount).gt(0)) ||
        members.some(member => !member.dateOfBirth || ageOn(member.dateOfBirth, new Date(proof.deathDate)) < agePolicy.minimumAge)) {
      throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
    }
    if (splitTax) {
      const policy = await tx.nidhiWithholdingPolicy.findFirst({
        where: { tenantId: scope.tenantId, appType: scope.appType, id: splitTax.policyId,
          OR: [{ branchId: scope.branchId }, { branchId: null }], status: 'APPROVED', approvedAt: { not: null },
          isSyntheticNoWithholding: false, caEvidenceRef: { not: null }, residencyType: 'RESIDENT', payeeCategory: 'RESIDENT_INDIVIDUAL' },
        select: { makerId: true, checkerId: true, evidenceHash: true },
      });
      if (postMaturity?.settlementId || !policy?.checkerId || policy.checkerId === policy.makerId ||
          splitTax.policyId !== (account.productVersion.terms as { taxPolicyRef?: string }).taxPolicyRef ||
          payees.some(payee => !payee.panEvidenceId || payee.interest === undefined || new DepositDecimal(payee.interest).gt(payee.amount))) {
        throw new Error('NIDHI_V2_DEATH_CLAIM_WITHHOLDING_REVIEW_REQUIRED');
      }
      payeeTaxes = members.map(({ id, customer }) => {
        const pan = customer.pan?.trim().toUpperCase();
        if (!pan || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) throw new Error('NIDHI_V2_DEATH_CLAIM_WITHHOLDING_REVIEW_REQUIRED');
        return { memberId: id, panDigest: createHash('sha256').update(pan).digest('hex') };
      });
      if (new Set(payeeTaxes.map(row => row.panDigest)).size !== payees.length) {
        throw new Error('NIDHI_V2_DEATH_CLAIM_WITHHOLDING_REVIEW_REQUIRED');
      }
      verifiedPayees = [members.map(({ id, dateOfBirth, customer }) => ({ id, dateOfBirth, kycVerifiedAt: customer.kycVerifiedAt })),
        payeeTaxes, policy.evidenceHash];
    } else {
      if (payees.some(payee => payee.interest !== undefined || payee.panEvidenceId)) {
        throw new Error('NIDHI_V2_DEATH_CLAIM_WITHHOLDING_REVIEW_REQUIRED');
      }
      // Keep prior untaxed approval digests replayable.
      verifiedPayees = members;
    }
  } else if (entitlement?.kind === 'SURVIVOR') {
    const primary = jointHolders.filter(row => row.isPrimary);
    if (primary.length !== 1 || primary[0].memberProfileId !== account.memberProfileId ||
        otherHolders.length !== 1 || otherHolders[0].memberProfileId !== entitlement.beneficiaryMemberId ||
        jointHolders.some(row => formatBusinessDate(row.createdAt) > proof.deathDate)) {
      throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
    }
  } else if (entitlement?.kind === 'LEGAL_HEIR') {
    if (otherHolders.length || nominees.length) throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
  } else if (otherHolders.length || nominees.length !== 1 || nominee.id !== proof.nomineeId || nominee.isMinor || !nominee.sharePct.eq(100) ||
      !nominee.nomineeName || !nominee.checkerId || nominee.checkerId === nominee.makerId ||
      !nominee.verifiedAt || formatBusinessDate(nominee.verifiedAt) > proof.deathDate ||
      nominee.effectiveFrom > new Date(proof.deathDate)) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
  }

  const memberId = entitlement?.beneficiaryMemberId ?? withholding?.beneficiaryMemberId;
  const beneficiary = memberId ? await tx.nidhiMemberProfile.findFirst({
    where: { ...scope, id: memberId, membershipStatus: 'approved',
      customer: { ...scope, deletedAt: null, status: 'active', kycStatus: 'verified', kycVerifiedAt: { not: null },
        OR: [{ businessType: 'individual' }, { businessType: null }] } },
    select: { id: true, dateOfBirth: true, customer: { select: { name: true, pan: true, kycVerifiedAt: true } } },
  }) : null;
  const normalizedName = (name: string) => name.normalize('NFKC').trim().toLocaleLowerCase('en-IN');
  const agePolicy = memberId ? await tx.nidhiShareTerms.findFirst({
    where: { ...scope, id: account.shareTermsId, approvedAt: { not: null } },
    select: { minimumAge: true },
  }) : null;
  if (memberId && (!beneficiary?.dateOfBirth || memberId === account.memberProfileId ||
      !agePolicy || ageOn(beneficiary.dateOfBirth, new Date(proof.deathDate)) < agePolicy.minimumAge ||
      (!entitlement && normalizedName(beneficiary.customer.name) !== normalizedName(nominee.nomineeName!)))) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
  }
  const pan = withholding ? beneficiary?.customer.pan?.trim().toUpperCase() : undefined;
  const withholdingPolicy = withholding ? await tx.nidhiWithholdingPolicy.findFirst({
    where: { tenantId: scope.tenantId, appType: scope.appType, id: withholding.withholdingPolicyId,
      OR: [{ branchId: scope.branchId }, { branchId: null }], approvedAt: { not: null },
      status: 'APPROVED', isSyntheticNoWithholding: false, residencyType: 'RESIDENT', payeeCategory: 'RESIDENT_INDIVIDUAL' },
    select: { id: true, makerId: true, checkerId: true, evidenceHash: true },
  }) : null;
  if (withholding && (!pan || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan) ||
      !withholdingPolicy?.checkerId || withholdingPolicy.checkerId === withholdingPolicy.makerId ||
      withholdingPolicy.id !== (account.productVersion.terms as { taxPolicyRef?: string }).taxPolicyRef)) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_WITHHOLDING_REVIEW_REQUIRED');
  }
  const panDigest = pan ? createHash('sha256').update(pan).digest('hex') : undefined;
  const documents = [
    { id: proof.deathCertificateId, categories: ['DOCUMENT'] },
    { id: proof.claimantIdentityId, categories: ['KYC', 'NOMINEE'] },
    { id: proof.entitlementEvidenceId, categories: ['DOCUMENT'] },
    { id: proof.destinationEvidenceId, categories: ['DOCUMENT'] },
    ...(entitlement ? [{ id: entitlement.authorityEvidenceId, categories: ['DOCUMENT'] }] : []),
    ...(postMaturity ? [{ id: postMaturity.evidenceId, categories: ['DOCUMENT'] }] : []),
    ...(resolvedEntitlement ? [
      { id: resolvedEntitlement.resolutionEvidenceId, categories: ['DOCUMENT'] },
      ...(resolvedEntitlement.withholding ? [{ id: resolvedEntitlement.withholding.evidenceId, categories: ['DOCUMENT'] }] : []),
      ...resolvedEntitlement.payees.flatMap(payee => [
        { id: payee.identityEvidenceId, categories: ['KYC', 'NOMINEE'] },
        { id: payee.destinationEvidenceId, categories: ['DOCUMENT'] },
        ...(payee.panEvidenceId ? [{ id: payee.panEvidenceId, categories: ['KYC'] }] : []),
      ]),
    ] : []),
    ...(withholding ? [
      { id: withholding.panEvidenceId, categories: ['KYC'] },
      { id: withholding.taxReviewEvidenceId, categories: ['DOCUMENT'] },
    ] : []),
  ];
  const ids = documents.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) throw new Error('NIDHI_V2_DEATH_CLAIM_EVIDENCE_REQUIRED');
  const artifacts = await tx.nidhiEncryptedEvidence.findMany({
    where: { ...scope, id: { in: ids }, subjectRef: account.id, legalHold: true },
  });
  const checksums = documents.map(({ id, categories }) => {
    const artifact = artifacts.find(row => row.id === id && categories.includes(row.category));
    if (!artifact) throw new Error('NIDHI_V2_DEATH_CLAIM_EVIDENCE_REQUIRED');
    const plaintext = decryptField(artifact.encryptedContent);
    const content = Buffer.from(plaintext ?? '', 'base64');
    if (plaintext === artifact.encryptedContent || content.length === 0 || content.length !== artifact.sizeBytes ||
        createHash('sha256').update(content).digest('hex') !== artifact.checksumSha256) {
      throw new Error('NIDHI_EVIDENCE_INTEGRITY_FAILED');
    }
    return artifact.checksumSha256;
  });
  if (new Set(checksums).size !== checksums.length) throw new Error('NIDHI_V2_DEATH_CLAIM_EVIDENCE_REQUIRED');
  const identity = nominee && !entitlement && !resolvedEntitlement ? [nominee.id, nominee.revision, nominee.evidenceHash] : [];
  const extended = entitlement || withholding ? [{
    memberId, dateOfBirth: beneficiary?.dateOfBirth, kycVerifiedAt: beneficiary?.customer.kycVerifiedAt,
    jointHolders: entitlement?.kind === 'SURVIVOR' ? jointHolders : undefined, panDigest,
    taxPolicyEvidenceHash: withholdingPolicy?.evidenceHash,
  }] : [];
  const digest = hash([scope, account.id, account.productVersionId, proof, ...identity, checksums, ...extended, ...(resolvedEntitlement ? [verifiedPayees] : [])]);
  return { digest, beneficiary, panDigest, payeeTaxes };
}

export function proposeV2DeathClaim(actor: Actor, input: z.input<typeof proposeV2DeathClaimSchema>) {
  const { accountId, requestKey, ...proof } = proposeV2DeathClaimSchema.parse(input);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'make');
    const scope = scopeOf(actor);
    await requireEnabled(tx, scope);
    await requireClaimCapabilities(tx, scope, proof);
    if (proof.deathDate > formatBusinessDate(new Date())) throw new Error('NIDHI_SETTLEMENT_FUTURE_VALUE_DATE');
    const account = await scopedDepositAccount(tx, actor, accountId);
    await lockNidhiMemberAndDeposits(tx, scope, account.memberProfileId, [accountId]);
    const { digest } = await inspectClaim(tx, actor, account, proof);
    const existing = await tx.nidhiDepositDeathClaim.findFirst({ where: { ...scope, accountId, requestKey } });
    if (existing) {
      if (existing.proofHash !== digest || existing.makerId !== actor.userId) throw new Error('NIDHI_V2_DEATH_CLAIM_REQUEST_CONFLICT');
      return existing;
    }
    await assertClaimAccountState(tx, scope, account, proof);
    if ((proof.resolvedEntitlement || proof.postMaturity) && await tx.nidhiDepositDeathClaim.count({
      where: { ...scope, accountId, status: 'APPROVED' },
    })) throw new Error('NIDHI_V2_DEATH_CLAIM_ALREADY_APPROVED');
    return tx.nidhiDepositDeathClaim.create({ data: { ...scope, accountId, requestKey, proof, proofHash: digest, makerId: actor.userId } });
  });
}

export function reviewV2DeathClaim(actor: Actor, input: z.input<typeof reviewV2DeathClaimSchema>) {
  const { claimId, action, notes } = reviewV2DeathClaimSchema.parse(input);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'check');
    const scope = scopeOf(actor);
    const claim = await tx.nidhiDepositDeathClaim.findFirst({ where: { ...scope, id: claimId } });
    if (!claim) throw new Error('NIDHI_V2_DEATH_CLAIM_NOT_FOUND');
    if (claim.makerId === actor.userId) throw new Error('NIDHI_V2_DEATH_CLAIM_SELF_APPROVAL');
    const status = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    if (claim.status === status && claim.checkerId === actor.userId) return claim;
    if (claim.status !== 'PENDING') throw new Error('NIDHI_V2_DEATH_CLAIM_STATE');
    const account = await scopedDepositAccount(tx, actor, claim.accountId);
    await lockNidhiMemberAndDeposits(tx, scope, account.memberProfileId, [account.id]);
    if (action === 'APPROVE') {
      await requireEnabled(tx, scope);
      await assertCurrentNidhiLedgerMaker(tx, actor, claim.makerId);
      const proof = proofSchema.parse(claim.proof);
      await assertClaimAccountState(tx, scope, account, proof);
      await requireClaimCapabilities(tx, scope, proof);
      if (!proof.resolvedEntitlement && !proof.postMaturity && await hasV2DeathClaimHold(tx, scope, account.id, false)) {
        throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
      }
      const { digest } = await inspectClaim(tx, actor, account, proof);
      if (digest !== claim.proofHash) throw new Error('NIDHI_V2_DEATH_CLAIM_STALE');
      if ((proof.entitlement || proof.withholding || proof.resolvedEntitlement || proof.postMaturity) && await tx.nidhiDepositDeathClaim.count({
        where: { ...scope, accountId: account.id, id: { not: claim.id }, status: 'PENDING' },
      })) throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
      if (await tx.nidhiDepositDeathClaim.count({ where: { ...scope, accountId: account.id, status: 'APPROVED' } })) {
        throw new Error('NIDHI_V2_DEATH_CLAIM_ALREADY_APPROVED');
      }
    }
    const updated = await tx.nidhiDepositDeathClaim.update({
      where: { id: claim.id },
      data: { status, checkerId: actor.userId, reviewedAt: new Date() },
    });
    await tx.auditLog.create({ data: { tenantId: scope.tenantId, userId: actor.userId, action: 'nidhi_v2_death_claim_reviewed',
      entityType: 'nidhi_deposit_death_claim', entityId: claim.id,
      newValue: JSON.stringify({ ...scope, accountId: account.id, status, proofHash: claim.proofHash, notes }) } });
    return updated;
  });
}

export function readV2DeathClaimWorkspace(actor: Scope, reviewer: 'maker' | 'checker' | null) {
  return prisma.$transaction(async tx => {
    const scope = scopeOf(actor);
    const flag = reviewer ? await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: scope.tenantId, key: NIDHI_V2_DEATH_CLAIM_FLAG } },
    }) : null;
    const enabled = flag?.value === '1';
    if (!reviewer) return { enabled, extendedEnabled: false, exceptionalEnabled: false, multiTaxEnabled: false, nominees: [], claims: [] };
    const extendedEnabled = enabled && await extendedClaimsEnabled(tx, scope);
    const exceptionalEnabled = enabled && await exceptionalClaimsEnabled(tx, scope);
    const multiTaxEnabled = exceptionalEnabled && await multiBeneficiaryTaxEnabled(tx, scope.tenantId);
    const [rows, nominees] = await Promise.all([
      tx.nidhiDepositDeathClaim.findMany({
        where: { ...scope, status: { in: ['PENDING', 'APPROVED'] }, account: { status: { in: ['active', 'closing', 'matured'] } } },
        select: { id: true, accountId: true, makerId: true, status: true, proof: true,
          account: { select: { accountNumber: true, memberProfile: { select: { customer: { select: { name: true } } } } } } },
        orderBy: { createdAt: 'desc' }, take: 100,
      }),
      tx.nidhiMemberNominee.findMany({
        where: { ...scope, scopeType: 'ACCOUNT', depositAccountId: { not: null }, status: 'VERIFIED',
          isMinor: false, sharePct: 100, supersededAt: null, verifiedAt: { not: null } },
        select: { id: true, depositAccountId: true, nomineeName: true, relationship: true },
        take: 300,
      }),
    ]);
    const nomineeById = new Map(nominees.map(row => [row.id, row]));
    const claims = rows.map(({ account, proof, ...row }) => ({ ...row, ...proofSchema.parse(proof),
      accountNumber: account.accountNumber, memberName: account.memberProfile.customer.name }));
    const beneficiaryIds = claims.flatMap(claim => {
      const id = claim.entitlement?.beneficiaryMemberId ?? claim.withholding?.beneficiaryMemberId;
      return [...(id ? [id] : []), ...(claim.resolvedEntitlement?.payees.map(payee => payee.memberId) ?? [])];
    });
    const beneficiaries = beneficiaryIds.length ? await tx.nidhiMemberProfile.findMany({
      where: { ...scope, id: { in: beneficiaryIds }, customer: scope }, select: { id: true, customer: { select: { name: true } } },
    }) : [];
    const names = new Map(beneficiaries.map(member => [member.id, member.customer.name]));
    return { enabled, extendedEnabled, exceptionalEnabled, multiTaxEnabled, nominees, claims: claims.map(claim => ({
      ...claim, payeeNames: claim.resolvedEntitlement?.payees.map(payee => ({
        memberId: payee.memberId, name: names.get(payee.memberId) ?? null,
      })) ?? [], nomineeName: claim.nomineeId ? nomineeById.get(claim.nomineeId)?.nomineeName ?? null : null,
      nomineeRelationship: claim.nomineeId ? nomineeById.get(claim.nomineeId)?.relationship ?? null : null,
      beneficiaryName: names.get(claim.entitlement?.beneficiaryMemberId ?? claim.withholding?.beneficiaryMemberId ?? '') ?? null,
    })) };
  });
}

export async function readApprovedV2DeathClaim(tx: Tx, actor: Scope, account: Awaited<ReturnType<typeof scopedDepositAccount>>,
  claimId: string, through: string, settlingPayable = false) {
  const scope = scopeOf(actor);
  if (!settlingPayable) await requireEnabled(tx, scope);
  const claim = await tx.nidhiDepositDeathClaim.findFirst({ where: { ...scope, id: claimId, accountId: account.id, status: 'APPROVED' } });
  if (!claim?.checkerId || claim.checkerId === claim.makerId || !claim.reviewedAt) throw new Error('NIDHI_V2_DEATH_CLAIM_APPROVAL_REQUIRED');
  const proof = proofSchema.parse(claim.proof);
  if (!settlingPayable) await requireClaimCapabilities(tx, scope, proof);
  if ((proof.resolvedEntitlement || proof.postMaturity) && await tx.nidhiDepositDeathClaim.count({
    where: { ...scope, accountId: account.id, status: 'PENDING' },
  })) throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
  if (await hasV2DeathClaimHold(tx, scope, account.id, false)) throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
  const { digest, beneficiary, panDigest, payeeTaxes } = await inspectClaim(tx, actor, account, proof);
  if (digest !== claim.proofHash || through < proof.deathDate) throw new Error('NIDHI_V2_DEATH_CLAIM_STALE');
  return { id: claim.id, proofHash: claim.proofHash, bankReference: proof.bankReference,
    ...(proof.resolvedEntitlement ? { payees: proof.resolvedEntitlement.payees } : {}),
    ...(proof.resolvedEntitlement?.withholding && payeeTaxes ? {
      splitTax: { policyId: proof.resolvedEntitlement.withholding.policyId, members: payeeTaxes },
    } : {}),
    ...(proof.postMaturity ? { postMaturity: proof.postMaturity } : {}),
    ...(proof.withholding && beneficiary && panDigest ? { taxPayee: {
      memberId: beneficiary.id, panDigest, withholdingPolicyId: proof.withholding.withholdingPolicyId,
    } } : {}),
    ...(proof.entitlement ? { entitlement: proof.entitlement.kind } : {}),
  };
}
