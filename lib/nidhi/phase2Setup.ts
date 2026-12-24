import 'server-only';

import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { formatBusinessDate } from '@/lib/businessTime';
import prisma from '@/lib/db';
import { isNidhiDemoViewerInTx, resolveNidhiStaffAuthoritiesInTx, grantNidhiFinancialAuthority, revokeNidhiFinancialAuthority, listNidhiAuthorityGrants } from './authority';
import { getNidhiEdition, isNidhiSandboxRuntimeAllowed, isNidhiStaffScope, NIDHI_APP_TYPE } from './edition';
import { getPhase1SetupOverview } from './phase1Setup';
import {
  computePhase2ReadinessProjection,
  evaluateBranchLimitHeadroom,
  evaluateBranchRule10Eligibility,
  evaluateCoaRoleCatalogue,
  formatPaise,
  REQUIRED_COA_ROLE_CATALOGUE,
  validateOpeningBalanceSnapshot,
  type OpeningBalanceLineInput,
  type OpeningSubledgerControlInput,
  type Phase2ReadinessSummary,
} from './phase2Calculators';
import type { NidhiPolicyActor } from './policyStore';
import {
  listNidhiStaffWorkspace,
  inviteNidhiStaffMember,
  updateNidhiStaffRole,
  revokeNidhiStaffSessions,
  reassignPendingNidhiTasks,
  toggleNidhiStaffStatus,
  listNidhiStaffAuditLogs,
} from './staffAdmin';
import { requestBranchClosure, approveBranchClosure, getCompanyOperatingStatus } from './orgLifecycle';
import { proposeBankAccountRegistration, approveBankAccountRegistration, listBankGovernanceData, manualMatchBankStatementLine } from './banking/bankGovernance';
import { previewNidhiSyntheticStatement, stageNidhiSyntheticStatement, confirmNidhiSyntheticStatement, listNidhiSyntheticStatements } from './banking/syntheticStatements';
import {
  createNidhiCoaAccount,
  deactivateNidhiCoaAccount,
  listNidhiCoaWithUsage,
} from '@/lib/accounting/nidhiManualVoucher';
import {
  approveNidhiPeriodChange,
  reconcileNidhiLedgerDay,
  requestNidhiPeriodChange,
} from '@/lib/accounting/nidhiLedgerControls';
import {
  assertBusinessDayAcceptsPosting,
  executeNidhiBusinessDayCloseInTx,
  openNidhiTellerSessionInTx,
} from './teller';
import { actOnVaultDrawerTransfer, listTellerCustodyOps, proposeVaultDrawerTransfer } from './tellerCustodyOps';
import {
  approveNidhiShareTerms,
  currentNidhiShareTerms,
  nidhiMemberShareCount,
  proposeNidhiShareTerms,
  returnNidhiShareTerms,
  shareTermsIntent,
} from './membership/members';
import {
  allotNidhiShares,
  approveAuthorizedCapitalCeiling,
  getEffectiveAuthorizedSharesInTx,
  postNidhiShareSubscription,
  proposeAuthorizedCapitalCeiling,
  requestNidhiShares,
  shareAllotmentDraft,
  shareSubscriptionDraft,
} from './membership/shares';
import { nidhiMoney } from './approvalIntent';
import { markWorkflowExecuted, resolveDecisionIdForOperation, resolveServerEvidenceHash, reviewWorkflowRequest, submitWorkflowRequest } from './workflowOrchestrator';

type DbLike = PrismaClient | Prisma.TransactionClient;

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

async function assertPhase2Actor(
  db: DbLike,
  actor: NidhiPolicyActor,
  requirement: 'read' | 'make' | 'check' | 'admin' | 'admin_or_make' | 'teller',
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
  if (requirement !== 'read' && viewer) throw new Error('NIDHI_DEMO_READ_ONLY');
  if (requirement === 'make' && authority.reviewerRole !== 'maker') throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  if (requirement === 'check' && authority.reviewerRole !== 'checker') throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  if (requirement === 'admin' && user.role !== 'superadmin') throw new Error('NIDHI_STAFF_ADMIN_FORBIDDEN');
  if (requirement === 'admin_or_make' && authority.reviewerRole !== 'maker' && user.role !== 'superadmin') {
    throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  }
  if (requirement === 'teller' && !authority.isTeller && authority.reviewerRole !== 'maker') {
    throw new Error('NIDHI_TELLER_AUTHORITY_REQUIRED');
  }

  return {
    edition,
    user,
    reviewerRole: viewer ? null : authority.reviewerRole,
    isTeller: viewer ? false : authority.isTeller,
    isReadOnlyViewer: viewer,
  };
}

export type Phase2TaskItem = {
  id: string;
  section: '05' | '06' | '07';
  entityType: string;
  entityId: string;
  screenId: string;
  title: string;
  revisionLabel: string;
  status: 'AWAITING_REVIEW' | 'RETURNED' | 'APPROVED_FUTURE' | 'EFFECTIVE' | 'HISTORY';
  requesterId: string;
  assigneeId: string | null;
  reviewerId: string | null;
  effectiveAt: string | null;
  summary: string;
};

