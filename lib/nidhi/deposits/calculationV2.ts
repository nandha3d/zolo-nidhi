import { createHash } from 'node:crypto';
import { z } from 'zod';
import { nidhiMoney, nidhiReference } from '../approvalIntent';
import { depositCalendarDay, type DatedContribution } from './calculation';
import { DepositDecimal, depositMonths, depositRate } from './terms';

/**
 * Pure V2 calculation foundation. Nothing in this module authorizes a quote,
 * scheme, ledger entry or payment. V1 serializers and callers remain unchanged.
 * Only ACTUAL_365 is implemented here; do not publish an unsupported method.
 */
export const depositCalculationV2Schema = z.object({
  calculationEngineVersion: z.literal('DEPOSIT_V2'),
  kind: z.enum(['FD', 'RD']),
  interestMethod: z.enum(['SIMPLE', 'COMPOUND']),
  dayCountConvention: z.literal('ACTUAL_365'),
  compoundingFrequency: z.enum(['NONE', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'CUSTOM']),
  customCompoundingIntervalMonths: depositMonths.optional(),
  payoutFrequency: z.enum(['MATURITY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUALLY']),
  rounding: z.enum(['HALF_UP', 'HALF_EVEN']),
  monthEnd: z.enum(['CLAMP', 'PRESERVE_END']),
  contributionFrequency: z.enum(['LUMP_SUM', 'MONTHLY', 'DAILY']),
  firstContribution: z.enum(['OPENING', 'NEXT_DUE']),
  calendar: z.object({
    version: nidhiReference,
    holidays: z.array(z.iso.date()).max(1500),
    nonWorkingWeekdays: z.array(z.number().int().min(0).max(6)).max(6),
    maturityShift: z.enum(['NONE', 'NEXT_WORKING_DAY']),
    contributionHolidays: z.enum(['INCLUDE', 'SKIP']),
  }).strict(),
}).strict().superRefine((terms, ctx) => {
  const issue = (message: string, path: string[]) => ctx.addIssue({ code: 'custom', message, path });
  if ((terms.interestMethod === 'SIMPLE') !== (terms.compoundingFrequency === 'NONE')) {
    issue('NIDHI_DEPOSIT_METHOD_FREQUENCY_UNSUPPORTED', ['compoundingFrequency']);
  }
  if ((terms.compoundingFrequency === 'CUSTOM') !== (terms.customCompoundingIntervalMonths !== undefined)) {
    issue('NIDHI_CUSTOM_INTERVAL_INVALID', ['customCompoundingIntervalMonths']);
  }
  if (terms.interestMethod === 'COMPOUND' && terms.payoutFrequency !== 'MATURITY') {
    // Periodic compounding remains disabled until a separately approved,
    // implemented within-payout-cycle convention is integrated.
    issue('NIDHI_PERIODIC_COMPOUNDING_POLICY_REQUIRED', ['payoutFrequency']);
  }
  if (terms.kind === 'FD' && (terms.contributionFrequency !== 'LUMP_SUM' || terms.firstContribution !== 'OPENING')) {
    issue('NIDHI_DEPOSIT_TERMS_UNSUPPORTED', ['contributionFrequency']);
  }
  if (terms.kind === 'RD' && (terms.contributionFrequency === 'LUMP_SUM' || terms.payoutFrequency !== 'MATURITY')) {
    issue('NIDHI_DEPOSIT_TERMS_UNSUPPORTED', ['contributionFrequency']);
  }
}).transform((terms) => ({
  ...terms,
  calendar: {
    ...terms.calendar,
    holidays: [...new Set(terms.calendar.holidays)].sort(),
    nonWorkingWeekdays: [...new Set(terms.calendar.nonWorkingWeekdays)].sort((a, b) => a - b),
  },
}));

export type DepositCalculationV2Terms = z.output<typeof depositCalculationV2Schema>;
export type DepositCalculationV2Input = z.input<typeof depositCalculationV2Schema>;

