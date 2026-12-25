import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { inspectOrdinaryClosureCoverage } from './deposits/closureCoverage';

const Dec = Prisma.Decimal.clone({ precision: 40 });

export const ALLOWED_CLOSURE_MONTH_CONVENTION = 'EXACT_CALENDAR_MONTH' as const;

export const DISCLOSURE_WHITELISTED_TOKENS = [
  'companyLegalName',
  'registrationNumber',
  'branchName',
  'memberNumber',
  'memberName',
  'maskedPan',
  'accountNumber',
  'depositKind',
  'productCode',
  'versionCode',
  'principalAmount',
  'annualRatePct',
  'tenureMonths',
  'openedOn',
  'maturityDate',
  'grossInterest',
  'maturityPayout',
  'calculationMethod',
  'payoutFrequency',
  'taxPolicyRef',
  'closurePolicyRef',
  'minLockInMonths',
  'noInterestBeforeMonths',
  'penaltyRateReductionPct',
  'sandboxNotice',
] as const;

export type AllowedDisclosureToken = (typeof DISCLOSURE_WHITELISTED_TOKENS)[number];

export const REQUIRED_DISCLOSURE_CATEGORIES = [
  'APPLICATION',
  'TERMS',
  'DISCLOSURES',
  'RECEIPT',
  'CERTIFICATE',
] as const;

export type DisclosureCategory = (typeof REQUIRED_DISCLOSURE_CATEGORIES)[number];

export function formatMoneyInr(value: Prisma.Decimal | string | number): string {
  return new Dec(value).toFixed(2);
}

export function normalizePercentInput(raw: string | number): { ok: true; value: string } | { ok: false; code: string } {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: false, code: 'NIDHI_DEPOSIT_RATE_REQUIRED' };
  const stripped = s.endsWith('%') ? s.slice(0, -1).trim() : s;
  if (!/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/.test(stripped)) {
    return { ok: false, code: 'NIDHI_DEPOSIT_RATE_INVALID' };
  }
  const d = new Dec(stripped);
  if (d.lt(0) || d.gt(100)) return { ok: false, code: 'NIDHI_DEPOSIT_RATE_INVALID' };
  return { ok: true, value: d.toFixed(6) };
}

export function computeBranchAwareCompanyHeadroom(input: {
  auditedNof: string | null;
  companyCeiling: string;
  countedLiability: string;
  pendingReservations: string;
  includePendingInExposure: boolean;
  branchAllocations?: Array<{ branchId: string; branchName?: string; allocatedCap: string }>;
  branchExposure?: Record<string, { liability: string; pending: string }>;
}) {
  const companyCap = new Dec(input.companyCeiling);
  const nof = input.auditedNof !== null ? new Dec(input.auditedNof) : null;
  const statutoryCap = nof ? nof.times(20) : null;
  const effectiveCap = statutoryCap ? Prisma.Decimal.min(companyCap, statutoryCap) : companyCap;
  const liability = new Dec(input.countedLiability);
  const pending = input.includePendingInExposure ? new Dec(input.pendingReservations) : new Dec(0);
  const totalExposure = liability.plus(pending);
  const headroom = Prisma.Decimal.max(0, effectiveCap.minus(totalExposure));
  const exceedsStatutoryCap = statutoryCap ? companyCap.gt(statutoryCap) : false;

  let allocatedTotal = new Dec(0);
  const branches = (input.branchAllocations ?? []).map((b) => {
    const cap = new Dec(b.allocatedCap);
    allocatedTotal = allocatedTotal.plus(cap);
    const exp = input.branchExposure?.[b.branchId];
    const bLiability = new Dec(exp?.liability ?? '0');
    const bPending = input.includePendingInExposure ? new Dec(exp?.pending ?? '0') : new Dec(0);
    const bUsed = bLiability.plus(bPending);
    const branchRemaining = Prisma.Decimal.max(0, cap.minus(bUsed));
    const effectiveBranchHeadroom = Prisma.Decimal.min(branchRemaining, headroom);
    return {
      branchId: b.branchId,
      branchName: b.branchName ?? b.branchId,
      allocatedCap: cap.toFixed(2),
      countedLiability: bLiability.toFixed(2),
      pendingReservations: bPending.toFixed(2),
      branchRemaining: branchRemaining.toFixed(2),
      effectiveAvailableHeadroom: effectiveBranchHeadroom.toFixed(2),
    };
  });

  return {
    auditedNof: nof ? nof.toFixed(2) : null,
    statutoryMaxDepositCap: statutoryCap ? statutoryCap.toFixed(2) : null,
    companyCeiling: companyCap.toFixed(2),
    effectiveCeiling: effectiveCap.toFixed(2),
    exceedsStatutoryCap,
    countedLiability: liability.toFixed(2),
    pendingReservations: pending.toFixed(2),
    totalProjectedExposure: totalExposure.toFixed(2),
    availableHeadroom: headroom.toFixed(2),
    allocatedBranchSum: allocatedTotal.toFixed(2),
    branchAllocationsExceedCompanyCap: allocatedTotal.gt(companyCap),
    branches,
  };
}

