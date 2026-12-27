import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FEATURE_FLAG_KEYS,
  NIDHI_LOAN_V2_ACCRUAL_ACCOUNTING_FLAG,
  NIDHI_LOAN_V2_CASH_CHANNEL_FLAG,
  NIDHI_LOAN_V2_CHEQUE_CHANNEL_FLAG,
  NIDHI_LOAN_V2_EXTERNAL_ADAPTER_FLAG,
  NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG,
  NIDHI_LOAN_V2_PENALTIES_FLAG,
  NIDHI_LOAN_V2_PORTAL_CHANNEL_FLAG,
  NIDHI_LOAN_V2_UPI_CHANNEL_FLAG,
} from '../lib/features';
import { buildLoanV2ExposureReportFromSnapshot } from '../lib/nidhi/loanV2ExposureReport';
import {
  assertLegacyOriginationPermitted,
  evaluateLoanV2OriginationReadiness,
  resolveDraftGeneration,
  resolveLoanGenerationFromContract,
} from '../lib/nidhi/loanV2Readiness';
import {
  ALL_V2_BANK_RECEIPT_KINDS,
  ALL_V2_CASH_RECEIPT_KINDS,
  ALL_V2_LOAN_RECEIPT_KINDS,
  normalizeAndDedupeV2LoanReceipts,
  readV2LoanReceiptComponents,
} from '../lib/nidhi/loanV2ReceiptReader';
import {
  computeAccrualReceiptRecognition,
  computeLoanV2AccrualDelta,
} from '../lib/nidhi/loanV2Accrual';
import {
  allocateLoanV2ChargePayments,
  canCloseLoanWithCharges,
  previewLoanV2PenaltyAssessment,
  validateLoanV2ChargeWaiver,
} from '../lib/nidhi/loanV2Penalties';
import {
  computeMonthsInNpa,
  computeUnifiedNidhiNpaClassification,
  type NidhiNpaPolicyTable,
} from '../lib/nidhi/recoveryProvisioningRules';

test('Phase 0 exposure report: separates generations, detects discrepancies, never infers zero legacy from empty sandbox', () => {
  const empty = buildLoanV2ExposureReportFromSnapshot({
    asOfDate: '2026-12-27',
    tenantId: 't1',
    branchId: 'b1',
    loans: [],
    outstandingApprovals: 0,
    unmatchedBankLines: 0,
    activeDepositLiens: 0,
  });
  assert.equal(empty.portfolioStatus, 'EMPTY_SANDBOX_NO_EXPOSURE_INFERENCE');
  assert.equal(empty.readOnly, true);
  assert.equal(empty.repairsApplied, false);
  assert.equal(empty.hasDiscrepancies, false);

  const report = buildLoanV2ExposureReportFromSnapshot({
    asOfDate: '2026-12-27',
    tenantId: 't1',
    branchId: 'b1',
    loans: [
      {
        id: 'l-v2-ok',
        branchId: 'b1',
        status: 'active',
        outstandingPrincipal: '90000.00',
        secured: {
          schemeVersionId: 'sch-v2',
          quoteHash: 'a'.repeat(64),
          v2Contract: {},
          fundingEventId: 'ev-1',
          collateralReleaseStatus: 'ACTIVE',
          depositAccountId: 'fd-1',
        },
        contractValid: true,
        openingBalance: '100000.00',
        effectiveMovements: '-10000.00',
        calculatedInterest: '1200.00',
        glReceivable: '1000.00',
        recognizedIncome: '1000.00',
        suspendedInterest: '0.00',
        unappliedAmounts: '0.00',
        reversalsCount: 0,
        economicRevisionsCount: 1,
        unsettledChequesCount: 0,
        missingLinks: [],
      },
      {
        id: 'l-v2-bad',
        branchId: 'b1',
        status: 'overdue',
        outstandingPrincipal: '50000.00',
        secured: {
          schemeVersionId: 'sch-v2',
          quoteHash: 'b'.repeat(64),
          v2Contract: null,
          fundingEventId: null,
          collateralReleaseStatus: 'ACTIVE',
          depositAccountId: null,
        },
        contractValid: false,
        openingBalance: '50000.00',
        effectiveMovements: '500.00',
        calculatedInterest: '800.00',
        glReceivable: '0.00',
        recognizedIncome: '0.00',
        suspendedInterest: '200.00',
        unappliedAmounts: '50.00',
        reversalsCount: 1,
        economicRevisionsCount: 0,
        unsettledChequesCount: 1,
        missingLinks: ['MISSING_FUNDING_EVENT_LINK'],
      },
      {
        id: 'l-legacy',
        branchId: 'b1',
        status: 'active',
        outstandingPrincipal: '25000.00',
        secured: {
          schemeVersionId: null,
          quoteHash: 'c'.repeat(64),
          v2Contract: null,
          fundingEventId: 'ev-leg',
          collateralReleaseStatus: 'ACTIVE',
          depositAccountId: null,
        },
        contractValid: true,
        openingBalance: '25000.00',
        effectiveMovements: '0.00',
        calculatedInterest: '300.00',
        glReceivable: '0.00',
        recognizedIncome: '0.00',
        suspendedInterest: '0.00',
        unappliedAmounts: '0.00',
        reversalsCount: 0,
        economicRevisionsCount: 0,
        unsettledChequesCount: 0,
        missingLinks: [],
      },
    ],
    outstandingApprovals: 2,
    unmatchedBankLines: 3,
    activeDepositLiens: 1,
  });
  assert.equal(report.portfolioStatus, 'HAS_RECORDS');
  assert.equal(report.hasDiscrepancies, true);
  assert.equal(report.hasMalformedContracts, true);
  assert.equal(report.hasLegacyOpenObligations, true);
  assert.equal(report.discrepancies.length, 1);
  assert.equal(report.discrepancies[0].loanId, 'l-v2-bad');
  assert.equal(report.discrepancies[0].variance, '500.00');
  const v2Bucket = report.buckets.find((b) => b.generation === 'LOAN_V2')!;
  assert.equal(v2Bucket.malformedContracts, 1);
  assert.equal(v2Bucket.unsettledInstruments, 1);
  assert.equal(v2Bucket.economicRevisions, 1);
  assert.equal(v2Bucket.suspendedInterest, '200.00');
  assert.equal(v2Bucket.unappliedAmounts, '50.00');
});

