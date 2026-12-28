import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { postNidhiSandboxEventInTx } from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingKind, NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import type { NidhiPolicyActor } from './policyStore';

type Tx = Prisma.TransactionClient;

export const PAYMENT_INTENT_OPERATIONS = [
  'REPAYMENT',
  'FORECLOSURE',
  'PENALTY_PAYMENT',
  'MIXED_PAYMENT',
] as const;
export type PaymentIntentOperation = (typeof PAYMENT_INTENT_OPERATIONS)[number];

export const PAYMENT_INTENT_CHANNELS = [
  'BANK_TRANSFER',
  'UPI',
  'CHEQUE',
  'BRANCH_CASH',
  'AGENT_CASH',
  'PORTAL_INITIATED',
] as const;
export type PaymentIntentChannel = (typeof PAYMENT_INTENT_CHANNELS)[number];

export const APPROVAL_STATES = [
  'QUOTED',
  'SUBMITTED',
  'APPROVED',
  'RETURNED',
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
] as const;
export type PaymentApprovalState = (typeof APPROVAL_STATES)[number];

export const SETTLEMENT_STATES = [
  'UNSETTLED',
  'PENDING_EVIDENCE',
  'POSTED',
  'REVERSED',
  'FAILED',
] as const;
export type PaymentSettlementState = (typeof SETTLEMENT_STATES)[number];

export const EVIDENCE_STATES = ['PENDING', 'VERIFIED', 'FAILED', 'RETURNED'] as const;
export type PaymentEvidenceState = (typeof EVIDENCE_STATES)[number];

const ALLOWED_APPROVAL_TRANSITIONS: Readonly<Record<PaymentApprovalState, readonly PaymentApprovalState[]>> = {
  QUOTED: ['SUBMITTED', 'CANCELLED', 'EXPIRED'],
  SUBMITTED: ['APPROVED', 'RETURNED', 'REJECTED', 'CANCELLED', 'EXPIRED'],
  APPROVED: ['CANCELLED', 'EXPIRED'],
  RETURNED: ['SUBMITTED', 'CANCELLED', 'EXPIRED'],
  REJECTED: [],
  CANCELLED: [],
  EXPIRED: [],
};

const ALLOWED_SETTLEMENT_TRANSITIONS: Readonly<Record<PaymentSettlementState, readonly PaymentSettlementState[]>> = {
  UNSETTLED: ['PENDING_EVIDENCE', 'POSTED', 'FAILED'],
  PENDING_EVIDENCE: ['POSTED', 'FAILED'],
  POSTED: ['REVERSED'],
  REVERSED: [],
  FAILED: [],
};

const ALLOWED_EVIDENCE_TRANSITIONS: Readonly<Record<PaymentEvidenceState, readonly PaymentEvidenceState[]>> = {
  PENDING: ['PENDING', 'VERIFIED', 'FAILED'],
  VERIFIED: ['VERIFIED', 'RETURNED'],
  FAILED: ['FAILED'],
  RETURNED: ['RETURNED'],
};

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

