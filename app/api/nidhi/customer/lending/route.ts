import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { formatBusinessDate } from '@/lib/businessTime';
import { readLoanSecurity } from '@/lib/nidhi/loanSecurity';
import { z } from 'zod';
import { canonicalLoanSchemePreviewInput, previewCanonicalLoanScheme } from '@/lib/nidhi/loanSchemePreview';
import { loanV2Acceptance } from '@/lib/nidhi/loanV2Contract';
import {
  isNidhiLoanV2AccrualAccountingEnabled,
  isNidhiLoanV2CashChannelEnabled,
  isNidhiLoanV2ChequeChannelEnabled,
  isNidhiLoanV2PenaltiesEnabled,
  isNidhiLoanV2PortalChannelEnabled,
  isNidhiLoanV2UpiChannelEnabled,
} from '@/lib/features';
import {
  computeAccrualReceiptRecognition,
  computeLoanV2AccrualDelta,
  postLoanV2InterestAccrualInTx,
} from '@/lib/nidhi/loanV2Accrual';
import { generateLoanV2ExposureReport } from '@/lib/nidhi/loanV2ExposureReport';
import {
  assessLoanV2ChargeInTx,
  listLoanChargeObligationsInTx,
  previewLoanV2PenaltyAssessment,
  settleLoanV2ChargesInTx,
  waiveLoanV2ChargeInTx,
} from '@/lib/nidhi/loanV2Penalties';
import { readLoanV2OriginationReadinessInTx, resolveDraftGeneration } from '@/lib/nidhi/loanV2Readiness';
import {
  claimAndPostPaymentIntentInTx,
  createPaymentIntentSchema,
  createQuotedPaymentIntentInTx,
  recordIntentApprovalDecisionInTx,
  releaseExpiredPaymentIntentInTx,
  submitPaymentIntentInTx,
} from '@/lib/nidhi/paymentIntents';
import { executeV2LoanPayment, executeV2LoanReturn, loanV2PaymentExecutionInput, loanV2PaymentInput, loanV2ReturnInput,
  quoteV2LoanPayment, quoteV2LoanReturn, resolveV2LoanReceiptMatrix } from '@/lib/nidhi/loanV2Servicing';
import { approveV2LoanRestructure, loanRestructureInput, loanRestructureReviewInput, proposeV2LoanRestructure } from '@/lib/nidhi/loanV2Restructure';
import { executeV2LoanTranche, loanV2TrancheExecuteInput, loanV2TrancheQuoteInput, quoteV2LoanTranche } from '@/lib/nidhi/loanV2Tranches';
import { fail, ok } from '@/lib/api/v1-envelope';
import prisma from '@/lib/db';
import { buildSandboxLedgerMatrixSummary } from '@/lib/nidhi/activation';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from '@/lib/nidhi/approvalIntent';
import { getNidhiCustomerLendingData, getNidhiLoanTimelineDetail } from '@/lib/nidhi/customerLending';
import { formatCsvRows, withNidhiDemoCsvWatermark } from '@/lib/nidhi/demoGuards';
import { buildNidhiReportFilename } from '@/lib/nidhi/reportFilename';
import { buildCsvDownloadResponse, buildPdfReportResponse } from '@/lib/nidhi/reportResponse';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import { markWorkflowExecuted, resolveDecisionIdForOperation, resolveServerEvidenceHash } from '@/lib/nidhi/workflowOrchestrator';
import { getNidhiCustomerProfile } from '@/lib/nidhi/edition';
import {
  approveCollateralDisposal,
  approveCollateralRelease,
  intakeGoldOrSilverAppraisal,
  intakePropertyCollateral,
  moveCollateralPacket,
  proposeCollateralDisposal,
  proposeCollateralRelease,
  readCollateralEvidence,
  reportCustodyDiscrepancy,
  revalueCollateral,
  uploadCollateralEvidence,
  acceptCollateralDualCustody,
  verifyLoanSecurity,
} from '@/lib/nidhi/collateralCustody';
import { NIDHI_EVIDENCE_MAX_BYTES } from '@/lib/nidhi/regulatoryDocRules';
import {
  approveNidhiLendingPolicyTerms,
  executeLoanForeclosureQuote,
  fundNidhiSecuredLoanInTx,
  generateLoanClosureCertificate,
  proposeLoanWriteOff,
  proposeNidhiLendingPolicyTerms,
  quoteLoanForeclosure,
  quoteNidhiSecuredLoanFromServer,
  sanctionNidhiSecuredLoanInTx,
  settleNidhiSecuredLoanInTx,
  approveLoanWriteOff,
} from '@/lib/nidhi/lending';
import {
  collateralDisposalSchema,
  goldAppraisalSchema,
  nidhiUpperRef,
  propertyCollateralSchema,
} from '@/lib/nidhi/lendingLifecycleRules';
import {
  approveNidhiLoanReschedule,
  getNidhiLoanRescheduleHistory,
  loanRescheduleSchema,
  proposeNidhiLoanReschedule,
} from '@/lib/nidhi/loanReschedules';
import {
  canonicalLoanSchemeDraftInputSchema,
  saveCanonicalLoanSchemeDraft,
  reviewCanonicalLoanScheme,
} from '@/lib/nidhi/loanSchemes';

const collateralClassSchema = z.enum(['GOLD', 'PROPERTY', 'FD_LIEN']);

