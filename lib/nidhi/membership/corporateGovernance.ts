import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiEvidenceHash, nidhiReference } from '../approvalIntent';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';
import { depositCalendarDay } from '../deposits/calculation';
import { computeNidhiPollVoteWeights } from './corporateActionEngine';

type Actor = NidhiPolicyActor;

export const createCorporateMeetingSchema = z.object({
  meetingType: z.enum(['BOARD', 'AGM', 'EGM']),
  title: z.string().trim().min(3).max(191),
  meetingDate: z.iso.date(),
  noticeDate: z.iso.date().optional(),
  quorumRequired: z.number().int().positive().max(100000),
  attendeesPresent: z.number().int().nonnegative().max(100000).optional(),
  noticeEvidenceHash: nidhiEvidenceHash.optional(),
  minutesEvidenceHash: nidhiEvidenceHash.optional(),
}).strict();

export function createCorporateMeeting(
  actor: Actor,
  input: z.input<typeof createCorporateMeetingSchema>,
) {
  const parsed = createCorporateMeetingSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const meeting = await tx.nidhiCorporateMeeting.create({
      data: {
        ...scope,
        meetingType: parsed.meetingType,
        title: parsed.title,
        meetingDate: depositCalendarDay(parsed.meetingDate),
        noticeDate: parsed.noticeDate ? depositCalendarDay(parsed.noticeDate) : null,
        quorumRequired: parsed.quorumRequired,
        attendeesPresent: parsed.attendeesPresent ?? null,
        noticeEvidenceHash: parsed.noticeEvidenceHash ?? null,
        minutesEvidenceHash: parsed.minutesEvidenceHash ?? null,
        status: parsed.noticeEvidenceHash ? 'NOTICE_ISSUED' : 'DRAFT',
        makerId: actor.userId,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_corporate_meeting_created',
        entityType: 'nidhi_corporate_meeting',
        entityId: meeting.id,
        newValue: JSON.stringify({ meetingType: parsed.meetingType, meetingDate: parsed.meetingDate, quorumRequired: parsed.quorumRequired }),
      },
    });
    return meeting;
  });
}

export function certifyCorporateMeeting(
  actor: Actor,
  input: { meetingId: string; attendeesPresent: number; minutesEvidenceHash: string },
) {
  const meetingId = nidhiReference.parse(input.meetingId);
  const attendeesPresent = z.number().int().nonnegative().max(100000).parse(input.attendeesPresent);
  const minutesEvidenceHash = nidhiEvidenceHash.parse(input.minutesEvidenceHash);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const meeting = await tx.nidhiCorporateMeeting.findFirstOrThrow({ where: { ...scope, id: meetingId } });
    if (meeting.status === 'MINUTES_CERTIFIED') {
      if (meeting.minutesEvidenceHash === minutesEvidenceHash && meeting.attendeesPresent === attendeesPresent) {
        return meeting;
      }
      throw new Error('NIDHI_MEETING_CERTIFICATION_BLOCKED');
    }
    if (meeting.makerId === actor.userId) {
      throw new Error('NIDHI_MEETING_CERTIFICATION_BLOCKED');
    }
    if (attendeesPresent < meeting.quorumRequired) {
      throw new Error('NIDHI_MEETING_CERTIFICATION_BLOCKED');
    }
    const evidence = await tx.nidhiEncryptedEvidence.findFirst({
      where: { ...scope, checksumSha256: minutesEvidenceHash, sizeBytes: { gt: 0 } },
      select: { id: true },
    });
    if (!evidence) {
      throw new Error('NIDHI_MEETING_CERTIFICATION_BLOCKED');
    }
    const updated = await tx.nidhiCorporateMeeting.update({
      where: { id: meeting.id },
      data: {
        attendeesPresent,
        minutesEvidenceHash,
        status: 'MINUTES_CERTIFIED',
        certifiedById: actor.userId,
        certifiedAt: new Date(),
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_corporate_meeting_certified',
        entityType: 'nidhi_corporate_meeting',
        entityId: updated.id,
        newValue: JSON.stringify({ attendeesPresent, minutesEvidenceHash }),
      },
    });
    return updated;
  });
}

export const createFilingObligationSchema = z.object({
  sourceType: z.enum(['CORPORATE_ACTION', 'MEETING', 'ALLOTMENT', 'DIVIDEND']),
  sourceId: nidhiReference,
  formCandidate: z.string().trim().regex(/^[A-Z0-9-]{2,16}$/),
  dueDate: z.iso.date().nullable().optional(),
}).strict();

