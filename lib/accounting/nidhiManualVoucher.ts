import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { bumpAccountBalance } from './balances';
import { defaultNormalSide, type AccountClass } from './enums';
import { prepareDecimalJournal } from './journalInput';
import {
  assertCurrentNidhiLedgerMaker,
  lockSandboxLedger,
  openSandboxLedgerPeriod,
  runNidhiLedgerTransaction,
  sandboxLedgerBusinessDay,
} from './nidhiLedger';
import { reconcileNidhiLedgerDay, requireNidhiReconciliationReport } from './nidhiLedgerControls';
import { computeFyCarryForwardLines } from './nidhiStatements';
import { buildDedupKey } from './postingKeys';
import prisma from '@/lib/db';
import { buildSandboxLedgerMatrixSummary } from '@/lib/nidhi/activation';
import { nidhiEvidenceHash, nidhiReference } from '@/lib/nidhi/approvalIntent';
import { requireNidhiBranchAuthority } from '@/lib/nidhi/branchAuthority';
import type { NidhiPolicyActor } from '@/lib/nidhi/policyStore';

type Actor = NidhiPolicyActor;

const RESTRICTED_CONTROL_SUBTYPES = new Set([
  'cash',
  'bank',
  'deposit',
  'receivable',
  'capital',
  'capital_pending',
  'clearing',
  'payable',
  'fd_liability',
  'rd_liability',
  'loan_receivable',
  'share_capital',
  'branch_cash',
  'bank_account',
]);

export const createCoaAccountSchema = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,24}$/),
  name: z.string().trim().min(2).max(120),
  classType: z.enum(['asset', 'liability', 'equity', 'income', 'expense']),
  subType: z.string().trim().max(48).optional(),
}).strict();

export const voucherLineSchema = z.object({
  accountId: nidhiReference,
  debit: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/),
  credit: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/),
  description: z.string().trim().max(240).optional(),
}).strict();

export const proposeVoucherSchema = z.object({
  entryDate: z.iso.date(),
  voucherRef: nidhiReference,
  reason: z.string().trim().min(3).max(500),
  evidenceHash: nidhiEvidenceHash,
  lines: z.array(voucherLineSchema).min(2).max(40),
}).strict();

const fiscalYearSchema = z.string().regex(/^FY\d{4}-\d{2}$/);

export async function listNidhiCoaWithUsage(actor: Pick<Actor, 'tenantId'>) {
  const [accounts, usageCounts] = await Promise.all([
    prisma.account.findMany({
      where: { tenantId: actor.tenantId, deletedAt: null },
      orderBy: [{ isActive: 'desc' }, { code: 'asc' }],
      select: {
        id: true,
        code: true,
        name: true,
        classType: true,
        subType: true,
        normalSide: true,
        isCash: true,
        isSystem: true,
        isActive: true,
      },
    }),
    prisma.journalLine.groupBy({
      by: ['accountId'],
      where: { entry: { tenantId: actor.tenantId, status: 'posted' } },
      _count: { id: true },
    }),
  ]);
  const counts = new Map(usageCounts.map((row) => [row.accountId, row._count.id]));
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  return {
    accounts: accounts.map((acc) => ({
      ...acc,
      postedLineCount: counts.get(acc.id) ?? 0,
      isRestrictedControl: acc.isSystem || RESTRICTED_CONTROL_SUBTYPES.has((acc.subType ?? '').toLowerCase()),
    })),
    postingMatrix: { version: matrix.version, sha256, ruleCount: Object.keys(matrix.accounts).length },
  };
}

export async function createNidhiCoaAccount(actor: Actor, input: z.input<typeof createCoaAccountSchema>) {
  const parsed = createCoaAccountSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const existing = await tx.account.findUnique({
      where: { tenantId_code: { tenantId: actor.tenantId, code: parsed.code } },
      select: { id: true },
    });
    if (existing) throw new Error('NIDHI_COA_CODE_DUPLICATE');

    const created = await tx.account.create({
      data: {
        tenantId: actor.tenantId,
        code: parsed.code,
        name: parsed.name,
        classType: parsed.classType,
        subType: parsed.subType ?? null,
        normalSide: defaultNormalSide(parsed.classType as AccountClass),
        isCash: parsed.subType === 'cash' || parsed.subType === 'bank',
        isSystem: false,
        isActive: true,
      },
    });
    await tx.accountingAuditLog.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        userId: actor.userId,
        action: 'coa_account_created',
        entityType: 'account',
        entityId: created.id,
        after: JSON.stringify({ code: created.code, name: created.name, classType: created.classType }),
      },
    });
    return created;
  });
}