test('Phase 1 feature flags, readiness matrix, draft binding, and no-fallback origination gate', async () => {
  for (const key of [
    NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG,
    NIDHI_LOAN_V2_ACCRUAL_ACCOUNTING_FLAG,
    NIDHI_LOAN_V2_PENALTIES_FLAG,
    NIDHI_LOAN_V2_UPI_CHANNEL_FLAG,
    NIDHI_LOAN_V2_CASH_CHANNEL_FLAG,
    NIDHI_LOAN_V2_CHEQUE_CHANNEL_FLAG,
    NIDHI_LOAN_V2_PORTAL_CHANNEL_FLAG,
    NIDHI_LOAN_V2_EXTERNAL_ADAPTER_FLAG,
  ]) {
    assert.ok(FEATURE_FLAG_KEYS.includes(key));
  }
  assert.notEqual(NIDHI_LOAN_V2_ONLY_ORIGINATION_FLAG, 'nidhi_v2_loan_origination');

  const ready = evaluateLoanV2OriginationReadiness({
    v2OnlyFlagEnabled: true,
    hasActiveReviewedScheme: true,
    hasApprovedLendingTerms: true,
    hasActivePolicyVersion: true,
    hasApprovedApplicabilityProfile: true,
    hasInterestIncomeAccountMapping: true,
    hasDistinctMakerAndChecker: true,
  });
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.reasons, []);

  const missing = evaluateLoanV2OriginationReadiness({
    v2OnlyFlagEnabled: false,
    hasActiveReviewedScheme: false,
    hasApprovedLendingTerms: false,
    hasActivePolicyVersion: true,
    hasApprovedApplicabilityProfile: false,
    hasInterestIncomeAccountMapping: false,
    hasDistinctMakerAndChecker: false,
  });
  assert.equal(missing.ready, false);
  assert.ok(missing.reasons.includes('NIDHI_V2_ONLY_FLAG_OFF'));
  assert.ok(missing.reasons.includes('NIDHI_V2_SCHEME_MISSING'));
  assert.ok(missing.reasons.includes('NIDHI_V2_TERMS_UNAPPROVED'));
  assert.ok(missing.reasons.includes('NIDHI_V2_APPLICABILITY_MISSING'));
  assert.ok(missing.reasons.includes('NIDHI_V2_POSTING_MAPPING_MISSING'));
  assert.ok(missing.reasons.includes('NIDHI_V2_AUTHORIZED_ROLES_MISSING'));

  assert.equal(resolveLoanGenerationFromContract({ schemeVersionId: 'sv-1' }), 'LOAN_V2');
  assert.equal(resolveLoanGenerationFromContract({ schemeVersionId: null }), 'LEGACY');
  assert.equal(resolveLoanGenerationFromContract(null), 'LEGACY');
  assert.throws(() => resolveDraftGeneration({ generation: 'LEGACY', schemeVersionId: null }), /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/);
  assert.equal(resolveDraftGeneration({ schemeVersionId: 'sv-1' }), 'LOAN_V2');
  assert.throws(() => resolveDraftGeneration({ generation: 'LOAN_V2', schemeVersionId: null }), /SCHEME_REQUIRED/);

  let flagValue: string | null = '0';
  const mockTx = {
    appSetting: {
      findUnique: async () => (flagValue === null ? null : { value: flagValue }),
    },
  } as unknown as Parameters<typeof assertLegacyOriginationPermitted>[0];

  // Legacy origination is permanently disabled regardless of the tenant flag.
  await assert.rejects(() => assertLegacyOriginationPermitted(mockTx, { tenantId: 't1' }), /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/);
  flagValue = '1';
  await assert.rejects(() => assertLegacyOriginationPermitted(mockTx, { tenantId: 't1' }), /NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED/);
  await assert.doesNotReject(() => assertLegacyOriginationPermitted(mockTx, { tenantId: 't1' }, { isExistingSanction: true }));
});

