import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { enforceCompanyPolicy } from './companyProductPolicy';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { DepositDecimal } from './deposits/terms';
import { nidhiLoanCalculationV2Schema, nidhiLoanV2AllocationOrder, type NidhiLoanCalculationV2Terms } from './lendingCalculationV2';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import prisma from '@/lib/db';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import { NIDHI_APP_TYPE } from './edition';
import type { NidhiPolicyActor } from './policyStore';
import { depositCalendarDay } from './deposits/calculation';
import {
  checkEffectiveWindowOverlap,
  loanSchemeInputSchema,
} from './deposits/productLifecycleRules';
import { validateCompanyPolicyAgainstStatutoryBounds } from './regulatory/bundleService';
import { requireV2LoanOrigination, reviewV2LoanSchemeEconomics } from './loanV2Contract';

type Actor = NidhiPolicyActor;
const LOAN_SCHEME_ENTITY = 'nidhi_loan_scheme';
const LOAN_RETIRE_ENTITY = 'nidhi_loan_scheme_retire';
const LOAN_SCHEME_GROUP = 'nidhi_loan_schemes';

export type StoredLoanScheme = z.infer<typeof loanSchemeInputSchema> & {
  id: string;
  approvalId: string;
  approvedAt: string;
  retiredAt: string | null;
};

export interface CanonicalLoanSchemeRevision {
  id: string;
  schemeCode: string;
  name: string;
  revisionNumber: number;
  lendingTermsId: string;
  collateralClass: string;
  status: string;
  effectiveFrom: string;
  effectiveTo: string;
  minPrincipal: string;
  maxPrincipal: string;
  minTenureMonths: number;
  maxTenureMonths: number;
  annualRatePct: string;
  pricingMethod: string;
  calculationTerms?: NidhiLoanCalculationV2Terms | null;
  maxLtvPct: string;
  repaymentFrequency: string;
  allocationOrder: string[];
  disclosureTemplateId: string | null;
  branchId: string | null;
  makerId: string;
  checkerId: string | null;
  approvedAt: string | null;
  retiredAt: string | null;
}

export async function listAllLoanSchemeRevisions(
  tenantId: string,
  branchId?: string | null,
): Promise<CanonicalLoanSchemeRevision[]> {
  const rows = await prisma.nidhiLoanSchemeVersion.findMany({
    where: {
      tenantId,
      appType: NIDHI_APP_TYPE,
      ...(branchId ? { OR: [{ branchId }, { branchId: null }] } : {}),
    },
    orderBy: [{ schemeCode: 'asc' }, { revisionNumber: 'desc' }],
  });
  return rows.map((r) => ({
    id: r.id,
    schemeCode: r.schemeCode,
    name: r.name,
    revisionNumber: r.revisionNumber,
    lendingTermsId: r.lendingTermsId,
    collateralClass: r.collateralClass,
    status: r.status,
    effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10),
    effectiveTo: r.effectiveTo.toISOString().slice(0, 10),
    minPrincipal: r.minPrincipal.toFixed(2),
    maxPrincipal: r.maxPrincipal.toFixed(2),
    minTenureMonths: r.minTenureMonths,
    maxTenureMonths: r.maxTenureMonths,
    annualRatePct: r.annualRatePct.toFixed(r.calculationTermsJson ? 6 : 2),
    pricingMethod: r.pricingMethod,
    calculationTerms: r.calculationTermsJson ? nidhiLoanCalculationV2Schema.parse(r.calculationTermsJson) : null,
    maxLtvPct: r.maxLtvPct.toFixed(2),
    repaymentFrequency: r.repaymentFrequency,
    allocationOrder: Array.isArray(r.allocationOrderJson) ? r.allocationOrderJson.map(String) : ['CHARGES', 'INTEREST', 'PRINCIPAL'],
    disclosureTemplateId: r.disclosureTemplateId,
    branchId: r.branchId,
    makerId: r.makerId,
    checkerId: r.checkerId,
    approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
    retiredAt: r.retiredAt ? r.retiredAt.toISOString() : null,
  }));
}

