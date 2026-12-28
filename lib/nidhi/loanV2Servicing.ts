import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, nidhiPostingIntentRef, nidhiReversalIntentRef, postNidhiSandboxEventInTx,
  closureTransactionOptions, reverseNidhiSandboxEventInTx, runNidhiLedgerTransaction, sandboxLedgerBusinessDay } from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import { closureControlSnapshot, enforceClosureControl, evaluateLoanForeclosurePreview, readClosurePoliciesInTx } from './governanceOperationalPolicies';
import { wholeCalendarMonthsBetween } from './phase3Calculators';
import { assertSandboxOnlyFeatureAllowed } from './execution/router';
import { depositCalendarDay } from './deposits/calculation';
import { DepositDecimal } from './deposits/terms';
import { deriveSignedLoanDaysPastDue, simulateNidhiLoanServicingFromEvents } from './lendingServicingPreview';
import { readV2LoanContract } from './loanV2Contract';
import { readV2LoanDueDates } from './loanV2Schedule';
import {
  readEffectiveV2LoanReceiptsPagedInTx,
  readMaxV2LoanReceiptSequenceInTx,
  readV2LoanReceiptComponents,
} from './loanV2ReceiptReader';
import { readEffectiveV2LoanTranches } from './loanV2Tranches';
import type { NidhiPolicyActor } from './policyStore';
import { STARTER_STATUTORY_CLAUSES } from './regulatory/clauseCatalogue';
import { evaluateStatutoryComplianceInTx, persistEvaluationSnapshotInTx } from './regulatory/evaluator';

type Tx = Prisma.TransactionClient;
const receiptKind = 'loan_v2_bank_receipt' as const;
export const NIDHI_V2_LOAN_INTEREST_ACCOUNT = 'nidhi_v2_loan_interest_income';
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type ScopedLoan = Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;
type SignedLoan = ReturnType<typeof readV2LoanContract>;
type EffectiveReceipt = { id: string; valueDate: string; allocation: unknown };

export const economicLoanSnapshot = z.object({
  replacementSchemeId: nidhiReference,
  replacementContract: z.unknown(),
  priorScheduleRevisionId: nidhiReference.nullable(),
  priorEconomicRevisionId: nidhiReference.optional(),
  priorReceiptIds: z.array(nidhiReference),
  carriedInterest: nidhiMoney,
  priorDaysPastDue: z.number().int().nonnegative(),
  amendmentEvidenceHash: nidhiEvidenceHash,
  policyEvidenceHash: nidhiEvidenceHash,
}).strict();

export async function resolveV2LoanReceiptMatrix(tx: Tx, actor: NidhiPolicyActor, matrix: NidhiPostingMatrix) {
  const { tenantId } = actor;
  const setting = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: NIDHI_V2_LOAN_INTEREST_ACCOUNT } }, select: { value: true },
  });
  const account = setting?.value ? await tx.account.findFirst({
    where: { tenantId, code: setting.value, isActive: true, deletedAt: null, classType: 'income' },
    select: { code: true },
  }) : null;
  if (!account || Object.values(matrix.accounts).some(code => code.toLowerCase() === account.code.toLowerCase())) {
    throw new Error('NIDHI_LOAN_V2_INTEREST_ACCOUNT_REQUIRED');
  }
  return { ...matrix, v2LoanInterestIncomeAccount: account.code };
}

export const loanV2PaymentInput = z.object({
  loanId: nidhiReference,
  requestKey: nidhiReference,
  businessDate: z.iso.date(),
  operation: z.enum(['REPAYMENT', 'FORECLOSURE']),
  amount: nidhiMoney.optional(),
}).strict().refine(data => data.operation === 'REPAYMENT' ? data.amount !== undefined : data.amount === undefined);
export const loanV2PaymentExecutionInput = z.object({
  quote: loanV2PaymentInput,
  expectedQuoteHash: nidhiEvidenceHash,
  settlementLineId: nidhiReference,
  decisionId: nidhiReference,
}).strict();
type QuoteInput = z.output<typeof loanV2PaymentInput>;
export const loanV2ReturnInput = z.object({
  loanId: nidhiReference, receiptEventId: nidhiReference, settlementLineId: nidhiReference, businessDate: z.iso.date(),
}).strict();
type ReturnInput = z.output<typeof loanV2ReturnInput>;

function toScope({ tenantId, appType, branchId }: NidhiPolicyActor) {
  return { tenantId, appType, branchId };
}

