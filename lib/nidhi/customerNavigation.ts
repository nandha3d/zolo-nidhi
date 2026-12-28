import type { getDictionarySync } from '@/lib/i18n';
import {
  NIDHI_CUSTOMER_ACCOUNTING_PATH,
  NIDHI_CUSTOMER_APP_PATH,
  NIDHI_CUSTOMER_APPROVALS_PATH,
  NIDHI_CUSTOMER_COLLECTIONS_PATH,
  NIDHI_CUSTOMER_COMPANY_PATH,
  NIDHI_CUSTOMER_COMPANY_SETUP_PATH,
  NIDHI_CUSTOMER_COMPLIANCE_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_CUSTOMER_MEMBERS_PATH,
  NIDHI_CUSTOMER_PROFILE_PATH,
  NIDHI_CUSTOMER_SANDBOX_PATH,
  NIDHI_CUSTOMER_SHARES_PATH,
  NIDHI_CUSTOMER_SETTINGS_PATH,
  NIDHI_CUSTOMER_STAFF_PATH,
  NIDHI_CUSTOMER_TELLER_PATH,
} from './edition';
import { isProductionFinancialExecutionEnabled } from './execution/router';

export type NidhiCustomerCapabilities = {
  viewDashboard: boolean;
  viewMembers: boolean;
  viewShares: boolean;
  viewDeposits: boolean;
  viewLending: boolean;
  viewCollections: boolean;
  viewTeller: boolean;
  viewFinance: boolean;
  viewGovernance: boolean;
  manageProfile: boolean;
  adminStaff: boolean;
  adminCompany: boolean;
};

export type NidhiNavigationRoleContext = {
  role: string;
  reviewer: 'maker' | 'checker' | null;
  teller: boolean;
  isReadOnlyViewer: boolean;
  settingsEnabled?: boolean;
};

function withPhase(base: string, phase: string, scopeQuery: string): string {
  const qs = scopeQuery ? scopeQuery.replace(/^\?/, '') : '';
  return `${base}?phase=${phase}${qs ? `&${qs}` : ''}`;
}

