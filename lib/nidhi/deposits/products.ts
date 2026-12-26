import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { enforceCompanyPolicy } from '../companyProductPolicy';
import { internalProductProfile } from '../internalProducts';
import { internalSlabs } from './internalSlabs';
import { Prisma, type NidhiDepositLimits, type NidhiDepositProductVersion } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, requireNidhiSandboxDecision, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiApprovalIntentRef, nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import { requireCurrentPolicyVersion } from '../membership/members';
import type { NidhiPolicyActor } from '../policyStore';
import { validateCompanyPolicyAgainstStatutoryBounds } from '../regulatory/bundleService';
import {
  calculateDepositPreview,
  depositCalendarDay,
  depositQuoteHash,
} from './calculation';
import { requireV2DepositPublicationEvidence } from './v2Publication';
import { DepositDecimal, depositKind, depositMonths, depositRate, depositTerms, validateDepositTerms } from './terms';

const DEPOSIT_PRODUCT_RETIRE_ENTITY = 'nidhi_deposit_product_retire';

export async function isDepositProductVersionRetiredInTx(
  tx: Tx,
  tenantId: string,
  versionId: string,
): Promise<boolean> {
  const retired = await tx.accountingApproval.findFirst({
    where: {
      tenantId,
      entityType: DEPOSIT_PRODUCT_RETIRE_ENTITY,
      entityId: versionId,
      status: 'approved',
    },
    select: { id: true },
  });
  return Boolean(retired);
}

const retireDepositProductSchema = z.object({
  versionId: nidhiReference,
  effectiveFrom: z.iso.date(),
  reason: z.string().trim().min(3).max(255),
  evidenceHash: nidhiEvidenceHash,
}).strict();

export function proposeDepositProductRetirement(
  actor: Actor,
  input: z.input<typeof retireDepositProductSchema>,
) {
  const parsed = retireDepositProductSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await tx.nidhiDepositProductVersion.findFirstOrThrow({
      where: { id: parsed.versionId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      select: { id: true },
    });
    const approval = await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: DEPOSIT_PRODUCT_RETIRE_ENTITY,
        entityId: parsed.versionId,
        amount: 0,
        approverRole: 'nidhi_policy_checker',
        status: 'pending',
        requestedById: actor.userId,
        reviewNote: JSON.stringify(parsed),
      },
    });
    return { approvalId: approval.id, versionId: parsed.versionId, status: approval.status };
  });
}

export function approveDepositProductRetirement(actor: Actor, approvalId: string) {
  const id = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const req = await tx.accountingApproval.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        entityType: DEPOSIT_PRODUCT_RETIRE_ENTITY,
        approverRole: 'nidhi_policy_checker',
      },
    });
    if (!req || req.requestedById === actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    if (req.status !== 'pending') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    await tx.accountingApproval.update({
      where: { id: req.id },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: new Date() },
    });
    return { approvalId: req.id, versionId: req.entityId, status: 'retired' as const };
  });
}

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;
export const depositLimitsInputSchema = z.object({
  policyVersionId: nidhiReference, minimumFdMonths: depositMonths, minimumRdMonths: depositMonths,
  maximumMonths: depositMonths, maximumRate: depositRate, maximumDepositLiability: nidhiMoney,
  evidenceHash: nidhiEvidenceHash,
}).strict().refine((row) => row.maximumMonths >= row.minimumFdMonths && row.maximumMonths >= row.minimumRdMonths &&
  new DepositDecimal(row.maximumDepositLiability).gt(0));
export const depositProductVersionInputSchema = z.object({
  code: nidhiReference, kind: depositKind, versionCode: nidhiReference,
  effectiveFrom: z.iso.date(), effectiveTo: z.iso.date(), terms: depositTerms, evidenceHash: nidhiEvidenceHash,
}).strict().refine((record) => record.effectiveFrom < record.effectiveTo);

export function depositLimitsIntent(actor: Actor, limits: NidhiDepositLimits) {
  return nidhiApprovalIntentRef(actor, 'approveDepositLimits', limits.id, [
    limits.policyVersionId, limits.minimumFdMonths, limits.minimumRdMonths, limits.maximumMonths,
    limits.maximumRate.toFixed(6), limits.maximumDepositLiability.toFixed(2), limits.evidenceHash, limits.makerId,
  ]);
}

export function depositProductIntent(actor: Actor, version: NidhiDepositProductVersion, code: string, kind: string) {
  return nidhiApprovalIntentRef(actor, 'publishDepositProduct', version.id, [
    version.productId, code, kind, version.versionCode, version.limitsId, version.effectiveFrom.toISOString(),
    version.effectiveTo.toISOString(), JSON.stringify(depositTerms.parse(version.terms)), version.evidenceHash, version.makerId,
  ]);
}

