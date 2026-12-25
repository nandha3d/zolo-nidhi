import { z } from 'zod';
import { nidhiMoney, nidhiReference } from './approvalIntent';
import { depositCalendarDay } from './deposits/calculation';
import { anchoredCalendarMonth } from './deposits/calculationV2';
import { DepositDecimal, depositRate } from './deposits/terms';
import { calculateNidhiLoanV2Schedule, nidhiLoanV2AllocationOrder } from './lendingCalculationV2';

const receiptItemSchema = z.object({
  reference: nidhiReference,
  valueDate: z.iso.date(),
  amount: nidhiMoney,
}).strict();

export const loanServicingPreviewInput = z.object({
  accrualConvention: z.literal('PRORATE_ANCHORED_EQUAL_MONTH_PERIOD'),
  through: z.iso.date(),
  receipts: z.array(receiptItemSchema).max(2049),
}).strict();

type LoanSchedule = ReturnType<typeof calculateNidhiLoanV2Schedule>;
type AllocationOrder = z.output<typeof nidhiLoanV2AllocationOrder>;
type ServicingReceipt = z.output<typeof receiptItemSchema>;

/**
 * Internal authoritative servicing reducer supporting arbitrarily long
 * keyset-paged receipt histories without dropping HTTP preview payload limits.
 */
export function simulateNidhiLoanServicingFromEvents(
  quote: LoanSchedule,
  rawOrder: AllocationOrder,
  input: {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD';
    through: string;
    receipts: readonly ServicingReceipt[];
  },
  openingUnpaidInterest?: string,
) {
  return runLoanServicingReducer(quote, rawOrder, input, openingUnpaidInterest);
}

/** Simulate ordinary earned interest and actual principal changes. No fee, tax or payment authority. */
export function simulateNidhiLoanServicing(
  quote: LoanSchedule,
  rawOrder: AllocationOrder,
  raw: z.input<typeof loanServicingPreviewInput>,
  openingUnpaidInterest?: string,
) {
  const input = loanServicingPreviewInput.parse(raw);
  return runLoanServicingReducer(quote, rawOrder, input, openingUnpaidInterest);
}

