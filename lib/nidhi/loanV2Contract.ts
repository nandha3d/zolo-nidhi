import { enforceCompanyPolicy } from './companyProductPolicy';
import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { INTERNAL_PRODUCT_MODE, internalProductProfile, localProductScope } from './internalProducts';
import { createHash } from 'node:crypto';
import type { NidhiLoanSchemeVersion, Prisma } from '@prisma/client';
import { z } from 'zod';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import { nidhiUpperRef } from './lendingLifecycleRules';
import { DepositDecimal, depositMonths, depositRate } from './deposits/terms';
import { depositCalendarDay } from './deposits/calculation';
import { calculateNidhiLoanV2Schedule, nidhiLoanCalculationV2Schema, nidhiLoanV2AllocationOrder } from './lendingCalculationV2';
import { illustrateLoanRateSlabs } from './loanRateSlabs';
import { resolveLoanRateSlabOverrideInTx } from './loanRateGovernance';
import { evaluateLoanSchemeProposal, highestEffectiveOfferedDepositRate, lendingRateParameters, lendingRateRule } from './loanSchemePreview';
import { resolveReviewedFinancialClause } from './regulatory/financialClause';
import { assertLoanV2OnlyOriginationReady, isLoanV2OnlyOriginationEnabled } from './loanV2Readiness';
import type { NidhiPolicyActor } from './policyStore';

export const NIDHI_V2_LOAN_ORIGINATION_FLAG = 'nidhi_v2_loan_origination';
export const loanV2Acceptance = z.object({ schemeVersionId: nidhiReference, expectedQuoteHash: nidhiEvidenceHash }).strict();
export type LoanV2Acceptance = z.output<typeof loanV2Acceptance>;
type Tx = Prisma.TransactionClient;
type Scope = Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;

export async function assertLegacyLoanServicing(tx: Pick<Tx, 'nidhiSecuredLoan'>, scope: Scope, loanId: string) {
  const { tenantId, appType, branchId } = scope;
  if (await tx.nidhiSecuredLoan.count({ where: { tenantId, appType, branchId, loanId, schemeVersionId: { not: null } } })) {
    throw new Error('NIDHI_LOAN_V2_SERVICING_REQUIRED');
  }
}

export async function requireV2LoanOrigination(tx: Tx, actor: Scope) {
  const flag = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId: actor.tenantId, key: NIDHI_V2_LOAN_ORIGINATION_FLAG } },
    select: { value: true },
  });
  if (flag?.value !== '1' && (flag || !localProductScope(actor))) throw new Error('NIDHI_LOAN_V2_ORIGINATION_DISABLED');
}

