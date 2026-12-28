import { z } from 'zod';
import prisma from '@/lib/db';
import { listSavingsAccounts } from './deposits/savingsAccount';
import { NIDHI_APP_TYPE } from './edition';
import { prepareEncryptedEvidence, storeEncryptedEvidenceInTx } from './evidenceStorage';
import { activePortalMemberScope } from './memberPortalAuth';
import { listMemberPortalPayments } from './memberPortalPayments';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import type { NidhiPolicyActor } from './policyStore';

const PORTAL_REQ_GROUP = 'nidhi_member_requests';
const PORTAL_GRIEVANCE_GROUP = 'nidhi_member_grievances';
export async function getMemberPortalOverview(
  tenantId: string,
  memberProfileId: string,
  requestedMemberId?: string,
) {
  if (requestedMemberId && requestedMemberId !== memberProfileId) {
    throw new Error('NIDHI_MEMBER_SCOPE_DENIED');
  }

  const member = await prisma.nidhiMemberProfile.findFirst({
    where: { ...activePortalMemberScope(tenantId), id: memberProfileId },
    include: {
      customer: { select: { id: true, name: true, customerCode: true, phone: true } },
    },
  });
  if (!member) throw new Error('NIDHI_MEMBER_NOT_FOUND');

  const scope = { tenantId, appType: NIDHI_APP_TYPE, branchId: member.branchId };
  const [deposits, loans, savings, requests, payments, grievances] = await Promise.all([
    prisma.nidhiDepositAccount.findMany({
      where: { ...scope, memberProfileId: member.id },
      select: { id: true, accountNumber: true, kind: true, status: true, contractedAmount: true, maturityDate: true },
    }),
    prisma.loan.findMany({
      where: { ...scope, customerId: member.customerId, deletedAt: null },
      select: { id: true, loanCode: true, principal: true, outstandingPrincipal: true, status: true },
    }),
    listSavingsAccounts(tenantId, member.branchId),
    prisma.appSetting.findMany({
      where: { tenantId, group: PORTAL_REQ_GROUP, value: { contains: JSON.stringify(member.id) } },
      orderBy: { updatedAt: 'desc' },
    }),
    listMemberPortalPayments(tenantId, member.branchId, member.id),
    prisma.appSetting.findMany({
      where: { tenantId, group: PORTAL_GRIEVANCE_GROUP, value: { contains: JSON.stringify(member.id) } },
      orderBy: { updatedAt: 'desc' },
    }),
  ]);

  return {
    asOf: new Date().toISOString(),
    member: {
      id: member.id,
      memberNumber: member.memberNumber,
      name: member.customer.name,
      customerCode: member.customer.customerCode,
      phone: member.customer.phone,
      membershipStatus: member.membershipStatus,
    },
    deposits: deposits.map((d) => ({
      id: d.id,
      accountNumber: d.accountNumber,
      kind: d.kind,
      status: d.status,
      contractedAmount: d.contractedAmount.toFixed(2),
      maturityDate: d.maturityDate.toISOString().slice(0, 10),
    })),
    loans: loans.map((l) => ({
      id: l.id,
      loanCode: l.loanCode,
      principal: l.principal.toFixed(2),
      outstanding: (l.outstandingPrincipal ?? l.principal).toFixed(2),
      status: l.status,
    })),
    savingsAccounts: savings.filter((s) => s.memberProfileId === member.id),
    serviceRequests: requests
      .map((r) => JSON.parse(r.value) as { requestId: string; memberProfileId: string; kind: string; status: string; createdAt: string })
      .filter((r) => r.memberProfileId === member.id),
    payments,
    grievances: grievances
      .map((g) => JSON.parse(g.value) as { caseId: string; memberProfileId: string; category: string; description: string; status: string })
      .filter((g) => g.memberProfileId === member.id),
  };
}

