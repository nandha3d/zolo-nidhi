import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { NidhiPolicyActor } from '../policyStore';
import { resolveReviewedFinancialClause } from '../regulatory/financialClause';
import { wholeCalendarMonthsBetween } from '../phase3Calculators';
import { anchoredCalendarMonth } from './calculationV2';
import { DepositDecimal, depositRate, type NidhiDepositTermsV2 } from './terms';
import { closureChartDraftSchema, type ClosureChartDraft } from './closureChartSchema';
export { inspectOrdinaryClosureCoverage, type OrdinaryClosureCoverageReport } from './closureCoverage';

export const elapsedRateSchedule = z.array(z.object({
  fromMonths: z.number().int().nonnegative(),
  toMonths: z.number().int().positive(),
  annualRate: depositRate,
}).strict());

export const ruleParameters = z.object({
  lockInMonths: z.number().int().nonnegative(),
  zeroInterestUntilMonths: z.number().int().positive(),
  earlyClosureRatePenaltyPct: depositRate,
}).strict().refine(rule => rule.lockInMonths <= rule.zeroInterestUntilMonths);

type ReviewedClosureRule = z.output<typeof ruleParameters>;

export function v2ClosureElapsedMonths(openedOn: string, through: string, monthEnd: NidhiDepositTermsV2['monthEnd']) {
  const months = wholeCalendarMonthsBetween(openedOn, through);
  return through < anchoredCalendarMonth(openedOn, months, monthEnd) ? Math.max(0, months - 1) : months;
}

type ClosureRevision = Pick<Prisma.NidhiClosurePolicyRevisionGetPayload<object>,
  'makerId' | 'checkerId' | 'evidenceHash' | 'minLockInMonths' | 'noInterestBeforeMonths' |
  'penaltyRateReductionPct' | 'elapsedRateScheduleJson' | 'monthConvention' | 'sourceClauseRef'>;

export function closureTermsMatchReviewedRule(revision: Pick<ClosureRevision,
  'monthConvention' | 'minLockInMonths' | 'noInterestBeforeMonths' | 'penaltyRateReductionPct'>, rule: ReviewedClosureRule) {
  return revision.monthConvention === 'EXACT_CALENDAR_MONTH' &&
    revision.minLockInMonths === rule.lockInMonths && revision.noInterestBeforeMonths === rule.zeroInterestUntilMonths &&
    new DepositDecimal(revision.penaltyRateReductionPct).eq(rule.earlyClosureRatePenaltyPct);
}

export function matchesCompanyClosureChart(contractChart: unknown, companyChart: unknown) {
  if (!companyChart) return true;
  const company = closureChartDraftSchema.safeParse(companyChart);
  const contract = closureChartDraftSchema.safeParse(contractChart);
  return company.success && contract.success && JSON.stringify(company.data) === JSON.stringify(contract.data);
}

/**
 * A confirmed final-rate chart can take the ordinary statutory path only
 * where every offered slab produces the reviewed ordinary closure rate.
 */
