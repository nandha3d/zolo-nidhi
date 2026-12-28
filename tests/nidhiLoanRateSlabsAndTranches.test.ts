import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import {
  LOAN_RATE_SLAB_OVERRIDE_CODE,
  LOAN_RATE_SLAB_OVERRIDE_SUBJECT,
  NIDHI_LOAN_V2_RATE_SLABS_FLAG,
  illustrateLoanRateSlabs,
  loanRateSlabChartSchema,
  loanSlabChartsMatch,
  resolveEffectiveLoanSlabRate,
} from '../lib/nidhi/loanRateSlabs';
import { resolveLoanRateSlabOverrideInTx } from '../lib/nidhi/loanRateGovernance';
import { evaluateLoanSchemeProposal } from '../lib/nidhi/loanSchemePreview';
import { calculateNidhiLoanV2Schedule, nidhiLoanCalculationV2Schema } from '../lib/nidhi/lendingCalculationV2';
import { deriveSignedLoanDaysPastDue, simulateNidhiLoanServicingFromEvents } from '../lib/nidhi/lendingServicingPreview';
import { enforceCompanyPolicy } from '../lib/nidhi/companyProductPolicy';
import { COMPANY_PRODUCT_POLICY_FLAG } from '../lib/nidhi/companyPolicyFlag';
import { resolveReviewedFinancialClause } from '../lib/nidhi/regulatory/financialClause';
import {
  canonicalLoanSchemeDraftInputSchema,
  canonicalLoanSchemeDraftSchema,
  saveCanonicalLoanSchemeDraft,
} from '../lib/nidhi/loanSchemes';
import { readFileSync } from 'node:fs';
import { nidhiUpperRef } from '../lib/nidhi/lendingLifecycleRules';
import prisma from '../lib/db';

const sampleClientChart = {
  policyMode: 'CLIENT_CUSTOM_SLAB' as const,
  rateInterpretation: 'FINAL_ANNUAL_PCT' as const,
  tiers: [
    { label: 'Up to 7th', triggerKind: 'DUE_DAY_WINDOW' as const, fromValue: 1, toValue: 7, annualRatePct: '14.75' },
    { label: 'Above 7th', triggerKind: 'DUE_DAY_WINDOW' as const, fromValue: 8, toValue: 31, annualRatePct: '15.25' },
    { label: 'Above 1 month', triggerKind: 'OVERDUE_MONTHS' as const, fromValue: 1, toValue: 2, annualRatePct: '16' },
    { label: 'Above 3 months', triggerKind: 'OVERDUE_MONTHS' as const, fromValue: 3, toValue: null, annualRatePct: '18' },
  ],
};

const dailyTerms = {
  calculationEngineVersion: 'LOAN_V2', interestMethod: 'REDUCING_BALANCE', interestAccrualBasis: 'CALENDAR_MONTH',
  monthlyDueDay: 7, repaymentMethod: 'INTEREST_ONLY', repaymentFrequency: 'MONTHLY', rounding: 'HALF_UP',
  monthEnd: 'CLAMP', rateSlabs: sampleClientChart, allowMultiTranche: true,
  servicing: { accrualConvention: 'ACTUAL_365_FIXED', afterMaturity: 'STOP_AT_MATURITY', charges: 'NO_CHARGES' },
} as const;
const dailyLoan = { principal: '200000', annualRatePct: '14.75', tenureMonths: 6, startDate: '2026-12-27' };
const dailyQuote = calculateNidhiLoanV2Schedule(dailyTerms, dailyLoan);
const dailyPosition = (through: string, receipts: { reference: string; valueDate: string; amount: string }[] = []) =>
  simulateNidhiLoanServicingFromEvents(dailyQuote, ['CHARGES', 'INTEREST', 'PRINCIPAL'], {
    through, receipts, accrualConvention: 'ACTUAL_365_FIXED',
  });

test('calendar billing prorates the first month and settles the residual at contractual maturity', () => {
  assert.deepEqual(dailyQuote.schedule.slice(0, 3).map(r => [r.dueDate, r.interestComponent]), [
    ['2027-01-07', '404.11'], ['2027-02-07', '2505.48'], ['2027-03-07', '2263.01'],
  ]);
  assert.equal(dailyQuote.schedule.at(-1)?.dueDate, '2027-06-27');
  assert.equal(dailyPosition('2027-01-07').dueInterest, '404.11');
  assert.equal(dailyPosition('2027-02-07', [{ reference: 'paid', valueDate: '2027-01-07', amount: '404.11' }]).dueInterest, '2505.48');
  assert.equal(dailyPosition('2027-06-27').earnedOrdinaryInterest, dailyPosition('2027-07-27').earnedOrdinaryInterest);
  for (const change of [{ monthlyDueDay: 0 }, { monthlyDueDay: 32 }, { servicing: undefined }, { repaymentMethod: 'EMI' }]) {
    assert.equal(nidhiLoanCalculationV2Schema.safeParse({ ...dailyTerms, ...change }).success, false);
  }
});

