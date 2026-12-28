import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { nidhiMoney, nidhiReference } from './approvalIntent';
import type { NidhiPolicyActor } from './policyStore';

const CashDecimal = Prisma.Decimal.clone({ precision: 34 });

export const CASH_POLICY_RULES_SETTING_KEY = 'nidhi_cash_policy_rules';

export const cashPolicyDirectionSchema = z.enum(['RECEIPT', 'PAYMENT']);
export type CashPolicyDirection = z.infer<typeof cashPolicyDirectionSchema>;

export const cashPolicyModeSchema = z.enum(['CASH', 'BRANCH_CASH', 'AGENT_CASH']);
export type CashPolicyMode = z.infer<typeof cashPolicyModeSchema>;

export const cashPolicyProductSchema = z.enum([
  'LOAN_V2',
  'LEGACY_LOAN',
  'FD',
  'RD',
  'SAVINGS',
  'SHARES',
]);
export type CashPolicyProduct = z.infer<typeof cashPolicyProductSchema>;

export const cashAggregationWindowKindSchema = z.enum([
  'PER_EVENT',
  'DAY',
  'MONTH',
  'FISCAL_YEAR_APR_MAR',
  'ROLLING_DAYS',
  'PER_LOAN',
]);
export type CashAggregationWindowKind = z.infer<typeof cashAggregationWindowKindSchema>;

export const cashPolicyRuleSchema = z.object({
  ruleId: nidhiReference,
  ruleVersion: z.string().trim().min(1).max(64),
  sourceRef: z.string().trim().min(3).max(200),
  effectiveFrom: z.iso.date(),
  effectiveTo: z.iso.date(),
  directions: z.array(cashPolicyDirectionSchema).min(1),
  products: z.array(cashPolicyProductSchema).min(1),
  modes: z.array(cashPolicyModeSchema).min(1),
  windowKind: cashAggregationWindowKindSchema,
  rollingWindowDays: z.number().int().min(1).max(366).optional(),
  perTransactionLimit: nidhiMoney.optional(),
  windowAggregateLimit: nidhiMoney.optional(),
  balanceThresholdCap: nidhiMoney.optional(),
  comparisonMode: z.enum(['STRICTLY_LESS', 'AT_MOST']).default('AT_MOST'),
  includePendingReservations: z.boolean().default(true),
  requiresRestrictedServiceForCrossScope: z.boolean().default(false),
  allowedExemptionCodes: z.array(z.string().trim().min(2).max(64)).default([]),
  approvedByCheckerId: nidhiReference.optional(),
  approvedAt: z.string().trim().min(10).max(40).optional(),
}).strict().superRefine((rule, ctx) => {
  if (rule.effectiveTo <= rule.effectiveFrom) {
    ctx.addIssue({ code: 'custom', message: 'NIDHI_CASH_POLICY_WINDOW_INVALID' });
  }
  if (rule.windowKind === 'ROLLING_DAYS' && !rule.rollingWindowDays) {
    ctx.addIssue({ code: 'custom', message: 'NIDHI_CASH_POLICY_ROLLING_DAYS_REQUIRED' });
  }
  if (!rule.perTransactionLimit && !rule.windowAggregateLimit && !rule.balanceThresholdCap) {
    ctx.addIssue({ code: 'custom', message: 'NIDHI_CASH_POLICY_LIMIT_MISSING' });
  }
});

export type CashPolicyRule = z.infer<typeof cashPolicyRuleSchema>;

export const cashPolicyDecisionInputSchema = z.object({
  businessDate: z.iso.date(),
  payerIdentity: z.string().trim().min(3).max(191),
  direction: cashPolicyDirectionSchema,
  product: cashPolicyProductSchema,
  mode: cashPolicyModeSchema,
  amount: nidhiMoney,
  loanRef: nidhiReference.optional(),
  outstandingBalance: nidhiMoney.optional(),
  priorSettledInWindow: nidhiMoney.default('0.00'),
  pendingReservedInWindow: nidhiMoney.default('0.00'),
  exemptionCode: z.string().trim().min(2).max(64).optional(),
  exemptionEvidenceRef: z.string().trim().min(3).max(128).optional(),
  crossesAuthorizedScope: z.boolean().default(false),
  restrictedDecisionApproved: z.boolean().default(false),
  restrictedDecisionRef: nidhiReference.optional(),
  rules: z.array(cashPolicyRuleSchema),
}).strict();

