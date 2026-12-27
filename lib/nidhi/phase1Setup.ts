import 'server-only';

import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import prisma from '@/lib/db';
import { formatBusinessDate } from '@/lib/businessTime';
import { notifyApprovers } from '@/lib/notify/approvers';
import {
  isNidhiDemoViewerInTx,
  resolveNidhiProfessionalDesignationsInTx,
  resolveNidhiStaffAuthoritiesInTx,
} from './authority';
import { isProductionFinancialExecutionEnabled } from './execution/router';
import { getNidhiEdition, isNidhiSandboxRuntimeAllowed, isNidhiStaffScope, NIDHI_APP_TYPE } from './edition';
import { computeCompanyDepositsAsOfDateInTx } from './companyDepositAsOf';
import { getCompanyOperatingStatus } from './orgLifecycle';
import {
  computeDepositCapacityPaise,
  computeNofBreakdownPaise,
  computePhase1ReadinessProjection,
  deriveRule14ReferenceFromCalendars,
  evaluateReserveInvestmentSchedule,
  evaluateRule14ReserveOutcome,
  normalizeRegistrationIdentifier,
  type Phase1ApprovalStatus,
  type Phase1TriState,
  type RawReserveInvestmentInput,
  validateLegalIdentityDraftFields,
} from './phase1Calculators';
import type { NidhiPolicyActor } from './policyStore';
import { formatPaise, parsePaise, resolveCohortFromIncorporationDate } from './regulatory/clauseEvaluators';
import { getSourceCompletenessReport } from './regulatory/sourceLibrary';
import { resolveSourceCategory } from './regulatorySourceCatalogue';

type DbLike = PrismaClient | Prisma.TransactionClient;

export type Phase1DirectorInput = {
  fullName: string;
  role: 'DIRECTOR' | 'MANAGING_DIRECTOR' | 'AUTHORIZED_SIGNATORY' | 'COMPANY_SECRETARY';
  dinOrRef: string;
  appointedOn: string;
  evidenceArtifactId?: string | null;
};

export type Phase1EvidenceLink = {
  purpose: 'INCORPORATION_CERTIFICATE' | 'MOA_AOA' | 'REGISTERED_OFFICE' | 'BOARD_AUTHORITY' | 'DECLARATION_NDH4';
  label: string;
  artifactId: string;
  checksumSha256?: string | null;
};

const REQUIRED_LEGAL_PURPOSES: readonly Phase1EvidenceLink['purpose'][] = [
  'INCORPORATION_CERTIFICATE',
  'MOA_AOA',
  'REGISTERED_OFFICE',
  'BOARD_AUTHORITY',
];

const PLACEHOLDER_HEX_RE = /^([a-f0-9])\1{63}$/i;

function canonicalHash(value: unknown): string {
  const sortDeep = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(sortDeep);
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.keys(node as Record<string, unknown>)
          .sort()
          .map((k) => [k, sortDeep((node as Record<string, unknown>)[k])]),
      );
    }
    return node;
  };
  return createHash('sha256').update(JSON.stringify(sortDeep(value))).digest('hex');
}

function asIsoDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

async function assertActorContext(
  db: DbLike,
  actor: NidhiPolicyActor,
  requirement: 'read' | 'make' | 'check' | 'admin_or_make',
) {
  const edition = getNidhiEdition();
  if (!edition || !isNidhiSandboxRuntimeAllowed() || !isNidhiStaffScope(edition, actor)) {
    throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  }
  const [user, authority, viewer] = await Promise.all([
    db.user.findFirst({
      where: {
        id: actor.userId,
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        status: 'active',
        deletedAt: null,
        tenant: { status: 'active', deletedAt: null },
      },
      select: { id: true, name: true, username: true, role: true, branchId: true },
    }),
    resolveNidhiStaffAuthoritiesInTx(db as Prisma.TransactionClient, actor),
    isNidhiDemoViewerInTx(db as Prisma.TransactionClient, actor.tenantId, actor.userId),
  ]);

  if (!user) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  if (requirement !== 'read' && viewer) {
    throw new Error('NIDHI_DEMO_READ_ONLY');
  }
  if (requirement === 'make' && authority.reviewerRole !== 'maker') {
    throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  }
  if (requirement === 'check' && authority.reviewerRole !== 'checker') {
    throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  }
  if (
    requirement === 'admin_or_make' &&
    authority.reviewerRole !== 'maker' &&
    user.role !== 'superadmin'
  ) {
    throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  }

  return {
    edition,
    user,
    reviewerRole: viewer ? null : authority.reviewerRole,
    isReadOnlyViewer: viewer,
  };
}

async function verifyTenantEvidenceArtifactsInTx(
  tx: DbLike,
  tenantId: string,
  artifactIds: readonly string[],
) {
  const cleanIds = Array.from(new Set(artifactIds.map((id) => id.trim()).filter(Boolean)));
  if (cleanIds.length === 0) return [];
  const rows = await tx.nidhiEncryptedEvidence.findMany({
    where: {
      tenantId,
      appType: NIDHI_APP_TYPE,
      id: { in: cleanIds },
    },
    select: {
      id: true,
      category: true,
      subjectRef: true,
      revision: true,
      checksumSha256: true,
      sizeBytes: true,
      mimeType: true,
      legalHold: true,
      createdAt: true,
    },
  });
  if (rows.length !== cleanIds.length) {
    throw new Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
  }
  for (const row of rows) {
    if (row.sizeBytes <= 0 || PLACEHOLDER_HEX_RE.test(row.checksumSha256)) {
      throw new Error('NIDHI_EVIDENCE_INTEGRITY_FAILED');
    }
  }
  return rows;
}

export async function saveLegalIdentityDraft(
  actor: NidhiPolicyActor,
  input: {
    revisionId?: string | null;
    legalName: string;
    registrationType: 'CIN' | 'REG_NO';
    registrationNumber: string;
    incorporationDate: string;
    registeredAddress: string;
    registeredState: string;
    registeredDistrict: string;
    registeredPin: string;
    fiscalYearStartMonth: number;
    timezone: string;
    supportEmail?: string | null;
    supportPhone?: string | null;
    directors: Phase1DirectorInput[];
    evidenceLinks: Phase1EvidenceLink[];
    effectiveFrom?: string | null;
  },
) {
  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'admin_or_make');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;

    const regCheck = normalizeRegistrationIdentifier(input.registrationNumber, input.registrationType);
    const artifactIds = [
      ...input.evidenceLinks.map((e) => e.artifactId),
      ...input.directors.map((d) => d.evidenceArtifactId).filter((v): v is string => Boolean(v)),
    ];
    const verifiedArtifacts = await verifyTenantEvidenceArtifactsInTx(tx, actor.tenantId, artifactIds);
    const shaById = new Map(verifiedArtifacts.map((a) => [a.id, a.checksumSha256]));
    const normalizedLinks = input.evidenceLinks.map((l) => ({
      ...l,
      checksumSha256: shaById.get(l.artifactId) ?? l.checksumSha256 ?? null,
    }));

    if (input.revisionId) {
      const existing = await tx.nidhiCompanyLegalRevision.findFirst({
        where: { id: input.revisionId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      });
      if (!existing) throw new Error('NIDHI_COMPANY_REVISION_NOT_FOUND');
      if (existing.status === 'DRAFT' && existing.makerId === actor.userId) {
        const updated = await tx.nidhiCompanyLegalRevision.update({
          where: { id: existing.id },
          data: {
            legalName: input.legalName.trim(),
            registrationType: input.registrationType,
            registrationNumber: input.registrationNumber.trim(),
            registrationNumberNormalized: regCheck.normalized,
            incorporationDate: new Date(`${input.incorporationDate}T00:00:00.000Z`),
            registeredAddress: input.registeredAddress.trim(),
            registeredState: input.registeredState.trim(),
            registeredDistrict: input.registeredDistrict.trim(),
            registeredPin: input.registeredPin.trim(),
            fiscalYearStartMonth: Math.trunc(input.fiscalYearStartMonth),
            timezone: input.timezone.trim(),
            supportEmail: input.supportEmail?.trim().toLowerCase() || null,
            supportPhone: input.supportPhone?.trim() || null,
            directorsJson: input.directors as unknown as Prisma.InputJsonValue,
            evidenceLinksJson: normalizedLinks as unknown as Prisma.InputJsonValue,
            effectiveFrom: input.effectiveFrom ? new Date(`${input.effectiveFrom}T00:00:00.000Z`) : null,
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId: actor.tenantId,
            userId: actor.userId,
            action: 'nidhi_legal_identity_draft_updated',
            entityType: 'NidhiCompanyLegalRevision',
            entityId: updated.id,
            newValue: JSON.stringify({ revisionNumber: updated.revisionNumber, registrationNumber: updated.registrationNumberNormalized }),
          },
        });
        return updated;
      }
      if (existing.status === 'SUBMITTED' || existing.approvedAt) {
        throw new Error('NIDHI_LEGAL_REVISION_IMMUTABLE');
      }
    }

    const latest = await tx.nidhiCompanyLegalRevision.findFirst({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: { revisionNumber: 'desc' },
      select: { id: true, revisionNumber: true, status: true },
    });
    const nextRevisionNumber = (latest?.revisionNumber ?? 0) + 1;

    const created = await tx.nidhiCompanyLegalRevision.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        revisionNumber: nextRevisionNumber,
        status: 'DRAFT',
        legalName: input.legalName.trim(),
        registrationType: input.registrationType,
        registrationNumber: input.registrationNumber.trim(),
        registrationNumberNormalized: regCheck.normalized,
        incorporationDate: new Date(`${input.incorporationDate}T00:00:00.000Z`),
        registeredAddress: input.registeredAddress.trim(),
        registeredState: input.registeredState.trim(),
        registeredDistrict: input.registeredDistrict.trim(),
        registeredPin: input.registeredPin.trim(),
        fiscalYearStartMonth: Math.trunc(input.fiscalYearStartMonth),
        timezone: input.timezone.trim(),
        supportEmail: input.supportEmail?.trim().toLowerCase() || null,
        supportPhone: input.supportPhone?.trim() || null,
        directorsJson: input.directors as unknown as Prisma.InputJsonValue,
        evidenceLinksJson: normalizedLinks as unknown as Prisma.InputJsonValue,
        effectiveFrom: input.effectiveFrom ? new Date(`${input.effectiveFrom}T00:00:00.000Z`) : null,
        priorRevisionId: latest?.id ?? null,
        makerId: actor.userId,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_legal_identity_draft_created',
        entityType: 'NidhiCompanyLegalRevision',
        entityId: created.id,
        newValue: JSON.stringify({ revisionNumber: created.revisionNumber, registrationNumber: created.registrationNumberNormalized }),
      },
    });
    return created;
  });
}

