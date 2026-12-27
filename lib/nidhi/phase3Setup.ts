import { bankSession, sameBankScope } from '@/lib/nidhi/execution/manualBank';
import { claimTaxAttributionDelta } from './deposits/claimTaxReallocation';
import 'server-only';

import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { formatBusinessDate } from '@/lib/businessTime';
import prisma from '@/lib/db';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import { isNidhiDemoViewerInTx, resolveNidhiStaffAuthoritiesInTx } from './authority';
import { buildSandboxLedgerMatrixSummary } from './activation';
import { getNidhiEdition, isNidhiSandboxRuntimeAllowed, isNidhiStaffScope, NIDHI_APP_TYPE } from './edition';
import { getPhase1SetupOverview } from './phase1Setup';
import {
  computeBranchAwareCompanyHeadroom,
  computeCumulativeWithholding,
  deriveTaxYearCode,
  renderDisclosureDocument,
  REQUIRED_DISCLOSURE_CATEGORIES,
  resolveExpectedStatutoryRegime,
  sanitizeAndValidateDisclosureBody,
  validateClosureRuleSchedule,
  validateTaxRuleDefinition,
  wholeCalendarMonthsBetween,
} from './phase3Calculators';
import type { NidhiPolicyActor } from './policyStore';
import {
  depositCalendarDay,
} from './deposits/calculation';
import {
  getDepositReadiness,
  reviewDepositPolicyRevision,
  saveDepositPolicyRevisionDraft,
  submitDepositPolicyRevision,
  syncEffectivePolicyRevisionToLimitsInTx,
} from './deposits/policyRevisions';
import { issueOrReprintFdCertificate } from './deposits/fdLifecycle';
import { quoteNidhiSettlement } from './deposits/settlement';
import { DepositDecimal } from './deposits/terms';
import { closureChartDraftSchema, inspectClosureChartDraft } from './deposits/closureChartDraft';
import { checkEquivalentClosureChart, closureTermsMatchReviewedRule, resolveV2ClosureRule } from './deposits/closureEvidence';
import { FD_CLOSURE_OVERRIDE_APPROVAL_ACTION, resolveApprovedFdClosureOverrides } from './deposits/closureOverrideApproval';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { NIDHI_JOURNAL_SOURCE } from '@/lib/accounting/postingKeys';

type DbLike = PrismaClient | Prisma.TransactionClient;

const Dec = DepositDecimal;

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

function maskPanDisplay(pan: string | null | undefined): string {
  const cleaned = pan?.trim().toUpperCase();
  if (!cleaned || cleaned.length < 10) return 'UNVERIFIED';
  return `${cleaned.slice(0, 2)}***${cleaned.slice(5, 9)}${cleaned.slice(9)}`;
}

function panSha256(pan: string | null | undefined): string | null {
  const cleaned = pan?.trim().toUpperCase();
  if (!cleaned || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleaned)) return null;
  return createHash('sha256').update(`nidhi-pan:${cleaned}`).digest('hex');
}

