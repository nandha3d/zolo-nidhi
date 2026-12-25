import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import {
  resolveNidhiProfessionalDesignationsInTx,
  resolveNidhiStaffAuthoritiesInTx,
} from '@/lib/nidhi/authority';
import {
  assertNidhiGovernancePermission,
  resolveNidhiGovernancePermissions,
} from '@/lib/nidhi/governancePermissions';
import { isProductionFinancialExecutionEnabled } from '@/lib/nidhi/execution/router';
import { formatIndiaBusinessDate } from '@/lib/nidhi/regulatory/effectiveContext';
import { DepositDecimal } from '@/lib/nidhi/deposits/terms';

export const OPERATIONAL_POLICY_TYPES = [
  'OPERATIONAL_APPROVAL_LIMITS',
  'MATURITY_CLOSURE_POLICY',
  'LOAN_FORECLOSURE_POLICY',
] as const;
export type OperationalPolicyType = (typeof OPERATIONAL_POLICY_TYPES)[number];

export type OperationalPolicyStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'APPROVED'
  | 'ACTIVE'
  | 'REJECTED'
  | 'SUPERSEDED'
  | 'REVOKED';

export const operationalApprovalLimitsPayloadSchema = z.object({
  branchManagerPrematureClosureLimit: z.string().regex(/^\d+(\.\d{1,2})?$/),
  branchManagerForeclosureLimit: z.string().regex(/^\d+(\.\d{1,2})?$/),
  checkerRoutineLimit: z.string().regex(/^\d+(\.\d{1,2})?$/),
  escalationThreshold: z.string().regex(/^\d+(\.\d{1,2})?$/),
  requiredDocuments: z.array(z.string().trim().min(2).max(120)).max(20).default([]),
}).strict();

export const maturityClosurePolicyPayloadSchema = z.object({
  processingMode: z.enum(['MANUAL', 'AUTO']),
  settlementInstructions: z.string().trim().min(4).max(500),
  renewalInstructions: z.string().trim().min(4).max(500),
  outstandingAdjustmentAllowed: z.boolean(),
  taxDeductionRequired: z.boolean(),
  approvalLimit: z.string().regex(/^\d+(\.\d{1,2})?$/),
  allowedPaymentMethods: z.array(z.enum(['BANK_TRANSFER', 'NEFT', 'RTGS', 'CHEQUE', 'INTERNAL_TRANSFER'])).min(1),
  settlementTimelineDays: z.number().int().min(0).max(90),
}).strict();

export const loanForeclosurePolicyPayloadSchema = z.object({
  partialPrepaymentAllowed: z.boolean(),
  fullForeclosureAllowed: z.boolean(),
  minHoldingMonths: z.number().int().min(0).max(120),
  foreclosureChargePct: z.string().regex(/^\d+(\.\d{1,4})?$/),
  accruedInterestMethod: z.enum(['ACTUAL_365_DAILY', 'ANCHORED_EQUAL_MONTH']),
  penaltyHandling: z.enum(['WAIVE_ON_APPROVAL', 'COLLECT_IN_FULL', 'NONE']),
  advancePaymentAdjustment: z.enum(['ADJUST_PRINCIPAL_FIRST', 'ADJUST_INTEREST_FIRST']),
  securityReleaseChecklist: z.array(z.string().trim().min(2).max(120)).max(20).default([]),
  approvalHierarchy: z.enum(['CHECKER_ONLY', 'BRANCH_MANAGER_WITHIN_LIMIT', 'MANAGEMENT_ESCALATION']),
  settlementDocuments: z.array(z.string().trim().min(2).max(120)).max(20).default([]),
  requiresProfessionalReview: z.boolean().default(false),
  professionalReviewNotes: z.string().trim().max(500).optional(),
}).strict();

export type OperationalPolicyRecord = {
  id: string;
  key: string;
  policyType: OperationalPolicyType;
  policyCode: string;
  versionNumber: number;
  title: string;
  status: OperationalPolicyStatus;
  boardResolutionRef: string | null;
  delegatedAuthorityRef: string | null;
  payload: Record<string, unknown>;
  digest: string;
  makerId: string;
  checkerId: string | null;
  revokedById: string | null;
  rejectionReason: string | null;
  revocationReason: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  activatedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
};

