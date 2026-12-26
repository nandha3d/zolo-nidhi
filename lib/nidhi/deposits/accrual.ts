import { bankSession } from '../execution/manualBank';
import type { NidhiDepositAccount, Prisma } from '@prisma/client';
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

const accrualEventSelect = { id: true, businessDate: true, reversal: { select: { id: true, businessDate: true } } } satisfies Prisma.NidhiFinancialEventSelect;
type AccrualEvent = Prisma.NidhiFinancialEventGetPayload<{ select: typeof accrualEventSelect }>;
type BaseAccrual = { through: Date; amount: Prisma.Decimal; eventId: string; event: AccrualEvent };
type AccrualRevision = { through: Date; deltaAmount: Prisma.Decimal; revision: number; eventId: string; event: AccrualEvent };
type AccrualAccount = Pick<NidhiDepositAccount, 'id' | 'status' | 'openedOn' | 'maturityDate' | 'tenureMonths' | 'contractedAmount' | 'annualRate' | 'kind' | 'productVersionId' | 'quoteHash'>
  & { productVersion: { terms: Prisma.JsonValue } };

export async function effectiveAccrualsByCutoff(tx: Tx, actor: Pick<Actor, 'tenantId' | 'appType' | 'branchId'>, accountId: string, asOf?: Date) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, accountId };
  const [baseRows, revisionRows] = await Promise.all([
    tx.nidhiDepositAccrual.findMany({
      where: scope,
      include: { event: { select: accrualEventSelect } },
      orderBy: { through: 'asc' },
    }),
    tx.nidhiDepositAccrualRevision.findMany({
      where: scope,
      include: { event: { select: accrualEventSelect } },
      orderBy: [{ through: 'asc' }, { revision: 'asc' }],
    }),
  ]);
  return replayAccrualCutoffs(baseRows, revisionRows, asOf);
}

function replayAccrualCutoffs(baseRows: readonly BaseAccrual[], revisionRows: readonly AccrualRevision[], asOf?: Date) {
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
  const cutoffs = await effectiveAccrualsByCutoff(tx, actor, id);
  return { prior, date, draft: calculateAccrualDraft(account, through, contributions, cutoffs) };
}

function calculateAccrualDraft(
  account: AccrualAccount,
  through: string,
  contributions: readonly { amount: Prisma.Decimal; valueDate: Date }[],
  cutoffs: ReturnType<typeof replayAccrualCutoffs>,
) {
  const { terms, quote } = contractedDepositQuote(account);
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
  return delta.eq(0) ? null : depositAccrualDraft(account.id, through, delta.toFixed(2));
}

export function quoteNidhiDepositAccrual(actor: Actor, id: string, through: string) {
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, bankSession()?.command==='reviewWorkflow' ? 'evaluate' : 'make');
    return (await accrualForDate(tx, actor, id, through)).draft;
  });
}

const accrualPageSize = 100;

export type AccrualBatchAccount = {
  id: string;
  accountNumber: string;
  makerId: string;
  policyVersionId: string;
};

type AccrualPreview = AccrualBatchAccount & (
  | { status: 'EXISTING'; amount: string }
  | { status: 'QUOTED'; draft: ReturnType<typeof calculateAccrualDraft> }
  | { status: 'FAILED'; error: string }
);

/** Read only one scoped page under the ledger lock. Posting revalidates each decision. */
export function readNidhiDepositAccrualPage(actor: Actor, through: string, after?: string) {
  const { tenantId, appType, branchId } = actor;
  const scope = { tenantId, appType, branchId };
  const date = sandboxLedgerBusinessDay(through);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const accounts = await tx.nidhiDepositAccount.findMany({
      where: {
        ...scope, status: 'active', openedOn: { lt: date }, maturityDate: { gte: date },
        ...(after === undefined ? {} : { accountNumber: { gt: after } }),
      },
      orderBy: { accountNumber: 'asc' },
      take: accrualPageSize,
      select: {
        id: true, accountNumber: true, makerId: true, kind: true,
        status: true, openedOn: true, maturityDate: true, tenureMonths: true,
        contractedAmount: true, annualRate: true, productVersionId: true, quoteHash: true,
        productVersion: { select: { terms: true, limits: { select: { policyVersionId: true } } } },
        contributions: {
          where: { ...scope, valueDate: { lt: date }, event: { ...scope, reversal: { is: null } } },
          select: { amount: true, valueDate: true },
        },
        accruals: {
          where: scope,
          select: { through: true, amount: true, eventId: true, event: { select: accrualEventSelect } },
        },
        accrualRevisions: {
          where: scope,
          select: { through: true, deltaAmount: true, revision: true, eventId: true, event: { select: accrualEventSelect } },
          orderBy: [{ through: 'asc' }, { revision: 'asc' }],
        },
      },
    });
    const rows = accounts.map((account): AccrualPreview => {
      const source = { id: account.id, accountNumber: account.accountNumber, makerId: account.makerId,
        policyVersionId: account.productVersion.limits.policyVersionId };
      try {
        const prior = account.accruals.find((row) => row.through.getTime() === date.getTime());
        if (prior?.event.reversal || account.accrualRevisions.some((row) => row.through.getTime() === date.getTime())) {
          throw new Error('NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED');
        }
        if (prior) return { ...source, status: 'EXISTING', amount: prior.amount.toFixed(2) };
        if (!account.contributions.length) throw new Error('NIDHI_DEPOSIT_ACCRUAL_UNFUNDED');
        const cutoffs = replayAccrualCutoffs(account.accruals, account.accrualRevisions);
        return { ...source, status: 'QUOTED', draft: calculateAccrualDraft(account, through, account.contributions, cutoffs) };
      } catch (error) {
        return { ...source, status: 'FAILED', error: error instanceof Error ? error.message : 'NIDHI_ACCRUAL_BATCH_ITEM_FAILED' };
      }
    });
    return { rows, next: accounts.length === accrualPageSize ? accounts.at(-1)?.accountNumber : undefined };
  });
}

export async function postNidhiDepositAccrual(actor: Actor, matrix: NidhiPostingMatrix, id: string, through: string, decisionId: string) {
  return (await postNidhiDepositAccrualWithOutcome(actor, matrix, id, through, decisionId)).record;
}

export function postNidhiDepositAccrualWithOutcome(actor: Actor, matrix: NidhiPostingMatrix, id: string, through: string, decisionId: string) {
  const { tenantId, appType, branchId } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const { prior, date, draft } = await accrualForDate(tx, actor, id, through);
    if (!draft) throw new Error('NIDHI_DEPOSIT_NO_ACCRUAL');
    const { event } = await postNidhiSandboxEventInTx(tx, actor, matrix, { ...draft, decisionId });
    if (prior) {
      if (prior.eventId !== event.id) throw new Error('NIDHI_DEPOSIT_ACCRUAL_CONFLICT');
      return { record: prior, replayed: true };
    }
    const record = await tx.nidhiDepositAccrual.create({
      data: { tenantId, appType, branchId, accountId: id, through: date, amount: draft.components.interest, eventId: event.id },
    });
    return { record, replayed: false };
  });
}