async function assertPhase3Actor(
  db: DbLike,
  actor: NidhiPolicyActor,
  requirement: 'read' | 'make' | 'check' | 'admin' | 'admin_or_make',
) {
  const edition = getNidhiEdition();
  if (bankSession() ? !sameBankScope(actor) || !['submitClosurePolicy','reviewClosurePolicy'].includes(bankSession()!.command)
      : !edition || !isNidhiSandboxRuntimeAllowed() || !isNidhiStaffScope(edition, actor)) {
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

  return {
    edition,
    user,
    reviewerRole: viewer ? null : authority.reviewerRole,
    isTeller: viewer ? false : authority.isTeller,
    isReadOnlyViewer: viewer,
  };
}

export type Phase3TaskItem = {
  id: string;
  domain: 'LIMITS' | 'TAX' | 'CLOSURE' | 'DISCLOSURE' | 'EXEMPTION' | 'REMITTANCE' | 'ADJUSTMENT';
  entityId: string;
  screenId: string;
  title: string;
  revisionLabel: string;
  status: 'AWAITING_REVIEW' | 'RETURNED' | 'APPROVED_FUTURE' | 'EFFECTIVE' | 'HISTORY';
  requesterId: string;
  reviewerId: string | null;
  effectiveAt: string | null;
  summary: string;
  returnReason: string | null;
};

export async function getPhase3SetupOverview(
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

  const ctx = await assertPhase3Actor(prisma, actor, 'read');
  const phase1 = await getPhase1SetupOverview(actor, businessDateIso);
  const depReadiness = await getDepositReadiness(branchActor, businessDateIso);
  const { matrix } = buildSandboxLedgerMatrixSummary();
  const bDate = depositCalendarDay(businessDateIso);

  const scopeTenant = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE };
  const scopeBranch = { ...scopeTenant, branchId: effBranchId };

  const [
    branches,
    activePolicyVersion,
    policyRevisions,
    legacyLimits,
    productVersions,
    liabilityAccounts,
    pendingCapacityReservations,
    withholdingPolicies,
    taxDeclarations,
    taxEvents,
    taxRemittances,
    taxAdjustments,
    closurePolicies,
    disclosureTemplates,
    memberAcceptances,
    depositAccounts,
    depositSettlements,
    depositLiens,
    certificates,
    migrationBatches,
    memberProfiles,
    accountingSettings,
  ] = await Promise.all([
    prisma.branch.findMany({
      where: { tenantId: actor.tenantId, status: 'active', deletedAt: null },
      orderBy: [{ isRegisteredOffice: 'desc' }, { name: 'asc' }],
      select: { id: true, name: true, code: true, isRegisteredOffice: true },
    }),
    prisma.nidhiPolicyVersion.findFirst({
      where: {
        ...scopeTenant,
        approval: { isNot: null },
        appliesFrom: { lte: bDate },
        appliesUntil: { gt: bDate },
      },
      orderBy: { appliesFrom: 'desc' },
      select: { id: true, versionCode: true },
    }),
    prisma.nidhiDepositPolicyRevision.findMany({
      where: scopeTenant,
      orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }],
      take: 40,
    }),
    prisma.nidhiDepositLimits.findMany({
      where: scopeTenant,
      orderBy: { approvedAt: 'desc' },
      take: 10,
    }),
    prisma.nidhiDepositProductVersion.findMany({
      where: scopeTenant,
      include: { product: true },
      orderBy: [{ effectiveFrom: 'desc' }, { revisionNumber: 'desc' }],
      take: 50,
    }),
    prisma.account.findMany({
      where: {
        tenantId: actor.tenantId,
        isActive: true,
        deletedAt: null,
        code: {
          in: [
            matrix.accounts.fd_liability,
            matrix.accounts.rd_liability,
            matrix.accounts.matured_payable,
            matrix.accounts.unclaimed_payable,
          ].filter(Boolean) as string[],
        },
      },
      select: { id: true, code: true },
    }),
    prisma.nidhiDepositReservation.findMany({
      where: { ...scopeTenant, reservationType: 'CAPACITY_RESERVATION', status: { in: ['RESERVED', 'ACTIVE'] } },
      select: { branchId: true, amount: true },
    }),
    prisma.nidhiWithholdingPolicy.findMany({
      where: scopeTenant,
      orderBy: [{ appliesFrom: 'desc' }, { createdAt: 'desc' }],
      take: 60,
    }),
    prisma.nidhiTaxExemptionDeclaration.findMany({
      where: scopeTenant,
      orderBy: [{ validUntil: 'desc' }, { createdAt: 'desc' }],
      take: 60,
    }),
    prisma.nidhiTaxEventLedger.findMany({
      where: scopeTenant,
      orderBy: [{ triggerDate: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    }),
    prisma.nidhiTaxRemittance.findMany({
      where: scopeTenant,
      orderBy: [{ remittanceDate: 'desc' }, { createdAt: 'desc' }],
      take: 60,
    }),
    prisma.nidhiTaxAdjustment.findMany({
      where: scopeTenant,
      orderBy: { createdAt: 'desc' },
      take: 60,
    }),
    prisma.nidhiClosurePolicyRevision.findMany({
      where: { ...scopeTenant, OR: [{ proposalChartJson: { equals: Prisma.DbNull } }, { branchId: effBranchId }] },
      orderBy: [{ depositKind: 'asc' }, { revisionNumber: 'desc' }],
      take: 60,
    }),
    prisma.nidhiDisclosureTemplateRevision.findMany({
      where: scopeTenant,
      orderBy: [{ category: 'asc' }, { language: 'asc' }, { revisionNumber: 'desc' }],
      take: 80,
    }),
    prisma.nidhiMemberDocumentAcceptance.findMany({
      where: scopeBranch,
      orderBy: { acceptedAt: 'desc' },
      take: 60,
    }),
    prisma.nidhiDepositAccount.findMany({
      where: scopeBranch,
      include: {
        memberProfile: { include: { customer: { select: { id: true, name: true, pan: true } } } },
        productVersion: { include: { product: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.nidhiDepositSettlement.findMany({
      where: scopeBranch,
      orderBy: { createdAt: 'desc' },
      take: 40,
    }),
    prisma.nidhiDepositReservation.findMany({
      where: { ...scopeBranch, reservationType: 'PLEDGE_LIEN', status: { in: ['RESERVED', 'ACTIVE'] } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    }),
    prisma.nidhiDepositCertificate.findMany({
      where: scopeBranch,
      orderBy: [{ issuedAt: 'desc' }, { versionNo: 'desc' }],
      take: 50,
    }),
    prisma.nidhiDepositMigrationBatch.findMany({
      where: scopeBranch,
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
    prisma.nidhiMemberProfile.findMany({
      where: { ...scopeBranch, membershipStatus: 'approved' },
      include: { customer: { select: { id: true, name: true, pan: true } } },
      orderBy: { createdAt: 'asc' },
      take: 50,
    }),
    prisma.accountingSettings.findUnique({
      where: { tenantId: actor.tenantId },
      select: { fiscalYearStartMonth: true },
    }),
  ]);

  const [approvedAppProfile, approvedStatInput] = await Promise.all([
    prisma.nidhiCompanyApplicabilityProfile.findFirst({
      where: { ...scopeTenant, approvedAt: { not: null } },
      orderBy: { revision: 'desc' },
      select: {
        id: true, externalRateSourceRef: true, externalDepositRateCapPct: true,
        externalRateEffectiveFrom: true, externalRateEffectiveTo: true,
      },
    }),
    prisma.nidhiStatutoryInput.findFirst({
      where: { ...scopeTenant, approvedAt: { not: null } },
      orderBy: [{ asOfDate: 'desc' }, { approvedAt: 'desc' }],
      select: { id: true },
    }),
  ]);

  const liabAccIds = liabilityAccounts.map((a) => a.id);
  const branchLiabRows = liabAccIds.length > 0
    ? await prisma.journalLine.findMany({
        where: {
          accountId: { in: liabAccIds },
          entry: { ...scopeTenant, status: 'posted', sourceType: NIDHI_JOURNAL_SOURCE, entryDate: { lte: bDate } },
        },
        select: { debit: true, credit: true, entry: { select: { branchId: true } } },
      })
    : [];

  const countedLiability = branchLiabRows.reduce(
    (sum, row) => sum.plus(row.credit).minus(row.debit),
    new Dec(0),
  );
  const totalPendingCap = pendingCapacityReservations.reduce((s, r) => s.plus(r.amount), new Dec(0));

  const branchExposure: Record<string, { liability: string; pending: string }> = {};
  for (const b of branches) {
    branchExposure[b.id] = { liability: '0.00', pending: '0.00' };
  }
  for (const row of branchLiabRows) {
    const bId = row.entry.branchId ?? effBranchId;
    const prev = branchExposure[bId] ?? { liability: '0.00', pending: '0.00' };
    branchExposure[bId] = {
      ...prev,
      liability: new Dec(prev.liability).plus(row.credit).minus(row.debit).toFixed(2),
    };
  }
  for (const res of pendingCapacityReservations) {
    const prev = branchExposure[res.branchId] ?? { liability: '0.00', pending: '0.00' };
    branchExposure[res.branchId] = {
      ...prev,
      pending: new Dec(prev.pending).plus(res.amount).toFixed(2),
    };
  }

  const activeLimitRev =
    policyRevisions.find((r) => ['ACTIVE', 'SCHEDULED_FUTURE'].includes(r.status) && r.effectiveFrom <= bDate && r.effectiveTo > bDate) ?? null;
  const effectiveLegacyLimit = legacyLimits.find((l) => l.approvedAt) ?? null;

  const approvedNofStr = depReadiness.auditedNof;
  const companyCeilingStr =
    activeLimitRev?.maximumDepositLiability.toFixed(2) ??
    effectiveLegacyLimit?.maximumDepositLiability.toFixed(2) ??
    '0.00';
  const branchAllocationsRaw = Array.isArray(activeLimitRev?.branchAllocations)
    ? (activeLimitRev.branchAllocations as Array<{ branchId: string; branchName?: string; allocatedCap: string }>)
    : Array.isArray(effectiveLegacyLimit?.branchAllocations)
      ? (effectiveLegacyLimit.branchAllocations as Array<{ branchId: string; branchName?: string; allocatedCap: string }>)
      : [];

  const capacityProjection = computeBranchAwareCompanyHeadroom({
    auditedNof: approvedNofStr,
    companyCeiling: companyCeilingStr,
    countedLiability: Dec.max(0, countedLiability).toFixed(2),
    pendingReservations: totalPendingCap.toFixed(2),
    includePendingInExposure: activeLimitRev?.companyExposureIncludePending ?? effectiveLegacyLimit?.companyExposureIncludePending ?? true,
    branchAllocations: branchAllocationsRaw,
    branchExposure,
  });

  // Impacted product versions against current active limits
  const maxAllowedRate = activeLimitRev
    ? activeLimitRev.maximumRate
    : effectiveLegacyLimit?.maximumRate ?? new Dec(0);
  const impactedSchemes = productVersions
    .filter((v) => v.approvedAt && v.effectiveTo > bDate)
    .map((v) => {
      const t = (v.terms ?? {}) as Record<string, unknown>;
      const bands = Array.isArray(t.rateBands) ? (t.rateBands as Array<{ annualRate?: string }>) : [];
      const highestBandRate = bands.reduce((mx, b) => Dec.max(mx, new Dec(b.annualRate ?? 0)), new Dec(0));
      const minM = Number(t.minimumMonths ?? 0);
      const maxM = Number(t.maximumMonths ?? 0);
      const minFloor = v.product.kind === 'RD'
        ? (activeLimitRev?.minimumRdMonths ?? effectiveLegacyLimit?.minimumRdMonths ?? 12)
        : (activeLimitRev?.minimumFdMonths ?? effectiveLegacyLimit?.minimumFdMonths ?? 6);
      const maxCeil = activeLimitRev?.maximumMonths ?? effectiveLegacyLimit?.maximumMonths ?? 60;
      const exceedsRate = (activeLimitRev || effectiveLegacyLimit) ? highestBandRate.gt(maxAllowedRate) : false;
      const outsideTenure = (activeLimitRev || effectiveLegacyLimit) ? (minM < minFloor || maxM > maxCeil) : false;
      const usesPlaceholderRefs =
        t.closurePolicyRef === 'cls-rule-13-6' ||
        t.taxPolicyRef === 'tax-policy-v1' ||
        t.disclosureVersionRef === 'disc-v1';
      return {
        versionId: v.id,
        productCode: v.product.code,
        kind: v.product.kind,
        versionCode: v.versionCode,
        highestRatePct: highestBandRate.toFixed(2),
        tenureRange: `${minM}-${maxM}m`,
        exceedsRate,
        outsideTenure,
        usesPlaceholderRefs,
        closurePolicyRef: String(t.closurePolicyRef ?? ''),
        taxPolicyRef: String(t.taxPolicyRef ?? ''),
        disclosureVersionRef: String(t.disclosureVersionRef ?? ''),
      };
    });

  // Effective withholding policies on businessDateIso
  const effectiveTaxPolicies = withholdingPolicies.filter(
    (p) => Boolean(p.approvedAt) && p.appliesFrom <= bDate && p.appliesUntil > bDate,
  );
  const effectiveNonSyntheticTax = effectiveTaxPolicies.filter(
    (p) => !p.isSyntheticNoWithholding && p.taxRegime !== 'SANDBOX_NO_WITHHOLDING',
  );
  const effectiveSyntheticTax = effectiveTaxPolicies.filter(
    (p) => p.isSyntheticNoWithholding || p.taxRegime === 'SANDBOX_NO_WITHHOLDING',
  );

  // Tax reconciliation summary across tax events, adjustments, remittances
  const bookedTaxTotal = taxEvents.reduce((s, e) => s.plus(e.taxDeducted), new Dec(0));
  const bookedGrossTotal = taxEvents.reduce((s, e) => s.plus(e.grossInterest), new Dec(0));
  const bookedNetTotal = taxEvents.reduce((s, e) => s.plus(e.netInterest), new Dec(0));
  const approvedAdjTotal = taxAdjustments
    .filter((a) => Boolean(a.approvedAt))
    .reduce((s, a) => s.plus(a.deltaTaxAmount), new Dec(0));
  const approvedRemittedTotal = taxRemittances
    .filter((r) => Boolean(r.approvedAt))
    .reduce((s, r) => s.plus(r.amount), new Dec(0));
  const netTaxLiability = bookedTaxTotal.plus(approvedAdjTotal);
  const outstandingTaxPayable = Dec.max(0, netTaxLiability.minus(approvedRemittedTotal));

  // Member-level tax aggregation map (masked PAN only)
  const memberPanMap = new Map(memberProfiles.map((m) => [m.id, { name: m.customer.name, memberNumber: m.memberNumber, maskedPan: maskPanDisplay(m.customer.pan) }]));
  const payeeAggMap = new Map<string, {
    memberProfileId: string; memberName: string; memberNumber: string; maskedPan: string;
    taxYearCode: string; taxRegime: string; totalGross: InstanceType<typeof Dec>; totalTax: InstanceType<typeof Dec>; eventCount: number;
  }>();
  for (const ev of taxEvents) {
    const k = `${ev.memberProfileId}:${ev.taxYearCode}:${ev.taxRegime}`;
    const mInfo = memberPanMap.get(ev.memberProfileId);
    const cur = payeeAggMap.get(k) ?? {
      memberProfileId: ev.memberProfileId,
      memberName: mInfo?.name ?? ev.memberProfileId,
      memberNumber: mInfo?.memberNumber ?? '-',
      maskedPan: mInfo?.maskedPan ?? 'UNVERIFIED',
      taxYearCode: ev.taxYearCode,
      taxRegime: ev.taxRegime,
      totalGross: new Dec(0),
      totalTax: new Dec(0),
      eventCount: 0,
    };
    cur.totalGross = cur.totalGross.plus(ev.grossInterest);
    cur.totalTax = cur.totalTax.plus(ev.taxDeducted);
    cur.eventCount += 1;
    payeeAggMap.set(k, cur);
  }

  // Closure coverage
  const activeFdClosure = closurePolicies.find(
    (c) => c.depositKind === 'FD' && Boolean(c.approvedAt) && c.effectiveFrom <= bDate && c.effectiveTo > bDate,
  ) ?? null;
  const activeRdClosure = closurePolicies.find(
    (c) => c.depositKind === 'RD' && Boolean(c.approvedAt) && c.effectiveFrom <= bDate && c.effectiveTo > bDate,
  ) ?? null;

  // Disclosures coverage across categories
  const activeDisclosures = disclosureTemplates.filter(
    (d) => Boolean(d.approvedAt) && d.effectiveFrom <= bDate && d.effectiveTo > bDate,
  );
  const coveredCategories = REQUIRED_DISCLOSURE_CATEGORIES.filter((cat) =>
    activeDisclosures.some((d) => d.category === cat),
  );
  const missingCategories = REQUIRED_DISCLOSURE_CATEGORIES.filter(
    (cat) => !coveredCategories.includes(cat),
  );

  // Unified Task Inbox (P3-S02)
  const tasks: Phase3TaskItem[] = [];
  for (const r of policyRevisions) {
    const status: Phase3TaskItem['status'] =
      r.status === 'SUBMITTED'
        ? 'AWAITING_REVIEW'
        : r.status === 'RETURNED'
          ? 'RETURNED'
          : r.status === 'SCHEDULED_FUTURE' && r.effectiveFrom > bDate
            ? 'APPROVED_FUTURE'
            : ['ACTIVE', 'SCHEDULED_FUTURE'].includes(r.status) && r.effectiveFrom <= bDate && r.effectiveTo > bDate
              ? 'EFFECTIVE'
              : 'HISTORY';
    tasks.push({
      id: `lim:${r.id}`,
      domain: 'LIMITS',
      entityId: r.id,
      screenId: 'P3-S06',
      title: `Deposit Policy Limits v${r.revisionNumber}`,
      revisionLabel: `v${r.revisionNumber}`,
      status,
      requesterId: r.makerId,
      reviewerId: r.checkerId,
      effectiveAt: `${asIsoDate(r.effectiveFrom)} -> ${asIsoDate(r.effectiveTo)}`,
      summary: `FD ${r.minimumFdMonths}-${r.maximumMonths}m · RD ${r.minimumRdMonths}-${r.maximumMonths}m · Max ${r.maximumRate.toFixed(2)}% · Cap INR ${r.maximumDepositLiability.toFixed(2)}`,
      returnReason: r.returnReason,
    });
  }
  for (const w of withholdingPolicies) {
    const status: Phase3TaskItem['status'] =
      w.approvedAt
        ? w.appliesFrom > bDate
          ? 'APPROVED_FUTURE'
          : w.appliesUntil > bDate
            ? 'EFFECTIVE'
            : 'HISTORY'
        : w.status === 'RETURNED'
          ? 'RETURNED'
          : w.status === 'REJECTED'
            ? 'HISTORY'
            : 'AWAITING_REVIEW';
    tasks.push({
      id: `tax:${w.id}`,
      domain: 'TAX',
      entityId: w.id,
      screenId: 'P3-S09',
      title: `Tax Policy ${w.policyCode} (${w.taxRegime})`,
      revisionLabel: `v${w.revisionNumber}`,
      status,
      requesterId: w.makerId,
      reviewerId: w.checkerId,
      effectiveAt: `${asIsoDate(w.appliesFrom)} -> ${asIsoDate(w.appliesUntil)}`,
      summary: `${w.payeeCategory} · ${w.legislationRef} · Rate ${w.ratePct.toFixed(2)}% / Missing PAN ${w.missingPanRatePct.toFixed(2)}% · Threshold INR ${w.thresholdAmount.toFixed(2)}`,
      returnReason: w.returnReason,
    });
  }
  for (const c of closurePolicies) {
    const status: Phase3TaskItem['status'] =
      c.approvedAt
        ? c.effectiveFrom > bDate
          ? 'APPROVED_FUTURE'
          : c.effectiveTo > bDate
            ? 'EFFECTIVE'
            : 'HISTORY'
        : c.status === 'RETURNED'
          ? 'RETURNED'
          : c.status === 'REJECTED'
            ? 'HISTORY'
            : 'AWAITING_REVIEW';
    tasks.push({
      id: `cls:${c.id}`,
      domain: 'CLOSURE',
      entityId: c.id,
      screenId: 'P3-S13',
      title: `Closure Policy ${c.policyCode} (${c.depositKind})`,
      revisionLabel: `v${c.revisionNumber}`,
      status,
      requesterId: c.makerId,
      reviewerId: c.checkerId,
      effectiveAt: `${asIsoDate(c.effectiveFrom)} -> ${asIsoDate(c.effectiveTo)}`,
      summary: `Lock-in ${c.minLockInMonths}m · No-int <${c.noInterestBeforeMonths}m · Penalty ${c.penaltyRateReductionPct.toFixed(2)}%`,
      returnReason: c.returnReason,
    });
  }
  for (const d of disclosureTemplates) {
    const status: Phase3TaskItem['status'] =
      d.approvedAt
        ? d.effectiveFrom > bDate
          ? 'APPROVED_FUTURE'
          : d.effectiveTo > bDate
            ? 'EFFECTIVE'
            : 'HISTORY'
        : d.status === 'RETURNED'
          ? 'RETURNED'
          : d.status === 'REJECTED'
            ? 'HISTORY'
            : 'AWAITING_REVIEW';
    tasks.push({
      id: `disc:${d.id}`,
      domain: 'DISCLOSURE',
      entityId: d.id,
      screenId: 'P3-S16',
      title: `Document ${d.templateCode} (${d.category}/${d.language})`,
      revisionLabel: `v${d.revisionNumber}`,
      status,
      requesterId: d.makerId,
      reviewerId: d.checkerId,
      effectiveAt: `${asIsoDate(d.effectiveFrom)} -> ${asIsoDate(d.effectiveTo)}`,
      summary: `${d.title} (${d.depositKind})`,
      returnReason: d.returnReason,
    });
  }

  // Independent Granular Readiness (P3-S01 / P3-00-US01 / P3-09A-US11) — NO combined false green!
  const rule14Row = depReadiness.rows.find((r) => r.code === 'RULE_14_RESERVE');
  const statRow = depReadiness.rows.find((r) => r.code === 'STATUTORY_APPLICABILITY');
  const limitsRow = depReadiness.rows.find((r) => r.code === 'DEPOSIT_POLICY_LIMITS');
  const rule14Sufficient = rule14Row?.status === 'ACTIVE';
  const statOk = statRow?.status === 'ACTIVE';

  const rateSourceCurrent = approvedAppProfile?.externalRateSourceRef?.trim() &&
    approvedAppProfile.externalDepositRateCapPct?.gt(0) &&
    approvedAppProfile.externalRateEffectiveFrom && approvedAppProfile.externalRateEffectiveFrom <= bDate &&
    approvedAppProfile.externalRateEffectiveTo && bDate < approvedAppProfile.externalRateEffectiveTo;
  const limitsCardStatus = !rateSourceCurrent && (activeLimitRev || effectiveLegacyLimit)
    ? 'UNRESOLVED'
    : (activeLimitRev || effectiveLegacyLimit) && statOk && !capacityProjection.exceedsStatutoryCap
      ? rule14Sufficient
        ? 'ACTIVE'
        : 'HELD_RESERVE_DEFICIT'
      : limitsRow?.status ?? 'MISSING';

  const hasCurrentRegimeCoverage =
    businessDateIso >= '2026-04-01'
      ? effectiveNonSyntheticTax.some((p) => p.taxRegime === 'ITA_2025')
      : effectiveNonSyntheticTax.some((p) => p.taxRegime === 'ITA_1961');
  const hasSyntheticOnly = effectiveNonSyntheticTax.length === 0 && effectiveSyntheticTax.length > 0;
  const taxPendingReview = withholdingPolicies.some((p) => !p.approvedAt && p.status === 'SUBMITTED');
  const taxCardStatus = hasCurrentRegimeCoverage
    ? 'ACTIVE'
    : hasSyntheticOnly
      ? 'SANDBOX_SYNTHETIC_ONLY'
      : taxPendingReview
        ? 'PENDING_REVIEW'
        : withholdingPolicies.some((p) => p.status === 'RETURNED' || p.status === 'DRAFT')
          ? 'DRAFT'
          : 'UNRESOLVED';

  const closurePendingReview = closurePolicies.some((c) => !c.approvedAt && c.status === 'SUBMITTED');
  const closureCardStatus =
    activeFdClosure && activeRdClosure
      ? 'ACTIVE'
      : activeFdClosure || activeRdClosure
        ? 'PARTIAL_COVERAGE'
        : closurePendingReview
          ? 'PENDING_REVIEW'
          : closurePolicies.some((c) => c.status === 'RETURNED' || c.status === 'DRAFT')
            ? 'DRAFT'
            : 'MISSING';

  const discPendingReview = disclosureTemplates.some((d) => !d.approvedAt && d.status === 'SUBMITTED');
  const disclosureCardStatus =
    missingCategories.length === 0
      ? 'ACTIVE'
      : activeDisclosures.length > 0
        ? 'PARTIAL_COVERAGE'
        : discPendingReview
          ? 'PENDING_REVIEW'
          : disclosureTemplates.some((d) => d.status === 'RETURNED' || d.status === 'DRAFT')
            ? 'DRAFT'
            : 'MISSING';

  const overallReadiness =
    limitsCardStatus === 'ACTIVE' &&
    taxCardStatus === 'ACTIVE' &&
    closureCardStatus === 'ACTIVE' &&
    disclosureCardStatus === 'ACTIVE'
      ? 'READY_FOR_PHASE_4'
      : limitsCardStatus === 'ACTIVE' &&
          hasSyntheticOnly &&
          closureCardStatus === 'ACTIVE' &&
          disclosureCardStatus === 'ACTIVE'
        ? 'READY_SANDBOX_ONLY'
        : 'HELD';

  const cards = [
    {
      code: 'P3_LIMITS',
      rateSourceUnresolved: !rateSourceCurrent,
      titleKey: 'ph3CardLimitsTitle',
      sectionTab: 'limits' as const,
      screenId: 'P3-S03',
      status: limitsCardStatus,
      observed: activeLimitRev
        ? `Rev v${activeLimitRev.revisionNumber} · Cap INR ${activeLimitRev.maximumDepositLiability.toFixed(2)} · Headroom INR ${capacityProjection.availableHeadroom}`
        : effectiveLegacyLimit
          ? `Legacy Limits · Cap INR ${effectiveLegacyLimit.maximumDepositLiability.toFixed(2)} · Headroom INR ${capacityProjection.availableHeadroom}`
          : 'No approved company limits revision',
      required: 'Approved company limits <= 20x NOF, reviewed rate source & verified Rule 14 reserve',
      effectiveDates: activeLimitRev ? `${asIsoDate(activeLimitRev.effectiveFrom)} -> ${asIsoDate(activeLimitRev.effectiveTo)}` : null,
      blocker: !statOk
        ? statRow?.observedValue ?? 'Phase 1 statutory applicability / NOF reconciliation pending'
        : !rule14Sufficient
          ? `Rule 14 reserve ${rule14Row?.status === 'NEEDS_RECONCILIATION' ? 'needs calendar/reference reconciliation' : 'requires verification'} (${rule14Row?.observedValue ?? 'unverified'})`
          : capacityProjection.exceedsStatutoryCap
            ? 'Company ceiling exceeds 20x NOF cap'
            : null,
      responsibleRole: limitsCardStatus === 'ACTIVE' ? 'NONE' : taxPendingReview ? 'CHECKER' : 'MAKER',
    },
    {
      code: 'P3_TAX',
      titleKey: 'ph3CardTaxTitle',
      sectionTab: 'tax' as const,
      screenId: 'P3-S07',
      status: taxCardStatus,
      observed:
        effectiveNonSyntheticTax.length > 0
          ? `${effectiveNonSyntheticTax.length} approved active rule(s) (${effectiveNonSyntheticTax.map((t) => `${t.policyCode}:${t.taxRegime}`).join(', ')})`
          : effectiveSyntheticTax.length > 0
            ? `${effectiveSyntheticTax.length} SANDBOX_NO_WITHHOLDING policy active (training-only)`
            : 'No effective approved withholding tax rule',
      required: `Approved tax matrix covering ${businessDateIso >= '2026-04-01' ? 'ITA_2025 (Sec 393)' : 'ITA_1961 (Sec 194A)'} with CA review evidence`,
      effectiveDates: effectiveTaxPolicies[0]
        ? `${asIsoDate(effectiveTaxPolicies[0].appliesFrom)} -> ${asIsoDate(effectiveTaxPolicies[0].appliesUntil)}`
        : null,
      blocker:
        taxCardStatus === 'ACTIVE'
          ? null
          : taxCardStatus === 'SANDBOX_SYNTHETIC_ONLY'
            ? 'Synthetic no-withholding training rule only; production tax hold active'
            : 'Missing approved withholding tax policy covering active regime/payee classes',
      responsibleRole: taxCardStatus === 'ACTIVE' ? 'NONE' : taxPendingReview ? 'CHECKER' : 'MAKER',
    },
    {
      code: 'P3_CLOSURE',
      titleKey: 'ph3CardClosureTitle',
      sectionTab: 'closure' as const,
      screenId: 'P3-S11',
      status: closureCardStatus,
      observed: `FD: ${activeFdClosure ? `${activeFdClosure.policyCode} v${activeFdClosure.revisionNumber}` : 'Missing'} · RD: ${activeRdClosure ? `${activeRdClosure.policyCode} v${activeRdClosure.revisionNumber}` : 'Missing'}`,
      required: 'Approved Rule 13(6) closure policies for both FD and RD with exact calendar months',
      effectiveDates: activeFdClosure ? `${asIsoDate(activeFdClosure.effectiveFrom)} -> ${asIsoDate(activeFdClosure.effectiveTo)}` : null,
      blocker:
        closureCardStatus === 'ACTIVE'
          ? null
          : !activeFdClosure && !activeRdClosure
            ? 'Both FD and RD closure policies missing'
            : `Missing approved ${!activeFdClosure ? 'FD' : 'RD'} closure policy`,
      responsibleRole: closureCardStatus === 'ACTIVE' ? 'NONE' : closurePendingReview ? 'CHECKER' : 'MAKER',
    },
    {
      code: 'P3_DISCLOSURES',
      titleKey: 'ph3CardDisclosuresTitle',
      sectionTab: 'disclosures' as const,
      screenId: 'P3-S15',
      status: disclosureCardStatus,
      observed: `${coveredCategories.length}/${REQUIRED_DISCLOSURE_CATEGORIES.length} required categories covered (${activeDisclosures.length} active templates)`,
      required: `Approved templates for ${REQUIRED_DISCLOSURE_CATEGORIES.join(', ')}`,
      effectiveDates: activeDisclosures[0]
        ? `${asIsoDate(activeDisclosures[0].effectiveFrom)} -> ${asIsoDate(activeDisclosures[0].effectiveTo)}`
        : null,
      blocker:
        missingCategories.length > 0
          ? `Missing approved templates for: ${missingCategories.join(', ')}`
          : null,
      responsibleRole: disclosureCardStatus === 'ACTIVE' ? 'NONE' : discPendingReview ? 'CHECKER' : 'MAKER',
    },
  ];

  const handoffManifest = {
    tenantId: actor.tenantId,
    businessDateIso,
    overallReadiness,
    productionFinancialExecution: false as const,
    sandboxOnly: true as const,
    phase1Refs: {
      applicabilityRevisionId: approvedAppProfile?.id ?? null,
      statutoryInputId: approvedStatInput?.id ?? null,
      rule14Sufficient,
      auditedNof: approvedNofStr,
    },
    activePolicyRefs: {
      depositLimitsPolicyRevisionId: activeLimitRev?.id ?? null,
      depositLimitsRecordId: effectiveLegacyLimit?.id ?? null,
      withholdingPolicies: effectiveTaxPolicies.map((p) => ({
        id: p.id,
        policyCode: p.policyCode,
        taxRegime: p.taxRegime,
        statutorySectionRef: p.statutorySectionRef,
        isSyntheticNoWithholding: p.isSyntheticNoWithholding,
      })),
      fdClosurePolicy: activeFdClosure ? { id: activeFdClosure.id, policyCode: activeFdClosure.policyCode, revisionNumber: activeFdClosure.revisionNumber } : null,
      rdClosurePolicy: activeRdClosure ? { id: activeRdClosure.id, policyCode: activeRdClosure.policyCode, revisionNumber: activeRdClosure.revisionNumber } : null,
      disclosureTemplates: activeDisclosures.map((d) => ({
        id: d.id,
        templateCode: d.templateCode,
        category: d.category,
        language: d.language,
        revisionNumber: d.revisionNumber,
      })),
    },
    unresolvedBlockers: cards.filter((c) => c.blocker).map((c) => ({ code: c.code, blocker: c.blocker })),
  };

  return {
    businessDateIso,
    fiscalYearStartMonth: accountingSettings?.fiscalYearStartMonth ?? 4,
    actor: {
      userId: ctx.user.id,
      name: ctx.user.name,
      username: ctx.user.username,
      role: ctx.user.role,
      reviewerRole: ctx.reviewerRole,
      isReadOnlyViewer: ctx.isReadOnlyViewer,
      activeBranchId: effBranchId,
    },
    activePolicyVersionId: activePolicyVersion?.id ?? null,
    branches,
    upstream: {
      phase1Overall: phase1.readiness.overallReadiness,
      statApplicability: statRow?.status ?? 'MISSING',
      rule14Status: rule14Row?.status ?? 'MISSING',
      rule14Observed: rule14Row?.observedValue ?? 'Missing',
      externalRateCapPct: depReadiness.externalRateCapPct,
      externalRateSourceRef: approvedAppProfile?.externalRateSourceRef ?? null,
      auditedNof: approvedNofStr,
      statutoryMaxDepositCap: depReadiness.statutoryMaxDepositCap,
      depReadinessRows: depReadiness.rows,
    },
    readiness: {
      overallReadiness,
      productionFinancialExecution: false as const,
      cards,
    },
    limits: {
      revisions: policyRevisions.map((r) => ({
        id: r.id,
        policyVersionId: r.policyVersionId,
        revisionNumber: r.revisionNumber,
        status: r.status,
        effectiveFrom: asIsoDate(r.effectiveFrom)!,
        effectiveTo: asIsoDate(r.effectiveTo)!,
        minimumFdMonths: r.minimumFdMonths,
        minimumRdMonths: r.minimumRdMonths,
        maximumMonths: r.maximumMonths,
        minimumSavingsMonths: r.minimumSavingsMonths,
        maximumRate: r.maximumRate.toFixed(6),
        savingsMaxRate: r.savingsMaxRate?.toFixed(6) ?? null,
        maximumDepositLiability: r.maximumDepositLiability.toFixed(2),
        companyExposureIncludePending: r.companyExposureIncludePending,
        externalRateSourceRef: r.externalRateSourceRef,
        mortgageLinkedRdExceptionRef: r.mortgageLinkedRdExceptionRef,
        branchAllocations: Array.isArray(r.branchAllocations) ? r.branchAllocations : [],
        notes: r.notes,
        returnReason: r.returnReason,
        makerId: r.makerId,
        checkerId: r.checkerId,
        submittedAt: r.submittedAt?.toISOString() ?? null,
        approvedAt: r.approvedAt?.toISOString() ?? null,
      })),
      capacityProjection,
      impactedSchemes,
    },
    tax: {
      policies: withholdingPolicies.map((w) => ({
        id: w.id,
        policyCode: w.policyCode,
        revisionNumber: w.revisionNumber,
        status: w.status,
        taxRegime: w.taxRegime,
        legislationRef: w.legislationRef,
        statutorySectionRef: w.statutorySectionRef,
        taxYearCode: w.taxYearCode,
        residencyType: w.residencyType,
        payeeCategory: w.payeeCategory,
        productScopes: Array.isArray(w.productScopesJson) ? w.productScopesJson : ['FD', 'RD'],
        triggerEvent: w.triggerEvent,
        thresholdAmount: w.thresholdAmount.toFixed(2),
        thresholdMode: w.thresholdMode,
        aggregationScope: w.aggregationScope,
        ratePct: w.ratePct.toFixed(6),
        missingPanRatePct: w.missingPanRatePct.toFixed(6),
        surchargeCessPct: w.surchargeCessPct.toFixed(6),
        roundingMode: w.roundingMode,
        isSyntheticNoWithholding: w.isSyntheticNoWithholding,
        caEvidenceRef: w.caEvidenceRef,
        appliesFrom: asIsoDate(w.appliesFrom)!,
        appliesUntil: asIsoDate(w.appliesUntil)!,
        returnReason: w.returnReason,
        makerId: w.makerId,
        checkerId: w.checkerId,
        approvedAt: w.approvedAt?.toISOString() ?? null,
      })),
      declarations: taxDeclarations.map((d) => ({
        id: d.id,
        memberProfileId: d.memberProfileId,
        declarationType: d.declarationType,
        certificateNumber: d.certificateNumber,
        taxYearCode: d.taxYearCode,
        validFrom: asIsoDate(d.validFrom)!,
        validUntil: asIsoDate(d.validUntil)!,
        amountLimit: d.amountLimit.toFixed(2),
        utilizedAmount: d.utilizedAmount.toFixed(2),
        reducedRatePct: d.reducedRatePct.toFixed(6),
        status: d.status,
        returnReason: d.returnReason,
        makerId: d.makerId,
        checkerId: d.checkerId,
        approvedAt: d.approvedAt?.toISOString() ?? null,
      })),
      events: taxEvents.map((e) => ({
        id: e.id,
        memberProfileId: e.memberProfileId,
        accountId: e.accountId,
        sourceEventType: e.sourceEventType,
        sourceEventId: e.sourceEventId,
        triggerDate: asIsoDate(e.triggerDate)!,
        taxYearCode: e.taxYearCode,
        taxRegime: e.taxRegime,
        statutorySectionRef: e.statutorySectionRef,
        withholdingPolicyId: e.withholdingPolicyId,
        declarationId: e.declarationId,
        grossInterest: e.grossInterest.toFixed(2),
        applicableRatePct: e.applicableRatePct.toFixed(6),
        taxDeducted: e.taxDeducted.toFixed(2),
        netInterest: e.netInterest.toFixed(2),
        parentTaxableEventId: e.parentTaxableEventId,
        eventStatus: e.eventStatus,
      })),
      remittances: taxRemittances.map((r) => ({
        id: r.id,
        remittanceRef: r.remittanceRef,
        challanRef: r.challanRef,
        taxYearCode: r.taxYearCode,
        taxRegime: r.taxRegime,
        remittanceDate: asIsoDate(r.remittanceDate)!,
        amount: r.amount.toFixed(2),
        status: r.status,
        bankStatementRef: r.bankStatementRef,
        makerId: r.makerId,
        checkerId: r.checkerId,
        approvedAt: r.approvedAt?.toISOString() ?? null,
      })),
      adjustments: taxAdjustments.map((a) => ({
        id: a.id,
        adjustmentRef: a.adjustmentRef,
        originalTaxEventId: a.originalTaxEventId,
        taxYearCode: a.taxYearCode,
        taxRegime: a.taxRegime,
        deltaTaxAmount: a.deltaTaxAmount.toFixed(2),
        reason: a.reason,
        status: a.status,
        makerId: a.makerId,
        checkerId: a.checkerId,
        approvedAt: a.approvedAt?.toISOString() ?? null,
      })),
      reconciliation: {
        bookedGrossTotal: bookedGrossTotal.toFixed(2),
        bookedTaxTotal: bookedTaxTotal.toFixed(2),
        bookedNetTotal: bookedNetTotal.toFixed(2),
        approvedAdjustmentTotal: approvedAdjTotal.toFixed(2),
        netTaxLiability: netTaxLiability.toFixed(2),
        approvedRemittedTotal: approvedRemittedTotal.toFixed(2),
        outstandingTaxPayable: outstandingTaxPayable.toFixed(2),
        payeeAggregations: [...payeeAggMap.values()].map((p) => ({
          ...p,
          totalGross: p.totalGross.toFixed(2),
          totalTax: p.totalTax.toFixed(2),
        })),
      },
    },
    closure: {
      policies: closurePolicies.map((c) => ({
        id: c.id,
        policyCode: c.policyCode,
        depositKind: c.depositKind,
        revisionNumber: c.revisionNumber,
        status: c.status,
        effectiveFrom: asIsoDate(c.effectiveFrom)!,
        effectiveTo: asIsoDate(c.effectiveTo)!,
        sourceClauseRef: c.sourceClauseRef,
        monthConvention: c.monthConvention,
        minLockInMonths: c.minLockInMonths,
        noInterestBeforeMonths: c.noInterestBeforeMonths,
        penaltyRateReductionPct: c.penaltyRateReductionPct.toFixed(6),
        elapsedRateSchedule: Array.isArray(c.elapsedRateScheduleJson) ? c.elapsedRateScheduleJson : [],
        proposalChart: c.proposalChartJson ? closureChartDraftSchema.parse(c.proposalChartJson) : null,
        priorInterestRecoveryMode: c.priorInterestRecoveryMode,
        deceasedClaimPolicy: c.deceasedClaimPolicyJson,
        maturityPolicy: c.maturityPolicyJson,
        workbookReferenceNotes: c.workbookReferenceNotes,
        returnReason: c.returnReason,
        makerId: c.makerId,
        checkerId: c.checkerId,
        approvedAt: c.approvedAt?.toISOString() ?? null,
      })),
      accounts: depositAccounts.map((a) => ({
        id: a.id,
        accountNumber: a.accountNumber,
        kind: a.kind,
        status: a.status,
        memberProfileId: a.memberProfileId,
        memberName: a.memberProfile.customer.name,
        openedOn: asIsoDate(a.openedOn)!,
        maturityDate: asIsoDate(a.maturityDate)!,
        tenureMonths: a.tenureMonths,
        contractedAmount: a.contractedAmount.toFixed(2),
        annualRate: a.annualRate.toFixed(2),
        productCode: a.productVersion.product.code,
        versionCode: a.productVersion.versionCode,
        quoteHash: a.quoteHash,
      })),
      settlements: depositSettlements.map((s) => ({
        id: s.id,
        accountId: s.accountId,
        settlementType: s.settlementType,
        status: s.status,
        requestedDate: asIsoDate(s.requestedDate)!,
        fundedPrincipal: s.fundedPrincipal.toFixed(2),
        grossEarnedInterest: s.grossEarnedInterest.toFixed(2),
        taxWithheld: s.taxWithheld.toFixed(2),
        netPayable: s.netPayable.toFixed(2),
        reviewReason: s.reviewReason,
      })),
      activeLiens: depositLiens.map((l) => ({
        id: l.id,
        accountId: l.accountId,
        referenceId: l.referenceId,
        amount: l.amount.toFixed(2),
        status: l.status,
      })),
    },
    disclosures: {
      templates: disclosureTemplates.map((d) => ({
        id: d.id,
        templateCode: d.templateCode,
        category: d.category,
        depositKind: d.depositKind,
        language: d.language,
        revisionNumber: d.revisionNumber,
        status: d.status,
        effectiveFrom: asIsoDate(d.effectiveFrom)!,
        effectiveTo: asIsoDate(d.effectiveTo)!,
        title: d.title,
        regulatoryClauseRefs: Array.isArray(d.regulatoryClauseRefsJson) ? d.regulatoryClauseRefsJson : [],
        requiredNotices: Array.isArray(d.requiredNoticesJson) ? d.requiredNoticesJson : [],
        bodyMarkdown: d.bodyMarkdown,
        mergeFields: Array.isArray(d.mergeFieldsJson) ? d.mergeFieldsJson : [],
        signatoryRule: d.signatoryRule,
        translationReviewedBy: d.translationReviewedBy,
        translationReviewedAt: d.translationReviewedAt?.toISOString() ?? null,
        fallbackPolicy: d.fallbackPolicy,
        returnReason: d.returnReason,
        makerId: d.makerId,
        checkerId: d.checkerId,
        approvedAt: d.approvedAt?.toISOString() ?? null,
      })),
      acceptances: memberAcceptances.map((a) => ({
        id: a.id,
        applicationKey: a.applicationKey,
        accountId: a.accountId,
        memberProfileId: a.memberProfileId,
        templateRevisionId: a.templateRevisionId,
        language: a.language,
        fallbackConfirmed: a.fallbackConfirmed,
        quoteHash: a.quoteHash,
        renderedDigest: a.renderedDigest,
        consentMethod: a.consentMethod,
        status: a.status,
        acceptedAt: a.acceptedAt.toISOString(),
      })),
      certificates: certificates.map((c) => ({
        id: c.id,
        accountId: c.accountId,
        kind: c.kind,
        serialNumber: c.serialNumber,
        versionNo: c.versionNo,
        status: c.status,
        renderedBytesChecksum: c.renderedBytesChecksum,
        reprintCount: c.reprintCount,
        amendmentReason: c.amendmentReason,
        supersedesId: c.supersedesId,
        issuedAt: c.issuedAt.toISOString(),
      })),
    },
    members: memberProfiles.map((m) => ({
      id: m.id,
      memberNumber: m.memberNumber,
      name: m.customer.name,
      maskedPan: maskPanDisplay(m.customer.pan),
      panVerified: Boolean(panSha256(m.customer.pan)),
    })),
    migrationBatches: migrationBatches.map((b) => ({
      id: b.id,
      batchRef: b.batchRef,
      status: b.status,
      totalRows: b.totalRows,
      matchedRows: b.matchedRows,
      quarantinedRows: b.quarantinedRows,
      payloadJson: b.payloadJson,
      exceptionsJson: b.exceptionsJson,
      createdAt: b.createdAt.toISOString(),
    })),
    tasks,
    handoffManifest,
  };
}

// ---------- Tax Policies, Exemptions, Simulation, Taxable Events, Remittance & Adjustments ----------

const taxPolicyDraftSchema = z.object({
  id: nidhiReference.optional(),
  policyCode: nidhiReference,
  taxRegime: z.enum(['ITA_1961', 'ITA_2025', 'SANDBOX_NO_WITHHOLDING']),
  legislationRef: z.string().trim().min(3).max(191),
  statutorySectionRef: z.string().trim().min(2).max(128),
  taxYearCode: z.string().trim().min(4).max(32).optional(),
  residencyType: z.enum(['RESIDENT', 'NON_RESIDENT']),
  payeeCategory: z.enum(['RESIDENT_INDIVIDUAL', 'SENIOR_CITIZEN', 'NON_RESIDENT', 'UNVERIFIED_PAN', 'ALL_SANDBOX']),
  productScopes: z.array(z.enum(['FD', 'RD', 'SAVINGS'])).min(1).max(3).default(['FD', 'RD']),
  triggerEvent: z.enum(['EARLIER_OF_CREDIT_OR_PAYMENT', 'INTEREST_CREDIT', 'PAYOUT_ONLY']).default('EARLIER_OF_CREDIT_OR_PAYMENT'),
  thresholdAmount: nidhiMoney,
  thresholdMode: z.enum(['FULL_BASE_ON_CROSSING', 'INCREMENTAL_ABOVE_THRESHOLD']).default('FULL_BASE_ON_CROSSING'),
  aggregationScope: z.enum(['COMPANY_PAN_TAX_YEAR', 'PER_BRANCH']).default('COMPANY_PAN_TAX_YEAR'),
  ratePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
  missingPanRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
  surchargeCessPct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/).default('0.000000'),
  roundingMode: z.enum(['HALF_UP', 'HALF_EVEN']).default('HALF_UP'),
  isSyntheticNoWithholding: z.boolean().default(false),
  hasTransitionalMapping: z.boolean().default(false),
  caEvidenceRef: z.string().trim().min(3).max(191),
  appliesFrom: z.iso.date(),
  appliesUntil: z.iso.date(),
  evidenceHash: nidhiEvidenceHash.optional(),
}).strict();

export async function saveOrSubmitTaxPolicy(
  actor: NidhiPolicyActor,
  rawInput: unknown,
  submitForReview: boolean,
) {
  const parsed = taxPolicyDraftSchema.parse(rawInput);
  if (parsed.isSyntheticNoWithholding && parsed.taxRegime !== 'SANDBOX_NO_WITHHOLDING') {
    throw new Error('NIDHI_TAX_SYNTHETIC_FLAG_MISMATCH');
  }
  const validation = validateTaxRuleDefinition({
    taxRegime: parsed.taxRegime,
    statutorySectionRef: parsed.statutorySectionRef,
    appliesFrom: parsed.appliesFrom,
    appliesUntil: parsed.appliesUntil,
    thresholdMode: parsed.thresholdMode,
    aggregationScope: parsed.aggregationScope,
    ratePct: parsed.ratePct,
    missingPanRatePct: parsed.missingPanRatePct,
    surchargeCessPct: parsed.surchargeCessPct,
    hasTransitionalMapping: parsed.hasTransitionalMapping,
  });
  if (!validation.valid) throw new Error(validation.code);

  const from = depositCalendarDay(parsed.appliesFrom);
  const until = depositCalendarDay(parsed.appliesUntil);
  const taxYearCode = parsed.taxYearCode ?? deriveTaxYearCode(parsed.appliesFrom);
  const evidenceHash = parsed.evidenceHash ?? canonicalHash({ ...parsed, tenantId: actor.tenantId });

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, 'make');
    await lockSandboxLedger(tx, actor, 'make');

    // Check ambiguous overlap for same payeeCategory + residencyType + non-synthetic overlapping dates on submit
    if (submitForReview) {
      const overlaps = await tx.nidhiWithholdingPolicy.findMany({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          payeeCategory: parsed.payeeCategory,
          residencyType: parsed.residencyType,
          approvedAt: { not: null },
          appliesFrom: { lt: until },
          appliesUntil: { gt: from },
          ...(parsed.id ? { id: { not: parsed.id } } : {}),
        },
        select: { id: true, policyCode: true, productScopesJson: true },
      });
      const overlapsProduct = overlaps.some((o) => {
        const scopes = Array.isArray(o.productScopesJson) ? (o.productScopesJson as string[]) : ['FD', 'RD'];
        return scopes.some((s) => parsed.productScopes.includes(s as 'FD' | 'RD' | 'SAVINGS'));
      });
      if (overlapsProduct) {
        throw new Error('NIDHI_WITHHOLDING_OVERLAPPING_CATEGORY_RULE');
      }
    }

    const nextStatus = submitForReview ? 'SUBMITTED' : 'DRAFT';
    if (parsed.id) {
      const existing = await tx.nidhiWithholdingPolicy.findFirstOrThrow({
        where: { id: parsed.id, tenantId: actor.tenantId, appType: actor.appType },
      });
      if (existing.approvedAt || !['DRAFT', 'RETURNED'].includes(existing.status)) {
        throw new Error('NIDHI_WITHHOLDING_IMMUTABLE');
      }
      return tx.nidhiWithholdingPolicy.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          taxRegime: parsed.taxRegime,
          legislationRef: parsed.legislationRef,
          statutorySectionRef: parsed.statutorySectionRef,
          taxYearCode,
          residencyType: parsed.residencyType,
          payeeCategory: parsed.payeeCategory,
          productScopesJson: parsed.productScopes as Prisma.InputJsonValue,
          triggerEvent: parsed.triggerEvent,
          thresholdAmount: parsed.thresholdAmount,
          thresholdMode: parsed.thresholdMode,
          aggregationScope: parsed.aggregationScope,
          ratePct: parsed.ratePct,
          missingPanRatePct: parsed.missingPanRatePct,
          surchargeCessPct: parsed.surchargeCessPct,
          roundingMode: parsed.roundingMode,
          isSyntheticNoWithholding: parsed.isSyntheticNoWithholding,
          caEvidenceRef: parsed.caEvidenceRef,
          appliesFrom: from,
          appliesUntil: until,
          evidenceHash,
          returnReason: null,
          submittedAt: submitForReview ? new Date() : null,
        },
      });
    }

    const created = await tx.nidhiWithholdingPolicy.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        policyCode: parsed.policyCode,
        revisionNumber: 1,
        status: nextStatus,
        taxRegime: parsed.taxRegime,
        legislationRef: parsed.legislationRef,
        statutorySectionRef: parsed.statutorySectionRef,
        taxYearCode,
        residencyType: parsed.residencyType,
        payeeCategory: parsed.payeeCategory,
        productScopesJson: parsed.productScopes as Prisma.InputJsonValue,
        triggerEvent: parsed.triggerEvent,
        thresholdAmount: parsed.thresholdAmount,
        thresholdMode: parsed.thresholdMode,
        aggregationScope: parsed.aggregationScope,
        ratePct: parsed.ratePct,
        missingPanRatePct: parsed.missingPanRatePct,
        surchargeCessPct: parsed.surchargeCessPct,
        roundingMode: parsed.roundingMode,
        isSyntheticNoWithholding: parsed.isSyntheticNoWithholding,
        caEvidenceRef: parsed.caEvidenceRef,
        appliesFrom: from,
        appliesUntil: until,
        evidenceHash,
        makerId: actor.userId,
        submittedAt: submitForReview ? new Date() : null,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: submitForReview ? 'nidhi_tax_policy_submitted' : 'nidhi_tax_policy_draft_saved',
        entityType: 'nidhi_withholding_policy',
        entityId: created.id,
        newValue: JSON.stringify({ policyCode: created.policyCode, taxRegime: created.taxRegime, status: nextStatus }),
      },
    });
    return created;
  });
}

