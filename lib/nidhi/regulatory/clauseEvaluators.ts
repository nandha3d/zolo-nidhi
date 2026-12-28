import type { NidhiCommand } from '../policy';
import type { NidhiCompanyCohort, RegulatoryControlClass } from './clauseCatalogue';
import { NIDHI_STATUTORY_DIVIDEND_RATE_CAP } from './clauseCatalogue';

export type WP29ClauseStatus =
  | 'PASS'
  | 'FAIL'
  | 'NEEDS_REVIEW'
  | 'MISSING_EVIDENCE'
  | 'NOT_APPLICABLE'
  | 'STALE'
  | 'UNKNOWN_HISTORICAL';

export type WP29ClauseResult = {
  clauseCode: string;
  legacyGroup: string;
  controlClass: RegulatoryControlClass;
  citation: string;
  title: string;
  applicable: boolean;
  applicabilityReason: string;
  status: WP29ClauseStatus;
  severity: 'HARD' | 'REVIEW';
  sourceCode: string;
  sourcePage: string;
  expected: string;
  observed: string;
  unit: string;
  formulaTrace: string;
  evidenceIds: string[];
  remediationPath: string | null;
  factTimestamps: Record<string, string | null>;
  reviewRequired: boolean;
  messageKey: string;
};

export type WP29EvaluationFacts = {
  command: NidhiCommand;
  stage: 'PREVIEW' | 'SUBMIT' | 'REVIEW' | 'EXECUTE' | 'DIRECT_API';
  businessDate: string; // YYYY-MM-DD
  valueDate: string; // YYYY-MM-DD
  existingObligation: boolean;
  company: {
    profileId: string | null;
    legalName: string | null;
    incorporationDate: string | null;
    cohort: NidhiCompanyCohort | null;
    declarationStatus: string | null; // DECLARED | PENDING_DECLARATION | REJECTED | UNDECLARED | DEEMED_REVIEW_REQUIRED
    gazetteReference: string | null;
    commencementVerified: boolean;
    fitAndProperVerified: boolean;
    ndh4FiledWithinWindow: boolean | null;
    isPublicCompany: boolean;
    hasPreferenceShares: boolean;
    operatingStatus: string | null; // SANDBOX_ACTIVE | SUSPENDED | RESTRICTED_SERVICING_ONLY
    reviewedServicingAuthorized: boolean;
    registeredState: string | null;
    registeredDistrict: string | null;
    threeConsecutiveProfitYears: boolean;
    activeMemberCount: number | null;
    auditedPaidUpCapital: string | null;
    auditedFreeReserves: string | null;
    accumulatedLosses: string | null;
    intangibleAssets: string | null;
    auditedDepositTotal: string | null;
    auditedStatementDate: string | null;
    currentDepositsOutstanding: string | null;
    companyDepositCap: string | null;
    highestOfferedDepositRatePct: string | null;
    externalDepositRateCapPct: string | null;
    externalRateSourceReviewed: boolean;
    savingsBenchmarkRatePct: string | null;
    approvedWorkingDays: string[] | null;
    historicalDepositsByDate: Record<string, string> | null;
    eligibleUnencumberedReserve: string | null;
    reserveExcludesEncumbered: boolean;
    temporaryWithdrawalApprovedUntil: string | null;
    fieldCollectionPermitted: boolean;
    propertyLoanPortfolioOutstanding: string | null;
    totalLoanPortfolioOutstanding: string | null;
    approvedActiveBranchesSameDistrict: number | null;
    exactTierEqualitySignedInterpretation: boolean;
    priorYearDividendPct: string | null;
    distributableProfit: string | null;
    directorAuditorCompliant: boolean | null;
    activeEnforcementHold: boolean;
    statutoryFilingsUpToDate: boolean | null;
  };
  subject: {
    memberPresent: boolean;
    memberStatus: string | null;
    admissionSharePending?: boolean;
    kycStatus: string | null;
    applicantType: string | null; // individual | minor | body_corporate | trust
    ageYears: number | null;
    guardianMemberVerified: boolean;
    isJointHolder: boolean;
    isFirstNamedJointHolder: boolean | null;
    paidShareCount: number | null;
    shareNominalValue: string | null;
    issueChargeAmount: string | null;
    inceptionBaselineShares: number | null;
    cumulativeTransferredShares: number | null;
    proposedTransferShares: number | null;
    requiredMinimumShares: number | null;
    companyMinimumAge?: number | null;
    minimumAdmissionShares?: number | null;
    minimumFdShares?: number | null;
    minimumRdShares?: number | null;
    minimumSavingsShares?: number | null;
    hasActiveObligations: boolean;
    hasPriorLoanDefault: boolean;
    existingMemberLoanExposure: string | null;
    requestedAmount: string | null;
    depositKind: 'FD' | 'RD' | 'SAVINGS' | null;
    tenureMonths: number | null;
    annualRatePct: string | null;
    mortgageLinkedRdExceptionVerified: boolean;
    savingsBalance: string | null;
    interestEligibleBasisClaimed: string | null;
    closureMonthsElapsed: number | null;
    verifiedClosureOverrides?: string[];
    verifiedLoanRateSlabOverrideId?: string | null;
    earlyClosurePenaltyAppliedPct: string | null;
    isDeathClaim: boolean;
    deathProofAndBeneficiaryVerified: boolean;
    collateralClass: string | null;
    collateralValue: string | null;
    companyMaxLtvPct: string | null;
    companyMaxTenureMonths: number | null;
    custodyVerified: boolean;
    custodyDiscrepancy: boolean;
    propertyTitleVerified: boolean;
    fdCollateralActiveUnencumbered: boolean;
    fdRemainingMaturityMonths: number | null;
    interestMethod: 'REDUCING_BALANCE' | 'FLAT' | null;
    classEqualityViolated: boolean;
    branchActive: boolean;
    branchState: string | null;
    branchSameDistrict: boolean;
    branchRdPermissionVerified: boolean | null;
    tellerSessionOpen: boolean;
    accountingPeriodOpen: boolean;
    privateMemberCommsExceptionReviewed: boolean;
    evidenceArtifactIds: string[];
    allArtifactsCleanAndVerified: boolean;
    disclosureAcknowledged: boolean;
    // Prudential / branch / calendar scenario fields
    loanClassificationInput?: {
      assetClass: 'STANDARD' | 'SUBSTANDARD' | 'DOUBTFUL' | 'LOSS' | 'JEWEL_OVERDUE';
      provisionPctApplied: string | null;
      isRescheduledWithoutCure?: boolean;
      accruedIncomeAfterCutoff?: boolean;
      autoSaleAttempted?: boolean;
      monthsPastDue?: number | null;
      courtDeductionVerified?: boolean;
    };
    branchClosureInput?: {
      boardPlanApproved: boolean;
      ndhNoticeIssued: boolean;
      strandedLiabilitiesCount: number;
    };
    dividendInput?: {
      cumulativeFiscalRatePct: string;
      distributableProfitAvailable: string;
      proposedDividendAmount: string;
    };
    dividendSettlementVerified?: boolean;
    ndhFilingInput?: {
      formCode: 'NDH-1' | 'NDH-2' | 'NDH-3' | 'NDH-4' | 'NDH-5';
      hasSrnReceipt: boolean;
      markedFiledFromExportOnly: boolean;
    };
  };
};

export function parsePaise(raw: string | number): bigint {
  const s = typeof raw === 'number' ? raw.toFixed(2) : String(raw).trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(s)) {
    throw new Error(`NIDHI_INVALID_DECIMAL_AMOUNT:${raw}`);
  }
  const neg = s.startsWith('-');
  const unsigned = neg ? s.slice(1) : s;
  const [whole, frac = ''] = unsigned.split('.');
  const paise = BigInt(whole) * BigInt(100) + BigInt(frac.padEnd(2, '0'));
  return neg ? -paise : paise;
}

function parseDividendRate(raw: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(raw);
  if (!match) throw new Error('NIDHI_INVALID_DIVIDEND_RATE');
  return BigInt(match[1] + (match[2] ?? '').padEnd(6, '0'));
}

export function formatPaise(paise: bigint): string {
  const neg = paise < BigInt(0);
  const abs = neg ? -paise : paise;
  const whole = abs / BigInt(100);
  const frac = String(abs % BigInt(100)).padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  const q = numerator / denominator;
  const r = numerator % denominator;
  return r * BigInt(2) >= denominator ? q + BigInt(1) : q;
}

