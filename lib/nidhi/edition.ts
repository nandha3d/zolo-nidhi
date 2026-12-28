export const COMPANY_POLICIES_PATH = '/company-policies';
export const NIDHI_APP_TYPE = 'microlending';
export const NIDHI_PRODUCT_NAME = 'NidhiCore Finance';
export const NIDHI_WORKSPACE_PATH = '/nidhi';
export const NIDHI_CUSTOMER_APP_PATH = '/nidhi/app';
export const NIDHI_CUSTOMER_MEMBERS_PATH = '/nidhi/app/members';
export const NIDHI_CUSTOMER_SHARES_PATH = '/nidhi/app/shares';
export const NIDHI_CUSTOMER_DEPOSITS_PATH = '/nidhi/app/deposits';
export const NIDHI_CUSTOMER_LENDING_PATH = '/nidhi/app/lending';
export const NIDHI_CUSTOMER_COLLECTIONS_PATH = '/nidhi/app/collections';
export const NIDHI_CUSTOMER_TELLER_PATH = '/nidhi/app/teller';
export const NIDHI_CUSTOMER_ACCOUNTING_PATH = '/nidhi/app/accounting';
export const NIDHI_CUSTOMER_APPROVALS_PATH = '/nidhi/app/approvals';
export const NIDHI_CUSTOMER_COMPLIANCE_PATH = '/nidhi/app/compliance';
export const NIDHI_CUSTOMER_STAFF_PATH = '/nidhi/app/staff';
export const NIDHI_CUSTOMER_SETTINGS_PATH = '/nidhi/app/settings';
export const NIDHI_CUSTOMER_COMPANY_PATH = '/nidhi/app/company';
export const NIDHI_CUSTOMER_COMPANY_SETUP_PATH = '/nidhi/app/company/setup';
export const NIDHI_CUSTOMER_PROFILE_PATH = '/nidhi/app/profile';
export const NIDHI_MEMBER_PORTAL_PATH = '/nidhi/member';
export const NIDHI_MEMBER_PORTAL_LOGIN_PATH = '/nidhi/member/login';
export const NIDHI_MEMBER_PORTAL_API_PATH = '/api/nidhi/member';
export const NIDHI_LOGIN_PATH = '/nidhi/login';
export const NIDHI_POLICY_PATH = '/nidhi/policy';
export const NIDHI_OPERATIONS_PATH = '/nidhi/operations';
export const NIDHI_POLICY_APPROVAL_PATH = '/api/nidhi/policy/approve';
export const NIDHI_LOANS_PATH = '/nidhi/loans';
export const NIDHI_LOANS_COMMAND_PATH = '/api/nidhi/loans';
export const NIDHI_COLLECTIONS_PATH = '/nidhi/collections';
export const NIDHI_COLLECTIONS_COMMAND_PATH = '/api/nidhi/collections';
export const NIDHI_TELLER_PATH = '/nidhi/teller';
export const NIDHI_TELLER_COMMAND_PATH = '/api/nidhi/teller';
export const NIDHI_DIVIDEND_PATH = '/nidhi/dividends';
export const NIDHI_DIVIDEND_COMMAND_PATH = '/api/nidhi/dividends';
export const NIDHI_OPERATIONS_COMMAND_PATH = '/api/nidhi/operations';
export const NIDHI_FORGOT_PASSWORD_PATH = '/nidhi/forgot-password';
export const NIDHI_RESET_PASSWORD_PATH = '/nidhi/reset-password';
export const NIDHI_AUTH_RESET_COMMAND_PATH = '/api/nidhi/auth/password-reset';
export const NIDHI_STAFF_PATH = '/nidhi/staff';
export const NIDHI_STAFF_COMMAND_PATH = '/api/nidhi/staff';
export const NIDHI_ACTIVATION_PATH = '/nidhi/activation';
export const NIDHI_ACTIVATION_COMMAND_PATH = '/api/nidhi/activation';
export const NIDHI_CUSTOMER_CONTEXT_PATH = '/api/nidhi/customer/context';
export const NIDHI_CUSTOMER_MEMBERS_API_PATH = '/api/nidhi/customer/members';
export const NIDHI_CUSTOMER_SHARES_API_PATH = '/api/nidhi/customer/shares';
export const NIDHI_CUSTOMER_DEPOSITS_API_PATH = '/api/nidhi/customer/deposits';
export const NIDHI_CUSTOMER_LENDING_API_PATH = '/api/nidhi/customer/lending';
export const NIDHI_CUSTOMER_COLLECTIONS_API_PATH = '/api/nidhi/customer/collections';
export const NIDHI_CUSTOMER_TELLER_API_PATH = '/api/nidhi/customer/teller';
export const NIDHI_CUSTOMER_FINANCE_API_PATH = '/api/nidhi/customer/finance';
export const NIDHI_CUSTOMER_GOVERNANCE_API_PATH = '/api/nidhi/customer/governance';
export const NIDHI_CUSTOMER_WORKFLOWS_API_PATH = '/api/nidhi/customer/workflows';
export const NIDHI_CUSTOMER_REGULATORY_API_PATH = '/api/nidhi/customer/regulatory';
export const NIDHI_CUSTOMER_STAFF_API_PATH = '/api/nidhi/customer/staff';
export const NIDHI_CUSTOMER_SETTINGS_API_PATH = '/api/nidhi/customer/settings';
export const NIDHI_CUSTOMER_COMPANY_API_PATH = '/api/nidhi/customer/company';
export const NIDHI_CUSTOMER_PHASE1_API_PATH = '/api/nidhi/customer/phase1';
export const NIDHI_CUSTOMER_PHASE2_API_PATH = '/api/nidhi/customer/phase2';
export const NIDHI_CUSTOMER_PHASE3_API_PATH = '/api/nidhi/customer/phase3';
export const NIDHI_CUSTOMER_PHASE4_API_PATH = '/api/nidhi/customer/phase4';
export const NIDHI_CUSTOMER_PHASE5_API_PATH = '/api/nidhi/customer/phase5';
export const NIDHI_CUSTOMER_SANDBOX_PATH = '/nidhi/app/sandbox';
export const NIDHI_CUSTOMER_SANDBOX_API_PATH = '/api/nidhi/customer/sandbox';
export const NIDHI_PAYMENT_WEBHOOK_API_PATH = '/api/nidhi/webhooks/payment';
export const NIDHI_CUSTOMER_PROFILE_API_PATH = '/api/nidhi/customer/profile';
export const NIDHI_CUSTOMER_TOUR_API_PATH = '/api/nidhi/customer/tour';
export const NIDHI_CUSTOMER_WORKSPACE_FLAG = 'nidhi_customer_workspace_enabled';
export const NIDHI_DEVELOPER_LOGIN_PATH = '/login/nidhi-developer';
export const NIDHI_DEVELOPER_CUSTOMERS_PATH = '/admin/nidhi-customers';

