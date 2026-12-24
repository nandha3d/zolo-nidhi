import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STARTER_STATUTORY_CLAUSES, validateCatalogueForPublication } from '../lib/nidhi/regulatory/clauseCatalogue';
import {
  computeAuditedNofPaise,
  evaluateSingleClause,
  resolveCohortFromIncorporationDate,
  resolveLastApprovedWorkingDaySecondPrecedingMonth,
  type WP29EvaluationFacts,
} from '../lib/nidhi/regulatory/clauseEvaluators';
import { validateCompanyPolicyAgainstStatutoryBounds } from '../lib/nidhi/regulatory/bundleService';
import { validateRegulatorySourceUrl } from '../lib/nidhi/regulatory/sourceLibrary';
import {
  COMPATIBILITY_GROUP_METADATA,
  REGULATORY_SOURCE_INVENTORY,
  classifyRegulatoryUrlDefect,
  isInvalidRegulatoryUrl,
} from '../lib/nidhi/regulatorySourceCatalogue';
import { summarizeWorkflowChecks, type WorkflowComplianceCheck } from '../lib/nidhi/workflowCompliance';

function makeFacts(overrides?: {
  command?: WP29EvaluationFacts['command'];
  stage?: WP29EvaluationFacts['stage'];
  businessDate?: string;
  valueDate?: string;
  existingObligation?: boolean;
  company?: Partial<WP29EvaluationFacts['company']>;
  subject?: Partial<WP29EvaluationFacts['subject']>;
}): WP29EvaluationFacts {
  return {
    command: overrides?.command ?? 'openDeposit',
    stage: overrides?.stage ?? 'PREVIEW',
    businessDate: overrides?.businessDate ?? '2026-06-15',
    valueDate: overrides?.valueDate ?? '2026-06-15',
    existingObligation: overrides?.existingObligation ?? false,
    company: {
      profileId: 'prof-1',
      legalName: 'Navodaya Nidhi Limited',
      incorporationDate: '2017-06-15',
      cohort: 'COHORT_2014_2019',
      declarationStatus: 'DECLARED',
      gazetteReference: 'G.S.R. 258(E)',
      commencementVerified: true,
      fitAndProperVerified: true,
      ndh4FiledWithinWindow: true,
      isPublicCompany: true,
      hasPreferenceShares: false,
      operatingStatus: 'SANDBOX_ACTIVE',
      reviewedServicingAuthorized: true,
      registeredState: 'Tamil Nadu',
      registeredDistrict: 'Chennai',
      threeConsecutiveProfitYears: true,
      activeMemberCount: 250,
      auditedPaidUpCapital: '1500000.00',
      auditedFreeReserves: '3000000.00',
      accumulatedLosses: '0.00',
      intangibleAssets: '0.00',
      auditedDepositTotal: '45000000.00',
      auditedStatementDate: '2026-03-31',
      currentDepositsOutstanding: '1000000.00',
      companyDepositCap: '50000000.00',
      highestOfferedDepositRatePct: '10.00',
      externalDepositRateCapPct: '12.50',
      externalRateSourceReviewed: true,
      savingsBenchmarkRatePct: '3.50',
      approvedWorkingDays: ['2026-04-29', '2026-04-30', '2026-05-30'],
      historicalDepositsByDate: { '2026-04-30': '4000000.00' },
      eligibleUnencumberedReserve: '500000.00',
      reserveExcludesEncumbered: true,
      temporaryWithdrawalApprovedUntil: null,
      fieldCollectionPermitted: false,
      propertyLoanPortfolioOutstanding: '100000.00',
      totalLoanPortfolioOutstanding: '1000000.00',
      approvedActiveBranchesSameDistrict: 1,
      exactTierEqualitySignedInterpretation: false,
      priorYearDividendPct: '12.00',
      distributableProfit: '500000.00',
      directorAuditorCompliant: true,
      activeEnforcementHold: false,
      statutoryFilingsUpToDate: true,
      ...(overrides?.company ?? {}),
    },
    subject: {
      memberPresent: true,
      memberStatus: 'approved',
      kycStatus: 'verified',
      applicantType: 'individual',
      ageYears: 34,
      guardianMemberVerified: false,
      isJointHolder: false,
      isFirstNamedJointHolder: true,
      paidShareCount: 20,
      shareNominalValue: '10.00',
      issueChargeAmount: '0.00',
      inceptionBaselineShares: 20,
      cumulativeTransferredShares: 0,
      proposedTransferShares: 0,
      requiredMinimumShares: 10,
      hasActiveObligations: false,
      hasPriorLoanDefault: false,
      existingMemberLoanExposure: '0.00',
      requestedAmount: '100000.00',
      depositKind: 'FD',
      tenureMonths: 12,
      annualRatePct: '9.00',
      mortgageLinkedRdExceptionVerified: false,
      savingsBalance: null,
      interestEligibleBasisClaimed: null,
      closureMonthsElapsed: null,
      earlyClosurePenaltyAppliedPct: null,
      isDeathClaim: false,
      deathProofAndBeneficiaryVerified: false,
      collateralClass: null,
      collateralValue: null,
      companyMaxLtvPct: null,
      companyMaxTenureMonths: null,
      custodyVerified: false,
      custodyDiscrepancy: false,
      propertyTitleVerified: false,
      fdCollateralActiveUnencumbered: false,
      fdRemainingMaturityMonths: null,
      interestMethod: 'REDUCING_BALANCE',
      classEqualityViolated: false,
      branchActive: true,
      branchState: 'Tamil Nadu',
      branchSameDistrict: true,
      branchRdPermissionVerified: null,
      tellerSessionOpen: true,
      accountingPeriodOpen: true,
      privateMemberCommsExceptionReviewed: true,
      evidenceArtifactIds: ['ev-1'],
      allArtifactsCleanAndVerified: true,
      disclosureAcknowledged: true,
      ...(overrides?.subject ?? {}),
    },
  };
}