function sourceRef(actor: NidhiPolicyActor, input: QuoteInput) {
  return `loan-v2-${digest([toScope(actor), input.loanId, input.requestKey])}`;
}

export function getV2LoanReceiptAmounts(raw: unknown) {
  const parts = readV2LoanReceiptComponents(raw);
  return {
    principal: parts.principal,
    interest: parts.interest,
  };
}

export function deriveV2LoanAging(
  contract: ReturnType<typeof readV2LoanContract>,
  through: string,
  effectiveReceipts: Array<{ id: string; valueDate: string; allocation: unknown }>,
  revisedDates?: string[],
  openingUnpaidInterest?: string,
  disbursements?: ReadonlyArray<{ reference: string; valueDate: string; amount: string }>,
) {
  const { projection, contract: signed } = contract;
  const receipts = effectiveReceipts.map(event => {
    const amounts = getV2LoanReceiptAmounts(event.allocation);
    return { reference: event.id, valueDate: event.valueDate, amount: new DepositDecimal(amounts.principal).plus(amounts.interest).toFixed(2), amounts };
  });
  const position = simulateNidhiLoanServicingFromEvents(projection, signed.allocationOrder, {
    accrualConvention: signed.terms.servicing!.accrualConvention, through,
    revisedDates,
    receipts: receipts.map(({ reference, valueDate, amount }) => ({ reference, valueDate, amount })),
    ...(disbursements && disbursements.length > 0 ? { disbursements } : {}),
  }, openingUnpaidInterest);
  if (position.receipts.some((receipt, index) => !new DepositDecimal(receipt.unappliedAmount).isZero() ||
      !new DepositDecimal(receipt.principalApplied).eq(receipts[index].amounts.principal) ||
      !new DepositDecimal(receipt.interestApplied).eq(receipts[index].amounts.interest))) {
    throw new Error('NIDHI_LOAN_V2_RECONCILIATION_REQUIRED');
  }
  return { position, daysPastDue: deriveSignedLoanDaysPastDue(projection, position, revisedDates, position.totalDisbursedPrincipal) };
}

export type LoanAsOfAgingView = {
  asOf: string;
  fundedAsOf: boolean;
  daysPastDue: number;
  outstandingPrincipal: string | null;
  earnedInterest: string | null;
  unpaidInterest: string | null;
  classificationSource:
    | 'PRE_FUNDING_OR_BEFORE_START'
    | 'DERIVED_V2_ECONOMICS'
    | 'DERIVED_WITH_INHERITED_RESTRUCTURE_HOLD'
    | 'CURRENT_SNAPSHOT_FALLBACK';
  historicalClassificationAvailable: boolean;
  curePolicyHold: boolean;
};

/**
 * Pure read-model helper separating derived as-of loan aging/economics from
 * persisted current snapshot columns (STABLE-8, STRUCT-3).
 * Does not reset inherited DPD on restructured loans until Finance/Compliance
 * approves a written cure policy (BLOCKED_POLICY).
 */
export function buildLoanAsOfAgingView(input: {
  asOf: string;
  isV2: boolean;
  fundedAsOf: boolean;
  currentSnapshotDaysOverdue: number;
  currentSnapshotOutstanding: string;
  economy: {
    daysPastDue: number;
    revision: unknown | null;
    allEarnedInterest: string;
    position: {
      outstandingPrincipal: string;
      unpaidOrdinaryInterest: string;
    };
  } | null;
}): LoanAsOfAgingView {
  if (!input.isV2) {
    return {
      asOf: input.asOf,
      fundedAsOf: input.fundedAsOf,
      daysPastDue: input.currentSnapshotDaysOverdue,
      outstandingPrincipal: input.currentSnapshotOutstanding,
      earnedInterest: null,
      unpaidInterest: null,
      classificationSource: 'CURRENT_SNAPSHOT_FALLBACK',
      historicalClassificationAvailable: false,
      curePolicyHold: false,
    };
  }
  if (!input.fundedAsOf || !input.economy) {
    return {
      asOf: input.asOf,
      fundedAsOf: input.fundedAsOf,
      daysPastDue: 0,
      outstandingPrincipal: input.fundedAsOf ? null : '0.00',
      earnedInterest: input.fundedAsOf ? null : '0.00',
      unpaidInterest: input.fundedAsOf ? null : '0.00',
      classificationSource: 'PRE_FUNDING_OR_BEFORE_START',
      historicalClassificationAvailable: true,
      curePolicyHold: false,
    };
  }
  const hasRestructure = Boolean(input.economy.revision);
  return {
    asOf: input.asOf,
    fundedAsOf: true,
    daysPastDue: input.economy.daysPastDue,
    outstandingPrincipal: input.economy.position.outstandingPrincipal,
    earnedInterest: input.economy.allEarnedInterest,
    unpaidInterest: input.economy.position.unpaidOrdinaryInterest,
    classificationSource: hasRestructure
      ? 'DERIVED_WITH_INHERITED_RESTRUCTURE_HOLD'
      : 'DERIVED_V2_ECONOMICS',
    historicalClassificationAvailable: true,
    curePolicyHold: hasRestructure && input.economy.daysPastDue > 0,
  };
}

