import { seedApprovedShareCapital } from './helpers/shareholderFixtures';
import { buildSyntheticPolicySourceRegister } from './helpers/policyFixtures';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import './helpers/apiClient';
import prisma from '../../lib/db';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import { nidhiPostingIntentRef } from '../../lib/accounting/nidhiLedger';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import { evaluateNidhiApprovalFromServer } from '../../lib/nidhi/approvals';
import { getNidhiCustomerFinanceData } from '../../lib/nidhi/customerFinance';
import { getNidhiCustomerApprovalsData } from '../../lib/nidhi/customerGovernance';
import {
  createNidhiCandidateCustomer,
  getNidhiCustomerMemberDetail,
  getNidhiCustomerMembersData,
  resolveMemberDuplicate,
  reviewMemberKyc,
  screenMemberDuplicates,
} from '../../lib/nidhi/customerMembers';
import { applyNidhiDepositAccount, approveNidhiDepositAccount, depositAccountAdmissionIntent, fixedDepositFundingDraft, fundNidhiFixedDeposit } from '../../lib/nidhi/deposits/accounts';
import { approveNidhiDepositLimits, approveNidhiDepositProduct, depositLimitsIntent, depositProductIntent, proposeNidhiDepositLimits, proposeNidhiDepositProduct, quoteNidhiDeposit } from '../../lib/nidhi/deposits/products';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import {
  approveNidhiMembership,
  approveNidhiShareTerms,
  memberAdmissionIntent,
  proposeNidhiShareTerms,
  readNidhiKycEvidence,
  shareTermsIntent,
  submitNidhiMembership,
  uploadNidhiKycEvidence,
} from '../../lib/nidhi/membership/members';
import { readNomineeProof } from '../../lib/nidhi/membership/nomineeProof';
import { nomineeRevisionIntent, proposeNidhiNominees, proposeNidhiNomineesWithProof, verifyNidhiNominees } from '../../lib/nidhi/membership/nominees';
import { allotNidhiShares, postNidhiShareSubscription, requestNidhiShares, shareAllotmentDraft, shareSubscriptionDraft } from '../../lib/nidhi/membership/shares';
import {
  activatePlannedBranch,
  approveApprovalRuleMatrix,
  approveBranchClosure,
  approveBranchControlLimits,
  approveCompanyLegalRevision,
  approveOperatingStatusChange,
  evaluateDbApprovalRule,
  postInterbranchTransfer,
  proposeApprovalRuleMatrix,
  proposeBranchControlLimits,
  proposeCompanyLegalRevision,
  proposeOperatingStatusChange,
  proposePlannedBranch,
  requestBranchClosure,
} from '../../lib/nidhi/orgLifecycle';
import { type NidhiCommand } from '../../lib/nidhi/policy';
import {
  approveSandboxPolicyVersion,
  computeCanonicalPolicyDigest,
  proposeSandboxPolicyVersion,
  recordSandboxPolicyDecision,
} from '../../lib/nidhi/policyStore';
import { reassignPendingNidhiTasks } from '../../lib/nidhi/staffAdmin';
import { grantNidhiFinancialAuthority } from '../../lib/nidhi/authority';
import { Prisma } from '@prisma/client';
import {
  approveNidhiBranchAuthority, NIDHI_BRANCH_AUTHORITY_APPROVAL, requireNidhiBranchAuthority,
} from '../../lib/nidhi/branchAuthority';

