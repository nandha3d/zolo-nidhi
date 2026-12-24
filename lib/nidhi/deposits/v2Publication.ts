import type { Prisma } from '@prisma/client';
import type { NidhiPolicyActor } from '../policyStore';
import { DepositDecimal, type NidhiDepositTerms } from './terms';

/**
 * New-version evidence gate only. No legal conclusion is implied by a
 * commercial quote. Require actual approved effective records and exact
 * named revisions rather than trusting a user-supplied evidence hash.
 */
export async function requireV2DepositPublicationEvidence(
  tx: Prisma.TransactionClient, actor: NidhiPolicyActor,
  terms: NidhiDepositTerms, date: Date,
) {
  if (terms.calculation !== 'DEPOSIT_V2') return;
  const scope = { tenantId: actor.tenantId, appType: actor.appType };
  const profileRows = await tx.nidhiCompanyApplicabilityProfile.findMany({
    where: { ...scope, approvedAt: { not: null }, effectiveFrom: { lte: date }, effectiveTo: { gt: date } },
    take: 2,
  });
  const profile = profileRows[0];
  if (profileRows.length !== 1 || !profile.checkerId || profile.checkerId === profile.makerId ||
      !profile.externalDepositRateCapPct || !profile.externalRateSourceRef ||
      !profile.externalRateEffectiveFrom || !profile.externalRateEffectiveTo ||
      profile.externalRateEffectiveFrom > date || profile.externalRateEffectiveTo <= date) {
    throw new Error('NIDHI_V2_DEPOSIT_RATE_EVIDENCE_REQUIRED');
  }
  if (terms.rateBands.some(b => new DepositDecimal(b.annualRate).gt(profile.externalDepositRateCapPct!))) {
    throw new Error('NIDHI_DEPOSIT_RATE_LIMIT');
  }
  const [closure, tax, disclosure] = await Promise.all([
    tx.nidhiClosurePolicyRevision.findFirst({ where: { ...scope, branchId: actor.branchId, id: terms.closurePolicyRef,
      depositKind: terms.kind, approvedAt: { not: null }, effectiveFrom: { lte: date }, effectiveTo: { gt: date } } }),
    tx.nidhiWithholdingPolicy.findFirst({ where: { ...scope, id: terms.taxPolicyRef, approvedAt: { not: null },
      appliesFrom: { lte: date }, appliesUntil: { gt: date }, OR: [{ branchId: actor.branchId }, { branchId: null }] } }),
    tx.nidhiDisclosureTemplateRevision.findFirst({ where: { ...scope, branchId: actor.branchId, id: terms.disclosureVersionRef,
      category: 'DISCLOSURES', depositKind: { in: [terms.kind, 'ALL'] }, approvedAt: { not: null }, effectiveFrom: { lte: date }, effectiveTo: { gt: date } } }),
  ]);
  if (!closure?.checkerId || closure.checkerId === closure.makerId || !tax?.checkerId || tax.checkerId === tax.makerId ||
      !disclosure?.checkerId || disclosure.checkerId === disclosure.makerId) throw new Error('NIDHI_V2_APPROVED_POLICY_REFERENCES_REQUIRED');
  const requested = terms.settlementPolicy?.prematureClosure;
  if (!requested || !terms.settlementPolicy?.evidenceHash || terms.settlementPolicy.evidenceHash !== closure.evidenceHash ||
      requested.minLockInMonths !== closure.minLockInMonths ||
      requested.noInterestBeforeMonths !== closure.noInterestBeforeMonths ||
      !new DepositDecimal(requested.penaltyRateReductionPct).eq(closure.penaltyRateReductionPct)) {
    throw new Error('NIDHI_V2_APPROVED_CLOSURE_EVIDENCE_REQUIRED');
  }
  if (closure.proposalChartJson || terms.closureChartDraft || terms.settlementPolicy?.prematureClosure?.policyMode === 'CLIENT_CUSTOM_SLAB') {
    throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
  }
}