export async function deactivateNidhiCoaAccount(actor: Actor, accountId: string, reason: string) {
  const note = z.string().trim().min(2).max(240).parse(reason);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const account = await tx.account.findFirst({
      where: { id: accountId, tenantId: actor.tenantId, deletedAt: null },
      select: { id: true, code: true, isSystem: true, isActive: true },
    });
    if (!account) throw new Error('NIDHI_COA_ACCOUNT_NOT_FOUND');
    if (account.isSystem) throw new Error('NIDHI_COA_SYSTEM_LOCKED');

    const postedLines = await tx.journalLine.count({
      where: { accountId: account.id, entry: { tenantId: actor.tenantId, status: 'posted' } },
    });
    if (postedLines > 0) throw new Error('NIDHI_COA_REFERENCED_IN_JOURNAL');

    const updated = await tx.account.update({
      where: { id: account.id },
      data: { isActive: false },
    });
    await tx.accountingAuditLog.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        userId: actor.userId,
        action: 'coa_account_deactivated',
        entityType: 'account',
        entityId: account.id,
        reason: note,
        before: JSON.stringify({ isActive: account.isActive }),
        after: JSON.stringify({ isActive: false }),
      },
    });
    return updated;
  });
}

export async function proposeNidhiManualVoucher(actor: Actor, input: z.input<typeof proposeVoucherSchema>) {
  const parsed = proposeVoucherSchema.parse(input);
  const prepared = prepareDecimalJournal(parsed.lines);
  const date = sandboxLedgerBusinessDay(parsed.entryDate);

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await openSandboxLedgerPeriod(tx, actor, date);

    const uniqueAccountIds = [...new Set(prepared.lines.map((l) => l.accountId))];
    const accounts = await tx.account.findMany({
      where: { id: { in: uniqueAccountIds }, tenantId: actor.tenantId, isActive: true, deletedAt: null },
      select: { id: true, code: true, isSystem: true, subType: true },
    });
    if (accounts.length !== uniqueAccountIds.length) {
      throw new Error('NIDHI_COA_ACCOUNT_INVALID');
    }

    const dedupKey = buildDedupKey('nidhi_manual_voucher', actor.tenantId, `${actor.appType}:${actor.branchId}:${parsed.voucherRef}`) ?? undefined;
    if (dedupKey) {
      const prior = await tx.journalEntry.findUnique({ where: { dedupKey }, select: { id: true } });
      if (prior) throw new Error('NIDHI_VOUCHER_REF_DUPLICATE');
    }

    const controlOverride = accounts.some(
      (a) => a.isSystem || RESTRICTED_CONTROL_SUBTYPES.has((a.subType ?? '').toLowerCase()),
    );
    const entryId = randomUUID();
    const entry = await tx.journalEntry.create({
      data: {
        id: entryId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entryNo: parsed.voucherRef,
        entryDate: date,
        narration: parsed.reason,
        status: 'draft',
        sourceType: 'nidhi_manual_voucher',
        sourceId: parsed.voucherRef,
        voucherType: 'Journal',
        dedupKey,
        totalDebit: prepared.totalDebit,
        totalCredit: prepared.totalCredit,
        createdById: actor.userId,
        lines: {
          create: prepared.lines.map((line, index) => ({
            accountId: line.accountId,
            debit: line.debit,
            credit: line.credit,
            description: parsed.lines[index]?.description ?? parsed.reason,
            lineNo: index + 1,
          })),
        },
      },
    });

    const approval = await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_manual_voucher',
        entityId: entry.id,
        amount: prepared.totalDebit,
        approverRole: 'nidhi_policy_checker',
        status: 'pending',
        requestedById: actor.userId,
        reviewNote: `${parsed.reason} [ev:${parsed.evidenceHash.slice(0, 12)}]${controlOverride ? ' [CONTROL_ACCOUNT]' : ''}`,
      },
    });

    await tx.accountingAuditLog.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        userId: actor.userId,
        action: 'manual_voucher_proposed',
        entityType: 'nidhi_manual_voucher',
        entityId: entry.id,
        reason: parsed.reason,
        after: JSON.stringify({
          approvalId: approval.id,
          voucherRef: parsed.voucherRef,
          totalDebit: prepared.totalDebit.toFixed(2),
          controlOverride,
          evidenceHash: parsed.evidenceHash,
        }),
      },
    });

    return { entryId: entry.id, approvalId: approval.id, controlOverride };
  });
}

