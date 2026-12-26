import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import {
  resolveNidhiProfessionalDesignationsInTx,
  resolveNidhiStaffAuthoritiesInTx,
} from '@/lib/nidhi/authority';
import {
  assertNidhiGovernancePermission,
  resolveNidhiGovernancePermissions,
  type NidhiGovernancePermissionMap,
} from '@/lib/nidhi/governancePermissions';
import { isProductionFinancialExecutionEnabled } from '@/lib/nidhi/execution/router';
import { formatIndiaBusinessDate, isValidBusinessDate, parseBusinessDateUtc } from './effectiveContext';

export const OVERRIDE_TYPES = [
  'REGULATORY_AMENDMENT',
  'TRANSITIONAL_PROVISION',
  'STATUTORY_EXEMPTION',
  'REGULATORY_ORDER',
  'LEGAL_INTERPRETATION',
  'COMPANY_EXCEPTION',
  'OTHER',
] as const;
export type StatutoryOverrideType = (typeof OVERRIDE_TYPES)[number];

export const OVERRIDE_SUBJECTS = [
  'PREMATURE_CLOSURE_STATUTORY',
  'STATUTORY_INTEREST_ELIGIBILITY',
  'DEPOSIT_INTEREST_RATE',
  'AUDITED_NOF_BASIS',
  'DEPOSIT_TO_NOF_RATIO',
  'LOAN_EXPOSURE_LIMITS',
  'TAX_AND_TDS_BASIS',
  'REGULATORY_INTERPRETATION',
  'EXCEPTIONAL_DEATH_CLAIM',
] as const;
export type StatutoryOverrideSubject = (typeof OVERRIDE_SUBJECTS)[number];

export const OVERRIDE_SCOPE_TYPES = [
  'COMPANY',
  'PRODUCT_CATEGORY',
  'PRODUCT',
  'POLICY_VERSION',
  'BRANCH',
  'TRANSACTION',
] as const;
export type StatutoryOverrideScopeType = (typeof OVERRIDE_SCOPE_TYPES)[number];

export const OVERRIDE_WORKFLOW_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'STATUTORY_CONFLICT_IDENTIFIED',
  'PROFESSIONAL_REVIEW',
  'COMPANY_AUTHORITY_APPROVAL',
  'AUTHORIZED_CHECKER_APPROVAL',
  'APPROVED',
  'ACTIVE',
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
  'REVOKED',
  'SUPERSEDED',
] as const;
export type StatutoryOverrideWorkflowStatus = (typeof OVERRIDE_WORKFLOW_STATUSES)[number];

export const OVERRIDE_COMPLIANCE_STATUSES = [
  'COMPLIANT',
  'VERIFIED_STATUTORY_EXCEPTION',
  'PENDING_COMPLIANCE_REVIEW',
  'NON_COMPLIANT_DEVIATION',
  'EXPIRED_EXCEPTION',
] as const;
export type StatutoryOverrideComplianceStatus = (typeof OVERRIDE_COMPLIANCE_STATUSES)[number];

export type RequiredProfessionalReviewSlot =
  | 'CA'
  | 'CS_OR_COMPLIANCE'
  | 'CS_OR_LEGAL'
  | 'LEGAL_OR_CS';

export type ProfessionalReviewEvidenceEntry = {
  id: string;
  slot: RequiredProfessionalReviewSlot;
  discipline: 'CA' | 'CS' | 'COMPLIANCE' | 'LEGAL';
  mode: 'IN_APP_REVIEWER' | 'EXTERNAL_UPLOADED_EVIDENCE';
  reviewerUserId: string | null;
  reviewerName: string;
  registrationNo: string | null;
  decision: 'APPROVED' | 'REJECTED' | 'CONDITIONAL';
  opinionSupportsLegality: boolean;
  summaryNotes: string;
  evidenceRef: string | null;
  evidenceHash: string | null;
  recordedById: string;
  recordedAt: string;
};

export type SupportingDocumentRef = {
  label: string;
  ref: string;
  sha256: string;
};

export type StatutoryOverrideActor = {
  tenantId: string;
  appType: string;
  branchId: string;
  userId: string;
  role: string;
  isReadOnlyViewer?: boolean;
};

const REQUIRED_REVIEW_MATRIX: Record<StatutoryOverrideSubject, RequiredProfessionalReviewSlot[]> = {
  PREMATURE_CLOSURE_STATUTORY: ['CS_OR_LEGAL'],
  STATUTORY_INTEREST_ELIGIBILITY: ['CS_OR_LEGAL', 'CA'],
  DEPOSIT_INTEREST_RATE: ['CS_OR_COMPLIANCE', 'CA'],
  AUDITED_NOF_BASIS: ['CA'],
  DEPOSIT_TO_NOF_RATIO: ['CA', 'CS_OR_COMPLIANCE'],
  LOAN_EXPOSURE_LIMITS: ['CA', 'CS_OR_COMPLIANCE'],
  TAX_AND_TDS_BASIS: ['CA'],
  REGULATORY_INTERPRETATION: ['CS_OR_LEGAL'],
  EXCEPTIONAL_DEATH_CLAIM: ['LEGAL_OR_CS'],
};

const LEGAL_BASIS_OVERRIDE_TYPES = new Set<StatutoryOverrideType>([
  'REGULATORY_AMENDMENT',
  'TRANSITIONAL_PROVISION',
  'STATUTORY_EXEMPTION',
  'REGULATORY_ORDER',
]);

export function resolveRequiredProfessionalReviews(
  subject: StatutoryOverrideSubject,
): RequiredProfessionalReviewSlot[] {
  return [...REQUIRED_REVIEW_MATRIX[subject]];
}

export function isSlotSatisfiedByDiscipline(
  slot: RequiredProfessionalReviewSlot,
  discipline: ProfessionalReviewEvidenceEntry['discipline'],
): boolean {
  if (slot === 'CA') return discipline === 'CA';
  if (slot === 'CS_OR_COMPLIANCE') return discipline === 'CS' || discipline === 'COMPLIANCE';
  if (slot === 'CS_OR_LEGAL') return discipline === 'CS' || discipline === 'LEGAL';
  if (slot === 'LEGAL_OR_CS') return discipline === 'LEGAL' || discipline === 'CS';
  return false;
}

export function areRequiredProfessionalReviewsComplete(
  requiredSlots: readonly RequiredProfessionalReviewSlot[],
  recorded: readonly ProfessionalReviewEvidenceEntry[],
): { complete: boolean; missingSlots: RequiredProfessionalReviewSlot[]; rejectedSlots: RequiredProfessionalReviewSlot[] } {
  const missingSlots: RequiredProfessionalReviewSlot[] = [];
  const rejectedSlots: RequiredProfessionalReviewSlot[] = [];
  for (const slot of requiredSlots) {
    const matches = recorded.filter(
      (entry) => entry.slot === slot && isSlotSatisfiedByDiscipline(slot, entry.discipline),
    );
    const latest = matches.at(-1);
    if (!latest) {
      missingSlots.push(slot);
    } else if (latest.decision === 'REJECTED') {
      rejectedSlots.push(slot);
    }
  }
  return {
    complete: requiredSlots.length > 0 && missingSlots.length === 0 && rejectedSlots.length === 0,
    missingSlots,
    rejectedSlots,
  };
}