function evalClause(handlerKey: string, facts: WP29EvaluationFacts, params: Record<string, unknown> = {}) {
  const seed = STARTER_STATUTORY_CLAUSES.find((c) => c.handlerKey === handlerKey);
  return evaluateSingleClause(
    handlerKey,
    {
      clauseCode: seed?.clauseCode ?? handlerKey,
      legacyGroup: seed?.legacyGroup ?? 'N01',
      controlClass: seed?.controlClass ?? 'STATUTORY_RULE',
      citation: seed?.citation ?? 'Nidhi Rules 2014',
      title: seed?.title ?? handlerKey,
      sourceCode: seed?.sourceCode ?? 'SRC-RULES-2014',
      sourcePage: seed?.sourcePage ?? '1',
      parameters: { ...(seed?.parameters ?? {}), ...params },
    },
    facts,
  );
}

test('WP29: cohort classification & historical effective date transitions', () => {
  assert.equal(resolveCohortFromIncorporationDate('2013-05-01'), 'PRE_2014');
  assert.equal(resolveCohortFromIncorporationDate('2019-08-14'), 'COHORT_2014_2019');
  assert.equal(resolveCohortFromIncorporationDate('2019-08-15'), 'COHORT_2019_2022');
  assert.equal(resolveCohortFromIncorporationDate('2022-04-18'), 'COHORT_2019_2022');
  assert.equal(resolveCohortFromIncorporationDate('2022-04-19'), 'POST_2022');
});

