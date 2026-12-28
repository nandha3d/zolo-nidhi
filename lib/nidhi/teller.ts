import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { startOfBusinessDate, startOfBusinessDayUtc } from '@/lib/businessTime';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import {
  nidhiPostingIntentRef,
  postNidhiSandboxEventInTx,
  requireNidhiSandboxDecision,
  reverseNidhiSandboxEventInTx,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import { nidhiApprovalIntentRef } from '@/lib/nidhi/approvalIntent';
import { postNidhiLoanRepaymentInTx } from '@/lib/nidhi/collections';
import { assertLegacyLoanServicing } from '@/lib/nidhi/loanV2Contract';
import { requireNidhiMember } from '@/lib/nidhi/membership/members';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '@/lib/nidhi/policyStore';
import { assertNoUnresolvedCashTransfersInTx } from '@/lib/nidhi/tellerCustodyOps';
import { planNidhiPosting, type NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';

export type NidhiBusinessDayStatus = 'OPEN' | 'CLOSING' | 'EXCEPTION_REVIEW' | 'CLOSED';
export type NidhiChequeStatus = 'RECEIVED' | 'PRESENTED' | 'CLEARED' | 'RETURNED';

export const ALLOWED_INR_DENOMINATIONS = [2000, 500, 200, 100, 50, 20, 10, 5, 2, 1] as const;

function parsePaise(value: string, field: string): bigint {
  const trimmed = value.trim();
  if (!/^-?(?:0|[1-9][0-9]{0,13})(?:\.[0-9]{1,2})?$/.test(trimmed)) {
    throw new Error(`NIDHI_INVALID_AMOUNT:${field}`);
  }
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [whole, frac = ''] = unsigned.split('.');
  const paise = BigInt(whole) * BigInt(100) + BigInt(frac.padEnd(2, '0'));
  return negative ? -paise : paise;
}

function formatPaise(paise: bigint): string {
  const zero = BigInt(0);
  const hundred = BigInt(100);
  const sign = paise < zero ? '-' : '';
  const abs = paise < zero ? -paise : paise;
  const whole = abs / hundred;
  const frac = (abs % hundred).toString().padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

export function assertBusinessDayAcceptsPosting(input: {
  status: NidhiBusinessDayStatus;
  businessDate: string; // YYYY-MM-DD
  postingDate: string; // YYYY-MM-DD
}) {
  if (input.status !== 'OPEN') {
    throw new Error(`NIDHI_BUSINESS_DAY_NOT_OPEN:${input.status}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.businessDate) || !/^\d{4}-\d{2}-\d{2}$/.test(input.postingDate)) {
    throw new Error('NIDHI_INVALID_BUSINESS_DATE');
  }
  if (input.postingDate < input.businessDate) {
    throw new Error('NIDHI_BACKDATED_POSTING_PROHIBITED');
  }
  if (input.postingDate > input.businessDate) {
    throw new Error('NIDHI_FUTURE_POSTING_PROHIBITED');
  }
}

const VALID_DAY_TRANSITIONS: Record<NidhiBusinessDayStatus, NidhiBusinessDayStatus[]> = {
  OPEN: ['CLOSING'],
  CLOSING: ['EXCEPTION_REVIEW', 'CLOSED'],
  EXCEPTION_REVIEW: ['CLOSED'],
  CLOSED: [],
};

export function transitionBusinessDayStatus(
  current: NidhiBusinessDayStatus,
  next: NidhiBusinessDayStatus,
): NidhiBusinessDayStatus {
  if (!VALID_DAY_TRANSITIONS[current].includes(next)) {
    throw new Error(`NIDHI_INVALID_BUSINESS_DAY_TRANSITION:${current}->${next}`);
  }
  return next;
}

export function countCashDenominations(
  counts: Array<{ denomination: number; pieceCount: number }>,
): {
  totalAmount: string;
  totalPaise: bigint;
  breakdown: Array<{ denomination: number; pieceCount: number; lineTotal: string }>;
} {
  if (!Array.isArray(counts) || counts.length === 0) {
    throw new Error('NIDHI_CASH_COUNT_REQUIRED');
  }
  let totalPaise = BigInt(0);
  const seen = new Set<number>();
  const breakdown = counts.map((entry) => {
    if (!ALLOWED_INR_DENOMINATIONS.includes(entry.denomination as (typeof ALLOWED_INR_DENOMINATIONS)[number])) {
      throw new Error(`NIDHI_INVALID_DENOMINATION:${entry.denomination}`);
    }
    if (!Number.isInteger(entry.pieceCount) || entry.pieceCount < 0) {
      throw new Error(`NIDHI_INVALID_PIECE_COUNT:${entry.denomination}`);
    }
    if (seen.has(entry.denomination)) {
      throw new Error(`NIDHI_DUPLICATE_DENOMINATION:${entry.denomination}`);
    }
    seen.add(entry.denomination);
    const linePaise = BigInt(entry.denomination) * BigInt(entry.pieceCount) * BigInt(100);
    totalPaise += linePaise;
    return {
      denomination: entry.denomination,
      pieceCount: entry.pieceCount,
      lineTotal: formatPaise(linePaise),
    };
  });

  return {
    totalAmount: formatPaise(totalPaise),
    totalPaise,
    breakdown,
  };
}

export function computeDayCloseSummary(input: {
  openingCash: string;
  cashReceipts: string;
  agentHandoverIn: string;
  cashDisbursals: string;
  vaultReturnOut: string;
  counts: Array<{ denomination: number; pieceCount: number }>;
  unverifiedUpiCount?: number;
  pendingHandoverCount?: number;
  offlineExceptionCount?: number;
}) {
  const opening = parsePaise(input.openingCash, 'openingCash');
  const receipts = parsePaise(input.cashReceipts, 'cashReceipts');
  const handovers = parsePaise(input.agentHandoverIn, 'agentHandoverIn');
  const disbursals = parsePaise(input.cashDisbursals, 'cashDisbursals');
  const vaultReturn = parsePaise(input.vaultReturnOut, 'vaultReturnOut');

  const expectedPaise = opening + receipts + handovers - disbursals - vaultReturn;
  const counted = countCashDenominations(input.counts);
  const variancePaise = counted.totalPaise - expectedPaise;

  const zero = BigInt(0);
  const blockers: string[] = [];
  if (variancePaise !== zero) blockers.push('CASH_VARIANCE');
  if ((input.unverifiedUpiCount ?? 0) > 0) blockers.push('UNVERIFIED_UPI_PENDING');
  if ((input.pendingHandoverCount ?? 0) > 0) blockers.push('AGENT_HANDOVER_PENDING');
  if ((input.offlineExceptionCount ?? 0) > 0) blockers.push('OFFLINE_EXCEPTION_PENDING');

  return {
    expectedClosing: formatPaise(expectedPaise),
    countedClosing: counted.totalAmount,
    variance: formatPaise(variancePaise),
    varianceType: variancePaise === zero ? 'BALANCED' : variancePaise > zero ? 'OVERAGE' : 'SHORTAGE',
    nextBusinessDayStatus: (blockers.length > 0 ? 'EXCEPTION_REVIEW' : 'CLOSED') as NidhiBusinessDayStatus,
    blockers,
    breakdown: counted.breakdown,
    executionAllowed: false as const,
  };
}

const VALID_CHEQUE_TRANSITIONS: Record<NidhiChequeStatus, NidhiChequeStatus[]> = {
  RECEIVED: ['PRESENTED'],
  PRESENTED: ['CLEARED', 'RETURNED'],
  CLEARED: [],
  RETURNED: [],
};

export function transitionChequeStatus(
  current: NidhiChequeStatus,
  next: NidhiChequeStatus,
  returnReason?: string,
): NidhiChequeStatus {
  if (!VALID_CHEQUE_TRANSITIONS[current].includes(next)) {
    throw new Error(`NIDHI_INVALID_CHEQUE_TRANSITION:${current}->${next}`);
  }
  if (next === 'RETURNED' && !returnReason?.trim()) {
    throw new Error('NIDHI_CHEQUE_RETURN_REASON_REQUIRED');
  }
  return next;
}

export function buildNidhiCashHandoverLedgerDraft(
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    sourceRef: string;
    sequence: number;
    businessDate: string;
    agentId: string;
    amount: string;
  },
) {
  const plan = planNidhiPosting('cash_handover', { amount: input.amount });
  const intentReference = nidhiPostingIntentRef(actor, matrix, {
    sourceRef: input.sourceRef,
    sequence: input.sequence,
    businessDate: input.businessDate,
    kind: 'cash_handover',
    subjectRef: input.agentId,
    components: { amount: input.amount },
  });
  return { plan, intentReference };
}

export async function postNidhiCashHandoverInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    sourceRef: string;
    sequence: number;
    businessDate: string;
    decisionId: string;
    agentId: string;
    amount: string;
  },
) {
  return postNidhiSandboxEventInTx(tx, actor, matrix, {
    sourceRef: input.sourceRef,
    sequence: input.sequence,
    businessDate: input.businessDate,
    decisionId: input.decisionId,
    kind: 'cash_handover',
    subjectRef: input.agentId,
    components: { amount: input.amount },
  });
}

export async function previewNidhiDayCloseFromServer(
  scope: { tenantId: string; appType: string; branchId: string },
  input: {
    businessDate: string;
    counts: Array<{ denomination: number; pieceCount: number }>;
  },
) {
  if (scope.appType !== NIDHI_APP_TYPE) {
    throw new Error('NIDHI_INVALID_APP_SCOPE');
  }
  const day = startOfBusinessDayUtc(startOfBusinessDate(input.businessDate));
  const nextDay = new Date(day.getTime() + 86_400_000);

  const [previousClose, cashCollections, pendingHandovers, ledgerDay] = await Promise.all([
    prisma.dayClosingLog.findFirst({
      where: {
        tenantId: scope.tenantId,
        appType: scope.appType,
        branchId: scope.branchId,
        businessDate: { lt: day },
      },
      orderBy: { businessDate: 'desc' },
      select: { countedClosing: true },
    }),
    prisma.collectionEntry.aggregate({
      where: {
        tenantId: scope.tenantId,
        paymentMode: 'cash',
        submittedAt: { gte: day, lt: nextDay },
        loan: { appType: scope.appType, branchId: scope.branchId },
      },
      _sum: { receivedAmount: true },
    }),
    prisma.cashHandover.count({
      where: {
        tenantId: scope.tenantId,
        appType: scope.appType,
        branchId: scope.branchId,
        status: 'pending',
      },
    }),
    prisma.nidhiLedgerDay.findUnique({
      where: {
        tenantId_appType_branchId_businessDate: {
          tenantId: scope.tenantId,
          appType: scope.appType,
          branchId: scope.branchId,
          businessDate: day,
        },
      },
      select: { held: true },
    }),
  ]);

  const summary = computeDayCloseSummary({
    openingCash: previousClose?.countedClosing.toFixed(2) ?? '0.00',
    cashReceipts: cashCollections._sum?.receivedAmount?.toFixed(2) ?? '0.00',
    agentHandoverIn: '0.00',
    cashDisbursals: '0.00',
    vaultReturnOut: '0.00',
    counts: input.counts,
    pendingHandoverCount: pendingHandovers,
  });

  return {
    ...summary,
    businessDate: input.businessDate,
    ledgerDayHeld: Boolean(ledgerDay?.held),
    // Existing branch records do not constitute a complete teller drawer book.
    nextBusinessDayStatus: 'EXCEPTION_REVIEW' as const,
    blockers: [...summary.blockers, 'TELLER_SUBLEDGER_EVIDENCE_REQUIRED', ...(ledgerDay?.held ? ['LEDGER_DAY_HELD'] : [])],
  };
}

export async function openNidhiTellerSessionInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  input: { businessDate: string; tellerUserId?: string; openingBalance?: string },
) {
  const { tenantId, appType, branchId, userId } = actor;
  if (appType !== NIDHI_APP_TYPE || !branchId) throw new Error('NIDHI_INVALID_TELLER_SCOPE');
  const day = sandboxLedgerBusinessDay(input.businessDate);
  const tellerUserId = input.tellerUserId ?? userId;

  const tellerUser = await tx.user.findFirst({
    where: {
      id: tellerUserId,
      tenantId,
      appType,
      status: 'active',
      deletedAt: null,
      OR: [{ branchId }, { role: 'superadmin' }],
    },
    select: { id: true },
  });
  if (!tellerUser) throw new Error('NIDHI_TELLER_NOT_AUTHORIZED');

  const existing = await tx.nidhiTellerSession.findUnique({
    where: { tenantId_appType_branchId_businessDate: { tenantId, appType, branchId, businessDate: day } },
  });
  if (existing) {
    if (existing.status !== 'OPEN') throw new Error('NIDHI_BUSINESS_DAY_ALREADY_CLOSED');
    return existing;
  }

  let cashAccount = await tx.branchCashAccount.findFirst({
    where: { tenantId, appType, branchId },
  });
  if (!cashAccount) {
    cashAccount = await tx.branchCashAccount.create({
      data: { tenantId, appType, branchId, balance: input.openingBalance ?? '0.00' },
    });
  }
  const opening = input.openingBalance ?? cashAccount.balance.toFixed(2);
  return tx.nidhiTellerSession.create({
    data: {
      tenantId,
      appType,
      branchId,
      businessDate: day,
      tellerUserId,
      branchCashAccountId: cashAccount.id,
      openingBalance: opening,
      derivedExpectedClosing: opening,
      status: 'OPEN',
      openedById: userId,
    },
  });
}

export async function requireOpenTellerSessionInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  businessDate: string,
) {
  const { tenantId, appType, branchId, userId } = actor;
  if (appType !== NIDHI_APP_TYPE || !branchId) throw new Error('NIDHI_INVALID_TELLER_SCOPE');
  const day = sandboxLedgerBusinessDay(businessDate);
  const periodKey = businessDate.slice(0, 7);

  const periods = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM accounting_periods
    WHERE tenant_id = ${tenantId} AND app_type = ${appType} AND period_key = ${periodKey}
      AND period_from <= ${day} AND period_to >= ${day} FOR UPDATE`;
  if (periods[0]?.status !== 'open') throw new Error('NIDHI_LEDGER_PERIOD_CLOSED');

  const ledgerDay = await tx.nidhiLedgerDay.findUnique({
    where: { tenantId_appType_branchId_businessDate: { tenantId, appType, branchId, businessDate: day } },
    select: { held: true },
  });
  if (ledgerDay?.held) throw new Error('NIDHI_LEDGER_RECONCILIATION_HOLD');

  const closedLog = await tx.dayClosingLog.findFirst({
    where: { tenantId, appType, branchId, businessDate: day },
    select: { id: true },
  });
  if (closedLog) throw new Error('NIDHI_BUSINESS_DAY_ALREADY_CLOSED');

  const session = await tx.nidhiTellerSession.findUnique({
    where: { tenantId_appType_branchId_businessDate: { tenantId, appType, branchId, businessDate: day } },
  });
  if (!session || session.status !== 'OPEN') throw new Error('NIDHI_TELLER_SESSION_NOT_OPEN');
  if (session.tellerUserId !== userId && actor.role !== 'superadmin') {
    throw new Error('NIDHI_TELLER_NOT_AUTHORIZED');
  }
  await tx.$queryRaw`SELECT id FROM nidhi_teller_sessions WHERE id = ${session.id} FOR UPDATE`;

  const cashAccount = await tx.branchCashAccount.findFirst({
    where: { id: session.branchCashAccountId, tenantId, appType, branchId },
    select: { id: true, balance: true },
  });
  if (!cashAccount) throw new Error('NIDHI_TELLER_SESSION_NOT_OPEN');
  await tx.$queryRaw`SELECT id FROM branch_cash_accounts WHERE id = ${cashAccount.id} FOR UPDATE`;

  return { businessDay: day, session, cashAccount };
}

export async function recordNidhiTellerMovementInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  input: {
    businessDate: string;
    eventId: string;
    direction: 'IN' | 'OUT';
    amount: string;
  },
) {
  const { businessDay, session, cashAccount } = await requireOpenTellerSessionInTx(tx, actor, input.businessDate);
  const amountPaise = parsePaise(input.amount, 'amount');
  if (amountPaise <= BigInt(0)) throw new Error('NIDHI_TELLER_MOVEMENT_MUST_BE_POSITIVE');

  const existingMovement = await tx.nidhiTellerMovement.findUnique({
    where: { tenantId_appType_eventId: { tenantId: actor.tenantId, appType: actor.appType, eventId: input.eventId } },
  });
  if (existingMovement) {
    if (
      existingMovement.branchId !== actor.branchId ||
      existingMovement.direction !== input.direction ||
      !existingMovement.amount.eq(formatPaise(amountPaise))
    ) {
      throw new Error('NIDHI_DUPLICATE_TELLER_MOVEMENT_CONFLICT');
    }
    return { cashAccount, eventId: input.eventId, balance: cashAccount.balance.toFixed(2), replayed: true };
  }

  const event = await tx.nidhiFinancialEvent.findFirst({
    where: {
      id: input.eventId,
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      businessDate: businessDay,
    },
    select: { id: true, reversal: { select: { id: true } } },
  });
  if (!event || event.reversal) throw new Error('NIDHI_TELLER_EVENT_REQUIRED');

  const currentPaise = parsePaise(cashAccount.balance.toFixed(2), 'balance');
  const nextPaise = input.direction === 'IN' ? currentPaise + amountPaise : currentPaise - amountPaise;
  if (nextPaise < BigInt(0)) throw new Error('NIDHI_INSUFFICIENT_DRAWER_CASH');

  const balanceBefore = formatPaise(currentPaise);
  const balanceAfter = formatPaise(nextPaise);
  await tx.nidhiTellerMovement.create({
    data: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      tellerSessionId: session.id,
      businessDate: businessDay,
      eventId: event.id,
      direction: input.direction,
      amount: formatPaise(amountPaise),
      balanceBefore,
      balanceAfter,
      actorId: actor.userId,
    },
  });

  const updated = await tx.branchCashAccount.update({
    where: { id: cashAccount.id },
    data: { balance: balanceAfter },
  });
  await tx.nidhiTellerSession.update({
    where: { id: session.id },
    data: {
      derivedReceiptsIn: input.direction === 'IN' ? { increment: formatPaise(amountPaise) } : undefined,
      derivedDisbursalsOut: input.direction === 'OUT' ? { increment: formatPaise(amountPaise) } : undefined,
      derivedExpectedClosing: balanceAfter,
      receiptCount: input.direction === 'IN' ? { increment: 1 } : undefined,
    },
  });
  return { cashAccount: updated, eventId: event.id, balance: balanceAfter, replayed: false };
}

export function buildNidhiDayCloseApprovalIntent(
  actor: NidhiPolicyActor,
  input: {
    sessionId: string;
    businessDate: string;
    openingCash: string;
    collectedCash: string;
    disbursedCash: string;
    expectedClosing: string;
    countedClosing: string;
    receiptCount: number;
    counts: Array<{ denomination: number; pieceCount: number }>;
  },
) {
  return nidhiApprovalIntentRef(actor, 'transferBranchCash', input.sessionId, [
    input.businessDate,
    input.openingCash,
    input.collectedCash,
    input.disbursedCash,
    input.expectedClosing,
    input.countedClosing,
    input.receiptCount,
    denominationSnapshot(input.counts),
  ]);
}

function denominationSnapshot(counts: Array<{ denomination: number; pieceCount: number }>) {
  countCashDenominations(counts);
  return JSON.stringify(counts.filter((row) => row.pieceCount > 0)
    .toSorted((left, right) => right.denomination - left.denomination)
    .map(({ denomination, pieceCount }) => [denomination, pieceCount]));
}

export async function executeNidhiBusinessDayCloseInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  input: {
    businessDate: string;
    closeDecisionId: string;
    counts: Array<{ denomination: number; pieceCount: number }>;
    remarks?: string;
  },
) {
  const { tenantId, appType, branchId, userId } = actor;
  await assertSandboxPolicyAuthority(tx, actor, 'check');
  const day = sandboxLedgerBusinessDay(input.businessDate);

  const existingClose = await tx.dayClosingLog.findFirst({
    where: { tenantId, appType, branchId, businessDate: day },
  });
  if (existingClose) {
    const priorSession = await tx.nidhiTellerSession.findFirst({
      where: { tenantId, appType, branchId, businessDate: day, dayClosingLogId: existingClose.id },
      select: { closeDecisionId: true, denominationCountsJson: true },
    });
    if (priorSession?.closeDecisionId !== input.closeDecisionId || !Array.isArray(priorSession.denominationCountsJson) ||
        denominationSnapshot(priorSession.denominationCountsJson as typeof input.counts) !==
          denominationSnapshot(input.counts)) throw new Error('NIDHI_BUSINESS_DAY_ALREADY_CLOSED');
    return { status: 'CLOSED' as const, dayClosingLog: existingClose, replayed: true };
  }

  await assertNoUnresolvedCashTransfersInTx(tx, tenantId, input.businessDate);
  const { session, cashAccount } = await requireOpenTellerSessionInTx(tx, actor, input.businessDate);
  if (session.openedById === userId || session.tellerUserId === userId) {
    throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  }

  const movements = await tx.nidhiTellerMovement.findMany({
    where: { tenantId, appType, branchId, tellerSessionId: session.id },
    select: { direction: true, amount: true },
  });
  let inPaise = BigInt(0);
  let outPaise = BigInt(0);
  let receiptCount = 0;
  for (const m of movements) {
    const amt = parsePaise(m.amount.toFixed(2), 'movement.amount');
    if (m.direction === 'IN') {
      inPaise += amt;
      receiptCount += 1;
    } else {
      outPaise += amt;
    }
  }
  const openingPaise = parsePaise(session.openingBalance.toFixed(2), 'openingBalance');
  const expectedPaise = openingPaise + inPaise - outPaise;
  if (expectedPaise !== parsePaise(cashAccount.balance.toFixed(2), 'cashAccount.balance')) {
    throw new Error('NIDHI_TELLER_SUBLEDGER_MISMATCH');
  }

  const counted = countCashDenominations(input.counts);
  const variancePaise = counted.totalPaise - expectedPaise;
  const pendingHandovers = await tx.cashHandover.count({
    where: { tenantId, appType, branchId, status: 'pending' },
  });
  const pendingUnknownPayments = await tx.nidhiExecutionIntent.count({
    where: {
      tenantId,
      appType,
      branchId,
      businessDate: day,
      status: { in: ['PENDING_RECONCILIATION', 'CONFLICT_HELD'] },
    },
  });
  const intentRef = buildNidhiDayCloseApprovalIntent(actor, {
    sessionId: session.id, businessDate: input.businessDate, openingCash: formatPaise(openingPaise),
    collectedCash: formatPaise(inPaise), disbursedCash: formatPaise(outPaise),
    expectedClosing: formatPaise(expectedPaise), countedClosing: counted.totalAmount,
    receiptCount, counts: input.counts,
  });
  await requireNidhiSandboxDecision(tx, actor, input.closeDecisionId, session.id, 'transferBranchCash', intentRef);

  if (variancePaise !== BigInt(0) || pendingHandovers > 0 || pendingUnknownPayments > 0) {
    const blockers = [
      ...(variancePaise !== BigInt(0) ? ['CASH_VARIANCE'] : []),
      ...(pendingHandovers > 0 ? ['AGENT_HANDOVER_PENDING'] : []),
      ...(pendingUnknownPayments > 0 ? ['UNKNOWN_PAYMENT_PENDING_RECONCILIATION'] : []),
    ];
    await tx.nidhiTellerSession.update({
      where: { id: session.id },
      data: {
        derivedReceiptsIn: formatPaise(inPaise),
        derivedDisbursalsOut: formatPaise(outPaise),
        derivedExpectedClosing: formatPaise(expectedPaise),
        countedClosing: counted.totalAmount,
        variance: formatPaise(variancePaise),
        receiptCount,
        denominationCountsJson: input.counts,
        status: 'EXCEPTION_REVIEW',
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'nidhi_day_close_exception_review',
        entityType: 'nidhi_teller_session',
        entityId: session.id,
        oldValue: session.status,
        newValue: JSON.stringify({
          businessDate: input.businessDate,
          expectedClosing: formatPaise(expectedPaise),
          countedClosing: counted.totalAmount,
          variance: formatPaise(variancePaise),
          blockers,
        }),
      },
    });
    return {
      status: 'EXCEPTION_REVIEW' as const,
      replayed: false,
      expectedClosing: formatPaise(expectedPaise),
      countedClosing: counted.totalAmount,
      variance: formatPaise(variancePaise),
      blockers,
    };
  }

  const closedAt = new Date();
  const log = await tx.dayClosingLog.create({
    data: {
      tenantId,
      appType,
      branchId,
      businessDate: day,
      openingCash: formatPaise(openingPaise),
      collectedCash: formatPaise(inPaise),
      disbursedCash: formatPaise(outPaise),
      expectedClosing: formatPaise(expectedPaise),
      countedClosing: counted.totalAmount,
      variance: '0.00',
      receiptCount,
      remarks: input.remarks ?? null,
      closedById: userId,
      closedAt,
    },
  });

  await tx.nidhiTellerSession.update({
    where: { id: session.id },
    data: {
      derivedReceiptsIn: formatPaise(inPaise),
      derivedDisbursalsOut: formatPaise(outPaise),
      derivedExpectedClosing: formatPaise(expectedPaise),
      countedClosing: counted.totalAmount,
      variance: '0.00',
      receiptCount,
      denominationCountsJson: input.counts,
      status: 'CLOSED',
      makerId: session.tellerUserId,
      checkerId: userId,
      closeDecisionId: input.closeDecisionId,
      dayClosingLogId: log.id,
      closedAt,
    },
  });

  return { status: 'CLOSED' as const, dayClosingLog: log, replayed: false };
}

export function buildNidhiDayReopenApprovalIntent(
  actor: NidhiPolicyActor,
  input: { sessionId: string; businessDate: string; reason: string },
) {
  return nidhiApprovalIntentRef(actor, 'transferBranchCash', input.sessionId, [
    'REOPEN',
    input.businessDate,
    input.reason.trim(),
  ]);
}

export async function approveNidhiCashVarianceAndCloseInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  input: {
    businessDate: string;
    closeDecisionId: string;
    counts: Array<{ denomination: number; pieceCount: number }>;
    remarks: string;
  },
) {
  const { tenantId, appType, branchId, userId } = actor;
  if (appType !== NIDHI_APP_TYPE || !branchId) throw new Error('NIDHI_INVALID_TELLER_SCOPE');
  await assertSandboxPolicyAuthority(tx, actor, 'check');
  if (!input.remarks.trim()) throw new Error('NIDHI_CASH_VARIANCE_REMARKS_REQUIRED');
  const day = sandboxLedgerBusinessDay(input.businessDate);

  const session = await tx.nidhiTellerSession.findUnique({
    where: { tenantId_appType_branchId_businessDate: { tenantId, appType, branchId, businessDate: day } },
  });
  if (!session) throw new Error('NIDHI_TELLER_SESSION_NOT_OPEN');
  await tx.$queryRaw`SELECT id FROM nidhi_teller_sessions WHERE id = ${session.id} FOR UPDATE`;
  if (session.openedById === userId || session.tellerUserId === userId) {
    throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  }
  if (session.status === 'CLOSED' && session.dayClosingLogId) {
    const existingLog = await tx.dayClosingLog.findUnique({ where: { id: session.dayClosingLogId } });
    if (existingLog && session.closeDecisionId === input.closeDecisionId &&
        Array.isArray(session.denominationCountsJson) &&
        denominationSnapshot(session.denominationCountsJson as typeof input.counts) ===
          denominationSnapshot(input.counts)) {
      return { status: 'CLOSED' as const, dayClosingLog: existingLog, replayed: true };
    }
    throw new Error('NIDHI_BUSINESS_DAY_ALREADY_CLOSED');
  }
  if (session.status !== 'EXCEPTION_REVIEW') {
    throw new Error(`NIDHI_TELLER_SESSION_NOT_IN_EXCEPTION_REVIEW:${session.status}`);
  }
  if (!Array.isArray(session.denominationCountsJson) ||
      denominationSnapshot(session.denominationCountsJson as typeof input.counts) !==
        denominationSnapshot(input.counts)) throw new Error('NIDHI_CASH_VARIANCE_COUNTS_CHANGED');

  const pendingHandovers = await tx.cashHandover.count({
    where: { tenantId, appType, branchId, status: 'pending' },
  });
  if (pendingHandovers > 0) throw new Error('NIDHI_AGENT_HANDOVER_PENDING');
  await assertNoUnresolvedCashTransfersInTx(tx, tenantId, input.businessDate);

  const movements = await tx.nidhiTellerMovement.findMany({
    where: { tenantId, appType, branchId, tellerSessionId: session.id },
    select: { direction: true, amount: true },
  });
  let inPaise = BigInt(0);
  let outPaise = BigInt(0);
  let receiptCount = 0;
  for (const m of movements) {
    const amt = parsePaise(m.amount.toFixed(2), 'movement.amount');
    if (m.direction === 'IN') {
      inPaise += amt;
      receiptCount += 1;
    } else {
      outPaise += amt;
    }
  }
  const openingPaise = parsePaise(session.openingBalance.toFixed(2), 'openingBalance');
  const expectedPaise = openingPaise + inPaise - outPaise;
  const counted = countCashDenominations(input.counts);
  const variancePaise = counted.totalPaise - expectedPaise;

  const intentRef = buildNidhiDayCloseApprovalIntent(actor, {
    sessionId: session.id,
    businessDate: input.businessDate,
    openingCash: formatPaise(openingPaise),
    collectedCash: formatPaise(inPaise),
    disbursedCash: formatPaise(outPaise),
    expectedClosing: formatPaise(expectedPaise),
    countedClosing: counted.totalAmount,
    receiptCount,
    counts: input.counts,
  });
  await requireNidhiSandboxDecision(tx, actor, input.closeDecisionId, session.id, 'transferBranchCash', intentRef);

  const closedAt = new Date();
  const log = await tx.dayClosingLog.create({
    data: {
      tenantId,
      appType,
      branchId,
      businessDate: day,
      openingCash: formatPaise(openingPaise),
      collectedCash: formatPaise(inPaise),
      disbursedCash: formatPaise(outPaise),
      expectedClosing: formatPaise(expectedPaise),
      countedClosing: counted.totalAmount,
      variance: formatPaise(variancePaise),
      receiptCount,
      remarks: input.remarks.trim(),
      closedById: userId,
      closedAt,
    },
  });

  await tx.nidhiTellerSession.update({
    where: { id: session.id },
    data: {
      derivedReceiptsIn: formatPaise(inPaise),
      derivedDisbursalsOut: formatPaise(outPaise),
      derivedExpectedClosing: formatPaise(expectedPaise),
      countedClosing: counted.totalAmount,
      variance: formatPaise(variancePaise),
      receiptCount,
      denominationCountsJson: input.counts,
      status: 'CLOSED',
      makerId: session.tellerUserId,
      checkerId: userId,
      closeDecisionId: input.closeDecisionId,
      dayClosingLogId: log.id,
      closedAt,
    },
  });

  await tx.auditLog.create({
    data: {
      tenantId,
      userId,
      action: 'nidhi_cash_variance_approved_close',
      entityType: 'nidhi_teller_session',
      entityId: session.id,
      oldValue: session.status,
      newValue: JSON.stringify({
        businessDate: input.businessDate,
        expectedClosing: formatPaise(expectedPaise),
        countedClosing: counted.totalAmount,
        variance: formatPaise(variancePaise),
        remarks: input.remarks.trim(),
        closeDecisionId: input.closeDecisionId,
        dayClosingLogId: log.id,
      }),
    },
  });

  return { status: 'CLOSED' as const, dayClosingLog: log, variance: formatPaise(variancePaise), replayed: false };
}

export async function reopenNidhiBusinessDayInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  input: { businessDate: string; reopenDecisionId: string; reason: string },
) {
  const { tenantId, appType, branchId, userId } = actor;
  if (appType !== NIDHI_APP_TYPE || !branchId) throw new Error('NIDHI_INVALID_TELLER_SCOPE');
  await assertSandboxPolicyAuthority(tx, actor, 'check');
  if (!input.reason.trim()) throw new Error('NIDHI_DAY_REOPEN_REASON_REQUIRED');
  const day = sandboxLedgerBusinessDay(input.businessDate);

  const session = await tx.nidhiTellerSession.findUnique({
    where: { tenantId_appType_branchId_businessDate: { tenantId, appType, branchId, businessDate: day } },
  });
  if (!session) throw new Error('NIDHI_BUSINESS_DAY_NOT_CLOSED');
  await tx.$queryRaw`SELECT id FROM nidhi_teller_sessions WHERE id = ${session.id} FOR UPDATE`;
  if (session.openedById === userId || session.tellerUserId === userId) {
    throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  }

  const existingClose = await tx.dayClosingLog.findFirst({
    where: { tenantId, appType, branchId, businessDate: day },
  });
  if (session.status !== 'CLOSED' || !existingClose) {
    throw new Error('NIDHI_BUSINESS_DAY_NOT_CLOSED');
  }

  const intentRef = buildNidhiDayReopenApprovalIntent(actor, {
    sessionId: session.id,
    businessDate: input.businessDate,
    reason: input.reason,
  });
  await requireNidhiSandboxDecision(tx, actor, input.reopenDecisionId, session.id, 'transferBranchCash', intentRef);

  await tx.dayClosingLog.delete({ where: { id: existingClose.id } });
  const reopened = await tx.nidhiTellerSession.update({
    where: { id: session.id },
    data: {
      status: 'OPEN',
      dayClosingLogId: null,
      closedAt: null,
    },
  });

  await tx.auditLog.create({
    data: {
      tenantId,
      userId,
      action: 'nidhi_business_day_reopened',
      entityType: 'nidhi_teller_session',
      entityId: session.id,
      oldValue: JSON.stringify({
        dayClosingLogId: existingClose.id,
        countedClosing: existingClose.countedClosing.toFixed(2),
      }),
      newValue: JSON.stringify({
        businessDate: input.businessDate,
        reason: input.reason.trim(),
        reopenDecisionId: input.reopenDecisionId,
      }),
    },
  });

  return { status: 'OPEN' as const, session: reopened };
}

export async function receiveNidhiChequeInstrumentInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  input: {
    chequeNumber: string;
    bankName: string;
    chequeDate: string;
    memberProfileId: string;
    loanId: string;
    principalAmt: string;
    interestAmt?: string;
  },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const member = await requireNidhiMember(tx, actor, input.memberProfileId);
  const loan = await tx.loan.findFirst({
    where: {
      id: input.loanId,
      ...scope,
      customerId: member.customerId,
      status: { in: ['active', 'overdue'] },
      deletedAt: null,
    },
    select: { id: true },
  });
  if (!loan) throw new Error('NIDHI_COLLECTION_TARGET_OWNERSHIP_MISMATCH');
  await assertLegacyLoanServicing(tx, scope, loan.id);

  const pPaise = parsePaise(input.principalAmt, 'principalAmt');
  const iPaise = parsePaise(input.interestAmt ?? '0.00', 'interestAmt');
  const totalPaise = pPaise + iPaise;
  if (totalPaise <= BigInt(0)) throw new Error('NIDHI_COLLECTION_AMOUNT_MUST_BE_POSITIVE');

  return tx.nidhiChequeInstrument.create({
    data: {
      ...scope,
      chequeNumber: input.chequeNumber.trim(),
      bankName: input.bankName.trim(),
      chequeDate: sandboxLedgerBusinessDay(input.chequeDate),
      targetType: 'LOAN',
      targetId: loan.id,
      memberProfileId: member.id,
      amount: formatPaise(totalPaise),
      principalAmt: formatPaise(pPaise),
      interestAmt: formatPaise(iPaise),
      status: 'RECEIVED',
      createdById: actor.userId,
    },
  });
}

export async function presentNidhiChequeInstrumentInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  chequeId: string,
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  await tx.$queryRaw`SELECT id FROM nidhi_cheque_instruments WHERE id = ${chequeId} FOR UPDATE`;
  const cheque = await tx.nidhiChequeInstrument.findFirst({ where: { id: chequeId, ...scope } });
  if (!cheque) throw new Error('NIDHI_CHEQUE_NOT_FOUND');
  transitionChequeStatus(cheque.status as NidhiChequeStatus, 'PRESENTED');
  return tx.nidhiChequeInstrument.update({
    where: { id: cheque.id },
    data: { status: 'PRESENTED', presentedAt: new Date() },
  });
}

export async function settleNidhiChequeInstrumentInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    chequeId: string;
    sourceRef: string;
    sequence: number;
    businessDate: string;
    decisionId: string;
    outcome: 'CLEARED' | 'RETURNED';
    settlementLineId?: string;
    returnReason?: string;
  },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  await tx.$queryRaw`SELECT id FROM nidhi_cheque_instruments WHERE id = ${input.chequeId} FOR UPDATE`;
  const cheque = await tx.nidhiChequeInstrument.findFirst({ where: { id: input.chequeId, ...scope } });
  if (!cheque) throw new Error('NIDHI_CHEQUE_NOT_FOUND');

  if (input.outcome === 'RETURNED') {
    if (!input.returnReason?.trim()) throw new Error('NIDHI_CHEQUE_RETURN_REASON_REQUIRED');
    const cleanReason = input.returnReason.trim();
    if (cheque.status === 'RETURNED') {
      if (cheque.returnReason !== cleanReason) {
        throw new Error('NIDHI_CHEQUE_RETURN_CONFLICT');
      }
      if (cheque.returnEventId && cheque.clearedEventId) {
        const replayRev = await reverseNidhiSandboxEventInTx(tx, actor, {
          sourceRef: input.sourceRef,
          sequence: input.sequence,
          businessDate: input.businessDate,
          decisionId: input.decisionId,
          originalId: cheque.clearedEventId,
        });
        return {
          cheque,
          status: 'RETURNED' as const,
          event: replayRev.event,
          replayed: true,
          recoveryExceptionRequired: false,
          reconciliationExceptionRequired: false,
        };
      }
      return {
        cheque,
        status: 'RETURNED' as const,
        event: null,
        replayed: true,
        recoveryExceptionRequired: false,
        reconciliationExceptionRequired: false,
      };
    }
    if (cheque.status === 'PRESENTED') {
      const updated = await tx.nidhiChequeInstrument.update({
        where: { id: cheque.id },
        data: { status: 'RETURNED', returnReason: cleanReason, returnedAt: new Date() },
      });
      return {
        cheque: updated,
        status: 'RETURNED' as const,
        event: null,
        replayed: false,
        recoveryExceptionRequired: false,
        reconciliationExceptionRequired: false,
      };
    }
    if (cheque.status !== 'CLEARED' || !cheque.clearedEventId) {
      throw new Error(`NIDHI_INVALID_CHEQUE_TRANSITION:${cheque.status}->RETURNED`);
    }

    const loan = await tx.loan.findFirst({
      where: { id: cheque.targetId, ...scope, deletedAt: null },
      include: { instalments: { orderBy: { instalmentNo: 'desc' } } },
    });
    if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');

    await tx.$queryRaw`SELECT id FROM loans WHERE id = ${loan.id} FOR UPDATE`;
    const chequePrincipalPaise = parsePaise(cheque.principalAmt.toFixed(2), 'principalAmt');
    const chequeInterestPaise = parsePaise(cheque.interestAmt.toFixed(2), 'interestAmt');
    const chequeTotalPaise = parsePaise(cheque.amount.toFixed(2), 'amount');
    if (chequePrincipalPaise + chequeInterestPaise !== chequeTotalPaise) {
      throw new Error('NIDHI_CHEQUE_RETURN_RECONCILIATION_ERROR');
    }

    // Require exact persisted allocation audit evidence for cheque.clearedEventId (no LIFO fallback).
    const allocAudits = await tx.auditLog.findMany({
      where: {
        tenantId: actor.tenantId,
        action: 'nidhi_loan_repayment_allocated',
        entityType: 'loan',
        entityId: loan.id,
        newValue: { contains: cheque.clearedEventId },
      },
      orderBy: { createdAt: 'desc' },
    });
    let matchedAllocations: Array<{ instalmentId: string; appliedAmount: string }> | null = null;
    for (const row of allocAudits) {
      if (!row.newValue) continue;
      try {
        const parsed = JSON.parse(row.newValue) as {
          eventId?: string;
          instalmentAllocations?: Array<{ instalmentId: string; appliedAmount: string }>;
        };
        if (parsed.eventId === cheque.clearedEventId && Array.isArray(parsed.instalmentAllocations)) {
          matchedAllocations = parsed.instalmentAllocations;
          break;
        }
      } catch {
        // Ignore unparseable legacy audit rows
      }
    }

    if (loan.instalments.length > 0 && (!matchedAllocations || matchedAllocations.length === 0)) {
      const existingException = await tx.approvalRequest.findFirst({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          requestType: 'cheque_return_reconciliation_exception',
          entityType: 'nidhi_cheque_instrument',
          entityId: cheque.id,
          status: 'pending',
        },
        select: { id: true },
      });
      const excReq =
        existingException ??
        (await tx.approvalRequest.create({
          data: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            requestType: 'cheque_return_reconciliation_exception',
            entityType: 'nidhi_cheque_instrument',
            entityId: cheque.id,
            requestedById: actor.userId,
            requestedChanges: JSON.stringify({
              chequeId: cheque.id,
              clearedEventId: cheque.clearedEventId,
              loanId: loan.id,
              amount: cheque.amount.toFixed(2),
              returnReason: cleanReason,
              reason: 'MISSING_ORIGINAL_ALLOCATION_EVIDENCE',
            }),
            status: 'pending',
          },
          select: { id: true },
        }));
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_cheque_return_reconciliation_exception',
          entityType: 'nidhi_cheque_instrument',
          entityId: cheque.id,
          oldValue: cheque.status,
          newValue: JSON.stringify({
            exceptionRequestId: excReq.id,
            clearedEventId: cheque.clearedEventId,
            loanId: loan.id,
            reason: 'MISSING_ORIGINAL_ALLOCATION_EVIDENCE',
          }),
        },
      });
      return {
        cheque,
        status: 'RECONCILIATION_EXCEPTION' as const,
        event: null,
        replayed: false,
        recoveryExceptionRequired: false,
        reconciliationExceptionRequired: true,
        exceptionRequestId: excReq.id,
      };
    }

    const { event } = await reverseNidhiSandboxEventInTx(tx, actor, {
      sourceRef: input.sourceRef,
      sequence: input.sequence,
      businessDate: input.businessDate,
      decisionId: input.decisionId,
      originalId: cheque.clearedEventId,
    });

    let remainingToReverse = chequeTotalPaise;
    let paidCountDecrement = 0;
    if (matchedAllocations && matchedAllocations.length > 0) {
      const instById = new Map(loan.instalments.map((i) => [i.id, i]));
      for (const alloc of matchedAllocations) {
        const inst = instById.get(alloc.instalmentId);
        if (!inst) throw new Error('NIDHI_CHEQUE_RETURN_RECONCILIATION_ERROR');
        const revert = parsePaise(alloc.appliedAmount, 'appliedAmount');
        const recPaise = parsePaise(inst.receivedAmount.toFixed(2), 'receivedAmount');
        if (revert > recPaise) throw new Error('NIDHI_CHEQUE_RETURN_RECONCILIATION_ERROR');
        const duePaise = parsePaise(inst.dueAmount.toFixed(2), 'dueAmount');
        const newRec = recPaise - revert;
        const wasPaid = inst.status === 'paid';
        const newStatus = newRec <= BigInt(0) ? 'upcoming' : newRec >= duePaise ? 'paid' : 'partial';
        if (wasPaid && newStatus !== 'paid') paidCountDecrement += 1;
        await tx.instalment.update({
          where: { id: inst.id },
          data: {
            receivedAmount: formatPaise(newRec),
            status: newStatus,
            receivedAt: newRec <= BigInt(0) ? null : inst.receivedAt,
            paymentMode: newRec <= BigInt(0) ? null : inst.paymentMode,
          },
        });
        remainingToReverse -= revert;
      }
    }
    if (loan.instalments.length > 0 && remainingToReverse !== BigInt(0)) {
      throw new Error('NIDHI_CHEQUE_RETURN_RECONCILIATION_ERROR');
    }

    const nextOut = parsePaise((loan.outstandingPrincipal ?? loan.principal).toFixed(2), 'outstandingPrincipal') +
      chequePrincipalPaise;
    const nextColl = parsePaise(loan.totalCollected.toFixed(2), 'totalCollected') - chequeTotalPaise;
    if (nextColl < BigInt(0) || loan.paidCount < paidCountDecrement) {
      throw new Error('NIDHI_CHEQUE_RETURN_RECONCILIATION_ERROR');
    }

    const securedLoan = await tx.nidhiSecuredLoan.findFirst({
      where: { loanId: loan.id, ...scope },
    });
    const collateralAlreadyReleased = securedLoan?.collateralReleaseStatus === 'RELEASED';
    const nextLoanStatus = collateralAlreadyReleased
      ? 'overdue'
      : loan.status === 'closed'
        ? 'active'
        : loan.status;

    await tx.loan.update({
      where: { id: loan.id },
      data: {
        outstandingPrincipal: formatPaise(nextOut),
        totalCollected: formatPaise(nextColl),
        paidCount: loan.paidCount - paidCountDecrement,
        status: nextLoanStatus,
        closedAt: null,
        closureType: null,
      },
    });

    if (collateralAlreadyReleased && securedLoan) {
      await tx.approvalRequest.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          requestType: 'post_release_recovery_exception',
          entityType: 'loan',
          entityId: loan.id,
          requestedById: actor.userId,
          requestedChanges: JSON.stringify({
            chequeId: cheque.id,
            clearedEventId: cheque.clearedEventId,
            returnEventId: event.id,
            amount: cheque.amount.toFixed(2),
            principalAmt: cheque.principalAmt.toFixed(2),
            interestAmt: cheque.interestAmt.toFixed(2),
            returnReason: cleanReason,
            collateralClass: securedLoan.collateralClass,
            collateralId: securedLoan.collateralId,
          }),
          status: 'pending',
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_post_release_recovery_exception',
          entityType: 'loan',
          entityId: loan.id,
          oldValue: loan.status,
          newValue: JSON.stringify({
            chequeId: cheque.id,
            returnEventId: event.id,
            amount: cheque.amount.toFixed(2),
            collateralReleaseStatus: securedLoan.collateralReleaseStatus,
          }),
        },
      });
    }

    const updated = await tx.nidhiChequeInstrument.update({
      where: { id: cheque.id },
      data: {
        status: 'RETURNED',
        returnEventId: event.id,
        returnReason: cleanReason,
        returnedAt: new Date(),
      },
    });
    return {
      cheque: updated,
      status: 'RETURNED' as const,
      event,
      replayed: false,
      recoveryExceptionRequired: collateralAlreadyReleased,
      reconciliationExceptionRequired: false,
    };
  }

  transitionChequeStatus(cheque.status as NidhiChequeStatus, 'CLEARED');
  if (cheque.targetType.toUpperCase() !== 'LOAN') throw new Error('NIDHI_INVALID_CHEQUE_TARGET_TYPE');
  await assertLegacyLoanServicing(tx, scope, cheque.targetId);
  if (!input.settlementLineId) throw new Error('NIDHI_CHEQUE_CLEARING_BANK_EVIDENCE_REQUIRED');

  const bDate = sandboxLedgerBusinessDay(input.businessDate);
  await tx.$queryRaw`SELECT id FROM bank_statement_lines WHERE id = ${input.settlementLineId} FOR UPDATE`;
  const bankLine = await tx.bankStatementLine.findFirst({
    where: {
      id: input.settlementLineId,
      status: 'unmatched',
      matchedJournalLineId: null,
      nidhiEvent: { is: null },
      credit: cheque.amount,
      debit: new Prisma.Decimal(0),
      postingDate: bDate,
      statement: {
        statementFrom: { lte: bDate },
        statementTo: { gte: bDate },
        bankAccount: { ...scope, isActive: true },
      },
    },
    select: { id: true },
  });
  if (!bankLine) throw new Error('NIDHI_CHEQUE_CLEARING_BANK_EVIDENCE_REQUIRED');

  const { event, replayed } = await postNidhiLoanRepaymentInTx(tx, actor, matrix, {
    sourceRef: input.sourceRef,
    sequence: input.sequence,
    businessDate: input.businessDate,
    decisionId: input.decisionId,
    loanId: cheque.targetId,
    principal: cheque.principalAmt.toFixed(2),
    interest: cheque.interestAmt.toFixed(2),
    paymentMode: 'cheque',
  });

  const receiptLine = await tx.journalLine.findFirst({
    where: { entryId: event.journalEntryId, debit: { gt: 0 } },
    orderBy: { lineNo: 'asc' },
    select: { id: true, account: { select: { subType: true } } },
  });
  if (!receiptLine) throw new Error('NIDHI_CHEQUE_CLEARING_BANK_EVIDENCE_REQUIRED');
  const strictBankClearing = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId: actor.tenantId, key: 'nidhi_cheque_bank_clearing_strict' } },
    select: { value: true },
  });
  if (strictBankClearing?.value === '1' && receiptLine.account.subType !== 'bank') {
    throw new Error('NIDHI_CHEQUE_CLEARING_BANK_RULE_REQUIRED');
  }

  const consumed = await tx.bankStatementLine.updateMany({
    where: {
      id: bankLine.id,
      status: 'unmatched',
      matchedJournalLineId: null,
      nidhiEvent: { is: null },
      credit: cheque.amount,
    },
    data: {
      matchedJournalLineId: receiptLine.id,
      status: 'matched',
      matchedAt: new Date(),
      matchedById: actor.userId,
    },
  });
  if (consumed.count !== 1) throw new Error('NIDHI_CHEQUE_CLEARING_BANK_EVIDENCE_REQUIRED');

  const updated = await tx.nidhiChequeInstrument.update({
    where: { id: cheque.id },
    data: {
      status: 'CLEARED',
      clearedEventId: event.id,
      settlementLineId: bankLine.id,
      clearedAt: new Date(),
    },
  });
  return { cheque: updated, status: 'CLEARED' as const, event, replayed };
}
