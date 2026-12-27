import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  lockSandboxLedger,
  postNidhiSandboxEventInTx,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { DepositDecimal } from './deposits/terms';
import type { NidhiPolicyActor } from './policyStore';

type Tx = Prisma.TransactionClient;

export type LoanChargeKind = 'PENALTY' | 'FEE';
export type LoanChargeStatus = 'ASSESSED' | 'PARTIAL' | 'PAID' | 'WAIVED' | 'REVERSED';
export type LoanChargeAccountingBasis = 'ACCRUAL_RECEIVABLE' | 'DIRECT_INCOME';

export interface LoanChargePolicyTerms {
  authorized: boolean;
  graceDays: number;
  maxCapAmount: string | null;
  accountingBasis: LoanChargeAccountingBasis;
  allowWaiver: boolean;
}

export interface LoanChargeObligationSnapshot {
  id: string;
  loanId: string;
  chargeKind: LoanChargeKind;
  sourceRuleRef: string;
  assessedAmount: string;
  paidAmount: string;
  waivedAmount: string;
  reversedAmount: string;
  status: LoanChargeStatus;
  version: number;
  valueDate: string;
}

export interface LoanChargePaymentSelection {
  obligationId: string;
  expectedVersion: number;
  amount: string;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function computeLoanChargeOutstanding(
  row: Pick<LoanChargeObligationSnapshot, 'assessedAmount' | 'paidAmount' | 'waivedAmount' | 'reversedAmount'>,
): string {
  const net = new DepositDecimal(row.assessedAmount)
    .minus(row.paidAmount)
    .minus(row.waivedAmount)
    .minus(row.reversedAmount);
  if (net.lt(0)) throw new Error('NIDHI_LOAN_CHARGE_OVERSETTLED');
  return net.toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP).toFixed(2);
}

export function deriveLoanChargeStatus(
  row: Pick<LoanChargeObligationSnapshot, 'assessedAmount' | 'paidAmount' | 'waivedAmount' | 'reversedAmount'>,
): LoanChargeStatus {
  const assessed = new DepositDecimal(row.assessedAmount);
  const paid = new DepositDecimal(row.paidAmount);
  const waived = new DepositDecimal(row.waivedAmount);
  const reversed = new DepositDecimal(row.reversedAmount);
  const outstanding = assessed.minus(paid).minus(waived).minus(reversed);
  if (outstanding.lt(0)) throw new Error('NIDHI_LOAN_CHARGE_OVERSETTLED');
  if (reversed.eq(assessed) && paid.isZero() && waived.isZero()) return 'REVERSED';
  if (outstanding.isZero()) return waived.gt(0) && paid.isZero() ? 'WAIVED' : 'PAID';
  if (paid.gt(0) || waived.gt(0) || reversed.gt(0)) return 'PARTIAL';
  return 'ASSESSED';
}

/**
 * Pure Phase 4 preview — creates ZERO postings and NEVER mutates principal
 * or ordinary interest balances. Rejects unsigned fees (`authorized === false`).
 */
