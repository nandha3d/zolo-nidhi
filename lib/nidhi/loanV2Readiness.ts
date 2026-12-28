import type { Prisma } from '@prisma/client';
import { resolveNidhiAuthorityRoleInTx } from './authority';
import { depositCalendarDay } from './deposits/calculation';
import { nidhiLoanCalculationV2Schema } from './lendingCalculationV2';
import type { NidhiPolicyActor } from './policyStore';

type Scope = Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;
type Tx = Prisma.TransactionClient;

export type LoanGeneration = 'LOAN_V2' | 'LEGACY';

export type LoanV2ReadinessReasonCode =
  | 'NIDHI_V2_ONLY_FLAG_OFF'
  | 'NIDHI_V2_SCHEME_MISSING'
  | 'NIDHI_V2_TERMS_UNAPPROVED'
  | 'NIDHI_V2_POLICY_MISSING'
  | 'NIDHI_V2_APPLICABILITY_MISSING'
  | 'NIDHI_V2_POSTING_MAPPING_MISSING'
  | 'NIDHI_V2_AUTHORIZED_ROLES_MISSING'
  | 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED';

export interface LoanV2ReadinessInput {
  v2OnlyFlagEnabled: boolean;
  hasActiveReviewedScheme: boolean;
  hasApprovedLendingTerms: boolean;
  hasActivePolicyVersion: boolean;
  hasApprovedApplicabilityProfile: boolean;
  hasInterestIncomeAccountMapping: boolean;
  hasDistinctMakerAndChecker: boolean;
  requireFlagEnabled?: boolean;
}

export interface LoanV2ReadinessResult {
  ready: boolean;
  reasons: LoanV2ReadinessReasonCode[];
}

const INTEREST_INCOME_SETTING_KEY = 'nidhi_v2_loan_interest_income';

/**
 * Pure Phase 1 readiness evaluator. Every prerequisite must pass explicitly;
 * there is no fallback to legacy origination on failure.
 */
export function evaluateLoanV2OriginationReadiness(input: LoanV2ReadinessInput): LoanV2ReadinessResult {
  const reasons: LoanV2ReadinessReasonCode[] = [];
  if (input.requireFlagEnabled !== false && !input.v2OnlyFlagEnabled) {
    reasons.push('NIDHI_V2_ONLY_FLAG_OFF');
  }
  if (!input.hasActiveReviewedScheme) reasons.push('NIDHI_V2_SCHEME_MISSING');
  if (!input.hasApprovedLendingTerms) reasons.push('NIDHI_V2_TERMS_UNAPPROVED');
  if (!input.hasActivePolicyVersion) reasons.push('NIDHI_V2_POLICY_MISSING');
  if (!input.hasApprovedApplicabilityProfile) reasons.push('NIDHI_V2_APPLICABILITY_MISSING');
  if (!input.hasInterestIncomeAccountMapping) reasons.push('NIDHI_V2_POSTING_MAPPING_MISSING');
  if (!input.hasDistinctMakerAndChecker) reasons.push('NIDHI_V2_AUTHORIZED_ROLES_MISSING');
  return { ready: reasons.length === 0, reasons };
}

/**
 * Persisted contract always determines servicing generation, independent of
 * current origination feature flags (Phase 1 exit rule).
 */
export function resolveLoanGenerationFromContract(
  secured: { schemeVersionId: string | null } | null | undefined,
): LoanGeneration {
  return secured?.schemeVersionId ? 'LOAN_V2' : 'LEGACY';
}

/**
 * Bind in-flight application drafts strictly to LOAN_V2.
 * Legacy drafts without an explicit V2 schemeVersionId are rejected.
 */
export function resolveDraftGeneration(draft: {
  schemeVersionId?: string | null;
  generation?: LoanGeneration | null;
}): LoanGeneration {
  if (draft.generation === 'LEGACY') {
    throw new Error('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');
  }
  if (!draft.schemeVersionId) {
    throw new Error('NIDHI_LOAN_V2_SCHEME_REQUIRED');
  }
  return 'LOAN_V2';
}

export async function isLoanV2OnlyOriginationEnabled(
  _tx: Pick<Tx, 'appSetting'>,
  _tenantId: string,
): Promise<boolean> {
  void _tx;
  void _tenantId;
  return true;
}

