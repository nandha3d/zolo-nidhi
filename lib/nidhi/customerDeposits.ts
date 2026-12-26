import { claimTaxReallocationEnabled } from './deposits/claimTaxReallocation';
import { legacyTaxReviewEnabled } from './deposits/legacyTaxReview';
import 'server-only';

import { z } from 'zod';
import prisma from '@/lib/db';
import { formatBusinessDate } from '@/lib/businessTime';
import { listAvailableBankStatementLines, listCustomerPolicyDecisions } from '@/lib/nidhi/customerPolicyDecision';
import { calculateDepositPreview, depositCalendarDay, depositQuoteHash } from '@/lib/nidhi/deposits/calculation';
import { listStoredFdCertificates } from '@/lib/nidhi/deposits/fdLifecycle';
import { getDepositReadiness, syncEffectivePolicyRevisionToLimitsInTx } from '@/lib/nidhi/deposits/policyRevisions';
import { DepositDecimal, depositRate, depositTerms } from '@/lib/nidhi/deposits/terms';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { listApprovedLoanSchemes } from '@/lib/nidhi/loanSchemes';
import { listSavingsAccounts, listSavingsSchemeRevisions } from '@/lib/nidhi/deposits/savingsAccount';
import { resolveNidhiAuthorityRole } from '@/lib/nidhi/authority';
import { quoteNidhiDeposit } from './deposits/products';
import { settlementPayoutReference } from './deposits/settlement';
import { fixedDepositFundingReference } from './deposits/accounts';
import { closureChartDraftSchema } from './deposits/closureChartSchema';
import { readV2DeathClaimWorkspace } from './deposits/deathClaimsV2';

export type DepositScopeActor = {
  tenantId: string;
  appType: string;
  branchId: string;
  userId: string;
  role: string;
};

