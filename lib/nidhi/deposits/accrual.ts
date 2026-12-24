import type { Prisma } from '@prisma/client';
import { lockSandboxLedger, postNidhiSandboxEventInTx, runNidhiLedgerTransaction, sandboxLedgerBusinessDay } from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import type { NidhiPolicyActor } from '../policyStore';
import { contractedDepositQuote, scopedDepositAccount } from './accounts';
import { cumulativeDepositInterest, actualDepositInterest, compoundQuarterlyDepositInterest } from './calculation';
import { DepositDecimal } from './terms';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;

function depositAccrualDraft(id: string, through: string, amount: string) {
  return {
    kind: 'interest_accrued' as const, businessDate: through, subjectRef: id,
    sourceRef: `deposit-accrual-${id}-${through}`, sequence: 1, components: { interest: amount },
  };
}

export async function effectiveAccrualsByCutoff(tx: Tx, actor: Pick<Actor, 'tenantId' | 'appType' | 'branchId'>, accountId: string, asOf?: Date) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, accountId };
  const [baseRows, revisionRows] = await Promise.all([
    tx.nidhiDepositAccrual.findMany({
      where: scope,
      include: { event: { select: { id: true, businessDate: true, reversal: { select: { id: true, businessDate: true } } } } },
      orderBy: { through: 'asc' },
    }),
    tx.nidhiDepositAccrualRevision.findMany({
      where: scope,
      include: { event: { select: { id: true, businessDate: true, reversal: { select: { id: true, businessDate: true } } } } },
      orderBy: [{ through: 'asc' }, { revision: 'asc' }],
    }),
  ]);
  const map = new Map<string, {
    through: string;
    effectiveAmount: InstanceType<typeof DepositDecimal>;
    hasBaseRow: boolean;
    baseReversed: boolean;
    latestRevision: number;
    latestEventId: string | null;
  }>();
  for (const row of baseRows) {
    const key = row.through.toISOString().slice(0, 10);
    if (asOf && row.event.businessDate > asOf) continue;
    const reversed = Boolean(row.event.reversal && (!asOf || row.event.reversal.businessDate <= asOf));
    map.set(key, {
      through: key,
      effectiveAmount: reversed ? new DepositDecimal(0) : new DepositDecimal(row.amount),
      hasBaseRow: true,
      baseReversed: reversed,
      latestRevision: 0,
      latestEventId: reversed ? null : row.eventId,
    });
  }
  for (const rev of revisionRows) {
    const key = rev.through.toISOString().slice(0, 10);
    if (asOf && rev.event.businessDate > asOf) continue;
    const reversed = Boolean(rev.event.reversal && (!asOf || rev.event.reversal.businessDate <= asOf));
    const entry = map.get(key) ?? {
      through: key,
      effectiveAmount: new DepositDecimal(0),
      hasBaseRow: false,
      baseReversed: false,
      latestRevision: 0,
      latestEventId: null,
    };
    entry.latestRevision = Math.max(entry.latestRevision, rev.revision);
    if (!reversed) {
      entry.effectiveAmount = entry.effectiveAmount.plus(rev.deltaAmount);
      entry.latestEventId = rev.eventId;
    }
    map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => a.through.localeCompare(b.through));
}