export type OperationalPolicyActor = {
  tenantId: string;
  appType: string;
  branchId: string;
  userId: string;
  role: string;
  isReadOnlyViewer?: boolean;
};

const OP_POLICY_GROUP = 'nidhi_operational_policy';
const opPolicyKey = (type: OperationalPolicyType, code: string, version: number) =>
  `op_policy:${type}:${code}:v${version}`;

type DbLike = Prisma.TransactionClient | PrismaClient;

async function resolvePerms(db: DbLike, actor: OperationalPolicyActor) {
  const [auth, prof] = await Promise.all([
    resolveNidhiStaffAuthoritiesInTx(db, actor),
    resolveNidhiProfessionalDesignationsInTx(db, actor),
  ]);
  return resolveNidhiGovernancePermissions({
    staffRole: actor.role,
    isReadOnlyViewer: Boolean(actor.isReadOnlyViewer),
    reviewerRole: auth.reviewerRole,
    isTeller: auth.isTeller,
    isManagementAuthority: auth.isManagementAuthority,
    isBranchManager: auth.isBranchManager,
    branchApprovalLimit: auth.branchApprovalLimit,
    designations: prof.designations,
    verifiedDesignations: prof.verifiedDesignations,
    isProductionMode: isProductionFinancialExecutionEnabled(),
  });
}

function validatePayload(policyType: OperationalPolicyType, raw: unknown): Record<string, unknown> {
  if (policyType === 'OPERATIONAL_APPROVAL_LIMITS') {
    return operationalApprovalLimitsPayloadSchema.parse(raw) as unknown as Record<string, unknown>;
  }
  if (policyType === 'MATURITY_CLOSURE_POLICY') {
    return maturityClosurePolicyPayloadSchema.parse(raw) as unknown as Record<string, unknown>;
  }
  return loanForeclosurePolicyPayloadSchema.parse(raw) as unknown as Record<string, unknown>;
}

function parsePolicyRow(value: string): OperationalPolicyRecord | null {
  try {
    const parsed = JSON.parse(value) as OperationalPolicyRecord;
    if (!parsed?.id || !parsed?.policyType || !parsed?.status) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function listOperationalPolicies(
  actor: OperationalPolicyActor,
  policyType?: OperationalPolicyType,
): Promise<OperationalPolicyRecord[]> {
  const perms = await resolvePerms(prisma, actor);
  assertNidhiGovernancePermission(perms, 'policy.view');
  const rows = await prisma.appSetting.findMany({
    where: { tenantId: actor.tenantId, group: OP_POLICY_GROUP },
    orderBy: { updatedAt: 'desc' },
  });
  return rows
    .map((row) => parsePolicyRow(row.value))
    .filter((row): row is OperationalPolicyRecord => Boolean(row))
    .filter((row) => !policyType || row.policyType === policyType)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function proposeOperationalPolicy(
  actor: OperationalPolicyActor,
  input: {
    policyType: OperationalPolicyType;
    policyCode: string;
    title: string;
    boardResolutionRef?: string | null;
    delegatedAuthorityRef?: string | null;
    payload: Record<string, unknown>;
  },
): Promise<OperationalPolicyRecord> {
  const code = input.policyCode.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_.-]{2,48}$/.test(code)) {
    throw new Error('NIDHI_OP_POLICY_CODE_INVALID');
  }
  const validatedPayload = validatePayload(input.policyType, input.payload);

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolvePerms(tx, actor);
    assertNidhiGovernancePermission(
      perms,
      input.policyType === 'OPERATIONAL_APPROVAL_LIMITS' ? 'operational_limits.configure' : 'policy.create',
    );

    const existingRows = await tx.appSetting.findMany({
      where: {
        tenantId: actor.tenantId,
        group: OP_POLICY_GROUP,
        key: { startsWith: `op_policy:${input.policyType}:${code}:v` },
      },
    });
    const maxVersion = existingRows.reduce((max, row) => {
      const parsed = parsePolicyRow(row.value);
      return parsed && parsed.versionNumber > max ? parsed.versionNumber : max;
    }, 0);
    const versionNumber = maxVersion + 1;
    const key = opPolicyKey(input.policyType, code, versionNumber);
    const now = new Date().toISOString();
    const digest = createHash('sha256')
      .update(JSON.stringify({ policyType: input.policyType, code, versionNumber, payload: validatedPayload }))
      .digest('hex');

    const record: OperationalPolicyRecord = {
      id: `op-${randomUUID()}`,
      key,
      policyType: input.policyType,
      policyCode: code,
      versionNumber,
      title: input.title.trim(),
      status: 'SUBMITTED',
      boardResolutionRef: input.boardResolutionRef?.trim() || null,
      delegatedAuthorityRef: input.delegatedAuthorityRef?.trim() || null,
      payload: validatedPayload,
      digest,
      makerId: actor.userId,
      checkerId: null,
      revokedById: null,
      rejectionReason: null,
      revocationReason: null,
      submittedAt: now,
      approvedAt: null,
      activatedAt: null,
      revokedAt: null,
      createdAt: now,
    };

    await tx.appSetting.create({
      data: {
        tenantId: actor.tenantId,
        key,
        value: JSON.stringify(record),
        group: OP_POLICY_GROUP,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_operational_policy_submitted',
        entityType: 'nidhi_operational_policy',
        entityId: record.id,
        newValue: JSON.stringify({
          policyType: record.policyType,
          policyCode: record.policyCode,
          versionNumber: record.versionNumber,
          digest: record.digest,
        }),
      },
    });

    return record;
  });
}

