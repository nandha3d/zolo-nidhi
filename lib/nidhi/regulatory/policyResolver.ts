import type { Prisma, PrismaClient } from '@prisma/client';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { parseBusinessDateUtc, resolveEffectivePolicyContextInTx } from './effectiveContext';
import {
  evaluateOverrideComplianceStatus,
  type ProfessionalReviewEvidenceEntry,
  type RequiredProfessionalReviewSlot,
  type StatutoryOverrideComplianceStatus,
  type StatutoryOverrideScopeType,
  type StatutoryOverrideType,
  type StatutoryOverrideWorkflowStatus,
} from './statutoryOverride';

type DbLike = Prisma.TransactionClient | PrismaClient;

const SCOPE_PRECEDENCE: Record<StatutoryOverrideScopeType, number> = {
  TRANSACTION: 60,
  BRANCH: 50,
  PRODUCT: 40,
  PRODUCT_CATEGORY: 30,
  POLICY_VERSION: 20,
  COMPANY: 10,
};

export const STATUTORY_CONFLICT_WARNING =
  'Your proposed configuration conflicts with an applicable statutory rule. A statutory override request and additional authorization are required.';

export type ResolvedGovernancePolicy = {
  valueDate: string;
  statutoryRuleCode: string;
  originalStatutoryValue: unknown;
  effectiveValue: unknown;
  companyPolicyVersionId: string | null;
  productVersionId: string | null;
  contractualTermsPreserved: boolean;
  appliedOverride: {
    id: string;
    overrideCode: string;
    versionNumber: number;
    overrideType: StatutoryOverrideType;
    scopeType: StatutoryOverrideScopeType;
    scopeTargetRef: string | null;
    effectiveFrom: string;
    effectiveTo: string | null;
    workflowStatus: StatutoryOverrideWorkflowStatus;
    complianceStatus: StatutoryOverrideComplianceStatus;
    overrideValue: unknown;
    originalValue: unknown;
    subject: string | undefined;
  } | null;
  configurationApproved: boolean;
  simulationEligible: boolean;
  liveTransactionEligible: boolean;
  complianceStatus: StatutoryOverrideComplianceStatus;
  auditTrace: string[];
};

export type OverrideMatchCandidate = {
  id: string;
  tenantId: string;
  appType: string;
  branchId: string | null;
  overrideCode: string;
  versionNumber: number;
  scopeType: string;
  scopeTargetRef: string | null;
  statutoryRuleCode: string;
  overrideType: string;
  overrideSubject?: string;
  applicableBranchesJson?: unknown;
  applicableProductTypesJson?: unknown;
  originalStatutoryValueJson: unknown;
  proposedOverrideValueJson: unknown;
  legalRegulatoryBasis: string | null;
  requiredReviewsJson: unknown;
  professionalReviewsJson: unknown;
  workflowStatus: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
};

/**
 * Pure selector picking the highest-precedence active, non-expired override matching
 * the requested scope. Never allows cross-company leakage.
 */
