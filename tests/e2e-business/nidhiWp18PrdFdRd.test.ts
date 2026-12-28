import { seedApprovedShareCapital } from './helpers/shareholderFixtures';
import { buildSyntheticPolicySourceRegister, seedSyntheticDepositCompliance } from './helpers/policyFixtures';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import './helpers/apiClient';
import prisma from '../../lib/db';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import { nidhiPostingIntentRef } from '../../lib/accounting/nidhiLedger';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import { quoteNidhiCustomerDeposit } from '../../lib/nidhi/customerDeposits';
import {
  applyNidhiDepositAccount,
  approveNidhiDepositAccount,
  depositAccountAdmissionIntent,
  fixedDepositFundingDraft,
  fundNidhiFixedDeposit,
} from '../../lib/nidhi/deposits/accounts';
import {
  issueOrReprintFdCertificate,
  placeFdLien,
  rejectNidhiSettlement,
  releaseFdLien,
  substituteFdLienCollateral,
} from '../../lib/nidhi/deposits/fdLifecycle';
import {
  approveDepositProductRetirement,
  approveNidhiDepositLimits,
  approveNidhiDepositProduct,
  depositLimitsIntent,
  depositProductIntent,
  proposeDepositProductRetirement,
  proposeNidhiDepositLimits,
  proposeNidhiDepositProduct,
  quoteNidhiDeposit,
} from '../../lib/nidhi/deposits/products';
import {
  approveRdReschedule,
  getRdScheduleStatus,
  postNidhiRecurringReceipt,
  proposeRdReschedule,
  quoteNidhiRecurringReceipt,
} from '../../lib/nidhi/deposits/recurring';
import { quoteNidhiSettlement } from '../../lib/nidhi/deposits/settlement';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import {
  approveNidhiLendingPolicyTerms,
  proposeNidhiLendingPolicyTerms,
} from '../../lib/nidhi/lending';
import {
  approveLoanSchemeRetirement,
  approveNidhiLoanScheme,
  proposeLoanSchemeRetirement,
  proposeNidhiLoanScheme,
  reviewCanonicalLoanScheme,
  saveCanonicalLoanSchemeDraft,
} from '../../lib/nidhi/loanSchemes';
import {
  approveNidhiMembership,
  approveNidhiShareTerms,
  memberAdmissionIntent,
  proposeNidhiShareTerms,
  shareTermsIntent,
  submitNidhiMembership,
} from '../../lib/nidhi/membership/members';
import { nomineeRevisionIntent, proposeNidhiNominees, verifyNidhiNominees } from '../../lib/nidhi/membership/nominees';
import {
  allotNidhiShares,
  postNidhiShareSubscription,
  requestNidhiShares,
  shareAllotmentDraft,
  shareSubscriptionDraft,
} from '../../lib/nidhi/membership/shares';
import { type NidhiCommand } from '../../lib/nidhi/policy';
import {
  approveSandboxPolicyVersion,
  computeCanonicalPolicyDigest,
  proposeSandboxPolicyVersion,
  recordSandboxPolicyDecision,
} from '../../lib/nidhi/policyStore';

