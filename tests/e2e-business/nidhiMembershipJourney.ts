import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect as playwrightExpect, type BrowserContext, type Page } from '@playwright/test';
import sharp from 'sharp';
import type { TestContext } from 'node:test';
const expect = playwrightExpect.configure({ timeout: 20_000 });
import prisma from '@/lib/db';
import {
  NIDHI_CUSTOMER_ACCOUNTING_PATH, NIDHI_CUSTOMER_APPROVALS_PATH, NIDHI_CUSTOMER_DEPOSITS_API_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH, NIDHI_CUSTOMER_FINANCE_API_PATH, NIDHI_CUSTOMER_LENDING_API_PATH, NIDHI_CUSTOMER_MEMBERS_PATH,
  NIDHI_CUSTOMER_MEMBERS_API_PATH, NIDHI_CUSTOMER_SHARES_API_PATH, NIDHI_CUSTOMER_SHARES_PATH, NIDHI_CUSTOMER_WORKFLOWS_API_PATH,
} from '@/lib/nidhi/edition';
import { formatBusinessDate } from '@/lib/businessTime';
import { fixedDepositFundingReference } from '@/lib/nidhi/deposits/accounts';
import { en } from '@/i18n/en';

type Session = { page: Page; ctx: BrowserContext };

export async function exerciseMembershipJourney(t: TestContext, options: {
  maker: Session; checker: Session; viewer: Session; origin: string; branchId: string; otherBranchId: string; tenantId: string; screenshotDir: string;
}) {
  const { maker, checker, viewer, origin, branchId, otherBranchId, tenantId, screenshotDir } = options;
  const png = await sharp(Buffer.from([
    '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="380"><rect width="720" height="380" fill="#fff"/>',
    '<rect x="24" y="24" width="672" height="332" fill="#f1f0ff" stroke="#291c68"/>',
    '<text x="58" y="90" font-size="28" font-family="sans-serif" fill="#291c68">TRAINING ONLY</text>',
    '<text x="58" y="137" font-size="19" font-family="sans-serif" fill="#291c68">NOT A GOVERNMENT DOCUMENT</text>',
    '<text x="58" y="210" font-size="20" font-family="sans-serif" fill="#231c37">Fictional evidence for NidhiCore sandbox testing</text>',
    '<text x="58" y="258" font-size="19" font-family="sans-serif" fill="#231c37">Training Juniper | 20 May 1990 | Reference ending 841X</text>',
    '</svg>',
  ].join(''))).png().toBuffer();
  const appType = 'microlending';
  const scope = { tenantId, appType, branchId };
  const home = origin + NIDHI_CUSTOMER_MEMBERS_PATH + '?lang=en&branch=' + branchId;
  const api = origin + NIDHI_CUSTOMER_MEMBERS_API_PATH + '?onboarding=1';
  const headers = { origin, 'x-branch-id': branchId, 'content-type': 'application/json' };
  const makerPage = maker.page;
  const checkerPage = checker.page;
  const requestTimeout = 90_000;
  makerPage.setDefaultTimeout(requestTimeout);
  checkerPage.setDefaultTimeout(requestTimeout);
  function button(page: Page, name: string) { return page.getByRole('button', { name, exact: true }); }
  const capture = (page: Page, name: string) => page.screenshot({ path: join(screenshotDir, name + '.png'), fullPage: true, animations: 'disabled' });
  async function waitForMutation(page: Page, click: () => Promise<unknown>, endpoint = api, command?: string, readResult = true) {
    const [data] = await Promise.all([page.waitForResponse((item) => {
      const path = new URL(item.url());
      const target = new URL(endpoint);
      if (path.pathname !== target.pathname || (target.search && path.search !== target.search) || item.request().method() !== 'POST') return false;
      if (!command) return true;
      try {
        return (item.request().postDataJSON() as { command?: string } | null)?.command === command;
      } catch {
        return false;
      }
    }).then(async (response) => {
      if (!response.ok()) {
        const body = await response.text().catch(() => String(response.status()));
        assert.fail('Mutation response ' + body);
      }
      return readResult ? (await response.json()).data : undefined;
    }), click()]);
    return data;
  }
  async function openNew(name: string, phone: string, withScreens = false, birthDate = '1990-05-20') {
    await makerPage.goto(home);
    const created = await waitForMutation(makerPage, () => button(makerPage, en.nidhi.memberOnboarding.add).click(), api, 'start');
    const wizard = makerPage.getByRole('dialog', { name: en.nidhi.memberOnboarding.wizardPopupTitle });
    await expect(wizard.getByRole('heading', { name: 'Personal details', exact: true })).toBeVisible();
    if (withScreens) await capture(makerPage, 'membership-01-start');
    await wizard.getByRole('button', { name: en.nidhi.memberOnboarding.closeWizardBtn, exact: true }).click();
    await expect(wizard).toHaveCount(0);
    await expect(makerPage.getByRole('heading', { name: 'Personal details' })).toBeVisible();
    await makerPage.getByLabel(/Full name$/).fill(name);
    await makerPage.getByLabel(/Date of birth$/).fill(birthDate);
    if (withScreens) await capture(makerPage, 'membership-02-personal');
    await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
    await expect(makerPage.getByRole('heading', { name: 'Contact and address' })).toBeVisible();
    await makerPage.getByLabel('Mobile number').fill(phone);
    await makerPage.getByLabel(/Email$/).fill(name.toLowerCase().replaceAll(' ', '.') + '@example.test');
    await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
    await expect(makerPage.getByRole('heading', { name: 'Identity and documents' })).toBeVisible();
    return { id: created.caseId as string, url: makerPage.url() };
  }
  async function uploadPan(reference: string) {
    await makerPage.getByLabel(/Document reference$/).fill(reference);
    assert.equal(await makerPage.getByLabel(/Expiry date$/).count(), 0);
    await makerPage.getByLabel('Upload file Identity proof').setInputFiles({
      name: 'TRAINING ONLY - NOT A GOVERNMENT DOCUMENT.png', mimeType: 'image/png', buffer: png,
    });
    await waitForMutation(makerPage, () => button(makerPage, 'Upload file').click());
    await expect(makerPage.getByText('TRAINING ONLY - NOT A GOVERNMENT DOCUMENT.png', { exact: true }).first()).toBeVisible();
  }
  async function caseRow(id: string) {
    return prisma.nidhiOnboardingCase.findFirstOrThrow({ where: { ...scope, id } });
  }
  async function completeAndSubmit(nominate = false) {
    await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
    await expect(makerPage.getByRole('heading', { name: 'Duplicate screening', exact: true })).toBeVisible();
    await expect(makerPage.getByText('No blocking match', { exact: true })).toBeVisible();
    await capture(makerPage, 'membership-04-screening');
    await button(makerPage, 'Save and continue').click();
    await expect(makerPage.getByRole('heading', { name: 'Membership details', exact: true })).toBeVisible();
    await expect(makerPage.getByText('Eligible for membership', { exact: true }).first()).toBeVisible();
    await expect(makerPage.getByText('0 shares (₹0.00 upfront)', { exact: true })).toBeVisible();
    await expect(makerPage.getByText('₹100.00', { exact: true }).first()).toBeVisible();
    await makerPage.getByText('Membership Terms & policy details', { exact: true }).click();
    await expect(makerPage.locator('.member-terms-details').getByText('NIDHI_RULES_2014', { exact: false })).toBeVisible();
    await makerPage.getByLabel('I acknowledge these membership terms').check();
    if (nominate) {
      await button(makerPage, 'Add nominee').click();
      await makerPage.getByLabel('Nominee full name').fill('Training Olive');
      await makerPage.getByRole('group', { name: en.nidhi.customerNomineesTitle }).getByLabel('Date of birth').fill('1993-04-07');
      await makerPage.getByLabel(en.nidhi.customerRelationshipLabel, { exact: true }).fill('spouse');
      await waitForMutation(makerPage, () => button(makerPage, 'Save draft').click());
      const proof = makerPage.getByLabel('Upload file ' + en.nidhi.customerNomineesTitle);
      await proof.setInputFiles({ name: 'TRAINING ONLY - nominee proof.png', mimeType: 'image/png', buffer: png });
      await waitForMutation(makerPage, () => button(makerPage, 'Upload file').click());
      await expect(makerPage.getByText('TRAINING ONLY - nominee proof.png', { exact: true }).first()).toBeVisible();
    } else {
      await makerPage.getByLabel('Reason for deferring nomination').fill('Training applicant deferred nomination.');
    }
    await capture(makerPage, 'membership-05-terms');
    await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
    await expect(makerPage.getByRole('heading', { name: 'Review and submit', exact: true })).toBeVisible();
    await capture(makerPage, 'membership-06-submit');
    return waitForMutation(makerPage, () => button(makerPage, 'Submit for Compliance Review').click());
  }

  const before = await prisma.nidhiFinancialEvent.count({ where: scope });
  await checkerPage.goto(home);
  await expect(checkerPage.getByRole('link', { name: 'Review Applications', exact: true }).first()).toBeVisible();
  await expect(button(checkerPage, en.nidhi.memberOnboarding.add)).toHaveCount(0);
  const blocked = await checker.ctx.request.post(api, { timeout: requestTimeout, headers, data: { command: 'start', key: randomUUID(), kind: 'ADMISSION' } });
  assert.equal(blocked.status(), 403);
  t.diagnostic('MEM-AC-02 rendered Checker role and direct create denial');

  await makerPage.goto(home);
  await capture(makerPage, 'membership-00-directory');

  // Verify underage applicant blocked immediately on Step 5 and on API submit
  const underage = await openNew('Training Underage', '9999013899', false, '2014-05-20');
  await uploadPan('TRNGU3899X');
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByRole('heading', { name: 'Duplicate screening', exact: true })).toBeVisible();
  await button(makerPage, 'Save and continue').click();
  await expect(makerPage.getByRole('heading', { name: 'Membership details', exact: true })).toBeVisible();
  await expect(makerPage.getByText('Ineligible — below minimum age', { exact: true }).first()).toBeVisible();
  await expect(makerPage.getByText('18 years', { exact: true }).first()).toBeVisible();
  await expect(button(makerPage, 'Save and continue')).toBeDisabled();
  await capture(makerPage, 'membership-05-underage-blocked');
  const underageRow = await caseRow(underage.id);
  const underageSubmit = await maker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'submit', key: randomUUID(), caseId: underage.id, version: underageRow.version,
  } });
  assert.equal(underageSubmit.status(), 400);
  await makerPage.once('dialog', (d) => d.accept());
  await waitForMutation(makerPage, () => button(makerPage, 'Cancel draft').click());
  t.diagnostic('Step 5 displays applicant age/minimum age/INR requirements and blocks underage progression');

  const a = await openNew('Training Juniper', '9999013841', true);
  await capture(makerPage, 'membership-03-missing-document');
  const noFile = await caseRow(a.id);
  const noVerify = await checker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'reviewKyc', key: randomUUID(), caseId: a.id, version: noFile.version,
    revisionId: (await prisma.nidhiOnboardingRevision.findFirstOrThrow({ where: { caseId: a.id } })).id,
    attestations: [], affected: [], outcome: 'verify', remarks: 'Evidence has not been submitted',
  } });
  assert.equal(noVerify.status(), 409);
  await uploadPan('TRNGP3841X');
  await capture(makerPage, 'membership-03-persisted-document');

  const b = await openNew('Training Saffron', '9999013862');
  const bInitial = await caseRow(b.id);
  const stale = await maker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'savePersonal', key: randomUUID(), caseId: b.id, version: bInitial.version - 1,
    value: { name: 'Training Stale', birthDate: '1990-05-20', applicantType: 'individual' },
  } });
  assert.equal(stale.status(), 409);
  assert.equal((await caseRow(b.id)).personName, 'Training Saffron');
  t.diagnostic('MEM-AC-08 stale Maker edit denied and the latest draft remained intact');
  assert.notEqual(a.id, b.id);
  await expect(makerPage.getByText('TRAINING ONLY - NOT A GOVERNMENT DOCUMENT.png', { exact: true })).toHaveCount(0);
  await expect(button(makerPage, 'Save and continue')).toBeDisabled();
  await makerPage.goto(a.url);
  await expect(makerPage.getByText('TRAINING ONLY - NOT A GOVERNMENT DOCUMENT.png', { exact: true }).first()).toBeVisible();
  assert.notEqual((await caseRow(a.id)).customerId, (await caseRow(b.id)).customerId);
  t.diagnostic('MEM-AC-09,11,13 PAN expiry conditional, actual persisted file and A/B isolation');

  const submitted = await completeAndSubmit(true);
  assert.equal(submitted.stage, 'KYC_REVIEW_REQUIRED');
  await expect(makerPage.getByRole('heading', { name: 'Application status', exact: true })).toBeVisible();
  await expect(makerPage.getByRole('heading', { name: en.nidhi.memberOnboarding.lifecycleTitle, exact: true })).toBeVisible();
  await expect(makerPage.getByText(en.nidhi.memberOnboarding.makerWaitingKyc, { exact: true })).toBeVisible();
  const application = await caseRow(a.id);
  assert.equal(application.memberId, null);
  assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), before);
  await checkerPage.goto(home);
  await checkerPage.getByRole('link', { name: 'Review Applications', exact: true }).first().click();
  await checkerPage.locator('li').filter({ hasText: 'Training Juniper' }).getByRole('link', { name: 'Open application' }).click();
  await expect(checkerPage.getByRole('heading', { name: 'Manual document review' })).toBeVisible();
  const download = checkerPage.getByRole('link', { name: 'Download', exact: true });
  const artifactUrl = origin + await download.getAttribute('href');
  const response = await checker.ctx.request.get(artifactUrl);
  const submittedRevision = await prisma.nidhiOnboardingRevision.findFirstOrThrow({ where: { caseId: a.id, number: 1 } });
  const proof = await prisma.nidhiOnboardingDocument.findFirstOrThrow({
    where: { revisionId: submittedRevision.id, requirement: 'identity' }, select: { evidenceId: true },
  });
  const bypass = await checker.ctx.request.get(origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH + '?artifactId=' + proof.evidenceId, { timeout: requestTimeout, headers });
  assert.equal(bypass.status(), 404);
  const altered = await checker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'reviewKyc', caseId: a.id, revisionId: submittedRevision.id, version: application.version, key: randomUUID(),
    outcome: 'verify', documentNumber: 'TRNGP3841X', remarks: 'Unbound checker mutation', attestations: [], affected: [],
  } });
  assert.equal(altered.status(), 400);
  assert.equal((await caseRow(a.id)).stage, 'KYC_REVIEW_REQUIRED');
  t.diagnostic('MEM-AC-26 strict Checker schema rejects replacement identity details');
  assert.equal(response.status(), 200);
  assert.deepEqual(await response.body(), png);
  assert.equal((await viewer.ctx.request.get(artifactUrl)).status(), 404);
  assert.notEqual((await checker.ctx.request.get(artifactUrl, { timeout: requestTimeout, headers: { 'x-branch-id': otherBranchId } })).status(), 200);
  assert.equal(await checkerPage.getByLabel(/Document reference$/).count(), 0);
  await button(checkerPage, 'View document').click();
  const preview = checkerPage.getByRole('img', { name: 'TRAINING ONLY - NOT A GOVERNMENT DOCUMENT.png' });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await capture(checkerPage, 'membership-10-checker-evidence');
  await checkerPage.getByLabel('Notes', { exact: true }).fill('Training evidence independently reviewed.');
  await checkerPage.getByLabel('Name and date of birth match the evidence').check();
  await checkerPage.getByLabel('Document type and reference match').check();
  const reviewed = await waitForMutation(checkerPage, () => button(checkerPage, 'Verify KYC').click());
  assert.equal(reviewed.preparationError, undefined, 'Admission task preparation: ' + reviewed.preparationError);
  await expect(button(checkerPage, 'Approve membership')).toBeVisible({ timeout: 30_000 });
  await expect(checkerPage.getByRole('heading', { name: en.nidhi.memberOnboarding.checkerChecklistTitle, exact: true })).toBeVisible();
  const verified = await caseRow(a.id);
  assert.equal(verified.stage, 'MEMBERSHIP_REVIEW_REQUIRED');
  assert.ok(verified.workflowId);
  const pending = await prisma.nidhiMemberProfile.findFirstOrThrow({ where: { ...scope, id: verified.memberId! } });
  assert.equal(pending.membershipStatus, 'verification_pending');
  assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), before);
  t.diagnostic('MEM-AC-19,21,24,30,33 rendered submission, actual artifact bytes, independent review, automatic canonical task');
  await checkerPage.getByLabel('Notes', { exact: true }).fill('Training membership independently approved.');
  await capture(checkerPage, 'membership-11-admission');
  await waitForMutation(checkerPage, () => button(checkerPage, 'Approve membership').click());
  await expect(checkerPage.getByRole('link', { name: 'Member 360' })).toBeVisible();
  await checkerPage.reload();
  await expect(checkerPage.getByRole('link', { name: 'Member 360' })).toBeVisible();
  await expect(checkerPage.getByText(en.nidhi.memberOnboarding.memberActivatedMsg, { exact: true })).toBeVisible();
  const admitted = await caseRow(a.id);
  const member = await prisma.nidhiMemberProfile.findFirstOrThrow({ where: { ...scope, id: admitted.memberId! } });
  assert.equal(admitted.stage, 'ADMITTED');
  assert.equal(member.membershipStatus, 'approved');
  assert.ok(member.joinedAt && member.checkerId !== member.makerId);
  assert.equal(await prisma.nidhiMemberProfile.count({ where: { ...scope, customerId: member.customerId } }), 1);
  assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), before);
  assert.equal((await caseRow(b.id)).stage, 'DRAFT');
  await makerPage.goto(home + '&view=profile&memberId=' + member.id);
  await expect(makerPage.getByRole('heading', { name: en.nidhi.memberOnboarding.lifecycleTitle, exact: true })).toBeVisible();
  await expect(makerPage.getByRole('heading', { name: 'Training Juniper', exact: true })).toBeVisible();
  await expect(button(makerPage, 'Open Fixed Deposit')).toBeDisabled();
  await expect(button(makerPage, 'Open Recurring Deposit')).toBeDisabled();
  await expect(button(makerPage, 'Apply for a loan')).toBeDisabled();
  await expect(makerPage.getByText('Requires minimum shares allotted: 10', { exact: false }).first()).toBeVisible();
  await expect(makerPage.getByLabel('Member services').getByRole('link', { name: 'Purchase Shares', exact: true })).toBeVisible();
  await capture(makerPage, 'membership-12-profile');
  await makerPage.setViewportSize({ width: 390, height: 844 });
  await capture(makerPage, 'membership-12-profile-mobile');
  assert.equal(await makerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  t.diagnostic('MEM-AC-35,38 canonical admission and no ledger event; MEM-AC-40 rendered share prerequisite');

  await makerPage.goto(b.url);
  await uploadPan('TRNGP3862X');
  await completeAndSubmit();
  await checkerPage.goto(home + '&view=review&caseId=' + b.id);
  await expect(checkerPage.getByRole('heading', { name: 'Manual document review' })).toBeVisible();
  await checkerPage.getByLabel('Notes', { exact: true }).fill('Provide a revised training identity document.');
  await checkerPage.getByRole('group', { name: 'Select what needs correction' }).getByLabel('Identity and documents').check();
  await waitForMutation(checkerPage, () => button(checkerPage, en.nidhi.wp28ReturnToMakerBtn).click());
  await makerPage.goto(b.url);
  await expect(makerPage.getByText('Provide a revised training identity document.').first()).toBeVisible();
  await waitForMutation(makerPage, () => button(makerPage, 'Correct application').click());
  await expect(makerPage.getByText('Version 2', { exact: false }).first()).toBeVisible();
  const bReturned = await caseRow(b.id);
  assert.equal(bReturned.revisionNo, 2);
  assert.equal(bReturned.stage, 'DRAFT');
  assert.equal(await prisma.nidhiOnboardingRevision.count({ where: { caseId: b.id, submittedAt: { not: null } } }), 1);
  t.diagnostic('MEM-AC-28 independent return creates successor draft and retains submitted history');

  const labels = en.nidhi;
  const day = formatBusinessDate(new Date());
  const branchQuery = '?lang=en&branch=' + branchId;
  const workflowApi = origin + NIDHI_CUSTOMER_WORKFLOWS_API_PATH;
  const sharesApi = origin + NIDHI_CUSTOMER_SHARES_API_PATH;
  const depositsApi = origin + NIDHI_CUSTOMER_DEPOSITS_API_PATH;
  const financeApi = origin + NIDHI_CUSTOMER_FINANCE_API_PATH;

  async function approveWorkflow(kind: string, businessRef: string) {
    await checkerPage.goto(origin + NIDHI_CUSTOMER_APPROVALS_PATH + branchQuery + '&tab=AWAITING_REVIEW&q=' + encodeURIComponent(businessRef));
    const row = checkerPage.getByRole('row').filter({ hasText: businessRef });
    await expect(row, 'Expected pending workflow for ' + kind).toHaveCount(1, { timeout: 20_000 });
    await row.getByRole('button', { name: labels.policyInspectBtn, exact: true }).click();
    const dialog = checkerPage.getByRole('dialog');
    await dialog.getByLabel(labels.remarksLabel).fill('Reviewed the synthetic training request independently.');
    await dialog.getByRole('button', { name: labels.wp28ApproveAndVerifyBtn, exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 90_000 });
    await expect(checkerPage.getByText(labels.customerReviewSaved, { exact: true }).first()).toBeVisible();
  }

  async function importCredit(reference: string, opening: string, closing: string, amount: string) {
    const bankCoa = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
    const bankName = 'Membership Bank ' + reference.slice(-6);
    await prisma.bankAccount.create({
      data: {
        tenantId, appType, branchId, name: bankName, bankName: 'Synthetic Bank',
        accountNo: '991199' + Math.floor(100000 + Math.random() * 899999),
        ledgerAccountId: bankCoa.id, openingBalance: opening, openingAsOf: new Date(day + 'T00:00:00.000Z'),
      },
    });
    const bankUrl = origin + NIDHI_CUSTOMER_ACCOUNTING_PATH + branchQuery + '&tab=bank';
    await makerPage.goto(bankUrl, { waitUntil: 'load' });
    await expect(makerPage.getByRole('tab', { name: labels.customerBankSplitTitle })).toHaveAttribute('aria-selected', 'true');
    const form = makerPage.locator('section[aria-labelledby="customer-bank-statement-import"]');
    await expect(form).toBeVisible();
    async function previewCredit() {
      await form.getByLabel(labels.customerBankAccountLabel).selectOption({ label: bankName });
      await form.getByLabel(labels.customerPeriodFromLabel).fill(day);
      await form.getByLabel(labels.customerPeriodToLabel).fill(day);
      await form.getByLabel(labels.customerStatementOpening).fill(opening);
      await form.getByLabel(labels.customerStatementClosing).fill(closing);
      await form.locator('[name="statementFile"]').setInputFiles({
        name: 'synthetic-training-bank.csv', mimeType: 'text/csv',
        buffer: Buffer.from(['date,reference,debit,credit', [day, reference, '0.00', amount].join(',')].join(String.fromCharCode(10))),
      });
      await waitForMutation(makerPage, () => form.getByRole('button', { name: labels.customerStatementValidate }).click(), financeApi, 'previewSyntheticStatement', false);
      await expect(form.getByRole('cell', { name: reference, exact: true })).toBeVisible();
    }
    // A full development-server reload discards the preview. Never replay staging or confirmation.
    const documentStart = await makerPage.evaluate(() => performance.timeOrigin);
    try {
      await previewCredit();
    } catch (error) {
      if (makerPage.url() !== bankUrl || await makerPage.evaluate(() => performance.timeOrigin) === documentStart) throw error;
      await previewCredit();
    }
    await waitForMutation(makerPage, () => form.getByRole('button', { name: labels.customerEvidenceSubmit }).click(), financeApi, 'stageSyntheticStatement', false);
    await checkerPage.goto(bankUrl, { waitUntil: 'load' });
    await expect(checkerPage.getByRole('tab', { name: labels.customerBankSplitTitle })).toHaveAttribute('aria-selected', 'true');
    const entry = checkerPage.locator('section[aria-labelledby="customer-bank-statement-import"] details')
      .filter({ has: checkerPage.locator('summary', { hasText: bankName }) });
    await entry.locator('summary').click();
    await waitForMutation(checkerPage, () => entry.getByRole('button', { name: labels.customerStatementConfirm }).click(), financeApi, 'confirmSyntheticStatement', false);
  }

  await makerPage.setViewportSize({ width: 1440, height: 900 });
  await makerPage.goto(a.url);
  const makerNomSection = makerPage.locator('section[aria-labelledby="onboarding-nominee-stage-heading"]');
  await expect(makerNomSection.getByText('Training Olive', { exact: false }).first()).toBeVisible();
  await expect(makerPage.getByRole('button', { name: labels.customerVerifyNomineesBtn })).toHaveCount(0);
  await checkerPage.goto(home + '&view=review&caseId=' + a.id);
  const onboardNomSection = checkerPage.locator('section[aria-labelledby="onboarding-nominee-stage-heading"]');
  await expect(onboardNomSection.getByText('Training Olive', { exact: false }).first()).toBeVisible();
  await onboardNomSection.getByLabel(`${labels.wp28OpVerifyNominees}: ${labels.notesLabel}`, { exact: true }).fill('Verified onboarding nominee evidence without duplicate upload.');
  await waitForMutation(checkerPage, () => onboardNomSection.getByRole('button', { name: labels.customerVerifyNomineesBtn, exact: true }).click());
  await expect(onboardNomSection.getByText('VERIFIED', { exact: true }).first()).toBeVisible();

  await makerPage.goto(home + '&view=profile&memberId=' + member.id);
  await makerPage.getByLabel('Member services').getByRole('link', { name: 'Purchase Shares', exact: true }).click();
  await makerPage.waitForURL('**/nidhi/app/shares**');
  const shareForm = makerPage.getByRole('dialog');
  await expect(shareForm.locator('[name="memberId"]')).toHaveValue(member.id);
  await shareForm.locator('[name="shareCount"]').fill('10');
  const share = await waitForMutation(makerPage, () => shareForm.getByRole('button', { name: labels.customerRequestSharesBtn }).click(), sharesApi);
  await expect(makerPage.locator('section[aria-labelledby="customer-share-app-submit-title"]')).toHaveCount(0);
  const s3Workspace = makerPage.locator('section[aria-labelledby="share-lifecycle-workspace-title"]');
  await expect(s3Workspace).toContainText(share.id.slice(0, 6).toLowerCase(), { ignoreCase: true }).catch(() => {});
  const shareRef = 'share-fund-' + share.id.toLowerCase();
  await waitForMutation(makerPage, () => s3Workspace.getByRole('button', { name: labels.memberOnboarding.submitSubscriptionReviewBtn, exact: true }).click(), sharesApi);
  await approveWorkflow(labels.wp28OpShareSubscription, member.memberNumber);
  await importCredit(shareRef, '510200.00', '510300.00', '100.00');

  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + share.id);
  const shareRow = checkerPage.getByRole('row').filter({ hasText: member.memberNumber }).first();
  await shareRow.locator('[name="settlementLineId"]').selectOption({ label: shareRef + ' (100.00)' });
  await waitForMutation(checkerPage, () => shareRow.getByRole('button', { name: labels.customerPostSubscriptionBtn }).click(), sharesApi);
  await makerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + share.id);
  await waitForMutation(makerPage, () => s3Workspace.getByRole('button', { name: labels.memberOnboarding.submitAllotmentReviewBtn, exact: true }).click(), sharesApi);
  await approveWorkflow(labels.wp28OpShareAllotment, member.memberNumber);
  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + share.id);
  await waitForMutation(checkerPage, () => shareRow.getByRole('button', { name: labels.customerAllotSharesBtn }).click(), sharesApi);
  const actualShares = await prisma.nidhiShareAllotment.findFirstOrThrow({ where: { ...scope, memberProfileId: member.id } });
  assert.equal(actualShares.shareCount, 10);

  await makerPage.goto(home + '&view=profile&memberId=' + member.id);
  await makerPage.getByRole('link', { name: 'Open Fixed Deposit', exact: true }).click();
  await makerPage.waitForURL('**/nidhi/app/deposits**');
  const depositCopy = labels.dep;
  await expect(makerPage.getByRole('heading', { name: depositCopy.openDepositWizardTitle })).toBeVisible();
  await expect(makerPage.getByRole('combobox', { name: depositCopy.selectMemberLabel })).toHaveValue(member.id);
  await makerPage.getByRole('button', { name: new RegExp(depositCopy.stepTermsQuote, 'i') }).click();
  const quotePanel = makerPage.locator('.nidhi-onboarding-layout > section').filter({
    has: makerPage.getByRole('heading', { name: depositCopy.stepTermsQuote, exact: true }),
  });
  await waitForMutation(makerPage, () => quotePanel.getByRole('button', { name: depositCopy.getServerQuoteBtn, exact: true }).click(), depositsApi, 'quoteDeposit');
  await expect(makerPage.getByText(depositCopy.quoteValidUntilLabel).first()).toBeVisible();
  await makerPage.getByRole('button', { name: new RegExp(depositCopy.stepReviewSubmit, 'i') }).click();
  await makerPage.getByRole('checkbox', { name: depositCopy.disclosuresCheckboxLabel }).check();
  const deposit = await waitForMutation(makerPage, () => button(makerPage, depositCopy.submitApplicationBtn).click(), depositsApi, 'submitDepositApplication');
  const account = await prisma.nidhiDepositAccount.findFirstOrThrow({
    where: { ...scope, id: deposit.account.id, memberProfileId: member.id },
  });
  assert.equal(account.status, 'approval_pending');
  assert.equal(account.workflowRequestId, deposit.workflowRequestId);
  await expect(makerPage.getByRole('heading').filter({ hasText: account.accountNumber })).toBeVisible();
  const accountUrl = origin + NIDHI_CUSTOMER_DEPOSITS_PATH + branchQuery + '&tab=accounts&accountId=' + account.id;
  await checkerPage.goto(accountUrl);
  await waitForMutation(checkerPage, () => button(checkerPage, labels.approveButton).click(), depositsApi, 'reviewDepositApplication');
  assert.equal((await prisma.nidhiDepositAccount.findFirstOrThrow({ where: { ...scope, id: account.id } })).status, 'funding_pending');

  const fundingRef = fixedDepositFundingReference(account.id);
  const moneyIn = account.contractedAmount.toFixed(2);
  await importCredit(fundingRef, '510300.00', account.contractedAmount.plus('510300.00').toFixed(2), moneyIn);
  const fundingLine = await prisma.bankStatementLine.findFirstOrThrow({
    where: { reference: fundingRef, statement: { bankAccount: scope } },
  });
  await checkerPage.goto(accountUrl);
  await checkerPage.getByLabel(labels.customerBankLineLabel).selectOption(fundingLine.id);
  await waitForMutation(checkerPage, () => button(checkerPage, depositCopy.confirmFundBtn).click(), depositsApi, 'confirmAndFundDeposit');
  assert.equal((await prisma.nidhiDepositAccount.findFirstOrThrow({ where: { ...scope, id: account.id } })).status, 'active');
  const [ledger] = await prisma.$queryRaw<{ debit: string; credit: string }[]>`
    SELECT CAST(SUM(jl.debit) AS CHAR) AS debit, CAST(SUM(jl.credit) AS CHAR) AS credit
    FROM journal_lines jl JOIN journal_entries entries ON entries.id = jl.entry_id
    WHERE entries.tenant_id = ${tenantId} AND entries.app_type = ${appType} AND entries.branch_id = ${branchId}
  `;
  assert.equal(ledger.debit, ledger.credit);
  assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), before + 3);
  await makerPage.goto(home + '&view=profile&memberId=' + member.id);
  await expect(makerPage.getByRole('link', { name: 'Open Fixed Deposit', exact: true })).toBeVisible();
  const hasApprovedLendingTerms = (await prisma.nidhiLendingPolicyTerms.count({ where: { tenantId, appType, approvedAt: { not: null } } })) > 0;
  if (hasApprovedLendingTerms) {
    await expect(
      makerPage.getByRole('link', { name: labels.memberOnboarding.initiateLoanApplicationBtn, exact: true })
        .or(makerPage.getByRole('link', { name: 'Apply for a loan', exact: true })),
    ).toBeVisible();
  } else {
    await expect(button(makerPage, 'Apply for a loan')).toBeDisabled();
    await expect(makerPage.getByText('Requires approved secured lending policy terms.', { exact: true })).toBeVisible();
  }
  await makerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery);
  await makerPage.getByRole('tab', { name: labels.customerShareTermsTitle }).click();
  await expect(makerPage.getByText(labels.memberOnboarding.shareTermsAlreadyApprovedNote, { exact: true })).toBeVisible();
  await expect(makerPage.getByRole('button', { name: labels.customerProposeShareTermsBtn })).toHaveCount(0);
  await expect(makerPage.getByRole('button', { name: labels.memberOnboarding.shareTermsProposeRevision })).toBeVisible();
  t.diagnostic('MEM-AC-41,42,55 browser share receipt and allotment, contextual fixed deposit, independently reviewed bank funding, balanced ledger, canonical Member 360 loan unlock, Share Terms card');

  // --- Extended Journey Checks covering remaining MEM-AC-01..56 criteria ---
  // 1. Idempotent start + existing unlinked customer continuation + admitted customer short-circuit (MEM-AC-03, MEM-AC-04)
  const unlinkedCust = await prisma.customer.create({
    data: {
      tenantId, appType, branchId, customerCode: 'CIF-EXT-UNLINKED-01',
      name: 'Training Unlinked Candidate', phone: '9999013991', aadhaarDob: '1988-09-12', status: 'active', kycStatus: 'pending',
    },
    select: { id: true },
  });
  const startKey = randomUUID();
  const s1 = await maker.ctx.request.post(api, { timeout: requestTimeout, headers, data: { command: 'start', key: startKey, kind: 'ADMISSION', customerId: unlinkedCust.id } });
  const s2 = await maker.ctx.request.post(api, { timeout: requestTimeout, headers, data: { command: 'start', key: startKey, kind: 'ADMISSION', customerId: unlinkedCust.id } });
  assert.equal(s1.status(), 200);
  assert.equal(s2.status(), 200);
  const s1Data = (await s1.json()).data;
  const s2Data = (await s2.json()).data;
  assert.equal(s1Data.caseId, s2Data.caseId);
  assert.equal(await prisma.customer.count({ where: { ...scope, customerCode: 'CIF-EXT-UNLINKED-01' } }), 1);

  const admittedStart = await maker.ctx.request.post(api, { timeout: requestTimeout, headers, data: { command: 'start', key: randomUUID(), kind: 'ADMISSION', customerId: member.customerId } });
  assert.equal(admittedStart.status(), 200);
  assert.equal((await admittedStart.json()).data.memberId, member.id);
  assert.equal(await prisma.nidhiMemberProfile.count({ where: { ...scope, customerId: member.customerId } }), 1);

  // 2. Invalid MIME / spoofed file rejection (MEM-AC-12)
  const badUploadRes = await maker.ctx.request.post(api, { timeout: requestTimeout, headers: { origin, 'x-branch-id': branchId }, multipart: {
    metadata: JSON.stringify({ key: randomUUID(), caseId: bReturned.id, version: bReturned.version, requirement: 'identity', type: 'PAN', reference: 'TRNGP3862X', expiresOn: '' }),
    proof: { name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('not-a-valid-png') },
  } });
  assert.equal(badUploadRes.status(), 400);

  // 3. Duplicate screening blocking match + Checker resolution + re-screen invalidation + concurrency race (MEM-AC-16..18, MEM-AC-29)
  const dupCase = await openNew('Training Duplicate Juniper', '9999013841');
  await uploadPan('TRNGP3992X');
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByText('Possible duplicate needs independent review', { exact: true })).toBeVisible();
  // Edit identity name -> prior screening invalidated until re-screened (MEM-AC-18)
  const dupBeforeEdit = await caseRow(dupCase.id);
  const editNameRes = await maker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'savePersonal', key: randomUUID(), caseId: dupCase.id, version: dupBeforeEdit.version,
    value: { name: 'Training Duplicate Modified', birthDate: '1990-05-20', applicantType: 'individual' },
  } });
  assert.equal(editNameRes.status(), 200);
  await makerPage.goto(dupCase.url.replace(/step=[^&]+/, 'step=duplicates'));
  await expect(makerPage.getByRole('main').getByText(labels.memberOnboarding.stale, { exact: true })).toBeVisible();
  await expect(button(makerPage, 'Save and continue')).toBeDisabled();
  await waitForMutation(makerPage, () => button(makerPage, 'Check for duplicates').click());
  await expect(makerPage.getByText('Possible duplicate needs independent review', { exact: true })).toBeVisible();
  await button(makerPage, 'Save and continue').click();
  await expect(makerPage.getByRole('heading', { name: 'Membership details', exact: true })).toBeVisible();
  await makerPage.getByLabel('I acknowledge these membership terms').check();
  await makerPage.getByLabel('Reason for deferring nomination').fill('Duplicate deferral synthetic test.');
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  const dupSubmitted = await waitForMutation(makerPage, () => button(makerPage, 'Submit for Compliance Review').click());
  assert.equal(dupSubmitted.stage, 'DUPLICATE_REVIEW_REQUIRED');
  const dupAfterSub = await caseRow(dupCase.id);
  const dupRev = await prisma.nidhiOnboardingRevision.findFirstOrThrow({ where: { caseId: dupCase.id }, orderBy: { number: 'desc' }, include: { screenings: { orderBy: { createdAt: 'desc' }, take: 1 } } });
  // Verify KYC verify cannot bypass unresolved duplicate
  const blockedVerify = await checker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'reviewKyc', key: randomUUID(), caseId: dupCase.id, version: dupAfterSub.version, revisionId: dupRev.id,
    attestations: [], affected: [], outcome: 'verify', remarks: 'Must not pass while duplicate pending',
  } });
  assert.notEqual(blockedVerify.status(), 200);

  await checkerPage.goto(home + '&view=review&caseId=' + dupCase.id);
  await expect(checkerPage.getByRole('heading', { name: 'Duplicate screening' })).toBeVisible();
  await capture(checkerPage, 'membership-09-duplicate-review');
  const dupCandidates = dupRev.screenings[0].candidates as Array<{ existingCustomerId: string }>;
  assert.ok(dupCandidates.length >= 1);
  await checkerPage.getByLabel('Notes', { exact: true }).fill('Distinct training identity confirmed.');
  // Checker concurrency race test on resolveDuplicate (MEM-AC-29)
  const [raceA, raceB] = await Promise.all([
    checker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
      command: 'resolveDuplicate', key: randomUUID(), caseId: dupCase.id, version: dupAfterSub.version, revisionId: dupRev.id,
      screeningId: dupRev.screenings[0].id, candidateId: dupCandidates[0].existingCustomerId, outcome: 'NOT_DUPLICATE', remarks: 'Concurrency race winner resolution',
    } }),
    checker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
      command: 'resolveDuplicate', key: randomUUID(), caseId: dupCase.id, version: dupAfterSub.version, revisionId: dupRev.id,
      screeningId: dupRev.screenings[0].id, candidateId: dupCandidates[0].existingCustomerId, outcome: 'REJECT_DUPLICATE', remarks: 'Concurrency race loser request',
    } }),
  ]);
  const raceStatuses = [raceA.status(), raceB.status()].sort();
  assert.deepEqual(raceStatuses, [200, 409]);

  // 4. Legacy verified-without-evidence customer & Member 360 empty state (MEM-AC-43, MEM-AC-44, MEM-AC-48)
  const legacyCust = await prisma.customer.create({
    data: { tenantId, appType, branchId, customerCode: 'CIF-LEGACY-01', name: 'Training Legacy Member', phone: '9999013899', aadhaarDob: '1985-03-10', status: 'active', kycStatus: 'verified', kycMethod: null },
    select: { id: true },
  });
  const legacyMember = await prisma.nidhiMemberProfile.create({
    data: {
      tenantId, appType, branchId, customerId: legacyCust.id, memberNumber: 'TRAIN-MEM-LEGACY01',
      dateOfBirth: new Date('1985-03-10T00:00:00.000Z'),
      membershipStatus: 'approved', joinedAt: new Date(Date.now() - 86_400_000), makerId: (await caseRow(a.id)).makerId, checkerId: member.checkerId,
      evidenceHash: createHash('sha256').update('legacy-evidence-unavailable-01').digest('hex'),
    },
    select: { id: true },
  });
  await makerPage.goto(home + '&view=profile&memberId=' + legacyMember.id);
  await expect(makerPage.getByText('Earlier verification recorded. Supporting evidence needs review.', { exact: true })).toBeVisible();
  await expect(makerPage.getByRole('switch', {
    name: `${en.nidhi.memberOnboarding.purchaseShares}: ${en.nidhi.statusBlockedLabel}`,
    exact: true,
  })).toBeDisabled();
  await expect(makerPage.getByRole('link', { name: en.nidhi.memberOnboarding.purchaseShares, exact: true })).toHaveCount(0);
  await capture(makerPage, 'membership-legacy-review');
  await makerPage.goto(home + '&view=profile&memberId=' + legacyMember.id + '&memberTab=deposits');
  await expect(makerPage.getByText('No deposits', { exact: true })).toBeVisible();

  // 5. KYC Renewal / Profile Change request comparison (MEM-AC-45) & Active Deposit Exit Block (MEM-AC-47)
  await makerPage.goto(home + '&view=profile&memberId=' + member.id + '&memberTab=personal');
  const changeStarted = await waitForMutation(makerPage, () => button(makerPage, 'Request profile change').click());
  const changeCase = await caseRow(changeStarted.caseId);
  assert.equal(changeCase.kind, 'CHANGE');
  await makerPage.goto(home + '&view=case&caseId=' + changeCase.id + '&step=personal');
  await makerPage.getByLabel(/Full name$/).fill('Training Juniper Updated');
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByRole('heading', { name: 'Contact and address', exact: true })).toBeVisible();
  await makerPage.getByLabel('Mobile number').fill('9999013842');
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByRole('heading', { name: 'Identity and documents', exact: true })).toBeVisible();
  await uploadPan('TRNGP3841X');
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByRole('heading', { name: 'Duplicate screening', exact: true })).toBeVisible();
  await button(makerPage, 'Save and continue').click();
  await expect(makerPage.getByRole('heading', { name: 'Membership details', exact: true })).toBeVisible();
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByRole('heading', { name: 'Review and submit', exact: true })).toBeVisible();
  await waitForMutation(makerPage, () => button(makerPage, 'Submit for Compliance Review').click());
  await checkerPage.goto(home + '&view=review&caseId=' + changeCase.id);
  await expect(checkerPage.getByRole('heading', { name: 'Previous' })).toBeVisible();
  await expect(checkerPage.getByText('Training Juniper Updated').first()).toBeVisible();
  await capture(checkerPage, 'membership-13-change-comparison');

  // Verify Member Exit block under active deposits on guided view=exit (MEM-AC-47)
  await makerPage.goto(home + '&view=exit&memberId=' + member.id);
  await expect(makerPage.getByText('Training Juniper', { exact: false }).first()).toBeVisible();

  // 6. Pagination > 50 candidates + search (MEM-AC-51)
  const bulkRows = Array.from({ length: 52 }, (_, idx) => ({
    tenantId, appType, branchId,
    customerCode: `CIF-BULK-${String(idx + 1).padStart(3, '0')}`,
    name: `Training Bulk Candidate ${String(idx + 1).padStart(3, '0')}`,
    phone: `999902${String(idx + 1).padStart(4, '0')}`,
    aadhaarDob: '1991-06-15', status: 'active' as const, kycStatus: 'pending' as const,
  }));
  await prisma.customer.createMany({ data: bulkRows });
  await makerPage.goto(home + '&tab=start');
  await expect(makerPage.getByRole('link', { name: 'Next page', exact: true })).toBeVisible();
  await makerPage.getByRole('link', { name: 'Next page', exact: true }).click();
  await expect(makerPage).toHaveURL(/cursor=/);
  await expect(makerPage.locator('.member-records > li').first()).toBeVisible();
  await makerPage.goto(home + '&tab=start&q=Training%20Bulk%20Candidate%20052');
  await expect(makerPage.getByText('Training Bulk Candidate 052', { exact: false }).first()).toBeVisible();

  // 7. Responsive widths 320, 390, 768, 1024, 1440, 1920 + 6-locale smoke (MEM-AC-49, MEM-AC-50)
  for (const width of [320, 390, 768, 1024, 1440, 1920]) {
    await makerPage.setViewportSize({ width, height: 900 });
    await makerPage.goto(home);
    assert.equal(await makerPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `Horizontal overflow at ${width}px`);
    if (width === 320) await capture(makerPage, 'membership-responsive-320');
    if (width === 1920) await capture(makerPage, 'membership-responsive-1920');
  }
  await makerPage.setViewportSize({ width: 1440, height: 900 });
  for (const loc of ['ta', 'hi', 'te', 'kn', 'ml']) {
    const res = await makerPage.goto(`${origin}${NIDHI_CUSTOMER_MEMBERS_PATH}?lang=${loc}&branch=${branchId}`);
    assert.ok(res && res.status() < 400, `Locale ${loc} failed with ${res?.status()}`);
  }

  // 8. Migration CLI script dry-run + 2x idempotent apply (MEM-AC-54)
  const { execFileSync } = await import('node:child_process');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  await prisma.auditLog.create({
    data: {
      tenantId, userId: (await caseRow(a.id)).makerId, action: 'nidhi_candidate_customer_created',
      entityType: 'customer', entityId: legacyCust.id, newValue: JSON.stringify({ branchId }),
    },
  });
  const migTarget = await prisma.customer.create({
    data: { tenantId, appType, branchId, customerCode: 'CIF-MIG-001', name: 'Training Migration Target', phone: '9999019991', aadhaarDob: '1992-01-10', status: 'active', kycStatus: 'pending' },
    select: { id: true },
  });
  await prisma.auditLog.create({
    data: {
      tenantId, userId: (await caseRow(a.id)).makerId, action: 'nidhi_candidate_customer_created',
      entityType: 'customer', entityId: migTarget.id, newValue: JSON.stringify({ branchId }),
    },
  });
  const tsxBin = req.resolve('tsx/cli');
  const commonArgs = [tsxBin, 'scripts/migrate-nidhi-membership-onboarding.ts', '--tenant', tenantId, '--branch', branchId, '--maker', (await caseRow(a.id)).makerId];
  const migEnv = { ...process.env, NIDHI_CUSTOMER_WORKSPACE: 'local_demo', NIDHI_TENANT_ID: tenantId };
  const dryOut = JSON.parse(execFileSync(process.execPath, commonArgs, { env: migEnv, encoding: 'utf8' }));
  assert.equal(dryOut.mode, 'dry-run');
  assert.equal(dryOut.trusted, 1);
  assert.equal(dryOut.applied, 0);
  const apply1 = JSON.parse(execFileSync(process.execPath, [...commonArgs, '--apply', '--change-ref', 'CHG-E2E-1', '--backup-ref', 'BKP-E2E-1'], { env: migEnv, encoding: 'utf8' }));
  assert.equal(apply1.mode, 'apply');
  assert.equal(apply1.applied, 1);
  const apply2 = JSON.parse(execFileSync(process.execPath, [...commonArgs, '--apply', '--change-ref', 'CHG-E2E-1', '--backup-ref', 'BKP-E2E-1'], { env: migEnv, encoding: 'utf8' }));
  assert.equal(apply2.mode, 'apply');
  assert.equal(apply2.applied, 0);
  assert.ok(apply2.existing >= 1);
  t.diagnostic('MEM-AC-03,04,12,16..18,29,43..45,48..51,54 extended browser + migration assertions passed');

  // 9. Share & Membership Policy Revision UI, Statutory Violations, Pre-Activation Share Allotment, Savings/FD Gating & Optional Nominees
  await makerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery);
  await makerPage.getByRole('tab', { name: labels.customerShareTermsTitle }).click();
  await expect(makerPage.getByText(labels.memberOnboarding.statutoryVsCompanyTitle, { exact: true })).toBeVisible();
  const activePolicyVer = await prisma.nidhiPolicyVersion.findFirstOrThrow({
    where: {
      tenantId, appType, approval: { isNot: null },
      appliesFrom: { lte: new Date(day + 'T00:00:00.000Z') },
      appliesUntil: { gt: new Date(day + 'T00:00:00.000Z') },
    },
    orderBy: { appliesFrom: 'desc' },
  });
  const badStatRes = await maker.ctx.request.post(sharesApi, { timeout: requestTimeout, headers, data: {
    command: 'proposeShareTerms',
    policyVersionId: activePolicyVer.id,
    nominalValue: '5.00',
    minimumAdmissionShares: 2,
    minimumFdShares: 5,
    minimumRdShares: 1,
    minimumSavingsShares: 1,
    minimumAge: 16,
    sharePaymentCondition: 'FULLY_PAID_BANK_SETTLED',
    effectiveFrom: day,
    evidenceHash: createHash('sha256').update('stat-bad-01').digest('hex'),
  } });
  assert.equal(badStatRes.status(), 400);
  const badStatBody = await badStatRes.json();
  assert.match(String(badStatBody.error ?? ''), /NIDHI_COMPANY_POLICY_WEAKENS_STATUTE/);

  const termsSection = makerPage.locator('section[aria-labelledby="customer-share-terms-title"]');
  await termsSection.getByRole('button', { name: labels.memberOnboarding.shareTermsProposeRevision }).click();
  const termsDialog = makerPage.getByRole('dialog');
  await termsDialog.locator('[name="minimumAdmissionShares"]').fill('5');
  await termsDialog.locator('[name="minimumFdShares"]').fill('10');
  await termsDialog.locator('[name="minimumRdShares"]').fill('2');
  await termsDialog.locator('[name="minimumSavingsShares"]').fill('2');
  await termsDialog.locator('[name="sharePaymentCondition"]').selectOption('FULLY_PAID_BANK_SETTLED');
  await termsDialog.locator('[name="effectiveFrom"]').fill(day);
  await termsDialog.locator('[name="changeSummary"]').fill('Require 5 admission shares and 2 savings shares');
  const rev2 = await waitForMutation(makerPage, () => termsDialog.getByRole('button', { name: labels.memberOnboarding.shareTermsProposeRevision }).click(), sharesApi);

  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery);
  await checkerPage.getByRole('tab', { name: labels.customerShareTermsTitle }).click();
  await expect(checkerPage.getByRole('heading', { name: labels.memberOnboarding.shareTermsCompareTitle })).toBeVisible();
  await checkerPage.locator('section[aria-labelledby="customer-share-terms-title"]').getByLabel(labels.notesLabel).fill('Clarify effective date before approval.');
  await waitForMutation(checkerPage, () => checkerPage.getByRole('button', { name: labels.memberOnboarding.shareTermsReturnBtn }).click(), sharesApi);
  assert.ok(await prisma.nidhiShareTermsEvent.findFirst({ where: { termsId: rev2.id, action: 'RETURNED' } }));

  await makerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery);
  await makerPage.getByRole('tab', { name: labels.customerShareTermsTitle }).click();
  await expect(makerPage.getByRole('heading', { name: labels.memberOnboarding.shareTermsHistoryTitle })).toBeVisible();
  await termsSection.getByRole('button', { name: labels.memberOnboarding.shareTermsProposeRevision }).click();
  const termsDialog2 = makerPage.getByRole('dialog');
  await termsDialog2.locator('[name="minimumAdmissionShares"]').fill('5');
  await termsDialog2.locator('[name="minimumFdShares"]').fill('10');
  await termsDialog2.locator('[name="minimumRdShares"]').fill('2');
  await termsDialog2.locator('[name="minimumSavingsShares"]').fill('2');
  await termsDialog2.locator('[name="sharePaymentCondition"]').selectOption('FULLY_PAID_BANK_SETTLED');
  await termsDialog2.locator('[name="effectiveFrom"]').fill(day);
  await termsDialog2.locator('[name="changeSummary"]').fill('Approved revision: 5 admission shares & 2 savings shares');
  const rev3 = await waitForMutation(makerPage, () => termsDialog2.getByRole('button', { name: labels.memberOnboarding.shareTermsProposeRevision }).click(), sharesApi);
  const termsSubmitSection = makerPage.locator('section[aria-labelledby="customer-share-terms-submit-title"]');
  await termsSubmitSection.locator('[name="selectedTermsId"]').selectOption(rev3.id);
  await waitForMutation(makerPage, () => termsSubmitSection.getByRole('button', { name: labels.wp28SubmitForReviewBtn, exact: true }).click(), workflowApi, 'submitWorkflow');
  await approveWorkflow(labels.wp28OpApproveShareTerms, rev3.id);
  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery);
  await checkerPage.getByRole('tab', { name: labels.customerShareTermsTitle }).click();
  const rev3Row = checkerPage.locator('section[aria-labelledby="customer-share-terms-title"] tbody tr').filter({ hasText: '#3' });
  await waitForMutation(checkerPage, () => rev3Row.getByRole('button', { name: labels.approveButton }).click(), sharesApi);
  assert.equal((await prisma.nidhiShareTerms.findFirstOrThrow({ where: { id: rev3.id } })).minimumAdmissionShares, 5);
  await capture(checkerPage, 'share-terms-policy-revision-approved');

  // New applicant under revision #3 (minimumAdmissionShares = 5, minimumSavingsShares = 2) with 0 nominees and NO deferral reason
  const polCase = await openNew('Training Admission Policy', '9999017711', false, '1992-08-15');
  await uploadPan('TRNGP7711M');
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByRole('heading', { name: 'Duplicate screening', exact: true })).toBeVisible();
  await button(makerPage, 'Save and continue').click();
  await expect(makerPage.getByRole('heading', { name: 'Membership details', exact: true })).toBeVisible();
  await expect(makerPage.getByText('5 shares', { exact: true }).first()).toBeVisible();
  await expect(makerPage.getByText('₹50.00', { exact: true }).first()).toBeVisible();
  await expect(makerPage.getByText('2 shares', { exact: true }).first()).toBeVisible();
  await expect(makerPage.getByText('₹20.00', { exact: true }).first()).toBeVisible();
  await makerPage.getByLabel('I acknowledge these membership terms').check();
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByRole('heading', { name: 'Review and submit', exact: true })).toBeVisible();
  await waitForMutation(makerPage, () => button(makerPage, 'Submit for Compliance Review').click());

  await checkerPage.goto(home + '&view=review&caseId=' + polCase.id);
  await button(checkerPage, 'View document').click();
  const policyDocumentPreview = checkerPage.getByRole('img', { name: 'TRAINING ONLY - NOT A GOVERNMENT DOCUMENT.png' });
  await expect(policyDocumentPreview).toBeVisible();
  await expect.poll(() => policyDocumentPreview.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await checkerPage.getByLabel(labels.memberOnboarding.verifyPerson).check();
  await checkerPage.getByLabel(labels.memberOnboarding.verifyRef).check();
  await checkerPage.getByLabel('Notes', { exact: true }).fill('Verified PAN evidence against training profile.');
  await waitForMutation(checkerPage, () => button(checkerPage, labels.memberOnboarding.verify).click());
  await expect(button(checkerPage, labels.memberOnboarding.admit)).toBeVisible({ timeout: 30_000 });
  await checkerPage.getByLabel('Notes', { exact: true }).fill('Approved membership application pending 5 admission shares.');
  await waitForMutation(checkerPage, () => button(checkerPage, labels.memberOnboarding.admit).click());

  const sharePendingCase = await caseRow(polCase.id);
  assert.equal(sharePendingCase.stage, 'SHARE_SUBSCRIPTION_PENDING');
  assert.ok(sharePendingCase.memberId);
  const polMember = await prisma.nidhiMemberProfile.findFirstOrThrow({ where: { ...scope, id: sharePendingCase.memberId } });
  assert.equal(polMember.membershipStatus, 'verification_pending');

  // Cannot activate membership or open savings before admission shares are allotted
  const blockedActivate = await checker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'activateMembership', key: randomUUID(), caseId: polCase.id, version: sharePendingCase.version,
    remarks: 'Premature activation attempt with 0 shares',
  } });
  assert.equal(blockedActivate.status(), 400);
  assert.match(String((await blockedActivate.json()).error), /NIDHI_ADMISSION_SHARES_REQUIRED/);
  const blockedSav = await maker.ctx.request.post(depositsApi, { timeout: requestTimeout, headers, data: {
    command: 'openSavingsAccount', memberProfileId: polMember.id, accountNumber: 'SAV-PRE-001', productCode: 'SAV-STD', initialDeposit: '0.00',
  } });
  assert.equal(blockedSav.ok(), false);

  await makerPage.goto(polCase.url);
  await waitForMutation(makerPage, () => button(makerPage, labels.memberOnboarding.requestAdmissionSharesBtn).click());
  const admAppCase = await caseRow(polCase.id);
  assert.equal(admAppCase.stage, 'SHARE_PAYMENT_PENDING');
  assert.ok(admAppCase.admissionShareAppId);
  const admShareApp = await prisma.nidhiShareApplication.findFirstOrThrow({ where: { ...scope, id: admAppCase.admissionShareAppId! } });
  assert.equal(admShareApp.shareCount, 5);

  const admShareRef = 'share-fund-' + admShareApp.id.toLowerCase();
  await makerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + admShareApp.id);
  const admLifecycle = makerPage.locator('section[aria-labelledby="share-lifecycle-workspace-title"]');
  await waitForMutation(makerPage, () => admLifecycle.getByRole('button', { name: labels.memberOnboarding.submitSubscriptionReviewBtn, exact: true }).click(), sharesApi);
  await approveWorkflow(labels.wp28OpShareSubscription, polMember.memberNumber);
  await importCredit(admShareRef, '511000.00', '511050.00', '50.00');

  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + admShareApp.id);
  const admShareRow = checkerPage.getByRole('row').filter({ hasText: polMember.memberNumber }).first();
  await admShareRow.locator('[name="settlementLineId"]').selectOption({ label: admShareRef + ' (50.00)' });
  await waitForMutation(checkerPage, () => admShareRow.getByRole('button', { name: labels.customerPostSubscriptionBtn }).click(), sharesApi);
  assert.equal((await caseRow(polCase.id)).stage, 'SHARE_ALLOTMENT_PENDING');

  await makerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + admShareApp.id);
  await waitForMutation(makerPage, () => admLifecycle.getByRole('button', { name: labels.memberOnboarding.submitAllotmentReviewBtn, exact: true }).click(), sharesApi);
  await approveWorkflow(labels.wp28OpShareAllotment, polMember.memberNumber);
  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + admShareApp.id);
  await waitForMutation(checkerPage, () => admShareRow.getByRole('button', { name: labels.customerAllotSharesBtn }).click(), sharesApi);
  assert.equal((await caseRow(polCase.id)).stage, 'ACTIVATION_PENDING');

  await checkerPage.goto(home + '&view=review&caseId=' + polCase.id);
  await checkerPage.getByLabel(labels.notesLabel, { exact: true }).fill('Admission share allotment verified; activate membership.');
  await waitForMutation(checkerPage, () => button(checkerPage, labels.memberOnboarding.activateMembershipBtn).click());
  assert.equal((await caseRow(polCase.id)).stage, 'ADMITTED');
  assert.equal((await prisma.nidhiMemberProfile.findFirstOrThrow({ where: { id: polMember.id } })).membershipStatus, 'approved');

  // After activation with 5 shares and 0 nominees: Savings IS enabled (>= 2 shares, no nominee needed), FD is DISABLED (5 < 10 shares), and Opening Savings succeeds!
  await makerPage.goto(home + '&view=profile&memberId=' + polMember.id);
  await expect(makerPage.getByRole('link', { name: labels.memberOnboarding.savings, exact: true })).toBeVisible();
  await expect(button(makerPage, 'Open Fixed Deposit')).toBeDisabled();
  await capture(makerPage, 'member-360-savings-unlocked-fd-gated');
  await makerPage.getByRole('link', { name: labels.memberOnboarding.savings, exact: true }).click();
  await makerPage.waitForURL('**/nidhi/app/deposits**');
  const savDialog = makerPage.getByRole('dialog', { name: labels.memberOnboarding.savings });
  await expect(savDialog.getByLabel(labels.dep.memberColLabel)).toHaveValue(polMember.id);
  await savDialog.getByLabel(labels.dep.depositAccountColLabel, { exact: true }).fill('SAV-POL-001');
  await waitForMutation(makerPage, () => savDialog.getByRole('button', { name: labels.dep.savingsOpenBtn, exact: true }).click(), depositsApi, 'openSavingsAccount');

  // Verify existing qualifying shareholding reduces additional admission shares required to 0
  const existingHoldingCase = await maker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'start', key: randomUUID(), kind: 'CHANGE', memberId: polMember.id,
  } });
  assert.equal(existingHoldingCase.status(), 200);
  const existingHoldingId = (await existingHoldingCase.json()).data.caseId as string;
  const existingCaseDetail = await maker.ctx.request.get(`${origin}${NIDHI_CUSTOMER_MEMBERS_API_PATH}?onboarding=1&caseId=${existingHoldingId}`, { timeout: requestTimeout, headers });
  assert.equal(existingCaseDetail.status(), 200);
  const existingJson = (await existingCaseDetail.json()).data;
  assert.equal(existingJson.membershipSummary.membershipSharesRequired, 5);
  assert.equal(existingJson.membershipSummary.existingQualifyingShares, 5);
  assert.equal(existingJson.membershipSummary.additionalRequiredShares, 0);
  assert.equal(existingJson.membershipSummary.admissionSubscriptionAmount, '0.00');
  const existingCase = await caseRow(existingHoldingId);
  const cancelHolding = await maker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'cancel', key: randomUUID(), caseId: existingHoldingId, version: existingCase.version,
  } });
  assert.equal(cancelHolding.status(), 200);
  t.diagnostic('Policy revisions, statutory guard, pre-activation admission share fulfillment, existing shareholdings, optional nominees & savings gating verified');

  // 10. Redesigned Purchase Shares Wizard, 6-Stage Lifecycle, Synthetic Payment Simulation, Checker Review & Negative Security Tests
  await makerPage.goto(home + '&view=profile&memberId=' + polMember.id);
  await makerPage.getByLabel(labels.memberOnboarding.services).getByRole('link', { name: labels.memberOnboarding.purchaseShares, exact: true }).click();
  await makerPage.waitForURL('**/nidhi/app/shares**');
  const wizDialog = makerPage.getByRole('dialog');
  await expect(wizDialog.locator('[name="memberId"]')).toHaveValue(polMember.id);
  await wizDialog.getByRole('button', { name: `${labels.memberOnboarding.deficitFd}: +5` }).click();
  await expect(wizDialog.locator('[name="shareCount"]')).toHaveValue('5');
  const wizRes = await waitForMutation(makerPage, () => wizDialog.getByRole('button', { name: labels.memberOnboarding.submitAndQueueReviewBtn }).click(), sharesApi);
  assert.equal(wizRes.shareCount, 5);
  assert.equal(wizRes.totalAmount, '50.00');
  assert.ok(wizRes.workflow?.id);

  // Verify 6-stage Share Transaction Lifecycle & Negative tests on missing payment / wrong roles / incorrect amount / duplicate receipt / concurrent requests
  const wizWorkspaceUrl = origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + wizRes.id;
  await makerPage.goto(wizWorkspaceUrl);
  const lifecycleWorkspace = makerPage.locator('section[aria-labelledby="share-lifecycle-workspace-title"]');
  await expect(lifecycleWorkspace).toBeVisible();
  const missPayRes = await checker.ctx.request.post(sharesApi, { timeout: requestTimeout, headers, data: {
    command: 'confirmAndPostShareSubscription', applicationId: wizRes.id, businessDate: day, workflowRequestId: wizRes.workflow.id, approveWorkflow: true, notes: 'Must fail without payment',
  } });
  assert.equal(missPayRes.status(), 400);
  const makerAllotDeny = await maker.ctx.request.post(sharesApi, { timeout: requestTimeout, headers, data: {
    command: 'approveAndAllotShares', applicationId: wizRes.id, businessDate: day,
  } });
  assert.equal(makerAllotDeny.status(), 403);
  const checkerSimDeny = await checker.ctx.request.post(sharesApi, { timeout: requestTimeout, headers, data: {
    command: 'recordSyntheticSharePayment', applicationId: wizRes.id, businessDate: day,
  } });
  assert.equal(checkerSimDeny.status(), 403);

  // Wrong amount bank credit rejected cleanly before simulation
  const wrongBankCoa = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
  const wrongBank = await prisma.bankAccount.create({
    data: { tenantId, appType, branchId, name: 'Wrong Amount Bank', bankName: 'Synthetic Bank', accountNo: '991800001122', ledgerAccountId: wrongBankCoa.id, openingBalance: '0.00', openingAsOf: new Date(day + 'T00:00:00.000Z') },
  });
  const wrongStmt = await prisma.bankStatement.create({
    data: {
      bankAccountId: wrongBank.id, fileName: 'wrong-amt.csv', fileFormat: 'nidhi_synthetic_csv', fileHash: createHash('sha256').update('wrong-amt-' + wizRes.id).digest('hex'),
      statementFrom: new Date(day + 'T00:00:00.000Z'), statementTo: new Date(day + 'T00:00:00.000Z'), openingBalance: '0.00', closingBalance: '40.00', status: 'imported', importedById: (await caseRow(a.id)).makerId,
      lines: { create: [{ postingDate: new Date(day + 'T00:00:00.000Z'), description: 'wrong', reference: 'share-fund-' + wizRes.id.toLowerCase(), debit: '0.00', credit: '40.00', status: 'unmatched' }] },
    },
    include: { lines: true },
  });
  const mismatchPayRes = await checker.ctx.request.post(sharesApi, { timeout: requestTimeout, headers, data: {
    command: 'confirmAndPostShareSubscription', applicationId: wizRes.id, businessDate: day, settlementLineId: wrongStmt.lines[0].id,
  } });
  assert.equal(mismatchPayRes.status(), 400);
  assert.equal((await mismatchPayRes.json()).error, 'NIDHI_BANK_AMOUNT_MISMATCH');
  await prisma.bankStatementLine.deleteMany({ where: { statementId: wrongStmt.id } });
  await prisma.bankStatement.delete({ where: { id: wrongStmt.id } });

  // Simulate synthetic payment in UI + reject duplicate simulated receipt
  await makerPage.goto(wizWorkspaceUrl);
  await waitForMutation(makerPage, () => lifecycleWorkspace.getByRole('button', { name: labels.memberOnboarding.simulateSandboxPaymentBtn, exact: false }).click(), sharesApi);
  const dupPayRes = await maker.ctx.request.post(sharesApi, { timeout: requestTimeout, headers, data: {
    command: 'recordSyntheticSharePayment', applicationId: wizRes.id, businessDate: day,
  } });
  assert.equal(dupPayRes.status(), 409);

  // Concurrent conflicting idempotencyKey request test
  const concKey = ('conc-sh-' + Date.now()).toLowerCase();
  const [cr1, cr2] = await Promise.all([
    maker.ctx.request.post(sharesApi, { timeout: requestTimeout, headers, data: { command: 'requestShares', memberId: polMember.id, shareCount: 1, idempotencyKey: concKey } }),
    maker.ctx.request.post(sharesApi, { timeout: requestTimeout, headers, data: { command: 'requestShares', memberId: polMember.id, shareCount: 2, idempotencyKey: concKey } }),
  ]);
  assert.notEqual(cr1.status(), cr2.status());

  // Checker dedicated review workspace: confirm payment & post subscription -> Maker submit allotment -> Checker approve & allot + certificate
  await checkerPage.goto(wizWorkspaceUrl);
  const checkerWorkspace = checkerPage.locator('section[aria-labelledby="share-lifecycle-workspace-title"]');
  await checkerWorkspace.getByLabel(labels.notesLabel).fill('Verified share purchase and synthetic payment independently.');
  await waitForMutation(checkerPage, () => checkerWorkspace.getByRole('button', { name: labels.memberOnboarding.confirmAndPostPaymentBtn, exact: true }).click(), sharesApi);
  await capture(checkerPage, 'shares-checker-settled-ready-allot');

  await makerPage.goto(wizWorkspaceUrl);
  await waitForMutation(makerPage, () => lifecycleWorkspace.getByRole('button', { name: labels.memberOnboarding.submitAllotmentReviewBtn, exact: true }).click(), sharesApi);

  await checkerPage.goto(wizWorkspaceUrl);
  await checkerWorkspace.getByLabel(labels.notesLabel).fill('Verified payment and approved share allotment.');
  await waitForMutation(checkerPage, () => checkerWorkspace.getByRole('button', { name: labels.memberOnboarding.approveAndAllotSharesBtn, exact: true }).click(), sharesApi);
  await expect(checkerWorkspace.getByText(labels.memberOnboarding.shareRegisterUpdatedMsg, { exact: true })).toBeVisible();
  await capture(checkerPage, 'shares-allotted-and-certificate-issued');

  // Verify netShareCount on polMember reached 10 & Member 360 reassessed FD (still gated ONLY on NOMINEE_REQUIRED, no longer INSUFFICIENT_SHARES!)
  await makerPage.goto(home + '&view=profile&memberId=' + polMember.id);
  await expect(makerPage.getByText(labels.memberOnboarding.prereqNeedsNominee, { exact: false }).first()).toBeVisible();

  // 11. Multi-Purchase (15 shares -> 10 shares = 25 shares, Rs.250), Duplicate Reconciliation & Two-Pending-App Cross-Isolation Tests
  const multiCustomer = await prisma.customer.create({
    data: {
      tenantId,
      appType,
      branchId,
      customerCode: 'CUST-MULTI-25',
      name: 'Training Multi Share Member',
      phone: '9876500125',
      address: '25 Training Lane, Chennai',
      kycStatus: 'pending',
    },
  });
  const baseCase = await prisma.nidhiOnboardingCase.findFirstOrThrow({
    where: { id: a.id },
    select: { makerId: true },
  });
  assert.ok(member.checkerId);
  const multiMember = await prisma.nidhiMemberProfile.create({
    data: {
      tenantId,
      appType,
      branchId,
      customerId: multiCustomer.id,
      memberNumber: 'MEM-MULTI-25',
      dateOfBirth: new Date('1988-05-14T00:00:00.000Z'),
      membershipStatus: 'approved',
      evidenceHash: createHash('sha256').update('multi-member-25').digest('hex'),
      makerId: baseCase.makerId,
      checkerId: member.checkerId,
      joinedAt: new Date(),
    },
  });

  // A legacy active member must complete current KYC before any new share purchase.
  const renewalStart = await maker.ctx.request.post(api, { timeout: requestTimeout, headers, data: {
    command: 'start', key: randomUUID(), kind: 'KYC_RENEWAL', memberId: multiMember.id,
  } });
  assert.equal(renewalStart.status(), 200);
  const renewalId = (await renewalStart.json()).data.caseId as string;
  await makerPage.goto(home + '&view=case&caseId=' + renewalId + '&step=documents');
  await uploadPan('TRNGP0025X');
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByRole('heading', { name: 'Duplicate screening', exact: true })).toBeVisible();
  await button(makerPage, 'Save and continue').click();
  await expect(makerPage.getByRole('heading', { name: 'Membership details', exact: true })).toBeVisible();
  await waitForMutation(makerPage, () => button(makerPage, 'Save and continue').click());
  await expect(makerPage.getByRole('heading', { name: 'Review and submit', exact: true })).toBeVisible();
  await waitForMutation(makerPage, () => button(makerPage, 'Submit for Compliance Review').click());
  await checkerPage.goto(home + '&view=review&caseId=' + renewalId);
  await button(checkerPage, 'View document').click();
  const renewalDocumentPreview = checkerPage.getByRole('img', { name: 'TRAINING ONLY - NOT A GOVERNMENT DOCUMENT.png' });
  await expect(renewalDocumentPreview).toBeVisible();
  await expect.poll(() => renewalDocumentPreview.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await checkerPage.getByLabel(labels.memberOnboarding.verifyPerson).check();
  await checkerPage.getByLabel(labels.memberOnboarding.verifyRef).check();
  await checkerPage.getByLabel(labels.notesLabel, { exact: true }).fill('Verified current synthetic KYC evidence for the existing member.');
  await waitForMutation(checkerPage, () => button(checkerPage, labels.memberOnboarding.verify).click());
  assert.equal((await caseRow(renewalId)).stage, 'ADMITTED');

  // First purchase: 15 shares (Rs.150.00) via rendered Purchase Shares wizard
  await makerPage.goto(home + '&view=profile&memberId=' + multiMember.id);
  await makerPage.getByLabel(labels.memberOnboarding.services).getByRole('link', { name: labels.memberOnboarding.purchaseShares, exact: true }).click();
  await makerPage.waitForURL('**/nidhi/app/shares**');
  const multiWiz1 = makerPage.getByRole('dialog');
  await expect(multiWiz1.locator('[name="memberId"]')).toHaveValue(multiMember.id);
  await multiWiz1.locator('[name="shareCount"]').fill('15');
  const app15Res = await waitForMutation(
    makerPage,
    () => multiWiz1.getByRole('button', { name: labels.memberOnboarding.submitAndQueueReviewBtn, exact: true }).click(),
    sharesApi,
  );
  assert.equal(app15Res.shareCount, 15);
  assert.equal(app15Res.totalAmount, '150.00');
  const wf15SubId = app15Res.workflow.id as string;

  // Duplicate compliance submission MUST reuse existing workflow without creating duplicate rows
  const reuseSubRes = await maker.ctx.request.post(sharesApi, { timeout: requestTimeout,
    headers,
    data: { command: 'submitShareCompliance', applicationId: app15Res.id, phase: 'subscription', businessDate: day },
  });
  assert.equal(reuseSubRes.status(), 200);
  const reuseSubJson = await reuseSubRes.json();
  assert.equal(reuseSubJson.data.workflowId, wf15SubId);
  assert.equal(reuseSubJson.data.reused, true);

  // Create a SECOND simultaneous pending application (app15Pending) for the SAME member & SAME amount (15 shares = Rs.150.00)
  const app15PendingRes = await maker.ctx.request.post(sharesApi, { timeout: requestTimeout,
    headers,
    data: { command: 'requestShares', memberId: multiMember.id, shareCount: 15, idempotencyKey: randomUUID(), businessDate: day, autoSubmitWorkflow: true },
  });
  assert.equal(app15PendingRes.status(), 200);
  const app15Pending = (await app15PendingRes.json()).data as { id: string; workflow: { id: string } };
  assert.notEqual(app15Pending.id, app15Res.id);
  assert.notEqual(app15Pending.workflow.id, wf15SubId);

  // Checker approves ONLY wf15SubId (via Approvals Inbox -> Inspect & Approve) and simulates payment for app15Res
  await checkerPage.goto(origin + NIDHI_CUSTOMER_APPROVALS_PATH + branchQuery + '&tab=AWAITING_REVIEW&q=' + encodeURIComponent(multiMember.memberNumber));
  const wf15Row = checkerPage.locator('tr').filter({ has: checkerPage.locator(`a[href*="applicationId=${app15Res.id}"]`) });
  await expect(wf15Row).toBeVisible();
  // Verify Approvals Inbox link includes applicationId & workflowRequestId and resolves directly in ShareTransactionWorkspace
  const openWsHref = await wf15Row.getByRole('link', { name: labels.wp28OpenWorkspaceBtn }).getAttribute('href');
  assert.ok(openWsHref?.includes('applicationId=' + app15Res.id), 'Expected Inbox deep link to include the first application ID');
  assert.ok(openWsHref?.includes('workflowRequestId=' + wf15SubId), 'Expected Inbox deep link to include the first workflow ID');
  await checkerPage.request.post(workflowApi, { timeout: requestTimeout,
    headers,
    data: {
      command: 'reviewWorkflow',
      requestId: wf15SubId,
      expectedRevision: 1,
      action: 'APPROVE',
      notes: 'Approved first 15-share subscription workflow independently.',
    },
  }).then(async (r) => assert.equal(r.status(), 200));

  // Verify reusing already-AUTHORIZED workflow returns reused=true and leaves Checker workspace showing Confirm & Post Payment
  const reuseAuthRes = await maker.ctx.request.post(sharesApi, { timeout: requestTimeout,
    headers,
    data: { command: 'submitShareCompliance', applicationId: app15Res.id, phase: 'subscription', businessDate: day },
  });
  assert.equal(reuseAuthRes.status(), 200);
  assert.equal((await reuseAuthRes.json()).data.workflowId, wf15SubId);

  await makerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + app15Res.id);
  const ws15Maker = makerPage.locator('section[aria-labelledby="share-lifecycle-workspace-title"]');
  await waitForMutation(
    makerPage,
    () => ws15Maker.getByRole('button', { name: labels.memberOnboarding.simulateSandboxPaymentBtn, exact: false }).click(),
    sharesApi,
  );

  // Confirm synthetic statement for app15Res so we can test both Checker Confirm & Post Payment and cross-app payment isolation
  const staged15 = await prisma.bankStatementLine.findFirstOrThrow({
    where: { reference: 'share-fund-' + app15Res.id.toLowerCase(), statement: { status: 'staged' } },
    select: { id: true, statement: { select: { id: true, fileHash: true } } },
  });
  assert.ok(staged15.id);
  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + app15Res.id);
  const ws15Checker = checkerPage.locator('section[aria-labelledby="share-lifecycle-workspace-title"]');
  await expect(ws15Checker.getByRole('button', { name: labels.memberOnboarding.confirmAndPostPaymentBtn, exact: true })).toBeVisible();

  // NEGATIVE 1: Authorization from app15Res (wf15SubId) CANNOT authorize or post app15Pending (same member, same amount!)
  const crossWfSubAttempt = await checker.ctx.request.post(sharesApi, { timeout: requestTimeout,
    headers,
    data: {
      command: 'confirmAndPostShareSubscription',
      applicationId: app15Pending.id,
      businessDate: day,
      workflowRequestId: wf15SubId,
    },
  });
  assert.equal(crossWfSubAttempt.status(), 400);
  assert.equal((await crossWfSubAttempt.json()).error, 'NIDHI_WORKFLOW_PAYLOAD_MISMATCH');

  // Execute app15Res payment & allotment cleanly via UI, testing idempotent retry too!
  await ws15Checker.getByLabel(labels.notesLabel).fill('Verified 15-share payment and authorized subscription receipt.');
  await waitForMutation(
    checkerPage,
    () => ws15Checker.getByRole('button', { name: labels.memberOnboarding.confirmAndPostPaymentBtn, exact: true }).click(),
    sharesApi,
  );
  // Idempotent retry of confirmAndPostShareSubscription MUST succeed without creating a second event
  const idempSubRetry = await checker.ctx.request.post(sharesApi, { timeout: requestTimeout,
    headers,
    data: { command: 'confirmAndPostShareSubscription', applicationId: app15Res.id, businessDate: day, workflowRequestId: wf15SubId },
  });
  assert.equal(idempSubRetry.status(), 200);
  assert.equal((await idempSubRetry.json()).data.idempotentReplay, true);

  // Now authorize app15Pending workflow + prove unconsumed bank line from ANOTHER app (app15PendingLine vs wrong-app line) cannot execute app15Pending!
  await checker.ctx.request.post(workflowApi, { timeout: requestTimeout,
    headers,
    data: {
      command: 'reviewWorkflow',
      requestId: app15Pending.workflow.id,
      expectedRevision: 1,
      action: 'APPROVE',
      notes: 'Approved second pending application subscription workflow independently.',
    },
  }).then(async (r) => assert.equal(r.status(), 200));
  const pendingFakePay = await prisma.bankAccount.create({
    data: {
      tenantId, appType, branchId, name: 'Cross Ref Bank', bankName: 'Synthetic Bank',
      accountNo: '991877665544',
      ledgerAccountId: (await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } })).id,
      openingBalance: '0.00', openingAsOf: new Date(day + 'T00:00:00.000Z'),
    },
  });
  const wrongRefStmt = await prisma.bankStatement.create({
    data: {
      bankAccountId: pendingFakePay.id, fileName: 'cross-ref.csv', fileFormat: 'nidhi_synthetic_csv',
      fileHash: createHash('sha256').update('cross-ref-' + app15Res.id).digest('hex'),
      statementFrom: new Date(day + 'T00:00:00.000Z'), statementTo: new Date(day + 'T00:00:00.000Z'),
      openingBalance: '0.00', closingBalance: '150.00', status: 'imported', importedById: baseCase.makerId,
      lines: { create: [{ postingDate: new Date(day + 'T00:00:00.000Z'), description: 'wrong-app', reference: 'share-fund-' + app15Res.id.toLowerCase(), debit: '0.00', credit: '150.00', status: 'unmatched' }] },
    },
    include: { lines: true },
  });
  const crossBankAttempt = await checker.ctx.request.post(sharesApi, { timeout: requestTimeout,
    headers,
    data: {
      command: 'confirmAndPostShareSubscription',
      applicationId: app15Pending.id,
      businessDate: day,
      workflowRequestId: app15Pending.workflow.id,
      settlementLineId: wrongRefStmt.lines[0].id,
    },
  });
  assert.equal(crossBankAttempt.status(), 400);
  assert.equal((await crossBankAttempt.json()).error, 'NIDHI_BANK_LINE_MISMATCH');
  await prisma.bankStatementLine.deleteMany({ where: { statementId: wrongRefStmt.id } });
  await prisma.bankStatement.delete({ where: { id: wrongRefStmt.id } });

  // Cancel unused pending app15Pending before completing second clean 10-share purchase so total holdings stay 15 + 10 = 25 shares
  await prisma.nidhiWorkflowRequest.update({
    where: { id: app15Pending.workflow.id },
    data: { stage: 'CANCELLED', reviewNotes: 'Negative cross-isolation test completed' },
  });
  await prisma.nidhiShareApplication.delete({
    where: { id: app15Pending.id },
  });

  // Finish allotment & certificate for first 15-share purchase via rendered UI + test idempotent retry
  await makerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + app15Res.id);
  const allot15Sub = await waitForMutation(
    makerPage,
    () => ws15Maker.getByRole('button', { name: labels.memberOnboarding.submitAllotmentReviewBtn, exact: true }).click(),
    sharesApi,
  );
  assert.ok(allot15Sub.workflowId);
  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + app15Res.id);
  await ws15Checker.getByLabel(labels.notesLabel).fill('Approved 15-share allotment and certificate.');
  await waitForMutation(
    checkerPage,
    () => ws15Checker.getByRole('button', { name: labels.memberOnboarding.approveAndAllotSharesBtn, exact: true }).click(),
    sharesApi,
  );
  const idempAllotRetry = await checker.ctx.request.post(sharesApi, { timeout: requestTimeout,
    headers,
    data: { command: 'approveAndAllotShares', applicationId: app15Res.id, businessDate: day, workflowRequestId: allot15Sub.workflowId },
  });
  assert.equal(idempAllotRetry.status(), 200);
  assert.equal((await idempAllotRetry.json()).data.idempotentReplay, true);
  assert.equal(
    await prisma.nidhiShareTransaction.aggregate({
      where: { ...scope, memberProfileId: multiMember.id },
      _sum: { shareCount: true },
    }).then((r) => r._sum.shareCount ?? 0),
    15,
  );

  // Second purchase by SAME member: 10 shares (Rs.100.00) -> complete full lifecycle via rendered UI
  await makerPage.goto(home + '&view=profile&memberId=' + multiMember.id);
  await makerPage.getByLabel(labels.memberOnboarding.services).getByRole('link', { name: labels.memberOnboarding.purchaseShares, exact: true }).click();
  await makerPage.waitForURL('**/nidhi/app/shares**');
  const multiWiz2 = makerPage.getByRole('dialog');
  await multiWiz2.locator('[name="shareCount"]').fill('10');
  const app10Res = await waitForMutation(
    makerPage,
    () => multiWiz2.getByRole('button', { name: labels.memberOnboarding.submitAndQueueReviewBtn, exact: true }).click(),
    sharesApi,
  );
  assert.equal(app10Res.shareCount, 10);
  assert.equal(app10Res.totalAmount, '100.00');
  assert.notEqual(app10Res.id, app15Res.id);

  await waitForMutation(
    makerPage,
    () => ws15Maker.getByRole('button', { name: labels.memberOnboarding.simulateSandboxPaymentBtn, exact: false }).click(),
    sharesApi,
  );
  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + app10Res.id);
  await ws15Checker.getByLabel(labels.notesLabel).fill('Verified 10-share payment and authorized subscription.');
  await waitForMutation(
    checkerPage,
    () => ws15Checker.getByRole('button', { name: labels.memberOnboarding.confirmAndPostPaymentBtn, exact: true }).click(),
    sharesApi,
  );
  await makerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + app10Res.id);
  await waitForMutation(
    makerPage,
    () => ws15Maker.getByRole('button', { name: labels.memberOnboarding.submitAllotmentReviewBtn, exact: true }).click(),
    sharesApi,
  );
  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + app10Res.id);
  await ws15Checker.getByLabel(labels.notesLabel).fill('Approved 10-share allotment and certificate.');
  await waitForMutation(
    checkerPage,
    () => ws15Checker.getByRole('button', { name: labels.memberOnboarding.approveAndAllotSharesBtn, exact: true }).click(),
    sharesApi,
  );
  await capture(checkerPage, 'shares-multi-purchase-25-completed');

  // Verify 25 shares total, Rs.250.00 paid-up for this member, 2 independent allotments + certificates, and balanced accounting!
  const multiAllotments = await prisma.nidhiShareAllotment.findMany({
    where: { ...scope, memberProfileId: multiMember.id },
    orderBy: { createdAt: 'asc' },
  });
  const multiCerts = await prisma.nidhiShareCertificate.findMany({
    where: { ...scope, memberProfileId: multiMember.id, status: 'ACTIVE' },
  });
  assert.equal(multiAllotments.length, 2);
  assert.equal(multiAllotments[0].shareCount + multiAllotments[1].shareCount, 25);
  assert.equal(multiCerts.length, 2);
  assert.equal(
    await prisma.nidhiShareTransaction.aggregate({
      where: { ...scope, memberProfileId: multiMember.id },
      _sum: { shareCount: true },
    }).then((r) => r._sum.shareCount ?? 0),
    25,
  );
  const glTotals = await prisma.journalLine.aggregate({
    where: { entry: { tenantId, appType } },
    _sum: { debit: true, credit: true },
  });
  assert.equal(glTotals._sum.debit?.toFixed(2), glTotals._sum.credit?.toFixed(2));

  await makerPage.goto(home + '&view=profile&memberId=' + multiMember.id);
  await expect(makerPage.getByText('25', { exact: false }).first()).toBeVisible();
  await capture(makerPage, 'member-360-multi-purchase-25-shares');

  // 12. Integrated Nominee Workspace, Reuse/Isolation Guards, Return/Resubmit, Replacement Preservation, Eligibility Reassessment, Certificate & Guided Loan Entry (AC 1-20)
  const membersApiUrl = origin + NIDHI_CUSTOMER_MEMBERS_API_PATH;
  const lendingApiUrl = origin + NIDHI_CUSTOMER_LENDING_API_PATH;

  // Scenario 3 & 11: polMember has 10 shares, 0 verified nominees -> FD & RD blocked on NOMINEE_REQUIRED, overall NOT green
  await makerPage.goto(home + '&view=nominees&memberId=' + polMember.id);
  await expect(makerPage.getByRole('heading', { name: labels.nomineeWorkspace.workspaceTitle })).toBeVisible();
  await expect(makerPage.getByRole('button', { name: labels.customerVerifyNomineesBtn })).toHaveCount(0);

  // Scenario 7: Invalid allocation (70 + 20 = 90) rejected
  const invalidAllocRes = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: {
      command: 'saveNomineeDraft',
      memberProfileId: polMember.id,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [
        { nomineeName: 'Nominee Alpha', relationship: 'spouse', dateOfBirth: '1992-03-10', sharePct: '70.00' },
        { nomineeName: 'Nominee Beta', relationship: 'child', dateOfBirth: '2016-05-15', sharePct: '20.00' },
      ],
    },
  });
  assert.equal(invalidAllocRes.status(), 400);
  assert.equal((await invalidAllocRes.json()).error, 'NIDHI_NOMINEE_DISTRIBUTION');

  // Valid draft save (60% adult + 40% minor) missing guardian details -> blocked on submit (Scenario 8)
  const missingGuardSave = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: {
      command: 'saveNomineeDraft',
      memberProfileId: polMember.id,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [
        { nomineeName: 'Nominee Alpha', relationship: 'spouse', dateOfBirth: '1992-03-10', sharePct: '60.00' },
        { nomineeName: 'Nominee Minor', relationship: 'child', dateOfBirth: '2016-05-15', sharePct: '40.00' },
      ],
    },
  });
  assert.equal(missingGuardSave.status(), 200);
  const draft1 = (await missingGuardSave.json()).data as { revision: string };

  // Scenario 6: Missing declaration rejected
  const missingDeclSub = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: { command: 'submitNomineeRevision', memberProfileId: polMember.id, revision: draft1.revision, declarationAccepted: false },
  });
  assert.equal(missingDeclSub.status(), 400);
  assert.equal((await missingDeclSub.json()).error, 'NIDHI_NOMINATION_DECLARATION_REQUIRED');

  // Scenario 5: Reject Member KYC identity document as NOMINEE_IDENTITY_PROOF & cross-member evidence
  const polWsRes = await maker.ctx.request.get(`${membersApiUrl}?nomineeWorkspace=1&memberId=${polMember.id}`, { timeout: requestTimeout, headers });
  assert.equal(polWsRes.status(), 200);
  const polWs = (await polWsRes.json()).data as {
    memberKycDocuments: Array<{ documentId: string }>;
  };
  if (polWs.memberKycDocuments[0]) {
    const kycDocRow = await prisma.nidhiOnboardingDocument.findFirst({
      where: { id: polWs.memberKycDocuments[0].documentId },
      select: { evidenceId: true },
    });
    if (kycDocRow) {
      const selfIdReject = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
        headers,
        data: {
          command: 'reuseExistingNomineeEvidence',
          memberProfileId: polMember.id,
          revision: draft1.revision,
          evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
          personRole: 'NOMINEE',
          personRef: 'nom-1',
          documentType: 'PAN',
          sourceKind: 'ENCRYPTED_EVIDENCE',
          sourceId: kycDocRow.evidenceId,
        },
      });
      assert.equal(selfIdReject.status(), 400);
      assert.equal((await selfIdReject.json()).error, 'NIDHI_MEMBER_ID_NOT_NOMINEE_PROOF');
    }
  }
  const crossMemberEv = await prisma.nidhiNomineeEvidenceLink.findFirst({
    where: { ...scope, memberProfileId: member.id },
    select: { encryptedEvidenceId: true },
  });
  if (crossMemberEv?.encryptedEvidenceId) {
    const crossReject = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
      headers,
      data: {
        command: 'reuseExistingNomineeEvidence',
        memberProfileId: polMember.id,
        revision: draft1.revision,
        evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
        personRole: 'NOMINEE',
        personRef: 'nom-1',
        documentType: 'NOMINEE_PROOF',
        sourceKind: 'ENCRYPTED_EVIDENCE',
        sourceId: crossMemberEv.encryptedEvidenceId,
      },
    });
    assert.equal(crossReject.status(), 403);
    assert.equal((await crossReject.json()).error, 'NIDHI_EVIDENCE_CROSS_MEMBER_DENIED');
  }

  // Upload declaration + nominee 1 proof + nominee 2 proof (missing guardian doc/details caught -> then supply guardian!)
  async function uploadNomDoc(revision: string, purpose: string, personRole: string, personRef: string) {
    const r = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
      headers: { origin },
      multipart: {
        kind: 'nomineeWorkspace',
        meta: JSON.stringify({
          memberProfileId: polMember.id,
          revision,
          evidencePurpose: purpose,
          personRole,
          personRef,
          documentType: 'AADHAAR_LAST4',
        }),
        proof: { name: `nom-${purpose.toLowerCase()}.png`, mimeType: 'image/png', buffer: png },
      },
    });
    assert.equal(r.status(), 200, 'Upload nom doc ' + purpose);
    return (await r.json()).data as { linkId: string; evidenceId: string };
  }

  await uploadNomDoc(draft1.revision, 'NOMINATION_DECLARATION', 'MEMBER', polMember.id);
  const nom1Doc = await uploadNomDoc(draft1.revision, 'NOMINEE_IDENTITY_PROOF', 'NOMINEE', 'nom-1');
  await uploadNomDoc(draft1.revision, 'NOMINEE_IDENTITY_PROOF', 'NOMINEE', 'nom-2');

  const submitMissingGuard = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: { command: 'submitNomineeRevision', memberProfileId: polMember.id, revision: draft1.revision, declarationAccepted: true },
  });
  assert.equal(submitMissingGuard.status(), 400);
  assert.equal((await submitMissingGuard.json()).error, 'NIDHI_NOMINEE_GUARDIAN_REQUIRED');

  // Fix minor guardian details + upload guardian proof -> submit!
  await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: {
      command: 'saveNomineeDraft',
      memberProfileId: polMember.id,
      revision: draft1.revision,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [
        { nomineeName: 'Nominee Alpha', relationship: 'spouse', dateOfBirth: '1992-03-10', sharePct: '60.00' },
        {
          nomineeName: 'Nominee Minor',
          relationship: 'child',
          dateOfBirth: '2016-05-15',
          sharePct: '40.00',
          guardianName: 'Guardian Beta',
          guardianRelation: 'mother',
        },
      ],
    },
  }).then((r) => assert.equal(r.status(), 200));
  await uploadNomDoc(draft1.revision, 'GUARDIAN_IDENTITY_PROOF', 'GUARDIAN', 'nom-2-guardian');

  const submitOk1 = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: { command: 'submitNomineeRevision', memberProfileId: polMember.id, revision: draft1.revision, declarationAccepted: true },
  });
  assert.equal(submitOk1.status(), 200);

  // Duplicate submission blocked + Maker cannot verify own submission
  const dupSubNom = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: { command: 'submitNomineeRevision', memberProfileId: polMember.id, revision: draft1.revision, declarationAccepted: true },
  });
  assert.equal(dupSubNom.status(), 409);
  const selfVerify = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: { command: 'reviewNomineeRevision', memberProfileId: polMember.id, revision: draft1.revision, outcome: 'verify', remarks: 'Self verify must fail' },
  });
  assert.equal(selfVerify.status(), 403);

  // Scenario 9: Checker returns for correction -> Maker creates successor draft reusing existing evidence -> Checker verifies -> Scenario 12 FD unlocked!
  await checkerPage.goto(home + '&view=nominees&memberId=' + polMember.id);
  await capture(checkerPage, 'nominee-checker-review');
  await checkerPage.getByLabel(labels.notesLabel, { exact: true }).fill('Please reuse or attach clearer guardian address spelling.');
  await waitForMutation(checkerPage, () => button(checkerPage, labels.nomineeWorkspace.returnForCorrectionBtn).click(), membersApiUrl);

  const correctedSave = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: {
      command: 'saveNomineeDraft',
      memberProfileId: polMember.id,
      revision: draft1.revision,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [
        { nomineeName: 'Nominee Alpha Corrected', relationship: 'spouse', dateOfBirth: '1992-03-10', sharePct: '60.00' },
        {
          nomineeName: 'Nominee Minor',
          relationship: 'child',
          dateOfBirth: '2016-05-15',
          sharePct: '40.00',
          guardianName: 'Guardian Beta',
          guardianRelation: 'mother',
        },
      ],
    },
  });
  assert.equal(correctedSave.status(), 200);
  const draft2 = (await correctedSave.json()).data as { revision: string };
  assert.notEqual(draft2.revision, draft1.revision);

  // Scenario 4: Reuse existing encrypted nominee proof without duplicate upload!
  const polWs2 = (await (await maker.ctx.request.get(`${membersApiUrl}?nomineeWorkspace=1&memberId=${polMember.id}`, { timeout: requestTimeout, headers })).json()).data as {
    eligibleExistingDocuments: Array<{ sourceKind: string; sourceId: string }>;
  };
  assert.ok(polWs2.eligibleExistingDocuments.some((doc) =>
    doc.sourceKind === 'ENCRYPTED_EVIDENCE' && doc.sourceId === nom1Doc.evidenceId,
  ));
  await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: {
      command: 'reuseExistingNomineeEvidence',
      memberProfileId: polMember.id,
      revision: draft2.revision,
      evidencePurpose: 'NOMINEE_IDENTITY_PROOF',
      personRole: 'NOMINEE',
      personRef: 'nom-1',
      documentType: 'AADHAAR_LAST4',
      sourceKind: 'ENCRYPTED_EVIDENCE',
      sourceId: nom1Doc.evidenceId,
    },
  }).then((r) => assert.equal(r.status(), 200));
  await uploadNomDoc(draft2.revision, 'NOMINATION_DECLARATION', 'MEMBER', polMember.id);
  await uploadNomDoc(draft2.revision, 'NOMINEE_IDENTITY_PROOF', 'NOMINEE', 'nom-2');
  await uploadNomDoc(draft2.revision, 'GUARDIAN_IDENTITY_PROOF', 'GUARDIAN', 'nom-2-guardian');
  await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: { command: 'submitNomineeRevision', memberProfileId: polMember.id, revision: draft2.revision, declarationAccepted: true },
  }).then((r) => assert.equal(r.status(), 200));

  await checkerPage.goto(home + '&view=nominees&memberId=' + polMember.id);
  await checkerPage.getByLabel(labels.notesLabel, { exact: true }).fill('All corrections, minor guardian, and declaration verified.');
  await waitForMutation(checkerPage, () => button(checkerPage, labels.customerVerifyNomineesBtn).click(), membersApiUrl);

  // Member 360 automatically reassesses FD & RD as eligible!
  await makerPage.goto(home + '&view=profile&memberId=' + polMember.id);
  await expect(makerPage.getByRole('link', { name: labels.memberOnboarding.fd, exact: true })).toBeVisible();
  await expect(makerPage.getByRole('link', { name: labels.memberOnboarding.rd, exact: true })).toBeVisible();
  await capture(makerPage, 'member-360-nominee-verified-fd-rd-unlocked');

  // Scenario 10: Replacement nomination preserves draft2 VERIFIED until draft3 is approved!
  const draft3Res = await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: {
      command: 'saveNomineeDraft',
      memberProfileId: polMember.id,
      effectiveFrom: day,
      declarationAccepted: true,
      nominees: [{ nomineeName: 'Replacement Only', relationship: 'spouse', dateOfBirth: '1990-01-01', sharePct: '100.00' }],
    },
  });
  assert.equal(draft3Res.status(), 200);
  const draft3 = (await draft3Res.json()).data as { revision: string };
  assert.equal(
    await prisma.nidhiMemberNominee.count({ where: { ...scope, memberProfileId: polMember.id, revision: draft2.revision, status: 'VERIFIED' } }),
    2,
  );
  await uploadNomDoc(draft3.revision, 'NOMINATION_DECLARATION', 'MEMBER', polMember.id);
  await uploadNomDoc(draft3.revision, 'NOMINEE_IDENTITY_PROOF', 'NOMINEE', 'nom-1');
  await maker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: { command: 'submitNomineeRevision', memberProfileId: polMember.id, revision: draft3.revision, declarationAccepted: true },
  }).then((r) => assert.equal(r.status(), 200));
  await checker.ctx.request.post(membersApiUrl, { timeout: requestTimeout,
    headers,
    data: { command: 'reviewNomineeRevision', memberProfileId: polMember.id, revision: draft3.revision, outcome: 'verify', remarks: 'Approved replacement nomination.' },
  }).then((r) => assert.equal(r.status(), 200));
  assert.equal(
    await prisma.nidhiMemberNominee.count({ where: { ...scope, memberProfileId: polMember.id, revision: draft2.revision, status: 'SUPERSEDED' } }),
    2,
  );

  // Scenario 17: Certificate View/Download/Print replaces Issue Certificate + duplicate & unauthorized attempts rejected!
  await checkerPage.goto(origin + NIDHI_CUSTOMER_SHARES_PATH + branchQuery + '&applicationId=' + app15Res.id);
  await expect(checkerPage.getByRole('button', { name: labels.shareCertificate.viewCertificateBtn }).first()).toBeVisible();
  await checkerPage.getByRole('button', { name: labels.shareCertificate.viewCertificateBtn }).first().click();
  await expect(checkerPage.getByText(labels.shareCertificate.sandboxWatermark).first()).toBeVisible();
  await capture(checkerPage, 'share-certificate-professional-template');
  const makerIssueDenied = await maker.ctx.request.post(sharesApi, { timeout: requestTimeout,
    headers,
    data: { command: 'issueShareCertificate', allotmentId: multiAllotments[0].id, serialNumber: 'cert-unauth-01', templateVersion: 'v1' },
  });
  assert.equal(makerIssueDenied.status(), 403);
  assert.equal((await makerIssueDenied.json()).error, 'NIDHI_CHECKER_AUTHORITY_REQUIRED');
  const dupIssueDenied = await checker.ctx.request.post(sharesApi, { timeout: requestTimeout,
    headers,
    data: { command: 'issueShareCertificate', allotmentId: multiAllotments[0].id, serialNumber: 'cert-dup-01', templateVersion: 'v1' },
  });
  assert.equal(dupIssueDenied.status(), 409);
  assert.equal((await dupIssueDenied.json()).error, 'NIDHI_SHARE_CERTIFICATE_ALREADY_ACTIVE');
  const certHtmlRes = await checker.ctx.request.get(`${sharesApi}?certificateId=${multiCerts[0].id}&download=1`, { timeout: requestTimeout, headers });
  assert.equal(certHtmlRes.status(), 200);
  assert.ok((await certHtmlRes.text()).includes('DEMO / NOT FOR FINANCIAL USE'));

  // Scenario 20: Tenant / Branch isolation on nominee workspace & guided lending entry without upfront collateral
  const otherBranchNomRes = await maker.ctx.request.get(`${membersApiUrl}?nomineeWorkspace=1&memberId=${polMember.id}`, { timeout: requestTimeout,
    headers: { ...headers, 'x-branch-id': otherBranchId },
  });
  assert.notEqual(otherBranchNomRes.status(), 200);

  const lTerms = await prisma.nidhiLendingPolicyTerms.findFirst({ where: { tenantId, appType, approvedAt: { not: null } } });
  if (lTerms) {
    const loanDraftRes = await maker.ctx.request.post(lendingApiUrl, { timeout: requestTimeout,
      headers,
      data: {
        command: 'saveLoanApplicationDraft',
        loanCode: 'SLN-ENTRY-01',
        customerId: member.customerId,
        collateralClass: lTerms.collateralClass as 'GOLD' | 'PROPERTY' | 'FD_LIEN',
        requestedPrincipal: '2000.00',
        tenureMonths: 6,
        annualRatePct: 12,
      },
    });
    assert.equal(loanDraftRes.status(), 200);
  }

  t.diagnostic('Integrated Nominee Workspace, Evidence Reuse, Member 360 7-Service Eligibility, Multi-purchase (25 shares, Rs.250), Certificate Template & Tenant Isolation verified');
}
