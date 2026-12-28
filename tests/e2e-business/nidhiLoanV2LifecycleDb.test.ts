import { changeCompanyPolicy, companyPolicyQueue, enforceCompanyPolicy } from '../../lib/nidhi/companyProductPolicy';
import { COMPANY_PRODUCT_POLICY_FLAG } from '../../lib/nidhi/companyPolicyFlag';
import { reviewDepositSchemeVersion, saveDepositSchemeDraft, submitDepositSchemeVersion } from '../../lib/nidhi/deposits/schemeBuilder';
import { postNidhiRecurringReceipt, quoteNidhiRecurringReceipt } from '../../lib/nidhi/deposits/recurring';
import { applyNidhiDepositAccount, approveNidhiDepositAccount, depositAccountAdmissionIntent, fixedDepositFundingDraft, fundNidhiFixedDeposit } from '../../lib/nidhi/deposits/accounts';
import { quoteNidhiDeposit } from '../../lib/nidhi/deposits/products';
import './helpers/apiClient';
import { runAutoSubledgerReconciliation } from '../../lib/accounting/nidhiManualVoucher';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import { approveOperationalPolicy, proposeOperationalPolicy, revokeOperationalPolicy, listClosureSignoffs, signOffClosureLimit } from '../../lib/nidhi/governanceOperationalPolicies';
import * as overrides from '../../lib/nidhi/regulatory/statutoryOverride';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import prisma from '../../lib/db';
import { encryptField } from '../../lib/pii';
import { nidhiPostingIntentRef, postNidhiSandboxEventInTx, runNidhiLedgerTransaction } from '../../lib/accounting/nidhiLedger';
import { buildSandboxLedgerMatrixSummary, ensureNidhiSandboxCoaAndPeriodInTx } from '../../lib/nidhi/activation';
import { quoteNidhiSecuredLoanFromServer, sanctionNidhiSecuredLoanInTx,
  buildNidhiLoanFundingApprovalIntent, fundNidhiSecuredLoanInTx, proposeNidhiLendingPolicyTerms, approveNidhiLendingPolicyTerms,
  quoteLoanForeclosure, settleNidhiSecuredLoanInTx } from '../../lib/nidhi/lending';
import { previewCanonicalLoanScheme } from '../../lib/nidhi/loanSchemePreview';
import { NIDHI_V2_LOAN_ORIGINATION_FLAG } from '../../lib/nidhi/loanV2Contract';
import { NIDHI_V2_LOAN_RESCHEDULE_FLAG } from '../../lib/nidhi/loanV2Schedule';
import { proposeNidhiLoanReschedule, approveNidhiLoanReschedule } from '../../lib/nidhi/loanReschedules';
import { NIDHI_V2_EXCEPTIONAL_DEATH_CLAIM_FLAG, NIDHI_V2_MULTI_BENEFICIARY_TAX_FLAG, NIDHI_V2_EXTENDED_DEATH_CLAIM_FLAG, proposeV2DeathClaim, reviewV2DeathClaim } from '../../lib/nidhi/deposits/deathClaimsV2';
import { approveV2LoanRestructure, NIDHI_V2_LOAN_RESTRUCTURE_FLAG, NIDHI_V2_REPEAT_RESTRUCTURE_FLAG, proposeV2LoanRestructure } from '../../lib/nidhi/loanV2Restructure';
import { executeV2LoanPayment, executeV2LoanReturn, quoteV2LoanPayment, quoteV2LoanReturn,
  NIDHI_V2_LOAN_INTEREST_ACCOUNT } from '../../lib/nidhi/loanV2Servicing';