export async function reviewV2LoanSchemeEconomics(tx: Tx, actor: NidhiPolicyActor, row: NidhiLoanSchemeVersion, valueDate: string) {
  const { tenantId, appType } = actor;
  if (row.pricingMethod !== 'REDUCING_BALANCE_V2' || !row.calculationTermsJson) throw new Error('NIDHI_LOAN_V2_SCHEME_REQUIRED');
  const terms = nidhiLoanCalculationV2Schema.parse(row.calculationTermsJson);
  const allocationOrder = nidhiLoanV2AllocationOrder.parse(row.allocationOrderJson);
  if (!terms.servicing || terms.repaymentFrequency !== row.repaymentFrequency) throw new Error('NIDHI_LOAN_V2_SERVICING_REVIEW_REQUIRED');
  const date = depositCalendarDay(valueDate);
  const company = await tx.nidhiLendingPolicyTerms.findFirst({
    where: { tenantId, appType, id: row.lendingTermsId, collateralClass: row.collateralClass,
      approvedAt: { not: null }, policyVersion: { approval: { isNot: null }, appliesFrom: { lte: date }, appliesUntil: { gt: date } } },
  });
  if (!company?.checkerId || company.checkerId === company.makerId) throw new Error('NIDHI_LENDING_TERMS_MISMATCH');
  const internal = await internalProductProfile(tx, actor, date);
  const hasCustomSlab = terms.rateSlabs?.policyMode === 'CLIENT_CUSTOM_SLAB';
  let slabOverrideId: string | null = null;
  if (hasCustomSlab && !internal) {
    const slabResolution = await resolveLoanRateSlabOverrideInTx(
      tx,
      {
        tenantId,
        appType,
        branchId: actor.branchId,
        productCategory: 'LOAN',
        productId: row.id,
        policyVersionId: company.policyVersionId,
      },
      valueDate,
      terms.rateSlabs!,
    );
    if (!slabResolution.eligible) {
      throw new Error('NIDHI_LOAN_RATE_SLAB_OVERRIDE_REQUIRED');
    }
    slabOverrideId = slabResolution.overrideId;
  }
  // Chart approval authorizes the mechanism. Only synthetic training can ignore the ceiling.
  const allowCustomSlabRates = hasCustomSlab && Boolean(internal);
  const [reviewed, highestRate, unequalClass] = await Promise.all([
    internal ? null : resolveReviewedFinancialClause(tx, actor, valueDate, company.policyVersionId, {
      clauseCode: lendingRateRule.clauseCode, handlerKey: lendingRateRule.handlerKey, command: 'sanctionSecuredLoan',
    }),
    highestEffectiveOfferedDepositRate(tx, actor, date),
    // Rule 16 compares offers of this initial collateral-defined product class across the company.
    allowCustomSlabRates
      ? Promise.resolve(0)
      : tx.nidhiLoanSchemeVersion.count({
          where: { tenantId, appType, collateralClass: row.collateralClass, id: { not: row.id },
            annualRatePct: { not: row.annualRatePct }, approvedAt: { not: null }, retiredAt: null,
            effectiveFrom: { lt: row.effectiveTo }, effectiveTo: { gt: date } },
        }),
  ]);
  const parameters = lendingRateParameters.safeParse(reviewed?.parameters);
  if ((!internal && (!reviewed || !parameters.success)) || highestRate === null) throw new Error('NIDHI_LOAN_RATE_EVIDENCE_REQUIRED');
  if (unequalClass) throw new Error('NIDHI_LOAN_SAME_CLASS_RATE_MISMATCH');
  const comparison = evaluateLoanSchemeProposal({
    slabRates: hasCustomSlab ? terms.rateSlabs!.tiers.map(t => t.annualRatePct) : undefined,
    annualRatePct: row.annualRatePct.toFixed(6), maxLtvPct: row.maxLtvPct.toFixed(6), maxTenureMonths: row.maxTenureMonths,
    maxPrincipal: row.maxPrincipal.toFixed(2), collateralClass: row.collateralClass,
    companyMaxLtvPct: company.maxLtvPct.toFixed(6), companyMaxTenureMonths: company.maxTenureMonths,
    companyMaxExposure: company.memberExposureCap.toFixed(2), companyMaxSpreadPct: company.maxRateSpreadPct.toFixed(6),
    highestOfferedDepositRatePct: highestRate, statutoryMaxSpreadPct: parameters.success ? parameters.data.maxSpreadAboveHighestDepositPct : company.maxRateSpreadPct.toFixed(6),
  });
  const blockingDiagnostics = allowCustomSlabRates
    ? comparison.diagnostics.filter((code) => code !== 'NIDHI_STATUTORY_RATE_CAP_EXCEEDED')
    : comparison.diagnostics;
  if (blockingDiagnostics.length) throw new Error(blockingDiagnostics[0]);
  const evidence = internal ? { mode: INTERNAL_PRODUCT_MODE, profileId: internal.id, lendingTermsId: company.id,
    companyMaxSpreadPct: company.maxRateSpreadPct.toFixed(6) } : reviewed!.evidence;
  return { terms, company, allocationOrder, evidence, highestRate, slabOverrideId };
}

const contractShape = z.object({
  version: z.literal('LOAN_V2'),
  schemeVersionId: nidhiReference,
  schemeEvidenceHash: nidhiEvidenceHash,
  lendingTermsId: nidhiReference,
  policyVersionId: nidhiReference,
  customerId: nidhiReference,
  collateralClass: z.enum(['GOLD', 'PROPERTY', 'FD_LIEN']),
  collateralId: nidhiUpperRef,
  principal: nidhiMoney,
  annualRatePct: depositRate,
  startDate: z.iso.date(),
  tenureMonths: depositMonths,
  terms: nidhiLoanCalculationV2Schema,
  allocationOrder: nidhiLoanV2AllocationOrder,
  regulatoryEvidence: z.union([z.object({
    bundleId: nidhiReference, bundleDigest: nidhiEvidenceHash, profileId: nidhiReference,
    policyDigest: nidhiEvidenceHash, clauseRevisionId: nidhiReference, parameterDigest: nidhiEvidenceHash,
    sourceId: nidhiReference, sourceDigest: nidhiEvidenceHash,
  }).strict(), z.object({ mode: z.literal(INTERNAL_PRODUCT_MODE), profileId: nidhiReference,
    lendingTermsId: nidhiReference, companyMaxSpreadPct: depositRate }).strict()]),
  highestRate: depositRate,
  slabOverrideId: nidhiReference.nullable().optional(),
}).strict();
export type LoanV2Contract = z.output<typeof contractShape>;

