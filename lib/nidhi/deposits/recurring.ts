import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import {
  assertCurrentNidhiLedgerMaker, lockSandboxLedger, postNidhiSandboxEventInTx, runNidhiLedgerTransaction, sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { nidhiMoney, nidhiReference } from '../approvalIntent';
import { requireNidhiDepositShareEligibility } from '../membership/members';
import { recordShareRestrictionSnapshotInTx } from '../membership/shareRestrictions';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';
import { assertNidhiDepositCapacity, contractedDepositQuote, recheckNidhiDepositApplication, scopedDepositAccount } from './accounts';
import {
  evaluateRdInstallmentStatus,
  rdRescheduleSchema,
} from './productLifecycleRules';
import { DepositDecimal } from './terms';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;
export const recurringReceiptSchema = z.object({
  accountId: nidhiReference, requestKey: nidhiReference, valueDate: z.iso.date(), amount: nidhiMoney,
  mode: z.literal('BRANCH_CASH'),
}).strict();
type Receipt = z.infer<typeof recurringReceiptSchema>;
type Allocation = { installmentId: string; amount: string };

async function remainingSchedule(tx: Tx, { tenantId, appType, branchId }: Actor, accountId: string) {
  const scope = { tenantId, appType, branchId };
  const [installments, allocated] = await Promise.all([
    tx.nidhiDepositInstallment.findMany({ where: { ...scope, accountId }, orderBy: { sequence: 'asc' } }),
    tx.nidhiDepositAllocation.groupBy({
      by: ['installmentId'],
      where: { ...scope, contribution: { ...scope, accountId, event: { ...scope, reversal: { is: null } } } },
      _sum: { amount: true },
    }),
  ]);
  const balances = new Map(allocated.map((row) => [row.installmentId, row._sum.amount ?? 0]));
  return installments.map(({ id, dueDate, amount, sequence }) => ({
    id, dueDate, sequence, amount: amount.toFixed(2), remaining: new DepositDecimal(amount).minus(balances.get(id) ?? 0),
  }));
}

export function recurringDraft(receipt: Receipt, allocation: Allocation[]) {
  const principal = new DepositDecimal(receipt.amount).toFixed(2);
  const digest = createHash('sha256')
    .update(JSON.stringify([receipt.accountId, receipt.requestKey, receipt.mode, receipt.valueDate, principal,
      allocation.map((row) => [row.installmentId, row.amount])])).digest('hex');
  return {
    kind: 'rd_branch_receipt', subjectRef: receipt.accountId, businessDate: receipt.valueDate, sourceRef: `rd-receipt-${digest}`,
    sequence: 1, components: { principal },
  } as const;
}

export async function planRecurringReceipt(
  tx: Tx, actor: Actor, receipt: Receipt, options?: { allowAccrualCorrection?: boolean },
) {
  const { tenantId, appType, branchId } = actor;
  const { accountId, requestKey } = receipt;
  const date = sandboxLedgerBusinessDay(receipt.valueDate);
  const account = await scopedDepositAccount(tx, actor, accountId);
  if (account.kind !== 'RD' || !['funding_pending', 'active'].includes(account.status) ||
      date < account.openedOn || date >= account.maturityDate) throw new Error('NIDHI_RD_RECEIPT_STATE');
  const existing = await tx.nidhiDepositContribution.findUnique({
    where: { tenantId_appType_branchId_accountId_requestKey: { tenantId, appType, branchId, accountId, requestKey } },
    include: { event: true, allocations: { orderBy: { installment: { sequence: 'asc' } } } },
  });
  const amount = new DepositDecimal(receipt.amount);
  if (!amount.gt(0)) throw new Error('NIDHI_RD_RECEIPT_AMOUNT');
  if (existing) {
    if (!existing.amount.eq(amount) || existing.valueDate.getTime() !== date.getTime() ||
        existing.event.kind !== 'rd_branch_receipt') {
      throw new Error('NIDHI_RD_RECEIPT_CONFLICT');
    }
    const allocation = existing.allocations.map(({ installmentId, amount }) => ({ installmentId, amount: amount.toFixed(2) }));
    return { account, allocation, existing, date, draft: recurringDraft(receipt, allocation) };
  }
  if (!options?.allowAccrualCorrection && (
    await tx.nidhiDepositAccrual.count({
      where: { tenantId, appType, branchId, accountId, through: { gt: date },
        event: { tenantId, appType, branchId, reversal: { is: null } } },
    }) > 0 ||
    await tx.nidhiDepositAccrualRevision.count({
      where: { tenantId, appType, branchId, accountId, through: { gt: date },
        event: { tenantId, appType, branchId, reversal: { is: null } } },
    }) > 0
  )) throw new Error('NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED');
  if (account.status === 'funding_pending') await recheckNidhiDepositApplication(tx, actor, account);
  else await requireNidhiDepositShareEligibility(tx, actor, account.memberProfileId, 'RD', true);
  const { terms } = contractedDepositQuote(account);
  const allocation: Allocation[] = [];
  const schedule = await remainingSchedule(tx, actor, accountId);
  if (schedule.some((row) => row.remaining.lt(0))) throw new Error('NIDHI_RD_ALLOCATION_MISMATCH');
  let remaining = amount;
  for (const row of schedule) {
    if (remaining.eq(0)) break;
    if (row.remaining.eq(0) || (row.dueDate > date && !terms.earlyContributions) ||
        (row.dueDate < date && !terms.lateContributions)) continue;
    const applied = row.remaining.lt(remaining) ? row.remaining : remaining;
    if (applied.lt(row.remaining) && !terms.partialContributions) throw new Error('NIDHI_RD_PARTIAL_DISABLED');
    allocation.push({ installmentId: row.id, amount: applied.toFixed(2) });
    remaining = remaining.minus(applied);
  }
  if (!remaining.eq(0)) throw new Error('NIDHI_RD_UNALLOCATED_AMOUNT');
  return { account, allocation, existing, date, draft: recurringDraft(receipt, allocation) };
}

export function quoteNidhiRecurringReceipt(actor: Actor, input: z.input<typeof recurringReceiptSchema>) {
  const receipt = recurringReceiptSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const { draft, allocation } = await planRecurringReceipt(tx, actor, receipt);
    const installments = await tx.nidhiDepositInstallment.findMany({
      where: {
        tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, accountId: receipt.accountId,
        id: { in: allocation.map((row) => row.installmentId) },
      },
      select: { id: true, sequence: true, dueDate: true },
    });
    const byId = new Map(installments.map((row) => [row.id, row]));
    return {
      draft, allocation: allocation.map((row) => {
        const installment = byId.get(row.installmentId);
        if (!installment) throw new Error('NIDHI_RD_ALLOCATION_MISMATCH');
        return { ...row, sequence: installment.sequence, dueDate: installment.dueDate.toISOString().slice(0, 10) };
      }),
    };
  });
}

