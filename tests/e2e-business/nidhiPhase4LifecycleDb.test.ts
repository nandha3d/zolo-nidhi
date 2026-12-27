import './helpers/apiClient';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import prisma from '../../lib/db';
import { nidhiReversalIntentRef } from '../../lib/accounting/nidhiLedger';
import { buildSandboxLedgerMatrixSummary, ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import {
  clearSavingsDeposit,
  creditSavingsInterest,
  freezeOrCloseSavingsAccount,
  openSavingsAccount,
  placeOrReleaseSavingsHold,
  postSavingsDeposit,
  reconcileSavingsControlBalance,
  reverseSavingsTransaction,
  reviewSavingsSchemeVersion,
  saveSavingsSchemeDraft,
  submitSavingsSchemeVersion,
  withdrawSavings,
} from '../../lib/nidhi/deposits/savingsAccount';
import {
  reviewCanonicalLoanScheme,
  saveCanonicalLoanSchemeDraft,
} from '../../lib/nidhi/loanSchemes';
import {
  approveNidhiLendingPolicyTerms,
  proposeNidhiLendingPolicyTerms,
} from '../../lib/nidhi/lending';
import {
  acceptCollateralDualCustody,
  intakeGoldOrSilverAppraisal,
} from '../../lib/nidhi/collateralCustody';
import { previewCanonicalLoanScheme } from '../../lib/nidhi/loanSchemePreview';
import { getPhase4SetupOverview } from '../../lib/nidhi/phase4Setup';
import { NIDHI_ONBOARDING_FLAG } from '../../lib/nidhi/membership/onboardingContract';
import { seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';

function sha(v: string) {
  return createHash('sha256').update(v).digest('hex');
}

test('NidhiCore Phase 4 Complete Migrated DB Lifecycle Suite (Savings, Lending Schemes, Custody, Concurrency & Triggers)', async () => {
  const day = '2026-05-15';
  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'ph4-db', businessDate: day });
  const { tenantId, brHo, maker, checker, makerActor, checkerActor, baseline } = ctx;
  const appType = makerActor.appType;
  const member = baseline.mem1;

  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, new Date(`${day}T00:00:00.000Z`)));

  // 1. P4-12-AC01..03: Savings Scheme governance (cheque blocked, self-approval blocked, window overlap blocked)
  await assert.rejects(
    () =>
      saveSavingsSchemeDraft(makerActor, {
        schemeCode: 'sav-bad',
        name: 'Bad Cheque Savings',
        enabled: true,
        effectiveFrom: '2026-05-01',
        effectiveTo: '2027-05-01',
        annualRatePct: '4.00',
        chequeFacilityAllowed: true,
        evidenceHash: sha('sav-bad'),
      }),
    /NIDHI_SAVINGS_CHEQUE_FACILITY_PROHIBITED/,
  );

  const savScheme = await saveSavingsSchemeDraft(makerActor, {
    schemeCode: 'sav-std-p4',
    name: 'Standard Savings P4',
    enabled: true,
    effectiveFrom: '2026-05-01',
    effectiveTo: '2028-05-01',
    minOpeningBalance: '500.00',
    minMaintainedBalance: '200.00',
    annualRatePct: '4.00',
    allowZeroOpening: false,
    chequeFacilityAllowed: false,
    evidenceHash: sha('sav-std-p4'),
  });

  // Upstream tax/disclosure missing -> submit fails closed if missing; verify submission behavior after ensuring upstream or verify blocker
  const savSub = await submitSavingsSchemeVersion(makerActor, savScheme.id).catch((e: Error) => e.message);
  if (savSub === 'NIDHI_SAVINGS_UPSTREAM_POLICY_MISSING') {
    // Seed approved Phase 3 withholding + disclosure template
    await prisma.nidhiWithholdingPolicy.create({
      data: {
        tenantId,
        appType,
        policyCode: 'tds-p4',
        legislationRef: 'ITA_2025_SEC_393',
        residencyType: 'RESIDENT',
        thresholdAmount: '40000.00',
        ratePct: '10.00',
        missingPanRatePct: '20.00',
        appliesFrom: new Date('2026-04-01T00:00:00.000Z'),
        appliesUntil: new Date('2027-04-01T00:00:00.000Z'),
        evidenceHash: sha('tds-p4'),
        makerId: maker.id,
        checkerId: checker.id,
        approvedAt: new Date(`${day}T00:00:00.000Z`),
        status: 'ACTIVE',
      },
    });
    await prisma.nidhiDisclosureTemplateRevision.create({
      data: {
        tenantId,
        appType,
        branchId: brHo.id,
        templateCode: 'disc-sav-p4',
        category: 'SAVINGS_AGREEMENT',
        depositKind: 'SAV',
        language: 'en',
        revisionNumber: 1,
        status: 'ACTIVE',
        effectiveFrom: new Date('2026-04-01T00:00:00.000Z'),
        effectiveTo: new Date('2028-04-01T00:00:00.000Z'),
        title: 'Savings Disclosure',
        regulatoryClauseRefsJson: ['Rule 12'],
        requiredNoticesJson: ['Sandbox only'],
        bodyMarkdown: 'Standard savings terms.',
        mergeFieldsJson: ['accountNumber'],
        evidenceHash: sha('disc-sav-p4'),
        makerId: maker.id,
        checkerId: checker.id,
        approvedAt: new Date(`${day}T00:00:00.000Z`),
      },
    });
    await submitSavingsSchemeVersion(makerActor, savScheme.id);
  }

  // Non-checker authority denied AND self-approval denied
  await assert.rejects(
    () => reviewSavingsSchemeVersion(makerActor, { schemeVersionId: savScheme.id, decision: 'APPROVE' }),
    /NIDHI_POLICY_AUTHORITY_DENIED/,
  );
  const selfDraft = await prisma.nidhiSavingsSchemeVersion.create({
    data: {
      tenantId,
      appType,
      branchId: brHo.id,
      schemeCode: 'sav-self-chk',
      revisionNumber: 1,
      name: 'Self Approval Guard Scheme',
      enabled: true,
      effectiveFrom: new Date('2026-05-01T00:00:00.000Z'),
      effectiveTo: new Date('2027-05-01T00:00:00.000Z'),
      annualRatePct: '4.00',
      minOpeningBalance: '500.00',
      minMaintainedBalance: '200.00',
      allowZeroOpening: false,
      chequeFacilityAllowed: false,
      status: 'SUBMITTED',
      evidenceHash: sha('sav-self-chk'),
      makerId: checker.id,
    },
  });
  await assert.rejects(
    () => reviewSavingsSchemeVersion(checkerActor, { schemeVersionId: selfDraft.id, decision: 'APPROVE' }),
    /NIDHI_SELF_APPROVAL_PROHIBITED/,
  );

  const savApproved = await reviewSavingsSchemeVersion(checkerActor, { schemeVersionId: savScheme.id, decision: 'APPROVE' });
  assert.equal(savApproved.status, 'ACTIVE');

  // 2. SAV-V1..SAV-V4 Canonical Savings Lifecycle + Concurrency + Triggers
  // Negative check: with onboarding KYC flag active & missing KYC review event, opening rejects
  await assert.rejects(
    () =>
      openSavingsAccount(makerActor, {
        memberProfileId: member.id,
        accountNumber: 'SAV-P4-001',
        productCode: 'sav-std-p4',
        initialDeposit: '5000.00',
        businessDate: day,
      }),
    /NIDHI_MEMBER_KYC_REQUIRED/,
  );
  // Pre-onboarding seeded member path (matches Phase 3 baseline setup)
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });

  const savAcct = await openSavingsAccount(makerActor, {
    memberProfileId: member.id,
    accountNumber: 'SAV-P4-001',
    productCode: 'sav-std-p4',
    initialDeposit: '5000.00',
    businessDate: day,
  });
  assert.equal(savAcct.postedBalance, '5000.00');

  // Pending uncleared 1,000 + hold 500 -> available 4,500, maxWithdrawable 4,300
  const withPending = await postSavingsDeposit(makerActor, {
    accountNumber: 'SAV-P4-001',
    amount: '1000.00',
    mode: 'CHEQUE',
    cleared: false,
    idempotencyKey: 'sav-p4-pend-1',
    businessDate: day,
  });
  assert.equal(withPending.unclearedBalance, '1000.00');
  const pendingTx = withPending.transactions.find((t) => !t.cleared);
  assert.ok(pendingTx);

  await placeOrReleaseSavingsHold(checkerActor, {
    accountNumber: 'SAV-P4-001',
    action: 'PLACE',
    holdAmount: '500.00',
    reason: 'Lien test hold',
    businessDate: day,
  });

  // Concurrent withdrawals 3,000 + 2,000 against 4,300 maxWithdrawable -> at most one succeeds
  const [w1, w2] = await Promise.allSettled([
    withdrawSavings(checkerActor, {
      accountNumber: 'SAV-P4-001',
      amount: '3000.00',
      cashLimit: '20000.00',
      mode: 'CASH',
      idempotencyKey: 'sav-p4-wd-race-1',
      businessDate: day,
    }),
    withdrawSavings(checkerActor, {
      accountNumber: 'SAV-P4-001',
      amount: '2000.00',
      cashLimit: '20000.00',
      mode: 'CASH',
      idempotencyKey: 'sav-p4-wd-race-2',
      businessDate: day,
    }),
  ]);
  const succeeded = [w1, w2].filter((r) => r.status === 'fulfilled');
  const failed = [w1, w2].filter((r) => r.status === 'rejected');
  assert.equal(succeeded.length, 1);
  assert.equal(failed.length, 1);

  // Clear pending deposit with a real verified scoped bank statement line
  const dayDate = new Date(`${day}T00:00:00.000Z`);
  const bankCoa = await prisma.account.findFirstOrThrow({
    where: { tenantId, code: matrix.accounts.bank_account! },
  });
  const houseBank = await prisma.bankAccount.create({
    data: {
      tenantId,
      appType,
      branchId: brHo.id,
      name: 'Phase4 Clearing Bank',
      bankName: 'Synthetic Bank',
      accountNo: '400000000401',
      ifsc: 'SYNB0000401',
      ledgerAccountId: bankCoa.id,
      openingBalance: '0.00',
      openingAsOf: dayDate,
      isActive: true,
    },
  });
  const bankStmt = await prisma.bankStatement.create({
    data: {
      bankAccountId: houseBank.id,
      fileName: 'phase4-savings.csv',
      fileFormat: 'CSV',
      statementFrom: dayDate,
      statementTo: dayDate,
      openingBalance: '0.00',
      closingBalance: '1000.00',
      importedById: maker.id,
      status: 'imported',
    },
  });
  const clearLine = await prisma.bankStatementLine.create({
    data: {
      statementId: bankStmt.id,
      postingDate: dayDate,
      valueDate: dayDate,
      debit: '0.00',
      credit: '1000.00',
      reference: `clear-${pendingTx.txId}`.toLowerCase().slice(0, 128),
      description: 'Savings cheque clearing credit',
      status: 'unmatched',
    },
  });
  const clearedAcct = await clearSavingsDeposit(checkerActor, {
    accountNumber: 'SAV-P4-001',
    transactionId: pendingTx.txId,
    businessDate: day,
    bankStatementLineId: clearLine.id,
  });
  assert.equal(clearedAcct.unclearedBalance, '0.00');

  // Reversal by independent checker (self-approval rejected; reverse GL + bank line when posted)
  const depositTx = clearedAcct.transactions.find((t) => t.txId === pendingTx.txId);
  assert.ok(depositTx);
  let reversalDecisionId: string | undefined;
  let reversalSettlementLineId: string | undefined;
  if (depositTx.financialEventId) {
    const revLine = await prisma.bankStatementLine.create({
      data: {
        statementId: bankStmt.id,
        postingDate: dayDate,
        valueDate: dayDate,
        debit: '1000.00',
        credit: '0.00',
        reference: `sav-rev-${depositTx.txId}`.slice(0, 128),
        description: 'Savings cheque clearing reversal debit',
        status: 'unmatched',
      },
    });
    const revIntent = nidhiReversalIntentRef(checkerActor, {
      sourceRef: `sav-rev-${depositTx.txId}`.slice(0, 128),
      sequence: 1,
      businessDate: day,
      originalId: depositTx.financialEventId,
      settlementLineId: revLine.id,
    });
    const policyRow = await prisma.nidhiPolicyVersion.findFirstOrThrow({
      where: { tenantId, appType, approval: { isNot: null } },
      orderBy: { appliesFrom: 'desc' },
    });
    const now = new Date();
    const revDec = await prisma.nidhiPolicyDecision.create({
      data: {
        tenantId,
        appType,
        branchId: brHo.id,
        actorId: maker.id,
        subjectRef: clearedAcct.accountId,
        decisionRef: revIntent,
        command: 'correctFinancialEvent',
        inputHash: sha(`sav-rev-dec-${depositTx.txId}`),
        evaluatedAt: now,
        evaluation: {
          status: 'ALLOW',
          reason: 'POLICY_SATISFIED',
          executionAllowed: false,
          policyVersionId: policyRow.id,
          factsRef: `sav-rev-${depositTx.txId}`.slice(0, 128),
          rules: ['N13'],
          facts: {
            ref: `sav-rev-${depositTx.txId}`.slice(0, 128),
            policyVersionId: policyRow.id,
            observedAt: now.toISOString(),
            validUntil: new Date(now.getTime() + 86_400_000).toISOString(),
            existingObligation: true,
            rules: { N13: 'PASS' },
          },
        },
      },
    });
    reversalDecisionId = revDec.id;
    reversalSettlementLineId = revLine.id;
  }
  const rev = await reverseSavingsTransaction(checkerActor, {
    accountNumber: 'SAV-P4-001',
    transactionId: depositTx.txId,
    reason: 'Reversal audit check',
    businessDate: day,
    reversalDecisionId,
    settlementLineId: reversalSettlementLineId,
  });
  assert.ok(rev.reversalTxId);

  // SAV-V3 idempotent interest on dedicated SAV-P4-002 (10,000 * 4% * 30d / 365 = 32.88)
  const savAcct2 = await openSavingsAccount(makerActor, {
    memberProfileId: member.id,
    accountNumber: 'SAV-P4-002',
    productCode: 'sav-std-p4',
    initialDeposit: '10000.00',
    businessDate: day,
  });
  const intRes = await creditSavingsInterest(checkerActor, {
    accountNumber: 'SAV-P4-002',
    businessDate: day,
    qualifyingCap: '100000.00',
    annualRatePct: '4.00',
    days: 30,
  });
  assert.equal(intRes.interestCredited, '32.88');
  const intReplay = await creditSavingsInterest(checkerActor, {
    accountNumber: 'SAV-P4-002',
    businessDate: day,
    qualifyingCap: '100000.00',
    annualRatePct: '4.00',
    days: 30,
  });
  assert.equal(intReplay.replayed, true);

  // SAV-V4 closure blocked if hold active on SAV-P4-001, permitted cleanly on SAV-P4-002
  await assert.rejects(
    () =>
      freezeOrCloseSavingsAccount(checkerActor, {
        accountNumber: 'SAV-P4-001',
        action: 'CLOSE',
        reason: 'Attempt close with hold',
        finalInterestGross: '0.00',
        businessDate: day,
      }),
    /NIDHI_SAVINGS_HOLD_ACTIVE/,
  );

  const closeLine = await prisma.bankStatementLine.create({
    data: {
      statementId: bankStmt.id,
      postingDate: dayDate,
      valueDate: dayDate,
      debit: '10032.88',
      credit: '0.00',
      reference: `sav-close-${savAcct2.accountId}`.toLowerCase().slice(0, 128),
      description: 'Savings closure bank payout',
      status: 'unmatched',
    },
  });
  const closed2 = await freezeOrCloseSavingsAccount(checkerActor, {
    accountNumber: 'SAV-P4-002',
    action: 'CLOSE',
    reason: 'Normal closure',
    finalInterestGross: '0.00',
    businessDate: day,
    bankStatementLineId: closeLine.id,
  });
  assert.equal(closed2.status, 'CLOSED');
  assert.equal(closed2.postedBalance, '0.00');

  // Immutability trigger check on nidhi_savings_transactions delete
  await assert.rejects(
    () => prisma.$executeRaw`DELETE FROM nidhi_savings_transactions WHERE id = ${depositTx.txId}`,
    /IMMUTABLE_NIDHI_SAVINGS_TX/,
  );

  // 3. Canonical Loan Scheme + Collateral Custody Audit
  const terms = await proposeNidhiLendingPolicyTerms(makerActor, {
    policyVersionId: baseline.activePol.id,
    collateralClass: 'GOLD',
    maxLtvPct: '75.00',
    maxTenureMonths: 12,
    maxRateSpreadPct: '6.00',
    memberExposureCap: '100000.00',
    maxValuationAgeDays: 90,
    evidenceHash: sha('terms-gold-p4'),
  });
  await approveNidhiLendingPolicyTerms(checkerActor, terms.id, sha('terms-gold-p4'));

  const loanScheme = await saveCanonicalLoanSchemeDraft(makerActor, {
    schemeCode: 'gold-p4-v1',
    name: 'Gold Secured Loan P4',
    lendingTermsId: terms.id,
    collateralClass: 'GOLD',
    effectiveFrom: '2026-05-01',
    effectiveTo: '2028-05-01',
    minPrincipal: '5000.00',
    maxPrincipal: '80000.00',
    minTenureMonths: 3,
    maxTenureMonths: 12,
    annualRatePct: '12.00',
    maxLtvPct: '70.00',
    evidenceHash: sha('loan-scheme-p4'),
  });
  await reviewCanonicalLoanScheme(makerActor, { schemeVersionId: loanScheme.id, decision: 'SUBMIT' });
  const loanApproved = await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: loanScheme.id, decision: 'APPROVE' });
  assert.equal(loanApproved.status, 'ACTIVE');

  // V2 lending proposal may exceed policy limits, but cannot sanction via the legacy engine.
  const v2Loan = await saveCanonicalLoanSchemeDraft(makerActor, {
    schemeCode: 'gold-p4-v2', name: 'V2 proposed gold loan', lendingTermsId: terms.id,
    collateralClass: 'GOLD', effectiveFrom: '2026-05-01', effectiveTo: '2028-05-01',
    minPrincipal: '5000.00', maxPrincipal: '80000.00', minTenureMonths: 3, maxTenureMonths: 12,
    annualRatePct: '12.123456', maxLtvPct: '80.00', pricingMethod: 'REDUCING_BALANCE_V2', repaymentFrequency: 'QUARTERLY',
    calculationTerms: { calculationEngineVersion: 'LOAN_V2', interestMethod: 'REDUCING_BALANCE', interestAccrualBasis: 'EQUAL_MONTH', repaymentMethod: 'EMI', repaymentFrequency: 'QUARTERLY', rounding: 'HALF_EVEN', monthEnd: 'PRESERVE_END' },
    evidenceHash: sha('loan-scheme-p4-v2'),
  });
  assert.equal(v2Loan.annualRatePct, '12.123456');
  await reviewCanonicalLoanScheme(makerActor, { schemeVersionId: v2Loan.id, decision: 'SUBMIT' });
  const preview = await previewCanonicalLoanScheme(makerActor, { schemeVersionId: v2Loan.id, startDate: day, principal: '50000.00', tenureMonths: 12 });
  assert.equal(preview.liveExecutionAllowed, false);
  assert.equal(preview.regulatoryEvidence, null);
  assert.deepEqual(preview.allocationOrder, ['CHARGES', 'INTEREST', 'PRINCIPAL']);
  assert.match(preview.previewHash, /^[a-f0-9]{64}$/);
  assert.equal((await previewCanonicalLoanScheme(makerActor, {
    schemeVersionId: v2Loan.id, startDate: day, principal: '50000.00', tenureMonths: 12,
  })).previewHash, preview.previewHash);
  assert.notEqual((await previewCanonicalLoanScheme(makerActor, {
    schemeVersionId: v2Loan.id, startDate: day, principal: '51000.00', tenureMonths: 12,
  })).previewHash, preview.previewHash);
  const withReceipts = await previewCanonicalLoanScheme(makerActor, {
    schemeVersionId: v2Loan.id, startDate: day, principal: '50000.00', tenureMonths: 12,
    servicing: {
      accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', through: day,
      receipts: [{ reference: 'synthetic-receipt', valueDate: day, amount: '5000.00' }],
    },
  });
  assert.equal(withReceipts.servicing?.outstandingPrincipal, '45000.00');
  assert.equal(withReceipts.servicing?.authorizedPayoff, null);
  assert.notEqual(withReceipts.previewHash, preview.previewHash);
  assert.ok(preview.diagnostics.includes('NIDHI_LOAN_SCHEME_EXCEEDS_TERMS_BOUNDS'));
  await assert.rejects(() => reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: v2Loan.id, decision: 'APPROVE' }), /NIDHI_LOAN_V2_SERVICING_REVIEW_REQUIRED/);

  // Direct write is a synthetic migration test. Application approval above remains held.
  const approvedFixture = await prisma.nidhiLoanSchemeVersion.update({
    where: { id: v2Loan.id },
    data: { status: 'ACTIVE', approvedAt: new Date(), checkerId: checkerActor.userId },
  });
  const retire = { status: 'RETIRED', retiredAt: new Date() };
  await assert.rejects(prisma.nidhiLoanSchemeVersion.update({
    where: { id: v2Loan.id }, data: { ...retire, calculationTermsJson: {} },
  }), /IMMUTABLE_NIDHI_LOAN_SCHEME/);
  await assert.rejects(prisma.nidhiLoanSchemeVersion.update({
    where: { id: v2Loan.id }, data: { ...retire, allocationOrderJson: ['PRINCIPAL', 'INTEREST', 'CHARGES'] },
  }), /IMMUTABLE_NIDHI_LOAN_SCHEME/);
  const retiredFixture = await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: v2Loan.id, decision: 'RETIRE' });
  assert.equal(retiredFixture.status, 'RETIRED');
  assert.deepEqual((await prisma.nidhiLoanSchemeVersion.findUniqueOrThrow({
    where: { id: v2Loan.id },
  })).calculationTermsJson, approvedFixture.calculationTermsJson);

  const goldIntake = await intakeGoldOrSilverAppraisal(makerActor, {
    packetBarcode: 'GLD-P4-001',
    customerId: baseline.mem1.customerId,
    metalType: 'GOLD',
    grossWeightGrams: '25.000',
    netWeightGrams: '22.000',
    purityKarat: 22,
    marketRatePerGram: '6000.00',
    rateSource: 'IBJA_SANDBOX',
    vaultLocation: 'VAULT-A1',
    itemSummary: '22K Gold Bangles (2 units)',
  });
  assert.equal(goldIntake.status, 'INTAKE');
  const dualCustody = await acceptCollateralDualCustody(checkerActor, 'GLD-P4-001');
  assert.equal(dualCustody.status, 'IN_CUSTODY');

  const valCount = await prisma.nidhiCollateralValuation.count({ where: { tenantId, collateralRef: 'GLD-P4-001' } });
  const custodyCount = await prisma.nidhiCollateralCustodyEvent.count({ where: { tenantId, collateralRef: 'GLD-P4-001' } });
  assert.ok(valCount >= 1);
  assert.ok(custodyCount >= 2);

  // The opening FD balances now reconcile. Approval covers the current reserve window only.
  const overview = await getPhase4SetupOverview(checkerActor, day, brHo.id);
  assert.equal(overview.productionFinancialExecution, false);
  const savingsProduct = overview.products.find((p) => p.product === 'SAVINGS');
  assert.ok(savingsProduct);
  assert.equal(savingsProduct.activeVersionCount, 1);
  assert.equal(savingsProduct.activeAccountCount, 1);
  assert.equal(savingsProduct.originationReady, true);
  assert.deepEqual(savingsProduct.blockers, []);
  const nextWindow = await getPhase4SetupOverview(checkerActor, '2026-06-15', brHo.id);
  const heldSavings = nextWindow.products.find((p) => p.product === 'SAVINGS');
  assert.equal(heldSavings?.activeVersionCount, 1);
  assert.equal(heldSavings?.originationReady, false);
  assert.ok(heldSavings.blockers.some((b) => b.code === 'STATUTORY_COMPLIANCE_INCOMPLETE'));
  const lendingProduct = overview.products.find((p) => p.product === 'LENDING');
  assert.ok(lendingProduct);
  assert.equal(lendingProduct.activeVersionCount, 1);
  assert.equal(lendingProduct.originationReady, false);
  assert.ok(lendingProduct.blockers.some((b) => b.code === 'BANK_SETTLEMENT_NOT_READY'));
  const ctrl = await reconcileSavingsControlBalance(checkerActor);
  assert.ok(Number(ctrl.totalPosted) >= 0);
});