export async function getPhase2SetupOverview(
  actor: NidhiPolicyActor,
  businessDateInput?: string,
  filterBranchId?: string | null,
) {
  const businessDateIso =
    businessDateInput && /^\d{4}-\d{2}-\d{2}$/.test(businessDateInput)
      ? businessDateInput
      : formatBusinessDate(new Date());
  const effBranchId = filterBranchId?.trim() || actor.branchId;
  const branchActor: NidhiPolicyActor = { ...actor, branchId: effBranchId };

  const ctx = await assertPhase2Actor(prisma, actor, 'read');
  const phase1 = await getPhase1SetupOverview(actor, businessDateIso);

  const [
    branches,
    branchGovRevs,
    branchLimits,
    limitReservations,
    bankGov,
    bankAccountsDb,
    coaData,
    coaMappings,
    openingSnapshots,
    periods,
    periodLocks,
    statements,
    tellerCustody,
    tellerSessions,
    shareTermsList,
    capitalApprovals,
    issuedShareAgg,
    reservedShareAgg,
    memberProfiles,
    shareApps,
    certificates,
    onboardingCases,
    journalSums,
    grants,
    auditLogs,
    activePolicyVersion,
    opStatusInfo,
  ] = await Promise.all([
    prisma.branch.findMany({
      where: { tenantId: actor.tenantId, deletedAt: null },
      orderBy: [{ isRegisteredOffice: 'desc' }, { createdAt: 'asc' }],
      select: {
        id: true, name: true, code: true, address: true, status: true,
        isRegisteredOffice: true, operationalState: true, district: true, state: true, pincode: true, effectiveFrom: true,
      },
    }),
    prisma.nidhiBranchGovernanceRevision.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }],
      take: 60,
    }),
    prisma.nidhiBranchLimitRevision.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: [{ effectiveFrom: 'desc' }, { revisionNumber: 'desc' }],
      take: 60,
    }),
    prisma.nidhiBranchLimitReservation.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        businessDate: new Date(`${businessDateIso}T00:00:00.000Z`),
        status: { in: ['RESERVED', 'POSTED'] },
      },
    }),
    listBankGovernanceData(actor.tenantId),
    prisma.bankAccount.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      include: { ledgerAccount: { select: { id: true, code: true, name: true, classType: true } } },
      orderBy: { createdAt: 'desc' },
    }),
    listNidhiCoaWithUsage({ tenantId: actor.tenantId }),
    prisma.nidhiCoaRoleMapping.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: [{ roleKey: 'asc' }, { revisionNumber: 'desc' }],
    }),
    prisma.nidhiOpeningBalanceSnapshot.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: [{ cutoverDate: 'desc' }, { createdAt: 'desc' }],
      take: 25,
    }),
    prisma.accountingPeriod.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: [{ periodFrom: 'desc' }],
      take: 24,
    }),
    prisma.periodLock.findMany({
      where: { period: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { period: { select: { periodKey: true } } },
    }),
    listNidhiSyntheticStatements(branchActor),
    listTellerCustodyOps({ tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: effBranchId }),
    prisma.nidhiTellerSession.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: effBranchId },
      orderBy: { openedAt: 'desc' },
      take: 15,
    }),
    prisma.nidhiShareTerms.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: effBranchId },
      orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }],
      include: { events: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 3 } },
      take: 25,
    }),
    prisma.accountingApproval.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, entityType: 'nidhi_authorized_capital' },
      orderBy: { createdAt: 'desc' },
      take: 15,
    }),
    prisma.nidhiShareAllotment.aggregate({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, event: { reversal: { is: null } } },
      _sum: { shareCount: true },
    }),
    prisma.nidhiShareApplication.aggregate({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        allotment: { is: null },
        subscriptionEvent: { is: { reversal: { is: null } } },
      },
      _sum: { shareCount: true },
    }),
    prisma.nidhiMemberProfile.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      include: { customer: { select: { id: true, name: true, customerCode: true, kycStatus: true } }, nominees: { select: { id: true, status: true } } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    }),
    prisma.nidhiShareApplication.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      include: { allotment: true, subscriptionEvent: { select: { id: true } } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    }),
    prisma.nidhiShareCertificate.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: { issuedAt: 'desc' },
      take: 30,
    }),
    prisma.nidhiOnboardingCase.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    }),
    prisma.journalLine.aggregate({
      where: {
        entry: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          status: 'posted',
          ...(filterBranchId ? { branchId: filterBranchId } : {}),
        },
      },
      _sum: { debit: true, credit: true },
    }),
    listNidhiAuthorityGrants({ tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, role: 'superadmin', userId: actor.userId }).catch(() => []),
    ctx.user.role === 'superadmin'
      ? listNidhiStaffAuditLogs({ tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, role: 'superadmin', userId: actor.userId }, 25).catch(() => [])
      : Promise.resolve([]),
    prisma.nidhiPolicyVersion.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        appliesFrom: { lte: new Date() },
        appliesUntil: { gt: new Date() },
        approval: { isNot: null },
      },
      orderBy: { appliesFrom: 'desc' },
      select: { id: true, versionCode: true },
    }),
    getCompanyOperatingStatus(actor.tenantId),
  ]);

  let staffMembers: Awaited<ReturnType<typeof listNidhiStaffWorkspace>>['staff'] = [];
  const formatBranchLabel = (b?: { name: string; code: string | null } | null) =>
    b ? `${b.name}${b.code ? ` (${b.code})` : ''}` : '-';
  const resolveGrantBranchLabel = (userId: string) => {
    const activeGrant = grants.find((g) => g.userId === userId && !g.revokedAt && g.branchId !== '*');
    if (!activeGrant) return '-';
    const br = branches.find((b) => b.id === activeGrant.branchId) ?? null;
    return br ? formatBranchLabel(br) : activeGrant.branchId;
  };
  if (ctx.user.role === 'superadmin') {
    const ws = await listNidhiStaffWorkspace({ tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, role: 'superadmin', userId: actor.userId }).catch(() => null);
    staffMembers = (ws?.staff ?? []).map((u) => {
      const resolvedBranch = u.branchLabel && u.branchLabel !== '-' ? u.branchLabel : resolveGrantBranchLabel(u.id);
      return {
        ...u,
        branchLabel: resolvedBranch,
        email: ctx.isReadOnlyViewer ? '***@***' : u.email,
        phone: ctx.isReadOnlyViewer && u.phone ? `******${u.phone.slice(-4)}` : u.phone,
      };
    });
  } else {
    const users = await prisma.user.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, role: { in: ['superadmin', 'admin', 'agent'] }, deletedAt: null },
      select: { id: true, name: true, username: true, role: true, status: true, branchId: true },
      take: 50,
    });
    staffMembers = users.map((u) => {
      const directBranch = branches.find((b) => b.id === u.branchId) ?? null;
      const branchLabel = directBranch ? formatBranchLabel(directBranch) : resolveGrantBranchLabel(u.id);
      const reviewerTag = grants.find((g) => g.userId === u.id && !g.revokedAt)?.role ?? null;
      return {
        id: u.id,
        name: u.name,
        username: u.username,
        email: '***@***',
        phone: null,
        role: u.role,
        status: u.status,
        branchId: u.branchId,
        branchLabel,
        reviewerTag,
        branchName: directBranch?.name ?? null,
        branchCode: directBranch?.code ?? null,
        financialAuthority: grants.filter((g) => g.userId === u.id && !g.revokedAt).map((g) => g.role).join(', ') || null,
        isTeller: grants.some((g) => g.userId === u.id && !g.revokedAt && g.role === 'teller'),
        activeGrantCount: grants.filter((g) => g.userId === u.id && !g.revokedAt).length,
        pendingInviteCount: 0,
        hasTotp: false,
        lastLoginAt: null,
        createdAt: new Date().toISOString(),
      };
    }) as unknown as Awaited<ReturnType<typeof listNidhiStaffWorkspace>>['staff'];
  }

  // Evaluate COA Catalogue
  const acctById = new Map(coaData.accounts.map((a) => [a.id, a]));
  const coaCheck = evaluateCoaRoleCatalogue(
    coaMappings.map((m) => {
      const a = acctById.get(m.accountId);
      return {
        roleKey: m.roleKey,
        expectedClassType: m.expectedClassType,
        accountClassType: a?.classType ?? '',
        accountActive: Boolean(a?.isActive),
        approved: m.approvalStatus === 'APPROVED',
        effectiveFromIso: asIsoDate(m.effectiveFrom) ?? '9999-12-31',
      };
    }),
    businessDateIso,
  );

  // Branch classification & counts
  const regOfficeBranch = branches.find((b) => b.isRegisteredOffice) ?? branches.find((b) => b.code === 'HO') ?? branches[0] ?? null;
  const regGovRev = regOfficeBranch
    ? branchGovRevs.find((r) => r.branchId === regOfficeBranch.id && r.approvalStatus === 'APPROVED' && (asIsoDate(r.effectiveFrom) ?? '') <= businessDateIso)
    : null;
  const branchCounts = {
    planned: branches.filter((b) => !b.isRegisteredOffice && b.status === 'planned').length,
    active: branches.filter((b) => !b.isRegisteredOffice && b.status === 'active' && b.operationalState === 'ACTIVE').length,
    held: branches.filter((b) => !b.isRegisteredOffice && b.operationalState === 'HELD').length,
    servicingOnly: branches.filter((b) => b.operationalState === 'RESTRICTED_SERVICING_ONLY').length,
    closed: branches.filter((b) => b.status === 'closed' || b.operationalState === 'CLOSED').length,
  };

  // Approved branch limits & utilization on businessDateIso
  const effectiveLimits = branchLimits.filter(
    (l) =>
      l.approvalStatus === 'APPROVED' &&
      (asIsoDate(l.effectiveFrom) ?? '') <= businessDateIso &&
      (!l.effectiveTo || (asIsoDate(l.effectiveTo) ?? '9999-12-31') >= businessDateIso),
  );

  const hasApprovedHouseBank =
    bankGov.bankAccounts.some((b) => b.ownerType === 'HOUSE_BANK' && b.status === 'APPROVED') || bankAccountsDb.some((b) => b.isActive);
  const openingSnapshotApproved = openingSnapshots.some((s) => s.approvalStatus === 'POSTED' || (s.mode === 'ZERO_BALANCE' && s.approvalStatus === 'APPROVED'));
  const openPeriodMatches = periods.some(
    (p) => p.status === 'open' && (asIsoDate(p.periodFrom) ?? '') <= businessDateIso && (asIsoDate(p.periodTo) ?? '') >= businessDateIso,
  );
  const hasOpenTellerSession = tellerSessions.some((s) => s.status === 'OPEN' && asIsoDate(s.businessDate) === businessDateIso);

  const effectiveShareTerms = shareTermsList.find(
    (t) =>
      t.approvedAt &&
      t.checkerId &&
      t.checkerId !== t.makerId &&
      (!t.effectiveFrom || (asIsoDate(t.effectiveFrom) ?? '') <= businessDateIso) &&
      (!t.effectiveTo || (asIsoDate(t.effectiveTo) ?? '9999-12-31') >= businessDateIso),
  );
  const approvedCapRow = await getEffectiveAuthorizedSharesInTx(prisma, actor, businessDateIso);
  const approvedCapShares = approvedCapRow?.authorizedShares ?? null;
  const issuedShares = issuedShareAgg._sum.shareCount ?? 0;
  const reservedShares = reservedShareAgg._sum.shareCount ?? 0;
  const capitalExceeded = approvedCapShares !== null && issuedShares + reservedShares > approvedCapShares;

  const hasMakerAndChecker =
    grants.some((g) => !g.revokedAt && g.role === 'maker') && grants.some((g) => !g.revokedAt && g.role === 'checker');

  const pendingSection05Tasks =
    branchGovRevs.filter((r) => r.approvalStatus === 'SUBMITTED').length +
    branchLimits.filter((l) => l.approvalStatus === 'SUBMITTED').length;
  const pendingSection06Tasks =
    bankGov.bankAccounts.filter((b) => b.status === 'PENDING_APPROVAL').length +
    coaMappings.filter((m) => m.approvalStatus === 'SUBMITTED').length +
    openingSnapshots.filter((o) => o.approvalStatus === 'SUBMITTED').length;
  const pendingSection07Tasks =
    shareTermsList.filter((t) => !t.approvedAt && t.events[0]?.action !== 'RETURNED').length +
    capitalApprovals.filter((a) => a.status === 'pending').length;

  const phase1LegalCard = phase1.readiness.cards.find((c) => c.section === '01_LEGAL_IDENTITY');
  const approvedApplicability = phase1.applicabilityProfiles.find((p) => p.reviewStatus === 'APPROVED') ?? phase1.applicabilityProfiles[0] ?? null;
  const approvedFinancial = phase1.statutoryInputs.find((s) => s.reviewStatus === 'APPROVED') ?? phase1.statutoryInputs[0] ?? null;
  const readiness: Phase2ReadinessSummary = computePhase2ReadinessProjection({
    businessDateIso,
    phase1OverallReadiness: phase1.readiness.overallReadiness,
    registeredOfficeApproved: Boolean(regGovRev || (regOfficeBranch?.status === 'active' && phase1LegalCard?.approvalStatus === 'APPROVED')),
    branchCounts,
    hasApprovedBranchLimits: effectiveLimits.length > 0,
    activeStaffCount: staffMembers.filter((s) => s.status === 'active').length,
    hasMakerAndChecker: Boolean(hasMakerAndChecker || (process.env.NIDHI_POLICY_MAKER_ID && process.env.NIDHI_POLICY_CHECKER_ID)),
    pendingSection05Tasks,
    hasApprovedHouseBank,
    coaComplete: coaCheck.complete,
    openingSnapshotApproved,
    openPeriodMatchesBusinessDate: openPeriodMatches,
    hasOpenTellerSession,
    pendingSection06Tasks,
    hasApprovedShareTerms: Boolean(effectiveShareTerms),
    hasApprovedCapitalCeiling: Boolean(approvedCapRow),
    capitalExceeded,
    pendingSection07Tasks,
  });

  // Build Unified P2-S02 Task Queue
  const tasks: Phase2TaskItem[] = [];
  for (const r of branchGovRevs) {
    const eff = asIsoDate(r.effectiveFrom);
    const st: Phase2TaskItem['status'] =
      r.approvalStatus === 'SUBMITTED'
        ? 'AWAITING_REVIEW'
        : r.approvalStatus === 'RETURNED'
          ? 'RETURNED'
          : r.approvalStatus === 'APPROVED' && eff && eff > businessDateIso
            ? 'APPROVED_FUTURE'
            : r.approvalStatus === 'APPROVED'
              ? 'EFFECTIVE'
              : 'HISTORY';
    tasks.push({
      id: `br-gov:${r.id}`,
      section: '05',
      entityType: 'branch_governance',
      entityId: r.id,
      screenId: r.actionKind === 'ELIGIBILITY_ACTIVATION' ? 'P2-S04' : 'P2-S05',
      title: `${r.branchName} (${r.branchCode}) · ${r.actionKind}`,
      revisionLabel: `Rev ${r.revisionNumber}`,
      status: st,
      requesterId: r.makerId,
      assigneeId: r.checkerId ?? actor.userId,
      reviewerId: r.checkerId,
      effectiveAt: eff,
      summary: `${r.proposedState} · ${r.state}/${r.district} · Eval: ${r.evaluationStatus}`,
    });
  }
  for (const l of branchLimits) {
    const eff = asIsoDate(l.effectiveFrom);
    tasks.push({
      id: `br-lim:${l.id}`,
      section: '05',
      entityType: 'branch_limit',
      entityId: l.id,
      screenId: 'P2-S05',
      title: `Branch Limit · ${l.operationKind} (${l.channel})`,
      revisionLabel: `Rev ${l.revisionNumber}`,
      status:
        l.approvalStatus === 'SUBMITTED'
          ? 'AWAITING_REVIEW'
          : l.approvalStatus === 'APPROVED' && eff && eff > businessDateIso
            ? 'APPROVED_FUTURE'
            : l.approvalStatus === 'APPROVED'
              ? 'EFFECTIVE'
              : 'HISTORY',
      requesterId: l.makerId,
      assigneeId: l.checkerId ?? null,
      reviewerId: l.checkerId,
      effectiveAt: eff,
      summary: `Per Txn ₹${l.perTxnCap.toFixed(2)} · Daily ₹${l.dailyCumulativeCap.toFixed(2)}`,
    });
  }
  for (const m of coaMappings) {
    tasks.push({
      id: `coa:${m.id}`,
      section: '06',
      entityType: 'coa_role_mapping',
      entityId: m.id,
      screenId: 'P2-S09',
      title: `COA Role · ${m.roleKey}`,
      revisionLabel: `Rev ${m.revisionNumber}`,
      status: m.approvalStatus === 'SUBMITTED' ? 'AWAITING_REVIEW' : m.approvalStatus === 'APPROVED' ? 'EFFECTIVE' : 'HISTORY',
      requesterId: m.makerId,
      assigneeId: m.checkerId ?? null,
      reviewerId: m.checkerId,
      effectiveAt: asIsoDate(m.effectiveFrom),
      summary: `${acctById.get(m.accountId)?.code ?? m.accountId} (${m.expectedClassType})`,
    });
  }
  for (const o of openingSnapshots) {
    tasks.push({
      id: `open:${o.id}`,
      section: '06',
      entityType: 'opening_snapshot',
      entityId: o.id,
      screenId: 'P2-S09',
      title: `Opening Cutover · ${o.cutoverKey}`,
      revisionLabel: o.mode,
      status: o.approvalStatus === 'SUBMITTED' ? 'AWAITING_REVIEW' : o.approvalStatus === 'RETURNED' ? 'RETURNED' : o.approvalStatus === 'POSTED' || o.approvalStatus === 'APPROVED' ? 'EFFECTIVE' : 'HISTORY',
      requesterId: o.makerId,
      assigneeId: o.checkerId ?? null,
      reviewerId: o.checkerId,
      effectiveAt: asIsoDate(o.cutoverDate),
      summary: `Dr ₹${o.totalDebit.toFixed(2)} / Cr ₹${o.totalCredit.toFixed(2)} · ${o.approvalStatus}`,
    });
  }
  for (const t of shareTermsList) {
    const eff = asIsoDate(t.effectiveFrom);
    const evAction = t.events[0]?.action;
    const st: Phase2TaskItem['status'] = t.approvedAt
      ? eff && eff > businessDateIso
        ? 'APPROVED_FUTURE'
        : 'EFFECTIVE'
      : evAction === 'RETURNED'
        ? 'RETURNED'
        : 'AWAITING_REVIEW';
    tasks.push({
      id: `share-terms:${t.id}`,
      section: '07',
      entityType: 'share_terms',
      entityId: t.id,
      screenId: 'P2-S16',
      title: `Membership & Share Policy Rev ${t.revisionNumber}`,
      revisionLabel: `Rev ${t.revisionNumber}`,
      status: st,
      requesterId: t.makerId,
      assigneeId: t.checkerId ?? null,
      reviewerId: t.checkerId,
      effectiveAt: eff,
      summary: `Nominal ₹${t.nominalValue.toFixed(2)} · Adm ${t.minimumAdmissionShares} · FD ${t.minimumFdShares} · RD ${t.minimumRdShares}`,
    });
  }

  // Enrich member holdings for P2-S18
  const memberSummaries = await Promise.all(
    memberProfiles.slice(0, 15).map(async (m) => {
      const shares = await nidhiMemberShareCount(prisma, { ...actor, branchId: m.branchId }, m.id);
      const certs = certificates.filter((c) => c.memberProfileId === m.id).map((c) => ({
        id: c.id, certificateNumber: c.serialNumber, status: c.status, shareCount: c.shareCount,
      }));
      return {
        id: m.id,
        branchId: m.branchId,
        memberNumber: m.memberNumber,
        name: m.customer?.name ?? m.memberNumber,
        customerCode: m.customer?.customerCode ?? '-',
        membershipStatus: m.membershipStatus,
        kycStatus: m.customer?.kycStatus ?? 'pending',
        verifiedNomineeCount: m.nominees.filter((n) => n.status === 'VERIFIED').length,
        totalNominees: m.nominees.length,
        shareCount: shares,
        certificates: certs,
      };
    }),
  );

  return {
    actor: {
      userId: ctx.user.id,
      name: ctx.user.name,
      username: ctx.user.username,
      role: ctx.user.role,
      reviewerRole: ctx.reviewerRole,
      isTeller: ctx.isTeller,
      isAdmin: !ctx.isReadOnlyViewer && ctx.user.role === 'superadmin',
      isReadOnlyViewer: ctx.isReadOnlyViewer,
      branchId: effBranchId,
    },
    businessDateIso,
    activePolicyVersion,
    operatingStatus: opStatusInfo.status,
    phase1Ref: {
      overallReadiness: phase1.readiness.overallReadiness,
      legalEntityName: phase1LegalCard?.observed ?? phase1.tenant.name ?? '',
      cohort: approvedApplicability?.cohort ?? null,
      nofFormatted: approvedFinancial?.netOwnedFunds ?? null,
      registeredOfficeState: phase1.legalRevisions.find((r) => r.status === 'APPROVED')?.registeredState ?? regOfficeBranch?.state ?? '',
      registeredOfficeDistrict: phase1.legalRevisions.find((r) => r.status === 'APPROVED')?.registeredDistrict ?? regOfficeBranch?.district ?? '',
    },
    readiness,
    tasks,
    sec05: {
      branches: branches.map((b) => {
        const latestRev = branchGovRevs.find((r) => r.branchId === b.id) ?? null;
        return {
          ...b,
          effectiveFrom: asIsoDate(b.effectiveFrom),
          latestRevision: latestRev ? { ...latestRev, effectiveFrom: asIsoDate(latestRev.effectiveFrom), intimationDueAt: asIsoDate(latestRev.intimationDueAt), intimationFiledAt: asIsoDate(latestRev.intimationFiledAt) } : null,
        };
      }),
      limits: branchLimits.map((l) => ({
        ...l,
        perTxnCap: l.perTxnCap.toFixed(2),
        dailyCumulativeCap: l.dailyCumulativeCap.toFixed(2),
        effectiveFrom: asIsoDate(l.effectiveFrom),
        effectiveTo: asIsoDate(l.effectiveTo),
        utilizedToday: formatPaise(
          limitReservations
            .filter((r) => r.branchId === l.branchId && r.operationKind === l.operationKind && r.channel === l.channel)
            .reduce((acc, r) => acc + BigInt(new Prisma.Decimal(r.amount).times(100).toFixed(0)), BigInt(0)),
        ),
      })),
      staff: staffMembers,
      grants: grants.slice(0, 60),
      auditLogs,
    },
    sec06: {
      proposedBanks: bankGov.bankAccounts,
      canonicalBanks: bankAccountsDb.map((b) => ({
        id: b.id, name: b.name, bankName: b.bankName, accountNoMasked: b.accountNo.slice(-4),
        ifsc: b.ifsc, ledgerAccount: b.ledgerAccount, isActive: b.isActive, openingAsOf: asIsoDate(b.openingAsOf),
      })),
      reconciliations: bankGov.reconciliations,
      coaAccounts: coaData.accounts,
      coaRoleCatalogue: REQUIRED_COA_ROLE_CATALOGUE,
      coaMappings: coaMappings.map((m) => ({
        ...m,
        effectiveFrom: asIsoDate(m.effectiveFrom),
        accountCode: acctById.get(m.accountId)?.code ?? '-',
        accountName: acctById.get(m.accountId)?.name ?? '-',
        accountClassType: acctById.get(m.accountId)?.classType ?? '-',
      })),
      coaCheck,
      openingSnapshots: openingSnapshots.map((s) => ({
        ...s,
        cutoverDate: asIsoDate(s.cutoverDate),
        totalDebit: s.totalDebit.toFixed(2),
        totalCredit: s.totalCredit.toFixed(2),
      })),
      periods: periods.map((p) => ({ ...p, periodFrom: asIsoDate(p.periodFrom), periodTo: asIsoDate(p.periodTo) })),
      periodLocks: periodLocks.map((pl) => ({ id: pl.id, periodKey: pl.period.periodKey, action: pl.action, byUser: pl.byUserId, reason: pl.reason, createdAt: pl.createdAt.toISOString() })),
      statements,
      teller: {
        sessions: tellerSessions.map((s) => ({
          id: s.id, status: s.status, businessDate: asIsoDate(s.businessDate),
          openingBalance: s.openingBalance.toFixed(2), derivedExpectedClosing: s.derivedExpectedClosing.toFixed(2),
        })),
        custody: tellerCustody,
      },
      trialBalance: {
        totalDebit: (journalSums._sum.debit ?? new Prisma.Decimal(0)).toFixed(2),
        totalCredit: (journalSums._sum.credit ?? new Prisma.Decimal(0)).toFixed(2),
      },
    },
    sec07: {
      shareTerms: shareTermsList.map((t) => ({
        id: t.id, policyVersionId: t.policyVersionId, revisionNumber: t.revisionNumber,
        nominalValue: t.nominalValue.toFixed(2), issueFeePerShare: t.issueFeePerShare.toFixed(2),
        minimumAdmissionShares: t.minimumAdmissionShares, minimumFdShares: t.minimumFdShares,
        minimumRdShares: t.minimumRdShares, minimumSavingsShares: t.minimumSavingsShares,
        minimumAge: t.minimumAge, sharePaymentCondition: t.sharePaymentCondition,
        effectiveFrom: asIsoDate(t.effectiveFrom), effectiveTo: asIsoDate(t.effectiveTo),
        aoaReference: t.aoaReference, makerId: t.makerId, checkerId: t.checkerId,
        approvedAt: t.approvedAt?.toISOString() ?? null, lastEventAction: t.events[0]?.action ?? null,
        lastEventRemarks: t.events[0]?.remarks ?? null,
      })),
      effectiveShareTermsId: effectiveShareTerms?.id ?? null,
      capital: {
        authorizedShares: approvedCapShares,
        issuedShares,
        reservedShares,
        headroomShares: approvedCapShares !== null ? Math.max(0, approvedCapShares - (issuedShares + reservedShares)) : null,
        approvals: capitalApprovals.map((a) => ({
          id: a.id, status: a.status, amount: a.amount.toFixed(0), requestedById: a.requestedById,
          approvedById: a.approvedById, reviewNote: a.reviewNote, createdAt: a.createdAt.toISOString(),
        })),
      },
      members: memberSummaries,
      shareApplications: shareApps.map((a) => ({
        id: a.id, memberProfileId: a.memberProfileId, shareCount: a.shareCount,
        totalAmount: a.totalAmount.toFixed(2), funded: Boolean(a.subscriptionEventId), allotted: Boolean(a.allotment),
      })),
      onboardingCases: onboardingCases.map((o) => ({ id: o.id, kind: o.kind, stage: o.stage, customerId: o.customerId, memberId: o.memberId })),
    },
  };
}

