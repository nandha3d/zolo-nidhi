import { bankSession } from '@/lib/nidhi/execution/manualBank';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { resolveGovernancePolicyInTx } from '../regulatory/policyResolver';
import { assertSandboxOnlyFeatureAllowed } from '../execution/router';
import { ruleParameters } from './closureEvidence';
import { DepositDecimal } from './terms';

export const CLOSURE_SLAB_OVERRIDE_CODE = 'RULE_13_6_PRECLOSURE_SLAB_CHART';
export const CLOSURE_SLAB_OVERRIDE_SUBJECT = 'STATUTORY_INTEREST_ELIGIBILITY';

export const closureSlabBandSchema = z.object({
  fromMonths: z.number().int().nonnegative(),
  toMonths: z.number().int().positive(),
  annualRatePct: z.union([z.string().regex(/^\d+(\.\d{1,6})?$/), z.number().nonnegative()]).transform((v) => {
    const dec = new DepositDecimal(v);
    if (dec.lt(0) || dec.gt(100)) throw new Error('NIDHI_CLOSURE_SLAB_RATE_INVALID');
    return dec.toFixed(6);
  }),
}).strict().refine((row) => row.toMonths > row.fromMonths, {
  message: 'NIDHI_CLOSURE_SLAB_RANGE_INVALID',
});

export const closureSlabChartSchema = z.object({
  rateInterpretation: z.literal('FINAL_ANNUAL_PCT'),
  boundaryConvention: z.literal('INCLUSIVE_LOWER_FIRST'),
  slabs: z.array(closureSlabBandSchema).min(1).max(40),
}).strict().superRefine((chart, ctx) => {
  const sorted = [...chart.slabs].sort((a, b) => a.fromMonths - b.fromMonths || a.toMonths - b.toMonths);
  for (let i = 1; i < sorted.length; i += 1) {
    // INCLUSIVE_LOWER_FIRST allows touching edges (e.g. 1-3 and 3-6) where the lower band owns the boundary month,
    // while rejecting genuinely overlapping interiors (e.g. 1-4 and 3-6).
    if (sorted[i].fromMonths < sorted[i - 1].toMonths) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'NIDHI_CLOSURE_SLAB_OVERLAP' });
    }
  }
});

export type ClosureSlabChart = z.output<typeof closureSlabChartSchema>;

/** Picks the first slab covering elapsedMonths under INCLUSIVE_LOWER_FIRST (month 3 -> 1-3, month 6 -> 3-6). */
export function pickInclusiveLowerFirstSlab(
  slabs: ClosureSlabChart['slabs'],
  elapsedMonths: number,
) {
  const sorted = [...slabs].sort((a, b) => a.fromMonths - b.fromMonths || a.toMonths - b.toMonths);
  return sorted.find((slab) => slab.fromMonths <= elapsedMonths && elapsedMonths <= slab.toMonths) ?? null;
}

const fields = [
  ['RULE_13_6_MIN_LOCK_IN', 'minLockInMonths', 'lockInMonths', 'PREMATURE_CLOSURE_STATUTORY'],
  ['RULE_13_6_ZERO_INTEREST_PERIOD', 'noInterestBeforeMonths', 'zeroInterestUntilMonths', 'STATUTORY_INTEREST_ELIGIBILITY'],
  ['RULE_13_6_RATE_REDUCTION', 'penaltyRateReductionPct', 'earlyClosureRatePenaltyPct', 'PREMATURE_CLOSURE_STATUTORY'],
] as const;

type Scope = {
  tenantId: string;
  appType: string;
  branchId: string;
  productCategory: string;
  productId?: string | null;
  policyVersionId?: string | null;
  transactionId?: string | null;
};

function scalar(value: unknown, key: string) {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key] ?? (value as Record<string, unknown>).value : value;
  const parsed = z.union([z.string().regex(/^\d+(\.\d{1,6})?$/), z.number().nonnegative()]).safeParse(raw);
  return parsed.success ? new DepositDecimal(parsed.data) : null;
}

/** Reconcile each applicable amendment with its reviewed source before using it. */
export async function resolveClosureRules(tx: Prisma.TransactionClient, scope: Scope, valueDate: string,
  original: z.output<typeof ruleParameters>) {
  const queryCodes = [...fields.map(([code]) => code), CLOSURE_SLAB_OVERRIDE_CODE];
  const candidates = await tx.nidhiStatutoryOverride.findMany({
    where: { tenantId: scope.tenantId, appType: scope.appType, workflowStatus: 'ACTIVE',
      statutoryRuleCode: { in: queryCodes } },
    select: { statutoryRuleCode: true }, distinct: ['statutoryRuleCode'],
  });
  const effective = { ...original };
  const overrides = [];
  let blocked = false;
  let slabChart: ClosureSlabChart | null = null;
  for (const [statutoryRuleCode, key, field, subject] of fields) {
    if (!candidates.some(row => row.statutoryRuleCode === statutoryRuleCode)) continue;
    const resolved = await resolveGovernancePolicyInTx(tx, scope, {
      statutoryRuleCode, valueDate, originalStatutoryValue: original[field], mode: 'PROFESSIONAL',
    });
    const item = resolved.appliedOverride;
    if (!item) continue;
    if (!bankSession()) assertSandboxOnlyFeatureAllowed();
    const previous = scalar(item.originalValue, key);
    const next = scalar(item.overrideValue, key);
    const valid = item.subject === subject && previous?.eq(original[field]) && next &&
      (field === 'earlyClosureRatePenaltyPct' ? next.lte(100) : next.isInteger() && next.lte(Number.MAX_SAFE_INTEGER));
    if (valid && next) {
      if (field === 'earlyClosureRatePenaltyPct') effective[field] = next.toFixed(6);
      else effective[field] = next.toNumber();
    }
    const eligible = Boolean(valid && resolved.liveTransactionEligible);
    overrides.push({ ...item, statutoryRuleCode, liveTransactionEligible: eligible });
    if (!eligible) blocked = true;
  }
  if (candidates.some(row => row.statutoryRuleCode === CLOSURE_SLAB_OVERRIDE_CODE)) {
    const resolved = await resolveGovernancePolicyInTx(tx, scope, {
      statutoryRuleCode: CLOSURE_SLAB_OVERRIDE_CODE,
      valueDate,
      originalStatutoryValue: 'STATUTORY_RULE_13_6',
      mode: 'PROFESSIONAL',
    });
    const item = resolved.appliedOverride;
    if (item) {
      if (!bankSession()) assertSandboxOnlyFeatureAllowed();
      const parsedChart = closureSlabChartSchema.safeParse(item.overrideValue);
      const valid = item.subject === CLOSURE_SLAB_OVERRIDE_SUBJECT && parsedChart.success;
      const eligible = Boolean(valid && resolved.liveTransactionEligible);
      if (eligible && parsedChart.success) {
        slabChart = parsedChart.data;
      } else {
        blocked = true;
      }
      overrides.push({ ...item, statutoryRuleCode: CLOSURE_SLAB_OVERRIDE_CODE, liveTransactionEligible: eligible });
    }
  }
  const result = ruleParameters.safeParse(effective);
  return {
    overrides,
    blocked: blocked || !result.success,
    parameters: result.success ? result.data : original,
    slabChart,
  };
}