function runLoanServicingReducer(
  quote: LoanSchedule,
  rawOrder: AllocationOrder,
  input: {
    accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD';
    through: string;
    receipts: readonly ServicingReceipt[];
  },
  openingUnpaidInterest?: string,
) {
  const allocationOrder = nidhiLoanV2AllocationOrder.parse(rawOrder);
  const anchor = depositCalendarDay(quote.startDate).getTime();
  const through = depositCalendarDay(input.through).getTime();
  const maturity = depositCalendarDay(quote.schedule.at(-1)!.dueDate).getTime();
  if (through < anchor || (through > maturity && quote.terms.servicing?.afterMaturity !== 'STOP_AT_MATURITY')) {
    throw new Error('NIDHI_LOAN_SERVICING_CUTOFF_UNSUPPORTED');
  }
  const rate = new DepositDecimal(depositRate.parse(quote.annualRatePct)).div(1200);
  const rounding = quote.terms.rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN;
  const roundMoney = (amount: InstanceType<typeof DepositDecimal>) => amount.toDecimalPlaces(2, rounding);
  const monthsPerInstalment = quote.tenureMonths / quote.schedule.length;
  const liveTerms = quote.terms.servicing;
  let principal = new DepositDecimal(quote.principal);
  let earned = new DepositDecimal(openingUnpaidInterest === undefined ? 0 : nidhiMoney.parse(openingUnpaidInterest));
  let earnedAtLastDue = earned;
  let interestReceived = new DepositDecimal(0);
  let unappliedReceipts = new DepositDecimal(0);
  let cursor = anchor;
  let interval = 0;
  let intervalStart = anchor;
  const earnedAtDue: Array<{ dueDate: string; ordinaryInterest: string }> = [];
  const dueDates = quote.schedule.map(row => depositCalendarDay(row.dueDate).getTime());
  const accrualBoundaries = liveTerms ? Array.from({ length: quote.tenureMonths }, (_, index) =>
    depositCalendarDay(anchoredCalendarMonth(quote.startDate, index + 1, quote.terms.monthEnd)).getTime(),
  ) : dueDates;
  const accrue = (valueDate: number) => {
    const cutoff = Math.min(valueDate, maturity);
    while (cursor < cutoff) {
      const intervalEnd = accrualBoundaries[interval];
      const until = Math.min(cutoff, intervalEnd);
      earned = earned.plus(principal.times(rate).times(liveTerms ? 1 : monthsPerInstalment)
        .times(until - cursor).div(intervalEnd - intervalStart));
      cursor = until;
      if (cursor === intervalEnd) {
        intervalStart = intervalEnd;
        interval++;
        if (liveTerms && interval % monthsPerInstalment === 0) {
          earned = earnedAtLastDue.plus(roundMoney(earned.minus(earnedAtLastDue)));
          earnedAtLastDue = earned;
          earnedAtDue.push({ dueDate: quote.schedule[earnedAtDue.length].dueDate, ordinaryInterest: earned.toFixed(2) });
        }
      }
    }
  };

  const seen = new Set<string>();
  let latestValueDate = anchor;
  const receipts = input.receipts.map(receipt => {
    const date = depositCalendarDay(receipt.valueDate).getTime();
    let remaining = new DepositDecimal(receipt.amount);
    if (seen.has(receipt.reference) || date < latestValueDate || date > through || !remaining.gt(0)) {
      throw new Error('NIDHI_LOAN_SYNTHETIC_RECEIPT_INVALID');
    }
    seen.add(receipt.reference);
    latestValueDate = date;
    accrue(date);
    let interestApplied = new DepositDecimal(0);
    let principalApplied = new DepositDecimal(0);
    for (const component of allocationOrder) {
      if (component === 'INTEREST') {
        interestApplied = DepositDecimal.min(remaining, roundMoney(earned).minus(interestReceived));
        interestReceived = interestReceived.plus(interestApplied);
        remaining = remaining.minus(interestApplied);
      }
      if (component === 'PRINCIPAL') {
        principalApplied = DepositDecimal.min(remaining, principal);
        principal = principal.minus(principalApplied);
        remaining = remaining.minus(principalApplied);
      }
    }
    unappliedReceipts = unappliedReceipts.plus(remaining);
    return { ...receipt, principalApplied: principalApplied.toFixed(2), interestApplied: interestApplied.toFixed(2),
      ...(liveTerms ? { earnedAtReceipt: roundMoney(earned).toFixed(2) } : {}),
      unappliedAmount: remaining.toFixed(2) };
  });
  accrue(through);
  const unpaidInterest = roundMoney(earned).minus(interestReceived);
  return {
    through: input.through, accrualConvention: input.accrualConvention, allocationOrder, receipts,
    outstandingPrincipal: principal.toFixed(2), earnedOrdinaryInterest: roundMoney(earned).toFixed(2),
    unpaidOrdinaryInterest: unpaidInterest.toFixed(2), unappliedReceipts: unappliedReceipts.toFixed(2),
    principalAndEarnedInterest: principal.plus(unpaidInterest).toFixed(2),
    ...(liveTerms ? { earnedAtDue } : {}),
    fees: null, taxes: null, authorizedPayoff: null, quoteOnly: true as const,
  };
}

export function deriveSignedLoanDaysPastDue(quote: LoanSchedule, position: ReturnType<typeof simulateNidhiLoanServicing>, revisedDates?: string[]) {
  if (!quote.terms.servicing || !position.earnedAtDue) throw new Error('NIDHI_LOAN_V2_SERVICING_REVIEW_REQUIRED');
  if (new DepositDecimal(position.principalAndEarnedInterest).isZero()) return 0;
  const principalPaid = new DepositDecimal(quote.principal).minus(position.outstandingPrincipal);
  const interestPaid = new DepositDecimal(position.earnedOrdinaryInterest).minus(position.unpaidOrdinaryInterest);
  let principalDue = new DepositDecimal(0);
  for (const [index, checkpoint] of position.earnedAtDue.entries()) {
    const dueDate = revisedDates?.[index] ?? checkpoint.dueDate;
    if (dueDate >= position.through) break;
    principalDue = principalDue.plus(quote.schedule[index].principalComponent);
    if (principalPaid.lt(principalDue) || interestPaid.lt(checkpoint.ordinaryInterest)) {
      return (depositCalendarDay(position.through).getTime() - depositCalendarDay(dueDate).getTime()) / 86_400_000;
    }
  }
  return 0;
}
