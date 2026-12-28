import { z } from 'zod';
import { nidhiMoney, nidhiReference } from './approvalIntent';
import { depositCalendarDay } from './deposits/calculation';
import { anchoredCalendarMonth } from './deposits/calculationV2';
import { DepositDecimal, depositRate } from './deposits/terms';
import { actual365PercentDivisor, calendarDayMs, calendarLoanPeriods, calculateNidhiLoanV2Schedule, loanAccrualConvention, nidhiLoanV2AllocationOrder } from './lendingCalculationV2';
import { resolveEffectiveLoanSlabRate } from './loanRateSlabs';

const receiptItemSchema = z.object({
  reference: nidhiReference,
  valueDate: z.iso.date(),
  amount: nidhiMoney,
}).strict();

export const loanServicingPreviewInput = z.object({
  accrualConvention: loanAccrualConvention,
  through: z.iso.date(),
  receipts: z.array(receiptItemSchema).max(2049),
}).strict();

type LoanSchedule = ReturnType<typeof calculateNidhiLoanV2Schedule>;
type AllocationOrder = z.output<typeof nidhiLoanV2AllocationOrder>;
type ServicingReceipt = z.output<typeof receiptItemSchema>;
type ServicingDisbursement = { reference: string; valueDate: string; amount: string };

function completedCalendarMonths(fromIso: string, toIso: string): number {
  if (toIso <= fromIso) return 0;
  const fy = Number(fromIso.slice(0, 4));
  const fm = Number(fromIso.slice(5, 7));
  const fd = Number(fromIso.slice(8, 10));
  const ty = Number(toIso.slice(0, 4));
  const tm = Number(toIso.slice(5, 7));
  const td = Number(toIso.slice(8, 10));
  let months = (ty - fy) * 12 + (tm - fm);
  if (td < fd) months -= 1;
  return Math.max(0, months);
}

/**
 * Internal authoritative servicing reducer supporting arbitrarily long
 * keyset-paged receipt histories without dropping HTTP preview payload limits.
 */
