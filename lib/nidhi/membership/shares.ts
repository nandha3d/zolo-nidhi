import { requireCurrentOnboardingKyc } from './onboardingPolicy';
import { Prisma, type NidhiShareApplication } from '@prisma/client';
import { z } from 'zod';
import { formatBusinessDate } from '@/lib/businessTime';
import { createSandboxBusinessClock } from '../execution/businessClock';
import {
  lockSandboxLedger,
  assertCurrentNidhiLedgerMaker,
  postNidhiSandboxEventInTx,
  reverseNidhiSandboxEventInTx,
  runNidhiLedgerTransaction,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { nidhiCount, nidhiEvidenceHash, nidhiReference } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import { currentNidhiShareTerms, nidhiMemberShareCount, requireNidhiMember, requireNidhiMemberForSharePurchase } from './members';
import { validateCompanyPolicyAgainstStatutoryBounds } from '../regulatory/bundleService';
import {
  authorizedCapitalCeilingSchema,
  evaluateAuthorizedCapitalCeiling,
  type AuthorizedCapitalCeilingInput,
} from './shareClaimsRules';

type Actor = NidhiPolicyActor;
type Tx = Prisma.TransactionClient;
const applicationSchema = z.object({
  memberId: nidhiReference,
  shareCount: nidhiCount,
  idempotencyKey: nidhiReference,
}).strict();

const AUTHORIZED_CAPITAL_ENTITY = 'nidhi_authorized_capital';

export async function getEffectiveAuthorizedSharesInTx(tx: Tx, actor: Actor, asOf = formatBusinessDate(new Date())) {
  const rows = await tx.accountingApproval.findMany({
    where: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      entityType: AUTHORIZED_CAPITAL_ENTITY,
      status: 'approved',
    },
    orderBy: [{ reviewedAt: 'desc' }, { createdAt: 'desc' }],
  });
  const revisions = [];
  for (const row of rows) {
    try {
      if (!row.reviewedAt || !row.reviewNote || !row.approvedById || row.approvedById === row.requestedById) return null;
      const parsed = authorizedCapitalCeilingSchema.parse(JSON.parse(row.reviewNote));
      if (parsed.effectiveFrom <= asOf && formatBusinessDate(row.reviewedAt) <= asOf) revisions.push({ approvalId: row.id, approvedAt: row.reviewedAt.toISOString(), ...parsed });
    } catch {
      return null;
    }
  }
  revisions.sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  const current = revisions[0];
  if (!current || revisions.some((revision) => revision.approvalId !== current.approvalId && revision.effectiveFrom === current.effectiveFrom)) return null;
  return current;
}

export function proposeAuthorizedCapitalCeiling(
  actor: Actor,
  input: z.input<typeof authorizedCapitalCeilingSchema>,
) {
  const parsed = authorizedCapitalCeilingSchema.parse(input);
  if (!validateCompanyPolicyAgainstStatutoryBounds({ shareNominalValue: parsed.nominalValue }).valid) throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const approval = await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: AUTHORIZED_CAPITAL_ENTITY,
        entityId: actor.tenantId,
        amount: new Prisma.Decimal(parsed.authorizedShares),
        approverRole: 'nidhi_policy_checker',
        status: 'pending',
        requestedById: actor.userId,
        reviewNote: JSON.stringify(parsed),
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_authorized_capital_proposed',
        entityType: AUTHORIZED_CAPITAL_ENTITY,
        entityId: approval.id,
        newValue: JSON.stringify(parsed),
      },
    });
    return { approvalId: approval.id, status: approval.status, ...parsed };
  });
}