export function checkEquivalentClosureChart(
  raw: unknown,
  ordinaryRates: unknown,
  rule: ReviewedClosureRule,
  maximumTenureMonths: number,
) {
  const chart = closureChartDraftSchema.safeParse(raw);
  const schedule = elapsedRateSchedule.safeParse(ordinaryRates);
  if (!chart.success || !schedule.success ||
      chart.data.rateInterpretation !== 'NOMINAL_ANNUAL_PCT' ||
      chart.data.slabMode !== 'FINAL_ANNUAL_RATE' ||
      chart.data.boundaryConvention !== 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE') return false;
  const rows = [...chart.data.rows].sort((left, right) => left.fromMonths - right.fromMonths);
  if (rows[0].fromMonths !== rule.lockInMonths || rows.at(-1)!.toMonths < maximumTenureMonths) return false;
  return rows.every((row, index) => {
    if (row.fromMonths >= row.toMonths || row.fromMonths < rule.lockInMonths ||
        (index > 0 && rows[index - 1].toMonths !== row.fromMonths)) return false;
    for (let month = row.fromMonths; month < row.toMonths; month++) {
      const result = compareOrdinaryV2Closure({
        minLockInMonths: rule.lockInMonths, noInterestBeforeMonths: rule.zeroInterestUntilMonths,
        penaltyRateReductionPct: rule.earlyClosureRatePenaltyPct, elapsedRates: schedule.data,
      }, rule, month);
      if (result.status !== 'MATCH' || !new DepositDecimal(row.ratePct).eq(result.annualRatePct)) return false;
    }
    return true;
  });
}

export function findConfirmedClosureChartSlab(chart: ClosureChartDraft, elapsedMonths: number) {
  return chart.rows.find(row => row.fromMonths <= elapsedMonths && elapsedMonths < row.toMonths);
}

/** Compare the signed economic terms independently of row ordering and decimal formatting. */
export function matchesV2ClosureRevision(terms: NidhiDepositTermsV2, revision: ClosureRevision) {
  const policy = terms.settlementPolicy;
  const closure = policy?.prematureClosure;
  const elapsedRates = elapsedRateSchedule.safeParse(revision.elapsedRateScheduleJson);
  if (!closure || !policy?.evidenceHash || !revision.checkerId || revision.checkerId === revision.makerId ||
      policy.evidenceHash !== revision.evidenceHash || !elapsedRates.success ||
      closure.minLockInMonths !== revision.minLockInMonths ||
      closure.noInterestBeforeMonths !== revision.noInterestBeforeMonths ||
      !new DepositDecimal(closure.penaltyRateReductionPct).eq(revision.penaltyRateReductionPct)) return false;
  const normalize = (rows: z.output<typeof elapsedRateSchedule>) => rows
    .map(({ fromMonths, toMonths, annualRate }) => [fromMonths, toMonths, new DepositDecimal(annualRate).toFixed(6)] as const)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]));
  if (terms.closureChartDraft && closure.policyMode === 'CLIENT_CUSTOM_SLAB') {
    const chartRates = terms.closureChartDraft.rows.map(row => ({
      fromMonths: row.fromMonths, toMonths: row.toMonths, annualRate: row.ratePct,
    }));
    return JSON.stringify(normalize(closure.elapsedRates)) === JSON.stringify(normalize(chartRates));
  }
  return JSON.stringify(normalize(closure.elapsedRates)) === JSON.stringify(normalize(elapsedRates.data));
}

export function compareOrdinaryV2Closure(
  closure: NonNullable<NonNullable<NidhiDepositTermsV2['settlementPolicy']>['prematureClosure']>,
  rule: z.output<typeof ruleParameters>,
  elapsedMonths: number,
) {
  if (elapsedMonths < rule.lockInMonths) return { status: 'LOCKED' as const };
  if (closure.minLockInMonths !== rule.lockInMonths ||
      closure.noInterestBeforeMonths !== rule.zeroInterestUntilMonths ||
      !new DepositDecimal(closure.penaltyRateReductionPct).eq(rule.earlyClosureRatePenaltyPct)) {
    return { status: 'CONFLICT' as const };
  }
  if (elapsedMonths < closure.noInterestBeforeMonths) return { status: 'MATCH' as const, annualRatePct: '0.000000' };
  const rates = closure.elapsedRates.filter(row => row.fromMonths <= elapsedMonths && elapsedMonths <= row.toMonths);
  if (rates.length !== 1) return { status: 'MISSING_RATE' as const };
  return {
    status: 'MATCH' as const,
    annualRatePct: DepositDecimal.max(0, new DepositDecimal(rates[0].annualRate)
      .minus(closure.penaltyRateReductionPct)).toFixed(6),
  };
}

