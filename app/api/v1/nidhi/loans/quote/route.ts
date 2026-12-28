import { NextRequest } from 'next/server';
import { z } from 'zod';
import { ok, fail } from '@/lib/api/v1-envelope';
import { requireMobileContext } from '@/lib/api/v1-auth';
import { getNidhiEdition, isNidhiStaffScope } from '@/lib/nidhi/edition';
import { quoteNidhiSecuredLoanFromServer } from '@/lib/nidhi/lending';

const quoteSchema = z.object({
  customerId: z.string().min(1),
  collateralClass: z.enum(['GOLD', 'PROPERTY', 'FD_LIEN']),
  collateralId: z.string().min(1).optional(),
  requestedPrincipal: z.string().regex(/^(?:0|[1-9][0-9]{0,13})(?:\.[0-9]{1,2})?$/),
  tenureMonths: z.number().int().positive(),
  annualRatePct: z.number().nonnegative().optional(),
  schemeVersionId: z.string().min(1).optional(),
  startDate: z.string().optional(),
});

export async function POST(req: NextRequest) {
  const edition = getNidhiEdition();
  if (!edition) return fail('Not found', 404);
  const auth = await requireMobileContext(req);
  if (auth.response) return auth.response;
  const ctx = auth.context;
  if (!isNidhiStaffScope(edition, ctx) || !ctx.branchId || !['admin', 'superadmin'].includes(ctx.role)) return fail('Forbidden', 403);

  const parsed = quoteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail('Invalid loan quote request', 400);
  if (!parsed.data.schemeVersionId) return fail('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED', 403);
  if (!parsed.data.collateralId) return fail('NIDHI_COLLATERAL_RECORD_REQUIRED', 400);

  const startDate = parsed.data.startDate ? new Date(parsed.data.startDate) : new Date();
  if (Number.isNaN(startDate.getTime())) return fail('Invalid start date', 400);

  try {
    const result = await quoteNidhiSecuredLoanFromServer(
      { ...ctx, branchId: ctx.branchId },
      {
        ...parsed.data,
        startDate,
      },
    );
    return ok(result);
  } catch (err) {
    const code = err instanceof Error ? err.message : '';
    if (code === 'NIDHI_POLICY_AUTHORITY_DENIED' || code === 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED') return fail(code, 403);
    if (code === 'NIDHI_APPROVED_MEMBER_REQUIRED' || code === 'NIDHI_FD_EVIDENCE_REQUIRED') return fail(code, 404);
    if (code === 'NIDHI_LENDING_TERMS_AND_COLLATERAL_APPROVAL_REQUIRED') return fail(code, 422);
    return fail('NIDHI_LOAN_QUOTE_FAILED', 500);
  }
}
