import 'server-only';
import { auth } from '@/lib/auth';
import prisma from '@/lib/db';
import { normalizeModuleList } from '@/types/modules';
import { getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import { getNidhiCustomerProfile, NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { isNidhiDemoAccessExpiredInTx } from '@/lib/nidhi/authority';

// Production policy administration does not confer access to any ledger route.
export async function policyStaff(branch?: string) {
  if (getNidhiCustomerProfile()) {
    const ready = await getNidhiCustomerWorkspace(branch);
    if (ready.status !== 'ready' || ready.workspace.isReadOnlyViewer) return null;
    return { actor:ready.staff, name:ready.workspace.activeBranch.name };
  }
  const user = (await auth())?.user;
  if (process.env.NODE_ENV !== 'production' || !process.env.NIDHI_POLICY_ADMIN_TENANT_ID ||
      process.env.DEPLOYMENT_EDITION === 'NIDHI_CORE' ||
      !user?.id || user.tenantId !== process.env.NIDHI_POLICY_ADMIN_TENANT_ID || user.appType !== NIDHI_APP_TYPE ||
      !user.branchId || (branch && branch !== user.branchId) ||
      !['agent','admin','superadmin'].includes(user.role)) return null;
  const actor = { userId:user.id, tenantId:user.tenantId, appType:user.appType, branchId:user.branchId, role:user.role };
  const { tenantId, branchId, appType, role, userId } = actor;
  const [staff,office,tenant,expired] = await Promise.all([
    prisma.user.findFirst({ where:{ id:userId,tenantId,branchId,appType,role,status:'active',deletedAt:null }, select:{ id:true } }),
    prisma.branch.findFirst({ where:{ id:branchId,tenantId,status:'active',deletedAt:null },select:{ name:true } }),
    prisma.tenant.findFirst({ where:{ id:tenantId,status:'active',deletedAt:null },
      select:{ subscription:{ select:{ status:true,enabledModules:true } } } }),
    isNidhiDemoAccessExpiredInTx(prisma,tenantId,userId),
  ]);
  if (!staff || !office || expired || tenant?.subscription?.status !== 'active' ||
      !normalizeModuleList(tenant.subscription.enabledModules).includes(appType)) return null;
  return { actor, name:office.name };
}