test('WP18 PRD, FD & RD migrated MySQL suite: loan/deposit schemes, retirement, FD certs/lien/reject, and RD overdue/reschedule', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');

  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'WP18 Nidhi Co', slug: 'wp18-nidhi' } });
  await prisma.tenantSubscription.create({
    data: { tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true },
  });
  const checker = await prisma.user.create({
    data: { tenantId, appType, role: 'superadmin', name: 'WP18 Checker', username: 'wp18-checker', phone: '0000000801' },
  });
  const branchA = await prisma.branch.create({
    data: { tenantId, name: 'Branch A', code: 'BR-A', superadminId: checker.id, enabledModules: '["microlending"]' },
  });
  const scope = { tenantId, appType, branchId: branchA.id };
  const maker = await prisma.user.create({
    data: { ...scope, role: 'admin', name: 'WP18 Maker', username: 'wp18-maker', phone: '0000000802' },
  });
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  const today = startOfBusinessDayUtc();
  const todayIso = today.toISOString().slice(0, 10);
  const sixMonthsAgo = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 6, today.getUTCDate()));
  const sixMonthsAgoIso = sixMonthsAgo.toISOString().slice(0, 10);
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, sixMonthsAgo));
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, today));

  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  const observedAt = new Date(Date.now() - 120_000);
  const validUntil = new Date(Date.now() + 3_600_000);
  const rules = Object.fromEntries(Array.from({ length: 13 }, (_, idx) => [`N${String(idx + 1).padStart(2, '0')}`, 'PASS' as const]));
  const policyVersion = await proposeSandboxPolicyVersion(makerActor, {
    versionCode: 'wp18-policy-v1',
    legalEntityRef: 'wp18-entity',
    legalRegime: 'synthetic-regime',
    evidenceHash: 'a'.repeat(64),
    appliesFrom: new Date(Date.now() - 400 * 86_400_000),
    appliesUntil: new Date(Date.now() + 30 * 86_400_000),
    sourceRegister: buildSyntheticPolicySourceRegister(),
  });
  await approveSandboxPolicyVersion(checkerActor, policyVersion.id, 'b'.repeat(64), { expectedCanonicalDigest: computeCanonicalPolicyDigest(policyVersion) });
  await seedSyntheticDepositCompliance(makerActor, checkerActor, today);

  const authorizeIntent = (command: NidhiCommand, subjectRef: string, decisionRef: string) =>
    recordSandboxPolicyDecision(makerActor, {
      decisionRef,
      command,
      subjectRef,
      facts: {
        tenantId,
        appType,
        branchId: branchA.id,
        ref: 'wp18-facts',
        command,
        subjectId: subjectRef,
        policyVersionId: policyVersion.id,
        observedAt,
        validUntil,
        existingObligation: true,
        rules,
      },
    });

  const bankAcc = await prisma.account.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: '1201' } } });
  const bankRecord = await prisma.bankAccount.create({
    data: { ...scope, name: 'WP18 Bank', bankName: 'Synthetic', accountNo: '0000000801', ledgerAccountId: bankAcc.id, openingAsOf: sixMonthsAgo },
  });
  const stmt = await prisma.bankStatement.create({
    data: { bankAccountId: bankRecord.id, fileName: 'wp18.csv', fileFormat: 'csv', statementFrom: sixMonthsAgo, statementTo: today, openingBalance: 0, closingBalance: 0, importedById: maker.id },
  });

  const limits = await proposeNidhiDepositLimits(makerActor, {
    policyVersionId: policyVersion.id,
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '12.5',
    maximumDepositLiability: '500000',
    evidenceHash: 'a'.repeat(64),
  });
  const limDec = await authorizeIntent('approveDepositLimits', limits.id, depositLimitsIntent(makerActor, limits));
  await approveNidhiDepositLimits(checkerActor, limits.id, limDec.id);

  const shTerms = await proposeNidhiShareTerms(makerActor, {
    policyVersionId: policyVersion.id,
    nominalValue: '10',
    minimumFdShares: 10,
    minimumRdShares: 1,
    minimumAge: 18,
    evidenceHash: 'e'.repeat(64),
  });
  const shTermsDec = await authorizeIntent('approveShareTerms', shTerms.id, shareTermsIntent(makerActor, shTerms));
  await approveNidhiShareTerms(checkerActor, shTerms.id, shTermsDec.id);

  const cust = await prisma.customer.create({
    data: {
      ...scope,
      customerCode: 'wp18-c1',
      name: 'Meenakshi Sundaram',
      phone: '9000001801',
      pan: 'ABCDE1801F',
      kycStatus: 'verified',
      kycVerifiedAt: today,
      kycVerifiedById: checker.id,
    },
  });
  const memApp = await submitNidhiMembership(makerActor, {
    customerId: cust.id,
    memberNumber: 'nm-wp18-1',
    applicantType: 'individual',
    dateOfBirth: '1988-05-10',
    evidenceHash: 'f'.repeat(64),
  });
  const memDec = await authorizeIntent('admitMember', memApp.id, memberAdmissionIntent(makerActor, memApp, shTerms));
  const m1 = await approveNidhiMembership(checkerActor, memApp.id, memDec.id);
  const nomInput = {
    revision: 'wp18-nom-1',
    effectiveFrom: '2020-01-01',
    evidenceHash: 'e'.repeat(64),
    nominees: [{ nomineeRef: 'nom-18-1', relationship: 'spouse', sharePct: '100.00', minor: false }],
  };
  const nom = await proposeNidhiNominees(makerActor, m1.id, nomInput);
  const nomDec = await authorizeIntent('verifyNominees', m1.id, nomineeRevisionIntent(makerActor, m1.id, nom));
  await verifyNidhiNominees(checkerActor, m1.id, nomInput.revision, nomDec.id);

  await seedApprovedShareCapital(makerActor, checkerActor, todayIso);
  const shReq = await requestNidhiShares(makerActor, { memberId: m1.id, shareCount: 15, idempotencyKey: 'wp18-sh-1' });
  const shSub = shareSubscriptionDraft(shReq, todayIso);
  const shSubDec = await authorizeIntent('allotShares', shSub.subjectRef, nidhiPostingIntentRef(makerActor, matrix, shSub));
  const shLine = await prisma.bankStatementLine.create({
    data: { statementId: stmt.id, postingDate: today, reference: shSub.sourceRef, description: 'Shares', debit: '0', credit: '150.00' },
  });
  await postNidhiShareSubscription(checkerActor, matrix, shReq.id, todayIso, shSubDec.id, shLine.id);
  const shAll = shareAllotmentDraft(shReq, todayIso, 'd'.repeat(64));
  const shAllDec = await authorizeIntent('allotShares', shAll.subjectRef, nidhiPostingIntentRef(makerActor, matrix, shAll));
  await allotNidhiShares(checkerActor, matrix, shReq.id, todayIso, 'd'.repeat(64), shAllDec.id);

  await t.test('US-PRD-001..005: Loan scheme approval/overlap/retirement & deposit retirement blocks new opening while preserving servicing', async () => {
    // Legacy V1 loan scheme helpers are permanently disabled under NIDHI-53A.
    await assert.rejects(
      proposeNidhiLoanScheme(makerActor, {
        code: 'wp18-gold',
        versionCode: 'v1',
        securityType: 'GOLD_ORNAMENTS',
        calculationRule: 'REDUCING_BALANCE',
        annualRatePct: '14.50',
        maxLtvPct: '80.00',
        minTenureMonths: 3,
        maxTenureMonths: 12,
        effectiveFrom: '2026-01-01',
        effectiveTo: '2026-12-31',
        evidenceHash: 'a'.repeat(64),
      }),
      /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/,
    );
    await assert.rejects(approveNidhiLoanScheme(checkerActor, 'legacy-id'), /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/);

    // Canonical loan scheme lifecycle: approve -> self-approval blocked -> overlap blocked -> retire.
    const goldTerms = await proposeNidhiLendingPolicyTerms(makerActor, {
      policyVersionId: policyVersion.id,
      collateralClass: 'GOLD',
      maxLtvPct: '75.00',
      maxTenureMonths: 12,
      maxRateSpreadPct: '5.00',
      memberExposureCap: '500000.00',
      maxValuationAgeDays: 30,
      evidenceHash: 'a'.repeat(64),
    });
    await approveNidhiLendingPolicyTerms(checkerActor, goldTerms.id, 'a'.repeat(64));

    const ls1Hash = createHash('sha256').update('wp18-gold-scheme-v1').digest('hex');
    const ls2Hash = createHash('sha256').update('wp18-gold-scheme-v2').digest('hex');
    const ls1 = await saveCanonicalLoanSchemeDraft(makerActor, {
      schemeCode: 'wp18-gold',
      name: 'WP18 Gold Scheme',
      lendingTermsId: goldTerms.id,
      collateralClass: 'GOLD',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-12-31',
      minPrincipal: '5000.00',
      maxPrincipal: '200000.00',
      minTenureMonths: 3,
      maxTenureMonths: 12,
      annualRatePct: '14.50',
      maxLtvPct: '75.00',
      pricingMethod: 'REDUCING_BALANCE_EQUAL_MONTH',
      evidenceHash: ls1Hash,
    });
    await reviewCanonicalLoanScheme(makerActor, { schemeVersionId: ls1.id, decision: 'SUBMIT' });
    await assert.rejects(
      reviewCanonicalLoanScheme(makerActor, { schemeVersionId: ls1.id, decision: 'APPROVE' }),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );
    await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: ls1.id, decision: 'APPROVE' });

    const ls2 = await saveCanonicalLoanSchemeDraft(makerActor, {
      schemeCode: 'wp18-gold',
      name: 'WP18 Gold Scheme Overlap',
      lendingTermsId: goldTerms.id,
      collateralClass: 'GOLD',
      effectiveFrom: '2026-06-01',
      effectiveTo: '2027-06-01',
      minPrincipal: '5000.00',
      maxPrincipal: '200000.00',
      minTenureMonths: 3,
      maxTenureMonths: 12,
      annualRatePct: '15.00',
      maxLtvPct: '75.00',
      pricingMethod: 'REDUCING_BALANCE_EQUAL_MONTH',
      evidenceHash: ls2Hash,
    });
    await reviewCanonicalLoanScheme(makerActor, { schemeVersionId: ls2.id, decision: 'SUBMIT' });
    await assert.rejects(
      reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: ls2.id, decision: 'APPROVE' }),
      /NIDHI_LOAN_SCHEME_OVERLAP/,
    );

    const retired = await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: ls1.id, decision: 'RETIRE' });
    assert.equal(retired.status, 'RETIRED');
    assert.equal(typeof proposeLoanSchemeRetirement, 'function');
    assert.equal(typeof approveLoanSchemeRetirement, 'function');

    const fdProd = await proposeNidhiDepositProduct(makerActor, {
      code: 'wp18-fd',
      kind: 'FD',
      versionCode: 'v1',
      effectiveFrom: sixMonthsAgoIso,
      effectiveTo: '2099-01-01',
      evidenceHash: 'e'.repeat(64),
      terms: {
        currency: 'INR',
        minimumMonths: 12,
        maximumMonths: 60,
        minimumAmount: '1000.00',
        maximumAmount: '500000.00',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '9.00' }],
        calculation: 'SIMPLE_ACTUAL_365',
        rounding: 'HALF_UP',
        contributionFrequency: 'LUMP_SUM',
        firstContribution: 'OPENING',
        payoutFrequency: 'MATURITY',
        monthEnd: 'CLAMP',
        calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
        partialContributions: false,
        earlyContributions: false,
        lateContributions: false,
        closurePolicyRef: 'cls-1',
        taxPolicyRef: 'tax-1',
        disclosureVersionRef: 'disc-1',
      },
    });
    const fdDec = await authorizeIntent('publishDepositProduct', fdProd.id, depositProductIntent(makerActor, fdProd, 'wp18-fd', 'FD'));
    await approveNidhiDepositProduct(checkerActor, fdProd.id, fdDec.id);

    const q = await quoteNidhiCustomerDeposit(makerActor, {
      productCode: 'wp18-fd',
      openedOn: todayIso,
      tenureMonths: 12,
      amount: '10000.00',
    });
    assert.ok(q.expiresAt.endsWith('T23:59:59.999Z'));

    // Retire deposit product -> blocks new quotes/openings cleanly
    const depRet = await proposeDepositProductRetirement(makerActor, {
      versionId: fdProd.id,
      effectiveFrom: todayIso,
      reason: 'Withdraw wp18-fd v1 from new sales',
      evidenceHash: 'd'.repeat(64),
    });
    await approveDepositProductRetirement(checkerActor, depRet.approvalId);
    await assert.rejects(
      quoteNidhiCustomerDeposit(makerActor, {
        productCode: 'wp18-fd',
        openedOn: todayIso,
        tenureMonths: 12,
        amount: '10000.00',
      }),
      /NIDHI_PRODUCT_RETIRED/,
    );
  });

  await t.test('US-FD-001..006: FD certificates (issue/reprint/amend), standalone lien & collateral substitution, and settlement reject', async () => {
    const fdProd2 = await proposeNidhiDepositProduct(makerActor, {
      code: 'wp18-fd2',
      kind: 'FD',
      versionCode: 'v1',
      effectiveFrom: sixMonthsAgoIso,
      effectiveTo: '2099-01-01',
      evidenceHash: 'e'.repeat(64),
      terms: {
        currency: 'INR',
        minimumMonths: 12,
        maximumMonths: 60,
        minimumAmount: '1000.00',
        maximumAmount: '500000.00',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '9.50' }],
        calculation: 'SIMPLE_ACTUAL_365',
        rounding: 'HALF_UP',
        contributionFrequency: 'LUMP_SUM',
        firstContribution: 'OPENING',
        payoutFrequency: 'MATURITY',
        monthEnd: 'CLAMP',
        calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
        partialContributions: false,
        earlyContributions: false,
        lateContributions: false,
        closurePolicyRef: 'cls-1',
        taxPolicyRef: 'tax-1',
        disclosureVersionRef: 'disc-1',
      },
    });
    const fdDec2 = await authorizeIntent('publishDepositProduct', fdProd2.id, depositProductIntent(makerActor, fdProd2, 'wp18-fd2', 'FD'));
    await approveNidhiDepositProduct(checkerActor, fdProd2.id, fdDec2.id);

    async function openAndFundFd(reqKey: string, amt: string) {
      const q = await quoteNidhiDeposit(makerActor, 'wp18-fd2', { openedOn: sixMonthsAgoIso, tenureMonths: 12, amount: amt });
      const app = await applyNidhiDepositAccount(makerActor, {
        memberId: m1.id,
        productCode: 'wp18-fd2',
        openedOn: sixMonthsAgoIso,
        tenureMonths: 12,
        amount: amt,
        quoteHash: q.quoteHash,
        requestKey: reqKey,
        evidenceHash: 'b'.repeat(64),
      });
      const admDec = await authorizeIntent('openDeposit', app.id, depositAccountAdmissionIntent(makerActor, app));
      await approveNidhiDepositAccount(checkerActor, app.id, admDec.id);
      const draft = fixedDepositFundingDraft(app);
      const fDec = await authorizeIntent('openDeposit', draft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, draft));
      const fLine = await prisma.bankStatementLine.create({
        data: { statementId: stmt.id, postingDate: sixMonthsAgo, reference: draft.sourceRef, description: 'FD fund', debit: '0', credit: amt },
      });
      return fundNidhiFixedDeposit(checkerActor, matrix, app.id, fDec.id, fLine.id);
    }

    const fd1 = await openAndFundFd('wp18-fd-acc-1', '20000.00');
    const fd2 = await openAndFundFd('wp18-fd-acc-2', '25000.00');

    // FD Certificate issue, reprint (same serial), and amend (new serial linking old)
    const c1 = await issueOrReprintFdCertificate(makerActor, { accountId: fd1.accountId, mode: 'ISSUE' });
    const c1Rep = await issueOrReprintFdCertificate(makerActor, { accountId: fd1.accountId, mode: 'REPRINT' });
    assert.equal(c1Rep.serialNumber, c1.serialNumber);
    assert.equal(c1Rep.reprintCount, 1);
    const c1Amend = await issueOrReprintFdCertificate(checkerActor, {
      accountId: fd1.accountId,
      mode: 'AMEND',
      amendmentReason: 'Corrected spelling on nominee schedule',
    });
    assert.notEqual(c1Amend.serialNumber, c1.serialNumber);
    assert.equal(c1Amend.amendedFromSerial, c1.serialNumber);

    // Standalone lien placement + collateral substitution from fd1 -> fd2
    await placeFdLien(checkerActor, {
      accountId: fd1.accountId,
      referenceId: 'wp18-lien-ref-1',
      amount: '15000.00',
      reason: 'Security pledge for term loan',
    });
    const subRes = await substituteFdLienCollateral(checkerActor, {
      fromAccountId: fd1.accountId,
      toAccountId: fd2.accountId,
      referenceId: 'wp18-lien-ref-1',
      reason: 'Collateral swapped to higher-principal FD2',
      evidenceHash: 'f'.repeat(64),
    });
    assert.equal(subRes.released.status, 'RELEASED');
    assert.equal(subRes.replacement.status, 'ACTIVE');
    assert.equal(subRes.replacement.accountId, fd2.accountId);
    await releaseFdLien(checkerActor, {
      accountId: fd2.accountId,
      referenceId: 'wp18-lien-ref-1-sub',
      reason: 'Loan settled early',
    });

    // Reject quoted settlement without mutating fd1 balance or status
    const qSettle = await quoteNidhiSettlement(makerActor, {
      accountId: fd1.accountId,
      requestKey: 'wp18-reject-settle',
      settlementType: 'PREMATURE_CLOSURE',
      requestedDate: todayIso,
      businessDate: todayIso,
      evidenceHash: 'e'.repeat(64),
      policyVersionId: policyVersion.id,
    });
    const rejected = await rejectNidhiSettlement(checkerActor, {
      settlementId: qSettle.id,
      reason: 'Member withdrew closure request',
    });
    assert.equal(rejected.status, 'REJECTED');
    const fd1Row = await prisma.nidhiDepositAccount.findUniqueOrThrow({ where: { id: fd1.accountId } });
    assert.equal(fd1Row.status, 'active');
  });

  await t.test('US-RD-001..005: RD schedule overdue status and Maker-Checker reschedule preserving paid history', async () => {
    const rdProd = await proposeNidhiDepositProduct(makerActor, {
      code: 'wp18-rd',
      kind: 'RD',
      versionCode: 'v1',
      effectiveFrom: sixMonthsAgoIso,
      effectiveTo: '2099-01-01',
      evidenceHash: 'e'.repeat(64),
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
        calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
        partialContributions: true,
        earlyContributions: true,
        lateContributions: true,
        closurePolicyRef: 'cls-1',
        taxPolicyRef: 'tax-1',
        disclosureVersionRef: 'disc-1',
      },
    });
    const rdDec = await authorizeIntent('publishDepositProduct', rdProd.id, depositProductIntent(makerActor, rdProd, 'wp18-rd', 'RD'));
    await approveNidhiDepositProduct(checkerActor, rdProd.id, rdDec.id);

    const qRd = await quoteNidhiDeposit(makerActor, 'wp18-rd', { openedOn: sixMonthsAgoIso, tenureMonths: 12, amount: '1000.00' });
    const rdApp = await applyNidhiDepositAccount(makerActor, {
      memberId: m1.id,
      productCode: 'wp18-rd',
      openedOn: sixMonthsAgoIso,
      tenureMonths: 12,
      amount: '1000.00',
      quoteHash: qRd.quoteHash,
      requestKey: 'wp18-rd-1',
      evidenceHash: 'b'.repeat(64),
    });
    const rdAdmDec = await authorizeIntent('openDeposit', rdApp.id, depositAccountAdmissionIntent(makerActor, rdApp));
    await approveNidhiDepositAccount(checkerActor, rdApp.id, rdAdmDec.id);

    const rdReceiptInput = {
      accountId: rdApp.id,
      requestKey: 'wp18-rd-rec-1',
      valueDate: sixMonthsAgoIso,
      amount: '1000.00',
      mode: 'BRANCH_CASH' as const,
    };
    const quotedRcpt = await quoteNidhiRecurringReceipt(makerActor, rdReceiptInput);
    const rcptDec = await authorizeIntent('acceptDeposit', rdApp.id, nidhiPostingIntentRef(makerActor, matrix, quotedRcpt.draft));
    await postNidhiRecurringReceipt(checkerActor, matrix, rdReceiptInput, rcptDec.id);

    const scheduleStatus = await getRdScheduleStatus(checkerActor, rdApp.id, todayIso, 0, '2.00');
    assert.equal(scheduleStatus[0]?.status, 'PAID');
    assert.ok(scheduleStatus.some((row) => row.status === 'OVERDUE' && row.overdueDays > 0));

    const firstUnpaidBefore = scheduleStatus.find((r) => r.status !== 'PAID')!;
    const reschReq = await proposeRdReschedule(makerActor, {
      accountId: rdApp.id,
      shiftDays: 10,
      reason: 'Regional holiday schedule grace extension',
      evidenceHash: 'd'.repeat(64),
    });
    await assert.rejects(approveRdReschedule(makerActor, reschReq.approvalId), /NIDHI_POLICY_AUTHORITY_DENIED/);
    const reschDone = await approveRdReschedule(checkerActor, reschReq.approvalId);
    assert.equal(reschDone.shiftedCount, 11);

    const scheduleAfter = await getRdScheduleStatus(checkerActor, rdApp.id, todayIso);
    assert.equal(scheduleAfter[0]?.status, 'PAID');
    assert.equal(scheduleAfter[0]?.dueDate, scheduleStatus[0]?.dueDate);
    assert.notEqual(scheduleAfter[1]?.dueDate, firstUnpaidBefore.dueDate);
  });
});