export function evaluateOverrideComplianceStatus(input: {
  overrideType: StatutoryOverrideType;
  workflowStatus: StatutoryOverrideWorkflowStatus;
  requiredSlots: readonly RequiredProfessionalReviewSlot[];
  recordedReviews: readonly ProfessionalReviewEvidenceEntry[];
  effectiveFrom: string;
  effectiveTo: string | null;
  asOfDate: string;
  legalRegulatoryBasis?: string | null;
}): {
  complianceStatus: StatutoryOverrideComplianceStatus;
  simulationEligible: boolean;
  liveTransactionEligible: boolean;
  reasonCodes: string[];
} {
  const reasonCodes: string[] = [];
  const isExpiredByDate =
    input.effectiveTo !== null && input.asOfDate >= input.effectiveTo;
  const isNotYetEffective = input.asOfDate < input.effectiveFrom;

  if (
    input.workflowStatus === 'EXPIRED' ||
    input.workflowStatus === 'REVOKED' ||
    input.workflowStatus === 'SUPERSEDED' ||
    (input.workflowStatus === 'ACTIVE' && isExpiredByDate)
  ) {
    reasonCodes.push('OVERRIDE_INACTIVE_OR_EXPIRED');
    return {
      complianceStatus: 'EXPIRED_EXCEPTION',
      simulationEligible: false,
      liveTransactionEligible: false,
      reasonCodes,
    };
  }

  const reviewState = areRequiredProfessionalReviewsComplete(
    input.requiredSlots,
    input.recordedReviews,
  );
  if (!reviewState.complete) {
    if (reviewState.missingSlots.length > 0) {
      reasonCodes.push(`MISSING_PROFESSIONAL_REVIEW:${reviewState.missingSlots.join(',')}`);
    }
    if (reviewState.rejectedSlots.length > 0) {
      reasonCodes.push(`REJECTED_PROFESSIONAL_REVIEW:${reviewState.rejectedSlots.join(',')}`);
    }
    if (input.overrideType === 'COMPANY_EXCEPTION' || input.overrideType === 'OTHER') {
      reasonCodes.push('COMPANY_EXCEPTION_NOT_VERIFIED_COMPLIANT');
      return {
        complianceStatus: 'NON_COMPLIANT_DEVIATION',
        simulationEligible: input.workflowStatus === 'APPROVED' || input.workflowStatus === 'ACTIVE',
        liveTransactionEligible: false,
        reasonCodes,
      };
    }
    return {
      complianceStatus: 'PENDING_COMPLIANCE_REVIEW',
      simulationEligible: false,
      liveTransactionEligible: false,
      reasonCodes,
    };
  }

  const hasValidLegalBasis =
    LEGAL_BASIS_OVERRIDE_TYPES.has(input.overrideType) &&
    Boolean(input.legalRegulatoryBasis?.trim());
  const allOpinionsSupportLegality = input.requiredSlots.every((slot) => {
    const latest = input.recordedReviews
      .filter((entry) => entry.slot === slot && isSlotSatisfiedByDiscipline(slot, entry.discipline))
      .at(-1);
    return latest?.decision === 'APPROVED' && latest.opinionSupportsLegality === true;
  });

  const isFullyAuthorized =
    input.workflowStatus === 'APPROVED' || input.workflowStatus === 'ACTIVE';
  const isActiveToday =
    input.workflowStatus === 'ACTIVE' && !isNotYetEffective && !isExpiredByDate;

  if (input.overrideType === 'COMPANY_EXCEPTION' || input.overrideType === 'OTHER') {
    reasonCodes.push('INTERNAL_EXCEPTION_NON_COMPLIANT_DEVIATION');
    return {
      complianceStatus: 'NON_COMPLIANT_DEVIATION',
      simulationEligible: isFullyAuthorized,
      liveTransactionEligible: false,
      reasonCodes,
    };
  }

  if (input.overrideType === 'LEGAL_INTERPRETATION') {
    if (allOpinionsSupportLegality && Boolean(input.legalRegulatoryBasis?.trim())) {
      return {
        complianceStatus: 'VERIFIED_STATUTORY_EXCEPTION',
        simulationEligible: isFullyAuthorized,
        liveTransactionEligible: isActiveToday,
        reasonCodes: isActiveToday ? ['VERIFIED_LEGAL_INTERPRETATION'] : ['AWAITING_ACTIVE_WINDOW'],
      };
    }
    reasonCodes.push('LEGAL_INTERPRETATION_DOES_NOT_ESTABLISH_COMPLIANCE');
    return {
      complianceStatus: 'NON_COMPLIANT_DEVIATION',
      simulationEligible: isFullyAuthorized,
      liveTransactionEligible: false,
      reasonCodes,
    };
  }

  if (hasValidLegalBasis && allOpinionsSupportLegality) {
    return {
      complianceStatus: 'VERIFIED_STATUTORY_EXCEPTION',
      simulationEligible: isFullyAuthorized,
      liveTransactionEligible: isActiveToday,
      reasonCodes: isActiveToday ? ['VERIFIED_STATUTORY_BASIS'] : ['AWAITING_ACTIVE_WINDOW'],
    };
  }

  reasonCodes.push('UNVERIFIED_LEGAL_BASIS_OR_CONDITIONAL_OPINION');
  return {
    complianceStatus: 'NON_COMPLIANT_DEVIATION',
    simulationEligible: isFullyAuthorized,
    liveTransactionEligible: false,
    reasonCodes,
  };
}

const ALLOWED_TRANSITIONS: Record<StatutoryOverrideWorkflowStatus, StatutoryOverrideWorkflowStatus[]> = {
  DRAFT: ['SUBMITTED', 'CANCELLED'],
  SUBMITTED: ['STATUTORY_CONFLICT_IDENTIFIED', 'PROFESSIONAL_REVIEW', 'REJECTED', 'CANCELLED'],
  STATUTORY_CONFLICT_IDENTIFIED: ['PROFESSIONAL_REVIEW', 'REJECTED', 'CANCELLED'],
  PROFESSIONAL_REVIEW: ['COMPANY_AUTHORITY_APPROVAL', 'REJECTED', 'CANCELLED'],
  COMPANY_AUTHORITY_APPROVAL: ['AUTHORIZED_CHECKER_APPROVAL', 'REJECTED', 'CANCELLED'],
  AUTHORIZED_CHECKER_APPROVAL: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['ACTIVE', 'REVOKED', 'CANCELLED'],
  ACTIVE: ['EXPIRED', 'REVOKED', 'SUPERSEDED'],
  REJECTED: ['DRAFT'],
  CANCELLED: [],
  EXPIRED: [],
  REVOKED: [],
  SUPERSEDED: [],
};

export function validateOverrideTransition(
  from: StatutoryOverrideWorkflowStatus,
  to: StatutoryOverrideWorkflowStatus,
): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function computeOverrideCanonicalDigest(input: {
  tenantId: string;
  overrideCode: string;
  versionNumber: number;
  scopeType: string;
  scopeTargetRef: string | null;
  statutoryRuleCode: string;
  statutorySourceRef: string;
  overrideSubject: string;
  overrideType: string;
  originalStatutoryValue: unknown;
  proposedOverrideValue: unknown;
  effectiveFrom: string;
  effectiveTo: string | null;
}): string {
  const sortDeep = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(sortDeep);
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.keys(node as Record<string, unknown>)
          .sort()
          .map((key) => [key, sortDeep((node as Record<string, unknown>)[key])]),
      );
    }
    return node;
  };
  return createHash('sha256').update(JSON.stringify(sortDeep(input))).digest('hex');
}

