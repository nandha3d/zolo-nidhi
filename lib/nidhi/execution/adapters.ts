import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { recordNidhiDemoEgressSuppressed } from '../demoEgressSink';
import { NIDHI_APP_TYPE } from '../edition';
import type { NidhiPolicyActor } from '../policyStore';
import { createProductionBusinessClock, createSandboxBusinessClock } from './businessClock';
import type {
  BankSettlementAdapter,
  BankStatementLineInput,
  ExecutionMode,
  ExternalCustodyAdapter,
  ExternalEvidenceAdapter,
  FinancialAdapterBundle,
  NotificationAdapter,
  PaymentGatewayAdapter,
  PaymentGatewayInitiateInput,
  WebhookVerificationAdapter,
} from './types';

const SENSITIVE_KEY_PATTERN = /(secret|token|signature|authorization|password|apikey|api_key|privatekey|private_key|pan|aadhaar|cvv|cardnumber|card_number)/i;
const ISO_CURRENCY_PATTERN = /^[A-Z]{3}$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const EXACT_MONEY_PATTERN = /^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/;

export function redactSensitiveExecutionPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveExecutionPayload(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : redactSensitiveExecutionPayload(v);
    }
    return out;
  }
  return value;
}

export function normalizeExecutionCurrency(currency?: string): string {
  const normalized = (currency ?? 'INR').trim().toUpperCase();
  if (!ISO_CURRENCY_PATTERN.test(normalized)) {
    throw new Error('NIDHI_EXECUTION_CURRENCY_INVALID');
  }
  return normalized;
}

export function validateExecutionIntentInput(input: PaymentGatewayInitiateInput): {
  amount: Prisma.Decimal;
  currency: string;
} {
  if (!input.idempotencyKey?.trim() || input.idempotencyKey.trim().length > 128) {
    throw new Error('NIDHI_IDEMPOTENCY_KEY_INVALID');
  }
  if (!input.accountRef?.trim()) {
    throw new Error('NIDHI_EXECUTION_ACCOUNT_REF_REQUIRED');
  }
  if (!EXACT_MONEY_PATTERN.test(String(input.amount ?? '').trim())) {
    throw new Error('NIDHI_EXECUTION_AMOUNT_INVALID');
  }
  const amount = new Prisma.Decimal(input.amount.trim());
  if (!amount.gt(0)) {
    throw new Error('NIDHI_EXECUTION_AMOUNT_INVALID');
  }
  const currency = normalizeExecutionCurrency(input.currency);
  if (!ISO_DATE_PATTERN.test(input.businessDate)) {
    throw new Error('NIDHI_EXECUTION_DATE_INVALID');
  }
  const parsedDate = new Date(`${input.businessDate}T00:00:00.000Z`);
  if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== input.businessDate) {
    throw new Error('NIDHI_EXECUTION_DATE_INVALID');
  }
  return { amount, currency };
}

export function computeExecutionRequestFingerprint(
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>,
  executionMode: ExecutionMode,
  input: PaymentGatewayInitiateInput,
): string {
  const { amount, currency } = validateExecutionIntentInput(input);
  return createHash('sha256')
    .update(JSON.stringify({
      v: 1,
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      executionMode,
      productKind: input.productKind,
      operationType: input.operationType,
      accountRef: input.accountRef.trim(),
      amount: amount.toFixed(2),
      currency,
      businessDate: input.businessDate,
      approvalDigest: input.approvalDigest?.trim() ?? null,
      bankAccountRef: input.bankAccountRef?.trim() ?? null,
    }))
    .digest('hex');
}