export function selectApplicableOverride(
  candidates: readonly OverrideMatchCandidate[],
  scope: {
    tenantId: string;
    appType: string;
    branchId?: string | null;
    productCategory?: string | null;
    productId?: string | null;
    policyVersionId?: string | null;
    transactionId?: string | null;
  },
  statutoryRuleCode: string,
  valueDate: string,
): OverrideMatchCandidate | null {
  const matching = candidates.filter((row) => {
    if (row.tenantId !== scope.tenantId || row.appType !== scope.appType) return false;
    if (row.statutoryRuleCode !== statutoryRuleCode) return false;
    if (row.workflowStatus !== 'ACTIVE') return false;
    const fromIso = row.effectiveFrom.toISOString().slice(0, 10);
    const toIso = row.effectiveTo ? row.effectiveTo.toISOString().slice(0, 10) : null;
    if (valueDate < fromIso) return false;
    if (toIso !== null && valueDate >= toIso) return false;

    if (row.branchId && row.branchId !== scope.branchId) return false;
    for (const [limits, value] of [
      [row.applicableBranchesJson, scope.branchId],
      [row.applicableProductTypesJson, scope.productCategory],
    ] as const) {
      if (limits != null && (!Array.isArray(limits) || (limits.length && (!value || !limits.includes(value))))) return false;
    }
    const st = row.scopeType as StatutoryOverrideScopeType;
    if (st === 'COMPANY') return true;
    if (st === 'POLICY_VERSION') return Boolean(scope.policyVersionId && row.scopeTargetRef === scope.policyVersionId);
    if (st === 'PRODUCT_CATEGORY') return Boolean(scope.productCategory && row.scopeTargetRef === scope.productCategory);
    if (st === 'PRODUCT') return Boolean(scope.productId && row.scopeTargetRef === scope.productId);
    if (st === 'BRANCH') return Boolean(scope.branchId && (row.scopeTargetRef ?? row.branchId) === scope.branchId);
    if (st === 'TRANSACTION') return Boolean(scope.transactionId && row.scopeTargetRef === scope.transactionId);
    return false;
  });

  if (matching.length === 0) return null;
  matching.sort((a, b) => {
    const rankDiff =
      (SCOPE_PRECEDENCE[b.scopeType as StatutoryOverrideScopeType] ?? 0) -
      (SCOPE_PRECEDENCE[a.scopeType as StatutoryOverrideScopeType] ?? 0);
    if (rankDiff !== 0) return rankDiff;
    const effDiff = b.effectiveFrom.getTime() - a.effectiveFrom.getTime();
    if (effDiff !== 0) return effDiff;
    return b.versionNumber - a.versionNumber;
  });
  return matching[0];
}

/**
 * Extends the existing effective policy context resolver (`effectiveContext.ts`)
 * with deterministic statutory-override resolution.
 *
 * Resolution order:
 * 1. Applicable statutory rule version (from effectiveContext)
 * 2. Applicable active, non-expired, non-revoked statutory override
 * 3. Applicable company policy version
 * 4. Product-specific configuration
 * 5. Pinned contractual terms (never retroactively overwritten)
 */
