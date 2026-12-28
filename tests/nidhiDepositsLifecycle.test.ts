import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  buildWorkbookRdChartInput,
  evaluateChartRowsAgainstEngine,
  parseCsvChartText,
} from '../lib/nidhi/deposits/chartImport';
import { calculateDepositPreview } from '../lib/nidhi/deposits/calculation';
import {
  evaluateRule14ReadinessRow,
  normalizeMoneyDecimalInput,
  normalizeRatePctInput,
} from '../lib/nidhi/deposits/policyRevisions';
import {
  exclusiveEndToInclusiveThrough,
  getDepositRateBandDiagnostics,
  inclusiveThroughToExclusiveEnd,
  schemeBuilderDraftSchema,
} from '../lib/nidhi/deposits/schemeBuilder';
import { DepositDecimal, depositTerms, validateDepositTerms } from '../lib/nidhi/deposits/terms';

test('FD & RD Deposit Lifecycle Pure Calculation & Governance Rules (DEP-AC)', async (t) => {
  await t.test('DEP-AC016 / Rule 13(6): enforces lock-in >= 3m, no-interest < 6m, >= 2% penalty reduction', () => {
    const limits = {
      minimumFdMonths: 6,
      minimumRdMonths: 12,
      maximumMonths: 60,
      maximumRate: new DepositDecimal('12.00'),
    };
    const base = {
      currency: 'INR' as const,
      minimumMonths: 12,
      maximumMonths: 36,
      minimumAmount: '1000.00',
      maximumAmount: '500000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '9.500000' }],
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
      closurePolicyRef: 'cls-rule-13-6',
      taxPolicyRef: 'tax-v1',
      disclosureVersionRef: 'disc-v1',
    };

    assert.throws(
      () => validateDepositTerms('FD', depositTerms.parse({
        ...base,
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'a'.repeat(64),
          prematureClosure: { minLockInMonths: 2, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 36, annualRate: '7.50' }] },
        },
      }), limits),
      /NIDHI_DEPOSIT_CLOSURE_RULE_INVALID/,
    );
    assert.throws(
      () => validateDepositTerms('FD', depositTerms.parse({
        ...base,
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'a'.repeat(64),
          prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 5, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 36, annualRate: '7.50' }] },
        },
      }), limits),
      /NIDHI_DEPOSIT_CLOSURE_RULE_INVALID/,
    );
    assert.throws(
      () => validateDepositTerms('FD', depositTerms.parse({
        ...base,
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'a'.repeat(64),
          prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '1.50', elapsedRates: [{ fromMonths: 6, toMonths: 36, annualRate: '7.50' }] },
        },
      }), limits),
      /NIDHI_DEPOSIT_CLOSURE_RULE_INVALID/,
    );
    // Positive elapsed rate before 6 months is strictly rejected (fixes legacy workbook flaw)
    assert.throws(
      () => validateDepositTerms('FD', depositTerms.parse({
        ...base,
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'a'.repeat(64),
          prematureClosure: {
            minLockInMonths: 3,
            noInterestBeforeMonths: 6,
            penaltyRateReductionPct: '2.00',
            elapsedRates: [{ fromMonths: 1, toMonths: 3, annualRate: '2.55' }],
          },
        },
      }), limits),
      /NIDHI_DEPOSIT_CLOSURE_RATE_INVALID/,
    );

    const valid = depositTerms.parse({
      ...base,
      settlementPolicy: {
        taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
        evidenceHash: 'a'.repeat(64),
        prematureClosure: {
          minLockInMonths: 3,
          noInterestBeforeMonths: 6,
          penaltyRateReductionPct: '2.00',
          elapsedRates: [{ fromMonths: 6, toMonths: 36, annualRate: '7.50' }],
        },
      },
    });
    validateDepositTerms('FD', valid, limits);
    assert.equal(valid.settlementPolicy?.prematureClosure?.minLockInMonths, 3);
  });

  await t.test('CLIENT_CUSTOM_SLAB premature closure mode supports client early-exit chart while enforcing slab integrity', () => {
    const limits = {
      minimumFdMonths: 6,
      minimumRdMonths: 12,
      maximumMonths: 60,
      maximumRate: new DepositDecimal('12.00'),
    };
    const base = {
      currency: 'INR' as const,
      minimumMonths: 12,
      maximumMonths: 36,
      minimumAmount: '1000.00',
      maximumAmount: '500000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '10.250000' }],
      calculation: 'SIMPLE_ACTUAL_365' as const,
      rounding: 'HALF_UP' as const,
      contributionFrequency: 'LUMP_SUM' as const,
      firstContribution: 'OPENING' as const,
      payoutFrequency: 'MONTHLY' as const,
      monthEnd: 'CLAMP' as const,
      calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE' as const, contributionHolidays: 'INCLUDE' as const },
      partialContributions: false,
      earlyContributions: false,
      lateContributions: false,
      closurePolicyRef: 'cls-client-custom-1025',
      taxPolicyRef: 'tax-v1',
      disclosureVersionRef: 'disc-v1',
    };

    const customValid = depositTerms.parse({
      ...base,
      settlementPolicy: {
        taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
        evidenceHash: 'b'.repeat(64),
        prematureClosure: {
          policyMode: 'CLIENT_CUSTOM_SLAB',
          minLockInMonths: 1,
          noInterestBeforeMonths: 1,
          penaltyRateReductionPct: '0.00',
          elapsedRates: [
            { fromMonths: 1, toMonths: 3, annualRate: '2.55' },
            { fromMonths: 4, toMonths: 6, annualRate: '5.10' },
            { fromMonths: 7, toMonths: 9, annualRate: '7.65' },
            { fromMonths: 10, toMonths: 12, annualRate: '8.25' },
          ],
        },
      },
    });
    validateDepositTerms('FD', customValid, limits);
    assert.equal(customValid.settlementPolicy?.prematureClosure?.policyMode, 'CLIENT_CUSTOM_SLAB');

    // Overlapping integer month bounds (e.g. 1-3 and 3-6) are strictly rejected.
    assert.throws(
      () => validateDepositTerms('FD', depositTerms.parse({
        ...base,
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'b'.repeat(64),
          prematureClosure: {
            policyMode: 'CLIENT_CUSTOM_SLAB',
            minLockInMonths: 1,
            noInterestBeforeMonths: 1,
            penaltyRateReductionPct: '0.00',
            elapsedRates: [
              { fromMonths: 1, toMonths: 3, annualRate: '2.55' },
              { fromMonths: 3, toMonths: 6, annualRate: '5.10' },
            ],
          },
        },
      }), limits),
      /NIDHI_DEPOSIT_CLOSURE_RATE_INVALID/,
    );

    // Empty elapsedRates is rejected in CLIENT_CUSTOM_SLAB mode.
    assert.throws(
      () => validateDepositTerms('FD', depositTerms.parse({
        ...base,
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'b'.repeat(64),
          prematureClosure: {
            policyMode: 'CLIENT_CUSTOM_SLAB',
            minLockInMonths: 1,
            noInterestBeforeMonths: 1,
            penaltyRateReductionPct: '0.00',
            elapsedRates: [],
          },
        },
      }), limits),
      /NIDHI_DEPOSIT_CLOSURE_RATE_INVALID/,
    );

    // Slab rate exceeding maximumRate is rejected.
    assert.throws(
      () => validateDepositTerms('FD', depositTerms.parse({
        ...base,
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'b'.repeat(64),
          prematureClosure: {
            policyMode: 'CLIENT_CUSTOM_SLAB',
            minLockInMonths: 1,
            noInterestBeforeMonths: 1,
            penaltyRateReductionPct: '0.00',
            elapsedRates: [{ fromMonths: 1, toMonths: 3, annualRate: '13.00' }],
          },
        },
      }), limits),
      /NIDHI_DEPOSIT_CLOSURE_RATE_INVALID/,
    );

    // lock-in > noInterestBeforeMonths is still rejected.
    assert.throws(
      () => validateDepositTerms('FD', depositTerms.parse({
        ...base,
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'b'.repeat(64),
          prematureClosure: {
            policyMode: 'CLIENT_CUSTOM_SLAB',
            minLockInMonths: 4,
            noInterestBeforeMonths: 2,
            penaltyRateReductionPct: '0.00',
            elapsedRates: [{ fromMonths: 1, toMonths: 3, annualRate: '2.55' }],
          },
        },
      }), limits),
      /NIDHI_DEPOSIT_CLOSURE_RULE_INVALID/,
    );
  });

  await t.test('DEP-AC015 & DEP-AC027: FD Monthly EQUAL_MONTHS, Quarterly COMPOUND, allowedTenures & increment', () => {
    const monthlyFdTerms = depositTerms.parse({
      currency: 'INR',
      minimumMonths: 12,
      maximumMonths: 12,
      allowedTenures: [12],
      minimumAmount: '10000.00',
      maximumAmount: '1000000.00',
      amountIncrement: '5000.00',
      rateBands: [{ minMonths: 12, maxMonths: 12, minAmount: '10000.00', maxAmount: '1000000.00', annualRate: '10.250000' }],
      calculation: 'SIMPLE_EQUAL_MONTHS',
      rounding: 'HALF_UP',
      contributionFrequency: 'LUMP_SUM',
      firstContribution: 'OPENING',
      payoutFrequency: 'MONTHLY',
      monthEnd: 'CLAMP',
      calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
      partialContributions: false,
      earlyContributions: false,
      lateContributions: false,
      closurePolicyRef: 'cls-rule-13-6',
      taxPolicyRef: 'tax-v1',
      disclosureVersionRef: 'disc-v1',
    });

    const fdPreview = calculateDepositPreview(monthlyFdTerms, {
      openedOn: '2026-12-14',
      tenureMonths: 12,
      amount: '100000.00',
    });
    assert.equal(fdPreview.grossInterest, '10250.00');
    assert.equal(fdPreview.payouts.length, 12);
    assert.equal(fdPreview.payouts[0].grossInterest, '854.17');

    assert.throws(
      () => calculateDepositPreview(monthlyFdTerms, { openedOn: '2026-12-14', tenureMonths: 24, amount: '100000.00' }),
      /NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS/,
    );
    assert.throws(
      () => calculateDepositPreview(monthlyFdTerms, { openedOn: '2026-12-14', tenureMonths: 12, amount: '12345.00' }),
      /NIDHI_DEPOSIT_QUOTE_OUTSIDE_TERMS/,
    );

    const compoundTerms = depositTerms.parse({
      ...monthlyFdTerms,
      allowedTenures: [12, 24],
      maximumMonths: 24,
      rateBands: [{ minMonths: 12, maxMonths: 24, minAmount: '10000.00', maxAmount: '1000000.00', annualRate: '9.000000' }],
      calculation: 'COMPOUND_QUARTERLY_ACTUAL_365',
      payoutFrequency: 'MATURITY',
    });
    const compoundPreview = calculateDepositPreview(compoundTerms, {
      openedOn: '2026-01-01',
      tenureMonths: 12,
      amount: '100000.00',
    });
    assert.ok(Number(compoundPreview.grossInterest) > 9000);
    assert.equal(compoundPreview.plannedPrincipal, '100000.00');
  });

  await t.test('DEP-AC014 / DEP-AC018: Scheme builder inclusive/exclusive dates, rate band diagnostics & decimals', () => {
    assert.equal(inclusiveThroughToExclusiveEnd('2027-12-31'), '2028-01-01');
    assert.equal(exclusiveEndToInclusiveThrough('2028-01-01'), '2027-12-31');

    assert.equal(normalizeRatePctInput('10.25'), '10.250000');
    assert.equal(normalizeMoneyDecimalInput('25,00,000.5'), '2500000.50');

    const draft = schemeBuilderDraftSchema.parse({
      code: 'rd-std-01',
      name: 'Standard RD 12/24/36',
      kind: 'RD',
      versionCode: 'v1',
      effectiveFrom: '2026-12-01',
      effectiveThrough: '2027-12-31',
      terms: {
        currency: 'INR',
        minimumMonths: 12,
        maximumMonths: 36,
        allowedTenures: [12, 24, 36],
        minimumAmount: '100.00',
        maximumAmount: '20000.00',
        amountIncrement: '100.00',
        rateBands: [
          { minMonths: 12, maxMonths: 12, minAmount: '100.00', maxAmount: '20000.00', annualRate: '9.000000' },
          { minMonths: 24, maxMonths: 24, minAmount: '100.00', maxAmount: '20000.00', annualRate: '10.000000' },
          { minMonths: 36, maxMonths: 36, minAmount: '100.00', maxAmount: '20000.00', annualRate: '11.000000' },
        ],
        calculation: 'SIMPLE_ACTUAL_365',
        rounding: 'HALF_UP',
        contributionFrequency: 'MONTHLY',
        firstContribution: 'OPENING',
        payoutFrequency: 'MATURITY',
        monthEnd: 'CLAMP',
        calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
        partialContributions: false,
        earlyContributions: false,
        lateContributions: true,
        graceDays: 5,
        lateFeeRatePct: '0.00',
        maturityInstructionDefault: 'PAYOUT_TO_BANK',
        autoRenewOptIn: false,
        closurePolicyRef: 'cls-rule-13-6',
        taxPolicyRef: 'tax-v1',
        disclosureVersionRef: 'disc-v1',
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
          evidenceHash: 'a'.repeat(64),
          prematureClosure: {
            minLockInMonths: 3,
            noInterestBeforeMonths: 6,
            penaltyRateReductionPct: '2.00',
            elapsedRates: [{ fromMonths: 6, toMonths: 36, annualRate: '7.00' }],
          },
        },
      },
    });
    const diag = getDepositRateBandDiagnostics(
      draft.terms.minimumAmount,
      draft.terms.maximumAmount,
      draft.terms.allowedTenures ?? [12, 24, 36],
      draft.terms.rateBands,
    );
    assert.equal(diag.valid, true);
    assert.equal(diag.issues.length, 0);
  });

  await t.test('DEP-AC017 / DEP-AC058: 39-cell RD chart engine variance comparison & anomaly quarantine', () => {
    const input = buildWorkbookRdChartInput('2026-12-14');
    assert.equal(input.rows.length, 39);
    const result = evaluateChartRowsAgainstEngine(input);
    assert.equal(result.cells.length, 39);
    assert.equal(result.varianceRows, 39);
    assert.ok(result.exceptions.some((e) => e.code === 'RD_REGISTER_MATURITY_BELOW_CONTRIBUTIONS'));
    assert.ok(result.exceptions.some((e) => e.code === 'FD_CHRONOLOGY_MISMATCH'));

    const csvParsed = parseCsvChartText(
      'amount,tenure,rate,maturity\n1000,12,9%,12600\n1000,24,10%,26640',
      '2026-12-14',
    );
    assert.equal(csvParsed.cells.length, 2);
  });

  await t.test('DEP-AC012: Loan Schemes removed from Deposits UI and hosted in Lending UI', () => {
    assert.equal(existsSync('app/nidhi/app/deposits/CustomerDepositProducts.tsx'), false);
    const setupSrc = readFileSync('app/nidhi/app/deposits/DepositSetupWorkspace.tsx', 'utf8');
    assert.ok(!setupSrc.includes('proposeLoanScheme'));
    const lendingSrc = readFileSync('app/nidhi/app/lending/CustomerLendingClient.tsx', 'utf8');
    assert.ok(lendingSrc.includes('LoanSchemeV2Modal'));
    assert.ok(lendingSrc.includes('reviewCanonicalLoanScheme'));
    assert.ok(!lendingSrc.includes("command: 'proposeLoanScheme'"));
  });

  await t.test('RULE_14_RESERVE readiness fails on non-compliant inputs even when approved row exists', () => {
    const baseStatutory = {
      effectiveFromIso: '2026-12-01',
      effectiveToIso: '2026-12-31',
      approvedReserveReferenceDateIso: '2026-10-31',
      eligibleUnencumberedReserve: '500000.00',
      evidenceHash: 'a'.repeat(64),
      sourceDocumentRef: 'CA-CERT-SANDBOX-01',
    };
    const baseInput = {
      businessDateIso: '2026-12-15',
      expectedRule14RefDate: '2026-10-31',
      statutoryInput: baseStatutory,
      referenceDeposits: '4000000.00',
      currentDeposits: '4000000.00',
      ledgerDeposits: '4000000.00',
      depositDiscrepancy: false,
      historicalDepositDiscrepancy: false,
    };

    const activeRow = evaluateRule14ReadinessRow(baseInput);
    assert.equal(activeRow.status, 'ACTIVE');

    const expiredRow = evaluateRule14ReadinessRow({
      ...baseInput,
      statutoryInput: { ...baseStatutory, effectiveToIso: '2026-12-10' },
    });
    assert.equal(expiredRow.status, 'NEEDS_RECONCILIATION');
    assert.match(expiredRow.observedValue, /does not cover 2026-12-15/);

    const wrongRefRow = evaluateRule14ReadinessRow({
      ...baseInput,
      statutoryInput: { ...baseStatutory, approvedReserveReferenceDateIso: '2026-12-15' },
    });
    assert.equal(wrongRefRow.status, 'NEEDS_RECONCILIATION');
    assert.match(wrongRefRow.observedValue, /!= expected 2026-10-31/);

    const shortfallRow = evaluateRule14ReadinessRow({
      ...baseInput,
      referenceDeposits: '6000000.00',
    });
    assert.equal(shortfallRow.status, 'NEEDS_RECONCILIATION');
    assert.match(shortfallRow.observedValue, /shortfall ₹100000\.00/);

    const ledgerMismatchRow = evaluateRule14ReadinessRow({
      ...baseInput,
      ledgerDeposits: '3900000.00',
      depositDiscrepancy: true,
    });
    assert.equal(ledgerMismatchRow.status, 'NEEDS_RECONCILIATION');
    assert.match(ledgerMismatchRow.observedValue, /mismatch/);

    const withCal = evaluateRule14ReadinessRow({
      ...baseInput,
      approvedWorkingDays: ['2026-10-30', '2026-10-31'],
      isSyntheticTraining: true,
    });
    assert.equal(withCal.rule14Details?.approvedWorkingDaysCalendar, true);
    assert.equal(withCal.rule14Details?.reserveExcess, '100000.00');
    assert.equal(withCal.rule14Details?.complianceResult, 'COMPLIANT');

    const applicabilitySrc = readFileSync('components/nidhi/regulatory/CompanyApplicabilityPanel.tsx', 'utf8');
    assert.ok(applicabilitySrc.includes('loadSyntheticTemplate'));
    assert.ok(applicabilitySrc.includes('accumulatedLosses'));
    assert.ok(applicabilitySrc.includes('intangibleAssets'));
    const setupSrc = readFileSync('app/nidhi/app/deposits/DepositSetupWorkspace.tsx', 'utf8');
    assert.ok(setupSrc.includes('renderReadinessAction(chk)'));
  });
});
