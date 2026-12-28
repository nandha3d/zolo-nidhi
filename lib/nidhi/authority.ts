import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import {
  getNidhiEdition,
  getNidhiHostedProfile,
  isNidhiSandboxRuntimeAllowed,
  isNidhiStaffScope,
  NIDHI_APP_TYPE,
} from '@/lib/nidhi/edition';

export type NidhiFinancialAuthorityRole =
  | 'maker'
  | 'checker'
  | 'teller'
  | 'management_authority'
  | 'branch_manager';

export type NidhiProfessionalDesignation =
  | 'finance_officer'
  | 'chartered_accountant'
  | 'company_secretary'
  | 'legal_reviewer'
  | 'compliance_officer'
  | 'auditor';

export type NidhiCredentialStatus =
  | 'SYNTHETIC'
  | 'PENDING'
  | 'VERIFIED'
  | 'REVOKED'
  | 'EXPIRED';

export type NidhiRegistrationBody = 'ICAI' | 'ICSI' | 'BAR_COUNCIL' | 'INTERNAL';

export type NidhiAuthorityGrant = {
  id: string;
  userId: string;
  role: NidhiFinancialAuthorityRole;
  branchId: string; // specific branchId or '*'
  delegatedSourceApproval?: boolean;
  approvalLimitAmount?: string | null;
  delegationRef?: string | null;
  grantedById: string;
  grantedAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedById: string | null;
  reason: string;
  isDelegation: boolean;
};

export type NidhiProfessionalGrant = {
  id: string;
  userId: string;
  designation: NidhiProfessionalDesignation;
  branchId: string; // specific branchId or '*'
  registrationBody: NidhiRegistrationBody | null;
  membershipOrLicenseNo: string | null;
  credentialStatus: NidhiCredentialStatus;
  credentialEvidenceId: string | null;
  grantedById: string;
  grantedAt: string;
  verifiedById: string | null;
  verifiedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedById: string | null;
  reason: string;
};

const AUTHORITY_GRANTS_KEY = 'nidhi_authority_grants';
const PROFESSIONAL_DESIGNATIONS_KEY = 'nidhi_professional_designations';
const DEMO_VIEWER_USERS_KEY = 'nidhi_demo_viewer_users';
export const NIDHI_DEMO_ACCESS_EXPIRY_PREFIX = 'nidhi_demo_access_expiry:';
type DbClient = Prisma.TransactionClient | typeof prisma;

export type NidhiDemoViewerEntry = {
  userId: string;
  expiresAt: string | null;
  grantedAt: string;
  grantedBy: string;
};

function parseDemoViewerEntries(raw: string | null | undefined): NidhiDemoViewerEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as NidhiDemoViewerEntry[]) : [];
  } catch {
    return [];
  }
}

export async function isNidhiDemoViewerInTx(
  db: DbClient,
  tenantId: string,
  userId: string,
  now = new Date(),
): Promise<boolean> {
  if (!userId) return false;
  const row = await db.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: DEMO_VIEWER_USERS_KEY } },
    select: { value: true },
  });
  const entries = parseDemoViewerEntries(row?.value);
  return entries.some(
    (entry) =>
      entry.userId === userId && (!entry.expiresAt || new Date(entry.expiresAt) > now),
  );
}

export async function setNidhiDemoViewerInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  input: { enabled: boolean; expiresAt?: string | null; actorId: string },
) {
  const row = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: DEMO_VIEWER_USERS_KEY } },
    select: { value: true },
  });
  const existing = parseDemoViewerEntries(row?.value).filter((entry) => entry.userId !== userId);
  const next = input.enabled
    ? [
        ...existing,
        {
          userId,
          expiresAt: input.expiresAt ?? null,
          grantedAt: new Date().toISOString(),
          grantedBy: input.actorId,
        },
      ]
    : existing;

  await tx.appSetting.upsert({
    where: { tenantId_key: { tenantId, key: DEMO_VIEWER_USERS_KEY } },
    update: { value: JSON.stringify(next), group: 'nidhi_authority' },
    create: {
      tenantId,
      key: DEMO_VIEWER_USERS_KEY,
      value: JSON.stringify(next),
      group: 'nidhi_authority',
    },
  });
}