const overrideFields = z.object({
  overrideCode: z.string().trim().regex(/^[A-Z0-9][A-Z0-9_.-]{2,63}$/i),
  supersedesOverrideId: z.string().trim().min(1).max(128).nullable().optional(),
  scopeType: z.enum(OVERRIDE_SCOPE_TYPES),
  scopeTargetRef: z.string().trim().max(191).nullable().optional(),
  statutoryRuleCode: z.string().trim().min(2).max(64),
  statutorySourceRef: z.string().trim().min(2).max(191),
  overrideSubject: z.enum(OVERRIDE_SUBJECTS),
  overrideType: z.enum(OVERRIDE_TYPES),
  originalStatutoryValue: z.unknown(),
  proposedOverrideValue: z.unknown(),
  reason: z.string().trim().min(8).max(2000),
  legalRegulatoryBasis: z.string().trim().max(2000).nullable().optional(),
  businessJustification: z.string().trim().min(8).max(2000),
  financialImpact: z.string().trim().max(2000).nullable().optional(),
  applicableProductTypes: z.array(z.string().trim().min(1).max(32)).max(10).nullable().optional(),
  applicableBranches: z.array(z.string().trim().min(1).max(191)).max(50).nullable().optional(),
  effectiveFrom: z.iso.date(),
  effectiveTo: z.iso.date().nullable().optional(),
  boardResolutionRef: z.string().trim().max(191).nullable().optional(),
  delegatedAuthorityRef: z.string().trim().max(191).nullable().optional(),
  authorityEvidenceHash: z.string().trim().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
  supportingDocuments: z
    .array(
      z.object({
        label: z.string().trim().min(2).max(191),
        ref: z.string().trim().min(2).max(191),
        sha256: z.string().trim().regex(/^[a-f0-9]{64}$/i),
      }),
    )
    .max(20)
    .nullable()
    .optional(),
}).strict();

export const overridePatchSchema = overrideFields.omit({
  overrideCode: true, supersedesOverrideId: true,
}).partial();

export const createOverrideInputSchema = overrideFields.refine(
  (v) => !v.effectiveTo || v.effectiveTo > v.effectiveFrom,
  { message: 'NIDHI_OVERRIDE_EFFECTIVE_WINDOW_INVALID' },
);

export const recordProfessionalReviewInputSchema = z.object({
  overrideId: z.string().trim().min(1).max(128),
  slot: z.enum(['CA', 'CS_OR_COMPLIANCE', 'CS_OR_LEGAL', 'LEGAL_OR_CS']),
  discipline: z.enum(['CA', 'CS', 'COMPLIANCE', 'LEGAL']),
  mode: z.enum(['IN_APP_REVIEWER', 'EXTERNAL_UPLOADED_EVIDENCE']),
  reviewerName: z.string().trim().min(2).max(191),
  registrationNo: z.string().trim().max(128).nullable().optional(),
  decision: z.enum(['APPROVED', 'REJECTED', 'CONDITIONAL']),
  opinionSupportsLegality: z.boolean(),
  summaryNotes: z.string().trim().min(8).max(2000),
  evidenceRef: z.string().trim().max(191).nullable().optional(),
  evidenceHash: z.string().trim().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
}).strict();

export const authorityApprovalInputSchema = z.object({
  overrideId: z.string().trim().min(1).max(128),
  boardResolutionRef: z.string().trim().max(191).nullable().optional(),
  delegatedAuthorityRef: z.string().trim().max(191).nullable().optional(),
  authorityEvidenceHash: z.string().trim().regex(/^[a-f0-9]{64}$/i),
  notes: z.string().trim().max(1000).optional(),
}).strict().refine(
  (v) => Boolean(v.boardResolutionRef?.trim() || v.delegatedAuthorityRef?.trim()),
  { message: 'NIDHI_OVERRIDE_BOARD_OR_DELEGATION_REF_REQUIRED' },
);

type DbLike = PrismaClient | Prisma.TransactionClient;

export function overrideBranchFilter(branchId: string): Prisma.NidhiStatutoryOverrideWhereInput {
  return {
    AND: [
      { OR: [{ branchId: null }, { branchId }] },
      { OR: [{ scopeType: { not: 'BRANCH' } }, { scopeTargetRef: branchId }, { scopeTargetRef: null, branchId }] },
      { OR: [
        { applicableBranchesJson: { equals: Prisma.AnyNull } },
        { applicableBranchesJson: { equals: [] } },
        { applicableBranchesJson: { array_contains: [branchId] } },
      ] },
    ],
  };
}

function normalizeTarget(branchId: string, type: string, target?: string | null, branches?: string[] | null) {
  if (branches?.some((id) => id !== branchId) || (type === 'BRANCH' && target && target !== branchId)) {
    throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
  }
  if (type === 'BRANCH') return branchId;
  if (type === 'COMPANY') return null;
  if (!target) throw new Error('NIDHI_OVERRIDE_SCOPE_TARGET_REQUIRED');
  return target;
}

async function resolveActorPermissions(
  db: DbLike,
  actor: StatutoryOverrideActor,
): Promise<NidhiGovernancePermissionMap & { disciplines: ProfessionalReviewEvidenceEntry['discipline'][] }> {
  const [auth, prof] = await Promise.all([
    resolveNidhiStaffAuthoritiesInTx(db, actor),
    resolveNidhiProfessionalDesignationsInTx(db, actor),
  ]);
  const isProductionMode = isProductionFinancialExecutionEnabled();
  const designations = isProductionMode ? prof.verifiedDesignations : prof.designations;
  const permissions = resolveNidhiGovernancePermissions({
    staffRole: actor.role,
    isReadOnlyViewer: Boolean(actor.isReadOnlyViewer),
    reviewerRole: auth.reviewerRole,
    isTeller: auth.isTeller,
    isManagementAuthority: auth.isManagementAuthority,
    isBranchManager: auth.isBranchManager,
    branchApprovalLimit: auth.branchApprovalLimit,
    designations: prof.designations,
    verifiedDesignations: prof.verifiedDesignations,
    isProductionMode,
  });
  const disciplines: ProfessionalReviewEvidenceEntry['discipline'][] = [];
  if (permissions['statutory_override.financial_review']) disciplines.push('CA');
  if (permissions['statutory_override.legal_review']) disciplines.push('LEGAL');
  if (permissions['statutory_override.compliance_review']) {
    if (designations.includes('company_secretary')) disciplines.push('CS');
    if (designations.includes('compliance_officer')) disciplines.push('COMPLIANCE');
  }
  return { ...permissions, disciplines };
}

function parseJsonArray<T>(raw: unknown): T[] {
  return Array.isArray(raw) ? (raw as T[]) : [];
}