export async function readV2LoanEconomics(
  tx: Pick<Tx, 'nidhiLoanEconomicRevision' | 'nidhiLoanScheduleRevision'>, scope: ScopedLoan,
  loanId: string, originalHash: string, signed: SignedLoan, through: string, receipts: EffectiveReceipt[],
  additionalTranches?: ReadonlyArray<{ reference: string; valueDate: string; amount: string }>,
) {
  const branch = { tenantId: scope.tenantId, appType: scope.appType, branchId: scope.branchId };
  const [revisions, dates] = await Promise.all([
    tx.nidhiLoanEconomicRevision.findMany({
      where: { ...branch, loanId, effectiveDate: { lte: depositCalendarDay(through) } },
      orderBy: { effectiveDate: 'asc' },
    }),
    readV2LoanDueDates(tx, scope, loanId, signed.projection, through),
  ]);
  let terms = signed;
  let dueDates = dates;
  let carriedInterest: string | undefined;
  let pastDueSince: Date | null = null;
  let priorEarned = new DepositDecimal(0);
  const checkpoints: ReturnType<typeof deriveV2LoanAging>['position']['receipts'] = [];
  const evidenceHashes: string[] = [];
  let receiptIndex = 0;
  let priorRevisionId: string | undefined;

  const agingAt = (asOf: string, segment: EffectiveReceipt[], segmentTranches?: ReadonlyArray<{ reference: string; valueDate: string; amount: string }>) => {
    const aging = deriveV2LoanAging(terms, asOf, segment, dueDates.dates, carriedInterest, segmentTranches);
    const inherited = pastDueSince && new DepositDecimal(aging.position.principalAndEarnedInterest).gt(0)
      ? (depositCalendarDay(asOf).getTime() - pastDueSince.getTime()) / 86_400_000 : 0;
    return { ...aging, daysPastDue: Math.max(inherited, aging.daysPastDue) };
  };
  const appendCheckpoints = (position: ReturnType<typeof deriveV2LoanAging>['position']) => {
    for (const receipt of position.receipts) {
      checkpoints.push({ ...receipt, earnedAtReceipt: priorEarned.plus(receipt.earnedAtReceipt!).toFixed(2) });
    }
  };

  for (const revision of revisions) {
    const snapshot = economicLoanSnapshot.parse(revision.snapshot);
    const startDate = revision.effectiveDate.toISOString().slice(0, 10);
    const replacement = readV2LoanContract(scope, {
      schemeVersionId: snapshot.replacementSchemeId, quoteHash: revision.replacementHash, v2Contract: snapshot.replacementContract,
    });
    const startIndex = receiptIndex;
    while (receipts[receiptIndex]?.valueDate < startDate) receiptIndex++;
    const baseline = agingAt(startDate, receipts.slice(startIndex, receiptIndex));
    if (revision.originalHash !== originalHash || revision.makerId === revision.checkerId ||
        snapshot.priorEconomicRevisionId !== priorRevisionId || startDate <= terms.contract.startDate ||
        dates.revisionId !== snapshot.priorScheduleRevisionId || snapshot.priorReceiptIds.length !== receiptIndex ||
        snapshot.priorReceiptIds.some((id, index) => id !== receipts[index].id) ||
        replacement.contract.startDate !== startDate || replacement.contract.customerId !== signed.contract.customerId ||
        replacement.contract.collateralId !== signed.contract.collateralId ||
        replacement.contract.collateralClass !== signed.contract.collateralClass ||
        baseline.position.outstandingPrincipal !== replacement.projection.principal ||
        baseline.position.unpaidOrdinaryInterest !== snapshot.carriedInterest ||
        baseline.daysPastDue !== snapshot.priorDaysPastDue) {
      throw new Error('NIDHI_LOAN_ECONOMIC_RECONCILIATION_REQUIRED');
    }
    appendCheckpoints(baseline.position);
    priorEarned = priorEarned.plus(baseline.position.earnedOrdinaryInterest).minus(snapshot.carriedInterest);
    carriedInterest = snapshot.carriedInterest;
    pastDueSince = snapshot.priorDaysPastDue > 0
      ? new Date(revision.effectiveDate.getTime() - snapshot.priorDaysPastDue * 86_400_000) : null;
    terms = replacement;
    dueDates = { ...dates, dates: replacement.projection.schedule.map(row => row.dueDate) };
    priorRevisionId = revision.id;
    evidenceHashes.push(snapshot.amendmentEvidenceHash, snapshot.policyEvidenceHash);
  }

  const operativeReceipts = receipts.slice(receiptIndex);
  const operativeTranches = additionalTranches?.filter(t => t.valueDate <= through);
  const aging = agingAt(through, operativeReceipts, operativeTranches);
  appendCheckpoints(aging.position);
  return {
    ...aging, revision: revisions.at(-1) ?? null, terms, dueDates, operativeReceipts, operativeTranches, carriedInterest, evidenceHashes,
    allEarnedInterest: priorEarned.plus(aging.position.earnedOrdinaryInterest).toFixed(2), checkpoints,
  };
}

