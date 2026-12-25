import prisma from '@/lib/db';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import type { NidhiPolicyActor } from '../policyStore';
import { postNidhiDepositAccrualWithOutcome, readNidhiDepositAccrualPage, type AccrualBatchAccount } from './accrual';
import { DepositDecimal } from './terms';

export type AccrualBatchResult = {
  through: string;
  dryRun: boolean;
  totalActiveChecked: number;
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
    accountDecisions?: Record<string, string>;
    resolveDecision?: (
      account: AccrualBatchAccount,
      draft: NonNullable<Awaited<ReturnType<typeof import('./accrual').quoteNidhiDepositAccrual>>>,
    ) => Promise<string>;
  },
): Promise<AccrualBatchResult> {
  const dryRun = Boolean(input.dryRun);

  const posted: AccrualBatchResult['posted'] = [];
  const quoted: AccrualBatchResult['quoted'] = [];
  const skippedAlreadyPosted: AccrualBatchResult['skippedAlreadyPosted'] = [];
  const failed: AccrualBatchResult['failed'] = [];
  let reconciledTotal = new DepositDecimal(0);

  let totalActiveChecked = 0;
  let after: string | undefined;
  do {
    const page = await readNidhiDepositAccrualPage(actor, input.through, after);
    totalActiveChecked += page.rows.length;
    for (const account of page.rows) {
      const identity = { accountId: account.id, accountNumber: account.accountNumber };
      if (account.status === 'EXISTING') {
        skippedAlreadyPosted.push({ ...identity, existingAmount: account.amount });
        reconciledTotal = reconciledTotal.plus(account.amount);
        continue;
      }
      if (account.status === 'FAILED') {
        failed.push({ ...identity, error: account.error });
        continue;
      }
      if (!account.draft) {
        quoted.push({ ...identity, amount: '0.00', awaitingDecision: false });
        continue;
      }
      try {
        const decisionId = dryRun ? undefined : input.accountDecisions?.[account.id] ??
          await input.resolveDecision?.(account, account.draft);
        if (decisionId) {
          const { record, replayed } = await postNidhiDepositAccrualWithOutcome(actor, matrix, account.id, input.through, decisionId);
          const amount = record.amount.toFixed(2);
          if (replayed) skippedAlreadyPosted.push({ ...identity, existingAmount: amount });
          else posted.push({ ...identity, amount, eventId: record.eventId });
          reconciledTotal = reconciledTotal.plus(amount);
        } else {
          const amount = account.draft.components.interest;
          quoted.push({ ...identity, amount, awaitingDecision: !dryRun });
          if (dryRun) reconciledTotal = reconciledTotal.plus(amount);
        }
      } catch (error) {
        failed.push({ ...identity, error: error instanceof Error ? error.message : 'NIDHI_ACCRUAL_BATCH_ITEM_FAILED' });
      }
    }
    after = page.next;
  } while (after !== undefined);

  const result: AccrualBatchResult = {
    through: input.through,
    dryRun,
    totalActiveChecked,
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
        totalActiveChecked,
        postedCount: posted.length,
        quotedCount: quoted.length,
        skippedCount: skippedAlreadyPosted.length,
        failedCount: failed.length,
        reconciledTotalAmount: result.reconciledTotalAmount,
      }) as string,
    },
  });

  return result;
}
