import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import {
  issueVerifiedWorkflowDecision,
  recordCustomerPolicyDecision,
  resolveIntentForTarget,
  submitCustomerPolicyEvidence,
  verifyCustomerPolicyEvidence,
  type CustomerDecisionTarget,
} from './customerPolicyDecision';
import { NIDHI_APP_TYPE } from './edition';
import {
  NIDHI_EVIDENCE_CATEGORIES,
  prepareEncryptedEvidence,
  storeEncryptedEvidenceInTx,
  type NidhiEvidenceCategory,
} from './evidenceStorage';
import { assertSandboxPolicyAuthority, computeCanonicalPolicyDigest, type NidhiPolicyActor } from './policyStore';
import {
  evaluateStatutoryCompliance,
  evaluateStatutoryComplianceInTx,
  persistEvaluationSnapshotInTx,
} from './regulatory/evaluator';
import { extractTargetApplicationId, selectBestShareWorkflow } from './membership/shareLifecyclePolicy';
import { evaluateWorkflowCompliance, type WorkflowComplianceEvaluation } from './workflowCompliance';

export { extractTargetApplicationId, selectBestShareWorkflow };

export type WorkflowStage =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'IN_REVIEW'
  | 'RETURNED'
  | 'REJECTED'
  | 'READY_TO_FINALIZE'
  | 'AUTHORIZED'
  | 'EXECUTED'
  | 'EXPIRED'
  | 'CANCELLED';

export type WorkflowExecutionStatus =
  | 'NOT_STARTED'
  | 'AWAITING_SETTLEMENT'
  | 'POSTED'
  | 'FAILED'
  | 'REVERSED';

const WORKSPACE_ROUTE_BY_TARGET: Record<string, string> = {
  admitMember: '/nidhi/app/members',
  verifyNominees: '/nidhi/app/members',
  exitMembership: '/nidhi/app/members',
  approveShareTerms: '/nidhi/app/shares',
  shareSubscription: '/nidhi/app/shares',
  shareAllotment: '/nidhi/app/shares',
  transferShares: '/nidhi/app/shares',
  declareDividend: '/nidhi/app/shares',
  approveDepositLimits: '/nidhi/app/deposits',
  publishDepositProduct: '/nidhi/app/deposits',
  openDeposit: '/nidhi/app/deposits',
  fundFixedDeposit: '/nidhi/app/deposits',
  depositAccrual: '/nidhi/app/deposits',
  postRdReceipt: '/nidhi/app/deposits',
  accrualCorrection: '/nidhi/app/deposits',
  approveSettlement: '/nidhi/app/deposits',
  settlementLiability: '/nidhi/app/deposits',
  maturityPayout: '/nidhi/app/deposits',
  unclaimedClaim: '/nidhi/app/deposits',
  sanctionLoan: '/nidhi/app/lending',
  fundLoanApproval: '/nidhi/app/lending',
  fundLoanLedger: '/nidhi/app/lending',
  disburseLoanTranche: '/nidhi/app/lending',
  settleLoan: '/nidhi/app/lending',
  loanV2BankPayment: '/nidhi/app/lending',
  loanV2BankReturn: '/nidhi/app/lending',
  collectionLoanRepayment: '/nidhi/app/collections',
  reverseEvent: '/nidhi/app/collections',
  chequeClear: '/nidhi/app/teller',
  dayClose: '/nidhi/app/teller',
  dayReopen: '/nidhi/app/teller',
  approvePayoutBatch: '/nidhi/app/deposits',
  confirmPayoutAttempt: '/nidhi/app/deposits',
  recordPayoutOutcome: '/nidhi/app/deposits',
  bankSplitSettle: '/nidhi/app/accounting',
};

export function canonicalJsonHash(value: unknown): string {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v as Record<string, unknown>)
          .sort()
          .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return createHash('sha256').update(JSON.stringify(sortKeys(value))).digest('hex');
}

/**
 * Safely reconciles stale/duplicate workflow entries for a share application into CANCELLED
 * with an immutable revision and audit entry, without deleting historical records or inventing approvals.
 */
export async function reconcileDuplicateShareWorkflows(
  actor: NidhiPolicyActor,
  input: {
    applicationId: string;
    operationKind: 'shareSubscription' | 'shareAllotment';
    canonicalWorkflowId?: string | null;
    reason: string;
  },
) {
  const scope = {
    tenantId: actor.tenantId,
    appType: NIDHI_APP_TYPE,
    branchId: actor.branchId,
  };
  const candidates = await prisma.nidhiWorkflowRequest.findMany({
    where: {
      ...scope,
      operationKind: input.operationKind,
      stage: { in: ['DRAFT', 'SUBMITTED', 'IN_REVIEW', 'RETURNED'] },
    },
    select: {
      id: true,
      revision: true,
      stage: true,
      payloadHash: true,
      payloadJson: true,
      subjectRef: true,
    },
  });
  const duplicates = candidates.filter((w) => {
    if (input.canonicalWorkflowId && w.id === input.canonicalWorkflowId) return false;
    const appId = extractTargetApplicationId(w.payloadJson);
    return appId ? appId === input.applicationId : w.subjectRef === input.applicationId;
  });
  if (duplicates.length === 0) return 0;

  let reconciled = 0;
  for (const dup of duplicates) {
    const done = await prisma.$transaction(async (tx) => {
      const nextRevision = dup.revision + 1;
      const cas = await tx.nidhiWorkflowRequest.updateMany({
        where: {
          id: dup.id,
          ...scope,
          revision: dup.revision,
          stage: { in: ['DRAFT', 'SUBMITTED', 'IN_REVIEW', 'RETURNED'] },
        },
        data: {
          stage: 'CANCELLED',
          revision: nextRevision,
          returnReason: null,
          reviewNotes: input.reason.slice(0, 500),
          reviewedAt: new Date(),
        },
      });
      if (cas.count !== 1) return false;
      await tx.nidhiWorkflowRevision.create({
        data: {
          requestId: dup.id,
          ...scope,
          revision: nextRevision,
          eventType: 'CANCELLED',
          actorId: actor.userId,
          actorRole: actor.role,
          payloadHash: dup.payloadHash,
          snapshotJson: {
            supersededByWorkflowId: input.canonicalWorkflowId ?? null,
            applicationId: input.applicationId,
            reason: input.reason.slice(0, 300),
          },
          notes: input.reason.slice(0, 500),
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_workflow_superseded',
          entityType: 'nidhi_workflow_request',
          entityId: dup.id,
          newValue: JSON.stringify({
            applicationId: input.applicationId,
            supersededByWorkflowId: input.canonicalWorkflowId ?? null,
            previousStage: dup.stage,
            revision: nextRevision,
          }),
        },
      });
      return true;
    });
    if (done) reconciled += 1;
  }
  return reconciled;
}

function resolveWorkspaceRemediationPath(kind: string, payload: Record<string, unknown>): string {
  const base = WORKSPACE_ROUTE_BY_TARGET[kind] ?? '/nidhi/app/approvals';
  if (kind === 'openDeposit' && typeof payload.accountId === 'string') {
    return `/nidhi/app/deposits?tab=accounts&accountId=${encodeURIComponent(payload.accountId)}`;
  }
  if ((kind === 'fundFixedDeposit' || kind === 'depositAccrual' || kind === 'postRdReceipt' || kind === 'accrualCorrection') && typeof payload.accountId === 'string') {
    return `/nidhi/app/deposits?tab=accounts&accountId=${encodeURIComponent(payload.accountId)}`;
  }
  if ((kind === 'approveSettlement' || kind === 'settlementLiability' || kind === 'maturityPayout' || kind === 'unclaimedClaim') && typeof payload.settlementId === 'string') {
    return `/nidhi/app/deposits?tab=maturity&settlementId=${encodeURIComponent(payload.settlementId)}`;
  }
  if (kind === 'publishDepositProduct' && typeof payload.versionId === 'string') {
    return `/nidhi/app/deposits?tab=schemes&sub=review&versionId=${encodeURIComponent(payload.versionId)}`;
  }
  if (kind === 'approveDepositLimits') {
    return `/nidhi/app/deposits?tab=schemes&sub=policy`;
  }
  return base;
}
function buildBusinessRef(target: Record<string, unknown>): string {
  const kind = String(target.kind ?? 'workflow');
  const ref =
    target.loanCode ??
    target.memberId ??
    target.memberProfileId ??
    target.accountId ??
    target.applicationId ??
    target.settlementId ??
    target.loanId ??
    target.chequeId ??
    target.batchId ??
    target.attemptId ??
    target.businessDate ??
    target.requestKey ??
    'REQ';
  return `${kind}:${String(ref)}`.slice(0, 128);
}

