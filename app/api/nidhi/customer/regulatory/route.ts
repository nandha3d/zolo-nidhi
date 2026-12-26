import { z } from 'zod';
import { fail, ok } from '@/lib/api/v1-envelope';
import prisma from '@/lib/db';
import { nidhiMoney, nidhiReference } from '@/lib/nidhi/approvalIntent';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import { getNidhiCustomerProfile, NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import type { NidhiCommand } from '@/lib/nidhi/policy';
import { STARTER_STATUTORY_CLAUSES } from '@/lib/nidhi/regulatory/clauseCatalogue';
import {
  approveCompanyApplicabilityProfile,
  comparePoliciesAndBundles,
  proposeClauseRevision,
  proposeCompanyApplicabilityProfile,
  publishRegulatoryBundle,
  reviewClauseRevision,
  validateCompanyPolicyAgainstStatutoryBounds,
} from '@/lib/nidhi/regulatory/bundleService';
import { evaluateStatutoryCompliance, getSnapshotDetail } from '@/lib/nidhi/regulatory/evaluator';
import { resolveStatutorySourcePermissions } from '@/lib/nidhi/authority';
import { isProductionFinancialExecutionEnabled } from '@/lib/nidhi/execution/router';
import {
  getArchivedSourceBytes,
  getSourceCompletenessReport,
  importRegulatorySourceArtifact,
  reviewRegulatorySourceArtifact,
  revokeOrSupersedeSourceArtifact,
} from '@/lib/nidhi/regulatory/sourceLibrary';
import {
  buildLinkedPoliciesBySource,
  probeRegulatorySourceUrl,
  proposeSourceUrlCorrection,
  publishActiveSourceAndReassess,
  readReassessmentAlerts,
  readSourceMonitorState,
  readSourceTickets,
  readSupportingReviews,
  recordSupportingProfessionalReview,
  reportBrokenSourceUrl,
  retrieveAndArchiveFromUrl,
  submitSourceForIndependentReview,
} from '@/lib/nidhi/regulatory/sourceWorkflow';
import { REGULATORY_SOURCE_INVENTORY } from '@/lib/nidhi/regulatorySourceCatalogue';
import { repairNidhiSyntheticFixtures } from '@/lib/nidhi/syntheticFixtureRepair';
import {
  activateStatutoryOverride,
  approveStatutoryOverrideChecker,
  approveStatutoryOverrideCompanyAuthority,
  authorityApprovalInputSchema,
  cancelStatutoryOverride,
  createOverrideInputSchema,
  overridePatchSchema,
  createStatutoryOverrideDraft,
  listStatutoryOverrides,
  OVERRIDE_SCOPE_TYPES,
  OVERRIDE_SUBJECTS,
  OVERRIDE_TYPES,
  recordProfessionalReviewInputSchema,
  recordStatutoryOverrideProfessionalReview,
  rejectStatutoryOverride,
  revokeStatutoryOverride,
  simulateStatutoryOverrideImpact,
  submitStatutoryOverride,
  updateStatutoryOverrideDraft,
} from '@/lib/nidhi/regulatory/statutoryOverride';
import { detectClosureStatutoryConflicts } from '@/lib/nidhi/deposits/closureEvidence';
import { getComplianceGovernanceDashboard } from '@/lib/nidhi/governanceOperationalPolicies';

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

const commandSchema = z.discriminatedUnion('command', [
  z.object({ command: z.literal('listSources') }).strict(),
  z.object({ command: z.literal('getSourceDetail'), sourceId: nidhiReference }).strict(),
  z.object({
    command: z.literal('importSource'),
    sourceCode: z.string().trim().min(3).max(64),
    title: z.string().trim().min(3).max(255),
    issuer: z.string().trim().min(2).max(191),
    notificationNumber: z.string().trim().min(2).max(128),
    language: z.string().trim().min(2).max(16).optional(),
    sourceClass: z.enum([
      'PRIMARY_ACT',
      'PRINCIPAL_RULES',
      'AMENDMENT',
      'EXTERNAL_DIRECTIVE',
      'ADVISORY',
      'SECONDARY_LOCATOR',
      'DISCOVERY_PORTAL',
    ]),
    notificationDate: z.iso.date().nullable().optional(),
    publicationDate: z.iso.date().nullable().optional(),
    commencementDate: z.iso.date().nullable().optional(),
    originalUrl: z.string().url().max(512),
    finalUrl: z.string().url().max(512).nullable().optional(),
    httpStatus: z.number().int().min(100).max(599).nullable().optional(),
    contentType: z.enum(['application/pdf', 'text/plain']),
    contentBase64: z.string().min(4),
    declaredSha256: z.string().trim().length(64).nullable().optional(),
    pageCount: z.number().int().positive().nullable().optional(),
    verifiedPages: z
      .array(z.object({ page: z.number().int().positive(), label: z.string().trim().min(1), excerpt: z.string().trim().min(1) }))
      .optional(),
  }).strict(),
  z.object({
    command: z.literal('reviewSource'),
    artifactId: nidhiReference,
    reviewState: z.enum(['SIMULATION_REVIEWED', 'PROFESSIONALLY_REVIEWED', 'RETURNED_FOR_CORRECTION', 'REJECTED']),
    reviewerRole: z.enum(['COMPLIANCE_CHECKER', 'LEGAL_COUNSEL', 'COMPANY_SECRETARY', 'CHARTERED_ACCOUNTANT']).optional(),
    reviewDomain: z.enum(['FINANCIAL_VERIFICATION', 'STATUTORY_VERIFICATION', 'LEGAL_INTERPRETATION']).optional(),
    reviewNotes: z.string().trim().min(5).max(500),
    expectedChecksumSha256: z.string().trim().length(64).nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('revokeOrSupersedeSource'),
    artifactId: nidhiReference,
    action: z.enum(['REVOKED', 'SUPERSEDED']),
    reason: z.string().trim().min(8).max(500),
    supersededByArtifactId: nidhiReference.nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('validateSourceUrl'),
    sourceCode: z.string().trim().min(3).max(64),
    url: z.string().url().max(512),
  }).strict(),
  z.object({
    command: z.literal('reportBrokenLink'),
    sourceCode: z.string().trim().min(3).max(64),
    observedUrl: z.string().url().max(512).nullable().optional(),
    notes: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('proposeSourceCorrection'),
    sourceCode: z.string().trim().min(3).max(64),
    proposedUrl: z.string().url().max(512),
    reason: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('retrieveAndArchiveSource'),
    sourceCode: z.string().trim().min(3).max(64),
    url: z.string().url().max(512),
    ticketId: nidhiReference.nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('submitSourceForReview'),
    artifactId: nidhiReference,
    ticketId: nidhiReference.nullable().optional(),
    notes: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('publishSourceVersion'),
    artifactId: nidhiReference,
    ticketId: nidhiReference.nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('recordSupportingReview'),
    entityType: z.enum(['SOURCE', 'APPLICABILITY', 'RESERVE']),
    entityId: z.string().trim().min(2).max(128),
    notes: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('proposeClause'),
    clauseCode: z.string().trim().min(3).max(64),
    legacyGroup: z.string().regex(/^N(?:0[1-9]|1[0-3])$/),
    controlClass: z.enum(['STATUTORY_RULE', 'COMPANY_POLICY', 'PRODUCT_TERM', 'OPERATIONAL_CONTROL', 'MANUAL_ATTESTATION']),
    executionMode: z.enum(['MACHINE', 'HUMAN', 'EXTERNAL', 'MANUAL_MONITORING', 'NOT_OFFERED', 'DEFINITION']),
    citation: z.string().trim().min(3).max(191),
    title: z.string().trim().min(3).max(255),
    paraphrase: z.string().trim().min(5).max(500),
    sourceArtifactId: nidhiReference.nullable().optional(),
    sourceCode: z.string().trim().min(2).max(64),
    sourcePage: z.string().trim().min(1).max(64),
    supersedesId: nidhiReference.nullable().optional(),
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date().nullable().optional(),
    applicableCohorts: z.array(z.enum(['PRE_2014', 'COHORT_2014_2019', 'COHORT_2019_2022', 'POST_2022'])).optional(),
    commands: z.array(z.string().trim().min(2).max(64)).min(1),
    handlerKey: z.string().trim().min(2).max(64),
    handlerVersion: z.string().trim().min(1).max(32),
    parameters: z.record(z.string(), z.unknown()),
    evidenceContract: z.record(z.string(), z.unknown()).optional(),
  }).strict(),
  z.object({
    command: z.literal('reviewClause'),
    clauseRevisionId: nidhiReference,
    reviewStatus: z.enum(['SIMULATION_REVIEWED', 'PROFESSIONALLY_REVIEWED', 'REJECTED']),
  }).strict(),
  z.object({
    command: z.literal('publishBundle'),
    bundleCode: z.string().trim().min(3).max(64),
    title: z.string().trim().min(3).max(255),
    legalRegime: z.string().trim().min(2).max(128),
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date().nullable().optional(),
    clauseRevisionIds: z.array(nidhiReference).min(1),
    publishMode: z.enum(['PUBLISHED_SANDBOX', 'PUBLISHED_PROFESSIONAL']),
  }).strict(),
  z.object({
    command: z.literal('proposeApplicabilityProfile'),
    legalName: z.string().trim().min(3).max(255),
    incorporationDate: z.iso.date(),
    declarationStatus: z.enum(['DECLARED', 'PENDING_DECLARATION', 'REJECTED', 'UNDECLARED', 'DEEMED_REVIEW_REQUIRED']),
    gazetteReference: z.string().trim().max(191).nullable().optional(),
    gazetteDate: z.iso.date().nullable().optional(),
    ndh4FilingRef: z.string().trim().max(128).nullable().optional(),
    ndh4FiledAt: z.iso.date().nullable().optional(),
    commencementFilingRef: z.string().trim().max(128).nullable().optional(),
    commencementVerified: z.boolean().optional(),
    fitAndProperVerified: z.boolean().optional(),
    operatingStatus: z.enum(['SANDBOX_ACTIVE', 'SUSPENDED', 'RESTRICTED_SERVICING_ONLY']),
    registeredState: z.string().trim().min(2).max(96),
    registeredDistrict: z.string().trim().min(2).max(96),
    threeConsecutiveProfitYears: z.boolean().optional(),
    auditedDepositTotal: nidhiMoney.nullable().optional(),
    auditedStatementDate: z.iso.date().nullable().optional(),
    auditedPaidUpCapital: nidhiMoney.nullable().optional(),
    auditedFreeReserves: nidhiMoney.nullable().optional(),
    accumulatedLosses: nidhiMoney.nullable().optional(),
    intangibleAssets: nidhiMoney.nullable().optional(),
    priorYearDividendPct: z.string().trim().max(16).nullable().optional(),
    externalDepositRateCapPct: z.string().trim().max(16).nullable().optional(),
    externalRateSourceRef: z.string().trim().max(191).nullable().optional(),
    highestOfferedDepositRatePct: z.string().trim().max(16).nullable().optional(),
    savingsBenchmarkRatePct: z.string().trim().max(16).nullable().optional(),
    fieldCollectionPermitted: z.boolean().optional(),
    isSyntheticTraining: z.boolean().optional(),
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date().nullable().optional(),
    governanceRecordsJson: z.record(z.string(), z.unknown()).nullable().optional(),
    evidenceArtifactIdsJson: z.array(nidhiReference).nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('approveApplicabilityProfile'),
    profileId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('comparePolicies'),
    leftPolicyId: nidhiReference,
    rightPolicyId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('getSnapshotDetail'),
    snapshotId: nidhiReference.optional(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('evaluatePreview'),
    targetCommand: z.string().trim().min(2).max(64),
    subjectRef: z.string().trim().min(1).max(128),
    valueDate: z.iso.date().optional(),
    targetPayload: z.record(z.string(), z.unknown()).optional(),
  }).strict(),
  z.object({
    command: z.literal('previewFixtureRepair'),
    tenantId: z.string().trim().min(1).max(128).optional(),
  }).strict(),
  z.object({
    command: z.literal('applyFixtureRepair'),
    tenantId: z.string().trim().min(1).max(128).optional(),
    approvalRef: z.string().trim().min(4).max(128),
    backupRef: z.string().trim().min(4).max(128),
  }).strict(),
  z.object({
    command: z.literal('listOverrides'),
    statutoryRuleCode: z.string().trim().max(64).optional(),
    workflowStatus: z.string().trim().max(48).optional(),
    complianceStatus: z.string().trim().max(48).optional(),
    scopeType: z.enum(OVERRIDE_SCOPE_TYPES).optional(),
  }).strict(),
  createOverrideInputSchema.extend({ command: z.literal('createOverride') }),
  z.object({
    command: z.literal('updateOverrideDraft'),
    overrideId: nidhiReference,
    patch: overridePatchSchema,
  }).strict(),
  z.object({
    command: z.literal('submitOverride'),
    overrideId: nidhiReference,
  }).strict(),
  recordProfessionalReviewInputSchema.extend({ command: z.literal('recordOverrideProfessionalReview') }),
  authorityApprovalInputSchema.extend({ command: z.literal('approveOverrideCompanyAuthority') }),
  z.object({
    command: z.literal('approveOverrideChecker'),
    overrideId: nidhiReference,
    notes: z.string().trim().max(1000).optional(),
  }).strict(),
  z.object({
    command: z.literal('activateOverride'),
    overrideId: nidhiReference,
    asOfDate: z.iso.date().optional(),
  }).strict(),
  z.object({
    command: z.literal('rejectOverride'),
    overrideId: nidhiReference,
    reason: z.string().trim().min(8).max(1000),
  }).strict(),
  z.object({
    command: z.literal('revokeOverride'),
    overrideId: nidhiReference,
    reason: z.string().trim().min(8).max(1000),
  }).strict(),
  z.object({
    command: z.literal('cancelOverride'),
    overrideId: nidhiReference,
    reason: z.string().trim().max(1000).optional(),
  }).strict(),
  z.object({
    command: z.literal('checkClosureConflicts'),
    minLockInMonths: z.number().int().min(0).max(120).optional(),
    noInterestBeforeMonths: z.number().int().min(0).max(120).optional(),
    penaltyRateReductionPct: z.union([z.string(), z.number()]).optional(),
    maxStatutoryDepositRatePct: z.union([z.string(), z.number()]).nullable().optional(),
    customSlabs: z.array(z.object({
      fromMonths: z.number().int().min(0),
      toMonths: z.number().int().min(0),
      ratePct: z.union([z.string(), z.number()]),
    })).optional(),
  }).strict(),
  z.object({
    command: z.literal('simulateOverrideImpact'),
    overrideId: nidhiReference,
    asOfDate: z.iso.date().optional(),
  }).strict(),
  z.object({
    command: z.literal('getGovernanceDashboard'),
    asOfDate: z.iso.date().optional(),
  }).strict(),
]);

async function buildSourcesPayload(tenantId: string) {
  const [completeness, artifacts, tickets, monitorState, linkedPoliciesBySource, supportingReviews, reassessmentAlerts, auditLogs] =
    await Promise.all([
      getSourceCompletenessReport({ tenantId }, prisma),
      prisma.nidhiRegulatorySourceArtifact.findMany({
        where: { tenantId, appType: NIDHI_APP_TYPE },
        orderBy: [{ sourceCode: 'asc' }, { revision: 'desc' }],
        select: {
          id: true,
          sourceCode: true,
          revision: true,
          title: true,
          issuer: true,
          notificationNumber: true,
          language: true,
          sourceClass: true,
          notificationDate: true,
          publicationDate: true,
          commencementDate: true,
          originalUrl: true,
          finalUrl: true,
          httpStatus: true,
          retrievedAt: true,
          contentType: true,
          byteLength: true,
          checksumSha256: true,
          pageCount: true,
          verifiedPagesJson: true,
          verificationState: true,
          reviewState: true,
          curatorId: true,
          reviewerId: true,
          reviewerRole: true,
          reviewedAt: true,
          reviewNotes: true,
          createdAt: true,
        },
      }),
      readSourceTickets(tenantId, prisma),
      readSourceMonitorState(tenantId, prisma),
      buildLinkedPoliciesBySource(tenantId, prisma),
      readSupportingReviews(tenantId, prisma),
      readReassessmentAlerts(tenantId, prisma),
      prisma.auditLog.findMany({
        where: {
          tenantId,
          entityType: { in: ['NidhiRegulatorySourceArtifact', 'NidhiRegulatorySource', 'NidhiRegulatorySourceMonitor'] },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: { id: true, action: true, entityType: true, entityId: true, userId: true, newValue: true, createdAt: true },
      }),
    ]);
  return {
    completeness,
    inventory: REGULATORY_SOURCE_INVENTORY,
    artifacts: artifacts.map((a) => ({
      ...a,
      notificationDate: a.notificationDate?.toISOString().slice(0, 10) ?? null,
      publicationDate: a.publicationDate?.toISOString().slice(0, 10) ?? null,
      commencementDate: a.commencementDate?.toISOString().slice(0, 10) ?? null,
      retrievedAt: a.retrievedAt?.toISOString() ?? null,
      reviewedAt: a.reviewedAt?.toISOString() ?? null,
      createdAt: a.createdAt.toISOString(),
    })),
    tickets,
    monitorState,
    linkedPoliciesBySource,
    supportingReviews,
    reassessmentAlerts,
    auditLogs: auditLogs.map((l) => ({ ...l, createdAt: l.createdAt.toISOString() })),
  };
}

function computeActorSourcePermissions(result: Extract<Awaited<ReturnType<typeof getNidhiCustomerWorkspace>>, { status: 'ready' }>) {
  return resolveStatutorySourcePermissions({
    staffRole: result.staff.role,
    isReadOnlyViewer: result.workspace.isReadOnlyViewer,
    reviewerRole: result.workspace.financialAuthority.reviewer,
    delegatedSourceApproval: result.workspace.financialAuthority.delegatedSourceApproval,
    designations: result.workspace.financialAuthority.designations,
    verifiedDesignations: result.workspace.financialAuthority.verifiedDesignations,
    isProductionMode: isProductionFinancialExecutionEnabled(),
  });
}

export async function GET(request: Request) {
  const profile = getNidhiCustomerProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  const result = await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  const url = new URL(request.url);
  const action = url.searchParams.get('action') ?? 'listSources';
  const sourcePerms = computeActorSourcePermissions(result);

  try {
    if (action === 'downloadSourceArchive') {
      const sourceId = nidhiReference.parse(url.searchParams.get('sourceId'));
      const inline = url.searchParams.get('inline') === '1';
      const { artifact, bytes } = await getArchivedSourceBytes(result.staff, sourceId);
      const safeName = `${artifact.sourceCode.replace(/[^a-z0-9_.-]+/gi, '-')}-r${artifact.revision}.${artifact.contentType === 'application/pdf' ? 'pdf' : 'txt'}`;
      return withNoStore(
        new Response(new Uint8Array(bytes), {
          headers: {
            'Content-Type': artifact.contentType ?? 'application/pdf',
            'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
            'X-Content-Type-Options': 'nosniff',
          },
        }),
      );
    }

    if (action === 'getSourceDetail') {
      const sourceId = nidhiReference.parse(url.searchParams.get('sourceId'));
      const artifact = await prisma.nidhiRegulatorySourceArtifact.findFirst({
        where: { id: sourceId, tenantId: result.staff.tenantId, appType: NIDHI_APP_TYPE },
        select: {
          id: true,
          sourceCode: true,
          revision: true,
          title: true,
          issuer: true,
          notificationNumber: true,
          language: true,
          sourceClass: true,
          notificationDate: true,
          publicationDate: true,
          commencementDate: true,
          originalUrl: true,
          finalUrl: true,
          httpStatus: true,
          retrievedAt: true,
          contentType: true,
          byteLength: true,
          checksumSha256: true,
          pageCount: true,
          verifiedPagesJson: true,
          verificationState: true,
          reviewState: true,
          reviewerRole: true,
          reviewedAt: true,
          reviewNotes: true,
        },
      });
      if (!artifact) return withNoStore(fail('NIDHI_SOURCE_ARTIFACT_NOT_FOUND', 404));
      return withNoStore(ok({ artifact }));
    }

    if (action === 'listClauses') {
      const [revisions, bundles] = await Promise.all([
        prisma.nidhiStatutoryClauseRevision.findMany({
          where: { tenantId: result.staff.tenantId, appType: NIDHI_APP_TYPE },
          orderBy: [{ clauseCode: 'asc' }, { revision: 'desc' }],
        }),
        prisma.nidhiRegulatoryBundle.findMany({
          where: { tenantId: result.staff.tenantId, appType: NIDHI_APP_TYPE },
          orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
        }),
      ]);
      return withNoStore(ok({ revisions, bundles, starterCatalogue: STARTER_STATUTORY_CLAUSES }));
    }

    if (action === 'getApplicabilityProfile') {
      const profiles = await prisma.nidhiCompanyApplicabilityProfile.findMany({
        where: { tenantId: result.staff.tenantId, appType: NIDHI_APP_TYPE },
        orderBy: [{ revision: 'desc' }],
      });
      return withNoStore(ok({ profiles }));
    }

    if (action === 'comparePolicies') {
      const leftPolicyId = nidhiReference.parse(url.searchParams.get('leftPolicyId'));
      const rightPolicyId = nidhiReference.parse(url.searchParams.get('rightPolicyId'));
      const diff = await comparePoliciesAndBundles(result.staff, leftPolicyId, rightPolicyId);
      return withNoStore(ok({ comparison: diff }));
    }

    if (action === 'getSnapshotDetail') {
      const snapshotId = url.searchParams.get('snapshotId');
      const decisionId = url.searchParams.get('decisionId');
      const workflowRequestId = url.searchParams.get('workflowRequestId');
      const detail = await getSnapshotDetail(result.staff, { snapshotId, decisionId, workflowRequestId });
      return withNoStore(ok(detail));
    }

    return withNoStore(ok({ ...(await buildSourcesPayload(result.staff.tenantId)), actorAuthority: sourcePerms }));
  } catch (err) {
    const code = err instanceof Error ? err.message : 'NIDHI_REGULATORY_QUERY_FAILED';
    if (['NIDHI_SOURCE_ARTIFACT_NOT_FOUND', 'NIDHI_POLICY_COMPARISON_NOT_FOUND'].includes(code)) {
      return withNoStore(fail(code, 404));
    }
    if (['NIDHI_ARCHIVE_INTEGRITY_MISMATCH', 'NIDHI_SOURCE_ARCHIVE_UNAVAILABLE'].includes(code)) {
      return withNoStore(fail(code, 409));
    }
    return withNoStore(fail(code.startsWith('NIDHI_') ? code : 'NIDHI_REGULATORY_QUERY_FAILED', 400));
  }
}

export async function POST(request: Request) {
  const profile = getNidhiCustomerProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (request.headers.get('origin') !== profile.origin) {
    return withNoStore(fail('NIDHI_POLICY_ORIGIN_DENIED', 403));
  }

  const result = await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return withNoStore(fail('NIDHI_REGULATORY_COMMAND_INVALID', 400));

  try {
    await assertNidhiCustomerMutationAllowed(result, parsed.data.command);
  } catch {
    return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
  }

  const reviewer = result.workspace.financialAuthority.reviewer;
  const sourcePerms = computeActorSourcePermissions(result);
  const input = parsed.data;
  const allRoleCommands = new Set([
    'listSources',
    'getSourceDetail',
    'validateSourceUrl',
    'reportBrokenLink',
    'proposeSourceCorrection',
    'recordSupportingReview',
    'reviewSource',
    'revokeOrSupersedeSource',
    'retrieveAndArchiveSource',
    'importSource',
    'submitSourceForReview',
    'publishSourceVersion',
  ]);
  const overrideCommands = new Set([
    'listOverrides',
    'createOverride',
    'updateOverrideDraft',
    'submitOverride',
    'recordOverrideProfessionalReview',
    'approveOverrideCompanyAuthority',
    'approveOverrideChecker',
    'activateOverride',
    'rejectOverride',
    'revokeOverride',
    'cancelOverride',
    'checkClosureConflicts',
    'simulateOverrideImpact',
    'getGovernanceDashboard',
    'reviewClause',
    'publishBundle',
  ]);
  if (overrideCommands.has(input.command)) {
    if (!result.workspace.capabilities.viewGovernance) {
      return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    }
  } else if (!allRoleCommands.has(input.command) && !reviewer) {
    return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
  }

  try {
    if (input.command === 'listSources') {
      return withNoStore(ok({ ...(await buildSourcesPayload(result.staff.tenantId)), actorAuthority: sourcePerms }));
    }
    if (input.command === 'validateSourceUrl') {
      const spec = REGULATORY_SOURCE_INVENTORY.find((s) => s.sourceCode === input.sourceCode.trim().toUpperCase());
      const { result: validation } = await probeRegulatorySourceUrl(
        input.url,
        spec?.sourceClass ?? 'AMENDMENT',
        { downloadBody: false },
      );
      return withNoStore(ok({ validation }));
    }
    if (input.command === 'reportBrokenLink') {
      const ticket = await reportBrokenSourceUrl(result.staff, input);
      return withNoStore(ok({ ticket }));
    }
    if (input.command === 'proposeSourceCorrection') {
      const ticket = await proposeSourceUrlCorrection(result.staff, input);
      return withNoStore(ok({ ticket }));
    }
    if (input.command === 'retrieveAndArchiveSource') {
      if (!sourcePerms.canRetrieveAndArchive) return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const archived = await retrieveAndArchiveFromUrl(result.staff, input);
      return withNoStore(ok({
        id: archived.artifact.id,
        sourceCode: archived.artifact.sourceCode,
        revision: archived.artifact.revision,
        checksumSha256: archived.artifact.checksumSha256,
        validation: archived.validation,
      }));
    }
    if (input.command === 'submitSourceForReview') {
      if (!sourcePerms.canSubmitForReview) return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      return withNoStore(ok(await submitSourceForIndependentReview(result.staff, input)));
    }
    if (input.command === 'publishSourceVersion') {
      if (
        !sourcePerms.canApproveFinancialSources &&
        !sourcePerms.canApproveLegalSources &&
        !sourcePerms.canApproveDelegatedSources
      ) {
        return withNoStore(fail('NIDHI_SOURCE_REVIEW_AUTHORITY_DENIED', 403));
      }
      return withNoStore(ok(await publishActiveSourceAndReassess(result.staff, input)));
    }
    if (input.command === 'recordSupportingReview') {
      return withNoStore(ok({ entry: await recordSupportingProfessionalReview(result.staff, input) }));
    }
    if (input.command === 'getSourceDetail') {
      const artifact = await prisma.nidhiRegulatorySourceArtifact.findFirst({
        where: { id: input.sourceId, tenantId: result.staff.tenantId, appType: NIDHI_APP_TYPE },
        select: {
          id: true,
          sourceCode: true,
          revision: true,
          title: true,
          issuer: true,
          notificationNumber: true,
          language: true,
          sourceClass: true,
          originalUrl: true,
          finalUrl: true,
          checksumSha256: true,
          pageCount: true,
          verifiedPagesJson: true,
          verificationState: true,
          reviewState: true,
          reviewerRole: true,
          reviewNotes: true,
        },
      });
      if (!artifact) return withNoStore(fail('NIDHI_SOURCE_ARTIFACT_NOT_FOUND', 404));
      return withNoStore(ok({ artifact }));
    }
    if (input.command === 'importSource') {
      if (!sourcePerms.canUploadDocument) return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const created = await importRegulatorySourceArtifact(result.staff, input);
      return withNoStore(ok({ id: created.id, sourceCode: created.sourceCode, checksumSha256: created.checksumSha256 }));
    }
    if (input.command === 'reviewSource') {
      const updated = await reviewRegulatorySourceArtifact(result.staff, input);
      return withNoStore(ok({ id: updated.id, reviewState: updated.reviewState, reviewerRole: updated.reviewerRole }));
    }
    if (input.command === 'revokeOrSupersedeSource') {
      const out = await revokeOrSupersedeSourceArtifact(result.staff, input);
      return withNoStore(ok({ id: out.artifact.id, reviewState: out.artifact.reviewState, alert: out.alert }));
    }
    if (input.command === 'proposeClause') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const created = await proposeClauseRevision(result.staff, input);
      return withNoStore(ok({ id: created.id, clauseCode: created.clauseCode, revision: created.revision }));
    }
    if (input.command === 'reviewClause') {
      if (input.reviewStatus !== 'PROFESSIONALLY_REVIEWED' && reviewer !== 'checker') {
        return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      }
      const updated = await reviewClauseRevision(result.staff, input);
      return withNoStore(ok({ id: updated.id, reviewStatus: updated.reviewStatus }));
    }
    if (input.command === 'publishBundle') {
      if (input.publishMode !== 'PUBLISHED_PROFESSIONAL' && reviewer !== 'checker') {
        return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      }
      const bundle = await publishRegulatoryBundle(result.staff, input);
      return withNoStore(ok({ id: bundle.id, bundleCode: bundle.bundleCode, reviewStatus: bundle.reviewStatus }));
    }
    if (input.command === 'proposeApplicabilityProfile') {
      if (reviewer !== 'maker') return withNoStore(fail('NIDHI_POLICY_MAKER_REQUIRED', 403));
      const prof = await proposeCompanyApplicabilityProfile(result.staff, input);
      return withNoStore(ok({ id: prof.id, revision: prof.revision, cohort: prof.cohort }));
    }
    if (input.command === 'approveApplicabilityProfile') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      const prof = await approveCompanyApplicabilityProfile(result.staff, input.profileId);
      return withNoStore(ok({ id: prof.id, approvedAt: prof.approvedAt }));
    }
    if (input.command === 'comparePolicies') {
      const comparison = await comparePoliciesAndBundles(result.staff, input.leftPolicyId, input.rightPolicyId);
      const boundsPreview = validateCompanyPolicyAgainstStatutoryBounds({});
      return withNoStore(ok({ comparison, statutoryGuard: boundsPreview }));
    }
    if (input.command === 'getSnapshotDetail') {
      return withNoStore(ok(await getSnapshotDetail(result.staff, input)));
    }
    if (input.command === 'evaluatePreview') {
      const evaluation = await evaluateStatutoryCompliance(result.staff, {
        command: input.targetCommand as NidhiCommand,
        subjectRef: input.subjectRef,
        stage: 'PREVIEW',
        valueDate: input.valueDate,
        targetPayload: input.targetPayload,
      });
      return withNoStore(ok({ evaluation }));
    }
    if (input.command === 'previewFixtureRepair') {
      const tenantId = input.tenantId ?? result.staff.tenantId;
      if (tenantId !== result.staff.tenantId) return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));
      const report = await repairNidhiSyntheticFixtures({ prisma, apply: false, tenantId });
      return withNoStore(ok({ report }));
    }
    if (input.command === 'applyFixtureRepair') {
      if (reviewer !== 'checker') return withNoStore(fail('NIDHI_POLICY_CHECKER_REQUIRED', 403));
      const tenantId = input.tenantId ?? result.staff.tenantId;
      if (tenantId !== result.staff.tenantId) return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));
      const report = await repairNidhiSyntheticFixtures({
        prisma,
        apply: true,
        tenantId,
        approvalRef: input.approvalRef,
        backupRef: input.backupRef,
        actorId: result.staff.userId,
      } as Parameters<typeof repairNidhiSyntheticFixtures>[0]);
      return withNoStore(ok({ report }));
    }
    if (input.command === 'listOverrides') {
      const overrides = await listStatutoryOverrides(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        {
          statutoryRuleCode: input.statutoryRuleCode,
          workflowStatus: input.workflowStatus,
          complianceStatus: input.complianceStatus,
          scopeType: input.scopeType,
        },
      );
      return withNoStore(ok({
        overrides,
        overrideTypes: OVERRIDE_TYPES,
        overrideSubjects: OVERRIDE_SUBJECTS,
        scopeTypes: OVERRIDE_SCOPE_TYPES,
      }));
    }
    if (input.command === 'createOverride') {
      const { command: _cmd, ...payload } = input;
      const created = await createStatutoryOverrideDraft(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        payload,
      );
      return withNoStore(ok({ override: created }));
    }
    if (input.command === 'updateOverrideDraft') {
      const updated = await updateStatutoryOverrideDraft(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.overrideId,
        input.patch,
      );
      return withNoStore(ok({ override: updated }));
    }
    if (input.command === 'submitOverride') {
      const updated = await submitStatutoryOverride(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.overrideId,
      );
      return withNoStore(ok({ override: updated }));
    }
    if (input.command === 'recordOverrideProfessionalReview') {
      const { command: _cmd, ...payload } = input;
      const updated = await recordStatutoryOverrideProfessionalReview(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        payload,
      );
      return withNoStore(ok({ override: updated }));
    }
    if (input.command === 'approveOverrideCompanyAuthority') {
      const { command: _cmd, ...payload } = input;
      const updated = await approveStatutoryOverrideCompanyAuthority(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        payload,
      );
      return withNoStore(ok({ override: updated }));
    }
    if (input.command === 'approveOverrideChecker') {
      const updated = await approveStatutoryOverrideChecker(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.overrideId,
        input.notes,
      );
      return withNoStore(ok({ override: updated }));
    }
    if (input.command === 'activateOverride') {
      const updated = await activateStatutoryOverride(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.overrideId,
      );
      return withNoStore(ok({ override: updated }));
    }
    if (input.command === 'rejectOverride') {
      const updated = await rejectStatutoryOverride(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.overrideId,
        input.reason,
      );
      return withNoStore(ok({ override: updated }));
    }
    if (input.command === 'revokeOverride') {
      const updated = await revokeStatutoryOverride(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.overrideId,
        input.reason,
      );
      return withNoStore(ok({ override: updated }));
    }
    if (input.command === 'cancelOverride') {
      const updated = await cancelStatutoryOverride(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.overrideId,
        input.reason ?? '',
      );
      return withNoStore(ok({ override: updated }));
    }
    if (input.command === 'checkClosureConflicts') {
      const { command: _cmd, ...payload } = input;
      return withNoStore(ok(detectClosureStatutoryConflicts(payload)));
    }
    if (input.command === 'simulateOverrideImpact') {
      const sim = await simulateStatutoryOverrideImpact(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.overrideId,
        input.asOfDate,
      );
      return withNoStore(ok({ simulation: sim }));
    }
    if (input.command === 'getGovernanceDashboard') {
      const dashboard = await getComplianceGovernanceDashboard(
        { ...result.staff, isReadOnlyViewer: result.workspace.isReadOnlyViewer },
        input.asOfDate,
      );
      return withNoStore(ok({ dashboard }));
    }
    return withNoStore(fail('NIDHI_REGULATORY_COMMAND_INVALID', 400));
  } catch (err) {
    const code = err instanceof Error ? err.message : 'NIDHI_REGULATORY_COMMAND_FAILED';
    if (
      code.startsWith('NIDHI_GOVERNANCE_PERMISSION_DENIED:') ||
      code === 'NIDHI_OVERRIDE_SELF_APPROVAL_FORBIDDEN' ||
      code === 'NIDHI_OVERRIDE_SELF_REVIEW_FORBIDDEN' ||
      code === 'NIDHI_OVERRIDE_SEGREGATION_VIOLATION' ||
      code === 'NIDHI_OVERRIDE_INITIATOR_MISMATCH' ||
      [
        'NIDHI_POLICY_AUTHORITY_DENIED',
        'NIDHI_SELF_REVIEW_PROHIBITED',
        'NIDHI_SELF_APPROVAL_PROHIBITED',
        'NIDHI_CA_AUTHORITY_REQUIRED',
        'NIDHI_CS_AUTHORITY_REQUIRED',
        'NIDHI_LEGAL_AUTHORITY_REQUIRED',
        'NIDHI_CS_LEGAL_AUTHORITY_REQUIRED',
        'NIDHI_PROFESSIONAL_AUTHORITY_REQUIRED',
        'NIDHI_PROFESSIONAL_OVERRIDE_FORBIDDEN',
        'NIDHI_SOURCE_REVIEW_AUTHORITY_DENIED',
        'NIDHI_SUPPORTING_REVIEW_AUTHORITY_DENIED',
        'NIDHI_SIMULATION_REVIEW_BLOCKED_IN_PROD',
        'NIDHI_FORGED_REVIEWER_ROLE_REJECTED',
      ].includes(code)
    ) {
      return withNoStore(fail(code, 403));
    }
    if ([
      'NIDHI_SOURCE_ARTIFACT_NOT_FOUND',
      'NIDHI_CLAUSE_REVISION_NOT_FOUND',
      'NIDHI_APPLICABILITY_PROFILE_NOT_FOUND',
      'NIDHI_OVERRIDE_NOT_FOUND',
    ].includes(code)) {
      return withNoStore(fail(code, 404));
    }
    if ([
      'NIDHI_APPROVAL_ALREADY_DECIDED',
      'NIDHI_IMMUTABLE_APPROVED_CLAUSE_REVISION',
      'NIDHI_ARCHIVE_INTEGRITY_MISMATCH',
      'NIDHI_SOURCE_CONCURRENT_REVIEW_CONFLICT',
      'NIDHI_SOURCE_ALREADY_REVIEWED',
      'NIDHI_STALE_SOURCE_DIGEST',
      'NIDHI_OVERRIDE_CONCURRENT_MODIFICATION',
      'NIDHI_OVERRIDE_IMMUTABLE_STATE',
      'NIDHI_OVERRIDE_INVALID_TRANSITION',
    ].includes(code)) {
      return withNoStore(fail(code, 409));
    }
    return withNoStore(fail(code.startsWith('NIDHI_') ? code : 'NIDHI_REGULATORY_COMMAND_FAILED', 400));
  }
}
