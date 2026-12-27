import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import {
  isV2DepositSettlementKind,
  isV2LoanAccrualOperationKind,
  isV2LoanAccrualReceiptKind,
  isV2LoanBankReceiptKind,
  isV2LoanCashReceiptKind,
  isV2LoanDirectChannelReceiptKind,
  isV2LoanReceiptKind,
  nidhiPostingMatrixHash,
  planNidhiPosting,
  postingMatrixHashForKind,
  receiptDebitKeyForKind,
  usesV2LoanInterestIncomeAccount,
  type NidhiPostingKind,
  type NidhiPostingMatrix,
} from '../lib/accounting/nidhiPostingPlan';
import { POSTING_DEFAULTS, type NidhiPostingKey } from '../lib/accounting/postingKeys';

const BASE_ACCOUNTS: Readonly<Partial<Record<NidhiPostingKey, string>>> = {
  bank_account: '1200',
  branch_cash: '1101',
  agent_cash: '1102',
  loan_receivable: '1310',
  loan_interest_receivable: '1315',
  penalty_receivable: '1320',
  interest_income: '4100',
  penalty_income: '4200',
  processing_fee_income: '4300',
  fd_liability: '2101',
  rd_liability: '2102',
  savings_liability: '2103',
  interest_payable: '2201',
  matured_payable: '2202',
  unclaimed_payable: '2203',
  tds_payable: '2210',
  share_subscription_pending: '2301',
  share_capital: '3101',
  deposit_interest_expense: '5101',
  interbranch_clearing: '1901',
  dividend_payable: '2205',
  retained_earnings: '3200',
  loan_provision_expense: '5201',
  loan_loss_provision: '1390',
};

const MATRIX: NidhiPostingMatrix = {
  version: 'nidhi-posting-test-v1',
  accounts: BASE_ACCOUNTS,
  v2LoanInterestIncomeAccount: '4199',
};

