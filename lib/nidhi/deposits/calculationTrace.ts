import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { nidhiMoney } from '../approvalIntent';
import { calculateDepositPreview, depositCalendarDay } from './calculation';
import { DepositDecimal, type NidhiDepositTerms } from './terms';

const Decimal = Prisma.Decimal.clone({ precision: 40 });
const dayMilliseconds = 86_400_000;

export type DepositTraceStep = {
  stepNo: number;
  fromDate: string;
  toDate: string;
  days: number;
  principalBase: string;
  annualRate: string;
  periodInterest: string;
  cumulativeInterest: string;
};

export type DepositCalculationTrace = {
  kind: 'DEPOSIT';
  caSignoffStatus: 'pending CA/CS signature';
  formula: NidhiDepositTerms['calculation'];
  rounding: NidhiDepositTerms['rounding'];
  calendarVersion: string;
  openedOn: string;
  maturityDate: string;
  maturityPayoutDate: string;
  tenureMonths: number;
  annualRate: string;
  plannedPrincipal: string;
  grossInterest: string;
  steps: DepositTraceStep[];
  maskedSubjectRef: string;
  traceHash: string;
  calculationEngineVersion?: 'DEPOSIT_V2';
  v2Segments?: ReturnType<typeof import('./calculationV2').calculateDepositV2Projection>['trace'];
};

export function maskTraceIdentifier(value: string | null | undefined, visible = 4): string {
  const raw = (value ?? '').trim();
  if (!raw) return 'synthetic-member';
  if (raw.length <= visible) return '*'.repeat(raw.length);
  return `${'*'.repeat(Math.max(4, raw.length - visible))}${raw.slice(-visible)}`;
}

export function buildDepositCalculationTrace(
  terms: NidhiDepositTerms,
  input: { openedOn: string; tenureMonths: number; amount: string; subjectRef?: string },
): DepositCalculationTrace {
  const preview = calculateDepositPreview(terms, input);
  if (preview.calculation === 'DEPOSIT_V2') {
    let earned = new DepositDecimal(0);
    const mode = terms.rounding === 'HALF_UP' ? DepositDecimal.ROUND_HALF_UP : DepositDecimal.ROUND_HALF_EVEN;
    const steps = preview.trace.map((segment, index) => {
      const previous = earned;
      earned = new DepositDecimal(segment.cumulativeGrossInterest);
      return { stepNo: index + 1, fromDate: segment.fromDate, toDate: segment.toDate,
        days: segment.days, principalBase: segment.eligibleBase, annualRate: preview.annualRate,
        periodInterest: earned.minus(previous).toDecimalPlaces(2, mode).toFixed(2), cumulativeInterest: earned.toFixed(2) };
    });
    const core = { calculationEngineVersion: 'DEPOSIT_V2' as const, formula: preview.calculation, rounding: terms.rounding,
      calendarVersion: preview.calendarVersion, openedOn: preview.openedOn, maturityDate: preview.maturityDate,
      maturityPayoutDate: preview.maturityPayoutDate, tenureMonths: preview.tenureMonths, annualRate: preview.annualRate,
      plannedPrincipal: preview.plannedPrincipal, grossInterest: preview.grossInterest, steps, v2Segments: preview.trace };
    return { kind: 'DEPOSIT', caSignoffStatus: 'pending CA/CS signature', ...core,
      maskedSubjectRef: maskTraceIdentifier(input.subjectRef), traceHash: createHash('sha256').update(JSON.stringify(core)).digest('hex') };
  }
  const steps: DepositTraceStep[] = [];
  let cumulative = new DepositDecimal(0);
  let prevDate = preview.openedOn;
  const principalBase = new DepositDecimal(nidhiMoney.parse(input.amount));

  for (let i = 0; i < preview.payouts.length; i++) {
    const payout = preview.payouts[i];
    const startMs = depositCalendarDay(prevDate).getTime();
    const endMs = depositCalendarDay(payout.date).getTime();
    const days = Math.max(0, Math.round((endMs - startMs) / dayMilliseconds));
    const contributionsUpToEnd = preview.contributions
      .filter((c) => c.valueDate < payout.date)
      .reduce((sum, c) => sum.plus(c.amount), new DepositDecimal(0));
    const baseForStep =
      terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365'
        ? principalBase.plus(cumulative)
        : terms.contributionFrequency === 'LUMP_SUM'
          ? principalBase
          : contributionsUpToEnd;

    cumulative = cumulative.plus(payout.grossInterest);
    steps.push({
      stepNo: i + 1,
      fromDate: prevDate,
      toDate: payout.date,
      days,
      principalBase: baseForStep.toFixed(2),
      annualRate: preview.annualRate,
      periodInterest: payout.grossInterest,
      cumulativeInterest: cumulative.toFixed(2),
    });
    prevDate = payout.date;
  }

  const traceCore = {
    formula: terms.calculation,
    rounding: terms.rounding,
    calendarVersion: preview.calendarVersion,
    openedOn: preview.openedOn,
    maturityDate: preview.maturityDate,
    maturityPayoutDate: preview.maturityPayoutDate,
    tenureMonths: preview.tenureMonths,
    annualRate: preview.annualRate,
    plannedPrincipal: preview.plannedPrincipal,
    grossInterest: preview.grossInterest,
    steps,
  };

  return {
    kind: 'DEPOSIT',
    caSignoffStatus: 'pending CA/CS signature',
    ...traceCore,
    maskedSubjectRef: maskTraceIdentifier(input.subjectRef),
    traceHash: createHash('sha256').update(JSON.stringify(traceCore)).digest('hex'),
  };
}

