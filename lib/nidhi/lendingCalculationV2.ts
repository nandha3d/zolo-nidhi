import { z } from 'zod';
import { nidhiMoney } from './approvalIntent';
import { DepositDecimal, depositMonths, depositRate } from './deposits/terms';
import { anchoredCalendarMonth } from './deposits/calculationV2';
import { depositCalendarDay } from './deposits/calculation';
import { loanRateSlabChartSchema } from './loanRateSlabs';

/**
 * Pure reducing-balance schedule calculation. The scoped contract resolver
 * supplies authorized scheme economics at origination.
 * Calendar billing requires explicit signed daily terms.
 */
export const loanAccrualConvention = z.enum(['PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', 'ACTUAL_365_FIXED']);
export const calendarDayMs = 86_400_000;
export const actual365PercentDivisor = 365 * 100;
export const nidhiLoanCalculationV2Schema = z.object({
  calculationEngineVersion: z.literal('LOAN_V2'),
  interestMethod: z.literal('REDUCING_BALANCE'),
  interestAccrualBasis: z.enum(['EQUAL_MONTH', 'CALENDAR_MONTH']),
  monthlyDueDay: z.number().int().min(1).max(31).optional(),
  repaymentMethod: z.enum(['EQUAL_PRINCIPAL', 'EMI', 'INTEREST_ONLY']),
  repaymentFrequency: z.enum(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUALLY']),
  rounding: z.enum(['HALF_UP', 'HALF_EVEN']),
  monthEnd: z.enum(['CLAMP', 'PRESERVE_END']),
  allowMultiTranche: z.boolean().optional(),
  rateSlabs: loanRateSlabChartSchema.optional(),
  servicing: z.object({
    accrualConvention: loanAccrualConvention,
    afterMaturity: z.literal('STOP_AT_MATURITY'),
    charges: z.literal('NO_CHARGES'),
  }).strict().optional(),
}).strict().refine(t => t.interestAccrualBasis === 'CALENDAR_MONTH'
  ? t.monthlyDueDay !== undefined && t.servicing?.accrualConvention === 'ACTUAL_365_FIXED' &&
    t.repaymentMethod === 'INTEREST_ONLY' && t.repaymentFrequency === 'MONTHLY'
  : t.monthlyDueDay === undefined && t.servicing?.accrualConvention !== 'ACTUAL_365_FIXED',
'NIDHI_LOAN_SCHEME_CALCULATION_INVALID');

// Half-open accrual periods. Any remaining bills fall due together at maturity.
export function calendarLoanPeriods(startDate: string, tenureMonths: number, dueDay: number, monthEnd: 'CLAMP' | 'PRESERVE_END') {
  const maturity = depositCalendarDay(anchoredCalendarMonth(startDate, tenureMonths, monthEnd)).getTime();
  const periods: { start: number; end: number; dueDate: string }[] = [];
  let start = depositCalendarDay(startDate).getTime();
  while (start < maturity) {
    const next = new Date(start);
    next.setUTCMonth(next.getUTCMonth() + 1, 1);
    const last = new Date(next);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    const due = new Date(next);
    due.setUTCDate(Math.min(dueDay, last.getUTCDate()));
    const end = due.getTime() >= maturity ? maturity : next.getTime();
    periods.push({ start, end, dueDate: new Date(Math.min(due.getTime(), maturity)).toISOString().slice(0, 10) });
    start = end;
  }
  return periods;
}

export const nidhiLoanV2AllocationOrder = z.array(z.enum(['CHARGES', 'INTEREST', 'PRINCIPAL']))
  .length(3).refine(order => new Set(order).size === order.length, 'NIDHI_LOAN_SCHEME_ALLOCATION_INVALID');

const loanInput = z.object({
  principal: nidhiMoney,
  annualRatePct: depositRate,
  tenureMonths: depositMonths,
  startDate: z.iso.date(),
}).strict();

const monthsPerPeriod = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUALLY: 12 } as const;
export type NidhiLoanCalculationV2Terms = z.input<typeof nidhiLoanCalculationV2Schema>;
export type NidhiLoanCalculationV2Input = z.input<typeof loanInput>;

