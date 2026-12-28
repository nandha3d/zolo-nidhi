import { redirect } from 'next/navigation';
import { loadNidhiBrand, NidhiBrand } from '@/components/nidhi/NidhiBrand';
import { isNidhiCustomerWorkspaceEnabled } from '@/lib/features';
import { getNidhiCustomerProfile } from '@/lib/nidhi/edition';
import MemberLoginForm from './MemberLoginForm';
import styles from '../member.module.css';

export const dynamic = 'force-dynamic';

export default async function NidhiMemberLoginPage() {
  const profile = getNidhiCustomerProfile();
  if (!profile || !await isNidhiCustomerWorkspaceEnabled(profile.tenantId)) redirect('/nidhi/login');

  const { dict, display } = await loadNidhiBrand(profile.tenantId);

  return (
    <NidhiBrand display={display}>
    <main className={styles.login} data-demo="true">
      <div className="nidhi-customer-main">
        <section className="card workspace-panel">
          <div className="card-header">
            <h1>{dict.nidhi.memberPortalTitle}</h1>
          </div>
          <p className="workspace-muted">{dict.nidhi.memberPortalSubtitle}</p>
          <MemberLoginForm copy={dict.nidhi} />
        </section>
      </div>
    </main>
    </NidhiBrand>
  );
}