export function createFilingObligation(
  actor: Actor,
  input: z.input<typeof createFilingObligationSchema>,
) {
  const parsed = createFilingObligationSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const filing = await tx.nidhiFilingObligation.create({
      data: {
        ...scope,
        sourceType: parsed.sourceType,
        sourceId: parsed.sourceId,
        formCandidate: parsed.formCandidate,
        // Due date stays null until CS explicitly supplies one; never hardcoded.
        dueDate: parsed.dueDate ? depositCalendarDay(parsed.dueDate) : null,
        status: 'PENDING_CS_REVIEW',
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_filing_obligation_created',
        entityType: 'nidhi_filing_obligation',
        entityId: filing.id,
        newValue: JSON.stringify({ sourceType: parsed.sourceType, sourceId: parsed.sourceId, formCandidate: parsed.formCandidate }),
      },
    });
    return filing;
  });
}

export function attachFilingEvidence(
  actor: Actor,
  input: { filingId: string; acknowledgementRef: string; evidenceHash: string },
) {
  const filingId = nidhiReference.parse(input.filingId);
  const acknowledgementRef = z.string().trim().min(3).max(128).parse(input.acknowledgementRef);
  const evidenceHash = nidhiEvidenceHash.parse(input.evidenceHash);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const filing = await tx.nidhiFilingObligation.findFirstOrThrow({ where: { ...scope, id: filingId } });
    if (filing.status === 'VERIFIED') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    const evidence = await tx.nidhiEncryptedEvidence.findFirst({
      where: { ...scope, checksumSha256: evidenceHash, sizeBytes: { gt: 0 } },
      select: { id: true },
    });
    if (!evidence) throw new Error('NIDHI_ACTION_EVIDENCE_REQUIRED');
    const updated = await tx.nidhiFilingObligation.update({
      where: { id: filing.id },
      data: {
        acknowledgementRef,
        evidenceHash,
        attachedById: actor.userId,
        status: 'EVIDENCE_ATTACHED',
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_filing_evidence_attached',
        entityType: 'nidhi_filing_obligation',
        entityId: updated.id,
        newValue: JSON.stringify({ acknowledgementRef, evidenceHash }),
      },
    });
    return updated;
  });
}

export function verifyFilingObligation(actor: Actor, input: { filingId: string }) {
  const filingId = nidhiReference.parse(input.filingId);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const filing = await tx.nidhiFilingObligation.findFirstOrThrow({ where: { ...scope, id: filingId } });
    if (filing.status === 'VERIFIED') return filing;
    if (filing.status !== 'EVIDENCE_ATTACHED' || !filing.evidenceHash || !filing.attachedById) {
      throw new Error('NIDHI_ACTION_EVIDENCE_REQUIRED');
    }
    if (filing.attachedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }
    const updated = await tx.nidhiFilingObligation.update({
      where: { id: filing.id },
      data: {
        status: 'VERIFIED',
        verifiedById: actor.userId,
        verifiedAt: new Date(),
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_filing_obligation_verified',
        entityType: 'nidhi_filing_obligation',
        entityId: updated.id,
        newValue: JSON.stringify({ acknowledgementRef: updated.acknowledgementRef, evidenceHash: updated.evidenceHash }),
      },
    });
    return updated;
  });
}

export async function previewCompanyPollVoteCap(actor: Actor, capPct = '5') {
  const entity = { tenantId: actor.tenantId, appType: actor.appType };
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const [allotments, transfers] = await Promise.all([
      tx.nidhiShareAllotment.findMany({
        where: { ...entity, event: { reversal: { is: null } } },
        select: { memberProfileId: true, shareCount: true },
      }),
      tx.nidhiShareTransfer.findMany({
        where: { ...entity, status: 'EXECUTED' },
        select: { fromMemberId: true, toMemberId: true, shares: true },
      }),
    ]);
    const balances = new Map<string, number>();
    for (const a of allotments) balances.set(a.memberProfileId, (balances.get(a.memberProfileId) ?? 0) + a.shareCount);
    for (const t of transfers) {
      balances.set(t.fromMemberId, (balances.get(t.fromMemberId) ?? 0) - t.shares);
      balances.set(t.toMemberId, (balances.get(t.toMemberId) ?? 0) + t.shares);
    }
    const holders = [...balances.entries()]
      .filter(([, shares]) => shares > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, shares]) => ({ ref: `MBR-***${id.replace(/[^a-zA-Z0-9]/g, '').slice(-4) || '0000'}`, shares }));
    return computeNidhiPollVoteWeights(holders, capPct);
  });
}
