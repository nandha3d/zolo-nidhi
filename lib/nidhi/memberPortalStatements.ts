import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { isV2LoanReceiptKind } from '@/lib/accounting/nidhiPostingPlan';
import prisma from '@/lib/db';
import { nidhiReference } from './approvalIntent';
import { formatCsvRows, withNidhiDemoCsvWatermark } from './demoGuards';
import { getSavingsAccount, nidhiSavingsAccountNumber } from './deposits/savingsAccount';
import { NIDHI_APP_TYPE } from './edition';
import { activePortalMemberScope } from './memberPortalAuth';

export const MEMBER_STATEMENT_DOWNLOAD_FLAG = 'nidhi_member_statement_download_enabled';

export const memberStatementInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['loan', 'deposit']), accountId: nidhiReference }),
  z.object({ kind: z.literal('savings'), accountId: nidhiSavingsAccountNumber }),
]);

export async function memberStatementDownloadsEnabled(tenantId: string) {
  const setting = await prisma.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: MEMBER_STATEMENT_DOWNLOAD_FLAG } },
    select: { value: true },
  });
  return setting?.value === '1';
}

type Activity = { at: string; reference: string; activity: string; amount: string; status: string };

export async function getMemberAccountStatement(
  tenantId: string, memberProfileId: string, input: z.infer<typeof memberStatementInput>, mode: string, authorizedStaffBranch?: string,
) {
  const { kind, accountId } = memberStatementInput.parse(input);
  const asOf = new Date().toISOString();
  const entries = await prisma.$transaction(async (tx) => {
    const member = await tx.nidhiMemberProfile.findFirst({
      where: { ...activePortalMemberScope(tenantId), id: memberProfileId, branchId: authorizedStaffBranch },
      select: { branchId: true, customerId: true },
    });
    if (!member) throw new Error('NIDHI_MEMBER_STATEMENT_NOT_FOUND');
    const scope = { tenantId, appType: NIDHI_APP_TYPE, branchId: member.branchId };
    if (kind === 'savings') {
      const savings = await getSavingsAccount(tx, tenantId, accountId);
      if (!savings || savings.memberProfileId !== memberProfileId) throw new Error('NIDHI_MEMBER_STATEMENT_NOT_FOUND');
      return {
        account: savings.accountNumber, status: savings.status,
        rows: savings.transactions.map((item): Activity => ({
          at: item.at, reference: item.txId, activity: item.type, amount: item.amount,
          status: item.status === 'REVERSED' ? 'REVERSED' : item.cleared ? 'CLEARED' : 'UNCLEARED',
        })),
      };
    }

    if (kind === 'deposit') {
      const deposit = await tx.nidhiDepositAccount.findFirst({
        where: { ...scope, id: accountId, memberProfileId },
        select: { accountNumber: true, status: true },
      });
      if (!deposit) throw new Error('NIDHI_MEMBER_STATEMENT_NOT_FOUND');
      const [contributions, accruals, accrualRevisions, depositEvents] = await Promise.all([
        tx.nidhiDepositContribution.findMany({
          where: { ...scope, accountId, event: scope },
          select: {
            requestKey: true, valueDate: true, amount: true,
            event: { select: { reversal: { select: { id: true } } } },
          },
          orderBy: [{ valueDate: 'asc' }, { id: 'asc' }],
        }),
        tx.nidhiDepositAccrual.findMany({
          where: { ...scope, accountId },
          select: { through: true, amount: true, event: { select: { sourceRef: true, reversal: { select: { id: true } } } } },
          orderBy: [{ through: 'asc' }, { id: 'asc' }],
        }),
        tx.nidhiDepositAccrualRevision.findMany({
          where: { ...scope, accountId },
          select: { through: true, deltaAmount: true, event: { select: { sourceRef: true, reversal: { select: { id: true } } } } },
          orderBy: [{ through: 'asc' }, { revision: 'asc' }],
        }),
        tx.nidhiFinancialEvent.findMany({
          where: {
            ...scope,
            subjectRef: accountId,
            kind: {
              in: [
                'interest_paid', 'interest_capitalized',
                'fd_matured', 'rd_matured', 'fd_v2_taxed_maturity', 'rd_v2_taxed_maturity',
                'fd_v2_preclosed', 'rd_v2_preclosed',
                'maturity_paid', 'maturity_unclaimed', 'unclaimed_maturity_paid',
                'deposit_renewal_transfer',
              ],
            },
          },
          select: {
            kind: true, sourceRef: true, businessDate: true, allocation: true,
            reversal: { select: { id: true } },
          },
          orderBy: [{ businessDate: 'asc' }, { sequence: 'asc' }, { id: 'asc' }],
        }),
      ]);
      const rows: Activity[] = [
        ...contributions.map((item): Activity => ({
          at: item.valueDate.toISOString().slice(0, 10), reference: item.requestKey, activity: 'CONTRIBUTION',
          amount: item.amount.toFixed(2), status: item.event.reversal ? 'REVERSED' : 'POSTED',
        })),
        ...accruals.map((item): Activity => ({
          at: item.through.toISOString().slice(0, 10), reference: item.event.sourceRef, activity: 'INTEREST_ACCRUED',
          amount: item.amount.toFixed(2), status: item.event.reversal ? 'REVERSED' : 'POSTED',
        })),
        ...accrualRevisions.map((item): Activity => ({
          at: item.through.toISOString().slice(0, 10), reference: item.event.sourceRef, activity: 'INTEREST_ACCRUAL_REVISION',
          amount: item.deltaAmount.toFixed(2), status: item.event.reversal ? 'REVERSED' : 'POSTED',
        })),
        ...depositEvents.map((ev): Activity => {
          const items = Array.isArray(ev.allocation) ? (ev.allocation as Array<{ amount?: string }>) : [];
          const total = items.reduce(
            (sum, entry) => (entry.amount ? sum.plus(entry.amount) : sum),
            new Prisma.Decimal(0),
          );
          return {
            at: ev.businessDate.toISOString().slice(0, 10),
            reference: ev.sourceRef,
            activity: ev.kind.toUpperCase(),
            amount: total.toFixed(2),
            status: ev.reversal ? 'REVERSED' : 'POSTED',
          };
        }),
      ].sort((a, b) => a.at.localeCompare(b.at) || a.reference.localeCompare(b.reference));
      return { account: deposit.accountNumber, status: deposit.status, rows };
    }

    const loan = await tx.loan.findFirst({
      where: { ...scope, id: accountId, customerId: member.customerId, deletedAt: null },
      select: { loanCode: true, status: true },
    });
    if (!loan) throw new Error('NIDHI_MEMBER_STATEMENT_NOT_FOUND');
    const [receipts, secured] = await Promise.all([
      tx.nidhiCollectionReceiptItem.findMany({
        where: { targetType: 'loan', targetId: accountId, receipt: { ...scope, memberProfileId, customerId: member.customerId } },
        select: { eventId: true, amount: true, receipt: { select: { collectionDate: true, receiptRef: true, status: true } } },
        orderBy: [{ receipt: { collectionDate: 'asc' } }, { id: 'asc' }],
      }),
      tx.nidhiSecuredLoan.findFirst({
        where: { ...scope, loanId: accountId },
        select: { schemeVersionId: true },
      }),
    ]);
    const seenEventIds = new Set(receipts.map((r) => r.eventId));
    const rows: Activity[] = receipts.map(({ amount, receipt }): Activity => ({
      at: receipt.collectionDate.toISOString().slice(0, 10), reference: receipt.receiptRef, activity: 'COLLECTION',
      amount: amount.toFixed(2), status: receipt.status,
    }));
    if (secured?.schemeVersionId) {
      const loanEvents = await tx.nidhiFinancialEvent.findMany({
        where: { ...scope, subjectRef: accountId },
        orderBy: [{ businessDate: 'asc' }, { sequence: 'asc' }, { id: 'asc' }],
        select: {
          id: true, kind: true, sourceRef: true, businessDate: true, allocation: true,
          reversal: { select: { id: true } },
        },
      });
      for (const ev of loanEvents) {
        if (seenEventIds.has(ev.id)) continue;
        if (ev.kind !== 'loan_funded' && !isV2LoanReceiptKind(ev.kind)) continue;
        const items = Array.isArray(ev.allocation) ? (ev.allocation as Array<{ component?: string; amount?: string }>) : [];
        const total = items
          .filter((item) => item.amount && ['principal', 'interest', 'penalty', 'fee'].includes(item.component ?? ''))
          .reduce((sum, item) => sum.plus(item.amount!), new Prisma.Decimal(0));
        rows.push({
          at: ev.businessDate.toISOString().slice(0, 10),
          reference: ev.sourceRef,
          activity: ev.kind === 'loan_funded' ? 'DISBURSEMENT' : 'COLLECTION',
          amount: total.toFixed(2),
          status: ev.reversal ? 'REVERSED' : 'POSTED',
        });
      }
      rows.sort((a, b) => a.at.localeCompare(b.at) || a.reference.localeCompare(b.reference));
    }
    return { account: loan.loanCode, status: loan.status, rows };
  });

  const headers = ['accountType', 'account', 'accountStatus', 'generatedAt', 'activityDate', 'reference', 'activity', 'amount', 'status'];
  const account = [kind, entries.account, entries.status, asOf];
  const rows = entries.rows.length
    ? entries.rows.map((row) => [...account, row.at, row.reference, row.activity, row.amount, row.status])
    : [[...account, '', '', '', '', '']];
  return withNidhiDemoCsvWatermark(formatCsvRows(headers, rows), { mode, asOf });
}
