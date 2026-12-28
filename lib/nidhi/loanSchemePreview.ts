import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiMoney, nidhiReference } from './approvalIntent';
import { depositCalendarDay } from './deposits/calculation';
import { DepositDecimal, depositMonths, depositRate, depositTerms } from './deposits/terms';
import { calculateNidhiLoanV2Schedule, nidhiLoanCalculationV2Schema, nidhiLoanV2AllocationOrder } from './lendingCalculationV2';
import { illustrateLoanRateSlabs } from './loanRateSlabs';
import type { NidhiPolicyActor } from './policyStore';
import { validateCompanyPolicyAgainstStatutoryBounds } from './regulatory/bundleService';
import { STARTER_STATUTORY_CLAUSES } from './regulatory/clauseCatalogue';
import { resolveReviewedFinancialClause } from './regulatory/financialClause';
import { formatIndiaBusinessDate } from './regulatory/effectiveContext';
import { loanServicingPreviewInput, simulateNidhiLoanServicing } from './lendingServicingPreview';
import { conditionalLoanPreviewInput, previewConditionalLoanSchedule } from './lendingConditionalPreview';

export const lendingRateRule = STARTER_STATUTORY_CLAUSES.find(clause => clause.handlerKey === 'E06_LOAN_INTEREST_SPREAD_EQUALITY')!;
export const lendingRateParameters = z.object({
  maxSpreadAboveHighestDepositPct: depositRate,
  requireReducingBalance: z.literal(true),
}).strict();
const indicativeLendingRate = lendingRateParameters.parse(lendingRateRule.parameters);

export const canonicalLoanSchemePreviewInput = z.object({
  schemeVersionId: nidhiReference, principal: nidhiMoney, tenureMonths: depositMonths, startDate: z.iso.date(),
  servicing: loanServicingPreviewInput.optional(),
  conditionalSchedule: conditionalLoanPreviewInput.optional(),
}).strict().refine(input => !(input.servicing && input.conditionalSchedule));

export function evaluateLoanSchemeProposal(input: {
  annualRatePct: string; maxLtvPct: string; maxTenureMonths: number; maxPrincipal: string;
  collateralClass: string; companyMaxLtvPct: string; companyMaxTenureMonths: number;
  companyMaxExposure: string; companyMaxSpreadPct: string; highestOfferedDepositRatePct: string | null;
  statutoryMaxSpreadPct?: string;
  slabRates?: readonly string[];
}) {
  const diagnostics: string[] = [];
  if (new DepositDecimal(input.maxLtvPct).gt(input.companyMaxLtvPct) ||
      input.maxTenureMonths > input.companyMaxTenureMonths ||
      new DepositDecimal(input.maxPrincipal).gt(input.companyMaxExposure)) diagnostics.push('NIDHI_LOAN_SCHEME_EXCEEDS_TERMS_BOUNDS');
  const statutoryBounds = validateCompanyPolicyAgainstStatutoryBounds({
    goldMaxLtvPct: input.collateralClass === 'GOLD' ? input.maxLtvPct : null,
    goldMaxTenureMonths: input.collateralClass === 'GOLD' ? input.maxTenureMonths : null,
    propertyMaxLtvPct: input.collateralClass === 'PROPERTY' ? input.maxLtvPct : null,
    propertyMaxTenureMonths: input.collateralClass === 'PROPERTY' ? input.maxTenureMonths : null,
  });
  if (!statutoryBounds.valid) diagnostics.push(statutoryBounds.code);
  const maximumRate = input.highestOfferedDepositRatePct === null ? null :
    new DepositDecimal(input.highestOfferedDepositRatePct).plus(DepositDecimal.min(
      input.statutoryMaxSpreadPct ?? indicativeLendingRate.maxSpreadAboveHighestDepositPct,
      input.companyMaxSpreadPct,
    ));
  if (!maximumRate) diagnostics.push('NIDHI_LOAN_RATE_EVIDENCE_REQUIRED');
  else if ([input.annualRatePct, ...(input.slabRates ?? [])].some(rate => new DepositDecimal(rate).gt(maximumRate))) {
    diagnostics.push('NIDHI_STATUTORY_RATE_CAP_EXCEEDED');
  }
  return { diagnostics, maximumRatePct: maximumRate?.toFixed(6) ?? null };
}