export type CashPolicyDecisionInput = z.input<typeof cashPolicyDecisionInputSchema>;

export type CashPolicyDecisionResult = {
  status: 'ALLOW' | 'BLOCKED';
  reason: string | null;
  payerKey: string;
  businessDate: string;
  direction: CashPolicyDirection;
  product: CashPolicyProduct;
  mode: CashPolicyMode;
  windowKey: string | null;
  ruleId: string | null;
  ruleVersion: string | null;
  sourceRef: string | null;
  priorSettled: string;
  pendingReserved: string;
  proposedAmount: string;
  projectedTotal: string;
  applicableLimit: string | null;
  remainingAfter: string | null;
  exemptionApplied: boolean;
  decisionRef: string;
};

/**
 * Hash payer identity so no raw PAN / ID / account identifier ever enters reservations or logs.
 */
export function hashPayerIdentity(payerIdentity: string): string {
  const normalized = payerIdentity.normalize('NFKC').trim().toUpperCase();
  if (!normalized) throw new Error('NIDHI_CASH_POLICY_PAYER_REQUIRED');
  return createHash('sha256').update(`nidhi-payer:${normalized}`).digest('hex');
}

/**
 * Derive an aggregation window key strictly from the policy rule's configured window kind.
 * No statutory fiscal calendar is assumed without the rule explicitly requesting it.
 */
export function deriveCashAggregationWindowKey(
  windowKind: CashAggregationWindowKind,
  businessDate: string,
  options?: { rollingWindowDays?: number; loanRef?: string },
): string {
  const parsed = z.iso.date().parse(businessDate);
  switch (windowKind) {
    case 'PER_EVENT':
      return `EVENT:${parsed}`;
    case 'DAY':
      return `DAY:${parsed}`;
    case 'MONTH':
      return `MONTH:${parsed.slice(0, 7)}`;
    case 'FISCAL_YEAR_APR_MAR': {
      const year = Number(parsed.slice(0, 4));
      const month = Number(parsed.slice(5, 7));
      const startYear = month < 4 ? year - 1 : year;
      return `FY:${startYear}-${String(startYear + 1).slice(-2)}`;
    }
    case 'ROLLING_DAYS': {
      const days = options?.rollingWindowDays;
      if (!days || !Number.isInteger(days) || days < 1) {
        throw new Error('NIDHI_CASH_POLICY_ROLLING_DAYS_REQUIRED');
      }
      return `ROLLING_${days}D:${parsed}`;
    }
    case 'PER_LOAN': {
      if (!options?.loanRef?.trim()) {
        throw new Error('NIDHI_CASH_POLICY_LOAN_REF_REQUIRED');
      }
      return `LOAN:${options.loanRef.trim()}`;
    }
  }
}

function exceedsLimit(
  value: InstanceType<typeof CashDecimal>,
  limit: InstanceType<typeof CashDecimal>,
  comparisonMode: 'STRICTLY_LESS' | 'AT_MOST',
): boolean {
  return comparisonMode === 'STRICTLY_LESS' ? value.gte(limit) : value.gt(limit);
}

function buildDecisionRef(payload: unknown): string {
  return `cp-${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 40)}`;
}

/**
 * Pure central cash policy evaluator (Phase 5.2).
 * Zero hardcoded statutory limits, sections, or dates; fails closed when rules are absent or unapproved.
 */
