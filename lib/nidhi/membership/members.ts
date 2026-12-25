import { createHash } from 'node:crypto';
import { Prisma, type NidhiMemberProfile, type NidhiShareTerms } from '@prisma/client';
import { z } from 'zod';
import { startOfBusinessDayUtc } from '@/lib/businessTime';
import { lockSandboxLedger, requireNidhiSandboxDecision, runNidhiLedgerTransaction, sandboxLedgerBusinessDay } from '@/lib/accounting/nidhiLedger';
import { nidhiApprovalIntentRef, nidhiCount, nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import { validateCompanyPolicyAgainstStatutoryBounds } from '../regulatory/bundleService';
import { prepareEncryptedEvidence, readEncryptedEvidence, storeEncryptedEvidenceInTx } from '../evidenceStorage';

import {
  NIDHI_ONBOARDING_FLAG,
  NIDHI_ONBOARDING_POLICY_PREFIX,
  SHARE_PAYMENT_CONDITIONS,
  type SharePaymentCondition,
  onboardingPolicyDefinition,
} from './onboardingContract';
import { requireCurrentOnboardingKyc } from './onboardingPolicy';

export { SHARE_PAYMENT_CONDITIONS, type SharePaymentCondition };

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;
const termsSchema = z.object({
  policyVersionId: nidhiReference,
  nominalValue: nidhiMoney,
  minimumAdmissionShares: z.number().int().min(0).max(100000).default(0),
  minimumFdShares: nidhiCount,
  minimumRdShares: nidhiCount,
  minimumSavingsShares: nidhiCount.default(1),
  minimumAge: nidhiCount.max(120),
  sharePaymentCondition: z.enum(SHARE_PAYMENT_CONDITIONS).optional(),
  effectiveFrom: z.iso.date().optional(),
  effectiveTo: z.iso.date().nullish(),
  aoaReference: z.string().trim().max(160).optional(),
  issueFeePerShare: nidhiMoney.default('0.00'),
  changeSummary: z.string().trim().max(300).optional(),
  supersedesId: nidhiReference.optional(),
  isSyntheticTraining: z.boolean().default(false),
  evidenceHash: nidhiEvidenceHash,
}).strict();
const memberSchema = z.object({
  customerId: nidhiReference,
  memberNumber: nidhiReference,
  legacyMemberId: z.string().trim().min(1).max(191).optional(),
  applicantType: z.literal('individual'),
  dateOfBirth: z.iso.date(),
  introducerMemberId: nidhiReference.optional(),
  evidenceHash: nidhiEvidenceHash,
}).strict();

export function shareTermsIntent(actor: Actor, terms: NidhiShareTerms) {
  return nidhiApprovalIntentRef(actor, 'approveShareTerms', terms.id, [
    terms.policyVersionId, terms.revisionNumber, terms.nominalValue.toFixed(2),
    terms.minimumAdmissionShares, terms.minimumFdShares, terms.minimumRdShares, terms.minimumSavingsShares,
    terms.minimumAge, terms.sharePaymentCondition, terms.evidenceHash, terms.makerId,
  ]);
}

export function memberAdmissionIntent(actor: Actor, member: NidhiMemberProfile, terms: NidhiShareTerms) {
  return nidhiApprovalIntentRef(actor, 'admitMember', member.id, [
    member.customerId, member.memberNumber, member.legacyMemberId, member.dateOfBirth.toISOString(),
    member.introducerMemberId, member.evidenceHash, member.makerId, terms.id,
  ]);
}

export async function requireCurrentPolicyVersion(
  tx: Tx, { tenantId, appType }: Actor, versionId?: string, asOf = new Date(),
) {
  const version = await tx.nidhiPolicyVersion.findFirst({
    where: { tenantId, appType, id: versionId, appliesFrom: { lte: asOf }, appliesUntil: { gt: asOf },
      approval: { is: { approvedAt: { lte: asOf } } } },
    select: { id: true, appliesFrom: true, appliesUntil: true },
  });
  if (!version) throw new Error('NIDHI_ACTIVE_POLICY_REQUIRED');
  return version;
}

export function proposeNidhiShareTerms(actor: Actor, input: z.input<typeof termsSchema>) {
  const { tenantId, appType, branchId, userId: makerId, role } = actor;
  const proposed = termsSchema.parse(input);
  const nominalValue = new Prisma.Decimal(proposed.nominalValue);
  if (!nominalValue.gt(0)) throw new Error('NIDHI_SHARE_NOMINAL_VALUE');
  if (!new Prisma.Decimal(proposed.issueFeePerShare).eq(0)) {
    throw new Error('NIDHI_SHARE_ISSUE_FEE_PROHIBITED');
  }

  const resolvedPaymentCondition: SharePaymentCondition = proposed.sharePaymentCondition ?? (
    proposed.minimumAdmissionShares > 0 ? 'FULLY_PAID_BANK_SETTLED' : 'NONE_AT_ADMISSION'
  );
  if (proposed.minimumAdmissionShares > 0 && resolvedPaymentCondition === 'NONE_AT_ADMISSION') {
    throw new Error('NIDHI_SHARE_PAYMENT_CONDITION_INVALID');
  }

  const statutory = validateCompanyPolicyAgainstStatutoryBounds({
    shareNominalValue: nominalValue.toFixed(2),
    minimumMemberAge: proposed.minimumAge,
    minimumAdmissionShares: proposed.minimumAdmissionShares,
    minimumFdShares: proposed.minimumFdShares,
    minimumRdShares: proposed.minimumRdShares,
    minimumSavingsShares: proposed.minimumSavingsShares,
  });
  if (!statutory.valid) {
    throw new Error(`${statutory.code}: ${statutory.violations.join(' ')}`);
  }
  const statutoryCheckDigest = createHash('sha256').update(JSON.stringify(statutory.labels)).digest('hex');

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await requireCurrentPolicyVersion(tx, actor, proposed.policyVersionId);
    const revisions = await tx.nidhiShareTerms.findMany({
      where: { tenantId, appType, branchId, policyVersionId: proposed.policyVersionId },
      orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }],
      include: { events: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } },
    });
    const latest = revisions[0] ?? null;
    const latestIsPending = Boolean(latest && !latest.approvedAt && latest.events[0]?.action !== 'RETURNED');
    if (latestIsPending && latest) {
      if (latest.makerId === makerId && latest.nominalValue.eq(nominalValue) && latest.evidenceHash === proposed.evidenceHash &&
          latest.minimumAdmissionShares === proposed.minimumAdmissionShares &&
          latest.minimumFdShares === proposed.minimumFdShares && latest.minimumRdShares === proposed.minimumRdShares &&
          latest.minimumSavingsShares === proposed.minimumSavingsShares &&
          latest.minimumAge === proposed.minimumAge && latest.sharePaymentCondition === resolvedPaymentCondition) {
        return latest;
      }
      throw new Error('NIDHI_SHARE_TERMS_CONFLICT');
    }

    const parseIsoDay = (raw: string) => new Date(`${z.iso.date().parse(raw)}T00:00:00.000Z`);
    const effectiveFromDate = proposed.effectiveFrom ? parseIsoDay(proposed.effectiveFrom) : startOfBusinessDayUtc();
    const effectiveToDate = proposed.effectiveTo ? parseIsoDay(proposed.effectiveTo) : null;
    if (effectiveToDate && effectiveToDate < effectiveFromDate) {
      throw new Error('NIDHI_SHARE_TERMS_EFFECTIVE_WINDOW_INVALID');
    }
    for (const prev of revisions) {
      if (!prev.approvedAt || (proposed.supersedesId && prev.id === proposed.supersedesId)) continue;
      if (prev.effectiveTo) {
        const pFrom = prev.effectiveFrom ?? new Date(0);
        const pTo = prev.effectiveTo;
        const cTo = effectiveToDate ?? new Date('9999-12-31T00:00:00.000Z');
        if (!(cTo < pFrom || effectiveFromDate > pTo)) {
          throw new Error('NIDHI_SHARE_TERMS_DATE_OVERLAP');
        }
      }
    }

    const revisionNumber = (latest?.revisionNumber ?? 0) + 1;
    const created = await tx.nidhiShareTerms.create({
      data: {
        tenantId,
        appType,
        branchId,
        policyVersionId: proposed.policyVersionId,
        revisionNumber,
        nominalValue,
        minimumAdmissionShares: proposed.minimumAdmissionShares,
        minimumFdShares: proposed.minimumFdShares,
        minimumRdShares: proposed.minimumRdShares,
        minimumSavingsShares: proposed.minimumSavingsShares,
        minimumAge: proposed.minimumAge,
        sharePaymentCondition: resolvedPaymentCondition,
        effectiveFrom: effectiveFromDate,
        effectiveTo: effectiveToDate,
        aoaReference: proposed.aoaReference || null,
        issueFeePerShare: new Prisma.Decimal(proposed.issueFeePerShare),
        supersedesId: proposed.supersedesId ?? latest?.id ?? null,
        changeSummary: proposed.changeSummary || null,
        statutoryCheckDigest,
        isSyntheticTraining: proposed.isSyntheticTraining,
        evidenceHash: proposed.evidenceHash,
        makerId,
      },
    });
    await tx.nidhiShareTermsEvent.create({
      data: {
        termsId: created.id,
        action: 'PROPOSED',
        actorId: makerId,
        actorRole: role,
        remarks: proposed.changeSummary || null,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId,
        userId: makerId,
        action: 'nidhi_share_terms_proposed',
        entityType: 'nidhi_share_terms',
        entityId: created.id,
        newValue: JSON.stringify({
          revisionNumber,
          minimumAdmissionShares: created.minimumAdmissionShares,
          minimumFdShares: created.minimumFdShares,
          minimumRdShares: created.minimumRdShares,
          minimumSavingsShares: created.minimumSavingsShares,
          minimumAge: created.minimumAge,
          sharePaymentCondition: created.sharePaymentCondition,
          branchId,
        }),
      },
    });
    return created;
  });
}

