import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { closureChartDraftSchema } from './closureChartSchema';
import { inspectOrdinaryClosureCoverage } from './closureCoverage';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';

export const DepositDecimal = Prisma.Decimal.clone({ precision: 40 });
export const depositKind = z.enum(['FD', 'RD']);
export type DepositKind = z.infer<typeof depositKind>;
export const depositMonths = z.number().int().min(1).max(120);
export const depositRate = z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/)
  .transform((rate) => new DepositDecimal(rate).toFixed(6));
const amount = nidhiMoney.transform((value) => new DepositDecimal(value).toFixed(2));
const band = z.object({
  minMonths: depositMonths,
  maxMonths: depositMonths,
  minAmount: amount,
  maxAmount: amount,
  annualRate: depositRate,
}).strict();

const legacyDepositTermsObject = z.object({
  currency: z.literal('INR'),
  minimumMonths: depositMonths,
  maximumMonths: depositMonths,
  allowedTenures: z.array(depositMonths).min(1).max(60).optional(),
  minimumAmount: amount,
  maximumAmount: amount,
  amountIncrement: amount.optional(),
  rateBands: z.array(band).min(1).max(64),
  calculation: z.enum(['SIMPLE_ACTUAL_365', 'SIMPLE_EQUAL_MONTHS', 'COMPOUND_QUARTERLY_ACTUAL_365']),
  rounding: z.enum(['HALF_UP', 'HALF_EVEN']),
  contributionFrequency: z.enum(['LUMP_SUM', 'MONTHLY', 'DAILY']),
  firstContribution: z.enum(['OPENING', 'NEXT_DUE']),
  payoutFrequency: z.enum(['MATURITY', 'MONTHLY', 'QUARTERLY', 'ANNUALLY']),
  monthEnd: z.enum(['CLAMP', 'PRESERVE_END']),
  calendar: z.object({
    version: nidhiReference,
    holidays: z.array(z.iso.date()).max(1500),
    nonWorkingWeekdays: z.array(z.number().int().min(0).max(6)).max(6),
    maturityShift: z.enum(['NONE', 'NEXT_WORKING_DAY']),
    contributionHolidays: z.enum(['INCLUDE', 'SKIP']),
  }).strict(),
  partialContributions: z.boolean(),
  earlyContributions: z.boolean(),
  lateContributions: z.boolean(),
  graceDays: z.number().int().min(0).max(60).optional(),
  lateFeeRatePct: depositRate.optional(),
  maturityInstructionDefault: z.enum(['PAYOUT_TO_BANK', 'RENEW_PRINCIPAL', 'RENEW_PRINCIPAL_AND_INTEREST']).optional(),
  autoRenewOptIn: z.boolean().optional(),
  settlementPolicy: z.object({
    taxTreatment: z.enum(['SYNTHETIC_NO_WITHHOLDING', 'APPROVED_WITHHOLDING_POLICY']),
    evidenceHash: nidhiEvidenceHash,
    prematureClosure: z.object({
      policyMode: z.enum(['STATUTORY_RULE_13_6', 'CLIENT_CUSTOM_SLAB']).optional(),
      minLockInMonths: z.number().int().min(0).max(120),
      noInterestBeforeMonths: z.number().int().min(0).max(120),
      penaltyRateReductionPct: depositRate,
      elapsedRates: z.array(z.object({ fromMonths: depositMonths, toMonths: depositMonths, annualRate: depositRate }).strict()).max(120),
    }).strict().optional(),
  }).strict().optional(),
  closurePolicyRef: nidhiReference,
  taxPolicyRef: nidhiReference,
  disclosureVersionRef: nidhiReference,
  certificateTemplateRef: nidhiReference.optional(),
  openingFormTemplateRef: nidhiReference.optional(),
  statementTemplateRef: nidhiReference.optional(),
}).strict();

export const legacyDepositTerms = legacyDepositTermsObject.transform((terms) => ({
  ...terms,
  allowedTenures: terms.allowedTenures ? [...new Set(terms.allowedTenures)].sort((a, b) => a - b) : undefined,
  rateBands: terms.rateBands.sort((a, b) => a.minMonths - b.minMonths ||
    new DepositDecimal(a.minAmount).comparedTo(b.minAmount) || a.maxMonths - b.maxMonths),
  calendar: { ...terms.calendar, holidays: [...new Set(terms.calendar.holidays)].sort(),
    nonWorkingWeekdays: [...new Set(terms.calendar.nonWorkingWeekdays)].sort((a, b) => a - b) },
}));
export type LegacyDepositTerms = z.output<typeof legacyDepositTerms>;

