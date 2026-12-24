import { createHash } from 'node:crypto';
import { Prisma, type NidhiShareTransfer } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { formatBusinessDate } from '@/lib/businessTime';
import {
  lockSandboxLedger,
  openSandboxLedgerPeriod,
  postNidhiSandboxEventInTx,
  requireNidhiSandboxDecision,
  runNidhiLedgerTransaction,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { nidhiApprovalIntentRef, nidhiCount, nidhiEvidenceHash, nidhiReference } from '../approvalIntent';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';
import { lockNidhiMemberAndDeposits } from '../deposits/accountLocks';
import { depositCalendarDay } from '../deposits/calculation';
import { nidhiMemberShareCount, requireNidhiMember } from './members';
import { certificateDeliveryDueDate, planCertificateSplit } from './shareClaimsRules';
import { NIDHI_STATUTORY_MINIMUM_MEMBERS } from '../regulatory/clauseCatalogue';
import { computeNidhiDividendEntitlements, dividendDeclarationSchema, type DividendTerms } from './dividendFiscalFacts';
export { computeNidhiDividendEntitlements, dividendDeclarationSchema } from './dividendFiscalFacts';
import { evaluateEntityRule84TransferCapacityInTx, readShareRestrictionIdentity } from './shareRestrictions';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;

export function issueOrReprintNidhiShareCertificate(
  actor: Actor,
  input: {
    allotmentId: string;
    serialNumber: string;
    templateVersion: string;
    supersedesId?: string;
  },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const allotment = await tx.nidhiShareAllotment.findFirstOrThrow({
      where: { id: input.allotmentId, ...scope },
      include: { event: { select: { reversal: { select: { id: true } } } } },
    });
    if (allotment.event.reversal) throw new Error('NIDHI_SHARE_ALLOTMENT_REVERSED');

    const prior = input.supersedesId ? await tx.nidhiShareCertificate.findFirstOrThrow({
      where: { id: input.supersedesId, ...scope, allotmentId: allotment.id },
    }) : null;
    const certificatePosition = prior ?? allotment;
    const existingSerial = await tx.nidhiShareCertificate.findUnique({
      where: { tenantId_appType_serialNumber: { tenantId: actor.tenantId, appType: actor.appType, serialNumber: input.serialNumber } },
    });
    if (existingSerial) {
      if (existingSerial.branchId !== scope.branchId || existingSerial.allotmentId !== allotment.id ||
          existingSerial.memberProfileId !== certificatePosition.memberProfileId || existingSerial.serialNumber !== input.serialNumber ||
          existingSerial.distinctiveFrom !== certificatePosition.distinctiveFrom || existingSerial.distinctiveTo !== certificatePosition.distinctiveTo ||
          existingSerial.shareCount !== certificatePosition.shareCount ||
          existingSerial.templateVersion !== input.templateVersion || existingSerial.supersedesId !== (input.supersedesId ?? null)) {
        throw new Error('NIDHI_SHARE_CERTIFICATE_REQUEST_CONFLICT');
      }
      return existingSerial;
    }
    const certificateHistory = await tx.nidhiShareCertificate.findMany({
      where: { ...scope, allotmentId: allotment.id }, select: { id: true, status: true, distinctiveFrom: true, distinctiveTo: true },
    });
    if (!prior && certificateHistory.length > 0) {
      throw new Error('NIDHI_SHARE_CERTIFICATE_ALREADY_ACTIVE');
    }
    if (!prior && await tx.nidhiShareTransfer.findFirst({ where: { ...scope, fromMemberId: allotment.memberProfileId,
      status: 'EXECUTED', createdAt: { gte: allotment.allotmentDate } }, select: { id: true } })) {
      throw new Error('NIDHI_SHARE_CERTIFICATE_RANGE_CONFLICT');
    }
    if (certificatePosition.distinctiveTo - certificatePosition.distinctiveFrom + 1 !== certificatePosition.shareCount ||
        certificateHistory.some((cert) => cert.status === 'ACTIVE' && cert.id !== prior?.id &&
          cert.distinctiveFrom <= certificatePosition.distinctiveTo && cert.distinctiveTo >= certificatePosition.distinctiveFrom)) {
      throw new Error('NIDHI_SHARE_CERTIFICATE_RANGE_CONFLICT');
    }
    if (prior) {
      if (prior.status !== 'ACTIVE') throw new Error('NIDHI_SHARE_CERTIFICATE_REQUEST_CONFLICT');
      await tx.nidhiShareCertificate.update({ where: { id: prior.id }, data: { status: 'SUPERSEDED' } });
    }

    const artifactHash = createHash('sha256')
      .update(JSON.stringify([allotment.id, input.serialNumber, certificatePosition.distinctiveFrom, certificatePosition.distinctiveTo, input.templateVersion]))
      .digest('hex');

    return tx.nidhiShareCertificate.create({
      data: {
        ...scope,
        memberProfileId: certificatePosition.memberProfileId,
        allotmentId: allotment.id,
        serialNumber: input.serialNumber,
        distinctiveFrom: certificatePosition.distinctiveFrom,
        distinctiveTo: certificatePosition.distinctiveTo,
        shareCount: certificatePosition.shareCount,
        templateVersion: input.templateVersion,
        artifactHash,
        supersedesId: input.supersedesId ?? null,
        status: 'ACTIVE',
        issuedBy: actor.userId,
        deliveryDueDate: certificateDeliveryDueDate(prior ? 'TRANSFER' : 'ALLOTMENT', allotment.allotmentDate),
      },
    });
  });
}

export function shareTransferIntentRef(
  actor: Actor,
  input: { requestKey: string; fromMemberId: string; toMemberId: string; shares: number; reason: string },
) {
  return nidhiApprovalIntentRef(actor, 'transferShares', input.fromMemberId, [
    input.requestKey,
    input.fromMemberId,
    input.toMemberId,
    input.shares,
    input.reason,
  ]);
}

