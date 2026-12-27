import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { assertCurrentNidhiLedgerMaker, sandboxLedgerBusinessDay, lockSandboxLedger, runNidhiLedgerTransaction } from './nidhiLedger';
import { isV2LoanReceiptKind, receiptDebitKeyForKind } from './nidhiPostingPlan';
import { NIDHI_JOURNAL_SOURCE } from './postingKeys';
import type { NidhiPolicyActor } from '@/lib/nidhi/policyStore';

type Actor = NidhiPolicyActor;
type Tx = Prisma.TransactionClient;
const allocationSchema = z.array(z.object({
  debitKey: z.string(), creditKey: z.string(), debitAccountId: z.string(), creditAccountId: z.string(),
  amount: z.string().regex(/^\d{1,16}\.\d{2}$/),
})).min(1);
const snapshotSchema = z.array(z.object({
  accountId: z.string().min(1), reference: z.string().trim().min(1).max(191),
  netDebit: z.string().regex(/^-?\d{1,28}\.\d{2}$/),
}));
const reportSchema = z.object({
  version: z.number().int().optional(),
  sourceEvents: z.array(z.object({ id: z.string() })),
  checks: z.array(z.object({ accountId: z.string() })),
});
const independentBooks = new Set([
  'fd_liability', 'rd_liability', 'savings_liability', 'share_subscription_pending', 'share_capital',
  'interest_payable', 'matured_payable', 'unclaimed_payable', 'tds_payable',
  'loan_receivable', 'loan_interest_receivable', 'penalty_receivable', 'loan_loss_provision',
  'interest_income', 'penalty_income',
  'agent_cash', 'branch_cash', 'bank_account', 'interbranch_clearing',
]);
const reconciliationVersion = 2;
export function requireNidhiReconciliationReport(value: unknown) {
  const parsed = reportSchema.safeParse(value);
  if (!parsed.success) throw new Error('NIDHI_LEDGER_RECONCILIATION_REQUIRED');
  return parsed.data;
}
const Aggregate = Prisma.Decimal.clone({ precision: 34 });
type BookSnapshot = z.input<typeof snapshotSchema>[number];

function ledgerScope({ tenantId, appType, branchId }: Actor) {
  return { tenantId, appType, branchId };
}

