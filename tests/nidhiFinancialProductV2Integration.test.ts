import { illustrateInternalFd } from '../lib/nidhi/deposits/internalFdPreview';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { calculateDepositPreview, cumulativeDepositInterest, depositQuoteHash } from '../lib/nidhi/deposits/calculation';
import { depositTerms, depositProductTermsV2, validateDepositTerms, type NidhiDepositTermsV2 } from '../lib/nidhi/deposits/terms';
import { buildDepositCalculationTrace } from '../lib/nidhi/deposits/calculationTrace';
import { illustrateDepositScheme } from '../lib/nidhi/deposits/schemePreview';
import { requireV2DepositPublicationEvidence } from '../lib/nidhi/deposits/v2Publication';
import { FD_CLOSURE_OVERRIDE_APPROVAL_ACTION, NIDHI_FD_V2_CLOSURE_OVERRIDES_FLAG,
  resolveApprovedFdClosureOverrides } from '../lib/nidhi/deposits/closureOverrideApproval';
import { canonicalLoanSchemeDraftSchema } from '../lib/nidhi/loanSchemes';
import { evaluateLoanSchemeProposal, canonicalLoanSchemePreviewInput } from '../lib/nidhi/loanSchemePreview';
import { readDepositCalculationVersion } from '../lib/nidhi/deposits/calculationVersion';
import { calculateNidhiLoanV2Schedule, nidhiLoanCalculationV2Schema } from '../lib/nidhi/lendingCalculationV2';
import { simulateNidhiLoanServicing } from '../lib/nidhi/lendingServicingPreview';
import { previewConditionalLoanSchedule } from '../lib/nidhi/lendingConditionalPreview';
import { checkEquivalentClosureChart, compareOrdinaryV2Closure, compareV2ClosureWithReviewedRule, resolveV2ClosureRule, v2ClosureElapsedMonths } from '../lib/nidhi/deposits/closureEvidence';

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
  const from = new Date('2026-01-01T00:00:00Z');
  const until = new Date('2027-01-01T00:00:00Z');
  const policy = { id: 'policy', versionCode: 'NIDHI-POLICY-1', legalEntityRef: 'CIN-REVIEWED', legalRegime: 'NIDHI',
    appliesFrom: from, appliesUntil: until, approval: { approvedAt: from, evidenceHash },
    sourceRegister: [{ ruleId: 'N08', url: 'https://www.mca.gov.in/Ministry/pdf/NidhiRules_01072019.pdf', reviewStatus: 'PROFESSIONALLY_REVIEWED' }] };
  const bundle = { id: 'bundle', bundleCode: 'RULES-1', bundleDigest: evidenceHash, reviewStatus: 'PUBLISHED_PROFESSIONAL',
    clauseRevisionIdsJson: ['clause'], effectiveFrom: from, effectiveTo: until };
  const clause = { id: 'clause', sourceArtifactId: 'artifact', curatorId: 'curator', reviewerId: 'professional',
    applicableCohortsJson: ['COHORT'], commandsJson: ['closeDeposit'], parameterDigest: evidenceHash,
    parametersJson: { lockInMonths: 3, zeroInterestUntilMonths: 6, earlyClosureRatePenaltyPct: '2.00' } };
  const artifact = { id: 'artifact', checksumSha256: evidenceHash, curatorId: 'curator', reviewerId: 'reviewer' };
  const tx = {
    nidhiPolicyVersion: { findMany: async () => [policy] },
    auditLog: { findMany: async () => [] },
    appSetting: { findUnique: async () => null },
    nidhiCompanyApplicabilityProfile: {
      findMany: async () => profiles,
      findFirst: async () => profiles[0] ? {
        id: 'profile', cohort: 'COHORT', revision: 1, operatingStatus: 'OPERATING', approvedAt: from,
        effectiveFrom: from, effectiveTo: until, ...profiles[0],
      } : null,
    },
    nidhiRegulatoryBundle: { findMany: async () => [bundle] },
    nidhiStatutoryClauseRevision: { findMany: async () => [clause] },
    nidhiRegulatorySourceArtifact: { findFirst: async () => artifact },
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
  closure = { id: 'closure-rev-1', makerId: 'make', checkerId: 'check', evidenceHash, minLockInMonths: 3, noInterestBeforeMonths: 6,
    penaltyRateReductionPct: new Prisma.Decimal(2), elapsedRateScheduleJson: [{ fromMonths: 6, toMonths: 12, annualRate: '8.000000' }],
    monthConvention: 'EXACT_CALENDAR_MONTH', sourceClauseRef: 'WP29-CLAUSE-D-10' };
  tax = disclosure = { makerId: 'make', checkerId: 'check' };
  const approvedEvidence = await requireV2DepositPublicationEvidence(tx, actor, terms, date);
  assert.equal(approvedEvidence?.closureRevisionId, 'closure-rev-1');
  assert.equal(approvedEvidence?.rule.sourceDigest, evidenceHash);
  // WP2 regression: 12-month ordinary FD with only month 6 covered must reject at publication, validation, and preview diagnostics.
  const gappedTerms = depositProductTermsV2.parse({
    ...base, settlementPolicy: { ...base.settlementPolicy, prematureClosure: {
      ...base.settlementPolicy.prematureClosure, elapsedRates: [{ fromMonths: 6, toMonths: 6, annualRate: '8' }],
    } },
  });
  const draftGapPreview = illustrateDepositScheme({ kind: 'FD', terms: gappedTerms, ...input }, limit);
  assert.equal(draftGapPreview.liveExecutionAllowed, false);
  assert.equal(draftGapPreview.quoteOnly, true);
  assert.deepEqual(draftGapPreview.ordinaryClosureCoverage?.missingMonths, [7, 8, 9, 10, 11]);
  assert.throws(() => validateDepositTerms('FD', gappedTerms, limit), /NIDHI_DEPOSIT_CLOSURE_COVERAGE_GAP:7,8,9,10,11/);
  closure = { ...closure, elapsedRateScheduleJson: [{ fromMonths: 6, toMonths: 6, annualRate: '8.000000' }] };
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, gappedTerms, date), /NIDHI_V2_ORDINARY_CLOSURE_COVERAGE_INVALID/);
  // Contiguous [6..11] excluding maturity month 12 passes ordinary coverage.
  const exactPreMaturity = depositProductTermsV2.parse({
    ...base, settlementPolicy: { ...base.settlementPolicy, prematureClosure: {
      ...base.settlementPolicy.prematureClosure, elapsedRates: [{ fromMonths: 6, toMonths: 11, annualRate: '8' }],
    } },
  });
  closure = { ...closure, elapsedRateScheduleJson: [{ fromMonths: 6, toMonths: 11, annualRate: '8.000000' }] };
  assert.doesNotThrow(() => validateDepositTerms('FD', exactPreMaturity, limit));
  await requireV2DepositPublicationEvidence(tx, actor, exactPreMaturity, date);
  // Minimum 6m FD with zero-interest window [0..5] has no eligible premature month requiring an interest rate.
  const minTenure = depositProductTermsV2.parse({
    ...base, minimumMonths: 6, maximumMonths: 6,
    rateBands: [{ ...base.rateBands[0], minMonths: 6, maxMonths: 6 }],
    settlementPolicy: { ...base.settlementPolicy, prematureClosure: {
      ...base.settlementPolicy.prematureClosure, elapsedRates: [],
    } },
  });
  assert.doesNotThrow(() => validateDepositTerms('FD', minTenure, limit));
  // Sparse allowed tenures [12, 36] must cover all premature months 6..35.
  const sparseGap = depositProductTermsV2.parse({
    ...base, minimumMonths: 12, maximumMonths: 36, allowedTenures: [12, 36],
    rateBands: [
      { ...base.rateBands[0], minMonths: 12, maxMonths: 12 },
      { ...base.rateBands[0], minMonths: 36, maxMonths: 36 },
    ],
    settlementPolicy: { ...base.settlementPolicy, prematureClosure: {
      ...base.settlementPolicy.prematureClosure,
      elapsedRates: [
        { fromMonths: 6, toMonths: 23, annualRate: '8' },
        { fromMonths: 25, toMonths: 35, annualRate: '8' },
      ],
    } },
  });
  assert.throws(() => validateDepositTerms('FD', sparseGap, limit), /NIDHI_DEPOSIT_CLOSURE_COVERAGE_GAP:24/);
  // Missing reviewed monthConvention fails closed for ordinary schemes too.
  closure = { ...closure, monthConvention: '30_DAY_MONTH', elapsedRateScheduleJson: [{ fromMonths: 6, toMonths: 12, annualRate: '8.000000' }] };
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, terms, date), /APPROVED_CLOSURE_EVIDENCE_REQUIRED/);
  closure = { ...closure, monthConvention: 'EXACT_CALENDAR_MONTH' };
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, depositProductTermsV2.parse({
    ...base, settlementPolicy: { ...base.settlementPolicy, prematureClosure: {
      ...base.settlementPolicy.prematureClosure, elapsedRates: [{ fromMonths: 6, toMonths: 12, annualRate: '9' }],
    } },
  }), date), /APPROVED_CLOSURE_EVIDENCE_REQUIRED/);
  closure = { ...closure, proposalChartJson: sourceChart };
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, terms, date), /CUSTOM_CLOSURE/);
  closure = { ...closure, proposalChartJson: null };
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, depositProductTermsV2.parse({ ...base, closureChartDraft: sourceChart }), date), /CUSTOM_CLOSURE/);
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, depositProductTermsV2.parse({ ...base, settlementPolicy: { ...base.settlementPolicy, evidenceHash: undefined } }), date), /APPROVED_CLOSURE_EVIDENCE_REQUIRED/);
});

