import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiReference } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import { contractedDepositQuote } from './accounts';
import { DepositDecimal, legacyDepositTerms } from './terms';

export const legacyPayoutReviewInput = z.object({
  afterAccountId: nidhiReference.optional(),
  limit: z.number().int().min(1).max(100).default(50),
}).strict();

/** Bounded inventory of legacy periodic compound FD contracts for an appointed reviewer. */
export function reviewLegacyCompoundPayouts(actor: NidhiPolicyActor, raw: z.input<typeof legacyPayoutReviewInput>) {
  const input = legacyPayoutReviewInput.parse(raw);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'check');
    const accounts = await tx.nidhiDepositAccount.findMany({
      where: {
        ...scope, kind: 'FD', ...(input.afterAccountId ? { id: { gt: input.afterAccountId } } : {}),
        productVersion: { ...scope,
          AND: [
            { terms: { path: '$.calculation', equals: 'COMPOUND_QUARTERLY_ACTUAL_365' } },
            { terms: { path: '$.payoutFrequency', not: 'MATURITY' } },
          ] },
      },
      select: {
        id: true, status: true, openedOn: true, maturityDate: true, tenureMonths: true, kind: true,
        annualRate: true, contractedAmount: true, productVersionId: true, quoteHash: true,
        productVersion: { select: { terms: true } },
      },
      orderBy: { id: 'asc' },
      take: input.limit + 1,
    });
    const page = accounts.slice(0, input.limit);
    const paid = page.length === 0 ? [] : await tx.nidhiPayoutAttempt.findMany({
      where: {
        ...scope, status: 'SETTLED', reversalEventId: null,
        OR: [{ financialEventId: { not: null } }, { splitSettlementEventId: { not: null } }],
        obligation: { ...scope, sourceType: 'DEPOSIT_PERIOD', accountId: { in: page.map(row => row.id) } },
      },
      select: { grossAmount: true, taxAmount: true, obligation: { select: { accountId: true } } },
    });
    const paidByAccount = new Map<string, { count: number; gross: Prisma.Decimal; tax: Prisma.Decimal }>();
    for (const item of paid) {
      const accountId = item.obligation.accountId;
      if (!accountId) continue;
      const prior = paidByAccount.get(accountId);
      paidByAccount.set(accountId, { count: (prior?.count ?? 0) + 1,
        gross: item.grossAmount.plus(prior?.gross ?? 0), tax: item.taxAmount.plus(prior?.tax ?? 0) });
    }
    return {
      records: page.map(account => {
        const terms = legacyDepositTerms.safeParse(account.productVersion.terms);
        const totals = paidByAccount.get(account.id);
        let projectedGrossInterest: string | null = null;
        if (terms.success) {
          try { projectedGrossInterest = contractedDepositQuote(account).quote.grossInterest; }
          catch { /* Preserve unresolved historical input and hashes for manual review. */ }
        }
        return {
          accountId: account.id, productVersionId: account.productVersionId, accountStatus: account.status,
          openedOn: account.openedOn.toISOString().slice(0, 10),
          maturityDate: account.maturityDate.toISOString().slice(0, 10),
          contractedPrincipal: account.contractedAmount.toFixed(2),
          quoteHash: account.quoteHash, projectedGrossInterest,
          quoteStatus: projectedGrossInterest === null ? 'NEEDS_REVIEW' as const : 'V1_HASH_VERIFIED' as const,
          recordedSettledPayouts: totals?.count ?? 0,
          recordedSettledGross: new DepositDecimal(totals?.gross ?? 0).toFixed(2),
          recordedWithholding: new DepositDecimal(totals?.tax ?? 0).toFixed(2),
        };
      }),
      nextAfterAccountId: accounts.length > input.limit ? page.at(-1)!.id : null,
    };
  });
}
