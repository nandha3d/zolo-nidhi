import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  isV2LoanAccrualReceiptKind,
  isV2LoanBankReceiptKind,
  isV2LoanReceiptKind,
  type V2LoanReceiptKind,
} from '@/lib/accounting/nidhiPostingPlan';
import { nidhiMoney } from './approvalIntent';
import { DepositDecimal } from './deposits/terms';
import type { NidhiPolicyActor } from './policyStore';

type Tx = Prisma.TransactionClient;
type Scope = Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;

export const V2_LOAN_RECEIPT_PAGE_SIZE = 500;

export const ALL_V2_LOAN_RECEIPT_KINDS: readonly V2LoanReceiptKind[] = [
  'loan_v2_bank_receipt',
  'loan_v2_direct_bank_receipt',
  'loan_v2_upi_receipt',
  'loan_v2_cheque_receipt',
  'loan_v2_branch_cash_receipt',
  'loan_v2_agent_cash_receipt',
  'loan_v2_accrual_bank_receipt',
  'loan_v2_accrual_upi_receipt',
  'loan_v2_accrual_cheque_receipt',
  'loan_v2_accrual_branch_cash_receipt',
  'loan_v2_accrual_agent_cash_receipt',
];

export const ALL_V2_BANK_RECEIPT_KINDS: readonly V2LoanReceiptKind[] = ALL_V2_LOAN_RECEIPT_KINDS.filter((kind) =>
  isV2LoanBankReceiptKind(kind),
);

export const ALL_V2_CASH_RECEIPT_KINDS: readonly V2LoanReceiptKind[] = ALL_V2_LOAN_RECEIPT_KINDS.filter(
  (kind) => !isV2LoanBankReceiptKind(kind),
);

export const ALL_V2_LOAN_DISBURSEMENT_KINDS = ['loan_funded'] as const;

const componentAllocationSchema = z
  .array(
    z.object({
      component: z.enum(['principal', 'interest', 'penalty', 'fee']),
      amount: nidhiMoney,
    }),
  )
  .min(1)
  .max(4);

export interface NormalizedV2LoanReceipt {
  id: string;
  kind: V2LoanReceiptKind;
  sequence: number;
  valueDate: string;
  principal: string;
  interest: string;
  penalty: string;
  fee: string;
  totalAmount: string;
  principalAndInterestAmount: string;
  isBankEvidenceKind: boolean;
  isAccrualBasisKind: boolean;
  allocation: unknown;
}

export interface RawV2LoanEventRow {
  id: string;
  kind: string;
  sequence: number;
  businessDate: Date;
  sourceRef?: string;
  allocation: Prisma.JsonValue;
  reversesEventId?: string | null;
  reversal?: { id: string; businessDate?: Date } | null;
}

export function readV2LoanReceiptComponents(raw: unknown): {
  principal: string;
  interest: string;
  penalty: string;
  fee: string;
  totalAmount: string;
  principalAndInterestAmount: string;
} {
  const parts = componentAllocationSchema.parse(raw);
  if (new Set(parts.map((part) => part.component)).size !== parts.length) {
    throw new Error('NIDHI_LOAN_V2_ALLOCATION_MISMATCH');
  }
  const byComp = (name: 'principal' | 'interest' | 'penalty' | 'fee') =>
    parts.find((part) => part.component === name)?.amount ?? '0.00';
  const principal = byComp('principal');
  const interest = byComp('interest');
  const penalty = byComp('penalty');
  const fee = byComp('fee');
  const pi = new DepositDecimal(principal).plus(interest);
  const total = pi.plus(penalty).plus(fee);
  return {
    principal,
    interest,
    penalty,
    fee,
    principalAndInterestAmount: pi.toFixed(2),
    totalAmount: total.toFixed(2),
  };
}

/**
 * Pure versioned V2 receipt normalizer and single-count deduplicator.
 * Supports historical `loan_v2_bank_receipt` and all new V2 channel/accrual
 * receipt kinds, filtering out events reversed on or before `asOfDate`,
 * and ordering stably by `(valueDate, sequence, id)`.
 */