async function applyCertificateSplitInTx(
  tx: Tx,
  scope: { tenantId: string; appType: string; branchId: string },
  actor: Actor,
  fromMemberId: string,
  toMemberId: string,
  shares: number,
  transferId: string,
  fullConsumeStatus: 'TRANSFERRED' | 'TRANSMITTED',
) {
  const activeCerts = await tx.nidhiShareCertificate.findMany({
    where: { ...scope, memberProfileId: fromMemberId, status: 'ACTIVE' },
    orderBy: [{ distinctiveFrom: 'asc' }, { id: 'asc' }],
  });
  const held = await nidhiMemberShareCount(tx, actor, fromMemberId);
  // A transfer row is inserted before certificate mutation in the same transaction.
  if (activeCerts.length === 0 || activeCerts.reduce((sum, cert) => sum + cert.shareCount, 0) !== held + shares) {
    throw new Error('NIDHI_SHARE_CERTIFICATE_INSUFFICIENT');
  }
  const impactedAllotmentIds = [...new Set(activeCerts.map((cert) => cert.allotmentId))];
  const entity = { tenantId: scope.tenantId, appType: scope.appType };
  const [allotments, companyCertificates] = await Promise.all([
    tx.nidhiShareAllotment.findMany({ where: { ...entity, id: { in: impactedAllotmentIds }, event: { reversal: { is: null } } },
      select: { id: true, shareCount: true, distinctiveFrom: true, distinctiveTo: true } }),
    tx.nidhiShareCertificate.findMany({ where: { ...entity, allotmentId: { in: impactedAllotmentIds }, status: 'ACTIVE' },
      select: { allotmentId: true, distinctiveFrom: true, distinctiveTo: true, shareCount: true }, orderBy: { distinctiveFrom: 'asc' } }),
  ]);
  if (allotments.length !== impactedAllotmentIds.length || allotments.some((allotment) => {
    const slices = companyCertificates.filter((cert) => cert.allotmentId === allotment.id);
    let next = allotment.distinctiveFrom;
    for (const cert of slices) {
      if (cert.distinctiveFrom !== next || cert.shareCount <= 0 || cert.distinctiveTo !== cert.distinctiveFrom + cert.shareCount - 1) return true;
      next = cert.distinctiveTo + 1;
    }
    return next !== allotment.distinctiveTo + 1 || next - allotment.distinctiveFrom !== allotment.shareCount;
  })) throw new Error('NIDHI_SHARE_CERTIFICATE_RANGE_CONFLICT');

  const plan = planCertificateSplit(activeCerts, shares, transferId, fullConsumeStatus);
  const templateById = new Map(activeCerts.map((c) => [c.id, c.templateVersion]));
  const templateVersion = fullConsumeStatus === 'TRANSMITTED' ? 'transmission-endorse-v1' : 'transfer-endorsement-v1';

  for (const upd of plan.updates) {
    await tx.nidhiShareCertificate.update({
      where: { id: upd.id },
      data: { status: upd.status },
    });
  }
  for (const cert of plan.transfereeCerts) {
    const artifactHash = createHash('sha256')
      .update(JSON.stringify([cert.allotmentId, cert.serialNumber, cert.distinctiveFrom, cert.distinctiveTo, templateVersion]))
      .digest('hex');
    await tx.nidhiShareCertificate.create({
      data: {
        ...scope,
        memberProfileId: toMemberId,
        allotmentId: cert.allotmentId,
        serialNumber: cert.serialNumber,
        distinctiveFrom: cert.distinctiveFrom,
        distinctiveTo: cert.distinctiveTo,
        shareCount: cert.shareCount,
        templateVersion,
        artifactHash,
        supersedesId: null,
        status: 'ACTIVE',
        issuedBy: actor.userId,
        deliveryDueDate: certificateDeliveryDueDate(fullConsumeStatus === 'TRANSMITTED' ? 'TRANSMISSION' : 'TRANSFER', new Date()),
      },
    });
  }
  if (plan.transferorRemainder) {
    const rem = plan.transferorRemainder;
    const origTemplate = templateById.get(rem.supersedesId) ?? templateVersion;
    const artifactHash = createHash('sha256')
      .update(JSON.stringify([rem.allotmentId, rem.serialNumber, rem.distinctiveFrom, rem.distinctiveTo, origTemplate]))
      .digest('hex');
    await tx.nidhiShareCertificate.create({
      data: {
        ...scope,
        memberProfileId: fromMemberId,
        allotmentId: rem.allotmentId,
        serialNumber: rem.serialNumber,
        distinctiveFrom: rem.distinctiveFrom,
        distinctiveTo: rem.distinctiveTo,
        shareCount: rem.shareCount,
        templateVersion: origTemplate,
        artifactHash,
        supersedesId: rem.supersedesId,
        status: 'ACTIVE',
        issuedBy: actor.userId,
        deliveryDueDate: certificateDeliveryDueDate(fullConsumeStatus === 'TRANSMITTED' ? 'TRANSMISSION' : 'TRANSFER', new Date()),
      },
    });
  }
}

