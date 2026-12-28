import 'server-only';

import prisma from '@/lib/db';
import { listAvailableBankStatementLines, listCustomerPolicyDecisions } from '@/lib/nidhi/customerPolicyDecision';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { MEMBER_PAYMENT_COLLECTION_PREFIX } from '@/lib/nidhi/memberPortalPayments';
import { listTellerCustodyOps } from '@/lib/nidhi/tellerCustodyOps';

export type CollectionsScopeActor = {
  tenantId: string;
  appType: string;
  branchId: string;
  userId: string;
  role: string;
};

export async function getNidhiCustomerCollectionsData(actor: CollectionsScopeActor) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };

  const [receipts, rawActiveLoans, activeRds, approvedMembers, policyDecisions, bankLines] = await Promise.all([
    prisma.nidhiCollectionReceipt.findMany({
      where: scope,
      orderBy: [{ collectionDate: 'desc' }, { createdAt: 'desc' }],
      take: 50,
      include: { items: true },
    }),
    prisma.loan.findMany({
      where: {
        ...scope,
        status: { in: ['active', 'overdue'] },
        deletedAt: null,
      },
      orderBy: { loanCode: 'asc' },
      take: 100,
      select: {
        id: true,
        loanCode: true,
        customerId: true,
        perInstalment: true,
        outstandingPrincipal: true,
        customer: { select: { name: true } },
      },
    }),
    prisma.nidhiDepositAccount.findMany({
      where: { ...scope, kind: 'RD', status: 'active' },
      orderBy: { accountNumber: 'asc' },
      take: 100,
      select: {
        id: true,
        accountNumber: true,
        contractedAmount: true,
        memberProfile: { select: { customerId: true, memberNumber: true, customer: { select: { name: true } } } },
      },
    }),
    prisma.nidhiMemberProfile.findMany({
      where: { ...scope, membershipStatus: 'approved', customer: { ...scope, status: 'active', deletedAt: null } },
      orderBy: { memberNumber: 'asc' },
      take: 100,
      select: {
        id: true,
        customerId: true,
        memberNumber: true,
        customer: { select: { name: true } },
      },
    }),
    listCustomerPolicyDecisions(actor, ['repayLoan', 'acceptDeposit', 'correctFinancialEvent']),
    listAvailableBankStatementLines(actor),
  ]);

  const v2LoanRows = rawActiveLoans.length > 0
    ? await prisma.nidhiSecuredLoan.findMany({
        where: { ...scope, loanId: { in: rawActiveLoans.map((l) => l.id) }, schemeVersionId: { not: null } },
        select: { loanId: true },
      })
    : [];
  const v2LoanIds = new Set(v2LoanRows.map((row) => row.loanId));
  const activeLoans = rawActiveLoans.filter((l) => !v2LoanIds.has(l.id));

  const customerIds = [...new Set(receipts.map((r) => r.customerId))];
  const customers = customerIds.length > 0
    ? await prisma.customer.findMany({
        where: { ...scope, id: { in: customerIds } },
        select: { id: true, name: true },
      })
    : [];
  const customerMap = new Map(customers.map((c) => [c.id, c.name]));
  const ops = await listTellerCustodyOps(actor);

  return {
    offlineExceptions: ops.offlineExceptions,
    summary: {
      totalReceipts: receipts.length,
      postedReceipts: receipts.filter((r) => r.status === 'POSTED').length,
      reversedReceipts: receipts.filter((r) => r.status === 'REVERSED').length,
      activeTargets: activeLoans.length + activeRds.length,
    },
    approvedMembers: approvedMembers.map((m) => ({
      id: m.id,
      customerId: m.customerId,
      memberNumber: m.memberNumber,
      name: m.customer.name,
    })),
    loanTargets: activeLoans.map((l) => ({
      id: l.id,
      code: l.loanCode,
      customerId: l.customerId,
      customerName: l.customer.name,
      suggestedAmount: l.perInstalment.toFixed(2),
    })),
    rdTargets: activeRds.map((rd) => ({
      id: rd.id,
      code: rd.accountNumber,
      customerId: rd.memberProfile.customerId,
      customerName: rd.memberProfile.customer.name,
      suggestedAmount: rd.contractedAmount.toFixed(2),
    })),
    policyDecisions,
    bankLines,
    receipts: receipts.map((r) => ({
      id: r.id,
      receiptRef: r.receiptRef,
      requestId: r.requestId,
      customerName: customerMap.get(r.customerId) ?? '-',
      collectionDate: r.collectionDate.toISOString().slice(0, 10),
      paymentMode: r.paymentMode,
      totalAmount: r.totalAmount.toFixed(2),
      status: r.status,
      itemCount: r.items.length,
      firstEventId: r.items[0]?.eventId ?? null,
      requiresBankReturn: r.requestId.startsWith(MEMBER_PAYMENT_COLLECTION_PREFIX),
      returnLines: r.status === 'POSTED' && r.requestId.startsWith(MEMBER_PAYMENT_COLLECTION_PREFIX) && r.items.length === 1
        ? bankLines.filter((line) => line.direction === 'DEBIT' && line.reference
          && line.amount === r.totalAmount.toFixed(2) && line.postingDate >= r.collectionDate.toISOString().slice(0, 10))
        : [],
    })),
  };
}