export function approveNidhiShareTerms(actor: Actor, id: string, decisionId: string) {
  const { tenantId, appType, branchId, userId: checkerId, role } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const terms = await tx.nidhiShareTerms.findFirst({
      where: { tenantId, appType, branchId, id },
      include: { events: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } },
    });
    if (!terms) throw new Error('NIDHI_SHARE_TERMS_REQUIRED');
    await requireCurrentPolicyVersion(tx, actor, terms.policyVersionId);
    if (terms.events[0]?.action === 'RETURNED') throw new Error('NIDHI_SHARE_TERMS_RETURNED');
    const statutory = validateCompanyPolicyAgainstStatutoryBounds({
      shareNominalValue: terms.nominalValue.toFixed(2),
      minimumMemberAge: terms.minimumAge,
      minimumAdmissionShares: terms.minimumAdmissionShares,
      minimumFdShares: terms.minimumFdShares,
      minimumRdShares: terms.minimumRdShares,
      minimumSavingsShares: terms.minimumSavingsShares,
    });
    if (!statutory.valid) {
      throw new Error(`${statutory.code}: ${statutory.violations.join(' ')}`);
    }
    const makerId = await requireNidhiSandboxDecision(tx, actor, decisionId, id, 'approveShareTerms', shareTermsIntent(actor, terms));
    if (makerId !== terms.makerId) throw new Error('NIDHI_SHARE_TERMS_MAKER');
    if (terms.approvedAt) return terms;
    const approved = await tx.nidhiShareTerms.update({
      where: { id, tenantId, appType, branchId },
      data: { checkerId, approvedAt: new Date() },
    });
    await tx.nidhiShareTermsEvent.create({
      data: {
        termsId: approved.id,
        action: 'APPROVED',
        actorId: checkerId,
        actorRole: role,
        remarks: `Revision ${approved.revisionNumber} approved`,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId,
        userId: checkerId,
        action: 'nidhi_share_terms_approved',
        entityType: 'nidhi_share_terms',
        entityId: approved.id,
        newValue: JSON.stringify({ revisionNumber: approved.revisionNumber, branchId }),
      },
    });
    return approved;
  });
}