export async function isNidhiDemoAccessExpiredInTx(
  db: DbClient,
  tenantId: string,
  userId: string,
  now = new Date(),
): Promise<boolean> {
  if (!userId) return false;
  const setting = await db.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: `${NIDHI_DEMO_ACCESS_EXPIRY_PREFIX}${userId}` } },
    select: { value: true },
  });
  if (!setting?.value) return Boolean(getNidhiHostedProfile());
  const parsed = new Date(setting.value);
  return Number.isNaN(parsed.getTime()) || parsed <= now;
}

export async function setNidhiDemoAccessExpiryInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  expiresAt: Date | null,
) {
  const key = `${NIDHI_DEMO_ACCESS_EXPIRY_PREFIX}${userId}`;
  if (!expiresAt) {
    await tx.appSetting.deleteMany({ where: { tenantId, key } });
    return;
  }
  await tx.appSetting.upsert({
    where: { tenantId_key: { tenantId, key } },
    update: { value: expiresAt.toISOString(), group: 'nidhi_auth' },
    create: { tenantId, key, value: expiresAt.toISOString(), group: 'nidhi_auth' },
  });
}

export function envReviewerRole(userId: string | undefined): 'maker' | 'checker' | null {
  const maker = process.env.NIDHI_POLICY_MAKER_ID;
  const checker = process.env.NIDHI_POLICY_CHECKER_ID;
  if (!maker || !checker || maker === checker) return null;
  if (userId === maker) return 'maker';
  return userId === checker ? 'checker' : null;
}

function parseAuthorityGrants(raw: string | null | undefined): NidhiAuthorityGrant[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as NidhiAuthorityGrant[]) : [];
  } catch {
    return [];
  }
}

function parseProfessionalGrants(raw: string | null | undefined): NidhiProfessionalGrant[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as NidhiProfessionalGrant[]) : [];
  } catch {
    return [];
  }
}

export function isProfessionalGrantActive(
  grant: NidhiProfessionalGrant,
  branchId: string | null | undefined,
  options: { requireVerifiedCredential?: boolean; now?: Date } = {},
): boolean {
  const now = options.now ?? new Date();
  if (grant.revokedAt) return false;
  if (grant.credentialStatus === 'REVOKED' || grant.credentialStatus === 'EXPIRED') return false;
  if (grant.expiresAt && new Date(grant.expiresAt) <= now) return false;
  if (grant.branchId !== '*' && (!branchId || grant.branchId !== branchId)) return false;
  if (options.requireVerifiedCredential) {
    return grant.credentialStatus === 'VERIFIED';
  }
  return grant.credentialStatus === 'VERIFIED' || grant.credentialStatus === 'SYNTHETIC';
}

export async function readProfessionalGrantsInTx(
  db: DbClient,
  tenantId: string,
): Promise<NidhiProfessionalGrant[]> {
  const setting = await db.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: PROFESSIONAL_DESIGNATIONS_KEY } },
    select: { value: true },
  });
  return parseProfessionalGrants(setting?.value);
}

export async function resolveNidhiProfessionalDesignationsInTx(
  db: DbClient,
  input: { tenantId: string; branchId: string | null | undefined; userId: string | undefined },
  options: { requireVerifiedCredential?: boolean; now?: Date } = {},
): Promise<{
  activeProfessionalGrants: NidhiProfessionalGrant[];
  designations: NidhiProfessionalDesignation[];
  verifiedDesignations: NidhiProfessionalDesignation[];
}> {
  if (!input.userId) {
    return { activeProfessionalGrants: [], designations: [], verifiedDesignations: [] };
  }
  const now = options.now ?? new Date();
  const grants = await readProfessionalGrantsInTx(db, input.tenantId);
  const active = grants.filter(
    (g) => g.userId === input.userId && isProfessionalGrantActive(g, input.branchId, { requireVerifiedCredential: false, now }),
  );
  const filtered = options.requireVerifiedCredential
    ? active.filter((g) => g.credentialStatus === 'VERIFIED')
    : active;
  const designations = Array.from(new Set(filtered.map((g) => g.designation)));
  const verifiedDesignations = Array.from(
    new Set(active.filter((g) => g.credentialStatus === 'VERIFIED').map((g) => g.designation)),
  );
  return { activeProfessionalGrants: filtered, designations, verifiedDesignations };
}

