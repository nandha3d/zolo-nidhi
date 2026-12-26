import { bankSession, sameBankScope } from '@/lib/nidhi/execution/manualBank';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { normalizeModuleList } from '@/types/modules';
import { envReviewerRole, resolveNidhiAuthorityRoleInTx } from './authority';
import { getNidhiEdition, isNidhiStaffScope, NIDHI_APP_TYPE } from './edition';
import { assessNidhiPolicy, type NidhiCommand, type NidhiPolicyFacts } from './policy';
import {
  computeCanonicalPolicyDigestFromFields,
  formatIndiaBusinessDate,
  isValidBusinessDate,
  parseBusinessDateUtc,
} from './regulatory/effectiveContext';
import { isInvalidRegulatoryUrl } from './regulatorySourceCatalogue';

const ALL_POLICY_FAMILIES = Array.from({ length: 13 }, (_, i) => `N${String(i + 1).padStart(2, '0')}`);

export function computeCanonicalPolicyDigest(version: {
  versionCode: string;
  legalEntityRef: string;
  legalRegime: string;
  appliesFrom: Date;
  appliesUntil: Date;
  sourceRegister: unknown;
}): string {
  return computeCanonicalPolicyDigestFromFields({
    versionCode: version.versionCode,
    legalEntityRef: version.legalEntityRef,
    legalRegime: version.legalRegime,
    appliesFrom: version.appliesFrom.toISOString().slice(0, 10),
    appliesUntil: version.appliesUntil.toISOString().slice(0, 10),
    sourceRegister: version.sourceRegister,
  });
}

export type NidhiPolicyActor = Readonly<{ tenantId: string; appType: string; branchId: string; userId: string; role: string }>;
type Tx = Prisma.TransactionClient;

const reference = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,127}$/i);
const evidenceHash = z.string().regex(/^[a-f0-9]{64}$/i).transform((value) => value.toLowerCase());
const ruleId = z.string().regex(/^N(?:0[1-9]|1[0-3])$/);
const ruleOutcomes = z.record(ruleId, z.enum(['PASS', 'FAIL', 'UNRESOLVED']));
const sourceRegister = z.array(z.object({
  sourceId: z.string().trim().min(1).max(64).optional(),
  ruleId,
  url: z.string().url().refine((value) => value.startsWith('https://')),
  section: z.string().trim().min(1).max(191),
  title: z.string().trim().min(1).max(191).optional(),
  statuteRef: z.string().trim().min(1).max(191).optional(),
  reviewStatus: z.enum(['OFFICIAL_PORTAL', 'OFFICIAL_ARCHIVE_PENDING', 'OFFICIAL_ARCHIVE_VERIFIED', 'SYNTHETIC_TRAINING_FIXTURE']).optional(),
}).strict()).min(1).refine((sources) => new Set(sources.map((source) => source.ruleId)).size === sources.length);
const proposal = z.object({
  versionCode: reference,
  legalEntityRef: reference,
  legalRegime: reference,
  evidenceHash,
  appliesFrom: z.date(),
  appliesUntil: z.date(),
  sourceRegister,
}).strict().refine((input) => input.appliesFrom < input.appliesUntil);

export function sandboxPolicyReviewerRole(userId: string | undefined): 'maker' | 'checker' | null {
  return envReviewerRole(userId);
}