export function auditedLoanLimit(company: Pick<WP29EvaluationFacts['company'],
  'auditedDepositTotal' | 'threeConsecutiveProfitYears' | 'exactTierEqualitySignedInterpretation'>) {
  if (!company.auditedDepositTotal) return null;
  const deposits = parsePaise(company.auditedDepositTotal);
  const tiers = [
    ['20000000.00', '200000.00'],
    ['200000000.00', '750000.00'],
    ['500000000.00', '1200000.00'],
  ];
  const tier = tiers.find(([upper]) => deposits <= parsePaise(upper));
  if (tier && deposits === parsePaise(tier[0]) && !company.exactTierEqualitySignedInterpretation) return null;
  const tierCapPaise = parsePaise(tier?.[1] ?? '1500000.00');
  const effectiveTierCap = company.threeConsecutiveProfitYears ? tierCapPaise : divRoundHalfUp(tierCapPaise, BigInt(2));
  return { tierCapPaise, effectiveTierCap };
}

export function resolveCohortFromIncorporationDate(incDate: string | null | undefined): NidhiCompanyCohort | null {
  if (!incDate || !/^\d{4}-\d{2}-\d{2}$/.test(incDate)) return null;
  if (incDate < '2014-04-01') return 'PRE_2014';
  if (incDate < '2019-08-15') return 'COHORT_2014_2019';
  if (incDate < '2022-04-19') return 'COHORT_2019_2022';
  return 'POST_2022';
}

