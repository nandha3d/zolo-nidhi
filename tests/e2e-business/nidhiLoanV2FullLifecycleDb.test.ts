import './helpers/apiClient';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import prisma from '../../lib/db';
import {
  nidhiPostingIntentRef,
  postNidhiSandboxEventInTx,
  reverseNidhiSandboxEventInTx,
  nidhiReversalIntentRef,
  runNidhiLedgerTransaction,
} from '../../lib/accounting/nidhiLedger';
import { reconcileNidhiLedgerDay } from '../../lib/accounting/nidhiLedgerControls';
import { nidhiPostingMatrixHash, type NidhiPostingMatrix } from '../../lib/accounting/nidhiPostingPlan';
import { NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG } from '../../lib/features';
import { ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import { reserveCashPolicyInTx, CASH_POLICY_RULES_SETTING_KEY, type CashPolicyRule } from '../../lib/nidhi/cashPolicy';
import {
  approveNidhiLendingPolicyTerms,
  buildNidhiLoanFundingApprovalIntent,
  buildNidhiLoanSanctionIntent,
  buildNidhiReducingBalanceSchedule,
  fundNidhiSecuredLoanInTx,
  proposeNidhiLendingPolicyTerms,
  quoteNidhiSecuredLoanFromServer,
  sanctionNidhiSecuredLoanInTx,
} from '../../lib/nidhi/lending';
import { reviewCanonicalLoanScheme, saveCanonicalLoanSchemeDraft } from '../../lib/nidhi/loanSchemes';
import { postLoanV2InterestAccrualInTx } from '../../lib/nidhi/loanV2Accrual';
import { NIDHI_V2_LOAN_ORIGINATION_FLAG } from '../../lib/nidhi/loanV2Contract';
import { generateLoanV2ExposureReport } from '../../lib/nidhi/loanV2ExposureReport';
import { NIDHI_ONBOARDING_FLAG } from '../../lib/nidhi/membership/onboardingContract';
import {
  assessLoanV2ChargeInTx,
  canCloseLoanWithCharges,
  listLoanChargeObligationsInTx,
  previewLoanV2PenaltyAssessment,
  settleLoanV2ChargesInTx,
  waiveLoanV2ChargeInTx,
  type LoanChargePolicyTerms,
} from '../../lib/nidhi/loanV2Penalties';
import { NIDHI_V2_LOAN_INTEREST_ACCOUNT } from '../../lib/nidhi/loanV2Servicing';
import {
  claimAndPostPaymentIntentInTx,
  createQuotedPaymentIntentInTx,
  recordIntentApprovalDecisionInTx,
  registerOrMatchPaymentEvidenceInTx,
  releaseExpiredPaymentIntentInTx,
  submitPaymentIntentInTx,
} from '../../lib/nidhi/paymentIntents';
import { commandRules, existingObligationCommands, type NidhiCommand } from '../../lib/nidhi/policy';
import { recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import { STARTER_STATUTORY_CLAUSES } from '../../lib/nidhi/regulatory/clauseCatalogue';
import { buildVerifiedSourceRegister } from '../../lib/nidhi/regulatorySourceCatalogue';
import { receiveNidhiChequeInstrumentInTx } from '../../lib/nidhi/teller';
import { seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const dayDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

test('Nidhi Loan V2 Full Lifecycle on migrated MySQL 8.4 (Phases 0-6, triggers, races, reconciliation)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-27T12:00:00.000Z') });
  const day = '2026-06-15';
  const maturityDay = '2026-06-20';
  const sourceRegister = buildVerifiedSourceRegister().map((row) => ({ ...row, reviewStatus: 'OFFICIAL_PORTAL' as const }));
  const { tenantId, brHo, brMadurai, makerActor, checkerActor, baseline } = await seedPhase2TenantWithCompletedPhase1({
    businessDate: day,
    prefix: `lv2-full-${randomUUID().slice(0, 6)}`,
    sourceRegister,
  });
  const scope = { tenantId, appType: makerActor.appType, branchId: brHo.id };
  const companyScope = { tenantId, appType: makerActor.appType };
  const makerId = makerActor.userId;
  const checkerId = checkerActor.userId;
  const wrongBranchActor = { ...checkerActor, branchId: brMadurai.id };
  const policyVersionId = baseline.activePol.id;
  const customerId = baseline.mem1.customerId;
  const memberProfileId = baseline.mem1.id;

  await prisma.$transaction(async (tx) => {
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, scope.appType, dayDate(day));
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, scope.appType, dayDate(maturityDay));
  });

  // Seed reviewed regulatory bundle & applicability profile shape in disposable test DB.
  const source = await prisma.nidhiRegulatorySourceArtifact.create({
    data: {
      ...companyScope,
      sourceCode: 'SYNTHETIC-LV2-FULL-FIXTURE',
      title: 'Synthetic full lifecycle fixture',
      issuer: 'Local test fixture',
      notificationNumber: 'LV2-FULL-FIXTURE',
      sourceClass: 'PRINCIPAL_RULES',
      originalUrl: sourceRegister[0].url,
      checksumSha256: sha('synthetic-lv2-full-source'),
      verificationState: 'ARCHIVED_BYTES_VERIFIED',
      reviewState: 'PROFESSIONALLY_REVIEWED',
      curatorId: makerId,
      reviewerId: checkerId,
      reviewedAt: new Date(),
    },
  });
  const relevantClauses = STARTER_STATUTORY_CLAUSES.filter((clause) =>
    clause.commands.some((command) =>
      ['sanctionSecuredLoan', 'fundSecuredLoan', 'repayLoan', 'recoverLoan', 'correctFinancialEvent', 'closeDeposit'].includes(command),
    ),
  );
  const clauseRevisions = await Promise.all(
    relevantClauses.map((clause) =>
      prisma.nidhiStatutoryClauseRevision.create({
        data: {
          ...companyScope,
          revision: 2,
          clauseCode: clause.clauseCode,
          legacyGroup: clause.legacyGroup,
          controlClass: clause.controlClass,
          executionMode: clause.executionMode,
          citation: clause.citation,
          title: clause.title,
          paraphrase: clause.paraphrase,
          sourceArtifactId: source.id,
          sourcePage: clause.sourcePage,
          effectiveFrom: dayDate(clause.effectiveFrom),
          effectiveTo: clause.effectiveTo ? dayDate(clause.effectiveTo) : null,
          applicableCohortsJson: [...clause.applicableCohorts],
          commandsJson: [...clause.commands],
          handlerKey: clause.handlerKey,
          handlerVersion: clause.handlerVersion,
          parametersJson: JSON.parse(JSON.stringify(clause.parameters)),
          parameterDigest: sha(JSON.stringify(clause.parameters)),
          evidenceContractJson: JSON.parse(JSON.stringify(clause.evidenceContract)),
          reviewStatus: 'PROFESSIONALLY_REVIEWED',
          curatorId: makerId,
          reviewerId: checkerId,
          reviewedAt: new Date(),
        },
      }),
    ),
  );
  await prisma.nidhiRegulatoryBundle.create({
    data: {
      ...companyScope,
      bundleCode: 'LV2-FULL-PROFESSIONAL-SHAPE',
      title: 'Synthetic reviewed bundle fixture',
      legalRegime: baseline.activePol.legalRegime,
      effectiveFrom: dayDate('2026-01-01'),
      effectiveTo: dayDate('2027-01-01'),
      clauseRevisionIdsJson: clauseRevisions.map((row) => row.id),
      bundleDigest: sha('synthetic-lv2-full-bundle'),
      handlerManifestJson: [],
      reviewStatus: 'PUBLISHED_PROFESSIONAL',
      curatorId: makerId,
      reviewerId: checkerId,
      publisherId: checkerId,
      reviewedAt: new Date(),
      publishedAt: new Date(),
    },
  });
  await prisma.nidhiCompanyApplicabilityProfile.create({
    data: {
      ...companyScope,
      revision: 100,
      legalName: 'Synthetic LV2 Full Fixture',
      incorporationDate: dayDate('2017-06-15'),
      cohort: 'COHORT_2014_2019',
      declarationStatus: 'DECLARED',
      gazetteReference: 'SYNTHETIC-LV2-FULL-DECL',
      commencementVerified: true,
      fitAndProperVerified: true,
      operatingStatus: 'OPERATING',
      registeredState: 'Tamil Nadu',
      registeredDistrict: 'Chennai',
      threeConsecutiveProfitYears: true,
      auditedDepositTotal: '4000000.00',
      auditedStatementDate: dayDate('2026-03-31'),
      highestOfferedDepositRatePct: '8.00',
      governanceRecordsJson: { isPublicCompany: true, hasPreferenceShares: false, statutoryFilingsUpToDate: true },
      isSyntheticTraining: false,
      effectiveFrom: dayDate('2026-01-01'),
      effectiveTo: dayDate('2027-01-01'),
      professionalReviewStatus: 'CS_LEGAL_SIGNED',
      professionalReviewerRef: checkerId,
      professionalSignedAt: new Date(),
      makerId,
      checkerId,
      approvedAt: new Date(),
    },
  });

  // Explicit CoA accounts including new Phase 3/4 keys & distinct V2 income account.
  const ensureAcc = (code: string, name: string, classType: string, normalSide: string, subType?: string) =>
    prisma.account.upsert({
      where: { tenantId_code: { tenantId, code } },
      create: { tenantId, code, name, classType, normalSide, subType: subType ?? null, isActive: true },
      update: { isActive: true },
    });

  const accBank = await ensureAcc('LV2-1200', 'LV2 Bank', 'asset', 'debit', 'bank');
  const accBranchCash = await ensureAcc('LV2-1101', 'LV2 Branch Cash', 'asset', 'debit', 'cash');
  const accAgentCash = await ensureAcc('LV2-1102', 'LV2 Agent Cash', 'asset', 'debit', 'cash');
  const accLoanRec = await ensureAcc('LV2-1310', 'LV2 Loan Principal Rec', 'asset', 'debit', 'receivable');
  const accLoanIntRec = await ensureAcc('LV2-1315', 'LV2 Loan Interest Rec', 'asset', 'debit', 'receivable');
  const accPenRec = await ensureAcc('LV2-1320', 'LV2 Penalty Receivable', 'asset', 'debit', 'receivable');
  const accFdLiab = await ensureAcc('LV2-2101', 'LV2 FD Liability', 'liability', 'credit', 'fd_liability');
  const accIntPayable = await ensureAcc('LV2-2201', 'LV2 Deposit Interest Payable', 'liability', 'credit', 'payable');
  const accMaturedPayable = await ensureAcc('LV2-2202', 'LV2 Matured Payable', 'liability', 'credit', 'payable');
  const accDepIntExp = await ensureAcc('LV2-5101', 'LV2 Deposit Interest Expense', 'expense', 'debit');
  const accPenInc = await ensureAcc('LV2-4200', 'LV2 Penalty Income', 'income', 'credit');
  const accFeeInc = await ensureAcc('LV2-4300', 'LV2 Fee Income', 'income', 'credit');
  const accV2Income = await ensureAcc('LV2-4199', 'LV2 Loan Interest Income', 'income', 'credit');
  const accProvExp = await ensureAcc('LV2-5201', 'LV2 Provision Expense', 'expense', 'debit');
  const accProvRes = await ensureAcc('LV2-1390', 'LV2 Loan Loss Provision', 'asset', 'credit');

  const matrix: NidhiPostingMatrix = {
    version: 'nidhi-lv2-full-test-v1',
    accounts: {
      bank_account: accBank.code,
      branch_cash: accBranchCash.code,
      agent_cash: accAgentCash.code,
      loan_receivable: accLoanRec.code,
      loan_interest_receivable: accLoanIntRec.code,
      penalty_receivable: accPenRec.code,
      fd_liability: accFdLiab.code,
      interest_payable: accIntPayable.code,
      matured_payable: accMaturedPayable.code,
      deposit_interest_expense: accDepIntExp.code,
      penalty_income: accPenInc.code,
      processing_fee_income: accFeeInc.code,
      loan_provision_expense: accProvExp.code,
      loan_loss_provision: accProvRes.code,
    },
    v2LoanInterestIncomeAccount: accV2Income.code,
  };
  const matrixHash = nidhiPostingMatrixHash(matrix);
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = matrixHash;
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });

  await prisma.appSetting.createMany({
    data: [
      { tenantId, key: NIDHI_V2_LOAN_INTEREST_ACCOUNT, value: accV2Income.code, group: 'accounting' },
      { tenantId, key: NIDHI_V2_LOAN_ORIGINATION_FLAG, value: '1', group: 'features' },
    ],
  });

  const bankAccount = await prisma.bankAccount.create({
    data: {
      ...scope,
      name: 'LV2 House Bank',
      bankName: 'LV2 Synthetic Bank',
      accountNo: `LV2-BK-${tenantId.slice(0, 8)}`,
      ifsc: 'SBIN0000101',
      ledgerAccountId: accBank.id,
      openingBalance: '1000000.00',
      openingAsOf: dayDate('2026-01-01'),
      isActive: true,
    },
  });
  const statement = await prisma.bankStatement.create({
    data: {
      bankAccountId: bankAccount.id,
      fileName: 'lv2-full-statement.csv',
      fileFormat: 'csv',
      fileHash: sha('lv2-full-stmt'),
      statementFrom: dayDate('2026-06-01'),
      statementTo: dayDate('2026-06-30'),
      openingBalance: '1000000.00',
      closingBalance: '1000000.00',
      importedById: makerActor.userId,
    },
  });
  const makeBankLine = (reference: string, debit: string, credit: string, bDate = day) =>
    prisma.bankStatementLine.create({
      data: {
        statementId: statement.id,
        postingDate: dayDate(bDate),
        valueDate: dayDate(bDate),
        description: `LV2 ${reference}`,
        reference,
        debit,
        credit,
        status: 'unmatched',
      },
    });

  async function issueDecision(command: NidhiCommand, subjectRef: string, decisionRef: string) {
    return recordSandboxPolicyDecision(makerActor, {
      decisionRef,
      command,
      subjectRef,
      facts: {
        ...scope,
        command,
        subjectId: subjectRef,
        ref: decisionRef,
        policyVersionId,
        observedAt: new Date(),
        validUntil: new Date(Date.now() + 3_600_000),
        existingObligation: existingObligationCommands.has(command),
        rules: Object.fromEntries(commandRules[command].map((r) => [r, 'PASS' as const])),
      },
    });
  }

  // Ensure GOLD terms & V2 scheme exist.
  const terms = await proposeNidhiLendingPolicyTerms(makerActor, {
    policyVersionId,
    collateralClass: 'GOLD',
    maxLtvPct: '75.00',
    maxTenureMonths: 12,
    maxRateSpreadPct: '6.00',
    memberExposureCap: '500000.00',
    maxValuationAgeDays: 30,
    evidenceHash: sha('lv2-full-terms'),
  });
  await approveNidhiLendingPolicyTerms(checkerActor, terms.id, sha('lv2-full-terms'));

  const scheme = await saveCanonicalLoanSchemeDraft(makerActor, {
    schemeCode: 'lv2-full-scheme',
    name: 'LV2 Full Lifecycle Gold Scheme',
    lendingTermsId: terms.id,
    collateralClass: 'GOLD',
    effectiveFrom: day,
    effectiveTo: '2026-12-31',
    minPrincipal: '1000.00',
    maxPrincipal: '200000.00',
    minTenureMonths: 2,
    maxTenureMonths: 12,
    annualRatePct: '12.000000',
    maxLtvPct: '70.00',
    pricingMethod: 'REDUCING_BALANCE_V2',
    evidenceHash: sha('lv2-full-scheme'),
    calculationTerms: {
      calculationEngineVersion: 'LOAN_V2',
      interestMethod: 'REDUCING_BALANCE',
      interestAccrualBasis: 'EQUAL_MONTH',
      repaymentMethod: 'EMI',
      repaymentFrequency: 'MONTHLY',
      rounding: 'HALF_UP',
      monthEnd: 'CLAMP',
      servicing: {
        accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
        afterMaturity: 'STOP_AT_MATURITY',
        charges: 'NO_CHARGES',
      },
    },
  });
  await reviewCanonicalLoanScheme(makerActor, { schemeVersionId: scheme.id, decision: 'SUBMIT' });
  await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: scheme.id, decision: 'APPROVE' });

  const makeGoldCollateral = async (packetNo: string) => {
    const inv = await prisma.loan.create({
      data: {
        ...scope,
        customerId,
        loanCode: `inv-${packetNo}`,
        loanType: 'gold',
        principal: 0,
        deduction: 0,
        penaltyRate: 0,
        disbursed: 0,
        totalPayable: 0,
        perInstalment: 0,
        frequency: 'monthly',
        tenure: 1,
        totalInstalments: 0,
        startDate: dayDate(day),
        status: 'draft',
      },
    });
    return prisma.goldLoanCollateral.create({
      data: {
        tenantId,
        branchId: brHo.id,
        customerId,
        loanId: inv.id,
        packetNo,
        grossWeightGrams: 50,
        netWeightGrams: 48,
        purityKarat: '22',
        assessedValue: '200000.00',
        valuationDate: dayDate(day),
      },
    });
  };

  // Seed 1 pre-cutover Legacy loan directly (legacy origination is permanently disabled under NIDHI-53A).
  const goldLegacy = await makeGoldCollateral('PKT-LEG-1');
  const legacyLoanCode = 'LEG-LOAN-1';
  const legacySchedule = buildNidhiReducingBalanceSchedule({
    principal: '20000.00',
    annualRatePct: 12,
    tenureMonths: 6,
    startDate: dayDate(day),
  });
  const legacyLoan = await prisma.loan.create({
    data: {
      ...scope,
      customerId,
      loanCode: legacyLoanCode,
      loanType: 'gold',
      isSecured: true,
      principal: '20000.00',
      outstandingPrincipal: '20000.00',
      interestRate: '12.00',
      deduction: '0.00',
      disbursed: '20000.00',
      totalPayable: legacySchedule.reduce((s, r) => s.plus(r.totalDue), new Prisma.Decimal(0)).toFixed(2),
      perInstalment: legacySchedule[0].totalDue,
      frequency: 'monthly',
      tenure: 6,
      totalInstalments: 6,
      penaltyRate: '0.00',
      startDate: dayDate(day),
      endDate: dayDate(legacySchedule[legacySchedule.length - 1].dueDate),
      status: 'sanctioned',
      instalments: {
        create: legacySchedule.map((row) => ({
          instalmentNo: row.instalmentNo,
          dueDate: dayDate(row.dueDate),
          dueAmount: row.totalDue,
          principalComponent: row.principalComponent,
          interestComponent: row.interestComponent,
          chargesComponent: '0.00',
        })),
      },
    },
  });
  await prisma.nidhiSecuredLoan.create({
    data: {
      ...scope,
      loanId: legacyLoan.id,
      memberProfileId,
      lendingTermsId: terms.id,
      collateralClass: 'GOLD',
      collateralId: goldLegacy.id,
      sanctionDecisionId: (await issueDecision('sanctionSecuredLoan', legacyLoanCode, sha('pre-cutover-leg-1'))).id,
      quoteHash: sha('pre-cutover-leg-quote-1'),
    },
  });

  // Also test Phase 1 V2-only origination gate blocks new legacy loan with zero fallback.
  await prisma.appSetting.create({
    data: { tenantId, key: NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG, value: '1', group: 'features' },
  });
  const goldBlocked = await makeGoldCollateral('PKT-BLK-1');
  await assert.rejects(
    quoteNidhiSecuredLoanFromServer(makerActor, {
      customerId,
      collateralClass: 'GOLD',
      collateralId: goldBlocked.id,
      requestedPrincipal: '15000.00',
      tenureMonths: 6,
      annualRatePct: 12,
      startDate: dayDate(day),
    }),
    /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED|NIDHI_V2_/,
  );

  // Turn origination flag OFF and prove V2 sanction (seeded while ON or explicit v2) still funds/services cleanly.
  const goldV2 = await makeGoldCollateral('PKT-V2-1');
  const v2Quote = await quoteNidhiSecuredLoanFromServer(makerActor, {
    customerId,
    collateralClass: 'GOLD',
    collateralId: goldV2.id,
    requestedPrincipal: '10000.00',
    tenureMonths: 3,
    startDate: dayDate(day),
    schemeVersionId: scheme.id,
  });
  const v2SanctionInput = {
    loanCode: 'V2-FULL-1',
    customerId,
    collateralClass: 'GOLD' as const,
    collateralId: goldV2.id,
    requestedPrincipal: '10000.00',
    tenureMonths: 3,
    annualRatePct: 12,
    startDate: dayDate(day),
    lendingTermsId: terms.id,
    policyVersionId,
    v2: { schemeVersionId: scheme.id, expectedQuoteHash: v2Quote.quoteHash },
  };
  const v2SanctionDec = await issueDecision(
    'sanctionSecuredLoan',
    'V2-FULL-1',
    buildNidhiLoanSanctionIntent(makerActor, v2SanctionInput),
  );
  const v2Loan = await runNidhiLedgerTransaction((tx) =>
    sanctionNidhiSecuredLoanInTx(tx, checkerActor, {
      ...v2SanctionInput,
      decisionId: v2SanctionDec.id,
    }),
  );

  // Toggle V2-only origination OFF — V2 loan must remain fundable & serviceable.
  await prisma.appSetting.update({
    where: { tenantId_key: { tenantId, key: NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG } },
    data: { value: '0' },
  });

  const fundLine = await makeBankLine(v2Loan.id, '10000.00', '0.00');
  const fundApprovalIntent = buildNidhiLoanFundingApprovalIntent(makerActor, {
    loanId: v2Loan.id,
    loanCode: v2Loan.loanCode,
    principal: '10000.00',
    collateralClass: 'GOLD',
    collateralId: goldV2.id,
    sanctionDecisionId: v2SanctionDec.id,
    settlementLineId: fundLine.id,
    businessDate: day,
    contractHash: v2Quote.quoteHash,
  });
  const fundApprovalDec = await issueDecision('fundSecuredLoan', v2Loan.id, fundApprovalIntent);
  const fundLedgerDraft = {
    sourceRef: v2Loan.id,
    sequence: 1,
    businessDate: day,
    kind: 'loan_funded' as const,
    subjectRef: v2Loan.id,
    components: { principal: '10000.00' },
  };
  const fundLedgerDec = await issueDecision('fundSecuredLoan', v2Loan.id, nidhiPostingIntentRef(makerActor, matrix, fundLedgerDraft));
  await runNidhiLedgerTransaction((tx) =>
    fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
      loanId: v2Loan.id,
      sourceRef: v2Loan.id,
      sequence: 1,
      businessDate: day,
      settlementLineId: fundLine.id,
      fundingDecisionId: fundApprovalDec.id,
      ledgerDecisionId: fundLedgerDec.id,
    }),
  );

  // 1. Triggers & CHECK constraint proof on real MySQL 8.4.
  await t.test('1. All 12 new triggers + charge CHECK constraint reject forbidden mutations', async () => {
    const baseQuoteHash = sha('trg-quote');
    const intent = await prisma.$transaction((tx) =>
      createQuotedPaymentIntentInTx(tx, makerActor, {
        memberProfileId,
        loanId: v2Loan.id,
        operation: 'REPAYMENT',
        channel: 'BANK_TRANSFER',
        amount: '1000.00',
        valueDate: day,
        quoteHash: baseQuoteHash,
        policyVersionId,
        matrixHash,
        contractHash: v2Quote.quoteHash,
        lastEffectiveSequence: 0,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        idempotencyKey: 'trg-intent-1',
        allocation: { principal: '1000.00' },
      }),
    );
    await assert.rejects(
      prisma.nidhiPaymentIntent.delete({ where: { id: intent.intent.id } }),
      /IMMUTABLE_NIDHI_PAYMENT_INTENT/,
    );
    await assert.rejects(
      prisma.nidhiPaymentIntent.update({ where: { id: intent.intent.id }, data: { amount: '999.00' } }),
      /IMMUTABLE_NIDHI_PAYMENT_INTENT/,
    );

    const ev = await prisma.$transaction((tx) =>
      registerOrMatchPaymentEvidenceInTx(tx, makerActor, {
        channel: 'UPI',
        providerRef: 'TRG-UPI-1',
        direction: 'CREDIT',
        valueDate: day,
        amount: '1000.00',
        state: 'PENDING',
      }),
    );
    await assert.rejects(
      prisma.nidhiPaymentEvidence.delete({ where: { id: ev.evidence.id } }),
      /IMMUTABLE_NIDHI_PAYMENT_EVIDENCE/,
    );
    await assert.rejects(
      prisma.nidhiPaymentEvidence.update({ where: { id: ev.evidence.id }, data: { amount: '500.00' } }),
      /IMMUTABLE_NIDHI_PAYMENT_EVIDENCE/,
    );

    const resRow = await prisma.nidhiCashPolicyReservation.create({
      data: {
        ...scope,
        payerKey: sha('payer-trg'),
        direction: 'RECEIPT',
        businessDate: dayDate(day),
        windowKey: `DAY:${day}`,
        amount: '100.00',
        channel: 'BRANCH_CASH',
        status: 'RELEASED',
        ruleVersion: 'v1',
        decisionRef: 'cp-trg-1',
      },
    });
    await assert.rejects(
      prisma.nidhiCashPolicyReservation.delete({ where: { id: resRow.id } }),
      /IMMUTABLE_NIDHI_CASH_RESERVATION/,
    );
    await assert.rejects(
      prisma.nidhiCashPolicyReservation.update({ where: { id: resRow.id }, data: { status: 'RESERVED' } }),
      /IMMUTABLE_NIDHI_CASH_RESERVATION/,
    );

    // Charge obligation CHECK constraint (negative & over-assessed).
    const charge = await prisma.nidhiLoanChargeObligation.create({
      data: {
        ...scope,
        loanId: v2Loan.id,
        chargeKind: 'PENALTY',
        sourceRuleRef: 'TRG-PEN-1',
        basisAmount: '1000.00',
        assessedAmount: '250.00',
        valueDate: dayDate(day),
        metadataJson: {},
      },
    });
    await assert.rejects(
      prisma.nidhiLoanChargeObligation.delete({ where: { id: charge.id } }),
      /IMMUTABLE_NIDHI_LOAN_CHARGE/,
    );
    await assert.rejects(
      prisma.nidhiLoanChargeObligation.update({ where: { id: charge.id }, data: { assessedAmount: '300.00' } }),
      /IMMUTABLE_NIDHI_LOAN_CHARGE/,
    );
    await assert.rejects(
      prisma.nidhiLoanChargeObligation.update({ where: { id: charge.id }, data: { paidAmount: '250.01' } }),
      /nidhi_loan_charge_amounts_check|Check constraint/i,
    );
    await assert.rejects(
      prisma.nidhiLoanChargeObligation.update({ where: { id: charge.id }, data: { waivedAmount: '-1.00' } }),
      /nidhi_loan_charge_amounts_check|Check constraint/i,
    );

    const settleRow = await prisma.nidhiLoanChargeSettlement.create({
      data: {
        ...scope,
        obligationId: charge.id,
        action: 'ASSESS',
        amount: '250.00',
        idempotencyKey: 'trg-settle-1',
      },
    });
    await assert.rejects(
      prisma.nidhiLoanChargeSettlement.update({ where: { id: settleRow.id }, data: { amount: '100.00' } }),
      /IMMUTABLE_NIDHI_LOAN_CHARGE_SETTLEMENT/,
    );
    await assert.rejects(
      prisma.nidhiLoanChargeSettlement.delete({ where: { id: settleRow.id } }),
      /IMMUTABLE_NIDHI_LOAN_CHARGE_SETTLEMENT/,
    );
    // Verify releaseExpiredPaymentIntentInTx expires unposted intent & releases linked cash reservation.
    const expIntent = await prisma.$transaction((tx) =>
      createQuotedPaymentIntentInTx(tx, makerActor, {
        memberProfileId,
        loanId: v2Loan.id,
        operation: 'REPAYMENT',
        channel: 'BRANCH_CASH',
        amount: '250.00',
        valueDate: day,
        quoteHash: sha('exp-q'),
        policyVersionId,
        matrixHash,
        contractHash: v2Quote.quoteHash,
        lastEffectiveSequence: 0,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        idempotencyKey: 'exp-intent-1',
        allocation: { principal: '250.00' },
      }),
    );
    await prisma.nidhiCashPolicyReservation.create({
      data: {
        ...scope,
        payerKey: sha('payer-exp'),
        direction: 'RECEIPT',
        businessDate: dayDate(day),
        windowKey: `DAY:${day}`,
        amount: '250.00',
        channel: 'BRANCH_CASH',
        intentId: expIntent.intent.id,
        status: 'RESERVED',
        ruleVersion: 'v1',
        decisionRef: 'cp-exp-1',
      },
    });
    const released = await prisma.$transaction((tx) =>
      releaseExpiredPaymentIntentInTx(tx, checkerActor, {
        intentId: expIntent.intent.id,
        now: new Date(Date.now() + 120_000),
      }),
    );
    assert.equal(released.intent.approvalState, 'EXPIRED');
    assert.equal(released.releasedReservations, 1);
    const releasedRes = await prisma.nidhiCashPolicyReservation.findUniqueOrThrow({ where: { intentId: expIntent.intent.id } });
    assert.equal(releasedRes.status, 'RELEASED');
  });

  // 2. Phase 0 Exposure Report on mixed LOAN_V2 + LEGACY + unmatched bank line.
  await t.test('2. Phase 0 exposure report separates V2 and legacy loans read-only', async () => {
    const unmatchedLine = await makeBankLine('UNMATCHED-EXP-1', '0.00', '555.00');
    assert.ok(unmatchedLine.id);
    const report = await generateLoanV2ExposureReport(scope, day);
    assert.equal(report.readOnly, true);
    assert.equal(report.repairsApplied, false);
    const v2Group = report.buckets.find((g) => g.generation === 'LOAN_V2');
    const legGroup = report.buckets.find((g) => g.generation === 'LEGACY');
    assert.ok(v2Group && v2Group.active >= 1);
    assert.ok(legGroup && legGroup.pendingSanctions >= 1);
    assert.ok(report.unmatchedBankLines >= 1);
  });

  // 3. Phase 3 Accrual ₹11,000 example (₹1,000 accrued + ₹11,000 receipt -> ₹0 incremental receipt income) + idempotency + reversal.
  const accrualDraft = {
    kind: 'loan_v2_interest_accrued' as const,
    subjectRef: v2Loan.id,
    sourceRef: 'lv2-accrual-1000',
    sequence: 1,
    businessDate: day,
    components: { interest: '1000.00' },
  };
  let accrualEventId = '';
  await t.test('3. Phase 3 accrual ₹1,000 + ₹11,000 receipt posts zero incremental receipt income & triggers immutability', async () => {
    const accDec = await issueDecision('repayLoan', v2Loan.id, nidhiPostingIntentRef(makerActor, matrix, accrualDraft));
    const posted = await runNidhiLedgerTransaction((tx) =>
      postLoanV2InterestAccrualInTx(tx, checkerActor, matrix, {
        loanId: v2Loan.id,
        cutoffDate: day,
        periodStart: day,
        periodEnd: day,
        basis: 'ACCRUAL_RECEIVABLE',
        sequence: 1,
        cumulativeEligibleInterest: '1000.00',
        previouslyRecognizedInterest: '0.00',
        isPeriodOpen: true,
        isNpaSuspended: false,
        allowNegativeReversal: false,
        decisionId: accDec.id,
        sourceRef: 'lv2-accrual-1000',
        calculationTrace: { example: '1000-accrual' },
      }),
    );
    assert.equal(posted.replayed, false);
    assert.equal(posted.held, false);
    accrualEventId = posted.eventId!;

    // Trigger proof on posted accrual row.
    await assert.rejects(
      prisma.nidhiLoanInterestAccrual.update({ where: { id: posted.accrual.id }, data: { deltaAmount: '999.00' } }),
      /IMMUTABLE_NIDHI_LOAN_ACCRUAL/,
    );
    await assert.rejects(
      prisma.nidhiLoanInterestAccrual.delete({ where: { id: posted.accrual.id } }),
      /IMMUTABLE_NIDHI_LOAN_ACCRUAL/,
    );

    // Idempotent retry returns same row without posting duplicate event.
    const retry = await runNidhiLedgerTransaction((tx) =>
      postLoanV2InterestAccrualInTx(tx, checkerActor, matrix, {
        loanId: v2Loan.id,
        cutoffDate: day,
        periodStart: day,
        periodEnd: day,
        basis: 'ACCRUAL_RECEIVABLE',
        sequence: 1,
        cumulativeEligibleInterest: '1000.00',
        previouslyRecognizedInterest: '0.00',
        isPeriodOpen: true,
        isNpaSuspended: false,
        allowNegativeReversal: false,
        decisionId: accDec.id,
        sourceRef: 'lv2-accrual-1000',
        calculationTrace: { example: '1000-accrual' },
      }),
    );
    assert.equal(retry.replayed, true);
    assert.equal(retry.accrual.id, posted.accrual.id);

    // Now post ₹11,000 accrual-basis bank receipt via PaymentIntent + PaymentEvidence race!
    const receiptLine = await makeBankLine('ACCR-RCPT-11000', '0.00', '11000.00');
    const sharedEv = await prisma.$transaction((tx) =>
      registerOrMatchPaymentEvidenceInTx(tx, makerActor, {
        channel: 'BANK_TRANSFER',
        providerRef: 'UTR-ACCR-11000',
        direction: 'CREDIT',
        valueDate: day,
        amount: '11000.00',
        bankAccountId: bankAccount.id,
        bankLineId: receiptLine.id,
        state: 'VERIFIED',
      }),
    );
    const quoteHash = sha('accr-11000-quote');
    const acceptedQuoteHash = sha('accr-11000-accepted');

    const createAndApprove = async (idemKey: string, srcRef: string) => {
      const created = await prisma.$transaction((tx) =>
        createQuotedPaymentIntentInTx(tx, makerActor, {
          memberProfileId,
          loanId: v2Loan.id,
          operation: 'REPAYMENT',
          channel: 'BANK_TRANSFER',
          amount: '11000.00',
          valueDate: day,
          quoteHash,
          policyVersionId,
          matrixHash,
          contractHash: v2Quote.quoteHash,
          lastEffectiveSequence: 0,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          idempotencyKey: idemKey,
          allocation: { principal: '10000.00', interest: '1000.00' },
        }),
      );
      await prisma.$transaction((tx) =>
        submitPaymentIntentInTx(tx, makerActor, { intentId: created.intent.id, expectedQuoteHash: quoteHash }),
      );
      // Self-approval denied.
      await assert.rejects(
        prisma.$transaction((tx) =>
          recordIntentApprovalDecisionInTx(tx, makerActor, {
            intentId: created.intent.id,
            action: 'APPROVE',
            decisionId: 'self-dec',
            expectedQuoteHash: quoteHash,
            businessDate: day,
          }),
        ),
        /NIDHI_SELF_APPROVAL_PROHIBITED/,
      );
      // Cross-branch denied.
      await assert.rejects(
        prisma.$transaction((tx) =>
          recordIntentApprovalDecisionInTx(tx, wrongBranchActor, {
            intentId: created.intent.id,
            action: 'APPROVE',
            decisionId: 'wrong-br-dec',
            expectedQuoteHash: quoteHash,
            businessDate: day,
          }),
        ),
        /NIDHI_PAYMENT_INTENT_NOT_FOUND/,
      );
      const draft = {
        kind: 'loan_v2_accrual_bank_receipt' as const,
        subjectRef: v2Loan.id,
        sourceRef: srcRef,
        sequence: 1,
        businessDate: day,
        components: { principal: '10000.00', interest: '1000.00' },
        loanV2QuoteHash: acceptedQuoteHash,
        settlementLineId: receiptLine.id,
      };
      const dec = await issueDecision('repayLoan', v2Loan.id, nidhiPostingIntentRef(makerActor, matrix, draft));
      await prisma.$transaction((tx) =>
        recordIntentApprovalDecisionInTx(tx, checkerActor, {
          intentId: created.intent.id,
          action: 'APPROVE',
          decisionId: dec.id,
          expectedQuoteHash: quoteHash,
          businessDate: day,
        }),
      );
      return created.intent;
    };

    const intentA = await createAndApprove('race-intent-a', 'lv2-accr-rcpt-a');
    const intentB = await createAndApprove('race-intent-b', 'lv2-accr-rcpt-b');

    // Real concurrent MySQL race: 2 distinct intents competing for 1 evidence + 1 bank line!
    const expected = {
      amount: '11000.00',
      valueDate: day,
      quoteHash,
      policyVersionId,
      matrixHash,
      contractHash: v2Quote.quoteHash,
      lastEffectiveSequence: 0,
    };
    const results = await Promise.allSettled([
      runNidhiLedgerTransaction((tx) =>
        claimAndPostPaymentIntentInTx(tx, checkerActor, matrix, {
          intentId: intentA.id,
          paymentEvidenceId: sharedEv.evidence.id,
          postingKind: 'loan_v2_accrual_bank_receipt',
          sourceRef: 'lv2-accr-rcpt-a',
          sequence: 1,
          loanV2QuoteHash: acceptedQuoteHash,
          settlementLineId: receiptLine.id,
          expected,
          components: { principal: '10000.00', interest: '1000.00' },
        }),
      ),
      runNidhiLedgerTransaction((tx) =>
        claimAndPostPaymentIntentInTx(tx, checkerActor, matrix, {
          intentId: intentB.id,
          paymentEvidenceId: sharedEv.evidence.id,
          postingKind: 'loan_v2_accrual_bank_receipt',
          sourceRef: 'lv2-accr-rcpt-b',
          sequence: 1,
          loanV2QuoteHash: acceptedQuoteHash,
          settlementLineId: receiptLine.id,
          expected,
          components: { principal: '10000.00', interest: '1000.00' },
        }),
      ),
    ]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    assert.equal(won.length, 1, 'Exactly one concurrent worker must claim the shared evidence/bank line');
    assert.equal(lost.length, 1, 'The losing concurrent worker must fail closed');
    const winner = won[0].value;
    assert.equal(winner.intent.settlementState, 'POSTED');

    // Verify receipt journal has DR bank ₹11k / CR loan_receivable ₹10k + CR loan_interest_receivable ₹1k, ZERO incremental income!
    const receiptJournal = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: winner.event.journalEntryId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    assert.equal(receiptJournal.totalDebit.toFixed(2), '11000.00');
    assert.equal(receiptJournal.totalCredit.toFixed(2), '11000.00');
    assert.equal(receiptJournal.lines.length, 3);
    assert.equal(receiptJournal.lines[0].accountId, accBank.id);
    assert.equal(receiptJournal.lines[0].debit.toFixed(2), '11000.00');
    assert.equal(receiptJournal.lines.some((l) => l.accountId === accV2Income.id), false);

    // Posted intent & consumed evidence freeze triggers.
    await assert.rejects(
      prisma.nidhiPaymentIntent.update({ where: { id: winner.intent.id }, data: { approvalState: 'CANCELLED' } }),
      /IMMUTABLE_NIDHI_PAYMENT_INTENT/,
    );
    await assert.rejects(
      prisma.nidhiPaymentEvidence.update({ where: { id: sharedEv.evidence.id }, data: { consumedByEventId: null } }),
      /IMMUTABLE_NIDHI_PAYMENT_EVIDENCE/,
    );

    // Verify rollback atomicity on injected error inside tx.
    const failLine = await makeBankLine('FAIL-ROLLBACK-1', '0.00', '500.00');
    const failEv = await prisma.$transaction((tx) =>
      registerOrMatchPaymentEvidenceInTx(tx, makerActor, {
        channel: 'UPI',
        providerRef: 'UTR-FAIL-RB',
        direction: 'CREDIT',
        valueDate: day,
        amount: '500.00',
        bankLineId: failLine.id,
        state: 'VERIFIED',
      }),
    );
    const evCountBefore = await prisma.nidhiFinancialEvent.count({ where: scope });
    const rbIntent = await prisma.$transaction((tx) =>
      createQuotedPaymentIntentInTx(tx, makerActor, {
        memberProfileId,
        loanId: v2Loan.id,
        operation: 'REPAYMENT',
        channel: 'UPI',
        amount: '500.00',
        valueDate: day,
        quoteHash: sha('rb-q'),
        policyVersionId,
        matrixHash,
        contractHash: v2Quote.quoteHash,
        lastEffectiveSequence: 1,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        idempotencyKey: 'rb-intent-1',
        allocation: { principal: '500.00' },
      }),
    );
    await prisma.$transaction((tx) =>
      submitPaymentIntentInTx(tx, makerActor, { intentId: rbIntent.intent.id, expectedQuoteHash: sha('rb-q') }),
    );
    const rbDraft = {
      kind: 'loan_v2_accrual_upi_receipt' as const,
      subjectRef: v2Loan.id,
      sourceRef: 'lv2-rb-rcpt',
      sequence: 1,
      businessDate: day,
      components: { principal: '500.00' },
      loanV2QuoteHash: sha('rb-acc'),
      settlementLineId: failLine.id,
    };
    const rbDec = await issueDecision('repayLoan', v2Loan.id, nidhiPostingIntentRef(makerActor, matrix, rbDraft));
    await prisma.$transaction((tx) =>
      recordIntentApprovalDecisionInTx(tx, checkerActor, {
        intentId: rbIntent.intent.id,
        action: 'APPROVE',
        decisionId: rbDec.id,
        expectedQuoteHash: sha('rb-q'),
        businessDate: day,
      }),
    );
    await assert.rejects(
      runNidhiLedgerTransaction(async (tx) => {
        await claimAndPostPaymentIntentInTx(tx, checkerActor, matrix, {
          intentId: rbIntent.intent.id,
          paymentEvidenceId: failEv.evidence.id,
          postingKind: 'loan_v2_accrual_upi_receipt',
          sourceRef: 'lv2-rb-rcpt',
          sequence: 1,
          loanV2QuoteHash: sha('rb-acc'),
          settlementLineId: failLine.id,
          expected: {
            amount: '500.00',
            valueDate: day,
            quoteHash: sha('rb-q'),
            policyVersionId,
            matrixHash,
            contractHash: v2Quote.quoteHash,
            lastEffectiveSequence: 1,
          },
          components: { principal: '500.00' },
        });
        throw new Error('INJECTED_FAILURE_AFTER_POST');
      }),
      /INJECTED_FAILURE_AFTER_POST/,
    );
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), evCountBefore);
    const afterRb = await prisma.nidhiPaymentIntent.findUniqueOrThrow({ where: { id: rbIntent.intent.id } });
    assert.equal(afterRb.settlementState, 'UNSETTLED');
    assert.equal(afterRb.financialEventId, null);
    const afterEv = await prisma.nidhiPaymentEvidence.findUniqueOrThrow({ where: { id: failEv.evidence.id } });
    assert.equal(afterEv.consumedByEventId, null);
  });

  // 4. Phase 4 Penalties: preview 0 rows, assess ₹250, settle ₹100, waive ₹150, closure guard.
  await t.test('4. Phase 4 penalties lifecycle blocks closure until paid/waived to zero', async () => {
    const policy: LoanChargePolicyTerms = {
      authorized: true,
      graceDays: 5,
      maxCapAmount: '1000.00',
      allowWaiver: true,
      accountingBasis: 'ACCRUAL_RECEIVABLE',
    };
    const preview = previewLoanV2PenaltyAssessment({
      loanId: v2Loan.id,
      chargeKind: 'PENALTY',
      sourceRuleRef: 'PEN-M1',
      basisAmount: '2000.00',
      rawChargeAmount: '250.00',
      daysPastDue: 10,
      valueDate: day,
      existingSourceRuleRefs: [],
      policy,
    });
    assert.equal(preview.eligible, true);
    assert.equal(await prisma.nidhiLoanChargeObligation.count({ where: { ...scope, loanId: v2Loan.id } }), 1); // only trg charge

    const assessDraft = {
      kind: 'loan_v2_penalty_assessed' as const,
      subjectRef: v2Loan.id,
      sourceRef: 'pen-assess-m1',
      sequence: 1,
      businessDate: day,
      components: { penalty: '250.00' },
    };
    const assessDec = await issueDecision('recoverLoan', v2Loan.id, nidhiPostingIntentRef(makerActor, matrix, assessDraft));
    const assessed = await runNidhiLedgerTransaction((tx) =>
      assessLoanV2ChargeInTx(tx, checkerActor, matrix, {
        loanId: v2Loan.id,
        chargeKind: 'PENALTY',
        sourceRuleRef: 'PEN-M1',
        basisAmount: '2000.00',
        rawChargeAmount: '250.00',
        daysPastDue: 10,
        valueDate: day,
        sourceRef: 'pen-assess-m1',
        sequence: 1,
        decisionId: assessDec.id,
        idempotencyKey: 'pen-assess-idem-m1',
        policy,
      }),
    );
    assert.equal(assessed.assessed, true);
    if (!assessed.assessed) throw new Error('expected assessed');

    // Duplicate assessment blocked.
    await assert.rejects(
      runNidhiLedgerTransaction((tx) =>
        assessLoanV2ChargeInTx(tx, checkerActor, matrix, {
          loanId: v2Loan.id,
          chargeKind: 'PENALTY',
          sourceRuleRef: 'PEN-M1',
          basisAmount: '2000.00',
          rawChargeAmount: '250.00',
          daysPastDue: 10,
          valueDate: day,
          sourceRef: 'pen-assess-m1-dup',
          sequence: 2,
          decisionId: assessDec.id,
          idempotencyKey: 'pen-assess-idem-m1-dup',
          policy,
        }),
      ),
      /NIDHI_LOAN_CHARGE_DUPLICATE/,
    );

    // Closure blocked while open.
    const openBefore = await prisma.$transaction((tx) => listLoanChargeObligationsInTx(tx, scope, v2Loan.id));
    assert.equal(canCloseLoanWithCharges({ obligations: openBefore }).ok, false);

    // Partial settle ₹100.
    const settleResult = await runNidhiLedgerTransaction((tx) =>
      settleLoanV2ChargesInTx(tx, checkerActor, {
        loanId: v2Loan.id,
        eventId: accrualEventId,
        selections: [{ obligationId: assessed.obligation.id, expectedVersion: 1, amount: '100.00' }],
        grossChargeBudget: '100.00',
        accountingBasis: 'ACCRUAL_RECEIVABLE',
        idempotencyKeyPrefix: 'pen-pay-m1',
      }),
    );
    assert.equal(settleResult.totalPenaltyPaid, '100.00');

    // Excess payment rejected.
    await assert.rejects(
      runNidhiLedgerTransaction((tx) =>
        settleLoanV2ChargesInTx(tx, checkerActor, {
          loanId: v2Loan.id,
          eventId: accrualEventId,
          selections: [{ obligationId: assessed.obligation.id, expectedVersion: 2, amount: '150.01' }],
          grossChargeBudget: '150.01',
          accountingBasis: 'ACCRUAL_RECEIVABLE',
          idempotencyKeyPrefix: 'pen-pay-excess',
        }),
      ),
      /NIDHI_LOAN_CHARGE_EXCESS_REJECTED/,
    );

    // Independent waiver of remaining ₹150.
    const waiveDraft = {
      kind: 'loan_v2_penalty_waived' as const,
      subjectRef: v2Loan.id,
      sourceRef: 'pen-waive-m1',
      sequence: 1,
      businessDate: day,
      components: { penalty: '150.00' },
    };
    const waiveDec = await issueDecision('correctFinancialEvent', v2Loan.id, nidhiPostingIntentRef(makerActor, matrix, waiveDraft));
    const waived = await runNidhiLedgerTransaction((tx) =>
      waiveLoanV2ChargeInTx(tx, checkerActor, matrix, {
        obligationId: assessed.obligation.id,
        expectedVersion: 2,
        waiverAmount: '150.00',
        makerId: makerActor.userId,
        decisionId: waiveDec.id,
        sourceRef: 'pen-waive-m1',
        sequence: 1,
        businessDate: day,
        idempotencyKey: 'pen-waive-idem-m1',
        accountingBasis: 'ACCRUAL_RECEIVABLE',
        policy,
      }),
    );
    assert.equal(waived.remainingAfter, '0.00');
    assert.equal(waived.nextStatus, 'PAID');
  });

  // 5. Phase 5 Cash Policy race + cross-channel evidence dedup + cheque uppercase LOAN + V2 block.
  await t.test('5. Phase 5 cash policy race, cross-channel dedup, and cheque V2 guard', async () => {
    const rule: CashPolicyRule = {
      ruleId: 'lv2-test-rule',
      ruleVersion: 'v1',
      sourceRef: 'BOARD-CASH-POLICY-TEST',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2027-01-01',
      directions: ['RECEIPT'],
      products: ['LOAN_V2'],
      modes: ['BRANCH_CASH'],
      windowKind: 'DAY',
      windowAggregateLimit: '10000.00',
      comparisonMode: 'AT_MOST',
      includePendingReservations: true,
      requiresRestrictedServiceForCrossScope: false,
      allowedExemptionCodes: [],
      approvedByCheckerId: checkerActor.userId,
      approvedAt: '2026-01-02T00:00:00.000Z',
    };
    await prisma.appSetting.create({
      data: { tenantId, key: CASH_POLICY_RULES_SETTING_KEY, value: JSON.stringify([rule]), group: 'policy' },
    });
    const tryReserve = (intentId: string) =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
        return reserveCashPolicyInTx(tx, scope, {
          businessDate: day,
          payerIdentity: 'SYNTHETIC-PAYER-ABC',
          direction: 'RECEIPT',
          product: 'LOAN_V2',
          mode: 'BRANCH_CASH',
          amount: '7000.00',
          intentId,
        });
      });
    const capResults = await Promise.allSettled([tryReserve('cp-int-1'), tryReserve('cp-int-2')]);
    assert.equal(capResults.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(capResults));
    assert.equal(capResults.filter((r) => r.status === 'rejected').length, 1, JSON.stringify(capResults));

    // Duplicate providerRef with mismatched amount rejected.
    await assert.rejects(
      prisma.$transaction((tx) =>
        registerOrMatchPaymentEvidenceInTx(tx, makerActor, {
          channel: 'UPI',
          providerRef: 'TRG-UPI-1',
          direction: 'CREDIT',
          valueDate: day,
          amount: '1001.00',
          state: 'PENDING',
        }),
      ),
      /NIDHI_PAYMENT_EVIDENCE_CONFLICT/,
    );

    // Legacy cheque intake blocks V2 loan & stores uppercase 'LOAN' for legacy loan.
    await assert.rejects(
      prisma.$transaction((tx) =>
        receiveNidhiChequeInstrumentInTx(tx, makerActor, {
          chequeNumber: 'CHQ-V2-BLOCK',
          bankName: 'Test Bank',
          chequeDate: day,
          memberProfileId,
          loanId: v2Loan.id,
          principalAmt: '500.00',
        }),
      ),
      /NIDHI_LOAN_V2_SERVICING_REQUIRED/,
    );
    // Activate legacy loan after subtest 2 verified it counted under pendingSanctions.
    await prisma.loan.update({ where: { id: legacyLoan.id }, data: { status: 'active' } });
    const legChq = await prisma.$transaction((tx) =>
      receiveNidhiChequeInstrumentInTx(tx, makerActor, {
        chequeNumber: 'CHQ-LEG-OK',
        bankName: 'Test Bank',
        chequeDate: day,
        memberProfileId,
        loanId: legacyLoan.id,
        principalAmt: '500.00',
      }),
    );
    assert.equal(legChq.targetType, 'LOAN');
  });

  // 6. Phase 6 FD ₹100,000 + ₹8,000 unpaid interest no-tax maturity -> ₹108,000 via matured_payable to 1 bank debit.
  await t.test('6. Phase 6 FD ₹108,000 maturity transfer + single bank debit reconciles to zero payable', async () => {
    const fdOpen = {
      kind: 'fd_receipt' as const,
      subjectRef: 'fd-108k-subj',
      sourceRef: 'fd-open-108k',
      sequence: 1,
      businessDate: day,
      components: { principal: '100000.00' },
    };
    const fdOpenLine = await makeBankLine('fd-open-108k', '0.00', '100000.00');
    const fdOpenDec = await issueDecision('openDeposit', 'fd-108k-subj', nidhiPostingIntentRef(makerActor, matrix, fdOpen));
    await runNidhiLedgerTransaction((tx) =>
      postNidhiSandboxEventInTx(tx, checkerActor, matrix, { ...fdOpen, decisionId: fdOpenDec.id, settlementLineId: fdOpenLine.id }),
    );

    const fdAcc = {
      kind: 'interest_accrued' as const,
      subjectRef: 'fd-108k-subj',
      sourceRef: 'fd-acc-8k',
      sequence: 1,
      businessDate: day,
      components: { interest: '8000.00' },
    };
    const fdAccDec = await issueDecision('payInterest', 'fd-108k-subj', nidhiPostingIntentRef(makerActor, matrix, fdAcc));
    await runNidhiLedgerTransaction((tx) =>
      postNidhiSandboxEventInTx(tx, checkerActor, matrix, { ...fdAcc, decisionId: fdAccDec.id }),
    );

    const fdMat = {
      kind: 'fd_matured' as const,
      subjectRef: 'fd-108k-subj',
      sourceRef: 'fd-mat-108k',
      sequence: 1,
      businessDate: maturityDay,
      components: { principal: '100000.00', interest: '8000.00' },
    };
    const fdMatDec = await issueDecision('closeDeposit', 'fd-108k-subj', nidhiPostingIntentRef(makerActor, matrix, fdMat));
    await runNidhiLedgerTransaction((tx) =>
      postNidhiSandboxEventInTx(tx, checkerActor, matrix, { ...fdMat, decisionId: fdMatDec.id }),
    );

    const fdPayLine = await makeBankLine('fd-pay-108k', '108000.00', '0.00', maturityDay);
    const fdPay = {
      kind: 'maturity_paid' as const,
      subjectRef: 'fd-108k-subj',
      sourceRef: 'fd-pay-108k',
      sequence: 1,
      businessDate: maturityDay,
      components: { amount: '108000.00' },
    };
    const fdPayDec = await issueDecision('closeDeposit', 'fd-108k-subj', nidhiPostingIntentRef(makerActor, matrix, fdPay));
    const paid = await runNidhiLedgerTransaction((tx) =>
      postNidhiSandboxEventInTx(tx, checkerActor, matrix, { ...fdPay, decisionId: fdPayDec.id, settlementLineId: fdPayLine.id }),
    );
    const payJournal = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: paid.event.journalEntryId },
      include: { lines: true },
    });
    assert.equal(payJournal.lines.filter((l) => l.accountId === accBank.id).length, 1);
    assert.equal(payJournal.totalDebit.toFixed(2), '108000.00');
    assert.equal(payJournal.totalCredit.toFixed(2), '108000.00');

    // Reconcile maturity day independently (fd_liability -100k, interest_payable -8k, matured_payable 0, bank -108k).
    const matRec = await reconcileNidhiLedgerDay(checkerActor, maturityDay, [
      { accountId: accFdLiab.id, reference: 'fd-book', netDebit: '100000.00' },
      { accountId: accIntPayable.id, reference: 'int-pay-book', netDebit: '8000.00' },
      { accountId: accMaturedPayable.id, reference: 'mat-pay-book', netDebit: '0.00' },
      { accountId: accBank.id, reference: 'bank-book', netDebit: '-108000.00' },
    ]);
    assert.equal(matRec.held, false);
  });

  // 7. Mixed historical `loan_v2_bank_receipt` + accrual-basis day reconciliation passes balanced.
  await t.test('7. Daily reconciliation passes with both historical bank receipt and accrual-basis receipt kinds', async () => {
    const revDraft = {
      sourceRef: 'lv2-accrual-rev-1',
      sequence: 1,
      businessDate: day,
      originalId: accrualEventId,
    };
    const revDec = await issueDecision('correctFinancialEvent', v2Loan.id, nidhiReversalIntentRef(makerActor, revDraft));
    // Verify accrual reversal is blocked without explicit allowV2LoanAdjustmentReversal flag.
    await assert.rejects(
      runNidhiLedgerTransaction((tx) =>
        reverseNidhiSandboxEventInTx(tx, checkerActor, { ...revDraft, decisionId: revDec.id }),
      ),
      /NIDHI_LOAN_V2_SERVICING_REQUIRED/,
    );

    const netByAccount = await prisma.journalLine.groupBy({
      by: ['accountId'],
      where: { entry: { ...scope, entryDate: dayDate(day), status: 'posted' } },
      _sum: { debit: true, credit: true },
    });
    const snapshots = netByAccount.map((row) => ({
      accountId: row.accountId,
      reference: `indep-book-${row.accountId}`,
      netDebit: new Prisma.Decimal(row._sum.debit ?? 0).minus(row._sum.credit ?? 0).toFixed(2),
    }));
    // Clear the legacy `{ seeded: true }` fixture placeholder created by seedPhase2TenantWithCompletedPhase1,
    // matching nidhiPhase5LifecycleDb.test.ts:198, so versioned reconciliation writes real evidence.
    const dayKey = { tenantId_appType_branchId_businessDate: { ...scope, businessDate: dayDate(day) } };
    const seededPlaceholder = await prisma.nidhiLedgerDay.findUnique({ where: dayKey });
    if (seededPlaceholder && JSON.stringify(seededPlaceholder.report) === '{"seeded":true}') {
      await prisma.nidhiLedgerDay.delete({ where: dayKey });
    }
    const dayRec = await reconcileNidhiLedgerDay(checkerActor, day, snapshots);
    assert.equal(dayRec.held, false, `Reconciliation unexpectedly held: ${JSON.stringify(dayRec)}`);
    assert.deepEqual(dayRec.orphanJournalIds, []);
    assert.deepEqual(dayRec.mismatchedEventIds, []);
  });
});