export function returnNidhiShareTerms(actor: Actor, id: string, remarks: string) {
  const { tenantId, appType, branchId, userId: checkerId, role } = actor;
  const cleanRemarks = z.string().trim().min(8).max(300).parse(remarks);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const terms = await tx.nidhiShareTerms.findFirst({
      where: { tenantId, appType, branchId, id },
      include: { events: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } },
    });
    if (!terms) throw new Error('NIDHI_SHARE_TERMS_REQUIRED');
    if (terms.makerId === checkerId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (terms.approvedAt || terms.events[0]?.action === 'RETURNED') throw new Error('NIDHI_SHARE_TERMS_CONFLICT');
    const event = await tx.nidhiShareTermsEvent.create({
      data: {
        termsId: terms.id,
        action: 'RETURNED',
        actorId: checkerId,
        actorRole: role,
        remarks: cleanRemarks,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId,
        userId: checkerId,
        action: 'nidhi_share_terms_returned',
        entityType: 'nidhi_share_terms',
        entityId: terms.id,
        newValue: JSON.stringify({ revisionNumber: terms.revisionNumber, remarks: cleanRemarks, branchId }),
      },
    });
    return { ...terms, returnedAt: event.createdAt.toISOString(), returnReason: cleanRemarks };
  });
}

