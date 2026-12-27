import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prepareDecimalJournal } from './journalInput';
import type { NidhiPostingKey } from './postingKeys';
import type { NidhiCommand } from '@/lib/nidhi/policy';

type Leg = readonly [debit: NidhiPostingKey, credit: NidhiPostingKey];
type Rule = {
  command: NidhiCommand;
  components: Readonly<Record<string, Leg>>;
  cash?: readonly [NidhiPostingKey, 'receipt' | 'payment', 'cash' | 'bank'];
};

// Candidate postings for synthetic verification. Changes to recognition and product
// rules require a new matrix and evidence. The matrix hash below covers these rules too.
const rules = {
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
  loan_funded: { command: 'fundSecuredLoan', components: { principal: ['loan_receivable', 'bank_account'] },
    cash: ['bank_account', 'payment', 'bank'] },
  loan_repaid: { command: 'repayLoan', components: {
    principal: ['branch_cash', 'loan_receivable'], interest: ['branch_cash', 'loan_interest_receivable'],
  }, cash: ['branch_cash', 'receipt', 'cash'] },
  mixed_collection: { command: 'collectMixedReceipt', components: {
    deposit: ['agent_cash', 'rd_liability'], principal: ['agent_cash', 'loan_receivable'], interest: ['agent_cash', 'loan_interest_receivable'],
  }, cash: ['agent_cash', 'receipt', 'cash'] },
  interest_accrued: { command: 'payInterest', components: { interest: ['deposit_interest_expense', 'interest_payable'] } },
  interest_accrual_reduction: { command: 'correctFinancialEvent', components: { interest: ['interest_payable', 'deposit_interest_expense'] } },
  interest_capitalized: { command: 'renewDeposit', components: { interest: ['interest_payable', 'fd_liability'] } },
  interest_paid: { command: 'payInterest', components: {
    net: ['interest_payable', 'bank_account'], withholding: ['interest_payable', 'tds_payable'],
  }, cash: ['bank_account', 'payment', 'bank'] },
  tds_remitted: { command: 'payInterest', components: { amount: ['tds_payable', 'bank_account'] },
    cash: ['bank_account', 'payment', 'bank'] },
  fd_matured: { command: 'closeDeposit', components: {
    principal: ['fd_liability', 'matured_payable'], interest: ['interest_payable', 'matured_payable'],
  } },
  rd_matured: { command: 'closeDeposit', components: {
    principal: ['rd_liability', 'matured_payable'], interest: ['interest_payable', 'matured_payable'],
  } },
  maturity_paid: { command: 'closeDeposit', components: { amount: ['matured_payable', 'bank_account'] },
    cash: ['bank_account', 'payment', 'bank'] },
  maturity_unclaimed: { command: 'closeDeposit', components: { amount: ['matured_payable', 'unclaimed_payable'] } },
  unclaimed_maturity_paid: { command: 'closeDeposit', components: { amount: ['unclaimed_payable', 'bank_account'] },
    cash: ['bank_account', 'payment', 'bank'] },
  deposit_renewal_transfer: { command: 'renewDeposit', components: { principal: ['matured_payable', 'fd_liability'] } },
  cash_handover: { command: 'transferBranchCash', components: { amount: ['branch_cash', 'agent_cash'] } },
  branch_transfer_out: { command: 'transferBranchCash', components: { amount: ['interbranch_clearing', 'branch_cash'] } },
  branch_transfer_in: { command: 'transferBranchCash', components: { amount: ['branch_cash', 'interbranch_clearing'] } },
  dividend_declared: { command: 'payDividend', components: { gross: ['retained_earnings', 'dividend_payable'] } },
  dividend_paid: { command: 'payDividend', components: {
    net: ['dividend_payable', 'bank_account'], withholding: ['dividend_payable', 'tds_payable'],
  }, cash: ['bank_account', 'payment', 'bank'] },
} as const satisfies Record<string, Rule>;

const loanV2ReceiptRule: Rule = {
  command: 'repayLoan',
  components: { principal: ['bank_account', 'loan_receivable'], interest: ['bank_account', 'interest_income'] },
  cash: ['bank_account', 'receipt', 'bank'],
};

