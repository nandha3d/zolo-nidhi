import { cookies } from 'next/headers';
import { z } from 'zod';
import { fail, ok } from '@/lib/api/v1-envelope';
import { isNidhiCustomerWorkspaceEnabled } from '@/lib/features';
import { getClientIp } from '@/lib/rateLimit';
import { getNidhiCustomerProfile } from '@/lib/nidhi/edition';
import {
  getMemberPortalOverview,
  getMemberPortalShares,
  submitMemberGrievance,
  submitMemberServiceRequest,
} from '@/lib/nidhi/memberPortal';
import {
  authenticateMemberPortal, checkMemberLoginLimit, memberAccessCode, MEMBER_COOKIE_NAME,
  resolveMemberPortalSession, revokeMemberPortalSession,
} from '@/lib/nidhi/memberPortalAuth';
import { initiateMemberSandboxPayment, memberPaymentInput } from '@/lib/nidhi/memberPortalPayments';
import { getMemberAccountStatement, memberStatementDownloadsEnabled, memberStatementInput } from '@/lib/nidhi/memberPortalStatements';

const commandSchema = z.discriminatedUnion('command', [
  z.object({
    command: z.literal('login'),
    memberNumber: z.string().trim().min(2).max(64),
    accessCode: memberAccessCode,
  }).strict(),
  z.object({ command: z.literal('logout') }).strict(),
  z.object({
    command: z.literal('submitServiceRequest'),
    requestId: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/),
    kind: z.enum([
      'CONTACT_UPDATE',
      'NOMINEE_CHANGE',
      'STATEMENT_COPY',
      'CLOSURE_REQUEST',
      'SHARE_CERTIFICATE_COPY',
      'SHARE_TRANSFER_REQUEST',
    ]),
    details: z.string().trim().min(4).max(255),
  }).strict(),
  z.object({
    command: z.literal('initiatePayment'),
    ...memberPaymentInput.shape,
  }).strict(),
  z.object({
    command: z.literal('submitGrievance'),
    caseId: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/),
    category: z.enum(['STATEMENT', 'PAYMENT', 'SERVICE', 'PRIVACY']),
    description: z.string().trim().min(5).max(500),
    consentGiven: z.boolean().default(true),
  }).strict(),
]);

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

async function getProfile() {
  const profile = getNidhiCustomerProfile();
  return profile && await isNidhiCustomerWorkspaceEnabled(profile.tenantId) ? profile : null;
}

async function setSessionCookie(origin: string, value: string, maxAge: number) {
  (await cookies()).set(MEMBER_COOKIE_NAME, value, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge, secure: new URL(origin).protocol === 'https:',
  });
}

export async function GET(request: Request) {
  const profile = await getProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));

  const session = await resolveMemberPortalSession(profile.tenantId, (await cookies()).get(MEMBER_COOKIE_NAME)?.value);
  if (!session) return withNoStore(fail('NIDHI_MEMBER_UNAUTHENTICATED', 401));

  const params = new URL(request.url).searchParams;
  const requestedId = params.get('memberId') ?? undefined;
  const requestedAccountId = params.get('accountId') ?? undefined;
  if (params.get('view') === 'shares') {
    if ((requestedId && requestedId !== session.memberProfileId) || (requestedAccountId && requestedAccountId !== session.memberProfileId)) {
      return withNoStore(fail('NIDHI_MEMBER_SCOPE_DENIED', 403));
    }
    try {
      return withNoStore(ok(await getMemberPortalShares(profile.tenantId, session.memberProfileId, requestedId)));
    } catch (err) {
      const code = err instanceof Error ? err.message : 'NIDHI_MEMBER_PORTAL_FAILED';
      return withNoStore(fail(code, ['NIDHI_MEMBER_SCOPE_DENIED', 'NIDHI_MEMBER_NOT_FOUND'].includes(code) ? 403 : 400));
    }
  }
  if (params.has('statement')) {
    if (requestedId && requestedId !== session.memberProfileId) return withNoStore(fail('NIDHI_MEMBER_SCOPE_DENIED', 404));
    if (!await memberStatementDownloadsEnabled(profile.tenantId)) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
    const parsed = memberStatementInput.safeParse({ kind: params.get('statement'), accountId: params.get('accountId') });
    if (!parsed.success) return withNoStore(fail('NIDHI_MEMBER_COMMAND_INVALID', 400));
    try {
      const csv = await getMemberAccountStatement(profile.tenantId, session.memberProfileId, parsed.data, profile.workspace);
      return withNoStore(new Response(csv, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="nidhi-account-statement.csv"',
          'X-Content-Type-Options': 'nosniff',
        },
      }));
    } catch (error) {
      if (error instanceof Error && error.message === 'NIDHI_MEMBER_STATEMENT_NOT_FOUND') {
        return withNoStore(fail(error.message, 404));
      }
      return withNoStore(fail('NIDHI_MEMBER_PORTAL_FAILED', 500));
    }
  }
  try {
    return withNoStore(ok(await getMemberPortalOverview(profile.tenantId, session.memberProfileId, requestedId)));
  } catch (err) {
    const code = err instanceof Error ? err.message : 'NIDHI_MEMBER_PORTAL_FAILED';
    return withNoStore(fail(code, ['NIDHI_MEMBER_SCOPE_DENIED', 'NIDHI_MEMBER_NOT_FOUND'].includes(code) ? 404 : 400));
  }
}

