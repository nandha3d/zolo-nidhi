import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localProductScope } from '../lib/nidhi/internalProducts';
import { internalClosureRate, internalSlabs } from '../lib/nidhi/deposits/internalSlabs';
import { NIDHI_APP_TYPE } from '../lib/nidhi/edition';
import { depositProductTermsV2 } from '../lib/nidhi/deposits/terms';

test('local product mode is off by default and isolated from production, credentials and other scopes', () => {
  const scope = { tenantId: 'training', branchId: 'hq', appType: NIDHI_APP_TYPE };
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'development', NIDHI_CUSTOMER_WORKSPACE: 'local_demo', DEPLOYMENT_EDITION: 'NIDHI_CORE',
    NIDHI_ENVIRONMENT: 'sandbox', NIDHI_TENANT_ID: scope.tenantId, NIDHI_ORIGIN: 'http://127.0.0.1:3000',
    DATABASE_URL: 'mysql://127.0.0.1/nidhi_sandbox_test', NIDHI_INTERNAL_PRODUCTS_BRANCH: scope.branchId,
  };
  assert.equal(localProductScope(scope, env), true);
  for (const patch of [
    { NIDHI_INTERNAL_PRODUCTS_BRANCH: undefined }, { NIDHI_CUSTOMER_WORKSPACE: 'hosted_demo' },
    { NODE_ENV: 'production' as const }, { NIDHI_ENVIRONMENT: 'production' }, { NIDHI_TENANT_ID: 'other' },
    { NIDHI_PRODUCTION_FINANCIAL_EXECUTION: 'true' }, { NIDHI_RELEASE_APPROVED: 'true' },
    { NIDHI_LIVE_BANK_ADAPTER_SECRET: 'present' }, { NIDHI_EMERGENCY_FINANCIAL_STOP: 'true' },
  ]) assert.equal(localProductScope(scope, { ...env, ...patch }), false);
  assert.equal(localProductScope({ ...scope, branchId: 'other' }, env), false);
  assert.equal(localProductScope({ ...scope, appType: 'other' }, env), false);
  assert.throws(() => localProductScope(scope, { ...env, DATABASE_URL: 'mysql://remote/nidhi_sandbox_test' }));
});

test('custom company rates change at the agreed month and fail closed on gaps or altered schedules', () => {
  const rows = ['2.55', '5.10', '7.65', '8.25'].map((ratePct, i) => ({
    sourceLabel: String(i), fromMonths: [1, 3, 6, 9][i], toMonths: [3, 6, 9, 12][i], ratePct,
  }));
  const terms = depositProductTermsV2.parse({
    currency: 'INR', minimumMonths: 12, maximumMonths: 12, minimumAmount: '1000', maximumAmount: '100000',
    rateBands: [{ minMonths: 12, maxMonths: 12, minAmount: '1000', maxAmount: '100000', annualRate: '10.25' }],
    calculation: 'DEPOSIT_V2', calculationEngineVersion: 'DEPOSIT_V2', kind: 'FD', rateBasis: 'NOMINAL_ANNUAL_PCT',
    interestMethod: 'SIMPLE', dayCountConvention: 'ACTUAL_365', compoundingFrequency: 'NONE', payoutFrequency: 'MATURITY',
    contributionFrequency: 'LUMP_SUM', firstContribution: 'OPENING', rounding: 'HALF_UP', monthEnd: 'CLAMP',
    partialContributions: false, earlyContributions: false, lateContributions: false,
    calendar: { version: 'test-calendar', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
    closurePolicyRef: 'test-policy', taxPolicyRef: 'test-tax', disclosureVersionRef: 'test-disclosure',
    closureChartDraft: { sourceLabel: 'test', sourceRatePct: '10.25', rateInterpretation: 'NOMINAL_ANNUAL_PCT',
      slabMode: 'FINAL_ANNUAL_RATE', boundaryConvention: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE', rows },
    settlementPolicy: { taxTreatment: 'APPROVED_WITHHOLDING_POLICY', evidenceHash: 'aa'.repeat(32),
      prematureClosure: { policyMode: 'CLIENT_CUSTOM_SLAB', minLockInMonths: 1, noInterestBeforeMonths: 1,
        penaltyRateReductionPct: '1', elapsedRates: rows.map(r => ({ fromMonths: r.fromMonths, toMonths: r.toMonths, annualRate: r.ratePct })) } },
  });
  assert.throws(() => internalClosureRate(terms, 12, 0), /LOCKIN/);
  assert.deepEqual([1, 2, 3, 5, 6, 8, 9, 11].map(m => internalClosureRate(terms, 12, m).toFixed(2)),
    rows.flatMap(row => [row.ratePct, row.ratePct]));
  assert.throws(() => internalSlabs(terms, 13), /RATE_INVALID/);
  assert.throws(() => internalSlabs(terms, 12, '8.00'), /RATE_INVALID/);
  terms.closureChartDraft!.rows[1].ratePct = '6.10';
  assert.throws(() => internalSlabs(terms, 12), /RATE_INVALID/);
});