export async function reviewPhase3TaxPolicy(
  actor: NidhiPolicyActor,
  rawInput: unknown,
) {
  const input = z.object({
    policyId: nidhiReference,
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    reason: z.string().trim().min(3).max(500).optional(),
  }).strict().parse(rawInput);

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, 'check');
    await lockSandboxLedger(tx, actor, 'check');
    const policy = await tx.nidhiWithholdingPolicy.findFirstOrThrow({
      where: { id: input.policyId, tenantId: actor.tenantId, appType: actor.appType },
    });
    if (policy.makerId === actor.userId) {
      throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    }
    if (policy.approvedAt || policy.status !== 'SUBMITTED') {
      throw new Error('NIDHI_WITHHOLDING_POLICY_STATE');
    }

    const now = new Date();
    if (input.action === 'RETURN' || input.action === 'REJECT') {
      if (!input.reason) throw new Error('NIDHI_REVIEW_REASON_REQUIRED');
      const nextStatus = input.action === 'RETURN' ? 'RETURNED' : 'REJECTED';
      const updated = await tx.nidhiWithholdingPolicy.update({
        where: { id: policy.id },
        data: { status: nextStatus, checkerId: actor.userId, reviewedAt: now, returnReason: input.reason },
      });
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: input.action === 'RETURN' ? 'nidhi_tax_policy_returned' : 'nidhi_tax_policy_rejected',
          entityType: 'nidhi_withholding_policy',
          entityId: policy.id,
          newValue: JSON.stringify({ policyCode: policy.policyCode, reason: input.reason }),
        },
      });
      return updated;
    }

    // Revalidate non-overlap upon approval
    const overlaps = await tx.nidhiWithholdingPolicy.count({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        payeeCategory: policy.payeeCategory,
        residencyType: policy.residencyType,
        approvedAt: { not: null },
        appliesFrom: { lt: policy.appliesUntil },
        appliesUntil: { gt: policy.appliesFrom },
        id: { not: policy.id },
      },
    });
    if (overlaps > 0) {
      throw new Error('NIDHI_WITHHOLDING_OVERLAPPING_CATEGORY_RULE');
    }

    const updated = await tx.nidhiWithholdingPolicy.update({
      where: { id: policy.id },
      data: { status: 'APPROVED', checkerId: actor.userId, reviewedAt: now, approvedAt: now },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_tax_policy_approved',
        entityType: 'nidhi_withholding_policy',
        entityId: policy.id,
        newValue: JSON.stringify({ policyCode: policy.policyCode, taxRegime: policy.taxRegime, checkerId: actor.userId }),
      },
    });
    return updated;
  });
}

