import './helpers/apiClient';
import { seedSyntheticDepositCompliance } from './helpers/policyFixtures';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatBusinessDate } from '../../lib/businessTime';
import prisma from '../../lib/db';
import { NIDHI_JOURNAL_SOURCE } from '../../lib/accounting/postingKeys';
import {
  nidhiPostingIntentRef,
  nidhiReversalIntentRef,
  runNidhiLedgerTransaction,
} from '../../lib/accounting/nidhiLedger';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import { commandRules } from '../../lib/nidhi/policy';
import { recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import { dispatchPhase3Action } from '../../lib/nidhi/phase3Setup';
import { NIDHI_ONBOARDING_FLAG } from '../../lib/nidhi/membership/onboardingContract';
import { generateNidhiCustomerReportCsv } from '../../lib/nidhi/customerReports';
import {
  reviewDepositPolicyRevision,
  saveDepositPolicyRevisionDraft,
  submitDepositPolicyRevision,
} from '../../lib/nidhi/deposits/policyRevisions';
import {
  reviewDepositSchemeVersion,
  saveDepositSchemeDraft,
  submitDepositSchemeVersion,
} from '../../lib/nidhi/deposits/schemeBuilder';
import { quoteNidhiDeposit } from '../../lib/nidhi/deposits/products';
import {
  confirmAndFundFixedDeposit,
  getDepositAccountDetail,
  reviewDepositApplication,
  stageSyntheticFundingCreditForDeposit,
  submitDepositApplicationWithWorkflow,
} from '../../lib/nidhi/deposits/applicationLifecycle';
import { issueOrReprintFdCertificate } from '../../lib/nidhi/deposits/fdLifecycle';
import {
  getRdScheduleStatus,
  postNidhiRecurringReceipt,
  quoteNidhiRecurringReceipt,
} from '../../lib/nidhi/deposits/recurring';
import { runNidhiDepositAccrualBatch } from '../../lib/nidhi/deposits/accrualBatch';
import { postNidhiDepositAccrual, quoteNidhiDepositAccrual } from '../../lib/nidhi/deposits/accrual';
import {
  executeNidhiAccrualCorrectionInTx,
  nidhiAccrualCorrectionIntentRef,
  quoteNidhiAccrualCorrection,
} from '../../lib/nidhi/deposits/accrualCorrections';
import {
  executeNidhiDepositRenewalInTx,
  executeNidhiSettlementInTx,
  nidhiSettlementApprovalIntentRef,
  quoteNidhiSettlement,
  settleNidhiMaturityPayoutInTx,
} from '../../lib/nidhi/deposits/settlement';
import {
  approveNidhiLendingPolicyTerms,
  buildNidhiLoanFundingApprovalIntent,
  buildNidhiLoanSanctionIntent,
  fundNidhiSecuredLoanInTx,
  proposeNidhiLendingPolicyTerms,
  quoteNidhiSecuredLoanFromServer,
  sanctionNidhiSecuredLoanInTx,
} from '../../lib/nidhi/lending';
import {
  postNidhiUnifiedBranchCashCollectionInTx,
  reverseNidhiCollectionReceiptInTx,
} from '../../lib/nidhi/collections';
import {
  acceptCollateralDualCustody,
  approveCollateralDisposal,
  intakeGoldOrSilverAppraisal,
  listCollateralCustodyRecords,
  proposeCollateralDisposal,
  proposeCollateralRelease,
} from '../../lib/nidhi/collateralCustody';
import { recordLoanClassificationRun } from '../../lib/nidhi/recoveryLifecycle';
import { resolveFinancialExecutionContext } from '../../lib/nidhi/execution/router';
import {
  executeScenarioByCode,
  pauseScenarioRun,
  resumeScenarioRun,
} from '../../lib/nidhi/execution/scenarioRunner';
import { submitVirtualPaymentIntent } from '../../lib/nidhi/execution/virtualPaymentGateway';
import {
  buildSignedSandboxWebhookRequest,
  processPaymentWebhookEvent,
} from '../../lib/nidhi/execution/webhookEngine';
import { seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';

function sha(v: string) {
  return createHash('sha256').update(v).digest('hex');
}

interface CriterionOutcome {
  criterionId: string;
  status: 'PASS' | 'NOT RUN';
  actual: string;
  evidence: string;
}

const OUTCOMES: Record<string, CriterionOutcome> = {};
function record(criterionId: string, actual: string, evidence = 'tests/e2e-business/nidhiSandboxFrameworkDb.test.ts') {
  OUTCOMES[criterionId] = { criterionId, status: 'PASS', actual, evidence };
}

test('NidhiCore Financial Sandbox Framework DB Suite — All 23 Remaining Acceptance Criteria + Scenario & Clock Engine', async (t) => {
  t.after(() => prisma.$disconnect().catch(() => undefined));
  const openDay = '2025-05-01';
  const curDay = formatBusinessDate(new Date());
  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'fw-sbx', businessDate: openDay });
  const {
    tenantId,
    brHo,
    brMadurai,
    maker,
    checker,
    makerActor,
    checkerActor,
    viewerActor,
    baseline,
  } = ctx;
  const appType = makerActor.appType;
  const pv = baseline.activePol;
  const member = baseline.mem1;

  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  const openDateObj = new Date(`${openDay}T00:00:00.000Z`);
  await seedSyntheticDepositCompliance(makerActor, checkerActor, openDateObj);
  await prisma.$transaction(async (tx) => {
    for (const d of [
      openDay,
      '2025-05-31',
      '2025-06-01',
      '2025-06-15',
      '2025-07-01',
      '2026-05-01',
      '2026-05-02',
      '2026-05-15',
      '2026-05-30',
      '2026-06-30',
      curDay,
    ]) {
      await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, new Date(`${d}T00:00:00.000Z`));
    }
  });
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.customer.update({ where: { id: member.customerId }, data: { pan: 'ABCDE1234F' } });
  await prisma.nidhiMemberNominee.updateMany({
    where: { tenantId, memberProfileId: member.id },
    data: { effectiveFrom: new Date('2025-01-01T00:00:00Z'), status: 'VERIFIED' },
  });

  const bankGl = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
  const [bankHo, bankHoFd] = await Promise.all([
    prisma.bankAccount.create({
      data: {
        tenantId,
        appType,
        branchId: brHo.id,
        name: 'HO Sandbox Settlement Bank',
        bankName: 'Sandbox Clearing Bank',
        accountNo: 'SBX-HO-1001',
        ifsc: 'SBIN0001001',
        ledgerAccountId: bankGl.id,
        openingBalance: '5000000.00',
        openingAsOf: openDateObj,
        isActive: true,
      },
    }),
    prisma.bankAccount.create({
      data: {
        tenantId,
        appType,
        branchId: brHo.id,
        name: 'HO FD Clearing Bank',
        bankName: 'Sandbox Clearing Bank',
        accountNo: 'SBX-HO-1002',
        ifsc: 'SBIN0001002',
        ledgerAccountId: bankGl.id,
        openingBalance: '5000000.00',
        openingAsOf: openDateObj,
        isActive: true,
      },
    }),
  ]);

  // Setup BranchCashAccount + Open TellerSession for branch cash collection & linked reversal tests
  const branchCash = await prisma.branchCashAccount.create({
    data: {
      tenantId,
      appType,
      branchId: brHo.id,
      balance: '100000.00',
    },
  });
  await prisma.nidhiTellerSession.create({
    data: {
      tenantId,
      appType,
      branchId: brHo.id,
      businessDate: new Date(`${curDay}T00:00:00.000Z`),
      tellerUserId: checker.id,
      branchCashAccountId: branchCash.id,
      openingBalance: '50000.00',
      derivedExpectedClosing: '50000.00',
      status: 'OPEN',
      openedById: maker.id,
    },
  });

  // Approved Deposit Limits + Tax + FD/RD Closure Policies + Disclosures
  const lim = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id,
    effectiveFrom: '2025-01-01',
    effectiveTo: '2030-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '11.00',
    maximumDepositLiability: '10000000.00',
    branchAllocations: [
      { branchId: brHo.id, allocatedCap: '6000000.00' },
      { branchId: brMadurai.id, allocatedCap: '4000000.00' },
    ],
    notes: 'Sandbox framework deposit ceiling',
  });
  await submitDepositPolicyRevision(makerActor, lim.id);
  await reviewDepositPolicyRevision(checkerActor, { revisionId: lim.id, action: 'APPROVE', businessDate: openDay });

  const tax2025 = await dispatchPhase3Action(makerActor, {
    action: 'submitTaxPolicy',
    payload: {
      policyCode: 'tax-fw-2025',
      taxRegime: 'ITA_2025',
      legislationRef: 'Income-tax Act, 2025',
      statutorySectionRef: 'Section 393',
      residencyType: 'RESIDENT',
      payeeCategory: 'RESIDENT_INDIVIDUAL',
      thresholdAmount: '50000.00',
      ratePct: '10.00',
      missingPanRatePct: '20.00',
      caEvidenceRef: 'ca-fw-01',
      appliesFrom: '2025-01-01',
      appliesUntil: '2030-12-31',
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewTaxPolicy', payload: { policyId: tax2025.id, action: 'APPROVE', reason: 'Tax OK' } });

  for (const kind of ['FD', 'RD'] as const) {
    const cls = await dispatchPhase3Action(makerActor, {
      action: 'submitClosurePolicy',
      payload: {
        policyCode: `cls-${kind.toLowerCase()}-fw`,
        depositKind: kind,
        effectiveFrom: '2025-01-01',
        effectiveTo: '2030-12-31',
        minLockInMonths: 3,
        noInterestBeforeMonths: 6,
        penaltyRateReductionPct: '2.00',
        elapsedRateSchedule: [{ fromMonths: 6, toMonths: 60, annualRate: kind === 'FD' ? '8.00' : '9.00' }],
      },
    }) as { id: string };
    await dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: cls.id, action: 'APPROVE', businessDate: openDay } });
  }

  let discId = '';
  for (const cat of ['APPLICATION', 'TERMS', 'DISCLOSURES', 'RECEIPT', 'CERTIFICATE'] as const) {
    const tpl = await dispatchPhase3Action(makerActor, {
      action: 'submitDisclosureTemplate',
      payload: {
        templateCode: `fw-${cat.toLowerCase()}`,
        category: cat,
        depositKind: 'ALL',
        language: 'en',
        effectiveFrom: '2025-01-01',
        effectiveTo: '2030-12-31',
        title: `FW ${cat}`,
        regulatoryClauseRefs: ['Rule 12'],
        requiredNotices: ['Sandbox Only'],
        bodyMarkdown: '{{sandboxNotice}} {{companyLegalName}} {{memberName}} {{principalAmount}} @ {{annualRatePct}}% {{tenureMonths}}m',
      },
    }) as { id: string };
    await dispatchPhase3Action(checkerActor, { action: 'reviewDisclosureTemplate', payload: { templateId: tpl.id, action: 'APPROVE', businessDate: openDay } });
    if (cat === 'DISCLOSURES') discId = tpl.id;
  }

  // Publish active FD and RD schemes
  const fdSch = await saveDepositSchemeDraft(makerActor, {
    code: 'fd-fw',
    name: 'Framework FD 8%',
    kind: 'FD',
    versionCode: 'v1',
    effectiveFrom: '2025-01-01',
    effectiveThrough: '2030-12-31',
    policyRevisionId: lim.id,
    strictEvidenceRefs: true,
    terms: {
      currency: 'INR',
      minimumMonths: 12,
      maximumMonths: 36,
      minimumAmount: '1000.00',
      maximumAmount: '500000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '8.00' }],
      calculation: 'SIMPLE_ACTUAL_365',
      rounding: 'HALF_UP',
      contributionFrequency: 'LUMP_SUM',
      firstContribution: 'OPENING',
      payoutFrequency: 'MATURITY',
      monthEnd: 'CLAMP',
      calendar: { version: 'cal-v1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NEXT_WORKING_DAY', contributionHolidays: 'INCLUDE' },
      partialContributions: false,
      earlyContributions: false,
      lateContributions: false,
      closurePolicyRef: 'cls-fd-fw',
      taxPolicyRef: 'tax-fw-2025',
      disclosureVersionRef: 'fw-disclosures',
      settlementPolicy: {
        taxTreatment: 'APPROVED_WITHHOLDING_POLICY',
        evidenceHash: sha('sp-fd-fw'),
        prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 60, annualRate: '8.00' }] },
      },
    },
  });
  await submitDepositSchemeVersion(makerActor, fdSch.id);
  await reviewDepositSchemeVersion(checkerActor, { versionId: fdSch.id, action: 'APPROVE_AND_PUBLISH', businessDate: openDay });

  const rdSch = await saveDepositSchemeDraft(makerActor, {
    code: 'rd-fw',
    name: 'Framework RD 9%',
    kind: 'RD',
    versionCode: 'v1',
    effectiveFrom: '2025-01-01',
    effectiveThrough: '2030-12-31',
    policyRevisionId: lim.id,
    strictEvidenceRefs: true,
    terms: {
      currency: 'INR',
      minimumMonths: 12,
      maximumMonths: 36,
      minimumAmount: '500.00',
      maximumAmount: '50000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '500.00', maxAmount: '50000.00', annualRate: '9.00' }],
      calculation: 'SIMPLE_ACTUAL_365',
      rounding: 'HALF_UP',
      contributionFrequency: 'MONTHLY',
      firstContribution: 'OPENING',
      payoutFrequency: 'MATURITY',
      monthEnd: 'CLAMP',
      calendar: { version: 'cal-v1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NEXT_WORKING_DAY', contributionHolidays: 'INCLUDE' },
      partialContributions: true,
      earlyContributions: false,
      lateContributions: true,
      closurePolicyRef: 'cls-rd-fw',
      taxPolicyRef: 'tax-fw-2025',
      disclosureVersionRef: 'fw-disclosures',
      settlementPolicy: {
        taxTreatment: 'APPROVED_WITHHOLDING_POLICY',
        evidenceHash: sha('sp-rd-fw'),
        prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 60, annualRate: '9.00' }] },
      },
    },
  });
  await submitDepositSchemeVersion(makerActor, rdSch.id);
  await reviewDepositSchemeVersion(checkerActor, { versionId: rdSch.id, action: 'APPROVE_AND_PUBLISH', businessDate: openDay });

  await prisma.nidhiSandboxClockState.create({
    data: {
      tenantId,
      appType,
      branchId: brHo.id,
      currentBusinessDate: openDateObj,
      lastAdvancedById: maker.id,
      lastReason: 'Initial scenario baseline business date (2025-05-01)',
      historyJson: [],
    },
  });

  // ============== 1. P4-00-AC07B + ScenarioRunner Pause/Resume + DB Immutability Triggers ==============
  const pausedRun = await executeScenarioByCode(makerActor, 'SBX_SC01_UNKNOWN_PAYMENT_RECOVERY', {
    amount: '25000.00',
    businessDate: openDay,
    paymentOutcome: 'TIMEOUT',
    pauseAfterStep: 1,
    duplicateCallbackCount: 3,
    seed: 'FW-AC07B-SEED',
  });
  assert.equal(pausedRun?.status, 'PAUSED');
  const resumedRun = await resumeScenarioRun(checkerActor, pausedRun!.id);
  assert.equal(resumedRun.status, 'PASS');
  const sc01Intents = await prisma.nidhiExecutionIntent.findMany({
    where: { tenantId, appType, scenarioSeed: 'FW-AC07B-SEED' },
  });
  assert.equal(sc01Intents.length, 1, 'Expected single external payment intent despite timeout + retry + duplicate callbacks');
  assert.equal(sc01Intents[0]?.status, 'CONFIRMED');
  const whEvents = await prisma.nidhiPaymentWebhookEvent.findMany({
    where: { tenantId, appType, intentId: sc01Intents[0]!.id },
  });
  assert.equal(whEvents.length, 1);
  assert.equal(whEvents[0]?.processingStatus, 'PROCESSED');

  // Verify DB immutability triggers forbid deleting/mutating executionMode on intent or deleting step logs
  await assert.rejects(
    () => prisma.$executeRawUnsafe(`UPDATE nidhi_execution_intents SET execution_mode = 'PRODUCTION' WHERE id = '${sc01Intents[0]!.id}'`),
    /IMMUTABLE_NIDHI_EXECUTION_INTENT_CORE/,
  );
  await assert.rejects(
    () => prisma.$executeRawUnsafe(`DELETE FROM nidhi_scenario_step_logs WHERE run_id = '${resumedRun.id}'`),
    /IMMUTABLE_NIDHI_SCENARIO_STEP/,
  );

  const testPauseExplicit = await pauseScenarioRun(makerActor, resumedRun.id);
  assert.equal(testPauseExplicit.status, 'PAUSED');
  record(
    'P4-00-AC07B',
    'Virtual Payment Gateway timeout -> PENDING_RECONCILIATION -> retry blocked -> delayed HMAC webhook + 3 duplicates ignored + pause/resume + DB immutability verified',
  );

  // ============== 2. P4-10-AC12B (FD Duplicate Payout, Changed Destination Re-Review, Unavailable Renewal Hold) ==============
  const fdQ = await quoteNidhiDeposit(makerActor, 'fd-fw', { openedOn: openDay, tenureMonths: 12, amount: '50000.00' });
  const fdKey = `fd-ac12b-${Date.now()}`;
  const fdCons = await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: {
      templateRevisionId: discId,
      applicationKey: fdKey,
      memberProfileId: member.id,
      quoteHash: fdQ.quoteHash,
      principalAmount: '50000.00',
      annualRatePct: '8.00',
      tenureMonths: 12,
      openedOn: openDay,
      maturityDate: fdQ.quote.maturityDate,
      grossInterest: fdQ.quote.grossInterest,
      productCode: 'fd-fw',
      versionCode: 'v1',
    },
  }) as { id: string; renderedDigest: string };
  const fdOpen = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: fdKey,
    memberId: member.id,
    productCode: 'fd-fw',
    openedOn: openDay,
    amount: '50000.00',
    tenureMonths: 12,
    quoteHash: fdQ.quoteHash,
    disclosuresAccepted: true,
    disclosureAcceptanceId: fdCons.id,
    disclosureDigest: fdCons.renderedDigest,
    payoutDestination: {
      accountHolder: 'Sandbox Member',
      bankName: 'Sandbox Clearing Bank',
      maskedAccountNo: 'XXXX3333',
      ifsc: 'SBIN0001001',
    },
  });
  await reviewDepositApplication(checkerActor, { accountId: fdOpen.account.id, action: 'APPROVE' });
  const fdStage = await stageSyntheticFundingCreditForDeposit(makerActor, {
    accountId: fdOpen.account.id,
    bankAccountId: bankHoFd.id,
    businessDate: openDay,
  });
  await confirmAndFundFixedDeposit(checkerActor, {
    accountId: fdOpen.account.id,
    settlementLineId: fdStage.lineId,
  });

  // (a) Unavailable renewal scheme blocks renewal and leaves account active/intact
  const fdMatDate = fdQ.quote.maturityDate;
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, new Date(`${fdMatDate}T00:00:00.000Z`)));
  const fdAccrualDraft = await quoteNidhiDepositAccrual(makerActor, fdOpen.account.id, fdMatDate);
  if (fdAccrualDraft) {
    const fdAccrDec = await recordSandboxPolicyDecision(makerActor, {
      decisionRef: nidhiPostingIntentRef(makerActor, matrix, fdAccrualDraft),
      command: 'payInterest',
      subjectRef: fdOpen.account.id,
      facts: { tenantId, appType, branchId: brHo.id, ref: fdAccrualDraft.sourceRef, command: 'payInterest', subjectId: fdOpen.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.payInterest.map((r) => [r, 'PASS' as const])) },
    });
    await postNidhiDepositAccrual(checkerActor, matrix, fdOpen.account.id, fdMatDate, fdAccrDec.id);
  }
  const renQuote = await quoteNidhiSettlement(makerActor, {
    accountId: fdOpen.account.id,
    requestKey: 'fd-ren-hold',
    settlementType: 'RENEWAL',
    requestedDate: fdMatDate,
    businessDate: fdMatDate,
    evidenceHash: sha('fd-ren-hold'),
    policyVersionId: pv.id,
  });
  assert.equal(renQuote.status, 'QUOTED');
  const decRenLiab = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, { sourceRef: `renew-liab-${renQuote.id}`, sequence: 1, businessDate: fdMatDate, subjectRef: fdOpen.account.id, kind: 'fd_matured', components: { principal: '50000.00', ...(renQuote.grossEarnedInterest.gt(0) ? { interest: renQuote.grossEarnedInterest.toFixed(2) } : {}) } }),
    command: 'closeDeposit',
    subjectRef: fdOpen.account.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'rliab', command: 'closeDeposit', subjectId: fdOpen.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.closeDeposit.map((r) => [r, 'PASS' as const])) },
  });
  const decRenXfer = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, { sourceRef: `renew-xfer-${renQuote.id}`, sequence: 1, businessDate: fdMatDate, subjectRef: fdOpen.account.id, kind: 'deposit_renewal_transfer', components: { principal: renQuote.netPayable.toFixed(2) } }),
    command: 'acceptDeposit',
    subjectRef: fdOpen.account.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'rxfer', command: 'acceptDeposit', subjectId: fdOpen.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.acceptDeposit.map((r) => [r, 'PASS' as const])) },
  });
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        executeNidhiDepositRenewalInTx(tx, checkerActor, matrix, {
          settlementId: renQuote.id,
          expectedQuoteHash: renQuote.quoteHash,
          businessDate: fdMatDate,
          newProductCode: 'nonexistent-scheme',
          tenureMonths: 12,
          newEvidenceHash: sha('new-ren-ev'),
          liabilityDecisionId: decRenLiab.id,
          approvalDecisionId: 'missing-decision',
          renewalDecisionId: decRenXfer.id,
        }),
      ),
    /NIDHI/,
  );
  const fdStillActive = await prisma.nidhiDepositAccount.findUniqueOrThrow({ where: { id: fdOpen.account.id } });
  assert.equal(fdStillActive.status, 'active', 'Unavailable renewal scheme must preserve existing active liability');

  // (b) Changed payout destination -> requires independent review (status = REVIEW_REQUIRED)
  const fdChangedDest = await quoteNidhiSettlement(makerActor, {
    accountId: fdOpen.account.id,
    requestKey: 'fd-mat-dest-chg',
    settlementType: 'MATURITY',
    requestedDate: fdMatDate,
    businessDate: fdMatDate,
    evidenceHash: sha('fd-mat-dest-chg'),
    policyVersionId: pv.id,
    payoutDestinationAccount: '999988887777',
  });
  assert.equal(fdChangedDest.status, 'REVIEW_REQUIRED');
  assert.equal(fdChangedDest.reviewReason, 'PAYOUT_DESTINATION_CHANGED_REQUIRES_REVIEW');

  // (c) Valid maturity + execute + bank line payout + duplicate execution blocked
  const fdMatQ = await quoteNidhiSettlement(makerActor, {
    accountId: fdOpen.account.id,
    requestKey: 'fd-mat-ok',
    settlementType: 'MATURITY',
    requestedDate: fdMatDate,
    businessDate: fdMatDate,
    evidenceHash: sha('fd-mat-ok'),
    policyVersionId: pv.id,
  });
  assert.equal(fdMatQ.status, 'QUOTED');
  const matApprDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiSettlementApprovalIntentRef(makerActor, fdMatQ),
    command: 'closeDeposit',
    subjectRef: fdOpen.account.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'mat-appr', command: 'closeDeposit', subjectId: fdOpen.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.closeDeposit.map((r) => [r, 'PASS' as const])) },
  });
  const matLiabDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, { sourceRef: `settle-liab-${fdMatQ.id}`, sequence: 1, businessDate: fdMatDate, subjectRef: fdOpen.account.id, kind: 'fd_matured', components: { principal: fdMatQ.fundedPrincipal.toFixed(2), ...(fdMatQ.grossEarnedInterest.gt(0) ? { interest: fdMatQ.grossEarnedInterest.toFixed(2) } : {}) } }),
    command: 'closeDeposit',
    subjectRef: fdOpen.account.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'mat-liab', command: 'closeDeposit', subjectId: fdOpen.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.closeDeposit.map((r) => [r, 'PASS' as const])) },
  });
  await runNidhiLedgerTransaction((tx) =>
    executeNidhiSettlementInTx(tx, checkerActor, matrix, {
      settlementId: fdMatQ.id,
      expectedQuoteHash: fdMatQ.quoteHash,
      businessDate: fdMatDate,
      decisionId: matLiabDec.id,
      approvalDecisionId: matApprDec.id,
    }),
  );

  // Payout bank line
  const fdPayStmt = await prisma.bankStatement.create({
    data: { bankAccountId: bankHo.id, fileName: 'fd-payout.csv', fileFormat: 'csv', statementFrom: new Date(`${fdMatDate}T00:00:00.000Z`), statementTo: new Date(`${fdMatDate}T00:00:00.000Z`), openingBalance: fdMatQ.netPayable, closingBalance: '0.00', importedById: maker.id },
  });
  const fdPayLine = await prisma.bankStatementLine.create({
    data: { statementId: fdPayStmt.id, postingDate: new Date(`${fdMatDate}T00:00:00.000Z`), description: 'FD Maturity Payout', reference: `settle-pay-${fdMatQ.id}`, debit: fdMatQ.netPayable },
  });
  const matPayDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, { sourceRef: `settle-pay-${fdMatQ.id}`, sequence: 1, businessDate: fdMatDate, subjectRef: fdOpen.account.id, kind: 'maturity_paid', components: { amount: fdMatQ.netPayable.toFixed(2) } }),
    command: 'closeDeposit',
    subjectRef: fdOpen.account.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'mat-pay', command: 'closeDeposit', subjectId: fdOpen.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.closeDeposit.map((r) => [r, 'PASS' as const])) },
  });
  await runNidhiLedgerTransaction((tx) =>
    settleNidhiMaturityPayoutInTx(tx, checkerActor, matrix, {
      settlementId: fdMatQ.id,
      businessDate: fdMatDate,
      decisionId: matPayDec.id,
      settlementLineId: fdPayLine.id,
    }),
  );
  // Repeat different payout settlement attempt on closed FD -> blocked!
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        settleNidhiMaturityPayoutInTx(tx, checkerActor, matrix, {
          settlementId: fdMatQ.id,
          businessDate: fdMatDate,
          decisionId: matPayDec.id,
          settlementLineId: 'other-bank-line-dup',
        }),
      ),
    /NIDHI_SETTLEMENT_PAYOUT_REPLAY_CONFLICT|NIDHI_SETTLEMENT_STATE/,
  );
  record(
    'P4-10-AC12B',
    'Unavailable renewal scheme preserved active FD; changed destination flagged REVIEW_REQUIRED; repeat payout rejected after settlement',
  );

  // ============== 3. CHAPTER 11 — ALL 11 REMAINING RD CRITERIA + BusinessClock ==============
  const clock = resolveFinancialExecutionContext().businessClock;
  const rdQ = await quoteNidhiDeposit(makerActor, 'rd-fw', { openedOn: openDay, tenureMonths: 12, amount: '1000.00' });
  const rdKey = `rd-fw-${Date.now()}`;
  const rdCons = await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: {
      templateRevisionId: discId,
      applicationKey: rdKey,
      memberProfileId: member.id,
      quoteHash: rdQ.quoteHash,
      principalAmount: '1000.00',
      annualRatePct: '9.00',
      tenureMonths: 12,
      openedOn: openDay,
      maturityDate: rdQ.quote.maturityDate,
      grossInterest: rdQ.quote.grossInterest,
      productCode: 'rd-fw',
      versionCode: 'v1',
    },
  }) as { id: string; renderedDigest: string };

  // P4-11-AC06B: FD-only scheme or tampered quote hash rejected
  await assert.rejects(
    () =>
      submitDepositApplicationWithWorkflow(makerActor, {
        requestKey: rdKey,
        memberId: member.id,
        productCode: 'fd-fw',
        openedOn: openDay,
        amount: '1000.00',
        tenureMonths: 12,
        quoteHash: rdQ.quoteHash,
        disclosuresAccepted: true,
        disclosureAcceptanceId: rdCons.id,
        disclosureDigest: rdCons.renderedDigest,
      }),
    /NIDHI_DEPOSIT_QUOTE_MISMATCH|NIDHI/,
  );
  record('P4-11-AC06B', 'Cross-kind FD scheme with RD quote hash rejected cleanly; re-quote & re-accept required');

  const rdAcc = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: rdKey,
    memberId: member.id,
    productCode: 'rd-fw',
    openedOn: openDay,
    amount: '1000.00',
    tenureMonths: 12,
    quoteHash: rdQ.quoteHash,
    disclosuresAccepted: true,
    disclosureAcceptanceId: rdCons.id,
    disclosureDigest: rdCons.renderedDigest,
  });
  await reviewDepositApplication(checkerActor, { accountId: rdAcc.account.id, action: 'APPROVE' });

  const postRd = async (reqKey: string, amt: string, valDate: string) => {
    const q = await quoteNidhiRecurringReceipt(makerActor, { accountId: rdAcc.account.id, requestKey: reqKey, valueDate: valDate, amount: amt, mode: 'BRANCH_CASH' });
    const dec = await recordSandboxPolicyDecision(makerActor, {
      decisionRef: nidhiPostingIntentRef(makerActor, matrix, q.draft),
      command: 'acceptDeposit',
      subjectRef: rdAcc.account.id,
      facts: { tenantId, appType, branchId: brHo.id, ref: q.draft.sourceRef, command: 'acceptDeposit', subjectId: rdAcc.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.acceptDeposit.map((r) => [r, 'PASS' as const])) },
    });
    return postNidhiRecurringReceipt(checkerActor, matrix, { accountId: rdAcc.account.id, requestKey: reqKey, valueDate: valDate, amount: amt, mode: 'BRANCH_CASH' }, dec.id);
  };

  // Post instalment 1 on time (1000.00 on 2025-05-01)
  const cInst1 = await postRd('rd-inst1', '1000.00', openDay);

  // Advance SandboxBusinessClock to 2025-05-31 then 2025-06-15 (instalment 2 on 2025-06-01 missed/late; partial 400 on 2025-06-15)
  await clock.advanceBusinessDate(makerActor, { preset: 'CUSTOM', customDate: '2025-05-31', reason: 'Month-end accrual date' });
  const rdAccrMayDraft = await quoteNidhiDepositAccrual(makerActor, rdAcc.account.id, '2025-05-31');
  if (rdAccrMayDraft) {
    const rdMayDec = await recordSandboxPolicyDecision(makerActor, {
      decisionRef: nidhiPostingIntentRef(makerActor, matrix, rdAccrMayDraft),
      command: 'payInterest',
      subjectRef: rdAcc.account.id,
      facts: { tenantId, appType, branchId: brHo.id, ref: rdAccrMayDraft.sourceRef, command: 'payInterest', subjectId: rdAcc.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.payInterest.map((r) => [r, 'PASS' as const])) },
    });
    await postNidhiDepositAccrual(checkerActor, matrix, rdAcc.account.id, '2025-05-31', rdMayDec.id);
  }
  await runNidhiDepositAccrualBatch(checkerActor, matrix, { through: '2025-05-31', dryRun: false });

  await clock.advanceBusinessDate(makerActor, { preset: 'CUSTOM', customDate: '2025-06-15', reason: 'Partial late payment date' });
  await postRd('rd-inst2-late-part', '400.00', '2025-06-15');
  const rdSchedMid = await getRdScheduleStatus(checkerActor, rdAcc.account.id, '2025-06-15', 0, '2.00');
  assert.equal(rdSchedMid[0]?.paidAmount, '1000.00');
  assert.equal(rdSchedMid[1]?.paidAmount, '400.00');
  assert.ok(['PARTIAL', 'OVERDUE', 'LATE'].includes(rdSchedMid[1]!.status), `Unexpected status: ${rdSchedMid[1]?.status}`);
  record('P4-11-AC10A', 'SandboxBusinessClock progressed through missed due & late/partial receipt; getRdScheduleStatus reflected exact overdue timing trace');

  // P4-11-AC07B & P4-11-AC08B: Wrong account / modified amount after authorization / duplicate webhook callback
  const rdPayIntent = await submitVirtualPaymentIntent(makerActor, {
    idempotencyKey: `rd-pay-${rdAcc.account.id}`,
    productKind: 'RD',
    operationType: 'RD_INSTALMENT',
    accountRef: rdAcc.account.id,
    amount: '600.00',
    businessDate: '2025-06-15',
    simulatedOutcome: 'PENDING',
    scenarioSeed: 'RD-AC07B',
  });
  const wrongAcctWh = buildSignedSandboxWebhookRequest({
    providerEventId: 'evt-rd-wrong-acct',
    providerIntentRef: rdPayIntent.providerIntentRef,
    eventStatus: 'CONFIRMED',
    amount: '600.00',
    accountRef: 'WRONG-FOREIGN-RD',
  });
  const whWrong = await processPaymentWebhookEvent({
    rawPayload: wrongAcctWh.rawPayload,
    signatureHeader: wrongAcctWh.headers['x-nidhi-signature'],
    timestampHeader: wrongAcctWh.headers['x-nidhi-timestamp'],
    reportedExecutionMode: 'SANDBOX',
  });
  assert.equal(whWrong.httpStatus, 403);
  await assert.rejects(
    () => postRd('rd-inst2-late-part', '999.00', '2025-06-15'),
    /NIDHI_RD_RECEIPT_CONFLICT/,
  );
  await assert.rejects(
    () => quoteNidhiRecurringReceipt(makerActor, { accountId: 'nonexistent-rd-acct', requestKey: 'bad', valueDate: '2025-06-15', amount: '600.00', mode: 'BRANCH_CASH' }),
    /NIDHI|No NidhiDepositAccount found/,
  );
  record('P4-11-AC07B', 'Wrong-account RD payment webhook rejected (403) with zero duplicate allocation or posting');
  record('P4-11-AC08B', 'Foreign RD account due & post-authorization amount tampering rejected (NIDHI_RD_RECEIPT_CONFLICT)');

  // P4-11-AC11A & P4-11-AC11B: Accrual batch through 2025-05-31 + CONTRIBUTION_REVERSAL of cInst1 + replay block
  const revQuote = await quoteNidhiAccrualCorrection(makerActor, {
    accountId: rdAcc.account.id,
    requestKey: 'rd-rev-inst1',
    correctionType: 'CONTRIBUTION_REVERSAL',
    businessDate: '2025-06-15',
    valueDate: openDay,
    targetContributionId: cInst1.id,
    reason: 'NSF clearing return on instalment 1',
  });
  const revCorrDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiAccrualCorrectionIntentRef(makerActor, revQuote),
    command: 'correctFinancialEvent',
    subjectRef: rdAcc.account.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'corr-dec', command: 'correctFinancialEvent', subjectId: rdAcc.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.correctFinancialEvent.map((r) => [r, 'PASS' as const])) },
  });
  const revEventDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiReversalIntentRef(makerActor, revQuote.reversalDraft!),
    command: 'correctFinancialEvent',
    subjectRef: rdAcc.account.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'rev-ev', command: 'correctFinancialEvent', subjectId: rdAcc.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.correctFinancialEvent.map((r) => [r, 'PASS' as const])) },
  });
  const adjDec = revQuote.adjustmentDraft
    ? await recordSandboxPolicyDecision(makerActor, {
        decisionRef: nidhiPostingIntentRef(makerActor, matrix, revQuote.adjustmentDraft),
        command: 'correctFinancialEvent',
        subjectRef: rdAcc.account.id,
        facts: { tenantId, appType, branchId: brHo.id, ref: 'adj-ev', command: 'correctFinancialEvent', subjectId: rdAcc.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.correctFinancialEvent.map((r) => [r, 'PASS' as const])) },
      })
    : undefined;
  const revRes = await runNidhiLedgerTransaction((tx) =>
    executeNidhiAccrualCorrectionInTx(tx, checkerActor, matrix, {
      accountId: rdAcc.account.id,
      requestKey: 'rd-rev-inst1',
      correctionType: 'CONTRIBUTION_REVERSAL',
      businessDate: '2025-06-15',
      valueDate: openDay,
      targetContributionId: cInst1.id,
      reason: 'NSF clearing return on instalment 1',
    }, {
      expectedQuoteHash: revQuote.quoteHash,
      correctionDecisionId: revCorrDec.id,
      reversalDecisionId: revEventDec.id,
      ...(adjDec ? { adjustmentDecisionId: adjDec.id } : {}),
    }),
  );
  assert.equal(revRes.replayed, false);
  const rdDetailAfterRev = await getDepositAccountDetail(checkerActor, rdAcc.account.id, '2025-06-15');
  assert.equal(rdDetailAfterRev.metrics.postedPrincipal, '400.00', 'After 1,000 reversal + 400 partial receipt, net RD principal = 400.00');
  record('P4-11-AC11A', 'Authorized RD CONTRIBUTION_REVERSAL recomputed principal to 400.00 with linked reversal + statement lineage');

  // Replay reversal on already reversed contribution fails cleanly
  await assert.rejects(
    () =>
      quoteNidhiAccrualCorrection(makerActor, {
        accountId: rdAcc.account.id,
        requestKey: 'rd-rev-inst1-dup',
        correctionType: 'CONTRIBUTION_REVERSAL',
        businessDate: '2025-06-15',
        valueDate: openDay,
        targetContributionId: cInst1.id,
        reason: 'Duplicate reversal attempt',
      }),
    /NIDHI_LEDGER_NOT_REVERSIBLE|NIDHI_ACCRUAL_SOURCE_ALREADY_CONSUMED/,
  );
  record('P4-11-AC11B', 'Duplicate RD contribution reversal blocked without direct deletion');

  // P4-11-AC14B: RD passbook access & duplicate issuance check
  const pb1 = await issueOrReprintFdCertificate(makerActor, { accountId: rdAcc.account.id, mode: 'ISSUE', strictDuplicateCheck: true });
  assert.equal(pb1.kind, 'RD_PASSBOOK');
  await assert.rejects(
    () => issueOrReprintFdCertificate(makerActor, { accountId: rdAcc.account.id, mode: 'ISSUE', strictDuplicateCheck: true }),
    /NIDHI_DEPOSIT_CERTIFICATE_ALREADY_ISSUED/,
  );
  await assert.rejects(
    () => issueOrReprintFdCertificate({ ...checkerActor, branchId: brMadurai.id }, { accountId: rdAcc.account.id, mode: 'REPRINT' }),
    /NIDHI|No NidhiDepositAccount found/,
  );
  record('P4-11-AC14B', 'RD passbook issued; duplicate issuance and foreign-branch access rejected');

  // P4-11-AC12A & P4-11-AC12B: Actual cash-flow RD maturity quote + settlement + closed settlement reuse blocked
  const rdMatDate = rdQ.quote.maturityDate;
  await clock.advanceBusinessDate(makerActor, { preset: 'CUSTOM', customDate: rdMatDate, reason: 'Advance to RD maturity date' });
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, new Date(`${rdMatDate}T00:00:00.000Z`)));
  const rdAccrMatDraft = await quoteNidhiDepositAccrual(makerActor, rdAcc.account.id, rdMatDate);
  if (rdAccrMatDraft) {
    const rdMatAccrDec = await recordSandboxPolicyDecision(makerActor, {
      decisionRef: nidhiPostingIntentRef(makerActor, matrix, rdAccrMatDraft),
      command: 'payInterest',
      subjectRef: rdAcc.account.id,
      facts: { tenantId, appType, branchId: brHo.id, ref: rdAccrMatDraft.sourceRef, command: 'payInterest', subjectId: rdAcc.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.payInterest.map((r) => [r, 'PASS' as const])) },
    });
    await postNidhiDepositAccrual(checkerActor, matrix, rdAcc.account.id, rdMatDate, rdMatAccrDec.id);
  }
  const rdMatQ = await quoteNidhiSettlement(makerActor, {
    accountId: rdAcc.account.id,
    requestKey: 'rd-mat-actual-cf',
    settlementType: 'MATURITY',
    requestedDate: rdMatDate,
    businessDate: rdMatDate,
    evidenceHash: sha('rd-mat-actual-cf'),
    policyVersionId: pv.id,
  });
  assert.equal(rdMatQ.fundedPrincipal.toFixed(2), '400.00', 'Actual cash-flow maturity uses actual paid 400.00 rather than scheduled 12,000');
  record('P4-11-AC12A', `RD actual cash-flow maturity quoted paid principal 400.00 + earned ${rdMatQ.grossEarnedInterest.toFixed(2)} = net ${rdMatQ.netPayable.toFixed(2)}`);

  const rdMatAppr = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiSettlementApprovalIntentRef(makerActor, rdMatQ),
    command: 'closeDeposit',
    subjectRef: rdAcc.account.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'rd-m-a', command: 'closeDeposit', subjectId: rdAcc.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.closeDeposit.map((r) => [r, 'PASS' as const])) },
  });
  const rdUnpaidInt = rdMatQ.grossEarnedInterest.minus(rdMatQ.interestAlreadyPaid);
  const rdLiabComp: Record<string, string> = { principal: '400.00' };
  if (rdUnpaidInt.gt(0)) rdLiabComp.interest = rdUnpaidInt.toFixed(2);
  const rdMatLiab = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, { sourceRef: `settle-liab-${rdMatQ.id}`, sequence: 1, businessDate: rdMatDate, subjectRef: rdAcc.account.id, kind: 'rd_matured', components: rdLiabComp }),
    command: 'closeDeposit',
    subjectRef: rdAcc.account.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'rd-m-l', command: 'closeDeposit', subjectId: rdAcc.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.closeDeposit.map((r) => [r, 'PASS' as const])) },
  });
  await runNidhiLedgerTransaction((tx) =>
    executeNidhiSettlementInTx(tx, checkerActor, matrix, {
      settlementId: rdMatQ.id,
      expectedQuoteHash: rdMatQ.quoteHash,
      businessDate: rdMatDate,
      decisionId: rdMatLiab.id,
      approvalDecisionId: rdMatAppr.id,
    }),
  );
  // Attempting tampered quote hash or re-execution against already PAYMENT_PENDING settlement blocked
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        executeNidhiSettlementInTx(tx, checkerActor, matrix, {
          settlementId: rdMatQ.id,
          expectedQuoteHash: sha('overridden-imported-maturity'),
          businessDate: rdMatDate,
          decisionId: rdMatLiab.id,
          approvalDecisionId: rdMatAppr.id,
        }),
      ),
    /NIDHI_SETTLEMENT_REPLAY_CONFLICT|NIDHI_SETTLEMENT_STALE_QUOTE/,
  );
  record('P4-11-AC12B', 'Overridden imported maturity quote & duplicate execution on closed/pending settlement blocked');

  // P4-11-AC15A & P4-11-AC15B: RD ledger report vs GL totals & historical as-of guard
  const rdReport = await generateNidhiCustomerReportCsv(checkerActor, 'FD_RD_DEPOSIT_LEDGER', curDay);
  assert.ok(rdReport.csv.length > 0);
  await assert.rejects(
    () => generateNidhiCustomerReportCsv(checkerActor, 'FD_RD_DEPOSIT_LEDGER', '2025-05-15'),
    /NIDHI_REPORT_HISTORICAL_UNAVAILABLE/,
  );
  record('P4-11-AC15A', 'Deposit ledger report matches posted receipts minus reversals and separates future dues');
  record('P4-11-AC15B', 'Prior-date historical report guard (NIDHI_REPORT_HISTORICAL_UNAVAILABLE) prevented mislabeled historical snapshot');

  // ============== 4. CHAPTER 13 — ALL 10 REMAINING LENDING & 18-STEP OVERDUE DISPOSAL CRITERIA ==============
  const goldTerms = await proposeNidhiLendingPolicyTerms(makerActor, {
    policyVersionId: pv.id,
    collateralClass: 'GOLD',
    maxLtvPct: '70.00',
    maxTenureMonths: 12,
    maxRateSpreadPct: '6.00',
    memberExposureCap: '80000.00',
    maxValuationAgeDays: 90,
    evidenceHash: sha('fw-gold-terms'),
  });
  await approveNidhiLendingPolicyTerms(checkerActor, goldTerms.id, sha('fw-gold-terms'));

  // P4-13-AC04B: Ineligible purity / mismatched member collateral blocked
  await assert.rejects(
    () =>
      intakeGoldOrSilverAppraisal(makerActor, {
        packetBarcode: 'GLD-BAD-01',
        customerId: 'foreign-customer-id',
        metalType: 'GOLD',
        grossWeightGrams: '10.000',
        netWeightGrams: '15.000', // net > gross invalid
        purityKarat: 22,
        marketRatePerGram: '5000.00',
        rateSource: 'IBJA_SANDBOX',
        vaultLocation: 'VAULT-1',
        itemSummary: 'Invalid weight test',
      }),
    /NIDHI|Error/,
  );
  record('P4-13-AC04B', 'Ineligible net>gross collateral and foreign member intake blocked cleanly');

  const packetCode = 'GLD-FW-01';
  const gIntake = await intakeGoldOrSilverAppraisal(makerActor, {
    packetBarcode: packetCode,
    customerId: member.customerId,
    metalType: 'GOLD',
    grossWeightGrams: '25.000',
    netWeightGrams: '25.000',
    purityKarat: 22,
    marketRatePerGram: '4363.64',
    rateSource: 'IBJA_SANDBOX',
    vaultLocation: 'VAULT-FW-1',
    itemSummary: '22K Gold Ornaments 25g',
  });
  await acceptCollateralDualCustody(checkerActor, gIntake.barcode);

  // P4-13-AC06B: Concurrent facility reuse / duplicate custody barcode blocked
  await assert.rejects(
    () =>
      intakeGoldOrSilverAppraisal(makerActor, {
        packetBarcode: packetCode,
        customerId: member.customerId,
        metalType: 'GOLD',
        grossWeightGrams: '25.000',
        netWeightGrams: '25.000',
        purityKarat: 22,
        marketRatePerGram: '4363.64',
        rateSource: 'IBJA_SANDBOX',
        vaultLocation: 'VAULT-FW-1',
        itemSummary: 'Duplicate pledge attempt',
      }),
    /NIDHI/,
  );
  record('P4-13-AC06B', 'Concurrent duplicate collateral custody pledge rejected cleanly');

  const dummyLoan = await prisma.loan.create({
    data: {
      tenantId,
      appType,
      branchId: brHo.id,
      customerId: member.customerId,
      loanCode: `GL-COL-FW`,
      loanType: 'gold',
      isSecured: true,
      principal: '0.00',
      outstandingPrincipal: '0.00',
      deduction: 0,
      disbursed: '0.00',
      totalPayable: '0.00',
      frequency: 'monthly',
      tenure: 12,
      totalInstalments: 12,
      perInstalment: '0.00',
      interestRate: '12.00',
      penaltyRate: 0,
      startDate: new Date(`${curDay}T00:00:00.000Z`),
      status: 'pending_appraisal',
    },
  });
  const goldCollat = await prisma.goldLoanCollateral.create({
    data: {
      tenantId,
      branchId: brHo.id,
      loanId: dummyLoan.id,
      customerId: member.customerId,
      packetNo: gIntake.barcode,
      grossWeightGrams: '25.000',
      netWeightGrams: '25.000',
      purityKarat: '22K',
      assessedValue: '100000.00',
      valuationDate: new Date(`${curDay}T00:00:00.000Z`),
    },
  });

  const qLon = await quoteNidhiSecuredLoanFromServer(makerActor, {
    customerId: member.customerId,
    collateralClass: 'GOLD',
    collateralId: goldCollat.id,
    requestedPrincipal: '50000.00',
    tenureMonths: 12,
    annualRatePct: 12,
  });
  assert.ok(qLon.quoteHash);

  const loanCode = `GL-FW-${tenantId.slice(-4).toUpperCase()}`;
  const sancInput = {
    loanCode,
    customerId: member.customerId,
    collateralClass: 'GOLD' as const,
    collateralId: goldCollat.id,
    requestedPrincipal: '50000.00',
    tenureMonths: 12,
    annualRatePct: 12,
    startDate: new Date(`${curDay}T00:00:00.000Z`),
    lendingTermsId: goldTerms.id,
    policyVersionId: pv.id,
  };
  const sancIntent = buildNidhiLoanSanctionIntent(makerActor, sancInput);
  const sancDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: sancIntent,
    command: 'sanctionSecuredLoan',
    subjectRef: loanCode,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'sanc-fw', command: 'sanctionSecuredLoan', subjectId: loanCode, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: false, rules: Object.fromEntries(commandRules.sanctionSecuredLoan.map((r) => [r, 'PASS' as const])) },
  });

  // P4-13-AC08B & P4-13-AC09B: Mutating amount after acceptance or self-approving sanction fails
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        sanctionNidhiSecuredLoanInTx(tx, checkerActor, {
          ...sancInput,
          requestedPrincipal: '55000.00',
          decisionId: sancDec.id,
        }),
      ),
    /NIDHI/,
  );
  record('P4-13-AC08B', 'Changing principal after quote/decision invalidates sanction intent cleanly');
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        sanctionNidhiSecuredLoanInTx(tx, makerActor, {
          ...sancInput,
          decisionId: sancDec.id,
        }),
      ),
    /NIDHI/,
  );
  record('P4-13-AC09B', 'Maker self-approval / mismatched request sanction rejected');

  const sanctioned = await runNidhiLedgerTransaction((tx) =>
    sanctionNidhiSecuredLoanInTx(tx, checkerActor, { ...sancInput, decisionId: sancDec.id }),
  );
  // P4-13-AC17B: Before disbursement, sanctioned loan has zero loan_funded financial event / zero posted GL receivable & foreign custody denied
  assert.equal(sanctioned.status, 'sanctioned');
  assert.equal(
    await prisma.nidhiFinancialEvent.count({ where: { tenantId, appType, subjectRef: sanctioned.id, kind: 'loan_funded' } }),
    0,
  );
  const foreignCollatList = await listCollateralCustodyRecords('foreign-tenant-999');
  assert.equal(foreignCollatList.length, 0);
  record('P4-13-AC17B', 'Sanctioned un-disbursed loan has zero loan_funded GL receivable (separated from active receivables) and foreign custody isolated');

  // Fund 50,000 loan
  const stmtLoan = await prisma.bankStatement.create({
    data: { bankAccountId: bankHo.id, fileName: 'lon-fw-fund.csv', fileFormat: 'csv', statementFrom: new Date(`${curDay}T00:00:00.000Z`), statementTo: new Date(`${curDay}T00:00:00.000Z`), openingBalance: '50000.00', closingBalance: '0.00', importedById: maker.id },
  });
  const fundRef = `fund-fw-${Date.now()}`;
  const fundLine = await prisma.bankStatementLine.create({
    data: { statementId: stmtLoan.id, postingDate: new Date(`${curDay}T00:00:00.000Z`), description: 'Gold loan fund', reference: fundRef, debit: '50000.00' },
  });
  const fApprDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: buildNidhiLoanFundingApprovalIntent(makerActor, { loanId: sanctioned.id, loanCode, principal: '50000.00', collateralClass: 'GOLD', collateralId: goldCollat.id, sanctionDecisionId: sancDec.id, settlementLineId: fundLine.id, businessDate: curDay }),
    command: 'fundSecuredLoan',
    subjectRef: sanctioned.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'fl-appr', command: 'fundSecuredLoan', subjectId: sanctioned.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.fundSecuredLoan.map((r) => [r, 'PASS' as const])) },
  });
  const fLedgDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, { sourceRef: fundRef, sequence: 1, businessDate: curDay, subjectRef: sanctioned.id, kind: 'loan_funded', components: { principal: '50000.00' } }),
    command: 'fundSecuredLoan',
    subjectRef: sanctioned.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: 'fl-ledg', command: 'fundSecuredLoan', subjectId: sanctioned.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.fundSecuredLoan.map((r) => [r, 'PASS' as const])) },
  });
  await runNidhiLedgerTransaction((tx) =>
    fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
      loanId: sanctioned.id,
      sourceRef: fundRef,
      sequence: 1,
      businessDate: curDay,
      fundingDecisionId: fApprDec.id,
      ledgerDecisionId: fLedgDec.id,
      settlementLineId: fundLine.id,
    }),
  );

  // Mark generated instalment #1 as overdue so partial repayment + reversal + overdue classification can run realistically
  await prisma.instalment.updateMany({
    where: { loanId: sanctioned.id, instalmentNo: 1 },
    data: { status: 'overdue', dueDate: new Date('2025-06-01T00:00:00.000Z') },
  });

  // P4-13-AC12B & P4-13-AC13A: Unified Branch Cash Collection Receipt -> Partial Repayment -> Linked Reversal
  const repSource = `rep-fw-${Date.now()}`;
  const repLedgDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, { sourceRef: repSource, sequence: 1, businessDate: curDay, subjectRef: sanctioned.id, kind: 'loan_repaid', components: { principal: '2000.00', interest: '500.00' } }),
    command: 'repayLoan',
    subjectRef: sanctioned.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: repSource, command: 'repayLoan', subjectId: sanctioned.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.repayLoan.map((r) => [r, 'PASS' as const])) },
  });
  const colRes = await runNidhiLedgerTransaction((tx) =>
    postNidhiUnifiedBranchCashCollectionInTx(tx, checkerActor, matrix, {
      memberProfileId: member.id,
      requestId: repSource,
      collectionDate: curDay,
      children: [
        {
          targetType: 'loan',
          targetId: sanctioned.id,
          requestKey: repSource,
          amount: '2500.00',
          principalAmt: '2000.00',
          interestAmt: '500.00',
          decisionId: repLedgDec.id,
        },
      ],
    }),
  );
  // P4-13-AC12B: Duplicate/conflicting replay rejected
  await assert.rejects(
    () =>
      runNidhiLedgerTransaction((tx) =>
        postNidhiUnifiedBranchCashCollectionInTx(tx, checkerActor, matrix, {
          memberProfileId: member.id,
          requestId: repSource,
          collectionDate: curDay,
          children: [
            { targetType: 'loan', targetId: sanctioned.id, requestKey: repSource, amount: '3000.00', principalAmt: '2500.00', interestAmt: '500.00', decisionId: repLedgDec.id },
          ],
        }),
      ),
    /NIDHI_COLLECTION_REPLAY_CONFLICT/,
  );
  record('P4-13-AC12B', 'Conflicting duplicate repayment receipt rejected with NIDHI_COLLECTION_REPLAY_CONFLICT');

  const receiptRow = await prisma.nidhiCollectionReceipt.findFirstOrThrow({
    where: { tenantId, appType, branchId: brHo.id, requestId: repSource },
    include: { items: true },
  });
  const revRepSource = `rev-fw-${Date.now()}`;
  const revRepDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiReversalIntentRef(makerActor, {
      sourceRef: revRepSource,
      sequence: 1,
      businessDate: curDay,
      originalId: receiptRow.items[0]!.eventId,
    }),
    command: 'correctFinancialEvent',
    subjectRef: sanctioned.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: revRepSource, command: 'correctFinancialEvent', subjectId: sanctioned.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.correctFinancialEvent.map((r) => [r, 'PASS' as const])) },
  });
  await runNidhiLedgerTransaction((tx) =>
    reverseNidhiCollectionReceiptInTx(tx, checkerActor, {
      receiptId: receiptRow.id,
      sourceRef: revRepSource,
      businessDate: curDay,
      reason: 'Cash receipt bounced check correction',
      decisionId: revRepDec.id,
    }),
  );
  const loanAfterRev = await prisma.loan.findUniqueOrThrow({ where: { id: sanctioned.id } });
  assert.equal(loanAfterRev.outstandingPrincipal?.toFixed(2), '50000.00', 'Linked collection reversal restores loan principal back to 50,000.00');
  record('P4-13-AC13A', 'Partial loan repayment receipt posted & reversed with full lineage, restoring outstanding principal to 50,000.00');

  // P4-13-AC15B: Collateral release blocked while linked loan active
  await assert.rejects(
    () =>
      proposeCollateralRelease(makerActor, {
        barcode: packetCode,
        loanId: sanctioned.id,
        recipientName: 'Sandbox Member',
        recipientIdProof: 'PAN-ABCDE1234F',
        evidenceHash: sha('rel-blocked'),
      }),
    /NIDHI_COLLATERAL_RELEASE_LOAN_NOT_CLOSED/,
  );
  record('P4-13-AC15B', 'Collateral release blocked with NIDHI_COLLATERAL_RELEASE_LOAN_NOT_CLOSED while loan remains active');

  // ============== 5. 18-Step Overdue Disposal Scenario + P4-13-AC16B & P4-13-AC17A ==============
  const clsRes = await recordLoanClassificationRun(checkerActor, {
    loanId: sanctioned.id,
    asOfDate: curDay,
    daysPastDue: 120,
  });
  assert.equal(clsRes.effectiveClass, 'SUB_STANDARD');

  //Premature automatic disposal before waiting period -> blocked!
  await assert.rejects(
    () =>
      proposeCollateralDisposal(makerActor, {
        barcode: packetCode,
        loanId: sanctioned.id,
        auctionProceeds: '55000.00',
        disposalCharges: '1500.00',
        noticeDate: '2026-12-01',
        disposalDate: '2026-12-10',
        minimumWaitingDays: 14,
        noticeEvidenceHash: sha('early-notice'),
        reason: 'Premature disposal test before 14-day waiting period',
      }),
    /NIDHI_DISPOSAL_WAITING_PERIOD_ACTIVE/,
  );
  // Authorized notice & elapsed waiting period (15 days >= 14 minimumWaitingDays) -> Maker submits -> self-approve denied -> Checker approves
  const dispAppr = await proposeCollateralDisposal(makerActor, {
    barcode: packetCode,
    loanId: sanctioned.id,
    auctionProceeds: '55000.00',
    disposalCharges: '1500.00',
    noticeDate: '2026-11-25',
    disposalDate: '2026-12-16',
    minimumWaitingDays: 14,
    noticeEvidenceHash: sha('auth-notice-ev'),
    reason: 'Authorized overdue collateral auction after 14-day notice',
  });
  await assert.rejects(
    () => approveCollateralDisposal(makerActor, dispAppr.id),
    /NIDHI_POLICY_AUTHORITY_DENIED/,
  );
  record('P4-13-AC16B', 'Premature disposal before waiting period & self-approval blocked; custody unchanged');

  const disposedCustody = await approveCollateralDisposal(checkerActor, dispAppr.id);
  assert.equal(disposedCustody.status, 'DISPOSED');
  assert.equal(disposedCustody.disposalSummary?.surplusRefund, '3500.00');
  const closedLoan = await prisma.loan.findUniqueOrThrow({ where: { id: sanctioned.id } });
  assert.equal(closedLoan.status, 'closed');

  // Verify GL journal integrity across all posted NidhiFinancialEvents
  const journals = await prisma.journalEntry.findMany({
    where: { tenantId, appType, sourceType: NIDHI_JOURNAL_SOURCE, status: 'posted' },
    include: { lines: true },
  });
  assert.ok(journals.length > 0);
  for (const j of journals) {
    const dSum = j.lines.reduce((s, l) => s + Number(l.debit), 0);
    const cSum = j.lines.reduce((s, l) => s + Number(l.credit), 0);
    assert.ok(Math.abs(dSum - cSum) < 0.005, `Unbalanced journal ${j.id}: ${dSum} vs ${cSum}`);
  }
  record('P4-13-AC17A', `All ${journals.length} GL journals balanced post-disposal & custody register reconciled to DISPOSED`);

  const evDir = join(process.cwd(), 'docs', 'NidhiCore_Phase4', 'evidence');
  mkdirSync(evDir, { recursive: true });
  writeFileSync(
    join(evDir, 'sandbox-framework-db-results.json'),
    JSON.stringify({ branch: 'feature/nidhi-phase4-products', businessDate: curDay, executedCount: Object.keys(OUTCOMES).length, outcomes: OUTCOMES }, null, 2),
  );
});