/**
 * Preview compliance checks and existing workflow state without creating any approval or posting.
 */
export async function previewWorkflow(
  actor: NidhiPolicyActor,
  rawTarget: Record<string, unknown>,
  evidenceArtifactIds: string[] = [],
): Promise<{
  intent: { command: string; subjectRef: string; decisionRef: string };
  compliance: WorkflowComplianceEvaluation;
  activeRequest: {
    id: string;
    stage: string;
    revision: number;
    policyEvidenceId: string | null;
    policyReviewId: string | null;
    policyDecisionId: string | null;
    returnReason: string | null;
    reviewNotes: string | null;
    makerId: string;
    checkerId: string | null;
    expiresAt: string | null;
  } | null;
}> {
  const target = rawTarget as CustomerDecisionTarget;
  const intent = await resolveIntentForTarget(actor, target);
  const closure = ['approveSettlement', 'settlementLiability', 'maturityPayout', 'loanV2BankPayment', 'disburseLoanTranche'].includes(target.kind);
  const existing = await prisma.nidhiWorkflowRequest.findFirst({
    where: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      branchId: actor.branchId,
      operationKind: target.kind,
      subjectRef: intent.subjectRef,
      ...(closure || target.kind === 'loanV2BankReturn' || (target.kind === 'sanctionLoan' && target.v2)
        ? { payloadHash: canonicalJsonHash(target) } : {}),
      stage: { notIn: ['CANCELLED', 'EXPIRED'] },
    },
    orderBy: [{ updatedAt: 'desc' }],
    select: {
      id: true,
      stage: true,
      revision: true,
      policyEvidenceId: true,
      policyReviewId: true,
      policyDecisionId: true,
      returnReason: true,
      reviewNotes: true,
      makerId: true,
      checkerId: true,
      expiresAt: true,
      evidenceArtifactIds: true,
    },
  });

  // Review the evidence actually submitted for this exact target, even on a fresh checker session.
  const savedEvidence = existing?.evidenceArtifactIds;
  const lockedEvidence = closure && existing && ['SUBMITTED', 'IN_REVIEW', 'AUTHORIZED'].includes(existing.stage);
  const compliance = await evaluateWorkflowCompliance(actor, {
    command: intent.command,
    subjectRef: intent.subjectRef,
    targetKind: target.kind,
    targetPayload: rawTarget,
    evidenceArtifactIds: lockedEvidence && Array.isArray(savedEvidence) ? savedEvidence.map(String) : evidenceArtifactIds,
  });

  return {
    intent: {
      command: intent.command,
      subjectRef: intent.subjectRef,
      decisionRef: intent.decisionRef,
    },
    compliance,
    activeRequest: existing
      ? {
        id: existing.id, stage: existing.stage, revision: existing.revision,
        policyEvidenceId: existing.policyEvidenceId, policyReviewId: existing.policyReviewId, policyDecisionId: existing.policyDecisionId,
        returnReason: existing.returnReason, reviewNotes: existing.reviewNotes, makerId: existing.makerId, checkerId: existing.checkerId,
        expiresAt: existing.expiresAt?.toISOString() ?? null,
      }
      : null,
  };
}

/**
 * Uploads and encrypts a supporting document on the server, returning its server-derived SHA-256 and ID.
 * Ordinary users never compute or type SHA-256 hashes.
 */
export async function attachWorkflowEvidence(
  actor: NidhiPolicyActor,
  input: {
    category: NidhiEvidenceCategory;
    subjectRef: string;
    fileBase64: string;
    mimeType: string;
    requestId?: string;
    legalHold?: boolean;
  },
) {
  const category = z.enum(NIDHI_EVIDENCE_CATEGORIES).parse(input.category);
  const content = Buffer.from(input.fileBase64, 'base64');
  const prepared = await prepareEncryptedEvidence(content, input.mimeType, {
    scope: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      branchId: actor.branchId,
      category,
      subjectRef: input.subjectRef,
    },
    uploadedById: actor.userId,
  });
  const revision = `wf-${Date.now()}-${randomUUID().slice(0, 8)}`;

  const stored = await prisma.$transaction(async (tx) => {
    const row = await storeEncryptedEvidenceInTx(
      tx,
      {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        category,
        subjectRef: input.subjectRef,
        revision,
      },
      actor.userId,
      prepared,
      Boolean(input.legalHold),
    );
    const id = 'id' in row && typeof row.id === 'string'
      ? row.id
      : (
        await tx.nidhiEncryptedEvidence.findFirst({
          where: {
            tenantId: actor.tenantId,
            appType: NIDHI_APP_TYPE,
            branchId: actor.branchId,
            category,
            subjectRef: input.subjectRef,
            revision,
          },
          select: { id: true },
        })
      )?.id ?? revision;

    if (input.requestId) {
      const reqRow = await tx.nidhiWorkflowRequest.findFirst({
        where: {
          id: input.requestId,
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: actor.branchId,
        },
        select: { id: true, evidenceArtifactIds: true },
      });
      if (reqRow) {
        const currentIds = Array.isArray(reqRow.evidenceArtifactIds)
          ? reqRow.evidenceArtifactIds.map(String)
          : [];
        if (!currentIds.includes(id)) {
          await tx.nidhiWorkflowRequest.update({
            where: { id: reqRow.id },
            data: { evidenceArtifactIds: [...currentIds, id] },
          });
        }
      }
    }
    return {
      evidenceId: id,
      revision,
      checksumSha256: row.checksumSha256,
      sizeBytes: row.sizeBytes,
      mimeType: row.mimeType,
      scanStatus: 'CLEAN' as const,
    };
  });

  return stored;
}

/**
 * Submits a workflow request for independent checker review.
 * Server derives evidenceRef, evidenceHash, and policy rule outcomes from authoritative facts.
 */