export function proposeNidhiDepositLimits(actor: Actor, input: z.input<typeof depositLimitsInputSchema>) {
  const { tenantId, appType, branchId, userId: makerId } = actor;
  const data = depositLimitsInputSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await requireCurrentPolicyVersion(tx, actor, data.policyVersionId);
    const appProfile = await tx.nidhiCompanyApplicabilityProfile.findFirst({
      where: { tenantId, appType, approvedAt: { not: null } },
      orderBy: { revision: 'desc' },
      select: {
        auditedPaidUpCapital: true,
        auditedFreeReserves: true,
        accumulatedLosses: true,
        intangibleAssets: true,
        externalDepositRateCapPct: true,
      },
    });
    const auditedNof =
      appProfile?.auditedPaidUpCapital && appProfile.auditedFreeReserves
        ? appProfile.auditedPaidUpCapital
            .plus(appProfile.auditedFreeReserves)
            .minus(appProfile.accumulatedLosses ?? 0)
            .minus(appProfile.intangibleAssets ?? 0)
            .toFixed(2)
        : null;
    const bounds = validateCompanyPolicyAgainstStatutoryBounds({
      auditedNof,
      maximumDepositLiability: data.maximumDepositLiability,
      maximumDepositRatePct: data.maximumRate,
      externalDepositRateCapPct: appProfile?.externalDepositRateCapPct?.toFixed(2) ?? null,
      minimumFdMonths: data.minimumFdMonths,
      minimumRdMonths: data.minimumRdMonths,
      maximumDepositMonths: data.maximumMonths,
    });
    if (!bounds.valid) {
      throw new Error(bounds.code);
    }
    const where = { tenantId_appType_policyVersionId: { tenantId, appType, policyVersionId: data.policyVersionId } };
    const prior = await tx.nidhiDepositLimits.findUnique({ where });
    if (prior) {
      if (prior.branchId !== branchId || prior.makerId !== makerId || prior.minimumFdMonths !== data.minimumFdMonths ||
          prior.minimumRdMonths !== data.minimumRdMonths || prior.maximumMonths !== data.maximumMonths ||
          !prior.maximumRate.eq(data.maximumRate) || !prior.maximumDepositLiability.eq(data.maximumDepositLiability) ||
          prior.evidenceHash !== data.evidenceHash) throw new Error('NIDHI_DEPOSIT_LIMITS_CONFLICT');
      return prior;
    }
    return tx.nidhiDepositLimits.create({ data: { ...data, tenantId, appType, branchId, makerId } });
  });
}

export function approveNidhiDepositLimits(actor: Actor, id: string, decisionId: string) {
  const { tenantId, appType, branchId, userId: checkerId } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const limits = await tx.nidhiDepositLimits.findFirstOrThrow({ where: { id, tenantId, appType, branchId } });
    await requireCurrentPolicyVersion(tx, actor, limits.policyVersionId);
    const makerId = await requireNidhiSandboxDecision(tx, actor, decisionId, id, 'approveDepositLimits', depositLimitsIntent(actor, limits));
    if (makerId !== limits.makerId) throw new Error('NIDHI_DEPOSIT_LIMITS_MAKER');
    const appProfile = await tx.nidhiCompanyApplicabilityProfile.findFirst({
      where: { tenantId, appType, approvedAt: { not: null } },
      orderBy: { revision: 'desc' },
      select: {
        auditedPaidUpCapital: true,
        auditedFreeReserves: true,
        accumulatedLosses: true,
        intangibleAssets: true,
        externalDepositRateCapPct: true,
      },
    });
    const auditedNof =
      appProfile?.auditedPaidUpCapital && appProfile.auditedFreeReserves
        ? appProfile.auditedPaidUpCapital
            .plus(appProfile.auditedFreeReserves)
            .minus(appProfile.accumulatedLosses ?? 0)
            .minus(appProfile.intangibleAssets ?? 0)
            .toFixed(2)
        : null;
    const bounds = validateCompanyPolicyAgainstStatutoryBounds({
      auditedNof,
      maximumDepositLiability: limits.maximumDepositLiability.toFixed(2),
      maximumDepositRatePct: limits.maximumRate.toFixed(2),
      externalDepositRateCapPct: appProfile?.externalDepositRateCapPct?.toFixed(2) ?? null,
      minimumFdMonths: limits.minimumFdMonths,
      minimumRdMonths: limits.minimumRdMonths,
      maximumDepositMonths: limits.maximumMonths,
    });
    if (!bounds.valid) throw new Error(bounds.code);
    if (limits.approvedAt) return limits;
    return tx.nidhiDepositLimits.update({ where: { id, tenantId, appType, branchId }, data: { checkerId, approvedAt: new Date() } });
  });
}

