import { seedApprovedShareCapital } from './helpers/shareholderFixtures';
import './helpers/apiClient';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hash } from 'bcryptjs';
import sharp from 'sharp';
import prisma from '../../lib/db';
import { NIDHI_APP_TYPE, NIDHI_CUSTOMER_WORKSPACE_FLAG } from '../../lib/nidhi/edition';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import { buildSandboxLedgerMatrixSummary, ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import { nidhiPostingIntentRef } from '../../lib/accounting/nidhiLedger';
import { recordSandboxPolicyDecision, type NidhiPolicyActor } from '../../lib/nidhi/policyStore';
import { computeSyntheticFixtureDigest } from '../../lib/nidhi/syntheticFixtureRepair';
import { approveCompanyApplicabilityProfile, proposeCompanyApplicabilityProfile } from '../../lib/nidhi/regulatory/bundleService';
import { computeRule14ReferenceDate } from '../../lib/nidhi/reports';
import {
  getMemberWorkspace,
} from '../../lib/nidhi/membership/memberWorkspace';
import { buildMemberLifecycle } from '../../lib/nidhi/membership/onboardingPolicy';
import { NIDHI_ONBOARDING_FLAG, NIDHI_ONBOARDING_POLICY_PREFIX } from '../../lib/nidhi/membership/onboardingContract';
import {
  getOnboardingCase,
  readOnboardingDocument,
  startOnboarding,
  updateOnboarding,
  uploadOnboardingDocument,
} from '../../lib/nidhi/membership/onboarding';
import {
  ensureOnboardingNomineeWorkflow,
  getNomineeWorkspace,
  readNomineeWorkspaceEvidence,
  reuseExistingNomineeEvidence,
  reviewNomineeRevision,
  saveNomineeDraft,
  submitNomineeRevision,
  uploadNomineeEvidence,
} from '../../lib/nidhi/membership/nomineeWorkspace';
import {
  allotNidhiShares,
  postNidhiShareSubscription,
  requestNidhiShares,
  shareAllotmentDraft,
  shareSubscriptionDraft,
} from '../../lib/nidhi/membership/shares';
import { issueOrReprintNidhiShareCertificate } from '../../lib/nidhi/membership/shareLifecycle';
import { getNidhiCustomerSharesData } from '../../lib/nidhi/customerMembers';
import {
  applyNidhiDepositAccount,
  approveNidhiDepositAccount,
  depositAccountAdmissionIntent,
  fixedDepositFundingDraft,
  fundNidhiFixedDeposit,
} from '../../lib/nidhi/deposits/accounts';
import { quoteNidhiDeposit } from '../../lib/nidhi/deposits/products';
import { issueOrReprintFdCertificate } from '../../lib/nidhi/deposits/fdLifecycle';
import { getNidhiCustomerDepositsData } from '../../lib/nidhi/customerDeposits';
import { getNidhiCustomerLendingData } from '../../lib/nidhi/customerLending';
import { formatBusinessDate } from '../../lib/businessTime';

function digest(label: string, extra?: Record<string, unknown>) {
  return computeSyntheticFixtureDigest(label, extra ?? { ok: true });
}

test('NidhiCore Integrated Membership, Nominees, Member 360, Shares, Deposits & Lending Migrated DB Suite (Scenarios 1-20)', async (t) => {
  const tenantId = `nidhi-int-db-${Date.now().toString(36)}`;
  const appType = NIDHI_APP_TYPE;
  const day = formatBusinessDate(new Date());
  const date = new Date(`${day}T00:00:00.000Z`);

  process.env.DEPLOYMENT_EDITION = 'NIDHI_CORE';
  process.env.NIDHI_ENVIRONMENT = 'sandbox';
  process.env.NIDHI_TENANT_ID = tenantId;
  process.env.NIDHI_ORIGIN = 'http://127.0.0.1:3120';

  const png = await sharp({
    create: { width: 320, height: 180, channels: 3, background: { r: 245, g: 247, b: 255 } },
  })
    .png()
    .toBuffer();

  const pwHash = await hash('NidhiIntPass#2026', 10);
  const dbUrl = process.env.DATABASE_URL ?? '';
  if (/\/nidhi_sandbox_ci[a-z0-9_]*\b/.test(dbUrl) && !dbUrl.includes('nidhi_sandbox_local')) {
    await prisma.tenant.updateMany({
      where: { deletedAt: null },
      data: { status: 'inactive', deletedAt: new Date() },
    });
  }

  await prisma.tenant.create({
    data: { id: tenantId, slug: tenantId, name: 'Nidhi Integrated Lifecycle Test', status: 'active' },
  });
  await prisma.tenantSubscription.create({
    data: { tenantId, status: 'active', plan: 'pro', premiumAccountingEnabled: true, enabledModules: '["microlending"]' },
  });
  await prisma.appSetting.createMany({
    data: [
      { tenantId, key: NIDHI_CUSTOMER_WORKSPACE_FLAG, value: '1', group: 'features' },
      { tenantId, key: NIDHI_ONBOARDING_FLAG, value: '1', group: 'features' },
      { tenantId, key: 'nidhi_company_profile', group: 'nidhi_company', value: JSON.stringify({
        companyName: 'Navodaya Nidhi Limited (Sandbox)',
        cin: 'U65990TN2017PLC999001',
        registeredOffice: '12 Anna Salai, Chennai, Tamil Nadu 600002',
      }) },
    ],
  });

  const checkerId = `${tenantId}-checker`;
  const makerId = `${tenantId}-maker`;
  const branchId = `${tenantId}-ho`;
  const otherBranchId = `${tenantId}-south`;

  await prisma.user.create({
    data: {
      id: checkerId,
      tenantId,
      appType,
      name: 'Int Test Checker',
      email: `${checkerId}@synthetic.local`,
      phone: '9880000001',
      username: `${tenantId}_checker`,
      passwordHash: pwHash,
      role: 'superadmin',
      status: 'active',
    },
  });
  await prisma.branch.create({
    data: {
      id: branchId,
      tenantId,
      name: 'Integrated Test HO',
      code: 'INTHO',
      status: 'active',
      enabledModules: 'microlending',
      superadminId: checkerId,
    },
  });
  await prisma.branch.create({
    data: {
      id: otherBranchId,
      tenantId,
      name: 'Integrated Test South',
      code: 'INTSO',
      status: 'active',
      enabledModules: 'microlending',
      superadminId: checkerId,
    },
  });
  await prisma.user.update({ where: { id: checkerId }, data: { branchId } });
  await prisma.user.create({
    data: {
      id: makerId,
      tenantId,
      appType,
      branchId,
      name: 'Int Test Maker',
      email: `${makerId}@synthetic.local`,
      phone: '9880000002',
      username: `${tenantId}_maker`,
      passwordHash: pwHash,
      role: 'admin',
      status: 'active',
    },
  });

  process.env.NIDHI_POLICY_MAKER_ID = makerId;
  process.env.NIDHI_POLICY_CHECKER_ID = checkerId;

  const makerActor: NidhiPolicyActor = { tenantId, appType, branchId, userId: makerId, role: 'admin' };
  const checkerActor: NidhiPolicyActor = { tenantId, appType, branchId, userId: checkerId, role: 'superadmin' };
  const otherBranchActor: NidhiPolicyActor = { tenantId, appType, branchId: otherBranchId, userId: makerId, role: 'admin' };

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType));
  await grantNidhiFinancialAuthority(
    { tenantId, appType, role: 'superadmin', userId: checkerId },
    { targetUserId: makerId, authorityRole: 'maker', branchId, reason: 'Int test maker' },
  );
  await grantNidhiFinancialAuthority(
    { tenantId, appType, role: 'superadmin', userId: makerId },
    { targetUserId: checkerId, authorityRole: 'checker', branchId, reason: 'Int test checker' },
  );

  const rule14RefDay = computeRule14ReferenceDate(day);
  const compProf = await proposeCompanyApplicabilityProfile(makerActor, {
    legalName: 'Navodaya Nidhi Limited (Sandbox)',
    incorporationDate: '2017-06-15',
    declarationStatus: 'DECLARED',
    gazetteReference: 'G.S.R. 258(E) INT-DB',
    commencementVerified: true,
    fitAndProperVerified: true,
    operatingStatus: 'SANDBOX_ACTIVE',
    registeredState: 'Tamil Nadu',
    registeredDistrict: 'Chennai',
    threeConsecutiveProfitYears: true,
    auditedDepositTotal: '45000000.00',
    auditedStatementDate: day,
    auditedPaidUpCapital: '1500000.00',
    auditedFreeReserves: '3000000.00',
    externalDepositRateCapPct: '12.50',
    externalRateSourceRef: 'SRC-RBI-NBFC',
    highestOfferedDepositRatePct: '10.00',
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
      versionCode: 'INT-POL-ACTIVE',
      legalEntityRef: 'navodaya-synthetic-nidhi',
      legalRegime: 'NIDHI_RULES_2014',
      sourceRegister: Array.from({ length: 13 }, (_, idx) => {
        const ruleId = `N${String(idx + 1).padStart(2, '0')}`;
        return { ruleId, url: 'https://www.mca.gov.in/nidhi-rules-2014', section: ruleId };
      }),
      evidenceHash: digest('INT-POL-ACTIVE'),
      appliesFrom: new Date(Date.now() - 86_400_000),
      appliesUntil: new Date(Date.now() + 365 * 86_400_000),
      makerId,
      makerBranchId: branchId,
      approval: {
        create: {
          checkerId,
          checkerBranchId: branchId,
          signedEvidenceHash: digest('INT-POL-ACTIVE-APP'),
          approvedAt: new Date(Date.now() - 3_600_000),
        },
      },
    },
  });

  const shareTerms = await prisma.nidhiShareTerms.create({
    data: {
      tenantId,
      appType,
      branchId,
      policyVersionId: activePolicy.id,
      nominalValue: '10.00',
      minimumAdmissionShares: 0,
      minimumFdShares: 10,
      minimumRdShares: 10,
      minimumSavingsShares: 1,
      minimumAge: 18,
      sharePaymentCondition: 'FULLY_PAID_BEFORE_SERVICE',
      evidenceHash: digest('INT-SHARE-TERMS'),
      makerId,
      checkerId,
      approvedAt: new Date(Date.now() - 3_600_000),
    },
  });

  const onboardPolicyDef = {
    requireAddress: true,
    requireEmail: false,
    requireIntroducer: false,
    allowNominationDeferral: true,
    nomineeAdultAge: 18,
    memberNumberPrefix: 'INT-MEM',
    documents: [
      { key: 'identity', types: ['PAN', 'AADHAAR_LAST4'], required: true },
      { key: 'address', types: ['ADDRESS_PROOF'], required: true },
    ],
  };
  await prisma.appSetting.create({
    data: {
      tenantId,
      key: `${NIDHI_ONBOARDING_POLICY_PREFIX}${activePolicy.id}`,
      group: 'nidhi_onboarding_policy',
      value: JSON.stringify(onboardPolicyDef),
    },
  });

  const depLimits = await prisma.nidhiDepositLimits.create({
    data: {
      tenantId,
      appType,
      branchId,
      policyVersionId: activePolicy.id,
      minimumFdMonths: 6,
      minimumRdMonths: 12,
      maximumMonths: 60,
      maximumRate: '12.50',
      maximumDepositLiability: '10000000.00',
      evidenceHash: digest('INT-DEP-LIMITS'),
      makerId,
      checkerId,
      approvedAt: new Date(Date.now() - 3_600_000),
    },
  });

  const fdProd = await prisma.nidhiDepositProduct.create({
    data: { tenantId, appType, branchId, code: 'int-fd', kind: 'FD' },
  });
  await prisma.nidhiDepositProductVersion.create({
    data: {
      tenantId,
      appType,
      branchId,
      productId: fdProd.id,
      limitsId: depLimits.id,
      versionCode: 'v1',
      effectiveFrom: new Date(Date.now() - 86_400_000),
      effectiveTo: new Date('2099-12-31T00:00:00.000Z'),
      evidenceHash: digest('INT-FD-V1'),
      makerId,
      checkerId,
      approvedAt: new Date(Date.now() - 3_600_000),
      terms: {
        currency: 'INR',
        minimumMonths: 6,
        maximumMonths: 60,
        minimumAmount: '1000.00',
        maximumAmount: '500000.00',
        rateBands: [{ minMonths: 6, maxMonths: 60, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '8.500000' }],
        calculation: 'SIMPLE_ACTUAL_365',
        rounding: 'HALF_UP',
        contributionFrequency: 'LUMP_SUM',
        firstContribution: 'OPENING',
        payoutFrequency: 'MATURITY',
        monthEnd: 'CLAMP',
        calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
        partialContributions: false,
        earlyContributions: false,
        lateContributions: false,
        closurePolicyRef: 'cls-1',
        taxPolicyRef: 'tax-1',
        disclosureVersionRef: 'disc-1',
      },
    },
  });

  const rdProd = await prisma.nidhiDepositProduct.create({
    data: { tenantId, appType, branchId, code: 'int-rd', kind: 'RD' },
  });
  await prisma.nidhiDepositProductVersion.create({
    data: {
      tenantId,
      appType,
      branchId,
      productId: rdProd.id,
      limitsId: depLimits.id,
      versionCode: 'v1',
      effectiveFrom: new Date(Date.now() - 86_400_000),
      effectiveTo: new Date('2099-12-31T00:00:00.000Z'),
      evidenceHash: digest('INT-RD-V1'),
      makerId,
      checkerId,
      approvedAt: new Date(Date.now() - 3_600_000),
      terms: {
        currency: 'INR',
        minimumMonths: 12,
        maximumMonths: 60,
        minimumAmount: '500.00',
        maximumAmount: '100000.00',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '500.00', maxAmount: '100000.00', annualRate: '8.000000' }],
        calculation: 'COMPOUND_QUARTERLY_ACTUAL_365',
        rounding: 'HALF_UP',
        contributionFrequency: 'MONTHLY',
        firstContribution: 'OPENING',
        payoutFrequency: 'MATURITY',
        monthEnd: 'CLAMP',
        calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
        partialContributions: false,
        earlyContributions: true,
        lateContributions: true,
        closurePolicyRef: 'cls-1',
        taxPolicyRef: 'tax-1',
        disclosureVersionRef: 'disc-1',
      },
    },
  });

  await prisma.nidhiStatutoryInput.create({
    data: {
      tenantId,
      appType,
      asOfDate: date,
      effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
      effectiveTo: new Date('2027-12-31T23:59:59.000Z'),
      paidUpEquityShareCapital: '2500000.00',
      netOwnedFunds: '4500000.00',
      eligibleUnencumberedReserve: '500000.00',
      approvedReserveReferenceDate: date,
      npaGrossAmount: '0.00',
      npaProvisionHeld: '0.00',
      evidenceHash: digest('INT-STAT-APPROVED'),
      sourceDocumentRef: 'INT-CA-CERT',
      caReviewerId: 'CA-INT-01',
      csReviewerId: 'CS-INT-01',
      makerId,
      checkerId,
      approvedAt: new Date(Date.now() - 3_600_000),
    },
  });

  await prisma.nidhiLendingPolicyTerms.create({
    data: {
      tenantId,
      appType,
      policyVersionId: activePolicy.id,
      collateralClass: 'GOLD',
      maxLtvPct: '75.00',
      maxTenureMonths: 36,
      maxRateSpreadPct: '7.50',
      memberExposureCap: '500000.00',
      maxValuationAgeDays: 30,
      evidenceHash: digest('INT-LEND-GOLD'),
      makerId,
      checkerId,
      approvedAt: new Date(Date.now() - 3_600_000),
    },
  });

  const bankCoa = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
  const bankAcc = await prisma.bankAccount.create({
    data: {
      tenantId,
      appType,
      branchId,
      name: 'Int Sandbox Treasury',
      bankName: 'Sandbox Bank',
      accountNo: '880011223344',
      ledgerAccountId: bankCoa.id,
      openingBalance: '100000.00',
      openingAsOf: date,
    },
  });
  const stmt = await prisma.bankStatement.create({
    data: {
      bankAccountId: bankAcc.id,
      fileName: 'int-synthetic.csv',
      fileFormat: 'csv',
      statementFrom: date,
      statementTo: date,
      openingBalance: '100000.00',
      closingBalance: '102250.00',
      fileHash: digest('INT-STMT-HASH'),
      status: 'imported',
      importedById: makerId,
    },
  });

  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;
  const rules = Object.fromEntries(Array.from({ length: 13 }, (_, idx) => [`N${String(idx + 1).padStart(2, '0')}`, 'PASS' as const]));
  const observedAt = new Date(Date.now() - 120_000);
  const validUntil = new Date(Date.now() + 3_600_000);
  const authorizeIntent = (command: Parameters<typeof recordSandboxPolicyDecision>[1]['facts']['command'], subjectRef: string, decisionRef: string) =>
    recordSandboxPolicyDecision(makerActor, {
      decisionRef,
      command,
      subjectRef,
      facts: {
        tenantId,
        appType,
        branchId,
        ref: 'int-db-facts',
        command,
        subjectId: subjectRef,
        policyVersionId: activePolicy.id,
        observedAt,
        validUntil,
        existingObligation: true,
        rules,
      },
    });

  async function onboardAndAdmitMember(opts: {
    name: string;
    phone: string;
    email: string;
    pan: string;
    nominee?: { name: string; relation: string; birthDate: string; sharePct: string; phone?: string };
    deferredReason?: string;
  }) {
    const start = await startOnboarding(makerActor, { key: randomUUID(), kind: 'ADMISSION' });
    assert.ok('caseId' in start && start.caseId);
    const caseId = start.caseId;
    const uploadFile = new File([new Uint8Array(png)], 'synthetic-doc.png', { type: 'image/png' });

    let c = await getOnboardingCase(makerActor, 'maker', caseId);
    await updateOnboarding(makerActor, {
      command: 'savePersonal',
      caseId,
      version: c.version,
      key: randomUUID(),
      value: { name: opts.name, birthDate: '1991-04-12', applicantType: 'individual' },
    });
    c = await getOnboardingCase(makerActor, 'maker', caseId);
    await updateOnboarding(makerActor, {
      command: 'saveContact',
      caseId,
      version: c.version,
      key: randomUUID(),
      value: {
        phone: opts.phone,
        email: opts.email,
        address: '45 Temple St',
        city: 'Chennai',
        region: 'TN',
        postalCode: '600001',
        correspondence: '45 Temple St, Chennai',
      },
    });
    c = await getOnboardingCase(makerActor, 'maker', caseId);
    await updateOnboarding(makerActor, {
      command: 'saveMembership',
      caseId,
      version: c.version,
      key: randomUUID(),
      value: opts.nominee
        ? { acknowledgedTermsId: shareTerms.id, nominees: [opts.nominee] }
        : { acknowledgedTermsId: shareTerms.id, nominationDeclinedReason: opts.deferredReason ?? 'Nominee details to be submitted shortly.' },
    });

    c = await getOnboardingCase(makerActor, 'maker', caseId);
    await uploadOnboardingDocument(makerActor, {
      caseId,
      version: c.version,
      key: randomUUID(),
      requirement: 'identity',
      type: 'PAN',
      reference: opts.pan,
      expiresOn: '',
    }, uploadFile);
    c = await getOnboardingCase(makerActor, 'maker', caseId);
    await uploadOnboardingDocument(makerActor, {
      caseId,
      version: c.version,
      key: randomUUID(),
      requirement: 'address',
      type: 'ADDRESS_PROOF',
      reference: '',
      expiresOn: '',
    }, uploadFile);
    if (opts.nominee) {
      c = await getOnboardingCase(makerActor, 'maker', caseId);
      await uploadOnboardingDocument(makerActor, {
        caseId,
        version: c.version,
        key: randomUUID(),
        requirement: 'nominee',
        type: 'NOMINEE_PROOF',
        reference: '',
        expiresOn: '',
      }, uploadFile);
    }

    c = await getOnboardingCase(makerActor, 'maker', caseId);
    await updateOnboarding(makerActor, { command: 'submit', caseId, version: c.version, key: randomUUID() });

    const chkCase = await getOnboardingCase(checkerActor, 'checker', caseId);
    const rev = chkCase.revision!;
    const kycDocs = chkCase.documents.filter((d) => d.requirement !== 'nominee');
    for (const d of kycDocs) {
      await readOnboardingDocument(checkerActor, 'checker', caseId, rev.id, d.id);
    }
    await updateOnboarding(checkerActor, {
      command: 'reviewKyc',
      caseId,
      version: chkCase.version,
      revisionId: rev.id,
      key: randomUUID(),
      outcome: 'verify',
      remarks: 'All onboarding KYC documents verified independently.',
      affected: [],
      attestations: kycDocs.map((d) => ({
        documentId: d.id,
        evidenceId: d.evidenceId,
        matchedPerson: true as const,
        matchedReference: true,
        checkedValidity: Boolean(d.expiresOn),
        matchedAddress: d.requirement === 'address',
      })),
    });

    const wfCase = await getOnboardingCase(checkerActor, 'checker', caseId);
    await updateOnboarding(checkerActor, {
      command: 'reviewMembership',
      caseId,
      version: wfCase.version,
      revisionId: wfCase.revision!.id,
      workflowId: wfCase.workflow!.id,
      workflowRevision: wfCase.workflow!.revision,
      key: randomUUID(),
      outcome: 'admit',
      remarks: 'Approved membership admission cleanly.',
    });

    const actCase = await getOnboardingCase(checkerActor, 'checker', caseId);
    if (actCase.stage === 'ACTIVATION_PENDING') {
      await updateOnboarding(checkerActor, {
        command: 'activateMembership',
        caseId,
        version: actCase.version,
        key: randomUUID(),
        remarks: 'Activated member profile.',
      });
    }

    return getOnboardingCase(checkerActor, 'checker', caseId);
  }

  // ---------------------------------------------------------------------------
  // SCENARIO 1 & 2: New onboarding with nominee info & evidence -> auto-sync & Checker verify without duplicate upload
  // ---------------------------------------------------------------------------
  let onboardingMemberId = '';
  let onboardingCaseId = '';
  await t.test('Scenarios 1-2: Onboarding nominee sync & independent Checker verification without duplicate upload', async () => {
    const doneCase = await onboardAndAdmitMember({
      name: 'Aarav Onboarding Member',
      phone: '9881112233',
      email: 'aarav.onboard@example.test',
      pan: 'ABCPP1234F',
      nominee: {
        name: 'Meera Onboarding Nominee',
        relation: 'spouse',
        birthDate: '1993-08-22',
        sharePct: '100.00',
        phone: '9881112244',
      },
    });
    onboardingCaseId = doneCase.id;
    assert.equal(doneCase.stage, 'ADMITTED');
    assert.ok(doneCase.member?.id);
    onboardingMemberId = doneCase.member.id;

    // Must NOT have fabricated nominee verification during admission
    assert.equal(doneCase.nominationReview.status, 'SUBMITTED');
    const synced = await ensureOnboardingNomineeWorkflow(makerActor, onboardingMemberId);
    assert.ok(synced?.id);

    // Checker verifies integrated onboarding nomination directly without duplicate upload!
    const preRev = await getNomineeWorkspace(checkerActor, onboardingMemberId);
    assert.equal(preRev.activePendingRevision?.status, 'SUBMITTED');
    assert.equal(preRev.currentVerifiedRevision ?? null, null);
    assert.ok(preRev.activePendingRevision!.evidenceLinks.length >= 1);

    const nomReviewRes = await updateOnboarding(checkerActor, {
      command: 'reviewOnboardingNominees',
      caseId: onboardingCaseId,
      version: doneCase.version,
      key: randomUUID(),
      outcome: 'verify',
      remarks: 'Verified onboarded nominee without duplicate document upload.',
    });
    assert.equal((nomReviewRes as { nomineeStatus: string }).nomineeStatus, 'VERIFIED');

    const postRev = await getNomineeWorkspace(checkerActor, onboardingMemberId);
    assert.equal(postRev.currentVerifiedRevision?.status, 'VERIFIED');
    assert.equal(postRev.activePendingRevision ?? null, null);
  });

  // ---------------------------------------------------------------------------
  // SCENARIOS 3-12: Unverified member, Member KYC reuse rejection, cross-member denial,
  // missing declaration, minor guardian required, invalid share split, return+resubmit+reuse,
  // eligibility block + auto-reassessment, and replacement preserving existing verified nominee
  // ---------------------------------------------------------------------------
  const doneCase2 = await onboardAndAdmitMember({
    name: 'Kavya Member Two',
    phone: '9882223344',
    email: 'kavya.member2@example.test',
    pan: 'KAVYP9283L',
    deferredReason: 'Member will finalize nominee documents after admission.',
  });
  assert.equal(doneCase2.stage, 'ADMITTED');
  assert.ok(doneCase2.member?.id);
  const member2 = await prisma.nidhiMemberProfile.findFirstOrThrow({
    where: { id: doneCase2.member.id },
  });
  const cust2 = await prisma.customer.findFirstOrThrow({
    where: { id: member2.customerId },
  });

  // Give member2 15 initial shares (Scenario 13 setup -> 15 shares = Rs.150) + active certificate
  await seedApprovedShareCapital(makerActor, checkerActor, day);
  const app15 = await requestNidhiShares(makerActor, {
    memberId: member2.id,
    shareCount: 15,
    idempotencyKey: 'int-share-app-15',
  });
  const sub15Draft = shareSubscriptionDraft(app15, day);
  const sub15Dec = await authorizeIntent('allotShares', sub15Draft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, sub15Draft));
  const sub15Line = await prisma.bankStatementLine.create({
    data: { statementId: stmt.id, postingDate: date, reference: sub15Draft.sourceRef, description: '15 shares receipt', debit: '0', credit: '150.00' },
  });
  await postNidhiShareSubscription(checkerActor, matrix, app15.id, day, sub15Dec.id, sub15Line.id);

  const resHash15 = createHash('sha256').update('board-res-15').digest('hex');
  const all15Draft = shareAllotmentDraft(app15, day, resHash15);
  const all15Dec = await authorizeIntent('allotShares', all15Draft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, all15Draft));
  const allot15 = await allotNidhiShares(checkerActor, matrix, app15.id, day, resHash15, all15Dec.id);
  const cert15 = await issueOrReprintNidhiShareCertificate(checkerActor, {
    allotmentId: allot15.id,
    serialNumber: 'CERT-INT-001',
    templateVersion: 'nidhi-v2-legal',
  });
  assert.equal(cert15.status, 'ACTIVE');

  await t.test('Scenarios 3-12: Nominee validation, evidence security guards, return/reuse, FD/RD block & automatic reassessment, replacement preservation', async () => {
    // Scenario 3 & 11: Member 2 has 15 shares (sufficient shares!) but 0 verified nominees -> FD & RD MUST be blocked on NOMINEE_REQUIRED, overallEligible false
    const mwBefore = await getMemberWorkspace(makerActor, member2.id);
    assert.equal(mwBefore.eligibility.overallEligible, false);
    const fdBefore = mwBefore.eligibility.services.find((s) => s.key === 'fd')!;
    const rdBefore = mwBefore.eligibility.services.find((s) => s.key === 'rd')!;
    assert.equal(fdBefore.eligible, false);
    assert.equal(fdBefore.blockingRequirement, 'NOMINEE_REQUIRED');
    assert.equal(rdBefore.eligible, false);
    assert.equal(rdBefore.blockingRequirement, 'NOMINEE_REQUIRED');

    // Backend deposit enforcement blocks FD before verified nominee!
    const fdQuoteBefore = await quoteNidhiDeposit(makerActor, 'int-fd', { openedOn: day, tenureMonths: 12, amount: '1000.00' });
    await assert.rejects(
      applyNidhiDepositAccount(makerActor, {
        memberId: member2.id,
        productCode: 'int-fd',
        openedOn: day,
        tenureMonths: 12,
        amount: '1000.00',
        quoteHash: fdQuoteBefore.quoteHash,
        evidenceHash: digest('DEP-BLOCKED-NOM'),
        requestKey: 'dep-blocked-nom',
      }),
      /NIDHI_DEPOSIT_VERIFIED_NOMINEE_REQUIRED/,
    );

    // Scenario 7: Invalid allocation (70 + 20 = 90)
    await assert.rejects(
      saveNomineeDraft(makerActor, {
        memberProfileId: member2.id,
        effectiveFrom: day,
        declarationAccepted: true,
        nominees: [
          { nomineeName: 'Alpha Spouse', relationship: 'spouse', dateOfBirth: '1991-01-01', sharePct: '70.00' },
          { nomineeName: 'Beta Minor', relationship: 'child', dateOfBirth: '2016-05-15', sharePct: '20.00' },
        ],
      }),
      /NIDHI_NOMINEE_DISTRIBUTION/,
    );

    // Scenario 8: Save 60/40 draft with minor missing guardian -> save succeeds, submit fails
    const draft1 = await saveNomineeDraft(makerActor, {
      memberProfileId: member2.id,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [
        { nomineeName: 'Alpha Spouse', relationship: 'spouse', dateOfBirth: '1991-01-01', sharePct: '60.00' },
        { nomineeName: 'Beta Minor', relationship: 'child', dateOfBirth: '2016-05-15', sharePct: '40.00' },
      ],
    });

    // Scenario 6: Missing declaration rejected
    await assert.rejects(
      submitNomineeRevision(makerActor, {
        memberProfileId: member2.id,
        revision: draft1.revision,
        declarationAccepted: false,
      }),
      /NIDHI_NOMINATION_DECLARATION_REQUIRED/,
    );

    // Scenario 5a: Member's own onboarding KYC document rejected as nominee identity proof
    const onboardWs = await getNomineeWorkspace(makerActor, onboardingMemberId);
    const onboardKycDoc = onboardWs.memberKycDocuments[0];
    assert.ok(onboardKycDoc, 'Expected member KYC document to exist on onboardingMemberId');
    const onboardKycRow = await prisma.nidhiOnboardingDocument.findFirstOrThrow({
      where: { id: onboardKycDoc.documentId },
      select: { evidenceId: true },
    });
    // Link member1's own KYC doc onto member1's draft -> rejected with NIDHI_MEMBER_ID_NOT_NOMINEE_PROOF
    const m1Draft = await saveNomineeDraft(makerActor, {
      memberProfileId: onboardingMemberId,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [{ nomineeName: 'Self Guard Test', relationship: 'spouse', dateOfBirth: '1992-01-01', sharePct: '100.00' }],
    });
    await assert.rejects(
      reuseExistingNomineeEvidence(makerActor, {
        memberProfileId: onboardingMemberId,
        revision: m1Draft.revision,
        evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
        personRole: 'NOMINEE',
        personRef: 'nom-1',
        documentType: 'PAN',
        sourceKind: 'ENCRYPTED_EVIDENCE',
        sourceId: onboardKycRow.evidenceId,
      }),
      /NIDHI_MEMBER_ID_NOT_NOMINEE_PROOF/,
    );

    // Scenario 5b: Cross-member evidence denied on member2!
    const m1NomEv = await prisma.nidhiNomineeEvidenceLink.findFirstOrThrow({
      where: { tenantId, appType, branchId, memberProfileId: onboardingMemberId },
    });
    await assert.rejects(
      reuseExistingNomineeEvidence(makerActor, {
        memberProfileId: member2.id,
        revision: draft1.revision,
        evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
        personRole: 'NOMINEE',
        personRef: 'nom-1',
        documentType: 'AADHAAR_LAST4',
        sourceKind: 'ENCRYPTED_EVIDENCE',
        sourceId: m1NomEv.encryptedEvidenceId!,
      }),
      /NIDHI_EVIDENCE_CROSS_MEMBER_DENIED/,
    );

    // Upload declaration + nominee 1 + nominee 2 proofs (missing guardian details still blocked!)
    await uploadNomineeEvidence(
      makerActor,
      {
        memberProfileId: member2.id,
        revision: draft1.revision,
        evidencePurpose: 'NOMINATION_DECLARATION',
        personRole: 'MEMBER',
        personRef: member2.id,
        documentType: 'NOMINATION_DECLARATION',
      },
      'declaration.png',
      png,
      'image/png',
    );
    const nom1Upload = await uploadNomineeEvidence(
      makerActor,
      {
        memberProfileId: member2.id,
        revision: draft1.revision,
        evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
        personRole: 'NOMINEE',
        personRef: 'nom-1',
        documentType: 'AADHAAR_LAST4',
      },
      'nom1-id.png',
      png,
      'image/png',
    );
    await uploadNomineeEvidence(
      makerActor,
      {
        memberProfileId: member2.id,
        revision: draft1.revision,
        evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
        personRole: 'NOMINEE',
        personRef: 'nom-2',
        documentType: 'AADHAAR_LAST4',
      },
      'nom2-minor-id.png',
      png,
      'image/png',
    );

    await assert.rejects(
      submitNomineeRevision(makerActor, {
        memberProfileId: member2.id,
        revision: draft1.revision,
        declarationAccepted: true,
      }),
      /NIDHI_NOMINEE_GUARDIAN_REQUIRED/,
    );

    // Add guardian info + guardian proof -> submit!
    await saveNomineeDraft(makerActor, {
      memberProfileId: member2.id,
      revision: draft1.revision,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [
        { nomineeName: 'Alpha Spouse', relationship: 'spouse', dateOfBirth: '1991-01-01', sharePct: '60.00' },
        {
          nomineeName: 'Beta Minor',
          relationship: 'child',
          dateOfBirth: '2016-05-15',
          sharePct: '40.00',
          guardianName: 'Guardian Mother',
          guardianRelation: 'mother',
        },
      ],
    });
    await uploadNomineeEvidence(
      makerActor,
      {
        memberProfileId: member2.id,
        revision: draft1.revision,
        evidencePurpose: 'GUARDIAN_IDENTITY_PROOF',
        personRole: 'GUARDIAN',
        personRef: 'nom-2-guardian',
        documentType: 'PAN',
      },
      'guardian-id.png',
      png,
      'image/png',
    );

    await submitNomineeRevision(makerActor, {
      memberProfileId: member2.id,
      revision: draft1.revision,
      declarationAccepted: true,
    });

    // Duplicate submit rejected & self-verify rejected
    await assert.rejects(
      submitNomineeRevision(makerActor, { memberProfileId: member2.id, revision: draft1.revision, declarationAccepted: true }),
      /NIDHI_NOMINEE_ALREADY_SUBMITTED/,
    );
    await assert.rejects(
      reviewNomineeRevision(makerActor, {
        memberProfileId: member2.id,
        revision: draft1.revision,
        outcome: 'verify',
        remarks: 'Maker self verify must fail.',
      }),
      /NIDHI_SELF_APPROVAL_PROHIBITED|NIDHI_POLICY_AUTHORITY_DENIED/,
    );

    // Encrypted evidence read & checksum verification
    const wsDuringReview = await getNomineeWorkspace(checkerActor, member2.id);
    const declLink = wsDuringReview.activePendingRevision!.evidenceLinks.find((l) => l.evidencePurpose === 'NOMINATION_DECLARATION')!;
    const readEv = await readNomineeWorkspaceEvidence(checkerActor, member2.id, declLink.id);
    assert.equal(readEv.content.length, png.length);

    // Scenario 9: Checker returns draft1 -> Maker saves draft2 (reusing nom1Upload evidence without re-uploading!) -> Checker verifies
    await reviewNomineeRevision(checkerActor, {
      memberProfileId: member2.id,
      revision: draft1.revision,
      outcome: 'return',
      remarks: 'Please confirm nominee Alpha full legal spelling.',
    });

    const draft2 = await saveNomineeDraft(makerActor, {
      memberProfileId: member2.id,
      revision: draft1.revision,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [
        { nomineeName: 'Alpha Spouse Legal', relationship: 'spouse', dateOfBirth: '1991-01-01', sharePct: '60.00' },
        {
          nomineeName: 'Beta Minor',
          relationship: 'child',
          dateOfBirth: '2016-05-15',
          sharePct: '40.00',
          guardianName: 'Guardian Mother',
          guardianRelation: 'mother',
        },
      ],
    });
    assert.notEqual(draft2.revision, draft1.revision);

    // Scenario 4: Reuse nom1Upload.evidenceId without re-uploading
    await reuseExistingNomineeEvidence(makerActor, {
      memberProfileId: member2.id,
      revision: draft2.revision,
      evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
      personRole: 'NOMINEE',
      personRef: 'nom-1',
      documentType: 'AADHAAR_LAST4',
      sourceKind: 'ENCRYPTED_EVIDENCE',
      sourceId: nom1Upload.evidenceId,
    });
    await uploadNomineeEvidence(
      makerActor,
      {
        memberProfileId: member2.id,
        revision: draft2.revision,
        evidencePurpose: 'NOMINATION_DECLARATION',
        personRole: 'MEMBER',
        personRef: member2.id,
        documentType: 'NOMINATION_DECLARATION',
      },
      'declaration-r2.png',
      png,
      'image/png',
    );
    await uploadNomineeEvidence(
      makerActor,
      {
        memberProfileId: member2.id,
        revision: draft2.revision,
        evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
        personRole: 'NOMINEE',
        personRef: 'nom-2',
        documentType: 'AADHAAR_LAST4',
      },
      'nom2-r2.png',
      png,
      'image/png',
    );
    await uploadNomineeEvidence(
      makerActor,
      {
        memberProfileId: member2.id,
        revision: draft2.revision,
        evidencePurpose: 'GUARDIAN_IDENTITY_PROOF',
        personRole: 'GUARDIAN',
        personRef: 'nom-2-guardian',
        documentType: 'PAN',
      },
      'guard-r2.png',
      png,
      'image/png',
    );
    await submitNomineeRevision(makerActor, {
      memberProfileId: member2.id,
      revision: draft2.revision,
      declarationAccepted: true,
    });
    await reviewNomineeRevision(checkerActor, {
      memberProfileId: member2.id,
      revision: draft2.revision,
      outcome: 'verify',
      remarks: 'All corrected details, guardian info, and reused evidence verified.',
    });

    // Scenario 12: Automatic eligibility reassessment unlocks FD and RD!
    const mwAfter = await getMemberWorkspace(makerActor, member2.id);
    assert.equal(mwAfter.eligibility.services.find((s) => s.key === 'fd')?.eligible, true);
    assert.equal(mwAfter.eligibility.services.find((s) => s.key === 'rd')?.eligible, true);

    // Scenario 10: Replacement draft3 preserves draft2 VERIFIED until Checker approves draft3
    const draft3 = await saveNomineeDraft(makerActor, {
      memberProfileId: member2.id,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [{ nomineeName: 'Replacement Adult', relationship: 'spouse', dateOfBirth: '1990-02-02', sharePct: '100.00' }],
    });
    assert.equal(
      await prisma.nidhiMemberNominee.count({ where: { tenantId, appType, branchId, memberProfileId: member2.id, revision: draft2.revision, status: 'VERIFIED' } }),
      2,
    );
    await uploadNomineeEvidence(
      makerActor,
      {
        memberProfileId: member2.id,
        revision: draft3.revision,
        evidencePurpose: 'NOMINATION_DECLARATION',
        personRole: 'MEMBER',
        personRef: member2.id,
        documentType: 'NOMINATION_DECLARATION',
      },
      'decl-r3.png',
      png,
      'image/png',
    );
    await uploadNomineeEvidence(
      makerActor,
      {
        memberProfileId: member2.id,
        revision: draft3.revision,
        evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
        personRole: 'NOMINEE',
        personRef: 'nom-1',
        documentType: 'AADHAAR_LAST4',
      },
      'nom1-r3.png',
      png,
      'image/png',
    );
    await submitNomineeRevision(makerActor, { memberProfileId: member2.id, revision: draft3.revision, declarationAccepted: true });
    await reviewNomineeRevision(checkerActor, {
      memberProfileId: member2.id,
      revision: draft3.revision,
      outcome: 'verify',
      remarks: 'Approved replacement nomination revision.',
    });
    assert.equal(
      await prisma.nidhiMemberNominee.count({ where: { tenantId, appType, branchId, memberProfileId: member2.id, revision: draft2.revision, status: 'SUPERSEDED' } }),
      2,
    );
  });

  // ---------------------------------------------------------------------------
  // SCENARIOS 13-17: 15 shares retained + 10 additional shares = 25 shares & Rs.250, cert protections
  // ---------------------------------------------------------------------------
  await t.test('Scenarios 13-17: Additional 10 shares -> 25 shares Rs.250 reconciled, cert protections, admission vs additional breakdown', async () => {
    // Scenario 17: Repeated certificate issuance with new serial rejected; unauthorized maker denied
    await assert.rejects(
      issueOrReprintNidhiShareCertificate(makerActor, {
        allotmentId: allot15.id,
        serialNumber: 'CERT-UNAUTH',
        templateVersion: 'nidhi-v2-legal',
      }),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );
    await assert.rejects(
      issueOrReprintNidhiShareCertificate(checkerActor, {
        allotmentId: allot15.id,
        serialNumber: 'CERT-DUP-02',
        templateVersion: 'nidhi-v2-legal',
      }),
      /NIDHI_SHARE_CERTIFICATE_ALREADY_ACTIVE/,
    );

    // Scenario 14-15: Second independent 10-share purchase (Rs.100) by same member2
    const app10 = await requestNidhiShares(makerActor, {
      memberId: member2.id,
      shareCount: 10,
      idempotencyKey: 'int-share-app-10',
    });
    assert.notEqual(app10.id, app15.id);
    const sub10Draft = shareSubscriptionDraft(app10, day);
    const sub10Dec = await authorizeIntent('allotShares', sub10Draft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, sub10Draft));
    const sub10Line = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: date, reference: sub10Draft.sourceRef, description: '10 shares receipt', debit: '0', credit: '100.00' },
    });
    await postNidhiShareSubscription(checkerActor, matrix, app10.id, day, sub10Dec.id, sub10Line.id);

    const resHash10 = createHash('sha256').update('board-res-10').digest('hex');
    const all10Draft = shareAllotmentDraft(app10, day, resHash10);
    const all10Dec = await authorizeIntent('allotShares', all10Draft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, all10Draft));
    const allot10 = await allotNidhiShares(checkerActor, matrix, app10.id, day, resHash10, all10Dec.id);
    const cert10 = await issueOrReprintNidhiShareCertificate(checkerActor, {
      allotmentId: allot10.id,
      serialNumber: 'CERT-INT-002',
      templateVersion: 'nidhi-v2-legal',
    });
    assert.equal(cert10.distinctiveFrom, 16);
    assert.equal(cert10.distinctiveTo, 25);

    // Scenario 16: Reconciled 25 shares / Rs.250 & lifecycle NOT skipped
    const sharesData = await getNidhiCustomerSharesData(checkerActor);
    assert.equal(sharesData.metricsSummary.allottedShares, 25);
    assert.equal(sharesData.metricsSummary.paidUpCapital, '250.00');
    assert.equal(sharesData.metricsSummary.activeCertificatesCount, 2);
    assert.equal(sharesData.metricsSummary.reconciledWithRegister, true);

    const lc = buildMemberLifecycle({
      stage: 'ADMITTED',
      minimumAdmissionShares: 0,
      hasAdmissionShareApp: false,
      shareFunded: false,
      shareAllotted: false,
      membershipApproved: true,
      netShareCount: 25,
      additionalShareAppsCount: 2,
      additionalAllottedShares: 25,
    });
    assert.equal(lc.shareBreakdown.admissionSharesRequired, 0);
    assert.equal(lc.shareBreakdown.additionalAllottedShares, 25);
    assert.equal(lc.shareBreakdown.totalQualifyingShares, 25);
    assert.equal(lc.steps.find((s) => s.key === 'shareAllotment')?.status, 'DONE');
  });

  // ---------------------------------------------------------------------------
  // SCENARIOS 18-19: Connected FD creation, approval, funding, certificate & GL check
  // ---------------------------------------------------------------------------
  await t.test('Scenarios 18-19: Connected Member 360 to FD opening, approval, funding & FD certificate', async () => {
    const depData = await getNidhiCustomerDepositsData(makerActor);
    const carriedMember = depData.approvedMembers.find((m) => m.id === member2.id);
    assert.ok(carriedMember);
    assert.equal(carriedMember.kycVerified, true);
    assert.equal(carriedMember.netShareCount, 25);
    assert.ok(carriedMember.verifiedNomineesCount >= 1);

    const fdQuote = await quoteNidhiDeposit(makerActor, 'int-fd', { openedOn: day, tenureMonths: 12, amount: '2000.00' });
    const fdAcc = await applyNidhiDepositAccount(makerActor, {
      memberId: member2.id,
      productCode: 'int-fd',
      openedOn: day,
      tenureMonths: 12,
      amount: '2000.00',
      quoteHash: fdQuote.quoteHash,
      evidenceHash: digest('INT-FD-APP-1'),
      requestKey: 'int-fd-open-1',
    });
    const openDec = await authorizeIntent('openDeposit', fdAcc.id, depositAccountAdmissionIntent(makerActor, fdAcc));
    await approveNidhiDepositAccount(checkerActor, fdAcc.id, openDec.id);

    const fundDraft = fixedDepositFundingDraft(fdAcc);
    const fundDec = await authorizeIntent('openDeposit', fundDraft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, fundDraft));
    const fundLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: date, reference: fundDraft.sourceRef, description: 'FD fund 2000', debit: '0', credit: '2000.00' },
    });
    await fundNidhiFixedDeposit(checkerActor, matrix, fdAcc.id, fundDec.id, fundLine.id);

    const fdCert = await issueOrReprintFdCertificate(makerActor, { accountId: fdAcc.id, mode: 'ISSUE' });
    assert.ok(fdCert.serialNumber);

    const gl = await prisma.journalLine.aggregate({
      where: { entry: { tenantId, appType } },
      _sum: { debit: true, credit: true },
    });
    assert.ok(gl._sum.debit?.gt(0));
    assert.equal(gl._sum.debit?.toFixed(2), gl._sum.credit?.toFixed(2));
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 20: Branch/tenant isolation + Guided Loan Entry draft before collateral
  // ---------------------------------------------------------------------------
  await t.test('Scenario 20: Branch isolation & guided secured loan entry', async () => {
    await assert.rejects(
      getNomineeWorkspace(otherBranchActor, member2.id),
      /NIDHI_BRANCH_SCOPE|NIDHI_MEMBER_NOT_FOUND|NIDHI_POLICY_AUTHORITY_DENIED|No NidhiMemberProfile found/,
    );
    await assert.rejects(
      getMemberWorkspace(otherBranchActor, member2.id),
      /NIDHI_BRANCH_SCOPE|NIDHI_MEMBER_NOT_FOUND|No NidhiMemberProfile found/,
    );

    const draftKey = `nidhi_loan_draft:${branchId}:ld-int-01`;
    await prisma.appSetting.create({
      data: {
        tenantId,
        key: draftKey,
        group: 'nidhi_loan_drafts',
        value: JSON.stringify({
          draftId: 'ld-int-01',
          loanCode: 'SLN-INT-01',
          customerId: cust2.id,
          memberNumber: member2.memberNumber,
          memberName: cust2.name,
          collateralClass: 'GOLD',
          requestedPrincipal: '2000.00',
          tenureMonths: 6,
          annualRatePct: 12,
          purpose: 'Working capital',
          status: 'DRAFT_ENTRY',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
      },
    });
    const ld = await getNidhiCustomerLendingData(makerActor);
    assert.equal(ld.loanDrafts.some((d) => d.draftId === 'ld-int-01' && d.status === 'DRAFT_ENTRY'), true);
  });
});