export async function highestEffectiveOfferedDepositRate(
  tx: Prisma.TransactionClient, actor: NidhiPolicyActor, date: Date,
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType };
  const [rows, retired] = await Promise.all([
    tx.nidhiDepositProductVersion.findMany({
      where: { ...scope, product: scope, approvedAt: { lte: new Date() }, checkerId: { not: null },
        effectiveFrom: { lte: date }, effectiveTo: { gt: date } },
      select: { id: true, terms: true },
    }),
    tx.accountingApproval.findMany({ where: { ...scope, entityType: 'nidhi_deposit_product_retire', status: 'approved' },
      select: { entityId: true, reviewedAt: true } }),
  ]);
  const valueDate = date.toISOString().slice(0, 10);
  const retiredIds = new Set(retired.filter(row => !row.reviewedAt || formatIndiaBusinessDate(row.reviewedAt) <= valueDate)
    .map(row => row.entityId));
  let highest: InstanceType<typeof DepositDecimal> | null = null;
  for (const row of rows) {
    if (retiredIds.has(row.id)) continue;
    const parsed = depositTerms.safeParse(row.terms);
    if (!parsed.success) return null; // unrecognized offered rates make the comparator incomplete
    for (const band of parsed.data.rateBands) highest = highest === null ? new DepositDecimal(band.annualRate) : DepositDecimal.max(highest, band.annualRate);
  }
  return highest?.toFixed(6) ?? null;
}