export async function currentNidhiDepositLimits(tx: Tx, actor: Actor) {
  const { tenantId, appType } = actor;
  const version = await requireCurrentPolicyVersion(tx, actor);
  // The signed liability ceiling applies to the whole legal entity.
  const [limits, activeRevision] = await Promise.all([
    tx.nidhiDepositLimits.findUnique({
      where: { tenantId_appType_policyVersionId: { tenantId, appType, policyVersionId: version.id } },
    }),
    tx.nidhiDepositPolicyRevision.findFirst({
      where: {
        tenantId,
        appType,
        policyVersionId: version.id,
        status: 'ACTIVE',
        approvedAt: { not: null },
      },
      orderBy: { revisionNumber: 'desc' },
    }),
  ]);
  if (!limits?.approvedAt || !limits.checkerId || limits.checkerId === limits.makerId) throw new Error('NIDHI_DEPOSIT_LIMITS_REQUIRED');
  if (
    activeRevision?.approvedAt &&
    activeRevision.checkerId &&
    activeRevision.checkerId !== activeRevision.makerId
  ) {
    return {
      ...limits,
      activePolicyRevisionId: activeRevision.id,
      minimumFdMonths: activeRevision.minimumFdMonths,
      minimumRdMonths: activeRevision.minimumRdMonths,
      maximumMonths: activeRevision.maximumMonths,
      maximumRate: activeRevision.maximumRate,
      maximumDepositLiability: activeRevision.maximumDepositLiability,
      branchAllocations: activeRevision.branchAllocations,
      companyExposureIncludePending: activeRevision.companyExposureIncludePending,
      evidenceHash: activeRevision.evidenceHash,
    };
  }
  return limits;
}

export function proposeNidhiDepositProduct(actor: Actor, input: z.input<typeof depositProductVersionInputSchema>) {
  const { tenantId, appType, branchId, userId: makerId } = actor;
  const { code, kind, versionCode, effectiveFrom, effectiveTo, terms, evidenceHash } = depositProductVersionInputSchema.parse(input);
  const from = depositCalendarDay(effectiveFrom);
  const to = depositCalendarDay(effectiveTo);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const limits = await currentNidhiDepositLimits(tx, actor);
    const bounds = validateCompanyPolicyAgainstStatutoryBounds({
      minimumFdMonths: limits.minimumFdMonths,
      minimumRdMonths: limits.minimumRdMonths,
      maximumDepositMonths: limits.maximumMonths,
    });
    if (!bounds.valid) throw new Error(bounds.code);
    validateDepositTerms(kind, terms, limits, { proposalOnly: true });
    const where = { tenantId_appType_branchId_code: { tenantId, appType, branchId, code } };
    const product = await tx.nidhiDepositProduct.findUnique({ where }) ??
      await tx.nidhiDepositProduct.create({ data: { tenantId, appType, branchId, code, kind } });
    if (product.kind !== kind) throw new Error('NIDHI_DEPOSIT_KIND_CONFLICT');
    const lookup = { tenantId, appType, branchId, productId: product.id, versionCode };
    const prior = await tx.nidhiDepositProductVersion.findUnique({ where: { tenantId_appType_branchId_productId_versionCode: lookup } });
    if (prior) {
      if (prior.makerId !== makerId || prior.limitsId !== limits.id || prior.effectiveFrom.getTime() !== from.getTime() ||
          prior.effectiveTo.getTime() !== to.getTime() || prior.evidenceHash !== evidenceHash ||
          JSON.stringify(depositTerms.parse(prior.terms)) !== JSON.stringify(terms)) throw new Error('NIDHI_DEPOSIT_VERSION_CONFLICT');
      return prior;
    }
    return tx.nidhiDepositProductVersion.create({ data: {
      ...lookup, limitsId: limits.id, effectiveFrom: from, effectiveTo: to, terms: terms as Prisma.InputJsonValue, evidenceHash, makerId,
    } });
  });
}

