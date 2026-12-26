import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { resolveGovernancePolicyInTx } from '../regulatory/policyResolver';
import { assertSandboxOnlyFeatureAllowed } from '../execution/router';
import { ruleParameters } from './closureEvidence';
import { DepositDecimal } from './terms';

const fields = [
  ['RULE_13_6_MIN_LOCK_IN', 'minLockInMonths', 'lockInMonths', 'PREMATURE_CLOSURE_STATUTORY'],
  ['RULE_13_6_ZERO_INTEREST_PERIOD', 'noInterestBeforeMonths', 'zeroInterestUntilMonths', 'STATUTORY_INTEREST_ELIGIBILITY'],
  ['RULE_13_6_RATE_REDUCTION', 'penaltyRateReductionPct', 'earlyClosureRatePenaltyPct', 'PREMATURE_CLOSURE_STATUTORY'],
] as const;

type Scope = { tenantId: string; appType: string; branchId: string; productCategory: string;
  productId: string; policyVersionId: string; transactionId: string };

function scalar(value: unknown, key: string) {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key] ?? (value as Record<string, unknown>).value : value;
  const parsed = z.union([z.string().regex(/^\d+(\.\d{1,6})?$/), z.number().nonnegative()]).safeParse(raw);
  return parsed.success ? new DepositDecimal(parsed.data) : null;
}

/** Reconcile each applicable amendment with its reviewed source before using it. */
export async function resolveClosureRules(tx: Prisma.TransactionClient, scope: Scope, valueDate: string,
  original: z.output<typeof ruleParameters>) {
  const candidates = await tx.nidhiStatutoryOverride.findMany({
    where: { tenantId: scope.tenantId, appType: scope.appType, workflowStatus: 'ACTIVE',
      statutoryRuleCode: { in: fields.map(([code]) => code) } },
    select: { statutoryRuleCode: true }, distinct: ['statutoryRuleCode'],
  });
  const effective = { ...original };
  const overrides = [];
  let blocked = false;
  for (const [statutoryRuleCode, key, field, subject] of fields) {
    if (!candidates.some(row => row.statutoryRuleCode === statutoryRuleCode)) continue;
    const resolved = await resolveGovernancePolicyInTx(tx, scope, {
      statutoryRuleCode, valueDate, originalStatutoryValue: original[field], mode: 'PROFESSIONAL',
    });
    const item = resolved.appliedOverride;
    if (!item) continue;
    assertSandboxOnlyFeatureAllowed();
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
  const result = ruleParameters.safeParse(effective);
  return { overrides, blocked: blocked || !result.success, parameters: result.success ? result.data : original };
}
