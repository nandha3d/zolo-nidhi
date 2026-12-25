import type { Prisma } from '@prisma/client';
import type { NidhiPolicyActor } from '../policyStore';

export type ExecutionMode = 'SANDBOX' | 'PRODUCTION';

export type ExecutionProductKind =
  | 'FD'
  | 'RD'
  | 'SAVINGS'
  | 'LOAN'
  | 'COLLATERAL_DISPOSAL'
  | 'REFUND';

export type ExecutionOperationType =
  | 'DEPOSIT_FUNDING'
  | 'RD_INSTALMENT'
  | 'SAVINGS_DEPOSIT'
  | 'SAVINGS_WITHDRAWAL'
  | 'LOAN_DISBURSEMENT'
  | 'LOAN_REPAYMENT'
  | 'INTEREST_PAYOUT'
  | 'MATURITY_SETTLEMENT'
  | 'PREMATURE_CLOSURE'
  | 'REFUND'
  | 'REVERSAL'
  | 'COLLATERAL_DISPOSAL_PROCEEDS';

export type PaymentOutcomeType =
  | 'SUCCESS'
  | 'FAILED'
  | 'PENDING'
  | 'TIMEOUT'
  | 'UNKNOWN'
  | 'DELAYED_CONFIRMATION'
  | 'DUPLICATE_CONFIRMATION'
  | 'OUT_OF_ORDER'
  | 'PARTIAL_PAYMENT'
  | 'INCORRECT_AMOUNT'
  | 'INCORRECT_CURRENCY'
  | 'INVALID_REFERENCE'
  | 'INVALID_SIGNATURE'
  | 'CONFLICTING_STATUS'
  | 'PROVIDER_UNAVAILABLE'
  | 'NETWORK_INTERRUPTION'
  | 'CRASH_AFTER_CONFIRM';

export type PaymentGatewayInitiateInput = {
  idempotencyKey: string;
  productKind: ExecutionProductKind;
  operationType: ExecutionOperationType;
  accountRef: string;
  amount: string;
  currency?: string;
  businessDate: string;
  approvalDigest?: string;
  bankAccountRef?: string;
  simulatedOutcome?: PaymentOutcomeType;
  scenarioSeed?: string;
  partialAmount?: string;
  metadata?: Record<string, unknown>;
};

export type PaymentGatewayInitiateResult = {
  intentId: string;
  executionMode: ExecutionMode;
  providerName: string;
  providerIntentRef: string;
  settlementRef: string | null;
  status: string;
  idempotentReplay: boolean;
  requiresReconciliation: boolean;
  watermarked: boolean;
};

export interface PaymentGatewayAdapter {
  readonly adapterKind: ExecutionMode;
  readonly providerName: string;
  initiateIntent(
    actor: NidhiPolicyActor,
    input: PaymentGatewayInitiateInput,
    tx?: Prisma.TransactionClient,
  ): Promise<PaymentGatewayInitiateResult>;
  queryIntentStatus(
    actor: NidhiPolicyActor,
    providerIntentRef: string,
    tx?: Prisma.TransactionClient,
  ): Promise<{
    intentId: string;
    executionMode: ExecutionMode;
    status: string;
    settlementRef: string | null;
    amount: string;
  }>;
}

export type BankStatementLineInput = {
  direction: 'INCOMING' | 'OUTGOING';
  accountRef: string;
  branchRef?: string;
  amount: string;
  currency?: string;
  businessDate: string;
  settlementRef: string;
  bankTxnId: string;
  status: 'PENDING' | 'CONFIRMED' | 'REVERSED' | 'PARTIAL';
  discrepancyKind?:
    | 'NONE'
    | 'UNMATCHED'
    | 'DUPLICATE_LINE'
    | 'WRONG_AMOUNT'
    | 'WRONG_DIRECTION'
    | 'WRONG_ACCOUNT'
    | 'WRONG_BRANCH'
    | 'DELAYED'
    | 'PARTIAL'
    | 'REVERSED'
    | 'PROVIDER_BANK_MISMATCH';
};

export type VerifiedBankStatementLineInput = {
  sourceIdentity: string;
  direction: 'INCOMING' | 'OUTGOING';
  houseBankAccountId: string;
  providerRef: string;
  settlementRef: string;
  utr: string;
  amount: string;
  grossAmount?: string;
  feeAmount?: string;
  taxAmount?: string;
  netAmount?: string;
  currency: string;
  valueDate: string;
  bookingDate: string;
  status: 'CONFIRMED' | 'PARTIAL' | 'RETURNED' | 'UNKNOWN';
};

