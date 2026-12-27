import { z } from 'zod';
import { DepositDecimal, depositRate } from './deposits/terms';

export const LOAN_RATE_SLAB_OVERRIDE_CODE = 'RULE_16_LOAN_STEPPED_RATE_SLAB';
export const LOAN_RATE_SLAB_OVERRIDE_SUBJECT = 'STATUTORY_INTEREST_ELIGIBILITY';
export const NIDHI_LOAN_V2_RATE_SLABS_FLAG = 'nidhi_loan_v2_verified_rate_slabs';

export const LOAN_RATE_SLAB_TRIGGER_KINDS = [
  'DUE_DAY_WINDOW',
  'OVERDUE_DAYS',
  'OVERDUE_MONTHS',
] as const;

export type LoanRateSlabTriggerKind = (typeof LOAN_RATE_SLAB_TRIGGER_KINDS)[number];

export const loanRateSlabTierSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    triggerKind: z.enum(LOAN_RATE_SLAB_TRIGGER_KINDS),
    fromValue: z.number().int().nonnegative(),
    toValue: z.number().int().positive().nullable(),
    annualRatePct: depositRate.transform((value) => {
      const dec = new DepositDecimal(value);
      if (dec.lt(0) || dec.gt(100)) {
        throw new Error('NIDHI_LOAN_RATE_SLAB_INVALID');
      }
      return dec.toFixed(6);
    }),
  })
  .strict()
  .superRefine((tier, ctx) => {
    if (tier.toValue !== null && tier.toValue < tier.fromValue) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'NIDHI_LOAN_RATE_SLAB_RANGE_INVALID',
      });
    }
    if (tier.triggerKind === 'DUE_DAY_WINDOW') {
      if (tier.fromValue < 1 || tier.fromValue > 31 || (tier.toValue !== null && tier.toValue > 31)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'NIDHI_LOAN_RATE_SLAB_RANGE_INVALID',
        });
      }
    }
  });

export const loanRateSlabChartSchema = z
  .object({
    policyMode: z.enum(['STATUTORY_RULE_16', 'CLIENT_CUSTOM_SLAB']).default('STATUTORY_RULE_16'),
    rateInterpretation: z.literal('FINAL_ANNUAL_PCT'),
    tiers: z.array(loanRateSlabTierSchema).min(1).max(20),
  })
  .strict()
  .superRefine((chart, ctx) => {
    for (const kind of LOAN_RATE_SLAB_TRIGGER_KINDS) {
      const group = chart.tiers
        .filter((tier) => tier.triggerKind === kind)
        .sort((a, b) => a.fromValue - b.fromValue || (a.toValue ?? Number.POSITIVE_INFINITY) - (b.toValue ?? Number.POSITIVE_INFINITY));
      for (let i = 1; i < group.length; i += 1) {
        const prevEnd = group[i - 1].toValue ?? Number.POSITIVE_INFINITY;
        if (group[i].fromValue <= prevEnd) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'NIDHI_LOAN_RATE_SLAB_OVERLAP',
          });
        }
      }
    }
  });

export type LoanRateSlabTier = z.output<typeof loanRateSlabTierSchema>;
export type LoanRateSlabChart = z.output<typeof loanRateSlabChartSchema>;

