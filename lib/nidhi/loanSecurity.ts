import type { Prisma } from '@prisma/client';
import type { CollateralCustodyRecord } from './collateralCustody';

type Scope = { tenantId: string; appType: string; branchId: string };

export async function requireNoBorrowerDefault(tx: Pick<Prisma.TransactionClient, 'loan'>, actor: Scope, customerId: string) {
  const blocked = await tx.loan.findFirst({
    where: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, customerId, deletedAt: null,
      OR: [{ status: { in: ['overdue', 'npa', 'written_off'] } }, { npaDaysOverdue: { gt: 0 } }] },
    select: { id: true },
  });
  if (blocked) throw new Error('NIDHI_PRIOR_LOAN_DEFAULT');
}

// An intake valuation is the pre-sanction identity. A legacy loan-linked row
// with no matching valuation keeps its existing validation path.
export async function readLoanSecurity(tx: Prisma.TransactionClient, actor: Scope, input: {
  collateralId: string; customerId: string; collateralClass: string;
}, date: Date, loanId?: string, release = false) {
  if (input.collateralClass === 'FD_LIEN') return null;
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const valuation = await tx.nidhiCollateralValuation.findFirst({ where: { ...scope, id: input.collateralId } });
  if (!valuation) return null;
  const [member, setting] = await Promise.all([
    tx.nidhiMemberProfile.findFirst({ where: { ...scope, id: valuation.memberProfileId, customerId: input.customerId },
      select: { id: true } }),
    tx.appSetting.findFirst({ where: { tenantId: scope.tenantId, group: 'nidhi_collateral_custody',
      key: 'nidhi_custody:' + valuation.collateralRef }, select: { value: true } }),
  ]);
  const record = setting ? JSON.parse(setting.value) as CollateralCustodyRecord : null;
  if (!member || !record || record.barcode !== valuation.collateralRef || record.customerId !== input.customerId ||
      record.collateralRecordId !== valuation.id || record.collateralClass !== input.collateralClass ||
      valuation.collateralClass !== input.collateralClass || !record.securityEvidenceId || !record.securityCheckerId ||
      !record.custodyVerified || !record.custodyVerifiedById || record.custodyVerifiedById === record.createdById ||
      record.securityCheckerId === record.createdById || record.discrepancyFlagged || record.coverageBreach && !release ||
      (!release && !valuation.grossMarketValue.eq(record.marketValue)) ||
      (loanId ? record.status !== 'PLEDGED' || record.pledgedLoanId !== loanId : record.status !== 'IN_CUSTODY' || record.pledgedLoanId)) {
    throw new Error('NIDHI_COLLATERAL_REQUIRED');
  }
  if (!release && (valuation.status !== 'ACTIVE' || valuation.valuationDate > date || valuation.validUntilDate < date)) {
    throw new Error('NIDHI_STALE_COLLATERAL_VALUATION');
  }
  const proof = await tx.nidhiEncryptedEvidence.findFirst({ where: { ...scope, category: 'COLLATERAL',
    id: record.securityEvidenceId, subjectRef: record.barcode, uploadedById: { not: record.securityCheckerId } },
    select: { checksumSha256: true } });
  if (!proof || !await tx.nidhiCollateralCustodyEvent.findFirst({ where: { ...scope, collateralRef: record.barcode,
    eventType: 'SECURITY_VERIFIED', evidenceHash: proof.checksumSha256, checkerId: record.securityCheckerId }, select: { id: true } })) {
    throw new Error('NIDHI_COLLATERAL_REQUIRED');
  }
  return { record, valuation };
}
