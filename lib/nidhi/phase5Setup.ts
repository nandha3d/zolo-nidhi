import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { formatBusinessDate, parseBusinessDayUtc } from '@/lib/businessTime';
import { hasCurrentNidhiLedgerReconciliation } from '@/lib/accounting/nidhiLedgerControls';
import { hasApprovedBankReconciliation } from './banking/bankGovernance';
import { NIDHI_APP_TYPE } from './edition';
import { resolveNidhiAuthorityRole } from './authority';
import { getPhase1SetupOverview } from './phase1Setup';
import { getPhase2SetupOverview } from './phase2Setup';
import { getPhase3SetupOverview } from './phase3Setup';
import { getPhase4SetupOverview } from './phase4Setup';
import { evaluateHostedBuildParity, evaluateRdComparatorParity } from './phase5Calculators';
import { evaluateProductionReadinessReport, isProductionFinancialExecutionEnabled } from './execution/router';
import { reviewSavingsSchemeVersion, saveSavingsSchemeDraft, submitSavingsSchemeVersion } from './deposits/savingsAccount';
import type { NidhiPolicyActor } from './policyStore';

export type ReadinessGateState =
  | 'MISSING'
  | 'DRAFT'
  | 'PENDING'
  | 'FUTURE'
  | 'EFFECTIVE'
  | 'HELD'
  | 'EXPIRED'
  | 'REVIEWED_NA';

export type OperationScopeName =
  | 'ORIGINATION'
  | 'FUNDING'
  | 'SERVICING'
  | 'PAYOUT'
  | 'CLOSURE'
  | 'RECOVERY'
  | 'REPORTING';

export type OperationalReadinessGate = {
  gateKey: string;
  title: string;
  chapter: string;
  screenId: string;
  applicability: 'REQUIRED' | 'REVIEWED_NA';
  state: ReadinessGateState;
  observedValue: string;
  requiredValue: string;
  sourceRef: string;
  revision: string;
  ownerRole: string;
  owningRoute: string;
  reasonCode: string | null;
  effectiveWindow: string | null;
  evaluatedAt: string;
};

export type OperationCapabilityRow = {
  product: 'FD' | 'RD' | 'SAVINGS' | 'LENDING';
  operation: OperationScopeName;
  allowed: boolean;
  state: 'ALLOWED' | 'HELD' | 'REVIEWED_NA';
  reasonCode: string | null;
  historicServicingUnaffected: boolean;
  owningRoute: string;
};

const MANDATORY_NON_WAIVABLE_GATES = new Set([
  'ENTITY_APPLICABILITY',
  'AUDITED_FINANCIAL_NOF',
  'STATUTORY_RESERVE',
  'BRANCH_STAFF_AUTHORITY',
  'BANK_COA_PERIOD_TELLER',
  'TAX_COVERAGE',
  'CLOSURE_MATURITY',
  'DISCLOSURES',
  'OPERATIONS_RELEASE',
]);

export const CURRENT_PHASE5_BUILD_META = {
  migrationVersion: '20261217090000_nidhi_phase5_readiness_release',
  priorPhase4Migration: '20261217003000_nidhi_financial_sandbox_engine',
  defaultBuildSha: process.env.NIDHI_BUILD_SHA?.trim() || 'phase5-local-build',
};

