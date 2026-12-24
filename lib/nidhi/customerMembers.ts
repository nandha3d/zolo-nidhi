import { buildShareTransactionLifecycle } from './membership/shareLifecyclePolicy';
import { getEffectiveAuthorizedSharesInTx, shareSubscriptionReference } from './membership/shares';
import { readVerifiedDividendFiscalFact } from './membership/dividendFiscalFacts';
import { createSandboxBusinessClock } from './execution/businessClock';
import { authorizedCapitalCeilingSchema } from './membership/shareClaimsRules';
import { resolveNidhiAuthorityRoleInTx } from './authority';
import { nidhiCorporateActionCapabilities } from './membership/corporateActionCapabilities';
import { selectBestShareWorkflow } from './workflowOrchestrator';
import 'server-only';

import prisma from '@/lib/db';
import { listAvailableBankStatementLines, listCustomerPolicyDecisions } from '@/lib/nidhi/customerPolicyDecision';
import { createHash } from 'node:crypto';
import { effectiveAccrualsByCutoff } from '@/lib/nidhi/deposits/accrual';
import { buildMemberShareholdingLedger } from '@/lib/nidhi/membership/shareholdingLedger';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { findMemberDuplicateCandidates } from '@/lib/nidhi/membership/duplicateMatch';
import { isLegacyKycMissingEvidence, validateKycDocumentFormat } from '@/lib/nidhi/membership/kycRules';
import { validateCompanyPolicyAgainstStatutoryBounds } from '@/lib/nidhi/regulatory/bundleService';

export type CustomerScopeActor = {
  tenantId: string;
  appType: string;
  branchId: string;
  userId: string;
  role: string;
};

function maskTail(value: string | null | undefined, visible = 4): string {
  const raw = (value ?? '').trim();
  if (!raw) return '-';
  if (raw.length <= visible) return '*'.repeat(raw.length);
  return `${'*'.repeat(Math.max(4, raw.length - visible))}${raw.slice(-visible)}`;
}

export async function getNidhiCustomerMembersData(actor: CustomerScopeActor, searchRaw = '', focusedMemberId?: string) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const query = searchRaw.trim();

  const [members, shareTerms, candidateCustomers] = await Promise.all([
    prisma.nidhiMemberProfile.findMany({
      where: {
        ...scope,
        customer: { ...scope, deletedAt: null },
        id: focusedMemberId,
        ...(query
          ? {
              OR: [
                { memberNumber: { contains: query } },
                { customer: { customerCode: { contains: query } } },
                { customer: { name: { contains: query } } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
      select: {
        id: true,
        memberNumber: true,
        membershipStatus: true,
        dateOfBirth: true,
        joinedAt: true,
        customer: {
          select: {
            id: true,
            customerCode: true,
            name: true,
            phone: true,
            kycStatus: true,
            status: true,
          },
        },
        _count: {
          select: {
            nominees: true,
            deposits: true,
          },
        },
      },
    }),
    prisma.nidhiShareTerms.findFirst({
      where: { ...scope, approvedAt: { not: null } },
      orderBy: { approvedAt: 'desc' },
      select: {
        id: true,
        nominalValue: true,
        minimumFdShares: true,
        minimumRdShares: true,
        minimumAge: true,
      },
    }),
    prisma.customer.findMany({
      where: {
        ...scope,
        status: 'active',
        deletedAt: null,
        nidhiMembership: { is: null },
      },
      orderBy: { name: 'asc' },
      take: 50,
      select: {
        id: true,
        customerCode: true,
        name: true,
        kycStatus: true,
        pan: true,
        aadharNumber: true,
        aadhaarDob: true,
        address: true,
      },
    }),
  ]);

  const memberIds = members.map((m) => m.id);
  const customerIds = members.map((m) => m.customer.id);
  const allKycCustomerIds = Array.from(new Set([...customerIds, ...candidateCustomers.map((c) => c.id)]));

  const [shareTotals, transfersIn, transfersOut, loanCounts, policyDecisions, nominees, kycEvidenceRows] = await Promise.all([
    memberIds.length > 0
      ? prisma.nidhiShareTransaction.groupBy({
          by: ['memberProfileId'],
          where: {
            ...scope,
            memberProfileId: { in: memberIds },
            event: { ...scope, reversal: { is: null } },
          },
          _sum: { shareCount: true },
        })
      : Promise.resolve([]),
    memberIds.length > 0
      ? prisma.nidhiShareTransfer.groupBy({
          by: ['toMemberId'],
          where: { ...scope, toMemberId: { in: memberIds }, status: 'EXECUTED' },
          _sum: { shares: true },
        })
      : Promise.resolve([]),
    memberIds.length > 0
      ? prisma.nidhiShareTransfer.groupBy({
          by: ['fromMemberId'],
          where: { ...scope, fromMemberId: { in: memberIds }, status: 'EXECUTED' },
          _sum: { shares: true },
        })
      : Promise.resolve([]),
    customerIds.length > 0
      ? prisma.loan.groupBy({
          by: ['customerId'],
          where: {
            ...scope,
            customerId: { in: customerIds },
            status: { in: ['active', 'overdue', 'sanctioned', 'npa'] },
            deletedAt: null,
          },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    listCustomerPolicyDecisions(actor, ['admitMember', 'verifyNominees', 'exitMembership']),
    memberIds.length > 0
      ? prisma.nidhiMemberNominee.findMany({
          where: { ...scope, memberProfileId: { in: memberIds } },
          orderBy: [{ effectiveFrom: 'desc' }, { nomineeNumber: 'asc' }],
          select: {
            id: true,
            memberProfileId: true,
            revision: true,
            nomineeNumber: true,
            nomineeRef: true,
            relationship: true,
            sharePct: true,
            effectiveFrom: true,
            verifiedAt: true,
          },
        })
      : Promise.resolve([]),
    allKycCustomerIds.length > 0
      ? prisma.nidhiEncryptedEvidence.findMany({
          where: { ...scope, category: 'KYC', subjectRef: { in: allKycCustomerIds } },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            subjectRef: true,
            revision: true,
            mimeType: true,
            sizeBytes: true,
            checksumSha256: true,
            uploadedById: true,
            createdAt: true,
          },
        })
      : Promise.resolve([]),
  ]);

  const kycEvidenceByCustomer = new Map<string, typeof kycEvidenceRows>();
  for (const ev of kycEvidenceRows) {
    const list = kycEvidenceByCustomer.get(ev.subjectRef) ?? [];
    list.push(ev);
    kycEvidenceByCustomer.set(ev.subjectRef, list);
  }

  const shareMap = new Map<string, number>();
  for (const s of shareTotals) shareMap.set(s.memberProfileId, s._sum.shareCount ?? 0);
  for (const t of transfersIn) shareMap.set(t.toMemberId, (shareMap.get(t.toMemberId) ?? 0) + (t._sum.shares ?? 0));
  for (const t of transfersOut) shareMap.set(t.fromMemberId, (shareMap.get(t.fromMemberId) ?? 0) - (t._sum.shares ?? 0));
  const loanMap = new Map(loanCounts.map((l) => [l.customerId, l._count._all]));

  return {
    shareTerms: shareTerms
      ? {
          id: shareTerms.id,
          nominalValue: shareTerms.nominalValue.toFixed(2),
          minimumFdShares: shareTerms.minimumFdShares,
          minimumRdShares: shareTerms.minimumRdShares,
          minimumAge: shareTerms.minimumAge,
        }
      : null,
    policyDecisions,
    nominees: nominees.map((n) => ({
      id: n.id,
      memberProfileId: n.memberProfileId,
      revision: n.revision,
      nomineeNumber: n.nomineeNumber,
      nomineeRef: n.nomineeRef,
      relationship: n.relationship,
      sharePct: n.sharePct.toFixed(2),
      effectiveFrom: n.effectiveFrom.toISOString().slice(0, 10),
      verified: Boolean(n.verifiedAt),
    })),
    members: members.map((m) => {
      const evList = kycEvidenceByCustomer.get(m.customer.id) ?? [];
      return {
        id: m.id,
        memberNumber: m.memberNumber,
        membershipStatus: m.membershipStatus,
        dateOfBirth: m.dateOfBirth.toISOString().slice(0, 10),
        joinedAt: m.joinedAt ? m.joinedAt.toISOString().slice(0, 10) : null,
        customerId: m.customer.id,
        customerCode: m.customer.customerCode,
        name: m.customer.name,
        maskedPhone: maskTail(m.customer.phone, 4),
        kycStatus: m.customer.kycStatus,
        kycEvidenceCount: evList.length,
        kycNeedsEvidenceReview: isLegacyKycMissingEvidence(m.customer.kycStatus, evList.length),
        nomineeCount: m._count.nominees,
        depositCount: m._count.deposits,
        loanCount: loanMap.get(m.customer.id) ?? 0,
        shareCount: shareMap.get(m.id) ?? 0,
      };
    }),
    candidateCustomers: candidateCustomers.map((c) => {
      const evList = kycEvidenceByCustomer.get(c.id) ?? [];
      return {
        id: c.id,
        customerCode: c.customerCode,
        name: c.name,
        kycStatus: c.kycStatus,
        panMasked: c.pan ? maskTail(c.pan, 4) : null,
        aadharMasked: c.aadharNumber ? maskTail(c.aadharNumber, 4) : null,
        dateOfBirth: c.aadhaarDob ?? null,
        address: c.address ?? null,
        kycEvidenceCount: evList.length,
        kycNeedsEvidenceReview: isLegacyKycMissingEvidence(c.kycStatus, evList.length),
        kycEvidenceItems: evList.map((e) => ({
          id: e.id,
          revision: e.revision,
          mimeType: e.mimeType,
          sizeBytes: e.sizeBytes,
          checksumSha256: e.checksumSha256,
          createdAt: e.createdAt.toISOString(),
        })),
      };
    }),
  };
}

export async function submitCandidateForKycReview(
  actor: CustomerScopeActor,
  customerId: string,
) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const [customer, evidence] = await Promise.all([
    prisma.customer.findFirst({
      where: { id: customerId, ...scope, deletedAt: null },
      select: { id: true, customerCode: true, name: true, pan: true, aadharNumber: true, aadhaarDob: true },
    }),
    prisma.nidhiEncryptedEvidence.findMany({
      where: { ...scope, category: 'KYC', subjectRef: customerId },
      select: { id: true, checksumSha256: true },
    }),
  ]);
  if (!customer) throw new Error('NIDHI_CUSTOMER_NOT_FOUND');
  if (evidence.length === 0) throw new Error('NIDHI_KYC_EVIDENCE_REQUIRED');

  const existing = await prisma.nidhiWorkflowRequest.findFirst({
    where: { ...scope, subjectRef: customer.id, operationKind: 'admitMember', stage: { notIn: ['CANCELLED', 'EXPIRED'] } },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, revision: true },
  });

  const payloadHash = evidence[0].checksumSha256;
  return prisma.$transaction(async (tx) => {
    const req = existing
      ? await tx.nidhiWorkflowRequest.update({
          where: { id: existing.id },
          data: {
            stage: 'SUBMITTED',
            revision: existing.revision + 1,
            evidenceArtifactIds: evidence.map((e) => e.id),
            submittedAt: new Date(),
            returnReason: null,
          },
          select: { id: true, stage: true, revision: true },
        })
      : await tx.nidhiWorkflowRequest.create({
          data: {
            ...scope,
            operationKind: 'admitMember',
            businessRef: customer.customerCode,
            subjectRef: customer.id,
            subjectLabel: `KYC & Onboarding Review · ${customer.name}`.slice(0, 191),
            memberName: customer.name.slice(0, 191),
            stage: 'SUBMITTED',
            executionStatus: 'NOT_STARTED',
            revision: 1,
            payloadHash,
            payloadJson: { kind: 'admitMember', memberId: customer.id },
            checksJson: [],
            evidenceArtifactIds: evidence.map((e) => e.id),
            makerId: actor.userId,
            remediationPath: '/nidhi/app/members',
            correlationId: `kyc-${customer.id}-${Date.now()}`,
            submittedAt: new Date(),
          },
          select: { id: true, stage: true, revision: true },
        });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_kyc_submitted_for_review',
        entityType: 'customer',
        entityId: customer.id,
        newValue: JSON.stringify({ workflowRequestId: req.id, revision: req.revision, evidenceCount: evidence.length }),
      },
    });
    return req;
  });
}