export async function getNidhiCustomerDepositsData(actor: DepositScopeActor) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const tenantScope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE };
  const now = new Date();
  const businessDate = formatBusinessDate(now);
  const businessDateUtc = depositCalendarDay(businessDate);
  const dueSoonEnd = new Date(businessDateUtc.getTime() + 30 * 86_400_000);
  const reviewer = await resolveNidhiAuthorityRole(actor);
  const deathClaims = await readV2DeathClaimWorkspace(actor, reviewer);

  await prisma.$transaction((tx) => syncEffectivePolicyRevisionToLimitsInTx(tx, actor, businessDate)).catch(() => null);

  const [
    products, accounts, approvedMembers, corrections, settlements, contributions,
    activePolicyVersion, policyDecisions, bankLines, limits, productVersions,
    fdCertificates, loanSchemes, pendingGov, shareTerms, shareSums, verifiedNominees, branchRow,
    readiness, policyRevisions, chartImports, migrationBatches, certificates, bankAccounts,
    payoutBatches, withholdingPolicies, openRdInstallments, openRdAllocations, applicability, stagedSyntheticLines,
    savingsSchemes, savingsAccounts, approvedClosurePolicies,
  ] = await Promise.all([
    prisma.nidhiDepositProductVersion.findMany({
      where: {
        ...scope,
        approvedAt: { not: null },
        effectiveTo: { gt: now },
      },
      orderBy: [{ effectiveFrom: 'desc' }, { versionCode: 'asc' }],
      take: 50,
      select: {
        id: true,
        versionCode: true,
        name: true,
        effectiveFrom: true,
        effectiveTo: true,
        terms: true,
        product: { select: { code: true, kind: true } },
      },
    }),
    prisma.nidhiDepositAccount.findMany({
      where: scope,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 150,
      select: {
        id: true,
        accountNumber: true,
        requestKey: true,
        kind: true,
        status: true,
        revision: true,
        returnReason: true,
        openedOn: true,
        maturityDate: true,
        tenureMonths: true,
        contractedAmount: true,
        annualRate: true,
        payoutOption: true,
        paymentModePreference: true,
        maturityInstruction: true,
        workflowRequestId: true,
        makerId: true,
        checkerId: true,
        memberProfileId: true,
        memberProfile: { select: { memberNumber: true, customer: { select: { name: true } } } },
        productVersion: { select: { id: true, versionCode: true, name: true, terms: true, product: { select: { code: true } } } },
        reservations: {
          where: { ...scope, releasedAt: null },
          select: { id: true, reservationType: true, status: true },
          take: 1,
        },
        contributions: {
          where: { ...scope, event: { ...scope, reversal: { is: null } } },
          select: { amount: true },
        },
      },
    }),
    prisma.nidhiMemberProfile.findMany({
      where: { ...scope, membershipStatus: 'approved', customer: { ...scope, status: 'active', deletedAt: null } },
      orderBy: { memberNumber: 'asc' },
      take: 100,
      select: { id: true, memberNumber: true, customer: { select: { name: true, customerCode: true, kycStatus: true } } },
    }),
    prisma.nidhiDepositAccrualCorrection.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        correctionType: true,
        businessDate: true,
        netDelta: true,
        status: true,
        account: { select: { accountNumber: true } },
      },
    }),
    prisma.nidhiDepositSettlement.findMany({
      where: scope,
      orderBy: [{ businessDate: 'desc' }, { id: 'desc' }],
      take: 50,
      select: {
        id: true,
        accountId: true,
        deathClaimId: true,
        liabilityEventId: true,
        settlementType: true,
        status: true,
        businessDate: true,
        requestedDate: true,
        quoteHash: true,
        fundedPrincipal: true,
        grossEarnedInterest: true,
        netPayable: true,
        reviewReason: true,
        account: { select: { accountNumber: true, kind: true } },
      },
    }),
    prisma.nidhiDepositContribution.findMany({
      where: { ...scope, event: { ...scope, reversal: { is: null } } },
      orderBy: [{ valueDate: 'desc' }, { createdAt: 'desc' }],
      take: 50,
      select: {
        id: true,
        accountId: true,
        requestKey: true,
        amount: true,
        valueDate: true,
        eventId: true,
        account: { select: { accountNumber: true, kind: true } },
      },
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
      select: { id: true, versionCode: true },
    }),
    listCustomerPolicyDecisions(actor, [
      'openDeposit', 'acceptDeposit', 'correctFinancialEvent', 'closeDeposit', 'renewDeposit',
      'approveDepositLimits', 'publishDepositProduct', 'payInterest',
    ]),
    listAvailableBankStatementLines(actor),
    !reviewer ? [] : prisma.nidhiDepositLimits.findMany({ where: scope, orderBy: { id: 'desc' }, take: 50 }),
    !reviewer ? [] : prisma.nidhiDepositProductVersion.findMany({
      where: scope, orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }], take: 50,
      include: { product: { select: { code: true, kind: true } } },
    }),
    listStoredFdCertificates(actor.tenantId),
    listApprovedLoanSchemes(actor.tenantId),
    prisma.accountingApproval.findMany({
      where: {
        tenantId: actor.tenantId,
        entityType: { in: ['nidhi_deposit_product_retire', 'nidhi_loan_scheme', 'nidhi_loan_scheme_retire', 'nidhi_rd_reschedule'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: { id: true, entityType: true, entityId: true, status: true, reviewNote: true },
    }),
    prisma.nidhiShareTerms.findFirst({
      where: { ...scope, approvedAt: { not: null }, checkerId: { not: null } },
      orderBy: [{ revisionNumber: 'desc' }, { approvedAt: 'desc' }],
      select: { minimumFdShares: true, minimumRdShares: true, minimumSavingsShares: true },
    }),
    prisma.nidhiShareTransaction.groupBy({
      by: ['memberProfileId'],
      where: { ...scope, event: { reversal: { is: null } } },
      _sum: { shareCount: true },
    }),
    prisma.nidhiMemberNominee.groupBy({
      by: ['memberProfileId'],
      where: {
        ...scope,
        verifiedAt: { not: null },
        status: { notIn: ['SUPERSEDED', 'RETURNED', 'REJECTED'] },
        scopeType: 'MEMBER',
      },
      _count: { id: true },
    }),
    prisma.branch.findFirst({
      where: { tenantId: actor.tenantId, id: actor.branchId },
      select: { name: true, code: true },
    }),
    getDepositReadiness(actor, businessDate),
    !reviewer ? [] : prisma.nidhiDepositPolicyRevision.findMany({
      where: tenantScope,
      orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }],
      take: 25,
    }),
    !reviewer ? [] : prisma.nidhiDepositChartImport.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 15,
      include: { rows: { orderBy: [{ rowIndex: 'asc' }, { tenureMonths: 'asc' }] } },
    }),
    !reviewer ? [] : prisma.nidhiDepositMigrationBatch.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 15,
    }),
    prisma.nidhiDepositCertificate.findMany({
      where: scope,
      orderBy: [{ issuedAt: 'desc' }],
      take: 100,
    }),
    prisma.bankAccount.findMany({
      where: { ...scope, isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, bankName: true, accountNo: true },
    }),
    prisma.nidhiPayoutBatch.findMany({
      where: { ...scope, payoutType: 'PERIODIC_INTEREST' },
      orderBy: { createdAt: 'desc' },
      take: 25,
      include: {
        attempts: {
          orderBy: { attemptNo: 'asc' },
          select: { id: true, obligationId: true, status: true, grossAmount: true, taxAmount: true, netAmount: true },
        },
      },
    }),
    prisma.nidhiWithholdingPolicy.findMany({
      where: { ...tenantScope, approvedAt: { not: null } },
      orderBy: { appliesFrom: 'desc' },
      take: 10,
      select: { id: true, policyCode: true, residencyType: true, ratePct: true, thresholdAmount: true, appliesFrom: true, appliesUntil: true },
    }),
    prisma.nidhiDepositInstallment.findMany({
      where: { ...scope, dueDate: { lte: businessDateUtc }, account: { ...scope, status: 'active', kind: 'RD' } },
      select: { id: true, accountId: true, dueDate: true, amount: true },
      take: 500,
    }),
    prisma.nidhiDepositAllocation.groupBy({
      by: ['installmentId'],
      where: { ...scope, contribution: { ...scope, event: { ...scope, reversal: { is: null } } } },
      _sum: { amount: true },
    }),
    prisma.nidhiCompanyApplicabilityProfile.findFirst({
      where: { ...tenantScope, approvedAt: { not: null } },
      orderBy: { revision: 'desc' },
      select: { externalDepositRateCapPct: true, auditedPaidUpCapital: true, auditedFreeReserves: true, accumulatedLosses: true, intangibleAssets: true },
    }),
    prisma.bankStatementLine.findMany({
      where: {
        status: 'staged',
        matchedJournalLineId: null,
        nidhiEvent: { is: null },
        reference: { startsWith: 'fd-fund-' },
        statement: {
          status: 'staged',
          fileFormat: 'nidhi_synthetic_csv',
          bankAccount: { ...scope, isActive: true },
        },
      },
      orderBy: [{ postingDate: 'desc' }, { id: 'desc' }],
      take: 30,
      select: {
        id: true,
        postingDate: true,
        valueDate: true,
        reference: true,
        description: true,
        debit: true,
        credit: true,
        statement: { select: { bankAccount: { select: { bankName: true, accountNo: true } } } },
      },
    }),
    listSavingsSchemeRevisions(actor.tenantId, actor.branchId),
    listSavingsAccounts(actor.tenantId, actor.branchId),
    prisma.nidhiClosurePolicyRevision.findMany({
      where: { ...scope, approvedAt: { not: null }, status: { in: ['ACTIVE', 'SCHEDULED_FUTURE'] }, effectiveTo: { gt: businessDateUtc } },
      orderBy: [{ effectiveFrom: 'desc' }, { revisionNumber: 'desc' }], take: 100,
    }),
  ]);
  const bookedBeneficiaryTaxes = reviewer && deathClaims.claims.length ? await prisma.nidhiTaxEventLedger.findMany({
    where: { ...scope, claimSettlementId: { in: settlements.filter(row => row.deathClaimId).map(row => row.id) },
      sourceEventType: 'CLAIM_BENEFICIARY', eventStatus: 'BOOKED', parentTaxableEventId: null },
    select: { claimSettlementId: true, memberProfileId: true, taxDeducted: true, financialEventId: true },
  }) : [];
  const stagedBankLines = stagedSyntheticLines.map((line) => {
    const acct = line.statement.bankAccount.accountNo;
    const maskedAcct = acct.length > 4 ? `****${acct.slice(-4)}` : acct;
    return {
      id: line.id,
      postingDate: line.postingDate.toISOString().slice(0, 10),
      valueDate: line.valueDate?.toISOString().slice(0, 10) ?? null,
      reference: line.reference ?? '',
      description: line.description ?? '',
      direction: line.credit.gt(0) ? ('CREDIT' as const) : ('DEBIT' as const),
      amount: line.credit.gt(0) ? line.credit.toFixed(2) : line.debit.toFixed(2),
      bankLabel: `${line.statement.bankAccount.bankName} ${maskedAcct}`.trim(),
    };
  });
  const shareMap = new Map(shareSums.map((s) => [s.memberProfileId, s._sum.shareCount ?? 0]));
  const nomineeMap = new Map(verifiedNominees.map((n) => [n.memberProfileId, n._count.id]));
  const minFdShares = shareTerms?.minimumFdShares ?? 10;
  const minRdShares = shareTerms?.minimumRdShares ?? 1;
  const minSavShares = shareTerms?.minimumSavingsShares ?? 1;
  const retiredDepositVersionIds = new Set(
    pendingGov.filter((g) => g.entityType === 'nidhi_deposit_product_retire' && g.status === 'approved').map((g) => g.entityId),
  );

  const activeFds = accounts.filter((a) => a.kind === 'FD' && a.status === 'active').length;
  const activeRds = accounts.filter((a) => a.kind === 'RD' && a.status === 'active').length;
  const activeFdPrincipal = accounts
    .filter((a) => a.kind === 'FD' && a.status === 'active')
    .reduce((sum, a) => sum.plus(a.contributions.reduce((s, c) => s.plus(c.amount), new DepositDecimal(0))), new DepositDecimal(0));
  const activeRdPrincipal = accounts
    .filter((a) => a.kind === 'RD' && a.status === 'active')
    .reduce((sum, a) => sum.plus(a.contributions.reduce((s, c) => s.plus(c.amount), new DepositDecimal(0))), new DepositDecimal(0));
  const totalPostedPrincipal = activeFdPrincipal.plus(activeRdPrincipal);
  const activePolicyRev = policyRevisions.find((r) => r.status === 'ACTIVE') ?? null;
  const currentLimit = activePolicyVersion
    ? limits.find((l) => l.policyVersionId === activePolicyVersion.id && l.approvedAt)
    : undefined;
  const companyDepositCap = activePolicyRev
    ? activePolicyRev.maximumDepositLiability.toFixed(2)
    : currentLimit
      ? currentLimit.maximumDepositLiability.toFixed(2)
      : null;

  const allocMap = new Map(openRdAllocations.map((a) => [a.installmentId, new DepositDecimal(a._sum.amount ?? 0)]));
  const rdDuesToday = openRdInstallments.filter((inst) => {
    const paid = allocMap.get(inst.id) ?? new DepositDecimal(0);
    return paid.lt(inst.amount);
  }).length;
  const applicationsAwaitingReview = accounts.filter((a) => a.status === 'approval_pending').length;
  const maturingNext30d = accounts.filter(
    (a) => a.status === 'active' && a.maturityDate >= businessDateUtc && a.maturityDate <= dueSoonEnd,
  ).length;

  return {
    deathClaims,
    claimTaxReallocationEnabled: Boolean(reviewer) && await claimTaxReallocationEnabled(prisma, actor.tenantId),
    legacyTaxReviewEnabled: Boolean(reviewer) && await legacyTaxReviewEnabled(prisma, actor.tenantId),
    summary: {
      activeFds,
      activeRds,
      activeFdPrincipal: activeFdPrincipal.toFixed(2),
      activeRdPrincipal: activeRdPrincipal.toFixed(2),
      totalPostedPrincipal: totalPostedPrincipal.toFixed(2),
      companyDepositCap,
      availableHeadroom: companyDepositCap
        ? DepositDecimal.max(0, new DepositDecimal(companyDepositCap).minus(totalPostedPrincipal)).toFixed(2)
        : null,
      approvedProducts: products.filter((p) => !retiredDepositVersionIds.has(p.id) && p.effectiveFrom <= businessDateUtc).length,
      pendingSettlements: settlements.filter((s) => s.status === 'REVIEW_REQUIRED' || s.status === 'PENDING' || s.status === 'PAYMENT_PENDING').length,
      applicationsAwaitingReview,
      rdDuesToday,
      maturingNext30d,
    },
    readiness,
    activePolicyVersionCode: activePolicyVersion?.versionCode ?? null,
    externalRateCapPct: applicability?.externalDepositRateCapPct?.toFixed(2) ?? null,
    products: products
      .filter((p) => !retiredDepositVersionIds.has(p.id) && p.effectiveFrom <= businessDateUtc && p.effectiveTo > businessDateUtc)
      .map((p) => {
        const parsed = depositTerms.safeParse(p.terms);
        return {
          versionId: p.id,
          productCode: p.product.code,
          name: p.name ?? p.product.code,
          kind: p.product.kind,
          versionCode: p.versionCode,
          effectiveFrom: p.effectiveFrom.toISOString().slice(0, 10),
          effectiveTo: p.effectiveTo.toISOString().slice(0, 10),
          calculation: parsed.success ? parsed.data.calculation : '-',
          payoutFrequency: parsed.success ? parsed.data.payoutFrequency : '-',
          minimumMonths: parsed.success ? parsed.data.minimumMonths : 12,
          maximumMonths: parsed.success ? parsed.data.maximumMonths : 60,
          allowedTenures: parsed.success ? parsed.data.allowedTenures ?? null : null,
          minimumAmount: parsed.success ? parsed.data.minimumAmount : '1000.00',
          maximumAmount: parsed.success ? parsed.data.maximumAmount : '500000.00',
          rateBands: parsed.success ? parsed.data.rateBands : [],
          disclosureVersionRef: parsed.success ? (parsed.data.disclosureVersionRef ?? null) : null,
        };
      }),
    limits: limits.map((limit) => ({
      id: limit.id, policyVersionId: limit.policyVersionId,
      minimumFdMonths: limit.minimumFdMonths, minimumRdMonths: limit.minimumRdMonths,
      maximumMonths: limit.maximumMonths, maximumRate: limit.maximumRate.toFixed(6),
      maximumDepositLiability: limit.maximumDepositLiability.toFixed(2),
      evidenceHash: limit.evidenceHash, approved: Boolean(limit.approvedAt),
    })),
    policyRevisions: policyRevisions.map((r) => ({
      id: r.id,
      policyVersionId: r.policyVersionId,
      revisionNumber: r.revisionNumber,
      status: r.status,
      effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: r.effectiveTo.toISOString().slice(0, 10),
      minimumFdMonths: r.minimumFdMonths,
      minimumRdMonths: r.minimumRdMonths,
      maximumMonths: r.maximumMonths,
      maximumRate: r.maximumRate.toFixed(6),
      maximumDepositLiability: r.maximumDepositLiability.toFixed(2),
      branchAllocations: Array.isArray(r.branchAllocations) ? r.branchAllocations : [],
      notes: r.notes,
      returnReason: r.returnReason,
      evidenceHash: r.evidenceHash,
      workflowRequestId: r.workflowRequestId,
      makerId: r.makerId,
      checkerId: r.checkerId,
      approvedAt: r.approvedAt?.toISOString() ?? null,
    })),
    productVersions: productVersions.map((version) => {
      const parsed = depositTerms.parse(version.terms);
      return {
        id: version.id,
        code: version.product.code,
        name: version.name ?? version.product.code,
        description: version.description,
        kind: version.product.kind,
        versionCode: version.versionCode,
        status: retiredDepositVersionIds.has(version.id)
          ? 'RETIRED'
          : version.approvedAt
            ? (version.effectiveFrom > businessDateUtc ? 'APPROVED_FUTURE' : version.effectiveTo <= businessDateUtc ? 'EXPIRED' : 'APPROVED')
            : version.status,
        revisionNumber: version.revisionNumber,
        supersedesVersionId: version.supersedesVersionId,
        policyRevisionId: version.policyRevisionId,
        workflowRequestId: version.workflowRequestId,
        returnReason: version.returnReason,
        effectiveFrom: version.effectiveFrom.toISOString().slice(0, 10),
        effectiveTo: version.effectiveTo.toISOString().slice(0, 10),
        evidenceHash: version.evidenceHash,
        approved: Boolean(version.approvedAt),
        makerId: version.makerId,
        checkerId: version.checkerId,
        terms: parsed,
        rateBands: parsed.rateBands,
      };
    }),
    approvedMembers: approvedMembers.map((m) => ({
      id: m.id,
      memberNumber: m.memberNumber,
      name: m.customer.name,
      customerCode: m.customer.customerCode,
      kycVerified: m.customer.kycStatus === 'verified',
      netShareCount: shareMap.get(m.id) ?? 0,
      verifiedNomineesCount: nomineeMap.get(m.id) ?? 0,
      minimumFdShares: minFdShares,
      minimumRdShares: minRdShares,
      minimumSavingsShares: minSavShares,
      branchName: branchRow?.name ?? actor.branchId,
    })),
    accounts: accounts.map((a) => ({
      id: a.id,
      fundingReference: a.kind === 'FD' ? fixedDepositFundingReference(a.id) : null,
      accountNumber: a.accountNumber,
      requestKey: a.requestKey,
      kind: a.kind,
      status: a.status,
      revision: a.revision,
      returnReason: a.returnReason,
      responsibleRole: a.status === 'approval_pending' || a.status === 'funding_pending' ? 'CHECKER' as const : 'COMPLETED' as const,
      memberId: a.memberProfileId,
      memberNumber: a.memberProfile.memberNumber,
      memberName: a.memberProfile.customer.name,
      productCode: a.productVersion.product.code,
      productName: a.productVersion.name ?? a.productVersion.product.code,
      versionCode: a.productVersion.versionCode,
      isV2: (a.productVersion.terms as { calculation?: string } | null)?.calculation === 'DEPOSIT_V2',
      withholdingPolicyId: (a.productVersion.terms as { taxPolicyRef?: string } | null)?.taxPolicyRef ?? null,
      openedOn: a.openedOn.toISOString().slice(0, 10),
      maturityDate: a.maturityDate.toISOString().slice(0, 10),
      tenureMonths: a.tenureMonths,
      contractedAmount: a.contractedAmount.toFixed(2),
      postedPrincipal: a.contributions.reduce((s, c) => s.plus(c.amount), new DepositDecimal(0)).toFixed(2),
      annualRate: a.annualRate.toFixed(2),
      payoutOption: a.payoutOption,
      paymentModePreference: a.paymentModePreference,
      maturityInstruction: a.maturityInstruction,
      workflowRequestId: a.workflowRequestId,
      makerId: a.makerId,
      checkerId: a.checkerId,
      encumbered: a.reservations.length > 0,
    })),
    chartImports: chartImports.map((c) => ({
      id: c.id,
      kind: c.kind,
      fileName: c.fileName,
      sheetName: c.sheetName,
      fileHash: c.fileHash,
      status: c.status,
      totalRows: c.totalRows,
      matchedRows: c.matchedRows,
      varianceRows: c.varianceRows,
      exceptionCount: c.exceptionCount,
      exceptions: Array.isArray(c.exceptionsJson) ? c.exceptionsJson : [],
      reconciliationNotes: c.reconciliationNotes,
      createdAt: c.createdAt.toISOString(),
      rows: c.rows.map((r) => ({
        id: r.id,
        rowIndex: r.rowIndex,
        sourceCell: r.sourceCell,
        monthlyAmount: r.monthlyAmount.toFixed(2),
        tenureMonths: r.tenureMonths,
        annualRate: r.annualRate.toFixed(2),
        chartMaturityAmount: r.chartMaturityAmount.toFixed(2),
        engineMaturityAmount: r.engineMaturityAmount.toFixed(2),
        varianceAmount: r.varianceAmount.toFixed(2),
        status: r.status,
        note: r.note,
      })),
    })),
    migrationBatches: migrationBatches.map((m) => ({
      id: m.id,
      batchRef: m.batchRef,
      fileHash: m.fileHash,
      status: m.status,
      totalRows: m.totalRows,
      matchedRows: m.matchedRows,
      quarantinedRows: m.quarantinedRows,
      exceptions: Array.isArray(m.exceptionsJson) ? m.exceptionsJson : [],
      createdAt: m.createdAt.toISOString(),
      approvedAt: m.approvedAt?.toISOString() ?? null,
    })),
    certificates: certificates.map((c) => ({
      id: c.id,
      accountId: c.accountId,
      kind: c.kind,
      serialNumber: c.serialNumber,
      versionNo: c.versionNo,
      status: c.status,
      reprintCount: c.reprintCount,
      renderedBytesChecksum: c.renderedBytesChecksum,
      issuedAt: c.issuedAt.toISOString(),
      snapshot: c.snapshotJson,
    })),
    bankAccounts,
    payoutBatches: payoutBatches.map((b) => ({
      id: b.id,
      batchKey: b.batchKey,
      businessDate: b.businessDate.toISOString().slice(0, 10),
      status: b.status,
      payloadHash: b.payloadHash,
      itemCount: b.itemCount,
      totalGross: b.totalGross.toFixed(2),
      totalTax: b.totalTax.toFixed(2),
      totalNet: b.totalNet.toFixed(2),
      attempts: b.attempts.map((att) => ({
        id: att.id,
        status: att.status,
        grossAmount: att.grossAmount.toFixed(2),
        taxAmount: att.taxAmount.toFixed(2),
        netAmount: att.netAmount.toFixed(2),
      })),
    })),
    withholdingPolicies: withholdingPolicies.map((w) => ({
      id: w.id,
      policyCode: w.policyCode,
      residencyType: w.residencyType,
      ratePct: w.ratePct.toFixed(2),
      thresholdAmount: w.thresholdAmount.toFixed(2),
      appliesFrom: w.appliesFrom.toISOString().slice(0, 10),
      appliesUntil: w.appliesUntil.toISOString().slice(0, 10),
    })),
    corrections: corrections.map((c) => ({
      id: c.id,
      accountNumber: c.account.accountNumber,
      correctionType: c.correctionType,
      businessDate: c.businessDate.toISOString().slice(0, 10),
      netDelta: c.netDelta.toFixed(2),
      status: c.status,
    })),
    activePolicyVersionId: activePolicyVersion?.id ?? null,
    policyDecisions,
    bankLines: [...stagedBankLines, ...bankLines],
    contributions: contributions.map((c) => ({
      id: c.id,
      accountId: c.accountId,
      accountNumber: c.account.accountNumber,
      kind: c.account.kind,
      requestKey: c.requestKey,
      amount: c.amount.toFixed(2),
      valueDate: c.valueDate.toISOString().slice(0, 10),
      eventId: c.eventId,
    })),
    settlements: settlements.map((s) => ({
      payoutReference: !s.deathClaimId && s.status === 'PAYMENT_PENDING' ? settlementPayoutReference(s.id) : null,
      id: s.id,
      deathClaimId: s.deathClaimId ?? deathClaims.claims.find(claim => claim.status === 'APPROVED' &&
        claim.accountId === s.accountId && claim.postMaturity?.settlementId === s.id)?.id ?? null,
      accountId: s.accountId,
      accountNumber: s.account.accountNumber,
      kind: s.account.kind,
      settlementType: s.settlementType,
      status: s.status,
      businessDate: s.businessDate.toISOString().slice(0, 10),
      requestedDate: s.requestedDate.toISOString().slice(0, 10),
      quoteHash: s.quoteHash,
      fundedPrincipal: s.fundedPrincipal.toFixed(2),
      grossEarnedInterest: s.grossEarnedInterest.toFixed(2),
      netPayable: s.netPayable.toFixed(2),
      beneficiaryTaxes: deathClaims.claims.find(claim => claim.id === s.deathClaimId)?.resolvedEntitlement?.payees.flatMap(payee => {
        const tax = bookedBeneficiaryTaxes.find(entry => entry.claimSettlementId === s.id &&
          entry.financialEventId === s.liabilityEventId && entry.memberProfileId === payee.memberId);
        return tax ? [{ memberId: payee.memberId, bankReference: payee.bankReference, gross: payee.amount,
          tax: tax.taxDeducted.toFixed(2), net: new DepositDecimal(payee.amount).minus(tax.taxDeducted).toFixed(2) }] : [];
      }) ?? [],
      reviewReason: s.reviewReason,
    })),
    retiredDepositVersionIds: [...retiredDepositVersionIds],
    fdCertificates,
    loanSchemes,
    savingsSchemes,
    savingsAccounts,
    approvedClosurePolicies: approvedClosurePolicies.flatMap(row => {
      const regular = z.array(z.object({ fromMonths: z.number().int(), toMonths: z.number().int(), annualRate: depositRate }))
        .safeParse(row.elapsedRateScheduleJson);
      const chart = closureChartDraftSchema.safeParse(row.proposalChartJson);
      if (!regular.success || (row.proposalChartJson && !chart.success) || !row.checkerId || row.checkerId === row.makerId) return [];
      return [{ id: row.id, kind: row.depositKind, policyCode: row.policyCode, revision: row.revisionNumber,
        effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10), effectiveTo: row.effectiveTo.toISOString().slice(0, 10),
        minLockInMonths: row.minLockInMonths, noInterestBeforeMonths: row.noInterestBeforeMonths, penaltyRateReductionPct: row.penaltyRateReductionPct.toFixed(6),
        evidenceHash: row.evidenceHash, elapsedRates: regular.data, chart: chart.data ?? null }];
    }),
    pendingGovernance: pendingGov.filter((g) => g.status === 'pending'),
  };
}

