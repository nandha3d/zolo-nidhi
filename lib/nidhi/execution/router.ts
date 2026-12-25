import {
  createProductionAdapterBundle,
  createSandboxAdapterBundle,
} from './adapters';
import type {
  ExecutionMode,
  ExecutionOperationType,
  ExternalCapabilityReadinessMap,
  FinancialAdapterBundle,
  ProductionPrerequisiteStatus,
  ProductionReadinessReport,
} from './types';

function detectProductionCredentialLeakInSandbox(env: NodeJS.ProcessEnv): string | null {
  if (env.NIDHI_LIVE_PAYMENT_GATEWAY_KEY?.trim()) return 'NIDHI_LIVE_PAYMENT_GATEWAY_KEY';
  if (env.NIDHI_LIVE_BANK_ADAPTER_SECRET?.trim()) return 'NIDHI_LIVE_BANK_ADAPTER_SECRET';
  if (env.NIDHI_LIVE_WEBHOOK_SIGNING_SECRET?.trim()) return 'NIDHI_LIVE_WEBHOOK_SIGNING_SECRET';
  if (env.NIDHI_PROD_DATABASE_URL?.trim()) return 'NIDHI_PROD_DATABASE_URL';
  const dbUrl = (env.DATABASE_URL ?? '').toLowerCase();
  if (/nidhi_prod|production_db|prod\.rds\.|live_nidhi/.test(dbUrl)) {
    return 'DATABASE_URL(production-marker)';
  }
  return null;
}

function validateProductionEnvironment(
  env: NodeJS.ProcessEnv,
  options?: { allowInFlightReconciliation?: boolean },
): void {
  if (env.NIDHI_ENVIRONMENT !== 'production') {
    throw new Error('NIDHI_PROD_RELEASE_NOT_AUTHORIZED');
  }
  if (!env.NIDHI_RELEASE_AUTHORIZATION_TOKEN?.trim() || env.NIDHI_RELEASE_APPROVED !== 'true') {
    throw new Error('NIDHI_PROD_RELEASE_NOT_AUTHORIZED');
  }
  if (
    !env.NIDHI_LIVE_PAYMENT_GATEWAY_KEY?.trim() ||
    !env.NIDHI_LIVE_BANK_ADAPTER_SECRET?.trim() ||
    !env.NIDHI_LIVE_WEBHOOK_SIGNING_SECRET?.trim()
  ) {
    throw new Error('NIDHI_PROD_PROVIDER_CONFIG_MISSING');
  }
  if (env.NIDHI_SANDBOX_WEBHOOK_SECRET?.trim() && env.NIDHI_SANDBOX_WEBHOOK_SECRET === env.NIDHI_LIVE_WEBHOOK_SIGNING_SECRET) {
    throw new Error('NIDHI_PROD_SANDBOX_SECRET_COLLISION');
  }
  if (env.NIDHI_EMERGENCY_FINANCIAL_STOP === 'true' && !options?.allowInFlightReconciliation) {
    throw new Error('NIDHI_EMERGENCY_STOP_ACTIVE');
  }
}

export function isProductionFinancialExecutionEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.NIDHI_PRODUCTION_FINANCIAL_EXECUTION === 'true';
}

export function assertSandboxOnlyFeatureAllowed(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (isProductionFinancialExecutionEnabled(env)) {
    throw new Error('NIDHI_SANDBOX_ONLY_BLOCKED_IN_PRODUCTION');
  }
}

export function assertExecutionModeImmutable(
  existingIntentMode: string,
  requestedRuntimeMode: ExecutionMode,
  options?: { allowInFlightContinuation?: boolean },
): ExecutionMode {
  const normalizedExisting: ExecutionMode =
    existingIntentMode === 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX';
  if (normalizedExisting === requestedRuntimeMode) {
    return normalizedExisting;
  }
  if (options?.allowInFlightContinuation) {
    // In-flight transactions stay bound to their original execution mode.
    return normalizedExisting;
  }
  throw new Error('NIDHI_EXECUTION_MODE_MISMATCH');
}