export function resolveEffectiveLoanSlabRate(
  chart: LoanRateSlabChart | null | undefined,
  baseAnnualRatePct: string,
  context: { paymentDayOfMonth: number; daysPastDue: number; overdueCompletedMonths: number },
): { annualRatePct: string; matchedTier: LoanRateSlabTier | null } {
  const fallback = {
    annualRatePct: new DepositDecimal(baseAnnualRatePct).toFixed(6),
    matchedTier: null as LoanRateSlabTier | null,
  };
  if (!chart || chart.policyMode !== 'CLIENT_CUSTOM_SLAB' || chart.tiers.length === 0) {
    return fallback;
  }

  const pickHighestMatch = (tiers: LoanRateSlabTier[], value: number): LoanRateSlabTier | null => {
    const matches = tiers
      .filter((tier) => tier.fromValue <= value && (tier.toValue === null || value <= tier.toValue))
      .sort((a, b) => b.fromValue - a.fromValue);
    return matches[0] ?? null;
  };

  // 1. Overdue months
  const monthTiers = chart.tiers.filter((tier) => tier.triggerKind === 'OVERDUE_MONTHS');
  if (
    monthTiers.length > 0 &&
    (context.overdueCompletedMonths > 0 ||
      (context.daysPastDue > 0 && monthTiers.some((tier) => tier.fromValue === 0)))
  ) {
    const matched = pickHighestMatch(monthTiers, context.overdueCompletedMonths);
    if (matched) return { annualRatePct: new DepositDecimal(matched.annualRatePct).toFixed(6), matchedTier: matched };
  }

  // 2. Overdue days
  if (context.daysPastDue > 0) {
    const dayTiers = chart.tiers.filter((tier) => tier.triggerKind === 'OVERDUE_DAYS');
    const matched = pickHighestMatch(dayTiers, context.daysPastDue);
    if (matched) return { annualRatePct: new DepositDecimal(matched.annualRatePct).toFixed(6), matchedTier: matched };
  }

  // 3. Due-day window (inclusive day of month)
  const windowTiers = chart.tiers.filter((tier) => tier.triggerKind === 'DUE_DAY_WINDOW');
  const windowMatched = pickHighestMatch(windowTiers, context.paymentDayOfMonth);
  if (windowMatched) {
    return { annualRatePct: new DepositDecimal(windowMatched.annualRatePct).toFixed(6), matchedTier: windowMatched };
  }

  return fallback;
}

function normalizeSlabTiersForCompare(chart: LoanRateSlabChart) {
  return [...chart.tiers]
    .map((tier) => ({
      triggerKind: tier.triggerKind,
      fromValue: tier.fromValue,
      toValue: tier.toValue,
      annualRatePct: new DepositDecimal(tier.annualRatePct).toFixed(6),
    }))
    .sort(
      (a, b) =>
        a.triggerKind.localeCompare(b.triggerKind) ||
        a.fromValue - b.fromValue ||
        (a.toValue ?? Number.POSITIVE_INFINITY) - (b.toValue ?? Number.POSITIVE_INFINITY),
    );
}

export function loanSlabChartsMatch(a: LoanRateSlabChart, b: LoanRateSlabChart): boolean {
  if (a.policyMode !== b.policyMode || a.rateInterpretation !== b.rateInterpretation) return false;
  if (a.tiers.length !== b.tiers.length) return false;
  const na = normalizeSlabTiersForCompare(a);
  const nb = normalizeSlabTiersForCompare(b);
  return na.every(
    (tier, idx) =>
      tier.triggerKind === nb[idx].triggerKind &&
      tier.fromValue === nb[idx].fromValue &&
      tier.toValue === nb[idx].toValue &&
      tier.annualRatePct === nb[idx].annualRatePct,
  );
}

export type LoanRateSlabIllustrationRow = {
  label: string;
  triggerKind: LoanRateSlabTriggerKind;
  fromValue: number;
  toValue: number | null;
  annualRatePct: string;
  monthlyInterest: string;
};

export type LoanRateSlabIllustration = {
  principal: string;
  rounding: 'HALF_UP' | 'HALF_EVEN';
  rows: LoanRateSlabIllustrationRow[];
  quoteOnly: true;
  liveExecutionAllowed: false;
};

export function illustrateLoanRateSlabs(
  chart: LoanRateSlabChart,
  principal: string,
  rounding: 'HALF_UP' | 'HALF_EVEN',
): LoanRateSlabIllustration {
  const mode = rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN;
  const prin = new DepositDecimal(principal);
  if (!prin.gt(0)) throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
  return {
    principal: prin.toFixed(2),
    rounding,
    rows: chart.tiers.map((tier) => ({
      label: tier.label,
      triggerKind: tier.triggerKind,
      fromValue: tier.fromValue,
      toValue: tier.toValue,
      annualRatePct: new DepositDecimal(tier.annualRatePct).toFixed(6),
      monthlyInterest: prin.times(tier.annualRatePct).div(1200).toDecimalPlaces(2, mode).toFixed(2),
    })),
    quoteOnly: true,
    liveExecutionAllowed: false,
  };
}