import { reviewCanonicalLoanScheme, saveCanonicalLoanSchemeDraft } from '../../lib/nidhi/loanSchemes';
import { commandRules, existingObligationCommands, type NidhiCommand } from '../../lib/nidhi/policy';
import { recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import { STARTER_STATUTORY_CLAUSES } from '../../lib/nidhi/regulatory/clauseCatalogue';
import { buildVerifiedSourceRegister } from '../../lib/nidhi/regulatorySourceCatalogue';
import { NIDHI_ONBOARDING_FLAG } from '../../lib/nidhi/membership/onboardingContract';
import { seedPhase2DocumentEvidence, seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';
import { finalizeWorkflowDecision, markWorkflowExecuted, previewWorkflow, reviewWorkflowRequest,
  submitWorkflowRequest } from '../../lib/nidhi/workflowOrchestrator';
import { getNidhiLoanTimelineDetail } from '../../lib/nidhi/customerLending';
import { recordLoanClassificationRun } from '../../lib/nidhi/recoveryLifecycle';
import { buildAuthoritativeEntityComplianceSnapshot, computeEffectiveDepositLiabilityInTx } from '../../lib/nidhi/reports';
import { reviewPhase3ClosurePolicy, saveOrSubmitClosurePolicy } from '../../lib/nidhi/phase3Setup';
import { calculateDepositPreview, depositQuoteHash } from '../../lib/nidhi/deposits/calculation';
import { claimTaxAttributionDelta, decideClaimTaxReallocation, listClaimTaxReallocations,
  NIDHI_CLAIM_TAX_REALLOCATION_FLAG, submitClaimTaxReallocation } from '@/lib/nidhi/deposits/claimTaxReallocation';
import { decideLegacyTaxReview, listLegacyTaxReviews, submitLegacyTaxReview } from '@/lib/nidhi/deposits/legacyTaxReview';
import { NIDHI_V2_LEGACY_TAX_RECONCILIATION_FLAG, resolveV2SettlementWithholding } from '../../lib/nidhi/deposits/settlementWithholding';
import { depositProductTermsV2 } from '../../lib/nidhi/deposits/terms';
import { executeNidhiSettlementInTx, quoteNidhiSettlement, quoteV2DepositSettlementPosting,
  settleNidhiMaturityPayout } from '../../lib/nidhi/deposits/settlement';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

test('Migrated V2 lending binds exact pricing at sanction and posts bank-backed receipts and payoff', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-24T17:45:00.000Z') });
  const day = '2026-05-15';
  const repaymentDate = '2026-05-30';
  const payoffDate = '2026-06-15';
  const sourceRegister = buildVerifiedSourceRegister().map(row => ({ ...row, reviewStatus: 'OFFICIAL_PORTAL' as const }));
  const { tenantId, brHo, brMadurai, makerActor, checkerActor, baseline } = await seedPhase2TenantWithCompletedPhase1({
    businessDate: day, prefix: `loan-v2-db-${randomUUID().slice(0, 6)}`, sourceRegister,
  });
  const scope = { tenantId, appType: makerActor.appType, branchId: brHo.id };
  const companyScope = { tenantId, appType: makerActor.appType };
  const makerId = makerActor.userId;
  const checkerId = checkerActor.userId;
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  const document = (subjectRef: string, revision: string, category = 'DOCUMENT') => {
    const bytes = Buffer.from(`%PDF-1.4\nSynthetic ${revision}\n%%EOF\n`);
    return prisma.nidhiEncryptedEvidence.create({ data: { ...scope, category, subjectRef, revision,
      mimeType: 'application/pdf', sizeBytes: bytes.length, checksumSha256: sha(bytes.toString()),
      encryptedContent: encryptField(bytes.toString('base64'))!, legalHold: true, uploadedById: makerId } });
  };
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;
  await prisma.appSetting.deleteMany({ where: { tenantId, key: NIDHI_ONBOARDING_FLAG } });
  await prisma.$transaction(async tx => {
    for (const iso of [day, payoffDate]) await ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, scope.appType, date(iso));
  });

  const internal = process.env.NIDHI_TEST_INTERNAL_PRODUCTS === '1';
  if (!internal) {
    // Put reviewed evidence shapes in the disposable schema. These fixtures do not certify a company or archive.
    const source = await prisma.nidhiRegulatorySourceArtifact.create({ data: {
      ...companyScope, sourceCode: 'SYNTHETIC-V2-LENDING-FIXTURE', title: 'Synthetic lending fixture',
      issuer: 'Local test fixture', notificationNumber: 'V2-FIXTURE', sourceClass: 'PRINCIPAL_RULES',
      originalUrl: sourceRegister[0].url, checksumSha256: sha('synthetic-fixture-source'),
      verificationState: 'ARCHIVED_BYTES_VERIFIED', reviewState: 'PROFESSIONALLY_REVIEWED',
      curatorId: makerId, reviewerId: checkerId, reviewedAt: new Date(),
    } });
    const relevant = STARTER_STATUTORY_CLAUSES.filter(clause => clause.commands.some(command =>
      ['sanctionSecuredLoan', 'fundSecuredLoan', 'repayLoan', 'recoverLoan', 'correctFinancialEvent', 'closeDeposit', 'publishDepositProduct'].includes(command)));
    const revisions = await Promise.all(relevant.map(clause => prisma.nidhiStatutoryClauseRevision.create({ data: {
      ...companyScope, revision: 2, clauseCode: clause.clauseCode, legacyGroup: clause.legacyGroup,
      controlClass: clause.controlClass, executionMode: clause.executionMode, citation: clause.citation,
      title: clause.title, paraphrase: clause.paraphrase, sourceArtifactId: source.id, sourcePage: clause.sourcePage,
      effectiveFrom: date(clause.effectiveFrom), effectiveTo: clause.effectiveTo ? date(clause.effectiveTo) : null,
      applicableCohortsJson: [...clause.applicableCohorts], commandsJson: [...clause.commands],
      handlerKey: clause.handlerKey, handlerVersion: clause.handlerVersion,
      parametersJson: JSON.parse(JSON.stringify(clause.parameters)), parameterDigest: sha(JSON.stringify(clause.parameters)),
      evidenceContractJson: JSON.parse(JSON.stringify(clause.evidenceContract)), reviewStatus: 'PROFESSIONALLY_REVIEWED',
      curatorId: makerId, reviewerId: checkerId, reviewedAt: new Date(),
    } })));
    await prisma.nidhiRegulatoryBundle.create({ data: {
      ...companyScope, bundleCode: 'V2-LOCAL-PROFESSIONAL-SHAPE', title: 'Synthetic reviewed bundle fixture',
      legalRegime: baseline.activePol.legalRegime, effectiveFrom: date('2026-01-01'), effectiveTo: date('2027-01-01'),
      clauseRevisionIdsJson: revisions.map(row => row.id), bundleDigest: sha('synthetic-v2-bundle'),
      handlerManifestJson: [], reviewStatus: 'PUBLISHED_PROFESSIONAL', curatorId: makerId, reviewerId: checkerId,
      publisherId: checkerId, reviewedAt: new Date(), publishedAt: new Date(),
    } });
    await prisma.nidhiCompanyApplicabilityProfile.create({ data: {
      ...companyScope, revision: 100, legalName: 'Synthetic Loan Fixture', incorporationDate: date('2017-06-15'),
      cohort: 'COHORT_2014_2019', declarationStatus: 'DECLARED', gazetteReference: 'SYNTHETIC-TEST-DECLARATION',
      commencementVerified: true, fitAndProperVerified: true, operatingStatus: 'OPERATING',
      registeredState: 'Tamil Nadu', registeredDistrict: 'Chennai', threeConsecutiveProfitYears: true,
      auditedDepositTotal: '4000000.00', auditedStatementDate: date('2026-03-31'), highestOfferedDepositRatePct: '8.00',
      governanceRecordsJson: { isPublicCompany: true, hasPreferenceShares: false, statutoryFilingsUpToDate: true },
      isSyntheticTraining: false, effectiveFrom: date('2026-01-01'), effectiveTo: date('2027-01-01'),
      professionalReviewStatus: 'CS_LEGAL_SIGNED', professionalReviewerRef: checkerId, professionalSignedAt: new Date(),
      makerId, checkerId, approvedAt: new Date(),
    } });
  }

  if (!internal) await t.test('Company policies reuse verified evidence and isolate branch, role and revision', async () => {
    const manager = await prisma.user.create({ data: { ...scope, name: 'Management', username: 'manager',
      phone:'9871001088', role:'admin', status:'active' } });
    const management = { ...makerActor, userId: manager.id, role:manager.role };
    await grantNidhiFinancialAuthority(checkerActor, { targetUserId:manager.id,authorityRole:'management_authority',
      branchId:brHo.id,reason:'Policy integration test' });
    const cmd = (actor:typeof makerActor, input:unknown) => prisma.$transaction(tx => changeCompanyPolicy(tx,actor,input,date(day)));
    const input = { action:'SUBMIT', maximumRate:'10.25',minimumMonths:6,maximumMonths:24,reason:'Annual ceiling' };
    const key = COMPANY_PRODUCT_POLICY_FLAG;
    assert.equal(await companyPolicyQueue(prisma,makerActor), null);
    await prisma.appSetting.create({data:{tenantId,key,value:'1'}});
    try {
      for (const product of ['FD','RD','LOAN','FD']) {
        const id = await cmd(makerActor,{...input,product,minimumMonths:product === 'RD' ? 12 : 6});
        const endorse = { id,stage:'MANAGEMENT',action:'ENDORSE',reason:'Reviewed terms' };
        const approve = { id,stage:'CHECKER',action:'APPROVE',reason:'Approved terms' };
        await assert.rejects(cmd(makerActor,endorse));
        await assert.rejects(cmd(checkerActor,approve));
        await assert.rejects(cmd({...management,branchId:brMadurai.id},endorse));
        await cmd(management,endorse);
        await assert.rejects(cmd(management,approve));
        await cmd(checkerActor,approve);
        await assert.rejects(cmd(checkerActor,approve));
      }
      const queue = await companyPolicyQueue(prisma,checkerActor,date(day));
      assert.equal(queue?.rows.filter(r => r.stage === 'ACTIVE' && r.current).length,3);
      assert.equal(queue?.rows.filter(r => r.stage === 'SUPERSEDED').length,1);
      const terms = {minTenureMonths:6,maxTenureMonths:24,annualRatePct:new Prisma.Decimal('10.25')};
      await enforceCompanyPolicy(prisma,checkerActor,'LOAN',date(day),terms,null,date(day));
      await assert.rejects(enforceCompanyPolicy(prisma,checkerActor,'LOAN',date(day),
        {...terms,annualRatePct:new Prisma.Decimal('10.250001')},null,date(day)), /POLICY_LIMIT/);
      await assert.rejects(enforceCompanyPolicy(prisma,checkerActor,'LOAN',date('2027-01-01'),terms,null,date(day)), /EVIDENCE_STALE/);
      const id = await cmd(makerActor,{...input,product:'RD',minimumMonths:12});
      await assert.rejects(prisma.nidhiCompanyProductPolicy.update({where:{...scope,id},data:{maximumRate:'12.00'}}));
      await assert.rejects(prisma.nidhiCompanyProductPolicy.delete({where:{...scope,id}}));
      await cmd(management,{id,stage:'MANAGEMENT',action:'REJECT',reason:'Revise limits'});
      assert.equal(await prisma.nidhiCompanyProductPolicy.count({where:{...scope,product:'RD',stage:'ACTIVE'}}),1);
    } finally {
      await prisma.appSetting.delete({where:{tenantId_key:{tenantId,key}}});
    }
  });

  const policyVersionId = baseline.activePol.id;
  const terms = await proposeNidhiLendingPolicyTerms(makerActor, {
    policyVersionId, collateralClass: 'GOLD', maxLtvPct: '75.00', maxTenureMonths: 12, maxRateSpreadPct: '6.00',
    memberExposureCap: '200000.00', maxValuationAgeDays: 30, evidenceHash: sha('v2-lending-terms'),
  });
  await approveNidhiLendingPolicyTerms(checkerActor, terms.id, sha('v2-lending-terms'));
  await t.test('PL-08: duplicate terms preserve the approved version and cannot mask invalid limits', async () => {
    const propose = (maxLtvPct: string) => proposeNidhiLendingPolicyTerms(makerActor, {
      policyVersionId, collateralClass: 'GOLD', maxLtvPct, maxTenureMonths: 12, maxRateSpreadPct: '6.00',
      memberExposureCap: '150000.00', maxValuationAgeDays: 30, evidenceHash: sha('revised-terms'),
    });
    await assert.rejects(propose('70.00'), /NIDHI_LENDING_TERMS_ALREADY_EXIST/);
    await assert.rejects(propose('80.01'), /NIDHI_COMPANY_POLICY_WEAKENS_STATUTE/);
    const rows = await prisma.nidhiLendingPolicyTerms.findMany({
      where: { tenantId, appType: makerActor.appType, policyVersionId, collateralClass: 'GOLD' },
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, terms.id);
    assert.ok(rows[0].approvedAt);
    assert.ok(rows[0].maxLtvPct.equals(terms.maxLtvPct));
  });
  const scheme = await saveCanonicalLoanSchemeDraft(makerActor, {
    schemeCode: 'loan-v2-bank', name: 'Verified synthetic V2 loan', lendingTermsId: terms.id, collateralClass: 'GOLD',
    effectiveFrom: day, effectiveTo: '2026-12-31', minPrincipal: '1000.00', maxPrincipal: '50000.00',
    minTenureMonths: 2, maxTenureMonths: 12, annualRatePct: '12.000123', maxLtvPct: '70.00',
    pricingMethod: 'REDUCING_BALANCE_V2', evidenceHash: sha('v2-scheme'),
    calculationTerms: { calculationEngineVersion: 'LOAN_V2', interestMethod: 'REDUCING_BALANCE',
      interestAccrualBasis: 'EQUAL_MONTH', repaymentMethod: 'EMI', repaymentFrequency: 'MONTHLY',
      rounding: 'HALF_UP', monthEnd: 'CLAMP', servicing: {
        accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', afterMaturity: 'STOP_AT_MATURITY', charges: 'NO_CHARGES',
      } },
  });
  await reviewCanonicalLoanScheme(makerActor, { schemeVersionId: scheme.id, decision: 'SUBMIT' });
  await assert.rejects(reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: scheme.id, decision: 'APPROVE' }),
    /NIDHI_LOAN_V2_ORIGINATION_DISABLED/);
  if (internal) {
    process.env.NIDHI_INTERNAL_PRODUCTS_BRANCH = scope.branchId;
    t.after(() => { delete process.env.NIDHI_INTERNAL_PRODUCTS_BRANCH; });
  }
  const income = await prisma.account.create({ data: {
    tenantId, code: 'V2-FIXTURE-INCOME', name: 'V2 fixture loan interest income', normalSide: 'credit', classType: 'income',
  } });
  await prisma.appSetting.createMany({ data: [
    ...(!internal ? [{ tenantId, key: NIDHI_V2_LOAN_ORIGINATION_FLAG, value: '1', group: 'features' }] : []),
    { tenantId, key: NIDHI_V2_LOAN_INTEREST_ACCOUNT, value: income.code, group: 'accounting' },
  ] });
  await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: scheme.id, decision: 'APPROVE' });
  const customerId = baseline.mem1.customerId;
  const collateralInventory = await prisma.loan.create({ data: {
    ...scope, customerId, loanCode: 'v2-fixture-inventory', loanType: 'gold', principal: 0, deduction: 0, penaltyRate: 0, disbursed: 0, totalPayable: 0,
    perInstalment: 0, frequency: 'monthly', tenure: 1, totalInstalments: 0, startDate: date(day), status: 'draft',
  } });
  const collateral = await prisma.goldLoanCollateral.create({ data: {
    tenantId, branchId: brHo.id, customerId, loanId: collateralInventory.id, packetNo: 'V2-PACKET-1',
    grossWeightGrams: 15, netWeightGrams: 14, purityKarat: '22', assessedValue: '50000.00', valuationDate: date(day),
  } });
  const request = { customerId, collateralClass: 'GOLD' as const, collateralId: collateral.id,
    requestedPrincipal: '10000.00', tenureMonths: 3, startDate: date(day), schemeVersionId: scheme.id };
  const quote = await quoteNidhiSecuredLoanFromServer(makerActor, request);
  assert.equal(quote.annualRatePct, '12.000123');
  await assert.rejects(quoteNidhiSecuredLoanFromServer(makerActor, { ...request, annualRatePct: 12 }), /NIDHI_LOAN_V2_CONTRACT_MISMATCH/);
  await assert.rejects(quoteNidhiSecuredLoanFromServer({ ...makerActor, branchId: brMadurai.id }, request));
  const sanction = { ...request, loanCode: 'v2-bank-loan', annualRatePct: 12.000123, lendingTermsId: terms.id,
    policyVersionId, v2: { schemeVersionId: scheme.id, expectedQuoteHash: quote.quoteHash } };
  async function approve(command: NidhiCommand, subjectRef: string, decisionRef: string) {
    return recordSandboxPolicyDecision(makerActor, {
      decisionRef, command, subjectRef,
      facts: { ...scope, command, subjectId: subjectRef, ref: decisionRef, policyVersionId, observedAt: new Date(),
        validUntil: new Date(Date.now() + 60_000), existingObligation: existingObligationCommands.has(command),
        rules: Object.fromEntries(commandRules[command].map(rule => [rule, 'PASS' as const])) },
    });
  }
  const manager = await prisma.user.create({ data: { ...scope, role: 'admin', status: 'active',
    name: 'Delegated manager', username: 'manager_' + tenantId, phone: '9871001099', passwordHash: sha(randomUUID()) } });
  const managerActor = { ...scope, role: manager.role, userId: manager.id };
  await grantNidhiFinancialAuthority(checkerActor, { targetUserId: manager.id, authorityRole: 'branch_manager',
    branchId: brHo.id, approvalLimitAmount: '9500.00', delegationRef: 'BM-01', reason: 'Verify closure limits' });
  const activate = async (policyType: Parameters<typeof proposeOperationalPolicy>[1]['policyType'], payload: Record<string, unknown>) => {
    const proposal = await proposeOperationalPolicy(makerActor, { policyType, policyCode: policyType, title: policyType,
      payload, boardResolutionRef: 'BOARD-01' });
    return approveOperationalPolicy(checkerActor, proposal.id);
  };
  const limits = { branchManagerPrematureClosureLimit: '12000', branchManagerForeclosureLimit: '10000',
    checkerRoutineLimit: '12000', escalationThreshold: '15000', requiredDocuments: [] };
  async function approveWorkflow(target: Record<string, unknown>, evidenceArtifactIds?: string[],
    escalation?: { expectedQuoteHash: string; amount: string }) {
    const submitted = await submitWorkflowRequest(makerActor, {
      target, evidenceArtifactIds, subjectLabel: 'Synthetic V2 financial workflow', reason: 'Verify the bank evidence and scoped approval intent',
    });
    if (escalation) {
      const [row] = await listClosureSignoffs(managerActor, [], 'en');
      assert.equal(row.requestId, submitted.id);
      assert.equal(row.mandate, 'management_authority');
      assert.equal(row.amount, escalation.amount);
      assert.equal(row.expectedQuoteHash, escalation.expectedQuoteHash);
      const signed = await signOffClosureLimit(managerActor, { ...escalation, requestId: submitted.id });
      assert.equal(signed.role, 'management_authority');
    }
    if (target.kind === 'loanV2BankPayment' && (target.quote as { requestKey: string }).requestKey === 'final-receipt') {
      const sign = { requestId: submitted.id, expectedQuoteHash: String(target.expectedQuoteHash), amount: '9046.45' };
      await assert.rejects(reviewWorkflowRequest(checkerActor, {
        requestId: submitted.id, expectedRevision: submitted.revision, action: 'APPROVE', notes: 'Check missing authorization',
      }), /NIDHI_GOVERNANCE_PERMISSION_DENIED/);
      await assert.rejects(signOffClosureLimit(makerActor, sign), /NIDHI_SELF_APPROVAL_PROHIBITED/);
      await assert.rejects(signOffClosureLimit(managerActor, { ...sign, amount: '9600.00' }), /NIDHI_LOAN_V2_PAYMENT_STALE/);
      const [pending] = await listClosureSignoffs(managerActor, [], 'en');
      assert.equal(pending.requestId, submitted.id);
      assert.equal(pending.mandate, 'branch_manager');
      assert.equal(pending.expectedQuoteHash, sign.expectedQuoteHash);
      assert.equal(pending.amount, sign.amount);
      assert.equal(pending.signedBy, null);
      assert.ok(submitted.expiresAt);
      const originalTime = Date.now();
      try {
        t.mock.timers.setTime(new Date(submitted.expiresAt).getTime());
        assert.deepEqual(await listClosureSignoffs(managerActor, [], 'en'), []);
        await assert.rejects(signOffClosureLimit(managerActor, sign), /NIDHI_OP_POLICY_INVALID_STATE/);
      } finally {
        t.mock.timers.setTime(originalTime);
      }
      assert.deepEqual(await listClosureSignoffs({ ...managerActor, isReadOnlyViewer: true }, [], 'en'), []);
      assert.deepEqual(await listClosureSignoffs({ ...managerActor, branchId: brMadurai.id }, [], 'en'), []);
      assert.deepEqual(await listClosureSignoffs(makerActor, [], 'en'), []);
      const checkerQueue = () => listClosureSignoffs(checkerActor, [submitted.id], 'en');
      assert.equal((await checkerQueue())[0].canReview, false);
      await assert.rejects(signOffClosureLimit(managerActor, { ...sign, expectedRevision: submitted.revision + 1 }),
        /NIDHI_OP_POLICY_INVALID_STATE/);
      await signOffClosureLimit(managerActor, { ...sign, expectedRevision: pending.expectedRevision });
      await assert.rejects(signOffClosureLimit(managerActor, sign), /NIDHI_OP_POLICY_INVALID_STATE/);
      const [signed] = await checkerQueue();
      assert.equal(signed.signedBy, manager.username);
      assert.equal(signed.canReview, true);
    }
    await reviewWorkflowRequest(checkerActor, {
      requestId: submitted.id, expectedRevision: submitted.revision, action: 'APPROVE', notes: 'Verified synthetic fixture',
    });
    return finalizeWorkflowDecision(checkerActor, { requestId: submitted.id });
  }
  const { schemeVersionId: _schemeId, ...sanctionTarget } = sanction;
  void _schemeId;
  const sanctionWorkflow = await approveWorkflow({ ...sanctionTarget, kind: 'sanctionLoan', startDate: day });
  const loan = await runNidhiLedgerTransaction(tx => sanctionNidhiSecuredLoanInTx(tx, checkerActor, {
    ...sanction, decisionId: sanctionWorkflow.decisionId,
  }));
  assert.equal(loan.instalments.length, 3);
  const secured = await prisma.nidhiSecuredLoan.findFirstOrThrow({ where: { ...scope, loanId: loan.id } });
  assert.equal(secured.quoteHash, quote.quoteHash);
  assert.equal(secured.schemeVersionId, scheme.id);
  await assert.rejects(prisma.nidhiSecuredLoan.update({ where: { id: secured.id }, data: { v2Contract: {} } }), /IMMUTABLE_NIDHI_V2_LOAN_CONTRACT/);

  const bankAccountGl = await prisma.account.findFirstOrThrow({ where: { tenantId, code: matrix.accounts.bank_account } });
  const bank = await prisma.bankAccount.create({ data: {
    ...scope, name: 'V2 receipt test', bankName: 'Synthetic', accountNo: 'XXXX5678', ifsc: 'SBIN0000001',
    ledgerAccountId: bankAccountGl.id, openingBalance: '100000.00', openingAsOf: date(day),
  } });
  const statement = await prisma.bankStatement.create({ data: {
    bankAccountId: bank.id, fileName: 'loan-v2-fixture.csv', fileFormat: 'nidhi_synthetic_csv', fileHash: sha('loan-v2-statement'),
    statementFrom: date(day), statementTo: date(payoffDate), openingBalance: '100000.00', closingBalance: '100094.84', status: 'confirmed', importedById: makerId,
  } });
  const bankLine = (reference: string, valueDate: string, debit: string, credit: string) => prisma.bankStatementLine.create({
    data: { statementId: statement.id, reference, description: reference, postingDate: date(valueDate), debit, credit, status: 'unmatched' },
  });
  const fundingRef = 'v2-bank-funding';
  const fundingLine = await bankLine(fundingRef, day, '10000.00', '0.00');
  const funding = { loanId: loan.id, sourceRef: fundingRef, sequence: 1, businessDate: day, settlementLineId: fundingLine.id };
  const fundingDecision = await approve('fundSecuredLoan', loan.id, buildNidhiLoanFundingApprovalIntent(makerActor, {
    ...funding, loanCode: loan.loanCode, principal: '10000.00', collateralClass: 'GOLD', collateralId: collateral.id,
    sanctionDecisionId: sanctionWorkflow.decisionId, contractHash: quote.quoteHash,
  }));
  const ledgerDecision = await approve('fundSecuredLoan', loan.id, nidhiPostingIntentRef(makerActor, matrix, {
    ...funding, kind: 'loan_funded', subjectRef: loan.id, components: { principal: '10000.00' },
  }));
  const fund = () => runNidhiLedgerTransaction(tx => fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
    ...funding, fundingDecisionId: fundingDecision.id, ledgerDecisionId: ledgerDecision.id,
  }));
  const sanctionedTimeline = await getNidhiLoanTimelineDetail(makerActor, loan.id, day);
  assert.equal(sanctionedTimeline.metrics.totalDisbursedTillDate, '0.00');
  const mapping = { tenantId_key: { tenantId, key: NIDHI_V2_LOAN_INTEREST_ACCOUNT } };
  await prisma.appSetting.update({ where: mapping, data: { value: 'unmapped' } });
  await assert.rejects(fund(), /NIDHI_LOAN_V2_INTEREST_ACCOUNT_REQUIRED/);
  await prisma.appSetting.update({ where: mapping, data: { value: income.code } });
  await prisma.goldLoanCollateral.update({ where: { id: collateral.id }, data: { assessedValue: '10000.00' } });
  await assert.rejects(fund(), /NIDHI_LOAN_SCHEME_RANGE_INVALID/);
  await prisma.goldLoanCollateral.update({ where: { id: collateral.id }, data: { assessedValue: '50000.00' } });
  await prisma.bankStatementLine.update({ where: { id: fundingLine.id }, data: { valueDate: date(repaymentDate) } });
  await assert.rejects(fund(), /NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED/);
  await prisma.bankStatementLine.update({ where: { id: fundingLine.id }, data: { valueDate: date(day) } });
  const funded = await fund();
  assert.equal(funded.loan.status, 'active');
  assert.equal((await fund()).event.id, funded.event.id);

  await t.test('Conditional V2 previews preserve the funded contract, bank evidence and ledger', async () => {
    const bankAndLedger = () => Promise.all([
      prisma.nidhiSecuredLoan.findFirstOrThrow({ where: { ...scope, loanId: loan.id } }),
      prisma.loan.findFirstOrThrow({ where: { ...scope, id: loan.id }, include: { instalments: true } }),
      prisma.nidhiFinancialEvent.findMany({ where: { ...scope, subjectRef: loan.id }, orderBy: { id: 'asc' } }),
      prisma.journalEntry.findMany({ where: scope, orderBy: { id: 'asc' }, include: { lines: { orderBy: { id: 'asc' } } } }),
      prisma.bankStatementLine.findMany({ where: { statementId: statement.id }, orderBy: { id: 'asc' } }),
      prisma.nidhiLoanEconomicRevision.count({ where: { ...scope, loanId: loan.id } }),
      prisma.nidhiLoanSchemeVersion.findUniqueOrThrow({ where: { id: scheme.id } }),
    ]);
    const before = await bankAndLedger();
    const input = { schemeVersionId: scheme.id, principal: '10000.00', tenureMonths: 3, startDate: day };
    const ordinary = await previewCanonicalLoanScheme(makerActor, input);
    const actual = { kind: 'ACTUAL_365_EMI', finalStub: 'REJECT', maxFinalPaymentDifference: '0.05' } as const;
    const scenarios = [actual, { kind: 'INTEREST_ONLY' }, { kind: 'BULLET' }, {
      kind: 'PART_PAYMENT', method: 'REDUCE_INSTALMENT', servicing: {
        accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', through: '2026-06-15',
        receipts: [{ reference: 'comparison-only', valueDate: '2026-06-15', amount: '4200.00' }],
      },
    }] as const;
    for (const scenario of scenarios) {
      const conditionalSchedule = scenario.kind === 'PART_PAYMENT'
        ? { ...scenario, servicing: { ...scenario.servicing, receipts: [...scenario.servicing.receipts] } }
        : scenario;
      const projection = await previewCanonicalLoanScheme(makerActor, { ...input, conditionalSchedule });
      assert.equal(projection.liveExecutionAllowed, false);
      assert.equal(projection.annualRatePct, '12.000123');
      assert.equal(projection.conditionalSchedule?.totalPrincipal, scenario.kind === 'PART_PAYMENT' ? '5900.00' : '10000.00');
      assert.equal(projection.conditionalSchedule?.schedule.at(-1)?.closingPrincipal, '0.00');
      assert.notEqual(projection.previewHash, ordinary.previewHash);
      assert.ok(!('quoteHash' in projection));
      assert.ok(!('decisionRef' in projection));
    }
    await assert.rejects(previewCanonicalLoanScheme({ ...makerActor, branchId: brMadurai.id }, { ...input, conditionalSchedule: actual }));
    assert.deepEqual(await bankAndLedger(), before);
    assert.deepEqual(await previewCanonicalLoanScheme(makerActor, input), ordinary);
  });

  await prisma.appSetting.upsert({ where: { tenantId_key: { tenantId, key: NIDHI_V2_LOAN_ORIGINATION_FLAG } },
    create: { tenantId, key: NIDHI_V2_LOAN_ORIGINATION_FLAG, group: 'features', value: '0' }, update: { value: '0' } });
  await assert.rejects(quoteNidhiSecuredLoanFromServer(makerActor, request), /NIDHI_LOAN_V2_ORIGINATION_DISABLED/);
  await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: scheme.id, decision: 'RETIRE' });
  await assert.rejects(quoteLoanForeclosure(makerActor, { loanId: loan.id, asOfDate: day }), /NIDHI_LOAN_V2_SERVICING_REQUIRED/);

  const payment = { loanId: loan.id, requestKey: 'first-receipt', businessDate: repaymentDate,
    operation: 'REPAYMENT' as const, amount: '1048.39' };
  const payoff = { loanId: loan.id, requestKey: 'final-receipt', businessDate: payoffDate, operation: 'FORECLOSURE' as const };
  const stale = await quoteV2LoanPayment(makerActor, matrix, payoff);
  async function stagePayment(input: typeof payment | typeof payoff, useWorkflow = false) {
    const quoted = await quoteV2LoanPayment(makerActor, matrix, input);
    const line = await bankLine(`bank-remittance-${input.requestKey}`, input.businessDate, '0.00', quoted.amount);
    const bound = await quoteV2LoanPayment(makerActor, matrix, input, line.id);
    const payload = { quote: input, expectedQuoteHash: bound.quoteHash, settlementLineId: line.id };
    if (useWorkflow) {
      const target = { kind: 'loanV2BankPayment', ...payload };
      assert.equal((await previewWorkflow(makerActor, target)).activeRequest, null);
      const workflow = await approveWorkflow(target);
      return { execution: { ...payload, decisionId: workflow.decisionId }, workflowRequestId: workflow.requestId };
    }
    const decision = await approve('repayLoan', loan.id, bound.decisionRef!);
    return { execution: { ...payload, decisionId: decision.id }, workflowRequestId: undefined };
  }
  const { execution: first } = await stagePayment(payment);
  const firstPost = await executeV2LoanPayment(checkerActor, matrix, first);
  async function checkReceiptDay(bankNet: string) {
    const report = await runAutoSubledgerReconciliation(checkerActor, repaymentDate);
    assert.equal(report.held, false, JSON.stringify(report));
    const bankCheck = report.checks.find(check => check.accountId === bankAccountGl.id);
    assert.equal(bankCheck?.bookNet, bankNet);
    assert.equal(bankCheck?.journalNet, bankNet);
  }
  await checkReceiptDay(payment.amount);
  assert.equal((await executeV2LoanPayment(checkerActor, matrix, first)).eventId, firstPost.eventId);
  const returned = await bankLine('v2-bank-return', repaymentDate, '1048.39', '0.00');
  const returnInput = { loanId: loan.id, receiptEventId: firstPost.eventId, settlementLineId: returned.id, businessDate: repaymentDate };
  await assert.rejects(quoteV2LoanReturn(makerActor, { ...returnInput, businessDate: payoffDate }), /NIDHI_LOAN_V2_RETURN_REVIEW_REQUIRED/);
  const returnQuote = await quoteV2LoanReturn(makerActor, returnInput);
  const returnTarget = { kind: 'loanV2BankReturn', ...returnInput };
  assert.equal((await previewWorkflow(makerActor, returnTarget)).intent.decisionRef, returnQuote.decisionRef);
  const returnWorkflow = await approveWorkflow(returnTarget);
  const reversal = await executeV2LoanReturn(checkerActor, returnInput, returnWorkflow.decisionId);
  await checkReceiptDay('0.00');
  assert.equal((await executeV2LoanReturn(checkerActor, returnInput, returnWorkflow.decisionId)).eventId, reversal.eventId);
  const restored = await prisma.loan.findFirstOrThrow({ where: { ...scope, id: loan.id } });
  assert.equal(restored.outstandingPrincipal?.toFixed(2), '10000.00');
  assert.equal(restored.totalCollected.toFixed(2), '0.00');
  const { workflowRequestId, execution: replacement } = await stagePayment({ ...payment, requestKey: 'v2-payment-replacement' }, true);
  const replacementEvent = await executeV2LoanPayment(checkerActor, matrix, replacement);
  await checkReceiptDay(payment.amount);
  await markWorkflowExecuted(checkerActor, { requestId: workflowRequestId, policyDecisionId: replacement.decisionId,
    operationKind: 'loanV2BankPayment', subjectRef: loan.id, financialEventId: replacementEvent.eventId });
  const arrears = await recordLoanClassificationRun(checkerActor, { loanId: loan.id, asOfDate: '2026-06-16', daysPastDue: 892 });
  assert.equal(arrears.daysPastDue, 1);
  const openReport = await buildAuthoritativeEntityComplianceSnapshot(checkerActor, '2026-06-16', matrix);
  assert.equal(openReport.derivedLoanPrincipalOutstanding, '9000.00');
  assert.equal(openReport.ledgerReconciliation.loanPrincipalDiscrepancy, false);
  const loanPolicy = { partialPrepaymentAllowed: false, fullForeclosureAllowed: false, minHoldingMonths: 1,
    foreclosureChargePct: '1.25', accruedInterestMethod: 'ANCHORED_EQUAL_MONTH', penaltyHandling: 'COLLECT_IN_FULL',
    advancePaymentAdjustment: 'ADJUST_PRINCIPAL_FIRST', approvalHierarchy: 'BRANCH_MANAGER_WITHIN_LIMIT' };
  await activate('LOAN_FORECLOSURE_POLICY', loanPolicy);
  await assert.rejects(quoteV2LoanPayment(makerActor, matrix, payoff), /FULL_FORECLOSURE_DISABLED_BY_POLICY/);
  await assert.rejects(quoteV2LoanPayment(makerActor, matrix, { ...payment,
    businessDate: payoffDate, requestKey: 'advance-disabled', amount: '8500.00' }), /PARTIAL_PREPAYMENT_DISABLED_BY_POLICY/);
  const activeLoan = await activate('LOAN_FORECLOSURE_POLICY', { ...loanPolicy, fullForeclosureAllowed: true });
  const activeLimits = await activate('OPERATIONAL_APPROVAL_LIMITS', limits);
  const { workflowRequestId: payoffWorkflowId, execution: final } = await stagePayment(payoff, true);
  await assert.rejects(executeV2LoanPayment(checkerActor, matrix, { ...final, expectedQuoteHash: stale.quoteHash }), /NIDHI_LOAN_V2_PAYMENT_STALE/);
  const payoffQuote = await quoteV2LoanPayment(makerActor, matrix, payoff);
  assert.deepEqual(payoffQuote.amounts, { principal: '9000.00', interest: '46.45' });
  assert.equal(payoffQuote.policyPreview?.foreclosureCharge, '112.50');
  assert.equal(payoffQuote.amount, '9046.45');
  assert.equal(payoffQuote.control?.mandate, 'branch_manager');
  const closed = await executeV2LoanPayment(checkerActor, matrix, final);
  await revokeOperationalPolicy(checkerActor, activeLoan.id, 'End payoff fixture');
  await markWorkflowExecuted(checkerActor, { requestId: payoffWorkflowId, policyDecisionId: final.decisionId,
    operationKind: 'loanV2BankPayment', subjectRef: loan.id, financialEventId: closed.eventId });
  assert.equal((await executeV2LoanPayment(checkerActor, matrix, final)).eventId, closed.eventId);
  const paid = await prisma.loan.findFirstOrThrow({ where: { ...scope, id: loan.id } });
  assert.equal(paid.status, 'closed');
  assert.equal(paid.totalCollected.toFixed(2), '10094.84');
  assert.equal(paid.outstandingPrincipal!.toFixed(2), '0.00');
  const timeline = await getNidhiLoanTimelineDetail(makerActor, loan.id, payoffDate);
  assert.equal(timeline.loan.interestRate, '12.000123');
  assert.equal(timeline.metrics.totalDisbursedTillDate, '10000.00');
  assert.equal(timeline.metrics.calculatedInterestTillDate, '94.84');
  assert.equal(timeline.metrics.interestPaidTillDate, '94.84');
  assert.equal(timeline.metrics.totalPaidTillDate, '10094.84');
  assert.equal(timeline.metrics.totalAccumulatedDueTillDate, '0.00');
  assert.equal(timeline.timeline.filter(row => row.eventType === 'REPAYMENT').length, 2);
  const paidAging = await recordLoanClassificationRun(checkerActor, { loanId: loan.id, asOfDate: '2026-06-16', daysPastDue: 892 });
  assert.equal(paidAging.daysPastDue, 0);
  const paidReport = await buildAuthoritativeEntityComplianceSnapshot(checkerActor, '2026-06-16', matrix);
  assert.equal(paidReport.derivedLoanPrincipalOutstanding, '0.00');
  assert.equal(paidReport.ledgerReconciliation.loanPrincipalDiscrepancy, false);
  const releasedById = checkerId;
  const releaseWorkflow = await approveWorkflow({ kind: 'settleLoan', loanId: loan.id, releasedById });
  await runNidhiLedgerTransaction(tx => settleNidhiSecuredLoanInTx(tx, checkerActor, {
    loanId: loan.id, closureDecisionId: releaseWorkflow.decisionId, releasedById,
  }));
  const events = await prisma.nidhiFinancialEvent.findMany({
    where: { ...scope, subjectRef: loan.id }, include: { journal: { include: { lines: true } } },
  });
  assert.equal(events.length, 5);
  assert.ok(events.every(event => event.journal.totalDebit.eq(event.journal.totalCredit)));
  const interestLines = events.flatMap(event => event.journal.lines.filter(line => line.accountId === income.id));
  const interest = interestLines.reduce((total, line) => total.plus(line.credit).minus(line.debit), new Prisma.Decimal(0));
  assert.equal(interest.toFixed(2), '94.84');

  await t.test(internal ? 'Local synthetic FD, RD and legacy slab publication, opening, receipt, closure and payout'
    : 'V2 amended schedules, signed early closure, and verified death claims reconcile without changing original contracts', async subtest => {
    const chart = {
      sourceLabel: 'Reviewed annual rates', sourceRatePct: '8.00', rateInterpretation: 'NOMINAL_ANNUAL_PCT',
      slabMode: 'FINAL_ANNUAL_RATE', boundaryConvention: 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE',
      rows: [{ sourceLabel: '3 to 6 months', fromMonths: 3, toMonths: 6, ratePct: '0.00' },
        { sourceLabel: '6 to 12 months', fromMonths: 6, toMonths: 12, ratePct: '6.00' }],
    };
    if (internal) {
      chart.rows = ['2.55', '5.10', '7.65', '8.25'].map((ratePct, i) => ({
        sourceLabel: String(i), fromMonths: [1, 3, 6, 9][i], toMonths: [3, 6, 9, 12][i], ratePct,
      }));
    }
    const elapsedRateSchedule = [{ fromMonths: 0, toMonths: 2, annualRate: '5.00' }, { fromMonths: 6, toMonths: 12, annualRate: '8.00' }];
    const closureRevision = async (depositKind: 'FD' | 'RD') => saveOrSubmitClosurePolicy(makerActor, {
      policyCode: 'v2-company-closure-' + depositKind.toLowerCase(), depositKind, effectiveFrom: day, effectiveTo: '2026-12-31',
      sourceClauseRef: 'WP29-CLAUSE-D-10', monthConvention: 'EXACT_CALENDAR_MONTH',
      minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2.00', elapsedRateSchedule: internal ? [{ fromMonths: 6, toMonths: 60, annualRate: '8.00' }] : elapsedRateSchedule, ...(!internal && { proposalChart: chart }),
      priorInterestRecoveryMode: 'OFFSET_FROM_PRINCIPAL_WITH_APPROVAL',
      deceasedClaimPolicy: { exemptFromLockIn: true, requireDeathCertificate: true,
        requireMatchedClaimant: true, defaultInterestBasis: 'ELAPSED_RATE_NO_PENALTY' },
    }, true);
    const revision = await closureRevision('FD');
    const rdRevision = await closureRevision('RD');
    const rdApproved = await reviewPhase3ClosurePolicy(checkerActor, { closurePolicyId: rdRevision.id, action: 'APPROVE', businessDate: day });
    const approved = await reviewPhase3ClosurePolicy(checkerActor, { closurePolicyId: revision.id, action: 'APPROVE', businessDate: day });
    assert.equal(approved.status, 'ACTIVE');
    if (!internal) assert.deepEqual(approved.proposalChartJson, chart);
    const tax = await prisma.nidhiWithholdingPolicy.create({ data: {
      ...scope, policyCode: 'v2-closure-test-tax', residencyType: 'RESIDENT', legislationRef: 'Synthetic sandbox test',
      statutorySectionRef: 'Synthetic Section 393 fixture', taxYearCode: 'FY_2026_27', caEvidenceRef: 'fixture-ca-reviewed',
      taxRegime: 'ITA_2025', productScopesJson: internal ? ['FD', 'RD'] : ['FD'], status: 'APPROVED', thresholdAmount: 500, ratePct: 10, missingPanRatePct: 20,
      appliesFrom: date(day), appliesUntil: date('2026-12-31'), evidenceHash: sha('v2-closure-tax'), makerId, checkerId, approvedAt: new Date(),
    } });
    await prisma.customer.update({ where: { id: baseline.mem1.customerId }, data: { pan: 'ABCDE1234F', kycVerifiedAt: date(day) } });
    const legacy = await prisma.nidhiDepositAccount.findFirstOrThrow({
      where: { ...scope, memberProfileId: baseline.mem1.id, kind: 'FD' }, include: { productVersion: true },
    });
    const depositTerms = depositProductTermsV2.parse({
      currency: 'INR', minimumMonths: 12, maximumMonths: 12, minimumAmount: '1000', maximumAmount: '100000',
      rateBands: [{ minMonths: 12, maxMonths: 12, minAmount: '1000', maxAmount: '100000', annualRate: '8' }],
      calculation: 'DEPOSIT_V2', calculationEngineVersion: 'DEPOSIT_V2', kind: 'FD', rateBasis: 'NOMINAL_ANNUAL_PCT',
      interestMethod: 'SIMPLE', dayCountConvention: 'ACTUAL_365', compoundingFrequency: 'NONE', payoutFrequency: 'MATURITY',
      contributionFrequency: 'LUMP_SUM', firstContribution: 'OPENING', rounding: 'HALF_UP', monthEnd: 'CLAMP',
      partialContributions: false, earlyContributions: false, lateContributions: false,
      calendar: { version: 'fixture-calendar', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
      closurePolicyRef: approved.id, taxPolicyRef: tax.id, disclosureVersionRef: 'fixture-disclosure',
      closureChartDraft: chart, settlementPolicy: { taxTreatment: 'APPROVED_WITHHOLDING_POLICY', evidenceHash: approved.evidenceHash,
        prematureClosure: { policyMode: 'CLIENT_CUSTOM_SLAB', minLockInMonths: internal ? 1 : 3, noInterestBeforeMonths: internal ? 1 : 6,
          penaltyRateReductionPct: '2.00', elapsedRates: chart.rows.map(row => ({ fromMonths: row.fromMonths, toMonths: row.toMonths, annualRate: row.ratePct })) } },
    });
    const version = await prisma.nidhiDepositProductVersion.create({ data: {
      ...scope, productId: legacy.productVersion.productId, limitsId: legacy.productVersion.limitsId,
      versionCode: 'v2-preclosure-fixture', effectiveFrom: date(day), effectiveTo: date('2026-12-31'),
      terms: depositTerms, evidenceHash: sha('fixture-v2-deposit-version'), status: 'ACTIVE', makerId, checkerId, approvedAt: new Date(),
    } });
    const rdTerms = depositProductTermsV2.parse({ ...depositTerms, kind: 'RD', contributionFrequency: 'MONTHLY',
      closurePolicyRef: rdApproved.id, settlementPolicy: { ...depositTerms.settlementPolicy, evidenceHash: rdApproved.evidenceHash } });
    const rdProduct = await prisma.nidhiDepositProduct.create({ data: { ...scope, kind: 'RD', code: 'RD-GOV' } });
    const rdVersion = await prisma.nidhiDepositProductVersion.create({ data: { ...scope, productId: rdProduct.id,
      limitsId: version.limitsId, versionCode: 'rd-preclosure', effectiveFrom: version.effectiveFrom, effectiveTo: version.effectiveTo,
      terms: rdTerms, evidenceHash: sha('rd-preclosure'), status: 'ACTIVE', makerId, checkerId, approvedAt: new Date() } });
    const periodicTerms = depositProductTermsV2.parse({ ...depositTerms, payoutFrequency: 'MONTHLY' });
    const periodicVersion = await prisma.nidhiDepositProductVersion.create({ data: {
      ...scope, productId: version.productId, limitsId: version.limitsId, versionCode: 'v2-periodic-recovery-fixture',
      effectiveFrom: version.effectiveFrom, effectiveTo: version.effectiveTo, terms: periodicTerms,
      evidenceHash: sha('v2-periodic-recovery-version'), status: 'ACTIVE', makerId, checkerId, approvedAt: new Date(),
    } });
    const untaxed = await prisma.nidhiWithholdingPolicy.create({ data: {
      ...scope, policyCode: 'v2-death-test-tax', residencyType: 'RESIDENT', legislationRef: 'Synthetic test only',
      taxRegime: 'SANDBOX_NO_WITHHOLDING', isSyntheticNoWithholding: true, productScopesJson: ['FD'],
      status: 'APPROVED', thresholdAmount: 0, ratePct: 0, missingPanRatePct: 0, appliesFrom: date(day),
      appliesUntil: date('2026-12-31'), evidenceHash: sha('v2-death-test-tax'), makerId, checkerId, approvedAt: new Date(),
    } });
    const deathTerms = depositProductTermsV2.parse({ ...depositTerms, taxPolicyRef: untaxed.id });
    const deathVersion = await prisma.nidhiDepositProductVersion.create({ data: {
      ...scope, productId: version.productId, limitsId: version.limitsId, versionCode: 'v2-death-fixture',
      effectiveFrom: version.effectiveFrom, effectiveTo: version.effectiveTo, terms: deathTerms,
      evidenceHash: sha('v2-death-version'), status: 'ACTIVE', makerId, checkerId, approvedAt: new Date(),
    } });
    const beneficiaryCif = await prisma.customer.create({ data: { ...scope, customerCode: 'verified-v2-beneficiary',
      name: 'Synthetic Beneficiary', phone: '9000001234', businessType: 'individual', pan: 'ZYXPA9876F',
      kycStatus: 'verified', kycVerifiedAt: date(day), kycVerifiedById: checkerId } });
    const beneficiary = await prisma.nidhiMemberProfile.create({ data: { ...scope, customerId: beneficiaryCif.id,
      memberNumber: 'verified-v2-beneficiary', dateOfBirth: date('1985-07-01'), membershipStatus: 'approved',
      evidenceHash: sha('member-beneficiary'), makerId, checkerId, joinedAt: date(day) } });
    const { id: _taxId, createdAt: _created, ...taxData } = tax;
    void _taxId;
    void _created;
    const beneficiaryTax = await prisma.nidhiWithholdingPolicy.create({ data: { ...taxData,
      productScopesJson: ['FD'], policyCode: 'v2-beneficiary-tax', thresholdAmount: '50.00', evidenceHash: sha('v2-beneficiary-tax') } });
    const beneficiaryTerms = depositProductTermsV2.parse({ ...depositTerms, taxPolicyRef: beneficiaryTax.id });
    const beneficiaryVersion = await prisma.nidhiDepositProductVersion.create({ data: {
      ...scope, productId: version.productId, limitsId: version.limitsId, versionCode: 'v2-beneficiary-fixture',
      effectiveFrom: version.effectiveFrom, effectiveTo: version.effectiveTo, terms: beneficiaryTerms,
      evidenceHash: sha('v2-beneficiary-version'), status: 'ACTIVE', makerId, checkerId, approvedAt: new Date(),
    } });
    const secondCif = await prisma.customer.create({ data: { ...scope, customerCode: 'verified-v2-second-beneficiary',
      name: 'Synthetic Second Beneficiary', pan: 'ABCDE4455A', phone: '9876543272', businessType: 'individual', status: 'active',
      kycStatus: 'verified', kycVerifiedAt: date(day) } });
    const secondBeneficiary = await prisma.nidhiMemberProfile.create({ data: { ...scope, customerId: secondCif.id,
      memberNumber: 'verified-v2-second-beneficiary', dateOfBirth: date('1986-07-01'), membershipStatus: 'approved',
      evidenceHash: sha('second-member-beneficiary'), makerId, checkerId, joinedAt: date(day) } });
    const ownerCif = await prisma.customer.create({ data: { ...scope, customerCode: 'original-maturity-deductee',
      name: 'Synthetic Original Deductee', phone: '9876543293', pan: 'ABCDE3344A', businessType: 'individual',
      status: 'active', kycStatus: 'verified', kycVerifiedAt: date(day) } });
    const bookedOwner = await prisma.nidhiMemberProfile.create({ data: { ...scope, customerId: ownerCif.id,
      memberNumber: 'original-maturity-deductee', dateOfBirth: date('1980-08-01'), membershipStatus: 'approved',
      evidenceHash: sha('original-maturity-deductee'), makerId, checkerId, joinedAt: date(day) } });
    const maturityTerms = depositProductTermsV2.parse({ ...deathTerms, minimumMonths: 1, maximumMonths: 1,
      rateBands: [{ ...deathTerms.rateBands[0], minMonths: 1, maxMonths: 1 }] });
    const maturityVersion = await prisma.nidhiDepositProductVersion.create({ data: {
      ...scope, productId: version.productId, limitsId: version.limitsId, versionCode: 'v2-maturity-claim',
      effectiveFrom: version.effectiveFrom, effectiveTo: version.effectiveTo, terms: maturityTerms,
      evidenceHash: sha('v2-maturity-claim'), status: 'ACTIVE', makerId, checkerId, approvedAt: new Date(),
    } });
    const taxedMaturityTerms = depositProductTermsV2.parse({ ...maturityTerms, taxPolicyRef: beneficiaryTax.id });
    const taxedMaturityVersion = await prisma.nidhiDepositProductVersion.create({ data: {
      ...scope, productId: version.productId, limitsId: version.limitsId, versionCode: 'v2-taxed-maturity-claim',
      effectiveFrom: version.effectiveFrom, effectiveTo: version.effectiveTo, terms: taxedMaturityTerms,
      evidenceHash: sha('v2-taxed-maturity-claim'), status: 'ACTIVE', makerId, checkerId, approvedAt: new Date(),
    } });
    const bankStatement = await prisma.bankStatement.create({ data: {
      bankAccountId: bank.id, fileName: 'v2-deposit-fixtures.csv', fileFormat: 'nidhi_synthetic_csv', fileHash: sha('v2-deposit-statement'),
      statementFrom: date(day), statementTo: date('2026-12-31'), openingBalance: '100000.00', closingBalance: '104455.55', importedById: makerId,
    } });
    const addLine = (reference: string, iso: string, debit: string, credit: string) => prisma.bankStatementLine.create({
      data: { statementId: bankStatement.id, reference, description: reference, postingDate: date(iso), debit, credit },
    });
    if (internal) await prisma.nidhiMemberNominee.create({ data: {
      ...scope, memberProfileId: legacy.memberProfileId, scopeType: 'MEMBER', revision: 'internal-nominee',
      nomineeNumber: 1, nomineeName: 'Training Nominee', relationship: 'Sibling', sharePct: 100,
      nomineeRef: 'internal-nominee', effectiveFrom: date(day), evidenceHash: sha('internal-nominee'),
      status: 'VERIFIED', declarationAccepted: true, makerId, checkerId, verifiedAt: date(day),
    } });
    async function openInternal(kind: 'FD' | 'RD', code: string) {
      const disclosure = await prisma.nidhiDisclosureTemplateRevision.create({ data: {
        ...scope, depositKind: kind, category: 'DISCLOSURES', templateCode: code, title: code, language: 'en',
        effectiveFrom: date(day), effectiveTo: date('2026-12-31'), bodyMarkdown: code, requiredNoticesJson: [],
        regulatoryClauseRefsJson: [], mergeFieldsJson: [], evidenceHash: sha(code), makerId, checkerId, approvedAt: new Date(),
      } });
      const original = kind === 'FD' ? depositTerms : rdTerms;
      const legacySlab = code === 'internal-legacy';
      const saved = await saveDepositSchemeDraft(makerActor, {
        name: code, code, kind, versionCode: 'v1', effectiveFrom: day, effectiveThrough: '2026-12-30',
        terms: legacySlab ? {
          currency: 'INR', minimumMonths: 12, maximumMonths: 12, minimumAmount: '1000', maximumAmount: '100000',
          rateBands: original.rateBands.map(b => ({ ...b, annualRate: '10.25' })), calculation: 'SIMPLE_ACTUAL_365',
          contributionFrequency: 'LUMP_SUM', firstContribution: 'OPENING', payoutFrequency: 'MATURITY', rounding: 'HALF_UP',
          monthEnd: 'CLAMP', calendar: original.calendar, partialContributions: false, earlyContributions: false, lateContributions: false,
          closurePolicyRef: code, taxPolicyRef: tax.id, disclosureVersionRef: disclosure.id,
          settlementPolicy: { taxTreatment: 'APPROVED_WITHHOLDING_POLICY', evidenceHash: sha(code), prematureClosure: {
            policyMode: 'CLIENT_CUSTOM_SLAB', minLockInMonths: 1, noInterestBeforeMonths: 1, penaltyRateReductionPct: '0',
            elapsedRates: chart.rows.map((row, i) => ({ fromMonths: row.fromMonths + (i ? 1 : 0), toMonths: row.toMonths, annualRate: row.ratePct })),
          } },
        } : { ...original, disclosureVersionRef: disclosure.id,
          rateBands: original.rateBands.map(b => ({ ...b, annualRate: '10.25' })) },
      });
      await submitDepositSchemeVersion(makerActor, saved.id);
      await reviewDepositSchemeVersion(checkerActor, { versionId: saved.id, action: 'APPROVE_AND_PUBLISH', businessDate: day });
      const input = { openedOn: day, tenureMonths: 12, amount: '10000.00' };
      const offered = await quoteNidhiDeposit(makerActor, code, input);
      const application = await applyNidhiDepositAccount(makerActor, { ...input, productCode: code, memberId: legacy.memberProfileId,
        requestKey: code, quoteHash: offered.quoteHash, evidenceHash: sha(code) });
      const decision = await approve('openDeposit', application.id, depositAccountAdmissionIntent(makerActor, application));
      const admitted = await approveNidhiDepositAccount(checkerActor, application.id, decision.id);
      if (kind === 'FD') {
        const draft = fixedDepositFundingDraft(admitted);
        const line = await addLine(draft.sourceRef, day, '0.00', input.amount);
        const funding = await approve('openDeposit', admitted.id, nidhiPostingIntentRef(makerActor, matrix, draft));
        await fundNidhiFixedDeposit(checkerActor, matrix, admitted.id, funding.id, line.id);
      } else {
        const receipt = { accountId: admitted.id, requestKey: code, valueDate: day, amount: input.amount, mode: 'BRANCH_CASH' as const };
        const quoted = await quoteNidhiRecurringReceipt(makerActor, receipt);
        const funding = await approve('acceptDeposit', admitted.id, nidhiPostingIntentRef(makerActor, matrix, quoted.draft));
        await postNidhiRecurringReceipt(checkerActor, matrix, receipt, funding.id);
      }
      return prisma.nidhiDepositAccount.findFirstOrThrow({ where: { ...scope, id: admitted.id, status: 'active' } });
    }
    for (const fixture of internal ? ['internal-fd', 'internal-rd', 'internal-legacy'].map(name => ({
      name, valueDate: payoffDate, accrued: '0.00', expected: '21.66', adjustment: 'accrualIncrease', delta: '21.66', tax: '0.00',
    })) : [
      { name: 'rd-closure', valueDate: '2026-08-15', accrued: '67.95', expected: '0.00', adjustment: 'accrualReduction', delta: '67.95', tax: '0.00' },
      { name: 'locked-rate-window', valueDate: '2026-08-15', accrued: '67.95', expected: '0.00', adjustment: 'accrualReduction', delta: '67.95', tax: '0.00' },
      { name: 'elapsed-rate-window', valueDate: '2026-11-15', accrued: '0.00', expected: '302.47', adjustment: 'accrualIncrease', delta: '302.47', tax: '0.00' },
      { name: 'cumulative-tax-window', valueDate: '2026-11-15', accrued: '0.00', expected: '302.47', adjustment: 'accrualIncrease', delta: '302.47', tax: '60.49' },
      { name: 'signed-interest-recovery', valueDate: '2026-08-15', accrued: '67.95', expected: '0.00', adjustment: 'recovery', delta: '67.95', tax: '0.00' },
      { name: 'v2-fd-collateral', valueDate: '2026-11-15', accrued: '0.00', expected: '0.00', adjustment: '', delta: '', tax: '0.00' },
      { name: 'v2-verified-death', valueDate: payoffDate, accrued: '0.00', expected: '42.47', adjustment: '', delta: '', tax: '0.00' },
      { name: 'v2-survivor-death', valueDate: payoffDate, accrued: '0.00', expected: '42.47', adjustment: '', delta: '', tax: '0.00' },
      { name: 'v2-heir-death', valueDate: payoffDate, accrued: '0.00', expected: '42.47', adjustment: '', delta: '', tax: '8.49' },
      { name: 'v2-disputed-maturity', valueDate: '2026-07-15', accrued: '67.95', expected: '67.95', adjustment: '', delta: '', tax: '0.00' },
      { name: 'v2-booked-maturity', valueDate: '2026-07-16', accrued: '67.95', expected: '67.95', adjustment: '', delta: '', tax: '0.00' },
      { name: 'v2-booked-taxed-maturity', valueDate: '2026-07-17', accrued: '67.95', expected: '67.95', adjustment: '', delta: '', tax: '6.80' },
    ]) {
      await runNidhiLedgerTransaction(tx => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, scope.appType, date(fixture.valueDate)));
      const before = await prisma.$transaction(tx => computeEffectiveDepositLiabilityInTx(tx, tenantId, scope.appType, date(fixture.valueDate)));
      const recover = fixture.adjustment === 'recovery';
      const death = fixture.name.endsWith('-death');
      const extendedDeath = fixture.name === 'v2-survivor-death' || fixture.name === 'v2-heir-death';
      const bookedTax = fixture.name === 'v2-booked-taxed-maturity';
      const maturityClaim = fixture.name === 'v2-disputed-maturity' || fixture.name === 'v2-booked-maturity' || bookedTax;
      const taxedSplit = fixture.name === 'v2-disputed-maturity';
      const tenureMonths = maturityClaim ? 1 : 12;
      const rd = fixture.name === 'rd-closure' || fixture.name === 'internal-rd';
      const contractedVersion = rd ? rdVersion : taxedSplit || bookedTax ? taxedMaturityVersion : maturityClaim ? maturityVersion : extendedDeath ? beneficiaryVersion : death ? deathVersion : recover ? periodicVersion : version;
      const contract = calculateDepositPreview(rd ? rdTerms : taxedSplit || bookedTax ? taxedMaturityTerms : maturityClaim ? maturityTerms : extendedDeath ? beneficiaryTerms : death ? deathTerms : recover ? periodicTerms : depositTerms,
        { openedOn: day, tenureMonths, amount: '10000.00' });
      const account = internal ? await openInternal(rd ? 'RD' : 'FD', fixture.name) : await prisma.nidhiDepositAccount.create({ data: {
        ...scope, kind: rd ? 'RD' : 'FD', memberProfileId: bookedTax ? bookedOwner.id : legacy.memberProfileId, shareTermsId: legacy.shareTermsId,
        eligibleShareCount: legacy.eligibleShareCount, nomineeRevision: legacy.nomineeRevision, productVersionId: contractedVersion.id,
        accountNumber: fixture.name, requestKey: fixture.name, openedOn: date(day), maturityDate: date(contract.maturityDate),
        tenureMonths, contractedAmount: '10000.00', annualRate: contract.annualRate, quoteHash: depositQuoteHash(contractedVersion.id, contract),
        evidenceHash: sha(fixture.name), status: 'active', makerId, checkerId, approvedAt: new Date(),
      } });
      if (!internal) {
        const fundingDraft = { kind: rd ? 'rd_branch_receipt' as const : 'fd_receipt' as const, subjectRef: account.id, sourceRef: `deposit-fund-${fixture.name}`,
          sequence: 1, businessDate: day, components: { principal: '10000.00' } };
        const bankCredit = rd ? null : await addLine(fundingDraft.sourceRef, day, '0.00', '10000.00');
        const fundedDecision = await approve(rd ? 'acceptDeposit' : 'openDeposit', account.id, nidhiPostingIntentRef(makerActor, matrix, fundingDraft));
        await runNidhiLedgerTransaction(async tx => {
          const funded = await postNidhiSandboxEventInTx(tx, checkerActor, matrix, {
            ...fundingDraft, decisionId: fundedDecision.id, settlementLineId: bankCredit?.id,
          });
          await tx.nidhiDepositContribution.create({ data: { ...scope, accountId: account.id, requestKey: fixture.name,
            amount: '10000.00', valueDate: date(day), eventId: funded.event.id } });
        });
      }
      if (maturityClaim) {
        const wasBooked = fixture.name === 'v2-booked-maturity' || bookedTax;
        await subtest.test(bookedTax ? 'An approved tax reallocation preserves all original booked rows and unlocks net payouts'
          : wasBooked ? 'Resolved payees draw on the original unclaimed maturity without a second liability'
          : 'Disputed post-maturity claim holds ordinary payout and reconciles both bank debits', async () => {
          const accrued = { kind: 'interest_accrued' as const, subjectRef: account.id, sourceRef: `accrue-${fixture.name}`,
            sequence: 1, businessDate: payoffDate, components: { interest: '67.95' } };
          const accrueDecision = await approve('payInterest', account.id, nidhiPostingIntentRef(makerActor, matrix, accrued));
          await runNidhiLedgerTransaction(async tx => {
            const posted = await postNidhiSandboxEventInTx(tx, checkerActor, matrix, { ...accrued, decisionId: accrueDecision.id });
            await tx.nidhiDepositAccrual.create({ data: { ...scope, accountId: account.id,
              amount: '67.95', through: date(payoffDate), eventId: posted.event.id } });
          });
          const input = { accountId: account.id, requestKey: 'maturity', settlementType: 'MATURITY' as const,
            requestedDate: payoffDate, businessDate: payoffDate, evidenceHash: sha(fixture.name), policyVersionId };
          if (wasBooked && !bookedTax) {
            const maturity = { processingMode: 'MANUAL', settlementInstructions: 'Verify bank debit',
              renewalInstructions: 'Require consent', outstandingAdjustmentAllowed: false, taxDeductionRequired: false,
              approvalLimit: '12000', settlementTimelineDays: 5 };
            await activate('MATURITY_CLOSURE_POLICY', { ...maturity, allowedPaymentMethods: ['INTERNAL_TRANSFER'] });
            const held = await quoteNidhiSettlement(makerActor, { ...input, requestKey: 'ineligible-bank-transfer' });
            assert.equal(held.status, 'REVIEW_REQUIRED');
            await activate('MATURITY_CLOSURE_POLICY', { ...maturity, allowedPaymentMethods: ['BANK_TRANSFER'] });
          }
          const bookingEvidence = await document(account.id, 'contractual-maturity-reconciliation');
          const book = async (settlement: Awaited<ReturnType<typeof quoteNidhiSettlement>>, day: string, unclaimed: boolean) => {
            const approval = await approveWorkflow({ kind: 'approveSettlement', settlementId: settlement.id, businessDate: day }, [bookingEvidence.id]);
            const liability = await approveWorkflow({ kind: 'settlementLiability', postingKind: 'matured', settlementId: settlement.id,
              businessDate: day }, [bookingEvidence.id]);
            const unclaimedDraft = { kind: 'maturity_unclaimed' as const, subjectRef: account.id,
              sourceRef: `settle-unclaimed-${settlement.id}`, sequence: 1, businessDate: day, components: { amount: settlement.netPayable.toFixed(2) } };
            const movement = unclaimed ? await approve('closeDeposit', account.id, nidhiPostingIntentRef(makerActor, matrix, unclaimedDraft)) : null;
            return runNidhiLedgerTransaction(tx => executeNidhiSettlementInTx(tx, checkerActor, matrix, {
              settlementId: settlement.id, expectedQuoteHash: settlement.quoteHash, businessDate: day, decisionId: liability.decisionId,
              approvalDecisionId: approval.decisionId, ...(movement ? { unclaimed: true, unclaimedDecisionId: movement.id } : {}),
            }));
          };
          const existing = wasBooked ? await book(await quoteNidhiSettlement(makerActor, input), payoffDate, true) : null;
          const artifact = (name: string, category?: string) => document(account.id, name, category);
          const [certificate, identity, entitlement, destination, resolution, maturityEvidence] = await Promise.all([
            artifact('post-maturity-death'), artifact('representative-id', 'KYC'), artifact('entitlement-petition'),
            artifact('representative-destination'), artifact('final-legal-resolution'), artifact('approved-maturity-only'),
          ]);
          const payees = await Promise.all([beneficiary, secondBeneficiary].map(async (member, index) => ({
            memberId: member.id, amount: index === 0 ? '6000.00' : bookedTax ? '4061.15' : '4067.95', bankReference: `${fixture.name}-payee-${index}`,
            identityEvidenceId: (await artifact(`identity-${index}`, 'KYC')).id,
            destinationEvidenceId: (await artifact(`destination-${index}`)).id,
            ...(taxedSplit ? { interest: index === 0 ? '60.00' : '7.95', panEvidenceId: (await artifact(`pan-${index}`, 'KYC')).id } : {}),
          })));
          const proposal = { accountId: account.id, requestKey: 'resolved-maturity', deathDate: '2026-06-20',
            deathCertificateId: certificate.id, claimantIdentityId: identity.id, entitlementEvidenceId: entitlement.id,
            destinationEvidenceId: destination.id, resolvedEntitlement: { resolutionEvidenceId: resolution.id, payees,
              ...(taxedSplit ? { withholding: { policyId: beneficiaryTax.id, evidenceId: (await artifact('tax-allocation-review')).id } } : {}) },
            postMaturity: { evidenceId: maturityEvidence.id, settlementId: existing?.settlement.id } };
          if (!wasBooked) {
            await prisma.appSetting.create({ data: { tenantId, key: NIDHI_V2_EXCEPTIONAL_DEATH_CLAIM_FLAG, value: '1', group: 'features' } });
            await assert.rejects(proposeV2DeathClaim(makerActor, proposal), /NIDHI_V2_DEATH_CLAIM_WITHHOLDING_REVIEW_REQUIRED/);
            await prisma.appSetting.create({ data: { tenantId, key: NIDHI_V2_MULTI_BENEFICIARY_TAX_FLAG, value: '1', group: 'features' } });
          }
          const claim = await proposeV2DeathClaim(makerActor, proposal);
          const competing = await proposeV2DeathClaim(makerActor, { ...proposal, requestKey: 'competing-claim' });
          const review = { claimId: claim.id, action: 'APPROVE' as const, notes: 'Reviewed synthetic legal order and both exact entitlements.' };
          await assert.rejects(reviewV2DeathClaim(checkerActor, review), /NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED/);
          if (!wasBooked) await assert.rejects(quoteNidhiSettlement(makerActor, input), /NIDHI_V2_DEATH_CLAIM_APPROVAL_REQUIRED/);
          await reviewV2DeathClaim(checkerActor, { ...review, claimId: competing.id, action: 'REJECT' });
          await reviewV2DeathClaim(checkerActor, review);
          const quoted = existing?.settlement ?? await quoteNidhiSettlement(makerActor, { ...input,
            requestKey: 'resolved-death', settlementType: 'DECEASED_CLAIM', requestedDate: fixture.valueDate,
            businessDate: fixture.valueDate, deathClaimId: claim.id });
          assert.equal(quoted.grossEarnedInterest.toFixed(2), '67.95');
          assert.equal(quoted.netPayable.toFixed(2), taxedSplit ? '10061.95' : bookedTax ? '10061.15' : '10067.95');
          assert.equal(quoted.taxWithheld.toFixed(2), taxedSplit ? '6.00' : bookedTax ? '6.80' : '0.00');
          if (!existing) await book(quoted, fixture.valueDate, false);
          if (taxedSplit) {
            const credits = await prisma.nidhiTaxEventLedger.findMany({ where: { ...scope, claimSettlementId: quoted.id } });
            assert.equal(credits.length, 2);
            assert.equal(credits.find(row => row.memberProfileId === beneficiary.id)?.taxDeducted.toFixed(2), '6.00');
            assert.equal(credits.find(row => row.memberProfileId === secondBeneficiary.id)?.taxDeducted.toFixed(2), '0.00');
          }
          const first = payees[0];
          const wrong = await addLine(first.bankReference, fixture.valueDate, '6000.01', '0.00');
          const payoutTarget = { kind: 'maturityPayout', settlementId: quoted.id, businessDate: fixture.valueDate };
          if (bookedTax) {
            const exact = await addLine(first.bankReference, fixture.valueDate, first.amount, '0.00');
            await assert.rejects(previewWorkflow(makerActor, { ...payoutTarget, settlementLineId: exact.id }),
              /NIDHI_CLAIM_TAX_REALLOCATION_REQUIRED/);
            const originalCredit = await prisma.nidhiTaxEventLedger.findFirstOrThrow({ where: {
              ...scope, sourceEventType: 'MATURITY_PAYOUT', sourceEventId: quoted.id,
            } });
            const [declaration, taxReview] = await Promise.all([
              document(originalCredit.id, 'original-deductee-tax-declaration'), document(originalCredit.id, 'signed-credit-allocation'),
            ]);
            const proposal = {
              taxEventId: originalCredit.id, requestKey: 'booked-maturity-tax-shares', declarationId: declaration.id,
              reviewEvidenceId: taxReview.id, reason: 'Assign the existing tax credit to the verified succession beneficiaries.',
              allocations: [
                { memberId: beneficiary.id, interest: '60.00', withholding: '6.00' },
                { memberId: secondBeneficiary.id, interest: '7.95', withholding: '0.80' },
              ],
            };
            await assert.rejects(submitClaimTaxReallocation(makerActor, proposal), /NIDHI_CLAIM_TAX_REALLOCATION_DISABLED/);
            await prisma.appSetting.create({ data: { tenantId, key: NIDHI_CLAIM_TAX_REALLOCATION_FLAG, value: '1', group: 'features' } });
            await assert.rejects(submitClaimTaxReallocation(makerActor, { ...proposal,
              allocations: [{ memberId: beneficiary.id, interest: '67.95', withholding: '6.79' }] }), /NIDHI_CLAIM_TAX_REALLOCATION_TOTALS/);
            const snapshot = async () => {
              const events = await prisma.nidhiFinancialEvent.findMany({
                where: { ...scope, subjectRef: account.id }, orderBy: { id: 'asc' },
                include: { journal: { include: { lines: { orderBy: { id: 'asc' } } } }, bankEvidence: true },
              });
              return {
                events, cash: await prisma.accountEntry.findMany({
                  where: { ...scope, referenceId: { in: events.map(event => event.id) } }, orderBy: { id: 'asc' },
                }), credit: await prisma.nidhiTaxEventLedger.findUniqueOrThrow({ where: { id: originalCredit.id } }),
                settlement: await prisma.nidhiDepositSettlement.findUniqueOrThrow({ where: { id: quoted.id } }),
              };
            };
            const beforeReview = await snapshot();
            const pending = await submitClaimTaxReallocation(makerActor, proposal);
            const decision = { reviewId: pending.id, expectedHash: pending.snapshotHash, action: 'APPROVE' as const,
              notes: 'Verified the source credit, declaration and exact tax shares.' };
            assert.deepEqual(await submitClaimTaxReallocation(makerActor, proposal), pending);
            await assert.rejects(decideClaimTaxReallocation(makerActor, decision));
            await assert.rejects(decideClaimTaxReallocation({ ...checkerActor, branchId: brMadurai.id }, decision));
            await assert.rejects(decideClaimTaxReallocation(checkerActor, { ...decision, expectedHash: '0'.repeat(64) }),
              /NIDHI_CLAIM_TAX_REALLOCATION_STALE/);
            const returned = await decideClaimTaxReallocation(checkerActor, { ...decision, action: 'RETURN', notes: 'Retain the original report in the approval packet.' });
            assert.equal(returned.status, 'RETURNED');
            assert.deepEqual(await snapshot(), beforeReview);
            const successor = await submitClaimTaxReallocation(makerActor, { ...proposal, requestKey: 'returned-tax-shares-revision',
              reason: 'Retained the original report with the succession evidence.' });
            const approvedDecision = { ...decision, reviewId: successor.id, expectedHash: successor.snapshotHash };
            const approved = await decideClaimTaxReallocation(checkerActor, approvedDecision);
            assert.equal(approved.status, 'APPROVED');
            assert.deepEqual(await decideClaimTaxReallocation(checkerActor, approvedDecision), approved);
            assert.deepEqual(await snapshot(), beforeReview);
            await assert.rejects(prisma.nidhiClaimTaxReallocation.update({ where: { id: successor.id }, data: { reason: 'tampered' } }),
              /IMMUTABLE_NIDHI_CLAIM_TAX_REALLOCATION/);
            const filing = await listClaimTaxReallocations(checkerActor, {});
            assert.equal(filing.records.find(entry => entry.id === originalCredit.id)?.reviews[0]?.status, 'APPROVED');
            await prisma.appSetting.update({
              where: { tenantId_key: { tenantId, key: NIDHI_CLAIM_TAX_REALLOCATION_FLAG } }, data: { value: '0' },
            });
            await assert.rejects(submitClaimTaxReallocation(makerActor, proposal), /NIDHI_CLAIM_TAX_REALLOCATION_DISABLED/);
            assert.deepEqual(await snapshot(), beforeReview);
            const attribution = async (pan: string) => prisma.$transaction(tx => claimTaxAttributionDelta(tx,
              { tenantId, appType: scope.appType }, originalCredit.taxYearCode, originalCredit.taxRegime, date(fixture.valueDate), sha(pan)));
            assert.equal((await attribution('ABCDE3344A')).tax.toFixed(2), '-6.80');
            assert.equal((await attribution('ZYXPA9876F')).tax.toFixed(2), '6.00');
            assert.equal((await attribution('ABCDE4455A')).tax.toFixed(2), '0.80');
            const nextQuote = async (memberId: string) => prisma.$transaction(tx => resolveV2SettlementWithholding(tx, checkerActor, {
              accountId: legacy.id, memberId, kind: 'FD', triggerDate: date(fixture.valueDate), grossInterest: '1.00', policy: beneficiaryTax,
            }));
            const originalHistory = await nextQuote(bookedOwner.id);
            assert.equal(originalHistory?.calculation.priorCumulativeTax, '0.00');
            assert.equal(originalHistory?.calculation.priorCumulativeGross, '0.00');
            const successorHistory = await nextQuote(beneficiary.id);
            assert.equal(successorHistory?.calculation.priorCumulativeGross, '204.94');
            assert.equal(successorHistory?.calculation.priorCumulativeTax, '20.49');
            assert.deepEqual(successorHistory?.quoteEvidence.taxReallocationIds, [successor.id]);
          }
          await assert.rejects(previewWorkflow(makerActor, { ...payoutTarget, settlementLineId: wrong.id }),
            /NIDHI_V2_DEATH_CLAIM_BANK_EVIDENCE_REQUIRED/);
          const send = async (payee: typeof first) => {
            const line = await addLine(payee.bankReference, fixture.valueDate, taxedSplit && payee === first ? '5994.00' : payee.amount, '0.00');
            const approved = await approveWorkflow({ ...payoutTarget, settlementLineId: line.id }, [resolution.id]);
            const replay = () => settleNidhiMaturityPayout(checkerActor, matrix, { settlementId: quoted.id,
              businessDate: fixture.valueDate, settlementLineId: line.id, decisionId: approved.decisionId });
            if (bookedTax && payee === first) {
              const [firstAttempt, secondAttempt] = await Promise.all([replay(), replay()]);
              assert.equal(firstAttempt.payoutEventId, secondAttempt.payoutEventId);
              assert.notEqual(firstAttempt.replayed, secondAttempt.replayed);
              assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, bankEvidenceId: line.id } }), 1);
              return { result: firstAttempt, replay };
            }
            return { result: await replay(), replay };
          };
          const paidOne = await send(first);
          assert.equal(paidOne.result.settlement.status, wasBooked ? 'UNCLAIMED' : 'PAYMENT_PENDING');
          assert.equal((await paidOne.replay()).replayed, true);
          const paidTwo = await send(payees[1]);
          assert.equal(paidTwo.result.settlement.status, 'PAID');
          assert.equal((await paidOne.replay()).payoutEventId, paidOne.result.payoutEventId);
          assert.equal((await paidTwo.replay()).replayed, true);
          if (existing) assert.equal(paidTwo.result.settlement.liabilityEventId, existing.settlement.liabilityEventId);
          assert.equal(await prisma.$transaction(tx => computeEffectiveDepositLiabilityInTx(tx, tenantId, scope.appType,
            date(fixture.valueDate))), before);
        });
        continue;
      }
      if (fixture.name === 'v2-fd-collateral') {
        await prisma.appSetting.update({ where: { tenantId_key: { tenantId, key: NIDHI_V2_LOAN_ORIGINATION_FLAG } }, data: { value: '1' } });
        const fdTerms = await proposeNidhiLendingPolicyTerms(makerActor, {
          policyVersionId, collateralClass: 'FD_LIEN', maxLtvPct: '75.00', maxTenureMonths: 24,
          maxRateSpreadPct: '6.00', memberExposureCap: '200000.00', maxValuationAgeDays: 30, maxRescheduleShiftDays: 90,
          evidenceHash: sha('v2-fd-lending-terms'),
        });
        await approveNidhiLendingPolicyTerms(checkerActor, fdTerms.id, sha('v2-fd-lending-terms'));
        const fdScheme = await saveCanonicalLoanSchemeDraft(makerActor, {
          schemeCode: 'v2-loan-fd', name: 'Synthetic V2 FD lien', lendingTermsId: fdTerms.id, collateralClass: 'FD_LIEN',
          effectiveFrom: day, effectiveTo: '2026-12-31', minPrincipal: '1000.00', maxPrincipal: '50000.00',
          minTenureMonths: 2, maxTenureMonths: 24, annualRatePct: '10.123456', maxLtvPct: '70.00',
          pricingMethod: 'REDUCING_BALANCE_V2', evidenceHash: sha('v2-fd-scheme'),
          calculationTerms: { calculationEngineVersion: 'LOAN_V2', interestMethod: 'REDUCING_BALANCE',
            interestAccrualBasis: 'EQUAL_MONTH', repaymentMethod: 'EQUAL_PRINCIPAL', repaymentFrequency: 'MONTHLY',
            rounding: 'HALF_UP', monthEnd: 'CLAMP', servicing: {
              accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD', afterMaturity: 'STOP_AT_MATURITY', charges: 'NO_CHARGES',
            } },
        });
        await reviewCanonicalLoanScheme(makerActor, { schemeVersionId: fdScheme.id, decision: 'SUBMIT' });
        await reviewCanonicalLoanScheme(checkerActor, { schemeVersionId: fdScheme.id, decision: 'APPROVE' });
        const fdQuoteInput = { customerId, collateralClass: 'FD_LIEN' as const, collateralId: account.id,
          requestedPrincipal: '5000.00', tenureMonths: 10, startDate: date(day), schemeVersionId: fdScheme.id };
        await assert.rejects(quoteNidhiSecuredLoanFromServer(makerActor, { ...fdQuoteInput, tenureMonths: 13 }),
          /NIDHI_FD_MATURITY_BEFORE_LOAN_MATURITY/);
        const fdQuote = await quoteNidhiSecuredLoanFromServer(makerActor, fdQuoteInput);
        const fdSanction = {
          customerId, collateralClass: 'FD_LIEN' as const, collateralId: account.id, requestedPrincipal: '5000.00', tenureMonths: 10,
          annualRatePct: 10.123456, loanCode: 'v2-fd-lien-loan', lendingTermsId: fdTerms.id, policyVersionId,
          v2: { schemeVersionId: fdScheme.id, expectedQuoteHash: fdQuote.quoteHash },
        };
        const fdApproval = await approveWorkflow({ kind: 'sanctionLoan', ...fdSanction, startDate: day });
        const fdLoan = await runNidhiLedgerTransaction(tx => sanctionNidhiSecuredLoanInTx(tx, checkerActor, {
          ...fdSanction, startDate: date(day), decisionId: fdApproval.decisionId,
        }));
        await assert.rejects(quoteNidhiSecuredLoanFromServer(makerActor, fdQuoteInput), /NIDHI_DEPOSIT_ENCUMBERED|NIDHI_DEPOSIT_LIEN_ACTIVE/);
        const fdDebit = await addLine('v2-fd-loan-funding', day, '5000.00', '0.00');
        const fdFunding = { loanId: fdLoan.id, sourceRef: 'v2-fd-loan-funding', sequence: 1, businessDate: day, settlementLineId: fdDebit.id };
        const fdUnderwriting = await approve('fundSecuredLoan', fdLoan.id, buildNidhiLoanFundingApprovalIntent(makerActor, {
          ...fdFunding, loanCode: fdLoan.loanCode, principal: '5000.00', collateralClass: 'FD_LIEN', collateralId: account.id,
          sanctionDecisionId: fdApproval.decisionId, contractHash: fdQuote.quoteHash,
        }));
        const fdLedger = await approve('fundSecuredLoan', fdLoan.id, nidhiPostingIntentRef(makerActor, matrix, {
          ...fdFunding, kind: 'loan_funded', subjectRef: fdLoan.id, components: { principal: '5000.00' },
        }));
        const fdFunded = await runNidhiLedgerTransaction(tx => fundNidhiSecuredLoanInTx(tx, checkerActor, matrix, {
          ...fdFunding, fundingDecisionId: fdUnderwriting.id, ledgerDecisionId: fdLedger.id,
        }));
        assert.equal(fdFunded.loan.status, 'active');
        const lien = await prisma.nidhiDepositReservation.findFirstOrThrow({ where: { ...scope, referenceId: fdLoan.id, accountId: account.id } });
        assert.equal(lien.status, 'ACTIVE');
        await subtest.test('Date and economic FD-lien amendments enforce scope, collateral maturity and as-of servicing', async () => {
          const amend = { loanId: fdLoan.id, firstDueDate: '2027-01-15', shiftDays: 7,
            reason: 'Reviewed date-only extension', evidenceHash: sha('v2-date-amendment') };
          await assert.rejects(proposeNidhiLoanReschedule(makerActor, amend), /NIDHI_LOAN_V2_RESCHEDULE_DISABLED/);
          await prisma.appSetting.create({ data: { tenantId, key: NIDHI_V2_LOAN_RESCHEDULE_FLAG, value: '1', group: 'features' } });
          await assert.rejects(proposeNidhiLoanReschedule(makerActor, { ...amend, shiftDays: 70 }), /NIDHI_LOAN_RESCHEDULE_COLLATERAL_MATURITY/);
          await assert.rejects(proposeNidhiLoanReschedule(makerActor, { ...amend, firstDueDate: '2026-12-15' }),
            /NIDHI_LOAN_RESCHEDULE_FUTURE_DATE_REQUIRED/);
          await assert.rejects(proposeNidhiLoanReschedule({ ...makerActor, branchId: brMadurai.id }, amend));
          const [originalLoan, eventCount] = await Promise.all([
            prisma.loan.findUniqueOrThrow({ where: { id: fdLoan.id }, include: { instalments: { orderBy: { instalmentNo: 'asc' } } } }),
            prisma.nidhiFinancialEvent.count({ where: { ...scope, subjectRef: fdLoan.id } }),
          ]);
          const paymentInput = { loanId: fdLoan.id, requestKey: 'date-amendment-receipt', businessDate: '2026-12-24',
            operation: 'REPAYMENT', amount: '100.00' };
          const receivableBefore = await quoteV2LoanPayment(makerActor, matrix, paymentInput);
          const proposed = await proposeNidhiLoanReschedule(makerActor, amend);
          assert.equal((await proposeNidhiLoanReschedule(makerActor, amend)).approvalId, proposed.approvalId);
          const stale = await proposeNidhiLoanReschedule(makerActor, { ...amend, firstDueDate: '2027-02-15', reason: 'A competing extension' });
          await assert.rejects(approveNidhiLoanReschedule(makerActor, proposed.approvalId, proposed.intentHash));
          const revision = await approveNidhiLoanReschedule(checkerActor, proposed.approvalId, proposed.intentHash);
          assert.equal((await approveNidhiLoanReschedule(checkerActor, proposed.approvalId, proposed.intentHash)).id, revision.id);
          await assert.rejects(approveNidhiLoanReschedule(checkerActor, stale.approvalId, stale.intentHash),
            /NIDHI_LOAN_RESCHEDULE_FUTURE_DATE_REQUIRED|NIDHI_LOAN_RESCHEDULE_STALE/);
          const [after, history, revised, receivableAfter] = await Promise.all([
            prisma.loan.findUniqueOrThrow({ where: { id: fdLoan.id }, include: { instalments: { orderBy: { instalmentNo: 'asc' } } } }),
            getNidhiLoanTimelineDetail(makerActor, fdLoan.id, '2026-12-23'),
            getNidhiLoanTimelineDetail(makerActor, fdLoan.id, '2026-12-24'),
            quoteV2LoanPayment(makerActor, matrix, paymentInput),
          ]);
          assert.equal(history.loan.maturityDate, '2027-03-15');
          assert.equal(history.reschedules.length, 0);
          assert.equal(revised.loan.maturityDate, '2027-03-22');
          assert.equal(revised.reschedules[0].id, revision.id);
          assert.equal(revised.instalments.find(row => row.instalmentNo === 8)?.dueDate, '2027-01-22');
          assert.equal(after.endDate?.toISOString(), originalLoan.endDate?.toISOString());
          assert.deepEqual(after.instalments, originalLoan.instalments);
          assert.notEqual(receivableAfter.quoteHash, receivableBefore.quoteHash);
          assert.deepEqual(receivableAfter.amounts, receivableBefore.amounts);
          assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, subjectRef: fdLoan.id } }), eventCount);

          // An economic cutover re-amortizes remaining principal and retains earned interest and arrears.
          const [amendment, policy] = await Promise.all([document(fdLoan.id, 'borrower-amendment'), document(fdLoan.id, 'economic-policy')]);
          const economics = { loanId: fdLoan.id, schemeVersionId: fdScheme.id, tenureMonths: 4, businessDate: '2026-12-24',
            amendmentEvidenceId: amendment.id, policyEvidenceId: policy.id, reason: 'Independently reviewed payment reduction' };
          await assert.rejects(proposeV2LoanRestructure(makerActor, economics), /NIDHI_LOAN_ECONOMIC_RESTRUCTURE_DISABLED/);
          await prisma.appSetting.create({ data: { tenantId, key: NIDHI_V2_LOAN_RESTRUCTURE_FLAG, value: '1', group: 'features' } });
          await runNidhiLedgerTransaction(tx => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, scope.appType, date(economics.businessDate)));
          await assert.rejects(proposeV2LoanRestructure(makerActor, { ...economics, tenureMonths: 5 }), /NIDHI_LOAN_RESCHEDULE_COLLATERAL_MATURITY/);
          const payoff = { ...paymentInput, requestKey: 'economics-payoff', operation: 'FORECLOSURE', amount: undefined };
          const beforeCutover = await quoteV2LoanPayment(makerActor, matrix, payoff);
          const change = await proposeV2LoanRestructure(makerActor, economics);
          assert.equal(change.principal, '5000.00');
          assert.equal(change.carriedInterest, beforeCutover.amounts.interest);
          const review = { approvalId: change.approvalId, expectedHash: change.intentHash };
          await assert.rejects(approveV2LoanRestructure(makerActor, review));
          await assert.rejects(approveV2LoanRestructure(checkerActor, { ...review, expectedHash: sha('changed-terms') }), /NIDHI_LOAN_ECONOMIC_STALE/);
          const effective = await approveV2LoanRestructure(checkerActor, review);
          assert.equal((await approveV2LoanRestructure(checkerActor, review)).replayed, true);
          const afterCutover = await quoteV2LoanPayment(makerActor, matrix, payoff);
          assert.equal(afterCutover.amount, beforeCutover.amount);
          assert.notEqual(afterCutover.quoteHash, beforeCutover.quoteHash);
          assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, subjectRef: fdLoan.id } }), eventCount);
          const amended = await getNidhiLoanTimelineDetail(makerActor, fdLoan.id, economics.businessDate);
          assert.equal(amended.economicRestructure?.id, effective.id);
          assert.equal(amended.loan.maturityDate, '2027-04-24');
          assert.ok(amended.loan.npaDaysOverdue >= 180);
          assert.equal(amended.economicRestructure?.schedule[0].principalComponent, '1250.00');
          const nextDate = '2026-12-25';
          t.mock.timers.setTime(new Date('2026-12-25T17:45:00.000Z').getTime());
          const [secondAmendment, secondPolicy] = await Promise.all([
            document(fdLoan.id, 'second-borrower-amendment'), document(fdLoan.id, 'second-economic-policy'),
          ]);
          const second = { ...economics, businessDate: nextDate, tenureMonths: 3,
            amendmentEvidenceId: secondAmendment.id, policyEvidenceId: secondPolicy.id };
          await assert.rejects(proposeV2LoanRestructure(makerActor, second), /NIDHI_LOAN_ECONOMIC_CUTOFF/);
          await prisma.appSetting.create({ data: { tenantId, key: NIDHI_V2_REPEAT_RESTRUCTURE_FLAG, value: '1', group: 'features' } });
          await assert.rejects(proposeV2LoanRestructure(makerActor, { ...second, amendmentEvidenceId: amendment.id }),
            /NIDHI_LOAN_ECONOMIC_EVIDENCE_REQUIRED/);
          const laterPayoff = { ...payoff, businessDate: nextDate };
          const beforeSecond = await quoteV2LoanPayment(makerActor, matrix, laterPayoff);
          const secondQuote = await proposeV2LoanRestructure(makerActor, second);
          const secondReview = { approvalId: secondQuote.approvalId, expectedHash: secondQuote.intentHash };
          const latest = await approveV2LoanRestructure(checkerActor, secondReview);
          assert.equal((await approveV2LoanRestructure(checkerActor, secondReview)).replayed, true);
          await assert.rejects(proposeV2LoanRestructure(makerActor, second), /NIDHI_LOAN_ECONOMIC_CUTOFF/);
          await prisma.appSetting.updateMany({
            where: { tenantId, key: { in: [NIDHI_V2_LOAN_RESTRUCTURE_FLAG, NIDHI_V2_REPEAT_RESTRUCTURE_FLAG] } },
            data: { value: '0' },
          });
          await assert.rejects(proposeV2LoanRestructure(makerActor, second), /NIDHI_LOAN_ECONOMIC_RESTRUCTURE_DISABLED/);
          assert.deepEqual(await approveV2LoanRestructure(checkerActor, secondReview), { id: latest.id, replayed: true });
          const finalPayoff = await quoteV2LoanPayment(makerActor, matrix, laterPayoff);
          assert.equal(finalPayoff.amount, beforeSecond.amount);
          assert.notEqual(finalPayoff.quoteHash, beforeSecond.quoteHash);
          assert.equal((await getNidhiLoanTimelineDetail(makerActor, fdLoan.id, economics.businessDate)).economicRestructure?.id, effective.id);
          assert.equal((await getNidhiLoanTimelineDetail(makerActor, fdLoan.id, nextDate)).economicRestructure?.id, latest.id);
          assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, subjectRef: fdLoan.id } }), eventCount);
          const settlement = await addLine('bank-economic-payoff', nextDate, '0.00', finalPayoff.amount);
          const accepted = await quoteV2LoanPayment(makerActor, matrix, laterPayoff, settlement.id);
          const approvedPayoff = await approve('repayLoan', fdLoan.id, accepted.decisionRef!);
          const unauthorized = { quote: laterPayoff, expectedQuoteHash: finalPayoff.quoteHash,
            settlementLineId: settlement.id, decisionId: approvedPayoff.id };
          await assert.rejects(executeV2LoanPayment(checkerActor, matrix, unauthorized), /NIDHI_WORKFLOW_COMPLIANCE_BLOCKED/);
          assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, subjectRef: fdLoan.id } }), eventCount);
          await activate('OPERATIONAL_APPROVAL_LIMITS', limits);
          await assert.rejects(executeV2LoanPayment(checkerActor, matrix, unauthorized), /NIDHI_LOAN_V2_PAYMENT_STALE/);
          const fresh = await quoteV2LoanPayment(makerActor, matrix, laterPayoff, settlement.id);
          const freshDecision = await approve('repayLoan', fdLoan.id, fresh.decisionRef!);
          const payment = await executeV2LoanPayment(checkerActor, matrix, { ...unauthorized,
            expectedQuoteHash: fresh.quoteHash, decisionId: freshDecision.id });
          assert.ok(payment.eventId);
          const finalLoan = await prisma.loan.findFirstOrThrow({ where: { ...scope, id: fdLoan.id }, include: { instalments: { orderBy: { instalmentNo: 'asc' } } } });
          assert.equal(finalLoan.outstandingPrincipal?.toFixed(2), '0.00');
          assert.deepEqual(finalLoan.instalments, originalLoan.instalments);
          await assert.rejects(prisma.nidhiLoanEconomicRevision.update({ where: { id: effective.id }, data: { replacementHash: sha('changed') } }),
            /IMMUTABLE_NIDHI_LOAN_ECONOMIC_REVISION/);
          t.mock.timers.setTime(new Date('2026-12-24T17:45:00.000Z').getTime());
        });
        continue;
      }
      if (death) {
        const quoteInput = { accountId: account.id, settlementType: 'DECEASED_CLAIM' as const,
          requestedDate: fixture.valueDate, businessDate: fixture.valueDate, evidenceHash: sha('death-quote'), policyVersionId };
        const unverified = await quoteNidhiSettlement(makerActor, { ...quoteInput, requestKey: 'unverified-death',
          claimantName: 'Unverified Person', claimantRelation: 'Nominee', legalApprovalRef: 'untrusted-reference' });
        assert.equal(unverified.status, 'REVIEW_REQUIRED');
        const nominee = !extendedDeath ? await prisma.nidhiMemberNominee.create({ data: {
          ...scope, memberProfileId: account.memberProfileId, depositAccountId: account.id, scopeType: 'ACCOUNT',
          revision: 'v2-death-nominee', nomineeNumber: 1, nomineeName: 'Synthetic Nominee', relationship: 'Sibling',
          sharePct: 100, nomineeRef: 'v2-synthetic-beneficiary', effectiveFrom: date(day), evidenceHash: sha('nominee'),
          status: 'VERIFIED', declarationAccepted: true, makerId, checkerId, verifiedAt: date(day),
        } }) : null;
        const artifact = (revision: string, category?: string) => document(account.id, revision, category);
        const [certificate, identity, entitlement, destination] = await Promise.all([
          artifact('death-certificate'), artifact('claimant-id', 'KYC'), artifact('legal-entitlement'), artifact('destination-proof'),
        ]);
        const proof = { accountId: account.id, requestKey: 'verified-v2-death', ...(nominee ? { nomineeId: nominee.id } : {}), deathDate: '2026-06-01',
          deathCertificateId: certificate.id, claimantIdentityId: identity.id, entitlementEvidenceId: entitlement.id,
          destinationEvidenceId: destination.id, bankReference: `verified-beneficiary-${fixture.name}` };
        const extras = extendedDeath ? await (async () => {
          const kind = fixture.name === 'v2-survivor-death' ? 'SURVIVOR' as const : 'LEGAL_HEIR' as const;
          if (kind === 'SURVIVOR') await prisma.nidhiDepositJointHolder.createMany({ data: [
            { ...scope, accountId: account.id, memberProfileId: account.memberProfileId, isPrimary: true, holderOrder: 1, createdAt: date(day) },
            { ...scope, accountId: account.id, memberProfileId: beneficiary.id, holderOrder: 2, createdAt: date(day) },
          ] });
          const [authority, panProof, taxReview] = await Promise.all([
            artifact('signed-entitlement-order'), artifact('beneficiary-pan', 'KYC'), artifact('beneficiary-tax-review'),
          ]);
          const additional = { entitlement: { kind, beneficiaryMemberId: beneficiary.id, authorityEvidenceId: authority.id },
            withholding: { beneficiaryMemberId: beneficiary.id, panEvidenceId: panProof.id,
              taxReviewEvidenceId: taxReview.id, withholdingPolicyId: beneficiaryTax.id } };
          if (kind === 'SURVIVOR') {
            await assert.rejects(proposeV2DeathClaim(makerActor, { ...proof, ...additional }), /NIDHI_V2_EXTENDED_DEATH_CLAIM_DISABLED/);
            await prisma.appSetting.create({ data: { tenantId, key: NIDHI_V2_EXTENDED_DEATH_CLAIM_FLAG, value: '1', group: 'features' } });
            await assert.rejects(proposeV2DeathClaim(makerActor, { ...proof, entitlement: { ...additional.entitlement, kind: 'LEGAL_HEIR' } }),
              /NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED/);
          }
          return additional;
        })() : {};
        if (!extendedDeath) {
          await assert.rejects(proposeV2DeathClaim(makerActor, proof), /NIDHI_V2_DEATH_CLAIM_DISABLED/);
          await prisma.appSetting.create({ data: { tenantId, key: 'nidhi_v2_death_claim', value: '1', group: 'features' } });
        }
        await assert.rejects(proposeV2DeathClaim(makerActor, { ...proof, ...extras, destinationEvidenceId: certificate.id }),
          /NIDHI_V2_DEATH_CLAIM_EVIDENCE_REQUIRED/);
        const claim = await proposeV2DeathClaim(makerActor, { ...proof, ...extras });
        assert.equal((await proposeV2DeathClaim(makerActor, { ...proof, ...extras })).id, claim.id);
        await assert.rejects(quoteNidhiSettlement(makerActor, { ...quoteInput, requestKey: 'pending', deathClaimId: claim.id }),
          /NIDHI_V2_DEATH_CLAIM_APPROVAL_REQUIRED/);
        const review = { claimId: claim.id, action: 'APPROVE' as const, notes: 'Verified the four synthetic claim artifacts and the named beneficiary.' };
        await assert.rejects(reviewV2DeathClaim(makerActor, review));
        await assert.rejects(reviewV2DeathClaim({ ...checkerActor, branchId: brMadurai.id }, review));
        if (extendedDeath) {
          const competing = await proposeV2DeathClaim(makerActor, { ...proof, ...extras, requestKey: 'competing-entitlement' });
          await assert.rejects(reviewV2DeathClaim(checkerActor, review), /NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED/);
          await reviewV2DeathClaim(checkerActor, { ...review, claimId: competing.id, action: 'REJECT' });
        }
        await reviewV2DeathClaim(checkerActor, review);
        await assert.rejects(prisma.nidhiDepositDeathClaim.update({ where: { id: claim.id }, data: { proofHash: sha('forged') } }),
          /IMMUTABLE_NIDHI_V2_DEATH_CLAIM/);
        await assert.rejects(quoteNidhiSettlement(makerActor, { ...quoteInput, requestKey: 'bypass-death', settlementType: 'PREMATURE_CLOSURE' }),
          /NIDHI_V2_DEATH_CLAIM_APPROVAL_REQUIRED/);
        const settlement = await quoteNidhiSettlement(makerActor, { ...quoteInput, requestKey: 'verified-death', deathClaimId: claim.id });
        assert.equal(settlement.status, 'QUOTED');
        assert.equal(settlement.eligibleRate.toFixed(2), '5.00');
        assert.equal(settlement.grossEarnedInterest.toFixed(2), fixture.expected);
        assert.equal(settlement.taxWithheld.toFixed(2), fixture.tax);
        assert.equal(settlement.netPayable.toFixed(2), fixture.tax === '0.00' ? '10042.47' : '10033.98');
        const approval = await approveWorkflow({ kind: 'approveSettlement', settlementId: settlement.id, businessDate: fixture.valueDate }, [certificate.id]);
        const liability = await approveWorkflow({ kind: 'settlementLiability', postingKind: 'matured', settlementId: settlement.id, businessDate: fixture.valueDate }, [certificate.id]);
        const booked = await runNidhiLedgerTransaction(tx => executeNidhiSettlementInTx(tx, checkerActor, matrix, {
          settlementId: settlement.id, expectedQuoteHash: settlement.quoteHash, businessDate: fixture.valueDate,
          decisionId: liability.decisionId, approvalDecisionId: approval.decisionId,
        }));
        assert.equal(booked.settlement.status, 'PAYMENT_PENDING');
        if (extendedDeath) {
          const taxable = await prisma.nidhiTaxEventLedger.findFirstOrThrow({ where: { ...scope, sourceEventId: settlement.id } });
          assert.equal(taxable.memberProfileId, beneficiary.id);
          assert.equal(taxable.panDigest, sha('ZYXPA9876F'));
          assert.equal(taxable.priorCumulativeGross.toFixed(2), fixture.tax === '0.00' ? '0.00' : '42.47');
          assert.equal(taxable.taxDeducted.toFixed(2), fixture.tax);
        }
        const payable = settlement.netPayable.toFixed(2);
        const wrongDebit = await addLine(`different-${fixture.name}`, fixture.valueDate, payable, '0.00');
        const correctDebit = await addLine(proof.bankReference, fixture.valueDate, payable, '0.00');
        const payoutTarget = { kind: 'maturityPayout', settlementId: settlement.id, businessDate: fixture.valueDate };
        await assert.rejects(previewWorkflow(makerActor, { ...payoutTarget, businessDate: '2026-06-16', settlementLineId: correctDebit.id }),
          /NIDHI_V2_DEATH_CLAIM_BANK_EVIDENCE_REQUIRED/);
        await assert.rejects(previewWorkflow(makerActor, { ...payoutTarget, settlementLineId: wrongDebit.id }),
          /NIDHI_V2_DEATH_CLAIM_BANK_EVIDENCE_REQUIRED/);
        const payment = await approveWorkflow({ ...payoutTarget, settlementLineId: correctDebit.id }, [certificate.id]);
        const duplicateReference = await addLine(proof.bankReference, fixture.valueDate, payable, '0.00');
        await assert.rejects(settleNidhiMaturityPayout(checkerActor, matrix, { settlementId: settlement.id,
          businessDate: fixture.valueDate, settlementLineId: duplicateReference.id, decisionId: payment.decisionId }),
        /NIDHI_LEDGER_POLICY_REQUIRED/);
        const payout = () => settleNidhiMaturityPayout(checkerActor, matrix, { settlementId: settlement.id,
          businessDate: fixture.valueDate, settlementLineId: correctDebit.id, decisionId: payment.decisionId });
        assert.equal((await payout()).settlement.status, 'PAID');
        assert.equal((await payout()).replayed, true);
        assert.equal(await prisma.$transaction(tx => computeEffectiveDepositLiabilityInTx(tx, tenantId, scope.appType, date(fixture.valueDate))), before);
        continue;
      }
      if (fixture.accrued !== '0.00') {
        const accrual = { kind: 'interest_accrued' as const, subjectRef: account.id, sourceRef: `deposit-accrue-${fixture.name}`,
          sequence: 1, businessDate: payoffDate, components: { interest: fixture.accrued } };
        const accrualDecision = await approve('payInterest', account.id, nidhiPostingIntentRef(makerActor, matrix, accrual));
        await runNidhiLedgerTransaction(async tx => {
          const posted = await postNidhiSandboxEventInTx(tx, checkerActor, matrix, { ...accrual, decisionId: accrualDecision.id });
          await tx.nidhiDepositAccrual.create({ data: { ...scope, accountId: account.id,
            amount: fixture.accrued, through: date(payoffDate), eventId: posted.event.id } });
        });
      }
      if (recover) {
        const periodic = { kind: 'interest_paid' as const, subjectRef: account.id, sourceRef: 'v2-periodic-prior-payment', sequence: 1,
          businessDate: payoffDate, components: { net: fixture.accrued } };
        const priorDebit = await addLine(periodic.sourceRef, payoffDate, fixture.accrued, '0.00');
        const priorDecision = await approve('payInterest', account.id, nidhiPostingIntentRef(makerActor, matrix, periodic));
        await runNidhiLedgerTransaction(async tx => {
          const { event } = await postNidhiSandboxEventInTx(tx, checkerActor, matrix, {
            ...periodic, decisionId: priorDecision.id, settlementLineId: priorDebit.id,
          });
          const common = { ...scope, status: 'SETTLED', grossAmount: fixture.accrued, taxAmount: '0.00', netAmount: fixture.accrued };
          const obligation = await tx.nidhiPayoutObligation.create({ data: { ...common, sourceType: 'DEPOSIT_PERIOD', sourceId: account.id,
            periodCutoff: date(payoffDate), memberProfileId: account.memberProfileId, accountId: account.id, contractVersionId: contractedVersion.id,
            withholdingPolicyId: tax.id, previouslyWithheld: '0.00', beneficiarySnapshot: { memberProfileId: account.memberProfileId } } });
          const batch = await tx.nidhiPayoutBatch.create({ data: { ...scope, payoutType: 'DEPOSIT_PERIOD', businessDate: date(payoffDate),
            batchKey: 'v2-prior-payout-batch', status: 'SETTLED', totalGross: fixture.accrued, totalTax: '0.00', totalNet: fixture.accrued,
            itemCount: 1, payloadHash: sha('v2-prior-payout-batch'), makerId, checkerId } });
          await tx.nidhiPayoutAttempt.create({ data: { ...common, batchId: batch.id, obligationId: obligation.id, attemptNo: 1,
            financialEventId: event.id, bankLineId: priorDebit.id } });
        });
      }
      const request = { accountId: account.id, requestKey: 'premature-test', settlementType: 'PREMATURE_CLOSURE' as const,
        requestedDate: fixture.valueDate, businessDate: fixture.valueDate, evidenceHash: sha(`quote-${fixture.name}`), policyVersionId };
      if (recover) {
        const recipient = account.memberProfileId;
        const taxInput = { accountId: account.id, memberId: recipient, kind: 'FD', triggerDate: date('2026-12-24'),
          grossInterest: '100.00', policy: tax };
        const resolve = () => prisma.$transaction(tx => resolveV2SettlementWithholding(tx, checkerActor, taxInput));
        assert.equal(await resolve(), null);
        await prisma.appSetting.create({ data: { tenantId, key: NIDHI_V2_LEGACY_TAX_RECONCILIATION_FLAG, group: 'features', value: '1' } });
        assert.equal(await resolve(), null);
        const taxEvent = await prisma.nidhiTaxEventLedger.create({ data: {
          ...scope, memberProfileId: recipient, accountId: account.id, panDigest: sha('ABCDE1234F'),
          sourceEventType: 'PERIODIC_PAYOUT', sourceEventId: 'ambiguous-legacy-reference', triggerDate: date(payoffDate), taxYearCode: 'FY_2026_27',
          taxRegime: tax.taxRegime, statutorySectionRef: tax.statutorySectionRef!, withholdingPolicyId: tax.id,
          priorCumulativeGross: '0.00', priorCumulativeTax: '0.00', grossInterest: '67.95', applicableRatePct: '0',
          taxDeducted: '0.00', netInterest: '67.95', traceJson: {},
        } });
        assert.equal(await resolve(), null);
        const legacyEvidence = await document(taxEvent.id, 'verified-legacy-tax-bank-link');
        const proposal = { taxEventId: taxEvent.id, requestKey: 'legacy-tax-review', postingReference: 'v2-periodic-prior-payment',
          evidenceId: legacyEvidence.id, reason: 'The imported reference dropped the original posting identifier.' };
        const pending = await submitLegacyTaxReview(makerActor, proposal);
        assert.equal((await listLegacyTaxReviews(checkerActor, {})).records.find(row => row.id === taxEvent.id)?.reviews[0]?.status, 'PENDING');
        assert.equal(await resolve(), null);
        const review = { reviewId: pending.id, action: 'APPROVE' as const, notes: 'Matched the original debit, date, account, and withholding.' };
        await assert.rejects(decideLegacyTaxReview({ ...checkerActor, branchId: brMadurai.id }, review));
        await decideLegacyTaxReview(checkerActor, review);
        const reconciled = await resolve();
        assert.ok(reconciled);
        assert.ok(reconciled.quoteEvidence.reconciledTaxPostings?.some(row => row.taxEventId === taxEvent.id));
        assert.equal((await prisma.nidhiTaxEventLedger.findUniqueOrThrow({ where: { id: taxEvent.id } })).financialEventId, null);
      }
      if (rd && !internal) {
        await grantNidhiFinancialAuthority(checkerActor, { targetUserId: manager.id, authorityRole: 'management_authority',
          branchId: brHo.id, reason: 'Override authority for synthetic test' });
        const activateOverride = async (verified: boolean) => {
          const deviation = await overrides.createStatutoryOverrideDraft(makerActor, {
            overrideCode: 'RD-DEVIATION', scopeType: 'PRODUCT_CATEGORY', scopeTargetRef: 'RD',
            statutoryRuleCode: 'RULE_13_6_RATE_REDUCTION', statutorySourceRef: 'WP29-CLAUSE-D-10',
            overrideSubject: 'PREMATURE_CLOSURE_STATUTORY', overrideType: verified ? 'REGULATORY_AMENDMENT' : 'COMPANY_EXCEPTION',
            legalRegulatoryBasis: verified ? 'Synthetic reviewed amendment' : null,
            originalStatutoryValue: { penaltyRateReductionPct: '2.00' }, proposedOverrideValue: { penaltyRateReductionPct: '1.00' },
            reason: 'Verify the settlement compliance hold', businessJustification: 'Synthetic lifecycle test',
            effectiveFrom: day, effectiveTo: '2027-01-01',
          });
          await overrides.submitStatutoryOverride(makerActor, deviation.id);
          await overrides.recordStatutoryOverrideProfessionalReview(makerActor, {
            overrideId: deviation.id, slot: 'CS_OR_LEGAL', discipline: 'CS', mode: 'EXTERNAL_UPLOADED_EVIDENCE',
            reviewerName: 'Synthetic CS', decision: verified ? 'APPROVED' : 'CONDITIONAL', opinionSupportsLegality: verified,
            summaryNotes: verified ? 'Verified amendment fixture' : 'Internal exception only', evidenceRef: 'TEST-CS', evidenceHash: sha('CS'),
          });
          await overrides.approveStatutoryOverrideCompanyAuthority(managerActor, {
            overrideId: deviation.id, boardResolutionRef: 'TEST-BOARD', authorityEvidenceHash: sha('board'),
          });
          await overrides.approveStatutoryOverrideChecker(checkerActor, deviation.id);
          return overrides.activateStatutoryOverride(checkerActor, deviation.id);
        };
        const deviation = await activateOverride(false);
        const blocked = await quoteNidhiSettlement(makerActor, { ...request, requestKey: 'blocked-deviation' });
        assert.equal(blocked.status, 'REVIEW_REQUIRED');
        assert.equal(blocked.comparison?.liveTransactionEligible, false);
        await assert.rejects(quoteV2DepositSettlementPosting(makerActor, blocked.id, fixture.valueDate), /STALE_QUOTE/);
        await overrides.revokeStatutoryOverride(checkerActor, deviation.id, 'End exception test');
        const amendment = await activateOverride(true);
        const approvedQuote = await quoteNidhiSettlement(makerActor, { ...request, requestKey: 'approved-amendment' });
        assert.equal(approvedQuote.status, 'QUOTED');
        assert.equal(approvedQuote.overrides[0].id, amendment.id);
        assert.equal(approvedQuote.comparison?.complianceStatus, 'VERIFIED_STATUTORY_EXCEPTION');
        await overrides.revokeStatutoryOverride(checkerActor, amendment.id, 'Verify revocation before posting');
        await assert.rejects(quoteV2DepositSettlementPosting(makerActor, approvedQuote.id, fixture.valueDate), /STALE_QUOTE/);
        await activateOverride(true);
        const original = await quoteNidhiSettlement(makerActor, { ...request, requestKey: 'stale-policy' });
        assert.equal(original.control?.versions[0].id, activeLimits.id);
        await activate('OPERATIONAL_APPROVAL_LIMITS', { ...limits, escalationThreshold: '9999.99', requiredDocuments: ['Closure request'] });
        await assert.rejects(quoteV2DepositSettlementPosting(makerActor, original.id, fixture.valueDate), /STALE_QUOTE/);
      }
      const settlement = await quoteNidhiSettlement(makerActor, request);
      assert.equal(settlement.control?.mandate, rd && !internal ? 'management_authority' : 'checker');
      assert.equal(settlement.overrides.length, rd && !internal ? 1 : 0);
      if (internal) assert.equal(settlement.eligibleRate.toFixed(2), '2.55');
      else assert.equal(settlement.comparison?.finalSettlementAmount, settlement.netPayable.toFixed(2));
      assert.equal(settlement.status, 'QUOTED');
      assert.equal(settlement.grossEarnedInterest.toFixed(2), fixture.expected);
      assert.equal(settlement.taxWithheld.toFixed(2), fixture.tax);
      const draft = await quoteV2DepositSettlementPosting(makerActor, settlement.id, fixture.valueDate);
      assert.ok(draft);
      assert.equal(draft.components[fixture.adjustment as 'accrualIncrease' | 'accrualReduction' | 'recovery'], fixture.delta);
      if (recover) {
        assert.equal(settlement.netPayable.toFixed(2), '9932.05');
        assert.equal(settlement.excessInterestRecovery.toFixed(2), '67.95');
      }
      const evidence = await seedPhase2DocumentEvidence(makerActor, account.id, 'v2-preclosure-evidence');
      const approval = await approveWorkflow({ kind: 'approveSettlement', settlementId: settlement.id,
        ...(!rd && { businessDate: fixture.valueDate }) }, [evidence.id], rd && !internal ? { expectedQuoteHash: settlement.quoteHash, amount: settlement.netPayable.toFixed(2) } : undefined);
      const liabilityTarget = { kind: 'settlementLiability', settlementId: settlement.id, businessDate: fixture.valueDate, postingKind: 'matured' };
      assert.equal((await previewWorkflow(makerActor, liabilityTarget)).intent.decisionRef, nidhiPostingIntentRef(makerActor, matrix, draft));
      const ledger = await approveWorkflow(liabilityTarget, [evidence.id]);
      const reviewed = await previewWorkflow(checkerActor, liabilityTarget);
      assert.equal(reviewed.activeRequest?.policyDecisionId, ledger.decisionId);
      assert.equal(reviewed.compliance.summary.missingEvidence, 0);
      const alternate = await previewWorkflow(checkerActor, { ...liabilityTarget, postingKind: 'unclaimed' });
      assert.equal(alternate.activeRequest, null);
      const executeClosure = () => runNidhiLedgerTransaction(tx => executeNidhiSettlementInTx(tx, checkerActor, matrix, {
        settlementId: settlement.id, expectedQuoteHash: settlement.quoteHash, businessDate: fixture.valueDate,
        decisionId: ledger.decisionId, approvalDecisionId: approval.decisionId,
      }));
      const closed = await executeClosure();
      assert.equal(closed.settlement.status, 'PAYMENT_PENDING');
      assert.equal((await executeClosure()).replayed, true);
      const pendingLiability = await prisma.$transaction(tx => computeEffectiveDepositLiabilityInTx(tx, tenantId, scope.appType, date(fixture.valueDate)));
      assert.equal(pendingLiability, new Prisma.Decimal(before).plus(settlement.netPayable).toFixed(2));
      if (fixture.expected !== '0.00') {
        const event = await prisma.nidhiTaxEventLedger.findFirstOrThrow({
          where: { ...scope, sourceEventId: settlement.id, financialEventId: closed.settlement.liabilityEventId },
        });
        assert.equal(event.taxDeducted.toFixed(2), fixture.tax);
        if (!internal) assert.equal(event.priorCumulativeGross.toFixed(2), fixture.tax === '0.00' ? '0.00' : '302.47');
        const accounting = await prisma.nidhiFinancialEvent.findFirstOrThrow({ where: { ...scope, id: event.financialEventId! },
          include: { journal: { include: { lines: { include: { account: { select: { code: true } } } } } } } });
        const tds = accounting.journal.lines.find(line => line.account.code === matrix.accounts.tds_payable);
        assert.equal(tds?.credit.toFixed(2) ?? '0.00', fixture.tax);
      }
      const payable = settlement.netPayable.toFixed(2);
      const payoutDraft = { kind: 'maturity_paid' as const, subjectRef: account.id, businessDate: fixture.valueDate,
        sourceRef: `settle-pay-${settlement.id}`, sequence: 1, components: { amount: payable } };
      const bankDebit = await addLine(payoutDraft.sourceRef, fixture.valueDate, payable, '0.00');
      const paymentDecision = await approveWorkflow({ kind: 'maturityPayout', settlementId: settlement.id, businessDate: fixture.valueDate }, [evidence.id]);
      const pay = () => settleNidhiMaturityPayout(checkerActor, matrix, {
        businessDate: fixture.valueDate, settlementId: settlement.id, decisionId: paymentDecision.decisionId, settlementLineId: bankDebit.id,
      });
      if (rd && !internal) {
        const priorTime = Date.now();
        t.mock.timers.setTime(date('2027-01-01').getTime());
        await assert.rejects(settleNidhiMaturityPayout(checkerActor, matrix, {
          businessDate: '2027-01-01', settlementId: settlement.id, decisionId: paymentDecision.decisionId, settlementLineId: bankDebit.id,
        }), /NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE/);
        t.mock.timers.setTime(priorTime);
      }
      if (internal) {
        delete process.env.NIDHI_INTERNAL_PRODUCTS_BRANCH;
        try { await assert.rejects(pay(), /BLOCKED_NON_COMPLIANT_OVERRIDE/); }
        finally { process.env.NIDHI_INTERNAL_PRODUCTS_BRANCH = scope.branchId; }
      }
      const payout = await pay();
      if (rd && !internal) await activate('OPERATIONAL_APPROVAL_LIMITS', { ...limits, requiredDocuments: ['Closure request'] });
      assert.equal(payout.settlement.status, 'PAID');
      assert.equal((await pay()).replayed, true);
      assert.equal(await prisma.$transaction(tx => computeEffectiveDepositLiabilityInTx(tx, tenantId, scope.appType, date(fixture.valueDate))), before);
    }
  });
});