// ── Section 05 Actions ────────────────────────────────────────────────────────────────────────────

export async function proposeBranchGovernance(
  actor: NidhiPolicyActor,
  input: {
    branchId?: string | null;
    actionKind: 'REGISTER_OFFICE_DESIGNATE' | 'PLAN_BRANCH' | 'ELIGIBILITY_ACTIVATION' | 'RELOCATE_BRANCH';
    proposedState: 'REGISTERED_OFFICE' | 'PLANNED' | 'ACTIVE';
    isRegisteredOffice?: boolean;
    branchCode: string;
    branchName: string;
    state: string;
    district: string;
    address: string;
    pincode?: string | null;
    profitableThreeYears?: boolean;
    filingsCurrent?: boolean;
    filingRef?: string | null;
    rdPermissionRef?: string | null;
    rdPermissionEvidenceId?: string | null;
    effectiveFrom: string;
    businessDateIso?: string;
    submit?: boolean;
    evidenceArtifactIds?: string[];
  },
) {
  await assertPhase2Actor(prisma, actor, 'make');
  const code = z.string().trim().regex(/^[A-Za-z0-9_-]{2,20}$/).parse(input.branchCode).toUpperCase();
  const businessDateIso = input.businessDateIso ?? formatBusinessDate(new Date());
  const effFromDate = new Date(`${z.iso.date().parse(input.effectiveFrom)}T00:00:00.000Z`);
  const opStatus = await getCompanyOperatingStatus(actor.tenantId);

  return prisma.$transaction(async (tx) => {
    let branchId = input.branchId?.trim() || null;
    if (branchId) {
      const existingBr = await tx.branch.findFirst({ where: { id: branchId, tenantId: actor.tenantId, deletedAt: null } });
      if (!existingBr) throw new Error('NIDHI_BRANCH_NOT_FOUND');
    } else {
      const dupCode = await tx.branch.findFirst({ where: { tenantId: actor.tenantId, code, deletedAt: null }, select: { id: true } });
      if (dupCode) throw new Error('NIDHI_BRANCH_CODE_DUPLICATE');
      const createdBr = await tx.branch.create({
        data: {
          tenantId: actor.tenantId,
          name: input.branchName.trim(),
          code,
          address: input.address.trim(),
          district: input.district.trim(),
          state: input.state.trim(),
          pincode: input.pincode?.trim() || null,
          isRegisteredOffice: Boolean(input.isRegisteredOffice),
          status: input.isRegisteredOffice ? 'active' : 'planned',
          operationalState: input.isRegisteredOffice ? 'REGISTERED_OFFICE' : 'PLANNED',
          enabledModules: JSON.stringify([NIDHI_APP_TYPE]),
        },
        select: { id: true },
      });
      branchId = createdBr.id;
    }

    const [regBranch, latestApprovedLegal, allBranches, prevRevs] = await Promise.all([
      tx.branch.findFirst({ where: { tenantId: actor.tenantId, isRegisteredOffice: true, deletedAt: null }, select: { id: true, state: true, district: true } }),
      tx.nidhiCompanyLegalRevision.findFirst({ where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, status: 'APPROVED' }, orderBy: [{ revisionNumber: 'desc' }], select: { registeredState: true, registeredDistrict: true } }),
      tx.branch.findMany({ where: { tenantId: actor.tenantId, deletedAt: null, isRegisteredOffice: false, status: 'active' }, select: { id: true, district: true } }),
      tx.nidhiBranchGovernanceRevision.findMany({ where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId }, orderBy: { revisionNumber: 'desc' }, take: 1 }),
    ]);

    const regState = latestApprovedLegal?.registeredState || regBranch?.state || input.state;
    const regDist = latestApprovedLegal?.registeredDistrict || regBranch?.district || input.district;
    const sameDistActive = allBranches.filter((b) => b.id !== branchId && (b.district ?? '').trim().toLowerCase() === regDist.trim().toLowerCase()).length;

    const evalRes = evaluateBranchRule10Eligibility({
      isRegisteredOffice: Boolean(input.isRegisteredOffice),
      registeredOfficeState: regState,
      registeredOfficeDistrict: regDist,
      branchState: input.state,
      branchDistrict: input.district,
      address: input.address,
      existingActiveSameDistrictCount: sameDistActive,
      profitableThreeYears: Boolean(input.profitableThreeYears),
      filingsCurrent: Boolean(input.filingsCurrent),
      filingRef: input.filingRef,
      rdPermissionRef: input.rdPermissionRef,
      rdPermissionEvidenceId: input.rdPermissionEvidenceId,
      companyOperatingStatus: opStatus.status,
      effectiveFromIso: input.effectiveFrom,
      businessDateIso,
    });

    if (input.submit && input.proposedState === 'ACTIVE' && !evalRes.eligible) {
      throw new Error(`NIDHI_BRANCH_ELIGIBILITY_BLOCKED:${evalRes.reasons.join(',')}`);
    }

    const evidenceHash = canonicalHash({
      branchId, code, state: input.state, district: input.district, address: input.address,
      effectiveFrom: input.effectiveFrom, filingRef: input.filingRef ?? null, rdPermissionRef: input.rdPermissionRef ?? null,
    });

    const revNo = (prevRevs[0]?.revisionNumber ?? 0) + 1;
    return tx.nidhiBranchGovernanceRevision.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId,
        revisionNumber: revNo,
        actionKind: input.actionKind,
        proposedState: input.proposedState,
        isRegisteredOffice: Boolean(input.isRegisteredOffice),
        branchCode: code,
        branchName: input.branchName.trim(),
        state: input.state.trim(),
        district: input.district.trim(),
        address: input.address.trim(),
        pincode: input.pincode?.trim() || null,
        profitableThreeYears: Boolean(input.profitableThreeYears),
        filingsCurrent: Boolean(input.filingsCurrent),
        filingRef: input.filingRef?.trim() || null,
        rdPermissionRequired: evalRes.rdPermissionRequired,
        rdPermissionRef: input.rdPermissionRef?.trim() || null,
        rdPermissionEvidenceId: input.rdPermissionEvidenceId?.trim() || null,
        effectiveFrom: effFromDate,
        approvalStatus: input.submit ? 'SUBMITTED' : 'DRAFT',
        evaluationStatus: evalRes.eligible ? 'PASS' : 'HELD',
        evaluationReasonsJson: evalRes.reasons,
        evidenceHash,
        evidenceArtifactIds: input.evidenceArtifactIds ?? [],
        makerId: actor.userId,
        submittedAt: input.submit ? new Date() : null,
      },
    });
  });
}