type NidhiEdition = Readonly<{
  id: 'NIDHI_CORE';
  environment: 'sandbox';
  tenantId: string;
  origin: string;
}>;

export type NidhiHostedProfile = Readonly<NidhiEdition & {
  workspace: 'hosted_demo';
  demoMode: 'read_only' | 'interactive';
  productionExecutionDisabled: true;
}>;

export type NidhiCustomerProfile =
  | Readonly<NidhiEdition & { workspace: 'local_demo' }>
  | NidhiHostedProfile;

export const NIDHI_HEALTH_PATH = '/api/health';

function isLoopback(host: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(host);
}

function isLocalDevOriginHost(host: string, env: NodeJS.ProcessEnv): boolean {
  if (isLoopback(host)) return true;
  if (env.NODE_ENV === 'production') return false;
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.test$/i.test(host);
}

function configurationError(): never {
  throw new Error('NIDHI_EDITION_CONFIG_INVALID');
}

function parseHostedDbAllowlist(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  const entries = raw.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (entries.some((item) => item === '*' || item.includes('*') || /\s/.test(item))) {
    return new Set();
  }
  return new Set(entries);
}

/** Server-owned hosted demo sandbox profile. Fails closed on any missing or mismatched config. */
export function getNidhiHostedProfile(env: NodeJS.ProcessEnv = process.env): NidhiHostedProfile | null {
  if (env.NIDHI_CUSTOMER_WORKSPACE !== 'hosted_demo') return null;

  const {
    DEPLOYMENT_EDITION,
    NIDHI_ENVIRONMENT,
    NIDHI_TENANT_ID,
    NIDHI_HOSTED_ORIGIN,
    NIDHI_ORIGIN,
    NIDHI_HOSTED_DB_HOST_ALLOWLIST,
    NIDHI_DEMO_MODE,
    DATABASE_URL,
    NODE_ENV,
  } = env;

  if (
    DEPLOYMENT_EDITION !== 'NIDHI_CORE' ||
    NIDHI_ENVIRONMENT !== 'sandbox' ||
    !NIDHI_TENANT_ID ||
    NIDHI_TENANT_ID.trim() !== NIDHI_TENANT_ID ||
    !NIDHI_HOSTED_ORIGIN ||
    !NIDHI_ORIGIN ||
    NIDHI_ORIGIN !== NIDHI_HOSTED_ORIGIN ||
    !DATABASE_URL ||
    (NIDHI_DEMO_MODE !== 'read_only' && NIDHI_DEMO_MODE !== 'interactive') ||
    (NODE_ENV !== undefined && !['production', 'development', 'test'].includes(NODE_ENV))
  ) {
    configurationError();
  }

  let origin: URL;
  let database: URL;
  try {
    origin = new URL(NIDHI_HOSTED_ORIGIN);
    database = new URL(DATABASE_URL);
  } catch {
    configurationError();
  }

  const allowlist = parseHostedDbAllowlist(NIDHI_HOSTED_DB_HOST_ALLOWLIST);
  const dbHost = database.hostname.toLowerCase();
  if (
    origin.protocol !== 'https:' ||
    origin.origin !== NIDHI_HOSTED_ORIGIN ||
    origin.username ||
    origin.password ||
    database.protocol !== 'mysql:' ||
    !/^\/nidhi_sandbox_[a-z0-9_]+$/.test(database.pathname) ||
    !allowlist.has(dbHost)
  ) {
    configurationError();
  }

  return {
    id: 'NIDHI_CORE',
    environment: 'sandbox',
    tenantId: NIDHI_TENANT_ID,
    origin: origin.origin,
    workspace: 'hosted_demo',
    demoMode: NIDHI_DEMO_MODE,
    productionExecutionDisabled: true,
  };
}

