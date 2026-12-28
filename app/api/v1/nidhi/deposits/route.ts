import type { NextRequest } from 'next/server';
import { fail, ok, parseCursorPaging } from '@/lib/api/v1-envelope';
import { requireMobileContext } from '@/lib/api/v1-auth';
import { mobileDisplay } from '@/lib/nidhi/workspaceSettings';
import { getNidhiEdition } from '@/lib/nidhi/edition';
import { listNidhiDepositAccounts } from '@/lib/nidhi/deposits/register';

export async function GET(request: NextRequest) {
  if (!getNidhiEdition()) return fail('NIDHI_ROUTE_DISABLED', 404);
  const auth = await requireMobileContext(request);
  if (auth.response) return auth.response;
  if (!auth.context.branchId) return fail('NIDHI_SCOPE_DENIED', 403);
  const query = request.nextUrl.searchParams.get('q')?.trim() ?? '';
  const { cursor, limit } = parseCursorPaging(request.url);
  if (query.length > 100 || (cursor && !/^[a-z0-9]{1,32}$/.test(cursor)) || !Number.isInteger(limit)) {
    return fail('NIDHI_DEPOSIT_SEARCH_INVALID', 400);
  }
  try {
    const result = await listNidhiDepositAccounts({ ...auth.context, branchId: auth.context.branchId }, { query, cursor, limit });
    const display = await mobileDisplay(auth.context.tenantId);
    const rows = display ? result.rows.map(row => ({
      ...row, principalDisplay: display.amount(row.postedPrincipal), maturityDisplay: display.calendarValue(row.maturityDate),
    })) : result.rows;
    return ok(rows, { limit, nextCursor: result.nextCursor });
  } catch (error) {
    if (error instanceof Error && error.message === 'NIDHI_POLICY_AUTHORITY_DENIED') return fail(error.message, 403);
    return fail('NIDHI_DEPOSIT_READ_FAILED', 500);
  }
}