export function previewLoanV2PenaltyAssessment(input: {
  loanId: string;
  chargeKind: LoanChargeKind;
  sourceRuleRef: string;
  basisAmount: string;
  rawChargeAmount: string;
  daysPastDue: number;
  valueDate: string;
  existingSourceRuleRefs: readonly string[];
  policy: LoanChargePolicyTerms;
}) {
  if (!input.policy.authorized) {
    throw new Error('NIDHI_LOAN_FEE_UNSIGNED_DISABLED');
  }
  if (input.existingSourceRuleRefs.includes(input.sourceRuleRef)) {
    throw new Error('NIDHI_LOAN_CHARGE_DUPLICATE');
  }
  const basis = new DepositDecimal(input.basisAmount);
  const raw = new DepositDecimal(input.rawChargeAmount);
  if (basis.lt(0) || raw.lte(0)) {
    throw new Error('NIDHI_LOAN_CHARGE_AMOUNT_INVALID');
  }
  if (input.daysPastDue <= input.policy.graceDays) {
    return {
      eligible: false as const,
      reason: 'WITHIN_GRACE_PERIOD' as const,
      assessedAmount: '0.00',
      accountingBasis: input.policy.accountingBasis,
      previewOnly: true as const,
      posted: false as const,
    };
  }
  const capped = input.policy.maxCapAmount !== null
    ? DepositDecimal.min(raw, new DepositDecimal(input.policy.maxCapAmount))
    : raw;
  const assessedAmount = capped.toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP).toFixed(2);
  return {
    eligible: true as const,
    reason: null,
    loanId: input.loanId,
    chargeKind: input.chargeKind,
    sourceRuleRef: input.sourceRuleRef,
    basisAmount: basis.toFixed(2),
    assessedAmount,
    valueDate: input.valueDate,
    accountingBasis: input.policy.accountingBasis,
    previewOnly: true as const,
    posted: false as const,
    quoteDigest: digest({
      loanId: input.loanId,
      chargeKind: input.chargeKind,
      sourceRuleRef: input.sourceRuleRef,
      assessedAmount,
      valueDate: input.valueDate,
      accountingBasis: input.policy.accountingBasis,
    }),
  };
}

/**
 * Pure Phase 4 charge-payment allocation & version check.
 * - Binds exact assessment IDs and optimistic versions (`expectedVersion`)
 * - Never counts penalties/fees toward principal or ordinary interest
 * - Rejects unallocated excess and unsupported/settled obligations
 */
export function allocateLoanV2ChargePayments(input: {
  obligations: readonly LoanChargeObligationSnapshot[];
  selections: readonly LoanChargePaymentSelection[];
  grossChargeBudget: string;
  accountingBasis: LoanChargeAccountingBasis;
}) {
  const budget = new DepositDecimal(input.grossChargeBudget).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);
  if (budget.lt(0)) throw new Error('NIDHI_LOAN_CHARGE_AMOUNT_INVALID');
  const byId = new Map(input.obligations.map((o) => [o.id, o]));
  const seen = new Set<string>();
  let totalAllocated = new DepositDecimal(0);

  const lines = input.selections.map((sel) => {
    if (seen.has(sel.obligationId)) throw new Error('NIDHI_LOAN_CHARGE_DUPLICATE');
    seen.add(sel.obligationId);
    const row = byId.get(sel.obligationId);
    if (!row) throw new Error('NIDHI_LOAN_CHARGE_NOT_FOUND');
    if (row.version !== sel.expectedVersion) throw new Error('NIDHI_LOAN_CHARGE_STALE_VERSION');
    if (['PAID', 'WAIVED', 'REVERSED'].includes(row.status)) {
      throw new Error('NIDHI_LOAN_CHARGE_NOT_OPEN');
    }
    const amt = new DepositDecimal(sel.amount).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);
    const outstanding = new DepositDecimal(computeLoanChargeOutstanding(row));
    if (!amt.gt(0) || amt.gt(outstanding)) {
      throw new Error('NIDHI_LOAN_CHARGE_EXCESS_REJECTED');
    }
    totalAllocated = totalAllocated.plus(amt);
    const nextPaid = new DepositDecimal(row.paidAmount).plus(amt).toFixed(2);
    return {
      obligationId: row.id,
      chargeKind: row.chargeKind,
      expectedVersion: row.version,
      nextVersion: row.version + 1,
      amount: amt.toFixed(2),
      remainingAfter: outstanding.minus(amt).toFixed(2),
      nextStatus: deriveLoanChargeStatus({
        assessedAmount: row.assessedAmount,
        paidAmount: nextPaid,
        waivedAmount: row.waivedAmount,
        reversedAmount: row.reversedAmount,
      }),
      // Single accounting basis per obligation component, never both.
      creditTarget:
        input.accountingBasis === 'ACCRUAL_RECEIVABLE' ? ('penalty_receivable' as const) : ('penalty_income' as const),
    };
  });

  if (!totalAllocated.eq(budget)) {
    throw new Error('NIDHI_LOAN_CHARGE_UNALLOCATED_EXCESS');
  }

  return {
    accountingBasis: input.accountingBasis,
    totalPenaltyPaid: lines
      .filter((l) => l.chargeKind === 'PENALTY')
      .reduce((s, l) => s.plus(l.amount), new DepositDecimal(0))
      .toFixed(2),
    totalFeePaid: lines
      .filter((l) => l.chargeKind === 'FEE')
      .reduce((s, l) => s.plus(l.amount), new DepositDecimal(0))
      .toFixed(2),
    totalChargePaid: totalAllocated.toFixed(2),
    lines,
    selectionDigest: digest({ accountingBasis: input.accountingBasis, lines }),
  };
}