export async function assertSandboxPolicyAuthority(tx: Tx, actor: NidhiPolicyActor, operation: 'make' | 'check' | 'evaluate') {
  const edition = getNidhiEdition();
  const reviewer = await resolveNidhiAuthorityRoleInTx(tx, {
    tenantId: actor.tenantId,
    branchId: actor.branchId,
    userId: actor.userId,
  });
  const live = bankSession();
  if ((live ? !sameBankScope(actor) : !edition || !isNidhiStaffScope(edition, actor)) || !actor.branchId ||
      !reviewer || (operation === 'make' && reviewer !== 'maker') ||
      (operation === 'check' && reviewer !== 'checker')) {
    throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  }
  const { tenantId, appType, branchId, userId, role } = actor;
  const user = await tx.user.findFirst({
    where: { id: userId, tenantId, appType, role, status: 'active', deletedAt: null,
      tenant: { status: 'active', deletedAt: null } },
    select: { branchId: true },
  });
  if (!user || (live && user.branchId !== branchId) || !['admin', 'superadmin'].includes(role) || (role === 'admin' && user.branchId !== branchId)) {
    throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  }
  const branch = await tx.branch.findFirst({
    where: {
      id: branchId,
      tenantId,
      status: 'active',
      deletedAt: null,
      ...(role === 'superadmin'
        ? { OR: [{ superadminId: userId }, ...(user.branchId ? [{ id: user.branchId }] : [])] }
        : {}),
    },
    select: { enabledModules: true },
  });
  const grant = await tx.userBranchModule.findUnique({
    where: { userId_branchId: { userId, branchId } },
    select: { enabledModules: true },
  });
  if (!branch || !normalizeModuleList(branch.enabledModules).includes(NIDHI_APP_TYPE) ||
      (grant && !normalizeModuleList(grant.enabledModules).includes(NIDHI_APP_TYPE))) {
    throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  }
}

export function listSandboxPolicyVersions(actor: NidhiPolicyActor) {
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const versions = await tx.nidhiPolicyVersion.findMany({
      where: { tenantId: actor.tenantId, appType: actor.appType },
      select: { id: true, versionCode: true, legalEntityRef: true, legalRegime: true, appliesFrom: true, appliesUntil: true,
        sourceRegister: true, approval: { select: { approvedAt: true } } },
      orderBy: [{ appliesFrom: 'desc' }, { id: 'desc' }],
    });
    return versions.map((version) => ({ ...version, canonicalDigest: computeCanonicalPolicyDigest(version) }));
  });
}

/** Offline governance service for synthetic evidence. Company policy is tenant/module scoped. */
export function proposeSandboxPolicyVersion(actor: NidhiPolicyActor, input: z.input<typeof proposal>) {
  const proposed = proposal.parse(input);
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'make');
    const created = await tx.nidhiPolicyVersion.create({ data: {
      ...proposed, tenantId: actor.tenantId, appType: actor.appType,
      makerId: actor.userId, makerBranchId: actor.branchId,
    } });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_policy_version_proposed',
        entityType: 'nidhi_policy_version',
        entityId: created.id,
        newValue: JSON.stringify({
          versionCode: created.versionCode,
          legalEntityRef: created.legalEntityRef,
          legalRegime: created.legalRegime,
          evidenceHash: created.evidenceHash,
          makerBranchId: actor.branchId,
          appliesFrom: created.appliesFrom.toISOString().slice(0, 10),
          appliesUntil: created.appliesUntil.toISOString().slice(0, 10),
        }),
      },
    });
    return created;
  });
}