test('Phase 2 versioned receipt reader: multi-channel dedup, effective reversals, and bank/cash split', () => {
  assert.equal(ALL_V2_LOAN_RECEIPT_KINDS.length, 11);
  assert.equal(ALL_V2_BANK_RECEIPT_KINDS.length, 7);
  assert.equal(ALL_V2_CASH_RECEIPT_KINDS.length, 4);

  const comp = readV2LoanReceiptComponents([
    { component: 'principal', amount: '10000.00' },
    { component: 'interest', amount: '1000.00' },
    { component: 'penalty', amount: '250.00' },
    { component: 'fee', amount: '50.00' },
  ]);
  assert.equal(comp.principalAndInterestAmount, '11000.00');
  assert.equal(comp.totalAmount, '11300.00');

  const d1 = new Date('2026-12-01T00:00:00.000Z');
  const d2 = new Date('2026-12-10T00:00:00.000Z');
  const rows = [
    {
      id: 'ev-b',
      kind: 'loan_v2_upi_receipt',
      sequence: 2,
      businessDate: d2,
      allocation: [{ component: 'principal', amount: '500.00' }, { component: 'penalty', amount: '100.00' }],
    },
    {
      id: 'ev-b',
      kind: 'loan_v2_upi_receipt',
      sequence: 2,
      businessDate: d2,
      allocation: [{ component: 'principal', amount: '500.00' }, { component: 'penalty', amount: '100.00' }],
    },
    {
      id: 'ev-a',
      kind: 'loan_v2_bank_receipt',
      sequence: 1,
      businessDate: d1,
      allocation: [{ component: 'principal', amount: '1000.00' }, { component: 'interest', amount: '200.00' }],
      reversal: { id: 'rev-1', businessDate: d2 },
    },
    {
      id: 'ev-c',
      kind: 'loan_v2_accrual_branch_cash_receipt',
      sequence: 3,
      businessDate: d2,
      allocation: [{ component: 'principal', amount: '2000.00' }],
    },
    {
      id: 'ev-other',
      kind: 'loan_funded',
      sequence: 0,
      businessDate: d1,
      allocation: [{ component: 'principal', amount: '50000.00' }],
    },
  ];

  // As of d1, ev-a is still effective and d2 receipts are excluded.
  const asOfD1 = normalizeAndDedupeV2LoanReceipts(rows, { asOfDate: '2026-12-01' });
  assert.deepEqual(asOfD1.map((r) => r.id), ['ev-a']);

  // As of d2, ev-a is reversed, ev-b is deduplicated to once, ev-c is included with accrual flag.
  const asOfD2 = normalizeAndDedupeV2LoanReceipts(rows, { asOfDate: '2026-12-10' });
  assert.deepEqual(asOfD2.map((r) => r.id), ['ev-b', 'ev-c']);
  assert.equal(asOfD2[0].isBankEvidenceKind, true);
  assert.equal(asOfD2[0].isAccrualBasisKind, false);
  assert.equal(asOfD2[1].isBankEvidenceKind, false);
  assert.equal(asOfD2[1].isAccrualBasisKind, true);
});

