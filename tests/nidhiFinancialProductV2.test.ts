import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculateDepositPreview, depositQuoteHash } from '../lib/nidhi/deposits/calculation';
import { readDepositCalculationVersion } from '../lib/nidhi/deposits/calculationVersion';
import {
  anchoredCalendarMonth, calculateDepositV2Position, calculateDepositV2Projection,
  depositCalculationV2Schema, depositProjectionV2Hash, type DepositCalculationV2Input,
} from '../lib/nidhi/deposits/calculationV2';
import { inspectClosureChartDraft, simulateClosureChartDraft, type ClosureChartDraft } from '../lib/nidhi/deposits/closureChartDraft';
import { depositTerms } from '../lib/nidhi/deposits/terms';
import { calculateNidhiLoanV2Schedule, type NidhiLoanCalculationV2Terms } from '../lib/nidhi/lendingCalculationV2';

const calendar = { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE' as const, contributionHolidays: 'INCLUDE' as const };
const fd: DepositCalculationV2Input = {
  calculationEngineVersion: 'DEPOSIT_V2', kind: 'FD', interestMethod: 'COMPOUND', dayCountConvention: 'ACTUAL_365',
  compoundingFrequency: 'QUARTERLY', payoutFrequency: 'MATURITY', rounding: 'HALF_UP',
  monthEnd: 'CLAMP', contributionFrequency: 'LUMP_SUM', firstContribution: 'OPENING', calendar,
};
const rd: DepositCalculationV2Input = { ...fd, kind: 'RD', contributionFrequency: 'MONTHLY' };
const projection = { openedOn: '2026-01-01', tenureMonths: 12, annualRate: '8.000000', amount: '100000' };
const positionBase = { openedOn: projection.openedOn, tenureMonths: projection.tenureMonths, annualRate: projection.annualRate };
const simple = { interestMethod: 'SIMPLE' as const, compoundingFrequency: 'NONE' as const };
const fdExpected = [['MONTHLY', '8299.94'], ['QUARTERLY', '8243.21'], ['HALF_YEARLY', '8159.99'], ['YEARLY', '8000.00']] as const;
const rdExpected = [['MONTHLY', '2675.44'], ['QUARTERLY', '2659.09'], ['HALF_YEARLY', '2638.47'], ['YEARLY', '2610.41']] as const;

test('V1 characterization: exact immutable quote hashes captured from untouched main 3f32bc1', () => {
  const base = {
    currency: 'INR', minimumMonths: 12, maximumMonths: 12, minimumAmount: '1000', maximumAmount: '100000',
    rateBands: [{ minMonths: 12, maxMonths: 12, minAmount: '1000', maxAmount: '100000', annualRate: '8' }],
    rounding: 'HALF_UP', firstContribution: 'OPENING', monthEnd: 'CLAMP', calendar,
    partialContributions: false, earlyContributions: false, lateContributions: false,
    closurePolicyRef: 'closure', taxPolicyRef: 'tax', disclosureVersionRef: 'disclosure',
  };
  const legacy = [
    ['SIMPLE_ACTUAL_365', 'MATURITY', 'LUMP_SUM', '100000', '8000.00', '82a44aa964e05d472273541e75a3bd37d7de6346749675fc2ffaae47aab0f5e6'],
    ['SIMPLE_EQUAL_MONTHS', 'MONTHLY', 'LUMP_SUM', '100000', '8000.00', 'fdcf1401f57b46c1daa3b90b44e993d40dd83ad8e0d51e880af3e1b10b55c477'],
    ['COMPOUND_QUARTERLY_ACTUAL_365', 'MATURITY', 'LUMP_SUM', '100000', '8243.21', '6dd9d8ed382d1d1971b289842b2ee6968ba31afc26817faf13494ea99d323d77'],
    ['COMPOUND_QUARTERLY_ACTUAL_365', 'QUARTERLY', 'LUMP_SUM', '100000', '8243.21', '5fe9cee622cb221ca227a9194c6928b6d02abb909652bd582804f1de62ab733b'],
    ['SIMPLE_ACTUAL_365', 'MATURITY', 'MONTHLY', '5000', '2610.41', '72dc07e7835ba014c0920865deca1682a8c24a72c66bde63e8e59645d1a690e8'],
  ];
  for (const [calculation, payoutFrequency, contributionFrequency, amount, interest, hash] of legacy) {
    const raw = { ...base, calculation, payoutFrequency, contributionFrequency };
    const original = JSON.stringify(raw);
    const normalized = readDepositCalculationVersion(raw);
    assert.equal(normalized.version, 'DEPOSIT_V1');
    if (normalized.version !== 'DEPOSIT_V1') assert.fail('Expected V1');
    assert.equal(normalized.method.compoundingFrequency, calculation === 'COMPOUND_QUARTERLY_ACTUAL_365' ? 'QUARTERLY' : 'NONE');
    assert.deepEqual(normalized.terms, depositTerms.parse(raw));
    assert.equal(JSON.stringify(raw), original);
    const quote = calculateDepositPreview(normalized.terms, { openedOn: projection.openedOn, tenureMonths: 12, amount });
    assert.equal(quote.grossInterest, interest);
    assert.equal(depositQuoteHash('fixture-v1', quote), hash);
  }
  assert.throws(() => readDepositCalculationVersion({ ...base, calculation: 'UNKNOWN' }));
  assert.throws(() => readDepositCalculationVersion({ ...fd, calculationEngineVersion: 'DEPOSIT_V_UNKNOWN' }));
  assert.equal(readDepositCalculationVersion(fd).version, 'DEPOSIT_V2');
});

for (const [frequency, expected] of fdExpected) test(`V2 FD independent golden ${frequency}`, () => {
  const p = calculateDepositV2Projection({ ...fd, compoundingFrequency: frequency }, projection);
  assert.equal(p.grossInterest, expected);
  assert.equal(p.plannedPrincipal, '100000.00');
  assert.equal(p.payouts.length, 1);
  assert.equal(p.payouts[0].grossInterest, expected);
  assert.equal(p.grossPayoutDesignated, expected);
  assert.equal(p.grossNotYetDesignated, '0.00');
  assert.equal(p.retainedInterestBase, '0.00');
  assert.equal(p.maturityDate, '2027-01-01');
  assert.equal(p.netPayout, null);
  assert.equal(p.quoteOnly, true);
});

for (const [frequency, expected] of rdExpected) test(`V2 RD independent contribution golden ${frequency}`, () => {
  const p = calculateDepositV2Projection({ ...rd, compoundingFrequency: frequency }, { ...projection, amount: '5000' });
  assert.equal(p.grossInterest, expected);
  assert.equal(p.plannedPrincipal, '60000.00');
  assert.equal(p.contributions.length, 12);
  assert.equal(p.grossPayoutDesignated, expected);
});

test('V2 simple FD and RD principal, monthly/quarterly/half-yearly/yearly payout totals and no compounding', () => {
  for (const [frequency, count] of [['MONTHLY', 12], ['QUARTERLY', 4], ['HALF_YEARLY', 2], ['ANNUALLY', 1], ['MATURITY', 1]] as const) {
    const p = calculateDepositV2Projection({ ...fd, ...simple, payoutFrequency: frequency }, projection);
    assert.equal(p.grossInterest, '8000.00');
    assert.equal(p.grossPayoutDesignated, p.grossInterest);
    assert.equal(p.payouts.length, count);
    assert.equal(p.capitalizedHistorically, '0.00');
    assert.equal(p.trace.every(step => step.retainedInterestBefore === '0.00' && step.capitalization === '0.00'), true);
    if (frequency === 'QUARTERLY') {
      assert.deepEqual(p.payouts.map(row => row.grossInterest), ['1972.60', '1994.52', '2016.44', '2016.44']);
    }
    if (frequency === 'HALF_YEARLY') {
      assert.equal(p.payouts[0].cutoffDate, '2026-07-01');
    }
  }
  assert.equal(calculateDepositV2Projection({ ...rd, ...simple }, { ...projection, amount: '5000' }).grossInterest, '2610.41');
});

test('V2 independent position handles late, missed, partial, removed and out-of-order effective contributions', () => {
  const config = { ...rd, compoundingFrequency: 'MONTHLY' as const };
  const p = calculateDepositV2Projection(config, { ...projection, amount: '5000' });
  const position = (rows: typeof p.contributions) => calculateDepositV2Position(config, { ...positionBase, contributions: rows, through: p.maturityDate });
  assert.equal(position(p.contributions).grossInterest, '2675.44');
  const late = p.contributions.map(row => row.valueDate === '2026-02-01' ? { ...row, valueDate: '2026-02-11' } : row);
  const missed = p.contributions.filter(row => row.valueDate !== '2026-02-01');
  const partial = p.contributions.map(row => row.valueDate === '2026-02-01' ? { ...row, amount: '2500.00' } : row);
  assert.equal(position(late).grossInterest, '2663.71');
  assert.equal(position(late).fundedPrincipal, '60000.00');
  assert.equal(position(missed).grossInterest, '2296.98');
  assert.equal(position(partial).grossInterest, '2486.21');
  assert.equal(position(missed).fundedPrincipal, '55000.00');
  assert.equal(position(partial).fundedPrincipal, '57500.00');
  assert.deepEqual(position([...late].reverse()), position(late));
  const prior = calculateDepositV2Position(config, { ...positionBase, contributions: p.contributions, through: '2026-02-01' });
  assert.equal(prior.fundedPrincipal, '10000.00');
  assert.equal(prior.capitalizedHistorically, '33.97');
  assert.equal(prior.grossInterest, '33.97');
  assert.equal(prior.grossPayoutDesignated, '0.00');
});

test('V2 FD never earns interest before actual funding or after maturity', () => {
  const before = calculateDepositV2Position(fd, { ...positionBase, through: '2026-01-10', contributions: [{ valueDate: '2026-01-11', amount: '100000' }] });
  assert.equal(before.grossInterest, '0.00');
  assert.equal(before.fundedPrincipal, '0.00');
  assert.throws(() => calculateDepositV2Position(fd, { ...positionBase, through: '2027-01-02', contributions: [] }));
  assert.throws(() => calculateDepositV2Position(fd, { ...positionBase, through: '2027-01-01', contributions: [{ valueDate: '2027-01-01', amount: '100000' }] }));
});

test('V2 compatibility matrix rejects unsupported frequency, basis and compound periodic without downgrading', () => {
  for (const input of [
    { ...fd, interestMethod: 'SIMPLE' },
    { ...fd, compoundingFrequency: 'NONE' },
    { ...fd, compoundingFrequency: 'CUSTOM' },
    { ...fd, customCompoundingIntervalMonths: 2 },
    { ...fd, compoundingFrequency: 'CUSTOM', customCompoundingIntervalMonths: 0 },
    { ...fd, compoundingFrequency: 'CUSTOM', customCompoundingIntervalMonths: 1.5 },
    { ...fd, payoutFrequency: 'HALF_YEARLY' },
    { ...fd, dayCountConvention: 'EQUAL_MONTHS' },
    { ...rd, payoutFrequency: 'MONTHLY' },
    { ...fd, contributionFrequency: 'MONTHLY' },
  ]) assert.equal(depositCalculationV2Schema.safeParse(input).success, false);
  const custom = calculateDepositV2Projection({ ...fd, compoundingFrequency: 'CUSTOM', customCompoundingIntervalMonths: 2 }, projection);
  assert.equal(custom.trace.filter(step => step.capitalization !== '0.00').length, 5);
  assert.equal(custom.quoteOnly, true);
});

test('V2 calendar anchors end of month and leap dates, handles stubs and shifted payout without extra interest', () => {
  assert.equal(anchoredCalendarMonth('2026-01-31', 1, 'CLAMP'), '2026-02-28');
  assert.equal(anchoredCalendarMonth('2026-01-31', 2, 'CLAMP'), '2026-03-31');
  assert.equal(anchoredCalendarMonth('2024-02-29', 1, 'PRESERVE_END'), '2024-03-31');
  assert.equal(anchoredCalendarMonth('2024-02-29', 12, 'PRESERVE_END'), '2025-02-28');
  assert.equal(anchoredCalendarMonth('2024-02-29', 1, 'CLAMP'), '2024-03-29');
  const stub = calculateDepositV2Projection(fd, { ...projection, openedOn: '2026-01-31', tenureMonths: 5 });
  assert.equal(stub.maturityDate, '2026-06-30');
  assert.equal(stub.trace.filter(step => step.capitalization !== '0.00').length, 1);
  const shifted = calculateDepositV2Projection({ ...fd, calendar: { ...calendar, holidays: ['2027-01-01'], maturityShift: 'NEXT_WORKING_DAY' } }, projection);
  assert.equal(shifted.maturityDate, '2027-01-01');
  assert.equal(shifted.maturityPayoutDate, '2027-01-02');
  assert.equal(shifted.grossInterest, '8243.21');
  assert.throws(() => calculateDepositV2Projection({ ...fd, calendar: { ...calendar, nonWorkingWeekdays: [0,1,2,3,4,5,6], maturityShift: 'NEXT_WORKING_DAY' } }, projection));
});

test('V2 tagged projection hash deterministic, binds economic config even when gross same', () => {
  const a = calculateDepositV2Projection({ ...fd, compoundingFrequency: 'YEARLY' }, projection);
  const b = calculateDepositV2Projection({ ...fd, ...simple }, projection);
  assert.equal(a.grossInterest, b.grossInterest);
  assert.equal(depositProjectionV2Hash('scheme-v2', a), depositProjectionV2Hash('scheme-v2', a));
  assert.notEqual(depositProjectionV2Hash('scheme-v2', a), depositProjectionV2Hash('scheme-v2', b));
  assert.notEqual(depositProjectionV2Hash('scheme-v2', a), depositProjectionV2Hash('other-version', a));
});

const chart: ClosureChartDraft = {
  sourceLabel: 'Monthly Interest', sourceRatePct: '10.25', rateInterpretation: 'PENDING_CLIENT_CONFIRMATION',
  slabMode: 'PENDING_CLIENT_CONFIRMATION', boundaryConvention: 'PENDING_CLIENT_CONFIRMATION',
  rows: [
    { sourceLabel: '1 to 3 Months', fromMonths: 1, toMonths: 3, ratePct: '2.55' },
    { sourceLabel: '3 to 6 Months', fromMonths: 3, toMonths: 6, ratePct: '5.10' },
    { sourceLabel: '6 to 9 Months', fromMonths: 6, toMonths: 9, ratePct: '7.65' },
    { sourceLabel: '9 to 12 Months', fromMonths: 9, toMonths: 12, ratePct: '8.25' },
  ],
};
const confirmedHypothesis = { ...chart, rateInterpretation: 'NOMINAL_ANNUAL_PCT' as const, slabMode: 'FINAL_ANNUAL_RATE' as const, boundaryConvention: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE' as const };
const closureInput = { openedOn: '2026-01-01', maturityDate: '2027-01-01', requestedDate: '2026-07-20', rounding: 'HALF_UP' as const, monthEnd: 'CLAMP' as const, contributions: [{ valueDate: '2026-01-01', amount: '100000' }] };

test('client chart raw values and labels retained; unresolved unit/slab/boundary cannot yield a determinate quote', () => {
  const result = inspectClosureChartDraft(chart);
  assert.deepEqual(result.draft, chart);
  assert.equal(result.diagnostics.length, 3);
  assert.equal(result.liveExecutionAllowed, false);
  const preview = simulateClosureChartDraft(chart, closureInput);
  assert.equal(preview.quote, null);
  assert.equal(preview.status, 'NEEDS_REVIEW');
});

test('client chart hypothetical final annual rate preview never grants authority, matches independent 200-day value', () => {
  const result = simulateClosureChartDraft(confirmedHypothesis, closureInput);
  assert.equal(result.status, 'SIMULATED_NOT_AUTHORIZED');
  assert.equal(result.liveExecutionAllowed, false);
  assert.equal(result.legalReviewRequired, true);
  assert.equal(result.quote?.proposedAnnualRatePct, '7.65');
  assert.equal(result.quote?.proposedGrossInterest, '4191.78');
  assert.equal(result.quote?.hypotheticalGrossBeforeRecoveryTaxAndFees, '104191.78');
  assert.equal(result.quote?.netPayable, null);
  for (const [date, rate] of [['2026-03-31','2.55'], ['2026-04-01','5.10'], ['2026-07-01','7.65'], ['2026-10-01','8.25']] as const) {
    assert.equal(simulateClosureChartDraft(confirmedHypothesis, { ...closureInput, requestedDate: date }).quote?.proposedAnnualRatePct, rate);
  }
  assert.equal(simulateClosureChartDraft(confirmedHypothesis, { ...closureInput, requestedDate: '2026-01-15' }).quote, null);
  assert.throws(() => simulateClosureChartDraft(confirmedHypothesis, { ...closureInput, requestedDate: '2027-01-01' }));
});

test('closure draft invalid range/overlap/gap diagnostics without changing source rows', () => {
  const bad = { ...confirmedHypothesis, rows: [
    { sourceLabel: 'first', fromMonths: 1, toMonths: 3, ratePct: '2.55' },
    { sourceLabel: 'overlap', fromMonths: 2, toMonths: 5, ratePct: '5.10' },
    { sourceLabel: 'gap', fromMonths: 6, toMonths: 9, ratePct: '7.65' },
    { sourceLabel: 'invalid', fromMonths: 10, toMonths: 10, ratePct: '8.25' },
  ] };
  const result = inspectClosureChartDraft(bad);
  assert.deepEqual(result.draft, bad);
  assert.ok(result.diagnostics.includes('NIDHI_CLOSURE_SLAB_OVERLAP'));
  assert.ok(result.diagnostics.includes('NIDHI_CLOSURE_SLAB_GAP'));
  assert.ok(result.diagnostics.includes('NIDHI_CLOSURE_SLAB_RANGE_INVALID'));
  assert.equal(simulateClosureChartDraft(bad, closureInput).quote, null);
});

const loanTerms: NidhiLoanCalculationV2Terms = {
  calculationEngineVersion: 'LOAN_V2', interestMethod: 'REDUCING_BALANCE', interestAccrualBasis: 'EQUAL_MONTH',
  repaymentMethod: 'EQUAL_PRINCIPAL', repaymentFrequency: 'MONTHLY', rounding: 'HALF_UP', monthEnd: 'CLAMP',
};
const loan = { principal: '100000', annualRatePct: '12.000000', tenureMonths: 12, startDate: '2026-01-01' };
test('loan V2 equal-principal independent fixture', () => {
  const p = calculateNidhiLoanV2Schedule(loanTerms, loan);
  assert.equal(p.totalPrincipal, '100000.00');
  assert.equal(p.totalInterest, '6500.00');
  assert.equal(p.totalPayable, '106500.00');
  assert.equal(p.schedule[0].interestComponent, '1000.00');
  assert.equal(p.schedule.at(-1)?.totalDue, '8416.70');
  assert.equal(p.schedule.at(-1)?.closingPrincipal, '0.00');
});

test('loan V2 EMI independent fixture', () => {
  const p = calculateNidhiLoanV2Schedule({ ...loanTerms, repaymentMethod: 'EMI' }, loan);
  assert.equal(p.regularEmi, '8884.88');
  assert.equal(p.totalPrincipal, '100000.00');
  assert.equal(p.totalInterest, '6618.53');
  assert.equal(p.totalPayable, '106618.53');
  assert.equal(p.schedule.at(-1)?.totalDue, '8884.85');
  assert.equal(p.schedule.at(-1)?.closingPrincipal, '0.00');
});

test('loan V2 retains six decimal rates, date anchors, zero rate, frequency and residual', () => {
  const precise = calculateNidhiLoanV2Schedule(loanTerms, { ...loan, annualRatePct: '10.123456', startDate: '2026-01-31' });
  assert.equal(precise.schedule[0].interestComponent, '843.62');
  assert.equal(precise.schedule[0].dueDate, '2026-02-28');
  assert.equal(precise.schedule[1].dueDate, '2026-03-31');
  const zero = calculateNidhiLoanV2Schedule({ ...loanTerms, repaymentMethod: 'EMI' }, { ...loan, annualRatePct: '0' });
  assert.equal(zero.totalInterest, '0.00');
  assert.equal(zero.totalPayable, '100000.00');
  for (const [repaymentFrequency, rows] of [['QUARTERLY', 4], ['HALF_YEARLY', 2], ['ANNUALLY', 1]] as const) {
    const q = calculateNidhiLoanV2Schedule({ ...loanTerms, repaymentFrequency }, loan);
    assert.equal(q.schedule.length, rows);
    assert.equal(q.schedule.at(-1)?.closingPrincipal, '0.00');
    assert.equal(q.totalPrincipal, '100000.00');
  }
  assert.throws(() => calculateNidhiLoanV2Schedule({ ...loanTerms, repaymentFrequency: 'QUARTERLY' }, { ...loan, tenureMonths: 5 }), /STUB_UNSUPPORTED/);
  assert.throws(() => calculateNidhiLoanV2Schedule({ ...loanTerms, interestMethod: 'FLAT' } as never, loan));
});