export function executeNidhiShareTransfer(
  actor: Actor,
  input: {
    requestKey: string;
    fromMemberId: string;
    toMemberId: string;
    shares: number;
    reason: string;
    decisionId: string;
  },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  if (input.fromMemberId === input.toMemberId || !nidhiCount.safeParse(input.shares).success) {
    throw new Error('NIDHI_SHARE_TRANSFER_INVALID');
  }
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const existing = await tx.nidhiShareTransfer.findUnique({
      where: { tenantId_appType_branchId_requestKey: { ...scope, requestKey: input.requestKey } },
    });
    if (existing) {
      if (existing.fromMemberId !== input.fromMemberId || existing.toMemberId !== input.toMemberId ||
          existing.shares !== input.shares || existing.reason !== input.reason || existing.approvalDecisionId !== input.decisionId) {
        throw new Error('NIDHI_SHARE_TRANSFER_REQUEST_CONFLICT');
      }
      return existing;
    }

    // Lock both member profiles in stable sorted order
    for (const memberId of [input.fromMemberId, input.toMemberId].sort((a, b) => a.localeCompare(b))) {
      await lockNidhiMemberAndDeposits(tx, scope, memberId, []);
    }

    await requireNidhiMember(tx, actor, input.fromMemberId);
    await requireNidhiMember(tx, actor, input.toMemberId);

    const makerId = await requireNidhiSandboxDecision(
      tx,
      actor,
      input.decisionId,
      input.fromMemberId,
      'transferShares',
      shareTransferIntentRef(actor, input),
    );

    const available = await nidhiMemberShareCount(tx, actor, input.fromMemberId);
    if (available < input.shares) throw new Error('NIDHI_SHARE_INSUFFICIENT_BALANCE');

    const obligations = await readEntityMemberObligations(tx, actor, input.fromMemberId);
    if (obligations.otherActiveMembership) throw new Error('NIDHI_MEMBER_ENTITY_IDENTITY_REQUIRED');
    if (obligations.activeLoans > 0 || obligations.activeReservations > 0) {
      throw new Error('NIDHI_SHARE_TRANSFER_OBLIGATION_REVIEW_REQUIRED');
    }
    const capacity = await evaluateEntityRule84TransferCapacityInTx(
      tx,
      { tenantId: actor.tenantId, appType: actor.appType },
      {
        profileIds: obligations.identity.profileIds,
        customerIds: obligations.identity.customerIds,
        holding: available,
        proposed: input.shares,
        activeDeposits: obligations.deposits,
        activeSavings: obligations.activeSavingsRows,
        activeLoans: obligations.activeLoansRows,
      },
    );
    if (capacity.status === 'BASELINE_MISSING') throw new Error('NIDHI_SHARE_TRANSFER_BASELINE_MISSING');
    if (capacity.status === 'MINIMUM_BLOCKED') throw new Error('NIDHI_SHARE_TRANSFER_MINIMUM_HOLDING_BLOCKED');
    if (capacity.status === 'CAP_EXCEEDED') throw new Error('NIDHI_SHARE_TRANSFER_CAP_EXCEEDED');

    const transfer = await tx.nidhiShareTransfer.create({
      data: {
        ...scope,
        requestKey: input.requestKey,
        fromMemberId: input.fromMemberId,
        toMemberId: input.toMemberId,
        shares: input.shares,
        status: 'EXECUTED',
        reason: input.reason,
        makerId,
        checkerId: actor.userId,
        approvalDecisionId: input.decisionId,
      },
    });
    await applyCertificateSplitInTx(
      tx,
      scope,
      actor,
      input.fromMemberId,
      input.toMemberId,
      input.shares,
      transfer.id,
      'TRANSFERRED',
    );
    return transfer;
  });
}

async function readEntityMemberObligations(tx: Tx, actor: Actor, memberProfileId: string) {
  const member = await requireNidhiMember(tx, actor, memberProfileId);
  const scope = { tenantId: actor.tenantId, appType: actor.appType };
  const cif = await tx.customer.findFirstOrThrow({
    where: { ...scope, branchId: actor.branchId, id: member.customerId }, select: { pan: true },
  });
  const identity = await readShareRestrictionIdentity(tx, scope, member.customerId, cif.pan);
  if (!identity) throw new Error('NIDHI_MEMBER_ENTITY_IDENTITY_REQUIRED');
  const { customerIds, profiles, profileIds } = identity;
  const [deposits, activeSavingsRows, activeReservations, pendingPayouts, activeLoansRows, pendingShares, pendingDividend] = await Promise.all([
    tx.nidhiDepositAccount.findMany({
      where: { ...scope, memberProfileId: { in: profileIds }, status: { notIn: ['closed', 'cancelled', 'rejected', 'CLOSED', 'CANCELLED', 'REJECTED'] } },
      select: { id: true, branchId: true, kind: true, shareTermsId: true, productVersion: { include: { product: true } } },
    }),
    tx.nidhiSavingsAccount.findMany({
      where: { ...scope, memberProfileId: { in: profileIds }, status: { not: 'CLOSED' } },
      select: { id: true },
    }),
    tx.nidhiDepositReservation.count({
      where: { ...scope, account: { ...scope, memberProfileId: { in: profileIds } }, activeAccountId: { not: null } },
    }),
    tx.nidhiPayoutObligation.count({
      where: { ...scope, memberProfileId: { in: profileIds }, status: { notIn: ['SETTLED', 'CANCELLED'] } },
    }),
    tx.loan.findMany({
      where: { ...scope, customerId: { in: customerIds }, status: { notIn: ['closed', 'rejected', 'cancelled'] } },
      select: { id: true },
    }),
    tx.nidhiShareApplication.count({
      where: { ...scope, memberProfileId: { in: profileIds },
        subscriptionEvent: { is: { ...scope, reversal: { is: null } } },
        OR: [{ allotment: { is: null } }, { allotment: { event: { reversal: { isNot: null } } } }],
      },
    }),
    tx.nidhiDividendDeclaration.findFirst({
      where: { ...scope, status: 'DECLARED', OR: [
        { entitlements: { equals: Prisma.DbNull } },
        ...profileIds.map((id) => ({ entitlements: { array_contains: { memberProfileId: id } } })),
      ] },
      select: { id: true },
    }),
  ]);
  return {
    identity,
    deposits,
    activeSavings: activeSavingsRows.length,
    activeSavingsRows,
    activeReservations,
    pendingPayouts,
    activeLoans: activeLoansRows.length,
    activeLoansRows,
    pendingShares,
    pendingDividend,
    otherActiveMembership: profiles.some((profile) => profile.id !== memberProfileId && profile.membershipStatus === 'approved'),
  };
}

const transmissionOrRedemptionSchema = z.object({
  mode: z.enum(['TRANSMISSION', 'REDEMPTION']),
  memberProfileId: nidhiReference,
  toMemberId: nidhiReference.optional(),
  shares: nidhiCount,
  requestKey: nidhiReference,
  businessDate: z.iso.date(),
  evidenceHash: nidhiEvidenceHash,
  legalApprovalRef: nidhiReference,
  reason: z.string().trim().min(3).max(255),
  decisionId: nidhiReference.optional(),
  settlementLineId: nidhiReference.optional(),
  allotmentDecisionId: nidhiReference.optional(),
  subscriptionDecisionId: nidhiReference.optional(),
  allotmentReversals: z.array(z.object({
    applicationId: nidhiReference,
    allotmentDecisionId: nidhiReference,
    subscriptionDecisionId: nidhiReference,
    settlementLineId: nidhiReference,
  }).strict()).optional(),
}).strict();

