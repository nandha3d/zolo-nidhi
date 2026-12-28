import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertEvidenceTransition,
  assertIndependentApprover,
  assertPaymentIntentTransition,
  assertQuoteFreshForPosting,
  computeEvidencePayloadDigest,
  computePaymentIntentRequestHash,
} from '../lib/nidhi/paymentIntents';

const BASE_HASH_INPUT = {
  tenantId: 'tenant-1',
  appType: 'microlending',
  branchId: 'branch-1',
  memberProfileId: 'member-1',
  loanId: 'loan-1',
  operation: 'REPAYMENT' as const,
  channel: 'UPI' as const,
  initiatorId: 'maker-1',
  currency: 'INR',
  amount: '11000.00',
  valueDate: '2026-12-27',
  quoteHash: 'a'.repeat(64),
  policyVersionId: 'pol-v1',
  matrixHash: 'b'.repeat(64),
  contractHash: 'c'.repeat(64),
  lastEffectiveSequence: 3,
  allocation: { principal: '10000.00', interest: '1000.00' },
};

test('approval and settlement states evolve independently and fail closed on invalid jumps', () => {
  // Valid approval lifecycle without touching settlement.
  assertPaymentIntentTransition({ currentApproval: 'QUOTED', nextApproval: 'SUBMITTED', currentSettlement: 'UNSETTLED' });
  assertPaymentIntentTransition({ currentApproval: 'SUBMITTED', nextApproval: 'RETURNED', currentSettlement: 'UNSETTLED' });
  assertPaymentIntentTransition({ currentApproval: 'RETURNED', nextApproval: 'SUBMITTED', currentSettlement: 'UNSETTLED' });
  assertPaymentIntentTransition({ currentApproval: 'SUBMITTED', nextApproval: 'APPROVED', currentSettlement: 'UNSETTLED' });
  assertPaymentIntentTransition({ currentApproval: 'APPROVED', currentSettlement: 'UNSETTLED', nextSettlement: 'PENDING_EVIDENCE' });

  // Posting requires BOTH APPROVED approvalState AND VERIFIED evidenceState.
  assert.throws(() => assertPaymentIntentTransition({
    currentApproval: 'SUBMITTED', currentSettlement: 'UNSETTLED', nextSettlement: 'POSTED', evidenceState: 'VERIFIED',
  }), /NIDHI_PAYMENT_INTENT_APPROVAL_REQUIRED/);
  assert.throws(() => assertPaymentIntentTransition({
    currentApproval: 'APPROVED', currentSettlement: 'PENDING_EVIDENCE', nextSettlement: 'POSTED', evidenceState: 'PENDING',
  }), /NIDHI_PAYMENT_EVIDENCE_NOT_VERIFIED/);
  assertPaymentIntentTransition({
    currentApproval: 'APPROVED', currentSettlement: 'PENDING_EVIDENCE', nextSettlement: 'POSTED', evidenceState: 'VERIFIED',
  });

  // Posted can only move to REVERSED with compensating event link; approval is frozen.
  assert.throws(() => assertPaymentIntentTransition({
    currentApproval: 'APPROVED', nextApproval: 'CANCELLED', currentSettlement: 'POSTED',
  }), /NIDHI_PAYMENT_INTENT_STATE_CONFLICT/);
  assert.throws(() => assertPaymentIntentTransition({
    currentApproval: 'APPROVED', currentSettlement: 'POSTED', nextSettlement: 'REVERSED', hasReversingEvent: false,
  }), /NIDHI_PAYMENT_REVERSING_EVENT_REQUIRED/);
  assertPaymentIntentTransition({
    currentApproval: 'APPROVED', currentSettlement: 'POSTED', nextSettlement: 'REVERSED', hasReversingEvent: true,
  });

  // Reversed and rejected/expired are terminal.
  assert.throws(() => assertPaymentIntentTransition({
    currentApproval: 'APPROVED', currentSettlement: 'REVERSED', nextSettlement: 'POSTED', evidenceState: 'VERIFIED',
  }), /NIDHI_PAYMENT_INTENT_STATE_CONFLICT/);
  assert.throws(() => assertPaymentIntentTransition({
    currentApproval: 'REJECTED', nextApproval: 'APPROVED', currentSettlement: 'UNSETTLED',
  }), /NIDHI_PAYMENT_APPROVAL_TRANSITION_INVALID/);
  assert.throws(() => assertPaymentIntentTransition({
    currentApproval: 'EXPIRED', nextApproval: 'SUBMITTED', currentSettlement: 'UNSETTLED',
  }), /NIDHI_PAYMENT_APPROVAL_TRANSITION_INVALID/);
});

test('evidence state transitions prevent resurrecting failed or returned evidence', () => {
  assertEvidenceTransition('PENDING', 'PENDING');
  assertEvidenceTransition('PENDING', 'VERIFIED');
  assertEvidenceTransition('PENDING', 'FAILED');
  assertEvidenceTransition('VERIFIED', 'RETURNED');
  assert.throws(() => assertEvidenceTransition('FAILED', 'VERIFIED'), /NIDHI_PAYMENT_EVIDENCE_TRANSITION_INVALID/);
  assert.throws(() => assertEvidenceTransition('RETURNED', 'VERIFIED'), /NIDHI_PAYMENT_EVIDENCE_TRANSITION_INVALID/);
  assert.throws(() => assertEvidenceTransition('VERIFIED', 'PENDING'), /NIDHI_PAYMENT_EVIDENCE_TRANSITION_INVALID/);
});