export function assertExecutionIntentReplayMatches(
  existing: {
    executionMode: string;
    branchId: string;
    productKind: string;
    operationType: string;
    accountRef: string;
    amount: Prisma.Decimal;
    currency: string;
    businessDate: Date;
    metadataJson?: Prisma.JsonValue | null;
  },
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>,
  executionMode: ExecutionMode,
  input: PaymentGatewayInitiateInput,
): void {
  const { amount, currency } = validateExecutionIntentInput(input);
  const existingMode = existing.executionMode === 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX';
  if (existingMode !== executionMode) {
    throw new Error('NIDHI_EXECUTION_MODE_MISMATCH');
  }
  const existingDate = existing.businessDate.toISOString().slice(0, 10);
  if (
    existing.branchId !== actor.branchId ||
    existing.productKind !== input.productKind ||
    existing.operationType !== input.operationType ||
    existing.accountRef !== input.accountRef.trim() ||
    !new Prisma.Decimal(existing.amount).eq(amount) ||
    existing.currency.toUpperCase() !== currency ||
    existingDate !== input.businessDate
  ) {
    throw new Error('NIDHI_IDEMPOTENCY_CONFLICT');
  }
  const meta = existing.metadataJson && typeof existing.metadataJson === 'object' && !Array.isArray(existing.metadataJson)
    ? (existing.metadataJson as Record<string, unknown>)
    : null;
  if (typeof meta?.requestFingerprint === 'string') {
    const expectedFingerprint = computeExecutionRequestFingerprint(actor, executionMode, input);
    if (meta.requestFingerprint !== expectedFingerprint) {
      throw new Error('NIDHI_IDEMPOTENCY_CONFLICT');
    }
  }
}

function deterministicRef(prefix: string, seed: string, idempotencyKey: string): string {
  const digest = createHash('sha256')
    .update(`${seed}:${idempotencyKey}`)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
  return `${prefix}-${digest}`;
}

export function createSandboxWebhookVerifier(
  env: NodeJS.ProcessEnv = process.env,
): WebhookVerificationAdapter {
  const secret = env.NIDHI_SANDBOX_WEBHOOK_SECRET?.trim() || 'nidhi_sandbox_hmac_secret_v1';
  return {
    adapterKind: 'SANDBOX',
    signPayload(rawPayload: string, timestampSec: number): string {
      return createHmac('sha256', secret)
        .update(`${timestampSec}.${rawPayload}`)
        .digest('hex');
    },
    verifySignature({ rawPayload, signatureHeader, timestampSec, nowSec, maxAgeSec = 300 }) {
      const now = nowSec ?? Math.floor(Date.now() / 1000);
      if (!Number.isFinite(timestampSec) || Math.abs(now - timestampSec) > maxAgeSec) {
        return { valid: false, reason: 'NIDHI_WEBHOOK_EXPIRED' };
      }
      if (!signatureHeader || !/^[a-f0-9]{64}$/i.test(signatureHeader.trim())) {
        return { valid: false, reason: 'NIDHI_WEBHOOK_INVALID_SIGNATURE' };
      }
      const expectedHex = createHmac('sha256', secret)
        .update(`${timestampSec}.${rawPayload}`)
        .digest('hex');
      const a = Buffer.from(expectedHex, 'hex');
      const b = Buffer.from(signatureHeader.trim().toLowerCase(), 'hex');
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        return { valid: false, reason: 'NIDHI_WEBHOOK_INVALID_SIGNATURE' };
      }
      return { valid: true };
    },
  };
}

