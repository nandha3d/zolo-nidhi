import { Prisma } from '@prisma/client';

const Decimal = Prisma.Decimal.clone({ precision: 34 });
const DAY_MS = 86_400_000;

/**
 * Pure server-side calculators & chronological timeline builders for
 * NidhiCore Deposits (FD / RD) and Secured Loans.
 * All UI screens and PDF/CSV exports render these values directly (STABLE-8).
 */

export type TimelineEventType =
  | 'OPENED'
  | 'DISBURSED'
  | 'DEPOSIT'
  | 'ADDITIONAL_DEPOSIT'
  | 'REFUND'
  | 'REPAYMENT'
  | 'INTEREST_ACCRUED'
  | 'INTEREST_PAYOUT'
  | 'REVERSAL'
  | 'MATURITY_PROJECTED';

export type AccountTimelineRow = {
  date: string;
  eventType: TimelineEventType;
  label: string;
  reference: string;
  depositAmount: string;
  withdrawalAmount: string;
  interestAmount: string;
  principalBalance: string;
  cumulativeDeposited: string;
  cumulativeInterest: string;
  accumulatedBalance: string;
  status: string;
};

export type RdFormulaComparison = {
  chartUnitQuarterlyRounded: string;
  exactQuarterlyCompound: string;
  simpleEqualMonth: string;
  actual365Simple: string;
  chartVarianceVsSimple: string;
  methodologyNote: string;
};

function parseUtcDay(isoDate: string): Date {
  return new Date(`${isoDate.slice(0, 10)}T00:00:00.000Z`);
}

function toIsoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.max(0, Math.floor((parseUtcDay(toIso).getTime() - parseUtcDay(fromIso).getTime()) / DAY_MS));
}

function addMonthsIso(isoDate: string, months: number): string {
  const d = parseUtcDay(isoDate);
  const anchor = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months + 1, 0);
  d.setUTCDate(Math.min(anchor, d.getUTCDate()));
  return toIsoDay(d);
}

/**
 * Standard Indian Bank RD quarterly compounding formula:
 * For each monthly deposit k = 1..n (deposited at start of month),
 * maturity = SUM(P * (1 + r/400)^(k/3)).
 *
 * NOTE: The TRIAL SHEET.xlsx maturity chart matches ROUND(unit100, 0) * (P / 100)
 * across all 13 rows (100..20000) for 12m@9% (1260), 24m@10% (2664), 36m@11% (4274).
 */
export function computeRdChartComparison(
  monthlyAmount: string | number,
  tenureMonths: number,
  annualRatePct: string | number,
  openedOnIso: string,
): RdFormulaComparison {
  const p = Number(monthlyAmount);
  const rPct = Number(annualRatePct);
  const n = Math.max(1, Math.trunc(tenureMonths));

  let unit100 = 0;
  let exactQc = 0;
  for (let i = 1; i <= n; i += 1) {
    const factor = Math.pow(1 + rPct / 400, i / 3);
    unit100 += 100 * factor;
    exactQc += p * factor;
  }
  const chartScaled = Math.round(unit100) * (p / 100);
  const simpleEq = p * n + (p * rPct * ((n * (n + 1)) / 2)) / 1200;

  const maturityIso = addMonthsIso(openedOnIso, n);
  const maturityMs = parseUtcDay(maturityIso).getTime();
  let act365Int = 0;
  for (let offset = 0; offset < n; offset += 1) {
    const depIso = addMonthsIso(openedOnIso, offset);
    const days = Math.max(0, (maturityMs - parseUtcDay(depIso).getTime()) / DAY_MS);
    act365Int += (p * days * rPct) / 36500;
  }
  const act365Total = p * n + act365Int;

  return {
    chartUnitQuarterlyRounded: chartScaled.toFixed(2),
    exactQuarterlyCompound: exactQc.toFixed(2),
    simpleEqualMonth: simpleEq.toFixed(2),
    actual365Simple: act365Total.toFixed(2),
    chartVarianceVsSimple: (chartScaled - simpleEq).toFixed(2),
    methodologyNote: 'Chart matches Indian quarterly compounding on Rs.100 unit rounded to nearest rupee, scaled by (Monthly/100). Confirm final methodology before migration.',
  };
}

