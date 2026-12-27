import assert from 'node:assert/strict';
import { test } from 'node:test';
import './helpers/apiClient';
import prisma from '../../lib/db';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import {
  creditSavingsInterest,
  freezeOrCloseSavingsAccount,
  listSavingsAccounts,
  openSavingsAccount,
  postSavingsDeposit,
  reconcileSavingsControlBalance,
  withdrawSavings,
} from '../../lib/nidhi/deposits/savingsAccount';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import {
  getMemberPortalOverview,
  resolveMemberGrievance,
  reviewMemberServiceRequest,
  submitMemberGrievance,
  submitMemberGrievanceWithEvidence,
  submitMemberServiceRequest,
} from '../../lib/nidhi/memberPortal';
import { readEncryptedEvidence } from '../../lib/nidhi/evidenceStorage';
import {
  authenticateMemberPortal, checkMemberLoginLimit, enrollMemberPortalCredential,
  resolveMemberPortalSession, revokeMemberPortalCredential, revokeMemberPortalSession,
} from '../../lib/nidhi/memberPortalAuth';
import { initiateMemberSandboxPayment, MEMBER_SANDBOX_PAYMENT_FLAG } from '../../lib/nidhi/memberPortalPayments';
import { getMemberAccountStatement, memberStatementDownloadsEnabled } from '../../lib/nidhi/memberPortalStatements';