export async function reviewBranchGovernance(
  actor: NidhiPolicyActor,
  input: { revisionId: string; action: 'APPROVE' | 'RETURN' | 'REJECT'; notes: string; businessDateIso?: string },
) {
  await assertPhase2Actor(prisma, actor, 'check');
  const note = z.string().trim().min(3).max(500).parse(input.notes);
  const businessDateIso = input.businessDateIso ?? formatBusinessDate(new Date());

  return prisma.$transaction(async (tx) => {
    const rev = await tx.nidhiBranchGovernanceRevision.findFirst({
      where: { id: input.revisionId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!rev) throw new Error('NIDHI_BRANCH_GOV_NOT_FOUND');
    if (rev.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (rev.approvalStatus !== 'SUBMITTED') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');

    if (input.action !== 'APPROVE') {
      return tx.nidhiBranchGovernanceRevision.update({
        where: { id: rev.id },
        data: {
          approvalStatus: input.action === 'RETURN' ? 'RETURNED' : 'REJECTED',
          checkerId: actor.userId,
          returnReason: note,
          reviewNotes: note,
        },
      });
    }

    const effIso = asIsoDate(rev.effectiveFrom) ?? businessDateIso;
    const future = effIso > businessDateIso;
    const now = new Date();
    const due30 = new Date(rev.effectiveFrom.getTime() + 30 * 86_400_000);

    const updated = await tx.nidhiBranchGovernanceRevision.update({
      where: { id: rev.id },
      data: {
        approvalStatus: 'APPROVED',
        checkerId: actor.userId,
        reviewNotes: note,
        approvedAt: now,
        intimationDueAt: rev.isRegisteredOffice ? null : due30,
      },
    });

    await tx.branch.update({
      where: { id: rev.branchId },
      data: {
        name: rev.branchName,
        address: rev.address,
        state: rev.state,
        district: rev.district,
        pincode: rev.pincode,
        isRegisteredOffice: rev.isRegisteredOffice,
        effectiveFrom: rev.effectiveFrom,
        status: rev.isRegisteredOffice || (!future && rev.proposedState === 'ACTIVE') ? 'active' : 'planned',
        operationalState: future ? 'APPROVED_FUTURE' : rev.proposedState === 'ACTIVE' ? 'ACTIVE' : rev.proposedState,
      },
    });

    return updated;
  });
}

export async function recordBranchOpeningIntimation(
  actor: NidhiPolicyActor,
  input: { revisionId: string; intimationRef: string; filedAtIso: string; businessDateIso?: string },
) {
  await assertPhase2Actor(prisma, actor, 'admin_or_make');
  const filedAt = new Date(`${z.iso.date().parse(input.filedAtIso)}T00:00:00.000Z`);
  const ref = z.string().trim().min(2).max(120).parse(input.intimationRef);

  return prisma.$transaction(async (tx) => {
    const rev = await tx.nidhiBranchGovernanceRevision.findFirst({
      where: { id: input.revisionId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!rev || rev.approvalStatus !== 'APPROVED') throw new Error('NIDHI_BRANCH_GOV_NOT_APPROVED');
    const overdue = Boolean(rev.intimationDueAt && filedAt > rev.intimationDueAt);
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_branch_opening_intimation_recorded',
        entityType: 'branch',
        entityId: rev.branchId,
        newValue: JSON.stringify({ intimationRef: ref, filedAtIso: input.filedAtIso, wasOverdue: overdue }),
      },
    });
    return { branchId: rev.branchId, intimationRef: ref, filedAtIso: input.filedAtIso, wasOverdue: overdue };
  });
}

export async function proposeBranchLimitRevision(
  actor: NidhiPolicyActor,
  input: {
    branchId: string;
    operationKind: string;
    channel: 'BANK' | 'CASH' | 'ALL';
    perTxnCap: string;
    dailyCumulativeCap: string;
    effectiveFrom: string;
    effectiveTo?: string | null;
    reason: string;
    submit?: boolean;
  },
) {
  await assertPhase2Actor(prisma, actor, 'make');
  const perTxn = nidhiMoney.parse(input.perTxnCap);
  const daily = nidhiMoney.parse(input.dailyCumulativeCap);
  if (new Prisma.Decimal(perTxn).gt(new Prisma.Decimal(daily))) {
    throw new Error('NIDHI_PER_TXN_EXCEEDS_DAILY_CAP');
  }
  return prisma.$transaction(async (tx) => {
    const br = await tx.branch.findFirst({ where: { id: input.branchId, tenantId: actor.tenantId, deletedAt: null }, select: { id: true } });
    if (!br) throw new Error('NIDHI_BRANCH_NOT_FOUND');
    const prev = await tx.nidhiBranchLimitRevision.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: input.branchId, operationKind: input.operationKind, channel: input.channel },
      orderBy: { revisionNumber: 'desc' },
      take: 1,
    });
    const revNo = (prev[0]?.revisionNumber ?? 0) + 1;
    const evidenceHash = canonicalHash({ ...input, perTxn, daily, revNo });
    return tx.nidhiBranchLimitRevision.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: input.branchId,
        revisionNumber: revNo,
        operationKind: input.operationKind,
        channel: input.channel,
        perTxnCap: new Prisma.Decimal(perTxn),
        dailyCumulativeCap: new Prisma.Decimal(daily),
        effectiveFrom: new Date(`${z.iso.date().parse(input.effectiveFrom)}T00:00:00.000Z`),
        effectiveTo: input.effectiveTo ? new Date(`${z.iso.date().parse(input.effectiveTo)}T00:00:00.000Z`) : null,
        approvalStatus: input.submit === false ? 'DRAFT' : 'SUBMITTED',
        reason: input.reason.trim(),
        evidenceHash,
        makerId: actor.userId,
      },
    });
  });
}