export function compareV2ClosureWithReviewedRule(
  revision: ClosureRevision,
  rule: z.output<typeof ruleParameters>,
  elapsedMonths: number,
) {
  const schedule = elapsedRateSchedule.safeParse(revision.elapsedRateScheduleJson);
  if (!revision.checkerId || revision.checkerId === revision.makerId || !schedule.success) {
    return { status: 'MISSING_RATE' as const };
  }
  return compareOrdinaryV2Closure({
    minLockInMonths: rule.lockInMonths,
    noInterestBeforeMonths: rule.zeroInterestUntilMonths,
    penaltyRateReductionPct: rule.earlyClosureRatePenaltyPct,
    elapsedRates: schedule.data,
  }, rule, elapsedMonths);
}

export async function resolveV2ClosureRule(
  tx: Prisma.TransactionClient,
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType'>,
  valueDate: string,
  policyVersionId: string | null,
  sourceClauseRef: string,
) {
  const reviewed = await resolveReviewedFinancialClause(tx, actor, valueDate, policyVersionId, {
    clauseCode: sourceClauseRef, handlerKey: 'D10_PREMATURE_CLOSURE_DEATH_CLAIM', command: 'closeDeposit',
  });
  const parameters = ruleParameters.safeParse(reviewed?.parameters);
  return reviewed && parameters.success ? { parameters: parameters.data, evidence: reviewed.evidence } : null;
}

export type ClosureStatutoryConflict = {
  ruleCode: string;
  statutorySourceRef: string;
  statutoryValue: unknown;
  proposedValue: unknown;
  overrideSubject: 'PREMATURE_CLOSURE_STATUTORY' | 'STATUTORY_INTEREST_ELIGIBILITY' | 'DEPOSIT_INTEREST_RATE';
  description: string;
};

/**
 * Pure conflict detector for Rule 13(6) premature closure settings and custom slabs.
 * Identifies exact conflicting statutory rules so UI redirects Makers into the
 * controlled statutory override workflow rather than ordinary Checker approval.
 */