/**
 * Pure waiver validation requiring separate Maker & Checker identities.
 */
export function validateLoanV2ChargeWaiver(input: {
  obligation: LoanChargeObligationSnapshot;
  waiverAmount: string;
  makerId: string;
  checkerId: string;
  policy: Pick<LoanChargePolicyTerms, 'allowWaiver'>;
}) {
  if (!input.policy.allowWaiver) throw new Error('NIDHI_LOAN_CHARGE_WAIVER_DISABLED');
  if (!input.makerId || !input.checkerId || input.makerId === input.checkerId) {
    throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  }
  const amount = new DepositDecimal(input.waiverAmount).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);
  const outstanding = new DepositDecimal(computeLoanChargeOutstanding(input.obligation));
  if (!amount.gt(0) || amount.gt(outstanding)) {
    throw new Error('NIDHI_LOAN_CHARGE_EXCESS_REJECTED');
  }
  const nextWaived = new DepositDecimal(input.obligation.waivedAmount).plus(amount).toFixed(2);
  return {
    obligationId: input.obligation.id,
    waivedAmount: amount.toFixed(2),
    remainingAfter: outstanding.minus(amount).toFixed(2),
    nextStatus: deriveLoanChargeStatus({
      assessedAmount: input.obligation.assessedAmount,
      paidAmount: input.obligation.paidAmount,
      waivedAmount: nextWaived,
      reversedAmount: input.obligation.reversedAmount,
    }),
    nextVersion: input.obligation.version + 1,
  };
}

/**
 * Returns unresolved (open) obligations blocking loan closure or old fail-closed servicing.
 */
export function listUnresolvedLoanCharges(obligations: readonly LoanChargeObligationSnapshot[]) {
  return obligations.filter((row) => new DepositDecimal(computeLoanChargeOutstanding(row)).gt(0));
}

export function canCloseLoanWithCharges(input: {
  obligations: readonly LoanChargeObligationSnapshot[];
  coveredObligationIds?: ReadonlySet<string>;
  grossSettlementAmounts?: ReadonlyMap<string, string>;
}): { ok: boolean; blockingObligationIds: string[] } {
  const unresolved = listUnresolvedLoanCharges(input.obligations);
  const blockingObligationIds: string[] = [];
  for (const row of unresolved) {
    const outstanding = new DepositDecimal(computeLoanChargeOutstanding(row));
    const covered = input.coveredObligationIds?.has(row.id) ?? false;
    const settling = input.grossSettlementAmounts?.get(row.id);
    if (!covered || !settling || !new DepositDecimal(settling).eq(outstanding)) {
      blockingObligationIds.push(row.id);
    }
  }
  return { ok: blockingObligationIds.length === 0, blockingObligationIds };
}

export async function listLoanChargeObligationsInTx(
  tx: Pick<Tx, 'nidhiLoanChargeObligation'>,
  scope: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>,
  loanId: string,
): Promise<LoanChargeObligationSnapshot[]> {
  const rows = await tx.nidhiLoanChargeObligation.findMany({
    where: { ...scope, loanId },
    orderBy: [{ valueDate: 'asc' }, { id: 'asc' }],
  });
  return rows.map((r) => ({
    id: r.id,
    loanId: r.loanId,
    chargeKind: r.chargeKind as LoanChargeKind,
    sourceRuleRef: r.sourceRuleRef,
    assessedAmount: r.assessedAmount.toFixed(2),
    paidAmount: r.paidAmount.toFixed(2),
    waivedAmount: r.waivedAmount.toFixed(2),
    reversedAmount: r.reversedAmount.toFixed(2),
    status: r.status as LoanChargeStatus,
    version: r.version,
    valueDate: r.valueDate.toISOString().slice(0, 10),
  }));
}