const v2ClosureComponents = {
  interest: ['interest_payable', 'matured_payable'],
  withholding: ['interest_payable', 'tds_payable'],
  accrualIncrease: ['deposit_interest_expense', 'interest_payable'],
  accrualReduction: ['interest_payable', 'deposit_interest_expense'],
} as const satisfies Record<string, Leg>;
const v2SettlementRules = {
  fd_v2_preclosed: { command: 'closeDeposit', components: {
    principal: ['fd_liability', 'matured_payable'], recovery: ['fd_liability', 'deposit_interest_expense'], ...v2ClosureComponents,
  } },
  rd_v2_preclosed: { command: 'closeDeposit', components: {
    principal: ['rd_liability', 'matured_payable'], recovery: ['rd_liability', 'deposit_interest_expense'], ...v2ClosureComponents,
  } },
  fd_v2_taxed_maturity: { command: 'closeDeposit', components: {
    principal: ['fd_liability', 'matured_payable'], interest: v2ClosureComponents.interest, withholding: v2ClosureComponents.withholding,
  } },
  rd_v2_taxed_maturity: { command: 'closeDeposit', components: {
    principal: ['rd_liability', 'matured_payable'], interest: v2ClosureComponents.interest, withholding: v2ClosureComponents.withholding,
  } },
} as const satisfies Record<string, Rule>;

export function isV2DepositSettlementKind(kind: string): kind is keyof typeof v2SettlementRules {
  return Object.hasOwn(v2SettlementRules, kind);
}

// Phase 2/3/4/5 additive V2 loan rules — kept OUTSIDE `rules`, `loanV2ReceiptRule`, and
// `v2SettlementRules` so historical matrix hashes stay byte-identical.
const v2LoanDirectReceiptComponents = (debitKey: 'bank_account' | 'branch_cash' | 'agent_cash') => ({
  principal: [debitKey, 'loan_receivable'] as const,
  interest: [debitKey, 'interest_income'] as const,
  penalty: [debitKey, 'penalty_income'] as const,
  fee: [debitKey, 'processing_fee_income'] as const,
});
const v2LoanAccrualReceiptComponents = (debitKey: 'bank_account' | 'branch_cash' | 'agent_cash') => ({
  principal: [debitKey, 'loan_receivable'] as const,
  interest: [debitKey, 'loan_interest_receivable'] as const,
  penalty: [debitKey, 'penalty_receivable'] as const,
  fee: [debitKey, 'penalty_receivable'] as const,
});

const v2LoanDirectChannelReceiptRules = {
  loan_v2_direct_bank_receipt: { command: 'repayLoan', components: v2LoanDirectReceiptComponents('bank_account'), cash: ['bank_account', 'receipt', 'bank'] },
  loan_v2_upi_receipt: { command: 'repayLoan', components: v2LoanDirectReceiptComponents('bank_account'), cash: ['bank_account', 'receipt', 'bank'] },
  loan_v2_cheque_receipt: { command: 'repayLoan', components: v2LoanDirectReceiptComponents('bank_account'), cash: ['bank_account', 'receipt', 'bank'] },
  loan_v2_branch_cash_receipt: { command: 'repayLoan', components: v2LoanDirectReceiptComponents('branch_cash'), cash: ['branch_cash', 'receipt', 'cash'] },
  loan_v2_agent_cash_receipt: { command: 'repayLoan', components: v2LoanDirectReceiptComponents('agent_cash'), cash: ['agent_cash', 'receipt', 'cash'] },
} as const satisfies Record<string, Rule>;

const v2LoanAccrualReceiptRules = {
  loan_v2_accrual_bank_receipt: { command: 'repayLoan', components: v2LoanAccrualReceiptComponents('bank_account'), cash: ['bank_account', 'receipt', 'bank'] },
  loan_v2_accrual_upi_receipt: { command: 'repayLoan', components: v2LoanAccrualReceiptComponents('bank_account'), cash: ['bank_account', 'receipt', 'bank'] },
  loan_v2_accrual_cheque_receipt: { command: 'repayLoan', components: v2LoanAccrualReceiptComponents('bank_account'), cash: ['bank_account', 'receipt', 'bank'] },
  loan_v2_accrual_branch_cash_receipt: { command: 'repayLoan', components: v2LoanAccrualReceiptComponents('branch_cash'), cash: ['branch_cash', 'receipt', 'cash'] },
  loan_v2_accrual_agent_cash_receipt: { command: 'repayLoan', components: v2LoanAccrualReceiptComponents('agent_cash'), cash: ['agent_cash', 'receipt', 'cash'] },
} as const satisfies Record<string, Rule>;

