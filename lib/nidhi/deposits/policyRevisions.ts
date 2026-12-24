import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction, sandboxLedgerBusinessDay } from '@/lib/accounting/nidhiLedger';
import prisma from '@/lib/db';
import { buildSandboxLedgerMatrixSummary } from '../activation';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import { NIDHI_APP_TYPE } from '../edition';
import { recordSandboxPolicyDecision, type NidhiPolicyActor } from '../policyStore';
import { computeEffectiveDepositLiabilityInTx, computeRule14ReferenceDate, reconcileComplianceWithLedgerInTx } from '../reports';
import { validateCompanyPolicyAgainstStatutoryBounds } from '../regulatory/bundleService';
import { depositCalendarDay } from './calculation';
import { computeCompanyDepositsAsOfDateInTx } from '../companyDepositAsOf';
import { deriveRule14ReferenceFromCalendars, evaluateReserveInvestmentSchedule } from '../phase1Calculators';
import { depositLimitsIntent } from './products';
import { DepositDecimal, depositMonths } from './terms';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;

export function normalizeRatePctInput(raw: string | number): string {
  const cleaned = String(raw ?? '').trim().replace(/%$/, '').replace(/\s+/g, '');
  if (!cleaned) throw new Error('NIDHI_DEPOSIT_RATE_REQUIRED');
  if (!/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/.test(cleaned)) {
    throw new Error('NIDHI_DEPOSIT_RATE_INVALID');
  }
  const parsed = new DepositDecimal(cleaned);
  if (parsed.lte(0) || parsed.gt(100)) throw new Error('NIDHI_DEPOSIT_RATE_INVALID');
  return parsed.toFixed(6);
}

export function normalizeMoneyDecimalInput(raw: string | number): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[₹,\s]/g, '')
    .replace(/\/-$/, '');
  if (!cleaned) throw new Error('NIDHI_DEPOSIT_AMOUNT_REQUIRED');
  const validated = nidhiMoney.parse(cleaned);
  const dec = new DepositDecimal(validated);
  if (!dec.gt(0)) throw new Error('NIDHI_DEPOSIT_AMOUNT_INVALID');
  return dec.toFixed(2);
}

export const branchAllocationSchema = z.object({
  branchId: nidhiReference,
  branchName: z.string().trim().min(1).max(191).optional(),
  allocatedCap: nidhiMoney,
}).strict();

export const policyRevisionDraftSchema = z.object({
  revisionId: nidhiReference.optional(),
  policyVersionId: nidhiReference,
  effectiveFrom: z.iso.date(),
  effectiveTo: z.iso.date(),
  minimumFdMonths: depositMonths,
  minimumRdMonths: depositMonths,
  maximumMonths: depositMonths,
  maximumRate: z.union([z.string(), z.number()]).transform(normalizeRatePctInput),
  maximumDepositLiability: z.union([z.string(), z.number()]).transform(normalizeMoneyDecimalInput),
  branchAllocations: z.array(branchAllocationSchema).max(50).optional(),
  notes: z.string().trim().max(500).optional(),
  supersedesId: nidhiReference.optional(),
  evidenceHash: nidhiEvidenceHash.optional(),
}).strict().refine(
  (row) =>
    row.effectiveFrom < row.effectiveTo &&
    row.maximumMonths >= row.minimumFdMonths &&
    row.maximumMonths >= row.minimumRdMonths,
  { message: 'NIDHI_DEPOSIT_POLICY_RANGE_INVALID' },
);

async function loadLatestApprovedApplicability(tx: Tx, tenantId: string, appType: string) {
  const appProfile = await tx.nidhiCompanyApplicabilityProfile.findFirst({
    where: { tenantId, appType, approvedAt: { not: null } },
    orderBy: { revision: 'desc' },
    select: {
      id: true,
      revision: true,
      auditedPaidUpCapital: true,
      auditedFreeReserves: true,
      accumulatedLosses: true,
      intangibleAssets: true,
      externalDepositRateCapPct: true,
      externalRateSourceRef: true,
      auditedStatementDate: true,
    },
  });
  const auditedNof =
    appProfile?.auditedPaidUpCapital && appProfile.auditedFreeReserves
      ? appProfile.auditedPaidUpCapital
        .plus(appProfile.auditedFreeReserves)
        .minus(appProfile.accumulatedLosses ?? 0)
        .minus(appProfile.intangibleAssets ?? 0)
        .toFixed(2)
      : null;
  return { appProfile, auditedNof };
}

function validatePolicyBoundsAndAllocations(input: {
  auditedNof: string | null;
  externalDepositRateCapPct: string | null;
  minimumFdMonths: number;
  minimumRdMonths: number;
  maximumMonths: number;
  maximumRate: string;
  maximumDepositLiability: string;
  branchAllocations?: Array<{ branchId: string; allocatedCap: string }>;
}) {
  const bounds = validateCompanyPolicyAgainstStatutoryBounds({
    auditedNof: input.auditedNof,
    maximumDepositLiability: input.maximumDepositLiability,
    maximumDepositRatePct: input.maximumRate,
    externalDepositRateCapPct: input.externalDepositRateCapPct,
    minimumFdMonths: input.minimumFdMonths,
    minimumRdMonths: input.minimumRdMonths,
    maximumDepositMonths: input.maximumMonths,
  });
  if (!bounds.valid) {
    throw new Error(bounds.code);
  }
  if (input.branchAllocations && input.branchAllocations.length > 0) {
    const seen = new Set<string>();
    let totalAlloc = new DepositDecimal(0);
    for (const item of input.branchAllocations) {
      if (seen.has(item.branchId)) throw new Error('NIDHI_DEPOSIT_BRANCH_ALLOCATION_DUPLICATE');
      seen.add(item.branchId);
      totalAlloc = totalAlloc.plus(item.allocatedCap);
    }
    if (totalAlloc.gt(input.maximumDepositLiability)) {
      throw new Error('NIDHI_DEPOSIT_BRANCH_ALLOCATION_EXCEEDS_CAP');
    }
  }
}

export function saveDepositPolicyRevisionDraft(
  actor: Actor,
  rawInput: z.input<typeof policyRevisionDraftSchema>,
) {
  const parsed = policyRevisionDraftSchema.parse(rawInput);
  const { tenantId, appType, branchId, userId: makerId } = actor;
  const from = depositCalendarDay(parsed.effectiveFrom);
  const to = depositCalendarDay(parsed.effectiveTo);
  const evidenceHash = parsed.evidenceHash ?? createHash('sha256').update(JSON.stringify({
    tenantId,
    policyVersionId: parsed.policyVersionId,
    effectiveFrom: parsed.effectiveFrom,
    effectiveTo: parsed.effectiveTo,
    minimumFdMonths: parsed.minimumFdMonths,
    minimumRdMonths: parsed.minimumRdMonths,
    maximumMonths: parsed.maximumMonths,
    maximumRate: parsed.maximumRate,
    maximumDepositLiability: parsed.maximumDepositLiability,
  })).digest('hex');

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const policy = await tx.nidhiPolicyVersion.findFirst({
      where: {
        id: parsed.policyVersionId,
        tenantId,
        appType,
        approval: { isNot: null },
        appliesFrom: { lte: from },
        appliesUntil: { gt: from },
      },
      select: { id: true },
    });
    if (!policy) throw new Error('NIDHI_PARENT_POLICY_NOT_EFFECTIVE_FOR_WINDOW');
    const policyRevoked = await tx.auditLog.findFirst({
      where: {
        tenantId,
        entityType: 'nidhi_policy_version',
        entityId: policy.id,
        action: { in: ['nidhi_policy_version_revoked', 'nidhi_policy_version_rejected'] },
      },
      select: { id: true },
    });
    if (policyRevoked) throw new Error('NIDHI_POLICY_REVOKED');

    const { appProfile, auditedNof } = await loadLatestApprovedApplicability(tx, tenantId, appType);
    validatePolicyBoundsAndAllocations({
      auditedNof,
      externalDepositRateCapPct: appProfile?.externalDepositRateCapPct?.toFixed(2) ?? null,
      minimumFdMonths: parsed.minimumFdMonths,
      minimumRdMonths: parsed.minimumRdMonths,
      maximumMonths: parsed.maximumMonths,
      maximumRate: parsed.maximumRate,
      maximumDepositLiability: parsed.maximumDepositLiability,
      branchAllocations: parsed.branchAllocations,
    });

    let resolvedSupersedesId: string | null | undefined;
    if (parsed.supersedesId !== undefined) {
      if (parsed.revisionId && parsed.supersedesId === parsed.revisionId) {
        throw new Error('NIDHI_DEPOSIT_POLICY_SUPERSESSION_INVALID');
      }
      const targetRev = await tx.nidhiDepositPolicyRevision.findFirst({
        where: { id: parsed.supersedesId, tenantId, appType, policyVersionId: parsed.policyVersionId },
        select: { id: true },
      });
      if (!targetRev) throw new Error('NIDHI_DEPOSIT_POLICY_SUPERSESSION_INVALID');
      resolvedSupersedesId = targetRev.id;
    }

    if (parsed.revisionId) {
      const existing = await tx.nidhiDepositPolicyRevision.findFirstOrThrow({
        where: { id: parsed.revisionId, tenantId, appType },
      });
      if (!['DRAFT', 'RETURNED'].includes(existing.status)) {
        throw new Error('NIDHI_DEPOSIT_POLICY_IMMUTABLE');
      }
      if (existing.makerId !== makerId && existing.status === 'DRAFT') {
        throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
      }
      return tx.nidhiDepositPolicyRevision.update({
        where: { id: existing.id },
        data: {
          status: 'DRAFT',
          effectiveFrom: from,
          effectiveTo: to,
          minimumFdMonths: parsed.minimumFdMonths,
          minimumRdMonths: parsed.minimumRdMonths,
          maximumMonths: parsed.maximumMonths,
          maximumRate: parsed.maximumRate,
          maximumDepositLiability: parsed.maximumDepositLiability,
          branchAllocations: (parsed.branchAllocations ?? []) as Prisma.InputJsonValue,
          notes: parsed.notes ?? null,
          returnReason: null,
          evidenceHash,
          ...(resolvedSupersedesId !== undefined ? { supersedesId: resolvedSupersedesId } : {}),
          makerId,
        },
      });
    }

    const latest = await tx.nidhiDepositPolicyRevision.findFirst({
      where: { tenantId, appType, policyVersionId: parsed.policyVersionId },
      orderBy: { revisionNumber: 'desc' },
      select: { id: true, revisionNumber: true, status: true },
    });
    const nextRevision = (latest?.revisionNumber ?? 0) + 1;
    const supersedesId: string | null =
      resolvedSupersedesId !== undefined
        ? resolvedSupersedesId
        : latest && ['ACTIVE', 'SCHEDULED_FUTURE', 'AUTHORIZED'].includes(latest.status)
          ? latest.id
          : null;

    return tx.nidhiDepositPolicyRevision.create({
      data: {
        tenantId,
        appType,
        branchId,
        policyVersionId: parsed.policyVersionId,
        revisionNumber: nextRevision,
        status: 'DRAFT',
        effectiveFrom: from,
        effectiveTo: to,
        minimumFdMonths: parsed.minimumFdMonths,
        minimumRdMonths: parsed.minimumRdMonths,
        maximumMonths: parsed.maximumMonths,
        maximumRate: parsed.maximumRate,
        maximumDepositLiability: parsed.maximumDepositLiability,
        branchAllocations: (parsed.branchAllocations ?? []) as Prisma.InputJsonValue,
        notes: parsed.notes ?? null,
        evidenceHash,
        supersedesId,
        makerId,
      },
    });
  });
}