export async function submitWorkflowRequest(
  actor: NidhiPolicyActor,
  input: {
    target: Record<string, unknown>;
    businessRef?: string;
    subjectLabel: string;
    memberName?: string;
    amount?: string | number | null;
    reason: string;
    evidenceArtifactIds?: string[];
    idempotencyKey?: string;
    requestId?: string;
    quoteSnapshot?: Record<string, unknown> | null;
    onboardingCaseId?: string;
  },
) {
  await prisma.$transaction((tx) => assertSandboxPolicyAuthority(tx, actor, 'make'));

  const target = input.target as CustomerDecisionTarget;
  const intent = await resolveIntentForTarget(actor, target);
  const payloadHash = canonicalJsonHash(target);
  const scope = {
    tenantId: actor.tenantId,
    appType: NIDHI_APP_TYPE,
    branchId: actor.branchId,
  };

  if (target.kind === 'admitMember') {
    const member = await prisma.nidhiMemberProfile.findFirst({
      where: { ...scope, id: target.memberId }, select: { customerId: true },
    });
    const linked = member && await prisma.nidhiOnboardingCase.findFirst({
      where: { ...scope, customerId: member.customerId, kind: 'ADMISSION' }, select: { id: true, makerId: true },
    });
    if (linked && (linked.id !== input.onboardingCaseId || linked.makerId !== actor.userId)) {
      throw new Error('NIDHI_ONBOARDING_REVIEW_REQUIRED');
    }
  }

  const targetAppId = extractTargetApplicationId(input.target);
  if (targetAppId && (target.kind === 'shareSubscription' || target.kind === 'shareAllotment')) {
    const activeCandidates = await prisma.nidhiWorkflowRequest.findMany({
      where: {
        ...scope,
        operationKind: target.kind,
        subjectRef: intent.subjectRef,
        stage: { in: ['SUBMITTED', 'IN_REVIEW', 'AUTHORIZED'] },
      },
      orderBy: [{ revision: 'desc' }, { updatedAt: 'desc' }],
    });
    const { best } = selectBestShareWorkflow(activeCandidates, targetAppId);
    const notExpired = !best?.expiresAt || best.expiresAt > new Date();
    if (best && ['SUBMITTED', 'IN_REVIEW', 'AUTHORIZED'].includes(best.stage) && (best.stage !== 'AUTHORIZED' || notExpired)) {
      return {
        id: best.id,
        stage: best.stage,
        revision: best.revision,
        policyEvidenceId: best.policyEvidenceId,
        policyDecisionId: best.policyDecisionId,
        expiresAt: best.expiresAt?.toISOString() ?? null,
        idempotentReplay: true,
      };
    }
  }

  if (input.idempotencyKey) {
    const existingByKey = await prisma.nidhiWorkflowRequest.findFirst({
      where: { ...scope, idempotencyKey: input.idempotencyKey },
    });
    if (existingByKey) {
      if (existingByKey.payloadHash !== payloadHash) {
        throw new Error('NIDHI_WORKFLOW_IDEMPOTENCY_CONFLICT');
      }
      return {
        id: existingByKey.id,
        stage: existingByKey.stage,
        revision: existingByKey.revision,
        policyEvidenceId: existingByKey.policyEvidenceId,
        policyDecisionId: existingByKey.policyDecisionId,
        idempotentReplay: true,
      };
    }
  }

  const evidenceIds = input.evidenceArtifactIds ?? [];
  const compliance = await evaluateWorkflowCompliance(actor, {
    command: intent.command,
    subjectRef: intent.subjectRef,
    targetKind: target.kind,
    targetPayload: input.target,
    evidenceArtifactIds: evidenceIds,
  });

  if (compliance.summary.hardBlocked || compliance.summary.stale > 0) {
    throw new Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
  }
  if (compliance.summary.missingEvidence > 0) {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  }
  if (!compliance.summary.overallReady) {
    throw new Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
  }

  // Derive canonical server-side evidenceHash from uploaded encrypted artifacts or canonical payload digest
  const toEvidenceRef = (raw: string) => {
    const normalized = raw.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^[^a-z0-9]+/, '');
    return (normalized || 'wf-evidence').slice(0, 128);
  };
  let evidenceRef = toEvidenceRef(`wf-${target.kind}-${intent.subjectRef}`);
  let evidenceHash = payloadHash;
  if (evidenceIds.length > 0) {
    const artifacts = await prisma.nidhiEncryptedEvidence.findMany({
      where: { ...scope, id: { in: evidenceIds } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, checksumSha256: true },
    });
    if (artifacts.length !== evidenceIds.length) {
      throw new Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
    }
    evidenceRef = toEvidenceRef(`evid-${artifacts[0].id}`);
    evidenceHash = artifacts.length === 1
      ? artifacts[0].checksumSha256
      : canonicalJsonHash(artifacts.map((a) => a.checksumSha256));
  }

  const statSubmit = await evaluateStatutoryCompliance(actor, {
    command: intent.command,
    subjectRef: intent.subjectRef,
    stage: 'SUBMIT',
    targetKind: target.kind,
    targetPayload: input.target,
    evidenceArtifactIds: evidenceIds,
  });

  // Submit policy evidence using canonical customerPolicyDecision service
  const policyProposal = await submitCustomerPolicyEvidence(actor, {
    target,
    evidenceRef,
    evidenceHash,
    reason: input.reason.trim().length >= 8 ? input.reason.trim() : `Workflow submission: ${input.subjectLabel}`.slice(0, 500),
    ruleOutcomes: compliance.summary.ruleOutcomes,
  });

  const correlationId = randomUUID();
  const businessRef = input.businessRef?.trim() || buildBusinessRef(input.target);
  const numericAmount = input.amount !== undefined && input.amount !== null && String(input.amount).trim() !== ''
    ? new Prisma.Decimal(String(input.amount))
    : null;

  const saved = await prisma.$transaction(async (tx) => {
    const existing = input.requestId
      ? await tx.nidhiWorkflowRequest.findFirst({ where: { id: input.requestId, ...scope } })
      : targetAppId
        ? (await tx.nidhiWorkflowRequest.findMany({
            where: {
              ...scope,
              operationKind: target.kind,
              subjectRef: intent.subjectRef,
              stage: { in: ['DRAFT', 'RETURNED'] },
            },
            orderBy: { updatedAt: 'desc' },
          })).find((w) => extractTargetApplicationId(w.payloadJson) === targetAppId) ?? null
        : await tx.nidhiWorkflowRequest.findFirst({
            where: {
              ...scope,
              operationKind: target.kind,
              subjectRef: intent.subjectRef,
              stage: { in: ['DRAFT', 'RETURNED'] },
            },
            orderBy: { updatedAt: 'desc' },
          });

    const nextRevision = existing ? existing.revision + 1 : 1;
    let record;
    if (existing) {
      if (!['DRAFT', 'RETURNED'].includes(existing.stage)) {
        throw new Error('NIDHI_WORKFLOW_INVALID_STAGE');
      }
      const cas = await tx.nidhiWorkflowRequest.updateMany({
        where: { id: existing.id, ...scope, revision: existing.revision, stage: { in: ['DRAFT', 'RETURNED'] } },
        data: {
          businessRef,
          subjectLabel: input.subjectLabel.slice(0, 191),
          memberName: input.memberName?.slice(0, 191) ?? existing.memberName,
          amount: numericAmount,
          stage: 'SUBMITTED',
          revision: nextRevision,
          idempotencyKey: input.idempotencyKey ?? existing.idempotencyKey,
          payloadHash,
          payloadJson: input.target as Prisma.InputJsonValue,
          checksJson: compliance.checks as unknown as Prisma.InputJsonValue,
          quoteJson: (input.quoteSnapshot ?? null) as Prisma.InputJsonValue,
          policyVersionId: compliance.policyVersionId,
          evidenceArtifactIds: evidenceIds as Prisma.InputJsonValue,
          policyEvidenceId: policyProposal.id,
          policyReviewId: null,
          policyDecisionId: null,
          checkerId: null,
          returnReason: null,
          reviewNotes: null,
          remediationPath: resolveWorkspaceRemediationPath(target.kind, input.target),
          expiresAt: new Date(policyProposal.expiresAt),
          submittedAt: new Date(),
          reviewedAt: null,
        },
      });
      if (cas.count !== 1) throw new Error('NIDHI_WORKFLOW_REVISION_CONFLICT');
      record = await tx.nidhiWorkflowRequest.findFirstOrThrow({ where: { id: existing.id, ...scope } });
    } else {
      record = await tx.nidhiWorkflowRequest.create({
        data: {
          ...scope,
          operationKind: target.kind,
          businessRef,
          subjectRef: intent.subjectRef,
          subjectLabel: input.subjectLabel.slice(0, 191),
          memberName: input.memberName?.slice(0, 191) ?? null,
          amount: numericAmount,
          stage: 'SUBMITTED',
          executionStatus: 'NOT_STARTED',
          revision: 1,
          idempotencyKey: input.idempotencyKey ?? null,
          payloadHash,
          payloadJson: input.target as Prisma.InputJsonValue,
          checksJson: compliance.checks as unknown as Prisma.InputJsonValue,
          quoteJson: (input.quoteSnapshot ?? null) as Prisma.InputJsonValue,
          policyVersionId: compliance.policyVersionId,
          evidenceArtifactIds: evidenceIds as Prisma.InputJsonValue,
          policyEvidenceId: policyProposal.id,
          makerId: actor.userId,
          remediationPath: resolveWorkspaceRemediationPath(target.kind, input.target),
          correlationId,
          expiresAt: new Date(policyProposal.expiresAt),
          submittedAt: new Date(),
        },
      });
    }

    await tx.nidhiWorkflowRevision.create({
      data: {
        requestId: record.id,
        ...scope,
        revision: record.revision,
        eventType: 'SUBMITTED',
        actorId: actor.userId,
        actorRole: actor.role,
        payloadHash,
        snapshotJson: {
          policyEvidenceId: policyProposal.id,
          evidenceHash,
          checksCount: compliance.checks.length,
        },
        notes: input.reason.slice(0, 500),
      },
    });

    await persistEvaluationSnapshotInTx(tx, {
      actor,
      evaluation: statSubmit,
      workflowRequestId: record.id,
      payloadHash,
      stage: 'SUBMIT',
      subjectRef: intent.subjectRef,
      makerId: actor.userId,
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_workflow_submitted',
        entityType: 'nidhi_workflow_request',
        entityId: record.id,
        newValue: JSON.stringify({
          operationKind: target.kind,
          businessRef,
          revision: record.revision,
          policyEvidenceId: policyProposal.id,
        }),
      },
    });

    return record;
  });

  return {
    id: saved.id,
    stage: saved.stage,
    revision: saved.revision,
    policyEvidenceId: saved.policyEvidenceId,
    policyDecisionId: saved.policyDecisionId,
    expiresAt: saved.expiresAt?.toISOString() ?? null,
    idempotentReplay: false,
  };
}

/**
 * Independent Checker review of a submitted workflow request.
 * Enforces separation of duties (checkerId !== makerId), atomic revision lock,
 * live compliance validation, and automatic ALLOW-only stage authorization on APPROVE.
 */