test('V2 ordinary closure compares boundaries and six-decimal penalties against reviewed rule parameters', () => {
  const closure = depositProductTermsV2.parse(base).settlementPolicy!.prematureClosure!;
  const rule = { lockInMonths: 3, zeroInterestUntilMonths: 6, earlyClosureRatePenaltyPct: '2.000000' };
  assert.deepEqual(compareOrdinaryV2Closure(closure, rule, 2), { status: 'LOCKED' });
  assert.deepEqual(compareOrdinaryV2Closure(closure, rule, 3), { status: 'MATCH', annualRatePct: '0.000000' });
  assert.deepEqual(compareOrdinaryV2Closure(closure, rule, 5), { status: 'MATCH', annualRatePct: '0.000000' });
  assert.deepEqual(compareOrdinaryV2Closure(closure, rule, 6), { status: 'MATCH', annualRatePct: '6.000000' });
  assert.deepEqual(compareOrdinaryV2Closure(closure, rule, 13), { status: 'MISSING_RATE' });
  assert.deepEqual(compareOrdinaryV2Closure(closure, { ...rule, earlyClosureRatePenaltyPct: '2.000001' }, 6), { status: 'CONFLICT' });
  assert.deepEqual(compareOrdinaryV2Closure({ ...closure, noInterestBeforeMonths: 7 }, rule, 6), { status: 'CONFLICT' });
  assert.deepEqual(compareOrdinaryV2Closure({ ...closure, elapsedRates: [...closure.elapsedRates, ...closure.elapsedRates] }, rule, 6),
    { status: 'MISSING_RATE' });
  assert.equal(v2ClosureElapsedMonths('2026-02-28', '2026-05-28', 'CLAMP'), 3);
  assert.equal(v2ClosureElapsedMonths('2026-02-28', '2026-05-28', 'PRESERVE_END'), 2);
  assert.equal(v2ClosureElapsedMonths('2026-02-28', '2026-05-31', 'PRESERVE_END'), 3);
  assert.deepEqual(compareV2ClosureWithReviewedRule({
    makerId: 'maker', checkerId: 'checker', evidenceHash, minLockInMonths: 4, noInterestBeforeMonths: 7,
    penaltyRateReductionPct: new Prisma.Decimal('2.5'), elapsedRateScheduleJson: closure.elapsedRates,
    sourceClauseRef: 'WP29-CLAUSE-D-10', monthConvention: 'EXACT_CALENDAR_MONTH',
  }, rule, 6), { status: 'MATCH', annualRatePct: '6.000000' });
});

