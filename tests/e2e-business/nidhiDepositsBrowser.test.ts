import { seedApprovedShareCapital } from './helpers/shareholderFixtures';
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
import { NIDHI_CLAIM_TAX_REALLOCATION_FLAG } from '@/lib/nidhi/deposits/claimTaxReallocation';
import { NIDHI_V2_LEGACY_TAX_RECONCILIATION_FLAG } from '@/lib/nidhi/deposits/legacyTaxReview';
import { NIDHI_V2_DEATH_CLAIM_FLAG, NIDHI_V2_EXCEPTIONAL_DEATH_CLAIM_FLAG, NIDHI_V2_EXTENDED_DEATH_CLAIM_FLAG, NIDHI_V2_MULTI_BENEFICIARY_TAX_FLAG } from '../../lib/nidhi/deposits/deathClaimsV2';
import { calculateDepositPreview, depositQuoteHash } from '../../lib/nidhi/deposits/calculation';
import { depositProductTermsV2 } from '../../lib/nidhi/deposits/terms';

const SCREENSHOT_DIR = process.env.NIDHI_DEPOSITS_SCREENSHOT_DIR ?? join(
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
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
      if (new URL(url).pathname === NIDHI_CUSTOMER_DEPOSITS_PATH) {
        await page.locator('[data-deposits-hydrated="1"]').waitFor({ timeout: 120_000 });
      }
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
  return res;
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`), animations: 'disabled', fullPage: true });
}

function calculateQuoteButton(page: Page, label: string) {
  return page.getByRole('button', { name: label, exact: true }).and(page.locator('.nidhi-action--primary-pill'));
}

test('FD & RD Deposit Lifecycle End-to-End Chromium Suite (J1-J6, Dual Maker & Checker, Responsive)', { timeout: Number(process.env.NIDHI_DEPOSITS_BROWSER_TIMEOUT_MS ?? 360_000) }, async (t) => {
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
  const testConfig = join(distDir, 'tsconfig.json');
  writeFileSync(testConfig, JSON.stringify({ extends: '../tsconfig.json' }));
  const nextBin = require.resolve('next/dist/bin/next');
  const serverProc = spawn(process.execPath, [nextBin, 'dev', '--webpack', '-p', String(port), '-H', '127.0.0.1'], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      NEXT_DIST_DIR: distDir,
      NEXT_TEST_TSCONFIG: testConfig,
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
    await mkPage.getByRole('button', { name: copy.uiNewPolicyRevision }).click();
    const policyEditor = mkPage.getByRole('dialog');
    await policyEditor.getByLabel(d.maxRatePctLabel).fill('12.50');
    await policyEditor.getByLabel(d.maxLiabilityCapLabel).fill('10000000.00');
    await waitForPost(mkPage, 'submitPolicyRevision', () => policyEditor.getByRole('button', { name: d.submitForReviewBtn }).click());
    await shot(mkPage, 'ds03-policy-submitted');

    // Checker approves Policy Revision (D-S07)
    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=review`);
    await ckPage.getByRole('button', { name: d.subReview, exact: true }).click();
    const reviewDialog = ckPage.getByRole('dialog');
    await waitForPost(ckPage, 'reviewPolicyRevision', () => reviewDialog.getByRole('button', { name: d.approvePublishBtn }).click());

    async function submitScheme(kind: 'FD' | 'RD') {
      const editor = mkPage.getByRole('dialog', { name: kind === 'FD' ? copy.uiNewFdScheme : copy.uiNewRdScheme });
      await editor.getByLabel(d.schemeNameLabel).fill(`Synthetic ${kind} lifecycle`);
      await editor.getByLabel(d.schemeCodeLabel).fill(`browser-${kind.toLowerCase()}`);
      if (kind === 'FD') await shot(mkPage, 'ds05-builder-fd-step1');
      await editor.getByRole('button', { name: d.stepRatesCalc }).click();
      await editor.getByRole('table').locator('tbody tr').first().getByRole('textbox').last().fill('8.00');
      await editor.getByRole('button', { name: d.stepPreviewSubmit }).click();
      await waitForPost(mkPage, 'submitSchemeVersion', () => editor.getByRole('button', { name: d.submitForReviewBtn }).click());
    }

    // 7-Step Scheme Builder (D-S05): Maker creates FD scheme and submits
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=builder&kind=FD`);
    await submitScheme('FD');

    // Checker approves FD scheme (D-S07)
    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=review`);
    await ckPage.getByRole('button', { name: d.subReview, exact: true }).click();
    await shot(ckPage, 'ds07-checker-review');
    await waitForPost(ckPage, 'reviewSchemeVersion', () => reviewDialog.getByRole('button', { name: d.approvePublishBtn }).click());

    // 7-Step Scheme Builder (D-S05): Maker creates RD scheme + submits + Checker approves
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=builder&kind=RD`);
    await submitScheme('RD');

    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=review`);
    await ckPage.getByRole('button', { name: d.subReview, exact: true }).click();
    await waitForPost(ckPage, 'reviewSchemeVersion', () => reviewDialog.getByRole('button', { name: d.approvePublishBtn }).click());

    // D-S06: RD Maturity Chart Import (39 cells) + Checker Verify
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=charts`);
    await mkPage.getByRole('button', { name: d.stageChartBtn }).click();
    await waitForPost(mkPage, 'stageChartImport', () => mkPage.getByRole('dialog').getByRole('button', { name: d.loadWorkbookChartBtn }).click());
    await shot(mkPage, 'ds06-chart-reconciliation');

    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=charts`);
    await ckPage.getByLabel(d.reviewNotesLabel).fill('Verified 39-cell comparison against SIMPLE_ACTUAL_365');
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
    await waitForPost(mkPage, 'quoteDeposit', () => calculateQuoteButton(mkPage, d.getServerQuoteBtn).click());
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
    await waitForPost(mkPage, 'quoteDeposit', () => calculateQuoteButton(mkPage, d.getServerQuoteBtn).click());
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

    // A real Maker upload and a separate Checker review use the approved V2 account nominee.
    const claimScope = { tenantId, appType, branchId: branch.id };
    const originalFd = await prisma.nidhiDepositAccount.findFirstOrThrow({
      where: { ...claimScope, memberProfileId: member.id, kind: 'FD', status: 'active' },
      include: { productVersion: true },
    });
    const claimTerms = depositProductTermsV2.parse({
      currency: 'INR', minimumMonths: 12, maximumMonths: 12, minimumAmount: '1000', maximumAmount: '100000',
      rateBands: [{ minMonths: 12, maxMonths: 12, minAmount: '1000', maxAmount: '100000', annualRate: '8' }],
      calculation: 'DEPOSIT_V2', calculationEngineVersion: 'DEPOSIT_V2', kind: 'FD', rateBasis: 'NOMINAL_ANNUAL_PCT',
      interestMethod: 'SIMPLE', dayCountConvention: 'ACTUAL_365', compoundingFrequency: 'NONE', payoutFrequency: 'MATURITY',
      contributionFrequency: 'LUMP_SUM', firstContribution: 'OPENING', rounding: 'HALF_UP', monthEnd: 'CLAMP',
      partialContributions: false, earlyContributions: false, lateContributions: false,
      calendar: { version: 'browser-claim-calendar', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
      closurePolicyRef: 'browser-fixture-closure', taxPolicyRef: 'browser-fixture-tax', disclosureVersionRef: 'browser-fixture-disclosure',
    });
    const claimQuote = calculateDepositPreview(claimTerms, { openedOn: day, tenureMonths: 12, amount: '10000' });
    const claimVersion = await prisma.nidhiDepositProductVersion.create({ data: {
      ...claimScope, productId: originalFd.productVersion.productId, limitsId: originalFd.productVersion.limitsId,
      versionCode: 'v2-claim-browser', effectiveFrom: date, effectiveTo: new Date(claimQuote.maturityDate),
      terms: claimTerms, evidenceHash: h('v2-claim-browser'), status: 'RETIRED', makerId: maker.id, checkerId: checker.id, approvedAt: new Date(),
    } });
    const claimFd = await prisma.nidhiDepositAccount.create({ data: {
      ...claimScope, kind: 'FD', status: 'active', memberProfileId: member.id, productVersionId: claimVersion.id,
      shareTermsId: originalFd.shareTermsId, eligibleShareCount: originalFd.eligibleShareCount, accountNumber: 'v2-claim-browser',
      requestKey: 'v2-claim-browser', openedOn: date, maturityDate: new Date(claimQuote.maturityDate), tenureMonths: 12,
      contractedAmount: '10000.00', annualRate: claimQuote.annualRate, quoteHash: depositQuoteHash(claimVersion.id, claimQuote),
      evidenceHash: h('v2-claim-browser'), nomineeRevision: 'v2-claim-browser', makerId: maker.id, checkerId: checker.id, approvedAt: new Date(),
    } });
    const nominee = await prisma.nidhiMemberNominee.create({ data: {
      ...claimScope, memberProfileId: member.id, depositAccountId: claimFd.id, scopeType: 'ACCOUNT', revision: 'v2-claim-browser',
      nomineeNumber: 1, nomineeName: 'Browser Nominee', relationship: 'Sibling', sharePct: 100, nomineeRef: 'browser-nominee',
      declarationAccepted: true, effectiveFrom: date, evidenceHash: h('v2-claim-nominee'), status: 'VERIFIED',
      makerId: maker.id, checkerId: checker.id, verifiedAt: date,
    } });
    await prisma.appSetting.create({ data: { tenantId, key: NIDHI_V2_DEATH_CLAIM_FLAG, value: '1', group: 'features' } });
    const maturityPage = `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=maturity`;
    await gotoStable(mkPage, maturityPage);
    await mkPage.getByRole('button', { name: copy.uiV2DeathSubmit }).click();
    const createClaim = mkPage.getByRole('dialog', { name: copy.uiV2DeathSubmit });
    assert.equal(await createClaim.getByLabel(copy.uiClaimEntitlementKind).count(), 0);
    await createClaim.getByLabel(copy.customerNomineesTitle).selectOption(nominee.id);
    await createClaim.getByLabel(copy.uiV2DeathDate).fill(day);
    await createClaim.getByLabel(copy.uiV2DeathBankReference).fill('browser-claim-transfer');
    for (const label of [copy.uiV2DeathCertificate, copy.uiV2DeathIdentity, copy.uiV2DeathEntitlement, copy.uiV2DeathDestination]) {
      await createClaim.getByLabel(label, { exact: true }).setInputFiles({
        name: 'synthetic-proof.pdf', mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n% ${label}\n%%EOF\n`),
      });
    }
    await waitForPost(mkPage, 'proposeV2DeathClaim', () => createClaim.getByRole('button', { name: copy.uiV2DeathSubmit }).click());
    await gotoStable(ckPage, maturityPage);
    await ckPage.getByRole('row').filter({ hasText: claimFd.accountNumber }).getByRole('button', { name: copy.uiV2DeathReview }).click();
    const reviewClaim = ckPage.getByRole('dialog', { name: copy.uiV2DeathReview });
    await reviewClaim.getByRole('link', { name: copy.uiV2DeathCertificate }).waitFor();
    await shot(ckPage, 'v2-death-claim-checker-review');
    await reviewClaim.getByLabel(copy.notesLabel).fill('Reviewed all four synthetic evidence documents.');
    await waitForPost(ckPage, 'reviewV2DeathClaim', () => reviewClaim.getByRole('button', { name: copy.approveButton, exact: true }).click());
    assert.equal(await prisma.nidhiDepositDeathClaim.count({ where: { ...claimScope, accountId: claimFd.id, status: 'APPROVED' } }), 1);
    await prisma.appSetting.createMany({ data: [NIDHI_V2_EXTENDED_DEATH_CLAIM_FLAG, NIDHI_V2_EXCEPTIONAL_DEATH_CLAIM_FLAG,
      NIDHI_V2_MULTI_BENEFICIARY_TAX_FLAG, NIDHI_V2_LEGACY_TAX_RECONCILIATION_FLAG, NIDHI_CLAIM_TAX_REALLOCATION_FLAG]
      .map(key => ({ tenantId, key, value: '1', group: 'features' })) });
    await gotoStable(mkPage, maturityPage);
    await mkPage.getByRole('button', { name: copy.uiV2DeathSubmit }).click();
    const claimKind = createClaim.getByLabel(copy.uiClaimEntitlementKind);
    await claimKind.selectOption('SURVIVOR');
    await createClaim.getByLabel(copy.uiClaimAuthorityEvidence).waitFor();
    await claimKind.selectOption('LEGAL_HEIR');
    await createClaim.getByLabel(copy.uiClaimWithholding).check();
    await createClaim.getByLabel(copy.uiClaimPanEvidence).waitFor();
    await createClaim.getByLabel(copy.uiClaimTaxReviewEvidence).waitFor();
    await shot(mkPage, 'v2-legal-heir-withholding-intake');
    await claimKind.selectOption('RESOLUTION');
    await createClaim.getByRole('checkbox', { name: copy.uiClaimMaturityEvidence }).check();
    await createClaim.getByRole('button', { name: copy.uiClaimAddPayee }).click();
    await createClaim.getByRole('button', { name: copy.uiClaimAddPayee }).click();
    assert.equal(await createClaim.getByRole('button', { name: copy.uiClaimRemovePayee }).count(), 2);
    await createClaim.getByRole('button', { name: copy.uiClaimRemovePayee }).first().click();
    assert.equal(await createClaim.getByRole('button', { name: copy.uiClaimRemovePayee }).count(), 1);
    await createClaim.getByLabel(copy.uiClaimGrossEntitlement).waitFor();
    await createClaim.getByLabel(copy.grossInterest, { exact: true }).waitFor();
    await createClaim.getByLabel(copy.uiClaimPanEvidence).waitFor();
    await shot(mkPage, 'v2-resolved-beneficiaries-maturity-intake');
    await createClaim.getByRole('button', { name: copy.uiClose }).click();

    // J5: Verify Loan Schemes lives cleanly under Secured Lending
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_LENDING_PATH}?branch=${branch.id}`);
    await mkPage.getByRole('tab', { name: new RegExp(copy.lendingTermsTitle, 'i') }).click();
    await shot(mkPage, 'j5-lending-schemes-location');

    // J6: Reports & Legacy Migration (D-S17) + Responsive checkpoints
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=reports`);
    await waitForPost(mkPage, 'listClaimTaxReallocations', () => mkPage.getByRole('button', { name: copy.uiClaimTaxLoad }).click());
    await waitForPost(mkPage, 'listLegacyTaxReviews', () => mkPage.getByRole('button', { name: copy.uiLegacyTaxLoad }).click());
    await mkPage.getByRole('button', { name: d.dryRunMigrationBtn }).click();
    const migDialog = mkPage.getByRole('dialog');
    await migDialog.locator('textarea').fill('externalRef,memberNumber,kind,openedOn,tenureMonths,principalOrMonthly,annualRate,maskedIdentity\nLEGACY-FD-01,MEM-0001,FD,2026-04-02,12,50000.00,9.50,');
    await waitForPost(mkPage, 'dryRunLegacyMigration', () => migDialog.getByRole('button', { name: d.dryRunMigrationBtn }).click());
    await shot(mkPage, 'ds17-reports-legacy-migration');

    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=builder&kind=FD`);
    const v2Editor = mkPage.getByRole('dialog', { name: copy.uiNewFdScheme });
    await v2Editor.getByLabel(d.schemeNameLabel).fill('V2 browser FD');
    await v2Editor.getByLabel(d.schemeCodeLabel).fill('v2-browser-fd');
    await v2Editor.getByRole('button', { name: d.stepRatesCalc }).click();
    await v2Editor.getByLabel(copy.uiDepositInterestEngine).selectOption('DEPOSIT_V2');
    await v2Editor.getByRole('table').locator('tbody tr').first().getByRole('textbox').last().fill('8.00');
    const payout = v2Editor.getByLabel(d.payoutFrequencyLabel);
    await payout.selectOption('HALF_YEARLY');
    await v2Editor.getByLabel(copy.uiCompoundFrequency).selectOption('QUARTERLY');
    assert.equal(await payout.inputValue(), 'MATURITY');
    assert.equal(await payout.isDisabled(), true);

    await v2Editor.getByRole('button', { name: d.stepPreviewSubmit }).click();
    const referenceLabels = [copy.uiV2CalendarVersion, d.closurePolicyRefLabel, d.taxPolicyRefLabel, d.disclosureRefLabel];
    const referenceNotice = copy.uiV2MissingReferences.replace('{fields}', referenceLabels.join(', '));
    await v2Editor.getByRole('alert').filter({ hasText: referenceNotice }).waitFor();
    assert.equal(await v2Editor.getByText(d.readyBadge, { exact: true }).count(), 0);
    assert.equal(await v2Editor.getByRole('button', { name: copy.uiRefreshIllustration }).isDisabled(), true);
    assert.equal(await v2Editor.getByRole('button', { name: d.saveDraftBtn }).isDisabled(), true);
    assert.equal(await v2Editor.getByRole('button', { name: d.submitForReviewBtn }).isDisabled(), true);
    await v2Editor.getByRole('button', { name: d.stepClosureMaturity }).click();
    await v2Editor.getByLabel(copy.uiClosurePolicyModeLabel).selectOption('CLIENT_CUSTOM_SLAB');
    await v2Editor.getByRole('button', { name: copy.uiLoadClientSlabPresetBtn }).click();
    assert.equal(await v2Editor.getByLabel(copy.uiSourceRate).inputValue(), '10.25');
    await waitForPost(mkPage, 'previewInternalFd', () => v2Editor.getByRole('button', { name: copy.uiInternalSlabs }).click());
    for (const rate of ['2.550000%', '5.100000%', '7.650000%', '8.250000%']) {
      await v2Editor.getByText(rate, { exact: true }).waitFor();
    }
    await shot(mkPage, 'internal-fd-slabs');
    await v2Editor.getByRole('textbox', { name: copy.uiPreviewPrincipal, exact: true }).fill('2000');
    assert.equal(await v2Editor.getByText('2.550000%', { exact: true }).count(), 0);
    assert.equal(await v2Editor.getByLabel(copy.uiRateInterpretation).inputValue(), 'PENDING_CLIENT_CONFIRMATION');
    const references = ['browser-fixture-calendar', 'unverified-closure-reference',
      'unverified-withholding-reference', 'unverified-disclosure-reference'];
    for (const [index, label] of referenceLabels.entries()) {
      await v2Editor.getByLabel(label).fill(references[index]);
    }
    await v2Editor.getByRole('button', { name: d.stepPreviewSubmit }).click();
    const proposedClosure = new Date(date);
    proposedClosure.setUTCDate(proposedClosure.getUTCDate() + 200);
    await v2Editor.getByLabel(copy.uiPreviewClosureDate).fill(proposedClosure.toISOString().slice(0, 10));
    await v2Editor.locator('.nidhi-kpi-tile').filter({ hasText: d.payoutFrequencyLabel })
      .getByText(copy.uiFreqMaturity, { exact: true }).waitFor();
    const fdPreview = await waitForPost(mkPage, 'previewDepositScheme', () =>
      v2Editor.getByRole('button', { name: copy.uiRefreshIllustration }).click());
    assert.equal(fdPreview.request().postDataJSON().input.terms.payoutFrequency, 'MATURITY');
    await v2Editor.getByText(copy.uiClosureStatutoryUnavailable, { exact: true }).waitFor();
    await shot(mkPage, 'v2-closure-draft-review-hold');

    // A validation error stays visible in the dialog and the maker can correct it.
    await v2Editor.getByRole('button', { name: d.stepClosureMaturity }).click();
    await v2Editor.getByLabel(copy.uiV2CalendarVersion).fill('invalid reference');
    const [failedSave] = await Promise.all([
      mkPage.waitForResponse(response => response.request().method() === 'POST' &&
        response.request().postDataJSON()?.command === 'saveSchemeDraft'),
      v2Editor.getByRole('button', { name: d.saveDraftBtn }).click(),
    ]);
    assert.equal(failedSave.status(), 400);
    const saveError = v2Editor.getByRole('alert').filter({ hasText: 'NIDHI_DEPOSIT_COMMAND_INVALID' });
    await saveError.waitFor();
    assert.equal(await saveError.evaluate(element => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    }), true);
    await v2Editor.getByLabel(copy.uiV2CalendarVersion).fill(references[0]);
    await waitForPost(mkPage, 'saveSchemeDraft', () => v2Editor.getByRole('button', { name: d.saveDraftBtn }).click());
    await v2Editor.waitFor({ state: 'hidden' });
    const fdDraft = await prisma.nidhiDepositProductVersion.findFirstOrThrow({
      where: { ...claimScope, status: 'DRAFT', product: { code: 'v2-browser-fd' } },
    });
    const fdDraftTerms = depositProductTermsV2.parse(fdDraft.terms);
    assert.equal(fdDraftTerms.payoutFrequency, 'MATURITY');

    const fdCatalogueUrl = `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=catalogue`;
    await gotoStable(mkPage, fdCatalogueUrl);
    const fdSchemeRow = mkPage.getByRole('row').filter({ hasText: fdDraft.versionCode, has: mkPage.getByText('V2 browser FD', { exact: true }) });
    await fdSchemeRow.getByRole('button', { name: copy.uiEdit, exact: true }).click();
    const fdDraftEditor = mkPage.getByRole('dialog');
    await fdDraftEditor.getByRole('button', { name: d.stepPreviewSubmit }).click();
    await waitForPost(mkPage, 'submitSchemeVersion', () => fdDraftEditor.getByRole('button', { name: d.submitForReviewBtn }).click());
    await fdDraftEditor.waitFor({ state: 'hidden' });

    await gotoStable(mkPage, fdCatalogueUrl);
    await fdSchemeRow.getByRole('button', { name: d.cloneAsNewVersionBtn }).click();
    const fdCloneEditor = mkPage.getByRole('dialog', { name: `${d.cloneAsNewVersionBtn} · V2 browser FD` });
    const cloned = await waitForPost(mkPage, 'saveSchemeDraft', () => fdCloneEditor.getByRole('button', { name: d.saveDraftBtn }).click());
    assert.equal(cloned.request().postDataJSON().draft.versionId, undefined);
    const [submittedVersion, clonedDraft] = await Promise.all([
      prisma.nidhiDepositProductVersion.findUniqueOrThrow({ where: { id: fdDraft.id } }),
      prisma.nidhiDepositProductVersion.findFirstOrThrow({ where: { ...claimScope, productId: fdDraft.productId, status: 'DRAFT' } }),
    ]);
    assert.equal(submittedVersion.status, 'SUBMITTED');
    assert.deepEqual(depositProductTermsV2.parse(clonedDraft.terms).closureChartDraft, fdDraftTerms.closureChartDraft);

    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${branch.id}&tab=schemes&sub=builder&kind=RD`);
    const rdEditor = mkPage.getByRole('dialog', { name: copy.uiNewRdScheme });
    await rdEditor.getByLabel(d.schemeNameLabel).fill('V2 browser RD');
    await rdEditor.getByLabel(d.schemeCodeLabel).fill('v2-browser-rd');
    await rdEditor.getByRole('button', { name: d.stepRatesCalc }).click();
    await rdEditor.getByLabel(copy.uiDepositInterestEngine).selectOption('DEPOSIT_V2');
    await rdEditor.getByRole('table').locator('tbody tr').first().getByRole('textbox').last().fill('8.00');
    await rdEditor.getByRole('button', { name: d.stepClosureMaturity }).click();
    for (const [index, label] of referenceLabels.entries()) {
      await rdEditor.getByLabel(label).fill(references[index]);
    }
    await rdEditor.getByRole('button', { name: d.stepPreviewSubmit }).click();
    await waitForPost(mkPage, 'previewDepositScheme', () =>
      rdEditor.getByRole('button', { name: copy.uiRefreshIllustration }).click());
    await waitForPost(mkPage, 'saveSchemeDraft', () => rdEditor.getByRole('button', { name: d.saveDraftBtn }).click());
    await rdEditor.waitFor({ state: 'hidden' });
    const rdDraft = await prisma.nidhiDepositProductVersion.findFirstOrThrow({
      where: { ...claimScope, status: 'DRAFT', product: { code: 'v2-browser-rd' } },
    });
    assert.equal(depositProductTermsV2.parse(rdDraft.terms).kind, 'RD');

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
