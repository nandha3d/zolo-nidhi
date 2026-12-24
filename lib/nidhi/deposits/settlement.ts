import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import {
  lockSandboxLedger,
  postNidhiSandboxEventInTx,
  requireNidhiSandboxDecision,
  runNidhiLedgerTransaction,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { nidhiApprovalIntentRef, nidhiEvidenceHash, nidhiReference } from '../approvalIntent';
import { requireCurrentPolicyVersion, requireNidhiDepositShareEligibility, requireNidhiMember } from '../membership/members';
import { recordShareRestrictionSnapshotInTx } from '../membership/shareRestrictions';
import {
  computeDeceasedClaimInterestRate,
  deceasedClaimSpecialRuleSchema,
} from '../membership/shareClaimsRules';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';
import {
  assertNidhiDepositUnencumberedInTx,
  getActiveDepositReservation,
  lockNidhiMemberAndDeposits,
  releaseNidhiDepositReservationInTx,
  reserveNidhiDepositInTx,
} from './accountLocks';
import { assertNidhiDepositCapacity, contractedDepositQuote, scopedDepositAccount } from './accounts';
import { effectiveAccrualsByCutoff } from './accrual';
import { cumulativeDepositInterest, actualDepositInterest, compoundQuarterlyDepositInterest, depositCalendarDay } from './calculation';
import { quoteNidhiDepositInTx } from './products';
import { computeCumulativeWithholding, wholeCalendarMonthsBetween } from '../phase3Calculators';
import { DepositDecimal, depositMonths } from './terms';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;

const dayMs = 86_400_000;

export const settlementTypeSchema = z.enum([
  'MATURITY',
  'PREMATURE_CLOSURE',
  'DECEASED_CLAIM',
  'RENEWAL',
]);

export const quoteSettlementInputSchema = z.object({
  accountId: nidhiReference,
  requestKey: nidhiReference,
  settlementType: settlementTypeSchema,
  requestedDate: z.iso.date(),
  businessDate: z.iso.date(),
  evidenceHash: nidhiEvidenceHash,
  policyVersionId: nidhiReference,
  claimantName: z.string().trim().min(2).max(191).optional(),
  claimantRelation: z.string().trim().min(2).max(64).optional(),
  legalApprovalRef: nidhiReference.optional(),
  specialInterestRule: deceasedClaimSpecialRuleSchema.optional(),
  payoutDestinationAccount: z.string().trim().min(4).max(64).optional(),
  payoutDestinationReviewRef: nidhiReference.optional(),
}).strict();

export type QuoteNidhiSettlementInput = z.input<typeof quoteSettlementInputSchema>;

function wholeElapsedMonths(from: Date, to: Date): number {
  return wholeCalendarMonthsBetween(from.toISOString().slice(0, 10), to.toISOString().slice(0, 10));
}

export async function getNidhiDepositPositionInTx(
  tx: Tx,
  actor: Pick<Actor, 'tenantId' | 'appType' | 'branchId'>,
  accountId: string,
  asOfDate: Date,
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const account = await scopedDepositAccount(tx, actor as Actor, accountId);
  const { terms, quote } = contractedDepositQuote(account);

  const contributions = await tx.nidhiDepositContribution.findMany({
    where: {
      ...scope,
      accountId,
      valueDate: { lte: asOfDate },
      event: { ...scope, businessDate: { lte: asOfDate }, NOT: { reversal: { is: { ...scope, businessDate: { lte: asOfDate } } } } },
    },
    select: { id: true, amount: true, valueDate: true },
    orderBy: { valueDate: 'asc' },
  });

  const fundedPrincipal = contributions.reduce(
    (sum, row) => sum.plus(row.amount),
    new DepositDecimal(0),
  );

  const cutoffs = await effectiveAccrualsByCutoff(tx, actor, accountId, asOfDate);
  const recognizedGrossAccrual = cutoffs
    .filter((c) => c.through <= asOfDate.toISOString().slice(0, 10))
    .reduce((sum, c) => sum.plus(c.effectiveAmount), new DepositDecimal(0));

  const paidEvents = await tx.nidhiFinancialEvent.findMany({
    where: {
      ...scope,
      subjectRef: accountId,
      kind: { in: ['interest_paid', 'interest_capitalized'] },
      businessDate: { lte: asOfDate },
      NOT: { reversal: { is: { ...scope, businessDate: { lte: asOfDate } } } },
    },
    select: { id: true, allocation: true },
  });

  const splitPayments = await tx.nidhiPayoutAttempt.findMany({
    where: { ...scope, obligation: { ...scope, accountId }, splitSettlementEvent: { is: { ...scope,
      businessDate: { lte: asOfDate }, OR: [
        { reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: asOfDate } } } },
      ],
    } } },
    select: { splitSettlementEventId: true, grossAmount: true },
  });

  let interestAlreadyPaid = new DepositDecimal(0);
  for (const ev of paidEvents) {
    const alloc = Array.isArray(ev.allocation) ? (ev.allocation as Array<{ component?: string; amount?: string }>) : [];
    for (const item of alloc) {
      if (item.amount && (item.component === 'net' || item.component === 'withholding' || item.component === 'interest')) {
        interestAlreadyPaid = interestAlreadyPaid.plus(item.amount);
      }
    }
  }

  for (const payment of splitPayments) interestAlreadyPaid = interestAlreadyPaid.plus(payment.grossAmount);
  const activeReservation = await getActiveDepositReservation(tx, scope, accountId);

  return {
    account,
    terms,
    quote,
    contributions: contributions.map((c) => ({
      id: c.id,
      valueDate: c.valueDate.toISOString().slice(0, 10),
      amount: c.amount.toFixed(2),
    })),
    fundedPrincipal: fundedPrincipal.toFixed(2),
    recognizedGrossAccrual: recognizedGrossAccrual.toFixed(2),
    interestAlreadyPaid: interestAlreadyPaid.toFixed(2),
    paidEventIds: [...new Set([...paidEvents.map(({ id }) => id), ...splitPayments.flatMap(({ splitSettlementEventId }) =>
      splitSettlementEventId ? [splitSettlementEventId] : [])])].sort(),
    accrualEventIds: cutoffs.map(({ latestEventId }) => latestEventId),
    activeReservation,
  };
}

