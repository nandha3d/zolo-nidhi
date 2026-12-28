import { AGENT_PRECLOSE_FLAG } from './loanPreclosePolicy';
import { LOAN_FUNDING_ALERTS_FLAG } from './loanFundingPolicy';
import { getSetting } from '@/lib/tenant';
import { NIDHI_CUSTOMER_WORKSPACE_FLAG } from './nidhi/edition';

/**
 * Per-tenant feature opt-ins.
 *
 * These are behaviour flags, not billable add-ons — billable capabilities live on
 * TenantSubscription (bureauEnabled, foreclosureEnabled, …). Anything here is off
 * for every tenant until someone flips the AppSetting row, so existing tenants are
 * never affected by a new flag landing.
 *
 * getSetting() reads through the per-tenant AppSetting cache (lib/tenant.ts), which
 * setSetting() invalidates, so these cost nothing per request.
 */

/** AppSetting key backing {@link isInterestOnlyEnabled}. */
export const INTEREST_ONLY_FLAG = 'interest_only_enabled';

/** AppSetting key backing {@link isBulletTermEnabled}. */
export const BULLET_TERM_FLAG = 'bullet_term_enabled';

/**
 * Every flag the Settings → Features tab writes. A flag absent from this list is
 * unreachable from the UI and can only be set by scripts/set-tenant-flag.js, so
 * add new flags here as they land.
 */
export const NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG = 'nidhi_loan_v2_only_origination';
export const NIDHI_LOAN_V2_ACCRUAL_ACCOUNTING_FLAG = 'nidhi_loan_v2_accrual_accounting';
export const NIDHI_LOAN_V2_PENALTIES_FLAG = 'nidhi_loan_v2_penalties';
export const NIDHI_LOAN_V2_UPI_CHANNEL_FLAG = 'nidhi_loan_v2_upi_channel';
export const NIDHI_LOAN_V2_CASH_CHANNEL_FLAG = 'nidhi_loan_v2_cash_channel';
export const NIDHI_LOAN_V2_CHEQUE_CHANNEL_FLAG = 'nidhi_loan_v2_cheque_channel';
export const NIDHI_LOAN_V2_PORTAL_CHANNEL_FLAG = 'nidhi_loan_v2_portal_channel';
export const NIDHI_LOAN_V2_EXTERNAL_ADAPTER_FLAG = 'nidhi_loan_v2_external_adapter';

export const NIDHI_LOAN_V2_CAPABILITY_FLAGS = [
  NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG,
  NIDHI_LOAN_V2_ACCRUAL_ACCOUNTING_FLAG,
  NIDHI_LOAN_V2_PENALTIES_FLAG,
  NIDHI_LOAN_V2_UPI_CHANNEL_FLAG,
  NIDHI_LOAN_V2_CASH_CHANNEL_FLAG,
  NIDHI_LOAN_V2_CHEQUE_CHANNEL_FLAG,
  NIDHI_LOAN_V2_PORTAL_CHANNEL_FLAG,
  NIDHI_LOAN_V2_EXTERNAL_ADAPTER_FLAG,
] as const;

export const FEATURE_FLAG_KEYS: readonly string[] = [
  INTEREST_ONLY_FLAG,
  BULLET_TERM_FLAG,
  AGENT_PRECLOSE_FLAG,
  LOAN_FUNDING_ALERTS_FLAG,
  ...NIDHI_LOAN_V2_CAPABILITY_FLAGS,
];

export async function isNidhiLoanV2OnlyOriginationEnabled(_tenantId: string): Promise<boolean> {
  void _tenantId;
  return true;
}

export async function isNidhiLoanV2AccrualAccountingEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, NIDHI_LOAN_V2_ACCRUAL_ACCOUNTING_FLAG, '0')) === '1';
}

export async function isNidhiLoanV2PenaltiesEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, NIDHI_LOAN_V2_PENALTIES_FLAG, '0')) === '1';
}

export async function isNidhiLoanV2UpiChannelEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, NIDHI_LOAN_V2_UPI_CHANNEL_FLAG, '0')) === '1';
}

export async function isNidhiLoanV2CashChannelEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, NIDHI_LOAN_V2_CASH_CHANNEL_FLAG, '0')) === '1';
}

export async function isNidhiLoanV2ChequeChannelEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, NIDHI_LOAN_V2_CHEQUE_CHANNEL_FLAG, '0')) === '1';
}

export async function isNidhiLoanV2PortalChannelEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, NIDHI_LOAN_V2_PORTAL_CHANNEL_FLAG, '0')) === '1';
}

export async function isNidhiLoanV2ExternalAdapterEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, NIDHI_LOAN_V2_EXTERNAL_ADAPTER_FLAG, '0')) === '1';
}

export const NIDHI_SETTINGS_FLAG = 'nidhi_workspace_settings_enabled';

export async function isNidhiSettingsEnabled(tenantId: string) {
  return (await getSetting(tenantId, NIDHI_SETTINGS_FLAG, '0')) === '1';
}

export async function isNidhiCustomerWorkspaceEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, NIDHI_CUSTOMER_WORKSPACE_FLAG, '0')) === '1';
}

/**
 * Interest-Only (Check/Gold Base) repayment model: monthly dues are interest only
 * and the principal is a bullet settled at closure. Enabled per client tenant.
 */
export async function isInterestOnlyEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, INTEREST_ONLY_FLAG, '0')) === '1';
}

/**
 * Bullet term: the principal comes back in ONE payment on a date measured in
 * days ("a lakh for a fortnight"), instead of across instalments at a cadence.
 * The charge is either deducted at disbursal or added at maturity — both already
 * exist as interest models; only the term shape is new. Off until enabled, so no
 * existing tenant sees the control appear.
 */
export async function isBulletTermEnabled(tenantId: string): Promise<boolean> {
  return (await getSetting(tenantId, BULLET_TERM_FLAG, '0')) === '1';
}

export { COMPANY_PRODUCT_POLICY_FLAG } from './nidhi/companyPolicyFlag';
