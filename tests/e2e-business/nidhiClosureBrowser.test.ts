import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { chromium, expect, type Locator, type Page, type Response } from '@playwright/test';
import { Prisma } from '@prisma/client';
import { en } from '@/i18n/en';
import {
  NIDHI_CUSTOMER_ACCOUNTING_PATH, NIDHI_CUSTOMER_APP_PATH, NIDHI_CUSTOMER_APPROVALS_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH, NIDHI_CUSTOMER_GOVERNANCE_API_PATH, NIDHI_CUSTOMER_LENDING_PATH, NIDHI_LOGIN_PATH,
} from '@/lib/nidhi/edition';
import { requireTestDatabaseUrl } from './helpers/testDb';
import { closureAccounts, closureFixtureNames as names, seedNidhiClosureBrowser, type ClosureRole } from './helpers/nidhiClosureBrowserSeed';

const copy = en.nidhi;
const require = createRequire(import.meta.url);
const testTimeout = 600_000;
const responseTimeout = 120_000;
const bin = require.resolve('next/dist/bin/next');
const dialog = (page: Page) => page.getByRole('dialog');
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });

async function credentials() {
  const file = process.env.NIDHI_CLOSURE_BROWSER_ACCOUNTS_FILE;
  const entries = file
    ? new Map([...(await readFile(file, 'utf8')).matchAll(/Username\s*:\s*(\S+)\s+Password\s*:\s*(\S+)/g)]
        .map(([, username, password]) => [username, password]))
    : null;
  const passwordFor = (role: ClosureRole) => {
    if (!entries) return randomBytes(18).toString('base64url');
    const password = entries.get(closureAccounts[role]);
    if (!password) throw new Error('Sandbox account missing from the supplied credentials file: ' + closureAccounts[role]);
    return password;
  };
  return {
    maker: passwordFor('maker'), checker: passwordFor('checker'),
    branchManager: passwordFor('branchManager'), management: passwordFor('management'),
  };
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (!address || typeof address === 'string') throw new Error('Unable to allocate a loopback port');
  return address.port;
}

async function startSandbox(t: TestContext, port: number, origin: string) {
  const distDir = await mkdtemp('.next-nidhi-closure-e2e-');
  const config = join(distDir, 'tsconfig.json');
  await writeFile(config, JSON.stringify({ extends: '../tsconfig.json' }));
  const child = spawn(process.execPath, [bin, 'dev', '-H', '127.0.0.1', '-p', String(port), '--webpack'], {
    env: {
      ...process.env, NODE_ENV: 'development', NEXT_DIST_DIR: distDir, NEXT_TEST_TSCONFIG: config,
      NIDHI_ORIGIN: origin, AUTH_URL: origin, NEXTAUTH_URL: origin,
      NIDHI_PRODUCTION_FINANCIAL_EXECUTION: 'false',
    },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-6000); });
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  t.after(async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') {
        await promisify(execFile)('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { timeout: 10_000 });
      } else {
        child.kill('SIGTERM');
      }
    }
    await closed;
    await rm(distDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await expect.poll(async () => {
    if (child.exitCode !== null) return 'Exited: ' + output;
    try {
      return (await fetch(origin + NIDHI_LOGIN_PATH, { signal: AbortSignal.timeout(8_000) })).status;
    } catch {
      return 'Starting sandbox';
    }
  }, { timeout: 180_000, intervals: [1000, 2000, 4000], message: 'Sandbox login route starts' }).toBe(200);
}

async function navigate(page: Page, url: string) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
}

async function login(page: Page, origin: string, role: ClosureRole, password: string) {
  await navigate(page, origin + NIDHI_LOGIN_PATH);
  try {
    await expect(page.locator('form[data-hydrated="1"]')).toBeVisible({ timeout: responseTimeout });
    await page.locator('#nidhi-username').fill(closureAccounts[role]);
    await page.locator('#nidhi-password').fill(password);
    await Promise.all([
      page.waitForURL(origin + NIDHI_CUSTOMER_APP_PATH, { waitUntil: 'domcontentloaded' }),
      page.locator('button[type="submit"]').click(),
    ]);
  } catch {
    throw new Error('Sandbox login did not complete for ' + closureAccounts[role]);
  }
}

function responseFor(command: string) {
  return (response: Response) => {
    const request = response.request();
    return request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/nidhi/customer/') &&
      request.postDataJSON()?.command === command;
  };
}

