import type { en } from '@/i18n/en';
import type { getNidhiCustomerDepositsData } from '@/lib/nidhi/customerDeposits';

export type DepositsWorkspaceData = Awaited<ReturnType<typeof getNidhiCustomerDepositsData>>;
export type DepositCopy = typeof en.nidhi;

export function canEditDepositSchemeDraft(version: Pick<DepositsWorkspaceData['productVersions'][number], 'approved' | 'status'>): boolean {
  return !version.approved && (version.status === 'DRAFT' || version.status === 'RETURNED');
}

export type DepositTabId =
  | 'overview'
  | 'accounts'
  | 'applications'
  | 'rd'
  | 'payouts'
  | 'maturity'
  | 'certificates'
  | 'reports'
  | 'schemes'
  | 'savings';

export type SetupSubTabId =
  | 'readiness'
  | 'policy'
  | 'catalogue'
  | 'builder'
  | 'charts'
  | 'review';

export type DepositCommandOptions = {
  successMessage?: string;
  silent?: boolean;
  onError?: (message: string) => void;
};

export type DepositCommandRunner = (
  payload: Record<string, unknown>,
  options?: DepositCommandOptions,
) => Promise<Record<string, unknown> | null>;

import { formatIndianInr } from '@/lib/nidhi/indianFormat';

export function formatDepositInr(_language: string, value: string | number | null | undefined): string {
  return formatIndianInr(value);
}

export function normalizeDepositTab(raw?: string): DepositTabId {
  switch (raw) {
    case 'accounts':
    case 'applications':
    case 'rd':
    case 'payouts':
    case 'maturity':
    case 'certificates':
    case 'reports':
    case 'schemes':
    case 'savings':
      return raw;
    default:
      return 'overview';
  }
}

export function normalizeSetupSubTab(raw?: string): SetupSubTabId {
  switch (raw) {
    case 'readiness':
    case 'policy':
    case 'catalogue':
    case 'builder':
    case 'charts':
    case 'review':
      return raw;
    default:
      return 'readiness';
  }
}