export function normalizeAndDedupeV2LoanReceipts(
  rows: readonly RawV2LoanEventRow[],
  options?: { asOfDate?: string },
): NormalizedV2LoanReceipt[] {
  const seenIds = new Set<string>();
  const reversedBySet = new Set<string>();
  for (const row of rows) {
    if (row.reversesEventId) {
      const revDate = row.businessDate.toISOString().slice(0, 10);
      if (!options?.asOfDate || revDate <= options.asOfDate) {
        reversedBySet.add(row.reversesEventId);
      }
    }
  }

  const out: NormalizedV2LoanReceipt[] = [];
  for (const row of rows) {
    if (seenIds.has(row.id)) continue;
    if (!isV2LoanReceiptKind(row.kind)) continue;
    const valueDate = row.businessDate.toISOString().slice(0, 10);
    if (options?.asOfDate && valueDate > options.asOfDate) continue;
    if (reversedBySet.has(row.id)) continue;
    if (row.reversal) {
      const revDate = row.reversal.businessDate?.toISOString().slice(0, 10);
      if (!options?.asOfDate || !revDate || revDate <= options.asOfDate) continue;
    }
    seenIds.add(row.id);
    const parts = readV2LoanReceiptComponents(row.allocation);
    out.push({
      id: row.id,
      kind: row.kind,
      sequence: row.sequence,
      valueDate,
      ...parts,
      isBankEvidenceKind: isV2LoanBankReceiptKind(row.kind),
      isAccrualBasisKind: isV2LoanAccrualReceiptKind(row.kind),
      allocation: row.allocation,
    });
  }

  return out.sort(
    (a, b) => a.valueDate.localeCompare(b.valueDate) || a.sequence - b.sequence || a.id.localeCompare(b.id),
  );
}

/**
 * Keyset-paged reader across historical `loan_v2_bank_receipt` AND all new
 * V2 channel/accrual receipt event kinds. Counts every receipt once and
 * applies effective reversal semantics.
 */
export async function readEffectiveV2LoanReceiptsPagedInTx(
  tx: Pick<Tx, 'nidhiFinancialEvent'>,
  scope: Scope,
  loanId: string,
  options?: { asOfDate?: string; pageSize?: number },
): Promise<NormalizedV2LoanReceipt[]> {
  const pageSize = options?.pageSize ?? V2_LOAN_RECEIPT_PAGE_SIZE;
  const asOfDt = options?.asOfDate ? new Date(`${options.asOfDate}T00:00:00.000Z`) : null;
  const rawRows: RawV2LoanEventRow[] = [];
  let last: { sequence: number; id: string } | null = null;

  for (;;) {
    const page: Array<{
      id: string;
      kind: string;
      sequence: number;
      allocation: Prisma.JsonValue;
      businessDate: Date;
      reversal: { id: string; businessDate: Date } | null;
    }> = await tx.nidhiFinancialEvent.findMany({
      where: {
        ...scope,
        subjectRef: loanId,
        kind: { in: [...ALL_V2_LOAN_RECEIPT_KINDS] },
        ...(asOfDt ? { businessDate: { lte: asOfDt } } : {}),
        OR: asOfDt
          ? [{ reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: asOfDt } } } }]
          : [{ reversal: { is: null } }],
        ...(last
          ? { OR: [{ sequence: { gt: last.sequence } }, { sequence: last.sequence, id: { gt: last.id } }] }
          : {}),
      },
      select: {
        id: true,
        kind: true,
        sequence: true,
        allocation: true,
        businessDate: true,
        reversal: { select: { id: true, businessDate: true } },
      },
      orderBy: [{ sequence: 'asc' }, { id: 'asc' }],
      take: pageSize,
    });
    rawRows.push(...page);
    if (page.length < pageSize) break;
    const tail = page[page.length - 1];
    last = { sequence: tail.sequence, id: tail.id };
  }

  return normalizeAndDedupeV2LoanReceipts(rawRows, { asOfDate: options?.asOfDate });
}

export async function readLatestEffectiveV2LoanReceiptDateInTx(
  tx: Pick<Tx, 'nidhiFinancialEvent'>,
  scope: Scope,
  loanId: string,
): Promise<string | null> {
  const row = await tx.nidhiFinancialEvent.findFirst({
    where: {
      ...scope,
      subjectRef: loanId,
      kind: { in: [...ALL_V2_LOAN_RECEIPT_KINDS] },
      reversal: { is: null },
    },
    orderBy: [{ businessDate: 'desc' }, { sequence: 'desc' }, { id: 'desc' }],
    select: { businessDate: true },
  });
  return row ? row.businessDate.toISOString().slice(0, 10) : null;
}