export function approveNidhiDepositProduct(actor: Actor, id: string, decisionId: string) {
  const { tenantId, appType, branchId, userId: checkerId } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const version = await tx.nidhiDepositProductVersion.findFirstOrThrow({
      where: { id, tenantId, appType, branchId }, include: { product: true },
    });
    const limits = await currentNidhiDepositLimits(tx, actor);
    if (version.limitsId !== limits.id) throw new Error('NIDHI_DEPOSIT_LIMITS_CHANGED');
    const bounds = validateCompanyPolicyAgainstStatutoryBounds({
      minimumFdMonths: limits.minimumFdMonths,
      minimumRdMonths: limits.minimumRdMonths,
      maximumDepositMonths: limits.maximumMonths,
    });
    if (!bounds.valid) throw new Error(bounds.code);
    const validatedTerms = depositTerms.parse(version.terms);
    validateDepositTerms(depositKind.parse(version.product.kind), validatedTerms, limits, { verifyCustomClosureSeparately: true });
    await enforceCompanyPolicy(tx, actor, depositKind.parse(version.product.kind), version.effectiveFrom, validatedTerms, limits.policyVersionId);
    const closureEvidence = await requireV2DepositPublicationEvidence(tx, actor, validatedTerms, version.effectiveFrom, version);
    const makerId = await requireNidhiSandboxDecision(tx, actor, decisionId, id, 'publishDepositProduct',
      depositProductIntent(actor, version, version.product.code, version.product.kind));
    if (makerId !== version.makerId) throw new Error('NIDHI_DEPOSIT_VERSION_MAKER');
    if (version.approvedAt) return version;
    const overlap = await tx.nidhiDepositProductVersion.count({
      where: { tenantId, appType, branchId, productId: version.productId, approvedAt: { not: null },
        effectiveFrom: { lt: version.effectiveTo }, effectiveTo: { gt: version.effectiveFrom } },
    });
    if (overlap) throw new Error('NIDHI_DEPOSIT_VERSION_OVERLAP');
    const approved = await tx.nidhiDepositProductVersion.update({
      where: { id, tenantId, appType, branchId }, data: { checkerId, approvedAt: new Date() },
    });
    if (closureEvidence) await tx.auditLog.create({ data: {
      tenantId, userId: checkerId, action: 'nidhi_deposit_scheme_published',
      entityType: 'nidhi_deposit_product_version', entityId: id,
      newValue: JSON.stringify({ code: version.product.code, versionCode: version.versionCode, closureEvidence }),
    } });
    return approved;
  });
}

export async function quoteNidhiDepositInTx(
  tx: Tx, actor: Actor, productCode: string, input: Parameters<typeof calculateDepositPreview>[1],
) {
  const { tenantId, appType, branchId } = actor;
  const date = depositCalendarDay(input.openedOn);
  const limits = await currentNidhiDepositLimits(tx, actor);
  const versions = await tx.nidhiDepositProductVersion.findMany({
    where: { tenantId, appType, branchId, product: { tenantId, appType, branchId, code: productCode },
      checkerId: { not: null }, approvedAt: { lte: new Date() }, limitsId: limits.id,
      effectiveFrom: { lte: date }, effectiveTo: { gt: date } },
    include: { product: true }, take: 2,
  });
  if (versions.length !== 1) throw new Error('NIDHI_DEPOSIT_APPROVED_PRODUCT_REQUIRED');
  const [version] = versions;
  if (await isDepositProductVersionRetiredInTx(tx, tenantId, version.id)) {
    throw new Error('NIDHI_PRODUCT_RETIRED');
  }
  const terms = depositTerms.parse(version.terms);
  const kind = depositKind.parse(version.product.kind);
  validateDepositTerms(kind, terms, limits, { verifyCustomClosureSeparately: true });
  if (bankSession()) await enforceCompanyPolicy(tx,actor,kind,date,terms,limits.policyVersionId);
  await requireV2DepositPublicationEvidence(tx, actor, terms, date, version);
  if (terms.calculation !== 'DEPOSIT_V2' && terms.settlementPolicy?.prematureClosure?.policyMode === 'CLIENT_CUSTOM_SLAB' &&
      await internalProductProfile(tx, actor, date)) {
    internalSlabs(terms, input.tenureMonths, limits.maximumRate.toFixed(6));
  }
  const quote = calculateDepositPreview(terms, input);
  return {
    kind,
    terms,
    versionId: version.id,
    versionCode: version.versionCode,
    expiresAt: `${input.openedOn}T23:59:59.999Z`,
    quote,
    quoteHash: depositQuoteHash(version.id, quote),
  };
}

export function quoteNidhiDeposit(actor: Actor, productCode: string, input: Parameters<typeof calculateDepositPreview>[1]) {
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    return quoteNidhiDepositInTx(tx, actor, productCode, input);
  });
}