export async function resolveGovernancePolicyInTx(
  db: DbLike,
  scope: {
    tenantId: string;
    appType?: string;
    branchId?: string | null;
    productCategory?: string | null;
    productId?: string | null;
    policyVersionId?: string | null;
    transactionId?: string | null;
  },
  input: {
    statutoryRuleCode: string;
    originalStatutoryValue: unknown;
    companyPolicyValue?: unknown;
    valueDate: string;
    contractualTermsPreserved?: boolean;
    mode?: 'SANDBOX' | 'PROFESSIONAL';
  },
): Promise<ResolvedGovernancePolicy> {
  const appType = scope.appType ?? NIDHI_APP_TYPE;
  const auditTrace: string[] = [];

  const effectiveCtx = await resolveEffectivePolicyContextInTx(
    db,
    { tenantId: scope.tenantId, appType },
    { valueDate: input.valueDate, mode: input.mode ?? 'SANDBOX' },
  );
  auditTrace.push(`EFFECTIVE_CONTEXT:${effectiveCtx.effectiveStatus}:${effectiveCtx.operationalEligibility}`);

  const policyVersionId = scope.policyVersionId ?? effectiveCtx.policy?.id ?? null;
  const valueDate = parseBusinessDateUtc(input.valueDate);
  const approved = effectiveCtx.effectiveStatus === 'ACTIVE' && policyVersionId === effectiveCtx.policy?.id;
  const professional = approved && effectiveCtx.operationalEligibility === 'ELIGIBLE_PROFESSIONAL';
  const simulationEligible = professional || (approved && effectiveCtx.operationalEligibility === 'ELIGIBLE_SANDBOX_SIMULATION');
  const liveEligible = professional && input.mode === 'PROFESSIONAL' && input.contractualTermsPreserved !== false;

  const overrides = await db.nidhiStatutoryOverride.findMany({
    where: {
      tenantId: scope.tenantId,
      appType,
      statutoryRuleCode: input.statutoryRuleCode,
      workflowStatus: 'ACTIVE',
      effectiveFrom: { lte: valueDate },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: valueDate } }],
    },
    orderBy: [{ effectiveFrom: 'desc' }, { versionNumber: 'desc' }, { id: 'asc' }],
  });

  const matched = selectApplicableOverride(
    overrides,
    { ...scope, appType, policyVersionId },
    input.statutoryRuleCode,
    input.valueDate,
  );

  if (!matched) {
    auditTrace.push('OVERRIDE:NONE_ACTIVE');
    return {
      valueDate: input.valueDate,
      statutoryRuleCode: input.statutoryRuleCode,
      originalStatutoryValue: input.originalStatutoryValue,
      effectiveValue: input.companyPolicyValue ?? input.originalStatutoryValue,
      companyPolicyVersionId: policyVersionId,
      productVersionId: scope.productId ?? null,
      contractualTermsPreserved: input.contractualTermsPreserved ?? true,
      appliedOverride: null,
      configurationApproved: approved,
      simulationEligible,
      liveTransactionEligible: liveEligible,
      complianceStatus: 'COMPLIANT',
      auditTrace,
    };
  }

  const compliance = evaluateOverrideComplianceStatus({
    overrideType: matched.overrideType as StatutoryOverrideType,
    workflowStatus: matched.workflowStatus as StatutoryOverrideWorkflowStatus,
    requiredSlots: Array.isArray(matched.requiredReviewsJson)
      ? (matched.requiredReviewsJson as RequiredProfessionalReviewSlot[])
      : [],
    recordedReviews: Array.isArray(matched.professionalReviewsJson)
      ? (matched.professionalReviewsJson as ProfessionalReviewEvidenceEntry[])
      : [],
    effectiveFrom: matched.effectiveFrom.toISOString().slice(0, 10),
    effectiveTo: matched.effectiveTo ? matched.effectiveTo.toISOString().slice(0, 10) : null,
    asOfDate: input.valueDate,
    legalRegulatoryBasis: matched.legalRegulatoryBasis,
  });

  auditTrace.push(
    `OVERRIDE_APPLIED:${matched.overrideCode}:v${matched.versionNumber}:${matched.scopeType}:${compliance.complianceStatus}`,
  );

  return {
    valueDate: input.valueDate,
    statutoryRuleCode: input.statutoryRuleCode,
    originalStatutoryValue: input.originalStatutoryValue,
    effectiveValue: matched.proposedOverrideValueJson,
    companyPolicyVersionId: policyVersionId,
    productVersionId: scope.productId ?? null,
    contractualTermsPreserved: input.contractualTermsPreserved ?? true,
    appliedOverride: {
      id: matched.id,
      overrideCode: matched.overrideCode,
      versionNumber: matched.versionNumber,
      overrideType: matched.overrideType as StatutoryOverrideType,
      scopeType: matched.scopeType as StatutoryOverrideScopeType,
      scopeTargetRef: matched.scopeTargetRef,
      effectiveFrom: matched.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: matched.effectiveTo ? matched.effectiveTo.toISOString().slice(0, 10) : null,
      workflowStatus: matched.workflowStatus as StatutoryOverrideWorkflowStatus,
      complianceStatus: compliance.complianceStatus,
      overrideValue: matched.proposedOverrideValueJson,
      originalValue: matched.originalStatutoryValueJson,
      subject: matched.overrideSubject,
    },
    configurationApproved: approved,
    simulationEligible: simulationEligible && compliance.simulationEligible,
    liveTransactionEligible: liveEligible && compliance.liveTransactionEligible,
    complianceStatus: compliance.complianceStatus,
    auditTrace,
  };
}