test('WP29-C: Company cohort, Rule 3B onboarding, Rule 4(5) naming & Rule 6 prohibitions', () => {
  const undeclared = evalClause('C01_COMPANY_COHORT_DECLARATION', makeFacts({ company: { declarationStatus: 'PENDING_DECLARATION' } }));
  assert.equal(undeclared.status, 'FAIL');

  const post2022Bad = evalClause('C02_NEW_ENTITY_ONBOARDING', makeFacts({ company: { cohort: 'POST_2022', ndh4FiledWithinWindow: false } }));
  assert.equal(post2022Bad.status, 'FAIL');
  const pre2022Na = evalClause('C02_NEW_ENTITY_ONBOARDING', makeFacts({ company: { cohort: 'COHORT_2014_2019' } }));
  assert.equal(pre2022Na.status, 'NOT_APPLICABLE');

  const preJul17 = evalClause('C03_COMPANY_IDENTITY_CAPITAL', makeFacts({ valueDate: '2024-07-16', company: { declarationStatus: 'PENDING_DECLARATION', legalName: 'Sunrise Nidhi Ltd' } }));
  assert.equal(preJul17.status, 'PASS');
  const postJul17 = evalClause('C03_COMPANY_IDENTITY_CAPITAL', makeFacts({ valueDate: '2024-07-17', company: { declarationStatus: 'PENDING_DECLARATION', legalName: 'Sunrise Nidhi Ltd' } }));
  assert.equal(postJul17.status, 'FAIL');

  const restrictedRenewal = evalClause('C04_OPERATING_RESTRICTIONS', makeFacts({ command: 'renewDeposit', existingObligation: true, company: { operatingStatus: 'RESTRICTED_SERVICING_ONLY' } }));
  assert.equal(restrictedRenewal.status, 'FAIL');
  const restrictedRepay = evalClause('C04_OPERATING_RESTRICTIONS', makeFacts({ command: 'repayLoan', existingObligation: true, company: { operatingStatus: 'RESTRICTED_SERVICING_ONLY' } }));
  assert.equal(restrictedRepay.status, 'PASS');

  const prohibited = evalClause('C05_PROHIBITED_ACTIVITIES', makeFacts({ command: 'originateUnsecuredLoan' as unknown as WP29EvaluationFacts['command'] }));
  assert.equal(prohibited.status, 'FAIL');
});

test('WP29-D: Member KYC, 200-member floor, shares, NOF 20x cap, Rule 13 & Rule 14 working days', () => {
  assert.equal(evalClause('D01_MEMBER_ELIGIBILITY_KYC', makeFacts({ subject: { applicantType: 'body_corporate' } })).status, 'FAIL');
  assert.equal(evalClause('D01_MEMBER_ELIGIBILITY_KYC', makeFacts({ subject: { kycStatus: 'pending' } })).status, 'MISSING_EVIDENCE');
  assert.equal(evalClause('D02_MEMBER_THRESHOLD_GUARDIAN', makeFacts({ command: 'exitMembership', company: { activeMemberCount: 200 } })).status, 'FAIL');
  assert.equal(evalClause('D02_MEMBER_THRESHOLD_GUARDIAN', makeFacts({ subject: { applicantType: 'minor', guardianMemberVerified: true } })).status, 'PASS');

  assert.equal(evalClause('D03_SHARE_DENOMINATION_HOLDINGS', makeFacts({ subject: { shareNominalValue: '5.00' } })).status, 'FAIL');
  assert.equal(evalClause('D03_SHARE_DENOMINATION_HOLDINGS', makeFacts({ subject: { issueChargeAmount: '50.00' } })).status, 'FAIL');
  assert.equal(evalClause('D03_SHARE_DENOMINATION_HOLDINGS', makeFacts({ subject: { paidShareCount: 8, requiredMinimumShares: 10 } })).status, 'FAIL');

  const transferOver50 = evalClause('D04_SHARE_TRANSFER_OBLIGATIONS', makeFacts({
    command: 'transferShares',
    subject: { hasActiveObligations: true, inceptionBaselineShares: 20, paidShareCount: 20, cumulativeTransferredShares: 5, proposedTransferShares: 6, requiredMinimumShares: 10 },
  }));
  assert.equal(transferOver50.status, 'FAIL');

  const nofPaise = computeAuditedNofPaise(makeFacts().company);
  assert.equal(nofPaise, BigInt(450000000)); // ₹45,00,000.00
  const depOverCap = evalClause('D05_AUDITED_NOF_DEPOSIT_CAP', makeFacts({
    company: { currentDepositsOutstanding: '89950000.00', companyDepositCap: '200000000.00' },
    subject: { requestedAmount: '100000.00' },
  }));
  assert.equal(depOverCap.status, 'FAIL');

  const pre2022Equity = evalClause('D06_MINIMUM_CAPITAL_NOF', makeFacts({
    valueDate: '2022-04-18',
    company: { cohort: 'PRE_2014', auditedPaidUpCapital: '500000.00', auditedFreeReserves: '500000.00' },
  }));
  assert.equal(pre2022Equity.status, 'PASS');

  assert.equal(evalClause('D07_DEPOSIT_PRODUCT_TENURE', makeFacts({ subject: { depositKind: 'FD', tenureMonths: 5 } })).status, 'FAIL');
  assert.equal(evalClause('D07_DEPOSIT_PRODUCT_TENURE', makeFacts({ subject: { depositKind: 'RD', tenureMonths: 9 } })).status, 'FAIL');
  assert.equal(evalClause('D08_SAVINGS_INTEREST_CEILING', makeFacts({ subject: { depositKind: 'SAVINGS', savingsBalance: '150000.00', interestEligibleBasisClaimed: '150000.00' } })).status, 'FAIL');
  assert.equal(evalClause('D09_FD_RD_RATE_CEILING', makeFacts({ subject: { depositKind: 'FD', annualRatePct: '13.00' } })).status, 'FAIL');
  assert.equal(evalClause('D10_PREMATURE_CLOSURE_DEATH_CLAIM', makeFacts({ command: 'closeDeposit', subject: { closureMonthsElapsed: 2 } })).status, 'FAIL');
  assert.equal(evalClause('D10_PREMATURE_CLOSURE_DEATH_CLAIM', makeFacts({ command: 'closeDeposit', subject: { closureMonthsElapsed: 2, isDeathClaim: true, deathProofAndBeneficiaryVerified: true } })).status, 'PASS');

  assert.equal(resolveLastApprovedWorkingDaySecondPrecedingMonth('2026-06-15', ['2026-04-29', '2026-04-30']), '2026-04-30');
  assert.equal(evalClause('D11_RULE14_HISTORICAL_RESERVE', makeFacts({ company: { eligibleUnencumberedReserve: '399999.00' } })).status, 'FAIL');
  assert.equal(evalClause('D11_RULE14_HISTORICAL_RESERVE', makeFacts({ company: { eligibleUnencumberedReserve: '400000.00' } })).status, 'PASS');
  assert.equal(evalClause('D12_DEPOSIT_DISCLOSURES_EVIDENCE', makeFacts({ subject: { disclosureAcknowledged: false } })).status, 'MISSING_EVIDENCE');
});

