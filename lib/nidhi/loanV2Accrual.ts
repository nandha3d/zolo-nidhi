import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  lockSandboxLedger,
  openSandboxLedgerPeriod,
  postNidhiSandboxEventInTx,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { DepositDecimal } from './deposits/terms';
import { readV2LoanContract } from './loanV2Contract';
import { simulateNidhiLoanServicingFromEvents } from './lendingServicingPreview';
import type { NidhiPolicyActor } from './policyStore';

type Tx = Prisma.TransactionClient;

export type LoanV2AccrualStatus = 'ACCRUED' | 'SUSPENDED' | 'REVERSED' | 'HELD';
export type LoanV2RecognitionBasis = 'ACCRUAL_RECEIVABLE' | 'DIRECT_INCOME';

export interface LoanV2AccrualDeltaInput {
  loanId: string;
  cutoffDate: string;
  periodStart: string;
  periodEnd: string;
  basis: LoanV2RecognitionBasis;
  sequence: number;
  cumulativeEligibleInterest: string;
  previouslyRecognizedInterest: string;
  isPeriodOpen: boolean;
  isNpaSuspended: boolean;
  hasUnresolvedAdvanceInterest?: boolean;
  hasUnresolvedDifference?: boolean;
  allowNegativeReversal?: boolean;
}

export interface LoanV2AccrualDeltaPlan {
  loanId: string;
  cutoffDate: string;
  periodStart: string;
  periodEnd: string;
  basis: LoanV2RecognitionBasis;
  sequence: number;
  cumulativeEligible: string;
  previouslyRecognized: string;
  deltaAmount: string;
  direction: 'ACCRUE' | 'REVERSE' | 'NONE';
  status: LoanV2AccrualStatus;
  holdReason: string | null;
  postingRequired: boolean;
  traceDigest: string;
}

/**
 * Pure Phase 3 loan interest accrual delta calculator.
 * Enforces: delta = cumulativeEligible - previouslyRecognized.
 * Never mixes accrual-receivable and direct-income recognition on the same loan.
 * Holds unresolved differences, advance interest, closed-period adjustments,
 * and NPA-suspended income instead of posting speculative journals.
 */
export function computeLoanV2AccrualDelta(input: LoanV2AccrualDeltaInput): LoanV2AccrualDeltaPlan {
  const cumulative = new DepositDecimal(input.cumulativeEligibleInterest).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);
  const previous = new DepositDecimal(input.previouslyRecognizedInterest).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);
  const rawDelta = cumulative.minus(previous).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);
  const traceDigest = createHash('sha256')
    .update(
      JSON.stringify({
        loanId: input.loanId,
        cutoffDate: input.cutoffDate,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        basis: input.basis,
        sequence: input.sequence,
        cumulative: cumulative.toFixed(2),
        previous: previous.toFixed(2),
      }),
    )
    .digest('hex');

  const base = {
    loanId: input.loanId,
    cutoffDate: input.cutoffDate,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    basis: input.basis,
    sequence: input.sequence,
    cumulativeEligible: cumulative.toFixed(2),
    previouslyRecognized: previous.toFixed(2),
    traceDigest,
  };

  if (input.basis !== 'ACCRUAL_RECEIVABLE') {
    return {
      ...base,
      deltaAmount: '0.00',
      direction: 'NONE',
      status: 'HELD',
      holdReason: 'DIRECT_INCOME_BASIS_NO_ACCRUAL_POSTING',
      postingRequired: false,
    };
  }
  if (input.hasUnresolvedDifference) {
    return {
      ...base,
      deltaAmount: rawDelta.toFixed(2),
      direction: 'NONE',
      status: 'HELD',
      holdReason: 'UNRESOLVED_RECONCILIATION_DIFFERENCE',
      postingRequired: false,
    };
  }
  if (input.hasUnresolvedAdvanceInterest) {
    return {
      ...base,
      deltaAmount: rawDelta.toFixed(2),
      direction: 'NONE',
      status: 'HELD',
      holdReason: 'UNRESOLVED_ADVANCE_INTEREST_TREATMENT',
      postingRequired: false,
    };
  }
  if (!input.isPeriodOpen) {
    return {
      ...base,
      deltaAmount: rawDelta.toFixed(2),
      direction: 'NONE',
      status: 'HELD',
      holdReason: 'CLOSED_PERIOD_REQUIRES_APPROVED_ADJUSTMENT',
      postingRequired: false,
    };
  }
  if (input.isNpaSuspended && rawDelta.gt(0)) {
    return {
      ...base,
      deltaAmount: '0.00',
      direction: 'NONE',
      status: 'SUSPENDED',
      holdReason: 'NPA_INCOME_SUSPENDED',
      postingRequired: false,
    };
  }
  if (rawDelta.isZero()) {
    return {
      ...base,
      deltaAmount: '0.00',
      direction: 'NONE',
      status: 'ACCRUED',
      holdReason: null,
      postingRequired: false,
    };
  }
  if (rawDelta.lt(0)) {
    if (!input.allowNegativeReversal) {
      return {
        ...base,
        deltaAmount: rawDelta.toFixed(2),
        direction: 'NONE',
        status: 'HELD',
        holdReason: 'NEGATIVE_ACCRUAL_DELTA_REQUIRES_APPROVAL',
        postingRequired: false,
      };
    }
    return {
      ...base,
      deltaAmount: rawDelta.abs().toFixed(2),
      direction: 'REVERSE',
      status: 'REVERSED',
      holdReason: null,
      postingRequired: true,
    };
  }
  return {
    ...base,
    deltaAmount: rawDelta.toFixed(2),
    direction: 'ACCRUE',
    status: 'ACCRUED',
    holdReason: null,
    postingRequired: true,
  };
}

