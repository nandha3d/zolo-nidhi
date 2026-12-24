import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiMoney, nidhiReference } from './approvalIntent';
import { depositCalendarDay } from './deposits/calculation';
import { DepositDecimal, depositMonths, depositTerms } from './deposits/terms';
import { calculateNidhiLoanV2Schedule, nidhiLoanCalculationV2Schema } from './lendingCalculationV2';
import type { NidhiPolicyActor } from './policyStore';
import { validateCompanyPolicyAgainstStatutoryBounds } from './regulatory/bundleService';

export const canonicalLoanSchemePreviewInput = z.object({
  schemeVersionId: nidhiReference, principal: nidhiMoney, tenureMonths: depositMonths, startDate: z.iso.date(),
}).strict();

export function evaluateLoanSchemeProposal(input: {
  annualRatePct: string; maxLtvPct: string; maxTenureMonths: number; maxPrincipal: string;
  collateralClass: string; companyMaxLtvPct: string; companyMaxTenureMonths: number;
  companyMaxExposure: string; companyMaxSpreadPct: string; highestOfferedDepositRatePct: string | null;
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
    new DepositDecimal(input.highestOfferedDepositRatePct).plus(DepositDecimal.min('7.5', input.companyMaxSpreadPct));
  if (!maximumRate) diagnostics.push('NIDHI_LOAN_RATE_EVIDENCE_REQUIRED');
  else if (new DepositDecimal(input.annualRatePct).gt(maximumRate)) diagnostics.push('NIDHI_STATUTORY_RATE_CAP_EXCEEDED');
  return { diagnostics, maximumRatePct: maximumRate?.toFixed(6) ?? null };
}

async function highestEffectiveOfferedDepositRate(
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
      select: { entityId: true } }),
  ]);
  const retiredIds = new Set(retired.map(r => r.entityId));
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
    const result = calculateNidhiLoanV2Schedule(config, { principal: input.principal, annualRatePct: rate,
      tenureMonths: input.tenureMonths, startDate: input.startDate });
    const comparison = evaluateLoanSchemeProposal({
      annualRatePct: rate, maxLtvPct: row.maxLtvPct.toFixed(6), maxTenureMonths: row.maxTenureMonths,
      maxPrincipal: row.maxPrincipal.toFixed(2), collateralClass: row.collateralClass,
      companyMaxLtvPct: company.maxLtvPct.toFixed(6), companyMaxTenureMonths: company.maxTenureMonths,
      companyMaxExposure: company.memberExposureCap.toFixed(2), companyMaxSpreadPct: company.maxRateSpreadPct.toFixed(6),
      highestOfferedDepositRatePct: await highestEffectiveOfferedDepositRate(tx, actor, date),
    });
    const diagnostics = [...comparison.diagnostics, 'NIDHI_LOAN_V2_SERVICING_REVIEW_REQUIRED'];
    if (!company.policyVersion.approval || company.policyVersion.appliesFrom > date || company.policyVersion.appliesUntil <= date) {
      diagnostics.push('NIDHI_LENDING_TERMS_MISMATCH');
    }
    return { ...result, schemeVersionId: row.id, lendingTermsId: row.lendingTermsId, status: row.status,
      maximumRatePct: comparison.maximumRatePct, diagnostics, liveExecutionAllowed: false as const };
  });
}