export function approveAuthorizedCapitalCeiling(actor: Actor, approvalId: string) {
  const id = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const req = await tx.accountingApproval.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: AUTHORIZED_CAPITAL_ENTITY,
        approverRole: 'nidhi_policy_checker',
      },
    });
    if (!req || req.requestedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }
    if (req.status !== 'pending') {
      throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    }
    await assertCurrentNidhiLedgerMaker(tx, actor, req.requestedById);
    const parsed = authorizedCapitalCeilingSchema.parse(JSON.parse(req.reviewNote ?? '{}'));
    if (!validateCompanyPolicyAgainstStatutoryBounds({ shareNominalValue: parsed.nominalValue }).valid) throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
    const [issuedAgg, reservedApps] = await Promise.all([
      tx.nidhiShareAllotment.aggregate({
        where: { tenantId: actor.tenantId, appType: actor.appType, event: { reversal: { is: null } } },
        _sum: { shareCount: true, paidAmount: true },
      }),
      tx.nidhiShareApplication.aggregate({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          allotment: { is: null },
          subscriptionEvent: { is: { reversal: { is: null } } },
        },
        _sum: { shareCount: true, totalAmount: true },
      }),
    ]);
    const committedShares = (issuedAgg._sum.shareCount ?? 0) + (reservedApps._sum.shareCount ?? 0);
    const committedAmount = new Prisma.Decimal(issuedAgg._sum.paidAmount ?? 0).add(reservedApps._sum.totalAmount ?? 0);
    if (!committedAmount.eq(new Prisma.Decimal(parsed.nominalValue).mul(committedShares))) throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
    if (parsed.authorizedShares < committedShares) {
      throw new Error('NIDHI_AUTHORIZED_CAPITAL_BELOW_ISSUED');
    }
    await tx.accountingApproval.update({
      where: { id: req.id },
      data: {
        status: 'approved',
        approvedById: actor.userId,
        reviewedAt: new Date(),
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_authorized_capital_approved',
        entityType: AUTHORIZED_CAPITAL_ENTITY,
        entityId: req.id,
        newValue: JSON.stringify(parsed as AuthorizedCapitalCeilingInput),
      },
    });
    return { approvalId: req.id, status: 'approved' as const, ...parsed };
  });
}

async function assertWithinAuthorizedCapitalInTx(tx: Tx, actor: Actor, requestedShares: number, nominalValue: Prisma.Decimal, asOf: string, applicationId?: string) {
  const ceiling = await getEffectiveAuthorizedSharesInTx(tx, actor, asOf);
  if (!ceiling) throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
  if (!nominalValue.eq(ceiling.nominalValue)) throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
  const entity = { tenantId: actor.tenantId, appType: actor.appType };
  const [issued, funded] = await Promise.all([
    tx.nidhiShareAllotment.aggregate({ where: { ...entity, event: { reversal: { is: null } } }, _sum: { shareCount: true, paidAmount: true } }),
    tx.nidhiShareApplication.aggregate({ where: { ...entity, id: applicationId ? { not: applicationId } : undefined,
      allotment: { is: null }, subscriptionEvent: { is: { reversal: { is: null } } } }, _sum: { shareCount: true, totalAmount: true } }),
  ]);
  const committed = (issued._sum.shareCount ?? 0) + (funded._sum.shareCount ?? 0);
  const committedAmount = new Prisma.Decimal(issued._sum.paidAmount ?? 0).add(funded._sum.totalAmount ?? 0);
  if (!committedAmount.eq(nominalValue.mul(committed))) throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
  const check = evaluateAuthorizedCapitalCeiling(
    committed,
    requestedShares,
    ceiling.authorizedShares,
  );
  if (!check.allowed) {
    throw new Error('NIDHI_AUTHORIZED_CAPITAL_EXCEEDED');
  }
}

