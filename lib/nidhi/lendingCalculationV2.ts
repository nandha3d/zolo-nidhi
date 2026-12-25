import { z } from 'zod';
import { nidhiMoney } from './approvalIntent';
import { DepositDecimal, depositMonths, depositRate } from './deposits/terms';
import { anchoredCalendarMonth } from './deposits/calculationV2';

/**
 * Pure reducing-balance schedule calculation. The scoped contract resolver
 * supplies authorized scheme economics at origination.
 * Equal-month regular schedules only; unsupported/irregular terms fail closed.
 */
export const nidhiLoanCalculationV2Schema = z.object({
  calculationEngineVersion: z.literal('LOAN_V2'),
  interestMethod: z.literal('REDUCING_BALANCE'),
  interestAccrualBasis: z.literal('EQUAL_MONTH'),
  repaymentMethod: z.enum(['EQUAL_PRINCIPAL', 'EMI']),
  repaymentFrequency: z.enum(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUALLY']),
  rounding: z.enum(['HALF_UP', 'HALF_EVEN']),
  monthEnd: z.enum(['CLAMP', 'PRESERVE_END']),
  servicing: z.object({
    accrualConvention: z.literal('PRORATE_ANCHORED_EQUAL_MONTH_PERIOD'),
    afterMaturity: z.literal('STOP_AT_MATURITY'),
    charges: z.literal('NO_CHARGES'),
  }).strict().optional(),
}).strict();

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
  const installments = parsed.tenureMonths / interval;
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
    const interest = money(opening.times(rate));
    const principal = index === installments ? opening : (regularEmi === null ? equalPrincipal : regularEmi.minus(interest));
    // Tiny loans or rounded EMI may produce zero/negative principal or
    // amortize early. Do not silently create invalid installment rows.
    if (!principal.gt(0) || principal.gt(opening) || (index < installments && principal.eq(opening))) {
      throw new Error('NIDHI_LOAN_REPAYMENT_ROUNDING_UNSUPPORTED');
    }
    outstanding = opening.minus(principal);
    totalPrincipal = totalPrincipal.plus(principal);
    totalInterest = totalInterest.plus(interest);
    schedule.push({
      instalmentNo: index,
      dueDate: anchoredCalendarMonth(parsed.startDate, index * interval, terms.monthEnd),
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
