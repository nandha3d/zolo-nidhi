import { buildSyntheticPolicySourceRegister } from './helpers/policyFixtures';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import prisma from '../../lib/db';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import type { NidhiCommand } from '../../lib/nidhi/policy';
import {
  approveSandboxPolicyVersion,
  computeCanonicalPolicyDigest,
  proposeSandboxPolicyVersion,
  recordSandboxPolicyDecision,
} from '../../lib/nidhi/policyStore';
import {
  nidhiPostingIntentRef,
  nidhiReversalIntentRef,
  reverseNidhiSandboxEventInTx,
  runNidhiLedgerTransaction,
} from '../../lib/accounting/nidhiLedger';
import { reconcileNidhiLedgerDay } from '../../lib/accounting/nidhiLedgerControls';
import { nidhiPostingMatrixHash } from '../../lib/accounting/nidhiPostingPlan';
import { calculateDepositPreview, depositQuoteHash } from '../../lib/nidhi/deposits/calculation';
import { depositTerms } from '../../lib/nidhi/deposits/terms';
import {
  approveNidhiLendingPolicyTerms,
  buildNidhiLoanClosureIntent,
  buildNidhiLoanFundingApprovalIntent,
  buildNidhiLoanSanctionIntent,
  buildNidhiReducingBalanceSchedule,
  fundNidhiSecuredLoanInTx,
  postNidhiLoanFundingInTx,
  proposeNidhiLendingPolicyTerms,
  quoteNidhiSecuredLoanFromServer,
  registerNidhiDepositJointHoldersInTx,
  sanctionNidhiSecuredLoanInTx,
  settleNidhiSecuredLoanInTx,
} from '../../lib/nidhi/lending';
import { reserveNidhiDepositInTx } from '../../lib/nidhi/deposits/accountLocks';
import {
  deriveLoanRepaymentAllocationInTx,
  postNidhiLoanRepaymentInTx,
  postNidhiUnifiedBranchCashCollectionInTx,
  quoteNidhiCollectionFromServer,
} from '../../lib/nidhi/collections';
import {
  approveNidhiCashVarianceAndCloseInTx,
  buildNidhiDayCloseApprovalIntent,
  buildNidhiDayReopenApprovalIntent,
  executeNidhiBusinessDayCloseInTx,
  openNidhiTellerSessionInTx,
  postNidhiCashHandoverInTx,
  presentNidhiChequeInstrumentInTx,
  receiveNidhiChequeInstrumentInTx,
  recordNidhiTellerMovementInTx,
  reopenNidhiBusinessDayInTx,
  settleNidhiChequeInstrumentInTx,
} from '../../lib/nidhi/teller';
import { evaluateNidhiApprovalFromServer, getNidhiOperationalQueueCounts } from '../../lib/nidhi/approvals';
import { completeNidhiPasswordReset, requestNidhiPasswordReset } from '../../lib/nidhi/authRecovery';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import {
  approveNidhiStatutoryInput,
  buildAuthoritativeEntityComplianceSnapshot,
  buildNidhiComplianceSnapshotFromServer,
  computeEffectiveDepositLiabilityInTx,
  proposeNidhiStatutoryInput,
  readEffectiveNidhiLoanPrincipal,
} from '../../lib/nidhi/reports';