export async function listApprovedLoanSchemes(tenantId: string): Promise<StoredLoanScheme[]> {
  const [rows, retirements] = await Promise.all([
    prisma.appSetting.findMany({
      where: { tenantId, group: LOAN_SCHEME_GROUP },
      orderBy: { key: 'asc' },
    }),
    prisma.accountingApproval.findMany({
      where: { tenantId, entityType: LOAN_RETIRE_ENTITY, status: 'approved' },
      select: { entityId: true, reviewedAt: true },
    }),
  ]);
  const retiredMap = new Map(retirements.map((r) => [r.entityId, r.reviewedAt?.toISOString() ?? null]));
  const result: StoredLoanScheme[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.value) as StoredLoanScheme;
      result.push({
        ...parsed,
        retiredAt: retiredMap.get(parsed.id) ?? null,
      });
    } catch {}
  }
  return result;
}

export const canonicalLoanSchemeDraftSchema = z
  .object({
    schemeCode: nidhiReference,
    name: z.string().trim().min(2).max(160),
    lendingTermsId: nidhiReference,
    collateralClass: z.enum(['GOLD', 'PROPERTY', 'FD_LIEN']),
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date(),
    minPrincipal: nidhiMoney,
    maxPrincipal: nidhiMoney,
    minTenureMonths: z.number().int().positive().max(120),
    maxTenureMonths: z.number().int().positive().max(120),
    annualRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
    pricingMethod: z.enum(['REDUCING_BALANCE_EQUAL_MONTH', 'REDUCING_BALANCE_V2']).default('REDUCING_BALANCE_EQUAL_MONTH'),
    calculationTerms: nidhiLoanCalculationV2Schema.optional(),
    maxLtvPct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
    repaymentFrequency: z.enum(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUALLY']).default('MONTHLY'),
    allocationOrder: z.array(z.enum(['CHARGES', 'INTEREST', 'PRINCIPAL'])).min(1).default(['CHARGES', 'INTEREST', 'PRINCIPAL']),
    disclosureTemplateId: nidhiReference.optional(),
    evidenceHash: nidhiEvidenceHash,
  })
  .strict().superRefine((terms, ctx) => {
    const v2 = terms.pricingMethod === 'REDUCING_BALANCE_V2';
    if (v2 !== Boolean(terms.calculationTerms) ||
        (v2 ? terms.calculationTerms?.repaymentFrequency !== terms.repaymentFrequency : terms.repaymentFrequency !== 'MONTHLY')) {
      ctx.addIssue({ code: 'custom', path: ['pricingMethod'], message: 'NIDHI_LOAN_SCHEME_CALCULATION_INVALID' });
    }
    if (v2 && !nidhiLoanV2AllocationOrder.safeParse(terms.allocationOrder).success) {
      ctx.addIssue({ code: 'custom', path: ['allocationOrder'], message: 'NIDHI_LOAN_SCHEME_ALLOCATION_INVALID' });
    }
  });

export async function saveCanonicalLoanSchemeDraft(
  actor: Actor,
  input: z.input<typeof canonicalLoanSchemeDraftSchema>,
): Promise<CanonicalLoanSchemeRevision> {
  const parsed = canonicalLoanSchemeDraftSchema.parse(input);
  if (/^(.)\1{63}$/.test(parsed.evidenceHash)) {
    throw new Error('NIDHI_FABRICATED_EVIDENCE_HASH_DENIED');
  }
  if (parsed.effectiveTo <= parsed.effectiveFrom) {
    throw new Error('NIDHI_LOAN_SCHEME_WINDOW_INVALID');
  }
  if ((parsed.calculationTerms ? new DepositDecimal(parsed.minPrincipal).lte(0) || new DepositDecimal(parsed.minPrincipal).gt(parsed.maxPrincipal) : Number(parsed.minPrincipal) > Number(parsed.maxPrincipal)) || parsed.minTenureMonths > parsed.maxTenureMonths) {
    throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const terms = await tx.nidhiLendingPolicyTerms.findFirst({
      where: {
        id: parsed.lendingTermsId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        approvedAt: { not: null },
      },
    });
    if (!terms) throw new Error('NIDHI_LENDING_TERMS_AND_COLLATERAL_APPROVAL_REQUIRED');
    if (terms.collateralClass !== parsed.collateralClass) {
      throw new Error('NIDHI_LOAN_SCHEME_COLLATERAL_CLASS_MISMATCH');
    }
    if (!parsed.calculationTerms && (Number(parsed.maxLtvPct) > Number(terms.maxLtvPct) || parsed.maxTenureMonths > terms.maxTenureMonths)) {
      throw new Error('NIDHI_LOAN_SCHEME_EXCEEDS_TERMS_BOUNDS');
    }
    const bounds = validateCompanyPolicyAgainstStatutoryBounds({
      goldMaxLtvPct: parsed.collateralClass === 'GOLD' ? parsed.maxLtvPct : null,
      goldMaxTenureMonths: parsed.collateralClass === 'GOLD' ? parsed.maxTenureMonths : null,
      propertyMaxLtvPct: parsed.collateralClass === 'PROPERTY' ? parsed.maxLtvPct : null,
      propertyMaxTenureMonths: parsed.collateralClass === 'PROPERTY' ? parsed.maxTenureMonths : null,
    });
    if (!parsed.calculationTerms && !bounds.valid) throw new Error(bounds.code);

    const latest = await tx.nidhiLoanSchemeVersion.findFirst({
      where: { tenantId: actor.tenantId, appType: actor.appType, schemeCode: parsed.schemeCode },
      orderBy: { revisionNumber: 'desc' },
    });
    const rev = (latest?.revisionNumber ?? 0) + 1;
    const created = await tx.nidhiLoanSchemeVersion.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        schemeCode: parsed.schemeCode,
        name: parsed.name,
        revisionNumber: rev,
        lendingTermsId: terms.id,
        collateralClass: parsed.collateralClass,
        status: 'DRAFT',
        effectiveFrom: depositCalendarDay(parsed.effectiveFrom),
        effectiveTo: depositCalendarDay(parsed.effectiveTo),
        minPrincipal: parsed.minPrincipal,
        maxPrincipal: parsed.maxPrincipal,
        minTenureMonths: parsed.minTenureMonths,
        maxTenureMonths: parsed.maxTenureMonths,
        annualRatePct: parsed.annualRatePct,
        pricingMethod: parsed.pricingMethod,
        ...(parsed.calculationTerms ? { calculationTermsJson: parsed.calculationTerms as Prisma.InputJsonValue } : {}),
        maxLtvPct: parsed.maxLtvPct,
        repaymentFrequency: parsed.repaymentFrequency,
        allocationOrderJson: parsed.allocationOrder,
        disclosureTemplateId: parsed.disclosureTemplateId ?? null,
        evidenceHash: parsed.evidenceHash.toLowerCase(),
        makerId: actor.userId,
      },
    });
    return {
      id: created.id,
      schemeCode: created.schemeCode,
      name: created.name,
      revisionNumber: created.revisionNumber,
      lendingTermsId: created.lendingTermsId,
      collateralClass: created.collateralClass,
      status: created.status,
      effectiveFrom: created.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: created.effectiveTo.toISOString().slice(0, 10),
      minPrincipal: created.minPrincipal.toFixed(2),
      maxPrincipal: created.maxPrincipal.toFixed(2),
      minTenureMonths: created.minTenureMonths,
      maxTenureMonths: created.maxTenureMonths,
      annualRatePct: created.annualRatePct.toFixed(created.calculationTermsJson ? 6 : 2),
      pricingMethod: created.pricingMethod,
      calculationTerms: parsed.calculationTerms ?? null,
      maxLtvPct: created.maxLtvPct.toFixed(2),
      repaymentFrequency: created.repaymentFrequency,
      allocationOrder: parsed.allocationOrder,
      disclosureTemplateId: created.disclosureTemplateId,
      branchId: created.branchId,
      makerId: created.makerId,
      checkerId: created.checkerId,
      approvedAt: null,
      retiredAt: null,
    };
  });
}