// Frozen pre-change snapshots copied directly from git HEAD to prove byte-identical hash parity.
const FROZEN_RULES = {
  fd_receipt: { command: 'openDeposit', components: { principal: ['bank_account', 'fd_liability'] }, cash: ['bank_account', 'receipt', 'bank'] },
  rd_receipt: { command: 'collectFieldDeposit', components: { principal: ['agent_cash', 'rd_liability'] }, cash: ['agent_cash', 'receipt', 'cash'] },
  rd_branch_receipt: { command: 'acceptDeposit', components: { principal: ['branch_cash', 'rd_liability'] }, cash: ['branch_cash', 'receipt', 'cash'] },
  savings_receipt: { command: 'acceptDeposit', components: { principal: ['bank_account', 'savings_liability'] }, cash: ['bank_account', 'receipt', 'bank'] },
  savings_cash_receipt: { command: 'acceptDeposit', components: { principal: ['branch_cash', 'savings_liability'] }, cash: ['branch_cash', 'receipt', 'cash'] },
  savings_withdrawal: { command: 'closeDeposit', components: { principal: ['savings_liability', 'bank_account'] }, cash: ['bank_account', 'payment', 'bank'] },
  savings_cash_withdrawal: { command: 'closeDeposit', components: { principal: ['savings_liability', 'branch_cash'] }, cash: ['branch_cash', 'payment', 'cash'] },
  savings_interest_credit: { command: 'payInterest', components: { net: ['deposit_interest_expense', 'savings_liability'], withholding: ['deposit_interest_expense', 'tds_payable'] } },
  savings_closure_paid: { command: 'closeDeposit', components: { amount: ['savings_liability', 'bank_account'] }, cash: ['bank_account', 'payment', 'bank'] },
  share_subscription: { command: 'allotShares', components: { subscription: ['bank_account', 'share_subscription_pending'] }, cash: ['bank_account', 'receipt', 'bank'] },
  share_allotment: { command: 'allotShares', components: { allotment: ['share_subscription_pending', 'share_capital'] } },
  loan_funded: { command: 'fundSecuredLoan', components: { principal: ['loan_receivable', 'bank_account'] }, cash: ['bank_account', 'payment', 'bank'] },
  loan_repaid: { command: 'repayLoan', components: { principal: ['branch_cash', 'loan_receivable'], interest: ['branch_cash', 'loan_interest_receivable'] }, cash: ['branch_cash', 'receipt', 'cash'] },
  mixed_collection: { command: 'collectMixedReceipt', components: { deposit: ['agent_cash', 'rd_liability'], principal: ['agent_cash', 'loan_receivable'], interest: ['agent_cash', 'loan_interest_receivable'] }, cash: ['agent_cash', 'receipt', 'cash'] },
  interest_accrued: { command: 'payInterest', components: { interest: ['deposit_interest_expense', 'interest_payable'] } },
  interest_accrual_reduction: { command: 'correctFinancialEvent', components: { interest: ['interest_payable', 'deposit_interest_expense'] } },
  interest_capitalized: { command: 'renewDeposit', components: { interest: ['interest_payable', 'fd_liability'] } },
  interest_paid: { command: 'payInterest', components: { net: ['interest_payable', 'bank_account'], withholding: ['interest_payable', 'tds_payable'] }, cash: ['bank_account', 'payment', 'bank'] },
  tds_remitted: { command: 'payInterest', components: { amount: ['tds_payable', 'bank_account'] }, cash: ['bank_account', 'payment', 'bank'] },
  fd_matured: { command: 'closeDeposit', components: { principal: ['fd_liability', 'matured_payable'], interest: ['interest_payable', 'matured_payable'] } },
  rd_matured: { command: 'closeDeposit', components: { principal: ['rd_liability', 'matured_payable'], interest: ['interest_payable', 'matured_payable'] } },
  maturity_paid: { command: 'closeDeposit', components: { amount: ['matured_payable', 'bank_account'] }, cash: ['bank_account', 'payment', 'bank'] },
  maturity_unclaimed: { command: 'closeDeposit', components: { amount: ['matured_payable', 'unclaimed_payable'] } },
  unclaimed_maturity_paid: { command: 'closeDeposit', components: { amount: ['unclaimed_payable', 'bank_account'] }, cash: ['bank_account', 'payment', 'bank'] },
  deposit_renewal_transfer: { command: 'renewDeposit', components: { principal: ['matured_payable', 'fd_liability'] } },
  cash_handover: { command: 'transferBranchCash', components: { amount: ['branch_cash', 'agent_cash'] } },
  branch_transfer_out: { command: 'transferBranchCash', components: { amount: ['interbranch_clearing', 'branch_cash'] } },
  branch_transfer_in: { command: 'transferBranchCash', components: { amount: ['branch_cash', 'interbranch_clearing'] } },
  dividend_declared: { command: 'payDividend', components: { gross: ['retained_earnings', 'dividend_payable'] } },
  dividend_paid: { command: 'payDividend', components: { net: ['dividend_payable', 'bank_account'], withholding: ['dividend_payable', 'tds_payable'] }, cash: ['bank_account', 'payment', 'bank'] },
} as const;

const FROZEN_LOAN_V2_RECEIPT = {
  command: 'repayLoan',
  components: { principal: ['bank_account', 'loan_receivable'], interest: ['bank_account', 'interest_income'] },
  cash: ['bank_account', 'receipt', 'bank'],
} as const;

const FROZEN_V2_SETTLEMENT_RULES = {
  fd_v2_preclosed: {
    command: 'closeDeposit',
    components: {
      principal: ['fd_liability', 'matured_payable'],
      recovery: ['fd_liability', 'deposit_interest_expense'],
      interest: ['interest_payable', 'matured_payable'],
      withholding: ['interest_payable', 'tds_payable'],
      accrualIncrease: ['deposit_interest_expense', 'interest_payable'],
      accrualReduction: ['interest_payable', 'deposit_interest_expense'],
    },
  },
  rd_v2_preclosed: {
    command: 'closeDeposit',
    components: {
      principal: ['rd_liability', 'matured_payable'],
      recovery: ['rd_liability', 'deposit_interest_expense'],
      interest: ['interest_payable', 'matured_payable'],
      withholding: ['interest_payable', 'tds_payable'],
      accrualIncrease: ['deposit_interest_expense', 'interest_payable'],
      accrualReduction: ['interest_payable', 'deposit_interest_expense'],
    },
  },
  fd_v2_taxed_maturity: {
    command: 'closeDeposit',
    components: {
      principal: ['fd_liability', 'matured_payable'],
      interest: ['interest_payable', 'matured_payable'],
      withholding: ['interest_payable', 'tds_payable'],
    },
  },
  rd_v2_taxed_maturity: {
    command: 'closeDeposit',
    components: {
      principal: ['rd_liability', 'matured_payable'],
      interest: ['interest_payable', 'matured_payable'],
      withholding: ['interest_payable', 'tds_payable'],
    },
  },
} as const;