export async function approveNidhiManualVoucher(actor: Actor, approvalId: string) {
  const id = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const request = await tx.accountingApproval.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_manual_voucher',
        approverRole: 'nidhi_policy_checker',
      },
    });
    if (!request) throw new Error('NIDHI_VOUCHER_NOT_FOUND');
    if (request.requestedById === actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');

    const entry = await tx.journalEntry.findFirst({
      where: {
        id: request.entityId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        sourceType: 'nidhi_manual_voucher',
      },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!entry) throw new Error('NIDHI_VOUCHER_NOT_FOUND');

    if (request.status === 'approved' && entry.status === 'posted' && request.approvedById === actor.userId) {
      return { approval: request, entry, replayed: true };
    }
    if (request.status !== 'pending' || entry.status !== 'draft') {
      throw new Error('NIDHI_VOUCHER_STATE_CONFLICT');
    }

    await assertCurrentNidhiLedgerMaker(tx, actor, request.requestedById);
    const periodKey = await openSandboxLedgerPeriod(tx, actor, entry.entryDate);
    const prepared = prepareDecimalJournal(entry.lines.map((l) => ({ accountId: l.accountId, debit: l.debit.toFixed(2), credit: l.credit.toFixed(2) })));
    const cashAccounts = await tx.account.findMany({
      where: { tenantId: actor.tenantId, id: { in: prepared.lines.map((line) => line.accountId) }, subType: 'cash' },
      select: { id: true },
    });
    const cashIds = new Set(cashAccounts.map(({ id }) => id));
    const cashLines = prepared.lines.filter((line) => cashIds.has(line.accountId));
    const cash = Prisma.Decimal.max(
      cashLines.reduce((total, line) => total.plus(line.debit), new Prisma.Decimal(0)),
      cashLines.reduce((total, line) => total.plus(line.credit), new Prisma.Decimal(0)),
    );
    await requireNidhiBranchAuthority(tx, actor, {
      action: 'manual_voucher', subject: entry.id, requesterId: request.requestedById,
      intent: JSON.stringify([id, entry.entryDate, prepared.lines]), amount: prepared.totalDebit, cash,
    });

    const now = new Date();
    const updatedEntry = await tx.journalEntry.update({
      where: { id: entry.id },
      data: { status: 'posted', approvedById: actor.userId, approvedAt: now },
    });
    for (const line of [...entry.lines].sort((a, b) => a.accountId.localeCompare(b.accountId))) {
      await bumpAccountBalance(tx, line.accountId, entry.entryDate, line.debit, line.credit, periodKey);
    }
    const updatedApproval = await tx.accountingApproval.update({
      where: { id: request.id },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: now },
    });

    await tx.accountingAuditLog.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        userId: actor.userId,
        action: 'manual_voucher_posted',
        entityType: 'nidhi_manual_voucher',
        entityId: entry.id,
        after: JSON.stringify({ approvalId: request.id, periodKey, totalDebit: entry.totalDebit.toFixed(2) }),
      },
    });

    return { approval: updatedApproval, entry: updatedEntry, replayed: false };
  });
}

export async function rejectNidhiManualVoucher(actor: Actor, approvalId: string, reason: string) {
  const id = nidhiReference.parse(approvalId);
  const note = z.string().trim().min(2).max(500).parse(reason);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const request = await tx.accountingApproval.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_manual_voucher',
        approverRole: 'nidhi_policy_checker',
      },
    });
    if (!request) throw new Error('NIDHI_VOUCHER_NOT_FOUND');
    if (request.requestedById === actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    if (request.status !== 'pending') throw new Error('NIDHI_VOUCHER_STATE_CONFLICT');

    const now = new Date();
    await tx.journalEntry.update({
      where: { id: request.entityId },
      data: { status: 'rejected', approvedById: actor.userId, approvedAt: now },
    });
    const updated = await tx.accountingApproval.update({
      where: { id: request.id },
      data: { status: 'rejected', approvedById: actor.userId, reviewedAt: now, reviewNote: note },
    });
    await tx.accountingAuditLog.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        userId: actor.userId,
        action: 'manual_voucher_rejected',
        entityType: 'nidhi_manual_voucher',
        entityId: request.entityId,
        reason: note,
      },
    });
    return updated;
  });
}

/**
 * Self-consistency reconciliation helper: derives book snapshots from `nidhiFinancialEvent`
 * (collapsing multi-component receipts onto one `AccountEntry` per cash/bank account).
 * It does NOT substitute for independent external bank/subledger books passed directly to
 * `reconcileNidhiLedgerDay`.
 */