function contractQuoteHash(scope: Scope, contract: LoanV2Contract, schedule: ReturnType<typeof calculateNidhiLoanV2Schedule>['schedule']) {
  const { tenantId, appType, branchId } = scope;
  return createHash('sha256').update(JSON.stringify({ tenantId, appType, branchId, contract, schedule })).digest('hex');
}

export function readV2LoanContract(scope: Scope, row: { schemeVersionId: string | null; quoteHash: string; v2Contract: unknown }) {
  const parsed = contractShape.safeParse(row.v2Contract);
  if (!parsed.success) throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
  const contract = parsed.data;
  if ('mode' in contract.regulatoryEvidence && !localProductScope(scope)) throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
  if (!contract.terms.servicing || row.schemeVersionId !== contract.schemeVersionId) throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
  const projection = calculateNidhiLoanV2Schedule(contract.terms, {
    principal: contract.principal, annualRatePct: contract.annualRatePct, startDate: contract.startDate, tenureMonths: contract.tenureMonths,
  });
  if (contractQuoteHash(scope, contract, projection.schedule) !== row.quoteHash) throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
  return { contract, projection };
}

export async function quoteV2LoanContractInTx(tx: Tx, actor: NidhiPolicyActor, input: {
  schemeVersionId: string; customerId: string; collateralClass: LoanV2Contract['collateralClass'];
  collateralId: string; principal: string; tenureMonths: number; startDate: string;
}, options?: { existingSanction?: boolean }) {
  if (!options?.existingSanction) {
    await requireV2LoanOrigination(tx, actor);
    if (await isLoanV2OnlyOriginationEnabled(tx, actor.tenantId)) {
      await assertLoanV2OnlyOriginationReady(tx, actor, input.startDate, input.collateralClass);
    }
  }
  const date = depositCalendarDay(input.startDate);
  const row = await tx.nidhiLoanSchemeVersion.findFirst({
    where: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId,
      id: input.schemeVersionId, collateralClass: input.collateralClass, status: 'ACTIVE', retiredAt: null,
      approvedAt: { not: null }, effectiveFrom: { lte: date }, effectiveTo: { gt: date } },
  });
  if (!row) throw new Error('NIDHI_LOAN_SCHEME_NOT_FOUND');
  if (!row.checkerId || row.checkerId === row.makerId ||
      input.tenureMonths < row.minTenureMonths || input.tenureMonths > row.maxTenureMonths ||
      new DepositDecimal(input.principal).lt(row.minPrincipal) || new DepositDecimal(input.principal).gt(row.maxPrincipal)) {
    throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
  }
  const { terms, company, allocationOrder, evidence, highestRate, slabOverrideId } = await reviewV2LoanSchemeEconomics(tx, actor, row, input.startDate);
  if (bankSession() && !options?.existingSanction) {
    await enforceCompanyPolicy(tx,actor,'LOAN',date,row,company.policyVersionId);
  }
  const projection = calculateNidhiLoanV2Schedule(terms, {
    principal: input.principal, annualRatePct: row.annualRatePct.toFixed(6), startDate: input.startDate, tenureMonths: input.tenureMonths,
  });
  const contract = contractShape.parse({
    version: 'LOAN_V2', schemeVersionId: row.id, schemeEvidenceHash: row.evidenceHash, lendingTermsId: company.id,
    policyVersionId: company.policyVersionId, customerId: input.customerId, collateralClass: input.collateralClass,
    collateralId: input.collateralId, principal: projection.principal, annualRatePct: projection.annualRatePct,
    startDate: input.startDate, tenureMonths: input.tenureMonths, terms, allocationOrder, regulatoryEvidence: evidence, highestRate,
    ...(slabOverrideId ? { slabOverrideId } : {}),
  });
  const slabIllustration = terms.interestAccrualBasis === 'EQUAL_MONTH' && terms.rateSlabs?.policyMode === 'CLIENT_CUSTOM_SLAB'
    ? illustrateLoanRateSlabs(terms.rateSlabs, input.principal, terms.rounding)
    : null;
  return { contract, projection, quoteHash: contractQuoteHash(actor, contract, projection.schedule),
    maxLtvPct: row.maxLtvPct, maxPrincipal: row.maxPrincipal, maxValuationAgeDays: company.maxValuationAgeDays, slabIllustration };
}
