import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertNidhiGovernancePermission,
  describeEffectiveGovernanceRoles,
  POLICY_CATEGORIES,
  POLICY_CATEGORY_METADATA,
  resolveNidhiGovernancePermissions,
} from '@/lib/nidhi/governancePermissions';
import {
  areRequiredProfessionalReviewsComplete,
  computeOverrideCanonicalDigest,
  createOverrideInputSchema,
  evaluateOverrideComplianceStatus,
  OVERRIDE_SUBJECTS,
  resolveRequiredProfessionalReviews,
  validateOverrideTransition,
  type ProfessionalReviewEvidenceEntry,
} from '@/lib/nidhi/regulatory/statutoryOverride';
import { selectApplicableOverride, type OverrideMatchCandidate } from '@/lib/nidhi/regulatory/policyResolver';
import { detectClosureStatutoryConflicts } from '@/lib/nidhi/deposits/closureEvidence';
import {
  CLOSURE_SLAB_OVERRIDE_CODE,
  CLOSURE_SLAB_OVERRIDE_SUBJECT,
  closureSlabChartSchema,
  pickInclusiveLowerFirstSlab,
} from '@/lib/nidhi/deposits/closureGovernance';
import {
  assertSettlementOverrideLiveEligible,
  buildClosureComparisonPreview,
} from '@/lib/nidhi/deposits/settlement';
import {
  evaluateLoanForeclosurePreview,
  evaluateOperationalApprovalAuthority,
  loanForeclosurePolicyPayloadSchema,
  operationalApprovalLimitsPayloadSchema,
} from '@/lib/nidhi/governanceOperationalPolicies';

test('RBAC: System Administrator does not automatically bypass financial or override approvals', () => {
  const perms = resolveNidhiGovernancePermissions({
    staffRole: 'superadmin',
    isReadOnlyViewer: false,
    reviewerRole: null,
    isTeller: false,
    designations: [],
    verifiedDesignations: [],
    isProductionMode: false,
  });

  assert.equal(perms['policy.view'], true);
  assert.equal(perms['statutory_rule.view'], true);
  assert.equal(perms['policy.approve'], false);
  assert.equal(perms['statutory_override.create'], false);
  assert.equal(perms['statutory_override.authority_approve'], false);
  assert.equal(perms['statutory_override.checker_approve'], false);
  assert.equal(perms['statutory_override.activate'], false);
  assert.equal(perms['closure.approve'], false);
  assert.throws(
    () => assertNidhiGovernancePermission(perms, 'statutory_override.activate'),
    /NIDHI_GOVERNANCE_PERMISSION_DENIED:statutory_override\.activate/,
  );
});

test('RBAC: Maker creates and submits policies/overrides but cannot approve or activate', () => {
  const perms = resolveNidhiGovernancePermissions({
    staffRole: 'admin',
    isReadOnlyViewer: false,
    reviewerRole: 'maker',
    isTeller: false,
    designations: [],
    verifiedDesignations: [],
    isProductionMode: false,
  });
  assert.equal(perms['policy.create'], true);
  assert.equal(perms['policy.submit'], true);
  assert.equal(perms['policy.approve'], false);
  assert.equal(perms['statutory_override.create'], true);
  assert.equal(perms['statutory_override.checker_approve'], false);
  assert.equal(perms['statutory_override.activate'], false);
  assert.equal(perms['closure.initiate'], true);
  assert.equal(perms['closure.approve'], false);
});

test('RBAC: Checker approves valid policies and overrides but cannot create drafts or run CA/Legal reviews', () => {
  const perms = resolveNidhiGovernancePermissions({
    staffRole: 'admin',
    isReadOnlyViewer: false,
    reviewerRole: 'checker',
    isTeller: false,
    designations: [],
    verifiedDesignations: [],
    isProductionMode: false,
  });
  assert.equal(perms['policy.create'], false);
  assert.equal(perms['policy.approve'], true);
  assert.equal(perms['statutory_override.checker_approve'], true);
  assert.equal(perms['statutory_override.authority_approve'], false);
  assert.equal(perms['statutory_override.financial_review'], false);
  assert.equal(perms['statutory_override.compliance_review'], false);
  assert.equal(perms['statutory_override.legal_review'], false);
});

