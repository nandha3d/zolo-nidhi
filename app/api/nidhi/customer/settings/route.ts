import { fail, ok } from '@/lib/api/v1-envelope';
import { getNidhiCustomerProfile } from '@/lib/nidhi/edition';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import { readDisplay, saveDisplay, settingsCommand } from '@/lib/nidhi/workspaceSettings';

async function handle(request: Request) {
  const profile = getNidhiCustomerProfile();
  if (!profile) return fail('NIDHI_ROUTE_DISABLED', 404);
  if (request.method === 'POST' && (request.headers.get('origin') !== profile.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json')) {
    return fail('NIDHI_POLICY_ORIGIN_DENIED', 403);
  }
  const branch = request.headers.get('x-branch-id');
  const result = await getNidhiCustomerWorkspace(branch ?? undefined);
  if (result.status !== 'ready' || !result.workspace.capabilities.adminCompany ||
    result.staff.role !== 'superadmin' || (branch && result.staff.branchId !== branch)) {
    return fail('NIDHI_SCOPE_DENIED', 403);
  }
  const current = await readDisplay(result.staff.tenantId);
  if (!current) return fail('NIDHI_ROUTE_DISABLED', 404);
  if (request.method === 'GET') return ok(current);
  try {
    await assertNidhiCustomerMutationAllowed(result, 'updateWorkspaceSettings');
  } catch {
    return fail('NIDHI_DEMO_READ_ONLY', 403);
  }
  const parsed = settingsCommand.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail('NIDHI_SETTINGS_INVALID', 400);
  const status = await saveDisplay(result.staff, parsed.data);
  if (status === 'stale') return fail('NIDHI_SETTINGS_STALE', 409);
  if (status === 'denied') return fail('NIDHI_SCOPE_DENIED', 403);
  if (status !== 'saved') return fail(status, 400);
  return ok({ status });
}

export async function GET(request: Request) {
  const response = await handle(request);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export const POST = GET;