export function shareTransmissionIntentRef(
  actor: Actor,
  input: {
    requestKey: string;
    memberProfileId: string;
    toMemberId: string;
    shares: number;
    legalApprovalRef: string;
    evidenceHash: string;
    reason: string;
  },
) {
  return nidhiApprovalIntentRef(actor, 'transferShares', input.memberProfileId, [
    'TRANSMISSION',
    input.requestKey,
    input.memberProfileId,
    input.toMemberId,
    input.shares,
    input.legalApprovalRef,
    input.evidenceHash,
    input.reason,
  ]);
}

export function shareAllotmentReversalDraft(allotment: { id: string; eventId: string }, businessDate: string) {
  return {
    originalId: allotment.eventId,
    sourceRef: `share-redeem-allot-${allotment.id.toLowerCase()}`.slice(0, 128),
    sequence: 1,
    businessDate,
  };
}

export function shareSubscriptionReversalDraft(application: { id: string; subscriptionEventId: string | null }, businessDate: string) {
  if (!application.subscriptionEventId) throw new Error('NIDHI_SHARE_SUBSCRIPTION_REQUIRED');
  return {
    originalId: application.subscriptionEventId,
    sourceRef: `share-redeem-sub-${application.id.toLowerCase()}`.slice(0, 128),
    sequence: 1,
    businessDate,
  };
}

export function executeNidhiShareTransmissionOrRedemption(
  actor: Actor,
  _matrix: NidhiPostingMatrix,
  payload: z.input<typeof transmissionOrRedemptionSchema>,
): Promise<{ mode: 'TRANSMISSION'; transfer: NidhiShareTransfer; replayed: boolean } | { mode: 'REDEMPTION'; replayed: boolean; redeemedShares: number; reversedEventIds?: string[] }> {
  const parsed = transmissionOrRedemptionSchema.parse(payload);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const requestDigest = createHash('sha256').update(JSON.stringify([scope, parsed])).digest('hex');

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');

    if (parsed.mode === 'TRANSMISSION') {
      if (!parsed.toMemberId || parsed.toMemberId === parsed.memberProfileId || !parsed.decisionId) {
        throw new Error('NIDHI_SHARE_TRANSMISSION_INVALID');
      }
      const existing = await tx.nidhiShareTransfer.findUnique({
        where: { tenantId_appType_branchId_requestKey: { ...scope, requestKey: parsed.requestKey } },
      });
      if (existing) {
        const trace = await tx.auditLog.findFirst({ where: { tenantId: scope.tenantId, action: 'nidhi_share_transmitted',
          entityType: 'nidhi_share_transfer', entityId: existing.id }, select: { newValue: true } });
        const replay = z.object({ requestDigest: nidhiEvidenceHash }).safeParse(trace?.newValue ? JSON.parse(trace.newValue) : null);
        if (!replay.success || replay.data.requestDigest !== requestDigest || existing.approvalDecisionId !== parsed.decisionId) {
          throw new Error('NIDHI_SHARE_TRANSFER_REQUEST_CONFLICT');
        }
        return { mode: 'TRANSMISSION' as const, transfer: existing, replayed: true };
      }

      for (const mId of [parsed.memberProfileId, parsed.toMemberId].sort((a, b) => a.localeCompare(b))) {
        await lockNidhiMemberAndDeposits(tx, scope, mId, []);
      }
      await requireNidhiMember(tx, actor, parsed.memberProfileId);
      await requireNidhiMember(tx, actor, parsed.toMemberId);

      const makerId = await requireNidhiSandboxDecision(
        tx,
        actor,
        parsed.decisionId,
        parsed.memberProfileId,
        'transferShares',
        shareTransmissionIntentRef(actor, {
          requestKey: parsed.requestKey,
          memberProfileId: parsed.memberProfileId,
          toMemberId: parsed.toMemberId,
          shares: parsed.shares,
          legalApprovalRef: parsed.legalApprovalRef,
          evidenceHash: parsed.evidenceHash,
          reason: parsed.reason,
        }),
      );

      const available = await nidhiMemberShareCount(tx, actor, parsed.memberProfileId);
      if (available < parsed.shares) throw new Error('NIDHI_SHARE_INSUFFICIENT_BALANCE');

      const obligations = await readEntityMemberObligations(tx, actor, parsed.memberProfileId);
      if (obligations.otherActiveMembership) throw new Error('NIDHI_MEMBER_ENTITY_IDENTITY_REQUIRED');
      if (obligations.activeLoans > 0 || obligations.activeReservations > 0 || obligations.pendingPayouts > 0) {
        throw new Error('NIDHI_SHARE_TRANSFER_OBLIGATION_REVIEW_REQUIRED');
      }
      const capacity = await evaluateEntityRule84TransferCapacityInTx(
        tx,
        { tenantId: actor.tenantId, appType: actor.appType },
        {
          profileIds: obligations.identity.profileIds,
          customerIds: obligations.identity.customerIds,
          holding: available,
          proposed: parsed.shares,
          activeDeposits: obligations.deposits,
          activeSavings: obligations.activeSavingsRows,
          activeLoans: obligations.activeLoansRows,
        },
      );
      if (capacity.status === 'BASELINE_MISSING') throw new Error('NIDHI_SHARE_TRANSFER_BASELINE_MISSING');
      if (capacity.status === 'MINIMUM_BLOCKED') throw new Error('NIDHI_SHARE_TRANSFER_MINIMUM_HOLDING_BLOCKED');
      if (capacity.status === 'CAP_EXCEEDED') throw new Error('NIDHI_SHARE_TRANSFER_CAP_EXCEEDED');

      const transferReason = `TRANSMISSION [${parsed.legalApprovalRef}]: ${parsed.reason}`.slice(0, 255);
      const transfer = await tx.nidhiShareTransfer.create({
        data: {
          ...scope,
          requestKey: parsed.requestKey,
          fromMemberId: parsed.memberProfileId,
          toMemberId: parsed.toMemberId,
          shares: parsed.shares,
          status: 'EXECUTED',
          reason: transferReason,
          makerId,
          checkerId: actor.userId,
          approvalDecisionId: parsed.decisionId,
        },
      });
      await applyCertificateSplitInTx(
        tx,
        scope,
        actor,
        parsed.memberProfileId,
        parsed.toMemberId,
        parsed.shares,
        transfer.id,
        'TRANSMITTED',
      );
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_share_transmitted',
          entityType: 'nidhi_share_transfer',
          entityId: transfer.id,
          newValue: JSON.stringify({
            fromMemberId: parsed.memberProfileId,
            toMemberId: parsed.toMemberId,
            shares: parsed.shares,
            legalApprovalRef: parsed.legalApprovalRef,
            evidenceHash: parsed.evidenceHash,
            requestDigest,
          }),
        },
      });
      return { mode: 'TRANSMISSION' as const, transfer, replayed: false };
    }

    // Cessation purchase requires a reviewed current-period accounting event.
    // Historical share subscriptions and allotments may only be reversed for a genuine correction.
    throw new Error('NIDHI_SHARE_CESSATION_PURCHASE_REVIEW_REQUIRED');
  });
}