export function requestNidhiShares(actor: Actor, input: z.input<typeof applicationSchema>) {
  const { tenantId, appType, branchId, userId: makerId } = actor;
  const { memberId, shareCount, idempotencyKey } = applicationSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const prior = await tx.nidhiShareApplication.findUnique({
      where: { tenantId_appType_branchId_idempotencyKey: { tenantId, appType, branchId, idempotencyKey } },
    });
    if (prior) {
      if (prior.memberProfileId !== memberId || prior.shareCount !== shareCount || prior.makerId !== makerId) {
        throw new Error('NIDHI_SHARE_REQUEST_CONFLICT');
      }
      return prior;
    }
    const member = await requireNidhiMemberForSharePurchase(tx, actor, memberId);
    await requireCurrentOnboardingKyc(tx, actor, member.customerId);
    const terms = await currentNidhiShareTerms(tx, actor);
    const asOf = await createSandboxBusinessClock().getCurrentBusinessDate(actor, tx);
    await assertWithinAuthorizedCapitalInTx(tx, actor, shareCount, terms.nominalValue, asOf);
    const totalAmount = terms.nominalValue.times(shareCount);
    if (!totalAmount.gt(0) || totalAmount.gte('10000000000000000')) throw new Error('NIDHI_SHARE_AMOUNT_RANGE');
    return tx.nidhiShareApplication.create({ data: {
      tenantId, appType, branchId, memberProfileId: memberId, termsId: terms.id, nominalValue: terms.nominalValue,
      shareCount, totalAmount, idempotencyKey, makerId,
    } });
  });
}

export function shareSubscriptionReference(applicationId: string) {
  return 'share-fund-' + applicationId.toLowerCase();
}

export function shareSubscriptionDraft(application: NidhiShareApplication, businessDate: string) {
  return {
    kind: 'share_subscription' as const, businessDate, subjectRef: application.memberProfileId.toLowerCase(),
    sourceRef: shareSubscriptionReference(application.id), sequence: 1,
    components: { subscription: application.totalAmount.toFixed(2) },
  };
}

export function shareAllotmentDraft(application: NidhiShareApplication, businessDate: string, resolution: string) {
  const resolutionHash = nidhiEvidenceHash.parse(resolution);
  return {
    kind: 'share_allotment' as const, businessDate, subjectRef: application.memberProfileId.toLowerCase(),
    sourceRef: `share-issue-${application.id.toLowerCase()}-${resolutionHash}`, sequence: 1,
    components: { allotment: application.totalAmount.toFixed(2) },
  };
}

function scopedApplication(tx: Tx, { tenantId, appType, branchId }: Actor, id: string) {
  return tx.nidhiShareApplication.findFirstOrThrow({
    where: { tenantId, appType, branchId, id },
    include: {
      allotment: { include: { event: { select: { reversal: { select: { id: true } } } } } },
      subscriptionEvent: { include: { reversal: true } },
    },
  });
}

async function assertApplicationNotCancelledInTx(tx: Tx, tenantId: string, applicationId: string) {
  const cancelled = await tx.auditLog.findFirst({
    where: {
      tenantId,
      entityType: 'nidhi_share_application',
      entityId: applicationId,
      action: { in: ['nidhi_share_application_cancelled', 'nidhi_share_application_refunded'] },
    },
    select: { id: true },
  });
  if (cancelled) throw new Error('NIDHI_SHARE_APPLICATION_CANCELLED');
}

export function shareRefundReversalDraft(application: Pick<NidhiShareApplication, 'id' | 'subscriptionEventId'>, businessDate: string) {
  if (!application.subscriptionEventId) throw new Error('NIDHI_SHARE_SUBSCRIPTION_REQUIRED');
  return {
    originalId: application.subscriptionEventId,
    sourceRef: `share-refund-${application.id.toLowerCase()}`.slice(0, 128),
    sequence: 1,
    businessDate,
  };
}