export function getNidhiCustomerNavigation(
  dict: ReturnType<typeof getDictionarySync>,
  capabilities: NidhiCustomerCapabilities,
  scopeQuery: string,
  roleContext?: NidhiNavigationRoleContext,
) {
  const sections = [];
  const mainItems = [];
  if (capabilities.viewDashboard) {
    mainItems.push({ href: NIDHI_CUSTOMER_APP_PATH + scopeQuery, label: dict.sidebar.dashboard, icon: 'dashboard' });
  }
  if (capabilities.viewMembers) {
    mainItems.push({ href: NIDHI_CUSTOMER_MEMBERS_PATH + scopeQuery, label: dict.nidhi.customerNavMembers, icon: 'groups' });
  }
  if (capabilities.viewShares) {
    mainItems.push({ href: NIDHI_CUSTOMER_SHARES_PATH + scopeQuery, label: dict.nidhi.customerNavShares, icon: 'pie_chart' });
  }
  if (capabilities.viewDeposits) {
    mainItems.push({ href: NIDHI_CUSTOMER_DEPOSITS_PATH + scopeQuery, label: dict.nidhi.customerNavDeposits, icon: 'savings' });
  }
  if (capabilities.viewLending) {
    mainItems.push({ href: NIDHI_CUSTOMER_LENDING_PATH + scopeQuery, label: dict.nidhi.customerNavLending, icon: 'account_balance_wallet' });
  }
  if (capabilities.viewCollections) {
    mainItems.push({ href: NIDHI_CUSTOMER_COLLECTIONS_PATH + scopeQuery, label: dict.nidhi.customerNavCollections, icon: 'receipt_long' });
  }
  if (capabilities.viewTeller) {
    mainItems.push({ href: NIDHI_CUSTOMER_TELLER_PATH + scopeQuery, label: dict.nidhi.customerNavTeller, icon: 'point_of_sale' });
  }
  if (mainItems.length > 0) {
    sections.push({ label: dict.sidebar.sections.main, items: mainItems });
  }
  const insightsItems = [];
  if (capabilities.viewFinance) {
    insightsItems.push({ href: NIDHI_CUSTOMER_ACCOUNTING_PATH + scopeQuery, label: dict.nidhi.customerNavAccounting, icon: 'account_balance' });
  }
  if (capabilities.viewGovernance) {
    insightsItems.push({ href: NIDHI_CUSTOMER_APPROVALS_PATH + scopeQuery, label: dict.nidhi.customerNavApprovals, icon: 'fact_check' });
    insightsItems.push({ href: NIDHI_CUSTOMER_COMPLIANCE_PATH + scopeQuery, label: dict.nidhi.customerNavCompliance, icon: 'gavel' });
  }
  if (insightsItems.length > 0) {
    sections.push({ label: dict.sidebar.sections.insights, items: insightsItems });
  }
  const isTellerOnly = Boolean(
    roleContext &&
      roleContext.role === 'agent' &&
      roleContext.teller &&
      !roleContext.reviewer &&
      !capabilities.adminCompany &&
      !roleContext.isReadOnlyViewer,
  );
  const managementItems = [];
  if ((capabilities.viewGovernance || capabilities.adminCompany) && !isTellerOnly) {
    const setupChildren = [
      ...(capabilities.adminCompany
        ? [{ href: NIDHI_CUSTOMER_COMPANY_PATH + scopeQuery, label: dict.nidhi.customerNavCompany, icon: 'domain' }]
        : []),
      { href: withPhase(NIDHI_CUSTOMER_COMPANY_SETUP_PATH, '1', scopeQuery), label: dict.nidhi.ph2PhaseSwitch1, icon: 'gavel' },
      { href: withPhase(NIDHI_CUSTOMER_COMPANY_SETUP_PATH, '2', scopeQuery), label: dict.nidhi.ph2PhaseSwitch2, icon: 'account_tree' },
      { href: withPhase(NIDHI_CUSTOMER_COMPANY_SETUP_PATH, '3', scopeQuery), label: dict.nidhi.ph3NavFinancialPolicies, icon: 'policy' },
      { href: withPhase(NIDHI_CUSTOMER_COMPANY_SETUP_PATH, '4', scopeQuery), label: dict.nidhi.ph4NavProductsLifecycle, icon: 'inventory_2' },
      { href: withPhase(NIDHI_CUSTOMER_COMPANY_SETUP_PATH, '5', scopeQuery), label: dict.nidhi.ph5NavReadiness, icon: 'fact_check' },
    ];
    managementItems.push({
      href: NIDHI_CUSTOMER_COMPANY_SETUP_PATH + scopeQuery,
      label: dict.nidhi.ph1NavCompanySetup,
      icon: 'verified_user',
      children: setupChildren,
    });
  }
  if ((capabilities.viewGovernance || capabilities.adminCompany) && !isProductionFinancialExecutionEnabled()) {
    managementItems.push({ href: NIDHI_CUSTOMER_SANDBOX_PATH + scopeQuery, label: dict.nidhi.sbxNavTitle, icon: 'science' });
  }
  if (capabilities.adminStaff) {
    managementItems.push({ href: NIDHI_CUSTOMER_STAFF_PATH + scopeQuery, label: dict.nidhi.customerNavStaff, icon: 'badge' });
  }
  if (roleContext?.settingsEnabled && capabilities.adminCompany && roleContext.role === 'superadmin') {
    managementItems.push({ href: NIDHI_CUSTOMER_SETTINGS_PATH + scopeQuery, label: dict.sidebar.settings, icon: 'settings' });
  }
  if (managementItems.length > 0) {
    sections.push({ label: dict.sidebar.sections.management, items: managementItems });
  }
  if (capabilities.manageProfile) {
    sections.push({
      label: dict.sidebar.sections.account,
      items: [{ href: NIDHI_CUSTOMER_PROFILE_PATH + scopeQuery, label: dict.nidhi.customerNavProfile, icon: 'manage_accounts' }],
    });
  }
  return sections;
}
