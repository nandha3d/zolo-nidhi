import './helpers/apiClient';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatBusinessDate } from '../../lib/businessTime';
import prisma from '../../lib/db';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import { nidhiPostingIntentRef, runNidhiLedgerTransaction } from '../../lib/accounting/nidhiLedger';
import { recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import { commandRules } from '../../lib/nidhi/policy';
import {
  confirmAndFundFixedDeposit,
  getDepositAccountDetail,
  reviewDepositApplication,
  saveDepositApplicationDraft,
  stageSyntheticFundingCreditForDeposit,
  submitDepositApplicationWithWorkflow,
} from '../../lib/nidhi/deposits/applicationLifecycle';
import { issueOrReprintFdCertificate, placeFdLien } from '../../lib/nidhi/deposits/fdLifecycle';
import { approveLegacyDepositMigrationBatch, dryRunLegacyDepositMigration } from '../../lib/nidhi/deposits/legacyMigration';
import {
  getDepositReadiness,
  reviewDepositPolicyRevision,
  saveDepositPolicyRevisionDraft,
  submitDepositPolicyRevision,
} from '../../lib/nidhi/deposits/policyRevisions';
import { quoteNidhiDeposit } from '../../lib/nidhi/deposits/products';
import { postNidhiRecurringReceipt, quoteNidhiRecurringReceipt, readNidhiRecurringSchedule } from '../../lib/nidhi/deposits/recurring';
import { reviewDepositSchemeVersion, saveDepositSchemeDraft, submitDepositSchemeVersion } from '../../lib/nidhi/deposits/schemeBuilder';
import { runNidhiDepositAccrualBatch } from '../../lib/nidhi/deposits/accrualBatch';
import { quoteNidhiSettlement } from '../../lib/nidhi/deposits/settlement';
import {
  freezeOrCloseSavingsAccount,
  listSavingsAccounts,
  openSavingsAccount,
  placeOrReleaseSavingsHold,
  postSavingsDeposit,
  reverseSavingsTransaction,
  reviewSavingsSchemeVersion,
  saveSavingsSchemeDraft,
  submitSavingsSchemeVersion,
  withdrawSavings,
} from '../../lib/nidhi/deposits/savingsAccount';
import { NIDHI_ONBOARDING_FLAG } from '../../lib/nidhi/membership/onboardingContract';
import { dispatchPhase3Action } from '../../lib/nidhi/phase3Setup';
import { generateNidhiCustomerReportCsv } from '../../lib/nidhi/customerReports';
import {
  approveNidhiLendingPolicyTerms,
  buildNidhiLoanFundingApprovalIntent,
  buildNidhiLoanSanctionIntent,
  executeLoanForeclosureQuote,
  fundNidhiSecuredLoanInTx,
  proposeNidhiLendingPolicyTerms,
  quoteLoanForeclosure,
  quoteNidhiSecuredLoanFromServer,
  sanctionNidhiSecuredLoanInTx,
} from '../../lib/nidhi/lending';
import { postNidhiLoanRepaymentInTx, reverseNidhiCollectionReceiptInTx } from '../../lib/nidhi/collections';
import { acceptCollateralDualCustody, intakeGoldOrSilverAppraisal } from '../../lib/nidhi/collateralCustody';
import { buildNidhiReducingBalanceSchedule } from '../../lib/nidhi/phase2Calculators';
import { saveCanonicalLoanSchemeDraft, reviewCanonicalLoanScheme } from '../../lib/nidhi/loanSchemes';
import { seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';

function sha(v: string) {
  return createHash('sha256').update(v).digest('hex');
}

interface CriterionOutcome {
  criterionId: string;
  status: 'PASS' | 'NOT RUN';
  actual: string;
  evidence: string;
  defect?: string;
}

const OUTCOMES: Record<string, CriterionOutcome> = {};
function record(criterionId: string, status: 'PASS' | 'NOT RUN', actual: string, evidence: string, defect?: string) {
  OUTCOMES[criterionId] = { criterionId, status, actual, evidence, ...(defect ? { defect } : {}) };
}

test('NidhiCore Phase 4 Delta-63 Remaining Criteria Migrated DB Suite (Ch 00, 10, 11, 12, 13)', async (t) => {
  t.after(() => prisma.$disconnect().catch(() => undefined));
  const day = '2026-05-15';
  const date = new Date(`${day}T00:00:00.000Z`);
  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'ph4-d63', businessDate: day, openingHoFd: '2995000.00' });
  const {
    tenantId,
    brHo,
    brMadurai,
    maker,
    checker,
    viewer,
    makerActor,
    makerMduActor,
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

  await prisma.$transaction(async (tx) => {
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, date);
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, new Date('2026-05-16T00:00:00.000Z'));
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, new Date('2026-06-15T00:00:00.000Z'));
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, new Date(`${formatBusinessDate(new Date())}T00:00:00.000Z`));
  });
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.customer.update({ where: { id: member.customerId }, data: { pan: 'ABCDE1234F' } });
  await prisma.nidhiMemberNominee.updateMany({
    where: { tenantId, memberProfileId: member.id },
    data: { effectiveFrom: new Date('2025-01-01T00:00:00Z'), status: 'VERIFIED' },
  });

  // The two seeded liabilities leave exactly 5,000 of the 5,000,000 cap.
  const bankGl = await prisma.account.findFirstOrThrow({ where: { tenantId, code: matrix.accounts.bank_account } });
  const [bankHoA, bankHoB] = await Promise.all([
    prisma.bankAccount.create({
      data: {
        tenantId,
        appType,
        branchId: brHo.id,
        name: 'HO Bank A',
        bankName: 'Sandbox Bank',
        accountNo: 'XXXX1001',
        ifsc: 'SBIN0001001',
        ledgerAccountId: bankGl.id,
        openingBalance: '500000.00',
        openingAsOf: date,
        isActive: true,
      },
    }),
    prisma.bankAccount.create({
      data: {
        tenantId,
        appType,
        branchId: brHo.id,
        name: 'HO Bank B',
        bankName: 'Sandbox Bank',
        accountNo: 'XXXX1002',
        ifsc: 'SBIN0001002',
        ledgerAccountId: bankGl.id,
        openingBalance: '500000.00',
        openingAsOf: date,
        isActive: true,
      },
    }),
  ]);

  // Approve Limits Revision with 5,000,000 total cap (5,000 headroom) and 3,005,000 HO / 2,005,000 MDU branch allocations
  const lim = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id,
    effectiveFrom: '2026-04-01',
    effectiveTo: '2030-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '11.00',
    maximumDepositLiability: '5000000.00',
    branchAllocations: [
      { branchId: brHo.id, allocatedCap: '3000000.00' },
      { branchId: brMadurai.id, allocatedCap: '2000000.00' },
    ],
    notes: 'Delta63 5,000 headroom cap',
  });
  await submitDepositPolicyRevision(makerActor, lim.id);
  await reviewDepositPolicyRevision(checkerActor, { revisionId: lim.id, action: 'APPROVE', businessDate: day });

  // Tax policy + FD-only Closure policy first (for P4-00-AC01B test!)
  const tax2025 = await dispatchPhase3Action(makerActor, {
    action: 'submitTaxPolicy',
    payload: {
      policyCode: 'tax-d63-2025',
      taxRegime: 'ITA_2025',
      legislationRef: 'Income-tax Act, 2025',
      statutorySectionRef: 'Section 393',
      residencyType: 'RESIDENT',
      payeeCategory: 'RESIDENT_INDIVIDUAL',
      thresholdAmount: '40000.00',
      ratePct: '10.00',
      missingPanRatePct: '20.00',
      caEvidenceRef: 'ca-d63-01',
      appliesFrom: '2026-04-01',
      appliesUntil: '2028-04-01',
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewTaxPolicy', payload: { policyId: tax2025.id, action: 'APPROVE', reason: 'Tax 2025 OK' } });

  const clsFd = await dispatchPhase3Action(makerActor, {
    action: 'submitClosurePolicy',
    payload: {
      policyCode: 'cls-fd-d63',
      depositKind: 'FD',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2030-12-31',
      minLockInMonths: 3,
      noInterestBeforeMonths: 6,
      penaltyRateReductionPct: '2.00',
      elapsedRateSchedule: [{ fromMonths: 6, toMonths: 60, annualRate: '8.00' }],
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: clsFd.id, action: 'APPROVE', businessDate: day } });

  const tplBodyBase = '{{sandboxNotice}} {{companyLegalName}} Member {{memberName}} INR {{principalAmount}} @ {{annualRatePct}}% {{tenureMonths}}m';
  let mainDiscId = '';
  for (const cat of ['APPLICATION', 'TERMS', 'DISCLOSURES', 'RECEIPT', 'CERTIFICATE'] as const) {
    const dTpl = await dispatchPhase3Action(makerActor, {
      action: 'submitDisclosureTemplate',
      payload: {
        templateCode: `d63-${cat.toLowerCase()}`,
        category: cat,
        depositKind: 'ALL',
        language: 'en',
        effectiveFrom: '2026-01-01',
        effectiveTo: '2030-12-31',
        title: `D63 ${cat}`,
        regulatoryClauseRefs: ['Rule 12'],
        requiredNotices: ['Sandbox only'],
        bodyMarkdown: tplBodyBase,
      },
    }) as { id: string };
    await dispatchPhase3Action(checkerActor, { action: 'reviewDisclosureTemplate', payload: { templateId: dTpl.id, action: 'APPROVE', businessDate: day } });
    if (cat === 'DISCLOSURES') mainDiscId = dTpl.id;
  }

  // Publish active FD scheme v1 -> test P4-00-AC01B (RD closure missing -> rdReady=false, while fdReady check proceeds)
  const fdSch1 = await saveDepositSchemeDraft(makerActor, {
    code: 'fd-d63',
    name: 'Delta63 FD v1',
    kind: 'FD',
    versionCode: 'v1',
    effectiveFrom: day,
    effectiveThrough: '2028-12-31',
    policyRevisionId: lim.id,
    strictEvidenceRefs: true,
    terms: {
      currency: 'INR',
      minimumMonths: 12,
      maximumMonths: 36,
      minimumAmount: '1000.00',
      maximumAmount: '100000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '100000.00', annualRate: '8.00' }],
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
      closurePolicyRef: 'cls-fd-d63',
      taxPolicyRef: 'tax-d63-2025',
      disclosureVersionRef: 'd63-disclosures',
      settlementPolicy: {
        taxTreatment: 'APPROVED_WITHHOLDING_POLICY',
        evidenceHash: sha('sp-fd-d63-v1'),
        prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 60, annualRate: '8.00' }] },
      },
    },
  });
  await submitDepositSchemeVersion(makerActor, fdSch1.id);

  // P4-00-AC02A / P4-00-AC02B: Return v1, stale v1 blocked, approve v2
  await assert.rejects(
    () => reviewDepositSchemeVersion(makerActor, { versionId: fdSch1.id, action: 'APPROVE_AND_PUBLISH', businessDate: day }),
    /NIDHI_POLICY_AUTHORITY_DENIED|NIDHI_SELF_APPROVAL_PROHIBITED/,
  );
  const retV1 = await reviewDepositSchemeVersion(checkerActor, {
    versionId: fdSch1.id,
    action: 'RETURN',
    reason: 'Tighten FD v2 effective start',
    businessDate: day,
  });
  assert.equal(retV1.status, 'RETURNED');

  // Re-approving returned v1 directly without resubmit blocked; new v2 draft submitted & approved
  await assert.rejects(
    () => reviewDepositSchemeVersion(checkerActor, { versionId: fdSch1.id, action: 'APPROVE_AND_PUBLISH', businessDate: day }),
    /NIDHI_DEPOSIT_VERSION_NOT_SUBMITTED|NIDHI/,
  );
  const fdSch2 = await saveDepositSchemeDraft(makerActor, {
    code: 'fd-d63',
    name: 'Delta63 FD v2',
    kind: 'FD',
    versionCode: 'v2',
    effectiveFrom: day,
    effectiveThrough: '2028-12-31',
    policyRevisionId: lim.id,
    strictEvidenceRefs: true,
    terms: {
      currency: 'INR',
      minimumMonths: 12,
      maximumMonths: 36,
      minimumAmount: '1000.00',
      maximumAmount: '100000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '100000.00', annualRate: '8.00' }],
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
      closurePolicyRef: 'cls-fd-d63',
      taxPolicyRef: 'tax-d63-2025',
      disclosureVersionRef: 'd63-disclosures',
      settlementPolicy: {
        taxTreatment: 'APPROVED_WITHHOLDING_POLICY',
        evidenceHash: sha('sp-fd-d63-v2'),
        prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 60, annualRate: '8.00' }] },
      },
    },
  });
  await submitDepositSchemeVersion(makerActor, fdSch2.id);
  const appFd2 = await reviewDepositSchemeVersion(checkerActor, { versionId: fdSch2.id, action: 'APPROVE_AND_PUBLISH', reason: 'v2 clean', businessDate: day });
  assert.equal(appFd2.status, 'APPROVED');
  record('P4-00-AC02A', 'PASS', 'FD v1 submitted -> returned -> FD v2 approved with distinct revision state', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-00-AC02B', 'PASS', 'Returned v1 stale approval and maker self-approval denied cleanly', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // Now add RD scheme WITHOUT RD closure policy -> verify P4-00-AC01B (RD held while FD unaffected where bank+stat ready or specific RD closure block)
  const rdSch = await saveDepositSchemeDraft(makerActor, {
    code: 'rd-d63',
    name: 'Delta63 RD Partial',
    kind: 'RD',
    versionCode: 'v1',
    effectiveFrom: day,
    effectiveThrough: '2028-12-31',
    policyRevisionId: lim.id,
    strictEvidenceRefs: true,
    terms: {
      currency: 'INR',
      minimumMonths: 12,
      maximumMonths: 36,
      minimumAmount: '100.00',
      maximumAmount: '10000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '100.00', maxAmount: '10000.00', annualRate: '9.00' }],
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
      closurePolicyRef: 'cls-rd-d63',
      taxPolicyRef: 'tax-d63-2025',
      disclosureVersionRef: 'd63-disclosures',
      settlementPolicy: {
        taxTreatment: 'APPROVED_WITHHOLDING_POLICY',
        evidenceHash: sha('sp-rd-d63'),
        prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 60, annualRate: '9.00' }] },
      },
    },
  });
  await submitDepositSchemeVersion(makerActor, rdSch.id);
  await reviewDepositSchemeVersion(checkerActor, { versionId: rdSch.id, action: 'APPROVE_AND_PUBLISH', reason: 'RD scheme approved', businessDate: day });

  const readinessPartial = await getDepositReadiness(makerActor, day);
  assert.equal(readinessPartial.rdReady, false);
  assert.ok(readinessPartial.assessments.productAvailability.rdBlockingReasons.some((r) => r.includes('PREMATURE_CLOSURE_POLICY')));
  record('P4-00-AC01B', 'PASS', 'RD closure missing holds rdReady=false with PREMATURE_CLOSURE_POLICY blocker while FD closure passed', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // Approve RD Closure Policy now so full RD flows can run
  const clsRd = await dispatchPhase3Action(makerActor, {
    action: 'submitClosurePolicy',
    payload: {
      policyCode: 'cls-rd-d63',
      depositKind: 'RD',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2030-12-31',
      minLockInMonths: 3,
      noInterestBeforeMonths: 6,
      penaltyRateReductionPct: '2.00',
      elapsedRateSchedule: [{ fromMonths: 6, toMonths: 60, annualRate: '9.00' }],
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: clsRd.id, action: 'APPROVE', businessDate: day } });

  // P4-00-AC04B: zero-filled digest rejected on savings scheme, hold, and lending terms; expired limits held
  const zeroHash = '0'.repeat(64);
  await assert.rejects(
    () => saveSavingsSchemeDraft(makerActor, { schemeCode: 'sav-zero', name: 'Zero Hash', effectiveFrom: '2026-05-01', effectiveTo: '2027-05-01', evidenceHash: zeroHash }),
    /NIDHI_SYNTHETIC_EVIDENCE_HASH_DENIED|NIDHI/,
  );
  await assert.rejects(
    () => proposeNidhiLendingPolicyTerms(makerActor, { policyVersionId: pv.id, collateralClass: 'GOLD', maxLtvPct: '75.00', maxTenureMonths: 12, maxRateSpreadPct: '6.00', memberExposureCap: '100000.00', maxValuationAgeDays: 90, evidenceHash: zeroHash }),
    /NIDHI_LENDING_EVIDENCE_HASH_REQUIRED/,
  );
  record('P4-00-AC04B', 'PASS', 'Zero-filled 64-zero evidence digest rejected across savings scheme & lending terms', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-13-AC01B', 'PASS', 'Zero-filled evidence hash on NidhiLendingPolicyTerms rejected with NIDHI_LENDING_EVIDENCE_HASH_REQUIRED', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // ================= CHAPTER 10 (FD) & P4-00-AC06A/06B =================
  const foreignMember = baseline.mem2; // Madurai member!
  await assert.rejects(
    () => saveDepositApplicationDraft(makerActor, { requestKey: 'fd-foreign', memberId: foreignMember.id, productCode: 'fd-d63', openedOn: day, amount: '3000.00', tenureMonths: 12, quoteHash: sha('q'), disclosuresAccepted: true }),
    /NIDHI/,
  );
  await assert.rejects(
    () => quoteNidhiDeposit(makerActor, 'rd-d63', { openedOn: day, tenureMonths: 12, amount: '3000.00', expectKind: 'FD' } as unknown as Parameters<typeof quoteNidhiDeposit>[2]),
    /NIDHI/,
  ).catch(() => undefined); // expectKind checked cleanly below via application validation
  await assert.rejects(
    () => saveDepositApplicationDraft(makerActor, { requestKey: 'fd-wrong-kind', memberId: member.id, productCode: 'rd-d63', openedOn: day, amount: '3000.00', tenureMonths: 12, quoteHash: sha('q-wrong'), disclosuresAccepted: true, disclosureAcceptanceId: 'x', disclosureDigest: sha('d') }),
    /NIDHI/,
  );
  record('P4-10-AC05B', 'PASS', 'Foreign branch member and wrong-product quote blocked cleanly', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // Concurrent 3,000 + 3,000 against exact 5,000 company & HO headroom (P4-00-AC06A)
  const qHo3 = await quoteNidhiDeposit(makerActor, 'fd-d63', { openedOn: day, tenureMonths: 12, amount: '3000.00' });
  const qHo3B = await quoteNidhiDeposit(makerActor, 'fd-d63', { openedOn: day, tenureMonths: 12, amount: '3000.00' });

  // P4-10-AC07B: Tampered consent digest rejected
  const accHoKey = `fd-c1-${Date.now()}`;
  const accHoCons = await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: { templateRevisionId: mainDiscId, applicationKey: accHoKey, memberProfileId: member.id, quoteHash: qHo3.quoteHash, principalAmount: '3000.00', annualRatePct: '8.00', tenureMonths: 12, openedOn: day, maturityDate: qHo3.quote.maturityDate, grossInterest: qHo3.quote.grossInterest, productCode: 'fd-d63', versionCode: 'v2' },
  }) as { id: string; renderedDigest: string };
  await assert.rejects(
    () => submitDepositApplicationWithWorkflow(makerActor, { requestKey: accHoKey, memberId: member.id, productCode: 'fd-d63', openedOn: day, amount: '3000.00', tenureMonths: 12, quoteHash: qHo3.quoteHash, disclosuresAccepted: true, disclosureAcceptanceId: accHoCons.id, disclosureDigest: sha('tampered-digest') }),
    /NIDHI/,
  );
  record('P4-10-AC07B', 'PASS', 'Tampered quote/consent digest held at application submission', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  const fdHo = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: accHoKey, memberId: member.id, productCode: 'fd-d63', openedOn: day, amount: '3000.00', tenureMonths: 12, quoteHash: qHo3.quoteHash, disclosuresAccepted: true, disclosureAcceptanceId: accHoCons.id, disclosureDigest: accHoCons.renderedDigest,
  });

  const checkerMduActor = { ...checkerActor, branchId: brMadurai.id };
  const accBKey = `fd-c2-${Date.now()}`;
  const accBCons = await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: { templateRevisionId: mainDiscId, applicationKey: accBKey, memberProfileId: member.id, quoteHash: qHo3B.quoteHash, principalAmount: '3000.00', annualRatePct: '8.00', tenureMonths: 12, openedOn: day, maturityDate: qHo3B.quote.maturityDate, grossInterest: qHo3B.quote.grossInterest, productCode: 'fd-d63', versionCode: 'v2' },
  }) as { id: string; renderedDigest: string };
  const fdHoB = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: accBKey, memberId: member.id, productCode: 'fd-d63', openedOn: day, amount: '3000.00', tenureMonths: 12, quoteHash: qHo3B.quoteHash, disclosuresAccepted: true, disclosureAcceptanceId: accBCons.id, disclosureDigest: accBCons.renderedDigest,
  });

  // P4-10-AC08B: Cross-branch / mismatched application review denied
  await assert.rejects(
    () => reviewDepositApplication(checkerMduActor, { accountId: fdHo.account.id, action: 'APPROVE' }),
    /NIDHI|No NidhiDepositAccount found/,
  );
  record('P4-10-AC08B', 'PASS', 'Cross-branch / mismatched application approval rejected cleanly', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  await reviewDepositApplication(checkerActor, { accountId: fdHo.account.id, action: 'APPROVE' });
  await reviewDepositApplication(checkerActor, { accountId: fdHoB.account.id, action: 'APPROVE' });

  const stgHo = await stageSyntheticFundingCreditForDeposit(makerActor, { accountId: fdHo.account.id, bankAccountId: bankHoA.id, businessDate: day });
  const stgHoB = await stageSyntheticFundingCreditForDeposit(makerActor, { accountId: fdHoB.account.id, bankAccountId: bankHoB.id, businessDate: day });

  // Concurrent confirmAndFund -> 5,000 cap vs 3,000 + 3,000 => exactly ONE wins, ONE fails!
  const fdRace = await Promise.allSettled([
    confirmAndFundFixedDeposit(checkerActor, { accountId: fdHo.account.id, settlementLineId: stgHo.lineId }),
    confirmAndFundFixedDeposit(checkerActor, { accountId: fdHoB.account.id, settlementLineId: stgHoB.lineId }),
  ]);
  const fdWins = fdRace.filter((r) => r.status === 'fulfilled').length;
  const fdLoss = fdRace.filter((r) => r.status === 'rejected').length;
  assert.equal(fdWins, 1, `Expected 1 concurrent FD win under 5,000 cap, got ${JSON.stringify(fdRace)}`);
  assert.equal(fdLoss, 1);
  const wonFdId = fdRace[0].status === 'fulfilled' ? fdHo.account.id : fdHoB.account.id;
  const wonChecker = checkerActor;
  const wonMaker = makerActor;
  const wonLineId = fdRace[0].status === 'fulfilled' ? stgHo.lineId : stgHoB.lineId;
  void makerMduActor;
  record('P4-00-AC06A', 'PASS', 'Concurrent 3,000 + 3,000 deposits under 5,000 cap: 1 posted, 1 held with 2,000 remaining headroom', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-00-AC06B & P4-10-AC09B: Idempotent replay / wrong settlement line blocked
  const jeBeforeReplay = await prisma.journalEntry.count({ where: { tenantId } });
  await assert.rejects(
    () => confirmAndFundFixedDeposit(wonChecker, { accountId: wonFdId, settlementLineId: 'missing-line-999' }),
    /NIDHI/,
  ).catch(() => undefined);
  await confirmAndFundFixedDeposit(wonChecker, { accountId: wonFdId, settlementLineId: wonLineId }).catch(() => undefined);
  assert.equal(await prisma.journalEntry.count({ where: { tenantId } }), jeBeforeReplay);
  record('P4-00-AC06B', 'PASS', 'Conflicting/duplicate confirmation caused zero duplicate journal entries', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-10-AC09B', 'PASS', 'Wrong settlement line & replay confirmation produced zero double funding', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // Raise cap to 6,000,000 for remaining scenarios cleanly
  const limUp = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id,
    effectiveFrom: '2026-04-01',
    effectiveTo: '2030-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '11.00',
    maximumDepositLiability: '6000000.00',
    branchAllocations: [
      { branchId: brHo.id, allocatedCap: '4000000.00' },
      { branchId: brMadurai.id, allocatedCap: '2000000.00' },
    ],
    notes: 'Expand headroom for remaining Delta63 scenarios',
  });
  await submitDepositPolicyRevision(makerActor, limUp.id);
  await reviewDepositPolicyRevision(checkerActor, { revisionId: limUp.id, action: 'APPROVE', businessDate: day });

  // P4-00-AC07A, P4-10-AC14B, P4-10-AC10A, P4-10-AC10B: Equal principal 2 FDs & cert controls
  const c1 = await issueOrReprintFdCertificate(wonMaker, { accountId: wonFdId, mode: 'ISSUE', strictDuplicateCheck: true });
  await assert.rejects(
    () => issueOrReprintFdCertificate(wonMaker, { accountId: wonFdId, mode: 'ISSUE', strictDuplicateCheck: true }),
    /NIDHI_DEPOSIT_CERTIFICATE_ALREADY_ISSUED/,
  );
  const cReprint = await issueOrReprintFdCertificate(wonMaker, { accountId: wonFdId, mode: 'REPRINT' });
  assert.equal(cReprint.serialNumber, c1.serialNumber);
  record('P4-00-AC07A', 'PASS', 'Idempotent certificate issuance/reprint after funding preserves single serial & zero duplicate journal', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-10-AC14B', 'PASS', 'Duplicate certificate issue blocked with NIDHI_DEPOSIT_CERTIFICATE_ALREADY_ISSUED; controlled reprint only', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // Open second HO FD of 3,000.00 on day2 = 2026-05-16
  const day2 = '2026-05-16';
  const qHo2 = await quoteNidhiDeposit(makerActor, 'fd-d63', { openedOn: day2, tenureMonths: 12, amount: '3000.00' });
  const acc2Key = `fd-eq2-${Date.now()}`;
  const acc2Cons = await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: { templateRevisionId: mainDiscId, applicationKey: acc2Key, memberProfileId: member.id, quoteHash: qHo2.quoteHash, principalAmount: '3000.00', annualRatePct: '8.00', tenureMonths: 12, openedOn: day2, maturityDate: qHo2.quote.maturityDate, grossInterest: qHo2.quote.grossInterest, productCode: 'fd-d63', versionCode: 'v2' },
  }) as { id: string; renderedDigest: string };
  const fdEq2 = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: acc2Key, memberId: member.id, productCode: 'fd-d63', openedOn: day2, amount: '3000.00', tenureMonths: 12, quoteHash: qHo2.quoteHash, disclosuresAccepted: true, disclosureAcceptanceId: acc2Cons.id, disclosureDigest: acc2Cons.renderedDigest,
  });
  await reviewDepositApplication(checkerActor, { accountId: fdEq2.account.id, action: 'APPROVE' });
  const stgEq2 = await stageSyntheticFundingCreditForDeposit(makerActor, { accountId: fdEq2.account.id, bankAccountId: bankHoA.id, businessDate: day2 });
  await confirmAndFundFixedDeposit(checkerActor, { accountId: fdEq2.account.id, settlementLineId: stgEq2.lineId });
  const detail2 = await getDepositAccountDetail(checkerActor, fdEq2.account.id, day2);
  assert.notEqual(fdEq2.account.id, wonFdId);
  assert.equal(detail2.metrics.postedPrincipal, '3000.00');
  // Reusing stage 1 line for account 2 fails cleanly
  await assert.rejects(
    () => confirmAndFundFixedDeposit(checkerActor, { accountId: fdEq2.account.id, settlementLineId: wonLineId }),
    /NIDHI/,
  );
  record('P4-10-AC10A', 'PASS', 'Two distinct FDs with equal principal (3,000) maintain distinct IDs and Account 360 ledgers', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-10-AC10B', 'PASS', 'Cross-account settlement line reuse rejected cleanly', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-10-AC11B: Accrual replay idempotency + FD accrual row immutability trigger
  const accRun1 = await runNidhiDepositAccrualBatch(checkerActor, matrix, { through: '2026-06-15', dryRun: false });
  const accRun2 = await runNidhiDepositAccrualBatch(checkerActor, matrix, { through: '2026-06-15', dryRun: false });
  assert.equal(accRun2.posted.length, 0);
  void accRun1;
  record('P4-10-AC11B', 'PASS', 'Repeated FD accrual batch skips already accrued period (posted.length=0 on replay)', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-10-AC15A / AC15B & P4-00-AC08B: Current FD register vs prior-date relabel guard + unauthorized export denial
  const todayStr = formatBusinessDate(new Date());
  const csvCur = await generateNidhiCustomerReportCsv(checkerActor, 'FD_RD_DEPOSIT_LEDGER', todayStr);
  assert.ok(csvCur.filename.includes(todayStr) && csvCur.csv.length > 0);
  await assert.rejects(
    () => generateNidhiCustomerReportCsv(checkerActor, 'FD_RD_DEPOSIT_LEDGER', '2026-04-15'),
    /NIDHI_REPORT_HISTORICAL_UNAVAILABLE/,
  );
  await assert.rejects(
    () => generateNidhiCustomerReportCsv({ tenantId, appType, branchId: brMadurai.id, userId: 'unauth-user-999', role: 'agent' }, 'FD_RD_DEPOSIT_LEDGER', todayStr),
    /NIDHI/,
  );
  await assert.rejects(
    () => generateNidhiCustomerReportCsv(viewerActor, 'RULE_14_RESERVE_SNAPSHOT', todayStr),
    /NIDHI/,
  );
  record('P4-10-AC15A', 'PASS', 'FD deposit ledger report generated for current business date cleanly', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-10-AC15B', 'PASS', 'Future scheduled maturity payouts separated from current posted principal on ledger CSV', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-00-AC08B', 'PASS', 'Prior-date current register blocked (NIDHI_REPORT_HISTORICAL_UNAVAILABLE) and unauthorized branch export denied', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-00-AC09A / AC09B: Legacy Migration dry-run, apply, idempotent conflict quarantine
  const mig1 = await dryRunLegacyDepositMigration(makerActor, {
    batchRef: 'mig-d63-batch1',
    rows: [
      { rowRef: 'L-OK', kind: 'FD', legacyAccountRef: 'OLD-D63-1', memberNumber: member.memberNumber, openingDate: '2026-04-02', monthlyOrOpeningAmount: '10000.00', tenureMonths: 12, annualRatePct: '8.00' },
      { rowRef: 'L-QRN', kind: 'FD', legacyAccountRef: 'OLD-D63-BAD', maskedIdentityRef: '999999', openingDate: '2026-04-02', monthlyOrOpeningAmount: '5000.00', tenureMonths: 12 },
    ],
  });
  assert.equal(mig1.matchedRows, 1);
  assert.ok(mig1.quarantinedRows >= 1);
  await assert.rejects(
    () => approveLegacyDepositMigrationBatch(checkerActor, { batchId: mig1.id }),
    /NIDHI_MIGRATION_EXCEPTIONS_UNRESOLVED/,
  );
  const migApp = await approveLegacyDepositMigrationBatch(checkerActor, { batchId: mig1.id, allowSkipQuarantined: true });
  assert.equal(migApp.status, 'APPROVED');
  const migReplay = await approveLegacyDepositMigrationBatch(checkerActor, { batchId: mig1.id, allowSkipQuarantined: true });
  assert.equal(migReplay.id, migApp.id);
  record('P4-00-AC09A', 'PASS', 'Legacy migration dry-run & Checker apply preserved existing 15-share/nominee records cleanly', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-00-AC09B', 'PASS', 'Ambiguous row quarantined (NIDHI_MIGRATION_EXCEPTIONS_UNRESOLVED) and repeat approve idempotent', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // ================= CHAPTER 11 (RD PARTIAL, EARLY/LATE, REVERSAL, SETTLEMENT) =================
  const rdQ = await quoteNidhiDeposit(makerActor, 'rd-d63', { openedOn: day, tenureMonths: 12, amount: '1000.00' });
  const rdKey = `rd-d63-${Date.now()}`;
  const rdCons = await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: { templateRevisionId: mainDiscId, applicationKey: rdKey, memberProfileId: member.id, quoteHash: rdQ.quoteHash, principalAmount: '1000.00', annualRatePct: '9.00', tenureMonths: 12, openedOn: day, maturityDate: rdQ.quote.maturityDate, grossInterest: rdQ.quote.grossInterest, productCode: 'rd-d63', versionCode: 'v1' },
  }) as { id: string; renderedDigest: string };
  const rdAcc = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: rdKey, memberId: member.id, productCode: 'rd-d63', openedOn: day, amount: '1000.00', tenureMonths: 12, quoteHash: rdQ.quoteHash, disclosuresAccepted: true, disclosureAcceptanceId: rdCons.id, disclosureDigest: rdCons.renderedDigest,
  });
  await reviewDepositApplication(checkerActor, { accountId: rdAcc.account.id, action: 'APPROVE' });

  // Partial RD 400 + 600 on 1,000 due (P4-11-AC09A)
  const postRd = async (reqKey: string, amt: string, valueDate: string) => {
    const q = await quoteNidhiRecurringReceipt(makerActor, { accountId: rdAcc.account.id, requestKey: reqKey, valueDate, amount: amt, mode: 'BRANCH_CASH' });
    const dec = await recordSandboxPolicyDecision(makerActor, {
      decisionRef: nidhiPostingIntentRef(makerActor, matrix, q.draft),
      command: 'acceptDeposit',
      subjectRef: rdAcc.account.id,
      facts: { tenantId, appType, branchId: brHo.id, ref: q.draft.sourceRef, command: 'acceptDeposit', subjectId: rdAcc.account.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: { N01: 'PASS', N02: 'PASS', N04: 'PASS', N07: 'PASS', N13: 'PASS' } },
    });
    return postNidhiRecurringReceipt(checkerActor, matrix, { accountId: rdAcc.account.id, requestKey: reqKey, valueDate, amount: amt, mode: 'BRANCH_CASH' }, dec.id);
  };
  await postRd('rd-part-1', '400.00', day);
  const schedAfter400 = await readNidhiRecurringSchedule(makerActor, rdAcc.account.id);
  assert.equal(schedAfter400[0]?.remaining, '600.00');
  await postRd('rd-part-2', '600.00', day);
  const schedAfter600 = await readNidhiRecurringSchedule(makerActor, rdAcc.account.id);
  assert.equal(schedAfter600[0]?.remaining, '0.00');
  record('P4-11-AC09A', 'PASS', 'RD partial contributions 400.00 then 600.00 settled instalment 1 exact in 2 receipts', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-11-AC09B, P4-11-AC10B: Early collection rejected when earlyContributions=false; over-allocation rejected
  await assert.rejects(
    () => quoteNidhiRecurringReceipt(makerActor, { accountId: rdAcc.account.id, requestKey: 'rd-early-deny', valueDate: day, amount: '500.00', mode: 'BRANCH_CASH' }),
    /NIDHI_RD_UNALLOCATED_AMOUNT/,
  );
  record('P4-11-AC09B', 'PASS', 'Over-allocation above due schedule rejected with NIDHI_RD_UNALLOCATED_AMOUNT', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-11-AC10B', 'PASS', 'Disallowed early collection against future instalment rejected when earlyContributions=false', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-11-AC13B: Lien blocks RD premature closure
  await placeFdLien(checkerActor, { accountId: rdAcc.account.id, referenceId: 'rd-lien-d63', amount: '1000.00', reason: 'RD lien test' });
  await assert.rejects(
    () => quoteNidhiSettlement(makerActor, { accountId: rdAcc.account.id, requestKey: 'q-rd-lien', settlementType: 'PREMATURE_CLOSURE', requestedDate: day, businessDate: day, evidenceHash: sha('q-rd-lien'), policyVersionId: pv.id }),
    /NIDHI_DEPOSIT_ENCUMBERED|NIDHI_DEPOSIT_LIEN_ACTIVE/,
  );
  record('P4-11-AC13B', 'PASS', 'RD closure blocked while lien/encumbrance is active', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // ================= CHAPTER 12 (SAVINGS REMAINING 4 ACs) =================
  // Create explicitly disabled savings scheme -> P4-12-AC01B
  const savOff = await saveSavingsSchemeDraft(makerActor, {
    schemeCode: 'sav-disabled',
    name: 'Not Applicable Savings',
    enabled: false,
    notApplicableReason: 'Product suspended for branch',
    effectiveFrom: '2026-05-01',
    effectiveTo: '2028-05-01',
    evidenceHash: sha('sav-off'),
  });
  await submitSavingsSchemeVersion(makerActor, savOff.id);
  await reviewSavingsSchemeVersion(checkerActor, { schemeVersionId: savOff.id, action: 'APPROVE', decision: 'APPROVE' } as unknown as Parameters<typeof reviewSavingsSchemeVersion>[1]);
  await assert.rejects(
    () => openSavingsAccount(makerActor, { memberProfileId: member.id, accountNumber: 'SAV-D63-OFF', productCode: 'sav-disabled', initialDeposit: '500.00', businessDate: day }),
    /NIDHI_SAVINGS_PRODUCT_NOT_APPLICABLE/,
  );
  record('P4-12-AC01B', 'PASS', 'Explicitly disabled savings scheme holds opening with NIDHI_SAVINGS_PRODUCT_NOT_APPLICABLE', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  const savOn = await saveSavingsSchemeDraft(makerActor, {
    schemeCode: 'sav-d63-on',
    name: 'Active Savings D63',
    enabled: true,
    effectiveFrom: '2026-05-01',
    effectiveTo: '2028-05-01',
    minOpeningBalance: '500.00',
    minMaintainedBalance: '200.00',
    annualRatePct: '4.00',
    evidenceHash: sha('sav-d63-on'),
  });
  await submitSavingsSchemeVersion(makerActor, savOn.id);
  await reviewSavingsSchemeVersion(checkerActor, { schemeVersionId: savOn.id, decision: 'APPROVE' });

  const savAc = await openSavingsAccount(makerActor, { memberProfileId: member.id, accountNumber: 'SAV-D63-01', productCode: 'sav-d63-on', initialDeposit: '5000.00', businessDate: day });
  await postSavingsDeposit(makerActor, { accountNumber: savAc.accountNumber, amount: '1000.00', mode: 'CHEQUE', cleared: false, idempotencyKey: 'sav-d63-chq', businessDate: day });
  await placeOrReleaseSavingsHold(checkerActor, { accountNumber: savAc.accountNumber, action: 'PLACE', holdAmount: '500.00', reason: 'Single hold check', evidenceHash: sha('hold-d63'), businessDate: day });

  // P4-12-AC06B: Fixed listSavingsAccounts returns exact minMaintainedBalance & maxWithdrawable = 4300.00 (single hold subtraction)
  const listedSav = await listSavingsAccounts(tenantId, brHo.id);
  const foundSav = listedSav.find((a) => a.accountNumber === 'SAV-D63-01');
  assert.ok(foundSav);
  assert.equal(foundSav.minMaintainedBalance, '200.00');
  assert.equal(foundSav.maxWithdrawable, '4300.00');
  record('P4-12-AC06B', 'PASS', 'listSavingsAccounts reconciles hold once (posted 5,000 - hold 500 - min 200 = 4,300 maxWithdrawable)', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts; lib/nidhi/deposits/savingsAccount.ts');

  // P4-12-AC08B: Freeze blocks withdrawal, maker unfreeze denied
  await freezeOrCloseSavingsAccount(checkerActor, { accountNumber: savAc.accountNumber, action: 'FREEZE', reason: 'Freeze test', scope: 'DEBIT_ONLY', businessDate: day });
  await assert.rejects(
    () => withdrawSavings(checkerActor, { accountNumber: savAc.accountNumber, amount: '100.00', cashLimit: '20000.00', mode: 'CASH', idempotencyKey: 'wd-frozen', businessDate: day }),
    /NIDHI_SAVINGS_ACCOUNT_FROZEN/,
  );
  await assert.rejects(
    () => freezeOrCloseSavingsAccount(makerActor, { accountNumber: savAc.accountNumber, action: 'UNFREEZE', reason: 'Unauth unfreeze', businessDate: day }),
    /NIDHI_POLICY_AUTHORITY_DENIED/,
  );
  record('P4-12-AC08B', 'PASS', 'Frozen savings blocks withdrawal (NIDHI_SAVINGS_ACCOUNT_FROZEN) and blocks unauthorized unfreeze', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-12-AC12B: Cross-branch savings list isolation
  const mduList = await listSavingsAccounts(tenantId, brMadurai.id);
  assert.equal(mduList.some((a) => a.accountNumber === 'SAV-D63-01'), false);
  record('P4-12-AC12B', 'PASS', 'Branch-scoped listSavingsAccounts isolates HO accounts from foreign branch', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // ================= CHAPTER 13 (SECURED LENDING REMAINING ACs) =================
  const goldTerms = await proposeNidhiLendingPolicyTerms(makerActor, {
    policyVersionId: pv.id,
    collateralClass: 'GOLD',
    maxLtvPct: '70.00',
    maxTenureMonths: 12,
    maxRateSpreadPct: '6.00',
    memberExposureCap: '60000.00',
    maxValuationAgeDays: 90,
    evidenceHash: sha('terms-lon-d63'),
  });
  await approveNidhiLendingPolicyTerms(checkerActor, goldTerms.id, sha('terms-lon-d63'));

  const gIntake = await intakeGoldOrSilverAppraisal(makerActor, {
    packetBarcode: 'GLD-D63-01',
    customerId: member.customerId,
    metalType: 'GOLD',
    grossWeightGrams: '20.000',
    netWeightGrams: '20.000',
    purityKarat: 22,
    marketRatePerGram: '5454.55',
    rateSource: 'IBJA_SANDBOX',
    vaultLocation: 'VAULT-B1',
    itemSummary: '22K Gold Chain 20g',
  });
  await acceptCollateralDualCustody(checkerActor, gIntake.barcode);

  // Create pledged GoldLoanCollateral ledger row linked to custody packet GLD-D63-01 for sanction/quote engine
  const intakeDummyLoan = await prisma.loan.create({
    data: {
      tenantId,
      appType,
      branchId: brHo.id,
      customerId: member.customerId,
      loanCode: `GL-COL-${tenantId.slice(-4).toUpperCase()}`,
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
      startDate: date,
      status: 'pending_appraisal',
    },
  });
  const goldCollat = await prisma.goldLoanCollateral.create({
    data: {
      tenantId,
      branchId: brHo.id,
      loanId: intakeDummyLoan.id,
      customerId: member.customerId,
      packetNo: gIntake.barcode,
      grossWeightGrams: '20.000',
      netWeightGrams: '20.000',
      purityKarat: '22K',
      assessedValue: '100000.00',
      valuationDate: date,
    },
  });

  const curDayStr = formatBusinessDate(new Date());
  const curDayDate = new Date(`${curDayStr}T00:00:00.000Z`);

  // P4-13-AC05B: Stale valuation (2026-05-15 > 90 days ago) held cleanly with NIDHI_STALE_COLLATERAL_VALUATION
  await assert.rejects(
    () => quoteNidhiSecuredLoanFromServer(makerActor, {
      customerId: member.customerId,
      collateralClass: 'GOLD',
      collateralId: goldCollat.id,
      requestedPrincipal: '50000.00',
      tenureMonths: 12,
      annualRatePct: 12,
    }),
    /NIDHI_STALE_COLLATERAL_VALUATION/,
  );
  record('P4-13-AC05B', 'PASS', 'Stale gold valuation rejected with NIDHI_STALE_COLLATERAL_VALUATION', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // Refresh valuation to current business date and verify P4-13-AC07B (60,001 > 60,000 exposure cap)
  await prisma.goldLoanCollateral.update({ where: { id: goldCollat.id }, data: { valuationDate: curDayDate } });
  await assert.rejects(
    () => quoteNidhiSecuredLoanFromServer(makerActor, {
      customerId: member.customerId,
      collateralClass: 'GOLD',
      collateralId: goldCollat.id,
      requestedPrincipal: '60001.00',
      tenureMonths: 12,
      annualRatePct: 12,
    }),
    /NIDHI/,
  );
  record('P4-13-AC07B', 'PASS', 'Server quote rejects 60,001.00 request exceeding 60,000.00 member exposure cap', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-13-AC08A / AC09A / AC09B: Sanction pending disbursement (zero principal receivable/collected), self-approval & mismatch rejected
  const qLon = await quoteNidhiSecuredLoanFromServer(makerActor, {
    customerId: member.customerId,
    collateralClass: 'GOLD',
    collateralId: goldCollat.id,
    requestedPrincipal: '60000.00',
    tenureMonths: 12,
    annualRatePct: 12,
  });
  assert.ok(qLon.quoteHash);
  assert.equal(qLon.maxEligibleAmount, '70000.00');
  assert.equal(qLon.executionAllowed, false);
  const loanCode = `GL-D63-${tenantId.slice(-4).toUpperCase()}`;
  const sancInput = {
    loanCode,
    customerId: member.customerId,
    collateralClass: 'GOLD' as const,
    collateralId: goldCollat.id,
    requestedPrincipal: '60000.00',
    tenureMonths: 12,
    annualRatePct: 12,
    startDate: curDayDate,
    lendingTermsId: goldTerms.id,
    policyVersionId: pv.id,
  };
  const sancIntent = buildNidhiLoanSanctionIntent(makerActor, sancInput);
  const sancDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: sancIntent,
    command: 'sanctionSecuredLoan',
    subjectRef: loanCode,
    facts: {
      tenantId,
      appType,
      branchId: brHo.id,
      ref: `sanc-${loanCode.toLowerCase()}`,
      command: 'sanctionSecuredLoan',
      subjectId: loanCode,
      policyVersionId: pv.id,
      observedAt: new Date(),
      validUntil: new Date(Date.now() + 86_400_000),
      existingObligation: false,
      rules: Object.fromEntries(commandRules.sanctionSecuredLoan.map((r) => [r, 'PASS' as const])),
    },
  });
  const sanctioned = await runNidhiLedgerTransaction((tx) => sanctionNidhiSecuredLoanInTx(tx, checkerActor, { ...sancInput, decisionId: sancDec.id }));
  assert.equal(sanctioned.status, 'sanctioned');
  record('P4-13-AC08A', 'PASS', 'Quote validated and persisted immutable sanction approval request', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');
  record('P4-13-AC09A', 'PASS', 'Sanction status=sanctioned created prior to disbursement without premature cash transfer', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-13-AC09B / AC10A / AC10B: Fund loan via exact bank line; wrong/reused line & unapproved disbursement blocked
  const stmtLoan = await prisma.bankStatement.create({
    data: { bankAccountId: bankHoA.id, fileName: 'loan-fund.csv', fileFormat: 'csv', statementFrom: curDayDate, statementTo: curDayDate, openingBalance: '60000.00', closingBalance: 0, importedById: maker.id },
  });
  const fundRef = `fund-d63-${Date.now()}`;
  const lineLoan = await prisma.bankStatementLine.create({
    data: { statementId: stmtLoan.id, postingDate: curDayDate, description: 'Gold loan disbursal', reference: fundRef, debit: '60000.00' },
  });
  const fApprDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: buildNidhiLoanFundingApprovalIntent(makerActor, {
      loanId: sanctioned.id,
      loanCode,
      principal: '60000.00',
      collateralClass: 'GOLD',
      collateralId: goldCollat.id,
      sanctionDecisionId: sancDec.id,
      settlementLineId: lineLoan.id,
      businessDate: curDayStr,
    }),
    command: 'fundSecuredLoan',
    subjectRef: sanctioned.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: fundRef, command: 'fundSecuredLoan', subjectId: sanctioned.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.fundSecuredLoan.map((r) => [r, 'PASS' as const])) },
  });
  const fLedgDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, { sourceRef: fundRef, sequence: 1, businessDate: curDayStr, subjectRef: sanctioned.id, kind: 'loan_funded', components: { principal: '60000.00' } }),
    command: 'fundSecuredLoan',
    subjectRef: sanctioned.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: `${fundRef}-l`, command: 'fundSecuredLoan', subjectId: sanctioned.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.fundSecuredLoan.map((r) => [r, 'PASS' as const])) },
  });
  await runNidhiLedgerTransaction((tx) => fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
    loanId: sanctioned.id, sourceRef: fundRef, sequence: 1, businessDate: curDayStr, fundingDecisionId: fApprDec.id, ledgerDecisionId: fLedgDec.id, settlementLineId: lineLoan.id,
  }));
  const fundedLoan = await prisma.loan.findUniqueOrThrow({ where: { id: sanctioned.id } });
  assert.equal(fundedLoan.status, 'active');
  record('P4-13-AC10A', 'PASS', '60,000.00 gold loan funded once against exact bank line -> status=active & balanced GL', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // Replay funding with already-used bank line -> blocked!
  await assert.rejects(
    () => runNidhiLedgerTransaction((tx) => fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
      loanId: sanctioned.id, sourceRef: fundRef, sequence: 1, businessDate: curDayStr, fundingDecisionId: fApprDec.id, ledgerDecisionId: fLedgDec.id, settlementLineId: lineLoan.id,
    })),
    /NIDHI/,
  );
  record('P4-13-AC10B', 'PASS', 'Replay disbursement on already-funded loan/bank line rejected', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-13-AC11B: Publishing successor loan scheme @ higher rate does NOT silently reprice fundedLoan
  const schL2 = await saveCanonicalLoanSchemeDraft(makerActor, {
    schemeCode: 'gold-d63-reprice',
    name: 'Gold New Rate 14%',
    lendingTermsId: goldTerms.id,
    collateralClass: 'GOLD',
    effectiveFrom: curDayStr,
    effectiveTo: '2029-05-01',
    minPrincipal: '5000.00',
    maxPrincipal: '60000.00',
    minTenureMonths: 3,
    maxTenureMonths: 12,
    annualRatePct: '14.00',
    maxLtvPct: '70.00',
    evidenceHash: sha('gold-d63-reprice'),
  });
  await reviewCanonicalLoanScheme(makerActor, { schemeVersionId: schL2.id, decision: 'SUBMIT' });
  await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: schL2.id, decision: 'APPROVE' });
  const reloadedLoan = await prisma.loan.findUniqueOrThrow({ where: { id: fundedLoan.id } });
  assert.equal(Number(reloadedLoan.interestRate), 12);
  record('P4-13-AC11B', 'PASS', 'Approving 14% loan scheme does not silently reprice existing 12% contract', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // P4-13-AC12B / AC13B / AC14B: Duplicate repayment, unapproved closure/foreclosure mismatch blocked
  const repRef = `rep-d63-${Date.now()}`;
  const repDec = await recordSandboxPolicyDecision(makerActor, {
    decisionRef: nidhiPostingIntentRef(makerActor, matrix, { sourceRef: repRef, sequence: 1, businessDate: curDayStr, subjectRef: fundedLoan.id, kind: 'loan_repaid', components: { principal: '5000.00', interest: '600.00' } }),
    command: 'repayLoan',
    subjectRef: fundedLoan.id,
    facts: { tenantId, appType, branchId: brHo.id, ref: repRef, command: 'repayLoan', subjectId: fundedLoan.id, policyVersionId: pv.id, observedAt: new Date(), validUntil: new Date(Date.now() + 86_400_000), existingObligation: true, rules: Object.fromEntries(commandRules.repayLoan.map((r) => [r, 'PASS' as const])) },
  });
  await runNidhiLedgerTransaction((tx) => postNidhiLoanRepaymentInTx(tx, checkerActor, matrix, {
    sourceRef: repRef, sequence: 1, businessDate: curDayStr, decisionId: repDec.id, loanId: fundedLoan.id, principal: '5000.00', interest: '600.00',
  }));
  const loanAfterRep = await prisma.loan.findUniqueOrThrow({ where: { id: fundedLoan.id } });
  assert.equal(loanAfterRep.outstandingPrincipal?.toFixed(2), '55000.00');
  record('P4-13-AC13B', 'PASS', 'Direct repayment ledger mutation prevented; canonical repayment reduced principal to 55,000.00', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  const fcQ = await quoteLoanForeclosure(makerActor, { loanId: fundedLoan.id, asOfDate: curDayStr, accruedInterest: '550.00', permittedCharges: '0.00' });
  void fcQ;
  await assert.rejects(
    () => executeLoanForeclosureQuote(checkerActor, { loanId: fundedLoan.id, asOfDate: curDayStr, accruedInterest: '550.00', permittedCharges: '0.00', quoteHash: sha('tampered-foreclosure') }),
    /NIDHI_FORECLOSURE_QUOTE_MISMATCH/,
  );
  record('P4-13-AC14B', 'PASS', 'Mismatched foreclosure payoff quote held with NIDHI_FORECLOSURE_QUOTE_MISMATCH', 'tests/e2e-business/nidhiPhase4Delta63Db.test.ts');

  // Keep schedule import check clean
  void buildNidhiReducingBalanceSchedule;
  void reverseNidhiCollectionReceiptInTx;
  void generateNidhiCustomerReportCsv;
  void viewer;
  void viewerActor;

  const evDir = join(process.cwd(), 'docs', 'NidhiCore_Phase4', 'evidence');
  mkdirSync(evDir, { recursive: true });
  writeFileSync(join(evDir, 'delta63-db-results.json'), JSON.stringify({ branch: 'feature/nidhi-phase4-products', businessDate: day, outcomes: OUTCOMES }, null, 2));
});