export async function assessLoanV2ChargeInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    loanId: string;
    chargeKind: LoanChargeKind;
    sourceRuleRef: string;
    basisAmount: string;
    rawChargeAmount: string;
    daysPastDue: number;
    valueDate: string;
    sourceRef: string;
    sequence: number;
    decisionId: string;
    idempotencyKey: string;
    policy: LoanChargePolicyTerms;
  },
) {
  await lockSandboxLedger(tx, actor, 'check');
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const existing = await listLoanChargeObligationsInTx(tx, scope, input.loanId);
  const preview = previewLoanV2PenaltyAssessment({
    loanId: input.loanId,
    chargeKind: input.chargeKind,
    sourceRuleRef: input.sourceRuleRef,
    basisAmount: input.basisAmount,
    rawChargeAmount: input.rawChargeAmount,
    daysPastDue: input.daysPastDue,
    valueDate: input.valueDate,
    existingSourceRuleRefs: existing.map((e) => e.sourceRuleRef),
    policy: input.policy,
  });
  if (!preview.eligible) return { assessed: false as const, reason: preview.reason };

  let assessmentEventId: string | null = null;
  if (input.policy.accountingBasis === 'ACCRUAL_RECEIVABLE') {
    const kind = input.chargeKind === 'PENALTY' ? 'loan_v2_penalty_assessed' : 'loan_v2_fee_assessed';
    const comp: Record<string, string> =
      input.chargeKind === 'PENALTY' ? { penalty: preview.assessedAmount } : { fee: preview.assessedAmount };
    const { event } = await postNidhiSandboxEventInTx(
      tx,
      actor,
      matrix,
      {
        kind,
        subjectRef: input.loanId,
        sourceRef: input.sourceRef,
        sequence: input.sequence,
        businessDate: input.valueDate,
        decisionId: input.decisionId,
        components: comp,
      },
      { allowV2LoanOperation: true },
    );
    assessmentEventId = event.id;
  }

  const obligation = await tx.nidhiLoanChargeObligation.create({
    data: {
      ...scope,
      loanId: input.loanId,
      chargeKind: input.chargeKind,
      sourceRuleRef: input.sourceRuleRef,
      basisAmount: preview.basisAmount,
      assessedAmount: preview.assessedAmount,
      paidAmount: '0.00',
      waivedAmount: '0.00',
      reversedAmount: '0.00',
      status: 'ASSESSED',
      version: 1,
      valueDate: sandboxLedgerBusinessDay(input.valueDate),
      assessmentEventId,
      policyDecisionId: input.decisionId,
      metadataJson: { accountingBasis: input.policy.accountingBasis, quoteDigest: preview.quoteDigest },
    },
  });
  await tx.nidhiLoanChargeSettlement.create({
    data: {
      ...scope,
      obligationId: obligation.id,
      eventId: assessmentEventId,
      action: 'ASSESS',
      amount: preview.assessedAmount,
      idempotencyKey: input.idempotencyKey,
    },
  });
  return { assessed: true as const, obligation, assessmentEventId };
}