export async function reviewBranchLimitRevision(
  actor: NidhiPolicyActor,
  input: { limitRevisionId: string; action: 'APPROVE' | 'REJECT'; notes: string },
) {
  await assertPhase2Actor(prisma, actor, 'check');
  return prisma.$transaction(async (tx) => {
    const lim = await tx.nidhiBranchLimitRevision.findFirst({
      where: { id: input.limitRevisionId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!lim) throw new Error('NIDHI_BRANCH_LIMIT_NOT_FOUND');
    if (lim.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (lim.approvalStatus !== 'SUBMITTED') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    return tx.nidhiBranchLimitRevision.update({
      where: { id: lim.id },
      data: {
        approvalStatus: input.action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        checkerId: actor.userId,
        reviewNotes: input.notes.trim(),
        approvedAt: input.action === 'APPROVE' ? new Date() : null,
      },
    });
  });
}

/** Atomically checks and reserves branch daily limit capacity using SELECT ... FOR UPDATE (prevents concurrent race). */
export async function reserveBranchLimitCapacity(
  actor: NidhiPolicyActor,
  input: { branchId?: string; businessDate: string; operationKind: string; channel: 'BANK' | 'CASH' | 'ALL'; referenceKey: string; amount: string },
) {
  await assertPhase2Actor(prisma, actor, 'read');
  const branchId = input.branchId || actor.branchId;
  if (branchId !== actor.branchId) throw new Error('NIDHI_BRANCH_SCOPE_MISMATCH');
  const dayDt = new Date(`${z.iso.date().parse(input.businessDate)}T00:00:00.000Z`);

  return prisma.$transaction(async (tx) => {
    // Lock tenant-branch limit rows to serialize concurrent cumulative check
    await tx.$queryRaw`SELECT id FROM branches WHERE id = ${branchId} AND tenant_id = ${actor.tenantId} FOR UPDATE`;

    const existing = await tx.nidhiBranchLimitReservation.findUnique({
      where: {
        tenantId_appType_branchId_operationKind_referenceKey: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId,
          operationKind: input.operationKind,
          referenceKey: input.referenceKey,
        },
      },
    });
    if (existing) return existing;

    const limitRev = await tx.nidhiBranchLimitRevision.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId,
        operationKind: input.operationKind,
        channel: input.channel,
        approvalStatus: 'APPROVED',
        effectiveFrom: { lte: dayDt },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: dayDt } }],
      },
      orderBy: [{ revisionNumber: 'desc' }],
    });
    if (!limitRev) throw new Error('APPROVED_BRANCH_LIMIT_REQUIRED');

    const priorRes = await tx.nidhiBranchLimitReservation.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId,
        businessDate: dayDt,
        operationKind: input.operationKind,
        channel: input.channel,
        status: { in: ['RESERVED', 'POSTED'] },
      },
      select: { amount: true },
    });
    const alreadyPaise = priorRes.reduce(
      (sum, row) => sum + BigInt(new Prisma.Decimal(row.amount).times(100).toFixed(0)),
      BigInt(0),
    );
    const evalCap = evaluateBranchLimitHeadroom({
      perTxnCap: limitRev.perTxnCap.toFixed(2),
      dailyCumulativeCap: limitRev.dailyCumulativeCap.toFixed(2),
      alreadyCommittedPaise: alreadyPaise,
      requestedAmount: input.amount,
      effectiveFromIso: asIsoDate(limitRev.effectiveFrom)!,
      effectiveToIso: asIsoDate(limitRev.effectiveTo),
      businessDateIso: input.businessDate,
    });
    if (!evalCap.allowed) throw new Error(evalCap.reason ?? 'EXCEEDS_BRANCH_LIMIT');

    return tx.nidhiBranchLimitReservation.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId,
        businessDate: dayDt,
        operationKind: input.operationKind,
        channel: input.channel,
        referenceKey: input.referenceKey,
        amount: new Prisma.Decimal(input.amount),
        status: 'RESERVED',
        actorId: actor.userId,
      },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