test('WP29-E & F: Loan caps, exact boundary NEEDS_REVIEW, LTV, Rule 16 spread, branch & NPA rules', () => {
  assert.equal(evalClause('E01_BORROWER_JOINT_HOLDER', makeFacts({ command: 'sanctionSecuredLoan', subject: { isJointHolder: true, isFirstNamedJointHolder: false } })).status, 'FAIL');

  // Rule 15(2) exact ₹2Cr / ₹20Cr / ₹50Cr boundary triggers NEEDS_REVIEW unless signed interpretation exists
  const boundary2Cr = evalClause('E02_AUDITED_DEPOSIT_LOAN_CAP', makeFacts({ command: 'sanctionSecuredLoan', company: { auditedDepositTotal: '20000000.00', exactTierEqualitySignedInterpretation: false } }));
  assert.equal(boundary2Cr.status, 'NEEDS_REVIEW');
  const lossHalved = evalClause('E02_AUDITED_DEPOSIT_LOAN_CAP', makeFacts({
    command: 'sanctionSecuredLoan',
    company: { auditedDepositTotal: '45000000.00', threeConsecutiveProfitYears: false },
    subject: { requestedAmount: '400000.00' }, // > 50% * ₹7,50,000 = ₹3,75,000
  }));
  assert.equal(lossHalved.status, 'FAIL');

  // Statutory 80% Gold LTV vs stricter company 70% LTV
  const goldStatFail = evalClause('E03_GOLD_JEWEL_COLLATERAL_LTV', makeFacts({
    subject: { collateralClass: 'GOLD', collateralValue: '100000.00', custodyVerified: true, tenureMonths: 12, companyMaxLtvPct: '70.00', requestedAmount: '85000.00' },
  }));
  assert.equal(goldStatFail.status, 'FAIL');
  assert.equal(goldStatFail.controlClass, 'STATUTORY_RULE');

  const goldCompanyFail = evalClause('E03_GOLD_JEWEL_COLLATERAL_LTV', makeFacts({
    subject: { collateralClass: 'GOLD', collateralValue: '100000.00', custodyVerified: true, tenureMonths: 12, companyMaxLtvPct: '70.00', requestedAmount: '75000.00' },
  }));
  assert.equal(goldCompanyFail.status, 'FAIL');
  assert.equal(goldCompanyFail.controlClass, 'COMPANY_POLICY');

  // Property 50% portfolio concentration + 50% LTV + 84m max
  const propConcFail = evalClause('E04_PROPERTY_SECURITY_CONCENTRATION', makeFacts({
    company: { propertyLoanPortfolioOutstanding: '500000.00', totalLoanPortfolioOutstanding: '900000.00' },
    subject: { collateralClass: 'PROPERTY', propertyTitleVerified: true, collateralValue: '1000000.00', tenureMonths: 60, requestedAmount: '100000.00' },
  }));
  assert.equal(propConcFail.status, 'FAIL');

  assert.equal(evalClause('E05_FD_OTHER_SECURITY', makeFacts({ subject: { collateralClass: 'FD_LIEN', fdCollateralActiveUnencumbered: true, tenureMonths: 12, fdRemainingMaturityMonths: 6 } })).status, 'FAIL');
  assert.equal(evalClause('E06_LOAN_INTEREST_SPREAD_EQUALITY', makeFacts({ subject: { interestMethod: 'FLAT', annualRatePct: '12.00' } })).status, 'FAIL');
  assert.equal(evalClause('E06_LOAN_INTEREST_SPREAD_EQUALITY', makeFacts({ subject: { annualRatePct: '18.00' } })).status, 'FAIL');
  assert.equal(evalClause('E07_EXECUTION_TIME_RECHECK', makeFacts({ stage: 'EXECUTE' })).status, 'PASS');

  // F01..F08
  assert.equal(evalClause('F01_BRANCH_ELIGIBILITY', makeFacts({ subject: { branchState: 'Karnataka' } })).status, 'FAIL');
  assert.equal(evalClause('F02_BRANCH_CLOSURE', makeFacts({ subject: { branchClosureInput: { boardPlanApproved: true, ndhNoticeIssued: true, strandedLiabilitiesCount: 1 } } })).status, 'FAIL');
  assert.equal(evalClause('F03_COLLECTIONS_BRANCH_OPS', makeFacts({ command: 'collectFieldDeposit', company: { fieldCollectionPermitted: false } })).status, 'FAIL');
  assert.equal(evalClause('F04_DIVIDEND_LIMITS', makeFacts({ command: 'payDividend', subject: { dividendInput: { cumulativeFiscalRatePct: '26.00', distributableProfitAvailable: '500000.00', proposedDividendAmount: '100000.00' } } })).status, 'FAIL');
  assert.equal(evalClause('F05_MORTGAGE_PRUDENTIAL_NPA', makeFacts({ subject: { loanClassificationInput: { assetClass: 'DOUBTFUL', provisionPctApplied: '15.00' } } })).status, 'FAIL');
  assert.equal(evalClause('F06_JEWEL_LOAN_PRUDENTIAL_NPA', makeFacts({ subject: { loanClassificationInput: { assetClass: 'JEWEL_OVERDUE', provisionPctApplied: '100.00', accruedIncomeAfterCutoff: true } } })).status, 'FAIL');
  assert.equal(evalClause('F07_STATUTORY_CALENDAR_NDH', makeFacts({ subject: { ndhFilingInput: { formCode: 'NDH-1', hasSrnReceipt: false, markedFiledFromExportOnly: true } } })).status, 'FAIL');
  assert.equal(evalClause('F08_DIRECTORS_AUDITORS_ENFORCEMENT', makeFacts({ company: { activeEnforcementHold: true } })).status, 'FAIL');
});

