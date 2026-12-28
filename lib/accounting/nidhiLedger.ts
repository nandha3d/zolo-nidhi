import { bankSession, recheckBankOperation, verifyManualBankLine } from '@/lib/nidhi/execution/manualBank';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { startOfBusinessDate, startOfBusinessDayUtc } from '@/lib/businessTime';
import { assertNoNidhiComplianceHold } from '@/lib/nidhi/complianceHolds';
import {
  getNidhiEdition,
  isNidhiSandboxLedgerWriteAllowed,
  isNidhiStaffScope,
} from '@/lib/nidhi/edition';
import { assessNidhiPolicy, type NidhiCommand } from '@/lib/nidhi/policy';
import { NidhiBranchAuthorityRequired, queueNidhiBranchAuthorityReview, requireNidhiBranchAuthority } from '@/lib/nidhi/branchAuthority';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '@/lib/nidhi/policyStore';
import { bumpAccountBalance } from './balances';
import { prepareDecimalJournal, prepareDecimalJournalReversal } from './journalInput';
import { buildDedupKey, NIDHI_JOURNAL_SOURCE, type NidhiPostingKey } from './postingKeys';
import {
  isV2DepositSettlementKind,
  isV2LoanAccrualOperationKind,
  isV2LoanBankReceiptKind,
  isV2LoanReceiptKind,
  planNidhiPosting,
  postingMatrixHashForKind,
  usesV2LoanInterestIncomeAccount,
  type NidhiPostingKind,
  type NidhiPostingMatrix,
} from './nidhiPostingPlan';

type Tx = Prisma.TransactionClient;
type Plan = ReturnType<typeof prepareDecimalJournal>;
type Cash = { type: string; category: string; amount: Prisma.Decimal };
type Actor = NidhiPolicyActor;
type Source = Readonly<{ sourceRef: string; sequence: number; businessDate: string; decisionId: string; settlementLineId?: string }>;
type Posting = Source & { kind: NidhiPostingKind; subjectRef: string; components: Record<string, string>;
  loanV2QuoteHash?: string; deathClaimProofHash?: string; deathClaimBankReference?: string };
type Reversal = Source & { originalId: string; loanV2Return?: true };
const sourceSchema = z.object({
  sourceRef: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,127}$/),
  sequence: z.number().int().min(1).max(2147483647),
  businessDate: z.string(),
  decisionId: z.string().min(1).max(191),
  settlementLineId: z.string().min(1).max(191).optional(),
});
const subjectSchema = sourceSchema.shape.sourceRef;
const approval = z.object({
  status: z.literal('ALLOW'), executionAllowed: z.literal(false), policyVersionId: z.string(),
  rules: z.array(z.string()),
  facts: z.object({
    ref: z.string(), policyVersionId: z.string(), observedAt: z.iso.datetime(), validUntil: z.iso.datetime(),
    existingObligation: z.boolean(), rules: z.record(z.string(), z.enum(['PASS', 'FAIL', 'UNRESOLVED'])),
  }),
  customerEvidence: z.object({
    purpose: z.literal('customer_financial_policy'),
    proposalId: z.string(),
    attestationId: z.string(),
  }).optional(),
});
const cashMaximum = new Prisma.Decimal('9999999999.99');