export const createPaymentIntentSchema = z.object({
  memberProfileId: nidhiReference,
  loanId: nidhiReference,
  operation: z.enum(PAYMENT_INTENT_OPERATIONS),
  channel: z.enum(PAYMENT_INTENT_CHANNELS),
  currency: z.string().trim().toUpperCase().regex(ISO_CURRENCY_RE).default('INR'),
  amount: nidhiMoney,
  valueDate: z.iso.date(),
  quoteHash: nidhiEvidenceHash,
  policyVersionId: nidhiReference.nullable().optional(),
  matrixHash: nidhiEvidenceHash,
  contractHash: nidhiEvidenceHash,
  lastEffectiveSequence: z.number().int().nonnegative(),
  expiresAt: z.iso.datetime(),
  idempotencyKey: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/),
  allocation: z.record(z.string(), nidhiMoney),
  evidenceKind: z.string().trim().min(1).max(32).nullable().optional(),
  evidenceRef: z.string().trim().min(1).max(191).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict();

export type CreatePaymentIntentInput = z.input<typeof createPaymentIntentSchema>;

export const registerPaymentEvidenceSchema = z.object({
  channel: z.enum(PAYMENT_INTENT_CHANNELS),
  providerRef: z.string().trim().min(1).max(191),
  direction: z.enum(['CREDIT', 'DEBIT']),
  valueDate: z.iso.date(),
  amount: nidhiMoney,
  bankAccountId: nidhiReference.nullable().optional(),
  bankLineId: nidhiReference.nullable().optional(),
  chequeInstrumentId: nidhiReference.nullable().optional(),
  webhookEventId: nidhiReference.nullable().optional(),
  state: z.enum(EVIDENCE_STATES).default('PENDING'),
}).strict();

export type RegisterPaymentEvidenceInput = z.input<typeof registerPaymentEvidenceSchema>;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonicalize((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

function sha256Canonical(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(payload))).digest('hex');
}

function toScope(actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>) {
  return { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
}

function isoDate(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
}

function parsePositiveDecimal(raw: string, code: string): Prisma.Decimal {
  const dec = new Prisma.Decimal(raw);
  if (!dec.gt(0)) throw new Error(code);
  return dec;
}

export function assertPaymentIntentTransition(input: {
  currentApproval: PaymentApprovalState;
  nextApproval?: PaymentApprovalState;
  currentSettlement: PaymentSettlementState;
  nextSettlement?: PaymentSettlementState;
  evidenceState?: PaymentEvidenceState;
  hasReversingEvent?: boolean;
}): void {
  const targetApproval = input.nextApproval ?? input.currentApproval;
  const targetSettlement = input.nextSettlement ?? input.currentSettlement;

  if (input.currentSettlement === 'POSTED' && targetApproval !== input.currentApproval) {
    throw new Error('NIDHI_PAYMENT_INTENT_STATE_CONFLICT');
  }
  if (input.currentSettlement === 'REVERSED' && (targetApproval !== input.currentApproval || targetSettlement !== 'REVERSED')) {
    throw new Error('NIDHI_PAYMENT_INTENT_STATE_CONFLICT');
  }
  if (input.nextApproval && input.nextApproval !== input.currentApproval) {
    if (!ALLOWED_APPROVAL_TRANSITIONS[input.currentApproval].includes(input.nextApproval)) {
      throw new Error(`NIDHI_PAYMENT_APPROVAL_TRANSITION_INVALID:${input.currentApproval}->${input.nextApproval}`);
    }
  }
  if (input.nextSettlement && input.nextSettlement !== input.currentSettlement) {
    if (!ALLOWED_SETTLEMENT_TRANSITIONS[input.currentSettlement].includes(input.nextSettlement)) {
      throw new Error(`NIDHI_PAYMENT_SETTLEMENT_TRANSITION_INVALID:${input.currentSettlement}->${input.nextSettlement}`);
    }
    if (input.nextSettlement === 'POSTED') {
      if (targetApproval !== 'APPROVED') {
        throw new Error('NIDHI_PAYMENT_INTENT_APPROVAL_REQUIRED');
      }
      if (input.evidenceState !== 'VERIFIED') {
        throw new Error('NIDHI_PAYMENT_EVIDENCE_NOT_VERIFIED');
      }
    }
    if (input.nextSettlement === 'REVERSED' && !input.hasReversingEvent) {
      throw new Error('NIDHI_PAYMENT_REVERSING_EVENT_REQUIRED');
    }
  }
}

export function assertEvidenceTransition(
  current: PaymentEvidenceState,
  next: PaymentEvidenceState,
): void {
  if (!ALLOWED_EVIDENCE_TRANSITIONS[current].includes(next)) {
    throw new Error(`NIDHI_PAYMENT_EVIDENCE_TRANSITION_INVALID:${current}->${next}`);
  }
}

export function computePaymentIntentRequestHash(input: {
  tenantId: string;
  appType: string;
  branchId: string;
  memberProfileId: string;
  loanId: string;
  operation: PaymentIntentOperation;
  channel: PaymentIntentChannel;
  initiatorId: string;
  currency: string;
  amount: string;
  valueDate: string;
  quoteHash: string;
  policyVersionId: string | null;
  matrixHash: string;
  contractHash: string;
  lastEffectiveSequence: number;
  allocation: Record<string, string>;
}): string {
  const normalizedAllocation = Object.fromEntries(
    Object.entries(input.allocation)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, new Prisma.Decimal(v).toFixed(2)]),
  );
  return sha256Canonical({
    v: 1,
    tenantId: input.tenantId,
    appType: input.appType,
    branchId: input.branchId,
    memberProfileId: input.memberProfileId,
    loanId: input.loanId,
    operation: input.operation,
    channel: input.channel,
    initiatorId: input.initiatorId,
    currency: input.currency.toUpperCase(),
    amount: new Prisma.Decimal(input.amount).toFixed(2),
    valueDate: input.valueDate,
    quoteHash: input.quoteHash.toLowerCase(),
    policyVersionId: input.policyVersionId ?? null,
    matrixHash: input.matrixHash.toLowerCase(),
    contractHash: input.contractHash.toLowerCase(),
    lastEffectiveSequence: input.lastEffectiveSequence,
    allocation: normalizedAllocation,
  });
}