export function postNidhiShareSubscription(
  actor: Actor, matrix: NidhiPostingMatrix, id: string, businessDate: string, decisionId: string, settlementLineId: string,
) {
  const { tenantId, appType, branchId } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const application = await scopedApplication(tx, actor, id);
    await assertApplicationNotCancelledInTx(tx, tenantId, application.id);
    if (!application.subscriptionEventId) {
      await requireNidhiMemberForSharePurchase(tx, actor, application.memberProfileId);
      const terms = await currentNidhiShareTerms(tx, actor);
      if (terms.id !== application.termsId) throw new Error('NIDHI_SHARE_TERMS_CHANGED');
      await assertWithinAuthorizedCapitalInTx(tx, actor, application.shareCount, application.nominalValue, businessDate, application.id);
    }
    const { event } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
      ...shareSubscriptionDraft(application, businessDate), decisionId, settlementLineId,
    });
    if (application.subscriptionEventId && application.subscriptionEventId !== event.id) throw new Error('NIDHI_SHARE_SUBSCRIPTION_CONFLICT');
    if (!application.subscriptionEventId) {
      await tx.nidhiShareApplication.update({ where: { id, tenantId, appType, branchId }, data: { subscriptionEventId: event.id } });
      const onboarding = await tx.nidhiOnboardingCase.findFirst({
        where: { tenantId, appType, branchId, admissionShareAppId: id, stage: 'SHARE_PAYMENT_PENDING' },
        select: { id: true, revisionNo: true },
      });
      if (onboarding) {
        const rev = await tx.nidhiOnboardingRevision.findFirstOrThrow({
          where: { caseId: onboarding.id, number: onboarding.revisionNo },
          select: { id: true },
        });
        await tx.nidhiOnboardingCase.update({
          where: { id: onboarding.id },
          data: { stage: 'SHARE_ALLOTMENT_PENDING', version: { increment: 1 } },
        });
        await tx.nidhiOnboardingEvent.create({
          data: {
            caseId: onboarding.id,
            revisionId: rev.id,
            action: 'ADMISSION_SHARE_PAYMENT_CONFIRMED',
            actorId: actor.userId,
            actorRole: actor.role,
            detail: { applicationId: id, financialEventId: event.id },
          },
        });
      }
    }
    return event;
  });
}

export function allotNidhiShares(
  actor: Actor, matrix: NidhiPostingMatrix, id: string, businessDate: string, resolution: string, decisionId: string,
) {
  const { tenantId, appType, branchId } = actor;
  const date = sandboxLedgerBusinessDay(businessDate);
  const resolutionHash = nidhiEvidenceHash.parse(resolution);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const application = await scopedApplication(tx, actor, id);
    await assertApplicationNotCancelledInTx(tx, tenantId, application.id);
    if (!application.allotment) {
      await requireNidhiMemberForSharePurchase(tx, actor, application.memberProfileId);
      if (!application.subscriptionEvent || application.subscriptionEvent.reversal || application.subscriptionEvent.businessDate > date) {
        throw new Error('NIDHI_SHARE_SUBSCRIPTION_REQUIRED');
      }
      await assertWithinAuthorizedCapitalInTx(tx, actor, application.shareCount, application.nominalValue, businessDate, application.id);
    }
    const { event } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
      ...shareAllotmentDraft(application, businessDate, resolutionHash), decisionId,
    });
    if (application.allotment) {
      if (application.allotment.eventId !== event.id) throw new Error('NIDHI_SHARE_ALLOTMENT_CONFLICT');
      return application.allotment;
    }
    // The ledger holds the entity lock until this transaction commits.
    const range = await tx.nidhiShareAllotment.aggregate({ where: { tenantId, appType }, _max: { distinctiveTo: true } });
    const distinctiveFrom = (range._max.distinctiveTo ?? 0) + 1;
    const distinctiveTo = nidhiCount.parse(distinctiveFrom + application.shareCount - 1);
    const row = await tx.nidhiShareAllotment.create({ data: {
      tenantId, appType, branchId, memberProfileId: application.memberProfileId, applicationId: id, eventId: event.id,
      shareCount: application.shareCount, nominalValue: application.nominalValue, paidAmount: application.totalAmount,
      allotmentDate: date, distinctiveFrom, distinctiveTo, certificateNo: String(distinctiveFrom), resolutionHash,
    } });
    await tx.nidhiShareTransaction.create({ data: {
      tenantId, appType, branchId, memberProfileId: row.memberProfileId, txnType: 'allotment', shareCount: row.shareCount,
      amount: row.paidAmount, eventId: event.id,
    } });
    const onboarding = await tx.nidhiOnboardingCase.findFirst({
      where: { tenantId, appType, branchId, admissionShareAppId: id, stage: 'SHARE_ALLOTMENT_PENDING' },
      select: { id: true, revisionNo: true },
    });
    if (onboarding) {
      const [terms, held, rev] = await Promise.all([
        currentNidhiShareTerms(tx, actor),
        nidhiMemberShareCount(tx, actor, row.memberProfileId),
        tx.nidhiOnboardingRevision.findFirstOrThrow({
          where: { caseId: onboarding.id, number: onboarding.revisionNo },
          select: { id: true },
        }),
      ]);
      if (held >= terms.minimumAdmissionShares) {
        await tx.nidhiOnboardingCase.update({
          where: { id: onboarding.id },
          data: { stage: 'ACTIVATION_PENDING', version: { increment: 1 } },
        });
        await tx.nidhiOnboardingEvent.create({
          data: {
            caseId: onboarding.id,
            revisionId: rev.id,
            action: 'ADMISSION_SHARES_ALLOTTED',
            actorId: actor.userId,
            actorRole: actor.role,
            detail: { applicationId: id, allotmentId: row.id, certificateNo: row.certificateNo, heldShares: held },
          },
        });
      }
    }
    return row;
  });
}

