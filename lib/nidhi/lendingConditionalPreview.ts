import { z } from 'zod';
import { nidhiMoney } from './approvalIntent';
import { depositCalendarDay } from './deposits/calculation';
import { anchoredCalendarMonth } from './deposits/calculationV2';
import { DepositDecimal } from './deposits/terms';
import { calculateNidhiLoanV2Schedule, type NidhiLoanCalculationV2Input, type NidhiLoanCalculationV2Terms } from './lendingCalculationV2';
import { loanServicingPreviewInput, simulateNidhiLoanServicing } from './lendingServicingPreview';

export const conditionalLoanPreviewInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ACTUAL_365_EMI'), finalStub: z.enum(['REJECT', 'ACTUAL_DAYS']),
    maxFinalPaymentDifference: nidhiMoney }).strict(),
  z.object({ kind: z.literal('INTEREST_ONLY') }).strict(),
  z.object({ kind: z.literal('BULLET') }).strict(),
  z.object({ kind: z.literal('PART_PAYMENT'), method: z.enum(['REDUCE_INSTALMENT', 'REDUCE_TENURE']),
    servicing: loanServicingPreviewInput }).strict(),
]);

type Decimal = InstanceType<typeof DepositDecimal>;
type PreviewInput = z.output<typeof conditionalLoanPreviewInput>;
type LoanSchedule = ReturnType<typeof calculateNidhiLoanV2Schedule>;
type AllocationOrder = Parameters<typeof simulateNidhiLoanServicing>[1];
type Period = { dueDate: string; rate: Decimal };

const dayMilliseconds = 86_400_000;
const monthsPerPayment = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUALLY: 12 } as const;

function interestRounder(rounding: NidhiLoanCalculationV2Terms['rounding']) {
  const mode = rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN;
  return (amount: Decimal) => amount.toDecimalPlaces(2, mode);
}

function scheduleRow(index: number, dueDate: string, opening: Decimal, principal: Decimal, interest: Decimal) {
  return {
    instalmentNo: index + 1, dueDate, openingPrincipal: opening.toFixed(2),
    principalComponent: principal.toFixed(2), interestComponent: interest.toFixed(2),
    totalDue: principal.plus(interest).toFixed(2), closingPrincipal: opening.minus(principal).toFixed(2),
  };
}

function summarize(schedule: ReturnType<typeof scheduleRow>[], principal: Decimal) {
  const totalPrincipal = schedule.reduce((total, row) => total.plus(row.principalComponent), new DepositDecimal(0));
  const totalInterest = schedule.reduce((total, row) => total.plus(row.interestComponent), new DepositDecimal(0));
  if (!totalPrincipal.eq(principal) || schedule.at(-1)?.closingPrincipal !== '0.00') {
    throw new Error('NIDHI_LOAN_SCHEDULE_RECONCILIATION_REQUIRED');
  }
  return {
    schedule, totalPrincipal: totalPrincipal.toFixed(2), totalInterest: totalInterest.toFixed(2),
    totalPayable: totalPrincipal.plus(totalInterest).toFixed(2),
  };
}

/** Find the lowest whole-paise EMI that retires principal by the final due date. */
function solveUnevenEmi(principal: Decimal, periods: Period[], round: (amount: Decimal) => Decimal) {
  let low = new DepositDecimal(1);
  let high = principal.plus(round(principal.times(periods[0].rate))).times(100);
  // Money input has at most 18 significant digits in paise. 64 halvings also
  // cover interest on the first period at the maximum accepted rate and cadence.
  for (let iteration = 0; low.lt(high) && iteration < 64; iteration++) {
    const mid = low.plus(high).div(2).floor();
    const payment = mid.div(100);
    let opening = principal;
    for (const period of periods) {
      const repaid = payment.minus(round(opening.times(period.rate)));
      if (!repaid.gt(0)) break;
      opening = opening.minus(repaid);
      if (opening.lte(0)) break;
    }
    if (opening.lte(0)) high = mid;
    else low = mid.plus(1);
  }
  if (!low.eq(high)) throw new Error('NIDHI_LOAN_REPAYMENT_ROUNDING_UNSUPPORTED');
  return low.div(100);
}

