import { randomUUID } from 'node:crypto';
import prisma from '@/lib/db';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import type { NidhiPolicyActor } from '../policyStore';
import { postNidhiDepositAccrualWithOutcome, readNidhiDepositAccrualPage, type AccrualBatchAccount } from './accrual';
import { DepositDecimal } from './terms';

export const DEFAULT_ACCRUAL_BATCH_MAX_DETAILS = 500;

export type AccrualBatchResult = {
  runId: string;
  through: string;
  dryRun: boolean;
  totalActiveChecked: number;
  postedCount: number;
  quotedCount: number;
  skippedAlreadyPostedCount: number;
  failedCount: number;
  postedTotalAmount: string;
  quotedTotalAmount: string;
  skippedTotalAmount: string;
  detailsTruncated: boolean;
  omittedDetailCount: number;
  nextCursor: string | null;
  hasMore: boolean;
  posted: Array<{ accountId: string; accountNumber: string; amount: string; eventId: string }>;
  quoted: Array<{ accountId: string; accountNumber: string; amount: string; awaitingDecision: boolean }>;
  skippedAlreadyPosted: Array<{ accountId: string; accountNumber: string; existingAmount: string }>;
  failed: Array<{ accountId: string; accountNumber: string; error: string }>;
  reconciledTotalAmount: string;
};

export async function runNidhiDepositAccrualBatch(
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    through: string;
    dryRun?: boolean;
    runId?: string;
    maxDetailItems?: number;
    startAfterAccountNumber?: string;
    maxPages?: number;
    accountDecisions?: Record<string, string>;
    resolveDecision?: (
      account: AccrualBatchAccount,
      draft: NonNullable<Awaited<ReturnType<typeof import('./accrual').quoteNidhiDepositAccrual>>>,
    ) => Promise<string>;
  },
): Promise<AccrualBatchResult> {
  const dryRun = Boolean(input.dryRun);
  const runId = input.runId?.trim() || `accrual-${input.through}-${randomUUID().slice(0, 8)}`;
  const maxDetailItems = Math.max(0, Math.min(2000, input.maxDetailItems ?? DEFAULT_ACCRUAL_BATCH_MAX_DETAILS));
  const maxPages = input.maxPages !== undefined ? Math.max(1, input.maxPages) : undefined;

  const posted: AccrualBatchResult['posted'] = [];
  const quoted: AccrualBatchResult['quoted'] = [];
  const skippedAlreadyPosted: AccrualBatchResult['skippedAlreadyPosted'] = [];
  const failed: AccrualBatchResult['failed'] = [];
  let postedCount = 0;
  let quotedCount = 0;
  let skippedAlreadyPostedCount = 0;
  let failedCount = 0;
  let omittedDetailCount = 0;
  let postedTotal = new DepositDecimal(0);
  let quotedTotal = new DepositDecimal(0);
  let skippedTotal = new DepositDecimal(0);
  let reconciledTotal = new DepositDecimal(0);

  const pushDetail = <T>(bucket: T[], item: T) => {
    const currentDetails = posted.length + quoted.length + skippedAlreadyPosted.length + failed.length;
    if (currentDetails < maxDetailItems) {
      bucket.push(item);
    } else {
      omittedDetailCount += 1;
    }
  };

  let totalActiveChecked = 0;
  let pagesProcessed = 0;
  let after: string | undefined = input.startAfterAccountNumber;
  do {
    const page = await readNidhiDepositAccrualPage(actor, input.through, after);
    pagesProcessed += 1;
    totalActiveChecked += page.rows.length;
    for (const account of page.rows) {
      const identity = { accountId: account.id, accountNumber: account.accountNumber };
      if (account.status === 'EXISTING') {
        skippedAlreadyPostedCount += 1;
        skippedTotal = skippedTotal.plus(account.amount);
        reconciledTotal = reconciledTotal.plus(account.amount);
        pushDetail(skippedAlreadyPosted, { ...identity, existingAmount: account.amount });
        continue;
      }
      if (account.status === 'FAILED') {
        failedCount += 1;
        pushDetail(failed, { ...identity, error: account.error });
        continue;
      }
      if (!account.draft) {
        quotedCount += 1;
        pushDetail(quoted, { ...identity, amount: '0.00', awaitingDecision: false });
        continue;
      }
      try {
        const decisionId = dryRun ? undefined : input.accountDecisions?.[account.id] ??
          await input.resolveDecision?.(account, account.draft);
        if (decisionId) {
          const { record, replayed } = await postNidhiDepositAccrualWithOutcome(actor, matrix, account.id, input.through, decisionId);
          const amount = record.amount.toFixed(2);
          if (replayed) {
            skippedAlreadyPostedCount += 1;
            skippedTotal = skippedTotal.plus(amount);
            pushDetail(skippedAlreadyPosted, { ...identity, existingAmount: amount });
          } else {
            postedCount += 1;
            postedTotal = postedTotal.plus(amount);
            pushDetail(posted, { ...identity, amount, eventId: record.eventId });
          }
          reconciledTotal = reconciledTotal.plus(amount);
        } else {
          const amount = account.draft.components.interest;
          quotedCount += 1;
          quotedTotal = quotedTotal.plus(amount);
          pushDetail(quoted, { ...identity, amount, awaitingDecision: !dryRun });
          if (dryRun) reconciledTotal = reconciledTotal.plus(amount);
        }
      } catch (error) {
        failedCount += 1;
        pushDetail(failed, { ...identity, error: error instanceof Error ? error.message : 'NIDHI_ACCRUAL_BATCH_ITEM_FAILED' });
      }
    }
    after = page.next;
    if (maxPages !== undefined && pagesProcessed >= maxPages) break;
  } while (after !== undefined);

  const hasMore = after !== undefined;
  const result: AccrualBatchResult = {
    runId,
    through: input.through,
    dryRun,
    totalActiveChecked,
    postedCount,
    quotedCount,
    skippedAlreadyPostedCount,
    failedCount,
    postedTotalAmount: postedTotal.toFixed(2),
    quotedTotalAmount: quotedTotal.toFixed(2),
    skippedTotalAmount: skippedTotal.toFixed(2),
    detailsTruncated: omittedDetailCount > 0,
    omittedDetailCount,
    nextCursor: after ?? null,
    hasMore,
    posted,
    quoted,
    skippedAlreadyPosted,
    failed,
    reconciledTotalAmount: reconciledTotal.toFixed(2),
  };

  await prisma.accountingAuditLog.create({
    data: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      userId: actor.userId,
      action: dryRun ? 'deposit_accrual_batch_dry_run' : 'deposit_accrual_batch_executed',
      entityType: 'nidhi_accrual_batch',
      entityId: input.through,
      after: JSON.stringify({
        runId,
        totalActiveChecked,
        postedCount,
        quotedCount,
        skippedCount: skippedAlreadyPostedCount,
        failedCount,
        postedTotalAmount: result.postedTotalAmount,
        quotedTotalAmount: result.quotedTotalAmount,
        skippedTotalAmount: result.skippedTotalAmount,
        detailsTruncated: result.detailsTruncated,
        omittedDetailCount,
        hasMore,
        nextCursor: result.nextCursor,
        reconciledTotalAmount: result.reconciledTotalAmount,
      }) as string,
    },
  });

  return result;
}