test('Phase 3 accrual math: ₹11,000 receipt (₹10k principal + ₹1k accrued) books zero receipt income, partial/reversal/NPA/holds', () => {
  // Exact Phase 3 exit example
  const settled = computeAccrualReceiptRecognition({
    principalApplied: '10000.00',
    interestApplied: '1000.00',
    alreadyAccruedReceivable: '1000.00',
    basis: 'ACCRUAL_RECEIVABLE',
  });
  assert.equal(settled.principalReceivableCredit, '10000.00');
  assert.equal(settled.interestReceivableCredit, '1000.00');
  assert.equal(settled.totalReceivableCredits, '11000.00');
  assert.equal(settled.receiptInterestIncomeCredit, '0.00');
  assert.equal(settled.accrualCatchUpBeforeReceipt, '0.00');

  // Partial accrual catch-up on same-day settlement
  const partial = computeAccrualReceiptRecognition({
    principalApplied: '10000.00',
    interestApplied: '1000.00',
    alreadyAccruedReceivable: '600.00',
    basis: 'ACCRUAL_RECEIVABLE',
  });
  assert.equal(partial.accrualCatchUpBeforeReceipt, '400.00');
  assert.equal(partial.receiptInterestIncomeCredit, '0.00');

  // Direct-income basis keeps interest income on receipt with zero receivable clearing
  const direct = computeAccrualReceiptRecognition({
    principalApplied: '10000.00',
    interestApplied: '1000.00',
    alreadyAccruedReceivable: '0.00',
    basis: 'DIRECT_INCOME',
  });
  assert.equal(direct.interestReceivableCredit, '0.00');
  assert.equal(direct.receiptInterestIncomeCredit, '1000.00');

  // Accrual deltas: accrue, retry (0), hold on negative without approval, reversal with approval, NPA suspension, closed period
  const base = {
    loanId: 'loan-1',
    cutoffDate: '2026-12-27',
    periodStart: '2026-12-01',
    periodEnd: '2026-12-27',
    basis: 'ACCRUAL_RECEIVABLE' as const,
    sequence: 1,
    isPeriodOpen: true,
    isNpaSuspended: false,
  };
  const accrued = computeLoanV2AccrualDelta({ ...base, cumulativeEligibleInterest: '1000.00', previouslyRecognizedInterest: '600.00' });
  assert.equal(accrued.direction, 'ACCRUE');
  assert.equal(accrued.deltaAmount, '400.00');
  assert.equal(accrued.postingRequired, true);

  const retry = computeLoanV2AccrualDelta({ ...base, cumulativeEligibleInterest: '1000.00', previouslyRecognizedInterest: '1000.00' });
  assert.equal(retry.direction, 'NONE');
  assert.equal(retry.postingRequired, false);

  const heldNeg = computeLoanV2AccrualDelta({ ...base, cumulativeEligibleInterest: '800.00', previouslyRecognizedInterest: '1000.00' });
  assert.equal(heldNeg.status, 'HELD');
  assert.equal(heldNeg.postingRequired, false);

  const rev = computeLoanV2AccrualDelta({ ...base, cumulativeEligibleInterest: '800.00', previouslyRecognizedInterest: '1000.00', allowNegativeReversal: true });
  assert.equal(rev.direction, 'REVERSE');
  assert.equal(rev.deltaAmount, '200.00');
  assert.equal(rev.postingRequired, true);

  const npa = computeLoanV2AccrualDelta({ ...base, cumulativeEligibleInterest: '1500.00', previouslyRecognizedInterest: '1000.00', isNpaSuspended: true });
  assert.equal(npa.status, 'SUSPENDED');
  assert.equal(npa.postingRequired, false);

  const closed = computeLoanV2AccrualDelta({ ...base, cumulativeEligibleInterest: '1500.00', previouslyRecognizedInterest: '1000.00', isPeriodOpen: false });
  assert.equal(closed.status, 'HELD');
  assert.equal(closed.holdReason, 'CLOSED_PERIOD_REQUIRES_APPROVED_ADJUSTMENT');

  // Policy-driven NPA classifier with monthsInNpa, secured vs unsecured, income suspension & cure hold
  const policy: NidhiNpaPolicyTable = {
    policyRef: 'CA-2026-V1',
    npaDaysThreshold: 90,
    standardRatePct: '0.40',
    subStandardRatePct: '15.00',
    doubtful1MonthsThreshold: 12,
    doubtful1SecuredRatePct: '25.00',
    doubtful1UnsecuredRatePct: '100.00',
    doubtful2MonthsThreshold: 24,
    doubtful2SecuredRatePct: '40.00',
    doubtful2UnsecuredRatePct: '100.00',
    doubtful3MonthsThreshold: 36,
    doubtful3RatePct: '100.00',
    lossRatePct: '100.00',
    suspendIncomeOnNpa: true,
  };
  assert.equal(computeMonthsInNpa('2025-12-27', '2026-12-27'), 12);
  const d1Sec = computeUnifiedNidhiNpaClassification({
    daysPastDue: 460,
    monthsInNpa: 12,
    isSecured: true,
    outstandingPrincipal: '100000.00',
    policy,
    curePolicyHold: true,
  });
  assert.equal(d1Sec.assetClass, 'DOUBTFUL_1');
  assert.equal(d1Sec.provisionAmount, '25000.00');
  assert.equal(d1Sec.incomeSuspended, true);
  assert.equal(d1Sec.curePolicyHold, true);

  const d1Unsec = computeUnifiedNidhiNpaClassification({
    daysPastDue: 460,
    monthsInNpa: 12,
    isSecured: false,
    outstandingPrincipal: '100000.00',
    policy,
  });
  assert.equal(d1Unsec.provisionAmount, '100000.00');
});