export function simulateNidhiLoanServicingFromEvents(
  quote: LoanSchedule,
  rawOrder: AllocationOrder,
  input: {
    accrualConvention: z.output<typeof loanAccrualConvention>;
    revisedDates?: readonly string[];
    through: string;
    receipts: readonly ServicingReceipt[];
    disbursements?: readonly ServicingDisbursement[];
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
    accrualConvention: z.output<typeof loanAccrualConvention>;
    revisedDates?: readonly string[];
    through: string;
    receipts: readonly ServicingReceipt[];
    disbursements?: readonly ServicingDisbursement[];
  },
  openingUnpaidInterest?: string,
) {
  const allocationOrder = nidhiLoanV2AllocationOrder.parse(rawOrder);
  const calendar = quote.terms.interestAccrualBasis === 'CALENDAR_MONTH';
  if (calendar !== (input.accrualConvention === 'ACTUAL_365_FIXED')) {
    throw new Error('NIDHI_LOAN_SCHEME_CALCULATION_INVALID');
  }
  const periods = calendar ? calendarLoanPeriods(quote.startDate, quote.tenureMonths, quote.terms.monthlyDueDay!, quote.terms.monthEnd) : null;
  const anchor = depositCalendarDay(quote.startDate).getTime();
  const through = depositCalendarDay(input.through).getTime();
  const maturity = depositCalendarDay(quote.schedule.at(-1)!.dueDate).getTime();
  if (through < anchor || (through > maturity && quote.terms.servicing?.afterMaturity !== 'STOP_AT_MATURITY')) {
    throw new Error('NIDHI_LOAN_SERVICING_CUTOFF_UNSUPPORTED');
  }
  const baseRate = new DepositDecimal(depositRate.parse(quote.annualRatePct)).div(1200);
  const rateSlabs = quote.terms.rateSlabs?.policyMode === 'CLIENT_CUSTOM_SLAB' ? quote.terms.rateSlabs : null;
  const rounding = quote.terms.rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN;
  const roundMoney = (amount: InstanceType<typeof DepositDecimal>) => amount.toDecimalPlaces(2, rounding);
  const monthsPerInstalment = quote.tenureMonths / quote.schedule.length;
  const liveTerms = quote.terms.servicing;
  let principal = new DepositDecimal(quote.principal);
  let disbursedAdditional = new DepositDecimal(0);
  let earned = new DepositDecimal(openingUnpaidInterest === undefined ? 0 : nidhiMoney.parse(openingUnpaidInterest));
  let earnedAtLastDue = earned;
  let interestReceived = new DepositDecimal(0);
  let unappliedReceipts = new DepositDecimal(0);
  let cursor = anchor;
  let interval = 0;
  let intervalStart = anchor;
  let lastAppliedRatePct: string | null = null;
  let lastMatchedSlabLabel: string | null = null;
  const earnedAtDue: Array<{ dueDate: string; ordinaryInterest: string }> = [];
  const dueDates = quote.schedule.map(row => depositCalendarDay(row.dueDate).getTime());
  const accrualBoundaries = liveTerms && !calendar ? Array.from({ length: quote.tenureMonths }, (_, index) =>
    depositCalendarDay(anchoredCalendarMonth(quote.startDate, index + 1, quote.terms.monthEnd)).getTime(),
  ) : dueDates;

  const resolveRateAt = (evalDateIso: string) => {
    if (!rateSlabs) return baseRate;
    const totalDisbursedSoFar = new DepositDecimal(quote.principal).plus(disbursedAdditional);
    const principalPaidSoFar = totalDisbursedSoFar.minus(principal);
    let cumulativePrincipalDue = new DepositDecimal(0);
    let oldestUnpaidDueDate: string | null = null;
    for (let i = 0; i < earnedAtDue.length; i += 1) {
      const checkpoint = earnedAtDue[i];
      if (checkpoint.dueDate >= evalDateIso) break;
      cumulativePrincipalDue = cumulativePrincipalDue.plus(quote.schedule[i].principalComponent);
      if (principalPaidSoFar.lt(cumulativePrincipalDue) || interestReceived.lt(checkpoint.ordinaryInterest)) {
        oldestUnpaidDueDate = checkpoint.dueDate;
        break;
      }
    }
    const isOverdue = oldestUnpaidDueDate !== null && evalDateIso > oldestUnpaidDueDate;
    const daysPastDue = isOverdue
      ? Math.floor((depositCalendarDay(evalDateIso).getTime() - depositCalendarDay(oldestUnpaidDueDate!).getTime()) / 86_400_000)
      : 0;
    const overdueCompletedMonths = isOverdue ? completedCalendarMonths(oldestUnpaidDueDate!, evalDateIso) : 0;
    const paymentDayOfMonth = Number(evalDateIso.slice(8, 10));
    const resolved = resolveEffectiveLoanSlabRate(rateSlabs, quote.annualRatePct, {
      paymentDayOfMonth,
      daysPastDue,
      overdueCompletedMonths,
    });
    lastAppliedRatePct = resolved.annualRatePct;
    lastMatchedSlabLabel = resolved.matchedTier?.label ?? null;
    return new DepositDecimal(resolved.annualRatePct).div(1200);
  };

  let firstUnpaid = 0;
  const dailyRate = (day: number) => {
    const iso = new Date(day).toISOString().slice(0, 10);
    while (firstUnpaid < earnedAtDue.length && interestReceived.gte(earnedAtDue[firstUnpaid].ordinaryInterest)) firstUnpaid++;
    const oldest = earnedAtDue[firstUnpaid]?.dueDate;
    if (!rateSlabs || !oldest || oldest >= iso) {
      lastAppliedRatePct = new DepositDecimal(quote.annualRatePct).toFixed(6);
      lastMatchedSlabLabel = null;
      return lastAppliedRatePct;
    }
    // "Above N months" starts the day after the clamped anniversary.
    const due = depositCalendarDay(oldest);
    const yesterday = new Date(day - calendarDayMs);
    let months = (yesterday.getUTCFullYear() - due.getUTCFullYear()) * 12 + yesterday.getUTCMonth() - due.getUTCMonth();
    if (anchoredCalendarMonth(oldest, months, 'CLAMP') > yesterday.toISOString().slice(0, 10)) months--;
    const daysPastDue = (day - due.getTime()) / calendarDayMs;
    // Keep the late window across month rollover until the bill is cleared.
    const resolved = resolveEffectiveLoanSlabRate(rateSlabs, quote.annualRatePct, {
      paymentDayOfMonth: Math.min(31, quote.terms.monthlyDueDay! + daysPastDue),
      daysPastDue, overdueCompletedMonths: months,
    });
    lastAppliedRatePct = resolved.annualRatePct;
    lastMatchedSlabLabel = resolved.matchedTier?.label ?? null;
    return resolved.annualRatePct;
  };
  let weightedPrincipal = new DepositDecimal(0);
  const accrue = (valueDate: number) => {
    const cutoff = Math.min(valueDate, maturity);
    if (periods) {
      while (cursor < cutoff) {
        const period = periods[interval];
        const until = rateSlabs ? cursor + calendarDayMs : Math.min(period.end, cutoff);
        weightedPrincipal = weightedPrincipal.plus(principal.times(dailyRate(cursor)).times((until - cursor) / calendarDayMs));
        cursor = until;
        if (cursor === period.end) {
          earnedAtLastDue = earnedAtLastDue.plus(roundMoney(weightedPrincipal.div(actual365PercentDivisor)));
          earnedAtDue.push({ dueDate: input.revisedDates?.[interval] ?? period.dueDate, ordinaryInterest: earnedAtLastDue.toFixed(2) });
          weightedPrincipal = new DepositDecimal(0);
          interval++;
        }
      }
      earned = earnedAtLastDue.plus(weightedPrincipal.div(actual365PercentDivisor));
      return;
    }
    while (cursor < cutoff) {
      const intervalEnd = accrualBoundaries[interval];
      const until = Math.min(cutoff, intervalEnd);
      const effectiveRate = rateSlabs ? resolveRateAt(new Date(until).toISOString().slice(0, 10)) : baseRate;
      earned = earned.plus(principal.times(effectiveRate).times(liveTerms ? 1 : monthsPerInstalment)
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

  const seenDisb = new Set<string>();
  const validDisbursements = (input.disbursements ?? []).map(item => {
    const date = depositCalendarDay(item.valueDate).getTime();
    const amount = new DepositDecimal(nidhiMoney.parse(item.amount));
    if (seenDisb.has(item.reference) || date < anchor || date > through || !amount.gt(0)) {
      throw new Error('NIDHI_LOAN_TRANCHE_INVALID');
    }
    seenDisb.add(item.reference);
    return { kind: 'disbursement' as const, date, order: 0, item };
  });

  const seen = new Set<string>();
  let latestValueDate = anchor;
  const validReceipts = input.receipts.map((receipt, index) => {
    const date = depositCalendarDay(receipt.valueDate).getTime();
    const remaining = new DepositDecimal(receipt.amount);
    if (seen.has(receipt.reference) || date < latestValueDate || date > through || !remaining.gt(0)) {
      throw new Error('NIDHI_LOAN_SYNTHETIC_RECEIPT_INVALID');
    }
    seen.add(receipt.reference);
    latestValueDate = date;
    return { kind: 'receipt' as const, date, order: 1, index, receipt };
  });

  const timeline = [
    ...validDisbursements.map(d => ({ ...d, seq: 0 })),
    ...validReceipts.map(r => ({ ...r, seq: r.index })),
  ].sort((a, b) => a.date - b.date || a.order - b.order || a.seq - b.seq);

  const receipts: Array<ServicingReceipt & {
    principalApplied: string;
    interestApplied: string;
    earnedAtReceipt?: string;
    unappliedAmount: string;
  }> = new Array(validReceipts.length);

  for (const event of timeline) {
    if (event.kind === 'disbursement') {
      accrue(event.date);
      const amount = new DepositDecimal(event.item.amount);
      principal = principal.plus(amount);
      disbursedAdditional = disbursedAdditional.plus(amount);
      continue;
    }
    const { receipt, date, index } = event;
    let remaining = new DepositDecimal(receipt.amount);
    accrue(date);
    if (rateSlabs && !calendar) resolveRateAt(receipt.valueDate);
    let interestApplied = new DepositDecimal(0);
    let principalApplied = new DepositDecimal(0);
    for (const component of allocationOrder) {
      if (component === 'INTEREST') {
        // Flexible payments clear billed interest and reduce principal immediately.
        // A payoff also settles the unbilled amount earned through yesterday.
        const collectible = calendar
          ? DepositDecimal.min(roundMoney(earned), DepositDecimal.max(earnedAtLastDue, interestReceived.plus(remaining).minus(principal)))
          : roundMoney(earned);
        interestApplied = DepositDecimal.min(remaining, DepositDecimal.max(0, collectible.minus(interestReceived)));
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
    receipts[index] = {
      ...receipt,
      principalApplied: principalApplied.toFixed(2),
      interestApplied: interestApplied.toFixed(2),
      ...(liveTerms ? { earnedAtReceipt: roundMoney(earned).toFixed(2) } : {}),
      unappliedAmount: remaining.toFixed(2),
    };
  }
  accrue(through);
  if (calendar && through < maturity) {
    dailyRate(through);
  } else if (!calendar && rateSlabs && lastAppliedRatePct === null) {
    resolveRateAt(input.through);
  }
  const unpaidInterest = roundMoney(earned).minus(interestReceived);
  return {
    through: input.through, accrualConvention: input.accrualConvention, allocationOrder, receipts,
    outstandingPrincipal: principal.toFixed(2), earnedOrdinaryInterest: roundMoney(earned).toFixed(2),
    unpaidOrdinaryInterest: unpaidInterest.toFixed(2), unappliedReceipts: unappliedReceipts.toFixed(2),
    ...(calendar ? { dueInterest: DepositDecimal.max(0, new DepositDecimal(
      earnedAtDue.filter(row => row.dueDate <= input.through).at(-1)?.ordinaryInterest ?? 0,
    ).minus(interestReceived)).toFixed(2) } : {}),
    principalAndEarnedInterest: principal.plus(unpaidInterest).toFixed(2),
    appliedRatePct: lastAppliedRatePct ?? new DepositDecimal(quote.annualRatePct).toFixed(6),
    matchedSlabLabel: lastMatchedSlabLabel,
    totalDisbursedPrincipal: new DepositDecimal(quote.principal).plus(disbursedAdditional).toFixed(2),
    ...(liveTerms ? { earnedAtDue } : {}),
    fees: null, taxes: null, authorizedPayoff: null, quoteOnly: true as const,
  };
}

export function deriveSignedLoanDaysPastDue(
  quote: LoanSchedule,
  position: ReturnType<typeof simulateNidhiLoanServicing>,
  revisedDates?: string[],
  totalDisbursedPrincipal?: string,
) {
  if (!quote.terms.servicing || !position.earnedAtDue) throw new Error('NIDHI_LOAN_V2_SERVICING_REVIEW_REQUIRED');
  if (new DepositDecimal(position.principalAndEarnedInterest).isZero()) return 0;
  const basePrincipal = totalDisbursedPrincipal ?? position.totalDisbursedPrincipal ?? quote.principal;
  const principalPaid = new DepositDecimal(basePrincipal).minus(position.outstandingPrincipal);
  const interestPaid = new DepositDecimal(position.earnedOrdinaryInterest).minus(position.unpaidOrdinaryInterest);
  let principalDue = new DepositDecimal(0);
  for (const [index, checkpoint] of position.earnedAtDue.entries()) {
    const dueDate = revisedDates?.[index] ?? checkpoint.dueDate;
    if (dueDate >= position.through) break;
    principalDue = principalDue.plus(quote.schedule[index].principalComponent);
    const finalCalendarBill = quote.terms.interestAccrualBasis === 'CALENDAR_MONTH' && index === quote.schedule.length - 1;
    if (principalPaid.lt(finalCalendarBill ? basePrincipal : principalDue) || interestPaid.lt(checkpoint.ordinaryInterest)) {
      return (depositCalendarDay(position.through).getTime() - depositCalendarDay(dueDate).getTime()) / 86_400_000;
    }
  }
  return 0;
}