export type LoanTraceStep = {
  instalmentNo: number;
  dueDate: string;
  openingPrincipal: string;
  principalComponent: string;
  interestComponent: string;
  totalDue: string;
  closingPrincipal: string;
};

export type LoanCalculationTrace = {
  kind: 'LOAN_REDUCING_BALANCE';
  caSignoffStatus: 'pending CA/CS signature';
  formula: 'EQUAL_MONTH_SIMPLE_REDUCING_BALANCE';
  rounding: 'HALF_UP';
  allocationOrder: readonly string[];
  financedPrincipal: string;
  annualRatePct: string;
  tenureMonths: number;
  startDate: string;
  totalPrincipalScheduled: string;
  totalInterestScheduled: string;
  totalPayable: string;
  principalReconciled: boolean;
  steps: LoanTraceStep[];
  maskedSubjectRef: string;
  traceHash: string;
};

export function buildLoanCalculationTrace(input: {
  principal: string;
  annualRatePct: string | number;
  tenureMonths: number;
  startDate: string;
  allocationOrder?: readonly string[];
  subjectRef?: string;
}): LoanCalculationTrace {
  const principal = new Decimal(nidhiMoney.parse(input.principal));
  if (principal.lte(0)) throw new Error('NIDHI_TRACE_PRINCIPAL_INVALID');
  const tenure = Math.trunc(input.tenureMonths);
  if (!Number.isInteger(tenure) || tenure < 1 || tenure > 120) throw new Error('NIDHI_TRACE_TENURE_INVALID');
  const rate = new Decimal(input.annualRatePct);
  if (rate.lt(0)) throw new Error('NIDHI_TRACE_RATE_INVALID');
  const start = depositCalendarDay(input.startDate);

  const basePrincipalPerMonth = principal.div(tenure).toDecimalPlaces(2, Decimal.ROUND_DOWN);
  let remaining = principal;
  let totalInterest = new Decimal(0);
  let totalPrincipalScheduled = new Decimal(0);
  const steps: LoanTraceStep[] = [];

  for (let i = 1; i <= tenure; i++) {
    const due = new Date(start);
    due.setUTCMonth(due.getUTCMonth() + i);
    const opening = remaining;
    const interest = opening.times(rate).div(1200).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const principalComponent = i === tenure ? remaining : basePrincipalPerMonth;
    const closing = remaining.minus(principalComponent);
    remaining = closing;
    totalInterest = totalInterest.plus(interest);
    totalPrincipalScheduled = totalPrincipalScheduled.plus(principalComponent);

    steps.push({
      instalmentNo: i,
      dueDate: due.toISOString().slice(0, 10),
      openingPrincipal: opening.toFixed(2),
      principalComponent: principalComponent.toFixed(2),
      interestComponent: interest.toFixed(2),
      totalDue: principalComponent.plus(interest).toFixed(2),
      closingPrincipal: closing.toFixed(2),
    });
  }

  const allocationOrder = input.allocationOrder ?? ['PENALTY', 'INTEREST', 'PRINCIPAL'];
  const traceCore = {
    formula: 'EQUAL_MONTH_SIMPLE_REDUCING_BALANCE' as const,
    rounding: 'HALF_UP' as const,
    allocationOrder,
    financedPrincipal: principal.toFixed(2),
    annualRatePct: rate.toFixed(6),
    tenureMonths: tenure,
    startDate: input.startDate,
    totalPrincipalScheduled: totalPrincipalScheduled.toFixed(2),
    totalInterestScheduled: totalInterest.toFixed(2),
    totalPayable: totalPrincipalScheduled.plus(totalInterest).toFixed(2),
    principalReconciled: totalPrincipalScheduled.eq(principal),
    steps,
  };

  return {
    kind: 'LOAN_REDUCING_BALANCE',
    caSignoffStatus: 'pending CA/CS signature',
    ...traceCore,
    maskedSubjectRef: maskTraceIdentifier(input.subjectRef),
    traceHash: createHash('sha256').update(JSON.stringify(traceCore)).digest('hex'),
  };
}