export async function proposeAndReviewTaxExemption(
  actor: NidhiPolicyActor,
  rawInput: unknown,
) {
  const mode = z.object({ mode: z.enum(['PROPOSE', 'APPROVE', 'RETURN']) }).passthrough().parse(rawInput);
  if (mode.mode === 'PROPOSE') {
    const parsed = z.object({
      mode: z.literal('PROPOSE'),
      memberProfileId: nidhiReference,
      declarationType: z.enum(['FORM_15G', 'FORM_15H', 'LOWER_DEDUCTION_CERT']),
      certificateNumber: nidhiReference,
      taxYearCode: z.string().trim().min(4).max(32),
      validFrom: z.iso.date(),
      validUntil: z.iso.date(),
      amountLimit: nidhiMoney,
      reducedRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/).default('0.000000'),
      evidenceArtifactId: nidhiReference.optional(),
      evidenceHash: nidhiEvidenceHash.optional(),
    }).strict().parse(rawInput);

    return runNidhiLedgerTransaction(async (tx) => {
      await assertPhase3Actor(tx, actor, 'make');
      await lockSandboxLedger(tx, actor, 'make');
      const member = await tx.nidhiMemberProfile.findFirstOrThrow({
        where: { id: parsed.memberProfileId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
        include: { customer: { select: { pan: true } } },
      });
      const pDigest = panSha256(member.customer.pan);
      if (!pDigest) throw new Error('NIDHI_WITHHOLDING_IDENTITY_REQUIRED');
      const validFrom = depositCalendarDay(parsed.validFrom);
      const validUntil = depositCalendarDay(parsed.validUntil);
      if (validUntil <= validFrom) throw new Error('NIDHI_WITHHOLDING_POLICY_WINDOW');
      return tx.nidhiTaxExemptionDeclaration.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          memberProfileId: member.id,
          panDigest: pDigest,
          declarationType: parsed.declarationType,
          certificateNumber: parsed.certificateNumber,
          taxYearCode: parsed.taxYearCode,
          validFrom,
          validUntil,
          amountLimit: parsed.amountLimit,
          reducedRatePct: parsed.reducedRatePct,
          status: 'SUBMITTED',
          evidenceArtifactId: parsed.evidenceArtifactId ?? null,
          evidenceHash: parsed.evidenceHash ?? canonicalHash({ ...parsed, pDigest }),
          makerId: actor.userId,
        },
      });
    });
  }

  const decInput = z.object({
    mode: z.enum(['APPROVE', 'RETURN']),
    declarationId: nidhiReference,
    reason: z.string().trim().min(3).max(500).optional(),
  }).strict().parse(rawInput);

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, 'check');
    await lockSandboxLedger(tx, actor, 'check');
    const decl = await tx.nidhiTaxExemptionDeclaration.findFirstOrThrow({
      where: { id: decInput.declarationId, tenantId: actor.tenantId, appType: actor.appType },
    });
    if (decl.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (decl.status !== 'SUBMITTED') throw new Error('NIDHI_TAX_DECLARATION_STATE');
    if (decInput.mode === 'RETURN') {
      return tx.nidhiTaxExemptionDeclaration.update({
        where: { id: decl.id },
        data: { status: 'RETURNED', checkerId: actor.userId, returnReason: decInput.reason ?? 'Returned for correction' },
      });
    }
    return tx.nidhiTaxExemptionDeclaration.update({
      where: { id: decl.id },
      data: { status: 'APPROVED', checkerId: actor.userId, approvedAt: new Date() },
    });
  });
}

