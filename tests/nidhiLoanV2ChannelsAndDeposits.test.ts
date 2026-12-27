import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { planNidhiPosting } from '../lib/accounting/nidhiPostingPlan';
import {
  deriveCashAggregationWindowKey,
  evaluateCashPolicy,
  hashPayerIdentity,
  reserveCashPolicyInTx,
  type CashPolicyRule,
} from '../lib/nidhi/cashPolicy';
import {
  assertChannelStateTransition,
  createSyntheticChannelProvider,
  evaluateChannelEligibility,
} from '../lib/nidhi/execution/channelContracts';
import { computeSavingsBalances } from '../lib/nidhi/phase4Calculators';
import { DepositDecimal } from '../lib/nidhi/deposits/terms';

function approvedCashRule(overrides?: Partial<CashPolicyRule>): CashPolicyRule {
  return {
    ruleId: 'cash-rule-v1',
    ruleVersion: '2026.1',
    sourceRef: 'BOARD-POLICY-CASH-2026-R1',
    effectiveFrom: '2026-04-01',
    effectiveTo: '2027-04-01',
    directions: ['RECEIPT'],
    products: ['LOAN_V2'],
    modes: ['BRANCH_CASH', 'AGENT_CASH'],
    windowKind: 'DAY',
    perTransactionLimit: '50000.00',
    windowAggregateLimit: '100000.00',
    comparisonMode: 'STRICTLY_LESS',
    includePendingReservations: true,
    requiresRestrictedServiceForCrossScope: true,
    allowedExemptionCodes: ['BOARD_APPROVED_RELIEF'],
    approvedByCheckerId: 'checker-user-1',
    approvedAt: '2026-04-01T00:00:00.000Z',
    ...overrides,
  };
}