/** Stored scoped proposal only; never an application, sanction or payment. */
export function previewCanonicalLoanScheme(actor: NidhiPolicyActor, raw: z.input<typeof canonicalLoanSchemePreviewInput>) {
  const input = canonicalLoanSchemePreviewInput.parse(raw);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
    const row = await tx.nidhiLoanSchemeVersion.findFirstOrThrow({ where: { ...scope, id: input.schemeVersionId } });
    if (row.pricingMethod !== 'REDUCING_BALANCE_V2' || !row.calculationTermsJson) throw new Error('NIDHI_LOAN_V2_SCHEME_REQUIRED');
    const config = nidhiLoanCalculationV2Schema.parse(row.calculationTermsJson);
    const allocationOrder = nidhiLoanV2AllocationOrder.parse(row.allocationOrderJson);
    if (config.repaymentFrequency !== row.repaymentFrequency) throw new Error('NIDHI_LOAN_SCHEME_CALCULATION_INVALID');
    const date = depositCalendarDay(input.startDate);
    if (date < row.effectiveFrom || date >= row.effectiveTo || row.retiredAt ||
        input.tenureMonths < row.minTenureMonths || input.tenureMonths > row.maxTenureMonths ||
        new DepositDecimal(input.principal).lt(row.minPrincipal) || new DepositDecimal(input.principal).gt(row.maxPrincipal)) {
      throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
    }
    const company = await tx.nidhiLendingPolicyTerms.findFirstOrThrow({
      where: { id: row.lendingTermsId, tenantId: actor.tenantId, appType: actor.appType,
        collateralClass: row.collateralClass, approvedAt: { not: null } },
      include: { policyVersion: { select: { appliesFrom: true, appliesUntil: true, approval: true } } },
    });
    const rate = row.annualRatePct.toFixed(6);
    const loan = { principal: input.principal, annualRatePct: rate, tenureMonths: input.tenureMonths, startDate: input.startDate };
    const result = input.conditionalSchedule
      ? { conditionalSchedule: previewConditionalLoanSchedule(config, loan, allocationOrder, input.conditionalSchedule) }
      : calculateNidhiLoanV2Schedule(config, loan);
    const [reviewedRule, highestOfferedDepositRatePct] = await Promise.all([
      resolveReviewedFinancialClause(tx, actor, input.startDate, company.policyVersionId, {
        clauseCode: lendingRateRule.clauseCode, handlerKey: lendingRateRule.handlerKey, command: 'sanctionSecuredLoan',
      }),
      highestEffectiveOfferedDepositRate(tx, actor, date),
    ]);
    const statutoryParameters = lendingRateParameters.safeParse(reviewedRule?.parameters);
    const comparison = evaluateLoanSchemeProposal({
      slabRates: config.rateSlabs?.policyMode === 'CLIENT_CUSTOM_SLAB' ? config.rateSlabs.tiers.map(t => t.annualRatePct) : undefined,
      annualRatePct: rate, maxLtvPct: row.maxLtvPct.toFixed(6), maxTenureMonths: row.maxTenureMonths,
      maxPrincipal: row.maxPrincipal.toFixed(2), collateralClass: row.collateralClass,
      companyMaxLtvPct: company.maxLtvPct.toFixed(6), companyMaxTenureMonths: company.maxTenureMonths,
      companyMaxExposure: company.memberExposureCap.toFixed(2), companyMaxSpreadPct: company.maxRateSpreadPct.toFixed(6),
      highestOfferedDepositRatePct,
      ...(statutoryParameters.success ? { statutoryMaxSpreadPct: statutoryParameters.data.maxSpreadAboveHighestDepositPct } : {}),
    });
    const diagnostics = [
      ...comparison.diagnostics,
      ...(config.servicing ? [] : ['NIDHI_LOAN_V2_SERVICING_REVIEW_REQUIRED']),
    ];
    if (!company.policyVersion.approval || company.policyVersion.appliesFrom > date || company.policyVersion.appliesUntil <= date) {
      diagnostics.push('NIDHI_LENDING_TERMS_MISMATCH');
    }
    const regulatoryEvidence = statutoryParameters.success ? reviewedRule?.evidence ?? null : null;
    if (!regulatoryEvidence) diagnostics.push('NIDHI_LOAN_RATE_EVIDENCE_REQUIRED');
    if ('conditionalSchedule' in result) {
      const { conditionalSchedule } = result;
      const previewHash = createHash('sha256').update(JSON.stringify({
        domain: 'NIDHI_LOAN_V2_CONDITIONAL_PREVIEW', ...scope, schemeVersionId: row.id,
        schemeEvidenceHash: row.evidenceHash, policyVersionId: company.policyVersionId,
        loan, allocationOrder, regulatoryEvidence, highestOfferedDepositRatePct,
        request: input.conditionalSchedule, conditionalSchedule,
      })).digest('hex');
      return { conditionalSchedule, schemeVersionId: row.id, lendingTermsId: row.lendingTermsId,
        status: row.status, annualRatePct: rate, allocationOrder, previewHash, regulatoryEvidence,
        maximumRatePct: comparison.maximumRatePct, diagnostics: [...new Set(diagnostics)],
        quoteOnly: true as const, liveExecutionAllowed: false as const };
    }
    const slabIllustration = config.interestAccrualBasis === 'EQUAL_MONTH' && config.rateSlabs?.policyMode === 'CLIENT_CUSTOM_SLAB'
      ? illustrateLoanRateSlabs(config.rateSlabs, input.principal, config.rounding)
      : null;
    const servicing = input.servicing ? simulateNidhiLoanServicing(result, allocationOrder, input.servicing) : null;
    const previewHash = createHash('sha256').update(JSON.stringify({
      domain: 'NIDHI_LOAN_V2_PREVIEW',
      ...scope, schemeVersionId: row.id, lendingTermsId: row.lendingTermsId,
      schemeEvidenceHash: row.evidenceHash, policyVersionId: company.policyVersionId,
      allocationOrder, regulatoryEvidence, highestOfferedDepositRatePct, result,
      ...(slabIllustration ? { slabIllustration } : {}),
      ...(servicing ? { servicing } : {}),
    })).digest('hex');
    return { ...result, schemeVersionId: row.id, lendingTermsId: row.lendingTermsId, status: row.status,
      allocationOrder, previewHash, regulatoryEvidence,
      ...(slabIllustration ? { slabIllustration } : {}),
      ...(servicing ? { servicing } : {}),
      maximumRatePct: comparison.maximumRatePct, diagnostics: [...new Set(diagnostics)], liveExecutionAllowed: false as const };
  });
}
