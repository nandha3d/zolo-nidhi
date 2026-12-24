import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { startOfBusinessDate, startOfBusinessTomorrow } from '@/lib/businessTime';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiCount, nidhiMoney, nidhiReference } from '../approvalIntent';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';
import { depositCalendarDay } from '../deposits/calculation';
import { parsePaise } from '../regulatory/clauseEvaluators';
import { getEffectiveAuthorizedSharesInTx } from './shares';
import { assertNidhiCorporateActionKindNotProhibited } from './prohibitedActivities';
import {
  previewAuthorizedCapitalChange,
  previewBonus,
  previewConsolidation,
  previewSubdivision,
  type CorporateActionHolding,
} from './corporateActionEngine';

type Actor = NidhiPolicyActor;
type Tx = Prisma.TransactionClient;

export const corporateActionPreviewInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('BONUS'),
    recordDate: z.iso.date(),
    effectiveDate: z.iso.date().optional(),
    ratioNumerator: nidhiCount,
    ratioDenominator: nidhiCount,
    eligibleReserveAmount: nidhiMoney.nullable(),
    reserveKind: z.enum(['FREE_RESERVE', 'SECURITIES_PREMIUM', 'CAPITAL_REDEMPTION_RESERVE', 'REVALUATION']),
  }).strict(),
  z.object({
    kind: z.literal('SUBDIVISION'),
    recordDate: z.iso.date(),
    effectiveDate: z.iso.date().optional(),
    newNominalValue: nidhiMoney,
  }).strict(),
  z.object({
    kind: z.literal('CONSOLIDATION'),
    recordDate: z.iso.date(),
    effectiveDate: z.iso.date().optional(),
    newNominalValue: nidhiMoney,
  }).strict(),
  z.object({
    kind: z.literal('AUTHORIZED_CAPITAL'),
    effectiveDate: z.iso.date(),
    proposedShares: nidhiCount,
  }).strict(),
]);

export type CorporateActionPreviewInput = z.infer<typeof corporateActionPreviewInputSchema>;

function maskMemberRef(id: string): string {
  const tail = id.replace(/[^a-zA-Z0-9]/g, '').slice(-4) || '0000';
  return `MBR-***${tail}`;
}

async function readRecordDateHoldingsInTx(
  tx: Tx,
  scope: { tenantId: string; appType: string },
  recordDateIso: string,
): Promise<CorporateActionHolding[]> {
  const recordDate = depositCalendarDay(recordDateIso);
  const [allotments, transfers] = await Promise.all([
    tx.nidhiShareAllotment.findMany({
      where: {
        ...scope,
        allotmentDate: { lte: recordDate },
        event: {
          ...scope,
          businessDate: { lte: recordDate },
          OR: [{ reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: recordDate } } } }],
        },
      },
      select: { memberProfileId: true, shareCount: true },
    }),
    tx.nidhiShareTransfer.findMany({
      where: {
        ...scope,
        status: 'EXECUTED',
        createdAt: { lt: startOfBusinessTomorrow(startOfBusinessDate(recordDateIso)) },
      },
      select: { fromMemberId: true, toMemberId: true, shares: true },
    }),
  ]);
  const balances = new Map<string, number>();
  for (const a of allotments) {
    balances.set(a.memberProfileId, (balances.get(a.memberProfileId) ?? 0) + a.shareCount);
  }
  for (const t of transfers) {
    balances.set(t.fromMemberId, (balances.get(t.fromMemberId) ?? 0) - t.shares);
    balances.set(t.toMemberId, (balances.get(t.toMemberId) ?? 0) + t.shares);
  }
  return [...balances.entries()]
    .filter(([, shares]) => shares > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([memberProfileId, shares]) => ({ ref: maskMemberRef(memberProfileId), shares }));
}

