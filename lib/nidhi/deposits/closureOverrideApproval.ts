import { bankSession, requireLiveInstruments } from '@/lib/nidhi/execution/manualBank';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { assertSandboxOnlyFeatureAllowed } from '../execution/router';
import { closureTermsMatchReviewedRule, type resolveV2ClosureRule } from './closureEvidence';
import { closureChartDraftSchema } from './closureChartSchema';
import { DepositDecimal } from './terms';
import { pickInclusiveLowerFirstSlab, resolveClosureRules } from './closureGovernance';

export const NIDHI_FD_V2_CLOSURE_OVERRIDES_FLAG = 'nidhi_fd_v2_verified_closure_overrides';
export const FD_CLOSURE_OVERRIDE_APPROVAL_ACTION = 'nidhi_fd_closure_overrides_approved';
const legalReviewRequired = 'NIDHI_DEPOSIT_CUSTOM_CLOSURE_LEGAL_REVIEW_REQUIRED';

type Rule = NonNullable<Awaited<ReturnType<typeof resolveV2ClosureRule>>>;
type Resolution = Awaited<ReturnType<typeof resolveClosureRules>>;
type Revision = Pick<Prisma.NidhiClosurePolicyRevisionGetPayload<object>,
  'id' | 'tenantId' | 'appType' | 'branchId' | 'depositKind' | 'checkerId' | 'effectiveTo' |
  'proposalChartJson' | 'monthConvention' | 'minLockInMonths' | 'noInterestBeforeMonths' | 'penaltyRateReductionPct'>;

const approvalEvidence = z.object({
  appType: z.string(),
  branchId: z.string(),
  overrideIds: z.array(z.string().min(1)).min(3).max(4),
}).strict();

function verifiedOverrideIds(resolution: Resolution): string[] {
  if (resolution.blocked || resolution.overrides.length !== (resolution.slabChart ? 4 : 3) || resolution.overrides.some(row =>
    row.workflowStatus !== 'ACTIVE' || row.complianceStatus !== 'VERIFIED_STATUTORY_EXCEPTION' ||
    !row.liveTransactionEligible || row.scopeType === 'TRANSACTION')) return [];
  return resolution.overrides.map(row => row.id).sort();
}

export async function requireFdClosureOverridesEnabled(tx: Prisma.TransactionClient, tenantId: string) {
  if (!bankSession()) assertSandboxOnlyFeatureAllowed();
  if (bankSession()) {
    if (bankSession()?.actor.tenantId !== tenantId) throw Error(legalReviewRequired);
  }
  const setting = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: NIDHI_FD_V2_CLOSURE_OVERRIDES_FLAG } },
    select: { value: true },
  });
  if (setting?.value !== '1') throw new Error(legalReviewRequired);
}

export async function resolveApprovedFdClosureOverrides(
  tx: Prisma.TransactionClient, revision: Revision, valueDate: string, rule: Rule, productId?: string,
) {
  if (revision.depositKind !== 'FD') throw new Error(legalReviewRequired);
  await requireFdClosureOverridesEnabled(tx, revision.tenantId);
  const scope = { tenantId: revision.tenantId, appType: revision.appType, branchId: revision.branchId,
    productCategory: revision.depositKind, productId };
  const resolution = await resolveClosureRules(tx, scope, valueDate, rule.parameters);
  const overrideIds = verifiedOverrideIds(resolution);
  if (bankSession() && overrideIds.length !== 4) throw Error(legalReviewRequired);
  await requireLiveInstruments(tx,overrideIds);
  const through = revision.effectiveTo.toISOString().slice(0, 10);
  if (!overrideIds.length || resolution.overrides.some(row => row.effectiveTo && row.effectiveTo < through) ||
      !closureTermsMatchReviewedRule(revision, resolution.parameters)) throw new Error(legalReviewRequired);
  // An independently governed inclusive chart must agree even at shared month boundaries.
  if (resolution.slabChart) {
    const chart = closureChartDraftSchema.safeParse(revision.proposalChartJson);
    if (!chart.success) throw new Error(legalReviewRequired);
    for (const row of chart.data.rows) {
      for (let month = row.fromMonths; month < row.toMonths; month++) {
        const slab = pickInclusiveLowerFirstSlab(resolution.slabChart.slabs, month);
        if (!slab || !new DepositDecimal(row.ratePct).eq(slab.annualRatePct)) throw new Error(legalReviewRequired);
      }
    }
  }
  return { parameters: resolution.parameters, overrideIds };
}

export async function readFdClosureOverrideApproval(tx: Prisma.TransactionClient, revision: Revision) {
  const records = await tx.auditLog.findMany({
    where: { tenantId: revision.tenantId, userId: revision.checkerId, entityType: 'nidhi_closure_policy',
      entityId: revision.id, action: FD_CLOSURE_OVERRIDE_APPROVAL_ACTION },
    select: { newValue: true }, take: 2,
  });
  if (!records.length) return null;
  if (records.length !== 1 || !records[0].newValue) throw new Error(legalReviewRequired);
  const evidence = approvalEvidence.safeParse(JSON.parse(records[0].newValue));
  if (!evidence.success || evidence.data.appType !== revision.appType || evidence.data.branchId !== revision.branchId) {
    throw new Error(legalReviewRequired);
  }
  return evidence.data.overrideIds;
}

export function matchesFdClosureOverrideApproval(approved: string[], resolution: Resolution) {
  const ids = verifiedOverrideIds(resolution);
  return ids.length === approved.length && ids.every((id, index) => id === approved[index]);
}