export async function approveOperationalPolicy(
  actor: OperationalPolicyActor,
  policyId: string,
): Promise<OperationalPolicyRecord> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolvePerms(tx, actor);

    const rows = await tx.appSetting.findMany({
      where: { tenantId: actor.tenantId, group: OP_POLICY_GROUP },
    });
    const matchRow = rows.find((row) => parsePolicyRow(row.value)?.id === policyId);
    if (!matchRow) throw new Error('NIDHI_OP_POLICY_NOT_FOUND');
    const current = parsePolicyRow(matchRow.value)!;

    assertNidhiGovernancePermission(
      perms,
      current.policyType === 'OPERATIONAL_APPROVAL_LIMITS' ? 'operational_limits.approve' : 'policy.approve',
    );
    if (current.status !== 'SUBMITTED') throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
    if (current.makerId === actor.userId) throw new Error('NIDHI_OP_POLICY_SELF_APPROVAL_FORBIDDEN');

    if (
      current.policyType === 'LOAN_FORECLOSURE_POLICY' &&
      Boolean(current.payload.requiresProfessionalReview) &&
      !String(current.payload.professionalReviewNotes ?? '').trim()
    ) {
      throw new Error('NIDHI_OP_POLICY_PROFESSIONAL_REVIEW_REQUIRED');
    }

    const now = new Date().toISOString();
    // Supersede any existing ACTIVE policy of same type and code.
    for (const row of rows) {
      const parsed = parsePolicyRow(row.value);
      if (
        parsed &&
        parsed.id !== current.id &&
        parsed.policyType === current.policyType &&
        parsed.policyCode === current.policyCode &&
        parsed.status === 'ACTIVE'
      ) {
        const superseded: OperationalPolicyRecord = { ...parsed, status: 'SUPERSEDED' };
        await tx.appSetting.update({
          where: { id: row.id },
          data: { value: JSON.stringify(superseded) },
        });
      }
    }

    const activated: OperationalPolicyRecord = {
      ...current,
      status: 'ACTIVE',
      checkerId: actor.userId,
      approvedAt: now,
      activatedAt: now,
    };
    await tx.appSetting.update({
      where: { id: matchRow.id },
      data: { value: JSON.stringify(activated) },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_operational_policy_activated',
        entityType: 'nidhi_operational_policy',
        entityId: activated.id,
        oldValue: JSON.stringify({ status: current.status }),
        newValue: JSON.stringify({ status: 'ACTIVE', checkerId: actor.userId, digest: activated.digest }),
      },
    });

    return activated;
  });
}

