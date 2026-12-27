import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { isV2LoanReceiptKind } from '@/lib/accounting/nidhiPostingPlan';
import { formatBusinessDate } from '@/lib/businessTime';
import prisma from '@/lib/db';
import { nidhiMoney } from './approvalIntent';
import { isNidhiSandboxLedgerWriteAllowed, NIDHI_APP_TYPE } from './edition';
import { readV2LoanContract } from './loanV2Contract';
import { readV2LoanEconomics } from './loanV2Servicing';
import { activePortalMemberScope } from './memberPortalAuth';

const paymentGroup = 'nidhi_member_payments';
const paymentKeyPrefix = 'nidhi_mem_pay:';
export const MEMBER_SANDBOX_PAYMENT_FLAG = 'nidhi_member_sandbox_collection_enabled';
export const MEMBER_V2_PORTAL_CHANNEL_FLAG = 'nidhi_loan_v2_portal_channel';
export const MEMBER_PAYMENT_COLLECTION_PREFIX = 'portal-payment-';

export const memberPaymentInput = z.object({
  paymentRef: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/),
  targetRef: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
  amount: nidhiMoney,
}).strict();

const paymentRecord = memberPaymentInput.extend({
  version: z.literal(2),
  memberProfileId: z.string(),
  branchId: z.string(),
  targetId: z.string(),
  targetType: z.literal('loan'),
  requestId: z.string(),
  requestHash: z.string(),
}).strict();
type PaymentRecord = z.infer<typeof paymentRecord>;

function decodePayment(value: string) {
  try {
    const result = paymentRecord.safeParse(JSON.parse(value));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function hash(values: string[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function verifiedPayment(tenantId: string, payment: PaymentRecord) {
  return payment.requestId === MEMBER_PAYMENT_COLLECTION_PREFIX + hash([tenantId, payment.paymentRef])
    && payment.requestHash === hash([
      tenantId, NIDHI_APP_TYPE, payment.branchId, payment.memberProfileId, payment.paymentRef,
      payment.targetType, payment.targetId, payment.amount,
    ]);
}

export async function memberSandboxPaymentsEnabled(tenantId: string, db: Prisma.TransactionClient = prisma) {
  if (!isNidhiSandboxLedgerWriteAllowed()) return false;
  const setting = await db.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: MEMBER_SANDBOX_PAYMENT_FLAG } },
    select: { value: true },
  });
  return setting?.value === '1';
}