/** Offline daily check. The caller supplies independent, scope-verified daily movements. */
export function reconcileNidhiLedgerDay(actor: Actor, businessDate: string, bookSnapshots: readonly BookSnapshot[]) {
  const date = sandboxLedgerBusinessDay(businessDate);
  const snapshots = snapshotSchema.parse(bookSnapshots);
  if (new Set(snapshots.map((snapshot) => snapshot.accountId)).size !== snapshots.length) {
    throw new Error('NIDHI_RECONCILIATION_DUPLICATE_BOOK');
  }
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const scope = ledgerScope(actor);
    if (snapshots.length && await tx.account.count({
      where: { tenantId: actor.tenantId, id: { in: snapshots.map(({ accountId }) => accountId) } },
    }) !== snapshots.length) throw new Error('NIDHI_RECONCILIATION_ACCOUNT_SCOPE');
    const day = { ...scope, businessDate: date };
    const previous = await tx.nidhiLedgerDay.findUnique({ where: { tenantId_appType_branchId_businessDate: day } });
    const events = await tx.nidhiFinancialEvent.findMany({
      where: day, orderBy: { id: 'asc' },
      include: { journal: { include: { lines: { orderBy: { lineNo: 'asc' } } } },
        cashEntry: true, bankEvidence: true, outbox: true,
        reverses: { select: { kind: true, tenantId: true, appType: true, branchId: true } } },
    });
    const journalIds = await tx.journalEntry.findMany({
      where: { ...scope, entryDate: date, sourceType: NIDHI_JOURNAL_SOURCE }, select: { id: true },
    });
    const eventJournals = new Set(events.map(({ journalEntryId }) => journalEntryId));
    const orphanJournalIds = journalIds.filter(({ id }) => !eventJournals.has(id)).map(({ id }) => id);
    const netByAccount = new Map<string, InstanceType<typeof Aggregate>>();
    const requiredBooks = new Set<string>();
    if (previous) {
      for (const check of requireNidhiReconciliationReport(previous.report).checks) requiredBooks.add(check.accountId);
    }
    const mismatchedEventIds: string[] = [];
    for (const event of events) {
      const journal = event.journal;
      const parsed = allocationSchema.safeParse(event.allocation);
      let debit = new Aggregate(0);
      let credit = new Aggregate(0);
      if (parsed.success) {
        for (const line of parsed.data) {
          if (independentBooks.has(line.debitKey)) requiredBooks.add(line.debitAccountId);
          if (independentBooks.has(line.creditKey)) requiredBooks.add(line.creditAccountId);
        }
      }
      for (const line of journal.lines) {
        debit = debit.plus(line.debit);
        credit = credit.plus(line.credit);
        const net = new Aggregate(line.debit).minus(line.credit);
        netByAccount.set(line.accountId, (netByAccount.get(line.accountId) ?? new Aggregate(0)).plus(net));
      }
      const original = event.reverses;
      const receiptKind = isV2LoanReceiptKind(event.kind)
        ? event.kind
        : event.kind === 'reversal' && original && isV2LoanReceiptKind(original.kind) &&
            original.tenantId === scope.tenantId && original.appType === scope.appType && original.branchId === scope.branchId
          ? original.kind
          : null;
      const expectedDebitKey = receiptKind ? receiptDebitKeyForKind(receiptKind) : null;
      // V2 receipts use one gross settlement line (bank, branch cash, or agent cash)
      // followed by one credit line per non-zero component. A return swaps debit and credit.
      const allocationsMatch = parsed.success && (expectedDebitKey
        ? journal.lines.length === 1 + parsed.data.length &&
          (expectedDebitKey === 'bank_account'
            ? !!event.bankEvidence && event.bankEvidence.matchedJournalLineId === journal.lines[0].id
            : !event.bankEvidence) &&
          parsed.data.every((allocation, index) => {
            const settlementLine = journal.lines[0];
            const component = journal.lines[index + 1];
            return allocation.debitKey === expectedDebitKey && settlementLine.accountId === allocation.debitAccountId &&
              component.accountId === allocation.creditAccountId &&
              (event.reversesEventId
                ? settlementLine.debit.isZero() && component.credit.isZero() && component.debit.eq(allocation.amount)
                : settlementLine.credit.isZero() && component.debit.isZero() && component.credit.eq(allocation.amount));
          }) && parsed.data.reduce((sum, item) => sum.plus(item.amount), new Aggregate(0))
            .eq(event.reversesEventId ? journal.lines[0].credit : journal.lines[0].debit)
        : journal.lines.length === 2 * parsed.data.length &&
        parsed.data.every((allocation, index) => {
          const first = journal.lines[2 * index];
          const second = journal.lines[2 * index + 1];
          const [dr, cr] = event.reversesEventId ? [second, first] : [first, second];
          return first.accountId === allocation.debitAccountId && second.accountId === allocation.creditAccountId &&
            dr.debit.eq(allocation.amount) && dr.credit.isZero() && cr.credit.eq(allocation.amount) && cr.debit.isZero();
        }));
      const cash = event.cashEntry;
      const bank = event.bankEvidence;
      const postedCash = cash && journal.lines.reduce((total, line) => {
        const match = parsed.success && parsed.data.some((item) => {
          const key = cash.category === 'bank' ? ['bank_account'] : ['agent_cash', 'branch_cash'];
          return (key.includes(item.debitKey) && item.debitAccountId === line.accountId) ||
            (key.includes(item.creditKey) && item.creditAccountId === line.accountId);
        });
        return match ? total.plus(line.debit).minus(line.credit) : total;
      }, new Aggregate(0));
      if (!parsed.success || !event.outbox || journal.status !== 'posted' || journal.sourceType !== NIDHI_JOURNAL_SOURCE ||
          journal.sourceId !== event.id || journal.tenantId !== scope.tenantId || journal.appType !== scope.appType ||
          journal.branchId !== scope.branchId || journal.entryDate.getTime() !== date.getTime() ||
          !debit.eq(credit) || !debit.eq(journal.totalDebit) || !credit.eq(journal.totalCredit) ||
          !allocationsMatch ||
          (bank && (bank.status !== 'matched' || !journal.lines.some((line) => line.id === bank.matchedJournalLineId))) ||
          (cash && (!postedCash || cash.tenantId !== scope.tenantId || cash.appType !== scope.appType ||
            cash.branchId !== scope.branchId || cash.referenceId !== event.id || cash.entryDate.getTime() !== date.getTime() ||
            !postedCash.eq(new Aggregate(cash.amount).times(cash.type === 'nidhi_receipt' ? 1 : -1))))) {
        mismatchedEventIds.push(event.id);
      }
    }
    const books = new Map(snapshots.map((snapshot) => [snapshot.accountId, snapshot]));
    const checks = [...new Set([...requiredBooks, ...books.keys()])].sort().map((accountId) => {
      const book = books.get(accountId);
      const journalNet = netByAccount.get(accountId) ?? new Aggregate(0);
      return { accountId, journalNet: journalNet.toFixed(2), bookNet: book?.netDebit ?? null,
        reference: book?.reference ?? null, matches: !!book && journalNet.eq(book.netDebit) };
    });
    const held = orphanJournalIds.length > 0 || mismatchedEventIds.length > 0 || checks.some((check) => !check.matches);
    const report = {
      version: reconciliationVersion,
      sourceEvents: events.map(({ id, sourceRef, journalEntryId }) => ({ id, sourceRef, journalEntryId })),
      orphanJournalIds, mismatchedEventIds, checks,
    };
    await tx.nidhiLedgerDay.upsert({
      where: { tenantId_appType_branchId_businessDate: day },
      create: { ...day, held, report }, update: { held, report },
    });
    await tx.accountingAuditLog.create({ data: {
      ...scope, userId: actor.userId, entityType: 'nidhi_ledger_day', entityId: businessDate,
      action: held ? 'reconciliation_hold' : 'reconciliation_clear', after: JSON.stringify(report),
    } });
    return { held, ...report };
  });
}

