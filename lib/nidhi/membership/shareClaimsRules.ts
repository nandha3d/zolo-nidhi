import { z } from 'zod';
import { nidhiCount, nidhiEvidenceHash, nidhiMoney } from '../approvalIntent';
import { DepositDecimal } from '../deposits/terms';

export const authorizedCapitalCeilingSchema = z.object({
  authorizedShares: nidhiCount,
  nominalValue: nidhiMoney,
  effectiveFrom: z.iso.date(),
  evidenceHash: nidhiEvidenceHash,
  reason: z.string().trim().min(3).max(255),
}).strict();

export type AuthorizedCapitalCeilingInput = z.infer<typeof authorizedCapitalCeilingSchema>;

export function evaluateAuthorizedCapitalCeiling(
  currentIssuedShares: number,
  requestedShares: number,
  authorizedShares: number,
): { allowed: boolean; remainingShares: number; code?: 'NIDHI_AUTHORIZED_CAPITAL_EXCEEDED' } {
  const safeIssued = Math.max(0, Math.trunc(currentIssuedShares));
  const safeRequested = Math.max(0, Math.trunc(requestedShares));
  const safeAuthorized = Math.max(0, Math.trunc(authorizedShares));
  const remainingShares = Math.max(0, safeAuthorized - safeIssued);
  if (safeIssued + safeRequested > safeAuthorized) {
    return { allowed: false, remainingShares, code: 'NIDHI_AUTHORIZED_CAPITAL_EXCEEDED' };
  }
  return { allowed: true, remainingShares };
}

export const deceasedClaimSpecialRuleSchema = z.enum(['CONTRACTED_NO_PENALTY', 'ELAPSED_NO_PENALTY']);
export type DeceasedClaimSpecialRule = z.infer<typeof deceasedClaimSpecialRuleSchema>;

export function computeDeceasedClaimInterestRate(
  contractedRatePct: string,
  elapsedRatePct: string | null,
  rule: DeceasedClaimSpecialRule = 'CONTRACTED_NO_PENALTY',
) {
  if (rule === 'ELAPSED_NO_PENALTY' && elapsedRatePct !== null && elapsedRatePct.trim() !== '') {
    return DepositDecimal.max(0, new DepositDecimal(elapsedRatePct));
  }
  return DepositDecimal.max(0, new DepositDecimal(contractedRatePct));
}

export type ActiveCertificateSlice = {
  id: string;
  allotmentId: string;
  serialNumber: string;
  distinctiveFrom: number;
  distinctiveTo: number;
  shareCount: number;
};

export type CertificateSplitPlan = {
  updates: Array<{ id: string; status: 'TRANSFERRED' | 'SUPERSEDED' | 'TRANSMITTED' | 'REDEEMED' }>;
  transfereeCerts: Array<{
    allotmentId: string;
    serialNumber: string;
    distinctiveFrom: number;
    distinctiveTo: number;
    shareCount: number;
  }>;
  transferorRemainder?: {
    allotmentId: string;
    serialNumber: string;
    distinctiveFrom: number;
    distinctiveTo: number;
    shareCount: number;
    supersedesId: string;
  };
};

export function planCertificateSplit(
  activeCerts: readonly ActiveCertificateSlice[],
  transferShares: number,
  transferId: string,
  fullConsumeStatus: 'TRANSFERRED' | 'TRANSMITTED' | 'REDEEMED' = 'TRANSFERRED',
): CertificateSplitPlan {
  if (!Number.isInteger(transferShares) || transferShares <= 0) {
    throw new Error('NIDHI_SHARE_TRANSFER_INVALID');
  }
  const ordered = [...activeCerts].sort((a, b) =>
    a.distinctiveFrom !== b.distinctiveFrom
      ? a.distinctiveFrom - b.distinctiveFrom
      : a.id.localeCompare(b.id),
  );
  for (let index = 0; index < ordered.length; index++) {
    const cert = ordered[index];
    if (!Number.isSafeInteger(cert.distinctiveFrom) || cert.distinctiveFrom <= 0 ||
        !Number.isSafeInteger(cert.distinctiveTo) || cert.distinctiveTo < cert.distinctiveFrom ||
        cert.shareCount !== cert.distinctiveTo - cert.distinctiveFrom + 1 ||
        (index > 0 && ordered[index - 1].distinctiveTo >= cert.distinctiveFrom)) {
      throw new Error('NIDHI_SHARE_CERTIFICATE_RANGE_CONFLICT');
    }
  }
  const totalAvailable = ordered.reduce((sum, cert) => sum + cert.shareCount, 0);
  if (totalAvailable < transferShares) {
    throw new Error('NIDHI_SHARE_CERTIFICATE_INSUFFICIENT');
  }

  const refTag = transferId.replace(/[^a-zA-Z0-9]/g, '').slice(-10) || 'xfer';
  let remaining = transferShares;
  let seq = 1;
  const updates: CertificateSplitPlan['updates'] = [];
  const transfereeCerts: CertificateSplitPlan['transfereeCerts'] = [];
  let transferorRemainder: CertificateSplitPlan['transferorRemainder'];

  for (const cert of ordered) {
    if (remaining <= 0) break;
    if (cert.shareCount <= remaining) {
      updates.push({ id: cert.id, status: fullConsumeStatus });
      transfereeCerts.push({
        allotmentId: cert.allotmentId,
        serialNumber: `${cert.serialNumber.slice(0, 28)}-${fullConsumeStatus === 'TRANSMITTED' ? 'TM' : 'TR'}-${refTag}-${seq++}`.slice(0, 64),
        distinctiveFrom: cert.distinctiveFrom,
        distinctiveTo: cert.distinctiveTo,
        shareCount: cert.shareCount,
      });
      remaining -= cert.shareCount;
    } else {
      const splitPoint = cert.distinctiveFrom + remaining - 1;
      updates.push({ id: cert.id, status: 'SUPERSEDED' });
      transfereeCerts.push({
        allotmentId: cert.allotmentId,
        serialNumber: `${cert.serialNumber.slice(0, 28)}-${fullConsumeStatus === 'TRANSMITTED' ? 'TM' : 'TR'}-${refTag}-${seq++}`.slice(0, 64),
        distinctiveFrom: cert.distinctiveFrom,
        distinctiveTo: splitPoint,
        shareCount: remaining,
      });
      transferorRemainder = {
        allotmentId: cert.allotmentId,
        serialNumber: `${cert.serialNumber.slice(0, 28)}-RM-${refTag}-${seq++}`.slice(0, 64),
        distinctiveFrom: splitPoint + 1,
        distinctiveTo: cert.distinctiveTo,
        shareCount: cert.shareCount - remaining,
        supersedesId: cert.id,
      };
      remaining = 0;
    }
  }

  return { updates, transfereeCerts, transferorRemainder };
}