export async function submitLegalIdentityRevision(
  actor: NidhiPolicyActor,
  revisionId: string,
  businessDateIso = formatBusinessDate(new Date()),
) {
  const result = await prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'admin_or_make');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;

    const rev = await tx.nidhiCompanyLegalRevision.findFirst({
      where: { id: revisionId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!rev) throw new Error('NIDHI_COMPANY_REVISION_NOT_FOUND');
    if (rev.status !== 'DRAFT') throw new Error('NIDHI_LEGAL_REVISION_STATE_INVALID');
    if (rev.makerId !== actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');

    const validation = validateLegalIdentityDraftFields({
      legalName: rev.legalName,
      registrationType: (rev.registrationType as 'CIN' | 'REG_NO') ?? 'CIN',
      registrationNumber: rev.registrationNumber,
      incorporationDate: asIsoDate(rev.incorporationDate) ?? '',
      registeredAddress: rev.registeredAddress,
      registeredState: rev.registeredState,
      registeredDistrict: rev.registeredDistrict,
      registeredPin: rev.registeredPin,
      fiscalYearStartMonth: rev.fiscalYearStartMonth,
      timezone: rev.timezone,
      supportEmail: rev.supportEmail,
      supportPhone: rev.supportPhone,
      businessDateIso,
    });
    if (!validation.valid) {
      throw new Error(`NIDHI_LEGAL_IDENTITY_INVALID:${validation.errors[0]}`);
    }

    const directors = Array.isArray(rev.directorsJson) ? (rev.directorsJson as Phase1DirectorInput[]) : [];
    const links = Array.isArray(rev.evidenceLinksJson) ? (rev.evidenceLinksJson as Phase1EvidenceLink[]) : [];
    if (directors.length === 0) {
      throw new Error('NIDHI_DIRECTORS_REQUIRED');
    }
    const missingPurposes = REQUIRED_LEGAL_PURPOSES.filter(
      (p) => !links.some((l) => l.purpose === p && l.artifactId?.trim()),
    );
    if (missingPurposes.length > 0) {
      throw new Error(`NIDHI_LEGAL_EVIDENCE_MISSING:${missingPurposes[0]}`);
    }

    await verifyTenantEvidenceArtifactsInTx(
      tx,
      actor.tenantId,
      links.map((l) => l.artifactId),
    );

    // Enforce global normalized registration uniqueness across tenants
    const conflictRegistry = await tx.nidhiRegistrationIdentifierRegistry.findFirst({
      where: {
        registrationNumberNormalized: validation.normalizedRegistrationNumber,
        NOT: { tenantId: actor.tenantId },
      },
      select: { tenantId: true },
    });
    if (conflictRegistry) {
      throw new Error('NIDHI_REG_NUMBER_DUPLICATE');
    }
    const legacyProfiles = await tx.appSetting.findMany({
      where: { key: 'nidhi_company_profile', NOT: { tenantId: actor.tenantId } },
      select: { value: true },
    });
    for (const row of legacyProfiles) {
      try {
        const parsed = JSON.parse(row.value) as { registrationNumber?: string };
        if (
          parsed.registrationNumber &&
          normalizeRegistrationIdentifier(parsed.registrationNumber, 'REG_NO').normalized ===
          validation.normalizedRegistrationNumber
        ) {
          throw new Error('NIDHI_REG_NUMBER_DUPLICATE');
        }
      } catch (err) {
        if (err instanceof Error && err.message === 'NIDHI_REG_NUMBER_DUPLICATE') throw err;
      }
    }

    await tx.nidhiRegistrationIdentifierRegistry.upsert({
      where: { tenantId_appType: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE } },
      update: {
        registrationNumberNormalized: validation.normalizedRegistrationNumber,
        legalRevisionId: rev.id,
      },
      create: {
        appType: NIDHI_APP_TYPE,
        tenantId: actor.tenantId,
        registrationNumberNormalized: validation.normalizedRegistrationNumber,
        legalRevisionId: rev.id,
      },
    });

    const payloadSnapshot = {
      revisionNumber: rev.revisionNumber,
      legalName: rev.legalName,
      registrationType: rev.registrationType,
      registrationNumber: validation.normalizedRegistrationNumber,
      incorporationDate: asIsoDate(rev.incorporationDate),
      registeredAddress: rev.registeredAddress,
      registeredState: rev.registeredState,
      registeredDistrict: rev.registeredDistrict,
      registeredPin: rev.registeredPin,
      fiscalYearStartMonth: rev.fiscalYearStartMonth,
      timezone: rev.timezone,
      supportEmail: rev.supportEmail,
      supportPhone: rev.supportPhone,
      directors,
      evidenceLinks: links,
    };
    const payloadHash = canonicalHash(payloadSnapshot);

    const wfReq = await tx.nidhiWorkflowRequest.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        operationKind: 'companyLegalIdentity',
        businessRef: `LEGAL-REV-${rev.revisionNumber}`,
        subjectRef: rev.id,
        subjectLabel: `${rev.legalName} (${validation.normalizedRegistrationNumber})`,
        stage: 'SUBMITTED',
        executionStatus: 'NOT_STARTED',
        revision: rev.revisionNumber,
        payloadHash,
        payloadJson: payloadSnapshot as unknown as Prisma.InputJsonValue,
        checksJson: [] as unknown as Prisma.InputJsonValue,
        evidenceArtifactIds: links.map((l) => l.artifactId) as unknown as Prisma.InputJsonValue,
        makerId: actor.userId,
        correlationId: `ph1-legal-${rev.id}`,
        submittedAt: new Date(),
      },
    });

    await tx.nidhiWorkflowRevision.create({
      data: {
        requestId: wfReq.id,
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        revision: rev.revisionNumber,
        eventType: 'SUBMITTED',
        actorId: actor.userId,
        actorRole: actor.role,
        payloadHash,
        snapshotJson: payloadSnapshot as unknown as Prisma.InputJsonValue,
      },
    });

    const approval = await tx.approvalRequest.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        requestType: 'nidhi_company_legal_rev',
        entityType: 'NidhiCompanyLegalRevision',
        entityId: rev.id,
        status: 'pending',
        requestedById: actor.userId,
        requestedChanges: JSON.stringify({
          revisionNumber: rev.revisionNumber,
          legalName: rev.legalName,
          registrationNumber: validation.normalizedRegistrationNumber,
        }),
        reason: `Phase 1 Legal Identity Rev ${rev.revisionNumber}: ${rev.legalName} (${validation.normalizedRegistrationNumber})`,
      },
    });

    const submitted = await tx.nidhiCompanyLegalRevision.update({
      where: { id: rev.id },
      data: {
        status: 'SUBMITTED',
        registrationNumberNormalized: validation.normalizedRegistrationNumber,
        workflowRequestId: wfReq.id,
        submittedAt: new Date(),
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_legal_identity_submitted',
        entityType: 'NidhiCompanyLegalRevision',
        entityId: submitted.id,
        newValue: JSON.stringify({ workflowRequestId: wfReq.id, approvalId: approval.id, payloadHash }),
      },
    });

    return { submitted, approvalId: approval.id, workflowRequestId: wfReq.id };
  });

  await notifyApprovers({
    tenantId: actor.tenantId,
    appType: NIDHI_APP_TYPE,
    branchId: actor.branchId,
    requesterBranchId: actor.branchId,
    requesterRole: actor.role,
    type: 'nidhi_company_legal_rev',
    title: `Review Legal Identity Rev ${result.submitted.revisionNumber}`,
    message: `${result.submitted.legalName} (${result.submitted.registrationNumberNormalized}) awaits independent Checker review.`,
    link: `/nidhi/app/company/setup?section=legal&screen=P1-S03`,
    data: { approvalId: result.approvalId, actionable: 'true' },
  });

  return result;
}