test('only unpaid bills escalate prospectively, including rollover, partial cure and strict anniversaries', () => {
  assert.equal(dailyPosition('2026-12-29').appliedRatePct, '14.750000');
  assert.equal(dailyPosition('2027-01-07').appliedRatePct, '14.750000');
  assert.equal(dailyPosition('2027-01-08').appliedRatePct, '15.250000');
  assert.equal(dailyPosition('2027-02-07').dueInterest, '2975.34');
  assert.equal(dailyPosition('2027-02-07').appliedRatePct, '15.250000');
  assert.equal(dailyPosition('2027-02-08').appliedRatePct, '16.000000');
  assert.equal(dailyPosition('2027-04-07').appliedRatePct, '16.000000');
  assert.equal(dailyPosition('2027-04-08').appliedRatePct, '18.000000');
  const partial = { reference: 'part', valueDate: '2027-02-08', amount: '404.10' };
  assert.equal(dailyPosition('2027-02-08', [partial]).appliedRatePct, '16.000000');
  assert.equal(dailyPosition('2027-02-08', [{ ...partial, amount: '404.11' }]).appliedRatePct, '15.250000');
  const cured = dailyPosition('2027-02-08', [{ ...partial, amount: '2975.34' }]);
  assert.equal(cured.appliedRatePct, '14.750000');
  assert.equal(cured.dueInterest, '0.00');
  assert.equal(deriveSignedLoanDaysPastDue(dailyQuote, cured), 0);
});

test('calendar principal changes on value date, including tranches and leap-year clamping', () => {
  const quote = calculateNidhiLoanV2Schedule(dailyTerms, { ...dailyLoan, startDate: '2026-08-01' });
  const pos = simulateNidhiLoanServicingFromEvents(quote, ['INTEREST', 'PRINCIPAL', 'CHARGES'], {
    through: '2026-09-07', accrualConvention: 'ACTUAL_365_FIXED',
    disbursements: [{ reference: 'extra', valueDate: '2026-08-05', amount: '5000' }],
    receipts: [{ reference: 'paid', valueDate: '2026-08-05', amount: '10000' }],
  });
  assert.equal(pos.dueInterest, '2450.92');
  assert.equal(pos.outstandingPrincipal, '195000.00');
  const leap = calculateNidhiLoanV2Schedule({ ...dailyTerms, monthlyDueDay: 31 }, { ...dailyLoan, startDate: '2028-01-31' });
  assert.equal(leap.schedule[0].dueDate, '2028-02-29');
  assert.equal(leap.schedule[0].interestComponent, '80.82');
});

test('combined collections pay billed interest first and preserve earned interest for payoff', () => {
  const collection = { reference: 'combined', valueDate: '2027-01-07', amount: '2000' };
  const position = dailyPosition(collection.valueDate, [collection]);
  assert.equal(position.receipts[0].interestApplied, '404.11');
  assert.equal(position.outstandingPrincipal, '198404.11');
  assert.equal(position.dueInterest, '0.00');
  assert.equal(position.unpaidOrdinaryInterest, '484.93');
  const closed = dailyPosition(collection.valueDate, [collection,
    { ...collection, reference: 'payoff', amount: position.principalAndEarnedInterest }]);
  assert.equal(closed.principalAndEarnedInterest, '0.00');
  assert.equal(closed.unappliedReceipts, '0.00');
});

test('ceiling compares every tier even when the base rate is eligible', () => {
  const proposal = { annualRatePct: '14.75', maxLtvPct: '70', maxTenureMonths: 6, maxPrincipal: '200000',
    collateralClass: 'GOLD', companyMaxLtvPct: '75', companyMaxTenureMonths: 12, companyMaxExposure: '300000',
    highestOfferedDepositRatePct: '10.25', statutoryMaxSpreadPct: '7.5', companyMaxSpreadPct: '7.5' };
  const result = evaluateLoanSchemeProposal({ ...proposal, slabRates: sampleClientChart.tiers.map(t => t.annualRatePct) });
  assert.equal(result.maximumRatePct, '17.750000');
  assert.deepEqual(result.diagnostics, ['NIDHI_STATUTORY_RATE_CAP_EXCEEDED']);
  assert.deepEqual(evaluateLoanSchemeProposal({ ...proposal, slabRates: ['17.75'] }).diagnostics, []);
});