const DAY_MS = 86_400_000;
const ACTUAL_365_PERCENT_DENOMINATOR = 36_500;
const compoundMonths = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 } as const;
const payoutMonths = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUALLY: 12 } as const;

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Anchor each target month to the original contract date, never to a clamped due date. */
export function anchoredCalendarMonth(openedOn: string, offsetMonths: number, monthEnd: 'CLAMP' | 'PRESERVE_END'): string {
  if (!Number.isInteger(offsetMonths) || offsetMonths < 0 || offsetMonths > 120) {
    throw new Error('NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS');
  }
  const original = depositCalendarDay(openedOn);
  const target = new Date(original);
  const day = original.getUTCDate();
  const end = new Date(original.getTime() + DAY_MS).getUTCDate() === 1;
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + offsetMonths + 1, 0);
  target.setUTCDate(monthEnd === 'PRESERVE_END' && end ? target.getUTCDate() : Math.min(day, target.getUTCDate()));
  return iso(target);
}

function shiftMaturity(terms: DepositCalculationV2Terms, maturity: string): string {
  if (terms.calendar.maturityShift === 'NONE') return maturity;
  const date = depositCalendarDay(maturity);
  if (terms.calendar.nonWorkingWeekdays.length === 7) throw new Error('NIDHI_DEPOSIT_CALENDAR_NO_WORKING_DAY');
  // Bounded by the explicit holiday list and at most six consecutive weekdays.
  const maxDays = (terms.calendar.holidays.length + 1) * 7;
  for (let day = 0; day <= maxDays; day++) {
    if (working(terms, iso(date))) return iso(date);
    date.setUTCDate(date.getUTCDate() + 1);
  }
  throw new Error('NIDHI_DEPOSIT_CALENDAR_NO_WORKING_DAY');
}

function working(terms: DepositCalculationV2Terms, date: string): boolean {
  return !terms.calendar.nonWorkingWeekdays.includes(depositCalendarDay(date).getUTCDay())
    && !terms.calendar.holidays.includes(date);
}

function scheduledContributions(terms: DepositCalculationV2Terms, openedOn: string, maturity: string, amount: string): DatedContribution[] {
  if (terms.contributionFrequency === 'LUMP_SUM') return [{ valueDate: openedOn, amount }];
  const result: DatedContribution[] = [];
  const start = depositCalendarDay(openedOn);
  let offset = terms.firstContribution === 'OPENING' ? 0 : 1;
  for (;;) {
    const date = terms.contributionFrequency === 'DAILY'
      ? iso(new Date(start.getTime() + offset * DAY_MS))
      : anchoredCalendarMonth(openedOn, offset, terms.monthEnd);
    if (date >= maturity) break;
    if (terms.calendar.contributionHolidays === 'INCLUDE' || working(terms, date)) {
      result.push({ valueDate: date, amount });
    }
    offset++;
  }
  if (!result.length) throw new Error('NIDHI_DEPOSIT_NO_DUES');
  return result;
}

function intervalBoundaries(openedOn: string, tenureMonths: number, interval: number, monthEnd: DepositCalculationV2Terms['monthEnd']) {
  const dates = new Set<string>();
  for (let offset = interval; offset < tenureMonths; offset += interval) {
    dates.add(anchoredCalendarMonth(openedOn, offset, monthEnd));
  }
  return dates;
}

const baseInput = z.object({
  openedOn: z.iso.date(),
  tenureMonths: depositMonths,
  annualRate: depositRate,
}).strict();

const projectionInput = baseInput.extend({ amount: nidhiMoney }).strict();
const positionInput = baseInput.extend({
  through: z.iso.date(),
  // 120 months fits fewer than 4,000 daily dates; additional receipts may
  // share a date. Callers must supply effective, non-reversed contributions.
  contributions: z.array(z.object({ valueDate: z.iso.date(), amount: nidhiMoney }).strict()).max(20_000),
}).strict();

export type DepositV2ProjectionInput = z.input<typeof projectionInput>;
export type DepositV2PositionInput = z.input<typeof positionInput>;

