import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { INTERNAL_PRODUCT_MODE, localProductScope } from '../internalProducts';
import { internalSlabs } from './internalSlabs';
import type { Prisma } from '@prisma/client';
import type { NidhiPolicyActor } from '../policyStore';
import { DepositDecimal, type NidhiDepositTerms } from './terms';
import { checkEquivalentClosureChart, elapsedRateSchedule, closureTermsMatchReviewedRule, inspectOrdinaryClosureCoverage,
  matchesCompanyClosureChart, matchesV2ClosureRevision, resolveV2ClosureRule } from './closureEvidence';
import { readFdClosureOverrideApproval, resolveApprovedFdClosureOverrides } from './closureOverrideApproval';

/**
 * New-version evidence gate only. No legal conclusion is implied by a
 * commercial quote. Require actual approved effective records and exact
 * named revisions rather than trusting a user-supplied evidence hash.
 */
export async function requireV2DepositPublicationEvidence(
  tx: Prisma.TransactionClient, actor: NidhiPolicyActor,
  terms: NidhiDepositTerms, date: Date,
  version?: { productId: string; effectiveTo: Date },
) {
  if (bankSession() && (terms.calculation !== 'DEPOSIT_V2' ||
      terms.settlementPolicy?.taxTreatment !== 'APPROVED_WITHHOLDING_POLICY')) throw Error('NIDHI_V2_APPROVED_POLICY_REFERENCES_REQUIRED');
  if (terms.calculation !== 'DEPOSIT_V2') return;
  const scope = { tenantId: actor.tenantId, appType: actor.appType };
  const profileRows = await tx.nidhiCompanyApplicabilityProfile.findMany({
    where: { ...scope, approvedAt: { not: null }, effectiveFrom: { lte: date },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: date } }] },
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
  if (bankSession() && (profile.isSyntheticTraining || tax?.isSyntheticNoWithholding ||
      tax?.taxRegime === 'SANDBOX_NO_WITHHOLDING' || closure?.status !== 'ACTIVE')) throw Error('NIDHI_V2_APPROVED_POLICY_REFERENCES_REQUIRED');
  if (!closure?.checkerId || closure.checkerId === closure.makerId || !tax?.checkerId || tax.checkerId === tax.makerId ||
      !disclosure?.checkerId || disclosure.checkerId === disclosure.makerId) throw new Error('NIDHI_V2_APPROVED_POLICY_REFERENCES_REQUIRED');
  if (terms.settlementPolicy?.prematureClosure?.policyMode === 'CLIENT_CUSTOM_SLAB' &&
      profile.id && profile.isSyntheticTraining && localProductScope(actor)) {
    internalSlabs(terms, terms.maximumMonths, profile.externalDepositRateCapPct.toFixed(6));
    return { mode: INTERNAL_PRODUCT_MODE, profileId: profile.id, closureRevisionId: closure.id,
      closureEvidenceHash: terms.settlementPolicy.evidenceHash, boundaryConvention: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE',
      slabMode: 'FINAL_ANNUAL_RATE', overrideIds: [] as string[] };
  }
  if (!matchesV2ClosureRevision(terms, closure)) {
    throw new Error('NIDHI_V2_APPROVED_CLOSURE_EVIDENCE_REQUIRED');
  }
  const custom = terms.settlementPolicy?.prematureClosure?.policyMode === 'CLIENT_CUSTOM_SLAB';
  if (custom !== Boolean(terms.closureChartDraft) || !matchesCompanyClosureChart(terms.closureChartDraft, closure.proposalChartJson)) {
    throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
  }
  const rule = closure.monthConvention === 'EXACT_CALENDAR_MONTH'
    ? await resolveV2ClosureRule(tx, actor, date.toISOString().slice(0, 10), null, closure.sourceClauseRef) : null;
  if (custom) {
    if (!rule) throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
    const approved = terms.kind === 'FD' ? await readFdClosureOverrideApproval(tx, closure) : null;
    let parameters = rule.parameters;
    if (approved) {
      if (!closure.proposalChartJson || !version || version.effectiveTo > closure.effectiveTo) {
        throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
      }
      const verified = await resolveApprovedFdClosureOverrides(tx, closure, date.toISOString().slice(0, 10), rule, version.productId);
      if (verified.overrideIds.length !== approved.length || verified.overrideIds.some((id, index) => id !== approved[index])) {
        throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
      }
      const ordinarySchedule = elapsedRateSchedule.parse(closure.elapsedRateScheduleJson);
      const coverage = inspectOrdinaryClosureCoverage({
        minLockInMonths: closure.minLockInMonths, noInterestBeforeMonths: closure.noInterestBeforeMonths,
        penaltyRateReductionPct: closure.penaltyRateReductionPct.toFixed(6), elapsedRates: ordinarySchedule,
      }, [terms.maximumMonths], profile.externalDepositRateCapPct.toFixed(6), verified.parameters);
      if (!coverage.valid) throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
      parameters = verified.parameters;
    }
    if (!closureTermsMatchReviewedRule(closure, parameters) ||
        !checkEquivalentClosureChart(terms.closureChartDraft, closure.elapsedRateScheduleJson, parameters, terms.maximumMonths)) {
      throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
    }
    return { closureRevisionId: closure.id, closureEvidenceHash: closure.evidenceHash, rule: rule.evidence,
      ...(approved ? { overrideIds: approved } : {}) };
  }
  const ordinaryClosure = terms.settlementPolicy?.prematureClosure;
  if (!ordinaryClosure || !rule || !closureTermsMatchReviewedRule(closure, rule.parameters)) {
    throw new Error('NIDHI_V2_APPROVED_CLOSURE_EVIDENCE_REQUIRED');
  }
  const permittedTenures = terms.allowedTenures && terms.allowedTenures.length > 0
    ? terms.allowedTenures
    : [terms.maximumMonths];
  const coverage = inspectOrdinaryClosureCoverage(
    ordinaryClosure,
    permittedTenures,
    profile.externalDepositRateCapPct.toFixed(6),
    rule.parameters,
  );
  if (!coverage.valid) {
    throw new Error(`NIDHI_V2_ORDINARY_CLOSURE_COVERAGE_INVALID:${coverage.issues.join(';')}`);
  }
  return { closureRevisionId: closure.id, closureEvidenceHash: closure.evidenceHash, rule: rule.evidence };
}
