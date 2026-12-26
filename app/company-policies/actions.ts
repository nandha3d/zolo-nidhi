'use server';

import prisma from '@/lib/db';
import { changeCompanyPolicy } from '@/lib/nidhi/companyProductPolicy';
import { policyStaff } from './staff';

export async function reviewPolicy(branch: string, command: unknown) {
  if (typeof branch !== 'string' || !branch) return 'failed';
  const staff = await policyStaff(branch);
  if (!staff || staff.actor.branchId !== branch) return 'failed';
  try {
    await prisma.$transaction(tx => changeCompanyPolicy(tx, staff.actor, command));
    return 'saved';
  } catch (error) {
    if (error instanceof Error && error.message === 'NIDHI_POLICY_EVIDENCE_STALE') return 'stale';
    return 'failed';
  }
}