function withApprovedMatrix<T>(fn: (expectedLegacyHash: string) => T): T {
  const prev = process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256;
  const expectedLegacyHash = createHash('sha256').update(JSON.stringify({
    version: MATRIX.version,
    accounts: Object.entries(MATRIX.accounts).sort(([a], [b]) => a.localeCompare(b)),
    rules: FROZEN_RULES,
  })).digest('hex');
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = expectedLegacyHash;
  try {
    return fn(expectedLegacyHash);
  } finally {
    if (prev === undefined) delete process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256;
    else process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = prev;
  }
}

test('historical base, V2 deposit settlement, and V2 bank receipt matrix hashes remain byte-identical', () => {
  withApprovedMatrix((expectedLegacyHash) => {
    assert.equal(nidhiPostingMatrixHash(MATRIX), expectedLegacyHash);
    for (const kind of Object.keys(FROZEN_RULES) as Array<keyof typeof FROZEN_RULES>) {
      assert.equal(postingMatrixHashForKind(MATRIX, kind), expectedLegacyHash, `Hash drift for ${kind}`);
      assert.equal(isV2LoanReceiptKind(kind), false);
      assert.equal(isV2DepositSettlementKind(kind), false);
    }
    for (const kind of Object.keys(FROZEN_V2_SETTLEMENT_RULES) as Array<keyof typeof FROZEN_V2_SETTLEMENT_RULES>) {
      const expected = createHash('sha256').update(JSON.stringify({
        legacyHash: expectedLegacyHash, kind, rule: FROZEN_V2_SETTLEMENT_RULES[kind],
      })).digest('hex');
      assert.equal(postingMatrixHashForKind(MATRIX, kind), expected, `Hash drift for ${kind}`);
    }
    const expectedV2Bank = createHash('sha256').update(JSON.stringify({
      legacyHash: expectedLegacyHash, kind: 'loan_v2_bank_receipt', rule: FROZEN_LOAN_V2_RECEIPT, incomeAccount: '4199',
    })).digest('hex');
    assert.equal(postingMatrixHashForKind(MATRIX, 'loan_v2_bank_receipt'), expectedV2Bank);
    assert.equal(isV2LoanReceiptKind('loan_v2_bank_receipt'), true);
    assert.equal(isV2LoanBankReceiptKind('loan_v2_bank_receipt'), true);
    assert.equal(isV2LoanCashReceiptKind('loan_v2_bank_receipt'), false);
    assert.equal(usesV2LoanInterestIncomeAccount('loan_v2_bank_receipt'), true);
  });
});

test('POSTING_DEFAULTS stays untouched and Nidhi extension keys exist', () => {
  assert.equal('penalty_receivable' in POSTING_DEFAULTS, false);
  assert.equal('loan_provision_expense' in POSTING_DEFAULTS, false);
  assert.equal('loan_loss_provision' in POSTING_DEFAULTS, false);
});

