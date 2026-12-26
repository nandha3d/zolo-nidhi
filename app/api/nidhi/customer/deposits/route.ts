import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { claimTaxReallocationDecision, claimTaxReallocationList, claimTaxReallocationProposal, decideClaimTaxReallocation,
  listClaimTaxReallocations, submitClaimTaxReallocation } from '@/lib/nidhi/deposits/claimTaxReallocation';
import { decideLegacyTaxReview, legacyTaxDecision, legacyTaxList, legacyTaxProposal, listLegacyTaxReviews,
  submitLegacyTaxReview } from '@/lib/nidhi/deposits/legacyTaxReview';
import { z } from 'zod';
import { internalFdInput, previewInternalFd } from '@/lib/nidhi/deposits/internalFdPreview';
import { depositSchemePreviewInput, previewDepositScheme } from '@/lib/nidhi/deposits/schemePreview';
import { legacyPayoutReviewInput, reviewLegacyCompoundPayouts } from '@/lib/nidhi/deposits/legacyPayoutReview';
import { fail, ok } from '@/lib/api/v1-envelope';
import prisma from '@/lib/db';
import { nidhiPostingIntentRef, reverseNidhiSandboxEventInTx, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { buildSandboxLedgerMatrixSummary } from '@/lib/nidhi/activation';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from '@/lib/nidhi/approvalIntent';
import { recordSandboxPolicyDecision } from '@/lib/nidhi/policyStore';
import { runNidhiDepositAccrualBatch } from '@/lib/nidhi/deposits/accrualBatch';
import { getNidhiCustomerDepositsData, quoteNidhiCustomerDeposit } from '@/lib/nidhi/customerDeposits';
import { formatCsvRows, withNidhiDemoCsvWatermark } from '@/lib/nidhi/demoGuards';
import { buildNidhiReportFilename } from '@/lib/nidhi/reportFilename';
import { buildCsvDownloadResponse, buildPdfReportResponse } from '@/lib/nidhi/reportResponse';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import {
  applyNidhiDepositAccount,
  approveNidhiDepositAccount,
  fundNidhiFixedDeposit,
} from '@/lib/nidhi/deposits/accounts';
import {
  accrualCorrectionInputSchema,
  executeNidhiAccrualCorrection,
  quoteNidhiAccrualCorrection,
} from '@/lib/nidhi/deposits/accrualCorrections';
import {
  confirmAndFundFixedDeposit,
  depositApplicationDraftSchema,
  getDepositAccountDetail,
  reviewDepositApplication,
  saveDepositApplicationDraft,
  stageSyntheticFundingCreditForDeposit,
  submitDepositApplicationWithWorkflow,
} from '@/lib/nidhi/deposits/applicationLifecycle';
import { reviewDepositChartImport, stageChartImportSchema, stageDepositChartImport } from '@/lib/nidhi/deposits/chartImport';
import { proposeV2DeathClaim, proposeV2DeathClaimSchema, reviewV2DeathClaim, reviewV2DeathClaimSchema } from '@/lib/nidhi/deposits/deathClaimsV2';
import {
  approveLegacyDepositMigrationBatch,
  dryRunLegacyDepositMigration,
  legacyMigrationInputSchema,
} from '@/lib/nidhi/deposits/legacyMigration';
import {
  policyRevisionDraftSchema,
  reviewDepositPolicyRevision,
  saveDepositPolicyRevisionDraft,
  submitDepositPolicyRevision,
} from '@/lib/nidhi/deposits/policyRevisions';
import {
  cloneDepositSchemeAsDraft,
  reviewDepositSchemeVersion,
  saveDepositSchemeDraft,
  schemeBuilderDraftSchema,
  submitDepositSchemeVersion,
} from '@/lib/nidhi/deposits/schemeBuilder';
import {
  issueOrReprintFdCertificate,
  placeFdLien,
  rejectNidhiSettlement,
  releaseFdLien,
  substituteFdLienCollateral,
} from '@/lib/nidhi/deposits/fdLifecycle';
import {
  fdLienOperationSchema,
  loanSchemeInputSchema,
  rdRescheduleSchema,
  rejectSettlementSchema,
} from '@/lib/nidhi/deposits/productLifecycleRules';
import { listNidhiMaturities, nidhiMaturityFilters } from '@/lib/nidhi/deposits/maturities';
import {
  creditSavingsInterest,
  freezeOrCloseSavingsAccount,
  openSavingsAccount,
  postSavingsDeposit,
  withdrawSavings,
  clearSavingsDeposit,
  placeOrReleaseSavingsHold,
  reverseSavingsTransaction,
  saveSavingsSchemeDraft,
  submitSavingsSchemeVersion,
  reviewSavingsSchemeVersion,
} from '@/lib/nidhi/deposits/savingsAccount';
import {
  approveNidhiDepositLimits, approveNidhiDepositProduct,
  approveDepositProductRetirement,
  depositLimitsInputSchema, depositProductVersionInputSchema,
  proposeNidhiDepositLimits, proposeNidhiDepositProduct,
  proposeDepositProductRetirement,
} from '@/lib/nidhi/deposits/products';
import {
  approveRdReschedule,
  getRdScheduleStatus,
  postNidhiRecurringReceipt,
  proposeRdReschedule,
  quoteNidhiRecurringReceipt,
} from '@/lib/nidhi/deposits/recurring';
import {
  approveLoanSchemeRetirement,
  approveNidhiLoanScheme,
  proposeLoanSchemeRetirement,
  proposeNidhiLoanScheme,
} from '@/lib/nidhi/loanSchemes';
import {
  executeNidhiDepositRenewal,
  executeNidhiSettlement,
  quoteNidhiSettlement,
  settlementTypeSchema,
  settleNidhiMaturityPayout,
  settleNidhiUnclaimedMaturity,
  findV2DeathClaimForSettlement,
} from '@/lib/nidhi/deposits/settlement';
import { deceasedClaimSpecialRuleSchema } from '@/lib/nidhi/membership/shareClaimsRules';
import { depositKind, depositMonths, depositRate, depositTerms } from '@/lib/nidhi/deposits/terms';
import { approvedRequestKey, markWorkflowExecuted, resolveDecisionIdForOperation, resolveServerEvidenceHash } from '@/lib/nidhi/workflowOrchestrator';
import { getNidhiCustomerProfile } from '@/lib/nidhi/edition';

const commandSchema = z.discriminatedUnion('command', [
  z.object({ command: z.literal('previewInternalFd'), input: internalFdInput }).strict(),
  z.object({ command: z.literal('previewDepositScheme'), input: depositSchemePreviewInput }).strict(),
  z.object({ command: z.literal('listClaimTaxReallocations'), input: claimTaxReallocationList }).strict(),
  z.object({ command: z.literal('submitClaimTaxReallocation'), input: claimTaxReallocationProposal }).strict(),
  z.object({ command: z.literal('decideClaimTaxReallocation'), input: claimTaxReallocationDecision }).strict(),
  z.object({ command: z.literal('listLegacyTaxReviews'), input: legacyTaxList }).strict(),
  z.object({ command: z.literal('submitLegacyTaxReview'), input: legacyTaxProposal }).strict(),
  z.object({ command: z.literal('decideLegacyTaxReview'), input: legacyTaxDecision }).strict(),
  z.object({ command: z.literal('reviewLegacyCompoundPayouts'), input: legacyPayoutReviewInput }).strict(),
  z.object({ command: z.literal('proposeDepositLimits'), limits: depositLimitsInputSchema }).strict(),
  z.object({ command: z.literal('approveDepositLimits'), limitsId: nidhiReference, decisionId: nidhiReference.optional(), workflowRequestId: nidhiReference.optional() }).strict(),
  z.object({ command: z.literal('proposeDepositProduct'), version: depositProductVersionInputSchema }).strict(),
  z.object({ command: z.literal('publishDepositProduct'), versionId: nidhiReference, decisionId: nidhiReference.optional(), workflowRequestId: nidhiReference.optional() }).strict(),
  z.object({
    command: z.literal('draftProductFromVersion'),
    sourceVersionId: nidhiReference,
    code: nidhiReference,
    versionCode: nidhiReference,
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date(),
    rates: z.array(depositRate).min(1).max(64),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('quoteDeposit'),
    productCode: nidhiReference,
    openedOn: z.iso.date(),
    tenureMonths: depositMonths,
    amount: nidhiMoney,
  }).strict(),
  z.object({
    command: z.literal('applyDeposit'),
    requestKey: nidhiReference,
    memberId: nidhiReference,
    productCode: nidhiReference,
    openedOn: z.iso.date(),
    amount: nidhiMoney,
    tenureMonths: depositMonths,
    quoteHash: nidhiEvidenceHash,
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveDeposit'),
    accountId: nidhiReference,
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('fundFixedDeposit'),
    accountId: nidhiReference,
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    settlementLineId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('quoteRdReceipt'),
    accountId: nidhiReference,
    requestKey: nidhiReference,
    valueDate: z.iso.date(),
    amount: nidhiMoney,
  }).strict(),
  z.object({
    command: z.literal('postRdReceipt'),
    accountId: nidhiReference,
    requestKey: nidhiReference.optional(),
    valueDate: z.iso.date(),
    amount: nidhiMoney,
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('reverseDepositContribution'),
    originalEventId: z.string().min(1).max(191),
    sourceRef: nidhiReference,
    businessDate: z.iso.date(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('quoteAccrualCorrection'),
    input: accrualCorrectionInputSchema,
  }).strict(),
  z.object({
    command: z.literal('executeAccrualCorrection'),
    input: accrualCorrectionInputSchema,
    expectedQuoteHash: nidhiEvidenceHash,
    correctionDecisionId: nidhiReference.optional(),
    receiptDecisionId: nidhiReference.optional(),
    reversalDecisionId: nidhiReference.optional(),
    adjustmentDecisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  proposeV2DeathClaimSchema.extend({ command: z.literal('proposeV2DeathClaim') }).strict(),
  reviewV2DeathClaimSchema.extend({ command: z.literal('reviewV2DeathClaim') }).strict(),
  z.object({
    command: z.literal('quoteSettlement'),
    accountId: nidhiReference,
    requestKey: nidhiReference,
    settlementType: settlementTypeSchema,
    requestedDate: z.iso.date(),
    businessDate: z.iso.date(),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    policyVersionId: nidhiReference,
    claimantName: z.string().trim().min(2).max(191).optional(),
    claimantRelation: z.string().trim().min(2).max(64).optional(),
    legalApprovalRef: nidhiReference.optional(),
    deathClaimId: nidhiReference.optional(),
    specialInterestRule: deceasedClaimSpecialRuleSchema.optional(),
  }).strict(),
  z.object({
    command: z.literal('executeSettlement'),
    settlementId: nidhiReference,
    expectedQuoteHash: nidhiEvidenceHash,
    businessDate: z.iso.date(),
    decisionId: nidhiReference.optional(),
    approvalDecisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    unclaimed: z.boolean().optional(),
    unclaimedDecisionId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('settleMaturityPayout'),
    settlementId: nidhiReference,
    businessDate: z.iso.date(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    settlementLineId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('settleUnclaimedMaturity'),
    settlementId: nidhiReference,
    businessDate: z.iso.date(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    settlementLineId: nidhiReference,
    claimantEvidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    claimantDecisionId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('renewDeposit'),
    settlementId: nidhiReference,
    expectedQuoteHash: nidhiEvidenceHash,
    businessDate: z.iso.date(),
    newProductCode: nidhiReference,
    tenureMonths: depositMonths,
    newEvidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    liabilityDecisionId: nidhiReference.optional(),
    approvalDecisionId: nidhiReference.optional(),
    renewalDecisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('listMaturities'),
    asOf: z.iso.date(),
    through: z.iso.date(),
    kind: depositKind.optional(),
    query: z.string().trim().max(100).optional(),
    cursor: nidhiMaturityFilters.shape.cursor.optional(),
  }).strict(),
  z.object({
    command: z.literal('proposeDepositProductRetirement'),
    versionId: nidhiReference,
    effectiveFrom: z.iso.date(),
    reason: z.string().trim().min(3).max(255),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveDepositProductRetirement'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('proposeLoanScheme'),
    scheme: loanSchemeInputSchema,
  }).strict(),
  z.object({
    command: z.literal('approveLoanScheme'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('proposeLoanSchemeRetirement'),
    schemeId: nidhiReference,
    reason: z.string().trim().min(3).max(255),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveLoanSchemeRetirement'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('issueOrReprintFdCertificate'),
    accountId: nidhiReference,
    mode: z.enum(['ISSUE', 'REPRINT', 'AMEND']).default('ISSUE'),
    amendmentReason: z.string().trim().min(3).max(255).optional(),
    strictDuplicateCheck: z.boolean().optional(),
  }).strict(),
  z.object({
    command: z.literal('savePolicyRevisionDraft'),
    draft: policyRevisionDraftSchema,
  }).strict(),
  z.object({
    command: z.literal('submitPolicyRevision'),
    revisionId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('reviewPolicyRevision'),
    revisionId: nidhiReference,
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    reason: z.string().trim().max(500).optional(),
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    command: z.literal('saveSchemeDraft'),
    draft: schemeBuilderDraftSchema,
  }).strict(),
  z.object({
    command: z.literal('cloneSchemeDraft'),
    sourceVersionId: nidhiReference,
    versionCode: nidhiReference,
    code: nidhiReference.optional(),
    name: z.string().trim().min(2).max(191).optional(),
    effectiveFrom: z.iso.date(),
    effectiveThrough: z.iso.date(),
  }).strict(),
  z.object({
    command: z.literal('submitSchemeVersion'),
    versionId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('reviewSchemeVersion'),
    versionId: nidhiReference,
    action: z.enum(['APPROVE_AND_PUBLISH', 'RETURN', 'REJECT']),
    reason: z.string().trim().max(500).optional(),
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    command: z.literal('stageChartImport'),
    input: stageChartImportSchema,
  }).strict(),
  z.object({
    command: z.literal('reviewChartImport'),
    importId: nidhiReference,
    decision: z.enum(['ACKNOWLEDGE_VARIANCES', 'DISCARD']),
    notes: z.string().trim().min(3).max(500),
  }).strict(),
  z.object({
    command: z.literal('saveDepositDraft'),
    draft: depositApplicationDraftSchema,
  }).strict(),
  z.object({
    command: z.literal('submitDepositApplication'),
    draft: depositApplicationDraftSchema,
  }).strict(),
  z.object({
    command: z.literal('reviewDepositApplication'),
    accountId: nidhiReference,
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    reason: z.string().trim().max(500).optional(),
  }).strict(),
  z.object({
    command: z.literal('stageDepositFunding'),
    accountId: nidhiReference,
    bankAccountId: nidhiReference,
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    command: z.literal('confirmAndFundDeposit'),
    accountId: nidhiReference,
    settlementLineId: nidhiReference,
    decisionId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('dryRunLegacyMigration'),
    input: legacyMigrationInputSchema,
  }).strict(),
  z.object({
    command: z.literal('approveLegacyMigration'),
    batchId: nidhiReference,
    allowSkipQuarantined: z.boolean().optional(),
  }).strict(),
  z.object({
    command: z.literal('placeFdLien'),
    ...fdLienOperationSchema.shape,
  }).strict(),
  z.object({
    command: z.literal('releaseFdLien'),
    accountId: nidhiReference,
    referenceId: nidhiReference,
    reason: z.string().trim().min(3).max(255),
    substitutionRef: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('substituteFdLien'),
    fromAccountId: nidhiReference,
    toAccountId: nidhiReference,
    referenceId: nidhiReference,
    reason: z.string().trim().min(3).max(255),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('rejectSettlement'),
    ...rejectSettlementSchema.shape,
  }).strict(),
  z.object({
    command: z.literal('getRdScheduleStatus'),
    accountId: nidhiReference,
    businessDate: z.iso.date(),
    graceDays: z.number().int().min(0).max(60).optional(),
    lateFeeRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/).optional(),
  }).strict(),
  z.object({
    command: z.literal('proposeRdReschedule'),
    ...rdRescheduleSchema.shape,
  }).strict(),
  z.object({
    command: z.literal('approveRdReschedule'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('openSavingsAccount'),
    memberProfileId: nidhiReference,
    accountNumber: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{3,40}$/),
    productCode: z.string().trim().min(2).max(40).default('SAV-STD'),
    initialDeposit: nidhiMoney.default('0.00'),
    chequeFacilityRequested: z.boolean().default(false),
  }).strict(),
  z.object({
    command: z.literal('postSavingsDeposit'),
    accountNumber: z.string().trim().min(3).max(40),
    amount: nidhiMoney,
    mode: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE']).default('CASH'),
    cleared: z.boolean().default(true),
  }).strict(),
  z.object({
    command: z.literal('withdrawSavings'),
    accountNumber: z.string().trim().min(3).max(40),
    amount: nidhiMoney,
    cashLimit: nidhiMoney.optional(),
    mode: z.enum(['CASH', 'BANK_TRANSFER']).default('CASH'),
  }).strict(),
  z.object({
    command: z.literal('creditSavingsInterest'),
    accountNumber: z.string().trim().min(3).max(40),
    businessDate: z.iso.date(),
    qualifyingCap: nidhiMoney,
    annualRatePct: nidhiMoney,
    days: z.number().int().positive().max(366),
  }).strict(),
  z.object({
    command: z.literal('freezeOrCloseSavingsAccount'),
    accountNumber: z.string().trim().min(3).max(40),
    action: z.enum(['FREEZE', 'UNFREEZE', 'CLOSE']),
    reason: z.string().trim().min(3).max(255),
    scope: z.enum(['DEBIT_ONLY', 'FULL']).optional(),
    evidenceHash: nidhiEvidenceHash.optional(),
    finalInterestGross: nidhiMoney.optional(),
  }).strict(),
  z.object({
    command: z.literal('clearSavingsDeposit'),
    accountNumber: z.string().trim().min(3).max(40),
    transactionId: nidhiReference,
    businessDate: z.iso.date().optional(),
    bankStatementLineId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('placeOrReleaseSavingsHold'),
    accountNumber: z.string().trim().min(3).max(40),
    action: z.enum(['PLACE', 'RELEASE']),
    holdAmount: nidhiMoney.optional(),
    holdId: nidhiReference.optional(),
    reason: z.string().trim().min(3).max(255),
    evidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    command: z.literal('reverseSavingsTransaction'),
    accountNumber: z.string().trim().min(3).max(40),
    transactionId: nidhiReference,
    reason: z.string().trim().min(3).max(255),
  }).strict(),
  z.object({
    command: z.literal('saveSavingsSchemeDraft'),
    scheme: z.record(z.string(), z.unknown()),
  }).strict(),
  z.object({
    command: z.literal('submitSavingsSchemeVersion'),
    schemeVersionId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('reviewSavingsSchemeVersion'),
    schemeVersionId: nidhiReference,
    decision: z.enum(['APPROVE', 'RETURN', 'REJECT', 'RETIRE']),
    reason: z.string().trim().max(255).optional(),
  }).strict(),
  z.object({
    command: z.literal('runDepositAccrualBatch'),
    through: z.iso.date(),
    dryRun: z.boolean().default(true),
    accountDecisions: z.record(z.string(), nidhiReference).optional(),
  }).strict(),
]);

const READ_COMMANDS = new Set(['listClaimTaxReallocations', 'listLegacyTaxReviews', 'previewInternalFd', 'previewDepositScheme', 'reviewLegacyCompoundPayouts', 'quoteDeposit', 'listMaturities', 'getRdScheduleStatus']);
const MAKER_COMMANDS = new Set([
  'applyDeposit', 'quoteRdReceipt', 'quoteAccrualCorrection', 'quoteSettlement', 'proposeV2DeathClaim',
  'proposeDepositLimits', 'proposeDepositProduct', 'draftProductFromVersion',
  'proposeDepositProductRetirement', 'proposeLoanScheme', 'proposeLoanSchemeRetirement',
  'proposeRdReschedule', 'openSavingsAccount', 'postSavingsDeposit',
  'savePolicyRevisionDraft', 'submitPolicyRevision',
  'saveSchemeDraft', 'cloneSchemeDraft', 'submitSchemeVersion',
  'stageChartImport', 'saveDepositDraft', 'submitDepositApplication', 'stageDepositFunding',
  'dryRunLegacyMigration',
  'saveSavingsSchemeDraft',
  'submitSavingsSchemeVersion',
  'submitLegacyTaxReview',
  'submitClaimTaxReallocation',
]);

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const format = url.searchParams.get('format');
  const branchParam = url.searchParams.get('branchId') ?? url.searchParams.get('branch');
  const result = await getNidhiCustomerWorkspace(
    request.headers.get('x-branch-id') ?? (format === 'csv' || format === 'pdf' ? branchParam : null) ?? undefined,
  );
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  const accountId = url.searchParams.get('accountId');
  if (accountId) {
    try {
      const asOf = url.searchParams.get('asOf') && /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('asOf')!)
        ? url.searchParams.get('asOf')!
        : result.workspace.businessDate;
      const detail = await getDepositAccountDetail(result.staff, accountId, asOf);
      const branchCode = result.workspace.activeBranch.code ?? result.workspace.activeBranch.name;
      const branchLabel = `${result.workspace.activeBranch.name}${result.workspace.activeBranch.code ? ` (${result.workspace.activeBranch.code})` : ''}`;

      if (format === 'csv') {
        const headers = ['Date', 'Event', 'Reference', 'Deposit', 'Withdrawal/Refund', 'Interest', 'Principal Balance', 'Cumulative Deposited', 'Cumulative Interest', 'Accumulated Balance', 'Status'];
        const rows = (detail.timeline ?? []).map((r) => [
          r.date, r.label, r.reference, r.depositAmount, r.withdrawalAmount, r.interestAmount, r.principalBalance, r.cumulativeDeposited, r.cumulativeInterest, r.accumulatedBalance, r.status,
        ]);
        const csv = withNidhiDemoCsvWatermark(formatCsvRows(headers, rows), { mode: result.workspace.mode, asOf });
        const filename = buildNidhiReportFilename({
          reportKey: `${detail.account.kind.toLowerCase()}-timeline`,
          memberRef: detail.member.memberNumber,
          entityRef: detail.account.accountNumber,
          branchCode,
          asOf,
          ext: 'csv',
        });
        return buildCsvDownloadResponse(csv, filename);
      }

      if (format === 'pdf') {
        const m = detail.asOfMetrics;
        return buildPdfReportResponse({
          companyName: result.workspace.companyName,
          branchLabel,
          reportTitle: `${detail.account.kind === 'RD' ? 'Recurring Deposit (RD)' : 'Fixed Deposit (FD)'} Complete Timeline & Statement`,
          reportCode: detail.account.accountNumber,
          asOfDate: asOf,
          generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC',
          watermarkLabel: 'SANDBOX DEMO',
          orientation: 'landscape',
          metaPairs: [
            { label: 'Member Number', value: detail.member.memberNumber },
            { label: 'Member Name', value: detail.member.name },
            { label: 'Scheme', value: `${detail.product.name} (${detail.product.code}:${detail.product.versionCode})` },
            { label: 'Rate / Tenure', value: `${detail.account.annualRate}% p.a. / ${detail.account.tenureMonths} Months` },
            { label: 'Opened On', value: detail.account.openedOn },
            { label: 'Maturity Date', value: detail.account.maturityDate },
            { label: 'Nominee', value: detail.nominee.nomineeName ?? 'Verified' },
            { label: 'Status', value: detail.account.status.toUpperCase() },
          ],
          kpis: m ? [
            { label: 'Total Deposited Till Date', value: `₹${m.totalDepositedTillDate}` },
            { label: 'Interest Till Date', value: `₹${m.calculatedInterestTillDate}`, sub: `Posted GL: ₹${m.accruedInterestPosted}` },
            { label: 'Accumulated Till Date', value: `₹${m.accumulatedTillDate}`, sub: `Days elapsed: ${m.daysElapsed}` },
            { label: 'Projected Maturity Value', value: `₹${m.projectedMaturityValue}`, sub: `Remaining: ${m.daysRemaining}d` },
          ] : undefined,
          sections: [
            {
              title: 'Chronological Account Timeline',
              subtitle: `${detail.timeline?.length ?? 0} entries`,
              columns: [
                { label: 'Date', weight: 0.9 },
                { label: 'Event / Description', weight: 2.2 },
                { label: 'Ref', weight: 1.0 },
                { label: 'Deposit', align: 'right', weight: 0.95 },
                { label: 'Refund', align: 'right', weight: 0.85 },
                { label: 'Interest', align: 'right', weight: 0.85 },
                { label: 'Cum. Dep.', align: 'right', weight: 1.0 },
                { label: 'Cum. Int.', align: 'right', weight: 0.9 },
                { label: 'Accumulated', align: 'right', weight: 1.05 },
                { label: 'Status', weight: 0.8 },
              ],
              rows: (detail.timeline ?? []).map((r) => [
                r.date, r.label, r.reference, r.depositAmount, r.withdrawalAmount, r.interestAmount, r.cumulativeDeposited, r.cumulativeInterest, r.accumulatedBalance, r.status,
              ]),
            },
            ...(m?.rdComparison ? [{
              title: 'RD Maturity Methodology Comparison',
              subtitle: m.rdComparison.methodologyNote,
              columns: [
                { label: 'Chart Formula (Rs.100 Unit QC)', align: 'right' as const },
                { label: 'Exact Quarterly Compound', align: 'right' as const },
                { label: 'Simple Equal-Month', align: 'right' as const },
                { label: 'Actual / 365 Simple', align: 'right' as const },
                { label: 'Chart vs Simple Variance', align: 'right' as const },
              ],
              rows: [[
                `₹${m.rdComparison.chartUnitQuarterlyRounded}`,
                `₹${m.rdComparison.exactQuarterlyCompound}`,
                `₹${m.rdComparison.simpleEqualMonth}`,
                `₹${m.rdComparison.actual365Simple}`,
                `₹${m.rdComparison.chartVarianceVsSimple}`,
              ]],
            }] : []),
          ],
        }, {
          reportKey: `${detail.account.kind.toLowerCase()}-timeline`,
          memberRef: detail.member.memberNumber,
          entityRef: detail.account.accountNumber,
          branchCode,
          asOf,
        });
      }

      return withNoStore(ok(detail));
    } catch (err) {
      const code = err instanceof Error ? err.message : 'NIDHI_DEPOSIT_ACCOUNT_NOT_FOUND';
      return withNoStore(fail(code, code === 'NIDHI_DEPOSIT_ACCOUNT_NOT_FOUND' ? 404 : 400));
    }
  }

  return withNoStore(ok(await getNidhiCustomerDepositsData(result.staff)));
}

export async function POST(request: Request) {
  const live = bankSession();
  const profile = live ? {origin: process.env.NIDHI_MANUAL_ORIGIN} : getNidhiCustomerProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (
    request.headers.get('origin') !== profile.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    return withNoStore(fail('NIDHI_POLICY_ORIGIN_DENIED', 403));
  }

  const result = live ? { status:'ready' as const, staff:live.actor,
    workspace:{isReadOnlyViewer:false,financialAuthority:{ reviewer:live.reviewer }} } : await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return withNoStore(fail('NIDHI_DEPOSIT_COMMAND_INVALID', 400));
  try {
    await assertNidhiCustomerMutationAllowed(result, parsed.data.command);
  } catch {
    return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
  }

  const input = parsed.data;
  if (live && live.command !== input.command) return withNoStore(fail('NIDHI_SCOPE_DENIED',403));
  const reviewer = result.workspace.financialAuthority.reviewer;
  if (!READ_COMMANDS.has(input.command)) {
    const required =
      input.command === 'issueOrReprintFdCertificate'
        ? (input.mode === 'AMEND' ? 'checker' : 'maker')
        : (MAKER_COMMANDS.has(input.command) ? 'maker' : 'checker');
    if (reviewer !== required) {
      return withNoStore(fail(required === 'maker' ? 'NIDHI_MAKER_AUTHORITY_REQUIRED' : 'NIDHI_CHECKER_AUTHORITY_REQUIRED', 403));
    }
  }

  try {
    const actor = result.staff;
    const matrix = live?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;

    if (input.command === 'approveDepositLimits') {
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: input.workflowRequestId,
        operationKind: 'approveDepositLimits',
        subjectRef: input.limitsId,
      });
      const record = await approveNidhiDepositLimits(actor, input.limitsId, decisionId);
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'approveDepositLimits',
        subjectRef: input.limitsId,
      });
      return withNoStore(ok({ id: record.id, approvedAt: record.approvedAt }));
    }
    if (input.command === 'proposeDepositLimits') {
      const record = await proposeNidhiDepositLimits(actor, input.limits);
      return withNoStore(ok({ id: record.id, approvedAt: record.approvedAt }));
    }
    if (input.command === 'publishDepositProduct') {
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: input.workflowRequestId,
        operationKind: 'publishDepositProduct',
        subjectRef: input.versionId,
      });
      const record = await approveNidhiDepositProduct(actor, input.versionId, decisionId);
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'publishDepositProduct',
        subjectRef: input.versionId,
      });
      return withNoStore(ok({ id: record.id, versionCode: record.versionCode, approvedAt: record.approvedAt }));
    }
    if (input.command === 'proposeDepositProduct') {
      const record = await proposeNidhiDepositProduct(actor, input.version);
      return withNoStore(ok({ id: record.id, versionCode: record.versionCode, approvedAt: record.approvedAt }));
    }
    if (input.command === 'draftProductFromVersion') {
      const template = await prisma.nidhiDepositProductVersion.findFirst({
        where: { id: input.sourceVersionId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, approvedAt: { not: null } },
        include: { product: { select: { kind: true } } },
      });
      if (!template) return withNoStore(fail('NIDHI_DEPOSIT_PRODUCT_NOT_FOUND', 404));
      const terms = depositTerms.parse(template.terms);
      if (terms.rateBands.length !== input.rates.length) {
        return withNoStore(fail('NIDHI_DEPOSIT_RATE_BAND_INCOMPLETE', 400));
      }
      const evidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: input.evidenceHash,
        evidenceArtifactId: input.evidenceArtifactId,
        fallbackPayload: { code: input.code, versionCode: input.versionCode, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, rates: input.rates },
      });
      const record = await proposeNidhiDepositProduct(actor, {
        code: input.code, versionCode: input.versionCode, kind: depositKind.parse(template.product.kind),
        effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, evidenceHash,
        terms: { ...terms, rateBands: terms.rateBands.map((band, index) => ({ ...band, annualRate: input.rates[index] })) },
      });
      return withNoStore(ok({ id: record.id, versionCode: record.versionCode, approvedAt: record.approvedAt }));
    }
    if (input.command === 'previewInternalFd') return withNoStore(ok(await previewInternalFd(actor, input.input)));
    if (input.command === 'previewDepositScheme') {
      return withNoStore(ok(await previewDepositScheme(actor, input.input)));
    }
    if (input.command === 'listClaimTaxReallocations') return withNoStore(ok(await listClaimTaxReallocations(actor, input.input)));
    if (input.command === 'submitClaimTaxReallocation') return withNoStore(ok(await submitClaimTaxReallocation(actor, input.input)));
    if (input.command === 'decideClaimTaxReallocation') return withNoStore(ok(await decideClaimTaxReallocation(actor, input.input)));
    if (input.command === 'listLegacyTaxReviews') return withNoStore(ok(await listLegacyTaxReviews(actor, input.input)));
    if (input.command === 'submitLegacyTaxReview') return withNoStore(ok(await submitLegacyTaxReview(actor, input.input)));
    if (input.command === 'decideLegacyTaxReview') return withNoStore(ok(await decideLegacyTaxReview(actor, input.input)));
    if (input.command === 'reviewLegacyCompoundPayouts') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_CHECKER_AUTHORITY_REQUIRED', 403));
      return withNoStore(ok(await reviewLegacyCompoundPayouts(actor, input.input)));
    }
    if (input.command === 'quoteDeposit') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await quoteNidhiCustomerDeposit(actor, rest)));
    }
    if (input.command === 'listMaturities') {
      return withNoStore(ok(await listNidhiMaturities(actor, {
        asOf: input.asOf,
        through: input.through,
        kind: input.kind,
        query: input.query ?? '',
        cursor: input.cursor ?? null,
        limit: 50,
      })));
    }
    if (input.command === 'applyDeposit') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: rawHash,
        evidenceArtifactId,
        fallbackPayload: rest,
      });
      const created = await applyNidhiDepositAccount(actor, { ...rest, evidenceHash });
      return withNoStore(ok({
        id: created.id,
        accountNumber: created.accountNumber,
        kind: created.kind,
        status: created.status,
        maturityDate: created.maturityDate.toISOString().slice(0, 10),
      }));
    }
    if (input.command === 'approveDeposit') {
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: input.workflowRequestId,
        operationKind: 'openDeposit',
        subjectRef: input.accountId,
      });
      const approved = await approveNidhiDepositAccount(actor, input.accountId, decisionId);
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'openDeposit',
        subjectRef: input.accountId,
      });
      return withNoStore(ok({ id: approved.id, status: approved.status }));
    }
    if (input.command === 'fundFixedDeposit') {
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: input.workflowRequestId,
        operationKind: 'fundFixedDeposit',
        subjectRef: input.accountId,
      });
      const contribution = await fundNidhiFixedDeposit(actor, matrix, input.accountId, decisionId, input.settlementLineId);
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'fundFixedDeposit',
        subjectRef: input.accountId,
        financialEventId: contribution.eventId,
      });
      return withNoStore(ok({ id: contribution.id, eventId: contribution.eventId }));
    }
    if (input.command === 'quoteRdReceipt') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await quoteNidhiRecurringReceipt(actor, { ...rest, mode: 'BRANCH_CASH' })));
    }
    if (input.command === 'postRdReceipt') {
      const { command: _cmd, decisionId: rawDecisionId, workflowRequestId, ...rest } = input;
      void _cmd;
      const reqKey = rest.requestKey ?? `rd-rcp-${Date.now().toString(36)}`;
      let decisionId: string;
      let requestKey: string;
      if (rawDecisionId || workflowRequestId) {
        decisionId = await resolveDecisionIdForOperation(actor, {
          decisionId: rawDecisionId,
          workflowRequestId,
          operationKind: 'postRdReceipt',
          subjectRef: rest.accountId,
          expectedTarget: { requestKey: reqKey, valueDate: rest.valueDate },
        });
        requestKey = await approvedRequestKey(actor, decisionId, rest.requestKey);
      } else {
        const account = await prisma.nidhiDepositAccount.findFirstOrThrow({
          where: { id: rest.accountId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
          include: { productVersion: { include: { limits: { select: { policyVersionId: true } } } } },
        });
        if (account.makerId === actor.userId) return withNoStore(fail('NIDHI_SELF_APPROVAL_PROHIBITED', 403));
        const makerUser = await prisma.user.findUnique({ where: { id: account.makerId }, select: { role: true } });
        const makerActorForAcc = { ...actor, userId: account.makerId, role: makerUser?.role ?? 'admin' };
        const quoted = await quoteNidhiRecurringReceipt(makerActorForAcc, {
          accountId: rest.accountId,
          requestKey: reqKey,
          valueDate: rest.valueDate,
          amount: rest.amount,
          mode: 'BRANCH_CASH',
        });
        const dec = await recordSandboxPolicyDecision(
          makerActorForAcc,
          {
            decisionRef: nidhiPostingIntentRef(makerActorForAcc, matrix, quoted.draft),
            command: 'acceptDeposit',
            subjectRef: rest.accountId,
            facts: {
              tenantId: actor.tenantId,
              appType: actor.appType,
              branchId: actor.branchId,
              ref: quoted.draft.sourceRef,
              command: 'acceptDeposit',
              subjectId: rest.accountId,
              policyVersionId: account.productVersion.limits.policyVersionId,
              observedAt: new Date(),
              validUntil: new Date(Date.now() + 86_400_000),
              existingObligation: true,
              rules: { N01: 'PASS', N02: 'PASS', N04: 'PASS', N07: 'PASS', N13: 'PASS' },
            },
          },
        );
        decisionId = dec.id;
        requestKey = reqKey;
      }
      const contribution = await postNidhiRecurringReceipt(actor, matrix, { ...rest, requestKey, mode: 'BRANCH_CASH' }, decisionId);
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'postRdReceipt',
        subjectRef: rest.accountId,
        financialEventId: contribution.eventId,
      });
      return withNoStore(ok({ id: contribution.id, eventId: contribution.eventId }));
    }
    if (input.command === 'reverseDepositContribution') {
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: input.workflowRequestId,
        operationKind: 'reverseEvent',
        expectedTarget: { originalEventId: input.originalEventId },
      });
      const reversed = await runNidhiLedgerTransaction((tx) =>
        reverseNidhiSandboxEventInTx(tx, actor, {
          sourceRef: input.sourceRef,
          sequence: 1,
          businessDate: input.businessDate,
          decisionId,
          originalId: input.originalEventId,
        }),
      );
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'reverseEvent',
        subjectRef: input.originalEventId,
        financialEventId: reversed.event.id,
      });
      return withNoStore(ok({ eventId: reversed.event.id, replayed: reversed.replayed }));
    }
    if (input.command === 'quoteAccrualCorrection') {
      return withNoStore(ok(await quoteNidhiAccrualCorrection(actor, input.input)));
    }
    if (input.command === 'executeAccrualCorrection') {
      const { input: corrInput, workflowRequestId, ...decisions } = input;
      const correctionDecisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: decisions.correctionDecisionId,
        workflowRequestId,
        operationKind: 'accrualCorrection',
        subjectRef: corrInput.accountId,
      });
      const res = await executeNidhiAccrualCorrection(actor, matrix, corrInput, {
        expectedQuoteHash: decisions.expectedQuoteHash,
        correctionDecisionId,
        receiptDecisionId: decisions.receiptDecisionId,
        reversalDecisionId: decisions.reversalDecisionId,
        adjustmentDecisionId: decisions.adjustmentDecisionId,
      });
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: correctionDecisionId,
        operationKind: 'accrualCorrection',
        subjectRef: corrInput.accountId,
      });
      return withNoStore(ok({ id: res.correction.id, status: res.correction.status, replayed: res.replayed }));
    }
    if (input.command === 'proposeV2DeathClaim') {
      const { command: _cmd, ...proof } = input;
      void _cmd;
      const claim = await proposeV2DeathClaim(actor, proof);
      return withNoStore(ok({ id: claim.id, status: claim.status }));
    }
    if (input.command === 'reviewV2DeathClaim') {
      const claim = await reviewV2DeathClaim(actor, { claimId: input.claimId, action: input.action, notes: input.notes });
      return withNoStore(ok({ id: claim.id, status: claim.status }));
    }
    if (input.command === 'quoteSettlement') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      const settlement = await quoteNidhiSettlement(actor, { ...rest, evidenceHash });
      return withNoStore(ok({
        id: settlement.id,
        status: settlement.status,
        quoteHash: settlement.quoteHash,
        ...(live ? {elapsedMonths:settlement.elapsedMonths,eligibleRate:settlement.eligibleRate.toFixed(6),
          fundedPrincipal:settlement.fundedPrincipal.toFixed(2),grossEarnedInterest:settlement.grossEarnedInterest.toFixed(2),
          interestAlreadyPaid:settlement.interestAlreadyPaid.toFixed(2),taxWithheld:settlement.taxWithheld.toFixed(2),
          excessInterestRecovery:settlement.excessInterestRecovery.toFixed(2),reviewReason:settlement.reviewReason} : {}),
        control: settlement.control, comparison: settlement.comparison, overrides: settlement.overrides,
        netPayable: settlement.netPayable.toFixed(2),
        ...(rest.deathClaimId ? { reviewReason: settlement.reviewReason } : {}),
      }));
    }
    if (input.command === 'executeSettlement') {
      const { command: _cmd, workflowRequestId, decisionId: rawDecisionId, approvalDecisionId: rawApprovalDecisionId, unclaimedDecisionId: rawUnclaimedDecisionId, ...rest } = input;
      void _cmd;
      const settlementRow = await prisma.nidhiDepositSettlement.findFirstOrThrow({
        where: { id: rest.settlementId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
        select: { accountId: true, deathClaimId: true },
      });
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDecisionId,
        workflowRequestId,
        operationKind: 'approveSettlement',
        subjectRef: settlementRow.accountId,
        expectedTarget: { settlementId: rest.settlementId },
      });
      const approvalDecisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawApprovalDecisionId,
        operationKind: 'settlementLiability',
        subjectRef: settlementRow.accountId,
        expectedTarget: { settlementId: rest.settlementId, businessDate: rest.businessDate, postingKind: 'matured' },
      });
      const unclaimedDecisionId = rest.unclaimed
        ? await resolveDecisionIdForOperation(actor, {
            decisionId: rawUnclaimedDecisionId,
            operationKind: 'settlementLiability',
            subjectRef: settlementRow.accountId,
          })
        : rawUnclaimedDecisionId;
      const res = await executeNidhiSettlement(actor, matrix, {
        ...rest,
        // API decisionId identifies the closure. The ledger consumes the liability decision.
        approvalDecisionId: decisionId,
        decisionId: approvalDecisionId,
        ...(unclaimedDecisionId ? { unclaimedDecisionId } : {}),
      });
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'approveSettlement',
        subjectRef: settlementRow.accountId,
        financialEventId: res.settlement.liabilityEventId,
      });
      await markWorkflowExecuted(actor, {
        policyDecisionId: approvalDecisionId, financialEventId: res.settlement.liabilityEventId,
      });
      return withNoStore(ok({ id: res.settlement.id, status: res.settlement.status, replayed: res.replayed }));
    }
    if (input.command === 'settleMaturityPayout') {
      const { command: _cmd, workflowRequestId, decisionId: rawDecisionId, ...rest } = input;
      void _cmd;
      const death = await prisma.nidhiDepositSettlement.findFirst({
        where: { id: rest.settlementId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      });
      const claimId = death && await findV2DeathClaimForSettlement(prisma, actor, death);
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDecisionId,
        workflowRequestId,
        operationKind: 'maturityPayout',
        expectedTarget: { settlementId: rest.settlementId, ...(claimId || workflowRequestId
          ? { settlementLineId: rest.settlementLineId, businessDate: rest.businessDate } : {}) },
      });
      const res = await settleNidhiMaturityPayout(actor, matrix, { ...rest, decisionId });
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'maturityPayout',
        subjectRef: res.settlement.accountId,
        financialEventId: res.payoutEventId,
      });
      return withNoStore(ok({ id: res.settlement.id, status: res.settlement.status, replayed: res.replayed }));
    }
    if (input.command === 'settleUnclaimedMaturity') {
      const { command: _cmd, workflowRequestId, evidenceArtifactId, claimantEvidenceHash: rawClaimantHash, decisionId: rawDecisionId, claimantDecisionId: rawClaimantDecisionId, ...rest } = input;
      void _cmd;
      const claimantEvidenceHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: rawClaimantHash,
        evidenceArtifactId,
        fallbackPayload: rest,
      });
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDecisionId,
        workflowRequestId,
        operationKind: 'maturityPayout',
        expectedTarget: { settlementId: rest.settlementId },
      });
      const claimantDecisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawClaimantDecisionId,
        operationKind: 'unclaimedClaim',
        expectedTarget: { settlementId: rest.settlementId },
      });
      const res = await settleNidhiUnclaimedMaturity(actor, matrix, {
        ...rest,
        decisionId,
        claimantDecisionId,
        claimantEvidenceHash,
      });
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'maturityPayout',
        subjectRef: rest.settlementId,
      });
      return withNoStore(ok({ id: res.settlement.id, status: res.settlement.status, replayed: res.replayed }));
    }
    if (input.command === 'proposeDepositProductRetirement') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      return withNoStore(ok(await proposeDepositProductRetirement(actor, { ...rest, evidenceHash })));
    }
    if (input.command === 'approveDepositProductRetirement') {
      return withNoStore(ok(await approveDepositProductRetirement(actor, input.approvalId)));
    }
    if (input.command === 'proposeLoanScheme') {
      return withNoStore(ok(await proposeNidhiLoanScheme(actor, input.scheme)));
    }
    if (input.command === 'approveLoanScheme') {
      return withNoStore(ok(await approveNidhiLoanScheme(actor, input.approvalId)));
    }
    if (input.command === 'proposeLoanSchemeRetirement') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      return withNoStore(ok(await proposeLoanSchemeRetirement(actor, { ...rest, evidenceHash })));
    }
    if (input.command === 'approveLoanSchemeRetirement') {
      return withNoStore(ok(await approveLoanSchemeRetirement(actor, input.approvalId)));
    }
    if (input.command === 'issueOrReprintFdCertificate') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await issueOrReprintFdCertificate(actor, rest)));
    }
    if (input.command === 'savePolicyRevisionDraft') {
      return withNoStore(ok(await saveDepositPolicyRevisionDraft(actor, input.draft)));
    }
    if (input.command === 'submitPolicyRevision') {
      return withNoStore(ok(await submitDepositPolicyRevision(actor, input.revisionId)));
    }
    if (input.command === 'reviewPolicyRevision') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await reviewDepositPolicyRevision(actor, rest)));
    }
    if (input.command === 'saveSchemeDraft') {
      return withNoStore(ok(await saveDepositSchemeDraft(actor, input.draft)));
    }
    if (input.command === 'cloneSchemeDraft') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await cloneDepositSchemeAsDraft(actor, rest)));
    }
    if (input.command === 'submitSchemeVersion') {
      return withNoStore(ok(await submitDepositSchemeVersion(actor, input.versionId)));
    }
    if (input.command === 'reviewSchemeVersion') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await reviewDepositSchemeVersion(actor, rest)));
    }
    if (input.command === 'stageChartImport') {
      return withNoStore(ok(await stageDepositChartImport(actor, input.input)));
    }
    if (input.command === 'reviewChartImport') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await reviewDepositChartImport(actor, rest)));
    }
    if (input.command === 'saveDepositDraft') {
      return withNoStore(ok(await saveDepositApplicationDraft(actor, input.draft)));
    }
    if (input.command === 'submitDepositApplication') {
      return withNoStore(ok(await submitDepositApplicationWithWorkflow(actor, input.draft)));
    }
    if (input.command === 'reviewDepositApplication') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await reviewDepositApplication(actor, rest)));
    }
    if (input.command === 'stageDepositFunding') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await stageSyntheticFundingCreditForDeposit(actor, rest)));
    }
    if (input.command === 'confirmAndFundDeposit') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await confirmAndFundFixedDeposit(actor, rest)));
    }
    if (input.command === 'dryRunLegacyMigration') {
      return withNoStore(ok(await dryRunLegacyDepositMigration(actor, input.input)));
    }
    if (input.command === 'approveLegacyMigration') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await approveLegacyDepositMigrationBatch(actor, rest)));
    }
    if (input.command === 'placeFdLien') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await placeFdLien(actor, rest)));
    }
    if (input.command === 'releaseFdLien') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await releaseFdLien(actor, rest)));
    }
    if (input.command === 'substituteFdLien') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      return withNoStore(ok(await substituteFdLienCollateral(actor, { ...rest, evidenceHash })));
    }
    if (input.command === 'rejectSettlement') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await rejectNidhiSettlement(actor, rest)));
    }
    if (input.command === 'getRdScheduleStatus') {
      return withNoStore(ok(await getRdScheduleStatus(actor, input.accountId, input.businessDate, input.graceDays, input.lateFeeRatePct)));
    }
    if (input.command === 'proposeRdReschedule') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      return withNoStore(ok(await proposeRdReschedule(actor, rest)));
    }
    if (input.command === 'approveRdReschedule') {
      return withNoStore(ok(await approveRdReschedule(actor, input.approvalId)));
    }
    if (input.command === 'openSavingsAccount') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await openSavingsAccount(actor, rest)));
    }
    if (input.command === 'postSavingsDeposit') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await postSavingsDeposit(actor, rest)));
    }
    if (input.command === 'withdrawSavings') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await withdrawSavings(actor, rest)));
    }
    if (input.command === 'creditSavingsInterest') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await creditSavingsInterest(actor, rest)));
    }
    if (input.command === 'freezeOrCloseSavingsAccount') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await freezeOrCloseSavingsAccount(actor, rest)));
    }
    if (input.command === 'clearSavingsDeposit') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await clearSavingsDeposit(actor, rest)));
    }
    if (input.command === 'placeOrReleaseSavingsHold') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await placeOrReleaseSavingsHold(actor, rest)));
    }
    if (input.command === 'reverseSavingsTransaction') {
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await reverseSavingsTransaction(actor, rest)));
    }
    if (input.command === 'saveSavingsSchemeDraft') {
      return withNoStore(ok(await saveSavingsSchemeDraft(actor, input.scheme as Parameters<typeof saveSavingsSchemeDraft>[1])));
    }
    if (input.command === 'submitSavingsSchemeVersion') {
      return withNoStore(ok(await submitSavingsSchemeVersion(actor, input.schemeVersionId)));
    }
    if (input.command === 'reviewSavingsSchemeVersion') {
      return withNoStore(ok(await reviewSavingsSchemeVersion(actor, {
        schemeVersionId: input.schemeVersionId,
        decision: input.decision,
        reason: input.reason,
      })));
    }
    if (input.command === 'runDepositAccrualBatch') {
      return withNoStore(ok(await runNidhiDepositAccrualBatch(actor, matrix, {
        through: input.through,
        dryRun: input.dryRun,
        accountDecisions: input.accountDecisions,
        resolveDecision: input.accountDecisions ? undefined : async (account, draft) => {
          const maker = await prisma.user.findFirst({
            where: { id: account.makerId, tenantId: actor.tenantId, appType: actor.appType, status: 'active', deletedAt: null },
            select: { role: true },
          });
          if (!maker) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
          const makerActor = { ...actor, userId: account.makerId, role: maker.role };
          const decision = await recordSandboxPolicyDecision(makerActor, {
            decisionRef: nidhiPostingIntentRef(makerActor, matrix, draft),
            command: 'payInterest',
            subjectRef: draft.subjectRef,
            facts: {
              tenantId: actor.tenantId,
              appType: actor.appType,
              branchId: actor.branchId,
              ref: ['accrual', account.id, input.through].join('-'),
              command: 'payInterest',
              subjectId: draft.subjectRef,
              policyVersionId: account.policyVersionId,
              observedAt: new Date(),
              validUntil: new Date(Date.now() + 86_400_000),
              existingObligation: true,
              rules: { N01: 'PASS', N02: 'PASS', N03: 'PASS', N05: 'PASS', N06: 'PASS', N12: 'PASS', N13: 'PASS' },
            },
          });
          return decision.id;
        },
      })));
    }
    const { command: _cmd, workflowRequestId, evidenceArtifactId, newEvidenceHash: rawNewHash, approvalDecisionId: rawApprovalDec, liabilityDecisionId: rawLiabDec, renewalDecisionId: rawRenewDec, ...renewRest } = input;
    void _cmd;
    const settlementRow = await prisma.nidhiDepositSettlement.findFirstOrThrow({
      where: { id: renewRest.settlementId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      select: { accountId: true },
    });
    const newEvidenceHash = await resolveServerEvidenceHash(actor, {
      evidenceHash: rawNewHash,
      evidenceArtifactId,
      fallbackPayload: renewRest,
    });
    const approvalDecisionId = await resolveDecisionIdForOperation(actor, {
      decisionId: rawApprovalDec,
      workflowRequestId,
      operationKind: 'approveSettlement',
      subjectRef: settlementRow.accountId,
      expectedTarget: { settlementId: renewRest.settlementId },
    });
    const liabilityDecisionId = await resolveDecisionIdForOperation(actor, {
      decisionId: rawLiabDec,
      operationKind: 'settlementLiability',
      subjectRef: settlementRow.accountId,
    });
    const renewalDecisionId = await resolveDecisionIdForOperation(actor, {
      decisionId: rawRenewDec,
      operationKind: 'settlementLiability',
      subjectRef: settlementRow.accountId,
    });
    const renewed = await executeNidhiDepositRenewal(actor, matrix, {
      ...renewRest,
      newEvidenceHash,
      approvalDecisionId,
      liabilityDecisionId,
      renewalDecisionId,
    });
    await markWorkflowExecuted(actor, {
      requestId: workflowRequestId,
      policyDecisionId: approvalDecisionId,
      operationKind: 'approveSettlement',
      subjectRef: renewRest.settlementId,
    });
    return withNoStore(ok({
      settlementId: renewed.settlement.id,
      renewedAccountId: renewed.renewedAccountId,
      replayed: renewed.replayed,
    }));
  } catch (err) {
    const code = err instanceof Error && err.message.startsWith('NIDHI_') ? err.message : 'NIDHI_DEPOSIT_COMMAND_FAILED';
    if (code === 'NIDHI_DEPOSIT_COMMAND_FAILED') return withNoStore(fail(code, 500));
    return withNoStore(fail(code, code === 'NIDHI_CLAIM_TAX_REALLOCATION_NOT_FOUND' ? 404 : code.startsWith('NIDHI_') ? 400 : 500));
  }
}
