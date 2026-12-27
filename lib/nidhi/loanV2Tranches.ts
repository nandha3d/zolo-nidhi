import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  closureTransactionOptions,
  lockSandboxLedger,
  nidhiPostingIntentRef,
  openSandboxLedgerPeriod,
  postNidhiSandboxEventInTx,
  runNidhiLedgerTransaction,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import { readLoanSecurity, requireNoBorrowerDefault } from './loanSecurity';
import { depositCalendarDay } from './deposits/calculation';
import { DepositDecimal } from './deposits/terms';
import { readV2LoanContract } from './loanV2Contract';
import {
  readEffectiveV2LoanDisbursementsPagedInTx,
  readLatestEffectiveV2LoanReceiptDateInTx,
} from './loanV2ReceiptReader';
import { resolveV2LoanReceiptMatrix } from './loanV2Servicing';
import type { NidhiPolicyActor } from './policyStore';
import { STARTER_STATUTORY_CLAUSES } from './regulatory/clauseCatalogue';
import { evaluateStatutoryComplianceInTx, persistEvaluationSnapshotInTx } from './regulatory/evaluator';

type Tx = Prisma.TransactionClient;
type Scope = Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export const loanV2TrancheQuoteInput = z
  .object({
    loanId: nidhiReference,
    requestKey: nidhiReference,
    businessDate: z.iso.date(),
    amount: nidhiMoney,
    settlementLineId: nidhiReference.optional(),
  })
  .strict();

export const loanV2TrancheExecuteInput = z
  .object({
    quote: loanV2TrancheQuoteInput.omit({ settlementLineId: true }),
    expectedQuoteHash: nidhiEvidenceHash,
    settlementLineId: nidhiReference,
    decisionId: nidhiReference,
  })
  .strict();

export type LoanV2TrancheQuoteInput = z.output<typeof loanV2TrancheQuoteInput>;
export type LoanV2TrancheExecuteInput = z.output<typeof loanV2TrancheExecuteInput>;

export function trancheSourceRef(actor: NidhiPolicyActor, loanId: string, requestKey: string) {
  return `loan-tranche-${digest([{ tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId }, loanId, requestKey])}`;
}

export async function readEffectiveV2LoanTranches(
  tx: Pick<Tx, 'nidhiFinancialEvent'>,
  scope: Scope,
  loanId: string,
  initialFundingEventId: string,
  initialPrincipal: string,
) {
  return readEffectiveV2LoanDisbursementsPagedInTx(tx, scope, loanId, initialFundingEventId, initialPrincipal);
}

