import { createHash } from 'node:crypto';
import type { NidhiWithholdingPolicy, Prisma } from '@prisma/client';
import { computeCumulativeWithholding, deriveTaxYearCode, resolveExpectedStatutoryRegime, validateTaxRuleDefinition } from '../phase3Calculators';
import { z } from 'zod';
import { nidhiMoney } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import { DepositDecimal } from './terms';

import { claimTaxAttributionDelta } from './claimTaxReallocation';
import { legacyTaxReviewEnabled, verifyLegacyTaxPosting } from './legacyTaxReview';
export { NIDHI_V2_LEGACY_TAX_RECONCILIATION_FLAG } from './legacyTaxReview';

const recordedAllocation = z.array(z.object({ component: z.string(), amount: nidhiMoney, creditKey: z.string() }));

export async function resolveV2SettlementWithholding(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  input: { accountId: string; memberId: string; kind: string; triggerDate: Date; grossInterest: string;
    policy: NidhiWithholdingPolicy; beneficiaryClaim?: { id: string; panDigest: string } },
) {
  const { tenantId, appType, branchId } = actor;
  const company = { tenantId, appType };
  const { policy, triggerDate, memberId } = input;
  const isoDay = (date: Date) => date.toISOString().slice(0, 10);
  const date = isoDay(triggerDate);
  const taxYearCode = deriveTaxYearCode(date);
  const regime = resolveExpectedStatutoryRegime(date).regime;
  const { statutorySectionRef, thresholdMode, roundingMode } = policy;
  if (!policy.caEvidenceRef || !statutorySectionRef || policy.taxRegime !== regime || policy.taxYearCode !== taxYearCode ||
      policy.status !== 'APPROVED' || policy.aggregationScope !== 'COMPANY_PAN_TAX_YEAR' ||
      policy.residencyType !== 'RESIDENT' || policy.payeeCategory !== 'RESIDENT_INDIVIDUAL' ||
      policy.triggerEvent !== 'EARLIER_OF_CREDIT_OR_PAYMENT' ||
      !Array.isArray(policy.productScopesJson) || !policy.productScopesJson.includes(input.kind) ||
      (roundingMode !== 'HALF_UP' && roundingMode !== 'HALF_EVEN') ||
      (thresholdMode !== 'FULL_BASE_ON_CROSSING' && thresholdMode !== 'INCREMENTAL_ABOVE_THRESHOLD')) return null;
  const rules = {
    taxRegime: regime, thresholdMode, statutorySectionRef, appliesFrom: isoDay(policy.appliesFrom), appliesUntil: isoDay(policy.appliesUntil),
    aggregationScope: 'COMPANY_PAN_TAX_YEAR' as const, ratePct: policy.ratePct.toFixed(6), missingPanRatePct: policy.missingPanRatePct.toFixed(6),
    surchargeCessPct: policy.surchargeCessPct.toFixed(6), thresholdAmount: policy.thresholdAmount.toFixed(2),
  } satisfies Parameters<typeof validateTaxRuleDefinition>[0] & { thresholdAmount: string };
  if (!validateTaxRuleDefinition(rules).valid) return null;
  const member = await tx.nidhiMemberProfile.findFirst({
    where: { ...company, branchId, id: memberId, customer: { ...company, branchId, deletedAt: null } },
    select: { customer: { select: { pan: true, kycVerifiedAt: true } } },
  });
  const pan = member?.customer.pan?.trim().toUpperCase();
  if (!pan || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan) || !member?.customer.kycVerifiedAt) return null;
  const panDigest = createHash('sha256').update(pan).digest('hex');
  if (input.beneficiaryClaim && panDigest !== input.beneficiaryClaim.panDigest) return null;
  const year = Number(taxYearCode.slice(3, 7));
  const from = new Date(Date.UTC(year, 3, 1));
  const until = new Date(Date.UTC(year + 1, 3, 1));
  const matching = await tx.nidhiMemberProfile.findMany({
    where: { ...company, customer: { ...company, pan } }, select: { id: true },
  });
  const memberProfileId = { in: [...new Set([memberId, ...matching.map(row => row.id)])] };
  const [prior, declaration, priorPayouts, priorSettlement, legacyEnabled] = await Promise.all([
    tx.nidhiTaxEventLedger.findMany({
      where: { ...company, taxYearCode, parentTaxableEventId: null, OR: [{ memberProfileId }, { panDigest }] },
      orderBy: { id: 'asc' },
      select: { id: true, tenantId: true, appType: true, claimSettlementId: true, accountId: true, memberProfileId: true, financialEventId: true, branchId: true, triggerDate: true,
        sourceEventType: true, sourceEventId: true, panDigest: true, taxRegime: true,
        grossInterest: true, taxDeducted: true, netInterest: true, eventStatus: true },
    }),
    tx.nidhiTaxExemptionDeclaration.findFirst({
      where: { ...company, panDigest, taxYearCode, validFrom: { lte: triggerDate }, validUntil: { gte: triggerDate }, status: 'APPROVED' },
      select: { id: true },
    }),
    tx.nidhiPayoutObligation.findMany({
      where: { ...company, memberProfileId, sourceType: 'DEPOSIT_PERIOD', periodCutoff: { gte: from, lt: until },
        status: { notIn: ['CANCELLED', 'REVERSED'] } },
      select: { id: true, branchId: true, memberProfileId: true, accountId: true, status: true, grossAmount: true,
        taxAmount: true, netAmount: true, attempts: { where: { ...company, status: 'SETTLED' },
          select: { branchId: true, financialEventId: true, bankLineId: true, splitSettlementEventId: true, reversalEventId: true } } },
    }),
    tx.nidhiDepositSettlement.findMany({
      where: { ...company, businessDate: { gte: from, lt: until }, account: { ...company, memberProfileId },
        liabilityEventId: { not: null }, grossEarnedInterest: { gt: 0 } },
      select: { id: true, accountId: true, branchId: true, businessDate: true, settlementType: true, status: true,
        deathClaimId: true, liabilityEventId: true, grossEarnedInterest: true, interestAlreadyPaid: true, taxWithheld: true,
        account: { select: { memberProfileId: true } } },
    }),
    legacyTaxReviewEnabled(tx, tenantId),
  ]);
  if (declaration || (!legacyEnabled && priorPayouts.length) || prior.some(row => row.eventStatus !== 'BOOKED' ||
      row.triggerDate > triggerDate || (row.accountId === input.accountId && row.sourceEventType !== 'PERIODIC_PAYOUT') ||
      (!legacyEnabled && (!row.financialEventId || row.accountId === input.accountId)))) return null;

  const settlementById = new Map(priorSettlement.map(row => [row.id, row]));
  const payoutById = new Map(priorPayouts.map(row => [row.id, row]));
  const reviews = legacyEnabled ? await tx.nidhiLegacyTaxReview.findMany({
    where: { ...company, taxEventId: { in: prior.filter(row => !row.financialEventId).map(row => row.id) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, branchId: true, taxEventId: true, status: true, financialEventId: true },
  }) : [];
  type Match = { row: typeof prior[number]; id: string; bankLineId?: string; payoutId?: string; reviewId?: string };
  const reconciled = await Promise.all(prior.map(async (row): Promise<Match | null> => {
    const reviewed = reviews.find(review => review.taxEventId === row.id && review.branchId === row.branchId);
    if (reviewed) {
      if (reviewed.status !== 'APPROVED' || !reviewed.financialEventId || row.panDigest !== panDigest || row.taxRegime !== regime) return null;
      const matched = await verifyLegacyTaxPosting(tx, row, reviewed.financialEventId);
      return matched ? { row, ...matched, reviewId: reviewed.id } : null;
    }
    if (row.financialEventId && row.sourceEventType !== 'PERIODIC_PAYOUT') return { row, id: row.financialEventId };
    if (row.panDigest !== panDigest || row.taxRegime !== regime || !row.accountId ||
        !row.grossInterest.minus(row.taxDeducted).eq(row.netInterest)) return null;
    if (row.sourceEventType === 'PERIODIC_PAYOUT') {
      const payout = payoutById.get(row.sourceEventId);
      const attempt = payout?.attempts[0];
      if (payout?.status !== 'SETTLED' || payout.attempts.length !== 1 || attempt?.branchId !== row.branchId ||
          payout.branchId !== row.branchId || payout.accountId !== row.accountId || payout.memberProfileId !== row.memberProfileId ||
          !attempt.financialEventId || !attempt.bankLineId || attempt.splitSettlementEventId || attempt.reversalEventId ||
          (row.financialEventId && row.financialEventId !== attempt.financialEventId) ||
          !payout.grossAmount.eq(row.grossInterest) || !payout.taxAmount.eq(row.taxDeducted) || !payout.netAmount.eq(row.netInterest)) return null;
      return { row, id: attempt.financialEventId, bankLineId: attempt.bankLineId, payoutId: payout.id };
    }
    const settlement = settlementById.get(row.sourceEventId);
    const expectedType = row.sourceEventType === 'MATURITY_PAYOUT' ? 'MATURITY'
      : row.sourceEventType === 'CLOSURE_PAYOUT' ? 'PREMATURE_CLOSURE' : null;
    if (!expectedType || !settlement?.liabilityEventId || settlement.deathClaimId || settlement.settlementType !== expectedType ||
        !['PAYMENT_PENDING', 'UNCLAIMED', 'PAID', 'CLOSED'].includes(settlement.status) ||
        settlement.accountId !== row.accountId || settlement.branchId !== row.branchId ||
        settlement.account.memberProfileId !== row.memberProfileId ||
        !settlement.grossEarnedInterest.minus(settlement.interestAlreadyPaid).eq(row.grossInterest) ||
        !settlement.taxWithheld.eq(row.taxDeducted)) return null;
    return { row, id: settlement.liabilityEventId };
  }));
  if (reconciled.some(row => !row)) return null;
  const linked = reconciled.filter(row => row !== null);
  const eventIds = linked.map(row => row.id);
  if (new Set(eventIds).size !== eventIds.length) return null;
  const deathSettlements = priorSettlement.filter(row => row.deathClaimId).map(row => row.id);
  const [postings, adjustment, attributedClaims] = await Promise.all([
    tx.nidhiFinancialEvent.findMany({
      where: { ...company, id: { in: eventIds }, reversal: { is: null }, businessDate: { lte: triggerDate } },
      select: { id: true, branchId: true, kind: true, businessDate: true, subjectRef: true, sourceRef: true, bankEvidenceId: true, allocation: true },
    }),
    tx.nidhiTaxAdjustment.findFirst({
      where: { ...company, originalTaxEventId: { in: prior.map(row => row.id) }, approvedAt: { not: null } }, select: { id: true },
    }),
    deathSettlements.length ? tx.nidhiTaxEventLedger.findMany({
      where: { ...company, OR: [
        { sourceEventId: { in: deathSettlements }, sourceEventType: 'CLOSURE_PAYOUT' },
        { claimSettlementId: { in: deathSettlements }, sourceEventType: 'CLAIM_BENEFICIARY' },
      ], eventStatus: 'BOOKED', parentTaxableEventId: null, taxYearCode, panDigest: { not: null } },
      select: { sourceEventId: true, claimSettlementId: true, branchId: true, financialEventId: true, panDigest: true,
        grossInterest: true, taxDeducted: true },
    }) : [],
  ]);
  const duplicates = legacyEnabled && await tx.nidhiTaxEventLedger.count({ where: {
    ...company, financialEventId: { in: eventIds }, id: { notIn: prior.map(row => row.id) }, parentTaxableEventId: null, claimSettlementId: null,
  } });
  const byId = new Map(postings.map(row => [row.id, row]));
  const invalidPosting = linked.some(({ row, id, bankLineId, reviewId }) => {
    const event = byId.get(id);
    if (!event || event.branchId !== row.branchId) return true;
    if (row.claimSettlementId) return row.panDigest !== panDigest || event.subjectRef !== row.accountId ||
      event.businessDate.getTime() !== row.triggerDate.getTime();
    if (reviewId || (row.financialEventId && !bankLineId)) return false;
    if (event.subjectRef !== row.accountId || event.businessDate.getTime() !== row.triggerDate.getTime()) return true;
    if (bankLineId ? event.kind !== 'interest_paid' || event.bankEvidenceId !== bankLineId
      : !['fd_matured', 'rd_matured', 'fd_v2_preclosed', 'rd_v2_preclosed', 'fd_v2_taxed_maturity', 'rd_v2_taxed_maturity'].includes(event.kind)
        || event.sourceRef !== `settle-liab-${row.sourceEventId}`.slice(0, 128)) return true;
    const entries = recordedAllocation.safeParse(event.allocation);
    if (!entries.success) return true;
    const withholding = entries.data.find(entry => entry.component === 'withholding' && entry.creditKey === 'tds_payable');
    const netInterest = entries.data.find(entry => entry.component === (bankLineId ? 'net' : 'interest'));
    return !row.taxDeducted.eq(withholding?.amount ?? '0') || !row.netInterest.eq(netInterest?.amount ?? '0');
  });
  const coveredPayouts = new Set(linked.flatMap(entry => entry.payoutId ? [entry.payoutId] : []));
  if (duplicates || adjustment || invalidPosting || priorPayouts.some(payout => !coveredPayouts.has(payout.id)) ||
      priorSettlement.some(row => {
        if (!row.grossEarnedInterest.gt(row.interestAlreadyPaid) || byId.has(row.liabilityEventId!)) return false;
        const attributed = attributedClaims.filter(entry => (entry.claimSettlementId ?? entry.sourceEventId) === row.id &&
          entry.branchId === row.branchId && entry.financialEventId === row.liabilityEventId);
        if (attributed.length === 1 && !attributed[0].claimSettlementId) return attributed[0].panDigest === panDigest;
        return !attributed.length || attributed.some(entry => !entry.claimSettlementId || entry.panDigest === panDigest) ||
          !row.grossEarnedInterest.minus(row.interestAlreadyPaid).eq(attributed.reduce((sum, entry) => sum.plus(entry.grossInterest), new DepositDecimal(0))) ||
          !row.taxWithheld.eq(attributed.reduce((sum, entry) => sum.plus(entry.taxDeducted), new DepositDecimal(0)));
      })) return null;
  const totals = prior.reduce((sum, row) => ({
    gross: sum.gross.plus(row.grossInterest), tax: sum.tax.plus(row.taxDeducted),
  }), { gross: new DepositDecimal(0), tax: new DepositDecimal(0) });
  const attribution = await claimTaxAttributionDelta(tx, company, taxYearCode, regime, triggerDate, panDigest, prior.map(row => row.id));
  const effectiveGross = totals.gross.plus(attribution.gross);
  const effectiveTax = totals.tax.plus(attribution.tax);
  if (effectiveGross.lt(0) || effectiveTax.lt(0)) return null;
  const calculation = computeCumulativeWithholding({
    ...rules, taxYearCode, triggerDate: date, grossInterest: input.grossInterest, panVerified: true, roundingMode,
    priorCumulativeGross: effectiveGross.toFixed(2), priorCumulativeTax: effectiveTax.toFixed(2),
  });
  return { memberId, panDigest, taxYearCode, regime, statutorySectionRef, calculation, grossInterest: input.grossInterest,
    quoteEvidence: { policyId: policy.id, evidenceHash: policy.evidenceHash, priorTaxEventIds: prior.map(row => row.id),
      ...(input.beneficiaryClaim ? { deathClaimId: input.beneficiaryClaim.id, beneficiaryMemberId: memberId, beneficiaryPanDigest: panDigest } : {}),
      ...(legacyEnabled ? { reconciledTaxPostings: linked.filter(({ row, bankLineId }) => !row.financialEventId || bankLineId)
        .map(({ row, id, reviewId }) => ({ taxEventId: row.id, financialEventId: id, ...(reviewId ? { reviewId } : {}) })) } : {}),
      ...(attribution.reviewIds.length ? { taxReallocationIds: attribution.reviewIds } : {}),
      taxYearCode, calculation, rules, roundingMode } };
}