/**
 * Pure accrual-basis receipt income split.
 * Given a payment applying `interestApplied` under `ACCRUAL_RECEIVABLE`,
 * clears previously accrued receivable first (`receivableCleared`), computes
 * any missing same-day accrual (`accrualCatchUp`), and guarantees zero
 * incremental receipt income (`receiptInterestIncome === '0.00'`) once
 * accrued. For example: ₹11,000 receipt = ₹10,000 principal + ₹1,000 already
 * accrued -> credits receivables ₹11,000 total, receipt income ₹0.00.
 */
export function computeAccrualReceiptRecognition(input: {
  principalApplied: string;
  interestApplied: string;
  alreadyAccruedReceivable: string;
  basis: LoanV2RecognitionBasis;
}) {
  const principal = new DepositDecimal(input.principalApplied).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);
  const interest = new DepositDecimal(input.interestApplied).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);
  const accruedBalance = new DepositDecimal(input.alreadyAccruedReceivable).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);

  if (principal.lt(0) || interest.lt(0) || accruedBalance.lt(0)) {
    throw new Error('NIDHI_LOAN_ACCRUAL_NEGATIVE_INPUT');
  }

  if (input.basis === 'DIRECT_INCOME') {
    return {
      basis: input.basis,
      principalReceivableCredit: principal.toFixed(2),
      accrualCatchUpBeforeReceipt: '0.00',
      interestReceivableCredit: '0.00',
      receiptInterestIncomeCredit: interest.toFixed(2),
      totalReceivableCredits: principal.toFixed(2),
      grossReceiptDebit: principal.plus(interest).toFixed(2),
    };
  }

  const catchUp = DepositDecimal.max(0, interest.minus(accruedBalance));
  return {
    basis: input.basis,
    principalReceivableCredit: principal.toFixed(2),
    accrualCatchUpBeforeReceipt: catchUp.toFixed(2),
    interestReceivableCredit: interest.toFixed(2),
    receiptInterestIncomeCredit: '0.00',
    totalReceivableCredits: principal.plus(interest).toFixed(2),
    grossReceiptDebit: principal.plus(interest).toFixed(2),
  };
}

/**
 * Pure helper deriving cumulative eligible interest from a signed V2 contract
 * (including multi-tranche disbursements and effective receipts) up to `throughDate`.
 */