test('loanRateSlabChartSchema accepts valid multi-tier charts and rejects overlaps, inverted ranges, and invalid rates', () => {
  const parsed = loanRateSlabChartSchema.parse(sampleClientChart);
  assert.equal(parsed.tiers.length, 4);
  assert.equal(parsed.tiers[0].annualRatePct, '14.750000');
  assert.equal(parsed.tiers[3].annualRatePct, '18.000000');
  assert.equal(loanSlabChartsMatch(parsed, loanRateSlabChartSchema.parse({
    ...sampleClientChart,
    tiers: [...sampleClientChart.tiers].reverse(),
  })), true);

  assert.throws(() => loanRateSlabChartSchema.parse({
    ...sampleClientChart,
    tiers: [
      { label: 'A', triggerKind: 'DUE_DAY_WINDOW', fromValue: 1, toValue: 10, annualRatePct: '14' },
      { label: 'B', triggerKind: 'DUE_DAY_WINDOW', fromValue: 10, toValue: 20, annualRatePct: '15' },
    ],
  }), /NIDHI_LOAN_RATE_SLAB_OVERLAP/);

  assert.throws(() => loanRateSlabChartSchema.parse({
    ...sampleClientChart,
    tiers: [{ label: 'Bad', triggerKind: 'OVERDUE_DAYS', fromValue: 10, toValue: 5, annualRatePct: '15' }],
  }), /NIDHI_LOAN_RATE_SLAB_RANGE_INVALID/);

  assert.throws(() => loanRateSlabChartSchema.parse({
    ...sampleClientChart,
    tiers: [{ label: 'BadDay', triggerKind: 'DUE_DAY_WINDOW', fromValue: 0, toValue: 7, annualRatePct: '14' }],
  }), /NIDHI_LOAN_RATE_SLAB_RANGE_INVALID/);

  assert.throws(() => loanRateSlabChartSchema.parse({
    ...sampleClientChart,
    tiers: [{ label: 'TooHigh', triggerKind: 'OVERDUE_DAYS', fromValue: 1, toValue: 30, annualRatePct: '101' }],
  }), /NIDHI_LOAN_RATE_SLAB_INVALID/);
});

test('resolveEffectiveLoanSlabRate honors precedence across due-day window and overdue months', () => {
  const chart = loanRateSlabChartSchema.parse(sampleClientChart);
  assert.equal(resolveEffectiveLoanSlabRate(chart, '14.75', { paymentDayOfMonth: 5, daysPastDue: 0, overdueCompletedMonths: 0 }).annualRatePct, '14.750000');
  assert.equal(resolveEffectiveLoanSlabRate(chart, '14.75', { paymentDayOfMonth: 7, daysPastDue: 0, overdueCompletedMonths: 0 }).annualRatePct, '14.750000');
  assert.equal(resolveEffectiveLoanSlabRate(chart, '14.75', { paymentDayOfMonth: 8, daysPastDue: 0, overdueCompletedMonths: 0 }).annualRatePct, '15.250000');
  assert.equal(resolveEffectiveLoanSlabRate(chart, '14.75', { paymentDayOfMonth: 3, daysPastDue: 35, overdueCompletedMonths: 1 }).annualRatePct, '16.000000');
  assert.equal(resolveEffectiveLoanSlabRate(chart, '14.75', { paymentDayOfMonth: 2, daysPastDue: 95, overdueCompletedMonths: 3 }).annualRatePct, '18.000000');
  assert.equal(resolveEffectiveLoanSlabRate(chart, '14.75', { paymentDayOfMonth: 2, daysPastDue: 180, overdueCompletedMonths: 6 }).matchedTier?.label, 'Above 3 months');

  const illustration = illustrateLoanRateSlabs(chart, '100000.00', 'HALF_UP');
  assert.equal(illustration.quoteOnly, true);
  assert.equal(illustration.liveExecutionAllowed, false);
  assert.deepEqual(illustration.rows.map((r) => r.monthlyInterest), ['1229.17', '1270.83', '1333.33', '1500.00']);
});

test('INTEREST_ONLY executable schedule keeps principal at maturity and 0 DPD when interest is paid', () => {
  const terms = nidhiLoanCalculationV2Schema.parse({
    calculationEngineVersion: 'LOAN_V2',
    interestMethod: 'REDUCING_BALANCE',
    interestAccrualBasis: 'EQUAL_MONTH',
    repaymentMethod: 'INTEREST_ONLY',
    repaymentFrequency: 'MONTHLY',
    rounding: 'HALF_UP',
    monthEnd: 'CLAMP',
    allowMultiTranche: true,
    servicing: {
      accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
      afterMaturity: 'STOP_AT_MATURITY',
      charges: 'NO_CHARGES',
    },
  });
  const quote = calculateNidhiLoanV2Schedule(terms, {
    principal: '300000.00',
    annualRatePct: '14.750000',
    tenureMonths: 6,
    startDate: '2026-06-01',
  });
  assert.equal(quote.regularEmi, null);
  assert.equal(quote.totalPrincipal, '300000.00');
  assert.equal(quote.schedule[0].principalComponent, '0.00');
  assert.equal(quote.schedule[0].interestComponent, '3687.50');
  assert.equal(quote.schedule[0].totalDue, '3687.50');
  assert.equal(quote.schedule[5].principalComponent, '300000.00');
  assert.equal(quote.schedule[5].closingPrincipal, '0.00');

  // Paying only interest on months 1 & 2 leaves DPD === 0
  const pos = simulateNidhiLoanServicingFromEvents(quote, ['INTEREST', 'PRINCIPAL', 'CHARGES'], {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
    through: '2026-08-15',
    receipts: [
      { reference: 'r1', valueDate: '2026-07-01', amount: '3687.50' },
      { reference: 'r2', valueDate: '2026-08-01', amount: '3687.50' },
    ],
  });
  assert.equal(pos.outstandingPrincipal, '300000.00');
  assert.equal(deriveSignedLoanDaysPastDue(quote, pos), 0);
});

