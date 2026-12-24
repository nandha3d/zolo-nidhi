import type { NidhiCommand } from '../policy';

export type RegulatoryControlClass =
  | 'STATUTORY_RULE'
  | 'COMPANY_POLICY'
  | 'PRODUCT_TERM'
  | 'OPERATIONAL_CONTROL'
  | 'MANUAL_ATTESTATION';

export type RegulatoryExecutionMode =
  | 'MACHINE'
  | 'HUMAN'
  | 'EXTERNAL'
  | 'MANUAL_MONITORING'
  | 'NOT_OFFERED'
  | 'DEFINITION';

export type NidhiCompanyCohort =
  | 'PRE_2014'
  | 'COHORT_2014_2019'
  | 'COHORT_2019_2022'
  | 'POST_2022';

export const ALL_COMPANY_COHORTS: readonly NidhiCompanyCohort[] = [
  'PRE_2014',
  'COHORT_2014_2019',
  'COHORT_2019_2022',
  'POST_2022',
];

export type StatutoryClauseSeed = {
  clauseCode: string;
  legacyGroup: string;
  controlClass: RegulatoryControlClass;
  executionMode: RegulatoryExecutionMode;
  citation: string;
  title: string;
  paraphrase: string;
  sourceCode: string;
  sourcePage: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  applicableCohorts: readonly NidhiCompanyCohort[];
  commands: readonly NidhiCommand[];
  handlerKey: string;
  handlerVersion: string;
  parameters: Record<string, unknown>;
  evidenceContract: {
    requiredCategories: string[];
    independentReviewRequired: boolean;
    requiresCaCsSignoff?: boolean;
  };
};

export const REGISTERED_HANDLER_KEYS = new Set<string>([
  'C01_COMPANY_COHORT_DECLARATION',
  'C02_NEW_ENTITY_ONBOARDING',
  'C03_COMPANY_IDENTITY_CAPITAL',
  'C04_OPERATING_RESTRICTIONS',
  'C05_PROHIBITED_ACTIVITIES',
  'D01_MEMBER_ELIGIBILITY_KYC',
  'D02_MEMBER_THRESHOLD_GUARDIAN',
  'D03_SHARE_DENOMINATION_HOLDINGS',
  'D04_SHARE_TRANSFER_OBLIGATIONS',
  'D05_AUDITED_NOF_DEPOSIT_CAP',
  'D06_MINIMUM_CAPITAL_NOF',
  'D07_DEPOSIT_PRODUCT_TENURE',
  'D08_SAVINGS_INTEREST_CEILING',
  'D09_FD_RD_RATE_CEILING',
  'D10_PREMATURE_CLOSURE_DEATH_CLAIM',
  'D11_RULE14_HISTORICAL_RESERVE',
  'D12_DEPOSIT_DISCLOSURES_EVIDENCE',
  'E01_BORROWER_JOINT_HOLDER',
  'E02_AUDITED_DEPOSIT_LOAN_CAP',
  'E03_GOLD_JEWEL_COLLATERAL_LTV',
  'E04_PROPERTY_SECURITY_CONCENTRATION',
  'E05_FD_OTHER_SECURITY',
  'E06_LOAN_INTEREST_SPREAD_EQUALITY',
  'E07_EXECUTION_TIME_RECHECK',
  'F01_BRANCH_ELIGIBILITY',
  'F02_BRANCH_CLOSURE',
  'F03_COLLECTIONS_BRANCH_OPS',
  'F04_DIVIDEND_LIMITS',
  'F05_MORTGAGE_PRUDENTIAL_NPA',
  'F06_JEWEL_LOAN_PRUDENTIAL_NPA',
  'F07_STATUTORY_CALENDAR_NDH',
  'F08_DIRECTORS_AUDITORS_ENFORCEMENT',
  'NON_EXECUTABLE_DEFINITION',
  'NON_EXECUTABLE_NOT_OFFERED',
  'NON_EXECUTABLE_MANUAL_MONITORING',
]);

// Rule 18, as substituted by G.S.R. 301(E) (2022).
export const NIDHI_STATUTORY_DIVIDEND_RATE_CAP = '25.00';
export const NIDHI_STATUTORY_MINIMUM_MEMBERS = 200;