export function deriveTaxYearCode(isoDate: string, fiscalYearStartMonth = 4): string {
  const [yStr, mStr] = isoDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const startYear = month < fiscalYearStartMonth ? year - 1 : year;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `FY_${startYear}_${endShort}`;
}

export function resolveExpectedStatutoryRegime(triggerDateIso: string): {
  regime: 'ITA_1961' | 'ITA_2025';
  defaultSectionHint: string;
} {
  if (triggerDateIso < '2026-04-01') {
    return { regime: 'ITA_1961', defaultSectionHint: 'Section 194A (Income-tax Act, 1961)' };
  }
  return { regime: 'ITA_2025', defaultSectionHint: 'Section 393 Table Item (Income-tax Act, 2025)' };
}

export function validateTaxRuleDefinition(input: {
  taxRegime: 'ITA_1961' | 'ITA_2025' | 'SANDBOX_NO_WITHHOLDING';
  statutorySectionRef: string;
  appliesFrom: string;
  appliesUntil: string;
  thresholdMode: 'FULL_BASE_ON_CROSSING' | 'INCREMENTAL_ABOVE_THRESHOLD';
  aggregationScope: 'COMPANY_PAN_TAX_YEAR' | 'PER_BRANCH';
  ratePct: string;
  missingPanRatePct: string;
  surchargeCessPct?: string;
  hasTransitionalMapping?: boolean;
}): { valid: true } | { valid: false; code: string; reason: string } {
  if (input.appliesUntil <= input.appliesFrom) {
    return { valid: false, code: 'NIDHI_WITHHOLDING_POLICY_WINDOW', reason: 'appliesUntil must be after appliesFrom.' };
  }
  if (input.aggregationScope !== 'COMPANY_PAN_TAX_YEAR') {
    return {
      valid: false,
      code: 'NIDHI_WITHHOLDING_BRANCH_AGG_FORBIDDEN',
      reason: 'Per-branch threshold splitting is prohibited; withholding thresholds aggregate company-wide per payee/PAN per tax year.',
    };
  }
  const rate = new Dec(input.ratePct);
  const missingPan = new Dec(input.missingPanRatePct);
  const surcharge = new Dec(input.surchargeCessPct ?? '0');
  if (rate.lt(0) || rate.gt(100) || missingPan.lt(0) || missingPan.gt(100) || surcharge.lt(0) || surcharge.gt(50)) {
    return { valid: false, code: 'NIDHI_WITHHOLDING_RATE_INVALID', reason: 'Tax rate or surcharge out of bounds.' };
  }
  if (input.taxRegime === 'SANDBOX_NO_WITHHOLDING') {
    return { valid: true };
  }
  if (input.appliesFrom >= '2026-04-01' && input.taxRegime === 'ITA_1961' && !input.hasTransitionalMapping) {
    return {
      valid: false,
      code: 'NIDHI_TAX_REGIME_TRANSITION_MISMATCH',
      reason: 'Events from 2026-04-01 require Income-tax Act, 2025 (Section 393) rule or an approved transitional mapping.',
    };
  }
  if (input.appliesFrom >= '2026-04-01' && /194a/i.test(input.statutorySectionRef) && !input.hasTransitionalMapping) {
    return {
      valid: false,
      code: 'NIDHI_TAX_SECTION_TRANSITION_MISMATCH',
      reason: 'Section 194A applies to pre-2026-04-01 events; use Section 393 (ITA 2025) from 2026-04-01 unless explicitly mapped for prior credit payout.',
    };
  }
  return { valid: true };
}

