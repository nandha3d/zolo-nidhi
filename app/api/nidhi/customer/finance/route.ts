import { z } from 'zod';
import { fail, ok } from '@/lib/api/v1-envelope';
import { runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { approveNidhiPeriodChange, requestNidhiPeriodChange } from '@/lib/accounting/nidhiLedgerControls';
import {
  approveNidhiFyCarryForward,
  approveNidhiManualVoucher,
  createCoaAccountSchema,
  createNidhiCoaAccount,
  deactivateNidhiCoaAccount,
  proposeNidhiManualVoucher,
  proposeVoucherSchema,
  rejectNidhiManualVoucher,
  requestNidhiFyCarryForward,
  runAutoSubledgerReconciliation,
} from '@/lib/accounting/nidhiManualVoucher';
import { formatStatementCsv } from '@/lib/accounting/nidhiStatements';
import { runNidhiDepositAccrualBatch } from '@/lib/nidhi/deposits/accrualBatch';
import {
  buildDepositCalculationTrace,
  buildLoanCalculationTrace,
  buildPreviewDepositTerms,
  evaluateWithholdingTrace,
} from '@/lib/nidhi/deposits/calculationTrace';
import { generateTallyLedgersXml, TallyExportLimitError } from '@/lib/accounting/tallyExport';
import { buildNidhiReportFilename } from '@/lib/nidhi/reportFilename';
import { buildCsvDownloadResponse, buildPdfFromCsvResponse, humanizeReportTitle } from '@/lib/nidhi/reportResponse';
import { depositTerms } from '@/lib/nidhi/deposits/terms';
import prisma from '@/lib/db';
import { buildSandboxLedgerMatrixSummary } from '@/lib/nidhi/activation';
import { nidhiEvidenceHash, nidhiReference } from '@/lib/nidhi/approvalIntent';
import {
  exportNidhiBankPayoutFile,
  exportNidhiTallyManifest,
  tallyManifestInputSchema,
  updateNidhiTallyCompanyName,
} from '@/lib/nidhi/banking/bankReconciliation';
import { quoteNidhiBankSplit, returnNidhiBankSplit, settleNidhiBankSplit } from '@/lib/nidhi/banking/bankSplitSettlement';
import {
  approveBankAccountRegistration,
  approveBankReconciliationClose,
  manualMatchBankStatementLine,
  proposeBankAccountRegistration,
  proposeBankReconciliationClose,
} from '@/lib/nidhi/banking/bankGovernance';
import {
  bankAccountRegisterSchema,
  bankReconCloseSchema,
  manualBankMatchSchema,
} from '@/lib/nidhi/paymentsTellerBankRules';
import {
  confirmNidhiSyntheticStatement, previewNidhiSyntheticStatement, stageNidhiSyntheticStatement, syntheticBankStatementInput,
} from '@/lib/nidhi/banking/syntheticStatements';
import { getNidhiCustomerFinanceData, readNidhiCustomerAccountJournal } from '@/lib/nidhi/customerFinance';
import { getNidhiCustomerReportAuthority, getNidhiCustomerReportDate } from '@/lib/nidhi/customerGovernance';
import { generateNidhiCustomerReportCsv } from '@/lib/nidhi/customerReports';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import { markWorkflowExecuted, resolveDecisionIdForOperation, resolveServerEvidenceHash } from '@/lib/nidhi/workflowOrchestrator';
import { getNidhiCustomerProfile } from '@/lib/nidhi/edition';
import {
  approveNidhiPayoutBatch,
  approveNidhiWithholdingPolicy,
  confirmNidhiPayoutAttemptInTx,
  createNidhiPayoutBatch,
  createNidhiPayoutRetryBatch,
  createPayoutBatchSchema,
  previewNidhiPeriodicPayouts,
  proposeNidhiWithholdingPolicy,
  recordNidhiPayoutOutcome,
  recordNidhiPayoutReturnInTx,
  withholdingPolicyInputSchema,
} from '@/lib/nidhi/payouts/payoutEngine';

const JOURNAL_INPUT_CLIENT_ERRORS = new Set([
  'INVALID_JOURNAL_LINES',
  'INVALID_JOURNAL_AMOUNT',
  'INVALID_JOURNAL_SIDES',
  'JOURNAL_TOTAL_OVERFLOW',
  'UNBALANCED_JOURNAL',
  'JOURNAL_REVERSAL_SCOPE_MISMATCH',
  'JOURNAL_NOT_REVERSIBLE',
  'JOURNAL_SOURCE_TOTAL_MISMATCH',
]);

const commandSchema = z.discriminatedUnion('command', [
  z.object({ command: z.literal('previewSyntheticStatement'), statement: syntheticBankStatementInput }).strict(),
  z.object({ command: z.literal('stageSyntheticStatement'), statement: syntheticBankStatementInput, expectedHash: nidhiEvidenceHash }).strict(),
  z.object({ command: z.literal('confirmSyntheticStatement'), statementId: nidhiReference, expectedHash: nidhiEvidenceHash }).strict(),
  z.object({
    command: z.literal('requestPeriodChange'), periodKey: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    action: z.enum(['close', 'reopen']), reason: z.string().trim().min(2).max(500),
  }).strict(),
  z.object({
    command: z.literal('approvePeriodChange'), periodKey: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    action: z.enum(['close', 'reopen']), approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('exportBankPayout'),
    payoutBatchId: nidhiReference,
    payoutType: z.literal('DIVIDEND').optional(),
  }).strict(),
  z.object({
    command: z.literal('exportTallyManifest'),
    manifest: tallyManifestInputSchema,
  }).strict(),
  z.object({
    command: z.literal('updateTallySettings'),
    tallyCompanyName: z.string().trim().max(160),
  }).strict(),
  z.object({
    command: z.literal('proposeWithholdingPolicy'),
    policy: withholdingPolicyInputSchema.omit({ evidenceHash: true }).extend({
      evidenceHash: nidhiEvidenceHash.optional(),
    }),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveWithholdingPolicy'),
    policyId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('previewPeriodicPayouts'),
    businessDate: z.iso.date(),
    cutoffDate: z.iso.date(),
  }).strict(),
  z.object({
    command: z.literal('createPayoutBatch'),
    batch: createPayoutBatchSchema,
  }).strict(),
  z.object({
    command: z.literal('approvePayoutBatch'),
    batchId: nidhiReference,
    expectedPayloadHash: nidhiEvidenceHash.optional(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    payoutType: z.literal('DIVIDEND').optional(),
  }).strict(),
  z.object({
    command: z.literal('confirmPayoutAttempt'),
    attemptId: nidhiReference,
    businessDate: z.iso.date(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    settlementLineId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('recordPayoutOutcome'),
    attemptId: nidhiReference,
    result: z.enum(['UNKNOWN', 'FAILED']),
    observedOn: z.iso.date(),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('recordPayoutReturn'),
    attemptId: nidhiReference,
    businessDate: z.iso.date(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    settlementLineId: nidhiReference,
    reason: z.string().trim().min(2).max(255),
  }).strict(),
  z.object({
    command: z.literal('createPayoutRetryBatch'),
    failedAttemptId: nidhiReference,
    batchKey: nidhiReference,
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    command: z.literal('quoteBankSplit'),
    bankLineId: nidhiReference,
    attemptIds: z.array(nidhiReference).min(2).max(500),
  }).strict(),
  z.object({
    command: z.literal('settleBankSplit'),
    bankLineId: nidhiReference,
    attemptIds: z.array(nidhiReference).min(2).max(500),
    approvalDecisionId: nidhiReference.optional(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('returnBankSplit'),
    eventId: z.uuid(),
    businessDate: z.iso.date(),
    settlementLineId: nidhiReference,
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('createCoaAccount'),
    account: createCoaAccountSchema,
  }).strict(),
  z.object({
    command: z.literal('deactivateCoaAccount'),
    accountId: nidhiReference,
    reason: z.string().trim().min(2).max(240),
  }).strict(),
  z.object({
    command: z.literal('proposeManualVoucher'),
    voucher: proposeVoucherSchema.extend({ evidenceHash: nidhiEvidenceHash.optional() }),
  }).strict(),
  z.object({
    command: z.literal('approveManualVoucher'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('rejectManualVoucher'),
    approvalId: nidhiReference,
    reason: z.string().trim().min(2).max(500),
  }).strict(),
  z.object({
    command: z.literal('runSubledgerReconciliation'),
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    command: z.literal('requestFyCarryForward'),
    fiscalYear: z.string().regex(/^FY\d{4}-\d{2}$/),
    reason: z.string().trim().min(2).max(500),
  }).strict(),
  z.object({
    command: z.literal('approveFyCarryForward'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('runDepositAccrualBatch'),
    through: z.iso.date(),
    dryRun: z.boolean().optional(),
    accountDecisions: z.record(nidhiReference, nidhiReference).optional(),
  }).strict(),
  z.discriminatedUnion('traceKind', [
    z.object({
      command: z.literal('previewCalculationTrace'),
      traceKind: z.literal('DEPOSIT'),
      terms: depositTerms.optional(),
      annualRate: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/).optional(),
      calculation: z.enum(['COMPOUND_QUARTERLY_ACTUAL_365', 'SIMPLE_ACTUAL_365', 'SIMPLE_EQUAL_MONTHS']).optional(),
      openedOn: z.iso.date(),
      tenureMonths: z.number().int().min(1).max(120),
      amount: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/),
      subjectRef: z.string().trim().max(64).optional(),
    }).strict(),
    z.object({
      command: z.literal('previewCalculationTrace'),
      traceKind: z.literal('LOAN_REDUCING_BALANCE'),
      principal: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/),
      annualRatePct: z.number().min(0).max(50),
      tenureMonths: z.number().int().min(1).max(120),
      startDate: z.iso.date(),
      subjectRef: z.string().trim().max(64).optional(),
    }).strict(),
    z.object({
      command: z.literal('previewCalculationTrace'),
      traceKind: z.literal('WITHHOLDING_TDS'),
      grossAmount: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/),
      priorGross: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/).optional(),
      priorTax: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/).optional(),
      thresholdAmount: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/),
      ratePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
      missingPanRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
      hasValidPan: z.boolean(),
      declaration15G15HVerified: z.boolean().optional(),
      rounding: z.enum(['HALF_UP', 'HALF_EVEN']).optional(),
      subjectRef: z.string().trim().max(64).optional(),
    }).strict(),
  ]),
  bankAccountRegisterSchema.extend({
    command: z.literal('proposeBankAccount'),
    ownershipEvidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({ command: z.literal('approveBankAccount'), accountId: nidhiReference }).strict(),
  manualBankMatchSchema.extend({ command: z.literal('manualMatchBankLine') }).strict(),
  bankReconCloseSchema.extend({
    command: z.literal('proposeReconClose'),
    evidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({ command: z.literal('approveReconClose'), reconId: z.string().trim().min(3).max(160) }).strict(),
]);

const MAKER_COMMANDS = new Set([
  'proposeWithholdingPolicy', 'createPayoutBatch', 'createPayoutRetryBatch', 'quoteBankSplit',
  'previewSyntheticStatement', 'stageSyntheticStatement', 'requestPeriodChange',
  'createCoaAccount', 'proposeManualVoucher', 'requestFyCarryForward',
  'proposeBankAccount', 'proposeReconClose',
]);
const READ_COMMANDS = new Set(['previewPeriodicPayouts', 'previewCalculationTrace']);

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const artifact = query.get('artifact');
  const format = query.get('format');
  const reportCode = query.get('report')?.trim() || null;
  const branchParam = query.get('branchId') ?? query.get('branch');
  const result = await getNidhiCustomerWorkspace(
    request.headers.get('x-branch-id') ?? (artifact || format === 'csv' || format === 'pdf' || reportCode || query.has('accountId') ? branchParam : null) ?? undefined,
  );
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  if (artifact !== null) {
    if (result.workspace.financialAuthority.reviewer !== 'checker') {
      return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    }
    const branchCode = result.workspace.activeBranch.code ?? result.workspace.activeBranch.name;
    const today = result.workspace.businessDate;
    if (artifact === 'tally-ledgers') {
      const xml = await generateTallyLedgersXml(result.staff.tenantId);
      const filename = buildNidhiReportFilename({ reportKey: 'tally-ledgers', branchCode, asOf: today, ext: 'xml' });
      return withNoStore(new Response(xml, {
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'X-Content-Type-Options': 'nosniff',
        },
      }));
    }
    const id = nidhiReference.safeParse(query.get('id'));
    if (!id.success || (artifact !== 'bank' && artifact !== 'tally')) {
      return withNoStore(fail('NIDHI_FINANCE_COMMAND_INVALID', 400));
    }
    const { tenantId, appType, branchId } = result.staff;
    const where = { id: id.data, tenantId, appType, branchId };
    const bank = artifact === 'bank';
    const payload = bank
      ? (await prisma.nidhiBankExportBatch.findFirst({ where, select: { artifactBody: true } }))?.artifactBody
      : (await prisma.nidhiTallyExportManifest.findFirst({ where, select: { xmlPayload: true } }))?.xmlPayload;
    if (payload == null) return withNoStore(fail('NIDHI_EXPORT_NOT_FOUND', 404));
    const filename = buildNidhiReportFilename({
      reportKey: bank ? 'bank-payout' : 'tally-vouchers',
      entityRef: id.data.slice(-8),
      branchCode,
      asOf: today,
      ext: bank ? 'txt' : 'xml',
    });
    return withNoStore(new Response(payload, {
      headers: {
        'Content-Type': bank ? 'text/plain; charset=utf-8' : 'application/xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'X-Content-Type-Options': 'nosniff',
      },
    }));
  }

  const asOf = getNidhiCustomerReportDate(query.get('asOf'), result.workspace.businessDate);
  if (!asOf) return withNoStore(fail('NIDHI_GOVERNANCE_DATE_INVALID', 400));
  if (query.has('accountId')) {
    if (!(await getNidhiCustomerReportAuthority(result.staff)).branch) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    const input = z.object({ accountId: nidhiReference, cursor: nidhiReference.nullable() }).safeParse({
      accountId: query.get('accountId'), cursor: query.get('cursor'),
    });
    if (!input.success) return withNoStore(fail('NIDHI_FINANCE_COMMAND_INVALID', 400));
    try {
      return withNoStore(ok(await readNidhiCustomerAccountJournal(result.staff, input.data.accountId, asOf, input.data.cursor ?? undefined)));
    } catch (error) {
      if (error instanceof Error && error.message === 'NIDHI_JOURNAL_CURSOR_INVALID') return withNoStore(fail(error.message, 404));
      throw error;
    }
  }
  if (format === 'csv' || format === 'pdf' || reportCode !== null) {
    if (!(await getNidhiCustomerReportAuthority(result.staff)).branch) {
      return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    }
    const branchCode = result.workspace.activeBranch.code ?? result.workspace.activeBranch.name;
    const branchLabel = `${result.workspace.activeBranch.name}${result.workspace.activeBranch.code ? ` (${result.workspace.activeBranch.code})` : ''}`;
    const stmt = query.get('statement');
    if (stmt === 'tb' || stmt === 'pl' || stmt === 'bs' || stmt === 'cashbook') {
      const data = await getNidhiCustomerFinanceData(result.staff, asOf);
      const useConsolidated = query.get('consolidated') === '1';
      if (useConsolidated && !data.consolidatedStatements) {
        return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      }
      const targetStatements = useConsolidated && data.consolidatedStatements ? data.consolidatedStatements : data.statements;
      const profile = getNidhiCustomerProfile();
      const mode = profile?.workspace === 'hosted_demo' ? `hosted_demo:${profile.demoMode}` : (profile?.workspace ?? 'sandbox');
      const { csv } = formatStatementCsv(stmt, targetStatements, { demoWatermark: true, mode, asOf });
      const stmtSlugMap = { tb: 'trial-balance', pl: 'profit-and-loss', bs: 'balance-sheet', cashbook: 'cash-bank-book' } as const;
      const stmtTitleMap = { tb: 'Trial Balance', pl: 'Profit & Loss Statement', bs: 'Balance Sheet', cashbook: 'Cash & Bank Book' } as const;
      const uniqueCsvName = buildNidhiReportFilename({
        reportKey: `${stmtSlugMap[stmt]}${useConsolidated ? '-consolidated' : ''}`,
        branchCode,
        asOf,
        ext: 'csv',
      });
      if (format === 'pdf') {
        return buildPdfFromCsvResponse({
          csv,
          csvFilename: uniqueCsvName,
          reportTitle: `${stmtTitleMap[stmt]}${useConsolidated ? ' (Consolidated)' : ''}`,
          reportCode: stmt.toUpperCase(),
          companyName: result.workspace.companyName,
          branchLabel,
          branchCode,
          asOfDate: asOf,
        });
      }
      return buildCsvDownloadResponse(csv, uniqueCsvName);
    }
    try {
      const effectiveCode = reportCode ?? 'GL_TRIAL_BALANCE_AND_REC';
      const { csv, filename } = await generateNidhiCustomerReportCsv(
        result.staff,
        effectiveCode,
        asOf,
      );
      const uniqueCsvName = buildNidhiReportFilename({
        reportKey: effectiveCode.toLowerCase(),
        branchCode,
        asOf,
        ext: 'csv',
      });
      if (format === 'pdf') {
        return buildPdfFromCsvResponse({
          csv,
          csvFilename: uniqueCsvName || filename,
          reportTitle: humanizeReportTitle(effectiveCode),
          reportCode: effectiveCode,
          companyName: result.workspace.companyName,
          branchLabel,
          branchCode,
          asOfDate: asOf,
        });
      }
      return buildCsvDownloadResponse(csv, uniqueCsvName || filename);
    } catch (error) {
      const code = error instanceof Error ? error.message : 'NIDHI_REPORT_FAILED';
      if (code === 'NIDHI_REPORT_NOT_FOUND') return withNoStore(fail(code, 404));
      if (code === 'NIDHI_REPORT_HISTORICAL_UNAVAILABLE') return withNoStore(fail(code, 400));
      if (code.startsWith('NIDHI_POLICY_')) return withNoStore(fail(code, 403));
      return withNoStore(fail('NIDHI_REPORT_EXPORT_FAILED', 400));
    }
  }

  return withNoStore(ok(await getNidhiCustomerFinanceData(result.staff, asOf)));
}

export async function POST(request: Request) {
  const profile = getNidhiCustomerProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (
    request.headers.get('origin') !== profile.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    return withNoStore(fail('NIDHI_POLICY_ORIGIN_DENIED', 403));
  }

  const result = await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return withNoStore(fail('NIDHI_FINANCE_COMMAND_INVALID', 400));
  try {
    await assertNidhiCustomerMutationAllowed(result, parsed.data.command);
  } catch {
    return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
  }

  const input = parsed.data;
  const reviewer = result.workspace.financialAuthority.reviewer;
  if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
  if (!READ_COMMANDS.has(input.command)) {
    const expected = MAKER_COMMANDS.has(input.command) ? 'maker' : 'checker';
    if (reviewer !== expected) {
      return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    }
  }

  try {
    const actor = result.staff;
    if (input.command === 'requestPeriodChange') {
      const change = await requestNidhiPeriodChange(actor, input.periodKey, input.action, input.reason);
      return withNoStore(ok({ id: change.id, status: change.status }));
    }
    if (input.command === 'approvePeriodChange') {
      if (!(await getNidhiCustomerReportAuthority(actor)).company) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      const change = await approveNidhiPeriodChange(actor, input.periodKey, input.action, input.approvalId);
      return withNoStore(ok({ id: change.id, status: change.status }));
    }
    if (input.command === 'previewSyntheticStatement') {
      return withNoStore(ok(await previewNidhiSyntheticStatement(actor, input.statement)));
    }
    if (input.command === 'stageSyntheticStatement' || input.command === 'confirmSyntheticStatement') {
      const statement = input.command === 'stageSyntheticStatement'
        ? await stageNidhiSyntheticStatement(actor, input.statement, input.expectedHash)
        : await confirmNidhiSyntheticStatement(actor, input.statementId, input.expectedHash);
      return withNoStore(ok({ id: statement.id, status: statement.status, fileHash: statement.fileHash }));
    }
    const { matrix } = buildSandboxLedgerMatrixSummary();

    if (input.command === 'exportBankPayout') {
      const exported = await exportNidhiBankPayoutFile(actor, input.payoutBatchId, input.payoutType);
      return withNoStore(ok({ batchId: exported.payoutBatchId, fileHash: exported.fileHash }));
    }
    if (input.command === 'exportTallyManifest') {
      const manifest = await exportNidhiTallyManifest(actor, input.manifest);
      return withNoStore(ok({
        manifestId: manifest.id,
        fileHash: manifest.fileHash,
        voucherCount: manifest.voucherCount,
        totalDebit: manifest.totalDebit.toFixed(2),
        totalCredit: manifest.totalCredit.toFixed(2),
      }));
    }
    if (input.command === 'updateTallySettings') {
      const updated = await updateNidhiTallyCompanyName(actor, input.tallyCompanyName);
      return withNoStore(ok({ tallyCompanyName: updated.tallyCompanyName }));
    }
    if (input.command === 'proposeWithholdingPolicy') {
      const evidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: input.policy.evidenceHash,
        evidenceArtifactId: input.evidenceArtifactId,
        fallbackPayload: input.policy,
      });
      const policy = await proposeNidhiWithholdingPolicy(actor, { ...input.policy, evidenceHash });
      return withNoStore(ok({ id: policy.id, policyCode: policy.policyCode }));
    }
    if (input.command === 'approveWithholdingPolicy') {
      if (!(await getNidhiCustomerReportAuthority(actor)).company) {
        return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      }
      const policy = await approveNidhiWithholdingPolicy(actor, input.policyId);
      return withNoStore(ok({ id: policy.id, approvedAt: policy.approvedAt }));
    }
    if (input.command === 'previewPeriodicPayouts') {
      return withNoStore(ok(await previewNidhiPeriodicPayouts(actor, {
        cutoffDate: input.cutoffDate,
        limit: 50,
      })));
    }
    if (input.command === 'createPayoutBatch') {
      const batch = await createNidhiPayoutBatch(actor, input.batch);
      return withNoStore(ok({ id: batch.id, batchKey: batch.batchKey, status: batch.status }));
    }
    if (input.command === 'approvePayoutBatch') {
      const batchRow = !input.expectedPayloadHash
        ? await prisma.nidhiPayoutBatch.findFirst({
            where: { id: input.batchId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
            select: { payloadHash: true },
          })
        : null;
      const expectedPayloadHash = input.expectedPayloadHash ?? batchRow?.payloadHash ?? '';
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: input.workflowRequestId,
        operationKind: 'approvePayoutBatch',
        subjectRef: input.batchId,
      });
      const batch = await approveNidhiPayoutBatch(
        actor,
        input.batchId,
        expectedPayloadHash,
        decisionId,
        input.payoutType,
      );
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'approvePayoutBatch',
        subjectRef: input.batchId,
      });
      return withNoStore(ok({ id: batch.id, status: batch.status }));
    }
    if (input.command === 'confirmPayoutAttempt') {
      const { command: _cmd, workflowRequestId, decisionId: rawDecisionId, ...rest } = input;
      void _cmd;
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDecisionId,
        workflowRequestId,
        operationKind: 'confirmPayoutAttempt',
        expectedTarget: { attemptId: rest.attemptId },
      });
      const attempt = await runNidhiLedgerTransaction((tx) =>
        confirmNidhiPayoutAttemptInTx(tx, actor, matrix, { ...rest, decisionId }),
      );
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'confirmPayoutAttempt',
        subjectRef: rest.attemptId,
        financialEventId: attempt.financialEventId,
      });
      return withNoStore(ok({ id: attempt.id, status: attempt.status, eventId: attempt.financialEventId }));
    }
    if (input.command === 'recordPayoutOutcome') {
      const { command: _cmd, workflowRequestId, evidenceArtifactId, evidenceHash: rawHash, decisionId: rawDecisionId, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: rawHash,
        evidenceArtifactId,
        fallbackPayload: rest,
      });
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDecisionId,
        workflowRequestId,
        operationKind: 'recordPayoutOutcome',
        subjectRef: rest.attemptId,
      });
      const outcome = await recordNidhiPayoutOutcome(actor, { ...rest, evidenceHash, decisionId });
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'recordPayoutOutcome',
        subjectRef: rest.attemptId,
      });
      return withNoStore(ok({ id: outcome.id, result: outcome.result }));
    }
    if (input.command === 'recordPayoutReturn') {
      const { command: _cmd, workflowRequestId, decisionId: rawDecisionId, ...rest } = input;
      void _cmd;
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDecisionId,
        workflowRequestId,
        operationKind: 'reverseEvent',
      });
      const attempt = await runNidhiLedgerTransaction((tx) =>
        recordNidhiPayoutReturnInTx(tx, actor, { ...rest, decisionId }),
      );
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'reverseEvent',
        subjectRef: rest.attemptId,
        financialEventId: attempt.reversalEventId,
      });
      return withNoStore(ok({ id: attempt.id, status: attempt.status, reversalEventId: attempt.reversalEventId }));
    }
    if (input.command === 'createPayoutRetryBatch') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      const batch = await createNidhiPayoutRetryBatch(actor, rest);
      return withNoStore(ok({ id: batch.id, batchKey: batch.batchKey, status: batch.status }));
    }
    if (input.command === 'quoteBankSplit') {
      return withNoStore(ok(await quoteNidhiBankSplit(actor, {
        bankLineId: input.bankLineId, attemptIds: input.attemptIds,
      })));
    }
    if (input.command === 'settleBankSplit') {
      const { command: _cmd, workflowRequestId, approvalDecisionId: rawApprovalDec, decisionId: rawDec, ...rest } = input;
      void _cmd;
      const approvalDecisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawApprovalDec,
        workflowRequestId,
        operationKind: 'bankSplitSettle',
        expectedTarget: { bankLineId: rest.bankLineId },
      });
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDec,
        operationKind: 'bankSplitSettle',
        expectedTarget: { bankLineId: rest.bankLineId },
      });
      const settled = await settleNidhiBankSplit(actor, matrix, { ...rest, approvalDecisionId, decisionId });
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: approvalDecisionId,
        operationKind: 'bankSplitSettle',
        subjectRef: rest.bankLineId,
      });
      return withNoStore(ok(settled));
    }
    if (input.command === 'createCoaAccount') {
      const account = await createNidhiCoaAccount(actor, input.account);
      return withNoStore(ok({ id: account.id, code: account.code, name: account.name }));
    }
    if (input.command === 'deactivateCoaAccount') {
      const account = await deactivateNidhiCoaAccount(actor, input.accountId, input.reason);
      return withNoStore(ok({ id: account.id, isActive: account.isActive }));
    }
    if (input.command === 'proposeManualVoucher') {
      const evidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: input.voucher.evidenceHash,
        fallbackPayload: input.voucher,
      });
      return withNoStore(ok(await proposeNidhiManualVoucher(actor, { ...input.voucher, evidenceHash })));
    }
    if (input.command === 'approveManualVoucher') {
      const approved = await approveNidhiManualVoucher(actor, input.approvalId);
      return withNoStore(ok({ approvalId: approved.approval.id, entryId: approved.entry.id, status: approved.entry.status, replayed: approved.replayed }));
    }
    if (input.command === 'rejectManualVoucher') {
      const rejected = await rejectNidhiManualVoucher(actor, input.approvalId, input.reason);
      return withNoStore(ok({ approvalId: rejected.id, status: rejected.status }));
    }
    if (input.command === 'runSubledgerReconciliation') {
      return withNoStore(ok(await runAutoSubledgerReconciliation(actor, input.businessDate)));
    }
    if (input.command === 'requestFyCarryForward') {
      const req = await requestNidhiFyCarryForward(actor, input.fiscalYear, input.reason);
      return withNoStore(ok({ approvalId: req.id, fiscalYear: req.entityId, status: req.status }));
    }
    if (input.command === 'approveFyCarryForward') {
      return withNoStore(ok(await approveNidhiFyCarryForward(actor, input.approvalId)));
    }
    if (input.command === 'runDepositAccrualBatch') {
      return withNoStore(ok(await runNidhiDepositAccrualBatch(actor, matrix, {
        through: input.through,
        dryRun: input.dryRun,
        accountDecisions: input.accountDecisions,
      })));
    }
    if (input.command === 'previewCalculationTrace') {
      if (input.traceKind === 'DEPOSIT') {
        const resolvedTerms = input.terms ?? (
          input.annualRate && input.calculation
            ? buildPreviewDepositTerms({ annualRate: input.annualRate, calculation: input.calculation })
            : null
        );
        if (!resolvedTerms) return withNoStore(fail('NIDHI_FINANCE_COMMAND_INVALID', 400));
        return withNoStore(ok(buildDepositCalculationTrace(resolvedTerms, {
          openedOn: input.openedOn,
          tenureMonths: input.tenureMonths,
          amount: input.amount,
          subjectRef: input.subjectRef,
        })));
      }
      if (input.traceKind === 'LOAN_REDUCING_BALANCE') {
        return withNoStore(ok(buildLoanCalculationTrace({
          principal: input.principal,
          annualRatePct: input.annualRatePct,
          tenureMonths: input.tenureMonths,
          startDate: input.startDate,
          subjectRef: input.subjectRef,
        })));
      }
      return withNoStore(ok(evaluateWithholdingTrace(input)));
    }
    if (input.command === 'proposeBankAccount') {
      const { command: _cmd, ownershipEvidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const ownershipEvidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: rawHash,
        fallbackPayload: rest,
      });
      return withNoStore(ok(await proposeBankAccountRegistration(actor, { ...rest, ownershipEvidenceHash })));
    }
    if (input.command === 'approveBankAccount') {
      return withNoStore(ok(await approveBankAccountRegistration(actor, input.accountId)));
    }
    if (input.command === 'manualMatchBankLine') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await manualMatchBankStatementLine(actor, rest)));
    }
    if (input.command === 'proposeReconClose') {
      const { command: _cmd, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: rawHash,
        fallbackPayload: rest,
      });
      return withNoStore(ok(await proposeBankReconciliationClose(actor, { ...rest, evidenceHash })));
    }
    if (input.command === 'approveReconClose') {
      return withNoStore(ok(await approveBankReconciliationClose(actor, input.reconId)));
    }
    const { command: _cmd, workflowRequestId, decisionId: rawDecisionId, ...returnRest } = input;
    void _cmd;
    const decisionId = await resolveDecisionIdForOperation(actor, {
      decisionId: rawDecisionId,
      workflowRequestId,
      operationKind: 'reverseEvent',
      expectedTarget: { originalEventId: returnRest.eventId },
    });
    const returned = await returnNidhiBankSplit(actor, { ...returnRest, decisionId });
    await markWorkflowExecuted(actor, {
      requestId: workflowRequestId,
      policyDecisionId: decisionId,
      operationKind: 'reverseEvent',
      subjectRef: returnRest.eventId,
    });
    return withNoStore(ok(returned));
  } catch (err) {
    if (err instanceof TallyExportLimitError) {
      return withNoStore(fail(err.message, 413));
    }
    if (err instanceof z.ZodError) {
      return withNoStore(fail('NIDHI_FINANCE_COMMAND_INVALID', 400));
    }
    const code = err instanceof Error ? err.message : '';
    if (JOURNAL_INPUT_CLIENT_ERRORS.has(code)) {
      return withNoStore(fail(code, 400));
    }
    return withNoStore(code.startsWith('NIDHI_') ? fail(code, 400) : fail('NIDHI_FINANCE_COMMAND_FAILED', 500));
  }
}