function stableSha256(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function asIso(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  if (typeof d === 'string') return d.slice(0, 10);
  return d.toISOString().slice(0, 10);
}

export { evaluateHostedBuildParity, evaluateRdComparatorParity };

/**
 * Evaluates all 13 Chapter 14 §2 operational readiness gates plus per-operation matrix
 * directly from canonical Phase 1–4 domain services. Never fakes green states.
 */
export async function evaluateOperationalReadiness(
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
  const evaluatedAt = new Date().toISOString();

  const [phase1, phase2, phase3, phase4, pendingIntentsCount, rejectedWebhooksCount, uatRecords, openBlockers] =
    await Promise.all([
      getPhase1SetupOverview(branchActor, businessDateIso),
      getPhase2SetupOverview(branchActor, businessDateIso, branchId),
      getPhase3SetupOverview(branchActor, businessDateIso, branchId),
      getPhase4SetupOverview(branchActor, businessDateIso, branchId),
      prisma.nidhiExecutionIntent.count({
        where: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId,
          status: { in: ['PENDING_RECONCILIATION', 'CONFLICT_HELD'] },
        },
      }),
      prisma.nidhiPaymentWebhookEvent.count({
        where: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId,
          processingStatus: { in: ['CONFLICT_HELD', 'REJECTED'] },
        },
      }),
      prisma.nidhiUatEvidenceRecord.findMany({
        where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      prisma.nidhiOperationalBlocker.findMany({
        where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId },
        orderBy: [{ severity: 'asc' }, { detectedAt: 'desc' }],
      }),
    ]);

  const p1Legal = phase1.readiness.cards.find((c) => c.section === '01_LEGAL_IDENTITY');
  const p1App = phase1.readiness.cards.find((c) => c.section === '02_STATUTORY_APPLICABILITY');
  const p1Fin = phase1.readiness.cards.find((c) => c.section === '03_FINANCIAL_NOF');
  const p1Res = phase1.readiness.cards.find((c) => c.section === '04_RULE14_RESERVE');

  const p3Limits = phase3.readiness.cards.find((c) => c.code === 'P3_LIMITS');
  const p3Tax = phase3.readiness.cards.find((c) => c.code === 'P3_TAX');
  const p3Closure = phase3.readiness.cards.find((c) => c.code === 'P3_CLOSURE');
  const p3Disclosures = phase3.readiness.cards.find((c) => c.code === 'P3_DISCLOSURES');

  const fdProd = phase4.products.find((p) => p.product === 'FD')!;
  const rdProd = phase4.products.find((p) => p.product === 'RD')!;
  const savProd = phase4.products.find((p) => p.product === 'SAVINGS')!;
  const lonProd = phase4.products.find((p) => p.product === 'LENDING')!;

  const nowMs = Date.now();
  const makerIds = new Set<string>();
  const checkerIds = new Set<string>();
  for (const s of phase2.sec05.staff) {
    const tag = String(s.reviewerTag ?? '').toLowerCase();
    if (tag === 'maker') makerIds.add(s.id);
    if (tag === 'checker') checkerIds.add(s.id);
  }
  for (const g of phase2.sec05.grants) {
    if (g.revokedAt) continue;
    if (g.expiresAt && new Date(g.expiresAt).getTime() <= nowMs) continue;
    if (g.role === 'maker') makerIds.add(g.userId);
    if (g.role === 'checker') checkerIds.add(g.userId);
  }
  const activeMakerCount = makerIds.size;
  const activeCheckerCount = checkerIds.size;
  const hasOpenPeriod = phase2.sec06.periods.some((p) => p.status !== 'closed');

  const entityState: ReadinessGateState =
    p1Legal?.evaluationStatus === 'PASS' && p1App?.evaluationStatus === 'PASS'
      ? 'EFFECTIVE'
      : phase1.applicabilityProfiles.some((p) => p.approvedAt && p.effectiveFrom > businessDateIso)
        ? 'FUTURE'
        : p1Legal?.evaluationStatus === 'FAIL' || p1App?.evaluationStatus === 'FAIL'
          ? 'HELD'
          : 'MISSING';

  const finState: ReadinessGateState =
    p1Fin?.evaluationStatus === 'PASS' ? 'EFFECTIVE' : p1Fin?.evaluationStatus === 'FAIL' ? 'HELD' : 'MISSING';

  const reserveState: ReadinessGateState =
    p1Res?.evaluationStatus === 'PASS' ? 'EFFECTIVE' : p1Res?.evaluationStatus === 'FAIL' ? 'HELD' : 'MISSING';

  const branchStaffReady = phase2.readiness.registeredOfficeReady && phase2.readiness.section05Status === 'PASS';
  const branchStaffState: ReadinessGateState =
    branchStaffReady && activeMakerCount > 0 && activeCheckerCount > 0
      ? 'EFFECTIVE'
      : activeMakerCount > 0 || activeCheckerCount > 0
        ? 'HELD'
        : 'MISSING';

  const bankCoaState: ReadinessGateState =
    phase2.readiness.section06BankChannelReady && hasOpenPeriod ? 'EFFECTIVE' : 'HELD';

  const memberShareState: ReadinessGateState =
    phase2.readiness.section07PolicyReady && phase2.readiness.section07CapitalReady && Boolean(phase2.sec07.effectiveShareTermsId)
      ? 'EFFECTIVE'
      : 'HELD';

  const limitsState: ReadinessGateState =
    p3Limits?.status === 'ACTIVE'
      ? 'EFFECTIVE'
      : p3Limits?.status === 'PENDING_REVIEW'
        ? 'PENDING'
        : p3Limits?.status === 'DRAFT'
          ? 'DRAFT'
          : 'HELD';

  const taxState: ReadinessGateState =
    p3Tax?.status === 'ACTIVE'
      ? 'EFFECTIVE'
      : p3Tax?.status === 'SANDBOX_SYNTHETIC_ONLY'
        ? 'EFFECTIVE'
        : p3Tax?.status === 'PENDING_REVIEW'
          ? 'PENDING'
          : p3Tax?.status === 'DRAFT'
            ? 'DRAFT'
            : 'HELD';

  const closureState: ReadinessGateState =
    p3Closure?.status === 'ACTIVE'
      ? 'EFFECTIVE'
      : p3Closure?.status === 'PENDING_REVIEW'
        ? 'PENDING'
        : p3Closure?.status === 'DRAFT'
          ? 'DRAFT'
          : 'HELD';

  const disclosuresState: ReadinessGateState =
    p3Disclosures?.status === 'ACTIVE'
      ? 'EFFECTIVE'
      : p3Disclosures?.status === 'PENDING_REVIEW'
        ? 'PENDING'
        : p3Disclosures?.status === 'DRAFT'
          ? 'DRAFT'
          : 'HELD';

  const prodAllReady =
    fdProd.originationReady &&
    rdProd.originationReady &&
    (savProd.originationReady || !savProd.enabled) &&
    lonProd.originationReady;
  const prodState: ReadinessGateState = prodAllReady
    ? 'EFFECTIVE'
    : phase4.schemeCatalogue.some((s) => s.status === 'SCHEDULED') && !fdProd.originationReady
      ? 'FUTURE'
      : 'HELD';

  const lendingCustodyState: ReadinessGateState =
    lonProd.originationReady && phase4.counts.collateralValuations > 0
      ? 'EFFECTIVE'
      : lonProd.blockers.some((b) => b.code === 'LENDING_TERMS_MISSING')
        ? 'MISSING'
        : 'HELD';

  const trialDr = Number(phase2.sec06.trialBalance.totalDebit || 0);
  const trialCr = Number(phase2.sec06.trialBalance.totalCredit || 0);
  const trialBalanced = Math.abs(trialDr - trialCr) < 0.005;
  const criticalOpenCount = openBlockers.filter((b) => b.severity === 'CRITICAL' && b.status !== 'RESOLVED').length;
  const opsReleaseState: ReadinessGateState =
    trialBalanced && pendingIntentsCount === 0 && criticalOpenCount === 0 && prodAllReady ? 'EFFECTIVE' : 'HELD';

  const gates: OperationalReadinessGate[] = [
    {
      gateKey: 'ENTITY_APPLICABILITY',
      title: 'Legal Entity & Statutory Applicability Bundle',
      chapter: 'Ch 01–02',
      screenId: 'P1-S01',
      applicability: 'REQUIRED',
      state: entityState,
      observedValue: `${p1Legal?.observed ?? 'Missing'} · ${p1App?.observed ?? 'Missing'}`,
      requiredValue: 'Approved active legal revision & applicability profile for business date',
      sourceRef: `Rev ${phase1.legalRevisions[0]?.revisionNumber ?? 0} / App ${phase1.applicabilityProfiles[0]?.revision ?? 0}`,
      revision: String(phase1.applicabilityProfiles[0]?.revision ?? 0),
      ownerRole: 'COMPLIANCE',
      owningRoute: '/nidhi/app/company/setup?phase=1',
      reasonCode: entityState === 'EFFECTIVE' ? null : 'ENTITY_APPLICABILITY_INCOMPLETE',
      effectiveWindow: phase1.applicabilityProfiles[0]?.effectiveFrom ?? null,
      evaluatedAt,
    },
    {
      gateKey: 'AUDITED_FINANCIAL_NOF',
      title: 'Audited Financial Inputs & Net Owned Funds (NOF)',
      chapter: 'Ch 03',
      screenId: 'P1-S03',
      applicability: 'REQUIRED',
      state: finState,
      observedValue: p1Fin?.observed ?? 'Missing',
      requiredValue: 'Approved audited NOF & 20x statutory ceiling non-exceeded',
      sourceRef: `StatInput Rev ${phase1.statutoryInputs[0]?.revisionNumber ?? 0}`,
      revision: String(phase1.statutoryInputs[0]?.revisionNumber ?? 0),
      ownerRole: 'FINANCE',
      owningRoute: '/nidhi/app/company/setup?phase=1&tab=sec03',
      reasonCode: finState === 'EFFECTIVE' ? null : 'AUDITED_NOF_INCOMPLETE',
      effectiveWindow: phase1.statutoryInputs[0]?.asOfDate ?? null,
      evaluatedAt,
    },
    {
      gateKey: 'STATUTORY_RESERVE',
      title: 'Rule 14 Statutory Liquid Reserve Evaluation',
      chapter: 'Ch 04',
      screenId: 'P1-S04',
      applicability: 'REQUIRED',
      state: reserveState,
      observedValue: p1Res?.observed ?? 'Missing',
      requiredValue: 'Unencumbered qualifying reserve >= required threshold on Rule 14 reference date',
      sourceRef: `Rule14Calendar`,
      revision: String(phase1.statutoryInputs[0]?.revisionNumber ?? 0),
      ownerRole: 'FINANCE',
      owningRoute: '/nidhi/app/company/setup?phase=1&tab=sec04',
      reasonCode: reserveState === 'EFFECTIVE' ? null : 'RULE14_RESERVE_DEFICIENCY',
      effectiveWindow: businessDateIso,
      evaluatedAt,
    },
    {
      gateKey: 'BRANCH_STAFF_AUTHORITY',
      title: 'Branch Governance & Maker-Checker Separation',
      chapter: 'Ch 05',
      screenId: 'P2-S05',
      applicability: 'REQUIRED',
      state: branchStaffState,
      observedValue: `Branches OK=${branchStaffReady}, Makers=${activeMakerCount}, Checkers=${activeCheckerCount}`,
      requiredValue: 'Active approved branch + distinct Maker and Checker grants',
      sourceRef: `Branch ${branchId}`,
      revision: String(phase2.sec05.branches.length),
      ownerRole: 'ADMIN',
      owningRoute: '/nidhi/app/company/setup?phase=2&tab=sec05',
      reasonCode: branchStaffState === 'EFFECTIVE' ? null : 'BRANCH_OR_AUTHORITY_MISSING',
      effectiveWindow: businessDateIso,
      evaluatedAt,
    },
    {
      gateKey: 'BANK_COA_PERIOD_TELLER',
      title: 'Bank Route, COA Role Mappings, Open Period & Teller',
      chapter: 'Ch 06',
      screenId: 'P2-S09',
      applicability: 'REQUIRED',
      state: bankCoaState,
      observedValue: `Banks=${phase2.sec06.canonicalBanks.length}, OpenPeriod=${hasOpenPeriod}, COA=${phase2.sec06.coaCheck.complete}`,
      requiredValue: 'Verified house bank, complete COA mapping & open accounting period',
      sourceRef: `OpeningSnapshot/CoA`,
      revision: String(phase2.sec06.coaMappings.length),
      ownerRole: 'FINANCE',
      owningRoute: '/nidhi/app/company/setup?phase=2&tab=sec06',
      reasonCode: bankCoaState === 'EFFECTIVE' ? null : 'BANK_COA_OR_PERIOD_NOT_READY',
      effectiveWindow: businessDateIso,
      evaluatedAt,
    },
    {
      gateKey: 'MEMBER_SHARE_POLICY',
      title: 'Membership & Share Allotment Policy',
      chapter: 'Ch 07',
      screenId: 'P2-S12',
      applicability: 'REQUIRED',
      state: memberShareState,
      observedValue: `SharePolicyId=${phase2.sec07.effectiveShareTermsId ?? 'None'}`,
      requiredValue: 'Approved effective share terms & admission rules',
      sourceRef: phase2.sec07.effectiveShareTermsId ?? 'None',
      revision: String(phase2.sec07.shareTerms.length),
      ownerRole: 'MEMBERSHIP',
      owningRoute: '/nidhi/app/company/setup?phase=2&tab=sec07',
      reasonCode: memberShareState === 'EFFECTIVE' ? null : 'SHARE_POLICY_INCOMPLETE',
      effectiveWindow: businessDateIso,
      evaluatedAt,
    },
    {
      gateKey: 'DEPOSIT_LIMITS_CAPACITY',
      title: 'Company & Branch Deposit Limits / Headroom',
      chapter: 'Ch 08',
      screenId: 'P3-S03',
      applicability: 'REQUIRED',
      state: limitsState,
      observedValue: p3Limits?.observed ?? 'Missing',
      requiredValue: p3Limits?.required ?? 'Approved deposit policy revision within NOF ceiling',
      sourceRef: phase3.handoffManifest.activePolicyRefs.depositLimitsPolicyRevisionId ?? 'None',
      revision: String(phase3.handoffManifest.activePolicyRefs.depositLimitsPolicyRevisionId ? 1 : 0),
      ownerRole: 'FINANCE',
      owningRoute: '/nidhi/app/company/setup?phase=3&tab=limits',
      reasonCode: limitsState === 'EFFECTIVE' ? null : p3Limits?.blocker ?? 'DEPOSIT_LIMITS_HELD',
      effectiveWindow: p3Limits?.effectiveDates ?? null,
      evaluatedAt,
    },
    {
      gateKey: 'TAX_COVERAGE',
      title: 'Withholding Tax Policy Coverage',
      chapter: 'Ch 09A',
      screenId: 'P3-S07',
      applicability: 'REQUIRED',
      state: taxState,
      observedValue: p3Tax?.observed ?? 'Missing',
      requiredValue: p3Tax?.required ?? 'Approved withholding policy for business date',
      sourceRef: phase3.handoffManifest.activePolicyRefs.withholdingPolicies[0]?.policyCode ?? 'None',
      revision: String(phase3.handoffManifest.activePolicyRefs.withholdingPolicies.length),
      ownerRole: 'FINANCE',
      owningRoute: '/nidhi/app/company/setup?phase=3&tab=tax',
      reasonCode:
        p3Tax?.status === 'ACTIVE'
          ? null
          : p3Tax?.status === 'SANDBOX_SYNTHETIC_ONLY'
            ? 'SANDBOX_SYNTHETIC_TAX_ONLY'
            : 'TAX_COVERAGE_INCOMPLETE',
      effectiveWindow: p3Tax?.effectiveDates ?? null,
      evaluatedAt,
    },
    {
      gateKey: 'CLOSURE_MATURITY',
      title: 'Premature Closure & Maturity Rules (FD & RD)',
      chapter: 'Ch 09B',
      screenId: 'P3-S11',
      applicability: 'REQUIRED',
      state: closureState,
      observedValue: p3Closure?.observed ?? 'Missing',
      requiredValue: p3Closure?.required ?? 'Approved FD & RD Rule 13(6) closure policies',
      sourceRef: `${phase3.handoffManifest.activePolicyRefs.fdClosurePolicy?.policyCode ?? '-'}/${phase3.handoffManifest.activePolicyRefs.rdClosurePolicy?.policyCode ?? '-'}`,
      revision: String((phase3.handoffManifest.activePolicyRefs.fdClosurePolicy ? 1 : 0) + (phase3.handoffManifest.activePolicyRefs.rdClosurePolicy ? 1 : 0)),
      ownerRole: 'COMPLIANCE',
      owningRoute: '/nidhi/app/company/setup?phase=3&tab=closure',
      reasonCode: closureState === 'EFFECTIVE' ? null : p3Closure?.blocker ?? 'CLOSURE_POLICY_INCOMPLETE',
      effectiveWindow: p3Closure?.effectiveDates ?? null,
      evaluatedAt,
    },
    {
      gateKey: 'DISCLOSURES',
      title: 'Customer Disclosure & Acceptance Templates',
      chapter: 'Ch 09C',
      screenId: 'P3-S15',
      applicability: 'REQUIRED',
      state: disclosuresState,
      observedValue: p3Disclosures?.observed ?? 'Missing',
      requiredValue: p3Disclosures?.required ?? 'Approved templates across all required categories',
      sourceRef: `${phase3.handoffManifest.activePolicyRefs.disclosureTemplates.length} templates`,
      revision: String(phase3.handoffManifest.activePolicyRefs.disclosureTemplates.length),
      ownerRole: 'COMPLIANCE',
      owningRoute: '/nidhi/app/company/setup?phase=3&tab=disclosures',
      reasonCode: disclosuresState === 'EFFECTIVE' ? null : p3Disclosures?.blocker ?? 'DISCLOSURES_INCOMPLETE',
      effectiveWindow: p3Disclosures?.effectiveDates ?? null,
      evaluatedAt,
    },
    {
      gateKey: 'PRODUCT_FD_RD_SAVINGS_LENDING',
      title: 'Product Catalogue (FD, RD, Savings, Lending)',
      chapter: 'Ch 10–13',
      screenId: 'P4-S01',
      applicability: !savProd.enabled && fdProd.originationReady && rdProd.originationReady && lonProd.originationReady ? 'REQUIRED' : 'REQUIRED',
      state: prodState,
      observedValue: `FD=${fdProd.originationReady}, RD=${rdProd.originationReady}, SAV=${savProd.enabled ? savProd.originationReady : 'REVIEWED_NA'}, LON=${lonProd.originationReady}`,
      requiredValue: 'Active approved effective product versions or reviewed N/A per product',
      sourceRef: `${phase4.schemeCatalogue.length} revisions`,
      revision: String(phase4.schemeCatalogue.length),
      ownerRole: 'PRODUCT',
      owningRoute: '/nidhi/app/company/setup?phase=4',
      reasonCode: prodState === 'EFFECTIVE' ? null : phase4.phase5Manifest.openBlockers[0]?.code ?? 'PRODUCT_READINESS_HELD',
      effectiveWindow: businessDateIso,
      evaluatedAt,
    },
    {
      gateKey: 'LENDING_CUSTODY',
      title: 'Secured Lending Collateral Valuation & Custody',
      chapter: 'Ch 13',
      screenId: 'P5-S15',
      applicability: 'REQUIRED',
      state: lendingCustodyState,
      observedValue: `Valuations=${phase4.counts.collateralValuations}, CustodyEvents=${phase4.counts.collateralCustody}, LoanSchemes=${lonProd.activeVersionCount}`,
      requiredValue: 'Approved lending policy terms, active scheme & active valuation/custody controls',
      sourceRef: `CollateralCustody`,
      revision: String(lonProd.activeVersionCount),
      ownerRole: 'LENDING',
      owningRoute: '/nidhi/app/lending',
      reasonCode: lendingCustodyState === 'EFFECTIVE' ? null : lonProd.blockers[0]?.code ?? 'COLLATERAL_VALUATION_MISSING',
      effectiveWindow: businessDateIso,
      evaluatedAt,
    },
    {
      gateKey: 'OPERATIONS_RELEASE',
      title: 'Operations Reconciliation, UAT Evidence & Release Gate',
      chapter: 'Ch 14–15',
      screenId: 'P5-S04',
      applicability: 'REQUIRED',
      state: opsReleaseState,
      observedValue: `TrialBalanced=${trialBalanced} (Dr=${trialDr.toFixed(2)} Cr=${trialCr.toFixed(2)}), UnknownIntents=${pendingIntentsCount}, WebhookAlerts=${rejectedWebhooksCount}, UatRows=${uatRecords.length}`,
      requiredValue: 'Balanced GL, 0 unresolved payment unknowns, 0 open CRITICAL blockers',
      sourceRef: CURRENT_PHASE5_BUILD_META.migrationVersion,
      revision: String(uatRecords.length),
      ownerRole: 'RELEASE_OWNER',
      owningRoute: '/nidhi/app/company/setup?phase=5&tab=release',
      reasonCode:
        opsReleaseState === 'EFFECTIVE'
          ? null
          : !trialBalanced
            ? 'GL_TRIAL_BALANCE_MISMATCH'
            : pendingIntentsCount > 0
              ? 'UNKNOWN_PAYMENT_PENDING_RECONCILIATION'
              : 'OPERATIONAL_RELEASE_HELD',
      effectiveWindow: businessDateIso,
      evaluatedAt,
    },
  ];

  // Operation-level capability matrix ensuring new-business holds NEVER implicitly freeze valid historic servicing
  const operationMatrix: OperationCapabilityRow[] = [];
  for (const prod of phase4.products) {
    const product = prod.product;
    const ops: OperationScopeName[] = [
      'ORIGINATION',
      'FUNDING',
      'SERVICING',
      'PAYOUT',
      'CLOSURE',
      'RECOVERY',
      'REPORTING',
    ];
    for (const op of ops) {
      if (!prod.enabled && product === 'SAVINGS') {
        operationMatrix.push({
          product,
          operation: op,
          allowed: false,
          state: 'REVIEWED_NA',
          reasonCode: 'SAVINGS_REVIEWED_NOT_APPLICABLE',
          historicServicingUnaffected: true,
          owningRoute: '/nidhi/app/deposits?tab=savings',
        });
        continue;
      }

      const isNewBusiness = op === 'ORIGINATION' || op === 'FUNDING';
      const isAllowed = isNewBusiness
        ? prod.originationReady && reserveState === 'EFFECTIVE' && bankCoaState === 'EFFECTIVE'
        : op === 'REPORTING'
          ? true
          : prod.servicingReady && bankCoaState === 'EFFECTIVE';

      const reason = isAllowed
        ? null
        : isNewBusiness
          ? prod.blockers[0]?.code ?? (reserveState !== 'EFFECTIVE' ? 'RULE14_RESERVE_DEFICIENCY' : 'BANK_COA_OR_PERIOD_NOT_READY')
          : 'BANK_COA_OR_PERIOD_NOT_READY';

      operationMatrix.push({
        product,
        operation: op,
        allowed: isAllowed,
        state: isAllowed ? 'ALLOWED' : 'HELD',
        reasonCode: reason,
        historicServicingUnaffected: !isNewBusiness && prod.servicingReady && !prod.originationReady,
        owningRoute: prod.blockers[0]?.route ?? (product === 'LENDING' ? '/nidhi/app/lending' : '/nidhi/app/deposits'),
      });
    }
  }

  return {
    businessDate: businessDateIso,
    branchId,
    evaluatedAt,
    sandboxOnly: true as const,
    productionFinancialExecution: isProductionFinancialExecutionEnabled(),
    gates,
    operationMatrix,
    upstream: { phase1, phase2, phase3, phase4 },
    rdComparatorParity: evaluateRdComparatorParity(),
    metrics: {
      totalGates: gates.length,
      effectiveGates: gates.filter((g) => g.state === 'EFFECTIVE').length,
      heldOrMissingGates: gates.filter((g) => g.state !== 'EFFECTIVE' && g.state !== 'REVIEWED_NA').length,
      pendingIntentsCount,
      rejectedWebhooksCount,
      trialBalanced,
    },
  };
}

