import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLoanAsOfAgingView } from '../lib/nidhi/loanV2Servicing';

test('WP3: non-restructured LOAN_V2 uses derived daysPastDue rather than stale loan.npaDaysOverdue', () => {
  const view = buildLoanAsOfAgingView({
    asOf: '2026-08-15',
    isV2: true,
    fundedAsOf: true,
    currentSnapshotDaysOverdue: 99,
    currentSnapshotOutstanding: '10000.00',
    economy: {
      daysPastDue: 14,
      revision: null,
      allEarnedInterest: '250.00',
      position: { outstandingPrincipal: '8000.00', unpaidOrdinaryInterest: '50.00' },
    },
  });
  assert.equal(view.daysPastDue, 14);
  assert.equal(view.outstandingPrincipal, '8000.00');
  assert.equal(view.earnedInterest, '250.00');
  assert.equal(view.unpaidInterest, '50.00');
  assert.equal(view.classificationSource, 'DERIVED_V2_ECONOMICS');
  assert.equal(view.historicalClassificationAvailable, true);
  assert.equal(view.curePolicyHold, false);
});

test('WP3: pre-funding or pre-start LOAN_V2 returns 0 DPD instead of stale current snapshot', () => {
  const view = buildLoanAsOfAgingView({
    asOf: '2026-01-01',
    isV2: true,
    fundedAsOf: false,
    currentSnapshotDaysOverdue: 45,
    currentSnapshotOutstanding: '5000.00',
    economy: null,
  });
  assert.equal(view.daysPastDue, 0);
  assert.equal(view.outstandingPrincipal, '0.00');
  assert.equal(view.fundedAsOf, false);
  assert.equal(view.classificationSource, 'PRE_FUNDING_OR_BEFORE_START');
  assert.equal(view.curePolicyHold, false);
});

test('WP3: restructured LOAN_V2 preserves inherited DPD and flags curePolicyHold (BLOCKED_POLICY)', () => {
  const view = buildLoanAsOfAgingView({
    asOf: '2026-10-01',
    isV2: true,
    fundedAsOf: true,
    currentSnapshotDaysOverdue: 0,
    currentSnapshotOutstanding: '5000.00',
    economy: {
      daysPastDue: 62,
      revision: { id: 'rev-1' },
      allEarnedInterest: '410.00',
      position: { outstandingPrincipal: '5000.00', unpaidOrdinaryInterest: '120.00' },
    },
  });
  assert.equal(view.daysPastDue, 62);
  assert.equal(view.classificationSource, 'DERIVED_WITH_INHERITED_RESTRUCTURE_HOLD');
  assert.equal(view.curePolicyHold, true);
});

test('WP3: legacy non-V2 loans remain explicitly labeled as current snapshot fallback', () => {
  const view = buildLoanAsOfAgingView({
    asOf: '2026-04-01',
    isV2: false,
    fundedAsOf: true,
    currentSnapshotDaysOverdue: 12,
    currentSnapshotOutstanding: '3000.00',
    economy: null,
  });
  assert.equal(view.daysPastDue, 12);
  assert.equal(view.classificationSource, 'CURRENT_SNAPSHOT_FALLBACK');
  assert.equal(view.historicalClassificationAvailable, false);
  assert.equal(view.earnedInterest, null);
  assert.equal(view.unpaidInterest, null);
});