export async function reviewWorkflowRequest(
  actor: NidhiPolicyActor,
  input: {
    requestId: string;
    expectedRevision: number;
    action: 'APPROVE' | 'RETURN' | 'REJECT';
    notes: string;
  },
  onboardingCaseId?: string,
) {
  await prisma.$transaction((tx) => assertSandboxPolicyAuthority(tx, actor, 'check'));

  const scope = {
    tenantId: actor.tenantId,
    appType: NIDHI_APP_TYPE,
    branchId: actor.branchId,
  };
  const notes = input.notes.trim();
  if (notes.length < 8) throw new Error('NIDHI_REVIEW_NOTES_REQUIRED');

  const request = await prisma.nidhiWorkflowRequest.findFirst({
    where: { id: input.requestId, ...scope },
  });
  if (!request) throw new Error('NIDHI_WORKFLOW_NOT_FOUND');
  if (request.operationKind === 'admitMember' && request.idempotencyKey?.startsWith('onboarding-')) {
    const linked = await prisma.nidhiOnboardingCase.findFirst({
      where: { ...scope, workflowId: request.id, stage: 'MEMBERSHIP_REVIEW_REQUIRED' },
      select: { id: true },
    });
    if (!linked || linked.id !== onboardingCaseId) throw new Error('NIDHI_ONBOARDING_REVIEW_REQUIRED');
  }
  if (request.revision !== input.expectedRevision) throw new Error('NIDHI_WORKFLOW_REVISION_CONFLICT');
  if (request.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  if (!['SUBMITTED', 'IN_REVIEW'].includes(request.stage)) {
    throw new Error('NIDHI_WORKFLOW_INVALID_STAGE');
  }
  if (request.expiresAt && request.expiresAt <= new Date() && input.action === 'APPROVE') {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_STALE');
  }

  let reviewResult: { id: string; review: 'VERIFIED' | 'REJECTED' } | null = null;
  let authorizedDecision: { id: string; evaluationStatus: string; evaluatedAt: string } | null = null;
  let liveStatEval: Awaited<ReturnType<typeof evaluateStatutoryCompliance>> | null = null;
  let liveSubjectRef = request.subjectRef;

  if (input.action === 'APPROVE') {
    if (!request.policyEvidenceId) {
      throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
    }
    const evidenceIds = Array.isArray(request.evidenceArtifactIds)
      ? request.evidenceArtifactIds.map(String)
      : [];
    const targetPayload = (request.payloadJson ?? {}) as Record<string, unknown>;
    if (canonicalJsonHash(targetPayload) !== request.payloadHash) {
      throw new Error('NIDHI_STALE_APPROVAL_PAYLOAD_MODIFIED');
    }
    const liveIntent = await resolveIntentForTarget(actor, targetPayload as CustomerDecisionTarget, request.id);
    liveSubjectRef = liveIntent.subjectRef;
    const liveCompliance = await evaluateWorkflowCompliance(actor, {
      command: liveIntent.command,
      subjectRef: liveIntent.subjectRef,
      targetKind: request.operationKind,
      targetPayload,
      evidenceArtifactIds: evidenceIds,
    });
    if (!liveCompliance.summary.overallReady) {
      throw new Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
    }
    liveStatEval = await evaluateStatutoryCompliance(actor, {
      command: liveIntent.command,
      subjectRef: liveIntent.subjectRef,
      stage: 'REVIEW',
      targetKind: request.operationKind,
      targetPayload,
      evidenceArtifactIds: evidenceIds,
    });
    if (liveStatEval.overallDisposition !== 'ALLOW') {
      throw new Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
    }
    reviewResult = await verifyCustomerPolicyEvidence(
      actor,
      request.policyEvidenceId,
      'VERIFIED',
      notes,
    );
    const decision = await issueVerifiedWorkflowDecision(
      actor,
      request.policyEvidenceId,
      targetPayload,
      request.makerId,
    );
    if (decision.evaluationStatus !== 'ALLOW') {
      throw new Error('NIDHI_WORKFLOW_POLICY_DENIED');
    }
    authorizedDecision = decision;
  } else if (request.policyEvidenceId) {
    reviewResult = await verifyCustomerPolicyEvidence(
      actor,
      request.policyEvidenceId,
      'REJECTED',
      notes,
    );
  }

  const nextStage: WorkflowStage =
    input.action === 'APPROVE'
      ? 'AUTHORIZED'
      : input.action === 'RETURN'
        ? 'RETURNED'
        : 'REJECTED';
  const nextRevision = request.revision + 1;

  const updated = await prisma.$transaction(async (tx) => {
    const cas = await tx.nidhiWorkflowRequest.updateMany({
      where: {
        id: request.id,
        ...scope,
        revision: input.expectedRevision,
        stage: { in: ['SUBMITTED', 'IN_REVIEW'] },
      },
      data: {
        stage: nextStage,
        revision: nextRevision,
        checkerId: actor.userId,
        policyReviewId: reviewResult?.id ?? request.policyReviewId,
        policyDecisionId: authorizedDecision?.id ?? request.policyDecisionId,
        returnReason: input.action === 'RETURN' ? notes : null,
        reviewNotes: notes,
        reviewedAt: new Date(),
      },
    });
    if (cas.count !== 1) {
      throw new Error('NIDHI_WORKFLOW_REVISION_CONFLICT');
    }

    const row = await tx.nidhiWorkflowRequest.findFirstOrThrow({
      where: { id: request.id, ...scope },
    });

    await tx.nidhiWorkflowRevision.create({
      data: {
        requestId: row.id,
        ...scope,
        revision: row.revision,
        eventType: nextStage,
        actorId: actor.userId,
        actorRole: actor.role,
        payloadHash: row.payloadHash,
        snapshotJson: {
          action: input.action,
          policyReviewId: reviewResult?.id ?? null,
          policyDecisionId: authorizedDecision?.id ?? null,
          evaluationStatus: authorizedDecision?.evaluationStatus ?? null,
        },
        notes: notes.slice(0, 500),
      },
    });

    if (liveStatEval) {
      await persistEvaluationSnapshotInTx(tx, {
        actor,
        evaluation: liveStatEval,
        workflowRequestId: row.id,
        policyDecisionId: authorizedDecision?.id ?? null,
        payloadHash: row.payloadHash,
        stage: 'REVIEW',
        subjectRef: liveSubjectRef,
        makerId: request.makerId,
        checkerId: actor.userId,
      });
    }

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: `nidhi_workflow_${input.action.toLowerCase()}`,
        entityType: 'nidhi_workflow_request',
        entityId: row.id,
        newValue: JSON.stringify({
          revision: row.revision,
          stage: nextStage,
          policyReviewId: reviewResult?.id ?? null,
          policyDecisionId: authorizedDecision?.id ?? null,
        }),
      },
    });

    return row;
  });

  return {
    id: updated.id,
    stage: updated.stage,
    revision: updated.revision,
    policyReviewId: updated.policyReviewId,
    policyDecisionId: updated.policyDecisionId,
  };
}

async function assertDecisionValidAndAllow(
  scope: { tenantId: string; appType: string; branchId: string },
  decisionId: string,
  expectedCommand?: string,
  expectedSubjectRef?: string,
  allowConsumedFinancialEvent = false,
  expectedPolicyVersionId?: string,
) {
  const decision = await prisma.nidhiPolicyDecision.findFirst({
    where: { id: decisionId, ...scope },
    include: { financialEvent: { select: { id: true } } },
  });
  if (!decision) throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  if (decision.financialEvent && !allowConsumedFinancialEvent) throw new Error('NIDHI_WORKFLOW_INVALID_STAGE');
  const evaluation = (decision.evaluation ?? {}) as {
    status?: string;
    policyVersionId?: string | null;
    policyDigest?: string | null;
    operationalEligibility?: string | null;
    facts?: { validUntil?: string };
  };
  if (evaluation.status !== 'ALLOW') throw new Error('NIDHI_WORKFLOW_POLICY_DENIED');
  const now = new Date();
  const validUntil = evaluation.facts?.validUntil;
  if (validUntil && new Date(validUntil) <= now) {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_STALE');
  }
  if (expectedCommand && decision.command !== expectedCommand) {
    throw new Error('NIDHI_WORKFLOW_COMMAND_MISMATCH');
  }
  if (expectedSubjectRef && decision.subjectRef !== expectedSubjectRef) {
    throw new Error('NIDHI_WORKFLOW_SUBJECT_MISMATCH');
  }
  if (expectedPolicyVersionId && evaluation.policyVersionId !== expectedPolicyVersionId) {
    throw new Error('NIDHI_POLICY_VERSION_MISMATCH');
  }
  // P0-05: Prevent stale, expired, unapproved, digest-drifted, or ineligible policy decision reuse.
  if (!allowConsumedFinancialEvent) {
    if (
      evaluation.operationalEligibility &&
      ['BLOCKED', 'STALE', 'SOURCE_UNVERIFIED', 'NEEDS_PROFESSIONAL_REVIEW'].includes(
        evaluation.operationalEligibility,
      )
    ) {
      throw new Error('NIDHI_POLICY_NOT_ELIGIBLE');
    }
    const latestSnapshot = await prisma.nidhiComplianceEvaluationSnapshot.findFirst({
      where: { ...scope, policyDecisionId: decision.id },
      orderBy: [{ evaluatedAt: 'desc' }, { createdAt: 'desc' }],
      select: { overallDisposition: true },
    });
    if (latestSnapshot && latestSnapshot.overallDisposition !== 'ALLOW') {
      throw new Error('NIDHI_WORKFLOW_POLICY_DENIED');
    }
    if (evaluation.policyVersionId) {
      const [policyVersion, terminalLog] = await Promise.all([
        prisma.nidhiPolicyVersion.findUnique({
          where: {
            tenantId_appType_id: {
              tenantId: scope.tenantId,
              appType: scope.appType,
              id: evaluation.policyVersionId,
            },
          },
          include: { approval: { select: { approvedAt: true } } },
        }),
        prisma.auditLog.findFirst({
          where: {
            tenantId: scope.tenantId,
            entityType: 'nidhi_policy_version',
            entityId: evaluation.policyVersionId,
            action: { in: ['nidhi_policy_version_revoked', 'nidhi_policy_version_rejected'] },
          },
          select: { id: true },
        }),
      ]);
      if (terminalLog) throw new Error('NIDHI_POLICY_REVOKED');
      if (!policyVersion) throw new Error('NIDHI_POLICY_VERSION_NOT_FOUND');
      if (!policyVersion.approval) throw new Error('NIDHI_POLICY_NOT_APPROVED');
      if (policyVersion.appliesUntil <= now) throw new Error('NIDHI_POLICY_EXPIRED');
      if (policyVersion.appliesFrom > now) throw new Error('NIDHI_POLICY_EFFECTIVE_FUTURE');
      if (evaluation.policyDigest) {
        const currentDigest = computeCanonicalPolicyDigest(policyVersion);
        if (currentDigest !== evaluation.policyDigest.trim().toLowerCase()) {
          throw new Error('NIDHI_POLICY_DIGEST_MISMATCH');
        }
      }
    }
  }
  return decision;
}