export function resolveFinancialExecutionContext(options?: {
  env?: NodeJS.ProcessEnv;
  preferredAdapterMode?: ExecutionMode;
  allowInFlightReconciliation?: boolean;
  lockedExecutionMode?: ExecutionMode;
}): FinancialAdapterBundle {
  const env = options?.env ?? process.env;
  const prodFlag = isProductionFinancialExecutionEnabled(env);
  const effectiveMode: ExecutionMode = options?.lockedExecutionMode
    ? options.lockedExecutionMode
    : prodFlag
      ? 'PRODUCTION'
      : 'SANDBOX';

  if (options?.preferredAdapterMode && options.preferredAdapterMode !== effectiveMode) {
    if (effectiveMode === 'PRODUCTION' && options.preferredAdapterMode === 'SANDBOX') {
      throw new Error('NIDHI_PROD_SANDBOX_ADAPTER_BLOCKED');
    }
    throw new Error('NIDHI_EXECUTION_MODE_MISMATCH');
  }

  if (effectiveMode === 'SANDBOX') {
    const leaked = detectProductionCredentialLeakInSandbox(env);
    if (leaked) {
      throw new Error(`NIDHI_SANDBOX_PROD_CREDENTIAL_BLOCKED:${leaked}`);
    }
    return createSandboxAdapterBundle(env);
  }

  validateProductionEnvironment(env, {
    allowInFlightReconciliation: options?.allowInFlightReconciliation,
  });
  return createProductionAdapterBundle(env);
}