/** Server-owned deployment configuration. An absent edition preserves the existing deployment. */
export function getNidhiEdition(env: NodeJS.ProcessEnv = process.env): NidhiEdition | null {
  if (env.NIDHI_CUSTOMER_WORKSPACE === 'hosted_demo') {
    const hosted = getNidhiHostedProfile(env);
    return hosted ? { id: hosted.id, environment: hosted.environment, tenantId: hosted.tenantId, origin: hosted.origin } : null;
  }
  const { DEPLOYMENT_EDITION, NIDHI_ENVIRONMENT, NIDHI_TENANT_ID, NIDHI_ORIGIN, DATABASE_URL } = env;
  // The regular host serves the isolated manual-bank API, never a sandbox edition.
  if (DEPLOYMENT_EDITION === 'ZOLOFUND' && NIDHI_ENVIRONMENT === 'production' &&
      env.NODE_ENV === 'production' && env.NIDHI_MANUAL_BANK_OPERATIONS === 'true' &&
      env.NIDHI_POLICY_ADMIN_TENANT_ID && !NIDHI_TENANT_ID && !NIDHI_ORIGIN && !env.NIDHI_CUSTOMER_WORKSPACE) return null;
  if (DEPLOYMENT_EDITION === undefined || DEPLOYMENT_EDITION === 'ZOLOFUND') {
    if (NIDHI_ENVIRONMENT !== undefined || NIDHI_TENANT_ID !== undefined || NIDHI_ORIGIN !== undefined) {
      configurationError();
    }
    return null;
  }
  if (DEPLOYMENT_EDITION !== 'NIDHI_CORE' || NIDHI_ENVIRONMENT !== 'sandbox' ||
      !NIDHI_TENANT_ID || NIDHI_TENANT_ID.trim() !== NIDHI_TENANT_ID || !NIDHI_ORIGIN || !DATABASE_URL) {
    configurationError();
  }

  let origin: URL;
  let database: URL;
  try {
    origin = new URL(NIDHI_ORIGIN);
    database = new URL(DATABASE_URL);
  } catch {
    configurationError();
  }
  if (!['http:', 'https:'].includes(origin.protocol) || !isLocalDevOriginHost(origin.hostname, env) ||
      origin.origin !== NIDHI_ORIGIN || !isLoopback(database.hostname) ||
      database.protocol !== 'mysql:' || !/^\/nidhi_sandbox_[a-z0-9_]+$/.test(database.pathname)) {
    configurationError();
  }
  return { id: 'NIDHI_CORE', environment: 'sandbox', tenantId: NIDHI_TENANT_ID, origin: origin.origin };
}

