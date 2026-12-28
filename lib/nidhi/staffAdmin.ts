import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { findScopedNidhiReviewSubject, nidhiReviewRequestKinds } from '@/lib/nidhi/approvals';
import { issueNidhiRecoveryTokenInTx } from '@/lib/nidhi/authRecovery';
import {
  isAuthorityGrantActive,
  isProfessionalGrantActive,
  readAuthorityGrantsInTx,
  readProfessionalGrantsInTx,
  resolveNidhiProfessionalDesignationsInTx,
  resolveNidhiStaffAuthoritiesInTx,
} from '@/lib/nidhi/authority';
import {
  getNidhiEdition,
  isNidhiSandboxLedgerWriteAllowed,
  isNidhiSandboxRuntimeAllowed,
  isNidhiStaffScope,
  NIDHI_APP_TYPE,
  NIDHI_RESET_PASSWORD_PATH,
} from '@/lib/nidhi/edition';
import { assertSandboxPolicyAuthority } from '@/lib/nidhi/policyStore';
import {
  getStaffMfaOverride,
  readStaffMfaPolicyInTx,
  resolveEffectiveStaffMfaRequired,
  saveCompanyMfaPolicyInTx,
  saveStaffMfaOverrideInTx,
  type StaffMfaOverride,
} from '@/lib/mfaPolicy';
import { revokeAllSessionsForUser } from '@/lib/playStaff/maintenance';
import { normalizeModuleList } from '@/types/modules';

const SESSION_REVOKED_KEY_PREFIX = 'nidhi_session_revoked_at:';

export const NIDHI_ALLOWED_STAFF_ROLES = ['superadmin', 'admin', 'agent'] as const;
export type NidhiStaffRole = (typeof NIDHI_ALLOWED_STAFF_ROLES)[number];

type SuperadminActor = {
  tenantId: string;
  appType: string;
  role: string;
  userId: string;
};

function assertSuperadminActor(actor: SuperadminActor) {
  const edition = getNidhiEdition();
  if (!edition || !isNidhiSandboxRuntimeAllowed() || !isNidhiStaffScope(edition, actor) || actor.role !== 'superadmin') {
    throw new Error('NIDHI_STAFF_ADMIN_FORBIDDEN');
  }
  return edition;
}