test('multi-tranche disbursements accrue accurately across tranche dates and handle part-payments', () => {
  const terms = nidhiLoanCalculationV2Schema.parse({
    calculationEngineVersion: 'LOAN_V2',
    interestMethod: 'REDUCING_BALANCE',
    interestAccrualBasis: 'EQUAL_MONTH',
    repaymentMethod: 'INTEREST_ONLY',
    repaymentFrequency: 'MONTHLY',
    rounding: 'HALF_UP',
    monthEnd: 'CLAMP',
    allowMultiTranche: true,
    servicing: {
      accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
      afterMaturity: 'STOP_AT_MATURITY',
      charges: 'NO_CHARGES',
    },
  });
  const quote = calculateNidhiLoanV2Schedule(terms, {
    principal: '100000.00',
    annualRatePct: '12.000000',
    tenureMonths: 3,
    startDate: '2026-04-01',
  });
  // Month 1 has 30 days (Apr 1 -> May 1):
  // First 15 days (Apr 1 -> Apr 16): 100,000 * 1% * 15/30 = 500.00
  // Next 15 days (Apr 16 -> May 1): 200,000 * 1% * 15/30 = 1,000.00 -> total 1,500.00
  const pos = simulateNidhiLoanServicingFromEvents(quote, ['INTEREST', 'PRINCIPAL', 'CHARGES'], {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
    through: '2026-05-01',
    disbursements: [{ reference: 'tranche-2', valueDate: '2026-04-16', amount: '100000.00' }],
    receipts: [],
  });
  assert.equal(pos.totalDisbursedPrincipal, '200000.00');
  assert.equal(pos.outstandingPrincipal, '200000.00');
  assert.equal(pos.earnedOrdinaryInterest, '1500.00');

  // With a 50,000 principal-first payment on Apr 16? No, on Apr 21 after tranche-2:
  const afterPart = simulateNidhiLoanServicingFromEvents(quote, ['PRINCIPAL', 'INTEREST', 'CHARGES'], {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
    through: '2026-05-01',
    disbursements: [{ reference: 'tranche-2', valueDate: '2026-04-16', amount: '100000.00' }],
    receipts: [{ reference: 'part-1', valueDate: '2026-04-21', amount: '50000.00' }],
  });
  // Apr 1->16: 100k*15/30 = 500; Apr 16->21: 200k*5/30 = 333.3333; Apr 21->May 1: 150k*10/30 = 500 -> 1333.33
  assert.equal(afterPart.outstandingPrincipal, '150000.00');
  assert.equal(afterPart.earnedOrdinaryInterest, '1333.33');
  assert.equal(deriveSignedLoanDaysPastDue(quote, afterPart, undefined, afterPart.totalDisbursedPrincipal), 0);
});

test('stepped-rate slabs adjust accrual rate dynamically for late/overdue windows', () => {
  const chart = loanRateSlabChartSchema.parse(sampleClientChart);
  const terms = nidhiLoanCalculationV2Schema.parse({
    calculationEngineVersion: 'LOAN_V2',
    interestMethod: 'REDUCING_BALANCE',
    interestAccrualBasis: 'EQUAL_MONTH',
    repaymentMethod: 'INTEREST_ONLY',
    repaymentFrequency: 'MONTHLY',
    rounding: 'HALF_UP',
    monthEnd: 'CLAMP',
    rateSlabs: chart,
    servicing: {
      accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
      afterMaturity: 'STOP_AT_MATURITY',
      charges: 'NO_CHARGES',
    },
  });
  const quote = calculateNidhiLoanV2Schedule(terms, {
    principal: '100000.00',
    annualRatePct: '14.750000',
    tenureMonths: 6,
    startDate: '2026-06-01',
  });
  const prompt = simulateNidhiLoanServicingFromEvents(quote, ['INTEREST', 'PRINCIPAL', 'CHARGES'], {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
    through: '2026-06-07',
    receipts: [],
  });
  assert.equal(prompt.appliedRatePct, '14.750000');
  assert.equal(prompt.matchedSlabLabel, 'Up to 7th');

  const late = simulateNidhiLoanServicingFromEvents(quote, ['INTEREST', 'PRINCIPAL', 'CHARGES'], {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
    through: '2026-06-15',
    receipts: [],
  });
  assert.equal(late.appliedRatePct, '15.250000');
  assert.equal(late.matchedSlabLabel, 'Above 7th');

  const overdueTwoMonths = simulateNidhiLoanServicingFromEvents(quote, ['INTEREST', 'PRINCIPAL', 'CHARGES'], {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
    through: '2026-09-05',
    receipts: [],
  });
  assert.equal(overdueTwoMonths.appliedRatePct, '16.000000');
  assert.equal(overdueTwoMonths.matchedSlabLabel, 'Above 1 month');

  const overdueFourMonths = simulateNidhiLoanServicingFromEvents(quote, ['INTEREST', 'PRINCIPAL', 'CHARGES'], {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
    through: '2026-11-05',
    receipts: [],
  });
  assert.equal(overdueFourMonths.appliedRatePct, '18.000000');
  assert.equal(overdueFourMonths.matchedSlabLabel, 'Above 3 months');
});

