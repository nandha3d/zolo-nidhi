import { seedCertifiedDividendFacts, seedExistingDividendBatch } from './helpers/shareholderFixtures';
import { dividendFiscalYearForDate } from '../../lib/nidhi/membership/dividendFiscalFacts';
import { buildSyntheticPolicySourceRegister, seedSyntheticDepositCompliance } from './helpers/policyFixtures';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './helpers/apiClient';
import prisma from '../../lib/db';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import { nidhiPostingIntentRef, nidhiReversalIntentRef, runNidhiLedgerTransaction } from '../../lib/accounting/nidhiLedger';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import { exportNidhiBankPayoutFile } from '../../lib/nidhi/banking/bankReconciliation';
import { getNidhiCustomerSharesData } from '../../lib/nidhi/customerMembers';
import { applyNidhiDepositAccount, approveNidhiDepositAccount, depositAccountAdmissionIntent, fixedDepositFundingDraft, fundNidhiFixedDeposit } from '../../lib/nidhi/deposits/accounts';
import { postNidhiDepositAccrual, quoteNidhiDepositAccrual } from '../../lib/nidhi/deposits/accrual';
import { approveNidhiDepositLimits, approveNidhiDepositProduct, depositLimitsIntent, depositProductIntent, proposeNidhiDepositLimits, proposeNidhiDepositProduct, quoteNidhiDeposit } from '../../lib/nidhi/deposits/products';
import { executeNidhiSettlement, nidhiSettlementApprovalIntentRef, quoteNidhiSettlement, settleNidhiMaturityPayout } from '../../lib/nidhi/deposits/settlement';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import { approveNidhiMembership, approveNidhiShareTerms, memberAdmissionIntent, nidhiMemberShareCount, proposeNidhiShareTerms, shareTermsIntent, submitNidhiMembership } from '../../lib/nidhi/membership/members';
import { nomineeRevisionIntent, proposeNidhiNominees, verifyNidhiNominees } from '../../lib/nidhi/membership/nominees';
import {
  createNidhiDividendPayoutBatch,
  reconcileNidhiDividendDeclaration,
} from '../../lib/nidhi/membership/dividendPayouts';
import {
  approveNidhiPayoutBatch,
  confirmNidhiPayoutAttemptInTx,
  nidhiPayoutBatchIntentRef,
} from '../../lib/nidhi/payouts/payoutEngine';
import {
  declareNidhiDividend,
  executeNidhiMemberExit,
  executeNidhiShareTransfer,
  executeNidhiShareTransmissionOrRedemption,
  issueOrReprintNidhiShareCertificate,
  memberExitIntentRef,
  quoteNidhiDividend,
  shareAllotmentReversalDraft,
  shareSubscriptionReversalDraft,
  shareTransferIntentRef,
  shareTransmissionIntentRef,
} from '../../lib/nidhi/membership/shareLifecycle';
import {
  allotNidhiShares,
  approveAuthorizedCapitalCeiling,
  cancelOrRefundNidhiShareApplication,
  postNidhiShareSubscription,
  proposeAuthorizedCapitalCeiling,
  requestNidhiShares,
  shareAllotmentDraft,
  shareRefundReversalDraft,
  shareSubscriptionDraft,
} from '../../lib/nidhi/membership/shares';
import { type NidhiCommand } from '../../lib/nidhi/policy';
import { approveSandboxPolicyVersion, computeCanonicalPolicyDigest, proposeSandboxPolicyVersion, recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';

test('WP17 SHR, MEM exit & FD claim migrated MySQL suite: capital ceiling, cancel/refund, cert split, transmission/redemption, and deceased claim', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');

  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'WP17 Nidhi Co', slug: 'wp17-nidhi' } });
  await prisma.tenantSubscription.create({
    data: { tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true },
  });
  const checker = await prisma.user.create({
    data: { tenantId, appType, role: 'superadmin', name: 'WP17 Checker', username: 'wp17-checker', phone: '0000000701' },
  });
  const branchA = await prisma.branch.create({
    data: { tenantId, name: 'Branch A', code: 'BR-A', superadminId: checker.id, enabledModules: '["microlending"]' },
  });
  const scope = { tenantId, appType, branchId: branchA.id };
  const maker = await prisma.user.create({
    data: { ...scope, role: 'admin', name: 'WP17 Maker', username: 'wp17-maker', phone: '0000000702' },
  });
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  const today = startOfBusinessDayUtc();
  const todayIso = today.toISOString().slice(0, 10);
  const pastOpen = new Date(Date.UTC(today.getUTCFullYear() - 1, today.getUTCMonth(), today.getUTCDate()));
  const pastOpenIso = pastOpen.toISOString().slice(0, 10);
  const eightMonthsAgoDateInit = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 8, today.getUTCDate()));
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, pastOpen));
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, eightMonthsAgoDateInit));
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, today));

  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  const observedAt = new Date(Date.now() - 120_000);
  const validUntil = new Date(Date.now() + 3_600_000);
  const rules = Object.fromEntries(Array.from({ length: 13 }, (_, idx) => [`N${String(idx + 1).padStart(2, '0')}`, 'PASS' as const]));
  const policyVersion = await proposeSandboxPolicyVersion(makerActor, {
    versionCode: 'wp17-policy-v1',
    legalEntityRef: 'wp17-entity',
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
        ref: 'wp17-facts',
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
    data: { ...scope, name: 'WP17 Bank', bankName: 'Synthetic', accountNo: '0000000701', ledgerAccountId: bankAcc.id, openingAsOf: pastOpen },
  });
  const stmt = await prisma.bankStatement.create({
    data: { bankAccountId: bankRecord.id, fileName: 'wp17.csv', fileFormat: 'csv', statementFrom: pastOpen, statementTo: today, openingBalance: 0, closingBalance: 0, importedById: maker.id },
  });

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

  async function admitMember(code: string, pan: string, phone: string) {
    const cust = await prisma.customer.create({
      data: {
        ...scope,
        customerCode: code,
        name: `Member ${code}`,
        phone,
        pan,
        kycStatus: 'verified',
        kycVerifiedAt: today,
        kycVerifiedById: checker.id,
      },
    });
    const mem = await submitNidhiMembership(makerActor, {
      customerId: cust.id,
      memberNumber: `nm-${code}`,
      applicantType: 'individual',
      dateOfBirth: '1990-01-01',
      evidenceHash: 'f'.repeat(64),
    });
    const dec = await authorizeIntent('admitMember', mem.id, memberAdmissionIntent(makerActor, mem, shTerms));
    return { cust, mem: await approveNidhiMembership(checkerActor, mem.id, dec.id) };
  }

  const { mem: m1 } = await admitMember('wp17-m1', 'ABCDE1111A', '9000001701');
  const { mem: m2 } = await admitMember('wp17-m2', 'ABCDE2222B', '9000001702');
  const { mem: m3 } = await admitMember('wp17-m3', 'ABCDE3333C', '9000001703');

  await t.test('US-SHR-001 & US-SHR-002: authorized capital ceiling, unfunded cancel, and funded refund reversal', async () => {
    const capReq = await proposeAuthorizedCapitalCeiling(makerActor, {
      authorizedShares: 25,
      nominalValue: '10.00',
      effectiveFrom: todayIso,
      evidenceHash: 'a'.repeat(64),
      reason: 'Initial authorized share ceiling of 25 shares',
    });
    await assert.rejects(approveAuthorizedCapitalCeiling(makerActor, capReq.approvalId), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await approveAuthorizedCapitalCeiling(checkerActor, capReq.approvalId);

    // Over-ceiling share request rejected cleanly
    await assert.rejects(
      requestNidhiShares(makerActor, { memberId: m1.id, shareCount: 26, idempotencyKey: 'wp17-over-cap' }),
      /NIDHI_AUTHORIZED_CAPITAL_EXCEEDED/,
    );

    // Unfunded cancellation blocks subscription
    const cancelApp = await requestNidhiShares(makerActor, { memberId: m1.id, shareCount: 5, idempotencyKey: 'wp17-cancel-unfunded' });
    const cancelled = await cancelOrRefundNidhiShareApplication(makerActor, matrix, {
      applicationId: cancelApp.id,
      businessDate: todayIso,
      reason: 'Member withdrew unfunded request',
      evidenceHash: 'b'.repeat(64),
    });
    assert.equal(cancelled.status, 'CANCELLED');
    const subDraftBlocked = shareSubscriptionDraft(cancelApp, todayIso);
    const blockedDec = await authorizeIntent('allotShares', subDraftBlocked.subjectRef, nidhiPostingIntentRef(makerActor, matrix, subDraftBlocked));
    const blockedLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: subDraftBlocked.sourceRef, description: 'Unused', debit: '0', credit: '50.00' },
    });
    await assert.rejects(
      postNidhiShareSubscription(checkerActor, matrix, cancelApp.id, todayIso, blockedDec.id, blockedLine.id),
      /NIDHI_SHARE_APPLICATION_CANCELLED/,
    );

    // Funded cancellation performs compensating reversal with bank debit line
    const refundApp = await requestNidhiShares(makerActor, { memberId: m1.id, shareCount: 5, idempotencyKey: 'wp17-refund-funded' });
    const subDraft = shareSubscriptionDraft(refundApp, todayIso);
    const subDec = await authorizeIntent('allotShares', subDraft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, subDraft));
    const creditLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: subDraft.sourceRef, description: 'Share sub', debit: '0', credit: '50.00' },
    });
    const subEvent = await postNidhiShareSubscription(checkerActor, matrix, refundApp.id, todayIso, subDec.id, creditLine.id);

    const refDraft = shareRefundReversalDraft({ id: refundApp.id, subscriptionEventId: subEvent.id }, todayIso);
    const refDec = await authorizeIntent('correctFinancialEvent', subEvent.subjectRef, nidhiReversalIntentRef(makerActor, refDraft));
    const debitLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: refDraft.sourceRef, description: 'Share refund', debit: '50.00', credit: '0' },
    });
    const refunded = await cancelOrRefundNidhiShareApplication(checkerActor, matrix, {
      applicationId: refundApp.id,
      businessDate: todayIso,
      reason: 'Application rejected on KYC review; refunded via bank',
      evidenceHash: 'c'.repeat(64),
      decisionId: refDec.id,
      settlementLineId: debitLine.id,
    });
    assert.equal(refunded.status, 'REFUNDED');
    assert.ok(refunded.refundEventId);
    assert.equal(await prisma.$transaction((tx) => nidhiMemberShareCount(tx, checkerActor, m1.id)), 0);

    const sharesUiData = await getNidhiCustomerSharesData(checkerActor);
    assert.equal(sharesUiData.authorizedCapital.current?.authorizedShares, 25);
  });

  await t.test('US-SHR-003 & US-SHR-004: certificate split on share transfer plus dividend batch reconciliation', async () => {
    const app1 = await requestNidhiShares(makerActor, { memberId: m1.id, shareCount: 10, idempotencyKey: 'wp17-sh-m1' });
    const sub1 = shareSubscriptionDraft(app1, todayIso);
    const sub1Dec = await authorizeIntent('allotShares', sub1.subjectRef, nidhiPostingIntentRef(makerActor, matrix, sub1));
    const sub1Line = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: sub1.sourceRef, description: 'M1 sub', debit: '0', credit: '100.00' },
    });
    await postNidhiShareSubscription(checkerActor, matrix, app1.id, todayIso, sub1Dec.id, sub1Line.id);
    const all1Draft = shareAllotmentDraft(app1, todayIso, 'd'.repeat(64));
    const all1Dec = await authorizeIntent('allotShares', all1Draft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, all1Draft));
    const allot1 = await allotNidhiShares(checkerActor, matrix, app1.id, todayIso, 'd'.repeat(64), all1Dec.id);

    const cert1 = await issueOrReprintNidhiShareCertificate(checkerActor, {
      allotmentId: allot1.id,
      serialNumber: 'WP17-CERT-1',
      templateVersion: 'v1',
    });
    assert.equal(cert1.status, 'ACTIVE');

    // Transfer 4 shares from m1 -> m2; original cert split into TRANSFERRED/ACTIVE + remainder ACTIVE
    const xferInput = {
      requestKey: 'wp17-xfer-1',
      fromMemberId: m1.id,
      toMemberId: m2.id,
      shares: 4,
      reason: 'Partial transfer endorsement check',
    };
    const xferDec = await authorizeIntent('transferShares', m1.id, shareTransferIntentRef(makerActor, xferInput));
    await executeNidhiShareTransfer(checkerActor, { ...xferInput, decisionId: xferDec.id });

    const updatedOrig = await prisma.nidhiShareCertificate.findUniqueOrThrow({ where: { id: cert1.id } });
    assert.equal(updatedOrig.status, 'SUPERSEDED');
    const m1Active = await prisma.nidhiShareCertificate.findMany({ where: { ...scope, memberProfileId: m1.id, status: 'ACTIVE' } });
    const m2Active = await prisma.nidhiShareCertificate.findMany({ where: { ...scope, memberProfileId: m2.id, status: 'ACTIVE' } });
    assert.equal(m1Active.reduce((s, c) => s + c.shareCount, 0), 6);
    assert.equal(m2Active.reduce((s, c) => s + c.shareCount, 0), 4);

    // Quote & declare dividend using today as recordDate
    const divPayload = {
      fyCode: dividendFiscalYearForDate(todayIso),
      resolutionRef: 'agm-wp17-01',
      recordDate: todayIso,
      businessDate: todayIso,
      distributableProfit: '500.00',
      dividendRatePct: '10',
      statutoryCapPct: '25',
      faceValue: '10.00',
      evidenceHash: 'e'.repeat(64),
    };
    await assert.rejects(quoteNidhiDividend(makerActor, divPayload), /NIDHI_DIVIDEND_PROFIT_UNVERIFIED/);
    divPayload.evidenceHash = await seedCertifiedDividendFacts(makerActor, checkerActor, todayIso, divPayload.distributableProfit, divPayload.resolutionRef);
    const divQuote = await quoteNidhiDividend(makerActor, divPayload);
    assert.equal(divQuote.eligibleShares, 10);
    assert.equal(divQuote.totalGross, '10.00');
    const termsDec = await authorizeIntent('payDividend', divPayload.resolutionRef, divQuote.intentRef);
    const declDraft = {
      kind: 'dividend_declared' as const,
      subjectRef: divPayload.resolutionRef,
      sourceRef: `div-decl-${divPayload.fyCode.toLowerCase()}-${divPayload.resolutionRef}`.slice(0, 128),
      sequence: 1,
      businessDate: todayIso,
      components: { gross: divQuote.totalGross },
    };
    const declDec = await authorizeIntent('payDividend', declDraft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, declDraft));
    const decl = await declareNidhiDividend(checkerActor, matrix, {
      ...divPayload,
      termsDecisionId: termsDec.id,
      decisionId: declDec.id,
    });
    const payoutRequest = {
      declarationId: decl.id,
      memberProfileId: m2.id,
      batchKey: 'wp17-div-m2',
      businessDate: todayIso,
      taxAmount: '0.00',
      evidenceHash: 'f'.repeat(64),
    };
    const beforeBatches = await prisma.nidhiPayoutBatch.count({ where: scope });
    const beforeObligations = await prisma.nidhiPayoutObligation.count({ where: scope });
    await assert.rejects(createNidhiDividendPayoutBatch(makerActor, payoutRequest), /NIDHI_DIVIDEND_TAX_POLICY_REQUIRED/);
    assert.equal(await prisma.nidhiPayoutBatch.count({ where: scope }), beforeBatches);
    assert.equal(await prisma.nidhiPayoutObligation.count({ where: scope }), beforeObligations);
    // A historical obligation remains serviceable despite the new-batch hold.
    const batch = await seedExistingDividendBatch(makerActor, payoutRequest);
    assert.equal((await createNidhiDividendPayoutBatch(makerActor, payoutRequest)).id, batch.id);
    const batchApproval = await authorizeIntent('payDividend', batch.id, nidhiPayoutBatchIntentRef(makerActor, batch));
    await approveNidhiPayoutBatch(checkerActor, batch.id, batch.payloadHash, batchApproval.id);
    const attempt = batch.attempts[0]!;
    const payoutDraft = {
      kind: 'dividend_paid' as const,
      subjectRef: decl.id,
      sourceRef: `payout-att-${attempt.id}`,
      sequence: attempt.attemptNo,
      businessDate: todayIso,
      components: { net: '4.00', withholding: '0.00' },
    };
    const payDec = await authorizeIntent('payDividend', decl.id, nidhiPostingIntentRef(makerActor, matrix, payoutDraft));
    const payLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: payoutDraft.sourceRef, description: 'Div payout', debit: '4.00', credit: '0' },
    });
    await exportNidhiBankPayoutFile(checkerActor, batch.id);
    const paidAttempt = await runNidhiLedgerTransaction((tx) =>
      confirmNidhiPayoutAttemptInTx(tx, checkerActor, matrix, {
        attemptId: attempt.id,
        businessDate: todayIso,
        decisionId: payDec.id,
        settlementLineId: payLine.id,
      }),
    );
    assert.ok(paidAttempt.financialEventId);
    const divReconciled = await reconcileNidhiDividendDeclaration(checkerActor, decl.id);
    assert.equal(divReconciled.confirmedNet, '4.00');
  });

  await t.test('US-SHR-005 & US-MEM-007: share transmission, cessation purchase hold, and deceased member exit controls', async () => {
    // Transmit m2's 4 shares -> m3 (marks m2 cert TRANSMITTED, never deletes)
    const txInput = {
      requestKey: 'wp17-tx-m2-m3',
      memberProfileId: m2.id,
      toMemberId: m3.id,
      shares: 4,
      legalApprovalRef: 'probate-wp17-01',
      evidenceHash: '1'.repeat(64),
      reason: 'Transmission to legal heir m3',
    };
    const txDec = await authorizeIntent('transferShares', m2.id, shareTransmissionIntentRef(makerActor, txInput));
    await executeNidhiShareTransmissionOrRedemption(checkerActor, matrix, {
      mode: 'TRANSMISSION',
      ...txInput,
      businessDate: todayIso,
      decisionId: txDec.id,
    });
    assert.equal(await prisma.$transaction((tx) => nidhiMemberShareCount(tx, checkerActor, m2.id)), 0);
    assert.equal(await prisma.$transaction((tx) => nidhiMemberShareCount(tx, checkerActor, m3.id)), 4);
    // Verify share transmission from m2 -> m3 marked certificate TRANSMITTED
    const transmittedCert = await prisma.nidhiShareCertificate.findFirst({
      where: { ...scope, memberProfileId: m2.id, status: 'TRANSMITTED' },
    });
    assert.ok(transmittedCert);

    // Separate member m4 buys 5 shares; an unreviewed cessation purchase must preserve the allotment and journals.
    const { mem: m4 } = await admitMember('wp17-m4', 'ABCDE4444D', '9000001704');
    const app4 = await requestNidhiShares(makerActor, { memberId: m4.id, shareCount: 5, idempotencyKey: 'wp17-sh-m4' });
    const sub4 = shareSubscriptionDraft(app4, todayIso);
    const sub4Dec = await authorizeIntent('allotShares', sub4.subjectRef, nidhiPostingIntentRef(makerActor, matrix, sub4));
    const sub4Line = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: sub4.sourceRef, description: 'M4 sub', debit: '0', credit: '50.00' },
    });
    const sub4Event = await postNidhiShareSubscription(checkerActor, matrix, app4.id, todayIso, sub4Dec.id, sub4Line.id);
    const all4Draft = shareAllotmentDraft(app4, todayIso, '3'.repeat(64));
    const all4Dec = await authorizeIntent('allotShares', all4Draft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, all4Draft));
    const allot4 = await allotNidhiShares(checkerActor, matrix, app4.id, todayIso, '3'.repeat(64), all4Dec.id);
    const cert4 = await issueOrReprintNidhiShareCertificate(checkerActor, {
      allotmentId: allot4.id,
      serialNumber: 'WP17-CERT-4',
      templateVersion: 'v1',
    });

    const allotRevDraft = shareAllotmentReversalDraft(allot4, todayIso);
    const allotRevDec = await authorizeIntent('correctFinancialEvent', m4.id, nidhiReversalIntentRef(makerActor, allotRevDraft));
    const subRevDraft = shareSubscriptionReversalDraft({ id: app4.id, subscriptionEventId: sub4Event.id }, todayIso);
    const subRevDec = await authorizeIntent('correctFinancialEvent', m4.id, nidhiReversalIntentRef(makerActor, subRevDraft));
    const redeemBankLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: subRevDraft.sourceRef, description: 'Redeem M4', debit: '50.00', credit: '0' },
    });
    const beforeRedemptionEvents = await prisma.nidhiFinancialEvent.count({ where: scope });
    await assert.rejects(executeNidhiShareTransmissionOrRedemption(checkerActor, matrix, {
      mode: 'REDEMPTION',
      memberProfileId: m4.id,
      shares: 5,
      requestKey: 'wp17-redeem-m4',
      businessDate: todayIso,
      evidenceHash: '4'.repeat(64),
      legalApprovalRef: 'board-red-01',
      reason: 'Approved share surrender & exit settlement',
      allotmentDecisionId: allotRevDec.id,
      subscriptionDecisionId: subRevDec.id,
      settlementLineId: redeemBankLine.id,
    }), /NIDHI_SHARE_CESSATION_PURCHASE_REVIEW_REQUIRED/);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), beforeRedemptionEvents);
    assert.equal(await prisma.$transaction((tx) => nidhiMemberShareCount(tx, checkerActor, m4.id)), 5);
    const cert4After = await prisma.nidhiShareCertificate.findUniqueOrThrow({ where: { id: cert4.id } });
    assert.equal(cert4After.status, 'ACTIVE');

    // Deceased member exit rejects without legalApprovalRef + claimantVerified
    const unverifiedExit = {
      memberProfileId: m4.id,
      requestKey: 'wp17-exit-unverified',
      exitType: 'DECEASED_TRANSMISSION' as const,
      claimantName: 'Heir M4',
      evidenceHash: '2'.repeat(64),
    };
    const unvDec = await authorizeIntent('exitMembership', m4.id, memberExitIntentRef(makerActor, unverifiedExit));
    await assert.rejects(
      executeNidhiMemberExit(checkerActor, { ...unverifiedExit, decisionId: unvDec.id }),
      /NIDHI_MEMBER_EXIT_CLAIM_REVIEW_REQUIRED/,
    );

    // Verified claimant evidence does not clear unsettled shares or the company membership floor.
    const verifiedExit = {
      memberProfileId: m4.id,
      requestKey: 'wp17-exit-verified',
      exitType: 'DECEASED_TRANSMISSION' as const,
      claimantName: 'Heir M4',
      claimantRelation: 'spouse',
      legalApprovalRef: 'probate-wp17-01',
      claimantVerified: true,
      evidenceHash: '2'.repeat(64),
    };
    const verDec = await authorizeIntent('exitMembership', m4.id, memberExitIntentRef(makerActor, verifiedExit));
    await assert.rejects(executeNidhiMemberExit(checkerActor, { ...verifiedExit, decisionId: verDec.id }), /NIDHI_MEMBER_EXIT_SHARE_SETTLEMENT_REQUIRED/);
    assert.equal((await prisma.nidhiMemberProfile.findUniqueOrThrow({ where: { id: m4.id } })).membershipStatus, 'approved');
    const { mem: m5 } = await admitMember('wp17-m5', 'ABCDE5555E', '9000001705');
    const floorExit = { ...verifiedExit, memberProfileId: m5.id, requestKey: 'wp17-exit-member-floor' };
    const floorDecision = await authorizeIntent('exitMembership', m5.id, memberExitIntentRef(makerActor, floorExit));
    await assert.rejects(executeNidhiMemberExit(checkerActor, { ...floorExit, decisionId: floorDecision.id }), /NIDHI_MEMBER_EXIT_MINIMUM_MEMBER_COUNT_BLOCKED/);
    assert.equal((await prisma.nidhiMemberProfile.findUniqueOrThrow({ where: { id: m5.id } })).membershipStatus, 'approved');
  });

  await t.test('US-FD-007: verified deceased FD claim settles without penalty and pays claimant cleanly', async () => {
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

    const fdProd = await proposeNidhiDepositProduct(makerActor, {
      code: 'wp17-fd',
      kind: 'FD',
      versionCode: 'v1',
      effectiveFrom: pastOpenIso,
      effectiveTo: '2099-01-01',
      evidenceHash: 'e'.repeat(64),
      terms: {
        currency: 'INR',
        minimumMonths: 12,
        maximumMonths: 60,
        minimumAmount: '1000.00',
        maximumAmount: '1000000.00',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '1000.00', maxAmount: '1000000.00', annualRate: '10.00' }],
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
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'e'.repeat(64),
          prematureClosure: {
            minLockInMonths: 3,
            noInterestBeforeMonths: 6,
            penaltyRateReductionPct: '2.00',
            elapsedRates: [{ fromMonths: 6, toMonths: 24, annualRate: '8.00' }],
          },
        },
      },
    });
    const fdProdDec = await authorizeIntent('publishDepositProduct', fdProd.id, depositProductIntent(makerActor, fdProd, 'wp17-fd', 'FD'));
    await approveNidhiDepositProduct(checkerActor, fdProd.id, fdProdDec.id);

    // Verify nominees on m1 before FD opening
    const nomineeInput = {
      revision: 'wp17-nom-1',
      effectiveFrom: '2020-01-01',
      evidenceHash: 'e'.repeat(64),
      nominees: [{ nomineeRef: 'nom-wp17-1', relationship: 'spouse', sharePct: '100.00', minor: false }],
    };
    const nominees = await proposeNidhiNominees(makerActor, m1.id, nomineeInput);
    const nomDec = await authorizeIntent('verifyNominees', m1.id, nomineeRevisionIntent(makerActor, m1.id, nominees));
    await verifyNidhiNominees(checkerActor, m1.id, nomineeInput.revision, nomDec.id);

    // Top up m1 by 4 shares (6 + 4 = 10 >= Rule 7(3) statutory 10-share FD floor)
    const topApp = await requestNidhiShares(makerActor, { memberId: m1.id, shareCount: 4, idempotencyKey: 'wp17-sh-m1-topup' });
    const topSub = shareSubscriptionDraft(topApp, todayIso);
    const topSubDec = await authorizeIntent('allotShares', topSub.subjectRef, nidhiPostingIntentRef(makerActor, matrix, topSub));
    const topSubLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: topSub.sourceRef, description: 'M1 FD topup', debit: '0', credit: '40.00' },
    });
    await postNidhiShareSubscription(checkerActor, matrix, topApp.id, todayIso, topSubDec.id, topSubLine.id);
    const topAllotDraft = shareAllotmentDraft(topApp, todayIso, '4'.repeat(64));
    const topAllotDec = await authorizeIntent('allotShares', topAllotDraft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, topAllotDraft));
    await allotNidhiShares(checkerActor, matrix, topApp.id, todayIso, '4'.repeat(64), topAllotDec.id);

    // Open FD 8 months ago on m1 (now holds 10 shares >= min 10 shares)
    const eightMonthsAgoDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 8, today.getUTCDate()));
    const eightMonthsAgoIso = eightMonthsAgoDate.toISOString().slice(0, 10);
    const qFd = await quoteNidhiDeposit(makerActor, 'wp17-fd', { openedOn: eightMonthsAgoIso, tenureMonths: 12, amount: '50000.00' });
    const fdApp = await applyNidhiDepositAccount(makerActor, {
      memberId: m1.id,
      productCode: 'wp17-fd',
      openedOn: eightMonthsAgoIso,
      tenureMonths: 12,
      amount: '50000.00',
      quoteHash: qFd.quoteHash,
      requestKey: 'wp17-fd-claim',
      evidenceHash: 'b'.repeat(64),
    });
    const fdAdmDec = await authorizeIntent('openDeposit', fdApp.id, depositAccountAdmissionIntent(makerActor, fdApp));
    await approveNidhiDepositAccount(checkerActor, fdApp.id, fdAdmDec.id);
    const fdDraft = fixedDepositFundingDraft(fdApp);
    const fdFundDec = await authorizeIntent('openDeposit', fdDraft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, fdDraft));
    const fdLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: eightMonthsAgoDate, reference: fdDraft.sourceRef, description: 'FD fund', debit: '0', credit: '50000.00' },
    });
    await fundNidhiFixedDeposit(checkerActor, matrix, fdApp.id, fdFundDec.id, fdLine.id);

    // Post accrual through today so accrued interest matches CONTRACTED_NO_PENALTY earned interest
    const accrQuote = await quoteNidhiDepositAccrual(makerActor, fdApp.id, todayIso);
    assert.ok(accrQuote);
    const accrDec = await authorizeIntent('payInterest', accrQuote.subjectRef, nidhiPostingIntentRef(makerActor, matrix, accrQuote));
    await postNidhiDepositAccrual(checkerActor, matrix, fdApp.id, todayIso, accrDec.id);

    // Unverified claim still flags VERIFIED_CLAIMANT_REQUIRED
    const unvClaim = await quoteNidhiSettlement(makerActor, {
      accountId: fdApp.id,
      requestKey: 'wp17-claim-unv',
      settlementType: 'DECEASED_CLAIM',
      requestedDate: todayIso,
      businessDate: todayIso,
      evidenceHash: '5'.repeat(64),
      policyVersionId: policyVersion.id,
    });
    assert.equal(unvClaim.status, 'REVIEW_REQUIRED');
    assert.equal(unvClaim.reviewReason, 'VERIFIED_CLAIMANT_REQUIRED');

    // Verified claim with legal approval & CONTRACTED_NO_PENALTY becomes QUOTED and executes cleanly
    const verClaim = await quoteNidhiSettlement(makerActor, {
      accountId: fdApp.id,
      requestKey: 'wp17-claim-ver',
      settlementType: 'DECEASED_CLAIM',
      requestedDate: todayIso,
      businessDate: todayIso,
      evidenceHash: '6'.repeat(64),
      policyVersionId: policyVersion.id,
      claimantName: 'Lakshmi Devi',
      claimantRelation: 'spouse',
      legalApprovalRef: 'legal-death-claim-01',
      specialInterestRule: 'CONTRACTED_NO_PENALTY',
    });
    assert.equal(verClaim.status, 'QUOTED');
    assert.equal(verClaim.eligibleRate.toFixed(2), '10.00');
    assert.equal(verClaim.claimantName, 'Lakshmi Devi');

    const liabDraft = {
      kind: 'fd_matured' as const,
      subjectRef: fdApp.id,
      sourceRef: `settle-liab-${verClaim.id}`.slice(0, 128),
      sequence: 1,
      businessDate: todayIso,
      components: { principal: '50000.00', interest: verClaim.grossEarnedInterest.toFixed(2) },
    };
    const liabDec = await authorizeIntent('closeDeposit', fdApp.id, nidhiPostingIntentRef(makerActor, matrix, liabDraft));
    const appDec = await authorizeIntent('closeDeposit', fdApp.id, nidhiSettlementApprovalIntentRef(makerActor, verClaim));
    const execClaim = await executeNidhiSettlement(checkerActor, matrix, {
      settlementId: verClaim.id,
      expectedQuoteHash: verClaim.quoteHash,
      businessDate: todayIso,
      decisionId: liabDec.id,
      approvalDecisionId: appDec.id,
    });
    assert.equal(execClaim.settlement.status, 'PAYMENT_PENDING');

    const payoutDraft = {
      kind: 'maturity_paid' as const,
      subjectRef: fdApp.id,
      sourceRef: `settle-pay-${verClaim.id}`.slice(0, 128),
      sequence: 1,
      businessDate: todayIso,
      components: { amount: verClaim.netPayable.toFixed(2) },
    };
    const payoutDec = await authorizeIntent('closeDeposit', fdApp.id, nidhiPostingIntentRef(makerActor, matrix, payoutDraft));
    const claimPayLine = await prisma.bankStatementLine.create({
      data: {
        statementId: stmt.id,
        postingDate: today,
        reference: payoutDraft.sourceRef,
        description: 'Deceased FD claim payout',
        debit: verClaim.netPayable.toFixed(2),
        credit: '0',
      },
    });
    const settled = await settleNidhiMaturityPayout(checkerActor, matrix, {
      settlementId: verClaim.id,
      businessDate: todayIso,
      decisionId: payoutDec.id,
      settlementLineId: claimPayLine.id,
    });
    assert.equal(settled.settlement.status, 'PAID');
    const closedFd = await prisma.nidhiDepositAccount.findUniqueOrThrow({ where: { id: fdApp.id } });
    assert.equal(closedFd.status, 'closed');
    const auditLog = await prisma.auditLog.findFirst({
      where: { tenantId, action: 'nidhi_deposit_deceased_claim_settled', entityId: verClaim.id },
    });
    assert.ok(auditLog);
  });
});
