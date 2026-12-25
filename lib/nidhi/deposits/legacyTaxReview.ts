import { createHash } from 'node:crypto';
import type { NidhiTaxEventLedger, Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { assertCurrentNidhiLedgerMaker, lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { decryptField } from '@/lib/pii';
import { nidhiMoney, nidhiReference } from '../approvalIntent';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';

type Tx = Prisma.TransactionClient;
type Scope = Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;
type TaxHistory = Pick<NidhiTaxEventLedger, 'id' | 'tenantId' | 'appType' | 'branchId' | 'accountId' | 'memberProfileId' |
  'sourceEventType' | 'sourceEventId' | 'triggerDate' | 'panDigest' | 'grossInterest' | 'netInterest' | 'taxDeducted' | 'financialEventId'>;
const scopeOf = ({ tenantId, appType, branchId }: Scope) => ({ tenantId, appType, branchId });
export const NIDHI_V2_LEGACY_TAX_RECONCILIATION_FLAG = 'nidhi_v2_legacy_tax_reconciliation';

export const legacyTaxProposal = z.object({
  taxEventId: nidhiReference,
  requestKey: nidhiReference,
  postingReference: nidhiReference.optional(),
  evidenceId: nidhiReference,
  reason: z.string().trim().min(8).max(500),
}).strict();
export const legacyTaxDecision = z.object({
  reviewId: nidhiReference,
  action: z.enum(['APPROVE', 'HOLD']),
  notes: z.string().trim().min(8).max(500),
}).strict();
export const legacyTaxList = z.object({ afterId: nidhiReference.optional() }).strict();

export async function legacyTaxReviewEnabled(tx: Pick<Tx, 'appSetting'>, tenantId: string) {
  const flag = await tx.appSetting.findUnique({ where: {
    tenantId_key: { tenantId, key: NIDHI_V2_LEGACY_TAX_RECONCILIATION_FLAG },
  }, select: { value: true } });
  return flag?.value === '1';
}

const allocationSchema = z.array(z.object({
  component: z.string(), amount: nidhiMoney, debitKey: z.string(), creditKey: z.string(),
}));

export async function verifyLegacyTaxPosting(tx: Tx, row: TaxHistory, financialEventId: string) {
  const scope = scopeOf(row);
  if (!row.accountId || row.financialEventId || !row.panDigest || row.taxDeducted.lt(0) || row.netInterest.lt(0) ||
      !row.grossInterest.minus(row.taxDeducted).eq(row.netInterest)) return null;
  const posting = await tx.nidhiFinancialEvent.findFirst({
    where: { ...scope, id: financialEventId, subjectRef: row.accountId, businessDate: row.triggerDate,
      reversal: { is: null }, reversesEventId: null },
    select: { id: true, kind: true, requestHash: true, allocation: true, bankEvidenceId: true },
  });
  const account = await tx.nidhiDepositAccount.findFirst({
    where: { ...scope, id: row.accountId, memberProfileId: row.memberProfileId }, select: { id: true },
  });
  if (!posting || !account) return null;
  const allocations = allocationSchema.safeParse(posting.allocation);
  if (!allocations.success) return null;
  const periodic = row.sourceEventType === 'PERIODIC_PAYOUT' || row.sourceEventType === 'INTEREST_CREDIT';
  const tax = allocations.data.find(entry => entry.component === 'withholding' && entry.creditKey === 'tds_payable');
  const net = allocations.data.find(entry => entry.debitKey === 'interest_payable' &&
    (periodic ? entry.component === 'net' && entry.creditKey === 'bank_account'
      : entry.component === 'interest' && entry.creditKey === 'matured_payable'));
  if (!row.taxDeducted.eq(tax?.amount ?? '0') || !row.netInterest.eq(net?.amount ?? '0')) return null;
  if (await tx.nidhiTaxEventLedger.count({ where: {
    tenantId: row.tenantId, appType: row.appType, financialEventId, parentTaxableEventId: null, id: { not: row.id },
  } })) return null;

  if (periodic) {
    if (posting.kind !== 'interest_paid' || !posting.bankEvidenceId) return null;
    const attempt = await tx.nidhiPayoutAttempt.findFirst({ where: {
      ...scope, financialEventId, bankLineId: posting.bankEvidenceId, status: 'SETTLED', splitSettlementEventId: null, reversalEventId: null,
      obligation: { ...scope, accountId: account.id, memberProfileId: row.memberProfileId, status: 'SETTLED',
        sourceType: 'DEPOSIT_PERIOD', grossAmount: row.grossInterest, taxAmount: row.taxDeducted, netAmount: row.netInterest },
    }, select: { obligationId: true } });
    if (!attempt) return null;
    return { id: posting.id, requestHash: posting.requestHash, bankLineId: posting.bankEvidenceId, payoutId: attempt.obligationId };
  }
  const settlementType = row.sourceEventType === 'MATURITY_PAYOUT' ? 'MATURITY'
    : row.sourceEventType === 'CLOSURE_PAYOUT' ? 'PREMATURE_CLOSURE' : null;
  if (!settlementType) return null;
  const settlement = await tx.nidhiDepositSettlement.findFirst({ where: {
    ...scope, accountId: account.id, liabilityEventId: posting.id, settlementType, deathClaimId: null,
    status: { in: ['PAYMENT_PENDING', 'UNCLAIMED', 'PAID', 'CLOSED'] }, taxWithheld: row.taxDeducted,
  }, select: { grossEarnedInterest: true, interestAlreadyPaid: true } });
  return settlement?.grossEarnedInterest.minus(settlement.interestAlreadyPaid).eq(row.grossInterest)
    ? { id: posting.id, requestHash: posting.requestHash } : null;
}

async function evidenceSnapshot(tx: Tx, row: TaxHistory, evidenceId: string, financialEventId: string | null) {
  const evidence = await tx.nidhiEncryptedEvidence.findFirst({ where: {
    ...scopeOf(row), id: evidenceId, subjectRef: row.id, legalHold: true, category: 'DOCUMENT',
  }, select: { encryptedContent: true, sizeBytes: true, checksumSha256: true } });
  const plaintext = evidence && decryptField(evidence.encryptedContent);
  const bytes = Buffer.from(plaintext || '', 'base64');
  if (!evidence || !plaintext || plaintext === evidence.encryptedContent || !bytes.length || bytes.length !== evidence.sizeBytes ||
      createHash('sha256').update(bytes).digest('hex') !== evidence.checksumSha256) throw new Error('NIDHI_LEGACY_TAX_EVIDENCE');
  const match = financialEventId ? await verifyLegacyTaxPosting(tx, row, financialEventId) : null;
  if (financialEventId && !match) throw new Error('NIDHI_LEGACY_TAX_POSTING_MISMATCH');
  return createHash('sha256').update(JSON.stringify([scopeOf(row), row.id, row.accountId, row.memberProfileId, row.sourceEventType,
    row.sourceEventId, row.triggerDate, row.panDigest, row.grossInterest.toFixed(2), row.taxDeducted.toFixed(2),
    row.netInterest.toFixed(2), evidenceId, evidence.checksumSha256, match])).digest('hex');
}

async function readTaxRow(tx: Tx, scope: Scope, id: string) {
  const row = await tx.nidhiTaxEventLedger.findFirst({
    where: { ...scope, id, parentTaxableEventId: null, claimSettlementId: null, financialEventId: null },
  });
  if (!row) throw new Error('NIDHI_LEGACY_TAX_NOT_FOUND');
  return row;
}

export function submitLegacyTaxReview(actor: NidhiPolicyActor, input: z.output<typeof legacyTaxProposal>) {
  const scope = scopeOf(actor);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'make');
    if (!await legacyTaxReviewEnabled(tx, scope.tenantId)) throw new Error('NIDHI_LEGACY_TAX_DISABLED');
    const row = await readTaxRow(tx, scope, input.taxEventId);
    const selected = input.postingReference ? await tx.nidhiFinancialEvent.findMany({
      where: { ...scope, subjectRef: row.accountId ?? '', sourceRef: input.postingReference, businessDate: row.triggerDate,
        reversal: { is: null } }, select: { id: true }, take: 2,
    }) : [];
    if (input.postingReference && selected.length !== 1) throw new Error('NIDHI_LEGACY_TAX_POSTING_MISMATCH');
    const financialEventId = selected[0]?.id ?? null;
    const snapshotHash = await evidenceSnapshot(tx, row, input.evidenceId, financialEventId);
    const previous = await tx.nidhiLegacyTaxReview.findFirst({ where: { ...scope, requestKey: input.requestKey } });
    if (previous) {
      if (previous.makerId !== actor.userId || previous.snapshotHash !== snapshotHash || previous.reason !== input.reason) {
        throw new Error('NIDHI_LEGACY_TAX_REPLAY_CONFLICT');
      }
      return { id: previous.id, status: previous.status };
    }
    if (await tx.nidhiLegacyTaxReview.count({ where: { ...scope, taxEventId: row.id, status: { in: ['PENDING', 'APPROVED'] } } })) {
      throw new Error('NIDHI_LEGACY_TAX_REVIEW_EXISTS');
    }
    return tx.nidhiLegacyTaxReview.create({
      data: { ...scope, taxEventId: row.id, requestKey: input.requestKey, financialEventId, evidenceId: input.evidenceId,
        snapshotHash, reason: input.reason, makerId: actor.userId }, select: { id: true, status: true },
    });
  });
}

