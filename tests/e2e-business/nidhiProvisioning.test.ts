import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { hash } from 'bcryptjs';
import { generateSecret, generateSync } from 'otplib';
import { chromium } from 'playwright';
import prisma from '../../lib/db';
import {
  NIDHI_CUSTOMER_APP_PATH, NIDHI_CUSTOMER_CONTEXT_PATH, NIDHI_DEVELOPER_CUSTOMERS_PATH,
  NIDHI_CUSTOMER_PROFILE_PATH, NIDHI_DEVELOPER_LOGIN_PATH, NIDHI_LOGIN_PATH, NIDHI_RESET_PASSWORD_PATH,
} from '../../lib/nidhi/edition';

const require = createRequire(import.meta.url);
const run = promisify(execFile);

test('Developer registry request bootstraps a separate synthetic demo database', { timeout: 300_000 }, async (t) => {
  const database = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(database.protocol, 'mysql:');
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(database.hostname));
  assert.match(database.pathname, /^\/nidhi_sandbox_[a-z0-9_]+$/);
  const targetDatabase = new URL(process.env.NIDHI_PROVISIONING_TARGET_DATABASE_URL ?? '');
  assert.match(targetDatabase.pathname, /^\/nidhi_sandbox_[a-z0-9_]+$/);
  const customerSlug = targetDatabase.pathname.replace('/nidhi_sandbox_', '').replaceAll('_', '-');
  t.after(() => prisma.$disconnect());
  const tenantId = 'synthetic-control-plane';
  const password = randomBytes(24).toString('hex');
  const secret = generateSecret();
  const passwordHash = await hash(password, 12);
  await prisma.tenant.createMany({
    data: [
      { id: tenantId, slug: tenantId, name: 'Synthetic platform' },
      { id: 'synthetic-separate-platform', slug: 'synthetic-separate-platform', name: 'Separate platform' },
    ],
  });
  await prisma.user.createMany({
    data: [
      { tenantId, username: 'provisioning_developer', phone: '9000001311', name: 'Provisioning Developer', role: 'developer', passwordHash, totpSecret: secret },
      { tenantId, username: 'provisioning_no_mfa', phone: '9000001312', name: 'Developer without Authenticator', role: 'developer', passwordHash },
      { tenantId: 'synthetic-separate-platform', username: 'provisioning_other_tenant', phone: '9000001313', name: 'Other Developer', role: 'developer', passwordHash, totpSecret: secret },
    ],
  });
  const plan = 'synthetic-provisioning-plan';
  await prisma.subscriptionPlanCatalog.create({
    data: { plan, displayName: 'Synthetic plan', monthlyPrice: 0, maxBranches: 2, maxAgents: 1, maxActiveLoans: 1, features: '[]' },
  });

  const origin = 'http://127.0.0.1:3108';
  const env = {
    ...process.env, NODE_ENV: 'development', NEXT_DIST_DIR: '.next/nidhi-provisioning-e2e',
    DEPLOYMENT_EDITION: 'ZOLOFUND', NIDHI_CONTROL_PLANE_TENANT_ID: tenantId,
    AUTH_URL: origin, NEXTAUTH_URL: origin, ALLOW_ROOT_DOMAIN_LOGIN: 'true',
  };
  for (const key of ['NIDHI_ENVIRONMENT', 'NIDHI_TENANT_ID', 'NIDHI_ORIGIN'] as const) delete (env as NodeJS.ProcessEnv)[key];
  const server = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'dev', '--webpack', '-p', '3108', '-H', '127.0.0.1'], {
    env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  server.stdout.on('data', (line) => { logs = (logs + String(line)).slice(-6000); });
  server.stderr.on('data', (line) => { logs = (logs + String(line)).slice(-6000); });
  t.after(() => { server.kill(); });
  const loginUrl = origin + NIDHI_DEVELOPER_LOGIN_PATH;
  const deadline = Date.now() + 90_000;
  let ready = false;
  do {
    ready = await fetch(loginUrl, { signal: AbortSignal.timeout(12_000) })
      .then((response) => response.ok, () => false);
    if (!ready) await delay(500);
  } while (!ready && server.exitCode === null && Date.now() < deadline);
  assert.ok(ready, logs);

  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
  t.after(() => browser.close());
  async function login(username: string) {
    const page = await browser.newPage();
    await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('form[data-hydrated="1"]').waitFor();
    await page.locator('input[name="username"]').fill(username);
    await page.locator('input[name="password"]').fill(password);
    const timeRemaining = 30_000 - Date.now() % 30_000;
    if (timeRemaining < 8_000) await delay(timeRemaining + 200);
    await page.locator('input[name="totpCode"]').fill(generateSync({ secret }));
    try {
      await Promise.all([
        page.waitForURL(origin + NIDHI_DEVELOPER_CUSTOMERS_PATH, { waitUntil: 'domcontentloaded', timeout: 45_000 }),
        page.getByRole('button', { name: 'Sign in', exact: true }).click(),
      ]);
    } catch (error) {
      throw new Error(`The synthetic Developer did not reach the registry: ${username}\n${logs}`, { cause: error });
    }
    return page;
  }

  const noMfa = await login('provisioning_no_mfa');
  await noMfa.getByRole('link', { name: 'Sign in with authenticator' }).waitFor();
  assert.equal(await noMfa.getByRole('button', { name: 'Save draft' }).count(), 0);
  await noMfa.close();
  const otherTenant = await login('provisioning_other_tenant');
  assert.equal((await otherTenant.request.get(origin + NIDHI_DEVELOPER_CUSTOMERS_PATH)).status(), 404);
  await otherTenant.close();

  const page = await login('provisioning_developer');
  async function fillDraft(slug: string, name: string) {
    await page.getByLabel('Legal company name').fill(name);
    await page.getByLabel('Company registration number').fill('SYN-10917');
    await page.getByLabel('Customer slug').fill(slug);
    await page.getByLabel('Contact email').fill('board@synthetic.example');
    await page.getByLabel('Subscription plan').selectOption(plan);
  }
  await fillDraft(customerSlug, 'Synthetic Cooperative');
  const id = await page.locator('input[name="id"]').first().inputValue();
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByText('Customer draft saved.').waitFor();
  await page.getByText('Synthetic Cooperative', { exact: true }).click();
  await page.getByRole('button', { name: 'Validate local plan' }).click();
  await page.getByText('Local plan validated. No deployment has been created.').waitFor();

  await fillDraft(customerSlug, 'Synthetic Cooperative');
  // Replay the original request ID when the form is serialized. Hydration can
  // replace a hidden input's value between filling the draft and clicking Save.
  await page.locator('form').filter({ has: page.getByRole('button', { name: 'Save draft' }) }).evaluate((form, value) => {
    form.addEventListener('formdata', event => (event as FormDataEvent).formData.set('id', value), { once: true });
  }, id);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByText('Customer draft saved.').waitFor();

  await fillDraft(customerSlug, 'Synthetic Cooperative');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByText('A request already uses this identifier or slug.').waitFor();

  await fillDraft('synthetic-hosted', 'Synthetic Hosted');
  await page.getByLabel('Environment', { exact: true }).selectOption('hosted_uat');
  await page.getByLabel('Proposed domain').fill('uat.synthetic.example');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByText('Customer draft saved.').waitFor();
  await page.getByText('Synthetic Hosted', { exact: true }).click();
  await page.getByText('Hosted UAT requires domain and TLS verification and an approved infrastructure adapter.').waitFor();

  assert.equal(await prisma.nidhiProvisioningRequest.count({ where: { id, tenantId, state: 'validated' } }), 1);
  assert.equal(await prisma.nidhiProvisioningRequest.count({ where: { tenantId, environment: 'hosted_uat', state: 'draft' } }), 1);
  assert.equal(await prisma.auditLog.count({ where: { tenantId, entityId: id, entityType: 'nidhi_provisioning_request' } }), 2);
  assert.equal(await prisma.tenant.count({ where: { slug: customerSlug } }), 0);

  const viewportAtTop = () => page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    const heading = document.querySelector('h1')?.getBoundingClientRect();
    const topbar = document.querySelector('.topbar')?.getBoundingClientRect();
    return heading && topbar && heading.top >= topbar.bottom;
  });
  assert.ok(await viewportAtTop(), 'The desktop topbar must clear the registry heading');
  const captureOptions = { fullPage: true, style: 'nextjs-portal { visibility: hidden; }' };
  if (process.env.NIDHI_PROVISIONING_SCREENSHOT_PATH) {
    await page.screenshot({ path: process.env.NIDHI_PROVISIONING_SCREENSHOT_PATH, ...captureOptions });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await viewportAtTop(), 'The mobile topbar must clear the registry heading');
  assert.ok(await page.getByRole('link', { name: 'Developer home' }).isVisible());
  assert.equal(await page.locator('.sidebar').isVisible(), false);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (process.env.NIDHI_PROVISIONING_MOBILE_SCREENSHOT_PATH) {
    await page.screenshot({ path: process.env.NIDHI_PROVISIONING_MOBILE_SCREENSHOT_PATH, ...captureOptions });
  }

  const targetOrigin = 'http://127.0.0.1:3112';
  function prepare(overrides: NodeJS.ProcessEnv = {}, args: string[] = []) {
    return run(process.execPath, [require.resolve('tsx/cli'), 'scripts/prepare-nidhi-customer-demo.ts', id, ...args], {
      timeout: 60_000,
      env: { ...process.env,
        NIDHI_DEMO_REGISTRY_DATABASE_URL: database.href,
        NIDHI_DEMO_TARGET_DATABASE_URL: targetDatabase.href,
        NIDHI_DEMO_TARGET_ORIGIN: targetOrigin,
        NIDHI_DEMO_HEAD_OFFICE_NAME: 'Synthetic Head Office',
        NIDHI_CONTROL_PLANE_TENANT_ID: tenantId, ...overrides,
      },
    });
  }
  await assert.rejects(() => prepare({ NIDHI_DEMO_TARGET_DATABASE_URL: database.href }), /NIDHI_DEMO_DATABASE_BOUNDARY_INVALID/);
  const first = JSON.parse((await prepare()).stdout);
  assert.deepEqual(first, { requestId: id, tenantId: customerSlug, state: 'resources_prepared', productionFinancialExecution: false });
  assert.deepEqual(JSON.parse((await prepare()).stdout), first);
  await assert.rejects(() => prepare({ NIDHI_DEMO_TARGET_ORIGIN: 'http://127.0.0.1:3113' }), /NIDHI_DEMO_TARGET_ALREADY_ASSIGNED/);

  const target = new PrismaClient({ datasourceUrl: targetDatabase.href });
  try {
    assert.equal(await target.tenant.count({ where: { id: customerSlug } }), 1);
    assert.equal(await target.branch.count({ where: { tenantId: customerSlug, code: 'HO', name: 'Synthetic Head Office' } }), 1);
    assert.equal(await target.tenantSubscription.count({ where: { tenantId: customerSlug, plan, maxBranches: 1 } }), 1);
    assert.equal(await target.accountingPeriod.count({ where: { tenantId: customerSlug, appType: 'microlending', status: 'open' } }), 1);
    assert.equal(await target.user.count({ where: { tenantId: customerSlug } }), 0);
  } finally {
    await target.$disconnect();
  }
  assert.equal(await prisma.auditLog.count({ where: { tenantId, entityId: id, action: 'nidhi_demo_resources_prepared' } }), 1);
  assert.equal(await prisma.auditLog.count({ where: { tenantId, entityId: id, action: 'nidhi_demo_target_reserved' } }), 1);
  assert.equal(await prisma.tenant.count({ where: { slug: customerSlug } }), 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText('Resources prepared', { exact: true }).waitFor();
  await page.getByText('Synthetic Cooperative', { exact: true }).click();
  await page.getByText('Use the local operator command to send the first administrator invitation.').waitFor();
  if (process.env.NIDHI_DEMO_PREPARED_SCREENSHOT_PATH) {
    await viewportAtTop();
    await page.screenshot({ path: process.env.NIDHI_DEMO_PREPARED_SCREENSHOT_PATH, ...captureOptions });
  }

  const adminUsername = 'synthetic_first_admin';
  const adminEmail = `demo-${randomBytes(6).toString('hex')}@synthetic.test`;
  const inviteEnv = {
    NIDHI_DEMO_FIRST_ADMIN_NAME: 'Synthetic First Administrator',
    NIDHI_DEMO_FIRST_ADMIN_USERNAME: adminUsername,
    NIDHI_DEMO_FIRST_ADMIN_PHONE: '9000001328',
    NIDHI_DEMO_FIRST_ADMIN_EMAIL: adminEmail,
  };
  const sendInvite = (overrides: NodeJS.ProcessEnv = {}) =>
    prepare({ ...inviteEnv, ...overrides }, ['--invite-first-admin']);
  await assert.rejects(() => sendInvite({ NIDHI_DEMO_FIRST_ADMIN_EMAIL: 'outside@external.test' }),
    /NIDHI_LOCAL_INVITATION_EMAIL_REQUIRED/);

  const mailpitHttpPort = Number(process.env.NIDHI_TEST_MAILPIT_HTTP_PORT);
  if (!Number.isInteger(mailpitHttpPort) || mailpitHttpPort < 1) {
    await assert.rejects(() => sendInvite({ NIDHI_CUSTOMER_MAILPIT_SMTP_PORT: '' }), /NIDHI_DEMO_MAILPIT_REQUIRED/);
    return;
  }

  const inviteResult = JSON.parse((await sendInvite()).stdout);
  assert.deepEqual(inviteResult, { requestId: id, tenantId: customerSlug, state: 'first_admin_invited', productionFinancialExecution: false });
  await assert.rejects(() => sendInvite({ NIDHI_DEMO_FIRST_ADMIN_USERNAME: 'other_admin' }),
    /NIDHI_DEMO_FIRST_ADMIN_ALREADY_ASSIGNED/);
  const mailbox = `http://127.0.0.1:${mailpitHttpPort}`;
  const search = new URL('/api/v1/search', mailbox);
  search.searchParams.set('query', `to:${adminEmail}`);
  const items = await (await fetch(search)).json() as { messages: { ID: string }[] };
  assert.equal(items.messages.length, 1);
  const mail = await (await fetch(new URL(`/api/v1/message/${encodeURIComponent(items.messages[0].ID)}`, mailbox))).json() as { HTML: string };
  const code = mail.HTML.match(/<strong>([A-F0-9]{12})<\/strong>/)?.[1];
  assert.ok(code, 'The isolated inbox must contain a one-time administrator code');

  const customerServer = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'dev', '--webpack', '-p', '3112', '-H', '127.0.0.1'], {
    env: {
      ...process.env, NODE_ENV: 'development', NEXT_DIST_DIR: '.next/nidhi-provisioned-customer-e2e',
      DEPLOYMENT_EDITION: 'NIDHI_CORE', NIDHI_ENVIRONMENT: 'sandbox', NIDHI_CUSTOMER_WORKSPACE: 'local_demo',
      NIDHI_TENANT_ID: customerSlug, NIDHI_ORIGIN: targetOrigin, DATABASE_URL: targetDatabase.href,
      AUTH_URL: targetOrigin, NEXTAUTH_URL: targetOrigin,
    },
    stdio: 'ignore',
  });
  t.after(() => { customerServer.kill(); });
  const targetLogin = targetOrigin + NIDHI_LOGIN_PATH;
  const targetDeadline = Date.now() + 90_000;
  let targetReady = false;
  do {
    targetReady = await fetch(targetLogin, { signal: AbortSignal.timeout(12_000) })
      .then((response) => response.ok, () => false);
    if (!targetReady) await delay(500);
  } while (!targetReady && customerServer.exitCode === null && Date.now() < targetDeadline);
  assert.ok(targetReady, 'The independently provisioned customer runtime should start');
  const firstAdminPage = await browser.newPage();
  const resetUrl = new URL(NIDHI_RESET_PASSWORD_PATH, targetOrigin);
  resetUrl.searchParams.set('identifier', adminUsername);
  await firstAdminPage.goto(resetUrl.href);
  await firstAdminPage.locator('form[data-hydrated="1"]').waitFor();
  const adminPassword = randomBytes(24).toString('hex');
  await firstAdminPage.locator('input[name="code"]').fill(code);
  await firstAdminPage.locator('input[name="newPassword"]').fill(adminPassword);
  await firstAdminPage.locator('button[type="submit"]').click();
  await firstAdminPage.locator('.nidhi-status').waitFor();
  await firstAdminPage.goto(targetLogin);
  await firstAdminPage.locator('form[data-hydrated="1"]').waitFor();
  await firstAdminPage.locator('input[name="username"]').fill(adminUsername);
  await firstAdminPage.locator('input[name="password"]').fill(adminPassword);
  await Promise.all([
    firstAdminPage.waitForURL(targetOrigin + NIDHI_CUSTOMER_APP_PATH, { timeout: 60_000 }),
    firstAdminPage.locator('button[type="submit"]').click(),
  ]);
  const contextResponse = await firstAdminPage.request.get(targetOrigin + NIDHI_CUSTOMER_CONTEXT_PATH);
  assert.equal(contextResponse.status(), 200);
  const context = (await contextResponse.json()).data;
  assert.equal(context.activeBranch.name, 'Synthetic Head Office');
  assert.equal(context.role, 'superadmin');
  assert.equal(context.financialAuthority.reviewer, null);
  assert.equal(context.productionFinancialExecution, false);
  assert.equal(JSON.parse((await sendInvite()).stdout).state, 'first_admin_accepted');

  await firstAdminPage.goto(targetOrigin + NIDHI_CUSTOMER_PROFILE_PATH);
  const authenticator = firstAdminPage.locator('section[aria-labelledby="customer-authenticator-title"]');
  await authenticator.locator('input[name="currentPassword"]').fill(adminPassword);
  await authenticator.locator('button[type="submit"]').click();
  const setupKey = authenticator.getByTestId('nidhi-authenticator-key');
  await setupKey.waitFor();
  const firstAdminSecret = (await setupKey.innerText()).trim();
  async function nextAuthenticatorCode() {
    const timeRemaining = 30_000 - Date.now() % 30_000;
    if (timeRemaining < 8_000) await delay(timeRemaining + 200);
    return generateSync({ secret: firstAdminSecret });
  }
  await authenticator.locator('input[name="code"]').fill(await nextAuthenticatorCode());
  await Promise.all([
    firstAdminPage.waitForURL(targetLogin),
    authenticator.locator('button[type="submit"]').click(),
  ]);
  assert.equal((await firstAdminPage.request.get(targetOrigin + NIDHI_CUSTOMER_CONTEXT_PATH)).status(), 403);
  await firstAdminPage.locator('form[data-hydrated="1"]').waitFor();
  await firstAdminPage.locator('input[name="username"]').fill(adminUsername);
  await firstAdminPage.locator('input[name="password"]').fill(adminPassword);
  await firstAdminPage.locator('input[name="totpCode"]').fill(await nextAuthenticatorCode());
  await Promise.all([
    firstAdminPage.waitForURL(targetOrigin + NIDHI_CUSTOMER_APP_PATH, { timeout: 60_000 }),
    firstAdminPage.locator('button[type="submit"]').click(),
  ]);
});