export async function recordOrSimulateTaxableEvent(
  actor: NidhiPolicyActor,
  rawInput: unknown,
  persistEvent: boolean,
) {
  const input = z.object({
    memberProfileId: nidhiReference,
    accountId: nidhiReference.optional(),
    sourceEventType: z.enum(['INTEREST_CREDIT', 'PERIODIC_PAYOUT', 'MATURITY_PAYOUT', 'CLOSURE_PAYOUT']).default('INTEREST_CREDIT'),
    sourceEventId: nidhiReference.optional(),
    triggerDate: z.iso.date(),
    grossInterest: nidhiMoney,
    payeeCategory: z.enum(['RESIDENT_INDIVIDUAL', 'SENIOR_CITIZEN', 'NON_RESIDENT', 'UNVERIFIED_PAN', 'ALL_SANDBOX']).default('RESIDENT_INDIVIDUAL'),
    residencyType: z.enum(['RESIDENT', 'NON_RESIDENT']).default('RESIDENT'),
    overridePanVerified: z.boolean().optional(),
    parentTaxableEventId: nidhiReference.optional(),
    policyCode: nidhiReference.optional(),
  }).strict().parse(rawInput);

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, persistEvent ? 'make' : 'read');
    const tDate = depositCalendarDay(input.triggerDate);
    const taxYearCode = deriveTaxYearCode(input.triggerDate);

    if (persistEvent && input.sourceEventId) {
      const replay = await tx.nidhiTaxEventLedger.findUnique({
        where: {
          tenantId_appType_sourceEventType_sourceEventId: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            sourceEventType: input.sourceEventType,
            sourceEventId: input.sourceEventId,
          },
        },
      });
      if (replay) return { event: replay, calculation: replay.traceJson, replayed: true };
    }

    const member = await tx.nidhiMemberProfile.findFirstOrThrow({
      where: { id: input.memberProfileId, tenantId: actor.tenantId, appType: actor.appType },
      include: { customer: { select: { id: true, pan: true } } },
    });
    const pDigest = panSha256(member.customer.pan);
    const panVerified = input.overridePanVerified ?? Boolean(pDigest);

    const policies = await tx.nidhiWithholdingPolicy.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        approvedAt: { not: null },
        appliesFrom: { lte: tDate },
        appliesUntil: { gt: tDate },
        ...(input.policyCode ? { policyCode: input.policyCode } : {
          residencyType: input.residencyType,
          payeeCategory: { in: [input.payeeCategory, 'ALL_SANDBOX'] },
        }),
      },
      orderBy: { appliesFrom: 'desc' },
    });

    if (policies.length === 0) {
      throw new Error('NIDHI_WITHHOLDING_POLICY_REQUIRED');
    }
    const policy = policies[0];
    if (policy.taxRegime !== 'SANDBOX_NO_WITHHOLDING') {
      const expectedRegime = resolveExpectedStatutoryRegime(input.triggerDate).regime;
      if (!input.parentTaxableEventId && policy.taxRegime !== expectedRegime) {
        throw new Error('NIDHI_TAX_REGIME_TRANSITION_MISMATCH');
      }
    }

    // Company-wide cumulative gross & tax for same payee / PAN within taxYearCode
    const matchingMembers = pDigest
      ? await tx.nidhiMemberProfile.findMany({
          where: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            customer: { pan: member.customer.pan },
          },
          select: { id: true },
        })
      : [{ id: member.id }];
    const memberIds = matchingMembers.map((m) => m.id);

    const [priorAgg, activeDecl, parentEv] = await Promise.all([
      tx.nidhiTaxEventLedger.aggregate({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          memberProfileId: { in: memberIds },
          taxYearCode,
          parentTaxableEventId: null,
        },
        _sum: { grossInterest: true, taxDeducted: true },
      }),
      tx.nidhiTaxExemptionDeclaration.findFirst({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          memberProfileId: member.id,
          taxYearCode,
          status: 'APPROVED',
          validFrom: { lte: tDate },
          validUntil: { gte: tDate },
        },
        orderBy: { approvedAt: 'desc' },
      }),
      input.parentTaxableEventId
        ? tx.nidhiTaxEventLedger.findFirstOrThrow({
            where: { id: input.parentTaxableEventId, tenantId: actor.tenantId, appType: actor.appType, memberProfileId: { in: memberIds } },
          })
        : Promise.resolve(null),
    ]);

    const effectiveRegime = parentEv ? parentEv.taxRegime : policy.taxRegime;
    const effectiveSection = parentEv ? parentEv.statutorySectionRef : (policy.statutorySectionRef ?? policy.legislationRef);

    const attribution = await claimTaxAttributionDelta(tx, { tenantId: actor.tenantId, appType: actor.appType },
      taxYearCode, effectiveRegime, tDate, pDigest || null);
    const priorGross = new Dec(priorAgg._sum.grossInterest ?? 0).plus(attribution.gross);
    const priorTax = new Dec(priorAgg._sum.taxDeducted ?? 0).plus(attribution.tax);
    if (priorGross.lt(0) || priorTax.lt(0)) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_UNRECONCILED');

    const calc = computeCumulativeWithholding({
      triggerDate: input.triggerDate,
      taxYearCode,
      taxRegime: effectiveRegime as 'ITA_1961' | 'ITA_2025' | 'SANDBOX_NO_WITHHOLDING',
      thresholdAmount: policy.thresholdAmount.toFixed(2),
      thresholdMode: (policy.thresholdMode as 'FULL_BASE_ON_CROSSING' | 'INCREMENTAL_ABOVE_THRESHOLD') ?? 'FULL_BASE_ON_CROSSING',
      ratePct: policy.ratePct.toFixed(6),
      missingPanRatePct: policy.missingPanRatePct.toFixed(6),
      surchargeCessPct: policy.surchargeCessPct.toFixed(6),
      panVerified,
      priorCumulativeGross: priorGross.toFixed(2),
      priorCumulativeTax: priorTax.toFixed(2),
      grossInterest: input.grossInterest,
      roundingMode: (policy.roundingMode as 'HALF_UP' | 'HALF_EVEN') ?? 'HALF_UP',
      parentTaxAlreadyBooked: Boolean(parentEv),
      exemption: activeDecl
        ? {
            valid: activeDecl.memberProfileId === member.id && new Dec(activeDecl.amountLimit).gt(activeDecl.utilizedAmount),
            remainingAllowance: Dec.max(0, new Dec(activeDecl.amountLimit).minus(activeDecl.utilizedAmount)).toFixed(2),
            reducedRatePct: activeDecl.reducedRatePct.toFixed(6),
          }
        : undefined,
    });

    if (!persistEvent) {
      return {
        simulated: true,
        policyCode: policy.policyCode,
        taxRegime: effectiveRegime,
        statutorySectionRef: effectiveSection,
        taxYearCode,
        panVerified,
        declarationAppliedId: activeDecl?.id ?? null,
        calculation: calc,
      };
    }

    const srcId = input.sourceEventId ?? `tax-ev-${randomUUID().slice(0, 12)}`;
    const created = await tx.nidhiTaxEventLedger.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        memberProfileId: member.id,
        panDigest: pDigest,
        accountId: input.accountId ?? null,
        sourceEventType: input.sourceEventType,
        sourceEventId: srcId,
        triggerDate: tDate,
        taxYearCode,
        taxRegime: effectiveRegime,
        statutorySectionRef: effectiveSection,
        withholdingPolicyId: policy.id,
        declarationId: activeDecl && new Dec(calc.exemptionAppliedAmount).gt(0) ? activeDecl.id : null,
        priorCumulativeGross: calc.priorCumulativeGross,
        priorCumulativeTax: calc.priorCumulativeTax,
        grossInterest: input.grossInterest,
        applicableRatePct: calc.effectiveRatePct,
        taxDeducted: calc.taxDeducted,
        netInterest: calc.netInterest,
        parentTaxableEventId: parentEv?.id ?? null,
        eventStatus: parentEv ? 'PRIOR_CREDIT_PAID_NO_DOUBLE_TAX' : 'BOOKED',
        traceJson: attribution.reviewIds.length ? { ...calc, taxReallocationIds: attribution.reviewIds } : calc,
      },
    });
    if (activeDecl && new Dec(calc.exemptionAppliedAmount).gt(0)) {
      await tx.nidhiTaxExemptionDeclaration.update({
        where: { id: activeDecl.id },
        data: { utilizedAmount: new Dec(activeDecl.utilizedAmount).plus(calc.exemptionAppliedAmount).toFixed(2) },
      });
    }
    return { event: created, calculation: calc, replayed: false };
  });
}

export async function proposeAndReviewTaxRemittanceOrAdjustment(
  actor: NidhiPolicyActor,
  rawInput: unknown,
) {
  const kind = z.object({ kind: z.enum(['REMITTANCE_PROPOSE', 'REMITTANCE_APPROVE', 'ADJUSTMENT_PROPOSE', 'ADJUSTMENT_APPROVE']) })
    .passthrough()
    .parse(rawInput);

  if (kind.kind === 'REMITTANCE_PROPOSE') {
    const p = z.object({
      kind: z.literal('REMITTANCE_PROPOSE'),
      remittanceRef: nidhiReference,
      challanRef: nidhiReference,
      taxYearCode: z.string().trim().min(4).max(32),
      taxRegime: z.enum(['ITA_1961', 'ITA_2025']),
      remittanceDate: z.iso.date(),
      amount: nidhiMoney,
      bankStatementRef: nidhiReference.optional(),
      evidenceHash: nidhiEvidenceHash.optional(),
    }).strict().parse(rawInput);

    return runNidhiLedgerTransaction(async (tx) => {
      await assertPhase3Actor(tx, actor, 'make');
      await lockSandboxLedger(tx, actor, 'make');
      const [dupChallan, taxAgg, adjAgg, remAgg] = await Promise.all([
        tx.nidhiTaxRemittance.findUnique({ where: { tenantId_appType_challanRef: { tenantId: actor.tenantId, appType: actor.appType, challanRef: p.challanRef } } }),
        tx.nidhiTaxEventLedger.aggregate({ where: { tenantId: actor.tenantId, appType: actor.appType }, _sum: { taxDeducted: true } }),
        tx.nidhiTaxAdjustment.aggregate({ where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } }, _sum: { deltaTaxAmount: true } }),
        tx.nidhiTaxRemittance.aggregate({ where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } }, _sum: { amount: true } }),
      ]);
      if (dupChallan) throw new Error('NIDHI_TAX_CHALLAN_ALREADY_ALLOCATED');
      const payable = new Dec(taxAgg._sum.taxDeducted ?? 0).plus(adjAgg._sum.deltaTaxAmount ?? 0).minus(remAgg._sum.amount ?? 0);
      if (new Dec(p.amount).gt(payable)) throw new Error('NIDHI_TAX_REMITTANCE_EXCEEDS_PAYABLE');
      return tx.nidhiTaxRemittance.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          remittanceRef: p.remittanceRef,
          challanRef: p.challanRef,
          taxYearCode: p.taxYearCode,
          taxRegime: p.taxRegime,
          remittanceDate: depositCalendarDay(p.remittanceDate),
          amount: p.amount,
          status: 'SUBMITTED',
          bankStatementRef: p.bankStatementRef ?? null,
          evidenceHash: p.evidenceHash ?? canonicalHash(p),
          makerId: actor.userId,
        },
      });
    });
  }

  if (kind.kind === 'REMITTANCE_APPROVE') {
    const p = z.object({ kind: z.literal('REMITTANCE_APPROVE'), remittanceId: nidhiReference }).strict().parse(rawInput);
    return runNidhiLedgerTransaction(async (tx) => {
      await assertPhase3Actor(tx, actor, 'check');
      await lockSandboxLedger(tx, actor, 'check');
      const rem = await tx.nidhiTaxRemittance.findFirstOrThrow({
        where: { id: p.remittanceId, tenantId: actor.tenantId, appType: actor.appType },
      });
      if (rem.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
      if (rem.approvedAt) return rem;
      const [taxAgg, adjAgg, remAgg] = await Promise.all([
        tx.nidhiTaxEventLedger.aggregate({ where: { tenantId: actor.tenantId, appType: actor.appType }, _sum: { taxDeducted: true } }),
        tx.nidhiTaxAdjustment.aggregate({ where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } }, _sum: { deltaTaxAmount: true } }),
        tx.nidhiTaxRemittance.aggregate({ where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } }, _sum: { amount: true } }),
      ]);
      const payable = new Dec(taxAgg._sum.taxDeducted ?? 0).plus(adjAgg._sum.deltaTaxAmount ?? 0).minus(remAgg._sum.amount ?? 0);
      if (rem.amount.gt(payable)) throw new Error('NIDHI_TAX_REMITTANCE_EXCEEDS_PAYABLE');
      return tx.nidhiTaxRemittance.update({
        where: { id: rem.id },
        data: { status: 'APPROVED', checkerId: actor.userId, approvedAt: new Date() },
      });
    });
  }

  if (kind.kind === 'ADJUSTMENT_PROPOSE') {
    const p = z.object({
      kind: z.literal('ADJUSTMENT_PROPOSE'),
      adjustmentRef: nidhiReference,
      originalTaxEventId: nidhiReference,
      deltaTaxAmount: z.string().regex(/^-?(0|[1-9]\d{0,14})(\.\d{1,2})?$/),
      reason: z.string().trim().min(4).max(300),
      evidenceHash: nidhiEvidenceHash.optional(),
    }).strict().parse(rawInput);
    return runNidhiLedgerTransaction(async (tx) => {
      await assertPhase3Actor(tx, actor, 'make');
      await lockSandboxLedger(tx, actor, 'make');
      const orig = await tx.nidhiTaxEventLedger.findFirstOrThrow({
        where: { id: p.originalTaxEventId, tenantId: actor.tenantId, appType: actor.appType },
      });
      return tx.nidhiTaxAdjustment.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          adjustmentRef: p.adjustmentRef,
          originalTaxEventId: orig.id,
          taxYearCode: orig.taxYearCode,
          taxRegime: orig.taxRegime,
          deltaTaxAmount: new Dec(p.deltaTaxAmount).toFixed(2),
          reason: p.reason,
          status: 'SUBMITTED',
          evidenceHash: p.evidenceHash ?? canonicalHash({ ...p, origId: orig.id }),
          makerId: actor.userId,
        },
      });
    });
  }

  const p = z.object({ kind: z.literal('ADJUSTMENT_APPROVE'), adjustmentId: nidhiReference }).strict().parse(rawInput);
  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, 'check');
    await lockSandboxLedger(tx, actor, 'check');
    const adj = await tx.nidhiTaxAdjustment.findFirstOrThrow({
      where: { id: p.adjustmentId, tenantId: actor.tenantId, appType: actor.appType },
    });
    if (adj.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (adj.approvedAt) return adj;
    return tx.nidhiTaxAdjustment.update({
      where: { id: adj.id },
      data: { status: 'APPROVED', checkerId: actor.userId, approvedAt: new Date() },
    });
  });
}

