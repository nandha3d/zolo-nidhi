import { buildSyntheticPolicySourceRegister } from './helpers/policyFixtures';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './helpers/apiClient';
import prisma from '../../lib/db';
import { nidhiPostingIntentRef, runNidhiLedgerTransaction } from '../../lib/accounting/nidhiLedger';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import {
  acceptCollateralDualCustody,
  approveCollateralDisposal,
  approveCollateralRelease,
  intakeGoldOrSilverAppraisal,
  intakePropertyCollateral,
  listCollateralCustodyRecords,
  moveCollateralPacket,
  proposeCollateralDisposal,
  proposeCollateralRelease,
  reportCustodyDiscrepancy,
  revalueCollateral,
} from '../../lib/nidhi/collateralCustody';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import {
  approveLoanWriteOff,
  approveNidhiLendingPolicyTerms,
  buildNidhiLoanFundingApprovalIntent,
  buildNidhiReducingBalanceSchedule,
  executeLoanForeclosureQuote,
  fundNidhiSecuredLoanInTx,
  generateLoanClosureCertificate,
  proposeLoanWriteOff,
  proposeNidhiLendingPolicyTerms,
  quoteLoanForeclosure,
} from '../../lib/nidhi/lending';
import { postNidhiLoanRepaymentInTx } from '../../lib/nidhi/collections';
import {
  approveNidhiLoanReschedule,
  getNidhiLoanRescheduleHistory,
  proposeNidhiLoanReschedule,
} from '../../lib/nidhi/loanReschedules';
import { commandRules, type NidhiCommand } from '../../lib/nidhi/policy';
import { approveSandboxPolicyVersion, computeCanonicalPolicyDigest, proposeSandboxPolicyVersion, recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';

test('WP19 LON & COL migrated MySQL suite: collateral custody lifecycle, foreclosure, closure cert, write-off, release & disposal', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');

  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'WP19 Nidhi Co', slug: 'wp19-nidhi' } });
  await prisma.tenantSubscription.create({
    data: { tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true },
  });
  const checker = await prisma.user.create({
    data: { tenantId, appType, role: 'superadmin', name: 'WP19 Checker', username: 'wp19-checker', phone: '0000000901' },
  });
  const branchA = await prisma.branch.create({
    data: { tenantId, name: 'Branch A', code: 'BR-A', superadminId: checker.id, enabledModules: '["microlending"]' },
  });
  const scope = { tenantId, appType, branchId: branchA.id };
  const maker = await prisma.user.create({
    data: { ...scope, role: 'admin', name: 'WP19 Maker', username: 'wp19-maker', phone: '0000000902' },
  });
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  const today = startOfBusinessDayUtc();
  const todayIso = today.toISOString().slice(0, 10);
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, today));
  const { sha256, matrix } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  const customer = await prisma.customer.create({
    data: {
      ...scope,
      customerCode: 'CUST-WP19-1',
      name: 'WP19 Member',
      phone: '9999900019',
      address: 'Chennai',
      status: 'active',
    },
  });
  await prisma.nidhiMemberProfile.create({
    data: {
      ...scope,
      customerId: customer.id,
      memberNumber: 'MEM-WP19-1',
      dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
      membershipStatus: 'approved',
      evidenceHash: 'a'.repeat(64),
      makerId: maker.id,
      checkerId: checker.id,
      joinedAt: today,
    },
  });

  await t.test('AC-INT-002-02: approved secured-loan date deferrals reconcile and preserve paid rows and history', async () => {
    const otherBranch = await prisma.branch.create({
      data: { tenantId, name: 'Reschedule other branch', code: 'RES-B', superadminId: checker.id, enabledModules: '["microlending"]' },
    });
    const otherChecker = { ...checkerActor, branchId: otherBranch.id };
    const rules = [...new Set([...commandRules.fundSecuredLoan, ...commandRules.repayLoan])];
    const policyVersion = await proposeSandboxPolicyVersion(makerActor, {
      versionCode: 'wp26-reschedule-policy', legalEntityRef: 'wp19-nidhi', legalRegime: 'synthetic',
      evidenceHash: 'a'.repeat(64),
      appliesFrom: new Date(Date.now() - 60_000),
      appliesUntil: new Date(Date.now() + 3_600_000),
      sourceRegister: buildSyntheticPolicySourceRegister(),
    });
    await approveSandboxPolicyVersion(checkerActor, policyVersion.id, 'b'.repeat(64), { expectedCanonicalDigest: computeCanonicalPolicyDigest(policyVersion) });
    const terms = await proposeNidhiLendingPolicyTerms(makerActor, {
      policyVersionId: policyVersion.id, collateralClass: 'GOLD', maxLtvPct: '75.00',
      maxTenureMonths: 12, maxRateSpreadPct: '5.00', memberExposureCap: '50000.00',
      maxValuationAgeDays: 30, maxRescheduleShiftDays: 10, evidenceHash: 'c'.repeat(64),
    });
    const startDate = new Date(today);
    startDate.setUTCDate(12);
    startDate.setUTCMonth(startDate.getUTCMonth() - 1);
    const schedule = buildNidhiReducingBalanceSchedule({
      principal: '3000.01', annualRatePct: 12, tenureMonths: 3, startDate,
    });
    assert.deepEqual(schedule.map((row) => row.principalComponent), ['1000.00', '1000.00', '1000.01']);
    const loan = await prisma.loan.create({
      data: {
        ...scope, customerId: customer.id, loanCode: 'WP26-RESCHEDULE', loanType: 'gold', isSecured: true,
        principal: '3000.01', outstandingPrincipal: '3000.01', deduction: 0, disbursed: '3000.01',
        totalPayable: '3060.01', frequency: 'monthly', tenure: 3, totalInstalments: 3, perInstalment: '1030.00',
        interestRate: '12.00', penaltyRate: 0, startDate, status: 'sanctioned',
        endDate: new Date(schedule[2].dueDate),
        instalments: { create: schedule.map((row) => ({
          instalmentNo: row.instalmentNo, dueDate: new Date(row.dueDate), dueAmount: row.totalDue,
          principalComponent: row.principalComponent, interestComponent: row.interestComponent, chargesComponent: 0,
        })) },
      },
      include: { instalments: { orderBy: { instalmentNo: 'asc' } } },
    });
    const secured = await prisma.nidhiSecuredLoan.create({
      data: {
        ...scope, loanId: loan.id, memberProfileId: 'wp26-reschedule-member', lendingTermsId: terms.id,
        collateralClass: 'GOLD', collateralId: 'wp26-collateral', sanctionDecisionId: 'wp26-reschedule-sanction',
        quoteHash: 'd'.repeat(64),
      },
    });
    const makeDecision = (command: NidhiCommand, intent: string) => recordSandboxPolicyDecision(makerActor, {
      command, subjectRef: loan.id, decisionRef: intent,
      facts: {
        ...scope, command, subjectId: loan.id, ref: 'wp26-synthetic-reschedule', policyVersionId: policyVersion.id,
        observedAt: new Date(Date.now() - 1_000), validUntil: new Date(Date.now() + 600_000), existingObligation: true,
        rules: Object.fromEntries(rules.map((rule) => [rule, 'PASS' as const])),
      },
    });
    const ledgerBank = await prisma.account.findFirstOrThrow({ where: { tenantId, code: matrix.accounts.bank_account } });
    const bank = await prisma.bankAccount.create({
      data: { ...scope, name: 'Synthetic reschedule bank', bankName: 'Synthetic', accountNo: '261101',
        ledgerAccountId: ledgerBank.id, openingAsOf: today },
    });
    const statement = await prisma.bankStatement.create({
      data: {
        bankAccountId: bank.id, fileName: 'reschedule.csv', fileFormat: 'csv', statementFrom: today, statementTo: today,
        openingBalance: '3000.01', closingBalance: 0, importedById: maker.id,
      },
    });
    const fundRef = 'wp26-fund-reschedule';
    const line = await prisma.bankStatementLine.create({
      data: { statementId: statement.id, postingDate: today, description: 'Synthetic loan funding', reference: fundRef, debit: '3000.01' },
    });
    const fundingDecision = await makeDecision('fundSecuredLoan', buildNidhiLoanFundingApprovalIntent(makerActor, {
      loanId: loan.id, loanCode: loan.loanCode, principal: '3000.01', collateralClass: secured.collateralClass,
      collateralId: secured.collateralId, sanctionDecisionId: secured.sanctionDecisionId,
      settlementLineId: line.id, businessDate: todayIso,
    }));
    const ledgerFunding = await makeDecision('fundSecuredLoan', nidhiPostingIntentRef(makerActor, matrix, {
      sourceRef: fundRef, sequence: 1, businessDate: todayIso, subjectRef: loan.id,
      kind: 'loan_funded', components: { principal: '3000.01' },
    }));
    await runNidhiLedgerTransaction((tx) => fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
      loanId: loan.id, sourceRef: fundRef, sequence: 1, businessDate: todayIso, fundingDecisionId: fundingDecision.id,
      ledgerDecisionId: ledgerFunding.id, settlementLineId: line.id,
    }));
    const repay = async (sourceRef: string, principal: string, interest: string) => {
      const decision = await makeDecision('repayLoan', nidhiPostingIntentRef(makerActor, matrix, {
        sourceRef, sequence: 1, businessDate: todayIso, subjectRef: loan.id, kind: 'loan_repaid',
        components: { principal, ...(interest === '0.00' ? {} : { interest }) },
      }));
      await runNidhiLedgerTransaction((tx) => postNidhiLoanRepaymentInTx(tx, checkerActor, matrix, {
        sourceRef, sequence: 1, businessDate: todayIso, decisionId: decision.id, loanId: loan.id, principal, interest,
      }));
    };
    await repay('wp26-early-repayment', '1000.00', '30.00');
    const request = { loanId: loan.id, firstDueDate: schedule[1].dueDate, shiftDays: 5,
      reason: 'Approved synthetic date deferral', evidenceHash: 'e'.repeat(64) };
    await assert.rejects(proposeNidhiLoanReschedule(makerActor, request), /NIDHI_LOAN_RESCHEDULE_POLICY_REQUIRED/);
    await approveNidhiLendingPolicyTerms(checkerActor, terms.id, terms.evidenceHash);
    await assert.rejects(proposeNidhiLoanReschedule(makerActor, { ...request, shiftDays: 11 }), /NIDHI_LOAN_RESCHEDULE_LIMIT_EXCEEDED/);
    const before = await prisma.loan.findUniqueOrThrow({ where: { id: loan.id },
      include: { instalments: { orderBy: { instalmentNo: 'asc' } } } });
    const eventCount = await prisma.nidhiFinancialEvent.count({ where: { ...scope, subjectRef: loan.id } });
    const journalCount = await prisma.journalEntry.count({ where: scope });
    const proposal = await proposeNidhiLoanReschedule(makerActor, request);
    assert.deepEqual(await proposeNidhiLoanReschedule(makerActor, request), proposal);
    const competing = await proposeNidhiLoanReschedule(makerActor, { ...request, shiftDays: 1 });
    await assert.rejects(approveNidhiLoanReschedule(makerActor, proposal.approvalId, proposal.intentHash), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await assert.rejects(approveNidhiLoanReschedule(otherChecker, proposal.approvalId, proposal.intentHash), /NIDHI_APPROVAL_NOT_FOUND/);
    await assert.rejects(approveNidhiLoanReschedule(checkerActor, proposal.approvalId, 'f'.repeat(64)), /NIDHI_LOAN_RESCHEDULE_STALE/);
    assert.equal(await prisma.nidhiLoanScheduleRevision.count({ where: { loanId: loan.id } }), 0);
    const revision = await approveNidhiLoanReschedule(checkerActor, proposal.approvalId, proposal.intentHash);
    assert.equal(revision.version, 2);
    assert.equal(revision.makerId, maker.id);
    assert.equal(revision.checkerId, checker.id);
    assert.equal((await approveNidhiLoanReschedule(checkerActor, proposal.approvalId, proposal.intentHash)).id, revision.id);
    await assert.rejects(approveNidhiLoanReschedule(checkerActor, competing.approvalId, competing.intentHash), /NIDHI_LOAN_RESCHEDULE_FUTURE_DATE_REQUIRED|NIDHI_LOAN_RESCHEDULE_STALE/);
    await assert.rejects(getNidhiLoanRescheduleHistory(otherChecker, loan.id), /NIDHI_LOAN_NOT_FOUND/);
    await assert.rejects(prisma.nidhiLoanScheduleRevision.update({ where: { id: revision.id }, data: { reason: 'overwrite' } }), /IMMUTABLE_NIDHI_LOAN_SCHEDULE/);
    await assert.rejects(prisma.nidhiLoanScheduleRevision.delete({ where: { id: revision.id } }), /IMMUTABLE_NIDHI_LOAN_SCHEDULE/);

    const after = await prisma.loan.findUniqueOrThrow({ where: { id: loan.id },
      include: { instalments: { orderBy: { instalmentNo: 'asc' } } } });
    assert.deepEqual(after.instalments[0], before.instalments[0], 'Original paid instalment and receipt data remain byte-for-byte');
    assert.deepEqual(after.instalments.map(({ id, dueAmount, principalComponent, interestComponent }) =>
      [id, dueAmount, principalComponent, interestComponent]), before.instalments.map(({ id, dueAmount, principalComponent, interestComponent }) =>
      [id, dueAmount, principalComponent, interestComponent]));
    assert.deepEqual(after.instalments.slice(1).map(({ dueDate }) => dueDate.toISOString().slice(0, 10)),
      proposal.changedDates.map(({ dueDate }) => dueDate));
    assert.equal(after.endDate?.toISOString().slice(0, 10), proposal.changedDates.at(-1)?.dueDate);
    assert.equal(after.outstandingPrincipal?.toFixed(2), '2000.01');
    assert.equal(after.totalCollected.toFixed(2), '1030.00');
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, subjectRef: loan.id } }), eventCount);
    assert.equal(await prisma.journalEntry.count({ where: scope }), journalCount);
    await repay('wp26-after-reschedule', '50.00', '20.00');
    await assert.rejects(proposeNidhiLoanReschedule(makerActor, {
      ...request, firstDueDate: proposal.changedDates[0].dueDate,
    }), /NIDHI_LOAN_RESCHEDULE_PAYMENT_HISTORY_PROTECTED/);
    const next = await proposeNidhiLoanReschedule(makerActor, { ...request, firstDueDate: proposal.changedDates[1].dueDate });
    const second = await approveNidhiLoanReschedule(checkerActor, next.approvalId, next.intentHash);
    assert.equal(second.version, 3);
    assert.deepEqual((await getNidhiLoanRescheduleHistory(checkerActor, loan.id)).map((row) => row.id), [second.id, revision.id]);
    await assert.rejects(proposeNidhiLoanReschedule(makerActor, {
      ...request, firstDueDate: next.changedDates[0].dueDate, shiftDays: 1,
    }), /NIDHI_LOAN_RESCHEDULE_LIMIT_EXCEEDED/);
  });

  await t.test('COL-001/002/004/005: gold intake, duplicate barcode block, dual custody, move, discrepancy lock, revaluation breach', async () => {
    const gold = await intakeGoldOrSilverAppraisal(makerActor, {
      customerId: customer.id,
      metalType: 'GOLD',
      packetBarcode: 'PKT-GOLD-1901',
      grossWeightGrams: '22.500',
      netWeightGrams: '20.000',
      purityKarat: 22,
      marketRatePerGram: '6500.00',
      rateSource: 'IBJA_DAILY',
      vaultLocation: 'VAULT-A1',
      itemSummary: '22K Gold Bangles',
    });
    assert.equal(gold.marketValue, '130000.00');
    assert.equal(gold.maxLoanable, '104000.00');

    await assert.rejects(
      () =>
        intakeGoldOrSilverAppraisal(makerActor, {
          customerId: customer.id,
          metalType: 'GOLD',
          packetBarcode: 'PKT-GOLD-1901',
          grossWeightGrams: '10.000',
          netWeightGrams: '10.000',
          purityKarat: 22,
          marketRatePerGram: '6500.00',
          rateSource: 'IBJA_DAILY',
          vaultLocation: 'VAULT-A1',
          itemSummary: 'Dup',
        }),
      /NIDHI_PACKET_BARCODE_DUPLICATE/,
    );

    await assert.rejects(
      () => acceptCollateralDualCustody(makerActor, 'PKT-GOLD-1901'),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );

    const verified = await acceptCollateralDualCustody(checkerActor, 'PKT-GOLD-1901');
    assert.equal(verified.custodyVerified, true);
    assert.equal(verified.status, 'IN_CUSTODY');

    const moved = await moveCollateralPacket(checkerActor, {
      barcode: 'PKT-GOLD-1901',
      fromLocation: 'VAULT-A1',
      toLocation: 'VAULT-B2',
      reason: 'Shelf reorganization',
    });
    assert.equal(moved.vaultLocation, 'VAULT-B2');
    assert.equal(moved.movements.length, 1);

    const breached = await revalueCollateral(checkerActor, {
      barcode: 'PKT-GOLD-1901',
      newMarketValue: '100000.00',
      loanOutstandingPrincipal: '90000.00',
      source: 'IBJA_MARK_TO_MARKET',
    });
    assert.equal(breached.coverageBreach, true);
    assert.equal(breached.maxLoanable, '80000.00');

    const flagged = await reportCustodyDiscrepancy(checkerActor, {
      barcode: 'PKT-GOLD-1901',
      expectedLocation: 'VAULT-B2',
      actualLocation: 'VAULT-C9',
      details: 'Seal verification mismatch during audit',
    });
    assert.equal(flagged.status, 'DISCREPANCY_LOCKED');

    await assert.rejects(
      () =>
        moveCollateralPacket(checkerActor, {
          barcode: 'PKT-GOLD-1901',
          fromLocation: 'VAULT-B2',
          toLocation: 'VAULT-A1',
          reason: 'Should fail while locked',
        }),
      /NIDHI_COLLATERAL_MOVEMENT_BLOCKED/,
    );
  });

  await t.test('COL-003: property encumbrance gate and duplicate title deed block', async () => {
    await assert.rejects(
      () =>
        intakePropertyCollateral(makerActor, {
          customerId: customer.id,
          packetBarcode: 'PKT-PROP-BAD',
          propertyType: 'RESIDENTIAL',
          titleNumber: 'DOC-ENC-001',
          address: '12 Anna Nagar Chennai',
          ownerName: 'WP19 Member',
          valuationAmount: '1500000.00',
          valuationDate: todayIso,
          encumbranceClear: false,
          vaultLocation: 'SAFE-01',
          evidenceHash: 'c'.repeat(64),
        }),
      /NIDHI_PROPERTY_ENCUMBRANCE_NOT_CLEAR/,
    );

    const prop = await intakePropertyCollateral(makerActor, {
      customerId: customer.id,
      packetBarcode: 'PKT-PROP-1901',
      propertyType: 'RESIDENTIAL',
      titleNumber: 'DOC-1901-OK',
      address: '12 Anna Nagar Chennai',
      ownerName: 'WP19 Member',
      valuationAmount: '1500000.00',
      valuationDate: todayIso,
      encumbranceClear: true,
      vaultLocation: 'SAFE-01',
      evidenceHash: 'd'.repeat(64),
    });
    assert.equal(prop.maxLoanable, '750000.00');

    await assert.rejects(
      () =>
        intakePropertyCollateral(makerActor, {
          customerId: customer.id,
          packetBarcode: 'PKT-PROP-1902',
          propertyType: 'RESIDENTIAL',
          titleNumber: 'DOC-1901-OK',
          address: '12 Anna Nagar Chennai',
          ownerName: 'WP19 Member',
          valuationAmount: '1500000.00',
          valuationDate: todayIso,
          encumbranceClear: true,
          vaultLocation: 'SAFE-02',
          evidenceHash: 'e'.repeat(64),
        }),
      /NIDHI_DUPLICATE_COLLATERAL_PLEDGE/,
    );
  });

  await t.test('LON-005/006/007 & COL-006/007: foreclosure + unsettled cheque block, closure cert, write-off, release, and disposal', async () => {
    const loan1 = await prisma.loan.create({
      data: {
        ...scope,
        loanCode: 'LON-WP19-001',
        customerId: customer.id,
        principal: 50000,
        deduction: 0,
        disbursed: 50000,
        totalPayable: 50000,
        outstandingPrincipal: 50000,
        frequency: 'monthly',
        tenure: 12,
        totalInstalments: 12,
        perInstalment: 4500,
        totalCollected: 0,
        penaltyRate: 0,
        startDate: today,
        status: 'active',
        createdById: maker.id,
      },
    });

    const cheque = await prisma.nidhiChequeInstrument.create({
      data: {
        ...scope,
        chequeNumber: 'CHQ-1901',
        bankName: 'HDFC Bank',
        chequeDate: today,
        targetType: 'LOAN',
        targetId: loan1.id,
        memberProfileId: customer.id,
        amount: 50000,
        principalAmt: 50000,
        interestAmt: 0,
        status: 'RECEIVED',
        createdById: maker.id,
      },
    });

    const fq = await quoteLoanForeclosure(makerActor, {
      loanId: loan1.id,
      asOfDate: todayIso,
      accruedInterest: '500.00',
      permittedCharges: '200.00',
    });
    assert.equal(fq.totalPayable, '50700.00');

    await assert.rejects(
      () =>
        executeLoanForeclosureQuote(checkerActor, {
          loanId: loan1.id,
          asOfDate: todayIso,
          accruedInterest: '500.00',
          permittedCharges: '200.00',
          quoteHash: fq.quoteHash,
          paymentMode: 'BANK_TRANSFER',
        }),
      /NIDHI_LOAN_UNSETTLED_CHEQUES_REMAIN/,
    );

    await prisma.nidhiChequeInstrument.update({
      where: { id: cheque.id },
      data: { status: 'CLEARED', clearedAt: new Date() },
    });

    const settled = await executeLoanForeclosureQuote(checkerActor, {
      loanId: loan1.id,
      asOfDate: todayIso,
      accruedInterest: '500.00',
      permittedCharges: '200.00',
      quoteHash: fq.quoteHash,
      paymentMode: 'BANK_TRANSFER',
    });
    assert.equal(settled.status, 'closed');
    assert.equal(settled.closureType, 'foreclosed');

    const cert = await generateLoanClosureCertificate(makerActor, loan1.id);
    assert.equal(cert.loanCode, 'LON-WP19-001');
    assert.equal(cert.certificateHash.length, 64);

    // Collateral release + double release guard
    const relApp = await proposeCollateralRelease(makerActor, {
      barcode: 'PKT-GOLD-1901',
      loanId: loan1.id,
      recipientName: 'WP19 Member',
      recipientIdProof: 'AADHAAR-XXXX-1234',
      evidenceHash: 'f'.repeat(64),
    });
    const relDone = await approveCollateralRelease(checkerActor, relApp.id);
    assert.equal(relDone.status, 'RELEASED');

    await assert.rejects(
      () =>
        proposeCollateralRelease(makerActor, {
          barcode: 'PKT-GOLD-1901',
          loanId: loan1.id,
          recipientName: 'WP19 Member',
          recipientIdProof: 'AADHAAR-XXXX-1234',
          evidenceHash: 'f'.repeat(64),
        }),
      /NIDHI_COLLATERAL_ALREADY_RELEASED/,
    );

    // Loan 2: write-off
    const loan2 = await prisma.loan.create({
      data: {
        ...scope,
        loanCode: 'LON-WP19-002',
        customerId: customer.id,
        principal: 30000,
        deduction: 0,
        disbursed: 30000,
        totalPayable: 30000,
        frequency: 'monthly',
        tenure: 12,
        totalInstalments: 12,
        perInstalment: 2800,
        totalCollected: 0,
        penaltyRate: 0,
        startDate: today,
        status: 'overdue',
        createdById: maker.id,
      },
    });
    const woApp = await proposeLoanWriteOff(makerActor, {
      loanId: loan2.id,
      reason: 'Board approved NPA write-off after recovery failure',
      boardResolutionRef: 'BR-RES-2026-19',
      evidenceHash: '1'.repeat(64),
    });
    const woDone = await approveLoanWriteOff(checkerActor, woApp.id);
    assert.equal(woDone.closureType, 'written_off');

    // Loan 3: disposal waiting period guard & waterfall allocation
    const loan3 = await prisma.loan.create({
      data: {
        ...scope,
        loanCode: 'LON-WP19-003',
        customerId: customer.id,
        principal: 400000,
        deduction: 0,
        disbursed: 400000,
        totalPayable: 400000,
        outstandingPrincipal: 400000,
        frequency: 'monthly',
        tenure: 24,
        totalInstalments: 24,
        perInstalment: 20000,
        totalCollected: 0,
        penaltyRate: 0,
        startDate: today,
        status: 'overdue',
        createdById: maker.id,
      },
    });

    await assert.rejects(
      () =>
        proposeCollateralDisposal(makerActor, {
          barcode: 'PKT-PROP-1901',
          loanId: loan3.id,
          noticeEvidenceHash: '2'.repeat(64),
          noticeDate: '2026-12-01',
          disposalDate: '2026-12-05',
          minimumWaitingDays: 14,
          auctionProceeds: '450000.00',
          disposalCharges: '15000.00',
          reason: 'Premature auction',
        }),
      /NIDHI_DISPOSAL_WAITING_PERIOD_ACTIVE/,
    );

    const dispApp = await proposeCollateralDisposal(makerActor, {
      barcode: 'PKT-PROP-1901',
      loanId: loan3.id,
      noticeEvidenceHash: '2'.repeat(64),
      noticeDate: '2026-11-01',
      disposalDate: '2026-12-01',
      minimumWaitingDays: 14,
      auctionProceeds: '450000.00',
      disposalCharges: '15000.00',
      reason: 'Statutory auction after 30-day notice',
    });
    const dispDone = await approveCollateralDisposal(checkerActor, dispApp.id);
    assert.equal(dispDone.status, 'DISPOSED');
    assert.equal(dispDone.disposalSummary?.surplusRefund, '35000.00');

    const records = await listCollateralCustodyRecords(tenantId);
    assert.equal(records.length, 2);
  });
});