export async function readLoanV2OriginationReadinessInTx(
  tx: Tx,
  scope: Scope,
  businessDate: string,
  collateralClass?: 'GOLD' | 'PROPERTY' | 'FD_LIEN',
): Promise<LoanV2ReadinessResult> {
  const date = depositCalendarDay(businessDate);
  const [v2OnlyFlagEnabled, schemeRows, termsRow, policyRow, applicabilityRow, interestSetting, staffRows] =
    await Promise.all([
      isLoanV2OnlyOriginationEnabled(tx, scope.tenantId),
      tx.nidhiLoanSchemeVersion.findMany({
        where: {
          tenantId: scope.tenantId,
          appType: scope.appType,
          branchId: scope.branchId,
          pricingMethod: 'REDUCING_BALANCE_V2',
          status: 'ACTIVE',
          retiredAt: null,
          approvedAt: { not: null },
          effectiveFrom: { lte: date },
          effectiveTo: { gt: date },
          ...(collateralClass ? { collateralClass } : {}),
        },
        select: { id: true, makerId: true, checkerId: true, calculationTermsJson: true },
        take: 20,
      }),
      tx.nidhiLendingPolicyTerms.findFirst({
        where: {
          tenantId: scope.tenantId,
          appType: scope.appType,
          approvedAt: { not: null },
          ...(collateralClass ? { collateralClass } : {}),
          policyVersion: {
            approval: { isNot: null },
            appliesFrom: { lte: date },
            appliesUntil: { gt: date },
          },
        },
        select: { id: true, makerId: true, checkerId: true },
      }),
      tx.nidhiPolicyVersion.findFirst({
        where: {
          tenantId: scope.tenantId,
          appType: scope.appType,
          approval: { isNot: null },
          appliesFrom: { lte: date },
          appliesUntil: { gt: date },
        },
        select: { id: true },
      }),
      tx.nidhiCompanyApplicabilityProfile.findFirst({
        where: { tenantId: scope.tenantId, appType: scope.appType, approvedAt: { not: null } },
        select: { id: true },
      }),
      tx.appSetting.findUnique({
        where: { tenantId_key: { tenantId: scope.tenantId, key: INTEREST_INCOME_SETTING_KEY } },
        select: { value: true },
      }),
      tx.user.findMany({
        where: {
          tenantId: scope.tenantId,
          appType: scope.appType,
          role: { in: ['admin', 'superadmin'] },
          status: 'active',
          deletedAt: null,
        },
        select: { id: true },
        take: 50,
      }),
    ]);

  const hasActiveReviewedScheme = schemeRows.some((row) => {
    if (!row.checkerId || row.checkerId === row.makerId) return false;
    const parsed = nidhiLoanCalculationV2Schema.safeParse(row.calculationTermsJson);
    return Boolean(parsed.success && parsed.data.servicing);
  });

  const hasInterestIncomeAccountMapping = interestSetting?.value
    ? Boolean(
        await tx.account.findFirst({
          where: {
            tenantId: scope.tenantId,
            code: interestSetting.value,
            isActive: true,
            deletedAt: null,
            classType: 'income',
          },
          select: { id: true },
        }),
      )
    : false;

  const makers = new Set<string>();
  const checkers = new Set<string>();
  for (const user of staffRows) {
    const role = await resolveNidhiAuthorityRoleInTx(tx, {
      tenantId: scope.tenantId,
      branchId: scope.branchId,
      userId: user.id,
    });
    if (role === 'maker') makers.add(user.id);
    if (role === 'checker') checkers.add(user.id);
  }
  const hasDistinctMakerAndChecker = [...makers].some((makerId) =>
    [...checkers].some((checkerId) => checkerId !== makerId),
  );

  return evaluateLoanV2OriginationReadiness({
    v2OnlyFlagEnabled,
    hasActiveReviewedScheme,
    hasApprovedLendingTerms: Boolean(termsRow?.checkerId && termsRow.checkerId !== termsRow.makerId),
    hasActivePolicyVersion: Boolean(policyRow),
    hasApprovedApplicabilityProfile: Boolean(applicabilityRow),
    hasInterestIncomeAccountMapping,
    hasDistinctMakerAndChecker,
    requireFlagEnabled: false,
  });
}

/**
 * Throws with the first missing prerequisite when V2-only origination is
 * active or explicitly required. Never falls back to legacy origination.
 */
export async function assertLoanV2OnlyOriginationReady(
  tx: Tx,
  scope: Scope,
  businessDate: string,
  collateralClass?: 'GOLD' | 'PROPERTY' | 'FD_LIEN',
): Promise<LoanV2ReadinessResult> {
  const readiness = await readLoanV2OriginationReadinessInTx(tx, scope, businessDate, collateralClass);
  if (!readiness.ready) {
    throw new Error(readiness.reasons[0] ?? 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');
  }
  return readiness;
}

/**
 * Legacy loan origination is permanently disabled. Existing sanctioned loans
 * (`isExistingSanction: true`) remain permitted for funding/audit only.
 */
export async function assertLegacyOriginationPermitted(
  _tx: Pick<Tx, 'appSetting'>,
  _scope: Pick<Scope, 'tenantId'>,
  context?: { isExistingSanction?: boolean; boundGeneration?: LoanGeneration },
): Promise<void> {
  void _tx;
  void _scope;
  if (context?.isExistingSanction) return;
  throw new Error('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');
}