const cancelOrRefundSchema = z.object({
  applicationId: nidhiReference,
  businessDate: z.iso.date(),
  reason: z.string().trim().min(3).max(255),
  evidenceHash: nidhiEvidenceHash,
  decisionId: nidhiReference.optional(),
  settlementLineId: nidhiReference.optional(),
}).strict();

export function cancelOrRefundNidhiShareApplication(
  actor: Actor,
  _matrix: NidhiPostingMatrix,
  input: z.input<typeof cancelOrRefundSchema>,
) {
  const parsed = cancelOrRefundSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    const application = await scopedApplication(tx, actor, parsed.applicationId);
    const existingLog = await tx.auditLog.findFirst({
      where: {
        tenantId: actor.tenantId,
        entityType: 'nidhi_share_application',
        entityId: application.id,
        action: { in: ['nidhi_share_application_cancelled', 'nidhi_share_application_refunded'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existingLog) {
      return {
        applicationId: application.id,
        status: existingLog.action === 'nidhi_share_application_refunded' ? 'REFUNDED' as const : 'CANCELLED' as const,
        replayed: true,
        refundEventId: application.subscriptionEvent?.reversal?.id ?? null,
      };
    }

    if (application.allotment && !application.allotment.event.reversal) {
      throw new Error('NIDHI_SHARE_APPLICATION_ALREADY_ALLOTTED');
    }

    if (application.subscriptionEventId && !application.subscriptionEvent?.reversal) {
      await lockSandboxLedger(tx, actor, 'check');
      if (!parsed.decisionId) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
      if (!parsed.settlementLineId) throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
      const draft = shareRefundReversalDraft(application, parsed.businessDate);
      const { event: refundEvent } = await reverseNidhiSandboxEventInTx(tx, actor, {
        ...draft,
        decisionId: parsed.decisionId,
        settlementLineId: parsed.settlementLineId,
      });
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_share_application_refunded',
          entityType: 'nidhi_share_application',
          entityId: application.id,
          newValue: JSON.stringify({
            refundEventId: refundEvent.id,
            settlementLineId: parsed.settlementLineId,
            reason: parsed.reason,
            evidenceHash: parsed.evidenceHash,
          }),
        },
      });
      return {
        applicationId: application.id,
        status: 'REFUNDED' as const,
        replayed: false,
        refundEventId: refundEvent.id,
      };
    }

    await lockSandboxLedger(tx, actor, 'make');
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_share_application_cancelled',
        entityType: 'nidhi_share_application',
        entityId: application.id,
        newValue: JSON.stringify({
          reason: parsed.reason,
          evidenceHash: parsed.evidenceHash,
          businessDate: parsed.businessDate,
        }),
      },
    });
    return {
      applicationId: application.id,
      status: 'CANCELLED' as const,
      replayed: false,
      refundEventId: null,
    };
  });
}