export async function readV2LoanServicingPositionInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  input: Pick<QuoteInput, 'loanId' | 'businessDate'>,
  options?: {
    settlingChequeInstrumentId?: string;
    coveredChargeObligationIds?: ReadonlySet<string>;
  },
) {
  const scope = toScope(actor);
  const date = sandboxLedgerBusinessDay(input.businessDate);
  const secured = await tx.nidhiSecuredLoan.findFirst({ where: { ...scope, loanId: input.loanId, schemeVersionId: { not: null } } });
  const loan = await tx.loan.findFirst({ where: { ...scope, id: input.loanId, deletedAt: null } });
  if (!secured || !loan) throw new Error('NIDHI_LOAN_NOT_FOUND');
  const signed = readV2LoanContract(scope, secured);
  const { contract, projection } = signed;
  if (!['active', 'overdue', 'npa'].includes(loan.status) || secured.collateralReleaseStatus !== 'ACTIVE' || !secured.fundingEventId ||
      contract.customerId !== loan.customerId || !loan.outstandingPrincipal) {
    throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
  }
  const [tranches, receipts, maxReceiptSeq, pendingCheques, unpaidPenalties, futureRestructure] = await Promise.all([
    readEffectiveV2LoanTranches(tx, scope, loan.id, secured.fundingEventId, contract.principal),
    readEffectiveV2LoanReceiptsPagedInTx(tx, scope, loan.id),
    readMaxV2LoanReceiptSequenceInTx(tx, scope, loan.id),
    tx.nidhiChequeInstrument.count({
      where: {
        ...scope,
        targetType: 'LOAN',
        targetId: loan.id,
        status: { in: ['RECEIVED', 'PRESENTED'] },
        ...(options?.settlingChequeInstrumentId ? { id: { not: options.settlingChequeInstrumentId } } : {}),
      },
    }),
    tx.penalty.count({ where: { loanId: loan.id, loan: scope, status: { notIn: ['paid', 'waived'] } } }),
    tx.nidhiLoanEconomicRevision.findFirst({ where: { ...scope, loanId: loan.id, effectiveDate: { gt: date } }, select: { id: true } }),
  ]);
  const funding = tranches.events.find(ev => ev.id === secured.fundingEventId && ev.businessDate <= date);
  if (!loan.principal.eq(tranches.totalFundedPrincipal)) {
    throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
  }
  if (futureRestructure) throw new Error('NIDHI_LOAN_ECONOMIC_CUTOFF');
  if (!funding || receipts.some(receipt => receipt.valueDate > input.businessDate) ||
      tranches.additionalTranches.some(tranche => tranche.valueDate > input.businessDate)) {
    throw new Error('NIDHI_LOAN_V2_RECONCILIATION_REQUIRED');
  }
  if (pendingCheques) throw new Error('NIDHI_LOAN_UNSETTLED_CHEQUES_REMAIN');
  if (unpaidPenalties && !options?.coveredChargeObligationIds) throw new Error('NIDHI_LOAN_UNPAID_PENALTIES_REMAIN');
  if (tx.nidhiLoanChargeObligation) {
    const openV2Charges = await tx.nidhiLoanChargeObligation.count({
      where: {
        ...scope,
        loanId: loan.id,
        status: { in: ['ASSESSED', 'PARTIAL'] },
        ...(options?.coveredChargeObligationIds?.size
          ? { id: { notIn: [...options.coveredChargeObligationIds] } }
          : {}),
      },
    });
    if (openV2Charges > 0) throw new Error('NIDHI_LOAN_UNPAID_PENALTIES_REMAIN');
  }
  const actual = receipts.map(receipt => {
    return { reference: receipt.id, valueDate: receipt.valueDate, principal: receipt.principal, interest: receipt.interest,
      amount: receipt.principalAndInterestAmount };
  });
  const economy = await readV2LoanEconomics(tx, scope, loan.id, secured.quoteHash, signed, input.businessDate,
    receipts.map(receipt => ({ id: receipt.id, valueDate: receipt.valueDate, allocation: receipt.allocation })),
    tranches.additionalTranches);
  const { position, dueDates } = economy;
  const collected = receipts.reduce((sum, receipt) => sum.plus(receipt.totalAmount), new DepositDecimal(0));
  if (!loan.outstandingPrincipal.eq(position.outstandingPrincipal) || !loan.totalCollected.eq(collected)) {
    throw new Error('NIDHI_LOAN_V2_RECONCILIATION_REQUIRED');
  }
  return { loan, secured, contract, position, actual, projection, date, dueDates, economy,
    sequence: maxReceiptSeq + 1 };
}