export function deriveSignedLoanCumulativeEligibleInterest(input: {
  signed: ReturnType<typeof readV2LoanContract>;
  throughDate: string;
  receipts: ReadonlyArray<{ reference: string; valueDate: string; amount: string }>;
  disbursements?: ReadonlyArray<{ reference: string; valueDate: string; amount: string }>;
  revisedDates?: readonly string[];
  openingUnpaidInterest?: string;
}) {
  const position = simulateNidhiLoanServicingFromEvents(
    input.signed.projection,
    input.signed.contract.allocationOrder,
    {
      accrualConvention: input.signed.contract.terms.servicing!.accrualConvention,
      through: input.throughDate,
      receipts: input.receipts,
      revisedDates: input.revisedDates,
      ...(input.disbursements && input.disbursements.length > 0 ? { disbursements: input.disbursements } : {}),
    },
    input.openingUnpaidInterest,
  );
  return {
    cumulativeEarnedInterest: position.earnedOrdinaryInterest,
    unpaidOrdinaryInterest: position.unpaidOrdinaryInterest,
    outstandingPrincipal: position.outstandingPrincipal,
    position,
  };
}

/**
 * Transactional Phase 3 loan interest accrual poster.
 * Uses `@ledger-tracer`'s `NidhiLoanInterestAccrual` model + `loan_v2_interest_accrued`
 * / `loan_v2_interest_accrual_reversal` posting rules.
 * Idempotent on `(tenantId, appType, loanId, cutoffDate, basis, sequence)`.
 */
export async function postLoanV2InterestAccrualInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: LoanV2AccrualDeltaInput & {
    decisionId: string;
    sourceRef: string;
    calculationTrace: Prisma.InputJsonValue;
    supersedesEventId?: string | null;
  },
) {
  await lockSandboxLedger(tx, actor, 'check');
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const cutoffDt = sandboxLedgerBusinessDay(input.cutoffDate);
  const periodStartDt = sandboxLedgerBusinessDay(input.periodStart);
  const periodEndDt = sandboxLedgerBusinessDay(input.periodEnd);

  const existing = await tx.nidhiLoanInterestAccrual.findUnique({
    where: {
      tenantId_appType_loanId_cutoffDate_basis_sequence: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        loanId: input.loanId,
        cutoffDate: cutoffDt,
        basis: input.basis,
        sequence: input.sequence,
      },
    },
  });
  if (existing) {
    return { accrual: existing, replayed: true as const, held: existing.status === 'HELD' || existing.status === 'SUSPENDED' };
  }

  const plan = computeLoanV2AccrualDelta(input);
  if (!plan.postingRequired) {
    const record = await tx.nidhiLoanInterestAccrual.create({
      data: {
        ...scope,
        loanId: input.loanId,
        cutoffDate: cutoffDt,
        periodStart: periodStartDt,
        periodEnd: periodEndDt,
        basis: input.basis,
        sequence: input.sequence,
        cumulativeEligible: plan.cumulativeEligible,
        previouslyRecognized: plan.previouslyRecognized,
        deltaAmount: plan.deltaAmount,
        calculationTraceJson: input.calculationTrace,
        supersedesEventId: input.supersedesEventId ?? null,
        status: plan.status,
      },
    });
    return { accrual: record, replayed: false as const, held: plan.status !== 'ACCRUED', holdReason: plan.holdReason };
  }

  await openSandboxLedgerPeriod(tx, actor, cutoffDt);
  const eventKind =
    plan.direction === 'REVERSE' ? 'loan_v2_interest_accrual_reversal' : 'loan_v2_interest_accrued';
  const { event } = await postNidhiSandboxEventInTx(
    tx,
    actor,
    matrix,
    {
      kind: eventKind,
      subjectRef: input.loanId,
      sourceRef: input.sourceRef,
      sequence: input.sequence,
      businessDate: input.cutoffDate,
      decisionId: input.decisionId,
      components: { interest: plan.deltaAmount },
    },
    { allowV2LoanOperation: true },
  );

  const accrual = await tx.nidhiLoanInterestAccrual.create({
    data: {
      ...scope,
      loanId: input.loanId,
      cutoffDate: cutoffDt,
      periodStart: periodStartDt,
      periodEnd: periodEndDt,
      basis: input.basis,
      sequence: input.sequence,
      cumulativeEligible: plan.cumulativeEligible,
      previouslyRecognized: plan.previouslyRecognized,
      deltaAmount: plan.direction === 'REVERSE' ? `-${plan.deltaAmount}` : plan.deltaAmount,
      calculationTraceJson: input.calculationTrace,
      eventId: event.id,
      supersedesEventId: input.supersedesEventId ?? null,
      status: plan.status,
    },
  });
  return { accrual, eventId: event.id, replayed: false as const, held: false as const, holdReason: null };
}