test('RBAC: CA, CS/Compliance, Legal, Management, Branch Manager, and Teller stay strictly segregated', () => {
  const caPerms = resolveNidhiGovernancePermissions({
    staffRole: 'admin',
    isReadOnlyViewer: false,
    reviewerRole: null,
    isTeller: false,
    designations: ['chartered_accountant'],
    verifiedDesignations: ['chartered_accountant'],
    isProductionMode: true,
  });
  assert.equal(caPerms['statutory_override.financial_review'], true);
  assert.equal(caPerms['statutory_override.compliance_review'], false);
  assert.equal(caPerms['statutory_override.activate'], false);
  assert.equal(caPerms['closure.approve'], false);

  const caUnverifiedProd = resolveNidhiGovernancePermissions({
    staffRole: 'admin',
    isReadOnlyViewer: false,
    reviewerRole: null,
    isTeller: false,
    designations: ['chartered_accountant'],
    verifiedDesignations: [],
    isProductionMode: true,
  });
  assert.equal(caUnverifiedProd['statutory_override.financial_review'], false);

  const csPerms = resolveNidhiGovernancePermissions({
    staffRole: 'admin',
    isReadOnlyViewer: false,
    reviewerRole: null,
    isTeller: false,
    designations: ['company_secretary'],
    verifiedDesignations: ['company_secretary'],
    isProductionMode: false,
  });
  assert.equal(csPerms['statutory_override.compliance_review'], true);
  assert.equal(csPerms['statutory_override.legal_review'], false);

  const legalPerms = resolveNidhiGovernancePermissions({
    staffRole: 'admin',
    isReadOnlyViewer: false,
    reviewerRole: null,
    isTeller: false,
    designations: ['legal_reviewer'],
    verifiedDesignations: ['legal_reviewer'],
    isProductionMode: false,
  });
  assert.equal(legalPerms['statutory_override.legal_review'], true);
  assert.equal(legalPerms['statutory_override.activate'], false);

  const mgmtPerms = resolveNidhiGovernancePermissions({
    staffRole: 'admin',
    isReadOnlyViewer: false,
    reviewerRole: null,
    isTeller: false,
    isManagementAuthority: true,
    designations: [],
    verifiedDesignations: [],
    isProductionMode: false,
  });
  assert.equal(mgmtPerms['statutory_override.authority_approve'], true);
  assert.equal(mgmtPerms['operational_limits.configure'], true);
  assert.equal(mgmtPerms['statutory_override.checker_approve'], false);
  assert.equal(mgmtPerms['statutory_override.activate'], false);

  const bmPerms = resolveNidhiGovernancePermissions({
    staffRole: 'admin',
    isReadOnlyViewer: false,
    reviewerRole: null,
    isTeller: false,
    isBranchManager: true,
    designations: [],
    verifiedDesignations: [],
    isProductionMode: false,
  });
  assert.equal(bmPerms['closure.review'], true);
  assert.equal(bmPerms['closure.approve'], true);
  assert.equal(bmPerms['policy.create'], false);
  assert.equal(bmPerms['policy.approve'], false);
  assert.equal(bmPerms['statutory_override.create'], false);

  const tellerPerms = resolveNidhiGovernancePermissions({
    staffRole: 'agent',
    isReadOnlyViewer: false,
    reviewerRole: null,
    isTeller: true,
    designations: [],
    verifiedDesignations: [],
    isProductionMode: false,
  });
  assert.equal(tellerPerms['closure.execute'], true);
  assert.equal(tellerPerms['closure.approve'], false);
  assert.equal(tellerPerms['policy.create'], false);
  assert.equal(tellerPerms['statutory_override.create'], false);

  const roles = describeEffectiveGovernanceRoles({
    staffRole: 'admin',
    reviewerRole: null,
    isTeller: false,
    isManagementAuthority: true,
    designations: ['chartered_accountant'],
  });
  assert.deepEqual(roles, ['AUTHORIZED_MANAGEMENT', 'CHARTERED_ACCOUNTANT']);
  assert.equal(POLICY_CATEGORIES.length, 4);
  assert.equal(POLICY_CATEGORY_METADATA.STATUTORY_RULE.code, 'A');
});