export function evaluateCashPolicy(rawInput: CashPolicyDecisionInput): CashPolicyDecisionResult {
  const input = cashPolicyDecisionInputSchema.parse(rawInput);
  const payerKey = hashPayerIdentity(input.payerIdentity);
  const proposed = new CashDecimal(input.amount);
  const priorSettled = new CashDecimal(input.priorSettledInWindow);
  const pendingReserved = new CashDecimal(input.pendingReservedInWindow);

  const fail = (
    reason: string,
    extra?: Partial<Pick<
      CashPolicyDecisionResult,
      'windowKey' | 'ruleId' | 'ruleVersion' | 'sourceRef' | 'projectedTotal' | 'applicableLimit'
    >>,
  ): CashPolicyDecisionResult => {
    const projectedTotal = extra?.projectedTotal ?? priorSettled.plus(pendingReserved).plus(proposed).toFixed(2);
    const out: Omit<CashPolicyDecisionResult, 'decisionRef'> = {
      status: 'BLOCKED',
      reason,
      payerKey,
      businessDate: input.businessDate,
      direction: input.direction,
      product: input.product,
      mode: input.mode,
      windowKey: extra?.windowKey ?? null,
      ruleId: extra?.ruleId ?? null,
      ruleVersion: extra?.ruleVersion ?? null,
      sourceRef: extra?.sourceRef ?? null,
      priorSettled: priorSettled.toFixed(2),
      pendingReserved: pendingReserved.toFixed(2),
      proposedAmount: proposed.toFixed(2),
      projectedTotal,
      applicableLimit: extra?.applicableLimit ?? null,
      remainingAfter: null,
      exemptionApplied: false,
    };
    return { ...out, decisionRef: buildDecisionRef(out) };
  };

  if (proposed.lte(0)) {
    return fail('NIDHI_CASH_POLICY_AMOUNT_INVALID');
  }

  const applicable = input.rules.filter(
    (rule) =>
      rule.directions.includes(input.direction) &&
      rule.products.includes(input.product) &&
      rule.modes.includes(input.mode),
  );
  if (applicable.length === 0) {
    return fail('NIDHI_CASH_POLICY_MISSING');
  }

  const effective = applicable.filter(
    (rule) => rule.effectiveFrom <= input.businessDate && input.businessDate < rule.effectiveTo,
  );
  if (effective.length === 0) {
    return fail('NIDHI_CASH_POLICY_EXPIRED');
  }

  const approved = effective.filter((rule) => Boolean(rule.approvedByCheckerId && rule.approvedAt));
  if (approved.length === 0) {
    return fail('NIDHI_CASH_POLICY_UNAPPROVED');
  }

  let tightestLimit: InstanceType<typeof CashDecimal> | null = null;
  let tightestRule: CashPolicyRule | null = null;
  let tightestWindowKey: string | null = null;
  let tightestProjected: InstanceType<typeof CashDecimal> | null = null;
  let anyExemptionApplied = false;

  for (const rule of approved) {
    let windowKey: string;
    try {
      windowKey = deriveCashAggregationWindowKey(rule.windowKind, input.businessDate, {
        rollingWindowDays: rule.rollingWindowDays,
        loanRef: input.loanRef,
      });
    } catch (error) {
      return fail(error instanceof Error ? error.message : 'NIDHI_CASH_POLICY_WINDOW_INVALID', {
        ruleId: rule.ruleId,
        ruleVersion: rule.ruleVersion,
        sourceRef: rule.sourceRef,
      });
    }

    if (
      (input.crossesAuthorizedScope || rule.requiresRestrictedServiceForCrossScope) &&
      input.crossesAuthorizedScope &&
      (!input.restrictedDecisionApproved || !input.restrictedDecisionRef)
    ) {
      return fail('NIDHI_CASH_POLICY_CROSS_SCOPE_BLOCKED', {
        ruleId: rule.ruleId,
        ruleVersion: rule.ruleVersion,
        sourceRef: rule.sourceRef,
        windowKey,
      });
    }

    const exemptionMatched = Boolean(
      input.exemptionCode &&
      input.exemptionEvidenceRef &&
      rule.allowedExemptionCodes.includes(input.exemptionCode),
    );
    if (input.exemptionCode && !exemptionMatched) {
      return fail('NIDHI_CASH_POLICY_EXEMPTION_INVALID', {
        ruleId: rule.ruleId,
        ruleVersion: rule.ruleVersion,
        sourceRef: rule.sourceRef,
        windowKey,
      });
    }
    if (exemptionMatched) {
      anyExemptionApplied = true;
      if (!tightestRule) {
        tightestRule = rule;
        tightestWindowKey = windowKey;
      }
      continue;
    }

    const pendingCounted = rule.includePendingReservations ? pendingReserved : new CashDecimal(0);
    const projected = priorSettled.plus(pendingCounted).plus(proposed);

    if (rule.perTransactionLimit) {
      const perTxLimit = new CashDecimal(rule.perTransactionLimit);
      if (exceedsLimit(proposed, perTxLimit, rule.comparisonMode)) {
        return fail('NIDHI_CASH_POLICY_PER_TX_LIMIT_EXCEEDED', {
          ruleId: rule.ruleId,
          ruleVersion: rule.ruleVersion,
          sourceRef: rule.sourceRef,
          windowKey,
          projectedTotal: proposed.toFixed(2),
          applicableLimit: perTxLimit.toFixed(2),
        });
      }
    }

    if (rule.windowAggregateLimit) {
      const aggLimit = new CashDecimal(rule.windowAggregateLimit);
      if (exceedsLimit(projected, aggLimit, rule.comparisonMode)) {
        return fail('NIDHI_CASH_POLICY_WINDOW_LIMIT_EXCEEDED', {
          ruleId: rule.ruleId,
          ruleVersion: rule.ruleVersion,
          sourceRef: rule.sourceRef,
          windowKey,
          projectedTotal: projected.toFixed(2),
          applicableLimit: aggLimit.toFixed(2),
        });
      }
      const remaining = aggLimit.minus(projected);
      if (tightestLimit === null || remaining.lt(tightestLimit.minus(tightestProjected ?? 0))) {
        tightestLimit = aggLimit;
        tightestRule = rule;
        tightestWindowKey = windowKey;
        tightestProjected = projected;
      }
    }

    if (rule.balanceThresholdCap) {
      if (input.outstandingBalance === undefined) {
        return fail('NIDHI_CASH_POLICY_BALANCE_REQUIRED', {
          ruleId: rule.ruleId,
          ruleVersion: rule.ruleVersion,
          sourceRef: rule.sourceRef,
          windowKey,
        });
      }
      const balanceCap = new CashDecimal(rule.balanceThresholdCap);
      const outstanding = new CashDecimal(input.outstandingBalance);
      if (exceedsLimit(outstanding.plus(proposed), balanceCap, rule.comparisonMode)) {
        return fail('NIDHI_CASH_POLICY_BALANCE_CAP_EXCEEDED', {
          ruleId: rule.ruleId,
          ruleVersion: rule.ruleVersion,
          sourceRef: rule.sourceRef,
          windowKey,
          projectedTotal: outstanding.plus(proposed).toFixed(2),
          applicableLimit: balanceCap.toFixed(2),
        });
      }
    }

    if (!tightestRule) {
      tightestRule = rule;
      tightestWindowKey = windowKey;
      tightestProjected = projected;
    }
  }

  const finalProjected = tightestProjected ?? priorSettled.plus(pendingReserved).plus(proposed);
  const remainingAfter = tightestLimit
    ? CashDecimal.max(0, tightestLimit.minus(finalProjected)).toFixed(2)
    : null;
  const result: Omit<CashPolicyDecisionResult, 'decisionRef'> = {
    status: 'ALLOW',
    reason: null,
    payerKey,
    businessDate: input.businessDate,
    direction: input.direction,
    product: input.product,
    mode: input.mode,
    windowKey: tightestWindowKey,
    ruleId: tightestRule?.ruleId ?? null,
    ruleVersion: tightestRule?.ruleVersion ?? null,
    sourceRef: tightestRule?.sourceRef ?? null,
    priorSettled: priorSettled.toFixed(2),
    pendingReserved: pendingReserved.toFixed(2),
    proposedAmount: proposed.toFixed(2),
    projectedTotal: finalProjected.toFixed(2),
    applicableLimit: tightestLimit ? tightestLimit.toFixed(2) : null,
    remainingAfter,
    exemptionApplied: anyExemptionApplied,
  };
  return { ...result, decisionRef: buildDecisionRef(result) };
}