export async function runAutoSubledgerReconciliation(actor: Actor, businessDate: string) {
  const date = sandboxLedgerBusinessDay(businessDate);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const events = await prisma.nidhiFinancialEvent.findMany({
    where: { ...scope, businessDate: date },
    orderBy: { id: 'asc' },
    include: { cashEntry: true },
  });

  const netByBookAccount = new Map<string, InstanceType<typeof Prisma.Decimal>>();
  const cashKeys = new Set(['branch_cash', 'agent_cash', 'bank_account']);
  for (const event of events) {
    // One AccountEntry covers the full event, including multi-component receipts.
    const countedCash = new Set<string>();
    function addMovement(accountId: string, key: string | undefined, amount: Prisma.Decimal) {
      let movement = amount;
      if (event.cashEntry && key && cashKeys.has(key)) {
        if (countedCash.has(accountId)) return;
        countedCash.add(accountId);
        movement = event.cashEntry.type === 'nidhi_receipt' ? event.cashEntry.amount : event.cashEntry.amount.neg();
      }
      netByBookAccount.set(accountId, (netByBookAccount.get(accountId) ?? new Prisma.Decimal(0)).plus(movement));
    }
    const allocations = Array.isArray(event.allocation)
      ? (event.allocation as Array<{
          debitKey?: string;
          creditKey?: string;
          debitAccountId?: string;
          creditAccountId?: string;
          amount?: string;
        }>)
      : [];
    for (const row of allocations) {
      if (!row.debitAccountId || !row.creditAccountId || !row.amount) continue;
      const drAmt = event.reversesEventId ? new Prisma.Decimal(row.amount).neg() : new Prisma.Decimal(row.amount);
      const crAmt = drAmt.neg();

      addMovement(row.debitAccountId, row.debitKey, drAmt);
      addMovement(row.creditAccountId, row.creditKey, crAmt);
    }
  }

  const previous = await prisma.nidhiLedgerDay.findUnique({
    where: { tenantId_appType_branchId_businessDate: { ...scope, businessDate: date } },
    select: { report: true },
  });
  const prevReport = previous && requireNidhiReconciliationReport(previous.report);
  for (const prevCheck of prevReport?.checks ?? []) {
    if (prevCheck.accountId && !netByBookAccount.has(prevCheck.accountId)) {
      netByBookAccount.set(prevCheck.accountId, new Prisma.Decimal(0));
    }
  }

  const snapshots = [...netByBookAccount.entries()].map(([accountId, net]) => ({
    accountId,
    reference: `auto-subledger-${businessDate}`,
    netDebit: net.toFixed(2),
  }));

  return reconcileNidhiLedgerDay(actor, businessDate, snapshots);
}

export async function requestNidhiFyCarryForward(actor: Actor, fiscalYear: string, reason: string) {
  const fy = fiscalYearSchema.parse(fiscalYear);
  const note = z.string().trim().min(2).max(500).parse(reason);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const periods = await tx.accountingPeriod.findMany({
      where: { tenantId: actor.tenantId, appType: actor.appType, fiscalYear: fy },
      select: { id: true, status: true },
    });
    if (periods.length === 0) throw new Error('NIDHI_FY_NOT_FOUND');
    if (periods.some((p) => p.status !== 'closed')) throw new Error('NIDHI_FY_OPEN_PERIODS_EXIST');

    const alreadyPosted = await tx.journalEntry.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        sourceType: 'nidhi_fy_carry_forward',
        sourceId: fy,
        status: 'posted',
      },
      select: { id: true },
    });
    if (alreadyPosted) throw new Error('NIDHI_FY_ALREADY_CARRIED_FORWARD');

    const pending = await tx.accountingApproval.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_fy_carry_forward',
        entityId: fy,
        status: 'pending',
      },
    });
    if (pending) {
      if (pending.requestedById === actor.userId && pending.reviewNote === note) return pending;
      throw new Error('NIDHI_FY_REQUEST_CONFLICT');
    }

    return tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_fy_carry_forward',
        entityId: fy,
        amount: 0,
        approverRole: 'nidhi_policy_checker',
        status: 'pending',
        requestedById: actor.userId,
        reviewNote: note,
      },
    });
  });
}