/** Synchronizes server-detected readiness blockers to NidhiOperationalBlocker. Only cleared when server evaluation passes. */
export async function syncOperationalBlockersFromEvaluation(
  actor: NidhiPolicyActor,
  businessDateIso?: string,
  branchIdInput?: string,
) {
  const evalOut = await evaluateOperationalReadiness(actor, businessDateIso, branchIdInput);
  const now = new Date();
  const branchId = evalOut.branchId;

  await prisma.$transaction(async (tx) => {
    for (const gate of evalOut.gates) {
      if (gate.state === 'EFFECTIVE' || gate.state === 'REVIEWED_NA') {
        await tx.nidhiOperationalBlocker.updateMany({
          where: {
            tenantId: actor.tenantId,
            appType: NIDHI_APP_TYPE,
            branchId,
            blockerCode: gate.gateKey,
            status: { not: 'RESOLVED' },
          },
          data: {
            status: 'RESOLVED',
            reEvaluatedAt: now,
            resolvedAt: now,
            observedValue: gate.observedValue.slice(0, 250),
          },
        });
      } else {
        const severity =
          gate.gateKey === 'STATUTORY_RESERVE' ||
          gate.gateKey === 'BANK_COA_PERIOD_TELLER' ||
          gate.gateKey === 'OPERATIONS_RELEASE'
            ? 'CRITICAL'
            : 'HIGH';
        await tx.nidhiOperationalBlocker.upsert({
          where: {
            tenantId_appType_branchId_blockerCode_operationScope: {
              tenantId: actor.tenantId,
              appType: NIDHI_APP_TYPE,
              branchId,
              blockerCode: gate.gateKey,
              operationScope: gate.gateKey.includes('PRODUCT') ? 'ORIGINATION' : 'ALL',
            },
          },
          update: {
            status: 'OPEN',
            severity,
            observedValue: gate.observedValue.slice(0, 250),
            requiredValue: gate.requiredValue.slice(0, 250),
            reasonCode: (gate.reasonCode ?? gate.state).slice(0, 120),
            owningRoute: gate.owningRoute.slice(0, 185),
            reEvaluatedAt: now,
            resolvedAt: null,
          },
          create: {
            tenantId: actor.tenantId,
            appType: NIDHI_APP_TYPE,
            branchId,
            blockerCode: gate.gateKey,
            category: gate.chapter,
            severity,
            productScope: 'COMPANY',
            operationScope: gate.gateKey.includes('PRODUCT') ? 'ORIGINATION' : 'ALL',
            subjectType: 'readiness_gate',
            subjectId: gate.gateKey,
            status: 'OPEN',
            observedValue: gate.observedValue.slice(0, 250),
            requiredValue: gate.requiredValue.slice(0, 250),
            ownerRole: gate.ownerRole,
            owningRoute: gate.owningRoute.slice(0, 185),
            reasonCode: (gate.reasonCode ?? gate.state).slice(0, 120),
            correlationId: `BLK-${branchId}-${gate.gateKey}`.slice(0, 120),
            reEvaluatedAt: now,
          },
        });
      }
    }
  });

  return prisma.nidhiOperationalBlocker.findMany({
    where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId },
    orderBy: [{ status: 'asc' }, { severity: 'asc' }, { detectedAt: 'desc' }],
  });
}