export async function getNidhiCustomerMemberDetail(actor: CustomerScopeActor, memberId: string) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const member = await prisma.nidhiMemberProfile.findFirst({
    where: { ...scope, id: memberId, customer: { ...scope, deletedAt: null } },
    select: {
      id: true,
      memberNumber: true,
      membershipStatus: true,
      dateOfBirth: true,
      joinedAt: true,
      customer: {
        select: { id: true, customerCode: true, name: true, phone: true, kycStatus: true },
      },
    },
  });
  if (!member) throw new Error('NIDHI_MEMBER_NOT_FOUND');

  const [
    nominees,
    proofs,
    allotments,
    shareCertificates,
    shareTransactions,
    shareTxSum,
    trInRows,
    trOutRows,
    dividendDeclarations,
    dividendObligations,
    deposits,
    loans,
  ] = await Promise.all([
    prisma.nidhiMemberNominee.findMany({
      where: { ...scope, memberProfileId: member.id },
      orderBy: [{ effectiveFrom: 'desc' }, { nomineeNumber: 'asc' }],
    }),
    prisma.nidhiNomineeProof.findMany({
      where: { ...scope, memberProfileId: member.id },
      select: { revision: true, checksumSha256: true },
    }),
    prisma.nidhiShareAllotment.findMany({
      where: { ...scope, memberProfileId: member.id },
      orderBy: { allotmentDate: 'desc' },
    }),
    prisma.nidhiShareCertificate.findMany({
      where: { ...scope, memberProfileId: member.id, status: 'ACTIVE' },
      select: { allotmentId: true, serialNumber: true },
    }),
    prisma.nidhiShareTransaction.findMany({
      where: { ...scope, memberProfileId: member.id, event: { ...scope, reversal: { is: null } } },
      select: {
        id: true,
        eventId: true,
        txnType: true,
        shareCount: true,
        amount: true,
        event: { select: { businessDate: true, sourceRef: true } },
      },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.nidhiShareTransaction.aggregate({
      where: { ...scope, memberProfileId: member.id, event: { ...scope, reversal: { is: null } } },
      _sum: { shareCount: true },
    }),
    prisma.nidhiShareTransfer.findMany({
      where: { ...scope, toMemberId: member.id, status: 'EXECUTED' },
      select: { id: true, fromMemberId: true, shares: true, reason: true, requestKey: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.nidhiShareTransfer.findMany({
      where: { ...scope, fromMemberId: member.id, status: 'EXECUTED' },
      select: { id: true, toMemberId: true, shares: true, reason: true, requestKey: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.nidhiDividendDeclaration.findMany({
      where: { ...scope, status: 'DECLARED' },
      orderBy: { recordDate: 'asc' },
      select: {
        id: true,
        fyCode: true,
        resolutionRef: true,
        recordDate: true,
        dividendRatePct: true,
        faceValue: true,
        entitlements: true,
      },
    }),
    prisma.nidhiPayoutObligation.findMany({
      where: { ...scope, memberProfileId: member.id, sourceType: 'DIVIDEND' },
      select: { sourceId: true, taxAmount: true, netAmount: true, status: true },
    }),
    prisma.nidhiDepositAccount.findMany({
      where: { ...scope, memberProfileId: member.id },
      orderBy: { openedOn: 'desc' },
      select: { id: true, accountNumber: true, kind: true, status: true, contractedAmount: true },
    }),
    prisma.loan.findMany({
      where: { ...scope, customerId: member.customer.id, deletedAt: null },
      orderBy: { startDate: 'desc' },
      select: { id: true, loanCode: true, status: true, principal: true, outstandingPrincipal: true },
    }),
  ]);
  const proofDigests = new Map(proofs.map(({ revision, checksumSha256 }) => [revision, checksumSha256]));
  const certSerialByAllotment = new Map(shareCertificates.map((c) => [c.allotmentId, c.serialNumber]));

  const counterpartyIds = Array.from(new Set([
    ...trInRows.map((r) => r.fromMemberId),
    ...trOutRows.map((r) => r.toMemberId),
  ]));
  const counterparties = counterpartyIds.length > 0
    ? await prisma.nidhiMemberProfile.findMany({
        where: { ...scope, id: { in: counterpartyIds } },
        select: { id: true, memberNumber: true, customer: { select: { name: true } } },
      })
    : [];
  const cpById = new Map(counterparties.map((c) => [c.id, c]));

  const trInSum = trInRows.reduce((s, r) => s + r.shares, 0);
  const trOutSum = trOutRows.reduce((s, r) => s + r.shares, 0);

  const obligationByRef = new Map(dividendObligations.map((o) => [o.sourceId, o]));
  const memberDividends = dividendDeclarations.flatMap((decl) => {
    const ents = Array.isArray(decl.entitlements)
      ? (decl.entitlements as Array<{ memberProfileId?: string; shares?: number; grossAmount?: string }>)
      : [];
    const hit = ents.find((e) => e?.memberProfileId === member.id);
    if (!hit || !hit.grossAmount) return [];
    const refHash = createHash('sha256').update(JSON.stringify([decl.id, member.id])).digest('hex');
    const ob = obligationByRef.get(refHash);
    return [{
      id: decl.id,
      fyCode: decl.fyCode,
      resolutionRef: decl.resolutionRef,
      recordDate: decl.recordDate.toISOString().slice(0, 10),
      dividendRatePct: decl.dividendRatePct.toFixed(6),
      faceValue: decl.faceValue.toFixed(2),
      shares: Number(hit.shares ?? 0),
      grossAmount: String(hit.grossAmount),
      taxAmount: ob ? ob.taxAmount.toFixed(2) : null,
      netAmount: ob ? ob.netAmount.toFixed(2) : null,
      payoutStatus: ob ? ob.status : 'DECLARED',
    }];
  });

  const shareholdingLedger = buildMemberShareholdingLedger({
    allotments: allotments.map((a) => ({
      id: a.id,
      certificateNo: a.certificateNo,
      serialNumber: certSerialByAllotment.get(a.id) ?? null,
      distinctiveFrom: a.distinctiveFrom,
      distinctiveTo: a.distinctiveTo,
      shareCount: a.shareCount,
      nominalValue: a.nominalValue.toFixed(2),
      paidAmount: a.paidAmount.toFixed(2),
      allotmentDate: a.allotmentDate.toISOString().slice(0, 10),
      eventId: a.eventId,
    })),
    transfers: [
      ...trInRows.map((r) => {
        const cp = cpById.get(r.fromMemberId);
        return {
          id: r.id,
          direction: 'IN' as const,
          date: r.createdAt.toISOString().slice(0, 10),
          shares: r.shares,
          reason: r.reason,
          requestKey: r.requestKey,
          counterpartyName: cp?.customer.name ?? null,
          counterpartyMemberNo: cp?.memberNumber ?? null,
        };
      }),
      ...trOutRows.map((r) => {
        const cp = cpById.get(r.toMemberId);
        return {
          id: r.id,
          direction: 'OUT' as const,
          date: r.createdAt.toISOString().slice(0, 10),
          shares: r.shares,
          reason: r.reason,
          requestKey: r.requestKey,
          counterpartyName: cp?.customer.name ?? null,
          counterpartyMemberNo: cp?.memberNumber ?? null,
        };
      }),
    ],
    extraTransactions: shareTransactions.map((t) => ({
      id: t.id,
      eventId: t.eventId,
      txnType: t.txnType,
      shareCount: t.shareCount,
      amount: t.amount.toFixed(2),
      businessDate: t.event.businessDate.toISOString().slice(0, 10),
      sourceRef: t.event.sourceRef,
    })),
    dividends: memberDividends,
  });

  const depositIds = deposits.map((d) => d.id);
  const contributionSums = depositIds.length > 0
    ? await prisma.nidhiDepositContribution.groupBy({
        by: ['accountId'],
        where: { ...scope, accountId: { in: depositIds }, event: { ...scope, reversal: { is: null } } },
        _sum: { amount: true },
      })
    : [];
  const principalByDeposit = new Map(contributionSums.map((c) => [c.accountId, Number(c._sum.amount ?? 0).toFixed(2)]));
  const accrualByDeposit = new Map<string, string>();
  if (depositIds.length > 0) {
    await prisma.$transaction(async (tx) => {
      for (const dep of deposits) {
        const cutoffs = await effectiveAccrualsByCutoff(tx, scope, dep.id);
        const totalAccrued = cutoffs.reduce((acc, c) => acc + Number(c.effectiveAmount.toFixed(2)), 0);
        accrualByDeposit.set(dep.id, totalAccrued.toFixed(2));
      }
    });
  }

  await prisma.auditLog.create({
    data: {
      tenantId: actor.tenantId,
      userId: actor.userId,
      action: 'nidhi_sensitive_member_viewed',
      entityType: 'nidhi_member_profile',
      entityId: member.id,
      newValue: JSON.stringify({ branchId: actor.branchId, memberNumber: member.memberNumber }),
    },
  });

  const netShareCount = (shareTxSum._sum.shareCount ?? 0) + trInSum - trOutSum;

  return {
    id: member.id,
    memberNumber: member.memberNumber,
    membershipStatus: member.membershipStatus,
    dateOfBirth: member.dateOfBirth.toISOString().slice(0, 10),
    joinedAt: member.joinedAt ? member.joinedAt.toISOString().slice(0, 10) : null,
    customerCode: member.customer.customerCode,
    name: member.customer.name,
    maskedPhone: maskTail(member.customer.phone, 4),
    kycStatus: member.customer.kycStatus,
    netShareCount,
    totalShareValue: shareholdingLedger.summary.currentShareValue,
    totalDividendNet: shareholdingLedger.summary.totalDividendNet,
    shareholdingLedger,
    nominees: nominees.map((n) => ({
      id: n.id,
      revision: n.revision,
      nomineeNumber: n.nomineeNumber,
      nomineeRef: n.nomineeRef,
      relationship: n.relationship,
      sharePct: n.sharePct.toFixed(2),
      effectiveFrom: n.effectiveFrom.toISOString().slice(0, 10),
      verified: Boolean(n.verifiedAt),
      hasProof: proofDigests.get(n.revision) === n.evidenceHash,
    })),
    allotments: allotments.map((a) => ({
      id: a.id,
      certificateNo: a.certificateNo,
      serialNumber: certSerialByAllotment.get(a.id) ?? null,
      distinctiveFrom: a.distinctiveFrom,
      distinctiveTo: a.distinctiveTo,
      nominalValue: a.nominalValue.toFixed(2),
      shareCount: a.shareCount,
      paidAmount: a.paidAmount.toFixed(2),
      allotmentDate: a.allotmentDate.toISOString().slice(0, 10),
    })),
    deposits: deposits.map((d) => ({
      id: d.id,
      accountNumber: d.accountNumber,
      kind: d.kind,
      status: d.status,
      contractedAmount: d.contractedAmount.toFixed(2),
      postedPrincipal: principalByDeposit.get(d.id) ?? '0.00',
      accruedInterest: accrualByDeposit.get(d.id) ?? '0.00',
    })),
    loans: loans.map((l) => ({
      id: l.id,
      loanCode: l.loanCode,
      status: l.status,
      principal: l.principal.toFixed(2),
      outstandingPrincipal: (l.outstandingPrincipal ?? l.principal).toFixed(2),
    })),
  };
}

export async function createNidhiCandidateCustomer(
  actor: CustomerScopeActor,
  input: {
    name: string;
    phone: string;
    pan?: string;
    aadharLast4?: string;
    dateOfBirth: string;
    applicantType: string;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
  },
) {
  if (input.applicantType !== 'individual') {
    throw new Error('NIDHI_ENTITY_MEMBERSHIP_PROHIBITED');
  }
  const customerCode = `CIF-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
  const panClean = input.pan?.trim().toUpperCase() || null;
  if (panClean) {
    validateKycDocumentFormat({ documentType: 'PAN', documentNumber: panClean });
  }
  const aadharClean = input.aadharLast4?.trim() ? `XXXX-XXXX-${input.aadharLast4.trim().slice(-4)}` : null;

  const fullAddress = [input.address, input.city, input.state, input.pincode]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join(', ') || null;

  return prisma.$transaction(async (tx) => {
    const created = await tx.customer.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        customerCode,
        name: input.name.trim(),
        phone: input.phone.trim(),
        pan: panClean,
        aadharNumber: aadharClean,
        aadhaarDob: input.dateOfBirth,
        address: fullAddress,
        kycStatus: 'pending',
        status: 'active',
      },
      select: { id: true, customerCode: true, name: true, kycStatus: true },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_candidate_customer_created',
        entityType: 'customer',
        entityId: created.id,
        newValue: JSON.stringify({ branchId: actor.branchId, customerCode, applicantType: 'individual' }),
      },
    });
    return created;
  });
}

export async function screenMemberDuplicates(actor: CustomerScopeActor, customerId: string) {
  const applicant = await prisma.customer.findFirst({
    where: { id: customerId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId, deletedAt: null },
    select: { id: true, customerCode: true, name: true, phone: true, pan: true, aadharNumber: true, aadhaarDob: true },
  });
  if (!applicant) throw new Error('NIDHI_CUSTOMER_NOT_FOUND');

  // Screen company-wide across all branches in the tenant
  const peers = await prisma.customer.findMany({
    where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, deletedAt: null, id: { not: applicant.id } },
    take: 500,
    select: {
      id: true,
      customerCode: true,
      name: true,
      phone: true,
      pan: true,
      aadharNumber: true,
      aadhaarDob: true,
      nidhiMembership: { select: { memberNumber: true } },
    },
  });

  const candidates = findMemberDuplicateCandidates(
    {
      name: applicant.name,
      phone: applicant.phone,
      pan: applicant.pan,
      aadhaarLast4: applicant.aadharNumber?.slice(-4) ?? null,
      dateOfBirth: applicant.aadhaarDob,
      customerCode: applicant.customerCode,
    },
    peers.map((p) => ({
      id: p.id,
      customerCode: p.customerCode,
      name: p.name,
      phone: p.phone,
      pan: p.pan,
      aadhaarLast4: p.aadharNumber?.slice(-4) ?? null,
      memberNumber: p.nidhiMembership?.memberNumber ?? null,
      dateOfBirth: p.aadhaarDob,
    })),
    applicant.id,
  );

  await prisma.auditLog.create({
    data: {
      tenantId: actor.tenantId,
      userId: actor.userId,
      action: 'nidhi_duplicate_screened',
      entityType: 'customer',
      entityId: applicant.id,
      newValue: JSON.stringify({ matchCount: candidates.length }),
    },
  });

  return { customerId: applicant.id, candidates };
}

export async function resolveMemberDuplicate(
  actor: CustomerScopeActor,
  input: { customerId: string; candidateId: string; resolution: 'NOT_DUPLICATE' | 'REJECT_DUPLICATE'; reason: string },
) {
  const customer = await prisma.customer.findFirst({
    where: { id: input.customerId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId, deletedAt: null },
    select: { id: true, status: true },
  });
  if (!customer) throw new Error('NIDHI_CUSTOMER_NOT_FOUND');

  return prisma.$transaction(async (tx) => {
    if (input.resolution === 'REJECT_DUPLICATE') {
      await tx.customer.update({
        where: { id: customer.id },
        data: { status: 'inactive', kycStatus: 'rejected', kycRejectedReason: input.reason.trim() },
      });
    }
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_duplicate_resolved',
        entityType: 'customer',
        entityId: customer.id,
        newValue: JSON.stringify({
          candidateId: input.candidateId,
          resolution: input.resolution,
          reason: input.reason.trim(),
          mergedFinancialRecords: false,
        }),
      },
    });
    return { customerId: customer.id, resolution: input.resolution };
  });
}

export async function reviewMemberKyc(
  actor: CustomerScopeActor,
  input: {
    customerId: string;
    documentType: string;
    documentNumber: string;
    expiryDate?: string;
    status: 'verified' | 'returned' | 'rejected';
    remarks: string;
  },
) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const [customer, kycEvidence] = await Promise.all([
    prisma.customer.findFirst({
      where: { id: input.customerId, ...scope, deletedAt: null },
      select: { id: true, kycStatus: true, pan: true, aadharNumber: true },
    }),
    prisma.nidhiEncryptedEvidence.findMany({
      where: { ...scope, category: 'KYC', subjectRef: input.customerId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, uploadedById: true, checksumSha256: true },
    }),
  ]);
  if (!customer) throw new Error('NIDHI_CUSTOMER_NOT_FOUND');

  if (input.status === 'verified') {
    if (kycEvidence.length === 0) {
      throw new Error('NIDHI_KYC_EVIDENCE_REQUIRED');
    }
    if (kycEvidence.some((e) => e.uploadedById === actor.userId)) {
      throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    }
    const { normalizedType, normalizedNumber } = validateKycDocumentFormat({
      documentType: input.documentType,
      documentNumber: input.documentNumber,
      expiryDate: input.expiryDate,
    });
    if (normalizedType === 'PAN' && customer.pan && customer.pan.toUpperCase() !== normalizedNumber) {
      throw new Error('NIDHI_KYC_DOC_MISMATCH');
    }
    if (
      (normalizedType === 'AADHAAR' || normalizedType === 'AADHAAR_LAST4') &&
      customer.aadharNumber &&
      customer.aadharNumber.slice(-4) !== normalizedNumber.slice(-4)
    ) {
      throw new Error('NIDHI_KYC_DOC_MISMATCH');
    }
  }

  const maskedDoc = maskTail(input.documentNumber, 4);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.customer.update({
      where: { id: customer.id },
      data: input.status === 'verified'
        ? {
            kycStatus: 'verified',
            kycMethod: input.documentType.trim().toUpperCase(),
            kycVerifiedAt: now,
            kycVerifiedById: actor.userId,
            kycRejectedReason: null,
          }
        : {
            kycStatus: input.status,
            kycMethod: input.documentType.trim().toUpperCase(),
            kycVerifiedAt: null,
            kycVerifiedById: null,
            kycRejectedReason: input.remarks.trim(),
          },
    });
  await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: `nidhi_kyc_${input.status}`,
        entityType: 'customer',
        entityId: customer.id,
        oldValue: customer.kycStatus,
        newValue: JSON.stringify({
          documentType: input.documentType.trim().toUpperCase(),
          maskedDoc,
          expiryDate: input.expiryDate ?? null,
          evidenceIds: kycEvidence.map((e) => e.id),
          remarks: input.remarks.trim(),
          reviewerId: actor.userId,
        }),
      },
    });
    const nextStage = input.status === 'verified' ? 'READY_TO_FINALIZE' : input.status === 'returned' ? 'RETURNED' : 'REJECTED';
    await tx.nidhiWorkflowRequest.updateMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        subjectRef: customer.id,
        stage: { in: ['DRAFT', 'SUBMITTED', 'IN_REVIEW'] },
      },
      data: {
        stage: nextStage,
        checkerId: actor.userId,
        returnReason: input.status === 'returned' ? input.remarks.trim() : null,
        reviewNotes: input.remarks.trim(),
        reviewedAt: now,
      },
    });
    return { customerId: customer.id, kycStatus: input.status, maskedDoc };
  });
}

export async function getNidhiCustomerSharesData(actor: CustomerScopeActor) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };

  const now = new Date();
  const businessDate = await createSandboxBusinessClock().getCurrentBusinessDate(actor, prisma);
  const reviewerRole = await resolveNidhiAuthorityRoleInTx(prisma, actor);
  const [effectiveCapital, dividendFact, corporateActions, corporateMeetings, filingObligations, jointHolders] = await Promise.all([
    getEffectiveAuthorizedSharesInTx(prisma, actor, businessDate),
    reviewerRole ? readVerifiedDividendFiscalFact(prisma, scope, businessDate) : null,
    prisma.nidhiCorporateAction.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: { id: true, kind: true, status: true, revision: true, recordDate: true, effectiveDate: true, requestDigest: true, createdAt: true },
    }),
    prisma.nidhiCorporateMeeting.findMany({
      where: scope,
      orderBy: { meetingDate: 'desc' },
      take: 25,
      select: { id: true, meetingType: true, title: true, meetingDate: true, quorumRequired: true, attendeesPresent: true, status: true, certifiedAt: true },
    }),
    prisma.nidhiFilingObligation.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: { id: true, sourceType: true, sourceId: true, formCandidate: true, dueDate: true, status: true, acknowledgementRef: true, verifiedAt: true },
    }),
    prisma.nidhiShareJointHolder.findMany({
      where: { ...scope, endedAt: null },
      orderBy: [{ folioMemberProfileId: 'asc' }, { holderOrder: 'asc' }],
      take: 50,
      select: { id: true, folioMemberProfileId: true, jointMemberProfileId: true, holderOrder: true, effectiveFrom: true },
    }),
  ]);
  const companyScope = { tenantId: scope.tenantId, appType: scope.appType };
  const [companyIssuedCapital, companyCommittedCapital] = await Promise.all([
    prisma.nidhiShareAllotment.aggregate({ where: { ...companyScope, event: { reversal: { is: null } } }, _sum: { shareCount: true, paidAmount: true } }),
    prisma.nidhiShareApplication.aggregate({ where: { ...companyScope, allotment: { is: null }, subscriptionEvent: { is: { reversal: null } } }, _sum: { shareCount: true, totalAmount: true } }),
  ]);
  const companyIssued = companyIssuedCapital._sum.shareCount ?? 0;
  const companyCommitted = companyCommittedCapital._sum.shareCount ?? 0;
  const [
    approvedMembers,
    shareTerms,
    pendingShareTerms,
    activePolicyVersion,
    applications,
    certificates,
    transfers,
    dividends,
    exits,
    policyDecisions,
    bankLines,
    capitalApprovals,
    issuedShareSum,
    memberShareSums,
    shareWorkflows,
    bankAccounts,
    stagedLinesRaw,
    onboardingLinks,
    nomineeCounts,
    tenantMeta,
    companyProfileSetting,
  ] = await Promise.all([
    prisma.nidhiMemberProfile.findMany({
      where: {
        ...scope,
        customer: { ...scope, status: 'active', deletedAt: null },
        OR: [
          { membershipStatus: 'approved' },
          {
            onboardingCases: {
              some: {
                stage: {
                  in: ['SHARE_SUBSCRIPTION_PENDING', 'SHARE_PAYMENT_PENDING', 'SHARE_ALLOTMENT_PENDING', 'ACTIVATION_PENDING'],
                },
              },
            },
          },
        ],
      },
      orderBy: { memberNumber: 'asc' },
      take: 100,
      select: {
        id: true,
        memberNumber: true,
        membershipStatus: true,
        customer: { select: { name: true, customerCode: true } },
      },
    }),
    prisma.nidhiShareTerms.findFirst({
      where: { ...scope, approvedAt: { not: null }, checkerId: { not: null } },
      orderBy: [{ revisionNumber: 'desc' }, { approvedAt: 'desc' }],
      select: {
        id: true,
        revisionNumber: true,
        nominalValue: true,
        minimumAdmissionShares: true,
        minimumFdShares: true,
        minimumRdShares: true,
        minimumSavingsShares: true,
        minimumAge: true,
        sharePaymentCondition: true,
        effectiveFrom: true,
        changeSummary: true,
        isSyntheticTraining: true,
        approvedAt: true,
        policyVersionId: true,
      },
    }),
    prisma.nidhiShareTerms.findMany({
      where: { ...scope },
      orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }],
      take: 30,
      include: {
        events: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 5 },
      },
    }),
    prisma.nidhiPolicyVersion.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        approval: { is: { approvedAt: { lte: now } } },
        appliesFrom: { lte: now },
        appliesUntil: { gt: now },
      },
      orderBy: { appliesFrom: 'desc' },
      select: { id: true, versionCode: true },
    }),
    prisma.nidhiShareApplication.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        shareClass: true,
        shareCount: true,
        nominalValue: true,
        totalAmount: true,
        subscriptionEventId: true,
        createdAt: true,
        memberProfile: { select: { id: true, memberNumber: true, customer: { select: { name: true } } } },
        allotment: { select: { id: true, certificateNo: true, distinctiveFrom: true, distinctiveTo: true, allotmentDate: true } },
      },
    }),
    prisma.nidhiShareCertificate.findMany({
      where: scope,
      orderBy: { issuedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        allotmentId: true,
        serialNumber: true,
        distinctiveFrom: true,
        distinctiveTo: true,
        shareCount: true,
        templateVersion: true,
        artifactHash: true,
        status: true,
        issuedAt: true,
        issuedBy: true,
        deliveryDueDate: true,
        deliveredAt: true,
        dispatchEvidenceHash: true,
      },
    }),
    prisma.nidhiShareTransfer.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        requestKey: true,
        shares: true,
        status: true,
        reason: true,
        createdAt: true,
      },
    }),
    prisma.nidhiDividendDeclaration.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        fyCode: true,
        resolutionRef: true,
        eligibleShares: true,
        dividendRatePct: true,
        totalGross: true,
        status: true,
        recordDate: true,
      },
    }),
    prisma.nidhiMemberExit.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        requestKey: true,
        exitType: true,
        status: true,
        blockerReason: true,
        createdAt: true,
      },
    }),
    listCustomerPolicyDecisions(actor, ['approveShareTerms', 'allotShares', 'transferShares', 'payDividend', 'correctFinancialEvent']),
    listAvailableBankStatementLines(actor),
    prisma.accountingApproval.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        entityType: 'nidhi_authorized_capital',
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { id: true, status: true, amount: true, reviewNote: true, createdAt: true, reviewedAt: true },
    }),
    prisma.nidhiShareAllotment.aggregate({
      where: {
        ...scope,
        event: { reversal: { is: null } },
      },
      _sum: { shareCount: true, paidAmount: true },
    }),
    prisma.nidhiShareTransaction.groupBy({
      by: ['memberProfileId'],
      where: { ...scope, event: { reversal: { is: null } } },
      _sum: { shareCount: true },
    }),
    prisma.nidhiWorkflowRequest.findMany({
      where: { ...scope, operationKind: { in: ['shareSubscription', 'shareAllotment'] }, stage: { notIn: ['CANCELLED', 'EXPIRED'] } },
      orderBy: [{ revision: 'desc' }, { updatedAt: 'desc' }],
      select: {
        id: true,
        operationKind: true,
        subjectRef: true,
        stage: true,
        revision: true,
        policyDecisionId: true,
        checksJson: true,
        payloadJson: true,
        expiresAt: true,
        updatedAt: true,
      },
    }),
    prisma.bankAccount.findMany({
      where: { ...scope, isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, bankName: true, accountNo: true },
    }),
    prisma.bankStatementLine.findMany({
      where: {
        status: 'staged',
        credit: { gt: 0 },
        matchedJournalLineId: null,
        statement: {
          bankAccount: { ...scope, isActive: true },
          status: 'staged',
        },
      },
      orderBy: [{ postingDate: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        reference: true,
        credit: true,
        postingDate: true,
        statement: { select: { id: true, fileHash: true, bankAccount: { select: { name: true } } } },
      },
    }),
    prisma.nidhiOnboardingCase.findMany({
      where: { ...scope, admissionShareAppId: { not: null } },
      select: { id: true, admissionShareAppId: true },
    }),
    prisma.nidhiMemberNominee.groupBy({
      by: ['memberProfileId'],
      where: { ...scope, verifiedAt: { not: null }, status: { notIn: ['SUPERSEDED', 'RETURNED', 'REJECTED'] }, scopeType: 'MEMBER' },
      _count: { id: true },
    }),
    prisma.tenant.findFirst({
      where: { id: actor.tenantId },
      select: { name: true },
    }),
    prisma.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key: 'nidhi_company_profile' } },
      select: { value: true },
    }),
  ]);
  const companyProfile = (() => {
    try {
      return companyProfileSetting?.value ? (JSON.parse(companyProfileSetting.value) as { legalName?: string; cin?: string; registeredOffice?: string }) : {};
    } catch {
      return {};
    }
  })();
  const companyName = companyProfile.legalName?.trim() || tenantMeta?.name || 'NidhiCore Finance';
  const companyCin = companyProfile.cin?.trim() || null;
  const companyAddress = companyProfile.registeredOffice?.trim() || null;

  const pendingCaps = capitalApprovals
    .filter((row) => row.status === 'pending')
    .flatMap((row) => {
      try {
        const note = authorizedCapitalCeilingSchema.parse(JSON.parse(row.reviewNote ?? '{}'));
        return [{ id: row.id, authorizedShares: note.authorizedShares, nominalValue: note.nominalValue,
          effectiveFrom: note.effectiveFrom, reason: note.reason }];
      } catch { return []; }
    });

  const [activePolicyTerms, shareTermsPolicyMeta] = await Promise.all([
    activePolicyVersion
      ? prisma.nidhiShareTerms.findFirst({
          where: { ...scope, policyVersionId: activePolicyVersion.id },
          select: { id: true },
        })
      : null,
    shareTerms
      ? prisma.nidhiPolicyVersion.findFirst({
          where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, id: shareTerms.policyVersionId },
          select: { versionCode: true },
        })
      : null,
  ]);

  const activeApprovedId = shareTerms?.id ?? null;
  const shareTermsHistory = pendingShareTerms.map((t) => {
    const latestEvt = t.events[0];
    const derivedStatus = t.approvedAt
      ? (t.id === activeApprovedId ? 'approved' : 'superseded')
      : latestEvt?.action === 'RETURNED'
        ? 'returned'
        : 'pending_approval';
    return {
      id: t.id,
      policyVersionId: t.policyVersionId,
      revisionNumber: t.revisionNumber,
      status: derivedStatus as 'approved' | 'superseded' | 'returned' | 'pending_approval',
      nominalValue: t.nominalValue.toFixed(2),
      minimumAdmissionShares: t.minimumAdmissionShares,
      minimumFdShares: t.minimumFdShares,
      minimumRdShares: t.minimumRdShares,
      minimumSavingsShares: t.minimumSavingsShares,
      minimumAge: t.minimumAge,
      sharePaymentCondition: t.sharePaymentCondition,
      effectiveFrom: t.effectiveFrom?.toISOString().slice(0, 10) ?? null,
      changeSummary: t.changeSummary ?? null,
      supersedesId: t.supersedesId ?? null,
      isSyntheticTraining: t.isSyntheticTraining,
      approvedAt: t.approvedAt?.toISOString().slice(0, 10) ?? null,
      returnReason: latestEvt?.action === 'RETURNED' ? (latestEvt.remarks ?? null) : null,
      returnedAt: latestEvt?.action === 'RETURNED' ? latestEvt.createdAt.toISOString().slice(0, 10) : null,
      createdAt: t.createdAt.toISOString().slice(0, 10),
    };
  });
  const activePendingShareTerms = shareTermsHistory.filter((t) => t.status === 'pending_approval');

  const statutoryComparison = shareTerms
    ? validateCompanyPolicyAgainstStatutoryBounds({
        shareNominalValue: shareTerms.nominalValue.toFixed(2),
        minimumMemberAge: shareTerms.minimumAge,
        minimumAdmissionShares: shareTerms.minimumAdmissionShares,
        minimumFdShares: shareTerms.minimumFdShares,
        minimumRdShares: shareTerms.minimumRdShares,
        minimumSavingsShares: shareTerms.minimumSavingsShares,
      })
    : null;

  const netSharesByMember = new Map(memberShareSums.map((s) => [s.memberProfileId, s._sum.shareCount ?? 0]));
  const nomineesByMember = new Map(nomineeCounts.map((n) => [n.memberProfileId, n._count.id]));
  const certByAllotmentId = new Map(certificates.filter((c) => c.status === 'ACTIVE').map((c) => [c.allotmentId, { id: c.id, serialNumber: c.serialNumber }]));
  const caseByShareAppId = new Map(onboardingLinks.filter((c) => c.admissionShareAppId).map((c) => [c.admissionShareAppId!, c.id]));

  const subWorkflows = shareWorkflows.filter((w) => w.operationKind === 'shareSubscription');
  const allotWorkflows = shareWorkflows.filter((w) => w.operationKind === 'shareAllotment');
  const creditBankLines = bankLines.filter((l) => l.direction === 'CREDIT');
  const enrichedApps = applications.map((a) => {
    const fundingRef = shareSubscriptionReference(a.id);
    const totalAmtStr = a.totalAmount.toFixed(2);
    const subSelection = selectBestShareWorkflow(subWorkflows, a.id);
    const allotSelection = selectBestShareWorkflow(allotWorkflows, a.id);
    const subWf = subSelection.best;
    const allotWf = allotSelection.best;
    const matchedLine = creditBankLines.find((l) => l.reference.toLowerCase() === fundingRef.toLowerCase() && l.amount === totalAmtStr) ?? null;
    const mismatchLines = creditBankLines.filter((l) => l.reference.toLowerCase() === fundingRef.toLowerCase() && l.amount !== totalAmtStr);
    const stagedLine = stagedLinesRaw.find((l) => (l.reference ?? '').toLowerCase() === fundingRef.toLowerCase() && l.credit.toFixed(2) === totalAmtStr) ?? null;
    const cert = a.allotment ? (certByAllotmentId.get(a.allotment.id) ?? null) : null;
    const lifecycle = buildShareTransactionLifecycle({
      funded: Boolean(a.subscriptionEventId),
      allotted: Boolean(a.allotment),
      certificateIssued: Boolean(cert),
      subscriptionWorkflowStage: subWf?.stage ?? null,
      allotmentWorkflowStage: allotWf?.stage ?? null,
      hasConfirmedBankCredit: Boolean(matchedLine),
      hasStagedBankCredit: Boolean(stagedLine),
    });
    const toWfMeta = (wf: typeof subWf) => {
      if (!wf) return null;
      const checks = Array.isArray(wf.checksJson) ? (wf.checksJson as Array<{ status?: string }>) : [];
      return {
        id: wf.id,
        stage: wf.stage,
        revision: wf.revision,
        decisionId: wf.policyDecisionId,
        passedChecks: checks.filter((c) => c.status === 'PASSED').length,
        blockedChecks: checks.filter((c) => c.status === 'FAILED').length,
      };
    };
    return {
      id: a.id,
      fundingReference: fundingRef,
      memberProfileId: a.memberProfile.id,
      memberNumber: a.memberProfile.memberNumber,
      memberName: a.memberProfile.customer.name,
      shareClass: a.shareClass,
      shareCount: a.shareCount,
      nominalValue: a.nominalValue.toFixed(2),
      totalAmount: totalAmtStr,
      funded: Boolean(a.subscriptionEventId),
      allotment: a.allotment
        ? {
            id: a.allotment.id,
            certificateNo: a.allotment.certificateNo,
            range: `${a.allotment.distinctiveFrom}-${a.allotment.distinctiveTo}`,
            date: a.allotment.allotmentDate.toISOString().slice(0, 10),
          }
        : null,
      certificate: cert,
      onboardingCaseId: caseByShareAppId.get(a.id) ?? null,
      subscriptionWorkflow: toWfMeta(subWf),
      allotmentWorkflow: toWfMeta(allotWf),
      matchedBankLine: matchedLine ? { id: matchedLine.id, bankLabel: matchedLine.bankLabel, amount: matchedLine.amount, postingDate: matchedLine.postingDate } : null,
      amountMismatchLines: mismatchLines.map((m) => ({ id: m.id, amount: m.amount, reference: m.reference })),
      stagedPayment: stagedLine ? {
        lineId: stagedLine.id,
        statementId: stagedLine.statement.id,
        fileHash: stagedLine.statement.fileHash,
        bankName: stagedLine.statement.bankAccount.name,
        amount: stagedLine.credit.toFixed(2),
        postingDate: stagedLine.postingDate.toISOString().slice(0, 10),
      } : null,
      lifecycle,
      createdAt: a.createdAt.toISOString().slice(0, 10),
    };
  });

  const allottedApps = enrichedApps.filter((a) => a.allotment);
  const pendingSubApps = enrichedApps.filter((a) => !a.funded);
  const paymentsReceivedApps = enrichedApps.filter((a) => a.funded && !a.allotment);
  const historicalFundedApps = enrichedApps.filter((a) => a.funded);
  const pendingAllotApps = enrichedApps.filter((a) => a.funded && !a.allotment && Boolean(a.allotmentWorkflow));

  const sumApps = (rows: typeof enrichedApps) =>
    rows.reduce((sum, r) => sum + Number(r.totalAmount || 0), 0).toFixed(2);
  const reconciledPaidUpCapital = issuedShareSum._sum.paidAmount?.toFixed(2) ?? sumApps(allottedApps);
  const activeCertificatesCount = certificates.filter((c) => c.status === 'ACTIVE').length;

  return {
    shareTerms: shareTerms
      ? {
          id: shareTerms.id,
          revisionNumber: shareTerms.revisionNumber,
          nominalValue: shareTerms.nominalValue.toFixed(2),
          minimumAdmissionShares: shareTerms.minimumAdmissionShares,
          minimumFdShares: shareTerms.minimumFdShares,
          minimumRdShares: shareTerms.minimumRdShares,
          minimumSavingsShares: shareTerms.minimumSavingsShares,
          minimumAge: shareTerms.minimumAge,
          sharePaymentCondition: shareTerms.sharePaymentCondition,
          effectiveFrom: shareTerms.effectiveFrom?.toISOString().slice(0, 10) ?? null,
          changeSummary: shareTerms.changeSummary ?? null,
          isSyntheticTraining: shareTerms.isSyntheticTraining,
          approvedAt: shareTerms.approvedAt?.toISOString().slice(0, 10) ?? null,
          policyVersionCode: shareTermsPolicyMeta?.versionCode ?? null,
        }
      : null,
    activePolicyHasShareTerms: Boolean(activePolicyTerms),
    hasPendingShareTerms: activePendingShareTerms.length > 0,
    pendingShareTerms: activePendingShareTerms,
    shareTermsHistory,
    statutoryComparison: statutoryComparison?.valid ? statutoryComparison.labels : [],
    statutoryBaseline: {
      minNominalValue: '10.00',
      minAge: 18,
      minAdmissionShares: 0,
      minFdShares: 10,
      minRdShares: 1,
      minSavingsShares: 1,
    },
    activePolicyVersionId: activePolicyVersion?.id ?? null,
    activePolicyVersionCode: activePolicyVersion?.versionCode ?? null,
    policyDecisions,
    bankLines,
    bankAccounts,
    metricsSummary: {
      allottedShares: issuedShareSum._sum.shareCount ?? 0,
      paidUpCapital: reconciledPaidUpCapital,
      pendingSubscriptionsCount: pendingSubApps.length,
      pendingSubscriptionsAmount: sumApps(pendingSubApps),
      paymentsReceivedCount: paymentsReceivedApps.length,
      paymentsReceivedAmount: sumApps(paymentsReceivedApps),
      historicalReceiptsCount: historicalFundedApps.length,
      historicalReceiptsAmount: sumApps(historicalFundedApps),
      pendingAllotmentsCount: pendingAllotApps.length,
      pendingAllotmentsAmount: sumApps(pendingAllotApps),
      activeCertificatesCount,
      reconciledWithRegister: (issuedShareSum._sum.shareCount ?? 0) === allottedApps.reduce((s, r) => s + r.shareCount, 0),
    },
    approvedMembers: approvedMembers.map((m) => {
      const existingShares = netSharesByMember.get(m.id) ?? 0;
      const minAdm = shareTerms?.minimumAdmissionShares ?? 0;
      const minSav = shareTerms?.minimumSavingsShares ?? 1;
      const minFd = shareTerms?.minimumFdShares ?? 10;
      const minRd = shareTerms?.minimumRdShares ?? 1;
      return {
        id: m.id,
        memberNumber: m.memberNumber,
        name: m.customer.name,
        customerCode: m.customer.customerCode,
        membershipStatus: m.membershipStatus,
        existingShares,
        verifiedNominees: nomineesByMember.get(m.id) ?? 0,
        admissionDeficit: Math.max(0, minAdm - existingShares),
        savingsDeficit: Math.max(0, minSav - existingShares),
        fdDeficit: Math.max(0, minFd - existingShares),
        rdDeficit: Math.max(0, minRd - existingShares),
      };
    }),
    applications: enrichedApps,
    certificates: certificates.map((c) => {
      const appForAllotment = enrichedApps.find((a) => a.allotment?.id === c.allotmentId);
      return {
        id: c.id,
        allotmentId: c.allotmentId,
        memberProfileId: appForAllotment?.memberProfileId ?? null,
        memberNumber: appForAllotment?.memberNumber ?? null,
        memberName: appForAllotment?.memberName ?? null,
        serialNumber: c.serialNumber,
        range: `${c.distinctiveFrom}-${c.distinctiveTo}`,
        shareCount: c.shareCount,
        templateVersion: c.templateVersion,
        verificationRef: `SCV-${c.serialNumber}-${c.artifactHash.slice(0, 8).toUpperCase()}`,
        companyName,
        companyCin,
        companyAddress,
        status: c.status,
        issuedAt: c.issuedAt.toISOString().slice(0, 10),
        deliveryDueDate: c.deliveryDueDate ? c.deliveryDueDate.toISOString().slice(0, 10) : null,
        deliveredAt: c.deliveredAt ? c.deliveredAt.toISOString().slice(0, 10) : null,
        deliveryOverdue: Boolean(c.status === 'ACTIVE' && !c.deliveredAt && c.deliveryDueDate && c.deliveryDueDate.toISOString().slice(0, 10) < businessDate),
      };
    }),
    transfers: transfers.map((t) => ({
      id: t.id,
      requestKey: t.requestKey,
      shares: t.shares,
      status: t.status,
      reason: t.reason,
      createdAt: t.createdAt.toISOString().slice(0, 10),
    })),
    dividends: dividends.map((d) => ({
      id: d.id,
      fyCode: d.fyCode,
      resolutionRef: d.resolutionRef,
      eligibleShares: d.eligibleShares,
      dividendRatePct: d.dividendRatePct.toFixed(2),
      totalGross: d.totalGross.toFixed(2),
      status: d.status,
      recordDate: d.recordDate.toISOString().slice(0, 10),
    })),
    dividendFacts: dividendFact && effectiveCapital ? { fyCode: dividendFact.fyCode, profit: dividendFact.profit,
      cap: dividendFact.cap, faceValue: effectiveCapital.nominalValue, businessDate } : null,
    corporateActionCapabilities: [...nidhiCorporateActionCapabilities],
    corporateActions: corporateActions.map((a) => ({
      id: a.id,
      kind: a.kind,
      status: a.status,
      revision: a.revision,
      recordDate: a.recordDate ? a.recordDate.toISOString().slice(0, 10) : null,
      effectiveDate: a.effectiveDate ? a.effectiveDate.toISOString().slice(0, 10) : null,
      createdAt: a.createdAt.toISOString().slice(0, 10),
    })),
    corporateMeetings: corporateMeetings.map((m) => ({
      id: m.id,
      meetingType: m.meetingType,
      title: m.title,
      meetingDate: m.meetingDate.toISOString().slice(0, 10),
      quorumRequired: m.quorumRequired,
      attendeesPresent: m.attendeesPresent,
      status: m.status,
      certifiedAt: m.certifiedAt ? m.certifiedAt.toISOString().slice(0, 10) : null,
    })),
    filingObligations: filingObligations.map((f) => ({
      id: f.id,
      sourceType: f.sourceType,
      sourceId: f.sourceId,
      formCandidate: f.formCandidate,
      dueDate: f.dueDate ? f.dueDate.toISOString().slice(0, 10) : null,
      status: f.status,
      acknowledgementRef: f.acknowledgementRef,
      verifiedAt: f.verifiedAt ? f.verifiedAt.toISOString().slice(0, 10) : null,
    })),
    jointHolders: jointHolders.map((j) => ({
      id: j.id,
      folioMemberProfileId: j.folioMemberProfileId,
      jointMemberProfileId: j.jointMemberProfileId,
      holderOrder: j.holderOrder,
      effectiveFrom: j.effectiveFrom.toISOString().slice(0, 10),
    })),
    exits: exits.map((e) => ({
      id: e.id,
      requestKey: e.requestKey,
      exitType: e.exitType,
      status: e.status,
      blockerReason: e.blockerReason,
      createdAt: e.createdAt.toISOString().slice(0, 10),
    })),
    authorizedCapital: {
      issuedShares: companyIssued,
      fundedUnallottedShares: companyCommitted,
      headroomShares: effectiveCapital ? Math.max(0, effectiveCapital.authorizedShares - companyIssued - companyCommitted) : null,
      current: effectiveCapital
        ? {
            id: effectiveCapital.approvalId,
            authorizedShares: effectiveCapital.authorizedShares,
            nominalValue: effectiveCapital.nominalValue,
            effectiveFrom: effectiveCapital.effectiveFrom,
            reason: effectiveCapital.reason,
          }
        : null,
      pending: pendingCaps,
    },
  };
}