export function submitDepositPolicyRevision(actor: Actor, revisionId: string) {
  const id = nidhiReference.parse(revisionId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const rev = await tx.nidhiDepositPolicyRevision.findFirstOrThrow({
      where: { id, tenantId: actor.tenantId, appType: actor.appType },
    });
    if (!['DRAFT', 'RETURNED'].includes(rev.status)) {
      throw new Error('NIDHI_DEPOSIT_POLICY_STATE');
    }
    const parentPolicy = await tx.nidhiPolicyVersion.findFirst({
      where: {
        id: rev.policyVersionId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        approval: { isNot: null },
        appliesFrom: { lte: rev.effectiveFrom },
        appliesUntil: { gt: rev.effectiveFrom },
      },
      select: { id: true },
    });
    if (!parentPolicy) {
      throw new Error('NIDHI_PARENT_POLICY_NOT_EFFECTIVE_FOR_WINDOW');
    }
    const parentRevoked = await tx.auditLog.findFirst({
      where: {
        tenantId: actor.tenantId,
        entityType: 'nidhi_policy_version',
        entityId: parentPolicy.id,
        action: { in: ['nidhi_policy_version_revoked', 'nidhi_policy_version_rejected'] },
      },
      select: { id: true },
    });
    if (parentRevoked) {
      throw new Error('NIDHI_POLICY_REVOKED');
    }
    const { appProfile, auditedNof } = await loadLatestApprovedApplicability(tx, actor.tenantId, actor.appType);
    validatePolicyBoundsAndAllocations({
      auditedNof,
      externalDepositRateCapPct: appProfile?.externalDepositRateCapPct?.toFixed(2) ?? null,
      minimumFdMonths: rev.minimumFdMonths,
      minimumRdMonths: rev.minimumRdMonths,
      maximumMonths: rev.maximumMonths,
      maximumRate: rev.maximumRate.toFixed(6),
      maximumDepositLiability: rev.maximumDepositLiability.toFixed(2),
      branchAllocations: Array.isArray(rev.branchAllocations)
        ? (rev.branchAllocations as Array<{ branchId: string; allocatedCap: string }>)
        : undefined,
    });

    // Check overlap across ALL deposit policy revisions for this tenant/appType (prevents dual ACTIVE windows like V2 + V3).
    const overlappingApproved = await tx.nidhiDepositPolicyRevision.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        id: { not: rev.id },
        status: { in: ['ACTIVE', 'SCHEDULED_FUTURE'] },
        approvedAt: { not: null },
        effectiveFrom: { lt: rev.effectiveTo },
        effectiveTo: { gt: rev.effectiveFrom },
      },
      select: { id: true },
    });
    if (overlappingApproved && rev.supersedesId !== overlappingApproved.id) {
      throw new Error('NIDHI_DEPOSIT_POLICY_WINDOW_OVERLAP');
    }

    const payloadHash = createHash('sha256').update(JSON.stringify({
      revisionId: rev.id,
      revisionNumber: rev.revisionNumber,
      policyVersionId: rev.policyVersionId,
      effectiveFrom: rev.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: rev.effectiveTo.toISOString().slice(0, 10),
      minimumFdMonths: rev.minimumFdMonths,
      minimumRdMonths: rev.minimumRdMonths,
      maximumMonths: rev.maximumMonths,
      maximumRate: rev.maximumRate.toFixed(6),
      maximumDepositLiability: rev.maximumDepositLiability.toFixed(2),
      evidenceHash: rev.evidenceHash,
    })).digest('hex');

    const workflow = await tx.nidhiWorkflowRequest.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        operationKind: 'approveDepositLimits',
        subjectRef: rev.id,
        subjectLabel: `Deposit policy v${rev.revisionNumber}`,
        businessRef: `policy-rev-v${rev.revisionNumber}`.slice(0, 128),
        amount: rev.maximumDepositLiability,
        stage: 'SUBMITTED',
        executionStatus: 'NOT_STARTED',
        revision: rev.revisionNumber,
        makerId: actor.userId,
        payloadHash,
        payloadJson: {
          kind: 'approveDepositLimits',
          policyRevisionId: rev.id,
          policyVersionId: rev.policyVersionId,
          revisionNumber: rev.revisionNumber,
        } as Prisma.InputJsonValue,
        checksJson: [] as Prisma.InputJsonValue,
        evidenceArtifactIds: [] as Prisma.InputJsonValue,
        correlationId: randomUUID(),
        remediationPath: `/nidhi/app/deposits?tab=schemes&sub=policy&revisionId=${encodeURIComponent(rev.id)}`,
        submittedAt: new Date(),
      },
    });

    await tx.nidhiWorkflowRevision.create({
      data: {
        requestId: workflow.id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        revision: rev.revisionNumber,
        eventType: 'SUBMITTED',
        actorId: actor.userId,
        actorRole: actor.role,
        payloadHash,
        snapshotJson: { policyRevisionId: rev.id, revisionNumber: rev.revisionNumber } as Prisma.InputJsonValue,
      },
    });

    const updated = await tx.nidhiDepositPolicyRevision.update({
      where: { id: rev.id },
      data: {
        status: 'SUBMITTED',
        workflowRequestId: workflow.id,
        submittedAt: new Date(),
        returnReason: null,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_deposit_policy_revision_submitted',
        entityType: 'nidhi_deposit_policy_revision',
        entityId: rev.id,
        newValue: JSON.stringify({ revisionNumber: rev.revisionNumber, workflowRequestId: workflow.id }),
      },
    });

    return updated;
  });
}

