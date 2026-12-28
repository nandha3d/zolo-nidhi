import Link from 'next/link';
import { notFound } from 'next/navigation';
import { loadNidhiBrand, NidhiBrand, BrandTitle } from '@/components/nidhi/NidhiBrand';
import {
  getNidhiEdition,
  NIDHI_FORGOT_PASSWORD_PATH,
  NIDHI_LOGIN_PATH,
  NIDHI_PRODUCT_NAME,
} from '@/lib/nidhi/edition';
import ResetPasswordForm from './ResetPasswordForm';

type Search = { identifier?: string | string[]; code?: string | string[] };

export default async function NidhiResetPasswordPage({ searchParams }: { searchParams: Promise<Search> }) {
  const edition = getNidhiEdition();
  if (!edition) notFound();
  const { dict, display } = await loadNidhiBrand(edition.tenantId);
  const { identifier, code } = await searchParams;
  const initialIdentifier = typeof identifier === 'string' ? identifier : '';
  const initialCode = typeof code === 'string' ? code : '';

  return (
    <NidhiBrand display={display}>
    <main className="login-wrapper nidhi-login">
      <section className="login-card" aria-labelledby="nidhi-reset-title">
        <header className="nidhi-login-header">
          <BrandTitle id="nidhi-reset-title" display={display} title={NIDHI_PRODUCT_NAME} />
          <p>{dict.nidhi.resetPasswordTitle}</p>
          <p>{dict.nidhi.resetPasswordDesc}</p>
        </header>
        <ResetPasswordForm
          copy={dict.nidhi}
          settings={dict.settings}
          initialIdentifier={initialIdentifier}
          initialCode={initialCode}
        />
        <div className="nidhi-auth-links">
          <Link href={NIDHI_LOGIN_PATH}>{dict.nidhi.backToSignIn}</Link>
          <Link href={NIDHI_FORGOT_PASSWORD_PATH}>{dict.nidhi.forgotPasswordLink}</Link>
        </div>
      </section>
    </main>
    </NidhiBrand>
  );
}