export async function reviewCanonicalLoanScheme(
  actor: Actor,
  input: { schemeVersionId: string; decision: 'SUBMIT' | 'APPROVE' | 'RETURN' | 'REJECT' | 'RETIRE'; reason?: string },
) {
  const id = nidhiReference.parse(input.schemeVersionId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, input.decision === 'SUBMIT' ? 'make' : 'check');
    const row = await tx.nidhiLoanSchemeVersion.findFirst({
      where: { id, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
    });
    if (!row) throw new Error('NIDHI_LOAN_SCHEME_NOT_FOUND');

    if (input.decision === 'SUBMIT') {
      if (row.approvedAt) throw new Error('NIDHI_LOAN_SCHEME_ALREADY_APPROVED');
      if (row.calculationTermsJson && (row.makerId !== actor.userId || !['DRAFT','RETURNED'].includes(row.status))) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
      const updated = await tx.nidhiLoanSchemeVersion.update({
        where: { id: row.id },
        data: { status: 'SUBMITTED' },
      });
      return { id: updated.id, status: updated.status };
    }
    if (input.decision === 'RETIRE') {
      if (!row.approvedAt) throw new Error('NIDHI_LOAN_SCHEME_NOT_APPROVED');
      const retired = await tx.nidhiLoanSchemeVersion.update({
        where: { id: row.id },
        data: { status: 'RETIRED', retiredAt: new Date() },
      });
      return { id: retired.id, status: retired.status };
    }

    if (row.approvedAt) throw new Error('NIDHI_LOAN_SCHEME_ALREADY_APPROVED');
    if (row.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (row.status !== 'SUBMITTED') throw new Error('NIDHI_LOAN_SCHEME_NOT_SUBMITTED');

    if (input.decision === 'RETURN' || input.decision === 'REJECT') {
      if (!input.reason?.trim()) throw new Error('NIDHI_RETURN_REASON_REQUIRED');
      const decided = await tx.nidhiLoanSchemeVersion.update({
        where: { id: row.id },
        data: { status: input.decision === 'RETURN' ? 'RETURNED' : 'REJECTED', checkerId: actor.userId },
      });
      return { id: decided.id, status: decided.status };
    }

    if (bankSession() && !await tx.nidhiEncryptedEvidence.findFirst({where:{tenantId:actor.tenantId,
      appType:actor.appType,branchId:actor.branchId,category:'DOCUMENT',subjectRef:row.schemeCode,
      checksumSha256:row.evidenceHash},select:{id:true}})) throw Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
    if (bankSession() && row.pricingMethod !== 'REDUCING_BALANCE_V2') throw Error('NIDHI_LOAN_V2_SCHEME_REQUIRED');
    if (row.pricingMethod === 'REDUCING_BALANCE_V2' || row.calculationTermsJson !== null) {
      if (!nidhiLoanCalculationV2Schema.safeParse(row.calculationTermsJson).data?.servicing) {
        throw new Error('NIDHI_LOAN_V2_SERVICING_REVIEW_REQUIRED');
      }
      await requireV2LoanOrigination(tx, actor);
      await reviewV2LoanSchemeEconomics(tx, actor, row, row.effectiveFrom.toISOString().slice(0, 10));
    }

    const siblings = await tx.nidhiLoanSchemeVersion.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        schemeCode: row.schemeCode,
        approvedAt: { not: null },
        retiredAt: null,
        id: { not: row.id },
      },
      select: { id: true, effectiveFrom: true, effectiveTo: true },
    });
    if (
      checkEffectiveWindowOverlap(
        siblings.map((s) => ({
          id: s.id,
          effectiveFrom: s.effectiveFrom.toISOString().slice(0, 10),
          effectiveTo: s.effectiveTo.toISOString().slice(0, 10),
        })),
        {
          effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10),
          effectiveTo: row.effectiveTo.toISOString().slice(0, 10),
        },
      )
    ) {
      throw new Error('NIDHI_LOAN_SCHEME_OVERLAP');
    }

    await enforceCompanyPolicy(tx, actor, 'LOAN', row.effectiveFrom, row);
    const approved = await tx.nidhiLoanSchemeVersion.update({
      where: { id: row.id },
      data: { status: 'ACTIVE', checkerId: actor.userId, approvedAt: new Date() },
    });
    return { id: approved.id, status: approved.status, approvedAt: approved.approvedAt?.toISOString() ?? null };
  });
}