async function paymentQuote(tx: Tx, actor: NidhiPolicyActor, input: QuoteInput) {
  const state = await readV2LoanServicingPositionInTx(tx, actor, input);
  const amount = new DepositDecimal(input.operation === 'FORECLOSURE' ? state.position.principalAndEarnedInterest : input.amount!);
  if (!amount.gt(0) || amount.gt(state.position.principalAndEarnedInterest)) throw new Error('NIDHI_LOAN_OVERPAYMENT_PROHIBITED');
  const { economy } = state;
  const payment = simulateNidhiLoanServicingFromEvents(economy.terms.projection, economy.terms.contract.allocationOrder, {
    accrualConvention: economy.terms.contract.terms.servicing!.accrualConvention, through: input.businessDate,
    revisedDates: state.dueDates.dates,
    ...(economy.operativeTranches && economy.operativeTranches.length > 0 ? { disbursements: economy.operativeTranches } : {}),
    receipts: [...economy.operativeReceipts.map(({ id, valueDate, allocation }) => {
      const split = getV2LoanReceiptAmounts(allocation);
      return { reference: id, valueDate, amount: new DepositDecimal(split.principal).plus(split.interest).toFixed(2) };
    }),
      { reference: sourceRef(actor, input), valueDate: input.businessDate, amount: amount.toFixed(2) }],
  }, economy.carriedInterest);
  const last = payment.receipts.at(-1)!;
  const closes = new DepositDecimal(payment.principalAndEarnedInterest).isZero();
  const beforeMaturity = input.businessDate < state.dueDates.dates.at(-1)!;
  if (input.operation === 'FORECLOSURE' ? !closes : closes && beforeMaturity) {
    throw new Error('NIDHI_LOAN_V2_FORECLOSURE_REQUIRED');
  }
  // Only principal in excess of the cumulative signed schedule is an advance.
  const scheduled = economy.terms.projection.schedule.reduce((sum, row, index) =>
    state.dueDates.dates[index] <= input.businessDate ? sum.plus(row.principalComponent) : sum, new DepositDecimal(0));
  const previouslyPaid = new DepositDecimal(state.position.totalDisbursedPrincipal).minus(state.position.outstandingPrincipal);
  const advance = new DepositDecimal(last.principalApplied).minus(DepositDecimal.max(0, scheduled.minus(previouslyPaid)));
  const foreclosure = input.operation === 'FORECLOSURE';
  const prepayment = !closes && beforeMaturity && advance.gt(0);
  const policies = foreclosure || prepayment ? await readClosurePoliciesInTx(tx, actor.tenantId, 'LOAN_FORECLOSURE') : null;
  const control = policies && foreclosure ? closureControlSnapshot(policies, 'LOAN_FORECLOSURE', last.amount) : undefined;
  let policyPreview;
  if ((control || policies?.loan) && !bankSession()) assertSandboxOnlyFeatureAllowed();
  if (policies?.loan) {
    // The signed V2 engine rejects open penalties and unapplied receipts above.
    // Show proposed fees separately. NO_CHARGES contracts cannot be repriced.
    policyPreview = evaluateLoanForeclosurePreview(policies.loan, {
      mode: foreclosure ? 'FULL_FORECLOSURE' : 'PARTIAL_PREPAYMENT',
      elapsedMonths: wholeCalendarMonthsBetween(state.contract.startDate, input.businessDate),
      outstandingPrincipal: state.position.outstandingPrincipal, accruedInterest: state.position.unpaidOrdinaryInterest,
      penaltiesDue: '0.00', advancePaymentBalance: '0.00',
      requestedAmount: prepayment ? advance.toFixed(2) : undefined,
    });
    if (!policyPreview.eligible) throw new Error('NIDHI_LOAN_V2_POLICY_BLOCKED:' + policyPreview.reason);
  }
  const amounts = { principal: last.principalApplied, interest: last.interestApplied };
  const details = { ...toScope(actor), loanId: input.loanId, sourceRef: sourceRef(actor, input), operation: input.operation,
    businessDate: input.businessDate, sequence: state.sequence, contractHash: state.secured.quoteHash, fundingEventId: state.secured.fundingEventId,
    ...(state.dueDates.revisionId ? { scheduleRevisionId: state.dueDates.revisionId } : {}),
    ...(economy.revision ? { economicRevisionId: economy.revision.id, replacementHash: economy.revision.replacementHash } : {}),
    ...(control ? { control } : {}),
    ...(policyPreview ? { policyPreview, policyVersions: policies!.versions,
      contractCharges: state.contract.terms.servicing!.charges, contractSettlementAmount: last.amount } : {}),
    priorEvents: state.actual.map(receipt => receipt.reference), amounts, amount: last.amount,
    remainingPrincipal: payment.outstandingPrincipal, remainingInterest: payment.unpaidOrdinaryInterest,
    ...(payment.dueInterest !== undefined ? { remainingDueInterest: payment.dueInterest } : {}),
    appliedRatePct: payment.appliedRatePct, matchedSlabLabel: payment.matchedSlabLabel };
  return { ...details, quoteHash: digest(details), closes, state };
}

