import type { NidhiProfessionalDesignation } from './authority';

export type PolicyCategory =
  | 'STATUTORY_RULE'
  | 'COMPANY_FINANCIAL_POLICY'
  | 'OPERATIONAL_POLICY'
  | 'FINANCIAL_COMPLIANCE_CONFIG';

export const POLICY_CATEGORIES: readonly PolicyCategory[] = [
  'STATUTORY_RULE',
  'COMPANY_FINANCIAL_POLICY',
  'OPERATIONAL_POLICY',
  'FINANCIAL_COMPLIANCE_CONFIG',
] as const;

export const POLICY_CATEGORY_METADATA: Record<
  PolicyCategory,
  {
    code: 'A' | 'B' | 'C' | 'D';
    label: string;
    workflow: string;
    requiresProfessionalReview: boolean;
    supportsStatutoryOverride: boolean;
  }
> = {
  STATUTORY_RULE: {
    code: 'A',
    label: 'Statutory Rules',
    workflow: 'Statutory Default -> Controlled Statutory Override Workflow',
    requiresProfessionalReview: true,
    supportsStatutoryOverride: true,
  },
  COMPANY_FINANCIAL_POLICY: {
    code: 'B',
    label: 'Company Financial Policies',
    workflow: 'Maker -> Statutory Validation -> Checker -> Activation',
    requiresProfessionalReview: false,
    supportsStatutoryOverride: false,
  },
  OPERATIONAL_POLICY: {
    code: 'C',
    label: 'Operational Policies',
    workflow: 'Authorized Maker -> Checker -> Activation',
    requiresProfessionalReview: false,
    supportsStatutoryOverride: false,
  },
  FINANCIAL_COMPLIANCE_CONFIG: {
    code: 'D',
    label: 'Financial and Compliance Configuration',
    workflow: 'Authorized Maker -> Applicable Professional Review -> Checker -> Activation',
    requiresProfessionalReview: true,
    supportsStatutoryOverride: false,
  },
};

export const NIDHI_GOVERNANCE_PERMISSIONS = [
  'policy.view',
  'policy.create',
  'policy.edit_draft',
  'policy.submit',
  'policy.review',
  'policy.approve',
  'policy.activate',
  'policy.revoke',
  'statutory_rule.view',
  'statutory_rule.propose_change',
  'statutory_override.create',
  'statutory_override.submit',
  'statutory_override.financial_review',
  'statutory_override.compliance_review',
  'statutory_override.legal_review',
  'statutory_override.authority_approve',
  'statutory_override.checker_approve',
  'statutory_override.activate',
  'statutory_override.revoke',
  'operational_limits.configure',
  'operational_limits.approve',
  'closure.initiate',
  'closure.review',
  'closure.approve',
  'closure.execute',
] as const;

export type NidhiGovernancePermission = (typeof NIDHI_GOVERNANCE_PERMISSIONS)[number];
export type NidhiGovernancePermissionMap = Record<NidhiGovernancePermission, boolean>;

export type GovernancePermissionInput = {
  staffRole: string;
  isReadOnlyViewer: boolean;
  reviewerRole: 'maker' | 'checker' | null;
  isTeller: boolean;
  isManagementAuthority?: boolean;
  isBranchManager?: boolean;
  branchApprovalLimit?: string | null;
  designations: readonly NidhiProfessionalDesignation[];
  verifiedDesignations: readonly NidhiProfessionalDesignation[];
  isProductionMode: boolean;
};

/**
 * Pure backend RBAC matrix for Zolo-Nidhi V2 policy governance and statutory overrides.
 *
 * Key segregation rules:
 * - System Administrator (superadmin) manages users/settings and views policies,
 *   but does NOT automatically acquire policy approval, company authority override,
 *   checker override, override activation, or closure approval rights.
 * - Chartered Accountant (CA) reviews financial implications only; cannot activate overrides.
 * - Company Secretary (CS) / Compliance Officer reviews statutory compliance only.
 * - Legal Reviewer reviews legal interpretation and exceptional disputes only.
 * - Management Authority proposes policies/limits and records Board-delegated approvals,
 *   but does NOT hold unrestricted checker or statutory activation bypass.
 * - Branch Manager reviews/approves routine closures within delegated branch limits only.
 * - Teller/Cashier executes previously approved payouts and collections only.
 */
export function resolveNidhiGovernancePermissions(
  input: GovernancePermissionInput,
): NidhiGovernancePermissionMap {
  const canMutate = !input.isReadOnlyViewer;
  const isMaker = canMutate && input.reviewerRole === 'maker';
  const isChecker = canMutate && input.reviewerRole === 'checker';
  const isManagement = canMutate && Boolean(input.isManagementAuthority);
  const isBranchManager = canMutate && Boolean(input.isBranchManager);
  const isTeller = canMutate && input.isTeller;

  const activeDesignations = input.isProductionMode
    ? input.verifiedDesignations
    : input.designations;

  const isCa = canMutate && activeDesignations.includes('chartered_accountant');
  const isCsOrCompliance =
    canMutate &&
    (activeDesignations.includes('company_secretary') ||
      activeDesignations.includes('compliance_officer'));
  const isLegal = canMutate && activeDesignations.includes('legal_reviewer');

  return {
    'policy.view': true,
    'policy.create': isMaker || isManagement,
    'policy.edit_draft': isMaker || isManagement,
    'policy.submit': isMaker || isManagement,
    'policy.review': isChecker || isCa || isCsOrCompliance || isLegal,
    'policy.approve': isChecker,
    'policy.activate': isChecker,
    'policy.revoke': isChecker || isManagement,

    'statutory_rule.view': true,
    'statutory_rule.propose_change': isMaker || isManagement,

    'statutory_override.create': isMaker || isManagement,
    'statutory_override.submit': isMaker || isManagement,
    'statutory_override.financial_review': isCa,
    'statutory_override.compliance_review': isCsOrCompliance,
    'statutory_override.legal_review': isLegal,
    'statutory_override.authority_approve': isManagement,
    'statutory_override.checker_approve': isChecker,
    'statutory_override.activate': isChecker,
    'statutory_override.revoke': isChecker || isManagement,

    'operational_limits.configure': isManagement || isMaker,
    'operational_limits.approve': isChecker,

    'closure.initiate': isMaker,
    'closure.review': isChecker || isBranchManager,
    'closure.approve': isChecker || isBranchManager,
    'closure.execute': isTeller,
  };
}

export function assertNidhiGovernancePermission(
  permissions: NidhiGovernancePermissionMap,
  required: NidhiGovernancePermission,
): void {
  if (!permissions[required]) {
    throw new Error(`NIDHI_GOVERNANCE_PERMISSION_DENIED:${required}`);
  }
}

export function describeEffectiveGovernanceRoles(input: {
  staffRole: string;
  reviewerRole: 'maker' | 'checker' | null;
  isTeller: boolean;
  isManagementAuthority?: boolean;
  isBranchManager?: boolean;
  designations: readonly NidhiProfessionalDesignation[];
}): string[] {
  const roles: string[] = [];
  if (input.staffRole === 'superadmin') roles.push('SYSTEM_ADMIN');
  if (input.isManagementAuthority) roles.push('AUTHORIZED_MANAGEMENT');
  if (input.reviewerRole === 'maker') roles.push('MAKER');
  if (input.reviewerRole === 'checker') roles.push('CHECKER');
  if (input.isBranchManager) roles.push('BRANCH_MANAGER');
  if (input.isTeller) roles.push('TELLER');
  for (const designation of input.designations) {
    roles.push(designation.toUpperCase());
  }
  return Array.from(new Set(roles));
}
