import './apiClient';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { hash } from 'bcryptjs';
import prisma from '@/lib/db';
import { formatBusinessDate } from '@/lib/businessTime';
import { nidhiPostingIntentRef, postNidhiSandboxEventInTx, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { buildSandboxLedgerMatrixSummary, ensureNidhiSandboxCoaAndPeriodInTx } from '@/lib/nidhi/activation';
import { grantNidhiFinancialAuthority } from '@/lib/nidhi/authority';
import { approveOperationalPolicy, proposeOperationalPolicy } from '@/lib/nidhi/governanceOperationalPolicies';
import { quoteNidhiSecuredLoanFromServer, sanctionNidhiSecuredLoanInTx,
  buildNidhiLoanFundingApprovalIntent, fundNidhiSecuredLoanInTx,
  proposeNidhiLendingPolicyTerms, approveNidhiLendingPolicyTerms } from '@/lib/nidhi/lending';
import { NIDHI_V2_LOAN_ORIGINATION_FLAG } from '@/lib/nidhi/loanV2Contract';
import { executeV2LoanPayment, quoteV2LoanPayment, NIDHI_V2_LOAN_INTEREST_ACCOUNT } from '@/lib/nidhi/loanV2Servicing';
import { reviewCanonicalLoanScheme, saveCanonicalLoanSchemeDraft } from '@/lib/nidhi/loanSchemes';
import { commandRules, existingObligationCommands, type NidhiCommand } from '@/lib/nidhi/policy';
import { recordSandboxPolicyDecision } from '@/lib/nidhi/policyStore';
import { STARTER_STATUTORY_CLAUSES } from '@/lib/nidhi/regulatory/clauseCatalogue';
import { buildVerifiedSourceRegister } from '@/lib/nidhi/regulatorySourceCatalogue';
import { NIDHI_ONBOARDING_FLAG } from '@/lib/nidhi/membership/onboardingContract';
import { finalizeWorkflowDecision, reviewWorkflowRequest, submitWorkflowRequest } from '@/lib/nidhi/workflowOrchestrator';
import { reviewPhase3ClosurePolicy, saveOrSubmitClosurePolicy } from '@/lib/nidhi/phase3Setup';
import { calculateDepositPreview, depositQuoteHash } from '@/lib/nidhi/deposits/calculation';
import { depositProductTermsV2 } from '@/lib/nidhi/deposits/terms';
import { seedPhase2TenantWithCompletedPhase1 } from './phase2TestSeed';

export const closureAccounts = {
  maker: 'nidhi_maker',
  checker: 'nidhi_checker',
  branchManager: 'nidhi_branch_manager',
  management: 'nidhi_management',
} as const;
export type ClosureRole = keyof typeof closureAccounts;
export const closureFixtureNames = {
  loan: 'v2-bank-loan', bank: 'V2 receipt test', loanCredit: 'browser-foreclosure',
  fd: 'fd-closure', rd: 'rd-closure',
} as const;

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

/** Only setup uses service calls. The three closure requests are created by the browser. */
export async function seedNidhiClosureBrowser(passwords: Record<ClosureRole, string>) {
  assert.equal(await prisma.tenant.count(), 0, 'Use an empty disposable schema with the Nidhi migrations applied.');
  const today = formatBusinessDate(new Date());
  const depositOpened = formatBusinessDate(new Date(date(today).getTime() - 133 * 86_400_000));
  const fixtureEnd = '2028-12-31';
  const day = '2026-05-15';
  const repaymentDate = '2026-05-30';
  const payoffDate = '2026-06-15';
  const sourceRegister = buildVerifiedSourceRegister().map(row => ({ ...row, reviewStatus: 'OFFICIAL_PORTAL' as const }));
  const { tenantId, brHo, makerActor, checkerActor, baseline } = await seedPhase2TenantWithCompletedPhase1({
    businessDate: day, prefix: 'closure-browser', sourceRegister,
  });
  const scope = { tenantId, appType: makerActor.appType, branchId: brHo.id };
  const companyScope = { tenantId, appType: makerActor.appType };
  const makerId = makerActor.userId;
  const checkerId = checkerActor.userId;
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.$transaction(async tx => {
    for (const iso of [day, payoffDate, depositOpened, today]) await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, scope.appType, date(iso));
  });

  // Put reviewed evidence shapes in the disposable schema. These fixtures do not certify a company or archive.
  const source = await prisma.nidhiRegulatorySourceArtifact.create({ data: {
    ...companyScope, sourceCode: 'SYNTHETIC-V2-LENDING-FIXTURE', title: 'Synthetic lending fixture',
    issuer: 'Local test fixture', notificationNumber: 'V2-FIXTURE', sourceClass: 'PRINCIPAL_RULES',
    originalUrl: sourceRegister[0].url, checksumSha256: sha('synthetic-fixture-source'),
    verificationState: 'ARCHIVED_BYTES_VERIFIED', reviewState: 'PROFESSIONALLY_REVIEWED',
    curatorId: makerId, reviewerId: checkerId, reviewedAt: new Date(),
  } });
  const relevant = STARTER_STATUTORY_CLAUSES.filter(clause => clause.commands.some(command =>
    ['sanctionSecuredLoan', 'fundSecuredLoan', 'repayLoan', 'recoverLoan', 'correctFinancialEvent', 'closeDeposit'].includes(command)));
  const revisions = await Promise.all(relevant.map(clause => prisma.nidhiStatutoryClauseRevision.create({ data: {
    ...companyScope, revision: 2, clauseCode: clause.clauseCode, legacyGroup: clause.legacyGroup,
    controlClass: clause.controlClass, executionMode: clause.executionMode, citation: clause.citation,
    title: clause.title, paraphrase: clause.paraphrase, sourceArtifactId: source.id, sourcePage: clause.sourcePage,
    effectiveFrom: date(clause.effectiveFrom), effectiveTo: clause.effectiveTo ? date(clause.effectiveTo) : null,
    applicableCohortsJson: [...clause.applicableCohorts], commandsJson: [...clause.commands],
    handlerKey: clause.handlerKey, handlerVersion: clause.handlerVersion,
    parametersJson: JSON.parse(JSON.stringify(clause.parameters)), parameterDigest: sha(JSON.stringify(clause.parameters)),
    evidenceContractJson: JSON.parse(JSON.stringify(clause.evidenceContract)), reviewStatus: 'PROFESSIONALLY_REVIEWED',
    curatorId: makerId, reviewerId: checkerId, reviewedAt: new Date(),
  } })));
  await prisma.nidhiRegulatoryBundle.create({ data: {
    ...companyScope, bundleCode: 'V2-LOCAL-PROFESSIONAL-SHAPE', title: 'Synthetic reviewed bundle fixture',
    legalRegime: baseline.activePol.legalRegime, effectiveFrom: date('2026-01-01'), effectiveTo: date(fixtureEnd),
    clauseRevisionIdsJson: revisions.map(row => row.id), bundleDigest: sha('synthetic-v2-bundle'),
    handlerManifestJson: [], reviewStatus: 'PUBLISHED_PROFESSIONAL', curatorId: makerId, reviewerId: checkerId,
    publisherId: checkerId, reviewedAt: new Date(), publishedAt: new Date(),
  } });
  await prisma.nidhiCompanyApplicabilityProfile.create({ data: {
    ...companyScope, revision: 100, legalName: 'Synthetic Loan Fixture', incorporationDate: date('2017-06-15'),
    cohort: 'COHORT_2014_2019', declarationStatus: 'DECLARED', gazetteReference: 'SYNTHETIC-TEST-DECLARATION',
    commencementVerified: true, fitAndProperVerified: true, operatingStatus: 'OPERATING',
    registeredState: 'Tamil Nadu', registeredDistrict: 'Chennai', threeConsecutiveProfitYears: true,
    auditedDepositTotal: '4000000.00', auditedStatementDate: date('2026-03-31'), highestOfferedDepositRatePct: '8.00',
    governanceRecordsJson: { isPublicCompany: true, hasPreferenceShares: false, statutoryFilingsUpToDate: true },
    isSyntheticTraining: false, effectiveFrom: date('2026-01-01'), effectiveTo: date(fixtureEnd),
    professionalReviewStatus: 'CS_LEGAL_SIGNED', professionalReviewerRef: checkerId, professionalSignedAt: new Date(),
    makerId, checkerId, approvedAt: new Date(),
  } });

  const policyVersionId = baseline.activePol.id;
  const terms = await proposeNidhiLendingPolicyTerms(makerActor, {
    policyVersionId, collateralClass: 'GOLD', maxLtvPct: '75.00', maxTenureMonths: 12, maxRateSpreadPct: '6.00',
    memberExposureCap: '200000.00', maxValuationAgeDays: 30, evidenceHash: sha('v2-lending-terms'),
  });
  await approveNidhiLendingPolicyTerms(checkerActor, terms.id, sha('v2-lending-terms'));
  const scheme = await saveCanonicalLoanSchemeDraft(makerActor, {
    schemeCode: 'loan-v2-bank', name: 'Verified synthetic V2 loan', lendingTermsId: terms.id, collateralClass: 'GOLD',
    effectiveFrom: day, effectiveTo: '2026-12-31', minPrincipal: '1000.00', maxPrincipal: '50000.00',
    minTenureMonths: 2, maxTenureMonths: 12, annualRatePct: '12.000123', maxLtvPct: '70.00',
    pricingMethod: 'REDUCING_BALANCE_V2', evidenceHash: sha('v2-scheme'),
    calculationTerms: { calculationEngineVersion: 'LOAN_V2', interestMethod: 'REDUCING_BALANCE',
      interestAccrualBasis: 'EQUAL_MONTH', repaymentMethod: 'EMI', repaymentFrequency: 'MONTHLY',
      rounding: 'HALF_UP', monthEnd: 'CLAMP', servicing: {
        accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', afterMaturity: 'STOP_AT_MATURITY', charges: 'NO_CHARGES',
      } },
  });
  await reviewCanonicalLoanScheme(makerActor, { schemeVersionId: scheme.id, decision: 'SUBMIT' });
  const income = await prisma.account.create({ data: {
    tenantId, code: 'V2-FIXTURE-INCOME', name: 'V2 fixture loan interest income', normalSide: 'credit', classType: 'income',
  } });
  await prisma.appSetting.createMany({ data: [
    { tenantId, key: NIDHI_V2_LOAN_ORIGINATION_FLAG, value: '1', group: 'features' },
    { tenantId, key: NIDHI_V2_LOAN_INTEREST_ACCOUNT, value: income.code, group: 'accounting' },
  ] });
  await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: scheme.id, decision: 'APPROVE' });
  const customerId = baseline.mem1.customerId;
  const collateralInventory = await prisma.loan.create({ data: {
    ...scope, customerId, loanCode: 'v2-fixture-inventory', loanType: 'gold', principal: 0, deduction: 0, penaltyRate: 0, disbursed: 0, totalPayable: 0,
    perInstalment: 0, frequency: 'monthly', tenure: 1, totalInstalments: 0, startDate: date(day), status: 'draft',
  } });
  const collateral = await prisma.goldLoanCollateral.create({ data: {
    tenantId, branchId: brHo.id, customerId, loanId: collateralInventory.id, packetNo: 'V2-PACKET-1',
    grossWeightGrams: 15, netWeightGrams: 14, purityKarat: '22', assessedValue: '50000.00', valuationDate: date(day),
  } });
  const request = { customerId, collateralClass: 'GOLD' as const, collateralId: collateral.id,
    requestedPrincipal: '10000.00', tenureMonths: 3, startDate: date(day), schemeVersionId: scheme.id };
  const quote = await quoteNidhiSecuredLoanFromServer(makerActor, request);
  const sanction = { ...request, loanCode: closureFixtureNames.loan, annualRatePct: 12.000123, lendingTermsId: terms.id,
    policyVersionId, v2: { schemeVersionId: scheme.id, expectedQuoteHash: quote.quoteHash } };
  async function approve(command: NidhiCommand, subjectRef: string, decisionRef: string) {
    return recordSandboxPolicyDecision(makerActor, {
      decisionRef, command, subjectRef,
      facts: { ...scope, command, subjectId: subjectRef, ref: decisionRef, policyVersionId, observedAt: new Date(),
        validUntil: new Date(Date.now() + 60_000), existingObligation: existingObligationCommands.has(command),
        rules: Object.fromEntries(commandRules[command].map(rule => [rule, 'PASS' as const])) },
    });
  }
  const activate = async (policyType: Parameters<typeof proposeOperationalPolicy>[1]['policyType'], payload: Record<string, unknown>) => {
    const proposal = await proposeOperationalPolicy(makerActor, { policyType, policyCode: policyType, title: policyType,
      payload, boardResolutionRef: 'BOARD-01' });
    return approveOperationalPolicy(checkerActor, proposal.id);
  };

  const staff = { maker: makerId, checker: checkerId };
  for (const role of ['maker', 'checker'] as const) {
    await prisma.user.update({ where: { id: staff[role] },
      data: { username: closureAccounts[role], passwordHash: await hash(passwords[role], 8) },
    });
  }
  for (const role of ['branchManager', 'management'] as const) {
    const manager = role === 'branchManager';
    const user = await prisma.user.create({ data: { ...scope, role: 'admin', status: 'active',
      name: manager ? 'Sandbox Branch Manager' : 'Sandbox Management',
      username: closureAccounts[role], phone: manager ? '9871001099' : '9871001098',
      passwordHash: await hash(passwords[role], 8) },
    });
    await grantNidhiFinancialAuthority(checkerActor, {
      targetUserId: user.id, branchId: brHo.id,
      authorityRole: manager ? 'branch_manager' : 'management_authority',
      ...(manager ? { approvalLimitAmount: '9046.45', delegationRef: 'BM-CLOSURE-BROWSER' } : {}),
      reason: 'Synthetic closure browser fixture',
    });
  }

  const { schemeVersionId, ...sanctionTarget } = sanction;
  void schemeVersionId;
  const target = { ...sanctionTarget, kind: 'sanctionLoan', startDate: day };
  const submitted = await submitWorkflowRequest(makerActor, {
    target, subjectLabel: 'Funded loan fixture', reason: 'Seed an active loan for browser foreclosure',
  });
  await reviewWorkflowRequest(checkerActor, {
    requestId: submitted.id, expectedRevision: submitted.revision, action: 'APPROVE', notes: 'Approved browser fixture',
  });
  const sanctionWorkflow = await finalizeWorkflowDecision(checkerActor, { requestId: submitted.id });
  const loan = await runNidhiLedgerTransaction(tx => sanctionNidhiSecuredLoanInTx(tx, checkerActor, {
    ...sanction, decisionId: sanctionWorkflow.decisionId,
  }));
  const bankAccountGl = await prisma.account.findFirstOrThrow({ where: { tenantId, code: matrix.accounts.bank_account } });
  const bank = await prisma.bankAccount.create({ data: {
    ...scope, name: closureFixtureNames.bank, bankName: 'Synthetic', accountNo: 'XXXX5678', ifsc: 'SBIN0000001',
    ledgerAccountId: bankAccountGl.id, openingBalance: '100000.00', openingAsOf: date(day),
  } });
  const statement = await prisma.bankStatement.create({ data: {
    bankAccountId: bank.id, fileName: 'loan-v2-fixture.csv', fileFormat: 'nidhi_synthetic_csv', fileHash: sha('loan-v2-statement'),
    statementFrom: date(day), statementTo: date(payoffDate), openingBalance: '100000.00', closingBalance: '100094.84', status: 'confirmed', importedById: makerId,
  } });
  const bankLine = (reference: string, valueDate: string, debit: string, credit: string) => prisma.bankStatementLine.create({
    data: { statementId: statement.id, reference, description: reference, postingDate: date(valueDate), debit, credit, status: 'unmatched' },
  });
  const fundingRef = 'v2-bank-funding';
  const fundingLine = await bankLine(fundingRef, day, '10000.00', '0.00');
  const funding = { loanId: loan.id, sourceRef: fundingRef, sequence: 1, businessDate: day, settlementLineId: fundingLine.id };
  const fundingDecision = await approve('fundSecuredLoan', loan.id, buildNidhiLoanFundingApprovalIntent(makerActor, {
    ...funding, loanCode: loan.loanCode, principal: '10000.00', collateralClass: 'GOLD', collateralId: collateral.id,
    sanctionDecisionId: sanctionWorkflow.decisionId, contractHash: quote.quoteHash,
  }));
  const ledgerDecision = await approve('fundSecuredLoan', loan.id, nidhiPostingIntentRef(makerActor, matrix, {
    ...funding, kind: 'loan_funded', subjectRef: loan.id, components: { principal: '10000.00' },
  }));
  const fund = () => runNidhiLedgerTransaction(tx => fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
    ...funding, fundingDecisionId: fundingDecision.id, ledgerDecisionId: ledgerDecision.id,
  }));

  await fund();
  const repayment = { loanId: loan.id, requestKey: 'fixture-receipt', businessDate: repaymentDate,
    operation: 'REPAYMENT' as const, amount: '1048.39' };
  const receipt = await bankLine('browser-fixture-receipt', repaymentDate, '0.00', repayment.amount);
  const receiptQuote = await quoteV2LoanPayment(makerActor, matrix, repayment, receipt.id);
  assert.ok(receiptQuote.decisionRef);
  const receiptDecision = await approve('repayLoan', loan.id, receiptQuote.decisionRef);
  await executeV2LoanPayment(checkerActor, matrix, {
    quote: repayment, expectedQuoteHash: receiptQuote.quoteHash, settlementLineId: receipt.id, decisionId: receiptDecision.id,
  });
  const payoff = { loanId: loan.id, requestKey: 'fixture-payoff-preview', businessDate: payoffDate, operation: 'FORECLOSURE' as const };
  const payoffAmount = (await quoteV2LoanPayment(makerActor, matrix, payoff)).amount;
  assert.equal(payoffAmount, '9046.45', 'Fixture hits the branch manager personal limit.');
  await bankLine(closureFixtureNames.loanCredit, payoffDate, '0.00', payoffAmount);
  await activate('LOAN_FORECLOSURE_POLICY', {
    partialPrepaymentAllowed: false, fullForeclosureAllowed: true, minHoldingMonths: 1,
    foreclosureChargePct: '1.25', accruedInterestMethod: 'ANCHORED_EQUAL_MONTH', penaltyHandling: 'COLLECT_IN_FULL',
    advancePaymentAdjustment: 'ADJUST_PRINCIPAL_FIRST', approvalHierarchy: 'BRANCH_MANAGER_WITHIN_LIMIT',
  });
  await activate('OPERATIONAL_APPROVAL_LIMITS', {
    branchManagerPrematureClosureLimit: '12000', branchManagerForeclosureLimit: '10000',
    checkerRoutineLimit: '8000', escalationThreshold: '9500', requiredDocuments: [],
  });

  const chart = {
    sourceLabel: 'Reviewed annual rates', sourceRatePct: '8.00', rateInterpretation: 'NOMINAL_ANNUAL_PCT',
    slabMode: 'FINAL_ANNUAL_RATE', boundaryConvention: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE',
    rows: [{ sourceLabel: '3 to 6 months', fromMonths: 3, toMonths: 6, ratePct: '0.00' },
      { sourceLabel: '6 to 12 months', fromMonths: 6, toMonths: 12, ratePct: '6.00' }],
  };
  const elapsedRateSchedule = [{ fromMonths: 0, toMonths: 2, annualRate: '5.00' }, { fromMonths: 6, toMonths: 12, annualRate: '8.00' }];
  const closureRevision = async (depositKind: 'FD' | 'RD') => saveOrSubmitClosurePolicy(makerActor, {
    policyCode: 'v2-company-closure-' + depositKind.toLowerCase(), depositKind, effectiveFrom: day, effectiveTo: fixtureEnd,
    sourceClauseRef: 'WP29-CLAUSE-D-10', monthConvention: 'EXACT_CALENDAR_MONTH',
    minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRateSchedule, proposalChart: chart,
    priorInterestRecoveryMode: 'OFFSET_FROM_PRINCIPAL_WITH_APPROVAL',
    deceasedClaimPolicy: { exemptFromLockIn: true, requireDeathCertificate: true,
      requireMatchedClaimant: true, defaultInterestBasis: 'ELAPSED_RATE_NO_PENALTY' },
  }, true);
  const revision = await closureRevision('FD');
  const rdRevision = await closureRevision('RD');
  const rdApproved = await reviewPhase3ClosurePolicy(checkerActor, { closurePolicyId: rdRevision.id, action: 'APPROVE', businessDate: day });
  const approved = await reviewPhase3ClosurePolicy(checkerActor, { closurePolicyId: revision.id, action: 'APPROVE', businessDate: day });
  assert.equal(approved.status, 'ACTIVE');
  assert.deepEqual(approved.proposalChartJson, chart);
  const tax = await prisma.nidhiWithholdingPolicy.create({ data: {
    ...scope, policyCode: 'v2-closure-test-tax', residencyType: 'RESIDENT', legislationRef: 'Synthetic sandbox test',
    statutorySectionRef: 'Synthetic Section 393 fixture', taxYearCode: 'FY_2026_27', caEvidenceRef: 'fixture-ca-reviewed',
    taxRegime: 'ITA_2025', productScopesJson: ['FD'], status: 'APPROVED', thresholdAmount: 500, ratePct: 10, missingPanRatePct: 20,
    appliesFrom: date(day), appliesUntil: date(fixtureEnd), evidenceHash: sha('v2-closure-tax'), makerId, checkerId, approvedAt: new Date(),
  } });
  await prisma.customer.update({ where: { id: baseline.mem1.customerId }, data: { pan: 'ABCDE1234F', kycVerifiedAt: date(day) } });
  const legacy = await prisma.nidhiDepositAccount.findFirstOrThrow({
    where: { ...scope, memberProfileId: baseline.mem1.id, kind: 'FD' }, include: { productVersion: true },
  });
  const depositTerms = depositProductTermsV2.parse({
    currency: 'INR', minimumMonths: 12, maximumMonths: 12, minimumAmount: '1000', maximumAmount: '100000',
    rateBands: [{ minMonths: 12, maxMonths: 12, minAmount: '1000', maxAmount: '100000', annualRate: '8' }],
    calculation: 'DEPOSIT_V2', calculationEngineVersion: 'DEPOSIT_V2', kind: 'FD', rateBasis: 'NOMINAL_ANNUAL_PCT',
    interestMethod: 'SIMPLE', dayCountConvention: 'ACTUAL_365', compoundingFrequency: 'NONE', payoutFrequency: 'MATURITY',
    contributionFrequency: 'LUMP_SUM', firstContribution: 'OPENING', rounding: 'HALF_UP', monthEnd: 'CLAMP',
    partialContributions: false, earlyContributions: false, lateContributions: false,
    calendar: { version: 'fixture-calendar', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
    closurePolicyRef: approved.id, taxPolicyRef: tax.id, disclosureVersionRef: 'fixture-disclosure',
    closureChartDraft: chart, settlementPolicy: { taxTreatment: 'APPROVED_WITHHOLDING_POLICY', evidenceHash: approved.evidenceHash,
      prematureClosure: { policyMode: 'CLIENT_CUSTOM_SLAB', minLockInMonths: 3, noInterestBeforeMonths: 6,
        penaltyRateReductionPct: '2.00', elapsedRates: chart.rows.map(row => ({ fromMonths: row.fromMonths, toMonths: row.toMonths, annualRate: row.ratePct })) } },
  });
  const version = await prisma.nidhiDepositProductVersion.create({ data: {
    ...scope, productId: legacy.productVersion.productId, limitsId: legacy.productVersion.limitsId,
    versionCode: 'v2-preclosure-fixture', effectiveFrom: date(day), effectiveTo: date(fixtureEnd),
    terms: depositTerms, evidenceHash: sha('fixture-v2-deposit-version'), status: 'ACTIVE', makerId, checkerId, approvedAt: new Date(),
  } });
  const rdTerms = depositProductTermsV2.parse({ ...depositTerms, kind: 'RD', contributionFrequency: 'MONTHLY',
    closurePolicyRef: rdApproved.id, settlementPolicy: { ...depositTerms.settlementPolicy, evidenceHash: rdApproved.evidenceHash } });
  const rdProduct = await prisma.nidhiDepositProduct.create({ data: { ...scope, kind: 'RD', code: 'RD-GOV' } });
  const rdVersion = await prisma.nidhiDepositProductVersion.create({ data: { ...scope, productId: rdProduct.id,
    limitsId: version.limitsId, versionCode: 'rd-preclosure', effectiveFrom: version.effectiveFrom, effectiveTo: version.effectiveTo,
    terms: rdTerms, evidenceHash: sha('rd-preclosure'), status: 'ACTIVE', makerId, checkerId, approvedAt: new Date() } });

  const depositStatement = await prisma.bankStatement.create({ data: {
    bankAccountId: bank.id, fileName: 'closure-funding-fixture.csv', fileFormat: 'nidhi_synthetic_csv',
    fileHash: sha('closure-funding-fixture'), statementFrom: date(depositOpened), statementTo: date(depositOpened),
    openingBalance: '100094.84', closingBalance: '109094.84', importedById: makerId,
  } });
  const depositIds: Record<string, string> = {};
  for (const [kind, name, principal] of [
    ['FD', closureFixtureNames.fd, '9000.00'], ['RD', closureFixtureNames.rd, '10000.00'],
  ] as const) {
    const rd = kind === 'RD';
    const contractedVersion = rd ? rdVersion : version;
    const contract = calculateDepositPreview(rd ? rdTerms : depositTerms,
      { openedOn: depositOpened, tenureMonths: 12, amount: principal });
    const account = await prisma.nidhiDepositAccount.create({ data: {
      ...scope, kind, memberProfileId: legacy.memberProfileId, shareTermsId: legacy.shareTermsId,
      eligibleShareCount: legacy.eligibleShareCount, nomineeRevision: legacy.nomineeRevision, productVersionId: contractedVersion.id,
      accountNumber: name, requestKey: name, openedOn: date(depositOpened), maturityDate: date(contract.maturityDate),
      tenureMonths: 12, contractedAmount: principal, annualRate: contract.annualRate, quoteHash: depositQuoteHash(contractedVersion.id, contract),
      evidenceHash: sha(name), status: 'active', makerId, checkerId, approvedAt: new Date(),
    } });
    depositIds[name] = account.id;
    const draft = { kind: rd ? 'rd_branch_receipt' as const : 'fd_receipt' as const, subjectRef: account.id,
      sourceRef: 'seed-' + name, sequence: 1, businessDate: depositOpened, components: { principal } };
    await prisma.bankStatementLine.create({ data: {
      statementId: depositStatement.id, reference: 'wrong-' + name, description: 'Unrelated test debit', postingDate: date(depositOpened), debit: principal, credit: '0.00',
    } });
    const credit = rd ? null : await prisma.bankStatementLine.create({ data: {
      statementId: depositStatement.id, reference: draft.sourceRef, description: 'Fixture deposit funding', postingDate: date(depositOpened), debit: '0.00', credit: principal,
    } });
    const decision = await approve(rd ? 'acceptDeposit' : 'openDeposit', account.id, nidhiPostingIntentRef(makerActor, matrix, draft));
    await runNidhiLedgerTransaction(async tx => {
      const { event } = await postNidhiSandboxEventInTx(tx, checkerActor, matrix, {
        ...draft, decisionId: decision.id, settlementLineId: credit?.id,
      });
      await tx.nidhiDepositContribution.create({ data: { ...scope, accountId: account.id, requestKey: name,
        amount: principal, valueDate: date(depositOpened), eventId: event.id } });
    });
  }
  return { scope, today, loanId: loan.id, depositIds };
}