async function computeSettlementQuote(tx: Tx, actor: Actor, input: z.infer<typeof quoteSettlementInputSchema>) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const reqDate = depositCalendarDay(input.requestedDate);
  const bDate = sandboxLedgerBusinessDay(input.businessDate);

  if (reqDate > bDate) throw new Error('NIDHI_SETTLEMENT_FUTURE_VALUE_DATE');
  const governance = await requireCurrentPolicyVersion(tx, actor, input.policyVersionId);
  const accountMeta = await scopedDepositAccount(tx, actor, input.accountId);
  await lockNidhiMemberAndDeposits(tx, scope, accountMeta.memberProfileId, [input.accountId]);
  await assertNidhiDepositUnencumberedInTx(tx, scope, input.accountId);

  const pos = await getNidhiDepositPositionInTx(tx, actor, input.accountId, reqDate);
  if (!pos.account.productVersion.approvedAt || reqDate < pos.account.openedOn) throw new Error('NIDHI_SETTLEMENT_CONTRACT_REQUIRED');
  if (pos.account.status !== 'active') throw new Error('NIDHI_SETTLEMENT_ACCOUNT_STATE');
  const fundedPrincipal = new DepositDecimal(pos.fundedPrincipal);
  if (!fundedPrincipal.gt(0)) throw new Error('NIDHI_SETTLEMENT_UNFUNDED');

  const elapsedDays = Math.max(0, Math.round((reqDate.getTime() - pos.account.openedOn.getTime()) / dayMs));
  const elapsedMonths = wholeElapsedMonths(pos.account.openedOn, reqDate);
  const dbClosurePolicy = pos.terms.closurePolicyRef
    ? await tx.nidhiClosurePolicyRevision.findFirst({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          ...(pos.terms.calculation === 'DEPOSIT_V2' ? { id: pos.terms.closurePolicyRef, branchId: actor.branchId } : { policyCode: pos.terms.closurePolicyRef }),
          depositKind: pos.account.kind,
          approvedAt: { not: null },
          effectiveFrom: { lte: pos.account.openedOn },
          effectiveTo: { gt: pos.account.openedOn },
        },
        orderBy: { revisionNumber: 'desc' },
      })
    : null;
  const resolvedClosure = dbClosurePolicy
    ? {
        policyMode: pos.terms.settlementPolicy?.prematureClosure?.policyMode ?? ('STATUTORY_RULE_13_6' as const),
        minLockInMonths: dbClosurePolicy.minLockInMonths,
        noInterestBeforeMonths: dbClosurePolicy.noInterestBeforeMonths,
        penaltyRateReductionPct: dbClosurePolicy.penaltyRateReductionPct.toFixed(6),
        elapsedRates: Array.isArray(dbClosurePolicy.elapsedRateScheduleJson)
          ? (dbClosurePolicy.elapsedRateScheduleJson as Array<{ fromMonths: number; toMonths: number; annualRate: string }>)
          : [],
      }
    : pos.terms.settlementPolicy?.prematureClosure;
  const policy = pos.terms.settlementPolicy;
  let taxWithheld = new DepositDecimal(0);
  const interestAlreadyPaid = new DepositDecimal(pos.interestAlreadyPaid);

  let status: 'QUOTED' | 'REVIEW_REQUIRED' = 'QUOTED';
  let reviewReason: string | null = null;
  let eligibleRate = new DepositDecimal(pos.quote.annualRate);
  let grossEarned = new DepositDecimal(0);

  if (input.settlementType === 'MATURITY' || input.settlementType === 'RENEWAL') {
    if (reqDate < pos.account.maturityDate || (pos.terms.calculation === 'DEPOSIT_V2' && input.requestedDate < pos.quote.maturityPayoutDate)) throw new Error('NIDHI_SETTLEMENT_NOT_MATURED');
    grossEarned = pos.terms.calculation === 'DEPOSIT_V2'
      ? cumulativeDepositInterest(pos.terms, pos.quote, pos.quote.maturityDate, pos.contributions)
      : pos.terms.calculation === 'SIMPLE_EQUAL_MONTHS'
      ? new DepositDecimal(pos.quote.grossInterest)
      : pos.terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365'
        ? compoundQuarterlyDepositInterest(
            pos.quote.openedOn,
            pos.quote.maturityDate,
            fundedPrincipal.toFixed(2),
            eligibleRate.toFixed(6),
            pos.terms.rounding,
            pos.terms.monthEnd === 'PRESERVE_END',
          )
        : actualDepositInterest(
            pos.contributions,
            pos.quote.maturityDate,
            eligibleRate.toFixed(6),
            pos.terms.rounding,
          );
  } else if (input.settlementType === 'PREMATURE_CLOSURE') {
    if (reqDate >= pos.account.maturityDate) throw new Error('NIDHI_SETTLEMENT_ALREADY_MATURED');
    const closure = resolvedClosure;
    if (!closure) {
      status = 'REVIEW_REQUIRED';
      reviewReason = 'SIGNED_CLOSURE_POLICY_REQUIRED';
    } else if (elapsedMonths < closure.minLockInMonths) {
      throw new Error('NIDHI_SETTLEMENT_LOCKIN_BLOCKED');
    } else if (closure.policyMode === 'CLIENT_CUSTOM_SLAB') {
      // Client custom rate chart encodes the final net annual rate per elapsed slab (no double penalty subtraction).
      const rate = closure.elapsedRates.find(({ fromMonths, toMonths }) => fromMonths <= elapsedMonths && elapsedMonths <= toMonths);
      if (rate) {
        eligibleRate = DepositDecimal.max(0, new DepositDecimal(rate.annualRate));
        grossEarned = actualDepositInterest(pos.contributions, input.requestedDate, eligibleRate.toFixed(6), pos.terms.rounding);
      } else if (elapsedMonths < closure.noInterestBeforeMonths) {
        eligibleRate = new DepositDecimal(0);
      } else {
        status = 'REVIEW_REQUIRED';
        reviewReason = 'SIGNED_ELAPSED_RATE_REQUIRED';
      }
    } else if (elapsedMonths < closure.noInterestBeforeMonths) {
      eligibleRate = new DepositDecimal(0);
    } else {
      const rate = closure.elapsedRates.find(({ fromMonths, toMonths }) => fromMonths <= elapsedMonths && elapsedMonths <= toMonths);
      if (!rate) {
        status = 'REVIEW_REQUIRED';
        reviewReason = 'SIGNED_ELAPSED_RATE_REQUIRED';
      } else {
        eligibleRate = DepositDecimal.max(0, new DepositDecimal(rate.annualRate).minus(closure.penaltyRateReductionPct));
        grossEarned = actualDepositInterest(pos.contributions, input.requestedDate, eligibleRate.toFixed(6), pos.terms.rounding);
      }
    }
  } else if (input.settlementType === 'DECEASED_CLAIM') {
    if (!input.claimantName || !input.claimantRelation || !input.legalApprovalRef) {
      status = 'REVIEW_REQUIRED';
      reviewReason = 'VERIFIED_CLAIMANT_REQUIRED';
    } else {
      const rule = input.specialInterestRule ?? 'CONTRACTED_NO_PENALTY';
      const matchedElapsed = resolvedClosure?.elapsedRates.find(
        ({ fromMonths, toMonths }) => fromMonths <= elapsedMonths && elapsedMonths <= toMonths,
      );
      eligibleRate = computeDeceasedClaimInterestRate(
        pos.quote.annualRate,
        matchedElapsed?.annualRate ?? null,
        rule,
      );
      grossEarned = actualDepositInterest(
        pos.contributions,
        input.requestedDate,
        eligibleRate.toFixed(6),
        pos.terms.rounding,
      );
      reviewReason = `LEGAL_APPROVED:${input.legalApprovalRef}:${rule}`;
    }
  }
  if (pos.terms.calculation === 'DEPOSIT_V2') {
    // V2 preliminary settlement has no authority for non-maturity closure
    // pending an explicit effective legal/elapsed-rate comparator and claimant
    // evidence. Preserve quote and let compliance resolve; do not move money.
    if (input.settlementType === 'PREMATURE_CLOSURE' || input.settlementType === 'DECEASED_CLAIM') {
      status = 'REVIEW_REQUIRED';
      reviewReason = 'NIDHI_V2_CLOSURE_LEGAL_REVIEW_REQUIRED';
    }
    const unsettled = await tx.nidhiPayoutObligation.count({
      where: { ...scope, accountId: pos.account.id, sourceType: 'DEPOSIT_PERIOD',
        status: { notIn: ['SETTLED', 'CANCELLED', 'REVERSED'] } },
    });
    if (unsettled) { status = 'REVIEW_REQUIRED'; reviewReason = 'NIDHI_V2_PAYOUT_RECONCILIATION_REQUIRED'; }
  }
  const destObj = pos.account.payoutDestination as { maskedAccountNo?: string; accountNumber?: string } | null;
  const recordedDest = destObj?.maskedAccountNo ?? destObj?.accountNumber;
  if (
    status === 'QUOTED' &&
    input.payoutDestinationAccount &&
    recordedDest &&
    input.payoutDestinationAccount !== recordedDest &&
    !input.payoutDestinationReviewRef
  ) {
    status = 'REVIEW_REQUIRED';
    reviewReason = 'PAYOUT_DESTINATION_CHANGED_REQUIRES_REVIEW';
  }
  if (status === 'QUOTED' && !policy && !dbClosurePolicy) {
    status = 'REVIEW_REQUIRED';
    reviewReason = 'SIGNED_SETTLEMENT_TAX_REQUIRED';
  }

  let excessInterestRecovery = new DepositDecimal(0);
  let unpaidInterest = new DepositDecimal(0);
  if (status === 'QUOTED') {
    if (interestAlreadyPaid.gt(grossEarned)) {
      excessInterestRecovery = interestAlreadyPaid.minus(grossEarned);
      status = 'REVIEW_REQUIRED';
      reviewReason = 'SIGNED_EXCESS_INTEREST_RECOVERY_REQUIRED';
    } else {
      unpaidInterest = grossEarned.minus(interestAlreadyPaid);
      if (!grossEarned.eq(pos.recognizedGrossAccrual)) {
        status = 'REVIEW_REQUIRED';
        reviewReason = 'SETTLEMENT_ACCRUAL_RECONCILIATION_REQUIRED';
      } else if (unpaidInterest.gt(0) && pos.terms.taxPolicyRef && pos.terms.settlementPolicy?.taxTreatment === 'APPROVED_WITHHOLDING_POLICY') {
        const dbTaxPolicy = await tx.nidhiWithholdingPolicy.findFirst({
          where: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            ...(pos.terms.calculation === 'DEPOSIT_V2' ? { id: pos.terms.taxPolicyRef, OR: [{ branchId: actor.branchId }, { branchId: null }] } : { policyCode: pos.terms.taxPolicyRef }),
            approvedAt: { not: null },
            appliesFrom: { lte: reqDate },
            appliesUntil: { gt: reqDate },
          },
        });
        if (!dbTaxPolicy) {
          status = 'REVIEW_REQUIRED';
          reviewReason = 'APPROVED_TAX_POLICY_REQUIRED_AT_SETTLEMENT';
        } else if (!dbTaxPolicy.isSyntheticNoWithholding && dbTaxPolicy.taxRegime !== 'SANDBOX_NO_WITHHOLDING') {
          const cif = await tx.customer.findFirst({
            where: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, nidhiMembership: { id: pos.account.memberProfileId } },
            select: { pan: true },
          });
          const panOk = Boolean(cif?.pan && /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cif.pan.trim().toUpperCase()));
          const calc = computeCumulativeWithholding({
            triggerDate: input.requestedDate,
            taxYearCode: dbTaxPolicy.taxYearCode ?? `FY_${reqDate.getUTCFullYear()}_${String((reqDate.getUTCFullYear() + 1) % 100).padStart(2, '0')}`,
            taxRegime: (dbTaxPolicy.taxRegime as 'ITA_1961' | 'ITA_2025' | 'SANDBOX_NO_WITHHOLDING') ?? 'ITA_2025',
            thresholdAmount: dbTaxPolicy.thresholdAmount.toFixed(2),
            thresholdMode: (dbTaxPolicy.thresholdMode as 'FULL_BASE_ON_CROSSING' | 'INCREMENTAL_ABOVE_THRESHOLD') ?? 'FULL_BASE_ON_CROSSING',
            ratePct: dbTaxPolicy.ratePct.toFixed(6),
            missingPanRatePct: dbTaxPolicy.missingPanRatePct.toFixed(6),
            surchargeCessPct: dbTaxPolicy.surchargeCessPct.toFixed(6),
            panVerified: panOk,
            priorCumulativeGross: '0.00',
            priorCumulativeTax: '0.00',
            grossInterest: unpaidInterest.toFixed(2),
            roundingMode: pos.terms.rounding,
          });
          taxWithheld = new DepositDecimal(calc.taxDeducted);
        }
      }
    }
  }

  const netPayable = status === 'QUOTED'
    ? fundedPrincipal.plus(unpaidInterest).minus(excessInterestRecovery).minus(taxWithheld)
    : new DepositDecimal(0);
  if (netPayable.lt(0)) throw new Error('NIDHI_SETTLEMENT_NEGATIVE_PAYABLE');

  const quoteHash = createHash('sha256')
    .update(JSON.stringify({
      ...scope,
      accountId: input.accountId,
      settlementType: input.settlementType,
      requestedDate: input.requestedDate,
      businessDate: input.businessDate,
      requestKey: input.requestKey,
      evidenceHash: input.evidenceHash,
      governance: governance.id,
      productVersionId: pos.account.productVersionId,
      settlementPolicyEvidence: policy?.evidenceHash,
      contributions: pos.contributions.map(({ id }) => id).sort(),
      accrualEvents: pos.accrualEventIds,
      paidEvents: pos.paidEventIds,
      fundedPrincipal: fundedPrincipal.toFixed(2),
      grossEarnedInterest: grossEarned.toFixed(2),
      interestAlreadyPaid: interestAlreadyPaid.toFixed(2),
      excessInterestRecovery: excessInterestRecovery.toFixed(2),
      taxWithheld: taxWithheld.toFixed(2),
      netPayable: netPayable.toFixed(2),
      eligibleRate: eligibleRate.toFixed(6),
      status,
      reviewReason,
      ...(input.settlementType === 'DECEASED_CLAIM' &&
      input.claimantName &&
      input.claimantRelation &&
      input.legalApprovalRef
        ? {
            claimantName: input.claimantName,
            claimantRelation: input.claimantRelation,
            legalApprovalRef: input.legalApprovalRef,
            specialInterestRule: input.specialInterestRule ?? 'CONTRACTED_NO_PENALTY',
          }
        : {}),
    }))
    .digest('hex');

  return {
    account: pos.account,
    reqDate,
    bDate,
    status,
    reviewReason,
    fundedPrincipal: fundedPrincipal.toFixed(2),
    grossEarnedInterest: grossEarned.toFixed(2),
    interestAlreadyPaid: interestAlreadyPaid.toFixed(2),
    unpaidInterest: unpaidInterest.toFixed(2),
    excessInterestRecovery: excessInterestRecovery.toFixed(2),
    taxWithheld: taxWithheld.toFixed(2),
    netPayable: netPayable.toFixed(2),
    eligibleRate: eligibleRate.toFixed(6),
    elapsedDays,
    elapsedMonths,
    quoteHash,
  };
}