function createSandboxPaymentGateway(): PaymentGatewayAdapter {
  return {
    adapterKind: 'SANDBOX',
    providerName: 'NIDHI_VIRTUAL_GATEWAY_SBX',
    async initiateIntent(
      actor: NidhiPolicyActor,
      input: PaymentGatewayInitiateInput,
      tx?: Prisma.TransactionClient,
    ) {
      const db = tx ?? prisma;
      const { amount, currency } = validateExecutionIntentInput(input);
      const requestFingerprint = computeExecutionRequestFingerprint(actor, 'SANDBOX', input);
      const existing = await db.nidhiExecutionIntent.findUnique({
        where: {
          tenantId_appType_idempotencyKey: {
            tenantId: actor.tenantId,
            appType: NIDHI_APP_TYPE,
            idempotencyKey: input.idempotencyKey,
          },
        },
      });
      if (existing) {
        assertExecutionIntentReplayMatches(existing, actor, 'SANDBOX', input);
        return {
          intentId: existing.id,
          executionMode: 'SANDBOX',
          providerName: existing.providerName,
          providerIntentRef: existing.providerIntentRef,
          settlementRef: existing.settlementRef,
          status: existing.status,
          idempotentReplay: true,
          requiresReconciliation: existing.status === 'PENDING_RECONCILIATION',
          watermarked: true,
        };
      }

      const seed = input.scenarioSeed ?? 'DEFAULT-SBX-SEED';
      const outcome = input.simulatedOutcome ?? 'SUCCESS';
      if (outcome === 'INCORRECT_CURRENCY') {
        throw new Error('NIDHI_GATEWAY_CURRENCY_MISMATCH');
      }
      const providerIntentRef = deterministicRef('VPG-SBX', seed, input.idempotencyKey);
      let status = 'SUBMITTED';
      let settlementRef: string | null = null;
      let requiresReconciliation = false;

      if (outcome === 'SUCCESS') {
        status = 'CONFIRMED';
        settlementRef = deterministicRef('STL-SBX', seed, input.idempotencyKey);
      } else if (
        outcome === 'TIMEOUT' ||
        outcome === 'UNKNOWN' ||
        outcome === 'NETWORK_INTERRUPTION' ||
        outcome === 'CRASH_AFTER_CONFIRM'
      ) {
        status = 'PENDING_RECONCILIATION';
        requiresReconciliation = true;
      } else if (outcome === 'PENDING' || outcome === 'DELAYED_CONFIRMATION') {
        status = 'SUBMITTED';
      } else if (outcome === 'FAILED' || outcome === 'PROVIDER_UNAVAILABLE') {
        status = 'FAILED';
      }

      const safeMetadata = input.metadata
        ? (redactSensitiveExecutionPayload(input.metadata) as Record<string, unknown>)
        : {};
      let created;
      try {
        created = await db.nidhiExecutionIntent.create({
          data: {
            tenantId: actor.tenantId,
            appType: NIDHI_APP_TYPE,
            branchId: actor.branchId,
            idempotencyKey: input.idempotencyKey,
            executionMode: 'SANDBOX',
            productKind: input.productKind,
            operationType: input.operationType,
            accountRef: input.accountRef.trim(),
            amount: amount.toFixed(2),
            currency,
            providerName: 'NIDHI_VIRTUAL_GATEWAY_SBX',
            providerIntentRef,
            settlementRef,
            status,
            simulatedOutcome: outcome,
            scenarioSeed: seed,
            makerId: actor.userId,
            businessDate: new Date(`${input.businessDate}T00:00:00.000Z`),
            metadataJson: {
              watermarked: 'SANDBOX_SIMULATION_ONLY',
              ...safeMetadata,
              requestFingerprint,
              approvalDigest: input.approvalDigest?.trim() ?? null,
              bankAccountRef: input.bankAccountRef?.trim() ?? null,
              partialAmount: input.partialAmount ?? null,
            } as Prisma.InputJsonValue,
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          const raced = await db.nidhiExecutionIntent.findUnique({
            where: {
              tenantId_appType_idempotencyKey: {
                tenantId: actor.tenantId,
                appType: NIDHI_APP_TYPE,
                idempotencyKey: input.idempotencyKey,
              },
            },
          });
          if (raced) {
            assertExecutionIntentReplayMatches(raced, actor, 'SANDBOX', input);
            return {
              intentId: raced.id,
              executionMode: 'SANDBOX',
              providerName: raced.providerName,
              providerIntentRef: raced.providerIntentRef,
              settlementRef: raced.settlementRef,
              status: raced.status,
              idempotentReplay: true,
              requiresReconciliation: raced.status === 'PENDING_RECONCILIATION',
              watermarked: true,
            };
          }
        }
        throw error;
      }

      return {
        intentId: created.id,
        executionMode: 'SANDBOX',
        providerName: created.providerName,
        providerIntentRef: created.providerIntentRef,
        settlementRef: created.settlementRef,
        status: created.status,
        idempotentReplay: false,
        requiresReconciliation,
        watermarked: true,
      };
    },

    async queryIntentStatus(
      actor: NidhiPolicyActor,
      providerIntentRef: string,
      tx?: Prisma.TransactionClient,
    ) {
      const db = tx ?? prisma;
      const intent = await db.nidhiExecutionIntent.findFirst({
        where: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          providerIntentRef,
        },
      });
      if (!intent) throw new Error('NIDHI_EXECUTION_INTENT_NOT_FOUND');
      return {
        intentId: intent.id,
        executionMode: intent.executionMode === 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX',
        status: intent.status,
        settlementRef: intent.settlementRef,
        amount: intent.amount.toFixed(2),
      };
    },
  };
}

function createSandboxBankAdapter(): BankSettlementAdapter {
  return {
    adapterKind: 'SANDBOX',
    adapterName: 'NIDHI_VIRTUAL_BANK_SBX',
    async recordSyntheticBankLine(
      actor: NidhiPolicyActor,
      line: BankStatementLineInput,
      tx?: Prisma.TransactionClient,
    ) {
      const run = async (client: Prisma.TransactionClient | typeof prisma) => {
        let bank = await client.bankAccount.findFirst({
          where: {
            tenantId: actor.tenantId,
            appType: NIDHI_APP_TYPE,
            branchId: actor.branchId,
            isActive: true,
          },
          select: { id: true },
        });
        if (!bank) {
          const bankLedger = await client.account.findFirst({
            where: {
              tenantId: actor.tenantId,
              isActive: true,
              OR: [{ code: '1201' }, { code: '1101' }, { code: { startsWith: '12' } }, { code: { startsWith: '11' } }],
            },
            orderBy: { code: 'asc' },
            select: { id: true },
          });
          if (!bankLedger) {
            throw new Error('NIDHI_BANK_ACCOUNT_NOT_FOUND');
          }
          bank = await client.bankAccount.create({
            data: {
              tenantId: actor.tenantId,
              appType: NIDHI_APP_TYPE,
              branchId: actor.branchId,
              name: 'SANDBOX VIRTUAL CLEARING BANK',
              bankName: 'SYNTHETIC SANDBOX CLEARING BANK',
              accountNo: `SBX-BK-${actor.branchId.slice(0, 10).toUpperCase()}`,
              ifsc: 'SBIN0000001',
              ledgerAccountId: bankLedger.id,
              openingBalance: new Prisma.Decimal('0.00'),
              openingAsOf: new Date(`${line.businessDate}T00:00:00.000Z`),
              isActive: true,
            },
            select: { id: true },
          });
        }

        const fileName = `sandbox-stmt-${line.businessDate}-${line.bankTxnId}.csv`;
        const fileHash = createHash('sha256')
          .update(`${bank.id}:${fileName}:${line.settlementRef}`)
          .digest('hex');

        const existingLine = await client.bankStatementLine.findFirst({
          where: {
            statement: { bankAccountId: bank.id },
            reference: line.settlementRef,
          },
          select: { id: true, status: true },
        });
        if (existingLine && line.discrepancyKind !== 'DUPLICATE_LINE') {
          return {
            bankLineId: existingLine.id,
            watermark: 'SANDBOX_BANK_SIMULATION',
            status: existingLine.status,
          };
        }

        const amt = new Prisma.Decimal(line.amount);
        const isIncoming = line.direction === 'INCOMING';
        const stmt = await client.bankStatement.create({
          data: {
            bankAccountId: bank.id,
            fileName,
            fileFormat: 'nidhi_synthetic_csv',
            fileHash,
            statementFrom: new Date(`${line.businessDate}T00:00:00.000Z`),
            statementTo: new Date(`${line.businessDate}T00:00:00.000Z`),
            openingBalance: new Prisma.Decimal('0.00'),
            closingBalance: isIncoming ? amt : amt.neg(),
            status: 'staged',
            importedById: actor.userId,
            lines: {
              create: [
                {
                  postingDate: new Date(`${line.businessDate}T00:00:00.000Z`),
                  valueDate: new Date(`${line.businessDate}T00:00:00.000Z`),
                  description: `SANDBOX|${line.status}|${line.discrepancyKind ?? 'NONE'}|${line.accountRef}`,
                  reference: line.settlementRef,
                  debit: isIncoming ? new Prisma.Decimal('0.00') : amt,
                  credit: isIncoming ? amt : new Prisma.Decimal('0.00'),
                  status: line.status === 'CONFIRMED' ? 'unmatched' : 'held',
                },
              ],
            },
          },
          include: { lines: { select: { id: true, status: true } } },
        });
        const created = stmt.lines[0];
        return {
          bankLineId: created.id,
          watermark: 'SANDBOX_BANK_SIMULATION',
          status: created.status,
        };
      };
      return run(tx ?? prisma);
    },

    async ingestVerifiedBankStatementLine() {
      throw new Error('NIDHI_SANDBOX_USE_SYNTHETIC_BANK_LINE');
    },

    async verifyUniqueSettlementConsumption(
      actor: NidhiPolicyActor,
      settlementRef: string,
      targetAccountRef: string,
      tx?: Prisma.TransactionClient,
    ) {
      const db = tx ?? prisma;
      const existing = await db.nidhiExecutionIntent.findFirst({
        where: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          settlementRef,
          status: 'CONFIRMED',
        },
        select: { accountRef: true },
      });
      if (existing && existing.accountRef !== targetAccountRef) {
        return { valid: false, consumedByAccountRef: existing.accountRef };
      }
      return { valid: true };
    },
  };
}

