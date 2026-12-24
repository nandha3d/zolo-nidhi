/**
 * Pure corporate-action preview and poll-cap calculations (no Prisma, no node:crypto).
 * Uses integer shares and BigInt paise only — never floating-point money math.
 * Every preview sets executionAllowed: false until certified corporate/legal approval exists.
 */

export const NIDHI_RULE7_MIN_NOMINAL_PAISE = BigInt(1000); // ₹10.00 minimum per Rule 7 (2014/2019/2022)

function exactShareCount(value: bigint): number {
  if (value < BigInt(0) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('NIDHI_CORPORATE_ACTION_INVALID_RATIO');
  }
  return Number(value);
}

export type CorporateActionHolding = {
  ref: string;
  shares: number;
};

export type BonusPreviewAllocation = {
  ref: string;
  currentShares: number;
  bonusShares: number;
  fractionNumerator: number;
  fractionDenominator: number;
  hasFraction: boolean;
  newShares: number;
};

export function previewBonus(input: {
  ratioNumerator: number;
  ratioDenominator: number;
  holdings: readonly CorporateActionHolding[];
  nominalPaise: bigint;
  eligibleReservePaise: bigint | null;
  reserveKind: 'FREE_RESERVE' | 'SECURITIES_PREMIUM' | 'CAPITAL_REDEMPTION_RESERVE' | 'REVALUATION';
}) {
  if (!Number.isInteger(input.ratioNumerator) || input.ratioNumerator <= 0 ||
      !Number.isInteger(input.ratioDenominator) || input.ratioDenominator <= 0) {
    throw new Error('NIDHI_CORPORATE_ACTION_INVALID_RATIO');
  }
  if (input.nominalPaise <= BigInt(0)) {
    throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
  }

  const blockers: string[] = [];
  if (input.reserveKind === 'REVALUATION') {
    blockers.push('NIDHI_BONUS_REVALUATION_RESERVE_PROHIBITED');
  }
  if (input.eligibleReservePaise === null || input.eligibleReservePaise < BigInt(0)) {
    blockers.push('NIDHI_BONUS_RESERVE_UNVERIFIED');
  }

  let hasFractions = false;
  let totalCurrentShares = 0;
  let totalBonusShares = 0;
  const allocations: BonusPreviewAllocation[] = input.holdings.map((h) => {
    const shares = Math.max(0, Math.trunc(h.shares));
    const product = BigInt(shares) * BigInt(input.ratioNumerator);
    const denominator = BigInt(input.ratioDenominator);
    const bonusShares = exactShareCount(product / denominator);
    const remainder = exactShareCount(product % denominator);
    const hasFraction = remainder !== 0;
    if (hasFraction) hasFractions = true;
    totalCurrentShares = exactShareCount(BigInt(totalCurrentShares) + BigInt(shares));
    totalBonusShares = exactShareCount(BigInt(totalBonusShares) + BigInt(bonusShares));
    return {
      ref: h.ref,
      currentShares: shares,
      bonusShares,
      fractionNumerator: remainder,
      fractionDenominator: input.ratioDenominator,
      hasFraction,
      newShares: exactShareCount(BigInt(shares) + BigInt(bonusShares)),
    };
  });

  const capitalDeltaPaise = BigInt(totalBonusShares) * input.nominalPaise;
  if (input.eligibleReservePaise !== null && capitalDeltaPaise > input.eligibleReservePaise) {
    blockers.push('NIDHI_BONUS_INSUFFICIENT_RESERVE');
  }

  const status: 'READY_FOR_LEGAL_REVIEW' | 'HOLD_FRACTION_METHOD' | 'BLOCKED' =
    blockers.length > 0
      ? 'BLOCKED'
      : hasFractions
        ? 'HOLD_FRACTION_METHOD'
        : 'READY_FOR_LEGAL_REVIEW';

  return {
    kind: 'BONUS' as const,
    status,
    executionAllowed: false as const,
    blockers,
    hasFractions,
    totalCurrentShares,
    totalBonusShares,
    totalNewShares: exactShareCount(BigInt(totalCurrentShares) + BigInt(totalBonusShares)),
    capitalDeltaPaise: capitalDeltaPaise.toString(),
    reserveDeltaPaise: capitalDeltaPaise.toString(),
    cashMovementPaise: '0',
    journalPreview: [
      { account: 'ELIGIBLE_RESERVE', side: 'DR' as const, amountPaise: capitalDeltaPaise.toString() },
      { account: 'EQUITY_SHARE_CAPITAL', side: 'CR' as const, amountPaise: capitalDeltaPaise.toString() },
    ],
    allocations,
  };
}