test('accrual-basis ₹11,000 receipt clears ₹10,000 principal + ₹1,000 accrued interest with zero incremental income', () => {
  withApprovedMatrix((expectedLegacyHash) => {
    const accrual = planNidhiPosting('loan_v2_interest_accrued', { interest: '1000.00' });
    assert.deepEqual(accrual.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
      ['loan_interest_receivable', '1000.00', '0.00'],
      ['interest_income', '0.00', '1000.00'],
    ]);
    assert.equal(accrual.cash, null);
    assert.equal(accrual.requiresBankEvidence, false);
    assert.equal(isV2LoanAccrualOperationKind('loan_v2_interest_accrued'), true);
    assert.equal(usesV2LoanInterestIncomeAccount('loan_v2_interest_accrued'), true);
    assert.notEqual(postingMatrixHashForKind(MATRIX, 'loan_v2_interest_accrued'), expectedLegacyHash);

    const receipt = planNidhiPosting('loan_v2_accrual_bank_receipt', {
      principal: '10000.00',
      interest: '1000.00',
      penalty: '0.00',
      fee: '0.00',
    });
    assert.equal(receipt.totalDebit.toFixed(2), '11000.00');
    assert.equal(receipt.totalCredit.toFixed(2), '11000.00');
    assert.equal(receipt.requiresBankEvidence, true);
    assert.deepEqual(receipt.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
      ['bank_account', '11000.00', '0.00'],
      ['loan_receivable', '0.00', '10000.00'],
      ['loan_interest_receivable', '0.00', '1000.00'],
    ]);
    // Zero incremental receipt income and zero-leg omission verified.
    assert.equal(receipt.lines.some((l) => l.accountId === 'interest_income'), false);
    assert.equal(receipt.lines.some((l) => l.accountId === 'penalty_receivable'), false);
    assert.equal(receipt.lines.some((l) => l.accountId === 'penalty_income'), false);
    assert.equal(receipt.cash?.amount.toFixed(2), '11000.00');
    assert.equal(receipt.cash?.category, 'bank');
    // Accrual receipt does NOT require v2LoanInterestIncomeAccount because it never credits interest_income.
    const matrixWithoutIncome: NidhiPostingMatrix = { version: MATRIX.version, accounts: MATRIX.accounts };
    assert.ok(postingMatrixHashForKind(matrixWithoutIncome, 'loan_v2_accrual_bank_receipt'));
  });
});

test('all multi-channel V2 receipt kinds collapse to one gross settlement debit line and omit zero legs', () => {
  const cases: ReadonlyArray<[NidhiPostingKind, 'bank_account' | 'branch_cash' | 'agent_cash', boolean, 'bank' | 'cash']> = [
    ['loan_v2_direct_bank_receipt', 'bank_account', true, 'bank'],
    ['loan_v2_upi_receipt', 'bank_account', true, 'bank'],
    ['loan_v2_cheque_receipt', 'bank_account', true, 'bank'],
    ['loan_v2_branch_cash_receipt', 'branch_cash', false, 'cash'],
    ['loan_v2_agent_cash_receipt', 'agent_cash', false, 'cash'],
    ['loan_v2_accrual_bank_receipt', 'bank_account', true, 'bank'],
    ['loan_v2_accrual_upi_receipt', 'bank_account', true, 'bank'],
    ['loan_v2_accrual_cheque_receipt', 'bank_account', true, 'bank'],
    ['loan_v2_accrual_branch_cash_receipt', 'branch_cash', false, 'cash'],
    ['loan_v2_accrual_agent_cash_receipt', 'agent_cash', false, 'cash'],
  ];
  for (const [kind, debitKey, needsBank, cashCategory] of cases) {
    assert.equal(isV2LoanReceiptKind(kind), true);
    assert.equal(receiptDebitKeyForKind(kind), debitKey);
    assert.equal(isV2LoanBankReceiptKind(kind), needsBank);
    assert.equal(isV2LoanCashReceiptKind(kind), !needsBank);

    const plan = planNidhiPosting(kind, {
      principal: '1000.00',
      interest: '200.50',
      penalty: '50.25',
      fee: '0.00',
    });
    assert.equal(plan.totalDebit.toFixed(2), '1250.75');
    assert.equal(plan.totalCredit.toFixed(2), '1250.75');
    assert.equal(plan.lines.length, 4);
    assert.equal(plan.lines[0].accountId, debitKey);
    assert.equal(plan.lines[0].debit.toFixed(2), '1250.75');
    assert.equal(plan.lines[0].credit.toFixed(2), '0.00');
    assert.equal(plan.requiresBankEvidence, needsBank);
    assert.equal(plan.cash?.category, cashCategory);
    assert.equal(plan.cash?.amount.toFixed(2), '1250.75');

    if (isV2LoanAccrualReceiptKind(kind)) {
      assert.equal(isV2LoanDirectChannelReceiptKind(kind), false);
      assert.deepEqual(plan.lines.slice(1).map((l) => l.accountId), [
        'loan_receivable', 'loan_interest_receivable', 'penalty_receivable',
      ]);
      assert.equal(plan.lines.some((l) => l.accountId === 'interest_income' || l.accountId === 'penalty_income'), false);
    } else {
      assert.equal(isV2LoanDirectChannelReceiptKind(kind), true);
      assert.deepEqual(plan.lines.slice(1).map((l) => l.accountId), [
        'loan_receivable', 'interest_income', 'penalty_income',
      ]);
      assert.equal(plan.lines.some((l) => l.accountId === 'loan_interest_receivable' || l.accountId === 'penalty_receivable'), false);
    }
  }
});