/**
 * Legacy compatibility verification helper for already-AUTHORIZED workflows or legacy READY_TO_FINALIZE items.
 * Refuses to mark AUTHORIZED unless decision evaluation status is strictly ALLOW.
 */
export async function finalizeWorkflowDecision(
  actor: NidhiPolicyActor,
  input: { requestId: string },
) {
  const scope = {
    tenantId: actor.tenantId,
    appType: NIDHI_APP_TYPE,
    branchId: actor.branchId,
  };
  const request = await prisma.nidhiWorkflowRequest.findFirst({
    where: { id: input.requestId, ...scope },
  });
  if (!request) throw new Error('NIDHI_WORKFLOW_NOT_FOUND');

  if (request.stage === 'AUTHORIZED' && request.policyDecisionId) {
    await assertDecisionValidAndAllow(scope, request.policyDecisionId);
    return {
      requestId: request.id,
      decisionId: request.policyDecisionId,
      stage: request.stage,
      evaluationStatus: 'ALLOW',
    };
  }

  if (request.stage !== 'READY_TO_FINALIZE' || !request.policyEvidenceId) {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  }

  const decision = await recordCustomerPolicyDecision(
    actor,
    request.policyEvidenceId,
    request.payloadJson as Record<string, unknown>,
  );
  if (decision.evaluationStatus !== 'ALLOW') {
    throw new Error('NIDHI_WORKFLOW_POLICY_DENIED');
  }

  const updated = await prisma.$transaction(async (tx) => {
    const cas = await tx.nidhiWorkflowRequest.updateMany({
      where: { id: request.id, ...scope, stage: 'READY_TO_FINALIZE', revision: request.revision },
      data: {
        stage: 'AUTHORIZED',
        revision: request.revision + 1,
        policyDecisionId: decision.id,
      },
    });
    if (cas.count !== 1) throw new Error('NIDHI_WORKFLOW_REVISION_CONFLICT');
    const row = await tx.nidhiWorkflowRequest.findFirstOrThrow({ where: { id: request.id, ...scope } });
    await tx.nidhiWorkflowRevision.create({
      data: {
        requestId: row.id,
        ...scope,
        revision: row.revision,
        eventType: 'AUTHORIZED',
        actorId: actor.userId,
        actorRole: actor.role,
        payloadHash: row.payloadHash,
        snapshotJson: {
          policyDecisionId: decision.id,
          evaluationStatus: decision.evaluationStatus,
        },
      },
    });
    return row;
  });

  return {
    requestId: updated.id,
    decisionId: decision.id,
    stage: updated.stage,
    evaluationStatus: decision.evaluationStatus,
  };
}

/**
 * Resolves a valid `policyDecisionId` either from an explicit verified ID or from an AUTHORIZED NidhiWorkflowRequest.
 */
export async function resolveOrFinalizeDecisionId(
  actor: NidhiPolicyActor,
  input: {
    policyDecisionId?: string;
    workflowRequestId?: string;
  },
): Promise<string> {
  return resolveDecisionIdForOperation(actor, {
    decisionId: input.policyDecisionId,
    workflowRequestId: input.workflowRequestId,
  });
}

/**
 * Resolves a server-verified SHA-256 evidence hash from an uploaded encrypted evidence artifact,
 * an explicit API-supplied hash, or a canonical server payload digest.
 */
export async function resolveServerEvidenceHash(
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'branchId'>,
  input: {
    evidenceHash?: string | null;
    evidenceArtifactId?: string | null;
    fallbackPayload: unknown;
  },
): Promise<string> {
  if (input.evidenceArtifactId?.trim()) {
    const artifact = await prisma.nidhiEncryptedEvidence.findFirst({
      where: {
        id: input.evidenceArtifactId.trim(),
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
      },
      select: { checksumSha256: true },
    });
    if (!artifact) throw new Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
    return artifact.checksumSha256;
  }
  if (input.evidenceHash?.trim() && /^[a-f0-9]{64}$/i.test(input.evidenceHash.trim())) {
    return input.evidenceHash.trim().toLowerCase();
  }
  return canonicalJsonHash(input.fallbackPayload);
}

const OPERATION_TITLE_KEY_MAP: Record<string, string> = {
  admitMember: 'wp28OpAdmitMember',
  verifyNominees: 'wp28OpVerifyNominees',
  exitMembership: 'wp28OpExitMembership',
  approveShareTerms: 'wp28OpApproveShareTerms',
  shareSubscription: 'wp28OpShareSubscription',
  shareAllotment: 'wp28OpShareAllotment',
  transferShares: 'wp28OpTransferShares',
  declareDividend: 'wp28OpDeclareDividend',
  approveDepositLimits: 'wp28OpApproveDepositLimits',
  publishDepositProduct: 'wp28OpPublishDepositProduct',
  openDeposit: 'wp28OpOpenDeposit',
  fundFixedDeposit: 'wp28OpFundFixedDeposit',
  postRdReceipt: 'wp28OpPostRdReceipt',
  accrualCorrection: 'wp28OpAccrualCorrection',
  approveSettlement: 'wp28OpApproveSettlement',
  settlementLiability: 'wp28OpSettlementLiability',
  maturityPayout: 'wp28OpMaturityPayout',
  unclaimedClaim: 'wp28OpUnclaimedClaim',
  sanctionLoan: 'wp28OpSanctionLoan',
  fundLoanApproval: 'wp28OpFundLoanApproval',
  fundLoanLedger: 'wp28OpFundLoanLedger',
  disburseLoanTranche: 'wp28OpDisburseLoanTranche',
  settleLoan: 'wp28OpSettleLoan',
  collectionLoanRepayment: 'wp28OpCollectionLoanRepayment',
  loanV2BankPayment: 'wp28OpCollectionLoanRepayment',
  loanV2BankReturn: 'wp28OpReverseEvent',
  reverseEvent: 'wp28OpReverseEvent',
  chequeClear: 'wp28OpChequeClear',
  dayClose: 'wp28OpDayClose',
  dayReopen: 'wp28OpDayReopen',
  approvePayoutBatch: 'wp28OpApprovePayoutBatch',
  confirmPayoutAttempt: 'wp28OpConfirmPayoutAttempt',
  recordPayoutOutcome: 'wp28OpRecordPayoutOutcome',
  bankSplitSettle: 'wp28OpBankSplitSettle',
};

/**
 * Resolves an unconsumed, unexpired ALLOW policy decision ID strictly bound to the
 * exact workflow request, operationKind, subjectRef, and (when supplied) canonical payload fields.
 * Fails closed on missing, stale, rejected, consumed, mismatched, or ambiguous workflow matches.
 */