export async function currentNidhiShareTerms(tx: Tx, actor: Actor, asOfDate?: Date | string) {
  const { tenantId, appType, branchId } = actor;
  const effDay = typeof asOfDate === 'string'
    ? new Date(`${z.iso.date().parse(asOfDate)}T00:00:00.000Z`)
    : (asOfDate ?? startOfBusinessDayUtc());
  const now = new Date();
  const policy = await requireCurrentPolicyVersion(tx, actor, undefined, now);
  const terms = await tx.nidhiShareTerms.findFirst({
    where: {
      tenantId,
      appType,
      branchId,
      policyVersionId: policy.id,
      approvedAt: { lte: now },
      checkerId: { not: null },
      AND: [
        { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: effDay } }] },
        { OR: [{ effectiveTo: null }, { effectiveTo: { gte: effDay } }] },
      ],
    },
    orderBy: [{ revisionNumber: 'desc' }, { approvedAt: 'desc' }],
  });
  if (!terms?.approvedAt || !terms.checkerId || terms.checkerId === terms.makerId) throw new Error('NIDHI_SHARE_TERMS_REQUIRED');
  return terms;
}

async function eligibleCustomer(tx: Tx, { tenantId, appType, branchId }: Actor, id: string) {
  const customer = await tx.customer.findFirst({
    where: { id, tenantId, appType, branchId, status: 'active', deletedAt: null },
    select: { id: true, kycStatus: true, kycVerifiedAt: true, kycVerifiedById: true },
  });
  if (!customer) throw new Error('NIDHI_CUSTOMER_NOT_FOUND');
  return customer;
}

export function ageOn(birth: Date, date: Date) {
  const beforeBirthday = date.getUTCMonth() < birth.getUTCMonth() ||
    (date.getUTCMonth() === birth.getUTCMonth() && date.getUTCDate() < birth.getUTCDate());
  return date.getUTCFullYear() - birth.getUTCFullYear() - Number(beforeBirthday);
}