export function previewSubdivision(input: {
  oldNominalPaise: bigint;
  newNominalPaise: bigint;
  holdings: readonly CorporateActionHolding[];
}) {
  if (input.oldNominalPaise <= BigInt(0) || input.newNominalPaise <= BigInt(0)) {
    throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
  }
  const blockers: string[] = [];
  if (input.newNominalPaise < NIDHI_RULE7_MIN_NOMINAL_PAISE) {
    blockers.push('NIDHI_SPLIT_BELOW_RULE7_MINIMUM');
  }
  if (input.newNominalPaise >= input.oldNominalPaise || input.oldNominalPaise % input.newNominalPaise !== BigInt(0)) {
    blockers.push('NIDHI_SPLIT_RATIO_INVALID');
  }

  const factor = blockers.includes('NIDHI_SPLIT_RATIO_INVALID')
    ? BigInt(1)
    : input.oldNominalPaise / input.newNominalPaise;

  let totalCurrentShares = 0;
  let totalNewShares = 0;
  const allocations = input.holdings.map((h) => {
    const shares = Math.max(0, Math.trunc(h.shares));
    const newShares = exactShareCount(BigInt(shares) * factor);
    totalCurrentShares = exactShareCount(BigInt(totalCurrentShares) + BigInt(shares));
    totalNewShares = exactShareCount(BigInt(totalNewShares) + BigInt(newShares));
    return {
      ref: h.ref,
      currentShares: shares,
      newShares,
      oldNominalTotalPaise: (BigInt(shares) * input.oldNominalPaise).toString(),
      newNominalTotalPaise: (BigInt(newShares) * input.newNominalPaise).toString(),
    };
  });

  const oldTotalNominalPaise = BigInt(totalCurrentShares) * input.oldNominalPaise;
  const newTotalNominalPaise = BigInt(totalNewShares) * input.newNominalPaise;
  if (blockers.length === 0 && oldTotalNominalPaise !== newTotalNominalPaise) {
    throw new Error('NIDHI_SPLIT_NOMINAL_INVARIANT_FAILED');
  }

  return {
    kind: 'SUBDIVISION' as const,
    status: blockers.length > 0 ? ('BLOCKED' as const) : ('READY_FOR_LEGAL_REVIEW' as const),
    executionAllowed: false as const,
    blockers,
    oldNominalPaise: input.oldNominalPaise.toString(),
    newNominalPaise: input.newNominalPaise.toString(),
    totalCurrentShares,
    totalNewShares,
    totalNominalPaiseBefore: oldTotalNominalPaise.toString(),
    totalNominalPaiseAfter: newTotalNominalPaise.toString(),
    cashMovementPaise: '0',
    journalPreview: [] as Array<{ account: string; side: 'DR' | 'CR'; amountPaise: string }>,
    allocations,
  };
}

