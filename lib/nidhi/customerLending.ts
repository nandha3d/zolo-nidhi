import { localProductScope } from './internalProducts';
import 'server-only';

import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { formatBusinessDate } from '@/lib/businessTime';
import { resolveNidhiAuthorityRoleInTx } from '@/lib/nidhi/authority';
import { listCollateralCustodyRecords } from '@/lib/nidhi/collateralCustody';
import { listAvailableBankStatementLines, listCustomerPolicyDecisions } from '@/lib/nidhi/customerPolicyDecision';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { listAllLoanSchemeRevisions, listApprovedLoanSchemes } from '@/lib/nidhi/loanSchemes';
import { NIDHI_V2_LOAN_ORIGINATION_FLAG, readV2LoanContract } from '@/lib/nidhi/loanV2Contract';
import { buildLoanAsOfAgingView, getV2LoanReceiptAmounts, readV2LoanEconomics } from '@/lib/nidhi/loanV2Servicing';
import { NIDHI_V2_LOAN_RESCHEDULE_FLAG } from '@/lib/nidhi/loanV2Schedule';
import { economicLoanApprovalSummary, NIDHI_LOAN_RESTRUCTURE_APPROVAL, NIDHI_V2_LOAN_RESTRUCTURE_FLAG, NIDHI_V2_REPEAT_RESTRUCTURE_FLAG } from '@/lib/nidhi/loanV2Restructure';
import { buildLoanTimelineAndMetrics } from '@/lib/nidhi/timeline';

export type LendingScopeActor = {
  tenantId: string;
  appType: string;
  branchId: string;
  userId: string;
  role: string;
};