function calculateConditionalSchedule(
  terms: NidhiLoanCalculationV2Terms, loan: NidhiLoanCalculationV2Input, preview: Exclude<PreviewInput, { kind: 'PART_PAYMENT' }>,
) {
  const principal = new DepositDecimal(loan.principal);
  if (!principal.gt(0)) throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
  const rate = new DepositDecimal(loan.annualRatePct).div(100);
  const interval = monthsPerPayment[terms.repaymentFrequency];
  const actual = preview.kind === 'ACTUAL_365_EMI';
  const bullet = preview.kind === 'BULLET';
  if (!bullet && loan.tenureMonths % interval !== 0 && (!actual || preview.finalStub !== 'ACTUAL_DAYS')) {
    throw new Error('NIDHI_LOAN_REPAYMENT_STUB_UNSUPPORTED');
  }
  let previous = loan.startDate;
  const periods = Array.from({ length: bullet ? 1 : Math.ceil(loan.tenureMonths / interval) }, (_, index) => {
    const months = bullet ? loan.tenureMonths : Math.min((index + 1) * interval, loan.tenureMonths);
    const dueDate = anchoredCalendarMonth(loan.startDate, months, terms.monthEnd);
    const days = (depositCalendarDay(dueDate).getTime() - depositCalendarDay(previous).getTime()) / dayMilliseconds;
    previous = dueDate;
    return { dueDate, rate: actual ? rate.times(days).div(365) : rate.times(bullet ? months : interval).div(12) };
  });
  const round = interestRounder(terms.rounding);
  const instalment = actual ? solveUnevenEmi(principal, periods, round) : null;
  let opening = principal;
  const schedule = periods.map((period, index) => {
    const final = index === periods.length - 1;
    const interest = round(opening.times(period.rate));
    const repaid = final ? opening : instalment?.minus(interest) ?? new DepositDecimal(0);
    if (preview.kind === 'ACTUAL_365_EMI' && instalment && (!repaid.gt(0) || (!final && repaid.gte(opening)) ||
        (final && instalment.minus(repaid.plus(interest)).abs().gt(preview.maxFinalPaymentDifference)))) {
      throw new Error('NIDHI_LOAN_REPAYMENT_ROUNDING_UNSUPPORTED');
    }
    const row = scheduleRow(index, period.dueDate, opening, repaid, interest);
    opening = opening.minus(repaid);
    return row;
  });
  return { kind: preview.kind, interestAccrualBasis: actual ? 'ACTUAL_365' : 'EQUAL_MONTH',
    regularInstalment: instalment?.toFixed(2) ?? null, ...summarize(schedule, principal) };
}

/** Project a hypothetical excess payment at a signed due date. Past dues must be cleared. */
function calculatePartPaymentRecast(
  original: LoanSchedule, allocation: AllocationOrder, preview: Extract<PreviewInput, { kind: 'PART_PAYMENT' }>,
) {
  const cutoff = preview.servicing.through;
  const signedDueIndex = original.schedule.findIndex(row => row.dueDate === cutoff);
  const lastReceipt = preview.servicing.receipts.at(-1);
  if (!original.terms.servicing || original.regularEmi === null || signedDueIndex < 0 ||
      signedDueIndex === original.schedule.length - 1 || lastReceipt?.valueDate !== cutoff) {
    throw new Error('NIDHI_LOAN_PART_PAYMENT_RECAST_UNSUPPORTED');
  }
  const position = simulateNidhiLoanServicing(original, allocation, preview.servicing);
  const newPrincipal = new DepositDecimal(position.outstandingPrincipal);
  if (!newPrincipal.gt(0) || newPrincipal.gte(original.schedule[signedDueIndex].closingPrincipal) ||
      !new DepositDecimal(position.unpaidOrdinaryInterest).isZero() ||
      !new DepositDecimal(position.unappliedReceipts).isZero() ||
      !new DepositDecimal(position.receipts.at(-1)!.principalApplied).gt(0)) {
    throw new Error('NIDHI_LOAN_PART_PAYMENT_RECAST_UNSUPPORTED');
  }
  const future = original.schedule.slice(signedDueIndex + 1);
  const interval = monthsPerPayment[original.terms.repaymentFrequency];
  const periodRate = new DepositDecimal(original.annualRatePct).times(interval).div(1200);
  const round = interestRounder(original.terms.rounding);
  let schedule: ReturnType<typeof scheduleRow>[];
  let regularInstalment: string;
  if (preview.method === 'REDUCE_INSTALMENT') {
    const recast = calculateNidhiLoanV2Schedule(original.terms, {
      principal: newPrincipal.toFixed(2), annualRatePct: original.annualRatePct, startDate: cutoff,
      tenureMonths: future.length * interval,
    });
    schedule = recast.schedule.map((row, index) => ({
      ...row, instalmentNo: future[index].instalmentNo, dueDate: future[index].dueDate,
    }));
    regularInstalment = recast.regularEmi!;
  } else {
    const payment = new DepositDecimal(original.regularEmi);
    schedule = [];
    let opening = newPrincipal;
    for (const row of future) {
      const interest = round(opening.times(periodRate));
      const applied = DepositDecimal.min(opening, payment.minus(interest));
      if (!applied.gt(0)) throw new Error('NIDHI_LOAN_PART_PAYMENT_RECAST_UNSUPPORTED');
      schedule.push(scheduleRow(row.instalmentNo - 1, row.dueDate, opening, applied, interest));
      opening = opening.minus(applied);
      if (opening.isZero()) break;
    }
    regularInstalment = original.regularEmi;
  }
  const shortened = schedule.length < future.length;
  if (preview.method === 'REDUCE_TENURE' ? !shortened :
      new DepositDecimal(schedule[0].totalDue).gte(future[0].totalDue) ||
      new DepositDecimal(regularInstalment).gte(original.regularEmi)) {
    throw new Error('NIDHI_LOAN_PART_PAYMENT_RECAST_UNSUPPORTED');
  }
  return {
    kind: preview.kind, method: preview.method, cutoff, position, regularInstalment, ...summarize(schedule, newPrincipal),
  };
}

/** Sandbox comparison only. The persisted scheme and executable contract schema never accept these variants. */
export function previewConditionalLoanSchedule(
  terms: NidhiLoanCalculationV2Terms, loan: NidhiLoanCalculationV2Input, allocation: AllocationOrder, preview: PreviewInput,
) {
  const candidate = preview.kind === 'PART_PAYMENT'
    ? calculatePartPaymentRecast(calculateNidhiLoanV2Schedule(terms, loan), allocation, preview)
    : calculateConditionalSchedule(terms, loan, preview);
  return { ...candidate, quoteOnly: true as const, liveExecutionAllowed: false as const };
}
