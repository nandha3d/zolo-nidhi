import 'server-only';

import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { buildNidhiFinancialStatements } from '@/lib/accounting/nidhiStatements';
import { listNidhiCoaWithUsage } from '@/lib/accounting/nidhiManualVoucher';
import { listAvailableBankStatementLines, listCustomerPolicyDecisions } from '@/lib/nidhi/customerPolicyDecision';
import { getNidhiCustomerReportAuthority } from '@/lib/nidhi/customerGovernance';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { listNidhiSyntheticStatements } from '@/lib/nidhi/banking/syntheticStatements';
import { nidhiBankSplitReturnSourceRef } from '@/lib/nidhi/banking/bankSplitSettlement';
import { listBankGovernanceData } from '@/lib/nidhi/banking/bankGovernance';

export type FinanceScopeActor = {
  tenantId: string;
  appType: string;
  branchId: string;
  userId: string;
  role: string;
};

export async function getNidhiCustomerFinanceData(actor: FinanceScopeActor, asOf?: string) {
  const tenantScope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE };
  const branchScope = { ...tenantScope, branchId: actor.branchId };
  const asOfEnd = asOf ? new Date(`${asOf}T23:59:59.999Z`) : undefined;
  const authority = await getNidhiCustomerReportAuthority(actor);

  const [
    accounts,
    periods,
    journalSums,
    payoutBatches,
    bankExports,
    tallyManifests,
    withholdingPolicies,
    policyDecisions,
    bankLines,
    statementAccounts,
    periodRequests,
    coaInfo,
    tenantJournalSums,
    manualVoucherApprovals,
    ledgerDays,
    fyApprovals,
    accountingSettings,
  ] = await Promise.all([
    prisma.account.findMany({
      where: { tenantId: actor.tenantId, isActive: true, deletedAt: null },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, classType: true, subType: true },
    }),
    prisma.accountingPeriod.findMany({
      where: tenantScope,
      orderBy: { periodKey: 'desc' },
      take: 24,
      select: { id: true, periodKey: true, fiscalYear: true, status: true, updatedAt: true },
    }),
    prisma.journalLine.groupBy({
      by: ['accountId'],
      where: {
        entry: {
          ...branchScope,
          status: 'posted',
          ...(asOfEnd ? { entryDate: { lte: asOfEnd } } : {}),
        },
      },
      _sum: { debit: true, credit: true },
    }),
    prisma.nidhiPayoutBatch.findMany({
      where: branchScope,
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        batchKey: true,
        payoutType: true,
        businessDate: true,
        status: true,
        payloadHash: true,
        itemCount: true,
        totalGross: true,
        totalTax: true,
        totalNet: true,
        attempts: {
          orderBy: [{ attemptNo: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            attemptNo: true,
            status: true,
            grossAmount: true,
            taxAmount: true,
            netAmount: true,
            obligation: { select: { memberProfileId: true, beneficiarySnapshot: true } },
            financialEventId: true,
            splitSettlementEventId: true,
          },
        },
      },
    }),
    prisma.nidhiBankExportBatch.findMany({
      where: branchScope,
      orderBy: { exportedAt: 'desc' },
      take: 25,
      select: {
        id: true,
        fileFormat: true,
        fileHash: true,
        controlCount: true,
        controlSum: true,
        exportedAt: true,
      },
    }),
    prisma.nidhiTallyExportManifest.findMany({
      where: branchScope,
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        periodFrom: true,
        periodTo: true,
        voucherCount: true,
        totalDebit: true,
        totalCredit: true,
        fileHash: true,
        createdAt: true,
      },
    }),
    prisma.nidhiWithholdingPolicy.findMany({
      where: { ...tenantScope, ...(!authority.company ? {
        OR: [{ approvedAt: { not: null } }, { makerId: actor.userId }],
      } : {}) },
      orderBy: { appliesFrom: 'desc' },
      take: 25,
      select: {
        id: true,
        policyCode: true,
        residencyType: true,
        ratePct: true,
        missingPanRatePct: true,
        thresholdAmount: true,
        appliesFrom: true,
        appliesUntil: true,
        legislationRef: true,
        evidenceHash: true,
        approvedAt: true,
      },
    }),
    listCustomerPolicyDecisions(actor, ['payInterest', 'payDividend', 'correctFinancialEvent']),
    listAvailableBankStatementLines(actor),
    authority.branch ? listNidhiSyntheticStatements(actor) : [],
    authority.branch ? prisma.accountingApproval.findMany({
      where: {
        ...branchScope, entityType: { in: ['nidhi_period_close', 'nidhi_period_reopen'] },
        approverRole: 'nidhi_policy_checker', status: 'pending',
        ...(!authority.company ? { OR: [{ requestedById: actor.userId }, { nidhiAssigneeId: actor.userId }] } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, entityId: true, entityType: true, reviewNote: true, createdAt: true },
    }) : [],
    listNidhiCoaWithUsage(actor),
    authority.company ? prisma.journalLine.groupBy({
      by: ['accountId'],
      where: {
        entry: {
          ...tenantScope,
          status: 'posted',
          ...(asOfEnd ? { entryDate: { lte: asOfEnd } } : {}),
        },
      },
      _sum: { debit: true, credit: true },
    }) : Promise.resolve(null),
    prisma.accountingApproval.findMany({
      where: {
        ...branchScope,
        entityType: 'nidhi_manual_voucher',
        approverRole: 'nidhi_policy_checker',
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        entityId: true,
        amount: true,
        status: true,
        reviewNote: true,
        requestedById: true,
        approvedById: true,
        createdAt: true,
      },
    }),
    prisma.nidhiLedgerDay.findMany({
      where: branchScope,
      orderBy: { businessDate: 'desc' },
      take: 14,
      select: { businessDate: true, held: true, report: true, checkedAt: true },
    }),
    prisma.accountingApproval.findMany({
      where: {
        ...branchScope,
        entityType: 'nidhi_fy_carry_forward',
        approverRole: 'nidhi_policy_checker',
      },
      orderBy: { createdAt: 'desc' },
      take: 12,
      select: { id: true, entityId: true, status: true, reviewNote: true, createdAt: true },
    }),
    prisma.accountingSettings.findUnique({
      where: { tenantId: actor.tenantId },
      select: { tallyCompanyName: true },
    }),
  ]);

  const sumMap = new Map(
    journalSums.map((row) => [
      row.accountId,
      {
        debit: new Prisma.Decimal(row._sum.debit ?? 0),
        credit: new Prisma.Decimal(row._sum.credit ?? 0),
      },
    ]),
  );

  let totalDebit = new Prisma.Decimal(0);
  let totalCredit = new Prisma.Decimal(0);
  const trialBalance = accounts.map((acc) => {
    const totals = sumMap.get(acc.id) ?? { debit: new Prisma.Decimal(0), credit: new Prisma.Decimal(0) };
    totalDebit = totalDebit.plus(totals.debit);
    totalCredit = totalCredit.plus(totals.credit);
    return {
      id: acc.id,
      code: acc.code,
      name: acc.name,
      classType: acc.classType,
      debit: totals.debit.toFixed(2),
      credit: totals.credit.toFixed(2),
    };
  });

  const [bankGovernance, rawBankStatements] = await Promise.all([
    listBankGovernanceData(actor.tenantId, actor.branchId),
    authority.branch ? prisma.bankStatement.findMany({
      where: {
        bankAccount: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: actor.branchId,
          isActive: true,
        },
      },
      orderBy: [{ statementTo: 'desc' }, { importedAt: 'desc' }],
      take: 30,
      select: {
        id: true,
        fileName: true,
        fileFormat: true,
        statementFrom: true,
        statementTo: true,
        openingBalance: true,
        closingBalance: true,
        status: true,
        bankAccount: { select: { name: true, bankName: true, accountNo: true } },
        lines: { select: { status: true } },
      },
    }) : Promise.resolve([]),
  ]);
  const bankStatements = rawBankStatements.map((s) => ({
    id: s.id,
    bankLabel: `${s.bankAccount.name} (${s.bankAccount.accountNo})`,
    fileName: s.fileName,
    fileFormat: s.fileFormat,
    from: s.statementFrom.toISOString().slice(0, 10),
    to: s.statementTo.toISOString().slice(0, 10),
    openingBalance: s.openingBalance.toFixed(2),
    closingBalance: s.closingBalance.toFixed(2),
    status: s.status,
    lineCount: s.lines.length,
    matchedCount: s.lines.filter((l) => l.status === 'matched').length,
    unmatchedCount: s.lines.filter((l) => l.status === 'unmatched').length,
  }));
  return {
    bankGovernance,
    bankStatements,
    tallyConfig: {
      companyName: accountingSettings?.tallyCompanyName ?? null,
    },
    asOf: asOf ?? null,
    summary: {
      coaCount: accounts.length,
      openPeriods: periods.filter((p) => p.status === 'open').length,
      totalDebit: totalDebit.toFixed(2),
      totalCredit: totalCredit.toFixed(2),
      isBalanced: totalDebit.eq(totalCredit),
      payoutBatches: payoutBatches.length,
      tallyManifests: tallyManifests.length,
    },
    trialBalance,
    periods: periods.map((p) => ({
      id: p.id,
      periodKey: p.periodKey,
      fiscalYear: p.fiscalYear,
      status: p.status,
      pending: periodRequests.filter((request) => request.entityId === p.id && request.createdAt >= p.updatedAt)
        .map((request) => ({ id: request.id, action: request.entityType === 'nidhi_period_close' ? 'close' : 'reopen', note: request.reviewNote })),
    })),
    payoutBatches: payoutBatches.map((b) => ({
      id: b.id,
      batchKey: b.batchKey,
      payoutType: b.payoutType,
      businessDate: b.businessDate.toISOString().slice(0, 10),
      status: b.status,
      payloadHash: b.payloadHash,
      itemCount: b.itemCount,
      totalGross: b.totalGross.toFixed(2),
      totalTax: b.totalTax.toFixed(2),
      totalNet: b.totalNet.toFixed(2),
      attempts: b.attempts.map((a) => ({
        id: a.id,
        attemptNo: a.attemptNo,
        status: a.status,
        grossAmount: a.grossAmount.toFixed(2),
        taxAmount: a.taxAmount.toFixed(2),
        netAmount: a.netAmount.toFixed(2),
        beneficiaryName: (() => {
          const snap =
            a.obligation.beneficiarySnapshot && typeof a.obligation.beneficiarySnapshot === 'object'
              ? (a.obligation.beneficiarySnapshot as Record<string, unknown>)
              : null;
          const candidate = snap?.accountName ?? snap?.name ?? snap?.memberNumber;
          return typeof candidate === 'string' && candidate.trim() ? candidate : a.obligation.memberProfileId;
        })(),
        financialEventId: a.financialEventId,
          splitSettlementEventId: a.splitSettlementEventId,
          splitReturnRef: a.splitSettlementEventId ? nidhiBankSplitReturnSourceRef(a.splitSettlementEventId) : null,
      })),
    })),
    bankExports: bankExports.map((e) => ({
      id: e.id,
      fileFormat: e.fileFormat,
      fileHash: e.fileHash,
      controlCount: e.controlCount,
      controlSum: e.controlSum.toFixed(2),
      exportedAt: e.exportedAt.toISOString().slice(0, 10),
    })),
    tallyManifests: tallyManifests.map((m) => ({
      id: m.id,
      periodFrom: m.periodFrom.toISOString().slice(0, 10),
      periodTo: m.periodTo.toISOString().slice(0, 10),
      voucherCount: m.voucherCount,
      totalDebit: m.totalDebit.toFixed(2),
      totalCredit: m.totalCredit.toFixed(2),
      fileHash: m.fileHash,
    })),
    canApproveWithholding: authority.company,
    canExportTrialBalance: authority.branch,
    withholdingPolicies: withholdingPolicies.map((w) => ({
      id: w.id,
      policyCode: w.policyCode,
      residencyType: w.residencyType,
      ratePct: w.ratePct.toFixed(6),
      missingPanRatePct: w.missingPanRatePct.toFixed(6),
      thresholdAmount: w.thresholdAmount.toFixed(2),
      appliesFrom: w.appliesFrom.toISOString().slice(0, 10),
      appliesUntil: w.appliesUntil.toISOString().slice(0, 10),
      legislationRef: w.legislationRef,
      evidenceHash: authority.company ? w.evidenceHash : null,
      approved: Boolean(w.approvedAt),
    })),
    policyDecisions,
    bankLines,
    statementAccounts,
    statements: buildNidhiFinancialStatements(
      accounts,
      journalSums.map((row) => ({
        accountId: row.accountId,
        debit: (row._sum.debit ?? 0).toString(),
        credit: (row._sum.credit ?? 0).toString(),
      })),
    ),
    consolidatedStatements: tenantJournalSums
      ? buildNidhiFinancialStatements(
        accounts,
        tenantJournalSums.map((row) => ({
          accountId: row.accountId,
          debit: (row._sum.debit ?? 0).toString(),
          credit: (row._sum.credit ?? 0).toString(),
        })),
        { consolidated: true },
      )
      : null,
    coaAccounts: coaInfo.accounts,
    postingMatrix: coaInfo.postingMatrix,
    manualVouchers: manualVoucherApprovals.map((v) => ({
      approvalId: v.id,
      entryId: v.entityId,
      amount: v.amount.toFixed(2),
      status: v.status,
      note: v.reviewNote,
      requestedById: v.requestedById,
      isOwnProposal: v.requestedById === actor.userId,
      createdAt: v.createdAt.toISOString().slice(0, 10),
    })),
    reconciliationDays: ledgerDays.map((day) => {
      const report = (day.report && typeof day.report === 'object' ? day.report : {}) as Record<string, unknown>;
      return {
        businessDate: day.businessDate.toISOString().slice(0, 10),
        held: day.held,
        mismatchCount: Array.isArray(report.mismatchedEventIds) ? report.mismatchedEventIds.length : 0,
        orphanCount: Array.isArray(report.orphanJournalIds) ? report.orphanJournalIds.length : 0,
        checkedAt: day.checkedAt.toISOString().slice(0, 10),
      };
    }),
    fyCarryForwards: fyApprovals.map((f) => ({
      approvalId: f.id,
      fiscalYear: f.entityId,
      status: f.status,
      note: f.reviewNote,
      createdAt: f.createdAt.toISOString().slice(0, 10),
    })),
  };
}