export async function readForeclosureForApproval(tx: Tx, actor: NidhiPolicyActor, subject: string, raw: unknown) {
  const input = loanV2PaymentInput.parse(raw);
  if (input.loanId !== subject || input.operation !== 'FORECLOSURE') throw new Error('NIDHI_LOAN_V2_PAYMENT_STALE');
  const { amount, quoteHash, state, control } = await paymentQuote(tx, actor, input);
  return { amount, quoteHash, control, reference: state.loan.loanCode };
}

function receiptDraft(quote: { loanId: string; sourceRef: string; sequence: number; businessDate: string; amounts: Record<string, string>; quoteHash: string }, settlementLineId: string, input: QuoteInput) {
  const accepted = digest([quote.quoteHash, input.operation, input.amount === undefined ? null : new DepositDecimal(input.amount).toFixed(2)]);
  return { kind: receiptKind, subjectRef: quote.loanId, sourceRef: quote.sourceRef, sequence: quote.sequence,
    businessDate: quote.businessDate, components: quote.amounts, loanV2QuoteHash: accepted, settlementLineId };
}

export function quoteV2LoanPayment(actor: NidhiPolicyActor, matrix: NidhiPostingMatrix, input: unknown, bankLine?: string, reviewRequestId?: string) {
  const parsed = loanV2PaymentInput.parse(input);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    const { state, ...quote } = await paymentQuote(tx, actor, parsed);
    if (reviewRequestId) await enforceClosureControl(tx, actor, quote.control, quote.quoteHash, { requestId: reviewRequestId });
    if (!bankLine) return { ...quote, decisionRef: null };
    const line = await tx.bankStatementLine.findFirst({
      where: { id: bankLine, reference: { not: null, notIn: [''] }, status: 'unmatched', matchedJournalLineId: null, debit: 0,
        OR: [{ valueDate: state.date }, { valueDate: null, postingDate: state.date }],
        credit: quote.amount, statement: { statementFrom: { lte: state.date }, statementTo: { gte: state.date },
          bankAccount: { ...toScope(actor), isActive: true, ledgerAccount: { code: matrix.accounts.bank_account } } } },
      select: { id: true },
    });
    if (!line) throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
    const approvedMatrix = await resolveV2LoanReceiptMatrix(tx, actor, matrix);
    return { ...quote, decisionRef: nidhiPostingIntentRef(actor, approvedMatrix, receiptDraft(quote, line.id, parsed)) };
  }, closureTransactionOptions);
}

