import { seedApprovedShareCapital } from './helpers/shareholderFixtures';
import { buildSyntheticPolicySourceRegister, seedSyntheticDepositCompliance } from './helpers/policyFixtures';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import prisma from '../../lib/db';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import { nidhiPostingIntentRef, postNidhiSandboxEventInTx, runNidhiLedgerTransaction } from '../../lib/accounting/nidhiLedger';
import {
  approveNidhiPeriodChange,
  reconcileNidhiLedgerDay,
  requestNidhiPeriodChange,
} from '../../lib/accounting/nidhiLedgerControls';
import {
  approveNidhiFyCarryForward,
  approveNidhiManualVoucher,
  createNidhiCoaAccount,
  deactivateNidhiCoaAccount,
  proposeNidhiManualVoucher,
  rejectNidhiManualVoucher,
  requestNidhiFyCarryForward,
  runAutoSubledgerReconciliation,
} from '../../lib/accounting/nidhiManualVoucher';
import { buildNidhiFinancialStatements } from '../../lib/accounting/nidhiStatements';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import {
  applyNidhiDepositAccount,
  approveNidhiDepositAccount,
  depositAccountAdmissionIntent,
  fixedDepositFundingDraft,
  fundNidhiFixedDeposit,
} from '../../lib/nidhi/deposits/accounts';
import { runNidhiDepositAccrualBatch } from '../../lib/nidhi/deposits/accrualBatch';
import { readNidhiDepositAccrualPage } from '../../lib/nidhi/deposits/accrual';
import { DepositDecimal } from '../../lib/nidhi/deposits/terms';
import {
  approveNidhiDepositLimits,
  approveNidhiDepositProduct,
  depositLimitsIntent,
  depositProductIntent,
  proposeNidhiDepositLimits,
  proposeNidhiDepositProduct,
  quoteNidhiDeposit,
} from '../../lib/nidhi/deposits/products';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import {
  approveNidhiMembership,
  approveNidhiShareTerms,
  memberAdmissionIntent,
  proposeNidhiShareTerms,
  shareTermsIntent,
  submitNidhiMembership,
} from '../../lib/nidhi/membership/members';
import {
  nomineeRevisionIntent,
  proposeNidhiNominees,
  verifyNidhiNominees,
} from '../../lib/nidhi/membership/nominees';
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

