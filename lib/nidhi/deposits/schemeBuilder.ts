import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { enforceCompanyPolicy } from '../companyProductPolicy';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import prisma from '@/lib/db';
import { nidhiEvidenceHash, nidhiReference } from '../approvalIntent';
import { recordSandboxPolicyDecision, type NidhiPolicyActor } from '../policyStore';
import { validateCompanyPolicyAgainstStatutoryBounds } from '../regulatory/bundleService';
import {
  evaluateStatutoryComplianceInTx,
  mapClauseStatusToWorkflowStatus,
  persistEvaluationSnapshotInTx,
} from '../regulatory/evaluator';
import { depositCalendarDay } from './calculation';
import { syncEffectivePolicyRevisionToLimitsInTx } from './policyRevisions';
import { currentNidhiDepositLimits, depositProductIntent, isDepositProductVersionRetiredInTx } from './products';
import { requireV2DepositPublicationEvidence } from './v2Publication';
import { DepositDecimal, depositKind, depositTerms, validateDepositTerms } from './terms';

type Actor = NidhiPolicyActor;

const PLACEHOLDER_REFS = new Set(['cls-1', 'tax-1', 'disc-1', 'cal-1']);

export function inclusiveThroughToExclusiveEnd(throughDateIso: string): string {
  const d = depositCalendarDay(throughDateIso);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function exclusiveEndToInclusiveThrough(effectiveToIso: string): string {
  const d = depositCalendarDay(effectiveToIso);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export const schemeBuilderDraftSchema = z.object({
  versionId: nidhiReference.optional(),
  code: nidhiReference,
  name: z.string().trim().min(2).max(191),
  description: z.string().trim().max(500).optional(),
  kind: depositKind,
  versionCode: nidhiReference,
  effectiveFrom: z.iso.date(),
  effectiveThrough: z.iso.date(),
  policyRevisionId: nidhiReference.optional(),
  supersedesVersionId: nidhiReference.optional(),
  terms: depositTerms,
  evidenceHash: nidhiEvidenceHash.optional(),
  strictEvidenceRefs: z.boolean().optional(),
}).strict().refine((v) => v.effectiveFrom <= v.effectiveThrough, {
  message: 'NIDHI_DEPOSIT_EFFECTIVE_WINDOW_INVALID',
});

function assertBuilderEvidenceRefs(terms: z.infer<typeof depositTerms>, strict?: boolean) {
  if (!strict) return;
  if (
    PLACEHOLDER_REFS.has(terms.closurePolicyRef) ||
    PLACEHOLDER_REFS.has(terms.taxPolicyRef) ||
    PLACEHOLDER_REFS.has(terms.disclosureVersionRef)
  ) {
    throw new Error('NIDHI_DEPOSIT_PLACEHOLDER_REF_FORBIDDEN');
  }
}

export function saveDepositSchemeDraft(
  actor: Actor,
  rawInput: z.input<typeof schemeBuilderDraftSchema>,
) {
  const parsed = schemeBuilderDraftSchema.parse(rawInput);
  const { tenantId, appType, branchId, userId: makerId } = actor;
  const from = depositCalendarDay(parsed.effectiveFrom);
  const effectiveToIso = inclusiveThroughToExclusiveEnd(parsed.effectiveThrough);
  const to = depositCalendarDay(effectiveToIso);
  assertBuilderEvidenceRefs(parsed.terms, parsed.strictEvidenceRefs);

  const evidenceHash = parsed.evidenceHash ?? createHash('sha256').update(JSON.stringify({
    tenantId,
    branchId,
    code: parsed.code,
    kind: parsed.kind,
    versionCode: parsed.versionCode,
    effectiveFrom: parsed.effectiveFrom,
    effectiveTo: effectiveToIso,
    terms: parsed.terms,
  })).digest('hex');

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await syncEffectivePolicyRevisionToLimitsInTx(tx, actor, parsed.effectiveFrom);

    let targetLimits: {
      id: string;
      minimumFdMonths: number;
      minimumRdMonths: number;
      maximumMonths: number;
      maximumRate: Prisma.Decimal;
    } | null = null;
    let resolvedPolicyRevisionId: string | null = parsed.policyRevisionId ?? null;

    if (parsed.policyRevisionId) {
      const rev = await tx.nidhiDepositPolicyRevision.findFirstOrThrow({
        where: { id: parsed.policyRevisionId, tenantId, appType, status: { in: ['ACTIVE', 'SCHEDULED_FUTURE'] } },
      });
      const limitsRow = await tx.nidhiDepositLimits.findUnique({
        where: { tenantId_appType_policyVersionId: { tenantId, appType, policyVersionId: rev.policyVersionId } },
      });
      if (!limitsRow) throw new Error('NIDHI_DEPOSIT_LIMITS_REQUIRED');
      targetLimits = {
        id: limitsRow.id,
        minimumFdMonths: rev.minimumFdMonths,
        minimumRdMonths: rev.minimumRdMonths,
        maximumMonths: rev.maximumMonths,
        maximumRate: rev.maximumRate,
      };
    } else {
      const current = await currentNidhiDepositLimits(tx, actor);
      targetLimits = current;
      const matchingRev = await tx.nidhiDepositPolicyRevision.findFirst({
        where: { tenantId, appType, policyVersionId: current.policyVersionId, status: 'ACTIVE' },
        orderBy: { revisionNumber: 'desc' },
        select: { id: true },
      });
      resolvedPolicyRevisionId = matchingRev?.id ?? null;
    }

    const bounds = validateCompanyPolicyAgainstStatutoryBounds({
      minimumFdMonths: targetLimits.minimumFdMonths,
      minimumRdMonths: targetLimits.minimumRdMonths,
      maximumDepositMonths: targetLimits.maximumMonths,
    });
    if (!bounds.valid) throw new Error(bounds.code);
    validateDepositTerms(parsed.kind, parsed.terms, targetLimits, { proposalOnly: true });

    const product = await tx.nidhiDepositProduct.findUnique({
      where: { tenantId_appType_branchId_code: { tenantId, appType, branchId, code: parsed.code } },
    }) ?? await tx.nidhiDepositProduct.create({
      data: { tenantId, appType, branchId, code: parsed.code, kind: parsed.kind },
    });
    if (product.kind !== parsed.kind) throw new Error('NIDHI_DEPOSIT_KIND_CONFLICT');

    if (parsed.versionId) {
      const existing = await tx.nidhiDepositProductVersion.findFirstOrThrow({
        where: { id: parsed.versionId, tenantId, appType, branchId },
      });
      if (parsed.terms.calculation === 'DEPOSIT_V2' && (existing.makerId !== makerId || existing.productId !== product.id)) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
      if (existing.approvedAt || !['DRAFT', 'RETURNED'].includes(existing.status)) {
        throw new Error('NIDHI_DEPOSIT_VERSION_IMMUTABLE');
      }
      return tx.nidhiDepositProductVersion.update({
        where: { id: existing.id },
        data: {
          limitsId: targetLimits.id,
          policyRevisionId: resolvedPolicyRevisionId,
          versionCode: parsed.versionCode,
          name: parsed.name,
          description: parsed.description ?? null,
          status: 'DRAFT',
          returnReason: null,
          effectiveFrom: from,
          effectiveTo: to,
          terms: parsed.terms as Prisma.InputJsonValue,
          evidenceHash,
          makerId,
        },
        include: { product: true, limits: { select: { policyVersionId: true } } },
      });
    }

    const latestVersion = await tx.nidhiDepositProductVersion.findFirst({
      where: { tenantId, appType, branchId, productId: product.id },
      orderBy: { revisionNumber: 'desc' },
      select: { revisionNumber: true },
    });

    return tx.nidhiDepositProductVersion.create({
      data: {
        tenantId,
        appType,
        branchId,
        productId: product.id,
        limitsId: targetLimits.id,
        policyRevisionId: resolvedPolicyRevisionId,
        versionCode: parsed.versionCode,
        name: parsed.name,
        description: parsed.description ?? null,
        status: 'DRAFT',
        revisionNumber: (latestVersion?.revisionNumber ?? 0) + 1,
        supersedesVersionId: parsed.supersedesVersionId ?? null,
        effectiveFrom: from,
        effectiveTo: to,
        terms: parsed.terms as Prisma.InputJsonValue,
        evidenceHash,
        makerId,
      },
      include: { product: true, limits: { select: { policyVersionId: true } } },
    });
  });
}