test('Phase 5.2 central cash policy: dynamic windows, pending reservations, cross-scope, zero hardcoded refs', async (t) => {
  await t.test('fails closed when rules are missing, expired, or unapproved', () => {
    const missing = evaluateCashPolicy({
      businessDate: '2026-12-27',
      payerIdentity: 'MEMBER-PAN-SYNTH-001',
      direction: 'RECEIPT',
      product: 'LOAN_V2',
      mode: 'BRANCH_CASH',
      amount: '5000.00',
      rules: [],
    });
    assert.equal(missing.status, 'BLOCKED');
    assert.equal(missing.reason, 'NIDHI_CASH_POLICY_MISSING');
    assert.ok(!missing.payerKey.includes('MEMBER-PAN-SYNTH-001'));
    assert.equal(missing.payerKey, hashPayerIdentity('member-pan-synth-001'));

    const expired = evaluateCashPolicy({
      businessDate: '2027-04-01',
      payerIdentity: 'MEMBER-PAN-SYNTH-001',
      direction: 'RECEIPT',
      product: 'LOAN_V2',
      mode: 'BRANCH_CASH',
      amount: '5000.00',
      rules: [approvedCashRule()],
    });
    assert.equal(expired.status, 'BLOCKED');
    assert.equal(expired.reason, 'NIDHI_CASH_POLICY_EXPIRED');

    const unapproved = evaluateCashPolicy({
      businessDate: '2026-12-27',
      payerIdentity: 'MEMBER-PAN-SYNTH-001',
      direction: 'RECEIPT',
      product: 'LOAN_V2',
      mode: 'BRANCH_CASH',
      amount: '5000.00',
      rules: [approvedCashRule({ approvedByCheckerId: undefined, approvedAt: undefined })],
    });
    assert.equal(unapproved.status, 'BLOCKED');
    assert.equal(unapproved.reason, 'NIDHI_CASH_POLICY_UNAPPROVED');
  });

  await t.test('counts pending reservations and enforces strict vs inclusive bounds', () => {
    const rule = approvedCashRule();
    const blocked = evaluateCashPolicy({
      businessDate: '2026-12-27',
      payerIdentity: 'PAYER-A',
      direction: 'RECEIPT',
      product: 'LOAN_V2',
      mode: 'BRANCH_CASH',
      amount: '20000.00',
      priorSettledInWindow: '50000.00',
      pendingReservedInWindow: '30000.00',
      rules: [rule],
    });
    assert.equal(blocked.status, 'BLOCKED');
    assert.equal(blocked.reason, 'NIDHI_CASH_POLICY_WINDOW_LIMIT_EXCEEDED');
    assert.equal(blocked.projectedTotal, '100000.00');

    const allowed = evaluateCashPolicy({
      businessDate: '2026-12-27',
      payerIdentity: 'PAYER-A',
      direction: 'RECEIPT',
      product: 'LOAN_V2',
      mode: 'BRANCH_CASH',
      amount: '19999.99',
      priorSettledInWindow: '50000.00',
      pendingReservedInWindow: '30000.00',
      rules: [rule],
    });
    assert.equal(allowed.status, 'ALLOW');
    assert.equal(allowed.remainingAfter, '0.01');
    assert.equal(allowed.windowKey, 'DAY:2026-12-27');

    assert.equal(deriveCashAggregationWindowKey('FISCAL_YEAR_APR_MAR', '2026-03-31'), 'FY:2025-26');
    assert.equal(deriveCashAggregationWindowKey('FISCAL_YEAR_APR_MAR', '2026-04-01'), 'FY:2026-27');
    assert.equal(deriveCashAggregationWindowKey('MONTH', '2026-12-27'), 'MONTH:2026-12');
    assert.equal(deriveCashAggregationWindowKey('PER_LOAN', '2026-12-27', { loanRef: 'LN-42' }), 'LOAN:LN-42');
  });

  await t.test('blocks cross-scope aggregation without restricted service approval and validates exemptions', () => {
    const crossScopeBlocked = evaluateCashPolicy({
      businessDate: '2026-12-27',
      payerIdentity: 'PAYER-CROSS',
      direction: 'RECEIPT',
      product: 'LOAN_V2',
      mode: 'BRANCH_CASH',
      amount: '1000.00',
      crossesAuthorizedScope: true,
      restrictedDecisionApproved: false,
      rules: [approvedCashRule()],
    });
    assert.equal(crossScopeBlocked.status, 'BLOCKED');
    assert.equal(crossScopeBlocked.reason, 'NIDHI_CASH_POLICY_CROSS_SCOPE_BLOCKED');

    const crossScopeAllowed = evaluateCashPolicy({
      businessDate: '2026-12-27',
      payerIdentity: 'PAYER-CROSS',
      direction: 'RECEIPT',
      product: 'LOAN_V2',
      mode: 'BRANCH_CASH',
      amount: '1000.00',
      crossesAuthorizedScope: true,
      restrictedDecisionApproved: true,
      restrictedDecisionRef: 'rds-2026-01',
      rules: [approvedCashRule()],
    });
    assert.equal(crossScopeAllowed.status, 'ALLOW');

    const badExemption = evaluateCashPolicy({
      businessDate: '2026-12-27',
      payerIdentity: 'PAYER-EX',
      direction: 'RECEIPT',
      product: 'LOAN_V2',
      mode: 'BRANCH_CASH',
      amount: '60000.00',
      exemptionCode: 'BOARD_APPROVED_RELIEF',
      rules: [approvedCashRule()],
    });
    assert.equal(badExemption.status, 'BLOCKED');
    assert.equal(badExemption.reason, 'NIDHI_CASH_POLICY_EXEMPTION_INVALID');

    const goodExemption = evaluateCashPolicy({
      businessDate: '2026-12-27',
      payerIdentity: 'PAYER-EX',
      direction: 'RECEIPT',
      product: 'LOAN_V2',
      mode: 'BRANCH_CASH',
      amount: '60000.00',
      exemptionCode: 'BOARD_APPROVED_RELIEF',
      exemptionEvidenceRef: 'BOARD-RES-99',
      rules: [approvedCashRule()],
    });
    assert.equal(goodExemption.status, 'ALLOW');
    assert.equal(goodExemption.exemptionApplied, true);
  });

  await t.test('contains zero hardcoded historical statutory tax section literals or fixed ₹20k/₹2L caps', () => {
    const src = readFileSync('lib/nidhi/cashPolicy.ts', 'utf8');
    assert.ok(!/\b269ST\b|\b269SS\b|\b269T\b|\b194A\b/.test(src));
    assert.ok(!/200000|20000\.00/.test(src));
  });

  await t.test('reserveCashPolicyInTx strips intentId and rulesOverride before strict evaluateCashPolicy parse', async () => {
    let createdIntentId: string | null = null;
    const mockTx = {
      appSetting: { findUnique: async () => null },
      nidhiCashPolicyReservation: {
        aggregate: async () => ({ _sum: { amount: null } }),
        create: async ({ data }: { data: { intentId: string | null; amount: string; payerKey: string; direction: string; businessDate: Date; windowKey: string; channel: string; status: string; ruleVersion: string; decisionRef: string } }) => {
          createdIntentId = data.intentId;
          return {
            id: 'res-1',
            payerKey: data.payerKey,
            direction: data.direction,
            businessDate: data.businessDate,
            windowKey: data.windowKey,
            amount: new DepositDecimal(data.amount),
            channel: data.channel,
            intentId: data.intentId,
            status: data.status,
            ruleVersion: data.ruleVersion,
            decisionRef: data.decisionRef,
          };
        },
        updateMany: async () => ({ count: 1 }),
      },
    };
    const res = await reserveCashPolicyInTx(
      mockTx,
      { tenantId: 't1', appType: 'microlending', branchId: 'b1' },
      {
        businessDate: '2026-12-27',
        payerIdentity: 'PAYER-STRIP-TEST',
        direction: 'RECEIPT',
        product: 'LOAN_V2',
        mode: 'BRANCH_CASH',
        amount: '15000.00',
        intentId: 'intent-strip-1',
        rulesOverride: [approvedCashRule()],
      },
    );
    assert.equal(res.decision.status, 'ALLOW');
    assert.equal(createdIntentId, 'intent-strip-1');
  });
});