/** Examines only the selected branch pair; unmatched legs remain visible as cash in transit. */
export function reconcileNidhiBranchPair(actor: Actor, counterpartyBranchId: string, throughDate: string) {
  const through = sandboxLedgerBusinessDay(throughDate);
  if (counterpartyBranchId === actor.branchId) throw new Error('NIDHI_LEDGER_TRANSFER_SCOPE');
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    await lockSandboxLedger(tx, { ...actor, branchId: counterpartyBranchId });
    const pairs = [
      { ...ledgerScope(actor), subjectRef: counterpartyBranchId },
      { ...ledgerScope(actor), branchId: counterpartyBranchId, subjectRef: actor.branchId },
    ];
    const events = (await Promise.all(pairs.map((pair) => tx.nidhiFinancialEvent.findMany({
      where: { ...pair, kind: { in: ['branch_transfer_out', 'branch_transfer_in'] }, businessDate: { lte: through },
        OR: [{ reversal: { is: null } }, { reversal: { is: { businessDate: { gt: through } } } }] },
      select: { id: true, sourceRef: true, sequence: true, kind: true, branchId: true,
        journal: { select: { totalDebit: true } } },
      orderBy: [{ sourceRef: 'asc' }, { sequence: 'asc' }],
    })))).flat();
    const transfers = new Map<string, { sourceRef: string; sequence: number; eventIds: string[]; net: InstanceType<typeof Aggregate> }>();
    for (const event of events) {
      const key = `${event.sourceRef}:${event.sequence}`;
      const item = transfers.get(key) ?? { sourceRef: event.sourceRef, sequence: event.sequence, eventIds: [], net: new Aggregate(0) };
      item.eventIds.push(event.id);
      item.net = item.net.plus(new Aggregate(event.journal.totalDebit).times(event.kind === 'branch_transfer_out' ? 1 : -1));
      transfers.set(key, item);
    }
    return [...transfers.values()].map(({ net, ...details }) => ({ ...details, clearingNet: net.toFixed(2), matched: net.isZero() }));
  });
}

/** A previously clear report expires when the scoped financial event set changes. */
export async function hasCurrentNidhiLedgerReconciliation(actor: Actor, businessDate: Date) {
  const scope = ledgerScope(actor);
  const day = { ...scope, businessDate };
  const [ledgerDay, eventCount, journalCount] = await prisma.$transaction([
    prisma.nidhiLedgerDay.findUnique({ where: { tenantId_appType_branchId_businessDate: day } }),
    prisma.nidhiFinancialEvent.count({ where: day }),
    prisma.journalEntry.count({ where: { ...scope, entryDate: businessDate, sourceType: NIDHI_JOURNAL_SOURCE } }),
  ]);
  if (!ledgerDay || ledgerDay.held || journalCount !== eventCount) return false;
  const report = reportSchema.safeParse(ledgerDay.report);
  return report.success && report.data.version === reconciliationVersion &&
    report.data.sourceEvents.length === eventCount;
}

type PeriodAction = 'close' | 'reopen';
const periodAction = z.enum(['close', 'reopen']);

async function findPeriod(tx: Tx, actor: Actor, periodKey: string) {
  const period = await tx.accountingPeriod.findFirst({
    where: { tenantId: actor.tenantId, appType: actor.appType, periodKey },
  });
  if (!period || period.closingJEId) throw new Error('NIDHI_LEDGER_PERIOD_UNAVAILABLE');
  return period;
}

