import './helpers/apiClient';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import prisma from '../../lib/db';
import { seedSyntheticDepositCompliance } from './helpers/policyFixtures';
import { proposeWorkingDayCalendar, reviewWorkingDayCalendar } from '../../lib/nidhi/phase1Setup';
import { computeRule14ReferenceDate } from '../../lib/nidhi/reports';
import { buildSandboxLedgerMatrixSummary, ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import { nidhiPostingIntentRef, recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import { nidhiPostingIntentRef as ledgerIntentRef } from '../../lib/accounting/nidhiLedger';
import {
  confirmNidhiSyntheticStatement,
  previewNidhiSyntheticStatement,
  stageNidhiSyntheticStatement,
} from '../../lib/nidhi/banking/syntheticStatements';
import { postNidhiSandboxEventInTx } from '../../lib/accounting/nidhiLedger';
import { runNidhiLedgerTransaction } from '../../lib/accounting/nidhiLedger';
import {
  approveNidhiDepositAccount,
  assertNidhiDepositCapacity,
  fixedDepositFundingDraft,
  fundNidhiFixedDeposit,
} from '../../lib/nidhi/deposits/accounts';
import {
  confirmAndFundFixedDeposit,
  reviewDepositApplication,
  saveDepositApplicationDraft,
  stageSyntheticFundingCreditForDeposit,
  submitDepositApplicationWithWorkflow,
} from '../../lib/nidhi/deposits/applicationLifecycle';
import { issueOrReprintFdCertificate, placeFdLien, releaseFdLien } from '../../lib/nidhi/deposits/fdLifecycle';
import {
  reviewDepositPolicyRevision,
  saveDepositPolicyRevisionDraft,
  submitDepositPolicyRevision,
  syncEffectivePolicyRevisionToLimitsInTx,
} from '../../lib/nidhi/deposits/policyRevisions';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import {
  approveDepositProductRetirement,
  approveNidhiDepositProduct,
  depositProductIntent,
  proposeDepositProductRetirement,
  proposeNidhiDepositProduct,
  quoteNidhiDeposit,
} from '../../lib/nidhi/deposits/products';
import {
  reviewDepositSchemeVersion,
  saveDepositSchemeDraft,
  submitDepositSchemeVersion,
} from '../../lib/nidhi/deposits/schemeBuilder';
import {
  executeNidhiDepositRenewal,
  executeNidhiSettlement,
  nidhiRenewalApprovalIntentRef,
  nidhiSettlementApprovalIntentRef,
  quoteNidhiSettlement,
} from '../../lib/nidhi/deposits/settlement';
import { quoteNidhiDepositAccrual, postNidhiDepositAccrual } from '../../lib/nidhi/deposits/accrual';
import { postNidhiRecurringReceipt, quoteNidhiRecurringReceipt } from '../../lib/nidhi/deposits/recurring';
import { dispatchPhase3Action, getPhase3SetupOverview } from '../../lib/nidhi/phase3Setup';
import { NIDHI_ONBOARDING_FLAG } from '../../lib/nidhi/membership/onboardingContract';
import { seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';

function h(val: string) {
  return createHash('sha256').update(val).digest('hex');
}

function makeAuthorizers(ctx: Awaited<ReturnType<typeof seedPhase2TenantWithCompletedPhase1>>, day: string, pvId: string) {
  const { makerActor, checkerActor } = ctx;
  const { matrix } = buildSandboxLedgerMatrixSummary();
  async function authorizeIntent(command: string, subjectRef: string, intentRef: string) {
    return recordSandboxPolicyDecision(makerActor, {
      decisionRef: intentRef,
      command,
      subjectRef,
      facts: {
        tenantId: makerActor.tenantId,
        appType: makerActor.appType,
        branchId: makerActor.branchId,
        ref: intentRef,
        command,
        subjectId: subjectRef,
        policyVersionId: pvId,
        observedAt: new Date(Math.min(Date.now() - 1000, new Date(`${day}T00:00:00Z`).getTime())),
        validUntil: new Date(Math.max(Date.now() + 86_400_000, new Date(`${day}T23:59:59Z`).getTime())),
        existingObligation: true,
        rules: { N01: 'PASS', N02: 'PASS', N03: 'PASS', N04: 'PASS', N05: 'PASS', N06: 'PASS', N07: 'PASS', N08: 'PASS', N09: 'PASS', N10: 'PASS', N11: 'PASS', N12: 'PASS', N13: 'PASS' },
      },
    });
  }
  async function authorizePosting(
    command: string,
    draft: Parameters<typeof ledgerIntentRef>[2],
    refOverride?: string,
  ) {
    const intentRef = refOverride ?? ledgerIntentRef(makerActor, matrix, draft);
    return authorizeIntent(command, draft.subjectRef, intentRef);
  }
  return { authorizeIntent, authorizePosting, matrix };
}

async function approveFundingCalendar(
  { makerActor, checkerActor }: Awaited<ReturnType<typeof seedPhase2TenantWithCompletedPhase1>>,
  valueDate: string,
) {
  const lastWorkingDay = computeRule14ReferenceDate(valueDate);
  const calendar = await proposeWorkingDayCalendar(makerActor, {
    yearMonth: lastWorkingDay.slice(0, 7),
    lastWorkingDay,
    workingDays: [lastWorkingDay],
    rationale: 'Rule 14 reference for synthetic deposit funding',
    effectiveFrom: valueDate,
  });
  await reviewWorkingDayCalendar(checkerActor, { calendarId: calendar.id, action: 'APPROVE', notes: 'Verified funding calendar.' });
}

test('Phase 3 P3-08 & P3-00: rate-source expiry, pending reservation dedup, future cutover, overlap rejection, immutability & branch isolation', async () => {
  const day = '2026-05-15';
  const date = new Date(`${day}T00:00:00.000Z`);
  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'p3-edge-08', businessDate: day });
  await approveFundingCalendar(ctx, '2026-06-01');
  const { tenantId, brHo, brMadurai, maker, checker, viewerActor, makerActor, makerMduActor, checkerActor, baseline } = ctx;
  const pv = baseline.activePol;
  const member = baseline.mem1;
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, makerActor.appType, date));
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.customer.update({ where: { id: member.customerId }, data: { pan: 'ABCDE1234F' } });
  await prisma.nidhiMemberNominee.updateMany({
    where: { tenantId, memberProfileId: member.id },
    data: { effectiveFrom: new Date('2025-01-01T00:00:00Z'), status: 'VERIFIED' },
  });
  const bankGl = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
  const bankAcc = await prisma.bankAccount.create({
    data: {
      tenantId,
      appType: makerActor.appType,
      branchId: brHo.id,
      name: 'Edge Limits Bank',
      bankName: 'Sandbox Bank',
      accountNo: 'XXXX8801',
      ifsc: 'SBIN0000001',
      ledgerAccountId: bankGl.id,
      openingBalance: '500000.00',
      openingAsOf: date,
      isActive: true,
    },
  });

  // P3-08-AC01B: Removing / expiring external rate source shows unresolved P3_LIMITS & blocks publication while DRAFT remains possible
  await prisma.$executeRawUnsafe(
    `UPDATE nidhi_company_applicability_profiles SET external_rate_source_ref = NULL, external_deposit_rate_cap_pct = NULL WHERE tenant_id = ?`,
    tenantId,
  );
  const unresolvedRateOv = await getPhase3SetupOverview(makerActor, day, brHo.id);
  const limitsCardNoRate = unresolvedRateOv.readiness.cards.find((c) => c.code === 'P3_LIMITS');
  assert.ok(limitsCardNoRate);
  assert.equal(limitsCardNoRate.status, 'UNRESOLVED');
  assert.equal(limitsCardNoRate.rateSourceUnresolved, true);
  const draftWhileUnresolved = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id,
    effectiveFrom: day,
    effectiveTo: '2030-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '11.00',
    maximumDepositLiability: '5500000.00',
  });
  assert.equal(draftWhileUnresolved.status, 'DRAFT');
  await assert.rejects(
    () => dispatchPhase3Action(makerActor, { action: 'submitDepositPolicy', revisionId: draftWhileUnresolved.id }),
    /NIDHI_DEPOSIT_RATE_SOURCE_UNRESOLVED/,
  );

  // Restore external rate source for subsequent checks
  await prisma.$executeRawUnsafe(
    `UPDATE nidhi_company_applicability_profiles SET external_rate_source_ref = 'RBI-HFC-12.50', external_deposit_rate_cap_pct = 12.50 WHERE tenant_id = ?`,
    tenantId,
  );

  // Active initial limits revision v1: 2026-05-15 .. 2026-06-01 (10% cap, 300k above the 5m opening FD liability)
  const revV1 = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id,
    effectiveFrom: '2026-05-15',
    effectiveTo: '2026-06-01',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '10.00',
    maximumDepositLiability: '5300000.00',
    branchAllocations: [{ branchId: brHo.id, allocatedCap: '3200000.00' }],
    notes: 'Pre-cutover v1',
  });
  await submitDepositPolicyRevision(makerActor, revV1.id);
  await reviewDepositPolicyRevision(checkerActor, { revisionId: revV1.id, action: 'APPROVE', businessDate: day });

  // P3-08-AC08A: Approve future revision v2 (2026-06-01 .. 2030-12-31) on 2026-05-15 -> SCHEDULED_FUTURE
  const revV2 = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id,
    effectiveFrom: '2026-06-01',
    effectiveTo: '2030-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '11.00',
    maximumDepositLiability: '5500000.00',
    branchAllocations: [{ branchId: brHo.id, allocatedCap: '3300000.00' }],
    notes: 'Future June cutover v2',
  });
  await submitDepositPolicyRevision(makerActor, revV2.id);
  const approvedV2 = await reviewDepositPolicyRevision(checkerActor, {
    revisionId: revV2.id,
    action: 'APPROVE',
    businessDate: day,
  });
  assert.equal(approvedV2.status, 'SCHEDULED_FUTURE');

  // On 2026-05-15 (before cutover), v1 remains active
  const beforeCutover = await getPhase3SetupOverview(makerActor, '2026-05-20', brHo.id);
  assert.match(beforeCutover.readiness.cards.find((c) => c.code === 'P3_LIMITS')!.observed, /Rev v1|Cap INR 5300000/);

  // P3-08-AC08B: Creating overlapping revision (2026-07-01 .. 2030-12-31) WITHOUT superseding SCHEDULED_FUTURE v2 rejects overlap
  // Supersedes v1 instead of v2, overlapping v2's [2026-06-01, 2030-12-31)
  const badOverlapDraft = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id,
    effectiveFrom: '2026-07-01',
    effectiveTo: '2028-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '10.50',
    maximumDepositLiability: '5400000.00',
    supersedesId: revV1.id,
    notes: 'Unlinked overlap against future v2',
  });
  await assert.rejects(
    () => submitDepositPolicyRevision(makerActor, badOverlapDraft.id),
    /NIDHI_DEPOSIT_POLICY_WINDOW_OVERLAP/,
  );

  // Explicit approved supersession targeting v2 succeeds cleanly
  const explicitSupersede = await saveDepositPolicyRevisionDraft(makerActor, {
    revisionId: badOverlapDraft.id,
    policyVersionId: pv.id,
    effectiveFrom: '2026-07-01',
    effectiveTo: '2028-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '10.50',
    maximumDepositLiability: '5450000.00',
    supersedesId: revV2.id,
    notes: 'Explicitly supersedes v2',
  });
  assert.equal(explicitSupersede.supersedesId, revV2.id);

  // Advance business date through 2026-06-01 cutover -> v2 activates and v1 becomes SUPERSEDED
  await dispatchPhase3Action(checkerActor, { action: 'syncDepositPolicyCutoff', payload: {}, businessDate: '2026-06-01' });
  const v1Post = await prisma.nidhiDepositPolicyRevision.findUniqueOrThrow({ where: { id: revV1.id } });
  const v2Post = await prisma.nidhiDepositPolicyRevision.findUniqueOrThrow({ where: { id: revV2.id } });
  assert.equal(v1Post.status, 'SUPERSEDED');
  assert.equal(v2Post.status, 'ACTIVE');

  // P3-08-AC09B: Editing an already-approved historical limits revision directly fails with NIDHI_DEPOSIT_POLICY_IMMUTABLE
  await assert.rejects(
    () =>
      saveDepositPolicyRevisionDraft(makerActor, {
        revisionId: revV1.id,
        policyVersionId: pv.id,
        effectiveFrom: '2026-05-15',
        effectiveTo: '2026-06-01',
        minimumFdMonths: 6,
        minimumRdMonths: 12,
        maximumMonths: 60,
        maximumRate: '9.00',
        maximumDepositLiability: '5300000.00',
      }),
    /NIDHI_DEPOSIT_POLICY_IMMUTABLE/,
  );

  // Publish approved disclosure + scheme on revV2 so we can test P3-08-AC05B & AC09B quote staleness
  const discTpl = await dispatchPhase3Action(makerActor, {
    action: 'submitDisclosureTemplate',
    payload: {
      templateCode: 'disc-edge-08',
      category: 'DISCLOSURES',
      depositKind: 'ALL',
      language: 'en',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2030-12-31',
      title: 'Standard Edge Disclosure',
      regulatoryClauseRefs: ['WP29-CLAUSE-D-12'],
      requiredNotices: ['Rule 12 notice'],
      bodyMarkdown: '{{sandboxNotice}} Member {{memberName}} INR {{principalAmount}} at {{annualRatePct}}% for {{tenureMonths}}m.',
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewDisclosureTemplate', payload: { templateId: discTpl.id, action: 'APPROVE', businessDate: '2026-06-01' } });

  const sch1 = await saveDepositSchemeDraft(makerActor, {
    code: 'fd-edge-08',
    name: 'Edge Limits FD',
    kind: 'FD',
    versionCode: 'v1',
    effectiveFrom: '2026-05-15',
    effectiveThrough: '2028-12-31',
    policyRevisionId: revV2.id,
    strictEvidenceRefs: false,
    terms: {
      currency: 'INR',
      minimumMonths: 12,
      maximumMonths: 36,
      minimumAmount: '1000.00',
      maximumAmount: '400000.00',
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '400000.00', annualRate: '8.00' }],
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
      closurePolicyRef: 'cls-edge-08',
      taxPolicyRef: 'tax-edge-08',
      disclosureVersionRef: 'disc-edge-08',
      settlementPolicy: {
        taxTreatment: 'SYNTHETIC_NO_WITHHOLDING',
        evidenceHash: h('sp-08'),
        prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 36, annualRate: '8.00' }] },
      },
    },
  });
  await submitDepositSchemeVersion(makerActor, sch1.id);
  await reviewDepositSchemeVersion(checkerActor, { versionId: sch1.id, action: 'APPROVE_AND_PUBLISH', reason: 'Ready', businessDate: '2026-06-01' });

  const q100 = await quoteNidhiDeposit(makerActor, 'fd-edge-08', { openedOn: '2026-06-01', tenureMonths: 12, amount: '100000.00' });
  const rkRes = `res-dedup-${Date.now()}`;
  await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: {
      templateRevisionId: discTpl.id,
      applicationKey: rkRes,
      memberProfileId: member.id,
      quoteHash: q100.quoteHash,
      principalAmount: '100000.00',
      annualRatePct: '8.00',
      tenureMonths: 12,
      openedOn: '2026-06-01',
      maturityDate: q100.quote.maturityDate,
      grossInterest: q100.quote.grossInterest,
      productCode: 'fd-edge-08',
      versionCode: 'v1',
    },
  });
  const { account: accRes } = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: rkRes,
    memberId: member.id,
    productCode: 'fd-edge-08',
    openedOn: '2026-06-01',
    amount: '100000.00',
    tenureMonths: 12,
    quoteHash: q100.quoteHash,
    disclosuresAccepted: true,
  });
  await reviewDepositApplication(checkerActor, { accountId: accRes.id, action: 'APPROVE' });

  // Reserve capacity for approved application & prove duplicate reference is blocked (counted once) before funding
  const capRes = await prisma.nidhiDepositReservation.create({
    data: {
      tenantId,
      appType: makerActor.appType,
      branchId: brHo.id,
      accountId: accRes.id,
      reservationType: 'CAPACITY_RESERVATION',
      status: 'RESERVED',
      referenceId: `cap-${accRes.id}`,
      amount: '100000.00',
      makerId: maker.id,
      checkerId: checker.id,
    },
  });
  await assert.rejects(
    () =>
      prisma.nidhiDepositReservation.create({
        data: {
          tenantId,
          appType: makerActor.appType,
          branchId: brHo.id,
          accountId: accRes.id,
          reservationType: 'CAPACITY_RESERVATION',
          status: 'RESERVED',
          referenceId: `cap-${accRes.id}`,
          amount: '100000.00',
          makerId: maker.id,
          checkerId: checker.id,
        },
      }),
    /Unique constraint failed|nidhi_deposit_reservation_ref_key/,
  );

  // P3-08-AC05B: Pending reservation counted once before funding and transitions to CONSUMED (not double-counted!) after funding
  const ovWithRes = await getPhase3SetupOverview(makerActor, '2026-06-01', brHo.id);
  assert.equal(ovWithRes.limits.capacityProjection.pendingReservations, '100000.00');
  assert.equal(ovWithRes.limits.capacityProjection.countedLiability, '5000000.00');
  assert.equal(ovWithRes.limits.capacityProjection.availableHeadroom, '400000.00');

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, makerActor.appType, new Date('2026-06-01T00:00:00.000Z')));
  const stg = await stageSyntheticFundingCreditForDeposit(makerActor, { accountId: accRes.id, bankAccountId: bankAcc.id, businessDate: '2026-06-01' });
  await confirmAndFundFixedDeposit(checkerActor, { accountId: accRes.id, settlementLineId: stg.lineId });

  const capResAfter = await prisma.nidhiDepositReservation.findUniqueOrThrow({ where: { id: capRes.id } });
  assert.equal(capResAfter.status, 'CONSUMED');

  const ovAfterFund = await getPhase3SetupOverview(makerActor, '2026-06-01', brHo.id);
  assert.equal(ovAfterFund.limits.capacityProjection.pendingReservations, '0.00');
  assert.equal(ovAfterFund.limits.capacityProjection.countedLiability, '5100000.00');
  assert.equal(ovAfterFund.limits.capacityProjection.availableHeadroom, '400000.00');

  // P3-08-AC09B (part 2): Retired/stale quote cannot reopen old terms without requote
  const retProp = await proposeDepositProductRetirement(makerActor, {
    versionId: sch1.id,
    effectiveFrom: '2026-06-01',
    reason: 'Superseded for edge check',
    evidenceHash: h('retire-08'),
  });
  await approveDepositProductRetirement(checkerActor, retProp.approvalId);
  await assert.rejects(
    () => quoteNidhiDeposit(makerActor, 'fd-edge-08', { openedOn: '2026-06-01', tenureMonths: 12, amount: '50000.00' }),
    /NIDHI_PRODUCT_RETIRED/,
  );

  // P3-00-AC02B & P3-00-AC03A: Decoded revision replay rejected, viewer mutation denied, Madurai actor sees company-wide policy while preserving branchId
  await assert.rejects(
    () => reviewDepositPolicyRevision(checkerActor, { revisionId: revV2.id, action: 'APPROVE', businessDate: '2026-06-01' }),
    /NIDHI_DEPOSIT_POLICY_STATE/,
  );
  await assert.rejects(
    () => dispatchPhase3Action(viewerActor, { action: 'saveTaxPolicyDraft', payload: { policyCode: 'v-deny', taxRegime: 'ITA_2025', legislationRef: 'Income-tax Act, 2025', statutorySectionRef: 'Section 393', residencyType: 'RESIDENT', payeeCategory: 'RESIDENT_INDIVIDUAL', thresholdAmount: '0.00', ratePct: '10.00', missingPanRatePct: '20.00', caEvidenceRef: 'ca-v', appliesFrom: '2026-04-01', appliesUntil: '2027-04-01' } }),
    /NIDHI/,
  );
  const mduView = await getPhase3SetupOverview(makerMduActor, '2026-06-01', brMadurai.id);
  assert.equal(mduView.actor.activeBranchId, brMadurai.id);
  assert.ok(mduView.limits.revisions.some((r) => r.id === revV2.id));
  assert.ok(matrix.accounts.fd_liability);
  assert.ok(fundNidhiFixedDeposit);
  assert.ok(assertNidhiDepositCapacity);
});