export function submitNidhiMembership(actor: Actor, input: z.input<typeof memberSchema>, onboardingCaseId?: string) {
  const { tenantId, appType, branchId, userId: makerId } = actor;
  const { applicantType: _individual, ...proposed } = memberSchema.parse(input);
  void _individual;
  const dateOfBirth = sandboxLedgerBusinessDay(proposed.dateOfBirth);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await eligibleCustomer(tx, actor, proposed.customerId);
    const terms = await currentNidhiShareTerms(tx, actor);
    if (ageOn(dateOfBirth, startOfBusinessDayUtc()) < terms.minimumAge) throw new Error('NIDHI_MEMBER_AGE');
    if (proposed.introducerMemberId) await requireNidhiMember(tx, actor, proposed.introducerMemberId);
    const dupNumber = await tx.nidhiMemberProfile.findFirst({
      where: { tenantId, appType, memberNumber: proposed.memberNumber, NOT: { customerId: proposed.customerId } },
      select: { id: true },
    });
    if (dupNumber) throw new Error('NIDHI_MEMBER_NUMBER_DUPLICATE');
    const prior = await tx.nidhiMemberProfile.findFirst({ where: { tenantId, appType, branchId, customerId: proposed.customerId } });
    if (prior) {
      if (onboardingCaseId && prior.membershipStatus === 'verification_pending' && prior.makerId === makerId &&
          prior.memberNumber === proposed.memberNumber && prior.evidenceHash !== proposed.evidenceHash) {
        const tracked = await tx.nidhiOnboardingCase.findFirst({
          where: { tenantId, appType, branchId, id: onboardingCaseId, customerId: prior.customerId,
            memberId: prior.id, makerId, stage: 'KYC_COMPLETE', workflowId: null,
            revisions: { some: { snapshotDigest: proposed.evidenceHash } } },
          select: { id: true },
        });
        if (tracked) return tx.nidhiMemberProfile.update({
          where: { tenantId, appType, branchId, id: prior.id },
          data: { evidenceHash: proposed.evidenceHash, dateOfBirth, introducerMemberId: proposed.introducerMemberId ?? null },
        });
      }
      if (prior.makerId !== makerId || prior.memberNumber !== proposed.memberNumber ||
          prior.legacyMemberId !== (proposed.legacyMemberId ?? null) || prior.dateOfBirth.getTime() !== dateOfBirth.getTime() ||
          prior.introducerMemberId !== (proposed.introducerMemberId ?? null) || prior.evidenceHash !== proposed.evidenceHash) {
        throw new Error('NIDHI_MEMBER_APPLICATION_CONFLICT');
      }
      return prior;
    }
    return tx.nidhiMemberProfile.create({ data: {
      ...proposed, dateOfBirth, tenantId, appType, branchId, makerId, membershipStatus: 'verification_pending',
    } });
  });
}

export async function readNidhiMembershipAdmission(tx: Tx, actor: Actor, id: string) {
  const { tenantId, appType, branchId } = actor;
  const member = await tx.nidhiMemberProfile.findUnique({ where: { tenantId_appType_branchId_id: { tenantId, appType, branchId, id } } });
  if (member?.membershipStatus !== 'verification_pending') throw new Error('NIDHI_MEMBER_APPROVAL_STATE');
  const kyc = await eligibleCustomer(tx, actor, member.customerId);
  if (kyc.kycStatus !== 'verified' || !kyc.kycVerifiedAt || !kyc.kycVerifiedById || kyc.kycVerifiedById === member.makerId) {
    throw new Error('NIDHI_MEMBER_KYC_REQUIRED');
  }
  await requireCurrentOnboardingKyc(tx, actor, member.customerId);
  const terms = await currentNidhiShareTerms(tx, actor);
  if (ageOn(member.dateOfBirth, startOfBusinessDayUtc()) < terms.minimumAge) throw new Error('NIDHI_MEMBER_AGE');
  if (member.introducerMemberId) await requireNidhiMember(tx, actor, member.introducerMemberId);
  return { member, terms };
}