export type WithholdingTraceResult = {
  kind: 'WITHHOLDING_TDS';
  caSignoffStatus: 'pending CA/CS signature';
  grossAmount: string;
  priorGross: string;
  priorTax: string;
  cumulativeGross: string;
  thresholdAmount: string;
  appliedRatePct: string;
  taxAmount: string;
  netAmount: string;
  reconciled: boolean;
  reason: 'DECLARATION_15G_15H_EXEMPT' | 'MISSING_PAN_ELEVATED_RATE' | 'THRESHOLD_EXCEEDED' | 'BELOW_THRESHOLD';
  requiresReview: boolean;
  maskedSubjectRef: string;
  traceHash: string;
};

export function evaluateWithholdingTrace(input: {
  grossAmount: string;
  priorGross?: string;
  priorTax?: string;
  thresholdAmount: string;
  ratePct: string;
  missingPanRatePct: string;
  hasValidPan: boolean;
  declaration15G15HVerified?: boolean;
  rounding?: 'HALF_UP' | 'HALF_EVEN';
  subjectRef?: string;
}): WithholdingTraceResult {
  const gross = new Decimal(nidhiMoney.parse(input.grossAmount));
  const priorGross = new Decimal(nidhiMoney.parse(input.priorGross ?? '0.00'));
  const priorTax = new Decimal(nidhiMoney.parse(input.priorTax ?? '0.00'));
  const threshold = new Decimal(nidhiMoney.parse(input.thresholdAmount));
  const cumulative = priorGross.plus(gross);
  const mode = input.rounding === 'HALF_EVEN' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP;

  let reason: WithholdingTraceResult['reason'];
  let requiresReview = false;
  let appliedRate = new Decimal(0);
  let tax = new Decimal(0);

  if (input.declaration15G15HVerified) {
    reason = 'DECLARATION_15G_15H_EXEMPT';
  } else if (!input.hasValidPan) {
    reason = 'MISSING_PAN_ELEVATED_RATE';
    requiresReview = true;
    appliedRate = new Decimal(input.missingPanRatePct);
    const expected = cumulative.times(appliedRate).div(100).toDecimalPlaces(2, mode);
    tax = Decimal.max(0, Decimal.min(gross, expected.minus(priorTax)));
  } else if (cumulative.gt(threshold)) {
    reason = 'THRESHOLD_EXCEEDED';
    appliedRate = new Decimal(input.ratePct);
    const expected = cumulative.times(appliedRate).div(100).toDecimalPlaces(2, mode);
    tax = Decimal.max(0, Decimal.min(gross, expected.minus(priorTax)));
  } else {
    reason = 'BELOW_THRESHOLD';
    appliedRate = new Decimal(input.ratePct);
  }

  const net = gross.minus(tax);
  const core = {
    grossAmount: gross.toFixed(2),
    priorGross: priorGross.toFixed(2),
    priorTax: priorTax.toFixed(2),
    cumulativeGross: cumulative.toFixed(2),
    thresholdAmount: threshold.toFixed(2),
    appliedRatePct: appliedRate.toFixed(6),
    taxAmount: tax.toFixed(2),
    netAmount: net.toFixed(2),
    reconciled: tax.plus(net).eq(gross),
    reason,
    requiresReview,
  };

  return {
    kind: 'WITHHOLDING_TDS',
    caSignoffStatus: 'pending CA/CS signature',
    ...core,
    maskedSubjectRef: maskTraceIdentifier(input.subjectRef),
    traceHash: createHash('sha256').update(JSON.stringify(core)).digest('hex'),
  };
}

export function buildPreviewDepositTerms(input: {
  annualRate: string;
  calculation: 'COMPOUND_QUARTERLY_ACTUAL_365' | 'SIMPLE_ACTUAL_365' | 'SIMPLE_EQUAL_MONTHS';
}): NidhiDepositTerms {
  return {
    currency: 'INR',
    minimumMonths: 1,
    maximumMonths: 120,
    allowedTenures: undefined,
    minimumAmount: '1000.00',
    maximumAmount: '10000000.00',
    rateBands: [{ minMonths: 1, maxMonths: 120, minAmount: '1000.00', maxAmount: '10000000.00', annualRate: input.annualRate }],
    calculation: input.calculation,
    rounding: 'HALF_UP',
    contributionFrequency: 'LUMP_SUM',
    firstContribution: 'OPENING',
    payoutFrequency: 'MATURITY',
    monthEnd: 'PRESERVE_END',
    calendar: { version: 'preview-cal', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
    partialContributions: false,
    earlyContributions: false,
    lateContributions: false,
    closurePolicyRef: 'preview-cls',
    taxPolicyRef: 'preview-tax',
    disclosureVersionRef: 'preview-disc',
  };
}