export async function resolveDecisionIdForOperation(
  actor: NidhiPolicyActor,
  input: {
    decisionId?: string | null;
    workflowRequestId?: string | null;
    operationKind?: string;
    subjectRef?: string;
    expectedTarget?: Record<string, unknown>;
  },
): Promise<string> {
  const scope = {
    tenantId: actor.tenantId,
    appType: NIDHI_APP_TYPE,
    branchId: actor.branchId,
  };
  const now = new Date();

  const matchesExpectedTarget = (storedPayload: unknown) => {
    if (!input.expectedTarget) return true;
    if (!storedPayload || typeof storedPayload !== 'object') return false;
    const stored = storedPayload as Record<string, unknown>;
    for (const [k, v] of Object.entries(input.expectedTarget)) {
      if (v === undefined || v === null) continue;
      if (String(stored[k] ?? '') !== String(v)) return false;
    }
    return true;
  };

  if (input.workflowRequestId?.trim()) {
    const wf = await prisma.nidhiWorkflowRequest.findFirst({
      where: { id: input.workflowRequestId.trim(), ...scope },
    });
    if (!wf) throw new Error('NIDHI_WORKFLOW_NOT_FOUND');
    const isFinancialReplay = wf.stage === 'EXECUTED' && Boolean(wf.financialEventId);
    if ((wf.stage !== 'AUTHORIZED' && !isFinancialReplay) || !wf.policyDecisionId) {
      throw new Error('NIDHI_WORKFLOW_INVALID_STAGE');
    }
    if (!isFinancialReplay && wf.expiresAt && wf.expiresAt <= now) {
      throw new Error('NIDHI_CUSTOMER_EVIDENCE_STALE');
    }
    if (input.operationKind && wf.operationKind !== input.operationKind) {
      throw new Error('NIDHI_WORKFLOW_COMMAND_MISMATCH');
    }
    if (input.subjectRef && wf.subjectRef !== input.subjectRef) {
      throw new Error('NIDHI_WORKFLOW_SUBJECT_MISMATCH');
    }
    if (!matchesExpectedTarget(wf.payloadJson)) {
      throw new Error('NIDHI_WORKFLOW_PAYLOAD_MISMATCH');
    }
    await assertDecisionValidAndAllow(scope, wf.policyDecisionId, undefined, undefined, isFinancialReplay);
    return wf.policyDecisionId;
  }

  if (input.decisionId?.trim()) {
    const rawId = input.decisionId.trim();
    const linked = await prisma.nidhiWorkflowRequest.findFirst({
      where: { ...scope, policyDecisionId: rawId },
      select: { id: true, stage: true, financialEventId: true, operationKind: true, subjectRef: true, expiresAt: true, payloadJson: true },
    });
    const isFinancialReplay = Boolean(linked && linked.stage === 'EXECUTED' && linked.financialEventId);
    if (linked) {
      if (linked.stage !== 'AUTHORIZED' && !isFinancialReplay) throw new Error('NIDHI_WORKFLOW_INVALID_STAGE');
      if (!isFinancialReplay && linked.expiresAt && linked.expiresAt <= now) throw new Error('NIDHI_CUSTOMER_EVIDENCE_STALE');
      if (input.operationKind && linked.operationKind !== input.operationKind) throw new Error('NIDHI_WORKFLOW_COMMAND_MISMATCH');
      if (input.subjectRef && linked.subjectRef !== input.subjectRef) throw new Error('NIDHI_WORKFLOW_SUBJECT_MISMATCH');
      if (!matchesExpectedTarget(linked.payloadJson)) throw new Error('NIDHI_WORKFLOW_PAYLOAD_MISMATCH');
    }
    await assertDecisionValidAndAllow(scope, rawId, undefined, input.subjectRef, isFinancialReplay);
    return rawId;
  }

  const hasExpectedTarget = Boolean(
    input.expectedTarget &&
      Object.values(input.expectedTarget).some((v) => v !== undefined && v !== null),
  );
  if (input.operationKind && (input.subjectRef || hasExpectedTarget)) {
    const candidates = await prisma.nidhiWorkflowRequest.findMany({
      where: {
        ...scope,
        operationKind: input.operationKind,
        ...(input.subjectRef ? { subjectRef: input.subjectRef } : {}),
        stage: 'AUTHORIZED',
        policyDecisionId: { not: null },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, policyDecisionId: true, payloadJson: true },
    });
    const exactMatches: string[] = [];
    for (const candidate of candidates) {
      if (!candidate.policyDecisionId || !matchesExpectedTarget(candidate.payloadJson)) continue;
      try {
        await assertDecisionValidAndAllow(scope, candidate.policyDecisionId);
        exactMatches.push(candidate.policyDecisionId);
      } catch {
        // Ignore stale or consumed candidate
      }
    }
    if (exactMatches.length > 1) {
      throw new Error('NIDHI_WORKFLOW_AMBIGUOUS');
    }
    if (exactMatches.length === 1) {
      return exactMatches[0];
    }
  }
  throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
}

// Recover the maker's key only after resolving a unique scoped authorization.
// Explicit keys remain supported for existing clients and idempotent replays.
export async function approvedRequestKey(actor: NidhiPolicyActor, decisionId: string, supplied?: string) {
  if (supplied) return supplied;
  return (await approvedRequestDetails(actor, decisionId)).requestKey;
}

export async function approvedRequestDetails(actor: NidhiPolicyActor, decisionId: string) {
  const request = await prisma.nidhiWorkflowRequest.findFirst({
    where: {
      tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId,
      policyDecisionId: decisionId, stage: 'AUTHORIZED',
    },
    select: { payloadJson: true },
  });
  const payload = request?.payloadJson;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      typeof payload.requestKey !== 'string' || !payload.requestKey) {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  }
  return {
    requestKey: payload.requestKey,
    evidenceHash: typeof payload.evidenceHash === 'string' ? payload.evidenceHash : undefined,
  };
}

export async function markWorkflowExecuted(
  actor: NidhiPolicyActor,
  input: {
    requestId?: string | null;
    policyDecisionId?: string | null;
    operationKind?: string | null;
    subjectRef?: string | null;
    expectedTarget?: Record<string, unknown> | null;
    financialEventId?: string | null;
    executionStatus?: WorkflowExecutionStatus;
  },
) {
  const scope = {
    tenantId: actor.tenantId,
    appType: NIDHI_APP_TYPE,
    branchId: actor.branchId,
  };
  const matchesTarget = (storedPayload: unknown) => {
    if (!input.expectedTarget) return true;
    if (!storedPayload || typeof storedPayload !== 'object') return false;
    const stored = storedPayload as Record<string, unknown>;
    for (const [k, v] of Object.entries(input.expectedTarget)) {
      if (v === undefined || v === null) continue;
      if (String(stored[k] ?? '') !== String(v)) return false;
    }
    return true;
  };
  let request = input.requestId?.trim()
    ? await prisma.nidhiWorkflowRequest.findFirst({ where: { id: input.requestId.trim(), ...scope } })
    : input.policyDecisionId?.trim()
      ? await prisma.nidhiWorkflowRequest.findFirst({ where: { policyDecisionId: input.policyDecisionId.trim(), ...scope } })
      : input.operationKind && input.subjectRef
        ? (await prisma.nidhiWorkflowRequest.findMany({
            where: {
              ...scope,
              operationKind: input.operationKind,
              subjectRef: input.subjectRef,
              stage: 'AUTHORIZED',
            },
            orderBy: { updatedAt: 'desc' },
          })).find((row) => matchesTarget(row.payloadJson)) ?? null
        : null;
  if (request && !matchesTarget(request.payloadJson)) {
    request = null;
  }
  if (!request) return null;
  if (request.stage === 'EXECUTED') return request;

  return prisma.$transaction(async (tx) => {
    const nextRevision = request.revision + 1;
    const cas = await tx.nidhiWorkflowRequest.updateMany({
      where: { id: request.id, ...scope, stage: { in: ['AUTHORIZED', 'EXECUTED'] } },
      data: {
        stage: 'EXECUTED',
        revision: nextRevision,
        executionStatus: input.executionStatus ?? 'POSTED',
        financialEventId: input.financialEventId ?? request.financialEventId,
        executedAt: new Date(),
      },
    });
    if (cas.count !== 1) return null;
    const updated = await tx.nidhiWorkflowRequest.findFirstOrThrow({ where: { id: request.id, ...scope } });
    try {
      const targetPayload = (updated.payloadJson ?? {}) as Record<string, unknown>;
      const execIntent = await resolveIntentForTarget(actor, targetPayload as CustomerDecisionTarget);
      const execIds = Array.isArray(updated.evidenceArtifactIds) ? updated.evidenceArtifactIds.map(String) : [];
      const execStat = await evaluateStatutoryComplianceInTx(tx, actor, {
        command: execIntent.command,
        subjectRef: execIntent.subjectRef,
        stage: 'EXECUTE',
        targetKind: updated.operationKind,
        targetPayload,
        evidenceArtifactIds: execIds,
      });
      await persistEvaluationSnapshotInTx(tx, {
        actor,
        evaluation: execStat,
        workflowRequestId: updated.id,
        policyDecisionId: updated.policyDecisionId,
        financialEventId: updated.financialEventId,
        payloadHash: updated.payloadHash,
        stage: 'EXECUTE',
        subjectRef: execIntent.subjectRef,
        makerId: updated.makerId,
        checkerId: updated.checkerId ?? actor.userId,
      });
    } catch {
      // Non-target workflow mutations still transition cleanly
    }
    await tx.nidhiWorkflowRevision.create({
      data: {
        requestId: updated.id,
        ...scope,
        revision: updated.revision,
        eventType: 'EXECUTED',
        actorId: actor.userId,
        actorRole: actor.role,
        payloadHash: updated.payloadHash,
        snapshotJson: {
          financialEventId: updated.financialEventId,
          executionStatus: updated.executionStatus,
        },
      },
    });
    return updated;
  });
}

