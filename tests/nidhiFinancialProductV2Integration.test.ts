import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { calculateDepositPreview, cumulativeDepositInterest, depositQuoteHash } from '../lib/nidhi/deposits/calculation';
import { depositTerms, depositProductTermsV2, validateDepositTerms, type NidhiDepositTermsV2 } from '../lib/nidhi/deposits/terms';
import { buildDepositCalculationTrace } from '../lib/nidhi/deposits/calculationTrace';
import { illustrateDepositScheme } from '../lib/nidhi/deposits/schemePreview';
import { requireV2DepositPublicationEvidence } from '../lib/nidhi/deposits/v2Publication';
import { canonicalLoanSchemeDraftSchema } from '../lib/nidhi/loanSchemes';
import { evaluateLoanSchemeProposal, canonicalLoanSchemePreviewInput } from '../lib/nidhi/loanSchemePreview';
import { readDepositCalculationVersion } from '../lib/nidhi/deposits/calculationVersion';

const evidenceHash = 'a5'.repeat(32);
const limit = { minimumFdMonths: 6, minimumRdMonths: 12, maximumMonths: 60, maximumRate: new Prisma.Decimal('12.5') };
const base = {
  currency: 'INR', minimumMonths: 12, maximumMonths: 12, minimumAmount: '1000', maximumAmount: '100000',
  rateBands: [{ minMonths: 12, maxMonths: 12, minAmount: '1000', maxAmount: '100000', annualRate: '8' }],
  calculation: 'DEPOSIT_V2', calculationEngineVersion: 'DEPOSIT_V2', kind: 'FD', rateBasis: 'NOMINAL_ANNUAL_PCT',
  interestMethod: 'COMPOUND', dayCountConvention: 'ACTUAL_365', compoundingFrequency: 'MONTHLY',
  payoutFrequency: 'MATURITY', rounding: 'HALF_UP', contributionFrequency: 'LUMP_SUM', firstContribution: 'OPENING',
  monthEnd: 'CLAMP', calendar: { version: 'cal-verified', holidays: [], nonWorkingWeekdays: [],
    maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
  partialContributions: false, earlyContributions: false, lateContributions: false,
  closurePolicyRef: 'closure-revision', taxPolicyRef: 'tax-revision', disclosureVersionRef: 'disc-revision',
  settlementPolicy: { taxTreatment: 'APPROVED_WITHHOLDING_POLICY', evidenceHash,
    prematureClosure: { policyMode: 'STATUTORY_RULE_13_6', minLockInMonths: 3, noInterestBeforeMonths: 6,
      penaltyRateReductionPct: '2', elapsedRates: [{ fromMonths: 6, toMonths: 12, annualRate: '8' }] } },
};
const input = { openedOn: '2026-01-01', tenureMonths: 12, amount: '100000' };
const sourceChart = {
  sourceLabel: 'Monthly Interest', sourceRatePct: '10.25', rateInterpretation: 'PENDING_CLIENT_CONFIRMATION',
  slabMode: 'PENDING_CLIENT_CONFIRMATION', boundaryConvention: 'PENDING_CLIENT_CONFIRMATION',
  rows: [
    { sourceLabel: '1 to 3 Months', fromMonths: 1, toMonths: 3, ratePct: '2.55' },
    { sourceLabel: '3 to 6 Months', fromMonths: 3, toMonths: 6, ratePct: '5.10' },
    { sourceLabel: '6 to 9 Months', fromMonths: 6, toMonths: 9, ratePct: '7.65' },
    { sourceLabel: '9 to 12 Months', fromMonths: 9, toMonths: 12, ratePct: '8.25' },
  ],
};

test('V2 full approved terms parse independently, survive JSON persistence, and preserve contract quote hash', () => {
  const terms = depositProductTermsV2.parse(base);
  validateDepositTerms('FD', terms, limit);
  const loaded = depositTerms.parse(JSON.parse(JSON.stringify(terms)));
  assert.deepEqual(loaded, terms);
  assert.equal(readDepositCalculationVersion(loaded).version, 'DEPOSIT_V2');
  const quote = calculateDepositPreview(loaded, input);
  assert.equal(quote.calculation, 'DEPOSIT_V2');
  assert.equal(quote.grossInterest, '8299.94');
  assert.equal(depositQuoteHash('scheme-1', quote), depositQuoteHash('scheme-1', calculateDepositPreview(terms, input)));
  assert.notEqual(depositQuoteHash('scheme-1', quote), depositQuoteHash('scheme-2', quote));
});

for (const frequency of ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'CUSTOM']) {
  test(`V2 persisted FD ${frequency}: preview, maturity and accrual share same interest`, () => {
    const terms = depositTerms.parse({ ...base, compoundingFrequency: frequency, ...(frequency === 'CUSTOM' ? { customCompoundingIntervalMonths: 2 } : {}) });
    const quote = calculateDepositPreview(terms, input);
    assert.equal(cumulativeDepositInterest(terms, quote, quote.maturityDate, quote.contributions).toFixed(2), quote.grossInterest);
    const trace = buildDepositCalculationTrace(terms, input);
    assert.equal(trace.steps.at(-1)?.cumulativeInterest, quote.grossInterest);
    assert.equal(trace.calculationEngineVersion, 'DEPOSIT_V2');
    assert.ok(trace.v2Segments?.length);
  });
}