type TraceStep = {
  fromDate: string;
  toDate: string;
  days: number;
  principalBefore: string;
  retainedInterestBefore: string;
  eligibleBase: string;
  rawSegmentInterest: string;
  capitalization: string;
  payoutDesignated: string;
  contribution: string;
  fundedPrincipalAfter: string;
  retainedInterestAfter: string;
};

/**
 * Compute as-of position using supplied EFFECTIVE value-dated receipts, not
 * scheduled principal or a DB balance. A receipt on a boundary earns only
 * from that boundary forward. Payouts are contractual designations, NOT
 * evidence of actual cash settlement or withholding.
 */
export function calculateDepositV2Position(config: DepositCalculationV2Input, input: DepositV2PositionInput) {
  const terms = depositCalculationV2Schema.parse(config);
  const parsed = positionInput.parse(input);
  const { openedOn, tenureMonths, through, annualRate } = parsed;
  const maturityDate = anchoredCalendarMonth(openedOn, tenureMonths, terms.monthEnd);
  if (through < openedOn || through > maturityDate) throw new Error('NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS');
  const maturityPayoutDate = shiftMaturity(terms, maturityDate);
  if (terms.kind === 'FD' && parsed.contributions.length > 1) throw new Error('NIDHI_DEPOSIT_TERMS_UNSUPPORTED');

  const contributionByDate = new Map<string, InstanceType<typeof DepositDecimal>>();
  for (const receipt of parsed.contributions) {
    const value = new DepositDecimal(receipt.amount);
    if (!value.gt(0) || receipt.valueDate < openedOn || receipt.valueDate >= maturityDate) {
      throw new Error('NIDHI_DEPOSIT_CONTRIBUTION_OUTSIDE_TERMS');
    }
    if (receipt.valueDate <= through) {
      contributionByDate.set(receipt.valueDate, (contributionByDate.get(receipt.valueDate) ?? new DepositDecimal(0)).plus(value));
    }
  }

  const capitalizations = terms.compoundingFrequency === 'NONE' ? new Set<string>() :
    intervalBoundaries(openedOn, tenureMonths,
      terms.compoundingFrequency === 'CUSTOM' ? terms.customCompoundingIntervalMonths! : compoundMonths[terms.compoundingFrequency],
      terms.monthEnd);
  const payoutDates = terms.payoutFrequency === 'MATURITY' ? new Set<string>() :
    intervalBoundaries(openedOn, tenureMonths, payoutMonths[terms.payoutFrequency], terms.monthEnd);
  payoutDates.add(maturityDate);

  const events = [...new Set([openedOn, through, ...capitalizations, ...payoutDates, ...contributionByDate.keys()])]
    .filter(date => date <= through).sort();
  const mode = terms.rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN;
  const rounded = (value: InstanceType<typeof DepositDecimal>) => value.toDecimalPlaces(2, mode);
  let principal = new DepositDecimal(0);
  let retained = new DepositDecimal(0);
  let capitalized = new DepositDecimal(0);
  let pending = new DepositDecimal(0);
  let designated = new DepositDecimal(0);
  let previous = openedOn;
  const payouts: { cutoffDate: string; date: string; grossInterest: string }[] = [];
  const trace: TraceStep[] = [];
  for (const date of events) {
    const principalBefore = principal;
    const retainedBefore = retained;
    const eligibleBase = principal.plus(retained);
    const days = (depositCalendarDay(date).getTime() - depositCalendarDay(previous).getTime()) / DAY_MS;
    const rawSegment = eligibleBase.times(annualRate).times(days).div(ACTUAL_365_PERCENT_DENOMINATOR);
    pending = pending.plus(rawSegment);
    let capital = new DepositDecimal(0);
    let payout = new DepositDecimal(0);

    // Capitalize completed non-final rests only. For simple interest keep
    // the cumulative raw total and round cumulative minus already designated,
    // so extra reporting cutoffs cannot change the total contractual interest.
    if (capitalizations.has(date)) {
      capital = rounded(pending);
      retained = retained.plus(capital);
      capitalized = capitalized.plus(capital);
      pending = new DepositDecimal(0);
    }
    if (payoutDates.has(date)) {
      payout = terms.interestMethod === 'COMPOUND'
        ? retained.plus(rounded(pending))
        : rounded(pending).minus(designated);
      if (payout.lt(0)) throw new Error('NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED');
      designated = designated.plus(payout);
      payouts.push({ cutoffDate: date, date: date === maturityDate ? maturityPayoutDate : date, grossInterest: payout.toFixed(2) });
      if (terms.interestMethod === 'COMPOUND') {
        retained = new DepositDecimal(0);
        pending = new DepositDecimal(0);
      }
    }

    const contribution = contributionByDate.get(date) ?? new DepositDecimal(0);
    principal = principal.plus(contribution);
    trace.push({
      fromDate: previous, toDate: date, days,
      principalBefore: principalBefore.toFixed(2), retainedInterestBefore: retainedBefore.toFixed(2), eligibleBase: eligibleBase.toFixed(2),
      rawSegmentInterest: rawSegment.toString(), capitalization: capital.toFixed(2), payoutDesignated: payout.toFixed(2),
      contribution: contribution.toFixed(2), fundedPrincipalAfter: principal.toFixed(2), retainedInterestAfter: retained.toFixed(2),
    });
    previous = date;
  }
  const gross = terms.interestMethod === 'COMPOUND'
    ? designated.plus(retained).plus(rounded(pending))
    : rounded(pending);
  return {
    calculationEngineVersion: terms.calculationEngineVersion,
    openedOn, through, maturityDate, maturityPayoutDate, tenureMonths, annualRate,
    interestMethod: terms.interestMethod,
    dayCountConvention: terms.dayCountConvention,
    compoundingFrequency: terms.compoundingFrequency,
    customCompoundingIntervalMonths: terms.customCompoundingIntervalMonths ?? null,
    payoutFrequency: terms.payoutFrequency,
    monthEnd: terms.monthEnd,
    rounding: terms.rounding,
    calendarVersion: terms.calendar.version,
    fundedPrincipal: principal.toFixed(2),
    grossInterest: gross.toFixed(2),
    grossPayoutDesignated: designated.toFixed(2),
    grossNotYetDesignated: gross.minus(designated).toFixed(2),
    capitalizedHistorically: capitalized.toFixed(2),
    retainedInterestBase: retained.toFixed(2),
    payouts,
    trace,
    tax: null, netPayout: null,
  };
}

