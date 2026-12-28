import { Prisma } from '@prisma/client';
import type { NextRequest } from 'next/server';
import { fail, ok } from '@/lib/api/v1-envelope';
import { requireMobileContext } from '@/lib/api/v1-auth';
import { mobileDisplay } from '@/lib/nidhi/workspaceSettings';
import { getNidhiEdition } from '@/lib/nidhi/edition';
import { readNidhiRecurringSchedule } from '@/lib/nidhi/deposits/recurring';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!getNidhiEdition()) return fail('NIDHI_ROUTE_DISABLED', 404);
  const auth = await requireMobileContext(request);
  if (auth.response) return auth.response;
  if (!auth.context.branchId) return fail('NIDHI_SCOPE_DENIED', 403);
  const { id } = await params;
  if (!/^[a-z0-9]{1,32}$/.test(id)) return fail('NIDHI_DEPOSIT_NOT_FOUND', 404);
  const page = Number(request.nextUrl.searchParams.get('page') ?? '1');
  if (!Number.isSafeInteger(page) || page < 1 || page > 200) return fail('NIDHI_DEPOSIT_SEARCH_INVALID', 400);
  const pageSize = 20;
  try {
    const schedule = await readNidhiRecurringSchedule({ ...auth.context, branchId: auth.context.branchId }, id);
    const display = await mobileDisplay(auth.context.tenantId);
    const slice = schedule.slice((page - 1) * pageSize, page * pageSize);
    const rows = display ? slice.map(row => ({
      ...row, dueDisplay: display.calendarValue(row.dueDate),
      amountDisplay: display.amount(row.amount), remainingDisplay: display.amount(row.remaining),
    })) : slice;
    return ok(rows, { page, pageSize, total: schedule.length });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return fail('NIDHI_DEPOSIT_NOT_FOUND', 404);
    if (error instanceof Error && error.message === 'NIDHI_RD_RECEIPT_STATE') return fail('NIDHI_DEPOSIT_NOT_FOUND', 404);
    if (error instanceof Error && error.message === 'NIDHI_POLICY_AUTHORITY_DENIED') return fail(error.message, 403);
    return fail('NIDHI_DEPOSIT_READ_FAILED', 500);
  }
}
