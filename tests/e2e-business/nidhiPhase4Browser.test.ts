import './helpers/apiClient';
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import prisma from '../../lib/db';
import { buildSandboxLedgerMatrixSummary } from '../../lib/nidhi/activation';
import { approveNidhiLendingPolicyTerms, proposeNidhiLendingPolicyTerms } from '../../lib/nidhi/lending';
import { en } from '../../i18n/en';
import {
  NIDHI_CUSTOMER_APP_PATH,
  NIDHI_CUSTOMER_COMPANY_SETUP_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
} from '../../lib/nidhi/edition';
import { seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';

const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test') as typeof import('@playwright/test');

const SHOT_DIR = process.env.NIDHI_PHASE4_SCREENSHOT_DIR ?? join(process.cwd(), 'docs', 'NidhiCore_Phase4', 'evidence', 'screenshots');

async function gotoStable(page: Page, url: string) {
  try {
    return await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('ERR_ABORTED')) throw err;
    await new Promise((r) => setTimeout(r, 300));
    return await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  }
}

async function waitForServer(url: string, timeoutMs = 180_000, getLogs?: () => string, isExited?: () => boolean) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (isExited?.()) {
      throw new Error(`Next.js server exited prematurely.\nServer output:\n${getLogs?.().slice(-2000) ?? ''}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
      if (res.status < 500) return;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  const logTail = getLogs ? `\nServer output:\n${getLogs().slice(-2000)}` : '';
  throw new Error(`Timed out waiting for ${url}${logTail}`);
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
            timeout = setTimeout(() => reject(new Error('Next.js server did not close within 20s')), 20_000);
            timeout.unref();
          }),
        ]);
      } finally {
        clearTimeout(timeout);
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        proc.unref();
      }
      await rm(distDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => undefined);
    })());
}

async function loginAs(page: Page, origin: string, username: string, passwordPlain: string) {
  await gotoStable(page, `${origin}/nidhi/login`);
  await page.waitForSelector('form[data-hydrated="1"]', { timeout: 90_000 });
  await page.fill('#nidhi-username', username);
  await page.fill('#nidhi-password', passwordPlain);
  await Promise.all([
    page.waitForURL(`${origin}${NIDHI_CUSTOMER_APP_PATH}`, { timeout: 90_000 }),
    page.click('button[type="submit"]'),
  ]);
}

test('NidhiCore Phase 4 Chromium Maker/Checker & Multi-Viewport Browser E2E Suite', async (t) => {
  mkdirSync(SHOT_DIR, { recursive: true });
  const port = Number(process.env.NIDHI_PHASE4_PORT ?? '3144');
  const origin = `http://127.0.0.1:${port}`;
  const day = '2026-05-15';

  process.env.NIDHI_ORIGIN = origin;
  process.env.AUTH_URL = origin;
  process.env.NEXTAUTH_URL = origin;

  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'ph4-ui', businessDate: day, password: 'Phase4Ui#2026' });
  const { password: pw, maker, checker } = ctx;
  const { sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;
  const evidenceHash = createHash('sha256').update('phase4-browser-lending-terms').digest('hex');
  const terms = await proposeNidhiLendingPolicyTerms(ctx.makerActor, {
    policyVersionId: ctx.baseline.activePol.id, collateralClass: 'GOLD', maxLtvPct: '75.00', maxTenureMonths: 12,
    maxRateSpreadPct: '6.00', memberExposureCap: '200000.00', maxValuationAgeDays: 30, evidenceHash,
  });
  await approveNidhiLendingPolicyTerms(ctx.checkerActor, terms.id, evidenceHash);

  const distDir = mkdtempSync('.next-nidhi-ph4-e2e-');
  const testConfig = join(distDir, 'tsconfig.json');
  writeFileSync(testConfig, JSON.stringify({ extends: '../tsconfig.json' }));
  const nextBin = require.resolve('next/dist/bin/next');

  let serverOut = '';
  const server = spawn(process.execPath, [nextBin, 'dev', '-p', String(port), '-H', '127.0.0.1', '--webpack'], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      NEXT_DIST_DIR: distDir,
      NEXT_TEST_TSCONFIG: testConfig,
      NIDHI_ORIGIN: origin,
      AUTH_URL: origin,
      NEXTAUTH_URL: origin,
      NIDHI_POLICY_MAKER_ID: maker.id,
      NIDHI_POLICY_CHECKER_ID: checker.id,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout?.on('data', (d: Buffer) => {
    serverOut += d.toString();
  });
  server.stderr?.on('data', (d: Buffer) => {
    serverOut += d.toString();
  });

  const stopServer = manageBrowserServer(server, distDir);
  t.after(async () => {
    await stopServer().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
  });

  await waitForServer(`${origin}/nidhi/login`, 180_000, () => serverOut, () => server.exitCode !== null);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const consoleErrors: string[] = [];
  const server5xx: string[] = [];
  try {
    const page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('response', (res) => {
      if (res.status() >= 500) server5xx.push(`${res.status()} ${res.url()}`);
    });

    await loginAs(page, origin, maker.username, pw);

    // 1. Phase 4 Setup Readiness & Catalogue (P4-S01/S02)
    await gotoStable(page, `${origin}${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=4`);
    await page.waitForSelector('[data-phase4-hydrated="1"]', { timeout: 60_000 });
    await page.screenshot({ path: join(SHOT_DIR, 'phase4-readiness-1440.png'), fullPage: true, caret: 'initial' });

    // 2. Deposits -> Savings Workspace (P4-S17..S20)
    await gotoStable(page, `${origin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?tab=savings`);
    await page.waitForSelector('h2', { timeout: 60_000 });
    await page.screenshot({ path: join(SHOT_DIR, 'phase4-savings-1440.png'), fullPage: true, caret: 'initial' });

    // 3. Secured Lending (P4-S21..S27)
    await gotoStable(page, `${origin}${NIDHI_CUSTOMER_LENDING_PATH}`);
    await page.waitForSelector('h1', { timeout: 60_000 });
    await page.screenshot({ path: join(SHOT_DIR, 'phase4-lending-1440.png'), fullPage: true, caret: 'initial' });
    const v2SanctionBtn = page.getByRole('button', { name: en.nidhi.uiV2SanctionLoan, exact: true });
    assert.equal(await v2SanctionBtn.count(), 1);
    assert.equal(await v2SanctionBtn.isDisabled(), true);
    await page.getByRole('tab', { name: new RegExp(en.nidhi.lendingTermsTitle) }).click();
    await page.getByRole('button', { name: en.nidhi.uiLoanSchemeV2, exact: true }).click();
    const schemeDialog = page.getByRole('dialog', { name: en.nidhi.uiLoanSchemeV2, exact: true });
    const servicing = schemeDialog.getByRole('checkbox', { name: en.nidhi.uiV2SignedServicing });
    assert.equal(await servicing.isChecked(), false);
    await servicing.check();
    assert.equal(await servicing.isChecked(), true);
    await page.screenshot({ path: join(SHOT_DIR, 'phase4-v2-scheme-servicing-1440.png'), caret: 'initial' });
    await page.keyboard.press('Escape');
    await schemeDialog.waitFor({ state: 'hidden' });

    // 4. Mobile 360px overflow check on Phase 4 Setup
    await page.setViewportSize({ width: 360, height: 800 });
    await gotoStable(page, `${origin}${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=4`);
    await page.waitForSelector('[data-phase4-hydrated="1"]', { timeout: 60_000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 2, `Horizontal overflow at 360px: ${overflow}px`);
    await page.screenshot({ path: join(SHOT_DIR, 'phase4-readiness-360.png'), fullPage: true, caret: 'initial' });

    // Also test 1024px tablet viewport on Phase 4 Setup
    await page.setViewportSize({ width: 1024, height: 768 });
    await gotoStable(page, `${origin}${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=4`);
    await page.waitForSelector('[data-phase4-hydrated="1"]', { timeout: 60_000 });
    await page.screenshot({ path: join(SHOT_DIR, 'phase4-readiness-1024.png'), fullPage: true, caret: 'initial' });

    for (const width of [1024, 360]) {
      await page.setViewportSize({ width, height: 800 });
      const workspaceLinks = page.getByRole('link', { name: en.nidhi.ph4OpenWorkspaceBtn, exact: true });
      await workspaceLinks.first().waitFor();
      const splitWords = await workspaceLinks.evaluateAll(links => links.flatMap(link => {
        const label = link.querySelector('.nidhi-action__label')?.firstChild;
        if (!label?.textContent) return [];
        return [...label.textContent.matchAll(/\S+/g)].filter(match => {
          const range = document.createRange();
          range.setStart(label, match.index);
          range.setEnd(label, match.index + match[0].length);
          return range.getClientRects().length > 1;
        }).map(match => match[0]);
      }));
      assert.deepEqual(splitWords, [], `Workspace link splits a word at ${width}px`);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('topbar-guided-tour-btn').click();
    const dock = page.getByTestId('tour-docked-card');
    await dock.getByRole('button', { name: en.nidhi.tour.minimizeBtn }).click();
    const resume = page.locator('#topbar').getByTestId('tour-resume-pill');
    await resume.waitFor();
    for (const path of [NIDHI_CUSTOMER_DEPOSITS_PATH + '?tab=reports', NIDHI_CUSTOMER_LENDING_PATH]) {
      await gotoStable(page, origin + path);
      await resume.waitFor();
      assert.equal(await resume.evaluate(button => getComputedStyle(button.parentElement!).position), 'static');
    }
    await resume.click();
    await dock.waitFor();
    await dock.getByTestId('tour-close-btn').click();
    await dock.waitFor({ state: 'hidden' });

    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
    assert.equal(server5xx.length, 0, `Server 5xx errors: ${server5xx.join('; ')}`);
  } finally {
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    await stopServer().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
  }
});