export const STARTER_STATUTORY_CLAUSES: readonly StatutoryClauseSeed[] = [
  // WP29-C: Company Cohort, Identity & Prohibitions
  {
    clauseCode: 'WP29-CLAUSE-C-01',
    legacyGroup: 'N01',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Companies Act 2013 s.406; Nidhi Rules 2014 rr.2, 3A, 3B, 23A, 23B',
    title: 'Company cohort, Gazette declaration & NDH-4 status',
    paraphrase: 'Resolve incorporation cohort, NDH-4 approval, Gazette declaration and commencement proof without inferring deemed approval.',
    sourceCode: 'SRC-2022',
    sourcePage: 'p.7–9',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['openDeposit', 'acceptDeposit', 'collectFieldDeposit', 'collectMixedReceipt', 'renewDeposit', 'sanctionSecuredLoan', 'fundSecuredLoan', 'approveDepositLimits', 'publishDepositProduct', 'activateImport'],
    handlerKey: 'C01_COMPANY_COHORT_DECLARATION',
    handlerVersion: '1.0.0',
    parameters: { requireGazetteDeclaration: true, requireCommencementVerified: true },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-C-02',
    legacyGroup: 'N01',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'HUMAN',
    citation: 'Nidhi Rules 2014 r.3B(1)–(7); Companies Act s.10A',
    title: 'New entity onboarding, NDH-4 120-day filing & fit-and-proper dossier',
    paraphrase: 'Post-2022 companies must prove NDH-4 filing within 120 days, fit-and-proper status and s.10A commencement before regulated operations.',
    sourceCode: 'SRC-2022',
    sourcePage: 'p.8–9',
    effectiveFrom: '2022-04-19',
    effectiveTo: null,
    applicableCohorts: ['POST_2022'],
    commands: ['openDeposit', 'acceptDeposit', 'sanctionSecuredLoan', 'fundSecuredLoan', 'activateImport'],
    handlerKey: 'C02_NEW_ENTITY_ONBOARDING',
    handlerVersion: '1.0.0',
    parameters: { ndh4FilingWindowDays: 120, requireFitAndProper: true, requireCommencement: true },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-C-03',
    legacyGroup: 'N01',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.4(1)–(5); 2024 Amendment G.S.R. 413(E)',
    title: 'Company public status, share restrictions & Rule 4(5) Nidhi naming',
    paraphrase: 'Check public company identity, paid-up equity floor, no preference shares and post-2024 Rule 4(5) naming compliance.',
    sourceCode: 'SRC-2024',
    sourcePage: 'p.2',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['approveShareTerms', 'allotShares', 'openDeposit', 'sanctionSecuredLoan', 'activateImport'],
    handlerKey: 'C03_COMPANY_IDENTITY_CAPITAL',
    handlerVersion: '1.0.0',
    parameters: { requirePublicCompany: true, forbidPreferenceShares: true, requireRule4_5DeclarationForName: true },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-C-04',
    legacyGroup: 'N01',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 rr.3A, 23A, 6',
    title: 'Operating restrictions vs lawful existing-obligation servicing',
    paraphrase: 'Block new deposits, renewals and new loans when suspended/restricted while allowing independently reviewed servicing/recovery of existing contracts.',
    sourceCode: 'SRC-2019',
    sourcePage: 'p.3',
    effectiveFrom: '2019-08-15',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['openDeposit', 'acceptDeposit', 'renewDeposit', 'sanctionSecuredLoan', 'fundSecuredLoan', 'repayLoan', 'closeDeposit', 'payInterest', 'recoverLoan', 'collectMixedReceipt', 'correctFinancialEvent'],
    handlerKey: 'C04_OPERATING_RESTRICTIONS',
    handlerVersion: '1.0.0',
    parameters: { denyRenewalWhenRestricted: true, requireReviewedServicingFlag: true },
    evidenceContract: { requiredCategories: [], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-C-05',
    legacyGroup: 'N01',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.6(a)–(l)',
    title: 'Prohibited business activities & Rule 6 negative command block',
    paraphrase: 'Enforce hard block on unsecured loans, current accounts, public deposit solicitation, repledge, mobilization commission and borrow-to-lend.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.3–4',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['openDeposit', 'acceptDeposit', 'sanctionSecuredLoan', 'fundSecuredLoan', 'activateImport'],
    handlerKey: 'C05_PROHIBITED_ACTIVITIES',
    handlerVersion: '1.0.0',
    parameters: { requirePrivateMemberCommunicationOnly: true },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },

  // WP29-D: Members, Shares, NOF & Deposits
  {
    clauseCode: 'WP29-CLAUSE-D-01',
    legacyGroup: 'N02',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'HUMAN',
    citation: 'Nidhi Rules 2014 rr.6(f),(h), 8(1)–(3), 12(3)–(4)',
    title: 'Individual adult member eligibility & verified KYC',
    paraphrase: 'Block body corporate, trust or minor membership; enforce age >= 18 and verified KYC identity/address proof.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.4–5',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['admitMember', 'verifyNominees', 'allotShares', 'openDeposit', 'acceptDeposit', 'sanctionSecuredLoan', 'fundSecuredLoan'],
    handlerKey: 'D01_MEMBER_ELIGIBILITY_KYC',
    handlerVersion: '1.0.0',
    parameters: { minimumAgeYears: 18, disallowCorporateAndTrust: true },
    evidenceContract: { requiredCategories: ['KYC'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-02',
    legacyGroup: 'N02',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.5(1)(a), r.8(2)–(3)',
    title: 'Minimum 200-member threshold & minor guardian deposit exception',
    paraphrase: 'Maintain >= 200 active members on exits and allow minor deposits strictly via verified adult member natural/legal guardian.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.5',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['exitMembership', 'openDeposit', 'acceptDeposit'],
    handlerKey: 'D02_MEMBER_THRESHOLD_GUARDIAN',
    handlerVersion: '1.0.0',
    parameters: { minimumActiveMembers: NIDHI_STATUTORY_MINIMUM_MEMBERS, requireGuardianForMinorDeposit: true },
    evidenceContract: { requiredCategories: ['KYC', 'DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-03',
    legacyGroup: 'N03',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.7(1)–(3)',
    title: 'Equity share nominal value (>= ₹10) & minimum member shareholding',
    paraphrase: 'Enforce fully paid equity shares >= ₹10 nominal value, zero issue fee and deposit-type minimum shareholding (10 FD / 1 RD-savings or company stricter minimum).',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.4',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['approveShareTerms', 'admitMember', 'allotShares', 'openDeposit', 'acceptDeposit', 'renewDeposit', 'sanctionSecuredLoan', 'fundSecuredLoan'],
    handlerKey: 'D03_SHARE_DENOMINATION_HOLDINGS',
    handlerVersion: '1.0.0',
    parameters: { minNominalValue: '10.00', statutoryMinFdShares: 10, statutoryMinRdShares: 1, forbidIssueCharge: true },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-04',
    legacyGroup: 'N03',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.8(4)',
    title: '50% cumulative share transfer cap while obligations remain active',
    paraphrase: 'Prevent transferring > 50% cumulative shares held at loan/deposit inception while obligation exists or falling below minimum required shares.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.5',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['transferShares', 'exitMembership'],
    handlerKey: 'D04_SHARE_TRANSFER_OBLIGATIONS',
    handlerVersion: '1.0.0',
    parameters: { maxCumulativeTransferPctWhileObligated: 50 },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-05',
    legacyGroup: 'N04',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 rr.3(1)(d), 9, 11(1)–(4)',
    title: 'Audited Net Owned Funds (NOF) & 20:1 deposit liability ceiling',
    paraphrase: 'Compute NOF from audited equity + free reserves - losses - intangibles and enforce total deposits <= min(20 * NOF, company cap).',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.6',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['approveDepositLimits', 'openDeposit', 'acceptDeposit', 'collectFieldDeposit', 'collectMixedReceipt', 'renewDeposit'],
    handlerKey: 'D05_AUDITED_NOF_DEPOSIT_CAP',
    handlerVersion: '1.0.0',
    parameters: { statutoryNofMultiplier: 20, maxAuditAgeDays: 455 },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true, requiresCaCsSignoff: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-06',
    legacyGroup: 'N04',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 rr.4(1), 9; 2022 Amendment G.S.R. 301(E)',
    title: 'Minimum paid-up equity capital (₹10 lakh) & NOF floor (₹20 lakh / cohort transition)',
    paraphrase: 'Verify audited paid-up capital >= ₹10 lakh and NOF >= ₹20 lakh (or approved pre-2022 transition floor only when cohort verified).',
    sourceCode: 'SRC-2022',
    sourcePage: 'p.9–10',
    effectiveFrom: '2022-04-19',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['approveDepositLimits', 'openDeposit', 'acceptDeposit'],
    handlerKey: 'D06_MINIMUM_CAPITAL_NOF',
    handlerVersion: '1.0.0',
    parameters: { minPaidUpCapitalPost2022: '1000000.00', minNofPost2022: '2000000.00', minPaidUpCapitalPre2022: '500000.00', minNofPre2022: '1000000.00' },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true, requiresCaCsSignoff: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-07',
    legacyGroup: 'N05',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.13(1)–(3)',
    title: 'FD (6–60 months) & ordinary RD (12–60 months) product tenure limits',
    paraphrase: 'Enforce FD 6..60 months and RD 12..60 months unless an explicitly reviewed mortgage-linked RD exception applies.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.7',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['publishDepositProduct', 'openDeposit', 'renewDeposit'],
    handlerKey: 'D07_DEPOSIT_PRODUCT_TENURE',
    handlerVersion: '1.0.0',
    parameters: { minFdMonths: 6, maxFdMonths: 60, minRdMonths: 12, maxRdMonths: 60 },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-08',
    legacyGroup: 'N05',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.13(4)',
    title: 'Savings interest-qualifying balance ceiling (₹1,00,000) & rate spread',
    paraphrase: 'Cap interest-qualifying savings balance at ₹1,00,000 and validate rate <= nationalised-bank savings rate + 2%.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.7',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['publishDepositProduct', 'openDeposit', 'acceptDeposit', 'payInterest'],
    handlerKey: 'D08_SAVINGS_INTEREST_CEILING',
    handlerVersion: '1.0.0',
    parameters: { interestQualifyingBalanceCap: '100000.00', maxSpreadAboveBenchmarkPct: '2.00' },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-09',
    legacyGroup: 'N05',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'EXTERNAL',
    citation: 'Nidhi Rules 2014 r.13(5); RBI NBFC Public Deposit Directions',
    title: 'FD/RD interest rate ceiling <= operative RBI NBFC limit',
    paraphrase: 'Validate effective FD/RD interest rate against reviewed operative RBI NBFC deposit ceiling (fail closed when ceiling source unverified).',
    sourceCode: 'SRC-RBI',
    sourcePage: 'Master Direction r.13(5)',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['approveDepositLimits', 'publishDepositProduct', 'openDeposit', 'renewDeposit'],
    handlerKey: 'D09_FD_RD_RATE_CEILING',
    handlerVersion: '1.0.0',
    parameters: { requireReviewedExternalDirective: true },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-10',
    legacyGroup: 'N06',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.13(6)(a)–(c) & proviso',
    title: 'Premature deposit lock-in (<3m), interest reduction & death claim exception',
    paraphrase: 'Block ordinary premature closure < 3 months, pay 0% for 3..6 months, deduct >= 2% from >= 6 months, and require verified death/nominee proof for death exception.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.7–8',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['publishDepositProduct', 'closeDeposit', 'renewDeposit'],
    handlerKey: 'D10_PREMATURE_CLOSURE_DEATH_CLAIM',
    handlerVersion: '1.0.0',
    parameters: { lockInMonths: 3, zeroInterestUntilMonths: 6, earlyClosureRatePenaltyPct: '2.00' },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-11',
    legacyGroup: 'N07',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.14 & proviso',
    title: 'Rule 14 unencumbered term deposit reserve (>= 10% historical deposits)',
    paraphrase: 'Verify >= 10% unencumbered reserve based on last approved working day of second preceding month; block missing calendar/history or pledged reserves.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.8',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['approveDepositLimits', 'openDeposit', 'acceptDeposit', 'collectFieldDeposit', 'collectMixedReceipt', 'renewDeposit'],
    handlerKey: 'D11_RULE14_HISTORICAL_RESERVE',
    handlerVersion: '1.0.0',
    parameters: { minReservePct: 10, lookbackMonths: 2 },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true, requiresCaCsSignoff: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-D-12',
    legacyGroup: 'N13',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'HUMAN',
    citation: 'Nidhi Rules 2014 r.12(1)–(4)',
    title: 'Statutory deposit application form disclosures & depositor attestation',
    paraphrase: 'Require Rule 12 statement disclosures, depositor introduction/KYC verification and unaltered attested evidence.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.6–7',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['verifyNominees', 'publishDepositProduct', 'openDeposit', 'acceptDeposit', 'closeDeposit', 'payInterest'],
    handlerKey: 'D12_DEPOSIT_DISCLOSURES_EVIDENCE',
    handlerVersion: '1.0.0',
    parameters: { requireAcknowledgedDisclosure: true },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },

  // WP29-E: Secured Lending
  {
    clauseCode: 'WP29-CLAUSE-E-01',
    legacyGroup: 'N08',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.15(1)',
    title: 'Member-only borrower & first-named joint shareholder eligibility',
    paraphrase: 'Restrict loans strictly to active verified members and solely to first-named holder in joint shareholding.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.8',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['sanctionSecuredLoan', 'fundSecuredLoan'],
    handlerKey: 'E01_BORROWER_JOINT_HOLDER',
    handlerVersion: '1.0.0',
    parameters: { requireFirstNamedJointHolder: true },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-E-02',
    legacyGroup: 'N08',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.15(2)–(3)',
    title: 'Audited deposit-tier individual loan cap, profit reduction & default check',
    paraphrase: 'Enforce Rule 15(2) audited deposit brackets (₹2L/7.5L/12L/15L), 50% reduction when lacking 3 continuous PAT years, hold exact bracket boundaries for legal review, and block active defaults.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.8–9',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['sanctionSecuredLoan', 'fundSecuredLoan'],
    handlerKey: 'E02_AUDITED_DEPOSIT_LOAN_CAP',
    handlerVersion: '1.0.0',
    parameters: {
      tier1Upper: '20000000.00',
      tier1Cap: '200000.00',
      tier2Upper: '200000000.00',
      tier2Cap: '750000.00',
      tier3Upper: '500000000.00',
      tier3Cap: '1200000.00',
      tier4Cap: '1500000.00',
      noThreeYrProfitMultiplierPct: 50,
    },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true, requiresCaCsSignoff: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-E-03',
    legacyGroup: 'N09',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 rr.15(4)(a), 20(6)(d)',
    title: 'Gold/silver/jewellery collateral 80% statutory LTV & 1-year maximum term',
    paraphrase: 'Verify custody/appraisal and enforce statutory 80% LTV & 12-month term while honoring any stricter company LTV (e.g. 70%).',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.9, p.11',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['sanctionSecuredLoan', 'fundSecuredLoan', 'recoverLoan'],
    handlerKey: 'E03_GOLD_JEWEL_COLLATERAL_LTV',
    handlerVersion: '1.0.0',
    parameters: { statutoryMaxLtvPct: 80, statutoryMaxTenureMonths: 12 },
    evidenceContract: { requiredCategories: ['COLLATERAL'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-E-04',
    legacyGroup: 'N09',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.15(4)(b)',
    title: 'Immovable property 50% LTV, 7-year tenure & 50% portfolio ceiling',
    paraphrase: 'Verify title/registered mortgage, max 50% LTV, 84 months tenure and <= 50% of company loan book in property loans.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.9',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['sanctionSecuredLoan', 'fundSecuredLoan', 'recoverLoan'],
    handlerKey: 'E04_PROPERTY_SECURITY_CONCENTRATION',
    handlerVersion: '1.0.0',
    parameters: { statutoryMaxLtvPct: 50, statutoryMaxTenureMonths: 84, maxPortfolioConcentrationPct: 50 },
    evidenceContract: { requiredCategories: ['COLLATERAL', 'DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-E-05',
    legacyGroup: 'N09',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.15(4)(c)',
    title: 'Own FD pledge lien exclusivity & maturity coverage',
    paraphrase: 'Verify active unencumbered member FD with remaining maturity >= loan tenure; reject unsupported permitted security types (Govt Sec/Insurance).',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.9',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['sanctionSecuredLoan', 'fundSecuredLoan'],
    handlerKey: 'E05_FD_OTHER_SECURITY',
    handlerVersion: '1.0.0',
    parameters: { requireUnexpiredFdCoverage: true },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-E-06',
    legacyGroup: 'N10',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.16',
    title: 'Loan rate ceiling (<= highest deposit rate + 7.5%) & reducing balance',
    paraphrase: 'Validate annual loan rate <= highest offered deposit rate + 7.50% using reducing balance and equal class pricing.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.9–10',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['sanctionSecuredLoan', 'fundSecuredLoan'],
    handlerKey: 'E06_LOAN_INTEREST_SPREAD_EQUALITY',
    handlerVersion: '1.0.0',
    parameters: { maxSpreadAboveHighestDepositPct: '7.50', requireReducingBalance: true },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-E-07',
    legacyGroup: 'N08',
    controlClass: 'OPERATIONAL_CONTROL',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 rr.15–16; Execution Recheck Contract',
    title: 'Disbursement execution-time re-evaluation & payload lock',
    paraphrase: 'Re-verify authoritative exposure, collateral, pricing and policy digest inside locking transaction before funding.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.8–10',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['fundSecuredLoan'],
    handlerKey: 'E07_EXECUTION_TIME_RECHECK',
    handlerVersion: '1.0.0',
    parameters: { strictExecutionRecheck: true },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },

  // WP29-F: Branches & Prudential Governance
  {
    clauseCode: 'WP29-CLAUSE-F-01',
    legacyGroup: 'N11',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'HUMAN',
    citation: 'Nidhi Rules 2014 r.10(1)–(5)',
    title: 'Branch opening: 3-year profit, filings, same-state & RD permission',
    paraphrase: 'Distinguish registered office from branches; require 3 consecutive PAT years, filings, same-state limit and RD permission beyond 3 branches / outside district.',
    sourceCode: 'SRC-2022',
    sourcePage: 'p.10',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['activateImport'],
    handlerKey: 'F01_BRANCH_ELIGIBILITY',
    handlerVersion: '1.0.0',
    parameters: { maxUnapprovedSameDistrictBranches: 3, requireSameState: true, requireThreeProfitYears: true },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-F-02',
    legacyGroup: 'N11',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'HUMAN',
    citation: 'Nidhi Rules 2014 r.10(6)–(7); Form NDH-2 / NDH-5',
    title: 'Branch closure notice, board obligation plan & registrar intimation',
    paraphrase: 'Block branch closure if active obligations lack an approved transfer/repayment plan or mandatory NDH notice/intimation is missing.',
    sourceCode: 'SRC-2023',
    sourcePage: 'p.1–4',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['activateImport'],
    handlerKey: 'F02_BRANCH_CLOSURE',
    handlerVersion: '1.0.0',
    parameters: { requireZeroStrandedObligations: true },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-F-03',
    legacyGroup: 'N11',
    controlClass: 'OPERATIONAL_CONTROL',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.6 & Branch Operational Control Policy',
    title: 'Active branch & teller session authority vs statutory place-of-business',
    paraphrase: 'Enforce open branch/teller operational authority while keeping field collections blocked unless expressly permitted by policy.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.3, p.5',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['collectFieldDeposit', 'collectMixedReceipt', 'transferBranchCash', 'repayLoan'],
    handlerKey: 'F03_COLLECTIONS_BRANCH_OPS',
    handlerVersion: '1.0.0',
    parameters: { requireExplicitFieldCollectionPermit: true },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-F-04',
    legacyGroup: 'N12',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.18; Companies Act s.123',
    title: 'Annual dividend <= 25% cap & distributable profit verification',
    paraphrase: 'Verify cumulative fiscal-year dividend <= 25% and sufficient distributable profits.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.10',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['payDividend'],
    handlerKey: 'F04_DIVIDEND_LIMITS',
    handlerVersion: '1.0.0',
    parameters: { maxAnnualDividendRatePct: NIDHI_STATUTORY_DIVIDEND_RATE_CAP },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true, requiresCaCsSignoff: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-F-05',
    legacyGroup: 'N12',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 rr.3(1)(b),(c),(e)–(g), 20(1)–(5)',
    title: 'Nidhi Rule 20 mortgage asset classification, provisioning & cure rules',
    paraphrase: 'Compute Nidhi-specific mortgage provisioning (0%/10%/25%/100%), prevent automatic NPA reset on reschedule and flag unsupported court deductions.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.10–11',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['recoverLoan', 'correctFinancialEvent'],
    handlerKey: 'F05_MORTGAGE_PRUDENTIAL_NPA',
    handlerVersion: '1.0.0',
    parameters: { standardPct: 0, substandardPct: 10, doubtfulPct: 25, lossPct: 100 },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-F-06',
    legacyGroup: 'N12',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'MACHINE',
    citation: 'Nidhi Rules 2014 r.20(6)(a)–(d)',
    title: 'Jewel-loan 3-month expiry window, income cessation & provisioning',
    paraphrase: 'Track jewel maturity + 3-month recovery/renewal/sale cutoff, cease income accrual post cutoff and forbid auto-sale without legal steps.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.11',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['recoverLoan'],
    handlerKey: 'F06_JEWEL_LOAN_PRUDENTIAL_NPA',
    handlerVersion: '1.0.0',
    parameters: { postMaturityGraceMonths: 3, forbidAutoSale: true },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-F-07',
    legacyGroup: 'N12',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'HUMAN',
    citation: 'Nidhi Rules 2014 rr.5, 21, 22, 23A/B; Forms NDH-1..5',
    title: 'Statutory NDH filing calendar & half-yearly NDH-3 workpapers',
    paraphrase: 'Track NDH-1/2/3/4/5 deadlines (including NDH-3 30-day window & post-2022 Rule 5 transition) and require SRN filing receipt before marking filed.',
    sourceCode: 'SRC-2023',
    sourcePage: 'p.1–5',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['activateImport'],
    handlerKey: 'F07_STATUTORY_CALENDAR_NDH',
    handlerVersion: '1.0.0',
    parameters: { ndh3DeadlineDays: 30, forbidExportOnlyFiledStatus: true },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true, requiresCaCsSignoff: true },
  },
  {
    clauseCode: 'WP29-CLAUSE-F-08',
    legacyGroup: 'N12',
    controlClass: 'MANUAL_ATTESTATION',
    executionMode: 'MANUAL_MONITORING',
    citation: 'Nidhi Rules 2014 rr.17, 19, 23–25',
    title: 'Director tenure, auditor rotation & MCA enforcement orders',
    paraphrase: 'Track director/auditor tenure ceilings and active Central Government directions; expired tenure or active order triggers compliance hold.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.10, p.12',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: ['activateImport'],
    handlerKey: 'F08_DIRECTORS_AUDITORS_ENFORCEMENT',
    handlerVersion: '1.0.0',
    parameters: { maxDirectorConsecutiveYears: 10, maxAuditorConsecutiveTerms: 2 },
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },

  // Non-executable inventory completeness rows (Definitions / Not Offered / Penalties)
  {
    clauseCode: 'WP29-CLAUSE-DEF-R1_3',
    legacyGroup: 'N01',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'DEFINITION',
    citation: 'Nidhi Rules 2014 rr.1–3 (Title, Commencement, Definitions)',
    title: 'Short title, application scope & statutory definitions',
    paraphrase: 'Defines Net Owned Funds, Standard/Substandard/Doubtful/Loss assets and Nidhi Company statutory baseline definitions.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.1–2',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: [],
    handlerKey: 'NON_EXECUTABLE_DEFINITION',
    handlerVersion: '1.0.0',
    parameters: {},
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-NOT-R6L',
    legacyGroup: 'N01',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'NOT_OFFERED',
    citation: 'Nidhi Rules 2014 r.6(l) & proviso',
    title: 'Locker rental exception (<= 20% gross income cap) — NOT OFFERED',
    paraphrase: 'Safe deposit locker business permitted only within 20% gross income cap; product is not offered in NidhiCore Finance.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.4',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: [],
    handlerKey: 'NON_EXECUTABLE_NOT_OFFERED',
    handlerVersion: '1.0.0',
    parameters: { offeredInProduct: false },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-NOT-R15_4C_EXT',
    legacyGroup: 'N09',
    controlClass: 'STATUTORY_RULE',
    executionMode: 'NOT_OFFERED',
    citation: 'Nidhi Rules 2014 r.15(4)(c) (NSC / Govt Securities / Insurance)',
    title: 'Government securities & insurance policy security loans — NOT OFFERED',
    paraphrase: 'Loans against NSC/Govt securities or LIC policies are catalogued but explicitly disabled until custody valuation workflows are approved.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.9',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: [],
    handlerKey: 'NON_EXECUTABLE_NOT_OFFERED',
    handlerVersion: '1.0.0',
    parameters: { offeredClasses: ['FD_LIEN'], unofferedClasses: ['GOVT_SECURITY', 'INSURANCE'] },
    evidenceContract: { requiredCategories: [], independentReviewRequired: false },
  },
  {
    clauseCode: 'WP29-CLAUSE-MON-R24_25',
    legacyGroup: 'N12',
    controlClass: 'MANUAL_ATTESTATION',
    executionMode: 'MANUAL_MONITORING',
    citation: 'Nidhi Rules 2014 rr.24–25',
    title: 'Contravention penalties & Government exemption powers',
    paraphrase: 'Statutory enforcement penalties and Central Government exemption orders are tracked via compliance exception registers and manual legal review.',
    sourceCode: 'SRC-2014',
    sourcePage: 'p.12',
    effectiveFrom: '2014-04-01',
    effectiveTo: null,
    applicableCohorts: ALL_COMPANY_COHORTS,
    commands: [],
    handlerKey: 'NON_EXECUTABLE_MANUAL_MONITORING',
    handlerVersion: '1.0.0',
    parameters: {},
    evidenceContract: { requiredCategories: ['DOCUMENT'], independentReviewRequired: true },
  },
] as const;

export function validateCatalogueForPublication(
  clauses: Array<{
    clauseCode: string;
    citation: string;
    sourceCode: string;
    sourcePage: string | null | undefined;
    handlerKey: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    applicableCohorts: readonly string[];
  }>,
  availableSourceCodes: Set<string>,
): { valid: true } | { valid: false; errors: string[] } {
  const errors: string[] = [];
  const windowsByClauseCohort = new Map<string, Array<{ from: string; to: string }>>();

  for (const clause of clauses) {
    if (!clause.citation?.trim() || clause.citation.length < 4) {
      errors.push(`NIDHI_CLAUSE_MISSING_CITATION:${clause.clauseCode}`);
    }
    if (!clause.sourceCode?.trim() || !availableSourceCodes.has(clause.sourceCode.trim())) {
      errors.push(`NIDHI_CLAUSE_UNMAPPED_SOURCE:${clause.clauseCode}:${clause.sourceCode}`);
    }
    if (!clause.sourcePage?.trim()) {
      errors.push(`NIDHI_CLAUSE_MISSING_SOURCE_PAGE:${clause.clauseCode}`);
    }
    if (!REGISTERED_HANDLER_KEYS.has(clause.handlerKey)) {
      errors.push(`NIDHI_CLAUSE_UNMAPPED_HANDLER:${clause.clauseCode}:${clause.handlerKey}`);
    }
    // Specific WP29 crosswalk sanity guard (WP29-D02): collateral clauses must cite 15(4)/20(6)(d), never 15(3) alone
    if (clause.handlerKey.startsWith('E03_') || clause.handlerKey.startsWith('E04_') || clause.handlerKey.startsWith('E05_')) {
      if (!/15\(4\)/.test(clause.citation)) {
        errors.push(`NIDHI_CLAUSE_WRONG_CITATION:${clause.clauseCode}:COLLATERAL_MUST_CITE_RULE_15_4`);
      }
    }
    for (const cohort of clause.applicableCohorts) {
      const key = `${clause.clauseCode}::${cohort}`;
      const existing = windowsByClauseCohort.get(key) ?? [];
      const to = clause.effectiveTo ?? '9999-12-31';
      if (to < clause.effectiveFrom) {
        errors.push(`NIDHI_CLAUSE_INVALID_DATE_RANGE:${clause.clauseCode}`);
      }
      for (const prev of existing) {
        // Half-open [from, to): adjacent windows (clause.effectiveFrom === prev.to) are allowed.
        if (clause.effectiveFrom < prev.to && prev.from < to) {
          errors.push(`NIDHI_CLAUSE_OVERLAPPING_EFFECTIVE_WINDOW:${clause.clauseCode}:${cohort}`);
        }
      }
      existing.push({ from: clause.effectiveFrom, to });
      windowsByClauseCohort.set(key, existing);
    }
  }

  return errors.length === 0 ? { valid: true } : { valid: false, errors };
}

export type N01ToN13CrosswalkEntry = {
  familyCode: string;
  clauses: Array<{
    clauseCode: string;
    citation: string;
    sourceCode: string;
    sourcePage: string;
    handlerKey: string;
    handlerVersion: string;
    commands: string[];
    controlClass: RegulatoryControlClass;
    executionMode: RegulatoryExecutionMode;
  }>;
};

/**
 * Generates the authoritative N01-N13 compatibility-family to statutory clause crosswalk
 * directly from STARTER_STATUTORY_CLAUSES (P1-R02 Section E).
 */
export function buildN01ToN13Crosswalk(): N01ToN13CrosswalkEntry[] {
  const families = Array.from({ length: 13 }, (_, i) => `N${String(i + 1).padStart(2, '0')}`);
  return families.map((familyCode) => ({
    familyCode,
    clauses: STARTER_STATUTORY_CLAUSES.filter((c) => c.legacyGroup === familyCode).map((c) => ({
      clauseCode: c.clauseCode,
      citation: c.citation,
      sourceCode: c.sourceCode,
      sourcePage: c.sourcePage,
      handlerKey: c.handlerKey,
      handlerVersion: c.handlerVersion,
      commands: [...c.commands],
      controlClass: c.controlClass,
      executionMode: c.executionMode,
    })),
  }));
}