test('penalty/fee assessment, waiver, reversal, agent handover, and provision rules balance and enforce basis exclusivity', () => {
  const assessedPenalty = planNidhiPosting('loan_v2_penalty_assessed', { penalty: '250.00' });
  assert.deepEqual(assessedPenalty.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
    ['penalty_receivable', '250.00', '0.00'],
    ['penalty_income', '0.00', '250.00'],
  ]);
  const waivedPenalty = planNidhiPosting('loan_v2_penalty_waived', { penalty: '100.00' });
  assert.deepEqual(waivedPenalty.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
    ['penalty_income', '100.00', '0.00'],
    ['penalty_receivable', '0.00', '100.00'],
  ]);
  const settledPenalty = planNidhiPosting('loan_v2_accrual_upi_receipt', { penalty: '150.00' });
  assert.deepEqual(settledPenalty.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
    ['bank_account', '150.00', '0.00'],
    ['penalty_receivable', '0.00', '150.00'],
  ]);

  const handover = planNidhiPosting('loan_v2_agent_handover', { amount: '5000.00' });
  assert.equal(handover.cash, null);
  assert.equal(handover.requiresBankEvidence, false);
  assert.deepEqual(handover.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
    ['branch_cash', '5000.00', '0.00'],
    ['agent_cash', '0.00', '5000.00'],
  ]);

  const accrualReversal = planNidhiPosting('loan_v2_interest_accrual_reversal', { interest: '200.00' });
  assert.deepEqual(accrualReversal.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
    ['interest_income', '200.00', '0.00'],
    ['loan_interest_receivable', '0.00', '200.00'],
  ]);

  const feeAssessed = planNidhiPosting('loan_v2_fee_assessed', { fee: '75.00' });
  assert.deepEqual(feeAssessed.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
    ['penalty_receivable', '75.00', '0.00'],
    ['processing_fee_income', '0.00', '75.00'],
  ]);
  const feeWaived = planNidhiPosting('loan_v2_fee_waived', { fee: '25.00' });
  assert.deepEqual(feeWaived.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
    ['processing_fee_income', '25.00', '0.00'],
    ['penalty_receivable', '0.00', '25.00'],
  ]);

  const provCharged = planNidhiPosting('loan_v2_provision_charged', { amount: '1250.00' });
  assert.deepEqual(provCharged.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
    ['loan_provision_expense', '1250.00', '0.00'],
    ['loan_loss_provision', '0.00', '1250.00'],
  ]);
  const provReversed = planNidhiPosting('loan_v2_provision_reversed', { amount: '500.00' });
  assert.deepEqual(provReversed.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [
    ['loan_loss_provision', '500.00', '0.00'],
    ['loan_provision_expense', '0.00', '500.00'],
  ]);

  // Unknown component rejected (cannot sneak penalty into historical loan_v2_bank_receipt).
  assert.throws(() => planNidhiPosting('loan_v2_bank_receipt', { principal: '100.00', penalty: '10.00' }), /NIDHI_LEDGER_COMPONENT_INVALID/);

  // Sum check across full accrual cycle = zero net income double-count.
  const totalIncome = new Prisma.Decimal(assessedPenalty.lines[1].credit)
    .minus(waivedPenalty.lines[0].debit);
  assert.equal(totalIncome.toFixed(2), '150.00');
  assert.equal(settledPenalty.lines[1].credit.toFixed(2), '150.00');
});

test('new direct-income rules requiring v2LoanInterestIncomeAccount fail closed when unmapped', () => {
  withApprovedMatrix(() => {
    const missingIncome: NidhiPostingMatrix = { version: MATRIX.version, accounts: MATRIX.accounts };
    for (const kind of [
      'loan_v2_bank_receipt',
      'loan_v2_direct_bank_receipt',
      'loan_v2_upi_receipt',
      'loan_v2_cheque_receipt',
      'loan_v2_branch_cash_receipt',
      'loan_v2_agent_cash_receipt',
      'loan_v2_interest_accrued',
      'loan_v2_interest_accrual_reversal',
    ] as const) {
      assert.throws(() => postingMatrixHashForKind(missingIncome, kind), /NIDHI_LOAN_V2_INTEREST_ACCOUNT_REQUIRED/);
    }
  });
});
