import { createHash, randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import prisma from '../../../lib/db';
import { grantNidhiFinancialAuthority } from '../../../lib/nidhi/authority';
import { NIDHI_APP_TYPE, NIDHI_CUSTOMER_WORKSPACE_FLAG } from '../../../lib/nidhi/edition';
import { NIDHI_ONBOARDING_FLAG, NIDHI_ONBOARDING_POLICY_PREFIX } from '../../../lib/nidhi/membership/onboardingContract';
import {
  proposeWorkingDayCalendar,
  reviewApplicabilityRevision,
  reviewFinancialReserveRevision,
  reviewLegalIdentityRevision,
  reviewWorkingDayCalendar,
  saveLegalIdentityDraft,
  saveOrSubmitApplicabilityRevision,
  saveOrSubmitFinancialReserveRevision,
  submitLegalIdentityRevision,
} from '../../../lib/nidhi/phase1Setup';
import { deriveSecondPrecedingYearMonth } from '../../../lib/nidhi/phase1Calculators';
import { computeRule14ReferenceDate } from '../../../lib/nidhi/reports';
import type { NidhiPolicyActor } from '../../../lib/nidhi/policyStore';
import { proposeClauseRevision, publishRegulatoryBundle, reviewClauseRevision } from '../../../lib/nidhi/regulatory/bundleService';
import { STARTER_STATUTORY_CLAUSES } from '../../../lib/nidhi/regulatory/clauseCatalogue';
import { importRegulatorySourceArtifact, reviewRegulatorySourceArtifact } from '../../../lib/nidhi/regulatory/sourceLibrary';
import { seedPhase1MultiBranchBaseline } from './phase1TestSeed';

function sha(val: string) {
  return createHash('sha256').update(val).digest('hex');
}

export async function seedPhase2DocumentEvidence(actor: NidhiPolicyActor, subjectRef: string, suffix: string) {
  const bytes = Buffer.from(`%PDF-1.4\n% ${subjectRef}-${suffix}\n%%EOF\n`, 'utf8');
  return prisma.nidhiEncryptedEvidence.create({
    data: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      branchId: actor.branchId,
      category: 'DOCUMENT',
      subjectRef,
      revision: suffix,
      mimeType: 'application/pdf',
      sizeBytes: bytes.length,
      checksumSha256: sha(bytes.toString('utf8')),
      encryptedContent: bytes.toString('base64'),
      uploadedById: actor.userId,
    },
  });
}