test('resolveLoanRateSlabOverrideInTx fails closed unless flag is ON and override is ACTIVE VERIFIED matching chart', async () => {
  const chart = loanRateSlabChartSchema.parse(sampleClientChart);
  const scope = { tenantId: 't1', appType: 'microlending', branchId: 'b1', productCategory: 'LOAN' };
  const from = new Date('2026-01-01T00:00:00Z');
  const until = new Date('2028-01-01T00:00:00Z');
  const digest = 'ab'.repeat(32);

  let flagOn = false;
  let overrideRow: Record<string, unknown> | null = {
    id: 'ovr-1',
    tenantId: 't1',
    appType: 'microlending',
    branchId: null,
    overrideCode: 'OVR-LOAN-SLAB-01',
    versionNumber: 1,
    scopeType: 'COMPANY',
    scopeTargetRef: null,
    statutoryRuleCode: LOAN_RATE_SLAB_OVERRIDE_CODE,
    overrideSubject: LOAN_RATE_SLAB_OVERRIDE_SUBJECT,
    overrideType: 'STATUTORY_EXEMPTION',
    originalStatutoryValueJson: 'STATUTORY_RULE_16',
    proposedOverrideValueJson: chart,
    legalRegulatoryBasis: 'Test exemption ref',
    requiredReviewsJson: ['CS_OR_LEGAL', 'CA'],
    professionalReviewsJson: [
      { slot: 'CS_OR_LEGAL', discipline: 'CS', decision: 'APPROVED', opinionSupportsLegality: true },
      { slot: 'CA', discipline: 'CA', decision: 'APPROVED', opinionSupportsLegality: true },
    ],
    workflowStatus: 'ACTIVE',
    effectiveFrom: from,
    effectiveTo: until,
  };

  const tx = {
    appSetting: {
      findUnique: async ({ where }: { where: { tenantId_key: { key: string } } }) =>
        where.tenantId_key.key === NIDHI_LOAN_V2_RATE_SLABS_FLAG && flagOn ? { value: '1' } : null,
    },
    nidhiPolicyVersion: {
      findMany: async () => [{
        id: 'pol-1', versionCode: 'P1', legalEntityRef: 'CIN', legalRegime: 'NIDHI',
        appliesFrom: from, appliesUntil: until, approval: { approvedAt: from, evidenceHash: digest },
        sourceRegister: [{ ruleId: 'N09', url: 'https://www.mca.gov.in/Ministry/pdf/NidhiRules_01072019.pdf', reviewStatus: 'PROFESSIONALLY_REVIEWED' }],
      }],
    },
    auditLog: { findMany: async () => [] },
    nidhiCompanyApplicabilityProfile: {
      findFirst: async () => ({
        id: 'prof-1', cohort: 'COHORT', revision: 1, operatingStatus: 'OPERATING',
        approvedAt: from, effectiveFrom: from, effectiveTo: until, checkerId: 'chk', makerId: 'mkr',
      }),
    },
    nidhiRegulatoryBundle: {
      findMany: async () => [{
        id: 'b-1', bundleCode: 'B1', bundleDigest: digest, reviewStatus: 'PUBLISHED_PROFESSIONAL',
        clauseRevisionIdsJson: ['c-1'], effectiveFrom: from, effectiveTo: until,
      }],
    },
    nidhiStatutoryOverride: {
      findMany: async () => (overrideRow ? [overrideRow] : []),
    },
  } as unknown as Prisma.TransactionClient;

  // Flag OFF -> denied
  assert.equal((await resolveLoanRateSlabOverrideInTx(tx, scope, '2026-06-01', chart)).eligible, false);

  // Flag ON + valid VERIFIED override -> allowed
  flagOn = true;
  const okRes = await resolveLoanRateSlabOverrideInTx(tx, scope, '2026-06-01', chart);
  assert.equal(okRes.eligible, true);
  assert.equal(okRes.overrideId, 'ovr-1');

  // COMPANY_EXCEPTION -> NON_COMPLIANT_DEVIATION -> blocked
  overrideRow = { ...overrideRow, overrideType: 'COMPANY_EXCEPTION' };
  assert.equal((await resolveLoanRateSlabOverrideInTx(tx, scope, '2026-06-01', chart)).eligible, false);

  // REVOKED -> blocked
  overrideRow = { ...overrideRow, overrideType: 'STATUTORY_EXEMPTION', workflowStatus: 'REVOKED' };
  assert.equal((await resolveLoanRateSlabOverrideInTx(tx, scope, '2026-06-01', chart)).eligible, false);

  // Mismatched tier rate -> blocked
  overrideRow = {
    ...overrideRow,
    workflowStatus: 'ACTIVE',
    proposedOverrideValueJson: {
      ...chart,
      tiers: chart.tiers.map((t, i) => (i === 0 ? { ...t, annualRatePct: '13.00' } : t)),
    },
  };
  assert.equal((await resolveLoanRateSlabOverrideInTx(tx, scope, '2026-06-01', chart)).eligible, false);
});