export function quoteNidhiSettlement(actor: Actor, input: QuoteNidhiSettlementInput) {
  const parsed = quoteSettlementInputSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const existing = await tx.nidhiDepositSettlement.findUnique({
      where: {
        tenantId_appType_branchId_accountId_requestKey: {
          ...scope,
          accountId: parsed.accountId,
          requestKey: parsed.requestKey,
        },
      },
    });
    const computed = await computeSettlementQuote(tx, actor, parsed);
    if (existing) {
      if (existing.quoteHash !== computed.quoteHash) throw new Error('NIDHI_SETTLEMENT_REQUEST_CONFLICT');
      return existing;
    }
    return tx.nidhiDepositSettlement.create({
      data: {
        ...scope,
        accountId: parsed.accountId,
        requestKey: parsed.requestKey,
        settlementType: parsed.settlementType,
        status: computed.status,
        requestedDate: computed.reqDate,
        businessDate: computed.bDate,
        fundedPrincipal: computed.fundedPrincipal,
        grossEarnedInterest: computed.grossEarnedInterest,
        interestAlreadyPaid: computed.interestAlreadyPaid,
        excessInterestRecovery: computed.excessInterestRecovery,
        taxWithheld: computed.taxWithheld,
        netPayable: computed.netPayable,
        eligibleRate: computed.eligibleRate,
        elapsedDays: computed.elapsedDays,
        elapsedMonths: computed.elapsedMonths,
        policyVersionId: parsed.policyVersionId,
        quoteHash: computed.quoteHash,
        evidenceHash: parsed.evidenceHash,
        reviewReason: computed.reviewReason,
        claimantName: parsed.claimantName ?? null,
        claimantRelation: parsed.claimantRelation ?? null,
        nomineeRevision: computed.account.nomineeRevision,
        makerId: actor.userId,
      },
    });
  });
}