export function cloneDepositSchemeAsDraft(
  actor: Actor,
  input: { sourceVersionId: string; versionCode: string; code?: string; name?: string; effectiveFrom: string; effectiveThrough: string },
) {
  const { tenantId, appType, branchId } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const source = await tx.nidhiDepositProductVersion.findFirstOrThrow({
      where: { id: input.sourceVersionId, tenantId, appType, branchId },
      include: { product: true, limits: { select: { policyVersionId: true } } },
    });
    const parsedTerms = depositTerms.parse(source.terms);
    const targetCode = input.code?.trim() || source.product.code;
    const product = targetCode === source.product.code
      ? source.product
      : (await tx.nidhiDepositProduct.findUnique({
          where: { tenantId_appType_branchId_code: { tenantId, appType, branchId, code: targetCode } },
        }) ?? await tx.nidhiDepositProduct.create({
          data: { tenantId, appType, branchId, code: targetCode, kind: source.product.kind },
        }));
    const latestVersion = await tx.nidhiDepositProductVersion.findFirst({
      where: { tenantId, appType, branchId, productId: product.id },
      orderBy: { revisionNumber: 'desc' },
      select: { revisionNumber: true },
    });
    const limits = await currentNidhiDepositLimits(tx, actor);
    const from = depositCalendarDay(input.effectiveFrom);
    const to = depositCalendarDay(inclusiveThroughToExclusiveEnd(input.effectiveThrough));
    return tx.nidhiDepositProductVersion.create({
      data: {
        tenantId,
        appType,
        branchId,
        productId: product.id,
        limitsId: limits.id,
        versionCode: nidhiReference.parse(input.versionCode),
        name: input.name?.trim() || source.name || targetCode,
        description: source.description,
        status: 'DRAFT',
        revisionNumber: (latestVersion?.revisionNumber ?? 0) + 1,
        supersedesVersionId: targetCode === source.product.code ? source.id : null,
        effectiveFrom: from,
        effectiveTo: to,
        terms: parsedTerms as Prisma.InputJsonValue,
        evidenceHash: source.evidenceHash,
        makerId: actor.userId,
      },
      include: { product: true, limits: { select: { policyVersionId: true } } },
    });
  });
}