export function approveSandboxPolicyVersion(
  actor: NidhiPolicyActor,
  versionId: string,
  signedHash: string,
  options?: { requireCompleteFamilies?: boolean; expectedCanonicalDigest?: string; asOf?: Date },
) {
  const signedEvidenceHash = evidenceHash.parse(signedHash);
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'check');
    const { tenantId, appType } = actor;
    // Legal policy applies to the entity. Serializing on its tenant row prevents overlapping
    // approvals from different branches from passing the same interval check.
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
    const version = await tx.nidhiPolicyVersion.findUnique({
      where: { tenantId_appType_id: { tenantId, appType, id: versionId } },
      include: { approval: true },
    });
    if (!version) throw new Error('NIDHI_POLICY_VERSION_NOT_FOUND');
    if (version.makerId === actor.userId) throw new Error('NIDHI_POLICY_SELF_APPROVAL');
    const terminalLog = await tx.auditLog.findFirst({
      where: {
        tenantId,
        entityType: 'nidhi_policy_version',
        entityId: versionId,
        action: { in: ['nidhi_policy_version_rejected', 'nidhi_policy_version_revoked'] },
      },
      select: { action: true },
    });
    if (terminalLog?.action === 'nidhi_policy_version_revoked') {
      throw new Error('NIDHI_POLICY_REVOKED');
    }
    if (terminalLog) throw new Error('NIDHI_POLICY_ALREADY_REJECTED');
    if (version.approval) {
      if (version.approval.checkerId === actor.userId && version.approval.signedEvidenceHash === signedEvidenceHash) {
        return version.approval;
      }
      throw new Error('NIDHI_POLICY_ALREADY_APPROVED');
    }
    // P0-02: Canonical digest verification and N01-N13 regulatory completeness checks are mandatory
    // across all callers, including legacy APIs.
    const expectedDigest = options?.expectedCanonicalDigest?.trim().toLowerCase();
    if (!expectedDigest) {
      throw new Error('NIDHI_POLICY_DIGEST_REQUIRED');
    }
    const actualDigest = computeCanonicalPolicyDigest(version);
    if (actualDigest !== expectedDigest) {
      throw new Error('NIDHI_POLICY_DIGEST_MISMATCH');
    }
    const reg = Array.isArray(version.sourceRegister)
      ? (version.sourceRegister as Array<{ ruleId?: string; url?: string }>)
      : [];
    const covered = new Set(reg.map((r) => String(r.ruleId ?? '')));
    const missing = ALL_POLICY_FAMILIES.filter((f) => !covered.has(f));
    if (missing.length > 0) {
      throw new Error('NIDHI_POLICY_INCOMPLETE_FAMILIES');
    }
    if (reg.some((r) => typeof r.url !== 'string' || isInvalidRegulatoryUrl(r.url))) {
      throw new Error('NIDHI_INVALID_REGULATORY_SOURCE_URL');
    }
    const now = options?.asOf ?? new Date();
    if (version.appliesUntil <= now) throw new Error('NIDHI_POLICY_EXPIRED');
    const overlap = await tx.nidhiPolicyVersion.findFirst({
      where: { tenantId, appType, approval: { isNot: null },
        appliesFrom: { lt: version.appliesUntil }, appliesUntil: { gt: version.appliesFrom } },
      select: { id: true },
    });
    if (overlap) {
      // Allow re-using a window only if the prior overlapping version was revoked.
      const overlapRevoked = await tx.auditLog.findFirst({
        where: {
          tenantId,
          entityType: 'nidhi_policy_version',
          entityId: overlap.id,
          action: 'nidhi_policy_version_revoked',
        },
        select: { id: true },
      });
      if (!overlapRevoked) throw new Error('NIDHI_POLICY_INTERVAL_OVERLAP');
    }
    const approval = await tx.nidhiPolicyApproval.create({ data: {
      tenantId, appType, versionId, signedEvidenceHash,
      checkerId: actor.userId, checkerBranchId: actor.branchId,
    } });
    await tx.auditLog.create({
      data: {
        tenantId,
        userId: actor.userId,
        action: 'nidhi_policy_version_approved',
        entityType: 'nidhi_policy_version',
        entityId: versionId,
        newValue: JSON.stringify({
          versionCode: version.versionCode,
          signedEvidenceHash,
          canonicalDigest: computeCanonicalPolicyDigest(version),
          checkerBranchId: actor.branchId,
          approvedAt: approval.approvedAt.toISOString(),
        }),
      },
    });
    return approval;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export function activateSandboxPolicyVersion(
  actor: NidhiPolicyActor,
  versionId: string,
  authorizationNote: string,
) {
  const note = rejectionReasonSchema.parse(authorizationNote);
  if (actor.role !== 'superadmin') {
    throw new Error('NIDHI_OWNER_ACTIVATION_REQUIRED');
  }
  return prisma.$transaction(async (tx) => {
    const { tenantId, appType, branchId, userId } = actor;
    const edition = getNidhiEdition();
    if (!edition || !isNidhiStaffScope(edition, actor) || !branchId) {
      throw new Error('NIDHI_OWNER_ACTIVATION_REQUIRED');
    }
    const user = await tx.user.findFirst({
      where: {
        id: userId,
        tenantId,
        appType,
        role: 'superadmin',
        status: 'active',
        deletedAt: null,
        tenant: { status: 'active', deletedAt: null },
      },
      select: { id: true },
    });
    if (!user) throw new Error('NIDHI_OWNER_ACTIVATION_REQUIRED');

    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
    const version = await tx.nidhiPolicyVersion.findUnique({
      where: { tenantId_appType_id: { tenantId, appType, id: versionId } },
      include: { approval: true },
    });
    if (!version) throw new Error('NIDHI_POLICY_VERSION_NOT_FOUND');
    if (version.makerId === userId) throw new Error('NIDHI_POLICY_SELF_APPROVAL');
    if (!version.approval) throw new Error('NIDHI_POLICY_APPROVAL_REQUIRED_BEFORE_ACTIVATION');
    if (version.appliesUntil <= new Date()) throw new Error('NIDHI_POLICY_EXPIRED');

    const logs = await tx.auditLog.findMany({
      where: {
        tenantId,
        entityType: 'nidhi_policy_version',
        entityId: versionId,
        action: { in: ['nidhi_policy_version_rejected', 'nidhi_policy_version_revoked', 'nidhi_policy_version_activated'] },
      },
      select: { action: true, userId: true, createdAt: true, newValue: true },
    });
    if (logs.some((l) => l.action === 'nidhi_policy_version_revoked')) {
      throw new Error('NIDHI_POLICY_REVOKED');
    }
    if (logs.some((l) => l.action === 'nidhi_policy_version_rejected')) {
      throw new Error('NIDHI_POLICY_ALREADY_REJECTED');
    }
    const existingActivation = logs.find((l) => l.action === 'nidhi_policy_version_activated');
    if (existingActivation) {
      if (existingActivation.userId === userId) {
        return {
          versionId,
          versionCode: version.versionCode,
          activatedBy: userId,
          activatedAt: existingActivation.createdAt.toISOString(),
          note,
          confersStatutoryAuthority: false as const,
        };
      }
      throw new Error('NIDHI_POLICY_ALREADY_ACTIVATED');
    }

    const activatedAt = new Date();
    await tx.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'nidhi_policy_version_activated',
        entityType: 'nidhi_policy_version',
        entityId: versionId,
        newValue: JSON.stringify({
          versionCode: version.versionCode,
          activatedBy: userId,
          branchId,
          note,
          canonicalDigest: computeCanonicalPolicyDigest(version),
          activatedAt: activatedAt.toISOString(),
          confersStatutoryAuthority: false,
        }),
      },
    });
    return {
      versionId,
      versionCode: version.versionCode,
      activatedBy: userId,
      activatedAt: activatedAt.toISOString(),
      note,
      confersStatutoryAuthority: false as const,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export function revokeSandboxPolicyVersion(actor: NidhiPolicyActor, versionId: string, reason: string) {
  const parsedReason = rejectionReasonSchema.parse(reason);
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'check');
    const { tenantId, appType } = actor;
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
    const version = await tx.nidhiPolicyVersion.findUnique({
      where: { tenantId_appType_id: { tenantId, appType, id: versionId } },
      include: { approval: true },
    });
    if (!version) throw new Error('NIDHI_POLICY_VERSION_NOT_FOUND');
    if (!version.approval) throw new Error('NIDHI_POLICY_NOT_APPROVED');
    const existingRevocation = await tx.auditLog.findFirst({
      where: {
        tenantId,
        entityType: 'nidhi_policy_version',
        entityId: versionId,
        action: 'nidhi_policy_version_revoked',
      },
      select: { id: true },
    });
    if (existingRevocation) throw new Error('NIDHI_POLICY_ALREADY_REVOKED');
    const revokedAt = new Date();
    await tx.auditLog.create({
      data: {
        tenantId,
        userId: actor.userId,
        action: 'nidhi_policy_version_revoked',
        entityType: 'nidhi_policy_version',
        entityId: versionId,
        newValue: JSON.stringify({
          versionCode: version.versionCode,
          checkerId: actor.userId,
          checkerBranchId: actor.branchId,
          reason: parsedReason,
          revokedAt: revokedAt.toISOString(),
        }),
      },
    });
    return {
      versionId,
      versionCode: version.versionCode,
      revokedBy: actor.userId,
      revokedAt: revokedAt.toISOString(),
      reason: parsedReason,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

const rejectionReasonSchema = z.string().trim().min(8).max(500);

export function rejectSandboxPolicyVersion(actor: NidhiPolicyActor, versionId: string, reason: string) {
  const parsedReason = rejectionReasonSchema.parse(reason);
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'check');
    const { tenantId, appType } = actor;
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
    const version = await tx.nidhiPolicyVersion.findUnique({
      where: { tenantId_appType_id: { tenantId, appType, id: versionId } },
      include: { approval: true },
    });
    if (!version) throw new Error('NIDHI_POLICY_VERSION_NOT_FOUND');
    if (version.makerId === actor.userId) throw new Error('NIDHI_POLICY_SELF_APPROVAL');
    if (version.approval) throw new Error('NIDHI_POLICY_ALREADY_APPROVED');
    const existingRejection = await tx.auditLog.findFirst({
      where: {
        tenantId,
        entityType: 'nidhi_policy_version',
        entityId: versionId,
        action: 'nidhi_policy_version_rejected',
      },
      select: { id: true },
    });
    if (existingRejection) throw new Error('NIDHI_POLICY_ALREADY_REJECTED');
    const rejectedAt = new Date();
    await tx.auditLog.create({
      data: {
        tenantId,
        userId: actor.userId,
        action: 'nidhi_policy_version_rejected',
        entityType: 'nidhi_policy_version',
        entityId: versionId,
        newValue: JSON.stringify({
          versionCode: version.versionCode,
          checkerId: actor.userId,
          checkerBranchId: actor.branchId,
          reason: parsedReason,
          rejectedAt: rejectedAt.toISOString(),
        }),
      },
    });
    return {
      versionId,
      versionCode: version.versionCode,
      rejectedBy: actor.userId,
      rejectedAt: rejectedAt.toISOString(),
      reason: parsedReason,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

type Assessment = Readonly<{
  decisionRef: string;
  subjectRef: string;
  command: NidhiCommand;
  facts: NidhiPolicyFacts | null;
  valueDate?: string;
  customerEvidence?: Prisma.InputJsonObject;
}>;

/** Persist the initial assessment for an idempotency reference without authorizing execution. */
export async function recordSandboxPolicyDecision(actor: NidhiPolicyActor, input: Assessment) {
  const { tenantId, appType, branchId, userId } = actor;
  const { command, facts } = input;
  const decisionRef = reference.parse(input.decisionRef);
  const subjectRef = reference.parse(input.subjectRef);
  if (facts && (facts.tenantId !== tenantId || facts.appType !== appType ||
      facts.branchId !== branchId || facts.subjectId !== subjectRef || facts.command !== command)) {
    throw new Error('NIDHI_POLICY_FACTS_SCOPE_MISMATCH');
  }
  const orderedFacts = facts ? {
    ref: reference.parse(facts.ref),
    policyVersionId: reference.parse(facts.policyVersionId),
    observedAt: facts.observedAt.toISOString(),
    validUntil: facts.validUntil.toISOString(),
    existingObligation: facts.existingObligation === true,
    rules: Object.fromEntries(Object.entries(ruleOutcomes.parse(facts.rules)).sort(([left], [right]) => left.localeCompare(right))),
  } : null;
  const inputHash = createHash('sha256').update(JSON.stringify({
    userId, subjectRef, command, facts: orderedFacts, customerEvidence: input.customerEvidence,
  })).digest('hex');
  const where = { tenantId_appType_branchId_decisionRef: { tenantId, appType, branchId, decisionRef } };

  return prisma.$transaction(async (tx) => {
    const permission = input.customerEvidence?.purpose === 'customer_evidence_review' ? 'check' :
      /^(ledger|nidhi|evidence)-[a-f0-9]{64}$/.test(decisionRef) ? 'make' : 'evaluate';
    await assertSandboxPolicyAuthority(tx, actor, permission);
    const prior = await tx.nidhiPolicyDecision.findUnique({ where });
    if (prior) {
      if (prior.inputHash !== inputHash) throw new Error('NIDHI_POLICY_DECISION_REFERENCE_CONFLICT');
      return prior;
    }
    const evaluatedAt = new Date();
    const hasExplicitValueDate = Boolean(input.valueDate && isValidBusinessDate(input.valueDate));
    const resolvedValueDate = hasExplicitValueDate
      ? input.valueDate!
      : formatIndiaBusinessDate(evaluatedAt);
    // Use UTC midnight when an explicit YYYY-MM-DD valueDate is provided; otherwise use evaluatedAt
    // so intraday policy windows (e.g. [now-60s, now+1h)) match consistently.
    const lookupInstant = hasExplicitValueDate ? parseBusinessDateUtc(resolvedValueDate) : evaluatedAt;
    const candidatePolicies = await tx.nidhiPolicyVersion.findMany({
      where: { tenantId, appType, approval: { is: { approvedAt: { lte: evaluatedAt } } },
        appliesFrom: { lte: lookupInstant }, appliesUntil: { gt: lookupInstant } },
      include: { approval: true },
      orderBy: [{ appliesFrom: 'desc' }, { createdAt: 'desc' }],
    });
    const candidateIds = candidatePolicies.map((p) => p.id);
    const revokedLogs = candidateIds.length
      ? await tx.auditLog.findMany({
          where: {
            tenantId,
            entityType: 'nidhi_policy_version',
            entityId: { in: candidateIds },
            action: { in: ['nidhi_policy_version_revoked', 'nidhi_policy_version_rejected'] },
            createdAt: { lte: evaluatedAt },
          },
          select: { entityId: true },
        })
      : [];
    const excludedPolicyIds = new Set(revokedLogs.map((l) => l.entityId).filter((v): v is string => Boolean(v)));
    const activePolicies = candidatePolicies.filter((p) => !excludedPolicyIds.has(p.id));
    const policy = activePolicies.length === 1 ? activePolicies[0] : null;
    const version = policy?.approval ? {
      ...policy, status: 'APPROVED' as const, checkerId: policy.approval.checkerId,
    } : null;
    const reviewedSources = sourceRegister.safeParse(policy?.sourceRegister);
    const signedRules = new Set(reviewedSources.success ? reviewedSources.data.map((source) => source.ruleId) : []);
    const verifiedFacts = facts && orderedFacts ? {
      ...facts, rules: Object.fromEntries(Object.entries(orderedFacts.rules).filter(([rule]) => signedRules.has(rule))),
    } : null;
    const result = assessNidhiPolicy(command, { tenantId, appType, branchId, subjectId: subjectRef }, version, verifiedFacts, lookupInstant);
    try {
      return await tx.nidhiPolicyDecision.create({ data: {
        tenantId, appType, branchId, actorId: userId, subjectRef, decisionRef, command, inputHash, evaluatedAt,
        evaluation: { ...result, ...(bankSession() ? { manualReleaseId:bankSession()!.releaseId } : {}), rules: [...result.rules], valueDate: resolvedValueDate, facts: orderedFacts, customerEvidence: input.customerEvidence },
      } });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const existing = await tx.nidhiPolicyDecision.findUnique({ where });
      if (!existing || existing.inputHash !== inputHash) throw new Error('NIDHI_POLICY_DECISION_REFERENCE_CONFLICT');
      return existing;
    }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}