const serviceRequestSchema = z.object({
  requestId: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/),
  kind: z.enum([
    'CONTACT_UPDATE',
    'NOMINEE_CHANGE',
    'STATEMENT_COPY',
    'CLOSURE_REQUEST',
    'SHARE_CERTIFICATE_COPY',
    'SHARE_TRANSFER_REQUEST',
  ]),
  details: z.string().trim().min(4).max(255),
}).strict();

export async function getMemberPortalShares(
  tenantId: string,
  memberProfileId: string,
  requestedMemberId?: string,
) {
  if (requestedMemberId && requestedMemberId !== memberProfileId) {
    throw new Error('NIDHI_MEMBER_SCOPE_DENIED');
  }
  const member = await prisma.nidhiMemberProfile.findFirst({
    where: { ...activePortalMemberScope(tenantId), id: memberProfileId },
    select: { id: true, branchId: true, memberNumber: true },
  });
  if (!member) throw new Error('NIDHI_MEMBER_NOT_FOUND');

  const scope = { tenantId, appType: NIDHI_APP_TYPE, branchId: member.branchId };
  const entity = { tenantId, appType: NIDHI_APP_TYPE };
  const [txAgg, transfersIn, transfersOut, certificates, obligations, shareTerms] = await Promise.all([
    prisma.nidhiShareTransaction.aggregate({
      where: { ...scope, memberProfileId: member.id, event: { ...scope, reversal: { is: null } } },
      _sum: { shareCount: true },
    }),
    prisma.nidhiShareTransfer.aggregate({
      where: { ...scope, toMemberId: member.id, status: 'EXECUTED' },
      _sum: { shares: true },
    }),
    prisma.nidhiShareTransfer.aggregate({
      where: { ...scope, fromMemberId: member.id, status: 'EXECUTED' },
      _sum: { shares: true },
    }),
    prisma.nidhiShareCertificate.findMany({
      where: { ...scope, memberProfileId: member.id, status: 'ACTIVE' },
      orderBy: { issuedAt: 'desc' },
      select: {
        serialNumber: true,
        distinctiveFrom: true,
        distinctiveTo: true,
        shareCount: true,
        status: true,
        issuedAt: true,
        deliveryDueDate: true,
        deliveredAt: true,
      },
    }),
    prisma.nidhiPayoutObligation.findMany({
      where: { ...entity, memberProfileId: member.id, sourceType: 'DIVIDEND' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        grossAmount: true,
        taxAmount: true,
        netAmount: true,
        status: true,
        periodCutoff: true,
      },
    }),
    prisma.nidhiShareTerms.findFirst({
      where: { ...scope, approvedAt: { not: null } },
      orderBy: { approvedAt: 'desc' },
      select: { nominalValue: true },
    }),
  ]);

  const shareCount = Math.max(
    0,
    (txAgg._sum.shareCount ?? 0) + (transfersIn._sum.shares ?? 0) - (transfersOut._sum.shares ?? 0),
  );
  const nominalValue = shareTerms?.nominalValue ?? null;
  const paidUpNominal = nominalValue ? nominalValue.mul(shareCount).toFixed(2) : null;

  return {
    asOf: new Date().toISOString(),
    memberNumber: member.memberNumber,
    shareCount,
    nominalValue: nominalValue ? nominalValue.toFixed(2) : null,
    paidUpNominal,
    executionAllowed: false as const,
    certificates: certificates.map((c) => ({
      serialNumber: c.serialNumber,
      range: `${c.distinctiveFrom}-${c.distinctiveTo}`,
      shareCount: c.shareCount,
      status: c.status,
      issuedAt: c.issuedAt.toISOString().slice(0, 10),
      deliveryDueDate: c.deliveryDueDate ? c.deliveryDueDate.toISOString().slice(0, 10) : null,
      deliveredAt: c.deliveredAt ? c.deliveredAt.toISOString().slice(0, 10) : null,
    })),
    dividends: obligations.map((o) => ({
      id: o.id,
      periodCutoff: o.periodCutoff.toISOString().slice(0, 10),
      grossAmount: o.grossAmount.toFixed(2),
      taxAmount: o.taxAmount.toFixed(2),
      netAmount: o.netAmount.toFixed(2),
      status: o.status,
    })),
  };
}