// ---------- Closure & Maturity Policies (P3-C / 09B) ----------

const closurePolicyInputSchema = z.object({
  id: nidhiReference.optional(),
  policyCode: nidhiReference,
  depositKind: z.enum(['FD', 'RD']),
  effectiveFrom: z.iso.date(),
  effectiveTo: z.iso.date(),
  sourceClauseRef: z.string().trim().min(3).max(128).default('WP29-CLAUSE-D-10'),
  monthConvention: z.string().trim().min(3).max(32).default('EXACT_CALENDAR_MONTH'),
  minLockInMonths: z.number().int().min(0).max(120),
  noInterestBeforeMonths: z.number().int().min(0).max(120),
  penaltyRateReductionPct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
  elapsedRateSchedule: z.array(z.object({
    fromMonths: z.number().int().min(0).max(120),
    toMonths: z.number().int().min(1).max(120),
    annualRate: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
  }).strict()).min(1).max(60),
  proposalChart: closureChartDraftSchema.optional(),
  priorInterestRecoveryMode: z.enum(['HOLD_FOR_REVIEW', 'OFFSET_FROM_PRINCIPAL_WITH_APPROVAL']).default('HOLD_FOR_REVIEW'),
  deceasedClaimPolicy: z.object({
    exemptFromLockIn: z.boolean().default(true),
    requireDeathCertificate: z.boolean().default(true),
    requireMatchedClaimant: z.boolean().default(true),
    defaultInterestBasis: z.enum(['CONTRACTED_NO_PENALTY', 'ELAPSED_RATE_NO_PENALTY']).default('CONTRACTED_NO_PENALTY'),
  }).strict().default({
    exemptFromLockIn: true,
    requireDeathCertificate: true,
    requireMatchedClaimant: true,
    defaultInterestBasis: 'CONTRACTED_NO_PENALTY',
  }),
  maturityPolicy: z.object({
    allowedInstructions: z.array(z.enum(['PAYOUT_TO_BANK', 'RENEW_PRINCIPAL', 'RENEW_PRINCIPAL_AND_INTEREST'])).min(1),
    requireExplicitMemberConsentOnRenewal: z.boolean().default(true),
    unclaimedCutoffDays: z.number().int().min(1).max(3650).default(90),
  }).strict().default({
    allowedInstructions: ['PAYOUT_TO_BANK', 'RENEW_PRINCIPAL', 'RENEW_PRINCIPAL_AND_INTEREST'],
    requireExplicitMemberConsentOnRenewal: true,
    unclaimedCutoffDays: 90,
  }),
  workbookReferenceNotes: z.string().trim().max(500).optional(),
  evidenceHash: nidhiEvidenceHash.optional(),
}).strict().refine((v) => v.effectiveFrom < v.effectiveTo, { message: 'NIDHI_CLOSURE_POLICY_WINDOW_INVALID' });

export async function saveOrSubmitClosurePolicy(
  actor: NidhiPolicyActor,
  rawInput: unknown,
  submitForReview: boolean,
) {
  const parsed = closurePolicyInputSchema.parse(rawInput);
  const from = depositCalendarDay(parsed.effectiveFrom);
  const to = depositCalendarDay(parsed.effectiveTo);
  const evidenceHash = parsed.evidenceHash ?? canonicalHash({ ...parsed, tenantId: actor.tenantId });

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, 'make');
    await lockSandboxLedger(tx, actor, 'make');
    const [activeRev, limits] = await Promise.all([
      tx.nidhiDepositPolicyRevision.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, status: 'ACTIVE', approvedAt: { not: null } },
        orderBy: { revisionNumber: 'desc' },
      }),
      tx.nidhiDepositLimits.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } },
        orderBy: { approvedAt: 'desc' },
      }),
    ]);
    if (bankSession() && !activeRev && !limits) throw Error('NIDHI_DEPOSIT_LIMITS_REQUIRED');
    const maxCompanyRate = (activeRev?.maximumRate ?? limits?.maximumRate)?.toFixed(2) ?? '12.50';
    const check = validateClosureRuleSchedule({
      monthConvention: parsed.monthConvention,
      minLockInMonths: parsed.minLockInMonths,
      noInterestBeforeMonths: parsed.noInterestBeforeMonths,
      penaltyRateReductionPct: parsed.penaltyRateReductionPct,
      maximumCompanyRatePct: maxCompanyRate,
      elapsedRateSchedule: parsed.elapsedRateSchedule,
    });
    if (!parsed.proposalChart && !check.valid) throw new Error(check.code);

    const nextStatus = submitForReview ? 'SUBMITTED' : 'DRAFT';
    if (parsed.id) {
      const existing = await tx.nidhiClosurePolicyRevision.findFirstOrThrow({
        where: { id: parsed.id, tenantId: actor.tenantId, appType: actor.appType,
          ...(bankSession() ? {branchId:actor.branchId,makerId:actor.userId} : {}) },
      });
      if (existing.approvedAt || !['DRAFT', 'RETURNED'].includes(existing.status)) {
        throw new Error('NIDHI_CLOSURE_POLICY_IMMUTABLE');
      }
      if ((existing.proposalChartJson || parsed.proposalChart) && (existing.makerId !== actor.userId || existing.branchId !== actor.branchId || existing.depositKind !== parsed.depositKind || existing.policyCode !== parsed.policyCode)) {
        throw new Error('NIDHI_CLOSURE_PROPOSAL_SCOPE_MISMATCH');
      }
      if (existing.proposalChartJson && !parsed.proposalChart) throw new Error('NIDHI_CLOSURE_PROPOSAL_REQUIRED');
      return tx.nidhiClosurePolicyRevision.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          effectiveFrom: from,
          effectiveTo: to,
          sourceClauseRef: parsed.sourceClauseRef,
          monthConvention: parsed.monthConvention,
          minLockInMonths: parsed.minLockInMonths,
          noInterestBeforeMonths: parsed.noInterestBeforeMonths,
          penaltyRateReductionPct: parsed.penaltyRateReductionPct,
          elapsedRateScheduleJson: parsed.elapsedRateSchedule as Prisma.InputJsonValue,
          ...(parsed.proposalChart ? { proposalChartJson: parsed.proposalChart as Prisma.InputJsonValue } : {}),
          priorInterestRecoveryMode: parsed.priorInterestRecoveryMode,
          deceasedClaimPolicyJson: parsed.deceasedClaimPolicy as Prisma.InputJsonValue,
          maturityPolicyJson: parsed.maturityPolicy as Prisma.InputJsonValue,
          workbookReferenceNotes: parsed.workbookReferenceNotes ?? null,
          evidenceHash,
          returnReason: null,
          submittedAt: submitForReview ? new Date() : null,
        },
      });
    }

    const latest = await tx.nidhiClosurePolicyRevision.findFirst({
      where: { tenantId: actor.tenantId, appType: actor.appType, policyCode: parsed.policyCode },
      orderBy: { revisionNumber: 'desc' },
      select: { id: true, revisionNumber: true, approvedAt: true },
    });
    const created = await tx.nidhiClosurePolicyRevision.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        policyCode: parsed.policyCode,
        depositKind: parsed.depositKind,
        revisionNumber: (latest?.revisionNumber ?? 0) + 1,
        status: nextStatus,
        effectiveFrom: from,
        effectiveTo: to,
        sourceClauseRef: parsed.sourceClauseRef,
        monthConvention: parsed.monthConvention,
        minLockInMonths: parsed.minLockInMonths,
        noInterestBeforeMonths: parsed.noInterestBeforeMonths,
        penaltyRateReductionPct: parsed.penaltyRateReductionPct,
        elapsedRateScheduleJson: parsed.elapsedRateSchedule as Prisma.InputJsonValue,
          ...(parsed.proposalChart ? { proposalChartJson: parsed.proposalChart as Prisma.InputJsonValue } : {}),
        priorInterestRecoveryMode: parsed.priorInterestRecoveryMode,
        deceasedClaimPolicyJson: parsed.deceasedClaimPolicy as Prisma.InputJsonValue,
        maturityPolicyJson: parsed.maturityPolicy as Prisma.InputJsonValue,
        workbookReferenceNotes: parsed.workbookReferenceNotes ?? null,
        supersedesId: latest?.approvedAt ? latest.id : null,
        evidenceHash,
        makerId: actor.userId,
        submittedAt: submitForReview ? new Date() : null,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: submitForReview ? 'nidhi_closure_policy_submitted' : 'nidhi_closure_policy_draft_saved',
        entityType: 'nidhi_closure_policy',
        entityId: created.id,
        newValue: JSON.stringify({ policyCode: created.policyCode, depositKind: created.depositKind, revision: created.revisionNumber }),
      },
    });
    return created;
  });
}

export async function reviewPhase3ClosurePolicy(actor: NidhiPolicyActor, rawInput: unknown) {
  const input = z.object({
    closurePolicyId: nidhiReference,
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    reason: z.string().trim().min(3).max(500).optional(),
    businessDate: z.iso.date(),
  }).strict().parse(rawInput);

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, 'check');
    await lockSandboxLedger(tx, actor, 'check');
    const bDate = depositCalendarDay(input.businessDate);
    const rev = await tx.nidhiClosurePolicyRevision.findFirstOrThrow({
      where: { id: input.closurePolicyId, tenantId: actor.tenantId, appType: actor.appType, ...(bankSession() ? {branchId:actor.branchId} : {}) },
    });
    if (rev.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (rev.proposalChartJson && rev.branchId !== actor.branchId) throw new Error('NIDHI_CLOSURE_PROPOSAL_SCOPE_MISMATCH');
    if (rev.approvedAt || rev.status !== 'SUBMITTED') throw new Error('NIDHI_CLOSURE_POLICY_STATE');

    const now = new Date();
    if (input.action === 'RETURN' || input.action === 'REJECT') {
      if (!input.reason) throw new Error('NIDHI_REVIEW_REASON_REQUIRED');
      return tx.nidhiClosurePolicyRevision.update({
        where: { id: rev.id },
        data: {
          status: input.action === 'RETURN' ? 'RETURNED' : 'REJECTED',
          checkerId: actor.userId,
          reviewedAt: now,
          returnReason: input.reason,
        },
      });
    }

    if (bankSession() && !await tx.nidhiEncryptedEvidence.findFirst({where:{tenantId:actor.tenantId,
      appType:actor.appType,branchId:actor.branchId,category:'DOCUMENT',subjectRef:rev.policyCode,
      checksumSha256:rev.evidenceHash},select:{id:true}})) throw Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
    const chart = rev.proposalChartJson ? closureChartDraftSchema.parse(rev.proposalChartJson) : null;
    const valueDate = rev.effectiveFrom.toISOString().slice(0, 10);
    const rule = chart ? await resolveV2ClosureRule(tx, actor, valueDate, null, rev.sourceClauseRef) : null;
    let overrideIds: string[] | undefined;
    if (chart) {
      if (!rule) throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
      const exception = closureTermsMatchReviewedRule(rev, rule.parameters) ? null
        : await resolveApprovedFdClosureOverrides(tx, rev, valueDate, rule);
      const parameters = exception?.parameters ?? rule.parameters;
      if (!checkEquivalentClosureChart(chart, rev.elapsedRateScheduleJson, parameters, Math.max(...chart.rows.map(row => row.toMonths)))) {
        throw new Error('NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED');
      }
      overrideIds = exception?.overrideIds;
    }
    const isImmediate = rev.effectiveFrom <= bDate && rev.effectiveTo > bDate;
    if (isImmediate) {
      await tx.nidhiClosurePolicyRevision.updateMany({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          policyCode: rev.policyCode,
          ...(bankSession() ? {branchId:actor.branchId} : {}),
          ...(chart ? { branchId: actor.branchId, proposalChartJson: { not: Prisma.DbNull } } : { proposalChartJson: { equals: Prisma.DbNull } }),
          status: 'ACTIVE',
          id: { not: rev.id },
        },
        data: { status: 'SUPERSEDED' },
      });
    }

    const updated = await tx.nidhiClosurePolicyRevision.update({
      where: { id: rev.id },
      data: {
        status: isImmediate ? 'ACTIVE' : 'SCHEDULED_FUTURE',
        checkerId: actor.userId,
        reviewedAt: now,
        approvedAt: now,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_closure_policy_approved',
        entityType: 'nidhi_closure_policy',
        entityId: rev.id,
        newValue: JSON.stringify({ policyCode: rev.policyCode, depositKind: rev.depositKind, status: updated.status,
          ...(rule ? { regulatoryClosureEvidence: rule.evidence } : {}) }),
      },
    });
    if (overrideIds) await tx.auditLog.create({ data: {
      tenantId: actor.tenantId, userId: actor.userId, action: FD_CLOSURE_OVERRIDE_APPROVAL_ACTION,
      entityType: 'nidhi_closure_policy', entityId: rev.id,
      newValue: JSON.stringify({ appType: rev.appType, branchId: rev.branchId, overrideIds }),
    } });
    return updated;
  });
}

