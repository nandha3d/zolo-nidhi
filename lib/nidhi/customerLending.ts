import { localProductScope } from './internalProducts';
import 'server-only';

import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { formatBusinessDate } from '@/lib/businessTime';
import { resolveNidhiAuthorityRoleInTx } from '@/lib/nidhi/authority';
import { listCollateralCustodyRecords } from '@/lib/nidhi/collateralCustody';
import { listAvailableBankStatementLines, listCustomerPolicyDecisions } from '@/lib/nidhi/customerPolicyDecision';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { listAllLoanSchemeRevisions } from '@/lib/nidhi/loanSchemes';
import { highestEffectiveOfferedDepositRate } from './loanSchemePreview';
import { isV2LoanReceiptKind } from '@/lib/accounting/nidhiPostingPlan';
import { NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG } from '@/lib/features';
import { NIDHI_V2_LOAN_ORIGINATION_FLAG, readV2LoanContract } from '@/lib/nidhi/loanV2Contract';
import { buildLoanAsOfAgingView, readV2LoanEconomics } from '@/lib/nidhi/loanV2Servicing';
import { readV2LoanReceiptComponents } from '@/lib/nidhi/loanV2ReceiptReader';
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
  const businessDate = new Date(formatBusinessDate(now));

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
    canonicalLoanSchemes,
    collateralValuations,
    collateralCustodyEvents,
    highestOffer,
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
        policyVersion: { approval: { isNot: null }, appliesFrom: { lte: businessDate }, appliesUntil: { gt: businessDate } },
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
        openedOn: { lte: businessDate },
        maturityDate: { gt: businessDate },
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
    listCollateralCustodyRecords(actor.tenantId, scope),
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
    highestEffectiveOfferedDepositRate(prisma, actor, businessDate),
  ]);
  const companyCaps = new Map(terms.map(t => [t.id, highestOffer === null ? null :
    new Prisma.Decimal(highestOffer).plus(t.maxRateSpreadPct)]));

  const funding = await prisma.nidhiDepositContribution.groupBy({
    by: ['accountId'], where: { ...scope, accountId: { in: unencumberedFds.map(fd => fd.id) },
      valueDate: { lte: businessDate }, event: { ...scope, businessDate: { lte: businessDate }, reversal: { is: null } } },
    _sum: { amount: true },
  });
  const balances = new Map(funding.map(row => [row.accountId, row._sum.amount]));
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

  const rows = securedLoans
    .filter((sl) => loanMap.has(sl.loanId) && Boolean(sl.schemeVersionId))
    .map((sl) => {
    const loan = loanMap.get(sl.loanId)!;
    const member = memberMap.get(sl.memberProfileId);
    const contract = readV2LoanContract(scope, sl).contract;
    return {
      id: sl.id,
      loanId: sl.loanId,
      loanCode: loan.loanCode,
      memberProfileId: sl.memberProfileId,
      memberNumber: member?.memberNumber ?? '-',
      memberName: member?.customer.name ?? '-',
      collateralClass: sl.collateralClass,
      principal: loan.principal.toFixed(2),
      outstandingPrincipal: loan.outstandingPrincipal ? loan.outstandingPrincipal.toFixed(2) : loan.principal.toFixed(2),
      interestRate: contract.annualRatePct,
      schemeVersionId: sl.schemeVersionId,
      allowMultiTranche: Boolean(contract.terms.allowMultiTranche),
      hasRateSlabs: Boolean(contract.terms.rateSlabs?.policyMode === 'CLIENT_CUSTOM_SLAB'),
      hasEconomicRevision: Boolean(loan.nidhiEconomicRevisions.length),
      lastEconomicCutoff: loan.nidhiEconomicRevisions[0]?.effectiveDate.toISOString().slice(0, 10) ?? null,
      signedStartDate: contract.startDate,
      v2ReadyForRelease: Boolean(sl.collateralReleaseStatus === 'ACTIVE' && sl.closureEventId && loan.status === 'closed'),
      tenure: loan.tenure,
      status: loan.status,
      npaBucket: loan.npaStatus ?? 'standard',
      collateralReleaseStatus: sl.collateralReleaseStatus,
      funded: Boolean(sl.fundingEventId),
    };
  });

  const lendingFlags = await prisma.appSetting.findMany({
    where: { tenantId: actor.tenantId, key: { in: [NIDHI_V2_LOAN_ORIGINATION_FLAG, NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG, NIDHI_V2_LOAN_RESCHEDULE_FLAG, NIDHI_V2_LOAN_RESTRUCTURE_FLAG, NIDHI_V2_REPEAT_RESTRUCTURE_FLAG] } },
    select: { key: true, value: true },
  });
  return {
    v2OriginationEnabled: lendingFlags.some(flag => flag.key === NIDHI_V2_LOAN_ORIGINATION_FLAG)
      ? lendingFlags.some(flag => flag.key === NIDHI_V2_LOAN_ORIGINATION_FLAG && flag.value === '1')
      : localProductScope(scope),
    v2OnlyOriginationEnabled: true,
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
      policyVersionId: t.policyVersionId,
      companyRateCap: companyCaps.get(t.id)?.toFixed(6) ?? null,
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
    unencumberedFds: unencumberedFds.filter(fd => balances.get(fd.id)?.eq(fd.contractedAmount)).map((fd) => ({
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
          schemeVersionId?: string;
          generation?: 'LOAN_V2' | 'LEGACY';
          status: 'DRAFT_ENTRY' | 'COLLATERAL_LINKED' | 'SANCTIONED';
          createdAt: string;
          updatedAt: string;
        };
        return parsed.schemeVersionId ? [parsed] : [];
      } catch {
        return [];
      }
    }),
    loanSchemes: [],
    canonicalLoanSchemes: canonicalLoanSchemes.map(scheme => {
      const cap = companyCaps.get(scheme.lendingTermsId);
      const chart = scheme.calculationTerms?.rateSlabs;
      const rates = [scheme.annualRatePct, ...(chart?.policyMode === 'CLIENT_CUSTOM_SLAB' ? chart.tiers.map(t => t.annualRatePct) : [])];
      return { ...scheme, companyRateCap: cap?.toFixed(6) ?? null,
        exceedsCompanyRate: cap ? rates.some(rate => cap.lt(rate)) : null };
    }),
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
    pendingLoanSchemes: [],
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
    ? e.kind === 'loan_funded' && !e.reversal && day(e.businessDate) <= asOf
    : !e.reversal && day(e.businessDate) <= asOf && (e.kind === 'loan_funded' || e.kind.includes('loan_disb')));
  const disbursements = disbEvents.length > 0
    ? disbEvents.map((e) => {
        let amt = loan.principal.toFixed(2);
        if (v2 && Array.isArray(e.allocation)) {
          const part = e.allocation.find(
            (entry): entry is { component?: string; amount?: string } =>
              Boolean(entry && typeof entry === 'object' && (entry as { component?: string }).component === 'principal'),
          );
          if (part?.amount) amt = new Prisma.Decimal(part.amount).toFixed(2);
          else if (e.id === secured.fundingEventId) amt = v2.contract.principal;
        } else if (v2 && e.id === secured.fundingEventId) {
          amt = v2.contract.principal;
        }
        return {
          id: e.id,
          date: e.businessDate.toISOString().slice(0, 10),
          amount: amt,
          reference: e.bankEvidence?.reference ?? e.sourceRef,
        };
      })
    : v2 ? [] : [{
        id: 'initial',
        date: loan.startDate.toISOString().slice(0, 10),
        amount: loan.principal.toFixed(2),
        reference: loan.loanCode,
      }];
  const additionalTranches = v2
    ? disbursements
        .filter((d) => d.id !== secured.fundingEventId)
        .map((d) => ({ reference: d.id, valueDate: d.date, amount: d.amount }))
    : [];

  const receiptEvents = v2 && disbursements.length ? events
    .filter(event => isV2LoanReceiptKind(event.kind) && day(event.businessDate) <= asOf &&
      (!event.reversal || day(event.reversal.businessDate) > asOf))
    .sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id)) : [];
  const actual = receiptEvents.map(event => {
      const amount = readV2LoanReceiptComponents(event.allocation);
      return { id: event.id, date: day(event.businessDate), reference: event.bankEvidence?.reference ?? event.sourceRef,
        totalAmount: amount.totalAmount,
        principalAmount: amount.principal, interestAmount: amount.interest, penaltyAmount: amount.penalty, status: 'PAID' };
    });
  const legacyEventRepayments = !v2
    ? events
        .filter(
          (event) =>
            (event.kind === 'loan_repaid' || event.kind === 'mixed_collection') &&
            day(event.businessDate) <= asOf &&
            (!event.reversal || day(event.reversal.businessDate) > asOf),
        )
        .map((event) => {
          const readPart = (comp: string) => {
            if (!Array.isArray(event.allocation)) return '0.00';
            const part = event.allocation.find(
              (entry): entry is { component?: string; amount?: string } =>
                Boolean(entry && typeof entry === 'object' && (entry as { component?: string }).component === comp),
            );
            return part?.amount ? new Prisma.Decimal(part.amount).toFixed(2) : '0.00';
          };
          const prin = readPart('principal');
          const intr = readPart('interest');
          return {
            date: day(event.businessDate),
            totalAmount: new Prisma.Decimal(prin).plus(intr).toFixed(2),
            principalAmount: prin,
            interestAmount: intr,
            penaltyAmount: '0.00',
            reference: event.bankEvidence?.reference ?? event.sourceRef,
            status: 'PAID',
          };
        })
    : [];
  const paymentRefs = new Set(payments.map((p) => p.referenceNumber ?? p.id.slice(0, 12)));
  const repayments = v2 ? actual : [
    ...payments.map((p) => {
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
    }),
    ...legacyEventRepayments.filter((ev) => !paymentRefs.has(ev.reference)),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference));

  const economy = v2 && disbursements.length > 0 && asOf >= v2.contract.startDate ? await readV2LoanEconomics(prisma, scope, loan.id, secured.quoteHash, v2, asOf,
    receiptEvents.map(event => ({ id: event.id, valueDate: day(event.businessDate), allocation: event.allocation })),
    additionalTranches.length > 0 ? additionalTranches : undefined) : null;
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
      ...(economy?.position.dueInterest !== undefined ? {
        dueInterest: economy.position.dueInterest, appliedRatePct: economy.position.appliedRatePct,
      } : {}),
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