export function decideLegacyTaxReview(actor: NidhiPolicyActor, input: z.output<typeof legacyTaxDecision>) {
  const scope = scopeOf(actor);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'check');
    if (!await legacyTaxReviewEnabled(tx, scope.tenantId)) throw new Error('NIDHI_LEGACY_TAX_DISABLED');
    const review = await tx.nidhiLegacyTaxReview.findFirst({ where: { ...scope, id: input.reviewId } });
    if (!review) throw new Error('NIDHI_LEGACY_TAX_NOT_FOUND');
    if (review.makerId === actor.userId) throw new Error('NIDHI_LEGACY_TAX_SELF_APPROVAL');
    const status = input.action === 'APPROVE' ? 'APPROVED' : 'HELD';
    if (review.status === status && review.checkerId === actor.userId && review.reviewNote === input.notes) return { id: review.id, status };
    if (review.status !== 'PENDING' || (status === 'APPROVED' && !review.financialEventId)) throw new Error('NIDHI_LEGACY_TAX_REVIEW_STATE');
    await assertCurrentNidhiLedgerMaker(tx, actor, review.makerId);
    if (status === 'APPROVED') {
      const row = await readTaxRow(tx, scope, review.taxEventId);
      if (row.eventStatus !== 'BOOKED' || await tx.nidhiTaxAdjustment.count({
        where: { ...scope, originalTaxEventId: row.id, approvedAt: { not: null } },
      }) || await evidenceSnapshot(tx, row, review.evidenceId, review.financialEventId) !== review.snapshotHash ||
          await tx.nidhiLegacyTaxReview.count({ where: {
            tenantId: scope.tenantId, appType: scope.appType, financialEventId: review.financialEventId, status: 'APPROVED',
          } })) throw new Error('NIDHI_LEGACY_TAX_REVIEW_STALE');
    }
    return tx.nidhiLegacyTaxReview.update({ where: { ...scope, id: review.id },
      data: { status, checkerId: actor.userId, reviewNote: input.notes, reviewedAt: new Date() }, select: { id: true, status: true },
    });
  });
}