test('Professional review routing covers all 9 statutory override subjects', () => {
  assert.equal(OVERRIDE_SUBJECTS.length, 9);
  assert.deepEqual(resolveRequiredProfessionalReviews('PREMATURE_CLOSURE_STATUTORY'), ['CS_OR_LEGAL']);
  assert.deepEqual(resolveRequiredProfessionalReviews('STATUTORY_INTEREST_ELIGIBILITY'), ['CS_OR_LEGAL', 'CA']);
  assert.deepEqual(resolveRequiredProfessionalReviews('DEPOSIT_INTEREST_RATE'), ['CS_OR_COMPLIANCE', 'CA']);
  assert.deepEqual(resolveRequiredProfessionalReviews('AUDITED_NOF_BASIS'), ['CA']);
  assert.deepEqual(resolveRequiredProfessionalReviews('DEPOSIT_TO_NOF_RATIO'), ['CA', 'CS_OR_COMPLIANCE']);
  assert.deepEqual(resolveRequiredProfessionalReviews('LOAN_EXPOSURE_LIMITS'), ['CA', 'CS_OR_COMPLIANCE']);
  assert.deepEqual(resolveRequiredProfessionalReviews('TAX_AND_TDS_BASIS'), ['CA']);
  assert.deepEqual(resolveRequiredProfessionalReviews('REGULATORY_INTERPRETATION'), ['CS_OR_LEGAL']);
  assert.deepEqual(resolveRequiredProfessionalReviews('EXCEPTIONAL_DEATH_CLAIM'), ['LEGAL_OR_CS']);
});

