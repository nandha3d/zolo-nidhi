import type { Prisma } from '@prisma/client';
import type { NidhiPolicyActor } from '../policyStore';
import { DepositDecimal, type NidhiDepositTerms } from './terms';
import { checkEquivalentClosureChart, closureTermsMatchReviewedRule, inspectOrdinaryClosureCoverage,
  matchesCompanyClosureChart, matchesV2ClosureRevision, resolveV2ClosureRule } from './closureEvidence';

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
  if (!closure?.checkerId || closure.checkerId === closure.makerId || !tax?.checkerId || tax.checkerId === tax.makerId ||
      !disclosure?.checkerId || disclosure.checkerId === disclosure.makerId) throw new Error('NIDHI_V2_APPROVED_POLICY_REFERENCES_REQUIRED');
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
    if (!rule || !closureTermsMatchReviewedRule(closure, rule.parameters) ||
        !checkEquivalentClosureChart(terms.closureChartDraft, closure.elapsedRateScheduleJson, rule.parameters, terms.maximumMonths)) {
      throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
    }
    return { closureRevisionId: closure.id, closureEvidenceHash: closure.evidenceHash, rule: rule.evidence };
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
