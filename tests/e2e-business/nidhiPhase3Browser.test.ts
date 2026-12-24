import './helpers/apiClient';
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { BrowserContext, Page } from '@playwright/test';
import { buildSandboxLedgerMatrixSummary } from '../../lib/nidhi/activation';
import {
  NIDHI_CUSTOMER_APP_PATH,
  NIDHI_CUSTOMER_COMPANY_PATH,
  NIDHI_CUSTOMER_COMPANY_SETUP_PATH,
  NIDHI_CUSTOMER_PHASE3_API_PATH,
} from '../../lib/nidhi/edition';
import { seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';

const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test') as typeof import('@playwright/test');

const SHOT_DIR = process.env.NIDHI_V4_EVIDENCE_DIR
  ? join(process.env.NIDHI_V4_EVIDENCE_DIR, 'phase3')
  : join(process.cwd(), 'docs', 'NidhiCore_Phase3', 'evidence', 'screenshots');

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
      }
      await rm(distDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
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

test('NidhiCore Phase 3 Chromium Maker/Checker & 18-Screen Browser E2E Suite', async (t) => {
  mkdirSync(SHOT_DIR, { recursive: true });
  const port = Number(process.env.NIDHI_PHASE3_PORT ?? '3133');
  const origin = `http://127.0.0.1:${port}`;
  const day = '2026-05-15';

  process.env.NIDHI_ORIGIN = origin;
  process.env.AUTH_URL = origin;
  process.env.NEXTAUTH_URL = origin;

  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'ph3-ui', businessDate: day, password: 'Phase3Ui#2026' });
  const { tenantId, password: pw, brHo: branch, maker, checker } = ctx;
  const { sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  const distDir = mkdtempSync('.next-nidhi-ph3-e2e-');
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
      AUTH_URL: origin,
      NEXTAUTH_URL: origin,
      NIDHI_SANDBOX_LEDGER_MATRIX_SHA256: sha256,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLogs = '';
  serverProc.stdout?.on('data', (chunk) => { serverLogs += chunk.toString(); });
  serverProc.stderr?.on('data', (chunk) => { serverLogs += chunk.toString(); });
  t.after(manageBrowserServer(serverProc, distDir));
  await waitForServer(`${origin}/nidhi/login`, 180_000, () => serverLogs, () => serverProc.exitCode !== null);

  const browser = await chromium.launch({ headless: true });
  const errors: string[] = [];
  const attachListeners = (page: Page, roleLabel: string) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`[${roleLabel}:console] ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      errors.push(`[${roleLabel}:pageerror] ${err.message}`);
    });
    page.on('response', (res) => {
      if (res.status() >= 500) errors.push(`[${roleLabel}:HTTP ${res.status()}] ${res.url()}`);
    });
  };

  try {
    // Maker session
    const mkCtx: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 920 } });
    const mkPage = await mkCtx.newPage();
    attachListeners(mkPage, 'maker');

    await loginAs(mkPage, origin, maker.username, pw);

    // Verify Company Hub exposes the shared setup CTA
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_COMPANY_PATH}?branch=${branch.id}`);
    await mkPage.waitForSelector('[data-testid="company-setup-cta"]', { timeout: 60_000 });

    // P3-S01 Readiness Overview (pre-approval hold)
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=3&branch=${branch.id}`);
    await mkPage.waitForSelector('[data-phase3-hydrated="1"]', { timeout: 90_000 });
    await mkPage.waitForSelector('[data-testid="screen-p3-s01"]', { timeout: 60_000 });
    await mkPage.screenshot({ path: join(SHOT_DIR, 'p3-s01-readiness-held.png'), fullPage: true });

    // P3-S03..S06 Deposit Limits draft + submit
    await mkPage.getByTestId('phase3-tab-limits').last().click();
    await mkPage.getByTestId('open-limits-dialog-btn').click();
    for (const sid of ['screen-p3-s03', 'screen-p3-s04', 'screen-p3-s05', 'screen-p3-s06']) {
      await mkPage.waitForSelector(`[data-testid="${sid}"]`, { timeout: 30_000 });
    }
    await mkPage.click('[data-testid="save-limits-draft-btn"]');
    await mkPage.waitForSelector('[data-testid="submit-limit-rev-btn"]', { timeout: 25_000 });
    await mkPage.screenshot({ path: join(SHOT_DIR, 'p3-s03-limits-overview.png'), fullPage: true });
    const [submitted] = await Promise.all([
      mkPage.waitForResponse(res => new URL(res.url()).pathname === NIDHI_CUSTOMER_PHASE3_API_PATH && res.request().method() === 'POST'),
      mkPage.getByTestId('submit-limit-rev-btn').first().click(),
    ]);
    assert.ok(submitted.ok(), `Deposit policy submission returned ${submitted.status()}`);

    // A successful save closes the modal before router.refresh() finishes.
    // Start each editor on a freshly hydrated overview.
    async function openPolicyEditor(tab: string, button: string) {
      await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=3&branch=${branch.id}`);
      await mkPage.waitForSelector('[data-phase3-hydrated="1"]', { timeout: 60_000 });
      await mkPage.getByTestId(`phase3-tab-${tab}`).last().click();
      await mkPage.getByTestId(button).click();
    }

    // P3-S07..S10 Tax Policy submit
    await openPolicyEditor('tax', 'open-tax-dialog-btn');
    for (const sid of ['screen-p3-s07', 'screen-p3-s08', 'screen-p3-s09', 'screen-p3-s10']) {
      await mkPage.waitForSelector(`[data-testid="${sid}"]`, { timeout: 30_000 });
    }
    await mkPage.screenshot({ path: join(SHOT_DIR, 'p3-s08-tax-editor.png'), fullPage: true });
    await mkPage.click('[data-testid="submit-tax-policy-btn"]');
    await mkPage.getByTestId('submit-tax-policy-btn').waitFor({ state: 'hidden', timeout: 25_000 });

    // P3-S11..S14 Closure Policy submit
    await openPolicyEditor('closure', 'open-closure-dialog-btn');
    for (const sid of ['screen-p3-s11', 'screen-p3-s12', 'screen-p3-s13', 'screen-p3-s14']) {
      await mkPage.waitForSelector(`[data-testid="${sid}"]`, { timeout: 30_000 });
    }
    await mkPage.screenshot({ path: join(SHOT_DIR, 'p3-s12-closure-editor.png'), fullPage: true });
    await mkPage.click('[data-testid="submit-closure-policy-btn"]');
    await mkPage.getByTestId('submit-closure-policy-btn').waitFor({ state: 'hidden', timeout: 25_000 });

    // P3-S15..S18 Disclosure Template submit
    await openPolicyEditor('disclosures', 'open-tpl-dialog-btn');
    for (const sid of ['screen-p3-s15', 'screen-p3-s16', 'screen-p3-s17', 'screen-p3-s18']) {
      await mkPage.waitForSelector(`[data-testid="${sid}"]`, { timeout: 30_000 });
    }
    await mkPage.screenshot({ path: join(SHOT_DIR, 'p3-s16-disclosures-editor.png'), fullPage: true });
    await mkPage.click('[data-testid="submit-disclosure-tpl-btn"]');
    await mkPage.getByTestId('submit-disclosure-tpl-btn').waitFor({ state: 'hidden', timeout: 25_000 });

    // 1024px tablet + 360px Tamil overflow verification
    await mkPage.setViewportSize({ width: 1024, height: 768 });
    await mkPage.screenshot({ path: join(SHOT_DIR, 'p3-tablet-1024.png'), fullPage: true });
    await gotoStable(mkPage, `${origin}${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=3&branch=${branch.id}&lang=ta`);
    await mkPage.waitForSelector('[data-phase3-hydrated="1"]', { timeout: 60_000 });
    await mkPage.setViewportSize({ width: 360, height: 780 });
    const overflowInfo = await mkPage.evaluate(() => {
      const vw = window.innerWidth;
      const offenders = Array.from(document.querySelectorAll('*'))
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { tag: el.tagName, cls: (el as HTMLElement).className, right: Math.round(r.right), w: Math.round(r.width), txt: (el.textContent || '').trim().slice(0, 40) };
        })
        .filter((x) => x.right > vw + 1)
        .slice(0, 8);
      return { overflow: document.documentElement.scrollWidth - vw, offenders };
    });
    assert.ok(overflowInfo.overflow <= 2, `Expected zero 360px horizontal overflow, got ${JSON.stringify(overflowInfo)}`);
    await mkPage.screenshot({ path: join(SHOT_DIR, 'p3-mobile-360-ta.png'), fullPage: true });
    await mkCtx.close();

    // Independent Checker session reviewing & approving submitted Phase 3 proposals
    const ckCtx: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 920 } });
    const ckPage = await ckCtx.newPage();
    attachListeners(ckPage, 'checker');

    await loginAs(ckPage, origin, checker.username, pw);
    for (const tab of ['limits', 'tax', 'closure', 'disclosures']) {
      await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=3&tab=${tab}&branch=${branch.id}`);
      await ckPage.waitForSelector('[data-phase3-hydrated="1"]', { timeout: 60_000 });
      const approveBtn = ckPage.getByRole('button', { name: /^Approve$/i }).first();
      if (await approveBtn.isVisible().catch(() => false)) {
        await approveBtn.click();
        await ckPage.waitForTimeout(800);
      }
    }

    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=3&tab=tasks&branch=${branch.id}`);
    await ckPage.waitForSelector('[data-testid="screen-p3-s02"]', { timeout: 60_000 });
    await ckPage.screenshot({ path: join(SHOT_DIR, 'p3-s02-inbox-handoff.png'), fullPage: true });

    await gotoStable(ckPage, `${origin}${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=3&branch=${branch.id}`);
    await ckPage.waitForSelector('[data-testid="screen-p3-s01"]', { timeout: 60_000 });
    await ckPage.screenshot({ path: join(SHOT_DIR, 'p3-s01-readiness-after.png'), fullPage: true });

    await ckCtx.close();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
