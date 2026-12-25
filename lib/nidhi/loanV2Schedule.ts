import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { depositCalendarDay } from './deposits/calculation';
import type { readV2LoanContract } from './loanV2Contract';
import type { NidhiPolicyActor } from './policyStore';

export const NIDHI_V2_LOAN_RESCHEDULE_FLAG = 'nidhi_v2_loan_reschedule';
type Scope = Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;
type Projection = ReturnType<typeof readV2LoanContract>['projection'];
const amendmentRows = z.array(z.object({
  instalmentNo: z.number().int().positive(),
  dueDate: z.iso.date(),
  principal: z.string(),
  interest: z.string(),
  dueAmount: z.string(),
}));

export async function readV2LoanDueDates(
  tx: Pick<Prisma.TransactionClient, 'nidhiLoanScheduleRevision'>,
  actor: Scope, loanId: string, projection: Projection, asOf: string,
) {
  const { tenantId, appType, branchId } = actor;
  const revision = await tx.nidhiLoanScheduleRevision.findFirst({
    where: { tenantId, appType, branchId, loanId, businessDate: { lte: depositCalendarDay(asOf) } },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, businessDate: true, approvedSchedule: true, makerId: true, checkerId: true },
  });
  if (!revision) return { revisionId: null, version: 1, dates: projection.schedule.map(row => row.dueDate) };
  const parsed = amendmentRows.safeParse(revision.approvedSchedule);
  if (!parsed.success || revision.makerId === revision.checkerId || parsed.data.length !== projection.schedule.length ||
      parsed.data.some((row, index) => {
        const original = projection.schedule[index];
        return row.instalmentNo !== original.instalmentNo || row.dueDate < original.dueDate ||
          (index > 0 && row.dueDate <= parsed.data[index - 1].dueDate) ||
          row.principal !== original.principalComponent || row.interest !== original.interestComponent || row.dueAmount !== original.totalDue;
      })) throw new Error('NIDHI_LOAN_RESCHEDULE_RECONCILIATION_REQUIRED');
  return { revisionId: revision.id, version: revision.version, dates: parsed.data.map(row => row.dueDate) };
}