export async function readNidhiCustomerAccountJournal(actor: FinanceScopeActor, accountId: string, asOf: string, cursor?: string) {
  const where = {
    accountId,
    account: { tenantId: actor.tenantId },
    entry: {
      tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId,
      entryDate: { lte: new Date(`${asOf}T23:59:59.999Z`) }, status: 'posted',
    },
  };
  if (cursor && !await prisma.journalLine.findFirst({ where: { ...where, id: cursor }, select: { id: true } })) {
    throw new Error('NIDHI_JOURNAL_CURSOR_INVALID');
  }
  const rows = await prisma.journalLine.findMany({
    where, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    orderBy: [{ entry: { entryDate: 'desc' } }, { id: 'desc' }],
    take: 31,
    select: { id: true, debit: true, credit: true, entry: { select: { entryDate: true, entryNo: true, voucherType: true } } },
  });
  const page = rows.slice(0, 30);
  return {
    rows: page.map((row) => ({
      id: row.id, date: row.entry.entryDate.toISOString().slice(0, 10), entryNo: row.entry.entryNo,
      voucherType: row.entry.voucherType, debit: row.debit.toFixed(2), credit: row.credit.toFixed(2),
    })),
    nextCursor: rows.length > 30 ? page.at(-1)?.id ?? null : null,
  };
}
