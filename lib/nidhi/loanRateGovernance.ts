import type { Prisma } from '@prisma/client';
import { bankSession, requireLiveInstruments } from './execution/manualBank';
import {
  LOAN_RATE_SLAB_OVERRIDE_CODE,
  LOAN_RATE_SLAB_OVERRIDE_SUBJECT,
  NIDHI_LOAN_V2_RATE_SLABS_FLAG,
  loanRateSlabChartSchema,
  loanSlabChartsMatch,
  type LoanRateSlabChart,
} from './loanRateSlabs';
import { resolveGovernancePolicyInTx } from './regulatory/policyResolver';

export type LoanRateSlabScope = {
  tenantId: string;
  appType: string;
  branchId: string;
  productCategory?: string;
  productId?: string | null;
  policyVersionId?: string | null;
};

export type LoanRateSlabResolution = {
  eligible: boolean;
  overrideId: string | null;
  overrideCode: string | null;
  blocked: boolean;
};

export async function resolveLoanRateSlabOverrideInTx(
  tx: Prisma.TransactionClient,
  scope: LoanRateSlabScope,
  valueDate: string,
  expectedChart: LoanRateSlabChart,
): Promise<LoanRateSlabResolution> {
  const flag = await tx.appSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId: scope.tenantId,
        key: NIDHI_LOAN_V2_RATE_SLABS_FLAG,
      },
    },
    select: { value: true },
  });
  if (flag?.value !== '1') {
    return { eligible: false, overrideId: null, overrideCode: null, blocked: true };
  }

  const resolved = await resolveGovernancePolicyInTx(
    tx,
    {
      tenantId: scope.tenantId,
      appType: scope.appType,
      branchId: scope.branchId,
      productCategory: scope.productCategory ?? 'LOAN',
      productId: scope.productId ?? null,
      policyVersionId: scope.policyVersionId ?? null,
    },
    {
      statutoryRuleCode: LOAN_RATE_SLAB_OVERRIDE_CODE,
      valueDate,
      originalStatutoryValue: 'STATUTORY_RULE_16',
      mode: 'PROFESSIONAL',
    },
  );

  const item = resolved.appliedOverride;
  if (!item) {
    return { eligible: false, overrideId: null, overrideCode: null, blocked: true };
  }

  const parsedChart = loanRateSlabChartSchema.safeParse(item.overrideValue);
  const chartValid =
    parsedChart.success &&
    parsedChart.data.policyMode === 'CLIENT_CUSTOM_SLAB' &&
    loanSlabChartsMatch(parsedChart.data, expectedChart);

  const eligible = Boolean(
    item.subject === LOAN_RATE_SLAB_OVERRIDE_SUBJECT &&
      item.workflowStatus === 'ACTIVE' &&
      item.complianceStatus === 'VERIFIED_STATUTORY_EXCEPTION' &&
      item.scopeType !== 'TRANSACTION' &&
      resolved.liveTransactionEligible &&
      chartValid,
  );

  if (!eligible) {
    return {
      eligible: false,
      overrideId: item.id,
      overrideCode: item.overrideCode,
      blocked: true,
    };
  }

  if (bankSession()) {
    await requireLiveInstruments(tx, [item.id]);
  }

  return {
    eligible: true,
    overrideId: item.id,
    overrideCode: item.overrideCode,
    blocked: false,
  };
}