export async function quoteNidhiCustomerDeposit(
  actor: DepositScopeActor,
  input: { productCode: string; openedOn: string; tenureMonths: number; amount: string },
) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const opened = depositCalendarDay(input.openedOn);
  const version = await prisma.nidhiDepositProductVersion.findFirst({
    where: {
      ...scope,
      product: { ...scope, code: input.productCode },
      checkerId: { not: null },
      approvedAt: { lte: new Date() },
      effectiveFrom: { lte: opened },
      effectiveTo: { gt: opened },
    },
    include: { product: true },
  });
  if (!version) throw new Error('NIDHI_DEPOSIT_APPROVED_PRODUCT_REQUIRED');
  const retired = await prisma.accountingApproval.findFirst({
    where: {
      tenantId: actor.tenantId,
      entityType: 'nidhi_deposit_product_retire',
      entityId: version.id,
      status: 'approved',
    },
    select: { id: true },
  });
  if (retired) throw new Error('NIDHI_PRODUCT_RETIRED');
  const terms = depositTerms.parse(version.terms);
  if (terms.calculation === 'DEPOSIT_V2') {
    const resolved = await quoteNidhiDeposit(actor, input.productCode, {
      openedOn: input.openedOn, tenureMonths: input.tenureMonths, amount: input.amount,
    });
    if (resolved.versionId !== version.id) throw new Error('NIDHI_DEPOSIT_REQUOTE');
    return { productCode: version.product.code, name: version.name ?? version.product.code,
      kind: resolved.kind, versionId: resolved.versionId, versionCode: resolved.versionCode,
      payoutFrequency: resolved.terms.payoutFrequency, calculation: resolved.terms.calculation,
      grossMaturityPayout: resolved.quote.calculation === 'DEPOSIT_V2'
        ? resolved.quote.scheduledMaturityGrossAssumingPriorPayoutsSettled : null,
      expiresAt: resolved.expiresAt, quoteHash: resolved.quoteHash, quoteOnlyDisclaimer: true as const, quote: resolved.quote };
  }
  const quote = calculateDepositPreview(terms, {
    openedOn: input.openedOn,
    tenureMonths: input.tenureMonths,
    amount: input.amount,
  });
  return {
    productCode: version.product.code,
    name: version.name ?? version.product.code,
    kind: version.product.kind,
    versionId: version.id,
    versionCode: version.versionCode,
    payoutFrequency: terms.payoutFrequency,
    calculation: terms.calculation,
    grossMaturityPayout: new DepositDecimal(quote.plannedPrincipal)
      .plus(terms.payoutFrequency === 'MATURITY' ? quote.grossInterest : 0).toFixed(2),
    expiresAt: `${input.openedOn}T23:59:59.999Z`,
    quoteHash: depositQuoteHash(version.id, quote),
    quoteOnlyDisclaimer: true as const,
    quote,
  };
}