export async function syncEffectivePolicyRevisionToLimitsInTx(
  tx: Tx,
  actor: Pick<Actor, 'tenantId' | 'appType' | 'branchId'>,
  businessDateIso: string,
) {
  const bDate = depositCalendarDay(businessDateIso);
  const scheduled = await tx.nidhiDepositPolicyRevision.findMany({
    where: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      status: 'SCHEDULED_FUTURE',
      effectiveFrom: { lte: bDate },
      effectiveTo: { gt: bDate },
    },
    orderBy: [{ effectiveFrom: 'asc' }, { revisionNumber: 'asc' }],
  });

  for (const rev of scheduled) {
    await tx.nidhiDepositPolicyRevision.updateMany({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        policyVersionId: rev.policyVersionId,
        status: 'ACTIVE',
        id: { not: rev.id },
      },
      data: { status: 'SUPERSEDED' },
    });
    await tx.nidhiDepositPolicyRevision.update({
      where: { id: rev.id },
      data: { status: 'ACTIVE' },
    });
    const existingLimits = await tx.nidhiDepositLimits.findUnique({
      where: {
        tenantId_appType_policyVersionId: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          policyVersionId: rev.policyVersionId,
        },
      },
    });
    if (!existingLimits) {
      await tx.nidhiDepositLimits.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: rev.branchId,
          policyVersionId: rev.policyVersionId,
          activePolicyRevisionId: rev.id,
          minimumFdMonths: rev.minimumFdMonths,
          minimumRdMonths: rev.minimumRdMonths,
          maximumMonths: rev.maximumMonths,
          maximumRate: rev.maximumRate,
          maximumDepositLiability: rev.maximumDepositLiability,
          branchAllocations: (rev.branchAllocations ?? []) as Prisma.InputJsonValue,
          companyExposureIncludePending: rev.companyExposureIncludePending,
          evidenceHash: rev.evidenceHash,
          makerId: rev.makerId,
          checkerId: rev.checkerId,
          approvedAt: rev.approvedAt,
        },
      });
    } else if (!existingLimits.approvedAt) {
      await tx.nidhiDepositLimits.update({
        where: {
          tenantId_appType_policyVersionId: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            policyVersionId: rev.policyVersionId,
          },
        },
        data: {
          activePolicyRevisionId: rev.id,
          minimumFdMonths: rev.minimumFdMonths,
          minimumRdMonths: rev.minimumRdMonths,
          maximumMonths: rev.maximumMonths,
          maximumRate: rev.maximumRate,
          maximumDepositLiability: rev.maximumDepositLiability,
          branchAllocations: (rev.branchAllocations ?? []) as Prisma.InputJsonValue,
          companyExposureIncludePending: rev.companyExposureIncludePending,
          evidenceHash: rev.evidenceHash,
          makerId: rev.makerId,
          checkerId: rev.checkerId,
          approvedAt: rev.approvedAt,
        },
      });
    }
  }
}

export async function reviewDepositPolicyRevision(
  actor: Actor,
  input: {
    revisionId: string;
    action: 'APPROVE' | 'RETURN' | 'REJECT';
    reason?: string;
    businessDate: string;
  },
) {
  const id = nidhiReference.parse(input.revisionId);
  const bDate = sandboxLedgerBusinessDay(input.businessDate);

  const reviewed = await runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const rev = await tx.nidhiDepositPolicyRevision.findFirstOrThrow({
      where: { id, tenantId: actor.tenantId, appType: actor.appType },
    });
    if (rev.makerId === actor.userId) {
      throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    }
    if (!['SUBMITTED'].includes(rev.status)) {
      throw new Error('NIDHI_DEPOSIT_POLICY_STATE');
    }

    if (input.action === 'RETURN' || input.action === 'REJECT') {
      const reason = input.reason?.trim() || 'Review returned for correction';
      const nextStatus = input.action === 'RETURN' ? 'RETURNED' : 'REJECTED';
      const updated = await tx.nidhiDepositPolicyRevision.update({
        where: { id: rev.id },
        data: {
          status: nextStatus,
          checkerId: actor.userId,
          reviewedAt: new Date(),
          returnReason: reason,
        },
      });
      if (rev.workflowRequestId) {
        await tx.nidhiWorkflowRequest.update({
          where: { id: rev.workflowRequestId },
          data: {
            stage: nextStatus,
            checkerId: actor.userId,
            returnReason: input.action === 'RETURN' ? reason : null,
            reviewNotes: reason,
            reviewedAt: new Date(),
          },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: input.action === 'RETURN' ? 'nidhi_deposit_policy_revision_returned' : 'nidhi_deposit_policy_revision_rejected',
          entityType: 'nidhi_deposit_policy_revision',
          entityId: rev.id,
          newValue: JSON.stringify({ revisionNumber: rev.revisionNumber, reason }),
        },
      });
      return { updated, recordDecision: false as const };
    }

    // Revalidate statutory bounds against current audited NOF & external rate cap
    const parentPolicy = await tx.nidhiPolicyVersion.findFirst({
      where: {
        id: rev.policyVersionId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        approval: { isNot: null },
        appliesFrom: { lte: rev.effectiveFrom },
        appliesUntil: { gt: rev.effectiveFrom },
      },
      select: { id: true },
    });
    if (!parentPolicy) {
      throw new Error('NIDHI_PARENT_POLICY_NOT_EFFECTIVE_FOR_WINDOW');
    }
    const parentRevoked = await tx.auditLog.findFirst({
      where: {
        tenantId: actor.tenantId,
        entityType: 'nidhi_policy_version',
        entityId: parentPolicy.id,
        action: { in: ['nidhi_policy_version_revoked', 'nidhi_policy_version_rejected'] },
      },
      select: { id: true },
    });
    if (parentRevoked) {
      throw new Error('NIDHI_POLICY_REVOKED');
    }
    const { appProfile, auditedNof } = await loadLatestApprovedApplicability(tx, actor.tenantId, actor.appType);
    try {
      validatePolicyBoundsAndAllocations({
        auditedNof,
        externalDepositRateCapPct: appProfile?.externalDepositRateCapPct?.toFixed(2) ?? null,
        minimumFdMonths: rev.minimumFdMonths,
        minimumRdMonths: rev.minimumRdMonths,
        maximumMonths: rev.maximumMonths,
        maximumRate: rev.maximumRate.toFixed(6),
        maximumDepositLiability: rev.maximumDepositLiability.toFixed(2),
        branchAllocations: Array.isArray(rev.branchAllocations)
          ? (rev.branchAllocations as Array<{ branchId: string; allocatedCap: string }>)
          : undefined,
      });
    } catch {
      throw new Error('NIDHI_POLICY_INPUTS_STALE');
    }

    const isImmediate = rev.effectiveFrom.getTime() <= bDate.getTime() && rev.effectiveTo.getTime() > bDate.getTime();
    // Enforce single non-overlapping active deposit policy window across all policyVersionIds.
    const overlappingApproved = await tx.nidhiDepositPolicyRevision.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        id: { not: rev.id },
        status: { in: ['ACTIVE', 'SCHEDULED_FUTURE'] },
        approvedAt: { not: null },
        effectiveFrom: { lt: rev.effectiveTo },
        effectiveTo: { gt: rev.effectiveFrom },
      },
      select: { id: true },
    });
    if (overlappingApproved && rev.supersedesId !== overlappingApproved.id) {
      throw new Error('NIDHI_DEPOSIT_POLICY_WINDOW_OVERLAP');
    }

    const now = new Date();
    const nextStatus = isImmediate ? 'ACTIVE' : 'SCHEDULED_FUTURE';

    if (isImmediate || rev.supersedesId) {
      await tx.nidhiDepositPolicyRevision.updateMany({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          policyVersionId: rev.policyVersionId,
          id: { not: rev.id },
          OR: [
            ...(isImmediate ? [{ status: 'ACTIVE' }] : []),
            ...(rev.supersedesId
              ? [{ id: rev.supersedesId, status: isImmediate ? { in: ['ACTIVE', 'SCHEDULED_FUTURE'] } : 'SCHEDULED_FUTURE' }]
              : []),
          ],
        },
        data: { status: 'SUPERSEDED' },
      });
    }

    const updated = await tx.nidhiDepositPolicyRevision.update({
      where: { id: rev.id },
      data: {
        status: nextStatus,
        checkerId: actor.userId,
        reviewedAt: now,
        approvedAt: now,
      },
    });

    const existingLimits = await tx.nidhiDepositLimits.findUnique({
      where: {
        tenantId_appType_policyVersionId: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          policyVersionId: rev.policyVersionId,
        },
      },
    });

    if (!existingLimits) {
      await tx.nidhiDepositLimits.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: rev.branchId,
          policyVersionId: rev.policyVersionId,
          activePolicyRevisionId: rev.id,
          minimumFdMonths: rev.minimumFdMonths,
          minimumRdMonths: rev.minimumRdMonths,
          maximumMonths: rev.maximumMonths,
          maximumRate: rev.maximumRate,
          maximumDepositLiability: rev.maximumDepositLiability,
          branchAllocations: (rev.branchAllocations ?? []) as Prisma.InputJsonValue,
          companyExposureIncludePending: rev.companyExposureIncludePending,
          evidenceHash: rev.evidenceHash,
          makerId: rev.makerId,
          checkerId: actor.userId,
          approvedAt: now,
        },
      });
    } else if (!existingLimits.approvedAt && isImmediate) {
      await tx.nidhiDepositLimits.update({
        where: {
          tenantId_appType_policyVersionId: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            policyVersionId: rev.policyVersionId,
          },
        },
        data: {
          activePolicyRevisionId: rev.id,
          minimumFdMonths: rev.minimumFdMonths,
          minimumRdMonths: rev.minimumRdMonths,
          maximumMonths: rev.maximumMonths,
          maximumRate: rev.maximumRate,
          maximumDepositLiability: rev.maximumDepositLiability,
          branchAllocations: (rev.branchAllocations ?? []) as Prisma.InputJsonValue,
          companyExposureIncludePending: rev.companyExposureIncludePending,
          evidenceHash: rev.evidenceHash,
          makerId: rev.makerId,
          checkerId: actor.userId,
          approvedAt: now,
        },
      });
    }

    if (rev.workflowRequestId) {
      await tx.nidhiWorkflowRequest.update({
        where: { id: rev.workflowRequestId },
        data: {
          stage: 'EXECUTED',
          executionStatus: 'POSTED',
          checkerId: actor.userId,
          reviewedAt: now,
          executedAt: now,
        },
      });
    }

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_deposit_policy_revision_approved',
        entityType: 'nidhi_deposit_policy_revision',
        entityId: rev.id,
        newValue: JSON.stringify({ revisionNumber: rev.revisionNumber, status: nextStatus }),
      },
    });

    return { updated, recordDecision: true as const, limitsRow: existingLimits };
  });

  if (reviewed.recordDecision) {
    const limitsRow = await prisma.nidhiDepositLimits.findUnique({
      where: {
        tenantId_appType_policyVersionId: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          policyVersionId: reviewed.updated.policyVersionId,
        },
      },
    });
    if (limitsRow) {
      const makerUser = await prisma.user.findUnique({ where: { id: reviewed.updated.makerId }, select: { role: true } });
      const makerActorForRev = { ...actor, userId: reviewed.updated.makerId, role: makerUser?.role ?? 'admin' };
      const intent = depositLimitsIntent(makerActorForRev, limitsRow);
      await recordSandboxPolicyDecision(
        makerActorForRev,
        {
          decisionRef: intent,
          command: 'approveDepositLimits',
          subjectRef: limitsRow.id,
          facts: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            branchId: actor.branchId,
            ref: `policy-rev-${reviewed.updated.id}`,
            command: 'approveDepositLimits',
            subjectId: limitsRow.id,
            policyVersionId: reviewed.updated.policyVersionId,
            observedAt: new Date(),
            validUntil: reviewed.updated.effectiveTo,
            existingObligation: true,
            rules: { N01: 'PASS', N04: 'PASS', N05: 'PASS', N07: 'PASS' },
          },
        },
      ).catch(() => null);
    }
  }

  return reviewed.updated;
}