export function computeCumulativeWithholding(input: {
  triggerDate: string;
  taxYearCode: string;
  taxRegime: 'ITA_1961' | 'ITA_2025' | 'SANDBOX_NO_WITHHOLDING';
  thresholdAmount: string;
  thresholdMode: 'FULL_BASE_ON_CROSSING' | 'INCREMENTAL_ABOVE_THRESHOLD';
  ratePct: string;
  missingPanRatePct: string;
  surchargeCessPct?: string;
  panVerified: boolean;
  priorCumulativeGross: string;
  priorCumulativeTax: string;
  grossInterest: string;
  roundingMode: 'HALF_UP' | 'HALF_EVEN';
  parentTaxAlreadyBooked?: boolean;
  exemption?: {
    valid: boolean;
    remainingAllowance: string;
    reducedRatePct: string;
    reasonIfInvalid?: string;
  };
}) {
  const gross = new Dec(input.grossInterest);
  const priorGross = new Dec(input.priorCumulativeGross);
  const priorTax = new Dec(input.priorCumulativeTax);
  const threshold = new Dec(input.thresholdAmount);
  const roundMode = input.roundingMode === 'HALF_EVEN' ? Dec.ROUND_HALF_EVEN : Dec.ROUND_HALF_UP;

  if (input.parentTaxAlreadyBooked) {
    return {
      taxRegime: input.taxRegime,
      effectiveRatePct: '0.000000',
      priorCumulativeGross: priorGross.toFixed(2),
      priorCumulativeTax: priorTax.toFixed(2),
      newCumulativeGross: priorGross.toFixed(2),
      taxableBase: '0.00',
      totalExpectedTax: priorTax.toFixed(2),
      taxDeducted: '0.00',
      netInterest: gross.toFixed(2),
      exemptionAppliedAmount: '0.00',
      reasonCode: 'PRIOR_CREDIT_EVENT_ALREADY_TAXED',
    };
  }

  if (input.taxRegime === 'SANDBOX_NO_WITHHOLDING') {
    return {
      taxRegime: input.taxRegime,
      effectiveRatePct: '0.000000',
      priorCumulativeGross: priorGross.toFixed(2),
      priorCumulativeTax: priorTax.toFixed(2),
      newCumulativeGross: priorGross.plus(gross).toFixed(2),
      taxableBase: '0.00',
      totalExpectedTax: priorTax.toFixed(2),
      taxDeducted: '0.00',
      netInterest: gross.toFixed(2),
      exemptionAppliedAmount: '0.00',
      reasonCode: 'SYNTHETIC_NO_WITHHOLDING_SANDBOX_ONLY',
    };
  }

  let effectiveRate = input.panVerified ? new Dec(input.ratePct) : new Dec(input.missingPanRatePct);
  const surcharge = new Dec(input.surchargeCessPct ?? '0');
  if (surcharge.gt(0)) {
    effectiveRate = effectiveRate.times(new Dec(1).plus(surcharge.div(100)));
  }

  let exemptionApplied = new Dec(0);
  if (input.exemption?.valid && input.panVerified) {
    const remaining = new Dec(input.exemption.remainingAllowance);
    if (remaining.gte(gross)) {
      effectiveRate = new Dec(input.exemption.reducedRatePct);
      exemptionApplied = gross;
    } else if (remaining.gt(0)) {
      exemptionApplied = remaining;
    }
  }

  const newCumulativeGross = priorGross.plus(gross);
  let taxableBase = new Dec(0);
  let expectedTotalTax = priorTax;

  if (!input.panVerified) {
    // Missing PAN typically attracts mandatory higher deduction rate without threshold shelter unless policy threshold applies; still honor threshold if configured explicitly or tax full base when threshold = 0.
    const appliesBase = threshold.eq(0) || newCumulativeGross.gt(threshold);
    if (appliesBase) {
      taxableBase = input.thresholdMode === 'INCREMENTAL_ABOVE_THRESHOLD'
        ? Prisma.Decimal.max(0, newCumulativeGross.minus(threshold))
        : newCumulativeGross;
      expectedTotalTax = taxableBase.times(effectiveRate).div(100).toDecimalPlaces(2, roundMode);
    }
  } else if (newCumulativeGross.gt(threshold)) {
    if (exemptionApplied.gt(0) && exemptionApplied.lt(gross)) {
      const reducedPortion = exemptionApplied.times(input.exemption!.reducedRatePct).div(100);
      const normalPortion = gross.minus(exemptionApplied).times(effectiveRate).div(100);
      const incrementalOnly = reducedPortion.plus(normalPortion).toDecimalPlaces(2, roundMode);
      const capped = Prisma.Decimal.min(gross, Prisma.Decimal.max(0, incrementalOnly));
      return {
        taxRegime: input.taxRegime,
        effectiveRatePct: effectiveRate.toFixed(6),
        priorCumulativeGross: priorGross.toFixed(2),
        priorCumulativeTax: priorTax.toFixed(2),
        newCumulativeGross: newCumulativeGross.toFixed(2),
        taxableBase: gross.toFixed(2),
        totalExpectedTax: priorTax.plus(capped).toFixed(2),
        taxDeducted: capped.toFixed(2),
        netInterest: gross.minus(capped).toFixed(2),
        exemptionAppliedAmount: exemptionApplied.toFixed(2),
        reasonCode: 'PARTIAL_EXEMPTION_APPLIED',
      };
    }

    taxableBase = input.thresholdMode === 'INCREMENTAL_ABOVE_THRESHOLD'
      ? Prisma.Decimal.max(0, newCumulativeGross.minus(threshold))
      : newCumulativeGross;
    expectedTotalTax = taxableBase.times(effectiveRate).div(100).toDecimalPlaces(2, roundMode);
  }

  const taxDeducted = Prisma.Decimal.max(0, Prisma.Decimal.min(gross, expectedTotalTax.minus(priorTax)));
  const netInterest = gross.minus(taxDeducted);

  return {
    taxRegime: input.taxRegime,
    effectiveRatePct: effectiveRate.toFixed(6),
    priorCumulativeGross: priorGross.toFixed(2),
    priorCumulativeTax: priorTax.toFixed(2),
    newCumulativeGross: newCumulativeGross.toFixed(2),
    taxableBase: taxableBase.toFixed(2),
    totalExpectedTax: expectedTotalTax.toFixed(2),
    taxDeducted: taxDeducted.toFixed(2),
    netInterest: netInterest.toFixed(2),
    exemptionAppliedAmount: exemptionApplied.toFixed(2),
    reasonCode: exemptionApplied.gt(0) ? 'EXEMPTION_APPLIED' : taxDeducted.gt(0) ? 'TAX_DEDUCTED' : 'BELOW_THRESHOLD',
  };
}