export function detectClosureStatutoryConflicts(input: {
  minLockInMonths?: number;
  noInterestBeforeMonths?: number;
  penaltyRateReductionPct?: string | number;
  maxStatutoryDepositRatePct?: string | number | null;
  customSlabs?: Array<{ fromMonths: number; toMonths: number; ratePct: string | number }>;
}): {
  hasConflict: boolean;
  warningMessage: string | null;
  conflicts: ClosureStatutoryConflict[];
} {
  const conflicts: ClosureStatutoryConflict[] = [];
  const defaultLockIn = 3;
  const defaultNoInterest = 6;
  const defaultPenalty = 2;

  if (input.minLockInMonths != null && input.minLockInMonths < defaultLockIn) {
    conflicts.push({
      ruleCode: 'RULE_13_6_MIN_LOCK_IN',
      statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)(a)',
      statutoryValue: defaultLockIn,
      proposedValue: input.minLockInMonths,
      overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
      description: `Minimum lock-in period (${input.minLockInMonths}m) is below statutory floor (${defaultLockIn}m).`,
    });
  }

  if (input.noInterestBeforeMonths != null && input.noInterestBeforeMonths < defaultNoInterest) {
    conflicts.push({
      ruleCode: 'RULE_13_6_ZERO_INTEREST_PERIOD',
      statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)(b)',
      statutoryValue: defaultNoInterest,
      proposedValue: input.noInterestBeforeMonths,
      overrideSubject: 'STATUTORY_INTEREST_ELIGIBILITY',
      description: `Interest eligibility threshold (${input.noInterestBeforeMonths}m) is below statutory minimum (${defaultNoInterest}m).`,
    });
  }

  if (input.penaltyRateReductionPct != null && String(input.penaltyRateReductionPct).trim() !== '') {
    const proposedPenalty = new DepositDecimal(input.penaltyRateReductionPct);
    if (proposedPenalty.lt(defaultPenalty)) {
      conflicts.push({
        ruleCode: 'RULE_13_6_RATE_REDUCTION',
        statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)(c)',
        statutoryValue: '2.00',
        proposedValue: proposedPenalty.toFixed(2),
        overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
        description: `Premature closure interest rate reduction (${proposedPenalty.toFixed(2)}%) is below statutory minimum (2.00%).`,
      });
    }
  }

  if (input.customSlabs && input.customSlabs.length > 0) {
    const sorted = [...input.customSlabs].sort((a, b) => a.fromMonths - b.fromMonths || a.toMonths - b.toMonths);
    for (let i = 0; i < sorted.length; i++) {
      const slab = sorted[i];
      if (slab.toMonths <= slab.fromMonths) {
        conflicts.push({
          ruleCode: 'CLOSURE_SLAB_RANGE_INVALID',
          statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)',
          statutoryValue: 'fromMonths < toMonths',
          proposedValue: `${slab.fromMonths}-${slab.toMonths}`,
          overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
          description: `Custom slab [${slab.fromMonths}, ${slab.toMonths}) has invalid range boundaries.`,
        });
      }
      if (i > 0 && slab.fromMonths < sorted[i - 1].toMonths) {
        conflicts.push({
          ruleCode: 'CLOSURE_SLAB_OVERLAP',
          statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)',
          statutoryValue: 'non-overlapping slabs',
          proposedValue: `[${sorted[i - 1].fromMonths},${sorted[i - 1].toMonths}) overlaps [${slab.fromMonths},${slab.toMonths})`,
          overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
          description: `Custom slab [${slab.fromMonths}, ${slab.toMonths}) overlaps prior slab [${sorted[i - 1].fromMonths}, ${sorted[i - 1].toMonths}).`,
        });
      }
      if (slab.fromMonths < defaultLockIn) {
        conflicts.push({
          ruleCode: 'RULE_13_6_SLAB_BELOW_LOCK_IN',
          statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)(a)',
          statutoryValue: `>= ${defaultLockIn}m`,
          proposedValue: `${slab.fromMonths}m`,
          overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
          description: `Custom slab starts at ${slab.fromMonths}m, below statutory ${defaultLockIn}m lock-in.`,
        });
      }
      const slabRate = new DepositDecimal(slab.ratePct);
      if (slab.fromMonths < defaultNoInterest && slabRate.gt(0)) {
        conflicts.push({
          ruleCode: 'RULE_13_6_SLAB_EARLY_INTEREST',
          statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)(b)',
          statutoryValue: '0.00% before 6m',
          proposedValue: `${slabRate.toFixed(2)}% at ${slab.fromMonths}-${slab.toMonths}m`,
          overrideSubject: 'STATUTORY_INTEREST_ELIGIBILITY',
          description: `Custom slab pays ${slabRate.toFixed(2)}% before statutory 6-month interest eligibility threshold.`,
        });
      }
      if (input.maxStatutoryDepositRatePct != null && String(input.maxStatutoryDepositRatePct).trim() !== '') {
        const ceiling = new DepositDecimal(input.maxStatutoryDepositRatePct);
        if (slabRate.gt(ceiling)) {
          conflicts.push({
            ruleCode: 'RULE_13_5_RATE_CEILING',
            statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(5)',
            statutoryValue: ceiling.toFixed(2),
            proposedValue: slabRate.toFixed(2),
            overrideSubject: 'DEPOSIT_INTEREST_RATE',
            description: `Custom slab rate (${slabRate.toFixed(2)}%) exceeds statutory ceiling (${ceiling.toFixed(2)}%).`,
          });
        }
      }
    }
  }

  return {
    hasConflict: conflicts.length > 0,
    warningMessage: conflicts.length > 0
      ? 'Your proposed configuration conflicts with an applicable statutory rule. A statutory override request and additional authorization are required.'
      : null,
    conflicts,
  };
}