export async function initiateMemberSandboxPayment(
  tenantId: string, memberProfileId: string, input: z.input<typeof memberPaymentInput>,
) {
  const parsed = memberPaymentInput.parse(input);
  const paymentRef = parsed.paymentRef.toLowerCase();
  const amount = new Prisma.Decimal(parsed.amount);
  if (amount.lte(0)) throw new Error('NIDHI_MEMBER_PAYMENT_AMOUNT_INVALID');
  return prisma.$transaction(async (tx) => {
    if (!await memberSandboxPaymentsEnabled(tenantId, tx)) throw new Error('NIDHI_MEMBER_PAYMENT_CHANNEL_DISABLED');
    const member = await tx.nidhiMemberProfile.findFirst({
      where: { ...activePortalMemberScope(tenantId), id: memberProfileId },
      select: { customerId: true, branchId: true },
    });
    if (!member) throw new Error('NIDHI_MEMBER_PAYMENT_TARGET_NOT_FOUND');
    const scope = { tenantId, appType: NIDHI_APP_TYPE, branchId: member.branchId };
    const loans = await tx.loan.findMany({
      where: { ...scope, customerId: member.customerId, deletedAt: null, OR: [{ id: parsed.targetRef }, { loanCode: parsed.targetRef }] },
      select: { id: true, status: true, totalPayable: true, totalCollected: true },
      take: 2,
    });
    if (loans.length !== 1) throw new Error('NIDHI_MEMBER_PAYMENT_TARGET_NOT_FOUND');
    const [loan] = loans;
    const secured = await tx.nidhiSecuredLoan.findFirst({
      where: { ...scope, loanId: loan.id },
      select: {
        tenantId: true,
        appType: true,
        branchId: true,
        schemeVersionId: true,
        quoteHash: true,
        v2Contract: true,
        fundingEventId: true,
      },
    });
    const isV2Loan = Boolean(secured?.schemeVersionId);
    const targetId = loan.id;
    const targetType = 'loan';
    const canonicalAmount = amount.toFixed(2);
    const requestId = MEMBER_PAYMENT_COLLECTION_PREFIX + hash([tenantId, paymentRef]);
    const requestHash = hash([tenantId, NIDHI_APP_TYPE, member.branchId, memberProfileId, paymentRef, targetType, targetId, canonicalAmount]);
    const record: PaymentRecord = {
      version: 2, paymentRef, targetRef: parsed.targetRef, memberProfileId, branchId: member.branchId,
      targetId, targetType, amount: canonicalAmount, requestId, requestHash,
    };

    if (isV2Loan) {
      const portalFlag = await tx.appSetting.findUnique({
        where: { tenantId_key: { tenantId, key: MEMBER_V2_PORTAL_CHANNEL_FLAG } },
        select: { value: true },
      });
      if (portalFlag?.value !== '1') {
        throw new Error('NIDHI_MEMBER_V2_PAYMENT_CHANNEL_DISABLED');
      }
      if (!secured || !secured.v2Contract || !secured.fundingEventId) {
        throw new Error('NIDHI_LOAN_V2_CONTRACT_INVALID');
      }
      if (!['active', 'overdue', 'npa'].includes(loan.status)) {
        throw new Error('NIDHI_MEMBER_PAYMENT_AMOUNT_INVALID');
      }
      const businessDate = formatBusinessDate(new Date());
      const asOfDay = new Date(`${businessDate}T00:00:00.000Z`);
      const signed = readV2LoanContract(secured, secured);
      const events = await tx.nidhiFinancialEvent.findMany({
        where: {
          ...scope,
          subjectRef: loan.id,
          businessDate: { lte: asOfDay },
          reversal: { is: null },
        },
        orderBy: [{ businessDate: 'asc' }, { sequence: 'asc' }, { id: 'asc' }],
        select: { id: true, kind: true, sourceRef: true, businessDate: true, allocation: true },
      });
      const receipts = events
        .filter((e) => isV2LoanReceiptKind(e.kind))
        .map((e) => ({ id: e.id, valueDate: e.businessDate.toISOString().slice(0, 10), allocation: e.allocation }));
      const additionalTranches = events
        .filter((e) => e.kind === 'loan_funded' && e.id !== secured.fundingEventId)
        .map((e) => {
          const allocs = Array.isArray(e.allocation) ? (e.allocation as Array<{ component?: string; amount?: string }>) : [];
          const principal = allocs
            .filter((item) => item.component === 'principal' && item.amount)
            .reduce((sum, item) => sum.plus(item.amount!), new Prisma.Decimal(0));
          return { reference: e.sourceRef, valueDate: e.businessDate.toISOString().slice(0, 10), amount: principal.toFixed(2) };
        });
      const econ = await readV2LoanEconomics(
        tx,
        secured,
        loan.id,
        secured.quoteHash,
        signed,
        businessDate,
        receipts,
        additionalTranches,
      );
      if (amount.gt(econ.position.principalAndEarnedInterest)) {
        throw new Error('NIDHI_MEMBER_PAYMENT_AMOUNT_INVALID');
      }
      const v2QuoteDigest = hash([
        tenantId, NIDHI_APP_TYPE, member.branchId, memberProfileId, paymentRef, loan.id,
        secured.quoteHash, businessDate, canonicalAmount, econ.position.principalAndEarnedInterest,
      ]);
      const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
      const v2Key = `nidhi_mem_pay_v2:${paymentRef}`;
      const existingV2 = await tx.appSetting.findUnique({ where: { tenantId_key: { tenantId, key: v2Key } } });
      if (existingV2) {
        const prev = JSON.parse(existingV2.value) as { requestHash?: string; expiresAt?: string; quoteDigest?: string; businessDate?: string };
        if (prev.requestHash !== requestHash) throw new Error('NIDHI_MEMBER_PAYMENT_REPLAY_CONFLICT');
        return {
          paymentRef,
          targetRef: parsed.targetRef,
          amount: canonicalAmount,
          status: 'PENDING_V2_EVIDENCE' as const,
          generation: 'LOAN_V2' as const,
          quoteDigest: prev.quoteDigest ?? v2QuoteDigest,
          expiresAt: prev.expiresAt ?? expiresAt,
          businessDate: prev.businessDate ?? businessDate,
          receiptRef: null,
          requestId,
          replayed: true,
        };
      }
      await tx.appSetting.create({
        data: {
          tenantId,
          key: v2Key,
          group: 'nidhi_member_payments_v2',
          value: JSON.stringify({
            version: 3,
            generation: 'LOAN_V2',
            paymentRef,
            targetRef: parsed.targetRef,
            memberProfileId,
            branchId: member.branchId,
            targetId: loan.id,
            amount: canonicalAmount,
            businessDate,
            contractHash: secured.quoteHash,
            quoteDigest: v2QuoteDigest,
            expiresAt,
            requestId,
            requestHash,
          }),
        },
      });
      return {
        paymentRef,
        targetRef: parsed.targetRef,
        amount: canonicalAmount,
        status: 'PENDING_V2_EVIDENCE' as const,
        generation: 'LOAN_V2' as const,
        quoteDigest: v2QuoteDigest,
        expiresAt,
        businessDate,
        receiptRef: null,
        requestId,
        replayed: false,
      };
    }

    const key = paymentKeyPrefix + paymentRef;
    const where = { tenantId_key: { tenantId, key } };
    let existing = await tx.appSetting.findUnique({ where });
    let replayed = Boolean(existing);
    if (!existing) {
      if (!['active', 'overdue'].includes(loan.status) || amount.gt(loan.totalPayable.minus(loan.totalCollected))) {
        throw new Error('NIDHI_MEMBER_PAYMENT_AMOUNT_INVALID');
      }
      const inserted = await tx.appSetting.createMany({
        data: { tenantId, key, group: paymentGroup, value: JSON.stringify(record) },
        skipDuplicates: true,
      });
      replayed = inserted.count === 0;
      existing = await tx.appSetting.findUniqueOrThrow({ where });
    }
    const saved = existing.group === paymentGroup ? decodePayment(existing.value) : null;
    if (!saved || saved.requestHash !== requestHash || !verifiedPayment(tenantId, saved)) {
      throw new Error('NIDHI_MEMBER_PAYMENT_REPLAY_CONFLICT');
    }
    return { ...await paymentView(tx, scope, saved), replayed };
  }, { isolationLevel: 'ReadCommitted' });
}

