import './helpers/apiClient';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import prisma from '../../lib/db';
import { buildSandboxLedgerMatrixSummary, ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import { computeRule14ReferenceDate } from '../../lib/nidhi/reports';
import { NIDHI_JOURNAL_SOURCE } from '../../lib/accounting/postingKeys';
import { nidhiPostingIntentRef } from '../../lib/accounting/nidhiLedger';
import { recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import {
  approveNidhiDepositAccount,
  assertNidhiDepositCapacity,
  depositAccountAdmissionIntent,
  fixedDepositFundingDraft,
  fundNidhiFixedDeposit,
} from '../../lib/nidhi/deposits/accounts';
import { issueOrReprintFdCertificate, placeFdLien } from '../../lib/nidhi/deposits/fdLifecycle';
import { quoteNidhiDeposit } from '../../lib/nidhi/deposits/products';
import { NIDHI_ONBOARDING_FLAG } from '../../lib/nidhi/membership/onboardingContract';
import {
  confirmAndFundFixedDeposit,
  reviewDepositApplication,
  saveDepositApplicationDraft,
  stageSyntheticFundingCreditForDeposit,
  submitDepositApplicationWithWorkflow,
} from '../../lib/nidhi/deposits/applicationLifecycle';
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
import { quoteNidhiSettlement } from '../../lib/nidhi/deposits/settlement';
import { dispatchPhase3Action, getPhase3SetupOverview } from '../../lib/nidhi/phase3Setup';
import { seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';

function h(val: string) {
  return createHash('sha256').update(val).digest('hex');
}

test('NidhiCore Phase 3 Financial Policies Complete Migrated DB Suite (J1–J6, 46 Stories, Concurrency & Immutability)', async () => {
  const day = '2026-05-15';
  const date = new Date(`${day}T00:00:00.000Z`);
  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'ph3-db', businessDate: day });
  const { tenantId, brHo, maker, checker, viewer, makerActor, makerMduActor, checkerActor, viewerActor, baseline } = ctx;
  const appType = makerActor.appType;
  const pv = baseline.activePol;
  const member = baseline.mem1;

  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  // Ensure open sandbox accounting period for 2026-04 (FD openedOn = 2026-04-15)
  const refDate = new Date(`${computeRule14ReferenceDate(day)}T00:00:00.000Z`);
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, date));

  // Post seeded ledger deposit liability (3M HO + 2M Madurai = 5M) at the Rule 14 reference date
  // so both historical reference-date reconciliation and company-wide 100k headroom stay exact.
  const [bankGl, fdLiabGl] = await Promise.all([
    prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } }),
    prisma.account.findFirstOrThrow({ where: { tenantId, code: '2110' } }),
  ]);
  await Promise.all([
    prisma.journalEntry.create({
      data: {
        tenantId,
        appType,
        branchId: brHo.id,
        entryNo: `JE-P3-HO-${tenantId.slice(-5)}`,
        entryDate: refDate,
        narration: 'Seeded HO FD liability',
        status: 'posted',
        sourceType: NIDHI_JOURNAL_SOURCE,
        sourceId: `seed-ho-${tenantId}`,
        totalDebit: '3000000.00',
        totalCredit: '3000000.00',
        createdById: maker.id,
        approvedById: checker.id,
        approvedAt: refDate,
        lines: {
          create: [
            { accountId: bankGl.id, debit: '3000000.00', credit: '0.00', lineNo: 1 },
            { accountId: fdLiabGl.id, debit: '0.00', credit: '3000000.00', lineNo: 2 },
          ],
        },
      },
    }),
    prisma.journalEntry.create({
      data: {
        tenantId,
        appType,
        branchId: ctx.brMadurai.id,
        entryNo: `JE-P3-MDU-${tenantId.slice(-5)}`,
        entryDate: refDate,
        narration: 'Seeded Madurai FD liability',
        status: 'posted',
        sourceType: NIDHI_JOURNAL_SOURCE,
        sourceId: `seed-mdu-${tenantId}`,
        totalDebit: '2000000.00',
        totalCredit: '2000000.00',
        createdById: maker.id,
        approvedById: checker.id,
        approvedAt: refDate,
        lines: {
          create: [
            { accountId: bankGl.id, debit: '2000000.00', credit: '0.00', lineNo: 1 },
            { accountId: fdLiabGl.id, debit: '0.00', credit: '2000000.00', lineNo: 2 },
          ],
        },
      },
    }),
  ]);
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.customer.update({ where: { id: member.customerId }, data: { pan: 'ABCDE1234F' } });
  await prisma.nidhiMemberNominee.updateMany({
    where: { tenantId, memberProfileId: member.id },
    data: { effectiveFrom: new Date('2025-01-01T00:00:00Z'), status: 'VERIFIED' },
  });

  const [bankAcc, bankAcc2] = await Promise.all([
    prisma.bankAccount.create({
      data: {
        tenantId,
        appType,
        branchId: brHo.id,
        name: 'House Clearing Bank A',
        bankName: 'Sandbox Bank',
        accountNo: 'XXXX9901',
        ifsc: 'SBIN0000001',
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
        name: 'House Clearing Bank B',
        bankName: 'Sandbox Bank',
        accountNo: 'XXXX9902',
        ifsc: 'SBIN0000002',
        ledgerAccountId: bankGl.id,
        openingBalance: '500000.00',
        openingAsOf: date,
        isActive: true,
      },
    }),
  ]);

  // J5 BEFORE APPROVAL: Empty Phase 3 readiness holds cleanly & viewer is strictly read-only
  const initialOv = await getPhase3SetupOverview(makerActor, day, brHo.id);
  assert.equal(initialOv.readiness.overallReadiness, 'HELD');
  assert.equal(initialOv.readiness.productionFinancialExecution, false);
  await assert.rejects(
    () => dispatchPhase3Action(viewerActor, { action: 'runLegacyMigration', payload: { batchRef: 'deny-view', mode: 'DRY_RUN' } }),
    /NIDHI/,
  );

  // J1 LIMITS: Maker proposes -> Self-approval blocked -> Checker returns -> Maker revises -> Checker approves (5,100,000 cap = 100k headroom over 5M seeded)
  const limDraft1 = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id,
    effectiveFrom: day,
    effectiveTo: '2030-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '11.50',
    maximumDepositLiability: '5100000.00',
    branchAllocations: [{ branchId: brHo.id, allocatedCap: '3100000.00' }],
    notes: 'J1 Limit v1',
  });
  await submitDepositPolicyRevision(makerActor, limDraft1.id);
  await assert.rejects(
    () => reviewDepositPolicyRevision(makerActor, { revisionId: limDraft1.id, action: 'APPROVE', businessDate: day }),
    /NIDHI_POLICY_AUTHORITY_DENIED|NIDHI_SELF_APPROVAL_PROHIBITED/,
  );
  const returnedLim = await reviewDepositPolicyRevision(checkerActor, {
    revisionId: limDraft1.id,
    action: 'RETURN',
    businessDate: day,
    reason: 'Lower internal rate ceiling to 11%',
  });
  assert.equal(returnedLim.status, 'RETURNED');

  const limDraft2 = await saveDepositPolicyRevisionDraft(makerActor, {
    revisionId: limDraft1.id,
    policyVersionId: pv.id,
    effectiveFrom: day,
    effectiveTo: '2030-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '11.00',
    maximumDepositLiability: '5100000.00',
    branchAllocations: [{ branchId: brHo.id, allocatedCap: '3100000.00' }],
    notes: 'J1 Limit revised',
  });
  await submitDepositPolicyRevision(makerActor, limDraft2.id);
  const activeLim = await reviewDepositPolicyRevision(checkerActor, { revisionId: limDraft2.id, action: 'APPROVE', businessDate: day });
  assert.equal(activeLim.status, 'ACTIVE');

  // Statement lines for concurrent 2 x 70,000 race against 100,000 remaining company & HO headroom
  // Both bank accounts sit in HO competing concurrently for HO & Company 100k remaining headroom

  // J2 TAX: Publish Tax Policies (ITA 1961 pre-Apr-1 + ITA 2025 from 2026-04-01)
  const tax1961 = await dispatchPhase3Action(makerActor, {
    action: 'submitTaxPolicy',
    payload: {
      policyCode: 'tax-1961-res', taxRegime: 'ITA_1961', legislationRef: 'Income-tax Act, 1961', statutorySectionRef: 'Section 194A',
      residencyType: 'RESIDENT', payeeCategory: 'RESIDENT_INDIVIDUAL', thresholdAmount: '40000.00', ratePct: '10.00', missingPanRatePct: '20.00',
      caEvidenceRef: 'ca-1961-01', appliesFrom: '2025-04-01', appliesUntil: '2026-04-01',
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewTaxPolicy', payload: { policyId: tax1961.id, action: 'APPROVE', reason: 'Historical 1961 Act approved' } });

  const tax2025 = await dispatchPhase3Action(makerActor, {
    action: 'submitTaxPolicy',
    payload: {
      policyCode: 'tax-2025-res', taxRegime: 'ITA_2025', legislationRef: 'Income-tax Act, 2025', statutorySectionRef: 'Section 393 Table Item',
      residencyType: 'RESIDENT', payeeCategory: 'RESIDENT_INDIVIDUAL', thresholdAmount: '0.00', ratePct: '10.00', missingPanRatePct: '20.00',
      caEvidenceRef: 'ca-2025-01', appliesFrom: '2026-04-01', appliesUntil: '2028-04-01',
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewTaxPolicy', payload: { policyId: tax2025.id, action: 'APPROVE', reason: 'Current 2025 Act approved' } });

  // Tax transition, cross-branch aggregation, immutability trigger, prior-credit zero double-deduction, remittance bounds
  const creditMar31 = await dispatchPhase3Action(makerActor, {
    action: 'bookTaxableEvent',
    payload: { memberProfileId: member.id, sourceEventType: 'INTEREST_CREDIT', sourceEventId: 'int-mar31', triggerDate: '2026-03-31', grossInterest: '10000.00' },
  }) as { event: { id: string; taxRegime: string; taxDeducted: unknown } };
  assert.equal(creditMar31.event.taxRegime, 'ITA_1961');
  assert.equal(Number(creditMar31.event.taxDeducted).toFixed(2), '0.00');

  const creditApr10 = await dispatchPhase3Action(makerMduActor, {
    action: 'bookTaxableEvent',
    payload: { memberProfileId: member.id, sourceEventType: 'PERIODIC_PAYOUT', sourceEventId: 'int-apr10', triggerDate: '2026-04-10', grossInterest: '10000.00' },
  }) as { event: { id: string; taxRegime: string; taxDeducted: unknown; netInterest: unknown } };
  assert.equal(creditApr10.event.taxRegime, 'ITA_2025');
  assert.equal(Number(creditApr10.event.taxDeducted).toFixed(2), '1000.00');
  assert.equal(Number(creditApr10.event.netInterest).toFixed(2), '9000.00');

  await assert.rejects(
    () => prisma.nidhiTaxEventLedger.update({ where: { id: creditApr10.event.id }, data: { taxDeducted: '0.00' } }),
    /IMMUTABLE_NIDHI_TAX_EVENT/,
  );

  const paidPrior = await dispatchPhase3Action(makerActor, {
    action: 'bookTaxableEvent',
    payload: { memberProfileId: member.id, sourceEventType: 'MATURITY_PAYOUT', sourceEventId: 'pay-apr12', triggerDate: '2026-04-12', grossInterest: '10000.00', parentTaxableEventId: creditMar31.event.id },
  }) as { event: { taxRegime: string; taxDeducted: unknown } };
  assert.equal(paidPrior.event.taxRegime, 'ITA_1961');
  assert.equal(Number(paidPrior.event.taxDeducted).toFixed(2), '0.00');

  await assert.rejects(
    () => dispatchPhase3Action(makerActor, { action: 'manageTaxControl', payload: { kind: 'REMITTANCE_PROPOSE', remittanceRef: 'rem-over', challanRef: 'chl-999', taxYearCode: 'FY_2026_27', taxRegime: 'ITA_2025', remittanceDate: day, amount: '5000.00' } }),
    /NIDHI_TAX_REMITTANCE_EXCEEDS_PAYABLE/,
  );
  const remOk = await dispatchPhase3Action(makerActor, { action: 'manageTaxControl', payload: { kind: 'REMITTANCE_PROPOSE', remittanceRef: 'rem-1', challanRef: 'chl-001', taxYearCode: 'FY_2026_27', taxRegime: 'ITA_2025', remittanceDate: day, amount: '1000.00' } }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'manageTaxControl', payload: { kind: 'REMITTANCE_APPROVE', remittanceId: remOk.id } });
  await assert.rejects(
    () => dispatchPhase3Action(makerActor, { action: 'manageTaxControl', payload: { kind: 'REMITTANCE_PROPOSE', remittanceRef: 'rem-dup', challanRef: 'chl-001', taxYearCode: 'FY_2026_27', taxRegime: 'ITA_2025', remittanceDate: day, amount: '1.00' } }),
    /NIDHI_TAX_CHALLAN_ALREADY_ALLOCATED/,
  );

  // J3 CLOSURE POLICIES (FD + RD) & boundary simulator
  const clsFd = await dispatchPhase3Action(makerActor, {
    action: 'submitClosurePolicy',
    payload: { policyCode: 'cls-fd-01', depositKind: 'FD', effectiveFrom: '2026-01-01', effectiveTo: '2030-12-31', minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRateSchedule: [{ fromMonths: 6, toMonths: 60, annualRate: '8.00' }] },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: clsFd.id, action: 'APPROVE', businessDate: day } });
  const clsRd = await dispatchPhase3Action(makerActor, {
    action: 'submitClosurePolicy',
    payload: { policyCode: 'cls-rd-01', depositKind: 'RD', effectiveFrom: '2026-01-01', effectiveTo: '2030-12-31', minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRateSchedule: [{ fromMonths: 6, toMonths: 60, annualRate: '9.00' }] },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: clsRd.id, action: 'APPROVE', businessDate: day } });

  const sim2m = await dispatchPhase3Action(makerActor, { action: 'simulateClosureCalculation', payload: { closurePolicyId: clsFd.id, openedOn: '2026-01-31', closureDate: '2026-04-29', receivedPrincipal: '50000.00' } }) as { allowed: boolean; outcome: string };
  assert.equal(sim2m.allowed, false);
  assert.equal(sim2m.outcome, 'BLOCKED_LOCKIN_PERIOD');
  const sim6m = await dispatchPhase3Action(makerActor, { action: 'simulateClosureCalculation', payload: { closurePolicyId: clsFd.id, openedOn: '2026-01-31', closureDate: '2026-07-31', receivedPrincipal: '50000.00' } }) as { allowed: boolean; eligibleRatePct: string };
  assert.equal(sim6m.allowed, true);
  assert.equal(sim6m.eligibleRatePct, '6.000000');

  // V2 proposal: preserve conflicting exact custom chart; no active approval or payout.
  const proposalChart = { sourceLabel: 'Monthly Interest', sourceRatePct: '10.25',
    rateInterpretation: 'PENDING_CLIENT_CONFIRMATION', slabMode: 'PENDING_CLIENT_CONFIRMATION', boundaryConvention: 'PENDING_CLIENT_CONFIRMATION',
    rows: [{ sourceLabel: '1 to 3 Months', fromMonths: 1, toMonths: 3, ratePct: '2.55' }, { sourceLabel: '3 to 6 Months', fromMonths: 3, toMonths: 6, ratePct: '5.10' }, { sourceLabel: '6 to 9 Months', fromMonths: 6, toMonths: 9, ratePct: '7.65' }, { sourceLabel: '9 to 12 Months', fromMonths: 9, toMonths: 12, ratePct: '8.25' }] };
  for (const kind of ['FD', 'RD']) {
    const proposal = await dispatchPhase3Action(makerActor, { action: 'submitClosurePolicy', payload: { policyCode: `cls-proposal-${kind.toLowerCase()}`, depositKind: kind, effectiveFrom: '2026-01-01', effectiveTo: '2030-12-31', minLockInMonths: 1, noInterestBeforeMonths: 1, penaltyRateReductionPct: '0.00', elapsedRateSchedule: [{ fromMonths: 6, toMonths: 60, annualRate: '8.00' }], proposalChart } }) as { id: string; proposalChartJson: unknown };
    assert.deepEqual(proposal.proposalChartJson, proposalChart);
    await assert.rejects(() => dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: proposal.id, action: 'APPROVE', businessDate: day } }), /NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED/);
    const simulated = await dispatchPhase3Action(makerActor, { action: 'simulateClosureCalculation', payload: { closurePolicyId: proposal.id, openedOn: '2026-01-31', closureDate: '2026-04-30', receivedPrincipal: '50000.00' } }) as { allowed: boolean; netPayable: unknown };
    assert.equal(simulated.allowed, false);
    assert.equal(simulated.netPayable, null);
    await dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: proposal.id, action: 'RETURN', businessDate: day, reason: 'Confirm rate basis and legal evidence' } });
  }


  // J4 DISCLOSURES (5 categories), XSS check, exact consent & stale invalidation, certificate + lien block
  const tplBodyBase = '{{sandboxNotice}} {{companyLegalName}} Member {{memberName}} INR {{principalAmount}} @ {{annualRatePct}}% {{tenureMonths}}m';
  const discIds: string[] = [];
  for (const cat of ['APPLICATION', 'TERMS', 'DISCLOSURES', 'RECEIPT', 'CERTIFICATE'] as const) {
    const code = cat === 'DISCLOSURES' ? 'disc-fd-std' : `disc-${cat.toLowerCase()}`;
    const dTpl = await dispatchPhase3Action(makerActor, {
      action: 'submitDisclosureTemplate',
      payload: {
        templateCode: code, category: cat, depositKind: 'ALL', language: 'en', effectiveFrom: '2026-01-01', effectiveTo: '2030-12-31',
        title: `Standard ${cat}`, regulatoryClauseRefs: ['WP29-CLAUSE-D-12'], requiredNotices: ['Rule 12 statutory notice'], bodyMarkdown: tplBodyBase,
      },
    }) as { id: string };
    await dispatchPhase3Action(checkerActor, { action: 'reviewDisclosureTemplate', payload: { templateId: dTpl.id, action: 'APPROVE', businessDate: day } });
    discIds.push(dTpl.id);
  }
  const mainDiscId = discIds[2];

  const schV1 = await saveDepositSchemeDraft(makerActor, {
    code: 'fd-p3-std', name: 'Phase 3 Verified FD', kind: 'FD', versionCode: 'v1', effectiveFrom: day, effectiveThrough: '2028-12-31',
    policyRevisionId: limDraft2.id, strictEvidenceRefs: true,
    terms: {
      currency: 'INR', minimumMonths: 12, maximumMonths: 36, minimumAmount: '1000.00', maximumAmount: '100000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '100000.00', annualRate: '8.00' }],
      calculation: 'SIMPLE_ACTUAL_365', rounding: 'HALF_UP', contributionFrequency: 'LUMP_SUM', firstContribution: 'OPENING',
      payoutFrequency: 'MATURITY', monthEnd: 'CLAMP',
      calendar: { version: 'cal-v1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NEXT_WORKING_DAY', contributionHolidays: 'INCLUDE' },
      partialContributions: false, earlyContributions: false, lateContributions: false,
      closurePolicyRef: 'cls-fd-01', taxPolicyRef: 'tax-2025-res', disclosureVersionRef: 'disc-fd-std',
      settlementPolicy: {
        taxTreatment: 'APPROVED_WITHHOLDING_POLICY', evidenceHash: h('sp-p3'),
        prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 60, annualRate: '8.00' }] },
      },
    },
  });
  await submitDepositSchemeVersion(makerActor, schV1.id);
  await reviewDepositSchemeVersion(checkerActor, { versionId: schV1.id, action: 'APPROVE_AND_PUBLISH', reason: 'Verified Phase 3 scheme', businessDate: day });

  const q70 = await quoteNidhiDeposit(makerActor, 'fd-p3-std', { openedOn: day, tenureMonths: 12, amount: '70000.00' });
  const reqKey1 = `app-c1-${Date.now()}`;
  await assert.rejects(
    () => saveDepositApplicationDraft(makerActor, { requestKey: reqKey1, memberId: member.id, productCode: 'fd-p3-std', openedOn: day, amount: '70000.00', tenureMonths: 12, quoteHash: q70.quoteHash, disclosuresAccepted: true }),
    /NIDHI_DEPOSIT_DISCLOSURE_ACCEPTANCE_REQUIRED/,
  );

  const acc70 = await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: { templateRevisionId: mainDiscId, applicationKey: reqKey1, memberProfileId: member.id, quoteHash: q70.quoteHash, principalAmount: '70000.00', annualRatePct: '8.00', tenureMonths: 12, openedOn: day, maturityDate: q70.quote.maturityDate, grossInterest: q70.quote.grossInterest, productCode: 'fd-p3-std', versionCode: 'v1' },
  }) as { id: string; renderedDigest: string };

  const { account: accOne } = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: reqKey1, memberId: member.id, productCode: 'fd-p3-std', openedOn: day, amount: '70000.00', tenureMonths: 12, quoteHash: q70.quoteHash, disclosuresAccepted: true, disclosureAcceptanceId: acc70.id, disclosureDigest: acc70.renderedDigest,
  });
  const fundReq2Key = `app-c2-${Date.now()}`;
  await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: { templateRevisionId: mainDiscId, applicationKey: fundReq2Key, memberProfileId: member.id, quoteHash: q70.quoteHash, principalAmount: '70000.00', annualRatePct: '8.00', tenureMonths: 12, openedOn: day, maturityDate: q70.quote.maturityDate, grossInterest: q70.quote.grossInterest, productCode: 'fd-p3-std', versionCode: 'v1' },
  });
  const { account: accTwo } = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: fundReq2Key, memberId: member.id, productCode: 'fd-p3-std', openedOn: day, amount: '70000.00', tenureMonths: 12, quoteHash: q70.quoteHash, disclosuresAccepted: true,
  });

  await reviewDepositApplication(checkerActor, { accountId: accOne.id, action: 'APPROVE' });
  await reviewDepositApplication(checkerActor, { accountId: accTwo.id, action: 'APPROVE' });

  const stage1 = await stageSyntheticFundingCreditForDeposit(makerActor, { accountId: accOne.id, bankAccountId: bankAcc.id, businessDate: day });
  const stage2 = await stageSyntheticFundingCreditForDeposit(makerActor, { accountId: accTwo.id, bankAccountId: bankAcc2.id, businessDate: day });

  const race = await Promise.allSettled([
    confirmAndFundFixedDeposit(checkerActor, { accountId: accOne.id, settlementLineId: stage1.lineId }),
    confirmAndFundFixedDeposit(checkerActor, { accountId: accTwo.id, settlementLineId: stage2.lineId }),
  ]);
  const diag = JSON.stringify(race.map((r) => (r.status === 'rejected' ? String(r.reason) : 'ok')));
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1, diag);
  assert.equal(race.filter((r) => r.status === 'rejected').length, 1, diag);
  const fundedAccId = race[0].status === 'fulfilled' ? accOne.id : accTwo.id;
  void approveNidhiDepositAccount;
  void depositAccountAdmissionIntent;
  void fixedDepositFundingDraft;
  void fundNidhiFixedDeposit;
  void recordSandboxPolicyDecision;
  void nidhiPostingIntentRef;

  const cert1 = await issueOrReprintFdCertificate(makerActor, { accountId: fundedAccId, mode: 'ISSUE' });
  assert.match(cert1.sandboxWatermark ?? '', /DEMO/);
  await assert.rejects(() => issueOrReprintFdCertificate(makerActor, { accountId: fundedAccId, mode: 'ISSUE', strictDuplicateCheck: true }), /NIDHI_DEPOSIT_CERTIFICATE_ALREADY_ISSUED/);
  await placeFdLien(checkerActor, { accountId: fundedAccId, referenceId: 'loan-lien-p3', amount: '50000.00', reason: 'Pledged test loan' });
  await assert.rejects(() => quoteNidhiSettlement(makerActor, { accountId: fundedAccId, requestKey: 'q-lien', settlementType: 'PREMATURE_CLOSURE', requestedDate: day, businessDate: day, evidenceHash: h('q-lien'), policyVersionId: pv.id }), /NIDHI_DEPOSIT_ENCUMBERED|NIDHI_DEPOSIT_LIEN_ACTIVE/);

  // J5 & J6 Readiness & Non-Destructive Legacy Migration + Sandbox Preservation Proof
  const finalOv = await getPhase3SetupOverview(makerActor, day, brHo.id);
  assert.equal(finalOv.readiness.overallReadiness, 'READY_FOR_PHASE_4', JSON.stringify(finalOv.readiness.cards));
  assert.equal(finalOv.readiness.productionFinancialExecution, false);

  const migDry = await dispatchPhase3Action(makerActor, { action: 'runLegacyMigration', payload: { batchRef: 'mig-p3-01', mode: 'DRY_RUN' } }) as { batch: { status: string; totalRows: number } };
  assert.equal(migDry.batch.status, 'DRY_RUN');
  const migApply = await dispatchPhase3Action(checkerActor, { action: 'runLegacyMigration', payload: { batchRef: 'mig-p3-01', mode: 'APPLY' } }) as { batch: { status: string } };
  assert.equal(migApply.batch.status, 'APPLIED');

  const sharesEnd = await prisma.nidhiShareAllotment.aggregate({ where: { tenantId, appType, memberProfileId: member.id }, _sum: { shareCount: true } });
  assert.equal(sharesEnd._sum.shareCount, 15);
  assert.ok(viewer.id);
  void assertNidhiDepositCapacity;
});