async function reviewedServicing(tx: Tx, actor: NidhiPolicyActor, command: 'repayLoan' | 'correctFinancialEvent', loanId: string, valueDate: string) {
  const evaluation = await evaluateStatutoryComplianceInTx(tx, actor, {
    command, subjectRef: loanId, stage: 'EXECUTE', existingObligation: true,
    targetKind: command === 'repayLoan' ? 'loanV2BankPayment' : 'loanV2BankReturn',
    targetPayload: { loanId, valueDate },
  });
  const covered = new Set(evaluation.clauseResults.map(result => result.clauseCode));
  if (evaluation.overallDisposition !== 'ALLOW' || STARTER_STATUTORY_CLAUSES
    .some(clause => clause.commands.includes(command) && !covered.has(clause.clauseCode))) {
    throw new Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
  }
  return evaluation;
}

export function executeV2LoanPayment(actor: NidhiPolicyActor, matrix: NidhiPostingMatrix, raw: unknown) {
  const input = loanV2PaymentExecutionInput.parse(raw);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'check');
    const scope = toScope(actor);
    const approvedMatrix = await resolveV2LoanReceiptMatrix(tx, actor, matrix);
    const prior = await tx.nidhiFinancialEvent.findFirst({
      where: { ...scope, subjectRef: input.quote.loanId, kind: receiptKind, sourceRef: sourceRef(actor, input.quote) },
    });
    if (prior) {
      const draft = receiptDraft({ ...input.quote, sourceRef: prior.sourceRef, sequence: prior.sequence, amounts: getV2LoanReceiptAmounts(prior.allocation),
        quoteHash: input.expectedQuoteHash }, input.settlementLineId, input.quote);
      if (prior.policyDecisionId !== input.decisionId || prior.bankEvidenceId !== input.settlementLineId) throw new Error('NIDHI_LOAN_V2_PAYMENT_CONFLICT');
      // The shared ledger checks the complete immutable request digest on replay.
      const { event, replayed } = await postNidhiSandboxEventInTx(tx, actor, approvedMatrix, { ...draft, decisionId: input.decisionId }, { allowV2LoanOperation: true });
      return { loanId: input.quote.loanId, eventId: event.id, replayed };
    }
    const quote = await paymentQuote(tx, actor, input.quote);
    if (input.expectedQuoteHash !== quote.quoteHash) throw new Error('NIDHI_LOAN_V2_PAYMENT_STALE');
    await enforceClosureControl(tx, actor, quote.control, quote.quoteHash, { decisionId: input.decisionId });
    const evaluation = await reviewedServicing(tx, actor, 'repayLoan', input.quote.loanId, input.quote.businessDate);
    const { event } = await postNidhiSandboxEventInTx(tx, actor, approvedMatrix, {
      ...receiptDraft(quote, input.settlementLineId, input.quote), decisionId: input.decisionId,
    }, { allowV2LoanOperation: true });
    const { loan, secured } = quote.state;
    const early = quote.businessDate < quote.state.dueDates.dates.at(-1)!;
    await tx.loan.update({ where: { id: loan.id, ...scope }, data: {
      outstandingPrincipal: quote.remainingPrincipal, totalCollected: loan.totalCollected.plus(quote.amount),
      ...(quote.closes ? { status: 'closed', closureType: early ? 'foreclosed' : 'matured', closedAt: new Date() } : {}),
      ...(quote.closes && early ? { foreclosureAmount: quote.amount, foreclosureById: actor.userId } : {}),
    } });
    if (quote.closes) await tx.nidhiSecuredLoan.update({
      where: { id: secured.id, ...scope }, data: { closureEventId: event.id },
    });
    await persistEvaluationSnapshotInTx(tx, {
      actor, evaluation, policyDecisionId: input.decisionId, financialEventId: event.id, payloadHash: quote.quoteHash,
      stage: 'EXECUTE', subjectRef: loan.id, checkerId: actor.userId,
    });
    await tx.auditLog.create({ data: {
      tenantId: actor.tenantId, userId: actor.userId, action:
        quote.closes && early ? 'NIDHI_LOAN_FORECLOSURE_SETTLED' : 'nidhi_v2_loan_repayment_posted',
      entityType: 'loan', entityId: loan.id,
      newValue: JSON.stringify({ eventId: event.id, quoteHash: quote.quoteHash, control: quote.control, policyPreview: quote.policyPreview, ...quote.amounts }),
    } });
    return { loanId: loan.id, eventId: event.id, replayed: false };
  }, closureTransactionOptions);
}

