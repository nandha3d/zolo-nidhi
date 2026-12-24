import { z } from 'zod';
import { startOfBusinessDate, startOfBusinessTomorrow, formatBusinessDate } from '@/lib/businessTime';
import { nidhiCount, nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import { DepositDecimal } from '../deposits/terms';
import { depositCalendarDay } from '../deposits/calculation';
import type { Prisma } from '@prisma/client';
import { deriveTaxYearCode } from '../phase3Calculators';
import { NIDHI_STATUTORY_DIVIDEND_RATE_CAP } from '../regulatory/clauseCatalogue';
import { resolveNidhiProfessionalDesignationsInTx } from '../authority';

type EntityScope = { tenantId: string; appType: string };

export function dividendFiscalYearForDate(date: string) {
  return deriveTaxYearCode(date).replace(/^FY_/, 'FY').replace('_', '-');
}

/** Financial source must be an effective, independently CA-certified revision. */
export async function readVerifiedDividendFiscalFact(tx: Prisma.TransactionClient, { tenantId, appType }: EntityScope, businessDate: string) {
  const scope = { tenantId, appType };
  const fyCode = dividendFiscalYearForDate(businessDate);
  const day = new Date(`${businessDate}T00:00:00.000Z`);
  const rows = await tx.nidhiStatutoryInput.findMany({
    where: { ...scope, dividendFiscalYear: fyCode, asOfDate: { lte: day },
      effectiveFrom: { lte: day }, effectiveTo: { gt: day }, approvedAt: { not: null },
      reviewStatus: 'APPROVED', auditedHistoryStatus: 'AUDITED_AVAILABLE', professionalReviewStatus: 'CA_PROFESSIONALLY_SIGNED',
      evidenceArtifactId: { not: null }, dividendDistributableProfit: { not: null } },
    select: { id: true, dividendDistributableProfit: true, evidenceHash: true, evidenceArtifactId: true, makerId: true, checkerId: true, caReviewerId: true },
    take: 2,
  });
  const row = rows[0];
  if (rows.length !== 1 || !row.dividendDistributableProfit || !row.evidenceArtifactId || !row.checkerId ||
      new Set([row.makerId, row.checkerId, row.caReviewerId]).size !== 3) return null;
  const [professional, certification] = await Promise.all([
    resolveNidhiProfessionalDesignationsInTx(tx, { tenantId, branchId: null, userId: row.caReviewerId }),
    tx.auditLog.findFirst({ where: { tenantId, userId: row.caReviewerId, action: 'nidhi_financial_nof_ca_certified', entityType: 'NidhiStatutoryInput', entityId: row.id }, select: { newValue: true } }),
  ]);
  if (!professional.designations.includes('chartered_accountant') || !certification?.newValue) return null;
  let proofJson: unknown;
  try { proofJson = JSON.parse(certification.newValue); } catch { return null; }
  const proof = z.object({ evidenceHash: nidhiEvidenceHash, dividendFiscalYear: z.string(), dividendDistributableProfit: nidhiMoney }).safeParse(proofJson);
  if (!proof.success || proof.data.evidenceHash !== row.evidenceHash || proof.data.dividendFiscalYear !== fyCode ||
      !row.dividendDistributableProfit.eq(proof.data.dividendDistributableProfit)) return null;
  const evidence = await tx.nidhiEncryptedEvidence.findFirst({ where: { ...scope, id: row.evidenceArtifactId, sizeBytes: { gt: 0 } }, select: { checksumSha256: true } });
  if (!evidence?.checksumSha256) return null;
  return { revisionId: row.id, fyCode, profit: row.dividendDistributableProfit.toFixed(2), cap: NIDHI_STATUTORY_DIVIDEND_RATE_CAP, evidenceHash: row.evidenceHash };
}

export const dividendDeclarationSchema = z.object({
  fyCode: z.string().regex(/^FY\d{4}-\d{2}$/),
  resolutionRef: nidhiReference,
  recordDate: z.iso.date(),
  businessDate: z.iso.date(),
  distributableProfit: nidhiMoney,
  dividendRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
  statutoryCapPct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
  faceValue: nidhiMoney,
  evidenceHash: nidhiEvidenceHash,
  termsDecisionId: nidhiReference,
  decisionId: nidhiReference,
}).strict();

type DividendInput = z.infer<typeof dividendDeclarationSchema>;
export type DividendTerms = Omit<DividendInput, 'termsDecisionId' | 'decisionId'>;

export async function computeNidhiDividendEntitlements(tx: Prisma.TransactionClient, actor: EntityScope, input: Omit<DividendTerms, 'evidenceHash' | 'resolutionRef'>) {
  const recordDate = depositCalendarDay(input.recordDate);
  if (recordDate > depositCalendarDay(input.businessDate)) throw new Error('NIDHI_DIVIDEND_RECORD_DATE_INVALID');
  if (input.businessDate > formatBusinessDate(new Date())) throw new Error('NIDHI_LEDGER_FUTURE_DATE');
  const rate = new DepositDecimal(input.dividendRatePct);
  if (rate.lte(0) || rate.gt(input.statutoryCapPct) || rate.gt(NIDHI_STATUTORY_DIVIDEND_RATE_CAP)) throw new Error('NIDHI_DIVIDEND_CAP_EXCEEDED');
  const fiscalYear = dividendFiscalYearForDate(input.businessDate);
  if (input.fyCode !== fiscalYear) throw new Error('NIDHI_DIVIDEND_FY_INVALID');
  const faceValue = new DepositDecimal(input.faceValue);
  const entity = { tenantId: actor.tenantId, appType: actor.appType };
  const fiscalStartYear = Number(fiscalYear.slice(2, 6));
  const fiscalStart = new Date(Date.UTC(fiscalStartYear, 3, 1));
  const fiscalEnd = new Date(Date.UTC(fiscalStartYear + 1, 3, 1));
  const declarations = await tx.nidhiDividendDeclaration.findMany({
    where: { ...entity, status: 'DECLARED', OR: [
      { fyCode: fiscalYear, declarationEvent: { is: null } },
      { fyCode: fiscalYear, declarationEvent: { is: { ...entity, reversal: { is: null } } } },
      { declarationEvent: { is: { ...entity, reversal: { is: null }, businessDate: { gte: fiscalStart, lt: fiscalEnd } } } },
    ] },
    select: { fyCode: true, dividendRatePct: true, faceValue: true, totalGross: true, eligibleShares: true, declarationEvent: { select: { businessDate: true } } },
  });
  if (declarations.some((row) => row.fyCode !== fiscalYear || !row.declarationEvent ||
    row.declarationEvent.businessDate < fiscalStart || row.declarationEvent.businessDate >= fiscalEnd)) throw new Error('NIDHI_DIVIDEND_FY_RECONCILIATION_REQUIRED');
  const cumulativeRate = declarations.reduce((sum, row) => sum.add(row.dividendRatePct), rate);
  if (cumulativeRate.gt(NIDHI_STATUTORY_DIVIDEND_RATE_CAP) || cumulativeRate.gt(input.statutoryCapPct)) {
    throw new Error('NIDHI_DIVIDEND_CAP_EXCEEDED');
  }
  const [allotments, transfers] = await Promise.all([
    tx.nidhiShareAllotment.findMany({
      where: { ...entity, allotmentDate: { lte: recordDate }, event: { ...entity, businessDate: { lte: recordDate },
        OR: [{ reversal: { is: null } }, { reversal: { is: { ...entity, businessDate: { gt: recordDate } } } }] } },
      select: { memberProfileId: true, shareCount: true, nominalValue: true, paidAmount: true },
    }),
    tx.nidhiShareTransfer.findMany({
      where: { ...entity, status: 'EXECUTED', createdAt: { lt: startOfBusinessTomorrow(startOfBusinessDate(input.recordDate)) } },
      select: { fromMemberId: true, toMemberId: true, shares: true },
    }),
  ]);
  const balances = new Map<string, number>();
  for (const allotment of allotments) {
    if (!allotment.nominalValue.eq(faceValue) || !allotment.paidAmount.eq(faceValue.times(allotment.shareCount))) {
      throw new Error('NIDHI_DIVIDEND_SHARE_CAPITAL_MISMATCH');
    }
    balances.set(allotment.memberProfileId, (balances.get(allotment.memberProfileId) ?? 0) + allotment.shareCount);
  }
  for (const transfer of transfers) {
    balances.set(transfer.fromMemberId, (balances.get(transfer.fromMemberId) ?? 0) - transfer.shares);
    balances.set(transfer.toMemberId, (balances.get(transfer.toMemberId) ?? 0) + transfer.shares);
  }
  if ([...balances.values()].some((shares) => shares < 0)) throw new Error('NIDHI_DIVIDEND_SHARE_BALANCE_MISMATCH');

  const entitlements = [...balances.entries()].filter(([, shares]) => shares > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([memberProfileId, shares]) => ({
      memberProfileId, shares,
      grossAmount: faceValue.times(rate).times(shares).div(100).toFixed(2, DepositDecimal.ROUND_HALF_UP),
    }));
  const eligibleShares = entitlements.reduce((sum, row) => sum + row.shares, 0);
  if (!nidhiCount.safeParse(eligibleShares).success) throw new Error('NIDHI_DIVIDEND_NO_ELIGIBLE_SHARES');
  if (declarations.some((row) => !row.faceValue.eq(faceValue) || row.eligibleShares !== eligibleShares)) {
    throw new Error('NIDHI_DIVIDEND_CAP_BASIS_REVIEW_REQUIRED');
  }
  const totalGross = entitlements.reduce((sum, row) => sum.plus(row.grossAmount), new DepositDecimal(0));
  const cumulativeGross = declarations.reduce((sum, row) => sum.add(row.totalGross), totalGross);
  const fiscalFact = await readVerifiedDividendFiscalFact(tx, entity, input.businessDate);
  if (!fiscalFact) throw new Error('NIDHI_DIVIDEND_PROFIT_UNVERIFIED');
  if (!new DepositDecimal(fiscalFact.profit).eq(input.distributableProfit) || !new DepositDecimal(fiscalFact.cap).eq(input.statutoryCapPct)) {
    throw new Error('NIDHI_DIVIDEND_REQUEST_CONFLICT');
  }
  if (cumulativeGross.gt(fiscalFact.profit)) throw new Error('NIDHI_DIVIDEND_EXCEEDS_PROFIT');
  if (totalGross.lte(0)) throw new Error('NIDHI_DIVIDEND_ZERO_AMOUNT');
  return { eligibleShares, totalGross: totalGross.toFixed(2), entitlements,
    fiscalFactRevisionId: fiscalFact.revisionId, fiscalFactEvidenceHash: fiscalFact.evidenceHash,
    cumulativeFiscalRatePct: cumulativeRate.toFixed(6), distributableProfitAvailable: new DepositDecimal(fiscalFact.profit).minus(cumulativeGross.minus(totalGross)).toFixed(2) };
}

