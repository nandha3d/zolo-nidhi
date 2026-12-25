import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  lockSandboxLedger,
  openSandboxLedgerPeriod,
  postNidhiSandboxEventInTx,
  requireNidhiSandboxDecision,
  reverseNidhiSandboxEventInTx,
  runNidhiLedgerTransaction,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import prisma from '@/lib/db';
import { nidhiApprovalIntentRef, nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';
import { contractedDepositQuote, scopedDepositAccount } from './accounts';
import { effectiveAccrualsByCutoff } from './accrual';
import { cumulativeDepositInterest, actualDepositInterest, compoundQuarterlyDepositInterest, depositCalendarDay } from './calculation';
import { planRecurringReceipt, postNidhiRecurringReceiptInTx } from './recurring';
import { DepositDecimal } from './terms';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;

export const accrualCorrectionTypeSchema = z.enum([
  'BACKDATED_CONTRIBUTION',
  'CONTRIBUTION_REVERSAL',
  'REPOST_REVERSED_ACCRUAL',
]);

export const accrualCorrectionInputSchema = z.object({
  accountId: nidhiReference,
  requestKey: nidhiReference,
  correctionType: accrualCorrectionTypeSchema,
  businessDate: z.iso.date(),
  valueDate: z.iso.date(),
  reason: z.string().trim().min(3).max(500),
  amount: nidhiMoney.optional(),
  mode: z.literal('BRANCH_CASH').optional(),
  targetContributionId: nidhiReference.optional(),
}).strict();

export type NidhiAccrualCorrectionInput = z.input<typeof accrualCorrectionInputSchema>;

type ParsedInput = z.infer<typeof accrualCorrectionInputSchema>;

function receiptKeyForCorrection(requestKey: string) {
  const digest = createHash('sha256').update(`corr-rcpt:${requestKey}`).digest('hex').slice(0, 32);
  return `corr-${digest}`;
}

async function lockDepositAccountRow(tx: Tx, actor: Pick<Actor, 'tenantId' | 'appType' | 'branchId'>, accountId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM nidhi_deposit_accounts
    WHERE tenant_id = ${actor.tenantId} AND app_type = ${actor.appType} AND branch_id = ${actor.branchId} AND id = ${accountId}
    FOR UPDATE
  `;
  if (rows.length !== 1) throw new Error('NIDHI_DEPOSIT_ACCOUNT_NOT_FOUND');
}

async function computeCorrectionPlan(tx: Tx, actor: Actor, input: ParsedInput) {
  const { tenantId, appType, branchId } = actor;
  const scope = { tenantId, appType, branchId };
  const bDate = sandboxLedgerBusinessDay(input.businessDate);
  const vDate = depositCalendarDay(input.valueDate);
  await openSandboxLedgerPeriod(tx, actor, bDate);
  if (vDate > bDate) throw new Error('NIDHI_ACCRUAL_CORRECTION_VALUE_DATE');
  await lockDepositAccountRow(tx, actor, input.accountId);

  const account = await scopedDepositAccount(tx, actor, input.accountId);
  if (account.status !== 'active') throw new Error('NIDHI_ACCRUAL_PAID_ADJUSTMENT_BLOCKED');

  const paidOrClosedEvents = await tx.nidhiFinancialEvent.count({
    where: {
      ...scope,
      kind: { in: ['interest_paid', 'interest_capitalized', 'fd_matured', 'rd_matured', 'maturity_paid'] },
      reversal: { is: null },
      OR: [
        { subjectRef: input.accountId },
        { splitPayoutAttempts: { some: { ...scope, obligation: { ...scope, accountId: input.accountId } } } },
      ],
    },
  });
  if (paidOrClosedEvents > 0) {
    throw new Error('NIDHI_ACCRUAL_PAID_ADJUSTMENT_BLOCKED');
  }

  const cutoffs = await effectiveAccrualsByCutoff(tx, actor, input.accountId);
  const impactedCutoffs = input.correctionType === 'REPOST_REVERSED_ACCRUAL'
    ? cutoffs.filter((c) => c.through >= input.valueDate && (c.baseReversed || c.latestEventId !== null))
    : cutoffs.filter((c) => c.through > input.valueDate && (c.latestEventId !== null || c.baseReversed));

  if (impactedCutoffs.length === 0) throw new Error('NIDHI_ACCRUAL_NO_IMPACTED_CUTOFFS');

  const activeContributions = await tx.nidhiDepositContribution.findMany({
    where: { ...scope, accountId: input.accountId, event: { ...scope, reversal: { is: null } } },
    select: { id: true, valueDate: true, amount: true, eventId: true },
    orderBy: [{ valueDate: 'asc' }, { createdAt: 'asc' }],
  });

  let simulated = activeContributions.map((c) => ({
    valueDate: c.valueDate.toISOString().slice(0, 10),
    amount: c.amount.toFixed(2),
  }));

  let receiptPlan: Awaited<ReturnType<typeof planRecurringReceipt>> | null = null;
  let targetContribution: { id: string; eventId: string; valueDate: Date; amount: Prisma.Decimal } | null = null;

  if (input.correctionType === 'BACKDATED_CONTRIBUTION') {
    if (account.kind !== 'RD') throw new Error('NIDHI_RD_RECEIPT_STATE');
    if (!input.amount || input.mode !== 'BRANCH_CASH') throw new Error('NIDHI_ACCRUAL_CORRECTION_INPUT_INVALID');
    const rcptInput = {
      accountId: input.accountId,
      requestKey: receiptKeyForCorrection(input.requestKey),
      valueDate: input.valueDate,
      amount: input.amount,
      mode: 'BRANCH_CASH' as const,
    };
    receiptPlan = await planRecurringReceipt(tx, actor, rcptInput, { allowAccrualCorrection: true });
    simulated.push({ valueDate: input.valueDate, amount: new DepositDecimal(input.amount).toFixed(2) });
  } else if (input.correctionType === 'CONTRIBUTION_REVERSAL') {
    if (!input.targetContributionId) throw new Error('NIDHI_ACCRUAL_CORRECTION_INPUT_INVALID');
    const found = activeContributions.find((c) => c.id === input.targetContributionId);
    if (!found) throw new Error('NIDHI_LEDGER_NOT_REVERSIBLE');
    if (found.valueDate.toISOString().slice(0, 10) !== input.valueDate) {
      throw new Error('NIDHI_ACCRUAL_CORRECTION_VALUE_DATE');
    }
    const alreadyConsumed = await tx.nidhiDepositAccrualCorrection.findUnique({
      where: { reversedContributionId: found.id },
      select: { id: true },
    });
    if (alreadyConsumed) throw new Error('NIDHI_ACCRUAL_SOURCE_ALREADY_CONSUMED');
    targetContribution = found;
    simulated = activeContributions
      .filter((c) => c.id !== found.id)
      .map((c) => ({ valueDate: c.valueDate.toISOString().slice(0, 10), amount: c.amount.toFixed(2) }));
  }

  const { terms, quote } = contractedDepositQuote(account);
  const allCutoffsSorted = [...cutoffs].sort((a, b) => a.through.localeCompare(b.through));
  const lastImpactedThrough = impactedCutoffs.at(-1)!.through;

  const intervals: Array<{
    through: string;
    priorAmount: string;
    recomputedAmount: string;
    deltaAmount: string;
    nextRevision: number;
    supersedesEventId: string | null;
  }> = [];

  let priorCumulative = new DepositDecimal(0);
  let recomputedCumulative = new DepositDecimal(0);

  for (const c of allCutoffsSorted) {
    if (c.through > lastImpactedThrough) break;
    priorCumulative = priorCumulative.plus(c.effectiveAmount);

    const payoutThrough = c.through === quote.maturityDate ? quote.maturityPayoutDate : c.through;
    const expectedCumulative = terms.calculation === 'DEPOSIT_V2'
      ? cumulativeDepositInterest(terms, quote, c.through, simulated)
      : terms.calculation === 'SIMPLE_EQUAL_MONTHS'
      ? quote.payouts.filter((row) => row.date <= payoutThrough)
          .reduce((sum, row) => sum.plus(row.grossInterest), new DepositDecimal(0))
      : terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365'
        ? compoundQuarterlyDepositInterest(
            account.openedOn.toISOString().slice(0, 10),
            c.through,
            simulated.filter((s) => s.valueDate < c.through).reduce((sum, s) => sum.plus(s.amount), new DepositDecimal(0)).toFixed(2),
            quote.annualRate,
            terms.rounding,
            terms.monthEnd === 'PRESERVE_END',
          )
        : actualDepositInterest(
            simulated.filter((s) => s.valueDate < c.through),
            c.through,
            quote.annualRate,
            terms.rounding,
          );

    const recomputedInterval = expectedCumulative.minus(recomputedCumulative);
    recomputedCumulative = expectedCumulative;

    if (impactedCutoffs.some((ic) => ic.through === c.through)) {
      const intervalDelta = recomputedInterval.minus(c.effectiveAmount);
      intervals.push({
        through: c.through,
        priorAmount: c.effectiveAmount.toFixed(2),
        recomputedAmount: recomputedInterval.toFixed(2),
        deltaAmount: intervalDelta.toFixed(2),
        nextRevision: c.latestRevision + 1,
        supersedesEventId: c.latestEventId,
      });
    }
  }

  const priorAccruedTotal = priorCumulative;
  const recomputedAccruedTotal = recomputedCumulative;
  const netDelta = recomputedAccruedTotal.minus(priorAccruedTotal);

  const digest = createHash('sha256')
    .update(JSON.stringify({
      ...scope,
      accountId: input.accountId,
      requestKey: input.requestKey,
      correctionType: input.correctionType,
      businessDate: input.businessDate,
      valueDate: input.valueDate,
      priorAccruedTotal: priorAccruedTotal.toFixed(2),
      recomputedAccruedTotal: recomputedAccruedTotal.toFixed(2),
      netDelta: netDelta.toFixed(2),
      intervals: intervals.map((i) => [i.through, i.priorAmount, i.recomputedAmount, i.deltaAmount]),
    }))
    .digest('hex');

  const adjustmentDraft = netDelta.gt(0)
    ? {
        kind: 'interest_accrued' as const,
        businessDate: input.businessDate,
        subjectRef: input.accountId,
        sourceRef: `accrual-corr-${digest.slice(0, 48)}`,
        sequence: 1,
        components: { interest: netDelta.toFixed(2) },
      }
    : netDelta.lt(0)
      ? {
          kind: 'interest_accrual_reduction' as const,
          businessDate: input.businessDate,
          subjectRef: input.accountId,
          sourceRef: `accrual-corr-${digest.slice(0, 48)}`,
          sequence: 1,
          components: { interest: netDelta.abs().toFixed(2) },
        }
      : null;

  const reversalDraft = targetContribution
    ? {
        sourceRef: `accrual-rev-${digest.slice(0, 48)}`,
        sequence: 1,
        businessDate: input.businessDate,
        originalId: targetContribution.eventId,
      }
    : null;

  return {
    accountId: input.accountId,
    requestKey: input.requestKey,
    correctionType: input.correctionType,
    businessDate: input.businessDate,
    valueDate: input.valueDate,
    reason: input.reason,
    impactedFrom: impactedCutoffs[0].through,
    impactedThrough: lastImpactedThrough,
    priorAccruedTotal: priorAccruedTotal.toFixed(2),
    recomputedAccruedTotal: recomputedAccruedTotal.toFixed(2),
    netDelta: netDelta.toFixed(2),
    intervals,
    quoteHash: digest,
    receiptDraft: receiptPlan?.draft ?? null,
    receiptAllocation: receiptPlan?.allocation ?? null,
    receiptInput: receiptPlan
      ? {
          accountId: input.accountId,
          requestKey: receiptKeyForCorrection(input.requestKey),
          valueDate: input.valueDate,
          amount: input.amount!,
          mode: 'BRANCH_CASH' as const,
        }
      : null,
    reversalDraft,
    targetContributionId: targetContribution?.id ?? null,
    adjustmentDraft,
  };
}

export type NidhiAccrualCorrectionQuote = Awaited<ReturnType<typeof computeCorrectionPlan>>;

export function quoteNidhiAccrualCorrection(actor: Actor, input: NidhiAccrualCorrectionInput) {
  const parsed = accrualCorrectionInputSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    return computeCorrectionPlan(tx, actor, parsed);
  });
}

export function nidhiAccrualCorrectionIntentRef(actor: Actor, quote: Pick<
  NidhiAccrualCorrectionQuote,
  'accountId' | 'requestKey' | 'correctionType' | 'businessDate' | 'valueDate' | 'quoteHash'
>) {
  return nidhiApprovalIntentRef(actor, 'correctFinancialEvent', quote.accountId, [
    quote.requestKey,
    quote.correctionType,
    quote.businessDate,
    quote.valueDate,
    quote.quoteHash,
  ]);
}

const executionDecisionsSchema = z.object({
  expectedQuoteHash: nidhiEvidenceHash,
  correctionDecisionId: nidhiReference,
  receiptDecisionId: nidhiReference.optional(),
  reversalDecisionId: nidhiReference.optional(),
  adjustmentDecisionId: nidhiReference.optional(),
}).strict();

export async function executeNidhiAccrualCorrectionInTx(
  tx: Tx,
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: NidhiAccrualCorrectionInput,
  decisions: z.input<typeof executionDecisionsSchema>,
) {
  const parsed = accrualCorrectionInputSchema.parse(input);
  const dec = executionDecisionsSchema.parse(decisions);
  const { tenantId, appType, branchId } = actor;
  const scope = { tenantId, appType, branchId };

  await lockSandboxLedger(tx, actor);

  const existing = await tx.nidhiDepositAccrualCorrection.findUnique({
    where: {
      tenantId_appType_branchId_accountId_requestKey: {
        ...scope,
        accountId: parsed.accountId,
        requestKey: parsed.requestKey,
      },
    },
    include: { revisions: { orderBy: [{ through: 'asc' }, { revision: 'asc' }] } },
  });
  if (existing) {
    if (existing.quoteHash !== dec.expectedQuoteHash) throw new Error('NIDHI_ACCRUAL_CORRECTION_CONFLICT');
    return { correction: existing, replayed: true };
  }

  const plan = await computeCorrectionPlan(tx, actor, parsed);
  if (plan.quoteHash !== dec.expectedQuoteHash) throw new Error('NIDHI_ACCRUAL_CORRECTION_STALE_QUOTE');
  if (plan.correctionType === 'REPOST_REVERSED_ACCRUAL' && new DepositDecimal(plan.netDelta).eq(0)) {
    throw new Error('NIDHI_ACCRUAL_CORRECTION_NO_DELTA');
  }

  const correctionIntent = nidhiAccrualCorrectionIntentRef(actor, plan);
  const makerId = await requireNidhiSandboxDecision(
    tx,
    actor,
    dec.correctionDecisionId,
    plan.accountId,
    'correctFinancialEvent',
    correctionIntent,
  );
  const decisionRow = await tx.nidhiPolicyDecision.findFirstOrThrow({
    where: { id: dec.correctionDecisionId, ...scope },
    select: { evaluation: true },
  });
  const policyVersionId = String((decisionRow.evaluation as Record<string, unknown>)?.policyVersionId ?? '');

  let sourceContributionId: string | null = null;
  let fallbackEventId: string | null = null;

  if (plan.receiptInput) {
    if (!dec.receiptDecisionId) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
    const contribution = await postNidhiRecurringReceiptInTx(
      tx,
      actor,
      matrix,
      plan.receiptInput,
      dec.receiptDecisionId,
      { allowAccrualCorrection: true },
    );
    sourceContributionId = contribution.id;
    fallbackEventId = contribution.eventId;
  } else if (plan.reversalDraft) {
    if (!dec.reversalDecisionId) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
    const { event } = await reverseNidhiSandboxEventInTx(
      tx,
      actor,
      { ...plan.reversalDraft, decisionId: dec.reversalDecisionId },
      { allowDepositAccrualCorrection: true },
    );
    fallbackEventId = event.id;
  }

  let adjustmentEventId: string | null = null;
  if (plan.adjustmentDraft) {
    if (!dec.adjustmentDecisionId) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
    const { event } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
      ...plan.adjustmentDraft,
      decisionId: dec.adjustmentDecisionId,
    });
    adjustmentEventId = event.id;
  }

  const revisionEventId = adjustmentEventId ?? fallbackEventId;
  if (!revisionEventId) throw new Error('NIDHI_ACCRUAL_CORRECTION_NO_DELTA');

  const correction = await tx.nidhiDepositAccrualCorrection.create({
    data: {
      ...scope,
      accountId: plan.accountId,
      requestKey: plan.requestKey,
      correctionType: plan.correctionType,
      businessDate: sandboxLedgerBusinessDay(plan.businessDate),
      valueDate: depositCalendarDay(plan.valueDate),
      reason: plan.reason,
      sourceContributionId,
      reversedContributionId: plan.targetContributionId,
      impactedFrom: depositCalendarDay(plan.impactedFrom),
      impactedThrough: depositCalendarDay(plan.impactedThrough),
      priorAccruedTotal: plan.priorAccruedTotal,
      recomputedAccruedTotal: plan.recomputedAccruedTotal,
      netDelta: plan.netDelta,
      quoteHash: plan.quoteHash,
      policyVersionId,
      makerId,
      checkerId: actor.userId,
      approvalDecisionId: dec.correctionDecisionId,
      adjustmentEventId,
      status: 'APPLIED',
      revisions: {
        create: plan.intervals.map((interval) => ({
          ...scope,
          accountId: plan.accountId,
          through: depositCalendarDay(interval.through),
          revision: interval.nextRevision,
          supersedesEventId: interval.supersedesEventId,
          effectiveAmount: interval.recomputedAmount,
          deltaAmount: interval.deltaAmount,
          eventId: revisionEventId,
        })),
      },
    },
    include: { revisions: { orderBy: [{ through: 'asc' }, { revision: 'asc' }] } },
  });

  return { correction, replayed: false };
}

export function executeNidhiAccrualCorrection(
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: NidhiAccrualCorrectionInput,
  decisions: z.input<typeof executionDecisionsSchema>,
) {
  return runNidhiLedgerTransaction((tx) => executeNidhiAccrualCorrectionInTx(tx, actor, matrix, input, decisions));
}

export async function listNidhiAccrualCorrections(
  actor: Actor,
  accountId?: string,
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const rows = await tx.nidhiDepositAccrualCorrection.findMany({
      where: { ...scope, ...(accountId ? { accountId } : {}) },
      include: {
        account: { select: { accountNumber: true, kind: true, memberProfile: { select: { memberNumber: true } } } },
        revisions: { orderBy: [{ through: 'asc' }, { revision: 'asc' }] },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((row) => ({
      id: row.id,
      accountId: row.accountId,
      accountNumber: row.account.accountNumber,
      kind: row.account.kind,
      memberNumber: row.account.memberProfile.memberNumber,
      requestKey: row.requestKey,
      correctionType: row.correctionType,
      businessDate: row.businessDate.toISOString().slice(0, 10),
      valueDate: row.valueDate.toISOString().slice(0, 10),
      reason: row.reason,
      impactedFrom: row.impactedFrom.toISOString().slice(0, 10),
      impactedThrough: row.impactedThrough.toISOString().slice(0, 10),
      priorAccruedTotal: row.priorAccruedTotal.toFixed(2),
      recomputedAccruedTotal: row.recomputedAccruedTotal.toFixed(2),
      netDelta: row.netDelta.toFixed(2),
      makerId: row.makerId,
      checkerId: row.checkerId,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      revisions: row.revisions.map((rev) => ({
        through: rev.through.toISOString().slice(0, 10),
        revision: rev.revision,
        effectiveAmount: rev.effectiveAmount.toFixed(2),
        deltaAmount: rev.deltaAmount.toFixed(2),
      })),
    }));
  });
}