/** Local or hosted customer previews inherit the sandbox deployment boundary. */
export function getNidhiCustomerProfile(env: NodeJS.ProcessEnv = process.env): NidhiCustomerProfile | null {
  if (env.NIDHI_CUSTOMER_WORKSPACE === 'hosted_demo') {
    return getNidhiHostedProfile(env);
  }
  if (env.NIDHI_CUSTOMER_WORKSPACE !== 'local_demo' ||
      (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test')) return null;
  const edition = getNidhiEdition(env);
  return edition ? { ...edition, workspace: 'local_demo' as const } : null;
}

export function isNidhiSandboxRuntimeAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  const edition = getNidhiEdition(env);
  if (!edition) return false;
  if (env.NODE_ENV !== 'production') return true;
  return Boolean(getNidhiHostedProfile(env));
}

export function isNidhiSandboxLedgerWriteAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isNidhiSandboxRuntimeAllowed(env)) return false;
  const hosted = getNidhiHostedProfile(env);
  if (hosted) return hosted.demoMode === 'interactive';
  return true;
}

export function getNidhiWorkspaceLandingPath() {
  return getNidhiCustomerProfile() ? NIDHI_CUSTOMER_APP_PATH : NIDHI_WORKSPACE_PATH;
}

export function isNidhiCustomerHttpRoute(path: string, method: string) {
  if (path === COMPANY_POLICIES_PATH) return ['GET','HEAD','POST'].includes(method) && Boolean(getNidhiCustomerProfile());
  return ((method === 'GET' || method === 'HEAD') && [
    NIDHI_CUSTOMER_APP_PATH,
    NIDHI_CUSTOMER_MEMBERS_PATH,
    NIDHI_CUSTOMER_SHARES_PATH,
    NIDHI_CUSTOMER_DEPOSITS_PATH,
    NIDHI_CUSTOMER_LENDING_PATH,
    NIDHI_CUSTOMER_COLLECTIONS_PATH,
    NIDHI_CUSTOMER_TELLER_PATH,
    NIDHI_CUSTOMER_ACCOUNTING_PATH,
    NIDHI_CUSTOMER_APPROVALS_PATH,
    NIDHI_CUSTOMER_COMPLIANCE_PATH,
    NIDHI_CUSTOMER_STAFF_PATH,
    NIDHI_CUSTOMER_COMPANY_PATH,
    NIDHI_CUSTOMER_SETTINGS_PATH,
    NIDHI_CUSTOMER_COMPANY_SETUP_PATH,
    NIDHI_CUSTOMER_SANDBOX_PATH,
    NIDHI_CUSTOMER_PROFILE_PATH,
    NIDHI_CUSTOMER_CONTEXT_PATH,
    NIDHI_CUSTOMER_MEMBERS_API_PATH,
    NIDHI_CUSTOMER_SHARES_API_PATH,
    NIDHI_CUSTOMER_DEPOSITS_API_PATH,
    NIDHI_CUSTOMER_LENDING_API_PATH,
    NIDHI_CUSTOMER_COLLECTIONS_API_PATH,
    NIDHI_CUSTOMER_TELLER_API_PATH,
    NIDHI_CUSTOMER_FINANCE_API_PATH,
    NIDHI_CUSTOMER_GOVERNANCE_API_PATH,
    NIDHI_CUSTOMER_WORKFLOWS_API_PATH,
    NIDHI_CUSTOMER_REGULATORY_API_PATH,
    NIDHI_CUSTOMER_STAFF_API_PATH,
    NIDHI_CUSTOMER_COMPANY_API_PATH,
    NIDHI_CUSTOMER_SETTINGS_API_PATH,
    NIDHI_CUSTOMER_PHASE1_API_PATH,
    NIDHI_CUSTOMER_PHASE2_API_PATH,
    NIDHI_CUSTOMER_PHASE3_API_PATH,
    NIDHI_CUSTOMER_PHASE4_API_PATH,
    NIDHI_CUSTOMER_PHASE5_API_PATH,
    NIDHI_CUSTOMER_SANDBOX_API_PATH,
    NIDHI_CUSTOMER_PROFILE_API_PATH,
    NIDHI_CUSTOMER_TOUR_API_PATH,
    NIDHI_LOGIN_PATH,
    NIDHI_FORGOT_PASSWORD_PATH,
    NIDHI_RESET_PASSWORD_PATH,
    NIDHI_MEMBER_PORTAL_PATH,
    NIDHI_MEMBER_PORTAL_LOGIN_PATH,
    NIDHI_MEMBER_PORTAL_API_PATH,
  ].includes(path)) ||
    (method === 'POST' && [
      NIDHI_MEMBER_PORTAL_API_PATH,
      NIDHI_AUTH_RESET_COMMAND_PATH,
      NIDHI_CUSTOMER_MEMBERS_API_PATH,
      NIDHI_CUSTOMER_SHARES_API_PATH,
      NIDHI_CUSTOMER_DEPOSITS_API_PATH,
      NIDHI_CUSTOMER_LENDING_API_PATH,
      NIDHI_CUSTOMER_COLLECTIONS_API_PATH,
      NIDHI_CUSTOMER_TELLER_API_PATH,
      NIDHI_CUSTOMER_FINANCE_API_PATH,
      NIDHI_CUSTOMER_GOVERNANCE_API_PATH,
      NIDHI_CUSTOMER_WORKFLOWS_API_PATH,
      NIDHI_CUSTOMER_REGULATORY_API_PATH,
      NIDHI_CUSTOMER_STAFF_API_PATH,
      NIDHI_CUSTOMER_COMPANY_API_PATH,
      NIDHI_CUSTOMER_SETTINGS_API_PATH,
      NIDHI_CUSTOMER_PHASE1_API_PATH,
      NIDHI_CUSTOMER_PHASE2_API_PATH,
      NIDHI_CUSTOMER_PHASE3_API_PATH,
      NIDHI_CUSTOMER_PHASE4_API_PATH,
    NIDHI_CUSTOMER_PHASE5_API_PATH,
      NIDHI_CUSTOMER_SANDBOX_API_PATH,
      NIDHI_PAYMENT_WEBHOOK_API_PATH,
      NIDHI_CUSTOMER_PROFILE_API_PATH,
    NIDHI_CUSTOMER_TOUR_API_PATH,
    ].includes(path)) ||
    isNidhiWebAuthRoute(path, method);
}