const v2LoanAccrualOperationRules = {
  loan_v2_interest_accrued: { command: 'repayLoan', components: { interest: ['loan_interest_receivable', 'interest_income'] } },
  loan_v2_interest_accrual_reversal: { command: 'correctFinancialEvent', components: { interest: ['interest_income', 'loan_interest_receivable'] } },
  loan_v2_penalty_assessed: { command: 'recoverLoan', components: { penalty: ['penalty_receivable', 'penalty_income'] } },
  loan_v2_penalty_waived: { command: 'correctFinancialEvent', components: { penalty: ['penalty_income', 'penalty_receivable'] } },
  loan_v2_fee_assessed: { command: 'recoverLoan', components: { fee: ['penalty_receivable', 'processing_fee_income'] } },
  loan_v2_fee_waived: { command: 'correctFinancialEvent', components: { fee: ['processing_fee_income', 'penalty_receivable'] } },
  loan_v2_agent_handover: { command: 'transferBranchCash', components: { amount: ['branch_cash', 'agent_cash'] } },
  loan_v2_provision_charged: { command: 'recoverLoan', components: { amount: ['loan_provision_expense', 'loan_loss_provision'] } },
  loan_v2_provision_reversed: { command: 'correctFinancialEvent', components: { amount: ['loan_loss_provision', 'loan_provision_expense'] } },
} as const satisfies Record<string, Rule>;

const v2LoanExtendedRules = {
  ...v2LoanDirectChannelReceiptRules,
  ...v2LoanAccrualReceiptRules,
  ...v2LoanAccrualOperationRules,
} as const satisfies Record<string, Rule>;

export type V2LoanDirectChannelReceiptKind = keyof typeof v2LoanDirectChannelReceiptRules;
export type V2LoanAccrualReceiptKind = keyof typeof v2LoanAccrualReceiptRules;
export type V2LoanAccrualOperationKind = keyof typeof v2LoanAccrualOperationRules;
export type V2LoanReceiptKind = 'loan_v2_bank_receipt' | V2LoanDirectChannelReceiptKind | V2LoanAccrualReceiptKind;

export function isV2LoanDirectChannelReceiptKind(kind: string): kind is V2LoanDirectChannelReceiptKind {
  return Object.hasOwn(v2LoanDirectChannelReceiptRules, kind);
}

export function isV2LoanAccrualReceiptKind(kind: string): kind is V2LoanAccrualReceiptKind {
  return Object.hasOwn(v2LoanAccrualReceiptRules, kind);
}

export function isV2LoanAccrualOperationKind(kind: string): kind is V2LoanAccrualOperationKind {
  return Object.hasOwn(v2LoanAccrualOperationRules, kind);
}

export function isV2LoanReceiptKind(kind: string): kind is V2LoanReceiptKind {
  return kind === 'loan_v2_bank_receipt' || isV2LoanDirectChannelReceiptKind(kind) || isV2LoanAccrualReceiptKind(kind);
}

export function isV2LoanBankReceiptKind(kind: string): kind is V2LoanReceiptKind {
  return isV2LoanReceiptKind(kind) && receiptDebitKeyForKind(kind) === 'bank_account';
}

export function isV2LoanCashReceiptKind(kind: string): kind is V2LoanReceiptKind {
  const debitKey = receiptDebitKeyForKind(kind);
  return debitKey === 'branch_cash' || debitKey === 'agent_cash';
}

export function usesV2LoanInterestIncomeAccount(kind: string): boolean {
  return kind === 'loan_v2_bank_receipt' ||
    isV2LoanDirectChannelReceiptKind(kind) ||
    kind === 'loan_v2_interest_accrued' ||
    kind === 'loan_v2_interest_accrual_reversal';
}

export function receiptDebitKeyForKind(kind: string): 'bank_account' | 'branch_cash' | 'agent_cash' | null {
  if (kind === 'loan_v2_bank_receipt') return 'bank_account';
  const rule: Rule | undefined = Object.hasOwn(v2LoanExtendedRules, kind)
    ? v2LoanExtendedRules[kind as keyof typeof v2LoanExtendedRules]
    : undefined;
  return rule && 'cash' in rule && rule.cash ? (rule.cash[0] as 'bank_account' | 'branch_cash' | 'agent_cash') : null;
}

export type NidhiPostingKind = keyof typeof rules | keyof typeof v2SettlementRules | keyof typeof v2LoanExtendedRules | 'loan_v2_bank_receipt';
export type NidhiPostingMatrix = Readonly<{
  version: string;
  accounts: Readonly<Partial<Record<NidhiPostingKey, string>>>;
  v2LoanInterestIncomeAccount?: string;
}>;

export function nidhiPostingMatrixHash(matrix: NidhiPostingMatrix) {
  return createHash('sha256').update(JSON.stringify({
    version: matrix.version, accounts: Object.entries(matrix.accounts).sort(([a], [b]) => a.localeCompare(b)), rules,
  })).digest('hex');
}