export async function attemptManualBlockerClose(actor: NidhiPolicyActor, blockerId: string) {
  const row = await prisma.nidhiOperationalBlocker.findFirst({
    where: { id: blockerId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
  });
  if (!row) throw new Error('NIDHI_BLOCKER_NOT_FOUND');
  throw new Error('NIDHI_BLOCKER_REQUIRES_REEVALUATION');
}

export async function markGateReviewedNa(
  actor: NidhiPolicyActor,
  input: { gateKey: string; reason: string; branchId?: string },
) {
  const role = await resolveNidhiAuthorityRole(actor);
  if (role !== 'checker' && actor.role !== 'superadmin') {
    throw new Error('NIDHI_CHECKER_AUTHORITY_REQUIRED');
  }
  if (MANDATORY_NON_WAIVABLE_GATES.has(input.gateKey)) {
    throw new Error('NIDHI_MANDATORY_GATE_CANNOT_BE_NA');
  }
  if (!input.reason || input.reason.trim().length < 8) {
    throw new Error('NIDHI_REVIEWED_NA_REASON_REQUIRED');
  }
  await prisma.auditLog.create({
    data: {
      tenantId: actor.tenantId,
      userId: actor.userId,
      action: 'nidhi_phase5_gate_reviewed_na',
      entityType: 'readiness_gate',
      entityId: input.gateKey,
      newValue: JSON.stringify({
        gateKey: input.gateKey,
        branchId: input.branchId ?? actor.branchId,
        reason: input.reason.trim(),
        reviewerId: actor.userId,
      }),
    },
  });
  return { gateKey: input.gateKey, status: 'REVIEWED_NA' as const, reason: input.reason.trim() };
}

export async function recordUatEvidenceRecord(
  actor: NidhiPolicyActor,
  input: {
    runId: string;
    criterionId: string;
    journeyCode: string;
    phase: 'PHASE4' | 'PHASE5';
    priority: 'P0' | 'P1';
    buildSha: string;
    migrationVersion?: string;
    businessDate: string;
    fixtureVersion: string;
    actorRoles: string;
    method: 'AUTOMATED_ASSERTION' | 'MIGRATED_DB_TEST' | 'PLAYWRIGHT_E2E' | 'SUITE_ONLY' | 'SCREENSHOT_ONLY';
    expectedAssertion: string;
    actualResult: string;
    requestedStatus: 'PASS' | 'FAIL' | 'BLOCKED' | 'REVIEWED_NA';
    artifactPath: string;
    artifactDigest?: string;
    defectNote?: string;
    supersedesId?: string;
  },
) {
  if (input.supersedesId) {
    const prev = await prisma.nidhiUatEvidenceRecord.findFirst({
      where: { id: input.supersedesId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!prev) throw new Error('NIDHI_UAT_PREDECESSOR_NOT_FOUND');
  }

  const weakProof = input.method === 'SUITE_ONLY' || input.method === 'SCREENSHOT_ONLY';
  const digest = input.artifactDigest && /^[a-f0-9]{64}$/i.test(input.artifactDigest)
    ? input.artifactDigest.toLowerCase()
    : stableSha256({
        runId: input.runId,
        criterionId: input.criterionId,
        buildSha: input.buildSha,
        expectedAssertion: input.expectedAssertion,
        actualResult: input.actualResult,
        artifactPath: input.artifactPath,
      });

  const finalStatus =
    weakProof && input.requestedStatus === 'PASS'
      ? 'EVIDENCE_REVIEW_PENDING'
      : input.requestedStatus;

  const created = await prisma.nidhiUatEvidenceRecord.create({
    data: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      runId: input.runId,
      criterionId: input.criterionId,
      journeyCode: input.journeyCode,
      phase: input.phase,
      priority: input.priority,
      buildSha: input.buildSha,
      migrationVersion: input.migrationVersion ?? CURRENT_PHASE5_BUILD_META.migrationVersion,
      businessDate: new Date(`${input.businessDate}T00:00:00.000Z`),
      fixtureVersion: input.fixtureVersion,
      actorRoles: input.actorRoles.slice(0, 190),
      method: input.method,
      expectedAssertion: input.expectedAssertion.slice(0, 495),
      actualResult: input.actualResult.slice(0, 495),
      status: finalStatus,
      artifactPath: input.artifactPath.slice(0, 250),
      artifactDigest: digest,
      defectNote:
        weakProof && input.requestedStatus === 'PASS'
          ? 'Rejected automatic PASS: suite-level or screenshot-only evidence is insufficient for financial verification.'
          : input.defectNote?.slice(0, 495) ?? null,
      supersedesId: input.supersedesId ?? null,
    },
  });

  return created;
}

export async function draftReleaseManifest(
  actor: NidhiPolicyActor,
  input: {
    manifestCode: string;
    branchId?: string;
    businessDate?: string;
    buildSha?: string;
    migrationVersion?: string;
    enabledProducts: string[];
    excludedProducts?: Array<{ product: string; reason: string }>;
    hostedBuildSha?: string | null;
    hostedMigrationVersion?: string | null;
    hostedSmokePassed?: boolean;
    productionAuthorized?: boolean;
  },
) {
  if (input.productionAuthorized === true) {
    throw new Error('NIDHI_PROD_RELEASE_NOT_ALLOWED_IN_UI');
  }
  const role = await resolveNidhiAuthorityRole(actor);
  if (role !== 'maker') {
    throw new Error('NIDHI_MAKER_AUTHORITY_REQUIRED');
  }

  const branchId = input.branchId?.trim() || actor.branchId;
  const evalOut = await evaluateOperationalReadiness(actor, input.businessDate, branchId);
  const buildSha = input.buildSha?.trim() || CURRENT_PHASE5_BUILD_META.defaultBuildSha;
  const migrationVersion = input.migrationVersion?.trim() || CURRENT_PHASE5_BUILD_META.migrationVersion;
  const parity = evaluateHostedBuildParity({
    localBuildSha: buildSha,
    localMigrationVersion: migrationVersion,
    hostedBuildSha: input.hostedBuildSha,
    hostedMigrationVersion: input.hostedMigrationVersion,
    hostedSmokePassed: input.hostedSmokePassed,
  });

  const existingLatest = await prisma.nidhiReleaseManifest.findFirst({
    where: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      branchId,
      manifestCode: input.manifestCode,
    },
    orderBy: { revision: 'desc' },
  });
  const nextRevision = (existingLatest?.revision ?? 0) + 1;

  const upstreamSnapshots = {
    businessDate: evalOut.businessDate,
    effectiveGates: evalOut.gates.map((g) => ({
      gateKey: g.gateKey,
      state: g.state,
      revision: g.revision,
      reasonCode: g.reasonCode,
    })),
  };
  const qaSummary = {
    rdComparatorParity: evalOut.rdComparatorParity.comparable,
    gatesEffective: evalOut.metrics.effectiveGates,
    gatesHeld: evalOut.metrics.heldOrMissingGates,
  };
  const reconciliationSummary = {
    trialBalanced: evalOut.metrics.trialBalanced,
    pendingIntentsCount: evalOut.metrics.pendingIntentsCount,
    rejectedWebhooksCount: evalOut.metrics.rejectedWebhooksCount,
  };

  const digest = stableSha256({
    manifestCode: input.manifestCode,
    revision: nextRevision,
    branchId,
    buildSha,
    migrationVersion,
    enabledProducts: input.enabledProducts,
    excludedProducts: input.excludedProducts ?? [],
    upstreamSnapshots,
    qaSummary,
    reconciliationSummary,
  });

  return prisma.nidhiReleaseManifest.create({
    data: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      branchId,
      manifestCode: input.manifestCode,
      revision: nextRevision,
      environment: 'SANDBOX',
      buildSha,
      migrationVersion,
      hostedParityStatus: parity.status,
      enabledScopeJson: input.enabledProducts,
      excludedScopeJson: input.excludedProducts ?? [],
      upstreamSnapshotsJson: upstreamSnapshots,
      qaSummaryJson: qaSummary,
      reconciliationSummaryJson: reconciliationSummary,
      digest,
      status: 'DRAFT',
      productionAuthorized: false,
      submittedById: actor.userId,
    },
  });
}

