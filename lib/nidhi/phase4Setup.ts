import { formatBusinessDate } from '@/lib/businessTime';
import prisma from '@/lib/db';
import { NIDHI_APP_TYPE } from './edition';
import { getDepositReadiness } from './deposits/policyRevisions';
import { listApprovedLoanSchemes, listAllLoanSchemeRevisions } from './loanSchemes';
import { listCollateralCustodyRecords } from './collateralCustody';
import { getPhase1SetupOverview } from './phase1Setup';
import { getPhase2SetupOverview } from './phase2Setup';
import { getPhase3SetupOverview } from './phase3Setup';
import type { NidhiPolicyActor } from './policyStore';
import type { ProductReadinessAssessment } from './phase4Calculators';
import {
  listSavingsSchemeRevisions,
  listSavingsAccounts,
  saveSavingsSchemeDraft,
  submitSavingsSchemeVersion,
  reviewSavingsSchemeVersion,
} from './deposits/savingsAccount';
import {
  saveCanonicalLoanSchemeDraft,
  reviewCanonicalLoanScheme,
} from './loanSchemes';
import { resolveNidhiAuthorityRole } from './authority';

export async function getPhase4SetupOverview(
  actor: NidhiPolicyActor,
  businessDateInput?: string,
  branchIdInput?: string,
) {
  const businessDateIso =
    businessDateInput && /^\d{4}-\d{2}-\d{2}$/.test(businessDateInput)
      ? businessDateInput
      : formatBusinessDate(new Date());
  const branchId = branchIdInput?.trim() || actor.branchId;
  const branchActor: NidhiPolicyActor = { ...actor, branchId };
  const bDate = new Date(`${businessDateIso}T00:00:00.000Z`);

  const [
    phase1,
    phase2,
    phase3,
    depositReadiness,
    depositProducts,
    depositAccounts,
    savingsSchemes,
    savingsAccounts,
    lendingTerms,
    loanSchemes,
    legacyLoans,
    custodyRecords,
    collateralValuations,
  ] = await Promise.all([
    getPhase1SetupOverview(branchActor, businessDateIso),
    getPhase2SetupOverview(branchActor, businessDateIso, branchId),
    getPhase3SetupOverview(branchActor, businessDateIso, branchId),
    getDepositReadiness(branchActor, businessDateIso),
    prisma.nidhiDepositProductVersion.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId },
      include: { product: true },
      orderBy: [{ effectiveFrom: 'desc' }, { revisionNumber: 'desc' }],
    }),
    prisma.nidhiDepositAccount.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId },
      select: { id: true, kind: true, status: true, contractedAmount: true },
    }),
    listSavingsSchemeRevisions(actor.tenantId, branchId),
    listSavingsAccounts(actor.tenantId, branchId),
    prisma.nidhiLendingPolicyTerms.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        approvedAt: { not: null },
      },
      orderBy: { approvedAt: 'desc' },
    }),
    listAllLoanSchemeRevisions(actor.tenantId, branchId),
    prisma.loan.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId },
      select: { id: true, status: true, principal: true },
    }),
    listCollateralCustodyRecords(actor.tenantId, branchActor),
    prisma.nidhiCollateralValuation.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId, status: 'ACTIVE' },
      orderBy: { valuationDate: 'desc' },
    }),
  ]);

  const fdVersions = depositProducts.filter((v) => v.product.kind === 'FD');
  const rdVersions = depositProducts.filter((v) => v.product.kind === 'RD');

  const activeFdVersions = fdVersions.filter(
    (v) => v.approvedAt && v.effectiveFrom <= bDate && v.effectiveTo > bDate,
  );
  const futureFdVersions = fdVersions.filter(
    (v) => v.approvedAt && v.effectiveFrom > bDate,
  );
  const activeRdVersions = rdVersions.filter(
    (v) => v.approvedAt && v.effectiveFrom <= bDate && v.effectiveTo > bDate,
  );
  const futureRdVersions = rdVersions.filter(
    (v) => v.approvedAt && v.effectiveFrom > bDate,
  );

  const activeSavingsSchemes = savingsSchemes.filter(
    (s) =>
      s.enabled &&
      s.approvedAt &&
      !s.retiredAt &&
      s.status !== 'RETIRED' &&
      new Date(s.effectiveFrom) <= bDate &&
      new Date(s.effectiveTo) > bDate,
  );
  const futureSavingsSchemes = savingsSchemes.filter(
    (s) => s.enabled && s.approvedAt && new Date(s.effectiveFrom) > bDate,
  );
  const explicitNotApplicableSavings = savingsSchemes.find((s) => !s.enabled && s.approvedAt && s.notApplicableReason);

  const activeLoanSchemes = loanSchemes.filter(
    (s) =>
      s.approvedAt &&
      !s.retiredAt &&
      s.status !== 'RETIRED' &&
      new Date(s.effectiveFrom) <= bDate &&
      new Date(s.effectiveTo) > bDate,
  );
  const futureLoanSchemes = loanSchemes.filter(
    (s) => s.approvedAt && !s.retiredAt && new Date(s.effectiveFrom) > bDate,
  );

  const fdBlockers = depositReadiness.assessments.productAvailability.fdBlockingReasons.map((code) => ({
    code,
    reason: code,
    ownerRole: 'FINANCE',
    route: '/nidhi/app/deposits?tab=schemes',
  }));
  const rdBlockers = depositReadiness.assessments.productAvailability.rdBlockingReasons.map((code) => ({
    code,
    reason: code,
    ownerRole: 'FINANCE',
    route: '/nidhi/app/deposits?tab=schemes',
  }));

  const savingsBlockers: ProductReadinessAssessment['blockers'] = [];
  if (explicitNotApplicableSavings) {
    savingsBlockers.push({
      code: 'SAVINGS_NOT_APPLICABLE',
      reason: explicitNotApplicableSavings.notApplicableReason ?? 'Explicitly marked not applicable',
      ownerRole: 'COMPLIANCE',
      route: '/nidhi/app/deposits?tab=savings',
    });
  } else {
    if (!depositReadiness.assessments.statutoryCompliance.ready) {
      savingsBlockers.push({
        code: 'STATUTORY_COMPLIANCE_INCOMPLETE',
        reason: 'Phase 1-3 statutory, Rule 14, or limits prerequisites incomplete',
        ownerRole: 'FINANCE',
        route: '/nidhi/app/company/setup?phase=1',
      });
    }
    if (activeSavingsSchemes.length === 0) {
      savingsBlockers.push({
        code: 'SAVINGS_SCHEME_MISSING',
        reason: 'No approved active savings scheme version for business date',
        ownerRole: 'MAKER',
        route: '/nidhi/app/deposits?tab=savings',
      });
    }
  }

  const lendingBlockers: ProductReadinessAssessment['blockers'] = [];
  if (lendingTerms.length === 0) {
    lendingBlockers.push({
      code: 'LENDING_TERMS_MISSING',
      reason: 'Approved Nidhi lending terms missing for branch and business date',
      ownerRole: 'COMPLIANCE',
      route: '/nidhi/app/lending?tab=schemes',
    });
  }
  if (activeLoanSchemes.length === 0) {
    lendingBlockers.push({
      code: 'LOAN_SCHEME_MISSING',
      reason: 'No approved active secured loan scheme version for business date',
      ownerRole: 'MAKER',
      route: '/nidhi/app/lending?tab=schemes',
    });
  }
  if (!phase2.readiness.section06BankChannelReady) {
    lendingBlockers.push({
      code: 'BANK_SETTLEMENT_NOT_READY',
      reason: 'Bank account or accounting period not ready for loan disbursement/collections',
      ownerRole: 'FINANCE',
      route: '/nidhi/app/company/setup?phase=2',
    });
  }

  const fdAccounts = depositAccounts.filter((a) => a.kind === 'FD');
  const rdAccounts = depositAccounts.filter((a) => a.kind === 'RD');

  const products: ProductReadinessAssessment[] = [
    {
      product: 'FD',
      enabled: true,
      publicationReady: depositReadiness.assessments.statutoryCompliance.ready,
      originationReady: depositReadiness.fdReady,
      servicingReady: fdAccounts.length > 0 || depositReadiness.assessments.sandboxConfiguration.ready,
      activeVersionCount: activeFdVersions.length,
      scheduledFutureCount: futureFdVersions.length,
      activeAccountCount: fdAccounts.filter((a) => a.status === 'active').length,
      blockers: fdBlockers,
      productionFinancialExecution: false,
    },
    {
      product: 'RD',
      enabled: true,
      publicationReady: depositReadiness.assessments.statutoryCompliance.ready,
      originationReady: depositReadiness.rdReady,
      servicingReady: rdAccounts.length > 0 || depositReadiness.assessments.sandboxConfiguration.ready,
      activeVersionCount: activeRdVersions.length,
      scheduledFutureCount: futureRdVersions.length,
      activeAccountCount: rdAccounts.filter((a) => a.status === 'active').length,
      blockers: rdBlockers,
      productionFinancialExecution: false,
    },
    {
      product: 'SAVINGS',
      enabled: !explicitNotApplicableSavings,
      publicationReady: !explicitNotApplicableSavings && depositReadiness.assessments.statutoryCompliance.ready,
      originationReady: !explicitNotApplicableSavings && savingsBlockers.length === 0,
      servicingReady: savingsAccounts.length > 0 || savingsBlockers.length === 0,
      activeVersionCount: activeSavingsSchemes.length,
      scheduledFutureCount: futureSavingsSchemes.length,
      activeAccountCount: savingsAccounts.filter((a) => a.status === 'ACTIVE').length,
      blockers: savingsBlockers,
      productionFinancialExecution: false,
    },
    {
      product: 'LENDING',
      enabled: true,
      publicationReady: lendingTerms.length > 0 && phase1.readiness.overallReadiness === 'READY_FOR_NEXT_PHASE',
      originationReady: lendingBlockers.length === 0,
      servicingReady: legacyLoans.length > 0 || lendingTerms.length > 0,
      activeVersionCount: activeLoanSchemes.length,
      scheduledFutureCount: futureLoanSchemes.length,
      activeAccountCount: legacyLoans.filter((l) => l.status === 'active').length,
      blockers: lendingBlockers,
      productionFinancialExecution: false,
    },
  ];

  const schemeCatalogue = [
    ...depositProducts.map((v) => ({
      id: v.id,
      product: v.product.kind as 'FD' | 'RD',
      schemeCode: v.product.code,
      name: v.name ?? v.product.code,
      revisionNumber: v.revisionNumber,
      status: v.approvedAt ? (v.effectiveFrom > bDate ? 'SCHEDULED' : v.effectiveTo <= bDate ? 'EXPIRED' : 'ACTIVE') : 'DRAFT',
      effectiveFrom: v.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: v.effectiveTo.toISOString().slice(0, 10),
      branchId: v.branchId,
      route: `/nidhi/app/deposits?tab=schemes&sub=catalogue&kind=${v.product.kind}`,
    })),
    ...savingsSchemes.map((s) => ({
      id: s.id,
      product: 'SAVINGS' as const,
      schemeCode: s.schemeCode,
      name: s.name,
      revisionNumber: s.revisionNumber,
      status: s.status,
      effectiveFrom: s.effectiveFrom,
      effectiveTo: s.effectiveTo,
      branchId: s.branchId,
      route: '/nidhi/app/deposits?tab=savings',
    })),
    ...loanSchemes.map((l) => ({
      id: l.id,
      product: 'LENDING' as const,
      schemeCode: l.schemeCode,
      name: l.name,
      revisionNumber: l.revisionNumber,
      status: l.status,
      effectiveFrom: l.effectiveFrom,
      effectiveTo: l.effectiveTo,
      branchId: l.branchId,
      route: '/nidhi/app/lending?tab=schemes',
    })),
  ];

  return {
    businessDate: businessDateIso,
    branchId,
    sandboxOnly: true as const,
    productionFinancialExecution: false as const,
    upstreamSummary: {
      phase1Ready: phase1.readiness.overallReadiness === 'READY_FOR_NEXT_PHASE',
      phase2Ready: phase2.readiness.section06BankChannelReady,
      phase3Ready: phase3.readiness.overallReadiness !== 'HELD',
      depositConfigReady: depositReadiness.assessments.sandboxConfiguration.ready,
      statutoryReady: depositReadiness.assessments.statutoryCompliance.ready,
    },
    products,
    schemeCatalogue,
    counts: {
      fdAccounts: fdAccounts.length,
      rdAccounts: rdAccounts.length,
      savingsAccounts: savingsAccounts.length,
      loans: legacyLoans.length,
      collateralCustody: custodyRecords.length,
      collateralValuations: collateralValuations.length,
    },
    phase5Manifest: {
      generatedAt: new Date().toISOString(),
      businessDate: businessDateIso,
      branchId,
      productionFinancialExecution: false as const,
      enabledProducts: products.filter((p) => p.enabled).map((p) => p.product),
      readyForSandboxOrigination: products.filter((p) => p.originationReady).map((p) => p.product),
      openBlockers: products.flatMap((p) => p.blockers.map((b) => ({ product: p.product, ...b }))),
    },
  };
}