export function requestNidhiPeriodChange(actor: Actor, periodKey: string, action: PeriodAction, reason: string) {
  const requested = periodAction.parse(action);
  const note = z.string().trim().min(1).max(500).parse(reason);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const period = await findPeriod(tx, actor, periodKey);
    if (period.status !== (requested === 'close' ? 'open' : 'closed')) throw new Error('NIDHI_LEDGER_PERIOD_STATE');
    const key = { ...ledgerScope(actor), entityType: `nidhi_period_${requested}`, entityId: period.id };
    const prior = await tx.accountingApproval.findFirst({ where: { ...key, status: 'pending', createdAt: { gte: period.updatedAt } } });
    if (prior) {
      if (prior.requestedById !== actor.userId || prior.reviewNote !== note) throw new Error('NIDHI_LEDGER_PERIOD_REQUEST_CONFLICT');
      return prior;
    }
    return tx.accountingApproval.create({ data: {
      ...key, amount: 0, requestedById: actor.userId, approverRole: 'nidhi_policy_checker', reviewNote: note,
    } });
  });
}

export function approveNidhiPeriodChange(actor: Actor, periodKey: string, action: PeriodAction, approvalId: string) {
  const requested = periodAction.parse(action);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const period = await findPeriod(tx, actor, periodKey);
    const scope = ledgerScope(actor);
    const request = await tx.accountingApproval.findFirst({
      where: { id: approvalId, ...scope, entityType: `nidhi_period_${requested}`, entityId: period.id,
        approverRole: 'nidhi_policy_checker' },
    });
    if (!request || request.requestedById === actor.userId) throw new Error('NIDHI_LEDGER_PERIOD_APPROVAL_REQUIRED');
    if (request.status === 'approved' && request.approvedById === actor.userId) return request;
    if (request.status !== 'pending' || request.createdAt < period.updatedAt ||
        period.status !== (requested === 'close' ? 'open' : 'closed')) throw new Error('NIDHI_LEDGER_PERIOD_STATE');
    await assertCurrentNidhiLedgerMaker(tx, actor, request.requestedById);
    // The signed period action is entity-wide. Check the whole period without returning branch data.
    if (requested === 'close') {
      const range = { tenantId: actor.tenantId, appType: actor.appType,
        businessDate: { gte: period.periodFrom, lte: period.periodTo } };
      const [days, posted] = await Promise.all([
        tx.nidhiLedgerDay.findMany({ where: range }),
        tx.nidhiFinancialEvent.groupBy({ by: ['branchId', 'businessDate'], where: range, _count: { id: true } }),
      ]);
      if (days.some(({ held }) => held)) throw new Error('NIDHI_LEDGER_RECONCILIATION_HOLD');
      const counts = new Map(days.flatMap((day) => {
        const report = requireNidhiReconciliationReport(day.report);
        return report.version === reconciliationVersion
          ? [[`${day.branchId}:${day.businessDate.toISOString()}`, report.sourceEvents.length] as const]
          : [];
      }));
      if (posted.some((group) => counts.get(`${group.branchId}:${group.businessDate.toISOString()}`) !== group._count.id)) {
        throw new Error('NIDHI_LEDGER_RECONCILIATION_REQUIRED');
      }
    }
    const now = new Date();
    await tx.accountingPeriod.update({ where: { id: period.id, tenantId: actor.tenantId, appType: actor.appType },
      data: requested === 'close' ? { status: 'closed', closedAt: now, closedById: actor.userId } :
        { status: 'open', closedAt: null, closedById: null } });
    await tx.periodLock.create({ data: { periodId: period.id, action: requested, byUserId: actor.userId,
      reason: request.reviewNote } });
    return tx.accountingApproval.update({ where: { id: request.id, ...scope },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: now } });
  });
}

const claimDurationMs = 60_000;

/** The sink must deduplicate by event ID, including after lease expiry or a lost acknowledgement. */
export async function deliverNidhiLedgerOutbox(actor: Actor, send: (eventId: string) => Promise<void>) {
  const scope = ledgerScope(actor);
  const claimToken = randomUUID();
  const next = await runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const now = new Date();
    const next = await tx.nidhiLedgerOutbox.findFirst({
      where: { event: scope, deliveredAt: null, OR: [{ claimUntil: null }, { claimUntil: { lte: now } }] },
      orderBy: [{ createdAt: 'asc' }, { eventId: 'asc' }],
    });
    if (!next) return null;
    return tx.nidhiLedgerOutbox.update({
      where: { eventId: next.eventId, event: scope }, data: { claimToken, claimUntil: new Date(now.getTime() + claimDurationMs) },
    });
  });
  if (!next) return null;
  const { eventId } = next;
  async function finish(deliveredAt: Date | null) {
    await runNidhiLedgerTransaction(async (tx) => {
      await lockSandboxLedger(tx, actor);
      await tx.nidhiLedgerOutbox.updateMany({
        where: { eventId, event: scope, deliveredAt: null, claimToken },
        data: { deliveredAt, claimToken: null, claimUntil: null },
      });
    });
  }
  try {
    await send(eventId);
  } catch (error) {
    await finish(null);
    throw error;
  }
  await finish(new Date());
  return eventId;
}
