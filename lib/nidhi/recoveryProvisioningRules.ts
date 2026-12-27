import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';

const RecDecimal = Prisma.Decimal.clone({ precision: 34 });

export type AgingBucket = 'CURRENT' | '1-30' | '31-60' | '61-90' | '90+';
export type NidhiAssetClass =
  | 'STANDARD'
  | 'SUB_STANDARD'
  | 'DOUBTFUL_1'
  | 'DOUBTFUL_2'
  | 'DOUBTFUL_3'
  | 'LOSS';

export const PROVISION_RATES_PCT: Record<NidhiAssetClass, string> = {
  STANDARD: '0.40',
  SUB_STANDARD: '10.00',
  DOUBTFUL_1: '20.00',
  DOUBTFUL_2: '30.00',
  DOUBTFUL_3: '100.00',
  LOSS: '100.00',
};

/**
 * Policy-driven NPA provisioning schedule (Phase 3). Callers must supply
 * reviewed company/statutory policy parameters; no cross-module defaults
 * are silently applied when classifying under `computeUnifiedNidhiNpaClassification`.
 */
export interface NidhiNpaPolicyTable {
  policyRef: string;
  npaDaysThreshold: number;
  standardRatePct: string;
  subStandardRatePct: string;
  doubtful1MonthsThreshold: number;
  doubtful1SecuredRatePct: string;
  doubtful1UnsecuredRatePct: string;
  doubtful2MonthsThreshold: number;
  doubtful2SecuredRatePct: string;
  doubtful2UnsecuredRatePct: string;
  doubtful3MonthsThreshold: number;
  doubtful3RatePct: string;
  lossDaysThreshold?: number;
  lossRatePct: string;
  suspendIncomeOnNpa: boolean;
}

export function computeMonthsInNpa(npaSinceIso: string | null, asOfIso: string): number {
  if (!npaSinceIso || asOfIso <= npaSinceIso) return 0;
  const [sy, sm, sd] = npaSinceIso.split('-').map(Number);
  const [ay, am, ad] = asOfIso.split('-').map(Number);
  let months = (ay - sy) * 12 + (am - sm);
  if (ad < sd) months -= 1;
  return Math.max(0, months);
}

export function shouldSuspendLoanIncome(input: {
  daysPastDue: number;
  policy: Pick<NidhiNpaPolicyTable, 'npaDaysThreshold' | 'suspendIncomeOnNpa'>;
  curePolicyHold?: boolean;
}): boolean {
  if (input.curePolicyHold && input.daysPastDue > input.policy.npaDaysThreshold) return true;
  return input.policy.suspendIncomeOnNpa && input.daysPastDue > input.policy.npaDaysThreshold;
}

export function computeUnifiedNidhiNpaClassification(input: {
  daysPastDue: number;
  monthsInNpa?: number;
  isSecured: boolean;
  outstandingPrincipal: string;
  policy: NidhiNpaPolicyTable;
  curePolicyHold?: boolean;
}) {
  const { policy, isSecured } = input;
  const days = Math.max(0, Math.trunc(input.daysPastDue));
  const months = Math.max(0, Math.trunc(input.monthsInNpa ?? 0));
  const principal = new RecDecimal(input.outstandingPrincipal);
  const agingBucket = computeArrearsAgingBucket(days);

  if (principal.lte(0)) {
    return {
      assetClass: 'STANDARD' as NidhiAssetClass,
      agingBucket,
      provisionRatePct: '0.00',
      provisionAmount: '0.00',
      isNpa: false,
      incomeSuspended: false,
      curePolicyHold: false,
      policyRef: policy.policyRef,
    };
  }

  let assetClass: NidhiAssetClass = 'STANDARD';
  let provisionRatePct = policy.standardRatePct;
  const isNpa = days > policy.npaDaysThreshold;

  if (isNpa) {
    if (policy.lossDaysThreshold !== undefined && days > policy.lossDaysThreshold) {
      assetClass = 'LOSS';
      provisionRatePct = policy.lossRatePct;
    } else if (months >= policy.doubtful3MonthsThreshold) {
      assetClass = 'DOUBTFUL_3';
      provisionRatePct = policy.doubtful3RatePct;
    } else if (months >= policy.doubtful2MonthsThreshold) {
      assetClass = 'DOUBTFUL_2';
      provisionRatePct = isSecured ? policy.doubtful2SecuredRatePct : policy.doubtful2UnsecuredRatePct;
    } else if (months >= policy.doubtful1MonthsThreshold) {
      assetClass = 'DOUBTFUL_1';
      provisionRatePct = isSecured ? policy.doubtful1SecuredRatePct : policy.doubtful1UnsecuredRatePct;
    } else {
      assetClass = 'SUB_STANDARD';
      provisionRatePct = policy.subStandardRatePct;
    }
  }

  const provisionAmount = principal
    .times(provisionRatePct)
    .div(100)
    .toDecimalPlaces(2, RecDecimal.ROUND_HALF_UP)
    .toFixed(2);
  const curePolicyHold = Boolean(input.curePolicyHold && isNpa);
  return {
    assetClass,
    agingBucket,
    provisionRatePct: new RecDecimal(provisionRatePct).toFixed(2),
    provisionAmount,
    isNpa,
    incomeSuspended: shouldSuspendLoanIncome({ daysPastDue: days, policy, curePolicyHold }),
    curePolicyHold,
    policyRef: policy.policyRef,
  };
}

