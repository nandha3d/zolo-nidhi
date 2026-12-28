import './helpers/apiClient';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import prisma from '../../lib/db';
import { nidhiPostingMatrixHash } from '../../lib/accounting/nidhiPostingPlan';
import { buildSandboxLedgerMatrixSummary } from '../../lib/nidhi/activation';
import { approveNidhiPeriodChange, requestNidhiPeriodChange } from '../../lib/accounting/nidhiLedgerControls';
import {
  createNidhiCoaAccount,
  deactivateNidhiCoaAccount,
  proposeNidhiManualVoucher,
} from '../../lib/accounting/nidhiManualVoucher';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import { approveBankAccountRegistration, proposeBankAccountRegistration } from '../../lib/nidhi/banking/bankGovernance';
import { confirmNidhiSyntheticStatement, previewNidhiSyntheticStatement, stageNidhiSyntheticStatement } from '../../lib/nidhi/banking/syntheticStatements';
import { NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import { currentNidhiShareTerms } from '../../lib/nidhi/membership/members';
import { getOnboardingCase, readOnboardingDocument, startOnboarding, updateOnboarding, uploadOnboardingDocument } from '../../lib/nidhi/membership/onboarding';
import { executeNidhiShareTransfer, issueOrReprintNidhiShareCertificate, shareTransferIntentRef } from '../../lib/nidhi/membership/shareLifecycle';
import { allotNidhiShares, approveAuthorizedCapitalCeiling, postNidhiShareSubscription, proposeAuthorizedCapitalCeiling, requestNidhiShares, shareSubscriptionReference } from '../../lib/nidhi/membership/shares';
import { approveBranchClosure, requestBranchClosure } from '../../lib/nidhi/orgLifecycle';
import { createSandboxAccountingPeriod, dispatchPhase2Action, getPhase2SetupOverview } from '../../lib/nidhi/phase2Setup';
import { recordSandboxPolicyDecision, type NidhiCommand } from '../../lib/nidhi/policyStore';
import { revokeNidhiStaffSessions } from '../../lib/nidhi/staffAdmin';
import { buildNidhiDayCloseApprovalIntent, executeNidhiBusinessDayCloseInTx, openNidhiTellerSessionInTx } from '../../lib/nidhi/teller';
import { actOnVaultDrawerTransfer, proposeVaultDrawerTransfer } from '../../lib/nidhi/tellerCustodyOps';
import { assignNidhiStaffTasks, reviewWorkflowRequest, submitWorkflowRequest } from '../../lib/nidhi/workflowOrchestrator';
import { seedPhase2DocumentEvidence, seedPhase2TenantWithCompletedPhase1 } from './helpers/phase2TestSeed';

function sha(val: string) {
  return createHash('sha256').update(val).digest('hex');
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+2W8YAAAAASUVORK5CYII=',
  'base64',
);

test('Phase 2 Operational Infrastructure Migrated DB Suite (Sections 05, 06, 07, Concurrency, Triggers, Isolation & Financial Reconciliation)', async (t) => {
  const ctx = await seedPhase2TenantWithCompletedPhase1({ prefix: 'ph2-db', businessDate: '2026-12-15' });
  const { tenantId, businessDate, brHo, brMadurai, maker, checker, teller, makerActor, checkerActor, viewerActor, baseline } = ctx;

  // Baseline seeded counts preserved (2 members, 2 nominees, 15 shares, SHR-xxx-001 cert)
  const initialSharesAgg = await prisma.nidhiShareAllotment.aggregate({ where: { tenantId, appType: NIDHI_APP_TYPE }, _sum: { shareCount: true } });
  assert.equal(initialSharesAgg._sum.shareCount, 15);
  assert.ok(baseline.shareAllotment.certificateNo.startsWith('SHR-'));

  const makeDecision = async (subjectRef: string, command: NidhiCommand, intentRef: string) =>
    recordSandboxPolicyDecision(makerActor, {
      subjectRef,
      decisionRef: intentRef,
      command,
      facts: {
        tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: brHo.id,
        subjectId: subjectRef,
        command,
        ref: subjectRef,
        policyVersionId: baseline.activePol.id,
        observedAt: new Date(Date.now() - 1000),
        validUntil: new Date(Date.now() + 3_600_000),
        existingObligation: true,
        rules: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`N${String(i + 1).padStart(2, '0')}`, 'PASS' as const])),
      },
    });

  // ── 0. Initial Phase 2 readiness & Read-Only Viewer deny & Cross-branch isolation ──
  const initOv = await getPhase2SetupOverview(makerActor, businessDate);
  assert.equal(initOv.readiness.phase1DependencyStatus, 'READY_FOR_NEXT_PHASE');
  assert.notEqual(initOv.readiness.overallReadiness, 'READY_FOR_NEXT_PHASE');
  assert.equal(initOv.readiness.productionFinancialExecution, false);
  assert.equal(initOv.readiness.productionAuthorizationStatus, 'NOT_AUTHORIZED');

  await assert.rejects(
    () => dispatchPhase2Action(viewerActor, { action: 'proposeBranchGovernance', actionKind: 'PLAN_BRANCH', proposedState: 'PLANNED', branchCode: 'VWR1', branchName: 'Viewer Try', state: 'Tamil Nadu', district: 'Chennai', address: 'Anna Salai', effectiveFrom: businessDate }),
    /NIDHI_DEMO_READ_ONLY|NIDHI_POLICY_AUTHORITY_DENIED/,
  );

  // Cross-branch limit reservation denied when actor bound to HO tries MDU
  await assert.rejects(
    () => dispatchPhase2Action(makerActor, { action: 'reserveBranchLimit', branchId: brMadurai.id, businessDate, operationKind: 'BANK_SETTLEMENT', channel: 'BANK', referenceKey: 'x-br', amount: '100.00' }),
    /NIDHI_BRANCH_SCOPE_MISMATCH/,
  );

  // ── SECTION 05: BRANCHES, RULE 10, TRIGGERS, CONCURRENT LIMITS, STAFF & HANDOVER ──

  // 1. Designate Registered Office (HO) -> Submit -> Checker Approve
  const evBr = await seedPhase2DocumentEvidence(makerActor, 'ph2-ro', 'v1');
  const roRev = (await dispatchPhase2Action(makerActor, {
    action: 'proposeBranchGovernance',
    branchId: brHo.id,
    actionKind: 'REGISTER_OFFICE_DESIGNATE',
    proposedState: 'REGISTERED_OFFICE',
    isRegisteredOffice: true,
    branchCode: 'HO',
    branchName: 'Chennai Head Office',
    state: 'Tamil Nadu',
    district: 'Chennai',
    address: '12 Anna Salai, Guindy',
    pincode: '600032',
    effectiveFrom: businessDate,
    businessDateIso: businessDate,
    submit: true,
    evidenceArtifactIds: [evBr.id],
  })) as { id: string; proposedState: string };
  assert.equal(roRev.proposedState, 'REGISTERED_OFFICE');

  await assert.rejects(
    () => dispatchPhase2Action(makerActor, { action: 'reviewBranchGovernance', revisionId: roRev.id, actionDecision: 'APPROVE', notes: 'self' }),
    /NIDHI_POLICY_AUTHORITY_DENIED|NIDHI_SELF_APPROVAL/,
  );
  const roApproved = (await dispatchPhase2Action(checkerActor, {
    action: 'reviewBranchGovernance',
    revisionId: roRev.id,
    actionDecision: 'APPROVE',
    notes: 'Registered office governance verified.',
  })) as { approvalStatus: string };
  assert.equal(roApproved.approvalStatus, 'APPROVED');

  // Immutability trigger test: raw SQL tampering on approved branch governance must fail
  await assert.rejects(
    () => prisma.$executeRaw`UPDATE nidhi_branch_governance_revisions SET proposed_state = 'HACKED' WHERE id = ${roRev.id}`,
    /IMMUTABLE_NIDHI_BRANCH_GOVERNANCE/,
  );

  // 2. New company without 3-year profit cannot activate non-RO branch, while out-of-state is blocked
  await assert.rejects(
    () => dispatchPhase2Action(makerActor, {
      action: 'proposeBranchGovernance',
      actionKind: 'ELIGIBILITY_ACTIVATION',
      proposedState: 'ACTIVE',
      isRegisteredOffice: false,
      branchCode: 'KNR1',
      branchName: 'Kancheepuram Branch',
      state: 'Tamil Nadu',
      district: 'Chennai',
      address: 'GST Road',
      profitableThreeYears: false,
      filingsCurrent: true,
      filingRef: 'AOC4-2026',
      effectiveFrom: businessDate,
      businessDateIso: businessDate,
      submit: true,
    }),
    /THREE_YEAR_NET_PROFIT_REQUIRED/,
  );

  await assert.rejects(
    () => dispatchPhase2Action(makerActor, {
      action: 'proposeBranchGovernance',
      actionKind: 'ELIGIBILITY_ACTIVATION',
      proposedState: 'ACTIVE',
      isRegisteredOffice: false,
      branchCode: 'BLR1',
      branchName: 'Bengaluru Branch',
      state: 'Karnataka',
      district: 'Bengaluru',
      address: 'MG Road',
      profitableThreeYears: true,
      filingsCurrent: true,
      filingRef: 'AOC4-2026',
      effectiveFrom: businessDate,
      businessDateIso: businessDate,
      submit: true,
    }),
    /OUT_OF_STATE_BRANCH_PROHIBITED/,
  );

  // 3. Future-effective branch approval with RD permission (different district Madurai) -> APPROVED_FUTURE before effective date
  const evRd = await seedPhase2DocumentEvidence(makerActor, 'ph2-rd-mdu', 'v1');
  const mduFutureRev = (await dispatchPhase2Action(makerActor, {
    action: 'proposeBranchGovernance',
    branchId: brMadurai.id,
    actionKind: 'ELIGIBILITY_ACTIVATION',
    proposedState: 'ACTIVE',
    isRegisteredOffice: false,
    branchCode: 'MDU',
    branchName: 'Madurai Branch',
    state: 'Tamil Nadu',
    district: 'Madurai',
    address: 'KK Nagar, Madurai',
    pincode: '625020',
    profitableThreeYears: true,
    filingsCurrent: true,
    filingRef: 'MGT7-2026',
    rdPermissionRef: 'RD-SR-2026-099',
    rdPermissionEvidenceId: evRd.id,
    effectiveFrom: '2027-01-10',
    businessDateIso: businessDate,
    submit: true,
    evidenceArtifactIds: [evRd.id],
  })) as { id: string };
  await dispatchPhase2Action(checkerActor, {
    action: 'reviewBranchGovernance',
    revisionId: mduFutureRev.id,
    actionDecision: 'APPROVE',
    notes: 'Approved future activation with RD permission.',
  });
  const mduBeforeEff = await prisma.branch.findUniqueOrThrow({ where: { id: brMadurai.id } });
  assert.equal(mduBeforeEff.operationalState, 'APPROVED_FUTURE');

  // Record opening intimation past due date -> records wasOverdue
  const intim = (await dispatchPhase2Action(makerActor, {
    action: 'recordBranchOpeningIntimation',
    revisionId: mduFutureRev.id,
    intimationRef: 'INC-20A-MDU-01',
    filedAtIso: '2027-02-20',
  })) as { wasOverdue: boolean };
  assert.equal(intim.wasOverdue, true);

  // 4. Branch Limit Revision + Trigger Immutability + Concurrent Limit Reservation Race
  const limProp = (await dispatchPhase2Action(makerActor, {
    action: 'proposeBranchLimit',
    branchId: brHo.id,
    operationKind: 'BANK_SETTLEMENT',
    channel: 'BANK',
    perTxnCap: '50000.00',
    dailyCumulativeCap: '100000.00',
    effectiveFrom: '2026-12-01',
    reason: 'HO settlement ceiling',
  })) as { id: string };
  await dispatchPhase2Action(checkerActor, {
    action: 'reviewBranchLimit',
    limitRevisionId: limProp.id,
    actionDecision: 'APPROVE',
    notes: 'HO limit approved.',
  });
  await assert.rejects(
    () => prisma.$executeRaw`UPDATE nidhi_branch_limit_revisions SET daily_cumulative_cap = 9999999.00 WHERE id = ${limProp.id}`,
    /IMMUTABLE_NIDHI_BRANCH_LIMIT/,
  );

  // Concurrent race: 3 simultaneous 40,000 reservations against 100,000 daily cap -> exactly 2 succeed, 1 blocked!
  const raceResults = await Promise.allSettled([
    dispatchPhase2Action(makerActor, { action: 'reserveBranchLimit', branchId: brHo.id, businessDate, operationKind: 'BANK_SETTLEMENT', channel: 'BANK', referenceKey: 'race-1', amount: '40000.00' }),
    dispatchPhase2Action(makerActor, { action: 'reserveBranchLimit', branchId: brHo.id, businessDate, operationKind: 'BANK_SETTLEMENT', channel: 'BANK', referenceKey: 'race-2', amount: '40000.00' }),
    dispatchPhase2Action(makerActor, { action: 'reserveBranchLimit', branchId: brHo.id, businessDate, operationKind: 'BANK_SETTLEMENT', channel: 'BANK', referenceKey: 'race-3', amount: '40000.00' }),
  ]);
  const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
  const rejected = raceResults.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 2, 'Expected exactly 2 reservations within 100k cap');
  assert.equal(rejected.length, 1, 'Expected 3rd concurrent reservation to hit EXCEEDS_DAILY_CUMULATIVE_LIMIT');
  assert.match((rejected[0] as PromiseRejectedResult).reason.message, /EXCEEDS_DAILY_CUMULATIVE_LIMIT/);

  // 5. Staff invite, self-grant block, session revocation & work handover
  const invited = (await dispatchPhase2Action(makerActor, {
    action: 'inviteStaff',
    name: 'Karthik Subramanian',
    username: `karthik_${tenantId.slice(-5)}`,
    phone: '9871002099',
    email: `karthik@${tenantId}.local`,
    role: 'admin',
    branchId: brHo.id,
  })) as { userId: string; username: string };
  assert.ok(invited.userId);

  await assert.rejects(
    () => grantNidhiFinancialAuthority(makerActor, { targetUserId: maker.id, authorityRole: 'checker', branchId: brHo.id, reason: 'self' }),
    /NIDHI_SELF_GRANT_FORBIDDEN|NIDHI_POLICY_AUTHORITY_DENIED/,
  );

  await revokeNidhiStaffSessions(checkerActor, invited.userId);
  const revSetting = await prisma.appSetting.findUnique({ where: { tenantId_key: { tenantId, key: `nidhi_session_revoked_at:${invited.userId}` } } });
  assert.ok(revSetting && Number(revSetting.value) > 0);

  // Handover: reassign workflow task preserves original createdById
  const capForHandover = await proposeAuthorizedCapitalCeiling(makerActor, {
    authorizedShares: 500,
    nominalValue: '10.00',
    effectiveFrom: businessDate,
    evidenceHash: sha('cap-handover'),
    reason: 'Pre-handover proposal',
  });
  const handoverWf = await submitWorkflowRequest(makerActor, {
    target: { kind: 'approveCapitalCeiling', approvalId: capForHandover.approvalId },
    businessRef: `HO-${Date.now()}`,
    subjectLabel: 'Handover Verification Task',
    reason: 'Handover trace check',
  }).catch(() => null);
  if (handoverWf) {
    await assignNidhiStaffTasks(checkerActor, { fromUserId: maker.id, toUserId: invited.userId, reason: 'Operator leave handover' });
    const afterHandover = await prisma.nidhiWorkflowRequest.findUniqueOrThrow({ where: { id: handoverWf.id } });
    assert.equal(afterHandover.createdById, maker.id);
  }

  // 6. Branch Closure blocked while deposit account exists, allowed when branch has zero open obligations
  const closableBr = await prisma.branch.create({
    data: { id: `br-cls-${randomUUID().slice(0, 8)}`, tenantId, name: 'Temp Extension Desk', code: 'CLS1', address: 'Velachery', state: 'Tamil Nadu', district: 'Chennai', status: 'active', operationalState: 'ACTIVE', superadminId: checker.id, enabledModules: JSON.stringify([NIDHI_APP_TYPE]) },
  });
  const closeReqClean = await requestBranchClosure(makerActor, closableBr.id, {
    targetBranchId: brHo.id,
    settlementPlan: 'Transfer all customers and records to Chennai Head Office',
    recoveryPlan: 'HO supervised continuation',
    evidenceHash: sha('close-clean'),
  });
  const closedRes = await approveBranchClosure(checkerActor, closeReqClean.approvalId);
  assert.equal(closedRes.closedBranchId, closableBr.id);
  const closedBrRow = await prisma.branch.findUniqueOrThrow({ where: { id: closableBr.id } });
  assert.equal(closedBrRow.status, 'closed');

  // Trying to close an active branch holding non-zero BranchCashAccount balance must block closure
  const clsBlockedBranch = await prisma.branch.create({
    data: { id: `br-blk-${randomUUID().slice(0, 8)}`, tenantId, name: 'Cash-Obligated Branch', code: 'BLK1', address: 'Adyar', state: 'Tamil Nadu', district: 'Chennai', status: 'active', operationalState: 'ACTIVE', superadminId: checker.id, enabledModules: JSON.stringify([NIDHI_APP_TYPE]) },
  });
  await prisma.branchCashAccount.create({
    data: { tenantId, appType: NIDHI_APP_TYPE, branchId: clsBlockedBranch.id, balance: '250.00' },
  });
  const clsBlockedReq = await requestBranchClosure(makerActor, clsBlockedBranch.id, {
    targetBranchId: brHo.id,
    settlementPlan: 'Attempt closure while branch drawer holds 250.00 INR',
    recoveryPlan: 'Transfer cash before closing',
    evidenceHash: sha('close-blocked-cash'),
  });
  await assert.rejects(() => approveBranchClosure(checkerActor, clsBlockedReq.approvalId), /NIDHI_BRANCH_CLOSURE_OBLIGATIONS_EXIST/);

  // ── SECTION 06: HOUSE BANK, COA CLASS MISMATCH, OPENING SNAPSHOT & TRIGGER, PERIODS, CSV MATCH, TELLER ──

  const accounts = await prisma.account.findMany({ where: { tenantId, isActive: true, deletedAt: null } });
  const acctByCode = new Map(accounts.map((a) => [a.code, a]));
  const ensureCoa = async (codes: string[], fallbackCode: string, name: string, classType: 'asset' | 'liability' | 'equity' | 'income' | 'expense', subType?: string) => {
    for (const c of codes) {
      const hit = acctByCode.get(c);
      if (hit && hit.classType === classType) return hit;
    }
    return createNidhiCoaAccount(makerActor, { code: fallbackCode, name, classType, subType });
  };

  const incAcct = await ensureCoa(['PENALTY_INCOME', 'FEE_INCOME'], 'PEN_INC_01', 'Penalty & Fee Income', 'income');
  const assetBankAcct = await ensureCoa(['1201', 'BANK'], 'HOUSE_BANK_01', 'House Bank Control', 'asset', 'bank');
  const eqShareAcct = await ensureCoa(['3110', 'SHARE_CAPITAL', 'EQUITY'], 'SHARE_EQ_01', 'Paid-Up Equity Share Capital', 'equity');

  // 1. Class mismatch on COA role mapping must reject
  await assert.rejects(
    () => dispatchPhase2Action(makerActor, { action: 'proposeCoaMapping', roleKey: 'bank_account', accountId: incAcct.id, effectiveFrom: '2026-12-01', reason: 'Wrong class test' }),
    /NIDHI_COA_MAPPING_CLASS_INVALID/,
  );

  const subPendAcct = await ensureCoa(['2170', 'SHARE_SUB_PENDING'], 'SUB_PEND', 'Share Subscription Pending', 'liability', 'capital_pending');
  const tdsAcct = await ensureCoa(['2210', 'TDS_PAYABLE'], 'TDS_PAY', 'TDS Payable', 'liability', 'payable');
  const unclaimedAcct = await ensureCoa(['2150', 'UNCLAIMED_DEPOSITS'], 'UNCL_PAY', 'Unclaimed Deposits', 'liability', 'payable');
  const matureAcct = await ensureCoa(['2140', 'MATURED_DEPOSITS'], 'MAT_PAY', 'Matured Deposits Payable', 'liability', 'payable');
  const intExpAcct = await ensureCoa(['5110', 'INTEREST_EXPENSE'], 'DEP_INT_EXP', 'Deposit Interest Expense', 'expense');
  const roleDefaults: Record<string, string> = {
    bank_account: assetBankAcct.id,
    branch_cash: (await ensureCoa(['1101', 'CASH', 'BRANCH_CASH'], 'BR_CASH_01', 'Branch Cash', 'asset', 'cash')).id,
    agent_cash: (await ensureCoa(['1102', 'AGENT_CASH'], 'AG_CASH_01', 'Agent Cash', 'asset')).id,
    loan_receivable: (await ensureCoa(['1310', 'LOANS_RECEIVABLE'], 'LOAN_REC_01', 'Loan Receivable', 'asset')).id,
    loan_interest_receivable: (await ensureCoa(['1320', 'INT_RECEIVABLE'], 'INT_REC_01', 'Interest Receivable', 'asset')).id,
    share_subscription_pending: subPendAcct.id,
    share_capital: eqShareAcct.id,
    fd_liability: (await ensureCoa(['2110', 'FD_LIABILITY'], 'FD_LIAB_01', 'FD Liability', 'liability')).id,
    rd_liability: (await ensureCoa(['2120', 'RD_LIABILITY'], 'RD_LIAB_01', 'RD Liability', 'liability')).id,
    savings_liability: (await ensureCoa(['SAVINGS_LIABILITY'], 'SAV_LIAB_01', 'Savings Liability', 'liability')).id,
    interest_payable: (await ensureCoa(['2130', 'INT_PAYABLE'], 'INT_PAY_01', 'Interest Payable', 'liability')).id,
    matured_payable: matureAcct.id,
    unclaimed_payable: unclaimedAcct.id,
    tds_payable: tdsAcct.id,
    interbranch_clearing: (await ensureCoa(['1390', 'INTERBRANCH'], 'INTERBR_01', 'Inter-Branch Clearing', 'asset')).id,
    interest_expense: intExpAcct.id,
    penalty_income: incAcct.id,
  };
  for (const [roleKey, accountId] of Object.entries(roleDefaults)) {
    const m = (await dispatchPhase2Action(makerActor, {
      action: 'proposeCoaMapping',
      roleKey,
      accountId,
      effectiveFrom: '2026-12-01',
      reason: `Map ${roleKey}`,
    })) as { id: string };
    await dispatchPhase2Action(checkerActor, { action: 'reviewCoaMapping', mappingId: m.id, actionDecision: 'APPROVE', notes: 'Approved COA mapping' });
  }

  // 2. Propose House Bank + Checker approve -> canonical BankAccount synced
  const evBank = await seedPhase2DocumentEvidence(makerActor, 'ph2-bank', 'v1');
  const bankProp = await proposeBankAccountRegistration(makerActor, {
    ownerType: 'HOUSE_BANK',
    bankName: 'HDFC Bank Ltd',
    branchName: 'Guindy Branch',
    ifscCode: 'HDFC0000123',
    accountNumber: '50200012345678',
    accountHolderName: 'Navodaya Phase2 Nidhi Ltd',
    ownershipEvidenceHash: evBank.checksumSha256,
    ledgerAccountId: assetBankAcct.id,
    effectiveFrom: '2026-12-01',
  });
  await approveBankAccountRegistration(checkerActor, bankProp.id);
  const canonBank = await prisma.bankAccount.findFirstOrThrow({ where: { tenantId, appType: NIDHI_APP_TYPE, branchId: brHo.id, ifsc: 'HDFC0000123' } });

  // Deactivating a COA account referenced by journal lines must reject
  const usedJeLine = await prisma.journalLine.findFirstOrThrow({
    where: { entry: { tenantId, appType: NIDHI_APP_TYPE, branchId: brHo.id, status: 'posted' } },
    select: { accountId: true, account: { select: { isSystem: true } } },
  });
  await assert.rejects(
    () => deactivateNidhiCoaAccount(checkerActor, usedJeLine.accountId, 'Try deactivating used account'),
    usedJeLine.account.isSystem ? /NIDHI_COA_SYSTEM_LOCKED/ : /NIDHI_COA_REFERENCED_IN_JOURNAL/,
  );

  // 3. Opening Balance Cutover Snapshot: reject unbalanced & subledger mismatch; post balanced cutover & verify immutability trigger
  await assert.rejects(
    () => dispatchPhase2Action(makerActor, {
      action: 'saveOpeningSnapshot',
      cutoverKey: 'CUT-UNBAL',
      cutoverDate: businessDate,
      mode: 'OPENING_BALANCES',
      lines: [
        { accountId: roleDefaults.bank_account, debit: '150.00', credit: '0.00' },
        { accountId: roleDefaults.share_capital, debit: '0.00', credit: '140.00' },
      ],
      subledger: { memberShareCapital: '150.00', fdLiability: '0.00', rdLiability: '0.00', loanReceivable: '0.00', cashAndBank: '150.00' },
      submit: true,
    }),
    /NIDHI_OPENING_BALANCE_UNRECONCILED/,
  );

  const validSnap = (await dispatchPhase2Action(makerActor, {
    action: 'saveOpeningSnapshot',
    cutoverKey: 'CUT-OPEN-2026',
    cutoverDate: businessDate,
    mode: 'OPENING_BALANCES',
    lines: [
      { accountId: roleDefaults.bank_account, debit: '150.00', credit: '0.00' },
      { accountId: roleDefaults.share_capital, debit: '0.00', credit: '150.00' },
    ],
    subledger: { memberShareCapital: '150.00', fdLiability: '0.00', rdLiability: '0.00', loanReceivable: '0.00', cashAndBank: '150.00' },
    evidenceArtifactId: evBank.id,
    submit: true,
  })) as { id: string };
  const postedSnap = (await dispatchPhase2Action(checkerActor, {
    action: 'reviewOpeningSnapshot',
    snapshotId: validSnap.id,
    actionDecision: 'APPROVE',
    notes: 'Cutover balanced and subledger-matched.',
  })) as { postedJournalEntryId: string };
  assert.ok(postedSnap.postedJournalEntryId);

  await assert.rejects(
    () => prisma.$executeRaw`UPDATE nidhi_opening_balance_snapshots SET total_debit = 999.00 WHERE id = ${validSnap.id}`,
    /IMMUTABLE_NIDHI_OPENING_SNAPSHOT/,
  );

  // 4. Period Open & Close: closed period blocks backdated manual voucher
  await createSandboxAccountingPeriod(makerActor, { periodKey: '2026-11', periodFrom: '2026-11-01', periodTo: '2026-11-30', fiscalYear: 'FY2026-27' });
  const closeReqNov = await requestNidhiPeriodChange(makerActor, '2026-11', 'close', 'Close Nov 2026');
  await approveNidhiPeriodChange(checkerActor, '2026-11', 'close', closeReqNov.id);
  await assert.rejects(
    () => proposeNidhiManualVoucher(makerActor, {
      entryDate: '2026-11-15',
      voucherRef: 'backdate-test-01',
      reason: 'Should fail on closed period',
      evidenceHash: sha('backdate-01'),
      lines: [
        { accountId: roleDefaults.bank_account, debit: '10.00', credit: '0.00' },
        { accountId: roleDefaults.share_capital, debit: '0.00', credit: '10.00' },
      ],
    }),
    /NIDHI_LEDGER_PERIOD_CLOSED/,
  );

  await createSandboxAccountingPeriod(makerActor, { periodKey: '2026-12', periodFrom: '2026-12-01', periodTo: '2026-12-31', fiscalYear: 'FY2026-27' }).catch(() => null);

  // 5. Synthetic Bank Statement CSV (#1 on 2026-12-13): stage produces zero JE; tampered confirm fails; Checker confirm succeeds
  const jeCountBeforeStmt = await prisma.journalEntry.count({ where: { tenantId } });
  const stmtInput = {
    bankAccountId: canonBank.id,
    from: '2026-12-13',
    to: '2026-12-13',
    openingBalance: '0.00',
    closingBalance: '150.00',
    csv: 'date,reference,debit,credit\n2026-12-13,utr-mismatch-150,0.00,150.00',
  };
  const prevStmt = await previewNidhiSyntheticStatement(makerActor, stmtInput);
  const stagedStmt = await stageNidhiSyntheticStatement(makerActor, stmtInput, prevStmt.fileHash);
  const jeCountAfterStage = await prisma.journalEntry.count({ where: { tenantId } });
  assert.equal(jeCountAfterStage, jeCountBeforeStmt, 'Staging CSV statement must NEVER post journal entries');

  await assert.rejects(
    () => confirmNidhiSyntheticStatement(checkerActor, stagedStmt.id, sha('wrong-hash')),
    /NIDHI_BANK_STATEMENT_CHANGED|NIDHI_BANK_STATEMENT_HASH_MISMATCH|HASH/,
  );
  await confirmNidhiSyntheticStatement(checkerActor, stagedStmt.id, prevStmt.fileHash);
  const mismatchedLine = await prisma.bankStatementLine.findFirstOrThrow({ where: { statementId: stagedStmt.id } });

  // 6. Verify Bank channel Ready while Cash Teller channel is STILL closed
  const ovBankOnly = await getPhase2SetupOverview(makerActor, businessDate);
  assert.equal(ovBankOnly.readiness.section06BankChannelReady, true);
  assert.equal(ovBankOnly.readiness.section06CashChannelReady, false);
  assert.ok(ovBankOnly.readiness.blockers.includes('OPTIONAL_CASH_TELLER_SESSION_CLOSED'));

  // 7. Teller Session -> Vault-to-Drawer custody transfer -> Cash Variance Day Close enters EXCEPTION_REVIEW
  const tSess = await prisma.$transaction((tx) => openNidhiTellerSessionInTx(tx, makerActor, { businessDate, tellerUserId: teller.id, openingBalance: '500.00' }));
  assert.ok(tSess.id);
  const xfer = await proposeVaultDrawerTransfer(makerActor, {
    transferRef: `vtd-${Date.now().toString().slice(-6)}`,
    direction: 'VAULT_TO_DRAWER',
    fromHolderId: maker.id,
    toHolderId: teller.id,
    amount: '200.00',
    businessDate,
    notes: 'Morning drawer float',
  });
  await assert.rejects(
    () => actOnVaultDrawerTransfer(makerActor, { transferRef: xfer.transferRef, decision: 'ACCEPT' }),
    /NIDHI_POLICY_AUTHORITY_DENIED|NIDHI_SELF_APPROVAL/,
  );
  await actOnVaultDrawerTransfer(checkerActor, { transferRef: xfer.transferRef, decision: 'ACCEPT', reason: 'Custody handover verified.' });

  const shortCounts = [{ denomination: 100, pieceCount: 4 }]; // 400 != 500
  const dayCloseDec = await makeDecision(
    tSess.id,
    'transferBranchCash',
    buildNidhiDayCloseApprovalIntent(checkerActor, {
      sessionId: tSess.id,
      businessDate,
      openingCash: '500.00',
      collectedCash: '0.00',
      disbursedCash: '0.00',
      expectedClosing: '500.00',
      countedClosing: '400.00',
      receiptCount: 0,
      counts: shortCounts,
    }),
  );
  const varianceClose = await prisma.$transaction((tx) =>
    executeNidhiBusinessDayCloseInTx(tx, checkerActor, {
      businessDate,
      closeDecisionId: dayCloseDec.id,
      counts: shortCounts,
    }),
  );
  assert.equal(varianceClose.status, 'EXCEPTION_REVIEW');

  // ── SECTION 07: SHARE TERMS VERSIONING, CAPITAL CEILING, ONBOARDING (1 SHARE) & ADDITIONAL (10 SHARES) ──

  const curTerms = await currentNidhiShareTerms(prisma, makerActor, businessDate);
  const propTermsV2 = (await dispatchPhase2Action(makerActor, {
    action: 'proposeShareTerms',
    policyVersionId: baseline.activePol.id,
    nominalValue: '10.00',
    issueFeePerShare: '0.00',
    minimumAdmissionShares: 1,
    minimumFdShares: 10,
    minimumRdShares: 1,
    minimumSavingsShares: 1,
    minimumAge: 18,
    effectiveFrom: '2026-12-15',
    effectiveTo: '2026-12-31',
    supersedesId: curTerms.id,
    aoaReference: 'AOA Art 9(2)',
    changeSummary: '2026-12 effective policy version',
  })) as { terms: { id: string } };
  await dispatchPhase2Action(checkerActor, { action: 'approveShareTerms', termsId: propTermsV2.terms.id, remarks: 'Approved V2 policy window.' });

  await assert.rejects(
    () => dispatchPhase2Action(makerActor, {
      action: 'proposeShareTerms',
      policyVersionId: baseline.activePol.id,
      nominalValue: '10.00',
      issueFeePerShare: '0.00',
      minimumAdmissionShares: 1,
      minimumFdShares: 10,
      minimumRdShares: 1,
      minimumSavingsShares: 1,
      minimumAge: 18,
      effectiveFrom: '2026-12-20',
      effectiveTo: '2027-01-15',
      changeSummary: 'Overlapping bad dates',
    }),
    /NIDHI_SHARE_TERMS_DATE_OVERLAP/,
  );

  // Non-overlapping future version (2027-01-01+) succeeds & does NOT become effective at 2026-12-15!
  const propFutureTerms = (await dispatchPhase2Action(makerActor, {
    action: 'proposeShareTerms',
    policyVersionId: baseline.activePol.id,
    nominalValue: '10.00',
    issueFeePerShare: '0.00',
    minimumAdmissionShares: 2,
    minimumFdShares: 10,
    minimumRdShares: 1,
    minimumSavingsShares: 1,
    minimumAge: 18,
    effectiveFrom: '2027-01-01',
    effectiveTo: null,
    aoaReference: 'AOA Art 9(3)',
    changeSummary: 'Next FY effective version',
  })) as { terms: { id: string } };
  await dispatchPhase2Action(checkerActor, { action: 'approveShareTerms', termsId: propFutureTerms.terms.id, remarks: 'Future terms approved.' });

  const resolvedToday = await currentNidhiShareTerms(prisma, makerActor, '2026-12-15');
  assert.equal(resolvedToday.minimumAdmissionShares, 1);
  const resolvedFuture = await currentNidhiShareTerms(prisma, makerActor, '2027-01-05');
  assert.equal(resolvedFuture.minimumAdmissionShares, 2);

  // Authorized Capital Ceiling & Reduction Below Issued Rejection
  const lowCapProp = await proposeAuthorizedCapitalCeiling(makerActor, {
    authorizedShares: 10,
    nominalValue: '10.00',
    effectiveFrom: businessDate,
    evidenceHash: sha('cap-low'),
    reason: 'Below current 15 shares',
  });
  await assert.rejects(() => approveAuthorizedCapitalCeiling(checkerActor, lowCapProp.approvalId), /NIDHI_AUTHORIZED_CAPITAL_BELOW_ISSUED/);

  const admissionDate = '2026-12-14';
  // Both the approval timestamp and its effective date must precede the subscription.
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${admissionDate}T05:00:00Z`) });
  const capProp = await proposeAuthorizedCapitalCeiling(makerActor, {
    authorizedShares: 1000,
    nominalValue: '10.00',
    effectiveFrom: admissionDate,
    evidenceHash: sha('cap-1000'),
    reason: 'Phase 2 sandbox equity ceiling',
  });
  await approveAuthorizedCapitalCeiling(checkerActor, capProp.approvalId);
  t.mock.timers.reset();

  // Canonical Onboarding -> KYC -> 1 Admission Share (UTR-ADM-10) -> Allotment -> Membership Activation
  const start = await startOnboarding(makerActor, { key: randomUUID(), kind: 'ADMISSION' });
  assert.ok('caseId' in start && start.caseId);
  const caseId = start.caseId;
  const uploadFile = new File([new Uint8Array(PNG_1X1)], 'synthetic-doc.png', { type: 'image/png' });

  let c = await getOnboardingCase(makerActor, 'maker', caseId);
  await updateOnboarding(makerActor, { command: 'savePersonal', caseId, version: c.version, key: randomUUID(), value: { name: 'Priya Dharshini', birthDate: '1992-04-12', applicantType: 'individual' } });
  c = await getOnboardingCase(makerActor, 'maker', caseId);
  await updateOnboarding(makerActor, { command: 'saveContact', caseId, version: c.version, key: randomUUID(), value: { phone: '9842201199', email: 'priya@example.sandbox', address: '18 Gandhi Nagar', city: 'Chennai', region: 'TN', postalCode: '600020', correspondence: '18 Gandhi Nagar, Chennai' } });
  c = await getOnboardingCase(makerActor, 'maker', caseId);
  await updateOnboarding(makerActor, { command: 'saveMembership', caseId, version: c.version, key: randomUUID(), value: { acknowledgedTermsId: resolvedToday.id, nominees: [{ name: 'Karthik N', relation: 'brother', birthDate: '1995-02-10', sharePct: '100.00' }] } });

  for (const [reqKind, type, ref] of [['identity', 'PAN', 'ABCDE1234F'], ['address', 'ADDRESS_PROOF', ''], ['nominee', 'NOMINEE_PROOF', '']] as const) {
    c = await getOnboardingCase(makerActor, 'maker', caseId);
    await uploadOnboardingDocument(makerActor, { caseId, version: c.version, key: randomUUID(), requirement: reqKind, type, reference: ref, expiresOn: '' }, uploadFile);
  }
  c = await getOnboardingCase(makerActor, 'maker', caseId);
  await updateOnboarding(makerActor, { command: 'submit', caseId, version: c.version, key: randomUUID() });

  const chkCase = await getOnboardingCase(checkerActor, 'checker', caseId);
  const rev = chkCase.revision!;
  const kycDocs = chkCase.documents.filter((d) => d.requirement !== 'nominee');
  for (const d of kycDocs) await readOnboardingDocument(checkerActor, 'checker', caseId, rev.id, d.id);
  await updateOnboarding(checkerActor, {
    command: 'reviewKyc', caseId, version: chkCase.version, revisionId: rev.id, key: randomUUID(), outcome: 'verify', remarks: 'KYC verified.', affected: [],
    attestations: kycDocs.map((d) => ({ documentId: d.id, evidenceId: d.evidenceId, matchedPerson: true as const, matchedReference: true, checkedValidity: Boolean(d.expiresOn), matchedAddress: d.requirement === 'address' })),
  });
  const wfCase = await getOnboardingCase(checkerActor, 'checker', caseId);
  await updateOnboarding(checkerActor, {
    command: 'reviewMembership', caseId, version: wfCase.version, revisionId: wfCase.revision!.id, workflowId: wfCase.workflow!.id, workflowRevision: wfCase.workflow!.revision, key: randomUUID(), outcome: 'admit', remarks: 'Admission requires 1 equity share.',
  });

  const admStageCase = await getOnboardingCase(makerActor, 'maker', caseId);
  assert.equal(admStageCase.stage, 'SHARE_SUBSCRIPTION_PENDING');
  await updateOnboarding(makerActor, { command: 'createAdmissionShareRequest', caseId, version: admStageCase.version, key: randomUUID() });
  const admAppCase = await getOnboardingCase(makerActor, 'maker', caseId);
  const admShareApp = await prisma.nidhiShareApplication.findFirstOrThrow({ where: { tenantId, branchId: brHo.id, memberProfileId: admAppCase.member!.id } });

  // Stage & Checker-confirm Statement #2 on 2026-12-14 for Admission 1 Share (INR 10.00)
  const stmt2Input = {
    bankAccountId: canonBank.id,
    from: admissionDate,
    to: admissionDate,
    openingBalance: '150.00',
    closingBalance: '160.00',
    csv: `date,reference,debit,credit\n${admissionDate},${shareSubscriptionReference(admShareApp.id)},0.00,10.00`,
  };
  const prevStmt2 = await previewNidhiSyntheticStatement(makerActor, stmt2Input);
  const stagedStmt2 = await stageNidhiSyntheticStatement(makerActor, stmt2Input, prevStmt2.fileHash);
  await confirmNidhiSyntheticStatement(checkerActor, stagedStmt2.id, prevStmt2.fileHash);
  const admLine = await prisma.bankStatementLine.findFirstOrThrow({ where: { statementId: stagedStmt2.id } });

  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;
  const admSubWf = await submitWorkflowRequest(makerActor, { target: { kind: 'shareSubscription', applicationId: admShareApp.id, businessDate: admissionDate }, businessRef: admShareApp.id, subjectLabel: 'Admission 1 Share Payment', reason: '1 share payment' });
  const admSubRev = await reviewWorkflowRequest(checkerActor, { requestId: admSubWf.id, expectedRevision: admSubWf.revision, action: 'APPROVE', notes: 'Approved admission payment.' });

  // Mismatched statement line reference must fail cleanly
  await assert.rejects(
    () => postNidhiShareSubscription(checkerActor, matrix, admShareApp.id, admissionDate, admSubRev.policyDecisionId!, mismatchedLine.id),
    /NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED/,
  );

  const evAdmSub = await postNidhiShareSubscription(checkerActor, matrix, admShareApp.id, admissionDate, admSubRev.policyDecisionId!, admLine.id);
  // Idempotent replay on same application returns identical event cleanly
  const evAdmReplay = await postNidhiShareSubscription(checkerActor, matrix, admShareApp.id, admissionDate, admSubRev.policyDecisionId!, admLine.id);
  assert.equal(evAdmReplay.id, evAdmSub.id);

  const resHash = sha(`allot-res-${admShareApp.id}`);
  const admAllotWf = await submitWorkflowRequest(makerActor, { target: { kind: 'shareAllotment', applicationId: admShareApp.id, businessDate: admissionDate, resolutionHash: resHash }, businessRef: admShareApp.id, subjectLabel: 'Allot 1 Admission Share', reason: 'Issue 1 share' });
  const admAllotRev = await reviewWorkflowRequest(checkerActor, { requestId: admAllotWf.id, expectedRevision: admAllotWf.revision, action: 'APPROVE', notes: 'Approved 1 share allotment.' });
  await allotNidhiShares(checkerActor, matrix, admShareApp.id, admissionDate, resHash, admAllotRev.policyDecisionId!);

  const actCase = await getOnboardingCase(checkerActor, 'checker', caseId);
  await updateOnboarding(checkerActor, { command: 'activateMembership', caseId, version: actCase.version, key: randomUUID(), remarks: 'Membership active.' });

  // Additional 10 shares purchase on activated member Priya (15 baseline + 1 admission + 10 additional = 26 shares total)
  const addReq = await requestNidhiShares(makerActor, { memberId: admAppCase.member!.id, shareCount: 10, idempotencyKey: `add10-${Date.now()}` });
  const stmt3Input = {
    bankAccountId: canonBank.id,
    from: '2026-12-15',
    to: '2026-12-15',
    openingBalance: '160.00',
    closingBalance: '260.00',
    csv: `date,reference,debit,credit\n2026-12-15,${shareSubscriptionReference(addReq.id)},0.00,100.00`,
  };
  const prevStmt3 = await previewNidhiSyntheticStatement(makerActor, stmt3Input);
  const stagedStmt3 = await stageNidhiSyntheticStatement(makerActor, stmt3Input, prevStmt3.fileHash);
  await confirmNidhiSyntheticStatement(checkerActor, stagedStmt3.id, prevStmt3.fileHash);
  const addLine = await prisma.bankStatementLine.findFirstOrThrow({ where: { statementId: stagedStmt3.id } });

  const addSubWf = await submitWorkflowRequest(makerActor, { target: { kind: 'shareSubscription', applicationId: addReq.id, businessDate }, businessRef: addReq.id, subjectLabel: 'Additional 10 Shares', reason: 'Top up 10 shares' });
  const addSubRev = await reviewWorkflowRequest(checkerActor, { requestId: addSubWf.id, expectedRevision: addSubWf.revision, action: 'APPROVE', notes: 'Approved additional 10 share payment.' });
  // Already-matched bank statement line (`admLine`) cannot be consumed again for a different application
  await assert.rejects(
    () => postNidhiShareSubscription(checkerActor, matrix, addReq.id, businessDate, addSubRev.policyDecisionId!, admLine.id),
    /NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED/,
  );
  await postNidhiShareSubscription(checkerActor, matrix, addReq.id, businessDate, addSubRev.policyDecisionId!, addLine.id);

  const addResHash = sha(`allot-res-${addReq.id}`);
  const addAllotWf = await submitWorkflowRequest(makerActor, { target: { kind: 'shareAllotment', applicationId: addReq.id, businessDate, resolutionHash: addResHash }, businessRef: addReq.id, subjectLabel: 'Allot Additional 10 Shares', reason: 'Issue 10 shares' });
  const addAllotRev = await reviewWorkflowRequest(checkerActor, { requestId: addAllotWf.id, expectedRevision: addAllotWf.revision, action: 'APPROVE', notes: 'Approved additional 10 share allotment.' });
  const addAllot = await allotNidhiShares(checkerActor, matrix, addReq.id, businessDate, addResHash, addAllotRev.policyDecisionId!);
  assert.equal(addAllot.shareCount, 10);

  // Issue certificate for additional allotment
  await issueOrReprintNidhiShareCertificate(checkerActor, { allotmentId: addAllot.id, serialNumber: `CERT-ADD10-${Date.now()}`, templateVersion: 'v1' });

  const totalSharesFinal = await prisma.nidhiShareAllotment.aggregate({ where: { tenantId, appType: NIDHI_APP_TYPE }, _sum: { shareCount: true } });
  assert.equal(totalSharesFinal._sum.shareCount, 26);

  // Backdated active FD cannot prove inception holdings. Transfer remains held.
  await prisma.customer.update({ where: { id: baseline.mem1.customerId }, data: { pan: 'ABCDE9999A' } });
  const xferInput = {
    requestKey: `xfer-r8-${Date.now()}`,
    fromMemberId: baseline.mem1.id,
    toMemberId: admAppCase.member!.id,
    shares: 6, // mem1 has 15 shares & active FD holding min 10 -> 15 - 6 = 9 < 10!
    reason: 'Test Rule 8 share retention lock',
  };
  const xferDec = await makeDecision(baseline.mem1.id, 'transferShares', shareTransferIntentRef(makerActor, xferInput));
  await assert.rejects(
    () => executeNidhiShareTransfer(checkerActor, { ...xferInput, decisionId: xferDec.id }),
    /NIDHI_SHARE_TRANSFER_BASELINE_MISSING/,
  );

  // Final Phase 2 Readiness Projection
  const finalOv = await getPhase2SetupOverview(makerActor, businessDate);
  assert.equal(finalOv.readiness.section05Status, 'PASS');
  assert.equal(finalOv.readiness.section06Status, 'PASS');
  assert.equal(finalOv.readiness.section07Status, 'PASS');
  assert.equal(finalOv.readiness.overallReadiness, 'READY_FOR_NEXT_PHASE');
  assert.equal(finalOv.readiness.productionFinancialExecution, false);
  assert.equal(finalOv.readiness.productionAuthorizationStatus, 'NOT_AUTHORIZED');
});