export function nidhiSettlementApprovalIntentRef(
  actor: Actor,
  settlement: {
    id: string;
    accountId: string;
    settlementType: string;
    netPayable: Prisma.Decimal | string;
    quoteHash: string;
    evidenceHash: string;
  },
) {
  return nidhiApprovalIntentRef(actor, settlement.settlementType === 'RENEWAL' ? 'renewDeposit' : 'closeDeposit', settlement.accountId, [
    settlement.id,
    settlement.settlementType,
    typeof settlement.netPayable === 'string' ? settlement.netPayable : settlement.netPayable.toFixed(2),
    settlement.quoteHash,
    settlement.evidenceHash,
  ]);
}

const executeSettlementSchema = z.object({
  settlementId: nidhiReference,
  expectedQuoteHash: nidhiEvidenceHash,
  businessDate: z.iso.date(),
  decisionId: nidhiReference,
  approvalDecisionId: nidhiReference,
  unclaimed: z.boolean().optional(),
  unclaimedDecisionId: nidhiReference.optional(),
}).strict();

export async function executeNidhiSettlementInTx(
  tx: Tx,
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: z.input<typeof executeSettlementSchema>,
) {
  const parsed = executeSettlementSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  await lockSandboxLedger(tx, actor);

  const settlement = await tx.nidhiDepositSettlement.findFirstOrThrow({
    where: { id: parsed.settlementId, ...scope },
  });
  if (settlement.approvalDecisionId === parsed.approvalDecisionId &&
      ['PAYMENT_PENDING', 'PAID', 'CLOSED', 'UNCLAIMED'].includes(settlement.status)) {
    const prior = await tx.nidhiFinancialEvent.findFirst({ where: { ...scope, id: settlement.liabilityEventId ?? '',
      policyDecisionId: parsed.decisionId, businessDate: sandboxLedgerBusinessDay(parsed.businessDate) }, select: { id: true } });
    if (!prior || settlement.quoteHash !== parsed.expectedQuoteHash) {
      throw new Error('NIDHI_SETTLEMENT_REPLAY_CONFLICT');
    }
    const movement = await tx.nidhiFinancialEvent.findFirst({ where: {
      ...scope, sourceRef: `settle-unclaimed-${settlement.id}`.slice(0, 128), kind: 'maturity_unclaimed',
      subjectRef: settlement.accountId,
    }, select: { policyDecisionId: true } });
    if (Boolean(parsed.unclaimed) !== Boolean(movement) || (movement && movement.policyDecisionId !== parsed.unclaimedDecisionId)) {
      throw new Error('NIDHI_SETTLEMENT_REPLAY_CONFLICT');
    }
    return { settlement, replayed: true };
  }
  if (settlement.status !== 'QUOTED') throw new Error('NIDHI_SETTLEMENT_STATE');
  if (settlement.settlementType === 'RENEWAL') throw new Error('NIDHI_SETTLEMENT_USE_RENEWAL');
  if (parsed.unclaimed && settlement.settlementType !== 'MATURITY') throw new Error('NIDHI_SETTLEMENT_UNCLAIMED_REQUIRES_MATURITY');
  if (settlement.quoteHash !== parsed.expectedQuoteHash) throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');

  if (sandboxLedgerBusinessDay(parsed.businessDate).getTime() !== settlement.businessDate.getTime()) {
    throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');
  }

  const deceasedClaimMeta = (() => {
    if (settlement.settlementType !== 'DECEASED_CLAIM' || !settlement.reviewReason?.startsWith('LEGAL_APPROVED:')) {
      return {};
    }
    const [, legalApprovalRef, ruleRaw] = settlement.reviewReason.split(':');
    const ruleParsed = deceasedClaimSpecialRuleSchema.safeParse(ruleRaw);
    return {
      claimantName: settlement.claimantName ?? undefined,
      claimantRelation: settlement.claimantRelation ?? undefined,
      legalApprovalRef: legalApprovalRef || undefined,
      specialInterestRule: ruleParsed.success ? ruleParsed.data : undefined,
    };
  })();

  const recomputed = await computeSettlementQuote(tx, actor, {
    accountId: settlement.accountId,
    requestKey: settlement.requestKey,
    settlementType: settlementTypeSchema.parse(settlement.settlementType),
    requestedDate: settlement.requestedDate.toISOString().slice(0, 10),
    businessDate: settlement.businessDate.toISOString().slice(0, 10),
    evidenceHash: settlement.evidenceHash,
    policyVersionId: settlement.policyVersionId,
    ...deceasedClaimMeta,
  });
  if (recomputed.quoteHash !== settlement.quoteHash) throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');

  const makerId = await requireNidhiSandboxDecision(tx, actor, parsed.approvalDecisionId, settlement.accountId,
    'closeDeposit', nidhiSettlementApprovalIntentRef(actor, settlement));
  if (makerId !== settlement.makerId) throw new Error('NIDHI_SETTLEMENT_MAKER_MISMATCH');

  await reserveNidhiDepositInTx(tx, actor, {
    accountId: settlement.accountId,
    reservationType: 'SETTLEMENT',
    referenceId: settlement.id,
    amount: settlement.netPayable.toFixed(2),
    status: 'ACTIVE',
  });

  const maturedKind = recomputed.account.kind === 'FD' ? 'fd_matured' : 'rd_matured';
  const unpaidInterest = new DepositDecimal(recomputed.unpaidInterest);
  const netPrincipalTransfer = new DepositDecimal(recomputed.fundedPrincipal).minus(recomputed.excessInterestRecovery);

  const components: Record<string, string> = {
    principal: netPrincipalTransfer.toFixed(2),
  };
  if (unpaidInterest.gt(0)) {
    components.interest = unpaidInterest.toFixed(2);
  }

  const { event: liabilityEvent } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
    kind: maturedKind,
    subjectRef: settlement.accountId,
    sourceRef: `settle-liab-${settlement.id}`.slice(0, 128),
    sequence: 1,
    businessDate: parsed.businessDate,
    decisionId: parsed.decisionId,
    components,
  });

  if (parsed.unclaimed) {
    if (!parsed.unclaimedDecisionId) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
    await postNidhiSandboxEventInTx(tx, actor, matrix, {
      kind: 'maturity_unclaimed',
      subjectRef: settlement.accountId,
      sourceRef: `settle-unclaimed-${settlement.id}`.slice(0, 128),
      sequence: 1,
      businessDate: parsed.businessDate,
      decisionId: parsed.unclaimedDecisionId,
      components: { amount: settlement.netPayable.toFixed(2) },
    });
  }

  await tx.nidhiDepositAccount.update({
    where: { id: settlement.accountId, ...scope },
    data: { status: settlement.settlementType === 'MATURITY' ? 'matured' : 'closing' },
  });

  const updated = await tx.nidhiDepositSettlement.update({
    where: { id: settlement.id },
    data: {
      status: parsed.unclaimed ? 'UNCLAIMED' : 'PAYMENT_PENDING',
      checkerId: actor.userId,
      approvalDecisionId: parsed.approvalDecisionId,
      liabilityEventId: liabilityEvent.id,
    },
  });

  if (settlement.settlementType === 'DECEASED_CLAIM') {
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_deposit_deceased_claim_settled',
        entityType: 'nidhi_deposit_settlement',
        entityId: settlement.id,
        newValue: JSON.stringify({
          accountId: settlement.accountId,
          claimantName: settlement.claimantName,
          claimantRelation: settlement.claimantRelation,
          legalApproval: settlement.reviewReason,
          netPayable: settlement.netPayable.toFixed(2),
          liabilityEventId: liabilityEvent.id,
        }),
      },
    });
  }

  return { settlement: updated, replayed: false };
}