async function accrualForDate(tx: Tx, actor: Actor, id: string, through: string) {
  const { tenantId, appType, branchId } = actor;
  const date = sandboxLedgerBusinessDay(through);
  const scope = { tenantId, appType, branchId, accountId: id };
  const prior = await tx.nidhiDepositAccrual.findUnique({
    where: { tenantId_appType_branchId_accountId_through: { ...scope, through: date } },
    include: { event: { select: { reversal: { select: { id: true } } } } },
  });
  const revisionCount = await tx.nidhiDepositAccrualRevision.count({ where: { ...scope, through: date } });
  if (prior) {
    if (prior.event.reversal || revisionCount > 0) throw new Error('NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED');
    return { prior, date, draft: depositAccrualDraft(id, through, prior.amount.toFixed(2)) };
  }
  if (revisionCount > 0) throw new Error('NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED');
  const account = await scopedDepositAccount(tx, actor, id);
  if (account.status !== 'active' || date <= account.openedOn || date > account.maturityDate) {
    throw new Error('NIDHI_DEPOSIT_ACCRUAL_STATE');
  }
  const contributions = await tx.nidhiDepositContribution.findMany({
    where: { ...scope, valueDate: { lt: date }, event: { tenantId, appType, branchId, reversal: { is: null } } },
    select: { valueDate: true, amount: true },
  });
  if (!contributions.length) throw new Error('NIDHI_DEPOSIT_ACCRUAL_UNFUNDED');
  const { terms, quote } = contractedDepositQuote(account);
  const cutoffs = await effectiveAccrualsByCutoff(tx, actor, id);
  const activeCutoffs = cutoffs.filter((c) => c.latestEventId !== null);
  const maxThrough = activeCutoffs.at(-1)?.through;
  if (maxThrough && maxThrough >= through) throw new Error('NIDHI_DEPOSIT_ACCRUAL_OUT_OF_ORDER');
  const postedTotal = activeCutoffs.reduce((sum, c) => sum.plus(c.effectiveAmount), new DepositDecimal(0));
  const payoutThrough = through === quote.maturityDate ? quote.maturityPayoutDate : through;
  if (terms.calculation === 'SIMPLE_EQUAL_MONTHS' && !quote.payouts.some((payout) => payout.date === payoutThrough)) {
    throw new Error('NIDHI_DEPOSIT_ACCRUAL_BOUNDARY');
  }
  const cumulative = terms.calculation === 'DEPOSIT_V2'
    ? cumulativeDepositInterest(terms, quote, through, contributions.map(row => ({ amount: row.amount.toFixed(2), valueDate: row.valueDate.toISOString().slice(0, 10) })))
    : terms.calculation === 'SIMPLE_EQUAL_MONTHS'
    ? quote.payouts.filter((row) => row.date <= payoutThrough)
      .reduce((sum, row) => sum.plus(row.grossInterest), new DepositDecimal(0))
    : terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365'
      ? compoundQuarterlyDepositInterest(
        account.openedOn.toISOString().slice(0, 10),
        through,
        contributions.reduce((sum, row) => sum.plus(row.amount), new DepositDecimal(0)).toFixed(2),
        quote.annualRate,
        terms.rounding,
        terms.monthEnd === 'PRESERVE_END',
      )
      : actualDepositInterest(contributions.map((row) => ({
        amount: row.amount.toFixed(2), valueDate: row.valueDate.toISOString().slice(0, 10),
      })), through, quote.annualRate, terms.rounding);
  const delta = cumulative.minus(postedTotal);
  if (delta.lt(0)) throw new Error('NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED');
  return { prior, date, draft: delta.eq(0) ? null : depositAccrualDraft(id, through, delta.toFixed(2)) };
}

export function quoteNidhiDepositAccrual(actor: Actor, id: string, through: string) {
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    return (await accrualForDate(tx, actor, id, through)).draft;
  });
}

export function previewNidhiDepositAccrualForBatch(actor: Actor, id: string, through: string) {
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    return (await accrualForDate(tx, actor, id, through)).draft;
  });
}

export function postNidhiDepositAccrual(actor: Actor, matrix: NidhiPostingMatrix, id: string, through: string, decisionId: string) {
  const { tenantId, appType, branchId } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const { prior, date, draft } = await accrualForDate(tx, actor, id, through);
    if (!draft) throw new Error('NIDHI_DEPOSIT_NO_ACCRUAL');
    const { event } = await postNidhiSandboxEventInTx(tx, actor, matrix, { ...draft, decisionId });
    if (prior) {
      if (prior.eventId !== event.id) throw new Error('NIDHI_DEPOSIT_ACCRUAL_CONFLICT');
      return prior;
    }
    return tx.nidhiDepositAccrual.create({
      data: { tenantId, appType, branchId, accountId: id, through: date, amount: draft.components.interest, eventId: event.id },
    });
  });
}