export interface BankSettlementAdapter {
  readonly adapterKind: ExecutionMode;
  readonly adapterName: string;
  recordSyntheticBankLine(
    actor: NidhiPolicyActor,
    line: BankStatementLineInput,
    tx?: Prisma.TransactionClient,
  ): Promise<{ bankLineId: string; watermark: string; status: string }>;
  ingestVerifiedBankStatementLine(
    actor: NidhiPolicyActor,
    line: VerifiedBankStatementLineInput,
    tx?: Prisma.TransactionClient,
  ): Promise<{ bankLineId: string; sourceIdentity: string; status: string; replayed: boolean }>;
  verifyUniqueSettlementConsumption(
    actor: NidhiPolicyActor,
    settlementRef: string,
    targetAccountRef: string,
    tx?: Prisma.TransactionClient,
  ): Promise<{ valid: boolean; consumedByAccountRef?: string }>;
}

export interface WebhookVerificationAdapter {
  readonly adapterKind: ExecutionMode;
  signPayload(rawPayload: string, timestampSec: number): string;
  verifySignature(input: {
    rawPayload: string;
    signatureHeader: string | null | undefined;
    timestampSec: number;
    nowSec?: number;
    maxAgeSec?: number;
  }): { valid: boolean; reason?: string };
}

export type ClockAdvancePreset =
  | 'DAY'
  | 'WEEK'
  | 'MONTH'
  | 'MONTH_END'
  | 'FY_END'
  | 'NEXT_WEEKEND'
  | 'CUSTOM';

export interface BusinessClock {
  readonly adapterKind: ExecutionMode;
  isMutationAllowed(): boolean;
  getCurrentBusinessDate(
    actor: NidhiPolicyActor,
    tx?: Prisma.TransactionClient,
  ): Promise<string>;
  advanceBusinessDate(
    actor: NidhiPolicyActor,
    input: {
      preset: ClockAdvancePreset;
      customDate?: string;
      reason: string;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<{ previousDate: string; currentDate: string; stepCount: number }>;
}

export interface ExternalCustodyAdapter {
  readonly adapterKind: ExecutionMode;
  verifyCustodySeal(input: {
    collateralRef: string;
    vaultLocation: string;
    sealCode: string;
  }): Promise<{ verified: boolean; watermark: string; custodyTicketRef: string }>;
}

export interface NotificationAdapter {
  readonly adapterKind: ExecutionMode;
  dispatchNotification(
    actor: NidhiPolicyActor,
    input: {
      recipientRef: string;
      channel: 'SMS' | 'EMAIL' | 'NOTICE';
      templateCode: string;
      subject: string;
      payload: Record<string, unknown>;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<{ delivered: boolean; egressSink: string; watermarkedSubject: string }>;
}

export interface ExternalEvidenceAdapter {
  readonly adapterKind: ExecutionMode;
  stampEvidence(input: {
    documentType: string;
    referenceId: string;
    sha256: string;
  }): Promise<{ stampedRef: string; watermark: string; verified: boolean }>;
}

export type ExternalCapabilityStatus = 'VERIFIED' | 'EXCLUDED_BY_OWNER' | 'UNPROVISIONED';

export type ExternalCapabilityReadinessMap = {
  externalCustody?: ExternalCapabilityStatus;
  notification?: ExternalCapabilityStatus;
  externalEvidence?: ExternalCapabilityStatus;
};

export type ProductionPrerequisiteStatus = {
  key: string;
  label: string;
  satisfied: boolean;
  blockingReason: string | null;
};

export type ProductionReadinessReport = {
  executionMode: ExecutionMode;
  productionFinancialExecution: boolean;
  authorized: boolean;
  status: 'GO' | 'NO-GO';
  emergencyStopActive: boolean;
  prerequisites: ProductionPrerequisiteStatus[];
  missingPrerequisites: string[];
};

export interface FinancialAdapterBundle {
  readonly executionMode: ExecutionMode;
  readonly productionFinancialExecution: boolean;
  readonly paymentGateway: PaymentGatewayAdapter;
  readonly bankSettlement: BankSettlementAdapter;
  readonly webhookVerification: WebhookVerificationAdapter;
  readonly businessClock: BusinessClock;
  readonly externalCustody: ExternalCustodyAdapter;
  readonly notification: NotificationAdapter;
  readonly externalEvidence: ExternalEvidenceAdapter;
}