function scope(actor: Actor) {
  return { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
}

export async function lockSandboxLedger(tx: Tx, actor: Actor, permission: 'make' | 'evaluate' | 'check' = 'check') {
  if (bankSession()) {
    const rows = await tx.$queryRaw<{id:string}[]>`SELECT id FROM tenants
      WHERE id = ${actor.tenantId} AND status = 'active' AND deleted_at IS NULL FOR UPDATE`;
    if (rows.length !== 1) throw Error('NIDHI_SCOPE_DENIED');
    await recheckBankOperation(tx, actor);
    await assertSandboxPolicyAuthority(tx, actor, permission);
    const sub = await tx.tenantSubscription.findUnique({where:{tenantId:actor.tenantId}});
    if (!sub?.premiumAccountingEnabled || sub.status !== 'active') throw Error('NIDHI_LEDGER_PLAN_REQUIRED');
    return;
  }
  const edition = getNidhiEdition();
  if (!isNidhiSandboxLedgerWriteAllowed() || !edition || !isNidhiStaffScope(edition, actor) || !actor.branchId) {
    throw new Error('NIDHI_LEDGER_DISABLED');
  }
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM tenants
    WHERE id = ${actor.tenantId} AND status = 'active' AND deleted_at IS NULL FOR UPDATE`;
  if (locked.length !== 1 || await tx.tenant.count({ where: { status: 'active', deletedAt: null } }) !== 1) {
    throw new Error('NIDHI_LEDGER_SANDBOX_SCOPE');
  }
  await assertSandboxPolicyAuthority(tx, actor, permission);
  const subscription = await tx.tenantSubscription.findUnique({
    where: { tenantId: actor.tenantId }, select: { premiumAccountingEnabled: true },
  });
  if (!subscription?.premiumAccountingEnabled) throw new Error('NIDHI_LEDGER_PLAN_REQUIRED');
}

export async function assertCurrentNidhiLedgerMaker(tx: Tx, actor: Actor, makerId: string) {
  const maker = await tx.user.findFirst({
    where: { id: makerId, tenantId: actor.tenantId, appType: actor.appType, status: 'active', deletedAt: null },
    select: { role: true },
  });
  if (!maker) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
  await assertSandboxPolicyAuthority(tx, { ...scope(actor), userId: makerId, role: maker.role }, 'make');
}

export async function requireNidhiSandboxDecision(tx: Tx, actor: Actor, id: string, subjectRef: string, command: NidhiCommand, intentRef: string) {
  const decision = await tx.nidhiPolicyDecision.findFirst({
    where: { id, ...scope(actor), subjectRef, command, decisionRef: intentRef },
    include: { financialEvent: { select: { id: true } } },
  });
  const data = approval.safeParse(decision?.evaluation);
  const live = bankSession();
  if (live && (!data.success || !data.data.customerEvidence || data.data.policyVersionId !== live.policyId ||
      !z.object({ manualReleaseId:z.literal(live.releaseId) }).safeParse(decision?.evaluation).success)) {
    throw Error('NIDHI_LEDGER_POLICY_REQUIRED');
  }
  const now = new Date();
  if (!decision || decision.financialEvent || decision.actorId === actor.userId ||
      !data.success || decision.evaluatedAt > now || new Date(data.data.facts.observedAt) > now ||
      new Date(data.data.facts.validUntil) <= now) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
  await assertCurrentNidhiLedgerMaker(tx, actor, decision.actorId);
  if (data.data.customerEvidence) {
    const evidence = data.data.customerEvidence;
    const attestation = await tx.nidhiPolicyDecision.findFirst({
      where: { id: evidence.attestationId, ...scope(actor), subjectRef, command },
      select: { actorId: true, evaluation: true },
    });
    const verified = z.object({
      customerEvidence: z.object({
        purpose: z.literal('customer_evidence_review'),
        evidenceId: z.literal(evidence.proposalId),
        review: z.literal('VERIFIED'),
        policyVersionId: z.literal(data.data.policyVersionId),
      }),
    }).safeParse(attestation?.evaluation);
    if (!attestation || !verified.success || data.data.facts.ref !== evidence.attestationId ||
        attestation.actorId === decision.actorId) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
    const verifier = await tx.user.findFirst({
      where: { id: attestation.actorId, tenantId: actor.tenantId, appType: actor.appType, status: 'active', deletedAt: null },
      select: { role: true },
    });
    if (!verifier) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
    await assertSandboxPolicyAuthority(tx, { ...scope(actor), userId: attestation.actorId, role: verifier.role }, 'check');
  }
  const version = await tx.nidhiPolicyVersion.findFirst({
    where: { id: data.data.policyVersionId, tenantId: actor.tenantId, appType: actor.appType,
      appliesFrom: { lte: now }, appliesUntil: { gt: now },
      approval: { is: { approvedAt: { lte: decision.evaluatedAt } } } },
    include: { approval: true },
  });
  if (!version?.approval) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
  const subject = { ...scope(actor), subjectId: subjectRef };
  const facts = data.data.facts;
  const reviewed = new Set(data.data.rules);
  const result = assessNidhiPolicy(command, subject, {
    ...version, status: 'APPROVED', checkerId: version.approval.checkerId,
  }, {
    ...facts, ...subject, command,
    rules: Object.fromEntries(Object.entries(facts.rules).filter(([rule]) => reviewed.has(rule))),
    observedAt: new Date(facts.observedAt), validUntil: new Date(facts.validUntil),
  }, now);
  if (result.status !== 'ALLOW') throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
  await assertNoNidhiComplianceHold(tx, actor, command);
  return decision.actorId;
}

export async function openSandboxLedgerPeriod(tx: Tx, actor: Actor, date: Date) {
  const periodKey = date.toISOString().slice(0, 7);
  const rows = await tx.$queryRaw<{ id: string; status: string }[]>`SELECT id, status FROM accounting_periods
    WHERE tenant_id = ${actor.tenantId} AND app_type = ${actor.appType} AND period_key = ${periodKey}
      AND period_from <= ${date} AND period_to >= ${date} FOR UPDATE`;
  if (rows[0]?.status !== 'open') throw new Error('NIDHI_LEDGER_PERIOD_CLOSED');
  const day = await tx.nidhiLedgerDay.findUnique({
    where: { tenantId_appType_branchId_businessDate: { ...scope(actor), businessDate: date } },
    select: { held: true },
  });
  if (day?.held) throw new Error('NIDHI_LEDGER_RECONCILIATION_HOLD');
  return periodKey;
}

async function prepareEvent(tx: Tx, actor: Actor, source: Source, kind: string, hash: string) {
  const key = { tenantId: actor.tenantId, appType: actor.appType, kind, sourceRef: source.sourceRef, sequence: source.sequence };
  const prior = await tx.nidhiFinancialEvent.findUnique({ where: { tenantId_appType_kind_sourceRef_sequence: key } });
  if (prior && (prior.branchId !== actor.branchId || prior.requestHash !== hash)) {
    throw new Error('NIDHI_LEDGER_SOURCE_CONFLICT');
  }
  return prior;
}

function requestHash(payload: unknown) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

type IntentSource = Omit<Source, 'decisionId' | 'settlementLineId'>;
function intentRef(actor: Actor, { sourceRef, sequence, businessDate }: IntentSource, intent: unknown) {
  return `ledger-${requestHash({ ...scope(actor), sourceRef, sequence, businessDate, intent })}`;
}

/** The maker records this reference in the immutable policy decision before the checker can post. */
export function nidhiPostingIntentRef(actor: Actor, matrix: NidhiPostingMatrix, draft: Omit<Posting, 'decisionId'>) {
  return intentRef(actor, draft, {
    kind: draft.kind, subjectRef: draft.subjectRef, matrixHash: postingMatrixHashForKind(matrix, draft.kind),
    allocation: planNidhiPosting(draft.kind, draft.components).allocation,
    ...(draft.kind === 'loan_v2_bank_receipt'
      ? { quoteHash: draft.loanV2QuoteHash, bankLineId: draft.settlementLineId }
      : isV2LoanReceiptKind(draft.kind)
        ? { quoteHash: draft.loanV2QuoteHash, ...(draft.settlementLineId ? { bankLineId: draft.settlementLineId } : {}) }
        : {}),
    ...(draft.deathClaimProofHash ? { deathClaimProofHash: draft.deathClaimProofHash, bankLineId: draft.settlementLineId } : {}),
    ...(draft.deathClaimBankReference ? { deathClaimBankReference: draft.deathClaimBankReference } : {}),
  });
}

export function nidhiReversalIntentRef(actor: Actor, draft: Omit<Reversal, 'decisionId'>) {
  return intentRef(actor, draft, { kind: 'reversal', originalId: draft.originalId,
    ...(draft.loanV2Return ? { loanV2Return: true, bankLineId: draft.settlementLineId } : {}) });
}

export function sandboxLedgerBusinessDay(value: string) {
  const date = startOfBusinessDayUtc(startOfBusinessDate(value));
  if (date.getUTCFullYear() < 1000) throw new Error('NIDHI_LEDGER_DATE_OUT_OF_RANGE');
  if (date > startOfBusinessDayUtc()) throw new Error('NIDHI_LEDGER_FUTURE_DATE');
  return date;
}

async function mappedJournal(tx: Tx, actor: Actor, plan: Plan, matrix: NidhiPostingMatrix) {
  const keys = [...new Set(plan.lines.map(({ accountId }) => accountId as NidhiPostingKey))];
  const codes = keys.map((key) => matrix.accounts[key]);
  if (codes.some((code) => !code) || new Set(codes).size !== keys.length) throw new Error('NIDHI_LEDGER_ACCOUNT_REQUIRED');
  const accounts = await tx.account.findMany({
    where: { tenantId: actor.tenantId, code: { in: codes as string[] }, isActive: true, deletedAt: null },
    select: { id: true, code: true },
  });
  const ids = new Map(accounts.map((account) => [account.code, account.id]));
  if (keys.some((key) => !ids.has(matrix.accounts[key]!))) throw new Error('NIDHI_LEDGER_ACCOUNT_REQUIRED');
  return { ...plan, lines: plan.lines.map((line) => ({ ...line, accountId: ids.get(matrix.accounts[line.accountId as NidhiPostingKey]!)! })) };
}

async function persistEvent(
  tx: Tx, actor: Actor, source: Source, journal: Plan, cash: Cash | null, input: {
    kind: string; subjectRef: string; matrixHash: string; hash: string; businessDate: Date; periodKey: string;
    allocation: Prisma.InputJsonValue; makerId: string; reversesEventId?: string; settlementAccountId?: string;
    loanBankMatch?: 'FUNDING' | 'RECEIPT_OR_RETURN';
    deathClaimBankReference?: string;
  },
) {
  if (cash?.amount.gt(cashMaximum)) throw new Error('NIDHI_LEDGER_CASH_OVERFLOW');
  const eventId = randomUUID();
  const entry = await tx.journalEntry.create({ data: {
    ...scope(actor), entryDate: input.businessDate, sourceType: NIDHI_JOURNAL_SOURCE, sourceId: eventId,
    dedupKey: buildDedupKey(NIDHI_JOURNAL_SOURCE, actor.tenantId, `${actor.appType}:${input.kind}:${source.sourceRef}:${source.sequence}`),
    totalDebit: journal.totalDebit, totalCredit: journal.totalCredit,
    createdById: input.makerId, approvedById: actor.userId, approvedAt: new Date(),
    voucherType: cash?.type === 'receipt' ? 'Receipt' : cash?.type === 'payment' ? 'Payment' : 'Journal',
    lines: { create: journal.lines.map((line, index) => ({ ...line, lineNo: index + 1 })) },
  }, include: { lines: { select: { id: true, accountId: true } } } });
  if (source.settlementLineId) {
    await verifyManualBankLine(tx, actor, source.settlementLineId);
    const bankLine = entry.lines.find(({ accountId }) => accountId === input.settlementAccountId);
    if (!bankLine || !cash) throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
    const match = await tx.bankStatementLine.updateMany({
      where: { id: source.settlementLineId, matchedJournalLineId: null, status: 'unmatched',
        ...(input.deathClaimBankReference ? {
          reference: input.deathClaimBankReference,
          OR: [{ valueDate: input.businessDate }, { valueDate: null, postingDate: input.businessDate }],
        } : input.loanBankMatch ? {
          reference: input.loanBankMatch === 'FUNDING' ? source.sourceRef : { not: null, notIn: [''] },
          OR: [{ valueDate: input.businessDate }, { valueDate: null, postingDate: input.businessDate }],
        } : { reference: source.sourceRef, postingDate: input.businessDate }),
        debit: cash.type === 'payment' ? cash.amount : 0, credit: cash.type === 'receipt' ? cash.amount : 0,
        statement: { statementFrom: { lte: input.businessDate }, statementTo: { gte: input.businessDate },
          bankAccount: { ...scope(actor), isActive: true, ledgerAccountId: bankLine.accountId } },
      },
      data: { matchedJournalLineId: bankLine.id, status: 'matched', matchedAt: new Date(), matchedById: actor.userId },
    });
    if (match.count !== 1) throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
  }
  for (const line of [...journal.lines].sort((a, b) => a.accountId.localeCompare(b.accountId))) {
    await bumpAccountBalance(tx, line.accountId, input.businessDate, line.debit, line.credit, input.periodKey);
  }
  const cashEntry = cash ? await tx.accountEntry.create({ data: {
    ...scope(actor), entryDate: input.businessDate, type: `nidhi_${cash.type}`, category: cash.category,
    amount: cash.amount, referenceType: NIDHI_JOURNAL_SOURCE, referenceId: eventId, createdBy: actor.userId,
  } }) : null;
  return tx.nidhiFinancialEvent.create({ data: {
    id: eventId, ...scope(actor), kind: input.kind, subjectRef: input.subjectRef, sourceRef: source.sourceRef,
    sequence: source.sequence, businessDate: input.businessDate, matrixHash: input.matrixHash, requestHash: input.hash,
    allocation: input.allocation, policyDecisionId: source.decisionId, journalEntryId: entry.id,
    cashEntryId: cashEntry?.id, bankEvidenceId: source.settlementLineId,
    reversesEventId: input.reversesEventId, outbox: { create: {} },
  } });
}

/** Offline only. The caller may write its product subledger in the same transaction. */
export async function postNidhiSandboxEventInTx(
  tx: Tx, actor: Actor, matrix: NidhiPostingMatrix, input: Posting,
  options?: { allowDividendPayment?: boolean; allowUnclaimedMaturityPayment?: boolean; allowV2LoanOperation?: boolean;
    allowV2DepositSettlement?: boolean; allowV2DeathClaimPayout?: boolean;
    paymentIntentId?: string; paymentEvidenceId?: string },
) {
  await lockSandboxLedger(tx, actor);
  if (input.kind === 'dividend_paid' && !options?.allowDividendPayment) throw new Error('NIDHI_DIVIDEND_OBLIGATION_REQUIRED');
  if (input.kind === 'unclaimed_maturity_paid' && !options?.allowUnclaimedMaturityPayment) {
    throw new Error('NIDHI_UNCLAIMED_APPROVED_CLAIM_REQUIRED');
  }
  if ((input.kind === 'maturity_paid' || input.kind === 'unclaimed_maturity_paid') && !options?.allowV2DeathClaimPayout && await tx.nidhiDepositDeathClaim.count({
    where: { ...scope(actor), accountId: input.subjectRef, OR: [
      { status: 'APPROVED' },
      { status: 'PENDING', OR: [
        { proof: { path: '$.resolvedEntitlement.resolutionEvidenceId', not: Prisma.AnyNull } },
        { proof: { path: '$.postMaturity.evidenceId', not: Prisma.AnyNull } },
      ] },
    ] },
  })) throw new Error('NIDHI_V2_DEATH_CLAIM_APPROVAL_REQUIRED');
  if (isV2LoanReceiptKind(input.kind) && (!options?.allowV2LoanOperation || !input.loanV2QuoteHash)) {
    throw new Error('NIDHI_LOAN_V2_SERVICING_REQUIRED');
  }
  if (isV2LoanAccrualOperationKind(input.kind) && !options?.allowV2LoanOperation) {
    throw new Error('NIDHI_LOAN_V2_SERVICING_REQUIRED');
  }
  if (isV2DepositSettlementKind(input.kind) && !options?.allowV2DepositSettlement) {
    throw new Error('NIDHI_SETTLEMENT_LIABILITY_REQUIRED');
  }
  if ((input.kind === 'loan_repaid' || (input.kind === 'loan_funded' && !options?.allowV2LoanOperation)) &&
      await tx.nidhiSecuredLoan.count({ where: { ...scope(actor), loanId: input.subjectRef, schemeVersionId: { not: null } } })) {
    throw new Error('NIDHI_LOAN_V2_SERVICING_REQUIRED');
  }
  if (input.deathClaimBankReference && (!options?.allowV2DeathClaimPayout || !input.deathClaimProofHash ||
      !input.settlementLineId || !['maturity_paid', 'unclaimed_maturity_paid'].includes(input.kind))) {
    throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
  }
  const source = sourceSchema.parse(input);
  const subjectRef = subjectSchema.parse(input.subjectRef);
  const matrixHash = postingMatrixHashForKind(matrix, input.kind);
  const plan = planNidhiPosting(input.kind, input.components);
  const hash = requestHash({ ...source, subjectRef, matrixHash, allocation: plan.allocation,
    ...(isV2LoanReceiptKind(input.kind) ? { quoteHash: input.loanV2QuoteHash } : {}),
    ...(input.deathClaimProofHash ? { deathClaimProofHash: input.deathClaimProofHash } : {}),
    ...(input.deathClaimBankReference ? { deathClaimBankReference: input.deathClaimBankReference } : {}) });
  const prior = await prepareEvent(tx, actor, source, input.kind, hash);
  if (prior) return { event: prior, replayed: true };
  const makerId = await requireNidhiSandboxDecision(tx, actor, source.decisionId, subjectRef, plan.command,
    nidhiPostingIntentRef(actor, matrix, input));
  if (plan.requiresBankEvidence !== !!source.settlementLineId) throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
  if (bankSession() && bankSession()?.date !== source.businessDate) throw Error('NIDHI_EXECUTION_DATE_INVALID');
  const date = sandboxLedgerBusinessDay(source.businessDate);
  const periodKey = await openSandboxLedgerPeriod(tx, actor, date);
  if (input.kind === 'branch_transfer_out' || input.kind === 'branch_transfer_in') {
    if (subjectRef === actor.branchId) throw new Error('NIDHI_LEDGER_TRANSFER_SCOPE');
    await assertSandboxPolicyAuthority(tx, { ...actor, branchId: subjectRef }, 'check');
    if (input.kind === 'branch_transfer_in') {
      const sent = await tx.nidhiFinancialEvent.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, branchId: subjectRef, subjectRef: actor.branchId,
          kind: 'branch_transfer_out', sourceRef: source.sourceRef, sequence: source.sequence,
          matrixHash, businessDate: { lte: date }, reversal: { is: null } },
        select: { journal: { select: { totalDebit: true } } },
      });
      if (!sent?.journal.totalDebit.eq(plan.totalDebit)) throw new Error('NIDHI_LEDGER_TRANSFER_UNMATCHED');
    }
  }
  const journal = await mappedJournal(tx, actor, plan, usesV2LoanInterestIncomeAccount(input.kind) ? {
    ...matrix, accounts: { ...matrix.accounts, interest_income: matrix.v2LoanInterestIncomeAccount },
  } : matrix);
  const cashKeys = new Set(['branch_cash', 'agent_cash']);
  const cashAmount = plan.allocation.reduce((total, { debitKey, creditKey, amount }) =>
    cashKeys.has(debitKey) || cashKeys.has(creditKey) ? total.plus(amount) : total, new Prisma.Decimal(0));
  await requireNidhiBranchAuthority(tx, actor, {
    action: input.kind, subject: subjectRef, intent: hash, requesterId: makerId, amount: journal.totalDebit, cash: cashAmount,
  });
  const bankIndex = plan.lines.findIndex((line) => line.accountId === 'bank_account');
  const accountIds = new Map(plan.lines.map((line, index) => [line.accountId, journal.lines[index].accountId]));
  const event = await persistEvent(tx, actor, source, journal, plan.cash, {
    kind: input.kind, subjectRef, matrixHash, hash, businessDate: date, periodKey, makerId,
    deathClaimBankReference: input.deathClaimBankReference,
    allocation: plan.allocation.map((line) => ({
      ...line, debitAccountId: accountIds.get(line.debitKey)!, creditAccountId: accountIds.get(line.creditKey)!,
    })),
    settlementAccountId: journal.lines[bankIndex]?.accountId,
    loanBankMatch: isV2LoanBankReceiptKind(input.kind) ? 'RECEIPT_OR_RETURN'
      : input.kind === 'loan_funded' && options?.allowV2LoanOperation ? 'FUNDING' : undefined,
  });
  if (options?.paymentEvidenceId) {
    const claimed = await tx.nidhiPaymentEvidence.updateMany({
      where: { id: options.paymentEvidenceId, ...scope(actor), consumedByEventId: null, state: 'VERIFIED' },
      data: { consumedByEventId: event.id },
    });
    if (claimed.count !== 1) throw new Error('NIDHI_PAYMENT_EVIDENCE_ALREADY_CONSUMED');
  }
  if (options?.paymentIntentId) {
    const linked = await tx.nidhiPaymentIntent.updateMany({
      where: {
        id: options.paymentIntentId, ...scope(actor), financialEventId: null,
        approvalState: 'APPROVED', settlementState: { in: ['UNSETTLED', 'PENDING_EVIDENCE'] },
      },
      data: {
        settlementState: 'POSTED', evidenceState: 'VERIFIED',
        financialEventId: event.id, journalEntryId: event.journalEntryId,
        cashEntryId: event.cashEntryId,
        ...(event.bankEvidenceId ? { bankLineId: event.bankEvidenceId } : {}),
      },
    });
    if (linked.count !== 1) throw new Error('NIDHI_PAYMENT_INTENT_STATE_CONFLICT');
  }
  return { event, replayed: false };
}

export async function reverseNidhiSandboxEventInTx(
  tx: Tx, actor: Actor, input: Reversal,
  options?: { allowDepositAccrualCorrection?: boolean; allowPayoutSplitReversal?: boolean; allowDividendReturn?: boolean;
    allowV2LoanReceiptReturn?: boolean; allowV2LoanAdjustmentReversal?: boolean },
) {
  await lockSandboxLedger(tx, actor);
  const source = sourceSchema.parse(input);
  const kind = 'reversal';
  const hash = requestHash({ ...source, originalId: input.originalId, ...(input.loanV2Return ? { loanV2Return: true } : {}) });
  const prior = await prepareEvent(tx, actor, source, kind, hash);
  if (prior) return { event: prior, replayed: true };
  const original = await tx.nidhiFinancialEvent.findFirst({
    where: { id: input.originalId, ...scope(actor) },
    include: {
      shareSubscription: { select: { allotment: { select: { event: { select: { reversal: { select: { id: true } } } } } } } },
      journal: { include: { lines: { orderBy: { lineNo: 'asc' } } } },
      cashEntry: true, reversal: { select: { id: true } },
      bankEvidence: { select: { matchedJournalLine: { select: { accountId: true } } } },
      depositContribution: { select: { accountId: true, valueDate: true } },
      splitPayoutAttempts: { take: 1, select: { id: true } },
      settlementLiability: { select: { id: true } },
      settlementPayout: { select: { id: true } },
    },
  });
  if (!original || original.reversesEventId || original.reversal) throw new Error('NIDHI_LEDGER_NOT_REVERSIBLE');
  if ((isV2LoanReceiptKind(original.kind) && (!options?.allowV2LoanReceiptReturn || !input.loanV2Return)) ||
      (input.loanV2Return && !isV2LoanReceiptKind(original.kind)) ||
      (isV2LoanAccrualOperationKind(original.kind) && !options?.allowV2LoanAdjustmentReversal) ||
      (original.kind === 'loan_funded' && await tx.nidhiSecuredLoan.count({
        where: { ...scope(actor), loanId: original.subjectRef, schemeVersionId: { not: null } },
      }))) throw new Error('NIDHI_LOAN_V2_SERVICING_REQUIRED');
  if (original.kind === 'dividend_declared' || (original.kind === 'dividend_paid' && !options?.allowDividendReturn)) {
    throw new Error('NIDHI_DIVIDEND_REVERSAL_REVIEW_REQUIRED');
  }
  if (original.splitPayoutAttempts.length && !options?.allowPayoutSplitReversal) throw new Error('NIDHI_BANK_SPLIT_RETURN_REQUIRED');
  if (original.settlementLiability || original.settlementPayout ||
      (['maturity_paid', 'unclaimed_maturity_paid'].includes(original.kind) && original.sourceRef.startsWith('claim-pay-')) ||
      isV2DepositSettlementKind(original.kind)) {
    throw new Error('NIDHI_SETTLEMENT_REVERSAL_REVIEW_REQUIRED');
  }
  if (original.kind === 'maturity_unclaimed' && await tx.nidhiDepositSettlement.findFirst({ where: {
    ...scope(actor), accountId: original.subjectRef, status: { in: ['UNCLAIMED', 'PAID'] },
    id: original.sourceRef.slice('settle-unclaimed-'.length),
  }, select: { id: true } })) throw new Error('NIDHI_SETTLEMENT_REVERSAL_REVIEW_REQUIRED');
  if (!options?.allowDepositAccrualCorrection && original.depositContribution && (
    await tx.nidhiDepositAccrual.count({
      where: { ...scope(actor), accountId: original.depositContribution.accountId, through: { gt: original.depositContribution.valueDate },
        event: { ...scope(actor), reversal: { is: null } } },
    }) > 0 ||
    await tx.nidhiDepositAccrualRevision.count({
      where: { ...scope(actor), accountId: original.depositContribution.accountId, through: { gt: original.depositContribution.valueDate },
        event: { ...scope(actor), reversal: { is: null } } },
    }) > 0
  )) throw new Error('NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED');
  if (original.kind === 'branch_transfer_in' || (original.kind === 'branch_transfer_out' && await tx.nidhiFinancialEvent.findFirst({
    where: { tenantId: actor.tenantId, appType: actor.appType, kind: 'branch_transfer_in', branchId: original.subjectRef,
      subjectRef: actor.branchId, sourceRef: original.sourceRef, sequence: original.sequence },
    select: { id: true },
  }))) throw new Error('NIDHI_LEDGER_TRANSFER_PAIRED');
  const makerId = await requireNidhiSandboxDecision(tx, actor, source.decisionId, original.subjectRef, 'correctFinancialEvent',
    nidhiReversalIntentRef(actor, input));
  if (original.shareSubscription?.allotment?.event.reversal === null) throw new Error('NIDHI_SHARE_ALLOTMENT_MUST_REVERSE_FIRST');
  if (!!original.bankEvidenceId !== !!source.settlementLineId) throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
  const date = sandboxLedgerBusinessDay(source.businessDate);
  if (date < original.businessDate) throw new Error('NIDHI_LEDGER_REVERSAL_DATE');
  const periodKey = await openSandboxLedgerPeriod(tx, actor, date);
  const journal = prepareDecimalJournalReversal(scope(actor), original.journal);
  const cash = original.cashEntry;
  const movement = ['branch_transfer_in', 'branch_transfer_out', 'cash_handover'].includes(original.kind);
  await requireNidhiBranchAuthority(tx, actor, {
    action: kind, subject: original.subjectRef, intent: hash, requesterId: makerId, amount: journal.totalDebit,
    cash: movement ? journal.totalDebit : cash?.category === 'cash' ? cash.amount : new Prisma.Decimal(0),
  });
  const event = await persistEvent(tx, actor, source, journal, cash ? {
    type: cash.type === 'nidhi_receipt' ? 'payment' : 'receipt', category: cash.category, amount: cash.amount,
  } : null, {
    kind, subjectRef: original.subjectRef, matrixHash: original.matrixHash, hash, businessDate: date,
    periodKey, makerId, reversesEventId: original.id, allocation: original.allocation as Prisma.InputJsonValue,
    settlementAccountId: original.bankEvidence?.matchedJournalLine?.accountId,
    loanBankMatch: input.loanV2Return && isV2LoanBankReceiptKind(original.kind) ? 'RECEIPT_OR_RETURN' : undefined,
  });
  await tx.nidhiPaymentIntent.updateMany({
    where: { ...scope(actor), financialEventId: original.id, settlementState: 'POSTED' },
    data: { settlementState: 'REVERSED', evidenceState: 'RETURNED', reversingEventId: event.id },
  });
  await tx.nidhiPaymentEvidence.updateMany({
    where: { ...scope(actor), consumedByEventId: original.id },
    data: { state: 'RETURNED' },
  });
  return { event, replayed: false };
}

// Closure checks reconstruct the signed quote and verify delegated authority under the tenant lock.
export const closureTransactionOptions = { timeout: 20_000 } as const;

/** Retries the complete caller-owned transaction. Keep external effects in the outbox. */
export async function runNidhiLedgerTransaction<T>(work: (tx: Tx) => Promise<T>, options?: { timeout: number }): Promise<T> {
  if (!bankSession() && !isNidhiSandboxLedgerWriteAllowed()) throw new Error('NIDHI_LEDGER_DISABLED');
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(work, { ...options, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    } catch (error) {
      if (error instanceof NidhiBranchAuthorityRequired) await queueNidhiBranchAuthorityReview(error.request);
      if (attempt === 3 || !(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034') throw error;
    }
  }
}