test('Phase 5.1 & 5.6 synthetic channel contracts: matrix, UNKNOWN lookup, no blind resend, dedup, out-of-order', async (t) => {
  await t.test('enforces Phase 5 channel matrix and foreclosure/cheque preconditions', () => {
    assert.equal(evaluateChannelEligibility({ operation: 'LOAN_FUNDING', channel: 'CASH', channelEnabled: true, policyApproved: true }).allowed, false);
    assert.equal(evaluateChannelEligibility({ operation: 'LOAN_FUNDING', channel: 'UPI', channelEnabled: true, policyApproved: true }).reason, 'NIDHI_CHANNEL_OPERATION_DEFERRED');
    assert.equal(evaluateChannelEligibility({ operation: 'FD_OPENING', channel: 'CASH', channelEnabled: true, policyApproved: true }).reason, 'NIDHI_CHANNEL_OPERATION_BLOCKED');
    assert.equal(evaluateChannelEligibility({ operation: 'SHARES_SUBSCRIPTION', channel: 'CASH', channelEnabled: true, policyApproved: true }).reason, 'NIDHI_CHANNEL_OPERATION_BLOCKED');
    assert.equal(evaluateChannelEligibility({ operation: 'FD_PAYOUT', channel: 'CASH', channelEnabled: true, policyApproved: true }).reason, 'NIDHI_CHANNEL_OPERATION_BLOCKED');
    assert.equal(evaluateChannelEligibility({ operation: 'LOAN_REPAYMENT', channel: 'CHEQUE', channelEnabled: true, policyApproved: true, chequeCleared: false }).reason, 'NIDHI_CHEQUE_NOT_CLEARED');
    assert.equal(evaluateChannelEligibility({ operation: 'LOAN_FORECLOSURE', channel: 'CHEQUE', channelEnabled: true, policyApproved: true, chequeCleared: true, hasFreshPayoffQuote: false }).reason, 'NIDHI_FORECLOSURE_FRESH_PAYOFF_REQUIRED');
    assert.equal(evaluateChannelEligibility({ operation: 'LOAN_FORECLOSURE', channel: 'CASH', channelEnabled: true, policyApproved: true, explicitForeclosureCashPermission: false }).reason, 'NIDHI_FORECLOSURE_CASH_PERMISSION_REQUIRED');
    assert.equal(evaluateChannelEligibility({ operation: 'LOAN_FORECLOSURE', channel: 'CASH', channelEnabled: true, policyApproved: true, explicitForeclosureCashPermission: true }).allowed, true);
    assert.throws(() => assertChannelStateTransition('CONFIRMED', 'PENDING'), /NIDHI_CHANNEL_INVALID_TRANSITION/);
  });

  await t.test('timeout transitions to UNKNOWN, blocks blind resend, resolves via lookupStatus', () => {
    const provider = createSyntheticChannelProvider({
      simulatedOutcome: () => 'UNKNOWN',
      statusLookupOutcome: () => ({ state: 'CONFIRMED', providerRef: 'UTR-SYNTH-9001' }),
    });
    const base = {
      tenantId: 't1',
      appType: 'microlending',
      branchId: 'b1',
      idempotencyKey: 'payout-key-1',
      operation: 'FD_PAYOUT' as const,
      channel: 'BANK_TRANSFER' as const,
      direction: 'DEBIT' as const,
      accountRef: 'fd-1',
      amount: '108000.00',
      valueDate: '2026-12-27',
      policyDecisionRef: 'dec-1',
      sanctionApproved: true,
    };

    const first = provider.dispatch(base);
    assert.equal(first.state, 'UNKNOWN');
    assert.equal(first.requiresStatusLookup, true);
    assert.equal(first.liveEnabled, false);

    assert.throws(() => provider.dispatch(base), /NIDHI_CHANNEL_UNKNOWN_REQUIRES_LOOKUP/);
    assert.throws(() => provider.dispatch({ ...base, amount: '100.00' }), /NIDHI_IDEMPOTENCY_CONFLICT/);

    const resolved = provider.lookupStatus({ tenantId: 't1', appType: 'microlending', branchId: 'b1', idempotencyKey: 'payout-key-1' });
    assert.equal(resolved.state, 'CONFIRMED');
    assert.equal(resolved.providerRef, 'UTR-SYNTH-9001');
    assert.equal(resolved.requiresStatusLookup, false);
  });

  await t.test('deduplicates callbacks across sources, ignores out-of-order regressions, rejects bad signatures and mismatches', () => {
    const provider = createSyntheticChannelProvider();
    provider.dispatch({
      tenantId: 't1',
      appType: 'microlending',
      branchId: 'b1',
      idempotencyKey: 'rep-key-1',
      operation: 'LOAN_REPAYMENT',
      channel: 'UPI',
      direction: 'CREDIT',
      accountRef: 'ln-1',
      amount: '11000.00',
      valueDate: '2026-12-27',
      policyDecisionRef: 'dec-rep-1',
      sanctionApproved: true,
    });

    assert.throws(
      () => provider.ingestCallback({
        tenantId: 't1', appType: 'microlending', branchId: 'b1', idempotencyKey: 'rep-key-1',
        source: 'GATEWAY_WEBHOOK', channel: 'UPI', providerRef: 'UPI-REF-1', direction: 'CREDIT',
        accountRef: 'ln-1', amount: '11000.00', valueDate: '2026-12-27', reportedState: 'CONFIRMED', signatureVerified: false,
      }),
      /NIDHI_CHANNEL_INVALID_SIGNATURE/,
    );

    const cb1 = provider.ingestCallback({
      tenantId: 't1', appType: 'microlending', branchId: 'b1', idempotencyKey: 'rep-key-1',
      source: 'GATEWAY_WEBHOOK', channel: 'UPI', providerRef: 'UPI-REF-1', direction: 'CREDIT',
      accountRef: 'ln-1', amount: '11000.00', valueDate: '2026-12-27', reportedState: 'CONFIRMED', signatureVerified: true,
    });
    assert.equal(cb1.record.state, 'CONFIRMED');
    assert.equal(cb1.deduplicated, false);

    // Same providerRef arriving from manual statement deduplicates cleanly
    const cb2 = provider.ingestCallback({
      tenantId: 't1', appType: 'microlending', branchId: 'b1', idempotencyKey: 'rep-key-1',
      source: 'MANUAL_STATEMENT', channel: 'UPI', providerRef: 'UPI-REF-1', direction: 'CREDIT',
      accountRef: 'ln-1', amount: '11000.00', valueDate: '2026-12-27', reportedState: 'CONFIRMED', signatureVerified: true,
    });
    assert.equal(cb2.deduplicated, true);
    assert.deepEqual(cb2.record.sourcesSeen, ['GATEWAY_WEBHOOK', 'MANUAL_STATEMENT']);

    // Out-of-order PENDING callback does not regress CONFIRMED
    const stale = provider.ingestCallback({
      tenantId: 't1', appType: 'microlending', branchId: 'b1', idempotencyKey: 'rep-key-1',
      source: 'PORTAL_SUBMISSION', channel: 'UPI', providerRef: 'UPI-REF-1', direction: 'CREDIT',
      accountRef: 'ln-1', amount: '11000.00', valueDate: '2026-12-27', reportedState: 'PENDING', signatureVerified: true,
    });
    assert.equal(stale.ignoredOutOfOrder, true);
    assert.equal(stale.record.state, 'CONFIRMED');

    // Wrong amount rejected
    assert.throws(
      () => provider.ingestCallback({
        tenantId: 't1', appType: 'microlending', branchId: 'b1', idempotencyKey: 'rep-key-1',
        source: 'GATEWAY_WEBHOOK', channel: 'UPI', providerRef: 'UPI-REF-1', direction: 'CREDIT',
        accountRef: 'ln-1', amount: '10999.00', valueDate: '2026-12-27', reportedState: 'CONFIRMED', signatureVerified: true,
      }),
      /NIDHI_CHANNEL_EVIDENCE_MISMATCH/,
    );

    // Reconcile settlement file including unmatched & partial exceptions
    const recon = provider.reconcileSettlementFile(
      { tenantId: 't1', appType: 'microlending', branchId: 'b1' },
      [
        { providerRef: 'UPI-REF-1', channel: 'UPI', direction: 'CREDIT', accountRef: 'ln-1', amount: '11000.00', currency: 'INR', valueDate: '2026-12-27', status: 'CONFIRMED' },
        { providerRef: 'UPI-UNKNOWN', channel: 'UPI', direction: 'CREDIT', accountRef: 'ln-2', amount: '500.00', currency: 'INR', valueDate: '2026-12-27', status: 'CONFIRMED' },
        { providerRef: 'UPI-PART', channel: 'UPI', direction: 'CREDIT', accountRef: 'ln-3', amount: '250.00', currency: 'INR', valueDate: '2026-12-27', status: 'PARTIAL' },
      ],
    );
    assert.equal(recon.reconciled.length, 1);
    assert.equal(recon.exceptions.length, 2);
    assert.equal(recon.exceptions[0].reason, 'UNMATCHED');
    assert.equal(recon.exceptions[1].reason, 'PARTIAL_AMOUNT');
  });
});