export function isAuthorityGrantActive(
  grant: NidhiAuthorityGrant,
  branchId: string | null | undefined,
  now = new Date(),
): boolean {
  if (grant.revokedAt) return false;
  if (grant.expiresAt && new Date(grant.expiresAt) <= now) return false;
  if (grant.branchId !== '*' && (!branchId || grant.branchId !== branchId)) return false;
  return true;
}

export async function readAuthorityGrantsInTx(
  db: DbClient,
  tenantId: string,
): Promise<NidhiAuthorityGrant[]> {
  const setting = await db.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: AUTHORITY_GRANTS_KEY } },
    select: { value: true },
  });
  return parseAuthorityGrants(setting?.value);
}

export async function resolveNidhiStaffAuthoritiesInTx(
  db: DbClient,
  input: { tenantId: string; branchId: string | null | undefined; userId: string | undefined },
  now = new Date(),
): Promise<{
  reviewerRole: 'maker' | 'checker' | null;
  isTeller: boolean;
  isManagementAuthority: boolean;
  isBranchManager: boolean;
  branchApprovalLimit: string | null;
  canInitiateOverride: boolean;
  activeGrants: NidhiAuthorityGrant[];
}> {
  if (!input.userId) {
    return {
      reviewerRole: null,
      isTeller: false,
      isManagementAuthority: false,
      isBranchManager: false,
      branchApprovalLimit: null,
      canInitiateOverride: false,
      activeGrants: [],
    };
  }
  if (await isNidhiDemoViewerInTx(db, input.tenantId, input.userId, now)) {
    return {
      reviewerRole: null,
      isTeller: false,
      isManagementAuthority: false,
      isBranchManager: false,
      branchApprovalLimit: null,
      canInitiateOverride: false,
      activeGrants: [],
    };
  }
  const grants = await readAuthorityGrantsInTx(db, input.tenantId);
  const activeGrants = grants.filter(
    (g) => g.userId === input.userId && isAuthorityGrantActive(g, input.branchId, now),
  );

  const envRole = envReviewerRole(input.userId);
  const hasMaker = envRole === 'maker' || activeGrants.some((g) => g.role === 'maker');
  const hasChecker = envRole === 'checker' || activeGrants.some((g) => g.role === 'checker');
  const isTeller = activeGrants.some((g) => g.role === 'teller');
  const isManagementAuthority = activeGrants.some((g) => g.role === 'management_authority');
  const isBranchManager = activeGrants.some((g) => g.role === 'branch_manager');
  const limitCandidates = activeGrants
    .filter((g) => g.role === 'branch_manager' && g.approvalLimitAmount)
    .map((g) => g.approvalLimitAmount as string)
    .filter((value) => Number.isFinite(Number(value)) && Number(value) >= 0);
  const branchApprovalLimit = limitCandidates.length > 0
    ? limitCandidates.sort((a, b) => Number(b) - Number(a))[0]
    : null;

  // Strict separation of duties: a user with both maker and checker fails closed.
  let reviewerRole: 'maker' | 'checker' | null = null;
  if (hasMaker && !hasChecker) reviewerRole = 'maker';
  else if (hasChecker && !hasMaker) reviewerRole = 'checker';

  return {
    reviewerRole,
    isTeller,
    isManagementAuthority,
    isBranchManager,
    branchApprovalLimit,
    canInitiateOverride: reviewerRole === 'maker' || isManagementAuthority,
    activeGrants,
  };
}

export async function resolveNidhiAuthorityRoleInTx(
  db: DbClient,
  input: { tenantId: string; branchId: string | null | undefined; userId: string | undefined },
  now = new Date(),
): Promise<'maker' | 'checker' | null> {
  const resolved = await resolveNidhiStaffAuthoritiesInTx(db, input, now);
  return resolved.reviewerRole;
}

