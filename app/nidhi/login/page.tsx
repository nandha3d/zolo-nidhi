import { notFound, redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { loadNidhiBrand, NidhiBrand, BrandTitle } from '@/components/nidhi/NidhiBrand';
import { getNidhiCustomerProfile, getNidhiEdition, getNidhiWorkspaceLandingPath, isNidhiStaffScope, NIDHI_PRODUCT_NAME } from '@/lib/nidhi/edition';
import LoginForm from './LoginForm';

export default async function NidhiLoginPage() {
  const edition = getNidhiEdition();
  if (!edition) notFound();
  const workspacePath = getNidhiWorkspaceLandingPath();
  const sessionUser = (await auth())?.user;
  if (sessionUser?.id && isNidhiStaffScope(edition, sessionUser)) redirect(workspacePath);
  const { dict, display } = await loadNidhiBrand(edition.tenantId);

  return (
    <NidhiBrand display={display}>
    <main className="login-wrapper nidhi-login">
      <section className="login-card" aria-labelledby="nidhi-login-title">
        <header className="nidhi-login-header">
          <BrandTitle id="nidhi-login-title" display={display} title={NIDHI_PRODUCT_NAME} />
          <p>{getNidhiCustomerProfile()?.workspace === 'hosted_demo' ? dict.nidhi.hostedDemoBanner : getNidhiCustomerProfile() ? dict.nidhi.customerDemo : dict.nidhi.readOnlySandbox}</p>
        </header>
        <LoginForm copy={dict.nidhi} workspacePath={workspacePath} />
      </section>
    </main>
    </NidhiBrand>
  );
}