async function computeTrancheQuoteInTx(
  tx: Tx,
  actor: NidhiPolicyActor,
  input: Omit<LoanV2TrancheQuoteInput, 'settlementLineId'>,
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const date = sandboxLedgerBusinessDay(input.businessDate);
  const amount = new DepositDecimal(input.amount);
  if (!amount.gt(0)) throw new Error('NIDHI_LOAN_TRANCHE_INVALID');

  const secured = await tx.nidhiSecuredLoan.findFirst({
    where: { ...scope, loanId: input.loanId, schemeVersionId: { not: null } },
  });
  const loan = await tx.loan.findFirst({
    where: { ...scope, id: input.loanId, deletedAt: null },
  });
  if (!secured || !loan) throw new Error('NIDHI_LOAN_NOT_FOUND');

  const signed = readV2LoanContract(scope, secured);
  if (signed.contract.terms.allowMultiTranche !== true) {
    throw new Error('NIDHI_LOAN_MULTI_TRANCHE_DISABLED');
  }
  if (!['active', 'overdue'].includes(loan.status) || secured.collateralReleaseStatus !== 'ACTIVE' || !secured.fundingEventId) {
    throw new Error('NIDHI_LOAN_NOT_ACTIVE_FOR_TRANCHE');
  }

  const maturityDate = signed.projection.schedule.at(-1)!.dueDate;
  if (input.businessDate < signed.contract.startDate || input.businessDate >= maturityDate) {
    throw new Error('NIDHI_LOAN_TRANCHE_DATE_INVALID');
  }

  const [{ totalFundedPrincipal, maxSequence, events: fundingEvents }, latestReceiptDateRaw] = await Promise.all([
    readEffectiveV2LoanTranches(tx, scope, loan.id, secured.fundingEventId, signed.contract.principal),
    readLatestEffectiveV2LoanReceiptDateInTx(tx, scope, loan.id),
  ]);

  const latestFundingDate = fundingEvents.at(-1)?.businessDate.toISOString().slice(0, 10) ?? signed.contract.startDate;
  const latestReceiptDate = latestReceiptDateRaw ?? signed.contract.startDate;
  const latestEventDate = latestFundingDate > latestReceiptDate ? latestFundingDate : latestReceiptDate;
  if (input.businessDate < latestEventDate) {
    throw new Error('NIDHI_LOAN_TRANCHE_BACKDATED');
  }

  const [scheme, terms, activeLoans] = await Promise.all([
    tx.nidhiLoanSchemeVersion.findFirst({
      where: { ...scope, id: signed.contract.schemeVersionId },
      select: { maxPrincipal: true, maxLtvPct: true },
    }),
    tx.nidhiLendingPolicyTerms.findFirst({
      where: { id: signed.contract.lendingTermsId, tenantId: actor.tenantId, appType: actor.appType },
      select: { maxLtvPct: true, memberExposureCap: true },
    }),
    tx.loan.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        customerId: loan.customerId,
        status: { in: ['sanctioned', 'active', 'overdue', 'npa'] },
        deletedAt: null,
      },
      select: { principal: true, outstandingPrincipal: true },
    }),
  ]);

  if (!scheme || !terms) throw new Error('NIDHI_LOAN_SCHEME_NOT_FOUND');

  const newTotalDisbursed = new DepositDecimal(totalFundedPrincipal).plus(amount);
  if (newTotalDisbursed.gt(scheme.maxPrincipal.toFixed(2))) {
    throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
  }

  const currentOutstanding = new DepositDecimal((loan.outstandingPrincipal ?? loan.principal).toFixed(2));
  const newOutstanding = currentOutstanding.plus(amount);
  await requireNoBorrowerDefault(tx, actor, loan.customerId);
  const packet = await readLoanSecurity(tx, actor, signed.contract, date, loan.id);
  if (packet && newOutstanding.gt(packet.record.maxLoanable)) throw new Error('NIDHI_LTV_EXCEEDED');

  const currentExposure = activeLoans.reduce(
    (sum, row) => sum.plus((row.outstandingPrincipal ?? row.principal).toFixed(2)),
    new DepositDecimal(0),
  );
  const memberCap = new DepositDecimal(terms.memberExposureCap.toFixed(2));
  if (currentExposure.plus(amount).gt(memberCap)) {
    throw new Error('NIDHI_MEMBER_EXPOSURE_CAP_EXCEEDED');
  }

  const maxLtvPct = DepositDecimal.min(scheme.maxLtvPct.toFixed(6), terms.maxLtvPct.toFixed(6));
  let assessedValue = new DepositDecimal(0);

  if (signed.contract.collateralClass === 'FD_LIEN') {
    const fd = await tx.nidhiDepositAccount.findFirst({
      where: { ...scope, id: signed.contract.collateralId, kind: 'FD', status: 'active' },
      select: { contractedAmount: true, maturityDate: true },
    });
    if (!fd || fd.maturityDate < depositCalendarDay(maturityDate)) {
      throw new Error('NIDHI_FD_EVIDENCE_REQUIRED');
    }
    assessedValue = new DepositDecimal(fd.contractedAmount.toFixed(2));
  } else if (signed.contract.collateralClass === 'GOLD') {
    const gold = await tx.goldLoanCollateral.findFirst({
      where: { id: signed.contract.collateralId, tenantId: actor.tenantId, branchId: actor.branchId, customerId: loan.customerId },
      select: { assessedValue: true, releaseStatus: true },
    });
    if (!gold?.assessedValue || gold.releaseStatus !== 'pledged') {
      throw new Error('NIDHI_GOLD_COLLATERAL_NOT_FOUND');
    }
    assessedValue = new DepositDecimal(gold.assessedValue.toFixed(2));
  } else {
    const prop = await tx.propertyCollateral.findFirst({
      where: { id: signed.contract.collateralId, tenantId: actor.tenantId, branchId: actor.branchId, customerId: loan.customerId },
      select: { marketValue: true, mortgageStatus: true },
    });
    if (!prop?.marketValue || prop.mortgageStatus !== 'mortgaged') {
      throw new Error('NIDHI_PROPERTY_COLLATERAL_NOT_FOUND');
    }
    assessedValue = new DepositDecimal(prop.marketValue.toFixed(2));
  }

  if (newOutstanding.times(100).gt(assessedValue.times(maxLtvPct))) {
    throw new Error('NIDHI_LTV_EXCEEDED');
  }

  const newLtvPct = newOutstanding.times(100).div(assessedValue).toDecimalPlaces(2, DepositDecimal.ROUND_HALF_UP).toFixed(2);
  const remainingExposureCap = DepositDecimal.max(0, memberCap.minus(currentExposure.plus(amount))).toFixed(2);
  const sequence = maxSequence + 1;
  const sourceRef = trancheSourceRef(actor, loan.id, input.requestKey);

  const payload = {
    ...scope,
    loanId: loan.id,
    loanCode: loan.loanCode,
    sourceRef,
    sequence,
    businessDate: input.businessDate,
    amount: amount.toFixed(2),
    existingTotalFunded: totalFundedPrincipal,
    newTotalDisbursed: newTotalDisbursed.toFixed(2),
    newOutstanding: newOutstanding.toFixed(2),
    newLtvPct,
    maxLtvPct: maxLtvPct.toFixed(2),
    remainingExposureCap,
    contractHash: secured.quoteHash,
  };

  return {
    ...payload,
    quoteHash: digest(payload),
    date,
    loan,
    secured,
  };
}

