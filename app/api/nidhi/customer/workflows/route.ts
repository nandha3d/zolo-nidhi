import { z } from 'zod';
import { fail, ok } from '@/lib/api/v1-envelope';
import prisma from '@/lib/db';
import { nidhiReference } from '@/lib/nidhi/approvalIntent';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import { getNidhiCustomerProfile, NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { NIDHI_EVIDENCE_CATEGORIES, readEncryptedEvidence, type NidhiEvidenceCategory } from '@/lib/nidhi/evidenceStorage';
import { NIDHI_EVIDENCE_MAX_BYTES } from '@/lib/nidhi/regulatoryDocRules';
import {
  attachWorkflowEvidence,
  finalizeWorkflowDecision,
  getUnifiedApprovalsInbox,
  getWorkflowRequestDetail,
  previewWorkflow,
  reviewWorkflowRequest,
  submitWorkflowRequest,
} from '@/lib/nidhi/workflowOrchestrator';

const commandSchema = z.discriminatedUnion('command', [
  z.object({
    command: z.literal('previewWorkflow'),
    target: z.record(z.string(), z.unknown()),
    evidenceArtifactIds: z.array(nidhiReference).max(10).optional(),
  }).strict(),
  z.object({
    command: z.literal('attachEvidence'),
    category: z.enum(NIDHI_EVIDENCE_CATEGORIES),
    subjectRef: nidhiReference,
    fileBase64: z.string().min(8).max(Math.ceil(NIDHI_EVIDENCE_MAX_BYTES * 1.45)),
    mimeType: z.enum(['application/pdf', 'image/png', 'image/jpeg']),
    requestId: nidhiReference.optional(),
    legalHold: z.boolean().optional(),
  }).strict(),
  z.object({
    command: z.literal('submitWorkflow'),
    target: z.record(z.string(), z.unknown()),
    businessRef: z.string().trim().min(1).max(128).optional(),
    subjectLabel: z.string().trim().min(2).max(191),
    memberName: z.string().trim().min(1).max(191).optional(),
    amount: z.union([z.string(), z.number()]).nullable().optional(),
    reason: z.string().trim().min(2).max(500),
    evidenceArtifactIds: z.array(nidhiReference).max(10).optional(),
    idempotencyKey: z.string().trim().min(4).max(128).optional(),
    requestId: nidhiReference.optional(),
    quoteSnapshot: z.record(z.string(), z.unknown()).nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('reviewWorkflow'),
    requestId: nidhiReference,
    expectedRevision: z.number().int().positive(),
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    notes: z.string().trim().min(8).max(500),
  }).strict(),
  z.object({
    command: z.literal('finalizeWorkflowDecision'),
    requestId: nidhiReference,
  }).strict(),
]);

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

function mapErrorStatus(code: string): number {
  if (
    code === 'NIDHI_DEMO_READ_ONLY' ||
    code === 'NIDHI_POLICY_AUTHORITY_DENIED' ||
    code === 'NIDHI_SELF_APPROVAL_PROHIBITED' ||
    code === 'NIDHI_WORKFLOW_POLICY_DENIED' ||
    code === 'NIDHI_POLICY_ORIGIN_DENIED'
  ) {
    return 403;
  }
  if (
    code === 'NIDHI_WORKFLOW_NOT_FOUND' ||
    code === 'NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND' ||
    code === 'NIDHI_EVIDENCE_NOT_FOUND'
  ) {
    return 404;
  }
  if (
    code === 'NIDHI_WORKFLOW_REVISION_CONFLICT' ||
    code === 'NIDHI_WORKFLOW_IDEMPOTENCY_CONFLICT' ||
    code === 'NIDHI_WORKFLOW_INVALID_STAGE' ||
    code === 'NIDHI_WORKFLOW_AMBIGUOUS' ||
    code === 'NIDHI_WORKFLOW_COMMAND_MISMATCH' ||
    code === 'NIDHI_WORKFLOW_SUBJECT_MISMATCH' ||
    code === 'NIDHI_WORKFLOW_PAYLOAD_MISMATCH' ||
    code === 'NIDHI_POLICY_DECISION_REFERENCE_CONFLICT' ||
    code === 'NIDHI_EVIDENCE_REVISION_CONFLICT'
  ) {
    return 409;
  }
  if (
    code === 'NIDHI_WORKFLOW_COMPLIANCE_BLOCKED' ||
    code === 'NIDHI_CUSTOMER_EVIDENCE_REQUIRED' ||
    code === 'NIDHI_CUSTOMER_EVIDENCE_STALE' ||
    code === 'NIDHI_REVIEW_NOTES_REQUIRED' ||
    code === 'NIDHI_EVIDENCE_FORMAT_INVALID' ||
    code === 'NIDHI_EVIDENCE_SIZE_INVALID'
  ) {
    return 400;
  }
  return 400;
}

export async function GET(request: Request) {
  if (!getNidhiCustomerProfile()) return withNoStore(fail('NOT_FOUND', 404));
  const url = new URL(request.url);
  const branchId = request.headers.get('x-branch-id') ?? url.searchParams.get('branch') ?? undefined;
  const ready = await getNidhiCustomerWorkspace(branchId);
  if (ready.status === 'unavailable') return withNoStore(fail('NOT_FOUND', 404));
  if (ready.status === 'denied') return withNoStore(fail('FORBIDDEN', 403));

  const artifactId = url.searchParams.get('artifactId');
  if (artifactId) {
    if (!ready.workspace.financialAuthority.reviewer) {
      return withNoStore(fail('NIDHI_POLICY_AUTHORITY_DENIED', 403));
    }
    const cleanId = nidhiReference.safeParse(artifactId);
    if (!cleanId.success) return withNoStore(fail('NIDHI_EVIDENCE_NOT_FOUND', 400));
    const meta = await prisma.nidhiEncryptedEvidence.findFirst({
      where: {
        id: cleanId.data,
        tenantId: ready.staff.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: ready.staff.branchId,
      },
      select: { category: true, subjectRef: true, revision: true },
    });
    if (!meta || (meta.category === 'KYC' && meta.revision.startsWith('onboarding-'))) {
      return withNoStore(fail('NIDHI_EVIDENCE_NOT_FOUND', 404));
    }
    try {
      const file = await readEncryptedEvidence(
        ready.staff,
        meta.category as NidhiEvidenceCategory,
        meta.subjectRef,
        meta.revision,
      );
      return withNoStore(
        new Response(new Uint8Array(file.content), {
          headers: {
            'Content-Type': file.mimeType,
            'Content-Disposition': `inline; filename="workflow-evidence.${file.extension}"`,
            'X-Content-Type-Options': 'nosniff',
          },
        }),
      );
    } catch (error) {
      const code = error instanceof Error ? error.message : 'NIDHI_EVIDENCE_READ_FAILED';
      return withNoStore(fail(code, mapErrorStatus(code)));
    }
  }

  const requestId = url.searchParams.get('requestId');
  if (requestId) {
    const detail = await getWorkflowRequestDetail(ready.staff, requestId);
    if (!detail) return withNoStore(fail('NIDHI_WORKFLOW_NOT_FOUND', 404));
    return withNoStore(ok(detail));
  }

  const inbox = await getUnifiedApprovalsInbox(ready.staff, {
    reviewer: ready.workspace.financialAuthority.reviewer,
    tab: url.searchParams.get('tab') ?? undefined,
    search: url.searchParams.get('search') ?? undefined,
    operationKind: url.searchParams.get('operationKind') ?? undefined,
    page: Number(url.searchParams.get('page') ?? '1') || 1,
    pageSize: Number(url.searchParams.get('pageSize') ?? '20') || 20,
  });
  return withNoStore(ok(inbox));
}

export async function POST(request: Request) {
  const profile = getNidhiCustomerProfile();
  if (!profile) return withNoStore(fail('NOT_FOUND', 404));
  if (
    request.headers.get('origin') !== profile.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    return withNoStore(fail('NIDHI_POLICY_ORIGIN_DENIED', 403));
  }
  const branchId = request.headers.get('x-branch-id') ?? undefined;
  const ready = await getNidhiCustomerWorkspace(branchId);
  if (ready.status === 'unavailable') return withNoStore(fail('NOT_FOUND', 404));
  if (ready.status === 'denied') return withNoStore(fail('FORBIDDEN', 403));

  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return withNoStore(fail('INVALID_WORKFLOW_REQUEST', 400));
  }

  try {
    await assertNidhiCustomerMutationAllowed(ready, parsed.data.command);

    switch (parsed.data.command) {
      case 'previewWorkflow': {
        const preview = await previewWorkflow(
          ready.staff,
          parsed.data.target,
          parsed.data.evidenceArtifactIds ?? [],
        );
        return withNoStore(ok(preview));
      }
      case 'attachEvidence': {
        const saved = await attachWorkflowEvidence(ready.staff, parsed.data);
        return withNoStore(ok(saved));
      }
      case 'submitWorkflow': {
        const submitted = await submitWorkflowRequest(ready.staff, parsed.data);
        return withNoStore(ok(submitted));
      }
      case 'reviewWorkflow': {
        const reviewed = await reviewWorkflowRequest(ready.staff, parsed.data);
        return withNoStore(ok(reviewed));
      }
      case 'finalizeWorkflowDecision': {
        const finalized = await finalizeWorkflowDecision(ready.staff, {
          requestId: parsed.data.requestId,
        });
        return withNoStore(ok(finalized));
      }
    }
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'P2028') {
      return withNoStore(fail('WORKFLOW_OPERATION_FAILED', 503));
    }
    const code = err instanceof Error ? err.message : 'WORKFLOW_OPERATION_FAILED';
    return withNoStore(fail(code, mapErrorStatus(code)));
  }
}