export function proposeNidhiLoanScheme(actor: Actor, input: z.input<typeof loanSchemeInputSchema>) {
  const parsed = loanSchemeInputSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const existingRows = await tx.appSetting.findMany({
      where: { tenantId: actor.tenantId, group: LOAN_SCHEME_GROUP },
    });
    const sameCodeWindows = existingRows
      .map((r) => {
        try {
          return JSON.parse(r.value) as StoredLoanScheme;
        } catch {
          return null;
        }
      })
      .filter((s): s is StoredLoanScheme => Boolean(s && s.code === parsed.code && !s.retiredAt));

    if (checkEffectiveWindowOverlap(sameCodeWindows, parsed)) {
      throw new Error('NIDHI_LOAN_SCHEME_OVERLAP');
    }

    const schemeId = `${parsed.code}.${parsed.versionCode}`;
    const approval = await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: LOAN_SCHEME_ENTITY,
        entityId: schemeId,
        amount: 0,
        approverRole: 'nidhi_policy_checker',
        status: 'pending',
        requestedById: actor.userId,
        reviewNote: JSON.stringify(parsed),
      },
    });
    return { approvalId: approval.id, schemeId, status: approval.status, ...parsed };
  });
}

export function approveNidhiLoanScheme(actor: Actor, approvalId: string) {
  const id = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const req = await tx.accountingApproval.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        entityType: LOAN_SCHEME_ENTITY,
        approverRole: 'nidhi_policy_checker',
      },
    });
    if (!req || req.requestedById === actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    if (req.status !== 'pending') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');

    const parsed = loanSchemeInputSchema.parse(JSON.parse(req.reviewNote ?? '{}'));
    await enforceCompanyPolicy(tx, actor, 'LOAN', new Date(parsed.effectiveFrom), {
      ...parsed, annualRatePct: new Prisma.Decimal(parsed.annualRatePct),
    });
    const existingRows = await tx.appSetting.findMany({
      where: { tenantId: actor.tenantId, group: LOAN_SCHEME_GROUP },
    });
    const sameCodeWindows = existingRows
      .map((r) => {
        try {
          return JSON.parse(r.value) as StoredLoanScheme;
        } catch {
          return null;
        }
      })
      .filter((s): s is StoredLoanScheme => Boolean(s && s.code === parsed.code && !s.retiredAt));

    if (checkEffectiveWindowOverlap(sameCodeWindows, parsed)) {
      throw new Error('NIDHI_LOAN_SCHEME_OVERLAP');
    }

    const approvedAt = new Date();
    await tx.accountingApproval.update({
      where: { id: req.id },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: approvedAt },
    });
    const stored: StoredLoanScheme = {
      ...parsed,
      id: req.entityId,
      approvalId: req.id,
      approvedAt: approvedAt.toISOString(),
      retiredAt: null,
    };
    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: actor.tenantId, key: `nidhi_loan_scheme:${req.entityId}` } },
      create: {
        tenantId: actor.tenantId,
        key: `nidhi_loan_scheme:${req.entityId}`,
        value: JSON.stringify(stored),
        group: LOAN_SCHEME_GROUP,
      },
      update: { value: JSON.stringify(stored) },
    });
    return stored;
  });
}