/** Hypothetical scheduled cash flows; only a future authorized service may bind this to real terms. */
export function calculateDepositV2Projection(config: DepositCalculationV2Input, input: DepositV2ProjectionInput) {
  const terms = depositCalculationV2Schema.parse(config);
  const { openedOn, tenureMonths, annualRate, amount } = projectionInput.parse(input);
  if (!new DepositDecimal(amount).gt(0)) throw new Error('NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS');
  const maturityDate = anchoredCalendarMonth(openedOn, tenureMonths, terms.monthEnd);
  const contributions = scheduledContributions(terms, openedOn, maturityDate, new DepositDecimal(amount).toFixed(2));
  const position = calculateDepositV2Position(terms, { openedOn, tenureMonths, annualRate, contributions, through: maturityDate });
  return {
    ...position,
    terms, contributions,
    quoteOnly: true as const,
    plannedPrincipal: position.fundedPrincipal,
    lifetimeGrossProceeds: new DepositDecimal(position.fundedPrincipal).plus(position.grossInterest).toFixed(2),
    scheduledMaturityGrossAssumingPriorPayoutsSettled: new DepositDecimal(position.fundedPrincipal)
      .plus(position.payouts.at(-1)?.grossInterest ?? 0).toFixed(2),
  };
}

/** Separate hash domain: never pass a V2 projection to the V1 depositQuoteHash. */
export function depositProjectionV2Hash(versionId: string, preview: ReturnType<typeof calculateDepositV2Projection>) {
  return createHash('sha256').update(JSON.stringify({
    hashVersion: 'DEPOSIT_PROJECTION_V2',
    versionId: nidhiReference.parse(versionId),
    preview,
  })).digest('hex');
}