// ── Section 06 Actions ────────────────────────────────────────────────────────────────────────────

export async function proposeCoaRoleMapping(
  actor: NidhiPolicyActor,
  input: { roleKey: string; accountId: string; effectiveFrom: string; reason: string; submit?: boolean },
) {
  await assertPhase2Actor(prisma, actor, 'make');
  const spec = REQUIRED_COA_ROLE_CATALOGUE.find((r) => r.roleKey === input.roleKey);
  if (!spec) throw new Error('NIDHI_COA_ROLE_UNKNOWN');

  return prisma.$transaction(async (tx) => {
    const account = await tx.account.findFirst({
      where: { id: input.accountId, tenantId: actor.tenantId, isActive: true, deletedAt: null },
      select: { id: true, classType: true, code: true },
    });
    if (!account) throw new Error('NIDHI_COA_ACCOUNT_INVALID');
    if (account.classType.toLowerCase() !== spec.expectedClassType.toLowerCase()) {
      throw new Error('NIDHI_COA_MAPPING_CLASS_INVALID');
    }
    const prev = await tx.nidhiCoaRoleMapping.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, roleKey: spec.roleKey },
      orderBy: { revisionNumber: 'desc' },
      take: 1,
    });
    return tx.nidhiCoaRoleMapping.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        roleKey: spec.roleKey,
        accountId: account.id,
        expectedClassType: spec.expectedClassType,
        revisionNumber: (prev[0]?.revisionNumber ?? 0) + 1,
        approvalStatus: input.submit === false ? 'DRAFT' : 'SUBMITTED',
        effectiveFrom: new Date(`${z.iso.date().parse(input.effectiveFrom)}T00:00:00.000Z`),
        reason: input.reason.trim(),
        makerId: actor.userId,
      },
    });
  });
}