export function approveNidhiMembership(actor: Actor, id: string, decisionId: string) {
  return runNidhiLedgerTransaction((tx) => approveNidhiMembershipInTx(tx, actor, id, decisionId));
}

export async function approveNidhiMembershipInTx(tx: Tx, actor: Actor, id: string, decisionId: string, onboardingCaseId?: string) {
  const { tenantId, appType, branchId, userId: checkerId } = actor;
  await lockSandboxLedger(tx, actor);
  const onboarding = await tx.nidhiOnboardingCase.findFirst({
    where: { tenantId, appType, branchId, kind: 'ADMISSION', customerId: (await tx.nidhiMemberProfile.findFirst({
      where: { id, tenantId, appType, branchId }, select: { customerId: true },
    }))?.customerId ?? '' },
    select: { id: true, workflow: { select: { policyDecisionId: true } } },
  });
  if (onboarding && (onboarding.id !== onboardingCaseId || onboarding.workflow?.policyDecisionId !== decisionId)) {
    throw new Error('NIDHI_ONBOARDING_REVIEW_REQUIRED');
  }
  const prior = await tx.nidhiMemberProfile.findFirst({
    where: { id, tenantId, appType, branchId, membershipStatus: 'approved', checkerId, decisionId },
  });
  if (prior) return prior;
  const { member, terms } = await readNidhiMembershipAdmission(tx, actor, id);
  if (terms.minimumAdmissionShares > 0) {
    const held = await nidhiMemberShareCount(tx, actor, member.id);
    if (held < terms.minimumAdmissionShares) throw new Error('NIDHI_ADMISSION_SHARES_REQUIRED');
  }
  const dupNumber = await tx.nidhiMemberProfile.findFirst({
    where: { tenantId, appType, memberNumber: member.memberNumber, NOT: { id } },
    select: { id: true },
  });
  if (dupNumber) throw new Error('NIDHI_MEMBER_NUMBER_DUPLICATE');
  const makerId = await requireNidhiSandboxDecision(tx, actor, decisionId, id, 'admitMember', memberAdmissionIntent(actor, member, terms));
  if (makerId !== member.makerId) throw new Error('NIDHI_MEMBER_MAKER');
  const updated = await tx.nidhiMemberProfile.updateMany({
    where: { id, tenantId, appType, branchId, membershipStatus: 'verification_pending' },
    data: { membershipStatus: 'approved', checkerId, decisionId, joinedAt: new Date() },
  });
  if (updated.count !== 1) throw new Error('NIDHI_MEMBER_APPROVAL_STATE');
  return tx.nidhiMemberProfile.findUniqueOrThrow({ where: { id, tenantId, appType, branchId } });
}

export async function requireNidhiMember(tx: Tx, actor: Actor, id: string) {
  const { tenantId, appType, branchId } = actor;
  const member = await tx.nidhiMemberProfile.findFirst({
    where: { id, tenantId, appType, branchId, membershipStatus: 'approved', customer: {
      tenantId, appType, branchId, status: 'active', deletedAt: null, kycStatus: 'verified',
      kycVerifiedAt: { not: null }, kycVerifiedById: { not: null },
    } },
  });
  if (!member) throw new Error('NIDHI_APPROVED_MEMBER_REQUIRED');
  return member;
}