export async function postNidhiRecurringReceiptInTx(
  tx: Tx, actor: Actor, matrix: NidhiPostingMatrix, input: z.input<typeof recurringReceiptSchema>, decisionId: string,
  options?: { allowAccrualCorrection?: boolean },
) {
  const receipt = recurringReceiptSchema.parse(input);
  const { tenantId, appType, branchId } = actor;
  await lockSandboxLedger(tx, actor);
  const { account, draft, allocation, existing, date } = await planRecurringReceipt(tx, actor, receipt, options);
  if (!existing) {
    if (account.status === 'funding_pending') await assertCurrentNidhiLedgerMaker(tx, actor, account.makerId);
    await assertNidhiDepositCapacity(tx, actor, matrix, new DepositDecimal(draft.components.principal));
  }
  const { event } = await postNidhiSandboxEventInTx(tx, actor, matrix, { ...draft, decisionId });
  if (existing) {
    if (existing.eventId !== event.id) throw new Error('NIDHI_RD_RECEIPT_CONFLICT');
    return existing;
  }
  const contribution = await tx.nidhiDepositContribution.create({ data: {
    tenantId, appType, branchId, accountId: account.id, requestKey: receipt.requestKey,
    amount: draft.components.principal, valueDate: date, eventId: event.id,
  } });
  await tx.nidhiDepositAllocation.createMany({ data: allocation.map((row) => ({
    ...row, tenantId, appType, branchId, contributionId: contribution.id,
  })) });
  if (account.status === 'funding_pending') {
    await recordShareRestrictionSnapshotInTx(tx, actor, {
      memberProfileId: account.memberProfileId, obligationType: 'RD', obligationId: account.id,
      inceptionDate: date, shareTermsId: account.shareTermsId,
    });
    await tx.nidhiDepositAccount.update({ where: { id: account.id, tenantId, appType, branchId }, data: { status: 'active' } });
  }
  return contribution;
}