test('V2 closure only binds a scoped effective professional rule with independently reviewed source evidence', async () => {
  const scope = { tenantId: 'tenant-evidence', appType: 'microlending' };
  const from = new Date('2026-01-01T00:00:00Z');
  const until = new Date('2028-01-01T00:00:00Z');
  const policy = { id: 'policy', versionCode: 'NIDHI-POLICY-1', legalEntityRef: 'CIN-REVIEWED', legalRegime: 'NIDHI',
    appliesFrom: from, appliesUntil: until, approval: { approvedAt: from, evidenceHash },
    sourceRegister: [{ ruleId: 'N08', url: 'https://www.mca.gov.in/Ministry/pdf/NidhiRules_01072019.pdf', reviewStatus: 'PROFESSIONALLY_REVIEWED' }] };
  const bundle = { id: 'bundle', bundleCode: 'RULES-1', bundleDigest: evidenceHash, reviewStatus: 'PUBLISHED_PROFESSIONAL',
    clauseRevisionIdsJson: ['clause'], effectiveFrom: from, effectiveTo: until };
  const clause = { id: 'clause', sourceArtifactId: 'artifact', curatorId: 'curator', reviewerId: 'professional',
    applicableCohortsJson: ['COHORT'], commandsJson: ['closeDeposit'], parameterDigest: evidenceHash,
    parametersJson: { lockInMonths: 3, zeroInterestUntilMonths: 6, earlyClosureRatePenaltyPct: '2.00' } };
  let clauseRows = [clause];
  const artifact = { id: 'artifact', checksumSha256: evidenceHash, curatorId: 'curator', reviewerId: 'reviewer' };
  let source: typeof artifact | null = artifact;
  const rateEvidence = {
    checkerId: 'profile-checker', makerId: 'profile-maker',
    externalDepositRateCapPct: new Prisma.Decimal('12.50'), externalRateSourceRef: 'test-rate-source',
    externalRateEffectiveFrom: from, externalRateEffectiveTo: until,
  };
  let overrideFlag = false;
  let approvalRecords: Array<{ newValue: string }> = [];
  let overrideRows: Array<Record<string, unknown>> = [];
  let exceptionRevision: Record<string, unknown> | undefined;
  const tx = {
    nidhiPolicyVersion: { findMany: async () => [policy] },
    auditLog: { findMany: async ({ where }: { where: { action?: string } }) =>
      where.action === FD_CLOSURE_OVERRIDE_APPROVAL_ACTION ? approvalRecords : [] },
    appSetting: { findUnique: async ({ where }: { where: { tenantId_key: { key: string } } }) =>
      overrideFlag && where.tenantId_key.key === NIDHI_FD_V2_CLOSURE_OVERRIDES_FLAG ? { value: '1' } : null },
    nidhiStatutoryOverride: { findMany: async ({ where }: { where: { statutoryRuleCode: string | object } }) =>
      typeof where.statutoryRuleCode === 'string'
        ? overrideRows.filter(row => row.statutoryRuleCode === where.statutoryRuleCode) : overrideRows },
    nidhiCompanyApplicabilityProfile: {
      findMany: async () => [rateEvidence],
      findFirst: async () => ({
        id: 'profile', cohort: 'COHORT', revision: 1, operatingStatus: 'OPERATING', approvedAt: from,
        effectiveFrom: from, effectiveTo: until, ...rateEvidence,
      }),
    },
    nidhiRegulatoryBundle: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.tenantId, scope.tenantId);
        assert.equal(where.appType, scope.appType);
        assert.equal(where.reviewStatus, 'PUBLISHED_PROFESSIONAL');
        if (where.legalRegime) assert.equal(where.legalRegime, 'NIDHI');
        return [bundle];
      },
    },
    nidhiStatutoryClauseRevision: { findMany: async ({ where }: { where: Record<string, unknown> }) => {
      assert.equal(where.tenantId, scope.tenantId);
      assert.equal(where.appType, scope.appType);
      assert.deepEqual(where.id, { in: ['clause'] });
      assert.equal(where.reviewStatus, 'PROFESSIONALLY_REVIEWED');
      return clauseRows;
    } },
    nidhiRegulatorySourceArtifact: { findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      assert.equal(where.tenantId, scope.tenantId);
      assert.equal(where.verificationState, 'ARCHIVED_BYTES_VERIFIED');
      return source;
    } },
    nidhiClosurePolicyRevision: { findFirst: async () => exceptionRevision ?? ({
      makerId: 'maker', checkerId: 'checker', evidenceHash, minLockInMonths: 3, noInterestBeforeMonths: 6,
      penaltyRateReductionPct: new Prisma.Decimal(2), elapsedRateScheduleJson: base.settlementPolicy.prematureClosure.elapsedRates,
      monthConvention: 'EXACT_CALENDAR_MONTH', sourceClauseRef: 'WP29-CLAUSE-D-10',
    }) },
    nidhiWithholdingPolicy: { findFirst: async () => ({ makerId: 'maker', checkerId: 'checker' }) },
    nidhiDisclosureTemplateRevision: { findFirst: async () => ({ makerId: 'maker', checkerId: 'checker' }) },
  } as unknown as Prisma.TransactionClient;
  const resolve = (policyId = 'policy') => resolveV2ClosureRule(tx, scope, '2026-07-01', policyId, 'WP29-CLAUSE-D-10');
  assert.equal((await resolve())?.evidence.sourceDigest, evidenceHash);
  assert.equal(await resolve('another-policy'), null);
  const chart = {
    ...sourceChart, rateInterpretation: 'NOMINAL_ANNUAL_PCT', slabMode: 'FINAL_ANNUAL_RATE',
    boundaryConvention: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE',
    rows: [
      { sourceLabel: '3 to 6', fromMonths: 3, toMonths: 6, ratePct: '0.00' },
      { sourceLabel: '6 to 12', fromMonths: 6, toMonths: 12, ratePct: '6.00' },
    ],
  };
  const custom = depositProductTermsV2.parse({ ...base, closureChartDraft: chart, settlementPolicy: {
    ...base.settlementPolicy, prematureClosure: { ...base.settlementPolicy.prematureClosure,
      policyMode: 'CLIENT_CUSTOM_SLAB', elapsedRates: chart.rows.map(row => ({
        fromMonths: row.fromMonths, toMonths: row.toMonths, annualRate: row.ratePct,
      })),
    },
  } });
  validateDepositTerms('FD', custom, limit, { verifyCustomClosureSeparately: true });
  const actor = { ...scope, branchId: 'closure-branch', userId: 'checker', role: 'admin' };
  await requireV2DepositPublicationEvidence(tx, actor, custom, new Date('2026-07-01'));
  source = { ...artifact, reviewerId: artifact.curatorId };
  assert.equal(await resolve(), null);
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, custom, new Date('2026-07-01')),
    /NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED/);
  source = null;
  assert.equal(await resolve(), null);
  source = artifact;
  clauseRows = [{ ...clause, parametersJson: { ...clause.parametersJson, lockInMonths: -1 } }];
  assert.equal(await resolve(), null);
  clauseRows = [clause, clause];
  assert.equal(await resolve(), null);

  clauseRows = [clause];
  const approvedChart = { ...sourceChart, rateInterpretation: 'NOMINAL_ANNUAL_PCT', slabMode: 'FINAL_ANNUAL_RATE',
    boundaryConvention: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE' };
  const exceptionSchedule = [
    { fromMonths: 1, toMonths: 2, annualRate: '3.55' }, { fromMonths: 3, toMonths: 5, annualRate: '6.10' },
    { fromMonths: 6, toMonths: 8, annualRate: '8.65' }, { fromMonths: 9, toMonths: 11, annualRate: '9.25' },
  ];
  const revision = {
    ...scope, branchId: actor.branchId, id: 'closure-exception', depositKind: 'FD', checkerId: 'checker', makerId: 'maker',
    evidenceHash, effectiveTo: until, minLockInMonths: 1, noInterestBeforeMonths: 1,
    monthConvention: 'EXACT_CALENDAR_MONTH', sourceClauseRef: 'WP29-CLAUSE-D-10',
    penaltyRateReductionPct: new Prisma.Decimal(1), proposalChartJson: approvedChart, elapsedRateScheduleJson: exceptionSchedule,
  };
  exceptionRevision = revision;
  const parameters = [
    ['RULE_13_6_MIN_LOCK_IN', 'PREMATURE_CLOSURE_STATUTORY', { minLockInMonths: 3 }, { minLockInMonths: 1 }],
    ['RULE_13_6_ZERO_INTEREST_PERIOD', 'STATUTORY_INTEREST_ELIGIBILITY', { noInterestBeforeMonths: 6 }, { noInterestBeforeMonths: 1 }],
    ['RULE_13_6_RATE_REDUCTION', 'PREMATURE_CLOSURE_STATUTORY', { penaltyRateReductionPct: '2.00' }, { penaltyRateReductionPct: '1.00' }],
  ] as const;
  overrideRows = parameters.map(([statutoryRuleCode, overrideSubject, originalStatutoryValueJson, proposedOverrideValueJson], index) => ({
    ...scope, branchId: null, id: `override-${index}`, overrideCode: `OVR-${index}`, versionNumber: 1, scopeType: 'COMPANY',
    statutoryRuleCode, overrideSubject, originalStatutoryValueJson, proposedOverrideValueJson, overrideType: 'STATUTORY_EXEMPTION',
    workflowStatus: 'ACTIVE', legalRegulatoryBasis: 'Synthetic exemption fixture', effectiveFrom: from, effectiveTo: until,
    requiredReviewsJson: ['CS_OR_LEGAL'], professionalReviewsJson: [{ slot: 'CS_OR_LEGAL', discipline: 'CS',
      decision: 'APPROVED', opinionSupportsLegality: true }],
  }));
  const proposed = depositProductTermsV2.parse({ ...base, closurePolicyRef: revision.id, closureChartDraft: approvedChart,
    settlementPolicy: { ...base.settlementPolicy, prematureClosure: { policyMode: 'CLIENT_CUSTOM_SLAB',
      minLockInMonths: 1, noInterestBeforeMonths: 1, penaltyRateReductionPct: '1.00',
      elapsedRates: approvedChart.rows.map(({ fromMonths, toMonths, ratePct }) => ({ fromMonths, toMonths, annualRate: ratePct })),
    } } });
  const valueDate = new Date('2026-07-01');
  const version = { productId: 'fd', effectiveTo: until };
  const publish = () => requireV2DepositPublicationEvidence(tx, actor, proposed, valueDate, version);
  await assert.rejects(publish(), /CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED/);
  overrideFlag = true;
  const reviewedRule = await resolve();
  assert.ok(reviewedRule);
  const verified = await resolveApprovedFdClosureOverrides(tx, revision, '2026-07-01', reviewedRule);
  assert.deepEqual(verified.parameters, { lockInMonths: 1, zeroInterestUntilMonths: 1, earlyClosureRatePenaltyPct: '1.000000' });
  approvalRecords = [{ newValue: JSON.stringify({ appType: scope.appType, branchId: actor.branchId, overrideIds: verified.overrideIds }) }];
  assert.deepEqual((await publish())?.overrideIds, ['override-0', 'override-1', 'override-2']);
  overrideFlag = false;
  await assert.rejects(publish(), /CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED/);
  overrideFlag = true;
  await assert.rejects(requireV2DepositPublicationEvidence(tx, actor, proposed, valueDate,
    { ...version, effectiveTo: new Date('2028-01-02') }), /CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED/);
  exceptionRevision = { ...revision, elapsedRateScheduleJson: [...exceptionSchedule.slice(0, 3), { fromMonths: 9, toMonths: 11, annualRate: '9.26' }] };
  await assert.rejects(publish(), /CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED/);
  exceptionRevision = revision;
  const fourth = { ...overrideRows[1], id: 'override-3', overrideCode: 'OVR-3',
    statutoryRuleCode: 'RULE_13_6_PRECLOSURE_SLAB_CHART', originalStatutoryValueJson: 'STATUTORY_RULE_13_6',
    proposedOverrideValueJson: { rateInterpretation: 'FINAL_ANNUAL_PCT', boundaryConvention: 'INCLUSIVE_LOWER_FIRST',
      slabs: approvedChart.rows.map(row => ({ fromMonths: row.fromMonths, toMonths: row.toMonths, annualRatePct: row.ratePct })) },
  };
  overrideRows.push(fourth);
  await assert.rejects(resolveApprovedFdClosureOverrides(tx, revision, '2026-07-01', reviewedRule), /CUSTOM_CLOSURE/);
  for (const slab of fourth.proposedOverrideValueJson.slabs) slab.toMonths -= 1;
  const four = await resolveApprovedFdClosureOverrides(tx, revision, '2026-07-01', reviewedRule);
  assert.equal(four.overrideIds.length, 4);
  await assert.rejects(publish(), /CUSTOM_CLOSURE/);
  const earlier = approvalRecords;
  approvalRecords = [{ newValue: JSON.stringify({ appType: scope.appType, branchId: actor.branchId, overrideIds: four.overrideIds }) }];
  assert.deepEqual((await publish())?.overrideIds, four.overrideIds);
  overrideRows.pop();
  await assert.rejects(publish(), /CUSTOM_CLOSURE/);
  approvalRecords = earlier;
  overrideRows[0] = { ...overrideRows[0], id: 'override-replacement' };
  await assert.rejects(publish(), /CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED/);
  overrideRows[0] = { ...overrideRows[0], id: 'override-0', workflowStatus: 'REVOKED' };
  await assert.rejects(publish(), /CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED/);
});