test('Phase 6 FD invariants: ₹100k FD / ₹8k unpaid interest no-tax maturity -> ₹108k payable -> 1 bank debit', () => {
  const open = planNidhiPosting('fd_receipt', { principal: '100000.00' });
  const accrue = planNidhiPosting('interest_accrued', { interest: '8000.00' });
  const mature = planNidhiPosting('fd_matured', { principal: '100000.00', interest: '8000.00' });
  const pay = planNidhiPosting('maturity_paid', { amount: '108000.00' });

  const sumByKey = (
    plans: Array<{ allocation: ReadonlyArray<{ debitKey: string; creditKey: string; amount: string }> }>,
    key: string,
  ) =>
    plans.flatMap((p) => p.allocation).reduce(
      (net, line) => {
        let next = net;
        if (line.creditKey === key) next = next.plus(line.amount);
        if (line.debitKey === key) next = next.minus(line.amount);
        return next;
      },
      new DepositDecimal(0),
    );
  const all = [open, accrue, mature, pay];
  assert.equal(sumByKey(all, 'fd_liability').toFixed(2), '0.00');
  assert.equal(sumByKey(all, 'interest_payable').toFixed(2), '0.00');
  assert.equal(sumByKey(all, 'matured_payable').toFixed(2), '0.00');
  assert.equal(sumByKey(all, 'deposit_interest_expense').toFixed(2), '-8000.00');
  assert.equal(pay.allocation.filter((l) => l.creditKey === 'bank_account').length, 1);
  assert.equal(pay.allocation.find((l) => l.creditKey === 'bank_account')?.amount, '108000.00');

  // Savings uncleared deposit never inflates available/withdrawable balance
  const sav = computeSavingsBalances({
    postedBalance: '5000.00',
    unclearedPendingNotPosted: '3000.00',
    holdAmount: '500.00',
    minMaintainedBalance: '200.00',
  });
  assert.equal(sav.availableBalance, '4500.00');
  assert.equal(sav.maxWithdrawable, '4300.00');
});