test('enforceCompanyPolicy rejects a loan scheme whose stepped slab tier exceeds maximumRate', async () => {
  const chart = loanRateSlabChartSchema.parse(sampleClientChart);
  const from = new Date('2026-01-01T00:00:00Z');
  const until = new Date('2028-01-01T00:00:00Z');
  const baseTx = {
    appSetting: { findUnique: async () => null },
    nidhiPolicyVersion: {
      findMany: async () => [{
        id: 'pol-1', versionCode: 'P1', legalEntityRef: 'CIN', legalRegime: 'NIDHI',
        appliesFrom: from, appliesUntil: until, approval: { approvedAt: from, evidenceHash: 'ee'.repeat(32) },
        sourceRegister: [{ ruleId: 'N09', url: 'https://www.mca.gov.in/Ministry/pdf/NidhiRules_01072019.pdf', reviewStatus: 'PROFESSIONALLY_REVIEWED' }],
      }],
    },
    auditLog: { findMany: async () => [] },
    nidhiCompanyApplicabilityProfile: {
      findFirst: async () => ({
        id: 'p1', cohort: 'COHORT', revision: 1, operatingStatus: 'OPERATING', isSyntheticTraining: false,
        approvedAt: from, effectiveFrom: from, effectiveTo: until, checkerId: 'c', makerId: 'm',
      }),
    },
    nidhiRegulatoryBundle: {
      findMany: async () => [{
        id: 'b1', bundleCode: 'B1', bundleDigest: 'aa'.repeat(32), reviewStatus: 'PUBLISHED_PROFESSIONAL',
        clauseRevisionIdsJson: ['c1'], effectiveFrom: from, effectiveTo: until,
      }],
    },
    nidhiStatutoryClauseRevision: {
      findMany: async () => [{
        id: 'c1', sourceArtifactId: 's1', curatorId: 'cur', reviewerId: 'rev',
        applicableCohortsJson: ['COHORT'], commandsJson: ['sanctionSecuredLoan'],
        parameterDigest: 'cc'.repeat(32),
        parametersJson: { maxSpreadAboveHighestDepositPct: '7.50', requireReducingBalance: true },
      }],
    },
    nidhiRegulatorySourceArtifact: {
      findFirst: async () => ({ id: 's1', checksumSha256: 'dd'.repeat(32), curatorId: 'cur', reviewerId: 'rev' }),
    },
  };

  const actor = { tenantId: 't1', appType: 'microlending', branchId: 'b1', userId: 'c', role: 'admin' };
  const resolved = await resolveReviewedFinancialClause(
    baseTx as unknown as Prisma.TransactionClient,
    actor,
    '2026-06-01',
    null,
    { clauseCode: 'WP29-CLAUSE-E-06', handlerKey: 'E06_LOAN_INTEREST_SPREAD_EQUALITY', command: 'sanctionSecuredLoan' },
  );
  assert.ok(resolved);
  const evidence = {
    clauses: [{ ...resolved.evidence, clauseCode: 'WP29-CLAUSE-E-06' }],
  };
  const tx = {
    ...baseTx,
    appSetting: {
      findUnique: async ({ where }: { where: { tenantId_key: { key: string } } }) =>
        where.tenantId_key.key === COMPANY_PRODUCT_POLICY_FLAG ? { value: '1' } : null,
    },
    nidhiCompanyProductPolicy: {
      findMany: async () => [{
        makerId: 'm', managementId: 'mg', checkerId: 'c', endorsedAt: from, decidedAt: from,
        minimumMonths: 1, maximumMonths: 12, maximumRate: new Prisma.Decimal('16.000000'), evidence,
      }],
    },
  } as unknown as Prisma.TransactionClient;

  await assert.rejects(
    enforceCompanyPolicy(tx, actor, 'LOAN', new Date('2026-06-01T00:00:00Z'), {
      minTenureMonths: 1,
      maxTenureMonths: 12,
      annualRatePct: new Prisma.Decimal('14.750000'),
      calculationTermsJson: { rateSlabs: chart },
    }),
    /NIDHI_COMPANY_POLICY_LIMIT/,
  );
});

test('canonicalLoanSchemeDraftInputSchema allows optional evidenceHash while strict draft schema requires 64-hex digest', () => {
  const baseDraft = {
    schemeCode: 'ln-v2-opt-ev',
    name: 'Optional evidence draft',
    lendingTermsId: 'terms-1',
    collateralClass: 'GOLD' as const,
    effectiveFrom: '2026-12-27',
    effectiveTo: '2027-12-27',
    minPrincipal: '1000.00',
    maxPrincipal: '500000.00',
    minTenureMonths: 1,
    maxTenureMonths: 12,
    annualRatePct: '14.50',
    maxLtvPct: '75.00',
    pricingMethod: 'REDUCING_BALANCE_V2' as const,
    repaymentFrequency: 'MONTHLY' as const,
    allocationOrder: ['CHARGES', 'INTEREST', 'PRINCIPAL'] as ('CHARGES' | 'INTEREST' | 'PRINCIPAL')[],
    calculationTerms: {
      calculationEngineVersion: 'LOAN_V2' as const,
      interestMethod: 'REDUCING_BALANCE' as const,
      interestAccrualBasis: 'EQUAL_MONTH' as const,
      repaymentMethod: 'EQUAL_PRINCIPAL' as const,
      repaymentFrequency: 'MONTHLY' as const,
      rounding: 'HALF_UP' as const,
      monthEnd: 'CLAMP' as const,
    },
  };
  assert.equal(canonicalLoanSchemeDraftInputSchema.safeParse(baseDraft).success, true);
  assert.equal(canonicalLoanSchemeDraftInputSchema.safeParse({ ...baseDraft, evidenceHash: 'ab'.repeat(32) }).success, true);
  assert.equal(canonicalLoanSchemeDraftInputSchema.safeParse({ ...baseDraft, evidenceHash: 'bad-hash' }).success, false);
  assert.equal(canonicalLoanSchemeDraftSchema.safeParse(baseDraft).success, false);
  assert.equal(canonicalLoanSchemeDraftSchema.safeParse({ ...baseDraft, evidenceHash: 'ab'.repeat(32) }).success, true);
});

