export type ClosureStatutoryConflict = {
  ruleCode: string;
  statutorySourceRef: string;
  statutoryValue: unknown;
  proposedValue: unknown;
  overrideSubject: 'PREMATURE_CLOSURE_STATUTORY' | 'STATUTORY_INTEREST_ELIGIBILITY' | 'DEPOSIT_INTEREST_RATE';
  description: string;
};

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const HUNDRED = BigInt(100);
const HALF_PERCENT = BigInt(5000);
const PCT_UNIT = BigInt(10000);
const SCALE = BigInt(1000000);

function parseScaledRate(value: string | number): bigint {
  const text = String(value).trim();
  const negative = text.startsWith('-');
  const unsigned = negative ? text.slice(1) : text;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(unsigned);
  if (!match) return ZERO;
  const whole = BigInt(match[1]);
  const fracRaw = (match[2] ?? '').padEnd(6, '0');
  let frac = BigInt(fracRaw.slice(0, 6));
  if ((fracRaw[6] ?? '0') >= '5') frac += ONE;
  const scaled = whole * SCALE + frac;
  return negative ? -scaled : scaled;
}

function formatPct2(scaled: bigint): string {
  const rounded = scaled >= ZERO ? (scaled + HALF_PERCENT) / PCT_UNIT : (scaled - HALF_PERCENT) / PCT_UNIT;
  const negative = rounded < ZERO;
  const abs = negative ? -rounded : rounded;
  return `${negative ? '-' : ''}${abs / HUNDRED}.${String(abs % HUNDRED).padStart(2, '0')}`;
}

/**
 * Pure client-safe conflict detector for Rule 13(6) premature closure settings and custom slabs.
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
  const defaultPenalty = TWO * SCALE;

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
    const proposedPenalty = parseScaledRate(input.penaltyRateReductionPct);
    if (proposedPenalty < defaultPenalty) {
      conflicts.push({
        ruleCode: 'RULE_13_6_RATE_REDUCTION',
        statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)(c)',
        statutoryValue: '2.00',
        proposedValue: formatPct2(proposedPenalty),
        overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
        description: `Premature closure interest rate reduction (${formatPct2(proposedPenalty)}%) is below statutory minimum (2.00%).`,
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
      const slabRate = parseScaledRate(slab.ratePct);
      if (slab.fromMonths < defaultNoInterest && slabRate > ZERO) {
        conflicts.push({
          ruleCode: 'RULE_13_6_SLAB_EARLY_INTEREST',
          statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)(b)',
          statutoryValue: '0.00% before 6m',
          proposedValue: `${formatPct2(slabRate)}% at ${slab.fromMonths}-${slab.toMonths}m`,
          overrideSubject: 'STATUTORY_INTEREST_ELIGIBILITY',
          description: `Custom slab pays ${formatPct2(slabRate)}% before statutory 6-month interest eligibility threshold.`,
        });
      }
      if (input.maxStatutoryDepositRatePct != null && String(input.maxStatutoryDepositRatePct).trim() !== '') {
        const ceiling = parseScaledRate(input.maxStatutoryDepositRatePct);
        if (slabRate > ceiling) {
          conflicts.push({
            ruleCode: 'RULE_13_5_RATE_CEILING',
            statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(5)',
            statutoryValue: formatPct2(ceiling),
            proposedValue: formatPct2(slabRate),
            overrideSubject: 'DEPOSIT_INTEREST_RATE',
            description: `Custom slab rate (${formatPct2(slabRate)}%) exceeds statutory ceiling (${formatPct2(ceiling)}%).`,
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
