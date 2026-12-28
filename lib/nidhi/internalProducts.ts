import type { Prisma } from '@prisma/client';
import { getNidhiCustomerProfile, NIDHI_APP_TYPE } from './edition';
import type { NidhiPolicyActor } from './policyStore';

type Scope = Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;
export const INTERNAL_PRODUCT_MODE = 'LOCAL_SYNTHETIC_COMPANY_TERMS' as const;

/** Local dev/test only. A product, request or database setting cannot enable this. */
export function localProductScope(scope: Scope, env: NodeJS.ProcessEnv = process.env) {
  if (!scope.branchId || scope.appType !== NIDHI_APP_TYPE ||
      env.NIDHI_INTERNAL_PRODUCTS_BRANCH !== scope.branchId ||
      env.NIDHI_CUSTOMER_WORKSPACE !== 'local_demo' || env.NIDHI_ENVIRONMENT !== 'sandbox' ||
      env.NIDHI_PRODUCTION_FINANCIAL_EXECUTION === 'true' || env.NIDHI_EMERGENCY_FINANCIAL_STOP === 'true' ||
      env.NIDHI_RELEASE_APPROVED === 'true' || env.NIDHI_PROD_DATABASE_URL ||
      env.NIDHI_LIVE_BANK_ADAPTER_SECRET || env.NIDHI_LIVE_WEBHOOK_SIGNING_SECRET || env.NIDHI_LIVE_PAYMENT_GATEWAY_KEY) return false;
  return getNidhiCustomerProfile(env)?.tenantId === scope.tenantId;
}

export async function internalProductProfile(tx: Prisma.TransactionClient, scope: Scope, date: Date) {
  if (!localProductScope(scope)) return null;
  const rows = await tx.nidhiCompanyApplicabilityProfile.findMany({
    where: { tenantId: scope.tenantId, appType: scope.appType, approvedAt: { not: null },
      effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: date } }] },
    take: 2,
  });
  const profile = rows[0];
  return rows.length === 1 && profile.isSyntheticTraining && profile.checkerId &&
    profile.checkerId !== profile.makerId ? profile : null;
}
