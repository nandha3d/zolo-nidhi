import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { nidhiMoney, nidhiReference } from '../approvalIntent';

const ChannelDecimal = Prisma.Decimal.clone({ precision: 34 });

export const channelStateSchema = z.enum([
  'AUTHORIZED',
  'SUBMITTED',
  'PENDING',
  'CONFIRMED',
  'FAILED',
  'UNKNOWN',
  'RECONCILED',
  'RETURNED',
]);
export type ChannelPayoutState = z.infer<typeof channelStateSchema>;

export const paymentChannelSchema = z.enum([
  'BANK_TRANSFER',
  'UPI',
  'CHEQUE',
  'CASH',
]);
export type PaymentChannel = z.infer<typeof paymentChannelSchema>;

export const channelOperationSchema = z.enum([
  'LOAN_FUNDING',
  'LOAN_TRANCHE',
  'LOAN_REPAYMENT',
  'LOAN_FORECLOSURE',
  'FD_OPENING',
  'SHARES_SUBSCRIPTION',
  'RD_INSTALMENT',
  'SAVINGS_DEPOSIT',
  'FD_PAYOUT',
  'SAVINGS_WITHDRAWAL',
]);
export type ChannelOperation = z.infer<typeof channelOperationSchema>;

export const evidenceSourceSchema = z.enum([
  'MANUAL_STATEMENT',
  'GATEWAY_WEBHOOK',
  'PORTAL_SUBMISSION',
]);
export type EvidenceSource = z.infer<typeof evidenceSourceSchema>;

export const CHANNEL_STATE_TRANSITIONS: Readonly<Record<ChannelPayoutState, readonly ChannelPayoutState[]>> = {
  AUTHORIZED: ['SUBMITTED', 'FAILED'],
  SUBMITTED: ['PENDING', 'CONFIRMED', 'FAILED', 'UNKNOWN'],
  PENDING: ['CONFIRMED', 'FAILED', 'UNKNOWN'],
  UNKNOWN: ['PENDING', 'CONFIRMED', 'FAILED', 'RETURNED'],
  CONFIRMED: ['RECONCILED', 'RETURNED'],
  RECONCILED: ['RETURNED'],
  FAILED: [],
  RETURNED: [],
};

export function canTransitionChannelState(from: ChannelPayoutState, to: ChannelPayoutState): boolean {
  if (from === to) return true;
  return CHANNEL_STATE_TRANSITIONS[from].includes(to);
}

export function assertChannelStateTransition(from: ChannelPayoutState, to: ChannelPayoutState): void {
  if (!canTransitionChannelState(from, to)) {
    throw new Error(`NIDHI_CHANNEL_INVALID_TRANSITION:${from}->${to}`);
  }
}

export const channelEligibilityMatrix: Readonly<Record<ChannelOperation, Readonly<Record<PaymentChannel, 'ALLOWED' | 'DEFERRED' | 'BLOCKED'>>>> = {
  LOAN_FUNDING: { BANK_TRANSFER: 'ALLOWED', UPI: 'DEFERRED', CHEQUE: 'DEFERRED', CASH: 'BLOCKED' },
  LOAN_TRANCHE: { BANK_TRANSFER: 'ALLOWED', UPI: 'DEFERRED', CHEQUE: 'DEFERRED', CASH: 'BLOCKED' },
  LOAN_REPAYMENT: { BANK_TRANSFER: 'ALLOWED', UPI: 'ALLOWED', CHEQUE: 'ALLOWED', CASH: 'ALLOWED' },
  LOAN_FORECLOSURE: { BANK_TRANSFER: 'ALLOWED', UPI: 'ALLOWED', CHEQUE: 'ALLOWED', CASH: 'ALLOWED' },
  FD_OPENING: { BANK_TRANSFER: 'ALLOWED', UPI: 'ALLOWED', CHEQUE: 'ALLOWED', CASH: 'BLOCKED' },
  SHARES_SUBSCRIPTION: { BANK_TRANSFER: 'ALLOWED', UPI: 'ALLOWED', CHEQUE: 'ALLOWED', CASH: 'BLOCKED' },
  RD_INSTALMENT: { BANK_TRANSFER: 'ALLOWED', UPI: 'ALLOWED', CHEQUE: 'ALLOWED', CASH: 'ALLOWED' },
  SAVINGS_DEPOSIT: { BANK_TRANSFER: 'ALLOWED', UPI: 'ALLOWED', CHEQUE: 'ALLOWED', CASH: 'ALLOWED' },
  FD_PAYOUT: { BANK_TRANSFER: 'ALLOWED', UPI: 'DEFERRED', CHEQUE: 'DEFERRED', CASH: 'BLOCKED' },
  SAVINGS_WITHDRAWAL: { BANK_TRANSFER: 'ALLOWED', UPI: 'DEFERRED', CHEQUE: 'DEFERRED', CASH: 'ALLOWED' },
};

