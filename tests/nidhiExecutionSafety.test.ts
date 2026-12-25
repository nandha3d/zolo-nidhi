import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import {
  assertExecutionModeImmutable,
  assertOperationExecutionReady,
  assertSandboxOnlyFeatureAllowed,
  evaluateProductionReadinessReport,
  resolveFinancialExecutionContext,
} from '../lib/nidhi/execution/router';
import { advanceDateBySpec } from '../lib/nidhi/execution/businessClock';
import {
  assertExecutionIntentReplayMatches,
  computeExecutionRequestFingerprint,
  createSandboxWebhookVerifier,
  redactSensitiveExecutionPayload,
  validateExecutionIntentInput,
} from '../lib/nidhi/execution/adapters';

const BASE_SBX_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  NIDHI_ENVIRONMENT: 'sandbox',
  NIDHI_PRODUCTION_FINANCIAL_EXECUTION: 'false',
  NIDHI_SANDBOX_WEBHOOK_SECRET: 'test-sbx-secret-key-only',
  DATABASE_URL: 'mysql://root:root@127.0.0.1:3307/nidhi_sandbox_unit',
};

const VALID_PROD_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  NIDHI_ENVIRONMENT: 'production',
  NIDHI_PRODUCTION_FINANCIAL_EXECUTION: 'true',
  NIDHI_RELEASE_APPROVED: 'true',
  NIDHI_RELEASE_AUTHORIZATION_TOKEN: 'REL-AUTH-2026-SIG',
  NIDHI_LIVE_PAYMENT_GATEWAY_KEY: 'live_gw_key_placeholder',
  NIDHI_LIVE_BANK_ADAPTER_SECRET: 'live_bank_sec_placeholder',
  NIDHI_LIVE_WEBHOOK_SIGNING_SECRET: 'live_wh_sec_placeholder',
  NIDHI_SANDBOX_WEBHOOK_SECRET: 'test-sbx-secret-key-only',
  DATABASE_URL: 'mysql://user:pass@127.0.0.1:3307/nidhi_prod_unit',
};

test('§19 Safety 1: Sandbox mode with production credentials -> Execution blocked', () => {
  assert.throws(
    () =>
      resolveFinancialExecutionContext({
        env: { ...BASE_SBX_ENV, NIDHI_LIVE_PAYMENT_GATEWAY_KEY: 'live-key' },
      }),
    /NIDHI_SANDBOX_PROD_CREDENTIAL_BLOCKED/,
  );
  assert.throws(
    () =>
      resolveFinancialExecutionContext({
        env: { ...BASE_SBX_ENV, DATABASE_URL: 'mysql://u:p@host:3307/nidhi_prod' },
      }),
    /NIDHI_SANDBOX_PROD_CREDENTIAL_BLOCKED/,
  );
});

test('§19 Safety 2: Production mode with sandbox adapter -> Execution blocked', () => {
  assert.throws(
    () =>
      resolveFinancialExecutionContext({
        env: VALID_PROD_ENV,
        preferredAdapterMode: 'SANDBOX',
      }),
    /NIDHI_PROD_SANDBOX_ADAPTER_BLOCKED/,
  );
});

test('§19 Safety 3: Production flag enabled without release authorization -> Execution blocked', () => {
  assert.throws(
    () =>
      resolveFinancialExecutionContext({
        env: {
          ...VALID_PROD_ENV,
          NIDHI_RELEASE_APPROVED: 'false',
          NIDHI_RELEASE_AUTHORIZATION_TOKEN: '',
        },
      }),
    /NIDHI_PROD_RELEASE_NOT_AUTHORIZED/,
  );
});

test('§19 Safety 4: Production mode with missing provider configuration -> Execution blocked', () => {
  assert.throws(
    () =>
      resolveFinancialExecutionContext({
        env: { ...VALID_PROD_ENV, NIDHI_LIVE_PAYMENT_GATEWAY_KEY: '' },
      }),
    /NIDHI_PROD_PROVIDER_CONFIG_MISSING/,
  );
});

test('§19 Safety 5 & 6: Sandbox callback or replay in production -> Rejected & execution mode immutable', () => {
  assert.throws(
    () => assertExecutionModeImmutable('SANDBOX', 'PRODUCTION'),
    /NIDHI_EXECUTION_MODE_MISMATCH/,
  );
  const report = evaluateProductionReadinessReport({ env: { ...VALID_PROD_ENV, NIDHI_PRODUCTION_FINANCIAL_EXECUTION: 'false' } });
  assert.equal(report.status, 'NO-GO');
  assert.equal(report.authorized, false);
});