export async function nidhiMemberShareCount(tx: Tx, { tenantId, appType, branchId }: Actor, memberProfileId: string) {
  const scope = { tenantId, appType, branchId };
  const [totals, transfersIn, transfersOut] = await Promise.all([
    tx.nidhiShareTransaction.aggregate({
      where: { ...scope, memberProfileId, event: { ...scope, reversal: { is: null } } },
      _sum: { shareCount: true },
    }),
    tx.nidhiShareTransfer.aggregate({
      where: { ...scope, toMemberId: memberProfileId, status: 'EXECUTED' },
      _sum: { shares: true },
    }),
    tx.nidhiShareTransfer.aggregate({
      where: { ...scope, fromMemberId: memberProfileId, status: 'EXECUTED' },
      _sum: { shares: true },
    }),
  ]);
  return (totals._sum.shareCount ?? 0) + (transfersIn._sum.shares ?? 0) - (transfersOut._sum.shares ?? 0);
}

export async function requireNidhiMemberForSharePurchase(tx: Tx, actor: Actor, id: string) {
  const { tenantId, appType, branchId } = actor;
  const member = await tx.nidhiMemberProfile.findFirst({
    where: {
      id, tenantId, appType, branchId,
      customer: {
        tenantId, appType, branchId, status: 'active', deletedAt: null, kycStatus: 'verified',
        kycVerifiedAt: { not: null }, kycVerifiedById: { not: null },
      },
    },
  });
  if (!member) throw new Error('NIDHI_APPROVED_MEMBER_REQUIRED');
  if (member.membershipStatus === 'approved') return member;
  if (member.membershipStatus !== 'verification_pending') throw new Error('NIDHI_APPROVED_MEMBER_REQUIRED');
  const admission = await tx.nidhiOnboardingCase.findFirst({
    where: {
      tenantId, appType, branchId, memberId: member.id, kind: 'ADMISSION',
      stage: { in: ['SHARE_SUBSCRIPTION_PENDING', 'SHARE_PAYMENT_PENDING', 'SHARE_ALLOTMENT_PENDING', 'ACTIVATION_PENDING'] },
      workflow: { is: { stage: 'AUTHORIZED', checkerId: { not: null } } },
    },
    select: { id: true },
  });
  if (!admission) throw new Error('NIDHI_APPROVED_MEMBER_REQUIRED');
  return member;
}

export async function requireNidhiDepositShareEligibility(
  tx: Tx,
  actor: Actor,
  memberId: string,
  kind: 'FD' | 'RD' | 'SAVINGS',
  existingObligation = false,
) {
  const member = await requireNidhiMember(tx, actor, memberId);
  if (!existingObligation) await requireCurrentOnboardingKyc(tx, actor, member.customerId);
  const terms = await currentNidhiShareTerms(tx, actor);
  const shares = await nidhiMemberShareCount(tx, actor, member.id);
  const required = kind === 'FD'
    ? terms.minimumFdShares
    : kind === 'RD'
      ? terms.minimumRdShares
      : terms.minimumSavingsShares;
  if (shares < required) {
    throw new Error(kind === 'SAVINGS' ? 'NIDHI_SAVINGS_SHARES_REQUIRED' : 'NIDHI_DEPOSIT_SHARES_REQUIRED');
  }
  return { member, shares, termsId: terms.id };
}

export async function uploadNidhiKycEvidence(
  actor: Actor,
  customerId: string,
  revision: string,
  content: Buffer,
  mimeType: string,
) {
  const cleanCustomerId = nidhiReference.parse(customerId);
  const cleanRev = z.string().trim().min(1).max(64).parse(revision);
  const prepared = await prepareEncryptedEvidence(content, mimeType, {
    scope: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, category: 'KYC', subjectRef: cleanCustomerId },
    uploadedById: actor.userId,
  });
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const customer = await tx.customer.findFirst({
      where: {
        id: cleanCustomerId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!customer) throw new Error('NIDHI_CUSTOMER_NOT_FOUND');
    return storeEncryptedEvidenceInTx(
      tx,
      {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        category: 'KYC',
        subjectRef: customer.id,
        revision: cleanRev,
      },
      actor.userId,
      prepared,
    );
  });
}

export function readNidhiKycEvidence(actor: Actor, customerId: string, revision: string) {
  return readEncryptedEvidence(actor, 'KYC', customerId, revision);
}