export function submitDepositSchemeVersion(actor: Actor, versionId: string) {
  const id = nidhiReference.parse(versionId);
  const { tenantId, appType, branchId } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const version = await tx.nidhiDepositProductVersion.findFirstOrThrow({
      where: { id, tenantId, appType, branchId },
      include: { product: true, limits: { select: { policyVersionId: true } } },
    });
    if (version.approvedAt || !['DRAFT', 'RETURNED'].includes(version.status)) {
      throw new Error('NIDHI_DEPOSIT_VERSION_STATE');
    }
    const parsedTerms = depositTerms.parse(version.terms);
    const limits = version.policyRevisionId
      ? await tx.nidhiDepositPolicyRevision.findFirstOrThrow({
          where: { id: version.policyRevisionId, tenantId, appType, status: { in: ['ACTIVE', 'SCHEDULED_FUTURE'] } },
        })
      : await currentNidhiDepositLimits(tx, actor);

    validateDepositTerms(depositKind.parse(version.product.kind), parsedTerms, limits, { proposalOnly: true });

    const approvedSameProduct = await tx.nidhiDepositProductVersion.findMany({
      where: {
        tenantId,
        appType,
        branchId,
        productId: version.productId,
        approvedAt: { not: null },
        effectiveFrom: { lt: version.effectiveTo },
        effectiveTo: { gt: version.effectiveFrom },
      },
      select: { id: true },
    });
    for (const other of approvedSameProduct) {
      if (!(await isDepositProductVersionRetiredInTx(tx, tenantId, other.id))) {
        throw new Error('NIDHI_DEPOSIT_VERSION_OVERLAP');
      }
    }

    const payloadHash = createHash('sha256').update(JSON.stringify({
      versionId: version.id,
      code: version.product.code,
      versionCode: version.versionCode,
      effectiveFrom: version.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: version.effectiveTo.toISOString().slice(0, 10),
      terms: parsedTerms,
    })).digest('hex');

    const statSubmit = await evaluateStatutoryComplianceInTx(tx, actor, {
      command: 'publishDepositProduct',
      subjectRef: version.id,
      stage: 'SUBMIT',
      businessDate: version.effectiveFrom.toISOString().slice(0, 10),
      targetKind: 'publishDepositProduct',
      targetPayload: {
        versionId: version.id,
        code: version.product.code,
        versionCode: version.versionCode,
        kind: version.product.kind,
        terms: parsedTerms,
      },
    });
    if (bankSession() && statSubmit.overallDisposition !== 'ALLOW') throw Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
    const effectiveFromIso = version.effectiveFrom.toISOString().slice(0, 10);
    const observedAtIso = new Date().toISOString();
    const workflowChecks = statSubmit.clauseResults.map((clause, idx) => ({
      checkId: `${clause.clauseCode}:${idx}`,
      ruleCode: /^N(?:0[1-9]|1[0-3])$/.test(clause.legacyGroup) ? clause.legacyGroup : 'N01',
      titleKey: clause.title,
      status: mapClauseStatusToWorkflowStatus(clause.status),
      severity: clause.severity,
      sourceType: 'MACHINE',
      sourceRef: clause.citation || clause.sourceCode,
      observedAt: observedAtIso,
      businessDate: effectiveFromIso,
      expected: clause.expected,
      observed: clause.observed || clause.formulaTrace || clause.status,
      evidenceIds: clause.evidenceIds,
      reviewRequired: clause.reviewRequired,
      messageKey: clause.messageKey,
      remediationPath: clause.remediationPath ?? `/nidhi/app/deposits?tab=schemes&sub=review&versionId=${encodeURIComponent(version.id)}`,
      policyVersionId: statSubmit.policyVersionId ?? null,
      validUntil: null,
      clauseCode: clause.clauseCode,
      controlClass: clause.controlClass,
      citation: clause.citation,
      sourceCode: clause.sourceCode,
      sourcePage: clause.sourcePage,
      formulaTrace: clause.formulaTrace,
      applicable: clause.applicable,
      applicabilityReason: clause.applicabilityReason,
      unit: clause.unit,
    }));

    const workflow = await tx.nidhiWorkflowRequest.create({
      data: {
        tenantId,
        appType,
        branchId,
        operationKind: 'publishDepositProduct',
        subjectRef: version.id,
        subjectLabel: `${version.product.code} ${version.versionCode}`,
        businessRef: `${version.product.code}:${version.versionCode}`.slice(0, 128),
        stage: 'SUBMITTED',
        executionStatus: 'NOT_STARTED',
        revision: version.revisionNumber,
        makerId: actor.userId,
        payloadHash,
        policyVersionId: statSubmit.policyVersionId ?? null,
        payloadJson: {
          kind: 'publishDepositProduct',
          versionId: version.id,
          code: version.product.code,
          versionCode: version.versionCode,
        } as Prisma.InputJsonValue,
        checksJson: workflowChecks as Prisma.InputJsonValue,
        evidenceArtifactIds: [] as Prisma.InputJsonValue,
        correlationId: randomUUID(),
        remediationPath: `/nidhi/app/deposits?tab=schemes&sub=review&versionId=${encodeURIComponent(version.id)}`,
        submittedAt: new Date(),
      },
    });

    await persistEvaluationSnapshotInTx(tx, {
      actor,
      evaluation: statSubmit,
      workflowRequestId: workflow.id,
      payloadHash,
      stage: 'SUBMIT',
      subjectRef: version.id,
      productVersionId: version.id,
      makerId: actor.userId,
    });

    await tx.nidhiWorkflowRevision.create({
      data: {
        requestId: workflow.id,
        tenantId,
        appType,
        branchId,
        revision: version.revisionNumber,
        eventType: 'SUBMITTED',
        actorId: actor.userId,
        actorRole: actor.role,
        payloadHash,
        snapshotJson: { versionId: version.id, versionCode: version.versionCode } as Prisma.InputJsonValue,
      },
    });

    const updated = await tx.nidhiDepositProductVersion.update({
      where: { id: version.id },
      data: {
        status: 'SUBMITTED',
        workflowRequestId: workflow.id,
        returnReason: null,
      },
      include: { product: true, limits: { select: { policyVersionId: true } } },
    });

    await tx.auditLog.create({
      data: {
        tenantId,
        userId: actor.userId,
        action: 'nidhi_deposit_scheme_submitted',
        entityType: 'nidhi_deposit_product_version',
        entityId: version.id,
        newValue: JSON.stringify({ code: version.product.code, versionCode: version.versionCode, workflowRequestId: workflow.id }),
      },
    });

    return updated;
  });
}

