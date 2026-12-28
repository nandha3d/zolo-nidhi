import { NextRequest } from 'next/server';
import { fail } from '@/lib/api/v1-envelope';
import { requireMobileContext } from '@/lib/api/v1-auth';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireMobileContext(req);
  if (auth.response) return auth.response;
  const ctx = auth.context;

  if (ctx.role === 'agent') {
    return fail('Unauthorized', 403);
  }
  void params;
  // Legacy loan renewal is permanently disabled globally in favor of LOAN_V2.
  return fail('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED', 403);
}