export async function listLegacyTaxReviews(actor: NidhiPolicyActor, input: z.output<typeof legacyTaxList>) {
  await assertSandboxPolicyAuthority(prisma, actor, 'evaluate');
  const scope = scopeOf(actor);
  if (!await legacyTaxReviewEnabled(prisma, scope.tenantId)) return { records: [], next: null };
  const limit = 25;
  const rows = await prisma.nidhiTaxEventLedger.findMany({
    where: { ...scope, financialEventId: null, claimSettlementId: null, parentTaxableEventId: null,
      ...(input.afterId ? { id: { gt: input.afterId } } : {}) },
    orderBy: { id: 'asc' }, take: limit + 1, select: { id: true, accountId: true, memberProfileId: true, sourceEventId: true,
      triggerDate: true, grossInterest: true, taxDeducted: true, netInterest: true },
  });
  const page = rows.slice(0, limit);
  const [reviews, accounts] = await Promise.all([
    prisma.nidhiLegacyTaxReview.findMany({
      where: { ...scope, taxEventId: { in: page.map(row => row.id) } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, taxEventId: true, financialEventId: true, evidenceId: true, reason: true, status: true, reviewNote: true },
    }),
    prisma.nidhiDepositAccount.findMany({
      where: { ...scope, id: { in: page.flatMap(row => row.accountId ? [row.accountId] : []) } },
      select: { id: true, accountNumber: true },
    }),
  ]);
  const postings = await prisma.nidhiFinancialEvent.findMany({
    where: { ...scope, id: { in: reviews.flatMap(review => review.financialEventId ? [review.financialEventId] : []) } },
    select: { id: true, sourceRef: true },
  });
  return {
    records: page.map(row => ({
      id: row.id, accountNumber: accounts.find(account => account.id === row.accountId)?.accountNumber ?? null,
      reference: row.sourceEventId, date: row.triggerDate.toISOString().slice(0, 10),
      gross: row.grossInterest.toFixed(2), tax: row.taxDeducted.toFixed(2), net: row.netInterest.toFixed(2),
      reviews: reviews.filter(review => review.taxEventId === row.id).map(({ financialEventId, ...review }) => ({
        ...review, postingReference: postings.find(posting => posting.id === financialEventId)?.sourceRef ?? null,
      })),
    })),
    next: rows.length > limit ? page.at(-1)!.id : null,
  };
}