export async function resolveNidhiAuthorityRole(
  input: { tenantId: string; branchId: string | null | undefined; userId: string | undefined },
  now = new Date(),
): Promise<'maker' | 'checker' | null> {
  return resolveNidhiAuthorityRoleInTx(prisma, input, now);
}

export async function listNidhiAuthorityGrants(actor: {
  tenantId: string;
  appType: string;
  role: string;
  userId: string;
}) {
  const edition = getNidhiEdition();
  if (!edition || !isNidhiSandboxRuntimeAllowed() || !isNidhiStaffScope(edition, actor) || actor.role !== 'superadmin') {
    throw new Error('NIDHI_STAFF_ADMIN_FORBIDDEN');
  }
  return readAuthorityGrantsInTx(prisma, edition.tenantId);
}

export async function grantNidhiFinancialAuthority(
  actor: { tenantId: string; appType: string; role: string; userId: string },
  input: {
    targetUserId: string;
    authorityRole: NidhiFinancialAuthorityRole;
    branchId: string;
    reason: string;
    expiresAt?: string;
    isDelegation?: boolean;
    approvalLimitAmount?: string | null;
    delegationRef?: string | null;
  },
) {
  const edition = getNidhiEdition();
  if (!edition || !isNidhiSandboxRuntimeAllowed() || !isNidhiStaffScope(edition, actor) || actor.role !== 'superadmin') {
    throw new Error('NIDHI_STAFF_ADMIN_FORBIDDEN');
  }
  if (typeof input?.targetUserId !== 'string' || !input.targetUserId.trim()) {
    throw new Error('NIDHI_GRANT_TARGET_INVALID');
  }
  if (!['maker', 'checker', 'teller', 'management_authority', 'branch_manager'].includes(input?.authorityRole)) {
    throw new Error('NIDHI_GRANT_ROLE_INVALID');
  }
  if (input.approvalLimitAmount != null && input.approvalLimitAmount !== '') {
    const parsedLimit = Number(input.approvalLimitAmount);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 0) {
      throw new Error('NIDHI_GRANT_APPROVAL_LIMIT_INVALID');
    }
  }
  if (typeof input?.branchId !== 'string' || !input.branchId.trim()) {
    throw new Error('NIDHI_GRANT_BRANCH_INVALID');
  }
  if (typeof input?.reason !== 'string' || !input.reason.trim()) {
    throw new Error('NIDHI_AUTHORITY_REASON_REQUIRED');
  }
  if (input.targetUserId === actor.userId) {
    throw new Error('NIDHI_SELF_GRANT_FORBIDDEN');
  }
  const cleanReason = input.reason.trim();

  let expiresIso: string | null = null;
  if (input.expiresAt?.trim()) {
    const parsed = new Date(input.expiresAt.trim());
    if (Number.isNaN(parsed.getTime()) || parsed <= new Date()) {
      throw new Error('NIDHI_AUTHORITY_EXPIRY_INVALID');
    }
    expiresIso = parsed.toISOString();
  }

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${edition.tenantId} FOR UPDATE`;
    const target = await tx.user.findFirst({
      where: {
        id: input.targetUserId,
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        role: { in: ['superadmin', 'admin', 'agent'] },
        status: 'active',
        deletedAt: null,
      },
      select: { id: true, role: true, branchId: true },
    });
    if (!target) throw new Error('NIDHI_STAFF_NOT_FOUND');

    if (input.authorityRole !== 'teller' && !['superadmin', 'admin'].includes(target.role)) {
      throw new Error('NIDHI_AUTHORITY_STAFF_ROLE_INELIGIBLE');
    }

    if (input.branchId !== '*') {
      const branch = await tx.branch.findFirst({
        where: { id: input.branchId, tenantId: edition.tenantId, status: 'active', deletedAt: null },
        select: { id: true },
      });
      if (!branch) throw new Error('NIDHI_BRANCH_NOT_FOUND');
    }

    const now = new Date();
    const existing = await readAuthorityGrantsInTx(tx, edition.tenantId);
    const activeForTarget = existing.filter(
      (g) =>
        g.userId === target.id &&
        !g.revokedAt &&
        (!g.expiresAt || new Date(g.expiresAt) > now),
    );

    const envRole = envReviewerRole(target.id);
    if (
      (input.authorityRole === 'maker' &&
        (envRole === 'checker' || activeForTarget.some((g) => g.role === 'checker'))) ||
      (input.authorityRole === 'checker' &&
        (envRole === 'maker' || activeForTarget.some((g) => g.role === 'maker')))
    ) {
      throw new Error('NIDHI_AUTHORITY_DUAL_ROLE_CONFLICT');
    }

    const grant: NidhiAuthorityGrant = {
      id: `auth-${randomUUID()}`,
      userId: target.id,
      role: input.authorityRole,
      branchId: input.branchId,
      approvalLimitAmount:
        input.approvalLimitAmount != null && String(input.approvalLimitAmount).trim() !== ''
          ? Number(input.approvalLimitAmount).toFixed(2)
          : null,
      delegationRef: input.delegationRef?.trim() || null,
      grantedById: actor.userId,
      grantedAt: now.toISOString(),
      expiresAt: expiresIso,
      revokedAt: null,
      revokedById: null,
      reason: cleanReason,
      isDelegation: Boolean(input.isDelegation || expiresIso || input.delegationRef?.trim()),
    };

    const nextGrants = [...existing, grant];
    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: edition.tenantId, key: AUTHORITY_GRANTS_KEY } },
      update: { value: JSON.stringify(nextGrants), group: 'nidhi_authority' },
      create: {
        tenantId: edition.tenantId,
        key: AUTHORITY_GRANTS_KEY,
        value: JSON.stringify(nextGrants),
        group: 'nidhi_authority',
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_authority_granted',
        entityType: 'user',
        entityId: target.id,
        newValue: JSON.stringify(grant),
      },
    });

    return grant;
  });
}

export async function revokeNidhiFinancialAuthority(
  actor: { tenantId: string; appType: string; role: string; userId: string },
  input: { grantId: string; reason: string },
) {
  const edition = getNidhiEdition();
  if (!edition || !isNidhiSandboxRuntimeAllowed() || !isNidhiStaffScope(edition, actor) || actor.role !== 'superadmin') {
    throw new Error('NIDHI_STAFF_ADMIN_FORBIDDEN');
  }
  const cleanReason = input.reason.trim() || 'revoked_by_superadmin';

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${edition.tenantId} FOR UPDATE`;
    const existing = await readAuthorityGrantsInTx(tx, edition.tenantId);
    const idx = existing.findIndex((g) => g.id === input.grantId);
    if (idx < 0) throw new Error('NIDHI_AUTHORITY_GRANT_NOT_FOUND');
    const current = existing[idx];
    if (current.revokedAt) return current;

    const now = new Date();
    const updated: NidhiAuthorityGrant = {
      ...current,
      revokedAt: now.toISOString(),
      revokedById: actor.userId,
      reason: `${current.reason} | revoked: ${cleanReason}`.slice(0, 255),
    };
    const nextGrants = existing.map((g, i) => (i === idx ? updated : g));

    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: edition.tenantId, key: AUTHORITY_GRANTS_KEY } },
      update: { value: JSON.stringify(nextGrants), group: 'nidhi_authority' },
      create: {
        tenantId: edition.tenantId,
        key: AUTHORITY_GRANTS_KEY,
        value: JSON.stringify(nextGrants),
        group: 'nidhi_authority',
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_authority_revoked',
        entityType: 'user',
        entityId: current.userId,
        oldValue: JSON.stringify(current),
        newValue: JSON.stringify(updated),
      },
    });

    return updated;
  });
}