test('V2 actual RD corrected received contribution amounts recalculate at funded dates', () => {
  const terms = depositTerms.parse({ ...base, kind: 'RD', contributionFrequency: 'MONTHLY', partialContributions: true, lateContributions: true });
  validateDepositTerms('RD', terms, limit);
  const quote = calculateDepositPreview(terms, { ...input, amount: '5000' });
  const actual = quote.contributions.map(row => ({ ...row, id: 'receipt-' + row.valueDate }));
  assert.equal(cumulativeDepositInterest(terms, quote, quote.maturityDate, actual).toFixed(2), '2675.44');
  const corrected = actual.filter(row => row.valueDate !== '2026-02-01');
  assert.equal(cumulativeDepositInterest(terms, quote, quote.maturityDate, corrected).toFixed(2), '2296.98');
  const late = actual.map(row => row.valueDate === '2026-02-01' ? { ...row, valueDate: '2026-02-11' } : row);
  assert.equal(cumulativeDepositInterest(terms, quote, quote.maturityDate, late).toFixed(2), '2663.71');
});

test('V2 half-yearly simple payout quote and actual cumulative accrued reconcile without prior compounding', () => {
  const terms = depositTerms.parse({ ...base, interestMethod: 'SIMPLE', compoundingFrequency: 'NONE', payoutFrequency: 'HALF_YEARLY' });
  const quote = calculateDepositPreview(terms, input);
  assert.deepEqual(quote.payouts.map(row => row.grossInterest), ['3967.12', '4032.88']);
  const first = cumulativeDepositInterest(terms, quote, '2026-07-01', quote.contributions);
  assert.equal(first.toFixed(2), '3967.12');
  assert.equal(cumulativeDepositInterest(terms, quote, quote.maturityDate, quote.contributions).minus(first).toFixed(2), '4032.88');
});

test('V2 scheme kind and compound periodic combinations fail closed, unknown tagged terms cannot fall back', () => {
  assert.throws(() => validateDepositTerms('RD', depositTerms.parse(base), limit), /TERMS_UNSUPPORTED/);
  assert.equal(depositTerms.safeParse({ ...base, payoutFrequency: 'HALF_YEARLY' }).success, false);
  assert.equal(depositTerms.safeParse({ ...base, calculationEngineVersion: 'DEPOSIT_V_UNKNOWN' }).success, false);
  assert.equal(depositTerms.safeParse({ ...base, calculation: 'COMPOUND_QUARTERLY_ACTUAL_365' }).success, false);
});