export function computeArrearsAgingBucket(daysPastDue: number): AgingBucket {
  if (daysPastDue <= 0) return 'CURRENT';
  if (daysPastDue <= 30) return '1-30';
  if (daysPastDue <= 60) return '31-60';
  if (daysPastDue <= 90) return '61-90';
  return '90+';
}

export function computeNidhiAssetClassification(daysPastDue: number): {
  assetClass: NidhiAssetClass;
  provisionRatePct: string;
  agingBucket: AgingBucket;
  basisNote: string;
} {
  const agingBucket = computeArrearsAgingBucket(daysPastDue);
  let assetClass: NidhiAssetClass = 'STANDARD';
  if (daysPastDue > 1095) assetClass = 'LOSS';
  else if (daysPastDue > 730) assetClass = 'DOUBTFUL_3';
  else if (daysPastDue > 365) assetClass = 'DOUBTFUL_2';
  else if (daysPastDue > 180) assetClass = 'DOUBTFUL_1';
  else if (daysPastDue > 90) assetClass = 'SUB_STANDARD';

  return {
    assetClass,
    provisionRatePct: PROVISION_RATES_PCT[assetClass],
    agingBucket,
    basisNote: 'Nidhi statutory synthetic classification vector (pending CA/CS signature)',
  };
}

export function computeProvisionDelta(input: {
  outstandingPrincipal: string;
  provisionRatePct: string;
  previousProvision: string;
}) {
  const principal = new RecDecimal(input.outstandingPrincipal);
  const rate = new RecDecimal(input.provisionRatePct);
  const previous = new RecDecimal(input.previousProvision);
  const target = principal.times(rate).div(100).toDecimalPlaces(2, RecDecimal.ROUND_HALF_UP);
  const delta = target.minus(previous).toDecimalPlaces(2, RecDecimal.ROUND_HALF_UP);

  return {
    targetProvision: target.toFixed(2),
    previousProvision: previous.toFixed(2),
    delta: delta.toFixed(2),
    direction: delta.gt(0) ? ('CHARGE' as const) : delta.lt(0) ? ('REVERSAL' as const) : ('NONE' as const),
  };
}

export const recoveryFollowUpSchema = z.object({
  caseId: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
  loanId: nidhiReference,
  templateCode: z.enum(['SOFT_REMINDER_SMS', 'OVERDUE_NOTICE_15D', 'STATUTORY_DEMAND_NOTICE']),
  contactedAt: z.iso.date(),
  outcome: z.enum(['CONTACTED', 'PROMISED_TO_PAY', 'NO_RESPONSE', 'DISPUTE_RAISED']),
  notes: z.string().trim().min(3).max(255),
}).strict();

export const otsSettlementSchema = z.object({
  loanId: nidhiReference,
  settlementType: z.enum(['OTS', 'WRITE_OFF']),
  approvedSettlementAmount: nidhiMoney,
  waiverAmount: nidhiMoney,
  reason: z.string().trim().min(5).max(500),
  evidenceHash: nidhiEvidenceHash,
}).strict();

export const trackedExportSchema = z.object({
  reportType: z.enum([
    'AGED_ARREARS',
    'PROVISIONING_REGISTER',
    'PNL_STATEMENT',
    'BALANCE_SHEET',
    'NDH3_WORKPAPER',
  ]),
  asOfDate: z.iso.date(),
  branchId: nidhiReference,
  maskSensitiveFields: z.boolean().default(true),
}).strict();

export function buildExportArtifactDigest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
