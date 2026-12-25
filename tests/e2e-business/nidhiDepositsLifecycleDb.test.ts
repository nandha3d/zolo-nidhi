import { seedApprovedShareCapital } from './helpers/shareholderFixtures';
import './helpers/apiClient';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hash } from 'bcryptjs';
import prisma from '../../lib/db';
import { formatBusinessDate } from '../../lib/businessTime';
import { buildSandboxLedgerMatrixSummary, ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import { nidhiPostingIntentRef } from '../../lib/accounting/nidhiLedger';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import { NIDHI_APP_TYPE, NIDHI_CUSTOMER_WORKSPACE_FLAG } from '../../lib/nidhi/edition';
import { recordSandboxPolicyDecision, type NidhiPolicyActor } from '../../lib/nidhi/policyStore';
import { computeRule14ReferenceDate } from '../../lib/nidhi/reports';
import { approveCompanyApplicabilityProfile, proposeCompanyApplicabilityProfile } from '../../lib/nidhi/regulatory/bundleService';
import { buildVerifiedSourceRegister } from '../../lib/nidhi/regulatorySourceCatalogue';
import { generateNidhiCustomerReportCsv } from '../../lib/nidhi/customerReports';
import { getNidhiCustomerDepositsData, quoteNidhiCustomerDeposit } from '../../lib/nidhi/customerDeposits';
import { issueOrReprintFdCertificate } from '../../lib/nidhi/deposits/fdLifecycle';
import { runNidhiDepositAccrualBatch } from '../../lib/nidhi/deposits/accrualBatch';
import {
  confirmAndFundFixedDeposit,
  getDepositAccountDetail,
  reviewDepositApplication,
  stageSyntheticFundingCreditForDeposit,
  submitDepositApplicationWithWorkflow,
} from '../../lib/nidhi/deposits/applicationLifecycle';
import { reviewDepositChartImport, stageDepositChartImport } from '../../lib/nidhi/deposits/chartImport';
import { approveLegacyDepositMigrationBatch, dryRunLegacyDepositMigration } from '../../lib/nidhi/deposits/legacyMigration';
import { reviewDepositPolicyRevision, saveDepositPolicyRevisionDraft, submitDepositPolicyRevision } from '../../lib/nidhi/deposits/policyRevisions';
import { reviewDepositSchemeVersion, saveDepositSchemeDraft, submitDepositSchemeVersion } from '../../lib/nidhi/deposits/schemeBuilder';
import { postNidhiRecurringReceipt, quoteNidhiRecurringReceipt } from '../../lib/nidhi/deposits/recurring';
import { quoteNidhiSettlement } from '../../lib/nidhi/deposits/settlement';
import { calculateDepositPreview, depositQuoteHash } from '../../lib/nidhi/deposits/calculation';
import { legacyDepositTerms } from '../../lib/nidhi/deposits/terms';
import { reviewLegacyCompoundPayouts } from '../../lib/nidhi/deposits/legacyPayoutReview';
import { getMemberWorkspace } from '../../lib/nidhi/membership/memberWorkspace';
import { NIDHI_ONBOARDING_FLAG, NIDHI_ONBOARDING_POLICY_PREFIX } from '../../lib/nidhi/membership/onboardingContract';
import { allotNidhiShares, postNidhiShareSubscription, requestNidhiShares, shareAllotmentDraft, shareSubscriptionDraft } from '../../lib/nidhi/membership/shares';

function h(val: string) {
  return createHash('sha256').update(val).digest('hex');
}

test('NidhiCore Complete FD & RD Lifecycle Migrated DB Suite (DEP-A through DEP-F, J1-J6)', async () => {
  const tenantId = `nidhi-dep-db-${Date.now().toString(36)}`;
  const appType = NIDHI_APP_TYPE;
  const day = formatBusinessDate(new Date());
  const date = new Date(`${day}T00:00:00.000Z`);

  process.env.DEPLOYMENT_EDITION = 'NIDHI_CORE';
  process.env.NIDHI_ENVIRONMENT = 'sandbox';
  process.env.NIDHI_TENANT_ID = tenantId;
  process.env.NIDHI_ORIGIN = 'http://127.0.0.1:3120';
  process.env.NIDHI_CUSTOMER_WORKSPACE = 'local_demo';

  const dbUrl = process.env.DATABASE_URL ?? '';
  if (/\/nidhi_sandbox_ci[a-z0-9_]*\b/.test(dbUrl) && !dbUrl.includes('nidhi_sandbox_local')) {
    await prisma.tenant.updateMany({
      where: { deletedAt: null },
      data: { status: 'inactive', deletedAt: new Date() },
    });
  }

  await prisma.tenant.create({
    data: {
      id: tenantId,
      name: 'Nidhi Deposits Sandbox Co.',
      slug: tenantId,
      status: 'active',
    },
  });
  await prisma.appSetting.createMany({
    data: [
      { tenantId, key: NIDHI_CUSTOMER_WORKSPACE_FLAG, value: '1', group: 'features' },
    ],
  });
  await prisma.tenantSubscription.create({
    data: { tenantId, status: 'active', plan: 'pro', premiumAccountingEnabled: true, enabledModules: '["microlending"]' },
  });

  const pwHash = await hash('DepPass#2026', 8);
  const branch = await prisma.branch.create({
    data: { id: `br-${randomUUID().slice(0, 8)}`, tenantId, name: 'Head Office', code: 'HO', status: 'active', enabledModules: 'microlending' },
  });
  const maker = await prisma.user.create({
    data: { id: `u-mk-${randomUUID().slice(0, 8)}`, tenantId, appType, branchId: branch.id, name: 'Sandbox Maker', username: `mk-${tenantId}`, email: `mk@${tenantId}.local`, phone: '9880001001', passwordHash: pwHash, role: 'admin', status: 'active' },
  });
  const checker = await prisma.user.create({
    data: { id: `u-ck-${randomUUID().slice(0, 8)}`, tenantId, appType, branchId: branch.id, name: 'Sandbox Checker', username: `ck-${tenantId}`, email: `ck@${tenantId}.local`, phone: '9880001002', passwordHash: pwHash, role: 'superadmin', status: 'active' },
  });
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  await grantNidhiFinancialAuthority(
    { tenantId, appType, userId: checker.id, role: 'superadmin' },
    { targetUserId: maker.id, authorityRole: 'maker', branchId: branch.id, reason: 'dep-db' },
  );
  await grantNidhiFinancialAuthority(
    { tenantId, appType, userId: maker.id, role: 'superadmin' },
    { targetUserId: checker.id, authorityRole: 'checker', branchId: '*', reason: 'dep-db' },
  );

  const makerActor: NidhiPolicyActor = { tenantId, appType, branchId: branch.id, userId: maker.id, role: 'admin' };
  const checkerActor: NidhiPolicyActor = { tenantId, appType, branchId: branch.id, userId: checker.id, role: 'superadmin' };
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, date));

  const bankGl = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
  const bankAccPool = await prisma.bankAccount.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      name: 'Sandbox Share & Payout Bank',
      bankName: 'Sandbox Clearing',
      accountNo: 'XXXX7777',
      ifsc: 'SBIN0000001',
      ledgerAccountId: bankGl.id,
      openingBalance: '500000.00',
      openingAsOf: date,
      isActive: true,
    },
  });
  const bankAcc = await prisma.bankAccount.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      name: 'Sandbox Settlement Bank',
      bankName: 'Sandbox Bank',
      accountNo: 'XXXX8888',
      ifsc: 'SBIN0000001',
      ledgerAccountId: bankGl.id,
      openingBalance: '500000.00',
      openingAsOf: date,
      isActive: true,
    },
  });
  const debitStmt = await prisma.bankStatement.create({
    data: {
      bankAccountId: bankAccPool.id,
      fileName: `stmt-deb-${day}.csv`,
      fileFormat: 'nidhi_synthetic_csv',
      fileHash: h(`stmt-deb-${day}`),
      statementFrom: date,
      statementTo: date,
      openingBalance: '500000.00',
      closingBalance: '500000.00',
      status: 'confirmed',
      importedById: maker.id,
    },
  });
  await prisma.bankStatementLine.create({
    data: {
      statementId: debitStmt.id,
      postingDate: date,
      reference: `PAYOUT-LINE-${Date.now()}`,
      description: 'Sandbox payout pool',
      debit: '500000.00',
      credit: '0.00',
      status: 'unmatched',
    },
  });
  const shareCreditLine = await prisma.bankStatementLine.create({
    data: {
      statementId: debitStmt.id,
      postingDate: date,
      reference: `SHARE-CR-${Date.now()}`,
      description: 'Sandbox share subscription funding',
      debit: '0.00',
      credit: '150.00',
      status: 'unmatched',
    },
  });

  // Applicability + Base Policy + Statutory Inputs + Share Terms
  const rule14RefDay = computeRule14ReferenceDate(day);
  const compProf = await proposeCompanyApplicabilityProfile(makerActor, {
    legalName: 'Nidhi Deposits Sandbox Co.',
    incorporationDate: '2017-06-15',
    declarationStatus: 'DECLARED',
    gazetteReference: 'G.S.R. 258(E) DEP-DB',
    commencementVerified: true,
    fitAndProperVerified: true,
    operatingStatus: 'SANDBOX_ACTIVE',
    registeredState: 'Tamil Nadu',
    registeredDistrict: 'Chennai',
    threeConsecutiveProfitYears: true,
    auditedDepositTotal: '45000000.00',
    auditedStatementDate: day,
    auditedPaidUpCapital: '5000000.00',
    auditedFreeReserves: '1000000.00',
    externalDepositRateCapPct: '12.50',
    externalRateSourceRef: 'SRC-RBI-NBFC',
    highestOfferedDepositRatePct: '11.00',
    savingsBenchmarkRatePct: '3.50',
    isSyntheticTraining: true,
    effectiveFrom: '2017-06-15',
    governanceRecordsJson: {
      isPublicCompany: true,
      hasPreferenceShares: false,
      reviewedServicingAuthorized: true,
      directorAuditorCompliant: true,
      statutoryFilingsUpToDate: true,
      approvedWorkingDays: [rule14RefDay, day],
      historicalDepositsByDate: { [rule14RefDay]: '4000000.00' },
      eligibleUnencumberedReserve: '500000.00',
      reserveExcludesEncumbered: true,
    },
  });
  await approveCompanyApplicabilityProfile(checkerActor, compProf.id);

  const activePolicy = await prisma.nidhiPolicyVersion.create({
    data: {
      tenantId,
      appType,
      versionCode: 'DEP-DB-POL',
      legalEntityRef: tenantId,
      legalRegime: 'NIDHI_RULES_2014_AMENDED_2022',
      sourceRegister: buildVerifiedSourceRegister('Nidhi Rules 2014'),
      evidenceHash: h('DEP-DB-POL'),
      appliesFrom: new Date(Date.now() - 86_400_000),
      appliesUntil: new Date('2099-12-31T23:59:59.000Z'),
      makerId: maker.id,
      makerBranchId: branch.id,
      approval: {
        create: {
          checkerId: checker.id,
          checkerBranchId: branch.id,
          signedEvidenceHash: h('DEP-DB-POL-SIG'),
          approvedAt: new Date(Date.now() - 3_600_000),
        },
      },
    },
  });

  const polRev = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: activePolicy.id,
    effectiveFrom: day,
    effectiveTo: '2099-12-31',
    minimumFdMonths: 12,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '11.50',
    maximumDepositLiability: '2500000.00',
    notes: 'Sandbox Board Policy v1',
  });
  const polSubmitted = await submitDepositPolicyRevision(makerActor, polRev.id);
  const polApproved = await reviewDepositPolicyRevision(checkerActor, {
    revisionId: polSubmitted.id,
    action: 'APPROVE',
    businessDate: day,
  });
  assert.equal(polApproved.status, 'ACTIVE');

  await prisma.nidhiShareTerms.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      policyVersionId: polApproved.policyVersionId,
      nominalValue: '10.00',
      minimumAdmissionShares: 0,
      minimumFdShares: 10,
      minimumRdShares: 1,
      minimumSavingsShares: 1,
      minimumAge: 18,
      sharePaymentCondition: 'FULLY_PAID_BEFORE_SERVICE',
      evidenceHash: h('share-terms'),
      makerId: maker.id,
      checkerId: checker.id,
      approvedAt: new Date(),
    },
  });

  await prisma.appSetting.create({
    data: {
      tenantId,
      key: `${NIDHI_ONBOARDING_POLICY_PREFIX}${polApproved.policyVersionId}`,
      group: 'nidhi_onboarding_policy',
      value: JSON.stringify({
        requireAddress: true,
        requireEmail: false,
        requireIntroducer: false,
        allowNominationDeferral: true,
        nomineeAdultAge: 18,
        memberNumberPrefix: 'MEM-',
        documents: [{ key: 'identity', types: ['PAN'], required: true }],
      }),
    },
  });

  // Member with 15 allotted shares & verified nominee (mirrors live sandbox invariant)
  const customer = await prisma.customer.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      customerCode: `C-${randomUUID().slice(0, 6)}`,
      name: 'Training Member Deposit',
      phone: '9999900001',
      kycStatus: 'verified',
      kycVerifiedAt: new Date(),
      kycVerifiedById: checker.id,
      status: 'active',
    },
  });
  const member = await prisma.nidhiMemberProfile.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      customerId: customer.id,
      memberNumber: 'MEM-DEP-01',
      membershipStatus: 'approved',
      dateOfBirth: new Date('1992-05-10T00:00:00.000Z'),
      evidenceHash: h('member-ev'),
      joinedAt: date,
      makerId: maker.id,
      checkerId: checker.id,
    },
  });
  await prisma.nidhiMemberNominee.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      memberProfileId: member.id,
      revision: 'rev-1',
      nominationRef: 'NOM-DEP-01-R01',
      nomineeNumber: 1,
      nomineeName: 'Training Nominee',
      relationship: 'SPOUSE',
      sharePct: '100.00',
      nomineeRef: 'NOM-DEP-01',
      effectiveFrom: date,
      evidenceHash: h('nom'),
      status: 'VERIFIED',
      makerId: maker.id,
      checkerId: checker.id,
      verifiedAt: new Date(),
    },
  });

  // Fund & allot 15 canonical shares
  await seedApprovedShareCapital(makerActor, checkerActor, day);
  const shareApp = await requestNidhiShares(makerActor, {
    idempotencyKey: `sh-app-${Date.now()}`,
    memberId: member.id,
    shareCount: 15,
  });
  const subDraft = shareSubscriptionDraft(shareApp, day);
  await prisma.bankStatementLine.update({
    where: { id: shareCreditLine.id },
    data: { reference: subDraft.sourceRef },
  });
  const subDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, subDraft),
    command: 'allotShares',
    subjectRef: shareApp.memberProfileId,
    facts: {
      tenantId, appType, branchId: branch.id, ref: subDraft.sourceRef, command: 'allotShares',
      subjectId: shareApp.memberProfileId, policyVersionId: polApproved.policyVersionId, observedAt: new Date(),
      validUntil: new Date(Date.now() + 86_400_000), existingObligation: true,
      rules: { N02: 'PASS', N03: 'PASS' },
    },
  });
  await postNidhiShareSubscription(checkerActor, matrix, shareApp.id, day, subDec.id, shareCreditLine.id);
  const resHash = h('sh-res');
  const allotDraft = shareAllotmentDraft(shareApp, day, resHash);
  const allotDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, allotDraft),
    command: 'allotShares',
    subjectRef: shareApp.memberProfileId,
    facts: {
      tenantId, appType, branchId: branch.id, ref: allotDraft.sourceRef, command: 'allotShares',
      subjectId: shareApp.memberProfileId, policyVersionId: polApproved.policyVersionId, observedAt: new Date(),
      validUntil: new Date(Date.now() + 86_400_000), existingObligation: true,
      rules: { N02: 'PASS', N03: 'PASS' },
    },
  });
  await allotNidhiShares(checkerActor, matrix, shareApp.id, day, resHash, allotDec.id);

  // Member 360 check before schemes -> PRODUCT_REQUIRED with status MISSING -> PENDING_REVIEW -> ACTIVE
  const wsBefore = await getMemberWorkspace(makerActor, member.id);
  const fdSvcBefore = wsBefore.eligibility.services.find((s) => s.key === 'fd')!;
  assert.equal(fdSvcBefore.blockingRequirement, 'PRODUCT_REQUIRED');
  assert.equal(fdSvcBefore.productLifecycleStatus, 'MISSING');

  // J1: Build FD & RD schemes + verify Chart Import
  const fdDraft = await saveDepositSchemeDraft(makerActor, {
    code: 'fd-mth-01',
    name: 'Monthly Income FD',
    kind: 'FD',
    versionCode: 'v1',
    effectiveFrom: day,
    effectiveThrough: '2028-12-31',
    terms: {
      currency: 'INR',
      minimumMonths: 12,
      maximumMonths: 36,
      allowedTenures: [12, 24, 36],
      minimumAmount: '10000.00',
      maximumAmount: '1000000.00',
      amountIncrement: '1000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '10000.00', maxAmount: '1000000.00', annualRate: '10.250000' }],
      calculation: 'SIMPLE_EQUAL_MONTHS',
      rounding: 'HALF_UP',
      contributionFrequency: 'LUMP_SUM',
      firstContribution: 'OPENING',
      payoutFrequency: 'MONTHLY',
      monthEnd: 'CLAMP',
      calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
      partialContributions: false,
      earlyContributions: false,
      lateContributions: false,
      graceDays: 0,
      lateFeeRatePct: '0.00',
      maturityInstructionDefault: 'PAYOUT_TO_BANK',
      autoRenewOptIn: false,
      closurePolicyRef: 'cls-rule-13-6',
      taxPolicyRef: 'tax-v1',
      disclosureVersionRef: 'disc-v1',
      settlementPolicy: {
        taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
        evidenceHash: h('cls-fd'),
        prematureClosure: {
          minLockInMonths: 3,
          noInterestBeforeMonths: 6,
          penaltyRateReductionPct: '2.00',
          elapsedRates: [{ fromMonths: 6, toMonths: 36, annualRate: '7.50' }],
        },
      },
    },
  });
  await submitDepositSchemeVersion(makerActor, fdDraft.id);

  // Maker self-approval blocked
  await assert.rejects(
    () => reviewDepositSchemeVersion(makerActor, { versionId: fdDraft.id, action: 'APPROVE_AND_PUBLISH', businessDate: day }),
    /(NIDHI_SELF_APPROVAL_PROHIBITED|NIDHI_POLICY_AUTHORITY_DENIED)/,
  );

  // Member 360 now sees PENDING_REVIEW
  const wsPending = await getMemberWorkspace(makerActor, member.id);
  assert.equal(wsPending.eligibility.services.find((s) => s.key === 'fd')!.productLifecycleStatus, 'PENDING_REVIEW');

  // Checker publishes FD scheme
  await reviewDepositSchemeVersion(checkerActor, { versionId: fdDraft.id, action: 'APPROVE_AND_PUBLISH', businessDate: day });

  // Create & publish RD scheme + verify 39-cell Chart Import
  const rdDraft = await saveDepositSchemeDraft(makerActor, {
    code: 'rd-std-01',
    name: 'Standard RD 12/24/36',
    kind: 'RD',
    versionCode: 'v1',
    effectiveFrom: day,
    effectiveThrough: '2028-12-31',
    terms: {
      currency: 'INR',
      minimumMonths: 12,
      maximumMonths: 36,
      allowedTenures: [12, 24, 36],
      minimumAmount: '100.00',
      maximumAmount: '20000.00',
      amountIncrement: '100.00',
      rateBands: [
        { minMonths: 12, maxMonths: 12, minAmount: '100.00', maxAmount: '20000.00', annualRate: '9.000000' },
        { minMonths: 24, maxMonths: 24, minAmount: '100.00', maxAmount: '20000.00', annualRate: '10.000000' },
        { minMonths: 36, maxMonths: 36, minAmount: '100.00', maxAmount: '20000.00', annualRate: '11.000000' },
      ],
      calculation: 'SIMPLE_ACTUAL_365',
      rounding: 'HALF_UP',
      contributionFrequency: 'MONTHLY',
      firstContribution: 'OPENING',
      payoutFrequency: 'MATURITY',
      monthEnd: 'CLAMP',
      calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
      partialContributions: true,
      earlyContributions: true,
      lateContributions: true,
      graceDays: 5,
      lateFeeRatePct: '2.00',
      maturityInstructionDefault: 'PAYOUT_TO_BANK',
      autoRenewOptIn: false,
      closurePolicyRef: 'cls-rule-13-6',
      taxPolicyRef: 'tax-v1',
      disclosureVersionRef: 'disc-v1',
      settlementPolicy: {
        taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
        evidenceHash: h('cls-rd'),
        prematureClosure: {
          minLockInMonths: 3,
          noInterestBeforeMonths: 6,
          penaltyRateReductionPct: '2.00',
          elapsedRates: [{ fromMonths: 6, toMonths: 36, annualRate: '7.00' }],
        },
      },
    },
  });
  await submitDepositSchemeVersion(makerActor, rdDraft.id);
  await reviewDepositSchemeVersion(checkerActor, { versionId: rdDraft.id, action: 'APPROVE_AND_PUBLISH', businessDate: day });

  const stagedChart = await stageDepositChartImport(makerActor, {
    productVersionId: rdDraft.id,
    kind: 'RD',
    fileName: 'TRIAL_SHEET_RECURRING.xlsx',
    sheetName: 'RECURRING',
    openedOn: day,
    sourceMode: 'WORKBOOK_CANDIDATE',
  });
  assert.equal(stagedChart.totalRows, 39);
  const verifiedChart = await reviewDepositChartImport(checkerActor, {
    importId: stagedChart.id,
    decision: 'ACKNOWLEDGE_VARIANCES',
    notes: 'Reconciled 39 cells vs SIMPLE_ACTUAL_365 engine; Row 10 anomaly quarantined.',
  });
  assert.equal(verifiedChart.status, 'RECONCILED');

  // Member 360 now eligible for BOTH FD & RD!
  const wsActive = await getMemberWorkspace(makerActor, member.id);
  assert.equal(wsActive.eligibility.services.find((s) => s.key === 'fd')!.eligible, true);
  assert.equal(wsActive.eligibility.services.find((s) => s.key === 'rd')!.eligible, true);

  // J2: Originate FD, Checker approves, stage sandbox bank credit, Checker confirms+funds -> Active + Issue & Reprint Certificate
  const fdQuote = await quoteNidhiCustomerDeposit(makerActor, {
    productCode: 'fd-mth-01',
    openedOn: day,
    tenureMonths: 12,
    amount: '100000.00',
  });
  const fdSubmitted = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: `fd-j2-${Date.now()}`,
    memberId: member.id,
    productCode: 'fd-mth-01',
    openedOn: day,
    amount: '100000.00',
    tenureMonths: 12,
    quoteHash: fdQuote.quoteHash,
    disclosuresAccepted: true,
  });
  assert.equal(fdSubmitted.account.status, 'approval_pending');
  await reviewDepositApplication(checkerActor, { accountId: fdSubmitted.account.id, action: 'APPROVE' });
  const stagedFund = await stageSyntheticFundingCreditForDeposit(makerActor, {
    accountId: fdSubmitted.account.id,
    bankAccountId: bankAcc.id,
    businessDate: day,
  });
  await confirmAndFundFixedDeposit(checkerActor, {
    accountId: fdSubmitted.account.id,
    settlementLineId: stagedFund.lineId,
  });

  const fdCert1 = await issueOrReprintFdCertificate(makerActor, { accountId: fdSubmitted.account.id, mode: 'ISSUE', strictDuplicateCheck: true });
  const fdCertReprint = await issueOrReprintFdCertificate(makerActor, { accountId: fdSubmitted.account.id, mode: 'REPRINT' });
  assert.equal(fdCertReprint.reprintCount, 1);
  assert.equal(fdCertReprint.serialNumber, fdCert1.serialNumber);

  // J3: Originate RD, Checker approves, collect RD instalment + issue passbook
  const rdQuote = await quoteNidhiCustomerDeposit(makerActor, {
    productCode: 'rd-std-01',
    openedOn: day,
    tenureMonths: 24,
    amount: '1000.00',
  });
  const rdSubmitted = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: `rd-j3-${Date.now()}`,
    memberId: member.id,
    productCode: 'rd-std-01',
    openedOn: day,
    amount: '1000.00',
    tenureMonths: 24,
    quoteHash: rdQuote.quoteHash,
    disclosuresAccepted: true,
  });
  await reviewDepositApplication(checkerActor, { accountId: rdSubmitted.account.id, action: 'APPROVE' });
  const rdReqKey = `rd-rcp-j3-${Date.now()}`;
  const rdReceiptQuoted = await quoteNidhiRecurringReceipt(makerActor, {
    accountId: rdSubmitted.account.id,
    requestKey: rdReqKey,
    valueDate: day,
    amount: '1000.00',
    mode: 'BRANCH_CASH',
  });
  const rdDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, rdReceiptQuoted.draft),
    command: 'acceptDeposit',
    subjectRef: rdSubmitted.account.id,
    facts: {
      tenantId,
      appType,
      branchId: branch.id,
      ref: rdReceiptQuoted.draft.sourceRef,
      command: 'acceptDeposit',
      subjectId: rdSubmitted.account.id,
      policyVersionId: polApproved.policyVersionId,
      observedAt: new Date(),
      validUntil: new Date(Date.now() + 86_400_000),
      existingObligation: true,
      rules: { N01: 'PASS', N02: 'PASS', N04: 'PASS', N07: 'PASS', N13: 'PASS' },
    },
  });
  await postNidhiRecurringReceipt(checkerActor, matrix, {
    accountId: rdSubmitted.account.id,
    requestKey: rdReqKey,
    valueDate: day,
    amount: '1000.00',
    mode: 'BRANCH_CASH',
  }, rdDec.id);
  const rdPassbook = await issueOrReprintFdCertificate(makerActor, { accountId: rdSubmitted.account.id, mode: 'ISSUE', strictDuplicateCheck: true });
  assert.equal(rdPassbook.kind, 'RD_PASSBOOK');

  // Account 360 verification
  const fdDetail = await getDepositAccountDetail(checkerActor, fdSubmitted.account.id, day);
  assert.equal(fdDetail.metrics.postedPrincipal, '100000.00');
  const rdDetail = await getDepositAccountDetail(checkerActor, rdSubmitted.account.id, day);
  assert.equal(rdDetail.metrics.postedPrincipal, '1000.00');
  assert.equal(rdDetail.metrics.paidInstallmentCount, 1);

  // J6: Legacy Migration Dry-Run + All 5 CSV Reports
  const migBatch = await dryRunLegacyDepositMigration(makerActor, {
    batchRef: `mig-${Date.now().toString(36)}`,
    rows: [
      {
        rowRef: 'LEG-01',
        kind: 'FD',
        legacyAccountRef: 'OLD-FD-01',
        memberNumber: 'MEM-DEP-01',
        openingDate: '2026-04-02',
        monthlyOrOpeningAmount: '25000.00',
        tenureMonths: 12,
        annualRatePct: '10.25',
      },
      {
        rowRef: 'LEG-BAD',
        kind: 'FD',
        legacyAccountRef: 'OLD-FD-02',
        maskedIdentityRef: '123456',
        openingDate: '2026-04-02',
        monthlyOrOpeningAmount: '5000.00',
        tenureMonths: 12,
      },
    ],
  });
  assert.equal(migBatch.matchedRows, 1);
  assert.equal(migBatch.quarantinedRows, 1);
  const migApproved = await approveLegacyDepositMigrationBatch(checkerActor, { batchId: migBatch.id, allowSkipQuarantined: true });
  assert.equal(migApproved.status, 'APPROVED');

  // Accrual Batch Dry-Run
  const batchDry = await runNidhiDepositAccrualBatch(checkerActor, matrix, { through: day, dryRun: true });
  assert.ok(batchDry.dryRun);

  // All 5 Deposit Reports generate CSVs without error
  for (const code of ['FD_RD_DEPOSIT_LEDGER', 'RD_ARREARS_AGEING', 'UPCOMING_MATURITIES', 'DEPOSIT_INTEREST_SUMMARY', 'PRODUCT_VERSION_USAGE']) {
    const rpt = await generateNidhiCustomerReportCsv(checkerActor, code, day);
    assert.ok(rpt.csv.length > 20);
  }

  // Maturity Quote + Rule 13(6) Lock-in enforcement + Deceased Claim settlement verification
  await assert.rejects(
    () =>
      quoteNidhiSettlement(makerActor, {
        accountId: fdSubmitted.account.id,
        requestKey: `set-lock-${Date.now()}`,
        settlementType: 'PREMATURE_CLOSURE',
        requestedDate: day,
        businessDate: day,
        evidenceHash: h('set-lock-quote'),
        policyVersionId: polApproved.policyVersionId,
      }),
    /NIDHI_SETTLEMENT_LOCKIN_BLOCKED/,
  );
  const setQuote = await quoteNidhiSettlement(makerActor, {
    accountId: fdSubmitted.account.id,
    requestKey: `set-claim-${Date.now()}`,
    settlementType: 'DECEASED_CLAIM',
    requestedDate: day,
    businessDate: day,
    evidenceHash: h('set-quote'),
    policyVersionId: polApproved.policyVersionId,
    claimantName: 'Training Nominee',
    claimantRelation: 'SPOUSE',
    legalApprovalRef: 'claim-reg-01',
    specialInterestRule: 'CONTRACTED_NO_PENALTY',
  });
  assert.ok(Number(setQuote.netPayable) > 0);
  const fullData = await getNidhiCustomerDepositsData(checkerActor);
  assert.ok(fullData.accounts.length >= 2);

  // Seed a historical contract which can no longer be created through the normal draft editor.
  const scope = { tenantId, appType, branchId: branch.id };
  const fdVersion = await prisma.nidhiDepositProductVersion.findFirstOrThrow({ where: { ...scope, id: fdDraft.id } });
  const legacyTerms = legacyDepositTerms.parse({ ...legacyDepositTerms.parse(fdVersion.terms),
    calculation: 'COMPOUND_QUARTERLY_ACTUAL_365', payoutFrequency: 'QUARTERLY' });
  const legacyVersion = await prisma.nidhiDepositProductVersion.create({ data: {
    ...scope, productId: fdVersion.productId, limitsId: fdVersion.limitsId, versionCode: 'legacy-compound-fixture',
    effectiveFrom: fdVersion.effectiveFrom, effectiveTo: fdVersion.effectiveTo, terms: legacyTerms,
    evidenceHash: h('legacy-compound-fixture'), makerId: maker.id, checkerId: checker.id,
    approvedAt: new Date(), status: 'RETIRED',
  } });
  const legacyInput = { openedOn: day, tenureMonths: 12, amount: '100000.00' };
  const historicalQuote = calculateDepositPreview(legacyTerms, legacyInput);
  const historicalHash = depositQuoteHash(legacyVersion.id, historicalQuote);
  const { memberProfileId, shareTermsId, eligibleShareCount, nomineeRevision } = fdSubmitted.account;
  const historic = await prisma.nidhiDepositAccount.create({ data: {
    ...scope, kind: 'FD', memberProfileId, shareTermsId, eligibleShareCount, nomineeRevision,
    productVersionId: legacyVersion.id, accountNumber: 'legacy-compound-fixture', requestKey: 'legacy-compound-fixture',
    openedOn: date, maturityDate: new Date(historicalQuote.maturityDate), tenureMonths: legacyInput.tenureMonths,
    contractedAmount: legacyInput.amount, annualRate: historicalQuote.annualRate, quoteHash: historicalHash,
    evidenceHash: h('historic-contract-unfunded-fixture'), status: 'draft', makerId: maker.id,
  } });
  const ledgerCount = await prisma.nidhiFinancialEvent.count({ where: scope });
  await assert.rejects(reviewLegacyCompoundPayouts(makerActor, {}), /NIDHI_POLICY_AUTHORITY_DENIED/);
  const reviewed = await reviewLegacyCompoundPayouts(checkerActor, { limit: 1 });
  assert.deepEqual(reviewed.records.map(row => ({
    id: row.accountId, quoteHash: row.quoteHash, status: row.quoteStatus, interest: row.projectedGrossInterest,
  })), [{ id: historic.id, quoteHash: historicalHash, status: 'V1_HASH_VERIFIED', interest: historicalQuote.grossInterest }]);
  assert.equal(reviewed.records[0].recordedSettledPayouts, 0);
  assert.equal(reviewed.nextAfterAccountId, null);
  assert.equal((await reviewLegacyCompoundPayouts(checkerActor, { afterAccountId: historic.id })).records.length, 0);
  assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), ledgerCount);
});