export async function dispatchPhase4Action(actor: NidhiPolicyActor, body: Record<string, unknown>) {
  const action = String(body.action ?? '').trim();
  const authority = await resolveNidhiAuthorityRole(actor);
  const makerActions = new Set(['saveSavingsSchemeDraft', 'submitSavingsSchemeVersion', 'saveCanonicalLoanSchemeDraft', 'submitCanonicalLoanScheme']);
  const checkerActions = new Set(['reviewSavingsSchemeVersion', 'reviewCanonicalLoanScheme']);

  if (makerActions.has(action) && authority !== 'maker') {
    throw new Error('NIDHI_MAKER_AUTHORITY_REQUIRED');
  }
  if (checkerActions.has(action) && authority !== 'checker') {
    throw new Error('NIDHI_CHECKER_AUTHORITY_REQUIRED');
  }

  switch (action) {
    case 'saveSavingsSchemeDraft':
      return saveSavingsSchemeDraft(actor, body.scheme as Parameters<typeof saveSavingsSchemeDraft>[1]);
    case 'submitSavingsSchemeVersion':
      return submitSavingsSchemeVersion(actor, String(body.schemeVersionId ?? ''));
    case 'reviewSavingsSchemeVersion':
      return reviewSavingsSchemeVersion(actor, {
        schemeVersionId: String(body.schemeVersionId ?? ''),
        decision: String(body.decision ?? 'APPROVE') as 'APPROVE' | 'RETURN' | 'REJECT' | 'RETIRE',
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
    case 'saveCanonicalLoanSchemeDraft':
      return saveCanonicalLoanSchemeDraft(actor, body.scheme as Parameters<typeof saveCanonicalLoanSchemeDraft>[1]);
    case 'submitCanonicalLoanScheme':
      return reviewCanonicalLoanScheme(actor, {
        schemeVersionId: String(body.schemeVersionId ?? ''),
        decision: 'SUBMIT',
      });
    case 'reviewCanonicalLoanScheme':
      return reviewCanonicalLoanScheme(actor, {
        schemeVersionId: String(body.schemeVersionId ?? ''),
        decision: String(body.decision ?? 'APPROVE') as 'APPROVE' | 'RETURN' | 'REJECT' | 'RETIRE',
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
    default:
      throw new Error('NIDHI_PHASE4_ACTION_UNKNOWN');
  }
}