export async function submitReleaseManifest(actor: NidhiPolicyActor, manifestId: string) {
  const role = await resolveNidhiAuthorityRole(actor);
  if (role !== 'maker') {
    throw new Error('NIDHI_MAKER_AUTHORITY_REQUIRED');
  }
  const manifest = await prisma.nidhiReleaseManifest.findFirst({
    where: { id: manifestId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
  });
  if (!manifest) throw new Error('NIDHI_RELEASE_MANIFEST_NOT_FOUND');
  if (manifest.status !== 'DRAFT') throw new Error('NIDHI_RELEASE_MANIFEST_STATE_INVALID');

  return prisma.nidhiReleaseManifest.update({
    where: { id: manifest.id },
    data: {
      status: 'SUBMITTED',
      submittedById: actor.userId,
      submittedAt: new Date(),
    },
  });
}

export async function reviewReleaseManifest(
  actor: NidhiPolicyActor,
  input: {
    manifestId: string;
    decision: 'APPROVE_SCOPED' | 'HOLD';
    reason?: string;
    productionAuthorized?: boolean;
  },
) {
  if (input.productionAuthorized === true) {
    throw new Error('NIDHI_PROD_RELEASE_NOT_ALLOWED_IN_UI');
  }
  const role = await resolveNidhiAuthorityRole(actor);
  if (role !== 'checker') {
    throw new Error('NIDHI_CHECKER_AUTHORITY_REQUIRED');
  }

  // P0-06: Lock tenant row, re-read manifest, recompute live readiness & blockers, CAS transition,
  // and write AuditLog atomically inside a single transaction.
  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const manifest = await tx.nidhiReleaseManifest.findFirst({
      where: { id: input.manifestId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!manifest) throw new Error('NIDHI_RELEASE_MANIFEST_NOT_FOUND');
    if (manifest.status !== 'SUBMITTED') {
      throw new Error('NIDHI_RELEASE_MANIFEST_STATE_INVALID');
    }
    if (manifest.submittedById === actor.userId) {
      throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    }

    if (input.decision === 'APPROVE_SCOPED') {
      if (manifest.hostedParityStatus === 'HOSTED_MISMATCHED') {
        throw new Error('NIDHI_HOSTED_BUILD_MISMATCH_BLOCKS_RELEASE');
      }
      const qa = manifest.qaSummaryJson as { gatesHeld?: number };
      const recon = manifest.reconciliationSummaryJson as { trialBalanced?: boolean; pendingIntentsCount?: number };
      if ((qa?.gatesHeld ?? 1) > 0 || !recon?.trialBalanced || (recon?.pendingIntentsCount ?? 0) > 0) {
        throw new Error('NIDHI_RELEASE_MANDATORY_PREREQUISITES_INCOMPLETE');
      }
      // Live readiness recomputation at approval time inside the locked transaction (P1-R02 / R02-10 / P1-R02-AC15).
      const liveReadiness = await evaluateOperationalReadiness(actor, undefined, manifest.branchId);
      const liveOpenBlockers = await tx.nidhiOperationalBlocker.count({
        where: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: manifest.branchId,
          status: 'OPEN',
        },
      });
      if (
        liveReadiness.metrics.heldOrMissingGates > 0 ||
        liveOpenBlockers > 0 ||
        !liveReadiness.metrics.trialBalanced ||
        liveReadiness.metrics.pendingIntentsCount > 0
      ) {
        throw new Error('NIDHI_RELEASE_PREREQUISITES_DRIFTED');
      }

      await tx.nidhiReleaseManifest.updateMany({
        where: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: manifest.branchId,
          manifestCode: manifest.manifestCode,
          status: 'APPROVED_SCOPED',
          id: { not: manifest.id },
        },
        data: { status: 'SUPERSEDED' },
      });
    }

    const cas = await tx.nidhiReleaseManifest.updateMany({
      where: {
        id: manifest.id,
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        status: 'SUBMITTED',
      },
      data: {
        status: input.decision === 'APPROVE_SCOPED' ? 'APPROVED_SCOPED' : 'HOLD',
        approvedById: actor.userId,
        approvedAt: now,
        revokedReason: input.decision === 'HOLD' ? input.reason ?? 'Held by release checker' : null,
        expiresAt:
          input.decision === 'APPROVE_SCOPED'
            ? new Date(now.getTime() + 7 * 86_400_000)
            : null,
      },
    });
    if (cas.count !== 1) {
      throw new Error('NIDHI_RELEASE_MANIFEST_STATE_INVALID');
    }

    const nextManifest = await tx.nidhiReleaseManifest.findFirstOrThrow({
      where: { id: manifest.id, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: input.decision === 'APPROVE_SCOPED' ? 'nidhi_release_manifest_approved' : 'nidhi_release_manifest_held',
        entityType: 'NidhiReleaseManifest',
        entityId: nextManifest.id,
        newValue: JSON.stringify({
          manifestCode: nextManifest.manifestCode,
          revision: nextManifest.revision,
          status: nextManifest.status,
          productionAuthorized: false,
        }),
      },
    });

    return nextManifest;
  });

  return updated;
}

