import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';
import { hash } from 'bcryptjs';
import { generateSync } from 'otplib';
import { Prisma } from '@prisma/client';
import prisma from '../../lib/db';
import { nidhiPostingIntentRef, nidhiReversalIntentRef } from '../../lib/accounting/nidhiLedger';
import { buildSandboxLedgerMatrixSummary, ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import { getDictionarySync } from '../../lib/i18n';
import {
  getNidhiEdition,
  NIDHI_AUTH_RESET_COMMAND_PATH,
  NIDHI_CUSTOMER_ACCOUNTING_PATH,
  NIDHI_CUSTOMER_APP_PATH,
  NIDHI_CUSTOMER_APPROVALS_PATH,
  NIDHI_CUSTOMER_COLLECTIONS_API_PATH,
  NIDHI_CUSTOMER_COLLECTIONS_PATH,
  NIDHI_CUSTOMER_COMPANY_API_PATH,
  NIDHI_CUSTOMER_COMPANY_PATH,
  NIDHI_CUSTOMER_COMPLIANCE_PATH,
  NIDHI_CUSTOMER_CONTEXT_PATH,
  NIDHI_CUSTOMER_DEPOSITS_API_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_FINANCE_API_PATH,
  NIDHI_CUSTOMER_GOVERNANCE_API_PATH,
  NIDHI_CUSTOMER_LENDING_API_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_CUSTOMER_MEMBERS_API_PATH,
  NIDHI_CUSTOMER_MEMBERS_PATH,
  NIDHI_CUSTOMER_PROFILE_API_PATH,
  NIDHI_CUSTOMER_PROFILE_PATH,
  NIDHI_CUSTOMER_SHARES_API_PATH,
  NIDHI_CUSTOMER_SHARES_PATH,
  NIDHI_CUSTOMER_STAFF_API_PATH,
  NIDHI_CUSTOMER_STAFF_PATH,
  NIDHI_CUSTOMER_TELLER_API_PATH,
  NIDHI_CUSTOMER_TELLER_PATH,
  NIDHI_CUSTOMER_WORKFLOWS_API_PATH,
  NIDHI_CUSTOMER_WORKSPACE_FLAG,
  NIDHI_MEMBER_PORTAL_API_PATH,
  NIDHI_MEMBER_PORTAL_LOGIN_PATH,
  NIDHI_MEMBER_PORTAL_PATH,
} from '../../lib/nidhi/edition';
import { MEMBER_COOKIE_NAME, enrollMemberPortalCredential } from '../../lib/nidhi/memberPortalAuth';
import { initiateMemberSandboxPayment, MEMBER_SANDBOX_PAYMENT_FLAG } from '../../lib/nidhi/memberPortalPayments';
import { MEMBER_STATEMENT_DOWNLOAD_FLAG } from '../../lib/nidhi/memberPortalStatements';
import { issueNidhiRecoveryTokenInTx } from '../../lib/nidhi/authRecovery';
import { setNidhiDemoAccessExpiryInTx } from '../../lib/nidhi/authority';
import { calculateDepositPreview, depositQuoteHash } from '../../lib/nidhi/deposits/calculation';
import { depositTerms } from '../../lib/nidhi/deposits/terms';
import { buildNidhiLoanFundingApprovalIntent, buildNidhiLoanSanctionIntent, buildNidhiReducingBalanceSchedule } from '../../lib/nidhi/lending';
import { reserveNidhiDepositInTx } from '../../lib/nidhi/deposits/accountLocks';
import { recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import { CUSTOMER_POLICY_TARGET_RULES, type CustomerDecisionTargetKind } from '../../lib/nidhi/customerPolicyDecision';
import { formatBusinessDate } from '../../lib/businessTime';
import { buildNidhiReportFilename } from '../../lib/nidhi/reportFilename';
import { buildPendingSourceRegister } from '../../lib/nidhi/regulatorySourceCatalogue';

async function gotoStable(page: import('@playwright/test').Page, url: string) {
  try {
    return await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const transientNavigation = (err instanceof Error && err.name === 'TimeoutError') ||
      /ERR_ABORTED|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_REFUSED/.test(msg);
    if (!transientNavigation) throw err;
    // Read-only page navigation may be interrupted by the development server.
    // Retry once, keeping every downstream business and status assertion.
    await waitForServer(new URL('/nidhi/login', url).href);
    return await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  }
}

async function waitForServer(url: string, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // Server not ready yet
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

function browserBuildEnvironment(distDir: string) {
  const config = join(distDir, 'tsconfig.json');
  writeFileSync(config, JSON.stringify({ extends: '../tsconfig.json' }));
  return { NEXT_DIST_DIR: distDir, NEXT_TEST_TSCONFIG: config };
}

function localCertificate(distDir: string) {
  const key = join(distDir, 'localhost.key');
  const cert = join(distDir, 'localhost.pem');
  const gitOpenSsl = join(process.env.ProgramFiles ?? '', 'Git', 'usr', 'bin', 'openssl.exe');
  execFileSync(process.platform === 'win32' && existsSync(gitOpenSsl) ? gitOpenSsl : 'openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert,
  ], { stdio: 'ignore', timeout: 15_000 });
  return ['--experimental-https', '--experimental-https-key', key, '--experimental-https-cert', cert];
}

test('Authenticated browser & API E2E for Nidhi V3 operations (/nidhi/* and /api/nidhi/*)', async (t) => {
  const port = Number(process.env.NIDHI_BROWSER_E2E_PORT ?? '3105');
  assert.ok(Number.isInteger(port) && port >= 1024 && port < 65535);
  const origin = `http://127.0.0.1:${port}`;
  process.env.DEPLOYMENT_EDITION = 'NIDHI_CORE';
  process.env.NIDHI_ENVIRONMENT = 'sandbox';
  process.env.NIDHI_TENANT_ID = 'synthetic-ledger-ci';
  process.env.NIDHI_ORIGIN = origin;
  process.env.AUTH_URL = origin;
  process.env.NEXTAUTH_URL = origin;
  process.env.NIDHI_POLICY_MAKER_ID = 'e2e-maker-user';
  process.env.NIDHI_POLICY_CHECKER_ID = 'e2e-checker-user';

  const edition = getNidhiEdition();
  assert.ok(edition, 'NIDHI_CORE edition must be configured');
  await prisma.rateLimit.deleteMany({});
  await prisma.appSetting.deleteMany({
    where: {
      tenantId: edition.tenantId,
      key: { in: ['nidhi_authority_grants', 'nidhi_customer_blueprints'] },
    },
  });
  await prisma.user.deleteMany({ where: { tenantId: edition.tenantId, username: 'e2e_invited_staff' } });
  await prisma.branch.deleteMany({ where: { tenantId: edition.tenantId, code: 'E2EB2' } });

  const tenantId = edition.tenantId;
  const appType = 'microlending';
  const day = formatBusinessDate(new Date());
  const date = new Date(`${day}T00:00:00.000Z`);
  const passwordPlain = 'NidhiE2ePass#2026';
  const passwordHash = await hash(passwordPlain, 10);

  await prisma.tenant.upsert({
    where: { id: tenantId },
    update: { status: 'active', deletedAt: null },
    create: { id: tenantId, slug: tenantId, name: 'Nidhi Browser E2E', status: 'active' },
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
  await prisma.user.upsert({
    where: { id: 'e2e-checker-user' },
    update: { tenantId, appType, role: 'superadmin', status: 'active', deletedAt: null, passwordHash },
    create: {
      id: 'e2e-checker-user',
      tenantId,
      appType,
      name: 'E2E Checker',
      email: 'e2e-checker@synthetic.local',
      phone: '9000000102',
      username: 'e2e_checker',
      passwordHash,
      role: 'superadmin',
      status: 'active',
    },
  });
  const branch = await prisma.branch.upsert({
    where: { id: 'e2e-branch-north' },
    update: { tenantId, status: 'active', deletedAt: null, enabledModules: 'microlending', superadminId: 'e2e-checker-user' },
    create: {
      id: 'e2e-branch-north',
      tenantId,
      name: 'E2E North',
      code: 'E2EN',
      status: 'active',
      enabledModules: 'microlending',
      superadminId: 'e2e-checker-user',
    },
  });
  await prisma.user.update({
    where: { id: 'e2e-checker-user' },
    data: { branchId: branch.id },
  });

  await prisma.user.upsert({
    where: { id: 'e2e-maker-user' },
    update: { tenantId, appType, branchId: branch.id, role: 'admin', status: 'active', deletedAt: null, passwordHash },
    create: {
      id: 'e2e-maker-user',
      tenantId,
      appType,
      branchId: branch.id,
      name: 'E2E Maker',
      email: 'e2e-maker@synthetic.local',
      phone: '9000000101',
      username: 'e2e_maker',
      passwordHash,
      role: 'admin',
      status: 'active',
    },
  });

  const customer = await prisma.customer.upsert({
    where: { id: 'e2e-cust-01' },
    update: { tenantId, appType, branchId: branch.id, status: 'active', deletedAt: null, kycVerifiedAt: new Date(), kycVerifiedById: 'e2e-checker-user' },
    create: {
      id: 'e2e-cust-01',
      tenantId,
      appType,
      branchId: branch.id,
      customerCode: 'E2E-CUST-01',
      name: 'E2E Member One',
      phone: '9000000011',
      kycVerifiedAt: new Date(),
      kycVerifiedById: 'e2e-checker-user',
      kycStatus: 'verified',
      status: 'active',
    },
  });
  const member = await prisma.nidhiMemberProfile.upsert({
    where: { id: 'e2e-member-01' },
    update: { tenantId, appType, branchId: branch.id, membershipStatus: 'approved' },
    create: {
      id: 'e2e-member-01',
      tenantId,
      appType,
      branchId: branch.id,
      customerId: customer.id,
      memberNumber: 'E2EM-001',
      membershipStatus: 'approved',
      dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
      evidenceHash: 'a'.repeat(64),
      joinedAt: date,
      makerId: 'e2e-maker-user',
      checkerId: 'e2e-checker-user',
    },
  });

  const nowTs = new Date();
  const existingProf = await prisma.nidhiCompanyApplicabilityProfile.findFirst({
    where: { tenantId, appType, approvedAt: { not: null } },
  });
  if (!existingProf) {
    const refPrev2 = new Date(Date.UTC(nowTs.getUTCFullYear(), nowTs.getUTCMonth() - 2, 28)).toISOString().slice(0, 10);
    await prisma.nidhiCompanyApplicabilityProfile.create({
      data: {
        tenantId,
        appType,
        revision: 1,
        legalName: 'E2E Synthetic Nidhi Limited',
        incorporationDate: new Date('2017-06-15T00:00:00.000Z'),
        cohort: 'COHORT_2014_2019',
        declarationStatus: 'DECLARED',
        gazetteReference: 'G.S.R. 258(E) E2E',
        commencementVerified: true,
        fitAndProperVerified: true,
        operatingStatus: 'SANDBOX_ACTIVE',
        registeredState: 'Tamil Nadu',
        registeredDistrict: 'Chennai',
        threeConsecutiveProfitYears: true,
        auditedDepositTotal: '45000000.00',
        auditedStatementDate: date,
        auditedPaidUpCapital: '1500000.00',
        auditedFreeReserves: '3000000.00',
        externalDepositRateCapPct: '12.50',
        externalRateSourceRef: 'SRC-RBI-NBFC',
        highestOfferedDepositRatePct: '10.00',
        savingsBenchmarkRatePct: '3.50',
        isSyntheticTraining: true,
        effectiveFrom: new Date('2017-06-15T00:00:00.000Z'),
        makerId: 'e2e-maker-user',
        checkerId: 'e2e-checker-user',
        approvedAt: nowTs,
        governanceRecordsJson: {
          isPublicCompany: true,
          hasPreferenceShares: false,
          reviewedServicingAuthorized: true,
          directorAuditorCompliant: true,
          statutoryFilingsUpToDate: true,
          approvedWorkingDays: [refPrev2, day],
          historicalDepositsByDate: { [refPrev2]: '1500000.00' },
          eligibleUnencumberedReserve: '500000.00',
          reserveExcludesEncumbered: true,
        },
      },
    });
  }
  const policyVer =
    (await prisma.nidhiPolicyVersion.findFirst({
      where: {
        tenantId,
        appType,
        appliesFrom: { lte: nowTs },
        appliesUntil: { gt: nowTs },
        approval: { isNot: null },
      },
      orderBy: { approval: { approvedAt: 'desc' } },
    })) ??
    (await prisma.nidhiPolicyVersion.create({
      data: {
        id: 'e2e-pol-ver-02',
        tenantId,
        appType,
        versionCode: 'E2E-POL-V2',
        legalEntityRef: 'e2e-nidhi',
        legalRegime: 'NIDHI_RULES_2014',
        sourceRegister: buildPendingSourceRegister(),
        evidenceHash: '1'.repeat(64),
        appliesFrom: new Date(Date.now() - 86_400_000),
        appliesUntil: new Date(Date.now() + 365 * 86_400_000),
        makerId: 'e2e-maker-user',
        makerBranchId: branch.id,
        approval: {
          create: {
            checkerId: 'e2e-checker-user',
            checkerBranchId: branch.id,
            signedEvidenceHash: '1'.repeat(64),
            approvedAt: new Date(Date.now() - 3_600_000),
          },
        },
      },
    }));

  const terms =
    (await prisma.nidhiLendingPolicyTerms.findFirst({
      where: { tenantId, appType, policyVersionId: policyVer.id, collateralClass: 'FD_LIEN', approvedAt: { not: null } },
      orderBy: { approvedAt: 'desc' },
    })) ??
    (await prisma.nidhiLendingPolicyTerms.create({
      data: {
        id: 'e2e-fd-terms-02',
        tenantId,
        appType,
        policyVersionId: policyVer.id,
        collateralClass: 'FD_LIEN',
        maxLtvPct: '75.00',
        maxTenureMonths: 36,
        maxRateSpreadPct: '2.00',
        memberExposureCap: '500000.00',
        maxValuationAgeDays: 90,
        requireFirstNamedJointHolder: true,
        evidenceHash: '2'.repeat(64),
        makerId: 'e2e-maker-user',
        checkerId: 'e2e-checker-user',
        approvedAt: new Date(Date.now() - 3_600_000),
      },
    }));

  const depLimits =
    (await prisma.nidhiDepositLimits.findUnique({ where: { id: 'e2e-dep-limits-01' } })) ??
    (await prisma.nidhiDepositLimits.create({
      data: {
        id: 'e2e-dep-limits-01',
        tenantId,
        appType,
        branchId: branch.id,
        policyVersionId: policyVer.id,
        minimumFdMonths: 6,
        minimumRdMonths: 12,
        maximumMonths: 60,
        maximumRate: '8.000000',
        maximumDepositLiability: '10000000.00',
        evidenceHash: '3'.repeat(64),
        makerId: 'e2e-maker-user',
        checkerId: 'e2e-checker-user',
        approvedAt: date,
      },
    }));

  const depProd = await prisma.nidhiDepositProduct.upsert({
    where: { id: 'e2e-fd-prod-01' },
    update: {},
    create: { id: 'e2e-fd-prod-01', tenantId, appType, branchId: branch.id, code: 'E2E-FD', kind: 'FD' },
  });
  const depProdVer =
    (await prisma.nidhiDepositProductVersion.findUnique({ where: { id: 'e2e-fd-prod-ver-03' } })) ??
    (await prisma.nidhiDepositProductVersion.create({
      data: {
        id: 'e2e-fd-prod-ver-03',
        tenantId,
        appType,
        branchId: branch.id,
        productId: depProd.id,
        limitsId: depLimits.id,
        versionCode: 'E2E-FD-V3',
        effectiveFrom: new Date(Date.now() - 86_400_000),
        effectiveTo: new Date(Date.now() + 365 * 86_400_000),
        terms: {
          currency: 'INR',
          minimumMonths: 6,
          maximumMonths: 60,
          minimumAmount: '1000.00',
          maximumAmount: '1000000.00',
          rateBands: [{ minMonths: 6, maxMonths: 60, minAmount: '1000.00', maxAmount: '1000000.00', annualRate: '8.00' }],
          calculation: 'SIMPLE_ACTUAL_365',
          rounding: 'HALF_UP',
          contributionFrequency: 'LUMP_SUM',
          firstContribution: 'OPENING',
          payoutFrequency: 'MATURITY',
          monthEnd: 'CLAMP',
          calendar: {
            version: 'cal-v1',
            nonWorkingWeekdays: [0],
            holidays: [],
            maturityShift: 'NONE',
            contributionHolidays: 'INCLUDE',
          },
          partialContributions: false,
          earlyContributions: false,
          lateContributions: false,
          closurePolicyRef: 'closure-pol-1',
          taxPolicyRef: 'tax-pol-1',
          disclosureVersionRef: 'disc-v1',
        },
        evidenceHash: '4'.repeat(64),
        makerId: 'e2e-maker-user',
        checkerId: 'e2e-checker-user',
        approvedAt: date,
      },
    }));
  const fdQuote = calculateDepositPreview(depositTerms.parse(depProdVer.terms), {
    openedOn: day,
    tenureMonths: 12,
    amount: '100000.00',
  });
  const fdAccount = await prisma.nidhiDepositAccount.upsert({
    where: { id: 'e2e-fd-acct-04' },
    update: { status: 'active' },
    create: {
      id: 'e2e-fd-acct-04',
      tenantId,
      appType,
      branchId: branch.id,
      memberProfileId: member.id,
      productVersionId: depProdVer.id,
      shareTermsId: 'st-e2e-1',
      eligibleShareCount: 10,
      nomineeRevision: 'Nominee E2E',
      accountNumber: 'E2E-FD-0004',
      requestKey: 'e2e-fd-req-04',
      kind: 'FD',
      status: 'active',
      openedOn: date,
      maturityDate: new Date(`${fdQuote.maturityDate}T00:00:00.000Z`),
      tenureMonths: 12,
      contractedAmount: '100000.00',
      annualRate: '8.000000',
      quoteHash: depositQuoteHash(depProdVer.id, fdQuote),
      evidenceHash: '5'.repeat(64),
      makerId: 'e2e-maker-user',
      checkerId: 'e2e-checker-user',
    },
  });

  // Ensure FD has funded contribution + active loan for collection quote
  const existingContrib = await prisma.nidhiDepositContribution.findFirst({ where: { accountId: fdAccount.id } });
  if (!existingContrib) {
    const jEntry = await prisma.journalEntry.create({
      data: {
        tenantId,
        appType,
        branchId: branch.id,
        entryDate: date,
        sourceType: 'nidhi_sandbox',
        sourceId: 'e2e-fd-fund-04',
        dedupKey: `e2e-fd-fund-04-${Date.now()}`,
        totalDebit: '100000.00',
        totalCredit: '100000.00',
        createdById: 'e2e-maker-user',
        approvedById: 'e2e-checker-user',
        approvedAt: new Date(),
      },
    });
    const dec = await prisma.nidhiPolicyDecision.create({
      data: {
        tenantId,
        appType,
        branchId: branch.id,
        command: 'depositFunds',
        subjectRef: fdAccount.id,
        decisionRef: 'e2e-fd-fund-ref-04',
        inputHash: '6'.repeat(64),
        actorId: 'e2e-maker-user',
        evaluation: { ok: true },
        evaluatedAt: new Date(),
      },
    });
    const ev = await prisma.nidhiFinancialEvent.create({
      data: {
        tenantId,
        appType,
        branchId: branch.id,
        kind: 'deposit_funded',
        subjectRef: fdAccount.id,
        sourceRef: 'e2e-fd-fund-04',
        sequence: 1,
        businessDate: date,
        matrixHash: '6'.repeat(64),
        requestHash: '6'.repeat(64),
        allocation: { components: { principal: '100000.00' } },
        policyDecisionId: dec.id,
        journalEntryId: jEntry.id,
      },
    });
    await prisma.nidhiDepositContribution.create({
      data: {
        tenantId,
        appType,
        branchId: branch.id,
        accountId: fdAccount.id,
        requestKey: 'e2e-fd-contrib-04',
        amount: '100000.00',
        valueDate: date,
        eventId: ev.id,
      },
    });
  }

  // Ensure share terms and 10 allotted shares exist on e2e-member-01 (matches eligibleShareCount: 10 & Rule 7(3))
  await prisma.nidhiShareTerms.upsert({
    where: { id: 'st-e2e-1' },
    update: {},
    create: {
      id: 'st-e2e-1',
      tenantId,
      appType,
      branchId: branch.id,
      policyVersionId: policyVer.id,
      nominalValue: '10.00',
      minimumFdShares: 10,
      minimumRdShares: 10,
      minimumAge: 18,
      evidenceHash: '7'.repeat(64),
      makerId: 'e2e-maker-user',
      checkerId: 'e2e-checker-user',
      approvedAt: new Date(Date.now() - 3_600_000),
    },
  });
  const existingShares = await prisma.nidhiShareTransaction.findFirst({ where: { memberProfileId: member.id } });
  if (!existingShares) {
    const shJournal = await prisma.journalEntry.create({
      data: {
        tenantId,
        appType,
        branchId: branch.id,
        entryDate: date,
        sourceType: 'nidhi_sandbox',
        sourceId: 'e2e-shares-allot-01',
        dedupKey: `e2e-shares-allot-01-${Date.now()}`,
        totalDebit: '100.00',
        totalCredit: '100.00',
        createdById: 'e2e-maker-user',
        approvedById: 'e2e-checker-user',
        approvedAt: new Date(),
      },
    });
    const shDec = await prisma.nidhiPolicyDecision.create({
      data: {
        tenantId,
        appType,
        branchId: branch.id,
        command: 'allotShares',
        subjectRef: member.id,
        decisionRef: 'e2e-shares-allot-ref-01',
        inputHash: '7'.repeat(64),
        actorId: 'e2e-maker-user',
        evaluation: { ok: true },
        evaluatedAt: new Date(),
      },
    });
    const shEv = await prisma.nidhiFinancialEvent.create({
      data: {
        tenantId,
        appType,
        branchId: branch.id,
        kind: 'share_allotment',
        subjectRef: member.id,
        sourceRef: 'e2e-shares-allot-01',
        sequence: 1,
        businessDate: date,
        matrixHash: '7'.repeat(64),
        requestHash: '7'.repeat(64),
        allocation: { components: { allotment: '100.00' } },
        policyDecisionId: shDec.id,
        journalEntryId: shJournal.id,
      },
    });
    await prisma.nidhiShareTransaction.create({
      data: {
        tenantId,
        appType,
        branchId: branch.id,
        memberProfileId: member.id,
        txnType: 'allotment',
        shareCount: 10,
        amount: '100.00',
        eventId: shEv.id,
      },
    });
  }

  const activeLoan = await prisma.loan.upsert({
    where: { id: 'e2e-active-loan-01' },
    update: { status: 'active', outstandingPrincipal: '10000.00', totalCollected: '0.00', paidCount: 0 },
    create: {
      id: 'e2e-active-loan-01',
      tenantId,
      appType,
      branchId: branch.id,
      customerId: customer.id,
      loanCode: 'E2E-ACT-001',
      loanType: 'gold',
      principal: '10000.00',
      outstandingPrincipal: '10000.00',
      interestRate: '12.00',
      deduction: '0.00',
      disbursed: '10000.00',
      frequency: 'monthly',
      startDate: date,
      perInstalment: '5100.00',
      totalPayable: '10200.00',
      penaltyRate: '0.00',
      totalInstalments: 2,
      tenure: 2,
      status: 'active',
      instalments: {
        create: [
          {
            instalmentNo: 1,
            dueDate: date,
            dueAmount: '5100.00',
            principalComponent: '5000.00',
            interestComponent: '100.00',
            chargesComponent: '0.00',
            status: 'upcoming',
          },
        ],
      },
    },
  });
  await prisma.instalment.updateMany({
    where: { loanId: activeLoan.id, instalmentNo: 1 },
    data: { receivedAmount: '0.00', status: 'upcoming', receivedAt: null, paymentMode: null },
  });

  // Seed COA, active RD account (for RD collection quote), and bank statement lines (for fundLoan + digital UPI)
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType));
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;
  const bankCoa = await prisma.account.findUniqueOrThrow({
    where: { tenantId_code: { tenantId, code: '1201' } },
  });
  const e2eBankAcct = await prisma.bankAccount.upsert({
    where: { tenantId_appType_accountNo: { tenantId, appType, accountNo: '888800001201' } },
    update: { isActive: true, ledgerAccountId: bankCoa.id, branchId: branch.id },
    create: {
      tenantId,
      appType,
      branchId: branch.id,
      name: 'E2E Bank Account',
      bankName: 'Synthetic Bank',
      accountNo: '888800001201',
      ifsc: 'SYNT0008888',
      ledgerAccountId: bankCoa.id,
      openingBalance: '1000000.00',
      openingAsOf: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)),
      isActive: true,
    },
  });
  const e2eStmt =
    (await prisma.bankStatement.findFirst({ where: { bankAccountId: e2eBankAcct.id, fileName: 'e2e-browser-stmt.csv' } })) ??
    (await prisma.bankStatement.create({
      data: {
        bankAccountId: e2eBankAcct.id,
        fileName: 'e2e-browser-stmt.csv',
        fileFormat: 'csv',
        statementFrom: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)),
        statementTo: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)),
        openingBalance: '1000000.00',
        closingBalance: '1000000.00',
        importedById: 'e2e-checker-user',
      },
    }));
  const fundSourceRef = `e2e-fund-${Date.now()}`;
  const fundBankLine = await prisma.bankStatementLine.create({
    data: {
      statementId: e2eStmt.id,
      postingDate: date,
      description: 'E2E loan funding disbursement',
      reference: fundSourceRef,
      debit: '50000.00',
      credit: '0.00',
      status: 'unmatched',
    },
  });
  const upiRef = `E2E-UPI-${Date.now()}`;
  const upiBankLine = await prisma.bankStatementLine.create({
    data: {
      statementId: e2eStmt.id,
      postingDate: date,
      description: 'E2E UPI repayment receipt',
      reference: upiRef,
      debit: '0.00',
      credit: '1000.00',
      status: 'unmatched',
    },
  });

  const rdProd = await prisma.nidhiDepositProduct.upsert({
    where: { id: 'e2e-rd-prod-01' },
    update: {},
    create: { id: 'e2e-rd-prod-01', tenantId, appType, branchId: branch.id, code: 'E2E-RD', kind: 'RD' },
  });
  const rdProdVer =
    (await prisma.nidhiDepositProductVersion.findUnique({ where: { id: 'e2e-rd-prod-ver-01' } })) ??
    (await prisma.nidhiDepositProductVersion.create({
      data: {
        id: 'e2e-rd-prod-ver-01',
        tenantId,
        appType,
        branchId: branch.id,
        productId: rdProd.id,
        limitsId: depLimits.id,
        versionCode: 'E2E-RD-V1',
        effectiveFrom: new Date(Date.now() - 86_400_000),
        effectiveTo: new Date(Date.now() + 365 * 86_400_000),
        terms: {
          currency: 'INR',
          minimumMonths: 12,
          maximumMonths: 60,
          minimumAmount: '500.00',
          maximumAmount: '100000.00',
          rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '500.00', maxAmount: '100000.00', annualRate: '8.00' }],
          calculation: 'SIMPLE_ACTUAL_365',
          rounding: 'HALF_UP',
          contributionFrequency: 'MONTHLY',
          firstContribution: 'OPENING',
          payoutFrequency: 'MATURITY',
          monthEnd: 'CLAMP',
          calendar: {
            version: 'cal-v1',
            nonWorkingWeekdays: [0],
            holidays: [],
            maturityShift: 'NONE',
            contributionHolidays: 'INCLUDE',
          },
          partialContributions: false,
          earlyContributions: false,
          lateContributions: true,
          closurePolicyRef: 'closure-pol-1',
          taxPolicyRef: 'tax-pol-1',
          disclosureVersionRef: 'disc-v1',
        },
        evidenceHash: '4'.repeat(64),
        makerId: 'e2e-maker-user',
        checkerId: 'e2e-checker-user',
        approvedAt: date,
      },
    }));
  const rdAccount = await prisma.nidhiDepositAccount.upsert({
    where: { id: 'e2e-rd-acct-01' },
    update: { status: 'active' },
    create: {
      id: 'e2e-rd-acct-01',
      tenantId,
      appType,
      branchId: branch.id,
      memberProfileId: member.id,
      productVersionId: rdProdVer.id,
      shareTermsId: 'st-e2e-1',
      eligibleShareCount: 10,
      nomineeRevision: 'Nominee E2E',
      accountNumber: 'E2E-RD-0001',
      requestKey: 'e2e-rd-req-01',
      kind: 'RD',
      status: 'active',
      openedOn: date,
      maturityDate: new Date(Date.now() + 365 * 86_400_000),
      tenureMonths: 12,
      contractedAmount: '1000.00',
      annualRate: '8.000000',
      quoteHash: '7'.repeat(64),
      evidenceHash: '8'.repeat(64),
      makerId: 'e2e-maker-user',
      checkerId: 'e2e-checker-user',
    },
  });

  // Create a pre-cutover sanction decision for the legacy rejection tests
  const sanctionLoanCode = `e2e-sanc-${Date.now()}`;
  const makerActor = {
    userId: 'e2e-maker-user',
    tenantId,
    appType,
    branchId: branch.id,
    role: 'admin' as const,
  };
  // Seed historical decisions directly. New governance submissions require V2 terms.
  async function seedHistoricalSanction(input: Parameters<typeof buildNidhiLoanSanctionIntent>[1]) {
    const sanctionDec = await recordSandboxPolicyDecision(makerActor, {
      subjectRef: input.loanCode,
      decisionRef: buildNidhiLoanSanctionIntent(makerActor, input),
      command: 'sanctionSecuredLoan',
      facts: {
        tenantId,
        appType,
        branchId: branch.id,
        subjectId: input.loanCode,
        command: 'sanctionSecuredLoan',
        ref: input.loanCode,
        policyVersionId: policyVer.id,
        observedAt: new Date(Date.now() - 1000),
        validUntil: new Date(Date.now() + 3_600_000),
        existingObligation: true,
        rules: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`N${String(i + 1).padStart(2, '0')}`, 'PASS' as const])),
      },
    });
    assert.equal((sanctionDec.evaluation as { status?: string })?.status, 'ALLOW', JSON.stringify(sanctionDec.evaluation));
    return sanctionDec;
  }
  const sanctionDec = await seedHistoricalSanction({
    loanCode: sanctionLoanCode,
    customerId: customer.id,
    collateralClass: 'FD_LIEN',
    collateralId: fdAccount.id,
    requestedPrincipal: '50000.00',
    tenureMonths: 6,
    annualRatePct: 10.0,
    startDate: date,
    lendingTermsId: terms.id,
    policyVersionId: policyVer.id,
  });

  // Start Next.js dev server for authenticated browser + API verification
  const nextBin = require.resolve('next/dist/bin/next');
  const distDir = mkdtempSync('.next-nidhi-e2e-');
  const serverProc = spawn(process.execPath, [nextBin, 'dev', '--webpack', '-p', String(port), '-H', '127.0.0.1'], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      ...browserBuildEnvironment(distDir),
      NIDHI_CUSTOMER_WORKSPACE: '',
      DEPLOYMENT_EDITION: 'NIDHI_CORE',
      NIDHI_ENVIRONMENT: 'sandbox',
      NIDHI_TENANT_ID: tenantId,
      NIDHI_ORIGIN: origin,
      AUTH_URL: origin,
      NEXTAUTH_URL: origin,
      NIDHI_POLICY_MAKER_ID: 'e2e-maker-user',
      NIDHI_POLICY_CHECKER_ID: 'e2e-checker-user',
      NIDHI_SANDBOX_LEDGER_MATRIX_SHA256: sha256,
      NIDHI_SANDBOX_RETURN_RECOVERY_CODE: '1',
      NIDHI_ISOLATED_TEST_MODE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stopEngineeringServer = manageBrowserServer(serverProc, distDir);
  let serverLogs = '';
  serverProc.stdout?.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });
  serverProc.stderr?.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });

  t.after(async () => {
    try {
      await stopEngineeringServer();
    } finally {
      await prisma.$disconnect();
    }
  });

  try {
    await waitForServer(`${origin}/nidhi/login`, 120_000);
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}\nServer logs:\n${serverLogs.slice(-2000)}`);
  }

  assert.equal((await fetch(origin + NIDHI_CUSTOMER_CONTEXT_PATH)).status, 404);
  assert.equal((await fetch(origin + NIDHI_CUSTOMER_APP_PATH)).status, 404);

  // 1. Unauthenticated API calls fail closed
  for (const endpoint of ['/api/nidhi/loans', '/api/nidhi/collections', '/api/nidhi/teller', '/api/nidhi/operations']) {
    const res = await fetch(`${origin}${endpoint}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin,
        'x-branch-id': branch.id,
      },
      body: JSON.stringify({ command: 'quoteLoan' }),
    });
    assert.equal(res.status, 403, `${endpoint} must reject unauthenticated requests`);
  }

  // 2. Cross-origin request fails closed
  const crossOriginRes = await fetch(`${origin}/api/nidhi/loans`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://evil.example',
      'x-branch-id': branch.id,
    },
    body: JSON.stringify({ command: 'quoteLoan' }),
  });
  assert.equal(crossOriginRes.status, 403);

  // 3. Authenticated browser session via /nidhi/login
  const launchBrowser = async () => {
    if (process.env.PW_CHANNEL) {
      return chromium.launch({ headless: true, channel: process.env.PW_CHANNEL });
    }
    if (process.platform === 'win32') {
      for (const ch of ['msedge', 'chrome'] as const) {
        try {
          return await chromium.launch({ headless: true, channel: ch });
        } catch {
          // Try next installed browser channel
        }
      }
    }
    return chromium.launch({ headless: true });
  };
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(`${origin}/nidhi/login`, { waitUntil: 'networkidle' });
    await page.waitForSelector('form[data-hydrated="1"]', { timeout: 15_000 });
    await page.fill('#nidhi-username', 'e2e_maker');
    await page.fill('#nidhi-password', passwordPlain);
    await Promise.all([
      page.waitForURL(`${origin}/nidhi`, { timeout: 60_000 }),
      page.click('button[type="submit"]'),
    ]);

    // Verify all V3/navigable workbenches return HTTP 200 (not 404) for Maker; /nidhi/loans redirects to /nidhi/app/lending (NIDHI-53A)
    for (const path of ['/nidhi', '/nidhi/collections', '/nidhi/teller', '/nidhi/dividends', '/nidhi/operations', '/nidhi/policy']) {
      const navRes = await page.goto(`${origin}${path}`, { waitUntil: 'networkidle' });
      assert.equal(navRes?.status(), 200, `Expected HTTP 200 on ${path} for maker`);
      const heading = await page.textContent('h1');
      assert.ok(heading && heading.trim().length > 0, `Expected heading on ${path}`);
    }
    const loansRedirectRes = await page.evaluate(async () => {
      const r = await fetch('/nidhi/loans', { redirect: 'manual' });
      return { status: r.status, type: r.type, redirected: r.redirected };
    });
    assert.ok(loansRedirectRes.type === 'opaqueredirect' || [307, 308].includes(loansRedirectRes.status), `Expected redirect on /nidhi/loans, got ${JSON.stringify(loansRedirectRes)}`);

    // Maker must receive 404 on Superadmin-only routes
    for (const adminPath of ['/nidhi/staff', '/nidhi/activation']) {
      const adminRes = await page.goto(`${origin}${adminPath}`, { waitUntil: 'networkidle' });
      assert.equal(adminRes?.status(), 404, `Expected HTTP 404 on ${adminPath} for non-superadmin maker`);
    }

    const makerSanctionDenied = await page.evaluate(
      async ({ branchId, loanCode, customerId, collateralId, lendingTermsId, policyVersionId, decisionId, startDate }) => {
        const r = await fetch('/api/nidhi/loans', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'sanctionLoan',
            loanCode,
            customerId,
            collateralClass: 'FD_LIEN',
            collateralId,
            requestedPrincipal: '50000.00',
            tenureMonths: 6,
            annualRatePct: 10.0,
            startDate,
            lendingTermsId,
            policyVersionId,
            decisionId,
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      {
        branchId: branch.id,
        loanCode: sanctionLoanCode,
        customerId: customer.id,
        collateralId: fdAccount.id,
        lendingTermsId: terms.id,
        policyVersionId: policyVer.id,
        decisionId: sanctionDec.id,
        startDate: day,
      },
    );
    assert.equal(makerSanctionDenied.status, 403, 'Maker must be rejected 403 by /api/nidhi/loans for sanctionLoan');

    // 4. Authenticated same-origin API tests inside browser context
    const quoteRes = await page.evaluate(
      async ({ branchId, customerId, collateralId }) => {
        const r = await fetch('/api/nidhi/loans', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'quoteLoan',
            customerId,
            collateralClass: 'FD_LIEN',
            collateralId,
            requestedPrincipal: '50000.00',
            tenureMonths: 6,
            annualRatePct: 10.0,
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id, customerId: customer.id, collateralId: fdAccount.id },
    );
    assert.equal(quoteRes.status, 403, JSON.stringify(quoteRes.body));
    assert.equal(quoteRes.body.error, 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');

    // Collection quote API (as maker)
    const colQuote = await page.evaluate(
      async ({ branchId, customerId, loanId, collectionDate }) => {
        const r = await fetch('/api/nidhi/collections', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'quoteCollection',
            customerId,
            requestId: `e2e-col-${Date.now()}`,
            collectionDate,
            paymentMode: 'cash',
            allocations: [{ targetType: 'loan', targetId: loanId, amount: '1000.00' }],
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id, customerId: customer.id, loanId: activeLoan.id, collectionDate: day },
    );
    assert.equal(colQuote.status, 200, JSON.stringify(colQuote.body));
    assert.equal(colQuote.body.data.status, 'quoted');

    // RD installment collection quote (verifies NIDHI_COLLECTION_TARGET_NOT_IMPLEMENTED is resolved)
    const rdColQuote = await page.evaluate(
      async ({ branchId, customerId, rdAccountId, collectionDate }) => {
        const r = await fetch('/api/nidhi/collections', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'quoteCollection',
            customerId,
            requestId: `e2e-rd-col-${Date.now()}`,
            collectionDate,
            paymentMode: 'cash',
            allocations: [{ targetType: 'rd_installment', targetId: rdAccountId, amount: '1000.00' }],
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id, customerId: customer.id, rdAccountId: rdAccount.id, collectionDate: day },
    );
    assert.equal(rdColQuote.status, 200, JSON.stringify(rdColQuote.body));
    assert.equal(rdColQuote.body.data.status, 'quoted');

    // Teller openSession & checker-only executeDayClose guard (as maker)
    const tellerOpen = await page.evaluate(
      async ({ branchId, businessDate }) => {
        const r = await fetch('/api/nidhi/teller', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({ command: 'openSession', businessDate, openingBalance: '500.00' }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id, businessDate: day },
    );
    assert.equal(tellerOpen.status, 200, JSON.stringify(tellerOpen.body));

    const makerCloseDenied = await page.evaluate(
      async ({ branchId, businessDate }) => {
        const r = await fetch('/api/nidhi/teller', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'executeDayClose',
            businessDate,
            closeDecisionId: 'dec-any',
            counts: [{ denomination: 500, pieceCount: 1 }],
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id, businessDate: day },
    );
    assert.equal(makerCloseDenied.status, 403);

    // Operations maker cannot run checker-only approvePayoutBatch
    const opsMakerDenied = await page.evaluate(
      async ({ branchId }) => {
        const r = await fetch('/api/nidhi/operations', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'approvePayoutBatch',
            batchId: 'batch-1',
            payloadHash: 'a'.repeat(64),
            decisionId: 'dec-1',
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id },
    );
    assert.equal(opsMakerDenied.status, 403);

    // Log in as Checker in a separate browser context to execute sanctionLoan + replay + tampered replay
    const checkerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const checkerPage = await checkerCtx.newPage();
    await checkerPage.goto(`${origin}/nidhi/login`, { waitUntil: 'networkidle' });
    await checkerPage.waitForSelector('form[data-hydrated="1"]', { timeout: 15_000 });
    await checkerPage.fill('#nidhi-username', 'e2e_checker');
    await checkerPage.fill('#nidhi-password', passwordPlain);
    await Promise.all([
      checkerPage.waitForURL(`${origin}/nidhi`, { timeout: 60_000 }),
      checkerPage.click('button[type="submit"]'),
    ]);

    const sanc1 = await checkerPage.evaluate(
      async ({ branchId, loanCode, customerId, collateralId, lendingTermsId, policyVersionId, decisionId, startDate }) => {
        const r = await fetch('/api/nidhi/loans', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'sanctionLoan',
            loanCode,
            customerId,
            collateralClass: 'FD_LIEN',
            collateralId,
            requestedPrincipal: '50000.00',
            tenureMonths: 6,
            annualRatePct: 10.0,
            startDate,
            lendingTermsId,
            policyVersionId,
            decisionId,
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      {
        branchId: branch.id,
        loanCode: sanctionLoanCode,
        customerId: customer.id,
        collateralId: fdAccount.id,
        lendingTermsId: terms.id,
        policyVersionId: policyVer.id,
        decisionId: sanctionDec.id,
        startDate: day,
      },
    );
    assert.equal(sanc1.status, 403, JSON.stringify(sanc1.body));
    assert.equal(sanc1.body.error, 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');

    const sancTampered = await checkerPage.evaluate(
      async ({ branchId, loanCode, customerId, collateralId, lendingTermsId, policyVersionId, decisionId, startDate }) => {
        const r = await fetch('/api/nidhi/loans', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'sanctionLoan',
            loanCode,
            customerId,
            collateralClass: 'FD_LIEN',
            collateralId,
            requestedPrincipal: '50000.00',
            tenureMonths: 12,
            annualRatePct: 10.0,
            startDate,
            lendingTermsId,
            policyVersionId,
            decisionId,
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      {
        branchId: branch.id,
        loanCode: sanctionLoanCode,
        customerId: customer.id,
        collateralId: fdAccount.id,
        lendingTermsId: terms.id,
        policyVersionId: policyVer.id,
        decisionId: sanctionDec.id,
        startDate: day,
      },
    );
    assert.equal(sancTampered.status, 403);
    assert.equal(sancTampered.body.error, 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');
    void buildNidhiLoanFundingApprovalIntent;
    void fundSourceRef;
    void fundBankLine;

    // Post cash collection, fetch receipt, reverse collection, and confirm digital UPI collection via /api/nidhi/collections
    const cashReqKey = `e2e-cash-item-${Date.now()}`;
    const cashDec = await recordSandboxPolicyDecision(makerActor, {
      subjectRef: activeLoan.id,
      decisionRef: nidhiPostingIntentRef(makerActor, matrix, {
        sourceRef: cashReqKey,
        sequence: 1,
        businessDate: day,
        kind: 'loan_repaid',
        subjectRef: activeLoan.id,
        components: { principal: '5000.00', interest: '100.00' },
      }),
      command: 'repayLoan',
      facts: {
        tenantId,
        appType,
        branchId: branch.id,
        subjectId: activeLoan.id,
        command: 'repayLoan',
        ref: activeLoan.id,
        policyVersionId: policyVer.id,
        observedAt: new Date(Date.now() - 1000),
        validUntil: new Date(Date.now() + 3_600_000),
        existingObligation: true,
        rules: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`N${String(i + 1).padStart(2, '0')}`, 'PASS' as const])),
      },
    });
    const postCashRes = await checkerPage.evaluate(
      async ({ branchId, memberProfileId, loanId, requestKey, collectionDate, decisionId }) => {
        const r = await fetch('/api/nidhi/collections', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'postCashCollection',
            memberProfileId,
            requestId: `e2e-cash-hdr-${Date.now()}`,
            collectionDate,
            children: [
              {
                targetType: 'loan',
                targetId: loanId,
                requestKey,
                amount: '5100.00',
                decisionId,
              },
            ],
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      {
        branchId: branch.id,
        memberProfileId: member.id,
        loanId: activeLoan.id,
        requestKey: cashReqKey,
        collectionDate: day,
        decisionId: cashDec.id,
      },
    );
    assert.equal(postCashRes.status, 200, JSON.stringify(postCashRes.body));
    const postedReceiptRow = await prisma.nidhiCollectionReceipt.findFirstOrThrow({
      where: { tenantId, appType, receiptRef: postCashRes.body.data.receiptRef },
      include: { items: true },
    });
    const getReceiptRes = await checkerPage.evaluate(
      async ({ branchId, receiptId }) => {
        const r = await fetch('/api/nidhi/collections', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({ command: 'getReceipt', receiptId }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id, receiptId: postedReceiptRow.id },
    );
    assert.equal(getReceiptRes.status, 200, JSON.stringify(getReceiptRes.body));
    assert.equal(getReceiptRes.body.data.items.length, 1);

    const revSourceRef = `e2e-rev-col-${Date.now()}`;
    const revDec = await recordSandboxPolicyDecision(makerActor, {
      subjectRef: activeLoan.id,
      decisionRef: nidhiReversalIntentRef(makerActor, {
        sourceRef: revSourceRef,
        sequence: 1,
        businessDate: day,
        originalId: postedReceiptRow.items[0].eventId,
      }),
      command: 'correctFinancialEvent',
      facts: {
        tenantId,
        appType,
        branchId: branch.id,
        subjectId: activeLoan.id,
        command: 'correctFinancialEvent',
        ref: activeLoan.id,
        policyVersionId: policyVer.id,
        observedAt: new Date(Date.now() - 1000),
        validUntil: new Date(Date.now() + 3_600_000),
        existingObligation: true,
        rules: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`N${String(i + 1).padStart(2, '0')}`, 'PASS' as const])),
      },
    });
    const reverseRes = await checkerPage.evaluate(
      async ({ branchId, receiptId, sourceRef, businessDate, decisionId }) => {
        const r = await fetch('/api/nidhi/collections', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'reverseCollection',
            receiptId,
            sourceRef,
            businessDate,
            reason: 'Wrong amount posted during test',
            decisionId,
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id, receiptId: postedReceiptRow.id, sourceRef: revSourceRef, businessDate: day, decisionId: revDec.id },
    );
    assert.equal(reverseRes.status, 200, JSON.stringify(reverseRes.body));
    assert.equal(reverseRes.body.data.status, 'REVERSED');

    const upiReqKey = `e2e-upi-item-${Date.now()}`;
    const upiDec = await recordSandboxPolicyDecision(makerActor, {
      subjectRef: activeLoan.id,
      decisionRef: nidhiPostingIntentRef(makerActor, matrix, {
        sourceRef: upiReqKey,
        sequence: 1,
        businessDate: day,
        kind: 'loan_repaid',
        subjectRef: activeLoan.id,
        components: { principal: '900.00', interest: '100.00' },
      }),
      command: 'repayLoan',
      facts: {
        tenantId,
        appType,
        branchId: branch.id,
        subjectId: activeLoan.id,
        command: 'repayLoan',
        ref: activeLoan.id,
        policyVersionId: policyVer.id,
        observedAt: new Date(Date.now() - 1000),
        validUntil: new Date(Date.now() + 3_600_000),
        existingObligation: true,
        rules: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`N${String(i + 1).padStart(2, '0')}`, 'PASS' as const])),
      },
    });
    await prisma.appSetting.create({
      data: { tenantId, key: MEMBER_SANDBOX_PAYMENT_FLAG, value: '1', group: 'features' },
    });
    const paymentInput = { paymentRef: upiRef, targetRef: activeLoan.loanCode, amount: '1000.00' };
    const attempts = await Promise.all([
      initiateMemberSandboxPayment(tenantId, member.id, paymentInput),
      initiateMemberSandboxPayment(tenantId, member.id, { ...paymentInput, amount: '1000' }),
    ]);
    assert.equal(attempts.filter(({ replayed }) => !replayed).length, 1);
    assert.equal(attempts[0].status, 'PENDING_SANDBOX_COLLECTION');
    assert.equal(attempts[0].receiptRef, null);
    assert.equal(attempts[0].requestId, attempts[1].requestId);
    await assert.rejects(
      () => initiateMemberSandboxPayment(tenantId, member.id, { ...paymentInput, amount: '999.00' }),
      /NIDHI_MEMBER_PAYMENT_REPLAY_CONFLICT/,
    );
    await assert.rejects(
      () => initiateMemberSandboxPayment(tenantId, 'unknown-member', paymentInput),
      /NIDHI_MEMBER_PAYMENT_TARGET_NOT_FOUND/,
    );
    const confirmDigital = (bankLineId: string) => checkerPage.evaluate(
      async ({ branchId, memberProfileId, loanId, requestId, requestKey, collectionDate, upiReference, settlementLineId, decisionId }) => {
        const r = await fetch('/api/nidhi/collections', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'confirmDigitalCollection',
            memberProfileId,
            requestId,
            collectionDate,
            paymentMode: 'verified_upi',
            upiReference,
            settlementLineId,
            children: [
              {
                targetType: 'loan',
                targetId: loanId,
                requestKey,
                amount: '1000.00',
                decisionId,
              },
            ],
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      {
        branchId: branch.id,
        memberProfileId: member.id,
        loanId: activeLoan.id,
        requestId: attempts[0].requestId,
        requestKey: upiReqKey,
        collectionDate: day,
        upiReference: upiRef,
        settlementLineId: bankLineId,
        decisionId: upiDec.id,
      },
    );
    const missingSettlement = await confirmDigital('missing-portal-settlement');
    assert.equal(missingSettlement.status, 400);
    assert.equal((await initiateMemberSandboxPayment(tenantId, member.id, paymentInput)).receiptRef, null);
    assert.equal(await prisma.nidhiCollectionReceipt.count({ where: { tenantId, appType, branchId: branch.id, requestId: attempts[0].requestId } }), 0);
    const digitalRes = await confirmDigital(upiBankLine.id);
    assert.equal(digitalRes.status, 200, JSON.stringify(digitalRes.body));
    assert.equal(digitalRes.body.data.paymentMode, 'verified_upi');
    const confirmed = await initiateMemberSandboxPayment(tenantId, member.id, paymentInput);
    assert.equal(confirmed.status, 'SETTLED_SANDBOX');
    assert.equal(confirmed.receiptRef, digitalRes.body.data.receiptRef);
    const matched = await prisma.bankStatementLine.findFirstOrThrow({
      where: { id: upiBankLine.id, statement: { bankAccount: { tenantId, appType, branchId: branch.id } } },
    });
    assert.ok(matched.matchedJournalLineId);
    assert.equal(matched.status, 'matched');
    const replay = await confirmDigital(upiBankLine.id);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.data.replayed, true);
    assert.equal(replay.body.data.receiptRef, confirmed.receiptRef);

    const digitalReceipt = await prisma.nidhiCollectionReceipt.findFirstOrThrow({
      where: { tenantId, appType, branchId: branch.id, requestId: attempts[0].requestId },
      include: { items: true },
    });
    const returnRef = `portal-return-${Date.now()}`;
    const returnLine = await prisma.bankStatementLine.create({
      data: {
        statementId: matched.statementId, postingDate: matched.postingDate, debit: '1000.00', credit: '0.00',
        reference: returnRef, description: 'Synthetic bank return', status: 'unmatched',
      },
    });
    const reversalDecision = await recordSandboxPolicyDecision(makerActor, {
      subjectRef: activeLoan.id,
      decisionRef: nidhiReversalIntentRef(makerActor, {
        sourceRef: returnRef, sequence: 1, businessDate: day, originalId: digitalReceipt.items[0].eventId,
        settlementLineId: returnLine.id,
      }),
      command: 'correctFinancialEvent',
      facts: {
        tenantId, appType, branchId: branch.id, subjectId: activeLoan.id, command: 'correctFinancialEvent',
        ref: activeLoan.id, policyVersionId: policyVer.id, observedAt: new Date(Date.now() - 1000),
        validUntil: new Date(Date.now() + 3_600_000), existingObligation: true,
        rules: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`N${String(i + 1).padStart(2, '0')}`, 'PASS' as const])),
      },
    });
    const reverseDigital = () => checkerPage.evaluate(async ({ branchId, ...data }) => {
      const r = await fetch('/api/nidhi/collections', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
        body: JSON.stringify({ command: 'reverseCollection', reason: 'Synthetic bank return', ...data }),
      });
      return { status: r.status, body: await r.json() };
    }, {
      branchId: branch.id, receiptId: digitalReceipt.id, sourceRef: returnRef, businessDate: day,
      decisionId: reversalDecision.id, settlementLineId: returnLine.id,
    });
    const reversedDigital = await reverseDigital();
    assert.equal(reversedDigital.status, 200, JSON.stringify(reversedDigital.body));
    assert.equal(reversedDigital.body.data.status, 'REVERSED');
    assert.equal((await initiateMemberSandboxPayment(tenantId, member.id, paymentInput)).status, 'REVERSED');
    assert.ok((await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: returnLine.id } })).matchedJournalLineId);
    assert.equal((await reverseDigital()).status, 400);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { tenantId, appType, branchId: branch.id, reversesEventId: digitalReceipt.items[0].eventId } }), 1);

    // Verify Checker gets HTTP 200 on all 8 remaining engineering routes (/nidhi/loans redirects to /nidhi/app/lending)
    for (const cPath of ['/nidhi', '/nidhi/collections', '/nidhi/teller', '/nidhi/dividends', '/nidhi/operations', '/nidhi/policy', '/nidhi/staff', '/nidhi/activation']) {
      const cRes = await checkerPage.goto(`${origin}${cPath}`, { waitUntil: 'networkidle' });
      assert.equal(cRes?.status(), 200, `Expected HTTP 200 on ${cPath} for superadmin checker`);
    }

    // Verify /nidhi/activation onboarding & branch provisioning while production execution remains disabled
    await checkerPage.goto(`${origin}/nidhi/activation`, { waitUntil: 'networkidle' });
    const activationText = await checkerPage.textContent('main');
    assert.ok(activationText?.includes('Sandbox Demo Mode'), 'Expected sandbox mode banner');
    const branchRes = await checkerPage.evaluate(async () => {
      const r = await fetch('/api/nidhi/activation', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ command: 'createSandboxBranch', name: 'E2E Second Branch', code: 'E2EB2' }),
      });
      return { status: r.status, body: await r.json() };
    });
    assert.equal(branchRes.status, 200, JSON.stringify(branchRes.body));
    const secondBranchId = branchRes.body.data.id as string;
    const acctRes = await checkerPage.evaluate(async () => {
      const r = await fetch('/api/nidhi/activation', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ command: 'ensureOpenPeriodAndCoa' }),
      });
      return { status: r.status, body: await r.json() };
    });
    assert.equal(acctRes.status, 200, JSON.stringify(acctRes.body));

    // Commercial subscription & new customer blueprint provisioning via /api/nidhi/activation
    const subRes = await checkerPage.evaluate(async () => {
      const r = await fetch('/api/nidhi/activation', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          command: 'updateCommercialSubscription',
          plan: 'enterprise',
          status: 'active',
          premiumAccountingEnabled: true,
          maxBranches: 10,
          maxAgents: 50,
          maxActiveLoans: 10000,
          billingCycle: 'yearly',
        }),
      });
      return { status: r.status, body: await r.json() };
    });
    assert.equal(subRes.status, 200, JSON.stringify(subRes.body));
    assert.equal(subRes.body.data.plan, 'enterprise');

    const bpRes = await checkerPage.evaluate(async () => {
      const r = await fetch('/api/nidhi/activation', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          command: 'registerCustomerBlueprint',
          legalName: 'Kaveri Nidhi Limited',
          tenantSlug: 'kaveri_nidhi',
          origin: 'http://127.0.0.1:3010',
          plan: 'enterprise',
          branchName: 'Trichy HO',
          branchCode: 'TRY',
          firstAdminName: 'Kaveri Admin',
          firstAdminUsername: 'kaveri_admin',
          firstAdminEmail: 'admin@kaveri.invalid',
        }),
      });
      return { status: r.status, body: await r.json() };
    });
    assert.equal(bpRes.status, 200, JSON.stringify(bpRes.body));
    assert.match(String(bpRes.body.data.provisionCommand), /nidhi:provision-sandbox/);

    // Verify /nidhi/staff invite -> /nidhi/reset-password -> login -> role update -> forgot-password -> toggle status
    const inviteRes = await checkerPage.evaluate(
      async ({ branchId }) => {
        const r = await fetch('/api/nidhi/staff', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            command: 'inviteStaff',
            name: 'Invited E2E Staff',
            username: 'e2e_invited_staff',
            phone: '9000000888',
            email: 'invited-e2e@synthetic.local',
            role: 'agent',
            branchId,
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id },
    );
    assert.equal(inviteRes.status, 200, JSON.stringify(inviteRes.body));
    const invitedUserId = inviteRes.body.data.userId as string;
    const invitePath = inviteRes.body.data.invitePath as string;

    const invitedCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const invitedPage = await invitedCtx.newPage();
    const forgotPasswordResponse = await invitedCtx.request.get(`${origin}/nidhi/forgot-password`);
    assert.equal(forgotPasswordResponse.status(), 200);
    const rpPageRes = await gotoStable(invitedPage, `${origin}${invitePath}`);
    assert.equal(rpPageRes?.status(), 200);
    await invitedPage.waitForLoadState('load');
    await invitedPage.waitForSelector('form[data-hydrated="1"]', { timeout: 30_000 });
    await invitedPage.fill('#nidhi-rp-password', 'NidhiInvitePass#2026');
    const [resetApiRes] = await Promise.all([
      invitedPage.waitForResponse(
        (r) => r.url().includes(NIDHI_AUTH_RESET_COMMAND_PATH) && r.request().method() === 'POST',
        { timeout: 45_000 },
      ),
      invitedPage.click('button[type="submit"]'),
    ]);
    assert.equal(resetApiRes.status(), 200);
    await invitedPage.waitForSelector('.nidhi-status', { timeout: 45_000 });

    await gotoStable(invitedPage, `${origin}/nidhi/login`);
    await invitedPage.waitForLoadState('load');
    await invitedPage.waitForSelector('form[data-hydrated="1"]', { timeout: 30_000 });
    await invitedPage.fill('#nidhi-username', 'e2e_invited_staff');
    await invitedPage.fill('#nidhi-password', 'NidhiInvitePass#2026');
    await Promise.all([
      invitedPage.waitForURL(`${origin}/nidhi`, { timeout: 60_000 }),
      invitedPage.click('button[type="submit"]'),
    ]);

    // Forgot-password recovery flow via UI form + verify prior session is revoked
    const staleCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const stalePage = await staleCtx.newPage();
    await gotoStable(stalePage, `${origin}/nidhi/login`);
    await stalePage.waitForLoadState('load');
    await stalePage.waitForSelector('form[data-hydrated="1"]', { timeout: 30_000 });
    await stalePage.fill('#nidhi-username', 'e2e_invited_staff');
    await stalePage.fill('#nidhi-password', 'NidhiInvitePass#2026');
    await Promise.all([
      stalePage.waitForURL(`${origin}/nidhi`, { timeout: 60_000 }),
      stalePage.click('button[type="submit"]'),
    ]);

    await gotoStable(invitedPage, `${origin}/nidhi/forgot-password`);
    await invitedPage.waitForSelector('form[data-hydrated="1"]', { timeout: 30_000 });
    await invitedPage.fill('#nidhi-fp-identifier', 'e2e_invited_staff');
    await invitedPage.click('button[type="submit"]');
    await invitedPage.waitForSelector('.nidhi-status', { timeout: 45_000 });
    const fpNotice = await invitedPage.textContent('.nidhi-status');
    const codeMatch = fpNotice?.match(/\(([A-F0-9]{12})\)/);
    assert.ok(codeMatch, `Expected sandbox recovery code in notice: ${fpNotice}`);
    await gotoStable(invitedPage, `${origin}/nidhi/reset-password?identifier=e2e_invited_staff&code=${codeMatch[1]}`);
    await invitedPage.waitForSelector('form[data-hydrated="1"]', { timeout: 30_000 });
    await invitedPage.fill('#nidhi-rp-password', 'NidhiRecoveredPass#2026');
    await invitedPage.click('button[type="submit"]');
    await invitedPage.waitForSelector('.nidhi-status', { timeout: 45_000 });

    // Prior session must be rejected after password reset
    await gotoStable(stalePage, `${origin}/nidhi`);
    assert.ok(stalePage.url().includes('/nidhi/login'), `Expected stale session redirect to login, got ${stalePage.url()}`);
    await staleCtx.close();

    // Update role to admin, grant scoped DB maker authority, verify quoteLoan works, then revoke authority
    const roleUpdateRes = await checkerPage.evaluate(
      async ({ targetUserId, branchId }) => {
        const r = await fetch('/api/nidhi/staff', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ command: 'updateStaffRole', targetUserId, role: 'admin', branchId }),
        });
        return { status: r.status, body: await r.json() };
      },
      { targetUserId: invitedUserId, branchId: branch.id },
    );
    assert.equal(roleUpdateRes.status, 200, JSON.stringify(roleUpdateRes.body));
    assert.equal(roleUpdateRes.body.data.role, 'admin');

    const grantAuthRes = await checkerPage.evaluate(
      async ({ targetUserId, branchId }) => {
        const r = await fetch('/api/nidhi/staff', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            command: 'grantFinancialAuthority',
            targetUserId,
            authorityRole: 'maker',
            branchId,
            reason: 'Delegated branch maker for E2E verification',
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { targetUserId: invitedUserId, branchId: branch.id },
    );
    assert.equal(grantAuthRes.status, 200, JSON.stringify(grantAuthRes.body));
    const grantId = grantAuthRes.body.data.id as string;

    // Sign in with recovered password and verify DB-granted maker authority works on /api/nidhi/loans
    await gotoStable(invitedPage, `${origin}/nidhi/login`);
    await invitedPage.waitForSelector('form[data-hydrated="1"]', { timeout: 30_000 });
    await invitedPage.fill('#nidhi-username', 'e2e_invited_staff');
    await invitedPage.fill('#nidhi-password', 'NidhiRecoveredPass#2026');
    await Promise.all([
      invitedPage.waitForURL(`${origin}/nidhi`, { timeout: 60_000 }),
      invitedPage.click('button[type="submit"]'),
    ]);
    const delegatedQuoteRes = await invitedPage.evaluate(
      async ({ branchId, customerId, collateralId }) => {
        const r = await fetch('/api/nidhi/loans', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'quoteLoan',
            customerId,
            collateralClass: 'FD_LIEN',
            collateralId,
            requestedPrincipal: '50000.00',
            tenureMonths: 6,
            annualRatePct: 10.0,
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id, customerId: customer.id, collateralId: fdAccount.id },
    );
    assert.equal(delegatedQuoteRes.status, 403, JSON.stringify(delegatedQuoteRes.body));
    assert.equal(delegatedQuoteRes.body.error, 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');

    const revokeAuthRes = await checkerPage.evaluate(
      async ({ grantId }) => {
        const r = await fetch('/api/nidhi/staff', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            command: 'revokeFinancialAuthority',
            grantId,
            reason: 'E2E revocation check',
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { grantId },
    );
    assert.equal(revokeAuthRes.status, 200, JSON.stringify(revokeAuthRes.body));
    const revokedQuoteRes = await invitedPage.evaluate(
      async ({ branchId, customerId, collateralId }) => {
        const r = await fetch('/api/nidhi/loans', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': branchId },
          body: JSON.stringify({
            command: 'quoteLoan',
            customerId,
            collateralClass: 'FD_LIEN',
            collateralId,
            requestedPrincipal: '50000.00',
            tenureMonths: 6,
            annualRatePct: 10.0,
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      { branchId: branch.id, customerId: customer.id, collateralId: fdAccount.id },
    );
    assert.equal(revokedQuoteRes.status, 403);
    await invitedCtx.close();

    const statusToggleRes = await checkerPage.evaluate(
      async ({ targetUserId }) => {
        const r = await fetch('/api/nidhi/staff', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ command: 'toggleStaffStatus', targetUserId }),
        });
        return { status: r.status, body: await r.json() };
      },
      { targetUserId: invitedUserId },
    );
    assert.equal(statusToggleRes.status, 200, JSON.stringify(statusToggleRes.body));
    assert.equal(statusToggleRes.body.data.status, 'inactive');

    await checkerCtx.close();

    assert.deepEqual(pageErrors, []);
    await context.close();
    await stopEngineeringServer();

    // The customer runtime uses the same synthetic fixture but a separate origin.
    const customerPort = port + 1;
    const customerOrigin = `http://127.0.0.1:${customerPort}`;
    async function startCustomerServer() {
      const customerDistDir = mkdtempSync('.next-nidhi-customer-e2e-');
      const customerServer = spawn(process.execPath, [nextBin, 'dev', '--webpack', '-p', String(customerPort), '-H', '127.0.0.1'], {
        env: {
          ...process.env,
          NODE_ENV: 'development',
          ...browserBuildEnvironment(customerDistDir),
          NIDHI_CUSTOMER_WORKSPACE: 'local_demo',
          NIDHI_ISOLATED_TEST_MODE: '1',
          NIDHI_SANDBOX_RETURN_RECOVERY_CODE: '1',
          SMTP_HOST: '',
          NIDHI_ORIGIN: customerOrigin,
          AUTH_URL: customerOrigin,
          NEXTAUTH_URL: customerOrigin,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const stopCustomerServer = manageBrowserServer(customerServer, customerDistDir);
      let customerLogs = '';
      for (const stream of [customerServer.stdout, customerServer.stderr]) {
        stream?.on('data', (chunk) => { customerLogs = (customerLogs + chunk.toString()).slice(-3000); });
      }
      t.after(stopCustomerServer);
      customerServer.on('exit', (code, signal) => console.log('Customer test server stopped', { code, signal }));
      try {
        await waitForServer(customerOrigin + '/nidhi/login', 120_000);
      } catch (error) {
        throw new Error(String(error) + '\n' + customerLogs);
      }
      return stopCustomerServer;
    }
    let stopCustomerServer = await startCustomerServer();

    const customerContextUrl = customerOrigin + NIDHI_CUSTOMER_CONTEXT_PATH;
    assert.equal((await fetch(customerContextUrl)).status, 403);
    assert.equal((await fetch(customerContextUrl, { method: 'POST' })).status, 404);

    async function loginCustomer(username: string, authenticatorSecret?: string, password = passwordPlain) {
      const customerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const customerPage = await customerContext.newPage();
      await gotoStable(customerPage, customerOrigin + '/nidhi/login');
      await customerPage.waitForSelector('form[data-hydrated="1"]', { timeout: 90_000 });
      await customerPage.fill('#nidhi-username', username);
      await customerPage.fill('#nidhi-password', password);
      if (authenticatorSecret) {
        await customerPage.fill('#nidhi-code', generateSync({ secret: authenticatorSecret }));
      }
      await Promise.all([
        customerPage.waitForURL(customerOrigin + NIDHI_CUSTOMER_APP_PATH, { timeout: 60_000 }),
        customerPage.click('button[type="submit"]'),
      ]);
      return { customerContext, customerPage };
    }

    const makerDemo = await loginCustomer('e2e_maker');
    const workspace = await makerDemo.customerContext.request.get(customerContextUrl);
    assert.equal(workspace.status(), 200);
    assert.match(workspace.headers()['cache-control'], /no-store/);
    const workspaceData = (await workspace.json()).data;
    assert.equal(workspaceData.mode, 'local_demo');
    assert.equal(workspaceData.activeBranch.id, branch.id);
    assert.equal(workspaceData.role, 'admin');
    assert.deepEqual(workspaceData.financialAuthority, {
      reviewer: 'maker', teller: false, managementAuthority: false, branchManager: false,
      branchApprovalLimit: null, delegatedSourceApproval: false,
      designations: [], verifiedDesignations: [],
      governancePermissions: {
        'policy.view': true,
        'policy.create': true,
        'policy.edit_draft': true,
        'policy.submit': true,
        'policy.review': false,
        'policy.approve': false,
        'policy.activate': false,
        'policy.revoke': false,
        'statutory_rule.view': true,
        'statutory_rule.propose_change': true,
        'statutory_override.create': true,
        'statutory_override.submit': true,
        'statutory_override.financial_review': false,
        'statutory_override.compliance_review': false,
        'statutory_override.legal_review': false,
        'statutory_override.authority_approve': false,
        'statutory_override.checker_approve': false,
        'statutory_override.activate': false,
        'statutory_override.revoke': false,
        'operational_limits.configure': true,
        'operational_limits.approve': false,
        'closure.initiate': true,
        'closure.review': false,
        'closure.approve': false,
        'closure.execute': false,
      },
    });
    assert.deepEqual(workspaceData.capabilities, {
      viewDashboard: true,
      viewMembers: true,
      viewShares: true,
      viewDeposits: true,
      viewLending: true,
      viewCollections: true,
      viewTeller: true,
      viewFinance: true,
      viewGovernance: true,
      manageProfile: true,
      adminStaff: false,
      adminCompany: false,
    });
    assert.equal(workspaceData.productionFinancialExecution, false);
    const governanceUrl = customerOrigin + NIDHI_CUSTOMER_GOVERNANCE_API_PATH;
    const statutoryRef = 'SYNTHETIC-CUSTOMER-STATUTORY-REVIEW';
    const nextDate = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
    const reportAddress = new URL(governanceUrl);
    reportAddress.search = new URLSearchParams({ report: 'compliance', asOf: day, branchId: branch.id }).toString();
    assert.equal((await makerDemo.customerContext.request.get(reportAddress.toString())).status(), 403);
    const statutoryDraft = await makerDemo.customerContext.request.post(governanceUrl, {
      headers: { origin: customerOrigin, 'x-branch-id': branch.id },
      data: {
        command: 'proposeStatutoryInput', asOfDate: day, effectiveFrom: day, effectiveTo: nextDate,
        paidUpEquityShareCapital: '1000000.00', netOwnedFunds: '2000000.00',
        eligibleUnencumberedReserve: '200000.00', approvedReserveReferenceDate: day,
        npaGrossAmount: '0.00', npaProvisionHeld: '0.00', evidenceHash: 'd'.repeat(64),
        sourceDocumentRef: statutoryRef, caReviewerId: 'synthetic-ca',
      },
    });
    assert.equal(statutoryDraft.status(), 200);
    const statutoryId = String((await statutoryDraft.json()).data.id);
    assert.equal((await makerDemo.customerContext.request.get(customerOrigin + NIDHI_CUSTOMER_STAFF_API_PATH)).status(), 403);
    assert.equal((await makerDemo.customerContext.request.get(customerOrigin + NIDHI_CUSTOMER_COMPANY_API_PATH)).status(), 403);
    assert.equal((await makerDemo.customerContext.request.get(customerOrigin + NIDHI_CUSTOMER_PROFILE_API_PATH)).status(), 200);
    await gotoStable(makerDemo.customerPage, customerOrigin + NIDHI_CUSTOMER_STAFF_PATH);
    await makerDemo.customerPage.locator('main h1').waitFor({ state: 'visible', timeout: 30_000 });
    assert.match(await makerDemo.customerPage.locator('main').innerText(), /Superadmin role is required/i);
    await gotoStable(makerDemo.customerPage, customerOrigin + NIDHI_CUSTOMER_PROFILE_PATH);
    await makerDemo.customerPage.locator('main h1').waitFor({ state: 'visible', timeout: 30_000 });
    assert.match(await makerDemo.customerPage.locator('h1').innerText(), /Profile & Security/i);
    const makerChangePw = await makerDemo.customerContext.request.post(customerOrigin + NIDHI_CUSTOMER_PROFILE_API_PATH, {
      headers: { origin: customerOrigin, 'content-type': 'application/json' },
      data: { command: 'changePassword', currentPassword: passwordPlain, newPassword: 'MakerUpdatedPass#2026' },
    });
    assert.equal(makerChangePw.status(), 200);
    assert.equal((await makerChangePw.json()).data.changed, true);
    assert.equal((await makerDemo.customerContext.request.get(customerContextUrl)).status(), 403);
    for (const blockedBranch of ['all', 'unknown-branch', secondBranchId]) {
      const denied = await makerDemo.customerContext.request.get(customerContextUrl, { headers: { 'x-branch-id': blockedBranch } });
      assert.equal(denied.status(), 403);
    }
    for (const blockedPath of ['/nidhi', '/nidhi/operations', '/nidhi/staff', '/microlending/dashboard']) {
      assert.equal((await makerDemo.customerContext.request.get(customerOrigin + blockedPath)).status(), 404);
    }
    await makerDemo.customerContext.close();

    const { customerContext, customerPage } = await loginCustomer('e2e_checker');
    const recoveryAudit = { tenantId, entityId: 'e2e-checker-user', action: 'nidhi_password_reset_requested' };
    const previousRecoveryRequests = await prisma.auditLog.count({ where: recoveryAudit });
    const recovery = await customerContext.request.post(customerOrigin + NIDHI_AUTH_RESET_COMMAND_PATH, {
      headers: { origin: customerOrigin },
      data: { command: 'requestReset', identifier: 'e2e_checker' },
    });
    assert.equal(recovery.status(), 200);
    assert.deepEqual((await recovery.json()).data, { sent: true });
    assert.equal(await prisma.auditLog.count({ where: recoveryAudit }), previousRecoveryRequests + 1);
    const recoveryDelivery = await prisma.notificationLog.findFirst({
      where: { tenantId, appType, entityId: 'e2e-checker-user', event: 'nidhi_password_reset' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { status: true, messageBody: true },
    });
    assert.deepEqual(recoveryDelivery, { status: 'failed', messageBody: null });

    const selectedBranch = await customerContext.request.get(customerContextUrl, { headers: { 'x-branch-id': secondBranchId } });
    assert.equal(selectedBranch.status(), 200);
    assert.equal((await selectedBranch.json()).data.activeBranch.id, secondBranchId);
    await customerPage.getByLabel('Branch', { exact: true }).selectOption(secondBranchId);
    await customerPage.waitForURL((url) => url.searchParams.get('branch') === secondBranchId);
    assert.match(await customerPage.locator('.nidhi-page-header').innerText(), /E2E Second Branch/);

    const evidenceDir = process.env.NIDHI_V4_EVIDENCE_DIR;
    if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
    for (const width of [1920, 1440, 1280, 1024, 768, 390, 320]) {
      await customerPage.setViewportSize({ width, height: 900 });
      const extent = await customerPage.evaluate(() => ({
        content: document.documentElement.scrollWidth,
        viewport: document.documentElement.clientWidth,
      }));
      assert.ok(extent.content <= extent.viewport, `Unexpected horizontal overflow at ${width}px`);
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, `dashboard-${width}.png`), animations: 'disabled' });
    }
    await customerPage.getByRole('button', { name: 'Open navigation' }).click();
    assert.equal(await customerPage.getByRole('button', { name: 'Open navigation' }).getAttribute('aria-expanded'), 'true');
    if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'drawer-320.png'), animations: 'disabled' });
    await customerPage.keyboard.press('Escape');
    assert.equal(await customerPage.getByRole('button', { name: 'Open navigation' }).getAttribute('aria-expanded'), 'false');

    for (const language of ['ta', 'hi', 'te', 'kn', 'ml', 'en']) {
      await customerPage.locator('main .topbar-right select[name="lang"]').selectOption(language);
      await customerPage.waitForURL((url) => url.searchParams.get('lang') === language);
      assert.equal(await customerPage.locator('h1').textContent(), getDictionarySync(language).sidebar.dashboard);
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, `locale-${language}-320.png`), animations: 'disabled' });
    }

    // WP05-WP11 customer modules responsive & no-store API verification
    for (const apiPath of [
      NIDHI_CUSTOMER_MEMBERS_API_PATH,
      NIDHI_CUSTOMER_SHARES_API_PATH,
      NIDHI_CUSTOMER_DEPOSITS_API_PATH,
      NIDHI_CUSTOMER_LENDING_API_PATH,
      NIDHI_CUSTOMER_COLLECTIONS_API_PATH,
      NIDHI_CUSTOMER_TELLER_API_PATH,
      NIDHI_CUSTOMER_FINANCE_API_PATH,
      NIDHI_CUSTOMER_GOVERNANCE_API_PATH,
    ]) {
      const apiRes = await customerContext.request.get(customerOrigin + apiPath);
      assert.equal(apiRes.status(), 200, `Expected 200 from ${apiPath}`);
      assert.match(apiRes.headers()['cache-control'], /no-store/);
    }

    await customerPage.setViewportSize({ width: 1440, height: 900 });
    for (const [slug, routePath] of [
      ['members', NIDHI_CUSTOMER_MEMBERS_PATH],
      ['shares', NIDHI_CUSTOMER_SHARES_PATH],
      ['deposits', NIDHI_CUSTOMER_DEPOSITS_PATH],
      ['lending', NIDHI_CUSTOMER_LENDING_PATH],
      ['collections', NIDHI_CUSTOMER_COLLECTIONS_PATH],
      ['teller', NIDHI_CUSTOMER_TELLER_PATH],
      ['accounting', NIDHI_CUSTOMER_ACCOUNTING_PATH],
      ['approvals', NIDHI_CUSTOMER_APPROVALS_PATH],
      ['compliance', NIDHI_CUSTOMER_COMPLIANCE_PATH],
      ['staff', NIDHI_CUSTOMER_STAFF_PATH],
      ['company', NIDHI_CUSTOMER_COMPANY_PATH],
      ['profile', NIDHI_CUSTOMER_PROFILE_PATH],
    ] as const) {
      await gotoStable(customerPage, customerOrigin + routePath);
      await customerPage.locator('main h1').waitFor({ state: 'visible', timeout: 30_000 });
      const desktopExtent = await customerPage.evaluate(() => ({
        content: document.documentElement.scrollWidth,
        viewport: document.documentElement.clientWidth,
      }));
      assert.ok(desktopExtent.content <= desktopExtent.viewport, `Horizontal overflow on ${routePath} at 1440px`);
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, `${slug}-1440.png`), animations: 'disabled' });

      await customerPage.setViewportSize({ width: 820, height: 1024 });
      const tabletExtent = await customerPage.evaluate(() => ({
        content: document.documentElement.scrollWidth,
        viewport: document.documentElement.clientWidth,
      }));
      assert.ok(tabletExtent.content <= tabletExtent.viewport, `Horizontal overflow on ${routePath} at 820px`);
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, `${slug}-820.png`), animations: 'disabled' });

      await customerPage.setViewportSize({ width: 390, height: 844 });
      const mobileExtent = await customerPage.evaluate(() => ({
        content: document.documentElement.scrollWidth,
        viewport: document.documentElement.clientWidth,
      }));
      assert.ok(mobileExtent.content <= mobileExtent.viewport, `Horizontal overflow on ${routePath} at 390px`);
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, `${slug}-390.png`), animations: 'disabled' });
      await customerPage.setViewportSize({ width: 1440, height: 900 });
    }

    await gotoStable(customerPage, customerOrigin + NIDHI_CUSTOMER_COMPLIANCE_PATH + '?branch=' + encodeURIComponent(branch.id));
    await customerPage.locator('#tab-governanceOps').click();
    await customerPage.getByRole('heading', { name: 'Regulatory Rule Catalogue & Filing Calendar' }).waitFor({ state: 'visible' });
    await customerPage.getByRole('button', { name: 'Load filing calendar' }).click();
    await customerPage.getByText('NDH-1').waitFor({ state: 'visible' });
    await customerPage.getByRole('button', { name: 'Search audit' }).click();
    await customerPage.getByRole('button', { name: 'Export audit bundle' }).click();
    await customerPage.getByText(/SHA-256: [a-f0-9]{64}/).waitFor({ state: 'visible' });
    if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'wp26-governance-audit-ops.png'), animations: 'disabled' });

    // WP27: Compliance UX, Policy & Decision Drawers, Rejection, Exports & Multi-Role Tab Coverage
    await gotoStable(customerPage, customerOrigin + NIDHI_CUSTOMER_COMPLIANCE_PATH + '?branch=' + encodeURIComponent(branch.id) + '&lang=en');
    assert.equal(await customerPage.locator('main h1').count(), 1, 'WP27: single h1 on compliance page');
    for (const tabId of ['#tab-overview', '#tab-policies', '#tab-evidence', '#tab-statutory', '#tab-reports', '#tab-governanceOps']) {
      await customerPage.locator(tabId).click();
    }
    await customerPage.locator('#tab-policies').click();
    const approvedPolicyRow = customerPage.getByRole('row').filter({ hasText: 'Nidhi' }).first();
    await approvedPolicyRow.getByRole('button', { name: getDictionarySync('en').nidhi.policyInspectBtn }).click();
    const policyDrawer = customerPage.getByRole('dialog');
    await policyDrawer.waitFor({ state: 'visible' });
    await policyDrawer.getByText('N01', { exact: true }).waitFor({ state: 'visible' });
    await policyDrawer.getByText(getDictionarySync('en').nidhi.policyApprovalHistoryTitle).waitFor({ state: 'visible' });
    if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'wp27-policy-details-drawer.png'), animations: 'disabled' });
    await policyDrawer.getByRole('button', { name: getDictionarySync('en').nidhi.customerCloseBtn }).click();

    const decisionInspectBtn = customerPage.locator('section[aria-labelledby="customer-policy-decisions-title"]')
      .getByRole('button', { name: getDictionarySync('en').nidhi.policyInspectBtn }).first();
    if (await decisionInspectBtn.count() > 0) {
      await decisionInspectBtn.click();
      const decisionDrawer = customerPage.getByRole('dialog');
      await decisionDrawer.waitFor({ state: 'visible' });
      await decisionDrawer.getByText(getDictionarySync('en').nidhi.policyRuleOutcomesTitle).waitFor({ state: 'visible' });
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'wp27-decision-details-drawer.png'), animations: 'disabled' });
      await decisionDrawer.getByRole('button', { name: getDictionarySync('en').nidhi.customerCloseBtn }).click();
    }

    // Authorized CSV exports for checker
    const pvExportRes = await customerContext.request.get(`${governanceUrl}?report=POLICY_VERSIONS_REGISTER&asOf=${day}&branchId=${encodeURIComponent(branch.id)}`);
    assert.equal(pvExportRes.status(), 200);
    assert.match(await pvExportRes.text(), /versionCode/);
    const pdExportRes = await customerContext.request.get(`${governanceUrl}?report=POLICY_DECISIONS_REGISTER&asOf=${day}&branchId=${encodeURIComponent(branch.id)}`);
    assert.equal(pdExportRes.status(), 200);
    assert.match(await pdExportRes.text(), /decisionRef/);

    // Propose & reject a pending policy version (maker proposes, checker reviews & rejects with recorded reason)
    const { customerContext: makerContext } = await loginCustomer('e2e_maker', undefined, 'MakerUpdatedPass#2026');
    const wp27RejectCode = `WP27-REJ-${Date.now()}`;
    const pendingPolicyInput = {
      command: 'proposePolicyVersion',
      versionCode: wp27RejectCode,
      legalEntityRef: 'e2e-nidhi-entity',
      legalRegime: 'NIDHI_RULES_2014',
      evidenceHash: 'e'.repeat(64),
      appliesFrom: '2029-01-01',
      appliesUntil: '2029-12-31',
    };
    const incompletePolicy = await makerContext.request.post(governanceUrl, {
      headers: { origin: customerOrigin, 'x-branch-id': branch.id },
      data: { ...pendingPolicyInput, sourceRegister: [{ ruleId: 'N01', url: 'https://www.indiacode.nic.in/handle/123456789/2114', section: 'Section 406 Companies Act' }] },
    });
    assert.equal(incompletePolicy.status(), 400);
    assert.equal((await incompletePolicy.json()).error, 'NIDHI_POLICY_INCOMPLETE_FAMILIES');
    // Use the server's complete pending source catalogue for the independent rejection workflow.
    const proposeRejRes = await makerContext.request.post(governanceUrl, {
      headers: { origin: customerOrigin, 'x-branch-id': branch.id },
      data: pendingPolicyInput,
    });
    assert.equal(proposeRejRes.status(), 200, await proposeRejRes.text());
    await customerPage.reload({ waitUntil: 'networkidle' });
    await customerPage.locator('#tab-policies').click();
    const pendingRow = customerPage.getByRole('row').filter({ hasText: wp27RejectCode });
    await pendingRow.getByRole('button', { name: getDictionarySync('en').nidhi.policyInspectBtn }).click();
    const pendingDrawer = customerPage.getByRole('dialog');
    await pendingDrawer.waitFor({ state: 'visible' });
    const approvePolicyBtn = pendingDrawer.getByRole('button', { name: getDictionarySync('en').nidhi.customerApprovePolicyVersionBtn });
    assert.equal(await approvePolicyBtn.isDisabled(), true, 'Approve button must stay disabled until review checkbox is ticked');
    await pendingDrawer.getByPlaceholder(getDictionarySync('en').nidhi.policyRejectReasonLabel).fill('Missing updated Rule 14 reserve annexure.');
    const [rejRes] = await Promise.all([
      customerPage.waitForResponse((res) => res.url() === governanceUrl && res.request().method() === 'POST'),
      pendingDrawer.getByRole('button', { name: getDictionarySync('en').nidhi.policyRejectBtn }).click(),
    ]);
    assert.equal(rejRes.status(), 200);
    await pendingDrawer.getByRole('button', { name: getDictionarySync('en').nidhi.customerCloseBtn }).click();
    // Unauthorized: maker cannot reject or approve policy version
    const unauthReject = await makerContext.request.post(governanceUrl, {
      headers: { origin: customerOrigin, 'x-branch-id': branch.id },
      data: { command: 'rejectPolicyVersion', versionId: (await proposeRejRes.json()).data.id, reason: 'Maker unauthorized reject attempt' },
    });
    assert.equal(unauthReject.status(), 403);
    await makerContext.close();

    await gotoStable(customerPage, customerOrigin + NIDHI_CUSTOMER_LENDING_PATH + '?branch=' + encodeURIComponent(branch.id));
    await customerPage.getByRole('heading', { name: 'Loan Rescheduling & Schedule History' }).waitFor({ state: 'visible' });

    await gotoStable(customerPage, customerOrigin + NIDHI_CUSTOMER_COMPLIANCE_PATH + '?branch=' + encodeURIComponent(branch.id));
    const statutoryTab = customerPage.locator('#tab-statutory');
    // A dev-server restart between SSR and hydration can leave SectionTabs disabled.
    // Recover only the read, before clicking or submitting any approval.
    try {
      await customerPage.locator('#tab-statutory:enabled').waitFor({ timeout: 30_000 });
    } catch (error) {
      if (!(await statutoryTab.isDisabled())) throw error;
      await waitForServer(customerOrigin + '/nidhi/login');
      await gotoStable(customerPage, customerPage.url());
    }
    await statutoryTab.click({ timeout: 90_000 });
    const statutoryRow = customerPage.getByRole('row').filter({ hasText: statutoryRef });
    await statutoryRow.getByText(getDictionarySync('en').nidhi.customerReviewEvidence).click();
    const [approval] = await Promise.all([
      customerPage.waitForResponse((response) => response.url() === governanceUrl && response.request().method() === 'POST'),
      statutoryRow.getByRole('button', { name: getDictionarySync('en').nidhi.customerApproveInputBtn }).click(),
    ]);
    assert.equal(approval.status(), 200);
    assert.equal(await prisma.nidhiStatutoryInput.count({
      where: { id: statutoryId, tenantId, appType, checkerId: 'e2e-checker-user', approvedAt: { not: null } },
    }), 1);
    const report = await customerContext.request.get(reportAddress.toString());
    assert.equal(report.status(), 200);
    assert.match(report.headers()['content-type'], /text\/csv/);
    const reportText = await report.text();
    assert.ok(reportText.includes(`"asOfDate","${day}"`));
    assert.ok(reportText.includes('"executionAllowed","false"'));
    reportAddress.searchParams.set('asOf', '9999-12-31');
    assert.equal((await customerContext.request.get(reportAddress.toString())).status(), 400);

    const financeUrl = customerOrigin + NIDHI_CUSTOMER_FINANCE_API_PATH;
    const tallyExport = await customerContext.request.post(financeUrl, {
      headers: { origin: customerOrigin, 'x-branch-id': branch.id },
      data: { command: 'exportTallyManifest', manifest: { from: day, to: day } },
    });
    assert.equal(tallyExport.status(), 200);
    const tally = (await tallyExport.json()).data;
    assert.ok(tally.voucherCount > 0, 'The existing synthetic ledger should yield Tally vouchers');
    const artifact = new URL(financeUrl);
    artifact.search = new URLSearchParams({ artifact: 'tally', id: tally.manifestId, branchId: branch.id }).toString();
    const download = await customerContext.request.get(artifact.toString());
    assert.equal(download.status(), 200);
    assert.equal(download.headers()['content-type'], 'application/xml; charset=utf-8');
    assert.match(download.headers()['cache-control'], /no-store/);
    assert.equal(createHash('sha256').update(await download.body()).digest('hex'), tally.fileHash);
    artifact.searchParams.set('branchId', secondBranchId);
    assert.equal((await customerContext.request.get(artifact.toString())).status(), 404);
    await gotoStable(customerPage, customerOrigin + NIDHI_CUSTOMER_ACCOUNTING_PATH + '?branch=' + encodeURIComponent(branch.id));
    await customerPage.locator('#tab-tally').click();
    const [tallyDownload] = await Promise.all([
      customerPage.waitForEvent('download'),
      customerPage.getByRole('link', { name: getDictionarySync('en').nidhi.customerDownloadTallyFile }).first().click(),
    ]);
    const expectedTallyFilename = buildNidhiReportFilename({
      reportKey: 'tally-vouchers',
      entityRef: String(tally.manifestId).slice(-8),
      branchCode: branch.code ?? branch.name,
      asOf: formatBusinessDate(new Date()),
      ext: 'xml',
    });
    assert.equal(download.headers()['content-disposition'], `attachment; filename="${expectedTallyFilename}"`);
    assert.equal(tallyDownload.suggestedFilename(), expectedTallyFilename);

    const wp05Username = 'wp05_customer_staff';
    const syntheticInbox = `wp05-${randomUUID().slice(0, 8)}@synthetic.test`;
    await prisma.user.deleteMany({ where: { tenantId, username: wp05Username } });
    await gotoStable(customerPage, customerOrigin + NIDHI_CUSTOMER_STAFF_PATH);
    await customerPage.getByRole('button', { name: getDictionarySync('en').nidhi.inviteStaffBtn }).click();
    const inviteForm = customerPage.locator('form[data-hydrated="1"]').filter({ has: customerPage.locator('input[name="email"]') });
    await inviteForm.locator('input[name="name"]').fill('WP05 Customer Staff');
    await inviteForm.locator('input[name="username"]').fill(wp05Username);
    await inviteForm.locator('input[name="phone"]').fill('9000000899');
    await inviteForm.locator('input[name="email"]').fill(syntheticInbox);
    const [customerInvite] = await Promise.all([
      customerPage.waitForResponse((res) => res.url() === customerOrigin + NIDHI_CUSTOMER_STAFF_API_PATH &&
        res.request().method() === 'POST'),
      inviteForm.locator('button[type="submit"]').click(),
    ]);
    assert.equal(customerInvite.status(), 200);
    const customerInviteJson = (await customerInvite.json()).data as Record<string, unknown>;
    const mailpitHttpPort = Number(process.env.NIDHI_TEST_MAILPIT_HTTP_PORT);
    const captureInvitations = Number.isInteger(mailpitHttpPort) && mailpitHttpPort > 0;
    assert.equal(customerInviteJson.inviteSent, captureInvitations);
    assert.equal('inviteCode' in customerInviteJson, false, 'Customer API must not expose inviteCode');
    assert.equal('invitePath' in customerInviteJson, false, 'Customer API must not expose invitePath');
    const wp05UserId = String(customerInviteJson.userId);
    if (captureInvitations) {
      const mailboxOrigin = `http://127.0.0.1:${mailpitHttpPort}`;
      const mailboxSearch = new URL('/api/v1/search', mailboxOrigin);
      mailboxSearch.searchParams.set('query', `to:${syntheticInbox}`);
      const matches = await (await fetch(mailboxSearch)).json() as { messages: Array<{ ID: string }> };
      assert.equal(matches.messages.length, 1);
      const messageUrl = new URL(`/api/v1/message/${encodeURIComponent(matches.messages[0].ID)}`, mailboxOrigin);
      const mail = await (await fetch(messageUrl)).json() as { HTML: string };
      const code = mail.HTML.match(/<strong>([A-F0-9]{12})<\/strong>/)?.[1];
      assert.ok(code, 'The isolated inbox must contain the synthetic invitation code');
      const invitee = await browser.newPage();
      try {
        await gotoStable(invitee, `${customerOrigin}/nidhi/reset-password?identifier=${wp05Username}`);
        await invitee.waitForSelector('form[data-hydrated="1"]');
        await invitee.locator('#nidhi-rp-code').fill(code);
        await invitee.locator('#nidhi-rp-password').fill(passwordPlain);
        await invitee.locator('button[type="submit"]').click();
        await invitee.locator('.nidhi-status').waitFor();
      } finally {
        await invitee.close();
      }
    }

    const selfGrant = await customerContext.request.post(customerOrigin + NIDHI_CUSTOMER_STAFF_API_PATH, {
      headers: { origin: customerOrigin, 'content-type': 'application/json' },
      data: {
        command: 'grantFinancialAuthority',
        targetUserId: 'e2e-checker-user',
        authorityRole: 'maker',
        branchId: branch.id,
        reason: 'Self grant must fail',
      },
    });
    assert.equal(selfGrant.status(), 400);
    assert.equal((await selfGrant.json()).error, 'NIDHI_SELF_GRANT_FORBIDDEN');

    const lastSuperadminDeactivate = await customerContext.request.post(customerOrigin + NIDHI_CUSTOMER_STAFF_API_PATH, {
      headers: { origin: customerOrigin, 'content-type': 'application/json' },
      data: { command: 'toggleStaffStatus', targetUserId: 'e2e-checker-user' },
    });
    assert.equal(lastSuperadminDeactivate.status(), 400);

    const wp05Grant = await customerContext.request.post(customerOrigin + NIDHI_CUSTOMER_STAFF_API_PATH, {
      headers: { origin: customerOrigin, 'content-type': 'application/json' },
      data: {
        command: 'grantFinancialAuthority',
        targetUserId: wp05UserId,
        authorityRole: 'maker',
        branchId: branch.id,
        reason: 'WP05 customer portal verification',
      },
    });
    assert.equal(wp05Grant.status(), 200);
    const wp05GrantId = String((await wp05Grant.json()).data.id);

    const handoverTask = await prisma.accountingApproval.create({
      data: {
        tenantId, appType, branchId: branch.id, entityType: 'nidhi_manual_voucher',
        entityId: activeLoan.id, amount: '100.00', approverRole: 'nidhi_policy_checker', requestedById: 'e2e-maker-user',
      },
    });
    await gotoStable(customerPage, customerOrigin + NIDHI_CUSTOMER_STAFF_PATH);
    const staffCopy = getDictionarySync('en').nidhi;
    await customerPage.getByRole('row').filter({ hasText: '@e2e_maker' })
      .getByRole('button', { name: staffCopy.uiDetails }).click();
    const handoverForm = customerPage.locator('form').filter({ has: customerPage.locator('[name="assigneeId"]') });
    await handoverForm.locator('[name="assigneeId"]').selectOption(wp05UserId);
    await handoverForm.locator('[name="handoverReason"]').fill('Staff handover browser check');
    const [handoverResponse] = await Promise.all([
      customerPage.waitForResponse((res) => res.url() === customerOrigin + NIDHI_CUSTOMER_STAFF_API_PATH &&
        res.request().method() === 'POST'),
      handoverForm.getByRole('button', { name: staffCopy.customerTaskHandover }).click(),
    ]);
    assert.equal(handoverResponse.status(), 200, await handoverResponse.text());
    const assignedTask = await prisma.accountingApproval.findUniqueOrThrow({ where: { id: handoverTask.id } });
    assert.equal(assignedTask.requestedById, 'e2e-maker-user');
    assert.equal(assignedTask.nidhiAssigneeId, wp05UserId);
    assert.equal(assignedTask.status, 'pending');
    const handoverResult = (await handoverResponse.json()).data;
    await customerPage.getByText(staffCopy.customerTaskHandoverSaved
      .replace('{reviews}', String(handoverResult.reviewRequestsReassigned))
      .replace('{accounting}', String(handoverResult.accountingReassigned))).waitFor();
    if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'wp25-staff-handover.png'), animations: 'disabled' });

    const wp05RevokeGrant = await customerContext.request.post(customerOrigin + NIDHI_CUSTOMER_STAFF_API_PATH, {
      headers: { origin: customerOrigin, 'content-type': 'application/json' },
      data: { command: 'revokeFinancialAuthority', grantId: wp05GrantId, reason: 'WP05 cleanup' },
    });
    assert.equal(wp05RevokeGrant.status(), 200);

    const wp05Suspend = await customerContext.request.post(customerOrigin + NIDHI_CUSTOMER_STAFF_API_PATH, {
      headers: { origin: customerOrigin, 'content-type': 'application/json' },
      data: { command: 'toggleStaffStatus', targetUserId: wp05UserId },
    });
    assert.equal(wp05Suspend.status(), 200);
    assert.equal((await wp05Suspend.json()).data.status, 'inactive');

    const companyUpdate = await customerContext.request.post(customerOrigin + NIDHI_CUSTOMER_COMPANY_API_PATH, {
      headers: { origin: customerOrigin, 'content-type': 'application/json' },
      data: {
        command: 'updateCompanyProfile',
        legalName: 'Nidhi Browser E2E Nidhi Limited',
        registrationNumber: 'U65990TN2026PLC000101',
        address: '100 Anna Salai, Chennai',
        supportEmail: 'care@nidhi-synthetic.local',
        supportPhone: '04422223333',
        timezone: 'Asia/Kolkata',
        fiscalYearStartMonth: 4,
      },
    });
    assert.equal(companyUpdate.status(), 200);
    const companyGet = await customerContext.request.get(customerOrigin + NIDHI_CUSTOMER_COMPANY_API_PATH);
    assert.equal(companyGet.status(), 200);
    const companyGetData = (await companyGet.json()).data;
    assert.equal(companyGetData.profile.legalName, 'Nidhi Browser E2E Nidhi Limited');
    assert.equal(companyGetData.productionFinancialExecution, false);

    // -----------------------------------------------------------------------
    // V4 Customer Product end-to-end Maker -> PolicyDecision -> Checker flows
    // -----------------------------------------------------------------------
    // Release the accumulated webpack route cache between completed journeys.
    // Keep the same origin, signing secret, browser cookies and migrated database.
    async function restartBetweenJourneys() {
      await customerPage.goto('about:blank');
      await stopCustomerServer();
      stopCustomerServer = await startCustomerServer();
    }
    await restartBetweenJourneys();
    const wfSuffix = String(Date.now());
    const postCustomer = async (
      ctx: import('@playwright/test').BrowserContext,
      apiPath: string,
      data: Record<string, unknown>,
      branchId = branch.id,
    ) => {
      const headers = { origin: customerOrigin, 'content-type': 'application/json', 'x-branch-id': branchId };
      let res;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          res = await ctx.request.post(customerOrigin + apiPath, {
            headers: attempt === 0 ? headers : { ...headers, connection: 'close' },
            data,
            timeout: 60_000,
          });
          break;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (attempt === 2 || !/socket hang up|ECONNRESET/i.test(msg)) throw err;
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        }
      }
      if (!res) throw new Error(`postCustomer failed without response for ${apiPath}`);
      return { status: res.status(), body: await res.json().catch(() => ({})) };
    };
    const recordDecision = async (
      makerCtx: import('@playwright/test').BrowserContext,
      target: Record<string, unknown>,
      _existingObligation = true,
    ) => {
      const ruleOutcomes = Object.fromEntries(CUSTOMER_POLICY_TARGET_RULES[target.kind as CustomerDecisionTargetKind].rules
        .map((rule) => [rule, 'PASS']));
      const evidenceRef = `e2e-v4-evidence-${wfSuffix}`;
      const proposal = await postCustomer(makerCtx, NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
        command: 'submitPolicyEvidence', target, ruleOutcomes, evidenceRef,
        evidenceHash: createHash('sha256').update(JSON.stringify(target)).digest('hex'),
        reason: 'Synthetic policy evidence for the scoped browser fixture.',
      });
      assert.equal(proposal.status, 200, JSON.stringify(proposal.body));
      const evidenceId = proposal.body.data.id;
      const verification = await postCustomer(customerContext, NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
        command: 'verifyPolicyEvidence', evidenceId, review: 'VERIFIED',
        notes: 'Reviewed the synthetic fixture record and exact transaction.',
      });
      assert.equal(verification.status, 200, JSON.stringify(verification.body));
      const decRes = await postCustomer(makerCtx, NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
        command: 'recordPolicyDecision',
        evidenceId, target,
      });
      assert.equal(decRes.status, 200, `recordPolicyDecision failed for ${JSON.stringify(target)}: ${JSON.stringify(decRes.body)}`);
      assert.equal(decRes.body.data?.evaluationStatus, 'ALLOW', JSON.stringify(decRes.body));
      assert.ok(typeof decRes.body.data?.id === 'string' && decRes.body.data.id.length > 0, JSON.stringify(decRes.body));
      return decRes.body.data.id;
    };

    const makerWf = await loginCustomer('e2e_maker', undefined, 'MakerUpdatedPass#2026');
    try {
      // 1) Governance Maker policy decision guard + compliance/catalogue CSV exports
      const checkerPolicyDenied = await postCustomer(customerContext, NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
        command: 'recordPolicyDecision',
        evidenceId: 'e2e-deny',
        target: { kind: 'admitMember', memberId: member.id },
      });
      assert.equal(checkerPolicyDenied.status, 403);
      const forgedEvidence = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
        command: 'recordPolicyDecision', evidenceId: 'verified-evidence-01',
        target: { kind: 'admitMember', memberId: member.id },
      });
      assert.equal(forgedEvidence.body.error, 'NIDHI_CUSTOMER_EVIDENCE_REQUIRED');

      const makerNdh3Url = new URL(governanceUrl);
      makerNdh3Url.search = new URLSearchParams({ report: 'NDH_3_HALF_YEARLY_WORKPAPER', asOf: day, branchId: branch.id }).toString();
      assert.equal((await makerWf.customerContext.request.get(makerNdh3Url.toString())).status(), 403);
      for (const code of ['NPA_AND_PROVISIONING', 'DIVIDEND_REGISTER']) {
        makerNdh3Url.searchParams.set('report', code);
        assert.equal((await makerWf.customerContext.request.get(makerNdh3Url.toString())).status(), 403);
      }
      const pastRegister = new URL(governanceUrl);
      const dayBefore = new Date(date);
      dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
      pastRegister.search = new URLSearchParams({
        report: 'MEMBER_REGISTER', asOf: dayBefore.toISOString().slice(0, 10), branchId: branch.id,
      }).toString();
      assert.equal((await customerContext.request.get(pastRegister.toString())).status(), 409);

      for (const reportCode of ['MEMBER_REGISTER', 'NDH_3_HALF_YEARLY_WORKPAPER'] as const) {
        const repUrl = new URL(governanceUrl);
        repUrl.search = new URLSearchParams({ report: reportCode, asOf: day, branchId: branch.id }).toString();
        const repRes = await customerContext.request.get(repUrl.toString());
        assert.equal(repRes.status(), 200, `${reportCode} download failed`);
        assert.match(repRes.headers()['content-type'], /text\/csv/);
        const repText = await repRes.text();
        assert.ok(repText.length > 20, `${reportCode} CSV unexpectedly empty`);
      }

      // 2) Membership, Nominees, Share Terms, Share Allotment, Certificate & Transfer
      const formulaLikeName = ' \t=1+1, "Synthetic member"';
      const cust2 = await prisma.customer.upsert({
        where: { id: 'e2e-cust-02' },
        update: {
          tenantId,
          appType,
          branchId: branch.id,
          status: 'active',
          name: formulaLikeName,
          deletedAt: null,
          pan: 'ABCDE1234F',
          kycStatus: 'verified',
          kycVerifiedAt: new Date(),
          kycVerifiedById: 'e2e-checker-user',
        },
        create: {
          id: 'e2e-cust-02',
          tenantId,
          appType,
          branchId: branch.id,
          customerCode: `E2E-C2-${wfSuffix.slice(-6)}`,
          name: formulaLikeName,
          phone: '9000000022',
          pan: 'ABCDE1234F',
          kycStatus: 'verified',
          kycVerifiedAt: new Date(),
          kycVerifiedById: 'e2e-checker-user',
          status: 'active',
        },
      });
      const existingShareTerms = await prisma.nidhiShareTerms.findFirst({
        where: {
          tenantId,
          appType,
          branchId: branch.id,
          policyVersionId: policyVer.id,
        },
        orderBy: { revisionNumber: 'desc' },
      });
      if (!existingShareTerms) {
        const proposeShareRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_SHARES_API_PATH, {
          command: 'proposeShareTerms',
          policyVersionId: policyVer.id,
          nominalValue: '10.00',
          minimumFdShares: 10,
          minimumRdShares: 5,
          minimumAge: 18,
          evidenceHash: 'a'.repeat(64),
        });
        assert.equal(proposeShareRes.status, 200, JSON.stringify(proposeShareRes.body));
        const termsId = String(proposeShareRes.body.data.id);
        const shareTermsDecId = await recordDecision(
          makerWf.customerContext,
          { kind: 'approveShareTerms', termsId },
          false,
        );
        const approveShareRes = await postCustomer(customerContext, NIDHI_CUSTOMER_SHARES_API_PATH, {
          command: 'approveShareTerms',
          termsId,
          decisionId: shareTermsDecId,
        });
        assert.equal(approveShareRes.status, 200, JSON.stringify(approveShareRes.body));
      }

      const member2Num = `e2em2-${wfSuffix.slice(-6)}`;
      const memberPageUrl = `${customerOrigin}${NIDHI_CUSTOMER_MEMBERS_PATH}?branch=${encodeURIComponent(branch.id)}&lang=en`;
      const makerPage = makerWf.customerPage;
      const labels = getDictionarySync('en').nidhi;
      await gotoStable(makerPage, memberPageUrl);
      await makerPage.getByRole('button', { name: labels.customerNewMemberTitle }).click();
      const applicationForm = makerPage.locator('section[aria-labelledby="customer-new-member-title"] form');
      await makerPage.locator('select[name="customerId"]').or(applicationForm.locator('select[name="customerId"]')).first().selectOption(cust2.id);
      await applicationForm.locator('input[name="memberNumber"]').fill(member2Num);
      await applicationForm.locator('input[name="dateOfBirth"]').fill('1991-05-10');
      const [applicationResponse] = await Promise.all([
        makerPage.waitForResponse((res) => res.url().endsWith(NIDHI_CUSTOMER_MEMBERS_API_PATH) && res.request().method() === 'POST'),
        applicationForm.getByRole('button', { name: labels.customerSubmitMemberBtn }).click(),
      ]);
      assert.equal(applicationResponse.status(), 200, await applicationResponse.text());
      const m2Id = String((await applicationResponse.json()).data.id);

      const makerPendingRow = makerPage.getByRole('row').filter({ hasText: member2Num });
      const [admissionPreview] = await Promise.all([
        makerPage.waitForResponse(res => res.url().endsWith(NIDHI_CUSTOMER_WORKFLOWS_API_PATH)
          && res.request().method() === 'POST' && res.request().postDataJSON().command === 'previewWorkflow'
          && res.request().postDataJSON().target.memberId === m2Id),
        makerPendingRow.getByRole('button', { name: labels.wp28SubmitForReviewBtn }).click(),
      ]);
      assert.equal(admissionPreview.status(), 200, await admissionPreview.text());
      const admitDrawer = makerPage.getByRole('dialog');
      await admitDrawer.waitFor();
      await admitDrawer.getByText(labels.wp28CheckPassed).first().waitFor();
      const [wfSubmitResponse] = await Promise.all([
        makerPage.waitForResponse((res) => res.url().includes('/api/nidhi/customer/workflows') && res.request().method() === 'POST'),
        admitDrawer.getByRole('button', { name: labels.wp28SubmitForReviewBtn, exact: true }).click(),
      ]);
      assert.equal(wfSubmitResponse.status(), 200, await wfSubmitResponse.text());
      await makerPage.keyboard.press('Escape');

      await gotoStable(customerPage, `${customerOrigin}${NIDHI_CUSTOMER_APPROVALS_PATH}?branch=${encodeURIComponent(branch.id)}&lang=en`);
      const wfRow = customerPage.getByRole('row').filter({ hasText: member2Num });
      await wfRow.getByRole('button', { name: labels.policyInspectBtn }).click();
      const checkerDrawer = customerPage.getByRole('dialog');
      await checkerDrawer.waitFor();
      await checkerDrawer.locator('textarea').fill('Verified member KYC eligibility and approved via unified workflow.');
      const [wfApproveResponse] = await Promise.all([
        customerPage.waitForResponse((res) => res.url().includes('/api/nidhi/customer/workflows') && res.request().method() === 'POST'),
        checkerDrawer.getByRole('button', { name: labels.wp28ApproveAndVerifyBtn, exact: true }).click(),
      ]);
      assert.equal(wfApproveResponse.status(), 200, await wfApproveResponse.text());
      const wfApprovedData = (await wfApproveResponse.json()).data;
      assert.equal(wfApprovedData.stage, 'AUTHORIZED');

      await gotoStable(customerPage, memberPageUrl);
      const memberRow = customerPage.getByRole('row').filter({ hasText: member2Num });
      await memberRow.getByRole('button', { name: labels.approveButton, exact: true }).click();
      await memberRow.getByText(labels.policyApproved, { exact: true }).waitFor();
      assert.equal((await prisma.nidhiMemberProfile.findUniqueOrThrow({ where: { id: m2Id } })).membershipStatus, 'approved');
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'b03-member-approved.png'), animations: 'disabled' });
      const memberCsvUrl = new URL(governanceUrl);
      memberCsvUrl.search = new URLSearchParams({ report: 'MEMBER_REGISTER', asOf: day, branchId: branch.id }).toString();
      const memberCsv = await customerContext.request.get(memberCsvUrl.toString());
      assert.equal(memberCsv.status(), 200);
      const exportedMember = await memberCsv.text();
      assert.ok(exportedMember.includes(`"'${formulaLikeName.replaceAll('"', '""')}"`));
      assert.ok(!exportedMember.includes('9000000022'));

      const statementAccount = await prisma.bankAccount.create({
        data: {
          tenantId, appType, branchId: branch.id, name: 'Synthetic import account', bankName: 'Synthetic Bank',
          accountNo: '888800009930', ledgerAccountId: bankCoa.id, openingBalance: '100.00', openingAsOf: date,
        }
      });
      const accountingUrl = `${customerOrigin}${NIDHI_CUSTOMER_ACCOUNTING_PATH}?branch=${encodeURIComponent(branch.id)}&lang=en&tab=bank`;
      await gotoStable(makerPage, accountingUrl);
      await makerPage.locator('#tab-bank[aria-selected="true"]:enabled').waitFor();
      const importPanel = makerPage.locator('section[aria-labelledby="customer-bank-statement-import"]');
      const statementRef = `import-proof-${wfSuffix}`;
      const openingInput = importPanel.locator('input[name="openingBalance"]');
      const closingInput = importPanel.locator('input[name="closingBalance"]');
      const eventCountBeforeImport = await prisma.nidhiFinancialEvent.count({ where: { tenantId, appType, branchId: branch.id } });
      await importPanel.locator('select[name="bankAccountId"]').selectOption(statementAccount.id);
      await importPanel.locator('input[name="statementFile"]').setInputFiles({
        name: 'synthetic-fixture.csv', mimeType: 'text/csv',
        buffer: Buffer.from(`date,reference,debit,credit\r\n${day},${statementRef},25.00,0.00\r\n`),
      });
      await importPanel.locator('input[name="from"]').fill(day);
      await importPanel.locator('input[name="to"]').fill(day);
      await openingInput.fill('100.00');
      await closingInput.fill('75.00');
      await importPanel.getByRole('button', { name: labels.customerStatementValidate }).click();
      await importPanel.getByRole('row').filter({ hasText: statementRef }).waitFor();
      await importPanel.getByRole('button', { name: labels.customerEvidenceSubmit }).click();
      await importPanel.locator('summary').filter({ hasText: 'Synthetic import account' }).filter({ hasText: labels.customerReviewPending }).waitFor();
      const staged = await prisma.bankStatement.findFirstOrThrow({
        where: { bankAccountId: statementAccount.id }, include: { lines: true },
      });
      assert.equal(staged.status, 'staged');
      assert.equal(staged.lines[0].status, 'staged');
      const makerConfirm = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_FINANCE_API_PATH, {
        command: 'confirmSyntheticStatement', statementId: staged.id, expectedHash: staged.fileHash,
      });
      assert.equal(makerConfirm.status, 403);
      await gotoStable(customerPage, accountingUrl);
      await customerPage.locator('#tab-bank[aria-selected="true"]:enabled').waitFor();
      const checkerStatement = customerPage.locator('section[aria-labelledby="customer-bank-statement-import"] details')
        .filter({ hasText: 'Synthetic import account' });
      await checkerStatement.locator('summary').click();
      await checkerStatement.getByRole('button', { name: labels.customerStatementConfirm }).click();
      await checkerStatement.locator('summary').filter({ hasText: labels.customerStatementImported }).waitFor();
      const importedLine = await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: staged.lines[0].id } });
      assert.equal(importedLine.status, 'unmatched');
      assert.equal(importedLine.matchedJournalLineId, null);
      assert.equal(importedLine.debit.toFixed(2), '25.00');
      assert.equal(await prisma.nidhiFinancialEvent.count({ where: { tenantId, appType, branchId: branch.id } }), eventCountBeforeImport);
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'b13-statement-imported.png'), animations: 'disabled' });

      const nomRevision = `rev-${wfSuffix.slice(-6)}`;
      const proofBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNJwAAAAASUVORK5CYII=', 'base64');
      await gotoStable(makerWf.customerPage, memberPageUrl);
      await makerWf.customerPage.locator('#tab-nominees').click();
      const nomineeForm = makerWf.customerPage.locator('form').filter({ has: makerWf.customerPage.locator('[name="nomineeProof"]') });
      await nomineeForm.locator('[name="memberProfileId"]').selectOption(m2Id);
      await nomineeForm.locator('[name="revision"]').fill(nomRevision);
      await nomineeForm.locator('[name="effectiveFrom"]').fill(day);
      await nomineeForm.locator('[name="nomineeRef"]').fill('e2e-nom-1');
      await nomineeForm.locator('[name="relationship"]').fill('spouse');
      await nomineeForm.locator('[name="sharePct"]').fill('100.00');
      await nomineeForm.locator('[name="nomineeProof"]').setInputFiles({
        name: 'synthetic-nominee-proof.png', mimeType: 'image/png', buffer: proofBytes,
      });
      if (evidenceDir) await makerWf.customerPage.screenshot({ path: join(evidenceDir, 'wp25-nominee-proof.png'), animations: 'disabled' });
      const [proposeNomRes] = await Promise.all([
        makerWf.customerPage.waitForResponse((res) => res.url() === customerOrigin + NIDHI_CUSTOMER_MEMBERS_API_PATH &&
          res.request().method() === 'POST'),
        nomineeForm.getByRole('button', { name: labels.customerProposeNomineesBtn }).click(),
      ]);
      assert.equal(proposeNomRes.status(), 200, await proposeNomRes.text());
      const proofParams = new URLSearchParams({ memberId: m2Id, proofRevision: nomRevision });
      const downloadedProof = await customerContext.request.get(customerOrigin + NIDHI_CUSTOMER_MEMBERS_API_PATH + '?' + proofParams, {
        headers: { 'x-branch-id': branch.id },
      });
      assert.equal(downloadedProof.status(), 200, await downloadedProof.text());
      assert.match(downloadedProof.headers()['content-disposition'], /^attachment;/);
      assert.match(downloadedProof.headers()['cache-control'], /no-store/);
      assert.deepEqual(await downloadedProof.body(), proofBytes);
      const otherBranchProof = await customerContext.request.get(customerOrigin + NIDHI_CUSTOMER_MEMBERS_API_PATH + '?' + proofParams, {
        headers: { 'x-branch-id': secondBranchId },
      });
      assert.equal(otherBranchProof.status(), 404);
      const nomDecId = await recordDecision(
        makerWf.customerContext,
        { kind: 'verifyNominees', memberProfileId: m2Id, revision: nomRevision },
        false,
      );
      const verifyNomRes = await postCustomer(customerContext, NIDHI_CUSTOMER_MEMBERS_API_PATH, {
        command: 'verifyNominees',
        memberProfileId: m2Id,
        revision: nomRevision,
        decisionId: nomDecId,
      });
      assert.equal(verifyNomRes.status, 200, JSON.stringify(verifyNomRes.body));

      const capitalProposal = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_SHARES_API_PATH, {
        command: 'proposeAuthorizedCapital', authorizedShares: 100000, nominalValue: '10.00', effectiveFrom: day,
        reason: 'Synthetic approved capital for browser share application',
      });
      assert.equal(capitalProposal.status, 200, JSON.stringify(capitalProposal.body));
      const capitalApproved = await postCustomer(customerContext, NIDHI_CUSTOMER_SHARES_API_PATH, {
        command: 'approveAuthorizedCapital', approvalId: capitalProposal.body.data.approvalId,
      });
      assert.equal(capitalApproved.status, 200, JSON.stringify(capitalApproved.body));
      const shareAppRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_SHARES_API_PATH, {
        command: 'requestShares',
        memberId: m2Id,
        shareCount: 15,
        idempotencyKey: `e2e-shr-${wfSuffix}`,
      });
      assert.equal(shareAppRes.status, 200, JSON.stringify(shareAppRes.body));
      const shareAppId = String(shareAppRes.body.data.id);
      const shareSubAmt = String(shareAppRes.body.data.totalAmount);
      const shareSubBankLine = await prisma.bankStatementLine.create({
        data: {
          statementId: e2eStmt.id,
          postingDate: date,
          description: 'E2E share subscription credit',
          reference: `share-fund-${shareAppId.toLowerCase()}`,
          debit: '0.00',
          credit: shareSubAmt,
          status: 'unmatched',
        },
      });
      const shareSubDecId = await recordDecision(
        makerWf.customerContext,
        { kind: 'shareSubscription', applicationId: shareAppId, businessDate: day },
        false,
      );
      const postSubRes = await postCustomer(customerContext, NIDHI_CUSTOMER_SHARES_API_PATH, {
        command: 'postShareSubscription',
        applicationId: shareAppId,
        businessDate: day,
        decisionId: shareSubDecId,
        settlementLineId: shareSubBankLine.id,
      });
      assert.equal(postSubRes.status, 200, JSON.stringify(postSubRes.body));

      const allotResHash = 'c'.repeat(64);
      const allotDecId = await recordDecision(
        makerWf.customerContext,
        { kind: 'shareAllotment', applicationId: shareAppId, businessDate: day, resolutionHash: allotResHash },
        false,
      );
      const allotRes = await postCustomer(customerContext, NIDHI_CUSTOMER_SHARES_API_PATH, {
        command: 'allotShares',
        applicationId: shareAppId,
        businessDate: day,
        resolutionHash: allotResHash,
        decisionId: allotDecId,
      });
      assert.equal(allotRes.status, 200, JSON.stringify(allotRes.body));
      const allotmentId = String(allotRes.body.data.id);

      const certSerial = `e2esc-${wfSuffix.slice(-8)}`;
      const certRes = await postCustomer(customerContext, NIDHI_CUSTOMER_SHARES_API_PATH, {
        command: 'issueShareCertificate',
        allotmentId,
        serialNumber: certSerial,
        templateVersion: 'v1',
      });
      assert.equal(certRes.status, 200, JSON.stringify(certRes.body));
      const certId = String(certRes.body.data.id);
      const certViewRes = await customerContext.request.get(
        `${customerOrigin}${NIDHI_CUSTOMER_SHARES_API_PATH}?certificateId=${encodeURIComponent(certId)}`,
        { headers: { 'x-branch-id': branch.id } },
      );
      assert.equal(certViewRes.status(), 200);
      assert.equal((await certViewRes.json()).data.serialNumber, certSerial);

      const xferReqKey = `e2e-xfer-${wfSuffix}`;
      const xferDecId = await recordDecision(
        makerWf.customerContext,
        {
          kind: 'transferShares',
          requestKey: xferReqKey,
          fromMemberId: m2Id,
          toMemberId: member.id,
          shares: 1,
          reason: 'E2E member share transfer',
        },
        false,
      );
      const xferRes = await postCustomer(customerContext, NIDHI_CUSTOMER_SHARES_API_PATH, {
        command: 'executeShareTransfer',
        requestKey: xferReqKey,
        fromMemberId: m2Id,
        toMemberId: member.id,
        shares: 1,
        reason: 'E2E member share transfer',
        decisionId: xferDecId,
      });
      assert.equal(xferRes.status, 200, JSON.stringify(xferRes.body));

      await makerPage.goto('about:blank');
      await restartBetweenJourneys();

      // 3) FD application -> approval -> funding & RD installment receipt
      const fdV4Prod = await prisma.nidhiDepositProduct.upsert({
        where: { id: 'e2e-fd-v4-prod' },
        update: {},
        create: { id: 'e2e-fd-v4-prod', tenantId, appType, branchId: branch.id, code: 'e2e-fd-v4', kind: 'FD' },
      });
      await prisma.nidhiDepositProductVersion.upsert({
        where: { id: 'e2e-fd-v4-ver-1' },
        update: { approvedAt: date, checkerId: 'e2e-checker-user' },
        create: {
          id: 'e2e-fd-v4-ver-1',
          tenantId,
          appType,
          branchId: branch.id,
          productId: fdV4Prod.id,
          limitsId: depLimits.id,
          versionCode: 'e2e-fd-v4-v1',
          effectiveFrom: new Date(Date.now() - 86_400_000),
          effectiveTo: new Date(Date.now() + 365 * 86_400_000),
          terms: depProdVer.terms as object,
          evidenceHash: '4'.repeat(64),
          makerId: 'e2e-maker-user',
          checkerId: 'e2e-checker-user',
          approvedAt: date,
        },
      });
      const fdQuoteRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        command: 'quoteDeposit',
        productCode: 'e2e-fd-v4',
        openedOn: day,
        tenureMonths: 12,
        amount: '10000.00',
      });
      assert.equal(fdQuoteRes.status, 200, JSON.stringify(fdQuoteRes.body));
      const fdQuoteHash = String(fdQuoteRes.body.data.quoteHash);

      const applyFdRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        command: 'applyDeposit',
        requestKey: `e2e-dep-fd-${wfSuffix}`,
        memberId: m2Id,
        productCode: 'e2e-fd-v4',
        openedOn: day,
        amount: '10000.00',
        tenureMonths: 12,
        quoteHash: fdQuoteHash,
        evidenceHash: 'd'.repeat(64),
      });
      assert.equal(applyFdRes.status, 200, JSON.stringify(applyFdRes.body));
      const newFdId = String(applyFdRes.body.data.id);

      const openDepDecId = await recordDecision(makerWf.customerContext, { kind: 'openDeposit', accountId: newFdId }, false);
      const approveFdRes = await postCustomer(customerContext, NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        command: 'approveDeposit',
        accountId: newFdId,
        decisionId: openDepDecId,
      });
      assert.equal(approveFdRes.status, 200, JSON.stringify(approveFdRes.body));

      const fdBankLine = await prisma.bankStatementLine.create({
        data: {
          statementId: e2eStmt.id,
          postingDate: date,
          description: 'E2E FD funding credit',
          reference: `fd-fund-${newFdId}`,
          debit: '0.00',
          credit: '10000.00',
          status: 'unmatched',
        },
      });
      const fundFdDecId = await recordDecision(
        makerWf.customerContext,
        { kind: 'fundFixedDeposit', accountId: newFdId },
        false,
      );
      const fundFdRes = await postCustomer(customerContext, NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        command: 'fundFixedDeposit',
        accountId: newFdId,
        decisionId: fundFdDecId,
        settlementLineId: fdBankLine.id,
      });
      assert.equal(fundFdRes.status, 200, JSON.stringify(fundFdRes.body));
      assert.equal(
        await prisma.nidhiDepositContribution.count({ where: { accountId: newFdId, tenantId, appType } }),
        1,
      );

      const rdV4Prod = await prisma.nidhiDepositProduct.upsert({
        where: { id: 'e2e-rd-v4-prod' },
        update: {},
        create: { id: 'e2e-rd-v4-prod', tenantId, appType, branchId: branch.id, code: 'e2e-rd-v4', kind: 'RD' },
      });
      await prisma.nidhiDepositProductVersion.upsert({
        where: { id: 'e2e-rd-v4-ver-1' },
        update: { approvedAt: date, checkerId: 'e2e-checker-user' },
        create: {
          id: 'e2e-rd-v4-ver-1',
          tenantId,
          appType,
          branchId: branch.id,
          productId: rdV4Prod.id,
          limitsId: depLimits.id,
          versionCode: 'e2e-rd-v4-v1',
          effectiveFrom: new Date(Date.now() - 86_400_000),
          effectiveTo: new Date(Date.now() + 365 * 86_400_000),
          terms: rdProdVer.terms as object,
          evidenceHash: '4'.repeat(64),
          makerId: 'e2e-maker-user',
          checkerId: 'e2e-checker-user',
          approvedAt: date,
        },
      });
      const rdOpenQuoteRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        command: 'quoteDeposit',
        productCode: 'e2e-rd-v4',
        openedOn: day,
        tenureMonths: 12,
        amount: '1000.00',
      });
      assert.equal(rdOpenQuoteRes.status, 200, JSON.stringify(rdOpenQuoteRes.body));
      const applyRdRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        command: 'applyDeposit',
        requestKey: `e2e-dep-rd-${wfSuffix}`,
        memberId: m2Id,
        productCode: 'e2e-rd-v4',
        openedOn: day,
        amount: '1000.00',
        tenureMonths: 12,
        quoteHash: String(rdOpenQuoteRes.body.data.quoteHash),
        evidenceHash: 'd'.repeat(64),
      });
      assert.equal(applyRdRes.status, 200, JSON.stringify(applyRdRes.body));
      const newRdId = String(applyRdRes.body.data.id);

      const openRdDecId = await recordDecision(makerWf.customerContext, { kind: 'openDeposit', accountId: newRdId }, false);
      const approveRdRes = await postCustomer(customerContext, NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        command: 'approveDeposit',
        accountId: newRdId,
        decisionId: openRdDecId,
      });
      assert.equal(approveRdRes.status, 200, JSON.stringify(approveRdRes.body));

      const depositsUrl = `${customerOrigin}${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${encodeURIComponent(branch.id)}&lang=en`;
      const rdAccountUrl = `${depositsUrl}&accountId=${encodeURIComponent(newRdId)}`;
      await gotoStable(makerPage, rdAccountUrl);
      await makerPage.waitForLoadState('load');
      const rdPolicy = makerPage.locator('.dep-card').filter({
        has: makerPage.getByRole('button', { name: labels.dep.quoteInstallmentBtn, exact: true }),
      });
      await rdPolicy.waitFor();
      await rdPolicy.locator('input[type="date"]').fill(day);
      await rdPolicy.locator('input.nidhi-input-amount').fill('1000.00');
      const [rdQuoteResponse] = await Promise.all([
        makerPage.waitForResponse((response) => response.url().endsWith(NIDHI_CUSTOMER_DEPOSITS_API_PATH) && response.request().method() === 'POST'),
        rdPolicy.getByRole('button', { name: labels.dep.quoteInstallmentBtn, exact: true }).click(),
      ]);
      assert.equal(rdQuoteResponse.status(), 200, await rdQuoteResponse.text());
      const rdReqKey = rdQuoteResponse.request().postDataJSON().requestKey;
      assert.ok(rdReqKey);
      const quotedRd = (await rdQuoteResponse.json()).data;
      assert.equal(quotedRd.draft.components.principal, '1000.00');
      assert.ok(quotedRd.allocation.length > 0);
      await rdPolicy.locator('.dep-callout').filter({ hasText: '1000.00' }).waitFor();
      const rdEvidence = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        command: 'attachEvidence',
        category: 'DOCUMENT',
        subjectRef: newRdId,
        fileBase64: proofBytes.toString('base64'),
        mimeType: 'image/png',
      });
      assert.equal(rdEvidence.status, 200, JSON.stringify(rdEvidence.body));
      const rdSubRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        command: 'submitWorkflow',
        target: { kind: 'postRdReceipt', accountId: newRdId, requestKey: rdReqKey, valueDate: day, amount: '1000.00' },
        subjectLabel: `RD Receipt ${rdReqKey}`,
        reason: 'E2E V4 recurring installment receipt',
        evidenceArtifactIds: [String(rdEvidence.body.data.evidenceId)],
      });
      assert.equal(rdSubRes.status, 200, JSON.stringify(rdSubRes.body));
      const rdAppRes = await postCustomer(customerContext, NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        command: 'reviewWorkflow',
        requestId: String(rdSubRes.body.data.id),
        expectedRevision: 1,
        action: 'APPROVE',
        notes: 'Approved E2E RD installment receipt',
      });
      assert.equal(rdAppRes.status, 200, JSON.stringify(rdAppRes.body));
      const rdDecId = String(rdAppRes.body.data.policyDecisionId);
      assert.ok(rdDecId);
      await gotoStable(customerPage, rdAccountUrl);
      await customerPage.waitForLoadState('load');
      const rdRow = customerPage.locator('.dep-card').filter({
        has: customerPage.getByRole('button', { name: labels.dep.collectInstallmentBtn, exact: true }),
      });
      await rdRow.waitFor();
      await rdRow.locator('input[type="date"]').fill(day);
      await rdRow.locator('input.nidhi-input-amount').fill('1000.00');
      const [rdPostResponse] = await Promise.all([
        customerPage.waitForResponse((response) => response.url().endsWith(NIDHI_CUSTOMER_DEPOSITS_API_PATH) && response.request().method() === 'POST'),
        rdRow.getByRole('button', { name: labels.dep.collectInstallmentBtn, exact: true }).click(),
      ]);
      assert.equal(rdPostResponse.status(), 200, await rdPostResponse.text());
      const postedRdReqKey = String(rdPostResponse.request().postDataJSON().requestKey);
      const rdReceipt = (await rdPostResponse.json()).data;
      const uiRdEvent = await prisma.nidhiFinancialEvent.findUniqueOrThrow({
        where: { id: rdReceipt.eventId },
        select: { policyDecisionId: true },
      });
      const replayRd = await postCustomer(customerContext, NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        command: 'postRdReceipt',
        accountId: newRdId,
        requestKey: postedRdReqKey,
        valueDate: day,
        amount: '1000.00',
        decisionId: uiRdEvent.policyDecisionId,
      });
      assert.equal(replayRd.status, 400, JSON.stringify(replayRd.body));
      assert.equal(replayRd.body.error, 'NIDHI_WORKFLOW_INVALID_STAGE', JSON.stringify(replayRd.body));
      const savedAllocations = await prisma.nidhiDepositAllocation.findMany({
        where: { tenantId, appType, branchId: branch.id, contributionId: rdReceipt.id },
      });
      assert.deepEqual(savedAllocations.map((row) => [row.installmentId, row.amount.toFixed(2)]).sort(),
        quotedRd.allocation.map((row: { installmentId: string; amount: string }) => [row.installmentId, row.amount]).sort());
      await customerPage.getByRole('status').filter({ hasText: labels.dep.approvalRecordedBadge }).waitFor();
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'b06-rd-receipt-posted.png'), animations: 'disabled' });
      assert.equal(
        await prisma.nidhiDepositContribution.count({ where: { accountId: newRdId, tenantId, appType } }),
        1,
      );

      // 4) Secured lending: reject new legacy sanctions, then fund, pay off and settle a pre-cutover loan
      const propTermsRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_LENDING_API_PATH, {
        command: 'proposeTerms',
        policyVersionId: policyVer.id,
        collateralClass: 'PROPERTY',
        maxLtvPct: '60.00',
        maxTenureMonths: 24,
        maxRateSpreadPct: '2.00',
        memberExposureCap: '500000.00',
        maxValuationAgeDays: 90,
        requireFirstNamedJointHolder: false,
        evidenceHash: 'e'.repeat(64),
      });
      if (propTermsRes.status === 200) {
        const approvePropRes = await postCustomer(customerContext, NIDHI_CUSTOMER_LENDING_API_PATH, {
          command: 'approveTerms',
          termsId: String(propTermsRes.body.data.termsId),
          evidenceHash: 'e'.repeat(64),
        });
        assert.equal(approvePropRes.status, 200, JSON.stringify(approvePropRes.body));
      }

      const v4LoanCode = `e2e-v4-ln-${wfSuffix.slice(-6)}`;
      const makerSanctionDenied = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_LENDING_API_PATH, {
        command: 'sanctionLoan',
        loanCode: v4LoanCode,
        customerId: cust2.id,
        collateralClass: 'FD_LIEN',
        collateralId: newFdId,
        requestedPrincipal: '5000.00',
        tenureMonths: 1,
        annualRatePct: 10,
        startDate: day,
        lendingTermsId: terms.id,
        policyVersionId: policyVer.id,
        decisionId: 'any-dec',
      });
      assert.equal(makerSanctionDenied.status, 403);

      const { id: sancDecV4 } = await seedHistoricalSanction({
        loanCode: v4LoanCode,
        customerId: cust2.id,
        collateralClass: 'FD_LIEN',
        collateralId: newFdId,
        requestedPrincipal: '5000.00',
        tenureMonths: 1,
        annualRatePct: 10,
        startDate: date,
        lendingTermsId: terms.id,
        policyVersionId: policyVer.id,
      });
      const sancLoanV4 = await postCustomer(customerContext, NIDHI_CUSTOMER_LENDING_API_PATH, {
        command: 'sanctionLoan',
        loanCode: v4LoanCode,
        customerId: cust2.id,
        collateralClass: 'FD_LIEN',
        collateralId: newFdId,
        requestedPrincipal: '5000.00',
        tenureMonths: 1,
        annualRatePct: 10,
        startDate: day,
        lendingTermsId: terms.id,
        policyVersionId: policyVer.id,
        decisionId: sancDecV4,
      });
      assert.equal(sancLoanV4.status, 403, JSON.stringify(sancLoanV4.body));
      assert.equal(sancLoanV4.body.error, 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');

      // Seed pre-cutover sanctioned FD-lien loan + reservation directly to exercise fundLoan -> payoff -> settleLoan.
      const v4Sched = buildNidhiReducingBalanceSchedule({
        principal: '5000.00',
        annualRatePct: 10,
        tenureMonths: 1,
        startDate: date,
      });
      const v4TotalPayable = v4Sched.reduce((sum, r) => sum.plus(r.totalDue), new Prisma.Decimal(0)).toFixed(2);
      const v4LoanId = await prisma.$transaction(async (tx) => {
        const created = await tx.loan.create({
          data: {
            tenantId,
            appType,
            branchId: branch.id,
            customerId: cust2.id,
            loanCode: v4LoanCode,
            loanType: 'fd_lien',
            isSecured: true,
            principal: '5000.00',
            outstandingPrincipal: '5000.00',
            interestRate: '10.00',
            deduction: '0.00',
            disbursed: '5000.00',
            totalPayable: v4TotalPayable,
            perInstalment: v4Sched[0].totalDue,
            frequency: 'monthly',
            tenure: 1,
            totalInstalments: 1,
            penaltyRate: '0.00',
            startDate: date,
            endDate: new Date(`${v4Sched[0].dueDate}T00:00:00.000Z`),
            status: 'sanctioned',
            instalments: {
              create: v4Sched.map((row) => ({
                instalmentNo: row.instalmentNo,
                dueDate: new Date(`${row.dueDate}T00:00:00.000Z`),
                dueAmount: row.totalDue,
                principalComponent: row.principalComponent,
                interestComponent: row.interestComponent,
                chargesComponent: '0.00',
              })),
            },
          },
        });
        const reservation = await reserveNidhiDepositInTx(tx, { tenantId, appType, branchId: branch.id, userId: 'e2e-checker-user', role: 'superadmin' }, {
          accountId: newFdId,
          reservationType: 'PLEDGE_LIEN',
          referenceId: created.id,
          amount: '5000.00',
          status: 'RESERVED',
        });
        await tx.nidhiSecuredLoan.create({
          data: {
            tenantId,
            appType,
            branchId: branch.id,
            loanId: created.id,
            memberProfileId: m2Id,
            lendingTermsId: terms.id,
            collateralClass: 'FD_LIEN',
            collateralId: newFdId,
            depositAccountId: newFdId,
            sanctionDecisionId: sancDecV4,
            quoteHash: '9'.repeat(64),
            reservationId: reservation.id,
          },
        });
        return created.id;
      });

      const fundSourceRefV4 = `e2e-v4-fund-${wfSuffix}`;
      const loanFundLine = await prisma.bankStatementLine.create({
        data: {
          statementId: e2eStmt.id,
          postingDate: date,
          description: 'E2E V4 loan disbursement debit',
          reference: fundSourceRefV4,
          debit: '5000.00',
          credit: '0.00',
          status: 'unmatched',
        },
      });
      const fundAppDecId = await recordDecision(
        makerWf.customerContext,
        { kind: 'fundLoanApproval', loanId: v4LoanId, settlementLineId: loanFundLine.id, businessDate: day },
        false,
      );
      const fundLedgerDecId = await recordDecision(
        makerWf.customerContext,
        { kind: 'fundLoanLedger', loanId: v4LoanId, sourceRef: fundSourceRefV4, sequence: 1, businessDate: day },
        false,
      );
      const fundLoanV4 = await postCustomer(customerContext, NIDHI_CUSTOMER_LENDING_API_PATH, {
        command: 'fundLoan',
        loanId: v4LoanId,
        sourceRef: fundSourceRefV4,
        sequence: 1,
        businessDate: day,
        fundingDecisionId: fundAppDecId,
        ledgerDecisionId: fundLedgerDecId,
        settlementLineId: loanFundLine.id,
      });
      assert.equal(fundLoanV4.status, 200, JSON.stringify(fundLoanV4.body));
      assert.equal(fundLoanV4.body.data.status, 'active');

      // Pay off v4LoanId via verified_upi (keeps teller drawer whole-rupee clean) then settle & release FD lien
      const instDueRow = await prisma.instalment.findFirstOrThrow({
        where: { loanId: v4LoanId },
        orderBy: { instalmentNo: 'asc' },
      });
      const payoffAmt = instDueRow.dueAmount.toFixed(2);
      const payoffBankLine = await prisma.bankStatementLine.create({
        data: {
          statementId: e2eStmt.id,
          postingDate: date,
          description: 'E2E V4 loan UPI payoff',
          reference: `UPI-PAYOFF-${wfSuffix}`,
          debit: '0.00',
          credit: payoffAmt,
          status: 'unmatched',
        },
      });
      const payoffQuote = await postCustomer(customerContext, NIDHI_CUSTOMER_COLLECTIONS_API_PATH, {
        command: 'quoteCollection',
        customerId: cust2.id,
        requestId: `e2e-payoff-q-${wfSuffix}`,
        collectionDate: day,
        paymentMode: 'verified_upi',
        upiReference: `UPI-PAYOFF-${wfSuffix}`,
        allocations: [{ targetType: 'loan', targetId: v4LoanId, amount: payoffAmt }],
      });
      assert.equal(payoffQuote.status, 200, JSON.stringify(payoffQuote.body));
      assert.equal(payoffQuote.body.data.status, 'quoted', JSON.stringify(payoffQuote.body));
      const payoffReqKey = `e2e-payoff-item-${wfSuffix}`;
      const payoffDecId = await recordDecision(
        makerWf.customerContext,
        {
          kind: 'collectionLoanRepayment',
          loanId: v4LoanId,
          requestKey: payoffReqKey,
          sequence: 1,
          collectionDate: day,
          amount: payoffAmt,
          paymentMode: 'verified_upi',
        },
        true,
      );
      const payoffPostRes = await postCustomer(customerContext, NIDHI_CUSTOMER_COLLECTIONS_API_PATH, {
        command: 'confirmDigitalCollection',
        memberProfileId: m2Id,
        requestId: `e2e-payoff-hdr-${wfSuffix}`,
        collectionDate: day,
        paymentMode: 'verified_upi',
        upiReference: `UPI-PAYOFF-${wfSuffix}`,
        settlementLineId: payoffBankLine.id,
        children: [
          {
            targetType: 'loan',
            targetId: v4LoanId,
            requestKey: payoffReqKey,
            amount: payoffAmt,
            decisionId: payoffDecId,
          },
        ],
      });
      assert.equal(payoffPostRes.status, 200, JSON.stringify(payoffPostRes.body));

      const settleDecId = await recordDecision(
        makerWf.customerContext,
        { kind: 'settleLoan', loanId: v4LoanId, releasedById: 'e2e-checker-user' },
        true,
      );
      const settleRes = await postCustomer(customerContext, NIDHI_CUSTOMER_LENDING_API_PATH, {
        command: 'settleLoan',
        loanId: v4LoanId,
        closureDecisionId: settleDecId,
      });
      assert.equal(settleRes.status, 200, JSON.stringify(settleRes.body));
      assert.equal(settleRes.body.data.status, 'closed');

      // 5) Collections (Maker denied, Checker cash repayment), Cheque lifecycle & Teller Day Close / Reopen
      const makerCashDenied = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_COLLECTIONS_API_PATH, {
        command: 'postCashCollection',
        memberProfileId: member.id,
        requestId: `e2e-cash-deny-${wfSuffix}`,
        collectionDate: day,
        children: [
          {
            targetType: 'loan',
            targetId: activeLoan.id,
            requestKey: `e2e-cash-deny-item-${wfSuffix}`,
            amount: '500.00',
            decisionId: 'any-dec',
          },
        ],
      });
      assert.equal(makerCashDenied.status, 403);

      const cashQuote = await postCustomer(customerContext, NIDHI_CUSTOMER_COLLECTIONS_API_PATH, {
        command: 'quoteCollection',
        customerId: customer.id,
        requestId: `e2e-cash-q-${wfSuffix}`,
        collectionDate: day,
        paymentMode: 'cash',
        allocations: [{ targetType: 'loan', targetId: activeLoan.id, amount: '500.00' }],
      });
      assert.equal(cashQuote.status, 200, JSON.stringify(cashQuote.body));
      const cashItemKey = `e2e-cash-v4-${wfSuffix}`;
      const cashDecId = await recordDecision(
        makerWf.customerContext,
        {
          kind: 'collectionLoanRepayment',
          loanId: activeLoan.id,
          requestKey: cashItemKey,
          sequence: 1,
          collectionDate: day,
          amount: '500.00',
          paymentMode: 'cash',
        },
        true,
      );
      const cashPostRes = await postCustomer(customerContext, NIDHI_CUSTOMER_COLLECTIONS_API_PATH, {
        command: 'postCashCollection',
        memberProfileId: member.id,
        requestId: `e2e-cash-hdr-${wfSuffix}`,
        collectionDate: day,
        children: [
          {
            targetType: 'loan',
            targetId: activeLoan.id,
            requestKey: cashItemKey,
            amount: '500.00',
            decisionId: cashDecId,
          },
        ],
      });
      assert.equal(cashPostRes.status, 200, JSON.stringify(cashPostRes.body));

      const recvChequeRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_TELLER_API_PATH, {
        command: 'receiveCheque',
        chequeNumber: `CHQ${wfSuffix.slice(-6)}`,
        bankName: 'Synthetic Bank',
        chequeDate: day,
        memberProfileId: member.id,
        loanId: activeLoan.id,
        principalAmt: '500.00',
        interestAmt: '0.00',
      });
      assert.equal(recvChequeRes.status, 200, JSON.stringify(recvChequeRes.body));
      const chequeId = String(recvChequeRes.body.data.id);

      const presChequeRes = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_TELLER_API_PATH, {
        command: 'presentCheque',
        chequeId,
      });
      assert.equal(presChequeRes.status, 200, JSON.stringify(presChequeRes.body));

      const chequeBankLine = await prisma.bankStatementLine.create({
        data: {
          statementId: e2eStmt.id,
          postingDate: date,
          description: 'E2E V4 cheque clearing credit',
          reference: `CHQ-CLR-${wfSuffix}`,
          debit: '0.00',
          credit: '500.00',
          status: 'unmatched',
        },
      });
      const chqSourceRef = `e2e-chq-clr-${wfSuffix}`;
      const chqDecId = await recordDecision(
        makerWf.customerContext,
        { kind: 'chequeClear', chequeId, sourceRef: chqSourceRef, sequence: 1, businessDate: day },
        true,
      );
      const chqSettleRes = await postCustomer(customerContext, NIDHI_CUSTOMER_TELLER_API_PATH, {
        command: 'settleCheque',
        chequeId,
        sourceRef: chqSourceRef,
        sequence: 1,
        businessDate: day,
        decisionId: chqDecId,
        outcome: 'CLEARED',
        settlementLineId: chequeBankLine.id,
      });
      assert.equal(chqSettleRes.status, 200, JSON.stringify(chqSettleRes.body));

      // Compute exact INR denominations for open teller session on business day
      const activeTellerSession = await prisma.nidhiTellerSession.findUniqueOrThrow({
        where: { tenantId_appType_branchId_businessDate: { tenantId, appType, branchId: branch.id, businessDate: date } },
      });
      const tellerMovements = await prisma.nidhiTellerMovement.findMany({
        where: { tenantId, appType, branchId: branch.id, tellerSessionId: activeTellerSession.id },
        select: { direction: true, amount: true },
      });
      let closingRupees = Number(activeTellerSession.openingBalance);
      for (const mv of tellerMovements) {
        const amt = Number(mv.amount);
        closingRupees += mv.direction === 'IN' ? amt : -amt;
      }
      closingRupees = Math.round(closingRupees);
      let rem = closingRupees;
      const denomCounts: Array<{ denomination: number; pieceCount: number }> = [];
      for (const denom of [500, 100, 50, 20, 10, 5, 2, 1]) {
        const pieceCount = Math.floor(rem / denom);
        if (pieceCount > 0) {
          denomCounts.push({ denomination: denom, pieceCount });
          rem -= pieceCount * denom;
        }
      }
      if (denomCounts.length === 0) denomCounts.push({ denomination: 1, pieceCount: 0 });
      const singleCoins = denomCounts.find((row) => row.denomination === 1);
      if (singleCoins) singleCoins.pieceCount += 1;
      else denomCounts.push({ denomination: 1, pieceCount: 1 });

      const tellerEvidence = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        command: 'attachEvidence',
        category: 'DOCUMENT',
        subjectRef: day,
        fileBase64: proofBytes.toString('base64'),
        mimeType: 'image/png',
      });
      assert.equal(tellerEvidence.status, 200, JSON.stringify(tellerEvidence.body));
      const tellerEvidenceId = String(tellerEvidence.body.data.evidenceId);
      const dayCloseSub = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        command: 'submitWorkflow',
        target: { kind: 'dayClose', businessDate: day, counts: denomCounts },
        subjectLabel: `Day Close ${day}`,
        reason: 'E2E V4 day close verification',
        evidenceArtifactIds: [tellerEvidenceId],
      });
      assert.equal(dayCloseSub.status, 200, JSON.stringify(dayCloseSub.body));
      const dayCloseApp = await postCustomer(customerContext, NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        command: 'reviewWorkflow',
        requestId: String(dayCloseSub.body.data.id),
        expectedRevision: 1,
        action: 'APPROVE',
        notes: 'Approved day close cash count sheet',
      });
      assert.equal(dayCloseApp.status, 200, JSON.stringify(dayCloseApp.body));
      const dayCloseDecId = String(dayCloseApp.body.data.policyDecisionId);
      const tellerUrl = `${customerOrigin}${NIDHI_CUSTOMER_TELLER_PATH}?branch=${encodeURIComponent(branch.id)}&lang=en`;
      await gotoStable(customerPage, tellerUrl);
      await customerPage.waitForLoadState('load');
      const closeForm = customerPage.locator('section[aria-labelledby="customer-execute-day-close-title"] form');
      const [closeExecRes] = await Promise.all([
        customerPage.waitForResponse((res) => res.url().endsWith(NIDHI_CUSTOMER_TELLER_API_PATH) && res.request().method() === 'POST'),
        closeForm.getByRole('button', { name: labels.customerExecuteDayCloseBtn, exact: true }).click(),
      ]);
      assert.equal(closeExecRes.status(), 200, await closeExecRes.text());
      await closeForm.getByRole('button', { name: labels.customerApproveCashVariance, exact: true }).waitFor();
      const afterCount = await prisma.nidhiTellerSession.findUniqueOrThrow({ where: { id: activeTellerSession.id } });
      assert.equal(afterCount.status, 'EXCEPTION_REVIEW');
      assert.equal(afterCount.variance?.toFixed(2), '1.00');
      await closeForm.locator('input[name="remarks"]').fill('Synthetic one-rupee variance checked');
      await closeForm.getByRole('button', { name: labels.customerApproveCashVariance, exact: true }).click();
      await customerPage.getByText('CLOSED', { exact: true }).first().waitFor();
      assert.equal((await prisma.nidhiTellerSession.findUniqueOrThrow({ where: { id: activeTellerSession.id } })).status, 'CLOSED');

      const reopenReason = 'E2E V4 reopen verification';
      const reopenSub = await postCustomer(makerWf.customerContext, NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        command: 'submitWorkflow',
        target: { kind: 'dayReopen', businessDate: day, reason: reopenReason },
        subjectLabel: `Day Reopen ${day}`,
        reason: reopenReason,
        evidenceArtifactIds: [tellerEvidenceId],
      });
      assert.equal(reopenSub.status, 200, JSON.stringify(reopenSub.body));
      const reopenApp = await postCustomer(customerContext, NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        command: 'reviewWorkflow',
        requestId: String(reopenSub.body.data.id),
        expectedRevision: 1,
        action: 'APPROVE',
        notes: 'Approved day reopen justification',
      });
      assert.equal(reopenApp.status, 200, JSON.stringify(reopenApp.body));
      const reopenDecId = String(reopenApp.body.data.policyDecisionId);
      void reopenDecId;
      await gotoStable(customerPage, tellerUrl);
      const reopenForm = customerPage.locator('section[aria-labelledby="customer-reopen-day-title"] form');
      await reopenForm.locator('input[name="reason"]').fill(reopenReason);
      await reopenForm.getByRole('button', { name: labels.customerReopenDayBtn, exact: true }).click();
      await customerPage.getByText('OPEN', { exact: true }).first().waitFor();
      assert.equal((await prisma.nidhiTellerSession.findUniqueOrThrow({ where: { id: activeTellerSession.id } })).status, 'OPEN');
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'b12-teller-reopened.png'), animations: 'disabled' });

      const review = await prisma.approvalRequest.create({
        data: {
          tenantId, appType, requestedById: 'e2e-maker-user', requestType: 'loan_sanction', entityType: 'loan',
          entityId: v4LoanId, requestedChanges: JSON.stringify({ loanId: v4LoanId }), reason: 'Synthetic review-only fixture',
        }
      });
      const eventCountBeforeReview = await prisma.nidhiFinancialEvent.count({ where: { tenantId, appType, branchId: branch.id } });
      await gotoStable(customerPage, `${customerOrigin}${NIDHI_CUSTOMER_APPROVALS_PATH}?branch=${encodeURIComponent(branch.id)}&lang=en`);
      await customerPage.waitForLoadState('load');
      const reviewRow = customerPage.getByRole('row').filter({ hasText: v4LoanCode }).filter({ hasText: 'Synthetic review-only fixture' });
      await reviewRow.getByRole('textbox', { name: labels.remarksLabel }).fill('Reviewed original synthetic sanction record');
      await reviewRow.getByRole('button', { name: labels.customerReviewAcknowledge }).click();
      await customerPage.getByRole('row').filter({ hasText: v4LoanCode }).getByText(labels.customerReviewAcknowledged, { exact: true }).waitFor();
      assert.equal((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: review.id } })).status, 'approved');
      assert.equal(await prisma.nidhiFinancialEvent.count({ where: { tenantId, appType, branchId: branch.id } }), eventCountBeforeReview);
      if (evidenceDir) await customerPage.screenshot({ path: join(evidenceDir, 'b14-review-acknowledged.png'), animations: 'disabled' });

      // 6) Finance historical Trial Balance CSV + Maker UI navigation checks
      const tbUrl = new URL(financeUrl);
      tbUrl.search = new URLSearchParams({ format: 'csv', asOf: day, branchId: branch.id }).toString();
      const tbRes = await customerContext.request.get(tbUrl.toString());
      assert.equal(tbRes.status(), 200);
      assert.match(tbRes.headers()['content-type'], /text\/csv/);
      assert.ok((await tbRes.text()).includes('asOfDate'), 'Expected trial balance CSV headers');

      await gotoStable(makerWf.customerPage, customerOrigin + NIDHI_CUSTOMER_APPROVALS_PATH + '?branch=' + encodeURIComponent(branch.id));
      await makerWf.customerPage.locator('main h1').waitFor({ state: 'visible', timeout: 30_000 });
      await gotoStable(makerWf.customerPage, customerOrigin + NIDHI_CUSTOMER_MEMBERS_PATH + '?branch=' + encodeURIComponent(branch.id));
      await makerWf.customerPage.locator('main h1').waitFor({ state: 'visible', timeout: 30_000 });

      assert.equal((await makerWf.customerContext.request.get(customerContextUrl)).status(), 200);
      const revoked = await postCustomer(customerContext, NIDHI_CUSTOMER_STAFF_API_PATH, {
        command: 'revokeSessions', targetUserId: 'e2e-maker-user',
      });
      assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
      assert.equal((await makerWf.customerContext.request.get(customerContextUrl)).status(), 403);
      assert.equal((await makerWf.customerContext.request.get(customerOrigin + NIDHI_CUSTOMER_MEMBERS_API_PATH)).status(), 403);
    } finally {
      await makerWf.customerContext.close();
    }

    const wrongPw = await customerContext.request.post(customerOrigin + NIDHI_CUSTOMER_PROFILE_API_PATH, {
      headers: { origin: customerOrigin, 'content-type': 'application/json' },
      data: { command: 'changePassword', currentPassword: 'WrongPassword#1', newPassword: 'NewValidPass#2026' },
    });
    assert.equal(wrongPw.status(), 400);
    assert.equal((await wrongPw.json()).error, 'NIDHI_CURRENT_PASSWORD_INVALID');

    const profileUrl = customerOrigin + NIDHI_CUSTOMER_PROFILE_API_PATH;
    const wrongSetupPassword = await customerContext.request.post(profileUrl, {
      headers: { origin: customerOrigin },
      data: { command: 'startAuthenticatorSetup', currentPassword: 'WrongPassword#1' },
    });
    assert.equal(wrongSetupPassword.status(), 400);
    assert.equal((await wrongSetupPassword.json()).error, 'NIDHI_CURRENT_PASSWORD_INVALID');

    await gotoStable(customerPage, customerOrigin + NIDHI_CUSTOMER_PROFILE_PATH);
    const authenticator = customerPage.locator('section[aria-labelledby="customer-authenticator-title"]');
    await authenticator.locator('input[name="currentPassword"]').fill(passwordPlain);
    await authenticator.getByRole('button', { name: getDictionarySync('en').settings.enableTwoFa }).click();
    const setupKey = authenticator.getByTestId('nidhi-authenticator-key');
    await setupKey.waitFor();
    const syntheticSecret = (await setupKey.innerText()).trim();
    await authenticator.locator('input[name="code"]').fill(generateSync({ secret: syntheticSecret }));
    await Promise.all([
      customerPage.waitForURL(customerOrigin + '/nidhi/login'),
      authenticator.getByRole('button', { name: getDictionarySync('en').settings.verifyAndEnable }).click(),
    ]);
    assert.equal((await customerContext.request.get(customerContextUrl)).status(), 403);
    await customerContext.close();

    const withAuthenticator = await loginCustomer('e2e_checker', syntheticSecret);
    const profileResponse = await withAuthenticator.customerContext.request.get(profileUrl);
    assert.equal(profileResponse.status(), 200);
    assert.equal((await profileResponse.json()).data.authenticatorEnabled, true);
    await withAuthenticator.customerContext.close();
    await stopCustomerServer();

    const enrolled = await enrollMemberPortalCredential(tenantId, member.memberNumber, new Date(Date.now() + 30 * 60_000));
    for (const [index, demoMode] of ['read_only', 'interactive'].entries()) {
      const hostedPort = port + index + 2;
      const hostedOrigin = `https://127.0.0.1:${hostedPort}`;
      const healthToken = randomUUID();
      const hostedDistDir = mkdtempSync('.next-nidhi-customer-e2e-');
      let tls: string[];
      try {
        tls = localCertificate(hostedDistDir);
      } catch (error) {
        await rm(hostedDistDir, { recursive: true, force: true });
        throw error;
      }
      const server = spawn(process.execPath, [
        nextBin, 'dev', '--webpack', '-p', String(hostedPort), '-H', '127.0.0.1', ...tls,
      ], {
        env: {
          ...process.env, ...browserBuildEnvironment(hostedDistDir), NODE_ENV: 'development',
          NIDHI_CUSTOMER_WORKSPACE: 'hosted_demo', NIDHI_DEMO_MODE: demoMode, NIDHI_HOSTED_ORIGIN: hostedOrigin,
          NIDHI_ORIGIN: hostedOrigin, AUTH_URL: hostedOrigin, NEXTAUTH_URL: hostedOrigin,
          NIDHI_HOSTED_DB_HOST_ALLOWLIST: '127.0.0.1,localhost,::1',
          NIDHI_HEALTH_TOKEN: healthToken,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const stopHosted = manageBrowserServer(server, hostedDistDir);
      let hostedLogs = '';
      for (const stream of [server.stdout, server.stderr]) {
        stream?.on('data', (chunk) => { hostedLogs = (hostedLogs + chunk.toString()).slice(-2500); });
      }
      const hosted = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
      try {
        const healthUrl = hostedOrigin + '/api/health';
        const healthOptions = { headers: { 'x-nidhi-health-token': healthToken }, timeout: 10_000 };
        const deadline = Date.now() + 120_000;
        let ready = false;
        while (!ready && Date.now() < deadline) {
          ready = await hosted.request.get(healthUrl, healthOptions).then(response => response.ok()).catch(() => false);
          if (!ready) await new Promise((resolve) => setTimeout(resolve, 700));
        }
        assert.ok(ready, `Hosted ${demoMode} server startup timed out\n${hostedLogs}`);
        assert.equal((await hosted.request.get(healthUrl)).status(), 404);
        const health = await hosted.request.get(healthUrl, healthOptions);
        assert.equal((await health.json()).productionExecutionDisabled, true);
        const memberPage = await hosted.newPage();
        const api = hostedOrigin + NIDHI_MEMBER_PORTAL_API_PATH;
        const headers = { origin: hostedOrigin };
        const legacyLogin = await hosted.request.post(api, {
          headers, data: { command: 'login', memberNumber: member.memberNumber, phone: customer.phone },
        });
        assert.equal(legacyLogin.status(), 400);
        assert.equal((await hosted.request.get(api)).status(), 401);
        assert.equal((await gotoStable(memberPage, hostedOrigin + NIDHI_MEMBER_PORTAL_LOGIN_PATH))?.status(), 200);
        await memberPage.waitForSelector('form[data-hydrated="1"]');
        assert.equal(await memberPage.locator('form').getAttribute('method'), 'post');
        assert.equal(await memberPage.locator('#nidhi-member-access-code').getAttribute('name'), null);
        const portalCopy = (await import('../../lib/i18n')).getDictionarySync('en').nidhi;
        await memberPage.getByLabel(portalCopy.memberNumberLabel).fill(member.memberNumber);
        await memberPage.getByLabel(portalCopy.memberAccessCodeLabel).fill(enrolled.accessCode);
        await Promise.all([
          memberPage.waitForURL(hostedOrigin + NIDHI_MEMBER_PORTAL_PATH),
          memberPage.getByRole('button', { name: portalCopy.memberLoginAction }).click(),
        ]);
        const [cookie] = (await hosted.cookies()).filter(({ name }) => name === MEMBER_COOKIE_NAME);
        assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Lax');
        assert.equal((await hosted.request.get(api + '?memberId=wrong-member')).status(), 404);
        await memberPage.getByRole('listitem')
          .filter({ hasText: digitalReceipt.receiptRef })
          .filter({ hasText: portalCopy.memberPaymentReversed })
          .waitFor();
        const loanStatementUrl = api + '?' + new URLSearchParams({ statement: 'loan', accountId: activeLoan.id });
        if (demoMode === 'read_only') {
          assert.equal((await hosted.request.get(loanStatementUrl)).status(), 404);
          assert.equal(await memberPage.getByRole('link', { name: new RegExp(portalCopy.memberDownloadStatement) }).count(), 0);
          await prisma.appSetting.create({
            data: { tenantId, key: MEMBER_STATEMENT_DOWNLOAD_FLAG, value: '1', group: 'features' },
          });
          await memberPage.reload();
        }
        const statementLink = memberPage.getByRole('link', { name: `${portalCopy.memberDownloadStatement} · ${activeLoan.loanCode}` });
        const [statementDownload] = await Promise.all([memberPage.waitForEvent('download'), statementLink.click()]);
        assert.equal(statementDownload.suggestedFilename(), 'nidhi-account-statement.csv');
        const statementCsv = await readFile(await statementDownload.path(), 'utf8');
        assert.match(statementCsv, /DEMO \/ NOT FOR FINANCIAL USE/);
        assert.ok(statementCsv.includes(`"${digitalReceipt.receiptRef}","COLLECTION","1000.00","REVERSED"`));
        const statementResponse = await hosted.request.get(loanStatementUrl);
        assert.match(statementResponse.headers()['cache-control'], /private, no-store/);
        assert.equal((await hosted.request.get(loanStatementUrl + '&memberId=wrong-member')).status(), 404);
        const fdStatementUrl = api + '?' + new URLSearchParams({ statement: 'deposit', accountId: fdAccount.id });
        const fdStatement = await hosted.request.get(fdStatementUrl);
        assert.equal(fdStatement.status(), 200);
        assert.match(await fdStatement.text(), /"CONTRIBUTION","100000\.00","POSTED"/);
        if (demoMode === 'interactive') {
          const statementRequest = await hosted.request.post(api, {
            headers, data: {
              command: 'submitServiceRequest', requestId: 'wp25-own-statement',
              kind: 'STATEMENT_COPY', details: 'Synthetic statement request'
            },
          });
          assert.equal(statementRequest.status(), 200);
          const result = (await statementRequest.json()).data;
          assert.equal(result.requestId, 'wp25-own-statement');
          assert.equal(result.status, 'PENDING_STAFF_VERIFICATION');
        }
        const paymentButton = memberPage.getByRole('button', { name: portalCopy.memberPaymentAction });
        if (demoMode === 'interactive') {
          const paymentForm = memberPage.locator('form').filter({ has: paymentButton });
          await paymentForm.getByLabel(portalCopy.customerTargetAccountLabel).selectOption(activeLoan.loanCode);
          await paymentForm.getByLabel(portalCopy.customerCollectionAmountLabel).fill('10.00');
          await paymentButton.click();
          await memberPage.getByText(portalCopy.memberPaymentPending, { exact: true }).waitFor();
        } else {
          assert.equal(await paymentButton.count(), 0);
          for (const data of [
            { command: 'submitServiceRequest', requestId: 'wp25-hosted-request', kind: 'STATEMENT_COPY', details: 'Synthetic statement request' },
            { command: 'submitGrievance', caseId: 'wp25-hosted-grievance', category: 'SERVICE', description: 'Synthetic grievance request' },
            { command: 'initiatePayment', paymentRef: 'wp25-hosted-payment', targetRef: activeLoan.loanCode, amount: '10.00' },
          ]) {
            const denied = await hosted.request.post(api, { headers, data });
            assert.equal(denied.status(), 403);
            assert.equal((await denied.json()).error, 'NIDHI_DEMO_READ_ONLY');
          }
        }
        if (evidenceDir) {
          await memberPage.screenshot({
            path: join(evidenceDir, `hosted-member-${demoMode}-390.png`), animations: 'disabled',
            style: 'nextjs-portal { display: none; }',
          });
        }
        const loggedOut = await hosted.request.post(api, { headers, data: { command: 'logout' } });
        assert.equal(loggedOut.status(), 200);
        assert.equal((await hosted.request.get(api, { headers: { cookie: `${MEMBER_COOKIE_NAME}=${cookie.value}` } })).status(), 401);
        assert.equal((await hosted.request.get(loanStatementUrl)).status(), 401);
        if (demoMode === 'read_only') {
          const userId = 'e2e-checker-user';
          const invite = await prisma.$transaction(async (tx) => {
            // The local profile enrolled this account earlier. Exercise a hosted first enrollment.
            await tx.user.updateMany({ where: { id: userId, tenantId, appType }, data: { totpSecret: null } });
            await setNidhiDemoAccessExpiryInTx(tx, tenantId, userId, new Date(Date.now() + 30 * 60_000));
            return issueNidhiRecoveryTokenInTx(tx, { tenantId, userId, kind: 'invite', ttlMinutes: 5, issuedBy: null });
          });
          const hostedPassword = 'SyntheticHostedWp25Pass#2026';
          const resetData = { command: 'completeReset', identifier: 'e2e_checker', code: invite.code, newPassword: hostedPassword };
          const resetUrl = hostedOrigin + NIDHI_AUTH_RESET_COMMAND_PATH;
          const workspaceUrl = hostedOrigin + NIDHI_CUSTOMER_CONTEXT_PATH;
          const loginUrl = hostedOrigin + '/nidhi/login';
          async function prepareHostedLogin(password: string, code = '') {
            await gotoStable(memberPage, loginUrl);
            await memberPage.waitForSelector('form[data-hydrated="1"]');
            await memberPage.fill('#nidhi-username', 'e2e_checker');
            await memberPage.fill('#nidhi-password', password);
            await memberPage.fill('#nidhi-code', code);
          }
          await prepareHostedLogin(passwordPlain);
          await memberPage.click('button[type="submit"]');
          await memberPage.getByRole('alert').filter({ hasText: portalCopy.loginError }).waitFor();
          assert.equal((await hosted.request.get(workspaceUrl)).status(), 403);

          await gotoStable(memberPage, hostedOrigin + '/nidhi/reset-password');
          await memberPage.waitForSelector('form[data-hydrated="1"]');
          await memberPage.fill('#nidhi-rp-identifier', resetData.identifier);
          await memberPage.fill('#nidhi-rp-code', resetData.code);
          await memberPage.fill('#nidhi-rp-password', hostedPassword);
          const [setupResponse] = await Promise.all([
            memberPage.waitForResponse((response) => response.url() === resetUrl && response.request().method() === 'POST'),
            memberPage.click('button[type="submit"]'),
          ]);
          assert.equal(setupResponse.status(), 200);
          assert.match(setupResponse.headers()['cache-control'], /no-store/);
          const hostedSetupKey = memberPage.getByTestId('nidhi-invite-authenticator-key');
          await hostedSetupKey.waitFor();
          const hostedSecret = (await hostedSetupKey.innerText()).trim();
          assert.ok(hostedSecret);
          const pendingStaff = await prisma.user.findFirstOrThrow({
            where: { id: userId, tenantId, appType },
            select: { passwordHash: true, totpSecret: true }
          });
          assert.equal(pendingStaff.totpSecret, null);
          assert.equal(pendingStaff.passwordHash === passwordHash, true);
          assert.equal((await hosted.request.get(workspaceUrl)).status(), 403);

          const validEnrollmentCode = generateSync({ secret: hostedSecret });
          const wrongEnrollmentCode = `${validEnrollmentCode[0] === '0' ? '1' : '0'}${validEnrollmentCode.slice(1)}`;
          await memberPage.fill('#nidhi-rp-authenticator', wrongEnrollmentCode);
          const [deniedEnrollment] = await Promise.all([
            memberPage.waitForResponse((response) => response.url() === resetUrl && response.request().method() === 'POST'),
            memberPage.click('button[type="submit"]'),
          ]);
          assert.equal(deniedEnrollment.status(), 400);
          assert.equal((await deniedEnrollment.json()).error, 'NIDHI_AUTHENTICATOR_SETUP_FAILED');
          await memberPage.fill('#nidhi-rp-authenticator', generateSync({ secret: hostedSecret }));
          await memberPage.click('button[type="submit"]');
          await memberPage.getByRole('status').filter({ hasText: portalCopy.resetSuccessNotice }).waitFor();
          const enrolledStaff = await prisma.user.findFirstOrThrow({
            where: { id: userId, tenantId, appType },
            select: { totpSecret: true }
          });
          assert.equal(enrolledStaff.totpSecret === hostedSecret, true);
          assert.equal((await hosted.request.post(resetUrl, { headers, data: resetData })).status(), 400);
          const expiredInvite = await prisma.$transaction(async (tx) => {
            const issued = await issueNidhiRecoveryTokenInTx(tx, { tenantId, userId, kind: 'invite', ttlMinutes: 5, issuedBy: null });
            const where = { tenantId_key: { tenantId, key: `nidhi_recovery:${userId}` } };
            const saved = await tx.appSetting.findUniqueOrThrow({ where });
            await tx.appSetting.update({
              where, data: { value: JSON.stringify({ ...JSON.parse(saved.value), expiresAt: new Date(0).toISOString() }) },
            });
            return issued;
          });
          const deniedExpired = await hosted.request.post(resetUrl, { headers, data: { ...resetData, code: expiredInvite.code } });
          assert.equal(deniedExpired.status(), 400);
          assert.equal((await deniedExpired.json()).error, 'NIDHI_RECOVERY_CODE_EXPIRED');
          await prepareHostedLogin(hostedPassword);
          await memberPage.click('button[type="submit"]');
          await memberPage.getByRole('alert').filter({ hasText: portalCopy.loginError }).waitFor();
          assert.equal((await hosted.request.get(workspaceUrl)).status(), 403);

          await prepareHostedLogin(hostedPassword, generateSync({ secret: hostedSecret }));
          await Promise.all([
            memberPage.waitForURL(hostedOrigin + NIDHI_CUSTOMER_APP_PATH, { timeout: 60_000 }),
            memberPage.click('button[type="submit"]'),
          ]);
          const staffCookie = (await hosted.cookies()).find(({ name }) => name === 'next-auth.session-token');
          assert.ok(staffCookie?.secure && staffCookie.httpOnly && staffCookie.sameSite === 'Lax');
          const staffWorkspace = await hosted.request.get(workspaceUrl);
          assert.equal(staffWorkspace.status(), 200);
          assert.equal((await staffWorkspace.json()).data.isReadOnlyViewer, true);
          const profileMutation = await hosted.request.post(hostedOrigin + NIDHI_CUSTOMER_PROFILE_API_PATH, {
            headers, data: { command: 'changePassword', currentPassword: hostedPassword, newPassword: passwordPlain },
          });
          assert.equal(profileMutation.status(), 403);
          assert.equal((await profileMutation.json()).error, 'NIDHI_DEMO_READ_ONLY');
          if (evidenceDir) {
            await memberPage.screenshot({
              path: join(evidenceDir, 'wp26-hosted-staff-mfa-390.png'), animations: 'disabled',
              style: 'nextjs-portal { display: none; }',
            });
          }
          await prisma.$transaction((tx) => setNidhiDemoAccessExpiryInTx(tx, tenantId, userId, new Date(0)));
          assert.equal((await hosted.request.get(workspaceUrl)).status(), 403);
          await hosted.clearCookies();
          await prisma.$transaction(async (tx) => {
            await setNidhiDemoAccessExpiryInTx(tx, tenantId, userId, new Date(Date.now() + 30 * 60_000));
            await tx.user.updateMany({ where: { id: userId, tenantId, appType }, data: { status: 'inactive' } });
          });
          await prepareHostedLogin(hostedPassword, generateSync({ secret: hostedSecret }));
          await memberPage.click('button[type="submit"]');
          await memberPage.getByRole('alert').filter({ hasText: portalCopy.loginError }).waitFor();
          assert.equal((await hosted.request.get(workspaceUrl)).status(), 403);
        }
      } finally {
        await hosted.close();
        await stopHosted();
      }
    }
  } finally {
    await browser.close();
  }
});