export type Rule84ObligationInput = {
  ref: string;
  kind: 'FD' | 'RD' | 'SAVINGS' | 'LOAN';
  inceptionDate: string;
  baseline: number | null;
  outboundSinceInception: number;
};

export type Rule84ObligationResult = {
  ref: string;
  kind: 'FD' | 'RD' | 'SAVINGS' | 'LOAN';
  inceptionDate: string;
  baseline: number | null;
  outbound: number;
  remaining: number | null;
};

export type Rule84TransferCapacityResult = {
  perObligation: Rule84ObligationResult[];
  statutoryAvailable: number;
  status: 'PASS' | 'CAP_EXCEEDED' | 'MINIMUM_BLOCKED' | 'BASELINE_MISSING';
  tightestBaseline: number | null;
  tightestOutbound: number | null;
};

/**
 * Pure integer Rule 8(4) transfer capacity across active obligations.
 * Each active obligation permits cumulative outbound transfers up to floor(inceptionShares / 2)
 * since that obligation's inception, subject to retaining the applicable minimum holding.
 * Purchases after inception never raise the inception baseline.
 */
export function computeRule84TransferCapacity(input: {
  holding: number;
  proposed: number;
  minimumShares: number;
  obligations: readonly Rule84ObligationInput[];
}): Rule84TransferCapacityResult {
  const holding = Math.max(0, Math.trunc(input.holding));
  const proposed = Math.max(0, Math.trunc(input.proposed));
  const minimumShares = Math.max(0, Math.trunc(input.minimumShares));

  if (input.obligations.length === 0) {
    const statutoryAvailable = Math.max(0, holding - minimumShares);
    return {
      perObligation: [],
      statutoryAvailable,
      status: proposed <= statutoryAvailable ? 'PASS' : 'MINIMUM_BLOCKED',
      tightestBaseline: null,
      tightestOutbound: null,
    };
  }

  let hasMissing = false;
  let tightestCap = Number.MAX_SAFE_INTEGER;
  let tightestBaseline: number | null = null;
  let tightestOutbound: number | null = null;
  const perObligation: Rule84ObligationResult[] = [];

  for (const obl of input.obligations) {
    const outbound = Math.max(0, Math.trunc(obl.outboundSinceInception));
    if (obl.baseline === null || !Number.isInteger(obl.baseline) || obl.baseline < 0) {
      hasMissing = true;
      perObligation.push({
        ref: obl.ref,
        kind: obl.kind,
        inceptionDate: obl.inceptionDate,
        baseline: null,
        outbound,
        remaining: null,
      });
      continue;
    }
    const baseline = Math.trunc(obl.baseline);
    const maxOutbound = Math.floor(baseline / 2);
    const remaining = Math.max(0, maxOutbound - outbound);
    perObligation.push({
      ref: obl.ref,
      kind: obl.kind,
      inceptionDate: obl.inceptionDate,
      baseline,
      outbound,
      remaining,
    });
    if (remaining < tightestCap) {
      tightestCap = remaining;
      tightestBaseline = baseline;
      tightestOutbound = outbound;
    }
  }

  if (hasMissing) {
    return {
      perObligation,
      statutoryAvailable: 0,
      status: 'BASELINE_MISSING',
      tightestBaseline: null,
      tightestOutbound: null,
    };
  }

  const minFloorRemaining = Math.max(0, holding - minimumShares);
  const statutoryAvailable = Math.max(0, Math.min(minFloorRemaining, tightestCap));
  let status: Rule84TransferCapacityResult['status'] = 'PASS';
  if (proposed > minFloorRemaining) {
    status = 'MINIMUM_BLOCKED';
  } else if (proposed > tightestCap) {
    status = 'CAP_EXCEEDED';
  }
  return { perObligation, statutoryAvailable, status, tightestBaseline, tightestOutbound };
}

/**
 * Candidate statutory certificate delivery deadline per Companies Act s.56(4):
 * +2 calendar months for allotment, +1 calendar month for transfer/transmission,
 * clamped to the last valid day of the target month. Subject to CS review.
 */
export function certificateDeliveryDueDate(
  kind: 'ALLOTMENT' | 'TRANSFER' | 'TRANSMISSION',
  eventDate: string | Date,
): Date {
  const iso = typeof eventDate === 'string' ? eventDate.slice(0, 10) : eventDate.toISOString().slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error('NIDHI_INVALID_DATE');
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthsToAdd = kind === 'ALLOTMENT' ? 2 : 1;
  const targetMonthIndex = monthIndex + monthsToAdd;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTarget = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, normalizedMonth, Math.min(day, lastDayOfTarget)));
}