/**
 * Pure V2 calculation foundation. Nothing in this module authorizes a quote,
 * scheme, ledger entry or payment. V1 serializers and callers remain unchanged.
 * Only ACTUAL_365 is implemented here; do not publish an unsupported method.
 */
const depositCalculationV2Object = z.object({
  calculationEngineVersion: z.literal('DEPOSIT_V2'),
  kind: z.enum(['FD', 'RD']),
  interestMethod: z.enum(['SIMPLE', 'COMPOUND']),
  dayCountConvention: z.literal('ACTUAL_365'),
  compoundingFrequency: z.enum(['NONE', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'CUSTOM']),
  customCompoundingIntervalMonths: depositMonths.optional(),
  payoutFrequency: z.enum(['MATURITY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUALLY']),
  rounding: z.enum(['HALF_UP', 'HALF_EVEN']),
  monthEnd: z.enum(['CLAMP', 'PRESERVE_END']),
  contributionFrequency: z.enum(['LUMP_SUM', 'MONTHLY', 'DAILY']),
  firstContribution: z.enum(['OPENING', 'NEXT_DUE']),
  calendar: z.object({
    version: nidhiReference,
    holidays: z.array(z.iso.date()).max(1500),
    nonWorkingWeekdays: z.array(z.number().int().min(0).max(6)).max(6),
    maturityShift: z.enum(['NONE', 'NEXT_WORKING_DAY']),
    contributionHolidays: z.enum(['INCLUDE', 'SKIP']),
  }).strict(),
}).strict();

function validateV2Combination(terms: z.input<typeof depositCalculationV2Object>, ctx: z.RefinementCtx) {
  const issue = (message: string, path: string[]) => ctx.addIssue({ code: 'custom', message, path });
  if ((terms.interestMethod === 'SIMPLE') !== (terms.compoundingFrequency === 'NONE')) {
    issue('NIDHI_DEPOSIT_METHOD_FREQUENCY_UNSUPPORTED', ['compoundingFrequency']);
  }
  if ((terms.compoundingFrequency === 'CUSTOM') !== (terms.customCompoundingIntervalMonths !== undefined)) {
    issue('NIDHI_CUSTOM_INTERVAL_INVALID', ['customCompoundingIntervalMonths']);
  }
  if (terms.interestMethod === 'COMPOUND' && terms.payoutFrequency !== 'MATURITY') {
    // Periodic compounding remains disabled until a separately approved,
    // implemented within-payout-cycle convention is integrated.
    issue('NIDHI_PERIODIC_COMPOUNDING_POLICY_REQUIRED', ['payoutFrequency']);
  }
  if (terms.kind === 'FD' && (terms.contributionFrequency !== 'LUMP_SUM' || terms.firstContribution !== 'OPENING')) {
    issue('NIDHI_DEPOSIT_TERMS_UNSUPPORTED', ['contributionFrequency']);
  }
  if (terms.kind === 'RD' && (terms.contributionFrequency === 'LUMP_SUM' || terms.payoutFrequency !== 'MATURITY')) {
    issue('NIDHI_DEPOSIT_TERMS_UNSUPPORTED', ['contributionFrequency']);
  }
}

export const depositCalculationV2Schema = depositCalculationV2Object.superRefine(validateV2Combination).transform((terms) => ({
  ...terms,
  calendar: {
    ...terms.calendar,
    holidays: [...new Set(terms.calendar.holidays)].sort(),
    nonWorkingWeekdays: [...new Set(terms.calendar.nonWorkingWeekdays)].sort((a, b) => a - b),
  },
}));

export type DepositCalculationV2Terms = z.output<typeof depositCalculationV2Schema>;
export type DepositCalculationV2Input = z.input<typeof depositCalculationV2Schema>;


// A strictly tagged new product document. V1's object/transform and serialized
// key order are left intact; never append defaults to a historical record.
export const depositProductTermsV2 = legacyDepositTermsObject.omit({
  calculation: true, payoutFrequency: true, rounding: true, calendar: true,
  contributionFrequency: true, firstContribution: true, monthEnd: true,
}).extend({
  ...depositCalculationV2Object.shape,
  calculation: z.literal('DEPOSIT_V2'),
  rateBasis: z.literal('NOMINAL_ANNUAL_PCT'),
  settlementPolicy: legacyDepositTermsObject.shape.settlementPolicy.unwrap().extend({
    evidenceHash: nidhiEvidenceHash.optional(),
  }).optional(),
  closureChartDraft: closureChartDraftSchema.optional(),
}).strict().superRefine(validateV2Combination).transform(terms => ({
  ...terms,
  allowedTenures: terms.allowedTenures ? [...new Set(terms.allowedTenures)].sort((a, b) => a - b) : undefined,
  rateBands: terms.rateBands.sort((a, b) => a.minMonths - b.minMonths ||
    new DepositDecimal(a.minAmount).comparedTo(b.minAmount) || a.maxMonths - b.maxMonths),
  calendar: { ...terms.calendar, holidays: [...new Set(terms.calendar.holidays)].sort(),
    nonWorkingWeekdays: [...new Set(terms.calendar.nonWorkingWeekdays)].sort((a, b) => a - b) },
}));
export const depositTerms = z.union([legacyDepositTerms, depositProductTermsV2]);
export type NidhiDepositTerms = z.output<typeof depositTerms>;
export type NidhiDepositTermsV2 = z.output<typeof depositProductTermsV2>;