export async function simulateClosureCalculation(actor: NidhiPolicyActor, rawInput: unknown) {
  await assertPhase3Actor(prisma, actor, 'read');
  const p = z.object({
    closurePolicyId: nidhiReference,
    openedOn: z.iso.date(),
    closureDate: z.iso.date(),
    receivedPrincipal: nidhiMoney,
    scheduledPrincipal: nidhiMoney.optional(),
    interestAlreadyPaid: nidhiMoney.default('0.00'),
    isDeceasedClaim: z.boolean().default(false),
    claimantVerified: z.boolean().default(false),
    hasActiveLien: z.boolean().default(false),
    contractAnnualRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/).default('8.000000'),
  }).strict().parse(rawInput);

  const policy = await prisma.nidhiClosurePolicyRevision.findFirstOrThrow({
    where: { id: p.closurePolicyId, tenantId: actor.tenantId, appType: actor.appType },
  });
  if (policy.proposalChartJson && policy.branchId !== actor.branchId) throw new Error('NIDHI_CLOSURE_PROPOSAL_SCOPE_MISMATCH');
  if (policy.proposalChartJson) return { ...inspectClosureChartDraft(closureChartDraftSchema.parse(policy.proposalChartJson)), allowed: false, quoteOnly: true, outcome: 'NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED', netPayable: null };
  const elapsedMonths = wholeCalendarMonthsBetween(p.openedOn, p.closureDate);
  const days = Math.max(0, Math.round((depositCalendarDay(p.closureDate).getTime() - depositCalendarDay(p.openedOn).getTime()) / 86_400_000));
  const principal = new Dec(p.receivedPrincipal);
  const alreadyPaid = new Dec(p.interestAlreadyPaid);

  if (p.hasActiveLien) {
    return { allowed: false, outcome: 'BLOCKED_LIEN_ACTIVE', elapsedMonths, elapsedDays: days, eligibleRatePct: '0.000000', grossEarned: '0.00', recoverableExcessInterest: '0.00', netPayable: '0.00' };
  }
  if (policy.depositKind === 'RD' && p.scheduledPrincipal && new Dec(p.scheduledPrincipal).gt(principal)) {
    return { allowed: false, outcome: 'REJECTED_SCHEDULED_PRINCIPAL_INFLATION', elapsedMonths, elapsedDays: days, eligibleRatePct: '0.000000', grossEarned: '0.00', recoverableExcessInterest: '0.00', netPayable: '0.00' };
  }
  if (p.isDeceasedClaim) {
    if (!p.claimantVerified) {
      return { allowed: false, outcome: 'HOLD_CLAIMANT_UNVERIFIED', elapsedMonths, elapsedDays: days, eligibleRatePct: '0.000000', grossEarned: '0.00', recoverableExcessInterest: '0.00', netPayable: '0.00' };
    }
    const rate = new Dec(p.contractAnnualRatePct);
    const earned = principal.times(rate).div(100).times(days).div(365).toDecimalPlaces(2, Dec.ROUND_HALF_UP);
    const excess = Dec.max(0, alreadyPaid.minus(earned));
    const net = principal.plus(earned).minus(alreadyPaid);
    return {
      allowed: net.gte(0),
      outcome: 'APPROVED_DEATH_CLAIM_ELIGIBLE',
      elapsedMonths,
      elapsedDays: days,
      eligibleRatePct: rate.toFixed(6),
      grossEarned: earned.toFixed(2),
      recoverableExcessInterest: excess.toFixed(2),
      netPayable: net.toFixed(2),
    };
  }

  if (elapsedMonths < policy.minLockInMonths) {
    return { allowed: false, outcome: 'BLOCKED_LOCKIN_PERIOD', elapsedMonths, elapsedDays: days, eligibleRatePct: '0.000000', grossEarned: '0.00', recoverableExcessInterest: alreadyPaid.toFixed(2), netPayable: '0.00' };
  }
  let eligibleRate = new Dec(0);
  if (elapsedMonths >= policy.noInterestBeforeMonths) {
    const bands = Array.isArray(policy.elapsedRateScheduleJson)
      ? (policy.elapsedRateScheduleJson as Array<{ fromMonths: number; toMonths: number; annualRate: string }>)
      : [];
    const matched = bands.find((b) => b.fromMonths <= elapsedMonths && elapsedMonths <= b.toMonths);
    if (!matched) {
      return { allowed: false, outcome: 'HOLD_MISSING_ELAPSED_RATE_BAND', elapsedMonths, elapsedDays: days, eligibleRatePct: '0.000000', grossEarned: '0.00', recoverableExcessInterest: '0.00', netPayable: '0.00' };
    }
    eligibleRate = Dec.max(0, new Dec(matched.annualRate).minus(policy.penaltyRateReductionPct));
  }
  const earned = principal.times(eligibleRate).div(100).times(days).div(365).toDecimalPlaces(2, Dec.ROUND_HALF_UP);
  const excess = Dec.max(0, alreadyPaid.minus(earned));
  const net = principal.plus(earned).minus(alreadyPaid);
  return {
    allowed: excess.eq(0) && net.gte(0),
    outcome: excess.gt(0) ? 'REVIEW_REQUIRED_EXCESS_INTEREST_RECOVERY' : elapsedMonths < policy.noInterestBeforeMonths ? 'ELIGIBLE_ZERO_INTEREST_WINDOW' : 'QUOTED',
    elapsedMonths,
    elapsedDays: days,
    eligibleRatePct: eligibleRate.toFixed(6),
    grossEarned: earned.toFixed(2),
    recoverableExcessInterest: excess.toFixed(2),
    netPayable: Dec.max(0, net).toFixed(2),
  };
}

// ---------- Disclosures & Document Templates (P3-D / 09C) ----------

const disclosureTemplateInputSchema = z.object({
  id: nidhiReference.optional(),
  templateCode: nidhiReference,
  category: z.enum(['APPLICATION', 'TERMS', 'DISCLOSURES', 'RECEIPT', 'CERTIFICATE', 'PASSBOOK', 'ACKNOWLEDGEMENT', 'MATURITY_INSTRUCTION']),
  depositKind: z.enum(['FD', 'RD', 'ALL']),
  language: z.enum(['en', 'ta', 'hi', 'te', 'kn', 'ml']),
  effectiveFrom: z.iso.date(),
  effectiveTo: z.iso.date(),
  title: z.string().trim().min(3).max(191),
  regulatoryClauseRefs: z.array(z.string().trim().min(2).max(128)).min(1),
  requiredNotices: z.array(z.string().trim().min(3).max(300)).min(1),
  bodyMarkdown: z.string().min(20).max(12000),
  signatoryRule: z.enum(['SANDBOX_STAFF_ATTESTATION', 'DUAL_OFFICER_ATTESTATION']).default('SANDBOX_STAFF_ATTESTATION'),
  translationReviewedBy: z.string().trim().min(2).max(128).optional(),
  fallbackPolicy: z.enum(['BLOCK', 'EXPLICIT_CONFIRMED_FALLBACK']).default('EXPLICIT_CONFIRMED_FALLBACK'),
  evidenceHash: nidhiEvidenceHash.optional(),
}).strict().refine((v) => v.effectiveFrom < v.effectiveTo, { message: 'NIDHI_DISCLOSURE_WINDOW_INVALID' });

export async function saveOrSubmitDisclosureTemplate(
  actor: NidhiPolicyActor,
  rawInput: unknown,
  submitForReview: boolean,
) {
  const parsed = disclosureTemplateInputSchema.parse(rawInput);
  const bodyCheck = sanitizeAndValidateDisclosureBody({
    bodyMarkdown: parsed.bodyMarkdown,
    requiredNotices: parsed.requiredNotices,
    depositKind: parsed.depositKind,
  });
  if (!bodyCheck.valid) throw new Error(bodyCheck.code);
  if (submitForReview && parsed.language !== 'en' && !parsed.translationReviewedBy) {
    throw new Error('NIDHI_DISCLOSURE_TRANSLATION_REVIEW_REQUIRED');
  }

  const from = depositCalendarDay(parsed.effectiveFrom);
  const to = depositCalendarDay(parsed.effectiveTo);
  const evidenceHash = parsed.evidenceHash ?? canonicalHash({ ...parsed, tenantId: actor.tenantId });
  const nextStatus = submitForReview ? 'SUBMITTED' : 'DRAFT';

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, 'make');
    await lockSandboxLedger(tx, actor, 'make');

    if (parsed.id) {
      const existing = await tx.nidhiDisclosureTemplateRevision.findFirstOrThrow({
        where: { id: parsed.id, tenantId: actor.tenantId, appType: actor.appType },
      });
      if (existing.approvedAt || !['DRAFT', 'RETURNED'].includes(existing.status)) {
        throw new Error('NIDHI_DISCLOSURE_TEMPLATE_IMMUTABLE');
      }
      return tx.nidhiDisclosureTemplateRevision.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          effectiveFrom: from,
          effectiveTo: to,
          title: parsed.title,
          regulatoryClauseRefsJson: parsed.regulatoryClauseRefs as Prisma.InputJsonValue,
          requiredNoticesJson: parsed.requiredNotices as Prisma.InputJsonValue,
          bodyMarkdown: parsed.bodyMarkdown,
          mergeFieldsJson: bodyCheck.extractedTokens as Prisma.InputJsonValue,
          signatoryRule: parsed.signatoryRule,
          translationReviewedBy: parsed.translationReviewedBy ?? null,
          translationReviewedAt: parsed.translationReviewedBy ? new Date() : null,
          fallbackPolicy: parsed.fallbackPolicy,
          evidenceHash,
          returnReason: null,
          submittedAt: submitForReview ? new Date() : null,
        },
      });
    }

    const latest = await tx.nidhiDisclosureTemplateRevision.findFirst({
      where: { tenantId: actor.tenantId, appType: actor.appType, templateCode: parsed.templateCode, language: parsed.language },
      orderBy: { revisionNumber: 'desc' },
      select: { id: true, revisionNumber: true, approvedAt: true },
    });
    return tx.nidhiDisclosureTemplateRevision.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        templateCode: parsed.templateCode,
        category: parsed.category,
        depositKind: parsed.depositKind,
        language: parsed.language,
        revisionNumber: (latest?.revisionNumber ?? 0) + 1,
        status: nextStatus,
        effectiveFrom: from,
        effectiveTo: to,
        title: parsed.title,
        regulatoryClauseRefsJson: parsed.regulatoryClauseRefs as Prisma.InputJsonValue,
        requiredNoticesJson: parsed.requiredNotices as Prisma.InputJsonValue,
        bodyMarkdown: parsed.bodyMarkdown,
        mergeFieldsJson: bodyCheck.extractedTokens as Prisma.InputJsonValue,
        signatoryRule: parsed.signatoryRule,
        translationReviewedBy: parsed.translationReviewedBy ?? null,
        translationReviewedAt: parsed.translationReviewedBy ? new Date() : null,
        fallbackPolicy: parsed.fallbackPolicy,
        supersedesId: latest?.approvedAt ? latest.id : null,
        evidenceHash,
        makerId: actor.userId,
        submittedAt: submitForReview ? new Date() : null,
      },
    });
  });
}

export async function reviewPhase3DisclosureTemplate(actor: NidhiPolicyActor, rawInput: unknown) {
  const input = z.object({
    templateId: nidhiReference,
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    reason: z.string().trim().min(3).max(500).optional(),
    businessDate: z.iso.date(),
  }).strict().parse(rawInput);

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, 'check');
    await lockSandboxLedger(tx, actor, 'check');
    const bDate = depositCalendarDay(input.businessDate);
    const tpl = await tx.nidhiDisclosureTemplateRevision.findFirstOrThrow({
      where: { id: input.templateId, tenantId: actor.tenantId, appType: actor.appType },
    });
    if (tpl.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (tpl.approvedAt || tpl.status !== 'SUBMITTED') throw new Error('NIDHI_DISCLOSURE_TEMPLATE_STATE');

    const now = new Date();
    if (input.action === 'RETURN' || input.action === 'REJECT') {
      if (!input.reason) throw new Error('NIDHI_REVIEW_REASON_REQUIRED');
      return tx.nidhiDisclosureTemplateRevision.update({
        where: { id: tpl.id },
        data: {
          status: input.action === 'RETURN' ? 'RETURNED' : 'REJECTED',
          checkerId: actor.userId,
          reviewedAt: now,
          returnReason: input.reason,
        },
      });
    }

    const isImmediate = tpl.effectiveFrom <= bDate && tpl.effectiveTo > bDate;
    if (isImmediate) {
      await tx.nidhiDisclosureTemplateRevision.updateMany({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          templateCode: tpl.templateCode,
          language: tpl.language,
          status: 'ACTIVE',
          id: { not: tpl.id },
        },
        data: { status: 'SUPERSEDED' },
      });
    }

    return tx.nidhiDisclosureTemplateRevision.update({
      where: { id: tpl.id },
      data: {
        status: isImmediate ? 'ACTIVE' : 'SCHEDULED_FUTURE',
        checkerId: actor.userId,
        reviewedAt: now,
        approvedAt: now,
      },
    });
  });
}

export async function previewOrRecordMemberDisclosureAcceptance(
  actor: NidhiPolicyActor,
  rawInput: unknown,
  persist: boolean,
) {
  const input = z.object({
    templateRevisionId: nidhiReference,
    applicationKey: nidhiReference,
    accountId: nidhiReference.optional(),
    memberProfileId: nidhiReference,
    quoteHash: nidhiEvidenceHash,
    language: z.enum(['en', 'ta', 'hi', 'te', 'kn', 'ml']).default('en'),
    fallbackConfirmed: z.boolean().default(false),
    consentMethod: z.enum(['IN_PERSON_SIGNED', 'PORTAL_OTP', 'BRANCH_WITNESSED']).default('IN_PERSON_SIGNED'),
    principalAmount: nidhiMoney.default('50000.00'),
    annualRatePct: z.string().default('8.00'),
    tenureMonths: z.number().int().min(1).max(120).default(12),
    openedOn: z.iso.date().default('2026-12-16'),
    maturityDate: z.iso.date().default('2027-12-16'),
    grossInterest: nidhiMoney.default('4000.00'),
    productCode: z.string().default('FD-GEN'),
    versionCode: z.string().default('V1'),
    evidenceArtifactId: nidhiReference.optional(),
  }).strict().parse(rawInput);

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, persist ? 'make' : 'read');
    const [tpl, member, appl, branch] = await Promise.all([
      tx.nidhiDisclosureTemplateRevision.findFirstOrThrow({
        where: { id: input.templateRevisionId, tenantId: actor.tenantId, appType: actor.appType },
      }),
      tx.nidhiMemberProfile.findFirstOrThrow({
        where: { id: input.memberProfileId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
        include: { customer: { select: { name: true, pan: true } } },
      }),
      tx.nidhiCompanyApplicabilityProfile.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } },
        orderBy: { revision: 'desc' },
        select: { legalName: true },
      }),
      tx.branch.findUnique({ where: { id: actor.branchId }, select: { name: true } }),
    ]);

    if (tpl.language !== input.language && !input.fallbackConfirmed) {
      throw new Error('NIDHI_DISCLOSURE_LANGUAGE_FALLBACK_CONFIRM_REQUIRED');
    }

    const matPayout = new Dec(input.principalAmount).plus(input.grossInterest).toFixed(2);
    const { renderedText, renderedDigest } = renderDisclosureDocument(tpl.bodyMarkdown, {
      companyLegalName: appl?.legalName ?? 'NidhiCore Sandbox Company',
      registrationNumber: 'NIDHI-SANDBOX',
      branchName: branch?.name ?? actor.branchId,
      memberNumber: member.memberNumber,
      memberName: member.customer.name,
      maskedPan: maskPanDisplay(member.customer.pan),
      accountNumber: input.accountId ?? input.applicationKey,
      depositKind: tpl.depositKind,
      productCode: input.productCode,
      versionCode: input.versionCode,
      principalAmount: input.principalAmount,
      annualRatePct: input.annualRatePct,
      tenureMonths: String(input.tenureMonths),
      openedOn: input.openedOn,
      maturityDate: input.maturityDate,
      grossInterest: input.grossInterest,
      maturityPayout: matPayout,
      calculationMethod: 'SIMPLE_ACTUAL_365',
      payoutFrequency: 'MATURITY',
      taxPolicyRef: 'APPROVED_TAX_POLICY',
      closurePolicyRef: 'RULE_13_6_CLOSURE_POLICY',
      minLockInMonths: '3',
      noInterestBeforeMonths: '6',
      penaltyRateReductionPct: '2.00',
      sandboxNotice: 'DEMO / NOT FOR FINANCIAL USE',
    });

    if (!persist) {
      return { renderedText, renderedDigest, templateRevisionId: tpl.id, templateLanguage: tpl.language, revisionNumber: tpl.revisionNumber };
    }
    if (!tpl.approvedAt) throw new Error('NIDHI_DISCLOSURE_APPROVED_TEMPLATE_REQUIRED');

    // Invalidate older VALID acceptances on this applicationKey with different quoteHash or digest
    await tx.nidhiMemberDocumentAcceptance.updateMany({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        applicationKey: input.applicationKey,
        status: 'VALID',
        NOT: { AND: [{ quoteHash: input.quoteHash }, { renderedDigest }] },
      },
      data: { status: 'STALE' },
    });

    return tx.nidhiMemberDocumentAcceptance.upsert({
      where: {
        tenantId_appType_branchId_applicationKey_quoteHash_renderedDigest: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          applicationKey: input.applicationKey,
          quoteHash: input.quoteHash,
          renderedDigest,
        },
      },
      create: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        applicationKey: input.applicationKey,
        accountId: input.accountId ?? null,
        memberProfileId: member.id,
        templateRevisionId: tpl.id,
        language: tpl.language,
        fallbackConfirmed: input.fallbackConfirmed,
        quoteHash: input.quoteHash,
        renderedDocumentText: renderedText,
        renderedDigest,
        consentMethod: input.consentMethod,
        evidenceArtifactId: input.evidenceArtifactId ?? null,
        status: 'VALID',
        acceptedByActorId: actor.userId,
      },
      update: { status: 'VALID' },
    });
  });
}