test('WP23 SAV & PORT migrated MySQL suite: savings lifecycle, interest cap, freeze/close, member portal scoping & requests', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');

  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'WP23 Nidhi Co', slug: 'wp23-nidhi' } });
  await prisma.tenantSubscription.create({
    data: { tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true },
  });
  const checker = await prisma.user.create({
    data: { tenantId, appType, role: 'superadmin', name: 'WP23 Checker', username: 'wp23-checker', phone: '0000001301' },
  });
  const branchA = await prisma.branch.create({
    data: { tenantId, name: 'Branch A', code: 'BR-A', superadminId: checker.id, enabledModules: '["microlending"]' },
  });
  const scope = { tenantId, appType, branchId: branchA.id };
  const maker = await prisma.user.create({
    data: { ...scope, role: 'admin', name: 'WP23 Maker', username: 'wp23-maker', phone: '0000001302' },
  });
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  const today = startOfBusinessDayUtc();
  const todayIso = today.toISOString().slice(0, 10);
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, today));
  const { sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  const customer = await prisma.customer.create({
    data: {
      ...scope,
      customerCode: 'CUST-WP23-1',
      name: 'WP23 Member',
      phone: '9999900023',
      address: 'Chennai',
      status: 'active',
    },
  });
  const member = await prisma.nidhiMemberProfile.create({
    data: {
      ...scope,
      customerId: customer.id,
      memberNumber: 'MEM-WP23-01',
      membershipStatus: 'approved',
      dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
      evidenceHash: 'c'.repeat(64),
      makerId: maker.id,
      checkerId: checker.id,
      joinedAt: today,
    },
  });

  await t.test('SAV-001..005: cheque-facility prohibition, uncleared deposit block, withdrawal cap, capped interest, freeze & close', async () => {
    await assert.rejects(
      () =>
        openSavingsAccount(makerActor, {
          memberProfileId: member.id,
          accountNumber: 'SAV-BAD-01',
          chequeFacilityRequested: true,
        }),
      /NIDHI_SAVINGS_CHEQUE_FACILITY_PROHIBITED/,
    );

    const sav = await openSavingsAccount(makerActor, {
      memberProfileId: member.id,
      accountNumber: 'SAV-2301',
      initialDeposit: '5000.00',
      chequeFacilityRequested: false,
    });
    assert.equal(sav.availableBalance, '5000.00');

    const withUncleared = await postSavingsDeposit(makerActor, {
      accountNumber: 'SAV-2301',
      amount: '3000.00',
      mode: 'CHEQUE',
      cleared: false,
    });
    assert.equal(withUncleared.availableBalance, '5000.00');
    assert.equal(withUncleared.unclearedBalance, '3000.00');

    await assert.rejects(
      () =>
        withdrawSavings(checkerActor, {
          accountNumber: 'SAV-2301',
          amount: '6000.00',
          cashLimit: '20000.00',
          mode: 'CASH',
        }),
      /NIDHI_SAVINGS_INSUFFICIENT_AVAILABLE_BALANCE/,
    );

    const int1 = await creditSavingsInterest(checkerActor, {
      accountNumber: 'SAV-2301',
      businessDate: todayIso,
      qualifyingCap: '4000.00',
      annualRatePct: '4.00',
      days: 365,
    });
    assert.equal(int1.interestCredited, '160.00');
    assert.equal(int1.replayed, false);

    const intReplay = await creditSavingsInterest(checkerActor, {
      accountNumber: 'SAV-2301',
      businessDate: todayIso,
      qualifyingCap: '4000.00',
      annualRatePct: '4.00',
      days: 365,
    });
    assert.equal(intReplay.replayed, true);

    const frozen = await freezeOrCloseSavingsAccount(checkerActor, {
      accountNumber: 'SAV-2301',
      action: 'FREEZE',
      reason: 'KYC refresh pending',
      scope: 'DEBIT_ONLY',
    });
    assert.equal(frozen.status, 'FROZEN');

    await assert.rejects(
      () =>
        withdrawSavings(checkerActor, {
          accountNumber: 'SAV-2301',
          amount: '1000.00',
          cashLimit: '20000.00',
          mode: 'CASH',
        }),
      /NIDHI_SAVINGS_ACCOUNT_FROZEN/,
    );

    const listed = await listSavingsAccounts(tenantId);
    assert.equal(listed.length, 1);
  });

  await t.test('PORT-001..005: member scope denial, overview, requests, sandbox payment, grievance & session revocation', async () => {
    await assert.rejects(
      () => getMemberPortalOverview(tenantId, member.id, 'other_member_id'),
      /NIDHI_MEMBER_SCOPE_DENIED/,
    );

    const statementRequest = await submitMemberServiceRequest(tenantId, member.id, {
      requestId: 'REQ-2301',
      kind: 'STATEMENT_COPY',
      details: 'Email Q4 savings statement',
    });
    assert.equal(statementRequest.requestId, 'REQ-2301');
    assert.equal(statementRequest.status, 'PENDING_STAFF_VERIFICATION');
    assert.equal(await memberStatementDownloadsEnabled(tenantId), false);
    const intent = {
      paymentRef: 'PAY-2301',
      targetRef: 'SAV-2301',
      amount: '500.00',
    };
    await assert.rejects(() => initiateMemberSandboxPayment(tenantId, member.id, intent), /NIDHI_MEMBER_PAYMENT_CHANNEL_DISABLED/);
    await prisma.appSetting.create({
      data: { tenantId, key: MEMBER_SANDBOX_PAYMENT_FLAG, value: '1', group: 'features' },
    });
    // Optional savings records do not yet have a canonical digital collection posting path.
    await assert.rejects(() => initiateMemberSandboxPayment(tenantId, member.id, intent), /NIDHI_MEMBER_PAYMENT_TARGET_NOT_FOUND/);
    const otherCustomer = await prisma.customer.create({
      data: { ...scope, customerCode: 'CUST-WP23-2', name: 'Other synthetic member', phone: '9999900123', address: 'Chennai' },
    });
    const otherMember = await prisma.nidhiMemberProfile.create({
      data: {
        ...scope, customerId: otherCustomer.id, memberNumber: 'MEM-WP23-02',
        membershipStatus: 'approved', dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
        evidenceHash: 'd'.repeat(64), makerId: maker.id, checkerId: checker.id, joinedAt: today,
      },
    });
    const loanData = {
      ...scope, interestRate: '12.00', deduction: '0.00', disbursed: '1000.00', principal: '1000.00',
      frequency: 'monthly', startDate: today, perInstalment: '1100.00', totalPayable: '1100.00',
      penaltyRate: '0.00', totalInstalments: 1, tenure: 1, status: 'active',
    };
    const [ownedLoan, otherLoan] = await Promise.all([
      prisma.loan.create({ data: { ...loanData, customerId: customer.id, loanCode: 'LOAN-WP23-01' } }),
      prisma.loan.create({ data: { ...loanData, customerId: otherCustomer.id, loanCode: 'LOAN-WP23-02' } }),
    ]);
    const savingsStatement = { kind: 'savings', accountId: 'SAV-2301' } as const;
    const savingsCsv = await getMemberAccountStatement(tenantId, member.id, savingsStatement, 'local_demo');
    assert.match(savingsCsv, /DEMO \/ NOT FOR FINANCIAL USE/);
    assert.match(savingsCsv, /"DEPOSIT","3000\.00","UNCLEARED"/);
    assert.match(savingsCsv, /"INTEREST_CREDIT","160\.00","CLEARED"/);
    await assert.rejects(getMemberAccountStatement(tenantId, otherMember.id, savingsStatement, 'local_demo'),
      /NIDHI_MEMBER_STATEMENT_NOT_FOUND/);
    for (const accountId of [otherLoan.id, 'missing-statement-account']) {
      await assert.rejects(getMemberAccountStatement(tenantId, member.id, { kind: 'loan', accountId }, 'local_demo'),
        /NIDHI_MEMBER_STATEMENT_NOT_FOUND/);
    }
    await assert.rejects(getMemberAccountStatement('wrong-tenant', member.id, savingsStatement, 'local_demo'),
      /NIDHI_MEMBER_STATEMENT_NOT_FOUND/);
    const payment = { ...intent, targetRef: ownedLoan.id };
    const pending = await initiateMemberSandboxPayment(tenantId, member.id, payment);
    assert.equal(pending.status, 'PENDING_SANDBOX_COLLECTION');
    await assert.rejects(() => initiateMemberSandboxPayment(tenantId, otherMember.id, payment), /NIDHI_MEMBER_PAYMENT_TARGET_NOT_FOUND/);
    await assert.rejects(
      () => initiateMemberSandboxPayment(tenantId, otherMember.id, { ...payment, targetRef: otherLoan.id }),
      /NIDHI_MEMBER_PAYMENT_REPLAY_CONFLICT/,
    );
    assert.deepEqual((await getMemberPortalOverview(tenantId, otherMember.id)).payments, []);

    await submitMemberGrievance(tenantId, member.id, {
      caseId: 'GRV-2301',
      category: 'SERVICE',
      description: 'Requested passbook copy',
      consentGiven: true,
    });

    const overview = await getMemberPortalOverview(tenantId, member.id);
    assert.equal(overview.savingsAccounts.length, 1);
    assert.equal(overview.serviceRequests.length, 1);
    assert.equal(overview.payments.length, 1);
    assert.equal(overview.payments[0].receiptRef, null);
    assert.equal(overview.grievances.length, 1);

    assert.equal(await authenticateMemberPortal(tenantId, member.memberNumber, customer.phone), null);
    const expiresAt = new Date(Date.now() + 60_000);
    const enrolled = await enrollMemberPortalCredential(tenantId, member.memberNumber, expiresAt);
    assert.equal(await authenticateMemberPortal(tenantId, member.memberNumber, customer.phone), null);
    const login = await authenticateMemberPortal(tenantId, member.memberNumber, enrolled.accessCode);
    assert.ok(login && login.maxAge <= 60);
    const session = await resolveMemberPortalSession(tenantId, login.token);
    assert.ok(session);
    assert.equal(await resolveMemberPortalSession('wrong-tenant', login.token), null);
    await revokeMemberPortalSession(tenantId, session.sessionId);
    assert.equal(await resolveMemberPortalSession(tenantId, login.token), null);
    const secondLogin = await authenticateMemberPortal(tenantId, member.memberNumber, enrolled.accessCode);
    assert.ok(secondLogin);
    await revokeMemberPortalCredential(tenantId, member.memberNumber);
    assert.equal(await resolveMemberPortalSession(tenantId, secondLogin.token), null);
    for (let attempt = 0; attempt < 10; attempt++) {
      assert.equal((await checkMemberLoginLimit(tenantId, `wp23-${attempt}`, member.memberNumber)).allowed, true);
    }
    assert.equal((await checkMemberLoginLimit(tenantId, 'other-ip', member.memberNumber.toLowerCase())).allowed, false);

    // WP26 SAV reconciliation + PORT-003 service request approval + PORT-005 grievance encrypted evidence & resolution
    const savRecon = await reconcileSavingsControlBalance(makerActor);
    assert.equal(savRecon.accountCount, 1);
    assert.equal(savRecon.totalCombined, '8160.00');

    const verifiedReq = await reviewMemberServiceRequest(makerActor, {
      requestId: 'REQ-2301',
      action: 'VERIFY',
      note: 'Verified member identity for statement request',
    });
    assert.equal(verifiedReq.status, 'VERIFIED_PENDING_APPROVAL');
    await assert.rejects(
      () => reviewMemberServiceRequest(makerActor, { requestId: 'REQ-2301', action: 'APPROVE', note: 'Self approve' }),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );
    const approvedReq = await reviewMemberServiceRequest(checkerActor, {
      requestId: 'REQ-2301',
      action: 'APPROVE',
      note: 'Approved statement copy release',
    });
    assert.equal(approvedReq.status, 'APPROVED');

    const grvBytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('synthetic-grievance-attachment')]);
    const grvWithProof = await submitMemberGrievanceWithEvidence(
      tenantId,
      member.id,
      { caseId: 'GRV-2302', category: 'PAYMENT', description: 'Payment receipt mismatch', consentGiven: true },
      { content: grvBytes, mimeType: 'image/png' },
    );
    assert.ok(grvWithProof.evidenceChecksumSha256);
    const readGrv = await readEncryptedEvidence(checkerActor, 'GRIEVANCE', 'GRV-2302', 'member-submit');
    assert.deepEqual(readGrv.content, grvBytes);
    const resolvedGrv = await resolveMemberGrievance(checkerActor, {
      caseId: 'GRV-2302',
      status: 'RESOLVED',
      note: 'Reconciled receipt and closed grievance',
    });
    assert.equal(resolvedGrv.status, 'RESOLVED');
  });
});