const memberExitSchema = z.object({
  memberProfileId: nidhiReference,
  requestKey: nidhiReference,
  exitType: z.enum(['VOLUNTARY_EXIT', 'DECEASED_TRANSMISSION']),
  claimantName: z.string().trim().min(2).max(191).optional(),
  claimantRelation: z.string().trim().min(2).max(64).optional(),
  legalApprovalRef: nidhiReference.optional(),
  claimantVerified: z.boolean().optional(),
  evidenceHash: nidhiEvidenceHash,
  decisionId: nidhiReference,
}).strict();

export function memberExitIntentRef(actor: Actor, input: Omit<z.infer<typeof memberExitSchema>, 'decisionId'>) {
  const base: (string | number | null)[] = [
    input.requestKey,
    input.exitType,
    input.claimantName ?? null,
    input.evidenceHash,
  ];
  if (input.exitType === 'DECEASED_TRANSMISSION' && (input.claimantRelation || input.legalApprovalRef || input.claimantVerified !== undefined)) {
    base.push(input.claimantRelation ?? null, input.legalApprovalRef ?? null, input.claimantVerified ? 'VERIFIED' : null);
  }
  return nidhiApprovalIntentRef(actor, 'exitMembership', input.memberProfileId, base);
}

export function executeNidhiMemberExit(actor: Actor, payload: z.input<typeof memberExitSchema>) {
  const input = memberExitSchema.parse(payload);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const existing = await tx.nidhiMemberExit.findUnique({
      where: { tenantId_appType_branchId_memberProfileId_requestKey: { ...scope, memberProfileId: input.memberProfileId, requestKey: input.requestKey } },
    });
    if (existing) {
      if (existing.exitType !== input.exitType || existing.evidenceHash !== input.evidenceHash ||
          existing.claimantName !== (input.claimantName ?? null) || existing.approvalDecisionId !== input.decisionId) {
        throw new Error('NIDHI_MEMBER_EXIT_REQUEST_CONFLICT');
      }
      return existing;
    }

    await lockNidhiMemberAndDeposits(tx, scope, input.memberProfileId, []);
    const makerId = await requireNidhiSandboxDecision(
      tx, actor, input.decisionId, input.memberProfileId, 'exitMembership', memberExitIntentRef(actor, input),
    );
    if (input.exitType === 'VOLUNTARY_EXIT' && input.claimantName) {
      throw new Error('NIDHI_MEMBER_EXIT_CLAIM_REVIEW_REQUIRED');
    }
    if (
      input.exitType === 'DECEASED_TRANSMISSION' &&
      (!input.claimantVerified || !input.claimantName || !input.legalApprovalRef)
    ) {
      throw new Error('NIDHI_MEMBER_EXIT_CLAIM_REVIEW_REQUIRED');
    }
    const obligations = await readEntityMemberObligations(tx, actor, input.memberProfileId);
    if (obligations.deposits.length || obligations.activeSavings > 0) throw new Error('NIDHI_MEMBER_EXIT_BLOCKED_ACTIVE_DEPOSITS');
    if (obligations.activeReservations) throw new Error('NIDHI_MEMBER_EXIT_BLOCKED_ACTIVE_RESERVATIONS');
    if (obligations.pendingPayouts) throw new Error('NIDHI_MEMBER_EXIT_BLOCKED_PENDING_PAYOUTS');
    if (obligations.pendingDividend) throw new Error('NIDHI_MEMBER_EXIT_BLOCKED_PENDING_DIVIDEND');
    if (obligations.activeLoans) throw new Error('NIDHI_MEMBER_EXIT_BLOCKED_ACTIVE_LOANS');
    if (obligations.pendingShares) throw new Error('NIDHI_MEMBER_EXIT_BLOCKED_PENDING_SHARES');
    if (obligations.otherActiveMembership) throw new Error('NIDHI_MEMBER_EXIT_IDENTITY_REVIEW_REQUIRED');
    if (await nidhiMemberShareCount(tx, actor, input.memberProfileId) !== 0) {
      throw new Error('NIDHI_MEMBER_EXIT_SHARE_SETTLEMENT_REQUIRED');
    }
    const approvedMembers = await tx.nidhiMemberProfile.findMany({ where: { tenantId: scope.tenantId, appType: scope.appType, membershipStatus: 'approved' },
      select: { customer: { select: { pan: true } } } });
    const identities = new Set(approvedMembers.map((member) => member.customer.pan?.trim().toUpperCase()));
    if (identities.size !== approvedMembers.length || [...identities].some((pan) => !pan || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan))) {
      throw new Error('NIDHI_MEMBER_EXIT_IDENTITY_REVIEW_REQUIRED');
    }
    if (identities.size <= NIDHI_STATUTORY_MINIMUM_MEMBERS) throw new Error('NIDHI_MEMBER_EXIT_MINIMUM_MEMBER_COUNT_BLOCKED');

    await tx.nidhiMemberProfile.update({
      where: { ...scope, id: input.memberProfileId, membershipStatus: 'approved' },
      data: { membershipStatus: 'exited' },
    });
    const exitRecord = await tx.nidhiMemberExit.create({
      data: {
        ...scope,
        memberProfileId: input.memberProfileId,
        requestKey: input.requestKey,
        exitType: input.exitType,
        status: 'COMPLETED',
        claimantName: input.claimantName ?? null,
        evidenceHash: input.evidenceHash,
        makerId,
        checkerId: actor.userId,
        approvalDecisionId: input.decisionId,
      },
    });
    if (input.exitType === 'DECEASED_TRANSMISSION') {
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_member_deceased_exit_completed',
          entityType: 'nidhi_member_exit',
          entityId: exitRecord.id,
          newValue: JSON.stringify({
            memberProfileId: input.memberProfileId,
            claimantName: input.claimantName,
            claimantRelation: input.claimantRelation ?? null,
            legalApprovalRef: input.legalApprovalRef ?? null,
            evidenceHash: input.evidenceHash,
          }),
        },
      });
    }
    return exitRecord;
  });
}