function formatOverrideRecord(row: Prisma.NidhiStatutoryOverrideGetPayload<object>, asOfDate = formatIndiaBusinessDate()) {
  const expired = row.workflowStatus === 'ACTIVE' && row.effectiveTo != null &&
    row.effectiveTo.toISOString().slice(0, 10) <= asOfDate;
  return {
    id: row.id,
    tenantId: row.tenantId,
    appType: row.appType,
    branchId: row.branchId,
    overrideCode: row.overrideCode,
    versionNumber: row.versionNumber,
    supersedesOverrideId: row.supersedesOverrideId,
    policyCategory: row.policyCategory,
    scopeType: row.scopeType as StatutoryOverrideScopeType,
    scopeTargetRef: row.scopeTargetRef,
    statutoryRuleCode: row.statutoryRuleCode,
    statutorySourceRef: row.statutorySourceRef,
    overrideSubject: row.overrideSubject as StatutoryOverrideSubject,
    overrideType: row.overrideType as StatutoryOverrideType,
    originalStatutoryValue: row.originalStatutoryValueJson,
    proposedOverrideValue: row.proposedOverrideValueJson,
    reason: row.reason,
    legalRegulatoryBasis: row.legalRegulatoryBasis,
    businessJustification: row.businessJustification,
    financialImpact: row.financialImpact,
    applicableProductTypes: parseJsonArray<string>(row.applicableProductTypesJson),
    applicableBranches: parseJsonArray<string>(row.applicableBranchesJson),
    effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10),
    effectiveTo: row.effectiveTo ? row.effectiveTo.toISOString().slice(0, 10) : null,
    boardResolutionRef: row.boardResolutionRef,
    delegatedAuthorityRef: row.delegatedAuthorityRef,
    authorityEvidenceHash: row.authorityEvidenceHash,
    requiredReviews: parseJsonArray<RequiredProfessionalReviewSlot>(row.requiredReviewsJson),
    professionalReviews: parseJsonArray<ProfessionalReviewEvidenceEntry>(row.professionalReviewsJson),
    supportingDocuments: parseJsonArray<SupportingDocumentRef>(row.supportingDocumentsJson),
    workflowStatus: (expired ? 'EXPIRED' : row.workflowStatus) as StatutoryOverrideWorkflowStatus,
    complianceStatus: (expired ? 'EXPIRED_EXCEPTION' : row.complianceStatus) as StatutoryOverrideComplianceStatus,
    simulationEligible: !expired && row.simulationEligible,
    liveTransactionEligible: !expired && row.liveTransactionEligible,
    initiatorId: row.initiatorId,
    companyAuthorityApproverId: row.companyAuthorityApproverId,
    checkerApproverId: row.checkerApproverId,
    activatedById: row.activatedById,
    revokedById: row.revokedById,
    canonicalDigest: row.canonicalDigest,
    rejectionReason: row.rejectionReason,
    revocationReason: row.revocationReason,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    authorityApprovedAt: row.authorityApprovedAt?.toISOString() ?? null,
    checkerApprovedAt: row.checkerApprovedAt?.toISOString() ?? null,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    activatedAt: row.activatedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type StatutoryOverrideDTO = ReturnType<typeof formatOverrideRecord>;

export async function listStatutoryOverrides(
  actor: StatutoryOverrideActor,
  filters?: {
    statutoryRuleCode?: string;
    workflowStatus?: string;
    complianceStatus?: string;
    scopeType?: string;
  },
): Promise<StatutoryOverrideDTO[]> {
  const perms = await resolveActorPermissions(prisma, actor);
  assertNidhiGovernancePermission(perms, 'statutory_rule.view');

  const today = formatIndiaBusinessDate();
  const expired: Prisma.NidhiStatutoryOverrideWhereInput = {
    workflowStatus: 'ACTIVE', effectiveTo: { not: null, lte: parseBusinessDateUtc(today) },
  };
  // Apply the same derived expiry as the DTO before pagination.
  const conditions = [overrideBranchFilter(actor.branchId)];
  for (const [field, requested, expiredValue] of [
    ['workflowStatus', filters?.workflowStatus, 'EXPIRED'],
    ['complianceStatus', filters?.complianceStatus, 'EXPIRED_EXCEPTION'],
  ] as const) {
    if (requested) conditions.push(requested === expiredValue
      ? { OR: [{ [field]: requested }, expired] }
      : { [field]: requested, NOT: expired });
  }
  const rows = await prisma.nidhiStatutoryOverride.findMany({
    where: {
      tenantId: actor.tenantId,
      appType: actor.appType || NIDHI_APP_TYPE,
      AND: conditions,
      ...(filters?.statutoryRuleCode ? { statutoryRuleCode: filters.statutoryRuleCode } : {}),
      ...(filters?.scopeType ? { scopeType: filters.scopeType } : {}),
    },
    orderBy: [{ updatedAt: 'desc' }, { versionNumber: 'desc' }],
    take: 200,
  });
  return rows.map((row) => formatOverrideRecord(row, today));
}

export async function createStatutoryOverrideDraft(
  actor: StatutoryOverrideActor,
  rawInput: z.input<typeof createOverrideInputSchema>,
): Promise<StatutoryOverrideDTO> {
  const input = createOverrideInputSchema.parse(rawInput);
  input.scopeTargetRef = normalizeTarget(actor.branchId, input.scopeType, input.scopeTargetRef, input.applicableBranches);
  const appType = actor.appType || NIDHI_APP_TYPE;
  const asOfDate = formatIndiaBusinessDate();
  const requiredSlots = resolveRequiredProfessionalReviews(input.overrideSubject);

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);
    assertNidhiGovernancePermission(perms, 'statutory_override.create');

    const latest = await tx.nidhiStatutoryOverride.findFirst({
      where: { tenantId: actor.tenantId, appType, overrideCode: input.overrideCode },
      orderBy: { versionNumber: 'desc' },
      select: { versionNumber: true },
    });
    const versionNumber = (latest?.versionNumber ?? 0) + 1;
    const complianceEval = evaluateOverrideComplianceStatus({
      overrideType: input.overrideType,
      workflowStatus: 'DRAFT',
      requiredSlots,
      recordedReviews: [],
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
      asOfDate,
      legalRegulatoryBasis: input.legalRegulatoryBasis ?? null,
    });
    const canonicalDigest = computeOverrideCanonicalDigest({
      tenantId: actor.tenantId,
      overrideCode: input.overrideCode,
      versionNumber,
      scopeType: input.scopeType,
      scopeTargetRef: input.scopeTargetRef ?? null,
      statutoryRuleCode: input.statutoryRuleCode,
      statutorySourceRef: input.statutorySourceRef,
      overrideSubject: input.overrideSubject,
      overrideType: input.overrideType,
      originalStatutoryValue: input.originalStatutoryValue,
      proposedOverrideValue: input.proposedOverrideValue,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
    });

    const created = await tx.nidhiStatutoryOverride.create({
      data: {
        tenantId: actor.tenantId,
        appType,
        branchId: input.scopeType === 'BRANCH' ? (input.scopeTargetRef ?? actor.branchId) : null,
        overrideCode: input.overrideCode,
        versionNumber,
        supersedesOverrideId: input.supersedesOverrideId ?? null,
        policyCategory: 'STATUTORY_RULE',
        scopeType: input.scopeType,
        scopeTargetRef: input.scopeTargetRef ?? null,
        statutoryRuleCode: input.statutoryRuleCode,
        statutorySourceRef: input.statutorySourceRef,
        overrideSubject: input.overrideSubject,
        overrideType: input.overrideType,
        originalStatutoryValueJson: (input.originalStatutoryValue ?? {}) as Prisma.InputJsonValue,
        proposedOverrideValueJson: (input.proposedOverrideValue ?? {}) as Prisma.InputJsonValue,
        reason: input.reason,
        legalRegulatoryBasis: input.legalRegulatoryBasis ?? null,
        businessJustification: input.businessJustification,
        financialImpact: input.financialImpact ?? null,
        applicableProductTypesJson: (input.applicableProductTypes ?? []) as Prisma.InputJsonValue,
        applicableBranchesJson: (input.applicableBranches ?? []) as Prisma.InputJsonValue,
        effectiveFrom: parseBusinessDateUtc(input.effectiveFrom),
        effectiveTo: input.effectiveTo ? parseBusinessDateUtc(input.effectiveTo) : null,
        boardResolutionRef: input.boardResolutionRef ?? null,
        delegatedAuthorityRef: input.delegatedAuthorityRef ?? null,
        authorityEvidenceHash: input.authorityEvidenceHash ?? null,
        requiredReviewsJson: requiredSlots as Prisma.InputJsonValue,
        professionalReviewsJson: [] as Prisma.InputJsonValue,
        supportingDocumentsJson: (input.supportingDocuments ?? []) as Prisma.InputJsonValue,
        workflowStatus: 'DRAFT',
        complianceStatus: complianceEval.complianceStatus,
        simulationEligible: complianceEval.simulationEligible,
        liveTransactionEligible: complianceEval.liveTransactionEligible,
        initiatorId: actor.userId,
        canonicalDigest,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_created',
        entityType: 'nidhi_statutory_override',
        entityId: created.id,
        newValue: JSON.stringify({
          overrideCode: created.overrideCode,
          versionNumber: created.versionNumber,
          statutoryRuleCode: created.statutoryRuleCode,
          overrideType: created.overrideType,
          complianceStatus: created.complianceStatus,
          requiredReviews: requiredSlots,
          canonicalDigest,
        }),
      },
    });

    return formatOverrideRecord(created);
  });
}