export async function revokeReleaseManifest(
  actor: NidhiPolicyActor,
  input: { manifestId: string; reason: string },
) {
  const role = await resolveNidhiAuthorityRole(actor);
  if (role !== 'checker' && actor.role !== 'superadmin') {
    throw new Error('NIDHI_CHECKER_AUTHORITY_REQUIRED');
  }
  const reason = input.reason.trim();
  if (reason.length < 4) {
    throw new Error('NIDHI_REVOCATION_REASON_REQUIRED');
  }
  const manifest = await prisma.nidhiReleaseManifest.findFirst({
    where: { id: input.manifestId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
  });
  if (!manifest) throw new Error('NIDHI_RELEASE_MANIFEST_NOT_FOUND');

  const updated = await prisma.nidhiReleaseManifest.update({
    where: { id: manifest.id },
    data: {
      status: 'REVOKED',
      revokedById: actor.userId,
      revokedAt: new Date(),
      revokedReason: reason.slice(0, 495),
    },
  });

  await prisma.auditLog.create({
    data: {
      tenantId: actor.tenantId,
      userId: actor.userId,
      action: 'nidhi_release_manifest_revoked',
      entityType: 'NidhiReleaseManifest',
      entityId: updated.id,
      newValue: JSON.stringify({ reason }),
    },
  });

  return updated;
}

export async function getPhase5SetupOverview(
  actor: NidhiPolicyActor,
  businessDateInput?: string,
  branchIdInput?: string,
) {
  const evalOut = await evaluateOperationalReadiness(actor, businessDateInput, branchIdInput);
  const branchId = evalOut.branchId;

  const [blockers, manifests, uatRecords, supportIntents, supportWebhooks, recentAudits] = await Promise.all([
    prisma.nidhiOperationalBlocker.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId },
      orderBy: [{ status: 'asc' }, { severity: 'asc' }, { detectedAt: 'desc' }],
    }),
    prisma.nidhiReleaseManifest.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId },
      orderBy: [{ revision: 'desc' }, { createdAt: 'desc' }],
      take: 15,
    }),
    prisma.nidhiUatEvidenceRecord.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    prisma.nidhiExecutionIntent.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId,
        status: { in: ['PENDING_RECONCILIATION', 'CONFLICT_HELD', 'FAILED'] },
      },
      orderBy: { updatedAt: 'desc' },
      take: 25,
      select: {
        id: true,
        idempotencyKey: true,
        providerIntentRef: true,
        productKind: true,
        operationType: true,
        amount: true,
        status: true,
        executionMode: true,
        businessDate: true,
        updatedAt: true,
      },
    }),
    prisma.nidhiPaymentWebhookEvent.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId,
        processingStatus: { in: ['CONFLICT_HELD', 'REJECTED'] },
      },
      orderBy: { receivedAt: 'desc' },
      take: 25,
      select: {
        id: true,
        providerEventId: true,
        providerIntentRef: true,
        eventStatus: true,
        processingStatus: true,
        rejectionReason: true,
        receivedAt: true,
      },
    }),
    prisma.auditLog.findMany({
      where: { tenantId: actor.tenantId },
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        action: true,
        entityType: true,
        entityId: true,
        createdAt: true,
      },
    }),
  ]);

  const branchActor = { ...actor, branchId };
  const { sec06 } = evalOut.upstream.phase2;
  const [ledgerReconciled, bankReconciled] = await Promise.all([
    hasCurrentNidhiLedgerReconciliation(branchActor, parseBusinessDayUtc(evalOut.businessDate)),
    hasApprovedBankReconciliation(branchActor, evalOut.businessDate, {
      bankAccounts: sec06.proposedBanks,
      reconciliations: sec06.reconciliations,
    }),
  ]);
  const openCriticalDefects = blockers.filter(
    (b) => b.status !== 'RESOLVED' && (b.severity === 'CRITICAL' || b.severity === 'BLOCKER'),
  ).length;
  const prodReadiness = evaluateProductionReadinessReport({
    reconciliationReady: ledgerReconciled && bankReconciled &&
      sec06.trialBalance.totalDebit === sec06.trialBalance.totalCredit &&
      evalOut.metrics.pendingIntentsCount === 0,
    productReady: evalOut.gates.find((g) => g.gateKey === 'PRODUCT_FD_RD_SAVINGS_LENDING')?.state === 'EFFECTIVE',
    policiesApproved: evalOut.gates.find((g) => g.gateKey === 'DEPOSIT_LIMITS_CAPACITY')?.state === 'EFFECTIVE',
    accountingConfigured: evalOut.gates.find((g) => g.gateKey === 'BANK_COA_PERIOD_TELLER')?.state === 'EFFECTIVE',
    mandatoryCriteriaPassed: uatRecords.some((u) => u.status === 'PASS'),
    openCriticalDefects,
    providerCertified: false,
    exactBuildAccepted: false,
  });

  return {
    businessDate: evalOut.businessDate,
    branchId,
    evaluatedAt: evalOut.evaluatedAt,
    sandboxOnly: true as const,
    productionFinancialExecution: evalOut.productionFinancialExecution,
    buildMeta: CURRENT_PHASE5_BUILD_META,
    gates: evalOut.gates,
    operationMatrix: evalOut.operationMatrix,
    metrics: evalOut.metrics,
    rdComparatorParity: evalOut.rdComparatorParity,
    blockers: blockers.map((b) => ({
      ...b,
      detectedAt: b.detectedAt.toISOString(),
      reEvaluatedAt: b.reEvaluatedAt?.toISOString() ?? null,
      resolvedAt: b.resolvedAt?.toISOString() ?? null,
    })),
    manifests: manifests.map((m) => ({
      ...m,
      submittedAt: m.submittedAt?.toISOString() ?? null,
      approvedAt: m.approvedAt?.toISOString() ?? null,
      revokedAt: m.revokedAt?.toISOString() ?? null,
      expiresAt: m.expiresAt?.toISOString() ?? null,
      createdAt: m.createdAt.toISOString(),
    })),
    uatRecords: uatRecords.map((u) => ({
      ...u,
      businessDate: asIso(u.businessDate) ?? '',
      reviewedAt: u.reviewedAt?.toISOString() ?? null,
      createdAt: u.createdAt.toISOString(),
    })),
    supportTriage: {
      heldIntents: supportIntents.map((i) => ({
        ...i,
        amount: i.amount.toFixed(2),
        businessDate: asIso(i.businessDate) ?? '',
        updatedAt: i.updatedAt.toISOString(),
      })),
      webhookAlerts: supportWebhooks.map((w) => ({
        ...w,
        receivedAt: w.receivedAt.toISOString(),
      })),
      recentAudits: recentAudits.map((a) => ({
        ...a,
        createdAt: a.createdAt.toISOString(),
      })),
    },
    prodReadiness,
  };
}

