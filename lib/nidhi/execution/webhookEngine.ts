import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { NIDHI_APP_TYPE } from '../edition';
import { redactSensitiveExecutionPayload } from './adapters';
import { resolveFinancialExecutionContext } from './router';
import type { ExecutionMode } from './types';

export const MAX_WEBHOOK_PAYLOAD_BYTES = 65_536;

const webhookPayloadSchema = z.object({
  providerEventId: z.string().trim().min(1).max(160),
  providerIntentRef: z.string().trim().min(1).max(160),
  eventStatus: z.enum(['CONFIRMED', 'FAILED', 'PARTIAL', 'REVERSED']),
  amount: z.string().regex(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).optional(),
  accountRef: z.string().trim().min(1).max(160).optional(),
  tenantId: z.string().trim().min(1).max(128).optional(),
  branchId: z.string().trim().min(1).max(128).optional(),
  settlementRef: z.string().trim().min(1).max(160).optional(),
}).strict();

export type PaymentWebhookPayload = {
  providerEventId: string;
  providerIntentRef: string;
  eventStatus: 'CONFIRMED' | 'FAILED' | 'PARTIAL' | 'REVERSED';
  amount: string;
  currency?: string;
  accountRef?: string;
  tenantId?: string;
  branchId?: string;
  settlementRef?: string;
};

export function buildSignedSandboxWebhookRequest(
  payload: PaymentWebhookPayload,
  options?: { env?: NodeJS.ProcessEnv; timestampSec?: number; overrideSignature?: string },
) {
  const bundle = resolveFinancialExecutionContext({ env: options?.env });
  const timestampSec = options?.timestampSec ?? Math.floor(Date.now() / 1000);
  const rawPayload = JSON.stringify(payload);
  const signature =
    options?.overrideSignature ??
    bundle.webhookVerification.signPayload(rawPayload, timestampSec);
  return {
    rawPayload,
    timestampSec,
    signature,
    headers: {
      'x-nidhi-signature': signature,
      'x-nidhi-timestamp': String(timestampSec),
      'x-nidhi-execution-mode': bundle.executionMode,
    },
  };
}

export type WebhookProcessResult = {
  accepted: boolean;
  httpStatus: number;
  processingStatus: 'PROCESSED' | 'DUPLICATE_IGNORED' | 'REJECTED' | 'CONFLICT_HELD';
  intentStatus?: string;
  settlementRef?: string | null;
  reason?: string;
  eventId?: string;
  reconciledAfterDayClose?: boolean;
  valueDate?: string;
  bookingDate?: string;
};