test('Override workflow state machine and compliance status stay separated', () => {
  assert.equal(validateOverrideTransition('DRAFT', 'SUBMITTED'), true);
  assert.equal(validateOverrideTransition('DRAFT', 'ACTIVE'), false);
  assert.equal(validateOverrideTransition('PROFESSIONAL_REVIEW', 'ACTIVE'), false);
  assert.equal(validateOverrideTransition('COMPANY_AUTHORITY_APPROVAL', 'APPROVED'), false);
  assert.equal(validateOverrideTransition('APPROVED', 'ACTIVE'), true);
  assert.equal(validateOverrideTransition('ACTIVE', 'REVOKED'), true);
  assert.equal(validateOverrideTransition('REVOKED', 'ACTIVE'), false);

  const validCsReview: ProfessionalReviewEvidenceEntry = {
    id: 'rev-1',
    slot: 'CS_OR_LEGAL',
    discipline: 'CS',
    mode: 'EXTERNAL_UPLOADED_EVIDENCE',
    reviewerUserId: null,
    reviewerName: 'External CS',
    registrationNo: 'ICSI-12345',
    decision: 'APPROVED',
    opinionSupportsLegality: true,
    summaryNotes: 'Reviewed gazette notification amendment.',
    evidenceRef: 'DOC-CS-2026-01',
    evidenceHash: 'a'.repeat(64),
    recordedById: 'maker-1',
    recordedAt: '2026-12-25T10:00:00.000Z',
  };

  assert.equal(areRequiredProfessionalReviewsComplete(['CS_OR_LEGAL', 'CA'], [validCsReview]).complete, false);
  assert.equal(areRequiredProfessionalReviewsComplete(['CS_OR_LEGAL'], [validCsReview]).complete, true);

  for (const slots of [[], ['CS_OR_LEGAL']] as const) {
    assert.equal(evaluateOverrideComplianceStatus({
      overrideType: 'REGULATORY_AMENDMENT', workflowStatus: 'ACTIVE',
      requiredSlots: [...slots], recordedReviews: [{ ...validCsReview, decision: 'CONDITIONAL' }],
      legalRegulatoryBasis: 'Gazette', effectiveFrom: '2026-01-01', effectiveTo: null, asOfDate: '2026-06-15',
    }).liveTransactionEligible, false);
  }
  assert.throws(() => assertSettlementOverrideLiveEligible({
    workflowStatus: 'ACTIVE', complianceStatus: 'NON_COMPLIANT_DEVIATION', liveTransactionEligible: true,
  }), /NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE/);

  const companyException = evaluateOverrideComplianceStatus({
    overrideType: 'COMPANY_EXCEPTION',
    workflowStatus: 'ACTIVE',
    requiredSlots: ['CS_OR_LEGAL'],
    recordedReviews: [validCsReview],
    effectiveFrom: '2026-01-01',
    effectiveTo: '2027-01-01',
    asOfDate: '2026-12-25',
    legalRegulatoryBasis: null,
  });
  assert.equal(companyException.complianceStatus, 'NON_COMPLIANT_DEVIATION');
  assert.equal(companyException.simulationEligible, true);
  assert.equal(companyException.liveTransactionEligible, false);
  assert.throws(
    () =>
      assertSettlementOverrideLiveEligible({
        workflowStatus: 'ACTIVE',
        complianceStatus: companyException.complianceStatus,
        liveTransactionEligible: companyException.liveTransactionEligible,
      }),
    /NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE/,
  );

  const verifiedAmendment = evaluateOverrideComplianceStatus({
    overrideType: 'REGULATORY_AMENDMENT',
    workflowStatus: 'ACTIVE',
    requiredSlots: ['CS_OR_LEGAL'],
    recordedReviews: [validCsReview],
    effectiveFrom: '2026-01-01',
    effectiveTo: '2027-01-01',
    asOfDate: '2026-12-25',
    legalRegulatoryBasis: 'MCA Notification G.S.R. 999(E)',
  });
  assert.equal(verifiedAmendment.complianceStatus, 'VERIFIED_STATUTORY_EXCEPTION');
  assert.equal(verifiedAmendment.liveTransactionEligible, true);

  const expiredAmendment = evaluateOverrideComplianceStatus({
    overrideType: 'REGULATORY_AMENDMENT',
    workflowStatus: 'ACTIVE',
    requiredSlots: ['CS_OR_LEGAL'],
    recordedReviews: [validCsReview],
    effectiveFrom: '2025-01-01',
    effectiveTo: '2026-01-01',
    asOfDate: '2026-12-25',
    legalRegulatoryBasis: 'MCA Notification G.S.R. 999(E)',
  });
  assert.equal(expiredAmendment.complianceStatus, 'EXPIRED_EXCEPTION');
  assert.equal(expiredAmendment.liveTransactionEligible, false);

  const digestA = computeOverrideCanonicalDigest({
    tenantId: 't1',
    overrideCode: 'OVR-1',
    versionNumber: 1,
    scopeType: 'COMPANY',
    scopeTargetRef: null,
    statutoryRuleCode: 'RULE_13_6',
    statutorySourceRef: 'Rule 13(6)',
    overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
    overrideType: 'COMPANY_EXCEPTION',
    originalStatutoryValue: { b: 2, a: 1 },
    proposedOverrideValue: { x: 10 },
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
  });
  const digestB = computeOverrideCanonicalDigest({
    tenantId: 't1',
    overrideCode: 'OVR-1',
    versionNumber: 1,
    scopeType: 'COMPANY',
    scopeTargetRef: null,
    statutoryRuleCode: 'RULE_13_6',
    statutorySourceRef: 'Rule 13(6)',
    overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
    overrideType: 'COMPANY_EXCEPTION',
    originalStatutoryValue: { a: 1, b: 2 },
    proposedOverrideValue: { x: 10 },
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
  });
  assert.equal(digestA, digestB);
  assert.throws(() =>
    createOverrideInputSchema.parse({
      overrideCode: 'OVR-BAD',
      scopeType: 'COMPANY',
      statutoryRuleCode: 'RULE_13_6',
      statutorySourceRef: 'Rule 13(6)',
      overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
      overrideType: 'COMPANY_EXCEPTION',
      originalStatutoryValue: {},
      proposedOverrideValue: {},
      reason: 'Testing inverted dates',
      businessJustification: 'Testing inverted dates',
      effectiveFrom: '2026-12-01',
      effectiveTo: '2026-01-01',
    }),
  );
});

