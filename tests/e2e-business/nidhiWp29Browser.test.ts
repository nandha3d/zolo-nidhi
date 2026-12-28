import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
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
import { ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import { getDictionarySync } from '../../lib/i18n';
import {
  getNidhiEdition,
  NIDHI_CUSTOMER_APP_PATH,
  NIDHI_CUSTOMER_APPROVALS_PATH,
  NIDHI_CUSTOMER_COMPLIANCE_PATH,
  NIDHI_CUSTOMER_REGULATORY_API_PATH,
  NIDHI_CUSTOMER_WORKSPACE_FLAG,
} from '../../lib/nidhi/edition';
import { computeRule14ReferenceDate } from '../../lib/nidhi/reports';
import { recordSandboxPolicyDecision, type NidhiPolicyActor } from '../../lib/nidhi/policyStore';
import {
  approveCompanyApplicabilityProfile,
  proposeClauseRevision,
  proposeCompanyApplicabilityProfile,
  publishRegulatoryBundle,
  reviewClauseRevision,
} from '../../lib/nidhi/regulatory/bundleService';
import { STARTER_STATUTORY_CLAUSES } from '../../lib/nidhi/regulatory/clauseCatalogue';
import { evaluateStatutoryCompliance, persistEvaluationSnapshotInTx } from '../../lib/nidhi/regulatory/evaluator';
import { importRegulatorySourceArtifact, reviewRegulatorySourceArtifact } from '../../lib/nidhi/regulatory/sourceLibrary';
import { buildVerifiedSourceRegister } from '../../lib/nidhi/regulatorySourceCatalogue';
import { computeSyntheticFixtureDigest, repairNidhiSyntheticFixtures } from '../../lib/nidhi/syntheticFixtureRepair';

const SCREENSHOT_DIR =
  process.env.NIDHI_V4_EVIDENCE_DIR
    ? join(process.env.NIDHI_V4_EVIDENCE_DIR, 'wp29')
    : join(process.cwd(), 'docs', 'nidhicore-complete-release', 'evidence', 'screenshots', 'wp29');

async function gotoStable(page: Page, url: string) {
  try {
    return await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('ERR_ABORTED')) throw err;
    await new Promise((r) => setTimeout(r, 300));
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
        await Promise.race([
          closed,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Next.js server did not close within 20 seconds')), 20_000);
            timeout.unref();
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
      await rm(distDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    })());
}

test('WP29 Statutory Regulatory Engine & S29-01..S29-07 Chromium E2E Suite', async (t) => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const port = Number(process.env.NIDHI_WP29_E2E_PORT ?? '3119');
  const origin = `http://127.0.0.1:${port}`;
  process.env.DEPLOYMENT_EDITION = 'NIDHI_CORE';
  process.env.NIDHI_ENVIRONMENT = 'sandbox';
  process.env.NIDHI_TENANT_ID = 'synthetic-wp29-ci';
  process.env.NIDHI_ORIGIN = origin;
  process.env.AUTH_URL = origin;
  process.env.NEXTAUTH_URL = origin;
  process.env.NIDHI_POLICY_MAKER_ID = 'wp29-maker-user';
  process.env.NIDHI_POLICY_CHECKER_ID = 'wp29-checker-user';
  process.env.NIDHI_CUSTOMER_WORKSPACE = 'local_demo';
  process.env.NIDHI_ISOLATED_TEST_MODE = '1';

  const edition = getNidhiEdition();
  assert.ok(edition);
  const tenantId = edition.tenantId;
  const appType = 'microlending';
  const day = formatBusinessDate(new Date());
  const rule14RefDate = computeRule14ReferenceDate(day);
  const passwordPlain = 'NidhiWp29Pass#2026';
  const passwordHash = await hash(passwordPlain, 10);

  await prisma.rateLimit.deleteMany({});
  await prisma.tenant.upsert({
    where: { id: tenantId },
    update: { status: 'active', deletedAt: null },
    create: { id: tenantId, slug: tenantId, name: 'Nidhi WP29 Regulatory E2E', status: 'active' },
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

  const checker = await prisma.user.upsert({
    where: { id: 'wp29-checker-user' },
    update: { tenantId, appType, role: 'superadmin', status: 'active', deletedAt: null, passwordHash },
    create: {
      id: 'wp29-checker-user',
      tenantId,
      appType,
      name: 'WP29 Checker',
      email: 'checker@wp29.local',
      phone: '9000030002',
      username: 'wp29_checker',
      passwordHash,
      role: 'superadmin',
      status: 'active',
    },
  });
  const branch = await prisma.branch.upsert({
    where: { id: 'wp29-branch-ho' },
    update: { tenantId, status: 'active', deletedAt: null, enabledModules: 'microlending', superadminId: checker.id },
    create: {
      id: 'wp29-branch-ho',
      tenantId,
      name: 'WP29 Head Office',
      code: 'WP29HO',
      status: 'active',
      enabledModules: 'microlending',
      superadminId: checker.id,
    },
  });
  await prisma.user.update({ where: { id: checker.id }, data: { branchId: branch.id } });
  const maker = await prisma.user.upsert({
    where: { id: 'wp29-maker-user' },
    update: { tenantId, appType, branchId: branch.id, role: 'admin', status: 'active', deletedAt: null, passwordHash },
    create: {
      id: 'wp29-maker-user',
      tenantId,
      appType,
      branchId: branch.id,
      name: 'WP29 Maker',
      email: 'maker@wp29.local',
      phone: '9000030001',
      username: 'wp29_maker',
      passwordHash,
      role: 'admin',
      status: 'active',
    },
  });

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType));
  await grantNidhiFinancialAuthority(
    { tenantId, appType, branchId: branch.id, userId: checker.id, role: 'superadmin' },
    { targetUserId: maker.id, authorityRole: 'maker', branchId: branch.id, reason: 'WP29 browser maker' },
  );
  const checkerGrant = await grantNidhiFinancialAuthority(
    { tenantId, appType, branchId: branch.id, userId: maker.id, role: 'superadmin' },
    { targetUserId: checker.id, authorityRole: 'checker', branchId: branch.id, reason: 'WP29 browser checker' },
  );
  // Seed explicit delegation for this sandbox simulation, as in the migrated WP29 suite.
  const grantsWhere = { tenantId_key: { tenantId, key: 'nidhi_authority_grants' } };
  const grantsRow = await prisma.appSetting.findUniqueOrThrow({ where: grantsWhere });
  const grants = JSON.parse(grantsRow.value) as Array<{ id: string; delegatedSourceApproval?: boolean }>;
  const sourceReviewerGrant = grants.find((grant) => grant.id === checkerGrant.id);
  assert.ok(sourceReviewerGrant);
  sourceReviewerGrant.delegatedSourceApproval = true;
  await prisma.appSetting.update({ where: grantsWhere, data: { value: JSON.stringify(grants) } });

  const makerActor: NidhiPolicyActor = { tenantId, appType, branchId: branch.id, userId: maker.id, role: 'admin' };
  const checkerActor: NidhiPolicyActor = { tenantId, appType, branchId: branch.id, userId: checker.id, role: 'superadmin' };

  // Seed historical legacy policy with invalid URL + pre-WP29 legacy decision without snapshot (for S29-07 + D07 test)
  const legacyBrokenPol = await prisma.nidhiPolicyVersion.create({
    data: {
      tenantId,
      appType,
      versionCode: 'DEMO-POL-LEGACY-WP29',
      legalEntityRef: 'synthetic-wp29',
      legalRegime: 'NIDHI_RULES_2014',
      sourceRegister: [{ ruleId: 'N01', url: 'https://example.invalid/legacy', section: 'Legacy Broken Link' }],
      evidenceHash: 'a'.repeat(64),
      appliesFrom: new Date('2023-01-01T00:00:00.000Z'),
      appliesUntil: new Date('2023-12-31T23:59:59.000Z'),
      makerId: maker.id,
      makerBranchId: branch.id,
      approval: {
        create: {
          checkerId: checker.id,
          checkerBranchId: branch.id,
          signedEvidenceHash: 'a'.repeat(64),
          approvedAt: new Date('2023-01-02T00:00:00.000Z'),
        },
      },
    },
  });
  const activePol = await prisma.nidhiPolicyVersion.create({
    data: {
      tenantId,
      appType,
      versionCode: 'WP29-POL-ACTIVE',
      legalEntityRef: 'synthetic-wp29',
      legalRegime: 'NIDHI_RULES_2014_AMENDED_2022',
      sourceRegister: buildVerifiedSourceRegister('Nidhi Rules 2014'),
      evidenceHash: computeSyntheticFixtureDigest('WP29-POL-ACTIVE', { active: true }),
      appliesFrom: new Date(Date.now() - 86_400_000),
      appliesUntil: new Date(Date.now() + 365 * 86_400_000),
      makerId: maker.id,
      makerBranchId: branch.id,
      approval: {
        create: {
          checkerId: checker.id,
          checkerBranchId: branch.id,
          signedEvidenceHash: computeSyntheticFixtureDigest('WP29-POL-ACTIVE-APP', { ok: true }),
          approvedAt: new Date(Date.now() - 3_600_000),
        },
      },
    },
  });
  await prisma.nidhiLendingPolicyTerms.create({
    data: {
      tenantId,
      appType,
      policyVersionId: activePol.id,
      collateralClass: 'GOLD',
      maxLtvPct: '75.00',
      maxTenureMonths: 12,
      maxRateSpreadPct: '6.00',
      memberExposureCap: '500000.00',
      maxValuationAgeDays: 90,
      evidenceHash: computeSyntheticFixtureDigest('WP29-GOLD-TERMS', { ok: true }),
      makerId: maker.id,
      checkerId: checker.id,
      approvedAt: new Date(),
    },
  });

  // Seed legacy pre-WP29 decision WITHOUT snapshot or per-rule map (must render UNKNOWN_HISTORICAL, never fake PASS)
  await prisma.nidhiPolicyDecision.create({
    data: {
      tenantId,
      appType,
      branchId: branch.id,
      actorId: maker.id,
      subjectRef: 'LEGACY-SUBJ-001',
      decisionRef: 'nidhi-legacy-pre-wp29-001',
      command: 'openDeposit',
      inputHash: computeSyntheticFixtureDigest('LEGACY-DEC-001', { legacy: true }),
      evaluatedAt: new Date(Date.now() - 86_400_000),
      evaluation: {
        status: 'ALLOW',
        executionAllowed: false,
        policyVersionId: legacyBrokenPol.id,
        rules: ['N01', 'N05', 'N07'],
      },
    },
  });

  // Seed official source artifact + clause bundle + applicability profile + evaluation snapshot
  const pdfBytes = Buffer.from('%PDF-1.4\n% Nidhi Rules 2014 Official Archive\n%%EOF\n', 'utf8');
  const art = await importRegulatorySourceArtifact(makerActor, {
    sourceCode: 'SRC-2014',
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
    contentBase64: pdfBytes.toString('base64'),
    pageCount: 1,
    verifiedPages: [{ page: 1, label: 'Rule 1', excerpt: 'Short title and commencement' }],
  });
  await reviewRegulatorySourceArtifact(checkerActor, {
    artifactId: art.id,
    reviewState: 'SIMULATION_REVIEWED',
    reviewerRole: 'COMPLIANCE_CHECKER',
    reviewNotes: 'Sandbox verification passed.',
  });

  const c01Seed = STARTER_STATUTORY_CLAUSES[0];
  const revC01 = await proposeClauseRevision(makerActor, {
    clauseCode: c01Seed.clauseCode,
    legacyGroup: c01Seed.legacyGroup,
    controlClass: c01Seed.controlClass,
    executionMode: c01Seed.executionMode,
    citation: c01Seed.citation,
    title: c01Seed.title,
    paraphrase: c01Seed.paraphrase,
    sourceArtifactId: art.id,
    sourceCode: 'SRC-2014',
    sourcePage: '1',
    effectiveFrom: '2014-04-01',
    applicableCohorts: c01Seed.applicableCohorts,
    commands: c01Seed.commands,
    handlerKey: c01Seed.handlerKey,
    handlerVersion: c01Seed.handlerVersion,
    parameters: c01Seed.parameters,
    evidenceContract: c01Seed.evidenceContract,
  });
  await reviewClauseRevision(checkerActor, { clauseRevisionId: revC01.id, reviewStatus: 'SIMULATION_REVIEWED' });
  await publishRegulatoryBundle(checkerActor, {
    bundleCode: 'BUNDLE-WP29-E2E',
    title: 'WP29 E2E Bundle',
    legalRegime: 'NIDHI_RULES_2014',
    effectiveFrom: '2014-04-01',
    clauseRevisionIds: [revC01.id],
    publishMode: 'PUBLISHED_SANDBOX',
  });

  const prof = await proposeCompanyApplicabilityProfile(makerActor, {
    legalName: 'Navodaya Nidhi WP29 E2E Ltd',
    incorporationDate: '2017-06-15',
    declarationStatus: 'DECLARED',
    gazetteReference: 'G.S.R. 258(E)',
    commencementVerified: true,
    fitAndProperVerified: true,
    operatingStatus: 'SANDBOX_ACTIVE',
    registeredState: 'Tamil Nadu',
    registeredDistrict: 'Chennai',
    threeConsecutiveProfitYears: true,
    auditedDepositTotal: '45000000.00',
    auditedPaidUpCapital: '1500000.00',
    auditedFreeReserves: '3000000.00',
    externalDepositRateCapPct: '12.50',
    highestOfferedDepositRatePct: '10.00',
    isSyntheticTraining: true,
    effectiveFrom: '2017-06-15',
    governanceRecordsJson: {
      approvedWorkingDays: [rule14RefDate, day],
      historicalDepositsByDate: { [rule14RefDate]: '4000000.00' },
      eligibleUnencumberedReserve: '500000.00',
    },
  });
  await approveCompanyApplicabilityProfile(checkerActor, prof.id);

  const wp29Dec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: 'nidhi-wp29-snapshot-dec-01',
    command: 'openDeposit',
    subjectRef: 'WP29-MEM-001',
    facts: {
      tenantId,
      appType,
      branchId: branch.id,
      subjectId: 'WP29-MEM-001',
      ref: 'wp29-ref-01',
      command: 'openDeposit',
      policyVersionId: activePol.id,
      observedAt: new Date(Date.now() - 60_000),
      validUntil: new Date(Date.now() + 86_400_000),
      existingObligation: true,
      rules: { N01: 'PASS', N02: 'PASS', N03: 'PASS', N04: 'PASS', N05: 'PASS', N07: 'PASS', N13: 'PASS' },
    },
  });
  const snapEval = await evaluateStatutoryCompliance(makerActor, {
    command: 'openDeposit',
    subjectRef: 'WP29-MEM-001',
    stage: 'EXECUTE',
  });
  await prisma.$transaction((tx) =>
    persistEvaluationSnapshotInTx(tx, {
      actor: makerActor,
      evaluation: snapEval,
      policyDecisionId: wp29Dec.id,
      payloadHash: computeSyntheticFixtureDigest('WP29-E2E-DEC', { ok: true }),
      stage: 'EXECUTE',
      subjectRef: 'WP29-MEM-001',
      makerId: maker.id,
      checkerId: checker.id,
    }),
  );

  // Repair synthetic legacy fixture non-destructively so provenance annotations exist for S29-07
  await repairNidhiSyntheticFixtures({
    prisma,
    apply: true,
    tenantId,
    approvalRef: 'WP29-E2E-APPR',
    backupRef: 'WP29-E2E-BKUP',
    actorId: checker.id,
  });

  // Boot Next.js dev server
  const distDir = mkdtempSync('.next-nidhi-wp29-e2e-');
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
      AUTH_URL: origin,
      NEXTAUTH_URL: origin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(manageBrowserServer(serverProc, distDir));
  await waitForServer(`${origin}/nidhi/login`, 120_000);

  const browser = await chromium.launch({ headless: true });
  try {
    const ctx: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page: Page = await ctx.newPage();
    const consoleErrors: string[] = [];
    const http500s: string[] = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) http500s.push(`${res.status()} ${res.url()}`);
    });

    await page.goto(`${origin}/nidhi/login`);
    await page.waitForSelector('form[data-hydrated="1"]');
    await page.fill('#nidhi-username', 'wp29_checker');
    await page.fill('#nidhi-password', passwordPlain);
    await Promise.all([
      page.waitForURL(`${origin}${NIDHI_CUSTOMER_APP_PATH}`, { timeout: 60_000 }),
      page.click('button[type="submit"]'),
    ]);

    const copy = getDictionarySync('en').nidhi;

    // Verify the stored snapshot before opening the drawer so next dev compiles
    // the API before the browser has transient inspection state to lose.
    const apiSnapRes = await ctx.request.get(
      `${origin}${NIDHI_CUSTOMER_REGULATORY_API_PATH}?action=getSnapshotDetail&decisionId=${encodeURIComponent(wp29Dec.id)}`,
      { headers: { 'x-branch-id': branch.id } },
    );
    assert.equal(apiSnapRes.status(), 200);
    const apiSnapJson = await apiSnapRes.json();
    assert.equal(apiSnapJson.data.found, true);
    assert.equal(apiSnapJson.data.isHistoricalLegacy, false);
    assert.ok(apiSnapJson.data.clauseResults.some((row: { clauseCode: string }) => row.clauseCode === c01Seed.clauseCode));

    // 1. S29-05 Calculation Overview (verify Not Calculated wording when statutory CA inputs absent)
    await gotoStable(page, `${origin}${NIDHI_CUSTOMER_COMPLIANCE_PATH}?branch=${branch.id}`);
    await page.getByText(copy.wp29NotCalculatedMissingInputs).first().waitFor({ timeout: 20_000 });
    await page.screenshot({ path: join(SCREENSHOT_DIR, 's29-05-overview.png'), animations: 'disabled' });

    // Verify no active broken regulatory links in DOM
    const badHrefCount = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a[href]')).filter((a) => /example\.invalid/i.test(a.getAttribute('href') ?? '')).length,
    );
    assert.equal(badHrefCount, 0, 'Active DOM must not expose RFC2606 example.invalid links');

    // 2. S29-01 + S29-02 Regulatory Source Library & Document Viewer
    await page.getByRole('tab', { name: new RegExp(copy.wp29TabLibrary, 'i') }).click();
    await page.getByTestId('wp29-regulatory-library').waitFor();
    await page.getByText('SRC-2014').first().waitFor();
    await page.getByRole('button', { name: copy.wp29ViewDocumentBtn }).first().click();
    await page.getByRole('dialog', { name: copy.wp29DocViewerTitle }).waitFor();
    await page.screenshot({ path: join(SCREENSHOT_DIR, 's29-01-02-library-viewer.png'), animations: 'disabled' });
    await page.getByRole('button', { name: copy.wp29CloseBtn }).click();

    // 3. S29-03 Company Applicability Profile
    await page.getByRole('tab', { name: new RegExp(copy.wp29TabApplicability, 'i') }).click();
    await page.getByTestId('wp29-company-applicability').waitFor();
    await page.getByText('COHORT_2014_2019').first().waitFor();
    await page.screenshot({ path: join(SCREENSHOT_DIR, 's29-03-applicability.png'), animations: 'disabled' });

    // 4. S29-04 Policy Comparison & Legal Hierarchy
    await page.getByRole('tab', { name: new RegExp(copy.wp29TabCompare, 'i') }).click();
    await page.getByTestId('wp29-policy-comparison').waitFor();
    await page.getByRole('button', { name: copy.wp29CompareBtn }).click();
    await page.getByText('FD Tenure Window').first().waitFor();
    await page.screenshot({ path: join(SCREENSHOT_DIR, 's29-04-policy-compare.png'), animations: 'disabled' });

    // 5. S29-07 Non-Destructive Historical Provenance
    await page.getByRole('tab', { name: new RegExp(copy.wp29TabProvenance, 'i') }).click();
    await page.getByTestId('wp29-provenance-panel').waitFor();
    await page.getByText('WP29-E2E-APPR').first().waitFor();
    await page.screenshot({ path: join(SCREENSHOT_DIR, 's29-07-provenance.png'), animations: 'disabled' });

    // 6. S29-06 Transaction Clause Inspection Drawer (Decision Detail & Snapshots + Legacy non-fabrication)
    await page.getByRole('tab', { name: new RegExp(copy.policyReview, 'i') }).click();
    await page.waitForURL(/tab=policies/);
    const decisionSection = page.locator('section[aria-labelledby="customer-policy-decisions-title"]');
    await decisionSection.getByPlaceholder(copy.decisionSearchPlaceholder).fill('WP29-MEM-001');
    await decisionSection.locator('tbody tr').first().getByRole('button', { name: copy.policyInspectBtn }).click();
    await page.getByRole('button', { name: copy.wp29InspectClausesBtn }).first().click();
    const clauseDrawer = page.getByRole('dialog', { name: copy.wp29ClauseDrawerTitle });
    await clauseDrawer.waitFor();
    await clauseDrawer.getByText(c01Seed.clauseCode).first().waitFor();
    await page.screenshot({ path: join(SCREENSHOT_DIR, 's29-06-clause-drawer.png'), animations: 'disabled' });
    await clauseDrawer.getByRole('button', { name: copy.wp29CloseBtn }).first().click();
    await page.getByRole('button', { name: copy.customerCloseBtn }).click();

    // Verify pre-WP29 legacy decision renders UNKNOWN_HISTORICAL / Historical Evidence Unavailable, never fabricated PASS
    await decisionSection.getByPlaceholder(copy.decisionSearchPlaceholder).fill('LEGACY-SUBJ-001');
    await decisionSection.locator('tbody tr').first().getByRole('button', { name: copy.policyInspectBtn }).click();
    await page.getByText(copy.wp29UnknownHistoricalLabel).first().waitFor();
    await page.getByRole('button', { name: copy.customerCloseBtn }).click();

    // 7. Preview the non-destructive fixture repair over HTTP.
    const legSnapRes = await ctx.request.post(`${origin}${NIDHI_CUSTOMER_REGULATORY_API_PATH}`, {
      headers: { origin, 'content-type': 'application/json', 'x-branch-id': branch.id },
      data: { command: 'previewFixtureRepair' },
    });
    assert.equal(legSnapRes.status(), 200);

    await gotoStable(page, `${origin}${NIDHI_CUSTOMER_APPROVALS_PATH}?branch=${branch.id}`);
    assert.deepEqual(consoleErrors, [], `Console/page errors detected: ${consoleErrors.join('; ')}`);
    assert.deepEqual(http500s, [], `HTTP 500 responses detected: ${http500s.join('; ')}`);
    await ctx.close();
  } finally {
    await browser.close();
  }
});