test('V2 confirmed custom chart must cover the full closure window and equal reviewed ordinary rates', () => {
  const rule = { lockInMonths: 3, zeroInterestUntilMonths: 6, earlyClosureRatePenaltyPct: '2.00' };
  const schedule = [{ fromMonths: 6, toMonths: 12, annualRate: '8.00' }];
  const chart = {
    sourceLabel: 'Approved annual convention', sourceRatePct: '8.00',
    rateInterpretation: 'NOMINAL_ANNUAL_PCT',
    slabMode: 'FINAL_ANNUAL_RATE', boundaryConvention: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE',
    rows: [
      { sourceLabel: '3 to 6', fromMonths: 3, toMonths: 6, ratePct: '0.00' },
      { sourceLabel: '6 to 12', fromMonths: 6, toMonths: 12, ratePct: '6.00' },
    ],
  };
  assert.equal(checkEquivalentClosureChart(chart, schedule, rule, 12), true);
  assert.equal(checkEquivalentClosureChart(chart, schedule, rule, 13), false);
  assert.equal(checkEquivalentClosureChart({ ...chart, rows: chart.rows.slice(1) }, schedule, rule, 12), false);
  assert.equal(checkEquivalentClosureChart({ ...chart, rows: [
    { ...chart.rows[0], ratePct: '0.000001' }, chart.rows[1],
  ] }, schedule, rule, 12), false);
  assert.equal(checkEquivalentClosureChart({ ...chart, rows: [
    chart.rows[0], { ...chart.rows[1], ratePct: '6.000001' },
  ] }, schedule, rule, 12), false);
  assert.equal(checkEquivalentClosureChart({ ...chart, rateInterpretation: 'PENDING_CLIENT_CONFIRMATION' }, schedule, rule, 12), false);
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

test('Lending servicing simulation stops at cutoff and allocates effective receipts against earned interest and principal', () => {
  const terms = nidhiLoanCalculationV2Schema.parse({
    ...loanBase.calculationTerms, repaymentFrequency: 'MONTHLY', repaymentMethod: 'EQUAL_PRINCIPAL',
  });
  const schedule = calculateNidhiLoanV2Schedule(terms, {
    startDate: '2026-04-01', principal: '10000.00', annualRatePct: '12', tenureMonths: 2,
  });
  const order = ['CHARGES', 'INTEREST', 'PRINCIPAL'] as const;
  const input = {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD' as const,
    through: '2026-05-01',
    receipts: [{ reference: 'receipt-test', amount: '1050.00', valueDate: '2026-04-16' }],
  };
  const result = simulateNidhiLoanServicing(schedule, [...order], input);
  assert.equal(result.outstandingPrincipal, '9000.00');
  assert.equal(result.earnedOrdinaryInterest, '95.00');
  assert.equal(result.unpaidOrdinaryInterest, '45.00');
  assert.equal(result.principalAndEarnedInterest, '9045.00');
  assert.equal(result.authorizedPayoff, null);
  assert.equal(result.receipts[0].interestApplied, '50.00');
  assert.equal(result.receipts[0].unappliedAmount, '0.00');
  const principalFirst = simulateNidhiLoanServicing(schedule, ['PRINCIPAL', 'INTEREST', 'CHARGES'], input);
  assert.equal(principalFirst.outstandingPrincipal, '8950.00');
  assert.equal(principalFirst.unpaidOrdinaryInterest, '94.75');
  const excess = simulateNidhiLoanServicing(schedule, [...order], {
    ...input, receipts: [{ ...input.receipts[0], amount: '11100.00' }],
  });
  assert.equal(excess.outstandingPrincipal, '0.00');
  assert.equal(excess.unappliedReceipts, '1050.00');
  assert.throws(() => simulateNidhiLoanServicing(schedule, [...order], { ...input, receipts: input.receipts.concat(input.receipts) }),
    /NIDHI_LOAN_SYNTHETIC_RECEIPT_INVALID/);
  assert.throws(() => simulateNidhiLoanServicing(schedule, [...order], { ...input, through: '2026-04-15' }),
    /NIDHI_LOAN_SYNTHETIC_RECEIPT_INVALID/);
  assert.throws(() => simulateNidhiLoanServicing(schedule, [...order], { ...input, through: '2026-06-02' }),
    /NIDHI_LOAN_SERVICING_CUTOFF_UNSUPPORTED/);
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
  const revisedRule = evaluateLoanSchemeProposal({ ...proposal, statutoryMaxSpreadPct: '6.123456', annualRatePct: '14.123456' });
  assert.equal(revisedRule.maximumRatePct, '14.123456');
  assert.ok(!revisedRule.diagnostics.includes('NIDHI_STATUTORY_RATE_CAP_EXCEEDED'));
  assert.ok(evaluateLoanSchemeProposal({ ...proposal, statutoryMaxSpreadPct: '6.123456', annualRatePct: '14.123457' })
    .diagnostics.includes('NIDHI_STATUTORY_RATE_CAP_EXCEEDED'));
  assert.ok(evaluateLoanSchemeProposal({ ...proposal, highestOfferedDepositRatePct: null }).diagnostics.includes('NIDHI_LOAN_RATE_EVIDENCE_REQUIRED'));
});

test('Signed V2 servicing reconciles scheduled receipts and prorates across anchored months within a quarter', () => {
  const servicing = { accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', afterMaturity: 'STOP_AT_MATURITY', charges: 'NO_CHARGES' } as const;
  const terms = nidhiLoanCalculationV2Schema.parse({
    ...loanBase.calculationTerms, repaymentFrequency: 'MONTHLY', repaymentMethod: 'EQUAL_PRINCIPAL',
    rounding: 'HALF_UP', monthEnd: 'PRESERVE_END', servicing,
  });
  const order = ['INTEREST', 'PRINCIPAL', 'CHARGES'] as const;
  const monthly = calculateNidhiLoanV2Schedule(terms, { startDate: '2026-01-31', principal: '100.00', annualRatePct: '10', tenureMonths: 4 });
  assert.deepEqual(monthly.schedule.map(row => row.interestComponent), ['0.83', '0.63', '0.42', '0.21']);
  const paid = simulateNidhiLoanServicing(monthly, [...order], {
    accrualConvention: servicing.accrualConvention, through: '2026-06-12',
    receipts: monthly.schedule.map(row => ({ reference: `receipt-${row.instalmentNo}`, valueDate: row.dueDate, amount: row.totalDue })),
  });
  assert.equal(paid.earnedOrdinaryInterest, '2.09');
  assert.equal(paid.principalAndEarnedInterest, '0.00');
  assert.equal(paid.unappliedReceipts, '0.00');
  const quarterly = calculateNidhiLoanV2Schedule({ ...terms, repaymentFrequency: 'QUARTERLY' }, {
    startDate: '2026-01-31', principal: '10000.00', annualRatePct: '12', tenureMonths: 6,
  });
  const interim = simulateNidhiLoanServicing(quarterly, [...order], {
    accrualConvention: servicing.accrualConvention, through: '2026-02-28', receipts: [],
  });
  assert.equal(interim.earnedOrdinaryInterest, '100.00');
});

test('LN-09 actual/365 EMI reconciles a leap-year schedule and an explicit final stub', () => {
  const loan = { principal: '10000.00', annualRatePct: '12', startDate: '2024-01-31', tenureMonths: 3 };
  const terms = nidhiLoanCalculationV2Schema.parse({
    ...loanBase.calculationTerms, repaymentFrequency: 'MONTHLY', monthEnd: 'PRESERVE_END',
  });
  const request = { kind: 'ACTUAL_365_EMI', finalStub: 'REJECT', maxFinalPaymentDifference: '0.00' } as const;
  const order = ['CHARGES', 'INTEREST', 'PRINCIPAL'] as const;
  const calculation = previewConditionalLoanSchedule(terms, loan, [...order], request);
  assert.equal(calculation.regularInstalment, '3398.93');
  assert.equal(calculation.totalPayable, '10196.79');
  assert.deepEqual(calculation.schedule.map(row => [row.dueDate, row.interestComponent, row.closingPrincipal]), [
    ['2024-02-29', '95.34', '6696.41'], ['2024-03-31', '68.25', '3365.73'], ['2024-04-30', '33.20', '0.00'],
  ]);
  assert.ok(calculation.schedule.every(row => new Prisma.Decimal(row.principalComponent).gt(0)));
  const quarterly = { ...terms, repaymentFrequency: 'QUARTERLY' as const };
  const fourMonths = { ...loan, tenureMonths: 4 };
  const compare = (finalStub: 'REJECT' | 'ACTUAL_DAYS', maxFinalPaymentDifference: string) =>
    previewConditionalLoanSchedule(quarterly, fourMonths, [...order], { ...request, finalStub, maxFinalPaymentDifference });
  assert.throws(() => compare('REJECT', '0.01'), /NIDHI_LOAN_REPAYMENT_STUB_UNSUPPORTED/);
  assert.throws(() => compare('ACTUAL_DAYS', '0.00'), /NIDHI_LOAN_REPAYMENT_ROUNDING_UNSUPPORTED/);
  assert.deepEqual(compare('ACTUAL_DAYS', '0.01').schedule.map(row => [row.dueDate, row.totalDue, row.interestComponent]), [
    ['2024-04-30', '5174.05', '295.89'], ['2024-05-31', '5174.04', '52.20'],
  ]);
  assert.throws(() => previewConditionalLoanSchedule(terms, { ...loan, principal: '0.01' }, [...order], request),
    /NIDHI_LOAN_REPAYMENT_ROUNDING_UNSUPPORTED/);
});

test('LN-10 interest-only executes in LOAN_V2 while bullet and actual/365 remain preview-only', () => {
  const order = ['CHARGES', 'INTEREST', 'PRINCIPAL'] as const;
  const loan = { principal: '10000.00', annualRatePct: '12', startDate: '2024-01-31', tenureMonths: 6 };
  const terms = nidhiLoanCalculationV2Schema.parse(loanBase.calculationTerms);
  const interestOnly = previewConditionalLoanSchedule(terms, loan, [...order], { kind: 'INTEREST_ONLY' });
  assert.deepEqual(interestOnly.schedule.map(row => [row.dueDate, row.principalComponent, row.totalDue]), [
    ['2024-04-30', '0.00', '300.00'], ['2024-07-31', '10000.00', '10300.00'],
  ]);
  const executableIo = calculateNidhiLoanV2Schedule({ ...terms, repaymentMethod: 'INTEREST_ONLY' }, loan);
  assert.deepEqual(executableIo.schedule.map(row => [row.dueDate, row.principalComponent, row.totalDue]), [
    ['2024-04-30', '0.00', '300.00'], ['2024-07-31', '10000.00', '10300.00'],
  ]);
  assert.equal(executableIo.regularEmi, null);
  assert.equal(executableIo.totalPrincipal, '10000.00');
  assert.equal(executableIo.schedule.at(-1)?.closingPrincipal, '0.00');
  const bullet = previewConditionalLoanSchedule(terms, loan, [...order], { kind: 'BULLET' });
  assert.deepEqual(bullet.schedule.map(row => [row.dueDate, row.principalComponent, row.totalDue]), [
    ['2024-07-31', '10000.00', '10600.00'],
  ]);
  assert.equal(interestOnly.liveExecutionAllowed, false);
  assert.equal(bullet.liveExecutionAllowed, false);
  assert.equal(nidhiLoanCalculationV2Schema.safeParse({ ...terms, repaymentMethod: 'INTEREST_ONLY' }).success, true);
  assert.equal(nidhiLoanCalculationV2Schema.safeParse({ ...terms, repaymentMethod: 'BULLET' }).success, false);
  assert.equal(nidhiLoanCalculationV2Schema.safeParse({ ...terms, interestAccrualBasis: 'ACTUAL_365' }).success, false);
});

test('LN-19 part-payment comparison preserves the anchored calendar and original schedule', () => {
  const servicing = { accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', afterMaturity: 'STOP_AT_MATURITY', charges: 'NO_CHARGES' } as const;
  const terms = nidhiLoanCalculationV2Schema.parse({ ...loanBase.calculationTerms, repaymentFrequency: 'MONTHLY', servicing });
  const loan = { principal: '10000.00', annualRatePct: '12', startDate: '2024-01-31', tenureMonths: 6 };
  const order = ['CHARGES', 'INTEREST', 'PRINCIPAL'] as const;
  const original = calculateNidhiLoanV2Schedule(terms, loan);
  const earlier = structuredClone(original);
  const cutoff = '2024-02-29';
  const compare = (method: 'REDUCE_INSTALMENT' | 'REDUCE_TENURE', amount = '4200.00', date = cutoff) =>
    previewConditionalLoanSchedule(terms, loan, [...order], {
      kind: 'PART_PAYMENT', method, servicing: { accrualConvention: servicing.accrualConvention, through: date,
        receipts: [{ reference: 'conditional-payment', valueDate: date, amount }] },
    });
  const smaller = compare('REDUCE_INSTALMENT');
  const shorter = compare('REDUCE_TENURE');
  assert.equal(smaller.regularInstalment, '1215.63');
  assert.deepEqual(smaller.schedule.map(row => row.dueDate), original.schedule.slice(1).map(row => row.dueDate));
  assert.deepEqual(shorter.schedule.map(row => [row.dueDate, row.totalDue, row.closingPrincipal]), [
    ['2024-03-31', '1725.48', '4233.52'], ['2024-04-30', '1725.48', '2550.38'],
    ['2024-05-31', '1725.48', '850.40'], ['2024-06-30', '858.90', '0.00'],
  ]);
  for (const recast of [smaller, shorter]) {
    assert.equal(recast.totalPrincipal, '5900.00');
    assert.equal(recast.schedule.at(-1)?.closingPrincipal, '0.00');
    assert.equal(recast.liveExecutionAllowed, false);
  }
  assert.deepEqual(calculateNidhiLoanV2Schedule(terms, loan), earlier);
  for (const invalid of [
    () => compare('REDUCE_INSTALMENT', '100'),
    () => compare('REDUCE_INSTALMENT', '10100'),
    () => compare('REDUCE_TENURE', '1800'),
    () => compare('REDUCE_TENURE', '4200', '2024-02-28'),
  ]) assert.throws(invalid, /NIDHI_LOAN_PART_PAYMENT_RECAST_UNSUPPORTED/);
});

test('internal FD samples preserve final rates, distinguish legacy boundaries and cannot settle', () => {
  const request = {
    openedOn: '2026-12-26', amount: '1000', tenureMonths: 12, minLockInMonths: 1, noInterestBeforeMonths: 1,
    rounding: 'HALF_UP', monthEnd: 'CLAMP', boundaries: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE',
    rows: ['2.55', '5.10', '7.65', '8.25'].map((annualRate, i) => ({
      fromMonths: [1, 3, 6, 9][i], toMonths: [3, 6, 9, 12][i], annualRate,
    })),
  } as const;
  const preview = illustrateInternalFd(request);
  assert.equal(preview.liveExecutionAllowed, false);
  assert.equal(preview.quoteOnly, true);
  assert.deepEqual(preview.rows.map(r => r.annualRate), ['2.550000', '5.100000', '7.650000', '8.250000']);
  assert.deepEqual(preview.rows.map(r => r.date), ['2027-01-26', '2027-03-26', '2027-06-26', '2027-09-26']);
  assert.equal(preview.rows[0].gross, '1002.17');
  const legacy = illustrateInternalFd({ ...request, boundaries: 'INCLUSIVE',
    rows: request.rows.map((r, i) => ({ ...r, fromMonths: i ? r.fromMonths + 1 : r.fromMonths })) });
  assert.equal(legacy.rows[1].date, '2027-04-26');
  assert.equal(legacy.rows[3].endExclusive, '2027-12-26');
  for (const patch of [{ rows: request.rows.slice(1) }, { rows: request.rows.slice(0, 3) },
    { boundaries: 'INCLUSIVE' as const }, { amount: '0' }, { minLockInMonths: 3 }]) {
    assert.throws(() => illustrateInternalFd({ ...request, ...patch }), /RATE_INVALID/);
  }
});