async function browserAction(page: Page, command: string, action: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse(responseFor(command), { timeout: responseTimeout }), action(),
  ]);
  expect(response.ok(), command + ' should succeed, got HTTP ' + response.status()).toBe(true);
  return response.request();
}

async function repeatPosting(page: Page, request: Awaited<ReturnType<typeof browserAction>>, expected: { id?: string; eventId?: string }) {
  // The successful UI disables repeat clicks. Resend the same browser request with the checker's
  // cookies to model a retry after a lost response, without changing the approved payload.
  const headers = request.headers();
  const retry = await page.request.post(request.url(), {
    headers: { 'x-branch-id': headers['x-branch-id'], origin: new URL(request.url()).origin },
    data: request.postDataJSON(),
  });
  expect(retry.ok()).toBe(true);
  const { data } = await retry.json();
  expect(data.replayed).toBe(true);
  if (expected.eventId) expect(data.eventId).toBe(expected.eventId);
  if (expected.id) expect(data.id).toBe(expected.id);
}

async function choose(select: Locator, label: string) {
  const option = select.getByRole('option').filter({ hasText: label });
  await expect(option).toHaveCount(1, { timeout: responseTimeout });
  await select.selectOption(await option.getAttribute('value') ?? '');
}

async function clickReady(page: Page, target: Locator) {
  try {
    await expect(target).toBeEnabled({ timeout: 10_000 });
  } catch {
    // A canceled development navigation may leave the server-rendered buttons unhydrated.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(target).toBeEnabled({ timeout: responseTimeout });
  }
  await target.click();
}

async function priceLoan(page: Page, origin: string) {
  await navigate(page, origin + NIDHI_CUSTOMER_LENDING_PATH);
  await clickReady(page, button(row(page, names.loan), copy.manualMatchLoanRepayment));
  const modal = dialog(page);
  await modal.locator('select').first().selectOption('FORECLOSURE');
  await choose(modal.getByLabel(copy.customerBankLineLabel), names.loanCredit);
  return browserAction(page, 'quoteV2LoanPayment', () => button(modal, copy.opsQuote).click());
}

function workflowRow(page: Page, name: string, title: string) {
  return row(page, name).filter({ has: page.getByText(title, { exact: true }) });
}

async function review(page: Page, name: string, title: string, blocked = false) {
  const inspect = button(workflowRow(page, name, title), copy.policyInspectBtn);
  await expect(inspect).toBeVisible({ timeout: responseTimeout });
  await clickReady(page, inspect);
  const modal = dialog(page);
  await modal.getByLabel(copy.remarksLabel).fill('Verified the synthetic request and scoped authorization.');
  const approve = button(modal, copy.wp28ApproveAndVerifyBtn);
  if (blocked) {
    await expect(approve).toBeDisabled();
    await page.keyboard.press('Escape');
  } else {
    await browserAction(page, 'reviewWorkflow', () => approve.click());
  }
  await expect(modal).toHaveCount(0);
}

function delegateItem(page: Page, name: string) {
  return page.locator('.nidhi-record-list__item').filter({ hasText: name });
}

async function sign(page: Page, name: string, role: ClosureRole, mandate: string) {
  const item = delegateItem(page, name);
  await expect(item.getByText(mandate + ' · ' + copy.closurePending, { exact: true })).toBeVisible({ timeout: responseTimeout });
  await button(item, copy.closureReview).click();
  await browserAction(page, 'signOffClosureLimit', () => button(dialog(page), copy.closureConfirm).click());
  await expect(item.getByText(copy.closureSigned + ' ' + closureAccounts[role], { exact: false })).toBeVisible({ timeout: responseTimeout });
  await expect(button(item, copy.closureReview)).toHaveCount(0);
}

async function submit(page: Page, box: Locator, description: string, pdf?: Buffer) {
  if (pdf) {
    await browserAction(page, 'attachEvidence', () => box.locator('input[type=file]').setInputFiles({
      name: description + '.pdf', mimeType: 'application/pdf', buffer: pdf,
    }));
  }
  await box.getByRole('textbox').fill('Verified synthetic evidence for ' + description);
  return browserAction(page, 'submitWorkflow', () => button(box, copy.wp28SubmitForReviewBtn).click());
}

async function selectPayout(page: Page, name: string, reference: string) {
  await button(row(page, name), copy.wp28OpMaturityPayout).click();
  const select = dialog(page).getByLabel(copy.customerBankLineLabel);
  // Only the exact statement line may appear, in addition to the empty choice.
  await expect(select.getByRole('option')).toHaveCount(2);
  await choose(select, reference);
}

