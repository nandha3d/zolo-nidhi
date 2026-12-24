import { seedApprovedShareCapital } from './helpers/shareholderFixtures';
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import { hash } from 'bcryptjs';
import prisma from '../../lib/db';
import { formatBusinessDate } from '../../lib/businessTime';
import { nidhiPostingIntentRef } from '../../lib/accounting/nidhiLedger';
import { buildSandboxLedgerMatrixSummary, ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import { getDictionarySync } from '../../lib/i18n';
import {
  NIDHI_APP_TYPE,
  NIDHI_CUSTOMER_APP_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_CUSTOMER_MEMBERS_PATH,
  NIDHI_CUSTOMER_WORKSPACE_FLAG,
} from '../../lib/nidhi/edition';
import { recordSandboxPolicyDecision, type NidhiPolicyActor } from '../../lib/nidhi/policyStore';
import { computeRule14ReferenceDate } from '../../lib/nidhi/reports';
import { approveCompanyApplicabilityProfile, proposeCompanyApplicabilityProfile } from '../../lib/nidhi/regulatory/bundleService';
import { allotNidhiShares, postNidhiShareSubscription, requestNidhiShares, shareAllotmentDraft, shareSubscriptionDraft } from '../../lib/nidhi/membership/shares';
import { NIDHI_ONBOARDING_FLAG, NIDHI_ONBOARDING_POLICY_PREFIX } from '../../lib/nidhi/membership/onboardingContract';
import { buildVerifiedSourceRegister } from '../../lib/nidhi/regulatorySourceCatalogue';

const SCREENSHOT_DIR = join(
  process.cwd(),
  'docs',
  'nidhicore-complete-release',
  'evidence',
  'screenshots',
  'deposits-lifecycle',
);

function h(val: string) {
  return createHash('sha256').update(val).digest('hex');
}

async function gotoStable(page: Page, url: string) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
      await page.waitForTimeout(250);
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('ERR_ABORTED') || attempt === 1) throw err;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

async function waitForServer(url: string, proc: ChildProcess, getLogs: () => string, timeoutMs = 180_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(`Next.js server exited prematurely (code=${proc.exitCode}, sig=${proc.signalCode}):\n${getLogs()}`);
    }
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // Wait for boot
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error(`Timed out waiting for ${url}\n--- Server logs ---\n${getLogs()}`);
}

function manageBrowserServer(proc: ChildProcess, distDir: string) {
  const closed =
    proc.exitCode !== null || proc.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          proc.once('exit', () => resolve());
          proc.once('close', () => resolve());
        });
  let stop: Promise<void> | undefined;
  return () =>
    (stop ??= (async () => {
      try {
        proc.stdout?.destroy();
        proc.stderr?.destroy();
      } catch {
        // Ignore stream cleanup failures
      }
      if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
        if (process.platform === 'win32') {
          try {
            await promisify(execFile)('taskkill.exe', ['/pid', String(proc.pid), '/t', '/f'], { timeout: 10_000 });
          } catch {
            // Best-effort process tree termination
          }
        } else {
          proc.kill('SIGTERM');
        }
      }
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          closed,
          new Promise<void>((resolve) => {
            timeout = setTimeout(() => resolve(), 5_000);
            timeout.unref();
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
      await rm(distDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => {});
    })());
}

async function loginNidhi(page: Page, origin: string, username: string, password: string) {
  await page.goto(`${origin}/nidhi/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('form[data-hydrated="1"]');
  await page.fill('#nidhi-username', username);
  await page.fill('#nidhi-password', password);
  await Promise.all([
    page.waitForURL(`${origin}${NIDHI_CUSTOMER_APP_PATH}`, { timeout: 60_000 }),
    page.click('button[type="submit"]'),
  ]);
}

async function waitForPost(page: Page, command: string, clickFn: () => Promise<void>) {
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().includes('/api/nidhi/customer/') && r.request().method() === 'POST' && (r.request().postData() ?? '').includes(command),
      { timeout: 60_000 },
    ),
    clickFn(),
  ]);
  if (!res.ok()) {
    const txt = await res.text().catch(() => '');
    throw new Error(`API ${command} failed HTTP ${res.status()}: ${txt}`);
  }
  await page.waitForTimeout(450);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`), animations: 'disabled', fullPage: true });
}