async function paymentView(
  db: Prisma.TransactionClient, scope: { tenantId: string; appType: string; branchId: string }, payment: PaymentRecord,
) {
  const receipt = await db.nidhiCollectionReceipt.findFirst({
    where: {
      ...scope, memberProfileId: payment.memberProfileId, requestId: payment.requestId, totalAmount: payment.amount,
      paymentMode: { in: ['verified_upi', 'bank_transfer'] },
      items: { some: { targetId: payment.targetId, targetType: payment.targetType, amount: payment.amount } },
    },
    select: { receiptRef: true, status: true },
  });
  return {
    paymentRef: payment.paymentRef, targetRef: payment.targetRef, amount: payment.amount,
    status: receipt?.status === 'POSTED' ? 'SETTLED_SANDBOX' as const
      : receipt?.status === 'REVERSED' ? 'REVERSED' as const : 'PENDING_SANDBOX_COLLECTION' as const,
    receiptRef: receipt?.receiptRef ?? null,
    requestId: payment.requestId,
  };
}

export async function listMemberPortalPayments(tenantId: string, branchId: string, memberProfileId: string) {
  const rows = await prisma.appSetting.findMany({
    where: {
      tenantId,
      group: paymentGroup,
      value: { contains: JSON.stringify(memberProfileId) },
    },
    orderBy: { updatedAt: 'desc' },
  });
  const payments = rows.map((row) => decodePayment(row.value)).filter((payment): payment is PaymentRecord =>
    payment !== null && payment.memberProfileId === memberProfileId && payment.branchId === branchId && verifiedPayment(tenantId, payment),
  );
  return Promise.all(payments.map((payment) => paymentView(prisma, { tenantId, branchId, appType: NIDHI_APP_TYPE }, payment)));
}

export async function assertMemberPaymentCollectionInTx(
  db: Prisma.TransactionClient,
  scope: { tenantId: string; appType: string; branchId: string },
  input: {
    memberProfileId: string; requestId: string; upiReference: string;
    children: { targetType: string; targetId: string; amount: string }[];
  },
) {
  const portalRequest = input.requestId.toLowerCase().startsWith(MEMBER_PAYMENT_COLLECTION_PREFIX);
  const paymentRef = input.upiReference.trim().toLowerCase();
  const row = await db.appSetting.findUnique({
    where: { tenantId_key: { tenantId: scope.tenantId, key: paymentKeyPrefix + paymentRef }, group: paymentGroup },
    select: { value: true },
  });
  const record = row && decodePayment(row.value);
  if (!portalRequest && !record) return;
  if (!await memberSandboxPaymentsEnabled(scope.tenantId, db)) throw new Error('NIDHI_MEMBER_PAYMENT_CHANNEL_DISABLED');
  const [child] = input.children;
  if (!record || !verifiedPayment(scope.tenantId, record) || scope.appType !== NIDHI_APP_TYPE ||
    record.branchId !== scope.branchId || record.memberProfileId !== input.memberProfileId ||
    record.requestId !== input.requestId || record.paymentRef !== paymentRef || input.children.length !== 1 ||
    record.targetId !== child.targetId || record.targetType !== child.targetType ||
    !new Prisma.Decimal(child.amount).eq(record.amount)) {
    throw new Error('NIDHI_MEMBER_PAYMENT_REPLAY_CONFLICT');
  }
}
