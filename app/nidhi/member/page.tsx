import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { loadNidhiBrand, NidhiBrand } from '@/components/nidhi/NidhiBrand';
import { isNidhiCustomerWorkspaceEnabled } from '@/lib/features';
import {
  getNidhiCustomerProfile,
  NIDHI_MEMBER_PORTAL_LOGIN_PATH,
} from '@/lib/nidhi/edition';
import { getMemberPortalOverview } from '@/lib/nidhi/memberPortal';
import { MEMBER_COOKIE_NAME, resolveMemberPortalSession } from '@/lib/nidhi/memberPortalAuth';
import { memberSandboxPaymentsEnabled } from '@/lib/nidhi/memberPortalPayments';
import { memberStatementDownloadsEnabled } from '@/lib/nidhi/memberPortalStatements';
import MemberPortalClient from './MemberPortalClient';

export const dynamic = 'force-dynamic';

export default async function NidhiMemberPortalPage() {
  const profile = getNidhiCustomerProfile();
  if (!profile || !await isNidhiCustomerWorkspaceEnabled(profile.tenantId)) redirect('/nidhi/login');

  const jar = await cookies();
  const session = await resolveMemberPortalSession(profile.tenantId, jar.get(MEMBER_COOKIE_NAME)?.value);
  if (!session) redirect(NIDHI_MEMBER_PORTAL_LOGIN_PATH);

  const readOnly = profile.workspace === 'hosted_demo' && profile.demoMode === 'read_only';
  const [overview, { dict, display }, paymentsAllowed, statementsAllowed] = await Promise.all([
    getMemberPortalOverview(profile.tenantId, session.memberProfileId),
    loadNidhiBrand(profile.tenantId),
    !readOnly && memberSandboxPaymentsEnabled(profile.tenantId),
    memberStatementDownloadsEnabled(profile.tenantId),
  ]);

  return (
    <NidhiBrand display={display}>
    <main className="nidhi-customer-shell" data-demo="true">
      <div className="nidhi-customer-main">
        <MemberPortalClient preferences={display?.revision ? display.preferences : undefined} copy={dict.nidhi} data={overview} readOnly={readOnly}
          paymentsAllowed={paymentsAllowed} statementsAllowed={statementsAllowed} />
      </div>
    </main>
    </NidhiBrand>
  );
}
