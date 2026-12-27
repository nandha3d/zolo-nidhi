import { notFound, redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import {
  getNidhiEdition,
  isNidhiStaffScope,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_LOGIN_PATH,
} from '@/lib/nidhi/edition';

export default async function NidhiSecuredLoansPage() {
  const edition = getNidhiEdition();
  if (!edition) notFound();
  const session = await auth();
  const user = session?.user;
  if (!user?.id || !isNidhiStaffScope(edition, user) || !user.branchId) redirect(NIDHI_LOGIN_PATH);

  redirect(`${NIDHI_CUSTOMER_LENDING_PATH}?branch=${encodeURIComponent(user.branchId)}`);
}