test('Regression guards in deposits, banking, teller, reports, and portal source files', () => {
  const fdLifecycle = readFileSync('lib/nidhi/deposits/fdLifecycle.ts', 'utf8');
  assert.ok(fdLifecycle.includes('NIDHI_LIEN_RELEASE_SUBSTITUTION_REQUIRED'));
  assert.ok(fdLifecycle.includes('NIDHI_V2_COLLATERAL_SUBSTITUTION_REQUIRES_AMENDMENT'));

  const savings = readFileSync('lib/nidhi/deposits/savingsAccount.ts', 'utf8');
  assert.ok(savings.includes('NIDHI_SAVINGS_CHEQUE_REQUIRES_CLEARING'));
  assert.ok(savings.includes('NIDHI_SAVINGS_CASH_LIMIT_POLICY_REQUIRED'));
  assert.ok(savings.includes('NIDHI_SAVINGS_CLOSURE_REVERSAL_REVIEW_REQUIRED'));
  assert.ok(!savings.includes("?? '20000.00'"));

  const bankGov = readFileSync('lib/nidhi/banking/bankGovernance.ts', 'utf8');
  assert.ok(bankGov.includes('NIDHI_BANK_MATCH_JOURNAL_LINE_REQUIRED'));
  assert.ok(bankGov.includes('matchedJournalLineId: journalLine.id'));

  const teller = readFileSync('lib/nidhi/teller.ts', 'utf8');
  assert.ok(teller.includes("targetType: 'LOAN'"));
  assert.ok(teller.includes('NIDHI_CHEQUE_CLEARING_BANK_RULE_REQUIRED'));

  const reports = readFileSync('lib/nidhi/reports.ts', 'utf8');
  assert.ok(reports.includes('v2TranchesByLoan.get(l.id)'));

  const customerReports = readFileSync('lib/nidhi/customerReports.ts', 'utf8');
  assert.ok(customerReports.includes('nidhiDepositAccrualRevision'));
  assert.ok(customerReports.includes('additionalTranches'));
  assert.ok(customerReports.includes('cin: null'));
  assert.ok(!customerReports.includes('tenant?.slug ?? actor.tenantId'));

  const portal = readFileSync('lib/nidhi/memberPortal.ts', 'utf8');
  assert.ok(portal.includes('listSavingsAccounts(tenantId, member.branchId)'));

  const portalPay = readFileSync('lib/nidhi/memberPortalPayments.ts', 'utf8');
  assert.ok(portalPay.includes('NIDHI_MEMBER_V2_PAYMENT_CHANNEL_DISABLED'));
  assert.ok(portalPay.includes('readV2LoanEconomics'));

  const portalStmt = readFileSync('lib/nidhi/memberPortalStatements.ts', 'utf8');
  assert.ok(portalStmt.includes("item.status === 'REVERSED' ? 'REVERSED'"));
  assert.ok(portalStmt.includes('isV2LoanReceiptKind'));
});