export async function listNidhiStaffWorkspace(actor: SuperadminActor) {
  const edition = assertSuperadminActor(actor);
  const [staff, branches, allGrants, allProfessionalGrants, mfaPolicy] = await Promise.all([
    prisma.user.findMany({
      where: {
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        role: { in: [...NIDHI_ALLOWED_STAFF_ROLES] },
        deletedAt: null,
      },
      orderBy: [{ createdAt: 'asc' }],
      select: {
        id: true,
        name: true,
        username: true,
        phone: true,
        email: true,
        role: true,
        status: true,
        branchId: true,
        passwordHash: true,
        totpSecret: true,
        branch: { select: { id: true, name: true, code: true } },
      },
    }),
    prisma.branch.findMany({
      where: { tenantId: edition.tenantId, status: 'active', deletedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, code: true },
    }),
    readAuthorityGrantsInTx(prisma, edition.tenantId),
    readProfessionalGrantsInTx(prisma, edition.tenantId),
    readStaffMfaPolicyInTx(prisma, edition.tenantId),
  ]);

  const now = new Date();
  const staffWithAuth = await Promise.all(
    staff.map(async (u) => {
      const [resolved, prof] = await Promise.all([
        resolveNidhiStaffAuthoritiesInTx(
          prisma,
          { tenantId: edition.tenantId, branchId: u.branchId, userId: u.id },
          now,
        ),
        resolveNidhiProfessionalDesignationsInTx(
          prisma,
          { tenantId: edition.tenantId, branchId: u.branchId, userId: u.id },
          { now },
        ),
      ]);
      const tag =
        resolved.reviewerRole ??
        (resolved.isManagementAuthority
          ? 'management_authority'
          : resolved.isBranchManager
            ? 'branch_manager'
            : resolved.isTeller
              ? 'teller'
              : null);
      return {
        id: u.id,
        name: u.name,
        username: u.username,
        phone: u.phone,
        email: u.email,
        role: u.role,
        status: u.status,
        branchId: u.branchId,
        branchLabel: u.branch ? `${u.branch.name}${u.branch.code ? ` (${u.branch.code})` : ''}` : '-',
        hasPassword: Boolean(u.passwordHash),
        totpEnabled: Boolean(u.totpSecret),
        mfaOverride: getStaffMfaOverride(mfaPolicy, u.id),
        mfaRequired: resolveEffectiveStaffMfaRequired(mfaPolicy, u),
        reviewerTag: tag,
        designations: prof.designations,
      };
    }),
  );

  const staffById = new Map(staff.map((u) => [u.id, u.username]));
  const branchById = new Map(branches.map((b) => [b.id, `${b.name}${b.code ? ` (${b.code})` : ''}`]));
  const pendingRoleRows = await prisma.accountingApproval.findMany({
    where: {
      tenantId: edition.tenantId,
      appType: NIDHI_APP_TYPE,
      entityType: 'nidhi_staff_role_assignment',
      status: 'pending',
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });

  return {
    staff: staffWithAuth,
    branches,
    mfaPolicy,
    authorityGrants: allGrants
      .slice()
      .reverse()
      .map((g) => ({
        ...g,
        delegatedSourceApproval: Boolean(g.delegatedSourceApproval),
        username: staffById.get(g.userId) ?? g.userId,
        branchLabel: g.branchId === '*' ? '*' : (branchById.get(g.branchId) ?? g.branchId),
        active: isAuthorityGrantActive(g, g.branchId, now),
      })),
    professionalDesignations: allProfessionalGrants
      .slice()
      .reverse()
      .map((g) => ({
        ...g,
        username: staffById.get(g.userId) ?? g.userId,
        branchLabel: g.branchId === '*' ? '*' : (branchById.get(g.branchId) ?? g.branchId),
        active: isProfessionalGrantActive(g, g.branchId, { now }),
      })),
    pendingRoleAssignments: pendingRoleRows.flatMap((row) => {
      try {
        const note = JSON.parse(row.reviewNote ?? '{}') as { role: string; branchId: string; reason: string };
        return [{
          id: row.id,
          targetUserId: row.entityId,
          username: staffById.get(row.entityId) ?? row.entityId,
          role: note.role,
          branchId: note.branchId,
          branchLabel: branchById.get(note.branchId) ?? note.branchId,
          reason: note.reason,
          requestedById: row.requestedById,
        }];
      } catch {
        return [];
      }
    }),
  };
}

export async function inviteNidhiStaffMember(
  actor: SuperadminActor,
  input: {
    name: string;
    username: string;
    phone: string;
    email?: string;
    role: NidhiStaffRole;
    branchId: string;
  },
) {
  const edition = assertSuperadminActor(actor);
  const name = input.name.trim();
  const username = input.username.trim();
  const phone = input.phone.trim();
  const email = input.email?.trim().toLowerCase() || null;
  if (!name || !/^[a-z0-9_.-]{3,40}$/i.test(username) || !/^[0-9]{10,15}$/.test(phone)) {
    throw new Error('NIDHI_STAFF_INPUT_INVALID');
  }

  return prisma.$transaction(async (tx) => {
    const branch = await tx.branch.findFirst({
      where: { id: input.branchId, tenantId: edition.tenantId, status: 'active', deletedAt: null },
      select: { id: true },
    });
    if (!branch) throw new Error('NIDHI_BRANCH_NOT_FOUND');

    const conflict = await tx.user.findFirst({
      where: {
        tenantId: edition.tenantId,
        OR: [
          { username },
          { phone },
          ...(email ? [{ email }] : []),
        ],
      },
      select: { id: true },
    });
    if (conflict) throw new Error('NIDHI_STAFF_CONFLICT');

    const created = await tx.user.create({
      data: {
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: branch.id,
        name,
        username,
        phone,
        email,
        role: input.role,
        passwordHash: null,
        status: 'active',
      },
      select: { id: true, username: true, role: true, branchId: true },
    });

    const invite = await issueNidhiRecoveryTokenInTx(tx, {
      tenantId: edition.tenantId,
      userId: created.id,
      kind: 'invite',
      issuedBy: actor.userId,
      ttlMinutes: 1440,
    });

    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_staff_created',
        entityType: 'user',
        entityId: created.id,
        newValue: JSON.stringify(created),
      },
    });

    return {
      userId: created.id,
      username: created.username,
      role: created.role,
      branchId: created.branchId,
      inviteCode: invite.code,
      expiresAt: invite.expiresAt,
      invitePath: `${NIDHI_RESET_PASSWORD_PATH}?identifier=${encodeURIComponent(created.username)}&code=${encodeURIComponent(invite.code)}`,
    };
  });
}

