import type { LendingData } from './CustomerLendingClient';
import type { en } from '@/i18n/en';

export function securityLabel(copy: typeof en.nidhi, kind: string) {
  if (kind === 'GOLD') return copy.securityMetal;
  if (kind === 'PROPERTY') return copy.securityProperty;
  if (kind === 'FD_LIEN') return copy.securityFd;
  return copy.collateralClass;
}

export function securityOptions(data: Pick<LendingData, 'unencumberedFds' | 'collateralCustody'>, customerId: string, kind?: string) {
  if (!customerId || !kind) return [];
  if (kind === 'FD_LIEN') return data.unencumberedFds.filter(fd => fd.customerId === customerId)
    .map(fd => ({ id: fd.id, label: `${fd.accountNumber} · ${fd.amount} (${fd.maturityDate})` }));
  return data.collateralCustody.filter(c => c.customerId === customerId && c.collateralClass === kind &&
    c.status === 'IN_CUSTODY' && c.custodyVerified && c.securityEvidenceId && c.securityCheckerId &&
    !c.discrepancyFlagged && !c.coverageBreach && !c.pledgedLoanId)
    .map(c => ({ id: c.collateralRecordId, label: `${c.barcode} · ${c.marketValue}` }));
}