export async function reviewLegalIdentityRevision(
  actor: NidhiPolicyActor,
  input: {
    revisionId: string;
    expectedRevisionNumber: number;
    action: 'APPROVE' | 'RETURN' | 'REJECT';
    notes: string;
  },
) {
  if (input.notes.trim().length < 5) {
    throw new Error('NIDHI_REVIEW_NOTES_REQUIRED');
  }

  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'check');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;

    const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM nidhi_company_legal_revisions
      WHERE id = ${input.revisionId} AND tenant_id = ${actor.tenantId} AND app_type = ${NIDHI_APP_TYPE}
      FOR UPDATE
    `;
    if (lockedRows.length === 0) throw new Error('NIDHI_COMPANY_REVISION_NOT_FOUND');

    const rev = await tx.nidhiCompanyLegalRevision.findFirst({
      where: { id: input.revisionId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!rev) throw new Error('NIDHI_COMPANY_REVISION_NOT_FOUND');
    if (rev.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (rev.status !== 'SUBMITTED') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    if (rev.revisionNumber !== input.expectedRevisionNumber) {
      throw new Error('NIDHI_WORKFLOW_REVISION_CONFLICT');
    }

    const now = new Date();
    const links = Array.isArray(rev.evidenceLinksJson) ? (rev.evidenceLinksJson as Phase1EvidenceLink[]) : [];
    await verifyTenantEvidenceArtifactsInTx(
      tx,
      actor.tenantId,
      links.map((l) => l.artifactId),
    );

    const nextStatus = input.action === 'APPROVE' ? 'APPROVED' : input.action === 'RETURN' ? 'RETURNED' : 'REJECTED';
    const effectiveFromDt = rev.effectiveFrom ?? new Date(`${formatBusinessDate(now)}T00:00:00.000Z`);

    if (input.action === 'APPROVE') {
      await tx.nidhiCompanyLegalRevision.updateMany({
        where: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          status: 'APPROVED',
          id: { not: rev.id },
          effectiveTo: null,
        },
        data: { effectiveTo: effectiveFromDt },
      });

      const canonicalProfile = {
        legalName: rev.legalName,
        registrationNumber: rev.registrationNumber,
        incorporationDate: asIsoDate(rev.incorporationDate),
        address: `${rev.registeredAddress}, ${rev.registeredDistrict}, ${rev.registeredState} - ${rev.registeredPin}`,
        supportEmail: rev.supportEmail ?? '',
        supportPhone: rev.supportPhone ?? '',
        timezone: rev.timezone,
        fiscalYearStartMonth: rev.fiscalYearStartMonth,
        legalRevisionId: rev.id,
        revisionNumber: rev.revisionNumber,
        approvedAt: now.toISOString(),
        approvedById: actor.userId,
      };

      await tx.tenant.update({
        where: { id: actor.tenantId },
        data: { name: rev.legalName },
      });
      await tx.appSetting.upsert({
        where: { tenantId_key: { tenantId: actor.tenantId, key: 'nidhi_company_profile' } },
        update: { value: JSON.stringify(canonicalProfile), group: 'nidhi_company' },
        create: {
          tenantId: actor.tenantId,
          key: 'nidhi_company_profile',
          value: JSON.stringify(canonicalProfile),
          group: 'nidhi_company',
        },
      });
    }

    const updated = await tx.nidhiCompanyLegalRevision.update({
      where: { id: rev.id },
      data: {
        status: nextStatus,
        checkerId: actor.userId,
        reviewedAt: now,
        ...(input.action === 'APPROVE'
          ? { approvedAt: now, effectiveFrom: effectiveFromDt, reviewNotes: input.notes.trim() }
          : input.action === 'RETURN'
            ? { returnReason: input.notes.trim() }
            : { reviewNotes: input.notes.trim() }),
      },
    });

    if (rev.workflowRequestId) {
      await tx.nidhiWorkflowRequest.update({
        where: { id: rev.workflowRequestId },
        data: {
          stage: nextStatus,
          checkerId: actor.userId,
          reviewedAt: now,
          ...(input.action === 'RETURN' ? { returnReason: input.notes.trim() } : { reviewNotes: input.notes.trim() }),
        },
      });
      await tx.nidhiWorkflowRevision.create({
        data: {
          requestId: rev.workflowRequestId,
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: actor.branchId,
          revision: rev.revisionNumber,
          eventType: nextStatus,
          actorId: actor.userId,
          actorRole: actor.role,
          payloadHash: canonicalHash({ id: rev.id, nextStatus, notes: input.notes.trim() }),
          snapshotJson: { action: input.action, notes: input.notes.trim() },
          notes: input.notes.trim(),
        },
      });
    }

    await tx.approvalRequest.updateMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        entityType: 'NidhiCompanyLegalRevision',
        entityId: rev.id,
        status: 'pending',
      },
      data: {
        status: input.action === 'APPROVE' ? 'approved' : 'rejected',
        reviewedById: actor.userId,
        reviewedAt: now,
        reviewNotes: input.notes.trim(),
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: `nidhi_legal_identity_${nextStatus.toLowerCase()}`,
        entityType: 'NidhiCompanyLegalRevision',
        entityId: updated.id,
        newValue: JSON.stringify({ status: nextStatus, notes: input.notes.trim(), checkerId: actor.userId }),
      },
    });

    return updated;
  });
}

export async function exportLegalIdentityAuditBundle(actor: NidhiPolicyActor, targetTenantId?: string | null) {
  if (targetTenantId && targetTenantId !== actor.tenantId) {
    throw new Error('NIDHI_SCOPE_DENIED');
  }
  await assertActorContext(prisma, actor, 'read');

  const revisions = await prisma.nidhiCompanyLegalRevision.findMany({
    where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    orderBy: { revisionNumber: 'desc' },
  });
  const actorIds = Array.from(
    new Set(revisions.flatMap((r) => [r.makerId, r.checkerId]).filter((v): v is string => Boolean(v))),
  );
  const users = actorIds.length
    ? await prisma.user.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, id: { in: actorIds } },
      select: { id: true, name: true, username: true },
    })
    : [];
  const userMap = new Map(users.map((u) => [u.id, `${u.name} (${u.username})`]));

  return {
    tenantId: actor.tenantId,
    exportedAt: new Date().toISOString(),
    exportedBy: actor.userId,
    productionFinancialExecution: false as const,
    revisions: revisions.map((r) => ({
      id: r.id,
      revisionNumber: r.revisionNumber,
      status: r.status,
      legalName: r.legalName,
      registrationType: r.registrationType,
      registrationNumber: r.registrationNumber,
      registrationNumberNormalized: r.registrationNumberNormalized,
      incorporationDate: asIsoDate(r.incorporationDate),
      registeredAddress: `${r.registeredAddress}, ${r.registeredDistrict}, ${r.registeredState} - ${r.registeredPin}`,
      timezone: r.timezone,
      fiscalYearStartMonth: r.fiscalYearStartMonth,
      maker: userMap.get(r.makerId) ?? r.makerId,
      checker: r.checkerId ? (userMap.get(r.checkerId) ?? r.checkerId) : null,
      submittedAt: r.submittedAt?.toISOString() ?? null,
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
      approvedAt: r.approvedAt?.toISOString() ?? null,
      returnReason: r.returnReason,
      reviewNotes: r.reviewNotes,
      evidenceLinks: r.evidenceLinksJson,
    })),
  };
}

export async function saveOrSubmitApplicabilityRevision(
  actor: NidhiPolicyActor,
  input: {
    profileId?: string | null;
    submit: boolean;
    legalIdentityRevId?: string | null;
    legalName: string;
    incorporationDate: string;
    declarationStatus: 'DECLARED' | 'PENDING_DECLARATION' | 'REJECTED' | 'UNDECLARED' | 'DEEMED_REVIEW_REQUIRED';
    gazetteReference?: string | null;
    gazetteDate?: string | null;
    ndh4FilingRef?: string | null;
    ndh4FiledAt?: string | null;
    commencementFilingRef?: string | null;
    commencementStatus: Phase1TriState;
    fitAndProperStatus: Phase1TriState;
    threeProfitYearsStatus: Phase1TriState;
    operatingStatus: 'SANDBOX_ACTIVE' | 'SUSPENDED' | 'RESTRICTED_SERVICING_ONLY';
    registeredState: string;
    registeredDistrict: string;
    externalDepositRateCapPct?: string | null;
    externalRateSourceRef?: string | null;
    externalRateEffectiveFrom?: string | null;
    externalRateEffectiveTo?: string | null;
    highestOfferedDepositRatePct?: string | null;
    savingsBenchmarkRatePct?: string | null;
    statutoryInputId?: string | null;
    auditedPaidUpCapital?: string | null;
    auditedFreeReserves?: string | null;
    accumulatedLosses?: string | null;
    intangibleAssets?: string | null;
    auditedDepositTotal?: string | null;
    auditedStatementDate?: string | null;
    professionalReviewStatus?: 'UNVERIFIED_SYNTHETIC' | 'SIMULATION_REVIEWED' | 'CS_LEGAL_SIGNED';
    professionalReviewerRef?: string | null;
    evidenceArtifactIds?: string[];
    effectiveFrom: string;
    effectiveTo?: string | null;
  },
) {
  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'make');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;

    const evidenceIds = input.evidenceArtifactIds ?? [];
    await verifyTenantEvidenceArtifactsInTx(tx, actor.tenantId, evidenceIds);

    // Require approved legal identity & source-backed positive assertions when submitting
    if (input.submit) {
      if (input.commencementStatus === 'YES' && !input.commencementFilingRef?.trim() && evidenceIds.length === 0) {
        throw new Error('NIDHI_COMMENCEMENT_EVIDENCE_REQUIRED');
      }
      if (input.fitAndProperStatus === 'YES' && evidenceIds.length === 0) {
        throw new Error('NIDHI_FIT_AND_PROPER_EVIDENCE_REQUIRED');
      }
      if (input.declarationStatus === 'DECLARED' && !input.gazetteReference?.trim() && !input.ndh4FilingRef?.trim()) {
        throw new Error('NIDHI_DECLARATION_REFERENCE_REQUIRED');
      }
      if (
        input.externalDepositRateCapPct &&
        (!input.externalRateSourceRef?.trim() || !input.externalRateEffectiveFrom || !input.externalRateEffectiveTo)
      ) {
        throw new Error('NIDHI_EXTERNAL_RATE_SOURCE_OR_WINDOW_REQUIRED');
      }
      if (
        input.externalRateEffectiveFrom &&
        input.externalRateEffectiveTo &&
        input.externalRateEffectiveFrom >= input.externalRateEffectiveTo
      ) {
        throw new Error('NIDHI_EXTERNAL_RATE_WINDOW_INVALID');
      }
    }

    const cohort = resolveCohortFromIncorporationDate(input.incorporationDate) ?? 'POST_2022';
    if (input.professionalReviewStatus === 'CS_LEGAL_SIGNED') {
      throw new Error('NIDHI_CERTIFICATION_REQUIRES_VERIFIED_PROFESSIONAL');
    }
    const dataPayload = {
      legalName: input.legalName.trim(),
      incorporationDate: new Date(`${input.incorporationDate}T00:00:00.000Z`),
      cohort,
      declarationStatus: input.declarationStatus,
      gazetteReference: input.gazetteReference?.trim() || null,
      gazetteDate: input.gazetteDate ? new Date(`${input.gazetteDate}T00:00:00.000Z`) : null,
      ndh4FilingRef: input.ndh4FilingRef?.trim() || null,
      ndh4FiledAt: input.ndh4FiledAt ? new Date(`${input.ndh4FiledAt}T00:00:00.000Z`) : null,
      commencementFilingRef: input.commencementFilingRef?.trim() || null,
      commencementStatus: input.commencementStatus,
      commencementVerified: input.commencementStatus === 'YES',
      fitAndProperStatus: input.fitAndProperStatus,
      fitAndProperVerified: input.fitAndProperStatus === 'YES',
      threeProfitYearsStatus: input.threeProfitYearsStatus,
      threeConsecutiveProfitYears: input.threeProfitYearsStatus === 'YES',
      operatingStatus: input.operatingStatus,
      registeredState: input.registeredState.trim(),
      registeredDistrict: input.registeredDistrict.trim(),
      externalDepositRateCapPct: input.externalDepositRateCapPct?.trim() || null,
      externalRateSourceRef: input.externalRateSourceRef?.trim() || null,
      externalRateEffectiveFrom: input.externalRateEffectiveFrom
        ? new Date(`${input.externalRateEffectiveFrom}T00:00:00.000Z`)
        : null,
      externalRateEffectiveTo: input.externalRateEffectiveTo
        ? new Date(`${input.externalRateEffectiveTo}T00:00:00.000Z`)
        : null,
      highestOfferedDepositRatePct: input.highestOfferedDepositRatePct?.trim() || null,
      savingsBenchmarkRatePct: input.savingsBenchmarkRatePct?.trim() || null,
      auditedPaidUpCapital: input.auditedPaidUpCapital?.trim() || null,
      auditedFreeReserves: input.auditedFreeReserves?.trim() || null,
      accumulatedLosses: input.accumulatedLosses?.trim() || null,
      intangibleAssets: input.intangibleAssets?.trim() || null,
      auditedDepositTotal: input.auditedDepositTotal?.trim() || null,
      auditedStatementDate: input.auditedStatementDate ? new Date(`${input.auditedStatementDate}T00:00:00.000Z`) : null,
      legalIdentityRevId: input.legalIdentityRevId ?? null,
      statutoryInputId: input.statutoryInputId ?? null,
      professionalReviewStatus: 'UNVERIFIED_SYNTHETIC',
      professionalReviewerRef: null,
      isSyntheticTraining: true,
      evidenceArtifactIdsJson: evidenceIds as unknown as Prisma.InputJsonValue,
      effectiveFrom: new Date(`${input.effectiveFrom}T00:00:00.000Z`),
      effectiveTo: input.effectiveTo ? new Date(`${input.effectiveTo}T00:00:00.000Z`) : null,
      reviewStatus: input.submit ? 'SUBMITTED' : 'DRAFT',
    };

    if (input.profileId) {
      const existing = await tx.nidhiCompanyApplicabilityProfile.findFirst({
        where: { id: input.profileId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      });
      if (!existing) throw new Error('NIDHI_APPLICABILITY_PROFILE_NOT_FOUND');
      if (existing.reviewStatus === 'DRAFT' && !existing.approvedAt && existing.makerId === actor.userId) {
        const updated = await tx.nidhiCompanyApplicabilityProfile.update({
          where: { id: existing.id },
          data: dataPayload,
        });
        await tx.auditLog.create({
          data: {
            tenantId: actor.tenantId,
            userId: actor.userId,
            action: input.submit ? 'nidhi_applicability_profile_proposed' : 'nidhi_applicability_draft_saved',
            entityType: 'nidhi_company_applicability_profile',
            entityId: updated.id,
            newValue: JSON.stringify({ revision: updated.revision, reviewStatus: updated.reviewStatus, cohort }),
          },
        });
        return updated;
      }
      if (existing.approvedAt || existing.reviewStatus === 'SUBMITTED') {
        throw new Error('NIDHI_APPLICABILITY_REVISION_IMMUTABLE');
      }
    }

    const latest = await tx.nidhiCompanyApplicabilityProfile.findFirst({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: { revision: 'desc' },
      select: { revision: true },
    });
    const nextRevision = (latest?.revision ?? 0) + 1;

    const created = await tx.nidhiCompanyApplicabilityProfile.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        revision: nextRevision,
        makerId: actor.userId,
        ...dataPayload,
      },
    });

    if (input.submit) {
      const approval = await tx.approvalRequest.create({
        data: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          requestType: 'nidhi_applicability_profile',
          entityType: 'NidhiCompanyApplicabilityProfile',
          entityId: created.id,
          status: 'pending',
          requestedById: actor.userId,
          requestedChanges: JSON.stringify({
            revision: created.revision,
            cohort,
            declarationStatus: created.declarationStatus,
          }),
          reason: `Phase 1 Statutory Applicability Rev ${created.revision} (${cohort})`,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_applicability_profile_proposed',
          entityType: 'nidhi_company_applicability_profile',
          entityId: created.id,
          newValue: JSON.stringify({ revision: created.revision, cohort, approvalId: approval.id }),
        },
      });
    } else {
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_applicability_draft_saved',
          entityType: 'nidhi_company_applicability_profile',
          entityId: created.id,
          newValue: JSON.stringify({ revision: created.revision, cohort }),
        },
      });
    }

    return created;
  });
}

export async function reviewApplicabilityRevision(
  actor: NidhiPolicyActor,
  input: {
    profileId: string;
    expectedRevision: number;
    action: 'APPROVE' | 'RETURN' | 'REJECT';
    notes: string;
  },
) {
  if (input.notes.trim().length < 5) {
    throw new Error('NIDHI_REVIEW_NOTES_REQUIRED');
  }
  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'check');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;

    const target = await tx.nidhiCompanyApplicabilityProfile.findFirst({
      where: { id: input.profileId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!target) throw new Error('NIDHI_APPLICABILITY_PROFILE_NOT_FOUND');
    if (target.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (target.approvedAt || target.reviewStatus !== 'SUBMITTED') {
      throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    }
    if (target.revision !== input.expectedRevision) {
      throw new Error('NIDHI_WORKFLOW_REVISION_CONFLICT');
    }

    const evidenceIds = Array.isArray(target.evidenceArtifactIdsJson)
      ? target.evidenceArtifactIdsJson.map(String)
      : [];
    await verifyTenantEvidenceArtifactsInTx(tx, actor.tenantId, evidenceIds);

    const now = new Date();
    const nextStatus = input.action === 'APPROVE' ? 'APPROVED' : input.action === 'RETURN' ? 'RETURNED' : 'REJECTED';

    if (input.action === 'APPROVE') {
      await tx.nidhiCompanyApplicabilityProfile.updateMany({
        where: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          approvedAt: { not: null },
          id: { not: target.id },
          effectiveFrom: { lt: target.effectiveFrom },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: target.effectiveFrom } }],
        },
        data: { effectiveTo: target.effectiveFrom },
      });
    }

    const updated = await tx.nidhiCompanyApplicabilityProfile.update({
      where: { id: target.id },
      data: {
        reviewStatus: nextStatus,
        checkerId: actor.userId,
        ...(input.action === 'APPROVE'
          ? { approvedAt: now, reviewNotes: input.notes.trim() }
          : input.action === 'RETURN'
            ? { returnReason: input.notes.trim() }
            : { reviewNotes: input.notes.trim() }),
      },
    });

    await tx.approvalRequest.updateMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        entityType: 'NidhiCompanyApplicabilityProfile',
        entityId: target.id,
        status: 'pending',
      },
      data: {
        status: input.action === 'APPROVE' ? 'approved' : 'rejected',
        reviewedById: actor.userId,
        reviewedAt: now,
        reviewNotes: input.notes.trim(),
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: `nidhi_applicability_profile_${nextStatus.toLowerCase()}`,
        entityType: 'nidhi_company_applicability_profile',
        entityId: updated.id,
        newValue: JSON.stringify({ revision: updated.revision, reviewStatus: nextStatus, notes: input.notes.trim() }),
      },
    });
    return updated;
  });
}

export async function proposeWorkingDayCalendar(
  actor: NidhiPolicyActor,
  input: {
    yearMonth: string;
    lastWorkingDay: string;
    workingDays: string[];
    rationale: string;
    effectiveFrom: string;
    effectiveTo?: string | null;
  },
) {
  if (!/^\d{4}-\d{2}$/.test(input.yearMonth)) throw new Error('NIDHI_INVALID_CALENDAR_MONTH');
  if (!input.lastWorkingDay.startsWith(`${input.yearMonth}-`) || !input.workingDays.includes(input.lastWorkingDay)) {
    throw new Error('NIDHI_CALENDAR_LAST_WORKING_DAY_INVALID');
  }
  if (input.rationale.trim().length < 5) throw new Error('NIDHI_CALENDAR_RATIONALE_REQUIRED');

  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'make');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;

    const latest = await tx.nidhiWorkingDayCalendar.findFirst({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, yearMonth: input.yearMonth },
      orderBy: { calendarVersion: 'desc' },
      select: { calendarVersion: true },
    });
    const nextVersion = (latest?.calendarVersion ?? 0) + 1;

    const created = await tx.nidhiWorkingDayCalendar.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        yearMonth: input.yearMonth,
        calendarVersion: nextVersion,
        status: 'SUBMITTED',
        lastWorkingDay: new Date(`${input.lastWorkingDay}T00:00:00.000Z`),
        workingDaysJson: Array.from(new Set(input.workingDays)).sort() as unknown as Prisma.InputJsonValue,
        rationale: input.rationale.trim(),
        effectiveFrom: new Date(`${input.effectiveFrom}T00:00:00.000Z`),
        effectiveTo: input.effectiveTo ? new Date(`${input.effectiveTo}T00:00:00.000Z`) : null,
        makerId: actor.userId,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_working_calendar_proposed',
        entityType: 'NidhiWorkingDayCalendar',
        entityId: created.id,
        newValue: JSON.stringify({ yearMonth: created.yearMonth, calendarVersion: created.calendarVersion, lastWorkingDay: input.lastWorkingDay }),
      },
    });
    return created;
  });
}

export async function reviewWorkingDayCalendar(
  actor: NidhiPolicyActor,
  input: {
    calendarId: string;
    action: 'APPROVE' | 'RETURN' | 'REJECT';
    notes: string;
  },
) {
  if (input.notes.trim().length < 5) throw new Error('NIDHI_REVIEW_NOTES_REQUIRED');
  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'check');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;

    const cal = await tx.nidhiWorkingDayCalendar.findFirst({
      where: { id: input.calendarId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!cal) throw new Error('NIDHI_CALENDAR_NOT_FOUND');
    if (cal.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (cal.approvedAt || cal.status !== 'SUBMITTED') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');

    const now = new Date();
    const nextStatus = input.action === 'APPROVE' ? 'APPROVED' : input.action === 'RETURN' ? 'RETURNED' : 'REJECTED';
    const updated = await tx.nidhiWorkingDayCalendar.update({
      where: { id: cal.id },
      data: {
        status: nextStatus,
        checkerId: actor.userId,
        ...(input.action === 'APPROVE'
          ? { approvedAt: now, reviewNotes: input.notes.trim() }
          : input.action === 'RETURN'
            ? { returnReason: input.notes.trim() }
            : { reviewNotes: input.notes.trim() }),
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: `nidhi_working_calendar_${nextStatus.toLowerCase()}`,
        entityType: 'NidhiWorkingDayCalendar',
        entityId: updated.id,
        newValue: JSON.stringify({ status: nextStatus, checkerId: actor.userId, notes: input.notes.trim() }),
      },
    });
    return updated;
  });
}

export async function saveOrSubmitFinancialReserveRevision(
  actor: NidhiPolicyActor,
  input: {
    statutoryInputId?: string | null;
    submit: boolean;
    asOfDate: string;
    effectiveFrom: string;
    effectiveTo: string;
    statementPeriodFrom?: string | null;
    statementPeriodTo?: string | null;
    auditedHistoryStatus: 'AUDITED_AVAILABLE' | 'UNAVAILABLE_NEW_COMPANY';
    unauditedHistoryReason?: string | null;
    paidUpEquityShareCapital: string;
    auditedFreeReserves: string;
    accumulatedLosses: string;
    intangibleAssets: string;
    excludedCapital?: string | null;
    clientComputedNof?: string | null;
    auditedDepositTotal?: string | null;
    dividendFiscalYear?: string | null;
    dividendDistributableProfit?: string | null;
    npaStatus: 'KNOWN' | 'UNKNOWN';
    npaGrossAmount?: string | null;
    npaProvisionHeld?: string | null;
    sourceDocumentRef: string;
    caReviewerId: string;
    csReviewerId?: string | null;
    evidenceArtifactId?: string | null;
    professionalReviewStatus?: 'UNVERIFIED_SYNTHETIC' | 'SIMULATION_REVIEWED' | 'CA_PROFESSIONALLY_SIGNED';
    approvedReserveReferenceDate?: string | null;
    reserveInvestments: RawReserveInvestmentInput[];
  },
) {
  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'make');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;

    if (input.effectiveFrom >= input.effectiveTo) {
      throw new Error('NIDHI_EFFECTIVE_WINDOW_INVALID');
    }
    if (
      input.statementPeriodFrom &&
      input.statementPeriodTo &&
      input.statementPeriodFrom > input.statementPeriodTo
    ) {
      throw new Error('NIDHI_STATEMENT_PERIOD_INVALID');
    }
    if (input.statementPeriodTo && input.statementPeriodTo > formatBusinessDate(new Date())) {
      throw new Error('NIDHI_FABRICATED_FUTURE_AUDIT_DATE');
    }

    const nofBreakdown = computeNofBreakdownPaise({
      paidUpEquityShareCapital: input.auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : input.paidUpEquityShareCapital,
      auditedFreeReserves: input.auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : input.auditedFreeReserves,
      accumulatedLosses: input.auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : input.accumulatedLosses,
      intangibleAssets: input.auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : input.intangibleAssets,
      excludedCapital: input.auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : (input.excludedCapital ?? '0.00'),
    });

    // Reject client attempts to override server-computed NOF
    if (input.clientComputedNof != null && input.clientComputedNof.trim() !== '') {
      const clientPaise = parsePaise(input.clientComputedNof);
      if (clientPaise !== nofBreakdown.netOwnedFundsPaise) {
        throw new Error('NIDHI_NOF_CALCULATION_MISMATCH');
      }
    }

    if (input.npaStatus === 'KNOWN') {
      const npaGross = parsePaise(input.npaGrossAmount ?? '');
      const npaProv = parsePaise(input.npaProvisionHeld ?? '');
      if (npaGross < BigInt(0) || npaProv < BigInt(0)) {
        throw new Error('NIDHI_NEGATIVE_FINANCIAL_COMPONENT');
      }
    } else if (input.submit) {
      // Unknown NPA cannot silently become zero on final submission unless marked unknown cleanly
      // Allowed as known blocker only when draft, or explicitly submitted as UNKNOWN (never coerced to PASS)
    }

    const artifactIdsToCheck = [
      ...(input.evidenceArtifactId ? [input.evidenceArtifactId] : []),
      ...input.reserveInvestments.map((i) => i.evidenceArtifactId).filter((v): v is string => Boolean(v)),
    ];
    const verifiedArtifacts = await verifyTenantEvidenceArtifactsInTx(tx, actor.tenantId, artifactIdsToCheck);
    const primaryArtifact = input.evidenceArtifactId
      ? verifiedArtifacts.find((a) => a.id === input.evidenceArtifactId)
      : undefined;
    const dividendFiscalYear = input.dividendFiscalYear?.trim() || null;
    const dividendProfit = input.dividendDistributableProfit?.trim() || null;
    if (dividendFiscalYear || dividendProfit) {
      if (!dividendFiscalYear || !/^FY\d{4}-\d{2}$/.test(dividendFiscalYear) || !dividendProfit ||
          parsePaise(dividendProfit) < BigInt(0) || input.auditedHistoryStatus !== 'AUDITED_AVAILABLE' || !primaryArtifact) {
        throw new Error('NIDHI_DIVIDEND_PROFIT_UNVERIFIED');
      }
    }

    if (input.submit && input.auditedHistoryStatus === 'AUDITED_AVAILABLE' && !primaryArtifact) {
      throw new Error('NIDHI_SIGNED_CA_EVIDENCE_REQUIRED');
    }
    if (input.submit && input.auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' && !input.unauditedHistoryReason?.trim()) {
      throw new Error('NIDHI_UNAUDITED_REASON_REQUIRED');
    }

    const [legalRev, calendars] = await Promise.all([
      tx.nidhiCompanyLegalRevision.findFirst({
        where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, status: 'APPROVED' },
        orderBy: { revisionNumber: 'desc' },
        select: { legalName: true },
      }),
      tx.nidhiWorkingDayCalendar.findMany({
        where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, status: 'APPROVED' },
      }),
    ]);

    const calRes = deriveRule14ReferenceFromCalendars(
      input.asOfDate,
      calendars.map((c) => ({
        id: c.id,
        yearMonth: c.yearMonth,
        calendarVersion: c.calendarVersion,
        lastWorkingDay: asIsoDate(c.lastWorkingDay) ?? '',
        workingDays: Array.isArray(c.workingDaysJson) ? c.workingDaysJson.map(String) : [],
        rationale: c.rationale,
        effectiveFrom: asIsoDate(c.effectiveFrom) ?? '',
        effectiveTo: asIsoDate(c.effectiveTo),
        approvedAt: c.approvedAt?.toISOString() ?? null,
      })),
    );

    if (input.approvedReserveReferenceDate && calRes.referenceDateIso && input.approvedReserveReferenceDate !== calRes.referenceDateIso) {
      throw new Error('NIDHI_RULE14_CALENDAR_DATE_MISMATCH');
    }
    const resolvedRefIso = calRes.referenceDateIso ?? input.approvedReserveReferenceDate ?? input.asOfDate;

    const invEval = evaluateReserveInvestmentSchedule({
      items: input.reserveInvestments,
      companyLegalName: legalRev?.legalName ?? null,
      referenceDateIso: calRes.referenceDateIso,
      evaluationDateIso: input.asOfDate,
    });

    const ledgerDeposit = calRes.referenceDateIso
      ? await computeCompanyDepositsAsOfDateInTx(tx, actor.tenantId, calRes.referenceDateIso)
      : null;

    const latest = await tx.nidhiStatutoryInput.findFirst({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }],
      select: { revisionNumber: true },
    });
    const revisionNumber = (latest?.revisionNumber ?? 0) + 1;

    const evidenceHash = canonicalHash({
      revisionNumber,
      primaryArtifactChecksum: primaryArtifact?.checksumSha256 ?? null,
      asOfDate: input.asOfDate,
      nof: nofBreakdown.netOwnedFundsFormatted,
      eligibleReserve: invEval.includedTotalFormatted,
      reserveRefs: invEval.evaluatedItems.map((i) => `${i.instrumentRefNormalized}:${i.eligibleAmountFormatted}`),
      sourceDocumentRef: input.sourceDocumentRef,
      ...(dividendFiscalYear ? { dividendFiscalYear, dividendProfit } : {}),
    });

    const rowData = {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      asOfDate: new Date(`${input.asOfDate}T00:00:00.000Z`),
      effectiveFrom: new Date(`${input.effectiveFrom}T00:00:00.000Z`),
      effectiveTo: new Date(`${input.effectiveTo}T00:00:00.000Z`),
      statementPeriodFrom: input.statementPeriodFrom ? new Date(`${input.statementPeriodFrom}T00:00:00.000Z`) : null,
      statementPeriodTo: input.statementPeriodTo ? new Date(`${input.statementPeriodTo}T00:00:00.000Z`) : null,
      auditedHistoryStatus: input.auditedHistoryStatus,
      unauditedHistoryReason: input.unauditedHistoryReason?.trim() || null,
      paidUpEquityShareCapital: nofBreakdown.paidUpFormatted,
      auditedFreeReserves: nofBreakdown.reservesFormatted,
      accumulatedLosses: nofBreakdown.lossesFormatted,
      intangibleAssets: nofBreakdown.intangiblesFormatted,
      excludedCapital: nofBreakdown.excludedFormatted,
      netOwnedFunds: nofBreakdown.netOwnedFundsFormatted,
      auditedDepositTotal: input.auditedDepositTotal?.trim() || null,
      dividendFiscalYear,
      dividendDistributableProfit: dividendProfit,
      eligibleUnencumberedReserve: invEval.includedTotalFormatted,
      approvedReserveReferenceDate: new Date(`${resolvedRefIso}T00:00:00.000Z`),
      npaStatus: input.npaStatus,
      npaGrossAmount: input.npaStatus === 'KNOWN' ? (input.npaGrossAmount?.trim() || '0.00') : '0.00',
      npaProvisionHeld: input.npaStatus === 'KNOWN' ? (input.npaProvisionHeld?.trim() || '0.00') : '0.00',
      formulaVersion: nofBreakdown.formulaVersion,
      evidenceHash,
      evidenceArtifactId: primaryArtifact?.id ?? null,
      sourceDocumentRef: input.sourceDocumentRef.trim(),
      caReviewerId: input.caReviewerId.trim(),
      csReviewerId: input.csReviewerId?.trim() || null,
      professionalReviewStatus: input.professionalReviewStatus === 'CA_PROFESSIONALLY_SIGNED'
        ? (() => { throw new Error('NIDHI_CERTIFICATION_REQUIRES_VERIFIED_PROFESSIONAL'); })()
        : (input.professionalReviewStatus ?? 'UNVERIFIED_SYNTHETIC'),
      reviewStatus: input.submit ? 'SUBMITTED' : 'DRAFT',
      rule14ScheduleJson: {
        calendarStatus: calRes.status,
        calendarId: calRes.calendarId,
        calendarVersion: calRes.calendarVersion,
        targetYearMonth: calRes.targetYearMonth,
        referenceDateIso: calRes.referenceDateIso,
        ledgerTotalDeposits: ledgerDeposit?.totalDepositsFormatted ?? null,
        ledgerComplete: ledgerDeposit?.complete ?? false,
        branchBreakdown: ledgerDeposit?.branchBreakdown ?? [],
        includedTotal: invEval.includedTotalFormatted,
        excludedTotal: invEval.excludedTotalFormatted,
      } as unknown as Prisma.InputJsonValue,
    };

    let recordId: string;
    if (input.statutoryInputId) {
      const existing = await tx.nidhiStatutoryInput.findFirst({
        where: { id: input.statutoryInputId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      });
      if (!existing) throw new Error('NIDHI_STATUTORY_INPUT_NOT_FOUND');
      if (existing.approvedAt || existing.reviewStatus !== 'DRAFT' || existing.makerId !== actor.userId) {
        throw new Error('NIDHI_STATUTORY_REVISION_IMMUTABLE');
      }
      const updated = await tx.nidhiStatutoryInput.update({
        where: { id: existing.id },
        data: rowData,
      });
      await tx.nidhiReserveInvestmentItem.deleteMany({
        where: { statutoryInputId: existing.id, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      });
      recordId = updated.id;
    } else {
      const created = await tx.nidhiStatutoryInput.create({
        data: {
          ...rowData,
          revisionNumber,
          makerId: actor.userId,
        },
      });
      recordId = created.id;
    }

    if (invEval.evaluatedItems.length > 0) {
      await tx.nidhiReserveInvestmentItem.createMany({
        data: invEval.evaluatedItems.map((it) => ({
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          statutoryInputId: recordId,
          institutionName: it.institutionName.trim(),
          instrumentType: it.instrumentType,
          instrumentRef: it.instrumentRef.trim(),
          instrumentRefNormalized: it.instrumentRefNormalized,
          ownerEntityName: it.ownerEntityName.trim(),
          principalAmount: formatPaise(it.principalPaise),
          eligibleAmount: it.eligibleAmountFormatted,
          valuationDate: new Date(`${it.valuationDate}T00:00:00.000Z`),
          maturityDate: it.maturityDate ? new Date(`${it.maturityDate}T00:00:00.000Z`) : null,
          encumbranceStatus: it.encumbranceStatus,
          eligibilityStatus: it.eligibilityStatus,
          exclusionReason: it.exclusionReason,
          evidenceArtifactId: it.evidenceArtifactId ?? null,
        })),
      });
    }

    if (input.submit) {
      await tx.approvalRequest.create({
        data: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          requestType: 'nidhi_statutory_input',
          entityType: 'NidhiStatutoryInput',
          entityId: recordId,
          status: 'pending',
          requestedById: actor.userId,
          requestedChanges: JSON.stringify({
            asOfDate: input.asOfDate,
            netOwnedFunds: nofBreakdown.netOwnedFundsFormatted,
            eligibleReserve: invEval.includedTotalFormatted,
          }),
          reason: `Phase 1 Financial & Rule 14 Revision (${input.asOfDate}): NOF ₹${nofBreakdown.netOwnedFundsFormatted}, Reserve ₹${invEval.includedTotalFormatted}`,
        },
      });
    }

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: input.submit ? 'nidhi_statutory_input_submitted' : 'nidhi_statutory_input_draft_saved',
        entityType: 'NidhiStatutoryInput',
        entityId: recordId,
        newValue: JSON.stringify({
          asOfDate: input.asOfDate,
          netOwnedFunds: nofBreakdown.netOwnedFundsFormatted,
          eligibleReserve: invEval.includedTotalFormatted,
          reviewStatus: rowData.reviewStatus,
        }),
      },
    });

    return tx.nidhiStatutoryInput.findUniqueOrThrow({
      where: { id: recordId },
      include: { reserveInvestments: true },
    });
  });
}

export async function reviewFinancialReserveRevision(
  actor: NidhiPolicyActor,
  input: {
    statutoryInputId: string;
    action: 'APPROVE' | 'RETURN' | 'REJECT';
    notes: string;
  },
) {
  if (input.notes.trim().length < 5) throw new Error('NIDHI_REVIEW_NOTES_REQUIRED');
  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'check');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;

    const existing = await tx.nidhiStatutoryInput.findFirst({
      where: { id: input.statutoryInputId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      include: { reserveInvestments: true },
    });
    if (!existing) throw new Error('NIDHI_STATUTORY_INPUT_NOT_FOUND');
    if (existing.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (existing.approvedAt || !['SUBMITTED', 'LEGACY_IMPORTED'].includes(existing.reviewStatus)) {
      throw new Error('NIDHI_STATUTORY_INPUT_ALREADY_APPROVED');
    }

    if (input.action === 'APPROVE' && (existing.dividendFiscalYear || existing.dividendDistributableProfit !== null)) {
      if (existing.professionalReviewStatus !== 'CA_PROFESSIONALLY_SIGNED' || existing.caReviewerId === actor.userId || existing.caReviewerId === existing.makerId) {
        throw new Error('NIDHI_DIVIDEND_PROFIT_UNVERIFIED');
      }
      const professional = await resolveNidhiProfessionalDesignationsInTx(tx, { tenantId: actor.tenantId, branchId: null, userId: existing.caReviewerId }, { requireVerifiedCredential: isProductionFinancialExecutionEnabled() });
      if (!professional.designations.includes('chartered_accountant')) throw new Error('NIDHI_DIVIDEND_PROFIT_UNVERIFIED');
    }

    const artifactIds = [
      ...(existing.evidenceArtifactId ? [existing.evidenceArtifactId] : []),
      ...existing.reserveInvestments.map((i) => i.evidenceArtifactId).filter((v): v is string => Boolean(v)),
    ];
    await verifyTenantEvidenceArtifactsInTx(tx, actor.tenantId, artifactIds);

    const now = new Date();
    const nextStatus = input.action === 'APPROVE' ? 'APPROVED' : input.action === 'RETURN' ? 'RETURNED' : 'REJECTED';
    const updated = await tx.nidhiStatutoryInput.update({
      where: { id: existing.id },
      data: {
        reviewStatus: nextStatus,
        checkerId: actor.userId,
        reviewedAt: now,
        ...(input.action === 'APPROVE'
          ? { approvedAt: now, reviewNotes: input.notes.trim() }
          : input.action === 'RETURN'
            ? { returnReason: input.notes.trim() }
            : { reviewNotes: input.notes.trim() }),
      },
      include: { reserveInvestments: true },
    });

    await tx.approvalRequest.updateMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        entityType: 'NidhiStatutoryInput',
        entityId: existing.id,
        status: 'pending',
      },
      data: {
        status: input.action === 'APPROVE' ? 'approved' : 'rejected',
        reviewedById: actor.userId,
        reviewedAt: now,
        reviewNotes: input.notes.trim(),
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: `nidhi_statutory_input_${nextStatus.toLowerCase()}`,
        entityType: 'NidhiStatutoryInput',
        entityId: updated.id,
        newValue: JSON.stringify({ status: nextStatus, checkerId: actor.userId, notes: input.notes.trim() }),
      },
    });
    return updated;
  });
}

export async function getPhase1SetupOverview(
  actor: NidhiPolicyActor,
  requestedAsOfIso?: string | null,
) {
  const ctx = await assertActorContext(prisma, actor, 'read');
  const dividendProfessionalAuthority = await resolveNidhiProfessionalDesignationsInTx(prisma, actor, { requireVerifiedCredential: isProductionFinancialExecutionEnabled() });
  const businessDateIso = formatBusinessDate(new Date());
  const asOfIso = requestedAsOfIso && /^\d{4}-\d{2}-\d{2}$/.test(requestedAsOfIso) ? requestedAsOfIso : businessDateIso;
  const asOfDt = new Date(`${asOfIso}T00:00:00.000Z`);
  const tenantScope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE };

  const [
    tenant,
    operatingStatus,
    legacyProfileSetting,
    legalRevisions,
    sourceCompleteness,
    sourceArtifacts,
    applicabilityProfiles,
    policyVersions,
    depositLimits,
    statutoryInputs,
    calendars,
    evaluationSnapshots,
    evidenceArtifacts,
    currentCompanyDeposits,
  ] = await Promise.all([
    prisma.tenant.findFirst({ where: { id: actor.tenantId, status: 'active', deletedAt: null }, select: { id: true, name: true, slug: true } }),
    getCompanyOperatingStatus(actor.tenantId),
    prisma.appSetting.findUnique({ where: { tenantId_key: { tenantId: actor.tenantId, key: 'nidhi_company_profile' } }, select: { value: true } }),
    prisma.nidhiCompanyLegalRevision.findMany({ where: tenantScope, orderBy: { revisionNumber: 'desc' }, take: 25 }),
    getSourceCompletenessReport({ tenantId: actor.tenantId }, prisma),
    prisma.nidhiRegulatorySourceArtifact.findMany({
      where: tenantScope,
      orderBy: [{ sourceCode: 'asc' }, { revision: 'desc' }],
      select: {
        id: true, sourceCode: true, revision: true, title: true, issuer: true, notificationNumber: true,
        language: true, sourceClass: true, notificationDate: true, publicationDate: true, commencementDate: true,
        originalUrl: true, finalUrl: true, httpStatus: true, retrievedAt: true, contentType: true,
        byteLength: true, checksumSha256: true, pageCount: true, verifiedPagesJson: true,
        verificationState: true, reviewState: true, reviewerRole: true, reviewedAt: true, reviewNotes: true,
      },
    }),
    prisma.nidhiCompanyApplicabilityProfile.findMany({ where: tenantScope, orderBy: { revision: 'desc' }, take: 25 }),
    prisma.nidhiPolicyVersion.findMany({
      where: tenantScope,
      orderBy: [{ appliesFrom: 'desc' }, { createdAt: 'desc' }],
      include: { approval: true },
      take: 25,
    }),
    prisma.nidhiDepositLimits.findFirst({
      where: { ...tenantScope, approvedAt: { not: null } },
      orderBy: { approvedAt: 'desc' },
      select: { maximumDepositLiability: true },
    }),
    prisma.nidhiStatutoryInput.findMany({
      where: tenantScope,
      orderBy: [{ revisionNumber: 'desc' }, { asOfDate: 'desc' }, { createdAt: 'desc' }],
      include: { reserveInvestments: true },
      take: 25,
    }),
    prisma.nidhiWorkingDayCalendar.findMany({
      where: tenantScope,
      orderBy: [{ yearMonth: 'desc' }, { calendarVersion: 'desc' }],
      take: 24,
    }),
    prisma.nidhiComplianceEvaluationSnapshot.findMany({
      where: { ...tenantScope, branchId: actor.branchId },
      orderBy: { evaluatedAt: 'desc' },
      take: 15,
      select: { id: true, command: true, overallDisposition: true, businessDate: true, evaluatedAt: true, subjectRef: true },
    }),
    prisma.nidhiEncryptedEvidence.findMany({
      where: { ...tenantScope, branchId: actor.branchId, category: { in: ['DOCUMENT', 'COLLATERAL'] } },
      orderBy: { createdAt: 'desc' },
      take: 40,
      select: { id: true, category: true, subjectRef: true, revision: true, checksumSha256: true, sizeBytes: true, mimeType: true, createdAt: true },
    }),
    computeCompanyDepositsAsOfDateInTx(prisma, actor.tenantId, asOfIso),
  ]);

  const approvedLegal =
    legalRevisions.find(
      (r) =>
        r.status === 'APPROVED' &&
        (!r.effectiveFrom || r.effectiveFrom <= asOfDt) &&
        (!r.effectiveTo || r.effectiveTo > asOfDt),
    ) ?? null;
  const activeOrPendingLegal = legalRevisions[0] ?? null;

  let legacyProfile: Record<string, unknown> | null = null;
  if (legacyProfileSetting?.value) {
    try {
      legacyProfile = JSON.parse(legacyProfileSetting.value) as Record<string, unknown>;
    } catch {
      legacyProfile = null;
    }
  }

  const legalStatusForCard: Phase1ApprovalStatus = approvedLegal
    ? approvedLegal.isLegacyUnverified
      ? 'LEGACY_UNVERIFIED'
      : 'APPROVED'
    : activeOrPendingLegal
      ? (activeOrPendingLegal.status as Phase1ApprovalStatus)
      : legacyProfile
        ? 'LEGACY_UNVERIFIED'
        : 'NOT_STARTED';

  const legalLinks = Array.isArray(approvedLegal?.evidenceLinksJson)
    ? (approvedLegal.evidenceLinksJson as Phase1EvidenceLink[])
    : Array.isArray(activeOrPendingLegal?.evidenceLinksJson)
      ? (activeOrPendingLegal.evidenceLinksJson as Phase1EvidenceLink[])
      : [];
  const missingLegalPurposes = REQUIRED_LEGAL_PURPOSES.filter(
    (p) => !legalLinks.some((l) => l.purpose === p && l.artifactId),
  );
  const legalDirectors = Array.isArray(approvedLegal?.directorsJson ?? activeOrPendingLegal?.directorsJson)
    ? ((approvedLegal?.directorsJson ?? activeOrPendingLegal?.directorsJson) as Phase1DirectorInput[])
    : [];

  // Applicability effective & latest
  const effectiveApprovedApp =
    applicabilityProfiles.find(
      (p) =>
        Boolean(p.approvedAt) &&
        p.effectiveFrom <= asOfDt &&
        (!p.effectiveTo || p.effectiveTo > asOfDt),
    ) ?? null;
  const latestApp = applicabilityProfiles[0] ?? null;
  const appCardSource = effectiveApprovedApp ?? latestApp;
  const isProd = isProductionFinancialExecutionEnabled();
  const hasReviewedSourceBundle = isProd
    ? sourceCompleteness.professionallyReviewedCount > 0 && sourceCompleteness.missingOrPendingCodes.length === 0
    : sourceCompleteness.simulationReviewedCount > 0 || sourceCompleteness.professionallyReviewedCount > 0;

  const profileNofPaise =
    appCardSource?.auditedPaidUpCapital && appCardSource?.auditedFreeReserves
      ? computeNofBreakdownPaise({
        paidUpEquityShareCapital: appCardSource.auditedPaidUpCapital.toFixed(2),
        auditedFreeReserves: appCardSource.auditedFreeReserves.toFixed(2),
        accumulatedLosses: (appCardSource.accumulatedLosses ?? new Prisma.Decimal(0)).toFixed(2),
        intangibleAssets: (appCardSource.intangibleAssets ?? new Prisma.Decimal(0)).toFixed(2),
      }).netOwnedFundsPaise
      : null;

  const externalRateExpired = Boolean(
    appCardSource?.externalRateEffectiveTo && appCardSource.externalRateEffectiveTo < asOfDt,
  );

  // Financial & Rule 14 matching effective-dated records
  const effectiveApprovedStatMatches = statutoryInputs.filter(
    (s) =>
      Boolean(s.approvedAt) &&
      !['SUPERSEDED', 'LEGACY_IMPORTED', 'RETURNED', 'REJECTED'].includes(s.reviewStatus) &&
      s.effectiveFrom <= asOfDt &&
      s.effectiveTo > asOfDt,
  );
  const effectiveApprovedStat = effectiveApprovedStatMatches[0] ?? null;
  const latestStat = statutoryInputs[0] ?? null;
  const statSource = effectiveApprovedStat ?? latestStat;
  const ambiguousStat =
    effectiveApprovedStatMatches.length > 1 &&
    (effectiveApprovedStatMatches[0].revisionNumber === effectiveApprovedStatMatches[1].revisionNumber ||
      effectiveApprovedStatMatches[1].asOfDate > effectiveApprovedStatMatches[0].asOfDate);
  const expiredStatOnly = !effectiveApprovedStat && statutoryInputs.some((s) => Boolean(s.approvedAt) && s.effectiveTo <= asOfDt);

  const statNofPaise =
    statSource && statSource.auditedHistoryStatus !== 'UNAVAILABLE_NEW_COMPANY'
      ? statSource.auditedFreeReserves != null
        ? computeNofBreakdownPaise({
          paidUpEquityShareCapital: statSource.paidUpEquityShareCapital.toFixed(2),
          auditedFreeReserves: statSource.auditedFreeReserves.toFixed(2),
          accumulatedLosses: (statSource.accumulatedLosses ?? new Prisma.Decimal(0)).toFixed(2),
          intangibleAssets: (statSource.intangibleAssets ?? new Prisma.Decimal(0)).toFixed(2),
          excludedCapital: (statSource.excludedCapital ?? new Prisma.Decimal(0)).toFixed(2),
        }).netOwnedFundsPaise
        : parsePaise(statSource.netOwnedFunds.toFixed(2))
      : null;

  const capacity = statNofPaise !== null
    ? computeDepositCapacityPaise({
      netOwnedFundsPaise: statNofPaise,
      companyInternalCapPaise: depositLimits?.maximumDepositLiability
        ? parsePaise(depositLimits.maximumDepositLiability.toFixed(2))
        : null,
      currentDepositsOutstandingPaise: currentCompanyDeposits.totalDepositsPaise,
    })
    : null;

  const nofMismatchWithProfile = Boolean(
    effectiveApprovedApp &&
    effectiveApprovedStat &&
    profileNofPaise !== null &&
    statNofPaise !== null &&
    profileNofPaise !== statNofPaise,
  );

  const calendarResolution = deriveRule14ReferenceFromCalendars(
    asOfIso,
    calendars.map((c) => ({
      id: c.id,
      yearMonth: c.yearMonth,
      calendarVersion: c.calendarVersion,
      lastWorkingDay: asIsoDate(c.lastWorkingDay) ?? '',
      workingDays: Array.isArray(c.workingDaysJson) ? c.workingDaysJson.map(String) : [],
      rationale: c.rationale,
      effectiveFrom: asIsoDate(c.effectiveFrom) ?? '',
      effectiveTo: asIsoDate(c.effectiveTo),
      approvedAt: c.approvedAt?.toISOString() ?? null,
    })),
  );

  const refDeposits = calendarResolution.referenceDateIso
    ? await computeCompanyDepositsAsOfDateInTx(prisma, actor.tenantId, calendarResolution.referenceDateIso)
    : null;

  const invEval = evaluateReserveInvestmentSchedule({
    items: (statSource?.reserveInvestments ?? []).map((it) => ({
      id: it.id,
      institutionName: it.institutionName,
      instrumentType: it.instrumentType as RawReserveInvestmentInput['instrumentType'],
      instrumentRef: it.instrumentRef,
      ownerEntityName: it.ownerEntityName,
      principalAmount: it.principalAmount.toFixed(2),
      valuationDate: asIsoDate(it.valuationDate) ?? '',
      maturityDate: asIsoDate(it.maturityDate),
      encumbranceStatus: it.encumbranceStatus as RawReserveInvestmentInput['encumbranceStatus'],
      evidenceArtifactId: it.evidenceArtifactId,
    })),
    companyLegalName: approvedLegal?.legalName ?? tenant?.name ?? null,
    referenceDateIso: calendarResolution.referenceDateIso,
    evaluationDateIso: asOfIso,
  });

  const reserveOutcome = evaluateRule14ReserveOutcome({
    referenceDateIso: calendarResolution.referenceDateIso,
    depositsOnReferenceDatePaise: refDeposits?.totalDepositsPaise ?? null,
    depositsEvidenceComplete: refDeposits?.complete ?? false,
    eligibleReserveTotalPaise:
      statSource && statSource.reserveInvestments.length === 0 && statSource.reviewStatus === 'LEGACY_IMPORTED'
        ? parsePaise(statSource.eligibleUnencumberedReserve.toFixed(2))
        : invEval.includedTotalPaise,
    evaluationDateIso: asOfIso,
  });

  const hasValidStatEvidence = Boolean(
    statSource &&
    (statSource.evidenceArtifactId ||
      (!PLACEHOLDER_HEX_RE.test(statSource.evidenceHash) && statSource.reviewStatus !== 'LEGACY_IMPORTED')),
  );

  const appStatus: Phase1ApprovalStatus = !appCardSource
    ? 'NOT_STARTED'
    : appCardSource.approvedAt
      ? 'APPROVED'
      : (appCardSource.reviewStatus as Phase1ApprovalStatus);

  const statStatus: Phase1ApprovalStatus = !statSource
    ? 'NOT_STARTED'
    : statSource.approvedAt
      ? statSource.reviewStatus === 'LEGACY_IMPORTED'
        ? 'LEGACY_UNVERIFIED'
        : 'APPROVED'
      : (statSource.reviewStatus as Phase1ApprovalStatus);

  const readiness = computePhase1ReadinessProjection({
    businessDateIso: asOfIso,
    evaluatedAtIso: new Date().toISOString(),
    actorCanMake: ctx.reviewerRole === 'maker',
    actorCanCheck: ctx.reviewerRole === 'checker',
    actorIsAdmin: !ctx.isReadOnlyViewer && ctx.user.role === 'superadmin',
    legal: {
      approvalStatus: legalStatusForCard,
      revisionNumber: (approvedLegal ?? activeOrPendingLegal)?.revisionNumber ?? null,
      effectiveAt: asIsoDate((approvedLegal ?? activeOrPendingLegal)?.effectiveFrom),
      legalName: approvedLegal?.legalName ?? activeOrPendingLegal?.legalName ?? (legacyProfile?.legalName as string | undefined) ?? tenant?.name ?? null,
      registrationNumber:
        approvedLegal?.registrationNumber ??
        activeOrPendingLegal?.registrationNumber ??
        (legacyProfile?.registrationNumber as string | undefined) ??
        null,
      missingEvidenceCount: missingLegalPurposes.length,
      hasDirectors: legalDirectors.length > 0,
    },
    applicability: {
      approvalStatus: appStatus,
      revisionNumber: appCardSource?.revision ?? null,
      effectiveAt: asIsoDate(appCardSource?.effectiveFrom),
      cohort: appCardSource?.cohort ?? null,
      declarationStatus: appCardSource?.declarationStatus ?? null,
      operatingStatus: appCardSource?.operatingStatus ?? operatingStatus.status,
      commencementStatus:
        (appCardSource?.commencementStatus as Phase1TriState | null) ??
        (appCardSource?.commencementVerified ? 'YES' : 'UNKNOWN'),
      fitAndProperStatus:
        (appCardSource?.fitAndProperStatus as Phase1TriState | null) ??
        (appCardSource?.fitAndProperVerified ? 'YES' : 'UNKNOWN'),
      threeProfitYearsStatus:
        (appCardSource?.threeProfitYearsStatus as Phase1TriState | null) ??
        (appCardSource?.threeConsecutiveProfitYears ? 'YES' : 'UNKNOWN'),
      hasReviewedSourceBundle,
      hasValidRateSource: Boolean(appCardSource?.externalDepositRateCapPct && appCardSource?.externalRateSourceRef),
      externalRateSourceRef: appCardSource?.externalRateSourceRef ?? null,
      externalDepositRateCapPct: appCardSource?.externalDepositRateCapPct?.toFixed(2) ?? null,
      externalRateExpired,
      profileNofPaise,
    },
    financials: {
      approvalStatus: statStatus,
      revisionNumber: statSource?.revisionNumber ?? null,
      effectiveAt: asIsoDate(statSource?.effectiveFrom),
      auditedHistoryStatus: (statSource?.auditedHistoryStatus as 'AUDITED_AVAILABLE' | 'UNAVAILABLE_NEW_COMPANY' | undefined) ?? null,
      nofPaise: statNofPaise,
      statutoryCeilingFormatted: capacity?.statutoryCeilingFormatted ?? null,
      remainingCapacityFormatted: capacity?.remainingCapacityFormatted ?? null,
      capacityExceeded: capacity?.exceeded ?? false,
      hasSignedEvidence: hasValidStatEvidence,
      npaKnown: statSource ? statSource.npaStatus !== 'UNKNOWN' : false,
      ambiguousOrExpired: ambiguousStat || expiredStatOnly,
      nofMismatchWithProfile,
    },
    reserve: {
      approvalStatus: statStatus,
      referenceDateIso: calendarResolution.referenceDateIso,
      referenceDateResolved: calendarResolution.status === 'RESOLVED',
      calendarVersion: calendarResolution.calendarVersion,
      depositsEvidenceComplete: refDeposits?.complete ?? false,
      outcome: reserveOutcome.outcome,
      requiredFormatted: reserveOutcome.requiredReserveFormatted,
      eligibleFormatted: reserveOutcome.eligibleReserveFormatted,
      shortfallFormatted: reserveOutcome.shortfallFormatted,
      surplusFormatted: reserveOutcome.surplusFormatted,
      reasons: [...(calendarResolution.reasonCode ? [calendarResolution.reasonCode] : []), ...reserveOutcome.reasons],
    },
  });

  const effectiveProfDesignations = isProductionFinancialExecutionEnabled()
    ? dividendProfessionalAuthority.verifiedDesignations
    : dividendProfessionalAuthority.designations;

  return {
    tenant: tenant ?? { id: actor.tenantId, name: actor.tenantId, slug: actor.tenantId },
    businessDate: businessDateIso,
    asOfDate: asOfIso,
    actor: {
      userId: ctx.user.id,
      username: ctx.user.username,
      name: ctx.user.name,
      role: ctx.user.role,
      reviewerRole: ctx.reviewerRole,
      isReadOnlyViewer: ctx.isReadOnlyViewer,
      canMake: ctx.reviewerRole === 'maker',
      canCheck: ctx.reviewerRole === 'checker',
      canCertifyDividendFacts: !ctx.isReadOnlyViewer && dividendProfessionalAuthority.activeProfessionalGrants.some((grant) => grant.designation === 'chartered_accountant' && grant.branchId === '*'),
      canCertifyApplicabilityCs: !ctx.isReadOnlyViewer && effectiveProfDesignations.includes('company_secretary'),
      canCertifyApplicabilityLegal: !ctx.isReadOnlyViewer && effectiveProfDesignations.includes('legal_reviewer'),
      canCertifyFinancialCa: !ctx.isReadOnlyViewer && effectiveProfDesignations.includes('chartered_accountant'),
      isAdmin: !ctx.isReadOnlyViewer && ctx.user.role === 'superadmin',
    },
    operatingStatus,
    readiness,
    legalRevisions: legalRevisions.map((r) => ({
      ...r,
      incorporationDate: asIsoDate(r.incorporationDate) ?? '',
      effectiveFrom: asIsoDate(r.effectiveFrom),
      effectiveTo: asIsoDate(r.effectiveTo),
      submittedAt: r.submittedAt?.toISOString() ?? null,
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
      approvedAt: r.approvedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    })),
    legacyProfile,
    sourceCompleteness,
    sourceArtifacts: sourceArtifacts.map((a) => ({
      ...a,
      sourceCategory: resolveSourceCategory(a.sourceCode, a.sourceClass),
      notificationDate: asIsoDate(a.notificationDate),
      publicationDate: asIsoDate(a.publicationDate),
      commencementDate: asIsoDate(a.commencementDate),
      retrievedAt: a.retrievedAt?.toISOString() ?? null,
      reviewedAt: a.reviewedAt?.toISOString() ?? null,
    })),
    applicabilityProfiles: applicabilityProfiles.map((p) => ({
      ...p,
      incorporationDate: asIsoDate(p.incorporationDate) ?? '',
      gazetteDate: asIsoDate(p.gazetteDate),
      ndh4FiledAt: asIsoDate(p.ndh4FiledAt),
      auditedStatementDate: asIsoDate(p.auditedStatementDate),
      externalRateEffectiveFrom: asIsoDate(p.externalRateEffectiveFrom),
      externalRateEffectiveTo: asIsoDate(p.externalRateEffectiveTo),
      effectiveFrom: asIsoDate(p.effectiveFrom) ?? '',
      effectiveTo: asIsoDate(p.effectiveTo),
      auditedDepositTotal: p.auditedDepositTotal?.toFixed(2) ?? null,
      auditedPaidUpCapital: p.auditedPaidUpCapital?.toFixed(2) ?? null,
      auditedFreeReserves: p.auditedFreeReserves?.toFixed(2) ?? null,
      accumulatedLosses: p.accumulatedLosses?.toFixed(2) ?? null,
      intangibleAssets: p.intangibleAssets?.toFixed(2) ?? null,
      priorYearDividendPct: p.priorYearDividendPct?.toFixed(2) ?? null,
      externalDepositRateCapPct: p.externalDepositRateCapPct?.toFixed(2) ?? null,
      highestOfferedDepositRatePct: p.highestOfferedDepositRatePct?.toFixed(2) ?? null,
      savingsBenchmarkRatePct: p.savingsBenchmarkRatePct?.toFixed(2) ?? null,
      approvedAt: p.approvedAt?.toISOString() ?? null,
      createdAt: p.createdAt.toISOString(),
    })),
    policyVersions: policyVersions.map((pv) => ({
      id: pv.id,
      versionCode: pv.versionCode,
      legalEntityRef: pv.legalEntityRef,
      legalRegime: pv.legalRegime,
      appliesFrom: asIsoDate(pv.appliesFrom) ?? '',
      appliesUntil: asIsoDate(pv.appliesUntil) ?? '',
      approved: Boolean(pv.approval),
      approvedAt: pv.approval?.approvedAt.toISOString() ?? null,
    })),
    statutoryInputs: statutoryInputs.map((s) => ({
      id: s.id,
      revisionNumber: s.revisionNumber,
      reviewStatus: s.reviewStatus,
      asOfDate: asIsoDate(s.asOfDate) ?? '',
      effectiveFrom: asIsoDate(s.effectiveFrom) ?? '',
      effectiveTo: asIsoDate(s.effectiveTo) ?? '',
      statementPeriodFrom: asIsoDate(s.statementPeriodFrom),
      statementPeriodTo: asIsoDate(s.statementPeriodTo),
      auditedHistoryStatus: s.auditedHistoryStatus,
      unauditedHistoryReason: s.unauditedHistoryReason,
      paidUpEquityShareCapital: s.paidUpEquityShareCapital.toFixed(2),
      auditedFreeReserves: s.auditedFreeReserves?.toFixed(2) ?? null,
      accumulatedLosses: s.accumulatedLosses?.toFixed(2) ?? null,
      intangibleAssets: s.intangibleAssets?.toFixed(2) ?? null,
      excludedCapital: s.excludedCapital?.toFixed(2) ?? null,
      netOwnedFunds: s.netOwnedFunds.toFixed(2),
      auditedDepositTotal: s.auditedDepositTotal?.toFixed(2) ?? null,
      dividendFiscalYear: s.dividendFiscalYear,
      dividendDistributableProfit: s.dividendDistributableProfit?.toFixed(2) ?? null,
      eligibleUnencumberedReserve: s.eligibleUnencumberedReserve.toFixed(2),
      approvedReserveReferenceDate: asIsoDate(s.approvedReserveReferenceDate) ?? '',
      npaStatus: s.npaStatus,
      npaGrossAmount: s.npaGrossAmount.toFixed(2),
      npaProvisionHeld: s.npaProvisionHeld.toFixed(2),
      formulaVersion: s.formulaVersion,
      evidenceHash: s.evidenceHash,
      evidenceArtifactId: s.evidenceArtifactId,
      sourceDocumentRef: s.sourceDocumentRef,
      caReviewerId: s.caReviewerId,
      csReviewerId: s.csReviewerId,
      professionalReviewStatus: s.professionalReviewStatus,
      returnReason: s.returnReason,
      reviewNotes: s.reviewNotes,
      makerId: s.makerId,
      checkerId: s.checkerId,
      approvedAt: s.approvedAt?.toISOString() ?? null,
      createdAt: s.createdAt.toISOString(),
      rule14ScheduleJson: s.rule14ScheduleJson,
      reserveInvestments: s.reserveInvestments.map((it) => ({
        ...it,
        principalAmount: it.principalAmount.toFixed(2),
        eligibleAmount: it.eligibleAmount.toFixed(2),
        valuationDate: asIsoDate(it.valuationDate) ?? '',
        maturityDate: asIsoDate(it.maturityDate),
        createdAt: it.createdAt.toISOString(),
      })),
    })),
    calendars: calendars.map((c) => ({
      ...c,
      lastWorkingDay: asIsoDate(c.lastWorkingDay) ?? '',
      workingDays: Array.isArray(c.workingDaysJson) ? c.workingDaysJson.map(String) : [],
      effectiveFrom: asIsoDate(c.effectiveFrom) ?? '',
      effectiveTo: asIsoDate(c.effectiveTo),
      approvedAt: c.approvedAt?.toISOString() ?? null,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    })),
    calendarResolution,
    reconciliation: {
      currentCompanyDeposits: {
        asOfDate: currentCompanyDeposits.asOfDate,
        totalDepositsFormatted: currentCompanyDeposits.totalDepositsFormatted,
        complete: currentCompanyDeposits.complete,
        incompleteReason: currentCompanyDeposits.incompleteReason,
        branchBreakdown: currentCompanyDeposits.branchBreakdown,
      },
      referenceCompanyDeposits: refDeposits
        ? {
          asOfDate: refDeposits.asOfDate,
          totalDepositsFormatted: refDeposits.totalDepositsFormatted,
          complete: refDeposits.complete,
          incompleteReason: refDeposits.incompleteReason,
          branchBreakdown: refDeposits.branchBreakdown,
        }
        : null,
      profileNofFormatted: profileNofPaise !== null ? formatPaise(profileNofPaise) : null,
      statutoryNofFormatted: statNofPaise !== null ? formatPaise(statNofPaise) : null,
      nofMismatchWithProfile,
      statutoryCeilingFormatted: capacity?.statutoryCeilingFormatted ?? null,
      companyInternalCapFormatted: depositLimits?.maximumDepositLiability?.toFixed(2) ?? null,
      effectiveCeilingFormatted: capacity?.effectiveCeilingFormatted ?? null,
      remainingCapacityFormatted: capacity?.remainingCapacityFormatted ?? null,
      capacityExceeded: capacity?.exceeded ?? false,
    },
    reserveEvaluation: {
      outcome: reserveOutcome.outcome,
      requiredReserveFormatted: reserveOutcome.requiredReserveFormatted,
      eligibleReserveFormatted: reserveOutcome.eligibleReserveFormatted,
      shortfallFormatted: reserveOutcome.shortfallFormatted,
      surplusFormatted: reserveOutcome.surplusFormatted,
      reasons: reserveOutcome.reasons,
      evaluatedItems: invEval.evaluatedItems.map((it) => ({
        ...it,
        principalPaise: undefined,
        eligiblePaise: undefined,
      })),
    },
    evaluationSnapshots: evaluationSnapshots.map((s) => ({
      ...s,
      businessDate: asIsoDate(s.businessDate) ?? '',
      evaluatedAt: s.evaluatedAt.toISOString(),
    })),
    evidenceArtifacts: evidenceArtifacts.map((e) => ({
      ...e,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}

/**
 * Independent CS / Legal Reviewer certification of Companies Act / Nidhi Rules applicability.
 * Cannot be overridden by Super Admin or operational Checker.
 */
export async function certifyApplicabilityRevision(
  actor: NidhiPolicyActor,
  input: { profileId: string; notes: string; reviewDomain?: 'STATUTORY_VERIFICATION' | 'LEGAL_INTERPRETATION' },
) {
  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'read');
    const isProd = isProductionFinancialExecutionEnabled();
    const prof = await resolveNidhiProfessionalDesignationsInTx(tx, actor, { requireVerifiedCredential: isProd });
    const effective = isProd ? prof.verifiedDesignations : prof.designations;
    const domain = input.reviewDomain ?? 'STATUTORY_VERIFICATION';
    if (domain === 'LEGAL_INTERPRETATION') {
      if (!effective.includes('legal_reviewer')) {
        throw new Error('NIDHI_LEGAL_AUTHORITY_REQUIRED');
      }
    } else if (!effective.includes('company_secretary')) {
      throw new Error('NIDHI_CS_AUTHORITY_REQUIRED');
    }

    const target = await tx.nidhiCompanyApplicabilityProfile.findFirst({
      where: { id: input.profileId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!target) throw new Error('NIDHI_APPLICABILITY_PROFILE_NOT_FOUND');
    if (target.makerId === actor.userId) {
      throw new Error('NIDHI_SELF_REVIEW_PROHIBITED');
    }
    if (target.professionalReviewStatus === 'CS_LEGAL_SIGNED') {
      throw new Error('NIDHI_PROFESSIONAL_OVERRIDE_FORBIDDEN');
    }

    const roleLabel = domain === 'LEGAL_INTERPRETATION' ? 'LEGAL' : 'CS';
    const refTag = `${roleLabel}:${actor.userId}`;
    const updated = await tx.nidhiCompanyApplicabilityProfile.update({
      where: { id: target.id },
      data: {
        professionalReviewStatus: 'CS_LEGAL_SIGNED',
        professionalReviewerRef: refTag,
        professionalSignedAt: new Date(),
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_applicability_professionally_certified',
        entityType: 'NidhiCompanyApplicabilityProfile',
        entityId: updated.id,
        newValue: JSON.stringify({
          revision: updated.revision,
          certifiedByRole: roleLabel,
          notes: input.notes.trim().slice(0, 500),
          productionMode: isProd,
        }),
      },
    });
    return updated;
  });
}

/**
 * Independent Chartered Accountant (CA) certification of audited financial inputs, NOF, and Rule 14 reserve.
 * Cannot be overridden by Super Admin or operational Checker.
 */
export async function certifyFinancialNofRevision(
  actor: NidhiPolicyActor,
  input: { statutoryInputId: string; notes: string },
) {
  return prisma.$transaction(async (tx) => {
    await assertActorContext(tx, actor, 'read');
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${actor.tenantId} FOR UPDATE`;
    const isProd = isProductionFinancialExecutionEnabled();
    const prof = await resolveNidhiProfessionalDesignationsInTx(tx, actor, { requireVerifiedCredential: isProd });
    const effective = isProd ? prof.verifiedDesignations : prof.designations;
    if (!effective.includes('chartered_accountant')) {
      throw new Error('NIDHI_CA_AUTHORITY_REQUIRED');
    }

    const target = await tx.nidhiStatutoryInput.findFirst({
      where: { id: input.statutoryInputId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!target) throw new Error('NIDHI_STATUTORY_INPUT_NOT_FOUND');
    if (target.makerId === actor.userId) {
      throw new Error('NIDHI_SELF_REVIEW_PROHIBITED');
    }
    if (target.professionalReviewStatus === 'CA_PROFESSIONALLY_SIGNED') {
      throw new Error('NIDHI_PROFESSIONAL_OVERRIDE_FORBIDDEN');
    }
    if (target.dividendFiscalYear || target.dividendDistributableProfit !== null) {
      if (target.approvedAt || target.reviewStatus !== 'SUBMITTED' || target.checkerId ||
          !target.evidenceArtifactId || !target.dividendFiscalYear || target.dividendDistributableProfit === null ||
          !prof.activeProfessionalGrants.some((grant) => grant.designation === 'chartered_accountant' && grant.branchId === '*')) {
        throw new Error('NIDHI_DIVIDEND_PROFIT_UNVERIFIED');
      }
      await verifyTenantEvidenceArtifactsInTx(tx, actor.tenantId, [target.evidenceArtifactId]);
    }

    const updated = await tx.nidhiStatutoryInput.update({
      where: { id: target.id },
      data: {
        caReviewerId: actor.userId,
        professionalReviewStatus: 'CA_PROFESSIONALLY_SIGNED',
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_financial_nof_ca_certified',
        entityType: 'NidhiStatutoryInput',
        entityId: updated.id,
        newValue: JSON.stringify({
          revisionNumber: updated.revisionNumber,
          certifiedByRole: 'CA',
          evidenceHash: updated.evidenceHash,
          dividendFiscalYear: updated.dividendFiscalYear,
          dividendDistributableProfit: updated.dividendDistributableProfit?.toFixed(2) ?? null,
          notes: input.notes.trim().slice(0, 500),
          productionMode: isProd,
        }),
      },
    });
    return updated;
  });
}