export async function updateStatutoryOverrideDraft(
  actor: StatutoryOverrideActor,
  overrideId: string,
  rawPatch: z.input<typeof overridePatchSchema>,
): Promise<StatutoryOverrideDTO> {
  const patch = overridePatchSchema.parse(rawPatch);
  const appType = actor.appType || NIDHI_APP_TYPE;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);
    assertNidhiGovernancePermission(perms, 'statutory_override.create');

    const current = await tx.nidhiStatutoryOverride.findFirst({
      where: { id: overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
    });
    if (!current) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
    if (!['DRAFT', 'REJECTED'].includes(current.workflowStatus)) {
      throw new Error('NIDHI_OVERRIDE_IMMUTABLE_STATE');
    }
    if (current.initiatorId !== actor.userId) {
      throw new Error('NIDHI_OVERRIDE_INITIATOR_MISMATCH');
    }

    const nextSubject = (patch.overrideSubject ?? current.overrideSubject) as StatutoryOverrideSubject;
    const nextType = (patch.overrideType ?? current.overrideType) as StatutoryOverrideType;
    const nextEffectiveFrom = patch.effectiveFrom ?? current.effectiveFrom.toISOString().slice(0, 10);
    const nextEffectiveTo =
      patch.effectiveTo === undefined
        ? current.effectiveTo?.toISOString().slice(0, 10) ?? null
        : patch.effectiveTo;
    if (!isValidBusinessDate(nextEffectiveFrom) || (nextEffectiveTo && !isValidBusinessDate(nextEffectiveTo))) {
      throw new Error('NIDHI_OVERRIDE_EFFECTIVE_WINDOW_INVALID');
    }
    if (nextEffectiveTo && nextEffectiveTo <= nextEffectiveFrom) {
      throw new Error('NIDHI_OVERRIDE_EFFECTIVE_WINDOW_INVALID');
    }

    const nextRequired = resolveRequiredProfessionalReviews(nextSubject);
    const nextLegalBasis = patch.legalRegulatoryBasis === undefined ? current.legalRegulatoryBasis : patch.legalRegulatoryBasis;
    const nextOriginal = patch.originalStatutoryValue ?? current.originalStatutoryValueJson;
    const nextProposed = patch.proposedOverrideValue ?? current.proposedOverrideValueJson;
    const nextScopeType = patch.scopeType ?? current.scopeType;
    const nextScopeTarget = normalizeTarget(actor.branchId, nextScopeType,
      patch.scopeTargetRef === undefined && nextScopeType === current.scopeType ? current.scopeTargetRef : patch.scopeTargetRef,
      patch.applicableBranches);
    const nextRuleCode = patch.statutoryRuleCode ?? current.statutoryRuleCode;
    const nextSourceRef = patch.statutorySourceRef ?? current.statutorySourceRef;

    const complianceEval = evaluateOverrideComplianceStatus({
      overrideType: nextType,
      workflowStatus: 'DRAFT',
      requiredSlots: nextRequired,
      recordedReviews: [],
      effectiveFrom: nextEffectiveFrom,
      effectiveTo: nextEffectiveTo,
      asOfDate: formatIndiaBusinessDate(),
      legalRegulatoryBasis: nextLegalBasis,
    });

    const canonicalDigest = computeOverrideCanonicalDigest({
      tenantId: actor.tenantId,
      overrideCode: current.overrideCode,
      versionNumber: current.versionNumber,
      scopeType: nextScopeType,
      scopeTargetRef: nextScopeTarget,
      statutoryRuleCode: nextRuleCode,
      statutorySourceRef: nextSourceRef,
      overrideSubject: nextSubject,
      overrideType: nextType,
      originalStatutoryValue: nextOriginal,
      proposedOverrideValue: nextProposed,
      effectiveFrom: nextEffectiveFrom,
      effectiveTo: nextEffectiveTo,
    });

    const updated = await tx.nidhiStatutoryOverride.update({
      where: { id: current.id },
      data: {
        branchId: nextScopeType === 'BRANCH' ? actor.branchId : null,
        applicableBranchesJson: patch.applicableBranches === undefined ? undefined : patch.applicableBranches ?? [],
        applicableProductTypesJson: patch.applicableProductTypes === undefined ? undefined : patch.applicableProductTypes ?? [],
        supportingDocumentsJson: patch.supportingDocuments === undefined ? undefined : patch.supportingDocuments ?? [],
        scopeType: nextScopeType,
        scopeTargetRef: nextScopeTarget,
        statutoryRuleCode: nextRuleCode,
        statutorySourceRef: nextSourceRef,
        overrideSubject: nextSubject,
        overrideType: nextType,
        originalStatutoryValueJson: (nextOriginal ?? {}) as Prisma.InputJsonValue,
        proposedOverrideValueJson: (nextProposed ?? {}) as Prisma.InputJsonValue,
        reason: patch.reason ?? current.reason,
        legalRegulatoryBasis: nextLegalBasis,
        businessJustification: patch.businessJustification ?? current.businessJustification,
        financialImpact: patch.financialImpact === undefined ? current.financialImpact : patch.financialImpact,
        effectiveFrom: parseBusinessDateUtc(nextEffectiveFrom),
        effectiveTo: nextEffectiveTo ? parseBusinessDateUtc(nextEffectiveTo) : null,
        boardResolutionRef: patch.boardResolutionRef === undefined ? current.boardResolutionRef : patch.boardResolutionRef,
        delegatedAuthorityRef: patch.delegatedAuthorityRef === undefined ? current.delegatedAuthorityRef : patch.delegatedAuthorityRef,
        authorityEvidenceHash: patch.authorityEvidenceHash === undefined ? current.authorityEvidenceHash : patch.authorityEvidenceHash,
        requiredReviewsJson: nextRequired as Prisma.InputJsonValue,
        professionalReviewsJson: [] as Prisma.InputJsonValue,
        workflowStatus: 'DRAFT',
        complianceStatus: complianceEval.complianceStatus,
        simulationEligible: false,
        liveTransactionEligible: false,
        rejectionReason: null,
        canonicalDigest,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_updated',
        entityType: 'nidhi_statutory_override',
        entityId: updated.id,
        oldValue: JSON.stringify({ canonicalDigest: current.canonicalDigest, proposedOverrideValue: current.proposedOverrideValueJson }),
        newValue: JSON.stringify({ canonicalDigest, proposedOverrideValue: nextProposed }),
      },
    });

    return formatOverrideRecord(updated);
  });
}

export async function submitStatutoryOverride(
  actor: StatutoryOverrideActor,
  overrideId: string,
): Promise<StatutoryOverrideDTO> {
  const appType = actor.appType || NIDHI_APP_TYPE;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);
    assertNidhiGovernancePermission(perms, 'statutory_override.submit');

    const current = await tx.nidhiStatutoryOverride.findFirst({
      where: { id: overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
    });
    if (!current) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
    if (!validateOverrideTransition(current.workflowStatus as StatutoryOverrideWorkflowStatus, 'SUBMITTED')) {
      throw new Error('NIDHI_OVERRIDE_INVALID_TRANSITION');
    }

    const now = new Date();
    const requiredSlots = resolveRequiredProfessionalReviews(current.overrideSubject as StatutoryOverrideSubject);
    const updated = await tx.nidhiStatutoryOverride.updateMany({
      where: { id: current.id, tenantId: actor.tenantId, appType, workflowStatus: current.workflowStatus },
      data: {
        workflowStatus: 'PROFESSIONAL_REVIEW',
        submittedAt: now,
        requiredReviewsJson: requiredSlots as Prisma.InputJsonValue,
        complianceStatus:
          current.overrideType === 'COMPANY_EXCEPTION' || current.overrideType === 'OTHER'
            ? 'NON_COMPLIANT_DEVIATION'
            : 'PENDING_COMPLIANCE_REVIEW',
        liveTransactionEligible: false,
      },
    });
    if (updated.count !== 1) throw new Error('NIDHI_OVERRIDE_CONCURRENT_MODIFICATION');

    const reloaded = await tx.nidhiStatutoryOverride.findUniqueOrThrow({ where: { id: current.id } });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_submitted',
        entityType: 'nidhi_statutory_override',
        entityId: current.id,
        oldValue: JSON.stringify({ workflowStatus: current.workflowStatus }),
        newValue: JSON.stringify({
          workflowStatus: 'PROFESSIONAL_REVIEW',
          conflictIdentified: true,
          requiredReviews: requiredSlots,
          complianceStatus: reloaded.complianceStatus,
        }),
      },
    });

    return formatOverrideRecord(reloaded);
  });
}