export function computeEvidencePayloadDigest(input: {
  tenantId: string;
  appType: string;
  branchId: string;
  channel: PaymentIntentChannel;
  providerRef: string;
  direction: 'CREDIT' | 'DEBIT';
  valueDate: string;
  amount: string;
  bankAccountId: string | null;
  bankLineId: string | null;
  chequeInstrumentId: string | null;
  webhookEventId: string | null;
}): string {
  return sha256Canonical({
    v: 1,
    tenantId: input.tenantId,
    appType: input.appType,
    branchId: input.branchId,
    channel: input.channel,
    providerRef: input.providerRef.trim(),
    direction: input.direction,
    valueDate: input.valueDate,
    amount: new Prisma.Decimal(input.amount).toFixed(2),
    bankAccountId: input.bankAccountId ?? null,
    bankLineId: input.bankLineId ?? null,
    chequeInstrumentId: input.chequeInstrumentId ?? null,
    webhookEventId: input.webhookEventId ?? null,
  });
}

export function assertQuoteFreshForPosting(input: {
  intent: {
    approvalState: string;
    settlementState: string;
    evidenceState: string;
    amount: Prisma.Decimal | string;
    valueDate: Date | string;
    quoteHash: string;
    policyVersionId: string | null;
    matrixHash: string;
    contractHash: string;
    lastEffectiveSequence: number;
    expiresAt: Date | null;
  };
  expected: {
    amount: string;
    valueDate: string;
    quoteHash: string;
    policyVersionId: string | null;
    matrixHash: string;
    contractHash: string;
    lastEffectiveSequence: number;
  };
  now: Date;
}): void {
  const { intent, expected, now } = input;
  if (intent.approvalState !== 'APPROVED') {
    throw new Error('NIDHI_PAYMENT_INTENT_APPROVAL_REQUIRED');
  }
  if (intent.evidenceState !== 'VERIFIED') {
    throw new Error('NIDHI_PAYMENT_EVIDENCE_NOT_VERIFIED');
  }
  if (intent.settlementState === 'POSTED' || intent.settlementState === 'REVERSED') {
    throw new Error('NIDHI_PAYMENT_INTENT_STATE_CONFLICT');
  }
  if (intent.expiresAt && intent.expiresAt <= now) {
    throw new Error('NIDHI_PAYMENT_INTENT_EXPIRED');
  }
  const sameAmount = new Prisma.Decimal(intent.amount).eq(new Prisma.Decimal(expected.amount));
  const sameDate = isoDate(intent.valueDate) === expected.valueDate;
  const sameQuote = intent.quoteHash.toLowerCase() === expected.quoteHash.toLowerCase();
  const samePolicy = (intent.policyVersionId ?? null) === (expected.policyVersionId ?? null);
  const sameMatrix = intent.matrixHash.toLowerCase() === expected.matrixHash.toLowerCase();
  const sameContract = intent.contractHash.toLowerCase() === expected.contractHash.toLowerCase();
  const sameSeq = intent.lastEffectiveSequence === expected.lastEffectiveSequence;
  if (!sameAmount || !sameDate || !sameQuote || !samePolicy || !sameMatrix || !sameContract || !sameSeq) {
    throw new Error('NIDHI_PAYMENT_INTENT_QUOTE_STALE');
  }
}

export function assertIndependentApprover(initiatorId: string, checkerId: string): void {
  if (!initiatorId || !checkerId || initiatorId === checkerId) {
    throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  }
}

export async function createQuotedPaymentIntentInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  rawInput: CreatePaymentIntentInput,
  now = new Date(),
) {
  const parsed = createPaymentIntentSchema.parse(rawInput);
  const scope = toScope(actor);
  const amount = parsePositiveDecimal(parsed.amount, 'NIDHI_PAYMENT_INTENT_AMOUNT_INVALID');
  const allocationTotal = Object.values(parsed.allocation).reduce(
    (sum, value) => sum.plus(new Prisma.Decimal(value)),
    new Prisma.Decimal(0),
  );
  if (!allocationTotal.eq(amount)) {
    throw new Error('NIDHI_PAYMENT_INTENT_ALLOCATION_MISMATCH');
  }
  const expiresAt = new Date(parsed.expiresAt);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt <= now) {
    throw new Error('NIDHI_PAYMENT_INTENT_EXPIRED');
  }

  const member = await tx.nidhiMemberProfile.findFirst({
    where: { id: parsed.memberProfileId, ...scope },
    select: { id: true, customerId: true },
  });
  if (!member) throw new Error('NIDHI_MEMBER_NOT_FOUND');

  const loan = await tx.loan.findFirst({
    where: { id: parsed.loanId, ...scope, customerId: member.customerId, deletedAt: null },
    select: { id: true },
  });
  if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');

  const requestHash = computePaymentIntentRequestHash({
    ...scope,
    memberProfileId: parsed.memberProfileId,
    loanId: parsed.loanId,
    operation: parsed.operation,
    channel: parsed.channel,
    initiatorId: actor.userId,
    currency: parsed.currency,
    amount: amount.toFixed(2),
    valueDate: parsed.valueDate,
    quoteHash: parsed.quoteHash,
    policyVersionId: parsed.policyVersionId ?? null,
    matrixHash: parsed.matrixHash,
    contractHash: parsed.contractHash,
    lastEffectiveSequence: parsed.lastEffectiveSequence,
    allocation: parsed.allocation,
  });

  const existing = await tx.nidhiPaymentIntent.findUnique({
    where: {
      tenantId_appType_idempotencyKey: {
        tenantId: scope.tenantId,
        appType: scope.appType,
        idempotencyKey: parsed.idempotencyKey,
      },
    },
  });
  if (existing) {
    if (existing.branchId !== scope.branchId || existing.requestHash !== requestHash) {
      throw new Error('NIDHI_PAYMENT_INTENT_IDEMPOTENCY_CONFLICT');
    }
    return { intent: existing, replayed: true };
  }

  try {
    const created = await tx.nidhiPaymentIntent.create({
      data: {
        ...scope,
        memberProfileId: parsed.memberProfileId,
        loanId: parsed.loanId,
        operation: parsed.operation,
        channel: parsed.channel,
        initiatorId: actor.userId,
        currency: parsed.currency,
        amount: amount.toFixed(2),
        valueDate: new Date(`${parsed.valueDate}T00:00:00.000Z`),
        evidenceKind: parsed.evidenceKind ?? null,
        evidenceRef: parsed.evidenceRef ?? null,
        evidenceState: 'PENDING',
        quoteHash: parsed.quoteHash.toLowerCase(),
        policyVersionId: parsed.policyVersionId ?? null,
        matrixHash: parsed.matrixHash.toLowerCase(),
        contractHash: parsed.contractHash.toLowerCase(),
        lastEffectiveSequence: parsed.lastEffectiveSequence,
        expiresAt,
        idempotencyKey: parsed.idempotencyKey,
        requestHash,
        approvalState: 'QUOTED',
        settlementState: 'UNSETTLED',
        allocationJson: parsed.allocation as Prisma.InputJsonValue,
        metadataJson: (parsed.metadata ?? {}) as Prisma.InputJsonValue,
      },
    });
    return { intent: created, replayed: false };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const raced = await tx.nidhiPaymentIntent.findUnique({
        where: {
          tenantId_appType_idempotencyKey: {
            tenantId: scope.tenantId,
            appType: scope.appType,
            idempotencyKey: parsed.idempotencyKey,
          },
        },
      });
      if (raced && raced.branchId === scope.branchId && raced.requestHash === requestHash) {
        return { intent: raced, replayed: true };
      }
      throw new Error('NIDHI_PAYMENT_INTENT_IDEMPOTENCY_CONFLICT');
    }
    throw err;
  }
}

export async function submitPaymentIntentInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  input: { intentId: string; expectedQuoteHash: string; now?: Date },
) {
  const scope = toScope(actor);
  const now = input.now ?? new Date();
  await tx.$queryRaw`
    SELECT id FROM nidhi_payment_intents
    WHERE id = ${input.intentId} AND tenant_id = ${scope.tenantId}
      AND app_type = ${scope.appType} AND branch_id = ${scope.branchId}
    FOR UPDATE
  `;
  const intent = await tx.nidhiPaymentIntent.findFirst({
    where: { id: input.intentId, ...scope },
  });
  if (!intent) throw new Error('NIDHI_PAYMENT_INTENT_NOT_FOUND');
  if (intent.initiatorId !== actor.userId) throw new Error('NIDHI_PAYMENT_INTENT_ACTOR_MISMATCH');
  if (intent.quoteHash.toLowerCase() !== input.expectedQuoteHash.toLowerCase()) {
    throw new Error('NIDHI_PAYMENT_INTENT_QUOTE_STALE');
  }
  if (intent.expiresAt && intent.expiresAt <= now) {
    throw new Error('NIDHI_PAYMENT_INTENT_EXPIRED');
  }
  if (intent.approvalState === 'SUBMITTED') return { intent, replayed: true };
  assertPaymentIntentTransition({
    currentApproval: intent.approvalState as PaymentApprovalState,
    nextApproval: 'SUBMITTED',
    currentSettlement: intent.settlementState as PaymentSettlementState,
  });
  const updated = await tx.nidhiPaymentIntent.update({
    where: { id: intent.id },
    data: { approvalState: 'SUBMITTED' },
  });
  return { intent: updated, replayed: false };
}

export async function recordIntentApprovalDecisionInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  input: {
    intentId: string;
    action: 'APPROVE' | 'RETURN' | 'REJECT' | 'CANCEL';
    decisionId?: string;
    expectedQuoteHash: string;
    businessDate: string;
    reason?: string;
    now?: Date;
  },
) {
  const scope = toScope(actor);
  const now = input.now ?? new Date();
  await tx.$queryRaw`
    SELECT id FROM nidhi_payment_intents
    WHERE id = ${input.intentId} AND tenant_id = ${scope.tenantId}
      AND app_type = ${scope.appType} AND branch_id = ${scope.branchId}
    FOR UPDATE
  `;
  const intent = await tx.nidhiPaymentIntent.findFirst({
    where: { id: input.intentId, ...scope },
  });
  if (!intent) throw new Error('NIDHI_PAYMENT_INTENT_NOT_FOUND');
  if (intent.quoteHash.toLowerCase() !== input.expectedQuoteHash.toLowerCase()) {
    throw new Error('NIDHI_PAYMENT_INTENT_QUOTE_STALE');
  }
  if (input.action !== 'CANCEL') {
    assertIndependentApprover(intent.initiatorId, actor.userId);
  }

  const businessDayEnd = new Date(`${input.businessDate}T00:00:00.000Z`);
  if (input.action === 'APPROVE') {
    if (!input.decisionId) throw new Error('NIDHI_PAYMENT_INTENT_DECISION_REQUIRED');
    if (intent.expiresAt && (intent.expiresAt <= now || intent.expiresAt < businessDayEnd)) {
      throw new Error('NIDHI_PAYMENT_INTENT_EXPIRED');
    }
    if (intent.approvalState === 'APPROVED' && intent.decisionId === input.decisionId) {
      return { intent, replayed: true };
    }
  }

  const nextApproval: PaymentApprovalState =
    input.action === 'APPROVE' ? 'APPROVED'
      : input.action === 'RETURN' ? 'RETURNED'
        : input.action === 'REJECT' ? 'REJECTED'
          : 'CANCELLED';

  assertPaymentIntentTransition({
    currentApproval: intent.approvalState as PaymentApprovalState,
    nextApproval,
    currentSettlement: intent.settlementState as PaymentSettlementState,
  });

  const existingMeta = intent.metadataJson && typeof intent.metadataJson === 'object' && !Array.isArray(intent.metadataJson)
    ? (intent.metadataJson as Record<string, unknown>)
    : {};
  const updated = await tx.nidhiPaymentIntent.update({
    where: { id: intent.id },
    data: {
      approvalState: nextApproval,
      ...(input.action === 'APPROVE' ? { decisionId: input.decisionId } : {}),
      metadataJson: {
        ...existingMeta,
        lastApprovalAction: input.action,
        lastApprovalById: actor.userId,
        lastApprovalAt: now.toISOString(),
        ...(input.reason ? { lastApprovalReason: input.reason.slice(0, 500) } : {}),
      } as Prisma.InputJsonValue,
    },
  });
  await tx.auditLog.create({
    data: {
      tenantId: scope.tenantId,
      userId: actor.userId,
      action: `nidhi_payment_intent_${input.action.toLowerCase()}`,
      entityType: 'nidhi_payment_intent',
      entityId: updated.id,
      oldValue: intent.approvalState,
      newValue: JSON.stringify({
        approvalState: updated.approvalState,
        decisionId: updated.decisionId,
        quoteHash: updated.quoteHash,
        reason: input.reason?.slice(0, 500) ?? null,
      }),
    },
  });
  return { intent: updated, replayed: false };
}

export async function registerOrMatchPaymentEvidenceInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  rawInput: RegisterPaymentEvidenceInput,
) {
  const parsed = registerPaymentEvidenceSchema.parse(rawInput);
  const scope = toScope(actor);
  const amount = parsePositiveDecimal(parsed.amount, 'NIDHI_PAYMENT_EVIDENCE_AMOUNT_INVALID');
  const payloadDigest = computeEvidencePayloadDigest({
    ...scope,
    channel: parsed.channel,
    providerRef: parsed.providerRef,
    direction: parsed.direction,
    valueDate: parsed.valueDate,
    amount: amount.toFixed(2),
    bankAccountId: parsed.bankAccountId ?? null,
    bankLineId: parsed.bankLineId ?? null,
    chequeInstrumentId: parsed.chequeInstrumentId ?? null,
    webhookEventId: parsed.webhookEventId ?? null,
  });

  const existing = await tx.nidhiPaymentEvidence.findUnique({
    where: {
      tenantId_appType_channel_providerRef: {
        tenantId: scope.tenantId,
        appType: scope.appType,
        channel: parsed.channel,
        providerRef: parsed.providerRef,
      },
    },
  });

  if (existing) {
    if (
      existing.branchId !== scope.branchId ||
      existing.direction !== parsed.direction ||
      !existing.amount.eq(amount) ||
      isoDate(existing.valueDate) !== parsed.valueDate ||
      (parsed.bankAccountId && existing.bankAccountId && existing.bankAccountId !== parsed.bankAccountId) ||
      (parsed.bankLineId && existing.bankLineId && existing.bankLineId !== parsed.bankLineId)
    ) {
      throw new Error('NIDHI_PAYMENT_EVIDENCE_CONFLICT');
    }
    if (existing.state === parsed.state) {
      return { evidence: existing, replayed: true };
    }
    assertEvidenceTransition(existing.state as PaymentEvidenceState, parsed.state);
    const updated = await tx.nidhiPaymentEvidence.update({
      where: { id: existing.id },
      data: {
        state: parsed.state,
        bankAccountId: existing.bankAccountId ?? parsed.bankAccountId ?? null,
        bankLineId: existing.bankLineId ?? parsed.bankLineId ?? null,
        chequeInstrumentId: existing.chequeInstrumentId ?? parsed.chequeInstrumentId ?? null,
        webhookEventId: existing.webhookEventId ?? parsed.webhookEventId ?? null,
      },
    });
    return { evidence: updated, replayed: false };
  }

  try {
    const created = await tx.nidhiPaymentEvidence.create({
      data: {
        ...scope,
        channel: parsed.channel,
        providerRef: parsed.providerRef,
        direction: parsed.direction,
        valueDate: new Date(`${parsed.valueDate}T00:00:00.000Z`),
        amount: amount.toFixed(2),
        bankAccountId: parsed.bankAccountId ?? null,
        bankLineId: parsed.bankLineId ?? null,
        chequeInstrumentId: parsed.chequeInstrumentId ?? null,
        webhookEventId: parsed.webhookEventId ?? null,
        state: parsed.state,
        payloadDigest,
      },
    });
    return { evidence: created, replayed: false };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const raced = await tx.nidhiPaymentEvidence.findUnique({
        where: {
          tenantId_appType_channel_providerRef: {
            tenantId: scope.tenantId,
            appType: scope.appType,
            channel: parsed.channel,
            providerRef: parsed.providerRef,
          },
        },
      });
      if (
        raced &&
        raced.branchId === scope.branchId &&
        raced.direction === parsed.direction &&
        raced.amount.eq(amount) &&
        isoDate(raced.valueDate) === parsed.valueDate
      ) {
        return { evidence: raced, replayed: true };
      }
      throw new Error('NIDHI_PAYMENT_EVIDENCE_CONFLICT');
    }
    throw err;
  }
}

export async function claimAndPostPaymentIntentInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    intentId: string;
    paymentEvidenceId: string;
    postingKind: NidhiPostingKind;
    sourceRef: string;
    sequence: number;
    loanV2QuoteHash: string;
    settlementLineId?: string;
    expected: {
      amount: string;
      valueDate: string;
      quoteHash: string;
      policyVersionId: string | null;
      matrixHash: string;
      contractHash: string;
      lastEffectiveSequence: number;
    };
    components: Record<string, string>;
    now?: Date;
  },
) {
  const scope = toScope(actor);
  const now = input.now ?? new Date();

  const intentPreview = await tx.nidhiPaymentIntent.findFirst({
    where: { id: input.intentId, ...scope },
    select: { id: true, loanId: true },
  });
  if (!intentPreview) throw new Error('NIDHI_PAYMENT_INTENT_NOT_FOUND');

  // Deterministic lock order: secured loan -> payment intent -> payment evidence -> bank statement line.
  await tx.$queryRaw`
    SELECT id FROM nidhi_secured_loans
    WHERE tenant_id = ${scope.tenantId} AND app_type = ${scope.appType}
      AND branch_id = ${scope.branchId} AND loan_id = ${intentPreview.loanId}
    FOR UPDATE
  `;
  await tx.$queryRaw`
    SELECT id FROM nidhi_payment_intents
    WHERE id = ${input.intentId} AND tenant_id = ${scope.tenantId}
      AND app_type = ${scope.appType} AND branch_id = ${scope.branchId}
    FOR UPDATE
  `;
  await tx.$queryRaw`
    SELECT id FROM nidhi_payment_evidence
    WHERE id = ${input.paymentEvidenceId} AND tenant_id = ${scope.tenantId}
      AND app_type = ${scope.appType} AND branch_id = ${scope.branchId}
    FOR UPDATE
  `;
  if (input.settlementLineId) {
    await tx.$queryRaw`
      SELECT id FROM bank_statement_lines
      WHERE id = ${input.settlementLineId}
      FOR UPDATE
    `;
  }

  const [intent, evidence] = await Promise.all([
    tx.nidhiPaymentIntent.findFirst({ where: { id: input.intentId, ...scope } }),
    tx.nidhiPaymentEvidence.findFirst({ where: { id: input.paymentEvidenceId, ...scope } }),
  ]);
  if (!intent) throw new Error('NIDHI_PAYMENT_INTENT_NOT_FOUND');
  if (!evidence) throw new Error('NIDHI_PAYMENT_EVIDENCE_NOT_FOUND');

  // Exact idempotent replay on already-posted intent.
  if (intent.settlementState === 'POSTED' && intent.financialEventId) {
    if (
      evidence.consumedByEventId !== intent.financialEventId ||
      intent.quoteHash.toLowerCase() !== input.expected.quoteHash.toLowerCase() ||
      (input.settlementLineId && intent.bankLineId !== input.settlementLineId)
    ) {
      throw new Error('NIDHI_PAYMENT_INTENT_IDEMPOTENCY_CONFLICT');
    }
    const event = await tx.nidhiFinancialEvent.findFirstOrThrow({
      where: { id: intent.financialEventId, ...scope },
    });
    return { intent, evidence, event, replayed: true };
  }

  if (!intent.decisionId) throw new Error('NIDHI_PAYMENT_INTENT_DECISION_REQUIRED');
  assertIndependentApprover(intent.initiatorId, actor.userId);

  if (evidence.state !== 'VERIFIED' || evidence.consumedByEventId !== null) {
    throw new Error('NIDHI_PAYMENT_EVIDENCE_ALREADY_CONSUMED');
  }
  if (
    evidence.direction !== 'CREDIT' ||
    !evidence.amount.eq(intent.amount) ||
    isoDate(evidence.valueDate) !== isoDate(intent.valueDate)
  ) {
    throw new Error('NIDHI_PAYMENT_EVIDENCE_CONFLICT');
  }

  assertPaymentIntentTransition({
    currentApproval: intent.approvalState as PaymentApprovalState,
    currentSettlement: intent.settlementState as PaymentSettlementState,
    nextSettlement: 'POSTED',
    evidenceState: evidence.state as PaymentEvidenceState,
  });
  assertQuoteFreshForPosting({
    intent: { ...intent, evidenceState: evidence.state },
    expected: input.expected,
    now,
  });

  // Zero provider HTTP calls inside this database transaction.
  const { event, replayed } = await postNidhiSandboxEventInTx(
    tx,
    actor,
    matrix,
    {
      sourceRef: input.sourceRef,
      sequence: input.sequence,
      businessDate: input.expected.valueDate,
      decisionId: intent.decisionId,
      settlementLineId: input.settlementLineId,
      kind: input.postingKind,
      subjectRef: intent.loanId,
      components: input.components,
      loanV2QuoteHash: input.loanV2QuoteHash,
    },
    {
      allowV2LoanOperation: true,
      paymentIntentId: intent.id,
      paymentEvidenceId: evidence.id,
    },
  );

  const [updatedIntent, updatedEvidence] = await Promise.all([
    tx.nidhiPaymentIntent.findFirstOrThrow({ where: { id: intent.id, ...scope } }),
    tx.nidhiPaymentEvidence.findFirstOrThrow({ where: { id: evidence.id, ...scope } }),
  ]);

  await tx.auditLog.create({
    data: {
      tenantId: scope.tenantId,
      userId: actor.userId,
      action: 'nidhi_payment_intent_posted',
      entityType: 'nidhi_payment_intent',
      entityId: updatedIntent.id,
      oldValue: intent.settlementState,
      newValue: JSON.stringify({
        eventId: event.id,
        evidenceId: evidence.id,
        quoteHash: intent.quoteHash,
        channel: intent.channel,
        amount: intent.amount.toFixed(2),
        replayed,
      }),
    },
  });

  return { intent: updatedIntent, evidence: updatedEvidence, event, replayed };
}

export async function releaseExpiredPaymentIntentInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  input: { intentId: string; now?: Date },
) {
  const scope = toScope(actor);
  const now = input.now ?? new Date();
  await tx.$queryRaw`
    SELECT id FROM nidhi_payment_intents
    WHERE id = ${input.intentId} AND tenant_id = ${scope.tenantId}
      AND app_type = ${scope.appType} AND branch_id = ${scope.branchId}
    FOR UPDATE
  `;
  const intent = await tx.nidhiPaymentIntent.findFirst({
    where: { id: input.intentId, ...scope },
  });
  if (!intent) throw new Error('NIDHI_PAYMENT_INTENT_NOT_FOUND');
  if (intent.settlementState === 'POSTED' || intent.settlementState === 'REVERSED') {
    throw new Error('NIDHI_PAYMENT_INTENT_CANNOT_EXPIRE_POSTED');
  }
  if (!intent.expiresAt || intent.expiresAt > now) {
    throw new Error('NIDHI_PAYMENT_INTENT_NOT_EXPIRED');
  }
  if (intent.approvalState === 'EXPIRED') {
    return { intent, releasedReservations: 0, replayed: true };
  }
  assertPaymentIntentTransition({
    currentApproval: intent.approvalState as PaymentApprovalState,
    nextApproval: 'EXPIRED',
    currentSettlement: intent.settlementState as PaymentSettlementState,
  });

  const updated = await tx.nidhiPaymentIntent.update({
    where: { id: intent.id },
    data: { approvalState: 'EXPIRED' },
  });
  const released = await tx.nidhiCashPolicyReservation.updateMany({
    where: { ...scope, intentId: intent.id, status: 'RESERVED' },
    data: { status: 'RELEASED' },
  });
  await tx.auditLog.create({
    data: {
      tenantId: scope.tenantId,
      userId: actor.userId,
      action: 'nidhi_payment_intent_expired',
      entityType: 'nidhi_payment_intent',
      entityId: updated.id,
      oldValue: intent.approvalState,
      newValue: JSON.stringify({
        approvalState: 'EXPIRED',
        expiredAt: intent.expiresAt.toISOString(),
        releasedReservations: released.count,
      }),
    },
  });
  return { intent: updated, releasedReservations: released.count, replayed: false };
}

export async function markPaymentIntentReversalInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  input: { intentId: string; reversingEventId: string },
) {
  const scope = toScope(actor);
  await tx.$queryRaw`
    SELECT id FROM nidhi_payment_intents
    WHERE id = ${input.intentId} AND tenant_id = ${scope.tenantId}
      AND app_type = ${scope.appType} AND branch_id = ${scope.branchId}
    FOR UPDATE
  `;
  const intent = await tx.nidhiPaymentIntent.findFirst({
    where: { id: input.intentId, ...scope },
  });
  if (!intent) throw new Error('NIDHI_PAYMENT_INTENT_NOT_FOUND');
  if (intent.settlementState === 'REVERSED') {
    if (intent.reversingEventId !== input.reversingEventId) {
      throw new Error('NIDHI_PAYMENT_INTENT_STATE_CONFLICT');
    }
    return { intent, replayed: true };
  }
  if (!intent.financialEventId) {
    throw new Error('NIDHI_PAYMENT_INTENT_NOT_POSTED');
  }

  const reversingEvent = await tx.nidhiFinancialEvent.findFirst({
    where: {
      id: input.reversingEventId,
      ...scope,
      reversesEventId: intent.financialEventId,
    },
    select: { id: true },
  });
  if (!reversingEvent) {
    throw new Error('NIDHI_PAYMENT_REVERSING_EVENT_REQUIRED');
  }

  assertPaymentIntentTransition({
    currentApproval: intent.approvalState as PaymentApprovalState,
    currentSettlement: intent.settlementState as PaymentSettlementState,
    nextSettlement: 'REVERSED',
    hasReversingEvent: true,
  });

  const updated = await tx.nidhiPaymentIntent.update({
    where: { id: intent.id },
    data: {
      settlementState: 'REVERSED',
      evidenceState: 'RETURNED',
      reversingEventId: reversingEvent.id,
    },
  });
  await tx.nidhiPaymentEvidence.updateMany({
    where: { ...scope, consumedByEventId: intent.financialEventId },
    data: { state: 'RETURNED' },
  });
  await tx.auditLog.create({
    data: {
      tenantId: scope.tenantId,
      userId: actor.userId,
      action: 'nidhi_payment_intent_reversed',
      entityType: 'nidhi_payment_intent',
      entityId: updated.id,
      oldValue: intent.settlementState,
      newValue: JSON.stringify({
        settlementState: 'REVERSED',
        originalEventId: intent.financialEventId,
        reversingEventId: reversingEvent.id,
      }),
    },
  });
  return { intent: updated, replayed: false };
}