function returnDraft(actor: NidhiPolicyActor, input: ReturnInput) {
  return { sourceRef: `loan-v2-return-${digest([toScope(actor), input.loanId, input.receiptEventId])}`, sequence: 1,
    businessDate: input.businessDate, settlementLineId: input.settlementLineId, originalId: input.receiptEventId, loanV2Return: true as const };
}

async function validateV2Return(tx: Tx, actor: NidhiPolicyActor, input: ReturnInput) {
  const state = await readV2LoanServicingPositionInTx(tx, actor, input);
  const latest = state.actual.at(-1);
  if (!latest || !state.economy.operativeReceipts.some(receipt => receipt.id === latest.reference) || latest.reference !== input.receiptEventId || latest.valueDate !== input.businessDate) {
    throw new Error('NIDHI_LOAN_V2_RETURN_REVIEW_REQUIRED');
  }
  const original = await tx.nidhiFinancialEvent.findFirst({
    where: { ...toScope(actor), id: latest.reference, kind: receiptKind, subjectRef: input.loanId },
    select: { bankEvidence: { select: { statement: { select: { bankAccountId: true } } } } },
  });
  if (!original?.bankEvidence || !await tx.bankStatementLine.findFirst({
    where: { id: input.settlementLineId, reference: { not: null, notIn: [''] }, status: 'unmatched', matchedJournalLineId: null,
      credit: 0, debit: latest.amount, OR: [{ valueDate: state.date }, { valueDate: null, postingDate: state.date }],
      statement: { bankAccountId: original.bankEvidence.statement.bankAccountId,
        statementFrom: { lte: state.date }, statementTo: { gte: state.date }, bankAccount: { ...toScope(actor), isActive: true } } },
    select: { id: true },
  })) throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
  return { loan: state.loan, latest, draft: returnDraft(actor, input) };
}

export function quoteV2LoanReturn(actor: NidhiPolicyActor, raw: unknown) {
  const input = loanV2ReturnInput.parse(raw);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    const { latest, draft } = await validateV2Return(tx, actor, input);
    return { loanId: input.loanId, ...latest, decisionRef: nidhiReversalIntentRef(actor, draft) };
  });
}

export function executeV2LoanReturn(actor: NidhiPolicyActor, raw: unknown, decisionId: string) {
  const input = loanV2ReturnInput.parse(raw);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'check');
    const scope = toScope(actor);
    const draft = returnDraft(actor, input);
    const prior = await tx.nidhiFinancialEvent.findFirst({
      where: { ...scope, reversesEventId: input.receiptEventId, kind: 'reversal', subjectRef: input.loanId },
    });
    if (prior) {
      if (prior.policyDecisionId !== decisionId) throw new Error('NIDHI_LOAN_V2_PAYMENT_CONFLICT');
      const { event } = await reverseNidhiSandboxEventInTx(tx, actor, { ...draft, decisionId }, { allowV2LoanReceiptReturn: true });
      return { loanId: input.loanId, eventId: event.id, replayed: true };
    }
    const { loan, latest } = await validateV2Return(tx, actor, input);
    const evaluation = await reviewedServicing(tx, actor, 'correctFinancialEvent', input.loanId, input.businessDate);
    const { event } = await reverseNidhiSandboxEventInTx(tx, actor, { ...draft, decisionId }, { allowV2LoanReceiptReturn: true });
    await tx.loan.update({ where: { id: input.loanId, ...scope }, data: {
      outstandingPrincipal: loan.outstandingPrincipal!.plus(latest.principal), totalCollected: loan.totalCollected.minus(latest.amount),
    } });
    await persistEvaluationSnapshotInTx(tx, {
      actor, evaluation, policyDecisionId: decisionId, financialEventId: event.id, payloadHash: event.requestHash,
      stage: 'EXECUTE', subjectRef: input.loanId, checkerId: actor.userId,
    });
    await tx.auditLog.create({ data: { tenantId: actor.tenantId, userId: actor.userId, action: 'nidhi_v2_loan_repayment_returned',
      entityType: 'loan', entityId: input.loanId, newValue: JSON.stringify({ eventId: event.id, reversedEventId: input.receiptEventId }) } });
    return { loanId: input.loanId, eventId: event.id, replayed: false };
  });
}