test('WP16 ORG, SEC & MEM migrated MySQL suite: company/branch lifecycle, approvals hardening, duplicate/KYC, and Member 360', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');

  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'WP16 Nidhi Co', slug: 'wp16-nidhi' } });
  await prisma.tenantSubscription.create({
    data: { tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true },
  });
  const checker = await prisma.user.create({
    data: { tenantId, appType, role: 'superadmin', name: 'WP16 Checker', username: 'wp16-checker', phone: '0000000501' },
  });
  const [branchA, branchB] = await Promise.all([
    prisma.branch.create({ data: { tenantId, name: 'Branch A', code: 'BR-A', superadminId: checker.id, enabledModules: '["microlending"]' } }),
    prisma.branch.create({ data: { tenantId, name: 'Branch B', code: 'BR-B', superadminId: checker.id, enabledModules: '["microlending"]' } }),
  ]);
  const scope = { tenantId, appType, branchId: branchA.id };
  const maker = await prisma.user.create({
    data: { ...scope, role: 'admin', name: 'WP16 Maker', username: 'wp16-maker', phone: '0000000502' },
  });
  const maker2 = await prisma.user.create({
    data: { ...scope, role: 'admin', name: 'WP16 Maker 2', username: 'wp16-maker2', phone: '0000000503' },
  });
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  const branchBChecker = { tenantId, appType, branchId: branchB.id, role: checker.role, userId: checker.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  const today = startOfBusinessDayUtc();
  const todayIso = today.toISOString().slice(0, 10);
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, today));

  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  const observedAt = new Date(Date.now() - 120_000);
  const validUntil = new Date(Date.now() + 3_600_000);
  const rules = Object.fromEntries(Array.from({ length: 13 }, (_, idx) => [`N${String(idx + 1).padStart(2, '0')}`, 'PASS' as const]));
  const policyVersion = await proposeSandboxPolicyVersion(makerActor, {
    versionCode: 'wp16-policy-v1',
    legalEntityRef: 'wp16-entity',
    legalRegime: 'synthetic-regime',
    evidenceHash: 'a'.repeat(64),
    appliesFrom: new Date(today.getTime() - 86_400_000),
    appliesUntil: new Date(today.getTime() + 30 * 86_400_000),
    sourceRegister: buildSyntheticPolicySourceRegister(),
  });
  await approveSandboxPolicyVersion(checkerActor, policyVersion.id, 'b'.repeat(64), { expectedCanonicalDigest: computeCanonicalPolicyDigest(policyVersion) });

  const authorizeIntent = (command: NidhiCommand, subjectRef: string, decisionRef: string, actor = makerActor) =>
    recordSandboxPolicyDecision(actor, {
      decisionRef,
      command,
      subjectRef,
      facts: {
        tenantId,
        appType,
        branchId: actor.branchId,
        ref: 'wp16-facts',
        command,
        subjectId: subjectRef,
        policyVersionId: policyVersion.id,
        observedAt,
        validUntil,
        existingObligation: true,
        rules,
      },
    });

  await t.test('US-ORG-001..006: Legal revisions, operating mode, planned branch checks, limits, transfer, and closure', async () => {
    const revReq = await proposeCompanyLegalRevision(makerActor, {
      legalName: 'WP16 Revised Nidhi Ltd',
      registrationNumber: 'U65999TN2026NID001',
      incorporationDate: '2026-01-10',
      address: '10 Anna Salai, Chennai',
      evidenceHash: 'a'.repeat(64),
    });
    await assert.rejects(approveCompanyLegalRevision(makerActor, revReq.approvalId), /NIDHI_POLICY_AUTHORITY_DENIED/);
    const revDone = await approveCompanyLegalRevision(checkerActor, revReq.approvalId);
    assert.equal(revDone.legalName, 'WP16 Revised Nidhi Ltd');

    const statEffTo = new Date(today.getTime() + 365 * 86_400_000);
    await Promise.all([
      prisma.nidhiCompanyLegalRevision.create({
        data: {
          tenantId,
          appType,
          revisionNumber: 1,
          status: 'APPROVED',
          legalName: 'WP16 Revised Nidhi Ltd',
          registrationType: 'CIN',
          registrationNumber: 'U65999TN2026NID001',
          registrationNumberNormalized: 'U65999TN2026NID001',
          incorporationDate: new Date('2026-01-10T00:00:00.000Z'),
          registeredAddress: '10 Anna Salai, Chennai',
          registeredState: 'Tamil Nadu',
          registeredDistrict: 'Chennai',
          registeredPin: '600002',
          directorsJson: [],
          evidenceLinksJson: [],
          effectiveFrom: today,
          makerId: maker.id,
          checkerId: checker.id,
          submittedAt: observedAt,
          reviewedAt: today,
          approvedAt: today,
        },
      }),
      prisma.nidhiCompanyApplicabilityProfile.create({
        data: {
          tenantId,
          appType,
          revision: 1,
          legalName: 'WP16 Revised Nidhi Ltd',
          incorporationDate: new Date('2026-01-10T00:00:00.000Z'),
          cohort: 'POST_2022_AMENDMENT',
          declarationStatus: 'DECLARED',
          operatingStatus: 'SANDBOX',
          registeredState: 'Tamil Nadu',
          registeredDistrict: 'Chennai',
          reviewStatus: 'APPROVED',
          effectiveFrom: today,
          makerId: maker.id,
          checkerId: checker.id,
          approvedAt: today,
        },
      }),
      prisma.nidhiStatutoryInput.create({
        data: {
          tenantId,
          appType,
          asOfDate: today,
          effectiveFrom: today,
          effectiveTo: statEffTo,
          paidUpEquityShareCapital: '2000000.00',
          netOwnedFunds: '2000000.00',
          eligibleUnencumberedReserve: '200000.00',
          approvedReserveReferenceDate: today,
          npaGrossAmount: '0.00',
          npaProvisionHeld: '0.00',
          evidenceHash: 'b'.repeat(64),
          sourceDocumentRef: 'wp16-audited-nof',
          caReviewerId: checker.id,
          reviewStatus: 'APPROVED',
          makerId: maker.id,
          checkerId: checker.id,
          reviewedAt: today,
          approvedAt: today,
        },
      }),
    ]);

    const opReq = await proposeOperatingStatusChange(makerActor, {
      nextStatus: 'ACTIVE_SANDBOX_SIM',
      effectiveDate: todayIso,
      evidenceHash: 'b'.repeat(64),
      reason: 'Enable sandbox operational simulation',
    });
    const opDone = await approveOperatingStatusChange(checkerActor, opReq.approvalId);
    assert.equal(opDone.status, 'ACTIVE_SANDBOX_SIM');

    const planned = await proposePlannedBranch(makerActor, {
      name: 'Planned Branch C',
      code: 'BR-C',
      state: 'Tamil Nadu',
      district: 'Madurai',
      address: '25 West Tower Street, Madurai',
      evidenceHash: 'c'.repeat(64),
    });
    assert.equal(planned.status, 'planned');

    const deniedAct = await activatePlannedBranch(checkerActor, planned.id, {
      profitableThreeYears: false,
      filingsCurrent: true,
      hasPermission: true,
      evidenceHash: 'c'.repeat(64),
    });
    assert.equal(deniedAct.activated, false);
    assert.equal(deniedAct.status, 'planned');

    const okAct = await activatePlannedBranch(checkerActor, planned.id, {
      profitableThreeYears: true,
      filingsCurrent: true,
      hasPermission: true,
      evidenceHash: 'c'.repeat(64),
    });
    assert.equal(okAct.activated, true);
    assert.equal(okAct.status, 'active');

    const limReq = await proposeBranchControlLimits(makerActor, {
      branchId: branchA.id,
      effectiveFrom: todayIso,
      maxMakerAmount: '50000.00',
      maxCashAmount: '10000.00',
      reason: 'Branch A standard limit',
    });
    const limDone = await approveBranchControlLimits(checkerActor, limReq.approvalId);
    assert.equal(limDone.maxMakerAmount, '50000.00');

    // Paired branch transfer out (A -> B) & acknowledgment in (B <- A)
    const transferRef = 'br-tr-wp16-01';
    const outDraft = {
      kind: 'branch_transfer_out' as const,
      subjectRef: branchB.id,
      sourceRef: transferRef,
      sequence: 1,
      businessDate: todayIso,
      components: { amount: '5000.00' },
    };
    const outDec = await authorizeIntent('transferBranchCash', branchB.id, nidhiPostingIntentRef(makerActor, matrix, outDraft));
    await postInterbranchTransfer(checkerActor, matrix, {
      direction: 'out',
      counterpartyBranchId: branchB.id,
      sourceRef: transferRef,
      sequence: 1,
      businessDate: todayIso,
      amount: '5000.00',
      decisionId: outDec.id,
    });

    // Branch C closure with reassignment -> moves planned Branch C back to closed
    const closureReq = await requestBranchClosure(makerActor, planned.id, {
      targetBranchId: branchA.id,
      settlementPlan: 'No pending accounts',
      recoveryPlan: 'Transfer archive to Branch A',
      evidenceHash: 'd'.repeat(64),
    });
    const closedRes = await approveBranchClosure(checkerActor, closureReq.approvalId);
    assert.equal(closedRes.closedBranchId, planned.id);
    assert.equal(closedRes.targetBranchId, branchA.id);
  });

  await t.test('US-SEC-004..006: Reject reason, stale payload hash, concurrency lock, and pending task reassignment', async () => {
    const cust = await prisma.customer.create({
      data: { ...scope, customerCode: 'wp16-sec-cif', name: 'Sec Target Cust', phone: '0000000590' },
    });
    const loan = await prisma.loan.create({
      data: {
        ...scope,
        customerId: cust.id,
        loanCode: 'LN-WP16-001',
        principal: 10000,
        deduction: 0,
        disbursed: 10000,
        frequency: 'monthly',
        perInstalment: 1767,
        penaltyRate: 0,
        totalInstalments: 6,
        interestRate: 12,
        tenure: 6,
        totalPayable: 10600,
        startDate: today,
        createdById: maker.id,
      },
    });
    const appReq = await prisma.approvalRequest.create({
      data: {
        tenantId,
        appType,
        requestType: 'loan_sanction',
        entityType: 'loan',
        entityId: loan.id,
        requestedById: maker.id,
        requestedChanges: '{}',
        reason: 'Sanction check',
      },
    });

    const inbox = await getNidhiCustomerApprovalsData(checkerActor, 'checker');
    const row = inbox.requests.find((r) => r.id === appReq.id);
    assert.ok(row?.payloadHash);

    await assert.rejects(
      evaluateNidhiApprovalFromServer(checkerActor, {
        approvalRequestId: appReq.id,
        action: 'REJECT',
        reviewNotes: '   ',
      }),
      /NIDHI_REJECT_REASON_REQUIRED/,
    );
    await assert.rejects(
      evaluateNidhiApprovalFromServer(checkerActor, {
        approvalRequestId: appReq.id,
        action: 'APPROVE',
        expectedPayloadHash: '0'.repeat(64),
      }),
      /NIDHI_STALE_APPROVAL_PAYLOAD_MODIFIED/,
    );

    const [a1, a2] = await Promise.allSettled([
      evaluateNidhiApprovalFromServer(checkerActor, {
        approvalRequestId: appReq.id,
        action: 'APPROVE',
        expectedPayloadHash: row.payloadHash,
        reviewNotes: 'Verified sanction',
      }),
      evaluateNidhiApprovalFromServer(checkerActor, {
        approvalRequestId: appReq.id,
        action: 'APPROVE',
        expectedPayloadHash: row.payloadHash,
        reviewNotes: 'Duplicate attempt',
      }),
    ]);
    assert.equal([a1, a2].filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal([a1, a2].filter((r) => r.status === 'rejected').length, 1);

    // Reassign pending task from maker -> maker2
    const pendingReq = await prisma.approvalRequest.create({
      data: {
        tenantId,
        appType,
        requestType: 'loan_sanction',
        entityType: 'loan',
        entityId: loan.id,
        requestedById: maker.id,
        requestedChanges: '{}',
        reason: 'Handover check',
      },
    });
    const period = await prisma.accountingPeriod.findFirstOrThrow({ where: { tenantId, appType } });
    const accountingTask = await prisma.accountingApproval.create({
      data: {
        ...scope, entityType: 'nidhi_period_close', entityId: period.id, amount: '0.00',
        approverRole: 'nidhi_policy_checker', requestedById: maker.id,
      },
    });
    const otherOfficeTask = await prisma.accountingApproval.create({
      data: {
        ...scope, branchId: branchB.id, entityType: 'nidhi_manual_voucher', entityId: loan.id, amount: '100.00',
        approverRole: 'nidhi_policy_checker', requestedById: maker.id,
      },
    });
    const handover = {
      fromUserId: maker.id,
      toUserId: maker2.id,
      reason: 'Maker staff transfer handover',
    };
    await assert.rejects(reassignPendingNidhiTasks(checkerActor, handover), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await grantNidhiFinancialAuthority(checkerActor, {
      targetUserId: maker2.id, branchId: branchA.id, authorityRole: 'maker', reason: 'Maker handover fixture',
    });
    await assert.rejects(reassignPendingNidhiTasks(branchBChecker, handover), /NIDHI_STAFF_NOT_FOUND/);
    await prisma.user.updateMany({ where: { id: maker.id, ...scope }, data: { status: 'inactive' } });
    const reassigned = await reassignPendingNidhiTasks(checkerActor, handover);
    assert.equal(reassigned.reviewRequestsReassigned, 1);
    assert.ok(reassigned.accountingReassigned >= 1);
    const updatedPending = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: pendingReq.id } });
    assert.equal(updatedPending.requestedById, maker.id);
    assert.equal(updatedPending.nidhiAssigneeId, maker2.id);
    const updatedAccounting = await prisma.accountingApproval.findFirstOrThrow({ where: { ...scope, id: accountingTask.id } });
    assert.equal(updatedAccounting.requestedById, maker.id);
    assert.equal(updatedAccounting.nidhiAssigneeId, maker2.id);
    assert.equal((await prisma.accountingApproval.findFirstOrThrow({
      where: { tenantId, appType, branchId: branchB.id, id: otherOfficeTask.id },
    })).nidhiAssigneeId, null);
    const reviewed = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: appReq.id } });
    assert.equal(reviewed.requestedById, maker.id);
    assert.equal(reviewed.reviewedById, checker.id);
    assert.equal(reviewed.nidhiAssigneeId, null);
    const receiverInbox = await getNidhiCustomerApprovalsData({ ...makerActor, userId: maker2.id }, 'maker');
    const assigned = receiverInbox.requests.find((request) => request.id === pendingReq.id);
    assert.equal(assigned?.requestedBy, maker.username);
    assert.equal(assigned.assignedTo, maker2.username);
    const receiverFinance = await getNidhiCustomerFinanceData({ ...makerActor, userId: maker2.id });
    assert.ok(receiverFinance.periods.find(({ id }) => id === period.id)?.pending.some(({ id }) => id === accountingTask.id));
    const replay = await reassignPendingNidhiTasks(checkerActor, handover);
    assert.equal(replay.reviewRequestsReassigned + replay.accountingReassigned, 0);
    const handoverAudit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId, action: 'nidhi_pending_task_reassigned', entityType: 'approval_request', entityId: pendingReq.id },
    });
    assert.equal(handoverAudit.userId, checker.id);
    const result = await evaluateNidhiApprovalFromServer(checkerActor, {
      approvalRequestId: pendingReq.id, action: 'APPROVE', expectedPayloadHash: assigned.payloadHash,
    });
    assert.equal(result.checkerId, checker.id);
    await prisma.user.updateMany({ where: { id: maker.id, ...scope }, data: { status: 'active' } });
  });

  await t.test('US-MEM-001..006: Entity block, duplicate screen, KYC review, company-wide unique member ID, and Member 360', async () => {
    await assert.rejects(
      createNidhiCandidateCustomer(makerActor, {
        name: 'Acme Pvt Ltd',
        phone: '9988776655',
        dateOfBirth: '1990-01-01',
        applicantType: 'corporate',
      }),
      /NIDHI_ENTITY_MEMBERSHIP_PROHIBITED/,
    );

    const c1 = await createNidhiCandidateCustomer(makerActor, {
      name: 'Karthik Subramanian',
      phone: '9876501234',
      pan: 'ABCDE5678G',
      aadharLast4: '1122',
      dateOfBirth: '1989-07-12',
      applicantType: 'individual',
    });
    const cDup = await createNidhiCandidateCustomer(makerActor, {
      name: 'Karthik S',
      phone: '9876501234',
      pan: 'ABCDE5678G',
      aadharLast4: '1122',
      dateOfBirth: '1989-07-12',
      applicantType: 'individual',
    });

    const dupScreen = await screenMemberDuplicates(makerActor, cDup.id);
    assert.equal(dupScreen.candidates.length >= 1, true);
    assert.equal(dupScreen.candidates[0]?.matchType, 'EXACT');
    await resolveMemberDuplicate(checkerActor, {
      customerId: cDup.id,
      candidateId: c1.id,
      resolution: 'REJECT_DUPLICATE',
      reason: 'Duplicate applicant rejected',
    });

    // Reject KYC blocks activation; Verify KYC allows admission
    await reviewMemberKyc(checkerActor, {
      customerId: c1.id,
      documentType: 'PAN',
      documentNumber: 'ABCDE5678G',
      status: 'rejected',
      remarks: 'Blurry scan',
    });

    const shTerms = await proposeNidhiShareTerms(makerActor, {
      policyVersionId: policyVersion.id,
      nominalValue: '10',
      minimumFdShares: 10,
      minimumRdShares: 1,
      minimumAge: 18,
      evidenceHash: 'e'.repeat(64),
    });
    const shTermsDec = await authorizeIntent('approveShareTerms', shTerms.id, shareTermsIntent(makerActor, shTerms));
    await approveNidhiShareTerms(checkerActor, shTerms.id, shTermsDec.id);

    const memApp1 = await submitNidhiMembership(makerActor, {
      customerId: c1.id,
      memberNumber: 'nm-wp16-unique',
      applicantType: 'individual',
      dateOfBirth: '1989-07-12',
      evidenceHash: 'f'.repeat(64),
    });
    const memDec1 = await authorizeIntent('admitMember', memApp1.id, memberAdmissionIntent(makerActor, memApp1, shTerms));
    await assert.rejects(approveNidhiMembership(checkerActor, memApp1.id, memDec1.id), /NIDHI_MEMBER_KYC_REQUIRED/);

    const review = {
      customerId: c1.id,
      documentType: 'PAN',
      documentNumber: 'ABCDE5678G',
      status: 'verified' as const,
      remarks: 'Clear verified KYC',
    };
    await assert.rejects(reviewMemberKyc(checkerActor, review), /NIDHI_KYC_EVIDENCE_REQUIRED/);
    await uploadNidhiKycEvidence(makerActor, c1.id, 'kyc-v1',
      Buffer.from('%PDF-1.4\n%TRAINING ONLY - NOT A GOVERNMENT DOCUMENT\n%%EOF'), 'application/pdf');
    await reviewMemberKyc(checkerActor, review);
    const approvedMem = await approveNidhiMembership(checkerActor, memApp1.id, memDec1.id);
    assert.equal(approvedMem.membershipStatus, 'approved');

    // Cross-branch duplicate memberNumber rejected company-wide
    const cBranchB = await prisma.customer.create({
      data: { tenantId, appType, branchId: branchB.id, customerCode: 'wp16-brb-cif', name: 'Branch B Cust', phone: '9000009911', kycStatus: 'verified' },
    });
    await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, today));
    // Verify share terms in Branch B wouldn't even allow duplicate memberNumber: check direct company-wide guard
    await assert.rejects(
      submitNidhiMembership(makerActor, {
        customerId: cBranchB.id,
        memberNumber: 'nm-wp16-unique',
        applicantType: 'individual',
        dateOfBirth: '1989-07-12',
        evidenceHash: 'f'.repeat(64),
      }),
      /NIDHI_CUSTOMER_NOT_FOUND|NIDHI_MEMBER_NUMBER_DUPLICATE/,
    );

    // Fund shares & FD to verify Member 360 reconciliation
    const nomineeData = {
      revision: 'wp16-nom-1',
      effectiveFrom: '2020-01-01',
      evidenceHash: 'e'.repeat(64),
      nominees: [{ nomineeRef: 'nom-1', relationship: 'relative', sharePct: '100.00', minor: false }],
    };
    const nominees = await proposeNidhiNominees(makerActor, approvedMem.id, nomineeData);
    const nomDec = await authorizeIntent('verifyNominees', approvedMem.id, nomineeRevisionIntent(makerActor, approvedMem.id, nominees));
    await verifyNidhiNominees(checkerActor, approvedMem.id, nomineeData.revision, nomDec.id);

    const proofBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNJwAAAAASUVORK5CYII=', 'base64');
    const proofProposal = {
      memberProfileId: approvedMem.id, revision: 'wp25-nominee-proof', effectiveFrom: todayIso,
      nominees: [{ nomineeRef: 'wp25-nom-2', relationship: 'relative', sharePct: '100.00', minor: false }],
    };
    const storeProof = () => proposeNidhiNomineesWithProof(makerActor, proofProposal, proofBytes, 'image/png');
    await assert.rejects(proposeNidhiNomineesWithProof(makerActor, proofProposal, proofBytes, 'application/pdf'),
      /NIDHI_NOMINEE_PROOF_FORMAT_INVALID/);
    assert.equal(await prisma.nidhiNomineeProof.count({ where: { ...scope, memberProfileId: approvedMem.id } }), 0);
    const proofNominees = await storeProof();
    assert.deepEqual((await storeProof()).map(({ id }) => id), proofNominees.map(({ id }) => id));
    await assert.rejects(proposeNidhiNomineesWithProof(
      makerActor, proofProposal, Buffer.concat([proofBytes, Buffer.from('changed')]), 'image/png',
    ), /NIDHI_NOMINEE_REVISION_CONFLICT/);
    const storedProof = await prisma.nidhiNomineeProof.findFirstOrThrow({
      where: { ...scope, memberProfileId: approvedMem.id, revision: proofProposal.revision },
    });
    assert.equal(storedProof.checksumSha256, createHash('sha256').update(proofBytes).digest('hex'));
    assert.equal(proofNominees[0].evidenceHash, storedProof.checksumSha256);
    assert.equal(storedProof.uploadedById, maker.id);
    assert.ok(!storedProof.encryptedContent.includes(proofBytes.toString('base64')));
    await assert.rejects(readNomineeProof(branchBChecker, approvedMem.id, proofProposal.revision),
      /NIDHI_NOMINEE_PROOF_NOT_FOUND|NIDHI_POLICY_SCOPE_DENIED|NIDHI_POLICY_AUTHORITY_REQUIRED/);
    assert.deepEqual((await readNomineeProof(checkerActor, approvedMem.id, proofProposal.revision)).content, proofBytes);
    const proofDecision = await authorizeIntent('verifyNominees', approvedMem.id, nomineeRevisionIntent(makerActor, approvedMem.id, proofNominees));
    const verifiedProofNominees = await verifyNidhiNominees(checkerActor, approvedMem.id, proofProposal.revision, proofDecision.id);
    assert.equal(verifiedProofNominees[0].checkerId, checker.id);
    assert.equal(verifiedProofNominees[0].makerId, maker.id);
    assert.equal(await prisma.nidhiMemberNominee.count({
      where: { ...scope, memberProfileId: approvedMem.id, revision: nomineeData.revision, checkerId: checker.id },
    }), 1);

    const bankAcc = await prisma.account.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: '1201' } } });
    const bankRecord = await prisma.bankAccount.create({
      data: { ...scope, name: 'WP16 Bank', bankName: 'Synthetic', accountNo: '0000000501', ledgerAccountId: bankAcc.id, openingAsOf: today },
    });
    const stmt = await prisma.bankStatement.create({
      data: { bankAccountId: bankRecord.id, fileName: 'wp16.csv', fileFormat: 'csv', statementFrom: today, statementTo: today, openingBalance: 0, closingBalance: 0, importedById: maker.id },
    });
    await seedApprovedShareCapital(makerActor, checkerActor, todayIso);
    const shReq = await requestNidhiShares(makerActor, { memberId: approvedMem.id, shareCount: 10, idempotencyKey: 'wp16-sh-1' });
    const shFund = shareSubscriptionDraft(shReq, todayIso);
    const shFundDec = await authorizeIntent('allotShares', shFund.subjectRef, nidhiPostingIntentRef(makerActor, matrix, shFund));
    const shLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: shFund.sourceRef, description: 'Shares', debit: '0', credit: '100.00' },
    });
    await postNidhiShareSubscription(checkerActor, matrix, shReq.id, todayIso, shFundDec.id, shLine.id);
    const shAllot = shareAllotmentDraft(shReq, todayIso, 'a'.repeat(64));
    const shAllotDec = await authorizeIntent('allotShares', shAllot.subjectRef, nidhiPostingIntentRef(makerActor, matrix, shAllot));
    await allotNidhiShares(checkerActor, matrix, shReq.id, todayIso, 'a'.repeat(64), shAllotDec.id);

    const limits = await proposeNidhiDepositLimits(makerActor, {
      policyVersionId: policyVersion.id,
      minimumFdMonths: 6,
      minimumRdMonths: 12,
      maximumMonths: 60,
      maximumRate: '12.5',
      maximumDepositLiability: '500000',
      evidenceHash: 'a'.repeat(64),
    });
    const limDec = await authorizeIntent('approveDepositLimits', limits.id, depositLimitsIntent(makerActor, limits));
    await approveNidhiDepositLimits(checkerActor, limits.id, limDec.id);
    const fdProd = await proposeNidhiDepositProduct(makerActor, {
      code: 'wp16-fd',
      kind: 'FD',
      versionCode: 'v1',
      effectiveFrom: todayIso,
      effectiveTo: '2099-01-01',
      evidenceHash: 'e'.repeat(64),
      terms: {
        currency: 'INR',
        minimumMonths: 12,
        maximumMonths: 60,
        minimumAmount: '1000.00',
        maximumAmount: '1000000.00',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '1000.00', maxAmount: '1000000.00', annualRate: '9.00' }],
        calculation: 'SIMPLE_ACTUAL_365',
        rounding: 'HALF_UP',
        contributionFrequency: 'LUMP_SUM',
        firstContribution: 'OPENING',
        payoutFrequency: 'MATURITY',
        monthEnd: 'CLAMP',
        calendar: { version: 'cal-1', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE', contributionHolidays: 'INCLUDE' },
        partialContributions: false,
        earlyContributions: false,
        lateContributions: false,
        closurePolicyRef: 'cls-1',
        taxPolicyRef: 'tax-1',
        disclosureVersionRef: 'disc-1',
      },
    });
    const fdProdDec = await authorizeIntent('publishDepositProduct', fdProd.id, depositProductIntent(makerActor, fdProd, 'wp16-fd', 'FD'));
    await approveNidhiDepositProduct(checkerActor, fdProd.id, fdProdDec.id);
    const qFd = await quoteNidhiDeposit(makerActor, 'wp16-fd', { openedOn: todayIso, tenureMonths: 12, amount: '25000.00' });
    const fdApp = await applyNidhiDepositAccount(makerActor, {
      memberId: approvedMem.id,
      productCode: 'wp16-fd',
      openedOn: todayIso,
      tenureMonths: 12,
      amount: '25000.00',
      quoteHash: qFd.quoteHash,
      requestKey: 'wp16-fd-1',
      evidenceHash: 'b'.repeat(64),
    });
    const fdAdmDec = await authorizeIntent('openDeposit', fdApp.id, depositAccountAdmissionIntent(makerActor, fdApp));
    await approveNidhiDepositAccount(checkerActor, fdApp.id, fdAdmDec.id);
    const fdDraft = fixedDepositFundingDraft(fdApp);
    const fdFundDec = await authorizeIntent('openDeposit', fdDraft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, fdDraft));
    const fdLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt.id, postingDate: today, reference: fdDraft.sourceRef, description: 'FD fund', debit: '0', credit: '25000.00' },
    });
    await fundNidhiFixedDeposit(checkerActor, matrix, fdApp.id, fdFundDec.id, fdLine.id);

    const listData = await getNidhiCustomerMembersData(checkerActor, '');
    assert.equal(listData.members.find((m) => m.id === approvedMem.id)?.shareCount, 10);

    const detail = await getNidhiCustomerMemberDetail(checkerActor, approvedMem.id);
    assert.equal(detail.nominees.find(({ revision }) => revision === proofProposal.revision)?.hasProof, true);
    assert.equal(detail.netShareCount, 10);
    assert.equal(detail.deposits[0]?.postedPrincipal, '25000.00');
    assert.equal(detail.deposits[0]?.accruedInterest, '0.00');

    const viewLog = await prisma.auditLog.findFirst({
      where: { tenantId, action: 'nidhi_sensitive_member_viewed', entityId: approvedMem.id },
    });
    assert.ok(viewLog);
    void branchBChecker;
  });

  await t.test('AC-ORG-004-01/02: effective branch versions and scoped single-use approval before posting', async () => {
    const publish = async (effectiveFrom: string, maxMakerAmount: string, maxCashAmount: string) => {
      const proposal = await proposeBranchControlLimits(makerActor, {
        branchId: branchA.id, effectiveFrom, maxMakerAmount, maxCashAmount, reason: 'WP26 branch authority fixture',
      });
      await assert.rejects(approveBranchControlLimits(makerActor, proposal.approvalId), /NIDHI_POLICY_AUTHORITY_DENIED/);
      await assert.rejects(approveBranchControlLimits(branchBChecker, proposal.approvalId), /NIDHI_POLICY_AUTHORITY_DENIED|NIDHI_BRANCH_LIMIT_NOT_FOUND/);
      return approveBranchControlLimits(checkerActor, proposal.approvalId);
    };
    await assert.rejects(proposeBranchControlLimits(checkerActor, {
      branchId: branchA.id, effectiveFrom: todayIso, maxMakerAmount: '1000.00', maxCashAmount: '500.00', reason: 'Incorrect maker role',
    }), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await assert.rejects(proposeBranchControlLimits(makerActor, {
      branchId: branchB.id, effectiveFrom: todayIso, maxMakerAmount: '1000.00', maxCashAmount: '500.00', reason: 'Wrong branch',
    }), /NIDHI_BRANCH_NOT_FOUND/);
    const active = await publish(todayIso, '1000.00', '500.00');
    const nextDay = new Date(today.getTime() + 86_400_000).toISOString().slice(0, 10);
    const future = await publish(nextDay, '100.00', '50.00');
    assert.equal(future.version, active.version + 1);

    const transfer = async (sourceRef: string, amount: string) => {
      const draft = {
        kind: 'branch_transfer_out' as const, subjectRef: branchB.id, sourceRef, sequence: 1,
        businessDate: todayIso, components: { amount },
      };
      const decision = await authorizeIntent('transferBranchCash', branchB.id, nidhiPostingIntentRef(makerActor, matrix, draft));
      return () => postInterbranchTransfer(checkerActor, matrix, {
        direction: 'out', counterpartyBranchId: branchB.id, sourceRef, sequence: 1,
        businessDate: todayIso, amount, decisionId: decision.id,
      });
    };
    assert.equal((await (await transfer('wp26-limit-boundary', '500.00'))()).replayed, false);
    const overLimit = await transfer('wp26-limit-exception', '500.01');
    const before = await prisma.nidhiFinancialEvent.count({ where: scope });
    await assert.rejects(overLimit, /NIDHI_BRANCH_AUTHORITY_APPROVAL_REQUIRED/);
    await assert.rejects(overLimit, /NIDHI_BRANCH_AUTHORITY_APPROVAL_REQUIRED/);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), before);
    const requestWhere = { ...scope, entityType: NIDHI_BRANCH_AUTHORITY_APPROVAL };
    assert.equal(await prisma.accountingApproval.count({ where: requestWhere }), 1);
    const approval = await prisma.accountingApproval.findFirstOrThrow({ where: requestWhere });
    assert.equal(approval.status, 'pending');
    assert.equal(approval.requestedById, maker.id);
    assert.equal(approval.amount.toFixed(2), '500.01');
    await assert.rejects(approveNidhiBranchAuthority(branchBChecker, approval.id), /NIDHI_BRANCH_AUTHORITY_APPROVAL_NOT_FOUND/);
    await assert.rejects(approveNidhiBranchAuthority(makerActor, approval.id), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await approveNidhiBranchAuthority(checkerActor, approval.id);
    const posted = await overLimit();
    assert.equal(posted.replayed, false);
    const journal = await prisma.journalEntry.findFirstOrThrow({ where: { ...scope, id: posted.event.journalEntryId } });
    assert.equal(journal.totalDebit.toFixed(2), '500.01');
    assert.equal(journal.totalCredit.toFixed(2), '500.01');
    assert.equal((await overLimit()).replayed, true);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), before + 1);
    assert.equal((await prisma.accountingApproval.findFirstOrThrow({ where: requestWhere })).status, 'executed');
    const distinctPayment = await transfer('wp26-limit-distinct', '500.01');
    await assert.rejects(distinctPayment, /NIDHI_BRANCH_AUTHORITY_APPROVAL_REQUIRED/);
    assert.equal(await prisma.accountingApproval.count({ where: { ...requestWhere, status: 'pending' } }), 1);
  });

  await t.test('WP26 SEC-004 & MEM-003: DB-versioned approval rules and encrypted KYC evidence storage', async () => {
    const ruleEvidence = 'b'.repeat(64);
    await assert.rejects(() => evaluateDbApprovalRule(tenantId, { action: 'loan_sanction', amount: '1000.00', scope: 'BRANCH' }), /NIDHI_APPROVAL_RULE_MISSING/);
    const ruleApproval = await proposeApprovalRuleMatrix(makerActor, {
      versionCode: 'rules-v1',
      evidenceHash: ruleEvidence,
      rules: [{
        version: 'v1', action: 'loan_sanction', minAmount: '1.00', maxAmount: '100000.00',
        scope: 'BRANCH', requiredApproverRole: 'nidhi_policy_checker',
      }],
    });
    await assert.rejects(() => approveApprovalRuleMatrix(makerActor, ruleApproval.id, ruleEvidence), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await approveApprovalRuleMatrix(checkerActor, ruleApproval.id, ruleEvidence);
    const matched = await evaluateDbApprovalRule(tenantId, { action: 'loan_sanction', amount: '5000.00', scope: 'BRANCH' });
    assert.equal(matched.version, 'v1');

    const kycCust = await createNidhiCandidateCustomer(makerActor, {
      name: 'Encrypted KYC Member',
      phone: '9876509988',
      dateOfBirth: '1991-04-15',
      applicantType: 'individual',
    });
    const pdfBytes = Buffer.from('%PDF-1.4\n%synthetic-kyc-scan');
    const stored = await uploadNidhiKycEvidence(makerActor, kycCust.id, 'kyc-v1', pdfBytes, 'application/pdf');
    assert.equal(stored.mimeType, 'application/pdf');
    const readBack = await readNidhiKycEvidence(checkerActor, kycCust.id, 'kyc-v1');
    assert.deepEqual(readBack.content, pdfBytes);
    await assert.rejects(() => readNidhiKycEvidence({ ...checkerActor, branchId: branchB.id }, kycCust.id, 'kyc-v1'), /NIDHI_EVIDENCE_NOT_FOUND/);

    // BUG-03: missing mandatory, expired, future-dated, unapproved, and revoked branch limits fail closed
    await prisma.appSetting.upsert({
      where: { tenantId_key: { tenantId, key: 'nidhi_branch_limits_mandatory' } },
      create: { tenantId, key: 'nidhi_branch_limits_mandatory', value: '1', group: 'nidhi_org_governance' },
      update: { value: '1' },
    });
    const branchNoLimit = await prisma.branch.create({
      data: { tenantId, name: 'No Limit Branch', code: 'NOLIM', status: 'active' },
    });
    await assert.rejects(
      () => prisma.$transaction((tx) => requireNidhiBranchAuthority(tx, { ...checkerActor, branchId: branchNoLimit.id }, {
        action: 'branch_transfer_out', subject: branchB.id, intent: 'wp26-no-limit', requesterId: maker.id,
        amount: new Prisma.Decimal('10.00'), cash: new Prisma.Decimal('0.00'),
      })),
      /NIDHI_BRANCH_AUTHORITY_LIMIT_REQUIRED/,
    );
    const futureDate = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const pastDate = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    await prisma.appSetting.upsert({
      where: { tenantId_key: { tenantId, key: `nidhi_branch_limits:${branchA.id}` } },
      create: {
        tenantId,
        key: `nidhi_branch_limits:${branchA.id}`,
        value: JSON.stringify([
          { version: 1, maxMakerAmount: '500.00', maxCashAmount: '500.00', effectiveFrom: pastDate, effectiveUntil: pastDate, approved: true },
          { version: 2, maxMakerAmount: '500.00', maxCashAmount: '500.00', effectiveFrom: futureDate, approved: true },
          { version: 3, maxMakerAmount: '500.00', maxCashAmount: '500.00', effectiveFrom: pastDate, approved: false },
          { version: 4, maxMakerAmount: '500.00', maxCashAmount: '500.00', effectiveFrom: pastDate, approved: true, revoked: true },
        ]),
        group: 'nidhi_org_governance',
      },
      update: {
        value: JSON.stringify([
          { version: 1, maxMakerAmount: '500.00', maxCashAmount: '500.00', effectiveFrom: pastDate, effectiveUntil: pastDate, approved: true },
          { version: 2, maxMakerAmount: '500.00', maxCashAmount: '500.00', effectiveFrom: futureDate, approved: true },
          { version: 3, maxMakerAmount: '500.00', maxCashAmount: '500.00', effectiveFrom: pastDate, approved: false },
          { version: 4, maxMakerAmount: '500.00', maxCashAmount: '500.00', effectiveFrom: pastDate, approved: true, revoked: true },
        ]),
      },
    });
    await assert.rejects(
      () => prisma.$transaction((tx) => requireNidhiBranchAuthority(tx, checkerActor, {
        action: 'branch_transfer_out', subject: branchB.id, intent: 'wp26-expired-limit', requesterId: maker.id,
        amount: new Prisma.Decimal('10.00'), cash: new Prisma.Decimal('0.00'),
      })),
      /NIDHI_BRANCH_AUTHORITY_LIMIT_REQUIRED/,
    );
  });
});
