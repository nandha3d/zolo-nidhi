import 'server-only';

import { formatBusinessDate } from '@/lib/businessTime';
import prisma from '@/lib/db';
import { isNidhiCustomerWorkspaceEnabled } from '@/lib/features';
import { normalizeModuleList } from '@/types/modules';
import {
  isNidhiDemoViewerInTx,
  resolveNidhiProfessionalDesignationsInTx,
  resolveNidhiStaffAuthoritiesInTx,
} from './authority';
import { isProductionFinancialExecutionEnabled } from './execution/router';
import { resolveNidhiGovernancePermissions } from './governancePermissions';
import { isNidhiDemoMutationPermitted, NIDHI_SAFE_READ_POST_ACTIONS } from './demoGuards';
import { getNidhiCustomerProfile, NIDHI_APP_TYPE } from './edition';
import { getNidhiWebStaffContext } from './webPolicyActor';

export { isNidhiDemoMutationPermitted, NIDHI_SAFE_READ_POST_ACTIONS };

export async function assertNidhiCustomerMutationAllowed(
  ready: {
    staff: { tenantId: string; userId: string };
    workspace: { isReadOnlyViewer: boolean };
  },
  action: string,
): Promise<void> {
  if (isNidhiDemoMutationPermitted(ready.workspace, action)) return;
  await prisma.auditLog.create({
    data: {
      tenantId: ready.staff.tenantId,
      userId: ready.staff.userId,
      action: 'nidhi_demo_mutation_denied',
      entityType: 'customer_api',
      entityId: action || 'unknown',
    },
  }).catch(() => null);
  throw new Error('NIDHI_DEMO_READ_ONLY');
}

export async function getNidhiCustomerWorkspace(branchId?: string) {
  const profile = getNidhiCustomerProfile();
  if (!profile || !(await isNidhiCustomerWorkspaceEnabled(profile.tenantId))) {
    return { status: 'unavailable' as const };
  }

  const staff = await getNidhiWebStaffContext(branchId);
  if (!staff || staff.tenantId !== profile.tenantId) return { status: 'denied' as const };

  const [company, branch, authority, professional, viewerAssigned] = await Promise.all([
    prisma.tenant.findFirst({
      where: { id: staff.tenantId, status: 'active', deletedAt: null },
      select: {
        name: true,
        subscription: {
          select: { status: true, enabledModules: true },
        },
      },
    }),
    prisma.branch.findFirst({
      where: { id: staff.branchId, tenantId: staff.tenantId, status: 'active', deletedAt: null },
      select: { id: true, name: true, code: true },
    }),
    resolveNidhiStaffAuthoritiesInTx(prisma, staff),
    resolveNidhiProfessionalDesignationsInTx(prisma, staff),
    isNidhiDemoViewerInTx(prisma, staff.tenantId, staff.userId),
  ]);
  const subscription = company?.subscription;
  if (!company || !branch || subscription?.status !== 'active' ||
      !normalizeModuleList(subscription.enabledModules).includes(NIDHI_APP_TYPE)) {
    return { status: 'denied' as const };
  }

  const isReadOnlyViewer =
    viewerAssigned || (profile.workspace === 'hosted_demo' && profile.demoMode === 'read_only');
  const isPureTeller =
    !isReadOnlyViewer &&
    staff.role === 'agent' &&
    !authority.reviewerRole &&
    professional.designations.length === 0;

  return {
    status: 'ready' as const,
    staff,
    workspace: {
      mode: profile.workspace,
      demoMode: profile.workspace === 'hosted_demo' ? profile.demoMode : ('interactive' as const),
      isReadOnlyViewer,
      companyName: company.name,
      activeBranch: branch,
      businessDate: formatBusinessDate(new Date()),
      role: isReadOnlyViewer ? 'nidhi_demo_viewer' : staff.role,
      financialAuthority: isReadOnlyViewer
        ? {
            reviewer: null,
            teller: false,
            managementAuthority: false,
            branchManager: false,
            branchApprovalLimit: null,
            delegatedSourceApproval: false,
            designations: [],
            verifiedDesignations: [],
            governancePermissions: resolveNidhiGovernancePermissions({
              staffRole: 'nidhi_demo_viewer',
              isReadOnlyViewer: true,
              reviewerRole: null,
              isTeller: false,
              isManagementAuthority: false,
              isBranchManager: false,
              branchApprovalLimit: null,
              designations: [],
              verifiedDesignations: [],
              isProductionMode: isProductionFinancialExecutionEnabled(),
            }),
          }
        : {
            reviewer: authority.reviewerRole,
            teller: authority.isTeller,
            managementAuthority: authority.isManagementAuthority,
            branchManager: authority.isBranchManager,
            branchApprovalLimit: authority.branchApprovalLimit,
            delegatedSourceApproval: authority.activeGrants.some(
              (g) => g.role === 'checker' && Boolean(g.delegatedSourceApproval),
            ),
            designations: professional.designations,
            verifiedDesignations: professional.verifiedDesignations,
            governancePermissions: resolveNidhiGovernancePermissions({
              staffRole: staff.role,
              isReadOnlyViewer: false,
              reviewerRole: authority.reviewerRole,
              isTeller: authority.isTeller,
              isManagementAuthority: authority.isManagementAuthority,
              isBranchManager: authority.isBranchManager,
              branchApprovalLimit: authority.branchApprovalLimit,
              designations: professional.designations,
              verifiedDesignations: professional.verifiedDesignations,
              isProductionMode: isProductionFinancialExecutionEnabled(),
            }),
          },
      capabilities: {
        viewDashboard: true as const,
        viewMembers: true as const,
        viewShares: true as const,
        viewDeposits: true as const,
        viewLending: true as const,
        viewCollections: true as const,
        viewTeller: true as const,
        viewFinance: true as const,
        viewGovernance: !isPureTeller,
        manageProfile: !isReadOnlyViewer,
        adminStaff: !isReadOnlyViewer && staff.role === 'superadmin',
        adminCompany: !isReadOnlyViewer && staff.role === 'superadmin',
      },
      productionFinancialExecution: false as const,
    },
  };
}
