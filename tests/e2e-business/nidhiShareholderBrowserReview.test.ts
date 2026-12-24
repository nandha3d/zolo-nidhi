import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';
import prisma from '../../lib/db';
import { buildSandboxLedgerMatrixSummary } from '../../lib/nidhi/activation';
import { getDictionarySync } from '../../lib/i18n';
import { dividendFiscalYearForDate } from '../../lib/nidhi/membership/dividendFiscalFacts';
import { NIDHI_CUSTOMER_APP_PATH, NIDHI_CUSTOMER_SHARES_API_PATH, NIDHI_CUSTOMER_SHARES_PATH } from '../../lib/nidhi/edition';

const require = createRequire(import.meta.url);

test('SH-CAP rendered maker and checker review gates in migrated synthetic WP28 fixture', async () => {
  const db = new URL(process.env.DATABASE_URL ?? '');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(db.hostname));
  assert.match(db.pathname, /^\/nidhi_sandbox_shareholder_[a-f0-9]+$/);
  const tenantId = 'synthetic-wp28-ci';
  const branchId = 'wp28-branch-ho';
  assert.equal(await prisma.tenant.count({ where: { status: 'active' } }), 1);
  assert.ok(await prisma.tenant.findUnique({ where: { id: tenantId } }));
  const scope = { tenantId, appType: 'microlending' };
  const counts = () => Promise.all([
    prisma.nidhiDividendDeclaration.count({ where: scope }),
    prisma.nidhiFinancialEvent.count({ where: scope }),
    prisma.nidhiShareTransfer.count({ where: scope }),
  ]);
  const before = await counts();
  const screenshots = process.env.NIDHI_SHAREHOLDER_SCREENSHOT_DIR;
  assert.ok(screenshots);
  mkdirSync(screenshots, { recursive: true });
  const dist = mkdtempSync('.next-nidhi-shareholder-review-');
  const testConfig = join(dist, 'tsconfig.json');
  writeFileSync(testConfig, JSON.stringify({ extends: '../tsconfig.json' }));
  const port = process.env.NIDHI_SHAREHOLDER_BROWSER_PORT ?? '3198';
  const origin = `http://127.0.0.1:${port}`;
  const secret = randomBytes(32).toString('hex');
  const server = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'dev', '--webpack', '-p', port, '-H', '127.0.0.1'], {
    env: { ...process.env, NODE_ENV: 'development', AUTH_TRUST_HOST: 'true', NEXT_DIST_DIR: dist, NEXT_TEST_TSCONFIG: testConfig,
      DEPLOYMENT_EDITION: 'NIDHI_CORE', NIDHI_ENVIRONMENT: 'sandbox', NIDHI_PRODUCTION_FINANCIAL_EXECUTION: 'false',
      NIDHI_TENANT_ID: tenantId, NIDHI_ORIGIN: origin, NIDHI_POLICY_MAKER_ID: 'wp28-maker-user', NIDHI_POLICY_CHECKER_ID: 'wp28-checker-1',
      NIDHI_CUSTOMER_WORKSPACE: 'local_demo', NIDHI_ISOLATED_TEST_MODE: '1', AUTH_SECRET: secret, NEXTAUTH_SECRET: secret,
      AUTH_URL: origin, NEXTAUTH_URL: origin, NIDHI_SANDBOX_LEDGER_MATRIX_SHA256: buildSandboxLedgerMatrixSummary().sha256 },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErrors = '';
  server.stderr?.on('data', (chunk) => { serverErrors = (serverErrors + String(chunk)).slice(-6000); });
  server.stdout?.resume();
  const browser = await chromium.launch({ headless: true });
  try {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      try { if ((await fetch(`${origin}/nidhi/login`)).ok) break; } catch { /* wait for loopback */ }
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
    const labels = getDictionarySync('en').nidhi;
    for (const [role, username] of [['maker', 'wp28_maker'], ['checker', 'wp28_checker1']]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await context.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('response', (response) => { if (response.status() >= 500) errors.push(`${response.status()} ${new URL(response.url()).pathname}`); });
      await page.goto(`${origin}/nidhi/login`, { timeout: 90_000 });
      await page.waitForSelector('form[data-hydrated="1"]');
      await page.fill('#nidhi-username', username);
      await page.fill('#nidhi-password', 'NidhiWp28Pass#2026');
      await Promise.all([page.waitForURL(`${origin}${NIDHI_CUSTOMER_APP_PATH}`, { timeout: 90_000 }), page.click('button[type="submit"]')]);
      for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        await page.goto(`${origin}${NIDHI_CUSTOMER_SHARES_PATH}?branch=${branchId}&lang=en&tab=dividends`, { timeout: 90_000 });
        await page.getByRole('button', { name: labels.customerDeclareDividendBtn }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByText(labels.customerDividendProfitReviewNotice).waitFor({ state: 'visible' });
        assert.equal(await dialog.locator('input[name="distributableProfit"], input[name="statutoryCapPct"]').count(), 0);
        await page.screenshot({ path: join(screenshots, `SH15-${role}-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
        await page.goto(`${origin}${NIDHI_CUSTOMER_SHARES_PATH}?branch=${branchId}&lang=en&tab=corporate`, { timeout: 90_000 });
        await page.getByRole('cell', { name: labels.caBonusTitle, exact: true }).waitFor({ state: 'visible' });
        assert.equal(await page.getByRole('cell', { name: labels.caProhibited, exact: true }).count(), 3);
        await page.screenshot({ path: join(screenshots, `CA-catalog-${role}-${viewport.width}.png`), fullPage: true, animations: 'disabled' });

        await page.goto(`${origin}${NIDHI_CUSTOMER_SHARES_PATH}?branch=${branchId}&lang=en&tab=holdings`, { timeout: 90_000 });
        await page.screenshot({ path: join(screenshots, `SH05-certs-${role}-${viewport.width}.png`), fullPage: true, animations: 'disabled' });

        await page.goto(`${origin}${NIDHI_CUSTOMER_SHARES_PATH}?branch=${branchId}&lang=en&tab=governance`, { timeout: 90_000 });
        await page.getByText(labels.caMeetingsTitle).first().waitFor({ state: 'visible' });
        await page.screenshot({ path: join(screenshots, `GOV-meetings-${role}-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
      }
      if (role === 'maker') {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${origin}${NIDHI_CUSTOMER_SHARES_PATH}?branch=${branchId}&lang=en&tab=corporate`, { timeout: 90_000 });
        const previewBtns = page.getByRole('button', { name: labels.caPreviewAction });
        if ((await previewBtns.count()) > 0) {
          await previewBtns.first().click();
          const dialog = page.getByRole('dialog');
          await dialog.getByText(labels.caPreviewNoExecutionNotice).waitFor({ state: 'visible' });
          await page.screenshot({ path: join(screenshots, `CA-bonus-preview-maker-1440.png`), fullPage: true, animations: 'disabled' });
          await page.keyboard.press('Escape');
        }
        const businessDate = new Date().toISOString().slice(0, 10);
        const response = await context.request.post(`${origin}${NIDHI_CUSTOMER_SHARES_API_PATH}`, { headers: { origin, 'content-type': 'application/json', 'x-branch-id': branchId }, data: {
          command: 'quoteDividend', fyCode: dividendFiscalYearForDate(businessDate), resolutionRef: 'sh-cap-test-quote', recordDate: businessDate, businessDate,
          distributableProfit: '100000.00', dividendRatePct: '26.00', statutoryCapPct: '99.00', faceValue: '10.00',
        } });
        assert.equal(response.status(), 400);
        assert.equal((await response.json()).error, 'NIDHI_DIVIDEND_CAP_EXCEEDED');
        console.log('T32: quote API rejected caller-supplied 99% cap and 26% proposal; HTTP 400');

        const execRes = await context.request.post(`${origin}${NIDHI_CUSTOMER_SHARES_API_PATH}`, { headers: { origin, 'content-type': 'application/json', 'x-branch-id': branchId }, data: {
          command: 'executeCorporateAction', kind: 'BONUS',
        } });
        assert.equal(execRes.status(), 403);
        assert.equal((await execRes.json()).error, 'NIDHI_CORPORATE_ACTION_CAPABILITY_DISABLED');
        console.log('CA-17: executeCorporateAction denied HTTP 403 NIDHI_CORPORATE_ACTION_CAPABILITY_DISABLED');
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
    assert.deepEqual(await counts(), before);
    const [journal] = await prisma.$queryRaw<Array<{ dr: string; cr: string }>>`
      SELECT CAST(COALESCE(SUM(jl.debit), 0) AS CHAR) AS dr, CAST(COALESCE(SUM(jl.credit), 0) AS CHAR) AS cr
      FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.entry_id WHERE je.tenant_id = ${tenantId}`;
    assert.equal(journal.dr, journal.cr);
    console.log('Unchanged declarations, financial events, transfers:', before, 'GL debit/credit:', journal.dr, journal.cr);
  } catch (error) {
    throw new Error('Shareholder review browser failed: ' + serverErrors, { cause: error });
  } finally {
    await browser.close();
    if (server.pid && server.exitCode === null) {
      if (process.platform === 'win32') await promisify(execFile)('taskkill.exe', ['/pid', String(server.pid), '/t', '/f']).catch(() => undefined);
      else server.kill('SIGTERM');
    }
    await prisma.$disconnect();
  }
});