export function evaluateProductionReadinessReport(options?: {
  env?: NodeJS.ProcessEnv;
  productReady?: boolean;
  policiesApproved?: boolean;
  accountingConfigured?: boolean;
  mandatoryCriteriaPassed?: boolean;
  openCriticalDefects?: number;
  reconciliationReady?: boolean;
  providerCertified?: boolean;
  certifiedOperations?: readonly ExecutionOperationType[];
  requiredOperations?: readonly ExecutionOperationType[];
  exactBuildAccepted?: boolean;
  externalCapabilities?: ExternalCapabilityReadinessMap;
}): ProductionReadinessReport {
  const env = options?.env ?? process.env;
  const prodFlag = isProductionFinancialExecutionEnabled(env);
  const emergencyStopActive = env.NIDHI_EMERGENCY_FINANCIAL_STOP === 'true';
  const releaseAuthorized =
    Boolean(env.NIDHI_RELEASE_AUTHORIZATION_TOKEN?.trim()) && env.NIDHI_RELEASE_APPROVED === 'true';
  const providerCredsPresent =
    Boolean(env.NIDHI_LIVE_PAYMENT_GATEWAY_KEY?.trim()) &&
    Boolean(env.NIDHI_LIVE_BANK_ADAPTER_SECRET?.trim());
  const webhookSecretIsolated =
    Boolean(env.NIDHI_LIVE_WEBHOOK_SIGNING_SECRET?.trim()) &&
    env.NIDHI_LIVE_WEBHOOK_SIGNING_SECRET !== env.NIDHI_SANDBOX_WEBHOOK_SECRET;
  const criticalDefectCountVerified =
    typeof options?.openCriticalDefects === 'number' &&
    Number.isInteger(options.openCriticalDefects) &&
    options.openCriticalDefects >= 0;
  const zeroCriticalDefects = criticalDefectCountVerified && options.openCriticalDefects === 0;
  const requiredOps = options?.requiredOperations ?? [];
  const certifiedOps = new Set(options?.certifiedOperations ?? []);
  const allOpsCertified =
    requiredOps.length === 0 || requiredOps.every((op) => certifiedOps.has(op));
  const providerCapabilitiesCertified = Boolean(options?.providerCertified) && allOpsCertified;
  const capMap = options?.externalCapabilities;
  const missingCapabilities = (['externalCustody', 'notification', 'externalEvidence'] as const)
    .filter((key) => {
      const status = capMap?.[key];
      return status !== 'VERIFIED' && status !== 'EXCLUDED_BY_OWNER';
    });
  const externalCapabilitiesReady = missingCapabilities.length === 0;

  const prerequisites: ProductionPrerequisiteStatus[] = [
    {
      key: 'server_execution_flag',
      label: 'Server-side productionFinancialExecution configured',
      satisfied: prodFlag,
      blockingReason: prodFlag ? null : 'NIDHI_PRODUCTION_FINANCIAL_EXECUTION is false (sandbox mode)',
    },
    {
      key: 'approved_prod_env',
      label: 'Approved production runtime environment',
      satisfied: env.NIDHI_ENVIRONMENT === 'production',
      blockingReason: env.NIDHI_ENVIRONMENT === 'production' ? null : 'NIDHI_ENVIRONMENT != production',
    },
    {
      key: 'release_authorization',
      label: 'Authorized release approval token present',
      satisfied: releaseAuthorized,
      blockingReason: releaseAuthorized ? null : 'NIDHI_RELEASE_AUTHORIZATION_TOKEN / NIDHI_RELEASE_APPROVED missing',
    },
    {
      key: 'provider_credentials',
      label: 'Live payment gateway & bank settlement credentials',
      satisfied: providerCredsPresent,
      blockingReason: providerCredsPresent ? null : 'Live payment/bank provider integration not provisioned',
    },
    {
      key: 'provider_capabilities_certified',
      label: 'Provider adapter & bank settlement independently certified',
      satisfied: providerCapabilitiesCertified,
      blockingReason: providerCapabilitiesCertified
        ? null
        : options?.providerCertified
          ? `Uncertified operations: ${requiredOps.filter((op) => !certifiedOps.has(op)).join(', ')}`
          : 'BLOCKED_EXTERNAL: Provider sandbox settlement certification evidence missing (credentials alone are insufficient)',
    },
    {
      key: 'webhook_signing',
      label: 'Isolated live webhook signing secret',
      satisfied: webhookSecretIsolated,
      blockingReason: webhookSecretIsolated ? null : 'NIDHI_LIVE_WEBHOOK_SIGNING_SECRET missing or shares sandbox key',
    },
    {
      key: 'external_capabilities_verified',
      label: 'External custody, notification & evidence capabilities verified or explicitly excluded',
      satisfied: externalCapabilitiesReady,
      blockingReason: externalCapabilitiesReady
        ? null
        : `BLOCKED_EXTERNAL: Unprovisioned required capabilities: ${missingCapabilities.join(', ')}`,
    },
    {
      key: 'product_readiness',
      label: 'Phase 4 FD/RD/Savings/Lending readiness checks',
      satisfied: Boolean(options?.productReady),
      blockingReason: options?.productReady ? null : 'Per-product readiness checks incomplete',
    },
    {
      key: 'approved_policies',
      label: 'Approved financial, withholding, closure & lending policies',
      satisfied: Boolean(options?.policiesApproved),
      blockingReason: options?.policiesApproved ? null : 'Approved policies required',
    },
    {
      key: 'accounting_config',
      label: 'CoA role mappings & opening balance snapshot approved',
      satisfied: Boolean(options?.accountingConfigured),
      blockingReason: options?.accountingConfigured ? null : 'Accounting & Section 06 bank config required',
    },
    {
      key: 'exact_build_accepted',
      label: 'Exact build SHA independently accepted',
      satisfied: Boolean(options?.exactBuildAccepted),
      blockingReason: options?.exactBuildAccepted ? null : 'Exact-build independent acceptance evidence missing',
    },
    {
      key: 'mandatory_acceptance',
      label: 'All mandatory Phase 4 P0 acceptance criteria passed',
      satisfied: Boolean(options?.mandatoryCriteriaPassed),
      blockingReason: options?.mandatoryCriteriaPassed ? null : 'Mandatory acceptance verification incomplete',
    },
    {
      key: 'critical_defects',
      label: 'Zero unresolved critical defects',
      satisfied: zeroCriticalDefects,
      blockingReason: zeroCriticalDefects
        ? null
        : criticalDefectCountVerified
          ? 'Critical defects remain open'
          : 'Open critical defect count unverified (fail-closed)',
    },
    {
      key: 'reconciliation_capability',
      label: 'Operational bank & ledger reconciliation verified',
      satisfied: Boolean(options?.reconciliationReady),
      blockingReason: options?.reconciliationReady ? null : 'Reconciliation check pending',
    },
    {
      key: 'emergency_stop_clear',
      label: 'Emergency financial stop inactive',
      satisfied: !emergencyStopActive,
      blockingReason: emergencyStopActive ? 'NIDHI_EMERGENCY_FINANCIAL_STOP=true' : null,
    },
  ];

  const missingPrerequisites = prerequisites.filter((p) => !p.satisfied).map((p) => p.key);
  const authorized = missingPrerequisites.length === 0 && prodFlag;

  return {
    executionMode: prodFlag ? 'PRODUCTION' : 'SANDBOX',
    productionFinancialExecution: authorized,
    authorized,
    status: authorized ? 'GO' : 'NO-GO',
    emergencyStopActive,
    prerequisites,
    missingPrerequisites,
  };
}

export function assertOperationExecutionReady(
  operation: ExecutionOperationType,
  options: Parameters<typeof evaluateProductionReadinessReport>[0],
): ProductionReadinessReport {
  const report = evaluateProductionReadinessReport({
    ...options,
    requiredOperations: [...new Set([...(options?.requiredOperations ?? []), operation])],
  });
  if (!report.authorized) {
    throw new Error(`NIDHI_OPERATION_NOT_AUTHORIZED:${operation}:${report.missingPrerequisites.join(',')}`);
  }
  return report;
}