export function calculateNidhiLoanV2Schedule(config: NidhiLoanCalculationV2Terms, input: NidhiLoanCalculationV2Input) {
  const terms = nidhiLoanCalculationV2Schema.parse(config);
  const parsed = loanInput.parse(input);
  const initialPrincipal = new DepositDecimal(parsed.principal);
  if (!initialPrincipal.gt(0)) throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
  const interval = monthsPerPeriod[terms.repaymentFrequency];
  if (parsed.tenureMonths % interval !== 0) throw new Error('NIDHI_LOAN_REPAYMENT_STUB_UNSUPPORTED');
  const periods = terms.interestAccrualBasis === 'CALENDAR_MONTH'
    ? calendarLoanPeriods(parsed.startDate, parsed.tenureMonths, terms.monthlyDueDay!, terms.monthEnd) : null;
  const installments = periods?.length ?? parsed.tenureMonths / interval;
  const rate = new DepositDecimal(parsed.annualRatePct).times(interval).div(1200);
  const mode = terms.rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN;
  const money = (n: InstanceType<typeof DepositDecimal>) => n.toDecimalPlaces(2, mode);
  const equalPrincipal = initialPrincipal.div(installments).toDecimalPlaces(2, DepositDecimal.ROUND_DOWN);
  const regularEmi = terms.repaymentMethod === 'EMI'
    ? money(rate.isZero() ? initialPrincipal.div(installments) : initialPrincipal.times(rate).div(
      new DepositDecimal(1).minus(new DepositDecimal(1).plus(rate).pow(-installments)),
    ))
    : null;
  let outstanding = initialPrincipal;
  let totalInterest = new DepositDecimal(0);
  let totalPrincipal = new DepositDecimal(0);
  const schedule = [];
  for (let index = 1; index <= installments; index++) {
    const opening = outstanding;
    const period = periods?.[index - 1];
    const interest = period
      ? money(opening.times(parsed.annualRatePct).times((period.end - period.start) / calendarDayMs).div(actual365PercentDivisor))
      : money(opening.times(rate));
    const principal = index === installments
      ? opening
      : (terms.repaymentMethod === 'INTEREST_ONLY'
        ? new DepositDecimal(0)
        : (regularEmi === null ? equalPrincipal : regularEmi.minus(interest)));
    // Tiny loans or rounded EMI may produce zero/negative principal or
    // amortize early. Do not silently create invalid installment rows.
    if (terms.repaymentMethod === 'INTEREST_ONLY') {
      if (index < installments ? !principal.isZero() : !principal.eq(opening)) {
        throw new Error('NIDHI_LOAN_REPAYMENT_ROUNDING_UNSUPPORTED');
      }
    } else if (!principal.gt(0) || principal.gt(opening) || (index < installments && principal.eq(opening))) {
      throw new Error('NIDHI_LOAN_REPAYMENT_ROUNDING_UNSUPPORTED');
    }
    outstanding = opening.minus(principal);
    totalPrincipal = totalPrincipal.plus(principal);
    totalInterest = totalInterest.plus(interest);
    schedule.push({
      instalmentNo: index,
      dueDate: period?.dueDate ?? anchoredCalendarMonth(parsed.startDate, index * interval, terms.monthEnd),
      openingPrincipal: opening.toFixed(2),
      principalComponent: principal.toFixed(2),
      interestComponent: interest.toFixed(2),
      totalDue: principal.plus(interest).toFixed(2),
      closingPrincipal: outstanding.toFixed(2),
    });
  }
  if (!outstanding.isZero() || !totalPrincipal.eq(initialPrincipal)) throw new Error('NIDHI_LOAN_SCHEDULE_RECONCILIATION_REQUIRED');
  return {
    calculationEngineVersion: terms.calculationEngineVersion,
    terms,
    annualRatePct: parsed.annualRatePct,
    principal: initialPrincipal.toFixed(2),
    tenureMonths: parsed.tenureMonths,
    startDate: parsed.startDate,
    schedule,
    regularEmi: regularEmi?.toFixed(2) ?? null,
    totalPrincipal: totalPrincipal.toFixed(2),
    totalInterest: totalInterest.toFixed(2),
    totalPayable: totalPrincipal.plus(totalInterest).toFixed(2),
    quoteOnly: true as const,
  };
}