const discriminatedCommandSchema = z.discriminatedUnion('command', [
  z.object({ command: z.literal('exposureReport'), asOfDate: z.iso.date() }).strict(),
  z.object({
    command: z.literal('originationReadiness'),
    businessDate: z.iso.date(),
    collateralClass: collateralClassSchema.optional(),
  }).strict(),
  z.object({
    command: z.literal('previewLoanV2Accrual'),
    loanId: nidhiReference,
    cutoffDate: z.iso.date(),
    periodStart: z.iso.date(),
    periodEnd: z.iso.date(),
    basis: z.enum(['ACCRUAL_RECEIVABLE', 'DIRECT_INCOME']),
    sequence: z.number().int().positive(),
    cumulativeEligibleInterest: nidhiMoney,
    previouslyRecognizedInterest: nidhiMoney,
    isPeriodOpen: z.boolean(),
    isNpaSuspended: z.boolean(),
    principalApplied: nidhiMoney.optional(),
    interestApplied: nidhiMoney.optional(),
    alreadyAccruedReceivable: nidhiMoney.optional(),
  }).strict(),
  z.object({
    command: z.literal('postLoanV2InterestAccrual'),
    loanId: nidhiReference,
    cutoffDate: z.iso.date(),
    periodStart: z.iso.date(),
    periodEnd: z.iso.date(),
    basis: z.enum(['ACCRUAL_RECEIVABLE', 'DIRECT_INCOME']),
    sequence: z.number().int().positive(),
    cumulativeEligibleInterest: nidhiMoney,
    previouslyRecognizedInterest: nidhiMoney,
    isPeriodOpen: z.boolean(),
    isNpaSuspended: z.boolean(),
    sourceRef: nidhiReference,
    decisionId: nidhiReference,
    allowNegativeReversal: z.boolean().optional(),
  }).strict(),
  z.object({
    command: z.literal('previewLoanV2Charges'),
    loanId: nidhiReference,
    chargeKind: z.enum(['PENALTY', 'FEE']),
    sourceRuleRef: nidhiReference,
    basisAmount: nidhiMoney,
    rawChargeAmount: nidhiMoney,
    daysPastDue: z.number().int().nonnegative(),
    valueDate: z.iso.date(),
    policy: z.object({
      authorized: z.boolean(),
      graceDays: z.number().int().nonnegative(),
      maxCapAmount: nidhiMoney.nullable(),
      accountingBasis: z.enum(['ACCRUAL_RECEIVABLE', 'DIRECT_INCOME']),
      allowWaiver: z.boolean(),
    }).strict(),
  }).strict(),
  z.object({
    command: z.literal('assessLoanV2Charge'),
    loanId: nidhiReference,
    chargeKind: z.enum(['PENALTY', 'FEE']),
    sourceRuleRef: nidhiReference,
    basisAmount: nidhiMoney,
    rawChargeAmount: nidhiMoney,
    daysPastDue: z.number().int().nonnegative(),
    valueDate: z.iso.date(),
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    decisionId: nidhiReference,
    idempotencyKey: nidhiReference,
    policy: z.object({
      authorized: z.boolean(),
      graceDays: z.number().int().nonnegative(),
      maxCapAmount: nidhiMoney.nullable(),
      accountingBasis: z.enum(['ACCRUAL_RECEIVABLE', 'DIRECT_INCOME']),
      allowWaiver: z.boolean(),
    }).strict(),
  }).strict(),
  z.object({
    command: z.literal('settleLoanV2Charges'),
    loanId: nidhiReference,
    eventId: nidhiReference,
    receiptId: nidhiReference.nullable().optional(),
    grossChargeBudget: nidhiMoney,
    accountingBasis: z.enum(['ACCRUAL_RECEIVABLE', 'DIRECT_INCOME']),
    idempotencyKeyPrefix: nidhiReference,
    selections: z.array(z.object({
      obligationId: nidhiReference,
      expectedVersion: z.number().int().positive(),
      amount: nidhiMoney,
    }).strict()).min(1),
  }).strict(),
  z.object({
    command: z.literal('waiveLoanV2Charge'),
    obligationId: nidhiReference,
    expectedVersion: z.number().int().positive(),
    waiverAmount: nidhiMoney,
    makerId: nidhiReference,
    decisionId: nidhiReference,
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    businessDate: z.iso.date(),
    idempotencyKey: nidhiReference,
    accountingBasis: z.enum(['ACCRUAL_RECEIVABLE', 'DIRECT_INCOME']),
    allowWaiver: z.boolean(),
  }).strict(),
  z.object({
    command: z.literal('quoteLoanV2PaymentIntent'),
    input: createPaymentIntentSchema,
  }).strict(),
  z.object({
    command: z.literal('submitLoanV2PaymentIntent'),
    intentId: nidhiReference,
    expectedQuoteHash: nidhiEvidenceHash,
  }).strict(),
  z.object({
    command: z.literal('approveLoanV2PaymentIntent'),
    intentId: nidhiReference,
    action: z.enum(['APPROVE', 'RETURN', 'REJECT', 'CANCEL']),
    decisionId: nidhiReference.optional(),
    expectedQuoteHash: nidhiEvidenceHash,
    businessDate: z.iso.date(),
    reason: z.string().trim().max(500).optional(),
  }).strict(),
  z.object({
    command: z.literal('postLoanV2PaymentIntent'),
    intentId: nidhiReference,
    paymentEvidenceId: nidhiReference,
    postingKind: z.enum([
      'loan_v2_bank_receipt',
      'loan_v2_direct_bank_receipt',
      'loan_v2_upi_receipt',
      'loan_v2_cheque_receipt',
      'loan_v2_branch_cash_receipt',
      'loan_v2_agent_cash_receipt',
      'loan_v2_accrual_bank_receipt',
      'loan_v2_accrual_upi_receipt',
      'loan_v2_accrual_cheque_receipt',
      'loan_v2_accrual_branch_cash_receipt',
      'loan_v2_accrual_agent_cash_receipt',
    ]),
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    loanV2QuoteHash: nidhiEvidenceHash,
    settlementLineId: nidhiReference.optional(),
    expected: z.object({
      amount: nidhiMoney,
      valueDate: z.iso.date(),
      quoteHash: nidhiEvidenceHash,
      policyVersionId: nidhiReference.nullable(),
      matrixHash: nidhiEvidenceHash,
      contractHash: nidhiEvidenceHash,
      lastEffectiveSequence: z.number().int().nonnegative(),
    }).strict(),
    components: z.record(z.string(), nidhiMoney),
  }).strict(),
  z.object({
    command: z.literal('releaseExpiredPaymentIntent'),
    intentId: nidhiReference,
  }).strict(),
  z.object({ command: z.literal('quoteV2LoanPayment'), input: loanV2PaymentInput, settlementLineId: nidhiReference.optional() }).strict(),
  z.object({ command: z.literal('executeV2LoanPayment'),
    input: loanV2PaymentExecutionInput.omit({ decisionId: true }),
    decisionId: nidhiReference.optional(), workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({ command: z.literal('quoteV2LoanReturn'), input: loanV2ReturnInput }).strict(),
  z.object({ command: z.literal('executeV2LoanReturn'), input: loanV2ReturnInput,
    decisionId: nidhiReference.optional(), workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({ command: z.literal('quoteV2LoanTranche'), input: loanV2TrancheQuoteInput }).strict(),
  z.object({ command: z.literal('executeV2LoanTranche'),
    input: loanV2TrancheExecuteInput.omit({ decisionId: true }),
    decisionId: nidhiReference.optional(), workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('quoteLoan'),
    customerId: nidhiReference,
    collateralClass: collateralClassSchema,
    collateralId: nidhiUpperRef,
    requestedPrincipal: nidhiMoney,
    tenureMonths: z.number().int().positive().max(120),
    annualRatePct: z.number().nonnegative().max(50).optional(),
    schemeVersionId: nidhiReference.optional(),
    startDate: z.iso.date().optional(),
  }).strict(),
  z.object({
    command: z.literal('proposeTerms'),
    policyVersionId: nidhiReference,
    collateralClass: collateralClassSchema,
    maxLtvPct: nidhiMoney,
    maxTenureMonths: z.number().int().positive().max(120),
    maxRateSpreadPct: nidhiMoney,
    memberExposureCap: nidhiMoney,
    maxValuationAgeDays: z.number().int().positive().max(365),
    maxRescheduleShiftDays: z.int32().positive().optional(),
    requireFirstNamedJointHolder: z.boolean().optional(),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveTerms'),
    termsId: nidhiReference,
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('sanctionLoan'),
    loanCode: nidhiUpperRef,
    customerId: nidhiReference,
    collateralClass: collateralClassSchema,
    collateralId: nidhiUpperRef,
    requestedPrincipal: nidhiMoney,
    tenureMonths: z.number().int().positive().max(120),
    annualRatePct: z.number().nonnegative().max(50),
    startDate: z.iso.date(),
    lendingTermsId: nidhiReference,
    policyVersionId: nidhiReference,
    v2: loanV2Acceptance.optional(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('fundLoan'),
    loanId: nidhiReference,
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    businessDate: z.iso.date(),
    fundingDecisionId: nidhiReference.optional(),
    ledgerDecisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    fundingWorkflowRequestId: nidhiReference.optional(),
    ledgerWorkflowRequestId: nidhiReference.optional(),
    settlementLineId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('settleLoan'),
    loanId: nidhiReference,
    closureDecisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('quoteForeclosure'),
    loanId: nidhiReference,
    asOfDate: z.iso.date(),
    accruedInterest: nidhiMoney.default('0.00'),
    permittedCharges: nidhiMoney.default('0.00'),
  }).strict(),
  z.object({
    command: z.literal('executeForeclosure'),
    loanId: nidhiReference,
    asOfDate: z.iso.date(),
    accruedInterest: nidhiMoney.default('0.00'),
    permittedCharges: nidhiMoney.default('0.00'),
    quoteHash: nidhiEvidenceHash,
    paymentMode: z.enum(['BANK_TRANSFER', 'CASH', 'INTERNAL_ADJUSTMENT']).default('BANK_TRANSFER'),
    evidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    command: z.literal('getClosureCertificate'),
    loanId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('proposeWriteOff'),
    loanId: nidhiReference,
    reason: z.string().trim().min(5).max(500),
    boardResolutionRef: nidhiUpperRef,
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveWriteOff'),
    approvalId: nidhiReference,
  }).strict(),
  loanRescheduleSchema.extend({
    command: z.literal('proposeLoanReschedule'),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  loanRestructureInput.extend({ command: z.literal('proposeV2LoanRestructure') }),
  loanRestructureReviewInput.extend({ command: z.literal('approveV2LoanRestructure') }),
  z.object({
    command: z.literal('approveLoanReschedule'),
    approvalId: nidhiReference,
    expectedHash: nidhiEvidenceHash.optional(),
  }).strict(),
  goldAppraisalSchema.safeExtend({ command: z.literal('intakeGoldCollateral') }).strict(),
  z.object({ command: z.literal('verifyLoanSecurity'), barcode: nidhiUpperRef,
    revision: z.string().trim().min(1).max(64) }).strict(),
  propertyCollateralSchema.extend({
    command: z.literal('intakePropertyCollateral'),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('acceptDualCustody'),
    barcode: nidhiUpperRef,
  }).strict(),
  z.object({
    command: z.literal('moveCustodyPacket'),
    barcode: nidhiUpperRef,
    fromLocation: z.string().trim().min(2).max(120),
    toLocation: z.string().trim().min(2).max(120),
    reason: z.string().trim().min(3).max(255),
  }).strict(),
  z.object({
    command: z.literal('reportCustodyDiscrepancy'),
    barcode: nidhiUpperRef,
    expectedLocation: z.string().trim().min(2).max(120),
    actualLocation: z.string().trim().min(2).max(120),
    details: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('revalueCollateral'),
    barcode: nidhiUpperRef,
    newMarketValue: nidhiMoney,
    loanOutstandingPrincipal: nidhiMoney,
    source: z.string().trim().min(2).max(120),
    evidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    command: z.literal('proposeCollateralRelease'),
    barcode: nidhiUpperRef,
    loanId: nidhiReference,
    recipientName: z.string().trim().min(2).max(120),
    recipientIdProof: z.string().trim().min(4).max(80),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveCollateralRelease'),
    approvalId: nidhiReference,
  }).strict(),
  collateralDisposalSchema.extend({
    command: z.literal('proposeCollateralDisposal'),
    barcode: nidhiUpperRef,
  }).strict(),
  z.object({
    command: z.literal('approveCollateralDisposal'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('saveLoanApplicationDraft'),
    draftId: nidhiReference.optional(),
    loanCode: nidhiUpperRef,
    customerId: nidhiReference,
    collateralClass: collateralClassSchema,
    requestedPrincipal: nidhiMoney,
    tenureMonths: z.number().int().positive().max(120),
    annualRatePct: z.number().nonnegative().max(50),
    purpose: z.string().trim().max(240).optional(),
    generation: z.enum(['LEGACY', 'LOAN_V2']).optional(),
    schemeVersionId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('attachCollateralToLoanDraft'),
    draftId: nidhiReference,
    collateralClass: collateralClassSchema,
    collateralId: nidhiUpperRef,
  }).strict(),
  z.object({
    command: z.literal('saveCanonicalLoanSchemeDraft'),
    draftId: nidhiReference.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    scheme: canonicalLoanSchemeDraftInputSchema,
  }).strict(),
  z.object({ command: z.literal('previewCanonicalLoanScheme'), input: canonicalLoanSchemePreviewInput }).strict(),
  z.object({
    command: z.literal('reviewCanonicalLoanScheme'),
    schemeVersionId: nidhiReference,
    decision: z.enum(['SUBMIT', 'APPROVE', 'RETURN', 'REJECT', 'RETIRE']),
    reason: z.string().trim().max(255).optional(),
  }).strict(),
]);

const commandSchema = discriminatedCommandSchema;

const READ_COMMANDS = new Set([
  'exposureReport',
  'originationReadiness',
  'previewLoanV2Accrual',
  'previewLoanV2Charges',
  'quoteLoanV2PaymentIntent',
  'previewCanonicalLoanScheme',
  'quoteLoan',
  'quoteForeclosure',
  'quoteV2LoanPayment',
  'quoteV2LoanReturn',
  'quoteV2LoanTranche',
  'getClosureCertificate',
]);
const MAKER_COMMANDS = new Set([
  'quoteLoan',
  'submitLoanV2PaymentIntent',
  'proposeTerms',
  'intakeGoldCollateral',
  'intakePropertyCollateral',
  'proposeWriteOff',
  'proposeLoanReschedule',
  'proposeV2LoanRestructure',
  'proposeCollateralRelease',
  'proposeCollateralDisposal',
  'saveLoanApplicationDraft',
  'attachCollateralToLoanDraft',
  'saveCanonicalLoanSchemeDraft',
]);

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

export async function GET(request: Request) {
  const result = await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  const search = new URL(request.url).searchParams;
  if (search.get('evidenceCategory') === 'COLLATERAL') {
    if (!result.workspace.financialAuthority.reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    const subjectRef = nidhiUpperRef.safeParse(search.get('subjectRef'));
    const revision = z.string().trim().min(1).max(64).safeParse(search.get('revision'));
    if (!subjectRef.success || !revision.success) return withNoStore(fail('NIDHI_LOAN_COMMAND_INVALID', 400));
    try {
      const { content, mimeType, extension } = await readCollateralEvidence(result.staff, subjectRef.data, revision.data);
      return withNoStore(new Response(new Uint8Array(content), {
        headers: {
          'Content-Type': mimeType,
          'Content-Disposition': `attachment; filename="collateral-evidence.${extension}"`,
          'X-Content-Type-Options': 'nosniff',
        },
      }));
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'NIDHI_EVIDENCE_NOT_FOUND') return withNoStore(fail(code, 404));
      if (code === 'NIDHI_POLICY_AUTHORITY_DENIED') return withNoStore(fail(code, 403));
      return withNoStore(fail('NIDHI_EVIDENCE_READ_FAILED', 500));
    }
  }
  const historyId = search.get('scheduleHistoryLoanId');
  if (historyId !== null) {
    if (!result.workspace.financialAuthority.reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    const parsed = nidhiReference.safeParse(historyId);
    if (!parsed.success) return withNoStore(fail('NIDHI_LOAN_COMMAND_INVALID', 400));
    try {
      return withNoStore(ok(await getNidhiLoanRescheduleHistory(result.staff, parsed.data)));
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'NIDHI_LOAN_NOT_FOUND') return withNoStore(fail(code, 404));
      if (code === 'NIDHI_POLICY_AUTHORITY_DENIED') return withNoStore(fail(code, 403));
      return withNoStore(fail('NIDHI_LOAN_COMMAND_FAILED', 500));
    }
  }

  const loanId = search.get('loanId');
  if (loanId !== null) {
    const parsed = nidhiReference.safeParse(loanId);
    if (!parsed.success) return withNoStore(fail('NIDHI_LOAN_COMMAND_INVALID', 400));
    const format = search.get('format');
    const asOf = search.get('asOf') && /^\d{4}-\d{2}-\d{2}$/.test(search.get('asOf')!)
      ? search.get('asOf')!
      : result.workspace.businessDate;
    try {
      const detail = await getNidhiLoanTimelineDetail(result.staff, parsed.data, asOf);
      const branchCode = result.workspace.activeBranch.code ?? result.workspace.activeBranch.name;
      const branchLabel = `${result.workspace.activeBranch.name}${result.workspace.activeBranch.code ? ` (${result.workspace.activeBranch.code})` : ''}`;

      if (format === 'csv') {
        const headers = ['Date', 'Event', 'Reference', 'Disbursed', 'Paid', 'Interest Accrued', 'Principal Balance', 'Cumulative Disbursed', 'Cumulative Interest', 'Accumulated Due', 'Status'];
        const rows = detail.timeline.map((r) => [
          r.date, r.label, r.reference, r.depositAmount, r.withdrawalAmount, r.interestAmount, r.principalBalance, r.cumulativeDeposited, r.cumulativeInterest, r.accumulatedBalance, r.status,
        ]);
        const csv = withNidhiDemoCsvWatermark(formatCsvRows(headers, rows), { mode: result.workspace.mode, asOf });
        const filename = buildNidhiReportFilename({
          reportKey: 'loan-timeline',
          memberRef: detail.member.memberNumber,
          entityRef: detail.loan.loanCode,
          branchCode,
          asOf,
          ext: 'csv',
        });
        return buildCsvDownloadResponse(csv, filename);
      }

      if (format === 'pdf') {
        const m = detail.metrics;
        return buildPdfReportResponse({
          companyName: result.workspace.companyName,
          branchLabel,
          reportTitle: 'Secured Loan Complete Timeline & Statement',
          reportCode: detail.loan.loanCode,
          asOfDate: asOf,
          generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC',
          watermarkLabel: 'SANDBOX DEMO',
          orientation: 'landscape',
          metaPairs: [
            { label: 'Member Number', value: detail.member.memberNumber },
            { label: 'Member Name', value: detail.member.name },
            { label: 'Rate / Tenure', value: `${detail.loan.interestRate}% p.a. / ${detail.loan.tenureMonths} Months` },
            { label: 'Start → Maturity', value: `${detail.loan.startDate} → ${detail.loan.maturityDate}` },
            { label: 'Collateral Class', value: detail.collateral.class },
            { label: 'Collateral Ref', value: detail.collateral.reference },
            { label: 'Assessed Value', value: `₹${detail.collateral.assessedValue}` },
            { label: 'Status / NPA', value: `${detail.loan.status.toUpperCase()} (${detail.loan.npaBucket})` },
          ],
          kpis: [
            { label: 'Disbursed Till Date', value: `₹${m.totalDisbursedTillDate}` },
            { label: 'Interest Accrued Till Date', value: `₹${m.calculatedInterestTillDate}`, sub: `Paid: ₹${m.interestPaidTillDate}` },
            { label: 'Total Repaid Till Date', value: `₹${m.totalPaidTillDate}`, sub: `Principal: ₹${m.principalPaidTillDate}` },
            { label: 'Total Accumulated Due', value: `₹${m.totalAccumulatedDueTillDate}`, sub: `Outstanding P: ₹${m.outstandingPrincipal}` },
          ],
          sections: [
            {
              title: 'Chronological Loan Timeline',
              subtitle: `${detail.timeline.length} entries`,
              columns: [
                { label: 'Date', weight: 0.9 },
                { label: 'Event / Description', weight: 2.3 },
                { label: 'Ref', weight: 1.0 },
                { label: 'Disbursed', align: 'right', weight: 0.95 },
                { label: 'Paid', align: 'right', weight: 0.85 },
                { label: 'Interest', align: 'right', weight: 0.85 },
                { label: 'Principal Bal.', align: 'right', weight: 1.0 },
                { label: 'Cum. Interest', align: 'right', weight: 0.95 },
                { label: 'Accum. Due', align: 'right', weight: 1.0 },
                { label: 'Status', weight: 0.8 },
              ],
              rows: detail.timeline.map((r) => [
                r.date, r.label, r.reference, r.depositAmount, r.withdrawalAmount, r.interestAmount, r.principalBalance, r.cumulativeInterest, r.accumulatedBalance, r.status,
              ]),
            },
            {
              title: 'Repayment Schedule (Instalments)',
              subtitle: `${detail.instalments.length} instalment(s)`,
              columns: [
                { label: '#', weight: 0.4 },
                { label: 'Due Date', weight: 0.95 },
                { label: 'Principal Due', align: 'right', weight: 1.0 },
                { label: 'Interest Due', align: 'right', weight: 1.0 },
                { label: 'Total Due', align: 'right', weight: 1.0 },
                { label: 'Paid', align: 'right', weight: 1.0 },
                { label: 'Balance', align: 'right', weight: 1.0 },
                { label: 'Status', weight: 0.85 },
              ],
              rows: detail.instalments.map((inst) => [
                String(inst.instalmentNo), inst.dueDate, inst.principalDue, inst.interestDue, inst.amountDue, inst.amountPaid, inst.balanceDue, inst.status,
              ]),
            },
          ],
        }, {
          reportKey: 'loan-timeline',
          memberRef: detail.member.memberNumber,
          entityRef: detail.loan.loanCode,
          branchCode,
          asOf,
        });
      }

      return withNoStore(ok(detail));
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'NIDHI_LOAN_NOT_FOUND') return withNoStore(fail(code, 404));
      return withNoStore(fail('NIDHI_LOAN_COMMAND_FAILED', 500));
    }
  }

  return withNoStore(ok(await getNidhiCustomerLendingData(result.staff)));
}

export async function POST(request: Request) {
  const live = bankSession();
  const profile = live ? {origin: process.env.NIDHI_MANUAL_ORIGIN} : getNidhiCustomerProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  const contentType = request.headers.get('content-type') ?? '';
  const mediaType = contentType.split(';')[0].trim();
  if (
    request.headers.get('origin') !== profile.origin ||
    (mediaType !== 'application/json' && mediaType !== 'multipart/form-data')
  ) {
    return withNoStore(fail('NIDHI_POLICY_ORIGIN_DENIED', 403));
  }

  const result = live ? { status:'ready' as const, staff:live.actor,
    workspace:{isReadOnlyViewer:false,financialAuthority:{ reviewer:live.reviewer }} } : await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  if (mediaType === 'multipart/form-data') {
    try {
      await assertNidhiCustomerMutationAllowed(result, 'uploadCollateralEvidence');
    } catch {
      return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
    }
    if (result.workspace.financialAuthority.reviewer !== 'maker') {
      return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    }
    try {
      if (Number(request.headers.get('content-length')) > NIDHI_EVIDENCE_MAX_BYTES) {
        return withNoStore(fail('NIDHI_EVIDENCE_SIZE_INVALID', 413));
      }
      const form = await request.formData();
      const barcode = nidhiUpperRef.parse(form.get('barcode'));
      const revision = z.string().trim().min(1).max(64).parse(form.get('revision'));
      const proof = form.get('proof');
      if (!(proof instanceof File)) return withNoStore(fail('NIDHI_LOAN_COMMAND_INVALID', 400));
      const stored = await uploadCollateralEvidence(
        result.staff,
        barcode,
        revision,
        Buffer.from(await proof.arrayBuffer()),
        proof.type,
      );
      return withNoStore(ok({ barcode, revision, checksumSha256: stored.checksumSha256 }));
    } catch (error) {
      const code = error instanceof Error ? error.message : 'NIDHI_EVIDENCE_UPLOAD_FAILED';
      if (code === 'NIDHI_EVIDENCE_SIZE_INVALID') return withNoStore(fail(code, 413));
      if (code === 'NIDHI_EVIDENCE_REVISION_CONFLICT') return withNoStore(fail(code, 409));
      return withNoStore(fail(code.startsWith('NIDHI_') ? code : 'NIDHI_EVIDENCE_UPLOAD_FAILED', 400));
    }
  }

  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return withNoStore(fail('NIDHI_LOAN_COMMAND_INVALID', 400));
  try {
    await assertNidhiCustomerMutationAllowed(result, parsed.data.command);
  } catch {
    return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
  }

  const input = parsed.data;
  if (live && live.command !== input.command) return withNoStore(fail('NIDHI_SCOPE_DENIED',403));
  const role = result.workspace.financialAuthority.reviewer;
  if (READ_COMMANDS.has(input.command)) {
    if (!role) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
  } else if (input.command === 'reviewCanonicalLoanScheme') {
    const expectedRole = input.decision === 'SUBMIT' ? 'maker' : 'checker';
    if (role !== expectedRole) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
  } else if (role !== (MAKER_COMMANDS.has(input.command) ? 'maker' : 'checker')) {
    return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
  }

  try {
    const actor = result.staff;
    if (input.command === 'exposureReport') {
      return withNoStore(ok(await generateLoanV2ExposureReport(actor, input.asOfDate)));
    }
    if (input.command === 'originationReadiness') {
      const readiness = await prisma.$transaction((tx) =>
        readLoanV2OriginationReadinessInTx(tx, actor, input.businessDate, input.collateralClass),
      );
      return withNoStore(ok(readiness));
    }
    if (input.command === 'previewLoanV2Accrual') {
      if (!(await isNidhiLoanV2AccrualAccountingEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_ACCRUAL_DISABLED', 403));
      }
      const plan = computeLoanV2AccrualDelta(input);
      const recognition =
        input.principalApplied !== undefined &&
        input.interestApplied !== undefined &&
        input.alreadyAccruedReceivable !== undefined
          ? computeAccrualReceiptRecognition({
              principalApplied: input.principalApplied,
              interestApplied: input.interestApplied,
              alreadyAccruedReceivable: input.alreadyAccruedReceivable,
              basis: input.basis,
            })
          : null;
      return withNoStore(ok({ plan, recognition }));
    }
    if (input.command === 'postLoanV2InterestAccrual') {
      if (!(await isNidhiLoanV2AccrualAccountingEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_ACCRUAL_DISABLED', 403));
      }
      const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;
      const posted = await prisma.$transaction(async (tx) => {
        const approvedMatrix = await resolveV2LoanReceiptMatrix(tx, actor, matrix);
        return postLoanV2InterestAccrualInTx(tx, actor, approvedMatrix, {
          ...input,
          calculationTrace: { source: 'api_post_loan_v2_accrual', cutoffDate: input.cutoffDate, basis: input.basis },
        });
      });
      return withNoStore(ok(posted));
    }
    if (input.command === 'previewLoanV2Charges') {
      if (!(await isNidhiLoanV2PenaltiesEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_PENALTIES_DISABLED', 403));
      }
      const obligations = await prisma.$transaction((tx) =>
        listLoanChargeObligationsInTx(tx, actor, input.loanId),
      );
      const preview = previewLoanV2PenaltyAssessment({
        ...input,
        existingSourceRuleRefs: obligations.map((o) => o.sourceRuleRef),
      });
      return withNoStore(ok({ preview, obligations }));
    }
    if (input.command === 'assessLoanV2Charge') {
      if (!(await isNidhiLoanV2PenaltiesEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_PENALTIES_DISABLED', 403));
      }
      const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;
      const assessed = await prisma.$transaction((tx) => assessLoanV2ChargeInTx(tx, actor, matrix, input));
      return withNoStore(ok(assessed));
    }
    if (input.command === 'settleLoanV2Charges') {
      if (!(await isNidhiLoanV2PenaltiesEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_PENALTIES_DISABLED', 403));
      }
      const settled = await prisma.$transaction((tx) => settleLoanV2ChargesInTx(tx, actor, input));
      return withNoStore(ok(settled));
    }
    if (input.command === 'waiveLoanV2Charge') {
      if (!(await isNidhiLoanV2PenaltiesEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_PENALTIES_DISABLED', 403));
      }
      const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;
      const waived = await prisma.$transaction((tx) =>
        waiveLoanV2ChargeInTx(tx, actor, matrix, {
          ...input,
          policy: { allowWaiver: input.allowWaiver },
        }),
      );
      return withNoStore(ok(waived));
    }
    if (input.command === 'quoteLoanV2PaymentIntent') {
      const ch = input.input.channel;
      if (ch === 'UPI' && !(await isNidhiLoanV2UpiChannelEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_CHANNEL_DISABLED', 403));
      }
      if ((ch === 'BRANCH_CASH' || ch === 'AGENT_CASH') && !(await isNidhiLoanV2CashChannelEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_CHANNEL_DISABLED', 403));
      }
      if (ch === 'CHEQUE' && !(await isNidhiLoanV2ChequeChannelEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_CHANNEL_DISABLED', 403));
      }
      if (ch === 'PORTAL_INITIATED' && !(await isNidhiLoanV2PortalChannelEnabled(actor.tenantId))) {
        return withNoStore(fail('NIDHI_LOAN_V2_CHANNEL_DISABLED', 403));
      }
      const created = await prisma.$transaction((tx) => createQuotedPaymentIntentInTx(tx, actor, input.input));
      return withNoStore(ok(created));
    }
    if (input.command === 'submitLoanV2PaymentIntent') {
      const submitted = await prisma.$transaction((tx) =>
        submitPaymentIntentInTx(tx, actor, { intentId: input.intentId, expectedQuoteHash: input.expectedQuoteHash }),
      );
      return withNoStore(ok(submitted));
    }
    if (input.command === 'approveLoanV2PaymentIntent') {
      const decided = await prisma.$transaction((tx) =>
        recordIntentApprovalDecisionInTx(tx, actor, {
          intentId: input.intentId,
          action: input.action,
          decisionId: input.decisionId,
          expectedQuoteHash: input.expectedQuoteHash,
          businessDate: input.businessDate,
          reason: input.reason,
        }),
      );
      return withNoStore(ok(decided));
    }
    if (input.command === 'postLoanV2PaymentIntent') {
      const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;
      const posted = await prisma.$transaction(async (tx) => {
        const approvedMatrix = await resolveV2LoanReceiptMatrix(tx, actor, matrix);
        return claimAndPostPaymentIntentInTx(tx, actor, approvedMatrix, {
          intentId: input.intentId,
          paymentEvidenceId: input.paymentEvidenceId,
          postingKind: input.postingKind,
          sourceRef: input.sourceRef,
          sequence: input.sequence,
          loanV2QuoteHash: input.loanV2QuoteHash,
          settlementLineId: input.settlementLineId,
          expected: input.expected,
          components: input.components,
        });
      });
      return withNoStore(ok(posted));
    }
    if (input.command === 'releaseExpiredPaymentIntent') {
      const released = await prisma.$transaction((tx) =>
        releaseExpiredPaymentIntentInTx(tx, actor, { intentId: input.intentId }),
      );
      return withNoStore(ok(released));
    }
    if (input.command === 'quoteV2LoanPayment') {
      const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;
      return withNoStore(ok(await quoteV2LoanPayment(actor, matrix, input.input, input.settlementLineId)));
    }
    if (input.command === 'quoteV2LoanTranche') {
      const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;
      return withNoStore(ok(await quoteV2LoanTranche(actor, matrix, input.input)));
    }
    if (input.command === 'executeV2LoanTranche') {
      const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;
      const subjectRef = input.input.quote.loanId;
      const operationKind = 'disburseLoanTranche';
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: input.workflowRequestId,
        operationKind,
        subjectRef,
        expectedTarget: {
          expectedQuoteHash: input.input.expectedQuoteHash,
          settlementLineId: input.input.settlementLineId,
        },
      });
      const result = await executeV2LoanTranche(actor, matrix, { ...input.input, decisionId });
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId,
        policyDecisionId: decisionId,
        operationKind,
        subjectRef,
        financialEventId: result.eventId,
      });
      return withNoStore(ok(result));
    }
    if (input.command === 'quoteV2LoanReturn') {
      return withNoStore(ok(await quoteV2LoanReturn(actor, input.input)));
    }
    if (input.command === 'executeV2LoanReturn') {
      const operationKind = 'loanV2BankReturn';
      const subjectRef = input.input.loanId;
      const expectedTarget = input.input;
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId, workflowRequestId: input.workflowRequestId, operationKind, subjectRef, expectedTarget,
      });
      const reversed = await executeV2LoanReturn(actor, input.input, decisionId);
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId, policyDecisionId: decisionId, operationKind, subjectRef, expectedTarget, financialEventId: reversed.eventId,
      });
      return withNoStore(ok(reversed));
    }
    if (input.command === 'executeV2LoanPayment') {
      const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;
      const subjectRef = input.input.quote.loanId;
      const operationKind = 'loanV2BankPayment';
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId, workflowRequestId: input.workflowRequestId, operationKind, subjectRef,
        expectedTarget: { expectedQuoteHash: input.input.expectedQuoteHash, settlementLineId: input.input.settlementLineId },
      });
      const result = await executeV2LoanPayment(actor, matrix, { ...input.input, decisionId });
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId, policyDecisionId: decisionId, operationKind, subjectRef, financialEventId: result.eventId,
      });
      return withNoStore(ok(result));
    }
    if (input.command === 'previewCanonicalLoanScheme') {
      return withNoStore(ok(await previewCanonicalLoanScheme(actor, input.input)));
    }
    if (input.command === 'quoteLoan') {
      if (!input.schemeVersionId) return withNoStore(fail('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED', 403));
      if (!input.startDate) return withNoStore(fail('NIDHI_LOAN_COMMAND_INVALID', 400));
      return withNoStore(ok(await quoteNidhiSecuredLoanFromServer(actor, {
        ...input, startDate: new Date(`${input.startDate}T00:00:00.000Z`),
      })));
    }
    if (input.command === 'proposeTerms') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      const terms = await proposeNidhiLendingPolicyTerms(actor, { ...rest, evidenceHash });
      return withNoStore(ok({ termsId: terms.id, collateralClass: terms.collateralClass }));
    }
    if (input.command === 'approveTerms') {
      const evidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: input.evidenceHash,
        evidenceArtifactId: input.evidenceArtifactId,
        fallbackPayload: { termsId: input.termsId },
      });
      const terms = await approveNidhiLendingPolicyTerms(actor, input.termsId, evidenceHash);
      return withNoStore(ok({ termsId: terms.id, approvedAt: terms.approvedAt }));
    }
    if (input.command === 'sanctionLoan') {
      if (!input.v2) return withNoStore(fail('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED', 403));
      const { command: _cmd, workflowRequestId, decisionId: rawDecisionId, ...rest } = input;
      void _cmd;
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDecisionId,
        workflowRequestId,
        operationKind: 'sanctionLoan',
        subjectRef: rest.loanCode,
      });
      const loan = await prisma.$transaction(
        (tx) =>
          sanctionNidhiSecuredLoanInTx(tx, actor, {
            ...rest,
            decisionId,
            startDate: new Date(`${rest.startDate}T00:00:00.000Z`),
          }),
        { isolationLevel: 'RepeatableRead' },
      );
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'sanctionLoan',
        subjectRef: rest.loanCode,
      });
      return withNoStore(ok({ loanId: loan.id, loanCode: loan.loanCode, status: loan.status }));
    }
    if (input.command === 'fundLoan') {
      const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;
      const fundingDecisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.fundingDecisionId,
        workflowRequestId: input.fundingWorkflowRequestId ?? input.workflowRequestId,
        operationKind: 'fundLoanApproval',
        subjectRef: input.loanId,
      });
      const ledgerDecisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.ledgerDecisionId,
        workflowRequestId: input.ledgerWorkflowRequestId,
        operationKind: 'fundLoanLedger',
        subjectRef: input.loanId,
      });
      const funded = await prisma.$transaction(
        (tx) =>
          fundNidhiSecuredLoanInTx(tx, actor, matrix, {
            loanId: input.loanId,
            sourceRef: input.sourceRef,
            sequence: input.sequence,
            businessDate: input.businessDate,
            fundingDecisionId,
            ledgerDecisionId,
            settlementLineId: input.settlementLineId,
          }),
        { isolationLevel: 'RepeatableRead' },
      );
      await Promise.all([
        markWorkflowExecuted(actor, {
          requestId: input.fundingWorkflowRequestId ?? input.workflowRequestId,
          policyDecisionId: fundingDecisionId,
          operationKind: 'fundLoanApproval',
          subjectRef: input.loanId,
          financialEventId: funded.event.id,
        }),
        markWorkflowExecuted(actor, {
          requestId: input.ledgerWorkflowRequestId,
          policyDecisionId: ledgerDecisionId,
          operationKind: 'fundLoanLedger',
          subjectRef: input.loanId,
          financialEventId: funded.event.id,
        }),
      ]);
      return withNoStore(ok({
        loanId: funded.loan.id,
        loanCode: funded.loan.loanCode,
        status: funded.loan.status,
        eventId: funded.event.id,
      }));
    }
    if (input.command === 'settleLoan') {
      const closureDecisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.closureDecisionId,
        workflowRequestId: input.workflowRequestId,
        operationKind: 'settleLoan',
        subjectRef: input.loanId,
      });
      const loan = await prisma.$transaction(
        (tx) =>
          settleNidhiSecuredLoanInTx(tx, actor, {
            loanId: input.loanId,
            closureDecisionId,
            releasedById: actor.userId,
          }),
        { isolationLevel: 'RepeatableRead' },
      );
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId,
        policyDecisionId: closureDecisionId,
        operationKind: 'settleLoan',
        subjectRef: input.loanId,
      });
      return withNoStore(ok({ loanId: loan.id, status: loan.status, closureType: loan.closureType }));
    }
    if (input.command === 'quoteForeclosure') {
      const { command: _cmd, ...payload } = input;
      void _cmd;
      return withNoStore(ok(await quoteLoanForeclosure(actor, payload)));
    }
    if (input.command === 'executeForeclosure') {
      const { command: _cmd, ...payload } = input;
      void _cmd;
      return withNoStore(ok(await executeLoanForeclosureQuote(actor, payload)));
    }
    if (input.command === 'getClosureCertificate') {
      return withNoStore(ok(await generateLoanClosureCertificate(actor, input.loanId)));
    }
    if (input.command === 'proposeWriteOff') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      const approval = await proposeLoanWriteOff(actor, { ...rest, evidenceHash });
      return withNoStore(ok({ approvalId: approval.id, status: approval.status }));
    }
    if (input.command === 'approveWriteOff') {
      return withNoStore(ok(await approveLoanWriteOff(actor, input.approvalId)));
    }
    if (input.command === 'proposeLoanReschedule') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...payload } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: payload });
      return withNoStore(ok(await proposeNidhiLoanReschedule(actor, { ...payload, evidenceHash })));
    }
    if (input.command === 'proposeV2LoanRestructure' || input.command === 'approveV2LoanRestructure') {
      const { command, ...payload } = input;
      const result = command === 'proposeV2LoanRestructure'
        ? await proposeV2LoanRestructure(actor, payload)
        : await approveV2LoanRestructure(actor, payload);
      return withNoStore(ok(result));
    }
    if (input.command === 'approveLoanReschedule') {
      let expectedHash = input.expectedHash;
      if (!expectedHash) {
        const approvalRow = await prisma.accountingApproval.findFirst({
          where: { id: input.approvalId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
          select: { reviewNote: true },
        });
        const parsedNote = approvalRow?.reviewNote ? (JSON.parse(approvalRow.reviewNote) as { intentHash?: string }) : {};
        expectedHash = parsedNote.intentHash ?? '';
      }
      const revision = await approveNidhiLoanReschedule(actor, input.approvalId, expectedHash);
      return withNoStore(ok({ loanId: revision.loanId, version: revision.version, revisionId: revision.id }));
    }
    if (input.command === 'intakeGoldCollateral') {
      const { command: _cmd, ...payload } = input;
      return withNoStore(ok(await intakeGoldOrSilverAppraisal(actor, payload)));
    }
    if (input.command === 'intakePropertyCollateral') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...payload } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: payload });
      return withNoStore(ok(await intakePropertyCollateral(actor, { ...payload, evidenceHash })));
    }
    if (input.command === 'verifyLoanSecurity') {
      return withNoStore(ok(await verifyLoanSecurity(actor, input.barcode, input.revision)));
    }
    if (input.command === 'acceptDualCustody') {
      return withNoStore(ok(await acceptCollateralDualCustody(actor, input.barcode)));
    }
    if (input.command === 'moveCustodyPacket') {
      const { command: _cmd, ...payload } = input;
      void _cmd;
      return withNoStore(ok(await moveCollateralPacket(actor, payload)));
    }
    if (input.command === 'reportCustodyDiscrepancy') {
      const { command: _cmd, ...payload } = input;
      void _cmd;
      return withNoStore(ok(await reportCustodyDiscrepancy(actor, payload)));
    }
    if (input.command === 'revalueCollateral') {
      const { command: _cmd, ...payload } = input;
      void _cmd;
      return withNoStore(ok(await revalueCollateral(actor, payload)));
    }
    if (input.command === 'proposeCollateralRelease') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      const approval = await proposeCollateralRelease(actor, { ...rest, evidenceHash });
      return withNoStore(ok({ approvalId: approval.id, status: approval.status }));
    }
    if (input.command === 'approveCollateralRelease') {
      return withNoStore(ok(await approveCollateralRelease(actor, input.approvalId)));
    }
    if (input.command === 'proposeCollateralDisposal') {
      const { command: _cmd, ...payload } = input;
      const approval = await proposeCollateralDisposal(actor, payload);
      return withNoStore(ok({ approvalId: approval.id, status: approval.status }));
    }
    if (input.command === 'saveLoanApplicationDraft') {
      if (!input.schemeVersionId) return withNoStore(fail('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED', 403));
      const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
      const member = await prisma.nidhiMemberProfile.findFirst({
        where: {
          ...scope,
          customerId: input.customerId,
          membershipStatus: 'approved',
          customer: { ...scope, status: 'active', kycStatus: 'verified', deletedAt: null },
        },
        select: { id: true, memberNumber: true, customer: { select: { name: true } } },
      });
      if (!member) return withNoStore(fail('NIDHI_MEMBER_KYC_REQUIRED', 400));
      const scheme = await prisma.nidhiLoanSchemeVersion.findFirst({
        where: {
          ...scope,
          id: input.schemeVersionId,
          collateralClass: input.collateralClass,
          pricingMethod: 'REDUCING_BALANCE_V2',
          status: 'ACTIVE',
          retiredAt: null,
          approvedAt: { not: null },
        },
        select: { id: true, annualRatePct: true },
      });
      if (!scheme) return withNoStore(fail('NIDHI_LOAN_SCHEME_NOT_FOUND', 404));
      const approvedTerms = await prisma.nidhiLendingPolicyTerms.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, collateralClass: input.collateralClass, approvedAt: { not: null } },
        select: { id: true },
      });
      if (!approvedTerms) return withNoStore(fail('NIDHI_LENDING_TERMS_REQUIRED', 400));

      const draftId = input.draftId?.trim() || `ld_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const key = `nidhi_loan_draft:${actor.branchId}:${draftId}`;
      const existing = await prisma.appSetting.findUnique({ where: { tenantId_key: { tenantId: actor.tenantId, key } } });
      const prev = existing?.value ? (JSON.parse(existing.value) as Record<string, unknown>) : null;
      const generation = resolveDraftGeneration({
        generation: input.generation ?? 'LOAN_V2',
        schemeVersionId: scheme.id,
      });
      const keepSecurity = prev?.customerId === input.customerId && prev?.collateralClass === input.collateralClass && prev?.collateralId;
      const nowIso = new Date().toISOString();
      const draftRecord = {
        draftId,
        loanCode: input.loanCode,
        customerId: input.customerId,
        memberNumber: member.memberNumber,
        memberName: member.customer.name,
        collateralClass: input.collateralClass,
        generation,
        schemeVersionId: scheme.id,
        ...(keepSecurity ? { collateralId: prev!.collateralId, collateralLabel: prev!.collateralLabel } : {}),
        requestedPrincipal: input.requestedPrincipal,
        tenureMonths: input.tenureMonths,
        annualRatePct: Number(scheme.annualRatePct),
        purpose: input.purpose ?? '',
        status: keepSecurity ? 'COLLATERAL_LINKED' : 'DRAFT_ENTRY',
        createdAt: (prev?.createdAt as string | undefined) ?? nowIso,
        updatedAt: nowIso,
      };
      await prisma.appSetting.upsert({
        where: { tenantId_key: { tenantId: actor.tenantId, key } },
        create: { tenantId: actor.tenantId, key, group: 'nidhi_loan_drafts', value: JSON.stringify(draftRecord) },
        update: { value: JSON.stringify(draftRecord) },
      });
      return withNoStore(ok(draftRecord));
    }
    if (input.command === 'attachCollateralToLoanDraft') {
      const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
      const key = `nidhi_loan_draft:${actor.branchId}:${input.draftId}`;
      const existing = await prisma.appSetting.findUnique({ where: { tenantId_key: { tenantId: actor.tenantId, key } } });
      if (!existing) return withNoStore(fail('NIDHI_LOAN_DRAFT_NOT_FOUND', 404));
      const draft = JSON.parse(existing.value) as {
        draftId: string;
        customerId: string;
        collateralClass: string;
        schemeVersionId?: string;
        [k: string]: unknown;
      };
      if (!draft.schemeVersionId) return withNoStore(fail('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED', 403));
      let collateralLabel = input.collateralId;
      if (draft.collateralClass !== input.collateralClass) return withNoStore(fail('NIDHI_COLLATERAL_REQUIRED', 400));
      const packet = await readLoanSecurity(prisma, actor, { ...input, customerId: draft.customerId },
        new Date(formatBusinessDate(new Date())));
      if (input.collateralClass === 'FD_LIEN') {
        const fd = await prisma.nidhiDepositAccount.findFirst({
          where: {
            ...scope,
            id: input.collateralId,
            kind: 'FD',
            status: 'active',
            memberProfile: { customerId: draft.customerId },
            reservations: { none: { ...scope, releasedAt: null } },
          },
          select: { accountNumber: true, contractedAmount: true },
        });
        if (!fd) return withNoStore(fail('NIDHI_COLLATERAL_REQUIRED', 400));
        collateralLabel = `${fd.accountNumber} (${fd.contractedAmount.toFixed(2)})`;
      } else if (packet) {
        collateralLabel = packet.record.barcode;
      } else if (input.collateralClass === 'GOLD') {
        const g = await prisma.goldLoanCollateral.findFirst({
          where: { tenantId: actor.tenantId, branchId: actor.branchId, id: input.collateralId, customerId: draft.customerId, releaseStatus: { notIn: ['released', 'disposed'] } },
          select: { packetNo: true },
        });
        if (!g) return withNoStore(fail('NIDHI_COLLATERAL_REQUIRED', 400));
        collateralLabel = g.packetNo || input.collateralId;
      } else {
        const p = await prisma.propertyCollateral.findFirst({
          where: { tenantId: actor.tenantId, branchId: actor.branchId, id: input.collateralId, customerId: draft.customerId, mortgageStatus: { notIn: ['released', 'disposed'] } },
          select: { registrationNo: true, surveyNo: true },
        });
        if (!p) return withNoStore(fail('NIDHI_COLLATERAL_REQUIRED', 400));
        collateralLabel = p.registrationNo || p.surveyNo || input.collateralId;
      }
      const updated = {
        ...draft,
        collateralClass: input.collateralClass,
        collateralId: input.collateralId,
        collateralLabel,
        status: 'COLLATERAL_LINKED',
        updatedAt: new Date().toISOString(),
      };
      await prisma.appSetting.update({ where: { tenantId_key: { tenantId: actor.tenantId, key } }, data: { value: JSON.stringify(updated) } });
      return withNoStore(ok(updated));
    }
    if (input.command === 'saveCanonicalLoanSchemeDraft') {
      const evidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: input.scheme.evidenceHash,
        evidenceArtifactId: input.evidenceArtifactId,
        fallbackPayload: input.scheme,
      });
      return withNoStore(ok(await saveCanonicalLoanSchemeDraft(
        actor,
        { ...input.scheme, evidenceHash } as Parameters<typeof saveCanonicalLoanSchemeDraft>[1],
        input.draftId ? { draftId: input.draftId } : undefined,
      )));
    }
    if (input.command === 'reviewCanonicalLoanScheme') {
      if (input.decision === 'SUBMIT' && role !== 'maker') return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      if (input.decision !== 'SUBMIT' && role !== 'checker') return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await reviewCanonicalLoanScheme(actor, {
        schemeVersionId: input.schemeVersionId,
        decision: input.decision,
        reason: input.reason,
      })));
    }
    const disposed = await approveCollateralDisposal(actor, input.approvalId);
    return withNoStore(ok(disposed));
  } catch (err) {
    if (err instanceof z.ZodError) return withNoStore(fail('NIDHI_LOAN_COMMAND_INVALID', 400));
    const code = err instanceof Error ? err.message : 'NIDHI_LOAN_COMMAND_FAILED';
    if (
      code === 'NIDHI_LOAN_NOT_FOUND' ||
      code === 'NIDHI_PAYMENT_INTENT_NOT_FOUND' ||
      code === 'NIDHI_PAYMENT_EVIDENCE_NOT_FOUND' ||
      code === 'NIDHI_LOAN_CHARGE_NOT_FOUND'
    ) {
      return withNoStore(fail(code, 404));
    }
    if (code === 'NIDHI_LENDING_TERMS_ALREADY_EXIST') return withNoStore(fail(code, 409));
    if (
      code === 'NIDHI_PAYMENT_INTENT_IDEMPOTENCY_CONFLICT' ||
      code === 'NIDHI_PAYMENT_INTENT_STATE_CONFLICT' ||
      code === 'NIDHI_PAYMENT_EVIDENCE_CONFLICT' ||
      code === 'NIDHI_PAYMENT_EVIDENCE_ALREADY_CONSUMED' ||
      code === 'NIDHI_LOAN_CHARGE_DUPLICATE' ||
      code === 'NIDHI_LOAN_CHARGE_STALE_VERSION' ||
      code === 'NIDHI_LOAN_V2_PAYMENT_CONFLICT' ||
      code === 'NIDHI_LOAN_V2_PAYMENT_STALE' ||
      code === 'NIDHI_LOAN_TRANCHE_CONFLICT' ||
      code === 'NIDHI_LOAN_TRANCHE_STALE'
    ) {
      return withNoStore(fail(code, 409));
    }
    if (
      code.endsWith('_DISABLED') ||
      code.endsWith('_DENIED') ||
      code === 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED' ||
      code === 'NIDHI_LOAN_FEE_UNSIGNED_DISABLED' ||
      code === 'NIDHI_CASH_POLICY_BLOCKED' ||
      code === 'NIDHI_SELF_APPROVAL_PROHIBITED'
    ) {
      return withNoStore(fail(code, 403));
    }
    return withNoStore(code.startsWith('NIDHI_') ? fail(code, 400) : fail('NIDHI_LOAN_COMMAND_FAILED', 500));
  }
}