test('§19 Safety 7: Business clock manipulation in production -> Rejected', async () => {
  const prodBundle = resolveFinancialExecutionContext({ env: VALID_PROD_ENV });
  assert.equal(prodBundle.businessClock.isMutationAllowed(), false);
  await assert.rejects(
    () =>
      prodBundle.businessClock.advanceBusinessDate(
        { userId: 'u1', tenantId: 't1', appType: 'microlending', branchId: 'b1' },
        { preset: 'DAY', reason: 'test' },
      ),
    /NIDHI_CLOCK_MANIPULATION_BLOCKED_IN_PROD/,
  );
});

test('§19 Safety 8: Scenario Studio accessed in production -> Rejected', () => {
  assert.throws(
    () => assertSandboxOnlyFeatureAllowed(VALID_PROD_ENV),
    /NIDHI_SANDBOX_ONLY_BLOCKED_IN_PRODUCTION/,
  );
});

test('§19 Safety 9: Production payment and bank adapters fail closed with no sandbox fallback', async () => {
  const prodBundle = resolveFinancialExecutionContext({ env: VALID_PROD_ENV });
  const actor = { userId: 'u1', tenantId: 't1', appType: 'microlending', branchId: 'b1', role: 'admin' };
  assert.equal(prodBundle.executionMode, 'PRODUCTION');
  await assert.rejects(
    () =>
      prodBundle.paymentGateway.initiateIntent(
        actor,
        {
          idempotencyKey: 'k1',
          productKind: 'FD',
          operationType: 'DEPOSIT_FUNDING',
          accountRef: 'acct1',
          amount: '1000.00',
          businessDate: '2026-12-17',
        },
      ),
    /NIDHI_PROD_ADAPTER_UNAVAILABLE:PAYMENT_GATEWAY/,
  );

  assert.equal(prodBundle.paymentGateway.adapterKind, 'PRODUCTION');
  assert.equal(prodBundle.bankSettlement.adapterKind, 'PRODUCTION');
  await assert.rejects(
    () => prodBundle.paymentGateway.queryIntentStatus(actor, 'provider-ref'),
    /NIDHI_PROD_ADAPTER_UNAVAILABLE:PAYMENT_GATEWAY/,
  );
  await assert.rejects(
    () => prodBundle.bankSettlement.verifyUniqueSettlementConsumption(actor, 'settlement-ref', 'acct1'),
    /NIDHI_PROD_ADAPTER_UNAVAILABLE:BANK_SETTLEMENT/,
  );
  await assert.rejects(
    () => prodBundle.bankSettlement.recordSyntheticBankLine(actor, {
      direction: 'INCOMING',
      accountRef: 'acct1',
      amount: '1000.00',
      businessDate: '2026-12-17',
      settlementRef: 'settlement-ref',
      bankTxnId: 'synthetic-transaction',
      status: 'CONFIRMED',
    }),
    /NIDHI_PROD_ADAPTER_UNAVAILABLE:BANK_SETTLEMENT/,
  );
});

test('§19 Safety 12 & 13: Execution mode changed during pending tx retains original mode + Emergency stop blocks new while permitting in-flight reconciliation', () => {
  const preserved = assertExecutionModeImmutable('SANDBOX', 'PRODUCTION', {
    allowInFlightContinuation: true,
  });
  assert.equal(preserved, 'SANDBOX');

  assert.throws(
    () =>
      resolveFinancialExecutionContext({
        env: { ...VALID_PROD_ENV, NIDHI_EMERGENCY_FINANCIAL_STOP: 'true' },
      }),
    /NIDHI_EMERGENCY_STOP_ACTIVE/,
  );

  const reconCtx = resolveFinancialExecutionContext({
    env: { ...VALID_PROD_ENV, NIDHI_EMERGENCY_FINANCIAL_STOP: 'true' },
    allowInFlightReconciliation: true,
  });
  assert.equal(reconCtx.executionMode, 'PRODUCTION');
});

test('Sandbox webhook signature verification remains enforced (never disabled) & BusinessClock calendar rules hold', () => {
  const verifier = createSandboxWebhookVerifier(BASE_SBX_ENV);
  const raw = JSON.stringify({ ok: true });
  const ts = 1797400000;
  const sig = verifier.signPayload(raw, ts);
  assert.equal(verifier.verifySignature({ rawPayload: raw, signatureHeader: sig, timestampSec: ts, nowSec: ts + 10 }).valid, true);
  assert.equal(verifier.verifySignature({ rawPayload: raw, signatureHeader: 'f'.repeat(64), timestampSec: ts, nowSec: ts + 10 }).valid, false);
  assert.equal(verifier.verifySignature({ rawPayload: raw, signatureHeader: sig, timestampSec: ts, nowSec: ts + 600 }).valid, false);

  assert.equal(advanceDateBySpec('2028-01-31', { preset: 'MONTH' }), '2028-02-29'); // leap year
  assert.equal(advanceDateBySpec('2026-01-31', { preset: 'MONTH' }), '2026-02-28'); // non-leap
  assert.equal(advanceDateBySpec('2026-05-15', { preset: 'FY_END' }), '2027-03-31'); // India FY end
  assert.equal(advanceDateBySpec('2026-05-15', { preset: 'MONTH_END' }), '2026-05-31');
  assert.throws(
    () => advanceDateBySpec('2026-05-15', { preset: 'CUSTOM', customDate: '2026-05-10' }),
    /NIDHI_CLOCK_BACKWARD_FORBIDDEN/,
  );
});