function createSandboxNotificationAdapter(): NotificationAdapter {
  return {
    adapterKind: 'SANDBOX',
    async dispatchNotification(actor, input) {
      const watermarkedSubject = `[SANDBOX] ${input.subject}`;
      await recordNidhiDemoEgressSuppressed({
        tenantId: actor.tenantId,
        channel: input.channel,
        event: `${input.templateCode}:${watermarkedSubject}`,
        entityType: 'sandbox_notification',
        entityId: input.recipientRef,
        branchId: actor.branchId,
      });
      return {
        delivered: true,
        egressSink: 'nidhi_demo_egress_sink',
        watermarkedSubject,
      };
    },
  };
}

function createSandboxCustodyAdapter(): ExternalCustodyAdapter {
  return {
    adapterKind: 'SANDBOX',
    async verifyCustodySeal(input) {
      const ticket = deterministicRef('CUST-SBX', input.collateralRef, input.sealCode);
      return {
        verified: true,
        watermark: 'SANDBOX_CUSTODY_SEAL',
        custodyTicketRef: ticket,
      };
    },
  };
}

function createSandboxEvidenceAdapter(): ExternalEvidenceAdapter {
  return {
    adapterKind: 'SANDBOX',
    async stampEvidence(input) {
      return {
        stampedRef: deterministicRef('EVD-SBX', input.documentType, `${input.referenceId}:${input.sha256}`),
        watermark: 'SANDBOX_WATERMARK_DO_NOT_USE_FOR_REGULATORY_FILING',
        verified: true,
      };
    },
  };
}