test('saveCanonicalLoanSchemeDraft with draftId updates DRAFT/RETURNED in-place and blocks ACTIVE or other maker drafts', async () => {
  const prevEnv = {
    DEPLOYMENT_EDITION: process.env.DEPLOYMENT_EDITION,
    NIDHI_ENVIRONMENT: process.env.NIDHI_ENVIRONMENT,
    NIDHI_TENANT_ID: process.env.NIDHI_TENANT_ID,
    NIDHI_ORIGIN: process.env.NIDHI_ORIGIN,
    DATABASE_URL: process.env.DATABASE_URL,
    NIDHI_SANDBOX_LEDGER_WRITES: process.env.NIDHI_SANDBOX_LEDGER_WRITES,
    NIDHI_POLICY_MAKER_ID: process.env.NIDHI_POLICY_MAKER_ID,
    NIDHI_POLICY_CHECKER_ID: process.env.NIDHI_POLICY_CHECKER_ID,
  };
  const origTx = prisma.$transaction;

  const actor = { tenantId: 't1', appType: 'microlending', branchId: 'b1', userId: 'maker-1', role: 'admin' };
  const rows = new Map<string, Record<string, unknown>>([
    ['draft-returned', {
      id: 'draft-returned',
      tenantId: 't1',
      appType: 'microlending',
      branchId: 'b1',
      schemeCode: 'ln-edit-01',
      name: 'Old Name',
      revisionNumber: 2,
      lendingTermsId: 'terms-1',
      collateralClass: 'GOLD',
      status: 'RETURNED',
      effectiveFrom: new Date('2026-12-27T00:00:00Z'),
      effectiveTo: new Date('2027-12-27T00:00:00Z'),
      minPrincipal: new Prisma.Decimal('1000.00'),
      maxPrincipal: new Prisma.Decimal('100000.00'),
      minTenureMonths: 3,
      maxTenureMonths: 12,
      annualRatePct: new Prisma.Decimal('14.000000'),
      pricingMethod: 'REDUCING_BALANCE_V2',
      calculationTermsJson: null,
      maxLtvPct: new Prisma.Decimal('75.00'),
      repaymentFrequency: 'MONTHLY',
      allocationOrderJson: ['CHARGES', 'INTEREST', 'PRINCIPAL'],
      disclosureTemplateId: null,
      makerId: 'maker-1',
      checkerId: 'checker-1',
      approvedAt: null,
      retiredAt: null,
    }],
    ['draft-active', {
      id: 'draft-active',
      tenantId: 't1',
      appType: 'microlending',
      branchId: 'b1',
      schemeCode: 'ln-edit-01',
      name: 'Active Scheme',
      revisionNumber: 1,
      status: 'ACTIVE',
      makerId: 'maker-1',
      approvedAt: new Date('2026-12-20T00:00:00Z'),
    }],
    ['draft-other-maker', {
      id: 'draft-other-maker',
      tenantId: 't1',
      appType: 'microlending',
      branchId: 'b1',
      schemeCode: 'ln-edit-01',
      name: 'Other Maker Draft',
      revisionNumber: 3,
      status: 'DRAFT',
      makerId: 'maker-2',
      approvedAt: null,
    }],
  ]);

  let updateCalled = 0;
  let createCalled = 0;
  const mockTx = {
    $queryRaw: async () => [{ id: 't1' }],
    tenant: { count: async () => 1 },
    tenantSubscription: { findUnique: async () => ({ premiumAccountingEnabled: true, status: 'active' }) },
    appSetting: { findUnique: async () => null },
    user: { findFirst: async () => ({ branchId: 'b1' }) },
    branch: { findFirst: async () => ({ enabledModules: ['microlending'] }) },
    userBranchModule: { findUnique: async () => null },
    nidhiLendingPolicyTerms: {
      findFirst: async () => ({
        id: 'terms-1',
        tenantId: 't1',
        appType: 'microlending',
        collateralClass: 'GOLD',
        maxLtvPct: new Prisma.Decimal('75.00'),
        maxTenureMonths: 12,
        approvedAt: new Date('2026-01-01T00:00:00Z'),
      }),
    },
    nidhiLoanSchemeVersion: {
      findFirst: async ({ where }: { where: { id?: string } }) =>
        where.id ? (rows.get(where.id) ?? null) : null,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        updateCalled += 1;
        const next = {
          ...rows.get(where.id),
          ...data,
          minPrincipal: new Prisma.Decimal(String(data.minPrincipal)),
          maxPrincipal: new Prisma.Decimal(String(data.maxPrincipal)),
          annualRatePct: new Prisma.Decimal(String(data.annualRatePct)),
          maxLtvPct: new Prisma.Decimal(String(data.maxLtvPct)),
        };
        rows.set(where.id, next);
        return next;
      },
      create: async () => {
        createCalled += 1;
        throw new Error('UNEXPECTED_CREATE');
      },
    },
  };

  const payload = {
    schemeCode: 'ln-edit-01',
    name: 'Updated Name',
    lendingTermsId: 'terms-1',
    collateralClass: 'GOLD' as const,
    effectiveFrom: '2026-12-27',
    effectiveTo: '2027-12-27',
    minPrincipal: '5000.00',
    maxPrincipal: '250000.00',
    minTenureMonths: 3,
    maxTenureMonths: 12,
    annualRatePct: '14.50',
    maxLtvPct: '75.00',
    pricingMethod: 'REDUCING_BALANCE_V2' as const,
    repaymentFrequency: 'MONTHLY' as const,
    allocationOrder: ['CHARGES', 'INTEREST', 'PRINCIPAL'] as ('CHARGES' | 'INTEREST' | 'PRINCIPAL')[],
    evidenceHash: 'ab'.repeat(32),
    calculationTerms: {
      calculationEngineVersion: 'LOAN_V2' as const,
      interestMethod: 'REDUCING_BALANCE' as const,
      interestAccrualBasis: 'EQUAL_MONTH' as const,
      repaymentMethod: 'INTEREST_ONLY' as const,
      repaymentFrequency: 'MONTHLY' as const,
      rounding: 'HALF_UP' as const,
      monthEnd: 'CLAMP' as const,
      allowMultiTranche: true,
    },
  };

  try {
    process.env.DEPLOYMENT_EDITION = 'NIDHI_CORE';
    process.env.NIDHI_ENVIRONMENT = 'sandbox';
    process.env.NIDHI_TENANT_ID = 't1';
    process.env.NIDHI_ORIGIN = 'http://localhost:3000';
    process.env.DATABASE_URL = 'mysql://127.0.0.1:3306/nidhi_sandbox_unit';
    process.env.NIDHI_SANDBOX_LEDGER_WRITES = 'true';
    process.env.NIDHI_POLICY_MAKER_ID = 'maker-1';
    process.env.NIDHI_POLICY_CHECKER_ID = 'checker-1';
    (prisma as unknown as { $transaction: unknown }).$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(mockTx);

    const updated = await saveCanonicalLoanSchemeDraft(actor, payload, { draftId: 'draft-returned' });
    assert.equal(updated.id, 'draft-returned');
    assert.equal(updated.revisionNumber, 2);
    assert.equal(updated.status, 'DRAFT');
    assert.equal(updated.name, 'Updated Name');
    assert.equal(updated.minPrincipal, '5000.00');
    assert.equal(updateCalled, 1);
    assert.equal(createCalled, 0);

    await assert.rejects(
      saveCanonicalLoanSchemeDraft(actor, payload, { draftId: 'draft-active' }),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );
    await assert.rejects(
      saveCanonicalLoanSchemeDraft(actor, payload, { draftId: 'draft-other-maker' }),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );
  } finally {
    (prisma as unknown as { $transaction: unknown }).$transaction = origTx;
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
});

