import { notFound } from 'next/navigation';
import prisma from '@/lib/db';
import { getCurrentLanguage, getDictionarySync } from '@/lib/i18n';
import { companyPolicyQueue } from '@/lib/nidhi/companyProductPolicy';
import { policyStaff } from './staff';
import PolicyManager from './PolicyManager';
import '../nidhi/app/customer.css';

export default async function CompanyPolicies({searchParams}:{searchParams:Promise<{branch?:string}>}) {
  const staff = await policyStaff((await searchParams).branch);
  if (!staff) notFound();
  const queue = await companyPolicyQueue(prisma,staff.actor);
  if (!queue) notFound();
  const language = await getCurrentLanguage(staff.actor.tenantId);
  return <main className="nidhi-customer page-content" lang={language}>
    <PolicyManager branch={staff.actor.branchId} name={staff.name} queue={queue} copy={getDictionarySync(language).nidhi} />
  </main>;
}