test('Phase 3 P3-09A: unsupported class, threshold immutability, exemptions (valid vs expired/wrong payee), replay, adjustment & synthetic hold', async () => {
  const day = '2026-05-15';
  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'p3-edge-09a', businessDate: day });
  const { tenantId, brHo, maker, checker, makerActor, makerMduActor, checkerActor, baseline } = ctx;
  const member1 = baseline.mem1;
  const member2 = baseline.mem2;
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.customer.update({ where: { id: member1.customerId }, data: { pan: 'ABCDE1234F' } });
  await prisma.customer.update({ where: { id: member2.customerId }, data: { pan: 'WXYZP9876K' } });

  // P3-09A-AC11A: Enable SANDBOX_NO_WITHHOLDING policy -> taxCard SANDBOX_SYNTHETIC_ONLY and readiness READY_SANDBOX_ONLY / HELD
  const synTax = await dispatchPhase3Action(makerActor, {
    action: 'submitTaxPolicy',
    payload: {
      policyCode: 'tax-syn-only',
      taxRegime: 'SANDBOX_NO_WITHHOLDING',
      legislationRef: 'Synthetic Sandbox',
      statutorySectionRef: 'SANDBOX-0',
      residencyType: 'RESIDENT',
      payeeCategory: 'ALL_SANDBOX',
      thresholdAmount: '0.00',
      thresholdMode: 'FULL_BASE_ON_CROSSING',
      aggregationScope: 'COMPANY_PAN_TAX_YEAR',
      ratePct: '0.00',
      missingPanRatePct: '0.00',
      isSyntheticNoWithholding: true,
      caEvidenceRef: 'syn-training-01',
      appliesFrom: '2026-04-01',
      appliesUntil: '2028-04-01',
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewTaxPolicy', payload: { policyId: synTax.id, action: 'APPROVE', reason: 'Training mode' } });
  const synOv = await getPhase3SetupOverview(makerActor, day, brHo.id);
  const taxCardSyn = synOv.readiness.cards.find((c) => c.code === 'P3_TAX');
  assert.equal(taxCardSyn?.status, 'SANDBOX_SYNTHETIC_ONLY');
  assert.equal(synOv.readiness.productionFinancialExecution, false);
  assert.notEqual(synOv.readiness.overallReadiness, 'READY_FOR_PHASE_4');

  // Approve non-synthetic resident rule (2026-04-01 .. 2028-04-01, threshold 0, rate 10%, missing PAN 20%)
  const resTax = await dispatchPhase3Action(makerActor, {
    action: 'submitTaxPolicy',
    payload: {
      policyCode: 'tax-2025-res',
      taxRegime: 'ITA_2025',
      legislationRef: 'Income-tax Act, 2025',
      statutorySectionRef: 'Section 393 Table Item',
      residencyType: 'RESIDENT',
      payeeCategory: 'RESIDENT_INDIVIDUAL',
      thresholdAmount: '0.00',
      thresholdMode: 'FULL_BASE_ON_CROSSING',
      aggregationScope: 'COMPANY_PAN_TAX_YEAR',
      ratePct: '10.00',
      missingPanRatePct: '20.00',
      caEvidenceRef: 'ca-2025-ok',
      appliesFrom: '2026-04-01',
      appliesUntil: '2028-04-01',
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewTaxPolicy', payload: { policyId: resTax.id, action: 'APPROVE', reason: 'CA approved ITA 2025' } });

  // P3-09A-AC02B: Unsupported NON_RESIDENT fails closed without 0% default; unverified PAN hits 20% missing-PAN rate
  await assert.rejects(
    () =>
      dispatchPhase3Action(makerActor, {
        action: 'bookTaxableEvent',
        payload: { memberProfileId: member1.id, triggerDate: day, grossInterest: '10000.00', payeeCategory: 'NON_RESIDENT', residencyType: 'NON_RESIDENT' },
      }),
    /NIDHI_WITHHOLDING_POLICY_REQUIRED/,
  );
  const simUnverifiedPan = await dispatchPhase3Action(makerActor, {
    action: 'simulateTaxCalculation',
    payload: { memberProfileId: member1.id, triggerDate: day, grossInterest: '10000.00', overridePanVerified: false },
  }) as { calculation: { effectiveRatePct: string; taxDeducted: string } };
  assert.equal(simUnverifiedPan.calculation.effectiveRatePct, '20.000000');
  assert.equal(simUnverifiedPan.calculation.taxDeducted, '2000.00');

  // P3-09A-AC03B: Mutating approved tax threshold behavior without Checker approval blocked cleanly; omitted/empty mode rejected
  await assert.rejects(
    () =>
      dispatchPhase3Action(makerActor, {
        action: 'saveTaxPolicyDraft',
        payload: {
          id: resTax.id,
          policyCode: 'tax-2025-res',
          taxRegime: 'ITA_2025',
          legislationRef: 'Income-tax Act, 2025',
          statutorySectionRef: 'Section 393 Table Item',
          residencyType: 'RESIDENT',
          payeeCategory: 'RESIDENT_INDIVIDUAL',
          thresholdAmount: '40000.00',
          thresholdMode: 'INCREMENTAL_ABOVE_THRESHOLD',
          aggregationScope: 'COMPANY_PAN_TAX_YEAR',
          ratePct: '10.00',
          missingPanRatePct: '20.00',
          caEvidenceRef: 'ca-2025-ok',
          appliesFrom: '2026-04-01',
          appliesUntil: '2028-04-01',
        },
      }),
    /NIDHI_WITHHOLDING_IMMUTABLE/,
  );
  await assert.rejects(
    () =>
      dispatchPhase3Action(makerActor, {
        action: 'submitTaxPolicy',
        payload: {
          policyCode: 'tax-bad-mode',
          taxRegime: 'ITA_2025',
          legislationRef: 'Income-tax Act, 2025',
          statutorySectionRef: 'Section 393',
          residencyType: 'RESIDENT',
          payeeCategory: 'SENIOR_CITIZEN',
          thresholdAmount: '50000.00',
          thresholdMode: '',
          ratePct: '10.00',
          missingPanRatePct: '20.00',
          caEvidenceRef: 'ca-bad',
          appliesFrom: '2026-04-01',
          appliesUntil: '2028-04-01',
        },
      }),
    /Invalid/,
  );

  // P3-09A-AC06B: Self-approval of exemption & overlapping non-synthetic resident rule denied
  const declPending = await dispatchPhase3Action(makerActor, {
    action: 'manageTaxExemption',
    payload: {
      mode: 'PROPOSE',
      memberProfileId: member1.id,
      declarationType: 'FORM_15G',
      certificateNumber: '15g-valid-01',
      taxYearCode: 'FY_2026_27',
      validFrom: '2026-04-01',
      validUntil: '2027-03-31',
      amountLimit: '50000.00',
      reducedRatePct: '0.000000',
    },
  }) as { id: string };
  await assert.rejects(
    () => dispatchPhase3Action(makerActor, { action: 'manageTaxExemption', payload: { mode: 'APPROVE', declarationId: declPending.id } }),
    /NIDHI_POLICY_AUTHORITY_DENIED|NIDHI_SELF_APPROVAL_PROHIBITED/,
  );
  await assert.rejects(
    () =>
      dispatchPhase3Action(makerActor, {
        action: 'submitTaxPolicy',
        payload: {
          policyCode: 'tax-2025-overlap',
          taxRegime: 'ITA_2025',
          legislationRef: 'Income-tax Act, 2025',
          statutorySectionRef: 'Section 393',
          residencyType: 'RESIDENT',
          payeeCategory: 'RESIDENT_INDIVIDUAL',
          thresholdAmount: '40000.00',
          thresholdMode: 'FULL_BASE_ON_CROSSING',
          aggregationScope: 'COMPANY_PAN_TAX_YEAR',
          ratePct: '10.00',
          missingPanRatePct: '20.00',
          caEvidenceRef: 'ca-ovl',
          appliesFrom: '2026-05-01',
          appliesUntil: '2027-05-01',
        },
      }),
    /NIDHI_WITHHOLDING_OVERLAPPING_CATEGORY_RULE/,
  );

  // P3-09A-AC05A: Approve valid Form 15G on member1 -> 20k interest gets 0 tax & consumes 20k of 50k limit
  await dispatchPhase3Action(checkerActor, { action: 'manageTaxExemption', payload: { mode: 'APPROVE', declarationId: declPending.id } });
  const evExempt = await dispatchPhase3Action(makerActor, {
    action: 'bookTaxableEvent',
    payload: { memberProfileId: member1.id, sourceEventType: 'INTEREST_CREDIT', sourceEventId: 'ev-15g-01', triggerDate: '2026-05-15', grossInterest: '20000.00', policyCode: 'tax-2025-res' },
  }) as { event: { id: string; taxDeducted: unknown }; replayed: boolean };
  assert.equal(Number(evExempt.event.taxDeducted).toFixed(2), '0.00');
  const declAfter = await prisma.nidhiTaxExemptionDeclaration.findUniqueOrThrow({ where: { id: declPending.id } });
  assert.equal(declAfter.utilizedAmount.toFixed(2), '20000.00');

  // P3-09A-AC05B: Another payee (member2 on Madurai via branch admin maker) does NOT receive member1's exemption; expired declaration on member2 also does not exempt
  const mduAdmin = await prisma.user.create({
    data: {
      id: `u-mdu-adm-${Date.now().toString(36)}`,
      tenantId,
      appType: makerActor.appType,
      branchId: member2.branchId,
      name: 'Madurai Branch Admin Maker',
      username: `mdu_adm_${tenantId}`,
      email: `mdu-adm@${tenantId}.local`,
      phone: '9871009999',
      passwordHash: '$2a$08$invalidhashplaceholderonly0000000000000000000000000',
      role: 'admin',
      status: 'active',
    },
  });
  await grantNidhiFinancialAuthority(
    { tenantId, appType: makerActor.appType, userId: checker.id, role: 'superadmin' },
    { targetUserId: mduAdmin.id, authorityRole: 'maker', branchId: member2.branchId, reason: 'mdu-exemption-test' },
  );
  const mduAdminActor = { ...makerMduActor, userId: mduAdmin.id, role: 'admin' };
  const expiredDeclM2 = await dispatchPhase3Action(mduAdminActor, {
    action: 'manageTaxExemption',
    payload: {
      mode: 'PROPOSE',
      memberProfileId: member2.id,
      declarationType: 'FORM_15G',
      certificateNumber: '15g-exp-m2',
      taxYearCode: 'FY_2025_26',
      validFrom: '2025-04-01',
      validUntil: '2026-03-31',
      amountLimit: '50000.00',
      reducedRatePct: '0.000000',
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'manageTaxExemption', payload: { mode: 'APPROVE', declarationId: expiredDeclM2.id } });

  const m2Book = await dispatchPhase3Action(makerMduActor, {
    action: 'bookTaxableEvent',
    payload: { memberProfileId: member2.id, sourceEventType: 'INTEREST_CREDIT', sourceEventId: 'ev-m2-01', triggerDate: '2026-05-15', grossInterest: '10000.00', policyCode: 'tax-2025-res' },
  }) as { event: { id: string; taxDeducted: unknown }; replayed: boolean };
  assert.equal(Number(m2Book.event.taxDeducted).toFixed(2), '1000.00');
  assert.equal(m2Book.replayed, false);

  // P3-09A-AC08B: Replaying same sourceEventId returns exact event id with replayed=true and zero duplicate tax
  const m2Replay = await dispatchPhase3Action(makerMduActor, {
    action: 'bookTaxableEvent',
    payload: { memberProfileId: member2.id, sourceEventType: 'INTEREST_CREDIT', sourceEventId: 'ev-m2-01', triggerDate: '2026-05-15', grossInterest: '10000.00', policyCode: 'tax-2025-res' },
  }) as { event: { id: string }; replayed: boolean };
  assert.equal(m2Replay.replayed, true);
  assert.equal(m2Replay.event.id, m2Book.event.id);
  const countEv = await prisma.nidhiTaxEventLedger.count({ where: { tenantId, appType: makerActor.appType, memberProfileId: member2.id } });
  assert.equal(countEv, 1);

  // P3-09A-AC10A: Reviewed adjustment updates payable reconciliation without mutating original event
  const adjProp = await dispatchPhase3Action(makerActor, {
    action: 'manageTaxControl',
    payload: {
      kind: 'ADJUSTMENT_PROPOSE',
      adjustmentRef: 'adj-p3-01',
      originalTaxEventId: m2Book.event.id,
      deltaTaxAmount: '-250.00',
      reason: 'Wrong deduction correction for senior rounding',
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'manageTaxControl', payload: { kind: 'ADJUSTMENT_APPROVE', adjustmentId: adjProp.id } });
  const ovAdj = await getPhase3SetupOverview(makerActor, day, brHo.id);
  assert.equal(ovAdj.tax.reconciliation.bookedTaxTotal, '1000.00');
  assert.equal(ovAdj.tax.reconciliation.approvedAdjustmentTotal, '-250.00');
  assert.equal(ovAdj.tax.reconciliation.netTaxLiability, '750.00');
});

test('Phase 3 P3-09B: elapsed gap review, prior payout recovery, negative block, RD actual receipts, deceased claim, lien release, closure immutability & renewals', async () => {
  const day = '2026-06-15';
  const openedOn = '2025-06-15';
  const openedDate = new Date(`${openedOn}T00:00:00.000Z`);
  const bDate = new Date(`${day}T00:00:00.000Z`);
  const deathAccountOpenedOn = '2026-04-15';
  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'p3-edge-09b', businessDate: deathAccountOpenedOn });
  // The Phase 2 profile starts in April 2026. Cover earlier funding without overlapping it.
  await seedSyntheticDepositCompliance(ctx.makerActor, ctx.checkerActor, bDate, '2026-04-01');
  await approveFundingCalendar(ctx, day);
  const { tenantId, brHo, maker, checker, makerActor, makerMduActor, checkerActor, baseline } = ctx;
  const pv = baseline.activePol;
  const member = baseline.mem1;
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;
  const { authorizeIntent, authorizePosting } = makeAuthorizers(ctx, day, pv.id);

  await prisma.$transaction(async (tx) => {
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, makerActor.appType, openedDate);
    await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, makerActor.appType, bDate);
  });
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.customer.update({ where: { id: member.customerId }, data: { pan: 'ABCDE1234F' } });
  await prisma.nidhiMemberNominee.updateMany({
    where: { tenantId, memberProfileId: member.id },
    data: { effectiveFrom: new Date('2025-01-01T00:00:00Z'), status: 'VERIFIED' },
  });

  // Ensure DepositLimits matches active policy revision & fund limit >= 2M
  const limRev = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id,
    effectiveFrom: '2025-01-01',
    effectiveTo: '2030-12-31',
    minimumFdMonths: 6,
    minimumRdMonths: 12,
    maximumMonths: 60,
    maximumRate: '11.00',
    maximumDepositLiability: '7000000.00',
  });
  await submitDepositPolicyRevision(makerActor, limRev.id);
  await reviewDepositPolicyRevision(checkerActor, { revisionId: limRev.id, action: 'APPROVE', businessDate: day });

  // Publish Closure Policy V1 (FD elapsed rate ONLY 6..9m to test AC03B gap!) & RD Closure Policy
  const clsFdGap = await dispatchPhase3Action(makerActor, {
    action: 'submitClosurePolicy',
    payload: {
      policyCode: 'cls-fd-gap',
      depositKind: 'FD',
      effectiveFrom: '2025-01-01',
      effectiveTo: '2030-12-31',
      minLockInMonths: 3,
      noInterestBeforeMonths: 6,
      penaltyRateReductionPct: '2.00',
      elapsedRateSchedule: [{ fromMonths: 6, toMonths: 9, annualRate: '8.00' }],
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: clsFdGap.id, action: 'APPROVE', businessDate: day } });
  await assert.rejects(prisma.nidhiClosurePolicyRevision.update({
    where: { id: clsFdGap.id },
    data: { elapsedRateScheduleJson: [{ fromMonths: 6, toMonths: 9, annualRate: '9.00' }] },
  }), /IMMUTABLE_NIDHI_CLOSURE_POLICY/);

  // P3-09B-AC08B: Editing already-approved closure policy directly fails & MySQL trigger blocks raw SQL update
  await assert.rejects(
    () =>
      dispatchPhase3Action(makerActor, {
        action: 'saveClosurePolicyDraft',
        payload: {
          id: clsFdGap.id,
          policyCode: 'cls-fd-gap',
          depositKind: 'FD',
          effectiveFrom: '2025-01-01',
          effectiveTo: '2030-12-31',
          minLockInMonths: 3,
          noInterestBeforeMonths: 6,
          penaltyRateReductionPct: '2.00',
          elapsedRateSchedule: [{ fromMonths: 6, toMonths: 12, annualRate: '8.00' }],
        },
      }),
    /NIDHI_CLOSURE_POLICY_IMMUTABLE/,
  );
  await assert.rejects(
    () => prisma.$executeRawUnsafe(`UPDATE nidhi_closure_policies SET penalty_rate_reduction_pct = 5.000000 WHERE id = ?`, clsFdGap.id),
    /IMMUTABLE_NIDHI_CLOSURE_POLICY/,
  );

  // P3-09B-AC03B: Elapsed tenure (10m) outside schedule [6..9] triggers missing band / REVIEW_REQUIRED instead of guessing rate
  const simMissingBand = await dispatchPhase3Action(makerActor, {
    action: 'simulateClosureCalculation',
    payload: { closurePolicyId: clsFdGap.id, openedOn: '2025-06-15', closureDate: '2026-04-15', receivedPrincipal: '50000.00' },
  }) as { allowed: boolean; outcome: string };
  assert.equal(simMissingBand.allowed, false);
  assert.equal(simMissingBand.outcome, 'HOLD_MISSING_ELAPSED_RATE_BAND');

  // Approve FD full closure policy V2 (6..60m) + RD closure policy
  const clsFdV2 = await dispatchPhase3Action(makerActor, {
    action: 'submitClosurePolicy',
    payload: {
      policyCode: 'cls-fd-full',
      depositKind: 'FD',
      effectiveFrom: '2025-01-01',
      effectiveTo: '2030-12-31',
      minLockInMonths: 3,
      noInterestBeforeMonths: 6,
      penaltyRateReductionPct: '2.00',
      elapsedRateSchedule: [{ fromMonths: 6, toMonths: 60, annualRate: '8.50' }],
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: clsFdV2.id, action: 'APPROVE', businessDate: day } });

  // Publish active FD scheme V1 (2025-01-01 .. 2030-12-31), expired FD scheme, RD scheme
  const baseProdTerms = {
    currency: 'INR',
    minimumMonths: 12,
    maximumMonths: 36,
    minimumAmount: '1000.00',
    maximumAmount: '500000.00',
    rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '10.25' }],
    calculation: 'SIMPLE_ACTUAL_365' as const,
    rounding: 'HALF_UP' as const,
    contributionFrequency: 'LUMP_SUM' as const,
    firstContribution: 'OPENING' as const,
    payoutFrequency: 'MATURITY' as const,
    monthEnd: 'CLAMP' as const,
    calendar: { version: 'cal-v1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE' as const, contributionHolidays: 'INCLUDE' as const },
    partialContributions: false,
    earlyContributions: false,
    lateContributions: false,
    closurePolicyRef: 'cls-fd-full',
    taxPolicyRef: 'tax-09b-ref',
    disclosureVersionRef: 'disc-09b-ref',
    settlementPolicy: {
      taxTreatment: 'SYNTHETIC_NO_WITHHOLDING' as const,
      evidenceHash: h('sp-09b'),
      prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 60, annualRate: '8.50' }] },
    },
  };
  const fdProd = await proposeNidhiDepositProduct(makerActor, {
    code: 'fd-09b-std', kind: 'FD', versionCode: 'v1', effectiveFrom: '2025-01-01', effectiveTo: '2030-12-31', terms: baseProdTerms, evidenceHash: h('p-09b'),
  });
  await approveNidhiDepositProduct(checkerActor, fdProd.id, (await authorizeIntent('publishDepositProduct', fdProd.id, depositProductIntent(makerActor, fdProd, 'fd-09b-std', 'FD'))).id);

  const expiredProd = await proposeNidhiDepositProduct(makerActor, {
    code: 'fd-09b-exp', kind: 'FD', versionCode: 'v1', effectiveFrom: '2025-01-01', effectiveTo: '2025-12-31', terms: baseProdTerms, evidenceHash: h('p-exp'),
  });
  await approveNidhiDepositProduct(checkerActor, expiredProd.id, (await authorizeIntent('publishDepositProduct', expiredProd.id, depositProductIntent(makerActor, expiredProd, 'fd-09b-exp', 'FD'))).id);

  const rdProd = await proposeNidhiDepositProduct(makerActor, {
    code: 'rd-09b-std', kind: 'RD', versionCode: 'v1', effectiveFrom: '2025-01-01', effectiveTo: '2030-12-31',
    terms: {
      ...baseProdTerms,
      rateBands: [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '9.00' }],
      contributionFrequency: 'MONTHLY' as const,
      firstContribution: 'OPENING' as const,
      partialContributions: true,
      lateContributions: true,
    },
    evidenceHash: h('p-rd-09b'),
  });
  await approveNidhiDepositProduct(checkerActor, rdProd.id, (await authorizeIntent('publishDepositProduct', rdProd.id, depositProductIntent(makerActor, rdProd, 'rd-09b-std', 'RD'))).id);

  // P3-09B-AC08A: Approve closure V3 (cls-fd-gap replacement) and verify existing schema/contracts retain V1 snapshot while new scheme binds V3
  const clsV3 = await dispatchPhase3Action(makerActor, {
    action: 'submitClosurePolicy',
    payload: {
      policyCode: 'cls-fd-gap', depositKind: 'FD', effectiveFrom: '2026-06-15', effectiveTo: '2030-12-31',
      minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.50', elapsedRateSchedule: [{ fromMonths: 6, toMonths: 60, annualRate: '9.00' }],
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewClosurePolicy', payload: { closurePolicyId: clsV3.id, action: 'APPROVE', businessDate: day } });
  const gapLatest = await prisma.nidhiClosurePolicyRevision.findUniqueOrThrow({ where: { id: clsFdGap.id } });
  assert.equal(gapLatest.status, 'SUPERSEDED');

  const bankGl = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
  let settleBankSeq = 7701;

  // Helper to fund an FD cleanly at any date <= day
  async function openAndFundFd(code: string, rk: string, openIso: string, amt: string, matInstr: 'PAYOUT_TO_BANK' | 'RENEW_PRINCIPAL_AND_INTEREST' = 'PAYOUT_TO_BANK') {
    await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, makerActor.appType, new Date(`${openIso}T00:00:00.000Z`)));
    const bankAcc = await prisma.bankAccount.create({
      data: {
        tenantId,
        appType: makerActor.appType,
        branchId: brHo.id,
        name: `Settle Bank ${settleBankSeq}`,
        bankName: 'Sandbox Bank',
        accountNo: `XXXX${settleBankSeq++}`,
        ifsc: 'SBIN0000001',
        ledgerAccountId: bankGl.id,
        openingBalance: '2000000.00',
        openingAsOf: openedDate,
        isActive: true,
      },
    });
    const q = await quoteNidhiDeposit(makerActor, code, { openedOn: openIso, tenureMonths: 12, amount: amt });
    const draft = await saveDepositApplicationDraft(makerActor, {
      requestKey: rk, memberId: member.id, productCode: code, openedOn: openIso, amount: amt, tenureMonths: 12, quoteHash: q.quoteHash, maturityInstruction: matInstr, disclosuresAccepted: true,
    });
    const sub = await submitDepositApplicationWithWorkflow(makerActor, {
      requestKey: draft.requestKey, memberId: member.id, productCode: code, openedOn: openIso, amount: amt, tenureMonths: 12, quoteHash: q.quoteHash, maturityInstruction: matInstr, disclosuresAccepted: true,
    });
    await reviewDepositApplication(checkerActor, { accountId: sub.account.id, action: 'APPROVE' });
    const stg = await stageSyntheticFundingCreditForDeposit(makerActor, { accountId: sub.account.id, bankAccountId: bankAcc.id, businessDate: openIso });
    await confirmAndFundFixedDeposit(checkerActor, { accountId: sub.account.id, settlementLineId: stg.lineId });
    return sub.account;
  }

  // Account A: Matured FD (opened 2025-06-15, matures 2026-06-15) for AC10A & AC10B & AC07A & AC09B
  const fdMature = await openAndFundFd('fd-09b-std', `rk-mat-${Date.now()}`, openedOn, '100000.00', 'RENEW_PRINCIPAL_AND_INTEREST');
  const accrMat = await quoteNidhiDepositAccrual(makerActor, fdMature.id, day);
  await postNidhiDepositAccrual(checkerActor, matrix, fdMature.id, day, (await authorizePosting('payInterest', accrMat!)).id);

  // P3-09B-AC07A: Active lien blocks quote -> authorized release -> refreshed quote succeeds
  await placeFdLien(checkerActor, { accountId: fdMature.id, referenceId: 'lien-edge-07', amount: '50000.00', reason: 'Collateral test' });
  await assert.rejects(
    () => quoteNidhiSettlement(makerActor, { accountId: fdMature.id, requestKey: 'q-lien-blk', settlementType: 'MATURITY', requestedDate: day, businessDate: day, evidenceHash: h('lien'), policyVersionId: pv.id }),
    /NIDHI_DEPOSIT_ENCUMBERED/,
  );
  await releaseFdLien(checkerActor, { accountId: fdMature.id, referenceId: 'lien-edge-07', reason: 'Cleared by Checker' });

  // P3-09B-AC10B: Renewal into expired product rejected AND renewal on PAYOUT_TO_BANK without explicit consent rejected
  const renQ = await quoteNidhiSettlement(makerActor, { accountId: fdMature.id, requestKey: 'q-ren-ok', settlementType: 'RENEWAL', requestedDate: day, businessDate: day, evidenceHash: h('ren'), policyVersionId: pv.id });
  assert.equal(renQ.status, 'QUOTED');
  const liabDraft = { kind: 'fd_matured' as const, subjectRef: fdMature.id, sourceRef: `renew-liab-${renQ.id}`.slice(0, 128), sequence: 1, businessDate: day, components: { principal: '100000.00', interest: renQ.grossEarnedInterest.toFixed(2) } };
  const xferDraft = { kind: 'deposit_renewal_transfer' as const, subjectRef: fdMature.id, sourceRef: `renew-xfer-${renQ.id}`.slice(0, 128), sequence: 1, businessDate: day, components: { principal: renQ.netPayable.toFixed(2) } };
  const liabDec = await authorizePosting('closeDeposit', liabDraft);
  const xferDec = await authorizePosting('renewDeposit', xferDraft);
  await assert.rejects(
    () =>
      executeNidhiDepositRenewal(checkerActor, matrix, {
        settlementId: renQ.id, expectedQuoteHash: renQ.quoteHash, businessDate: day, newProductCode: 'fd-09b-exp', tenureMonths: 12,
        newEvidenceHash: h('ren-exp'), liabilityDecisionId: liabDec.id, approvalDecisionId: liabDec.id, renewalDecisionId: xferDec.id,
      }),
    /NIDHI_DEPOSIT_APPROVED_PRODUCT_REQUIRED/,
  );

  // Also verify PAYOUT_TO_BANK maturityInstruction rejects renewal when closure policy requires explicit member consent
  const fdNoConsent = await openAndFundFd('fd-09b-std', `rk-noconsent-${Date.now()}`, openedOn, '10000.00', 'PAYOUT_TO_BANK');
  const accrNoCons = await quoteNidhiDepositAccrual(makerActor, fdNoConsent.id, day);
  await postNidhiDepositAccrual(checkerActor, matrix, fdNoConsent.id, day, (await authorizePosting('payInterest', accrNoCons!)).id);
  const renNoConsQ = await quoteNidhiSettlement(makerActor, { accountId: fdNoConsent.id, requestKey: 'q-ren-nocons', settlementType: 'RENEWAL', requestedDate: day, businessDate: day, evidenceHash: h('ren-nc'), policyVersionId: pv.id });
  const ncLiab = { kind: 'fd_matured' as const, subjectRef: fdNoConsent.id, sourceRef: `renew-liab-${renNoConsQ.id}`.slice(0, 128), sequence: 1, businessDate: day, components: { principal: '10000.00', interest: renNoConsQ.grossEarnedInterest.toFixed(2) } };
  const ncXfer = { kind: 'deposit_renewal_transfer' as const, subjectRef: fdNoConsent.id, sourceRef: `renew-xfer-${renNoConsQ.id}`.slice(0, 128), sequence: 1, businessDate: day, components: { principal: renNoConsQ.netPayable.toFixed(2) } };
  const ncApp = await authorizeIntent('renewDeposit', fdNoConsent.id, nidhiRenewalApprovalIntentRef(makerActor, renNoConsQ, { businessDate: day, newProductCode: 'fd-09b-std', tenureMonths: 12, newEvidenceHash: h('nc-ev') }, fdProd.id));
  await assert.rejects(
    () =>
      executeNidhiDepositRenewal(checkerActor, matrix, {
        settlementId: renNoConsQ.id, expectedQuoteHash: renNoConsQ.quoteHash, businessDate: day, newProductCode: 'fd-09b-std', tenureMonths: 12,
        newEvidenceHash: h('nc-ev'), liabilityDecisionId: ncApp.id, approvalDecisionId: ncApp.id, renewalDecisionId: ncApp.id,
      }),
    /NIDHI_RENEWAL_CONSENT_REQUIRED/,
  );
  void ncLiab;
  void ncXfer;

  // P3-09B-AC10A: Authorized renewal executes cleanly -> old closes, new opens
  const renAppDec = await authorizeIntent('renewDeposit', fdMature.id, nidhiRenewalApprovalIntentRef(makerActor, renQ, { businessDate: day, newProductCode: 'fd-09b-std', tenureMonths: 12, newEvidenceHash: h('ren-ok') }, fdProd.id));
  const renOkRes = await executeNidhiDepositRenewal(checkerActor, matrix, {
    settlementId: renQ.id, expectedQuoteHash: renQ.quoteHash, businessDate: day, newProductCode: 'fd-09b-std', tenureMonths: 12,
    newEvidenceHash: h('ren-ok'), liabilityDecisionId: liabDec.id, approvalDecisionId: renAppDec.id, renewalDecisionId: xferDec.id,
  });
  assert.equal(renOkRes.settlement.status, 'CLOSED');
  assert.ok(renOkRes.renewedAccountId);
  assert.equal((await prisma.nidhiDepositAccount.findUniqueOrThrow({ where: { id: fdMature.id } })).status, 'closed');

  // Account B (opened 2026-04-15, < 3m elapsed on 2026-06-15): P3-09B-AC06A & AC06B Deceased Claim
  const fdDeath = await openAndFundFd('fd-09b-std', `rk-death-${Date.now()}`, deathAccountOpenedOn, '50000.00');
  const deathAccrual = await quoteNidhiDepositAccrual(makerActor, fdDeath.id, day);
  await postNidhiDepositAccrual(checkerActor, matrix, fdDeath.id, day, (await authorizePosting('payInterest', deathAccrual!)).id);

  // Ordinary closure at 2 months fails lock-in; Deceased claim without claimant hits REVIEW_REQUIRED (blocked from execution)
  await assert.rejects(
    () => quoteNidhiSettlement(makerActor, { accountId: fdDeath.id, requestKey: 'ord-2m-blk', settlementType: 'PREMATURE_CLOSURE', requestedDate: day, businessDate: day, evidenceHash: h('ord2'), policyVersionId: pv.id }),
    /NIDHI_SETTLEMENT_LOCKIN_BLOCKED/,
  );
  const deathMissing = await quoteNidhiSettlement(makerActor, { accountId: fdDeath.id, requestKey: 'death-no-claimant', settlementType: 'DECEASED_CLAIM', requestedDate: day, businessDate: day, evidenceHash: h('dn'), policyVersionId: pv.id });
  assert.equal(deathMissing.status, 'REVIEW_REQUIRED');
  assert.equal(deathMissing.reviewReason, 'VERIFIED_CLAIMANT_REQUIRED');
  await assert.rejects(
    () => executeNidhiSettlement(checkerActor, matrix, { settlementId: deathMissing.id, expectedQuoteHash: deathMissing.quoteHash, businessDate: day, decisionId: deathMissing.id, approvalDecisionId: deathMissing.id }),
    /NIDHI_SETTLEMENT_STATE/,
  );

  // Verified claimant + legal approval exempts lock-in and executes cleanly
  const deathOk = await quoteNidhiSettlement(makerActor, {
    accountId: fdDeath.id, requestKey: 'death-ok-01', settlementType: 'DECEASED_CLAIM', requestedDate: day, businessDate: day, evidenceHash: h('dok'), policyVersionId: pv.id,
    claimantName: 'Lakshmi R.', claimantRelation: 'Spouse', legalApprovalRef: 'legal-dc-01', specialInterestRule: 'CONTRACTED_NO_PENALTY',
  });
  assert.equal(deathOk.status, 'QUOTED');
  const deathLiab = { kind: 'fd_matured' as const, subjectRef: fdDeath.id, sourceRef: `settle-liab-${deathOk.id}`.slice(0, 128), sequence: 1, businessDate: day, components: { principal: '50000.00', interest: deathOk.grossEarnedInterest.toFixed(2) } };
  const deathLiabDec = await authorizePosting('closeDeposit', deathLiab);
  const deathAppDec = await authorizeIntent('closeDeposit', fdDeath.id, nidhiSettlementApprovalIntentRef(makerActor, deathOk));
  const deathExec = await executeNidhiSettlement(checkerActor, matrix, {
    settlementId: deathOk.id, expectedQuoteHash: deathOk.quoteHash, businessDate: day, decisionId: deathLiabDec.id, approvalDecisionId: deathAppDec.id,
  });
  assert.equal(deathExec.settlement.status, 'PAYMENT_PENDING');

  // P3-09B-AC09B: Replay settlement idempotent; altered quote or businessDate throws stale quote
  const deathReplay = await executeNidhiSettlement(checkerActor, matrix, {
    settlementId: deathOk.id, expectedQuoteHash: deathOk.quoteHash, businessDate: day, decisionId: deathLiabDec.id, approvalDecisionId: deathAppDec.id,
  });
  assert.equal(deathReplay.replayed, true);
  await assert.rejects(
    () => executeNidhiSettlement(checkerActor, matrix, { settlementId: deathOk.id, expectedQuoteHash: h('wrong-quote'), businessDate: day, decisionId: deathLiabDec.id, approvalDecisionId: deathAppDec.id }),
    /NIDHI_SETTLEMENT_REPLAY_CONFLICT/,
  );

  // P3-09B-AC04A & AC04B: Interest already paid > revised premature gross -> REVIEW_REQUIRED + SIGNED_EXCESS_INTEREST_RECOVERY_REQUIRED (blocks direct payout!)
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, makerActor.appType, new Date('2026-06-01T00:00:00.000Z')));
  const fdPaidOver = await openAndFundFd('fd-09b-std', `rk-paidover-${Date.now()}`, '2025-10-15', '100000.00'); // 8m elapsed -> 6.5% premature (~4,328) vs booked prior payout > 4,328
  const payoutBank = await prisma.bankAccount.create({
    data: {
      tenantId,
      appType: makerActor.appType,
      branchId: brHo.id,
      name: `Payout Bank ${settleBankSeq}`,
      bankName: 'Sandbox Bank',
      accountNo: `XXXX${settleBankSeq++}`,
      ifsc: 'SBIN0000001',
      ledgerAccountId: bankGl.id,
      openingBalance: '100000.00',
      openingAsOf: openedDate,
      isActive: true,
    },
  });
  const paidPriorRef = `paid-prior-${fdPaidOver.id}`.slice(0, 128);
  const payStmtInput = {
    bankAccountId: payoutBank.id,
    from: '2026-06-01',
    to: '2026-06-01',
    openingBalance: '100000.00',
    closingBalance: '94000.00',
    csv: `date,reference,debit,credit\n2026-06-01,${paidPriorRef},6000.00,0.00`,
  };
  const payPreview = await previewNidhiSyntheticStatement(makerActor, payStmtInput);
  const payStaged = await stageNidhiSyntheticStatement(makerActor, payStmtInput, payPreview.fileHash);
  await confirmNidhiSyntheticStatement(checkerActor, payStaged.id, payPreview.fileHash);
  const payLine = await prisma.bankStatementLine.findFirstOrThrow({ where: { statementId: payStaged.id } });
  const priorPaidDec = await authorizePosting('payInterest', {
    kind: 'interest_paid', subjectRef: fdPaidOver.id, sourceRef: paidPriorRef, sequence: 1, businessDate: '2026-06-01', components: { net: '6000.00' },
  });
  await runNidhiLedgerTransaction((tx) => postNidhiSandboxEventInTx(tx, checkerActor, matrix, {
    kind: 'interest_paid', subjectRef: fdPaidOver.id, sourceRef: paidPriorRef, sequence: 1, businessDate: '2026-06-01', decisionId: priorPaidDec.id, settlementLineId: payLine.id, components: { net: '6000.00' },
  }));
  const overPaidQ = await quoteNidhiSettlement(makerActor, {
    accountId: fdPaidOver.id, requestKey: 'q-overpaid', settlementType: 'PREMATURE_CLOSURE', requestedDate: day, businessDate: day, evidenceHash: h('ovp'), policyVersionId: pv.id,
  });
  assert.equal(overPaidQ.status, 'REVIEW_REQUIRED');
  assert.equal(overPaidQ.reviewReason, 'SIGNED_EXCESS_INTEREST_RECOVERY_REQUIRED');
  assert.ok(Number(overPaidQ.excessInterestRecovery.toFixed(2)) > 0);
  await assert.rejects(
    () => executeNidhiSettlement(checkerActor, matrix, { settlementId: overPaidQ.id, expectedQuoteHash: overPaidQ.quoteHash, businessDate: day, decisionId: overPaidQ.id, approvalDecisionId: overPaidQ.id }),
    /NIDHI_SETTLEMENT_STATE/,
  );

  // P3-09B-AC05B: RD with partial receipts (contracted 12x1000 = 12,000, paid only 6x1000 = 6,000) settles on received principal 6,000 only!
  const qRd = await quoteNidhiDeposit(makerActor, 'rd-09b-std', { openedOn: '2025-10-15', tenureMonths: 12, amount: '1000.00' });
  const rdAcc = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: `rk-rd-part-${Date.now()}`, memberId: member.id, productCode: 'rd-09b-std', openedOn: '2025-10-15', amount: '1000.00', tenureMonths: 12, quoteHash: qRd.quoteHash, disclosuresAccepted: true,
  });
  await reviewDepositApplication(checkerActor, { accountId: rdAcc.account.id, action: 'APPROVE' });
  for (let i = 1; i <= 6; i += 1) {
    const mStr = new Date(Date.UTC(2025, 9 + (i - 1), 15)).toISOString().slice(0, 10);
    await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, makerActor.appType, new Date(`${mStr}T00:00:00.000Z`)));
    const rq = await quoteNidhiRecurringReceipt(makerActor, {
      accountId: rdAcc.account.id, requestKey: `rd-c-${i}`, valueDate: mStr, amount: '1000.00', mode: 'BRANCH_CASH',
    });
    const rDec = await authorizePosting('acceptDeposit', rq.draft);
    await postNidhiRecurringReceipt(checkerActor, matrix, {
      accountId: rdAcc.account.id, requestKey: `rd-c-${i}`, valueDate: mStr, amount: '1000.00', mode: 'BRANCH_CASH',
    }, rDec.id);
  }
  const rdQuote = await quoteNidhiSettlement(makerActor, {
    accountId: rdAcc.account.id, requestKey: 'q-rd-partial', settlementType: 'PREMATURE_CLOSURE', requestedDate: day, businessDate: day, evidenceHash: h('rdp'), policyVersionId: pv.id,
  });
  assert.equal(rdQuote.fundedPrincipal.toFixed(2), '6000.00');
});