export function resolveLastApprovedWorkingDaySecondPrecedingMonth(
  valueDate: string,
  approvedWorkingDays: string[] | null,
): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valueDate) || !approvedWorkingDays || approvedWorkingDays.length === 0) {
    return null;
  }
  const [yStr, mStr] = valueDate.split('-');
  const d = new Date(Date.UTC(Number(yStr), Number(mStr) - 3, 1));
  const targetPrefix = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-`;
  const matching = approvedWorkingDays
    .filter((day) => day.startsWith(targetPrefix))
    .sort();
  return matching.length ? matching[matching.length - 1] : null;
}

export function computeAuditedNofPaise(company: WP29EvaluationFacts['company']): bigint | null {
  if (
    company.auditedPaidUpCapital == null ||
    company.auditedFreeReserves == null ||
    company.accumulatedLosses == null ||
    company.intangibleAssets == null
  ) {
    return null;
  }
  return (
    parsePaise(company.auditedPaidUpCapital) +
    parsePaise(company.auditedFreeReserves) -
    parsePaise(company.accumulatedLosses) -
    parsePaise(company.intangibleAssets)
  );
}

function makeBaseResult(
  clauseCode: string,
  legacyGroup: string,
  controlClass: RegulatoryControlClass,
  citation: string,
  title: string,
  sourceCode: string,
  sourcePage: string,
  remediationPath: string | null,
  facts: WP29EvaluationFacts,
): WP29ClauseResult {
  return {
    clauseCode,
    legacyGroup,
    controlClass,
    citation,
    title,
    applicable: true,
    applicabilityReason: `Applicable to ${facts.command} (${facts.company.cohort ?? 'UNKNOWN_COHORT'})`,
    status: 'PASS',
    severity: 'HARD',
    sourceCode,
    sourcePage,
    expected: 'Satisfied',
    observed: 'Verified',
    unit: 'rule',
    formulaTrace: '',
    evidenceIds: facts.subject.evidenceArtifactIds,
    remediationPath,
    factTimestamps: {
      businessDate: facts.businessDate,
      valueDate: facts.valueDate,
      auditedStatementDate: facts.company.auditedStatementDate,
    },
    reviewRequired: false,
    messageKey: 'wp28CheckPassed',
  };
}

export function evaluateSingleClause(
  handlerKey: string,
  meta: {
    clauseCode: string;
    legacyGroup: string;
    controlClass: RegulatoryControlClass;
    citation: string;
    title: string;
    sourceCode: string;
    sourcePage: string;
    parameters: Record<string, unknown>;
  },
  facts: WP29EvaluationFacts,
): WP29ClauseResult {
  const { company, subject } = facts;

  const fail = (
    res: WP29ClauseResult,
    observed: string,
    expected: string,
    formulaTrace: string,
    messageKey = 'wp28CheckReviewRequired',
    status: WP29ClauseStatus = 'FAIL',
  ): WP29ClauseResult => ({
    ...res,
    status,
    severity: status === 'FAIL' ? 'HARD' : 'REVIEW',
    reviewRequired: status !== 'PASS' && status !== 'NOT_APPLICABLE',
    observed,
    expected,
    formulaTrace,
    messageKey,
  });

  switch (handlerKey) {
    case 'C01_COMPANY_COHORT_DECLARATION': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/compliance', facts);
      const cohort = company.cohort ?? resolveCohortFromIncorporationDate(company.incorporationDate);
      if (!cohort) {
        return fail(res, 'Missing company incorporation cohort', 'Reviewed cohort & Gazette declaration', 'incorporationDate -> cohort unresolved', 'wp28CheckReviewRequired', 'NEEDS_REVIEW');
      }
      if (facts.existingObligation && company.operatingStatus === 'RESTRICTED_SERVICING_ONLY' && company.reviewedServicingAuthorized) {
        return { ...res, expected: 'Lawful servicing scope verified', observed: `${cohort} (Restricted servicing allowed)`, formulaTrace: `cohort=${cohort}; operatingStatus=${company.operatingStatus}` };
      }
      if (company.declarationStatus !== 'DECLARED' || !company.gazetteReference || !company.commencementVerified) {
        return fail(
          res,
          `Cohort ${cohort}: declarationStatus=${company.declarationStatus ?? 'MISSING'}, commencementVerified=${company.commencementVerified}`,
          'Declared Nidhi with Gazette reference & commencement verification',
          `cohort=${cohort}; declarationStatus=${company.declarationStatus}`,
          'wp28CheckMissingPolicy',
          'FAIL',
        );
      }
      return { ...res, expected: 'Declared Nidhi cohort & commencement verified', observed: `${cohort} (${company.gazetteReference})`, formulaTrace: `cohort=${cohort}; gazette=${company.gazetteReference}` };
    }

    case 'C02_NEW_ENTITY_ONBOARDING': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/compliance', facts);
      const cohort = company.cohort ?? resolveCohortFromIncorporationDate(company.incorporationDate);
      if (cohort !== 'POST_2022') {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: `Cohort ${cohort ?? 'UNKNOWN'} governed by pre-2022 transition`, expected: 'Post-2022 incorporation', observed: `Cohort ${cohort ?? 'UNKNOWN'}` };
      }
      if (!company.fitAndProperVerified || !company.commencementVerified || company.ndh4FiledWithinWindow !== true) {
        return fail(res, `NDH-4 timely=${String(company.ndh4FiledWithinWindow)}, fitAndProper=${company.fitAndProperVerified}, commencement=${company.commencementVerified}`, 'NDH-4 filed <= 120 days + fit-and-proper + s.10A commencement', 'Rule 3B(1)-(7) onboarding dossier check', 'wp28CheckReviewRequired', 'FAIL');
      }
      return { ...res, expected: 'Post-2022 Rule 3B onboarding verified', observed: 'NDH-4 timely, fit-and-proper & commencement verified', formulaTrace: 'ndh4FiledWithinWindow=true && fitAndProper=true && commencement=true' };
    }

    case 'C03_COMPANY_IDENTITY_CAPITAL': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/company', facts);
      if (!company.isPublicCompany || company.hasPreferenceShares) {
        return fail(res, `public=${company.isPublicCompany}, prefShares=${company.hasPreferenceShares}`, 'Public company without preference shares', 'Rule 4(1)-(2) legal form check');
      }
      if (facts.valueDate >= '2024-07-17' && company.legalName && /nidhi/i.test(company.legalName) && company.declarationStatus !== 'DECLARED') {
        return fail(res, `Name "${company.legalName}" lacks Rule 4(5) declaration`, 'Valid declaration or non-Nidhi interim name', '2024 G.S.R. 413(E) r.4(5) naming guard');
      }
      return { ...res, expected: 'Public company form, no preference shares & compliant name', observed: company.legalName ?? 'Verified public company', formulaTrace: `valueDate=${facts.valueDate}; name=${company.legalName}` };
    }

    case 'C04_OPERATING_RESTRICTIONS': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/company', facts);
      const restricted = company.operatingStatus === 'SUSPENDED' || company.operatingStatus === 'RESTRICTED_SERVICING_ONLY';
      if (restricted) {
        const isRenewal = facts.command === 'renewDeposit';
        if (isRenewal || !facts.existingObligation) {
          return fail(res, `Company status ${company.operatingStatus} blocks ${facts.command} (no renew-as-servicing)`, 'Active declared company for new business/renewals', `operatingStatus=${company.operatingStatus}; existingObligation=${facts.existingObligation}`, 'wp28CheckCompanySuspended');
        }
        if (!company.reviewedServicingAuthorized) {
          return fail(res, 'Existing obligation servicing lacks compliance authorization', 'Reviewed servicing scope authorization', 'requires reviewedServicingAuthorized=true', 'wp28CheckReviewRequired', 'NEEDS_REVIEW');
        }
        return { ...res, expected: 'Reviewed existing-obligation servicing allowed', observed: `${company.operatingStatus} — lawful existing obligation servicing`, formulaTrace: 'existingObligation=true && reviewedServicingAuthorized=true' };
      }
      return { ...res, expected: 'Active company operating status', observed: company.operatingStatus ?? 'SANDBOX_ACTIVE', formulaTrace: `operatingStatus=${company.operatingStatus}` };
    }

    case 'C05_PROHIBITED_ACTIVITIES': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/compliance', facts);
      const prohibited = new Set([
        'originateUnsecuredLoan', 'openCurrentAccount', 'acceptPublicDeposit',
        'repledgeMemberSecurity', 'payDepositMobilizationCommission', 'publicDepositSolicitation', 'borrowToOnLend',
      ]);
      if (prohibited.has(facts.command as string)) {
        return fail(res, `Prohibited Rule 6 command attempted: ${facts.command}`, 'Permitted Nidhi activity only', `Rule 6(a)-(l) block on ${facts.command}`);
      }
      return { ...res, expected: 'No Rule 6 prohibited activity', observed: `${facts.command} permitted within member-only scope`, formulaTrace: 'command not in Rule 6 prohibition list' };
    }

    case 'D01_MEMBER_ELIGIBILITY_KYC': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/members', facts);
      if (facts.command === 'approveShareTerms') {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Share terms configuration has no single applicant' };
      }
      if (!subject.memberPresent) {
        return fail(res, 'Member record missing', 'Eligible adult individual member', 'memberPresent=false', 'wp28CheckMemberMissing');
      }
      if (subject.applicantType === 'body_corporate' || subject.applicantType === 'trust') {
        return fail(res, `Disallowed applicant type: ${subject.applicantType}`, 'Natural individual only (Rule 8(1))', `applicantType=${subject.applicantType}`);
      }
      if (subject.applicantType === 'minor' && !['openDeposit', 'acceptDeposit'].includes(facts.command)) {
        return fail(res, 'Minor prohibited from membership or borrowing', 'Adult individual age >= 18', `applicantType=minor; command=${facts.command}`);
      }
      const effectiveMinAge = Math.max(18, subject.companyMinimumAge ?? 18);
      if (subject.ageYears != null && subject.ageYears < effectiveMinAge && subject.applicantType !== 'minor') {
        return fail(res, `Applicant age ${subject.ageYears} < ${effectiveMinAge}`, `Minimum age ${effectiveMinAge} years`, `ageYears=${subject.ageYears}`, 'ageError');
      }
      if (subject.kycStatus !== 'verified') {
        return fail(res, `KYC status: ${subject.kycStatus ?? 'pending'}`, 'Independently verified KYC proof', `kycStatus=${subject.kycStatus}`, 'wp28CheckKycRequired', 'MISSING_EVIDENCE');
      }
      const isPreAdmissionShareAllot =
        facts.command === 'allotShares' &&
        subject.memberStatus === 'verification_pending' &&
        Boolean(subject.admissionSharePending);
      if (facts.command !== 'admitMember' && !isPreAdmissionShareAllot && subject.memberStatus !== 'approved') {
        return fail(res, `Membership status is ${subject.memberStatus ?? 'candidate'} (not admitted)`, 'Approved active member', `memberStatus=${subject.memberStatus}`, 'wp28CheckMemberInactive');
      }
      return { ...res, expected: 'Eligible adult individual with verified KYC', observed: `Member ${subject.memberStatus}, KYC verified`, formulaTrace: `type=${subject.applicantType}; age=${subject.ageYears}` };
    }

    case 'D02_MEMBER_THRESHOLD_GUARDIAN': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/members', facts);
      if (facts.command === 'exitMembership') {
        if (company.activeMemberCount == null) {
          return fail(res, 'Active member count unavailable', '>= 200 active members verified', 'activeMemberCount=null', 'wp28CheckReviewRequired', 'NEEDS_REVIEW');
        }
        if (company.activeMemberCount - 1 < 200) {
          return fail(res, `Exit drops active members to ${company.activeMemberCount - 1} (< 200)`, '>= 200 active members after exit (Rule 5(1)(a))', `${company.activeMemberCount} - 1 < 200`);
        }
        return { ...res, expected: '>= 200 members after exit', observed: `${company.activeMemberCount - 1} remaining members`, formulaTrace: `${company.activeMemberCount} - 1 >= 200` };
      }
      if (subject.applicantType === 'minor') {
        if (!subject.guardianMemberVerified) {
          return fail(res, 'Minor deposit lacks verified active member guardian', 'Verified member natural/legal guardian (Rule 8(3))', 'guardianMemberVerified=false', 'wp28CheckReviewRequired', 'MISSING_EVIDENCE');
        }
        return { ...res, expected: 'Verified member guardian exception', observed: 'Verified guardian member linked', formulaTrace: 'minorDeposit && guardianMemberVerified=true' };
      }
      return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Standard adult transaction (not exit or minor deposit)' };
    }

    case 'D03_SHARE_DENOMINATION_HOLDINGS': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/shares', facts);
      if (subject.shareNominalValue != null && parsePaise(subject.shareNominalValue) < parsePaise('10.00')) {
        return fail(res, `Nominal value ₹${subject.shareNominalValue} < ₹10.00`, 'Nominal equity share value >= ₹10.00 (Rule 7(1))', `${subject.shareNominalValue} < 10.00`);
      }
      if (subject.issueChargeAmount != null && parsePaise(subject.issueChargeAmount) > BigInt(0)) {
        return fail(res, `Prohibited share issue fee ₹${subject.issueChargeAmount}`, '₹0.00 issue charge (Rule 7(2))', `issueCharge=${subject.issueChargeAmount}`);
      }
      if (facts.command === 'approveShareTerms') {
        if (subject.companyMinimumAge != null && subject.companyMinimumAge < 18) {
          return fail(res, `Minimum age ${subject.companyMinimumAge} < 18`, 'Minimum age >= 18 years (Rule 8)', `minimumAge=${subject.companyMinimumAge}`);
        }
        if (subject.minimumFdShares != null && subject.minimumFdShares < 10) {
          return fail(res, `Minimum FD shares ${subject.minimumFdShares} < 10`, 'Minimum FD shares >= 10 (Rule 7(3))', `minimumFdShares=${subject.minimumFdShares}`);
        }
        if (subject.minimumRdShares != null && subject.minimumRdShares < 1) {
          return fail(res, `Minimum RD shares ${subject.minimumRdShares} < 1`, 'Minimum RD shares >= 1 (Rule 7(3))', `minimumRdShares=${subject.minimumRdShares}`);
        }
        if (subject.minimumSavingsShares != null && subject.minimumSavingsShares < 1) {
          return fail(res, `Minimum Savings shares ${subject.minimumSavingsShares} < 1`, 'Minimum Savings shares >= 1 (Rule 7(3))', `minimumSavingsShares=${subject.minimumSavingsShares}`);
        }
        if (subject.minimumAdmissionShares != null && subject.minimumAdmissionShares < 0) {
          return fail(res, `Minimum admission shares ${subject.minimumAdmissionShares} < 0`, 'Minimum admission shares >= 0', `minimumAdmissionShares=${subject.minimumAdmissionShares}`);
        }
        return { ...res, expected: 'Fully paid equity shares >= ₹10, zero issue fee, Rule 7(3) & Rule 8 compliant', observed: `Nominal ₹${subject.shareNominalValue ?? '10.00'}`, formulaTrace: 'Rule 7(1)-(3) & Rule 8 verified' };
      }
      if (facts.command === 'allotShares') {
        return { ...res, expected: 'Fully paid equity shares >= ₹10, zero issue fee', observed: `Nominal ₹${subject.shareNominalValue ?? '10.00'}`, formulaTrace: 'Rule 7(1)-(2) verified' };
      }
      if (facts.command === 'admitMember') {
        const admMin = subject.requiredMinimumShares ?? 0;
        if (admMin === 0) {
          return { ...res, unit: 'shares', expected: '>= 0 admission shares (none required)', observed: `${subject.paidShareCount ?? 0} shares`, formulaTrace: 'minimumAdmissionShares=0' };
        }
        if (facts.stage !== 'EXECUTE') {
          return { ...res, unit: 'shares', expected: `>= ${admMin} admission shares required before activation`, observed: `Pre-activation check (${subject.paidShareCount ?? 0} held)`, formulaTrace: `stage=${facts.stage}; required=${admMin}` };
        }
      }
      const reqShares = subject.requiredMinimumShares ?? (subject.depositKind === 'RD' || subject.depositKind === 'SAVINGS' ? 1 : 10);
      if (subject.paidShareCount == null) {
        return fail(res, 'Paid share holding count unavailable', `>= ${reqShares} fully paid shares`, 'paidShareCount=null', 'wp28CheckShareTermsMissing', 'MISSING_EVIDENCE');
      }
      if (subject.paidShareCount < reqShares) {
        return fail(res, `Member holds ${subject.paidShareCount} paid shares (< ${reqShares})`, `>= ${reqShares} fully paid shares (Rule 7(3))`, `${subject.paidShareCount} < ${reqShares}`, 'wp28CheckShareTermsMissing');
      }
      return { ...res, unit: 'shares', expected: `>= ${reqShares} shares`, observed: `${subject.paidShareCount} paid shares`, formulaTrace: `${subject.paidShareCount} >= ${reqShares}` };
    }

    case 'D04_SHARE_TRANSFER_OBLIGATIONS': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/shares', facts);
      if (!['transferShares', 'exitMembership'].includes(facts.command)) {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Applies only to share transfer or membership exit' };
      }
      if (!subject.hasActiveObligations) {
        return { ...res, expected: 'No active obligations restricting transfer', observed: 'No active deposit/loan obligation', formulaTrace: 'hasActiveObligations=false' };
      }
      if (subject.inceptionBaselineShares == null || subject.cumulativeTransferredShares == null) {
        return fail(res, 'Verified obligation inception holding unavailable', 'Verified inception holding and subsequent transfers', 'Missing obligation snapshot', 'wp28CheckReviewRequired', 'MISSING_EVIDENCE');
      }
      const baseline = subject.inceptionBaselineShares;
      const cumulativeAfter = subject.cumulativeTransferredShares + (subject.proposedTransferShares ?? 0);
      const maxCum = Math.floor(baseline * 0.5);
      const remainingAfter = (subject.paidShareCount ?? 0) - (subject.proposedTransferShares ?? 0);
      const minRequired = subject.requiredMinimumShares ?? 10;
      if (cumulativeAfter > maxCum) {
        return fail(res, `Cumulative transfers ${cumulativeAfter} > 50% inception limit ${maxCum}`, `<= ${maxCum} shares (50% of ${baseline}, Rule 8(4))`, `${cumulativeAfter} > floor(${baseline} * 50%)`);
      }
      if (remainingAfter < minRequired) {
        return fail(res, `Remaining shares ${remainingAfter} < required minimum ${minRequired}`, `>= ${minRequired} minimum shares retained`, `${remainingAfter} < ${minRequired}`);
      }
      return { ...res, unit: 'shares', expected: `Cumulative <= ${maxCum}, remaining >= ${minRequired}`, observed: `Cumulative ${cumulativeAfter}, remaining ${remainingAfter}`, formulaTrace: `${cumulativeAfter} <= ${maxCum} && ${remainingAfter} >= ${minRequired}` };
    }

    case 'D05_AUDITED_NOF_DEPOSIT_CAP': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/compliance', facts);
      const nofPaise = computeAuditedNofPaise(company);
      if (nofPaise === null || company.currentDepositsOutstanding == null) {
        return fail(res, 'Audited NOF breakdown or current deposits unavailable', 'Audited NOF (equity + reserves - losses - intangibles) & deposit total', 'NOF inputs incomplete', 'wp28CheckStatutoryPending', 'MISSING_EVIDENCE');
      }
      if (company.auditedStatementDate) {
        const ageDays = Math.floor((Date.parse(facts.valueDate) - Date.parse(company.auditedStatementDate)) / 86_400_000);
        const maxAge = Number(meta.parameters.maxAuditAgeDays ?? 455);
        if (ageDays > maxAge) {
          return fail(res, `Audited statement ${company.auditedStatementDate} is ${ageDays}d old (> ${maxAge}d)`, `Audited NOF within ${maxAge} days`, `ageDays=${ageDays} > ${maxAge}`, 'wp28CheckStatutoryPending', 'STALE');
        }
      }
      const statCapPaise = nofPaise > BigInt(0) ? nofPaise * BigInt(20) : BigInt(0);
      const compCapPaise = company.companyDepositCap != null ? parsePaise(company.companyDepositCap) : null;
      const effectiveCapPaise = compCapPaise != null && compCapPaise < statCapPaise ? compCapPaise : statCapPaise;
      const currentPaise = parsePaise(company.currentDepositsOutstanding);
      const proposedPaise = parsePaise(subject.requestedAmount ?? '0.00');
      const projectedPaise = currentPaise + proposedPaise;
      const trace = `NOF=₹${formatPaise(nofPaise)}; StatutoryCap(20x)=₹${formatPaise(statCapPaise)}; CompanyCap=${compCapPaise != null ? '₹' + formatPaise(compCapPaise) : 'none'}; Projected=₹${formatPaise(currentPaise)}+₹${formatPaise(proposedPaise)}=₹${formatPaise(projectedPaise)}`;
      if (projectedPaise > effectiveCapPaise) {
        return fail(res, `Projected deposits ₹${formatPaise(projectedPaise)} exceed effective cap ₹${formatPaise(effectiveCapPaise)}`, `<= ₹${formatPaise(effectiveCapPaise)} (Headroom ₹${formatPaise(effectiveCapPaise - currentPaise)})`, trace, 'wp28CheckDepositLimitsMissing');
      }
      return { ...res, unit: 'INR', expected: `<= ₹${formatPaise(effectiveCapPaise)} (20× NOF / company limit)`, observed: `Projected ₹${formatPaise(projectedPaise)} (Headroom ₹${formatPaise(effectiveCapPaise - projectedPaise)})`, formulaTrace: trace };
    }

    case 'D06_MINIMUM_CAPITAL_NOF': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/compliance', facts);
      const nofPaise = computeAuditedNofPaise(company);
      if (company.auditedPaidUpCapital == null || nofPaise === null) {
        return fail(res, 'Audited paid-up capital or NOF missing', 'Audited ₹10L equity & ₹20L NOF', 'missing audited capital/NOF', 'wp28CheckStatutoryPending', 'MISSING_EVIDENCE');
      }
      const capPaise = parsePaise(company.auditedPaidUpCapital);
      const minEqPaise = parsePaise(company.cohort === 'PRE_2014' && facts.valueDate < '2022-04-19' ? '500000.00' : '1000000.00');
      const minNofPaise = parsePaise(company.cohort === 'PRE_2014' && facts.valueDate < '2022-04-19' ? '1000000.00' : '2000000.00');
      if (capPaise < minEqPaise || nofPaise < minNofPaise) {
        return fail(res, `Equity ₹${formatPaise(capPaise)}, NOF ₹${formatPaise(nofPaise)} below floor`, `Equity >= ₹${formatPaise(minEqPaise)} & NOF >= ₹${formatPaise(minNofPaise)}`, `eq=${formatPaise(capPaise)}, nof=${formatPaise(nofPaise)}`);
      }
      return { ...res, unit: 'INR', expected: `Equity >= ₹${formatPaise(minEqPaise)}, NOF >= ₹${formatPaise(minNofPaise)}`, observed: `Equity ₹${formatPaise(capPaise)}, NOF ₹${formatPaise(nofPaise)}`, formulaTrace: `${formatPaise(capPaise)} >= ${formatPaise(minEqPaise)} && ${formatPaise(nofPaise)} >= ${formatPaise(minNofPaise)}` };
    }

    case 'D07_DEPOSIT_PRODUCT_TENURE': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/deposits', facts);
      if (subject.depositKind === 'SAVINGS' || subject.tenureMonths == null) {
        return { ...res, applicable: subject.tenureMonths != null, status: subject.tenureMonths == null ? 'NOT_APPLICABLE' : 'PASS', applicabilityReason: subject.depositKind === 'SAVINGS' ? 'Savings deposits have no fixed lock-in tenure' : 'No tenure parameter supplied' };
      }
      const m = subject.tenureMonths;
      if (subject.depositKind === 'FD' && (m < 6 || m > 60)) {
        return fail(res, `FD tenure ${m} months outside 6–60 months`, '6 to 60 months (Rule 13(1))', `FD months=${m}`);
      }
      if (subject.depositKind === 'RD') {
        if ((m < 12 || m > 60) && !subject.mortgageLinkedRdExceptionVerified) {
          return fail(res, `RD tenure ${m} months outside 12–60 months`, '12 to 60 months (or verified mortgage-linked exception, Rule 13(2)-(3))', `RD months=${m}; exception=${subject.mortgageLinkedRdExceptionVerified}`);
        }
      }
      return { ...res, unit: 'months', expected: subject.depositKind === 'RD' ? '12–60 months' : '6–60 months', observed: `${m} months (${subject.depositKind})`, formulaTrace: `${subject.depositKind} tenure=${m}m` };
    }

    case 'D08_SAVINGS_INTEREST_CEILING': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/deposits', facts);
      if (subject.depositKind !== 'SAVINGS') {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Applies only to Savings accounts (Rule 13(4))' };
      }
      const capPaise = parsePaise('100000.00');
      const balPaise = parsePaise(subject.savingsBalance ?? '0.00');
      const qualifyingPaise = balPaise > capPaise ? capPaise : balPaise;
      if (subject.interestEligibleBasisClaimed != null && parsePaise(subject.interestEligibleBasisClaimed) > capPaise) {
        return fail(res, `Claimed interest basis ₹${subject.interestEligibleBasisClaimed} exceeds ₹1,00,000.00 cap`, 'Interest-qualifying balance capped at ₹1,00,000.00 (Rule 13(4))', `min(${formatPaise(balPaise)}, 100000.00)=${formatPaise(qualifyingPaise)}`);
      }
      if (company.savingsBenchmarkRatePct != null && subject.annualRatePct != null) {
        const maxSavRate = parsePaise(company.savingsBenchmarkRatePct) + parsePaise('2.00');
        const selRate = parsePaise(subject.annualRatePct);
        if (selRate > maxSavRate) {
          return fail(res, `Savings rate ${subject.annualRatePct}% > benchmark+2% (${formatPaise(maxSavRate)}%)`, `<= ${formatPaise(maxSavRate)}% (Rule 13(4))`, `${subject.annualRatePct} > ${company.savingsBenchmarkRatePct} + 2.00`);
        }
      }
      return { ...res, unit: 'INR', expected: 'Interest basis <= ₹1,00,000.00 & rate <= benchmark + 2%', observed: `Balance ₹${formatPaise(balPaise)} -> interest basis ₹${formatPaise(qualifyingPaise)}`, formulaTrace: `qualifyingBasis=min(${formatPaise(balPaise)}, 100000.00)=${formatPaise(qualifyingPaise)}` };
    }

    case 'D09_FD_RD_RATE_CEILING': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/compliance', facts);
      if (subject.depositKind === 'SAVINGS' || subject.annualRatePct == null) {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Applies when evaluating FD/RD interest rate ceiling' };
      }
      if (!company.externalDepositRateCapPct || !company.externalRateSourceReviewed) {
        return fail(res, 'Operative RBI NBFC deposit rate cap missing or unreviewed', 'Reviewed operative RBI NBFC Direction rate ceiling (Rule 13(5))', 'externalRateSourceReviewed=false', 'wp28CheckReviewRequired', 'NEEDS_REVIEW');
      }
      const capBps = parsePaise(company.externalDepositRateCapPct);
      const selBps = parsePaise(subject.annualRatePct);
      if (selBps > capBps) {
        return fail(res, `Rate ${subject.annualRatePct}% exceeds RBI ceiling ${company.externalDepositRateCapPct}%`, `<= ${company.externalDepositRateCapPct}%`, `${subject.annualRatePct}% > ${company.externalDepositRateCapPct}%`);
      }
      return { ...res, unit: '%', expected: `<= ${company.externalDepositRateCapPct}%`, observed: `${subject.annualRatePct}%`, formulaTrace: `${subject.annualRatePct}% <= ${company.externalDepositRateCapPct}%` };
    }

    case 'D10_PREMATURE_CLOSURE_DEATH_CLAIM': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/deposits', facts);
      if (facts.command !== 'closeDeposit' || subject.closureMonthsElapsed == null) {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Applies to premature deposit closure or death claim settlements' };
      }
      if (subject.isDeathClaim) {
        if (!subject.deathProofAndBeneficiaryVerified) {
          return fail(res, 'Death claim lacks verified death certificate or matched nominee/legal heir', 'Verified death proof & matched nominee/legal heir (Rule 13(6) proviso)', 'deathProofAndBeneficiaryVerified=false', 'wp28CheckMissingDocument', 'MISSING_EVIDENCE');
        }
        return { ...res, expected: 'Verified death claim settlement', observed: 'Death certificate & claimant verified', formulaTrace: 'deathException=verified' };
      }
      if (subject.verifiedClosureOverrides?.length === 4) {
        return { ...res, evidenceIds:subject.verifiedClosureOverrides,
          expected:meta.citation, observed:subject.verifiedClosureOverrides.join(', '),
          formulaTrace:`months=${subject.closureMonthsElapsed}` };
      }
      if (subject.closureMonthsElapsed < 3) {
        return fail(res, `Premature closure at ${subject.closureMonthsElapsed} months (< 3 months lock-in)`, '>= 3 months elapsed or verified death claim (Rule 13(6)(a))', `${subject.closureMonthsElapsed} < 3`);
      }
      if (subject.closureMonthsElapsed < 6) {
        return { ...res, expected: '3–6m closure with 0% interest', observed: `${subject.closureMonthsElapsed}m elapsed (0% interest window)`, formulaTrace: '3 <= months < 6 -> 0% interest' };
      }
      if (subject.earlyClosurePenaltyAppliedPct != null && parsePaise(subject.earlyClosurePenaltyAppliedPct) < parsePaise('2.00')) {
        return fail(res, `Premature closure penalty ${subject.earlyClosurePenaltyAppliedPct}% < 2.00%`, '>= 2.00% rate reduction (Rule 13(6)(c))', `${subject.earlyClosurePenaltyAppliedPct}% < 2.00%`);
      }
      return { ...res, expected: 'Rule 13(6) elapsed closure penalty satisfied', observed: `${subject.closureMonthsElapsed}m elapsed`, formulaTrace: `months=${subject.closureMonthsElapsed}` };
    }

    case 'D11_RULE14_HISTORICAL_RESERVE': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/compliance', facts);
      const refDate = resolveLastApprovedWorkingDaySecondPrecedingMonth(facts.valueDate, company.approvedWorkingDays);
      if (!refDate) {
        return fail(res, 'Approved working-day calendar missing for 2nd preceding month', 'Approved working-day calendar (Rule 14)', `valueDate=${facts.valueDate}; approvedWorkingDays missing`, 'wp28CheckReservePending', 'NEEDS_REVIEW');
      }
      const histDepStr = company.historicalDepositsByDate?.[refDate] ?? null;
      if (histDepStr == null || company.eligibleUnencumberedReserve == null) {
        return fail(res, `Missing historical deposit balance or reserve for ${refDate}`, `Historical deposit balance & unencumbered reserve on ${refDate}`, `refDate=${refDate}`, 'wp28CheckReservePending', 'NEEDS_REVIEW');
      }
      if (!company.reserveExcludesEncumbered) {
        return fail(res, 'Reserve includes pledged asset or ineligible institution', 'Unencumbered scheduled-bank/post-office deposit only (Rule 14)', 'reserveExcludesEncumbered=false', 'wp28CheckReservePending');
      }
      if (company.temporaryWithdrawalApprovedUntil && facts.valueDate > company.temporaryWithdrawalApprovedUntil) {
        return fail(res, `Temporary Rule 14 withdrawal permission expired ${company.temporaryWithdrawalApprovedUntil}`, 'Active withdrawal permission or full 10% reserve', `valueDate=${facts.valueDate} > ${company.temporaryWithdrawalApprovedUntil}`, 'wp28CheckReservePending');
      }
      const histDepPaise = parsePaise(histDepStr);
      const reqPaise = divRoundHalfUp(histDepPaise * BigInt(10), BigInt(100));
      const eligPaise = parsePaise(company.eligibleUnencumberedReserve);
      const trace = `RefDate=${refDate}; HistoricalDeposits=₹${formatPaise(histDepPaise)}; Required(10%)=₹${formatPaise(reqPaise)}; Eligible=₹${formatPaise(eligPaise)}`;
      if (eligPaise < reqPaise) {
        const shortfall = reqPaise - eligPaise;
        return fail(res, `Reserve ₹${formatPaise(eligPaise)} below 10% requirement ₹${formatPaise(reqPaise)} (Shortfall ₹${formatPaise(shortfall)})`, `>= ₹${formatPaise(reqPaise)} (10% of ${refDate})`, trace, 'wp28CheckReservePending');
      }
      return { ...res, unit: 'INR', expected: `>= ₹${formatPaise(reqPaise)} (10% on ${refDate})`, observed: `Eligible ₹${formatPaise(eligPaise)} (Surplus ₹${formatPaise(eligPaise - reqPaise)})`, formulaTrace: trace };
    }

    case 'D12_DEPOSIT_DISCLOSURES_EVIDENCE': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/deposits', facts);
      const requiresAttachment = ['verifyNominees', 'closeDeposit', 'payDividend', 'exitMembership'].includes(facts.command);
      if (!subject.allArtifactsCleanAndVerified) {
        return fail(res, 'Uploaded evidence failed integrity/malware check or missing', 'Clean scanned evidence artifact', 'allArtifactsCleanAndVerified=false', 'wp28CheckMissingDocument');
      }
      if (requiresAttachment && subject.evidenceArtifactIds.length === 0) {
        return fail(res, 'Supporting signed document not yet attached', 'Scanned supporting proof attached', `command=${facts.command}; evidence=0`, 'wp28CheckMissingDocument', 'MISSING_EVIDENCE');
      }
      if (!subject.disclosureAcknowledged) {
        return fail(res, 'Rule 12 statutory disclosure not acknowledged', 'Depositor statutory disclosures acknowledged (Rule 12)', 'disclosureAcknowledged=false', 'wp28CheckMissingDocument', 'MISSING_EVIDENCE');
      }
      return { ...res, expected: 'Rule 12 disclosure & verified document artifacts', observed: `${subject.evidenceArtifactIds.length} verified artifact(s)`, formulaTrace: 'allArtifactsCleanAndVerified=true' };
    }

    case 'E01_BORROWER_JOINT_HOLDER': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/lending', facts);
      if (!subject.memberPresent || subject.memberStatus !== 'approved') {
        return fail(res, 'Non-member or unapproved member cannot borrow (Rule 15(1))', 'Active approved member borrower', `memberPresent=${subject.memberPresent}; status=${subject.memberStatus}`, 'wp28CheckMemberInactive');
      }
      if (subject.isJointHolder) {
        if (subject.isFirstNamedJointHolder === false) {
          return fail(res, 'Second-named joint shareholder cannot borrow (Rule 15(1) proviso)', 'First-named joint shareholder only', 'isFirstNamedJointHolder=false');
        }
        if (subject.isFirstNamedJointHolder == null) {
          return fail(res, 'Joint shareholder priority unknown', 'Verified first-named joint shareholder ownership', 'isFirstNamedJointHolder=null', 'wp28CheckReviewRequired', 'NEEDS_REVIEW');
        }
      }
      return { ...res, expected: 'Active member (first-named if joint)', observed: subject.isJointHolder ? 'First-named joint shareholder verified' : 'Active sole member', formulaTrace: `memberStatus=${subject.memberStatus}; joint=${subject.isJointHolder}` };
    }

    case 'E02_AUDITED_DEPOSIT_LOAN_CAP': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/lending', facts);
      if (subject.hasPriorLoanDefault) {
        return fail(res, 'Borrower has overdue/NPA default blocking fresh lending (Rule 15(3))', 'Zero active borrower defaults', 'hasPriorLoanDefault=true');
      }
      if (!company.auditedDepositTotal) {
        return fail(res, 'Last audited annual deposit total unavailable', 'Audited deposit base for Rule 15(2) tier', 'auditedDepositTotal=null', 'wp28CheckStatutoryPending', 'NEEDS_REVIEW');
      }
      const audDepPaise = parsePaise(company.auditedDepositTotal);
      const limit = auditedLoanLimit(company);
      if (!limit) {
        return fail(res, `Audited deposits exactly ₹${company.auditedDepositTotal} on tier boundary — legal interpretation required`, 'Signed Rule 15(2) boundary classification', `auditedDepositTotal==${formatPaise(audDepPaise)}`, 'wp28CheckReviewRequired', 'NEEDS_REVIEW');
      }
      const { tierCapPaise, effectiveTierCap } = limit;
      const existingExp = parsePaise(subject.existingMemberLoanExposure ?? '0.00');
      const reqAmt = parsePaise(subject.requestedAmount ?? '0.00');
      const projectedExp = existingExp + reqAmt;
      const trace = `AuditedDeposits=₹${formatPaise(audDepPaise)}; TierCap=₹${formatPaise(tierCapPaise)}; Profit3Yr=${company.threeConsecutiveProfitYears}; EffectiveCap=₹${formatPaise(effectiveTierCap)}; Exposure=₹${formatPaise(projectedExp)}`;
      if (projectedExp > effectiveTierCap) {
        return fail(res, `Projected loan exposure ₹${formatPaise(projectedExp)} exceeds Rule 15(2) cap ₹${formatPaise(effectiveTierCap)}`, `<= ₹${formatPaise(effectiveTierCap)}`, trace);
      }
      return { ...res, unit: 'INR', expected: `<= ₹${formatPaise(effectiveTierCap)} (Rule 15(2))`, observed: `Projected ₹${formatPaise(projectedExp)}`, formulaTrace: trace };
    }

    case 'E03_GOLD_JEWEL_COLLATERAL_LTV': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/lending', facts);
      if (subject.collateralClass !== 'GOLD') {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: `Collateral class is ${subject.collateralClass ?? 'NONE'}` };
      }
      if (!subject.custodyVerified || subject.custodyDiscrepancy || !subject.collateralValue) {
        return fail(res, 'Gold custody/appraisal unverified or discrepancy flagged', 'Verified dual custody & appraisal valuation', `custody=${subject.custodyVerified}; discrepancy=${subject.custodyDiscrepancy}`, 'wp28CheckCustodyPending');
      }
      if ((subject.tenureMonths ?? 0) > 12) {
        return fail(res, `Gold loan term ${subject.tenureMonths}m > statutory 12m max (Rule 15(4)(a))`, '<= 12 months', `tenure=${subject.tenureMonths}m`);
      }
      const valPaise = parsePaise(subject.collateralValue);
      const statCapPaise = divRoundHalfUp(valPaise * BigInt(80), BigInt(100));
      const compLtv = subject.companyMaxLtvPct ? parsePaise(subject.companyMaxLtvPct) : parsePaise('80.00');
      const compCapPaise = divRoundHalfUp(valPaise * compLtv, BigInt(10000));
      const reqPaise = parsePaise(subject.requestedAmount ?? '0.00');
      const trace = `Valuation=₹${formatPaise(valPaise)}; Statutory80%=₹${formatPaise(statCapPaise)}; Company(${subject.companyMaxLtvPct ?? '80'}%)=₹${formatPaise(compCapPaise)}; Requested=₹${formatPaise(reqPaise)}`;
      if (reqPaise > statCapPaise) {
        return fail({ ...res, controlClass: 'STATUTORY_RULE' }, `₹${formatPaise(reqPaise)} exceeds statutory 80% LTV cap ₹${formatPaise(statCapPaise)}`, `<= ₹${formatPaise(statCapPaise)} (80% statutory cap)`, trace);
      }
      if (reqPaise > compCapPaise) {
        return fail({ ...res, controlClass: 'COMPANY_POLICY' }, `₹${formatPaise(reqPaise)} exceeds stricter company LTV cap ₹${formatPaise(compCapPaise)} (${subject.companyMaxLtvPct}%)`, `<= ₹${formatPaise(compCapPaise)} (Company policy; statutory 80% = ₹${formatPaise(statCapPaise)})`, trace);
      }
      return { ...res, unit: 'INR', expected: `<= ₹${formatPaise(compCapPaise)} (Company ${subject.companyMaxLtvPct ?? '80'}% / Statutory 80% = ₹${formatPaise(statCapPaise)})`, observed: `Requested ₹${formatPaise(reqPaise)}`, formulaTrace: trace };
    }

    case 'E04_PROPERTY_SECURITY_CONCENTRATION': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/lending', facts);
      if (subject.collateralClass !== 'PROPERTY') {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: `Collateral class is ${subject.collateralClass ?? 'NONE'}` };
      }
      if (!subject.propertyTitleVerified || !subject.collateralValue) {
        return fail(res, 'Property title/registered mortgage or valuation unverified', 'Verified title & registered mortgage (Rule 15(4)(b))', 'propertyTitleVerified=false', 'wp28CheckCustodyPending');
      }
      if ((subject.tenureMonths ?? 0) > 84) {
        return fail(res, `Property loan term ${subject.tenureMonths}m > statutory 84m max`, '<= 84 months (7 years)', `tenure=${subject.tenureMonths}m`);
      }
      const valPaise = parsePaise(subject.collateralValue);
      const ltv50Cap = divRoundHalfUp(valPaise * BigInt(50), BigInt(100));
      const reqPaise = parsePaise(subject.requestedAmount ?? '0.00');
      if (reqPaise > ltv50Cap) {
        return fail(res, `Requested ₹${formatPaise(reqPaise)} exceeds 50% property LTV ₹${formatPaise(ltv50Cap)}`, `<= ₹${formatPaise(ltv50Cap)}`, `valuation=${formatPaise(valPaise)} * 50%`);
      }
      if (company.propertyLoanPortfolioOutstanding != null && company.totalLoanPortfolioOutstanding != null) {
        const propOut = parsePaise(company.propertyLoanPortfolioOutstanding) + reqPaise;
        const totOut = parsePaise(company.totalLoanPortfolioOutstanding) + reqPaise;
        if (totOut > BigInt(0) && propOut * BigInt(2) > totOut) {
          return fail(res, `Property portfolio concentration exceeds 50% (₹${formatPaise(propOut)} / ₹${formatPaise(totOut)})`, '<= 50% total loan book in property loans', `${formatPaise(propOut)} > 50% * ${formatPaise(totOut)}`);
        }
      }
      return { ...res, unit: 'INR', expected: `<= ₹${formatPaise(ltv50Cap)} (50% LTV), <= 84m, <= 50% book`, observed: `Requested ₹${formatPaise(reqPaise)}, ${subject.tenureMonths}m`, formulaTrace: `ltv50Cap=${formatPaise(ltv50Cap)}` };
    }

    case 'E05_FD_OTHER_SECURITY': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/lending', facts);
      if (subject.collateralClass === 'GOLD' || subject.collateralClass === 'PROPERTY' || !subject.collateralClass) {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: `Collateral class is ${subject.collateralClass ?? 'NONE'}` };
      }
      if (subject.collateralClass !== 'FD_LIEN') {
        return fail(res, `Collateral class ${subject.collateralClass} is not enabled/offered in platform`, 'Supported FD_LIEN, GOLD or PROPERTY only (Rule 15(4)(c))', `unsupported collateralClass=${subject.collateralClass}`);
      }
      if (!subject.fdCollateralActiveUnencumbered) {
        return fail(res, 'Own FD collateral inactive, missing or already encumbered', 'Active unencumbered member FD', 'fdCollateralActiveUnencumbered=false', 'wp28CheckCustodyPending');
      }
      if (subject.fdRemainingMaturityMonths != null && subject.tenureMonths != null && subject.fdRemainingMaturityMonths < subject.tenureMonths) {
        return fail(res, `Loan term ${subject.tenureMonths}m exceeds FD remaining maturity ${subject.fdRemainingMaturityMonths}m`, `Tenure <= FD remaining maturity (${subject.fdRemainingMaturityMonths}m)`, `${subject.tenureMonths} > ${subject.fdRemainingMaturityMonths}`);
      }
      return { ...res, expected: 'Active unencumbered own FD covering tenure', observed: `FD lien verified (${subject.fdRemainingMaturityMonths ?? 'verified'}m remaining)`, formulaTrace: 'FD_LIEN unencumbered & term <= remaining maturity' };
    }

    case 'E06_LOAN_INTEREST_SPREAD_EQUALITY': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/lending', facts);
      if (subject.annualRatePct == null) {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'No loan rate evaluated for this command' };
      }
      if (!company.highestOfferedDepositRatePct) {
        return fail(res, 'Highest applicable offered deposit rate missing', 'Known highest offered deposit rate (Rule 16)', 'highestOfferedDepositRatePct=null', 'wp28CheckReviewRequired', 'NEEDS_REVIEW');
      }
      if (subject.interestMethod === 'FLAT') {
        return fail(res, 'Flat interest method prohibited under Rule 16', 'Reducing-balance calculation', 'interestMethod=FLAT');
      }
      if (subject.verifiedLoanRateSlabOverrideId) {
        return {
          ...res,
          unit: '%',
          evidenceIds: [subject.verifiedLoanRateSlabOverrideId],
          expected: 'Governed Rule 16 stepped-rate slab override',
          observed: `${subject.annualRatePct}% (Reducing balance, slab override verified)`,
          formulaTrace: `verifiedLoanRateSlabOverrideId=${subject.verifiedLoanRateSlabOverrideId}`,
        };
      }
      if (subject.classEqualityViolated) {
        return fail(res, 'Discriminatory class pricing violates Rule 16 equality', 'Uniform rate per loan class', 'classEqualityViolated=true');
      }
      const maxRateBps = parsePaise(company.highestOfferedDepositRatePct) + parsePaise('7.50');
      const selRateBps = parsePaise(subject.annualRatePct);
      const trace = `HighestDepositRate=${company.highestOfferedDepositRatePct}% + 7.50% = ${formatPaise(maxRateBps)}%; Selected=${subject.annualRatePct}%`;
      if (selRateBps > maxRateBps) {
        return fail(res, `Loan rate ${subject.annualRatePct}% exceeds Rule 16 cap ${formatPaise(maxRateBps)}%`, `<= ${formatPaise(maxRateBps)}% (Reducing balance)`, trace);
      }
      return { ...res, unit: '%', expected: `<= ${formatPaise(maxRateBps)}% (Reducing balance)`, observed: `${subject.annualRatePct}% (Reducing balance)`, formulaTrace: trace };
    }

    case 'E07_EXECUTION_TIME_RECHECK': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/lending', facts);
      return { ...res, expected: 'Authoritative lock & pre-posting re-evaluation', observed: `Stage ${facts.stage} payload verified`, formulaTrace: 'Canonical execution lock & payload digest check' };
    }

    case 'F01_BRANCH_ELIGIBILITY': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/company', facts);
      if (!subject.branchState || !company.registeredState) {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'No branch opening check in this command' };
      }
      if (subject.branchState.toLowerCase() !== company.registeredState.toLowerCase()) {
        return fail(res, `Branch state ${subject.branchState} differs from registered state ${company.registeredState}`, 'Same state only (Rule 10(3))', `${subject.branchState} != ${company.registeredState}`);
      }
      if (!company.threeConsecutiveProfitYears || !company.statutoryFilingsUpToDate) {
        return fail(res, `Profit3Yr=${company.threeConsecutiveProfitYears}, Filings=${String(company.statutoryFilingsUpToDate)}`, '3 consecutive PAT years & current filings (Rule 10(1))', 'branch profitability/filings check');
      }
      const needsRd = (company.approvedActiveBranchesSameDistrict ?? 0) >= 3 || !subject.branchSameDistrict;
      if (needsRd && subject.branchRdPermissionVerified !== true) {
        return fail(res, '4th+ or outside-district branch lacks verified RD permission', 'Regional Director approval & notice (Rule 10(2)/(4))', `activeBranches=${company.approvedActiveBranchesSameDistrict}; sameDistrict=${subject.branchSameDistrict}; rdPermission=${String(subject.branchRdPermissionVerified)}`, 'wp28CheckReviewRequired', 'MISSING_EVIDENCE');
      }
      return { ...res, expected: 'Rule 10 branch opening criteria satisfied', observed: `${subject.branchState} (RD permission=${subject.branchRdPermissionVerified ?? 'N/A'})`, formulaTrace: 'sameState && 3yrPAT && rdPermissionIfNeeded' };
    }

    case 'F02_BRANCH_CLOSURE': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/company', facts);
      if (!subject.branchClosureInput) {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Applies only to branch closure requests' };
      }
      if (!subject.branchClosureInput.boardPlanApproved || !subject.branchClosureInput.ndhNoticeIssued || subject.branchClosureInput.strandedLiabilitiesCount > 0) {
        return fail(res, `BoardPlan=${subject.branchClosureInput.boardPlanApproved}, Notice=${subject.branchClosureInput.ndhNoticeIssued}, Stranded=${subject.branchClosureInput.strandedLiabilitiesCount}`, 'Approved obligations transfer plan, NDH notice & zero stranded liabilities (Rule 10(6)-(7))', 'branch closure gate failed');
      }
      return { ...res, expected: 'Board plan, NDH notice & zero stranded accounts', observed: 'Verified closure milestones', formulaTrace: 'stranded=0 && notice=true' };
    }

    case 'F03_COLLECTIONS_BRANCH_OPS': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/teller', facts);
      if (!subject.branchActive) {
        return fail(res, 'Active branch authorization missing', 'Active authorized branch', 'branchActive=false', 'wp28CheckBranchInactive');
      }
      if (facts.command === 'collectFieldDeposit' && !company.fieldCollectionPermitted) {
        return fail(res, 'Field collection prohibited unless expressly reviewed & permitted', 'Permitted branch counter or reviewed field scope (Rule 6)', 'fieldCollectionPermitted=false');
      }
      if ((facts.command === 'collectFieldDeposit' || facts.command === 'collectMixedReceipt') && !subject.tellerSessionOpen) {
        return fail(res, 'No open teller cash session', 'Open branch teller session', 'tellerSessionOpen=false', 'wp28CheckTellerClosed');
      }
      return { ...res, expected: 'Authorized branch & teller counter control', observed: 'Branch & operational authority active', formulaTrace: `branchActive=true; tellerOpen=${subject.tellerSessionOpen}` };
    }

    case 'F04_DIVIDEND_LIMITS': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/shares', facts);
      if (facts.command !== 'payDividend') {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Applies only to dividend declaration' };
      }
      if (subject.dividendSettlementVerified) {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Settlement of a verified existing dividend obligation' };
      }
      if (!subject.dividendInput) {
        return fail(res, 'Verified dividend facts unavailable', 'Verified fiscal-year declarations and distributable profit', 'Missing dividend facts', 'wp28CheckReviewRequired', 'MISSING_EVIDENCE');
      }
      const rate = parseDividendRate(subject.dividendInput.cumulativeFiscalRatePct);
      const maxRate = parseDividendRate(NIDHI_STATUTORY_DIVIDEND_RATE_CAP);
      const profitPaise = parsePaise(subject.dividendInput.distributableProfitAvailable);
      const propAmtPaise = parsePaise(subject.dividendInput.proposedDividendAmount);
      if (rate > maxRate) {
        return fail(res, `Cumulative dividend ${subject.dividendInput.cumulativeFiscalRatePct}% > 25.00% statutory ceiling (Rule 18)`, '<= 25.00% per annum', `${subject.dividendInput.cumulativeFiscalRatePct}% > 25.00%`);
      }
      if (propAmtPaise > profitPaise) {
        return fail(res, `Dividend ₹${formatPaise(propAmtPaise)} exceeds distributable profit ₹${formatPaise(profitPaise)}`, '<= distributable profit', `${formatPaise(propAmtPaise)} > ${formatPaise(profitPaise)}`);
      }
      return { ...res, unit: '%', expected: '<= 25.00% & within distributable profit', observed: `${subject.dividendInput.cumulativeFiscalRatePct}% (₹${formatPaise(propAmtPaise)})`, formulaTrace: `rate<=${NIDHI_STATUTORY_DIVIDEND_RATE_CAP} && amt<=profit` };
    }

    case 'F05_MORTGAGE_PRUDENTIAL_NPA': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/accounting', facts);
      const lc = subject.loanClassificationInput;
      if (!lc || lc.assetClass === 'JEWEL_OVERDUE') {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Applies to Rule 20 mortgage asset classification/provisioning' };
      }
      if (lc.isRescheduledWithoutCure) {
        return fail(res, 'Loan rescheduling cannot auto-upgrade NPA without cure performance (Rule 20(5))', 'Satisfactory post-reschedule cure track before upgrade', 'isRescheduledWithoutCure=true');
      }
      if (lc.courtDeductionVerified === false) {
        return fail(res, 'Collateral deduction without verified court/legal evidence', 'Independent legal evidence for collateral deduction', 'courtDeductionVerified=false', 'wp28CheckReviewRequired', 'NEEDS_REVIEW');
      }
      const reqPct: Record<string, string> = { STANDARD: '0.00', SUBSTANDARD: '10.00', DOUBTFUL: '25.00', LOSS: '100.00' };
      const minPct = parsePaise(reqPct[lc.assetClass] ?? '0.00');
      if (lc.provisionPctApplied == null || parsePaise(lc.provisionPctApplied) < minPct) {
        return fail(res, `Applied provision ${lc.provisionPctApplied ?? '0'}% < Rule 20 ${lc.assetClass} floor ${formatPaise(minPct)}%`, `>= ${formatPaise(minPct)}% provision`, `${lc.assetClass} requires ${formatPaise(minPct)}%`);
      }
      return { ...res, unit: '%', expected: `>= ${formatPaise(minPct)}% (${lc.assetClass})`, observed: `${lc.provisionPctApplied}% applied`, formulaTrace: `Rule 20 ${lc.assetClass} >= ${formatPaise(minPct)}%` };
    }

    case 'F06_JEWEL_LOAN_PRUDENTIAL_NPA': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/lending', facts);
      const lc = subject.loanClassificationInput;
      if (!lc || lc.assetClass !== 'JEWEL_OVERDUE') {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Applies to overdue jewel loans beyond maturity (Rule 20(6))' };
      }
      if (lc.accruedIncomeAfterCutoff || lc.autoSaleAttempted) {
        return fail(res, `Rule 20(6) violation: accruedAfterCutoff=${Boolean(lc.accruedIncomeAfterCutoff)}, autoSale=${Boolean(lc.autoSaleAttempted)}`, 'Stop income accrual past 3-month window & prohibit auto-sale', 'Rule 20(6)(a)-(d) guard');
      }
      return { ...res, expected: '3-month window income cessation & lawful recovery', observed: 'Provisioning & income cessation enforced', formulaTrace: 'Rule 20(6) jewel treatment compliant' };
    }

    case 'F07_STATUTORY_CALENDAR_NDH': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/compliance', facts);
      if (!subject.ndhFilingInput) {
        return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: 'Applies to NDH-1..5 statutory filing checks' };
      }
      if (subject.ndhFilingInput.markedFiledFromExportOnly || !subject.ndhFilingInput.hasSrnReceipt) {
        return fail(res, 'Export alone cannot mark statutory return filed without MCA SRN receipt', 'Verified MCA SRN filing receipt (Rules 5, 21, 22)', `hasSrn=${subject.ndhFilingInput.hasSrnReceipt}; exportOnly=${subject.ndhFilingInput.markedFiledFromExportOnly}`);
      }
      return { ...res, expected: 'SRN filing receipt attached', observed: `${subject.ndhFilingInput.formCode} filed with verified SRN`, formulaTrace: `form=${subject.ndhFilingInput.formCode}; hasSrnReceipt=true` };
    }

    case 'F08_DIRECTORS_AUDITORS_ENFORCEMENT': {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/company', facts);
      if (company.activeEnforcementHold) {
        return fail(res, 'Active regulatory enforcement restriction order on company', 'No active blocking MCA direction (Rules 23–25)', 'activeEnforcementHold=true');
      }
      if (company.directorAuditorCompliant === false) {
        return fail(res, 'Director or auditor tenure ceiling exceeded (Rules 17, 19)', 'Compliant director & auditor rotation tenure', 'directorAuditorCompliant=false', 'wp28CheckReviewRequired', 'NEEDS_REVIEW');
      }
      if (company.directorAuditorCompliant == null) {
        return { ...res, status: 'NEEDS_REVIEW', severity: 'REVIEW', reviewRequired: true, expected: 'Reviewed director & auditor tenure dossier', observed: 'Manual governance attestation pending', formulaTrace: 'directorAuditorCompliant=null', messageKey: 'wp28CheckReviewRequired' };
      }
      return { ...res, expected: 'Compliant director/auditor tenure & clean orders', observed: 'Governance tenure verified', formulaTrace: 'directorAuditorCompliant=true && enforcementHold=false' };
    }

    default: {
      const res = makeBaseResult(meta.clauseCode, meta.legacyGroup, meta.controlClass, meta.citation, meta.title, meta.sourceCode, meta.sourcePage, '/nidhi/app/compliance', facts);
      return { ...res, applicable: false, status: 'NOT_APPLICABLE', applicabilityReason: `Non-executable inventory record (${handlerKey})` };
    }
  }
}