export async function rejectOperationalPolicy(
  actor: OperationalPolicyActor,
  policyId: string,
  reason: string,
): Promise<OperationalPolicyRecord> {
  const cleanReason = reason.trim();
  if (cleanReason.length < 5) throw new Error('NIDHI_OP_POLICY_REASON_REQUIRED');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolvePerms(tx, actor);
    assertNidhiGovernancePermission(perms, 'policy.approve');

    const rows = await tx.appSetting.findMany({
      where: { tenantId: actor.tenantId, group: OP_POLICY_GROUP },
    });
    const matchRow = rows.find((row) => parsePolicyRow(row.value)?.id === policyId);
    if (!matchRow) throw new Error('NIDHI_OP_POLICY_NOT_FOUND');
    const current = parsePolicyRow(matchRow.value)!;
    if (current.status !== 'SUBMITTED') throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
    if (current.makerId === actor.userId) throw new Error('NIDHI_OP_POLICY_SELF_APPROVAL_FORBIDDEN');

    const rejected: OperationalPolicyRecord = {
      ...current,
      status: 'REJECTED',
      checkerId: actor.userId,
      rejectionReason: cleanReason,
    };
    await tx.appSetting.update({
      where: { id: matchRow.id },
      data: { value: JSON.stringify(rejected) },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_operational_policy_rejected',
        entityType: 'nidhi_operational_policy',
        entityId: rejected.id,
        newValue: JSON.stringify({ status: 'REJECTED', reason: cleanReason }),
      },
    });

    return rejected;
  });
}

export async function revokeOperationalPolicy(
  actor: OperationalPolicyActor,
  policyId: string,
  reason: string,
): Promise<OperationalPolicyRecord> {
  const cleanReason = reason.trim();
  if (cleanReason.length < 5) throw new Error('NIDHI_OP_POLICY_REASON_REQUIRED');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const perms = await resolvePerms(tx, actor);
    assertNidhiGovernancePermission(perms, 'policy.revoke');

    const rows = await tx.appSetting.findMany({
      where: { tenantId: actor.tenantId, group: OP_POLICY_GROUP },
    });
    const matchRow = rows.find((row) => parsePolicyRow(row.value)?.id === policyId);
    if (!matchRow) throw new Error('NIDHI_OP_POLICY_NOT_FOUND');
    const current = parsePolicyRow(matchRow.value)!;
    if (!['ACTIVE', 'APPROVED'].includes(current.status)) {
      throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
    }

    const revoked: OperationalPolicyRecord = {
      ...current,
      status: 'REVOKED',
      revokedById: actor.userId,
      revokedAt: new Date().toISOString(),
      revocationReason: cleanReason,
    };
    await tx.appSetting.update({
      where: { id: matchRow.id },
      data: { value: JSON.stringify(revoked) },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_operational_policy_revoked',
        entityType: 'nidhi_operational_policy',
        entityId: revoked.id,
        newValue: JSON.stringify({ status: 'REVOKED', reason: cleanReason }),
      },
    });

    return revoked;
  });
}

/**
 * Pure server-side preview for loan prepayment and foreclosure based on
 * the active company policy version (STABLE-8).
 */