/**
 * Unified Approvals & Exceptions Inbox projection across NidhiWorkflowRequest and ApprovalRequest.
 */
export async function getUnifiedApprovalsInbox(
  actor: NidhiPolicyActor,
  filters: {
    tab?: string;
    search?: string;
    reviewer: 'maker' | 'checker' | null;
    labels?: Record<string, unknown>;
    operationKind?: string;
    page?: number;
    pageSize?: number;
  },
) {
  const scope = {
    tenantId: actor.tenantId,
    appType: NIDHI_APP_TYPE,
    branchId: actor.branchId,
  };
  const requestedPage = Number.isSafeInteger(filters.page) ? Math.max(1, filters.page ?? 1) : 1;
  const pageSize = Math.min(50, Math.max(1, Math.floor(filters.pageSize ?? 20)));
  const q = filters.search?.trim().toLowerCase() ?? '';

  const [workflows, approvals, caseTasks] = await Promise.all([
    !filters.reviewer ? [] : prisma.nidhiWorkflowRequest.findMany({
      where: { ...scope, ...(filters.reviewer === 'maker' ? {
        OR: [{ makerId: actor.userId }, { assignedToId: actor.userId }],
      } : {}) },
      select: {
        id: true, operationKind: true, subjectRef: true, payloadJson: true, businessRef: true, subjectLabel: true, memberName: true,
        amount: true, currency: true, stage: true, executionStatus: true, revision: true,
        makerId: true, checkerId: true, assignedToId: true, returnReason: true, reviewNotes: true,
        remediationPath: true, expiresAt: true, createdAt: true, updatedAt: true,
        onboardingCase: { select: { id: true } },
      },
    }),
    !filters.reviewer ? [] : prisma.approvalRequest.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        requestedBy: { branchId: scope.branchId },
        ...(filters.reviewer === 'maker' ? {
          OR: [{ requestedById: actor.userId }, { nidhiAssigneeId: actor.userId, status: 'pending' }],
        } : {}),
      },
      orderBy: [{ createdAt: 'desc' }],
      include: {
        requestedBy: { select: { id: true, name: true, username: true } },
        reviewedBy: { select: { id: true, name: true, username: true } },
      },
    }),
    filters.reviewer === 'checker' ? prisma.nidhiOnboardingCase.findMany({
      where: { ...scope, makerId: { not: actor.userId },
        stage: { in: ['DUPLICATE_REVIEW_REQUIRED', 'KYC_REVIEW_REQUIRED', 'KYC_COMPLETE'] } },
      select: { id: true, caseRef: true, personName: true, makerId: true, revisionNo: true, stage: true, createdAt: true, updatedAt: true },
    }) : [],
  ]);

  const userIds = Array.from(
    new Set(
      [...workflows.flatMap((w) => [w.makerId, w.checkerId, w.assignedToId].filter((id): id is string => Boolean(id))), ...caseTasks.map((row) => row.makerId)],
    ),
  );
  const loanEntityIds = Array.from(
    new Set(approvals.filter((a) => a.entityType === 'loan').map((a) => a.entityId)),
  );
  const shareAppIds = Array.from(
    new Set(
      workflows
        .filter((w) => w.operationKind === 'shareSubscription' || w.operationKind === 'shareAllotment')
        .map((w) => extractTargetApplicationId(w.payloadJson))
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const [users, loans, shareApps] = await Promise.all([
    userIds.length
      ? prisma.user.findMany({
          where: { id: { in: userIds }, tenantId: actor.tenantId },
          select: { id: true, name: true, username: true },
        })
      : Promise.resolve([]),
    loanEntityIds.length
      ? prisma.loan.findMany({
          where: { id: { in: loanEntityIds }, ...scope },
          select: { id: true, loanCode: true, customer: { select: { name: true } } },
        })
      : Promise.resolve([]),
    shareAppIds.length
      ? prisma.nidhiShareApplication.findMany({
          where: { ...scope, id: { in: shareAppIds } },
          select: { id: true, subscriptionEventId: true, allotment: { select: { id: true } } },
        })
      : Promise.resolve([]),
  ]);
  const userNameById = new Map(users.map((u) => [u.id, u.name || u.username]));
  const loanById = new Map(loans.map((l) => [l.id, l]));
  const shareAppById = new Map(shareApps.map((a) => [a.id, a]));
  const supersededShareWfIds = new Set<string>();
  const shareGroups = new Map<string, typeof workflows>();
  for (const wf of workflows) {
    if (wf.operationKind !== 'shareSubscription' && wf.operationKind !== 'shareAllotment') continue;
    const appId = extractTargetApplicationId(wf.payloadJson) ?? wf.subjectRef;
    const key = `${wf.operationKind}:${appId}`;
    const list = shareGroups.get(key) ?? [];
    list.push(wf);
    shareGroups.set(key, list);
  }
  for (const [key, group] of shareGroups.entries()) {
    const [, appId] = key.split(':');
    const appState = shareAppById.get(appId);
    const { best, duplicatePending } = selectBestShareWorkflow(group, appId);
    for (const dup of duplicatePending) {
      if (best && ['EXECUTED', 'AUTHORIZED'].includes(best.stage)) {
        supersededShareWfIds.add(dup.id);
      }
    }
    if (appState) {
      const isSub = key.startsWith('shareSubscription:');
      const isAllot = key.startsWith('shareAllotment:');
      const phaseCompleted = (isSub && Boolean(appState.subscriptionEventId)) || (isAllot && Boolean(appState.allotment));
      if (phaseCompleted) {
        for (const wf of group) {
          if (['DRAFT', 'SUBMITTED', 'IN_REVIEW'].includes(wf.stage)) {
            supersededShareWfIds.add(wf.id);
          }
        }
      }
    }
  }

  type InboxRow = {
    source: 'WORKFLOW' | 'APPROVAL_REQUEST' | 'ONBOARDING';
    onboardingCaseId?: string;
    applicationId?: string;
    id: string;
    operationKind: string;
    operationTitleKey: string;
    businessRef: string;
    subjectLabel: string;
    memberName: string | null;
    amount: string | null;
    currency: string;
    stage: string;
    executionStatus: string;
    revision: number;
    makerId: string;
    makerName: string | null;
    makerUnknown: boolean;
    checkerId: string | null;
    checkerName: string | null;
    checkerUnknown: boolean;
    assignedToName: string | null;
    canReview: boolean;
    canFinalize: boolean;
    canExecute: boolean;
    returnReason: string | null;
    reviewNotes: string | null;
    remediationPath: string;
    expiresAt: string | null;
    createdAt: string;
    updatedAt: string;
  };

  const rows: InboxRow[] = [
    ...workflows.map((w) => {
      const resolvedMaker = userNameById.get(w.makerId) ?? null;
      const resolvedChecker = w.checkerId ? (userNameById.get(w.checkerId) ?? null) : null;
      const isSuperseded = supersededShareWfIds.has(w.id);
      const effectiveStage = isSuperseded ? 'CANCELLED' : w.stage;
      const appId = extractTargetApplicationId(w.payloadJson);
      return {
        source: 'WORKFLOW' as const,
        onboardingCaseId: w.onboardingCase?.id,
        applicationId: appId ?? undefined,
        id: w.id,
        operationKind: w.operationKind,
        operationTitleKey: OPERATION_TITLE_KEY_MAP[w.operationKind] ?? 'wp28OpGeneric',
        businessRef: w.businessRef,
        subjectLabel: w.subjectLabel,
        memberName: w.memberName,
        amount: w.amount ? w.amount.toString() : null,
        currency: w.currency,
        stage: effectiveStage,
        executionStatus: w.executionStatus,
        revision: w.revision,
        makerId: w.makerId,
        makerName: resolvedMaker,
        makerUnknown: !resolvedMaker,
        checkerId: w.checkerId,
        checkerName: resolvedChecker,
        checkerUnknown: Boolean(w.checkerId && !resolvedChecker),
        assignedToName: w.assignedToId ? (userNameById.get(w.assignedToId) ?? null) : null,
        canReview: !isSuperseded && filters.reviewer === 'checker' && ['SUBMITTED', 'IN_REVIEW'].includes(w.stage) && w.makerId !== actor.userId && !w.onboardingCase,
        canFinalize: false,
        canExecute: !isSuperseded && filters.reviewer === 'checker' && w.stage === 'AUTHORIZED' && !w.onboardingCase,
        returnReason: w.returnReason,
        reviewNotes: w.reviewNotes,
        remediationPath: w.remediationPath ?? WORKSPACE_ROUTE_BY_TARGET[w.operationKind] ?? '/nidhi/app/approvals',
        expiresAt: w.expiresAt?.toISOString() ?? null,
        createdAt: w.createdAt.toISOString(),
        updatedAt: w.updatedAt.toISOString(),
      };
    }),
    ...caseTasks.map((task) => ({
      source: 'ONBOARDING' as const, id: task.id, onboardingCaseId: task.id,
      operationKind: 'membershipOnboarding', operationTitleKey: 'wp28OpAdmitMember',
      businessRef: task.caseRef, subjectLabel: task.personName, memberName: null, amount: null, currency: 'INR',
      stage: 'SUBMITTED', executionStatus: 'NOT_STARTED', revision: task.revisionNo,
      makerId: task.makerId, makerName: userNameById.get(task.makerId) ?? null,
      makerUnknown: !userNameById.has(task.makerId), checkerId: null, checkerName: null, checkerUnknown: false,
      assignedToName: null, canReview: false, canFinalize: false, canExecute: false,
      returnReason: null, reviewNotes: null, remediationPath: WORKSPACE_ROUTE_BY_TARGET.admitMember,
      expiresAt: null, createdAt: task.createdAt.toISOString(), updatedAt: task.updatedAt.toISOString(),
    })),
    ...approvals.map((a) => {
      const loan = a.entityType === 'loan' ? loanById.get(a.entityId) : null;
      const readableRef = loan?.loanCode ?? a.entityId;
      return {
        source: 'APPROVAL_REQUEST' as const,
        id: a.id,
        operationKind: a.requestType,
        operationTitleKey: OPERATION_TITLE_KEY_MAP[a.requestType] ?? 'wp28OpGeneric',
        businessRef: readableRef,
        subjectLabel: a.reason ? `${readableRef} — ${a.reason.slice(0, 80)}` : readableRef,
        memberName: loan?.customer.name ?? null,
        amount: null,
        currency: 'INR',
        stage: a.status.toUpperCase(),
        executionStatus: a.status === 'approved' ? 'POSTED' : 'NOT_STARTED',
        revision: 1,
        makerId: a.requestedById,
        makerName: a.requestedBy.name || a.requestedBy.username,
        makerUnknown: false,
        checkerId: a.reviewedById,
        checkerName: a.reviewedBy ? (a.reviewedBy.name || a.reviewedBy.username) : null,
        checkerUnknown: false,
        assignedToName: a.nidhiAssigneeId ? (userNameById.get(a.nidhiAssigneeId) ?? null) : null,
        canReview: filters.reviewer === 'checker' && a.status === 'pending' && a.requestedById !== actor.userId && a.nidhiAssigneeId !== actor.userId,
        canFinalize: false,
        canExecute: false,
        returnReason: a.reason,
        reviewNotes: a.reviewNotes,
        remediationPath: '/nidhi/app/approvals',
        expiresAt: null,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.createdAt.toISOString(),
      };
    }),
  ];

  rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const isReturned = (r: InboxRow) => r.stage === 'RETURNED' && r.makerId === actor.userId;
  const isException = (r: InboxRow) => r.operationKind.toLowerCase().includes('exception') ||
    ['EXPIRED', 'FAILED', 'STALE', 'QUARANTINED'].includes(r.stage) || r.executionStatus === 'FAILED';
  const matching = rows.filter((r) => {
    if (filters.operationKind && r.operationKind !== filters.operationKind) return false;
    if (!q) return true;
    return (
      r.businessRef.toLowerCase().includes(q) ||
      r.subjectLabel.toLowerCase().includes(q) ||
      (r.memberName?.toLowerCase().includes(q) ?? false) ||
      (r.makerName?.toLowerCase().includes(q) ?? false) ||
      String(filters.labels?.[r.operationTitleKey] ?? r.operationKind).toLowerCase().includes(q)
    );
  });

  const filtered = matching.filter((r) => {
    switch (filters.tab) {
      case 'MY_TASKS': return isReturned(r) || (r.stage === 'DRAFT' && r.makerId === actor.userId) || r.canExecute;
      case 'AWAITING_REVIEW': return r.canReview;
      case 'RETURNED': return isReturned(r);
      case 'AUTHORIZED': return r.canExecute;
      case 'COMPLETED': return ['EXECUTED', 'APPROVED', 'REJECTED', 'CANCELLED'].includes(r.stage);
      case 'EXCEPTIONS': return isException(r);
      default: return true;
    }
  });
  const total = filtered.length;
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
  const start = (page - 1) * pageSize;
  return {
    total,
    page,
    pageSize,
    items: filtered.slice(start, start + pageSize),
    previousPage: page > 1 ? page - 1 : null,
    nextPage: start + pageSize < total ? page + 1 : null,
    counts: {
      all: matching.length,
      awaitingReview: matching.filter((r) => r.canReview).length,
      returned: matching.filter(isReturned).length,
      authorized: matching.filter((r) => r.canExecute).length,
      completed: matching.filter((r) => ['EXECUTED', 'APPROVED', 'REJECTED', 'CANCELLED'].includes(r.stage)).length,
      exceptions: matching.filter(isException).length,
    },
  };
}

export async function getWorkflowRequestDetail(actor: NidhiPolicyActor, requestId: string) {
  const scope = {
    tenantId: actor.tenantId,
    appType: NIDHI_APP_TYPE,
    branchId: actor.branchId,
  };
  const request = await prisma.nidhiWorkflowRequest.findFirst({
    where: { id: requestId, ...scope },
    include: {
      revisions: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!request) return null;

  const evidenceIds = Array.isArray(request.evidenceArtifactIds)
    ? request.evidenceArtifactIds.map(String)
    : [];
  const actorIds = Array.from(
    new Set([
      request.makerId,
      ...(request.checkerId ? [request.checkerId] : []),
      ...request.revisions.map((r) => r.actorId),
    ]),
  );
  const [artifacts, actors] = await Promise.all([
    evidenceIds.length
      ? prisma.nidhiEncryptedEvidence.findMany({
        where: { ...scope, id: { in: evidenceIds } },
        select: {
          id: true,
          category: true,
          subjectRef: true,
          revision: true,
          mimeType: true,
          sizeBytes: true,
          checksumSha256: true,
          legalHold: true,
          createdAt: true,
        },
      })
      : Promise.resolve([]),
    actorIds.length
      ? prisma.user.findMany({
        where: { id: { in: actorIds }, tenantId: actor.tenantId },
        select: { id: true, name: true, username: true },
      })
      : Promise.resolve([]),
  ]);
  const actorNameMap = new Map(actors.map((u) => [u.id, u.name || u.username]));

  return {
    ...request,
    operationTitleKey: OPERATION_TITLE_KEY_MAP[request.operationKind] ?? 'wp28OpGeneric',
    makerName: actorNameMap.get(request.makerId) ?? null,
    makerUnknown: !actorNameMap.has(request.makerId),
    checkerName: request.checkerId ? (actorNameMap.get(request.checkerId) ?? null) : null,
    checkerUnknown: Boolean(request.checkerId && !actorNameMap.has(request.checkerId)),
    amount: request.amount?.toString() ?? null,
    expiresAt: request.expiresAt?.toISOString() ?? null,
    submittedAt: request.submittedAt?.toISOString() ?? null,
    reviewedAt: request.reviewedAt?.toISOString() ?? null,
    executedAt: request.executedAt?.toISOString() ?? null,
    createdAt: request.createdAt.toISOString(),
    updatedAt: request.updatedAt.toISOString(),
    revisions: request.revisions.map((r) => ({
      ...r,
      actorName: actorNameMap.get(r.actorId) ?? null,
      actorUnknown: !actorNameMap.has(r.actorId),
      createdAt: r.createdAt.toISOString(),
    })),
    artifacts: artifacts.map((a) => ({
      ...a,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}