export async function updateDelegatedSourceApproval(
  actor: { tenantId: string; appType: string; role: string; userId: string },
  input: { grantId: string; delegatedSourceApproval: boolean; reason: string },
) {
  const edition = getNidhiEdition();
  if (!edition || !isNidhiSandboxRuntimeAllowed() || !isNidhiStaffScope(edition, actor) || actor.role !== 'superadmin') {
    throw new Error('NIDHI_STAFF_ADMIN_FORBIDDEN');
  }
  const cleanReason = input.reason.trim();
  if (!cleanReason) throw new Error('NIDHI_AUTHORITY_REASON_REQUIRED');

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${edition.tenantId} FOR UPDATE`;
    const existing = await readAuthorityGrantsInTx(tx, edition.tenantId);
    const idx = existing.findIndex((g) => g.id === input.grantId);
    if (idx < 0) throw new Error('NIDHI_AUTHORITY_GRANT_NOT_FOUND');
    const current = existing[idx];
    if (current.revokedAt) throw new Error('NIDHI_AUTHORITY_GRANT_REVOKED');
    if (current.role !== 'checker') throw new Error('NIDHI_DELEGATED_SOURCE_CHECKER_ONLY');
    if (current.userId === actor.userId) throw new Error('NIDHI_SELF_GRANT_FORBIDDEN');

    const updated: NidhiAuthorityGrant = {
      ...current,
      delegatedSourceApproval: input.delegatedSourceApproval,
    };
    const nextGrants = existing.map((g, i) => (i === idx ? updated : g));
    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: edition.tenantId, key: AUTHORITY_GRANTS_KEY } },
      update: { value: JSON.stringify(nextGrants), group: 'nidhi_authority' },
      create: {
        tenantId: edition.tenantId,
        key: AUTHORITY_GRANTS_KEY,
        value: JSON.stringify(nextGrants),
        group: 'nidhi_authority',
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_delegated_source_approval_updated',
        entityType: 'user',
        entityId: current.userId,
        oldValue: JSON.stringify({ grantId: current.id, delegatedSourceApproval: Boolean(current.delegatedSourceApproval) }),
        newValue: JSON.stringify({ grantId: updated.id, delegatedSourceApproval: input.delegatedSourceApproval, reason: cleanReason }),
      },
    });
    return updated;
  });
}

export async function grantProfessionalDesignation(
  actor: { tenantId: string; appType: string; role: string; userId: string },
  input: {
    targetUserId: string;
    designation: NidhiProfessionalDesignation;
    branchId: string;
    registrationBody?: NidhiRegistrationBody | null;
    membershipOrLicenseNo?: string | null;
    credentialStatus: 'SYNTHETIC' | 'PENDING' | 'VERIFIED';
    credentialEvidenceId?: string | null;
    expiresAt?: string;
    reason: string;
    isProductionMode?: boolean;
  },
) {
  const edition = getNidhiEdition();
  if (!edition || !isNidhiSandboxRuntimeAllowed() || !isNidhiStaffScope(edition, actor) || actor.role !== 'superadmin') {
    throw new Error('NIDHI_STAFF_ADMIN_FORBIDDEN');
  }
  if (input.targetUserId === actor.userId) {
    throw new Error('NIDHI_SELF_GRANT_FORBIDDEN');
  }
  const cleanReason = input.reason.trim();
  if (!cleanReason) throw new Error('NIDHI_AUTHORITY_REASON_REQUIRED');

  const isProd = input.isProductionMode ?? process.env.NIDHI_PRODUCTION_FINANCIAL_EXECUTION === 'true';
  if (isProd && input.credentialStatus === 'SYNTHETIC') {
    throw new Error('NIDHI_SYNTHETIC_CREDENTIAL_BLOCKED_IN_PROD');
  }
  if (isProd && input.credentialStatus === 'VERIFIED' && !input.credentialEvidenceId?.trim()) {
    throw new Error('NIDHI_CREDENTIAL_EVIDENCE_REQUIRED');
  }

  let expiresIso: string | null = null;
  if (input.expiresAt?.trim()) {
    const parsed = new Date(input.expiresAt.trim());
    if (Number.isNaN(parsed.getTime()) || parsed <= new Date()) {
      throw new Error('NIDHI_AUTHORITY_EXPIRY_INVALID');
    }
    expiresIso = parsed.toISOString();
  }

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${edition.tenantId} FOR UPDATE`;
    const target = await tx.user.findFirst({
      where: {
        id: input.targetUserId,
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        role: { in: ['superadmin', 'admin', 'agent'] },
        status: 'active',
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!target) throw new Error('NIDHI_STAFF_NOT_FOUND');

    if (input.branchId !== '*') {
      const branch = await tx.branch.findFirst({
        where: { id: input.branchId, tenantId: edition.tenantId, status: 'active', deletedAt: null },
        select: { id: true },
      });
      if (!branch) throw new Error('NIDHI_BRANCH_NOT_FOUND');
    }

    if (input.credentialEvidenceId?.trim()) {
      const ev = await tx.nidhiEncryptedEvidence.findFirst({
        where: { id: input.credentialEvidenceId.trim(), tenantId: edition.tenantId, appType: NIDHI_APP_TYPE },
        select: { id: true },
      });
      if (!ev) throw new Error('NIDHI_CREDENTIAL_EVIDENCE_NOT_FOUND');
    }

    const now = new Date();
    const existing = await readProfessionalGrantsInTx(tx, edition.tenantId);
    const grant: NidhiProfessionalGrant = {
      id: `prof-${randomUUID()}`,
      userId: target.id,
      designation: input.designation,
      branchId: input.branchId,
      registrationBody: input.registrationBody ?? null,
      membershipOrLicenseNo: input.membershipOrLicenseNo?.trim() || null,
      credentialStatus: input.credentialStatus,
      credentialEvidenceId: input.credentialEvidenceId?.trim() || null,
      grantedById: actor.userId,
      grantedAt: now.toISOString(),
      verifiedById: input.credentialStatus === 'VERIFIED' ? actor.userId : null,
      verifiedAt: input.credentialStatus === 'VERIFIED' ? now.toISOString() : null,
      expiresAt: expiresIso,
      revokedAt: null,
      revokedById: null,
      reason: cleanReason,
    };
    const nextGrants = [...existing, grant];

    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: edition.tenantId, key: PROFESSIONAL_DESIGNATIONS_KEY } },
      update: { value: JSON.stringify(nextGrants), group: 'nidhi_authority' },
      create: {
        tenantId: edition.tenantId,
        key: PROFESSIONAL_DESIGNATIONS_KEY,
        value: JSON.stringify(nextGrants),
        group: 'nidhi_authority',
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_professional_designation_granted',
        entityType: 'user',
        entityId: target.id,
        newValue: JSON.stringify(grant),
      },
    });
    return grant;
  });
}