/** Select only the engine fields (strict engine schema deliberately rejects extra scheme fields). */
export function depositV2Config(terms: NidhiDepositTermsV2): DepositCalculationV2Input {
  return {
    calculationEngineVersion: terms.calculationEngineVersion, kind: terms.kind,
    interestMethod: terms.interestMethod, dayCountConvention: terms.dayCountConvention,
    compoundingFrequency: terms.compoundingFrequency,
    ...(terms.customCompoundingIntervalMonths === undefined ? {} : { customCompoundingIntervalMonths: terms.customCompoundingIntervalMonths }),
    payoutFrequency: terms.payoutFrequency, rounding: terms.rounding,
    monthEnd: terms.monthEnd, contributionFrequency: terms.contributionFrequency,
    firstContribution: terms.firstContribution, calendar: terms.calendar,
  };
}

export function isDepositV2(terms: NidhiDepositTerms): terms is NidhiDepositTermsV2 {
  return terms.calculation === 'DEPOSIT_V2';
}


export function validateDepositTerms(
  kind: DepositKind, terms: NidhiDepositTerms,
  limits: { minimumFdMonths: number; minimumRdMonths: number; maximumMonths: number; maximumRate: Prisma.Decimal },
  options?: { proposalOnly?: boolean; verifyCustomClosureSeparately?: boolean },
) {
  const minimum = new DepositDecimal(terms.minimumAmount);
  const maximum = new DepositDecimal(terms.maximumAmount);
  if (!minimum.gt(0) || maximum.lt(minimum) || terms.minimumMonths > terms.maximumMonths) {
    throw new Error('NIDHI_DEPOSIT_PRODUCT_RANGE');
  }
  if (terms.amountIncrement !== undefined && !new DepositDecimal(terms.amountIncrement).gt(0)) {
    throw new Error('NIDHI_DEPOSIT_PRODUCT_RANGE');
  }
  const proposalOnly = isDepositV2(terms) && options?.proposalOnly === true;
  if (!proposalOnly && (terms.minimumMonths < (kind === 'FD' ? limits.minimumFdMonths : limits.minimumRdMonths) ||
      terms.maximumMonths > limits.maximumMonths)) throw new Error('NIDHI_DEPOSIT_TENURE_LIMIT');
  if (terms.allowedTenures) {
    if (terms.allowedTenures.length === 0 ||
        terms.allowedTenures.some((m) => m < terms.minimumMonths || m > terms.maximumMonths)) {
      throw new Error('NIDHI_DEPOSIT_TENURE_LIMIT');
    }
  }
  if (isDepositV2(terms)) {
    if (terms.kind !== kind || (kind === 'FD' && (terms.partialContributions || terms.earlyContributions || terms.lateContributions))) {
      throw new Error('NIDHI_DEPOSIT_TERMS_UNSUPPORTED');
    }
    if (!proposalOnly && !options?.verifyCustomClosureSeparately &&
        (terms.closureChartDraft || terms.settlementPolicy?.prematureClosure?.policyMode === 'CLIENT_CUSTOM_SLAB')) {
      throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
    }
  } else if (kind === 'FD' ? (terms.contributionFrequency !== 'LUMP_SUM' || terms.partialContributions ||
      terms.earlyContributions || terms.lateContributions || terms.firstContribution !== 'OPENING' ||
      (terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365' && terms.payoutFrequency === 'MONTHLY')) :
    (terms.contributionFrequency === 'LUMP_SUM' || terms.calculation !== 'SIMPLE_ACTUAL_365' || terms.payoutFrequency !== 'MATURITY')) {
    throw new Error('NIDHI_DEPOSIT_TERMS_UNSUPPORTED');
  }
  const closure = terms.settlementPolicy?.prematureClosure;
  if (closure && !proposalOnly) {
    const mode = closure.policyMode ?? 'STATUTORY_RULE_13_6';
    const isCustomSlab = mode === 'CLIENT_CUSTOM_SLAB';
    if (isCustomSlab) {
      if (closure.minLockInMonths > closure.noInterestBeforeMonths ||
          new DepositDecimal(closure.penaltyRateReductionPct).lt(0) ||
          new DepositDecimal(closure.penaltyRateReductionPct).gt(limits.maximumRate)) {
        throw new Error('NIDHI_DEPOSIT_CLOSURE_RULE_INVALID');
      }
      const elapsed = closure.elapsedRates.toSorted((left, right) => left.fromMonths - right.fromMonths);
      if (elapsed.length === 0 || elapsed.some((rate, index) => rate.fromMonths > rate.toMonths ||
          new DepositDecimal(rate.annualRate).lt(0) ||
          new DepositDecimal(rate.annualRate).gt(limits.maximumRate) ||
          (index > 0 && (isDepositV2(terms) && terms.closureChartDraft
            ? elapsed[index - 1].toMonths > rate.fromMonths
            : elapsed[index - 1].toMonths >= rate.fromMonths)))) {
        throw new Error('NIDHI_DEPOSIT_CLOSURE_RATE_INVALID');
      }
    } else {
      if (closure.minLockInMonths < 3 || closure.noInterestBeforeMonths < 6 ||
          closure.minLockInMonths > closure.noInterestBeforeMonths ||
          new DepositDecimal(closure.penaltyRateReductionPct).lt(2) ||
          new DepositDecimal(closure.penaltyRateReductionPct).gt(limits.maximumRate)) {
        throw new Error('NIDHI_DEPOSIT_CLOSURE_RULE_INVALID');
      }
      const elapsed = closure.elapsedRates.toSorted((left, right) => left.fromMonths - right.fromMonths);
      if (elapsed.some((rate, index) => rate.fromMonths > rate.toMonths ||
          (rate.fromMonths < closure.noInterestBeforeMonths && new DepositDecimal(rate.annualRate).gt(0)) ||
          new DepositDecimal(rate.annualRate).gt(limits.maximumRate) || (index > 0 && elapsed[index - 1].toMonths >= rate.fromMonths))) {
        throw new Error('NIDHI_DEPOSIT_CLOSURE_RATE_INVALID');
      }
      if (isDepositV2(terms)) {
        const permittedTenures = terms.allowedTenures && terms.allowedTenures.length > 0
          ? terms.allowedTenures
          : [terms.maximumMonths];
        const coverage = inspectOrdinaryClosureCoverage(
          closure,
          permittedTenures,
          limits.maximumRate.toFixed(6),
        );
        if (!coverage.valid) {
          throw new Error(
            coverage.missingMonths.length > 0
              ? `NIDHI_DEPOSIT_CLOSURE_COVERAGE_GAP:${coverage.missingMonths.join(',')}`
              : coverage.overlappingMonths.length > 0
                ? 'NIDHI_DEPOSIT_CLOSURE_RATE_OVERLAP'
                : 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID',
          );
        }
      }
    }
  }
  for (const band of terms.rateBands) {
    if (band.minMonths < terms.minimumMonths || band.maxMonths > terms.maximumMonths || band.maxMonths < band.minMonths ||
        new DepositDecimal(band.minAmount).lt(minimum) || new DepositDecimal(band.maxAmount).gt(maximum) ||
        new DepositDecimal(band.maxAmount).lt(band.minAmount)) throw new Error('NIDHI_DEPOSIT_RATE_BAND_RANGE');
    if (!proposalOnly && new DepositDecimal(band.annualRate).gt(limits.maximumRate)) throw new Error('NIDHI_DEPOSIT_RATE_LIMIT');
  }
  const tenuresToCheck = terms.allowedTenures
    ? terms.allowedTenures
    : Array.from({ length: terms.maximumMonths - terms.minimumMonths + 1 }, (_, i) => terms.minimumMonths + i);
  for (const month of tenuresToCheck) {
    const bands = terms.rateBands.filter((slab) => slab.minMonths <= month && month <= slab.maxMonths)
      .sort((a, b) => new DepositDecimal(a.minAmount).comparedTo(b.minAmount));
    let next = minimum;
    for (const slab of bands) {
      if (!next.eq(slab.minAmount)) throw new Error('NIDHI_DEPOSIT_RATE_BAND_AMBIGUOUS');
      next = new DepositDecimal(slab.maxAmount).plus('0.01');
    }
    if (!next.eq(maximum.plus('0.01'))) throw new Error('NIDHI_DEPOSIT_RATE_BAND_INCOMPLETE');
  }
}
