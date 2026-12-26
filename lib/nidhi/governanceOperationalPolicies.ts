import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { closureTransactionOptions } from '@/lib/accounting/nidhiLedger';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { nidhiReference } from './approvalIntent';
import { assertSandboxOnlyFeatureAllowed } from './execution/router';
import { overrideBranchFilter } from './regulatory/statutoryOverride';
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

/** Category C is company-wide. Never guess between competing active codes. */
export async function readClosurePoliciesInTx(
  tx: Prisma.TransactionClient, tenantId: string,
  operation: 'PREMATURE_CLOSURE' | 'MATURITY' | 'LOAN_FORECLOSURE',
) {
  const types: OperationalPolicyType[] = ['OPERATIONAL_APPROVAL_LIMITS'];
  if (operation === 'MATURITY') types.push('MATURITY_CLOSURE_POLICY');
  if (operation === 'LOAN_FORECLOSURE') types.push('LOAN_FORECLOSURE_POLICY');
  const rows = await tx.appSetting.findMany({
    where: { tenantId, group: OP_POLICY_GROUP, OR: types.map(type => ({ key: { startsWith: 'op_policy:' + type + ':' } })) },
    select: { key: true, value: true }, orderBy: { key: 'asc' },
  });
  const active = new Map<OperationalPolicyType, OperationalPolicyRecord>();
  for (const row of rows) {
    const record = parsePolicyRow(row.value);
    if (!record || record.key !== row.key || !types.includes(record.policyType) ||
        row.key !== opPolicyKey(record.policyType, record.policyCode, record.versionNumber)) {
      throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
    }
    if (record.status !== 'ACTIVE') continue;
    if (active.has(record.policyType) || !record.activatedAt || !record.approvedAt || !record.checkerId ||
        record.checkerId === record.makerId || record.revokedAt) throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
    const payload = validatePayload(record.policyType, record.payload);
    const digest = createHash('sha256').update(JSON.stringify({
      policyType: record.policyType, code: record.policyCode, versionNumber: record.versionNumber, payload,
    })).digest('hex');
    if (digest !== record.digest) throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
    active.set(record.policyType, record);
  }
  const limits = active.get('OPERATIONAL_APPROVAL_LIMITS');
  const maturity = active.get('MATURITY_CLOSURE_POLICY');
  const loan = active.get('LOAN_FORECLOSURE_POLICY');
  return {
    versions: Array.from(active.values(), ({ id, digest, policyType, versionNumber }) => ({ id, digest, policyType, versionNumber })),
    limits: limits && operationalApprovalLimitsPayloadSchema.parse(limits.payload),
    maturity: maturity && maturityClosurePolicyPayloadSchema.parse(maturity.payload),
    loan: loan && loanForeclosurePolicyPayloadSchema.parse(loan.payload),
  };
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
  if (!txAmt.isFinite() || txAmt.isNegative() || txAmt.decimalPlaces() > 2) throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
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
    if (!actor.branchApprovalLimit) {
      return { authorized: false, escalateToManagement: true, effectiveLimit: '0.00', reason: 'APPROVAL_ROLE_REQUIRED' };
    }
    const personalLimit = new DepositDecimal(actor.branchApprovalLimit);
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
      where: { tenantId: actor.tenantId, appType: actor.appType, ...overrideBranchFilter(actor.branchId) },
      select: {
        effectiveFrom: true,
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

  const activeOverrides = overrides.filter((o) => o.workflowStatus === 'ACTIVE' &&
    o.effectiveFrom.toISOString().slice(0, 10) <= asOfDate &&
    (!o.effectiveTo || asOfDate < o.effectiveTo.toISOString().slice(0, 10)));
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

type ClosureOperation = Parameters<typeof readClosurePoliciesInTx>[2];
type ClosurePolicies = Awaited<ReturnType<typeof readClosurePoliciesInTx>>;
const signoffAction = 'nidhi_closure_limit_signoff';

function closureMandate(policies: ClosurePolicies, operation: ClosureOperation, amount: string) {
  const amountDecimal = new DepositDecimal(amount);
  if (!amountDecimal.isFinite() || amountDecimal.lt(0)) throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
  const limits = policies.limits;
  const hierarchy = policies.loan?.approvalHierarchy;
  const management = hierarchy === 'MANAGEMENT_ESCALATION' ||
    (policies.maturity && amountDecimal.gt(policies.maturity.approvalLimit)) ||
    (limits && amountDecimal.gt(limits.escalationThreshold));
  const checker = !limits || (operation === 'MATURITY' ? amountDecimal.lte(limits.checkerRoutineLimit) :
    evaluateOperationalApprovalAuthority(limits, { reviewerRole: 'checker', isBranchManager: false, branchApprovalLimit: null },
      operation, amount).authorized);
  if (management) return 'management_authority';
  if (hierarchy === 'BRANCH_MANAGER_WITHIN_LIMIT' || (!checker && operation === 'PREMATURE_CLOSURE')) {
    if (limits && amountDecimal.lte(operation === 'LOAN_FORECLOSURE'
      ? limits.branchManagerForeclosureLimit : limits.branchManagerPrematureClosureLimit)) return 'branch_manager';
    return 'management_authority';
  }
  return checker ? 'checker' : 'management_authority';
}

export function closureControlSnapshot(policies: ClosurePolicies, operation: ClosureOperation, amount: string) {
  if (!policies.versions.length) return undefined;
  return {
    operation, amount, versions: policies.versions, mandate: closureMandate(policies, operation, amount),
    requiredDocuments: [...new Set([...(policies.limits?.requiredDocuments ?? []), ...(policies.loan?.settlementDocuments ?? [])])],
    maturity: policies.maturity,
  };
}

type Control = NonNullable<ReturnType<typeof closureControlSnapshot>>;

async function delegateRole(tx: Prisma.TransactionClient, actor: OperationalPolicyActor, control: Control) {
  const auth = await resolveNidhiStaffAuthoritiesInTx(tx, actor);
  if (auth.isManagementAuthority) return 'management_authority';
  if (control.mandate === 'branch_manager' && auth.isBranchManager && auth.branchApprovalLimit &&
      control.operation !== 'MATURITY') {
    const { limits } = await readClosurePoliciesInTx(tx, actor.tenantId, control.operation);
    if (limits && evaluateOperationalApprovalAuthority(limits, { ...auth, reviewerRole: null },
        control.operation, control.amount).authorized) return 'branch_manager';
  }
  return null;
}

function signoffEvidence(request: { policyEvidenceId: string | null; payloadHash: string; evidenceArtifactIds: unknown },
  quoteHash: string, amount: string) {
  if (!request.policyEvidenceId) throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  return JSON.stringify({ policyEvidenceId: request.policyEvidenceId, payloadHash: request.payloadHash,
    evidence: request.evidenceArtifactIds, quoteHash, amount });
}

type ClosureRequest = Prisma.NidhiWorkflowRequestGetPayload<object>;
const pendingClosure = {
  stage: { in: ['SUBMITTED', 'IN_REVIEW'] },
  operationKind: { in: ['approveSettlement', 'loanV2BankPayment'] },
};

async function closureFacts(tx: Prisma.TransactionClient, actor: OperationalPolicyActor, request: ClosureRequest) {
  const payload = z.object({ settlementId: z.string().optional(), businessDate: z.string().optional(),
    expectedQuoteHash: z.string().optional(), quote: z.unknown().optional() }).parse(request.payloadJson);
  if (request.operationKind === 'approveSettlement') {
    const { readSettlementForApproval } = await import('./deposits/settlement');
    const { row, computed } = await readSettlementForApproval(tx, actor,
      nidhiReference.parse(payload.settlementId), payload.businessDate);
    if (row.accountId !== request.subjectRef) throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');
    return { control: computed.control, quoteHash: row.quoteHash, reference: computed.account.accountNumber };
  }
  const { readForeclosureForApproval } = await import('./loanV2Servicing');
  const { control, quoteHash, reference } = await readForeclosureForApproval(tx, actor, request.subjectRef, payload.quote);
  if (payload.expectedQuoteHash !== quoteHash) throw new Error('NIDHI_LOAN_V2_PAYMENT_STALE');
  return { control, quoteHash, reference };
}

async function activeSigner(tx: Prisma.TransactionClient, actor: OperationalPolicyActor,
  request: ClosureRequest, control: Control, quoteHash: string) {
  const { tenantId, appType, branchId } = actor;
  const approval = await tx.auditLog.findFirst({ where: { tenantId, action: signoffAction,
    entityType: 'nidhi_workflow_request', entityId: request.id,
    newValue: signoffEvidence(request, quoteHash, control.amount) }, orderBy: { createdAt: 'desc' } });
  if (!approval?.userId || approval.userId === request.makerId ||
      approval.newValue !== signoffEvidence(request, quoteHash, control.amount)) return null;
  const user = await tx.user.findFirst({ where: { id: approval.userId, tenantId, appType, status: 'active', deletedAt: null },
    select: { id: true, username: true, branchId: true, role: true } });
  if (!user || (user.branchId !== branchId && (user.role !== 'superadmin' || !await tx.branch.findFirst({
    where: { id: branchId, tenantId, superadminId: user.id, status: 'active', deletedAt: null },
  })))) return null;
  const role = await delegateRole(tx, { ...actor, userId: user.id, role: user.role }, control);
  return role ? user : null;
}

export async function listClosureSignoffs(actor: OperationalPolicyActor, visibleIds: string[], language: string) {
  if (actor.isReadOnlyViewer || isProductionFinancialExecutionEnabled()) return [];
  const { tenantId, appType, branchId } = actor;
  const auth = await resolveNidhiStaffAuthoritiesInTx(prisma, actor);
  const delegate = auth.isBranchManager || auth.isManagementAuthority;
  if (!delegate && !visibleIds.length) return [];
  const requests = await prisma.nidhiWorkflowRequest.findMany({ where: {
    tenantId, appType, branchId, ...pendingClosure,
    ...(delegate ? {} : { id: { in: visibleIds } }),
    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
  }, orderBy: { createdAt: 'asc' } });
  const items = [];
  for (const request of requests) {
    if (!request.policyEvidenceId || (request.operationKind === 'loanV2BankPayment' &&
        !z.object({ quote: z.object({ operation: z.literal('FORECLOSURE') }) }).safeParse(request.payloadJson).success)) continue;
    try {
      const { control, reference, quoteHash } = await closureFacts(prisma, actor, request);
      if (!control || control.mandate === 'checker') continue;
      const eligible = delegate && request.makerId !== actor.userId && !!await delegateRole(prisma, actor, control);
      if (!eligible && !visibleIds.includes(request.id)) continue;
      const signer = await activeSigner(prisma, actor, request, control, quoteHash);
      const maker = await prisma.user.findFirst({ where: { tenantId, appType, id: request.makerId }, select: { username: true } });
      items.push({ requestId: request.id, reference, maker: maker?.username ?? null,
        operation: control.operation, mandate: control.mandate, amount: control.amount,
        documents: control.requiredDocuments, signedBy: signer?.username ?? null,
        eligible, canReview: !!signer && signer.id !== actor.userId, expectedQuoteHash: quoteHash,
        expectedRevision: request.revision, expires: request.expiresAt?.toLocaleString(language, { timeZone: 'Asia/Kolkata' }) });
    } catch (error) {
      // A stale quote cannot be signed. Keep the remaining requests accessible.
      if (!(error instanceof z.ZodError) && !(error instanceof Error && error.message.startsWith('NIDHI_'))) throw error;
    }
  }
  return items;
}

export type ClosureSignoff = Awaited<ReturnType<typeof listClosureSignoffs>>[number];

/** Additional sign-off never substitutes for the independent ledger checker. */
export async function signOffClosureLimit(actor: OperationalPolicyActor, input: {
  requestId: string; expectedQuoteHash: string; amount: string; expectedRevision?: number;
}) {
  if (!bankSession()) assertSandboxOnlyFeatureAllowed();
  if (actor.isReadOnlyViewer) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  const { tenantId, branchId, appType } = actor;
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
    const request = await tx.nidhiWorkflowRequest.findFirst({ where: {
      id: input.requestId, tenantId, branchId, appType, ...pendingClosure,
    } });
    if (!request) throw new Error('NIDHI_APPROVAL_REQUEST_NOT_FOUND');
    if (request.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if ((request.expiresAt && request.expiresAt <= new Date()) ||
        (input.expectedRevision !== undefined && request.revision !== input.expectedRevision)) {
      throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
    }
    const { control, quoteHash } = await closureFacts(tx, actor, request);
    const amount = new DepositDecimal(input.amount).toFixed(2);
    if (input.expectedQuoteHash !== quoteHash || (control && amount !== control.amount)) {
      throw new Error(request.operationKind === 'approveSettlement' ? 'NIDHI_SETTLEMENT_STALE_QUOTE' : 'NIDHI_LOAN_V2_PAYMENT_STALE');
    }
    if (!control || control.mandate === 'checker') throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
    const role = await delegateRole(tx, actor, control);
    if (!role) throw new Error('NIDHI_GOVERNANCE_PERMISSION_DENIED:closure.approve');
    if (await activeSigner(tx, actor, request, control, quoteHash)) throw new Error('NIDHI_OP_POLICY_INVALID_STATE');
    await tx.auditLog.create({ data: { tenantId, userId: actor.userId, action: signoffAction,
      entityType: 'nidhi_workflow_request', entityId: request.id,
      newValue: signoffEvidence(request, input.expectedQuoteHash, amount) } });
    return { requestId: request.id, role };
  }, closureTransactionOptions);
}

export async function enforceClosureControl(tx: Prisma.TransactionClient, actor: OperationalPolicyActor,
  control: Control | undefined, quoteHash: string, binding: { requestId: string } | { decisionId: string }) {
  if (!control) return;
  if (!bankSession()) assertSandboxOnlyFeatureAllowed();
  const { tenantId, branchId, appType } = actor;
  const authority = await resolveNidhiStaffAuthoritiesInTx(tx, actor);
  if (authority.reviewerRole !== 'checker') throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  if (!control.requiredDocuments.length && control.mandate === 'checker') return;
  const request = await tx.nidhiWorkflowRequest.findFirst({ where: { tenantId, branchId, appType,
    ...('requestId' in binding ? { id: binding.requestId, stage: { in: ['SUBMITTED', 'IN_REVIEW'] } }
      : { policyDecisionId: binding.decisionId, stage: 'AUTHORIZED' }),
    operationKind: control.operation === 'LOAN_FORECLOSURE' ? 'loanV2BankPayment' : 'approveSettlement',
  } });
  if (!request || request.makerId === actor.userId) throw new Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
  const ids = z.array(z.string()).parse(request.evidenceArtifactIds ?? []);
  if (control.requiredDocuments.length && await tx.nidhiEncryptedEvidence.count({
    where: { tenantId, branchId, appType, subjectRef: request.subjectRef, id: { in: ids } },
  }) < control.requiredDocuments.length) throw new Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
  if (control.mandate === 'checker') return;
  const signer = await activeSigner(tx, actor, request, control, quoteHash);
  if (!signer || signer.id === actor.userId) throw new Error('NIDHI_GOVERNANCE_PERMISSION_DENIED:closure.approve');
}