export async function updateNidhiStaffRole(
  actor: SuperadminActor,
  input: { targetUserId: string; role: NidhiStaffRole; branchId: string },
) {
  const edition = assertSuperadminActor(actor);
  if (input.targetUserId === actor.userId && input.role !== 'superadmin') {
    throw new Error('NIDHI_SELF_DEMOTION_FORBIDDEN');
  }

  return prisma.$transaction(async (tx) => {
    const branch = await tx.branch.findFirst({
      where: { id: input.branchId, tenantId: edition.tenantId, status: 'active', deletedAt: null },
      select: { id: true },
    });
    if (!branch) throw new Error('NIDHI_BRANCH_NOT_FOUND');

    const target = await tx.user.findFirst({
      where: {
        id: input.targetUserId,
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        role: { in: [...NIDHI_ALLOWED_STAFF_ROLES] },
        deletedAt: null,
      },
      select: { id: true, role: true, branchId: true, status: true },
    });
    if (!target) throw new Error('NIDHI_STAFF_NOT_FOUND');

    if (target.role === 'superadmin' && input.role !== 'superadmin' && target.status === 'active') {
      const otherSuperadmins = await tx.user.count({
        where: {
          tenantId: edition.tenantId,
          appType: NIDHI_APP_TYPE,
          role: 'superadmin',
          status: 'active',
          deletedAt: null,
          id: { not: target.id },
        },
      });
      if (otherSuperadmins < 1) throw new Error('NIDHI_LAST_SUPERADMIN_FORBIDDEN');
    }

    const updated = await tx.user.update({
      where: { id: target.id },
      data: { role: input.role, branchId: branch.id },
      select: { id: true, role: true, branchId: true },
    });

    if (target.role !== input.role || target.branchId !== branch.id) {
      const now = new Date();
      await revokeAllSessionsForUser(tx, { tenantId: edition.tenantId, userId: target.id, now });
      await tx.appSetting.upsert({
        where: { tenantId_key: { tenantId: edition.tenantId, key: `${SESSION_REVOKED_KEY_PREFIX}${target.id}` } },
        update: { value: String(now.getTime()), group: 'nidhi_auth' },
        create: {
          tenantId: edition.tenantId,
          key: `${SESSION_REVOKED_KEY_PREFIX}${target.id}`,
          value: String(now.getTime()),
          group: 'nidhi_auth',
        },
      });
    }

    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_staff_role_updated',
        entityType: 'user',
        entityId: updated.id,
        oldValue: JSON.stringify({ role: target.role, branchId: target.branchId }),
        newValue: JSON.stringify({ role: updated.role, branchId: updated.branchId }),
      },
    });
    return updated;
  });
}

export async function toggleNidhiStaffStatus(actor: SuperadminActor, targetUserId: string) {
  const edition = assertSuperadminActor(actor);
  if (targetUserId === actor.userId) {
    throw new Error('NIDHI_SELF_DEACTIVATION_FORBIDDEN');
  }

  return prisma.$transaction(async (tx) => {
    const target = await tx.user.findFirst({
      where: {
        id: targetUserId,
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        role: { in: [...NIDHI_ALLOWED_STAFF_ROLES] },
        deletedAt: null,
      },
      select: { id: true, status: true, role: true },
    });
    if (!target) throw new Error('NIDHI_STAFF_NOT_FOUND');

    const nextStatus = target.status === 'active' ? 'inactive' : 'active';
    if (nextStatus === 'inactive' && target.role === 'superadmin') {
      const otherSuperadmins = await tx.user.count({
        where: {
          tenantId: edition.tenantId,
          appType: NIDHI_APP_TYPE,
          role: 'superadmin',
          status: 'active',
          deletedAt: null,
          id: { not: target.id },
        },
      });
      if (otherSuperadmins < 1) throw new Error('NIDHI_LAST_SUPERADMIN_FORBIDDEN');
    }

    const updated = await tx.user.update({
      where: { id: target.id },
      data: { status: nextStatus },
      select: { id: true, status: true },
    });

    if (nextStatus === 'inactive') {
      const now = new Date();
      await revokeAllSessionsForUser(tx, { tenantId: edition.tenantId, userId: target.id, now });
      await tx.appSetting.upsert({
        where: { tenantId_key: { tenantId: edition.tenantId, key: `${SESSION_REVOKED_KEY_PREFIX}${target.id}` } },
        update: { value: String(now.getTime()), group: 'nidhi_auth' },
        create: {
          tenantId: edition.tenantId,
          key: `${SESSION_REVOKED_KEY_PREFIX}${target.id}`,
          value: String(now.getTime()),
          group: 'nidhi_auth',
        },
      });
    }

    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_staff_status_updated',
        entityType: 'user',
        entityId: updated.id,
        oldValue: target.status,
        newValue: updated.status,
      },
    });
    return updated;
  });
}