export async function recordStatutoryOverrideProfessionalReview(
  actor: StatutoryOverrideActor,
  rawInput: z.input<typeof recordProfessionalReviewInputSchema>,
): Promise<StatutoryOverrideDTO> {
  const input = recordProfessionalReviewInputSchema.parse(rawInput);
  const appType = actor.appType || NIDHI_APP_TYPE;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);

    const current = await tx.nidhiStatutoryOverride.findFirst({
      where: { id: input.overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
    });
    if (!current) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
    if (current.workflowStatus !== 'PROFESSIONAL_REVIEW') {
      throw new Error('NIDHI_OVERRIDE_NOT_AWAITING_PROFESSIONAL_REVIEW');
    }
    if (!isSlotSatisfiedByDiscipline(input.slot, input.discipline)) {
      throw new Error('NIDHI_OVERRIDE_DISCIPLINE_SLOT_MISMATCH');
    }

    if (input.mode === 'IN_APP_REVIEWER') {
      if (!perms.disciplines.includes(input.discipline)) {
        throw new Error('NIDHI_GOVERNANCE_PERMISSION_DENIED:statutory_override.review');
      }
      if (current.initiatorId === actor.userId) {
        throw new Error('NIDHI_OVERRIDE_SELF_REVIEW_FORBIDDEN');
      }
    } else {
      // External uploaded review evidence lets companies without dedicated CA/CS/Legal logins
      // record authentic signed opinions while preserving full hash/reference auditability.
      assertNidhiGovernancePermission(perms, 'statutory_override.submit');
      if (!input.evidenceRef?.trim() || !input.evidenceHash?.trim()) {
        throw new Error('NIDHI_OVERRIDE_EXTERNAL_EVIDENCE_REQUIRED');
      }
    }

    const requiredSlots = parseJsonArray<RequiredProfessionalReviewSlot>(current.requiredReviewsJson);
    if (!requiredSlots.includes(input.slot)) {
      throw new Error('NIDHI_OVERRIDE_SLOT_NOT_REQUIRED');
    }

    const entry: ProfessionalReviewEvidenceEntry = {
      id: `orev-${randomUUID()}`,
      slot: input.slot,
      discipline: input.discipline,
      mode: input.mode,
      reviewerUserId: input.mode === 'IN_APP_REVIEWER' ? actor.userId : null,
      reviewerName: input.reviewerName,
      registrationNo: input.registrationNo?.trim() || null,
      decision: input.decision,
      opinionSupportsLegality: input.opinionSupportsLegality,
      summaryNotes: input.summaryNotes,
      evidenceRef: input.evidenceRef?.trim() || null,
      evidenceHash: input.evidenceHash?.trim() || null,
      recordedById: actor.userId,
      recordedAt: new Date().toISOString(),
    };

    const recorded = [...parseJsonArray<ProfessionalReviewEvidenceEntry>(current.professionalReviewsJson), entry];
    const reviewState = areRequiredProfessionalReviewsComplete(requiredSlots, recorded);
    const nextStatus: StatutoryOverrideWorkflowStatus =
      reviewState.rejectedSlots.length > 0
        ? 'REJECTED'
        : reviewState.complete
          ? 'COMPANY_AUTHORITY_APPROVAL'
          : 'PROFESSIONAL_REVIEW';

    const complianceEval = evaluateOverrideComplianceStatus({
      overrideType: current.overrideType as StatutoryOverrideType,
      workflowStatus: nextStatus,
      requiredSlots,
      recordedReviews: recorded,
      effectiveFrom: current.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: current.effectiveTo ? current.effectiveTo.toISOString().slice(0, 10) : null,
      asOfDate: formatIndiaBusinessDate(),
      legalRegulatoryBasis: current.legalRegulatoryBasis,
    });

    const updated = await tx.nidhiStatutoryOverride.update({
      where: { id: current.id },
      data: {
        professionalReviewsJson: recorded as Prisma.InputJsonValue,
        workflowStatus: nextStatus,
        complianceStatus: complianceEval.complianceStatus,
        simulationEligible: complianceEval.simulationEligible,
        liveTransactionEligible: complianceEval.liveTransactionEligible,
        rejectionReason:
          nextStatus === 'REJECTED'
            ? `Professional review rejected: ${input.summaryNotes}`
            : current.rejectionReason,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_professional_review',
        entityType: 'nidhi_statutory_override',
        entityId: updated.id,
        oldValue: JSON.stringify({ workflowStatus: current.workflowStatus }),
        newValue: JSON.stringify({ workflowStatus: nextStatus, review: entry, complianceStatus: complianceEval.complianceStatus }),
      },
    });

    return formatOverrideRecord(updated);
  });
}

export async function approveStatutoryOverrideCompanyAuthority(
  actor: StatutoryOverrideActor,
  rawInput: z.input<typeof authorityApprovalInputSchema>,
): Promise<StatutoryOverrideDTO> {
  const input = authorityApprovalInputSchema.parse(rawInput);
  const appType = actor.appType || NIDHI_APP_TYPE;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);
    assertNidhiGovernancePermission(perms, 'statutory_override.authority_approve');

    const current = await tx.nidhiStatutoryOverride.findFirst({
      where: { id: input.overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
    });
    if (!current) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
    if (current.workflowStatus !== 'COMPANY_AUTHORITY_APPROVAL') {
      throw new Error('NIDHI_OVERRIDE_PROFESSIONAL_REVIEW_INCOMPLETE');
    }
    if (current.initiatorId === actor.userId) {
      throw new Error('NIDHI_OVERRIDE_SELF_APPROVAL_FORBIDDEN');
    }

    const requiredSlots = parseJsonArray<RequiredProfessionalReviewSlot>(current.requiredReviewsJson);
    const recorded = parseJsonArray<ProfessionalReviewEvidenceEntry>(current.professionalReviewsJson);
    if (!areRequiredProfessionalReviewsComplete(requiredSlots, recorded).complete) {
      throw new Error('NIDHI_OVERRIDE_PROFESSIONAL_REVIEW_INCOMPLETE');
    }

    const now = new Date();
    const updated = await tx.nidhiStatutoryOverride.updateMany({
      where: { id: current.id, tenantId: actor.tenantId, appType, workflowStatus: 'COMPANY_AUTHORITY_APPROVAL' },
      data: {
        workflowStatus: 'AUTHORIZED_CHECKER_APPROVAL',
        boardResolutionRef: input.boardResolutionRef?.trim() || current.boardResolutionRef,
        delegatedAuthorityRef: input.delegatedAuthorityRef?.trim() || current.delegatedAuthorityRef,
        authorityEvidenceHash: input.authorityEvidenceHash,
        companyAuthorityApproverId: actor.userId,
        authorityApprovedAt: now,
      },
    });
    if (updated.count !== 1) throw new Error('NIDHI_OVERRIDE_CONCURRENT_MODIFICATION');

    const reloaded = await tx.nidhiStatutoryOverride.findUniqueOrThrow({ where: { id: current.id } });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_authority_approved',
        entityType: 'nidhi_statutory_override',
        entityId: current.id,
        oldValue: JSON.stringify({ workflowStatus: current.workflowStatus }),
        newValue: JSON.stringify({
          workflowStatus: 'AUTHORIZED_CHECKER_APPROVAL',
          boardResolutionRef: reloaded.boardResolutionRef,
          delegatedAuthorityRef: reloaded.delegatedAuthorityRef,
          authorityEvidenceHash: reloaded.authorityEvidenceHash,
          notes: input.notes ?? null,
        }),
      },
    });

    return formatOverrideRecord(reloaded);
  });
}