const retireLoanSchemeInput = z.object({
  schemeId: nidhiReference,
  reason: z.string().trim().min(3).max(255),
  evidenceHash: nidhiEvidenceHash,
}).strict();

export function proposeLoanSchemeRetirement(actor: Actor, input: z.input<typeof retireLoanSchemeInput>) {
  const parsed = retireLoanSchemeInput.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const schemeSetting = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key: `nidhi_loan_scheme:${parsed.schemeId}` } },
    });
    if (!schemeSetting) throw new Error('NIDHI_LOAN_SCHEME_NOT_FOUND');
    const approval = await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: LOAN_RETIRE_ENTITY,
        entityId: parsed.schemeId,
        amount: 0,
        approverRole: 'nidhi_policy_checker',
        status: 'pending',
        requestedById: actor.userId,
        reviewNote: JSON.stringify(parsed),
      },
    });
    return { approvalId: approval.id, schemeId: parsed.schemeId, status: approval.status };
  });
}

export function approveLoanSchemeRetirement(actor: Actor, approvalId: string) {
  const id = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const req = await tx.accountingApproval.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        appType: actor.appType,
        entityType: LOAN_RETIRE_ENTITY,
        approverRole: 'nidhi_policy_checker',
      },
    });
    if (!req || req.requestedById === actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    if (req.status !== 'pending') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    await tx.accountingApproval.update({
      where: { id: req.id },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: new Date() },
    });
    return { approvalId: req.id, schemeId: req.entityId, status: 'retired' as const };
  });
}