export async function settleLoanV2ChargesInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  input: {
    loanId: string;
    eventId: string;
    receiptId?: string | null;
    selections: readonly LoanChargePaymentSelection[];
    grossChargeBudget: string;
    accountingBasis: LoanChargeAccountingBasis;
    idempotencyKeyPrefix: string;
  },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const obligations = await listLoanChargeObligationsInTx(tx, scope, input.loanId);
  const allocation = allocateLoanV2ChargePayments({
    obligations,
    selections: input.selections,
    grossChargeBudget: input.grossChargeBudget,
    accountingBasis: input.accountingBasis,
  });

  for (const line of allocation.lines) {
    const updated = await tx.nidhiLoanChargeObligation.updateMany({
      where: { id: line.obligationId, ...scope, version: line.expectedVersion },
      data: {
        paidAmount: { increment: line.amount },
        status: line.nextStatus,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new Error('NIDHI_LOAN_CHARGE_STALE_VERSION');
    await tx.nidhiLoanChargeSettlement.create({
      data: {
        ...scope,
        obligationId: line.obligationId,
        eventId: input.eventId,
        receiptId: input.receiptId ?? null,
        action: 'PAY',
        amount: line.amount,
        idempotencyKey: `${input.idempotencyKeyPrefix}:${line.obligationId}`,
      },
    });
  }
  return allocation;
}

export async function waiveLoanV2ChargeInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    obligationId: string;
    expectedVersion: number;
    waiverAmount: string;
    makerId: string;
    decisionId: string;
    sourceRef: string;
    sequence: number;
    businessDate: string;
    idempotencyKey: string;
    accountingBasis: LoanChargeAccountingBasis;
    policy: Pick<LoanChargePolicyTerms, 'allowWaiver'>;
  },
) {
  await lockSandboxLedger(tx, actor, 'check');
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const row = await tx.nidhiLoanChargeObligation.findFirst({ where: { id: input.obligationId, ...scope } });
  if (!row) throw new Error('NIDHI_LOAN_CHARGE_NOT_FOUND');
  if (row.version !== input.expectedVersion) throw new Error('NIDHI_LOAN_CHARGE_STALE_VERSION');

  const snapshot: LoanChargeObligationSnapshot = {
    id: row.id,
    loanId: row.loanId,
    chargeKind: row.chargeKind as LoanChargeKind,
    sourceRuleRef: row.sourceRuleRef,
    assessedAmount: row.assessedAmount.toFixed(2),
    paidAmount: row.paidAmount.toFixed(2),
    waivedAmount: row.waivedAmount.toFixed(2),
    reversedAmount: row.reversedAmount.toFixed(2),
    status: row.status as LoanChargeStatus,
    version: row.version,
    valueDate: row.valueDate.toISOString().slice(0, 10),
  };
  const plan = validateLoanV2ChargeWaiver({
    obligation: snapshot,
    waiverAmount: input.waiverAmount,
    makerId: input.makerId,
    checkerId: actor.userId,
    policy: input.policy,
  });

  let waiverEventId: string | null = null;
  if (input.accountingBasis === 'ACCRUAL_RECEIVABLE') {
    const kind = row.chargeKind === 'PENALTY' ? 'loan_v2_penalty_waived' : 'loan_v2_fee_waived';
    const comp: Record<string, string> =
      row.chargeKind === 'PENALTY' ? { penalty: plan.waivedAmount } : { fee: plan.waivedAmount };
    const { event } = await postNidhiSandboxEventInTx(
      tx,
      actor,
      matrix,
      {
        kind,
        subjectRef: row.loanId,
        sourceRef: input.sourceRef,
        sequence: input.sequence,
        businessDate: input.businessDate,
        decisionId: input.decisionId,
        components: comp,
      },
      { allowV2LoanOperation: true },
    );
    waiverEventId = event.id;
  }

  const updated = await tx.nidhiLoanChargeObligation.updateMany({
    where: { id: row.id, ...scope, version: input.expectedVersion },
    data: {
      waivedAmount: { increment: plan.waivedAmount },
      status: plan.nextStatus,
      waiverDecisionId: input.decisionId,
      version: { increment: 1 },
    },
  });
  if (updated.count !== 1) throw new Error('NIDHI_LOAN_CHARGE_STALE_VERSION');
  await tx.nidhiLoanChargeSettlement.create({
    data: {
      ...scope,
      obligationId: row.id,
      eventId: waiverEventId,
      action: 'WAIVE',
      amount: plan.waivedAmount,
      idempotencyKey: input.idempotencyKey,
    },
  });
  return { ...plan, waiverEventId };
}
