import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';

const MoneyDecimal = Prisma.Decimal.clone({ precision: 34 });

export const nidhiUpperRef = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);

export const goldAppraisalSchema = z.object({
  customerId: nidhiReference,
  metalType: z.enum(['GOLD', 'SILVER']).default('GOLD'),
  packetBarcode: nidhiUpperRef,
  grossWeightGrams: z.string().regex(/^(0|[1-9]\d{0,9})(\.\d{1,3})?$/),
  netWeightGrams: z.string().regex(/^(0|[1-9]\d{0,9})(\.\d{1,3})?$/),
  purityKarat: z.number().int().min(1).max(24).optional(),
  silverFineness: z.number().int().min(1).max(1000).optional(),
  marketRatePerGram: nidhiMoney,
  rateSource: z.string().trim().min(2).max(120),
  manualOverridePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,2})?$/).optional(),
  overrideEvidenceHash: nidhiEvidenceHash.optional(),
  vaultLocation: z.string().trim().min(2).max(120),
  itemSummary: z.string().trim().min(3).max(255),
}).strict().refine(
  (v) => new MoneyDecimal(v.netWeightGrams).lte(v.grossWeightGrams) && new MoneyDecimal(v.netWeightGrams).gt(0),
  { message: 'NIDHI_GOLD_WEIGHT_INVALID' },
).refine(v => v.metalType === 'SILVER'
  ? v.silverFineness !== undefined && v.purityKarat === undefined
  : v.purityKarat !== undefined && v.silverFineness === undefined, 'NIDHI_METAL_PURITY_INVALID');

export function computeSilverAppraisedValue(netGrams: string, fineness: number, pureRate: string, maxLtvPct: string) {
  const value = new MoneyDecimal(netGrams).times(fineness).times(pureRate).div(1000).toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP);
  return { marketValue: value.toFixed(2), maxLoanable: value.times(maxLtvPct).div(100).toDecimalPlaces(2, MoneyDecimal.ROUND_DOWN).toFixed(2) };
}

export const propertyCollateralSchema = z.object({
  customerId: nidhiReference,
  packetBarcode: nidhiUpperRef,
  propertyType: z.enum(['RESIDENTIAL', 'COMMERCIAL', 'LAND']),
  titleNumber: nidhiUpperRef,
  address: z.string().trim().min(5).max(255),
  ownerName: z.string().trim().min(2).max(120),
  valuationAmount: nidhiMoney,
  valuationDate: z.iso.date(),
  encumbranceClear: z.boolean(),
  vaultLocation: z.string().trim().min(2).max(120),
  evidenceHash: nidhiEvidenceHash,
}).strict();

export function computeGoldAppraisedValue(input: {
  netWeightGrams: string;
  purityKarat: number;
  marketRatePerGram: string;
  maxLtvPct?: string;
}) {
  const net = new MoneyDecimal(input.netWeightGrams);
  const purityFactor = new MoneyDecimal(input.purityKarat).div(22);
  const rate = new MoneyDecimal(input.marketRatePerGram);
  const marketValue = net.times(purityFactor).times(rate).toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP);
  const ltvPct = new MoneyDecimal(input.maxLtvPct ?? '80.00');
  const maxLoanable = marketValue.times(ltvPct).div(100).toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP);
  return {
    marketValue: marketValue.toFixed(2),
    maxLoanable: maxLoanable.toFixed(2),
    ltvPct: ltvPct.toFixed(2),
  };
}

export function computeForeclosureQuote(input: {
  outstandingPrincipal: string;
  accruedInterest: string;
  permittedCharges: string;
  asOfDateIso: string;
}) {
  const principal = new MoneyDecimal(input.outstandingPrincipal);
  const interest = new MoneyDecimal(input.accruedInterest);
  const charges = new MoneyDecimal(input.permittedCharges);
  const totalPayable = principal.plus(interest).plus(charges).toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP);
  const quoteHash = createHash('sha256')
    .update(JSON.stringify([input.asOfDateIso, principal.toFixed(2), interest.toFixed(2), charges.toFixed(2)]))
    .digest('hex');

  return {
    asOfDate: input.asOfDateIso,
    outstandingPrincipal: principal.toFixed(2),
    accruedInterest: interest.toFixed(2),
    permittedCharges: charges.toFixed(2),
    totalPayable: totalPayable.toFixed(2),
    quoteHash,
  };
}

export function allocateDisposalProceeds(input: {
  auctionProceeds: string;
  disposalCharges: string;
  accruedInterest: string;
  outstandingPrincipal: string;
}) {
  let remaining = new MoneyDecimal(input.auctionProceeds);
  const charges = MoneyDecimal.min(remaining, new MoneyDecimal(input.disposalCharges));
  remaining = remaining.minus(charges);
  const interestPaid = MoneyDecimal.min(remaining, new MoneyDecimal(input.accruedInterest));
  remaining = remaining.minus(interestPaid);
  const principalPaid = MoneyDecimal.min(remaining, new MoneyDecimal(input.outstandingPrincipal));
  remaining = remaining.minus(principalPaid);

  const surplusRefund = remaining.toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP);
  const shortfall = MoneyDecimal.max(
    0,
    new MoneyDecimal(input.outstandingPrincipal).minus(principalPaid),
  ).toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP);

  return {
    chargesRecovered: charges.toFixed(2),
    interestRecovered: interestPaid.toFixed(2),
    principalRecovered: principalPaid.toFixed(2),
    surplusRefund: surplusRefund.toFixed(2),
    shortfall: shortfall.toFixed(2),
  };
}

export const collateralDisposalSchema = z.object({
  loanId: nidhiReference,
  noticeEvidenceHash: nidhiEvidenceHash,
  noticeDate: z.iso.date(),
  disposalDate: z.iso.date(),
  minimumWaitingDays: z.number().int().min(7).max(90).default(14),
  auctionProceeds: nidhiMoney,
  disposalCharges: nidhiMoney,
  reason: z.string().trim().min(3).max(255),
}).strict();