export function evaluateLoanForeclosurePreview(
  policy: z.output<typeof loanForeclosurePolicyPayloadSchema>,
  snapshot: {
    mode: 'PARTIAL_PREPAYMENT' | 'FULL_FORECLOSURE';
    outstandingPrincipal: string;
    accruedInterest: string;
    penaltiesDue: string;
    advancePaymentBalance: string;
    elapsedMonths: number;
    requestedAmount?: string;
  },
) {
  const principal = new DepositDecimal(snapshot.outstandingPrincipal);
  const accrued = new DepositDecimal(snapshot.accruedInterest);
  const penalties = new DepositDecimal(snapshot.penaltiesDue);
  const advance = new DepositDecimal(snapshot.advancePaymentBalance);

  if (snapshot.mode === 'PARTIAL_PREPAYMENT' && !policy.partialPrepaymentAllowed) {
    return { eligible: false as const, reason: 'PARTIAL_PREPAYMENT_DISABLED_BY_POLICY' };
  }
  if (snapshot.mode === 'FULL_FORECLOSURE' && !policy.fullForeclosureAllowed) {
    return { eligible: false as const, reason: 'FULL_FORECLOSURE_DISABLED_BY_POLICY' };
  }
  if (snapshot.elapsedMonths < policy.minHoldingMonths) {
    return {
      eligible: false as const,
      reason: `MINIMUM_HOLDING_PERIOD_NOT_MET:${policy.minHoldingMonths}m`,
    };
  }

  const penaltyCharge =
    policy.penaltyHandling === 'COLLECT_IN_FULL' ? penalties : new DepositDecimal(0);
  const baseForCharge =
    snapshot.mode === 'FULL_FORECLOSURE'
      ? principal
      : new DepositDecimal(snapshot.requestedAmount ?? '0');
  const foreclosureCharge = baseForCharge
    .mul(policy.foreclosureChargePct)
    .div(100)
    .toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP);

  const grossSettlement =
    snapshot.mode === 'FULL_FORECLOSURE'
      ? principal.plus(accrued).plus(penaltyCharge).plus(foreclosureCharge)
      : baseForCharge.plus(foreclosureCharge);
  const netPayable = DepositDecimal.max(0, grossSettlement.minus(advance));

  return {
    eligible: true as const,
    mode: snapshot.mode,
    outstandingPrincipal: principal.toFixed(2),
    accruedInterest: accrued.toFixed(2),
    penaltyApplied: penaltyCharge.toFixed(2),
    foreclosureChargePct: policy.foreclosureChargePct,
    foreclosureCharge: foreclosureCharge.toFixed(2),
    advanceAdjusted: DepositDecimal.min(grossSettlement, advance).toFixed(2),
    finalSettlementAmount: netPayable.toFixed(2),
    securityReleaseChecklist: snapshot.mode === 'FULL_FORECLOSURE' ? policy.securityReleaseChecklist : [],
    approvalHierarchy: policy.approvalHierarchy,
    settlementDocuments: policy.settlementDocuments,
  };
}

/**
 * Pure operational approval limit check for Branch Manager / Checker execution.
 */
export function evaluateOperationalApprovalAuthority(
  limits: z.output<typeof operationalApprovalLimitsPayloadSchema>,
  actor: { isBranchManager: boolean; branchApprovalLimit: string | null; reviewerRole: 'maker' | 'checker' | null },
  operation: 'PREMATURE_CLOSURE' | 'LOAN_FORECLOSURE',
  amount: string,
): { authorized: boolean; escalateToManagement: boolean; effectiveLimit: string; reason: string } {
  const txAmt = new DepositDecimal(amount);
  const escalation = new DepositDecimal(limits.escalationThreshold);

  if (txAmt.gt(escalation)) {
    return {
      authorized: false,
      escalateToManagement: true,
      effectiveLimit: limits.escalationThreshold,
      reason: 'EXCEEDS_ESCALATION_THRESHOLD',
    };
  }

  if (actor.reviewerRole === 'checker') {
    const checkerLimit = new DepositDecimal(limits.checkerRoutineLimit);
    return {
      authorized: txAmt.lte(checkerLimit),
      escalateToManagement: txAmt.gt(checkerLimit),
      effectiveLimit: limits.checkerRoutineLimit,
      reason: txAmt.lte(checkerLimit) ? 'WITHIN_CHECKER_LIMIT' : 'EXCEEDS_CHECKER_LIMIT',
    };
  }

  if (actor.isBranchManager) {
    const policyLimit = new DepositDecimal(
      operation === 'PREMATURE_CLOSURE'
        ? limits.branchManagerPrematureClosureLimit
        : limits.branchManagerForeclosureLimit,
    );
    const personalLimit = actor.branchApprovalLimit
      ? new DepositDecimal(actor.branchApprovalLimit)
      : policyLimit;
    const effective = DepositDecimal.min(policyLimit, personalLimit);
    return {
      authorized: txAmt.lte(effective),
      escalateToManagement: txAmt.gt(effective),
      effectiveLimit: effective.toFixed(2),
      reason: txAmt.lte(effective) ? 'WITHIN_BRANCH_MANAGER_LIMIT' : 'EXCEEDS_BRANCH_MANAGER_LIMIT',
    };
  }

  return {
    authorized: false,
    escalateToManagement: true,
    effectiveLimit: '0.00',
    reason: 'APPROVAL_ROLE_REQUIRED',
  };
}

