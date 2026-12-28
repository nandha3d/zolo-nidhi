import { exerciseMembershipJourney } from './nidhiMembershipJourney';
import { NIDHI_ONBOARDING_FLAG, NIDHI_ONBOARDING_POLICY_PREFIX } from '@/lib/nidhi/membership/onboardingContract';
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
import { chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { hash } from 'bcryptjs';
import prisma from '../../lib/db';
import { formatBusinessDate } from '../../lib/businessTime';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import { nidhiPostingIntentRef } from '../../lib/accounting/nidhiLedger';
import {
  allotNidhiShares,
  approveAuthorizedCapitalCeiling,
  proposeAuthorizedCapitalCeiling,
  postNidhiShareSubscription,
  requestNidhiShares,
  shareAllotmentDraft,
  shareSubscriptionDraft,
} from '../../lib/nidhi/membership/shares';
import { recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import { getDictionarySync } from '../../lib/i18n';
import {
  getNidhiEdition,
  NIDHI_CUSTOMER_ACCOUNTING_PATH,
  NIDHI_CUSTOMER_APP_PATH,
  NIDHI_CUSTOMER_APPROVALS_PATH,
  NIDHI_CUSTOMER_COLLECTIONS_PATH,
  NIDHI_CUSTOMER_COMPANY_PATH,
  NIDHI_CUSTOMER_COMPLIANCE_PATH,
  NIDHI_CUSTOMER_DEPOSITS_API_PATH,
  NIDHI_CUSTOMER_PHASE3_API_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_CUSTOMER_MEMBERS_PATH, NIDHI_CUSTOMER_MEMBERS_API_PATH,
  NIDHI_CUSTOMER_SHARES_PATH,
  NIDHI_CUSTOMER_TELLER_PATH,
  NIDHI_CUSTOMER_WORKFLOWS_API_PATH,
  NIDHI_CUSTOMER_WORKSPACE_FLAG,
} from '../../lib/nidhi/edition';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import { buildVerifiedSourceRegister } from '../../lib/nidhi/regulatorySourceCatalogue';
import { computeSyntheticFixtureDigest, repairNidhiSyntheticFixtures } from '../../lib/nidhi/syntheticFixtureRepair';
import { approveCompanyApplicabilityProfile, proposeCompanyApplicabilityProfile } from '../../lib/nidhi/regulatory/bundleService';
import { computeRule14ReferenceDate } from '../../lib/nidhi/reports';

const SCREENSHOT_DIR = process.env.NIDHI_WP28_SCREENSHOT_DIR || join(
  process.cwd(),
  'docs',
  'nidhicore-complete-release',
  'evidence',
  'screenshots',
  process.env.NIDHI_ONBOARDING_E2E === '1' ? 'membership-onboarding' : 'wp28-corrective',
);

const TINYPNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNJwAAAAASUVORK5CYII=',
  'base64',
);

function waitForDepositCommand(page: Page, command: string) {
  // Match the request as it starts. Chromium can discard POST data after a router refresh.
  return page.waitForRequest((candidate) =>
    new URL(candidate.url()).pathname === NIDHI_CUSTOMER_DEPOSITS_API_PATH &&
    candidate.method() === 'POST' && candidate.postDataJSON()?.command === command,
  );
}

async function gotoStable(page: Page, url: string) {
  try {
    return await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const transientNavigation = (err instanceof Error && err.name === 'TimeoutError') ||
      /ERR_ABORTED|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED/.test(msg);
    if (!transientNavigation) throw err;
    // Read-only page navigation may be interrupted by the development server.
    // Retry once, keeping every downstream business and status assertion.
    await new Promise((r) => setTimeout(r, 500));
    return await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  }
}

async function waitForServer(url: string, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // Wait for boot
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function manageBrowserServer(proc: ChildProcess, distDir: string) {
  const closed = proc.exitCode !== null || proc.signalCode !== null
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        proc.once('exit', () => resolve());
        proc.once('close', () => resolve());
      });
  let stop: Promise<void> | undefined;
  return () => (stop ??= (async () => {
    if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
      if (process.platform === 'win32') {
        try {
          await promisify(execFile)('taskkill.exe', ['/pid', String(proc.pid), '/t', '/f'], { timeout: 10_000 });
        } catch (error) {
          if (proc.exitCode === null && proc.signalCode === null) throw error;
        }
      } else {
        proc.kill('SIGTERM');
      }
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([closed, new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Next.js server did not close within 20 seconds')), 20_000);
        timeout.unref();
      })]);
    } finally {
      clearTimeout(timeout);
    }
    await rm(distDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  })());
}