export function requireSandboxMatrix(matrix: NidhiPostingMatrix) {
  const hash = nidhiPostingMatrixHash(matrix);
  const accounts = Object.values(matrix.accounts);
  if (!matrix.version.trim() || hash !== (bankSession()?.scope.matrixHash ?? process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256)) {
    throw new Error('NIDHI_LEDGER_MATRIX_UNAPPROVED');
  }
  if (new Set(accounts.map((account) => account.toLowerCase())).size !== accounts.length) {
    throw new Error('NIDHI_LEDGER_ACCOUNT_REQUIRED');
  }
  return hash;
}

export function postingMatrixHashForKind(matrix: NidhiPostingMatrix, kind: NidhiPostingKind) {
  const legacyHash = requireSandboxMatrix(matrix);
  if (isV2DepositSettlementKind(kind)) {
    return createHash('sha256').update(JSON.stringify({ legacyHash, kind, rule: v2SettlementRules[kind] })).digest('hex');
  }
  if (kind === 'loan_v2_bank_receipt') {
    if (!matrix.v2LoanInterestIncomeAccount) throw new Error('NIDHI_LOAN_V2_INTEREST_ACCOUNT_REQUIRED');
    return createHash('sha256').update(JSON.stringify({
      legacyHash, kind, rule: loanV2ReceiptRule, incomeAccount: matrix.v2LoanInterestIncomeAccount,
    })).digest('hex');
  }
  if (Object.hasOwn(v2LoanExtendedRules, kind)) {
    const rule = v2LoanExtendedRules[kind as keyof typeof v2LoanExtendedRules];
    if (usesV2LoanInterestIncomeAccount(kind)) {
      if (!matrix.v2LoanInterestIncomeAccount) throw new Error('NIDHI_LOAN_V2_INTEREST_ACCOUNT_REQUIRED');
      return createHash('sha256').update(JSON.stringify({
        legacyHash, kind, rule, incomeAccount: matrix.v2LoanInterestIncomeAccount,
      })).digest('hex');
    }
    return createHash('sha256').update(JSON.stringify({ legacyHash, kind, rule })).digest('hex');
  }
  return legacyHash;
}

export function planNidhiPosting(kind: NidhiPostingKind, components: Record<string, string>) {
  const rule: Rule | undefined = kind === 'loan_v2_bank_receipt' ? loanV2ReceiptRule :
    isV2DepositSettlementKind(kind) ? v2SettlementRules[kind] :
    Object.hasOwn(v2LoanExtendedRules, kind) ? v2LoanExtendedRules[kind as keyof typeof v2LoanExtendedRules] :
    Object.hasOwn(rules, kind) ? rules[kind as keyof typeof rules] : undefined;
  if (!rule) throw new Error('NIDHI_LEDGER_KIND_INVALID');
  if (Object.keys(components).some((key) => !Object.hasOwn(rule.components, key))) {
    throw new Error('NIDHI_LEDGER_COMPONENT_INVALID');
  }
  const allocation = Object.entries(rule.components).flatMap(([component, [debitKey, creditKey]]) => {
    const raw = components[component];
    if (raw === undefined) return [];
    const amount = z.string().max(19).regex(/^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,2})?$/).parse(raw);
    const decimal = new Prisma.Decimal(amount);
    return decimal.isZero() ? [] : [{ component, debitKey, creditKey, amount: decimal.toFixed(2) }];
  });
  const entries = allocation.flatMap(({ debitKey, creditKey, amount }) => [
    { accountId: debitKey, debit: amount, credit: '0' },
    { accountId: creditKey, debit: '0', credit: amount },
  ]);
  // Match one gross bank or cash settlement line to one journal line for the full receipt.
  const receiptDebitKey = isV2LoanReceiptKind(kind) ? receiptDebitKeyForKind(kind) : null;
  const journal = prepareDecimalJournal(receiptDebitKey ? [
    { accountId: receiptDebitKey,
      debit: allocation.reduce((sum, line) => sum.plus(line.amount), new Prisma.Decimal(0)).toFixed(2), credit: '0' },
    ...entries.filter(entry => entry.accountId !== receiptDebitKey),
  ] : entries);
  const cash = rule.cash;
  const cashLines = cash ? journal.lines.filter((line) => line.accountId === cash[0]) : [];
  const cashAmount = cashLines.reduce((total, line) => total.plus(line.debit).plus(line.credit), new Prisma.Decimal(0));
  return {
    ...journal,
    command: rule.command,
    allocation,
    requiresBankEvidence: rule.cash?.[2] === 'bank',
    cash: cash && !cashAmount.isZero() ? { type: cash[1], category: cash[2], amount: cashAmount } : null,
  };
}