export async function submitMemberServiceRequest(
  tenantId: string,
  memberProfileId: string,
  input: z.input<typeof serviceRequestSchema>,
) {
  const parsed = serviceRequestSchema.parse(input);
  const record = {
    ...parsed,
    memberProfileId,
    status: 'PENDING_STAFF_VERIFICATION' as const,
    createdAt: new Date().toISOString(),
  };
  await prisma.appSetting.create({
    data: {
      tenantId,
      key: `nidhi_mem_req:${parsed.requestId}`,
      value: JSON.stringify(record),
      group: PORTAL_REQ_GROUP,
    },
  });
  return record;
}

const memberGrievanceSchema = z.object({
  caseId: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/),
  category: z.enum(['STATEMENT', 'PAYMENT', 'SERVICE', 'PRIVACY']),
  description: z.string().trim().min(5).max(500),
  consentGiven: z.boolean().default(true),
}).strict();

export async function submitMemberGrievance(
  tenantId: string,
  memberProfileId: string,
  input: z.input<typeof memberGrievanceSchema>,
) {
  const parsed = memberGrievanceSchema.parse(input);
  const record = {
    ...parsed,
    memberProfileId,
    status: 'OPEN' as const,
    createdAt: new Date().toISOString(),
  };
  await prisma.appSetting.create({
    data: {
      tenantId,
      key: `nidhi_mem_grv:${parsed.caseId}`,
      value: JSON.stringify(record),
      group: PORTAL_GRIEVANCE_GROUP,
    },
  });
  return record;
}

export async function reviewMemberServiceRequest(
  actor: NidhiPolicyActor,
  input: { requestId: string; action: 'VERIFY' | 'APPROVE' | 'REJECT'; note: string },
) {
  const cleanId = z.string().trim().min(1).max(64).parse(input.requestId);
  const cleanNote = z.string().trim().min(3).max(300).parse(input.note);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, input.action === 'VERIFY' ? 'make' : 'check');
    const key = `nidhi_mem_req:${cleanId}`;
    const row = await tx.appSetting.findUnique({ where: { tenantId_key: { tenantId: actor.tenantId, key } } });
    if (!row) throw new Error('NIDHI_MEMBER_REQUEST_NOT_FOUND');
    const prev = JSON.parse(row.value) as {
      requestId: string;
      memberProfileId: string;
      kind: string;
      status: string;
      verifiedById?: string;
    };
    const member = await tx.nidhiMemberProfile.findFirst({
      where: { id: prev.memberProfileId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      select: { id: true },
    });
    if (!member) throw new Error('NIDHI_MEMBER_REQUEST_NOT_FOUND');

    if (input.action === 'VERIFY') {
      if (prev.status !== 'PENDING_STAFF_VERIFICATION') throw new Error('NIDHI_MEMBER_REQUEST_STATE_INVALID');
      const updated = {
        ...prev,
        status: 'VERIFIED_PENDING_APPROVAL' as const,
        verifiedById: actor.userId,
        verificationNote: cleanNote,
        verifiedAt: new Date().toISOString(),
      };
      await tx.appSetting.update({ where: { id: row.id }, data: { value: JSON.stringify(updated) } });
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'NIDHI_MEMBER_REQUEST_VERIFIED',
          entityType: 'member_service_request',
          entityId: cleanId,
          newValue: JSON.stringify(updated),
        },
      });
      return updated;
    }

    if (prev.status !== 'VERIFIED_PENDING_APPROVAL') throw new Error('NIDHI_MEMBER_REQUEST_VERIFICATION_REQUIRED');
    if (prev.verifiedById === actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    const updated = {
      ...prev,
      status: input.action === 'APPROVE' ? ('APPROVED' as const) : ('REJECTED' as const),
      decidedById: actor.userId,
      decisionNote: cleanNote,
      decidedAt: new Date().toISOString(),
    };
    await tx.appSetting.update({ where: { id: row.id }, data: { value: JSON.stringify(updated) } });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: `NIDHI_MEMBER_REQUEST_${updated.status}`,
        entityType: 'member_service_request',
        entityId: cleanId,
        newValue: JSON.stringify(updated),
      },
    });
    return updated;
  });
}