test('WP29: Legal-floor guard, catalogue gate, URL validation & taxonomy repair', () => {
  assert.equal(validateCompanyPolicyAgainstStatutoryBounds({ goldMaxLtvPct: '85.00' }).valid, false);
  assert.equal(validateCompanyPolicyAgainstStatutoryBounds({ goldMaxLtvPct: '70.00', minimumFdMonths: 6, minimumRdMonths: 12, maximumDepositMonths: 60 }).valid, true);
  assert.equal(validateCompanyPolicyAgainstStatutoryBounds({ loanMaxRateSpreadPct: '8.00' }).valid, false);
  assert.equal(validateCompanyPolicyAgainstStatutoryBounds({ shareNominalValue: '5.00' }).valid, false);
  assert.equal(validateCompanyPolicyAgainstStatutoryBounds({ minimumMemberAge: 17 }).valid, false);
  assert.equal(validateCompanyPolicyAgainstStatutoryBounds({ minimumFdShares: 9 }).valid, false);
  assert.equal(validateCompanyPolicyAgainstStatutoryBounds({ minimumRdShares: 0 }).valid, false);
  assert.equal(validateCompanyPolicyAgainstStatutoryBounds({ minimumSavingsShares: 0 }).valid, false);
  assert.equal(validateCompanyPolicyAgainstStatutoryBounds({
    shareNominalValue: '10.00',
    minimumMemberAge: 18,
    minimumAdmissionShares: 5,
    minimumFdShares: 10,
    minimumRdShares: 1,
    minimumSavingsShares: 1,
  }).valid, true);

  assert.equal(classifyRegulatoryUrlDefect('https://example.invalid/doc'), 'RESERVED_EXAMPLE_DOMAIN');
  assert.equal(classifyRegulatoryUrlDefect('https://www.mca.gov.in/nidhi-rules-2014'), 'BROKEN_LEGACY_MCA_PATH');
  assert.equal(validateRegulatorySourceUrl('https://egazette.gov.in/', 'AMENDMENT').valid, false);
  assert.equal(validateRegulatorySourceUrl('https://thc.nic.in/Central%20Governmental%20Rules/Nidhi%20Rules%2C2014.pdf', 'PRINCIPAL_RULES').valid, true);
  assert.equal(isInvalidRegulatoryUrl('https://egazette.gov.in/WriteReadData/2024/255487.pdf'), false);

  assert.match(COMPATIBILITY_GROUP_METADATA.N08.statuteRef, /15\(1\)/);
  assert.match(COMPATIBILITY_GROUP_METADATA.N09.statuteRef, /15\(4\)/);

  const known = new Set(REGULATORY_SOURCE_INVENTORY.map((s) => s.sourceCode));
  const pubCheck = validateCatalogueForPublication(STARTER_STATUTORY_CLAUSES, known);
  assert.equal(pubCheck.valid, true, JSON.stringify(pubCheck));

  // Multi-clause folding never downgrades FAIL to PASS
  const folded = summarizeWorkflowChecks([
    { checkId: '1', ruleCode: 'N01', titleKey: 'k', status: 'FAILED', severity: 'HARD', sourceType: 'MACHINE', sourceRef: 's', observedAt: '', businessDate: '', expected: '', observed: '', evidenceIds: [], reviewRequired: true, messageKey: 'm', remediationPath: null, policyVersionId: null, validUntil: null },
    { checkId: '2', ruleCode: 'N01', titleKey: 'k', status: 'PASSED', severity: 'HARD', sourceType: 'MACHINE', sourceRef: 's', observedAt: '', businessDate: '', expected: '', observed: '', evidenceIds: [], reviewRequired: false, messageKey: 'm', remediationPath: null, policyVersionId: null, validUntil: null },
  ] satisfies WorkflowComplianceCheck[]);
  assert.equal(folded.ruleOutcomes.N01, 'FAIL');
});

test('SH-15: dividend command without verified facts must require evidence', () => {
  const result = evalClause('F04_DIVIDEND_LIMITS', makeFacts({ command: 'payDividend' }));
  assert.equal(result.status, 'MISSING_EVIDENCE');
});

test('SH-07: missing inception baseline is not current shareholding', () => {
  const result = evalClause('D04_SHARE_TRANSFER_OBLIGATIONS', makeFacts({ command: 'transferShares', subject: { hasActiveObligations: true, inceptionBaselineShares: null, proposedTransferShares: 1 } }));
  assert.equal(result.status, 'MISSING_EVIDENCE');
});