export async function seedPhase2TenantWithCompletedPhase1(opts?: {
  prefix?: string;
  businessDate?: string;
  openingHoFd?: string;
  password?: string;
  sourceRegister?: Parameters<typeof seedPhase1MultiBranchBaseline>[0]['sourceRegister'];
}) {
  const prefix = opts?.prefix ?? 'ph2-db';
  const tenantId = `${prefix}-${Date.now().toString(36)}`;
  const appType = NIDHI_APP_TYPE;
  const businessDate = opts?.businessDate ?? '2026-12-15';
  const secPrevMonth = deriveSecondPrecedingYearMonth(businessDate);
  const lastWorkingDay = computeRule14ReferenceDate(businessDate);
  const password = opts?.password ?? 'Ph2Pass#2026';
  const pwHash = await hash(password, 8);

  process.env.DEPLOYMENT_EDITION = 'NIDHI_CORE';
  process.env.NIDHI_ENVIRONMENT = 'sandbox';
  process.env.NIDHI_TENANT_ID = tenantId;
  process.env.NIDHI_CUSTOMER_WORKSPACE = 'local_demo';
  process.env.NIDHI_ISOLATED_TEST_MODE = '1';

  // Ensure single active sandbox tenant constraint (`nidhiLedger.ts` SCOPE-1 invariant) across repeated runs
  await prisma.tenant.updateMany({
    where: { status: 'active', deletedAt: null },
    data: { status: 'inactive', deletedAt: new Date() },
  });
  await prisma.tenant.create({
    data: { id: tenantId, name: 'Navodaya Phase2 Nidhi Ltd', slug: tenantId, status: 'active' },
  });
  await prisma.appSetting.createMany({
    data: [
      { tenantId, key: NIDHI_CUSTOMER_WORKSPACE_FLAG, value: '1', group: 'features' },
      { tenantId, key: NIDHI_ONBOARDING_FLAG, value: '1', group: 'features' },
    ],
  });
  await prisma.tenantSubscription.create({
    data: { tenantId, status: 'active', plan: 'pro', premiumAccountingEnabled: true, enabledModules: '["microlending"]' },
  });

  const brHo = await prisma.branch.create({
    data: {
      id: `br-ho-${randomUUID().slice(0, 8)}`,
      tenantId,
      name: 'Chennai Head Office',
      code: 'HO',
      address: '12 Anna Salai, Guindy',
      state: 'Tamil Nadu',
      district: 'Chennai',
      pincode: '600032',
      isRegisteredOffice: true,
      operationalState: 'REGISTERED_OFFICE',
      status: 'active',
      enabledModules: JSON.stringify([appType]),
    },
  });
  const brMadurai = await prisma.branch.create({
    data: {
      id: `br-mdu-${randomUUID().slice(0, 8)}`,
      tenantId,
      name: 'Madurai Branch',
      code: 'MDU',
      address: 'KK Nagar, Madurai',
      state: 'Tamil Nadu',
      district: 'Madurai',
      pincode: '625020',
      isRegisteredOffice: false,
      operationalState: 'PLANNED',
      status: 'active',
      enabledModules: JSON.stringify([appType]),
    },
  });

  const maker = await prisma.user.create({
    data: { id: `u-mk-${randomUUID().slice(0, 8)}`, tenantId, appType, branchId: brHo.id, name: 'Phase2 Maker', username: `mk_${tenantId}`, email: `mk@${tenantId}.local`, phone: '9871001001', passwordHash: pwHash, role: 'superadmin', status: 'active' },
  });
  const checker = await prisma.user.create({
    data: { id: `u-ck-${randomUUID().slice(0, 8)}`, tenantId, appType, branchId: brHo.id, name: 'Phase2 Checker', username: `ck_${tenantId}`, email: `ck@${tenantId}.local`, phone: '9871001002', passwordHash: pwHash, role: 'superadmin', status: 'active' },
  });
  await prisma.branch.updateMany({ where: { tenantId }, data: { superadminId: checker.id } });
  const teller = await prisma.user.create({
    data: { id: `u-tl-${randomUUID().slice(0, 8)}`, tenantId, appType, branchId: brHo.id, name: 'Phase2 Teller', username: `tl_${tenantId}`, email: `tl@${tenantId}.local`, phone: '9871001003', passwordHash: pwHash, role: 'agent', status: 'active' },
  });
  const viewer = await prisma.user.create({
    data: { id: `u-vw-${randomUUID().slice(0, 8)}`, tenantId, appType, branchId: brHo.id, name: 'Phase2 Viewer', username: `vw_${tenantId}`, email: `vw@${tenantId}.local`, phone: '9871001004', passwordHash: pwHash, role: 'superadmin', status: 'active' },
  });

  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  await grantNidhiFinancialAuthority({ tenantId, appType, userId: checker.id, role: 'superadmin' }, { targetUserId: maker.id, authorityRole: 'maker', branchId: brHo.id, reason: 'ph2-ho' });
  await grantNidhiFinancialAuthority({ tenantId, appType, userId: checker.id, role: 'superadmin' }, { targetUserId: maker.id, authorityRole: 'maker', branchId: brMadurai.id, reason: 'ph2-mdu' });
  await grantNidhiFinancialAuthority({ tenantId, appType, userId: maker.id, role: 'superadmin' }, { targetUserId: checker.id, authorityRole: 'checker', branchId: brHo.id, reason: 'ph2-chk' });
  await grantNidhiFinancialAuthority({ tenantId, appType, userId: checker.id, role: 'superadmin' }, { targetUserId: teller.id, authorityRole: 'teller', branchId: brHo.id, reason: 'ph2-tl' });
  await prisma.appSetting.create({
    data: {
      tenantId,
      key: 'nidhi_demo_viewer_users',
      value: JSON.stringify([{ userId: viewer.id, expiresAt: null, grantedAt: new Date().toISOString(), grantedBy: checker.id }]),
      group: 'nidhi_authority',
    },
  });

  const makerActor: NidhiPolicyActor = { tenantId, appType, branchId: brHo.id, userId: maker.id, role: 'superadmin' };
  const makerMduActor: NidhiPolicyActor = { tenantId, appType, branchId: brMadurai.id, userId: maker.id, role: 'superadmin' };
  const checkerActor: NidhiPolicyActor = { tenantId, appType, branchId: brHo.id, userId: checker.id, role: 'superadmin' };
  const tellerActor: NidhiPolicyActor = { tenantId, appType, branchId: brHo.id, userId: teller.id, role: 'agent' };
  const viewerActor: NidhiPolicyActor = { tenantId, appType, branchId: brHo.id, userId: viewer.id, role: 'superadmin' };

  const baseline = await seedPhase1MultiBranchBaseline({
    tenantId,
    brHoId: brHo.id,
    brSecondId: brMadurai.id,
    makerId: maker.id,
    checkerId: checker.id,
    businessDate,
    lastWorkingDay,
    sourceRegister: opts?.sourceRegister,
    openingHoFd: opts?.openingHoFd,
  });

  // Normalize seeded baseline members to canonical approved/verified status for strict WP29 share/deposit workflows
  await prisma.customer.updateMany({ where: { tenantId }, data: { kycStatus: 'verified', kycVerifiedAt: new Date(), kycVerifiedById: checker.id } });
  await prisma.nidhiMemberProfile.updateMany({ where: { tenantId }, data: { membershipStatus: 'approved' } });

  await prisma.appSetting.upsert({
    where: { tenantId_key: { tenantId, key: `${NIDHI_ONBOARDING_POLICY_PREFIX}${baseline.activePol.id}` } },
    create: {
      tenantId,
      key: `${NIDHI_ONBOARDING_POLICY_PREFIX}${baseline.activePol.id}`,
      value: JSON.stringify({
        requireAddress: true,
        requireEmail: false,
        requireIntroducer: false,
        allowNominationDeferral: true,
        nomineeAdultAge: 18,
        memberNumberPrefix: 'MEM-',
        documents: [
          { key: 'identity', types: ['PAN'], required: true },
          { key: 'address', types: ['ADDRESS_PROOF'], required: true },
        ],
      }),
      group: 'nidhi_onboarding',
    },
    update: {},
  });

  // Complete Phase 1 setup on this tenant so Phase 2 readiness has Phase 1 PASS
  const evInc = await seedPhase2DocumentEvidence(makerActor, 'ph1-inc', 'v1');
  const evMoa = await seedPhase2DocumentEvidence(makerActor, 'ph1-moa', 'v1');
  const evOff = await seedPhase2DocumentEvidence(makerActor, 'ph1-off', 'v1');
  const evBrd = await seedPhase2DocumentEvidence(makerActor, 'ph1-brd', 'v1');
  const legalDraft = await saveLegalIdentityDraft(makerActor, {
    legalName: 'Navodaya Phase2 Nidhi Ltd',
    registrationType: 'CIN',
    registrationNumber: `U65990TN2017PLC${Math.floor(100000 + Math.random() * 899999)}`,
    incorporationDate: '2017-06-15',
    registeredAddress: '12 Anna Salai, Guindy',
    registeredState: 'Tamil Nadu',
    registeredDistrict: 'Chennai',
    registeredPin: '600032',
    fiscalYearStartMonth: 4,
    timezone: 'Asia/Kolkata',
    supportEmail: 'ops@navodaya.sandbox',
    supportPhone: '+91-44-22334455',
    directors: [{ fullName: 'Sundar Rajan', role: 'MANAGING_DIRECTOR', dinOrRef: 'DIN00112233', appointedOn: '2017-06-15' }],
    evidenceLinks: [
      { purpose: 'INCORPORATION_CERTIFICATE', label: 'COI PDF', artifactId: evInc.id },
      { purpose: 'MOA_AOA', label: 'MOA PDF', artifactId: evMoa.id },
      { purpose: 'REGISTERED_OFFICE', label: 'Office PDF', artifactId: evOff.id },
      { purpose: 'BOARD_AUTHORITY', label: 'Board PDF', artifactId: evBrd.id },
    ],
    effectiveFrom: businessDate,
  });
  const subLegal = await submitLegalIdentityRevision(makerActor, legalDraft.id, businessDate);
  const apprLegal = await reviewLegalIdentityRevision(checkerActor, {
    revisionId: subLegal.submitted.id,
    expectedRevisionNumber: subLegal.submitted.revisionNumber,
    action: 'APPROVE',
    notes: 'Phase 1 Legal Identity verified.',
  });

  const pdf = Buffer.from('%PDF-1.4\n% Nidhi Rules 2014 Official Gazette\n%%EOF\n', 'utf8');
  const art = await importRegulatorySourceArtifact(makerActor, {
    sourceCode: 'SRC-PH1-2014',
    title: 'Nidhi Rules, 2014',
    issuer: 'Ministry of Corporate Affairs',
    notificationNumber: 'G.S.R. 258(E)',
    language: 'en',
    sourceClass: 'PRINCIPAL_RULES',
    notificationDate: '2014-03-31',
    commencementDate: '2014-04-01',
    originalUrl: 'https://thc.nic.in/Central%20Governmental%20Rules/Nidhi%20Rules%2C2014.pdf',
    finalUrl: 'https://thc.nic.in/Central%20Governmental%20Rules/Nidhi%20Rules%2C2014.pdf',
    httpStatus: 200,
    contentType: 'application/pdf',
    contentBase64: pdf.toString('base64'),
    pageCount: 1,
    verifiedPages: [{ page: 1, label: 'Rule 1', excerpt: 'Short title and commencement' }],
  });
  // Grant delegatedSourceApproval on the sandbox checker for simulation source review (P1-R01).
  const grantsRow = await prisma.appSetting.findUnique({
    where: { tenantId_key: { tenantId: checkerActor.tenantId, key: 'nidhi_authority_grants' } },
  });
  if (grantsRow?.value) {
    const parsedGrants = JSON.parse(grantsRow.value) as Array<Record<string, unknown>>;
    for (const g of parsedGrants) {
      if (g.userId === checkerActor.userId && g.role === 'checker') {
        g.delegatedSourceApproval = true;
      }
    }
    await prisma.appSetting.update({
      where: { tenantId_key: { tenantId: checkerActor.tenantId, key: 'nidhi_authority_grants' } },
      data: { value: JSON.stringify(parsedGrants) },
    });
  }
  await reviewRegulatorySourceArtifact(checkerActor, { artifactId: art.id, reviewState: 'SIMULATION_REVIEWED', reviewerRole: 'COMPLIANCE_CHECKER', reviewNotes: 'Verified' });
  const clauseRevIds: string[] = [];
  for (const spec of STARTER_STATUTORY_CLAUSES) {
    const rev = await proposeClauseRevision(makerActor, {
      clauseCode: spec.clauseCode,
      legacyGroup: spec.legacyGroup,
      controlClass: spec.controlClass,
      executionMode: spec.executionMode,
      citation: spec.citation,
      title: spec.title,
      paraphrase: spec.paraphrase,
      sourceArtifactId: art.id,
      sourceCode: 'SRC-PH1-2014',
      sourcePage: '1',
      effectiveFrom: '2014-04-01',
      applicableCohorts: spec.applicableCohorts,
      commands: spec.commands,
      handlerKey: spec.handlerKey,
      handlerVersion: spec.handlerVersion,
      parameters: spec.parameters,
      evidenceContract: spec.evidenceContract,
    });
    await reviewClauseRevision(checkerActor, { clauseRevisionId: rev.id, reviewStatus: 'SIMULATION_REVIEWED' });
    clauseRevIds.push(rev.id);
  }
  await publishRegulatoryBundle(checkerActor, { bundleCode: 'BUNDLE-PH2-BASE', title: 'Phase2 Bundle', legalRegime: 'NIDHI_RULES_2014', effectiveFrom: '2014-04-01', clauseRevisionIds: clauseRevIds, publishMode: 'PUBLISHED_SANDBOX' });

  const evApp = await seedPhase2DocumentEvidence(makerActor, 'ph1-app', 'v1');
  const appSub = await saveOrSubmitApplicabilityRevision(makerActor, {
    submit: true,
    legalIdentityRevId: apprLegal.id,
    legalName: 'Navodaya Phase2 Nidhi Ltd',
    incorporationDate: '2017-06-15',
    declarationStatus: 'DECLARED',
    gazetteReference: 'G.S.R. 258(E)',
    gazetteDate: '2018-04-01',
    ndh4FilingRef: 'SRN-NDH4-2018-001',
    ndh4FiledAt: '2018-03-01',
    commencementFilingRef: 'NDH-1-2018',
    commencementStatus: 'YES',
    fitAndProperStatus: 'YES',
    threeProfitYearsStatus: 'YES',
    operatingStatus: 'SANDBOX_ACTIVE',
    registeredState: 'Tamil Nadu',
    registeredDistrict: 'Chennai',
    externalDepositRateCapPct: '12.50',
    externalRateSourceRef: 'RBI-NBFC-RATE-2026',
    externalRateEffectiveFrom: '2026-01-01',
    externalRateEffectiveTo: '2027-03-31',
    highestOfferedDepositRatePct: '8.50',
    savingsBenchmarkRatePct: '3.50',
    auditedPaidUpCapital: '1200000.00',
    auditedFreeReserves: '1000000.00',
    accumulatedLosses: '100000.00',
    intangibleAssets: '100000.00',
    auditedDepositTotal: '5000000.00',
    auditedStatementDate: '2026-03-31',
    evidenceArtifactIds: [evApp.id],
    effectiveFrom: '2026-04-01',
    effectiveTo: '2027-03-31',
  });
  await reviewApplicabilityRevision(checkerActor, { profileId: appSub.id, expectedRevision: appSub.revision, action: 'APPROVE', notes: 'Approved Phase 1 Applicability.' });

  const calProp = await proposeWorkingDayCalendar(makerActor, {
    yearMonth: secPrevMonth,
    lastWorkingDay,
    workingDays: [lastWorkingDay],
    rationale: 'Rule 14 month-end working day schedule',
    effectiveFrom: '2026-04-01',
    effectiveTo: '2027-03-31',
  });
  await reviewWorkingDayCalendar(checkerActor, { calendarId: calProp.id, action: 'APPROVE', notes: 'Approved working day calendar.' });

  const evCa = await seedPhase2DocumentEvidence(makerActor, 'ph1-ca', 'v1');
  const evFdr = await seedPhase2DocumentEvidence(makerActor, 'ph1-fdr', 'v1');
  const statPass = await saveOrSubmitFinancialReserveRevision(makerActor, {
    submit: true,
    asOfDate: businessDate,
    effectiveFrom: '2026-04-01',
    effectiveTo: '2027-03-31',
    statementPeriodFrom: '2025-04-01',
    statementPeriodTo: '2026-03-31',
    auditedHistoryStatus: 'AUDITED_AVAILABLE',
    paidUpEquityShareCapital: '1200000.00',
    auditedFreeReserves: '1000000.00',
    accumulatedLosses: '100000.00',
    intangibleAssets: '100000.00',
    excludedCapital: '0.00',
    auditedDepositTotal: '5000000.00',
    npaStatus: 'KNOWN',
    npaGrossAmount: '0.00',
    npaProvisionHeld: '0.00',
    sourceDocumentRef: 'CA-UDIN-2026-001',
    caReviewerId: 'CA-MNO-4455',
    csReviewerId: 'CS-7788',
    evidenceArtifactId: evCa.id,
    professionalReviewStatus: 'UNVERIFIED_SYNTHETIC',
    approvedReserveReferenceDate: lastWorkingDay,
    reserveInvestments: [
      {
        institutionName: 'State Bank of India',
        instrumentType: 'FD_SCHEDULED_BANK',
        instrumentRef: 'SBI-FDR-600K',
        ownerEntityName: 'Navodaya Phase2 Nidhi Ltd',
        principalAmount: '600000.00',
        valuationDate: lastWorkingDay,
        maturityDate: '2027-10-30',
        encumbranceStatus: 'UNENCUMBERED',
        evidenceArtifactId: evFdr.id,
      },
    ],
  });
  await reviewFinancialReserveRevision(checkerActor, { statutoryInputId: statPass.id, action: 'APPROVE', notes: 'Approved surplus Rule 14 reserve.' });

  return {
    tenantId,
    businessDate,
    password,
    brHo,
    brMadurai,
    maker,
    checker,
    teller,
    viewer,
    makerActor,
    makerMduActor,
    checkerActor,
    tellerActor,
    viewerActor,
    baseline,
  };
}