export function evaluateChannelEligibility(input: {
  operation: ChannelOperation;
  channel: PaymentChannel;
  channelEnabled: boolean;
  policyApproved: boolean;
  hasFreshPayoffQuote?: boolean;
  explicitForeclosureCashPermission?: boolean;
  chequeCleared?: boolean;
}): { allowed: boolean; reason: string | null } {
  const matrixRule = channelEligibilityMatrix[input.operation][input.channel];
  if (matrixRule === 'BLOCKED') {
    return { allowed: false, reason: 'NIDHI_CHANNEL_OPERATION_BLOCKED' };
  }
  if (matrixRule === 'DEFERRED') {
    return { allowed: false, reason: 'NIDHI_CHANNEL_OPERATION_DEFERRED' };
  }
  if (!input.channelEnabled) {
    return { allowed: false, reason: 'NIDHI_CHANNEL_DISABLED' };
  }
  if (!input.policyApproved) {
    return { allowed: false, reason: 'NIDHI_CHANNEL_POLICY_DENIED' };
  }
  if (input.channel === 'CHEQUE' && input.chequeCleared !== true) {
    return { allowed: false, reason: 'NIDHI_CHEQUE_NOT_CLEARED' };
  }
  if (input.operation === 'LOAN_FORECLOSURE' && input.channel === 'CHEQUE' && !input.hasFreshPayoffQuote) {
    return { allowed: false, reason: 'NIDHI_FORECLOSURE_FRESH_PAYOFF_REQUIRED' };
  }
  if (
    input.operation === 'LOAN_FORECLOSURE' &&
    input.channel === 'CASH' &&
    !input.explicitForeclosureCashPermission
  ) {
    return { allowed: false, reason: 'NIDHI_FORECLOSURE_CASH_PERMISSION_REQUIRED' };
  }
  return { allowed: true, reason: null };
}

export const channelDispatchInputSchema = z.object({
  tenantId: nidhiReference,
  appType: nidhiReference,
  branchId: nidhiReference,
  idempotencyKey: nidhiReference,
  operation: channelOperationSchema,
  channel: paymentChannelSchema,
  direction: z.enum(['CREDIT', 'DEBIT']),
  accountRef: nidhiReference,
  amount: nidhiMoney,
  currency: z.string().trim().regex(/^[A-Z]{3}$/).default('INR'),
  valueDate: z.iso.date(),
  policyDecisionRef: nidhiReference,
  sanctionApproved: z.boolean(),
}).strict();
export type ChannelDispatchInput = z.input<typeof channelDispatchInputSchema>;

export const channelCallbackInputSchema = z.object({
  tenantId: nidhiReference,
  appType: nidhiReference,
  branchId: nidhiReference,
  idempotencyKey: nidhiReference,
  source: evidenceSourceSchema,
  channel: paymentChannelSchema,
  providerRef: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
  direction: z.enum(['CREDIT', 'DEBIT']),
  accountRef: nidhiReference,
  amount: nidhiMoney,
  currency: z.string().trim().regex(/^[A-Z]{3}$/).default('INR'),
  valueDate: z.iso.date(),
  reportedState: channelStateSchema,
  signatureVerified: z.boolean(),
}).strict();
export type ChannelCallbackInput = z.input<typeof channelCallbackInputSchema>;