export async function approveStatutoryOverrideChecker(
  actor: StatutoryOverrideActor,
  overrideId: string,
  notes?: string,
): Promise<StatutoryOverrideDTO> {
  const appType = actor.appType || NIDHI_APP_TYPE;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);
    assertNidhiGovernancePermission(perms, 'statutory_override.checker_approve');

    const current = await tx.nidhiStatutoryOverride.findFirst({
      where: { id: overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
    });
    if (!current) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
    if (current.workflowStatus !== 'AUTHORIZED_CHECKER_APPROVAL') {
      throw new Error('NIDHI_OVERRIDE_NOT_AWAITING_CHECKER_APPROVAL');
    }
    if (current.initiatorId === actor.userId || current.companyAuthorityApproverId === actor.userId) {
      throw new Error('NIDHI_OVERRIDE_SEGREGATION_VIOLATION');
    }

    const requiredSlots = parseJsonArray<RequiredProfessionalReviewSlot>(current.requiredReviewsJson);
    const recorded = parseJsonArray<ProfessionalReviewEvidenceEntry>(current.professionalReviewsJson);
    const complianceEval = evaluateOverrideComplianceStatus({
      overrideType: current.overrideType as StatutoryOverrideType,
      workflowStatus: 'APPROVED',
      requiredSlots,
      recordedReviews: recorded,
      effectiveFrom: current.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: current.effectiveTo ? current.effectiveTo.toISOString().slice(0, 10) : null,
      asOfDate: formatIndiaBusinessDate(),
      legalRegulatoryBasis: current.legalRegulatoryBasis,
    });

    const now = new Date();
    const updated = await tx.nidhiStatutoryOverride.updateMany({
      where: { id: current.id, tenantId: actor.tenantId, appType, workflowStatus: 'AUTHORIZED_CHECKER_APPROVAL' },
      data: {
        workflowStatus: 'APPROVED',
        checkerApproverId: actor.userId,
        checkerApprovedAt: now,
        approvedAt: now,
        complianceStatus: complianceEval.complianceStatus,
        simulationEligible: complianceEval.simulationEligible,
        liveTransactionEligible: false,
      },
    });
    if (updated.count !== 1) throw new Error('NIDHI_OVERRIDE_CONCURRENT_MODIFICATION');

    const reloaded = await tx.nidhiStatutoryOverride.findUniqueOrThrow({ where: { id: current.id } });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_checker_approved',
        entityType: 'nidhi_statutory_override',
        entityId: current.id,
        oldValue: JSON.stringify({ workflowStatus: current.workflowStatus }),
        newValue: JSON.stringify({
          workflowStatus: 'APPROVED',
          complianceStatus: complianceEval.complianceStatus,
          simulationEligible: complianceEval.simulationEligible,
          liveTransactionEligible: false,
          notes: notes?.trim() || null,
        }),
      },
    });

    return formatOverrideRecord(reloaded);
  });
}

export async function activateStatutoryOverride(
  actor: StatutoryOverrideActor,
  overrideId: string,
  asOfDateInput?: string,
): Promise<StatutoryOverrideDTO> {
  const appType = actor.appType || NIDHI_APP_TYPE;
  const asOfDate = asOfDateInput && isValidBusinessDate(asOfDateInput) ? asOfDateInput : formatIndiaBusinessDate();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);
    assertNidhiGovernancePermission(perms, 'statutory_override.activate');

    const current = await tx.nidhiStatutoryOverride.findFirst({
      where: { id: overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
    });
    if (!current) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
    if (current.workflowStatus !== 'APPROVED') {
      throw new Error('NIDHI_OVERRIDE_NOT_APPROVED');
    }

    if (asOfDate < current.effectiveFrom.toISOString().slice(0, 10) ||
        (current.effectiveTo && asOfDate >= current.effectiveTo.toISOString().slice(0, 10))) {
      throw new Error('NIDHI_OVERRIDE_EFFECTIVE_WINDOW_INVALID');
    }

    // Supersede any existing active override for the same rule and exact scope.
    await tx.nidhiStatutoryOverride.updateMany({
      where: {
        tenantId: actor.tenantId,
        appType,
        statutoryRuleCode: current.statutoryRuleCode,
        scopeType: current.scopeType,
        scopeTargetRef: current.scopeTargetRef,
        branchId: current.branchId,
        applicableBranchesJson: { equals: current.applicableBranchesJson ?? Prisma.AnyNull },
        applicableProductTypesJson: { equals: current.applicableProductTypesJson ?? Prisma.AnyNull },
        workflowStatus: 'ACTIVE',
        id: { not: current.id },
      },
      data: {
        workflowStatus: 'SUPERSEDED',
        liveTransactionEligible: false,
        simulationEligible: false,
      },
    });

    const requiredSlots = parseJsonArray<RequiredProfessionalReviewSlot>(current.requiredReviewsJson);
    const recorded = parseJsonArray<ProfessionalReviewEvidenceEntry>(current.professionalReviewsJson);
    const complianceEval = evaluateOverrideComplianceStatus({
      overrideType: current.overrideType as StatutoryOverrideType,
      workflowStatus: 'ACTIVE',
      requiredSlots,
      recordedReviews: recorded,
      effectiveFrom: current.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: current.effectiveTo ? current.effectiveTo.toISOString().slice(0, 10) : null,
      asOfDate,
      legalRegulatoryBasis: current.legalRegulatoryBasis,
    });

    const now = new Date();
    const updated = await tx.nidhiStatutoryOverride.updateMany({
      where: { id: current.id, tenantId: actor.tenantId, appType, workflowStatus: 'APPROVED' },
      data: {
        workflowStatus: 'ACTIVE',
        activatedById: actor.userId,
        activatedAt: now,
        complianceStatus: complianceEval.complianceStatus,
        simulationEligible: complianceEval.simulationEligible,
        liveTransactionEligible: complianceEval.liveTransactionEligible,
      },
    });
    if (updated.count !== 1) throw new Error('NIDHI_OVERRIDE_CONCURRENT_MODIFICATION');

    const reloaded = await tx.nidhiStatutoryOverride.findUniqueOrThrow({ where: { id: current.id } });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_activated',
        entityType: 'nidhi_statutory_override',
        entityId: current.id,
        oldValue: JSON.stringify({ workflowStatus: 'APPROVED' }),
        newValue: JSON.stringify({
          workflowStatus: 'ACTIVE',
          complianceStatus: complianceEval.complianceStatus,
          simulationEligible: complianceEval.simulationEligible,
          liveTransactionEligible: complianceEval.liveTransactionEligible,
        }),
      },
    });

    return formatOverrideRecord(reloaded, asOfDate);
  });
}