export function isNidhiStaffScope(
  edition: NidhiEdition,
  scope: { tenantId?: string | null; appType?: string | null; role?: string | null },
): boolean {
  return scope.tenantId === edition.tenantId && scope.appType === NIDHI_APP_TYPE &&
    (scope.role === 'superadmin' || scope.role === 'admin' || scope.role === 'agent');
}

const mobileSessionWrites = new Set([
  '/api/v1/auth/login', '/api/v1/auth/refresh', '/api/v1/auth/logout',
]);
const mobileReads = new Set([
  '/api/v1/auth/me', '/api/v1/auth/me/branches', '/api/v1/customers', '/api/v1/loans',
  '/api/v1/nidhi/members',
  '/api/v1/nidhi/deposits',
  '/api/v1/nidhi/maturities',
  '/api/v1/nidhi/accrual-corrections',
  '/api/v1/nidhi/settlements',
  '/api/v1/nidhi/payouts',
  '/api/v1/nidhi/banking',
  '/api/v1/nidhi/share-lifecycle',
]);
const mobileDetail = /^\/api\/v1\/(customers|loans)\/[\w-]+$/;
const recurringScheduleRead = /^\/api\/v1\/nidhi\/deposits\/[a-z0-9]{1,32}\/schedule$/;
const nidhiPreview = /^\/api\/v1\/nidhi\/(loans\/quote|collections\/quote|teller\/day-close-preview|compliance\/snapshot|approvals\/evaluate)$/;
const webAuthReads = new Set(['/api/auth/csrf', '/api/auth/providers', '/api/auth/session']);
const webAuthWrites = new Set(['/api/auth/callback/credentials', '/api/auth/signout']);