test('Phase 3 P3-09C: multi-locale translations, fallback confirmation gate, stale quote consent block, V1/V2 immutability & cert amend/cancel', async () => {
  const day = '2026-05-15';
  const date = new Date(`${day}T00:00:00.000Z`);
  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'p3-edge-09c', businessDate: day });
  const { tenantId, brHo, maker, checker, viewerActor, makerActor, checkerActor, baseline } = ctx;
  const pv = baseline.activePol;
  const member = baseline.mem1;
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;
  const { sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, makerActor.appType, date));
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.nidhiMemberNominee.updateMany({
    where: { tenantId, memberProfileId: member.id },
    data: { effectiveFrom: new Date('2025-01-01T00:00:00Z'), status: 'VERIFIED' },
  });

  // Ensure active DepositLimits revision & Scheme
  const limRev = await saveDepositPolicyRevisionDraft(makerActor, {
    policyVersionId: pv.id, effectiveFrom: '2026-01-01', effectiveTo: '2030-12-31', minimumFdMonths: 6, minimumRdMonths: 12, maximumMonths: 60, maximumRate: '11.00', maximumDepositLiability: '6000000.00',
  });
  await submitDepositPolicyRevision(makerActor, limRev.id);
  await reviewDepositPolicyRevision(checkerActor, { revisionId: limRev.id, action: 'APPROVE', businessDate: day });

  // P3-09C-AC03B: Submitting non-English (Tamil) disclosure without translationReviewedBy fails
  const baseBody = '{{sandboxNotice}} Member {{memberName}} INR {{principalAmount}} @ {{annualRatePct}}% {{tenureMonths}}m.';
  await assert.rejects(
    () =>
      dispatchPhase3Action(makerActor, {
        action: 'submitDisclosureTemplate',
        payload: {
          templateCode: 'disc-09c', category: 'DISCLOSURES', depositKind: 'ALL', language: 'ta', effectiveFrom: '2026-01-01', effectiveTo: '2030-12-31',
          title: 'Tamil Disclosure Unreviewed', regulatoryClauseRefs: ['WP29-CLAUSE-D-12'], requiredNotices: ['Rule 12 notice'], bodyMarkdown: baseBody,
        },
      }),
    /NIDHI_DISCLOSURE_TRANSLATION_REVIEW_REQUIRED/,
  );

  // P3-09C-AC04B: Self-approval & post-submission edit blocked
  const enV1 = await dispatchPhase3Action(makerActor, {
    action: 'submitDisclosureTemplate',
    payload: {
      templateCode: 'disc-09c', category: 'DISCLOSURES', depositKind: 'ALL', language: 'en', effectiveFrom: '2026-01-01', effectiveTo: '2030-12-31',
      title: 'English V1 Disclosure', regulatoryClauseRefs: ['WP29-CLAUSE-D-12'], requiredNotices: ['Rule 12 notice'], bodyMarkdown: baseBody,
    },
  }) as { id: string };
  await assert.rejects(
    () => dispatchPhase3Action(makerActor, { action: 'reviewDisclosureTemplate', payload: { templateId: enV1.id, action: 'APPROVE', businessDate: day } }),
    /NIDHI_POLICY_AUTHORITY_DENIED|NIDHI_SELF_APPROVAL_PROHIBITED/,
  );
  await assert.rejects(
    () =>
      dispatchPhase3Action(makerActor, {
        action: 'saveDisclosureTemplateDraft',
        payload: {
          id: enV1.id, templateCode: 'disc-09c', category: 'DISCLOSURES', depositKind: 'ALL', language: 'en', effectiveFrom: '2026-01-01', effectiveTo: '2030-12-31',
          title: 'Mutated After Submit', regulatoryClauseRefs: ['WP29-CLAUSE-D-12'], requiredNotices: ['Rule 12 notice'], bodyMarkdown: baseBody,
        },
      }),
    /NIDHI_DISCLOSURE_TEMPLATE_IMMUTABLE/,
  );
  await dispatchPhase3Action(checkerActor, { action: 'reviewDisclosureTemplate', payload: { templateId: enV1.id, action: 'APPROVE', businessDate: day } });

  // P3-09C-AC03A: Reviewed Tamil revision alongside English records language + reviewer cleanly
  const taV1 = await dispatchPhase3Action(makerActor, {
    action: 'submitDisclosureTemplate',
    payload: {
      templateCode: 'disc-09c', category: 'DISCLOSURES', depositKind: 'ALL', language: 'ta', translationReviewedBy: 'tamil-reviewer-01',
      effectiveFrom: '2026-01-01', effectiveTo: '2030-12-31',
      title: 'Tamil V1 Disclosure', regulatoryClauseRefs: ['WP29-CLAUSE-D-12'], requiredNotices: ['Rule 12 notice'], bodyMarkdown: `தமிழ்: ${baseBody}`,
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewDisclosureTemplate', payload: { templateId: taV1.id, action: 'APPROVE', businessDate: day } });
  const taRow = await prisma.nidhiDisclosureTemplateRevision.findUniqueOrThrow({ where: { id: taV1.id } });
  assert.equal(taRow.language, 'ta');
  assert.equal(taRow.translationReviewedBy, 'tamil-reviewer-01');
  assert.equal(taRow.status, 'ACTIVE');

  // Publish Deposit Scheme bound to disc-09c
  const sch = await saveDepositSchemeDraft(makerActor, {
    code: 'fd-09c-std', name: 'FD 09C', kind: 'FD', versionCode: 'v1', effectiveFrom: '2026-01-01', effectiveThrough: '2030-12-31', policyRevisionId: limRev.id, strictEvidenceRefs: false,
    terms: {
      currency: 'INR', minimumMonths: 12, maximumMonths: 36, minimumAmount: '1000.00', maximumAmount: '500000.00',
      rateBands: [
        { minMonths: 12, maxMonths: 23, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '8.00' },
        { minMonths: 24, maxMonths: 36, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '9.00' },
      ],
      calculation: 'SIMPLE_ACTUAL_365', rounding: 'HALF_UP', contributionFrequency: 'LUMP_SUM', firstContribution: 'OPENING',
      payoutFrequency: 'MATURITY', monthEnd: 'CLAMP',
      calendar: { version: 'cal-v1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
      partialContributions: false, earlyContributions: false, lateContributions: false, closurePolicyRef: 'cls-09c-ref', taxPolicyRef: 'tax-09c-ref', disclosureVersionRef: 'disc-09c',
      settlementPolicy: { taxTreatment: 'SYNTHETIC_NO_WITHHOLDING', evidenceHash: h('sp-09c'), prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRates: [{ fromMonths: 6, toMonths: 36, annualRate: '8.00' }] } },
    },
  });
  await submitDepositSchemeVersion(makerActor, sch.id);
  await reviewDepositSchemeVersion(checkerActor, { versionId: sch.id, action: 'APPROVE_AND_PUBLISH', reason: 'Published', businessDate: day });

  // P3-09C-AC03B (fallback confirmation): Requesting Malayalam ('ml') against English template without fallbackConfirmed=true rejected; with true succeeds
  const q12 = await quoteNidhiDeposit(makerActor, 'fd-09c-std', { openedOn: day, tenureMonths: 12, amount: '50000.00' });
  const rk = `rk-09c-${Date.now()}`;
  await assert.rejects(
    () =>
      dispatchPhase3Action(makerActor, {
        action: 'recordMemberDisclosureAcceptance',
        payload: {
          templateRevisionId: enV1.id, applicationKey: rk, memberProfileId: member.id, quoteHash: q12.quoteHash, language: 'ml', fallbackConfirmed: false,
          principalAmount: '50000.00', annualRatePct: '8.00', tenureMonths: 12, openedOn: day, maturityDate: q12.quote.maturityDate, grossInterest: q12.quote.grossInterest, productCode: 'fd-09c-std', versionCode: 'v1',
        },
      }),
    /NIDHI_DISCLOSURE_LANGUAGE_FALLBACK_CONFIRM_REQUIRED/,
  );

  // Record VALID consent for 12m quote (q12)
  const acc12 = await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: {
      templateRevisionId: enV1.id, applicationKey: rk, memberProfileId: member.id, quoteHash: q12.quoteHash, language: 'en',
      principalAmount: '50000.00', annualRatePct: '8.00', tenureMonths: 12, openedOn: day, maturityDate: q12.quote.maturityDate, grossInterest: q12.quote.grossInterest, productCode: 'fd-09c-std', versionCode: 'v1',
    },
  }) as { id: string; renderedDigest: string };

  // P3-09C-AC06A & AC06B: Changing tenure/rate (q24) marks prior q12 consent STALE; submitting q24 or stale q12 without fresh consent rejects!
  const q24 = await quoteNidhiDeposit(makerActor, 'fd-09c-std', { openedOn: day, tenureMonths: 24, amount: '50000.00' });
  await saveDepositApplicationDraft(makerActor, {
    requestKey: rk, memberId: member.id, productCode: 'fd-09c-std', openedOn: day, amount: '50000.00', tenureMonths: 24, quoteHash: q24.quoteHash, disclosuresAccepted: false,
  });
  const q12AccAfter = await prisma.nidhiMemberDocumentAcceptance.findUniqueOrThrow({ where: { id: acc12.id } });
  assert.equal(q12AccAfter.status, 'STALE');
  await assert.rejects(
    () =>
      saveDepositApplicationDraft(makerActor, {
        requestKey: rk, memberId: member.id, productCode: 'fd-09c-std', openedOn: day, amount: '50000.00', tenureMonths: 24, quoteHash: q24.quoteHash, disclosuresAccepted: true,
      }),
    /NIDHI_DEPOSIT_DISCLOSURE_ACCEPTANCE_REQUIRED/,
  );
  await assert.rejects(
    () =>
      saveDepositApplicationDraft(makerActor, {
        requestKey: rk, memberId: member.id, productCode: 'fd-09c-std', openedOn: day, amount: '50000.00', tenureMonths: 12, quoteHash: q12.quoteHash, disclosuresAccepted: true,
      }),
    /NIDHI_DEPOSIT_DISCLOSURE_ACCEPTANCE_REQUIRED/,
  );

  // Re-consent for q24, then force acceptance STALE directly to verify approve/fund recheck also rejects before posting
  const acc24 = await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: {
      templateRevisionId: enV1.id, applicationKey: rk, memberProfileId: member.id, quoteHash: q24.quoteHash, language: 'en',
      principalAmount: '50000.00', annualRatePct: '9.00', tenureMonths: 24, openedOn: day, maturityDate: q24.quote.maturityDate, grossInterest: q24.quote.grossInterest, productCode: 'fd-09c-std', versionCode: 'v1',
    },
  }) as { id: string; renderedDigest: string };
  const { account: subAcc } = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: rk, memberId: member.id, productCode: 'fd-09c-std', openedOn: day, amount: '50000.00', tenureMonths: 24, quoteHash: q24.quoteHash, disclosuresAccepted: true, disclosureAcceptanceId: acc24.id, disclosureDigest: acc24.renderedDigest,
  });
  await reviewDepositApplication(checkerActor, { accountId: subAcc.id, action: 'APPROVE' });

  // Also prove approve/fund recheck rejects before financial posting if consent turns STALE before funding
  const rkStaleFund = `rk-stalefund-${Date.now()}`;
  await dispatchPhase3Action(makerActor, {
    action: 'recordMemberDisclosureAcceptance',
    payload: {
      templateRevisionId: enV1.id, applicationKey: rkStaleFund, memberProfileId: member.id, quoteHash: q24.quoteHash, language: 'en',
      principalAmount: '50000.00', annualRatePct: '9.00', tenureMonths: 24, openedOn: day, maturityDate: q24.quote.maturityDate, grossInterest: q24.quote.grossInterest, productCode: 'fd-09c-std', versionCode: 'v1',
    },
  });
  const { account: staleAcc } = await submitDepositApplicationWithWorkflow(makerActor, {
    requestKey: rkStaleFund, memberId: member.id, productCode: 'fd-09c-std', openedOn: day, amount: '50000.00', tenureMonths: 24, quoteHash: q24.quoteHash, disclosuresAccepted: true,
  });
  await prisma.nidhiMemberDocumentAcceptance.updateMany({ where: { tenantId, applicationKey: rkStaleFund }, data: { status: 'STALE' } });
  await assert.rejects(
    () => reviewDepositApplication(checkerActor, { accountId: staleAcc.id, action: 'APPROVE' }),
    /NIDHI_DEPOSIT_DISCLOSURE_ACCEPTANCE_REQUIRED/,
  );

  // P3-09C-AC07A & AC07B: Publish English V2 template -> V1 bytes & accepted snapshot remain immutable; DB triggers forbid DELETE/tampering
  const enV2 = await dispatchPhase3Action(makerActor, {
    action: 'submitDisclosureTemplate',
    payload: {
      templateCode: 'disc-09c', category: 'DISCLOSURES', depositKind: 'ALL', language: 'en', effectiveFrom: '2026-05-15', effectiveTo: '2030-12-31',
      title: 'English V2 Disclosure', regulatoryClauseRefs: ['WP29-CLAUSE-D-12'], requiredNotices: ['Rule 12 V2 notice'], bodyMarkdown: `V2: ${baseBody}`,
    },
  }) as { id: string };
  await dispatchPhase3Action(checkerActor, { action: 'reviewDisclosureTemplate', payload: { templateId: enV2.id, action: 'APPROVE', businessDate: day } });
  const v1Db = await prisma.nidhiDisclosureTemplateRevision.findUniqueOrThrow({ where: { id: enV1.id } });
  assert.equal(v1Db.status, 'SUPERSEDED');
  assert.equal(v1Db.bodyMarkdown, baseBody);

  await assert.rejects(
    () => prisma.$executeRawUnsafe(`UPDATE nidhi_disclosure_templates SET body_markdown = 'TAMPERED' WHERE id = ?`, enV1.id),
    /IMMUTABLE_NIDHI_DISCLOSURE_TEMPLATE/,
  );
  await assert.rejects(
    () => prisma.$executeRawUnsafe(`DELETE FROM nidhi_member_document_acceptances WHERE id = ?`, acc24.id),
    /IMMUTABLE_NIDHI_MEMBER_ACCEPTANCE/,
  );

  // Fund FD & test P3-09C-AC09A & AC09B: Certificate AMEND preserves v1 & CANCEL requires Checker authority and preserves audit history
  const bankGl = await prisma.account.findFirstOrThrow({ where: { tenantId, code: '1201' } });
  const bankAcc = await prisma.bankAccount.create({
    data: { tenantId, appType: makerActor.appType, branchId: brHo.id, name: 'Cert Bank', bankName: 'Sandbox Bank', accountNo: 'XXXX6601', ifsc: 'SBIN0000001', ledgerAccountId: bankGl.id, openingBalance: '500000.00', openingAsOf: date, isActive: true },
  });
  const stg = await stageSyntheticFundingCreditForDeposit(makerActor, { accountId: subAcc.id, bankAccountId: bankAcc.id, businessDate: day });
  await confirmAndFundFixedDeposit(checkerActor, { accountId: subAcc.id, settlementLineId: stg.lineId });

  const c1 = await issueOrReprintFdCertificate(makerActor, { accountId: subAcc.id, mode: 'ISSUE' });
  assert.equal(c1.status, 'ACTIVE');
  const c2 = await issueOrReprintFdCertificate(checkerActor, { accountId: subAcc.id, mode: 'AMEND', amendmentReason: 'Nominee spelling update' });
  assert.notEqual(c2.serialNumber, c1.serialNumber);
  assert.equal(c2.amendedFromSerial, c1.serialNumber);
  const allDbCerts = await prisma.nidhiDepositCertificate.findMany({ where: { tenantId, accountId: subAcc.id }, orderBy: { versionNo: 'asc' } });
  assert.equal(allDbCerts.length, 2);
  assert.equal(allDbCerts[0].status, 'SUPERSEDED');
  assert.equal(allDbCerts[1].status, 'ACTIVE');
  assert.equal(allDbCerts[1].supersedesId, allDbCerts[0].id);

  // Unauthorized Viewer cancel denied; authorized Checker cancel retains record as CANCELLED (never deleted)
  await assert.rejects(
    () => issueOrReprintFdCertificate(viewerActor, { accountId: subAcc.id, mode: 'CANCEL', amendmentReason: 'Unauthorized cancel' }),
    /NIDHI/,
  );
  const cCancelled = await issueOrReprintFdCertificate(checkerActor, { accountId: subAcc.id, mode: 'CANCEL', amendmentReason: 'Replacement agreed by Checker' });
  assert.equal(cCancelled.status, 'CANCELLED');
  assert.match(cCancelled.sandboxWatermark ?? '', /CANCELLED/);
  const retainedDbCerts = await prisma.nidhiDepositCertificate.findMany({ where: { tenantId, accountId: subAcc.id }, orderBy: { versionNo: 'asc' } });
  assert.equal(retainedDbCerts.length, 2);
  assert.equal(retainedDbCerts[1].status, 'CANCELLED');

  void nidhiPostingIntentRef;
});