// ---------- Non-Destructive Legacy Policy Reference Migration (P3-E / J6) ----------

export async function runPhase3LegacyPolicyMigration(
  actor: NidhiPolicyActor,
  rawInput: unknown,
) {
  const input = z.object({
    batchRef: nidhiReference,
    mode: z.enum(['DRY_RUN', 'APPLY']).default('DRY_RUN'),
  }).strict().parse(rawInput);

  return runNidhiLedgerTransaction(async (tx) => {
    await assertPhase3Actor(tx, actor, input.mode === 'APPLY' ? 'check' : 'make');
    await lockSandboxLedger(tx, actor, input.mode === 'APPLY' ? 'check' : 'make');

    const existing = await tx.nidhiDepositMigrationBatch.findUnique({
      where: {
        tenantId_appType_branchId_batchRef: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          batchRef: input.batchRef,
        },
      },
    });
    if (existing && existing.status === 'APPLIED') {
      return { batch: existing, replayed: true };
    }

    const [productVersions, activeClosureFd, activeClosureRd, activeTax, activeDisc] = await Promise.all([
      tx.nidhiDepositProductVersion.findMany({
        where: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
        include: { product: true },
      }),
      tx.nidhiClosurePolicyRevision.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, depositKind: 'FD', approvedAt: { not: null },
          proposalChartJson: { equals: Prisma.DbNull } },
        orderBy: { revisionNumber: 'desc' },
      }),
      tx.nidhiClosurePolicyRevision.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, depositKind: 'RD', approvedAt: { not: null },
          proposalChartJson: { equals: Prisma.DbNull } },
        orderBy: { revisionNumber: 'desc' },
      }),
      tx.nidhiWithholdingPolicy.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } },
        orderBy: { appliesFrom: 'desc' },
      }),
      tx.nidhiDisclosureTemplateRevision.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, category: 'DISCLOSURES', approvedAt: { not: null } },
        orderBy: { revisionNumber: 'desc' },
      }),
    ]);

    const mappings: Array<{ versionId: string; code: string; status: string; targetRefs: Record<string, string | null> }> = [];
    const quarantined: Array<{ versionId: string; code: string; reason: string }> = [];

    for (const v of productVersions) {
      const terms = (v.terms ?? {}) as Record<string, unknown>;
      const hasPlaceholder =
        terms.closurePolicyRef === 'cls-rule-13-6' ||
        terms.taxPolicyRef === 'tax-policy-v1' ||
        terms.disclosureVersionRef === 'disc-v1';
      if (!hasPlaceholder) {
        mappings.push({
          versionId: v.id,
          code: `${v.product.code}:${v.versionCode}`,
          status: 'ALREADY_MAPPED',
          targetRefs: {
            closurePolicyRef: String(terms.closurePolicyRef ?? ''),
            taxPolicyRef: String(terms.taxPolicyRef ?? ''),
            disclosureVersionRef: String(terms.disclosureVersionRef ?? ''),
          },
        });
        continue;
      }

      const targetClosure = v.product.kind === 'RD' ? activeClosureRd : activeClosureFd;
      if (!targetClosure || !activeTax || !activeDisc) {
        quarantined.push({
          versionId: v.id,
          code: `${v.product.code}:${v.versionCode}`,
          reason: `Unresolved placeholder migration target (${!targetClosure ? 'closure' : !activeTax ? 'tax' : 'disclosure'} policy missing approval); original historical version preserved untouched.`,
        });
        continue;
      }

      mappings.push({
        versionId: v.id,
        code: `${v.product.code}:${v.versionCode}`,
        status: input.mode === 'APPLY' ? 'MIGRATION_ANNOTATED_NON_DESTRUCTIVE' : 'READY_FOR_NON_DESTRUCTIVE_MAP',
        targetRefs: {
          closurePolicyRef: targetClosure.policyCode,
          taxPolicyRef: activeTax.policyCode,
          disclosureVersionRef: activeDisc.templateCode,
        },
      });
    }

    const payloadJson = {
      dryRunReport: mappings,
      rollbackPlan: 'Non-destructive Phase 3 annotation migration: existing approved NidhiDepositProductVersion JSON, Member, Nominee, ShareAllotment (15 shares), Certificate, and Journal entries are NEVER overwritten or mutated.',
    };
    const fileHash = canonicalHash({ mappings, quarantined });

    if (input.mode === 'APPLY') {
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_phase3_legacy_migration_applied',
          entityType: 'nidhi_deposit_migration_batch',
          entityId: input.batchRef,
          newValue: JSON.stringify({ matched: mappings.length, quarantined: quarantined.length }),
        },
      });
    }

    const saved = existing
      ? await tx.nidhiDepositMigrationBatch.update({
          where: { id: existing.id },
          data: {
            fileHash,
            status: input.mode === 'APPLY' ? 'APPLIED' : 'DRY_RUN',
            totalRows: productVersions.length,
            matchedRows: mappings.length,
            quarantinedRows: quarantined.length,
            payloadJson: payloadJson as Prisma.InputJsonValue,
            exceptionsJson: quarantined as Prisma.InputJsonValue,
            ...(input.mode === 'APPLY' ? { checkerId: actor.userId, approvedAt: new Date(), appliedAt: new Date() } : {}),
          },
        })
      : await tx.nidhiDepositMigrationBatch.create({
          data: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            branchId: actor.branchId,
            batchRef: input.batchRef,
            fileHash,
            status: input.mode === 'APPLY' ? 'APPLIED' : 'DRY_RUN',
            totalRows: productVersions.length,
            matchedRows: mappings.length,
            quarantinedRows: quarantined.length,
            payloadJson: payloadJson as Prisma.InputJsonValue,
            exceptionsJson: quarantined as Prisma.InputJsonValue,
            makerId: actor.userId,
            ...(input.mode === 'APPLY' ? { checkerId: actor.userId, approvedAt: new Date(), appliedAt: new Date() } : {}),
          },
        });

    return { batch: saved, replayed: false };
  });
}

// ---------- Centralized Action Dispatcher (/api/nidhi/customer/phase3) ----------

export async function dispatchPhase3Action(
  actor: NidhiPolicyActor,
  body: Record<string, unknown>,
) {
  const action = String(body.action ?? '').trim();
  switch (action) {
    // P3-A Limits
    case 'saveDepositPolicyDraft': {
      const payload = (body.payload ?? {}) as Parameters<typeof saveDepositPolicyRevisionDraft>[1] & {
        companyExposureIncludePending?: boolean;
        minimumSavingsMonths?: number;
        savingsMaxRate?: string;
        externalRateSourceRef?: string;
        mortgageLinkedRdExceptionRef?: string;
      };
      const extra = {
        companyExposureIncludePending: payload.companyExposureIncludePending ?? true,
        minimumSavingsMonths: payload.minimumSavingsMonths,
        savingsMaxRate: payload.savingsMaxRate,
        externalRateSourceRef: payload.externalRateSourceRef,
        mortgageLinkedRdExceptionRef: payload.mortgageLinkedRdExceptionRef,
      };
      const baseInput = {
        ...(payload.revisionId ? { revisionId: payload.revisionId } : {}),
        policyVersionId: payload.policyVersionId,
        effectiveFrom: payload.effectiveFrom,
        effectiveTo: payload.effectiveTo,
        minimumFdMonths: payload.minimumFdMonths,
        minimumRdMonths: payload.minimumRdMonths,
        maximumMonths: payload.maximumMonths,
        maximumRate: payload.maximumRate,
        maximumDepositLiability: payload.maximumDepositLiability,
        ...(payload.branchAllocations ? { branchAllocations: payload.branchAllocations } : {}),
        ...(payload.notes ? { notes: payload.notes } : {}),
        ...(payload.evidenceHash ? { evidenceHash: payload.evidenceHash } : {}),
      };
      const rev = await saveDepositPolicyRevisionDraft(actor, baseInput);
      return prisma.nidhiDepositPolicyRevision.update({
        where: { id: rev.id },
        data: {
          companyExposureIncludePending: extra.companyExposureIncludePending,
          ...(extra.minimumSavingsMonths !== undefined ? { minimumSavingsMonths: extra.minimumSavingsMonths } : {}),
          ...(extra.savingsMaxRate ? { savingsMaxRate: extra.savingsMaxRate } : {}),
          ...(extra.externalRateSourceRef ? { externalRateSourceRef: extra.externalRateSourceRef } : {}),
          ...(extra.mortgageLinkedRdExceptionRef ? { mortgageLinkedRdExceptionRef: extra.mortgageLinkedRdExceptionRef } : {}),
        },
      });
    }
    case 'submitDepositPolicy': {
      const revisionId = String(body.revisionId ?? '');
      const latestApp = await prisma.nidhiCompanyApplicabilityProfile.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } },
        orderBy: { revision: 'desc' },
        select: { externalRateSourceRef: true, externalDepositRateCapPct: true, externalRateEffectiveTo: true },
      });
      if (!latestApp?.externalRateSourceRef || !latestApp?.externalDepositRateCapPct) {
        throw new Error('NIDHI_DEPOSIT_RATE_SOURCE_UNRESOLVED');
      }
      if (latestApp.externalRateEffectiveTo) {
        const rev = await prisma.nidhiDepositPolicyRevision.findFirst({
          where: { id: revisionId, tenantId: actor.tenantId, appType: actor.appType },
          select: { effectiveFrom: true },
        });
        if (rev && latestApp.externalRateEffectiveTo < rev.effectiveFrom) {
          throw new Error('NIDHI_DEPOSIT_RATE_SOURCE_UNRESOLVED');
        }
      }
      return submitDepositPolicyRevision(actor, revisionId);
    }
    case 'reviewDepositPolicy':
      return reviewDepositPolicyRevision(actor, {
        revisionId: String(body.revisionId ?? ''),
        action: String(body.decision ?? 'APPROVE') as 'APPROVE' | 'RETURN' | 'REJECT',
        reason: typeof body.reason === 'string' ? body.reason : undefined,
        businessDate: String(body.businessDate ?? formatBusinessDate(new Date())),
      });
    case 'syncDepositPolicyCutoff':
      return runNidhiLedgerTransaction(async (tx) => {
        await assertPhase3Actor(tx, actor, 'read');
        await syncEffectivePolicyRevisionToLimitsInTx(tx, actor, String(body.businessDate ?? formatBusinessDate(new Date())));
        return { synced: true };
      });
    // P3-B Withholding Tax
    case 'saveTaxPolicyDraft':
      return saveOrSubmitTaxPolicy(actor, body.payload, false);
    case 'submitTaxPolicy':
      return saveOrSubmitTaxPolicy(actor, body.payload, true);
    case 'reviewTaxPolicy':
      return reviewPhase3TaxPolicy(actor, body.payload);
    case 'simulateTaxCalculation':
      return recordOrSimulateTaxableEvent(actor, body.payload, false);
    case 'bookTaxableEvent':
      return recordOrSimulateTaxableEvent(actor, body.payload, true);
    case 'manageTaxExemption':
      return proposeAndReviewTaxExemption(actor, body.payload);
    case 'manageTaxControl':
      return proposeAndReviewTaxRemittanceOrAdjustment(actor, body.payload);
    // P3-C Closure & Maturity
    case 'saveClosurePolicyDraft':
      return saveOrSubmitClosurePolicy(actor, body.payload, false);
    case 'submitClosurePolicy':
      return saveOrSubmitClosurePolicy(actor, body.payload, true);
    case 'reviewClosurePolicy':
      return reviewPhase3ClosurePolicy(actor, body.payload);
    case 'simulateClosureCalculation':
      return simulateClosureCalculation(actor, body.payload);
    case 'quoteSettlementHandoff':
      return quoteNidhiSettlement(actor, body.payload as Parameters<typeof quoteNidhiSettlement>[1]);
    // P3-D Disclosures & Documents
    case 'saveDisclosureTemplateDraft':
      return saveOrSubmitDisclosureTemplate(actor, body.payload, false);
    case 'submitDisclosureTemplate':
      return saveOrSubmitDisclosureTemplate(actor, body.payload, true);
    case 'reviewDisclosureTemplate':
      return reviewPhase3DisclosureTemplate(actor, body.payload);
    case 'previewDisclosureTemplate':
      return previewOrRecordMemberDisclosureAcceptance(actor, body.payload, false);
    case 'recordMemberDisclosureAcceptance':
      return previewOrRecordMemberDisclosureAcceptance(actor, body.payload, true);
    case 'manageCertificate':
      return issueOrReprintFdCertificate(actor, body.payload as Parameters<typeof issueOrReprintFdCertificate>[1]);
    // P3-E Migration
    case 'runLegacyMigration':
      return runPhase3LegacyPolicyMigration(actor, body.payload);
    default:
      throw new Error('NIDHI_PHASE3_ACTION_INVALID');
  }
}