export async function readMaxV2LoanReceiptSequenceInTx(
  tx: Pick<Tx, 'nidhiFinancialEvent'>,
  scope: Scope,
  loanId: string,
): Promise<number> {
  const agg = await tx.nidhiFinancialEvent.aggregate({
    where: {
      ...scope,
      subjectRef: loanId,
      kind: { in: [...ALL_V2_LOAN_RECEIPT_KINDS] },
    },
    _max: { sequence: true },
  });
  return agg._max.sequence ?? 0;
}

export interface NormalizedV2LoanDisbursement {
  id: string;
  sequence: number;
  businessDate: Date;
  valueDate: string;
  sourceRef: string;
  allocation: Prisma.JsonValue;
  amount: string;
  isAdditionalTranche: boolean;
}

/**
 * Reads ALL effective `loan_funded` events (initial funding + additional
 * tranches) ordered stably by `(businessDate, sequence, id)`. Prevents
 * reports/recovery from dropping multi-tranche disbursements.
 */
export async function readEffectiveV2LoanDisbursementsPagedInTx(
  tx: Pick<Tx, 'nidhiFinancialEvent'>,
  scope: Scope,
  loanId: string,
  initialFundingEventId: string,
  initialPrincipal: string,
  options?: { asOfDate?: string; pageSize?: number },
): Promise<{
  totalFundedPrincipal: string;
  additionalTranches: Array<{ reference: string; valueDate: string; amount: string }>;
  maxSequence: number;
  events: NormalizedV2LoanDisbursement[];
}> {
  const pageSize = options?.pageSize ?? V2_LOAN_RECEIPT_PAGE_SIZE;
  const asOfDt = options?.asOfDate ? new Date(`${options.asOfDate}T00:00:00.000Z`) : null;
  const events: NormalizedV2LoanDisbursement[] = [];
  let last: { sequence: number; id: string } | null = null;
  let total = new DepositDecimal(0);
  const additionalTranches: Array<{ reference: string; valueDate: string; amount: string }> = [];
  let maxSequence = 0;

  for (;;) {
    const page: Array<{
      id: string;
      sequence: number;
      businessDate: Date;
      sourceRef: string;
      allocation: Prisma.JsonValue;
    }> = await tx.nidhiFinancialEvent.findMany({
      where: {
        ...scope,
        subjectRef: loanId,
        kind: { in: [...ALL_V2_LOAN_DISBURSEMENT_KINDS] },
        ...(asOfDt ? { businessDate: { lte: asOfDt } } : {}),
        OR: asOfDt
          ? [{ reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: asOfDt } } } }]
          : [{ reversal: { is: null } }],
        ...(last
          ? { OR: [{ sequence: { gt: last.sequence } }, { sequence: last.sequence, id: { gt: last.id } }] }
          : {}),
      },
      select: { id: true, sequence: true, businessDate: true, sourceRef: true, allocation: true },
      orderBy: [{ sequence: 'asc' }, { id: 'asc' }],
      take: pageSize,
    });

    for (const ev of page) {
      if (ev.sequence > maxSequence) maxSequence = ev.sequence;
      let amountStr = ev.id === initialFundingEventId ? initialPrincipal : '0.00';
      if (Array.isArray(ev.allocation)) {
        const part = ev.allocation.find(
          (entry): entry is { component?: string; amount?: string } =>
            Boolean(entry && typeof entry === 'object' && (entry as { component?: string }).component === 'principal'),
        );
        if (part?.amount) {
          amountStr = new DepositDecimal(part.amount).toFixed(2);
        }
      }
      const valueDate = ev.businessDate.toISOString().slice(0, 10);
      const isAdditionalTranche = ev.id !== initialFundingEventId;
      total = total.plus(amountStr);
      events.push({
        id: ev.id,
        sequence: ev.sequence,
        businessDate: ev.businessDate,
        valueDate,
        sourceRef: ev.sourceRef,
        allocation: ev.allocation,
        amount: amountStr,
        isAdditionalTranche,
      });
      if (isAdditionalTranche) {
        additionalTranches.push({ reference: ev.id, valueDate, amount: amountStr });
      }
    }

    if (page.length < pageSize) break;
    const tail = page[page.length - 1];
    last = { sequence: tail.sequence, id: tail.id };
  }

  events.sort(
    (a, b) => a.valueDate.localeCompare(b.valueDate) || a.sequence - b.sequence || a.id.localeCompare(b.id),
  );
  additionalTranches.sort(
    (a, b) => a.valueDate.localeCompare(b.valueDate) || a.reference.localeCompare(b.reference),
  );

  return {
    totalFundedPrincipal: total.toFixed(2),
    additionalTranches,
    maxSequence,
    events,
  };
}