test('WP1: Readiness report fails closed on missing defects, uncertified provider, missing build acceptance & unprovisioned capabilities', () => {
  const missingData = evaluateProductionReadinessReport({
    env: VALID_PROD_ENV,
    productReady: true,
    policiesApproved: true,
    accountingConfigured: true,
    mandatoryCriteriaPassed: true,
    reconciliationReady: true,
  });
  assert.equal(missingData.status, 'NO-GO');
  assert.equal(missingData.authorized, false);
  assert.ok(missingData.missingPrerequisites.includes('critical_defects'));
  assert.ok(missingData.missingPrerequisites.includes('provider_capabilities_certified'));
  assert.ok(missingData.missingPrerequisites.includes('exact_build_accepted'));
  assert.ok(missingData.missingPrerequisites.includes('external_capabilities_verified'));
  // Satisfied prerequisites must clear blockingReason.
  assert.equal(missingData.prerequisites.find((p) => p.key === 'release_authorization')?.blockingReason, null);
  assert.equal(missingData.prerequisites.find((p) => p.key === 'provider_credentials')?.blockingReason, null);
  assert.equal(missingData.prerequisites.find((p) => p.key === 'webhook_signing')?.blockingReason, null);

  assert.throws(
    () => assertOperationExecutionReady('LOAN_DISBURSEMENT', {
      env: VALID_PROD_ENV,
      productReady: true,
      policiesApproved: true,
      accountingConfigured: true,
      mandatoryCriteriaPassed: true,
      reconciliationReady: true,
      openCriticalDefects: 0,
      providerCertified: true,
      certifiedOperations: ['DEPOSIT_FUNDING'],
      exactBuildAccepted: true,
      externalCapabilities: {
        externalCustody: 'VERIFIED',
        notification: 'EXCLUDED_BY_OWNER',
        externalEvidence: 'VERIFIED',
      },
    }),
    /NIDHI_OPERATION_NOT_AUTHORIZED:LOAN_DISBURSEMENT:provider_capabilities_certified/,
  );

  const readyMockOnly = evaluateProductionReadinessReport({
    env: VALID_PROD_ENV,
    productReady: true,
    policiesApproved: true,
    accountingConfigured: true,
    mandatoryCriteriaPassed: true,
    reconciliationReady: true,
    openCriticalDefects: 0,
    providerCertified: true,
    certifiedOperations: ['DEPOSIT_FUNDING'],
    requiredOperations: ['DEPOSIT_FUNDING'],
    exactBuildAccepted: true,
    externalCapabilities: {
      externalCustody: 'VERIFIED',
      notification: 'EXCLUDED_BY_OWNER',
      externalEvidence: 'VERIFIED',
    },
  });
  assert.equal(readyMockOnly.status, 'GO');
  assert.equal(readyMockOnly.missingPrerequisites.length, 0);
});

