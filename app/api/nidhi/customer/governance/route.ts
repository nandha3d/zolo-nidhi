import { z } from 'zod';
import { fail, failWithData, ok } from '@/lib/api/v1-envelope';
import prisma from '@/lib/db';
import { evaluateNidhiApprovalFromServer } from '@/lib/nidhi/approvals';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from '@/lib/nidhi/approvalIntent';
import {
  getNidhiCustomerApprovalsData,
  getNidhiCustomerComplianceData,
  getNidhiCustomerReportDate,
  getNidhiCustomerReportAuthority,
} from '@/lib/nidhi/customerGovernance';
import { recordCustomerPolicyDecision, submitCustomerPolicyEvidence, verifyCustomerPolicyEvidence } from '@/lib/nidhi/customerPolicyDecision';
import { generateNidhiCustomerReportCsv } from '@/lib/nidhi/customerReports';
import { buildNidhiReportFilename } from '@/lib/nidhi/reportFilename';
import { buildCsvDownloadResponse, buildPdfFromCsvResponse, humanizeReportTitle } from '@/lib/nidhi/reportResponse';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import { getNidhiCustomerProfile } from '@/lib/nidhi/edition';
import { activateSandboxPolicyVersion, approveSandboxPolicyVersion, proposeSandboxPolicyVersion, rejectSandboxPolicyVersion, revokeSandboxPolicyVersion } from '@/lib/nidhi/policyStore';
import {
  approveLoanClassificationOverride,
  approveOtsSettlement,
  createTrackedReportExport,
  logRecoveryFollowUp,
  proposeOtsSettlement,
  recordLoanClassificationRun,
  runIdempotentProvisioningBatch,
} from '@/lib/nidhi/recoveryLifecycle';
import { otsSettlementSchema, recoveryFollowUpSchema, trackedExportSchema } from '@/lib/nidhi/recoveryProvisioningRules';
import {
  approveDocumentTemplate,
  approveRegulatoryCatalogue,
  completeAccessReview,
  createGrievanceCase,
  evaluateAccessReviewAndBundle,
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
  renderApprovedDocumentTemplate,
  resolveComplianceException,
  resolveSecurityIncident,
  runBusinessDateScheduledJob,
  runOpeningBalanceDryRunImport,
  setCompanyOperatingStatus,
  updateGrievanceCase,
  uploadScopedEvidenceArtifact,
} from '@/lib/nidhi/regulatoryGovernanceOps';
import { resolveMemberGrievance, reviewMemberServiceRequest } from '@/lib/nidhi/memberPortal';
import { scheduledJobInput } from '@/lib/nidhi/scheduledJobs';
import {
  companyOperatingStatusSchema,
  complianceExceptionSchema,
  documentTemplateSchema,
  grievanceTicketSchema,
  NIDHI_EVIDENCE_MAX_BYTES,
  openingBalanceRowSchema,
  securityIncidentSchema,
  statutoryFilingSchema,
} from '@/lib/nidhi/regulatoryDocRules';
import { resolveServerEvidenceHash } from '@/lib/nidhi/workflowOrchestrator';
import { buildPendingSourceRegister, isInvalidRegulatoryUrl } from '@/lib/nidhi/regulatorySourceCatalogue';
import { approveNidhiStatutoryInput, proposeNidhiStatutoryInput } from '@/lib/nidhi/reports';
import {
  approveOperationalPolicy,
  listOperationalPolicies,
  OPERATIONAL_POLICY_TYPES,
  proposeOperationalPolicy,
  signOffClosureLimit,
  rejectOperationalPolicy,
  revokeOperationalPolicy,
} from '@/lib/nidhi/governanceOperationalPolicies';

const policyVersionReference = z.string().trim().regex(/^[a-z0-9][a-z0-9_.-]{0,127}$/i);

