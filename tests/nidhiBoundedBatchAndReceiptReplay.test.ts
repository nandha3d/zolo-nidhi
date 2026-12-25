import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculateNidhiLoanV2Schedule } from '../lib/nidhi/lendingCalculationV2';
import { simulateNidhiLoanServicing, simulateNidhiLoanServicingFromEvents } from '../lib/nidhi/lendingServicingPreview';

test('WP5: long-lived loan receipt replay handles 2047, 2048, 2049, and 10,000 effective receipts exactly', () => {
  const quote = calculateNidhiLoanV2Schedule(
    {
      calculationEngineVersion: 'LOAN_V2',
      interestMethod: 'REDUCING_BALANCE',
      interestAccrualBasis: 'EQUAL_MONTH',
      repaymentMethod: 'EQUAL_PRINCIPAL',
      repaymentFrequency: 'MONTHLY',
      rounding: 'HALF_UP',
      monthEnd: 'CLAMP',
      servicing: {
        accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
        afterMaturity: 'STOP_AT_MATURITY',
        charges: 'NO_CHARGES',
      },
    },
    { principal: '200000.00', annualRatePct: '12.000000', startDate: '2026-01-01', tenureMonths: 12 },
  );

  for (const count of [2047, 2048, 2049, 10000]) {
    const receipts = Array.from({ length: count }, (_, idx) => ({
      reference: `rcpt-${String(idx + 1).padStart(5, '0')}`,
      valueDate: '2026-01-15',
      amount: '1.00',
    }));
    const start = performance.now();
    const pos = simulateNidhiLoanServicingFromEvents(
      quote,
      ['CHARGES', 'INTEREST', 'PRINCIPAL'],
      { accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', through: '2026-01-15', receipts },
    );
    const elapsedMs = performance.now() - start;
    assert.equal(pos.receipts.length, count);
    // Total paid = count * 1.00; earned interest + remaining principal conservation holds exactly.
    const totalPrincipalPaid = pos.receipts.reduce((sum, r) => sum + Math.round(Number(r.principalApplied) * 100), 0);
    const totalInterestPaid = pos.receipts.reduce((sum, r) => sum + Math.round(Number(r.interestApplied) * 100), 0);
    assert.equal(totalPrincipalPaid + totalInterestPaid, count * 100);
    assert.equal(pos.unappliedReceipts, '0.00');
    assert.ok(elapsedMs < 15_000, `Replay of ${count} receipts took too long: ${elapsedMs.toFixed(1)}ms`);

    if (count === 2047) {
      const preview = simulateNidhiLoanServicing(
        quote,
        ['CHARGES', 'INTEREST', 'PRINCIPAL'],
        { accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', through: '2026-01-15', receipts },
      );
      assert.equal(pos.outstandingPrincipal, preview.outstandingPrincipal);
      assert.equal(pos.earnedOrdinaryInterest, preview.earnedOrdinaryInterest);
      assert.equal(pos.unpaidOrdinaryInterest, preview.unpaidOrdinaryInterest);
    }
  }

  // HTTP preview endpoint remains DoS-bounded at 2049 items.
  const tooMany = Array.from({ length: 2050 }, (_, idx) => ({
    reference: `rcpt-${idx}`,
    valueDate: '2026-01-15',
    amount: '1.00',
  }));
  assert.throws(
    () => simulateNidhiLoanServicing(
      quote,
      ['CHARGES', 'INTEREST', 'PRINCIPAL'],
      { accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', through: '2026-01-15', receipts: tooMany },
    ),
  );
});