export function quoteV2LoanTranche(actor: NidhiPolicyActor, matrix: NidhiPostingMatrix, rawInput: unknown) {
  const input = loanV2TrancheQuoteInput.parse(rawInput);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    const { date, loan, secured, ...quote } = await computeTrancheQuoteInTx(tx, actor, {
      loanId: input.loanId,
      requestKey: input.requestKey,
      businessDate: input.businessDate,
      amount: input.amount,
    });
    void loan;
    void secured;
    if (!input.settlementLineId) return { ...quote, decisionRef: null };
    const line = await tx.bankStatementLine.findFirst({
      where: {
        id: input.settlementLineId,
        reference: { not: null, notIn: [''] },
        status: 'unmatched',
        matchedJournalLineId: null,
        credit: 0,
        debit: quote.amount,
        OR: [{ valueDate: date }, { valueDate: null, postingDate: date }],
        statement: {
          statementFrom: { lte: date },
          statementTo: { gte: date },
          bankAccount: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            branchId: actor.branchId,
            isActive: true,
            ledgerAccount: { code: matrix.accounts.bank_account },
          },
        },
      },
      select: { id: true },
    });
    if (!line) throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
    const approvedMatrix = await resolveV2LoanReceiptMatrix(tx, actor, matrix);
    const decisionRef = nidhiPostingIntentRef(actor, approvedMatrix, {
      kind: 'loan_funded',
      subjectRef: quote.loanId,
      sourceRef: quote.sourceRef,
      sequence: quote.sequence,
      businessDate: quote.businessDate,
      components: { principal: quote.amount },
    });
    return { ...quote, decisionRef };
  }, closureTransactionOptions);
}