export function isNidhiWebAuthRoute(path: string, method: string): boolean {
  return (method === 'GET' && webAuthReads.has(path)) || (method === 'POST' && webAuthWrites.has(path));
}

export function isNidhiWorkspaceRoute(path: string, method: string): boolean {
  if (path === COMPANY_POLICIES_PATH) return ['GET','HEAD','POST'].includes(method) && Boolean(getNidhiCustomerProfile());
  if (path === NIDHI_MEMBER_PORTAL_PATH || path === NIDHI_MEMBER_PORTAL_LOGIN_PATH) {
    return (method === 'GET' || method === 'HEAD') && Boolean(getNidhiCustomerProfile());
  }
  if (path === NIDHI_MEMBER_PORTAL_API_PATH) {
    return (method === 'GET' || method === 'HEAD' || method === 'POST') && Boolean(getNidhiCustomerProfile());
  }
  if ([
    NIDHI_CUSTOMER_CONTEXT_PATH,
    NIDHI_CUSTOMER_APP_PATH,
    NIDHI_CUSTOMER_MEMBERS_PATH,
    NIDHI_CUSTOMER_SHARES_PATH,
    NIDHI_CUSTOMER_DEPOSITS_PATH,
    NIDHI_CUSTOMER_LENDING_PATH,
    NIDHI_CUSTOMER_COLLECTIONS_PATH,
    NIDHI_CUSTOMER_TELLER_PATH,
    NIDHI_CUSTOMER_ACCOUNTING_PATH,
    NIDHI_CUSTOMER_APPROVALS_PATH,
    NIDHI_CUSTOMER_COMPLIANCE_PATH,
    NIDHI_CUSTOMER_STAFF_PATH,
    NIDHI_CUSTOMER_COMPANY_PATH,
    NIDHI_CUSTOMER_SETTINGS_PATH,
    NIDHI_CUSTOMER_COMPANY_SETUP_PATH,
    NIDHI_CUSTOMER_SANDBOX_PATH,
    NIDHI_CUSTOMER_PROFILE_PATH,
  ].includes(path)) {
    return (method === 'GET' || method === 'HEAD') && Boolean(getNidhiCustomerProfile());
  }
  if ([
    NIDHI_CUSTOMER_MEMBERS_API_PATH,
    NIDHI_CUSTOMER_SHARES_API_PATH,
    NIDHI_CUSTOMER_DEPOSITS_API_PATH,
    NIDHI_CUSTOMER_LENDING_API_PATH,
    NIDHI_CUSTOMER_COLLECTIONS_API_PATH,
    NIDHI_CUSTOMER_TELLER_API_PATH,
    NIDHI_CUSTOMER_FINANCE_API_PATH,
    NIDHI_CUSTOMER_GOVERNANCE_API_PATH,
    NIDHI_CUSTOMER_WORKFLOWS_API_PATH,
    NIDHI_CUSTOMER_REGULATORY_API_PATH,
    NIDHI_CUSTOMER_STAFF_API_PATH,
    NIDHI_CUSTOMER_COMPANY_API_PATH,
    NIDHI_CUSTOMER_SETTINGS_API_PATH,
    NIDHI_CUSTOMER_PHASE1_API_PATH,
    NIDHI_CUSTOMER_PHASE2_API_PATH,
    NIDHI_CUSTOMER_PHASE3_API_PATH,
    NIDHI_CUSTOMER_PHASE4_API_PATH,
    NIDHI_CUSTOMER_PHASE5_API_PATH,
    NIDHI_CUSTOMER_SANDBOX_API_PATH,
    NIDHI_CUSTOMER_PROFILE_API_PATH,
    NIDHI_CUSTOMER_TOUR_API_PATH,
  ].includes(path)) {
    return (method === 'GET' || method === 'HEAD' || method === 'POST') && Boolean(getNidhiCustomerProfile());
  }
  if (path === NIDHI_PAYMENT_WEBHOOK_API_PATH) {
    return method === 'POST' && Boolean(getNidhiCustomerProfile());
  }
  return ((method === 'GET' || method === 'HEAD') &&
    [
      NIDHI_WORKSPACE_PATH,
      NIDHI_LOGIN_PATH,
      NIDHI_FORGOT_PASSWORD_PATH,
      NIDHI_RESET_PASSWORD_PATH,
      NIDHI_POLICY_PATH,
      NIDHI_OPERATIONS_PATH,
      NIDHI_DIVIDEND_PATH,
      NIDHI_LOANS_PATH,
      NIDHI_COLLECTIONS_PATH,
      NIDHI_TELLER_PATH,
      NIDHI_STAFF_PATH,
      NIDHI_ACTIVATION_PATH,
    ].includes(path)) ||
    (method === 'POST' && [
      NIDHI_POLICY_APPROVAL_PATH,
      NIDHI_DIVIDEND_COMMAND_PATH,
      NIDHI_OPERATIONS_COMMAND_PATH,
      NIDHI_LOANS_COMMAND_PATH,
      NIDHI_COLLECTIONS_COMMAND_PATH,
      NIDHI_TELLER_COMMAND_PATH,
      NIDHI_AUTH_RESET_COMMAND_PATH,
      NIDHI_STAFF_COMMAND_PATH,
      NIDHI_ACTIVATION_COMMAND_PATH,
    ].includes(path));
}