export async function getNidhiCustomerLendingData(actor: LendingScopeActor) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const now = new Date();

  const [
    securedLoans,
    terms,
    pendingTerms,
    activePolicyVersion,
    approvedMembers,
    unencumberedFds,
    policyDecisions,
    bankLines,
    staffCandidates,
    collateralCustody,
    pendingLifecycleApprovals,
    loanDrafts,
    loanSchemes,
    canonicalLoanSchemes,
    collateralValuations,
    collateralCustodyEvents,
    pendingLoanSchemes,
] = await Promise.all([
    prisma.nidhiSecuredLoan.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    prisma.nidhiLendingPolicyTerms.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        approvedAt: { not: null },
      },
      orderBy: [{ collateralClass: 'asc' }, { approvedAt: 'desc' }],
      take: 25,
    }),
    prisma.nidhiLendingPolicyTerms.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        approvedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
    }),
    prisma.nidhiPolicyVersion.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        approval: { is: { approvedAt: { lte: now } } },
        appliesFrom: { lte: now },
        appliesUntil: { gt: now },
      },
      orderBy: { appliesFrom: 'desc' },
      select: { id: true },
    }),
    prisma.nidhiMemberProfile.findMany({
      where: { ...scope, membershipStatus: 'approved', customer: { ...scope, status: 'active', deletedAt: null } },
      orderBy: { memberNumber: 'asc' },
      take: 100,
      select: {
        id: true,
        memberNumber: true,
        customerId: true,
        customer: { select: { name: true, customerCode: true } },
      },
    }),
    prisma.nidhiDepositAccount.findMany({
      where: {
        ...scope,
        kind: 'FD',
        status: 'active',
        reservations: { none: { ...scope, releasedAt: null } },
      },
      orderBy: { accountNumber: 'asc' },
      take: 100,
      select: {
        id: true,
        accountNumber: true,
        contractedAmount: true,
        maturityDate: true,
        memberProfile: { select: { customerId: true, memberNumber: true } },
      },
    }),
    listCustomerPolicyDecisions(actor, ['sanctionSecuredLoan', 'fundSecuredLoan', 'recoverLoan']),
    listAvailableBankStatementLines(actor),
    prisma.user.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        role: { in: ['admin', 'superadmin'] },
        status: 'active',
        deletedAt: null,
      },
      select: { id: true, username: true },
      take: 50,
    }),
    listCollateralCustodyRecords(actor.tenantId),
    prisma.accountingApproval.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        status: 'pending',
        entityType: {
          in: [
            'nidhi_collateral_release',
            'nidhi_collateral_disposal',
            'nidhi_collateral_coverage_breach',
            'nidhi_loan_write_off',
            'nidhi_loan_reschedule',
            NIDHI_LOAN_RESTRUCTURE_APPROVAL,
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.appSetting.findMany({
      where: {
        tenantId: actor.tenantId,
        group: 'nidhi_loan_drafts',
        key: { startsWith: `nidhi_loan_draft:${actor.branchId}:` },
      },
      orderBy: { key: 'desc' },
      take: 50,
    }),
    listApprovedLoanSchemes(actor.tenantId),
    listAllLoanSchemeRevisions(actor.tenantId, actor.branchId),
    prisma.nidhiCollateralValuation.findMany({
      where: { ...scope, status: 'ACTIVE' },
      orderBy: { valuationDate: 'desc' },
      take: 100,
    }),
    prisma.nidhiCollateralCustodyEvent.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    prisma.accountingApproval.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        entityType: 'nidhi_loan_scheme',
        status: 'pending',
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, entityId: true, requestedById: true, reviewNote: true, createdAt: true },
    }),
  ]);

  const checkerUsers: { id: string; username: string }[] = [];
  for (const candidate of staffCandidates) {
    const resolved = await resolveNidhiAuthorityRoleInTx(prisma, {
      tenantId: actor.tenantId,
      branchId: actor.branchId,
      userId: candidate.id,
    });
    if (resolved === 'checker') checkerUsers.push(candidate);
  }

  const loanIds = securedLoans.map((s) => s.loanId);
  const memberIds = securedLoans.map((s) => s.memberProfileId);

  const [loans, members] = await Promise.all([
    loanIds.length > 0
      ? prisma.loan.findMany({
          where: { ...scope, id: { in: loanIds }, deletedAt: null },
          select: {
            id: true,
            loanCode: true,
            principal: true,
            outstandingPrincipal: true,
            interestRate: true,
            tenure: true,
            status: true,
            npaStatus: true,
            startDate: true,
            nidhiEconomicRevisions: { where: scope, orderBy: { effectiveDate: 'desc' }, take: 1, select: { effectiveDate: true } },
          },
        })
      : Promise.resolve([]),
    memberIds.length > 0
      ? prisma.nidhiMemberProfile.findMany({
          where: { ...scope, id: { in: memberIds } },
          select: {
            id: true,
            memberNumber: true,
            customer: { select: { name: true } },
          },
        })
      : Promise.resolve([]),
  ]);

  const loanMap = new Map(loans.map((l) => [l.id, l]));
  const memberMap = new Map(members.map((m) => [m.id, m]));

  const rows = securedLoans.map((sl) => {
    const loan = loanMap.get(sl.loanId);
    const member = memberMap.get(sl.memberProfileId);
    const contract = sl.schemeVersionId ? readV2LoanContract(scope, sl).contract : null;
    return {
      id: sl.id,
      loanId: sl.loanId,
      loanCode: loan?.loanCode ?? sl.loanId,
      memberProfileId: sl.memberProfileId,
      memberNumber: member?.memberNumber ?? '-',
      memberName: member?.customer.name ?? '-',
      collateralClass: sl.collateralClass,
      principal: loan ? loan.principal.toFixed(2) : '0.00',
      outstandingPrincipal: loan?.outstandingPrincipal ? loan.outstandingPrincipal.toFixed(2) : (loan ? loan.principal.toFixed(2) : '0.00'),
      interestRate: contract?.annualRatePct ?? (loan?.interestRate ? loan.interestRate.toFixed(2) : '0.00'),
      schemeVersionId: sl.schemeVersionId,
      hasEconomicRevision: Boolean(loan?.nidhiEconomicRevisions.length),
      lastEconomicCutoff: loan?.nidhiEconomicRevisions[0]?.effectiveDate.toISOString().slice(0, 10) ?? null,
      signedStartDate: contract?.startDate ?? null,
      v2ReadyForRelease: Boolean(contract && sl.collateralReleaseStatus === 'ACTIVE' && sl.closureEventId && loan?.status === 'closed'),
      tenure: loan?.tenure ?? 0,
      status: loan?.status ?? 'sanctioned',
      npaBucket: loan?.npaStatus ?? 'standard',
      collateralReleaseStatus: sl.collateralReleaseStatus,
      funded: Boolean(sl.fundingEventId),
    };
  });

  const lendingFlags = await prisma.appSetting.findMany({
    where: { tenantId: actor.tenantId, key: { in: [NIDHI_V2_LOAN_ORIGINATION_FLAG, NIDHI_V2_LOAN_RESCHEDULE_FLAG, NIDHI_V2_LOAN_RESTRUCTURE_FLAG, NIDHI_V2_REPEAT_RESTRUCTURE_FLAG] } },
    select: { key: true, value: true },
  });
  return {
    v2OriginationEnabled: lendingFlags.some(flag => flag.key === NIDHI_V2_LOAN_ORIGINATION_FLAG)
      ? lendingFlags.some(flag => flag.key === NIDHI_V2_LOAN_ORIGINATION_FLAG && flag.value === '1')
      : localProductScope(scope),
    v2RescheduleEnabled: lendingFlags.some(flag => flag.key === NIDHI_V2_LOAN_RESCHEDULE_FLAG && flag.value === '1'),
    v2RepeatRestructureEnabled: lendingFlags.some(flag => flag.key === NIDHI_V2_REPEAT_RESTRUCTURE_FLAG && flag.value === '1'),
    v2RestructureEnabled: lendingFlags.some(flag => flag.key === NIDHI_V2_LOAN_RESTRUCTURE_FLAG && flag.value === '1'),
    summary: {
      totalLoans: rows.length,
      pendingFunding: rows.filter((r) => r.status === 'sanctioned' && !r.funded).length,
      activeLoans: rows.filter((r) => r.status === 'active' || r.status === 'overdue').length,
      approvedTerms: terms.length,
    },
    loans: rows,
    terms: terms.map((t) => ({
      id: t.id,
      collateralClass: t.collateralClass,
      maxLtvPct: t.maxLtvPct.toFixed(2),
      maxTenureMonths: t.maxTenureMonths,
      maxRateSpreadPct: t.maxRateSpreadPct.toFixed(2),
      memberExposureCap: t.memberExposureCap.toFixed(2),
      maxValuationAgeDays: t.maxValuationAgeDays,
      maxRescheduleShiftDays: t.maxRescheduleShiftDays,
    })),
    pendingTerms: pendingTerms.map((t) => ({
      id: t.id,
      collateralClass: t.collateralClass,
      maxLtvPct: t.maxLtvPct.toFixed(2),
      maxTenureMonths: t.maxTenureMonths,
      maxRateSpreadPct: t.maxRateSpreadPct.toFixed(2),
      memberExposureCap: t.memberExposureCap.toFixed(2),
      maxValuationAgeDays: t.maxValuationAgeDays,
      maxRescheduleShiftDays: t.maxRescheduleShiftDays,
      evidenceHash: t.evidenceHash,
    })),
    activePolicyVersionId: activePolicyVersion?.id ?? null,
    policyDecisions,
    bankLines,
    checkerUsers,
    approvedMembers: approvedMembers.map((m) => ({
      id: m.id,
      customerId: m.customerId,
      memberNumber: m.memberNumber,
      name: m.customer.name,
    })),
    unencumberedFds: unencumberedFds.map((fd) => ({
      id: fd.id,
      accountNumber: fd.accountNumber,
      customerId: fd.memberProfile.customerId,
      memberNumber: fd.memberProfile.memberNumber,
      amount: fd.contractedAmount.toFixed(2),
      maturityDate: fd.maturityDate.toISOString().slice(0, 10),
    })),
    collateralCustody,
    loanDrafts: loanDrafts.flatMap((row) => {
      try {
        const parsed = JSON.parse(row.value) as {
          draftId: string;
          loanCode: string;
          customerId: string;
          memberNumber: string;
          memberName: string;
          collateralClass: 'GOLD' | 'PROPERTY' | 'FD_LIEN';
          collateralId?: string;
          collateralLabel?: string;
          requestedPrincipal: string;
          tenureMonths: number;
          annualRatePct: number;
          purpose?: string;
          status: 'DRAFT_ENTRY' | 'COLLATERAL_LINKED' | 'SANCTIONED';
          createdAt: string;
          updatedAt: string;
        };
        return [parsed];
      } catch {
        return [];
      }
    }),
    loanSchemes,
    canonicalLoanSchemes,
    collateralValuations: collateralValuations.map((v) => ({
      id: v.id,
      collateralRef: v.collateralRef,
      collateralClass: v.collateralClass,
      valuationDate: v.valuationDate.toISOString().slice(0, 10),
      validUntilDate: v.validUntilDate.toISOString().slice(0, 10),
      grossMarketValue: v.grossMarketValue.toFixed(2),
      eligibleValue: v.eligibleValue.toFixed(2),
      status: v.status,
    })),
    collateralCustodyEvents: collateralCustodyEvents.map((e) => ({
      id: e.id,
      collateralRef: e.collateralRef,
      loanId: e.loanId,
      eventType: e.eventType,
      vaultLocation: e.vaultLocation,
      handoverReceiptRef: e.handoverReceiptRef,
      createdAt: e.createdAt.toISOString(),
    })),
    pendingLoanSchemes: pendingLoanSchemes.map((p) => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(p.reviewNote ?? '{}') as Record<string, unknown>;
      } catch {}
      return {
        approvalId: p.id,
        schemeId: p.entityId,
        requestedById: p.requestedById,
        createdAt: p.createdAt.toISOString(),
        code: String(parsed.code ?? ''),
        versionCode: String(parsed.versionCode ?? ''),
        collateralClass: String(parsed.collateralClass ?? ''),
        effectiveFrom: String(parsed.effectiveFrom ?? ''),
        effectiveTo: String(parsed.effectiveTo ?? ''),
      };
    }),
    pendingEconomicApprovals: pendingLifecycleApprovals.flatMap(approval => {
      if (approval.entityType !== NIDHI_LOAN_RESTRUCTURE_APPROVAL || !approval.reviewNote) return [];
      const parsed = economicLoanApprovalSummary.safeParse(JSON.parse(approval.reviewNote));
      const loan = loanMap.get(approval.entityId);
      return parsed.success && loan ? [{ approvalId: approval.id, loanCode: loan.loanCode, ...parsed.data }] : [];
    }),
    pendingLifecycleApprovals: pendingLifecycleApprovals.filter(a => a.entityType !== NIDHI_LOAN_RESTRUCTURE_APPROVAL).map((a) => ({
      id: a.id,
      entityType: a.entityType,
      entityId: a.entityId,
      requestedById: a.requestedById,
      reviewNote: a.reviewNote ?? '',
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

export async function getNidhiLoanTimelineDetail(
  actor: LendingScopeActor,
  loanId: string,
  businessDate?: string,
) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const asOf = businessDate && /^\d{4}-\d{2}-\d{2}$/.test(businessDate)
    ? businessDate
    : formatBusinessDate(new Date());

  const secured = await prisma.nidhiSecuredLoan.findFirst({
    where: {
      ...scope,
      OR: [{ loanId }, { id: loanId }],
    },
  });
  if (!secured) throw new Error('NIDHI_LOAN_NOT_FOUND');

  const [loan, member, instalments, payments, goldCollateral, propertyCollateral, fdLien, reschedules, events] =
    await Promise.all([
      prisma.loan.findFirst({
        where: { ...scope, id: secured.loanId, deletedAt: null },
        select: {
          id: true,
          loanCode: true,
          principal: true,
          outstandingPrincipal: true,
          disbursed: true,
          interestRate: true,
          penaltyRate: true,
          tenure: true,
          frequency: true,
          totalInstalments: true,
          perInstalment: true,
          totalPayable: true,
          status: true,
          npaStatus: true,
          npaDaysOverdue: true,
          startDate: true,
        },
      }),
      prisma.nidhiMemberProfile.findFirst({
        where: { ...scope, id: secured.memberProfileId },
        select: {
          id: true,
          memberNumber: true,
          customer: { select: { id: true, customerCode: true, name: true, kycStatus: true } },
        },
      }),
      prisma.instalment.findMany({
        where: { loanId: secured.loanId },
        orderBy: { instalmentNo: 'asc' },
        select: {
          id: true,
          instalmentNo: true,
          dueDate: true,
          dueAmount: true,
          principalComponent: true,
          interestComponent: true,
          receivedAmount: true,
          status: true,
        },
      }),
      prisma.payment.findMany({
        where: { tenantId: actor.tenantId, loanId: secured.loanId },
        orderBy: [{ paymentDate: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          paymentDate: true,
          amount: true,
          paymentMode: true,
          referenceNumber: true,
          status: true,
          paymentType: true,
        },
      }),
      secured.goldCollateralId
        ? prisma.goldLoanCollateral.findFirst({
            where: { tenantId: actor.tenantId, id: secured.goldCollateralId },
            select: { packetNo: true, ornamentDescription: true, grossWeightGrams: true, netWeightGrams: true, purityKarat: true, assessedValue: true, releaseStatus: true },
          })
        : Promise.resolve(null),
      secured.propertyCollateralId
        ? prisma.propertyCollateral.findFirst({
            where: { tenantId: actor.tenantId, id: secured.propertyCollateralId },
            select: { propertyType: true, registrationNo: true, surveyNo: true, marketValue: true, eligibleAmount: true, mortgageStatus: true },
          })
        : Promise.resolve(null),
      secured.depositAccountId
        ? prisma.nidhiDepositAccount.findFirst({
            where: { ...scope, id: secured.depositAccountId },
            select: { id: true, accountNumber: true, contractedAmount: true, maturityDate: true, status: true },
          })
        : Promise.resolve(null),
      prisma.nidhiLoanScheduleRevision.findMany({
        where: { ...scope, loanId: secured.loanId, ...(secured.schemeVersionId ? { businessDate: { lte: new Date(asOf) } } : {}) },
        orderBy: { version: 'desc' },
        take: 10,
        select: { id: true, version: true, shiftDays: true, reason: true, createdAt: true },
      }),
      prisma.nidhiFinancialEvent.findMany({
        where: { ...scope, subjectRef: secured.loanId },
        orderBy: [{ businessDate: 'asc' }, { createdAt: 'asc' }],
        include: { reversal: { select: { id: true, businessDate: true } }, bankEvidence: { select: { reference: true } } },
      }),
    ]);

  if (!loan || !member) throw new Error('NIDHI_LOAN_NOT_FOUND');

  const v2 = secured.schemeVersionId ? readV2LoanContract(scope, secured) : null;
  const day = (value: Date) => value.toISOString().slice(0, 10);
  const disbEvents = events.filter((e) => v2
    ? e.id === secured.fundingEventId && e.kind === 'loan_funded' && !e.reversal && day(e.businessDate) <= asOf
    : !e.reversal && e.kind.includes('loan_disb'));
  const disbursements = disbEvents.length > 0
    ? disbEvents.map((e) => ({
        date: e.businessDate.toISOString().slice(0, 10),
        amount: loan.principal.toFixed(2),
        reference: e.sourceRef,
      }))
    : v2 ? [] : [{
        date: loan.startDate.toISOString().slice(0, 10),
        amount: loan.principal.toFixed(2),
        reference: loan.loanCode,
      }];

  const receiptEvents = v2 && disbursements.length ? events
    .filter(event => event.kind === 'loan_v2_bank_receipt' && day(event.businessDate) <= asOf &&
      (!event.reversal || day(event.reversal.businessDate) > asOf))
    .sort((a, b) => a.sequence - b.sequence) : [];
  const actual = receiptEvents.map(event => {
      const amount = getV2LoanReceiptAmounts(event.allocation);
      return { id: event.id, date: day(event.businessDate), reference: event.bankEvidence?.reference ?? event.sourceRef,
        totalAmount: new Prisma.Decimal(amount.principal).plus(amount.interest).toFixed(2),
        principalAmount: amount.principal, interestAmount: amount.interest, penaltyAmount: '0.00', status: 'PAID' };
    });
  const repayments = v2 ? actual : payments.map((p) => {
    const isInterestOnly = p.paymentType === 'interest';
    return {
      date: p.paymentDate.toISOString().slice(0, 10),
      totalAmount: p.amount.toFixed(2),
      principalAmount: isInterestOnly ? '0.00' : p.amount.toFixed(2),
      interestAmount: isInterestOnly ? p.amount.toFixed(2) : '0.00',
      penaltyAmount: '0.00',
      reference: p.referenceNumber ?? p.id.slice(0, 12),
      status: p.status === 'reversed' ? 'REVERSED' : 'PAID',
    };
  });

  const economy = v2 && disbursements.length > 0 && asOf >= v2.contract.startDate ? await readV2LoanEconomics(prisma, scope, loan.id, secured.quoteHash, v2, asOf,
    receiptEvents.map(event => ({ id: event.id, valueDate: day(event.businessDate), allocation: event.allocation }))) : null;
  const asOfSummary = buildLoanAsOfAgingView({
    asOf,
    isV2: Boolean(v2),
    fundedAsOf: disbursements.length > 0,
    currentSnapshotDaysOverdue: loan.npaDaysOverdue,
    currentSnapshotOutstanding: (loan.outstandingPrincipal ?? loan.principal).toFixed(2),
    economy,
  });
  const revised = economy?.dueDates;
  const earnedCheckpoints = economy && disbursements.length ? [
    ...economy.checkpoints.map(receipt => ({ date: receipt.valueDate, totalEarned: receipt.earnedAtReceipt! })),
    { date: asOf, totalEarned: economy.allEarnedInterest },
  ] : [];
  const { timeline, metrics } = buildLoanTimelineAndMetrics({
    startDate: loan.startDate.toISOString().slice(0, 10),
    businessDate: asOf,
    annualRatePct: (loan.interestRate ?? new Prisma.Decimal(0)).toFixed(2),
    tenureMonths: loan.tenure,
    principal: loan.principal.toFixed(2),
    disbursements,
    repayments,
    ...(v2 ? { v2: { maturityDate: revised?.dates.at(-1) ?? v2.projection.schedule.at(-1)!.dueDate, earnedCheckpoints } } : {}),
  });

  const collateralSummary = goldCollateral
    ? {
        class: 'GOLD',
        reference: goldCollateral.packetNo ?? '-',
        description: goldCollateral.ornamentDescription ?? '-',
        details: `${goldCollateral.purityKarat ?? ''} · Gross ${goldCollateral.grossWeightGrams.toFixed(3)}g / Net ${goldCollateral.netWeightGrams.toFixed(3)}g`.trim(),
        assessedValue: goldCollateral.assessedValue ? goldCollateral.assessedValue.toFixed(2) : '0.00',
        releaseStatus: goldCollateral.releaseStatus,
        linkedDepositAccountId: null as string | null,
      }
    : propertyCollateral
      ? {
          class: 'PROPERTY',
          reference: propertyCollateral.registrationNo ?? propertyCollateral.surveyNo ?? '-',
          description: propertyCollateral.propertyType ?? '-',
          details: propertyCollateral.eligibleAmount ? `Eligible: ${propertyCollateral.eligibleAmount.toFixed(2)}` : '-',
          assessedValue: propertyCollateral.marketValue ? propertyCollateral.marketValue.toFixed(2) : '0.00',
          releaseStatus: propertyCollateral.mortgageStatus,
          linkedDepositAccountId: null as string | null,
        }
      : fdLien
        ? {
            class: 'FD_LIEN',
            reference: fdLien.accountNumber,
            description: `FD Lien (${fdLien.status})`,
            details: `Maturity: ${fdLien.maturityDate.toISOString().slice(0, 10)}`,
            assessedValue: fdLien.contractedAmount.toFixed(2),
            releaseStatus: secured.collateralReleaseStatus,
            linkedDepositAccountId: fdLien.id,
          }
        : {
            class: secured.collateralClass,
            reference: '-',
            description: '-',
            details: '-',
            assessedValue: '0.00',
            releaseStatus: secured.collateralReleaseStatus,
            linkedDepositAccountId: null as string | null,
          };

  return {
    asOf,
    loan: {
      id: loan.id,
      securedLoanId: secured.id,
      loanCode: loan.loanCode,
      status: loan.status,
      npaBucket: loan.npaStatus ?? 'standard',
      npaDaysOverdue: asOfSummary.daysPastDue,
      startDate: loan.startDate.toISOString().slice(0, 10),
      maturityDate: metrics.maturityDate,
      tenureMonths: economy?.revision ? economy.terms.contract.tenureMonths : loan.tenure,
      frequency: loan.frequency,
      interestRate: economy?.terms.contract.annualRatePct ?? v2?.contract.annualRatePct ?? (loan.interestRate ?? new Prisma.Decimal(0)).toFixed(2),
      schemeVersionId: secured.schemeVersionId,
      penaltyRate: loan.penaltyRate.toFixed(2),
      perInstalment: loan.perInstalment.toFixed(2),
      totalPayable: loan.totalPayable.toFixed(2),
      dbOutstandingPrincipal: (loan.outstandingPrincipal ?? loan.principal).toFixed(2),
      funded: Boolean(secured.fundingEventId),
    },
    asOfSummary,
    currentSnapshot: {
      status: loan.status,
      npaBucket: loan.npaStatus ?? 'standard',
      npaDaysOverdue: loan.npaDaysOverdue,
      dbOutstandingPrincipal: (loan.outstandingPrincipal ?? loan.principal).toFixed(2),
      perInstalment: loan.perInstalment.toFixed(2),
      totalPayable: loan.totalPayable.toFixed(2),
      funded: Boolean(secured.fundingEventId),
      collateralReleaseStatus: secured.collateralReleaseStatus,
      snapshotNote: 'CURRENT_PERSISTED_RECORD' as const,
    },
    member: {
      id: member.id,
      memberNumber: member.memberNumber,
      customerId: member.customer.id,
      customerCode: member.customer.customerCode,
      name: member.customer.name,
      kycStatus: member.customer.kycStatus,
    },
    collateral: collateralSummary,
    metrics,
    timeline,
    economicRestructure: economy?.revision ? {
      id: economy.revision.id, effectiveDate: day(economy.revision.effectiveDate), carriedInterest: economy.carriedInterest!,
      schedule: economy.terms.projection.schedule,
    } : null,
    instalments: instalments.map((inst) => ({
      id: inst.id,
      instalmentNo: inst.instalmentNo,
      dueDate: (economy?.revision ? undefined : revised?.dates[inst.instalmentNo - 1]) ?? inst.dueDate.toISOString().slice(0, 10),
      principalDue: (inst.principalComponent ?? new Prisma.Decimal(0)).toFixed(2),
      interestDue: (inst.interestComponent ?? new Prisma.Decimal(0)).toFixed(2),
      amountDue: inst.dueAmount.toFixed(2),
      amountPaid: inst.receivedAmount.toFixed(2),
      balanceDue: Math.max(0, Number(inst.dueAmount) - Number(inst.receivedAmount)).toFixed(2),
      status: inst.status,
    })),
    reschedules: reschedules.map((r) => ({
      id: r.id,
      version: r.version,
      shiftDays: r.shiftDays,
      reason: r.reason,
      createdAt: r.createdAt.toISOString().slice(0, 10),
    })),
    ledgerEvents: events.map((ev) => ({
      id: ev.id,
      kind: ev.kind,
      sourceRef: ev.sourceRef,
      businessDate: ev.businessDate.toISOString().slice(0, 10),
      reversed: Boolean(ev.reversal),
    })),
  };
}