export type DepositReadinessStatus =
  | 'ACTIVE'
  | 'APPROVED_FUTURE'
  | 'PENDING_REVIEW'
  | 'DRAFT'
  | 'EXPIRED'
  | 'RETIRED'
  | 'NEEDS_RECONCILIATION'
  | 'BLOCKED_BY_LAW'
  | 'MISSING';

export type Rule14ReadinessDetails = {
  expectedRule14RefDate: string;
  actualRule14RefDate: string | null;
  approvedWorkingDaysCalendar: boolean;
  workingDaysCountInMonth: number;
  referenceDepositsOutstanding: string;
  requiredReserve: string;
  actualEligibleReserve: string;
  reserveShortfall: string;
  reserveExcess: string;
  evidenceValid: boolean;
  isSyntheticTraining: boolean;
  ledgerReconciled: boolean;
  complianceResult: 'COMPLIANT' | 'NON_COMPLIANT';
};

export type DepositReadinessRow = {
  code: string;
  titleKey: string;
  status: DepositReadinessStatus;
  observedValue: string;
  requiredValue: string;
  explanation?: string;
  missingInfo?: string[];
  effectiveOrSourceDate: string | null;
  responsibleRole: 'MAKER' | 'CHECKER' | 'FINANCE' | 'NONE';
  actionRoute: string;
  actionLabelKey: string;
  pendingTaskId?: string | null;
  rule14Details?: Rule14ReadinessDetails;
};

export function evaluateRule14ReadinessRow(input: {
  businessDateIso: string;
  expectedRule14RefDate: string;
  approvedWorkingDays?: string[] | null;
  isSyntheticTraining?: boolean;
  statutoryInput: {
    effectiveFromIso: string;
    effectiveToIso: string;
    approvedReserveReferenceDateIso: string | null;
    eligibleUnencumberedReserve: string;
    evidenceHash: string | null;
    sourceDocumentRef: string | null;
  } | null;
  referenceDeposits: string;
  ledgerReferenceDeposits?: string;
  currentDeposits: string;
  ledgerDeposits: string;
  depositDiscrepancy: boolean;
  historicalDepositDiscrepancy: boolean;
}): DepositReadinessRow {
  const { statutoryInput, businessDateIso, expectedRule14RefDate } = input;
  const histDepositPaise = BigInt(new DepositDecimal(input.referenceDeposits).times(100).toFixed(0));
  const requiredReservePaise = (histDepositPaise * BigInt(10) + BigInt(99)) / BigInt(100);
  const eligibleReservePaise = statutoryInput
    ? BigInt(new DepositDecimal(statutoryInput.eligibleUnencumberedReserve).times(100).toFixed(0))
    : BigInt(0);
  const formatPaiseValue = (paise: bigint) => {
    const abs = paise < BigInt(0) ? -paise : paise;
    return `${paise < BigInt(0) ? '-' : ''}${(abs / BigInt(100)).toString()}.${(abs % BigInt(100)).toString().padStart(2, '0')}`;
  };
  const shortfallPaise = requiredReservePaise > eligibleReservePaise ? requiredReservePaise - eligibleReservePaise : BigInt(0);
  const excessPaise = eligibleReservePaise > requiredReservePaise ? eligibleReservePaise - requiredReservePaise : BigInt(0);
  const refMonth = expectedRule14RefDate.slice(0, 7);
  const workingDaysInMonth = Array.isArray(input.approvedWorkingDays)
    ? input.approvedWorkingDays.filter((d) => String(d).startsWith(refMonth))
    : [];
  const approvedWorkingDaysCalendar = !Array.isArray(input.approvedWorkingDays)
    ? false
    : workingDaysInMonth.includes(expectedRule14RefDate);
  const actualRefDate = statutoryInput?.approvedReserveReferenceDateIso ?? null;
  const isStatutoryEffective = Boolean(
    statutoryInput
    && statutoryInput.effectiveFromIso <= businessDateIso
    && statutoryInput.effectiveToIso >= businessDateIso,
  );
  const isRefDateValid = actualRefDate === expectedRule14RefDate;
  const isReserveSufficient = eligibleReservePaise >= requiredReservePaise;
  const evidenceValid = Boolean(
    statutoryInput
    && isStatutoryEffective
    && isRefDateValid
    && /^[a-f0-9]{64}$/i.test(statutoryInput.evidenceHash ?? '')
    && Boolean(statutoryInput.sourceDocumentRef?.trim()),
  );
  const ledgerReconciled = !input.depositDiscrepancy && !input.historicalDepositDiscrepancy;
  const isRule14Active = Boolean(
    statutoryInput
    && isStatutoryEffective
    && isRefDateValid
    && isReserveSufficient
    && evidenceValid
    && ledgerReconciled,
  );
  const missingInfo: string[] = [];
  if (!statutoryInput) {
    missingInfo.push('No approved statutory financial input exists');
  } else {
    if (!isStatutoryEffective) {
      missingInfo.push(
        `Effective window ${statutoryInput.effectiveFromIso}..${statutoryInput.effectiveToIso} does not cover ${businessDateIso}`,
      );
    }
    if (!isRefDateValid) {
      missingInfo.push(`Reference date ${actualRefDate ?? 'missing'} != expected ${expectedRule14RefDate}`);
    }
    if (!isReserveSufficient) {
      missingInfo.push(
        `Reserve ₹${formatPaiseValue(eligibleReservePaise)} < 10% required ₹${formatPaiseValue(requiredReservePaise)} (shortfall ₹${formatPaiseValue(shortfallPaise)})`,
      );
    }
    if (!evidenceValid && isStatutoryEffective && isRefDateValid) {
      missingInfo.push('CA/CS evidence hash or source document reference missing/invalid');
    }
    if (input.depositDiscrepancy) {
      missingInfo.push(
        `Underlying deposit/ledger mismatch as of ${businessDateIso} (sub-ledger ₹${input.currentDeposits} vs GL ₹${input.ledgerDeposits})`,
      );
    }
    if (input.historicalDepositDiscrepancy) {
      missingInfo.push(
        `Rule 14 historical deposit/ledger mismatch as of ${expectedRule14RefDate} (sub-ledger ₹${input.referenceDeposits} vs GL ₹${input.ledgerReferenceDeposits ?? input.ledgerDeposits})`,
      );
    }
  }
  if (!approvedWorkingDaysCalendar) {
    missingInfo.push(`Approved working-day calendar missing entry for ${expectedRule14RefDate}`);
  }
  const rule14Details: Rule14ReadinessDetails = {
    expectedRule14RefDate,
    actualRule14RefDate: actualRefDate,
    approvedWorkingDaysCalendar,
    workingDaysCountInMonth: workingDaysInMonth.length,
    referenceDepositsOutstanding: input.referenceDeposits,
    requiredReserve: formatPaiseValue(requiredReservePaise),
    actualEligibleReserve: formatPaiseValue(eligibleReservePaise),
    reserveShortfall: formatPaiseValue(shortfallPaise),
    reserveExcess: formatPaiseValue(excessPaise),
    evidenceValid,
    isSyntheticTraining: Boolean(input.isSyntheticTraining),
    ledgerReconciled,
    complianceResult: isRule14Active ? 'COMPLIANT' : 'NON_COMPLIANT',
  };
  return {
    code: 'RULE_14_RESERVE',
    titleKey: 'depReadyRule14Reserve',
    status: isRule14Active ? 'ACTIVE' : 'NEEDS_RECONCILIATION',
    observedValue: isRule14Active && statutoryInput
      ? `₹${formatPaiseValue(eligibleReservePaise)} ≥ 10% (₹${formatPaiseValue(requiredReservePaise)}) · Ref ${expectedRule14RefDate} · Reconciled`
      : missingInfo.filter((m) => !m.startsWith('Approved working-day calendar')).join(' | ') || missingInfo.join(' | '),
    requiredValue: `Effective approved input on ${businessDateIso}, ref date ${expectedRule14RefDate}, ≥ 10% unencumbered reserve (₹${formatPaiseValue(requiredReservePaise)}) & GL reconciliation`,
    explanation: 'Rule 14 of Nidhi Rules 2014 requires unencumbered term deposits of at least 10% of outstanding deposits on the last working day of the second preceding month.',
    missingInfo,
    effectiveOrSourceDate: actualRefDate,
    responsibleRole: isRule14Active ? 'NONE' : 'FINANCE',
    actionRoute: '/nidhi/app/compliance?tab=statutory',
    actionLabelKey: 'depActionReviewStatutory',
    rule14Details,
  };
}