export async function revokeProfessionalDesignation(
  actor: { tenantId: string; appType: string; role: string; userId: string },
  input: { grantId: string; reason: string },
) {
  const edition = getNidhiEdition();
  if (!edition || !isNidhiSandboxRuntimeAllowed() || !isNidhiStaffScope(edition, actor) || actor.role !== 'superadmin') {
    throw new Error('NIDHI_STAFF_ADMIN_FORBIDDEN');
  }
  const cleanReason = input.reason.trim() || 'revoked_by_superadmin';

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${edition.tenantId} FOR UPDATE`;
    const existing = await readProfessionalGrantsInTx(tx, edition.tenantId);
    const idx = existing.findIndex((g) => g.id === input.grantId);
    if (idx < 0) throw new Error('NIDHI_AUTHORITY_GRANT_NOT_FOUND');
    const current = existing[idx];
    if (current.revokedAt) return current;

    const now = new Date();
    const updated: NidhiProfessionalGrant = {
      ...current,
      credentialStatus: 'REVOKED',
      revokedAt: now.toISOString(),
      revokedById: actor.userId,
      reason: `${current.reason} | revoked: ${cleanReason}`.slice(0, 255),
    };
    const nextGrants = existing.map((g, i) => (i === idx ? updated : g));
    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: edition.tenantId, key: PROFESSIONAL_DESIGNATIONS_KEY } },
      update: { value: JSON.stringify(nextGrants), group: 'nidhi_authority' },
      create: {
        tenantId: edition.tenantId,
        key: PROFESSIONAL_DESIGNATIONS_KEY,
        value: JSON.stringify(nextGrants),
        group: 'nidhi_authority',
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_professional_designation_revoked',
        entityType: 'user',
        entityId: current.userId,
        oldValue: JSON.stringify(current),
        newValue: JSON.stringify(updated),
      },
    });
    return updated;
  });
}

export type StatutorySourcePermissions = {
  canView: boolean;
  canReportBrokenUrl: boolean;
  canProposeCorrection: boolean;
  canRetrieveAndArchive: boolean;
  canUploadDocument: boolean;
  canSubmitForReview: boolean;
  canApproveFinancialSources: boolean;
  canApproveLegalSources: boolean;
  canApproveStatutorySources: boolean;
  canApproveLegalInterpretation: boolean;
  canApproveDelegatedSources: boolean;
  canCertifyCompaniesAct: boolean;
  canCertifyNidhiRules: boolean;
  canCertifyAuditedFinancials: boolean;
  canCertifyNof: boolean;
  canCertifyStatutoryReserve: boolean;
  canAuthorizePolicyActivation: boolean;
  canRecordSupportingReview: boolean;
  canManageStaffPermissions: boolean;
  canOverrideProfessionalCertification: false;
  designations: NidhiProfessionalDesignation[];
  verifiedDesignations: NidhiProfessionalDesignation[];
};

export function resolveStatutorySourcePermissions(input: {
  staffRole: string;
  isReadOnlyViewer: boolean;
  reviewerRole: 'maker' | 'checker' | null;
  delegatedSourceApproval: boolean;
  designations: readonly NidhiProfessionalDesignation[];
  verifiedDesignations: readonly NidhiProfessionalDesignation[];
  isProductionMode: boolean;
}): StatutorySourcePermissions {
  const effective = input.isProductionMode ? input.verifiedDesignations : input.designations;
  const isCa = effective.includes('chartered_accountant');
  const isCs = effective.includes('company_secretary');
  const isLegal = effective.includes('legal_reviewer');
  const isSuperadmin = input.staffRole === 'superadmin';
  const canMutate = !input.isReadOnlyViewer;
  // Exact authority matrix alignment:
  // - Upload regulatory source / submit for review: Maker ONLY
  // - Financial verification: CA ONLY
  // - Statutory verification: CS ONLY
  // - Legal interpretation: Legal ONLY
  // - Authorize policy activation / manage user permissions: Owner/Superadmin ONLY (never confers statutory authority)
  // - Override statutory restriction / modify historical decisions: NO for all roles
  const isMakerOnly = canMutate && input.reviewerRole === 'maker';
  const hasDelegatedChecker = canMutate && input.reviewerRole === 'checker' && input.delegatedSourceApproval;

  return {
    canView: true,
    canReportBrokenUrl: canMutate,
    canProposeCorrection: canMutate,
    canRetrieveAndArchive: isMakerOnly,
    canUploadDocument: isMakerOnly,
    canSubmitForReview: isMakerOnly,
    canApproveFinancialSources: canMutate && isCa,
    canApproveLegalSources: canMutate && isCs,
    canApproveStatutorySources: canMutate && isCs,
    canApproveLegalInterpretation: canMutate && isLegal,
    canApproveDelegatedSources: hasDelegatedChecker,
    canCertifyCompaniesAct: canMutate && isCs,
    canCertifyNidhiRules: canMutate && isCs,
    canCertifyAuditedFinancials: canMutate && isCa,
    canCertifyNof: canMutate && isCa,
    canCertifyStatutoryReserve: canMutate && isCa,
    canAuthorizePolicyActivation: canMutate && isSuperadmin,
    canRecordSupportingReview: canMutate && (isCa || isCs || isLegal),
    canManageStaffPermissions: canMutate && isSuperadmin,
    canOverrideProfessionalCertification: false,
    designations: [...input.designations],
    verifiedDesignations: [...input.verifiedDesignations],
  };
}