export async function processPaymentWebhookEvent(input: {
  rawPayload: string;
  signatureHeader: string | null | undefined;
  timestampHeader: string | null | undefined;
  reportedExecutionMode?: string | null;
  nowSec?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<WebhookProcessResult> {
  const env = input.env ?? process.env;
  const runtimeIsProd = env.NIDHI_PRODUCTION_FINANCIAL_EXECUTION === 'true';

  if (runtimeIsProd && input.reportedExecutionMode === 'SANDBOX') {
    return {
      accepted: false,
      httpStatus: 403,
      processingStatus: 'REJECTED',
      reason: 'NIDHI_SANDBOX_CALLBACK_REJECTED_IN_PROD',
    };
  }

  if (Buffer.byteLength(input.rawPayload, 'utf8') > MAX_WEBHOOK_PAYLOAD_BYTES) {
    return {
      accepted: false,
      httpStatus: 413,
      processingStatus: 'REJECTED',
      reason: 'NIDHI_WEBHOOK_PAYLOAD_TOO_LARGE',
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(input.rawPayload);
  } catch {
    return {
      accepted: false,
      httpStatus: 400,
      processingStatus: 'REJECTED',
      reason: 'NIDHI_WEBHOOK_INVALID_JSON',
    };
  }

  const validated = webhookPayloadSchema.safeParse(parsedRaw);
  if (!validated.success) {
    return {
      accepted: false,
      httpStatus: 400,
      processingStatus: 'REJECTED',
      reason: 'NIDHI_WEBHOOK_MISSING_FIELDS',
    };
  }
  const parsed: PaymentWebhookPayload = {
    ...validated.data,
    currency: validated.data.currency?.toUpperCase(),
  };
  const redactedPayload = redactSensitiveExecutionPayload(parsed) as Prisma.InputJsonValue;

  const intentLookup = await prisma.nidhiExecutionIntent.findUnique({
    where: { providerIntentRef: parsed.providerIntentRef },
  });

  if (!intentLookup) {
    return {
      accepted: false,
      httpStatus: 404,
      processingStatus: 'REJECTED',
      reason: 'NIDHI_WEBHOOK_UNKNOWN_REFERENCE',
    };
  }

  const intentMode: ExecutionMode = intentLookup.executionMode === 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX';
  if (runtimeIsProd && intentMode === 'SANDBOX') {
    return {
      accepted: false,
      httpStatus: 403,
      processingStatus: 'REJECTED',
      reason: 'NIDHI_SANDBOX_TX_REPLAY_IN_PROD_BLOCKED',
    };
  }

  // Allow in-flight reconciliation callbacks under their original execution mode.
  const bundle = resolveFinancialExecutionContext({
    env,
    lockedExecutionMode: intentMode,
    allowInFlightReconciliation: true,
  });

  const timestampSec = Number(input.timestampHeader ?? '0');
  const sigCheck = bundle.webhookVerification.verifySignature({
    rawPayload: input.rawPayload,
    signatureHeader: input.signatureHeader,
    timestampSec,
    nowSec: input.nowSec,
  });

  const payloadHash = createHash('sha256').update(input.rawPayload).digest('hex');

  if (!sigCheck.valid) {
    const reason = sigCheck.reason ?? 'NIDHI_WEBHOOK_INVALID_SIGNATURE';
    const created = await prisma.nidhiPaymentWebhookEvent.upsert({
      where: {
        tenantId_appType_providerEventId: {
          tenantId: intentLookup.tenantId,
          appType: NIDHI_APP_TYPE,
          providerEventId: `${parsed.providerEventId}:bad:${payloadHash.slice(0, 8)}`,
        },
      },
      create: {
        tenantId: intentLookup.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: intentLookup.branchId,
        executionMode: intentMode,
        providerEventId: `${parsed.providerEventId}:bad:${payloadHash.slice(0, 8)}`,
        providerIntentRef: parsed.providerIntentRef,
        intentId: intentLookup.id,
        eventStatus: parsed.eventStatus,
        amount: parsed.amount,
        currency: parsed.currency ?? 'INR',
        signatureValid: false,
        payloadHash,
        payloadJson: redactedPayload,
        processingStatus: 'REJECTED',
        rejectionReason: reason,
        processedAt: new Date(),
      },
      update: {},
    });
    return {
      accepted: false,
      httpStatus: reason === 'NIDHI_WEBHOOK_EXPIRED' ? 400 : 401,
      processingStatus: 'REJECTED',
      reason,
      eventId: created.id,
    };
  }

  // Cross-account / cross-company / cross-branch guard
  if (
    (parsed.tenantId && parsed.tenantId !== intentLookup.tenantId) ||
    (parsed.branchId && parsed.branchId !== intentLookup.branchId) ||
    (parsed.accountRef && parsed.accountRef !== intentLookup.accountRef)
  ) {
    const created = await prisma.nidhiPaymentWebhookEvent.upsert({
      where: {
        tenantId_appType_providerEventId: {
          tenantId: intentLookup.tenantId,
          appType: NIDHI_APP_TYPE,
          providerEventId: parsed.providerEventId,
        },
      },
      create: {
        tenantId: intentLookup.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: intentLookup.branchId,
        executionMode: intentMode,
        providerEventId: parsed.providerEventId,
        providerIntentRef: parsed.providerIntentRef,
        intentId: intentLookup.id,
        eventStatus: parsed.eventStatus,
        amount: parsed.amount,
        currency: parsed.currency ?? 'INR',
        signatureValid: true,
        payloadHash,
        payloadJson: redactedPayload,
        processingStatus: 'REJECTED',
        rejectionReason: 'NIDHI_WEBHOOK_SCOPE_MISMATCH',
        processedAt: new Date(),
      },
      update: {},
    });
    return {
      accepted: false,
      httpStatus: 403,
      processingStatus: 'REJECTED',
      reason: 'NIDHI_WEBHOOK_SCOPE_MISMATCH',
      eventId: created.id,
    };
  }

  // Lock intent row inside transaction for atomic deduplication and conflict isolation.
  return prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<Array<{ id: string; status: string; settlement_ref: string | null; amount: Prisma.Decimal }>>`
      SELECT id, status, settlement_ref, amount FROM nidhi_execution_intents WHERE id = ${intentLookup.id} FOR UPDATE
    `;
    const locked = lockedRows[0];
    if (!locked) {
      return {
        accepted: false,
        httpStatus: 404,
        processingStatus: 'REJECTED',
        reason: 'NIDHI_WEBHOOK_UNKNOWN_REFERENCE',
      };
    }

    const dupEvent = await tx.nidhiPaymentWebhookEvent.findUnique({
      where: {
        tenantId_appType_providerEventId: {
          tenantId: intentLookup.tenantId,
          appType: NIDHI_APP_TYPE,
          providerEventId: parsed.providerEventId,
        },
      },
    });
    if (dupEvent) {
      if (dupEvent.payloadHash !== payloadHash) {
        const conflictEventId = `${parsed.providerEventId}:conflict:${payloadHash.slice(0, 8)}`;
        const conflictEv = await tx.nidhiPaymentWebhookEvent.upsert({
          where: {
            tenantId_appType_providerEventId: {
              tenantId: intentLookup.tenantId,
              appType: NIDHI_APP_TYPE,
              providerEventId: conflictEventId,
            },
          },
          create: {
            tenantId: intentLookup.tenantId,
            appType: NIDHI_APP_TYPE,
            branchId: intentLookup.branchId,
            executionMode: intentMode,
            providerEventId: conflictEventId,
            providerIntentRef: parsed.providerIntentRef,
            intentId: locked.id,
            eventStatus: parsed.eventStatus,
            amount: parsed.amount,
            currency: parsed.currency ?? 'INR',
            signatureValid: true,
            payloadHash,
            payloadJson: redactedPayload,
            processingStatus: 'CONFLICT_HELD',
            rejectionReason: 'NIDHI_WEBHOOK_EVENT_DIGEST_CONFLICT',
            processedAt: new Date(),
          },
          update: {},
        });
        return {
          accepted: true,
          httpStatus: 202,
          processingStatus: 'CONFLICT_HELD',
          intentStatus: locked.status,
          settlementRef: locked.settlement_ref,
          reason: 'NIDHI_WEBHOOK_EVENT_DIGEST_CONFLICT',
          eventId: conflictEv.id,
        };
      }
      return {
        accepted: true,
        httpStatus: 200,
        processingStatus: 'DUPLICATE_IGNORED',
        intentStatus: locked.status,
        settlementRef: locked.settlement_ref,
        eventId: dupEvent.id,
      };
    }

    const incomingAmt = new Prisma.Decimal(parsed.amount);
    const expectedAmt = new Prisma.Decimal(locked.amount);
    const amountMismatch = !incomingAmt.eq(expectedAmt) || (parsed.currency !== undefined && parsed.currency !== intentLookup.currency.toUpperCase());
    const conflictingTransition =
      (locked.status === 'CONFIRMED' && parsed.eventStatus !== 'CONFIRMED') ||
      (locked.status === 'FAILED' && parsed.eventStatus === 'CONFIRMED') ||
      (locked.status === 'SUBMITTED' && parsed.eventStatus === 'REVERSED');

    if (amountMismatch || conflictingTransition || parsed.eventStatus === 'PARTIAL') {
      const updated = await tx.nidhiExecutionIntent.update({
        where: { id: locked.id },
        data: { status: 'PENDING_RECONCILIATION' },
      });
      const reason = amountMismatch
        ? 'NIDHI_WEBHOOK_AMOUNT_OR_CURRENCY_MISMATCH'
        : parsed.eventStatus === 'PARTIAL'
          ? 'NIDHI_WEBHOOK_PARTIAL_HELD'
          : 'NIDHI_WEBHOOK_CONFLICTING_STATUS';
      const ev = await tx.nidhiPaymentWebhookEvent.create({
        data: {
          tenantId: intentLookup.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: intentLookup.branchId,
          executionMode: intentMode,
          providerEventId: parsed.providerEventId,
          providerIntentRef: parsed.providerIntentRef,
          intentId: locked.id,
          eventStatus: parsed.eventStatus,
          amount: parsed.amount,
          currency: parsed.currency ?? 'INR',
          signatureValid: true,
          payloadHash,
          payloadJson: redactedPayload,
          processingStatus: 'CONFLICT_HELD',
          rejectionReason: reason,
          processedAt: new Date(),
        },
      });
      return {
        accepted: true,
        httpStatus: 202,
        processingStatus: 'CONFLICT_HELD',
        intentStatus: updated.status,
        settlementRef: updated.settlementRef,
        reason,
        eventId: ev.id,
      };
    }

    // Duplicate success callback for already-CONFIRMED intent (different providerEventId)
    if (locked.status === 'CONFIRMED' && parsed.eventStatus === 'CONFIRMED') {
      const ev = await tx.nidhiPaymentWebhookEvent.create({
        data: {
          tenantId: intentLookup.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: intentLookup.branchId,
          executionMode: intentMode,
          providerEventId: parsed.providerEventId,
          providerIntentRef: parsed.providerIntentRef,
          intentId: locked.id,
          eventStatus: parsed.eventStatus,
          amount: parsed.amount,
          currency: parsed.currency ?? 'INR',
          signatureValid: true,
          payloadHash,
          payloadJson: redactedPayload,
          processingStatus: 'DUPLICATE_IGNORED',
          processedAt: new Date(),
        },
      });
      return {
        accepted: true,
        httpStatus: 200,
        processingStatus: 'DUPLICATE_IGNORED',
        intentStatus: 'CONFIRMED',
        settlementRef: locked.settlement_ref,
        eventId: ev.id,
      };
    }

    const nextStatus = parsed.eventStatus === 'FAILED' ? 'FAILED' : 'CONFIRMED';
    const nextSettlementRef =
      nextStatus === 'CONFIRMED'
        ? (locked.settlement_ref ??
            parsed.settlementRef ??
            `STL-${intentMode === 'SANDBOX' ? 'SBX' : 'PRD'}-${createHash('sha256').update(intentLookup.providerIntentRef).digest('hex').slice(0, 14).toUpperCase()}`)
        : null;

    const closedPriorDay = await tx.dayClosingLog.findFirst({
      where: {
        tenantId: intentLookup.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: intentLookup.branchId,
        businessDate: intentLookup.businessDate,
      },
      select: { id: true, businessDate: true },
    });
    const valueDateIso = intentLookup.businessDate.toISOString().slice(0, 10);
    let bookingDateIso = valueDateIso;
    if (closedPriorDay) {
      // Closed business day stays closed; reconcile delayed confirmation on next open booking date while retaining valueDate.
      const openPeriod = await tx.nidhiTellerSession.findFirst({
        where: {
          tenantId: intentLookup.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: intentLookup.branchId,
          status: 'OPEN',
        },
        orderBy: { businessDate: 'desc' },
        select: { businessDate: true },
      });
      bookingDateIso = openPeriod
        ? openPeriod.businessDate.toISOString().slice(0, 10)
        : new Date(intentLookup.businessDate.getTime() + 86_400_000).toISOString().slice(0, 10);
    }

    const updated = await tx.nidhiExecutionIntent.update({
      where: { id: locked.id },
      data: {
        status: nextStatus,
        settlementRef: nextSettlementRef,
        metadataJson: {
          ...((intentLookup.metadataJson && typeof intentLookup.metadataJson === 'object' ? intentLookup.metadataJson : {}) as Record<string, unknown>),
          valueDate: valueDateIso,
          bookingDate: bookingDateIso,
          reconciledAfterDayClose: Boolean(closedPriorDay),
        } as Prisma.InputJsonValue,
      },
    });
    const ev = await tx.nidhiPaymentWebhookEvent.create({
      data: {
        tenantId: intentLookup.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: intentLookup.branchId,
        executionMode: intentMode,
        providerEventId: parsed.providerEventId,
        providerIntentRef: parsed.providerIntentRef,
        intentId: locked.id,
        eventStatus: parsed.eventStatus,
        amount: parsed.amount,
        currency: parsed.currency ?? 'INR',
        signatureValid: true,
        payloadHash,
        payloadJson: redactedPayload,
        processingStatus: 'PROCESSED',
        processedAt: new Date(),
      },
    });

    return {
      accepted: true,
      httpStatus: 200,
      processingStatus: 'PROCESSED',
      intentStatus: updated.status,
      settlementRef: updated.settlementRef,
      eventId: ev.id,
      reconciledAfterDayClose: Boolean(closedPriorDay),
      valueDate: valueDateIso,
      bookingDate: bookingDateIso,
    };
  });
}