/**
 * Compliance & governance summary dashboard (P2).
 */
export async function getComplianceGovernanceDashboard(
  actor: OperationalPolicyActor,
  asOfDateInput?: string,
) {
  const perms = await resolvePerms(prisma, actor);
  assertNidhiGovernancePermission(perms, 'policy.view');
  const asOfDate = asOfDateInput ?? formatIndiaBusinessDate();
  const thirtyDaysAhead = new Date(`${asOfDate}T00:00:00.000Z`);
  thirtyDaysAhead.setUTCDate(thirtyDaysAhead.getUTCDate() + 30);
  const thirtyDaysIso = thirtyDaysAhead.toISOString().slice(0, 10);

  const [overrides, opSettings] = await Promise.all([
    prisma.nidhiStatutoryOverride.findMany({
      where: { tenantId: actor.tenantId, appType: actor.appType },
      select: {
        id: true,
        overrideCode: true,
        workflowStatus: true,
        complianceStatus: true,
        effectiveTo: true,
        liveTransactionEligible: true,
      },
    }),
    prisma.appSetting.findMany({
      where: { tenantId: actor.tenantId, group: OP_POLICY_GROUP },
      select: { value: true },
    }),
  ]);

  const activeOverrides = overrides.filter((o) => o.workflowStatus === 'ACTIVE');
  const expiringSoon = activeOverrides.filter((o) => {
    if (!o.effectiveTo) return false;
    const iso = o.effectiveTo.toISOString().slice(0, 10);
    return iso >= asOfDate && iso <= thirtyDaysIso;
  });
  const nonCompliantDeviations = overrides.filter(
    (o) => o.complianceStatus === 'NON_COMPLIANT_DEVIATION' && o.workflowStatus !== 'REVOKED' && o.workflowStatus !== 'CANCELLED',
  );
  const pendingReview = overrides.filter((o) =>
    ['SUBMITTED', 'STATUTORY_CONFLICT_IDENTIFIED', 'PROFESSIONAL_REVIEW', 'COMPANY_AUTHORITY_APPROVAL', 'AUTHORIZED_CHECKER_APPROVAL'].includes(
      o.workflowStatus,
    ),
  );
  const opPolicies = opSettings
    .map((r) => parsePolicyRow(r.value))
    .filter((r): r is OperationalPolicyRecord => Boolean(r));

  return {
    asOfDate,
    totalOverrides: overrides.length,
    activeOverrides: activeOverrides.length,
    liveEligibleOverrides: activeOverrides.filter((o) => o.liveTransactionEligible).length,
    expiringSoonOverrides: expiringSoon.map((o) => ({
      id: o.id,
      overrideCode: o.overrideCode,
      effectiveTo: o.effectiveTo?.toISOString().slice(0, 10) ?? null,
    })),
    nonCompliantDeviations: nonCompliantDeviations.length,
    pendingOverrideReviews: pendingReview.length,
    activeOperationalPolicies: opPolicies.filter((p) => p.status === 'ACTIVE').length,
    pendingOperationalPolicies: opPolicies.filter((p) => p.status === 'SUBMITTED').length,
  };
}