export function executeNidhiSettlement(
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: z.input<typeof executeSettlementSchema>,
) {
  return runNidhiLedgerTransaction((tx) => executeNidhiSettlementInTx(tx, actor, matrix, input));
}

const settlePayoutSchema = z.object({
  settlementId: nidhiReference,
  businessDate: z.iso.date(),
  decisionId: nidhiReference,
  settlementLineId: nidhiReference,
}).strict();
const unclaimedPayoutSchema = settlePayoutSchema.extend({
  claimantEvidenceHash: nidhiEvidenceHash,
  claimantDecisionId: nidhiReference,
});
type UnclaimedPayout = z.infer<typeof unclaimedPayoutSchema>;

export function nidhiUnclaimedClaimIntentRef(
  actor: Actor, accountId: string, customerId: string, amount: string,
  claim: Pick<UnclaimedPayout, 'settlementId' | 'businessDate' | 'settlementLineId' | 'claimantEvidenceHash'>,
) {
  return nidhiApprovalIntentRef(actor, 'closeDeposit', accountId, [
    'verified-member-unclaimed-maturity', claim.settlementId, customerId, amount, claim.businessDate,
    claim.settlementLineId, claim.claimantEvidenceHash,
  ]);
}

export function nidhiUnclaimedClaimSourceRef(settlementId: string, claimantEvidenceHash: string) {
  return `settle-claim-${createHash('sha256').update(JSON.stringify([settlementId, nidhiEvidenceHash.parse(claimantEvidenceHash)])).digest('hex')}`;
}