export async function getNidhiCustomerTellerData(actor: CollectionsScopeActor, businessDate: string) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const today = new Date(`${businessDate}T00:00:00.000Z`);

  const [sessions, movements, cheques, approvedMembers, rawActiveLoans, staffUsers, policyDecisions, bankLines] = await Promise.all([
    prisma.nidhiTellerSession.findMany({
      where: scope,
      orderBy: [{ businessDate: 'desc' }, { openedAt: 'desc' }],
      take: 25,
    }),
    prisma.nidhiTellerMovement.findMany({
      where: scope,
      orderBy: [{ businessDate: 'desc' }, { createdAt: 'desc' }],
      take: 40,
    }),
    prisma.nidhiChequeInstrument.findMany({
      where: scope,
      orderBy: [{ chequeDate: 'desc' }, { createdAt: 'desc' }],
      take: 50,
    }),
    prisma.nidhiMemberProfile.findMany({
      where: { ...scope, membershipStatus: 'approved', customer: { ...scope, status: 'active', deletedAt: null } },
      orderBy: { memberNumber: 'asc' },
      take: 100,
      select: {
        id: true,
        customerId: true,
        memberNumber: true,
        customer: { select: { name: true } },
      },
    }),
    prisma.loan.findMany({
      where: { ...scope, status: { in: ['active', 'overdue'] }, deletedAt: null },
      orderBy: { loanCode: 'asc' },
      take: 100,
      select: { id: true, loanCode: true, customerId: true, perInstalment: true },
    }),
    prisma.user.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        status: 'active',
        deletedAt: null,
        role: { notIn: ['developer', 'DEVELOPER'] },
        OR: [{ branchId: actor.branchId }, { role: 'superadmin' }],
      },
      orderBy: [{ name: 'asc' }, { username: 'asc' }],
      select: { id: true, name: true, username: true },
    }),
    listCustomerPolicyDecisions(actor, ['transferBranchCash', 'repayLoan', 'correctFinancialEvent']),
    listAvailableBankStatementLines(actor),
  ]);

  const v2LoanRows = rawActiveLoans.length > 0
    ? await prisma.nidhiSecuredLoan.findMany({
        where: { ...scope, loanId: { in: rawActiveLoans.map((l) => l.id) }, schemeVersionId: { not: null } },
        select: { loanId: true },
      })
    : [];
  const v2LoanIds = new Set(v2LoanRows.map((row) => row.loanId));
  const activeLoans = rawActiveLoans.filter((l) => !v2LoanIds.has(l.id));

  const staffNameMap = new Map(staffUsers.map((u) => [u.id, u.name || u.username]));
  const missingTellerIds = [...new Set(sessions.map((s) => s.tellerUserId).filter((id) => !staffNameMap.has(id)))];
  const memberLabelMap = new Map(approvedMembers.map((m) => [m.id, `${m.memberNumber} · ${m.customer.name}`]));
  const missingMemberIds = [...new Set(cheques.map((c) => c.memberProfileId).filter((id) => !memberLabelMap.has(id)))];
  const loanCodeMap = new Map(activeLoans.map((l) => [l.id, l.loanCode]));
  const missingLoanIds = [...new Set(cheques.filter((c) => c.targetType.toUpperCase() === 'LOAN').map((c) => c.targetId).filter((id) => !loanCodeMap.has(id)))];

  const [extraTellers, extraMembers, extraLoans] = await Promise.all([
    missingTellerIds.length > 0
      ? prisma.user.findMany({
          where: {
            tenantId: actor.tenantId,
            id: { in: missingTellerIds },
            role: { notIn: ['developer', 'DEVELOPER'] },
          },
          select: { id: true, name: true, username: true },
        })
      : Promise.resolve([]),
    missingMemberIds.length > 0
      ? prisma.nidhiMemberProfile.findMany({
          where: { ...scope, id: { in: missingMemberIds } },
          select: { id: true, memberNumber: true, customer: { select: { name: true } } },
        })
      : Promise.resolve([]),
    missingLoanIds.length > 0
      ? prisma.loan.findMany({
          where: { ...scope, id: { in: missingLoanIds } },
          select: { id: true, loanCode: true },
        })
      : Promise.resolve([]),
  ]);
  for (const u of extraTellers) staffNameMap.set(u.id, u.name || u.username);
  for (const m of extraMembers) memberLabelMap.set(m.id, `${m.memberNumber} · ${m.customer.name}`);
  for (const l of extraLoans) loanCodeMap.set(l.id, l.loanCode);

  const activeSession = sessions.find(
    (s) => s.businessDate.getTime() === today.getTime() && s.status === 'OPEN',
  ) ?? sessions[0] ?? null;
  const tellerOps = await listTellerCustodyOps(actor);

  return {
    cashTransfers: tellerOps.cashTransfers,
    staffUsers: staffUsers.map((u) => ({
      id: u.id,
      name: u.name,
      username: u.username,
    })),
    summary: {
      activeSessionStatus: activeSession?.status ?? 'NONE',
      openingBalance: activeSession ? activeSession.openingBalance.toFixed(2) : '0.00',
      expectedClosing: activeSession ? activeSession.derivedExpectedClosing.toFixed(2) : '0.00',
      pendingCheques: cheques.filter((c) => c.status === 'RECEIVED' || c.status === 'PRESENTED').length,
    },
    sessions: sessions.map((s) => ({
      id: s.id,
      businessDate: s.businessDate.toISOString().slice(0, 10),
      status: s.status,
      tellerName: staffNameMap.get(s.tellerUserId) ?? s.tellerUserId,
      closedAt: s.closedAt ? s.closedAt.toISOString() : null,
      openingBalance: s.openingBalance.toFixed(2),
      receiptsIn: s.derivedReceiptsIn.toFixed(2),
      disbursalsOut: s.derivedDisbursalsOut.toFixed(2),
      expectedClosing: s.derivedExpectedClosing.toFixed(2),
      countedClosing: s.countedClosing ? s.countedClosing.toFixed(2) : null,
      variance: s.variance ? s.variance.toFixed(2) : null,
      receiptCount: s.receiptCount,
    })),
    movements: movements.map((m) => ({
      id: m.id,
      businessDate: m.businessDate.toISOString().slice(0, 10),
      direction: m.direction,
      amount: m.amount.toFixed(2),
      balanceBefore: m.balanceBefore.toFixed(2),
      balanceAfter: m.balanceAfter.toFixed(2),
    })),
    policyDecisions,
    bankLines,
    approvedMembers: approvedMembers.map((m) => ({
      id: m.id,
      customerId: m.customerId,
      memberNumber: m.memberNumber,
      name: m.customer.name,
    })),
    loanTargets: activeLoans.map((l) => ({
      id: l.id,
      code: l.loanCode,
      customerId: l.customerId,
      suggestedAmount: l.perInstalment.toFixed(2),
    })),
    cheques: cheques.map((c) => ({
      id: c.id,
      chequeNumber: c.chequeNumber,
      bankName: c.bankName,
      chequeDate: c.chequeDate.toISOString().slice(0, 10),
      targetType: c.targetType,
      targetId: c.targetId,
      memberLabel: memberLabelMap.get(c.memberProfileId) ?? c.memberProfileId,
      loanCode: c.targetType.toUpperCase() === 'LOAN' ? (loanCodeMap.get(c.targetId) ?? c.targetId) : c.targetId,
      amount: c.amount.toFixed(2),
      principalAmt: c.principalAmt.toFixed(2),
      interestAmt: c.interestAmt.toFixed(2),
      status: c.status,
      clearedEventId: c.clearedEventId,
      returnReason: c.returnReason,
    })),
  };
}