export function dividendTermsIntentRef(actor: Actor, terms: DividendTerms, entitlements: Awaited<ReturnType<typeof computeNidhiDividendEntitlements>>) {
  const { fyCode, resolutionRef, recordDate, businessDate, distributableProfit, dividendRatePct, statutoryCapPct, faceValue, evidenceHash } = terms;
  return nidhiApprovalIntentRef(actor, 'payDividend', resolutionRef, [
    fyCode, recordDate, businessDate, distributableProfit, dividendRatePct, statutoryCapPct, faceValue, evidenceHash,
    createHash('sha256').update(JSON.stringify(entitlements)).digest('hex'),
  ]);
}

export function quoteNidhiDividend(actor: Actor, payload: DividendTerms) {
  const terms = dividendDeclarationSchema.omit({ termsDecisionId: true, decisionId: true }).parse(payload);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const entitlements = await computeNidhiDividendEntitlements(tx, actor, terms);
    const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
    const visible = await tx.nidhiMemberProfile.findMany({ where: { ...scope, id: { in: entitlements.entitlements.map((row) => row.memberProfileId) } }, select: { id: true } });
    const visibleIds = new Set(visible.map(({ id }) => id));
    return { ...entitlements, entitlements: entitlements.entitlements.filter((row) => visibleIds.has(row.memberProfileId)),
      intentRef: dividendTermsIntentRef(actor, terms, entitlements) };
  });
}

export function declareNidhiDividend(
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: z.input<typeof dividendDeclarationSchema>,
) {
  const parsed = dividendDeclarationSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const rDate = depositCalendarDay(parsed.recordDate);
  const bDate = sandboxLedgerBusinessDay(parsed.businessDate);

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    await openSandboxLedgerPeriod(tx, actor, bDate);

    const existing = await tx.nidhiDividendDeclaration.findFirst({
      where: { tenantId: scope.tenantId, appType: scope.appType, fyCode: parsed.fyCode, resolutionRef: parsed.resolutionRef },
      include: { declarationEvent: { select: { businessDate: true } } },
    });
    if (existing) {
      if (existing.branchId !== scope.branchId || existing.recordDate.getTime() !== rDate.getTime() ||
          existing.declarationEvent?.businessDate.getTime() !== bDate.getTime() ||
          existing.approvalDecisionId !== parsed.decisionId || existing.termsDecisionId !== parsed.termsDecisionId ||
          existing.evidenceHash !== parsed.evidenceHash || !existing.distributableProfit.eq(parsed.distributableProfit) ||
          !existing.dividendRatePct.eq(parsed.dividendRatePct) || !existing.statutoryCapPct.eq(parsed.statutoryCapPct) ||
          !existing.faceValue.eq(parsed.faceValue)) throw new Error('NIDHI_DIVIDEND_REQUEST_CONFLICT');
      return existing;
    }

    const snapshot = await computeNidhiDividendEntitlements(tx, actor, parsed);
    const localRecipientCount = await tx.nidhiMemberProfile.count({ where: { ...scope, id: { in: snapshot.entitlements.map((row) => row.memberProfileId) } } });
    if (localRecipientCount !== snapshot.entitlements.length) throw new Error('NIDHI_DIVIDEND_CROSS_BRANCH_REVIEW_REQUIRED');
    const resolutionEvidence = await tx.nidhiEncryptedEvidence.findFirst({ where: { ...scope,
      category: 'DOCUMENT', checksumSha256: parsed.evidenceHash, sizeBytes: { gt: 0 } }, select: { id: true } });
    if (!resolutionEvidence) throw new Error('NIDHI_DIVIDEND_RESOLUTION_EVIDENCE_REQUIRED');
    const makerId = await requireNidhiSandboxDecision(tx, actor, parsed.termsDecisionId, parsed.resolutionRef,
      'payDividend', dividendTermsIntentRef(actor, parsed, snapshot));

    const { event } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
      kind: 'dividend_declared',
      subjectRef: parsed.resolutionRef,
      sourceRef: `div-decl-${parsed.fyCode.toLowerCase()}-${parsed.resolutionRef}`.slice(0, 128),
      sequence: 1,
      businessDate: parsed.businessDate,
      decisionId: parsed.decisionId,
      components: { gross: snapshot.totalGross },
    });

    return tx.nidhiDividendDeclaration.create({
      data: {
        ...scope,
        fyCode: parsed.fyCode,
        resolutionRef: parsed.resolutionRef,
        recordDate: rDate,
        distributableProfit: parsed.distributableProfit,
        dividendRatePct: parsed.dividendRatePct,
        statutoryCapPct: parsed.statutoryCapPct,
        eligibleShares: snapshot.eligibleShares,
        faceValue: parsed.faceValue,
        totalGross: snapshot.totalGross,
        status: 'DECLARED',
        makerId,
        checkerId: actor.userId,
        approvalDecisionId: parsed.decisionId,
        termsDecisionId: parsed.termsDecisionId,
        evidenceHash: parsed.evidenceHash,
        entitlements: snapshot.entitlements,
        declarationEventId: event.id,
      },
    });
  });
}

