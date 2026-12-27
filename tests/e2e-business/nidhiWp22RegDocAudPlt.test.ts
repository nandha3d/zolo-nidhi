import { buildSyntheticPolicySourceRegister } from './helpers/policyFixtures';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './helpers/apiClient';
import prisma from '../../lib/db';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import {
  nidhiPostingIntentRef, postNidhiSandboxEventInTx, runNidhiLedgerTransaction,
} from '../../lib/accounting/nidhiLedger';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import { generateNidhiCustomerReportCsv } from '../../lib/nidhi/customerReports';
import { commandRules, type NidhiCommand } from '../../lib/nidhi/policy';
import { approveSandboxPolicyVersion, computeCanonicalPolicyDigest, proposeSandboxPolicyVersion, recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import { approveNidhiStatutoryInput, proposeNidhiStatutoryInput } from '../../lib/nidhi/reports';
import {
  approveDocumentTemplate,
  approveRegulatoryCatalogue,
  completeAccessReview,
  createGrievanceCase,
  evaluateAccessReviewAndBundle,
  evaluatePrivacyDeletionRequest,
  executePrivacyRedaction,
  exportScopedAuditBundle,
  getNidhiStatutoryFilingCalendar,
  logComplianceException,
  manageMemberConsent,
  openSecurityIncident,
  proposeAccessReview,
  proposeDocumentTemplate,
  proposeRegulatoryCatalogue,
  queryNidhiAuditExplorer,
  queueDocumentReminder,
  readGrievanceEvidence,
  readScopedEvidenceArtifact,
  recordBackupRestoreDrill,
  recordStatutoryFilingSrn,
  registerScopedEvidenceArtifact,
  renderApprovedDocumentTemplate,
  resolveComplianceException,
  resolveSecurityIncident,
  runBusinessDateScheduledJob,
  runOpeningBalanceDryRunImport,
  setCompanyOperatingStatus,
  updateGrievanceCase,
  uploadScopedEvidenceArtifact,
} from '../../lib/nidhi/regulatoryGovernanceOps';

test('WP22 REG, DOC, AUD & PLT migrated MySQL suite: regulatory filings, templates, grievances, privacy hold, jobs, backup drill & opening dry-run', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');

  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'WP22 Nidhi Co', slug: 'wp22-nidhi' } });
  await prisma.tenantSubscription.create({
    data: { tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true },
  });
  const checker = await prisma.user.create({
    data: { tenantId, appType, role: 'superadmin', name: 'WP22 Checker', username: 'wp22-checker', phone: '0000001201' },
  });
  const branchA = await prisma.branch.create({
    data: { tenantId, name: 'Branch A', code: 'BR-A', superadminId: checker.id, enabledModules: '["microlending"]' },
  });
  const scope = { tenantId, appType, branchId: branchA.id };
  const maker = await prisma.user.create({
    data: { ...scope, role: 'admin', name: 'WP22 Maker', username: 'wp22-maker', phone: '0000001202' },
  });
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  const today = startOfBusinessDayUtc();
  const todayIso = today.toISOString().slice(0, 10);
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, today));
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  await t.test('REG-002/006/007 & DOC-002/003/005: operating status, SRN, critical exception resolution, templates & grievances', async () => {
    const status = await setCompanyOperatingStatus(checkerActor, {
      operatingStatus: 'REFUSED',
      effectiveDate: todayIso,
      evidenceHash: 'a'.repeat(64),
      notes: 'MCA order places company in servicing-only mode',
    });
    assert.equal(status.servicingOnly, true);

    const filing = await recordStatutoryFilingSrn(checkerActor, {
      formCode: 'NDH-3',
      periodRef: '2026-H1',
      dueDate: todayIso,
      srnNumber: 'SRN-2026-9901',
      filedDate: todayIso,
      evidenceHash: 'b'.repeat(64),
    });
    assert.equal(filing.srnNumber, 'SRN-2026-9901');

    const exc = await logComplianceException(makerActor, {
      exceptionCode: 'EXC-REG-22',
      severity: 'CRITICAL',
      ownerUserId: checker.id,
      dueDate: todayIso,
      description: 'Rule 14 reserve shortfall flagged during audit',
    });
    assert.equal(exc.blocksNewRegulatedActions, true);

    await assert.rejects(
      () =>
        resolveComplianceException(makerActor, {
          exceptionCode: 'EXC-REG-22',
          evidenceHash: 'c'.repeat(64),
          resolutionNote: 'Self-resolution blocked',
        }),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );
    const resolved = await resolveComplianceException(checkerActor, {
      exceptionCode: 'EXC-REG-22',
      evidenceHash: 'c'.repeat(64),
      resolutionNote: 'Unencumbered FD topped up to cover shortfall',
    });
    assert.equal(resolved.status, 'RESOLVED');

    const tpl = await proposeDocumentTemplate(makerActor, {
      templateCode: 'RECEIPT_V1',
      version: 1,
      channel: 'PDF_RECEIPT',
      locale: 'en',
      bodyTemplate: 'Receipt {{receiptRef}} Amount {{amount}}',
      disclosuresIncluded: true,
    });
    assert.equal(tpl.status, 'PENDING_APPROVAL');
    const approvedTpl = await approveDocumentTemplate(checkerActor, { templateCode: 'RECEIPT_V1', version: 1 });
    assert.equal(approvedTpl.status, 'APPROVED');

    const ev = await registerScopedEvidenceArtifact(makerActor, {
      artifactRef: 'KYC-WP22-01',
      mimeType: 'application/pdf',
      sizeBytes: 124000,
      checksumSha256: 'd'.repeat(64),
      legalHold: false,
    });
    assert.equal(ev.artifactRef, 'KYC-WP22-01');

    const customer = await prisma.customer.create({
      data: {
        ...scope,
        customerCode: 'CUST-WP22-1',
        name: 'WP22 Member',
        phone: '9999900022',
        address: 'Chennai',
        status: 'active',
      },
    });
    const grv = await createGrievanceCase(makerActor, {
      ticketRef: 'GRV-WP22-01',
      customerId: customer.id,
      category: 'CALCULATION_DISPUTE',
      description: 'Member requested interest breakdown trace',
    });
    assert.equal(grv.status, 'OPEN');

    await prisma.loan.create({
      data: {
        ...scope,
        loanCode: 'LON-WP22-01',
        customerId: customer.id,
        principal: 10000,
        deduction: 0,
        disbursed: 10000,
        totalPayable: 10000,
        outstandingPrincipal: 10000,
        frequency: 'monthly',
        tenure: 6,
        totalInstalments: 6,
        perInstalment: 1800,
        totalCollected: 0,
        penaltyRate: 0,
        startDate: today,
        status: 'active',
        createdById: maker.id,
      },
    });
    await assert.rejects(
      () => evaluatePrivacyDeletionRequest(checkerActor, customer.id),
      /NIDHI_RETENTION_HOLD_ACTIVE/,
    );
  });

  await t.test('AC-REG-003-01 and AC-REG-006-02: NDH-3 reconciles figures and evidence to the same approved input', async () => {
    const reportCode = 'NDH_3_HALF_YEARLY_WORKPAPER';
    const preview = await generateNidhiCustomerReportCsv(checkerActor, reportCode, todayIso);
    assert.match(preview.csv, /"statutorySourceId",""/);
    assert.match(preview.csv, /"complianceStatus","REVIEW_REQUIRED"/);
    assert.match(preview.csv, /"verifiedByCs","false"/);
    await assert.rejects(() => generateNidhiCustomerReportCsv(makerActor, reportCode, todayIso), /NIDHI_POLICY_CHECKER_REQUIRED/);

    const previousDate = new Date(today.getTime() - 86_400_000).toISOString().slice(0, 10);
    const nextDate = new Date(today.getTime() + 86_400_000).toISOString().slice(0, 10);
    const draft = {
      asOfDate: todayIso,
      effectiveFrom: todayIso,
      effectiveTo: nextDate,
      paidUpEquityShareCapital: '2500000.00',
      netOwnedFunds: '1500000.00',
      approvedReserveReferenceDate: previousDate,
      eligibleUnencumberedReserve: '2500.00',
      npaGrossAmount: '0.00',
      npaProvisionHeld: '0.00',
      evidenceHash: 'e'.repeat(64),
      sourceDocumentRef: 'synthetic-first-document',
      caReviewerId: 'synthetic-ca',
    };
    const first = await proposeNidhiStatutoryInput(makerActor, { ...draft, csReviewerId: 'synthetic-cs-reference' });
    await approveNidhiStatutoryInput(checkerActor, first.id, first.evidenceHash);
    const selected = await proposeNidhiStatutoryInput(makerActor, {
      ...draft,
      asOfDate: previousDate,
      paidUpEquityShareCapital: '2400000.00',
      netOwnedFunds: '1600000.00',
      evidenceHash: 'f'.repeat(64),
      sourceDocumentRef: 'synthetic-reconciled-document',
    });
    await assert.rejects(() => approveNidhiStatutoryInput(checkerActor, selected.id, first.evidenceHash), /NIDHI_STATUTORY_EVIDENCE_MISMATCH/);
    await approveNidhiStatutoryInput(checkerActor, selected.id, selected.evidenceHash);

    const exported = await generateNidhiCustomerReportCsv(checkerActor, reportCode, todayIso);
    assert.ok(exported.csv.includes(`"statutorySourceId","${selected.id}"`));
    assert.ok(exported.csv.includes(`"sourceMeasurementDate","${previousDate}"`));
    assert.ok(exported.csv.includes(`"sourceEvidenceHash","${selected.evidenceHash}"`));
    assert.match(exported.csv, /"sourceDocumentRef","synthetic-reconciled-document"/);
    assert.match(exported.csv, /"csReviewerReferenceRecorded","false"/);
    assert.match(exported.csv, /"partII_paidUpEquity","2400000.00"/);
    assert.match(exported.csv, /"partIII_netOwnedFunds","1600000.00"/);
    assert.match(exported.csv, /"verifiedByCs","false"/);
    assert.match(exported.csv, /"filingClaim","WORKPAPER_ONLY_REQUIRES_CS_FILING"/);
    assert.match(exported.csv, /"statutoryDueDate",""/);
    assert.doesNotMatch(exported.csv, /synthetic-first-document|synthetic-cs-reference/);

    const acknowledgment = {
      formCode: 'NDH-3', periodRef: 'synthetic-wp26-period', srnNumber: 'SYNTHETIC-WP26-SRN',
      dueDate: todayIso, filedDate: todayIso, evidenceHash: '1'.repeat(64), statutoryInputId: selected.id,
    } as const;
    await assert.rejects(() => recordStatutoryFilingSrn(makerActor, acknowledgment), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await assert.rejects(
      () => recordStatutoryFilingSrn(checkerActor, { ...acknowledgment, statutoryInputId: 'missing-statutory-input' }),
      /NIDHI_STATUTORY_INPUT_NOT_FOUND/,
    );
    const uploaded = await recordStatutoryFilingSrn(checkerActor, acknowledgment);
    assert.equal(uploaded.recordingMethod, 'MANUAL_ACKNOWLEDGMENT');
    assert.equal(uploaded.sourceEvidenceHash, selected.evidenceHash);
    assert.equal(uploaded.evidenceHash, acknowledgment.evidenceHash);
    assert.deepEqual(await recordStatutoryFilingSrn(checkerActor, acknowledgment), uploaded);
    await assert.rejects(
      () => recordStatutoryFilingSrn(checkerActor, { ...acknowledgment, srnNumber: 'CONFLICTING-SRN' }),
      /NIDHI_STATUTORY_FILING_CONFLICT/,
    );
    const history = await prisma.auditLog.findMany({
      where: {
        tenantId, entityType: 'statutory_filing', entityId: `NDH-3:${acknowledgment.periodRef}`,
        action: 'NIDHI_STATUTORY_FILING_RECORDED',
      },
    });
    assert.equal(history.length, 1);
    assert.deepEqual(JSON.parse(history[0]?.newValue ?? 'null'), uploaded);
  });

  await t.test('AC-REG-007-01 and AC-REG-007-02: scoped ownership, a ledger hold, and immutable checker resolution', async () => {
    const otherBranch = await prisma.branch.create({
      data: { tenantId, name: 'Branch B', code: 'BR-B', superadminId: checker.id, enabledModules: '["microlending"]' },
    });
    const otherOwner = await prisma.user.create({
      data: {
        ...scope, branchId: otherBranch.id, role: 'admin', name: 'Branch B staff',
        username: 'wp26-reg-b', phone: '0000001203',
      },
    });
    const exception = {
      exceptionCode: 'WP26-REG-007',
      severity: 'CRITICAL',
      ownerUserId: checker.id,
      dueDate: todayIso,
      description: 'Synthetic exception awaiting signed reserve remediation',
    } as const;
    await assert.rejects(() => logComplianceException(checkerActor, exception), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await assert.rejects(
      () => logComplianceException(makerActor, { ...exception, ownerUserId: otherOwner.id }),
      /NIDHI_COMPLIANCE_EXCEPTION_OWNER_NOT_FOUND/,
    );
    await assert.rejects(() => logComplianceException(makerActor, { ...exception, dueDate: 'invalid' }));

    const observedAt = new Date(Date.now() - 60_000);
    const validUntil = new Date(Date.now() + 3_600_000);
    const rules = Object.fromEntries([...new Set([...commandRules.openDeposit, ...commandRules.fundSecuredLoan, ...commandRules.repayLoan])]
      .map((rule) => [rule, 'PASS' as const]));
    const version = await proposeSandboxPolicyVersion(makerActor, {
      versionCode: 'wp26-reg-exception-fixture', legalEntityRef: 'synthetic-company', legalRegime: 'synthetic-only',
      evidenceHash: 'a'.repeat(64), appliesFrom: observedAt, appliesUntil: validUntil,
      sourceRegister: buildSyntheticPolicySourceRegister(),
    });
    await approveSandboxPolicyVersion(checkerActor, version.id, 'b'.repeat(64), { expectedCanonicalDigest: computeCanonicalPolicyDigest(version) });
    type Posting = Parameters<typeof postNidhiSandboxEventInTx>[3];
    async function authorize(draft: Omit<Posting, 'decisionId'>, command: NidhiCommand) {
      const decision = await recordSandboxPolicyDecision(makerActor, {
        decisionRef: nidhiPostingIntentRef(makerActor, matrix, draft),
        subjectRef: draft.subjectRef,
        command,
        facts: {
          ...scope, command, subjectId: draft.subjectRef, ref: draft.sourceRef, policyVersionId: version.id,
          observedAt, validUntil, existingObligation: command === 'repayLoan', rules,
        },
      });
      assert.equal((decision.evaluation as { status: string }).status, 'ALLOW');
      return { ...draft, decisionId: decision.id };
    }
    const bankGl = await prisma.account.findFirstOrThrow({
      where: { tenantId, code: matrix.accounts.bank_account },
    });
    const bank = await prisma.bankAccount.create({
      data: {
        ...scope, name: 'Synthetic WP26 bank', bankName: 'Synthetic',
        accountNo: '0000000001', ledgerAccountId: bankGl.id, openingAsOf: today,
      },
    });
    const bankStatement = await prisma.bankStatement.create({
      data: {
        bankAccountId: bank.id, fileName: 'synthetic.csv', fileFormat: 'csv',
        statementFrom: today, statementTo: today, openingBalance: 0, closingBalance: 25, importedById: maker.id,
      },
    });
    const bankLine = await prisma.bankStatementLine.create({
      data: {
        statementId: bankStatement.id, reference: 'wp26-fd-hold', description: 'Synthetic FD',
        postingDate: today, debit: 0, credit: 125,
      },
    });
    const deposit = await authorize({
      kind: 'fd_receipt', components: { principal: '125' }, businessDate: todayIso, sequence: 1,
      sourceRef: 'wp26-fd-hold', subjectRef: 'wp26-fd', settlementLineId: bankLine.id,
    }, 'openDeposit');
    const loanLine = await prisma.bankStatementLine.create({
      data: {
        statementId: bankStatement.id, reference: 'wp26-loan-hold', description: 'Synthetic loan',
        postingDate: today, debit: 100, credit: 0,
      },
    });
    const funding = await authorize({
      kind: 'loan_funded', components: { principal: '100' }, businessDate: todayIso, sequence: 1,
      sourceRef: 'wp26-loan-hold', subjectRef: 'wp26-loan', settlementLineId: loanLine.id,
    }, 'fundSecuredLoan');
    const repayment = await authorize({
      kind: 'loan_repaid', components: { principal: '5' }, businessDate: todayIso, sequence: 1,
      sourceRef: 'wp26-repayment', subjectRef: 'wp26-existing-loan',
    }, 'repayLoan');
    const post = (input: Posting) =>
      runNidhiLedgerTransaction((tx) => postNidhiSandboxEventInTx(tx, checkerActor, matrix, input));

    const opened = await logComplianceException(makerActor, exception);
    assert.equal(opened.status, 'OPEN');
    assert.equal(opened.severity, 'CRITICAL');
    assert.equal(opened.ownerUserId, checker.id);
    assert.equal(opened.dueDate, todayIso);
    const journalBefore = await prisma.journalEntry.count({ where: scope });
    await assert.rejects(() => post(deposit), /NIDHI_CRITICAL_COMPLIANCE_HOLD/);
    await assert.rejects(() => post(funding), /NIDHI_CRITICAL_COMPLIANCE_HOLD/);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, sourceRef: funding.sourceRef } }), 0);
    assert.equal((await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: loanLine.id } })).matchedJournalLineId, null);
    assert.equal(await prisma.journalEntry.count({ where: scope }), journalBefore);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, sourceRef: deposit.sourceRef } }), 0);
    assert.equal((await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: bankLine.id } })).matchedJournalLineId, null);
    assert.equal((await post(repayment)).event.kind, 'loan_repaid');

    const closure = { exceptionCode: exception.exceptionCode, evidenceHash: 'c'.repeat(64), resolutionNote: 'Synthetic evidence verified' };
    await assert.rejects(
      () => resolveComplianceException({ ...checkerActor, branchId: otherBranch.id }, closure),
      /NIDHI_COMPLIANCE_EXCEPTION_NOT_FOUND/,
    );
    await assert.rejects(() => resolveComplianceException(checkerActor, { ...closure, evidenceHash: 'bad' }));
    const attempt = () => resolveComplianceException(checkerActor, closure);
    const [closed, replayed] = await Promise.all([attempt(), attempt()]);
    assert.deepEqual(replayed, closed);
    assert.equal(closed.status, 'RESOLVED');
    assert.equal(closed.resolvedById, checker.id);
    assert.equal(closed.resolutionEvidenceHash, closure.evidenceHash);
    await assert.rejects(
      () => resolveComplianceException(checkerActor, { ...closure, evidenceHash: 'd'.repeat(64) }),
      /NIDHI_COMPLIANCE_EXCEPTION_RESOLUTION_CONFLICT/,
    );
    assert.equal((await post(deposit)).event.kind, 'fd_receipt');
    assert.equal((await post(funding)).event.kind, 'loan_funded');
    assert.ok((await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: loanLine.id } })).matchedJournalLineId);
    assert.ok((await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: bankLine.id } })).matchedJournalLineId);

    const history = await prisma.auditLog.findMany({
      where: { tenantId, entityType: 'compliance_exception', entityId: exception.exceptionCode },
    });
    assert.equal(history.length, 2);
    const openedLog = history.find(({ action }) => action === 'NIDHI_COMPLIANCE_EXCEPTION_LOGGED');
    const closedLog = history.find(({ action }) => action === 'NIDHI_COMPLIANCE_EXCEPTION_RESOLVED');
    assert.equal(openedLog?.userId, maker.id);
    assert.deepEqual(JSON.parse(openedLog?.newValue ?? 'null'), opened);
    assert.equal(closedLog?.userId, checker.id);
    assert.deepEqual(JSON.parse(closedLog?.oldValue ?? 'null'), { status: 'OPEN' });
    assert.deepEqual(JSON.parse(closedLog?.newValue ?? 'null'), { status: 'RESOLVED', evidenceHash: closure.evidenceHash });
    const saved = await prisma.appSetting.findUniqueOrThrow({
      where: { tenantId_key: { tenantId, key: `nidhi_exc:${exception.exceptionCode}` } },
    });
    assert.deepEqual(JSON.parse(saved.value), closed);
  });

  await t.test('AUD-002/004/005 & PLT-004/005/007: incident, audit bundle, idempotent job, backup drill & opening dry-run', async () => {
    const inc = await openSecurityIncident(checkerActor, {
      incidentRef: 'INC-WP22-01',
      severity: 'SEV2',
      ownerUserId: checker.id,
      summary: 'Repeated failed staff login attempts from external IP',
      containmentAction: 'Rate limiter blocked offending IP range',
    });
    assert.equal(inc.status, 'CONTAINED');

    const bundle = await evaluateAccessReviewAndBundle(checkerActor);
    assert.ok(bundle.usersReviewed >= 2);
    assert.equal(bundle.manifestHash.length, 64);

    const job1 = await runBusinessDateScheduledJob(checkerActor, {
      jobName: 'DAILY_ACCRUAL',
      businessDate: todayIso,
    });
    const job2 = await runBusinessDateScheduledJob(checkerActor, {
      jobName: 'DAILY_ACCRUAL',
      businessDate: todayIso,
    });
    assert.equal(job1.replayed, false);
    assert.equal(job2.replayed, true);
    assert.equal(job1.status, 'COMPLETED');
    assert.ok('counts' in job1);
    assert.equal(job1.counts.checked, 0);
    assert.equal(job1.evidenceHash.length, 64);
    const maturityInput = { jobName: 'MATURITY_SCAN', businessDate: todayIso } as const;
    const maturities = await Promise.allSettled([
      runBusinessDateScheduledJob(makerActor, maturityInput),
      runBusinessDateScheduledJob(makerActor, maturityInput),
    ]);
    const completed = maturities.flatMap((entry) => entry.status === 'fulfilled' ? [entry.value] : []);
    assert.equal(completed.filter((run) => !run.replayed && run.status === 'COMPLETED').length, 1);
    for (const result of maturities) {
      if (result.status === 'rejected') assert.match(String(result.reason), /NIDHI_SCHEDULED_JOB_ALREADY_RUNNING/);
    }
    assert.equal((await runBusinessDateScheduledJob(makerActor, maturityInput)).replayed, true);

    const customer = await prisma.customer.create({
      data: { ...scope, name: 'Scheduled classification fixture', phone: '9999901220', address: 'Chennai', customerCode: 'WP25-REC-1' },
    });
    const priorDue = new Date(today.getTime() - 95 * 86_400_000);
    const loan = await prisma.loan.create({
      data: {
        ...scope, customerId: customer.id, loanCode: 'WP25-JOB-1', startDate: priorDue,
        principal: '100.00', deduction: '0.00', disbursed: '100.00', frequency: 'monthly',
        tenure: 1, perInstalment: '100.00', penaltyRate: '0.00', totalInstalments: 1,
        instalments: { create: { instalmentNo: 1, dueDate: priorDue, dueAmount: '100.00', receivedAmount: '5.00' } },
      },
    });
    const classified = await runBusinessDateScheduledJob(checkerActor, { jobName: 'NPA_CLASSIFY', businessDate: todayIso });
    assert.equal(classified.status, 'COMPLETED');
    assert.ok('counts' in classified);
    assert.equal(classified.counts.checked, 2);
    const classifiedLoan = await prisma.loan.findFirstOrThrow({ where: { ...scope, id: loan.id } });
    assert.equal(classifiedLoan.npaDaysOverdue, 95);
    assert.equal(classifiedLoan.npaStatus, 'SUB_STANDARD');

    const drill = await recordBackupRestoreDrill(checkerActor, {
      drillRef: 'DRILL-2026-12',
      rpoMinutes: 5,
      rtoMinutes: 15,
      ledgerChecksum: 'e'.repeat(64),
    });
    assert.equal(drill.rpoMinutes, 5);
    assert.equal(drill.status, 'REPORTED_UNVERIFIED');

    const dryRun = await runOpeningBalanceDryRunImport(makerActor, [
      { accountCode: '1010', debit: '50000.00', credit: '0.00' },
      { accountCode: '3010', debit: '0.00', credit: '50000.00' },
    ]);
    assert.equal(dryRun.balanced, true);
  });

  await t.test('WP26 REG/DOC/AUD: encrypted evidence, template rendering, consent/reminders, audit explorer, access review, redaction, incident resolution & calendar', async () => {
    const catHash = 'a'.repeat(64);
    await proposeRegulatoryCatalogue(makerActor, {
      versionCode: 'REG-CAT-2026',
      rulesCount: 13,
      sourceCitation: 'Nidhi Rules 2014 (amended 2022)',
      evidenceHash: catHash,
    });
    await assert.rejects(() => approveRegulatoryCatalogue(makerActor, 'REG-CAT-2026', catHash), /NIDHI_POLICY_AUTHORITY_DENIED/);
    const approvedCat = await approveRegulatoryCatalogue(checkerActor, 'REG-CAT-2026', catHash);
    assert.equal(approvedCat.status, 'APPROVED');

    const calendar = await getNidhiStatutoryFilingCalendar(checkerActor, todayIso);
    assert.equal(calendar.length, 4);
    assert.ok(calendar.some((c) => c.formCode === 'NDH-3' && c.status === 'FILED'));

    const docBytes = Buffer.from('%PDF-1.4\n%wp26-doc-evidence');
    const docMeta = await uploadScopedEvidenceArtifact(
      makerActor,
      { artifactRef: 'ART-WP26-1', entityType: 'loan', entityId: 'LN-WP26-1', revision: 'v1', legalHold: true },
      docBytes,
      'application/pdf',
    );
    assert.equal(docMeta.legalHold, true);
    const docRead = await readScopedEvidenceArtifact(checkerActor, 'ART-WP26-1', 'v1');
    assert.deepEqual(docRead.content, docBytes);

    // BUG-04: EICAR malware payload is rejected and quarantined with AuditLog entry
    const eicarPdf = Buffer.from('%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
    await assert.rejects(
      () => uploadScopedEvidenceArtifact(
        makerActor,
        { artifactRef: 'ART-WP26-EICAR', entityType: 'loan', entityId: 'LN-WP26-1', revision: 'v1' },
        eicarPdf,
        'application/pdf',
      ),
      /NIDHI_EVIDENCE_MALWARE_DETECTED/,
    );
    const quarantineRows = await prisma.appSetting.findMany({ where: { tenantId, group: 'nidhi_evidence_quarantine' } });
    assert.equal(quarantineRows.length, 1);
    const quarantineAudit = await prisma.auditLog.findFirst({
      where: { tenantId, action: 'nidhi_evidence_quarantined', entityId: 'ART-WP26-EICAR' },
    });
    assert.ok(quarantineAudit);

    const grvPng = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('wp26-grv-proof')]);
    const updatedGrv = await updateGrievanceCase(checkerActor, {
      ticketRef: 'GRV-WP22-01',
      status: 'RESOLVED',
      note: 'Resolved with encrypted proof',
      evidenceRevision: 'res-v1',
      evidenceContent: grvPng,
      evidenceMimeType: 'image/png',
    });
    assert.equal(updatedGrv.status, 'RESOLVED');
    assert.deepEqual((await readGrievanceEvidence(checkerActor, 'GRV-WP22-01', 'res-v1')).content, grvPng);

    const rendered = await renderApprovedDocumentTemplate(makerActor, {
      templateCode: 'RECEIPT_V1',
      version: 1,
      variables: { receiptRef: 'RCP-WP26-1', amount: '10000.00' },
    });
    assert.match(rendered.output, /RCP-WP26-1/);
    assert.match(rendered.output, /Disclosure:/);

    const consentCust = await prisma.customer.create({
      data: { ...scope, name: 'Privacy Redactable', phone: '9888877777', address: 'Madurai', aadharNumber: '123412341234', pan: 'ABCDE1234F', customerCode: 'WP26-PRIV-1' },
    });
    await assert.rejects(
      () => queueDocumentReminder(makerActor, {
        reminderRef: 'REM-WP26-1',
        customerId: consentCust.id,
        channel: 'SMS',
        templateCode: 'RECEIPT_V1',
        version: 1,
        message: 'Reminder',
      }),
      /NIDHI_CONSENT_REQUIRED/,
    );
    await manageMemberConsent(makerActor, {
      customerId: consentCust.id,
      channel: 'SMS',
      granted: true,
      purpose: 'Statutory account notices',
    });
    const reminder = await queueDocumentReminder(makerActor, {
      reminderRef: 'REM-WP26-1',
      customerId: consentCust.id,
      channel: 'SMS',
      templateCode: 'RECEIPT_V1',
      version: 1,
      message: 'Reminder',
    });
    assert.equal(reminder.status, 'SUPPRESSED_SANDBOX');

    const explorer = await queryNidhiAuditExplorer(checkerActor, { entityType: 'document_reminder' });
    assert.ok(explorer.count >= 1);
    const auditExport = await exportScopedAuditBundle(checkerActor, { limit: 10 });
    assert.match(auditExport.csv, /id,createdAt,userId,action,entityType,entityId/);
    assert.equal(auditExport.manifestHash.length, 64);

    await proposeAccessReview(makerActor, { reviewRef: 'AR-WP26-1', notes: 'Quarterly branch access review' });
    await assert.rejects(() => completeAccessReview(makerActor, 'AR-WP26-1', 'Self complete'), /NIDHI_POLICY_AUTHORITY_DENIED/);
    const completedAr = await completeAccessReview(checkerActor, 'AR-WP26-1', 'Confirmed active staff only');
    assert.equal(completedAr.status, 'COMPLETED');

    await openSecurityIncident(makerActor, {
      incidentRef: 'INC-WP26-01',
      severity: 'SEV2',
      summary: 'Synthetic token anomaly detected in sandbox',
      containmentAction: 'Isolated session token scope',
      ownerUserId: checker.id,
    });
    const resolvedInc = await resolveSecurityIncident(checkerActor, {
      incidentRef: 'INC-WP26-01',
      containmentAction: 'Revoked affected token and rotated secret',
      resolutionNote: 'Confirmed no exfiltration',
      evidenceHash: 'f'.repeat(64),
    });
    assert.equal(resolvedInc.status, 'RESOLVED');

    const redacted = await executePrivacyRedaction(checkerActor, consentCust.id, false);
    assert.equal(redacted.redacted, true);
    const afterRedact = await prisma.customer.findUniqueOrThrow({ where: { id: consentCust.id } });
    assert.match(afterRedact.name, /^REDACTED-/);
    assert.equal(afterRedact.aadharNumber, null);
    assert.equal(afterRedact.pan, null);
  });

  await t.test('AC-DOC-003-02: a newly approved template preserves the previously issued rendering', async () => {
    const templateCode = 'RECEIPT_V1';
    const variables = { receiptRef: 'receipt-original', amount: '10000.00' };
    const original = await renderApprovedDocumentTemplate(makerActor, { templateCode, version: 1, variables });
    await proposeDocumentTemplate(makerActor, {
      templateCode, version: 2, channel: 'PDF_RECEIPT', locale: 'en',
      bodyTemplate: 'Revised receipt {{receiptRef}}. Total {{amount}}.',
      disclosuresIncluded: true,
    });
    await assert.rejects(
      renderApprovedDocumentTemplate(makerActor, { templateCode, version: 2, variables }),
      /NIDHI_TEMPLATE_NOT_APPROVED/,
    );
    await approveDocumentTemplate(checkerActor, { templateCode, version: 2 });
    const revised = await renderApprovedDocumentTemplate(makerActor, { templateCode, version: 2, variables });
    assert.notEqual(revised.contentHash, original.contentHash);
    assert.deepEqual(await renderApprovedDocumentTemplate(makerActor, { templateCode, version: 1, variables }), original);
  });
});