export type DepositTimelineInput = {
  kind: string;
  openedOn: string;
  maturityDate: string;
  businessDate: string;
  annualRate: string;
  contractedAmount: string;
  tenureMonths: number;
  contributions: Array<{
    date: string;
    amount: string;
    reference: string;
    reversed: boolean;
    eventKind?: string;
  }>;
  accrualsPosted: Array<{
    date: string;
    amount: string;
    reference?: string;
  }>;
  payoutsPaid: Array<{
    date: string;
    amount: string;
    reference: string;
  }>;
  projectedMaturityInterest: string;
  scheduledTotalPrincipal: string;
};

export type DepositAsOfMetrics = {
  totalDepositedTillDate: string;
  totalRefundedTillDate: string;
  netPrincipalTillDate: string;
  accruedInterestPosted: string;
  calculatedInterestTillDate: string;
  interestAlreadyPaid: string;
  accumulatedTillDate: string;
  projectedMaturityValue: string;
  daysElapsed: number;
  daysRemaining: number;
  monthlyInterestEstimate: string;
  rdComparison: RdFormulaComparison | null;
};

export function buildDepositTimelineAndMetrics(input: DepositTimelineInput): {
  timeline: AccountTimelineRow[];
  asOfMetrics: DepositAsOfMetrics;
} {
  const rate = new Decimal(input.annualRate || '0');
  const effectiveAsOf = input.businessDate;
  const activeContribs = input.contributions
    .filter((c) => !c.reversed)
    .sort((a, b) => a.date.localeCompare(b.date));

  type RawEvent = {
    date: string;
    order: number;
    eventType: TimelineEventType;
    label: string;
    reference: string;
    deposit: InstanceType<typeof Decimal>;
    withdrawal: InstanceType<typeof Decimal>;
    interest: InstanceType<typeof Decimal>;
    status: string;
  };

  const events: RawEvent[] = [];

  events.push({
    date: input.openedOn,
    order: 0,
    eventType: 'OPENED',
    label: `${input.kind} Account Opened (${input.annualRate}% p.a., ${input.tenureMonths}m)`,
    reference: 'OPENING',
    deposit: new Decimal(0),
    withdrawal: new Decimal(0),
    interest: new Decimal(0),
    status: 'POSTED',
  });

  let seenInitialDeposit = false;
  for (const c of input.contributions) {
    const amt = new Decimal(c.amount || '0');
    if (c.reversed) {
      events.push({
        date: c.date,
        order: 2,
        eventType: 'REVERSAL',
        label: 'Reversed contribution',
        reference: c.reference,
        deposit: new Decimal(0),
        withdrawal: amt.abs(),
        interest: new Decimal(0),
        status: 'REVERSED',
      });
      continue;
    }
    if (amt.isNegative()) {
      events.push({
        date: c.date,
        order: 2,
        eventType: 'REFUND',
        label: 'Withdrawal / Refund',
        reference: c.reference,
        deposit: new Decimal(0),
        withdrawal: amt.abs(),
        interest: new Decimal(0),
        status: 'POSTED',
      });
    } else {
      const isAdditional = input.kind === 'FD' && seenInitialDeposit;
      seenInitialDeposit = true;
      events.push({
        date: c.date,
        order: 1,
        eventType: isAdditional ? 'ADDITIONAL_DEPOSIT' : 'DEPOSIT',
        label: isAdditional ? 'Additional Deposit Tranche' : input.kind === 'RD' ? 'RD Instalment Deposit' : 'Initial Deposit Placement',
        reference: c.reference,
        deposit: amt,
        withdrawal: new Decimal(0),
        interest: new Decimal(0),
        status: 'POSTED',
      });
    }
  }

  for (const p of input.payoutsPaid) {
    const amt = new Decimal(p.amount || '0');
    events.push({
      date: p.date,
      order: 4,
      eventType: 'INTEREST_PAYOUT',
      label: 'Interest Payout Settled',
      reference: p.reference,
      deposit: new Decimal(0),
      withdrawal: amt,
      interest: new Decimal(0),
      status: 'PAID',
    });
  }

  // Monthly interest accrual checkpoints up to businessDate (or maturity if earlier)
  const capDate = effectiveAsOf < input.maturityDate ? effectiveAsOf : input.maturityDate;
  const accruedPostedTotal = input.accrualsPosted
    .filter((a) => a.date <= effectiveAsOf)
    .reduce((sum, a) => sum.plus(a.amount || '0'), new Decimal(0));

  let calculatedInterestTotal = new Decimal(0);
  if (activeContribs.length > 0 && capDate >= input.openedOn) {
    // Walk month-end / anniversary checkpoints from openedOn through capDate
    let priorDate = input.openedOn;
    let runningInt = new Decimal(0);
    const checkpoints: string[] = [];
    for (let m = 1; m <= Math.max(input.tenureMonths, 120); m += 1) {
      const cp = addMonthsIso(input.openedOn, m);
      if (cp <= capDate) {
        checkpoints.push(cp);
      } else {
        break;
      }
    }
    if (capDate > (checkpoints.at(-1) ?? input.openedOn)) {
      checkpoints.push(capDate);
    }

    for (const cp of checkpoints) {
      const segDays = daysBetween(priorDate, cp);
      if (segDays > 0) {
        const eligiblePrincipal = activeContribs
          .filter((c) => c.date <= priorDate || (priorDate === input.openedOn && c.date === input.openedOn))
          .reduce((s, c) => s.plus(c.amount || '0'), new Decimal(0));
        // Contributions made strictly inside (priorDate, cp]
        let midBonus = new Decimal(0);
        for (const c of activeContribs) {
          if (c.date > priorDate && c.date <= cp) {
            const cDays = daysBetween(c.date, cp);
            midBonus = midBonus.plus(new Decimal(c.amount || '0').times(cDays).times(rate).div(36500));
          }
        }
        const segInt = eligiblePrincipal.times(segDays).times(rate).div(36500).plus(midBonus)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        runningInt = runningInt.plus(segInt);
        if (segInt.gt(0)) {
          events.push({
            date: cp,
            order: 3,
            eventType: 'INTEREST_ACCRUED',
            label: `Interest Accrued (${segDays}d @ ${input.annualRate}% p.a.)`,
            reference: `ACCR-${cp}`,
            deposit: new Decimal(0),
            withdrawal: new Decimal(0),
            interest: segInt,
            status: cp <= effectiveAsOf ? 'ACCRUED' : 'PROJECTED',
          });
        }
      }
      priorDate = cp;
    }
    calculatedInterestTotal = runningInt;
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);

  let cumDep = new Decimal(0);
  let cumWdr = new Decimal(0);
  let cumInt = new Decimal(0);
  let prinBal = new Decimal(0);

  const timeline: AccountTimelineRow[] = events.map((ev) => {
    if (ev.eventType === 'DEPOSIT' || ev.eventType === 'ADDITIONAL_DEPOSIT') {
      cumDep = cumDep.plus(ev.deposit);
      prinBal = prinBal.plus(ev.deposit);
    } else if (ev.eventType === 'REFUND' || ev.eventType === 'REVERSAL') {
      if (ev.eventType === 'REFUND') {
        cumWdr = cumWdr.plus(ev.withdrawal);
        prinBal = Decimal.max(0, prinBal.minus(ev.withdrawal));
      }
    } else if (ev.eventType === 'INTEREST_ACCRUED') {
      cumInt = cumInt.plus(ev.interest);
    }
    const accumulated = prinBal.plus(cumInt);
    return {
      date: ev.date,
      eventType: ev.eventType,
      label: ev.label,
      reference: ev.reference,
      depositAmount: ev.deposit.toFixed(2),
      withdrawalAmount: ev.withdrawal.toFixed(2),
      interestAmount: ev.interest.toFixed(2),
      principalBalance: prinBal.toFixed(2),
      cumulativeDeposited: cumDep.toFixed(2),
      cumulativeInterest: cumInt.toFixed(2),
      accumulatedBalance: accumulated.toFixed(2),
      status: ev.status,
    };
  });

  const interestPaidTotal = input.payoutsPaid
    .filter((p) => p.date <= effectiveAsOf)
    .reduce((s, p) => s.plus(p.amount || '0'), new Decimal(0));

  const projectedMaturityValue = new Decimal(input.scheduledTotalPrincipal || '0')
    .plus(input.projectedMaturityInterest || '0');

  timeline.push({
    date: input.maturityDate,
    eventType: 'MATURITY_PROJECTED',
    label: 'Contractual Maturity (Projected)',
    reference: 'MATURITY',
    depositAmount: '0.00',
    withdrawalAmount: '0.00',
    interestAmount: new Decimal(input.projectedMaturityInterest || '0').toFixed(2),
    principalBalance: new Decimal(input.scheduledTotalPrincipal || '0').toFixed(2),
    cumulativeDeposited: new Decimal(input.scheduledTotalPrincipal || '0').toFixed(2),
    cumulativeInterest: new Decimal(input.projectedMaturityInterest || '0').toFixed(2),
    accumulatedBalance: projectedMaturityValue.toFixed(2),
    status: effectiveAsOf >= input.maturityDate ? 'MATURED' : 'PROJECTED',
  });

  const monthlyInterestEstimate = prinBal.times(rate).div(1200).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const rdComparison = input.kind === 'RD'
    ? computeRdChartComparison(input.contractedAmount, input.tenureMonths, input.annualRate, input.openedOn)
    : null;

  return {
    timeline,
    asOfMetrics: {
      totalDepositedTillDate: cumDep.toFixed(2),
      totalRefundedTillDate: cumWdr.toFixed(2),
      netPrincipalTillDate: prinBal.toFixed(2),
      accruedInterestPosted: accruedPostedTotal.toFixed(2),
      calculatedInterestTillDate: calculatedInterestTotal.toFixed(2),
      interestAlreadyPaid: interestPaidTotal.toFixed(2),
      accumulatedTillDate: Decimal.max(0, prinBal.plus(calculatedInterestTotal).minus(interestPaidTotal)).toFixed(2),
      projectedMaturityValue: projectedMaturityValue.toFixed(2),
      daysElapsed: daysBetween(input.openedOn, capDate),
      daysRemaining: daysBetween(effectiveAsOf, input.maturityDate),
      monthlyInterestEstimate: monthlyInterestEstimate.toFixed(2),
      rdComparison,
    },
  };
}