export async function dispatchPhase5Action(actor: NidhiPolicyActor, body: Record<string, unknown>) {
  const action = String(body.action ?? '').trim();

  switch (action) {
    case 'evaluateAndSyncBlockers':
      return syncOperationalBlockersFromEvaluation(
        actor,
        typeof body.businessDate === 'string' ? body.businessDate : undefined,
        typeof body.branchId === 'string' ? body.branchId : undefined,
      );
    case 'attemptManualBlockerClose':
      return attemptManualBlockerClose(actor, String(body.blockerId ?? ''));
    case 'markGateReviewedNa':
      return markGateReviewedNa(actor, {
        gateKey: String(body.gateKey ?? ''),
        reason: String(body.reason ?? ''),
        branchId: typeof body.branchId === 'string' ? body.branchId : undefined,
      });
    case 'recordUatEvidence':
      return recordUatEvidenceRecord(
        actor,
        body.evidence as Parameters<typeof recordUatEvidenceRecord>[1],
      );
    case 'draftReleaseManifest':
      return draftReleaseManifest(
        actor,
        body.manifest as Parameters<typeof draftReleaseManifest>[1],
      );
    case 'submitReleaseManifest':
      return submitReleaseManifest(actor, String(body.manifestId ?? ''));
    case 'reviewReleaseManifest':
      return reviewReleaseManifest(actor, {
        manifestId: String(body.manifestId ?? ''),
        decision: (String(body.decision ?? 'HOLD') === 'APPROVE_SCOPED' ? 'APPROVE_SCOPED' : 'HOLD'),
        reason: typeof body.reason === 'string' ? body.reason : undefined,
        productionAuthorized: typeof body.productionAuthorized === 'boolean' ? body.productionAuthorized : undefined,
      });
    case 'revokeReleaseManifest':
      return revokeReleaseManifest(actor, {
        manifestId: String(body.manifestId ?? ''),
        reason: String(body.reason ?? ''),
      });
    // Delegate Phase 4 savings/lending remediation links only through canonical Phase 4 handlers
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
    default:
      throw new Error('NIDHI_PHASE5_ACTION_UNKNOWN');
  }
}