export async function reviewCoaRoleMapping(
  actor: NidhiPolicyActor,
  input: { mappingId: string; action: 'APPROVE' | 'REJECT'; notes: string },
) {
  await assertPhase2Actor(prisma, actor, 'check');
  return prisma.$transaction(async (tx) => {
    const m = await tx.nidhiCoaRoleMapping.findFirst({
      where: { id: input.mappingId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE },
    });
    if (!m) throw new Error('NIDHI_COA_MAPPING_NOT_FOUND');
    if (m.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (m.approvalStatus !== 'SUBMITTED') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    return tx.nidhiCoaRoleMapping.update({
      where: { id: m.id },
      data: {
        approvalStatus: input.action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        checkerId: actor.userId,
        reviewNotes: input.notes.trim(),
        approvedAt: input.action === 'APPROVE' ? new Date() : null,
      },
    });
  });
}

export async function saveOrSubmitOpeningSnapshot(
  actor: NidhiPolicyActor,
  input: {
    cutoverKey: string;
    cutoverDate: string;
    mode: 'ZERO_BALANCE' | 'OPENING_BALANCES';
    lines: OpeningBalanceLineInput[];
    subledger: OpeningSubledgerControlInput;
    evidenceArtifactId?: string | null;
    submit?: boolean;
  },
) {
  await assertPhase2Actor(prisma, actor, 'make');
  const cutoverKey = z.string().trim().regex(/^[A-Za-z0-9_-]{3,64}$/).parse(input.cutoverKey);
  const cutoverDate = new Date(`${z.iso.date().parse(input.cutoverDate)}T00:00:00.000Z`);

  return prisma.$transaction(async (tx) => {
    const accounts = await tx.account.findMany({ where: { tenantId: actor.tenantId, isActive: true, deletedAt: null }, select: { id: true, classType: true } });
    const mappings = await tx.nidhiCoaRoleMapping.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, approvalStatus: 'APPROVED' },
      select: { accountId: true, roleKey: true },
    });
    const roleMap = new Map<string, { roleKeys: string[]; classType: string }>();
    for (const a of accounts) roleMap.set(a.id, { roleKeys: [], classType: a.classType });
    for (const m of mappings) {
      const entry = roleMap.get(m.accountId);
      if (entry && !entry.roleKeys.includes(m.roleKey)) entry.roleKeys.push(m.roleKey);
    }

    const valid = validateOpeningBalanceSnapshot({
      mode: input.mode,
      lines: input.lines,
      accountRolesById: roleMap,
      subledger: input.subledger,
    });
    if (input.submit && (!valid.balanced || !valid.subledgerMatched)) {
      throw new Error(`NIDHI_OPENING_BALANCE_UNRECONCILED:${valid.reasons.join(',')}`);
    }

    const prior = await tx.nidhiOpeningBalanceSnapshot.findUnique({
      where: { tenantId_appType_branchId_cutoverKey: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId, cutoverKey } },
    });
    if (prior?.approvedAt) return prior;

    const evidenceHash = canonicalHash({ cutoverKey, cutoverDate: input.cutoverDate, mode: input.mode, lines: input.lines, subledger: input.subledger });
    if (prior) {
      return tx.nidhiOpeningBalanceSnapshot.update({
        where: { id: prior.id },
        data: {
          mode: input.mode,
          trialBalanceJson: input.lines,
          subledgerControlJson: input.subledger,
          totalDebit: new Prisma.Decimal(valid.totalDebitFormatted),
          totalCredit: new Prisma.Decimal(valid.totalCreditFormatted),
          balanced: valid.balanced,
          subledgerMatched: valid.subledgerMatched,
          approvalStatus: input.submit ? 'SUBMITTED' : 'DRAFT',
          evidenceArtifactId: input.evidenceArtifactId ?? null,
          evidenceHash,
        },
      });
    }

    return tx.nidhiOpeningBalanceSnapshot.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        cutoverKey,
        cutoverDate,
        mode: input.mode,
        trialBalanceJson: input.lines,
        subledgerControlJson: input.subledger,
        totalDebit: new Prisma.Decimal(valid.totalDebitFormatted),
        totalCredit: new Prisma.Decimal(valid.totalCreditFormatted),
        balanced: valid.balanced,
        subledgerMatched: valid.subledgerMatched,
        approvalStatus: input.submit ? 'SUBMITTED' : 'DRAFT',
        evidenceArtifactId: input.evidenceArtifactId ?? null,
        evidenceHash,
        makerId: actor.userId,
      },
    });
  });
}

export async function reviewAndPostOpeningSnapshot(
  actor: NidhiPolicyActor,
  input: { snapshotId: string; action: 'APPROVE' | 'RETURN'; notes: string },
) {
  await assertPhase2Actor(prisma, actor, 'check');
  return prisma.$transaction(async (tx) => {
    const snap = await tx.nidhiOpeningBalanceSnapshot.findFirst({
      where: { id: input.snapshotId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId },
    });
    if (!snap) throw new Error('NIDHI_OPENING_SNAPSHOT_NOT_FOUND');
    if (snap.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (snap.approvedAt && snap.approvalStatus !== 'SUBMITTED') return snap;
    if (snap.approvalStatus !== 'SUBMITTED') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');

    if (input.action === 'RETURN') {
      return tx.nidhiOpeningBalanceSnapshot.update({
        where: { id: snap.id },
        data: { approvalStatus: 'RETURNED', checkerId: actor.userId, returnReason: input.notes.trim(), reviewNotes: input.notes.trim() },
      });
    }
    if (!snap.balanced || !snap.subledgerMatched) {
      throw new Error('NIDHI_OPENING_BALANCE_UNRECONCILED');
    }

    const now = new Date();
    let postedJournalEntryId: string | null = null;
    if (snap.mode === 'OPENING_BALANCES') {
      const lines = snap.trialBalanceJson as unknown as OpeningBalanceLineInput[];
      const jeId = randomUUID();
      const je = await tx.journalEntry.create({
        data: {
          id: jeId,
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: snap.branchId,
          entryNo: `OB-${snap.cutoverKey}`.slice(0, 48),
          entryDate: snap.cutoverDate,
          narration: `Opening Balance Cutover (${snap.cutoverKey})`,
          sourceType: 'nidhi_opening_cutover',
          sourceId: snap.id,
          dedupKey: `nidhi_opening_cutover:${snap.tenantId}:${snap.branchId}:${snap.cutoverKey}`,
          totalDebit: snap.totalDebit,
          totalCredit: snap.totalCredit,
          status: 'posted',
          createdById: snap.makerId,
          approvedById: actor.userId,
          approvedAt: now,
          lines: {
            create: lines.map((l, idx) => ({
              lineNo: idx + 1,
              accountId: l.accountId,
              debit: new Prisma.Decimal(l.debit),
              credit: new Prisma.Decimal(l.credit),
              description: `Opening Balance Cutover (${snap.cutoverKey})`,
            })),
          },
        },
        select: { id: true },
      });
      postedJournalEntryId = je.id;
    }

    return tx.nidhiOpeningBalanceSnapshot.update({
      where: { id: snap.id },
      data: {
        approvalStatus: snap.mode === 'ZERO_BALANCE' ? 'APPROVED' : 'POSTED',
        checkerId: actor.userId,
        reviewNotes: input.notes.trim(),
        approvedAt: now,
        postedAt: postedJournalEntryId ? now : null,
        postedJournalEntryId,
      },
    });
  });
}

// ── Section 06 Helpers for Accounting Period Seed/Create & Section 07 Wrapper ─────────────────────

export async function createSandboxAccountingPeriod(
  actor: NidhiPolicyActor,
  input: { periodKey: string; periodFrom: string; periodTo: string; fiscalYear: string },
) {
  await assertPhase2Actor(prisma, actor, 'make');
  return prisma.accountingPeriod.upsert({
    where: { tenantId_appType_periodKey: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, periodKey: input.periodKey } },
    create: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      periodKey: input.periodKey,
      periodFrom: new Date(`${z.iso.date().parse(input.periodFrom)}T00:00:00.000Z`),
      periodTo: new Date(`${z.iso.date().parse(input.periodTo)}T00:00:00.000Z`),
      fiscalYear: input.fiscalYear,
      status: 'open',
    },
    update: {},
  });
}

// ── Unified Phase 2 Dispatcher ────────────────────────────────────────────────────────────────────