test('uppercase loan codes and collateral packet barcodes are accepted across lending, V2 contract, and policy schemas', () => {
  assert.equal(nidhiUpperRef.safeParse('LN-E2E-GOLD-01').success, true);
  assert.equal(nidhiUpperRef.safeParse('GLD-E2E-JANANI-01').success, true);
  assert.equal(nidhiUpperRef.safeParse('cmy5uaq22004suicfcbkblcg1').success, true);
  assert.equal(nidhiUpperRef.safeParse('BAD SPACE').success, false);

  const routeSrc = readFileSync('app/api/nidhi/customer/lending/route.ts', 'utf8');
  const contractSrc = readFileSync('lib/nidhi/loanV2Contract.ts', 'utf8');
  const decisionSrc = readFileSync('lib/nidhi/customerPolicyDecision.ts', 'utf8');

  assert.match(routeSrc, /command:\s*z\.literal\('quoteLoan'\)[\s\S]*?collateralId:\s*nidhiUpperRef,/);
  assert.match(routeSrc, /command:\s*z\.literal\('sanctionLoan'\)[\s\S]*?loanCode:\s*nidhiUpperRef[\s\S]*?collateralId:\s*nidhiUpperRef/);
  assert.match(contractSrc, /collateralId:\s*nidhiUpperRef/);
  assert.match(decisionSrc, /kind:\s*z\.literal\('sanctionLoan'\)[\s\S]*?loanCode:\s*nidhiUpperRef[\s\S]*?collateralId:\s*nidhiUpperRef/);
});
