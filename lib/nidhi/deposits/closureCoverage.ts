import { Prisma } from '@prisma/client';

const CoverageDecimal = Prisma.Decimal.clone({ precision: 40 });

export type ElapsedRateBand = {
  fromMonths: number;
  toMonths: number;
  annualRate: string;
};

export type OrdinaryClosureRuleInput = {
  minLockInMonths: number;
  noInterestBeforeMonths: number;
  penaltyRateReductionPct: string;
  elapsedRates: readonly ElapsedRateBand[];
};

export type ReviewedClosureParameters = {
  lockInMonths: number;
  zeroInterestUntilMonths: number;
  earlyClosureRatePenaltyPct: string;
};

export type OrdinaryClosureCoverageReport = {
  valid: boolean;
  checkedFromMonth: number;
  checkedThroughMonth: number;
  missingMonths: number[];
  overlappingMonths: number[];
  invalidBands: Array<{ index: number; code: string; reason: string }>;
  ruleMismatches: Array<{ month: number; status: 'CONFLICT' | 'MISSING_RATE' }>;
  issues: string[];
};

/**
 * Pure shared validator for ordinary (inclusive-band) premature closure schedules.
 * Checks every eligible premature month in [noInterestBeforeMonths, maxPermittedTenure - 1]
 * excluding actual maturity, plus lock-in/zero-interest windows, bounds, caps, overlaps,
 * and optional alignment against independently reviewed clause parameters.
 *
 * Deliberately separate from the custom chart path (`LOWER_INCLUSIVE_UPPER_EXCLUSIVE`)
 * so chart units and boundary conventions are never conflated (MONEY-10, STABLE-8).
 */
export function inspectOrdinaryClosureCoverage(
  closure: OrdinaryClosureRuleInput,
  permittedTenures: readonly number[],
  maximumCompanyRatePct: string,
  reviewedRule?: ReviewedClosureParameters,
): OrdinaryClosureCoverageReport {
  const issues: string[] = [];
  const invalidBands: OrdinaryClosureCoverageReport['invalidBands'] = [];
  const missingMonths: number[] = [];
  const overlappingMonths: number[] = [];
  const ruleMismatches: OrdinaryClosureCoverageReport['ruleMismatches'] = [];

  const maxRate = new CoverageDecimal(maximumCompanyRatePct);
  const penalty = new CoverageDecimal(closure.penaltyRateReductionPct);

  if (
    !Number.isInteger(closure.minLockInMonths) ||
    !Number.isInteger(closure.noInterestBeforeMonths) ||
    closure.minLockInMonths < 0 ||
    closure.noInterestBeforeMonths < closure.minLockInMonths ||
    penalty.lt(0) ||
    penalty.gt(maxRate)
  ) {
    issues.push('NIDHI_DEPOSIT_CLOSURE_RULE_INVALID');
  }

  if (reviewedRule) {
    if (
      closure.minLockInMonths !== reviewedRule.lockInMonths ||
      closure.noInterestBeforeMonths !== reviewedRule.zeroInterestUntilMonths ||
      !penalty.eq(reviewedRule.earlyClosureRatePenaltyPct)
    ) {
      issues.push('NIDHI_V2_CLOSURE_REVIEWED_RULE_CONFLICT');
    }
  }

  const validTenures = permittedTenures.filter((m) => Number.isInteger(m) && m > 0);
  if (validTenures.length === 0) {
    issues.push('NIDHI_DEPOSIT_TENURE_LIMIT');
    return {
      valid: false,
      checkedFromMonth: closure.noInterestBeforeMonths,
      checkedThroughMonth: closure.noInterestBeforeMonths - 1,
      missingMonths,
      overlappingMonths,
      invalidBands,
      ruleMismatches,
      issues,
    };
  }

  const maxTenure = Math.max(...validTenures);
  const checkedFromMonth = closure.noInterestBeforeMonths;
  // Actual maturity (month === maxTenure) is NOT a premature closure.
  const checkedThroughMonth = maxTenure - 1;

  const sorted = closure.elapsedRates
    .map((band, index) => ({ ...band, index }))
    .sort((a, b) => a.fromMonths - b.fromMonths || a.toMonths - b.toMonths);

  for (let i = 0; i < sorted.length; i += 1) {
    const band = sorted[i];
    if (!Number.isInteger(band.fromMonths) || !Number.isInteger(band.toMonths) || band.fromMonths < 0 || band.fromMonths > band.toMonths) {
      const reason = `Band ${band.index + 1} has invalid bounds (${band.fromMonths}-${band.toMonths}).`;
      invalidBands.push({ index: band.index, code: 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID', reason });
      issues.push(reason);
      continue;
    }
    const rate = new CoverageDecimal(band.annualRate);
    if (rate.lt(0) || rate.gt(maxRate)) {
      const reason = `Band ${band.index + 1} annualRate ${rate.toFixed(6)}% is out of [0, ${maxRate.toFixed(6)}]% ceiling.`;
      invalidBands.push({ index: band.index, code: 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID', reason });
      issues.push(reason);
    }
    if (band.fromMonths < closure.noInterestBeforeMonths && rate.gt(0)) {
      const reason = `Band ${band.index + 1} (${band.fromMonths}-${band.toMonths}m) sits in zero-interest window (<${closure.noInterestBeforeMonths}m) and must be 0%.`;
      invalidBands.push({ index: band.index, code: 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID', reason });
      issues.push(reason);
    }
    if (i > 0 && sorted[i - 1].toMonths >= band.fromMonths) {
      const reason = `Overlapping elapsed-rate bands (${sorted[i - 1].fromMonths}-${sorted[i - 1].toMonths}m vs ${band.fromMonths}-${band.toMonths}m).`;
      invalidBands.push({ index: band.index, code: 'NIDHI_DEPOSIT_CLOSURE_RATE_OVERLAP', reason });
      issues.push(reason);
    }
  }

  for (let month = checkedFromMonth; month <= checkedThroughMonth; month += 1) {
    const matches = closure.elapsedRates.filter(
      (band) => band.fromMonths <= month && month <= band.toMonths,
    );
    if (matches.length === 0) {
      missingMonths.push(month);
      if (reviewedRule) {
        ruleMismatches.push({ month, status: 'MISSING_RATE' });
      }
    } else if (matches.length > 1) {
      overlappingMonths.push(month);
      if (reviewedRule) {
        ruleMismatches.push({ month, status: 'MISSING_RATE' });
      }
    }
  }

  if (missingMonths.length > 0) {
    issues.push(`NIDHI_DEPOSIT_CLOSURE_COVERAGE_GAP: missing elapsed rate for months [${missingMonths.join(', ')}]`);
  }
  if (overlappingMonths.length > 0) {
    issues.push(`NIDHI_DEPOSIT_CLOSURE_RATE_OVERLAP: duplicate elapsed rate for months [${overlappingMonths.join(', ')}]`);
  }

  return {
    valid: issues.length === 0 && invalidBands.length === 0 && missingMonths.length === 0 && overlappingMonths.length === 0 && ruleMismatches.length === 0,
    checkedFromMonth,
    checkedThroughMonth,
    missingMonths,
    overlappingMonths,
    invalidBands,
    ruleMismatches,
    issues,
  };
}