function canonicalDigest(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

async function buildCorporateActionPreviewInTx(tx: Tx, actor: Actor, parsed: CorporateActionPreviewInput) {
  assertNidhiCorporateActionKindNotProhibited(parsed.kind);
  const entity = { tenantId: actor.tenantId, appType: actor.appType };

  if (parsed.kind === 'AUTHORIZED_CAPITAL') {
    const [issuedAgg, committedAgg] = await Promise.all([
      tx.nidhiShareAllotment.aggregate({ where: { ...entity, event: { reversal: { is: null } } }, _sum: { shareCount: true } }),
      tx.nidhiShareApplication.aggregate({
        where: { ...entity, allotment: { is: null }, subscriptionEvent: { is: { reversal: { is: null } } } },
        _sum: { shareCount: true },
      }),
    ]);
    return previewAuthorizedCapitalChange({
      proposedShares: parsed.proposedShares,
      issuedShares: issuedAgg._sum.shareCount ?? 0,
      committedShares: committedAgg._sum.shareCount ?? 0,
    });
  }

  const effCap = await getEffectiveAuthorizedSharesInTx(tx, actor, parsed.recordDate);
  if (!effCap) throw new Error('NIDHI_SHARE_CAPITAL_UNVERIFIED');
  const oldNominalPaise = parsePaise(effCap.nominalValue);
  const holdings = await readRecordDateHoldingsInTx(tx, entity, parsed.recordDate);

  if (parsed.kind === 'BONUS') {
    return previewBonus({
      ratioNumerator: parsed.ratioNumerator,
      ratioDenominator: parsed.ratioDenominator,
      holdings,
      nominalPaise: oldNominalPaise,
      eligibleReservePaise: parsed.eligibleReserveAmount === null ? null : parsePaise(parsed.eligibleReserveAmount),
      reserveKind: parsed.reserveKind,
    });
  }
  if (parsed.kind === 'SUBDIVISION') {
    return previewSubdivision({
      oldNominalPaise,
      newNominalPaise: parsePaise(parsed.newNominalValue),
      holdings,
    });
  }
  return previewConsolidation({
    oldNominalPaise,
    newNominalPaise: parsePaise(parsed.newNominalValue),
    holdings,
  });
}

export async function previewNidhiCorporateAction(actor: Actor, payload: z.input<typeof corporateActionPreviewInputSchema>) {
  const parsed = corporateActionPreviewInputSchema.parse(payload);
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const preview = await buildCorporateActionPreviewInTx(tx, actor, parsed);
    return { ...preview, requestDigest: canonicalDigest([actor.tenantId, actor.appType, parsed]) };
  });
}

export async function createCorporateActionDraft(
  actor: Actor,
  input: { idempotencyKey: string; payload: z.input<typeof corporateActionPreviewInputSchema> },
) {
  const idempotencyKey = nidhiReference.parse(input.idempotencyKey);
  const parsed = corporateActionPreviewInputSchema.parse(input.payload);
  assertNidhiCorporateActionKindNotProhibited(parsed.kind);
  const requestDigest = canonicalDigest([actor.tenantId, actor.appType, parsed]);

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const existing = await tx.nidhiCorporateAction.findUnique({
      where: {
        tenantId_appType_idempotencyKey: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          idempotencyKey,
        },
      },
    });
    if (existing) {
      if (existing.branchId !== actor.branchId || existing.makerId !== actor.userId || existing.requestDigest !== requestDigest) {
        throw new Error('NIDHI_IDEMPOTENCY_CONFLICT');
      }
      return { action: existing, replayed: true };
    }
    const preview = await buildCorporateActionPreviewInTx(tx, actor, parsed);
    const recordDate = 'recordDate' in parsed ? depositCalendarDay(parsed.recordDate) : null;
    const effectiveDate = parsed.effectiveDate ? depositCalendarDay(parsed.effectiveDate) : null;

    const action = await tx.nidhiCorporateAction.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        kind: parsed.kind,
        status: 'DRAFT',
        idempotencyKey,
        requestDigest,
        revision: 1,
        recordDate,
        effectiveDate,
        payload: parsed as Prisma.InputJsonValue,
        quoteSnapshot: preview as Prisma.InputJsonValue,
        makerId: actor.userId,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_corporate_action_drafted',
        entityType: 'nidhi_corporate_action',
        entityId: action.id,
        newValue: JSON.stringify({ kind: parsed.kind, requestDigest, status: preview.status }),
      },
    });
    return { action, replayed: false };
  });
}

export async function requestCorporateActionReview(
  actor: Actor,
  input: { actionId: string; expectedRevision: number },
) {
  const actionId = nidhiReference.parse(input.actionId);
  const expectedRevision = z.number().int().positive().parse(input.expectedRevision);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const current = await tx.nidhiCorporateAction.findFirstOrThrow({ where: { ...scope, id: actionId } });
    if (current.revision !== expectedRevision) {
      throw new Error('NIDHI_STALE_ACTION_REVISION');
    }
    if (current.status === 'UNDER_REVIEW') return current;
    const updated = await tx.nidhiCorporateAction.update({
      where: { id: current.id },
      data: { status: 'UNDER_REVIEW', revision: current.revision + 1, reviewRequestedAt: new Date() },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_corporate_action_review_requested',
        entityType: 'nidhi_corporate_action',
        entityId: updated.id,
        newValue: JSON.stringify({ revision: updated.revision, status: updated.status }),
      },
    });
    return updated;
  });
}

/**
 * Corporate action execution is intentionally disabled until certified legal/CS/CA/board
 * capability approval exists in the entity capability registry.
 */
export async function executeCorporateAction(
  _actor: Actor,
  input: { actionId?: string; kind?: string },
): Promise<never> {
  if (input.kind) {
    assertNidhiCorporateActionKindNotProhibited(input.kind);
  }
  throw new Error('NIDHI_CORPORATE_ACTION_CAPABILITY_DISABLED');
}