export async function listNidhiShareLifecycle(actor: Actor) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const [certificates, transfers, dividends] = await Promise.all([
      tx.nidhiShareCertificate.findMany({ where: scope, orderBy: { issuedAt: 'desc' }, take: 25 }),
      tx.nidhiShareTransfer.findMany({ where: scope, orderBy: { createdAt: 'desc' }, take: 25 }),
      tx.nidhiDividendDeclaration.findMany({ where: scope, orderBy: { createdAt: 'desc' }, take: 25 }),
    ]);
    return {
      certificates: certificates.map((c) => ({
        id: c.id, kind: 'CERTIFICATE' as const, reference: c.serialNumber,
        detail: `${c.distinctiveFrom}-${c.distinctiveTo} (${c.shareCount})`,
        amount: '0.00', status: c.status, date: c.issuedAt.toISOString().slice(0, 10),
      })),
      transfers: transfers.map((t) => ({
        id: t.id, kind: 'TRANSFER' as const, reference: t.requestKey,
        detail: `${t.fromMemberId} -> ${t.toMemberId} (${t.shares})`,
        amount: '0.00', status: t.status, date: t.createdAt.toISOString().slice(0, 10),
      })),
      dividends: dividends.map((d) => ({
        id: d.id, kind: 'DIVIDEND' as const, reference: `${d.fyCode} / ${d.resolutionRef}`,
        detail: `${d.eligibleShares} shares @ ${d.dividendRatePct.toFixed(2)}%`,
        amount: d.totalGross.toFixed(2), status: d.status, date: d.recordDate.toISOString().slice(0, 10),
      })),
    };
  });
}

export async function quoteNidhiShareTransfer(
  actor: Actor,
  input: { fromMemberId: string; toMemberId: string; shares: number },
) {
  const fromMemberId = nidhiReference.parse(input.fromMemberId);
  const toMemberId = nidhiReference.parse(input.toMemberId);
  const shares = nidhiCount.parse(input.shares);
  if (fromMemberId === toMemberId) throw new Error('NIDHI_SHARE_TRANSFER_INVALID');

  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    await requireNidhiMember(tx, actor, fromMemberId);
    await requireNidhiMember(tx, actor, toMemberId);
    const holding = await nidhiMemberShareCount(tx, actor, fromMemberId);
    const obligations = await readEntityMemberObligations(tx, actor, fromMemberId);
    const blockers: string[] = [];
    if (holding < shares) blockers.push('NIDHI_SHARE_INSUFFICIENT_BALANCE');
    if (obligations.otherActiveMembership) blockers.push('NIDHI_MEMBER_ENTITY_IDENTITY_REQUIRED');
    const companyPolicyBlocked = obligations.activeLoans > 0 || obligations.activeReservations > 0;
    if (companyPolicyBlocked) blockers.push('NIDHI_SHARE_TRANSFER_OBLIGATION_REVIEW_REQUIRED');

    const capacity = await evaluateEntityRule84TransferCapacityInTx(
      tx,
      { tenantId: actor.tenantId, appType: actor.appType },
      {
        profileIds: obligations.identity.profileIds,
        customerIds: obligations.identity.customerIds,
        holding,
        proposed: shares,
        activeDeposits: obligations.deposits,
        activeSavings: obligations.activeSavingsRows,
        activeLoans: obligations.activeLoansRows,
      },
    );
    if (capacity.status === 'BASELINE_MISSING') blockers.push('NIDHI_SHARE_TRANSFER_BASELINE_MISSING');
    if (capacity.status === 'MINIMUM_BLOCKED') blockers.push('NIDHI_SHARE_TRANSFER_MINIMUM_HOLDING_BLOCKED');
    if (capacity.status === 'CAP_EXCEEDED') blockers.push('NIDHI_SHARE_TRANSFER_CAP_EXCEEDED');

    return {
      before: { holding },
      after: { holding: holding - shares },
      minimumShares: capacity.minimumShares,
      perObligation: capacity.perObligation,
      statutoryAvailable: capacity.statutoryAvailable,
      companyPolicyBlocked,
      status: blockers.length === 0 ? 'PASS' : capacity.status === 'BASELINE_MISSING' ? 'BASELINE_MISSING' : 'BLOCKED',
      blockers,
      effectiveDateNote: 'Outbound transfer dates use NidhiShareTransfer.createdAt (candidate pending instrument effective-date model).',
    };
  });
}

export async function recordNidhiCertificateDelivery(
  actor: Actor,
  input: { certificateId: string; dispatchEvidenceHash: string; deliveredAt?: string },
) {
  const certificateId = nidhiReference.parse(input.certificateId);
  const dispatchEvidenceHash = nidhiEvidenceHash.parse(input.dispatchEvidenceHash);
  const deliveredDay = input.deliveredAt ? z.iso.date().parse(input.deliveredAt) : formatBusinessDate(new Date());
  const deliveredDate = depositCalendarDay(deliveredDay);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const cert = await tx.nidhiShareCertificate.findFirstOrThrow({ where: { ...scope, id: certificateId } });
    if (cert.dispatchEvidenceHash) {
      if (cert.dispatchEvidenceHash === dispatchEvidenceHash && cert.deliveredAt &&
          (!input.deliveredAt || formatBusinessDate(cert.deliveredAt) === deliveredDay)) {
        return { certificate: cert, replayed: true };
      }
      throw new Error('NIDHI_SHARE_CERTIFICATE_REQUEST_CONFLICT');
    }
    if (deliveredDay < formatBusinessDate(cert.issuedAt) || deliveredDay > formatBusinessDate(new Date())) {
      throw new Error('NIDHI_SHARE_CERTIFICATE_REQUEST_CONFLICT');
    }
    const evidence = await tx.nidhiEncryptedEvidence.findFirst({
      where: { ...scope, category: 'DOCUMENT', subjectRef: cert.id, checksumSha256: dispatchEvidenceHash, sizeBytes: { gt: 0 } },
      select: { id: true },
    });
    if (!evidence) throw new Error('NIDHI_ACTION_EVIDENCE_REQUIRED');
    const updated = await tx.nidhiShareCertificate.update({
      where: { id: cert.id },
      data: { deliveredAt: deliveredDate, dispatchEvidenceHash },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_share_certificate_delivered',
        entityType: 'nidhi_share_certificate',
        entityId: cert.id,
        newValue: JSON.stringify({ dispatchEvidenceHash, deliveredAt: deliveredDate.toISOString() }),
      },
    });
    return { certificate: updated, replayed: false };
  });
}