test('V2 draft retains the exact requested chart and over-cap rates, publication independently rejects conflicts', () => {
  const terms = depositProductTermsV2.parse({ ...base, closureChartDraft: sourceChart,
    rateBands: [{ ...base.rateBands[0], annualRate: '15.00' }] });
  assert.deepEqual(terms.closureChartDraft, sourceChart);
  assert.doesNotThrow(() => validateDepositTerms('FD', terms, limit, { proposalOnly: true }));
  assert.throws(() => validateDepositTerms('FD', terms, limit), /CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED/);
  const quote = illustrateDepositScheme({ kind: 'FD', terms, ...input }, limit);
  assert.equal(quote.liveExecutionAllowed, false);
  assert.equal(quote.annualRate, '15.000000');
  assert.equal(quote.closure?.diagnostics.includes('NIDHI_CLOSURE_RATE_BASIS_UNCONFIRMED'), true);
  assert.equal('quoteHash' in quote, false);
});

test('V2 draft out-of-policy tenure saved but not active; rate cap remains enforced for no-chart approval', () => {
  const proposal = depositTerms.parse({ ...base, minimumMonths: 3, maximumMonths: 3,
    rateBands: [{ ...base.rateBands[0], minMonths: 3, maxMonths: 3, annualRate: '13' }] });
  validateDepositTerms('FD', proposal, limit, { proposalOnly: true });
  assert.throws(() => validateDepositTerms('FD', proposal, limit), /TENURE_LIMIT/);
  const highRate = depositTerms.parse({ ...base, rateBands: [{ ...base.rateBands[0], annualRate: '13' }] });
  assert.throws(() => validateDepositTerms('FD', highRate, limit), /RATE_LIMIT/);
});

test('V2 declared closure interpretation yields draft-only client rate, no penalty double-counting', () => {
  const terms = depositTerms.parse({ ...base, closureChartDraft: { ...sourceChart, rateInterpretation: 'NOMINAL_ANNUAL_PCT',
    slabMode: 'FINAL_ANNUAL_RATE', boundaryConvention: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE' } });
  const p = illustrateDepositScheme({ kind: 'FD', terms, ...input, closureDate: '2026-07-20' }, limit);
  assert.equal(p.liveExecutionAllowed, false);
  assert.ok(p.closure && 'quote' in p.closure);
  assert.equal(p.closure.quote?.proposedGrossInterest, '4191.78');
  assert.equal(p.closure.quote?.netPayable, null);
});

test('V2 approved rate/reference evidence gate fails closed on missing or mismatched scoped facts', async () => {
  const actor = { tenantId: 'tenant-a', appType: 'microlending', branchId: 'branch-a', userId: 'checker', role: 'admin' };
  const date = new Date('2026-01-01T00:00:00Z');
  const terms: NidhiDepositTermsV2 = depositProductTermsV2.parse(base);
  let profiles: Array<Record<string, unknown>> = [];
  let closure: Record<string, unknown> | null = null;
  let tax: Record<string, unknown> | null = null;
  let disclosure: Record<string, unknown> | null = null;
  const tx = {
    nidhiCompanyApplicabilityProfile: { findMany: async () => profiles },
    nidhiClosurePolicyRevision: { findFirst: async (args: { where: Record<string, unknown> }) => {
      assert.equal(args.where.branchId, actor.branchId); assert.equal(args.where.id, terms.closurePolicyRef); return closure;
    } },
    nidhiWithholdingPolicy: { findFirst: async () => tax },
    nidhiDisclosureTemplateRevision: { findFirst: async () => disclosure },
  } as unknown as Prisma.TransactionClient;
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, terms, date), /RATE_EVIDENCE_REQUIRED/);
  profiles = [{ checkerId: 'check', makerId: 'make', externalDepositRateCapPct: new Prisma.Decimal('12.5'),
    externalRateSourceRef: 'verified-source', externalRateEffectiveFrom: date, externalRateEffectiveTo: new Date('2027-01-01T00:00:00Z') }];
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, terms, date), /APPROVED_POLICY_REFERENCES_REQUIRED/);
  closure = { makerId: 'make', checkerId: 'check', evidenceHash, minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: new Prisma.Decimal(2) };
  tax = disclosure = { makerId: 'make', checkerId: 'check' };
  await requireV2DepositPublicationEvidence(tx, actor, terms, date);
  closure = { ...closure, proposalChartJson: sourceChart };
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, terms, date), /CUSTOM_CLOSURE/);
  closure = { ...closure, proposalChartJson: null };
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, depositProductTermsV2.parse({ ...base, closureChartDraft: sourceChart }), date), /CUSTOM_CLOSURE/);
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, depositProductTermsV2.parse({ ...base, settlementPolicy: { ...base.settlementPolicy, evidenceHash: undefined } }), date), /APPROVED_CLOSURE_EVIDENCE_REQUIRED/);
});