test('WP1: Full execution request fingerprint rejects replay conflict on any business field and redacts secrets', () => {
  const actor = { tenantId: 't1', appType: 'microlending', branchId: 'b1' };
  const baseInput = {
    idempotencyKey: 'idem-001',
    productKind: 'FD' as const,
    operationType: 'DEPOSIT_FUNDING' as const,
    accountRef: 'acct-1',
    amount: '10000.00',
    currency: 'INR',
    businessDate: '2026-12-25',
    approvalDigest: 'a'.repeat(64),
    bankAccountRef: 'bank-1',
  };
  const fp = computeExecutionRequestFingerprint(actor, 'SANDBOX', baseInput);
  const existing = {
    executionMode: 'SANDBOX',
    branchId: 'b1',
    productKind: 'FD',
    operationType: 'DEPOSIT_FUNDING',
    accountRef: 'acct-1',
    amount: new Prisma.Decimal('10000.00'),
    currency: 'INR',
    businessDate: new Date('2026-12-25T00:00:00.000Z'),
    metadataJson: { requestFingerprint: fp },
  };
  // Exact replay passes (including decimal formatting equivalence).
  assert.doesNotThrow(() => assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', { ...baseInput, amount: '10000' }));
  // Any business field mismatch rejects.
  assert.throws(() => assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', { ...baseInput, amount: '10000.01' }), /NIDHI_IDEMPOTENCY_CONFLICT/);
  assert.throws(() => assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', { ...baseInput, currency: 'USD' }), /NIDHI_IDEMPOTENCY_CONFLICT/);
  assert.throws(() => assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', { ...baseInput, businessDate: '2026-12-26' }), /NIDHI_IDEMPOTENCY_CONFLICT/);
  assert.throws(() => assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', { ...baseInput, accountRef: 'acct-2' }), /NIDHI_IDEMPOTENCY_CONFLICT/);
  assert.throws(() => assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', { ...baseInput, productKind: 'RD' }), /NIDHI_IDEMPOTENCY_CONFLICT/);
  assert.throws(() => assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', { ...baseInput, operationType: 'RD_INSTALMENT' }), /NIDHI_IDEMPOTENCY_CONFLICT/);
  assert.throws(() => assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', { ...baseInput, approvalDigest: 'b'.repeat(64) }), /NIDHI_IDEMPOTENCY_CONFLICT/);
  assert.throws(() => assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', { ...baseInput, bankAccountRef: 'bank-2' }), /NIDHI_IDEMPOTENCY_CONFLICT/);
  assert.throws(() => assertExecutionIntentReplayMatches(existing, { ...actor, branchId: 'b2' }, 'SANDBOX', baseInput), /NIDHI_IDEMPOTENCY_CONFLICT/);
  assert.throws(() => assertExecutionIntentReplayMatches(existing, actor, 'PRODUCTION', baseInput), /NIDHI_EXECUTION_MODE_MISMATCH/);

  assert.throws(() => validateExecutionIntentInput({ ...baseInput, amount: '0.00' }), /NIDHI_EXECUTION_AMOUNT_INVALID/);
  assert.throws(() => validateExecutionIntentInput({ ...baseInput, amount: '-10.00' }), /NIDHI_EXECUTION_AMOUNT_INVALID/);
  assert.throws(() => validateExecutionIntentInput({ ...baseInput, amount: '10.123' }), /NIDHI_EXECUTION_AMOUNT_INVALID/);
  assert.throws(() => validateExecutionIntentInput({ ...baseInput, currency: 'IN' }), /NIDHI_EXECUTION_CURRENCY_INVALID/);
  assert.throws(() => validateExecutionIntentInput({ ...baseInput, businessDate: '2026-02-30' }), /NIDHI_EXECUTION_DATE_INVALID/);

  const redacted = redactSensitiveExecutionPayload({
    amount: '100.00',
    apiKey: 'secret-1',
    webhookSignature: 'sig-2',
    nested: { pan: 'ABCDE1234F', aadhaar: '123456789012', ok: true },
  }) as Record<string, unknown>;
  assert.equal(redacted.amount, '100.00');
  assert.equal(redacted.apiKey, '[REDACTED]');
  assert.equal(redacted.webhookSignature, '[REDACTED]');
  assert.deepEqual(redacted.nested, { pan: '[REDACTED]', aadhaar: '[REDACTED]', ok: true });
});

test('WP1: Verified bank statement ingress is separate from synthetic banking and fails closed in both modes', async () => {
  const actor = { userId: 'u1', tenantId: 't1', appType: 'microlending', branchId: 'b1', role: 'admin' };
  const verifiedLine = {
    sourceIdentity: 'bank-feed-1',
    direction: 'INCOMING' as const,
    houseBankAccountId: 'house-bank-1',
    providerRef: 'prov-1',
    settlementRef: 'stl-1',
    utr: 'UTR000123456789',
    amount: '1000.00',
    currency: 'INR',
    valueDate: '2026-12-25',
    bookingDate: '2026-12-25',
    status: 'CONFIRMED' as const,
  };
  const prodBundle = resolveFinancialExecutionContext({ env: VALID_PROD_ENV });
  await assert.rejects(
    () => prodBundle.bankSettlement.ingestVerifiedBankStatementLine(actor, verifiedLine),
    /NIDHI_PROD_ADAPTER_UNAVAILABLE:VERIFIED_BANK_INGRESS/,
  );
  const sbxBundle = resolveFinancialExecutionContext({ env: BASE_SBX_ENV });
  await assert.rejects(
    () => sbxBundle.bankSettlement.ingestVerifiedBankStatementLine(actor, verifiedLine),
    /NIDHI_SANDBOX_USE_SYNTHETIC_BANK_LINE/,
  );
});