test('Policy resolver enforces tenant isolation, expiration, revocation, and scope precedence', () => {
  const base: OverrideMatchCandidate = {
    id: 'o1',
    tenantId: 'tenant-A',
    appType: 'microlending',
    branchId: null,
    overrideCode: 'OVR-COMP',
    versionNumber: 1,
    scopeType: 'COMPANY',
    scopeTargetRef: null,
    statutoryRuleCode: 'RULE_13_6_RATE_REDUCTION',
    overrideType: 'REGULATORY_AMENDMENT',
    originalStatutoryValueJson: { penaltyRateReductionPct: '2.00' },
    proposedOverrideValueJson: { penaltyRateReductionPct: '1.50' },
    legalRegulatoryBasis: 'Gazette ref',
    requiredReviewsJson: ['CS_OR_LEGAL'],
    professionalReviewsJson: [],
    workflowStatus: 'ACTIVE',
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveTo: new Date('2027-01-01T00:00:00.000Z'),
  };
  const branchOverride: OverrideMatchCandidate = {
    ...base,
    id: 'o2',
    branchId: 'branch-1',
    overrideCode: 'OVR-BR',
    scopeType: 'BRANCH',
    scopeTargetRef: 'branch-1',
    proposedOverrideValueJson: { penaltyRateReductionPct: '1.00' },
  };
  const otherTenant: OverrideMatchCandidate = {
    ...base,
    id: 'o3',
    tenantId: 'tenant-B',
    scopeType: 'TRANSACTION',
    scopeTargetRef: 'txn-1',
  };
  const revokedOverride: OverrideMatchCandidate = {
    ...base,
    id: 'o4',
    scopeType: 'TRANSACTION',
    scopeTargetRef: 'txn-1',
    workflowStatus: 'REVOKED',
  };

  const pickedBranch = selectApplicableOverride(
    [base, branchOverride, otherTenant, revokedOverride],
    { tenantId: 'tenant-A', appType: 'microlending', branchId: 'branch-1', transactionId: 'txn-1' },
    'RULE_13_6_RATE_REDUCTION',
    '2026-06-15',
  );
  assert.equal(pickedBranch?.id, 'o2');

  const scope = { tenantId: base.tenantId, appType: base.appType, branchId: 'branch-1', productCategory: 'FD' };
  for (const restricted of [
    { ...branchOverride, scopeTargetRef: 'branch-2' },
    { ...base, applicableBranchesJson: ['branch-2'] },
    { ...base, applicableProductTypesJson: ['RD'] },
  ]) {
    assert.equal(selectApplicableOverride([restricted], scope, base.statutoryRuleCode, '2026-06-15'), null);
  }

  const pickedExpired = selectApplicableOverride(
    [base, branchOverride],
    { tenantId: 'tenant-A', appType: 'microlending', branchId: 'branch-1' },
    'RULE_13_6_RATE_REDUCTION',
    '2027-01-01',
  );
  assert.equal(pickedExpired, null);
});

test('Premature closure conflict detection and comparison preview preserve Rule 13(6) baseline', () => {
  const clean = detectClosureStatutoryConflicts({
    minLockInMonths: 3,
    noInterestBeforeMonths: 6,
    penaltyRateReductionPct: '2.00',
    maxStatutoryDepositRatePct: '12.50',
    customSlabs: [
      { fromMonths: 6, toMonths: 12, ratePct: '7.50' },
      { fromMonths: 12, toMonths: 24, ratePct: '8.50' },
    ],
  });
  assert.equal(clean.hasConflict, false);

  const conflicting = detectClosureStatutoryConflicts({
    minLockInMonths: 1,
    noInterestBeforeMonths: 3,
    penaltyRateReductionPct: '1.00',
    maxStatutoryDepositRatePct: '12.00',
    customSlabs: [
      { fromMonths: 1, toMonths: 8, ratePct: '5.00' },
      { fromMonths: 6, toMonths: 12, ratePct: '13.50' },
    ],
  });
  assert.equal(conflicting.hasConflict, true);
  assert.match(conflicting.warningMessage ?? '', /conflicts with an applicable statutory rule/i);
  const codes = new Set(conflicting.conflicts.map((c) => c.ruleCode));
  assert.ok(codes.has('RULE_13_6_MIN_LOCK_IN'));
  assert.ok(codes.has('RULE_13_6_ZERO_INTEREST_PERIOD'));
  assert.ok(codes.has('RULE_13_6_RATE_REDUCTION'));
  assert.ok(codes.has('CLOSURE_SLAB_OVERLAP'));
  assert.ok(codes.has('RULE_13_6_SLAB_BELOW_LOCK_IN'));
  assert.ok(codes.has('RULE_13_6_SLAB_EARLY_INTEREST'));
  assert.ok(codes.has('RULE_13_5_RATE_CEILING'));

  const preview = buildClosureComparisonPreview({
    principal: '100000.00',
    contractedRatePct: '10.00',
    actualTenureRatePct: '8.00',
    statutoryInterest: '6000.00',
    statutoryPenaltyReductionPct: '2.00',
    companyPolicyInterest: '6000.00',
    overrideAdjustedInterest: '7500.00',
    appliedOverride: {
      overrideCode: 'OVR-1',
      overrideType: 'COMPANY_EXCEPTION',
      complianceStatus: 'NON_COMPLIANT_DEVIATION',
      liveTransactionEligible: false,
    },
    taxDeductions: '750.00',
    policyVersionId: 'pv-1',
  });
  assert.equal(preview.statutoryCalculation.grossAmount, '106000.00');
  assert.equal(preview.overrideAdjustedCalculation?.grossAmount, '107500.00');
  assert.equal(preview.finalSettlementAmount, '106750.00');
  assert.equal(preview.liveTransactionEligible, false);
});