const commandSchema = z.discriminatedUnion('command', [
  z.object({
    command: z.literal('proposePolicyVersion'),
    versionCode: policyVersionReference,
    legalEntityRef: policyVersionReference,
    legalRegime: policyVersionReference,
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    appliesFrom: z.iso.date(),
    appliesUntil: z.iso.date(),
    sourceRegister: z.array(
      z.object({
        sourceId: z.string().trim().min(1).max(64).optional(),
        ruleId: z.string().regex(/^N(?:0[1-9]|1[0-3])$/),
        url: z.string().url().refine((value) => value.startsWith('https://')),
        section: z.string().trim().min(1).max(191),
        title: z.string().trim().min(1).max(191).optional(),
        statuteRef: z.string().trim().min(1).max(191).optional(),
        reviewStatus: z.enum(['OFFICIAL_PORTAL', 'OFFICIAL_ARCHIVE_PENDING', 'OFFICIAL_ARCHIVE_VERIFIED', 'SYNTHETIC_TRAINING_FIXTURE']).optional(),
      }).strict(),
    ).min(1).optional(),
  }).strict(),
  z.object({
    command: z.literal('approvePolicyVersion'),
    versionId: nidhiReference,
    expectedCanonicalDigest: nidhiEvidenceHash,
    signedHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    reviewedConfirmed: z.boolean().optional(),
  }).strict(),
  z.object({
    command: z.literal('rejectPolicyVersion'),
    versionId: nidhiReference,
    reason: z.string().trim().min(8).max(500),
  }).strict(),
  z.object({
    command: z.literal('revokePolicyVersion'),
    versionId: nidhiReference,
    reason: z.string().trim().min(8).max(500),
  }).strict(),
  z.object({
    command: z.literal('activatePolicyVersion'),
    versionId: nidhiReference,
    authorizationNote: z.string().trim().min(8).max(500),
  }).strict(),
  z.object({
    command: z.literal('recordPolicyDecision'),
    evidenceId: nidhiReference,
    target: z.record(z.string(), z.unknown()),
  }).strict(),
  z.object({
    command: z.literal('submitPolicyEvidence'),
    evidenceRef: nidhiReference,
    evidenceHash: nidhiEvidenceHash,
    reason: z.string().trim().min(8).max(500),
    ruleOutcomes: z.record(z.string(), z.enum(['PASS', 'FAIL', 'UNRESOLVED'])),
    target: z.record(z.string(), z.unknown()),
  }).strict(),
  z.object({
    command: z.literal('verifyPolicyEvidence'),
    evidenceId: nidhiReference,
    review: z.enum(['VERIFIED', 'REJECTED']),
    notes: z.string().trim().min(8).max(500),
  }).strict(),
  z.object({
    command: z.literal('evaluateApproval'),
    approvalRequestId: nidhiReference,
    action: z.enum(['APPROVE', 'REJECT']),
    reviewNotes: z.string().trim().min(2).max(500).optional(),
    expectedPayloadHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    command: z.literal('proposeStatutoryInput'),
    asOfDate: z.iso.date(),
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date(),
    paidUpEquityShareCapital: nidhiMoney,
    netOwnedFunds: nidhiMoney,
    eligibleUnencumberedReserve: nidhiMoney,
    approvedReserveReferenceDate: z.iso.date(),
    npaGrossAmount: nidhiMoney,
    npaProvisionHeld: nidhiMoney,
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    sourceDocumentRef: z.string().trim().min(2).max(191),
    caReviewerId: nidhiReference,
    csReviewerId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveStatutoryInput'),
    statutoryInputId: nidhiReference,
    evidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    command: z.literal('classifyLoanAsset'),
    loanId: nidhiReference,
    asOfDate: z.iso.date(),
    daysPastDue: z.number().int().min(0).max(5000),
    overrideClass: z.enum(['STANDARD', 'SUB_STANDARD', 'DOUBTFUL_1', 'DOUBTFUL_2', 'DOUBTFUL_3', 'LOSS']).optional(),
    overrideReason: z.string().trim().min(5).max(255).optional(),
    evidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveClassificationOverride'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('runProvisioningBatch'),
    batchRef: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
    businessDate: z.iso.date(),
    entries: z.array(
      z.object({
        loanId: nidhiReference,
        outstandingPrincipal: nidhiMoney,
        provisionRatePct: nidhiMoney,
        previousProvision: nidhiMoney,
      }).strict(),
    ).min(1),
  }).strict(),
  recoveryFollowUpSchema.extend({ command: z.literal('logRecoveryFollowUp') }).strict(),
  otsSettlementSchema.extend({ command: z.literal('proposeOtsSettlement') }).strict(),
  z.object({ command: z.literal('approveOtsSettlement'), approvalId: nidhiReference }).strict(),
  trackedExportSchema.extend({ command: z.literal('createTrackedExport') }).strict(),
  companyOperatingStatusSchema.extend({ command: z.literal('setCompanyOperatingStatus') }).strict(),
  statutoryFilingSchema.extend({ command: z.literal('recordStatutoryFilingSrn') }).strict(),
  complianceExceptionSchema.extend({ command: z.literal('logComplianceException') }).strict(),
  z.object({
    command: z.literal('resolveComplianceException'),
    exceptionCode: z.string().trim().min(2).max(128),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    resolutionNote: z.string().trim().min(5).max(500),
  }).strict(),
  documentTemplateSchema.extend({ command: z.literal('proposeDocumentTemplate') }).strict(),
  z.object({
    command: z.literal('approveDocumentTemplate'),
    templateCode: z.string().trim().min(2).max(64),
    version: z.number().int().positive(),
  }).strict(),
  grievanceTicketSchema.extend({ command: z.literal('createGrievanceCase') }).strict(),
  scheduledJobInput.extend({ command: z.literal('runScheduledJob') }).strict(),
  z.object({
    command: z.literal('recordBackupRestoreDrill'),
    drillRef: z.string().trim().min(2).max(128),
    rpoMinutes: z.number().int().nonnegative(),
    rtoMinutes: z.number().int().nonnegative(),
    ledgerChecksum: nidhiEvidenceHash,
  }).strict(),
  z.object({
    command: z.literal('runOpeningBalanceDryRun'),
    rows: z.array(openingBalanceRowSchema).min(1),
  }).strict(),
  z.object({ command: z.literal('generateAuditBundle') }).strict(),
  z.object({
    command: z.literal('renderDocumentTemplate'),
    templateCode: z.string().trim().min(2).max(64),
    version: z.number().int().positive(),
    variables: z.record(z.string(), z.string()),
  }).strict(),
  z.object({
    command: z.literal('manageMemberConsent'),
    customerId: nidhiReference,
    channel: z.enum(['SMS', 'EMAIL', 'WHATSAPP']),
    granted: z.boolean(),
    purpose: z.string().trim().min(3).max(200),
  }).strict(),
  z.object({
    command: z.literal('queueDocumentReminder'),
    reminderRef: nidhiReference,
    customerId: nidhiReference,
    channel: z.enum(['SMS', 'EMAIL', 'WHATSAPP']),
    templateCode: z.string().trim().min(2).max(64),
    version: z.number().int().positive(),
    message: z.string().trim().min(3).max(500),
  }).strict(),
  z.object({
    command: z.literal('updateGrievanceCase'),
    ticketRef: nidhiReference,
    status: z.enum(['ACKNOWLEDGED', 'ESCALATED', 'RESOLVED', 'CLOSED']),
    note: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('queryAuditExplorer'),
    entityType: z.string().trim().min(1).max(64).optional(),
    action: z.string().trim().min(1).max(64).optional(),
    entityId: z.string().trim().min(1).max(128).optional(),
    correlationId: z.string().trim().min(1).max(128).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }).strict(),
  z.object({
    command: z.literal('exportAuditBundle'),
    entityType: z.string().trim().min(1).max(64).optional(),
    action: z.string().trim().min(1).max(64).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }).strict(),
  z.object({
    command: z.literal('proposeAccessReview'),
    reviewRef: nidhiReference,
    notes: z.string().trim().min(3).max(300),
  }).strict(),
  z.object({
    command: z.literal('completeAccessReview'),
    reviewRef: nidhiReference,
    decisionNote: z.string().trim().min(3).max(300),
  }).strict(),
  z.object({
    command: z.literal('executePrivacyRedaction'),
    customerId: nidhiReference,
    hasLegalHold: z.boolean().optional(),
  }).strict(),
  securityIncidentSchema.extend({ command: z.literal('openSecurityIncident') }).strict(),
  z.object({
    command: z.literal('resolveSecurityIncident'),
    incidentRef: nidhiReference,
    containmentAction: z.string().trim().min(3).max(300),
    resolutionNote: z.string().trim().min(5).max(500),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('proposeRegulatoryCatalogue'),
    versionCode: nidhiReference,
    rulesCount: z.number().int().positive(),
    sourceCitation: z.string().trim().min(3).max(200),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveRegulatoryCatalogue'),
    versionCode: nidhiReference,
    expectedHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({ command: z.literal('getStatutoryFilingCalendar') }).strict(),
  z.object({
    command: z.literal('listOperationalPolicies'),
    policyType: z.enum(OPERATIONAL_POLICY_TYPES).optional(),
  }).strict(),
  z.object({
    command: z.literal('signOffClosureLimit'),
    expectedRevision: z.number().int().positive().optional(),
    requestId: nidhiReference, expectedQuoteHash: nidhiEvidenceHash, amount: nidhiMoney,
  }).strict(),
  z.object({
    command: z.literal('proposeOperationalPolicy'),
    policyType: z.enum(OPERATIONAL_POLICY_TYPES),
    policyCode: z.string().trim().min(3).max(48),
    title: z.string().trim().min(3).max(160),
    boardResolutionRef: z.string().trim().max(191).nullable().optional(),
    delegatedAuthorityRef: z.string().trim().max(191).nullable().optional(),
    payload: z.record(z.string(), z.unknown()),
  }).strict(),
  z.object({
    command: z.literal('approveOperationalPolicy'),
    policyId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('rejectOperationalPolicy'),
    policyId: nidhiReference,
    reason: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('revokeOperationalPolicy'),
    policyId: nidhiReference,
    reason: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('reviewMemberServiceRequest'),
    requestId: z.string().trim().min(1).max(64),
    action: z.enum(['VERIFY', 'APPROVE', 'REJECT']),
    note: z.string().trim().min(3).max(300),
  }).strict(),
  z.object({
    command: z.literal('resolveMemberGrievance'),
    caseId: z.string().trim().min(1).max(64),
    status: z.enum(['ACKNOWLEDGED', 'ESCALATED', 'RESOLVED', 'CLOSED']),
    note: z.string().trim().min(3).max(400),
  }).strict(),
]);

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const reportCode = query.get('report');
  const result = await getNidhiCustomerWorkspace(
    request.headers.get('x-branch-id') ?? (reportCode ? query.get('branchId') : null) ?? undefined,
  );
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));
  if (!result.workspace.capabilities.viewGovernance && !result.workspace.capabilities.adminCompany) {
    return withNoStore(fail('NIDHI_GOVERNANCE_READ_FORBIDDEN', 403));
  }
  const asOf = getNidhiCustomerReportDate(query.get('asOf'), result.workspace.businessDate);
  if (!asOf) return withNoStore(fail('NIDHI_GOVERNANCE_DATE_INVALID', 400));
  const reviewer = result.workspace.financialAuthority.reviewer;

  const evCategory = query.get('evidenceCategory');
  if (evCategory === 'DOCUMENT' || evCategory === 'GRIEVANCE') {
    if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    const subjectRef = nidhiReference.safeParse(query.get('subjectRef'));
    const revision = z.string().trim().min(1).max(64).safeParse(query.get('revision'));
    if (!subjectRef.success || !revision.success) return withNoStore(fail('NIDHI_GOVERNANCE_COMMAND_INVALID', 400));
    try {
      const { content, mimeType, extension } = evCategory === 'DOCUMENT'
        ? await readScopedEvidenceArtifact(result.staff, subjectRef.data, revision.data)
        : await readGrievanceEvidence(result.staff, subjectRef.data, revision.data);
      return withNoStore(new Response(new Uint8Array(content), {
        headers: {
          'Content-Type': mimeType,
          'Content-Disposition': `attachment; filename="${evCategory.toLowerCase()}-evidence.${extension}"`,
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

  if (reportCode !== null) {
    try {
      const format = query.get('format') === 'pdf' ? 'pdf' : 'csv';
      const branchCode = result.workspace.activeBranch.code ?? result.workspace.activeBranch.name;
      const branchLabel = `${result.workspace.activeBranch.name}${result.workspace.activeBranch.code ? ` (${result.workspace.activeBranch.code})` : ''}`;
      const { filename, csv } = await generateNidhiCustomerReportCsv(result.staff, reportCode, asOf);
      const uniqueCsvName = buildNidhiReportFilename({
        reportKey: reportCode.toLowerCase(),
        branchCode,
        asOf,
        ext: 'csv',
      });
      await prisma.auditLog.create({
        data: {
          tenantId: result.staff.tenantId,
          userId: result.staff.userId,
          action: 'nidhi_customer_report_download',
          entityType: 'nidhi_report',
          entityId: reportCode,
          newValue: JSON.stringify({ branchId: result.staff.branchId, asOf, format }),
        },
      });
      if (format === 'pdf') {
        return buildPdfFromCsvResponse({
          csv,
          csvFilename: uniqueCsvName || filename,
          reportTitle: humanizeReportTitle(reportCode),
          reportCode,
          companyName: result.workspace.companyName,
          branchLabel,
          branchCode,
          asOfDate: asOf,
        });
      }
      return buildCsvDownloadResponse(csv, uniqueCsvName || filename);
    } catch (err) {
      const code = err instanceof Error ? err.message : 'NIDHI_COMPLIANCE_REPORT_UNAVAILABLE';
      if (['NIDHI_POLICY_CHECKER_REQUIRED', 'NIDHI_POLICY_AUTHORITY_DENIED'].includes(code)) {
        return withNoStore(fail(code, 403));
      }
      if (code === 'NIDHI_REPORT_NOT_FOUND') return withNoStore(fail(code, 404));
      return withNoStore(fail(code.startsWith('NIDHI_') ? code : 'NIDHI_COMPLIANCE_REPORT_UNAVAILABLE', 409));
    }
  }

  const [approvals, compliance] = await Promise.all([
    getNidhiCustomerApprovalsData(result.staff, reviewer),
    getNidhiCustomerComplianceData(result.staff, asOf, reviewer),
  ]);
  return withNoStore(ok({ approvals, compliance }));
}

function governanceFixHint(field: string, issue: z.ZodIssue): string {
  if (field === 'caReviewerId' || field === 'csReviewerId' || field === 'evidenceArtifactId') {
    return 'Use lowercase letters (a-z), digits (0-9), "_", ".", or "-" with no spaces or uppercase letters (for example: "ca-sandbox-01").';
  }
  if (
    field === 'paidUpEquityShareCapital' ||
    field === 'netOwnedFunds' ||
    field === 'eligibleUnencumberedReserve' ||
    field === 'npaGrossAmount' ||
    field === 'npaProvisionHeld'
  ) {
    return 'Enter a non-negative amount with up to 2 decimal places and no commas or currency symbols (for example: "1000000.00").';
  }
  if (
    field === 'asOfDate' ||
    field === 'effectiveFrom' ||
    field === 'effectiveTo' ||
    field === 'approvedReserveReferenceDate'
  ) {
    return 'Enter a valid calendar date in YYYY-MM-DD format.';
  }
  if (field === 'sourceDocumentRef') {
    return 'Enter a document reference between 2 and 191 characters (for example: "CA-CERT-SANDBOX-01").';
  }
  return issue.message;
}

function buildGovernanceValidationFailure(error: z.ZodError) {
  const issues = error.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.join('.') : 'command';
    return {
      field,
      message: issue.message,
      howToFix: governanceFixHint(field, issue),
    };
  });
  return {
    issues,
    remediation: issues.map((item) => `${item.field}: ${item.howToFix}`).join(' '),
  };
}

export async function POST(request: Request) {
  const profile = getNidhiCustomerProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  const contentType = request.headers.get('content-type') ?? '';
  const mediaType = contentType.split(';')[0].trim();
  if (
    request.headers.get('origin') !== profile.origin ||
    (mediaType !== 'application/json' && mediaType !== 'multipart/form-data')
  ) {
    return withNoStore(fail('NIDHI_POLICY_ORIGIN_DENIED', 403));
  }

  const result = await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));
  if (!result.workspace.capabilities.viewGovernance && !result.workspace.capabilities.adminCompany) {
    return withNoStore(fail('NIDHI_GOVERNANCE_READ_FORBIDDEN', 403));
  }

  if (mediaType === 'multipart/form-data') {
    try {
      await assertNidhiCustomerMutationAllowed(result, 'uploadScopedEvidence');
    } catch {
      return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
    }
    if (result.workspace.financialAuthority.reviewer !== 'maker') {
      return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
    }
    try {
      if (Number(request.headers.get('content-length')) > NIDHI_EVIDENCE_MAX_BYTES) {
        return withNoStore(fail('NIDHI_EVIDENCE_SIZE_INVALID', 413));
      }
      const form = await request.formData();
      const artifactRef = nidhiReference.parse(form.get('artifactRef'));
      const entityType = z.string().trim().min(2).max(64).parse(form.get('entityType'));
      const entityId = nidhiReference.parse(form.get('entityId'));
      const revision = z.string().trim().min(1).max(64).parse(form.get('revision'));
      const legalHold = form.get('legalHold') === 'true';
      const proof = form.get('proof');
      if (!(proof instanceof File)) return withNoStore(fail('NIDHI_GOVERNANCE_COMMAND_INVALID', 400));
      const stored = await uploadScopedEvidenceArtifact(
        result.staff,
        { artifactRef, entityType, entityId, revision, legalHold },
        Buffer.from(await proof.arrayBuffer()),
        proof.type,
      );
      return withNoStore(ok(stored));
    } catch (error) {
      const code = error instanceof Error ? error.message : 'NIDHI_EVIDENCE_UPLOAD_FAILED';
      if (code === 'NIDHI_EVIDENCE_SIZE_INVALID') return withNoStore(fail(code, 413));
      if (code === 'NIDHI_EVIDENCE_REVISION_CONFLICT') return withNoStore(fail(code, 409));
      return withNoStore(fail(code.startsWith('NIDHI_') ? code : 'NIDHI_EVIDENCE_UPLOAD_FAILED', 400));
    }
  }

  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return withNoStore(
      failWithData('NIDHI_GOVERNANCE_COMMAND_INVALID', 400, buildGovernanceValidationFailure(parsed.error)),
    );
  }
  try {
    await assertNidhiCustomerMutationAllowed(result, parsed.data.command);
  } catch {
    return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
  }

  const reviewer = result.workspace.financialAuthority.reviewer;
  try {
    const input = parsed.data;
    if (input.command === 'proposePolicyVersion') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      if (input.appliesUntil <= input.appliesFrom) {
        return withNoStore(fail('NIDHI_INVALID_EFFECTIVE_WINDOW', 400));
      }
      if (input.sourceRegister?.some((s) => isInvalidRegulatoryUrl(s.url))) {
        return withNoStore(fail('NIDHI_INVALID_REGULATORY_SOURCE_URL', 400));
      }
      const sourceRegister = input.sourceRegister ?? buildPendingSourceRegister(input.legalRegime).map((s) => ({
        sourceId: s.sourceId,
        ruleId: s.ruleId,
        url: s.url,
        section: s.section,
        title: s.title,
        statuteRef: s.statuteRef,
        reviewStatus: s.reviewStatus === 'OFFICIAL_ARCHIVE_PENDING' ? 'OFFICIAL_ARCHIVE_PENDING' as const : undefined,
      }));
      const coveredFamilies = new Set(sourceRegister.map((s) => s.ruleId));
      if (coveredFamilies.size < 13) {
        return withNoStore(fail('NIDHI_POLICY_INCOMPLETE_FAMILIES', 400));
      }
      const evidenceHash = await resolveServerEvidenceHash(result.staff, {
        evidenceHash: input.evidenceHash,
        evidenceArtifactId: input.evidenceArtifactId,
        fallbackPayload: {
          versionCode: input.versionCode,
          legalEntityRef: input.legalEntityRef,
          legalRegime: input.legalRegime,
          appliesFrom: input.appliesFrom,
          appliesUntil: input.appliesUntil,
          sourceRegister,
        },
      });
      const version = await proposeSandboxPolicyVersion(result.staff, {
        versionCode: input.versionCode,
        legalEntityRef: input.legalEntityRef,
        legalRegime: input.legalRegime,
        evidenceHash,
        appliesFrom: new Date(`${input.appliesFrom}T00:00:00.000Z`),
        appliesUntil: new Date(`${input.appliesUntil}T00:00:00.000Z`),
        sourceRegister,
      });
      return withNoStore(ok({ id: version.id, versionCode: version.versionCode }));
    }
    if (input.command === 'approvePolicyVersion') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      let signedHash = input.signedHash;
      if (!signedHash) {
        if (input.evidenceArtifactId) {
          signedHash = await resolveServerEvidenceHash(result.staff, {
            evidenceArtifactId: input.evidenceArtifactId,
            fallbackPayload: { versionId: input.versionId },
          });
        } else {
          const ver = await prisma.nidhiPolicyVersion.findFirst({
            where: { id: input.versionId, tenantId: result.staff.tenantId, appType: result.staff.appType },
            select: { evidenceHash: true },
          });
          if (!ver) return withNoStore(fail('NIDHI_POLICY_VERSION_NOT_FOUND', 404));
          signedHash = ver.evidenceHash;
        }
      }
      const approval = await approveSandboxPolicyVersion(result.staff, input.versionId, signedHash, {
        expectedCanonicalDigest: input.expectedCanonicalDigest,
      });
      return withNoStore(ok({ versionId: approval.versionId, approvedAt: approval.approvedAt }));
    }
    if (input.command === 'rejectPolicyVersion') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      return withNoStore(ok(await rejectSandboxPolicyVersion(result.staff, input.versionId, input.reason)));
    }
    if (input.command === 'revokePolicyVersion') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      return withNoStore(ok(await revokeSandboxPolicyVersion(result.staff, input.versionId, input.reason)));
    }
    if (input.command === 'activatePolicyVersion') {
      if (result.staff.role !== 'superadmin' || result.workspace.isReadOnlyViewer) {
        return withNoStore(fail('NIDHI_OWNER_ACTIVATION_REQUIRED', 403));
      }
      return withNoStore(ok(await activateSandboxPolicyVersion(result.staff, input.versionId, input.authorizationNote)));
    }
    if (input.command === 'recordPolicyDecision') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const saved = await recordCustomerPolicyDecision(result.staff, input.evidenceId, input.target);
      return withNoStore(ok(saved));
    }
    if (input.command === 'submitPolicyEvidence') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const { command: _command, ...evidence } = input;
      void _command;
      return withNoStore(ok(await submitCustomerPolicyEvidence(result.staff, evidence)));
    }
    if (input.command === 'verifyPolicyEvidence') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      return withNoStore(ok(await verifyCustomerPolicyEvidence(result.staff, input.evidenceId, input.review, input.notes)));
    }
    if (input.command === 'evaluateApproval') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      const decision = await evaluateNidhiApprovalFromServer(result.staff, {
        approvalRequestId: input.approvalRequestId,
        action: input.action,
        reviewNotes: input.reviewNotes,
        expectedPayloadHash: input.expectedPayloadHash,
      });
      return withNoStore(ok(decision));
    }
    if (input.command === 'proposeStatutoryInput') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      if (input.effectiveFrom > input.effectiveTo) {
        return withNoStore(
          failWithData('NIDHI_STATUTORY_EFFECTIVE_WINDOW_INVALID', 400, {
            issues: [
              {
                field: 'effectiveTo',
                message: `effectiveTo (${input.effectiveTo}) is earlier than effectiveFrom (${input.effectiveFrom}).`,
                howToFix: `Set "Period to" on or after "Period from" (${input.effectiveFrom}).`,
              },
            ],
            remediation: `Set "Period to" on or after "Period from" (${input.effectiveFrom}).`,
          }),
        );
      }
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(result.staff, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      const created = await proposeNidhiStatutoryInput(result.staff, { ...rest, evidenceHash });
      return withNoStore(ok({ id: created.id, asOfDate: created.asOfDate.toISOString().slice(0, 10) }));
    }
    if (input.command === 'classifyLoanAsset') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await recordLoanClassificationRun(result.staff, rest)));
    }
    if (input.command === 'approveClassificationOverride') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      return withNoStore(ok(await approveLoanClassificationOverride(result.staff, input.approvalId)));
    }
    if (input.command === 'runProvisioningBatch') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await runIdempotentProvisioningBatch(result.staff, rest)));
    }
    if (input.command === 'logRecoveryFollowUp') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await logRecoveryFollowUp(result.staff, rest)));
    }
    if (input.command === 'proposeOtsSettlement') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const { command: _cmd, ...rest } = input;
      const app = await proposeOtsSettlement(result.staff, rest);
      return withNoStore(ok({ approvalId: app.id, status: app.status }));
    }
    if (input.command === 'approveOtsSettlement') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      return withNoStore(ok(await approveOtsSettlement(result.staff, input.approvalId)));
    }
    if (input.command === 'createTrackedExport') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await createTrackedReportExport(result.staff, rest)));
    }
    if (input.command === 'setCompanyOperatingStatus') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await setCompanyOperatingStatus(result.staff, rest)));
    }
    if (input.command === 'recordStatutoryFilingSrn') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await recordStatutoryFilingSrn(result.staff, rest)));
    }
    if (input.command === 'logComplianceException') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await logComplianceException(result.staff, rest)));
    }
    if (input.command === 'resolveComplianceException') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(result.staff, {
        evidenceHash: rawHash,
        evidenceArtifactId,
        fallbackPayload: rest,
      });
      return withNoStore(ok(await resolveComplianceException(result.staff, { ...rest, evidenceHash })));
    }
    if (input.command === 'proposeDocumentTemplate') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await proposeDocumentTemplate(result.staff, rest)));
    }
    if (input.command === 'approveDocumentTemplate') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      return withNoStore(ok(await approveDocumentTemplate(result.staff, input)));
    }
    if (input.command === 'createGrievanceCase') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await createGrievanceCase(result.staff, rest)));
    }
    if (input.command === 'runScheduledJob') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      const { command: _command, ...job } = input;
      return withNoStore(ok(await runBusinessDateScheduledJob(result.staff, job)));
    }
    if (input.command === 'recordBackupRestoreDrill') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      return withNoStore(ok(await recordBackupRestoreDrill(result.staff, input)));
    }
    if (input.command === 'runOpeningBalanceDryRun') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await runOpeningBalanceDryRunImport(result.staff, input.rows)));
    }
    if (input.command === 'generateAuditBundle') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await evaluateAccessReviewAndBundle(result.staff)));
    }
    if (input.command === 'renderDocumentTemplate') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await renderApprovedDocumentTemplate(result.staff, input)));
    }
    if (input.command === 'manageMemberConsent') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      return withNoStore(ok(await manageMemberConsent(result.staff, input)));
    }
    if (input.command === 'queueDocumentReminder') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await queueDocumentReminder(result.staff, input)));
    }
    if (input.command === 'updateGrievanceCase') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await updateGrievanceCase(result.staff, input)));
    }
    if (input.command === 'queryAuditExplorer') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await queryNidhiAuditExplorer(result.staff, input)));
    }
    if (input.command === 'exportAuditBundle') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await exportScopedAuditBundle(result.staff, input)));
    }
    if (input.command === 'proposeAccessReview') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      return withNoStore(ok(await proposeAccessReview(result.staff, input)));
    }
    if (input.command === 'completeAccessReview') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      return withNoStore(ok(await completeAccessReview(result.staff, input.reviewRef, input.decisionNote)));
    }
    if (input.command === 'executePrivacyRedaction') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      return withNoStore(ok(await executePrivacyRedaction(result.staff, input.customerId, input.hasLegalHold)));
    }
    if (input.command === 'openSecurityIncident') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      const { command: _cmd, ...rest } = input;
      return withNoStore(ok(await openSecurityIncident(result.staff, rest)));
    }
    if (input.command === 'resolveSecurityIncident') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      const { evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      const evidenceHash = await resolveServerEvidenceHash(result.staff, {
        evidenceHash: rawHash,
        evidenceArtifactId,
        fallbackPayload: rest,
      });
      return withNoStore(ok(await resolveSecurityIncident(result.staff, { ...rest, evidenceHash })));
    }
    if (input.command === 'proposeRegulatoryCatalogue') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const { evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      const evidenceHash = await resolveServerEvidenceHash(result.staff, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      return withNoStore(ok(await proposeRegulatoryCatalogue(result.staff, { ...rest, evidenceHash })));
    }
    if (input.command === 'approveRegulatoryCatalogue') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      let expectedHash = input.expectedHash;
      if (!expectedHash) {
        const setting = await prisma.appSetting.findFirst({
          where: { tenantId: result.staff.tenantId, group: 'nidhi_reg_catalogue', key: { contains: input.versionCode } },
          select: { value: true },
        });
        const parsedCat = setting?.value ? (JSON.parse(setting.value) as { evidenceHash?: string }) : {};
        expectedHash = parsedCat.evidenceHash ?? '';
      }
      return withNoStore(ok(await approveRegulatoryCatalogue(result.staff, input.versionCode, expectedHash)));
    }
    if (input.command === 'getStatutoryFilingCalendar') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await getNidhiStatutoryFilingCalendar(result.staff, result.workspace.businessDate)));
    }
    if (input.command === 'listOperationalPolicies') {
      const policies = await listOperationalPolicies(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.policyType,
      );
      return withNoStore(ok({ policies, policyTypes: OPERATIONAL_POLICY_TYPES }));
    }
    if (input.command === 'signOffClosureLimit') {
      return withNoStore(ok(await signOffClosureLimit(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer }, input,
      )));
    }
    if (input.command === 'proposeOperationalPolicy') {
      const policy = await proposeOperationalPolicy(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input,
      );
      return withNoStore(ok({ policy }));
    }
    if (input.command === 'approveOperationalPolicy') {
      const policy = await approveOperationalPolicy(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.policyId,
      );
      return withNoStore(ok({ policy }));
    }
    if (input.command === 'rejectOperationalPolicy') {
      const policy = await rejectOperationalPolicy(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.policyId,
        input.reason,
      );
      return withNoStore(ok({ policy }));
    }
    if (input.command === 'revokeOperationalPolicy') {
      const policy = await revokeOperationalPolicy(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.policyId,
        input.reason,
      );
      return withNoStore(ok({ policy }));
    }
    if (input.command === 'reviewMemberServiceRequest') {
      if (reviewer !== (input.action === 'VERIFY' ? 'maker' : 'checker')) {
        return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      }
      return withNoStore(ok(await reviewMemberServiceRequest(result.staff, input)));
    }
    if (input.command === 'resolveMemberGrievance') {
      if (!reviewer) return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
      return withNoStore(ok(await resolveMemberGrievance(result.staff, input)));
    }
    if (!(await getNidhiCustomerReportAuthority(result.staff)).company) {
      return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
    }
    let statutoryEvidenceHash = input.evidenceHash;
    if (!statutoryEvidenceHash) {
      const row = await prisma.nidhiStatutoryInput.findFirst({
        where: { id: input.statutoryInputId, tenantId: result.staff.tenantId, appType: result.staff.appType },
        select: { evidenceHash: true },
      });
      if (!row) return withNoStore(fail('NIDHI_STATUTORY_INPUT_NOT_FOUND', 404));
      statutoryEvidenceHash = row.evidenceHash;
    }
    const approved = await approveNidhiStatutoryInput(result.staff, input.statutoryInputId, statutoryEvidenceHash);
    return withNoStore(ok({ id: approved.id, approvedAt: approved.approvedAt }));
  } catch (err) {
    if (parsed.data.command === 'signOffClosureLimit' && (!(err instanceof Error) || !err.message.startsWith('NIDHI_'))) {
      return withNoStore(fail('NIDHI_GOVERNANCE_COMMAND_FAILED', 500));
    }
    const code = err instanceof Error ? err.message : 'NIDHI_GOVERNANCE_COMMAND_FAILED';
    if (['NIDHI_APPROVAL_ALREADY_DECIDED', 'NIDHI_STALE_APPROVAL_PAYLOAD_MODIFIED', 'NIDHI_POLICY_ALREADY_APPROVED', 'NIDHI_POLICY_ALREADY_REJECTED', 'NIDHI_POLICY_INTERVAL_OVERLAP', 'NIDHI_POLICY_DIGEST_MISMATCH'].includes(code)) return withNoStore(fail(code, 409));
    if (['NIDHI_APPROVAL_REQUEST_NOT_FOUND', 'NIDHI_POLICY_VERSION_NOT_FOUND'].includes(code)) return withNoStore(fail(code, 404));
    if (
      code.startsWith('NIDHI_GOVERNANCE_PERMISSION_DENIED:') ||
      ['NIDHI_SELF_APPROVAL_PROHIBITED', 'NIDHI_POLICY_SELF_APPROVAL', 'NIDHI_CHECKER_ROLE_REVOKED', 'NIDHI_POLICY_AUTHORITY_DENIED', 'NIDHI_OP_POLICY_SELF_APPROVAL_FORBIDDEN'].includes(code)
    ) {
      return withNoStore(fail(code, 403));
    }
    return withNoStore(fail(code, code.startsWith('NIDHI_') ? 400 : 500));
  }
}