export type ChannelDispatchRecord = {
  executionMode: 'SANDBOX';
  liveEnabled: false;
  dispatchKey: string;
  tenantId: string;
  appType: string;
  branchId: string;
  idempotencyKey: string;
  operation: ChannelOperation;
  channel: PaymentChannel;
  direction: 'CREDIT' | 'DEBIT';
  accountRef: string;
  amount: string;
  currency: string;
  valueDate: string;
  requestHash: string;
  policyDecisionRef: string;
  sanctionApproved: boolean;
  state: ChannelPayoutState;
  providerRef: string | null;
  sourcesSeen: EvidenceSource[];
  requiresStatusLookup: boolean;
  replayed: boolean;
};

export type SettlementFileLine = {
  providerRef: string;
  channel: PaymentChannel;
  direction: 'CREDIT' | 'DEBIT';
  accountRef: string;
  amount: string;
  currency: string;
  valueDate: string;
  status: 'CONFIRMED' | 'PARTIAL' | 'RETURNED';
};

export type SettlementReconciliationResult = {
  reconciled: Array<{ idempotencyKey: string; providerRef: string; amount: string }>;
  exceptions: Array<{
    providerRef: string;
    reason: 'UNMATCHED' | 'AMOUNT_MISMATCH' | 'DIRECTION_MISMATCH' | 'ACCOUNT_MISMATCH' | 'CURRENCY_MISMATCH' | 'PARTIAL_AMOUNT' | 'AMBIGUOUS';
    amount: string;
  }>;
};

function computeDispatchHash(input: z.output<typeof channelDispatchInputSchema>): string {
  return createHash('sha256')
    .update(JSON.stringify({
      tenantId: input.tenantId,
      appType: input.appType,
      branchId: input.branchId,
      operation: input.operation,
      channel: input.channel,
      direction: input.direction,
      accountRef: input.accountRef,
      amount: new ChannelDecimal(input.amount).toFixed(2),
      currency: input.currency,
      valueDate: input.valueDate,
      policyDecisionRef: input.policyDecisionRef,
    }))
    .digest('hex');
}

function scopeIdempotencyKey(tenantId: string, appType: string, branchId: string, key: string): string {
  return `${tenantId}:${appType}:${branchId}:${key}`;
}

function dedupEvidenceKey(tenantId: string, appType: string, channel: PaymentChannel, providerRef: string): string {
  return `${tenantId}:${appType}:${channel}:${providerRef.toUpperCase()}`;
}

/**
 * Isolated synthetic payment-channel contract provider for Phase 5.1 & 5.6 tests.
 * Never performs live HTTP calls or reads production provider credentials.
 */
