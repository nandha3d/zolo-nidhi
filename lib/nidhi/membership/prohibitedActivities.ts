import { nidhiCorporateActionCapabilities } from './corporateActionCapabilities';

export const NIDHI_PROHIBITED_COLLATERAL_CLASSES = [
  'SHARE',
  'SHARES',
  'EQUITY',
  'EQUITY_SHARE',
  'EQUITY_SHARES',
  'OWN_SHARE',
  'OWN_SHARES',
  'STOCK',
  'STOCKS',
  'SECURITY',
  'SECURITIES',
  'MUTUAL_FUND',
  'DEBENTURE',
  'DEBENTURES',
  'PREFERENCE_SHARE',
  'PREFERENCE_SHARES',
] as const;

export const NIDHI_PROHIBITED_CORPORATE_KINDS: ReadonlySet<string> = new Set(
  nidhiCorporateActionCapabilities
    .filter((entry) => entry.status === 'PROHIBITED')
    .map((entry) => entry.kind),
);

/**
 * Nidhi Rules 2014 Rule 15(4): Nidhi companies may never accept own or third-party
 * equity shares or securities as collateral against loans.
 */
export function assertNidhiCollateralPermitted(rawCollateralClass: string): void {
  const normalized = String(rawCollateralClass || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if ((NIDHI_PROHIBITED_COLLATERAL_CLASSES as readonly string[]).includes(normalized)) {
    throw new Error('NIDHI_SHARE_COLLATERAL_PROHIBITED');
  }
}

export function assertNidhiCorporateActionKindNotProhibited(kind: string): void {
  const normalized = String(kind || '').trim().toUpperCase();
  if (NIDHI_PROHIBITED_CORPORATE_KINDS.has(normalized)) {
    throw new Error('NIDHI_CORPORATE_ACTION_PROHIBITED');
  }
}