export function wholeCalendarMonthsBetween(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = fromIso.split('-').map(Number);
  const [ty, tm, td] = toIso.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  let months = (ty - fy) * 12 + (tm - fm);
  // Last day of target month check: opening Jan 31 -> Apr 30 is 3 complete calendar months because Apr only has 30 days.
  const daysInTargetMonth = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  const effectiveTargetAnchor = Math.min(fd, daysInTargetMonth);
  if (td < effectiveTargetAnchor) {
    months -= 1;
  }
  return Math.max(0, months);
}

export function validateClosureRuleSchedule(input: {
  monthConvention: string;
  minLockInMonths: number;
  noInterestBeforeMonths: number;
  penaltyRateReductionPct: string;
  maximumCompanyRatePct: string;
  elapsedRateSchedule: Array<{ fromMonths: number; toMonths: number; annualRate: string }>;
  maximumTenureMonths?: number;
  permittedTenures?: number[];
}): { valid: true } | { valid: false; code: string; reason: string } {
  if (input.monthConvention !== ALLOWED_CLOSURE_MONTH_CONVENTION) {
    return {
      valid: false,
      code: 'NIDHI_CLOSURE_30_DAY_CONVENTION_FORBIDDEN',
      reason: 'Premature closure must use exact India calendar months; 30-day month substitution is prohibited.',
    };
  }
  if (input.minLockInMonths < 3 || input.noInterestBeforeMonths < 6 || input.minLockInMonths > input.noInterestBeforeMonths) {
    return {
      valid: false,
      code: 'NIDHI_DEPOSIT_CLOSURE_RULE_INVALID',
      reason: 'Rule 13(6) requires lock-in >= 3 months and 0% interest window >= 6 months.',
    };
  }
  const penalty = new Dec(input.penaltyRateReductionPct);
  const maxRate = new Dec(input.maximumCompanyRatePct);
  if (penalty.lt(2) || penalty.gt(maxRate)) {
    return {
      valid: false,
      code: 'NIDHI_DEPOSIT_CLOSURE_RULE_INVALID',
      reason: 'Rule 13(6)(c) requires penalty rate reduction >= 2.00% p.a. and <= company rate ceiling.',
    };
  }
  const sorted = [...input.elapsedRateSchedule].sort((a, b) => a.fromMonths - b.fromMonths);
  for (let i = 0; i < sorted.length; i += 1) {
    const band = sorted[i];
    if (band.fromMonths > band.toMonths) {
      return { valid: false, code: 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID', reason: `Band ${i + 1} has fromMonths > toMonths.` };
    }
    if (band.fromMonths < input.noInterestBeforeMonths && new Dec(band.annualRate).gt(0)) {
      return {
        valid: false,
        code: 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID',
        reason: `Band ${band.fromMonths}-${band.toMonths}m sits in prohibited <${input.noInterestBeforeMonths}m window and must be 0%.`,
      };
    }
    if (new Dec(band.annualRate).gt(maxRate)) {
      return {
        valid: false,
        code: 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID',
        reason: `Elapsed rate ${band.annualRate}% exceeds company rate cap ${maxRate.toFixed(2)}%.`,
      };
    }
    if (i > 0 && sorted[i - 1].toMonths >= band.fromMonths) {
      return {
        valid: false,
        code: 'NIDHI_DEPOSIT_CLOSURE_RATE_OVERLAP',
        reason: `Overlapping elapsed-rate bands (${sorted[i - 1].toMonths}m vs ${band.fromMonths}m).`,
      };
    }
  }
  const tenuresToCheck = input.permittedTenures && input.permittedTenures.length > 0
    ? input.permittedTenures
    : input.maximumTenureMonths !== undefined
      ? [input.maximumTenureMonths]
      : null;
  if (tenuresToCheck) {
    const coverage = inspectOrdinaryClosureCoverage(
      {
        minLockInMonths: input.minLockInMonths,
        noInterestBeforeMonths: input.noInterestBeforeMonths,
        penaltyRateReductionPct: input.penaltyRateReductionPct,
        elapsedRates: input.elapsedRateSchedule,
      },
      tenuresToCheck,
      input.maximumCompanyRatePct,
    );
    if (!coverage.valid) {
      return {
        valid: false,
        code: coverage.missingMonths.length > 0 ? 'NIDHI_DEPOSIT_CLOSURE_COVERAGE_GAP' : 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID',
        reason: coverage.issues.join('; '),
      };
    }
  }
  return { valid: true };
}

export function sanitizeAndValidateDisclosureBody(input: {
  bodyMarkdown: string;
  requiredNotices: string[];
  depositKind: 'FD' | 'RD' | 'ALL';
}):
  | { valid: true; extractedTokens: AllowedDisclosureToken[] }
  | { valid: false; code: string; reason: string } {
  const body = input.bodyMarkdown ?? '';
  if (body.trim().length < 20) {
    return { valid: false, code: 'NIDHI_DISCLOSURE_BODY_TOO_SHORT', reason: 'Disclosure template content is incomplete.' };
  }
  if (/<script|<iframe|<object|javascript:|vbscript:|on[a-z]+\s*=/i.test(body) || /<\/?[a-z][^>]*>/i.test(body)) {
    return {
      valid: false,
      code: 'NIDHI_DISCLOSURE_UNSAFE_HTML_FORBIDDEN',
      reason: 'HTML tags, scripts, or event handlers are strictly forbidden in disclosure templates.',
    };
  }
  const tokenMatches = [...body.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)];
  const allowed = new Set<string>(DISCLOSURE_WHITELISTED_TOKENS);
  const extracted = new Set<AllowedDisclosureToken>();
  for (const m of tokenMatches) {
    const key = m[1];
    if (!allowed.has(key)) {
      return {
        valid: false,
        code: 'NIDHI_DISCLOSURE_UNKNOWN_MERGE_FIELD',
        reason: `Unknown merge token "{{${key}}}" is not in the canonical variable whitelist.`,
      };
    }
    extracted.add(key as AllowedDisclosureToken);
  }
  if (input.requiredNotices.length === 0) {
    return {
      valid: false,
      code: 'NIDHI_DISCLOSURE_REQUIRED_NOTICES_MISSING',
      reason: 'At least one statutory required notice must be configured.',
    };
  }
  const hasSandboxTag =
    body.includes('{{sandboxNotice}}') ||
    /sandbox|not for financial use/i.test(body);
  if (!hasSandboxTag) {
    return {
      valid: false,
      code: 'NIDHI_DISCLOSURE_SANDBOX_NOTICE_REQUIRED',
      reason: 'Templates must include {{sandboxNotice}} or explicit sandbox training disclosure.',
    };
  }
  return { valid: true, extractedTokens: [...extracted] };
}

export function renderDisclosureDocument(
  bodyMarkdown: string,
  variables: Partial<Record<AllowedDisclosureToken, string>>,
): { renderedText: string; renderedDigest: string } {
  const filled = bodyMarkdown.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => {
    const v = variables[key as AllowedDisclosureToken];
    return v ?? '[UNAVAILABLE]';
  });
  const header = '=== SANDBOX DEMO DOCUMENT · NOT FOR FINANCIAL USE ===';
  const renderedText = `${header}\n${filled.trim()}\n${header}`;
  const renderedDigest = createHash('sha256').update(Buffer.from(renderedText, 'utf8')).digest('hex');
  return { renderedText, renderedDigest };
}