export async function getDepositReadiness(actor: Actor, businessDateIso: string) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const tenantScope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE };
  const bDate = depositCalendarDay(businessDateIso);
  const periodKey = businessDateIso.slice(0, 7);
  const { matrix } = buildSandboxLedgerMatrixSummary();

  const [
    applicability,
    latestStatutoryInput,
    effectiveStatutoryInput,
    policyVersion,
    policyRevisions,
    legacyLimits,
    shareTerms,
    productVersions,
    retiredApprovals,
    bankAccountCount,
    openPeriod,
    openTellerSession,
    coaCount,
    withholdingPolicies,
    approvedCalendars,
  ] = await Promise.all([
    prisma.nidhiCompanyApplicabilityProfile.findFirst({
      where: {
        ...tenantScope,
        approvedAt: { not: null },
        effectiveFrom: { lte: bDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: bDate } }],
      },
      orderBy: { revision: 'desc' },
    }),
    prisma.nidhiStatutoryInput.findFirst({
      where: {
        ...tenantScope,
        approvedAt: { not: null },
        effectiveFrom: { lte: bDate },
        effectiveTo: { gte: bDate },
      },
      orderBy: [{ asOfDate: 'desc' }, { approvedAt: 'desc' }],
    }),
    prisma.nidhiStatutoryInput.findFirst({
      where: {
        ...tenantScope,
        approvedAt: { not: null },
        effectiveFrom: { lte: bDate },
        effectiveTo: { gte: bDate },
      },
      orderBy: { asOfDate: 'desc' },
    }),
    prisma.nidhiPolicyVersion.findFirst({
      where: {
        ...tenantScope,
        approval: { isNot: null },
        appliesFrom: { lte: bDate },
        appliesUntil: { gt: bDate },
      },
      orderBy: { appliesFrom: 'desc' },
      include: { approval: true },
    }),
    prisma.nidhiDepositPolicyRevision.findMany({
      where: tenantScope,
      orderBy: [{ revisionNumber: 'desc' }],
      take: 10,
    }),
    prisma.nidhiDepositLimits.findMany({
      where: tenantScope,
      orderBy: { approvedAt: 'desc' },
      take: 5,
    }),
    prisma.nidhiShareTerms.findFirst({
      where: { ...scope, approvedAt: { not: null } },
      orderBy: { revisionNumber: 'desc' },
    }),
    prisma.nidhiDepositProductVersion.findMany({
      where: scope,
      include: { product: true },
      orderBy: [{ effectiveFrom: 'desc' }, { revisionNumber: 'desc' }],
    }),
    prisma.accountingApproval.findMany({
      where: { tenantId: actor.tenantId, entityType: 'nidhi_deposit_product_retire', status: 'approved' },
      select: { entityId: true },
    }),
    prisma.bankAccount.count({ where: { ...scope, isActive: true } }),
    prisma.accountingPeriod.findUnique({
      where: { tenantId_appType_periodKey: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, periodKey } },
    }),
    prisma.nidhiTellerSession.findUnique({
      where: { tenantId_appType_branchId_businessDate: { ...scope, businessDate: bDate } },
      select: { id: true, status: true },
    }),
    prisma.account.count({
      where: {
        tenantId: actor.tenantId,
        isActive: true,
        deletedAt: null,
        code: { in: Object.values(matrix.accounts) },
      },
    }),
    prisma.nidhiWithholdingPolicy.findMany({
      where: tenantScope,
      orderBy: [{ approvedAt: 'desc' }, { appliesFrom: 'desc' }],
    }),
    prisma.nidhiWorkingDayCalendar.findMany({
      where: { ...tenantScope, status: 'APPROVED' },
      orderBy: [{ yearMonth: 'desc' }, { calendarVersion: 'desc' }],
      take: 24,
    }),
  ]);

  const retiredSet = new Set(retiredApprovals.map((r) => r.entityId));
  const activePolicyMatches = policyRevisions.filter(
    (r) => r.status === 'ACTIVE' && r.effectiveFrom <= bDate && r.effectiveTo > bDate,
  );
  const hasPolicyOverlap = activePolicyMatches.length > 1;
  const activePolicyRev =
    activePolicyMatches[0] ??
    policyRevisions.find((r) => r.status === 'SCHEDULED_FUTURE' && r.effectiveFrom <= bDate && r.effectiveTo > bDate);
  const pendingPolicyRev = policyRevisions.find((r) => r.status === 'SUBMITTED');
  const draftPolicyRev = policyRevisions.find((r) => ['DRAFT', 'RETURNED'].includes(r.status));
  const futurePolicyRev = policyRevisions.find((r) => r.status === 'SCHEDULED_FUTURE' && r.effectiveFrom > bDate);
  const legacyApprovedLimit = policyVersion
    ? legacyLimits.find((l) => l.policyVersionId === policyVersion.id && l.approvedAt)
    : undefined;

  const auditedNof =
    applicability?.auditedPaidUpCapital && applicability.auditedFreeReserves
      ? applicability.auditedPaidUpCapital
        .plus(applicability.auditedFreeReserves)
        .minus(applicability.accumulatedLosses ?? 0)
        .minus(applicability.intangibleAssets ?? 0)
      : null;

  const classifySchemeKind = (kind: 'FD' | 'RD'): {
    status: DepositReadinessStatus;
    observed: string;
    date: string | null;
    role: 'MAKER' | 'CHECKER' | 'NONE';
    pendingId: string | null;
  } => {
    const items = productVersions.filter((v) => v.product.kind === kind);
    const active = items.find(
      (v) => v.approvedAt && !retiredSet.has(v.id) && v.effectiveFrom <= bDate && v.effectiveTo > bDate,
    );
    if (active) {
      return {
        status: 'ACTIVE',
        observed: `${active.product.code} (${active.versionCode})`,
        date: active.effectiveFrom.toISOString().slice(0, 10),
        role: 'NONE',
        pendingId: null,
      };
    }
    const pending = items.find((v) => !v.approvedAt && v.status === 'SUBMITTED');
    if (pending) {
      return {
        status: 'PENDING_REVIEW',
        observed: `${pending.product.code} (${pending.versionCode})`,
        date: pending.effectiveFrom.toISOString().slice(0, 10),
        role: 'CHECKER',
        pendingId: pending.workflowRequestId ?? pending.id,
      };
    }
    const future = items.find((v) => v.approvedAt && !retiredSet.has(v.id) && v.effectiveFrom > bDate);
    if (future) {
      return {
        status: 'APPROVED_FUTURE',
        observed: `${future.product.code} (${future.versionCode})`,
        date: future.effectiveFrom.toISOString().slice(0, 10),
        role: 'NONE',
        pendingId: null,
      };
    }
    const draft = items.find((v) => !v.approvedAt && ['DRAFT', 'RETURNED'].includes(v.status));
    if (draft) {
      return {
        status: 'DRAFT',
        observed: `${draft.product.code} (${draft.versionCode})`,
        date: draft.effectiveFrom.toISOString().slice(0, 10),
        role: 'MAKER',
        pendingId: draft.id,
      };
    }
    const expired = items.find((v) => v.approvedAt && v.effectiveTo <= bDate);
    if (expired) {
      return {
        status: 'EXPIRED',
        observed: `${expired.product.code} (${expired.versionCode})`,
        date: expired.effectiveTo.toISOString().slice(0, 10),
        role: 'MAKER',
        pendingId: null,
      };
    }
    const retired = items.find((v) => retiredSet.has(v.id));
    if (retired) {
      return {
        status: 'RETIRED',
        observed: `${retired.product.code} (${retired.versionCode})`,
        date: retired.retiredAt?.toISOString().slice(0, 10) ?? null,
        role: 'MAKER',
        pendingId: null,
      };
    }
    return { status: 'MISSING', observed: '0 active', date: null, role: 'MAKER', pendingId: null };
  };

  const fdState = classifySchemeKind('FD');
  const rdState = classifySchemeKind('RD');

  const limitsStatus: DepositReadinessStatus =
    activePolicyRev || legacyApprovedLimit
      ? 'ACTIVE'
      : pendingPolicyRev
        ? 'PENDING_REVIEW'
        : futurePolicyRev
          ? 'APPROVED_FUTURE'
          : draftPolicyRev
            ? 'DRAFT'
            : 'MISSING';

  const statutoryInput = effectiveStatutoryInput ?? latestStatutoryInput;
  const calendarRes = deriveRule14ReferenceFromCalendars(
    businessDateIso,
    approvedCalendars.map((c) => ({
      id: c.id,
      yearMonth: c.yearMonth,
      calendarVersion: c.calendarVersion,
      lastWorkingDay: c.lastWorkingDay.toISOString().slice(0, 10),
      workingDays: Array.isArray(c.workingDaysJson) ? c.workingDaysJson.map(String) : [],
      rationale: c.rationale,
      effectiveFrom: c.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: c.effectiveTo ? c.effectiveTo.toISOString().slice(0, 10) : null,
      approvedAt: c.approvedAt?.toISOString() ?? null,
    })),
  );
  const expectedRule14RefDate =
    calendarRes.status === 'RESOLVED' && calendarRes.referenceDateIso
      ? calendarRes.referenceDateIso
      : computeRule14ReferenceDate(businessDateIso);
  const matchedCal = calendarRes.calendarId
    ? approvedCalendars.find((c) => c.id === calendarRes.calendarId) ?? null
    : null;
  const expectedRule14RefDt = depositCalendarDay(expectedRule14RefDate);
  const rule14Compliance = await prisma.$transaction(async (tx) => {
    const [currentDeposits, referenceDeposits] = await Promise.all([
      computeEffectiveDepositLiabilityInTx(tx, actor.tenantId, actor.appType, bDate),
      computeEffectiveDepositLiabilityInTx(tx, actor.tenantId, actor.appType, expectedRule14RefDt),
    ]);
    const ledgerCheck = await reconcileComplianceWithLedgerInTx(
      tx,
      actor.tenantId,
      actor.appType,
      bDate,
      expectedRule14RefDt,
      {
        currentDepositsOutstanding: currentDeposits,
        referenceDepositsOutstanding: referenceDeposits,
        loanPrincipalOutstanding: '0.00',
      },
      matrix,
    );
    return { currentDeposits, referenceDeposits, ledgerCheck };
  }, { maxWait: 10_000, timeout: 20_000 });

  const govRecords = (applicability?.governanceRecordsJson && typeof applicability.governanceRecordsJson === 'object'
    ? applicability.governanceRecordsJson
    : {}) as Record<string, unknown>;
  const approvedWorkingDays =
    matchedCal && Array.isArray(matchedCal.workingDaysJson)
      ? matchedCal.workingDaysJson.map(String)
      : Array.isArray(govRecords.approvedWorkingDays)
        ? govRecords.approvedWorkingDays.map(String)
        : null;

  const rule14Row = evaluateRule14ReadinessRow({
    businessDateIso,
    expectedRule14RefDate,
    approvedWorkingDays,
    isSyntheticTraining: Boolean(applicability?.isSyntheticTraining),
    statutoryInput: statutoryInput
      ? {
        effectiveFromIso: statutoryInput.effectiveFrom.toISOString().slice(0, 10),
        effectiveToIso: statutoryInput.effectiveTo.toISOString().slice(0, 10),
        approvedReserveReferenceDateIso: statutoryInput.approvedReserveReferenceDate?.toISOString().slice(0, 10) ?? null,
        eligibleUnencumberedReserve: statutoryInput.eligibleUnencumberedReserve.toFixed(2),
        evidenceHash: statutoryInput.evidenceHash,
        sourceDocumentRef: statutoryInput.sourceDocumentRef,
      }
      : null,
    referenceDeposits: rule14Compliance.referenceDeposits,
    ledgerReferenceDeposits: rule14Compliance.ledgerCheck.ledgerReferenceDepositsOutstanding,
    currentDeposits: rule14Compliance.currentDeposits,
    ledgerDeposits: rule14Compliance.ledgerCheck.ledgerDepositsOutstanding,
    depositDiscrepancy: rule14Compliance.ledgerCheck.depositDiscrepancy,
    historicalDepositDiscrepancy: rule14Compliance.ledgerCheck.historicalDepositDiscrepancy,
  });

  // Separate evaluation: Withholding Tax Policy
  const effectiveTaxPolicy = withholdingPolicies.find(
    (p) => Boolean(p.approvedAt) && p.appliesFrom <= bDate && p.appliesUntil >= bDate && Boolean(p.legislationRef?.trim()) && /^[a-f0-9]{64}$/i.test(p.evidenceHash),
  );
  const pendingTaxPolicy = withholdingPolicies.find((p) => !p.approvedAt);
  const expiredTaxPolicy = !effectiveTaxPolicy ? withholdingPolicies.find((p) => Boolean(p.approvedAt)) : undefined;
  const taxMissing: string[] = [];
  if (!effectiveTaxPolicy) {
    if (pendingTaxPolicy) taxMissing.push(`Withholding policy ${pendingTaxPolicy.policyCode} awaiting checker approval`);
    else if (expiredTaxPolicy) taxMissing.push(`Withholding policy ${expiredTaxPolicy.policyCode} outside effective window (${expiredTaxPolicy.appliesFrom.toISOString().slice(0, 10)}..${expiredTaxPolicy.appliesUntil.toISOString().slice(0, 10)})`);
    else taxMissing.push('No approved, effective withholding tax policy configured');
  }
  const taxRow: DepositReadinessRow = {
    code: 'WITHHOLDING_TAX_POLICY',
    titleKey: 'depReadyTaxPolicy',
    status: effectiveTaxPolicy ? 'ACTIVE' : pendingTaxPolicy ? 'PENDING_REVIEW' : expiredTaxPolicy ? 'EXPIRED' : 'NEEDS_RECONCILIATION',
    observedValue: effectiveTaxPolicy
      ? `${effectiveTaxPolicy.policyCode} (${Number(effectiveTaxPolicy.ratePct).toFixed(2)}% / no-PAN ${Number(effectiveTaxPolicy.missingPanRatePct).toFixed(2)}%)`
      : taxMissing[0] ?? 'Missing withholding policy',
    requiredValue: 'Approved, effective TDS withholding policy with legislation ref & evidence',
    explanation: 'Interest payouts and accruals require an approved, active withholding tax policy with PAN and missing-PAN rates.',
    missingInfo: taxMissing,
    effectiveOrSourceDate: effectiveTaxPolicy?.appliesFrom.toISOString().slice(0, 10) ?? null,
    responsibleRole: effectiveTaxPolicy ? 'NONE' : pendingTaxPolicy ? 'CHECKER' : 'FINANCE',
    actionRoute: '/nidhi/app/accounting',
    actionLabelKey: 'depActionReviewWithholding',
    pendingTaskId: pendingTaxPolicy?.id ?? null,
  };

  // Separate evaluation: Premature Closure Policies (Rule 13(6) default / opt-in Client Custom Slab)
  const activeProductVersions = productVersions.filter(
    (v) => Boolean(v.approvedAt) && !retiredSet.has(v.id) && v.effectiveFrom <= bDate && v.effectiveTo > bDate,
  );
  const closureIssues: string[] = [];
  let customSlabCount = 0;
  if (activeProductVersions.length === 0) {
    closureIssues.push('No active approved FD/RD scheme version to carry premature closure terms');
  } else {
    for (const v of activeProductVersions) {
      const terms = (v.terms && typeof v.terms === 'object' ? v.terms : {}) as Record<string, unknown>;
      const closureRef = String(terms.closurePolicyRef ?? '');
      const sp = (terms.settlementPolicy && typeof terms.settlementPolicy === 'object' ? terms.settlementPolicy : {}) as Record<string, unknown>;
      const pc = (sp.prematureClosure && typeof sp.prematureClosure === 'object' ? sp.prematureClosure : {}) as Record<string, unknown>;
      const policyMode = pc.policyMode === 'CLIENT_CUSTOM_SLAB' ? 'CLIENT_CUSTOM_SLAB' : 'STATUTORY_RULE_13_6';
      const minLock = Number(pc.minLockInMonths ?? 0);
      const noInt = Number(pc.noInterestBeforeMonths ?? 0);
      const pen = Number(pc.penaltyRateReductionPct ?? 0);
      const elapsedCount = Array.isArray(pc.elapsedRates) ? pc.elapsedRates.length : 0;
      if (!closureRef || closureRef.includes('review') || closureRef.includes('placeholder')) {
        closureIssues.push(`${v.product.code}: placeholder or missing closurePolicyRef`);
      }
      if (policyMode === 'CLIENT_CUSTOM_SLAB') {
        customSlabCount += 1;
        if (elapsedCount === 0) {
          closureIssues.push(`${v.product.code}: client custom slab requires at least one elapsed rate tier`);
        }
      } else if (minLock < 3 || noInt < 6 || pen < 2) {
        closureIssues.push(`${v.product.code}: Rule 13(6) requires lock-in >= 3m, no-interest < 6m, penalty >= 2.00%`);
      }
    }
  }
  const closureRow: DepositReadinessRow = {
    code: 'PREMATURE_CLOSURE_POLICY',
    titleKey: 'depReadyPrematureClosure',
    status: closureIssues.length === 0 ? 'ACTIVE' : 'NEEDS_RECONCILIATION',
    observedValue: closureIssues.length === 0
      ? customSlabCount > 0
        ? `${activeProductVersions.length} active scheme(s) (${customSlabCount} client custom slab — verify Rule 13(6) applicability)`
        : `${activeProductVersions.length} active scheme(s) Rule 13(6) compliant`
      : closureIssues.join(' | '),
    requiredValue: 'Approved Rule 13(6) premature closure schedule (>= 3m lock-in, >= 2% penalty) on active schemes',
    explanation: 'Premature deposit closures must enforce Rule 13(6) minimum lock-in, zero-interest period, and >= 2% rate penalty.',
    missingInfo: closureIssues,
    effectiveOrSourceDate: activeProductVersions[0]?.effectiveFrom.toISOString().slice(0, 10) ?? null,
    responsibleRole: closureIssues.length === 0 ? 'NONE' : 'MAKER',
    actionRoute: '/nidhi/app/deposits?tab=schemes&sub=builder',
    actionLabelKey: 'depActionReviewClosurePolicy',
  };

  // Separate evaluation: Customer Disclosure Templates (Rule 12)
  const disclosureIssues: string[] = [];
  if (!policyVersion) {
    disclosureIssues.push('No approved effective Nidhi policy version covering Rule 12 disclosures');
  }
  if (activeProductVersions.length === 0) {
    disclosureIssues.push('No active approved scheme with customer disclosure template ref');
  } else {
    for (const v of activeProductVersions) {
      const terms = (v.terms && typeof v.terms === 'object' ? v.terms : {}) as Record<string, unknown>;
      const discRef = String(terms.disclosureVersionRef ?? '');
      if (!discRef || discRef.includes('review') || discRef.includes('placeholder')) {
        disclosureIssues.push(`${v.product.code}: placeholder or missing disclosureVersionRef`);
      }
    }
  }
  const disclosureRow: DepositReadinessRow = {
    code: 'CUSTOMER_DISCLOSURE_TEMPLATES',
    titleKey: 'depReadyDisclosureTemplates',
    status: disclosureIssues.length === 0 ? 'ACTIVE' : 'NEEDS_RECONCILIATION',
    observedValue: disclosureIssues.length === 0
      ? `${activeProductVersions.length} active scheme(s) · Policy ${policyVersion?.versionCode ?? ''}`
      : disclosureIssues.join(' | '),
    requiredValue: 'Approved Rule 12 customer disclosure template references on active policy & schemes',
    explanation: 'Nidhi Rules 12 requires standardized customer disclosures to be accepted prior to deposit origination.',
    missingInfo: disclosureIssues,
    effectiveOrSourceDate: policyVersion?.appliesFrom.toISOString().slice(0, 10) ?? null,
    responsibleRole: disclosureIssues.length === 0 ? 'NONE' : policyVersion ? 'MAKER' : 'CHECKER',
    actionRoute: policyVersion ? '/nidhi/app/deposits?tab=schemes&sub=builder' : '/nidhi/app/compliance?tab=policies',
    actionLabelKey: 'depActionReviewDisclosures',
  };

  const applicabilityMissing: string[] = [];
  if (!applicability) applicabilityMissing.push('Missing approved NidhiCompanyApplicabilityProfile');
  else {
    if (!auditedNof || auditedNof.lte(0)) applicabilityMissing.push('Audited paid-up capital & free reserves required for NOF');
    if (!applicability.auditedStatementDate) applicabilityMissing.push('Audited statement date missing');
  }
  if (!policyVersion) applicabilityMissing.push('No approved effective NidhiPolicyVersion (N01-N13)');

  const applicabilityRow: DepositReadinessRow = {
    code: 'STATUTORY_APPLICABILITY',
    titleKey: 'depReadyStatutoryProfile',
    status: applicability && policyVersion && auditedNof && auditedNof.gt(0) ? 'ACTIVE' : applicability ? 'NEEDS_RECONCILIATION' : 'MISSING',
    observedValue: applicability
      ? `${applicability.legalName} · NOF ${auditedNof ? `₹${auditedNof.toFixed(2)}` : 'Missing'}${applicability.isSyntheticTraining ? ' (Synthetic Sandbox)' : ''}`
      : 'Missing approved profile',
    requiredValue: 'Approved WP29 applicability, audited NOF & active regulatory policy',
    explanation: 'Determines company cohort, legal declaration status, audited Net Owned Funds, and 20x deposit ceiling.',
    missingInfo: applicabilityMissing,
    effectiveOrSourceDate: applicability?.auditedStatementDate?.toISOString().slice(0, 10) ?? null,
    responsibleRole: applicabilityRowRole(applicabilityMissing.length, Boolean(applicability)),
    actionRoute: '/nidhi/app/compliance?tab=applicability',
    actionLabelKey: 'depActionReviewStatutory',
  };

  function applicabilityRowRole(missingCount: number, hasProfile: boolean): 'FINANCE' | 'MAKER' | 'NONE' {
    if (missingCount === 0) return 'NONE';
    return hasProfile ? 'FINANCE' : 'MAKER';
  }

  const limitsMissing: string[] = [];
  if (hasPolicyOverlap) {
    limitsMissing.push(`Overlapping active deposit policy revisions (${activePolicyMatches.map((r) => `v${r.revisionNumber}`).join(', ')}) cover ${businessDateIso}`);
  } else if (limitsStatus !== 'ACTIVE') {
    limitsMissing.push(pendingPolicyRev ? `Revision v${pendingPolicyRev.revisionNumber} pending checker approval` : 'No active approved deposit policy limits revision');
  }
  const limitsRow: DepositReadinessRow = {
    code: 'DEPOSIT_POLICY_LIMITS',
    titleKey: 'depReadyPolicyLimits',
    status: hasPolicyOverlap ? 'NEEDS_RECONCILIATION' : limitsStatus,
    observedValue: hasPolicyOverlap
      ? `Overlap: ${activePolicyMatches.map((r) => `v${r.revisionNumber}`).join(', ')}`
      : activePolicyRev
      ? `v${activePolicyRev.revisionNumber}: FD ${activePolicyRev.minimumFdMonths}–${activePolicyRev.maximumMonths}m, Max ${Number(activePolicyRev.maximumRate).toFixed(2)}%`
      : legacyApprovedLimit
        ? `FD ${legacyApprovedLimit.minimumFdMonths}–${legacyApprovedLimit.maximumMonths}m, Max ${Number(legacyApprovedLimit.maximumRate).toFixed(2)}%`
        : pendingPolicyRev
          ? `v${pendingPolicyRev.revisionNumber} pending review`
          : draftPolicyRev
            ? `v${draftPolicyRev.revisionNumber} draft`
            : 'Not configured',
    requiredValue: 'Approved company rate, tenure & liability cap',
    explanation: 'Company-wide FD/RD tenure bounds, maximum rate ceiling, and total deposit liability cap.',
    missingInfo: limitsMissing,
    effectiveOrSourceDate: activePolicyRev?.effectiveFrom.toISOString().slice(0, 10) ?? null,
    responsibleRole: pendingPolicyRev ? 'CHECKER' : (activePolicyRev || legacyApprovedLimit) ? 'NONE' : 'MAKER',
    actionRoute: '/nidhi/app/deposits?tab=schemes&sub=policy',
    actionLabelKey: pendingPolicyRev ? 'depActionReviewPolicy' : 'depActionConfigurePolicy',
    pendingTaskId: pendingPolicyRev?.workflowRequestId ?? null,
  };

  const shareRow: DepositReadinessRow = {
    code: 'SHARE_ELIGIBILITY',
    titleKey: 'depReadyShareTerms',
    status: shareTerms ? 'ACTIVE' : 'MISSING',
    observedValue: shareTerms
      ? `FD ${shareTerms.minimumFdShares} / RD ${shareTerms.minimumRdShares} shares`
      : 'Not configured',
    requiredValue: 'Rule 7 minimum qualifying shares (FD >= 10, RD >= 1)',
    explanation: 'Members must hold qualifying paid-up shares under Rule 7 before opening FD or RD accounts.',
    missingInfo: shareTerms ? [] : ['Approved share eligibility terms missing'],
    effectiveOrSourceDate: shareTerms?.approvedAt?.toISOString().slice(0, 10) ?? null,
    responsibleRole: shareTerms ? 'NONE' : 'MAKER',
    actionRoute: '/nidhi/app/shares',
    actionLabelKey: 'depActionReviewShares',
  };

  const bankLedgerMissing: string[] = [];
  if (bankAccountCount === 0) bankLedgerMissing.push('Active bank account missing');
  if (openPeriod?.status !== 'open') bankLedgerMissing.push(`Accounting period ${periodKey} is ${openPeriod?.status ?? 'missing'}`);
  if (coaCount < Object.keys(matrix.accounts).length) bankLedgerMissing.push(`Chart of Accounts incomplete (${coaCount}/${Object.keys(matrix.accounts).length})`);
  const bankLedgerRow: DepositReadinessRow = {
    code: 'BANK_TELLER_LEDGER',
    titleKey: 'depReadyBankLedger',
    status: bankAccountCount > 0 && openPeriod?.status === 'open' && coaCount === Object.keys(matrix.accounts).length
      ? 'ACTIVE'
      : 'NEEDS_RECONCILIATION',
    observedValue: `Bank ${bankAccountCount}, COA ${coaCount}/${Object.keys(matrix.accounts).length}, Period ${openPeriod?.status ?? 'missing'}, Teller ${openTellerSession?.status ?? 'none'}`,
    requiredValue: 'Active bank account, full COA & open period',
    explanation: 'Balanced double-entry posting requires active settlement bank accounts, complete Nidhi COA, and an open accounting period.',
    missingInfo: bankLedgerMissing,
    effectiveOrSourceDate: businessDateIso,
    responsibleRole: bankLedgerMissing.length === 0 ? 'NONE' : 'FINANCE',
    actionRoute: '/nidhi/app/accounting',
    actionLabelKey: 'depActionReviewAccounting',
  };

  const rows: DepositReadinessRow[] = [
    applicabilityRow,
    rule14Row,
    limitsRow,
    shareRow,
    {
      code: 'FD_SCHEME',
      titleKey: 'depReadyFdScheme',
      status: fdState.status,
      observedValue: fdState.observed,
      requiredValue: 'At least 1 active published FD scheme',
      explanation: 'At least one approved, effective Fixed Deposit scheme with verified rate bands and maturity terms.',
      missingInfo: fdState.status === 'ACTIVE' ? [] : [`FD scheme status: ${fdState.status}`],
      effectiveOrSourceDate: fdState.date,
      responsibleRole: fdState.role,
      actionRoute: fdState.status === 'PENDING_REVIEW'
        ? `/nidhi/app/deposits?tab=schemes&sub=review&versionId=${encodeURIComponent(fdState.pendingId ?? '')}`
        : '/nidhi/app/deposits?tab=schemes&sub=builder&kind=FD',
      actionLabelKey: fdState.status === 'PENDING_REVIEW' ? 'depActionReviewScheme' : 'depActionCreateFdScheme',
      pendingTaskId: fdState.pendingId,
    },
    {
      code: 'RD_SCHEME',
      titleKey: 'depReadyRdScheme',
      status: rdState.status,
      observedValue: rdState.observed,
      requiredValue: 'At least 1 active published RD scheme',
      explanation: 'At least one approved, effective Recurring Deposit scheme with verified installment terms.',
      missingInfo: rdState.status === 'ACTIVE' ? [] : [`RD scheme status: ${rdState.status}`],
      effectiveOrSourceDate: rdState.date,
      responsibleRole: rdState.role,
      actionRoute: rdState.status === 'PENDING_REVIEW'
        ? `/nidhi/app/deposits?tab=schemes&sub=review&versionId=${encodeURIComponent(rdState.pendingId ?? '')}`
        : '/nidhi/app/deposits?tab=schemes&sub=builder&kind=RD',
      actionLabelKey: rdState.status === 'PENDING_REVIEW' ? 'depActionReviewScheme' : 'depActionCreateRdScheme',
      pendingTaskId: rdState.pendingId,
    },
    bankLedgerRow,
    taxRow,
    closureRow,
    disclosureRow,
  ];

  const fdConfigReady = fdState.status === 'ACTIVE' && limitsStatus === 'ACTIVE';
  const rdConfigReady = rdState.status === 'ACTIVE' && limitsStatus === 'ACTIVE';
  const commonEligibilityRows = [applicabilityRow, rule14Row, limitsRow, shareRow, bankLedgerRow, closureRow, disclosureRow];
  const fdBlockingReasons = [
    ...(fdState.status === 'ACTIVE' ? [] : [`FD_SCHEME:${fdState.status}`]),
    ...commonEligibilityRows.filter((r) => r.status !== 'ACTIVE').map((r) => `${r.code}:${r.status}`),
  ];
  const rdBlockingReasons = [
    ...(rdState.status === 'ACTIVE' ? [] : [`RD_SCHEME:${rdState.status}`]),
    ...commonEligibilityRows.filter((r) => r.status !== 'ACTIVE').map((r) => `${r.code}:${r.status}`),
  ];
  const isSyntheticData = Boolean(
    applicability?.isSyntheticTraining
    || statutoryInput?.sourceDocumentRef?.toUpperCase().includes('SANDBOX'),
  );
  const statutoryReady = applicabilityRow.status === 'ACTIVE' && rule14Row.status === 'ACTIVE' && limitsRow.status === 'ACTIVE' && shareRow.status === 'ACTIVE';
  const productionBlockingReasons = [
    'PRODUCTION_FINANCIAL_EXECUTION_DISABLED',
    ...(isSyntheticData ? ['SYNTHETIC_TRAINING_FIXTURE_PRESENT'] : []),
    ...rows.filter((r) => r.status !== 'ACTIVE').map((r) => `${r.code}:${r.status}`),
  ];

  return {
    businessDate: businessDateIso,
    sandboxOnlyCertificationNotice: true as const,
    fdConfigReady,
    rdConfigReady,
    fdReady: fdBlockingReasons.length === 0,
    rdReady: rdBlockingReasons.length === 0,
    auditedNof: auditedNof ? auditedNof.toFixed(2) : null,
    statutoryMaxDepositCap: auditedNof ? auditedNof.times(20).toFixed(2) : null,
    externalRateCapPct: applicability?.externalDepositRateCapPct?.toFixed(2) ?? null,
    assessments: {
      sandboxConfiguration: {
        ready: fdConfigReady && rdConfigReady && bankLedgerRow.status === 'ACTIVE',
        syntheticAllowed: true as const,
        isSyntheticData,
        blockingReasons: [
          ...(!fdConfigReady ? ['FD_CONFIG_INCOMPLETE'] : []),
          ...(!rdConfigReady ? ['RD_CONFIG_INCOMPLETE'] : []),
          ...(bankLedgerRow.status !== 'ACTIVE' ? ['BANK_TELLER_LEDGER_INCOMPLETE'] : []),
        ],
      },
      statutoryCompliance: {
        ready: statutoryReady,
        isSyntheticData,
        blockingReasons: [applicabilityRow, rule14Row, limitsRow, shareRow]
          .filter((r) => r.status !== 'ACTIVE')
          .map((r) => `${r.code}:${r.status}`),
      },
      productAvailability: {
        fdReady: fdBlockingReasons.length === 0,
        rdReady: rdBlockingReasons.length === 0,
        fdConfigReady,
        rdConfigReady,
        fdBlockingReasons,
        rdBlockingReasons,
      },
      financialExecutionAuthorization: {
        sandboxAuthorized: fdBlockingReasons.length === 0 || rdBlockingReasons.length === 0,
        productionAuthorized: false as const,
        reason: 'Sandbox-only financial execution enabled; production financial execution strictly disabled.',
      },
      productionRelease: {
        ready: false as const,
        syntheticBlocked: isSyntheticData,
        blockingReasons: productionBlockingReasons,
      },
    },
    rows,
  };
}