test('WP15 GL & INT migrated MySQL controls: CoA, manual vouchers, reconciliation, FY carry-forward, and accrual batch', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');

  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'WP15 GL INT Ledger', slug: 'wp15-gl-int' } });
  await prisma.tenantSubscription.create({
    data: { tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true },
  });
  const checker = await prisma.user.create({
    data: { tenantId, appType, role: 'superadmin', name: 'WP15 Checker', username: 'wp15-checker', phone: '0000000401' },
  });
  const branch = await prisma.branch.create({
    data: { tenantId, name: 'Main Branch', superadminId: checker.id, enabledModules: '["microlending"]' },
  });
  const scope = { tenantId, appType, branchId: branch.id };
  const maker = await prisma.user.create({
    data: { ...scope, role: 'admin', name: 'WP15 Maker', username: 'wp15-maker', phone: '0000000402' },
  });
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  const today = startOfBusinessDayUtc();
  const todayIso = today.toISOString().slice(0, 10);
  const currentFyStart = today.getUTCMonth() >= 3 ? today.getUTCFullYear() : today.getUTCFullYear() - 1;
  const priorMonthDate = new Date(Date.UTC(currentFyStart, 2, 15)); // Always March 15 of the previous FY (e.g. FY2025-26)
  const priorIso = priorMonthDate.toISOString().slice(0, 10);

  await prisma.$transaction(async (tx) => {
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, today);
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, priorMonthDate);
  });

  const fyStart = priorMonthDate.getUTCMonth() >= 3 ? priorMonthDate.getUTCFullYear() : priorMonthDate.getUTCFullYear() - 1;
  const priorFy = `FY${fyStart}-${String((fyStart + 1) % 100).padStart(2, '0')}`;

  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  const observedAt = new Date(Date.now() - 120_000);
  const validUntil = new Date(Date.now() + 3_600_000);
  const rules = Object.fromEntries(Array.from({ length: 13 }, (_, idx) => [`N${String(idx + 1).padStart(2, '0')}`, 'PASS' as const]));
  const policyVersion = await proposeSandboxPolicyVersion(makerActor, {
    versionCode: 'wp15-policy-v1',
    legalEntityRef: 'wp15-entity',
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
        ...scope,
        ref: 'wp15-facts',
        command,
        subjectId: subjectRef,
        policyVersionId: policyVersion.id,
        observedAt,
        validUntil,
        existingObligation: true,
        rules,
      },
    });

  await t.test('US-GL-001 & US-GL-003: CoA uniqueness, delete guard, and maker-checker manual vouchers', async () => {
    const incAcc = await createNidhiCoaAccount(makerActor, {
      code: '4901',
      name: 'Other Operating Income',
      classType: 'income',
      subType: 'fee_income',
    });
    const expAcc = await createNidhiCoaAccount(makerActor, {
      code: '5901',
      name: 'Audit & Legal Expense',
      classType: 'expense',
      subType: 'operating_expense',
    });
    const unusedAcc = await createNidhiCoaAccount(makerActor, {
      code: '5909',
      name: 'Temporary Dormant Expense',
      classType: 'expense',
      subType: 'operating_expense',
    });
    await assert.rejects(
      createNidhiCoaAccount(makerActor, { code: '4901', name: 'Dup Code', classType: 'income' }),
      /NIDHI_COA_CODE_DUPLICATE/,
    );
    const deactivated = await deactivateNidhiCoaAccount(checkerActor, unusedAcc.id, 'Unused code cleanup');
    assert.equal(deactivated.isActive, false);

    await assert.rejects(
      proposeNidhiManualVoucher(makerActor, {
        entryDate: priorIso,
        voucherRef: 'mv-unbalanced',
        reason: 'Bad lines',
        evidenceHash: 'c'.repeat(64),
        lines: [
          { accountId: expAcc.id, debit: '500.00', credit: '0.00' },
          { accountId: incAcc.id, debit: '0.00', credit: '400.00' },
        ],
      }),
      /UNBALANCED_JOURNAL/,
    );

    const bankAcc = await prisma.account.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: '1201' } } });
    const proposed = await proposeNidhiManualVoucher(makerActor, {
      entryDate: priorIso,
      voucherRef: 'mv-fee-001',
      reason: 'Recognize advisory fee voucher',
      evidenceHash: 'c'.repeat(64),
      lines: [
        { accountId: bankAcc.id, debit: '2500.00', credit: '0.00' },
        { accountId: incAcc.id, debit: '0.00', credit: '2500.00' },
      ],
    });
    assert.equal(proposed.controlOverride, true);
    await assert.rejects(approveNidhiManualVoucher(makerActor, proposed.approvalId), /NIDHI_POLICY_AUTHORITY_DENIED/);

    const approved = await approveNidhiManualVoucher(checkerActor, proposed.approvalId);
    assert.equal(approved.entry.status, 'posted');
    assert.equal(approved.replayed, false);
    const replayApproved = await approveNidhiManualVoucher(checkerActor, proposed.approvalId);
    assert.equal(replayApproved.replayed, true);

    await assert.rejects(
      deactivateNidhiCoaAccount(checkerActor, incAcc.id, 'Attempt delete posted CoA'),
      /NIDHI_COA_REFERENCED_IN_JOURNAL/,
    );

    const rejectedDraft = await proposeNidhiManualVoucher(makerActor, {
      entryDate: priorIso,
      voucherRef: 'mv-rej-002',
      reason: 'Draft to reject',
      evidenceHash: 'd'.repeat(64),
      lines: [
        { accountId: expAcc.id, debit: '500.00', credit: '0.00' },
        { accountId: incAcc.id, debit: '0.00', credit: '500.00' },
      ],
    });
    const rej = await rejectNidhiManualVoucher(checkerActor, rejectedDraft.approvalId, 'Insufficient voucher proof');
    assert.equal(rej.status, 'rejected');

    const allAcc = await prisma.account.findMany({ where: { tenantId, isActive: true, deletedAt: null } });
    const sums = await prisma.journalLine.groupBy({
      by: ['accountId'],
      where: { entry: { ...scope, status: 'posted' } },
      _sum: { debit: true, credit: true },
    });
    const stmt = buildNidhiFinancialStatements(
      allAcc,
      sums.map((s) => ({ accountId: s.accountId, debit: (s._sum.debit ?? 0).toString(), credit: (s._sum.credit ?? 0).toString() })),
    );
    assert.equal(stmt.trialBalance.isBalanced, true);
    assert.equal(stmt.profitAndLoss.netSurplus, '2500.00');
    assert.equal(stmt.balanceSheet.isBalanced, true);
  });

  await t.test('US-GL-005 & US-GL-007: Auto subledger reconciliation, closed-period rejection, and idempotent FY carry-forward', async () => {
    const cleanDay = await runAutoSubledgerReconciliation(checkerActor, priorIso);
    assert.equal(cleanDay.held, false);

    const cashAcc = await prisma.account.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: '1101' } } });
    const badDay = await reconcileNidhiLedgerDay(checkerActor, priorIso, [
      { accountId: cashAcc.id, reference: 'corrupt-snap', netDebit: '999.00' },
    ]);
    assert.equal(badDay.held, true);
    assert.equal(badDay.checks.some((c) => c.accountId === cashAcc.id && !c.matches), true);

    const recleared = await runAutoSubledgerReconciliation(checkerActor, priorIso);
    assert.equal(recleared.held, false);

    await assert.rejects(
      requestNidhiFyCarryForward(makerActor, priorFy, 'Close FY check'),
      /NIDHI_FY_OPEN_PERIODS_EXIST/,
    );

    const fyPeriods = await prisma.accountingPeriod.findMany({
      where: { tenantId, appType, fiscalYear: priorFy, status: 'open' },
      orderBy: { periodKey: 'asc' },
    });
    for (const p of fyPeriods) {
      const closeReq = await requestNidhiPeriodChange(makerActor, p.periodKey, 'close', `Close ${p.periodKey}`);
      await approveNidhiPeriodChange(checkerActor, p.periodKey, 'close', closeReq.id);
    }

    const incAcc = await prisma.account.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: '4901' } } });
    const bankAcc = await prisma.account.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: '1201' } } });
    await assert.rejects(
      proposeNidhiManualVoucher(makerActor, {
        entryDate: priorIso,
        voucherRef: 'mv-closed-period',
        reason: 'Must reject',
        evidenceHash: 'e'.repeat(64),
        lines: [
          { accountId: bankAcc.id, debit: '100.00', credit: '0.00' },
          { accountId: incAcc.id, debit: '0.00', credit: '100.00' },
        ],
      }),
      /NIDHI_LEDGER_PERIOD_CLOSED/,
    );

    const cfReq = await requestNidhiFyCarryForward(makerActor, priorFy, 'FY carry-forward');
    const cfDone = await approveNidhiFyCarryForward(checkerActor, cfReq.id);
    assert.equal(cfDone.replayed, false);
    assert.equal(cfDone.netSurplus, '2500.00');
    const cfReplay = await approveNidhiFyCarryForward(checkerActor, cfReq.id);
    assert.equal(cfReplay.replayed, true);
  });

  await t.test('US-INT-003: Deposit accrual batch isolates per-account failures and skips duplicates on retry', async () => {
    const shareTerms = await proposeNidhiShareTerms(makerActor, {
      policyVersionId: policyVersion.id,
      nominalValue: '10',
      minimumFdShares: 10,
      minimumRdShares: 1,
      minimumAge: 18,
      evidenceHash: 'c'.repeat(64),
    });
    const shareTermsDec = await authorizeIntent('approveShareTerms', shareTerms.id, shareTermsIntent(makerActor, shareTerms));
    await approveNidhiShareTerms(checkerActor, shareTerms.id, shareTermsDec.id);

    const customer = await prisma.customer.create({
      data: { ...scope, customerCode: 'wp15-cif-001', name: 'Batch Test Member', phone: '0000000499' },
    });
    const memberApp = await submitNidhiMembership(makerActor, {
      customerId: customer.id,
      memberNumber: 'wp15-member-001',
      applicantType: 'individual',
      dateOfBirth: '1980-02-29',
      evidenceHash: 'd'.repeat(64),
    });
    const memDec = await authorizeIntent('admitMember', memberApp.id, memberAdmissionIntent(makerActor, memberApp, shareTerms));
    await prisma.customer.update({
      where: { id: customer.id },
      data: { kycStatus: 'verified', kycVerifiedById: checker.id, kycVerifiedAt: new Date() },
    });
    const member = await approveNidhiMembership(checkerActor, memberApp.id, memDec.id);

    const nomineeData = {
      revision: 'wp15-nom-1',
      effectiveFrom: '2020-01-01',
      evidenceHash: 'e'.repeat(64),
      nominees: [{ nomineeRef: 'wp15-nominee', relationship: 'relative', sharePct: '100.00', minor: false }],
    };
    const nominees = await proposeNidhiNominees(makerActor, member.id, nomineeData);
    const nomDec = await authorizeIntent('verifyNominees', member.id, nomineeRevisionIntent(makerActor, member.id, nominees));
    await verifyNidhiNominees(checkerActor, member.id, nomineeData.revision, nomDec.id);

    await seedApprovedShareCapital(makerActor, checkerActor, todayIso);
    const shareReq = await requestNidhiShares(makerActor, {
      memberId: member.id,
      shareCount: 10,
      idempotencyKey: 'wp15-share-sub-1',
    });
    const bankAcc = await prisma.account.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: '1201' } } });
    const bankRecord = await prisma.bankAccount.create({
      data: { ...scope, name: 'WP15 Bank', bankName: 'Synthetic', accountNo: '0000000401', ledgerAccountId: bankAcc.id, openingAsOf: priorMonthDate },
    });
    const stmt = await prisma.bankStatement.create({
      data: { bankAccountId: bankRecord.id, fileName: 'wp15.csv', fileFormat: 'csv', statementFrom: priorMonthDate, statementTo: today, openingBalance: 0, closingBalance: 0, importedById: maker.id },
    });

    const shFunding = shareSubscriptionDraft(shareReq, todayIso);
    const shFundDec = await authorizeIntent('allotShares', shFunding.subjectRef, nidhiPostingIntentRef(makerActor, matrix, shFunding));
    const shBankLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: shFunding.sourceRef, description: 'Share sub', debit: '0', credit: '100.00' },
    });
    await postNidhiShareSubscription(checkerActor, matrix, shareReq.id, todayIso, shFundDec.id, shBankLine.id);

    const resolution = 'f'.repeat(64);
    const shAllot = shareAllotmentDraft(shareReq, todayIso, resolution);
    const shAllotDec = await authorizeIntent('allotShares', shAllot.subjectRef, nidhiPostingIntentRef(makerActor, matrix, shAllot));
    await allotNidhiShares(checkerActor, matrix, shareReq.id, todayIso, resolution, shAllotDec.id);

    const depLimits = await proposeNidhiDepositLimits(makerActor, {
      policyVersionId: policyVersion.id,
      minimumFdMonths: 6,
      minimumRdMonths: 12,
      maximumMonths: 60,
      maximumRate: '12.5',
      maximumDepositLiability: '500000',
      evidenceHash: 'a'.repeat(64),
    });
    const depLimDec = await authorizeIntent('approveDepositLimits', depLimits.id, depositLimitsIntent(makerActor, depLimits));
    await approveNidhiDepositLimits(checkerActor, depLimits.id, depLimDec.id);

    const baseTerms = {
      currency: 'INR' as const,
      minimumMonths: 12,
      maximumMonths: 60,
      minimumAmount: '1000.00',
      maximumAmount: '1000000.00',
      rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '1000.00', maxAmount: '1000000.00', annualRate: '10.25' }],
      calculation: 'SIMPLE_ACTUAL_365' as const,
      rounding: 'HALF_UP' as const,
      contributionFrequency: 'LUMP_SUM' as const,
      firstContribution: 'OPENING' as const,
      payoutFrequency: 'MATURITY' as const,
      monthEnd: 'CLAMP' as const,
      calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE' as const, contributionHolidays: 'INCLUDE' as const },
      partialContributions: false,
      earlyContributions: false,
      lateContributions: false,
      closurePolicyRef: 'cls-1',
      taxPolicyRef: 'tax-1',
      disclosureVersionRef: 'disc-1',
    };

    const openedDate = new Date(today.getTime() - 2 * 86_400_000);
    const openedOn = openedDate.toISOString().slice(0, 10);
    await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, openedDate));
    // Re-open openedDate's period if it happened to fall in priorFy that we closed above
    await prisma.accountingPeriod.updateMany({
      where: { tenantId, appType, periodKey: openedOn.slice(0, 7) },
      data: { status: 'open', closedAt: null, closedById: null },
    });

    const fdProd = await proposeNidhiDepositProduct(makerActor, {
      code: 'wp15-fd-batch',
      kind: 'FD',
      versionCode: 'v1',
      effectiveFrom: openedOn,
      effectiveTo: '2099-01-01',
      evidenceHash: 'e'.repeat(64),
      terms: baseTerms,
    });
    const fdPubDec = await authorizeIntent('publishDepositProduct', fdProd.id, depositProductIntent(makerActor, fdProd, 'wp15-fd-batch', 'FD'));
    await approveNidhiDepositProduct(checkerActor, fdProd.id, fdPubDec.id);

    const eqMonthsProd = await proposeNidhiDepositProduct(makerActor, {
      code: 'wp15-fd-eqm',
      kind: 'FD',
      versionCode: 'v1',
      effectiveFrom: openedOn,
      effectiveTo: '2099-01-01',
      evidenceHash: 'e'.repeat(64),
      terms: {
        ...baseTerms,
        calculation: 'SIMPLE_EQUAL_MONTHS',
        payoutFrequency: 'MONTHLY',
      },
    });
    const eqPubDec = await authorizeIntent('publishDepositProduct', eqMonthsProd.id, depositProductIntent(makerActor, eqMonthsProd, 'wp15-fd-eqm', 'FD'));
    await approveNidhiDepositProduct(checkerActor, eqMonthsProd.id, eqPubDec.id);

    const qFd = await quoteNidhiDeposit(makerActor, 'wp15-fd-batch', { openedOn, tenureMonths: 12, amount: '50000.00' });
    const fdAcc = await applyNidhiDepositAccount(makerActor, {
      memberId: member.id,
      productCode: 'wp15-fd-batch',
      openedOn,
      tenureMonths: 12,
      amount: '50000.00',
      quoteHash: qFd.quoteHash,
      requestKey: 'wp15-fd-acc-1',
      evidenceHash: 'b'.repeat(64),
    });
    const fdAdmDec = await authorizeIntent('openDeposit', fdAcc.id, depositAccountAdmissionIntent(makerActor, fdAcc));
    await approveNidhiDepositAccount(checkerActor, fdAcc.id, fdAdmDec.id);

    const fdDraft = fixedDepositFundingDraft(fdAcc);
    const fdFundDec = await authorizeIntent('openDeposit', fdDraft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, fdDraft));
    const fdBankLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: openedDate, reference: fdDraft.sourceRef, description: 'FD fund', debit: '0', credit: '50000.00' },
    });
    await fundNidhiFixedDeposit(checkerActor, matrix, fdAcc.id, fdFundDec.id, fdBankLine.id);

    // Second funded active FD with SIMPLE_EQUAL_MONTHS: non-boundary accrual date fails cleanly with NIDHI_DEPOSIT_ACCRUAL_BOUNDARY
    const qFd2 = await quoteNidhiDeposit(makerActor, 'wp15-fd-eqm', { openedOn, tenureMonths: 12, amount: '20000.00' });
    const fdAcc2 = await applyNidhiDepositAccount(makerActor, {
      memberId: member.id,
      productCode: 'wp15-fd-eqm',
      openedOn,
      tenureMonths: 12,
      amount: '20000.00',
      quoteHash: qFd2.quoteHash,
      requestKey: 'wp15-fd-acc-2',
      evidenceHash: 'b'.repeat(64),
    });
    const fd2AdmDec = await authorizeIntent('openDeposit', fdAcc2.id, depositAccountAdmissionIntent(makerActor, fdAcc2));
    await approveNidhiDepositAccount(checkerActor, fdAcc2.id, fd2AdmDec.id);

    const fd2Draft = fixedDepositFundingDraft(fdAcc2);
    const fd2FundDec = await authorizeIntent('openDeposit', fd2Draft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, fd2Draft));
    const fd2BankLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: openedDate, reference: fd2Draft.sourceRef, description: 'FD2 fund', debit: '0', credit: '20000.00' },
    });
    await fundNidhiFixedDeposit(checkerActor, matrix, fdAcc2.id, fd2FundDec.id, fd2BankLine.id);

    const dryBatch = await runNidhiDepositAccrualBatch(checkerActor, matrix, { through: todayIso, dryRun: true });
    assert.equal(dryBatch.totalActiveChecked, 2);
    assert.equal(dryBatch.quoted.length, 1);
    assert.equal(dryBatch.quoted[0]?.accountId, fdAcc.id);
    assert.equal(dryBatch.failed.length, 1);
    assert.equal(dryBatch.failed[0]?.accountId, fdAcc2.id);
    assert.match(dryBatch.failed[0]?.error ?? '', /NIDHI_DEPOSIT_ACCRUAL_BOUNDARY/);

    const accrDec = await authorizeIntent(
      'payInterest',
      fdAcc.id,
      nidhiPostingIntentRef(makerActor, matrix, {
        kind: 'interest_accrued',
        sourceRef: `deposit-accrual-${fdAcc.id}-${todayIso}`,
        sequence: 1,
        businessDate: todayIso,
        subjectRef: fdAcc.id,
        components: { interest: dryBatch.quoted[0]!.amount },
      }),
    );

    const execBatch = await runNidhiDepositAccrualBatch(checkerActor, matrix, {
      through: todayIso,
      dryRun: false,
      accountDecisions: { [fdAcc.id]: accrDec.id },
    });
    assert.equal(execBatch.posted.length, 1);
    assert.equal(execBatch.failed.length, 1);

    const retryBatch = await runNidhiDepositAccrualBatch(checkerActor, matrix, { through: todayIso, dryRun: false });
    assert.equal(retryBatch.posted.length, 0);
    assert.equal(retryBatch.skippedAlreadyPosted.length, 1);
    assert.equal(retryBatch.skippedAlreadyPosted[0]?.accountId, fdAcc.id);

    const scaleCount = 305;
    const scaleIds = Array.from({ length: scaleCount }, (_, index) => 'wp15-scale-' + String(index + 1).padStart(4, '0'));
    await prisma.nidhiDepositAccount.createMany({
      data: scaleIds.map((id) => ({
        ...scope, id, accountNumber: id, requestKey: id, status: 'active', kind: 'FD',
        memberProfileId: member.id, productVersionId: fdAcc.productVersionId, shareTermsId: fdAcc.shareTermsId,
        eligibleShareCount: fdAcc.eligibleShareCount, openedOn: fdAcc.openedOn, maturityDate: fdAcc.maturityDate,
        tenureMonths: fdAcc.tenureMonths, contractedAmount: fdAcc.contractedAmount, annualRate: fdAcc.annualRate,
        quoteHash: fdAcc.quoteHash, evidenceHash: fdAcc.evidenceHash, nomineeRevision: fdAcc.nomineeRevision,
        makerId: maker.id, checkerId: checker.id, approvedAt: openedDate,
      })),
    });

    const decisions: Record<string, string> = {};
    // Independent benchmark, two days of 10.25% actual/365 on INR 50,000, rounded per account.
    const amount = new DepositDecimal('50000').times('0.1025').times(2).div(365).toFixed(2);
    assert.equal(amount, '28.08');
    for (const id of scaleIds) {
      const funding = fixedDepositFundingDraft({ ...fdAcc, id });
      const fundingDecision = await authorizeIntent('openDeposit', id, nidhiPostingIntentRef(makerActor, matrix, funding));
      const line = await prisma.bankStatementLine.create({
        data: { statementId: stmt.id, postingDate: openedDate, reference: funding.sourceRef,
          description: 'Synthetic scale funding', debit: '0', credit: '50000.00' },
      });
      await runNidhiLedgerTransaction(async (tx) => {
        const { event } = await postNidhiSandboxEventInTx(tx, checkerActor, matrix, {
          ...funding, decisionId: fundingDecision.id, settlementLineId: line.id,
        });
        await tx.nidhiDepositContribution.create({
          data: { ...scope, accountId: id, requestKey: 'scale-funding', amount: '50000.00', valueDate: openedDate, eventId: event.id },
        });
      });
      const draft = { kind: 'interest_accrued' as const, subjectRef: id, businessDate: todayIso,
        sourceRef: ['deposit-accrual', id, todayIso].join('-'), sequence: 1, components: { interest: amount } };
      decisions[id] = (await authorizeIntent('payInterest', id, nidhiPostingIntentRef(makerActor, matrix, draft))).id;
    }

    const pageSizes: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await readNidhiDepositAccrualPage(checkerActor, todayIso, cursor);
      pageSizes.push(page.rows.length);
      cursor = page.next;
    } while (cursor !== undefined);
    assert.deepEqual(pageSizes, [100, 100, 100, 7]);

    const expected = new DepositDecimal(amount).times(scaleCount + 1).toFixed(2);
    const scalePreview = await runNidhiDepositAccrualBatch(checkerActor, matrix, { through: todayIso, dryRun: true });
    assert.equal(scalePreview.totalActiveChecked, scaleCount + 2);
    assert.equal(scalePreview.quoted.length, scaleCount);
    assert.equal(scalePreview.failed.length, 1);
    assert.equal(scalePreview.reconciledTotalAmount, expected);
    assert.equal(await prisma.nidhiDepositAccrual.count({ where: { ...scope, through: today } }), 1);

    // Race approved work across the page boundary, then post the remaining approved accounts.
    const raceDecisions = Object.fromEntries(scaleIds.slice(98, 102).map((id) => [id, decisions[id]]));
    const [firstRun, secondRun] = await Promise.all([
      runNidhiDepositAccrualBatch(checkerActor, matrix, { through: todayIso, accountDecisions: raceDecisions }),
      runNidhiDepositAccrualBatch(checkerActor, matrix, { through: todayIso, accountDecisions: raceDecisions }),
    ]);
    assert.equal(firstRun.posted.length + secondRun.posted.length, 4);
    for (const run of [firstRun, secondRun]) {
      assert.equal(run.failed.length, 1);
      assert.equal(run.reconciledTotalAmount, new DepositDecimal(amount).times(5).toFixed(2));
    }

    const scalePosted = await runNidhiDepositAccrualBatch(checkerActor, matrix, { through: todayIso, accountDecisions: decisions });
    assert.equal(scalePosted.posted.length, scaleCount - 4);
    assert.equal(scalePosted.failed.length, 1);
    assert.equal(scalePosted.reconciledTotalAmount, expected);
    const scaleRetry = await runNidhiDepositAccrualBatch(checkerActor, matrix, { through: todayIso, accountDecisions: decisions });
    assert.equal(scaleRetry.posted.length, 0);
    assert.equal(scaleRetry.skippedAlreadyPosted.length, scaleCount + 1);
    assert.equal(scaleRetry.reconciledTotalAmount, expected);

    const ledger = await prisma.nidhiDepositAccrual.findMany({
      where: { ...scope, through: today },
      select: { accountId: true, eventId: true, amount: true,
        event: { select: { journalEntryId: true, journal: { select: { totalDebit: true, totalCredit: true } } } } },
    });
    assert.equal(ledger.length, scaleCount + 1);
    assert.equal(new Set(ledger.map((row) => row.accountId)).size, scaleCount + 1);
    assert.equal(new Set(ledger.map((row) => row.eventId)).size, scaleCount + 1);
    assert.equal(new Set(ledger.map((row) => row.event.journalEntryId)).size, scaleCount + 1);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, businessDate: today, kind: 'interest_accrued' } }), scaleCount + 1);
    for (const row of ledger) {
      assert.equal(row.amount.toFixed(2), amount);
      assert.equal(row.event.journal.totalDebit.toFixed(2), amount);
      assert.equal(row.event.journal.totalCredit.toFixed(2), amount);
    }
    assert.equal(ledger.reduce((sum, row) => sum.plus(row.amount), new DepositDecimal(0)).toFixed(2), expected);
    t.diagnostic('Accrual scale evidence. ' + pageSizes.join('/') + ' rows per page, ' + ledger.length +
      ' unique accruals and balanced journals, INR ' + expected + ', and zero retry postings.');
  });
});
