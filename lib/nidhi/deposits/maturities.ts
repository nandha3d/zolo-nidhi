import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';
import { contractedDepositQuote } from './accounts';
import { cumulativeDepositInterest, actualDepositInterest, compoundQuarterlyDepositInterest, depositCalendarDay } from './calculation';
import { DepositDecimal, depositKind } from './terms';

export const nidhiMaturityFilters = z.object({
  asOf: z.iso.date(),
  through: z.iso.date(),
  kind: depositKind.optional(),
  query: z.string().trim().max(100),
  cursor: z.string().regex(/^\d{4}-\d{2}-\d{2}:[a-z0-9]{1,32}$/)
    .refine((value) => z.iso.date().safeParse(value.slice(0, 10)).success).nullable(),
  limit: z.number().int().min(1).max(100),
}).refine(({ asOf, through }) => asOf <= through);

function calendarLabel(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function listNidhiMaturities(actor: NidhiPolicyActor, input: z.input<typeof nidhiMaturityFilters>) {
  const { asOf, through, kind, query, cursor, limit } = nidhiMaturityFilters.parse(input);
  const date = depositCalendarDay(asOf);
  const cursorDate = cursor && depositCalendarDay(cursor.slice(0, 10));
  const { tenantId, appType, branchId } = actor;
  const scope = { tenantId, appType, branchId };
  const event: Prisma.NidhiFinancialEventWhereInput = {
    ...scope,
    businessDate: { lte: date },
    OR: [{ reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: date } } } }],
  };
  const funding = { ...scope, valueDate: { lte: date }, event };
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const accounts = await tx.nidhiDepositAccount.findMany({
      where: {
        ...scope, kind, status: 'active', openedOn: { lte: date }, maturityDate: { lte: depositCalendarDay(through) },
        memberProfile: { ...scope, customer: { ...scope, deletedAt: null } },
        contributions: { some: funding },
        AND: [
          ...(query ? [{ OR: [
            { accountNumber: { startsWith: query } },
            { memberProfile: { memberNumber: { startsWith: query } } },
            { productVersion: { product: { ...scope, code: { startsWith: query } } } },
          ] }] : []),
          ...(cursorDate && cursor ? [{ OR: [
            { maturityDate: { gt: cursorDate } },
            { maturityDate: cursorDate, id: { gt: cursor.slice(11) } },
          ] }] : []),
        ],
      },
      orderBy: [{ maturityDate: 'asc' }, { id: 'asc' }], take: limit + 1,
      include: {
        memberProfile: { select: { memberNumber: true } },
        productVersion: { include: { product: true } },
        contributions: { where: funding, select: { amount: true, valueDate: true } },
      },
    });
    const page = accounts.slice(0, limit);
    const [accruals, revisions] = await Promise.all([
      tx.nidhiDepositAccrual.groupBy({
        by: ['accountId'],
        where: { ...scope, accountId: { in: page.map(({ id }) => id) }, through: { lte: date }, event },
        _sum: { amount: true },
      }),
      tx.nidhiDepositAccrualRevision.groupBy({
        by: ['accountId'],
        where: { ...scope, accountId: { in: page.map(({ id }) => id) }, through: { lte: date }, event },
        _sum: { deltaAmount: true },
      }),
    ]);
    const baseMap = new Map(accruals.map((item) => [item.accountId, new DepositDecimal(item._sum.amount ?? 0)]));
    const revMap = new Map(revisions.map((item) => [item.accountId, new DepositDecimal(item._sum.deltaAmount ?? 0)]));
    const accrued = new Map(page.map(({ id }) => [
      id,
      (baseMap.get(id) ?? new DepositDecimal(0)).plus(revMap.get(id) ?? 0).toFixed(2),
    ]));
    const rows = page.map((account) => {
      const { product, branchId: versionBranch, tenantId: versionTenant, appType: versionApp } = account.productVersion;
      if (!account.productVersion.approvedAt || versionBranch !== branchId || versionTenant !== tenantId || versionApp !== appType ||
          product.branchId !== branchId || product.tenantId !== tenantId || product.appType !== appType || product.kind !== account.kind) {
        throw new Error('NIDHI_DEPOSIT_CONTRACT_MISMATCH');
      }
      const { terms, quote } = contractedDepositQuote(account);
      if (quote.maturityDate !== calendarLabel(account.maturityDate)) throw new Error('NIDHI_DEPOSIT_CONTRACT_MISMATCH');
      const postedPrincipal = account.contributions.reduce((sum, row) => sum.plus(row.amount), new DepositDecimal(0));
      if (terms.calculation === 'SIMPLE_EQUAL_MONTHS' && !postedPrincipal.eq(quote.plannedPrincipal)) {
        throw new Error('NIDHI_DEPOSIT_CONTRACT_MISMATCH');
      }
      const maturityGrossInterest = terms.calculation === 'DEPOSIT_V2'
        ? cumulativeDepositInterest(terms, quote, quote.maturityDate, account.contributions.map(row => ({ valueDate: calendarLabel(row.valueDate), amount: row.amount.toFixed(2) }))).toFixed(2)
        : terms.calculation === 'SIMPLE_EQUAL_MONTHS'
        ? quote.grossInterest
        : terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365'
          ? compoundQuarterlyDepositInterest(
              quote.openedOn,
              quote.maturityDate,
              postedPrincipal.toFixed(2),
              quote.annualRate,
              terms.rounding,
              terms.monthEnd === 'PRESERVE_END',
            ).toFixed(2)
          : actualDepositInterest(account.contributions.map((row) => ({
            valueDate: calendarLabel(row.valueDate), amount: row.amount.toFixed(2),
          })), quote.maturityDate, quote.annualRate, terms.rounding).toFixed(2);
      return {
        id: account.id, accountNumber: account.accountNumber, memberNumber: account.memberProfile.memberNumber,
        kind: depositKind.parse(account.kind), productCode: product.code, payoutFrequency: terms.payoutFrequency,
        maturityDate: quote.maturityDate, scheduledPayoutDate: quote.maturityPayoutDate,
        postedPrincipal: postedPrincipal.toFixed(2), recognizedGrossAccrual: accrued.get(account.id) ?? '0.00',
        maturityGrossInterest,
      };
    });
    const lastRow = rows.at(-1);
    return { rows, nextCursor: accounts.length > limit && lastRow ? `${lastRow.maturityDate}:${lastRow.id}` : null };
  }, { isolationLevel: 'RepeatableRead' });
}

export type NidhiMaturityRow = Awaited<ReturnType<typeof listNidhiMaturities>>['rows'][number];