test('WP28 Corrective Business-First Browser, Concurrency, Security & Fixture Repair Suite', async (t) => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const port = Number(process.env.NIDHI_WP28_E2E_PORT ?? '3117');
  const origin = `http://127.0.0.1:${port}`;
  process.env.DEPLOYMENT_EDITION = 'NIDHI_CORE';
  process.env.NIDHI_ENVIRONMENT = 'sandbox';
  process.env.NIDHI_TENANT_ID = 'synthetic-wp28-ci';
  process.env.NIDHI_ORIGIN = origin;
  process.env.AUTH_URL = origin;
  process.env.NEXTAUTH_URL = origin;
  process.env.NIDHI_POLICY_MAKER_ID = 'wp28-maker-user';
  process.env.NIDHI_POLICY_CHECKER_ID = 'wp28-checker-1';
  process.env.NIDHI_CUSTOMER_WORKSPACE = 'local_demo';
  process.env.NIDHI_ISOLATED_TEST_MODE = '1';

  const edition = getNidhiEdition();
  assert.ok(edition);
  const tenantId = edition.tenantId;
  const appType = 'microlending';
  const day = formatBusinessDate(new Date());
  const date = new Date(`${day}T00:00:00.000Z`);
  const passwordPlain = 'NidhiWp28Pass#2026';
  const passwordHash = await hash(passwordPlain, 10);

  await prisma.rateLimit.deleteMany({});
  await prisma.tenant.upsert({
    where: { id: tenantId },
    update: { status: 'active', deletedAt: null },
    create: { id: tenantId, slug: tenantId, name: 'Nidhi WP28 Corrective Test', status: 'active' },
  });
  await prisma.appSetting.upsert({
    where: { tenantId_key: { tenantId, key: NIDHI_CUSTOMER_WORKSPACE_FLAG } },
    create: { tenantId, key: NIDHI_CUSTOMER_WORKSPACE_FLAG, value: '1', group: 'features' },
    update: { value: '1' },
  });
  await prisma.tenantSubscription.upsert({
    where: { tenantId },
    update: { status: 'active', plan: 'pro', premiumAccountingEnabled: true, enabledModules: '["microlending"]' },
    create: { tenantId, status: 'active', plan: 'pro', premiumAccountingEnabled: true, enabledModules: '["microlending"]' },
  });

  const checker1 = await prisma.user.upsert({
    where: { id: 'wp28-checker-1' },
    update: { tenantId, appType, role: 'superadmin', status: 'active', deletedAt: null, passwordHash },
    create: {
      id: 'wp28-checker-1', tenantId, appType, name: 'WP28 Checker One', email: 'checker1@wp28.local',
      phone: '9000010002', username: 'wp28_checker1', passwordHash, role: 'superadmin', status: 'active',
    },
  });
  const checker2 = await prisma.user.upsert({
    where: { id: 'wp28-checker-2' },
    update: { tenantId, appType, role: 'superadmin', status: 'active', deletedAt: null, passwordHash },
    create: {
      id: 'wp28-checker-2', tenantId, appType, name: 'WP28 Checker Two', email: 'checker2@wp28.local',
      phone: '9000010003', username: 'wp28_checker2', passwordHash, role: 'superadmin', status: 'active',
    },
  });
  const branch = await prisma.branch.upsert({
    where: { id: 'wp28-branch-ho' },
    update: { tenantId, status: 'active', deletedAt: null, enabledModules: 'microlending', superadminId: checker1.id },
    create: {
      id: 'wp28-branch-ho', tenantId, name: 'WP28 Head Office', code: 'WP28HO', status: 'active',
      enabledModules: 'microlending', superadminId: checker1.id,
    },
  });
  const otherBranch = await prisma.branch.upsert({
    where: { id: 'wp28-branch-south' },
    update: { tenantId, status: 'active', deletedAt: null, enabledModules: 'microlending', superadminId: checker1.id },
    create: {
      id: 'wp28-branch-south', tenantId, name: 'WP28 South Branch', code: 'WP28S', status: 'active',
      enabledModules: 'microlending', superadminId: checker1.id,
    },
  });
  await prisma.user.updateMany({
    where: { id: { in: [checker1.id, checker2.id] } },
    data: { branchId: branch.id },
  });
  const maker = await prisma.user.upsert({
    where: { id: 'wp28-maker-user' },
    update: { tenantId, appType, branchId: branch.id, role: 'admin', status: 'active', deletedAt: null, passwordHash },
    create: {
      id: 'wp28-maker-user', tenantId, appType, branchId: branch.id, name: 'WP28 Maker', email: 'maker@wp28.local',
      phone: '9000010001', username: 'wp28_maker', passwordHash, role: 'admin', status: 'active',
    },
  });
  await prisma.user.upsert({
    where: { id: 'wp28-viewer-user' },
    update: { tenantId, appType, branchId: branch.id, role: 'agent', status: 'active', deletedAt: null, passwordHash },
    create: {
      id: 'wp28-viewer-user', tenantId, appType, branchId: branch.id, name: 'WP28 Viewer', email: 'viewer@wp28.local',
      phone: '9000010004', username: 'wp28_viewer', passwordHash, role: 'agent', status: 'active',
    },
  });

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType));
  await grantNidhiFinancialAuthority(
    { tenantId, appType, role: 'superadmin', userId: checker1.id },
    { targetUserId: maker.id, authorityRole: 'maker', branchId: branch.id, reason: 'WP28 maker' },
  );
  await grantNidhiFinancialAuthority(
    { tenantId, appType, role: 'superadmin', userId: checker1.id },
    { targetUserId: maker.id, authorityRole: 'teller', branchId: branch.id, reason: 'WP28 maker teller' },
  );
  await grantNidhiFinancialAuthority(
    { tenantId, appType, role: 'superadmin', userId: checker2.id },
    { targetUserId: checker1.id, authorityRole: 'checker', branchId: branch.id, reason: 'WP28 checker 1' },
  );
  await grantNidhiFinancialAuthority(
    { tenantId, appType, role: 'superadmin', userId: checker2.id },
    { targetUserId: checker1.id, authorityRole: 'teller', branchId: branch.id, reason: 'WP28 checker 1 teller' },
  );
  await grantNidhiFinancialAuthority(
    { tenantId, appType, role: 'superadmin', userId: checker1.id },
    { targetUserId: checker2.id, authorityRole: 'checker', branchId: branch.id, reason: 'WP28 checker 2' },
  );

  // WP28-COR-07: Legacy synthetic fixture repair + strict preservation of approved historical records
  const brokenUnapprovedDraft = await prisma.nidhiPolicyVersion.create({
    data: {
      tenantId, appType, versionCode: 'DEMO-POL-DRAFT-LEGACY', legalEntityRef: 'navodaya-synthetic-nidhi', legalRegime: 'NIDHI_RULES_2014',
      sourceRegister: [{ ruleId: 'N01', url: 'https://www.mca.gov.in/nidhi-rules-2014', section: 'Old broken' }],
      evidenceHash: 'e'.repeat(64),
      appliesFrom: new Date('2026-06-01T00:00:00.000Z'), appliesUntil: new Date('2027-12-31T23:59:59.000Z'),
      makerId: maker.id, makerBranchId: branch.id,
    },
  });
  const historicalApprovedHash = computeSyntheticFixtureDigest('HIST-PROD-POL', { preserved: true });
  const preservedPolicy = await prisma.nidhiPolicyVersion.create({
    data: {
      tenantId, appType, versionCode: 'HIST-AUDITED-V1', legalEntityRef: 'audited-entity-ref', legalRegime: 'NIDHI_RULES_2014',
      sourceRegister: [{ ruleId: 'N01', url: 'https://www.mca.gov.in/nidhi-rules-2014', section: 'Historical immutable' }],
      evidenceHash: historicalApprovedHash,
      appliesFrom: new Date('2023-01-01T00:00:00.000Z'), appliesUntil: new Date('2023-12-31T23:59:59.000Z'),
      makerId: maker.id, makerBranchId: branch.id,
      approval: { create: { checkerId: checker1.id, checkerBranchId: branch.id, signedEvidenceHash: historicalApprovedHash, approvedAt: new Date('2023-01-02T00:00:00.000Z') } },
    },
  });
  const synthStat = await prisma.nidhiStatutoryInput.create({
    data: {
      tenantId, appType, asOfDate: date, effectiveFrom: new Date('2026-01-01T00:00:00.000Z'), effectiveTo: new Date('2027-12-31T23:59:59.000Z'),
      paidUpEquityShareCapital: '2500000.00', netOwnedFunds: '4500000.00', eligibleUnencumberedReserve: '500000.00',
      approvedReserveReferenceDate: date, npaGrossAmount: '0.00', npaProvisionHeld: '0.00',
      evidenceHash: 'f'.repeat(64), sourceDocumentRef: 'SYNTH-CA-WP28-LEGACY',
      caReviewerId: 'SYNTH-CA', csReviewerId: 'SYNTH-CS', makerId: maker.id,
    },
  });

  const dryRun = await repairNidhiSyntheticFixtures({ prisma, apply: false, tenantId });
  assert.ok(dryRun.repaired >= 2, 'Dry run must detect legacy synthetic repairs');
  assert.equal(dryRun.skippedApprovedHistorical >= 1, true);
  assert.equal((await prisma.nidhiPolicyVersion.findUniqueOrThrow({ where: { id: brokenUnapprovedDraft.id } })).evidenceHash, 'e'.repeat(64));

  const appliedFirst = await repairNidhiSyntheticFixtures({
    prisma,
    apply: true,
    tenantId,
    approvalRef: 'WP28-TEST-APPR',
    backupRef: 'WP28-TEST-BKUP',
    actorId: checker1.id,
  });
  assert.ok(appliedFirst.repaired >= 2);
  // Append-only policy table row remains preserved; non-destructive annotation recorded cleanly
  const unchangedPolicy = await prisma.nidhiPolicyVersion.findUniqueOrThrow({ where: { id: brokenUnapprovedDraft.id } });
  assert.equal(unchangedPolicy.evidenceHash, 'e'.repeat(64));
  assert.equal((await prisma.nidhiPolicyVersion.findUniqueOrThrow({ where: { id: preservedPolicy.id } })).evidenceHash, historicalApprovedHash);
  assert.notEqual((await prisma.nidhiStatutoryInput.findUniqueOrThrow({ where: { id: synthStat.id } })).evidenceHash, 'f'.repeat(64));

  const appliedSecond = await repairNidhiSyntheticFixtures({
    prisma,
    apply: true,
    tenantId,
    approvalRef: 'WP28-TEST-APPR',
    backupRef: 'WP28-TEST-BKUP',
    actorId: checker1.id,
  });
  assert.equal(appliedSecond.repaired, 0, 'Synthetic fixture repair must be strictly idempotent');
  assert.equal(appliedSecond.skippedApprovedHistorical >= 1, true);

  const rule14RefDay = computeRule14ReferenceDate(day);
  const wp28Prof = await proposeCompanyApplicabilityProfile(
    { tenantId, appType, branchId: branch.id, userId: maker.id, role: 'admin' },
    {
      legalName: 'Navodaya WP28 Corrective Synthetic Nidhi Ltd',
      incorporationDate: '2017-06-15',
      declarationStatus: 'DECLARED',
      gazetteReference: 'G.S.R. 258(E) WP28-DEMO',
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
    },
  );
  await approveCompanyApplicabilityProfile(
    { tenantId, appType, branchId: branch.id, userId: checker1.id, role: 'superadmin' },
    wp28Prof.id,
  );

  // Seed active policy, share terms, deposit limits & FD product + verified customer + legacy unknown actor workflow
  const activePolicy = await prisma.nidhiPolicyVersion.create({
    data: {
      tenantId, appType, versionCode: 'WP28-POL-ACTIVE', legalEntityRef: 'navodaya-synthetic-nidhi', legalRegime: 'NIDHI_RULES_2014',
      sourceRegister: buildVerifiedSourceRegister('Nidhi Rules 2014'),
      evidenceHash: computeSyntheticFixtureDigest('WP28-POL-ACTIVE', { active: true }),
      appliesFrom: new Date(Date.now() - 86_400_000), appliesUntil: new Date(Date.now() + 365 * 86_400_000),
      makerId: maker.id, makerBranchId: branch.id,
      approval: {
        create: {
          checkerId: checker1.id, checkerBranchId: branch.id,
          signedEvidenceHash: computeSyntheticFixtureDigest('WP28-POL-ACTIVE-APP', { ok: true }),
          approvedAt: new Date(Date.now() - 3_600_000),
        },
      },
    },
  });
  await prisma.nidhiPolicyVersion.create({
    data: {
      tenantId, appType, versionCode: 'WP28-POL-PENDING-DRAWER', legalEntityRef: 'navodaya-synthetic-nidhi', legalRegime: 'NIDHI_RULES_2014',
      sourceRegister: buildVerifiedSourceRegister('Nidhi Rules 2014'),
      evidenceHash: computeSyntheticFixtureDigest('WP28-POL-PENDING', { pending: true }),
      appliesFrom: new Date(Date.now() + 86_400_000), appliesUntil: new Date(Date.now() + 400 * 86_400_000),
      makerId: maker.id, makerBranchId: branch.id,
    },
  });
  await prisma.nidhiShareTerms.create({
    data: {
      tenantId, appType, branchId: branch.id, policyVersionId: activePolicy.id,
      nominalValue: '10.00', minimumFdShares: 10, minimumRdShares: 10, minimumAge: 18,
      evidenceHash: computeSyntheticFixtureDigest('WP28-SHARE-TERMS', { v: 1 }),
      makerId: maker.id, checkerId: checker1.id, approvedAt: new Date(Date.now() - 3_600_000),
    },
  });
  const depLimits = await prisma.nidhiDepositLimits.create({
    data: {
      tenantId, appType, branchId: branch.id, policyVersionId: activePolicy.id,
      minimumFdMonths: 6, minimumRdMonths: 12, maximumMonths: 60, maximumRate: '12.50', maximumDepositLiability: '10000000.00',
      evidenceHash: computeSyntheticFixtureDigest('WP28-DEP-LIMITS', { v: 1 }),
      makerId: maker.id, checkerId: checker1.id, approvedAt: new Date(Date.now() - 3_600_000),
    },
  });
  const fdProd = await prisma.nidhiDepositProduct.create({
    data: { tenantId, appType, branchId: branch.id, code: 'wp28-fd', kind: 'FD' },
  });
  await prisma.nidhiDepositProductVersion.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      productId: fdProd.id,
      limitsId: depLimits.id,
      versionCode: 'v1',
      effectiveFrom: new Date(Date.now() - 86_400_000),
      effectiveTo: new Date('2099-12-31T00:00:00.000Z'),
      evidenceHash: computeSyntheticFixtureDigest('WP28-FD-V1', { code: 'wp28-fd' }),
      makerId: maker.id,
      checkerId: checker1.id,
      approvedAt: new Date(Date.now() - 3_600_000),
      terms: {
        currency: 'INR', minimumMonths: 6, maximumMonths: 60, minimumAmount: '1000.00', maximumAmount: '500000.00',
        rateBands: [{ minMonths: 6, maxMonths: 60, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '8.500000' }],
        calculation: 'SIMPLE_ACTUAL_365', rounding: 'HALF_UP', contributionFrequency: 'LUMP_SUM',
        firstContribution: 'OPENING', payoutFrequency: 'MATURITY', monthEnd: 'CLAMP',
        calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
        partialContributions: false, earlyContributions: false, lateContributions: false,
        closurePolicyRef: 'cls-1', taxPolicyRef: 'tax-1', disclosureVersionRef: 'disc-1',
      },
    },
  });
  await prisma.nidhiStatutoryInput.create({
    data: {
      tenantId, appType, asOfDate: date, effectiveFrom: new Date('2026-01-01T00:00:00.000Z'), effectiveTo: new Date('2027-12-31T23:59:59.000Z'),
      paidUpEquityShareCapital: '2500000.00', netOwnedFunds: '4500000.00', eligibleUnencumberedReserve: '500000.00',
      approvedReserveReferenceDate: date, npaGrossAmount: '0.00', npaProvisionHeld: '0.00',
      evidenceHash: computeSyntheticFixtureDigest('WP28-STAT-APPROVED', { nof: '4500000.00' }), sourceDocumentRef: 'WP28-CA-CERT-APPROVED',
      caReviewerId: 'CA-WP28-001', csReviewerId: 'CS-WP28-001', makerId: maker.id, checkerId: checker1.id, approvedAt: new Date(Date.now() - 3_600_000),
    },
  });
  const customer = await prisma.customer.create({
    data: {
      id: 'wp28-cust-01', tenantId, appType, branchId: branch.id, customerCode: 'WP28-C01',
      name: 'WP28 Member Alpha', pan: 'TESTP0028X', phone: '9000020001', kycStatus: 'verified', kycVerifiedAt: new Date(),
      kycVerifiedById: checker1.id, status: 'active',
    },
  });
  const member = await prisma.nidhiMemberProfile.create({
    data: {
      id: 'wp28-mem-01', tenantId, appType, branchId: branch.id, customerId: customer.id,
      memberNumber: 'WP28-M001', membershipStatus: 'approved', dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
      evidenceHash: computeSyntheticFixtureDigest('WP28-MEM-001', { ok: true }), joinedAt: date,
      makerId: maker.id, checkerId: checker1.id,
    },
  });
  await prisma.nidhiMemberNominee.create({
    data: {
      tenantId, appType, branchId: branch.id, memberProfileId: member.id,
      revision: 'wp28-nom-v1', nomineeNumber: 1, relationship: 'spouse', sharePct: '100.00',
      nomineeRef: 'WP28-NOM-1', effectiveFrom: date,
      evidenceHash: computeSyntheticFixtureDigest('WP28-NOM-1', { memberId: member.id }),
      makerId: maker.id, checkerId: checker1.id, verifiedAt: new Date(Date.now() - 3_600_000),
    },
  });
  const bankCoa = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
  const bankAcc = await prisma.bankAccount.create({
    data: {
      tenantId, appType, branchId: branch.id, name: 'WP28 Treasury Bank', bankName: 'Synthetic Bank',
      accountNo: '991100220011', ledgerAccountId: bankCoa.id, openingBalance: '500000.00', openingAsOf: date,
    },
  });
  const stmt = await prisma.bankStatement.create({
    data: {
      bankAccountId: bankAcc.id, fileName: 'wp28-synthetic.csv', fileFormat: 'csv',
      statementFrom: date, statementTo: date,
      openingBalance: '500000.00', closingBalance: '510200.00', fileHash: computeSyntheticFixtureDigest('WP28-STMT', { ok: true }),
      status: 'imported', importedById: maker.id,
    },
  });
  await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id, postingDate: date,
      reference: 'UTR-WP28-FD-10000', description: 'FD funding', debit: '0.00', credit: '10000.00', status: 'unmatched',
    },
  });

  // Seed 20 allotted shares for member so minimumFdShares (10) passes in real domain validation
  const makerActor = { tenantId, appType, branchId: branch.id, userId: maker.id, role: 'admin' };
  const checkerActor = { tenantId, appType, branchId: branch.id, userId: checker1.id, role: 'superadmin' };
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;
  const cap = await proposeAuthorizedCapitalCeiling(makerActor, {
    authorizedShares: 100000, nominalValue: '10.00', effectiveFrom: day,
    evidenceHash: computeSyntheticFixtureDigest('WP28-CAPITAL', { label: 'DEMO / NOT FOR FINANCIAL USE' }),
    reason: 'Synthetic authorized capital fixture for browser validation',
  });
  await approveAuthorizedCapitalCeiling(checkerActor, cap.approvalId);
  if (process.env.NIDHI_ONBOARDING_E2E !== '1') {
    const { createCorporateActionDraft } = await import('../../lib/nidhi/membership/corporateActions');
    const payload = { kind: 'AUTHORIZED_CAPITAL' as const, effectiveDate: day, proposedShares: 100000 };
    const idempotencyKey = 'wp28-corporate-other-branch';
    await prisma.nidhiCorporateAction.create({ data: {
      tenantId, appType, branchId: otherBranch.id, kind: payload.kind, idempotencyKey,
      requestDigest: createHash('sha256').update(JSON.stringify([tenantId, appType, payload])).digest('hex'),
      payload, quoteSnapshot: {}, makerId: maker.id,
    } });
    await assert.rejects(createCorporateActionDraft(makerActor, { idempotencyKey, payload }), /NIDHI_IDEMPOTENCY_CONFLICT/);
  }
  const shareApp = await requestNidhiShares(makerActor, { memberId: member.id, shareCount: 20, idempotencyKey: 'wp28-seed-shares' });
  const passRules = Object.fromEntries(
    Array.from({ length: 13 }, (_, index) => [`N${String(index + 1).padStart(2, '0')}`, 'PASS' as const]),
  );
  const subDraft = shareSubscriptionDraft(shareApp, day);
  const subDec = await recordSandboxPolicyDecision(makerActor, {
    command: 'allotShares',
    subjectRef: subDraft.subjectRef,
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, subDraft),
    facts: {
      tenantId,
      appType,
      branchId: branch.id,
      subjectId: subDraft.subjectRef,
      ref: `facts-sub-${shareApp.id}`,
      command: 'allotShares',
      policyVersionId: activePolicy.id,
      observedAt: new Date(Date.now() - 60_000),
      validUntil: new Date(Date.now() + 7 * 86_400_000),
      existingObligation: true,
      rules: passRules,
    },
  });
  const shareBankLine = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id, postingDate: date,
      reference: subDraft.sourceRef, description: 'Share subscription WP28-M001', debit: '0.00', credit: shareApp.totalAmount.toFixed(2), status: 'unmatched',
    },
  });
  await postNidhiShareSubscription(checkerActor, matrix, shareApp.id, day, subDec.id, shareBankLine.id);
  const allotResHash = computeSyntheticFixtureDigest('WP28-ALLOT-RES', { appId: shareApp.id });
  const allotDraft = shareAllotmentDraft(shareApp, day, allotResHash);
  const allotDec = await recordSandboxPolicyDecision(makerActor, {
    command: 'allotShares',
    subjectRef: allotDraft.subjectRef,
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, allotDraft),
    facts: {
      tenantId,
      appType,
      branchId: branch.id,
      subjectId: allotDraft.subjectRef,
      ref: `facts-allot-${shareApp.id}`,
      command: 'allotShares',
      policyVersionId: activePolicy.id,
      observedAt: new Date(Date.now() - 60_000),
      validUntil: new Date(Date.now() + 7 * 86_400_000),
      existingObligation: true,
      rules: passRules,
    },
  });
  await allotNidhiShares(checkerActor, matrix, shareApp.id, day, allotResHash, allotDec.id);

  // WP28-COR-08 (F08): Legacy workflow row with unknown maker user ID stays "Unknown (legacy record)"
  await prisma.nidhiWorkflowRequest.create({
    data: {
      tenantId, appType, branchId: branch.id, operationKind: 'admitMember', subjectRef: member.id,
      businessRef: 'LEGACY-MEM-UNK', subjectLabel: 'Legacy Membership Archive', stage: 'EXECUTED',
      executionStatus: 'POSTED', revision: 1, payloadHash: computeSyntheticFixtureDigest('LEGACY-WF', { ok: true }),
      payloadJson: { kind: 'admitMember', memberId: member.id }, checksJson: [],
      evidenceArtifactIds: [], makerId: 'deleted-legacy-maker-999', checkerId: checker1.id,
      correlationId: 'wp28-legacy-corr-1',
    },
  });

  const membershipOnly = process.env.NIDHI_ONBOARDING_E2E === '1';
  if (membershipOnly) {
    // Membership eligibility must have an active scheme for each deposit type.
    const rdProduct = await prisma.nidhiDepositProduct.create({
      data: { tenantId, appType, branchId: branch.id, code: 'wp28-rd', kind: 'RD' },
    });
    await prisma.nidhiDepositProductVersion.create({
      data: {
        tenantId, appType, branchId: branch.id, productId: rdProduct.id, limitsId: depLimits.id,
        versionCode: 'v1', effectiveFrom: new Date(Date.now() - 86_400_000),
        effectiveTo: new Date('2099-12-31T00:00:00.000Z'),
        evidenceHash: computeSyntheticFixtureDigest('WP28-RD-V1', { code: 'wp28-rd' }),
        makerId: maker.id, checkerId: checker1.id, approvedAt: new Date(Date.now() - 3_600_000),
        terms: {
          currency: 'INR', minimumMonths: 12, maximumMonths: 60, minimumAmount: '500.00', maximumAmount: '100000.00',
          rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '500.00', maxAmount: '100000.00', annualRate: '8.00' }],
          calculation: 'SIMPLE_ACTUAL_365', rounding: 'HALF_UP', contributionFrequency: 'MONTHLY',
          firstContribution: 'OPENING', payoutFrequency: 'MATURITY', monthEnd: 'CLAMP',
          calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
          partialContributions: false, earlyContributions: false, lateContributions: false,
          closurePolicyRef: 'cls-1', taxPolicyRef: 'tax-1', disclosureVersionRef: 'disc-1',
        },
      },
    });
    await prisma.appSetting.createMany({ data: [
      { tenantId, key: NIDHI_ONBOARDING_FLAG, value: '1', group: 'features' },
      { tenantId, key: NIDHI_ONBOARDING_POLICY_PREFIX + activePolicy.id, group: 'nidhi_synthetic_test', value: JSON.stringify({
        requireAddress: false, requireEmail: false, requireIntroducer: false, allowNominationDeferral: true, nomineeAdultAge: 18,
        memberNumberPrefix: 'TRAIN-MEM', documents: [{ key: 'identity', types: ['PAN', 'PASSPORT'], required: true }],
      }) },
    ] });
  }

  // Start isolated Next.js customer server
  const distDir = mkdtempSync('.next-nidhi-wp28-e2e-');
  const testConfig = join(distDir, 'tsconfig.json');
  writeFileSync(testConfig, JSON.stringify({ extends: '../tsconfig.json' }));
  const nextBin = require.resolve('next/dist/bin/next');
  const serverProc = spawn(process.execPath, [nextBin, 'dev', '--webpack', '-p', String(port), '-H', '127.0.0.1'], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      AUTH_TRUST_HOST: 'true',
      NEXT_DIST_DIR: distDir,
      NEXT_TEST_TSCONFIG: testConfig,
      NIDHI_CUSTOMER_WORKSPACE: 'local_demo',
      NIDHI_ISOLATED_TEST_MODE: '1',
      NIDHI_TENANT_ID: tenantId,
      NIDHI_ORIGIN: origin,
      NIDHI_SANDBOX_LEDGER_MATRIX_SHA256: sha256,
      AUTH_URL: origin,
      NEXTAUTH_URL: origin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stopServer = manageBrowserServer(serverProc, distDir);
  let serverLogs = '';
  serverProc.stdout?.on('data', (chunk) => { serverLogs += chunk.toString(); });
  serverProc.stderr?.on('data', (chunk) => { serverLogs += chunk.toString(); });
  t.after(stopServer);
  await waitForServer(`${origin}/nidhi/login`, 120_000);

  const browser = await chromium.launch({ headless: true });
  try {
    async function loginAs(username: string): Promise<{ ctx: BrowserContext; page: Page }> {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      ctx.setDefaultTimeout(90_000);
      const page = await ctx.newPage();
      await page.goto(`${origin}/nidhi/login`);
      await page.waitForSelector('form[data-hydrated="1"]');
      await page.fill('#nidhi-username', username);
      await page.fill('#nidhi-password', passwordPlain);
      await Promise.all([
        page.waitForURL(`${origin}${NIDHI_CUSTOMER_APP_PATH}`, { timeout: 90_000 }),
        page.click('button[type="submit"]'),
      ]).catch(async (error: unknown) => {
        throw new Error('Sign-in remained on ' + page.url() + ' ' + (await page.getByRole('alert').allTextContents()).join(' '), { cause: error });
      });
      return { ctx, page };
    }

    const makerSession = await loginAs('wp28_maker').catch((error: unknown) => {
      throw new Error('Maker sign-in failed. Isolated server log:\n' + serverLogs.slice(-4000), { cause: error });
    });
    const checker1Session = await loginAs('wp28_checker1');
    const checker2Session = await loginAs('wp28_checker2');
    const viewerSession = await loginAs('wp28_viewer');

    const consoleErrors: string[] = [];
    const http500s: string[] = [];
    for (const p of [makerSession.page, checker1Session.page]) {
      p.on('pageerror', (err) => consoleErrors.push(err.message));
      p.on('response', (res) => { if (res.status() >= 500) http500s.push(`${res.status()} ${res.url()}`); });
    }
    try {
      const headers = { origin, 'content-type': 'application/json', 'x-branch-id': branch.id };

      if (membershipOnly) {
        await exerciseMembershipJourney(t, { maker: makerSession, checker: checker1Session, viewer: viewerSession,
          origin, branchId: branch.id, otherBranchId: otherBranch.id, tenantId, screenshotDir: SCREENSHOT_DIR });
        return;
      }

      // Compile the APIs before navigating to approvals or opening the deposit wizard.
      // Cold next dev compilation can refresh every page during hydration or consent.
      for (const path of [
        NIDHI_CUSTOMER_WORKFLOWS_API_PATH,
        NIDHI_CUSTOMER_DEPOSITS_API_PATH,
        NIDHI_CUSTOMER_PHASE3_API_PATH,
      ]) {
        const response = await makerSession.ctx.request.get(origin + path, {
          headers, params: { branch: branch.id },
        });
        assert.equal(response.status(), 200, path);
      }

      // WP28-COR-01 & B28 Layout Check across all ordinary screens
      const screens = [
        { name: 's01-dashboard', path: NIDHI_CUSTOMER_APP_PATH, label: null },
        { name: 's02-members', path: NIDHI_CUSTOMER_MEMBERS_PATH, label: 'customerNavMembers' as const },
        { name: 's03-shares', path: NIDHI_CUSTOMER_SHARES_PATH, label: 'customerNavShares' as const },
        { name: 's04-deposits', path: NIDHI_CUSTOMER_DEPOSITS_PATH, label: 'customerNavDeposits' as const },
        { name: 's05-lending', path: NIDHI_CUSTOMER_LENDING_PATH, label: 'customerNavLending' as const },
        { name: 's06-collections', path: NIDHI_CUSTOMER_COLLECTIONS_PATH, label: 'customerNavCollections' as const },
        { name: 's07-approvals', path: NIDHI_CUSTOMER_APPROVALS_PATH, label: 'customerNavApprovals' as const },
        { name: 's09-compliance', path: NIDHI_CUSTOMER_COMPLIANCE_PATH, label: 'customerNavCompliance' as const },
        { name: 's10-teller', path: NIDHI_CUSTOMER_TELLER_PATH, label: 'customerNavTeller' as const },
        { name: 's11-accounting', path: NIDHI_CUSTOMER_ACCOUNTING_PATH, label: 'customerNavAccounting' as const },
        { name: 's12-company', path: NIDHI_CUSTOMER_COMPANY_PATH, label: 'customerNavCompany' as const },
      ];
      for (const s of screens) {
        await gotoStable(makerSession.page, `${origin}${s.path}?branch=${branch.id}&lang=en`);
        await makerSession.page.locator('main').waitFor({ state: 'visible', timeout: 60_000 });
        assert.equal(await makerSession.page.locator('select[name="decisionId"], input[name="evidenceHash"], input[name$="Key"], input[name="requestId"]').count(), 0,
          `${s.path} must not render manual decisionId/evidenceHash controls`);
        assert.equal(await makerSession.page.getByText('Finalize Compliance & Unlock Action').count(), 0);
        await makerSession.page.screenshot({
          path: join(SCREENSHOT_DIR, `${s.name}-desktop.png`),
          fullPage: true,
          animations: 'disabled',
        });
      }

      // SH-15: Missing certified fiscal facts are visible to the maker and cannot be entered in the declaration dialog.
      for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        await makerSession.page.setViewportSize(viewport);
        await gotoStable(makerSession.page, `${origin}${NIDHI_CUSTOMER_SHARES_PATH}?branch=${branch.id}&lang=en&tab=dividends`);
        await makerSession.page.getByRole('button', { name: getDictionarySync('en').nidhi.customerDeclareDividendBtn }).click();
        const dividendDialog = makerSession.page.getByRole('dialog');
        await dividendDialog.getByText(getDictionarySync('en').nidhi.customerDividendProfitReviewNotice).waitFor({ state: 'visible' });
        assert.equal(await dividendDialog.locator('input[name="distributableProfit"], input[name="statutoryCapPct"]').count(), 0);
        await makerSession.page.screenshot({ path: join(SCREENSHOT_DIR, `sh15-dividend-review-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
        await gotoStable(makerSession.page, `${origin}${NIDHI_CUSTOMER_SHARES_PATH}?branch=${branch.id}&lang=en&tab=corporate`);
        await makerSession.page.getByRole('cell', { name: getDictionarySync('en').nidhi.caBonusTitle, exact: true }).waitFor({ state: 'visible' });
        assert.equal(await makerSession.page.getByRole('cell', { name: getDictionarySync('en').nidhi.caProhibited, exact: true }).count(), 3);
        await makerSession.page.screenshot({ path: join(SCREENSHOT_DIR, `corporate-actions-review-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
      }

      // WP28-COR-08 (F07): Pending Policy drawer across 5 viewports (no horizontal overflow, 1 dialog, focus restore)
      await gotoStable(checker1Session.page, `${origin}${NIDHI_CUSTOMER_COMPLIANCE_PATH}?branch=${branch.id}&lang=en`);
      await checker1Session.page.locator('#tab-policies').click();
      const policyInspect = checker1Session.page.getByRole('row').filter({ hasText: 'WP28-POL-PENDING-DRAWER' })
        .getByRole('button', { name: getDictionarySync('en').nidhi.policyInspectBtn });
      const decisionInspect = checker1Session.page.locator('section[aria-labelledby="customer-policy-decisions-title"]')
        .getByRole('button', { name: getDictionarySync('en').nidhi.policyInspectBtn }).first();
      const dialog = checker1Session.page.getByRole('dialog');
      for (const vp of [
        { w: 320, h: 640 },
        { w: 390, h: 844 },
        { w: 1024, h: 768 },
        { w: 1440, h: 900 },
        { w: 1920, h: 1080 },
      ]) {
        await checker1Session.page.setViewportSize({ width: vp.w, height: vp.h });
        for (const [kind, inspect] of [['policy', policyInspect], ['decision', decisionInspect]] as const) {
          await inspect.focus();
          await inspect.press('Enter');
          await dialog.waitFor();
          assert.equal(await dialog.count(), 1);
          assert.equal(await dialog.locator('.nidhi-drawer__body').count(), 1);
          await dialog.locator('button:focus').first().waitFor({ state: 'attached' });
          const body = dialog.locator('.nidhi-drawer__body');
          assert.ok(await body.evaluate(el => el.scrollWidth <= el.clientWidth + 1), kind + ' drawer overflow at ' + vp.w);
          if (kind === 'decision') {
            assert.equal(await dialog.getByText('allotShares', { exact: true }).isVisible(), false);
            assert.equal(await dialog.locator('details[open]').count(), 0);
          }
          const headings = await dialog.locator('h3').allTextContents();
          assert.ok(headings.length);
          assert.equal(new Set(headings).size, headings.length);
          await checker1Session.page.screenshot({
            path: join(SCREENSHOT_DIR, kind + '-' + vp.w + '.png'), animations: 'disabled',
          });
          assert.equal(await dialog.evaluate(el => [el, ...el.querySelectorAll('*')].filter(node =>
            /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1
          ).some(node => !node.classList.contains('nidhi-drawer__body'))), false);
          const overflowInfo = await checker1Session.page.evaluate(() => {
            const cw = document.documentElement.clientWidth;
            const sw = document.documentElement.scrollWidth;
            const offenders = sw > cw
              ? Array.from(document.querySelectorAll('*'))
                  .filter((el) => {
                    const r = el.getBoundingClientRect();
                    return r.width > 0 && r.right > cw + 1;
                  })
                  .slice(0, 8)
                  .map((el) => `${el.tagName}.${el.className}(right=${Math.round(el.getBoundingClientRect().right)})`)
              : [];
            return { cw, sw, offenders };
          });
          assert.equal(
            overflowInfo.sw > overflowInfo.cw,
            false,
            `Horizontal overflow at viewport ${vp.w}x${vp.h}: sw=${overflowInfo.sw} cw=${overflowInfo.cw} offenders=${JSON.stringify(overflowInfo.offenders)}`,
          );
          await checker1Session.page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          assert.ok(await inspect.evaluate(el => el === document.activeElement));
        }
      }
      await checker1Session.page.setViewportSize({ width: 1440, height: 900 });

      // WP28-COR-09 (F08): Verify "Unknown (legacy record)" rendered in Approvals for deleted legacy makerId
      await gotoStable(checker1Session.page, `${origin}${NIDHI_CUSTOMER_APPROVALS_PATH}?branch=${branch.id}&lang=en`);
      await checker1Session.page.getByText('LEGACY-MEM-UNK').waitFor();
      await checker1Session.page.getByText('Unknown (legacy record)').first().waitFor();

      // WP28-COR-05 & COR-14: Document upload + server SHA-256 verification + missing evidence denial
      const attachRes = await makerSession.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        headers,
        data: {
          command: 'attachEvidence',
          category: 'DOCUMENT',
          subjectRef: member.id,
          fileBase64: TINYPNG.toString('base64'),
          mimeType: 'image/png',
        },
      });
      assert.equal(attachRes.status(), 200, await attachRes.text());
      const uploaded = (await attachRes.json()).data;
      assert.equal(uploaded.checksumSha256, createHash('sha256').update(TINYPNG).digest('hex'));

      const missingDocDividend = await makerSession.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        headers,
        data: {
          command: 'submitWorkflow',
          target: {
            kind: 'declareDividend', fyCode: 'FY2026', resolutionRef: 'DIV-NODOC-1',
            recordDate: day, businessDate: day, distributableProfit: '50000.00',
            dividendRatePct: '10.00', statutoryCapPct: '15.00', faceValue: '10.00',
          },
          subjectLabel: 'Missing Doc Dividend',
          reason: 'Testing missing mandatory document gate',
          evidenceArtifactIds: [],
        },
      });
      assert.equal(missingDocDividend.status(), 400);

      // WP28-COR-02 & COR-18: Contextual FD quote -> apply -> embedded submit -> Checker review -> Approve & Fund in real UI
      const labels = getDictionarySync('en').nidhi;
      await gotoStable(makerSession.page, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&lang=en`);
      await makerSession.page.waitForLoadState('load');
      await makerSession.page.getByRole('button', { name: labels.dep.openNewDepositBtn, exact: true }).first().click();
      // Step 0: Member (WP28-M001 preselected)
      await makerSession.page.getByRole('button', { name: labels.dep.nextBtn, exact: true }).click();
      // Step 1: Scheme (wp28-fd preselected)
      await makerSession.page.getByRole('button', { name: labels.dep.nextBtn, exact: true }).click();
      // Step 2: Terms & Server Quote (match seeded UTR-WP28-FD-10000 credit line)
      await makerSession.page.locator('input[inputmode="decimal"]').fill('10000.00');
      const [quoteRequest] = await Promise.all([
        waitForDepositCommand(makerSession.page, 'quoteDeposit'),
        makerSession.page.getByRole('button', { name: labels.dep.getServerQuoteBtn, exact: true }).first().click(),
      ]);
      const quoteRes = await quoteRequest.response();
      assert.equal(quoteRes?.status(), 200);
      await makerSession.page.getByRole('button', { name: labels.dep.nextBtn, exact: true }).click();
      // Step 3: Nomination & Payout
      await makerSession.page.getByRole('button', { name: labels.dep.nextBtn, exact: true }).click();
      // Step 4: Disclosures & Submit for Checker review
      await makerSession.page.locator('label.nidhi-checkbox-row input[type="checkbox"]').check();
      const [applicationRequest] = await Promise.all([
        waitForDepositCommand(makerSession.page, 'submitDepositApplication'),
        makerSession.page.getByRole('button', { name: labels.dep.submitApplicationBtn, exact: true }).click(),
      ]);
      const applicationKey = applicationRequest.postDataJSON().draft.requestKey;
      assert.ok(applicationKey);
      const newAccountWhere = { tenantId, appType, branchId: branch.id, requestKey: applicationKey, kind: 'FD' };
      // The submit refresh can discard the response in Chromium after MySQL has committed it.
      const submittedAccountWhere = { ...newAccountWhere, status: 'approval_pending', workflowRequestId: { not: null } };
      await expect.poll(() => prisma.nidhiDepositAccount.count({ where: submittedAccountWhere }), { timeout: 30_000 }).toBe(1);
      const createdFd = await prisma.nidhiDepositAccount.findFirstOrThrow({ where: submittedAccountWhere });
      const createdFdId = createdFd.id;
      const fdWfId = createdFd.workflowRequestId;
      assert.ok(fdWfId);
      const snapshotWhere = { tenantId, appType, obligationType: 'FD', obligationId: createdFdId };
      assert.equal(await prisma.nidhiShareRestrictionSnapshot.count({ where: snapshotWhere }), 0);

      // Checker executes FD approval without selecting any decisionId in UI
      const fdAccountUrl = `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&accountId=${encodeURIComponent(createdFdId)}&lang=en`;
      await gotoStable(checker1Session.page, fdAccountUrl);
      await checker1Session.page.waitForLoadState('load');
      await Promise.all([
        waitForDepositCommand(checker1Session.page, 'reviewDepositApplication'),
        checker1Session.page.getByRole('button', { name: labels.approveButton, exact: true }).click(),
      ]);
      await checker1Session.page.getByText('funding_pending').first().waitFor();
      await checker1Session.page.screenshot({
        path: join(SCREENSHOT_DIR, 's04-fd-opening-approved.png'),
        fullPage: true,
        animations: 'disabled',
      });

      // WP28-COR-15 (Return & Revision): Maker submits fundFixedDeposit -> Checker returns -> Maker resubmits
      const fundWfSub = await makerSession.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        headers,
        data: {
          command: 'submitWorkflow',
          target: { kind: 'fundFixedDeposit', accountId: createdFdId },
          subjectLabel: 'Fund WP28 FD',
          reason: 'Initial funding submission',
          evidenceArtifactIds: [uploaded.evidenceId],
        },
      });
      assert.equal(fundWfSub.status(), 200, await fundWfSub.text());
      const fundWfId = String((await fundWfSub.json()).data.id);
      const returnRes = await checker1Session.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        headers,
        data: { command: 'reviewWorkflow', requestId: fundWfId, expectedRevision: 1, action: 'RETURN', notes: 'Please verify UTR receipt attachment' },
      });
      assert.equal(returnRes.status(), 200);
      assert.equal((await returnRes.json()).data.stage, 'RETURNED');
      for (const [session, expected] of [[makerSession, 1], [checker1Session, 0]] as const) {
        const returned = await session.ctx.request.get(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH + '?tab=RETURNED', { headers });
        assert.equal(returned.status(), 200);
        const result = (await returned.json()).data;
        assert.equal(result.counts.returned, expected);
        assert.equal(result.items.length, expected);
        if (expected) assert.equal(result.items[0].id, fundWfId);
      }
      const resubmitRes = await makerSession.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        headers,
        data: {
          command: 'submitWorkflow',
          requestId: fundWfId,
          target: { kind: 'fundFixedDeposit', accountId: createdFdId },
          subjectLabel: 'Fund WP28 FD Revised',
          reason: 'Attached verified UTR funding receipt',
          evidenceArtifactIds: [uploaded.evidenceId],
        },
      });
      assert.equal(resubmitRes.status(), 200);

      // WP28-COR-12: Concurrent Checker review race on resubmitted workflow — one succeeds (200), one conflicts (409)
      const wfBefore = await prisma.nidhiWorkflowRequest.findUniqueOrThrow({ where: { id: fundWfId } });
      const [race1, race2] = await Promise.all([
        checker1Session.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
          headers,
          data: { command: 'reviewWorkflow', requestId: fundWfId, expectedRevision: wfBefore.revision, action: 'APPROVE', notes: 'Concurrent approve 1' },
        }),
        checker2Session.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
          headers,
          data: { command: 'reviewWorkflow', requestId: fundWfId, expectedRevision: wfBefore.revision, action: 'APPROVE', notes: 'Concurrent approve 2' },
        }),
      ]);
      const statuses = [race1.status(), race2.status()].sort();
      assert.deepEqual(statuses, [200, 409], `Expected 200 & 409 on concurrent race, got ${statuses}`);

      // Checker funds FD & verifies duplicate funding cannot double-post (WP28-COR-13)
      const stmtLine = await prisma.bankStatementLine.findFirstOrThrow({
        where: { statementId: stmt.id, reference: 'UTR-WP28-FD-10000' },
      });
      await prisma.bankStatementLine.update({
        where: { id: stmtLine.id },
        data: { reference: `fd-fund-${createdFdId}` },
      });
      // Expire this exact, still-unposted synthetic authorization. Restore its
      // original test clock boundary before the successful UI execution below.
      const authorized = await prisma.nidhiWorkflowRequest.findUniqueOrThrow({ where: { id: fundWfId } });
      assert.equal(authorized.stage, 'AUTHORIZED');
      await prisma.nidhiWorkflowRequest.update({ where: { id: fundWfId }, data: { expiresAt: new Date(Date.now() - 60_000) } });
      const expired = await checker1Session.ctx.request.post(origin + NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        headers,
        data: { command: 'fundFixedDeposit', accountId: createdFdId, settlementLineId: stmtLine.id, workflowRequestId: fundWfId },
      });
      assert.ok([400, 409].includes(expired.status()), await expired.text());
      assert.equal((await expired.json()).error, 'NIDHI_CUSTOMER_EVIDENCE_STALE');
      const restored = await prisma.nidhiWorkflowRequest.update({
        where: { id: fundWfId }, data: { expiresAt: authorized.expiresAt },
      });
      assert.equal(restored.financialEventId, null);
      await checker1Session.page.reload({ waitUntil: 'load' });
      const fundCard = checker1Session.page.locator('.dep-card').filter({
        has: checker1Session.page.getByRole('button', { name: labels.dep.confirmFundBtn, exact: true }),
      });
      await fundCard.waitFor();
      await fundCard.locator('select').selectOption(stmtLine.id);
      await Promise.all([
        waitForDepositCommand(checker1Session.page, 'confirmAndFundDeposit'),
        fundCard.getByRole('button', { name: labels.dep.confirmFundBtn, exact: true }).click(),
      ]);
      const contributionWhere = { accountId: createdFdId, tenantId, appType, branchId: branch.id };
      await expect.poll(() => prisma.nidhiDepositContribution.count({ where: contributionWhere }), { timeout: 30_000 }).toBe(1);
      const fundCall2 = await checker1Session.ctx.request.post(origin + NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        headers,
        data: { command: 'fundFixedDeposit', accountId: createdFdId, settlementLineId: stmtLine.id, workflowRequestId: fundWfId },
      });
      assert.ok([400, 409].includes(fundCall2.status()), `Expected duplicate funding rejection, got ${fundCall2.status()}`);
      assert.equal(await prisma.nidhiDepositContribution.count({ where: contributionWhere }), 1);
      const fundingSnapshot = await prisma.nidhiShareRestrictionSnapshot.findFirstOrThrow({ where: snapshotWhere });
      assert.equal(fundingSnapshot.provenance, 'ACTIVATION');
      assert.equal(fundingSnapshot.memberProfileId, createdFd.memberProfileId);
      assert.equal(fundingSnapshot.inceptionDate.toISOString().slice(0, 10), day);

      // Capture after-state Deposits screen showing active funded FD & clean workflow UX
      await gotoStable(makerSession.page, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&lang=en`);
      await makerSession.page.locator('main').waitFor({ state: 'visible', timeout: 30_000 });
      await makerSession.page.screenshot({
        path: join(SCREENSHOT_DIR, 's04-fd-approved-after.png'),
        fullPage: true,
        animations: 'disabled',
      });

      // WP28-COR-03: Maker cannot self-approve or manually unlock an unapproved workflow
      const selfApproveDeny = await makerSession.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        headers,
        data: { command: 'reviewWorkflow', requestId: fundWfId, expectedRevision: 4, action: 'APPROVE', notes: 'Attempt self-approve' },
      });
      assert.equal(selfApproveDeny.status(), 403);

      // WP28-COR-10 & COR-11: Swapped workflow subject / stale expired grant must reject without posting
      const swappedRes = await checker1Session.ctx.request.post(origin + NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        headers,
        data: { command: 'approveDeposit', accountId: createdFdId, workflowRequestId: fundWfId },
      });
      assert.ok([400, 403, 409].includes(swappedRes.status()), `Expected swapped workflow rejection, got ${swappedRes.status()}`);

      // WP28-COR-16 (Scope & Read-only): Viewer, wrong-origin & wrong-branch must fail closed (403)
      const viewerDeny = await viewerSession.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        headers,
        data: { command: 'submitWorkflow', target: { kind: 'openDeposit', accountId: createdFdId }, subjectLabel: 'Viewer fail', reason: 'Should fail' },
      });
      assert.equal(viewerDeny.status(), 403);
      const wrongBranchDeny = await makerSession.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        headers: { ...headers, 'x-branch-id': otherBranch.id },
        data: { command: 'previewWorkflow', target: { kind: 'openDeposit', accountId: createdFdId } },
      });
      assert.equal(wrongBranchDeny.status(), 403);

      // WP28-COR-23: Verify all 6 locales render Approvals & Deposits cleanly with zero page errors
      for (const locale of ['en', 'ta', 'hi', 'te', 'kn', 'ml'] as const) {
        await gotoStable(checker1Session.page, `${origin}${NIDHI_CUSTOMER_APPROVALS_PATH}?branch=${branch.id}&lang=${locale}`);
        const localeCopy = getDictionarySync(locale).nidhi;
        await checker1Session.page.getByText(localeCopy.wp28InboxMyTasks).first().waitFor();
        await checker1Session.page.screenshot({
          path: join(SCREENSHOT_DIR, `s07-approvals-${locale}.png`),
          animations: 'disabled',
        });
        for (const screen of screens) {
          await gotoStable(makerSession.page, `${origin}${screen.path}?branch=${branch.id}&lang=${locale}`);
          const main = makerSession.page.locator('main');
          await main.waitFor();
          await makerSession.page.getByText(screen.label ? localeCopy[screen.label] : getDictionarySync(locale).sidebar.dashboard, { exact: true }).first().waitFor({ state: 'attached' });
          assert.equal(await main.locator('input[name$="Key"], select[name="decisionId"], input[name="evidenceHash"]').count(), 0);
          const overflow = await main.evaluate(() => {
            const width = document.documentElement.clientWidth;
            if (document.documentElement.scrollWidth <= width + 1) return [];
            return Array.from(document.querySelectorAll('main *')).filter(element =>
              element.getBoundingClientRect().right > width + 1 &&
              !element.closest('.table-container, .nidhi-table-scroll')).slice(0, 12).map(element => ({
                tag: element.tagName, className: element.getAttribute('class'),
                right: Math.round(element.getBoundingClientRect().right),
              }));
          });
          assert.ok(await main.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
            `${screen.path} overflow in ${locale}: ${JSON.stringify(overflow)}`);
        }
      }

      // An older result beyond page one must remain searchable and navigable.
      await prisma.nidhiWorkflowRequest.createMany({
        data: Array.from({ length: 21 }, (_, i) => ({
          tenantId, appType, branchId: branch.id, operationKind: 'admitMember', subjectRef: member.id,
          businessRef: 'ARCHIVE-' + i, subjectLabel: 'Historic admission ' + i, stage: 'EXECUTED',
          executionStatus: 'POSTED', revision: 1, payloadHash: computeSyntheticFixtureDigest('ARCHIVE', { i }),
          payloadJson: { kind: 'admitMember', memberId: member.id }, checksJson: [],
          evidenceArtifactIds: [], makerId: maker.id, checkerId: checker1.id, correlationId: 'archive-' + i,
        })),
      });
      await gotoStable(checker1Session.page, origin + NIDHI_CUSTOMER_APPROVALS_PATH + '?branch=' + branch.id + '&lang=en');
      const legacyRef = checker1Session.page.getByText('LEGACY-MEM-UNK');
      assert.equal(await legacyRef.count(), 0);
      await checker1Session.page.getByRole('button', { name: labels.uiNext, exact: true }).click();
      await checker1Session.page.waitForURL(url => url.searchParams.get('page') === '2');
      await legacyRef.waitFor();
      await checker1Session.page.getByRole('button', { name: labels.uiPrevious, exact: true }).click();
      await legacyRef.waitFor({ state: 'hidden' });
      await checker1Session.page.locator('main input[type="search"]').first().fill('LEGACY-MEM-UNK');
      await legacyRef.waitFor();

      // WP28-AC-01-05-02: the checker reuses the reviewed proof and key.
      // Existing funded deposits must still block the exit in the domain service.
      // Give the active-obligation check a company above the WP29 member floor.
      // These historical sandbox fixtures establish only the population prerequisite.
      const activeMemberCount = await prisma.nidhiMemberProfile.count({
        where: { tenantId, appType, membershipStatus: 'approved' },
      });
      const additionalMembers = Array.from({ length: Math.max(0, 201 - activeMemberCount) }, (_, index) => ({
        customerId: 'wp28-exit-population-cif-' + index,
        memberNumber: 'wp28-exit-population-member-' + index,
      }));
      await prisma.$transaction(async (tx) => {
        await tx.customer.createMany({ data: additionalMembers.map((row) => ({
          id: row.customerId, tenantId, appType, branchId: branch.id, customerCode: row.customerId,
          name: 'Synthetic historical member for exit floor test', phone: '9999' + row.customerId.split('-').at(-1)!.padStart(6, '0'),
        })) });
        await tx.nidhiMemberProfile.createMany({ data: additionalMembers.map((row) => ({
          ...row, tenantId, appType, branchId: branch.id, membershipStatus: 'approved',
          dateOfBirth: new Date('1990-01-01T00:00:00.000Z'), joinedAt: date, makerId: maker.id, checkerId: checker1.id,
          evidenceHash: computeSyntheticFixtureDigest('WP28-EXIT-HISTORICAL-POPULATION', { member: row.memberNumber }),
        })) });
      });
      const membersUrl = origin + NIDHI_CUSTOMER_MEMBERS_PATH + '?branch=' + branch.id + '&lang=en&q=' + encodeURIComponent(member.memberNumber);
      await gotoStable(makerSession.page, membersUrl);
      await makerSession.page.waitForLoadState('load');
      await makerSession.page.locator('#tab-governance').click();
      const exitPanel = makerSession.page.locator('section[aria-labelledby="customer-member-exit-title"]');
      await exitPanel.locator('select[name="memberProfileId"]').selectOption(member.id);
      const [proofPreview] = await Promise.all([
        makerSession.page.waitForResponse(res => res.url().endsWith(NIDHI_CUSTOMER_WORKFLOWS_API_PATH)
          && res.request().method() === 'POST' && res.request().postDataJSON().command === 'previewWorkflow'
          && res.request().postDataJSON().evidenceArtifactIds.length === 1),
        exitPanel.locator('input[type="file"]').setInputFiles({ name: 'exit.png', mimeType: 'image/png', buffer: TINYPNG }),
      ]);
      assert.equal(proofPreview.status(), 200, `proofPreview returned ${proofPreview.status()}`);
      const existingExitIds = (await prisma.nidhiWorkflowRequest.findMany({
        where: { tenantId, appType, branchId: branch.id, operationKind: 'exitMembership', subjectRef: member.id },
        select: { id: true },
      })).map(workflow => workflow.id);
      const [exitSub] = await Promise.all([
        makerSession.page.waitForResponse(res => res.url().endsWith(NIDHI_CUSTOMER_WORKFLOWS_API_PATH)
          && res.request().method() === 'POST' && res.request().postDataJSON().command === 'submitWorkflow'),
        exitPanel.getByRole('button', { name: labels.wp28SubmitForReviewBtn, exact: true }).click(),
      ]);
      assert.equal(exitSub.status(), 200, `exitSub returned ${exitSub.status()}`);
      const submittedExits = await prisma.nidhiWorkflowRequest.findMany({
        where: { tenantId, appType, branchId: branch.id, operationKind: 'exitMembership', subjectRef: member.id, id: { notIn: existingExitIds } },
      });
      assert.equal(submittedExits.length, 1);
      const exitId = submittedExits[0].id;
      const reviewExit = await checker1Session.ctx.request.post(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        headers, data: { command: 'reviewWorkflow', requestId: exitId, expectedRevision: 1, action: 'APPROVE',
          notes: 'Verified synthetic exit proof for the obligation check' },
      });
      assert.equal(reviewExit.status(), 200, await reviewExit.text());
      await gotoStable(checker1Session.page, membersUrl);
      await checker1Session.page.waitForLoadState('load');
      await checker1Session.page.locator('#tab-governance').click();
      const checkerExit = checker1Session.page.locator('section[aria-labelledby="customer-member-exit-title"]');
      await checkerExit.locator('select[name="memberProfileId"]').selectOption(member.id);
      const [exitResponse] = await Promise.all([
        checker1Session.page.waitForResponse(res => res.url().endsWith(NIDHI_CUSTOMER_MEMBERS_API_PATH) && res.request().method() === 'POST'),
        checkerExit.getByRole('button', { name: labels.customerExecuteMemberExitBtn }).click(),
      ]);
      assert.equal(exitResponse.status(), 400);
      assert.equal((await exitResponse.json()).error, 'NIDHI_MEMBER_EXIT_BLOCKED_ACTIVE_DEPOSITS');
      assert.equal((await prisma.nidhiMemberProfile.findUniqueOrThrow({ where: { id: member.id } })).membershipStatus, 'approved');

      // Verify GL balanced invariant
      const [gl] = await prisma.$queryRaw<Array<{ dr: string; cr: string }>>`
        SELECT CAST(COALESCE(SUM(jl.debit), 0) AS CHAR) AS dr, CAST(COALESCE(SUM(jl.credit), 0) AS CHAR) AS cr
        FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.entry_id WHERE je.tenant_id = ${tenantId}
      `;
      assert.equal(gl.dr, gl.cr, `GL imbalanced: debit=${gl.dr} credit=${gl.cr}`);
      assert.deepEqual(consoleErrors, [], `Browser page errors detected: ${consoleErrors.join('; ')}`);
      assert.deepEqual(http500s, [], `HTTP 500s detected: ${http500s.join('; ')}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? (err.stack ?? '') : '';
      const formatted = `${msg}\nstack=${stack}\nurl=${makerSession.page.url()}\ncheckerUrl=${checker1Session.page.url()}\nhttp500s=${JSON.stringify(http500s)}\nconsoleErrors=${JSON.stringify(consoleErrors)}\nserverLogs=\n${serverLogs.slice(-4000)}`;
      console.error(formatted);
      throw new Error(formatted, { cause: err });
    } finally {
      await makerSession.ctx.close();
      await checker1Session.ctx.close();
      await checker2Session.ctx.close();
      await viewerSession.ctx.close();
    }
  } finally {
    await browser.close();
    await prisma.$disconnect().catch(() => {});
  }
});