export function executeV2LoanTranche(actor: NidhiPolicyActor, matrix: NidhiPostingMatrix, rawInput: unknown) {
  const input = loanV2TrancheExecuteInput.parse(rawInput);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
    const approvedMatrix = await resolveV2LoanReceiptMatrix(tx, actor, matrix);
    const sourceRef = trancheSourceRef(actor, input.quote.loanId, input.quote.requestKey);

    const prior = await tx.nidhiFinancialEvent.findFirst({
      where: { ...scope, subjectRef: input.quote.loanId, kind: 'loan_funded', sourceRef },
    });
    if (prior) {
      if (prior.policyDecisionId !== input.decisionId || prior.bankEvidenceId !== input.settlementLineId) {
        throw new Error('NIDHI_LOAN_TRANCHE_CONFLICT');
      }
      const { event } = await postNidhiSandboxEventInTx(
        tx,
        actor,
        approvedMatrix,
        {
          kind: 'loan_funded',
          subjectRef: input.quote.loanId,
          sourceRef: prior.sourceRef,
          sequence: prior.sequence,
          businessDate: input.quote.businessDate,
          components: { principal: new DepositDecimal(input.quote.amount).toFixed(2) },
          decisionId: input.decisionId,
          settlementLineId: input.settlementLineId,
        },
        { allowV2LoanOperation: true },
      );
      return { loanId: input.quote.loanId, eventId: event.id, replayed: true };
    }

    const { date, loan, ...quote } = await computeTrancheQuoteInTx(tx, actor, input.quote);
    if (quote.quoteHash !== input.expectedQuoteHash) {
      throw new Error('NIDHI_LOAN_TRANCHE_STALE');
    }
    await openSandboxLedgerPeriod(tx, actor, date);

    const evaluation = await evaluateStatutoryComplianceInTx(tx, actor, {
      command: 'fundSecuredLoan',
      subjectRef: loan.id,
      stage: 'EXECUTE',
      existingObligation: true,
      targetKind: 'disburseLoanTranche',
      targetPayload: { loanId: loan.id, amount: quote.amount, businessDate: quote.businessDate },
    });
    const covered = new Set(evaluation.clauseResults.map((result) => result.clauseCode));
    if (
      evaluation.overallDisposition !== 'ALLOW' ||
      STARTER_STATUTORY_CLAUSES.some(
        (clause) => clause.commands.includes('fundSecuredLoan') && !covered.has(clause.clauseCode),
      )
    ) {
      throw new Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
    }

    const { event } = await postNidhiSandboxEventInTx(
      tx,
      actor,
      approvedMatrix,
      {
        kind: 'loan_funded',
        subjectRef: loan.id,
        sourceRef: quote.sourceRef,
        sequence: quote.sequence,
        businessDate: quote.businessDate,
        components: { principal: quote.amount },
        decisionId: input.decisionId,
        settlementLineId: input.settlementLineId,
      },
      { allowV2LoanOperation: true },
    );

    await tx.loan.update({
      where: { id: loan.id, ...scope },
      data: {
        principal: loan.principal.plus(quote.amount),
        disbursed: loan.disbursed.plus(quote.amount),
        outstandingPrincipal: (loan.outstandingPrincipal ?? loan.principal).plus(quote.amount),
      },
    });

    await persistEvaluationSnapshotInTx(tx, {
      actor,
      evaluation,
      policyDecisionId: input.decisionId,
      financialEventId: event.id,
      payloadHash: quote.quoteHash,
      stage: 'EXECUTE',
      subjectRef: loan.id,
      checkerId: actor.userId,
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_v2_loan_tranche_disbursed',
        entityType: 'loan',
        entityId: loan.id,
        newValue: JSON.stringify({
          eventId: event.id,
          sourceRef: quote.sourceRef,
          sequence: quote.sequence,
          amount: quote.amount,
          businessDate: quote.businessDate,
          quoteHash: quote.quoteHash,
        }),
      },
    });

    return { loanId: loan.id, eventId: event.id, replayed: false };
  }, closureTransactionOptions);
}