export async function approveNidhiFyCarryForward(actor: Actor, approvalId: string) {
  const id = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const request = await tx.accountingApproval.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_fy_carry_forward',
        approverRole: 'nidhi_policy_checker',
      },
    });
    if (!request || request.requestedById === actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');

    const fy = fiscalYearSchema.parse(request.entityId);
    const priorEntry = await tx.journalEntry.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        sourceType: 'nidhi_fy_carry_forward',
        sourceId: fy,
        status: 'posted',
      },
    });
    if (request.status === 'approved' && priorEntry && request.approvedById === actor.userId) {
      return { approval: request, entryId: priorEntry.id, replayed: true };
    }
    if (request.status !== 'pending' || priorEntry) {
      throw new Error('NIDHI_FY_CARRY_FORWARD_CONFLICT');
    }

    await assertCurrentNidhiLedgerMaker(tx, actor, request.requestedById);
    const periods = await tx.accountingPeriod.findMany({
      where: { tenantId: actor.tenantId, appType: actor.appType, fiscalYear: fy },
      orderBy: { periodTo: 'asc' },
    });
    if (periods.length === 0 || periods.some((p) => p.status !== 'closed')) {
      throw new Error('NIDHI_FY_OPEN_PERIODS_EXIST');
    }
    const minFrom = periods[0].periodFrom;
    const maxTo = periods[periods.length - 1].periodTo;
    const finalPeriodKey = periods[periods.length - 1].periodKey;

    const [accounts, journalSums] = await Promise.all([
      tx.account.findMany({
        where: { tenantId: actor.tenantId, deletedAt: null },
        select: { id: true, code: true, name: true, classType: true, subType: true },
      }),
      tx.journalLine.groupBy({
        by: ['accountId'],
        where: {
          entry: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            branchId: actor.branchId,
            status: 'posted',
            entryDate: { gte: minFrom, lte: maxTo },
          },
        },
        _sum: { debit: true, credit: true },
      }),
    ]);

    const retainedAccount = accounts.find((a) => a.code === '3200') ?? accounts.find((a) => a.classType === 'equity');
    if (!retainedAccount) throw new Error('NIDHI_RETAINED_EARNINGS_ACCOUNT_REQUIRED');

    const carryForward = computeFyCarryForwardLines(
      accounts,
      journalSums.map((row) => ({
        accountId: row.accountId,
        debit: (row._sum.debit ?? 0).toString(),
        credit: (row._sum.credit ?? 0).toString(),
      })),
      retainedAccount.id,
    );

    const now = new Date();
    let entryId: string | null = null;
    if (carryForward.lines.length >= 2) {
      const prepared = prepareDecimalJournal(carryForward.lines);
      await requireNidhiBranchAuthority(tx, actor, {
        action: 'fiscal_year_carry_forward', subject: fy, requesterId: request.requestedById,
        intent: JSON.stringify([id, maxTo, prepared.lines]), amount: prepared.totalDebit, cash: new Prisma.Decimal(0),
      });
      const entry = await tx.journalEntry.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          entryNo: `FY-CF-${fy}`,
          entryDate: maxTo,
          narration: `FY carry-forward ${fy}: ${request.reviewNote ?? ''}`.trim(),
          status: 'posted',
          sourceType: 'nidhi_fy_carry_forward',
          sourceId: fy,
          voucherType: 'Journal',
          dedupKey: buildDedupKey('nidhi_fy_carry_forward', actor.tenantId, `${actor.appType}:${actor.branchId}:${fy}`),
          totalDebit: prepared.totalDebit,
          totalCredit: prepared.totalCredit,
          createdById: request.requestedById,
          approvedById: actor.userId,
          approvedAt: now,
          lines: {
            create: prepared.lines.map((line, idx) => ({
              ...line,
              description: carryForward.lines[idx]?.description ?? `FY carry-forward ${fy}`,
              lineNo: idx + 1,
            })),
          },
        },
      });
      entryId = entry.id;
      for (const line of [...prepared.lines].sort((a, b) => a.accountId.localeCompare(b.accountId))) {
        await bumpAccountBalance(tx, line.accountId, maxTo, line.debit, line.credit, finalPeriodKey);
      }
    }

    const updatedApproval = await tx.accountingApproval.update({
      where: { id: request.id },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: now },
    });
    await tx.accountingAuditLog.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        userId: actor.userId,
        action: 'fy_carry_forward_approved',
        entityType: 'nidhi_fy_carry_forward',
        entityId: fy,
        after: JSON.stringify({
          approvalId: request.id,
          entryId,
          netSurplus: carryForward.netSurplus,
          totalDebit: carryForward.totalDebit,
        }),
      },
    });

    return { approval: updatedApproval, entryId, netSurplus: carryForward.netSurplus, replayed: false };
  });
}