export type LoanTimelineInput = {
  startDate: string;
  businessDate: string;
  annualRatePct: string;
  tenureMonths: number;
  principal: string;
  v2?: {
    maturityDate: string;
    earnedCheckpoints: Array<{ date: string; totalEarned: string }>;
  };
  disbursements: Array<{ date: string; amount: string; reference: string }>;
  repayments: Array<{
    date: string;
    totalAmount: string;
    principalAmount: string;
    interestAmount: string;
    penaltyAmount: string;
    reference: string;
    status: string;
  }>;
};

export type LoanTimelineMetrics = {
  sanctionedPrincipal: string;
  totalDisbursedTillDate: string;
  principalPaidTillDate: string;
  interestPaidTillDate: string;
  penaltyPaidTillDate: string;
  totalPaidTillDate: string;
  calculatedInterestTillDate: string;
  outstandingPrincipal: string;
  interestPendingTillDate: string;
  totalAccumulatedDueTillDate: string;
  daysElapsed: number;
  maturityDate: string;
};

export function buildLoanTimelineAndMetrics(input: LoanTimelineInput): {
  timeline: AccountTimelineRow[];
  metrics: LoanTimelineMetrics;
} {
  const rate = new Decimal(input.annualRatePct || '0');
  const maturityDate = input.v2?.maturityDate ?? addMonthsIso(input.startDate, Math.max(1, input.tenureMonths));
  const effectiveAsOf = input.businessDate;

  type RawEvent = {
    date: string;
    order: number;
    eventType: TimelineEventType;
    label: string;
    reference: string;
    disbursed: InstanceType<typeof Decimal>;
    principalPaid: InstanceType<typeof Decimal>;
    interestAccrued: InstanceType<typeof Decimal>;
    interestPaid: InstanceType<typeof Decimal>;
    status: string;
  };

  const events: RawEvent[] = [];
  const disbList = input.v2 || input.disbursements.length > 0
    ? [...input.disbursements].sort((a, b) => a.date.localeCompare(b.date))
    : [{ date: input.startDate, amount: input.principal, reference: 'SANCTION-DISBURSAL' }];

  for (let i = 0; i < disbList.length; i += 1) {
    const d = disbList[i]!;
    events.push({
      date: d.date,
      order: 0,
      eventType: 'DISBURSED',
      label: i === 0 ? 'Loan Disbursed (Initial Tranche)' : `Additional Disbursal Tranche #${i + 1}`,
      reference: d.reference,
      disbursed: new Decimal(d.amount || '0'),
      principalPaid: new Decimal(0),
      interestAccrued: new Decimal(0),
      interestPaid: new Decimal(0),
      status: 'POSTED',
    });
  }

  for (const r of input.repayments) {
    events.push({
      date: r.date,
      order: 2,
      eventType: 'REPAYMENT',
      label: `Repayment (P: ${r.principalAmount} | I: ${r.interestAmount}${Number(r.penaltyAmount) > 0 ? ` | Pen: ${r.penaltyAmount}` : ''})`,
      reference: r.reference,
      disbursed: new Decimal(0),
      principalPaid: new Decimal(r.principalAmount || '0'),
      interestAccrued: new Decimal(0),
      interestPaid: new Decimal(r.interestAmount || '0'),
      status: r.status || 'PAID',
    });
  }

  // Monthly interest accrual checkpoints on outstanding principal up to businessDate
  if (input.v2) {
    let previous = new Decimal(0);
    for (const { date, totalEarned } of input.v2.earnedCheckpoints) {
      const cumulative = new Decimal(totalEarned);
      const amount = cumulative.minus(previous);
      previous = cumulative;
      if (amount.isZero()) continue;
      events.push({ date, order: 1, eventType: 'INTEREST_ACCRUED', label: 'INTEREST_ACCRUED', reference: date,
        disbursed: new Decimal(0), principalPaid: new Decimal(0), interestAccrued: amount, interestPaid: new Decimal(0), status: 'CALCULATED' });
    }
  } else if (effectiveAsOf >= input.startDate) {
    let priorDate = input.startDate;
    const checkpoints: string[] = [];
    for (let m = 1; m <= Math.max(input.tenureMonths, 120); m += 1) {
      const cp = addMonthsIso(input.startDate, m);
      if (cp <= effectiveAsOf) checkpoints.push(cp);
      else break;
    }
    if (effectiveAsOf > (checkpoints.at(-1) ?? input.startDate)) {
      checkpoints.push(effectiveAsOf);
    }

    for (const cp of checkpoints) {
      const segDays = daysBetween(priorDate, cp);
      if (segDays > 0) {
        const disbursedBefore = disbList
          .filter((d) => d.date <= priorDate)
          .reduce((s, d) => s.plus(d.amount || '0'), new Decimal(0));
        const paidBefore = input.repayments
          .filter((r) => r.date <= priorDate && r.status !== 'REVERSED')
          .reduce((s, r) => s.plus(r.principalAmount || '0'), new Decimal(0));
        const openingBal = Decimal.max(0, disbursedBefore.minus(paidBefore));
        let midTrancheInterest = new Decimal(0);
        for (const d of disbList) {
          if (d.date > priorDate && d.date <= cp) {
            const dDays = daysBetween(d.date, cp);
            midTrancheInterest = midTrancheInterest.plus(new Decimal(d.amount || '0').times(dDays).times(rate).div(36500));
          }
        }
        const segInt = openingBal.times(segDays).times(rate).div(36500).plus(midTrancheInterest)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        if (segInt.gt(0)) {
          events.push({
            date: cp,
            order: 1,
            eventType: 'INTEREST_ACCRUED',
            label: `Interest Accrued (${segDays}d @ ${input.annualRatePct}% p.a.)`,
            reference: `INT-${cp}`,
            disbursed: new Decimal(0),
            principalPaid: new Decimal(0),
            interestAccrued: segInt,
            interestPaid: new Decimal(0),
            status: 'ACCRUED',
          });
        }
      }
      priorDate = cp;
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);

  let cumDisb = new Decimal(0);
  let cumPrinPaid = new Decimal(0);
  let cumIntAccr = new Decimal(0);
  let cumIntPaid = new Decimal(0);

  const timeline: AccountTimelineRow[] = events.map((ev) => {
    cumDisb = cumDisb.plus(ev.disbursed);
    cumPrinPaid = cumPrinPaid.plus(ev.principalPaid);
    cumIntAccr = cumIntAccr.plus(ev.interestAccrued);
    cumIntPaid = cumIntPaid.plus(ev.interestPaid);

    const prinBal = Decimal.max(0, cumDisb.minus(cumPrinPaid));
    const intPending = Decimal.max(0, cumIntAccr.minus(cumIntPaid));
    const totalPaid = ev.principalPaid.plus(ev.interestPaid);

    return {
      date: ev.date,
      eventType: ev.eventType,
      label: ev.label,
      reference: ev.reference,
      depositAmount: ev.disbursed.toFixed(2),
      withdrawalAmount: totalPaid.toFixed(2),
      interestAmount: ev.interestAccrued.toFixed(2),
      principalBalance: prinBal.toFixed(2),
      cumulativeDeposited: cumDisb.toFixed(2),
      cumulativeInterest: cumIntAccr.toFixed(2),
      accumulatedBalance: prinBal.plus(intPending).toFixed(2),
      status: ev.status,
    };
  });

  const penaltyPaid = input.repayments
    .filter((r) => r.status !== 'REVERSED')
    .reduce((s, r) => s.plus(r.penaltyAmount || '0'), new Decimal(0));
  const outstandingPrincipal = Decimal.max(0, cumDisb.minus(cumPrinPaid));
  const interestPending = Decimal.max(0, cumIntAccr.minus(cumIntPaid));

  return {
    timeline,
    metrics: {
      sanctionedPrincipal: new Decimal(input.principal || '0').toFixed(2),
      totalDisbursedTillDate: cumDisb.toFixed(2),
      principalPaidTillDate: cumPrinPaid.toFixed(2),
      interestPaidTillDate: cumIntPaid.toFixed(2),
      penaltyPaidTillDate: penaltyPaid.toFixed(2),
      totalPaidTillDate: cumPrinPaid.plus(cumIntPaid).plus(penaltyPaid).toFixed(2),
      calculatedInterestTillDate: cumIntAccr.toFixed(2),
      outstandingPrincipal: outstandingPrincipal.toFixed(2),
      interestPendingTillDate: interestPending.toFixed(2),
      totalAccumulatedDueTillDate: outstandingPrincipal.plus(interestPending).toFixed(2),
      daysElapsed: daysBetween(input.startDate, effectiveAsOf),
      maturityDate,
    },
  };
}