test('Loan foreclosure preview and operational approval limits enforce company policy', () => {
  const foreclosurePolicy = loanForeclosurePolicyPayloadSchema.parse({
    partialPrepaymentAllowed: true,
    fullForeclosureAllowed: true,
    minHoldingMonths: 3,
    foreclosureChargePct: '1.50',
    accruedInterestMethod: 'ACTUAL_365_DAILY',
    penaltyHandling: 'COLLECT_IN_FULL',
    advancePaymentAdjustment: 'ADJUST_INTEREST_FIRST',
    securityReleaseChecklist: ['Original Title Deed', 'NOC'],
    approvalHierarchy: 'BRANCH_MANAGER_WITHIN_LIMIT',
    settlementDocuments: ['Closure Letter'],
    requiresProfessionalReview: false,
  });

  const tooEarly = evaluateLoanForeclosurePreview(foreclosurePolicy, {
    mode: 'FULL_FORECLOSURE',
    outstandingPrincipal: '50000.00',
    accruedInterest: '500.00',
    penaltiesDue: '100.00',
    advancePaymentBalance: '0.00',
    elapsedMonths: 2,
  });
  assert.equal(tooEarly.eligible, false);

  const validForeclosure = evaluateLoanForeclosurePreview(foreclosurePolicy, {
    mode: 'FULL_FORECLOSURE',
    outstandingPrincipal: '50000.00',
    accruedInterest: '1200.00',
    penaltiesDue: '300.00',
    advancePaymentBalance: '500.00',
    elapsedMonths: 6,
  });
  assert.equal(validForeclosure.eligible, true);
  assert.equal(validForeclosure.foreclosureCharge, '750.00');
  assert.equal(validForeclosure.finalSettlementAmount, '51750.00');

  const limits = operationalApprovalLimitsPayloadSchema.parse({
    branchManagerPrematureClosureLimit: '100000.00',
    branchManagerForeclosureLimit: '200000.00',
    checkerRoutineLimit: '500000.00',
    escalationThreshold: '1000000.00',
    requiredDocuments: ['Application'],
  });
  const bmWithin = evaluateOperationalApprovalAuthority(
    limits,
    { isBranchManager: true, branchApprovalLimit: '75000.00', reviewerRole: null },
    'PREMATURE_CLOSURE',
    '50000.00',
  );
  assert.equal(bmWithin.authorized, true);
  assert.equal(bmWithin.effectiveLimit, '75000.00');

  const bmOverPersonal = evaluateOperationalApprovalAuthority(
    limits,
    { isBranchManager: true, branchApprovalLimit: '75000.00', reviewerRole: null },
    'PREMATURE_CLOSURE',
    '90000.00',
  );
  assert.equal(bmOverPersonal.authorized, false);
  assert.equal(bmOverPersonal.escalateToManagement, true);

  const overEscalation = evaluateOperationalApprovalAuthority(
    limits,
    { isBranchManager: false, branchApprovalLimit: null, reviewerRole: 'checker' },
    'LOAN_FORECLOSURE',
    '1200000.00',
  );
  assert.equal(overEscalation.authorized, false);
  assert.equal(overEscalation.reason, 'EXCEEDS_ESCALATION_THRESHOLD');
});