export async function dispatchPhase2Action(actor: NidhiPolicyActor, rawBody: Record<string, unknown>) {
  const { action: rawAction, ...body } = rawBody;
  const action = String(rawAction ?? '');

  if (action === 'proposeBranchGovernance') return proposeBranchGovernance(actor, body as Parameters<typeof proposeBranchGovernance>[1]);
  if (action === 'reviewBranchGovernance') return reviewBranchGovernance(actor, { ...(body as Parameters<typeof reviewBranchGovernance>[1]), action: (body.actionDecision ?? 'APPROVE') as 'APPROVE' | 'RETURN' | 'REJECT' });
  if (action === 'recordBranchOpeningIntimation') return recordBranchOpeningIntimation(actor, body as Parameters<typeof recordBranchOpeningIntimation>[1]);
  if (action === 'proposeBranchLimit') return proposeBranchLimitRevision(actor, body as Parameters<typeof proposeBranchLimitRevision>[1]);
  if (action === 'reviewBranchLimit') return reviewBranchLimitRevision(actor, { ...(body as Parameters<typeof reviewBranchLimitRevision>[1]), action: (body.actionDecision ?? 'APPROVE') as 'APPROVE' | 'REJECT' });
  if (action === 'reserveBranchLimit') return reserveBranchLimitCapacity(actor, body as Parameters<typeof reserveBranchLimitCapacity>[1]);
  if (action === 'proposeBranchClosure') return requestBranchClosure(actor, String(body.branchId), body as Parameters<typeof requestBranchClosure>[2]);
  if (action === 'approveBranchClosure') return approveBranchClosure(actor, String(body.approvalId));

  if (action === 'inviteStaff') {
    await assertPhase2Actor(prisma, actor, 'admin');
    return inviteNidhiStaffMember({ ...actor, role: 'superadmin' }, body as Parameters<typeof inviteNidhiStaffMember>[1]);
  }
  if (action === 'updateStaffRole') {
    await assertPhase2Actor(prisma, actor, 'admin');
    return updateNidhiStaffRole(
      { ...actor, role: 'superadmin' },
      {
        targetUserId: String(body.targetUserId ?? ''),
        role: String(body.role ?? 'admin') as 'superadmin' | 'admin' | 'agent',
        branchId: String(body.branchId ?? ''),
      },
    );
  }
  if (action === 'grantAuthority') {
    await assertPhase2Actor(prisma, actor, 'admin');
    const parsedGrant = z
      .object({
        action: z.literal('grantAuthority').optional(),
        targetUserId: z.string().trim().min(1),
        authorityRole: z.enum(['maker', 'checker', 'teller']),
        branchId: z.string().trim().min(1),
        reason: z.string().trim().min(1),
        expiresAt: z.string().trim().optional(),
        isDelegation: z.boolean().optional(),
      })
      .strict()
      .safeParse(body);
    if (!parsedGrant.success) {
      throw new Error('NIDHI_GRANT_INPUT_INVALID');
    }
    return grantNidhiFinancialAuthority({ ...actor, role: 'superadmin' }, parsedGrant.data);
  }
  if (action === 'revokeAuthority') {
    await assertPhase2Actor(prisma, actor, 'admin');
    return revokeNidhiFinancialAuthority({ ...actor, role: 'superadmin' }, { grantId: String(body.grantId), reason: String(body.reason ?? 'revoked') });
  }
  if (action === 'revokeStaffSession') {
    await assertPhase2Actor(prisma, actor, 'admin');
    return revokeNidhiStaffSessions({ ...actor, role: 'superadmin' }, String(body.targetUserId));
  }
  if (action === 'toggleStaffStatus') {
    await assertPhase2Actor(prisma, actor, 'admin');
    return toggleNidhiStaffStatus({ ...actor, role: 'superadmin' }, String(body.targetUserId));
  }
  if (action === 'reassignTasks') {
    await assertPhase2Actor(prisma, actor, 'admin');
    return reassignPendingNidhiTasks({ ...actor, role: 'superadmin' }, body as Parameters<typeof reassignPendingNidhiTasks>[1]);
  }

  // Section 06
  if (action === 'proposeHouseBank') return proposeBankAccountRegistration(actor, body as Parameters<typeof proposeBankAccountRegistration>[1]);
  if (action === 'approveHouseBank') return approveBankAccountRegistration(actor, String(body.accountId));
  if (action === 'createCoaAccount') return createNidhiCoaAccount(actor, body as Parameters<typeof createNidhiCoaAccount>[1]);
  if (action === 'deactivateCoaAccount') return deactivateNidhiCoaAccount(actor, String(body.accountId), String(body.reason));
  if (action === 'proposeCoaMapping') return proposeCoaRoleMapping(actor, body as Parameters<typeof proposeCoaRoleMapping>[1]);
  if (action === 'reviewCoaMapping') return reviewCoaRoleMapping(actor, { ...(body as Parameters<typeof reviewCoaRoleMapping>[1]), action: (body.actionDecision ?? 'APPROVE') as 'APPROVE' | 'REJECT' });
  if (action === 'saveOpeningSnapshot') return saveOrSubmitOpeningSnapshot(actor, body as Parameters<typeof saveOrSubmitOpeningSnapshot>[1]);
  if (action === 'reviewOpeningSnapshot') return reviewAndPostOpeningSnapshot(actor, { ...(body as Parameters<typeof reviewAndPostOpeningSnapshot>[1]), action: (body.actionDecision ?? 'APPROVE') as 'APPROVE' | 'RETURN' });
  if (action === 'createPeriod') return createSandboxAccountingPeriod(actor, body as Parameters<typeof createSandboxAccountingPeriod>[1]);
  if (action === 'requestPeriodChange') return requestNidhiPeriodChange(actor, String(body.periodKey), body.periodAction as 'close' | 'reopen', String(body.reason));
  if (action === 'approvePeriodChange') return approveNidhiPeriodChange(actor, String(body.periodKey), body.periodAction as 'close' | 'reopen', String(body.approvalId));
  if (action === 'stageStatement') {
    const prev = await previewNidhiSyntheticStatement(actor, body as Parameters<typeof previewNidhiSyntheticStatement>[1]);
    return stageNidhiSyntheticStatement(actor, body as Parameters<typeof stageNidhiSyntheticStatement>[1], prev.fileHash);
  }
  if (action === 'confirmStatement') return confirmNidhiSyntheticStatement(actor, String(body.statementId), String(body.fileHash));
  if (action === 'manualMatchStatementLine') return manualMatchBankStatementLine(actor, body as Parameters<typeof manualMatchBankStatementLine>[1]);
  if (action === 'openTellerSession') {
    await assertPhase2Actor(prisma, actor, 'teller');
    return prisma.$transaction((tx) => openNidhiTellerSessionInTx(tx, actor, body as Parameters<typeof openNidhiTellerSessionInTx>[2]));
  }
  if (action === 'proposeVaultTransfer') return proposeVaultDrawerTransfer(actor, body as Parameters<typeof proposeVaultDrawerTransfer>[1]);
  if (action === 'actOnVaultTransfer') return actOnVaultDrawerTransfer(actor, body as Parameters<typeof actOnVaultDrawerTransfer>[1]);

  // Section 07
  if (action === 'proposeShareTerms') {
    await assertPhase2Actor(prisma, actor, 'make');
    const evHash = await resolveServerEvidenceHash(actor, { evidenceHash: typeof body.evidenceHash === 'string' ? body.evidenceHash : undefined, fallbackPayload: body });
    const terms = await proposeNidhiShareTerms(actor, { ...(body as Parameters<typeof proposeNidhiShareTerms>[1]), evidenceHash: evHash });
    const wf = await submitWorkflowRequest(actor, {
      target: { kind: 'approveShareTerms', termsId: terms.id },
      businessRef: terms.id,
      subjectLabel: `Share Policy Rev ${terms.revisionNumber}`,
      reason: terms.changeSummary ?? `Nominal ₹${terms.nominalValue.toFixed(2)}`,
    });
    return { terms, workflowId: wf.id };
  }
  if (action === 'approveShareTerms') {
    await assertPhase2Actor(prisma, actor, 'check');
    let decisionId = typeof body.decisionId === 'string' ? body.decisionId : undefined;
    if (!decisionId) {
      const terms = await prisma.nidhiShareTerms.findFirstOrThrow({ where: { id: String(body.termsId), tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId } });
      const wf = await prisma.nidhiWorkflowRequest.findFirst({ where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId, operationKind: 'approveShareTerms', subjectRef: terms.id }, orderBy: { createdAt: 'desc' } });
      if (wf && ['SUBMITTED', 'IN_REVIEW'].includes(wf.stage)) {
        const rev = await reviewWorkflowRequest(actor, { requestId: wf.id, expectedRevision: wf.revision, action: 'APPROVE', notes: String(body.remarks ?? 'Reviewed & approved statutory share terms.') });
        decisionId = rev.policyDecisionId ?? undefined;
      } else {
        decisionId = await resolveDecisionIdForOperation(actor, { workflowRequestId: typeof body.workflowRequestId === 'string' ? body.workflowRequestId : wf?.id, operationKind: 'approveShareTerms', subjectRef: terms.id });
      }
    }
    const approved = await approveNidhiShareTerms(actor, String(body.termsId), decisionId!);
    await markWorkflowExecuted(actor, { operationKind: 'approveShareTerms', subjectRef: approved.id, policyDecisionId: decisionId! }).catch(() => null);
    return approved;
  }
  if (action === 'returnShareTerms') return returnNidhiShareTerms(actor, String(body.termsId), String(body.remarks));
  if (action === 'proposeCapitalCeiling') return proposeAuthorizedCapitalCeiling(actor, body as Parameters<typeof proposeAuthorizedCapitalCeiling>[1]);
  if (action === 'approveCapitalCeiling') return approveAuthorizedCapitalCeiling(actor, String(body.approvalId));
  if (action === 'requestAdditionalShares') return requestNidhiShares(actor, body as Parameters<typeof requestNidhiShares>[1]);

  throw new Error('NIDHI_PHASE2_UNKNOWN_ACTION');
}