export function createSyntheticChannelProvider(options?: {
  simulatedOutcome?: (input: z.output<typeof channelDispatchInputSchema>) => ChannelPayoutState;
  statusLookupOutcome?: (record: ChannelDispatchRecord) => { state: ChannelPayoutState; providerRef?: string };
}) {
  const records = new Map<string, ChannelDispatchRecord>();
  const evidenceOwner = new Map<string, { dispatchKey: string; payloadDigest: string }>();

  function dispatch(raw: ChannelDispatchInput): ChannelDispatchRecord {
    const parsed = channelDispatchInputSchema.parse(raw);
    const key = scopeIdempotencyKey(parsed.tenantId, parsed.appType, parsed.branchId, parsed.idempotencyKey);
    const requestHash = computeDispatchHash(parsed);
    const amount = new ChannelDecimal(parsed.amount);
    if (amount.lte(0)) throw new Error('NIDHI_CHANNEL_AMOUNT_INVALID');
    if (!parsed.sanctionApproved) throw new Error('NIDHI_CHANNEL_AUTHORIZATION_REQUIRED');

    const existing = records.get(key);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new Error('NIDHI_IDEMPOTENCY_CONFLICT');
      }
      if (existing.state === 'UNKNOWN') {
        throw new Error('NIDHI_CHANNEL_UNKNOWN_REQUIRES_LOOKUP');
      }
      return { ...existing, replayed: true };
    }

    const expectedState = options?.simulatedOutcome?.(parsed) ?? 'SUBMITTED';
    assertChannelStateTransition('AUTHORIZED', expectedState === 'AUTHORIZED' ? 'AUTHORIZED' : 'SUBMITTED');
    if (expectedState !== 'AUTHORIZED' && expectedState !== 'SUBMITTED') {
      assertChannelStateTransition('SUBMITTED', expectedState);
    }

    const record: ChannelDispatchRecord = {
      executionMode: 'SANDBOX',
      liveEnabled: false,
      dispatchKey: key,
      tenantId: parsed.tenantId,
      appType: parsed.appType,
      branchId: parsed.branchId,
      idempotencyKey: parsed.idempotencyKey,
      operation: parsed.operation,
      channel: parsed.channel,
      direction: parsed.direction,
      accountRef: parsed.accountRef,
      amount: amount.toFixed(2),
      currency: parsed.currency,
      valueDate: parsed.valueDate,
      requestHash,
      policyDecisionRef: parsed.policyDecisionRef,
      sanctionApproved: parsed.sanctionApproved,
      state: expectedState,
      providerRef: null,
      sourcesSeen: [],
      requiresStatusLookup: expectedState === 'UNKNOWN',
      replayed: false,
    };
    records.set(key, record);
    return { ...record };
  }

  function lookupStatus(scope: { tenantId: string; appType: string; branchId: string; idempotencyKey: string }): ChannelDispatchRecord {
    const key = scopeIdempotencyKey(scope.tenantId, scope.appType, scope.branchId, scope.idempotencyKey);
    const existing = records.get(key);
    if (!existing) throw new Error('NIDHI_CHANNEL_DISPATCH_NOT_FOUND');
    if (!options?.statusLookupOutcome) {
      return { ...existing, replayed: true };
    }
    const lookedUp = options.statusLookupOutcome({ ...existing });
    assertChannelStateTransition(existing.state, lookedUp.state);
    existing.state = lookedUp.state;
    if (lookedUp.providerRef) {
      existing.providerRef = lookedUp.providerRef;
    }
    existing.requiresStatusLookup = lookedUp.state === 'UNKNOWN';
    return { ...existing, replayed: false };
  }

  function ingestCallback(raw: ChannelCallbackInput): {
    record: ChannelDispatchRecord;
    deduplicated: boolean;
    ignoredOutOfOrder: boolean;
  } {
    const parsed = channelCallbackInputSchema.parse(raw);
    if (!parsed.signatureVerified) {
      throw new Error('NIDHI_CHANNEL_INVALID_SIGNATURE');
    }
    const key = scopeIdempotencyKey(parsed.tenantId, parsed.appType, parsed.branchId, parsed.idempotencyKey);
    const existing = records.get(key);
    if (!existing) throw new Error('NIDHI_CHANNEL_DISPATCH_NOT_FOUND');

    if (
      existing.direction !== parsed.direction ||
      existing.accountRef !== parsed.accountRef ||
      existing.currency !== parsed.currency ||
      !new ChannelDecimal(existing.amount).eq(parsed.amount)
    ) {
      throw new Error('NIDHI_CHANNEL_EVIDENCE_MISMATCH');
    }

    const evKey = dedupEvidenceKey(parsed.tenantId, parsed.appType, parsed.channel, parsed.providerRef);
    const payloadDigest = createHash('sha256')
      .update(JSON.stringify([parsed.direction, parsed.accountRef, new ChannelDecimal(parsed.amount).toFixed(2), parsed.currency, parsed.valueDate]))
      .digest('hex');

    const prevOwner = evidenceOwner.get(evKey);
    if (prevOwner && prevOwner.dispatchKey !== key) {
      throw new Error('NIDHI_CHANNEL_EVIDENCE_ALREADY_CONSUMED');
    }
    if (prevOwner && prevOwner.payloadDigest !== payloadDigest) {
      throw new Error('NIDHI_CHANNEL_EVIDENCE_MISMATCH');
    }

    if (existing.sourcesSeen.includes(parsed.source) && existing.providerRef === parsed.providerRef && existing.state === parsed.reportedState) {
      return { record: { ...existing }, deduplicated: true, ignoredOutOfOrder: false };
    }
    if (prevOwner && existing.state === parsed.reportedState) {
      if (!existing.sourcesSeen.includes(parsed.source)) existing.sourcesSeen.push(parsed.source);
      return { record: { ...existing }, deduplicated: true, ignoredOutOfOrder: false };
    }

    // Ignore stale/out-of-order regressions (e.g., PENDING arriving after CONFIRMED/RECONCILED/RETURNED).
    if (!canTransitionChannelState(existing.state, parsed.reportedState)) {
      if (['CONFIRMED', 'RECONCILED', 'RETURNED', 'FAILED'].includes(existing.state)) {
        return { record: { ...existing }, deduplicated: Boolean(prevOwner), ignoredOutOfOrder: true };
      }
      assertChannelStateTransition(existing.state, parsed.reportedState);
    }

    evidenceOwner.set(evKey, { dispatchKey: key, payloadDigest });
    existing.state = parsed.reportedState;
    existing.providerRef = parsed.providerRef;
    existing.requiresStatusLookup = parsed.reportedState === 'UNKNOWN';
    if (!existing.sourcesSeen.includes(parsed.source)) {
      existing.sourcesSeen.push(parsed.source);
    }
    return { record: { ...existing }, deduplicated: false, ignoredOutOfOrder: false };
  }

  function reconcileSettlementFile(
    scope: { tenantId: string; appType: string; branchId: string },
    lines: SettlementFileLine[],
  ): SettlementReconciliationResult {
    const reconciled: SettlementReconciliationResult['reconciled'] = [];
    const exceptions: SettlementReconciliationResult['exceptions'] = [];
    const seenRefs = new Map<string, number>();
    for (const line of lines) {
      const k = `${line.channel}:${line.providerRef.toUpperCase()}`;
      seenRefs.set(k, (seenRefs.get(k) ?? 0) + 1);
    }

    for (const line of lines) {
      const refKey = `${line.channel}:${line.providerRef.toUpperCase()}`;
      if ((seenRefs.get(refKey) ?? 0) > 1) {
        exceptions.push({ providerRef: line.providerRef, reason: 'AMBIGUOUS', amount: line.amount });
        continue;
      }
      if (line.status === 'PARTIAL') {
        exceptions.push({ providerRef: line.providerRef, reason: 'PARTIAL_AMOUNT', amount: line.amount });
        continue;
      }
      const matches = [...records.values()].filter(
        (r) =>
          r.tenantId === scope.tenantId &&
          r.appType === scope.appType &&
          r.branchId === scope.branchId &&
          r.providerRef?.toUpperCase() === line.providerRef.toUpperCase() &&
          r.channel === line.channel,
      );
      if (matches.length === 0) {
        exceptions.push({ providerRef: line.providerRef, reason: 'UNMATCHED', amount: line.amount });
        continue;
      }
      if (matches.length > 1) {
        exceptions.push({ providerRef: line.providerRef, reason: 'AMBIGUOUS', amount: line.amount });
        continue;
      }
      const [rec] = matches;
      if (rec.currency !== line.currency) {
        exceptions.push({ providerRef: line.providerRef, reason: 'CURRENCY_MISMATCH', amount: line.amount });
        continue;
      }
      if (rec.direction !== line.direction) {
        exceptions.push({ providerRef: line.providerRef, reason: 'DIRECTION_MISMATCH', amount: line.amount });
        continue;
      }
      if (rec.accountRef !== line.accountRef) {
        exceptions.push({ providerRef: line.providerRef, reason: 'ACCOUNT_MISMATCH', amount: line.amount });
        continue;
      }
      if (!new ChannelDecimal(rec.amount).eq(line.amount)) {
        exceptions.push({ providerRef: line.providerRef, reason: 'AMOUNT_MISMATCH', amount: line.amount });
        continue;
      }
      if (line.status === 'CONFIRMED' && rec.state === 'CONFIRMED') {
        rec.state = 'RECONCILED';
      } else if (line.status === 'RETURNED' && canTransitionChannelState(rec.state, 'RETURNED')) {
        rec.state = 'RETURNED';
      }
      reconciled.push({ idempotencyKey: rec.idempotencyKey, providerRef: line.providerRef, amount: rec.amount });
    }
    return { reconciled, exceptions };
  }

  return {
    executionMode: 'SANDBOX' as const,
    liveEnabled: false as const,
    dispatch,
    lookupStatus,
    ingestCallback,
    reconcileSettlementFile,
  };
}