test('FD & RD Deposit Lifecycle End-to-End Chromium Suite (J1-J6, Dual Maker & Checker, Responsive)', { timeout: 300_000 }, async (t) => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const port = Number(process.env.NIDHI_DEP_E2E_PORT ?? String(3150 + Math.floor(Math.random() * 400)));
  const origin = `http://127.0.0.1:${port}`;
  const tenantId = `nidhi-dep-e2e-${Date.now().toString(36)}`;
  const appType = NIDHI_APP_TYPE;
  const day = formatBusinessDate(new Date());
  const date = new Date(`${day}T00:00:00.000Z`);

  process.env.DEPLOYMENT_EDITION = 'NIDHI_CORE';
  process.env.NIDHI_ENVIRONMENT = 'sandbox';
  process.env.NIDHI_TENANT_ID = tenantId;
  process.env.NIDHI_ORIGIN = origin;
  process.env.AUTH_URL = origin;
  process.env.NEXTAUTH_URL = origin;
  process.env.NIDHI_CUSTOMER_WORKSPACE = 'local_demo';
  process.env.NIDHI_ISOLATED_TEST_MODE = '1';

  const passwordPlain = 'NidhiDepBrowser#2026';
  const passwordHash = await hash(passwordPlain, 8);

  const dbUrl = process.env.DATABASE_URL ?? '';
  if (/\/nidhi_sandbox_ci[a-z0-9_]*\b/.test(dbUrl) && !dbUrl.includes('nidhi_sandbox_local')) {
    await prisma.tenant.updateMany({
      where: { deletedAt: null },
      data: { status: 'inactive', deletedAt: new Date() },
    });
  }

  await prisma.rateLimit.deleteMany({});
  await prisma.tenant.create({
    data: {
      id: tenantId,
      slug: tenantId,
      name: 'Nidhi Deposits Sandbox Co.',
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

  const checker = await prisma.user.create({
    data: {
      tenantId,
      appType,
      name: 'Sandbox Checker',
      email: `ck@${tenantId}.local`,
      phone: '9000040002',
      username: 'dep_checker',
      passwordHash,
      role: 'superadmin',
      status: 'active',
    },
  });
  const branch = await prisma.branch.create({
    data: {
      tenantId,
      name: 'Head Office',
      code: 'HO',
      status: 'active',
      enabledModules: 'microlending',
      superadminId: checker.id,
    },
  });
  await prisma.user.update({ where: { id: checker.id }, data: { branchId: branch.id } });
  const maker = await prisma.user.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      name: 'Sandbox Maker',
      email: `mk@${tenantId}.local`,
      phone: '9000040001',
      username: 'dep_maker',
      passwordHash,
      role: 'admin',
      status: 'active',
    },
  });

  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, date));
  await grantNidhiFinancialAuthority(
    { tenantId, appType, userId: checker.id, role: 'superadmin' },
    { targetUserId: maker.id, authorityRole: 'maker', branchId: branch.id, reason: 'dep-e2e-maker' },
  );
  await grantNidhiFinancialAuthority(
    { tenantId, appType, userId: maker.id, role: 'superadmin' },
    { targetUserId: checker.id, authorityRole: 'checker', branchId: '*', reason: 'dep-e2e-checker' },
  );

  const makerActor: NidhiPolicyActor = { tenantId, appType, branchId: branch.id, userId: maker.id, role: 'admin' };
  const checkerActor: NidhiPolicyActor = { tenantId, appType, branchId: branch.id, userId: checker.id, role: 'superadmin' };
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  const bankGl = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
  const bankAcc = await prisma.bankAccount.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      name: 'Sandbox FD Settlement Bank',
      bankName: 'Sandbox Co-op Bank',
      accountNo: 'XXXX9901',
      ifsc: 'SBIN0000001',
      ledgerAccountId: bankGl.id,
      openingBalance: '500000.00',
      openingAsOf: date,
      isActive: true,
    },
  });
  const bankAccPool = await prisma.bankAccount.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      name: 'Sandbox Share & Payout Pool Bank',
      bankName: 'Sandbox Clearing',
      accountNo: 'XXXX9902',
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
      fileName: `deb-${day}.csv`,
      fileFormat: 'nidhi_synthetic_csv',
      fileHash: h(`deb-${day}`),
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
      reference: 'PAYOUT-POOL-01',
      description: 'Sandbox payout funding pool',
      debit: '500000.00',
      credit: '0.00',
      status: 'unmatched',
    },
  });
  const shareCreditLine = await prisma.bankStatementLine.create({
    data: {
      statementId: debitStmt.id,
      postingDate: date,
      reference: 'SHARE-CR-01',
      description: 'Sandbox share subscription funding',
      debit: '0.00',
      credit: '150.00',
      status: 'unmatched',
    },
  });

  const rule14RefDay = computeRule14ReferenceDate(day);
  const compProf = await proposeCompanyApplicabilityProfile(makerActor, {
    legalName: 'Nidhi Deposits Sandbox Co.',
    incorporationDate: '2017-06-15',
    declarationStatus: 'DECLARED',
    gazetteReference: 'G.S.R. 258(E) DEP-E2E',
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

  const activePol = await prisma.nidhiPolicyVersion.create({
    data: {
      tenantId,
      appType,
      versionCode: 'DEP-POL-V1',
      legalEntityRef: tenantId,
      legalRegime: 'NIDHI_RULES_2014_AMENDED_2022',
      sourceRegister: buildVerifiedSourceRegister('Nidhi Rules 2014'),
      evidenceHash: h('DEP-POL-V1'),
      appliesFrom: new Date(Date.now() - 86_400_000),
      appliesUntil: new Date('2099-12-31T23:59:59.000Z'),
      makerId: maker.id,
      makerBranchId: branch.id,
      approval: {
        create: {
          checkerId: checker.id,
          checkerBranchId: branch.id,
          signedEvidenceHash: h('DEP-POL-V1-SIG'),
          approvedAt: new Date(Date.now() - 3_600_000),
        },
      },
    },
  });

  await prisma.nidhiShareTerms.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      policyVersionId: activePol.id,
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
      key: `${NIDHI_ONBOARDING_POLICY_PREFIX}${activePol.id}`,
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

  // Member with 15 allotted shares + verified nominee (preserved prerequisite state)
  const customer = await prisma.customer.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      customerCode: 'CUST-BR-01',
      name: 'Training Member A',
      phone: '9000050001',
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
      memberNumber: 'MEM-BR-0001',
      membershipStatus: 'approved',
      dateOfBirth: new Date('1991-03-15T00:00:00.000Z'),
      evidenceHash: h('mem-br'),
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
      nominationRef: 'NOM-BR-0001-R01',
      nomineeNumber: 1,
      nomineeName: 'Training Nominee A',
      relationship: 'SPOUSE',
      sharePct: '100.00',
      nomineeRef: 'NOM-BR-01',
      effectiveFrom: date,
      evidenceHash: h('nom-br'),
      status: 'VERIFIED',
      makerId: maker.id,
      checkerId: checker.id,
      verifiedAt: new Date(),
    },
  });

  await seedApprovedShareCapital(makerActor, checkerActor, day);
  const shareApp = await requestNidhiShares(makerActor, {
    idempotencyKey: `sh-br-${Date.now()}`,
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
      subjectId: shareApp.memberProfileId, policyVersionId: activePol.id, observedAt: new Date(),
      validUntil: new Date(Date.now() + 86_400_000), existingObligation: true,
      rules: { N02: 'PASS', N03: 'PASS' },
    },
  });
  await postNidhiShareSubscription(checkerActor, matrix, shareApp.id, day, subDec.id, shareCreditLine.id);
  const resHash = h('sh-res-br');
  const allotDraft = shareAllotmentDraft(shareApp, day, resHash);
  const allotDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, allotDraft),
    command: 'allotShares',
    subjectRef: shareApp.memberProfileId,
    facts: {
      tenantId, appType, branchId: branch.id, ref: allotDraft.sourceRef, command: 'allotShares',
      subjectId: shareApp.memberProfileId, policyVersionId: activePol.id, observedAt: new Date(),
      validUntil: new Date(Date.now() + 86_400_000), existingObligation: true,
      rules: { N02: 'PASS', N03: 'PASS' },
    },
  });
  await allotNidhiShares(checkerActor, matrix, shareApp.id, day, resHash, allotDec.id);

  const distDir = mkdtempSync('.next-nidhi-dep-e2e-');
  const nextBin = require.resolve('next/dist/bin/next');
  const serverProc = spawn(process.execPath, [nextBin, 'dev', '--webpack', '-p', String(port), '-H', '127.0.0.1'], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      NEXT_DIST_DIR: distDir,
      NIDHI_CUSTOMER_WORKSPACE: 'local_demo',
      NIDHI_ISOLATED_TEST_MODE: '1',
      NIDHI_TENANT_ID: tenantId,
      NIDHI_ORIGIN: origin,
      NIDHI_POLICY_MAKER_ID: maker.id,
      NIDHI_POLICY_CHECKER_ID: checker.id,
      NIDHI_SANDBOX_LEDGER_MATRIX_SHA256: sha256,
      AUTH_URL: origin,
      NEXTAUTH_URL: origin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const serverLogs: string[] = [];
  serverProc.stdout?.on('data', (c) => serverLogs.push(String(c)));
  serverProc.stderr?.on('data', (c) => serverLogs.push(String(c)));
  t.after(async () => {
    await manageBrowserServer(serverProc, distDir)();
    await prisma.$disconnect();
  });
  await waitForServer(`${origin}/nidhi/login`, serverProc, () => serverLogs.slice(-30).join(''), 180_000);

  const browser = await chromium.launch({ headless: true });
  const copy = getDictionarySync('en').nidhi;
  const d = copy.dep;

  const consoleErrors: string[] = [];
  const http500s: string[] = [];

  try {
    const makerCtx: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const checkerCtx: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const mkPage: Page = await makerCtx.newPage();
    const ckPage: Page = await checkerCtx.newPage();

    for (const pg of [mkPage, ckPage]) {
      pg.on('pageerror', (err) => consoleErrors.push(err.message));
      pg.on('response', (res) => {
        if (res.status() >= 500) http500s.push(`${res.status()} ${res.url()}`);
      });
    }

    await Promise.all([
      loginNidhi(mkPage, origin, 'dep_maker', passwordPlain),
      loginNidhi(ckPage, origin, 'dep_checker', passwordPlain),
    ]);

    // Member 360 initial state (D-S08 blocked for FD/RD product configuration)
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_MEMBERS_PATH}?branch=${branch.id}&view=profile&memberId=${encodeURIComponent(member.id)}`);
    await mkPage.getByText(member.memberNumber).first().waitFor({ timeout: 20_000 });
    await shot(mkPage, 'ds08-member360-blocked');

    // J1: Deposits Overview (D-S01) & Readiness (D-S02)
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}`);
    await mkPage.getByText(d.activeFdSchemesLabel).first().waitFor({ timeout: 20_000 });
    await shot(mkPage, 'ds01-overview-initial');

    await mkPage.getByRole('button', { name: d.manageSchemesBtn }).first().click();
    await mkPage.getByText(d.setupChecklistTitle).first().waitFor();
    await shot(mkPage, 'ds02-readiness');

    // Policy Revision (D-S03): Maker saves draft + submits
    await mkPage.getByRole('tab', { name: d.subPolicy }).click();
    await mkPage.getByText(d.policyEditorTitle).first().waitFor();
    await waitForPost(mkPage, 'submitPolicyRevision', () => mkPage.getByRole('button', { name: d.submitForReviewBtn }).click());
    await shot(mkPage, 'ds03-policy-submitted');

    // Checker approves Policy Revision (D-S07)
    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=review`);
    await waitForPost(ckPage, 'reviewPolicyRevision', () => ckPage.getByRole('button', { name: d.approvePublishBtn }).first().click());

    // 7-Step Scheme Builder (D-S05): Maker creates FD scheme and submits
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=builder&kind=FD`);
    await mkPage.getByText(d.schemeBuilderTitle).first().waitFor();
    await shot(mkPage, 'ds05-builder-fd-step1');
    await mkPage.getByRole('tab', { name: new RegExp(d.stepPreviewSubmit, 'i') }).click();
    await waitForPost(mkPage, 'submitSchemeVersion', () => mkPage.getByRole('button', { name: d.submitForReviewBtn }).click());

    // Checker approves FD scheme (D-S07)
    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=review`);
    await ckPage.getByRole('button', { name: d.approvePublishBtn }).first().waitFor();
    await shot(ckPage, 'ds07-checker-review');
    await waitForPost(ckPage, 'reviewSchemeVersion', () => ckPage.getByRole('button', { name: d.approvePublishBtn }).first().click());

    // 7-Step Scheme Builder (D-S05): Maker creates RD scheme + submits + Checker approves
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=builder&kind=RD`);
    await mkPage.getByRole('tab', { name: new RegExp(d.stepPreviewSubmit, 'i') }).click();
    await waitForPost(mkPage, 'submitSchemeVersion', () => mkPage.getByRole('button', { name: d.submitForReviewBtn }).click());

    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=review`);
    await waitForPost(ckPage, 'reviewSchemeVersion', () => ckPage.getByRole('button', { name: d.approvePublishBtn }).first().click());

    // D-S06: RD Maturity Chart Import (39 cells) + Checker Verify
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=charts`);
    await waitForPost(mkPage, 'stageChartImport', () => mkPage.getByRole('button', { name: d.loadWorkbookChartBtn }).click());
    await shot(mkPage, 'ds06-chart-reconciliation');

    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=charts`);
    await ckPage.locator('input').last().fill('Verified 39-cell comparison against SIMPLE_ACTUAL_365');
    await waitForPost(ckPage, 'reviewChartImport', () => ckPage.getByRole('button', { name: d.verifyChartBtn }).click());

    // D-S04 Scheme Catalogue
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=catalogue`);
    await shot(mkPage, 'ds04-scheme-catalogue');

    // Member 360 now eligible! (D-S08 enabled)
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_MEMBERS_PATH}?branch=${branch.id}&view=profile&memberId=${encodeURIComponent(member.id)}`);
    await mkPage.getByText(member.memberNumber).first().waitFor();
    await shot(mkPage, 'ds08-member360-eligible');

    // J2: Open FD Wizard (D-S09) -> Quote -> Submit -> Checker Approve & Stage & Fund -> Active + Certificate
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&member=${encodeURIComponent(member.id)}&kind=FD`);
    await mkPage.getByText(d.openDepositWizardTitle).first().waitFor();
    await mkPage.getByRole('button', { name: new RegExp(d.stepTermsQuote, 'i') }).click();
    await waitForPost(mkPage, 'quoteDeposit', () => mkPage.getByRole('button', { name: d.getServerQuoteBtn }).click());
    await mkPage.getByText(d.quoteValidUntilLabel).first().waitFor();
    await shot(mkPage, 'ds09-open-fd-wizard');
    await mkPage.getByRole('button', { name: new RegExp(d.stepReviewSubmit, 'i') }).click();
    await mkPage.locator('input[type="checkbox"]').check();
    await waitForPost(mkPage, 'submitDepositApplication', () => mkPage.getByRole('button', { name: d.submitApplicationBtn }).click());
    await shot(mkPage, 'ds10-fd-submitted');

    // Checker opens Applications -> opens Account 360 -> approves
    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=applications`);
    await ckPage.locator('table tbody button').first().click();
    await waitForPost(ckPage, 'reviewDepositApplication', () => ckPage.getByRole('button', { name: copy.approveButton }).first().click());

    // Maker stages Sandbox Bank Credit on approved FD -> Checker confirms & activates -> Issue Certificate (D-S12, D-S16)
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=accounts`);
    await mkPage.locator('table tbody button').first().click();
    await waitForPost(mkPage, 'stageDepositFunding', () => mkPage.getByRole('button', { name: d.stageFundingBtn }).click());
    await shot(mkPage, 'ds11-sandbox-bank-staged');

    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=accounts`);
    await ckPage.locator('table tbody button').first().click();
    await waitForPost(ckPage, 'confirmAndFundDeposit', () => ckPage.getByRole('button', { name: d.confirmFundBtn }).click());

    // Maker issues & reprints FD Certificate (D-S12, D-S16)
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=accounts`);
    await mkPage.locator('table tbody button').first().click();
    await waitForPost(mkPage, 'issueOrReprintFdCertificate', () => mkPage.getByRole('button', { name: d.issueCertBtn }).click());
    await mkPage.getByRole('button', { name: d.reprintCertBtn }).waitFor({ timeout: 20_000 });
    await waitForPost(mkPage, 'issueOrReprintFdCertificate', () => mkPage.getByRole('button', { name: d.reprintCertBtn }).click());
    await mkPage.getByText(/Reprint #1/).first().waitFor({ timeout: 15_000 });
    await shot(mkPage, 'ds12-ds16-fd-active-cert');

    // J3: Open RD Wizard (D-S09) -> Submit -> Checker Approve -> Checker Collect Instalment -> Issue Passbook (D-S13)
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&member=${encodeURIComponent(member.id)}&kind=RD`);
    await mkPage.getByRole('button', { name: new RegExp(d.stepTermsQuote, 'i') }).click();
    await waitForPost(mkPage, 'quoteDeposit', () => mkPage.getByRole('button', { name: d.getServerQuoteBtn }).click());
    await mkPage.getByText(d.quoteValidUntilLabel).first().waitFor();
    await mkPage.getByRole('button', { name: new RegExp(d.stepReviewSubmit, 'i') }).click();
    await mkPage.locator('input[type="checkbox"]').check();
    await waitForPost(mkPage, 'submitDepositApplication', () => mkPage.getByRole('button', { name: d.submitApplicationBtn }).click());

    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=applications`);
    await ckPage.locator('table tbody button').first().click();
    await waitForPost(ckPage, 'reviewDepositApplication', () => ckPage.getByRole('button', { name: copy.approveButton }).first().click());

    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=rd`);
    await ckPage.locator('table tbody button').first().click();
    await waitForPost(ckPage, 'postRdReceipt', () => ckPage.getByRole('button', { name: d.collectInstallmentBtn }).click());
    await ckPage.getByText('PAID').first().waitFor({ timeout: 15_000 });
    await shot(ckPage, 'ds13-rd-account-360');

    // J4: Interest & Payouts (D-S14) & Maturity Quote (D-S15)
    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=payouts`);
    await waitForPost(ckPage, 'runDepositAccrualBatch', () => ckPage.getByRole('button', { name: d.accrualDryRunBtn }).click());
    await shot(ckPage, 'ds14-interest-accrual-payouts');

    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=maturity`);
    await mkPage.getByRole('button', { name: d.quoteSettlementBtn }).click();
    const settleDialog = mkPage.getByRole('dialog');
    await settleDialog.getByLabel(copy.customerTraceKindLabel).selectOption('DECEASED_CLAIM');
    await settleDialog.getByLabel(copy.uiClaimantNameLabel).fill('Training Nominee');
    await settleDialog.getByLabel(copy.uiClaimantRelationLabel).fill('SPOUSE');
    await waitForPost(mkPage, 'quoteSettlement', () => settleDialog.getByRole('button', { name: d.quoteSettlementBtn }).click());
    await mkPage.getByText(/Quote #|Quote/i).first().waitFor({ timeout: 15_000 });
    await shot(mkPage, 'ds15-maturity-closure');

    // J5: Verify Loan Schemes lives cleanly under Secured Lending
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_LENDING_PATH}?branch=${branch.id}`);
    await mkPage.getByRole('tab', { name: new RegExp(copy.lendingTermsTitle, 'i') }).click();
    await shot(mkPage, 'j5-lending-schemes-location');

    // J6: Reports & Legacy Migration (D-S17) + Responsive checkpoints
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=reports`);
    await mkPage.getByRole('button', { name: d.dryRunMigrationBtn }).click();
    const migDialog = mkPage.getByRole('dialog');
    await migDialog.locator('textarea').fill('externalRef,memberNumber,kind,openedOn,tenureMonths,principalOrMonthly,annualRate,maskedIdentity\nLEGACY-FD-01,MEM-0001,FD,2026-04-02,12,50000.00,9.50,');
    await waitForPost(mkPage, 'dryRunLegacyMigration', () => migDialog.getByRole('button', { name: d.dryRunMigrationBtn }).click());
    await shot(mkPage, 'ds17-reports-legacy-migration');

    // Overview after full lifecycle (D-S18) + Responsive 360px/768px check
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}`);
    await shot(mkPage, 'ds18-overview-final');

    for (const width of [1440, 1024, 768, 360]) {
      await mkPage.setViewportSize({ width, height: 860 });
      await mkPage.waitForTimeout(200);
      const overflow = await mkPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      assert.equal(overflow, false, `Horizontal overflow at ${width}px viewport`);
      if (width === 360) await shot(mkPage, 'responsive-360px');
    }

    assert.deepEqual(consoleErrors, [], `Browser console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(http500s, [], `HTTP 500s: ${http500s.join('; ')}`);

    await makerCtx.close();
    await checkerCtx.close();
  } catch (err) {
    console.error('[Browser E2E Debug] consoleErrors=', consoleErrors, 'http500s=', http500s, 'err=', err);
    throw err;
  } finally {
    await browser.close();
  }
});
