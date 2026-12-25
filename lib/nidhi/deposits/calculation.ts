import { startOfBusinessDate } from '@/lib/businessTime';
import { createHash } from 'node:crypto';
import { nidhiMoney } from '../approvalIntent';
import { calculateDepositV2Position, calculateDepositV2Projection } from './calculationV2';
import { DepositDecimal, depositMonths, depositV2Config, isDepositV2, type LegacyDepositTerms, type NidhiDepositTerms } from './terms';

const dayMilliseconds = 86_400_000;
const payoutMonths = { MONTHLY: 1, QUARTERLY: 3, ANNUALLY: 12 };
export type DatedContribution = Readonly<{ valueDate: string; amount: string }>;

export function depositCalendarDay(day: string) {
  startOfBusinessDate(day);
  return new Date(`${day}T00:00:00.000Z`);
}

function toDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function plusMonths(date: Date, months: number, preserveEnd: boolean) {
  const month = new Date(date);
  const anchor = date.getUTCDate();
  const isEnd = new Date(date.getTime() + dayMilliseconds).getUTCDate() === 1;
  month.setUTCDate(1);
  month.setUTCMonth(month.getUTCMonth() + months + 1, 0);
  month.setUTCDate(preserveEnd && isEnd ? month.getUTCDate() : Math.min(anchor, month.getUTCDate()));
  return month;
}

function working(terms: NidhiDepositTerms, date: Date) {
  return !terms.calendar.nonWorkingWeekdays.includes(date.getUTCDay()) && !terms.calendar.holidays.includes(toDate(date));
}

function scheduledContributions(terms: NidhiDepositTerms, start: Date, end: Date, amount: string) {
  if (terms.contributionFrequency === 'LUMP_SUM') return [{ valueDate: toDate(start), amount }];
  const contributions: DatedContribution[] = [];
  const nextDate = (offset: number) => terms.contributionFrequency === 'DAILY'
    ? new Date(start.getTime() + offset * dayMilliseconds)
    : plusMonths(start, offset, terms.monthEnd === 'PRESERVE_END');
  for (let offset = terms.firstContribution === 'OPENING' ? 0 : 1, date = nextDate(offset);
    date < end; offset++, date = nextDate(offset)) {
    if (terms.calendar.contributionHolidays === 'INCLUDE' || working(terms, date)) {
      contributions.push({ valueDate: toDate(date), amount });
    }
  }
  if (!contributions.length) throw new Error('NIDHI_DEPOSIT_NO_DUES');
  return contributions;
}

export function actualDepositInterest(
  contributions: readonly DatedContribution[], through: string, annualRate: string, rounding: NidhiDepositTerms['rounding'],
) {
  const cutoff = depositCalendarDay(through).getTime();
  const accrued = contributions.reduce((sum, row) => {
    const valueDate = depositCalendarDay(row.valueDate).getTime();
    const days = Math.max(0, (cutoff - valueDate) / dayMilliseconds);
    return sum.plus(new DepositDecimal(nidhiMoney.parse(row.amount)).times(days));
  }, new DepositDecimal(0));
  return accrued.times(annualRate).div(36500).toDecimalPlaces(2, rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN);
}

export function compoundQuarterlyDepositInterest(
  openedOn: string,
  through: string,
  principal: string,
  annualRate: string,
  rounding: NidhiDepositTerms['rounding'],
  preserveEnd: boolean,
) {
  const mode = rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN;
  const start = depositCalendarDay(openedOn);
  const cutoff = depositCalendarDay(through);
  if (cutoff.getTime() <= start.getTime()) return new DepositDecimal(0);

  let base = new DepositDecimal(nidhiMoney.parse(principal));
  const initialPrincipal = base;
  let segStart = start;
  for (let q = 3; ; q += 3) {
    const qEnd = plusMonths(start, q, preserveEnd);
    const segEnd = qEnd.getTime() < cutoff.getTime() ? qEnd : cutoff;
    const days = Math.max(0, (segEnd.getTime() - segStart.getTime()) / dayMilliseconds);
    const interest = base.times(days).times(annualRate).div(36500).toDecimalPlaces(2, mode);
    base = base.plus(interest);
    if (segEnd.getTime() >= cutoff.getTime()) break;
    segStart = segEnd;
  }
  return base.minus(initialPrincipal);
}

