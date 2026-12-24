import { z } from 'zod';
import { buildNidhiReportFilename } from '@/lib/nidhi/reportFilename';
import { fail, ok } from '@/lib/api/v1-envelope';
import prisma from '@/lib/db';
import { buildSandboxLedgerMatrixSummary } from '@/lib/nidhi/activation';
import { nidhiCount, nidhiEvidenceHash, nidhiMoney, nidhiReference } from '@/lib/nidhi/approvalIntent';
import { getNidhiCustomerSharesData } from '@/lib/nidhi/customerMembers';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import {
  approvedRequestKey,
  extractTargetApplicationId,
  markWorkflowExecuted,
  reconcileDuplicateShareWorkflows,
  resolveDecisionIdForOperation,
  resolveServerEvidenceHash,
  reviewWorkflowRequest,
  selectBestShareWorkflow,
  submitWorkflowRequest,
} from '@/lib/nidhi/workflowOrchestrator';
import { getNidhiCustomerProfile, NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { confirmNidhiSyntheticStatement, previewNidhiSyntheticStatement, stageNidhiSyntheticStatement } from '@/lib/nidhi/banking/syntheticStatements';
import { formatBusinessDate } from '@/lib/businessTime';
import { shareSubscriptionReference } from '@/lib/nidhi/membership/shares';
import { createNidhiDividendPayoutBatch } from '@/lib/nidhi/membership/dividendPayouts';
import { approveNidhiShareTerms, proposeNidhiShareTerms, returnNidhiShareTerms, SHARE_PAYMENT_CONDITIONS } from '@/lib/nidhi/membership/members';
import { authorizedCapitalCeilingSchema } from '@/lib/nidhi/membership/shareClaimsRules';
import {
  declareNidhiDividend,
  executeNidhiShareTransfer,
  executeNidhiShareTransmissionOrRedemption,
  getNidhiDividendWorkbench,
  issueOrReprintNidhiShareCertificate,
  quoteNidhiDividend,
  quoteNidhiMemberCessation,
  quoteNidhiShareTransfer,
  recordNidhiCertificateDelivery,
} from '@/lib/nidhi/membership/shareLifecycle';
import { readVerifiedDividendFiscalFact } from '@/lib/nidhi/membership/dividendFiscalFacts';
import {
  corporateActionPreviewInputSchema,
  createCorporateActionDraft,
  executeCorporateAction,
  previewNidhiCorporateAction,
  requestCorporateActionReview,
} from '@/lib/nidhi/membership/corporateActions';
import {
  attachFilingEvidence,
  certifyCorporateMeeting,
  createCorporateMeeting,
  createCorporateMeetingSchema,
  createFilingObligation,
  createFilingObligationSchema,
  previewCompanyPollVoteCap,
  verifyFilingObligation,
} from '@/lib/nidhi/membership/corporateGovernance';
import { NIDHI_STATUTORY_DIVIDEND_RATE_CAP } from '@/lib/nidhi/regulatory/clauseCatalogue';
import { DepositDecimal } from '@/lib/nidhi/deposits/terms';
import {
  allotNidhiShares,
  approveAuthorizedCapitalCeiling,
  approveShareJointHolder,
  cancelOrRefundNidhiShareApplication,
  getEffectiveAuthorizedSharesInTx,
  postNidhiShareSubscription,
  proposeAuthorizedCapitalCeiling,
  proposeShareJointHolder,
  requestNidhiShares,
  shareJointHolderProposalSchema,
} from '@/lib/nidhi/membership/shares';

const commandSchema = z.discriminatedUnion('command', [
  z.object({
    command: z.literal('proposeShareTerms'),
    policyVersionId: nidhiReference,
    nominalValue: nidhiMoney,
    minimumAdmissionShares: z.number().int().min(0).max(100000).optional(),
    minimumFdShares: nidhiCount,
    minimumRdShares: nidhiCount,
    minimumSavingsShares: nidhiCount.optional(),
    minimumAge: nidhiCount.max(120),
    sharePaymentCondition: z.enum(SHARE_PAYMENT_CONDITIONS).optional(),
    effectiveFrom: z.iso.date().optional(),
    changeSummary: z.string().trim().max(300).optional(),
    supersedesId: nidhiReference.optional(),
    isSyntheticTraining: z.boolean().optional(),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveShareTerms'),
    termsId: nidhiReference,
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('returnShareTerms'),
    termsId: nidhiReference,
    remarks: z.string().trim().min(8).max(300),
  }).strict(),
  z.object({
    command: z.literal('requestShares'),
    memberId: nidhiReference,
    shareCount: nidhiCount,
    idempotencyKey: nidhiReference,
    autoSubmitWorkflow: z.boolean().optional(),
    businessDate: z.iso.date().optional(),
  }).strict(),
  z.object({
    command: z.literal('submitShareCompliance'),
    applicationId: nidhiReference,
    phase: z.enum(['subscription', 'allotment']),
    businessDate: z.iso.date(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('recordSyntheticSharePayment'),
    applicationId: nidhiReference,
    bankAccountId: nidhiReference.optional(),
    businessDate: z.iso.date(),
    receiptNote: z.string().trim().max(255).optional(),
  }).strict(),
  z.object({
    command: z.literal('confirmAndPostShareSubscription'),
    applicationId: nidhiReference,
    businessDate: z.iso.date(),
    settlementLineId: nidhiReference.optional(),
    statementId: nidhiReference.optional(),
    fileHash: nidhiEvidenceHash.optional(),
    workflowRequestId: nidhiReference.optional(),
    decisionId: nidhiReference.optional(),
    approveWorkflow: z.boolean().optional(),
    notes: z.string().trim().max(300).optional(),
  }).strict(),
  z.object({
    command: z.literal('approveAndAllotShares'),
    applicationId: nidhiReference,
    businessDate: z.iso.date(),
    workflowRequestId: nidhiReference.optional(),
    decisionId: nidhiReference.optional(),
    approveWorkflow: z.boolean().optional(),
    autoIssueCertificate: z.boolean().optional(),
    notes: z.string().trim().max(300).optional(),
  }).strict(),
  z.object({
    command: z.literal('postShareSubscription'),
    applicationId: nidhiReference,
    businessDate: z.iso.date(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    settlementLineId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('allotShares'),
    applicationId: nidhiReference,
    businessDate: z.iso.date(),
    resolutionHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('issueShareCertificate'),
    allotmentId: nidhiReference,
    serialNumber: nidhiReference,
    templateVersion: nidhiReference,
    supersedesId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('executeShareTransfer'),
    requestKey: nidhiReference.optional(),
    fromMemberId: nidhiReference,
    toMemberId: nidhiReference,
    shares: nidhiCount,
    reason: z.string().trim().min(2).max(255),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('declareDividend'),
    fyCode: z.string().regex(/^FY\d{4}-\d{2}$/),
    resolutionRef: nidhiReference,
    recordDate: z.iso.date(),
    businessDate: z.iso.date(),
    distributableProfit: nidhiMoney.optional(),
    dividendRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
    statutoryCapPct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/).optional(),
    faceValue: nidhiMoney.optional(),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    termsDecisionId: nidhiReference.optional(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('prepareDividendBatch'),
    declarationId: nidhiReference,
    memberProfileId: nidhiReference,
    batchKey: nidhiReference,
    businessDate: z.iso.date(),
    taxAmount: nidhiMoney,
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('proposeAuthorizedCapital'),
    ...authorizedCapitalCeilingSchema.shape,
    evidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveAuthorizedCapital'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('cancelOrRefundShareApplication'),
    applicationId: nidhiReference,
    businessDate: z.iso.date(),
    reason: z.string().trim().min(3).max(255),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    settlementLineId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('executeShareTransmissionOrRedemption'),
    mode: z.enum(['TRANSMISSION', 'REDEMPTION']),
    memberProfileId: nidhiReference,
    toMemberId: nidhiReference.optional(),
    shares: nidhiCount,
    requestKey: nidhiReference,
    businessDate: z.iso.date(),
    evidenceHash: nidhiEvidenceHash.optional(),
    evidenceArtifactId: nidhiReference.optional(),
    legalApprovalRef: nidhiReference,
    reason: z.string().trim().min(3).max(255),
    decisionId: nidhiReference.optional(),
    workflowRequestId: nidhiReference.optional(),
    settlementLineId: nidhiReference.optional(),
    allotmentDecisionId: nidhiReference.optional(),
    subscriptionDecisionId: nidhiReference.optional(),
  }).strict(),
  z.object({
    command: z.literal('quoteDividend'),
    fyCode: z.string().regex(/^FY\d{4}-\d{2}$/),
    resolutionRef: nidhiReference,
    recordDate: z.iso.date(),
    businessDate: z.iso.date(),
    distributableProfit: nidhiMoney.optional(),
    dividendRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
    statutoryCapPct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/).optional(),
    faceValue: nidhiMoney.optional(),
    evidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    command: z.literal('quoteShareTransfer'),
    fromMemberId: nidhiReference,
    toMemberId: nidhiReference,
    shares: nidhiCount,
  }).strict(),
  z.object({
    command: z.literal('proposeShareJointHolder'),
    ...shareJointHolderProposalSchema.shape,
    evidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    command: z.literal('approveShareJointHolder'),
    approvalId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('recordCertificateDelivery'),
    certificateId: nidhiReference,
    dispatchEvidenceHash: nidhiEvidenceHash,
    deliveredAt: z.iso.date().optional(),
  }).strict(),
  z.object({
    command: z.literal('getDividendWorkbench'),
  }).strict(),
  z.object({
    command: z.literal('quoteMemberCessation'),
    memberProfileId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('previewCorporateAction'),
    payload: corporateActionPreviewInputSchema,
  }).strict(),
  z.object({
    command: z.literal('createCorporateActionDraft'),
    idempotencyKey: nidhiReference,
    payload: corporateActionPreviewInputSchema,
  }).strict(),
  z.object({
    command: z.literal('requestCorporateActionReview'),
    actionId: nidhiReference,
    expectedRevision: z.number().int().positive(),
  }).strict(),
  z.object({
    command: z.literal('executeCorporateAction'),
    actionId: nidhiReference.optional(),
    kind: z.string().trim().max(48).optional(),
  }).strict(),
  z.object({
    command: z.literal('createCorporateMeeting'),
    ...createCorporateMeetingSchema.shape,
  }).strict(),
  z.object({
    command: z.literal('certifyCorporateMeeting'),
    meetingId: nidhiReference,
    attendeesPresent: z.number().int().nonnegative().max(100000),
    minutesEvidenceHash: nidhiEvidenceHash,
  }).strict(),
  z.object({
    command: z.literal('createFilingObligation'),
    ...createFilingObligationSchema.shape,
  }).strict(),
  z.object({
    command: z.literal('attachFilingEvidence'),
    filingId: nidhiReference,
    acknowledgementRef: z.string().trim().min(3).max(128),
    evidenceHash: nidhiEvidenceHash,
  }).strict(),
  z.object({
    command: z.literal('verifyFilingObligation'),
    filingId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('previewPollVoteCap'),
    capPct: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
  }).strict(),
]);

const READ_COMMANDS = new Set([
  'quoteDividend',
  'quoteShareTransfer',
  'getDividendWorkbench',
  'quoteMemberCessation',
  'previewCorporateAction',
  'previewPollVoteCap',
]);
const MAKER_COMMANDS = new Set([
  'proposeShareTerms',
  'requestShares',
  'submitShareCompliance',
  'recordSyntheticSharePayment',
  'prepareDividendBatch',
  'proposeAuthorizedCapital',
  'proposeShareJointHolder',
  'recordCertificateDelivery',
  'createCorporateActionDraft',
  'requestCorporateActionReview',
  'createCorporateMeeting',
  'createFilingObligation',
  'attachFilingEvidence',
]);

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

async function resolveApplicationShareWorkflow(
  scope: { tenantId: string; appType: string; branchId: string },
  app: { id: string; memberProfileId: string },
  operationKind: 'shareSubscription' | 'shareAllotment',
  explicitWorkflowRequestId?: string | null,
) {
  const candidates = await prisma.nidhiWorkflowRequest.findMany({
    where: {
      ...scope,
      operationKind,
      subjectRef: app.memberProfileId.toLowerCase(),
      stage: { notIn: ['CANCELLED', 'EXPIRED'] },
    },
    orderBy: [{ revision: 'desc' }, { updatedAt: 'desc' }],
  });
  const { best } = selectBestShareWorkflow(candidates, app.id);

  if (explicitWorkflowRequestId?.trim()) {
    const explicit = await prisma.nidhiWorkflowRequest.findFirst({
      where: { id: explicitWorkflowRequestId.trim(), ...scope },
    });
    if (!explicit) throw new Error('NIDHI_WORKFLOW_NOT_FOUND');
    if (explicit.operationKind !== operationKind) throw new Error('NIDHI_WORKFLOW_COMMAND_MISMATCH');
    if (explicit.subjectRef !== app.memberProfileId.toLowerCase()) throw new Error('NIDHI_WORKFLOW_SUBJECT_MISMATCH');
    if (extractTargetApplicationId(explicit.payloadJson) !== app.id) throw new Error('NIDHI_WORKFLOW_PAYLOAD_MISMATCH');
    if (best && best.id !== explicit.id && ['EXECUTED', 'AUTHORIZED'].includes(best.stage) && ['DRAFT', 'SUBMITTED', 'IN_REVIEW'].includes(explicit.stage)) {
      return best;
    }
    return explicit;
  }

  return best;
}

export async function GET(request: Request) {
  const searchParams = new URL(request.url).searchParams;
  const branchId = request.headers.get('x-branch-id') ?? searchParams.get('branch') ?? searchParams.get('branchId') ?? undefined;
  const result = await getNidhiCustomerWorkspace(branchId);
  if (result.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (result.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  const certificateId = searchParams.get('certificateId');
  if (certificateId) {
    const id = nidhiReference.safeParse(certificateId);
    if (!id.success) return withNoStore(fail('NIDHI_SHARE_COMMAND_INVALID', 400));
    const cert = await prisma.nidhiShareCertificate.findFirst({
      where: {
        id: id.data,
        tenantId: result.staff.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: result.staff.branchId,
      },
    });
    if (!cert) return withNoStore(fail('NIDHI_SHARE_CERTIFICATE_NOT_FOUND', 404));
    const [member, allotment, tenant, companySetting] = await Promise.all([
      prisma.nidhiMemberProfile.findFirst({
        where: {
          id: cert.memberProfileId,
          tenantId: result.staff.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: result.staff.branchId,
        },
        select: {
          memberNumber: true,
          customer: { select: { name: true, customerCode: true } },
        },
      }),
      prisma.nidhiShareAllotment.findFirst({
        where: { id: cert.allotmentId, tenantId: result.staff.tenantId, branchId: result.staff.branchId },
        select: {
          certificateNo: true,
          allotmentDate: true,
          nominalValue: true,
          paidAmount: true,
          event: { select: { decision: { select: { actorId: true } } } },
          application: { select: { shareClass: true } },
        },
      }),
      prisma.tenant.findFirst({ where: { id: result.staff.tenantId }, select: { name: true } }),
      prisma.appSetting.findUnique({
        where: { tenantId_key: { tenantId: result.staff.tenantId, key: 'nidhi_company_profile' } },
        select: { value: true },
      }),
    ]);
    const checkerUserId = allotment?.event?.decision?.actorId ?? null;
    const signUserIds = [cert.issuedBy, checkerUserId].filter((v): v is string => Boolean(v));
    const signUsers = signUserIds.length
      ? await prisma.user.findMany({ where: { tenantId: result.staff.tenantId, id: { in: signUserIds } }, select: { id: true, name: true } })
      : [];
    const signMap = new Map(signUsers.map((u) => [u.id, u.name]));
    const companyProfile = (() => {
      try {
        return companySetting?.value ? (JSON.parse(companySetting.value) as { legalName?: string; cin?: string; registeredOffice?: string }) : {};
      } catch {
        return {};
      }
    })();
    const payload = {
      id: cert.id,
      allotmentId: cert.allotmentId,
      serialNumber: cert.serialNumber,
      distinctiveFrom: cert.distinctiveFrom,
      distinctiveTo: cert.distinctiveTo,
      shareCount: cert.shareCount,
      templateVersion: cert.templateVersion,
      artifactHash: cert.artifactHash,
      verificationRef: `SCV-${cert.serialNumber}-${cert.artifactHash.slice(0, 8).toUpperCase()}`,
      status: cert.status,
      issuedAt: cert.issuedAt.toISOString().slice(0, 10),
      allotmentDate: allotment?.allotmentDate?.toISOString().slice(0, 10) ?? null,
      certificateNo: allotment?.certificateNo ?? null,
      memberNumber: member?.memberNumber ?? '-',
      memberName: member?.customer.name ?? '-',
      customerCode: member?.customer.customerCode ?? '-',
      shareClass: allotment?.application?.shareClass ?? 'Equity',
      nominalValue: allotment?.nominalValue?.toFixed(2) ?? '10.00',
      paidAmount: allotment?.paidAmount?.toFixed(2) ?? (cert.shareCount * 10).toFixed(2),
      companyName: companyProfile.legalName?.trim() || tenant?.name || 'NidhiCore Finance',
      companyCin: companyProfile.cin?.trim() || null,
      companyAddress: companyProfile.registeredOffice?.trim() || null,
      issuedByName: signMap.get(cert.issuedBy) ?? null,
      checkerName: checkerUserId ? (signMap.get(checkerUserId) ?? null) : null,
      isSandbox: !result.workspace.productionFinancialExecution,
    };
    if (searchParams.get('download') === '1') {
      const esc = (v: string | null | undefined) =>
        String(v ?? '—')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
      const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(payload.serialNumber)} — ${esc(payload.companyName)}</title>
<style>
  body { font-family: Georgia, serif; margin: 24px; color: #1f2937; }
  .cert { max-width: 820px; margin: 0 auto; border: 2px solid #0f766e; padding: 28px; position: relative; }
  .wm { border: 1px dashed #b91c1c; color: #b91c1c; padding: 6px 10px; font-family: sans-serif; font-size: 12px; font-weight: 700; text-align: center; margin-bottom: 16px; letter-spacing: 0.08em; }
  h1 { text-align: center; margin: 8px 0 4px; font-size: 24px; text-transform: uppercase; letter-spacing: 0.08em; }
  .meta { text-align: center; font-family: sans-serif; font-size: 12px; color: #4b5563; margin: 2px 0; }
  table { width: 100%; border-collapse: collapse; margin: 20px 0; font-family: sans-serif; font-size: 13px; }
  td, th { border: 1px solid #d1d5db; padding: 8px 10px; text-align: left; }
  th { background: #f8fafc; width: 32%; color: #374151; }
  .sigs { display: flex; justify-content: space-between; gap: 16px; margin-top: 28px; font-family: sans-serif; font-size: 12px; }
  .sig { flex: 1; border-top: 1px solid #6b7280; padding-top: 6px; }
  details { margin-top: 18px; font-family: monospace; font-size: 11px; color: #4b5563; }
  @media print { .no-print { display: none; } }
</style>
</head>
<body>
  <div class="cert">
    ${payload.isSandbox ? '<div class="wm">DEMO / NOT FOR FINANCIAL USE — SANDBOX TRAINING ARTIFACT</div>' : ''}
    <p class="meta"><strong>${esc(payload.companyName)}</strong></p>
    ${payload.companyCin ? `<p class="meta">CIN: ${esc(payload.companyCin)}</p>` : ''}
    ${payload.companyAddress ? `<p class="meta">${esc(payload.companyAddress)}</p>` : ''}
    <h1>Share Certificate</h1>
    <table>
      <tr><th>Certificate Number</th><td>${esc(payload.serialNumber)}</td></tr>
      <tr><th>Member / Folio Number</th><td>${esc(payload.memberNumber)} (${esc(payload.customerCode)})</td></tr>
      <tr><th>Member Name</th><td>${esc(payload.memberName)}</td></tr>
      <tr><th>Share Class</th><td>${esc(payload.shareClass)}</td></tr>
      <tr><th>Number of Shares</th><td>${payload.shareCount}</td></tr>
      <tr><th>Face Value per Share</th><td>INR ${esc(payload.nominalValue)}</td></tr>
      <tr><th>Paid-Up Value</th><td>INR ${esc(payload.paidAmount)}</td></tr>
      <tr><th>Distinctive Numbers</th><td>${payload.distinctiveFrom} - ${payload.distinctiveTo}</td></tr>
      <tr><th>Issue Date</th><td>${esc(payload.issuedAt)}</td></tr>
      <tr><th>Status</th><td>${esc(payload.status)}</td></tr>
      <tr><th>Verification Reference</th><td>${esc(payload.verificationRef)}</td></tr>
    </table>
    <div class="sigs">
      <div class="sig">Checker Authorization: ${esc(payload.checkerName ?? 'Authorized Checker on Record')}</div>
      <div class="sig">Issued By: ${esc(payload.issuedByName ?? 'Authorized Officer on Record')}</div>
    </div>
    <details class="no-print">
      <summary>Technical Audit Details</summary>
      <p>SHA-256 Artifact Hash: ${esc(payload.artifactHash)} | Template: ${esc(payload.templateVersion)}</p>
    </details>
  </div>
</body>
</html>`;
      const filename = buildNidhiReportFilename({
        reportKey: 'share-certificate',
        memberRef: payload.memberNumber,
        entityRef: payload.serialNumber,
        asOf: payload.issuedAt,
        ext: 'html',
      });
      return withNoStore(new Response(html, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'X-Content-Type-Options': 'nosniff',
        },
      }));
    }
    return withNoStore(ok(payload));
  }

  return withNoStore(ok(await getNidhiCustomerSharesData(result.staff)));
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
  if (!parsed.success) return withNoStore(fail('NIDHI_SHARE_COMMAND_INVALID', 400));
  try {
    await assertNidhiCustomerMutationAllowed(result, parsed.data.command);
  } catch {
    return withNoStore(fail('NIDHI_DEMO_READ_ONLY', 403));
  }

  const input = parsed.data;
  if (input.command === 'executeCorporateAction') {
    try {
      await executeCorporateAction(result.staff, { actionId: input.actionId, kind: input.kind });
      return withNoStore(fail('NIDHI_CORPORATE_ACTION_CAPABILITY_DISABLED', 403));
    } catch (err) {
      const code = err instanceof Error ? err.message : 'NIDHI_CORPORATE_ACTION_CAPABILITY_DISABLED';
      return withNoStore(fail(code, 403));
    }
  }
  const reviewer = result.workspace.financialAuthority.reviewer;
  if (!READ_COMMANDS.has(input.command)) {
    const expectedRole =
      MAKER_COMMANDS.has(input.command) ||
      (input.command === 'cancelOrRefundShareApplication' && !input.decisionId && !input.settlementLineId)
        ? 'maker'
        : 'checker';
    if (reviewer !== expectedRole) {
      return withNoStore(fail(expectedRole === 'maker' ? 'NIDHI_MAKER_AUTHORITY_REQUIRED' : 'NIDHI_CHECKER_AUTHORITY_REQUIRED', 403));
    }
  }

  try {
    const actor = result.staff;
    const { matrix } = buildSandboxLedgerMatrixSummary();

    if (input.command === 'proposeShareTerms') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      const terms = await proposeNidhiShareTerms(actor, { ...rest, evidenceHash });
      return withNoStore(ok({ id: terms.id, revisionNumber: terms.revisionNumber, nominalValue: terms.nominalValue.toFixed(2) }));
    }
    if (input.command === 'returnShareTerms') {
      const returned = await returnNidhiShareTerms(actor, input.termsId, input.remarks);
      return withNoStore(ok({ id: returned.id, returnedAt: returned.returnedAt }));
    }
    if (input.command === 'approveShareTerms') {
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: input.workflowRequestId,
        operationKind: 'approveShareTerms',
        subjectRef: input.termsId,
      });
      const terms = await approveNidhiShareTerms(actor, input.termsId, decisionId);
      await markWorkflowExecuted(actor, {
        requestId: input.workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'approveShareTerms',
        subjectRef: input.termsId,
      });
      return withNoStore(ok({ id: terms.id, approvedAt: terms.approvedAt }));
    }
    if (input.command === 'requestShares') {
      const app = await requestNidhiShares(actor, {
        memberId: input.memberId,
        shareCount: input.shareCount,
        idempotencyKey: input.idempotencyKey,
      });
      let workflow: { id: string; stage: string } | null = null;
      if (input.autoSubmitWorkflow) {
        const memberRow = await prisma.nidhiMemberProfile.findFirst({
          where: { id: app.memberProfileId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId },
          select: { memberNumber: true, customer: { select: { name: true } } },
        });
        const businessDate = input.businessDate ?? formatBusinessDate(new Date());
        const wf = await submitWorkflowRequest(actor, {
          target: { kind: 'shareSubscription', applicationId: app.id, businessDate },
          businessRef: memberRow?.memberNumber ?? app.memberProfileId,
          subjectLabel: `${memberRow?.customer.name ?? app.memberProfileId} · ${app.shareCount} shares`,
          memberName: memberRow?.customer.name,
          amount: app.totalAmount.toFixed(2),
          reason: `Share purchase request for ${app.shareCount} equity shares`,
          idempotencyKey: `share-sub-${app.id}`,
        });
        workflow = { id: wf.id, stage: wf.stage };
      }
      return withNoStore(ok({
        id: app.id,
        shareCount: app.shareCount,
        totalAmount: app.totalAmount.toFixed(2),
        workflow,
      }));
    }
    if (input.command === 'submitShareCompliance') {
      const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
      const app = await prisma.nidhiShareApplication.findFirst({
        where: { id: input.applicationId, ...scope },
        select: {
          id: true,
          memberProfileId: true,
          shareCount: true,
          totalAmount: true,
          subscriptionEventId: true,
          allotment: { select: { id: true } },
          memberProfile: { select: { memberNumber: true, customer: { select: { name: true } } } },
        },
      });
      if (!app) return withNoStore(fail('NIDHI_SHARE_APPLICATION_NOT_FOUND', 404));
      if (input.phase === 'allotment' && !app.subscriptionEventId) {
        return withNoStore(fail('NIDHI_SHARE_SUBSCRIPTION_REQUIRED', 400));
      }
      if (app.allotment) {
        return withNoStore(fail('NIDHI_SHARE_ALREADY_ALLOTTED', 409));
      }
      const opKind = input.phase === 'subscription' ? ('shareSubscription' as const) : ('shareAllotment' as const);
      const existingCandidates = await prisma.nidhiWorkflowRequest.findMany({
        where: {
          ...scope,
          operationKind: opKind,
          subjectRef: app.memberProfileId.toLowerCase(),
          stage: { notIn: ['CANCELLED', 'EXPIRED'] },
        },
        orderBy: [{ revision: 'desc' }, { updatedAt: 'desc' }],
      });
      const { best, duplicatePending } = selectBestShareWorkflow(existingCandidates, app.id);
      const activeNotExpired = !best?.expiresAt || best.expiresAt > new Date();
      if (best && ['SUBMITTED', 'IN_REVIEW', 'AUTHORIZED', 'EXECUTED'].includes(best.stage) && (best.stage !== 'AUTHORIZED' || activeNotExpired)) {
        if (duplicatePending.length > 0 && ['AUTHORIZED', 'EXECUTED'].includes(best.stage)) {
          await reconcileDuplicateShareWorkflows(actor, {
            applicationId: app.id,
            operationKind: opKind,
            canonicalWorkflowId: best.id,
            reason: `Reused existing ${best.stage.toLowerCase()} workflow ${best.id}.`,
          });
        }
        return withNoStore(ok({ workflowId: best.id, stage: best.stage, reused: true }));
      }
      const returnedWf = existingCandidates.find(
        (w) => extractTargetApplicationId(w.payloadJson) === app.id && w.stage === 'RETURNED',
      );
      const rejectedCount = existingCandidates.filter(
        (w) => extractTargetApplicationId(w.payloadJson) === app.id && w.stage === 'REJECTED',
      ).length;
      const target =
        input.phase === 'subscription'
          ? { kind: 'shareSubscription' as const, applicationId: app.id, businessDate: input.businessDate }
          : { kind: 'shareAllotment' as const, applicationId: app.id, businessDate: input.businessDate };
      const wf = await submitWorkflowRequest(actor, {
        target,
        requestId: returnedWf?.id,
        businessRef: app.memberProfile.memberNumber,
        subjectLabel: `${app.memberProfile.customer.name} · ${app.shareCount} shares`,
        memberName: app.memberProfile.customer.name,
        amount: app.totalAmount.toFixed(2),
        reason: input.phase === 'subscription'
          ? `Share subscription compliance review (${app.shareCount} shares)`
          : `Share allotment & register entry compliance review (${app.shareCount} shares)`,
        evidenceArtifactIds: input.evidenceArtifactId ? [input.evidenceArtifactId] : undefined,
        idempotencyKey: rejectedCount > 0 ? `share-${input.phase}-${app.id}-r${rejectedCount}` : `share-${input.phase}-${app.id}`,
      });
      return withNoStore(ok({ workflowId: wf.id, stage: wf.stage, reused: wf.idempotentReplay }));
    }
    if (input.command === 'recordSyntheticSharePayment') {
      if (profile.environment !== 'sandbox' || process.env.NODE_ENV === 'production') {
        return withNoStore(fail('NIDHI_PRODUCTION_EXECUTION_DISABLED', 403));
      }
      const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
      const app = await prisma.nidhiShareApplication.findFirst({
        where: { id: input.applicationId, ...scope },
        select: { id: true, totalAmount: true, subscriptionEventId: true },
      });
      if (!app) return withNoStore(fail('NIDHI_SHARE_APPLICATION_NOT_FOUND', 404));
      if (app.subscriptionEventId) return withNoStore(fail('NIDHI_SHARE_ALREADY_FUNDED', 409));

      const fundingRef = shareSubscriptionReference(app.id);
      const dupLine = await prisma.bankStatementLine.findFirst({
        where: {
          reference: fundingRef,
          statement: { bankAccount: scope },
        },
        select: { id: true, status: true },
      });
      if (dupLine) return withNoStore(fail('NIDHI_SHARE_PAYMENT_DUPLICATE', 409));

      const day = input.businessDate;
      const dayUtc = new Date(`${day}T00:00:00.000Z`);
      let bankAccount = input.bankAccountId
        ? await prisma.bankAccount.findFirst({ where: { id: input.bankAccountId, ...scope, isActive: true }, select: { id: true, name: true } })
        : await prisma.bankAccount.findFirst({ where: { ...scope, isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } });

      if (bankAccount) {
        const overlapping = await prisma.bankStatement.findFirst({
          where: { bankAccountId: bankAccount.id, statementFrom: { lte: dayUtc }, statementTo: { gte: dayUtc } },
          select: { id: true },
        });
        if (overlapping) bankAccount = null;
      }
      if (!bankAccount) {
        const bankCoa = await prisma.account.findFirst({
          where: { tenantId: actor.tenantId, code: '1201', deletedAt: null },
          select: { id: true },
        });
        if (!bankCoa) return withNoStore(fail('NIDHI_BANK_ACCOUNT_NOT_FOUND', 400));
        const suffix = app.id.slice(-8).toUpperCase();
        bankAccount = await prisma.bankAccount.create({
          data: {
            ...scope,
            name: `Sandbox Share Clearing ${suffix}`,
            bankName: 'Sandbox Clearing Bank',
            accountNo: `9912${suffix}`.slice(0, 40),
            ledgerAccountId: bankCoa.id,
            openingBalance: '0.00',
            openingAsOf: dayUtc,
          },
          select: { id: true, name: true },
        });
      }

      const amount = app.totalAmount.toFixed(2);
      const statementInput = {
        bankAccountId: bankAccount.id,
        from: day,
        to: day,
        openingBalance: '0.00',
        closingBalance: amount,
        csv: `date,reference,debit,credit\n${day},${fundingRef},0.00,${amount}`,
      };
      const preview = await previewNidhiSyntheticStatement(actor, statementInput);
      const staged = await stageNidhiSyntheticStatement(actor, statementInput, preview.fileHash);
      await prisma.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_synthetic_share_payment_recorded',
          entityType: 'nidhi_share_application',
          entityId: app.id,
          newValue: JSON.stringify({
            statementId: staged.id,
            bankAccountId: bankAccount.id,
            reference: fundingRef,
            amount,
            note: input.receiptNote ?? 'Synthetic sandbox payment simulated',
          }),
        },
      });
      return withNoStore(ok({ statementId: staged.id, fileHash: staged.fileHash, amount, bankAccountName: bankAccount.name }));
    }
    if (input.command === 'confirmAndPostShareSubscription') {
      const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
      const app = await prisma.nidhiShareApplication.findFirst({
        where: { id: input.applicationId, ...scope },
        select: { id: true, memberProfileId: true, totalAmount: true, subscriptionEventId: true },
      });
      if (!app) return withNoStore(fail('NIDHI_SHARE_APPLICATION_NOT_FOUND', 404));

      const fundingRef = shareSubscriptionReference(app.id);
      const wf = await resolveApplicationShareWorkflow(scope, app, 'shareSubscription', input.workflowRequestId);

      if (app.subscriptionEventId) {
        if (input.settlementLineId) {
          const lineCheck = await prisma.bankStatementLine.findFirst({
            where: { id: input.settlementLineId, statement: { bankAccount: scope, status: 'imported' } },
            select: { reference: true },
          });
          if (!lineCheck || (lineCheck.reference ?? '').trim().toLowerCase() !== fundingRef.toLowerCase()) {
            return withNoStore(fail('NIDHI_SHARE_ALREADY_FUNDED', 409));
          }
        }
        const resolvedWfId = wf?.id ?? input.workflowRequestId;
        await markWorkflowExecuted(actor, {
          requestId: resolvedWfId,
          policyDecisionId: wf?.policyDecisionId,
          operationKind: 'shareSubscription',
          subjectRef: app.memberProfileId.toLowerCase(),
          expectedTarget: { applicationId: app.id },
          financialEventId: app.subscriptionEventId,
        });
        await reconcileDuplicateShareWorkflows(actor, {
          applicationId: app.id,
          operationKind: 'shareSubscription',
          canonicalWorkflowId: resolvedWfId,
          reason: 'Reconciled duplicate subscription workflow on executed share subscription.',
        });
        return withNoStore(ok({ eventId: app.subscriptionEventId, nextAction: 'SUBMIT_ALLOTMENT', idempotentReplay: true }));
      }

      if (input.approveWorkflow && wf && ['SUBMITTED', 'IN_REVIEW'].includes(wf.stage)) {
        await reviewWorkflowRequest(actor, {
          requestId: wf.id,
          expectedRevision: wf.revision,
          action: 'APPROVE',
          notes: input.notes?.trim() && input.notes.trim().length >= 8
            ? input.notes.trim()
            : 'Reviewed share subscription compliance and bank payment evidence.',
        });
      }
      if (input.statementId && input.fileHash) {
        if (profile.environment !== 'sandbox' || process.env.NODE_ENV === 'production') {
          return withNoStore(fail('NIDHI_PRODUCTION_EXECUTION_DISABLED', 403));
        }
        await confirmNidhiSyntheticStatement(actor, input.statementId, input.fileHash);
      }

      const expectedAmt = app.totalAmount.toFixed(2);
      const matchedLine = input.settlementLineId
        ? await prisma.bankStatementLine.findFirst({
            where: { id: input.settlementLineId, statement: { bankAccount: scope, status: 'imported' } },
            select: { id: true, reference: true, credit: true, debit: true, status: true, matchedJournalLineId: true },
          })
        : await prisma.bankStatementLine.findFirst({
            where: {
              reference: fundingRef,
              credit: { gt: 0 },
              status: 'unmatched',
              matchedJournalLineId: null,
              statement: { bankAccount: scope, status: 'imported' },
            },
            select: { id: true, reference: true, credit: true, debit: true, status: true, matchedJournalLineId: true },
          });

      if (!matchedLine || !matchedLine.credit.gt(0) || matchedLine.debit.gt(0) || matchedLine.status !== 'unmatched' || matchedLine.matchedJournalLineId) {
        return withNoStore(fail('NIDHI_SHARE_PAYMENT_REQUIRED', 400));
      }
      if ((matchedLine.reference ?? '').trim().toLowerCase() !== fundingRef.toLowerCase()) {
        return withNoStore(fail('NIDHI_BANK_LINE_MISMATCH', 400));
      }
      if (matchedLine.credit.toFixed(2) !== expectedAmt) {
        return withNoStore(fail('NIDHI_BANK_AMOUNT_MISMATCH', 400));
      }

      const resolvedWfId = wf?.id ?? input.workflowRequestId;
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: resolvedWfId,
        operationKind: 'shareSubscription',
        subjectRef: app.memberProfileId.toLowerCase(),
        expectedTarget: { applicationId: app.id },
      });
      const event = await postNidhiShareSubscription(actor, matrix, app.id, input.businessDate, decisionId, matchedLine.id);
      await markWorkflowExecuted(actor, {
        requestId: resolvedWfId,
        policyDecisionId: decisionId,
        operationKind: 'shareSubscription',
        subjectRef: app.memberProfileId.toLowerCase(),
        expectedTarget: { applicationId: app.id },
        financialEventId: event.id,
      });
      await reconcileDuplicateShareWorkflows(actor, {
        applicationId: app.id,
        operationKind: 'shareSubscription',
        canonicalWorkflowId: resolvedWfId,
        reason: 'Superseded duplicate share subscription workflow after receipt posting.',
      });
      return withNoStore(ok({ eventId: event.id, nextAction: 'SUBMIT_ALLOTMENT' }));
    }
    if (input.command === 'approveAndAllotShares') {
      const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
      const app = await prisma.nidhiShareApplication.findFirst({
        where: { id: input.applicationId, ...scope },
        select: {
          id: true,
          memberProfileId: true,
          allotment: { select: { id: true, certificateNo: true, distinctiveFrom: true, distinctiveTo: true, eventId: true } },
        },
      });
      if (!app) return withNoStore(fail('NIDHI_SHARE_APPLICATION_NOT_FOUND', 404));

      const wf = await resolveApplicationShareWorkflow(scope, app, 'shareAllotment', input.workflowRequestId);
      const resolvedWfId = wf?.id ?? input.workflowRequestId;

      if (app.allotment) {
        await markWorkflowExecuted(actor, {
          requestId: resolvedWfId,
          policyDecisionId: wf?.policyDecisionId,
          operationKind: 'shareAllotment',
          subjectRef: app.memberProfileId.toLowerCase(),
          expectedTarget: { applicationId: app.id },
          financialEventId: app.allotment.eventId,
        });
        await reconcileDuplicateShareWorkflows(actor, {
          applicationId: app.id,
          operationKind: 'shareAllotment',
          canonicalWorkflowId: resolvedWfId,
          reason: 'Reconciled duplicate allotment workflow on executed share allotment.',
        });
        let certificateSerial: string | null = null;
        if (input.autoIssueCertificate !== false) {
          const existingCert = await prisma.nidhiShareCertificate.findFirst({
            where: { ...scope, allotmentId: app.allotment.id, status: 'ACTIVE' },
            select: { serialNumber: true },
          });
          if (existingCert) {
            certificateSerial = existingCert.serialNumber;
          } else {
            const cert = await issueOrReprintNidhiShareCertificate(actor, {
              allotmentId: app.allotment.id,
              serialNumber: `CERT-${app.allotment.certificateNo}`,
              templateVersion: 'v1',
            });
            certificateSerial = cert.serialNumber;
          }
        }
        return withNoStore(ok({
          id: app.allotment.id,
          certificateNo: app.allotment.certificateNo,
          certificateSerial,
          range: `${app.allotment.distinctiveFrom}-${app.allotment.distinctiveTo}`,
          idempotentReplay: true,
        }));
      }

      if (input.approveWorkflow && wf && ['SUBMITTED', 'IN_REVIEW'].includes(wf.stage)) {
        await reviewWorkflowRequest(actor, {
          requestId: wf.id,
          expectedRevision: wf.revision,
          action: 'APPROVE',
          notes: input.notes?.trim() && input.notes.trim().length >= 8
            ? input.notes.trim()
            : 'Verified settled payment and approved share allotment.',
        });
      }
      const resolutionHash = await resolveServerEvidenceHash(actor, {
        fallbackPayload: { applicationId: input.applicationId, businessDate: input.businessDate },
      });
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: resolvedWfId,
        operationKind: 'shareAllotment',
        subjectRef: app.memberProfileId.toLowerCase(),
        expectedTarget: { applicationId: input.applicationId },
      });
      const allotment = await allotNidhiShares(actor, matrix, input.applicationId, input.businessDate, resolutionHash, decisionId);
      await markWorkflowExecuted(actor, {
        requestId: resolvedWfId,
        policyDecisionId: decisionId,
        operationKind: 'shareAllotment',
        subjectRef: app.memberProfileId.toLowerCase(),
        expectedTarget: { applicationId: input.applicationId },
        financialEventId: allotment.eventId,
      });
      await reconcileDuplicateShareWorkflows(actor, {
        applicationId: app.id,
        operationKind: 'shareAllotment',
        canonicalWorkflowId: resolvedWfId,
        reason: 'Superseded duplicate share allotment workflow after allotment posting.',
      });
      let certificateSerial: string | null = null;
      if (input.autoIssueCertificate !== false) {
        const existingCert = await prisma.nidhiShareCertificate.findFirst({
          where: { ...scope, allotmentId: allotment.id, status: 'ACTIVE' },
          select: { serialNumber: true },
        });
        if (existingCert) {
          certificateSerial = existingCert.serialNumber;
        } else {
          const cert = await issueOrReprintNidhiShareCertificate(actor, {
            allotmentId: allotment.id,
            serialNumber: `CERT-${allotment.certificateNo}`,
            templateVersion: 'v1',
          });
          certificateSerial = cert.serialNumber;
        }
      }
      return withNoStore(ok({
        id: allotment.id,
        certificateNo: allotment.certificateNo,
        certificateSerial,
        range: `${allotment.distinctiveFrom}-${allotment.distinctiveTo}`,
      }));
    }
    if (input.command === 'postShareSubscription') {
      const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
      const app = await prisma.nidhiShareApplication.findFirst({
        where: { id: input.applicationId, ...scope },
        select: { id: true, memberProfileId: true, totalAmount: true },
      });
      if (!app) return withNoStore(fail('NIDHI_SHARE_APPLICATION_NOT_FOUND', 404));
      const fundingRef = shareSubscriptionReference(app.id);
      const settlementLine = await prisma.bankStatementLine.findFirst({
        where: { id: input.settlementLineId, statement: { bankAccount: scope, status: 'imported' } },
        select: { id: true, reference: true, credit: true, debit: true, status: true, matchedJournalLineId: true },
      });
      if (settlementLine && (settlementLine.reference ?? '').trim().toLowerCase() !== fundingRef.toLowerCase()) {
        return withNoStore(fail('NIDHI_BANK_LINE_MISMATCH', 400));
      }
      if (settlementLine && settlementLine.credit.toFixed(2) !== app.totalAmount.toFixed(2)) {
        return withNoStore(fail('NIDHI_BANK_AMOUNT_MISMATCH', 400));
      }
      const wf = await resolveApplicationShareWorkflow(scope, app, 'shareSubscription', input.workflowRequestId);
      const resolvedWfId = wf?.id ?? input.workflowRequestId;
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: resolvedWfId,
        operationKind: 'shareSubscription',
        subjectRef: app.memberProfileId.toLowerCase(),
        expectedTarget: { applicationId: input.applicationId },
      });
      const event = await postNidhiShareSubscription(
        actor,
        matrix,
        input.applicationId,
        input.businessDate,
        decisionId,
        input.settlementLineId,
      );
      await markWorkflowExecuted(actor, {
        requestId: resolvedWfId,
        policyDecisionId: decisionId,
        operationKind: 'shareSubscription',
        subjectRef: app.memberProfileId.toLowerCase(),
        expectedTarget: { applicationId: input.applicationId },
        financialEventId: event.id,
      });
      await reconcileDuplicateShareWorkflows(actor, {
        applicationId: app.id,
        operationKind: 'shareSubscription',
        canonicalWorkflowId: resolvedWfId,
        reason: 'Superseded duplicate share subscription workflow after receipt posting.',
      });
      return withNoStore(ok({ eventId: event.id }));
    }
    if (input.command === 'allotShares') {
      const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
      const app = await prisma.nidhiShareApplication.findFirst({
        where: { id: input.applicationId, ...scope },
        select: { id: true, memberProfileId: true },
      });
      if (!app) return withNoStore(fail('NIDHI_SHARE_APPLICATION_NOT_FOUND', 404));
      const wf = await resolveApplicationShareWorkflow(scope, app, 'shareAllotment', input.workflowRequestId);
      const resolvedWfId = wf?.id ?? input.workflowRequestId;
      const resolutionHash = await resolveServerEvidenceHash(actor, {
        evidenceHash: input.resolutionHash,
        evidenceArtifactId: input.evidenceArtifactId,
        fallbackPayload: { applicationId: input.applicationId, businessDate: input.businessDate },
      });
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: input.decisionId,
        workflowRequestId: resolvedWfId,
        operationKind: 'shareAllotment',
        subjectRef: app.memberProfileId.toLowerCase(),
        expectedTarget: { applicationId: input.applicationId },
      });
      const allotment = await allotNidhiShares(
        actor,
        matrix,
        input.applicationId,
        input.businessDate,
        resolutionHash,
        decisionId,
      );
      await markWorkflowExecuted(actor, {
        requestId: resolvedWfId,
        policyDecisionId: decisionId,
        operationKind: 'shareAllotment',
        subjectRef: app.memberProfileId.toLowerCase(),
        expectedTarget: { applicationId: input.applicationId },
        financialEventId: allotment.eventId,
      });
      await reconcileDuplicateShareWorkflows(actor, {
        applicationId: app.id,
        operationKind: 'shareAllotment',
        canonicalWorkflowId: resolvedWfId,
        reason: 'Superseded duplicate share allotment workflow after allotment posting.',
      });
      return withNoStore(ok({
        id: allotment.id,
        certificateNo: allotment.certificateNo,
        range: `${allotment.distinctiveFrom}-${allotment.distinctiveTo}`,
      }));
    }
    if (input.command === 'issueShareCertificate') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      const cert = await issueOrReprintNidhiShareCertificate(actor, rest);
      return withNoStore(ok({ id: cert.id, serialNumber: cert.serialNumber, status: cert.status }));
    }
    if (input.command === 'executeShareTransfer') {
      const { command: _cmd, decisionId: rawDecisionId, workflowRequestId, ...rest } = input;
      void _cmd;
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDecisionId,
        workflowRequestId,
        operationKind: 'transferShares',
        subjectRef: rest.fromMemberId,
        expectedTarget: { requestKey: rest.requestKey, toMemberId: rest.toMemberId, shares: rest.shares },
      });
      const requestKey = await approvedRequestKey(actor, decisionId, rest.requestKey);
      const transfer = await executeNidhiShareTransfer(actor, { ...rest, requestKey, decisionId });
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'transferShares',
        subjectRef: rest.fromMemberId,
      });
      return withNoStore(ok({ id: transfer.id, status: transfer.status }));
    }
    if (input.command === 'quoteShareTransfer') {
      return withNoStore(ok(await quoteNidhiShareTransfer(actor, {
        fromMemberId: input.fromMemberId,
        toMemberId: input.toMemberId,
        shares: input.shares,
      })));
    }
    if (input.command === 'proposeShareJointHolder') {
      const { command: _cmd, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, fallbackPayload: rest });
      return withNoStore(ok(await proposeShareJointHolder(actor, { ...rest, evidenceHash })));
    }
    if (input.command === 'approveShareJointHolder') {
      return withNoStore(ok(await approveShareJointHolder(actor, input.approvalId)));
    }
    if (input.command === 'recordCertificateDelivery') {
      return withNoStore(ok(await recordNidhiCertificateDelivery(actor, {
        certificateId: input.certificateId,
        dispatchEvidenceHash: input.dispatchEvidenceHash,
        deliveredAt: input.deliveredAt,
      })));
    }
    if (input.command === 'getDividendWorkbench') {
      return withNoStore(ok(await getNidhiDividendWorkbench(actor)));
    }
    if (input.command === 'quoteMemberCessation') {
      return withNoStore(ok(await quoteNidhiMemberCessation(actor, { memberProfileId: input.memberProfileId })));
    }
    if (input.command === 'previewCorporateAction') {
      return withNoStore(ok(await previewNidhiCorporateAction(actor, input.payload)));
    }
    if (input.command === 'createCorporateActionDraft') {
      const result = await createCorporateActionDraft(actor, { idempotencyKey: input.idempotencyKey, payload: input.payload });
      return withNoStore(ok({ id: result.action.id, status: result.action.status, revision: result.action.revision, replayed: result.replayed, requestDigest: result.action.requestDigest }));
    }
    if (input.command === 'requestCorporateActionReview') {
      const updated = await requestCorporateActionReview(actor, { actionId: input.actionId, expectedRevision: input.expectedRevision });
      return withNoStore(ok({ id: updated.id, status: updated.status, revision: updated.revision }));
    }
    if (input.command === 'createCorporateMeeting') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      const meeting = await createCorporateMeeting(actor, rest);
      return withNoStore(ok({ id: meeting.id, status: meeting.status }));
    }
    if (input.command === 'certifyCorporateMeeting') {
      const updated = await certifyCorporateMeeting(actor, {
        meetingId: input.meetingId,
        attendeesPresent: input.attendeesPresent,
        minutesEvidenceHash: input.minutesEvidenceHash,
      });
      return withNoStore(ok({ id: updated.id, status: updated.status }));
    }
    if (input.command === 'createFilingObligation') {
      const { command: _cmd, ...rest } = input;
      void _cmd;
      const filing = await createFilingObligation(actor, rest);
      return withNoStore(ok({ id: filing.id, status: filing.status }));
    }
    if (input.command === 'attachFilingEvidence') {
      const updated = await attachFilingEvidence(actor, {
        filingId: input.filingId,
        acknowledgementRef: input.acknowledgementRef,
        evidenceHash: input.evidenceHash,
      });
      return withNoStore(ok({ id: updated.id, status: updated.status }));
    }
    if (input.command === 'verifyFilingObligation') {
      const updated = await verifyFilingObligation(actor, { filingId: input.filingId });
      return withNoStore(ok({ id: updated.id, status: updated.status }));
    }
    if (input.command === 'previewPollVoteCap') {
      return withNoStore(ok(await previewCompanyPollVoteCap(actor, input.capPct)));
    }
    if (input.command === 'declareDividend') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, termsDecisionId: rawTermsDec, decisionId: rawDec, workflowRequestId, ...rest } = input;
      void _cmd;
      const proposedRate = new DepositDecimal(rest.dividendRatePct);
      if (proposedRate.lte(0) || proposedRate.gt(NIDHI_STATUTORY_DIVIDEND_RATE_CAP)) {
        return withNoStore(fail('NIDHI_DIVIDEND_CAP_EXCEEDED', 400));
      }
      if (rest.statutoryCapPct !== undefined && !new DepositDecimal(rest.statutoryCapPct).eq(NIDHI_STATUTORY_DIVIDEND_RATE_CAP)) {
        return withNoStore(fail('NIDHI_DIVIDEND_CAP_EXCEEDED', 400));
      }
      const [fiscalFact, effCap] = await prisma.$transaction(async (tx) => [
        await readVerifiedDividendFiscalFact(tx, { tenantId: actor.tenantId, appType: actor.appType }, rest.businessDate),
        await getEffectiveAuthorizedSharesInTx(tx, actor, rest.businessDate),
      ]);
      if (!fiscalFact || !effCap) return withNoStore(fail('NIDHI_DIVIDEND_PROFIT_UNVERIFIED', 422));
      if (rest.distributableProfit !== undefined && !new DepositDecimal(rest.distributableProfit).eq(fiscalFact.profit)) {
        return withNoStore(fail('NIDHI_DIVIDEND_REQUEST_CONFLICT', 409));
      }
      if (rest.faceValue !== undefined && !new DepositDecimal(rest.faceValue).eq(effCap.nominalValue)) {
        return withNoStore(fail('NIDHI_DIVIDEND_REQUEST_CONFLICT', 409));
      }
      const normalized = {
        ...rest,
        distributableProfit: fiscalFact.profit,
        statutoryCapPct: fiscalFact.cap,
        faceValue: effCap.nominalValue,
      };
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: normalized });
      const decisionId = await resolveDecisionIdForOperation(actor, {
        decisionId: rawDec,
        workflowRequestId,
        operationKind: 'declareDividend',
        subjectRef: rest.resolutionRef,
      });
      const termsDecisionId = rawTermsDec?.trim() || decisionId;
      const decl = await declareNidhiDividend(actor, matrix, { ...normalized, evidenceHash, termsDecisionId, decisionId });
      await markWorkflowExecuted(actor, {
        requestId: workflowRequestId,
        policyDecisionId: decisionId,
        operationKind: 'declareDividend',
        subjectRef: rest.resolutionRef,
      });
      return withNoStore(ok({ id: decl.id, status: decl.status, totalGross: decl.totalGross.toFixed(2) }));
    }
    if (input.command === 'quoteDividend') {
      const { command: _cmd, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const proposedRate = new DepositDecimal(rest.dividendRatePct);
      if (proposedRate.lte(0) || proposedRate.gt(NIDHI_STATUTORY_DIVIDEND_RATE_CAP)) {
        return withNoStore(fail('NIDHI_DIVIDEND_CAP_EXCEEDED', 400));
      }
      if (rest.statutoryCapPct !== undefined && !new DepositDecimal(rest.statutoryCapPct).eq(NIDHI_STATUTORY_DIVIDEND_RATE_CAP)) {
        return withNoStore(fail('NIDHI_DIVIDEND_CAP_EXCEEDED', 400));
      }
      const [fiscalFact, effCap] = await prisma.$transaction(async (tx) => [
        await readVerifiedDividendFiscalFact(tx, { tenantId: actor.tenantId, appType: actor.appType }, rest.businessDate),
        await getEffectiveAuthorizedSharesInTx(tx, actor, rest.businessDate),
      ]);
      if (!fiscalFact || !effCap) return withNoStore(fail('NIDHI_DIVIDEND_PROFIT_UNVERIFIED', 422));
      if (rest.distributableProfit !== undefined && !new DepositDecimal(rest.distributableProfit).eq(fiscalFact.profit)) {
        return withNoStore(fail('NIDHI_DIVIDEND_REQUEST_CONFLICT', 409));
      }
      if (rest.faceValue !== undefined && !new DepositDecimal(rest.faceValue).eq(effCap.nominalValue)) {
        return withNoStore(fail('NIDHI_DIVIDEND_REQUEST_CONFLICT', 409));
      }
      const normalized = {
        ...rest,
        distributableProfit: fiscalFact.profit,
        statutoryCapPct: fiscalFact.cap,
        faceValue: effCap.nominalValue,
      };
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, fallbackPayload: normalized });
      return withNoStore(ok(await quoteNidhiDividend(actor, { ...normalized, evidenceHash })));
    }
    if (input.command === 'proposeAuthorizedCapital') {
      const { command: _cmd, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, fallbackPayload: rest });
      return withNoStore(ok(await proposeAuthorizedCapitalCeiling(actor, { ...rest, evidenceHash })));
    }
    if (input.command === 'approveAuthorizedCapital') {
      return withNoStore(ok(await approveAuthorizedCapitalCeiling(actor, input.approvalId)));
    }
    if (input.command === 'cancelOrRefundShareApplication') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      return withNoStore(ok(await cancelOrRefundNidhiShareApplication(actor, matrix, { ...rest, evidenceHash })));
    }
    if (input.command === 'executeShareTransmissionOrRedemption') {
      const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
      void _cmd;
      const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
      return withNoStore(ok(await executeNidhiShareTransmissionOrRedemption(actor, matrix, { ...rest, evidenceHash })));
    }
    const { command: _cmd, evidenceArtifactId, evidenceHash: rawHash, ...rest } = input;
    void _cmd;
    const evidenceHash = await resolveServerEvidenceHash(actor, { evidenceHash: rawHash, evidenceArtifactId, fallbackPayload: rest });
    const batch = await createNidhiDividendPayoutBatch(actor, { ...rest, evidenceHash });
    return withNoStore(ok({ id: batch.id, batchKey: batch.batchKey, status: batch.status }));
  } catch (err) {
    const code = err instanceof Error ? err.message : 'NIDHI_SHARE_COMMAND_FAILED';
    const status =
      code === 'NIDHI_SHARE_CERTIFICATE_ALREADY_ACTIVE' ||
      code === 'NIDHI_SHARE_CERTIFICATE_REQUEST_CONFLICT' ||
      code === 'NIDHI_IDEMPOTENCY_CONFLICT' ||
      code === 'NIDHI_STALE_ACTION_REVISION' ||
      code === 'NIDHI_JOINT_HOLDER_ORDER_CONFLICT' ||
      code === 'NIDHI_DIVIDEND_REQUEST_CONFLICT'
        ? 409
        : code === 'NIDHI_MAKER_AUTHORITY_REQUIRED' ||
          code === 'NIDHI_CHECKER_AUTHORITY_REQUIRED' ||
          code === 'NIDHI_CORPORATE_ACTION_CAPABILITY_DISABLED' ||
          code === 'NIDHI_CORPORATE_ACTION_PROHIBITED' ||
          code === 'NIDHI_POLICY_AUTHORITY_DENIED'
          ? 403
          : code === 'NIDHI_MEETING_CERTIFICATION_BLOCKED' ||
            code === 'NIDHI_DIVIDEND_PROFIT_UNVERIFIED' ||
            code === 'NIDHI_ACTION_EVIDENCE_REQUIRED'
            ? 422
            : code.startsWith('NIDHI_')
              ? 400
              : 500;
    return withNoStore(fail(code, status));
  }
}