/** Default-deny HTTP surface. Authentication and scope are checked at each entry point. */
export function isNidhiSandboxRoute(path: string, method: string): boolean {
  const detail = mobileDetail.test(path) && !['/api/v1/loans/calculate', '/api/v1/loans/funding'].includes(path);
  return ((method === 'GET' || method === 'HEAD') &&
    (mobileReads.has(path) || detail || recurringScheduleRead.test(path))) ||
    (method === 'POST' && (mobileSessionWrites.has(path) || nidhiPreview.test(path))) ||
    isNidhiWebAuthRoute(path, method) || isNidhiWorkspaceRoute(path, method);
}

const capabilities = {
  customersRead: true,
  loansRead: true,
  membershipWrite: false,
  depositWrite: false,
  loanOrigination: false,
  repayments: false,
  settlement: false,
  payouts: false,
  bankingExport: false,
  migrationActivation: false,
} as const;

export function hasNidhiSandboxCapability(capability: string): boolean {
  return Object.hasOwn(capabilities, capability) && capabilities[capability as keyof typeof capabilities];
}

export function nidhiSandboxAccess(membersRead = false) {
  return {
    edition: 'NIDHI_CORE',
    productName: NIDHI_PRODUCT_NAME,
    enabledModules: membersRead ? ['customers', 'loans', 'nidhi-members', 'nidhi-deposits'] : ['customers', 'loans'],
    capabilities: { ...capabilities, membersRead, depositsRead: membersRead },
    gpsTrackingEnabled: false,
    npaEnabled: false,
    kycEnabled: false,
    bureauEnabled: false,
    premiumAccountingEnabled: false,
    whatsappSmsEnabled: false,
    foreclosureEnabled: false,
    receiptPdfAllowed: false,
    nachEnabled: false,
    bypassLoanApproval: false,
  };
}

export function assertLegacyLoanFundingAllowed(): void {
  if (getNidhiEdition()) throw new Error('NIDHI_LEGACY_LOAN_FUNDING_DISABLED');
}