export function previewConsolidation(input: {
  oldNominalPaise: bigint;
  newNominalPaise: bigint;
  holdings: readonly CorporateActionHolding[];
}) {
  if (input.oldNominalPaise <= BigInt(0) || input.newNominalPaise <= BigInt(0)) {
    throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
  }
  const blockers: string[] = [];
  if (input.newNominalPaise <= input.oldNominalPaise || input.newNominalPaise % input.oldNominalPaise !== BigInt(0)) {
    blockers.push('NIDHI_CONSOLIDATION_RATIO_INVALID');
  }

  const divisor = blockers.length > 0 ? BigInt(1) : input.newNominalPaise / input.oldNominalPaise;
  const divNum = exactShareCount(divisor);
  let hasFractions = false;
  let totalCurrentShares = 0;
  let totalWholeNewShares = 0;

  const allocations = input.holdings.map((h) => {
    const shares = Math.max(0, Math.trunc(h.shares));
    const wholeNewShares = exactShareCount(BigInt(shares) / divisor);
    const remainder = exactShareCount(BigInt(shares) % divisor);
    const hasFraction = remainder !== 0;
    if (hasFraction) hasFractions = true;
    totalCurrentShares = exactShareCount(BigInt(totalCurrentShares) + BigInt(shares));
    totalWholeNewShares = exactShareCount(BigInt(totalWholeNewShares) + BigInt(wholeNewShares));
    return {
      ref: h.ref,
      currentShares: shares,
      newShares: wholeNewShares,
      fractionRemainderShares: remainder,
      fractionDenominator: divNum,
      hasFraction,
    };
  });

  const status: 'READY_FOR_LEGAL_REVIEW' | 'HOLD_FRACTION_METHOD' | 'BLOCKED' =
    blockers.length > 0
      ? 'BLOCKED'
      : hasFractions
        ? 'HOLD_FRACTION_METHOD'
        : 'READY_FOR_LEGAL_REVIEW';

  return {
    kind: 'CONSOLIDATION' as const,
    status,
    executionAllowed: false as const,
    tribunalAndVotingReviewRequired: true as const,
    blockers,
    hasFractions,
    oldNominalPaise: input.oldNominalPaise.toString(),
    newNominalPaise: input.newNominalPaise.toString(),
    totalCurrentShares,
    totalWholeNewShares,
    cashMovementPaise: '0',
    journalPreview: [] as Array<{ account: string; side: 'DR' | 'CR'; amountPaise: string }>,
    allocations,
  };
}

export function previewAuthorizedCapitalChange(input: {
  proposedShares: number;
  issuedShares: number;
  committedShares: number;
}) {
  const proposed = Math.max(0, Math.trunc(input.proposedShares));
  const issued = Math.max(0, Math.trunc(input.issuedShares));
  const committed = Math.max(0, Math.trunc(input.committedShares));
  const floor = issued + committed;
  const blockers: string[] = [];
  if (proposed < floor) {
    blockers.push('NIDHI_AUTHORIZED_CAPITAL_BELOW_ISSUED');
  }
  return {
    kind: 'AUTHORIZED_CAPITAL' as const,
    status: blockers.length > 0 ? ('BLOCKED' as const) : ('READY_FOR_LEGAL_REVIEW' as const),
    executionAllowed: false as const,
    blockers,
    proposedShares: proposed,
    issuedShares: issued,
    committedShares: committed,
    headroomAfterShares: Math.max(0, proposed - floor),
    cashMovementPaise: '0',
    journalPreview: [] as Array<{ account: string; side: 'DR' | 'CR'; amountPaise: string }>,
  };
}

/**
 * Pure integer poll-vote cap per Companies Act s.47(1)(b) Nidhi exemption (GSR 465(E)):
 * default 5% of total equity voting shares. Rounding method labelled CS review in UI.
 */
export function computeNidhiPollVoteWeights(
  holders: readonly CorporateActionHolding[],
  capPct = '5',
) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(capPct).trim());
  if (!match) throw new Error('NIDHI_INVALID_POLL_CAP');
  const scaledCap = BigInt(match[1] + (match[2] ?? '').padEnd(2, '0')); // basis points of percent (10000 = 100%)
  const totalShares = holders.reduce((sum, h) => sum + Math.max(0, Math.trunc(h.shares)), 0);
  const maxAllowedPerHolder = Number((BigInt(totalShares) * scaledCap) / BigInt(10000));
  const weights = holders.map((h) => {
    const rawVotes = Math.max(0, Math.trunc(h.shares));
    const allowedVotes = Math.min(rawVotes, maxAllowedPerHolder);
    return {
      ref: h.ref,
      rawVotes,
      allowedVotes,
      capped: rawVotes > maxAllowedPerHolder,
    };
  });
  return {
    totalShares,
    capPct,
    maxAllowedPerHolder,
    roundingNote: 'floor(totalShares * capPct / 100) — candidate rounding method pending CS review',
    weights,
  };
}