export function createSandboxAdapterBundle(
  env: NodeJS.ProcessEnv = process.env,
): FinancialAdapterBundle {
  return {
    executionMode: 'SANDBOX',
    productionFinancialExecution: false,
    paymentGateway: createSandboxPaymentGateway(),
    bankSettlement: createSandboxBankAdapter(),
    webhookVerification: createSandboxWebhookVerifier(env),
    businessClock: createSandboxBusinessClock(env),
    externalCustody: createSandboxCustodyAdapter(),
    notification: createSandboxNotificationAdapter(),
    externalEvidence: createSandboxEvidenceAdapter(),
  };
}

function failClosedProdUnavailable(capability: string): never {
  throw new Error(`NIDHI_PROD_ADAPTER_UNAVAILABLE:${capability}`);
}

export function createProductionAdapterBundle(
  env: NodeJS.ProcessEnv = process.env,
): FinancialAdapterBundle {
  const liveWebhookSecret = env.NIDHI_LIVE_WEBHOOK_SIGNING_SECRET?.trim() ?? '';
  return {
    executionMode: 'PRODUCTION',
    productionFinancialExecution: true,
    paymentGateway: {
      adapterKind: 'PRODUCTION',
      providerName: 'NIDHI_LIVE_GATEWAY_UNPROVISIONED',
      async initiateIntent() {
        return failClosedProdUnavailable('PAYMENT_GATEWAY');
      },
      async queryIntentStatus() {
        return failClosedProdUnavailable('PAYMENT_GATEWAY');
      },
    },
    bankSettlement: {
      adapterKind: 'PRODUCTION',
      adapterName: 'NIDHI_LIVE_BANK_UNPROVISIONED',
      async recordSyntheticBankLine() {
        return failClosedProdUnavailable('BANK_SETTLEMENT');
      },
      async ingestVerifiedBankStatementLine() {
        return failClosedProdUnavailable('VERIFIED_BANK_INGRESS');
      },
      async verifyUniqueSettlementConsumption() {
        return failClosedProdUnavailable('BANK_SETTLEMENT');
      },
    },
    webhookVerification: {
      adapterKind: 'PRODUCTION',
      signPayload() {
        return failClosedProdUnavailable('PRODUCTION_WEBHOOK_SIGNING_EXTERNAL');
      },
      verifySignature({ rawPayload, signatureHeader, timestampSec, nowSec, maxAgeSec = 300 }) {
        if (!liveWebhookSecret) return { valid: false, reason: 'NIDHI_PROD_PROVIDER_CONFIG_MISSING' };
        const now = nowSec ?? Math.floor(Date.now() / 1000);
        if (!Number.isFinite(timestampSec) || Math.abs(now - timestampSec) > maxAgeSec) {
          return { valid: false, reason: 'NIDHI_WEBHOOK_EXPIRED' };
        }
        if (!signatureHeader || !/^[a-f0-9]{64}$/i.test(signatureHeader.trim())) {
          return { valid: false, reason: 'NIDHI_WEBHOOK_INVALID_SIGNATURE' };
        }
        const expectedHex = createHmac('sha256', liveWebhookSecret)
          .update(`${timestampSec}.${rawPayload}`)
          .digest('hex');
        const a = Buffer.from(expectedHex, 'hex');
        const b = Buffer.from(signatureHeader.trim().toLowerCase(), 'hex');
        if (a.length !== b.length || !timingSafeEqual(a, b)) {
          return { valid: false, reason: 'NIDHI_WEBHOOK_INVALID_SIGNATURE' };
        }
        return { valid: true };
      },
    },
    businessClock: createProductionBusinessClock(),
    externalCustody: {
      adapterKind: 'PRODUCTION',
      async verifyCustodySeal() {
        return failClosedProdUnavailable('EXTERNAL_CUSTODY');
      },
    },
    notification: {
      adapterKind: 'PRODUCTION',
      async dispatchNotification() {
        return failClosedProdUnavailable('NOTIFICATION');
      },
    },
    externalEvidence: {
      adapterKind: 'PRODUCTION',
      async stampEvidence() {
        return failClosedProdUnavailable('EXTERNAL_EVIDENCE');
      },
    },
  };
}
