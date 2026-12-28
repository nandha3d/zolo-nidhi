import { NextRequest } from 'next/server';
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { ok, fail, parseCursorPaging } from '@/lib/api/v1-envelope';
import { requireMobileContext, scopedBranchWhere } from '@/lib/api/v1-auth';
import { buildAgentCustomerAccessWhere } from '@/lib/loanPolicy';
import { getSetting } from '@/lib/tenant';
import { getNidhiEdition } from '@/lib/nidhi/edition';
import { formatCurrency } from '@/lib/utils';

export async function GET(req: NextRequest) {
  const auth = await requireMobileContext(req);
  if (auth.response) return auth.response;
  const ctx = auth.context;
  if (ctx.appType === 'chitfunds') {
    return fail('Not available in Chit Funds module', 403);
  }

  const { searchParams } = new URL(req.url);
  const customerId = searchParams.get('customerId');
  const status = searchParams.get('status');
  const q = searchParams.get('q') || '';
  const frequency = searchParams.get('frequency') || '';
  const sort = searchParams.get('sort') || 'id';
  const dir = searchParams.get('dir') === 'asc' ? 'asc' : 'desc';

  const pageParam = searchParams.get('page');
  const limitParam = searchParams.get('limit');

  const andConditions: Prisma.LoanWhereInput[] = [];
  const where: Prisma.LoanWhereInput = {
    tenantId: ctx.tenantId,
    appType: ctx.appType,
    AND: andConditions,
  };

  if (customerId) where.customerId = customerId;
  if (status) where.status = status;
  // LOAN-01 (D4): optional 'Hide closed loans'. Only without an explicit
  // status filter; absent = today's behaviour (STABLE-2).
  else if (searchParams.get('hideClosed') === '1') where.status = { not: 'closed' };
  if (frequency) where.frequency = frequency;

  if (ctx.role === 'agent') {
    // Agents scope by customer-linkage, NOT branch — a branch pin falsely hides
    // their customers' loans with branchId = null or in another branch.
    andConditions.push({ customer: buildAgentCustomerAccessWhere({ userId: ctx.userId }) });
  } else {
    // Strictly the caller's own branch — never the filing staff member's.
    andConditions.push(scopedBranchWhere(ctx));
  }

  if (q) {
    andConditions.push({
      OR: [
        { loanCode: { contains: q } },
        { customer: { name: { contains: q } } },
        { customer: { customerCode: { contains: q } } },
        { customer: { phone: { contains: q } } },
        // Auto Finance: field staff search by partial vehicle number.
        { vehicle: { registrationNo: { contains: q } } },
      ],
    });
  }

  // Auto Finance universal directory filters. Each is independent so the panel
  // can combine status × vehicle type × dealer × broker × seized.
  const vehicleType = searchParams.get('vehicleType');
  const brokerId = searchParams.get('brokerId');
  const dealerId = searchParams.get('dealerId');
  const seized = searchParams.get('seized');

  if (vehicleType) andConditions.push({ vehicle: { vehicleType } });
  if (brokerId) where.brokerId = brokerId;
  if (dealerId) where.dealerId = dealerId;
  if (seized === 'true') andConditions.push({ vehicle: { repoFlag: true } });
  if (seized === 'false') andConditions.push({ vehicle: { repoFlag: false } });

  if (andConditions.length === 0) delete where.AND;

  // Sorting
  const orderByMap: Record<string, Prisma.LoanOrderByWithRelationInput> = {
    id: { id: dir },
    loanCode: { loanCode: dir },
    customer: { customer: { name: dir } },
    principal: { principal: dir },
    frequency: { frequency: dir },
    startDate: { startDate: dir },
    paid: { totalCollected: dir },
    progress: { paidCount: dir },
    status: { status: dir },
    createdAt: { createdAt: dir },
  };
  const orderBy = orderByMap[sort] || { id: 'desc' };
  // DEC-03 (B): list progress is a server figure (closed = 1), not client maths.
  const withProgress = <T extends { status: string; paidCount: number; totalInstalments: number;
    principal: Parameters<typeof formatCurrency>[0] }>(rows: T[], displayCurrency: string | null,
      display: Awaited<ReturnType<typeof import('@/lib/nidhi/workspaceSettings').mobileDisplay>>) =>
    rows.map((l) => ({
      ...l,
      progressPct: l.status === 'closed'
        ? 1
        : l.totalInstalments > 0 ? Math.min(1, Math.max(0, l.paidCount / l.totalInstalments)) : 0,
      ...(displayCurrency === null ? {} : { principalDisplay: display?.amount(String(l.principal)) ?? formatCurrency(l.principal, displayCurrency) }),
    }));

  try {
    const displayCurrency = getNidhiEdition() ? await getSetting(ctx.tenantId, 'currency_symbol', '₹') : null;
    const display = displayCurrency === null ? undefined
      : await (await import('@/lib/nidhi/workspaceSettings')).mobileDisplay(ctx.tenantId);
    if (pageParam) {
      // Offset pagination
      const page = Math.max(1, parseInt(pageParam) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(limitParam || '20') || 20));
      const skip = (page - 1) * limit;

      const [total, rows] = await Promise.all([
        prisma.loan.count({ where }),
        prisma.loan.findMany({
          where,
          skip,
          take: limit,
          orderBy,
          include: {
            customer: { select: { id: true, name: true, customerCode: true, phone: true, profilePhoto: true, route: { select: { id: true, name: true } } } },
            // Auto Finance grid/list views show the financed vehicle inline.
            vehicle: { select: { id: true, registrationNo: true, make: true, model: true, vehicleType: true, repoFlag: true } },
            instalments: {
              where: { status: { in: ['upcoming', 'partial', 'missed'] } },
              orderBy: { dueDate: 'asc' },
              take: 1,
            },
          },
        }),
      ]);

      return ok(withProgress(rows, displayCurrency, display), {
        page,
        limit,
        total,
        pageSize: limit,
      });
    } else {
      // Cursor pagination
      const { cursor, limit } = parseCursorPaging(req.url, { defaultLimit: 20, maxLimit: 100 });
      const rows = await prisma.loan.findMany({
        where,
        include: {
          customer: { select: { id: true, name: true, customerCode: true, phone: true, profilePhoto: true, route: { select: { id: true, name: true } } } },
          vehicle: { select: { id: true, registrationNo: true, make: true, model: true, vehicleType: true, repoFlag: true } },
          instalments: {
            where: { status: { in: ['upcoming', 'partial', 'missed'] } },
            orderBy: { dueDate: 'asc' },
            take: 1,
          },
        },
        orderBy: { id: 'desc' },
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });

      const hasMore = rows.length > limit;
      const data = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore ? data[data.length - 1]!.id : null;
      return ok(withProgress(data, displayCurrency, display), { nextCursor, limit });
    }
  } catch (e: unknown) {
    console.error('[/api/v1/loans GET]', e);
    return fail(e instanceof Error ? e.message : 'Loans list failed', 500);
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireMobileContext(req);
  if (auth.response) return auth.response;
  const ctx = auth.context;
  if (ctx.appType === 'chitfunds') {
    return fail('Not available in Chit Funds module', 403);
  }
  // Legacy loan origination is permanently disabled globally in favor of LOAN_V2.
  return fail('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED', 403);
}