const SHARE_JOINT_HOLDER_ENTITY = 'nidhi_share_joint_holder';

export const shareJointHolderProposalSchema = z.object({
  folioMemberProfileId: nidhiReference,
  jointMemberProfileId: nidhiReference,
  holderOrder: z.number().int().min(2).max(10),
  effectiveFrom: z.iso.date(),
  evidenceHash: nidhiEvidenceHash,
}).strict();

export function proposeShareJointHolder(
  actor: Actor,
  input: z.input<typeof shareJointHolderProposalSchema>,
) {
  const parsed = shareJointHolderProposalSchema.parse(input);
  if (parsed.folioMemberProfileId === parsed.jointMemberProfileId) {
    throw new Error('NIDHI_JOINT_HOLDER_INVALID');
  }
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await requireNidhiMember(tx, actor, parsed.folioMemberProfileId);
    await requireNidhiMember(tx, actor, parsed.jointMemberProfileId);
    const conflict = await tx.nidhiShareJointHolder.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        folioMemberProfileId: parsed.folioMemberProfileId,
        holderOrder: parsed.holderOrder,
        endedAt: null,
      },
      select: { id: true },
    });
    if (conflict) throw new Error('NIDHI_JOINT_HOLDER_ORDER_CONFLICT');
    const approval = await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: SHARE_JOINT_HOLDER_ENTITY,
        entityId: parsed.folioMemberProfileId,
        amount: new Prisma.Decimal(parsed.holderOrder),
        approverRole: 'nidhi_policy_checker',
        status: 'pending',
        requestedById: actor.userId,
        reviewNote: JSON.stringify(parsed),
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_share_joint_holder_proposed',
        entityType: SHARE_JOINT_HOLDER_ENTITY,
        entityId: approval.id,
        newValue: JSON.stringify(parsed),
      },
    });
    return { approvalId: approval.id, status: approval.status, ...parsed };
  });
}

export function approveShareJointHolder(actor: Actor, approvalId: string) {
  const id = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const req = await tx.accountingApproval.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: SHARE_JOINT_HOLDER_ENTITY,
        approverRole: 'nidhi_policy_checker',
      },
    });
    if (!req || req.requestedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }
    if (req.status !== 'pending') {
      throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    }
    await assertCurrentNidhiLedgerMaker(tx, actor, req.requestedById);
    const parsed = shareJointHolderProposalSchema.parse(JSON.parse(req.reviewNote ?? '{}'));
    await requireNidhiMember(tx, actor, parsed.folioMemberProfileId);
    await requireNidhiMember(tx, actor, parsed.jointMemberProfileId);

    const existingActiveOrder = await tx.nidhiShareJointHolder.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        folioMemberProfileId: parsed.folioMemberProfileId,
        holderOrder: parsed.holderOrder,
        endedAt: null,
      },
      select: { id: true },
    });
    if (existingActiveOrder) throw new Error('NIDHI_JOINT_HOLDER_ORDER_CONFLICT');

    await tx.accountingApproval.update({
      where: { id: req.id },
      data: {
        status: 'approved',
        approvedById: actor.userId,
        reviewedAt: new Date(),
      },
    });

    const record = await tx.nidhiShareJointHolder.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        folioMemberProfileId: parsed.folioMemberProfileId,
        jointMemberProfileId: parsed.jointMemberProfileId,
        holderOrder: parsed.holderOrder,
        effectiveFrom: new Date(`${parsed.effectiveFrom}T00:00:00.000Z`),
        approvalId: req.id,
        evidenceHash: parsed.evidenceHash,
        makerId: req.requestedById,
        checkerId: actor.userId,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_share_joint_holder_approved',
        entityType: SHARE_JOINT_HOLDER_ENTITY,
        entityId: record.id,
        newValue: JSON.stringify({ approvalId: req.id, ...parsed }),
      },
    });
    return { id: record.id, approvalId: req.id, status: 'approved' as const, ...parsed };
  });
}
