import { z } from 'zod';
import { fail, ok } from '@/lib/api/v1-envelope';
import { nidhiReference } from '@/lib/nidhi/approvalIntent';
import {
  grantNidhiFinancialAuthority,
  grantProfessionalDesignation,
  revokeNidhiFinancialAuthority,
  revokeProfessionalDesignation,
  updateDelegatedSourceApproval,
} from '@/lib/nidhi/authority';
import prisma from '@/lib/db';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import { getNidhiCustomerProfile, NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { deliverNidhiLocalInvitation, getNidhiInvitationMailbox } from '@/lib/nidhi/localInvitation';
import {
  approveNidhiStaffRoleAssignment,
  inviteNidhiStaffMember,
  listNidhiStaffAuditLogs,
  listNidhiStaffWorkspace,
  proposeNidhiStaffRoleAssignment,
  reassignPendingNidhiTasks,
  reissueNidhiStaffInvite,
  revokeNidhiStaffSessions,
  setNidhiCompanyMfaPolicy,
  setNidhiStaffMfaOverride,
  toggleNidhiStaffStatus,
  updateNidhiStaffRole,
} from '@/lib/nidhi/staffAdmin';

const roleSchema = z.enum(['superadmin', 'admin', 'agent']);

const commandSchema = z.discriminatedUnion('command', [
  z.object({
    command: z.literal('inviteStaff'),
    name: z.string().trim().min(2).max(80),
    username: z.string().trim().regex(/^[a-z0-9_.-]{3,40}$/i),
    phone: z.string().trim().regex(/^[0-9]{10,15}$/),
    email: z.string().trim().email(),
    role: roleSchema,
    branchId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('updateStaffRole'),
    targetUserId: nidhiReference,
    role: roleSchema,
    branchId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('toggleStaffStatus'),
    targetUserId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('reissueInvite'),
    targetUserId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('revokeSessions'),
    targetUserId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('grantFinancialAuthority'),
    targetUserId: nidhiReference,
    authorityRole: z.enum(['maker', 'checker', 'teller', 'management_authority', 'branch_manager']),
    branchId: nidhiReference,
    reason: z.string().trim().min(2).max(200),
    expiresAt: z.string().trim().max(64).optional(),
    isDelegation: z.boolean().optional(),
    approvalLimitAmount: z.string().trim().max(32).nullable().optional(),
    delegationRef: z.string().trim().max(191).nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('revokeFinancialAuthority'),
    grantId: nidhiReference,
    reason: z.string().trim().min(2).max(200),
  }).strict(),
  z.object({
    command: z.literal('reassignPendingTasks'),
    fromUserId: nidhiReference,
    toUserId: nidhiReference,
    reason: z.string().trim().min(2).max(200),
  }).strict(),
  z.object({
    command: z.literal('proposeStaffRoleAssignment'),
    targetUserId: nidhiReference,
    role: roleSchema,
    branchId: nidhiReference,
    reason: z.string().trim().min(3).max(200),
  }).strict(),
  z.object({
    command: z.literal('approveStaffRoleAssignment'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('grantProfessionalDesignation'),
    targetUserId: nidhiReference,
    designation: z.enum([
      'finance_officer',
      'chartered_accountant',
      'company_secretary',
      'legal_reviewer',
      'compliance_officer',
      'auditor',
    ]),
    branchId: z.string().trim().min(1).max(128),
    registrationBody: z.enum(['ICAI', 'ICSI', 'BAR_COUNCIL', 'INTERNAL']).nullable().optional(),
    membershipOrLicenseNo: z.string().trim().max(80).nullable().optional(),
    credentialStatus: z.enum(['SYNTHETIC', 'PENDING', 'VERIFIED']),
    credentialEvidenceId: nidhiReference.nullable().optional(),
    expiresAt: z.string().trim().max(64).optional(),
    reason: z.string().trim().min(2).max(200),
  }).strict(),
  z.object({
    command: z.literal('revokeProfessionalDesignation'),
    grantId: nidhiReference,
    reason: z.string().trim().min(2).max(200),
  }).strict(),
  z.object({
    command: z.literal('updateDelegatedSourceApproval'),
    grantId: nidhiReference,
    delegatedSourceApproval: z.boolean(),
    reason: z.string().trim().min(2).max(200),
  }).strict(),
  z.object({
    command: z.literal('setCompanyMfaPolicy'),
    companyEnabled: z.boolean(),
  }).strict(),
  z.object({
    command: z.literal('setStaffMfaOverride'),
    targetUserId: nidhiReference,
    override: z.enum(['inherit', 'required', 'disabled']),
  }).strict(),
]);

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

export async function GET(request: Request) {
  const result = await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));
  if (!result.workspace.capabilities.adminStaff || result.staff.role !== 'superadmin') return withNoStore(fail('NIDHI_STAFF_ADMIN_FORBIDDEN', 403));

  const [workspace, auditLogs] = await Promise.all([
    listNidhiStaffWorkspace(result.staff),
    listNidhiStaffAuditLogs(result.staff, 25),
  ]);
  return withNoStore(ok({ ...workspace, auditLogs }));
}