test('Sandbox browser closure workflows and posting idempotency', { timeout: testTimeout }, async t => {
  const db = URL.parse(requireTestDatabaseUrl());
  if (!db || !['127.0.0.1', 'localhost'].includes(db.hostname) ||
      !/^\/nidhi_sandbox_(?:e2e|test|ci)_[a-z0-9_]+$/i.test(db.pathname) ||
      process.env.NIDHI_PRODUCTION_FINANCIAL_EXECUTION === 'true') {
    throw new Error('Use an empty, migrated loopback Nidhi E2E database with production execution disabled.');
  }
  process.env.NIDHI_PRODUCTION_FINANCIAL_EXECUTION = 'false';
  const { default: prisma } = await import('@/lib/db');
  t.after(() => prisma.$disconnect());
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  process.env.NIDHI_ORIGIN = origin;
  process.env.AUTH_URL = origin;
  process.env.NEXTAUTH_URL = origin;
  const passwords = await credentials();
  const fixture = await seedNidhiClosureBrowser(passwords);
  await startSandbox(t, port, origin);
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const pageFor = async (role: ClosureRole) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(responseTimeout);
    page.setDefaultNavigationTimeout(responseTimeout);
    await login(page, origin, role, passwords[role]);
    return page;
  };
  const maker = await pageFor('maker');
  const checker = await pageFor('checker');
  const manager = await pageFor('branchManager');
  const management = await pageFor('management');
  const approvals = origin + NIDHI_CUSTOMER_APPROVALS_PATH;
  const deposits = origin + NIDHI_CUSTOMER_DEPOSITS_PATH + '?tab=maturity';

  async function assertSinglePosting(subjectRef: string, kind: string, amount: string, bankReference?: string) {
    const events = await prisma.nidhiFinancialEvent.findMany({
      where: { ...fixture.scope, subjectRef, kind, ...(bankReference ? { bankEvidence: { reference: bankReference } } : {}) },
      include: { journal: true, bankEvidence: true },
    });
    expect(events).toHaveLength(1);
    expect(events[0].journal.totalDebit.toFixed(2)).toBe(amount);
    expect(events[0].journal.totalCredit.toFixed(2)).toBe(amount);
    if (bankReference) expect(events[0].bankEvidence?.status).toBe('matched');
    return events[0].id;
  }

  async function assertWorkflowPosted(subjectRef: string, operationKind: string, eventId: string) {
    const requests = await prisma.nidhiWorkflowRequest.findMany({
      where: { ...fixture.scope, subjectRef, operationKind, financialEventId: eventId },
      select: { stage: true, executionStatus: true },
    });
    expect(requests).toEqual([{ stage: 'EXECUTED', executionStatus: 'POSTED' }]);
  }

  await t.test('Loan foreclosure at the manager limit posts exactly once', async () => {
    await priceLoan(maker, origin);
    await expect(dialog(maker).getByText(copy.quoteTotalDue + ' 9046.45', { exact: false })).toBeVisible();
    await submit(maker, dialog(maker).locator('.nidhi-compliance-box'), names.loan);
    await navigate(checker, approvals);
    await review(checker, names.loan, copy.wp28OpCollectionLoanRepayment, true);
    await navigate(manager, approvals);
    await sign(manager, names.loan, 'branchManager', copy.govRoleBranchManager);
    await navigate(checker, approvals);
    await review(checker, names.loan, copy.wp28OpCollectionLoanRepayment);
    await priceLoan(checker, origin);
    const posting = await browserAction(checker, 'executeV2LoanPayment',
      () => button(dialog(checker), copy.wp28ExecuteApprovedBtn).click());
    const eventId = await assertSinglePosting(fixture.loanId, 'loan_v2_bank_receipt', '9046.45', names.loanCredit);
    await repeatPosting(checker, posting, { eventId });
    expect(await assertSinglePosting(fixture.loanId, 'loan_v2_bank_receipt', '9046.45', names.loanCredit)).toBe(eventId);
    await assertWorkflowPosted(fixture.loanId, 'loanV2BankPayment', eventId);
    await expect(row(checker, names.loan)).toContainText('closed', { timeout: responseTimeout });
    await expect(row(checker, names.loan)).toContainText('0.00');
    const loan = await prisma.loan.findFirstOrThrow({ where: { ...fixture.scope, id: fixture.loanId } });
    expect(loan.outstandingPrincipal?.toFixed(2)).toBe('0.00');
  });

  const pdfPage = await browser.newPage();
  await pdfPage.setContent('<h1>Synthetic Nidhi closure request</h1><p>Signed browser fixture for closure and payout.</p>');
  const pdf = await pdfPage.pdf();
  await pdfPage.close();
  const cases = [
    { name: names.fd, amount: '9000.00', role: 'branchManager', kind: 'fd_v2_preclosed' },
    { name: names.rd, amount: '10000.00', role: 'management', kind: 'rd_v2_preclosed' },
  ] as const;
  const debitReferences = new Map<string, string>();
  for (const [index, scenario] of cases.entries()) {
    await t.test(scenario.name + ' requires ' + scenario.role + ' and books the liability once', async () => {
      await navigate(maker, deposits);
      await clickReady(maker, button(maker, copy.dep.quoteSettlementBtn));
      const modal = dialog(maker);
      await choose(modal.getByLabel(copy.dep.depositAccountColLabel), scenario.name);
      await modal.getByLabel(copy.customerTraceKindLabel).selectOption('PREMATURE_CLOSURE');
      await browserAction(maker, 'quoteSettlement', () => button(modal, copy.dep.quoteSettlementBtn).click());
      const quote = await prisma.nidhiDepositSettlement.findFirstOrThrow({
        where: { ...fixture.scope, accountId: fixture.depositIds[scenario.name], status: 'QUOTED' },
        select: { id: true, quoteHash: true, netPayable: true },
      });
      expect(quote.netPayable.toFixed(2)).toBe(scenario.amount);
      await expect(modal).toHaveCount(0);
      await button(row(maker, scenario.name), copy.policyInspectBtn).click();
      const boxes = modal.locator('.nidhi-compliance-box');
      await submit(maker, boxes.nth(0), scenario.name + '-closure', pdf);
      await submit(maker, boxes.nth(1), scenario.name + '-liability', pdf);
      await maker.keyboard.press('Escape');

      await navigate(checker, approvals);
      await review(checker, scenario.name, copy.wp28OpApproveSettlement, true);
      if (scenario.role === 'management') {
        await navigate(manager, approvals);
        await expect(delegateItem(manager, scenario.name)).toHaveCount(0);
        const requested = await prisma.nidhiWorkflowRequest.findFirstOrThrow({
          where: { ...fixture.scope, subjectRef: fixture.depositIds[scenario.name], operationKind: 'approveSettlement', stage: 'SUBMITTED' },
          select: { id: true, revision: true },
        });
        const rejected = await manager.request.post(origin + NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
          headers: { 'x-branch-id': fixture.scope.branchId, origin },
          data: { command: 'signOffClosureLimit', requestId: requested.id, expectedRevision: requested.revision, expectedQuoteHash: quote.quoteHash, amount: scenario.amount },
        });
        expect(rejected.status()).toBe(403);
        expect((await rejected.json()).error).toBe('NIDHI_GOVERNANCE_PERMISSION_DENIED:closure.approve');
      }
      const delegate = scenario.role === 'management' ? management : manager;
      await navigate(delegate, approvals);
      await sign(delegate, scenario.name, scenario.role, scenario.role === 'management' ? copy.govRoleManagement : copy.govRoleBranchManager);
      await navigate(checker, approvals);
      await review(checker, scenario.name, copy.wp28OpApproveSettlement);
      await review(checker, scenario.name, copy.wp28OpSettlementLiability);
      await navigate(checker, deposits);
      await button(row(checker, scenario.name), copy.policyInspectBtn).click();
      const booked = await browserAction(checker, 'executeSettlement',
        () => button(dialog(checker), copy.wp28ExecuteApprovedBtn).click());
      const subject = fixture.depositIds[scenario.name];
      const eventId = await assertSinglePosting(subject, scenario.kind, scenario.amount);
      await repeatPosting(checker, booked, { id: quote.id });
      expect(await assertSinglePosting(subject, scenario.kind, scenario.amount)).toBe(eventId);
      await assertWorkflowPosted(subject, 'approveSettlement', eventId);
      await assertWorkflowPosted(subject, 'settlementLiability', eventId);
      await expect(row(checker, scenario.name)).toContainText('PAYMENT_PENDING', { timeout: responseTimeout });
    });
    const payout = await prisma.nidhiDepositSettlement.findFirst({
      where: { ...fixture.scope, accountId: fixture.depositIds[scenario.name], status: 'PAYMENT_PENDING' },
      select: { id: true },
    });
    if (!payout) throw new Error('Liability posting is required before the payout case: ' + scenario.name);
    // Read the reference from the customer dialog to catch regressions in the workflow handoff.
    await navigate(maker, deposits);
    await button(row(maker, scenario.name), copy.wp28OpMaturityPayout).click();
    const shown = dialog(maker).getByText(copy.customerBankLineLabel + ' · settle-pay-', { exact: false });
    await expect(shown).toBeVisible();
    const reference = (await shown.innerText()).split(' · ').at(-1);
    expect(reference).toBe('settle-pay-' + payout.id);
    debitReferences.set(scenario.name, reference!);
    await maker.keyboard.press('Escape');
    t.diagnostic('Liability ready for ' + cases[index].name);
  }

  await t.test('Maker imports bank debits and independent checker confirms', async () => {
    const accounting = origin + NIDHI_CUSTOMER_ACCOUNTING_PATH;
    const openBank = async (page: Page) => {
      await navigate(page, accounting);
      await page.getByText(copy.customerBankSplitTitle, { exact: true }).first().click();
      const panel = page.locator('section[aria-labelledby=customer-bank-statement-import]');
      await expect(panel).toBeVisible();
      return panel;
    };
    const csv = ['date,reference,debit,credit', ...cases.map(item =>
      [fixture.today, debitReferences.get(item.name), item.amount, '0.00'].join(','))].join('\n');
    const panel = await openBank(maker);
    const form = panel.locator('form');
    await choose(form.getByLabel(copy.customerBankAccountLabel), names.bank);
    await form.getByLabel(copy.customerPeriodFromLabel).fill(fixture.today);
    await form.getByLabel(copy.customerPeriodToLabel).fill(fixture.today);
    await form.getByLabel(copy.customerStatementOpening).fill('100000.00');
    const closing = cases.reduce((total, item) => total.minus(item.amount), new Prisma.Decimal('100000.00'));
    await form.getByLabel(copy.customerStatementClosing).fill(closing.toFixed(2));
    await form.getByLabel(copy.customerStatementFile).setInputFiles({
      name: 'synthetic-closure-debits.csv', mimeType: 'text/csv', buffer: Buffer.from(csv),
    });
    await browserAction(maker, 'previewSyntheticStatement', () => button(form, copy.customerStatementValidate).click());
    await browserAction(maker, 'stageSyntheticStatement', () => button(panel, copy.customerEvidenceSubmit).click());
    const reviewPanel = await openBank(checker);
    await reviewPanel.locator('summary').filter({ hasText: copy.customerReviewPending }).click();
    await browserAction(checker, 'confirmSyntheticStatement', () => button(reviewPanel, copy.customerStatementConfirm).click());
  });

  for (const scenario of cases) {
    await t.test(scenario.name + ' posts only the approved debit, including on retry', async () => {
      const reference = debitReferences.get(scenario.name)!;
      await navigate(maker, deposits);
      await selectPayout(maker, scenario.name, reference);
      await submit(maker, dialog(maker).locator('.nidhi-compliance-box'), scenario.name + '-payout', pdf);
      await navigate(checker, approvals);
      await review(checker, scenario.name, copy.wp28OpMaturityPayout);
      await navigate(checker, deposits);
      await selectPayout(checker, scenario.name, reference);
      const payout = await browserAction(checker, 'settleMaturityPayout',
        () => button(dialog(checker), copy.wp28ExecuteApprovedBtn).click());
      const subject = fixture.depositIds[scenario.name];
      const settlement = await prisma.nidhiDepositSettlement.findFirstOrThrow({
        where: { ...fixture.scope, accountId: subject, status: 'PAID' }, select: { id: true },
      });
      const eventId = await assertSinglePosting(subject, 'maturity_paid', scenario.amount, reference);
      await repeatPosting(checker, payout, { id: settlement.id });
      expect(await assertSinglePosting(subject, 'maturity_paid', scenario.amount, reference)).toBe(eventId);
      await assertWorkflowPosted(subject, 'maturityPayout', eventId);
      await expect(row(checker, scenario.name)).toContainText('PAID', { timeout: responseTimeout });
      await expect(button(row(checker, scenario.name), copy.wp28OpMaturityPayout)).toHaveCount(0);
      const deposit = await prisma.nidhiDepositAccount.findFirstOrThrow({ where: { ...fixture.scope, id: subject } });
      expect(deposit.status).toBe('closed');
      const decoys = await prisma.bankStatementLine.findMany({
        where: { reference: 'wrong-' + scenario.name, statement: { bankAccount: fixture.scope } },
        select: { status: true },
      });
      expect(decoys).toEqual([{ status: 'unmatched' }]);
    });
  }
});