export async function revokeNidhiStaffSessions(actor: SuperadminActor, targetUserId: string) {
  const edition = assertSuperadminActor(actor);
  return prisma.$transaction(async (tx) => {
    const target = await tx.user.findFirst({
      where: {
        id: targetUserId,
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        role: { in: [...NIDHI_ALLOWED_STAFF_ROLES] },
        deletedAt: null,
      },
      select: { id: true, username: true },
    });
    if (!target) throw new Error('NIDHI_STAFF_NOT_FOUND');

    const now = new Date();
    await revokeAllSessionsForUser(tx, { tenantId: edition.tenantId, userId: target.id, now });
    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: edition.tenantId, key: `${SESSION_REVOKED_KEY_PREFIX}${target.id}` } },
      update: { value: String(now.getTime()), group: 'nidhi_auth' },
      create: {
        tenantId: edition.tenantId,
        key: `${SESSION_REVOKED_KEY_PREFIX}${target.id}`,
        value: String(now.getTime()),
        group: 'nidhi_auth',
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_staff_sessions_revoked',
        entityType: 'user',
        entityId: target.id,
        newValue: JSON.stringify({ username: target.username, revokedAt: now.toISOString() }),
      },
    });
    return { userId: target.id, username: target.username, revokedAt: now.toISOString() };
  });
}

export async function listNidhiStaffAuditLogs(actor: SuperadminActor, limit = 25) {
  const edition = assertSuperadminActor(actor);
  const safeLimit = Math.min(Math.max(1, limit), 100);
  const logs = await prisma.auditLog.findMany({
    where: {
      tenantId: edition.tenantId,
      action: {
        in: [
          'nidhi_staff_created',
          'nidhi_staff_role_updated',
          'nidhi_staff_status_updated',
          'nidhi_staff_invite_issued',
          'nidhi_staff_invite_accepted',
          'nidhi_staff_sessions_revoked',
          'nidhi_authority_granted',
          'nidhi_authority_revoked',
          'nidhi_password_reset_requested',
          'nidhi_password_reset_completed',
          'nidhi_password_changed',
          'nidhi_company_profile_updated',
          'nidhi_sandbox_branch_created',
        ],
      },
    },
    orderBy: { createdAt: 'desc' },
    take: safeLimit,
    select: {
      id: true,
      action: true,
      entityType: true,
      entityId: true,
      createdAt: true,
      user: { select: { username: true } },
    },
  });
  return logs.map((entry) => ({
    id: entry.id,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    actorUsername: entry.user?.username ?? '-',
    createdAt: entry.createdAt.toISOString(),
  }));
}

export async function reissueNidhiStaffInvite(
  actor: SuperadminActor,
  targetUserId: string,
  deliveryScope?: { branchId: string; email: string },
) {
  const edition = assertSuperadminActor(actor);
  return prisma.$transaction(async (tx) => {
    const target = await tx.user.findFirst({
      where: {
        id: targetUserId,
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        role: { in: [...NIDHI_ALLOWED_STAFF_ROLES] },
        status: 'active',
        deletedAt: null,
        ...deliveryScope,
      },
      select: { id: true, username: true },
    });
    if (!target) throw new Error('NIDHI_STAFF_NOT_FOUND');

    const invite = await issueNidhiRecoveryTokenInTx(tx, {
      tenantId: edition.tenantId,
      userId: target.id,
      kind: 'invite',
      issuedBy: actor.userId,
      ttlMinutes: 1440,
    });
    return {
      userId: target.id,
      username: target.username,
      inviteCode: invite.code,
      expiresAt: invite.expiresAt,
      invitePath: `${NIDHI_RESET_PASSWORD_PATH}?identifier=${encodeURIComponent(target.username)}&code=${encodeURIComponent(invite.code)}`,
    };
  });
}