test('Phase 4 penalty/fee rules: preview, grace, caps, duplicate, unsigned, partial, stale, excess, waiver, closure', () => {
  // Unsigned disabled
  assert.throws(() =>
    previewLoanV2PenaltyAssessment({
      loanId: 'l1',
      chargeKind: 'FEE',
      sourceRuleRef: 'fee-1',
      basisAmount: '10000.00',
      rawChargeAmount: '250.00',
      daysPastDue: 20,
      valueDate: '2026-12-27',
      existingSourceRuleRefs: [],
      policy: { authorized: false, graceDays: 5, maxCapAmount: null, accountingBasis: 'ACCRUAL_RECEIVABLE', allowWaiver: true },
    }), /UNSIGNED_DISABLED/);

  // Within grace period -> not eligible, posted=false
  const grace = previewLoanV2PenaltyAssessment({
    loanId: 'l1',
    chargeKind: 'PENALTY',
    sourceRuleRef: 'pen-grace',
    basisAmount: '10000.00',
    rawChargeAmount: '500.00',
    daysPastDue: 5,
    valueDate: '2026-12-27',
    existingSourceRuleRefs: [],
    policy: { authorized: true, graceDays: 5, maxCapAmount: '250.00', accountingBasis: 'ACCRUAL_RECEIVABLE', allowWaiver: true },
  });
  assert.equal(grace.eligible, false);
  assert.equal(grace.posted, false);

  // Cap applied + duplicate blocked
  const capped = previewLoanV2PenaltyAssessment({
    loanId: 'l1',
    chargeKind: 'PENALTY',
    sourceRuleRef: 'pen-1',
    basisAmount: '10000.00',
    rawChargeAmount: '500.00',
    daysPastDue: 15,
    valueDate: '2026-12-27',
    existingSourceRuleRefs: [],
    policy: { authorized: true, graceDays: 5, maxCapAmount: '250.00', accountingBasis: 'ACCRUAL_RECEIVABLE', allowWaiver: true },
  });
  assert.equal(capped.eligible, true);
  assert.equal(capped.assessedAmount, '250.00');
  assert.equal(capped.posted, false);
  assert.throws(() =>
    previewLoanV2PenaltyAssessment({
      loanId: 'l1',
      chargeKind: 'PENALTY',
      sourceRuleRef: 'pen-1',
      basisAmount: '10000.00',
      rawChargeAmount: '500.00',
      daysPastDue: 15,
      valueDate: '2026-12-27',
      existingSourceRuleRefs: ['pen-1'],
      policy: { authorized: true, graceDays: 5, maxCapAmount: '250.00', accountingBasis: 'ACCRUAL_RECEIVABLE', allowWaiver: true },
    }), /DUPLICATE/);

  const ob1 = {
    id: 'ob-1',
    loanId: 'l1',
    chargeKind: 'PENALTY' as const,
    sourceRuleRef: 'pen-1',
    assessedAmount: '250.00',
    paidAmount: '0.00',
    waivedAmount: '0.00',
    reversedAmount: '0.00',
    status: 'ASSESSED' as const,
    version: 1,
    valueDate: '2026-12-27',
  };

  // Partial payment under accrual basis -> credits penalty_receivable only
  const partial = allocateLoanV2ChargePayments({
    obligations: [ob1],
    selections: [{ obligationId: 'ob-1', expectedVersion: 1, amount: '100.00' }],
    grossChargeBudget: '100.00',
    accountingBasis: 'ACCRUAL_RECEIVABLE',
  });
  assert.equal(partial.lines[0].nextStatus, 'PARTIAL');
  assert.equal(partial.lines[0].creditTarget, 'penalty_receivable');

  // Stale version & unallocated excess rejected
  assert.throws(() =>
    allocateLoanV2ChargePayments({
      obligations: [ob1],
      selections: [{ obligationId: 'ob-1', expectedVersion: 2, amount: '100.00' }],
      grossChargeBudget: '100.00',
      accountingBasis: 'ACCRUAL_RECEIVABLE',
    }), /STALE_VERSION/);
  assert.throws(() =>
    allocateLoanV2ChargePayments({
      obligations: [ob1],
      selections: [{ obligationId: 'ob-1', expectedVersion: 1, amount: '100.00' }],
      grossChargeBudget: '150.00',
      accountingBasis: 'ACCRUAL_RECEIVABLE',
    }), /UNALLOCATED_EXCESS/);
  assert.throws(() =>
    allocateLoanV2ChargePayments({
      obligations: [ob1],
      selections: [{ obligationId: 'ob-1', expectedVersion: 1, amount: '300.00' }],
      grossChargeBudget: '300.00',
      accountingBasis: 'ACCRUAL_RECEIVABLE',
    }), /EXCESS_REJECTED/);

  // Direct-income basis credits penalty_income only
  const direct = allocateLoanV2ChargePayments({
    obligations: [ob1],
    selections: [{ obligationId: 'ob-1', expectedVersion: 1, amount: '250.00' }],
    grossChargeBudget: '250.00',
    accountingBasis: 'DIRECT_INCOME',
  });
  assert.equal(direct.lines[0].nextStatus, 'PAID');
  assert.equal(direct.lines[0].creditTarget, 'penalty_income');

  // Self-approval waiver rejected; separate checker accepted
  assert.throws(() =>
    validateLoanV2ChargeWaiver({
      obligation: ob1,
      waiverAmount: '100.00',
      makerId: 'u1',
      checkerId: 'u1',
      policy: { allowWaiver: true },
    }), /SELF_APPROVAL/);
  const waived = validateLoanV2ChargeWaiver({
    obligation: ob1,
    waiverAmount: '250.00',
    makerId: 'u1',
    checkerId: 'u2',
    policy: { allowWaiver: true },
  });
  assert.equal(waived.nextStatus, 'WAIVED');

  // Closure guard blocks unresolved charge unless exact amount is covered
  assert.equal(canCloseLoanWithCharges({ obligations: [ob1] }).ok, false);
  assert.equal(
    canCloseLoanWithCharges({
      obligations: [ob1],
      coveredObligationIds: new Set(['ob-1']),
      grossSettlementAmounts: new Map([['ob-1', '250.00']]),
    }).ok,
    true,
  );
  assert.equal(
    canCloseLoanWithCharges({
      obligations: [ob1],
      coveredObligationIds: new Set(['ob-1']),
      grossSettlementAmounts: new Map([['ob-1', '200.00']]),
    }).ok,
    false,
  );
});