export async function POST(request: Request) {
  const profile = await getProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (
    request.headers.get('origin') !== profile.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    return withNoStore(fail('NIDHI_POLICY_ORIGIN_DENIED', 403));
  }

  const body: unknown = await request.json().catch(() => null);
  if (body && typeof body === 'object' && 'command' in body && body.command === 'login') {
    const memberNumber = 'memberNumber' in body ? z.string().trim().min(2).max(64).safeParse(body.memberNumber).data : undefined;
    const limit = await checkMemberLoginLimit(profile.tenantId, getClientIp(request), memberNumber);
    if (!limit.allowed) {
      const response = withNoStore(fail('NIDHI_MEMBER_RATE_LIMITED', 429));
      response.headers.set('Retry-After', String(Math.max(1, Math.ceil((limit.resetAt.getTime() - Date.now()) / 1000))));
      return response;
    }
  }
  const parsed = commandSchema.safeParse(body);
  if (!parsed.success) return withNoStore(fail('NIDHI_MEMBER_COMMAND_INVALID', 400));
  const input = parsed.data;

  if (input.command === 'login') {
    try {
      const member = await authenticateMemberPortal(profile.tenantId, input.memberNumber, input.accessCode);
      if (!member) return withNoStore(fail('NIDHI_MEMBER_AUTH_FAILED', 401));
      await setSessionCookie(profile.origin, member.token, member.maxAge);
      return withNoStore(ok({ authenticated: true, memberNumber: member.memberNumber }));
    } catch {
      return withNoStore(fail('NIDHI_MEMBER_AUTH_UNAVAILABLE', 503));
    }
  }

  const session = await resolveMemberPortalSession(profile.tenantId, (await cookies()).get(MEMBER_COOKIE_NAME)?.value);
  if (!session) return withNoStore(fail('NIDHI_MEMBER_UNAUTHENTICATED', 401));

  if (input.command === 'logout') {
    await revokeMemberPortalSession(profile.tenantId, session.sessionId);
    await setSessionCookie(profile.origin, '', 0);
    return withNoStore(ok({ loggedOut: true }));
  }

  if (profile.workspace === 'hosted_demo' && profile.demoMode === 'read_only') {
    return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
  }
  try {
    if (input.command === 'submitServiceRequest') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await submitMemberServiceRequest(profile.tenantId, session.memberProfileId, rest)));
    }
    if (input.command === 'initiatePayment') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await initiateMemberSandboxPayment(profile.tenantId, session.memberProfileId, rest)));
    }
    const { command: _cmd, ...rest } = input;
    return withNoStore(ok(await submitMemberGrievance(profile.tenantId, session.memberProfileId, rest)));
  } catch (err) {
    const code = err instanceof Error ? err.message : 'NIDHI_MEMBER_PORTAL_FAILED';
    const status = code === 'NIDHI_MEMBER_PAYMENT_TARGET_NOT_FOUND' ? 404
      : code === 'NIDHI_MEMBER_PAYMENT_REPLAY_CONFLICT'
        || code === 'NIDHI_PAYMENT_INTENT_IDEMPOTENCY_CONFLICT'
        || code === 'NIDHI_PAYMENT_EVIDENCE_CONFLICT' ? 409
      : code === 'NIDHI_MEMBER_PAYMENT_CHANNEL_DISABLED'
        || code === 'NIDHI_MEMBER_V2_PAYMENT_CHANNEL_DISABLED' ? 403 : 400;
    return withNoStore(fail(code.startsWith('NIDHI_') ? code : 'NIDHI_MEMBER_PORTAL_FAILED', status));
  }
}