export async function POST(request: Request) {
  const profile = getNidhiCustomerProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (
    request.headers.get('origin') !== profile.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    return withNoStore(fail('NIDHI_POLICY_ORIGIN_DENIED', 403));
  }

  const result = await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));
  if (!result.workspace.capabilities.adminStaff || result.staff.role !== 'superadmin') return withNoStore(fail('NIDHI_STAFF_ADMIN_FORBIDDEN', 403));

  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return withNoStore(fail('NIDHI_STAFF_COMMAND_INVALID', 400));
  try {
    await assertNidhiCustomerMutationAllowed(result, parsed.data.command);
  } catch {
    return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
  }

  try {
    const input = parsed.data;
    if (input.command === 'inviteStaff') {
      if (input.branchId !== result.staff.branchId) return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));
      const mailbox = getNidhiInvitationMailbox(input.email);
      const invited = await inviteNidhiStaffMember(result.staff, input);
      const inviteSent = await deliverNidhiLocalInvitation(mailbox, invited);
      return withNoStore(ok({
        userId: invited.userId,
        username: invited.username,
        role: invited.role,
        branchId: invited.branchId,
        expiresAt: invited.expiresAt,
        inviteSent,
      }));
    }
    if (input.command === 'reissueInvite') {
      const target = await prisma.user.findFirst({
        where: {
          id: input.targetUserId, tenantId: result.staff.tenantId, appType: NIDHI_APP_TYPE, branchId: result.staff.branchId,
          status: 'active', deletedAt: null,
        },
        select: { email: true },
      });
      if (!target) return withNoStore(fail('NIDHI_STAFF_NOT_FOUND', 404));
      const mailbox = getNidhiInvitationMailbox(target.email);
      const reissued = await reissueNidhiStaffInvite(result.staff, input.targetUserId, {
        branchId: result.staff.branchId, email: mailbox.email,
      });
      const inviteSent = await deliverNidhiLocalInvitation(mailbox, reissued);
      return withNoStore(ok({
        userId: reissued.userId,
        username: reissued.username,
        expiresAt: reissued.expiresAt,
        inviteSent,
      }));
    }
    if (input.command === 'updateStaffRole') {
      return withNoStore(ok(await updateNidhiStaffRole(result.staff, input)));
    }
    if (input.command === 'toggleStaffStatus') {
      return withNoStore(ok(await toggleNidhiStaffStatus(result.staff, input.targetUserId)));
    }
    if (input.command === 'revokeSessions') {
      return withNoStore(ok(await revokeNidhiStaffSessions(result.staff, input.targetUserId)));
    }
    if (input.command === 'grantFinancialAuthority') {
      return withNoStore(ok(await grantNidhiFinancialAuthority(result.staff, input)));
    }
    if (input.command === 'reassignPendingTasks') {
      return withNoStore(ok(await reassignPendingNidhiTasks(result.staff, {
        fromUserId: input.fromUserId,
        toUserId: input.toUserId,
        reason: input.reason,
      })));
    }
    if (input.command === 'proposeStaffRoleAssignment') {
      return withNoStore(ok(await proposeNidhiStaffRoleAssignment(result.staff, input)));
    }
    if (input.command === 'approveStaffRoleAssignment') {
      return withNoStore(ok(await approveNidhiStaffRoleAssignment(result.staff, input.approvalId)));
    }
    if (input.command === 'grantProfessionalDesignation') {
      return withNoStore(ok(await grantProfessionalDesignation(result.staff, input)));
    }
    if (input.command === 'revokeProfessionalDesignation') {
      return withNoStore(ok(await revokeProfessionalDesignation(result.staff, input)));
    }
    if (input.command === 'updateDelegatedSourceApproval') {
      return withNoStore(ok(await updateDelegatedSourceApproval(result.staff, input)));
    }
    if (input.command === 'setCompanyMfaPolicy') {
      return withNoStore(ok(await setNidhiCompanyMfaPolicy(result.staff, input.companyEnabled)));
    }
    if (input.command === 'setStaffMfaOverride') {
      return withNoStore(ok(await setNidhiStaffMfaOverride(result.staff, input)));
    }
    return withNoStore(ok(await revokeNidhiFinancialAuthority(result.staff, input)));
  } catch (err) {
    const code = err instanceof Error ? err.message : 'NIDHI_STAFF_COMMAND_FAILED';
    if (code === 'NIDHI_STAFF_NOT_FOUND' || code === 'MFA_POLICY_STAFF_NOT_FOUND') return withNoStore(fail(code, 404));
    if (code === 'NIDHI_STAFF_ADMIN_FORBIDDEN' || code === 'NIDHI_POLICY_AUTHORITY_DENIED' || code === 'NIDHI_DEMO_READ_ONLY' || code === 'MFA_POLICY_FORBIDDEN') {
      return withNoStore(fail(code, 403));
    }
    if (code === 'NIDHI_TASK_REASSIGN_CONFLICT') return withNoStore(fail(code, 409));
    return withNoStore(fail(code, code.startsWith('NIDHI_') ? 400 : 500));
  }
}