test('Developer 2 Gates E, F, H against MySQL sandbox: scope, auth, ledger, duplicates, reversal & reconciliation', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');

  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'Nidhi Dev2 Sandbox', slug: 'nidhi-dev2' } });
  await prisma.tenantSubscription.create({
    data: { tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true },
  });

  const checker = await prisma.user.create({
    data: { tenantId, appType, role: 'superadmin', name: 'Checker', username: 'dev2-checker', phone: '0000000401' },
  });
  const [north, south] = await Promise.all(
    ['North', 'South'].map((name) =>
      prisma.branch.create({
        data: { tenantId, name, superadminId: checker.id, enabledModules: '["microlending"]' },
      }),
    ),
  );
  const maker = await prisma.user.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      role: 'admin',
      name: 'Maker',
      username: 'dev2-maker',
      phone: '0000000402',
    },
  });

  const scope = { tenantId, appType, branchId: north.id };
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  const date = startOfBusinessDayUtc();
  const day = date.toISOString().slice(0, 10);
  const periodKey = day.slice(0, 7);
  await prisma.accountingPeriod.create({
    data: {
      tenantId,
      appType,
      periodKey,
      periodFrom: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)),
      periodTo: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)),
      fiscalYear: 'synthetic',
    },
  });

  const accounts = {
    bank_account: 'd2-bank',
    branch_cash: 'd2-branch-cash',
    agent_cash: 'd2-agent-cash',
    loan_receivable: 'd2-loan-rec',
    loan_interest_receivable: 'd2-loan-int',
  } as const;
  const chart = new Map<string, string>();
  for (const code of Object.values(accounts)) {
    const acc = await prisma.account.create({
      data: { tenantId, code, name: code, classType: 'asset', normalSide: 'debit' },
    });
    chart.set(code, acc.id);
  }
  const matrix = { version: 'd2-v1', accounts };
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = nidhiPostingMatrixHash(matrix);

  // Approved policy version with server lending & compliance parameters
  const version = await proposeSandboxPolicyVersion(makerActor, {
    versionCode: 'D2-POL-V1',
    legalEntityRef: 'nidhicore-synthetic',
    legalRegime: 'NIDHI_RULES_2014',
    sourceRegister: buildSyntheticPolicySourceRegister(),
    evidenceHash: 'a'.repeat(64),
    appliesFrom: new Date(Date.now() - 86_400_000),
    appliesUntil: new Date(Date.now() + 30 * 86_400_000),
  });
  await approveSandboxPolicyVersion(checkerActor, version.id, 'b'.repeat(64), { expectedCanonicalDigest: computeCanonicalPolicyDigest(version) });
  await assert.rejects(
    prisma.nidhiPolicyVersion.update({ where: { id: version.id }, data: { evidenceHash: 'c'.repeat(64) } }),
    /IMMUTABLE_NIDHI_POLICY_VERSION/,
  );

  // Member + Loan + Gold Collateral in North branch
  const member = await prisma.customer.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      customerCode: 'MEM-001',
      name: 'Verified Member',
      phone: '9999990001',
      status: 'active',
      kycStatus: 'verified',
      kycVerifiedAt: date,
      kycVerifiedById: checker.id,
    },
  });
  const loan = await prisma.loan.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      customerId: member.id,
      loanCode: 'NL-D2-001',
      principal: '80000.00',
      interestRate: '14.75',
      deduction: '0.00', disbursed: '80000.00', frequency: 'monthly', startDate: date,
      perInstalment: '8000.00', penaltyRate: '0.00', totalInstalments: 10,
      tenure: 10, status: 'active',
    },
  });
  const gold = await prisma.goldLoanCollateral.create({
    data: {
      tenantId,
      branchId: north.id,
      loanId: loan.id,
      customerId: member.id,
      grossWeightGrams: '30.000',
      netWeightGrams: '28.000',
      purityKarat: '22K',
      assessedValue: '150000.00',
      valuationDate: date,
    },
  });

  // 1. Legacy origination without schemeVersionId is permanently rejected under NIDHI-53A
  await assert.rejects(
    () =>
      quoteNidhiSecuredLoanFromServer(
        { ...checkerActor, branchId: south.id },
        {
          customerId: member.id,
          collateralClass: 'GOLD',
          collateralId: gold.id,
          requestedPrincipal: '80000.00',
          tenureMonths: 10,
          annualRatePct: 14.75,
        },
      ),
    /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/,
  );

  // Legacy quote without V2 scheme stays rejected even in the owning branch.
  await assert.rejects(quoteNidhiSecuredLoanFromServer(checkerActor, {
    customerId: member.id, collateralClass: 'GOLD', collateralId: gold.id,
    requestedPrincipal: '80000.00', tenureMonths: 10, annualRatePct: 14.75,
  }), /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/);

  // 3. Collection quote: unverified UPI rejected; verified BankStatementLine accepted; cheque -> pendingClearingAmount
  await assert.rejects(
    () =>
      quoteNidhiCollectionFromServer(
        { ...scope, userId: maker.id },
        {
          customerId: member.id,
          requestId: 'col-upi-fake',
          collectionDate: day,
          paymentMode: 'verified_upi',
          upiReference: 'FAKE-UTR-1',
          allocations: [{ targetType: 'loan', targetId: loan.id, amount: '1229.17' }],
        },
      ),
    /NIDHI_UNVERIFIED_UPI_PROHIBITED/,
  );

  const bankAcct = await prisma.bankAccount.create({
    data: { ...scope, name: 'Nidhi Bank', bankName: 'Synthetic bank', accountNo: '123456', ledgerAccountId: chart.get(accounts.bank_account)!, openingAsOf: date },
  });
  const stmt = await prisma.bankStatement.create({
    data: {
      bankAccountId: bankAcct.id,
      fileName: 'stmt.csv',
      fileFormat: 'csv',
      statementFrom: date,
      statementTo: date,
      openingBalance: '0.00',
      closingBalance: '80000.00',
      importedById: maker.id,
    },
  });
  const fundingBankLine = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'Loan disbursement',
      reference: 'fund-nl-001',
      debit: '80000.00',
      credit: '0.00',
      status: 'unmatched',
    },
  });
  await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'Verified UPI receipt',
      reference: 'REAL-UTR-1',
      debit: '0.00',
      credit: '1229.17',
      status: 'unmatched',
    },
  });

  const upiQuote = await quoteNidhiCollectionFromServer(
    { ...scope, userId: maker.id },
    {
      customerId: member.id,
      requestId: 'col-upi-real',
      collectionDate: day,
      paymentMode: 'verified_upi',
      upiReference: 'REAL-UTR-1',
      allocations: [{ targetType: 'loan', targetId: loan.id, amount: '1229.17' }],
    },
  );
  assert.equal(upiQuote.verifiedDigitalAmount, '1229.17');
  assert.equal(upiQuote.pendingClearingAmount, '0.00');
  await assert.rejects(quoteNidhiCollectionFromServer({ ...scope, userId: maker.id }, {
    customerId: member.id, requestId: 'mismatch', collectionDate: day, paymentMode: 'verified_upi', upiReference: 'REAL-UTR-1',
    allocations: [{ targetType: 'loan', targetId: loan.id, amount: '1229.18' }],
  }), /NIDHI_UNVERIFIED_UPI_PROHIBITED/);
  await assert.rejects(quoteNidhiCollectionFromServer({ ...scope, userId: maker.id }, {
    customerId: member.id, requestId: 'unsupported', collectionDate: day, paymentMode: 'cash',
    allocations: [{ targetType: 'rd_installment', targetId: 'fake-rd', amount: '100.00' }],
  }), /NIDHI_DEPOSIT_NOT_COLLECTIBLE_IN_SCOPE:fake-rd/);

  const chqQuote = await quoteNidhiCollectionFromServer(
    { ...scope, userId: maker.id },
    {
      customerId: member.id,
      requestId: 'col-chq-1',
      collectionDate: day,
      paymentMode: 'cheque',
      allocations: [{ targetType: 'loan', targetId: loan.id, amount: '5000.00' }],
    },
  );
  assert.equal(chqQuote.verifiedDigitalAmount, '0.00');
  assert.equal(chqQuote.pendingClearingAmount, '5000.00');

  // 4. Server-authoritative ApprovalRequest: self-approval blocked, checker approved
  const aprReq = await prisma.approvalRequest.create({
    data: {
      tenantId,
      appType,
      requestType: 'loan_sanction',
      entityType: 'loan',
      entityId: loan.id,
      requestedById: maker.id,
      requestedChanges: JSON.stringify({ loanId: loan.id, principal: '80000.00' }),
    },
  });
  await assert.rejects(
    () => evaluateNidhiApprovalFromServer({ ...scope, userId: maker.id }, { approvalRequestId: aprReq.id, action: 'APPROVE' }),
    /NIDHI_SELF_APPROVAL_PROHIBITED/,
  );
  const aprOk = await evaluateNidhiApprovalFromServer(
    { ...scope, userId: checker.id },
    { approvalRequestId: aprReq.id, action: 'APPROVE' },
  );
  assert.equal(aprOk.nextStatus, 'APPROVED');
  assert.equal(aprOk.executionAllowed, false);
  assert.equal(aprOk.intentBound, false);
  await assert.rejects(evaluateNidhiApprovalFromServer({ ...scope, branchId: south.id, userId: checker.id }, { approvalRequestId: aprReq.id, action: 'APPROVE' }), /NIDHI_APPROVAL_REQUEST_NOT_FOUND/);

  // 5. Atomic Ledger posting (loan_funded + loan_repaid + cash_handover), duplicate conflict, reversal & reconciliation
  const makeDecision = async (subjectRef: string, command: NidhiCommand, intentRef: string) => {
    return recordSandboxPolicyDecision(makerActor, {
      subjectRef, decisionRef: intentRef, command,
      facts: { tenantId, appType, branchId: scope.branchId, subjectId: subjectRef, command,
        ref: subjectRef, policyVersionId: version.id,
        observedAt: new Date(Date.now() - 1000), validUntil: new Date(Date.now() + 3600_000),
        existingObligation: true,
        rules: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`N${String(i+1).padStart(2, '0')}`, 'PASS' as const])),
      },
    });
  };

  const fundIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'fund-nl-001',
    sequence: 1,
    businessDate: day,
    kind: 'loan_funded',
    subjectRef: 'loan-nl-d2-001',
    components: { principal: '80000.00' },
  });
  const fundDec = await makeDecision('loan-nl-d2-001', 'fundSecuredLoan', fundIntent);

  const funded = await runNidhiLedgerTransaction((tx) =>
    postNidhiLoanFundingInTx(tx, checkerActor, matrix, {
      sourceRef: 'fund-nl-001',
      sequence: 1,
      businessDate: day,
      decisionId: fundDec.id,
      settlementLineId: fundingBankLine.id,
      loanId: 'loan-nl-d2-001',
      principal: '80000.00',
    }),
  );
  assert.equal(funded.replayed, false);

  // Duplicate with conflicting amount fails closed
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        postNidhiLoanFundingInTx(tx, checkerActor, matrix, {
          sourceRef: 'fund-nl-001',
          sequence: 1,
          businessDate: day,
          decisionId: fundDec.id,
          settlementLineId: fundingBankLine.id,
          loanId: 'loan-nl-d2-001',
          principal: '81000.00',
        }),
      ),
    /NIDHI_LEDGER_SOURCE_CONFLICT/,
  );

  // Missing-loan repayment rejected
  const missingRepayIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'rep-nl-missing-001',
    sequence: 1,
    businessDate: day,
    kind: 'loan_repaid',
    subjectRef: 'loan-nl-missing-001',
    components: { principal: '1000.00', interest: '229.17' },
  });
  const missingRepayDec = await makeDecision('loan-nl-missing-001', 'repayLoan', missingRepayIntent);
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        postNidhiLoanRepaymentInTx(tx, checkerActor, matrix, {
          sourceRef: 'rep-nl-missing-001',
          sequence: 1,
          businessDate: day,
          decisionId: missingRepayDec.id,
          loanId: 'loan-nl-missing-001',
          principal: '1000.00',
          interest: '229.17',
        }),
      ),
    /NIDHI_LOAN_NOT_FOUND/,
  );

  // Loan repayment + cash handover
  await prisma.loan.create({
    data: {
      id: 'loan-nl-d2-001',
      ...scope,
      customerId: member.id,
      loanCode: 'NL-D2-REPAY-001',
      loanType: 'gold',
      principal: '80000.00',
      outstandingPrincipal: '80000.00',
      interestRate: '14.00',
      deduction: '0.00',
      disbursed: '80000.00',
      frequency: 'monthly',
      startDate: date,
      perInstalment: '1229.17',
      penaltyRate: '0.00',
      totalInstalments: 1,
      tenure: 1,
      status: 'active',
      instalments: {
        create: [
          {
            instalmentNo: 1,
            dueDate: date,
            dueAmount: '1229.17',
            principalComponent: '1000.00',
            interestComponent: '229.17',
            chargesComponent: '0.00',
            status: 'upcoming',
          },
        ],
      },
    },
  });
  const repayIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'rep-nl-001',
    sequence: 1,
    businessDate: day,
    kind: 'loan_repaid',
    subjectRef: 'loan-nl-d2-001',
    components: { principal: '1000.00', interest: '229.17' },
  });
  const repayDec = await makeDecision('loan-nl-d2-001', 'repayLoan', repayIntent);
  await runNidhiLedgerTransaction((tx) =>
    postNidhiLoanRepaymentInTx(tx, checkerActor, matrix, {
      sourceRef: 'rep-nl-001',
      sequence: 1,
      businessDate: day,
      decisionId: repayDec.id,
      loanId: 'loan-nl-d2-001',
      principal: '1000.00',
      interest: '229.17',
    }),
  );

  const hoIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'ho-001',
    sequence: 1,
    businessDate: day,
    kind: 'cash_handover',
    subjectRef: 'agent-001',
    components: { amount: '500.00' },
  });
  const hoDec = await makeDecision('agent-001', 'transferBranchCash', hoIntent);
  const handover = await runNidhiLedgerTransaction((tx) =>
    postNidhiCashHandoverInTx(tx, checkerActor, matrix, {
      sourceRef: 'ho-001',
      sequence: 1,
      businessDate: day,
      decisionId: hoDec.id,
      agentId: 'agent-001',
      amount: '500.00',
    }),
  );

  // Reversal of cash handover
  const revIntent = nidhiReversalIntentRef(checkerActor, {
    sourceRef: 'rev-ho-001',
    sequence: 1,
    businessDate: day,
    originalId: handover.event.id,
  });
  const revDec = await makeDecision('agent-001', 'correctFinancialEvent', revIntent);
  const reversed = await runNidhiLedgerTransaction((tx) =>
    reverseNidhiSandboxEventInTx(tx, checkerActor, {
      sourceRef: 'rev-ho-001',
      sequence: 1,
      businessDate: day,
      decisionId: revDec.id,
      originalId: handover.event.id,
    }),
  );
  assert.equal(reversed.replayed, false);

  // Reconciliation check against independent book snapshots
  const rec = await reconcileNidhiLedgerDay(checkerActor, day, [
    { accountId: chart.get('d2-loan-rec')!, reference: 'loan-book', netDebit: '79000.00' },
    { accountId: chart.get('d2-loan-int')!, reference: 'int-book', netDebit: '-229.17' },
    { accountId: chart.get('d2-branch-cash')!, reference: 'cash-book', netDebit: '1229.17' },
    { accountId: chart.get('d2-agent-cash')!, reference: 'agent-book', netDebit: '0.00' },
    { accountId: chart.get('d2-bank')!, reference: 'bank-book', netDebit: '-80000.00' },
  ]);
  assert.equal(rec.held, false);

  // Compliance snapshot reflects server state (no fake green)
  const compliance = await buildNidhiComplianceSnapshotFromServer(scope, day);
  assert.equal(compliance.overallStatus, 'REVIEW_REQUIRED');
  assert.equal(compliance.dataAvailable, false);

  // B1 Findings 1-3: Authoritative lending terms, joint-holder check, bound intents, and consistent closure/release
  const goldTerms = await proposeNidhiLendingPolicyTerms(makerActor, {
    policyVersionId: version.id,
    collateralClass: 'GOLD',
    maxLtvPct: '80.00',
    maxTenureMonths: 12,
    maxRateSpreadPct: '7.50',
    memberExposureCap: '500000.00',
    maxValuationAgeDays: 30,
    evidenceHash: 'd'.repeat(64),
  });
  await assert.rejects(
    () => approveNidhiLendingPolicyTerms(makerActor, goldTerms.id, 'd'.repeat(64)),
    /NIDHI_POLICY_(CHECKER_REQUIRED|AUTHORITY_DENIED)/,
  );
  await approveNidhiLendingPolicyTerms(checkerActor, goldTerms.id, 'd'.repeat(64));
  await assert.rejects(
    () => prisma.nidhiLendingPolicyTerms.update({ where: { id: goldTerms.id }, data: { maxTenureMonths: 24 } }),
    /IMMUTABLE_NIDHI_LENDING_POLICY_TERMS/,
  );

  const fdTerms = await proposeNidhiLendingPolicyTerms(makerActor, {
    policyVersionId: version.id,
    collateralClass: 'FD_LIEN',
    maxLtvPct: '90.00',
    maxTenureMonths: 24,
    maxRateSpreadPct: '7.50',
    memberExposureCap: '500000.00',
    maxValuationAgeDays: 30,
    evidenceHash: 'e'.repeat(64),
  });
  await approveNidhiLendingPolicyTerms(checkerActor, fdTerms.id, 'e'.repeat(64));

  const memberProfile = await prisma.nidhiMemberProfile.create({
    data: {
      ...scope,
      customerId: member.id,
      memberNumber: 'NM-D2-001',
      membershipStatus: 'approved',
      dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
      evidenceHash: 'a'.repeat(64),
      joinedAt: date,
      makerId: maker.id,
      checkerId: checker.id,
    },
  });
  const secondCust = await prisma.customer.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      customerCode: 'MEM-002',
      name: 'Second Holder',
      phone: '9999990002',
      status: 'active',
      kycStatus: 'verified',
      kycVerifiedAt: date,
      kycVerifiedById: checker.id,
    },
  });
  const secondProfile = await prisma.nidhiMemberProfile.create({
    data: {
      ...scope,
      customerId: secondCust.id,
      memberNumber: 'NM-D2-002',
      membershipStatus: 'approved',
      dateOfBirth: new Date('1991-01-01T00:00:00.000Z'),
      evidenceHash: 'b'.repeat(64),
      joinedAt: date,
      makerId: maker.id,
      checkerId: checker.id,
    },
  });

  const depLimits = await prisma.nidhiDepositLimits.create({
    data: {
      ...scope,
      policyVersionId: version.id,
      minimumFdMonths: 6,
      minimumRdMonths: 12,
      maximumMonths: 60,
      maximumRate: '8.000000',
      maximumDepositLiability: '10000000.00',
      evidenceHash: 'f'.repeat(64),
      makerId: maker.id,
      checkerId: checker.id,
      approvedAt: date,
    },
  });
  const depProduct = await prisma.nidhiDepositProduct.create({
    data: { ...scope, code: 'FD-D2', kind: 'FD' },
  });
  const depProdVer = await prisma.nidhiDepositProductVersion.create({
    data: {
      ...scope,
      productId: depProduct.id,
      limitsId: depLimits.id,
      versionCode: 'FD-D2-V1',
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
      evidenceHash: '1'.repeat(64),
      makerId: maker.id,
      checkerId: checker.id,
      approvedAt: date,
    },
  });
  const fdQuote = calculateDepositPreview(depositTerms.parse(depProdVer.terms), {
    openedOn: day,
    tenureMonths: 24,
    amount: '100000.00',
  });
  const fdMaturity = new Date(`${fdQuote.maturityDate}T00:00:00.000Z`);
  const fdAccount = await prisma.nidhiDepositAccount.create({
    data: {
      ...scope,
      memberProfileId: memberProfile.id,
      productVersionId: depProdVer.id,
      shareTermsId: 'st-d2-1',
      eligibleShareCount: 10,
      accountNumber: 'FD-D2-001',
      requestKey: 'req-fd-d2-001',
      kind: 'FD',
      status: 'active',
      openedOn: new Date(`${day}T00:00:00.000Z`),
      maturityDate: fdMaturity,
      tenureMonths: 24,
      contractedAmount: '100000.00',
      annualRate: '8.000000',
      quoteHash: depositQuoteHash(depProdVer.id, fdQuote),
      evidenceHash: '3'.repeat(64),
      nomineeRevision: 'rev-1',
      makerId: maker.id,
      checkerId: checker.id,
      approvedAt: date,
    },
  });
  const fdBankLine = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'FD funding',
      reference: 'fd-fund-001',
      debit: '0.00',
      credit: '100000.00',
      status: 'unmatched',
    },
  });
  const fdJournal = await prisma.journalEntry.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      entryDate: date,
      sourceType: 'nidhi_sandbox',
      sourceId: 'fd-src-001',
      narration: 'Synthetic FD funding',
      totalDebit: '100000.00',
      totalCredit: '100000.00',
      createdById: maker.id,
    },
  });
  const fdDec = await prisma.nidhiPolicyDecision.create({
    data: {
      ...scope,
      actorId: maker.id,
      subjectRef: fdAccount.id,
      decisionRef: 'fd-fund-dec-ref',
      command: 'openDeposit',
      inputHash: '4'.repeat(64),
      evaluation: { policyVersionId: version.id, status: 'ALLOW', facts: { observedAt: new Date(Date.now() - 1000), validUntil: new Date(Date.now() + 3600_000) } },
      evaluatedAt: new Date(Date.now() - 1000),
    },
  });
  const fdFundEvent = await prisma.nidhiFinancialEvent.create({
    data: {
      ...scope,
      kind: 'fd_receipt',
      sourceRef: 'fd-src-001',
      sequence: 1,
      subjectRef: fdAccount.id,
      businessDate: date,
      matrixHash: nidhiPostingMatrixHash(matrix),
      requestHash: '5'.repeat(64),
      allocation: [],
      journalEntryId: fdJournal.id,
      bankEvidenceId: fdBankLine.id,
      policyDecisionId: fdDec.id,
    },
  });
  await prisma.nidhiDepositContribution.create({
    data: {
      ...scope,
      accountId: fdAccount.id,
      eventId: fdFundEvent.id,
      valueDate: date,
      amount: '100000.00',
      requestKey: 'fd-contrib-001',
    },
  });
  await prisma.$transaction((tx) =>
    registerNidhiDepositJointHoldersInTx(tx, checkerActor, fdAccount.id, [
      { memberProfileId: memberProfile.id, holderOrder: 1, isPrimary: true },
      { memberProfileId: secondProfile.id, holderOrder: 2, isPrimary: false },
    ]),
  );

  // Legacy FD-lien quote/sanction without a V2 scheme are permanently rejected under NIDHI-53A.
  await assert.rejects(
    () =>
      quoteNidhiSecuredLoanFromServer(checkerActor, {
        customerId: secondCust.id,
        collateralClass: 'FD_LIEN',
        collateralId: fdAccount.id,
        requestedPrincipal: '50000.00',
        tenureMonths: 6,
        annualRatePct: 14.0,
        startDate: date,
      }),
    /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/,
  );

  const sanctionIntent = buildNidhiLoanSanctionIntent(checkerActor, {
    loanCode: 'NL-FD-001',
    customerId: member.id,
    collateralClass: 'FD_LIEN',
    collateralId: fdAccount.id,
    requestedPrincipal: '50000.00',
    tenureMonths: 6,
    annualRatePct: 14.0,
    startDate: date,
    lendingTermsId: fdTerms.id,
    policyVersionId: version.id,
  });
  const sanctionDec = await makeDecision('NL-FD-001', 'sanctionSecuredLoan', sanctionIntent);
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        sanctionNidhiSecuredLoanInTx(tx, checkerActor, {
          loanCode: 'NL-FD-001',
          customerId: member.id,
          collateralClass: 'FD_LIEN',
          collateralId: fdAccount.id,
          requestedPrincipal: '50000.00',
          tenureMonths: 6,
          annualRatePct: 14.0,
          startDate: date,
          lendingTermsId: fdTerms.id,
          policyVersionId: version.id,
          decisionId: sanctionDec.id,
        }),
      ),
    /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/,
  );

  // Seed pre-cutover sanctioned FD-lien loan + reservation directly to test funding, repayment, lien & settlement.
  const nlFdSchedule = buildNidhiReducingBalanceSchedule({
    principal: '50000.00',
    annualRatePct: 14.0,
    tenureMonths: 6,
    startDate: date,
  });
  const nlFdTotalPayable = nlFdSchedule.reduce((s, r) => s.plus(r.totalDue), new Prisma.Decimal(0)).toFixed(2);
  const sanctionedLoan = await prisma.$transaction(async (tx) => {
    const createdLoan = await tx.loan.create({
      data: {
        ...scope,
        customerId: member.id,
        loanCode: 'NL-FD-001',
        loanType: 'fd_lien',
        isSecured: true,
        principal: '50000.00',
        outstandingPrincipal: '50000.00',
        interestRate: '14.00',
        deduction: '0.00',
        disbursed: '50000.00',
        totalPayable: nlFdTotalPayable,
        perInstalment: nlFdSchedule[0].totalDue,
        frequency: 'monthly',
        tenure: 6,
        totalInstalments: 6,
        penaltyRate: '0.00',
        startDate: date,
        endDate: new Date(`${nlFdSchedule[nlFdSchedule.length - 1].dueDate}T00:00:00.000Z`),
        status: 'sanctioned',
        instalments: {
          create: nlFdSchedule.map((row) => ({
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
    const reservation = await reserveNidhiDepositInTx(tx, checkerActor, {
      accountId: fdAccount.id,
      reservationType: 'PLEDGE_LIEN',
      referenceId: createdLoan.id,
      amount: '50000.00',
      status: 'RESERVED',
    });
    await tx.nidhiSecuredLoan.create({
      data: {
        ...scope,
        loanId: createdLoan.id,
        memberProfileId: memberProfile.id,
        lendingTermsId: fdTerms.id,
        collateralClass: 'FD_LIEN',
        collateralId: fdAccount.id,
        depositAccountId: fdAccount.id,
        sanctionDecisionId: sanctionDec.id,
        quoteHash: '9'.repeat(64),
        reservationId: reservation.id,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId,
        userId: checker.id,
        action: 'nidhi_secured_loan_sanctioned',
        entityType: 'loan',
        entityId: createdLoan.id,
        newValue: JSON.stringify({ loanCode: createdLoan.loanCode, seededPreCutover: true }),
      },
    });
    return createdLoan;
  });

  const fdLoanBankLine = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'FD loan disbursement',
      reference: 'fund-fd-loan-001',
      debit: '50000.00',
      credit: '0.00',
      status: 'unmatched',
    },
  });
  const fundApprovalIntent = buildNidhiLoanFundingApprovalIntent(checkerActor, {
    loanId: sanctionedLoan.id,
    loanCode: sanctionedLoan.loanCode,
    principal: '50000.00',
    collateralClass: 'FD_LIEN',
    collateralId: fdAccount.id,
    sanctionDecisionId: sanctionDec.id,
    settlementLineId: fdLoanBankLine.id,
    businessDate: day,
  });
  const fundApprovalDec = await makeDecision(sanctionedLoan.id, 'fundSecuredLoan', fundApprovalIntent);
  const fundLedgerIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'fund-fd-loan-001',
    sequence: 1,
    businessDate: day,
    kind: 'loan_funded',
    subjectRef: sanctionedLoan.id,
    components: { principal: '50000.00' },
  });
  const fundLedgerDec = await makeDecision(sanctionedLoan.id, 'fundSecuredLoan', fundLedgerIntent);
  const fundedFdLoan = await runNidhiLedgerTransaction((tx) =>
    fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
      loanId: sanctionedLoan.id,
      sourceRef: 'fund-fd-loan-001',
      sequence: 1,
      businessDate: day,
      fundingDecisionId: fundApprovalDec.id,
      ledgerDecisionId: fundLedgerDec.id,
      settlementLineId: fdLoanBankLine.id,
    }),
  );
  assert.equal(fundedFdLoan.loan.status, 'active');

  // Premature settlement blocked while balance & instalments remain
  const closureIntent = buildNidhiLoanClosureIntent(checkerActor, {
    loanId: sanctionedLoan.id,
    loanCode: sanctionedLoan.loanCode,
    collateralClass: 'FD_LIEN',
    collateralId: fdAccount.id,
    fundingEventId: fundedFdLoan.event.id,
    releasedById: checker.id,
  });
  const closureDec = await makeDecision(sanctionedLoan.id, 'recoverLoan', closureIntent);
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        settleNidhiSecuredLoanInTx(tx, checkerActor, {
          loanId: sanctionedLoan.id,
          closureDecisionId: closureDec.id,
          releasedById: checker.id,
        }),
      ),
    /NIDHI_LOAN_OUTSTANDING_PRINCIPAL_REMAINS/,
  );

  // Duplicate legacy FD pledge without V2 is rejected under NIDHI-53A
  const dupFdIntent = buildNidhiLoanSanctionIntent(checkerActor, {
    loanCode: 'NL-FD-DUP',
    customerId: member.id,
    collateralClass: 'FD_LIEN',
    collateralId: fdAccount.id,
    requestedPrincipal: '10000.00',
    tenureMonths: 6,
    annualRatePct: 14.0,
    startDate: date,
    lendingTermsId: fdTerms.id,
    policyVersionId: version.id,
  });
  const dupFdDec = await makeDecision('NL-FD-DUP', 'sanctionSecuredLoan', dupFdIntent);
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        sanctionNidhiSecuredLoanInTx(tx, checkerActor, {
          loanCode: 'NL-FD-DUP',
          customerId: member.id,
          collateralClass: 'FD_LIEN',
          collateralId: fdAccount.id,
          requestedPrincipal: '10000.00',
          tenureMonths: 6,
          annualRatePct: 14.0,
          startDate: date,
          lendingTermsId: fdTerms.id,
          policyVersionId: version.id,
          decisionId: dupFdDec.id,
        }),
      ),
    /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/,
  );

  // Pay off full loan obligations via actual repayment transaction; secured loan stays active until collateral release
  const fullPayoffTotal = sanctionedLoan.totalPayable!.toFixed(2);
  const fullAlloc = await prisma.$transaction((tx) =>
    deriveLoanRepaymentAllocationInTx(tx, scope, sanctionedLoan.id, fullPayoffTotal),
  );
  const fullRepayIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'rep-fd-full-001',
    sequence: 1,
    businessDate: day,
    kind: 'loan_repaid',
    subjectRef: sanctionedLoan.id,
    components: { principal: fullAlloc.principalAmt, interest: fullAlloc.interestAmt },
  });
  const fullRepayDec = await makeDecision(sanctionedLoan.id, 'repayLoan', fullRepayIntent);
  await runNidhiLedgerTransaction((tx) =>
    postNidhiLoanRepaymentInTx(tx, checkerActor, matrix, {
      sourceRef: 'rep-fd-full-001',
      sequence: 1,
      businessDate: day,
      decisionId: fullRepayDec.id,
      loanId: sanctionedLoan.id,
      principal: fullAlloc.principalAmt,
      interest: fullAlloc.interestAmt,
    }),
  );
  const loanBeforeRelease = await prisma.loan.findUniqueOrThrow({ where: { id: sanctionedLoan.id } });
  assert.equal(loanBeforeRelease.status, 'active');
  assert.equal(loanBeforeRelease.outstandingPrincipal?.toFixed(2), '0.00');
  const securedBeforeRelease = await prisma.nidhiSecuredLoan.findUniqueOrThrow({ where: { loanId: sanctionedLoan.id } });
  assert.equal(securedBeforeRelease.collateralReleaseStatus, 'ACTIVE');

  // Unpaid penalty blocks closure until settled/waived
  const pendingPenalty = await prisma.penalty.create({
    data: {
      loanId: sanctionedLoan.id,
      customerId: member.id,
      missedDays: 5,
      grossPenalty: '250.00',
      status: 'pending',
    },
  });
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        settleNidhiSecuredLoanInTx(tx, checkerActor, {
          loanId: sanctionedLoan.id,
          closureDecisionId: closureDec.id,
          releasedById: checker.id,
        }),
      ),
    /NIDHI_LOAN_UNPAID_PENALTIES_REMAIN/,
  );
  await prisma.penalty.update({
    where: { id: pendingPenalty.id },
    data: { status: 'waived', waivedAmount: '250.00' },
  });

  const closedLoan = await runNidhiLedgerTransaction((tx) =>
    settleNidhiSecuredLoanInTx(tx, checkerActor, {
      loanId: sanctionedLoan.id,
      closureDecisionId: closureDec.id,
      releasedById: checker.id,
    }),
  );
  assert.equal(closedLoan.status, 'closed');
  // Idempotent closure replay succeeds; conflicting closure actor fails
  const replayedClose = await runNidhiLedgerTransaction((tx) =>
    settleNidhiSecuredLoanInTx(tx, checkerActor, {
      loanId: sanctionedLoan.id,
      closureDecisionId: closureDec.id,
      releasedById: checker.id,
    }),
  );
  assert.equal(replayedClose.status, 'closed');
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        settleNidhiSecuredLoanInTx(tx, checkerActor, {
          loanId: sanctionedLoan.id,
          closureDecisionId: closureDec.id,
          releasedById: maker.id,
        }),
      ),
    /NIDHI_LOAN_CLOSURE_CONFLICT/,
  );
  const securedRecord = await prisma.nidhiSecuredLoan.findUniqueOrThrow({ where: { loanId: sanctionedLoan.id } });
  assert.equal(securedRecord.collateralReleaseStatus, 'RELEASED');
  const releasedRes = await prisma.nidhiDepositReservation.findFirst({
    where: { accountId: fdAccount.id, referenceId: sanctionedLoan.id },
  });
  assert.equal(releasedRes?.status, 'RELEASED');
  const loanAudits = await prisma.auditLog.findMany({
    where: { tenantId, entityType: 'loan', entityId: sanctionedLoan.id },
  });
  assert.ok(loanAudits.some((a) => a.action === 'nidhi_secured_loan_sanctioned'));
  assert.ok(loanAudits.some((a) => a.action === 'nidhi_secured_loan_funded'));
  assert.ok(loanAudits.some((a) => a.action === 'nidhi_loan_repayment_allocated'));
  assert.ok(loanAudits.some((a) => a.action === 'nidhi_secured_loan_settled'));

  // B2 Findings 4-7: Same-member target validation, persistent receipt replay, no duplicate teller movements, derived loan obligations
  const branchCashAcct = await prisma.branchCashAccount.create({
    data: { ...scope, balance: '1000.00' },
  });
  await prisma.$transaction((tx) =>
    openNidhiTellerSessionInTx(tx, checkerActor, { businessDate: day, tellerUserId: checker.id, openingBalance: '1000.00' }),
  );

  // Create RD owned by secondProfile (cross-member ownership test)
  const rdProd = await prisma.nidhiDepositProduct.create({
    data: { ...scope, code: 'RD-D2', kind: 'RD' },
  });
  const rdProdVer = await prisma.nidhiDepositProductVersion.create({
    data: {
      ...scope,
      productId: rdProd.id,
      limitsId: depLimits.id,
      versionCode: 'RD-D2-V1',
      effectiveFrom: new Date(Date.now() - 86_400_000),
      effectiveTo: new Date(Date.now() + 365 * 86_400_000),
      terms: {
        currency: 'INR',
        minimumMonths: 12,
        maximumMonths: 60,
        minimumAmount: '500.00',
        maximumAmount: '100000.00',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '500.00', maxAmount: '100000.00', annualRate: '7.50' }],
        calculation: 'SIMPLE_EQUAL_MONTHS',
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
        lateContributions: false,
        closurePolicyRef: 'closure-pol-1',
        taxPolicyRef: 'tax-pol-1',
        disclosureVersionRef: 'disc-v1',
      },
      evidenceHash: '6'.repeat(64),
      makerId: maker.id,
      checkerId: checker.id,
      approvedAt: date,
    },
  });
  const rdQuote = calculateDepositPreview(depositTerms.parse(rdProdVer.terms), {
    openedOn: day,
    tenureMonths: 12,
    amount: '1000.00',
  });
  const rdAccountOther = await prisma.nidhiDepositAccount.create({
    data: {
      ...scope,
      memberProfileId: secondProfile.id,
      productVersionId: rdProdVer.id,
      shareTermsId: 'st-d2-1',
      eligibleShareCount: 10,
      accountNumber: 'RD-D2-OTHER',
      requestKey: 'req-rd-other',
      kind: 'RD',
      status: 'active',
      openedOn: new Date(`${day}T00:00:00.000Z`),
      maturityDate: new Date(`${rdQuote.maturityDate}T00:00:00.000Z`),
      tenureMonths: 12,
      contractedAmount: '1000.00',
      annualRate: '7.500000',
      quoteHash: depositQuoteHash(rdProdVer.id, rdQuote),
      evidenceHash: '7'.repeat(64),
      nomineeRevision: 'rev-1',
      makerId: maker.id,
      checkerId: checker.id,
      approvedAt: date,
    },
  });

  // Cross-member target rejected
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        postNidhiUnifiedBranchCashCollectionInTx(tx, checkerActor, matrix, {
          memberProfileId: memberProfile.id,
          requestId: 'nuc-req-cross-1',
          collectionDate: day,
          children: [
            {
              targetType: 'rd_installment',
              targetId: rdAccountOther.id,
              requestKey: 'rd-cross-1',
              amount: '1000.00',
              decisionId: 'unused-dec',
            },
          ],
        }),
      ),
    /NIDHI_COLLECTION_TARGET_OWNERSHIP_MISMATCH/,
  );

  // Owned loan with actual instalment obligation
  const colLoan = await prisma.loan.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      customerId: member.id,
      loanCode: 'NL-COL-001',
      principal: '10000.00',
      outstandingPrincipal: '10000.00',
      interestRate: '12.00',
      deduction: '0.00',
      disbursed: '10000.00',
      frequency: 'monthly',
      startDate: date,
      perInstalment: '5100.00',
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
          {
            instalmentNo: 2,
            dueDate: date,
            dueAmount: '5050.00',
            principalComponent: '5000.00',
            interestComponent: '50.00',
            chargesComponent: '0.00',
            status: 'upcoming',
          },
        ],
      },
    },
  });

  // Overpayment above outstanding obligations rejected
  const overpayIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'nuc-overpay-1',
    sequence: 1,
    businessDate: day,
    kind: 'loan_repaid',
    subjectRef: colLoan.id,
    components: { principal: '20000.00' },
  });
  const overpayDec = await makeDecision(colLoan.id, 'repayLoan', overpayIntent);
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        postNidhiLoanRepaymentInTx(tx, checkerActor, matrix, {
          sourceRef: 'nuc-overpay-1',
          sequence: 1,
          businessDate: day,
          decisionId: overpayDec.id,
          loanId: colLoan.id,
          principal: '20000.00',
        }),
      ),
    /NIDHI_LOAN_OVERPAYMENT_PROHIBITED/,
  );

  // Mismatched principal/interest allocation rejected
  const badAllocIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'nuc-bad-alloc-1',
    sequence: 1,
    businessDate: day,
    kind: 'loan_repaid',
    subjectRef: colLoan.id,
    components: { principal: '950.00', interest: '50.00' },
  });
  const badAllocDec = await makeDecision(colLoan.id, 'repayLoan', badAllocIntent);
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        postNidhiLoanRepaymentInTx(tx, checkerActor, matrix, {
          sourceRef: 'nuc-bad-alloc-1',
          sequence: 1,
          businessDate: day,
          decisionId: badAllocDec.id,
          loanId: colLoan.id,
          principal: '950.00',
          interest: '50.00',
        }),
      ),
    /NIDHI_ALLOCATION_BREAKDOWN_MISMATCH/,
  );

  // Unified collection derives principal/interest (1000 = 100 int + 900 prin on Inst 1), persists receipt, updates teller once
  const colIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'nuc-loan-1',
    sequence: 1,
    businessDate: day,
    kind: 'loan_repaid',
    subjectRef: colLoan.id,
    components: { principal: '900.00', interest: '100.00' },
  });
  const colDec = await makeDecision(colLoan.id, 'repayLoan', colIntent);
  const firstUnified = await runNidhiLedgerTransaction((tx) =>
    postNidhiUnifiedBranchCashCollectionInTx(tx, checkerActor, matrix, {
      memberProfileId: memberProfile.id,
      requestId: 'nuc-req-001',
      collectionDate: day,
      children: [
        {
          targetType: 'loan',
          targetId: colLoan.id,
          requestKey: 'nuc-loan-1',
          amount: '1000.00',
          decisionId: colDec.id,
        },
      ],
    }),
  );
  assert.equal(firstUnified.replayed, false);
  const cashAfterFirst = await prisma.branchCashAccount.findUniqueOrThrow({ where: { id: branchCashAcct.id } });
  assert.equal(cashAfterFirst.balance.toFixed(2), '2000.00');

  // Exact replay returns persisted receipt without double-moving teller cash
  const replayedUnified = await runNidhiLedgerTransaction((tx) =>
    postNidhiUnifiedBranchCashCollectionInTx(tx, checkerActor, matrix, {
      memberProfileId: memberProfile.id,
      requestId: 'nuc-req-001',
      collectionDate: day,
      children: [
        {
          targetType: 'loan',
          targetId: colLoan.id,
          requestKey: 'nuc-loan-1',
          amount: '1000.00',
          decisionId: colDec.id,
        },
      ],
    }),
  );
  assert.equal(replayedUnified.replayed, true);
  assert.equal(replayedUnified.receiptRef, firstUnified.receiptRef);
  const cashAfterReplay = await prisma.branchCashAccount.findUniqueOrThrow({ where: { id: branchCashAcct.id } });
  assert.equal(cashAfterReplay.balance.toFixed(2), '2000.00');

  // Mismatched replay with same requestId rejected
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        postNidhiUnifiedBranchCashCollectionInTx(tx, checkerActor, matrix, {
          memberProfileId: memberProfile.id,
          requestId: 'nuc-req-001',
          collectionDate: day,
          children: [
            {
              targetType: 'loan',
              targetId: colLoan.id,
              requestKey: 'nuc-loan-1',
              amount: '1200.00',
              decisionId: colDec.id,
            },
          ],
        }),
      ),
    /NIDHI_COLLECTION_REPLAY_CONFLICT/,
  );

  // Duplicate teller movement with conflicting amount for same eventId rejected
  await assert.rejects(
    () =>
      prisma.$transaction((tx) =>
        recordNidhiTellerMovementInTx(tx, checkerActor, {
          businessDate: day,
          eventId: firstUnified.eventIds[0],
          direction: 'IN',
          amount: '500.00',
        }),
      ),
    /NIDHI_DUPLICATE_TELLER_MOVEMENT_CONFLICT/,
  );

  // Partial instalment interest allocation: 1st partial pays interest first, 2nd partial does NOT re-allocate paid interest
  const partialLoan = await prisma.loan.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      customerId: member.id,
      loanCode: 'NL-PARTIAL-01',
      principal: '10000.00',
      outstandingPrincipal: '10000.00',
      deduction: '0.00',
      disbursed: '10000.00',
      frequency: 'monthly',
      startDate: date,
      perInstalment: '5100.00',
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
          {
            instalmentNo: 2,
            dueDate: date,
            dueAmount: '5050.00',
            principalComponent: '5000.00',
            interestComponent: '50.00',
            chargesComponent: '0.00',
            status: 'upcoming',
          },
        ],
      },
    },
  });
  const part1Alloc = await prisma.$transaction((tx) =>
    deriveLoanRepaymentAllocationInTx(tx, scope, partialLoan.id, '150.00'),
  );
  assert.equal(part1Alloc.interestAmt, '100.00');
  assert.equal(part1Alloc.principalAmt, '50.00');
  const part1Dec = await makeDecision(
    partialLoan.id,
    'repayLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'rep-part-1',
      sequence: 1,
      businessDate: day,
      kind: 'loan_repaid',
      subjectRef: partialLoan.id,
      components: { principal: part1Alloc.principalAmt, interest: part1Alloc.interestAmt },
    }),
  );
  await runNidhiLedgerTransaction((tx) =>
    postNidhiLoanRepaymentInTx(tx, checkerActor, matrix, {
      sourceRef: 'rep-part-1',
      sequence: 1,
      businessDate: day,
      decisionId: part1Dec.id,
      loanId: partialLoan.id,
      principal: part1Alloc.principalAmt,
      interest: part1Alloc.interestAmt,
    }),
  );
  const part2Alloc = await prisma.$transaction((tx) =>
    deriveLoanRepaymentAllocationInTx(tx, scope, partialLoan.id, '200.00'),
  );
  assert.equal(part2Alloc.interestAmt, '0.00', 'Already-paid interest must not be re-allocated');
  assert.equal(part2Alloc.principalAmt, '200.00');

  // Multi-instalment spanning allocation (remaining inst 1 = 4950.00 + inst 2 partial 100.00 = 5050.00)
  const multiAlloc = await prisma.$transaction((tx) =>
    deriveLoanRepaymentAllocationInTx(tx, scope, partialLoan.id, '5050.00'),
  );
  assert.equal(multiAlloc.interestAmt, '50.00');
  assert.equal(multiAlloc.principalAmt, '5000.00');

  // Cross-branch collection rejected
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        postNidhiUnifiedBranchCashCollectionInTx(tx, { ...checkerActor, branchId: south.id }, matrix, {
          memberProfileId: memberProfile.id,
          requestId: 'nuc-cross-branch',
          collectionDate: day,
          children: [{ targetType: 'loan', targetId: colLoan.id, requestKey: 'nuc-xb-1', amount: '100.00', decisionId: colDec.id }],
        }),
      ),
    /NIDHI_/,
  );

  // Atomic multi-item collection rollback: valid 1st item (with valid decision) posts then rolls back when 2nd item fails
  const cashBeforeRollback = (await prisma.branchCashAccount.findUniqueOrThrow({ where: { id: branchCashAcct.id } })).balance.toFixed(2);
  const loanOutBeforeRollback = (await prisma.loan.findUniqueOrThrow({ where: { id: colLoan.id } })).outstandingPrincipal?.toFixed(2);
  const rb1Dec = await makeDecision(
    colLoan.id,
    'repayLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'nuc-rb-1',
      sequence: 1,
      businessDate: day,
      kind: 'loan_repaid',
      subjectRef: colLoan.id,
      components: { principal: '100.00' },
    }),
  );
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        postNidhiUnifiedBranchCashCollectionInTx(tx, checkerActor, matrix, {
          memberProfileId: memberProfile.id,
          requestId: 'nuc-rollback-001',
          collectionDate: day,
          children: [
            { targetType: 'loan', targetId: colLoan.id, requestKey: 'nuc-rb-1', amount: '100.00', decisionId: rb1Dec.id },
            { targetType: 'loan', targetId: 'zzzz-nonexistent-loan-id', requestKey: 'nuc-rb-2', amount: '100.00', decisionId: rb1Dec.id },
          ],
        }),
      ),
    /NIDHI_COLLECTION_TARGET_OWNERSHIP_MISMATCH/,
  );
  const cashAfterRollback = (await prisma.branchCashAccount.findUniqueOrThrow({ where: { id: branchCashAcct.id } })).balance.toFixed(2);
  const loanOutAfterRollback = (await prisma.loan.findUniqueOrThrow({ where: { id: colLoan.id } })).outstandingPrincipal?.toFixed(2);
  assert.equal(cashAfterRollback, cashBeforeRollback);
  assert.equal(loanOutAfterRollback, loanOutBeforeRollback);

  // B3/B4 Findings 8-10: Cheque persistence/clearance/compensating return, day-end derived totals & locking
  const cheque = await prisma.$transaction((tx) =>
    receiveNidhiChequeInstrumentInTx(tx, checkerActor, {
      chequeNumber: 'CHQ-D2-001',
      bankName: 'Synthetic Bank',
      chequeDate: day,
      memberProfileId: memberProfile.id,
      loanId: colLoan.id,
      principalAmt: '500.00',
      interestAmt: '0.00',
    }),
  );
  await prisma.$transaction((tx) => presentNidhiChequeInstrumentInTx(tx, checkerActor, cheque.id));
  const chqBankLine = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'Cheque clearing',
      reference: 'CHQ-CLR-001',
      debit: '0.00',
      credit: '500.00',
      status: 'unmatched',
    },
  });

  // Cross-module bank line reuse rejected (FD funding bank line already has nidhiEvent)
  const chqCrossModDec = await makeDecision(
    colLoan.id,
    'repayLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'chq-xmod-001',
      sequence: 1,
      businessDate: day,
      kind: 'loan_repaid',
      subjectRef: colLoan.id,
      components: { principal: '500.00' },
    }),
  );
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
          chequeId: cheque.id,
          sourceRef: 'chq-xmod-001',
          sequence: 1,
          businessDate: day,
          decisionId: chqCrossModDec.id,
          outcome: 'CLEARED',
          settlementLineId: fdBankLine.id,
        }),
      ),
    /NIDHI_CHEQUE_CLEARING_BANK_EVIDENCE_REQUIRED/,
  );

  // Concurrent cheque clearance on identical bank evidence: one clears, second rejects
  const chqConc = await prisma.$transaction((tx) =>
    receiveNidhiChequeInstrumentInTx(tx, checkerActor, {
      chequeNumber: 'CHQ-D2-CONC',
      bankName: 'Synthetic Bank',
      chequeDate: day,
      memberProfileId: memberProfile.id,
      loanId: colLoan.id,
      principalAmt: '500.00',
      interestAmt: '0.00',
    }),
  );
  await prisma.$transaction((tx) => presentNidhiChequeInstrumentInTx(tx, checkerActor, chqConc.id));
  const chqClearIntent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'chq-clr-001',
    sequence: 1,
    businessDate: day,
    kind: 'loan_repaid',
    subjectRef: colLoan.id,
    components: { principal: '500.00' },
  });
  const chqClearDec = await makeDecision(colLoan.id, 'repayLoan', chqClearIntent);
  const chqConcDec = await makeDecision(
    colLoan.id,
    'repayLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'chq-clr-conc',
      sequence: 1,
      businessDate: day,
      kind: 'loan_repaid',
      subjectRef: colLoan.id,
      components: { principal: '500.00' },
    }),
  );
  const concClearResults = await Promise.allSettled([
    runNidhiLedgerTransaction((tx) =>
      settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
        chequeId: cheque.id,
        sourceRef: 'chq-clr-001',
        sequence: 1,
        businessDate: day,
        decisionId: chqClearDec.id,
        outcome: 'CLEARED',
        settlementLineId: chqBankLine.id,
      }),
    ),
    runNidhiLedgerTransaction((tx) =>
      settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
        chequeId: chqConc.id,
        sourceRef: 'chq-clr-conc',
        sequence: 1,
        businessDate: day,
        decisionId: chqConcDec.id,
        outcome: 'CLEARED',
        settlementLineId: chqBankLine.id,
      }),
    ),
  ]);
  const fulfilledClear = concClearResults.filter((r) => r.status === 'fulfilled');
  const rejectedClear = concClearResults.filter((r) => r.status === 'rejected');
  assert.equal(fulfilledClear.length, 1);
  assert.equal(rejectedClear.length, 1);
  // Normalize deterministic cheque state if chqConc won the race by ensuring `cheque` vs `chqConc` handle
  const activeClearedCheque = fulfilledClear[0].value.cheque;
  const clearedCheque = fulfilledClear[0].value;
  assert.equal(clearedCheque.status, 'CLEARED');
  const consumedChqLine = await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: chqBankLine.id } });
  assert.equal(consumedChqLine.status, 'matched');
  assert.ok(consumedChqLine.matchedJournalLineId);
  const loanAfterChqClear = await prisma.loan.findUniqueOrThrow({ where: { id: colLoan.id } });
  assert.equal(loanAfterChqClear.outstandingPrincipal?.toFixed(2), '8600.00');

  // Reusing the same bank statement line for a second cheque is rejected
  const cheque2 = await prisma.$transaction((tx) =>
    receiveNidhiChequeInstrumentInTx(tx, checkerActor, {
      chequeNumber: 'CHQ-D2-002',
      bankName: 'Synthetic Bank',
      chequeDate: day,
      memberProfileId: memberProfile.id,
      loanId: colLoan.id,
      principalAmt: '500.00',
      interestAmt: '0.00',
    }),
  );
  await prisma.$transaction((tx) => presentNidhiChequeInstrumentInTx(tx, checkerActor, cheque2.id));
  const chq2Intent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'chq-clr-002',
    sequence: 1,
    businessDate: day,
    kind: 'loan_repaid',
    subjectRef: colLoan.id,
    components: { principal: '500.00' },
  });
  const chq2Dec = await makeDecision(colLoan.id, 'repayLoan', chq2Intent);
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
          chequeId: cheque2.id,
          sourceRef: 'chq-clr-002',
          sequence: 1,
          businessDate: day,
          decisionId: chq2Dec.id,
          outcome: 'CLEARED',
          settlementLineId: chqBankLine.id,
        }),
      ),
    /NIDHI_CHEQUE_CLEARING_BANK_EVIDENCE_REQUIRED/,
  );

  // Compensating cheque return restores loan principal, totalCollected, and instalment allocations; exact replay succeeds; conflicting reason rejects
  const chqRevIntent = nidhiReversalIntentRef(checkerActor, {
    sourceRef: 'chq-ret-001',
    sequence: 1,
    businessDate: day,
    originalId: clearedCheque.event!.id,
  });
  const chqRevDec = await makeDecision(colLoan.id, 'correctFinancialEvent', chqRevIntent);
  const returnedCheque = await runNidhiLedgerTransaction((tx) =>
    settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
      chequeId: activeClearedCheque.id,
      sourceRef: 'chq-ret-001',
      sequence: 1,
      businessDate: day,
      decisionId: chqRevDec.id,
      outcome: 'RETURNED',
      returnReason: 'INSUFFICIENT_FUNDS',
    }),
  );
  assert.equal(returnedCheque.status, 'RETURNED');
  const replayedReturn = await runNidhiLedgerTransaction((tx) =>
    settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
      chequeId: activeClearedCheque.id,
      sourceRef: 'chq-ret-001',
      sequence: 1,
      businessDate: day,
      decisionId: chqRevDec.id,
      outcome: 'RETURNED',
      returnReason: 'INSUFFICIENT_FUNDS',
    }),
  );
  assert.equal(replayedReturn.replayed, true);
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
          chequeId: activeClearedCheque.id,
          sourceRef: 'chq-ret-001',
          sequence: 1,
          businessDate: day,
          decisionId: chqRevDec.id,
          outcome: 'RETURNED',
          returnReason: 'DIFFERENT_REASON',
        }),
      ),
    /NIDHI_CHEQUE_RETURN_CONFLICT/,
  );
  const loanAfterChqRet = await prisma.loan.findUniqueOrThrow({
    where: { id: colLoan.id },
    include: { instalments: { orderBy: { instalmentNo: 'asc' } } },
  });
  assert.equal(loanAfterChqRet.outstandingPrincipal?.toFixed(2), '9100.00');
  assert.equal(loanAfterChqRet.totalCollected.toFixed(2), '1000.00');
  assert.equal(loanAfterChqRet.paidCount, 0);
  assert.equal(loanAfterChqRet.instalments[0].receivedAmount.toFixed(2), '1000.00');
  assert.equal(loanAfterChqRet.instalments[0].status, 'partial');

  // Cheque paying off full Inst 1 (4100.00) + Inst 2 interest (50.00) + partial Inst 2 principal (50.00) = 4200.00 -> return reverses paidCount & allocations
  const cheque3 = await prisma.$transaction((tx) =>
    receiveNidhiChequeInstrumentInTx(tx, checkerActor, {
      chequeNumber: 'CHQ-D2-003',
      bankName: 'Synthetic Bank',
      chequeDate: day,
      memberProfileId: memberProfile.id,
      loanId: colLoan.id,
      principalAmt: '4150.00',
      interestAmt: '50.00',
    }),
  );
  await prisma.$transaction((tx) => presentNidhiChequeInstrumentInTx(tx, checkerActor, cheque3.id));
  const chqBankLine3 = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'Cheque clearing 3',
      reference: 'CHQ-CLR-003',
      debit: '0.00',
      credit: '4200.00',
      status: 'unmatched',
    },
  });
  const chq3Intent = nidhiPostingIntentRef(checkerActor, matrix, {
    sourceRef: 'chq-clr-003',
    sequence: 1,
    businessDate: day,
    kind: 'loan_repaid',
    subjectRef: colLoan.id,
    components: { principal: '4150.00', interest: '50.00' },
  });
  const chq3Dec = await makeDecision(colLoan.id, 'repayLoan', chq3Intent);
  const clearedCheque3 = await runNidhiLedgerTransaction((tx) =>
    settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
      chequeId: cheque3.id,
      sourceRef: 'chq-clr-003',
      sequence: 1,
      businessDate: day,
      decisionId: chq3Dec.id,
      outcome: 'CLEARED',
      settlementLineId: chqBankLine3.id,
    }),
  );
  const loanAfterChq3Clear = await prisma.loan.findUniqueOrThrow({
    where: { id: colLoan.id },
    include: { instalments: { orderBy: { instalmentNo: 'asc' } } },
  });
  assert.equal(loanAfterChq3Clear.paidCount, 1);
  assert.equal(loanAfterChq3Clear.instalments[0].status, 'paid');
  assert.equal(loanAfterChq3Clear.instalments[1].status, 'partial');
  assert.equal(loanAfterChq3Clear.outstandingPrincipal?.toFixed(2), '4950.00');

  const chq3RevIntent = nidhiReversalIntentRef(checkerActor, {
    sourceRef: 'chq-ret-003',
    sequence: 1,
    businessDate: day,
    originalId: clearedCheque3.event!.id,
  });
  const chq3RevDec = await makeDecision(colLoan.id, 'correctFinancialEvent', chq3RevIntent);
  await runNidhiLedgerTransaction((tx) =>
    settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
      chequeId: cheque3.id,
      sourceRef: 'chq-ret-003',
      sequence: 1,
      businessDate: day,
      decisionId: chq3RevDec.id,
      outcome: 'RETURNED',
      returnReason: 'STOP_PAYMENT',
    }),
  );
  const loanAfterChq3Ret = await prisma.loan.findUniqueOrThrow({
    where: { id: colLoan.id },
    include: { instalments: { orderBy: { instalmentNo: 'asc' } } },
  });
  assert.equal(loanAfterChq3Ret.paidCount, 0);
  assert.equal(loanAfterChq3Ret.instalments[0].status, 'partial');
  assert.equal(loanAfterChq3Ret.instalments[0].receivedAmount.toFixed(2), '1000.00');
  assert.equal(loanAfterChq3Ret.instalments[1].status, 'upcoming');
  assert.equal(loanAfterChq3Ret.instalments[1].receivedAmount.toFixed(2), '0.00');
  assert.equal(loanAfterChq3Ret.outstandingPrincipal?.toFixed(2), '9100.00');
  assert.equal(loanAfterChq3Ret.totalCollected.toFixed(2), '1000.00');

  // Post-collateral-release cheque return: gold-backed loan paid by cheque, collateral released, then cheque returns -> recovery exception created without silently re-liening gold
  const goldIntakeLoan = await prisma.loan.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      customerId: member.id,
      loanCode: 'NL-GOLD-VAL',
      principal: '0.00',
      outstandingPrincipal: '0.00',
      deduction: '0.00',
      disbursed: '0.00',
      frequency: 'monthly',
      startDate: date,
      perInstalment: '0.00',
      penaltyRate: '0.00',
      totalInstalments: 0,
      tenure: 1,
      status: 'closed',
    },
  });
  const goldCollat = await prisma.goldLoanCollateral.create({
    data: {
      tenantId,
      branchId: north.id,
      loanId: goldIntakeLoan.id,
      customerId: member.id,
      grossWeightGrams: '20.000',
      netWeightGrams: '18.000',
      purityKarat: '22K',
      assessedValue: '60000.00',
      valuationDate: date,
    },
  });
  const goldLoanIntent = buildNidhiLoanSanctionIntent(checkerActor, {
    loanCode: 'NL-GOLD-RET',
    customerId: member.id,
    collateralClass: 'GOLD',
    collateralId: goldCollat.id,
    requestedPrincipal: '10000.00',
    tenureMonths: 1,
    annualRatePct: 12.0,
    startDate: date,
    lendingTermsId: goldTerms.id,
    policyVersionId: version.id,
  });
  const goldSanctDec = await makeDecision('NL-GOLD-RET', 'sanctionSecuredLoan', goldLoanIntent);
  const goldSched = buildNidhiReducingBalanceSchedule({
    principal: '10000.00',
    annualRatePct: 12.0,
    tenureMonths: 1,
    startDate: date,
  });
  const goldTotalPayable = goldSched.reduce((s, r) => s.plus(r.totalDue), new Prisma.Decimal(0)).toFixed(2);
  const goldLoan = await prisma.$transaction(async (tx) => {
    const createdLoan = await tx.loan.create({
      data: {
        ...scope,
        customerId: member.id,
        loanCode: 'NL-GOLD-RET',
        loanType: 'gold',
        isSecured: true,
        principal: '10000.00',
        outstandingPrincipal: '10000.00',
        interestRate: '12.00',
        deduction: '0.00',
        disbursed: '10000.00',
        totalPayable: goldTotalPayable,
        perInstalment: goldSched[0].totalDue,
        frequency: 'monthly',
        tenure: 1,
        totalInstalments: 1,
        penaltyRate: '0.00',
        startDate: date,
        endDate: new Date(`${goldSched[0].dueDate}T00:00:00.000Z`),
        status: 'sanctioned',
        instalments: {
          create: goldSched.map((row) => ({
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
    await tx.goldLoanCollateral.update({
      where: { id: goldCollat.id },
      data: { releaseStatus: 'pledged' },
    });
    await tx.nidhiSecuredLoan.create({
      data: {
        ...scope,
        loanId: createdLoan.id,
        memberProfileId: memberProfile.id,
        lendingTermsId: goldTerms.id,
        collateralClass: 'GOLD',
        collateralId: goldCollat.id,
        goldCollateralId: goldCollat.id,
        sanctionDecisionId: goldSanctDec.id,
        quoteHash: '8'.repeat(64),
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId,
        userId: checker.id,
        action: 'nidhi_secured_loan_sanctioned',
        entityType: 'loan',
        entityId: createdLoan.id,
        newValue: JSON.stringify({ loanCode: createdLoan.loanCode, seededPreCutover: true }),
      },
    });
    return createdLoan;
  });
  const goldFundLine = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'Gold loan disbursement',
      reference: 'fund-gold-ret',
      debit: '10000.00',
      credit: '0.00',
      status: 'unmatched',
    },
  });
  const goldFundAppDec = await makeDecision(
    goldLoan.id,
    'fundSecuredLoan',
    buildNidhiLoanFundingApprovalIntent(checkerActor, {
      loanId: goldLoan.id,
      loanCode: goldLoan.loanCode,
      principal: '10000.00',
      collateralClass: 'GOLD',
      collateralId: goldCollat.id,
      sanctionDecisionId: goldSanctDec.id,
      settlementLineId: goldFundLine.id,
      businessDate: day,
    }),
  );
  const goldFundLedgDec = await makeDecision(
    goldLoan.id,
    'fundSecuredLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'fund-gold-ret',
      sequence: 1,
      businessDate: day,
      kind: 'loan_funded',
      subjectRef: goldLoan.id,
      components: { principal: '10000.00' },
    }),
  );
  const fundedGoldLoan = await runNidhiLedgerTransaction((tx) =>
    fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
      loanId: goldLoan.id,
      sourceRef: 'fund-gold-ret',
      sequence: 1,
      businessDate: day,
      fundingDecisionId: goldFundAppDec.id,
      ledgerDecisionId: goldFundLedgDec.id,
      settlementLineId: goldFundLine.id,
    }),
  );
  const goldPayoffAlloc = await prisma.$transaction((tx) =>
    deriveLoanRepaymentAllocationInTx(tx, scope, goldLoan.id, goldLoan.totalPayable!.toFixed(2)),
  );
  const goldChq = await prisma.$transaction((tx) =>
    receiveNidhiChequeInstrumentInTx(tx, checkerActor, {
      chequeNumber: 'CHQ-GOLD-RET',
      bankName: 'Synthetic Bank',
      chequeDate: day,
      memberProfileId: memberProfile.id,
      loanId: goldLoan.id,
      principalAmt: goldPayoffAlloc.principalAmt,
      interestAmt: goldPayoffAlloc.interestAmt,
    }),
  );
  await prisma.$transaction((tx) => presentNidhiChequeInstrumentInTx(tx, checkerActor, goldChq.id));
  const goldChqLine = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'Gold payoff cheque',
      reference: 'chq-gold-clr',
      debit: '0.00',
      credit: goldLoan.totalPayable!.toFixed(2),
      status: 'unmatched',
    },
  });
  const goldChqClrDec = await makeDecision(
    goldLoan.id,
    'repayLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'chq-gold-clr',
      sequence: 1,
      businessDate: day,
      kind: 'loan_repaid',
      subjectRef: goldLoan.id,
      components: { principal: goldPayoffAlloc.principalAmt, interest: goldPayoffAlloc.interestAmt },
    }),
  );
  const clearedGoldChq = await runNidhiLedgerTransaction((tx) =>
    settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
      chequeId: goldChq.id,
      sourceRef: 'chq-gold-clr',
      sequence: 1,
      businessDate: day,
      decisionId: goldChqClrDec.id,
      outcome: 'CLEARED',
      settlementLineId: goldChqLine.id,
    }),
  );
  const goldCloseDec = await makeDecision(
    goldLoan.id,
    'recoverLoan',
    buildNidhiLoanClosureIntent(checkerActor, {
      loanId: goldLoan.id,
      loanCode: goldLoan.loanCode,
      collateralClass: 'GOLD',
      collateralId: goldCollat.id,
      fundingEventId: fundedGoldLoan.event.id,
      releasedById: checker.id,
    }),
  );
  await runNidhiLedgerTransaction((tx) =>
    settleNidhiSecuredLoanInTx(tx, checkerActor, {
      loanId: goldLoan.id,
      closureDecisionId: goldCloseDec.id,
      releasedById: checker.id,
    }),
  );
  const goldChqRetDec = await makeDecision(
    goldLoan.id,
    'correctFinancialEvent',
    nidhiReversalIntentRef(checkerActor, {
      sourceRef: 'chq-gold-ret',
      sequence: 1,
      businessDate: day,
      originalId: clearedGoldChq.event!.id,
    }),
  );
  const postReleaseReturn = await runNidhiLedgerTransaction((tx) =>
    settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
      chequeId: goldChq.id,
      sourceRef: 'chq-gold-ret',
      sequence: 1,
      businessDate: day,
      decisionId: goldChqRetDec.id,
      outcome: 'RETURNED',
      returnReason: 'CHEQUE_DISHONOURED_POST_RELEASE',
    }),
  );
  assert.equal(postReleaseReturn.recoveryExceptionRequired, true);
  const reopenedGoldLoan = await prisma.loan.findUniqueOrThrow({ where: { id: goldLoan.id } });
  assert.equal(reopenedGoldLoan.status, 'overdue');
  assert.equal(reopenedGoldLoan.outstandingPrincipal?.toFixed(2), '10000.00');
  const goldSecuredAfterRet = await prisma.nidhiSecuredLoan.findUniqueOrThrow({ where: { loanId: goldLoan.id } });
  assert.equal(goldSecuredAfterRet.collateralReleaseStatus, 'RELEASED', 'Must NOT silently recreate released collateral lien');
  const recoveryReq = await prisma.approvalRequest.findFirst({
    where: { tenantId, entityType: 'loan', entityId: goldLoan.id, requestType: 'post_release_recovery_exception' },
  });
  assert.ok(recoveryReq, 'Post-release recovery exception ApprovalRequest must be created');

  // Day-end close: maker cannot self-approve; cash variance enters EXCEPTION_REVIEW; independent variance approval or balanced close locks day; authorized reopen re-opens day
  const openSession = await prisma.nidhiTellerSession.findFirstOrThrow({
    where: { tenantId, appType, branchId: north.id },
  });
  // Re-point session teller to maker so checker is independent
  await prisma.nidhiTellerSession.update({
    where: { id: openSession.id },
    data: { tellerUserId: maker.id, openedById: maker.id },
  });

  const dayCloseIntent = buildNidhiDayCloseApprovalIntent(checkerActor, {
    sessionId: openSession.id,
    businessDate: day,
    openingCash: '1000.00',
    collectedCash: '1000.00',
    disbursedCash: '0.00',
    expectedClosing: '2000.00',
    countedClosing: '1500.00',
    receiptCount: 1,
    counts: [{ denomination: 500, pieceCount: 3 }],
  });
  const dayCloseDec = await makeDecision(openSession.id, 'transferBranchCash', dayCloseIntent);

  await assert.rejects(() => prisma.$transaction((tx) => executeNidhiBusinessDayCloseInTx(tx, checkerActor, {
    businessDate: day, closeDecisionId: dayCloseDec.id, counts: [{ denomination: 100, pieceCount: 15 }],
  })), /NIDHI_LEDGER_POLICY_REQUIRED/);

  const varianceClose = await prisma.$transaction((tx) =>
    executeNidhiBusinessDayCloseInTx(tx, checkerActor, {
      businessDate: day,
      closeDecisionId: dayCloseDec.id,
      counts: [{ denomination: 500, pieceCount: 3 }], // 1500 != 2000
    }),
  );
  assert.equal(varianceClose.status, 'EXCEPTION_REVIEW');
  const sessionInReview = await prisma.nidhiTellerSession.findUniqueOrThrow({ where: { id: openSession.id } });
  assert.equal(sessionInReview.status, 'EXCEPTION_REVIEW');
  assert.equal(sessionInReview.variance?.toFixed(2), '-500.00');

  // Independent checker approves cash variance and closes the day
  const approvedVarClose = await prisma.$transaction((tx) =>
    approveNidhiCashVarianceAndCloseInTx(tx, checkerActor, {
      businessDate: day,
      closeDecisionId: dayCloseDec.id,
      counts: [{ denomination: 500, pieceCount: 3 }],
      remarks: 'Approved ₹500 cash shortage for review',
    }),
  );
  assert.equal(approvedVarClose.status, 'CLOSED');
  assert.equal(approvedVarClose.variance, '-500.00');
  assert.equal(approvedVarClose.dayClosingLog.collectedCash.toFixed(2), '1000.00');

  // Post-close movement rejected
  await assert.rejects(
    () =>
      prisma.$transaction((tx) =>
        recordNidhiTellerMovementInTx(tx, checkerActor, {
          businessDate: day,
          eventId: chqRevDec.id,
          direction: 'IN',
          amount: '100.00',
        }),
      ),
    /NIDHI_BUSINESS_DAY_ALREADY_CLOSED/,
  );

  // Authorized business day reopen allows concurrent collection to proceed cleanly
  const reopenIntent = buildNidhiDayReopenApprovalIntent(checkerActor, {
    sessionId: openSession.id,
    businessDate: day,
    reason: 'Late teller correction',
  });
  const reopenDec = await makeDecision(openSession.id, 'transferBranchCash', reopenIntent);
  const reopened = await prisma.$transaction((tx) =>
    reopenNidhiBusinessDayInTx(tx, checkerActor, {
      businessDate: day,
      reopenDecisionId: reopenDec.id,
      reason: 'Late teller correction',
    }),
  );
  assert.equal(reopened.status, 'OPEN');

  const concColDec = await makeDecision(
    colLoan.id,
    'repayLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'nuc-conc-loan',
      sequence: 1,
      businessDate: day,
      kind: 'loan_repaid',
      subjectRef: colLoan.id,
      components: { principal: '500.00' },
    }),
  );
  const concUnified = await Promise.all([
    runNidhiLedgerTransaction((tx) =>
      postNidhiUnifiedBranchCashCollectionInTx(tx, checkerActor, matrix, {
        memberProfileId: memberProfile.id,
        requestId: 'nuc-conc-001',
        collectionDate: day,
        children: [{ targetType: 'loan', targetId: colLoan.id, requestKey: 'nuc-conc-loan', amount: '500.00', decisionId: concColDec.id }],
      }),
    ),
    runNidhiLedgerTransaction((tx) =>
      postNidhiUnifiedBranchCashCollectionInTx(tx, checkerActor, matrix, {
        memberProfileId: memberProfile.id,
        requestId: 'nuc-conc-001',
        collectionDate: day,
        children: [{ targetType: 'loan', targetId: colLoan.id, requestKey: 'nuc-conc-loan', amount: '500.00', decisionId: concColDec.id }],
      }),
    ),
  ]);
  assert.equal(concUnified[0].receiptRef, concUnified[1].receiptRef);
  assert.ok(concUnified.some((r) => r.replayed === false) && concUnified.some((r) => r.replayed === true));

  // B5 Findings 11-13: Effective deposit liabilities, approved statutory inputs, non-zero NPA/provisioning, operational queue counts
  const statInput = await proposeNidhiStatutoryInput(makerActor, {
    asOfDate: day,
    effectiveFrom: day,
    effectiveTo: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
    paidUpEquityShareCapital: '1500000.00',
    netOwnedFunds: '2500000.00',
    eligibleUnencumberedReserve: '500000.00',
    approvedReserveReferenceDate: `${day.slice(0, 4)}-10-31`,
    npaGrossAmount: '12500.00',
    npaProvisionHeld: '1875.00',
    evidenceHash: '8'.repeat(64),
    sourceDocumentRef: 'CA-CERT-2026-Q3',
    caReviewerId: 'ca-001',
  });
  await assert.rejects(
    () => approveNidhiStatutoryInput(makerActor, statInput.id, '8'.repeat(64)),
    /NIDHI_POLICY_(CHECKER_REQUIRED|AUTHORITY_DENIED)/,
  );
  await approveNidhiStatutoryInput(checkerActor, statInput.id, '8'.repeat(64));
  await assert.rejects(
    () => prisma.nidhiStatutoryInput.update({ where: { id: statInput.id }, data: { npaGrossAmount: '0.00' } }),
    /IMMUTABLE_NIDHI_STATUTORY_INPUT/,
  );

  // Historical deposit liability: paid interest, settlement, renewal, reversals & effective accounting dates
  const nextDayDate = new Date(date.getTime() + 86_400_000);
  const nextDay = nextDayDate.toISOString().slice(0, 10);
  const makeHistJournal = async (tag: string, entryDate: Date) =>
    prisma.journalEntry.create({
      data: {
        tenantId,
        appType,
        branchId: north.id,
        entryDate,
        sourceType: 'nidhi_sandbox',
        sourceId: tag,
        dedupKey: `${tag}-${Date.now()}`,
        totalDebit: '1000.00',
        totalCredit: '1000.00',
        createdById: maker.id,
        approvedById: checker.id,
        approvedAt: new Date(),
      },
    });
  const histDepDec = await makeDecision('hist-dep-01', 'depositFunds', 'hist-dep-intent-01');
  const tempContribEv = await prisma.nidhiFinancialEvent.create({
    data: {
      ...scope,
      kind: 'deposit_funded',
      subjectRef: fdAccount.id,
      sourceRef: 'hist-temp-contrib',
      sequence: 1,
      businessDate: date,
      matrixHash: nidhiPostingMatrixHash(matrix),
      requestHash: 'a'.repeat(64),
      allocation: { components: { principal: '10000.00' } },
      policyDecisionId: histDepDec.id,
      journalEntryId: (await makeHistJournal('hist-synth-01', date)).id,
    },
  });
  await prisma.nidhiDepositContribution.create({
    data: {
      ...scope,
      accountId: fdAccount.id,
      requestKey: 'hist-temp-contrib',
      amount: '10000.00',
      valueDate: date,
      eventId: tempContribEv.id,
    },
  });
  // Reverse tempContribEv on nextDay (after `day`) -> must STILL count on `day`, excluded on `nextDay`
  const tempRevDec = await makeDecision('hist-dep-rev-01', 'correctFinancialEvent', 'hist-dep-rev-intent-01');
  await prisma.nidhiFinancialEvent.create({
    data: {
      ...scope,
      kind: 'reversal',
      subjectRef: fdAccount.id,
      sourceRef: 'hist-temp-contrib-rev',
      sequence: 1,
      businessDate: nextDayDate,
      matrixHash: nidhiPostingMatrixHash(matrix),
      requestHash: 'b'.repeat(64),
      allocation: { components: { principal: '10000.00' } },
      policyDecisionId: tempRevDec.id,
      journalEntryId: (await makeHistJournal('hist-synth-02', nextDayDate)).id,
      reversesEventId: tempContribEv.id,
    },
  });

  // Periodic interest paid (1200.00) on `day`
  const intPaidDec = await makeDecision('hist-int-paid-01', 'payInterest', 'hist-int-paid-intent-01');
  const intPaidEv = await prisma.nidhiFinancialEvent.create({
    data: {
      ...scope,
      kind: 'interest_paid',
      subjectRef: fdAccount.id,
      sourceRef: 'hist-int-paid',
      sequence: 1,
      businessDate: date,
      matrixHash: nidhiPostingMatrixHash(matrix),
      requestHash: 'c'.repeat(64),
      allocation: { components: { net: '1200.00', withholding: '0.00' } },
      policyDecisionId: intPaidDec.id,
      journalEntryId: (await makeHistJournal('hist-synth-03', date)).id,
    },
  });
  const pBatch = await prisma.nidhiPayoutBatch.create({
    data: {
      ...scope,
      batchKey: 'batch-hist-01',
      payoutType: 'PERIODIC_INTEREST',
      businessDate: date,
      status: 'SETTLED',
      totalGross: '1200.00',
      totalTax: '0.00',
      totalNet: '1200.00',
      itemCount: 1,
      payloadHash: 'e'.repeat(64),
      makerId: maker.id,
      checkerId: checker.id,
    },
  });
  const pOblig = await prisma.nidhiPayoutObligation.create({
    data: {
      ...scope,
      sourceType: 'DEPOSIT_PERIOD',
      sourceId: fdAccount.id,
      periodCutoff: date,
      memberProfileId: memberProfile.id,
      accountId: fdAccount.id,
      contractVersionId: version.id,
      grossAmount: '1200.00',
      previouslyWithheld: '0.00',
      taxAmount: '0.00',
      netAmount: '1200.00',
      beneficiarySnapshot: { account: 'SYNTH-001' },
      status: 'SETTLED',
    },
  });
  await prisma.nidhiPayoutAttempt.create({
    data: {
      ...scope,
      obligationId: pOblig.id,
      batchId: pBatch.id,
      attemptNo: 1,
      grossAmount: '1200.00',
      taxAmount: '0.00',
      netAmount: '1200.00',
      status: 'CONFIRMED',
      financialEventId: intPaidEv.id,
    },
  });

  // Paid settlement (25000.00 principal) on `day`
  const matPaidDec = await makeDecision('hist-mat-paid-01', 'closeDeposit', 'hist-mat-paid-intent-01');
  const matPaidEv = await prisma.nidhiFinancialEvent.create({
    data: {
      ...scope,
      kind: 'maturity_paid',
      subjectRef: fdAccount.id,
      sourceRef: 'hist-mat-paid',
      sequence: 1,
      businessDate: date,
      matrixHash: nidhiPostingMatrixHash(matrix),
      requestHash: 'd'.repeat(64),
      allocation: { components: { amount: '25000.00' } },
      policyDecisionId: matPaidDec.id,
      journalEntryId: (await makeHistJournal('hist-synth-04', date)).id,
    },
  });
  await prisma.nidhiDepositSettlement.create({
    data: {
      ...scope,
      accountId: fdAccount.id,
      requestKey: 'settle-b5-test',
      settlementType: 'MATURITY',
      status: 'PAID',
      requestedDate: date,
      businessDate: date,
      fundedPrincipal: '25000.00',
      grossEarnedInterest: '0.00',
      interestAlreadyPaid: '0.00',
      excessInterestRecovery: '0.00',
      taxWithheld: '0.00',
      netPayable: '25000.00',
      eligibleRate: '8.000000',
      elapsedDays: 365,
      elapsedMonths: 12,
      policyVersionId: version.id,
      quoteHash: '9'.repeat(64),
      evidenceHash: '9'.repeat(64),
      makerId: maker.id,
      checkerId: checker.id,
      payoutEventId: matPaidEv.id,
    },
  });

  const liabOnDay = await prisma.$transaction((tx) => computeEffectiveDepositLiabilityInTx(tx, tenantId, appType, date));
  // 100000.00 + 10000.00 (reversed nextDay) - 1200.00 (paid interest) - 25000.00 (paid settlement) = 83800.00
  assert.equal(liabOnDay, '83800.00');
  const liabOnNextDay = await prisma.$transaction((tx) =>
    computeEffectiveDepositLiabilityInTx(tx, tenantId, appType, nextDayDate),
  );
  // After nextDay reversal of 10000.00: 73800.00
  assert.equal(liabOnNextDay, '73800.00');

  const entitySnap = await buildAuthoritativeEntityComplianceSnapshot(checkerActor, day);
  assert.equal(entitySnap.dataAvailable, true);
  assert.equal(entitySnap.metrics.npaGrossAmount, '12500.00');
  assert.equal(entitySnap.metrics.npaProvisionHeld, '1875.00');
  assert.equal(entitySnap.metrics.currentDepositsOutstanding, '83800.00');
  // Ledger reconciliation flags discrepancies when GL/events disagree with sub-ledger balances, and reads array-shaped event allocations
  assert.ok(entitySnap.reviewReasons.includes('LEDGER_LOAN_PRINCIPAL_DISCREPANCY'));
  assert.ok(entitySnap.reviewReasons.includes('STATUTORY_NPA_DERIVED_DISCREPANCY'));
  assert.ok(entitySnap.reviewReasons.includes('STATUTORY_PROVISION_DERIVED_DISCREPANCY'));
  assert.notEqual(entitySnap.ledgerReconciliation.ledgerLoanPrincipalOutstanding, '0.00');
  assert.equal(entitySnap.statutoryVsDerivedDifferences.npaGrossDifference, '12500.00');
  assert.ok(entitySnap.ledgerReconciliation);
  assert.equal(typeof nextDay, 'string');

  // Historical NPA classification as of past reporting date remains intact even after loan is subsequently closed today
  const pastStartDate = new Date(date.getTime() - 120 * 86_400_000);
  const pastDueDate = new Date(date.getTime() - 100 * 86_400_000);
  const pastReportDate = new Date(date.getTime() - 5 * 86_400_000);
  const pastReportStr = pastReportDate.toISOString().slice(0, 10);
  const histNpaLoan = await prisma.loan.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      customerId: member.id,
      loanCode: 'NL-HIST-NPA-01',
      principal: '20000.00',
      outstandingPrincipal: '0.00',
      deduction: '0.00',
      disbursed: '20000.00',
      frequency: 'monthly',
      startDate: pastStartDate,
      perInstalment: '20000.00',
      penaltyRate: '0.00',
      totalInstalments: 1,
      tenure: 1,
      status: 'closed',
      closedAt: date,
      isSecured: true,
      instalments: {
        create: [
          {
            instalmentNo: 1,
            dueDate: pastDueDate,
            dueAmount: '20000.00',
            principalComponent: '20000.00',
            interestComponent: '0.00',
            chargesComponent: '0.00',
            receivedAmount: '20000.00',
            status: 'paid',
          },
        ],
      },
    },
  });
  const histNpaFundDec = await makeDecision('hist-npa-fund', 'fundSecuredLoan', 'hist-npa-fund-intent');
  await prisma.nidhiFinancialEvent.create({
    data: {
      ...scope,
      kind: 'loan_funded',
      subjectRef: histNpaLoan.id,
      sourceRef: 'hist-npa-fund',
      sequence: 1,
      businessDate: pastStartDate,
      matrixHash: nidhiPostingMatrixHash(matrix),
      requestHash: '7'.repeat(64),
      allocation: [{ component: 'principal', amount: '20000.00' }],
      policyDecisionId: histNpaFundDec.id,
      journalEntryId: (await makeHistJournal('hist-npa-j1', pastStartDate)).id,
    },
  });
  const histNpaRepayDec = await makeDecision('hist-npa-repay', 'repayLoan', 'hist-npa-repay-intent');
  await prisma.nidhiFinancialEvent.create({
    data: {
      ...scope,
      kind: 'loan_repaid',
      subjectRef: histNpaLoan.id,
      sourceRef: 'hist-npa-repay',
      sequence: 1,
      businessDate: date,
      matrixHash: nidhiPostingMatrixHash(matrix),
      requestHash: '6'.repeat(64),
      allocation: [{ component: 'principal', amount: '20000.00' }],
      policyDecisionId: histNpaRepayDec.id,
      journalEntryId: (await makeHistJournal('hist-npa-j2', date)).id,
    },
  });
  const histSnap = await buildAuthoritativeEntityComplianceSnapshot(checkerActor, pastReportStr);
  // As of 5 days ago (95 days past pastDueDate), histNpaLoan was >90d overdue -> NPA = 20000.00, 15% provision = 3000.00
  assert.equal(histSnap.derivedLoanNpaGross, '20000.00');
  assert.equal(histSnap.derivedLoanProvision, '3000.00');

  // Negative deposit liability is never silently clamped to 0.00 and flags NEGATIVE_DEPOSIT_LIABILITY_DETECTED
  const negDate = new Date(pastStartDate.getTime() - 10 * 86_400_000);
  const negStr = negDate.toISOString().slice(0, 10);
  const negPaidDec = await makeDecision('hist-neg-int', 'payInterest', 'hist-neg-int-intent');
  const negPaidEv = await prisma.nidhiFinancialEvent.create({
    data: {
      ...scope,
      kind: 'interest_paid',
      subjectRef: fdAccount.id,
      sourceRef: 'hist-neg-int-paid',
      sequence: 1,
      businessDate: negDate,
      matrixHash: nidhiPostingMatrixHash(matrix),
      requestHash: 'f'.repeat(64),
      allocation: [{ component: 'net', amount: '500.00' }],
      policyDecisionId: negPaidDec.id,
      journalEntryId: (await makeHistJournal('hist-neg-j', negDate)).id,
    },
  });
  await prisma.nidhiPayoutAttempt.create({
    data: {
      ...scope,
      obligationId: pOblig.id,
      batchId: pBatch.id,
      attemptNo: 2,
      grossAmount: '500.00',
      taxAmount: '0.00',
      netAmount: '500.00',
      status: 'CONFIRMED',
      financialEventId: negPaidEv.id,
    },
  });
  const negLiab = await prisma.$transaction((tx) => computeEffectiveDepositLiabilityInTx(tx, tenantId, appType, negDate));
  assert.equal(negLiab, '-500.00');
  const negSnap = await buildAuthoritativeEntityComplianceSnapshot(checkerActor, negStr);
  assert.ok(negSnap.reviewReasons.includes('NEGATIVE_DEPOSIT_LIABILITY_DETECTED'));

  // Property collateral end-to-end lifecycle: terms -> sanction -> fund -> repay -> independent collateral release -> close
  const propTerms = await proposeNidhiLendingPolicyTerms(makerActor, {
    policyVersionId: version.id,
    collateralClass: 'PROPERTY',
    maxLtvPct: '50.00',
    maxTenureMonths: 84,
    maxRateSpreadPct: '7.50',
    memberExposureCap: '500000.00',
    maxValuationAgeDays: 30,
    evidenceHash: 'a'.repeat(64),
  });
  await approveNidhiLendingPolicyTerms(checkerActor, propTerms.id, 'a'.repeat(64));
  const propIntakeLoan = await prisma.loan.create({
    data: {
      tenantId,
      appType,
      branchId: north.id,
      customerId: secondCust.id,
      loanCode: 'NL-PROP-VAL',
      principal: '0.00',
      outstandingPrincipal: '0.00',
      deduction: '0.00',
      disbursed: '0.00',
      frequency: 'monthly',
      startDate: date,
      perInstalment: '0.00',
      penaltyRate: '0.00',
      totalInstalments: 0,
      tenure: 1,
      status: 'closed',
    },
  });
  const propCollat = await prisma.propertyCollateral.create({
    data: {
      tenantId,
      branchId: north.id,
      loanId: propIntakeLoan.id,
      customerId: secondCust.id,
      propertyType: 'RESIDENTIAL',
      marketValue: '200000.00',
      valuationDate: date,
      mortgageStatus: 'mortgaged',
    },
  });
  const propSanctDec = await makeDecision(
    'NL-PROP-001',
    'sanctionSecuredLoan',
    buildNidhiLoanSanctionIntent(checkerActor, {
      loanCode: 'NL-PROP-001',
      customerId: secondCust.id,
      collateralClass: 'PROPERTY',
      collateralId: propCollat.id,
      requestedPrincipal: '50000.00',
      tenureMonths: 1,
      annualRatePct: 12.0,
      startDate: date,
      lendingTermsId: propTerms.id,
      policyVersionId: version.id,
    }),
  );
  const propSched = buildNidhiReducingBalanceSchedule({
    principal: '50000.00',
    annualRatePct: 12.0,
    tenureMonths: 1,
    startDate: date,
  });
  const propTotalPayable = propSched.reduce((s, r) => s.plus(r.totalDue), new Prisma.Decimal(0)).toFixed(2);
  const propLoan = await prisma.$transaction(async (tx) => {
    const createdLoan = await tx.loan.create({
      data: {
        ...scope,
        customerId: secondCust.id,
        loanCode: 'NL-PROP-001',
        loanType: 'property',
        isSecured: true,
        principal: '50000.00',
        outstandingPrincipal: '50000.00',
        interestRate: '12.00',
        deduction: '0.00',
        disbursed: '50000.00',
        totalPayable: propTotalPayable,
        perInstalment: propSched[0].totalDue,
        frequency: 'monthly',
        tenure: 1,
        totalInstalments: 1,
        penaltyRate: '0.00',
        startDate: date,
        endDate: new Date(`${propSched[0].dueDate}T00:00:00.000Z`),
        status: 'sanctioned',
        instalments: {
          create: propSched.map((row) => ({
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
    await tx.nidhiSecuredLoan.create({
      data: {
        ...scope,
        loanId: createdLoan.id,
        memberProfileId: secondProfile.id,
        lendingTermsId: propTerms.id,
        collateralClass: 'PROPERTY',
        collateralId: propCollat.id,
        propertyCollateralId: propCollat.id,
        sanctionDecisionId: propSanctDec.id,
        quoteHash: '7'.repeat(64),
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId,
        userId: checker.id,
        action: 'nidhi_secured_loan_sanctioned',
        entityType: 'loan',
        entityId: createdLoan.id,
        newValue: JSON.stringify({ loanCode: createdLoan.loanCode, seededPreCutover: true }),
      },
    });
    return createdLoan;
  });
  const propFundLine = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'Property loan disbursement',
      reference: 'fund-prop-001',
      debit: '50000.00',
      credit: '0.00',
      status: 'unmatched',
    },
  });
  const propFundAppDec = await makeDecision(
    propLoan.id,
    'fundSecuredLoan',
    buildNidhiLoanFundingApprovalIntent(checkerActor, {
      loanId: propLoan.id,
      loanCode: propLoan.loanCode,
      principal: '50000.00',
      collateralClass: 'PROPERTY',
      collateralId: propCollat.id,
      sanctionDecisionId: propSanctDec.id,
      settlementLineId: propFundLine.id,
      businessDate: day,
    }),
  );
  const propFundLedgDec = await makeDecision(
    propLoan.id,
    'fundSecuredLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'fund-prop-001',
      sequence: 1,
      businessDate: day,
      kind: 'loan_funded',
      subjectRef: propLoan.id,
      components: { principal: '50000.00' },
    }),
  );
  const fundedPropLoan = await runNidhiLedgerTransaction((tx) =>
    fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
      loanId: propLoan.id,
      sourceRef: 'fund-prop-001',
      sequence: 1,
      businessDate: day,
      fundingDecisionId: propFundAppDec.id,
      ledgerDecisionId: propFundLedgDec.id,
      settlementLineId: propFundLine.id,
    }),
  );
  const propAlloc = await prisma.$transaction((tx) =>
    deriveLoanRepaymentAllocationInTx(tx, scope, propLoan.id, propLoan.totalPayable!.toFixed(2)),
  );
  const propRepDec = await makeDecision(
    propLoan.id,
    'repayLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'rep-prop-001',
      sequence: 1,
      businessDate: day,
      kind: 'loan_repaid',
      subjectRef: propLoan.id,
      components: { principal: propAlloc.principalAmt, interest: propAlloc.interestAmt },
    }),
  );
  await runNidhiLedgerTransaction((tx) =>
    postNidhiLoanRepaymentInTx(tx, checkerActor, matrix, {
      sourceRef: 'rep-prop-001',
      sequence: 1,
      businessDate: day,
      decisionId: propRepDec.id,
      loanId: propLoan.id,
      principal: propAlloc.principalAmt,
      interest: propAlloc.interestAmt,
    }),
  );
  const propCloseDec = await makeDecision(
    propLoan.id,
    'recoverLoan',
    buildNidhiLoanClosureIntent(checkerActor, {
      loanId: propLoan.id,
      loanCode: propLoan.loanCode,
      collateralClass: 'PROPERTY',
      collateralId: propCollat.id,
      fundingEventId: fundedPropLoan.event.id,
      releasedById: checker.id,
    }),
  );
  const closedPropLoan = await runNidhiLedgerTransaction((tx) =>
    settleNidhiSecuredLoanInTx(tx, checkerActor, {
      loanId: propLoan.id,
      closureDecisionId: propCloseDec.id,
      releasedById: checker.id,
    }),
  );
  assert.equal(closedPropLoan.status, 'closed');
  const propAfterRel = await prisma.propertyCollateral.findUniqueOrThrow({ where: { id: propCollat.id } });
  assert.equal(propAfterRel.mortgageStatus, 'released');

  // Operational queue counts & approval workflow persistence + cross-tenant / production safeguards
  const pendingReq = await prisma.approvalRequest.create({
    data: {
      tenantId,
      appType,
      requestType: 'loan_sanction',
      entityType: 'loan',
      entityId: colLoan.id,
      requestedById: maker.id,
      requestedChanges: JSON.stringify({ principal: '10000.00' }),
      status: 'pending',
    },
  });
  const qBefore = await getNidhiOperationalQueueCounts(scope);
  assert.ok(qBefore.pendingApprovals >= 1);

  const secondChecker = await prisma.user.create({
    data: { tenantId, appType, branchId: north.id, role: 'admin', name: 'Second Checker', username: 'dev2-checker-2', phone: '0000000491' },
  });
  await grantNidhiFinancialAuthority(checkerActor, {
    targetUserId: secondChecker.id, authorityRole: 'checker', branchId: north.id, reason: 'Synthetic review race',
  });
  const journalCountBeforeReview = await prisma.nidhiFinancialEvent.count({ where: scope });
  const race = await Promise.allSettled([
    evaluateNidhiApprovalFromServer(checkerActor, {
      approvalRequestId: pendingReq.id, action: 'APPROVE', reviewNotes: 'Reviewed by first checker',
    }),
    evaluateNidhiApprovalFromServer({ ...scope, userId: secondChecker.id }, {
      approvalRequestId: pendingReq.id, action: 'REJECT', reviewNotes: 'Reviewed by second checker',
    }),
  ]);
  const fulfilled = race.filter((result) => result.status === 'fulfilled');
  const rejected = race.filter((result) => result.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.match(String(rejected[0].reason), /NIDHI_APPROVAL_ALREADY_DECIDED/);
  const updatedReq = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: pendingReq.id } });
  assert.equal(updatedReq.status, fulfilled[0].value.nextStatus.toLowerCase());
  assert.equal(fulfilled[0].value.executionAllowed, false);
  assert.equal(await prisma.auditLog.count({
    where: { tenantId, action: { in: ['nidhi_approval_approved', 'nidhi_approval_rejected'] },
      newValue: { contains: pendingReq.id } },
  }), 1);
  assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), journalCountBeforeReview);

  // Cross-tenant rejection on entity compliance snapshot & approval evaluation
  await assert.rejects(
    () => evaluateNidhiApprovalFromServer({ ...checkerActor, tenantId: 'other-tenant' }, { approvalRequestId: pendingReq.id, action: 'APPROVE' }),
    /NIDHI_/,
  );

  // Cheque return with missing allocation audit evidence must raise a reconciliation exception (no LIFO fallback)
  const noAuditDerived = await prisma.$transaction((tx) =>
    deriveLoanRepaymentAllocationInTx(tx, scope, colLoan.id, '500.00'),
  );
  const noAuditCheque = await runNidhiLedgerTransaction((tx) =>
    receiveNidhiChequeInstrumentInTx(tx, checkerActor, {
      chequeNumber: 'CHQ-NO-AUD-01',
      bankName: 'Synthetic Bank',
      chequeDate: day,
      memberProfileId: memberProfile.id,
      loanId: colLoan.id,
      principalAmt: noAuditDerived.principalAmt,
      interestAmt: noAuditDerived.interestAmt,
    }),
  );
  await runNidhiLedgerTransaction((tx) => presentNidhiChequeInstrumentInTx(tx, checkerActor, noAuditCheque.id));
  const noAuditBankLine = await prisma.bankStatementLine.create({
    data: {
      statementId: stmt.id,
      postingDate: date,
      description: 'Cheque clearing without allocation audit',
      reference: 'chq-clear-no-aud-01',
      debit: '0.00',
      credit: '500.00',
      status: 'unmatched',
    },
  });
  const noAuditComponents: Record<string, string> = { principal: noAuditDerived.principalAmt };
  if (noAuditDerived.interestAmt !== '0.00') noAuditComponents.interest = noAuditDerived.interestAmt;
  const noAuditClearDec = await makeDecision(
    colLoan.id,
    'repayLoan',
    nidhiPostingIntentRef(checkerActor, matrix, {
      sourceRef: 'chq-clear-no-aud-01',
      sequence: 1,
      businessDate: day,
      kind: 'loan_repaid',
      subjectRef: colLoan.id,
      components: noAuditComponents,
    }),
  );
  const clearedNoAudit = await runNidhiLedgerTransaction((tx) =>
    settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
      chequeId: noAuditCheque.id,
      outcome: 'CLEARED',
      sourceRef: 'chq-clear-no-aud-01',
      sequence: 1,
      businessDate: day,
      decisionId: noAuditClearDec.id,
      settlementLineId: noAuditBankLine.id,
    }),
  );
  assert.equal(clearedNoAudit.status, 'CLEARED');
  assert.ok(clearedNoAudit.event);
  // Remove the allocation audit record to simulate missing historical allocation evidence
  await prisma.auditLog.deleteMany({
    where: {
      tenantId,
      action: 'nidhi_loan_repayment_allocated',
      entityType: 'loan',
      entityId: colLoan.id,
      newValue: { contains: clearedNoAudit.event.id },
    },
  });
  const loanBeforeChequeExc = await prisma.loan.findUniqueOrThrow({ where: { id: colLoan.id } });
  const noAuditRetDec = await makeDecision(
    colLoan.id,
    'correctFinancialEvent',
    nidhiReversalIntentRef(checkerActor, {
      sourceRef: 'chq-ret-no-aud-01',
      sequence: 1,
      businessDate: day,
      originalId: clearedNoAudit.event.id,
    }),
  );
  const retException = await runNidhiLedgerTransaction((tx) =>
    settleNidhiChequeInstrumentInTx(tx, checkerActor, matrix, {
      chequeId: noAuditCheque.id,
      outcome: 'RETURNED',
      sourceRef: 'chq-ret-no-aud-01',
      sequence: 1,
      businessDate: day,
      decisionId: noAuditRetDec.id,
      returnReason: 'Funds insufficient',
    }),
  );
  assert.equal(retException.status, 'RECONCILIATION_EXCEPTION');
  assert.equal(retException.reconciliationExceptionRequired, true);
  assert.equal(retException.event, null);
  const loanAfterChequeExc = await prisma.loan.findUniqueOrThrow({ where: { id: colLoan.id } });
  assert.equal(
    loanAfterChequeExc.outstandingPrincipal?.toFixed(2),
    loanBeforeChequeExc.outstandingPrincipal?.toFixed(2),
  );
  assert.equal(loanAfterChequeExc.totalCollected.toFixed(2), loanBeforeChequeExc.totalCollected.toFixed(2));

  // A subsequent bank return must leave the earlier booked principal reproducible.
  const priorDate = new Date(date);
  priorDate.setUTCDate(priorDate.getUTCDate() - 1);
  const priorDay = priorDate.toISOString().slice(0, 10);
  if (priorDay.slice(0, 7) !== periodKey) {
    await prisma.accountingPeriod.create({ data: {
      tenantId, appType, periodKey: priorDay.slice(0, 7),
      periodFrom: new Date(Date.UTC(priorDate.getUTCFullYear(), priorDate.getUTCMonth(), 1)),
      periodTo: priorDate, fiscalYear: String(priorDate.getUTCFullYear()), status: 'open',
    } });
  }
  const reportLoanId = 'loan-historical-principal';
  const historicalStatement = await prisma.bankStatement.create({ data: {
    bankAccountId: bankAcct.id, fileName: 'historical-fixture.csv', fileFormat: 'csv',
    statementFrom: priorDate, statementTo: date, openingBalance: '100000.00',
    closingBalance: '100000.00', importedById: maker.id,
  } });
  const [historicalDebit, historicalCredit] = await Promise.all([
    prisma.bankStatementLine.create({ data: {
      statementId: historicalStatement.id, postingDate: priorDate, reference: 'historic-fund',
      description: 'Synthetic historical loan disbursement', debit: '100000.00', credit: '0.00', status: 'unmatched',
    } }),
    prisma.bankStatementLine.create({ data: {
      statementId: historicalStatement.id, postingDate: date, reference: 'historic-return',
      description: 'Synthetic historical loan disbursement return', debit: '0.00', credit: '100000.00', status: 'unmatched',
    } }),
  ]);
  const reportFund = { sourceRef: 'historic-fund', sequence: 1, businessDate: priorDay, loanId: reportLoanId, principal: '100000.00' };
  const reportFundDecision = await makeDecision(reportLoanId, 'fundSecuredLoan', nidhiPostingIntentRef(checkerActor, matrix, {
    ...reportFund, kind: 'loan_funded', subjectRef: reportLoanId, components: { principal: reportFund.principal },
  }));
  const reportFunding = await runNidhiLedgerTransaction((tx) => postNidhiLoanFundingInTx(tx, checkerActor, matrix, {
    ...reportFund, decisionId: reportFundDecision.id, settlementLineId: historicalDebit.id,
  }));
  const reportReturn = { sourceRef: 'historic-return', sequence: 1, businessDate: day, originalId: reportFunding.event.id };
  const reportReversalDecision = await makeDecision(reportLoanId, 'correctFinancialEvent',
    nidhiReversalIntentRef(checkerActor, reportReturn));
  await runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, {
    ...reportReturn, decisionId: reportReversalDecision.id, settlementLineId: historicalCredit.id,
  }));
  await prisma.$transaction(async (tx) => {
    const prior = await readEffectiveNidhiLoanPrincipal(tx, scope, [reportLoanId], priorDate);
    assert.equal(prior.get(reportLoanId)?.funded.toFixed(2), '100000.00');
    assert.equal(prior.get(reportLoanId)?.repaid.toFixed(2), '0.00');
    assert.equal((await readEffectiveNidhiLoanPrincipal(tx, scope, [reportLoanId], date)).size, 0);
    assert.equal((await readEffectiveNidhiLoanPrincipal(tx, { ...scope, branchId: south.id }, [reportLoanId], priorDate)).size, 0);
  });

  // Password reset concurrency: exactly one concurrent consumer succeeds
  const prevReturnCode = process.env.NIDHI_SANDBOX_RETURN_RECOVERY_CODE;
  const prevIsoMode = process.env.NIDHI_ISOLATED_TEST_MODE;
  process.env.NIDHI_SANDBOX_RETURN_RECOVERY_CODE = '1';
  process.env.NIDHI_ISOLATED_TEST_MODE = '1';
  try {
    const reqReset = await requestNidhiPasswordReset(
      new Request('http://127.0.0.1:3000/api/nidhi/auth/password-reset', { method: 'POST' }),
      maker.username ?? 'maker',
    );
    assert.ok('sandboxCode' in reqReset && reqReset.sandboxCode);
    const raceResults = await Promise.allSettled([
      completeNidhiPasswordReset(
        new Request('http://127.0.0.1:3000/api/nidhi/auth/password-reset', { method: 'POST' }),
        { identifier: maker.username ?? 'maker', code: reqReset.sandboxCode, newPassword: 'ConcurrentPass#2026A' },
      ),
      completeNidhiPasswordReset(
        new Request('http://127.0.0.1:3000/api/nidhi/auth/password-reset', { method: 'POST' }),
        { identifier: maker.username ?? 'maker', code: reqReset.sandboxCode, newPassword: 'ConcurrentPass#2026B' },
      ),
    ]);
    const fulfilledCount = raceResults.filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = raceResults.filter((r) => r.status === 'rejected').length;
    assert.equal(fulfilledCount, 1, `Expected exactly 1 concurrent reset to succeed: ${JSON.stringify(raceResults)}`);
    assert.equal(rejectedCount, 1);
  } finally {
    if (prevReturnCode === undefined) delete process.env.NIDHI_SANDBOX_RETURN_RECOVERY_CODE;
    else process.env.NIDHI_SANDBOX_RETURN_RECOVERY_CODE = prevReturnCode;
    if (prevIsoMode === undefined) delete process.env.NIDHI_ISOLATED_TEST_MODE;
    else process.env.NIDHI_ISOLATED_TEST_MODE = prevIsoMode;
  }

  // Production execution rejection guard
  assert.throws(
    () => getNidhiEdition({ ...process.env, NIDHI_ENVIRONMENT: 'production' }),
    /NIDHI_EDITION_CONFIG_INVALID/,
  );
  const prevNodeEnv = process.env.NODE_ENV;
  (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
  try {
    await assert.rejects(() => runNidhiLedgerTransaction(async () => null), /NIDHI_LEDGER_DISABLED/);
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
  }
});