export async function settleNidhiMaturityPayoutInTx(
  tx: Tx,
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: z.input<typeof settlePayoutSchema>,
) {
  return settleNidhiDepositPayableInTx(tx, actor, matrix, settlePayoutSchema.parse(input));
}

async function settleNidhiDepositPayableInTx(
  tx: Tx, actor: Actor, matrix: NidhiPostingMatrix,
  parsed: z.infer<typeof settlePayoutSchema> | UnclaimedPayout,
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  await lockSandboxLedger(tx, actor);

  const settlement = await tx.nidhiDepositSettlement.findFirstOrThrow({
    where: { id: parsed.settlementId, ...scope },
  });
  const unclaimed = 'claimantDecisionId' in parsed;
  const date = sandboxLedgerBusinessDay(parsed.businessDate);
  const kind = unclaimed ? 'unclaimed_maturity_paid' : 'maturity_paid';
  const sourceRef = unclaimed ? nidhiUnclaimedClaimSourceRef(settlement.id, parsed.claimantEvidenceHash) : `settle-pay-${settlement.id}`;
  if (unclaimed) {
    const account = await scopedDepositAccount(tx, actor, settlement.accountId);
    const member = await requireNidhiMember(tx, actor, account.memberProfileId);
    const claimIntent = nidhiUnclaimedClaimIntentRef(actor, account.id, member.customerId, settlement.netPayable.toFixed(2), parsed);
    await requireNidhiSandboxDecision(tx, actor, parsed.claimantDecisionId, account.id, 'closeDeposit', claimIntent);
  }
  if (settlement.status === 'PAID' || settlement.status === 'CLOSED') {
    const prior = await tx.nidhiFinancialEvent.findFirst({ where: {
      ...scope, id: settlement.payoutEventId ?? '', kind, ...(unclaimed ? { sourceRef } : {}),
      policyDecisionId: parsed.decisionId, bankEvidenceId: parsed.settlementLineId,
      businessDate: date,
    }, select: { id: true } });
    if (!prior) throw new Error('NIDHI_SETTLEMENT_PAYOUT_REPLAY_CONFLICT');
    return { settlement, replayed: true };
  }
  if (settlement.status !== (unclaimed ? 'UNCLAIMED' : 'PAYMENT_PENDING')) throw new Error('NIDHI_SETTLEMENT_STATE');

  await lockNidhiMemberAndDeposits(tx, scope, (await scopedDepositAccount(tx, actor, settlement.accountId)).memberProfileId, [settlement.accountId]);
  const reservation = await getActiveDepositReservation(tx, scope, settlement.accountId);
  const liability = await tx.nidhiFinancialEvent.findFirst({ where: {
    ...scope, id: settlement.liabilityEventId ?? '', subjectRef: settlement.accountId, reversal: { is: null },
    businessDate: { lte: date },
  }, select: { id: true } });
  if (!liability || reservation?.reservationType !== 'SETTLEMENT' || reservation.referenceId !== settlement.id ||
      !reservation.amount.eq(settlement.netPayable)) throw new Error('NIDHI_SETTLEMENT_LIABILITY_REQUIRED');
  if (unclaimed && !await tx.nidhiFinancialEvent.findFirst({ where: {
    ...scope, kind: 'maturity_unclaimed', sourceRef: `settle-unclaimed-${settlement.id}`.slice(0, 128),
    subjectRef: settlement.accountId, businessDate: { lte: date }, reversal: { is: null },
  }, select: { id: true } })) throw new Error('NIDHI_SETTLEMENT_LIABILITY_REQUIRED');

  const { event: payoutEvent } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
    kind,
    subjectRef: settlement.accountId,
    sourceRef: sourceRef.slice(0, 128),
    sequence: 1,
    businessDate: parsed.businessDate,
    decisionId: parsed.decisionId,
    settlementLineId: parsed.settlementLineId,
    components: { amount: settlement.netPayable.toFixed(2) },
  }, { allowUnclaimedMaturityPayment: unclaimed });

  await releaseNidhiDepositReservationInTx(tx, actor, {
    accountId: settlement.accountId,
    reservationType: 'SETTLEMENT',
    referenceId: settlement.id,
    terminalStatus: 'CONSUMED',
    releaseRef: payoutEvent.id,
  });

  await tx.nidhiDepositAccount.update({
    where: { id: settlement.accountId, ...scope },
    data: { status: 'closed' },
  });

  const updated = await tx.nidhiDepositSettlement.update({
    where: { id: settlement.id },
    data: { status: 'PAID', payoutEventId: payoutEvent.id },
  });

  return { settlement: updated, replayed: false };
}