test('requestHash detects any tampered amount, date, channel, allocation, sequence, policy, or scope field', () => {
  const base = computePaymentIntentRequestHash(BASE_HASH_INPUT);
  // Allocation key ordering and decimal trailing zeros canonicalize identically.
  const reordered = computePaymentIntentRequestHash({
    ...BASE_HASH_INPUT,
    currency: 'inr',
    amount: '11000',
    allocation: { interest: '1000', principal: '10000.0' },
  });
  assert.equal(reordered, base);

  const mutations: Array<Partial<typeof BASE_HASH_INPUT>> = [
    { amount: '11000.01' },
    { valueDate: '2026-12-28' },
    { channel: 'BANK_TRANSFER' },
    { operation: 'FORECLOSURE' },
    { loanId: 'loan-2' },
    { branchId: 'branch-2' },
    { policyVersionId: 'pol-v2' },
    { matrixHash: 'd'.repeat(64) },
    { contractHash: 'e'.repeat(64) },
    { lastEffectiveSequence: 4 },
    { quoteHash: 'f'.repeat(64) },
    { allocation: { principal: '9999.99', interest: '1000.01' } },
  ];
  for (const patch of mutations) {
    assert.notEqual(computePaymentIntentRequestHash({ ...BASE_HASH_INPUT, ...patch }), base);
  }
});

test('evidence payload digest deduplicates identically and rejects cross-channel or amount drift', () => {
  const baseInput = {
    tenantId: 'tenant-1',
    appType: 'microlending',
    branchId: 'branch-1',
    channel: 'UPI' as const,
    providerRef: 'UTR123456',
    direction: 'CREDIT' as const,
    valueDate: '2026-12-27',
    amount: '11000.00',
    bankAccountId: 'bank-1',
    bankLineId: 'line-1',
    chequeInstrumentId: null,
    webhookEventId: null,
  };
  const base = computeEvidencePayloadDigest(baseInput);
  assert.equal(computeEvidencePayloadDigest({ ...baseInput, providerRef: '  UTR123456  ', amount: '11000' }), base);
  assert.notEqual(computeEvidencePayloadDigest({ ...baseInput, amount: '10999.99' }), base);
  assert.notEqual(computeEvidencePayloadDigest({ ...baseInput, direction: 'DEBIT' }), base);
  assert.notEqual(computeEvidencePayloadDigest({ ...baseInput, channel: 'BANK_TRANSFER' }), base);
  assert.notEqual(computeEvidencePayloadDigest({ ...baseInput, valueDate: '2026-12-26' }), base);
});

test('changed-quote invalidation, expiry, and self-approval denial fail closed', () => {
  const now = new Date('2026-12-27T10:00:00.000Z');
  const intent = {
    approvalState: 'APPROVED',
    settlementState: 'PENDING_EVIDENCE',
    evidenceState: 'VERIFIED',
    amount: '11000.00',
    valueDate: new Date('2026-12-27T00:00:00.000Z'),
    quoteHash: 'a'.repeat(64),
    policyVersionId: 'pol-v1',
    matrixHash: 'b'.repeat(64),
    contractHash: 'c'.repeat(64),
    lastEffectiveSequence: 3,
    expiresAt: new Date('2026-12-27T12:00:00.000Z'),
  };
  const expected = {
    amount: '11000.00',
    valueDate: '2026-12-27',
    quoteHash: 'a'.repeat(64),
    policyVersionId: 'pol-v1',
    matrixHash: 'b'.repeat(64),
    contractHash: 'c'.repeat(64),
    lastEffectiveSequence: 3,
  };

  assert.doesNotThrow(() => assertQuoteFreshForPosting({ intent, expected, now }));
  assert.throws(
    () => assertQuoteFreshForPosting({ intent: { ...intent, expiresAt: now }, expected, now }),
    /NIDHI_PAYMENT_INTENT_EXPIRED/,
  );
  for (const stale of [
    { amount: '11001.00' },
    { valueDate: '2026-12-28' },
    { quoteHash: '9'.repeat(64) },
    { policyVersionId: 'pol-v2' },
    { matrixHash: '8'.repeat(64) },
    { contractHash: '7'.repeat(64) },
    { lastEffectiveSequence: 4 },
  ]) {
    assert.throws(
      () => assertQuoteFreshForPosting({ intent, expected: { ...expected, ...stale }, now }),
      /NIDHI_PAYMENT_INTENT_QUOTE_STALE/,
    );
  }
  assert.throws(() => assertIndependentApprover('user-1', 'user-1'), /NIDHI_SELF_APPROVAL_PROHIBITED/);
  assert.doesNotThrow(() => assertIndependentApprover('user-1', 'user-2'));
});