export async function reassignPendingNidhiTasks(
  actor: SuperadminActor & { branchId: string },
  input: { fromUserId: string; toUserId: string; reason: string },
) {
  const edition = assertSuperadminActor(actor);
  const reason = input.reason.trim();
  if (!isNidhiSandboxLedgerWriteAllowed()) throw new Error('NIDHI_DEMO_READ_ONLY');
  if (!actor.branchId || reason.length < 2 || reason.length > 200 || input.fromUserId === input.toUserId) {
    throw new Error('NIDHI_TASK_REASSIGN_INVALID');
  }

  return prisma.$transaction(async (tx) => {
    const scope = { tenantId: edition.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId } as const;
    const { tenantId, appType, branchId } = scope;
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
    const operator = await tx.user.findFirst({
      where: {
        id: actor.userId, tenantId, appType, role: 'superadmin', status: 'active', deletedAt: null,
        tenant: { status: 'active', deletedAt: null },
      },
      select: { branchId: true },
    });
    const [branch, grant, fromUser, toUser] = await Promise.all([
      tx.branch.findFirst({
        where: { id: branchId, tenantId, status: 'active', deletedAt: null },
        select: { superadminId: true, enabledModules: true },
      }),
      tx.userBranchModule.findUnique({ where: { userId_branchId: { userId: actor.userId, branchId } } }),
      tx.user.findFirst({
        where: { id: input.fromUserId, tenantId, appType, deletedAt: null },
        select: { id: true },
      }),
      tx.user.findFirst({
        where: { id: input.toUserId, ...scope, status: 'active', deletedAt: null },
        select: { id: true, role: true },
      }),
    ]);
    if (!operator || !branch || (branch.superadminId !== actor.userId && operator.branchId !== branchId) ||
        !normalizeModuleList(branch.enabledModules).includes(appType) ||
        (grant && !normalizeModuleList(grant.enabledModules).includes(appType))) {
      throw new Error('NIDHI_STAFF_ADMIN_FORBIDDEN');
    }
    if (!fromUser || !toUser) throw new Error('NIDHI_STAFF_NOT_FOUND');
    await assertSandboxPolicyAuthority(tx, { ...scope, userId: toUser.id, role: toUser.role }, 'make');

    const currentOwner = {
      OR: [{ nidhiAssigneeId: fromUser.id }, { nidhiAssigneeId: null, requestedById: fromUser.id }],
    };
    const accountingScope = { ...scope, status: 'pending', ...currentOwner };
    const reviewScope = {
      tenantId, appType, status: 'pending',
      AND: [nidhiReviewRequestKinds, currentOwner],
    };
    const [accountingTasks, reviewCandidates] = await Promise.all([
      tx.accountingApproval.findMany({ where: accountingScope, select: { id: true } }),
      tx.approvalRequest.findMany({
        where: reviewScope, select: { id: true, entityType: true, entityId: true },
      }),
    ]);
    const reviewIds: string[] = [];
    for (const request of reviewCandidates) {
      if (await findScopedNidhiReviewSubject(tx, scope, request)) reviewIds.push(request.id);
    }
    const accountingIds = accountingTasks.map((task) => task.id);
    if (accountingIds.length === 0 && reviewIds.length === 0) {
      return { fromUserId: fromUser.id, toUserId: toUser.id, accountingReassigned: 0, reviewRequestsReassigned: 0 };
    }

    const [acctRes, reqRes] = await Promise.all([
      tx.accountingApproval.updateMany({
        where: { ...accountingScope, id: { in: accountingIds } },
        data: { nidhiAssigneeId: toUser.id },
      }),
      tx.approvalRequest.updateMany({
        where: { ...reviewScope, id: { in: reviewIds } },
        data: { nidhiAssigneeId: toUser.id },
      }),
    ]);
    if (acctRes.count !== accountingIds.length || reqRes.count !== reviewIds.length) {
      throw new Error('NIDHI_TASK_REASSIGN_CONFLICT');
    }

    await tx.auditLog.create({
      data: {
        tenantId,
        userId: actor.userId,
        action: 'nidhi_pending_tasks_reassigned',
        entityType: 'user',
        entityId: toUser.id,
        oldValue: JSON.stringify({ fromUserId: fromUser.id }),
        newValue: JSON.stringify({
          appType,
          branchId,
          toUserId: toUser.id,
          accountingReassigned: acctRes.count,
          reviewRequestsReassigned: reqRes.count,
          reason,
        }),
      },
    });
    await tx.auditLog.createMany({
      data: [
        ...accountingIds.map((id) => ({ id, type: 'accounting_approval' })),
        ...reviewIds.map((id) => ({ id, type: 'approval_request' })),
      ].map((task) => ({
        tenantId, userId: actor.userId, action: 'nidhi_pending_task_reassigned',
        entityType: task.type, entityId: task.id,
        oldValue: JSON.stringify({ fromUserId: fromUser.id }),
        newValue: JSON.stringify({ appType, branchId, toUserId: toUser.id, reason }),
      })),
    });

    return {
      fromUserId: fromUser.id,
      toUserId: toUser.id,
      accountingReassigned: acctRes.count,
      reviewRequestsReassigned: reqRes.count,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function proposeNidhiStaffRoleAssignment(
  actor: SuperadminActor,
  input: { targetUserId: string; role: NidhiStaffRole; branchId: string; reason: string },
) {
  const edition = assertSuperadminActor(actor);
  return prisma.$transaction(async (tx) => {
    const [target, branch] = await Promise.all([
      tx.user.findFirst({
        where: {
          id: input.targetUserId,
          tenantId: edition.tenantId,
          appType: NIDHI_APP_TYPE,
          role: { in: [...NIDHI_ALLOWED_STAFF_ROLES] },
          deletedAt: null,
        },
        select: { id: true, role: true, branchId: true },
      }),
      tx.branch.findFirst({
        where: { id: input.branchId, tenantId: edition.tenantId, status: 'active', deletedAt: null },
        select: { id: true },
      }),
    ]);
    if (!target) throw new Error('NIDHI_STAFF_NOT_FOUND');
    if (!branch) throw new Error('NIDHI_STAFF_BRANCH_NOT_FOUND');
    const approval = await tx.accountingApproval.create({
      data: {
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: branch.id,
        entityType: 'nidhi_staff_role_assignment',
        entityId: target.id,
        amount: 0,
        approverRole: 'nidhi_policy_checker',
        requestedById: actor.userId,
        reviewNote: JSON.stringify({ role: input.role, branchId: branch.id, reason: input.reason.trim() }),
      },
      select: { id: true, entityId: true, status: true },
    });
    return approval;
  });
}

export async function approveNidhiStaffRoleAssignment(actor: SuperadminActor, approvalId: string) {
  const edition = assertSuperadminActor(actor);
  return prisma.$transaction(async (tx) => {
    const approval = await tx.accountingApproval.findFirst({
      where: {
        id: approvalId,
        tenantId: edition.tenantId,
        appType: NIDHI_APP_TYPE,
        entityType: 'nidhi_staff_role_assignment',
        status: 'pending',
      },
    });
    if (!approval || !approval.reviewNote) throw new Error('NIDHI_APPROVAL_NOT_FOUND');
    if (approval.requestedById === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    const payload = JSON.parse(approval.reviewNote) as { role: NidhiStaffRole; branchId: string; reason: string };

    const updated = await tx.user.update({
      where: { id: approval.entityId },
      data: { role: payload.role, branchId: payload.branchId },
      select: { id: true, role: true, branchId: true },
    });
    const now = new Date();
    await revokeAllSessionsForUser(tx, { tenantId: edition.tenantId, userId: approval.entityId, now });
    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: edition.tenantId, key: `${SESSION_REVOKED_KEY_PREFIX}${approval.entityId}` } },
      update: { value: String(now.getTime()), group: 'nidhi_auth' },
      create: {
        tenantId: edition.tenantId,
        key: `${SESSION_REVOKED_KEY_PREFIX}${approval.entityId}`,
        value: String(now.getTime()),
        group: 'nidhi_auth',
      },
    });
    await tx.accountingApproval.update({
      where: { id: approval.id },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: now },
    });
    await tx.auditLog.create({
      data: {
        tenantId: edition.tenantId,
        userId: actor.userId,
        action: 'nidhi_staff_role_approved',
        entityType: 'user',
        entityId: updated.id,
        newValue: JSON.stringify({ ...payload, approvalId: approval.id }),
      },
    });
    return updated;
  });
}

export async function setNidhiCompanyMfaPolicy(actor: SuperadminActor, companyEnabled: boolean) {
  const edition = assertSuperadminActor(actor);
  return prisma.$transaction((tx) =>
    saveCompanyMfaPolicyInTx(tx, { tenantId: edition.tenantId, userId: actor.userId, role: actor.role }, companyEnabled),
  );
}

export async function setNidhiStaffMfaOverride(
  actor: SuperadminActor,
  input: { targetUserId: string; override: StaffMfaOverride },
) {
  const edition = assertSuperadminActor(actor);
  return prisma.$transaction((tx) =>
    saveStaffMfaOverrideInTx(
      tx,
      { tenantId: edition.tenantId, userId: actor.userId, role: actor.role, appType: NIDHI_APP_TYPE },
      input,
    ),
  );
}