export function settleNidhiUnclaimedMaturity(actor: Actor, matrix: NidhiPostingMatrix, input: z.input<typeof unclaimedPayoutSchema>) {
  const parsed = unclaimedPayoutSchema.parse(input);
  return runNidhiLedgerTransaction((tx) => settleNidhiDepositPayableInTx(tx, actor, matrix, parsed));
}

export function settleNidhiMaturityPayout(
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: z.input<typeof settlePayoutSchema>,
) {
  return runNidhiLedgerTransaction((tx) => settleNidhiMaturityPayoutInTx(tx, actor, matrix, input));
}

const renewalSchema = z.object({
  settlementId: nidhiReference,
  expectedQuoteHash: nidhiEvidenceHash,
  businessDate: z.iso.date(),
  newProductCode: nidhiReference,
  tenureMonths: depositMonths,
  newEvidenceHash: nidhiEvidenceHash,
  liabilityDecisionId: nidhiReference,
  approvalDecisionId: nidhiReference,
  renewalDecisionId: nidhiReference,
  memberRenewalConsent: z.boolean().optional(),
}).strict();

export function nidhiRenewalApprovalIntentRef(
  actor: Actor,
  settlement: Parameters<typeof nidhiSettlementApprovalIntentRef>[1],
  input: Pick<z.input<typeof renewalSchema>, 'businessDate' | 'newProductCode' | 'tenureMonths' | 'newEvidenceHash'>,
  versionId: string,
) {
  return nidhiApprovalIntentRef(actor, 'renewDeposit', settlement.accountId, [
    nidhiSettlementApprovalIntentRef(actor, settlement), input.businessDate, input.newProductCode, input.tenureMonths,
    input.newEvidenceHash, versionId,
  ]);
}