const loanBase = {
  schemeCode: 'loan-v2', name: 'Loan scheme V2', lendingTermsId: 'terms-1', collateralClass: 'GOLD',
  effectiveFrom: '2026-01-01', effectiveTo: '2027-01-01', minPrincipal: '1000', maxPrincipal: '100000',
  minTenureMonths: 3, maxTenureMonths: 12, annualRatePct: '10.123456', maxLtvPct: '75.00',
  pricingMethod: 'REDUCING_BALANCE_V2', repaymentFrequency: 'QUARTERLY', evidenceHash,
  allocationOrder: ['CHARGES', 'INTEREST', 'PRINCIPAL'],
  calculationTerms: { calculationEngineVersion: 'LOAN_V2', interestMethod: 'REDUCING_BALANCE',
    interestAccrualBasis: 'EQUAL_MONTH', repaymentMethod: 'EMI', repaymentFrequency: 'QUARTERLY', rounding: 'HALF_UP', monthEnd: 'CLAMP' },
};
test('Lending V2 draft preserves exact high precision and validates allocation and pricing tags', () => {
  assert.equal(canonicalLoanSchemeDraftSchema.parse(loanBase).annualRatePct, '10.123456');
  assert.equal(canonicalLoanSchemeDraftSchema.safeParse({ ...loanBase, pricingMethod: 'REDUCING_BALANCE_EQUAL_MONTH' }).success, false);
  assert.equal(canonicalLoanSchemeDraftSchema.safeParse({ ...loanBase, repaymentFrequency: 'MONTHLY' }).success, false);
  assert.equal(canonicalLoanSchemeDraftSchema.safeParse({ ...loanBase, allocationOrder: ['PRINCIPAL', 'PRINCIPAL', 'CHARGES'] }).success, false);
  assert.equal(canonicalLoanSchemeDraftSchema.safeParse({ ...loanBase, calculationTerms: { ...loanBase.calculationTerms, interestMethod: 'FLAT' } }).success, false);
});

test('Lending V2 preview input is scheme bound and rejects rate injection and arbitrary economic fields', () => {
  const input = { schemeVersionId: 'scheme-1', principal: '10000.00', tenureMonths: 12, startDate: '2026-01-01' };
  assert.equal(canonicalLoanSchemePreviewInput.safeParse(input).success, true);
  assert.equal(canonicalLoanSchemePreviewInput.safeParse({ ...input, annualRatePct: '1' }).success, false);
  assert.equal(canonicalLoanSchemePreviewInput.safeParse({ ...input, repaymentMethod: 'FLAT' }).success, false);
});

test('Lending V2 proposal detects missing rate evidence, exact spread and company bounds without rewriting proposed values', () => {
  const proposal = { annualRatePct: '15.500001', maxLtvPct: '81', maxTenureMonths: 13, maxPrincipal: '100000',
    collateralClass: 'GOLD', companyMaxLtvPct: '75', companyMaxTenureMonths: 12, companyMaxExposure: '90000',
    companyMaxSpreadPct: '7.5', highestOfferedDepositRatePct: '8' };
  const result = evaluateLoanSchemeProposal(proposal);
  assert.equal(result.maximumRatePct, '15.500000');
  assert.ok(result.diagnostics.includes('NIDHI_STATUTORY_RATE_CAP_EXCEEDED'));
  assert.ok(result.diagnostics.includes('NIDHI_LOAN_SCHEME_EXCEEDS_TERMS_BOUNDS'));
  assert.equal(proposal.annualRatePct, '15.500001');
  assert.ok(evaluateLoanSchemeProposal({ ...proposal, highestOfferedDepositRatePct: null }).diagnostics.includes('NIDHI_LOAN_RATE_EVIDENCE_REQUIRED'));
});