export async function quoteNidhiMemberCessation(actor: Actor, input: { memberProfileId: string }) {
  const memberProfileId = nidhiReference.parse(input.memberProfileId);
  const entity = { tenantId: actor.tenantId, appType: actor.appType };

  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    await requireNidhiMember(tx, actor, memberProfileId);
    const [holding, obligations, approvedCount] = await Promise.all([
      nidhiMemberShareCount(tx, actor, memberProfileId),
      readEntityMemberObligations(tx, actor, memberProfileId),
      tx.nidhiMemberProfile.count({ where: { ...entity, membershipStatus: 'approved' } }),
    ]);
    const blockers: string[] = [];
    if (obligations.deposits.length > 0 || obligations.activeSavings > 0) blockers.push('NIDHI_MEMBER_EXIT_BLOCKED_ACTIVE_DEPOSITS');
    if (obligations.activeReservations > 0) blockers.push('NIDHI_MEMBER_EXIT_BLOCKED_ACTIVE_RESERVATIONS');
    if (obligations.pendingPayouts > 0) blockers.push('NIDHI_MEMBER_EXIT_BLOCKED_PENDING_PAYOUTS');
    if (obligations.pendingDividend) blockers.push('NIDHI_MEMBER_EXIT_BLOCKED_PENDING_DIVIDEND');
    if (obligations.activeLoans > 0) blockers.push('NIDHI_MEMBER_EXIT_BLOCKED_ACTIVE_LOANS');
    if (obligations.pendingShares > 0) blockers.push('NIDHI_MEMBER_EXIT_BLOCKED_PENDING_SHARES');
    if (obligations.otherActiveMembership) blockers.push('NIDHI_MEMBER_ENTITY_IDENTITY_REQUIRED');
    if (approvedCount <= NIDHI_STATUTORY_MINIMUM_MEMBERS) blockers.push('NIDHI_MEMBER_EXIT_MINIMUM_MEMBER_COUNT_BLOCKED');

    return {
      memberProfileId,
      holding,
      approvedMemberCount: approvedCount,
      statutoryMemberFloor: NIDHI_STATUTORY_MINIMUM_MEMBERS,
      obligations: {
        activeDeposits: obligations.deposits.length,
        activeSavings: obligations.activeSavings,
        activeLoans: obligations.activeLoans,
        activeReservations: obligations.activeReservations,
        pendingPayouts: obligations.pendingPayouts,
        pendingShares: obligations.pendingShares,
        pendingDividend: Boolean(obligations.pendingDividend),
      },
      blockers,
      status: 'REVIEW_REQUIRED' as const,
      executionAllowed: false,
      noticeKey: 'customerCessationPurchaseReviewNotice' as const,
    };
  });
}

export async function getNidhiDividendWorkbench(actor: Actor) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const entity = { tenantId: actor.tenantId, appType: actor.appType };
  const nowMs = Date.now();

  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const declarations = await tx.nidhiDividendDeclaration.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const rows = [];
    for (const decl of declarations) {
      const [settledAgg, obligations] = await Promise.all([
        // Company-wide aggregate after branch-scoped declaration lookup (no other-branch identifiers leave).
        tx.nidhiPayoutObligation.aggregate({
          where: { ...entity, sourceType: 'DIVIDEND', contractVersionId: decl.id, status: 'SETTLED' },
          _sum: { grossAmount: true, taxAmount: true, netAmount: true },
        }),
        tx.nidhiPayoutObligation.findMany({
          where: { ...entity, sourceType: 'DIVIDEND', contractVersionId: decl.id },
          select: { status: true, grossAmount: true },
        }),
      ]);
      const declaredGross = decl.totalGross;
      const settledGross = settledAgg._sum.grossAmount ?? new Prisma.Decimal(0);
      const settledTax = settledAgg._sum.taxAmount ?? new Prisma.Decimal(0);
      const settledNet = settledAgg._sum.netAmount ?? new Prisma.Decimal(0);
      const outstandingGross = declaredGross.minus(settledGross);
      const entitlementsCount = Array.isArray(decl.entitlements) ? decl.entitlements.length : 0;
      const unsettledCount = obligations.filter((o) => o.status !== 'SETTLED' && o.status !== 'CANCELLED').length;
      const entitlementsWithoutObligation = Math.max(0, entitlementsCount - obligations.length);
      const daysSinceDeclaration = Math.max(0, Math.floor((nowMs - decl.createdAt.getTime()) / 86_400_000));
      const candidateMilestone =
        outstandingGross.lte(0)
          ? 'SETTLED'
          : daysSinceDeclaration >= 2555
            ? 'IEPF_7Y_CANDIDATE_CS_REVIEW'
            : daysSinceDeclaration >= 30
              ? 'UNPAID_30D_CANDIDATE_CS_REVIEW'
              : 'WITHIN_30D_WINDOW';

      rows.push({
        id: decl.id,
        fyCode: decl.fyCode,
        resolutionRef: decl.resolutionRef,
        recordDate: decl.recordDate.toISOString().slice(0, 10),
        declaredGross: declaredGross.toFixed(2),
        settledGross: settledGross.toFixed(2),
        settledTax: settledTax.toFixed(2),
        settledNet: settledNet.toFixed(2),
        outstandingGross: outstandingGross.toFixed(2),
        entitlementsCount,
        obligationsCount: obligations.length,
        entitlementsWithoutObligation,
        unsettledCount,
        daysSinceDeclaration,
        candidateMilestone,
        status: decl.status,
      });
    }
    return { declarations: rows, executionAllowed: false };
  });
}