export async function executeNidhiDepositRenewalInTx(
  tx: Tx,
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: z.input<typeof renewalSchema>,
) {
  const parsed = renewalSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  await lockSandboxLedger(tx, actor);

  const settlement = await tx.nidhiDepositSettlement.findFirstOrThrow({
    where: { id: parsed.settlementId, ...scope },
  });
  if (settlement.status === 'CLOSED' && settlement.renewedAccountId) {
    const date = sandboxLedgerBusinessDay(parsed.businessDate);
    const [renewed, liability, transfer] = await Promise.all([
      tx.nidhiDepositAccount.findFirst({ where: { ...scope, id: settlement.renewedAccountId, openedOn: date,
        tenureMonths: parsed.tenureMonths, evidenceHash: parsed.newEvidenceHash,
        productVersion: { product: { ...scope, code: parsed.newProductCode } },
      }, select: { id: true } }),
      tx.nidhiFinancialEvent.findFirst({ where: { ...scope, id: settlement.liabilityEventId ?? '',
        businessDate: date, policyDecisionId: parsed.liabilityDecisionId }, select: { id: true } }),
      tx.nidhiFinancialEvent.findFirst({ where: { ...scope, id: settlement.payoutEventId ?? '',
        businessDate: date, policyDecisionId: parsed.renewalDecisionId }, select: { id: true } }),
    ]);
    if (settlement.quoteHash !== parsed.expectedQuoteHash || settlement.approvalDecisionId !== parsed.approvalDecisionId ||
        !renewed || !liability || !transfer) throw new Error('NIDHI_SETTLEMENT_RENEWAL_REPLAY_CONFLICT');
    return { settlement, renewedAccountId: settlement.renewedAccountId, replayed: true };
  }
  if (settlement.settlementType !== 'RENEWAL' || settlement.status !== 'QUOTED') {
    throw new Error('NIDHI_SETTLEMENT_STATE');
  }
  if (settlement.quoteHash !== parsed.expectedQuoteHash) throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');

  const bDate = sandboxLedgerBusinessDay(parsed.businessDate);
  if (bDate.getTime() !== settlement.businessDate.getTime()) throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');
  const recomputed = await computeSettlementQuote(tx, actor, {
    accountId: settlement.accountId, requestKey: settlement.requestKey, settlementType: 'RENEWAL',
    requestedDate: settlement.requestedDate.toISOString().slice(0, 10), businessDate: parsed.businessDate,
    evidenceHash: settlement.evidenceHash, policyVersionId: settlement.policyVersionId,
  });
  if (recomputed.quoteHash !== settlement.quoteHash) throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');
  const oldAccount = recomputed.account;

  if (parsed.memberRenewalConsent === false) {
    throw new Error('NIDHI_RENEWAL_CONSENT_REQUIRED');
  }
  const activeClosureForRenewal = await tx.nidhiClosurePolicyRevision.findFirst({
    where: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      depositKind: oldAccount.kind,
      approvedAt: { not: null },
      effectiveFrom: { lte: bDate },
      effectiveTo: { gt: bDate },
    },
    orderBy: { revisionNumber: 'desc' },
    select: { maturityPolicyJson: true },
  });
  const requiresConsent =
    activeClosureForRenewal &&
    typeof activeClosureForRenewal.maturityPolicyJson === 'object' &&
    activeClosureForRenewal.maturityPolicyJson !== null &&
    (activeClosureForRenewal.maturityPolicyJson as { requireExplicitMemberConsentOnRenewal?: boolean }).requireExplicitMemberConsentOnRenewal === true;
  if (requiresConsent && oldAccount.maturityInstruction === 'PAYOUT_TO_BANK' && parsed.memberRenewalConsent !== true) {
    throw new Error('NIDHI_RENEWAL_CONSENT_REQUIRED');
  }

  const { termsId, shares } = await requireNidhiDepositShareEligibility(tx, actor, oldAccount.memberProfileId, 'FD');
  const quoted = await quoteNidhiDepositInTx(tx, actor, parsed.newProductCode, {
    openedOn: parsed.businessDate,
    tenureMonths: parsed.tenureMonths,
    amount: settlement.netPayable.toFixed(2),
  });
  if (quoted.kind !== 'FD') throw new Error('NIDHI_DEPOSIT_TERMS_UNSUPPORTED');
  const makerId = await requireNidhiSandboxDecision(tx, actor, parsed.approvalDecisionId, oldAccount.id, 'renewDeposit',
    nidhiRenewalApprovalIntentRef(actor, settlement, parsed, quoted.versionId));
  if (makerId !== settlement.makerId) throw new Error('NIDHI_SETTLEMENT_MAKER_MISMATCH');

  // Transferring existing liability into a renewed FD adds zero net company-wide deposit liability.
  await assertNidhiDepositCapacity(tx, actor, matrix, new DepositDecimal(0));

  await reserveNidhiDepositInTx(tx, actor, {
    accountId: oldAccount.id,
    reservationType: 'RENEWAL',
    referenceId: settlement.id,
    amount: settlement.netPayable.toFixed(2),
    status: 'ACTIVE',
  });

  const maturedKind = oldAccount.kind === 'FD' ? 'fd_matured' : 'rd_matured';
  const unpaidInterest = new DepositDecimal(settlement.grossEarnedInterest).minus(settlement.interestAlreadyPaid);
  const liabComponents: Record<string, string> = { principal: settlement.fundedPrincipal.toFixed(2) };
  if (unpaidInterest.gt(0)) liabComponents.interest = unpaidInterest.toFixed(2);

  const { event: liabilityEvent } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
    kind: maturedKind,
    subjectRef: oldAccount.id,
    sourceRef: `renew-liab-${settlement.id}`.slice(0, 128),
    sequence: 1,
    businessDate: parsed.businessDate,
    decisionId: parsed.liabilityDecisionId,
    components: liabComponents,
  });

  const { event: renewalEvent } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
    kind: 'deposit_renewal_transfer',
    subjectRef: oldAccount.id,
    sourceRef: `renew-xfer-${settlement.id}`.slice(0, 128),
    sequence: 1,
    businessDate: parsed.businessDate,
    decisionId: parsed.renewalDecisionId,
    components: { principal: settlement.netPayable.toFixed(2) },
  });

  const newAccount = await tx.nidhiDepositAccount.create({
    data: {
      ...scope,
      memberProfileId: oldAccount.memberProfileId,
      productVersionId: quoted.versionId,
      shareTermsId: termsId,
      eligibleShareCount: shares,
      nomineeRevision: oldAccount.nomineeRevision,
      accountNumber: randomUUID(),
      requestKey: `renew-${settlement.id}`.slice(0, 128),
      kind: 'FD',
      status: 'active',
      openedOn: bDate,
      maturityDate: depositCalendarDay(quoted.quote.maturityDate),
      tenureMonths: parsed.tenureMonths,
      contractedAmount: settlement.netPayable,
      annualRate: quoted.quote.annualRate,
      quoteHash: quoted.quoteHash,
      evidenceHash: parsed.newEvidenceHash,
      makerId: settlement.makerId,
      checkerId: actor.userId,
      approvedAt: new Date(),
    },
  });
  await recordShareRestrictionSnapshotInTx(tx, actor, {
    memberProfileId: oldAccount.memberProfileId,
    obligationType: 'FD',
    obligationId: newAccount.id,
    inceptionDate: bDate,
    shareTermsId: termsId,
  });

  await tx.nidhiDepositContribution.create({
    data: {
      ...scope,
      accountId: newAccount.id,
      requestKey: 'fd-renewal-transfer',
      amount: settlement.netPayable,
      valueDate: bDate,
      eventId: renewalEvent.id,
    },
  });

  await releaseNidhiDepositReservationInTx(tx, actor, {
    accountId: oldAccount.id,
    reservationType: 'RENEWAL',
    referenceId: settlement.id,
    terminalStatus: 'CONSUMED',
    releaseRef: renewalEvent.id,
  });

  await tx.nidhiDepositAccount.update({
    where: { id: oldAccount.id, ...scope },
    data: { status: 'closed' },
  });

  const updated = await tx.nidhiDepositSettlement.update({
    where: { id: settlement.id },
    data: {
      status: 'CLOSED',
      checkerId: actor.userId,
      approvalDecisionId: parsed.approvalDecisionId,
      liabilityEventId: liabilityEvent.id,
      payoutEventId: renewalEvent.id,
      renewedAccountId: newAccount.id,
    },
  });

  return { settlement: updated, renewedAccountId: newAccount.id, replayed: false };
}

export function executeNidhiDepositRenewal(
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: z.input<typeof renewalSchema>,
) {
  return runNidhiLedgerTransaction((tx) => executeNidhiDepositRenewalInTx(tx, actor, matrix, input));
}

export async function listNidhiSettlements(actor: Actor, accountId?: string) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const rows = await tx.nidhiDepositSettlement.findMany({
      where: { ...scope, ...(accountId ? { accountId } : {}) },
      include: {
        account: { select: { accountNumber: true, kind: true, memberProfile: { select: { memberNumber: true } } } },
        renewedAccount: { select: { accountNumber: true } },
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
      settlementType: row.settlementType,
      status: row.status,
      requestedDate: row.requestedDate.toISOString().slice(0, 10),
      fundedPrincipal: row.fundedPrincipal.toFixed(2),
      grossEarnedInterest: row.grossEarnedInterest.toFixed(2),
      netPayable: row.netPayable.toFixed(2),
      reviewReason: row.reviewReason,
      renewedAccountNumber: row.renewedAccount?.accountNumber ?? null,
    }));
  });
}