export function postNidhiRecurringReceipt(
  actor: Actor, matrix: NidhiPostingMatrix, input: z.input<typeof recurringReceiptSchema>, decisionId: string,
) {
  return runNidhiLedgerTransaction((tx) => postNidhiRecurringReceiptInTx(tx, actor, matrix, input, decisionId));
}

export function readNidhiRecurringSchedule(actor: Actor, id: string) {
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const account = await scopedDepositAccount(tx, actor, id);
    if (account.kind !== 'RD') throw new Error('NIDHI_RD_RECEIPT_STATE');
    return (await remainingSchedule(tx, actor, id)).map(({ remaining, ...row }) => ({
      ...row, dueDate: row.dueDate.toISOString().slice(0, 10), remaining: remaining.toFixed(2),
    }));
  });
}

export function getRdScheduleStatus(actor: Actor, accountId: string, businessDateIso: string, graceDays = 0, lateFeeRatePct = '0') {
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const account = await scopedDepositAccount(tx, actor, accountId);
    if (account.kind !== 'RD') throw new Error('NIDHI_RD_RECEIPT_STATE');
    const [rows, approvedReschedules] = await Promise.all([
      remainingSchedule(tx, actor, accountId),
      tx.accountingApproval.findMany({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          entityType: 'nidhi_rd_reschedule',
          entityId: accountId,
          status: 'approved',
        },
        select: { reviewNote: true },
      }),
    ]);
    const totalShiftDays = approvedReschedules.reduce((sum, item) => {
      try {
        const parsed = rdRescheduleSchema.safeParse(JSON.parse(item.reviewNote ?? '{}'));
        return sum + (parsed.success ? parsed.data.shiftDays : 0);
      } catch {
        return sum;
      }
    }, 0);
    return rows.map((row) => {
      const effectiveDate = row.remaining.gt(0) && totalShiftDays > 0
        ? new Date(row.dueDate.getTime() + totalShiftDays * 86_400_000)
        : row.dueDate;
      const dueDate = effectiveDate.toISOString().slice(0, 10);
      const paidAmount = new DepositDecimal(row.amount).minus(row.remaining).toFixed(2);
      const evaluated = evaluateRdInstallmentStatus({
        dueDateIso: dueDate,
        amount: row.amount,
        paidAmount,
        businessDateIso,
        graceDays,
        lateFeeRatePct,
      });
      return {
        id: row.id,
        sequence: row.sequence,
        dueDate,
        scheduledAmount: row.amount,
        paidAmount,
        remainingAmount: row.remaining.toFixed(2),
        ...evaluated,
      };
    });
  });
}

export function proposeRdReschedule(actor: Actor, input: z.input<typeof rdRescheduleSchema>) {
  const parsed = rdRescheduleSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const account = await scopedDepositAccount(tx, actor, parsed.accountId);
    if (account.kind !== 'RD' || !['funding_pending', 'active'].includes(account.status)) {
      throw new Error('NIDHI_RD_RECEIPT_STATE');
    }
    const approval = await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_rd_reschedule',
        entityId: account.id,
        amount: 0,
        approverRole: 'nidhi_policy_checker',
        status: 'pending',
        requestedById: actor.userId,
        reviewNote: JSON.stringify(parsed),
      },
    });
    return { approvalId: approval.id, status: approval.status, ...parsed };
  });
}

export function approveRdReschedule(actor: Actor, approvalId: string) {
  const id = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const req = await tx.accountingApproval.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_rd_reschedule',
        approverRole: 'nidhi_policy_checker',
      },
    });
    if (!req || req.requestedById === actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    if (req.status !== 'pending') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    const parsed = rdRescheduleSchema.parse(JSON.parse(req.reviewNote ?? '{}'));

    const schedule = await remainingSchedule(tx, actor, parsed.accountId);
    const shiftedCount = schedule.filter((row) => row.remaining.gt(0)).length;
    await tx.accountingApproval.update({
      where: { id: req.id },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: new Date() },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_rd_rescheduled',
        entityType: 'nidhi_deposit_account',
        entityId: parsed.accountId,
        newValue: JSON.stringify({ ...parsed, shiftedCount }),
      },
    });
    return { approvalId: req.id, accountId: parsed.accountId, shiftedCount };
  });
}