export async function reviewDepositSchemeVersion(
  actor: Actor,
  input: {
    versionId: string;
    action: 'APPROVE_AND_PUBLISH' | 'RETURN' | 'REJECT';
    reason?: string;
    businessDate: string;
  },
) {
  const id = nidhiReference.parse(input.versionId);
  const { tenantId, appType, branchId } = actor;

  const outcome = await runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const version = await tx.nidhiDepositProductVersion.findFirstOrThrow({
      where: { id, tenantId, appType, branchId },
      include: { product: true, limits: { select: { policyVersionId: true } } },
    });
    if (version.makerId === actor.userId) {
      throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    }
    if (version.approvedAt || version.status !== 'SUBMITTED') {
      throw new Error('NIDHI_DEPOSIT_VERSION_STATE');
    }

    const now = new Date();
    if (input.action === 'RETURN' || input.action === 'REJECT') {
      const reason = input.reason?.trim() || 'Returned by independent reviewer';
      const nextStatus = input.action === 'RETURN' ? 'RETURNED' : 'REJECTED';
      const updated = await tx.nidhiDepositProductVersion.update({
        where: { id: version.id },
        data: {
          status: nextStatus,
          checkerId: actor.userId,
          reviewedAt: now,
          returnReason: reason,
        },
        include: { product: true, limits: { select: { policyVersionId: true } } },
      });
      if (version.workflowRequestId) {
        await tx.nidhiWorkflowRequest.update({
          where: { id: version.workflowRequestId },
          data: {
            stage: nextStatus,
            checkerId: actor.userId,
            returnReason: input.action === 'RETURN' ? reason : null,
            reviewNotes: reason,
            reviewedAt: now,
          },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: actor.userId,
          action: input.action === 'RETURN' ? 'nidhi_deposit_scheme_returned' : 'nidhi_deposit_scheme_rejected',
          entityType: 'nidhi_deposit_product_version',
          entityId: version.id,
          newValue: JSON.stringify({ code: version.product.code, versionCode: version.versionCode, reason }),
        },
      });
      return { updated, published: false as const };
    }

    await syncEffectivePolicyRevisionToLimitsInTx(tx, actor, input.businessDate);
    const limits = version.policyRevisionId
      ? await tx.nidhiDepositPolicyRevision.findFirstOrThrow({
          where: { id: version.policyRevisionId, tenantId, appType, status: { in: ['ACTIVE', 'SCHEDULED_FUTURE'] } },
        })
      : await currentNidhiDepositLimits(tx, actor);

    const bounds = validateCompanyPolicyAgainstStatutoryBounds({
      minimumFdMonths: limits.minimumFdMonths,
      minimumRdMonths: limits.minimumRdMonths,
      maximumDepositMonths: limits.maximumMonths,
    });
    if (!bounds.valid) throw new Error(bounds.code);
    if (bankSession() && !await tx.nidhiEncryptedEvidence.findFirst({where:{tenantId,appType,branchId,
      category:'DOCUMENT',subjectRef:version.product.code,checksumSha256:version.evidenceHash},select:{id:true}})) {
      throw Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
    }
    const validatedTerms = depositTerms.parse(version.terms);
    validateDepositTerms(depositKind.parse(version.product.kind), validatedTerms, limits, { verifyCustomClosureSeparately: true });
    await enforceCompanyPolicy(tx, actor, depositKind.parse(version.product.kind), version.effectiveFrom, validatedTerms, limits.policyVersionId);
    const closureEvidence = await requireV2DepositPublicationEvidence(tx, actor, validatedTerms, version.effectiveFrom, version);

    const overlapCandidates = await tx.nidhiDepositProductVersion.findMany({
      where: {
        tenantId,
        appType,
        branchId,
        productId: version.productId,
        approvedAt: { not: null },
        effectiveFrom: { lt: version.effectiveTo },
        effectiveTo: { gt: version.effectiveFrom },
      },
      select: { id: true },
    });
    for (const candidate of overlapCandidates) {
      if (!(await isDepositProductVersionRetiredInTx(tx, tenantId, candidate.id))) {
        throw new Error('NIDHI_DEPOSIT_VERSION_OVERLAP');
      }
    }

    const updated = await tx.nidhiDepositProductVersion.update({
      where: { id: version.id },
      data: {
        status: 'APPROVED',
        checkerId: actor.userId,
        reviewedAt: now,
        approvedAt: now,
      },
      include: { product: true, limits: { select: { policyVersionId: true } } },
    });

    if (bankSession() && !version.workflowRequestId) throw Error('NIDHI_WORKFLOW_REQUIRED');
    if (version.workflowRequestId) {
      const statExec = await evaluateStatutoryComplianceInTx(tx, actor, {
        command: 'publishDepositProduct',
        subjectRef: version.id,
        stage: 'EXECUTE',
        businessDate: input.businessDate,
        targetKind: 'publishDepositProduct',
        targetPayload: {
          versionId: version.id,
          code: version.product.code,
          versionCode: version.versionCode,
          kind: version.product.kind,
          terms: validatedTerms,
        },
      });
      if (bankSession() && statExec.overallDisposition !== 'ALLOW') throw Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
      await persistEvaluationSnapshotInTx(tx, {
        actor,
        evaluation: statExec,
        workflowRequestId: version.workflowRequestId,
        payloadHash: createHash('sha256').update(JSON.stringify({
          versionId: version.id,
          code: version.product.code,
          versionCode: version.versionCode,
          effectiveFrom: version.effectiveFrom.toISOString().slice(0, 10),
          effectiveTo: version.effectiveTo.toISOString().slice(0, 10),
          terms: validatedTerms,
        })).digest('hex'),
        stage: 'EXECUTE',
        subjectRef: version.id,
        productVersionId: version.id,
        makerId: version.makerId,
        checkerId: actor.userId,
      });
      await tx.nidhiWorkflowRequest.update({
        where: { id: version.workflowRequestId },
        data: {
          stage: 'EXECUTED',
          executionStatus: 'POSTED',
          checkerId: actor.userId,
          policyVersionId: statExec.policyVersionId ?? null,
          reviewedAt: now,
          executedAt: now,
        },
      });
    }

    await tx.auditLog.create({
      data: {
        tenantId,
        userId: actor.userId,
        action: 'nidhi_deposit_scheme_published',
        entityType: 'nidhi_deposit_product_version',
        entityId: version.id,
        newValue: JSON.stringify({ code: version.product.code, versionCode: version.versionCode,
          ...(closureEvidence ? { closureEvidence } : {}) }),
      },
    });

    return { updated, published: true as const };
  });

  if (outcome.published && !bankSession()) {
    const makerUser = await prisma.user.findUnique({ where: { id: outcome.updated.makerId }, select: { role: true } });
    const makerActorForScheme = { ...actor, userId: outcome.updated.makerId, role: makerUser?.role ?? 'admin' };
    const intent = depositProductIntent(
      makerActorForScheme,
      outcome.updated,
      outcome.updated.product.code,
      outcome.updated.product.kind,
    );
    await recordSandboxPolicyDecision(
      makerActorForScheme,
      {
        decisionRef: intent,
        command: 'publishDepositProduct',
        subjectRef: outcome.updated.id,
        facts: {
          tenantId,
          appType,
          branchId,
          ref: `scheme-pub-${outcome.updated.id}`,
          command: 'publishDepositProduct',
          subjectId: outcome.updated.id,
          policyVersionId: outcome.updated.limits.policyVersionId,
          observedAt: new Date(),
          validUntil: outcome.updated.effectiveTo,
          existingObligation: true,
          rules: { N01: 'PASS', N05: 'PASS', N06: 'PASS', N13: 'PASS' },
        },
      },
    ).catch(() => null);
  }

  return outcome.updated;
}