function calculateLegacyDepositPreview(
  terms: LegacyDepositTerms, input: { openedOn: string; tenureMonths: number; amount: string },
) {
  const tenure = depositMonths.parse(input.tenureMonths);
  const amount = new DepositDecimal(nidhiMoney.parse(input.amount));
  if (terms.allowedTenures && !terms.allowedTenures.includes(tenure)) {
    throw new Error('NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS');
  }
  if (terms.amountIncrement) {
    const step = new DepositDecimal(terms.amountIncrement);
    const minAmt = new DepositDecimal(terms.minimumAmount);
    if (amount.lt(minAmt) || !amount.minus(minAmt).mod(step).eq(0)) {
      throw new Error('NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS');
    }
  }
  const band = terms.rateBands.find((item) => item.minMonths <= tenure && tenure <= item.maxMonths &&
    amount.gte(item.minAmount) && amount.lte(item.maxAmount));
  if (!band) throw new Error('NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS');
  const opened = depositCalendarDay(input.openedOn);
  const maturity = plusMonths(opened, tenure, terms.monthEnd === 'PRESERVE_END');
  const payoutDate = new Date(maturity);
  if (terms.calendar.maturityShift === 'NEXT_WORKING_DAY') {
    while (!working(terms, payoutDate)) payoutDate.setUTCDate(payoutDate.getUTCDate() + 1);
  }
  const contributions = scheduledContributions(terms, opened, maturity, amount.toFixed(2));
  const months = terms.payoutFrequency === 'MATURITY' ? tenure : payoutMonths[terms.payoutFrequency];
  const payouts = [];
  let prior = new DepositDecimal(0);
  for (let offset = Math.min(months, tenure); ; offset = Math.min(offset + months, tenure)) {
    const end = plusMonths(opened, offset, terms.monthEnd === 'PRESERVE_END');
    const gross = terms.calculation === 'SIMPLE_ACTUAL_365'
      ? actualDepositInterest(contributions, toDate(end), band.annualRate, terms.rounding)
      : terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365'
        ? compoundQuarterlyDepositInterest(
          input.openedOn,
          toDate(end),
          amount.toFixed(2),
          band.annualRate,
          terms.rounding,
          terms.monthEnd === 'PRESERVE_END',
        )
        : amount.times(band.annualRate).times(offset).div(1200).toDecimalPlaces(2,
          terms.rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN);
    payouts.push({ date: toDate(offset === tenure ? payoutDate : end), grossInterest: gross.minus(prior).toFixed(2) });
    prior = gross;
    if (offset === tenure) break;
  }
  return {
    openedOn: input.openedOn,
    maturityDate: toDate(maturity),
    maturityPayoutDate: toDate(payoutDate),
    tenureMonths: tenure, annualRate: band.annualRate, calculation: terms.calculation, rounding: terms.rounding,
    calendarVersion: terms.calendar.version, contributions, payouts,
    plannedPrincipal: amount.times(contributions.length).toFixed(2), grossInterest: prior.toFixed(2),
    tax: null, netPayout: null,
  };
}

/**
 * Versioned scheme quote. Legacy payload order and shape are immutable.
 * V2 binds all economic terms (including raw policy proposals) in a new domain.
 */
export function calculateDepositPreview(
  terms: NidhiDepositTerms, input: { openedOn: string; tenureMonths: number; amount: string },
) {
  if (!isDepositV2(terms)) return calculateLegacyDepositPreview(terms, input);
  const tenure = depositMonths.parse(input.tenureMonths);
  const amount = new DepositDecimal(nidhiMoney.parse(input.amount));
  if (tenure < terms.minimumMonths || tenure > terms.maximumMonths ||
      amount.lt(terms.minimumAmount) || amount.gt(terms.maximumAmount) ||
      (terms.allowedTenures && !terms.allowedTenures.includes(tenure)) ||
      (terms.amountIncrement && (!new DepositDecimal(terms.amountIncrement).gt(0) ||
        !amount.minus(terms.minimumAmount).mod(terms.amountIncrement).eq(0)))) {
    throw new Error('NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS');
  }
  const bands = terms.rateBands.filter(band => band.minMonths <= tenure && tenure <= band.maxMonths &&
    amount.gte(band.minAmount) && amount.lte(band.maxAmount));
  if (bands.length !== 1) throw new Error('NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS');
  const projection = calculateDepositV2Projection(depositV2Config(terms), {
    openedOn: input.openedOn, tenureMonths: tenure, amount: amount.toFixed(2), annualRate: bands[0].annualRate,
  });
  return {
    ...projection,
    calculation: 'DEPOSIT_V2' as const,
    schemeTerms: terms,
  };
}

/** Shared actual-earned dispatcher used by servicing, reports, accrual and corrections. */
export function cumulativeDepositInterest(
  terms: NidhiDepositTerms, quote: ReturnType<typeof calculateDepositPreview>,
  through: string, contributions: readonly DatedContribution[],
) {
  if (isDepositV2(terms)) {
    if (quote.calculation !== 'DEPOSIT_V2') throw new Error('NIDHI_DEPOSIT_CONTRACT_MISMATCH');
    return new DepositDecimal(calculateDepositV2Position(depositV2Config(terms), {
      openedOn: quote.openedOn, tenureMonths: quote.tenureMonths, annualRate: quote.annualRate,
      through, contributions: contributions.filter(row => row.valueDate < through).map(({ valueDate, amount }) => ({ valueDate, amount })),
    }).grossInterest);
  }
  if (quote.calculation === 'DEPOSIT_V2') throw new Error('NIDHI_DEPOSIT_CONTRACT_MISMATCH');
  if (terms.calculation === 'SIMPLE_EQUAL_MONTHS') {
    const payoutThrough = through === quote.maturityDate ? quote.maturityPayoutDate : through;
    return quote.payouts.filter(row => row.date <= payoutThrough)
      .reduce((sum, row) => sum.plus(row.grossInterest), new DepositDecimal(0));
  }
  if (terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365') {
    return compoundQuarterlyDepositInterest(quote.openedOn, through,
      contributions.filter(row => row.valueDate < through).reduce((sum, row) => sum.plus(row.amount), new DepositDecimal(0)).toFixed(2),
      quote.annualRate, terms.rounding, terms.monthEnd === 'PRESERVE_END');
  }
  return actualDepositInterest(contributions, through, quote.annualRate, terms.rounding);
}

export function depositQuoteHash(versionId: string, preview: ReturnType<typeof calculateDepositPreview>) {
  return createHash('sha256').update(JSON.stringify(preview.calculation === 'DEPOSIT_V2'
    ? { hashVersion: 'DEPOSIT_CONTRACT_V2', versionId, preview }
    : { versionId, preview })).digest('hex');
}