type CashPolicyRuleLoaderTx = {
  appSetting: {
    findUnique(args: {
      where: { tenantId_key: { tenantId: string; key: string } };
      select: { value: true };
    }): Promise<{ value: string } | null>;
  };
};

/**
 * Load tenant-configured approved cash policy rules from AppSetting.
 * Returns an empty array when unconfigured or malformed so the evaluator fails closed.
 */
export async function loadTenantCashPolicyRulesInTx(
  tx: CashPolicyRuleLoaderTx,
  tenantId: string,
): Promise<CashPolicyRule[]> {
  const row = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: CASH_POLICY_RULES_SETTING_KEY } },
    select: { value: true },
  });
  if (!row?.value) return [];
  try {
    const parsed = z.array(cashPolicyRuleSchema).safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export type CashPolicyReservationRow = {
  id: string;
  payerKey: string;
  direction: string;
  businessDate: Date;
  windowKey: string;
  amount: Prisma.Decimal;
  channel: string;
  intentId: string | null;
  status: string;
  ruleVersion: string;
  decisionRef: string;
};

/**
 * Structural tx interface aligned to NidhiCashPolicyReservation so callers can serialize
 * competing reservations inside their existing Prisma transaction.
 */
export type CashPolicyReservationTx = CashPolicyRuleLoaderTx & {
  nidhiCashPolicyReservation: {
    aggregate(args: {
      where: {
        tenantId: string;
        appType: string;
        payerKey: string;
        direction: string;
        windowKey: string;
        status: { in: string[] };
      };
      _sum: { amount: true };
    }): Promise<{ _sum: { amount: Prisma.Decimal | null } }>;
    create(args: {
      data: {
        tenantId: string;
        appType: string;
        branchId: string;
        payerKey: string;
        direction: string;
        businessDate: Date;
        windowKey: string;
        amount: string;
        channel: string;
        intentId: string | null;
        status: 'RESERVED';
        ruleVersion: string;
        decisionRef: string;
      };
    }): Promise<CashPolicyReservationRow>;
    updateMany(args: {
      where: {
        tenantId: string;
        appType: string;
        branchId: string;
        intentId: string;
        status: 'RESERVED';
      };
      data: { status: 'CONSUMED' | 'RELEASED' };
    }): Promise<{ count: number }>;
  };
};

/**
 * Evaluate and reserve cash policy capacity in the caller's locked transaction.
 * Caller MUST hold a deterministic lock covering the payer/subject before invoking.
 */
export async function reserveCashPolicyInTx(
  tx: CashPolicyReservationTx,
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>,
  input: Omit<CashPolicyDecisionInput, 'rules' | 'priorSettledInWindow' | 'pendingReservedInWindow'> & {
    intentId?: string | null;
    priorSettledInWindow?: string;
    rulesOverride?: CashPolicyRule[];
  },
): Promise<{ decision: CashPolicyDecisionResult; reservation: CashPolicyReservationRow }> {
  const { intentId, rulesOverride, priorSettledInWindow, ...evalInput } = input;
  const rules = rulesOverride ?? (await loadTenantCashPolicyRulesInTx(tx, actor.tenantId));
  const preliminary = evaluateCashPolicy({
    ...evalInput,
    priorSettledInWindow: priorSettledInWindow ?? '0.00',
    pendingReservedInWindow: '0.00',
    rules,
  });
  if (preliminary.status !== 'ALLOW' || !preliminary.windowKey || !preliminary.ruleVersion) {
    throw new Error(preliminary.reason ?? 'NIDHI_CASH_POLICY_BLOCKED');
  }

  const [pendingAgg, consumedAgg] = await Promise.all([
    tx.nidhiCashPolicyReservation.aggregate({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        payerKey: preliminary.payerKey,
        direction: evalInput.direction,
        windowKey: preliminary.windowKey,
        status: { in: ['RESERVED'] },
      },
      _sum: { amount: true },
    }),
    tx.nidhiCashPolicyReservation.aggregate({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        payerKey: preliminary.payerKey,
        direction: evalInput.direction,
        windowKey: preliminary.windowKey,
        status: { in: ['CONSUMED'] },
      },
      _sum: { amount: true },
    }),
  ]);

  const settledTotal = new CashDecimal(priorSettledInWindow ?? '0.00').plus(consumedAgg._sum.amount ?? 0);
  const pendingTotal = new CashDecimal(pendingAgg._sum.amount ?? 0);

  const decision = evaluateCashPolicy({
    ...evalInput,
    priorSettledInWindow: settledTotal.toFixed(2),
    pendingReservedInWindow: pendingTotal.toFixed(2),
    rules,
  });
  if (decision.status !== 'ALLOW' || !decision.windowKey || !decision.ruleVersion) {
    throw new Error(decision.reason ?? 'NIDHI_CASH_POLICY_BLOCKED');
  }

  const reservation = await tx.nidhiCashPolicyReservation.create({
    data: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      payerKey: decision.payerKey,
      direction: evalInput.direction,
      businessDate: new Date(`${evalInput.businessDate}T00:00:00.000Z`),
      windowKey: decision.windowKey,
      amount: decision.proposedAmount,
      channel: evalInput.mode,
      intentId: intentId ?? null,
      status: 'RESERVED',
      ruleVersion: decision.ruleVersion,
      decisionRef: decision.decisionRef,
    },
  });

  return { decision, reservation };
}

export async function finalizeCashPolicyReservationInTx(
  tx: Pick<CashPolicyReservationTx, 'nidhiCashPolicyReservation'>,
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>,
  intentId: string,
  targetStatus: 'CONSUMED' | 'RELEASED',
): Promise<boolean> {
  const result = await tx.nidhiCashPolicyReservation.updateMany({
    where: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      intentId,
      status: 'RESERVED',
    },
    data: { status: targetStatus },
  });
  return result.count === 1;
}