test('Governed preclosure slab override validates FINAL_ANNUAL_PCT and INCLUSIVE_LOWER_FIRST boundaries', () => {
  assert.equal(CLOSURE_SLAB_OVERRIDE_CODE, 'RULE_13_6_PRECLOSURE_SLAB_CHART');
  assert.equal(CLOSURE_SLAB_OVERRIDE_SUBJECT, 'STATUTORY_INTEREST_ELIGIBILITY');

  const chart = closureSlabChartSchema.parse({
    rateInterpretation: 'FINAL_ANNUAL_PCT',
    boundaryConvention: 'INCLUSIVE_LOWER_FIRST',
    slabs: [
      { fromMonths: 1, toMonths: 3, annualRatePct: '2.55' },
      { fromMonths: 3, toMonths: 6, annualRatePct: '5.10' },
      { fromMonths: 6, toMonths: 9, annualRatePct: '7.65' },
      { fromMonths: 9, toMonths: 12, annualRatePct: '8.25' },
    ],
  });

  // Month 0 is outside 1-3 (locked when minLockInMonths = 1)
  assert.equal(pickInclusiveLowerFirstSlab(chart.slabs, 0), null);
  // Inclusive lower-first touching boundaries: 3 -> 1-3, 6 -> 3-6, 9 -> 6-9, 10..12 -> 9-12
  assert.equal(pickInclusiveLowerFirstSlab(chart.slabs, 1)?.annualRatePct, '2.550000');
  assert.equal(pickInclusiveLowerFirstSlab(chart.slabs, 3)?.annualRatePct, '2.550000');
  assert.equal(pickInclusiveLowerFirstSlab(chart.slabs, 4)?.annualRatePct, '5.100000');
  assert.equal(pickInclusiveLowerFirstSlab(chart.slabs, 6)?.annualRatePct, '5.100000');
  assert.equal(pickInclusiveLowerFirstSlab(chart.slabs, 7)?.annualRatePct, '7.650000');
  assert.equal(pickInclusiveLowerFirstSlab(chart.slabs, 9)?.annualRatePct, '7.650000');
  assert.equal(pickInclusiveLowerFirstSlab(chart.slabs, 10)?.annualRatePct, '8.250000');
  assert.equal(pickInclusiveLowerFirstSlab(chart.slabs, 12)?.annualRatePct, '8.250000');

  // Overlapping interior (1-4 and 3-6) must fail
  assert.throws(() => closureSlabChartSchema.parse({
    rateInterpretation: 'FINAL_ANNUAL_PCT',
    boundaryConvention: 'INCLUSIVE_LOWER_FIRST',
    slabs: [
      { fromMonths: 1, toMonths: 4, annualRatePct: '2.55' },
      { fromMonths: 3, toMonths: 6, annualRatePct: '5.10' },
    ],
  }));

  // Inverted range, rate > 100, and wrong conventions must fail
  assert.throws(() => closureSlabChartSchema.parse({
    rateInterpretation: 'FINAL_ANNUAL_PCT',
    boundaryConvention: 'INCLUSIVE_LOWER_FIRST',
    slabs: [{ fromMonths: 5, toMonths: 3, annualRatePct: '5.00' }],
  }));
  assert.throws(() => closureSlabChartSchema.parse({
    rateInterpretation: 'FINAL_ANNUAL_PCT',
    boundaryConvention: 'INCLUSIVE_LOWER_FIRST',
    slabs: [{ fromMonths: 1, toMonths: 3, annualRatePct: '101.00' }],
  }));
  assert.throws(() => closureSlabChartSchema.parse({
    rateInterpretation: 'FLAT_CUMULATIVE',
    boundaryConvention: 'INCLUSIVE_LOWER_FIRST',
    slabs: [{ fromMonths: 1, toMonths: 3, annualRatePct: '2.55' }],
  }));
});