export async function submitMemberGrievanceWithEvidence(
  tenantId: string,
  memberProfileId: string,
  input: z.input<typeof memberGrievanceSchema>,
  evidence?: { content: Buffer; mimeType: string },
) {
  const parsed = memberGrievanceSchema.parse(input);
  const prepared = evidence ? await prepareEncryptedEvidence(evidence.content, evidence.mimeType) : null;
  const member = await prisma.nidhiMemberProfile.findFirst({
    where: { ...activePortalMemberScope(tenantId), id: memberProfileId },
    select: { id: true, branchId: true },
  });
  if (!member) throw new Error('NIDHI_MEMBER_NOT_FOUND');

  return prisma.$transaction(async (tx) => {
    let evidenceDigest: string | undefined;
    if (prepared) {
      await storeEncryptedEvidenceInTx(
        tx,
        {
          tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: member.branchId,
          category: 'GRIEVANCE',
          subjectRef: parsed.caseId,
          revision: 'member-submit',
        },
        memberProfileId,
        prepared,
        false,
        null,
      );
      evidenceDigest = prepared.checksumSha256;
    }
    const record = {
      ...parsed,
      memberProfileId,
      branchId: member.branchId,
      status: 'OPEN' as const,
      ...(evidenceDigest ? { evidenceChecksumSha256: evidenceDigest } : {}),
      createdAt: new Date().toISOString(),
    };
    await tx.appSetting.create({
      data: {
        tenantId,
        key: `nidhi_mem_grv:${parsed.caseId}`,
        value: JSON.stringify(record),
        group: PORTAL_GRIEVANCE_GROUP,
      },
    });
    return record;
  });
}

export async function resolveMemberGrievance(
  actor: NidhiPolicyActor,
  input: { caseId: string; status: 'ACKNOWLEDGED' | 'ESCALATED' | 'RESOLVED' | 'CLOSED'; note: string },
) {
  const cleanId = z.string().trim().min(1).max(64).parse(input.caseId);
  const cleanNote = z.string().trim().min(3).max(400).parse(input.note);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, input.status === 'RESOLVED' || input.status === 'CLOSED' ? 'check' : 'make');
    const key = `nidhi_mem_grv:${cleanId}`;
    const row = await tx.appSetting.findUnique({ where: { tenantId_key: { tenantId: actor.tenantId, key } } });
    if (!row) throw new Error('NIDHI_MEMBER_GRIEVANCE_NOT_FOUND');
    const prev = JSON.parse(row.value) as { memberProfileId: string; branchId?: string; status: string };
    const member = await tx.nidhiMemberProfile.findFirst({
      where: { id: prev.memberProfileId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      select: { id: true },
    });
    if (!member) throw new Error('NIDHI_MEMBER_GRIEVANCE_NOT_FOUND');
    const updated = {
      ...prev,
      status: input.status,
      resolutionNote: cleanNote,
      updatedById: actor.userId,
      updatedAt: new Date().toISOString(),
    };
    await tx.appSetting.update({ where: { id: row.id }, data: { value: JSON.stringify(updated) } });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: `NIDHI_MEMBER_GRIEVANCE_${input.status}`,
        entityType: 'member_grievance',
        entityId: cleanId,
        newValue: JSON.stringify(updated),
      },
    });
    return updated;
  });
}