export function getDepositRateBandDiagnostics(
  minimumAmount: string,
  maximumAmount: string,
  tenures: number[],
  rateBands: Array<{ minMonths: number; maxMonths: number; minAmount: string; maxAmount: string; annualRate: string }>,
) {
  const issues: string[] = [];
  const minAmt = new DepositDecimal(minimumAmount);
  const maxAmt = new DepositDecimal(maximumAmount);
  for (const month of tenures) {
    const slabs = rateBands
      .filter((b) => b.minMonths <= month && month <= b.maxMonths)
      .sort((a, b) => new DepositDecimal(a.minAmount).comparedTo(b.minAmount));
    if (slabs.length === 0) {
      issues.push(`Month ${month}: no rate band covers ${minAmt.toFixed(2)}–${maxAmt.toFixed(2)}`);
      continue;
    }
    let cursor = minAmt;
    for (const slab of slabs) {
      const sMin = new DepositDecimal(slab.minAmount);
      const sMax = new DepositDecimal(slab.maxAmount);
      if (sMin.lt(cursor)) {
        issues.push(`Month ${month}: overlap at ₹${sMin.toFixed(2)} (expected ₹${cursor.toFixed(2)})`);
      } else if (sMin.gt(cursor)) {
        issues.push(`Month ${month}: gap between ₹${cursor.toFixed(2)} and ₹${sMin.minus('0.01').toFixed(2)}`);
      }
      cursor = sMax.plus('0.01');
    }
    if (!cursor.eq(maxAmt.plus('0.01'))) {
      issues.push(`Month ${month}: incomplete coverage ending at ₹${cursor.minus('0.01').toFixed(2)} (expected ₹${maxAmt.toFixed(2)})`);
    }
  }
  return { valid: issues.length === 0, issues };
}