export async function rejectStatutoryOverride(
  actor: StatutoryOverrideActor,
  overrideId: string,
  reason: string,
): Promise<StatutoryOverrideDTO> {
  const cleanReason = reason.trim();
  if (cleanReason.length < 8) throw new Error('NIDHI_OVERRIDE_REASON_REQUIRED');
  const appType = actor.appType || NIDHI_APP_TYPE;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);
    if (
      !perms['statutory_override.checker_approve'] &&
      !perms['statutory_override.authority_approve'] &&
      !perms['statutory_override.financial_review'] &&
      !perms['statutory_override.compliance_review'] &&
      !perms['statutory_override.legal_review']
    ) {
      throw new Error('NIDHI_GOVERNANCE_PERMISSION_DENIED:statutory_override.review');
    }

    const current = await tx.nidhiStatutoryOverride.findFirst({
      where: { id: overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
    });
    if (!current) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
    const canReject =
      (current.workflowStatus === 'AUTHORIZED_CHECKER_APPROVAL' && perms['statutory_override.checker_approve']) ||
      (current.workflowStatus === 'COMPANY_AUTHORITY_APPROVAL' && perms['statutory_override.authority_approve']) ||
      (current.workflowStatus === 'PROFESSIONAL_REVIEW' &&
        parseJsonArray<RequiredProfessionalReviewSlot>(current.requiredReviewsJson).some((slot) =>
          perms.disciplines.some((discipline) => isSlotSatisfiedByDiscipline(slot, discipline))));
    if (!canReject || current.initiatorId === actor.userId || current.companyAuthorityApproverId === actor.userId) {
      throw new Error('NIDHI_GOVERNANCE_PERMISSION_DENIED:statutory_override.review');
    }
    if (!validateOverrideTransition(current.workflowStatus as StatutoryOverrideWorkflowStatus, 'REJECTED')) {
      throw new Error('NIDHI_OVERRIDE_INVALID_TRANSITION');
    }

    const updated = await tx.nidhiStatutoryOverride.update({
      where: { id: current.id },
      data: {
        workflowStatus: 'REJECTED',
        rejectionReason: cleanReason,
        simulationEligible: false,
        liveTransactionEligible: false,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_rejected',
        entityType: 'nidhi_statutory_override',
        entityId: current.id,
        oldValue: JSON.stringify({ workflowStatus: current.workflowStatus }),
        newValue: JSON.stringify({ workflowStatus: 'REJECTED', reason: cleanReason }),
      },
    });

    return formatOverrideRecord(updated);
  });
}

export async function revokeStatutoryOverride(
  actor: StatutoryOverrideActor,
  overrideId: string,
  reason: string,
): Promise<StatutoryOverrideDTO> {
  const cleanReason = reason.trim();
  if (cleanReason.length < 8) throw new Error('NIDHI_OVERRIDE_REASON_REQUIRED');
  const appType = actor.appType || NIDHI_APP_TYPE;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);
    assertNidhiGovernancePermission(perms, 'statutory_override.revoke');

    const current = await tx.nidhiStatutoryOverride.findFirst({
      where: { id: overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
    });
    if (!current) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
    if (!validateOverrideTransition(current.workflowStatus as StatutoryOverrideWorkflowStatus, 'REVOKED')) {
      throw new Error('NIDHI_OVERRIDE_INVALID_TRANSITION');
    }

    const now = new Date();
    const updated = await tx.nidhiStatutoryOverride.update({
      where: { id: current.id },
      data: {
        workflowStatus: 'REVOKED',
        complianceStatus: 'EXPIRED_EXCEPTION',
        revokedById: actor.userId,
        revokedAt: now,
        revocationReason: cleanReason,
        simulationEligible: false,
        liveTransactionEligible: false,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_revoked',
        entityType: 'nidhi_statutory_override',
        entityId: current.id,
        oldValue: JSON.stringify({
          workflowStatus: current.workflowStatus,
          complianceStatus: current.complianceStatus,
          liveTransactionEligible: current.liveTransactionEligible,
        }),
        newValue: JSON.stringify({
          workflowStatus: 'REVOKED',
          complianceStatus: 'EXPIRED_EXCEPTION',
          liveTransactionEligible: false,
          reason: cleanReason,
        }),
      },
    });

    return formatOverrideRecord(updated);
  });
}

export async function cancelStatutoryOverride(
  actor: StatutoryOverrideActor,
  overrideId: string,
  reason: string,
): Promise<StatutoryOverrideDTO> {
  const appType = actor.appType || NIDHI_APP_TYPE;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolveActorPermissions(tx, actor);
    assertNidhiGovernancePermission(perms, 'statutory_override.create');

    const current = await tx.nidhiStatutoryOverride.findFirst({
      where: { id: overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
    });
    if (!current) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');
    if (current.initiatorId !== actor.userId && !perms['statutory_override.revoke']) {
      throw new Error('NIDHI_OVERRIDE_INITIATOR_MISMATCH');
    }
    if (!validateOverrideTransition(current.workflowStatus as StatutoryOverrideWorkflowStatus, 'CANCELLED')) {
      throw new Error('NIDHI_OVERRIDE_INVALID_TRANSITION');
    }

    const updated = await tx.nidhiStatutoryOverride.update({
      where: { id: current.id },
      data: {
        workflowStatus: 'CANCELLED',
        rejectionReason: reason.trim() || 'Cancelled by initiator',
        simulationEligible: false,
        liveTransactionEligible: false,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_statutory_override_cancelled',
        entityType: 'nidhi_statutory_override',
        entityId: current.id,
        oldValue: JSON.stringify({ workflowStatus: current.workflowStatus }),
        newValue: JSON.stringify({ workflowStatus: 'CANCELLED', reason: reason.trim() }),
      },
    });

    return formatOverrideRecord(updated);
  });
}

export async function simulateStatutoryOverrideImpact(
  actor: StatutoryOverrideActor,
  overrideId: string,
  asOfDateInput?: string,
) {
  const appType = actor.appType || NIDHI_APP_TYPE;
  const asOfDate = asOfDateInput && isValidBusinessDate(asOfDateInput) ? asOfDateInput : formatIndiaBusinessDate();
  const perms = await resolveActorPermissions(prisma, actor);
  assertNidhiGovernancePermission(perms, 'statutory_rule.view');

  const row = await prisma.nidhiStatutoryOverride.findFirst({
    where: { id: overrideId, tenantId: actor.tenantId, appType, ...overrideBranchFilter(actor.branchId) },
  });
  if (!row) throw new Error('NIDHI_OVERRIDE_NOT_FOUND');

  const requiredSlots = parseJsonArray<RequiredProfessionalReviewSlot>(row.requiredReviewsJson);
  const recorded = parseJsonArray<ProfessionalReviewEvidenceEntry>(row.professionalReviewsJson);
  const complianceEval = evaluateOverrideComplianceStatus({
    overrideType: row.overrideType as StatutoryOverrideType,
    workflowStatus: row.workflowStatus as StatutoryOverrideWorkflowStatus,
    requiredSlots,
    recordedReviews: recorded,
    effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10),
    effectiveTo: row.effectiveTo ? row.effectiveTo.toISOString().slice(0, 10) : null,
    asOfDate,
    legalRegulatoryBasis: row.legalRegulatoryBasis,
  });

  return {
    overrideId: row.id,
    overrideCode: row.overrideCode,
    asOfDate,
    statutoryRuleCode: row.statutoryRuleCode,
    originalStatutoryValue: row.originalStatutoryValueJson,
    proposedOverrideValue: row.proposedOverrideValueJson,
    workflowStatus: row.workflowStatus,
    complianceStatus: complianceEval.complianceStatus,
    simulationEligible: complianceEval.simulationEligible,
    liveTransactionEligible: complianceEval.liveTransactionEligible,
    reasonCodes: complianceEval.reasonCodes,
    note: complianceEval.liveTransactionEligible
      ? 'Override is verified and active for live settlement on the requested date.'
      : 'Override is NOT eligible for live financial settlement on the requested date.',
  };
}
