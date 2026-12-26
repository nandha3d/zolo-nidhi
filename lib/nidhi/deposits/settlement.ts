import { bankSession, requireLiveInstruments } from '@/lib/nidhi/execution/manualBank';
import { INTERNAL_PRODUCT_MODE, internalProductProfile } from '../internalProducts';
import { internalClosureRate } from './internalSlabs';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { readClosurePoliciesInTx, closureControlSnapshot, enforceClosureControl } from '../governanceOperationalPolicies';
import { pickInclusiveLowerFirstSlab, resolveClosureRules } from './closureGovernance';
import { matchesFdClosureOverrideApproval, readFdClosureOverrideApproval } from './closureOverrideApproval';
import { assertSandboxOnlyFeatureAllowed } from '../execution/router';
import {
  lockSandboxLedger,
  postNidhiSandboxEventInTx,
  requireNidhiSandboxDecision,
  closureTransactionOptions, runNidhiLedgerTransaction,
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
import { resolveV2SettlementWithholding } from './settlementWithholding';
import { compareOrdinaryV2Closure, compareV2ClosureWithReviewedRule, findConfirmedClosureChartSlab, matchesCompanyClosureChart,
  matchesV2ClosureRevision, resolveV2ClosureRule, v2ClosureElapsedMonths } from './closureEvidence';
import { readBookedMaturityTaxReallocation } from './claimTaxReallocation';
import { hasV2DeathClaimHold, readApprovedV2DeathClaim } from './deathClaimsV2';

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
  deathClaimId: nidhiReference.optional(),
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
    select: { id: true, kind: true, bankEvidenceId: true, allocation: true, payoutAttempt: {
      select: { tenantId: true, appType: true, branchId: true, bankLineId: true, status: true, taxAmount: true,
        obligation: { select: { accountId: true, sourceType: true, status: true } } },
    } },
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
  let priorPayoutRecoverable = splitPayments.length === 0;
  for (const ev of paidEvents) {
    const alloc = Array.isArray(ev.allocation) ? (ev.allocation as Array<{ component?: string; amount?: string }>) : [];
    const attempt = ev.payoutAttempt;
    priorPayoutRecoverable &&= ev.kind === 'interest_paid' && alloc.length === 1 && alloc[0].component === 'net' &&
      !!ev.bankEvidenceId && attempt?.bankLineId === ev.bankEvidenceId && attempt.tenantId === scope.tenantId &&
      attempt.appType === scope.appType && attempt.branchId === scope.branchId && attempt.status === 'SETTLED' &&
      attempt.taxAmount.isZero() && attempt.obligation.accountId === accountId && attempt.obligation.sourceType === 'DEPOSIT_PERIOD' &&
      attempt.obligation.status === 'SETTLED';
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
    priorPayoutRecoverable,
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
  if (bankSession() && (pos.terms.calculation !== 'DEPOSIT_V2' ||
      pos.terms.settlementPolicy?.taxTreatment !== 'APPROVED_WITHHOLDING_POLICY' ||
      input.requestedDate !== bankSession()?.date || input.businessDate !== bankSession()?.date)) {
    throw Error('NIDHI_SETTLEMENT_CONTRACT_REQUIRED');
  }
  if (!pos.account.productVersion.approvedAt || reqDate < pos.account.openedOn) throw new Error('NIDHI_SETTLEMENT_CONTRACT_REQUIRED');
  if (pos.account.status !== 'active') throw new Error('NIDHI_SETTLEMENT_ACCOUNT_STATE');
  const internalProfile = input.settlementType === 'PREMATURE_CLOSURE' &&
    pos.terms.settlementPolicy?.prematureClosure?.policyMode === 'CLIENT_CUSTOM_SLAB'
    ? await internalProductProfile(tx, actor, reqDate) : null;
  const simulation = internalProfile ? { mode: INTERNAL_PRODUCT_MODE, profileId: internalProfile.id,
    versionId: pos.account.productVersionId, terms: pos.terms.settlementPolicy?.prematureClosure } : undefined;
  // Reuse the balanced preclosure journal, including the accrued-interest true-up, for legacy custom slabs.
  const isV2Preclosure = (pos.terms.calculation === 'DEPOSIT_V2' || Boolean(simulation)) && input.settlementType === 'PREMATURE_CLOSURE';
  const isV2DeathClaim = pos.terms.calculation === 'DEPOSIT_V2' && input.settlementType === 'DECEASED_CLAIM';
  const isV2MaturityClaim = isV2DeathClaim && reqDate >= pos.account.maturityDate;
  const isV2RepricedClosure = isV2Preclosure || (isV2DeathClaim && !isV2MaturityClaim);
  if (pos.terms.calculation === 'DEPOSIT_V2' && !isV2DeathClaim && await hasV2DeathClaimHold(tx, scope, pos.account.id)) throw new Error('NIDHI_V2_DEATH_CLAIM_APPROVAL_REQUIRED');
  if (input.deathClaimId && (!isV2DeathClaim || input.claimantName || input.claimantRelation ||
      input.legalApprovalRef || input.specialInterestRule || input.payoutDestinationAccount || input.payoutDestinationReviewRef)) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_APPROVAL_REQUIRED');
  }
  if ((isV2Preclosure || isV2DeathClaim) && input.businessDate !== input.requestedDate) throw new Error('NIDHI_V2_CLOSURE_VALUE_DATE_REVIEW_REQUIRED');
  if ((isV2Preclosure || isV2DeathClaim) && await tx.nidhiFinancialEvent.findFirst({
    where: { ...scope, subjectRef: input.accountId, businessDate: { gt: reqDate }, reversal: { is: null } },
    select: { id: true },
  })) throw new Error('NIDHI_V2_CLOSURE_VALUE_DATE_REVIEW_REQUIRED');
  const fundedPrincipal = new DepositDecimal(pos.fundedPrincipal);
  if (!fundedPrincipal.gt(0)) throw new Error('NIDHI_SETTLEMENT_UNFUNDED');

  const elapsedDays = Math.max(0, Math.round((reqDate.getTime() - pos.account.openedOn.getTime()) / dayMs));
  const elapsedMonths = isV2RepricedClosure
    ? v2ClosureElapsedMonths(pos.quote.openedOn, input.requestedDate, pos.terms.monthEnd)
    : wholeElapsedMonths(pos.account.openedOn, reqDate);
  const dbClosurePolicy = pos.terms.closurePolicyRef
    ? await tx.nidhiClosurePolicyRevision.findFirst({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          ...(pos.terms.calculation === 'DEPOSIT_V2' ? { id: pos.terms.closurePolicyRef, branchId: actor.branchId }
            : { policyCode: pos.terms.closurePolicyRef, proposalChartJson: { equals: Prisma.DbNull } }),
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
  let taxBooking: Awaited<ReturnType<typeof resolveV2SettlementWithholding>> = null;
  let splitTaxBookings: NonNullable<Awaited<ReturnType<typeof resolveV2SettlementWithholding>>>[] = [];
  const interestAlreadyPaid = new DepositDecimal(pos.interestAlreadyPaid);

  let status: 'QUOTED' | 'REVIEW_REQUIRED' = 'QUOTED';
  let reviewReason: string | null = null;
  let eligibleRate = new DepositDecimal(pos.quote.annualRate);
  let grossEarned = new DepositDecimal(0);
  let rules: Awaited<ReturnType<typeof resolveClosureRules>> | undefined;
  let statutoryInterest: string | undefined;
  let companyInterest: string | undefined;
  let companyRate: string | undefined;
  let adjustedInterest: string | undefined;
  let closureEvidence: Awaited<ReturnType<typeof resolveV2ClosureRule>> = null;

  if (input.settlementType === 'MATURITY' || input.settlementType === 'RENEWAL' || isV2MaturityClaim) {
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
    if (simulation) {
      if (!pos.account.productVersion.checkerId || pos.account.productVersion.checkerId === pos.account.productVersion.makerId) {
        throw new Error('NIDHI_SETTLEMENT_CONTRACT_REQUIRED');
      }
      eligibleRate = internalClosureRate(pos.terms, pos.account.tenureMonths, elapsedMonths);
      grossEarned = actualDepositInterest(pos.contributions, input.requestedDate, eligibleRate.toFixed(6), pos.terms.rounding);
    } else if (pos.terms.calculation === 'DEPOSIT_V2') {
      const contractedClosure = pos.terms.settlementPolicy?.prematureClosure;
      const chart = pos.terms.closureChartDraft;
      const usesCustomChart = contractedClosure?.policyMode === 'CLIENT_CUSTOM_SLAB';
      if (dbClosurePolicy && contractedClosure && matchesCompanyClosureChart(chart, dbClosurePolicy.proposalChartJson) &&
          usesCustomChart === Boolean(chart) &&
          dbClosurePolicy.monthConvention === 'EXACT_CALENDAR_MONTH' && matchesV2ClosureRevision(pos.terms, dbClosurePolicy)) {
        closureEvidence = await resolveV2ClosureRule(tx, actor, input.requestedDate, governance.id, dbClosurePolicy.sourceClauseRef);
        if (closureEvidence) {
          rules = await resolveClosureRules(tx, {
            ...scope, productId: pos.account.productVersion.productId, productCategory: pos.account.kind,
            policyVersionId: governance.id, transactionId: nidhiApprovalIntentRef(actor, 'closeDeposit', input.accountId, [input.requestKey]),
          }, input.requestedDate, closureEvidence.parameters);
          const approvedOverrides = chart && pos.account.kind === 'FD'
            ? await readFdClosureOverrideApproval(tx, dbClosurePolicy) : null;
          if (bankSession() && rules.overrides.length) {
            if (!approvedOverrides || !chart || !rules.slabChart || rules.blocked ||
                !matchesFdClosureOverrideApproval(approvedOverrides,rules)) throw Error('NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE');
            await requireLiveInstruments(tx,approvedOverrides);
            if (elapsedMonths < rules.parameters.lockInMonths) throw Error('NIDHI_SETTLEMENT_LOCKIN_BLOCKED');
            const signed = findConfirmedClosureChartSlab(chart,elapsedMonths);
            const resolved = pickInclusiveLowerFirstSlab(rules.slabChart.slabs,elapsedMonths);
            if (!signed || !resolved || !new DepositDecimal(signed.ratePct).eq(resolved.annualRatePct)) {
              throw Error('NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE');
            }
          }
          if (approvedOverrides && !matchesFdClosureOverrideApproval(approvedOverrides, rules)) rules.blocked = true;
          const baseline = compareV2ClosureWithReviewedRule(dbClosurePolicy, closureEvidence.parameters, elapsedMonths);
          if (baseline.status === 'MATCH') {
            statutoryInterest = actualDepositInterest(pos.contributions, input.requestedDate, baseline.annualRatePct, pos.terms.rounding).toFixed(2);
          }
          if (rules.slabChart && !rules.blocked) {
            if (elapsedMonths < rules.parameters.lockInMonths) throw new Error('NIDHI_SETTLEMENT_LOCKIN_BLOCKED');
            const overrideSlab = pickInclusiveLowerFirstSlab(rules.slabChart.slabs, elapsedMonths);
            if (overrideSlab) {
              adjustedInterest = actualDepositInterest(pos.contributions, input.requestedDate, overrideSlab.annualRatePct, pos.terms.rounding).toFixed(2);
              eligibleRate = new DepositDecimal(overrideSlab.annualRatePct);
              grossEarned = new DepositDecimal(adjustedInterest);
            } else {
              status = 'REVIEW_REQUIRED';
              reviewReason = 'SIGNED_ELAPSED_RATE_REQUIRED';
            }
          } else {
            const adjusted = compareV2ClosureWithReviewedRule(dbClosurePolicy, rules.parameters, elapsedMonths);
            if (adjusted.status === 'MATCH' && rules.overrides.length) {
              adjustedInterest = actualDepositInterest(pos.contributions, input.requestedDate, adjusted.annualRatePct, pos.terms.rounding).toFixed(2);
            }
            const comparison = chart ? adjusted : compareOrdinaryV2Closure(contractedClosure, rules.parameters, elapsedMonths);
            if (!rules.blocked && comparison.status === 'LOCKED') throw new Error('NIDHI_SETTLEMENT_LOCKIN_BLOCKED');
            // Recheck the applicable slab at settlement. A changed rule can hold an
            // existing contract, but it cannot replace the agreed rate.
            const slab = chart ? findConfirmedClosureChartSlab(chart, elapsedMonths) : null;
            const signed = compareOrdinaryV2Closure(contractedClosure, {
              lockInMonths: contractedClosure.minLockInMonths,
              zeroInterestUntilMonths: contractedClosure.noInterestBeforeMonths,
              earlyClosureRatePenaltyPct: contractedClosure.penaltyRateReductionPct,
            }, elapsedMonths);
            companyRate = chart ? slab?.ratePct : signed.status === 'MATCH' ? signed.annualRatePct : undefined;
            if (companyRate !== undefined) {
              companyInterest = actualDepositInterest(pos.contributions, input.requestedDate, companyRate, pos.terms.rounding).toFixed(2);
            }
            if (!rules.blocked && comparison.status === 'MATCH' && (!chart ||
                (slab && new DepositDecimal(slab.ratePct).eq(comparison.annualRatePct)))) {
              eligibleRate = new DepositDecimal(comparison.annualRatePct);
              grossEarned = actualDepositInterest(pos.contributions, input.requestedDate, comparison.annualRatePct, pos.terms.rounding);
            } else {
              status = 'REVIEW_REQUIRED';
              reviewReason = comparison.status === 'MISSING_RATE' ? 'SIGNED_ELAPSED_RATE_REQUIRED' : 'NIDHI_V2_CLOSURE_LEGAL_REVIEW_REQUIRED';
            }
          }
        }
      }
      if (!closureEvidence) {
        status = 'REVIEW_REQUIRED';
        reviewReason = 'NIDHI_V2_CLOSURE_LEGAL_REVIEW_REQUIRED';
      }
    } else if (!closure) {
      status = 'REVIEW_REQUIRED';
      reviewReason = 'SIGNED_CLOSURE_POLICY_REQUIRED';
    } else {
      const effectiveClosure = {
        lockInMonths: closure.minLockInMonths,
        zeroInterestUntilMonths: closure.noInterestBeforeMonths,
        earlyClosureRatePenaltyPct: closure.penaltyRateReductionPct,
      };
      rules = await resolveClosureRules(tx, {
        ...scope,
        productId: pos.account.productVersion.productId,
        productCategory: pos.account.kind,
        policyVersionId: governance.id,
        transactionId: nidhiApprovalIntentRef(actor, 'closeDeposit', input.accountId, [input.requestKey]),
      }, input.requestedDate, effectiveClosure);
      if (rules.blocked) {
        status = 'REVIEW_REQUIRED';
        reviewReason = 'NIDHI_V2_CLOSURE_LEGAL_REVIEW_REQUIRED';
      } else if (elapsedMonths < rules.parameters.lockInMonths) {
        throw new Error('NIDHI_SETTLEMENT_LOCKIN_BLOCKED');
      } else if (rules.slabChart) {
        // Verified statutory slab override encodes final annual % p.a. (no extra penalty subtraction).
        const overrideSlab = pickInclusiveLowerFirstSlab(rules.slabChart.slabs, elapsedMonths);
        if (overrideSlab) {
          eligibleRate = new DepositDecimal(overrideSlab.annualRatePct);
          grossEarned = actualDepositInterest(pos.contributions, input.requestedDate, eligibleRate.toFixed(6), pos.terms.rounding);
          adjustedInterest = grossEarned.toFixed(2);
        } else if (elapsedMonths < rules.parameters.zeroInterestUntilMonths) {
          eligibleRate = new DepositDecimal(0);
        } else {
          status = 'REVIEW_REQUIRED';
          reviewReason = 'SIGNED_ELAPSED_RATE_REQUIRED';
        }
      } else if (closure.policyMode === 'CLIENT_CUSTOM_SLAB') {
        // Client custom rate chart encodes the final net annual rate per elapsed slab (no double penalty subtraction).
        const rate = closure.elapsedRates.find(({ fromMonths, toMonths }) => fromMonths <= elapsedMonths && elapsedMonths <= toMonths);
        if (rate) {
          eligibleRate = DepositDecimal.max(0, new DepositDecimal(rate.annualRate));
          grossEarned = actualDepositInterest(pos.contributions, input.requestedDate, eligibleRate.toFixed(6), pos.terms.rounding);
        } else if (elapsedMonths < rules.parameters.zeroInterestUntilMonths) {
          eligibleRate = new DepositDecimal(0);
        } else {
          status = 'REVIEW_REQUIRED';
          reviewReason = 'SIGNED_ELAPSED_RATE_REQUIRED';
        }
      } else if (elapsedMonths < rules.parameters.zeroInterestUntilMonths) {
        eligibleRate = new DepositDecimal(0);
      } else {
        const rate = closure.elapsedRates.find(({ fromMonths, toMonths }) => fromMonths <= elapsedMonths && elapsedMonths <= toMonths);
        if (!rate) {
          status = 'REVIEW_REQUIRED';
          reviewReason = 'SIGNED_ELAPSED_RATE_REQUIRED';
        } else {
          eligibleRate = DepositDecimal.max(0, new DepositDecimal(rate.annualRate).minus(rules.parameters.earlyClosureRatePenaltyPct));
          grossEarned = actualDepositInterest(pos.contributions, input.requestedDate, eligibleRate.toFixed(6), pos.terms.rounding);
        }
      }
    }
  } else if (input.settlementType === 'DECEASED_CLAIM' && !isV2DeathClaim) {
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
  const deathClaim = isV2DeathClaim && input.deathClaimId
    ? await readApprovedV2DeathClaim(tx, actor, pos.account, input.deathClaimId, input.requestedDate)
    : null;
  const taxPayee = deathClaim?.taxPayee;
  if (isV2DeathClaim && pos.terms.calculation === 'DEPOSIT_V2') {
    const instructions = dbClosurePolicy?.deceasedClaimPolicyJson as {
      exemptFromLockIn?: boolean; requireDeathCertificate?: boolean; requireMatchedClaimant?: boolean; defaultInterestBasis?: string;
    } | null;
    if (isV2MaturityClaim && deathClaim?.postMaturity && !deathClaim.postMaturity.settlementId) {
      // Approved case evidence limits this liability to the signed contractual maturity value.
    } else if (!isV2MaturityClaim && !deathClaim?.postMaturity && deathClaim && dbClosurePolicy && matchesV2ClosureRevision(pos.terms, dbClosurePolicy) &&
        instructions?.exemptFromLockIn === true && instructions.requireDeathCertificate === true &&
        instructions.requireMatchedClaimant === true && instructions.defaultInterestBasis === 'ELAPSED_RATE_NO_PENALTY' &&
        reqDate < pos.account.maturityDate) {
      closureEvidence = await resolveV2ClosureRule(tx, actor, input.requestedDate, governance.id, dbClosurePolicy.sourceClauseRef);
      const matchingRates = resolvedClosure?.elapsedRates.filter(({ fromMonths, toMonths }) =>
        fromMonths <= elapsedMonths && elapsedMonths <= toMonths);
      if (closureEvidence && matchingRates?.length === 1) {
        eligibleRate = new DepositDecimal(matchingRates[0].annualRate);
        grossEarned = actualDepositInterest(pos.contributions, input.requestedDate, eligibleRate.toFixed(6), pos.terms.rounding);
      } else {
        status = 'REVIEW_REQUIRED';
        reviewReason = closureEvidence ? 'SIGNED_ELAPSED_RATE_REQUIRED' : 'NIDHI_V2_CLOSURE_LEGAL_REVIEW_REQUIRED';
      }
    } else {
      status = 'REVIEW_REQUIRED';
      reviewReason = deathClaim ? 'NIDHI_V2_CLOSURE_LEGAL_REVIEW_REQUIRED' : 'VERIFIED_CLAIMANT_REQUIRED';
    }
  }
  if (pos.terms.calculation === 'DEPOSIT_V2') {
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
    (pos.terms.calculation === 'DEPOSIT_V2'
      ? input.payoutDestinationAccount !== recordedDest
      : Boolean(recordedDest) && input.payoutDestinationAccount !== recordedDest && !input.payoutDestinationReviewRef)
  ) {
    status = 'REVIEW_REQUIRED';
    reviewReason = 'PAYOUT_DESTINATION_CHANGED_REQUIRES_REVIEW';
  }
  if (status === 'QUOTED' && !policy && !dbClosurePolicy) {
    status = 'REVIEW_REQUIRED';
    reviewReason = 'SIGNED_SETTLEMENT_TAX_REQUIRED';
  }
  if (status === 'QUOTED' && isV2DeathClaim && !pos.terms.taxPolicyRef) {
    status = 'REVIEW_REQUIRED';
    reviewReason = 'SIGNED_SETTLEMENT_TAX_REQUIRED';
  }

  let excessInterestRecovery = new DepositDecimal(0);
  let unpaidInterest = new DepositDecimal(0);
  let accrualAdjustment = isV2RepricedClosure ? grossEarned.minus(pos.recognizedGrossAccrual) : new DepositDecimal(0);
  if (status === 'QUOTED') {
    if (interestAlreadyPaid.gt(grossEarned)) {
      excessInterestRecovery = interestAlreadyPaid.minus(grossEarned);
      if (isV2Preclosure && closureEvidence && dbClosurePolicy?.priorInterestRecoveryMode === 'OFFSET_FROM_PRINCIPAL_WITH_APPROVAL' &&
          pos.priorPayoutRecoverable && interestAlreadyPaid.lte(pos.recognizedGrossAccrual) && excessInterestRecovery.lt(fundedPrincipal)) {
        // The interest payable balance can only absorb the excess of recognized accrual over prior settled receipts.
        accrualAdjustment = interestAlreadyPaid.minus(pos.recognizedGrossAccrual);
      } else {
        status = 'REVIEW_REQUIRED';
        reviewReason = 'SIGNED_EXCESS_INTEREST_RECOVERY_REQUIRED';
      }
    } else {
      unpaidInterest = grossEarned.minus(interestAlreadyPaid);
      if (!isV2RepricedClosure && !grossEarned.eq(pos.recognizedGrossAccrual)) {
        status = 'REVIEW_REQUIRED';
        reviewReason = 'SETTLEMENT_ACCRUAL_RECONCILIATION_REQUIRED';
      } else if ((unpaidInterest.gt(0) || deathClaim?.payees) && pos.terms.taxPolicyRef &&
          (pos.terms.calculation === 'DEPOSIT_V2' || pos.terms.settlementPolicy?.taxTreatment === 'APPROVED_WITHHOLDING_POLICY')) {
        const dbTaxPolicy = await tx.nidhiWithholdingPolicy.findFirst({
          where: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            ...(simulation && pos.terms.calculation !== 'DEPOSIT_V2'
              ? { AND: [{ OR: [{ id: pos.terms.taxPolicyRef }, { policyCode: pos.terms.taxPolicyRef }] },
                { OR: [{ branchId: actor.branchId }, { branchId: null }] }] }
              : pos.terms.calculation === 'DEPOSIT_V2' ? { id: pos.terms.taxPolicyRef, OR: [{ branchId: actor.branchId }, { branchId: null }] } : { policyCode: pos.terms.taxPolicyRef }),
            approvedAt: { not: null },
            appliesFrom: { lte: reqDate },
            appliesUntil: { gt: reqDate },
          },
        });
        if (!dbTaxPolicy) {
          status = 'REVIEW_REQUIRED';
          reviewReason = 'APPROVED_TAX_POLICY_REQUIRED_AT_SETTLEMENT';
        } else if (pos.terms.calculation === 'DEPOSIT_V2' || simulation) {
          const checked = dbTaxPolicy.checkerId && dbTaxPolicy.checkerId !== dbTaxPolicy.makerId;
          const syntheticNoTax = dbTaxPolicy.isSyntheticNoWithholding && dbTaxPolicy.taxRegime === 'SANDBOX_NO_WITHHOLDING';
          const reviewedBeneficiary = taxPayee && taxPayee.withholdingPolicyId === dbTaxPolicy.id &&
            interestAlreadyPaid.isZero() && deathClaim;
          if (checked && deathClaim?.splitTax && deathClaim.payees && deathClaim.splitTax.policyId === dbTaxPolicy.id &&
              interestAlreadyPaid.isZero() && reqDate.getTime() === bDate.getTime() &&
              unpaidInterest.eq(claimPayeeTotal(deathClaim.payees.map(payee => ({ amount: payee.interest! }))))) {
            const beneficiaries = deathClaim.splitTax.members;
            const bookings = await Promise.all(deathClaim.payees.map(payee => resolveV2SettlementWithholding(tx, actor, {
              accountId: pos.account.id, memberId: payee.memberId,
              beneficiaryClaim: { id: deathClaim.id, panDigest: beneficiaries.find(member => member.memberId === payee.memberId)!.panDigest },
              kind: pos.account.kind, triggerDate: reqDate, grossInterest: payee.interest!, policy: dbTaxPolicy,
            })));
            if (bookings.every(booking => booking && new DepositDecimal(booking.calculation.netInterest).gte(0))) {
              splitTaxBookings = bookings.filter(booking => booking !== null);
              taxWithheld = claimPayeeTotal(splitTaxBookings.map(booking => ({ amount: booking.calculation.taxDeducted })));
            }
          } else if (checked && !deathClaim?.payees && !syntheticNoTax && !dbTaxPolicy.isSyntheticNoWithholding && reqDate.getTime() === bDate.getTime() &&
              (isV2Preclosure || input.settlementType === 'MATURITY' || reviewedBeneficiary)) {
            taxBooking = await resolveV2SettlementWithholding(tx, actor, {
              accountId: pos.account.id, memberId: reviewedBeneficiary ? taxPayee.memberId : pos.account.memberProfileId,
              ...(reviewedBeneficiary ? { beneficiaryClaim: { id: deathClaim.id, panDigest: taxPayee.panDigest } } : {}),
              kind: pos.account.kind, triggerDate: reqDate,
              grossInterest: unpaidInterest.toFixed(2), policy: dbTaxPolicy,
            });
          }
          if (!checked || (deathClaim?.splitTax ? !splitTaxBookings.length : !syntheticNoTax && !taxBooking)) {
            status = 'REVIEW_REQUIRED';
            reviewReason = 'SIGNED_SETTLEMENT_TAX_REQUIRED';
          }
          if (taxBooking) taxWithheld = new DepositDecimal(taxBooking.calculation.taxDeducted);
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

  const payable = fundedPrincipal.plus(unpaidInterest).minus(excessInterestRecovery).minus(taxWithheld);
  if (status === 'QUOTED' && deathClaim?.payees && !payable.plus(deathClaim.splitTax ? taxWithheld : 0).eq(claimPayeeTotal(deathClaim.payees))) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_ENTITLEMENT_REVIEW_REQUIRED');
  }
  const operation = isV2Preclosure ? 'PREMATURE_CLOSURE' : 'MATURITY';
  const policies = (pos.terms.calculation === 'DEPOSIT_V2' || simulation) && !isV2DeathClaim
    ? await readClosurePoliciesInTx(tx, actor.tenantId, operation) : undefined;
  if (status === 'QUOTED' && policies?.maturity) {
    const maturity = policies.maturity;
    const method = input.settlementType === 'RENEWAL' ? 'INTERNAL_TRANSFER' : 'BANK_TRANSFER';
    if (!maturity.allowedPaymentMethods.includes(method)) {
      status = 'REVIEW_REQUIRED';
      reviewReason = 'NIDHI_V2_PAYOUT_RECONCILIATION_REQUIRED';
    } else if (maturity.taxDeductionRequired && unpaidInterest.gt(0) && !taxBooking) {
      status = 'REVIEW_REQUIRED';
      reviewReason = 'APPROVED_TAX_POLICY_REQUIRED_AT_SETTLEMENT';
    }
  }
  const netPayable = status === 'QUOTED' ? payable : new DepositDecimal(0);
  if (netPayable.lt(0)) throw new Error('NIDHI_SETTLEMENT_NEGATIVE_PAYABLE');
  const control = policies && closureControlSnapshot(policies, operation, netPayable.toFixed(2));
  if (control && !bankSession()) assertSandboxOnlyFeatureAllowed();
  const overrides = rules?.overrides ?? [];
  const appliedOverride = overrides.find(row => !row.liveTransactionEligible) ?? overrides[0];
  const comparison = isV2Preclosure && closureEvidence && statutoryInterest !== undefined
    ? buildClosureComparisonPreview({
        principal: fundedPrincipal.toFixed(2), contractedRatePct: pos.quote.annualRate, actualTenureRatePct: companyRate ?? eligibleRate.toFixed(6),
        statutoryInterest, statutoryPenaltyReductionPct: closureEvidence.parameters.earlyClosureRatePenaltyPct,
        companyPolicyInterest: companyInterest ?? grossEarned.toFixed(2), appliedOverride, overrideAdjustedInterest: adjustedInterest,
        interestAdjustments: interestAlreadyPaid.negated().toFixed(2), taxDeductions: taxWithheld.toFixed(2), policyVersionId: governance.id,
      }) : undefined;
  if (comparison && status !== 'QUOTED') comparison.liveTransactionEligible = false;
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
      ...(simulation ? { simulation } : {}),
      ...(control ? { control } : {}),
      ...(overrides.length ? { overrides, comparison } : {}),
      productVersionId: pos.account.productVersionId,
      settlementPolicyEvidence: policy?.evidenceHash,
      ...(closureEvidence ? { regulatoryClosureEvidence: closureEvidence.evidence } : {}),
      ...(isV2RepricedClosure ? { recognizedGrossAccrual: pos.recognizedGrossAccrual, accrualAdjustment: accrualAdjustment.toFixed(2) } : {}),
      ...(deathClaim ? { deathClaim } : {}),
      ...(taxBooking ? { taxEvidence: taxBooking.quoteEvidence } : {}),
      ...(splitTaxBookings.length ? { beneficiaryTaxEvidence: splitTaxBookings.map(booking => booking.quoteEvidence) } : {}),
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
    control, overrides, comparison, simulation,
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
    isV2RepricedClosure,
    accrualAdjustment: accrualAdjustment.toFixed(2),
    taxBooking,
    splitTaxBookings,
  };
}

function v2DepositSettlementDraft(settlementId: string, businessDate: string, computed: Awaited<ReturnType<typeof computeSettlementQuote>>) {
  const delta = new DepositDecimal(computed.accrualAdjustment);
  const prefix = computed.account.kind === 'FD' ? 'fd' : 'rd';
  const kind = computed.isV2RepricedClosure ? `${prefix}_v2_preclosed` as const : `${prefix}_v2_taxed_maturity` as const;
  return {
    kind,
    subjectRef: computed.account.id, sourceRef: `settle-liab-${settlementId}`.slice(0, 128), sequence: 1, businessDate,
    components: { principal: new DepositDecimal(computed.fundedPrincipal).minus(computed.excessInterestRecovery).toFixed(2),
      ...(new DepositDecimal(computed.excessInterestRecovery).gt(0) ? { recovery: computed.excessInterestRecovery } : {}),
      interest: new DepositDecimal(computed.unpaidInterest).minus(computed.taxWithheld).toFixed(2), withholding: computed.taxWithheld,
      ...(delta.gt(0) ? { accrualIncrease: delta.toFixed(2) } : delta.lt(0) ? { accrualReduction: delta.abs().toFixed(2) } : {}) },
  };
}

export async function readSettlementForApproval(tx: Tx, actor: Actor, settlementId: string, businessDate?: string) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const row = await tx.nidhiDepositSettlement.findFirst({
    where: { ...scope, id: settlementId, status: 'QUOTED', settlementType: { in: ['PREMATURE_CLOSURE', 'DECEASED_CLAIM', 'MATURITY'] } },
  });
  if (!row || (businessDate !== undefined && row.businessDate.getTime() !== sandboxLedgerBusinessDay(businessDate).getTime())) {
    throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');
  }
  const computed = await computeSettlementQuote(tx, actor, {
    accountId: row.accountId, requestKey: row.requestKey, settlementType: settlementTypeSchema.parse(row.settlementType),
    requestedDate: row.requestedDate.toISOString().slice(0, 10), businessDate: row.businessDate.toISOString().slice(0, 10),
    evidenceHash: row.evidenceHash, policyVersionId: row.policyVersionId,
    deathClaimId: row.deathClaimId ?? undefined,
  });
  if (computed.status !== 'QUOTED' || computed.quoteHash !== row.quoteHash) {
    throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');
  }
  return { row, computed };
}

export function quoteV2DepositSettlementPosting(actor: Actor, settlementId: string, businessDate: string, reviewRequestId?: string) {
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    const { row, computed } = await readSettlementForApproval(tx, actor, settlementId, businessDate);
    if (reviewRequestId) await enforceClosureControl(tx, actor, computed.control, row.quoteHash, { requestId: reviewRequestId });
    return computed.isV2RepricedClosure || computed.taxBooking || computed.splitTaxBookings.length ? v2DepositSettlementDraft(row.id, businessDate, computed) : null;
  }, closureTransactionOptions);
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
      return { ...existing, control: computed.control, comparison: computed.comparison, overrides: computed.overrides };
    }
    const created = await tx.nidhiDepositSettlement.create({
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
        deathClaimId: parsed.deathClaimId,
        makerId: actor.userId,
      },
    });
    const snapshot = { ...(bankSession() ? {manualReleaseId:bankSession()!.releaseId} : {}), ...(computed.simulation ? { simulation: computed.simulation } : {}), control: computed.control, comparison: computed.comparison, overrides: computed.overrides };
    if (bankSession() || computed.simulation || computed.control || computed.comparison || computed.overrides.length) {
      await tx.auditLog.create({ data: { tenantId: actor.tenantId, userId: actor.userId,
        action: 'nidhi_closure_quote_snapshot', entityType: 'nidhi_deposit_settlement', entityId: created.id,
        newValue: JSON.stringify({ ...scope, quoteHash: created.quoteHash, ...snapshot }) } });
    }
    return { ...created, ...snapshot };
  }, closureTransactionOptions);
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
    deathClaimId: settlement.deathClaimId ?? undefined,
    ...deceasedClaimMeta,
  });
  if (recomputed.status !== 'QUOTED' || recomputed.quoteHash !== settlement.quoteHash) throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');
  for (const override of recomputed.overrides) assertSettlementOverrideLiveEligible(override);
  await enforceClosureControl(tx, actor, recomputed.control, settlement.quoteHash, { decisionId: parsed.approvalDecisionId });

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

  const v2Ledger = recomputed.isV2RepricedClosure || Boolean(recomputed.taxBooking) || recomputed.splitTaxBookings.length > 0;
  const liabilityDraft = v2Ledger ? v2DepositSettlementDraft(settlement.id, parsed.businessDate, recomputed) : {
    kind: maturedKind,
    subjectRef: settlement.accountId,
    sourceRef: `settle-liab-${settlement.id}`.slice(0, 128),
    sequence: 1,
    businessDate: parsed.businessDate,
    components,
  } as const;
  const { event: liabilityEvent } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
    ...liabilityDraft, decisionId: parsed.decisionId,
  }, { allowV2DepositSettlement: v2Ledger });

  const split = recomputed.splitTaxBookings.length > 0;
  for (const tax of recomputed.taxBooking ? [recomputed.taxBooking] : recomputed.splitTaxBookings) {
    await tx.nidhiTaxEventLedger.create({ data: {
      ...scope, memberProfileId: tax.memberId, panDigest: tax.panDigest, accountId: settlement.accountId,
      sourceEventType: split ? 'CLAIM_BENEFICIARY' : settlement.settlementType === 'DECEASED_CLAIM' || recomputed.isV2RepricedClosure ? 'CLOSURE_PAYOUT' : 'MATURITY_PAYOUT',
      sourceEventId: split ? createHash('sha256').update(JSON.stringify([settlement.id, tax.memberId])).digest('hex') : settlement.id,
      ...(split ? { claimSettlementId: settlement.id } : {}),
      triggerDate: recomputed.reqDate, taxYearCode: tax.taxYearCode, taxRegime: tax.regime, statutorySectionRef: tax.statutorySectionRef,
      withholdingPolicyId: tax.quoteEvidence.policyId, priorCumulativeGross: tax.calculation.priorCumulativeGross,
      priorCumulativeTax: tax.calculation.priorCumulativeTax, grossInterest: tax.grossInterest,
      applicableRatePct: tax.calculation.effectiveRatePct, taxDeducted: tax.calculation.taxDeducted, netInterest: tax.calculation.netInterest,
      financialEventId: liabilityEvent.id, eventStatus: 'BOOKED', traceJson: tax.quoteEvidence,
    } });
  }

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
          deathClaimId: settlement.deathClaimId,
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
  return runNidhiLedgerTransaction((tx) => executeNidhiSettlementInTx(tx, actor, matrix, input), closureTransactionOptions);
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

export function settlementPayoutReference(settlementId: string) {
  return (`settle-pay-${settlementId}`).slice(0, 128);
}

export function nidhiUnclaimedClaimSourceRef(settlementId: string, claimantEvidenceHash: string) {
  return `settle-claim-${createHash('sha256').update(JSON.stringify([settlementId, nidhiEvidenceHash.parse(claimantEvidenceHash)])).digest('hex')}`;
}

type ClaimSettlement = Pick<Prisma.NidhiDepositSettlementGetPayload<object>,
  'id' | 'deathClaimId' | 'accountId' | 'status' | 'businessDate' | 'netPayable' | 'settlementType' | 'taxWithheld' | 'interestAlreadyPaid' | 'payoutEventId' | 'liabilityEventId'>;

function claimPayeeTotal(payees: { amount: string }[]) {
  return payees.reduce((sum, payee) => sum.plus(payee.amount), new DepositDecimal(0));
}

export async function findV2DeathClaimForSettlement(tx: Pick<Tx, 'nidhiDepositDeathClaim'>, actor: Actor, settlement: ClaimSettlement) {
  if (settlement.deathClaimId) return settlement.deathClaimId;
  if (settlement.settlementType !== 'MATURITY') return null;
  const claim = await tx.nidhiDepositDeathClaim.findFirst({ where: {
    tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, accountId: settlement.accountId,
    status: 'APPROVED', proof: { path: '$.postMaturity.settlementId', equals: settlement.id },
  }, select: { id: true } });
  return claim?.id ?? null;
}

function payeePayoutSource(settlementId: string, bankReference: string) {
  return `claim-pay-${createHash('sha256').update(JSON.stringify([settlementId, bankReference])).digest('hex')}`;
}

export async function buildV2DeathClaimPayoutDraft(tx: Tx, actor: Actor,
  settlement: ClaimSettlement, businessDate: string, settlementLineId: string | undefined) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const date = sandboxLedgerBusinessDay(businessDate);
  const claimId = await findV2DeathClaimForSettlement(tx, actor, settlement);
  if (!claimId || !settlementLineId || date < settlement.businessDate ||
      !['PAYMENT_PENDING', 'UNCLAIMED'].includes(settlement.status)) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_BANK_EVIDENCE_REQUIRED');
  }
  const account = await scopedDepositAccount(tx, actor, settlement.accountId);
  const claim = await readApprovedV2DeathClaim(tx, actor, account, claimId, businessDate, true);
  const booked = claim.postMaturity?.settlementId === settlement.id;
  if ((!booked && (settlement.status !== 'PAYMENT_PENDING' ||
      date.getTime() !== settlement.businessDate.getTime())) ||
      (booked && (date < account.maturityDate || !settlement.interestAlreadyPaid.isZero()))) {
    throw new Error('NIDHI_V2_DEATH_CLAIM_BANK_EVIDENCE_REQUIRED');
  }
  const reallocation = booked && settlement.taxWithheld.gt(0)
    ? await readBookedMaturityTaxReallocation(tx, scope, settlement.id, settlement.liabilityEventId, claim.id, claim.proofHash, settlement.taxWithheld)
    : null;
  if (booked && settlement.taxWithheld.gt(0) && !reallocation) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_REQUIRED');
  if (booked && !reallocation) {
    const { terms } = contractedDepositQuote(account);
    const policy = terms.taxPolicyRef ? await tx.nidhiWithholdingPolicy.findFirst({ where: {
      tenantId: scope.tenantId, appType: scope.appType, OR: [{ branchId: scope.branchId }, { branchId: null }],
      id: terms.taxPolicyRef, status: 'APPROVED', approvedAt: { not: null }, isSyntheticNoWithholding: true,
      taxRegime: 'SANDBOX_NO_WITHHOLDING', appliesFrom: { lte: settlement.businessDate }, appliesUntil: { gt: settlement.businessDate },
    }, select: { makerId: true, checkerId: true } }) : null;
    if (!policy?.checkerId || policy.checkerId === policy.makerId) throw new Error('SIGNED_SETTLEMENT_TAX_REQUIRED');
  }
  const line = await tx.bankStatementLine.findFirst({
    where: { id: settlementLineId, status: 'unmatched', matchedJournalLineId: null, credit: 0,
      ...(claim.payees || booked ? { OR: [{ valueDate: date }, { valueDate: null, postingDate: date }] } : { postingDate: date }),
      statement: { bankAccount: { ...scope, isActive: true } } },
    select: { reference: true, debit: true },
  });
  const payee = claim.payees?.find(entry => entry.bankReference === line?.reference);
  let amount = payee?.amount ?? settlement.netPayable.toFixed(2);
  if (claim.splitTax && claim.payees && payee) {
    const taxes = await tx.nidhiTaxEventLedger.findMany({
      where: { ...scope, claimSettlementId: settlement.id, accountId: account.id, financialEventId: settlement.liabilityEventId,
        sourceEventType: 'CLAIM_BENEFICIARY', eventStatus: 'BOOKED', parentTaxableEventId: null },
      select: { memberProfileId: true, grossInterest: true, taxDeducted: true, panDigest: true },
    });
    const selectedTax = taxes.find(row => row.memberProfileId === payee.memberId);
    if (!selectedTax || taxes.length !== claim.payees.length ||
        !taxes.every(row => claim.payees!.some(entry => entry.memberId === row.memberProfileId && row.grossInterest.eq(entry.interest!) &&
          claim.splitTax!.members.some(member => member.memberId === entry.memberId && member.panDigest === row.panDigest))) ||
        !settlement.taxWithheld.eq(claimPayeeTotal(taxes.map(row => ({ amount: row.taxDeducted.toFixed(2) }))))) {
      throw new Error('NIDHI_V2_DEATH_CLAIM_BANK_EVIDENCE_REQUIRED');
    }
    amount = new DepositDecimal(payee.amount).minus(selectedTax.taxDeducted).toFixed(2);
  }
  if (!line || !line.debit.eq(amount) || (claim.payees ? !payee || !settlement.netPayable.plus(claim.splitTax ? settlement.taxWithheld : 0).eq(claimPayeeTotal(claim.payees))
    : line.reference !== claim.bankReference)) throw new Error('NIDHI_V2_DEATH_CLAIM_BANK_EVIDENCE_REQUIRED');

  const sources = claim.payees?.map(entry => payeePayoutSource(settlement.id, entry.bankReference)) ?? [];
  const sourceRef = claim.payees || booked ? payeePayoutSource(settlement.id, line.reference!) : claim.bankReference!;
  const kind = settlement.status === 'UNCLAIMED' ? 'unclaimed_maturity_paid' as const : 'maturity_paid' as const;
  return { draft: { kind, subjectRef: account.id, sourceRef, sequence: 1, businessDate, settlementLineId,
    deathClaimProofHash: reallocation
      ? createHash('sha256').update(JSON.stringify([claim.proofHash, reallocation])).digest('hex') : claim.proofHash,
    ...(claim.payees || booked ? { deathClaimBankReference: line.reference! } : {}),
    components: { amount } }, sources };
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
  const originalDepositor = 'claimantDecisionId' in parsed;
  const claimId = await findV2DeathClaimForSettlement(tx, actor, settlement);
  if (originalDepositor && claimId) throw new Error('NIDHI_SETTLEMENT_STATE');
  const date = sandboxLedgerBusinessDay(parsed.businessDate);
  const unclaimed = originalDepositor || (Boolean(claimId) && settlement.status === 'UNCLAIMED');
  const kind = unclaimed ? 'unclaimed_maturity_paid' : 'maturity_paid';
  const sourceRef = originalDepositor
    ? nidhiUnclaimedClaimSourceRef(settlement.id, parsed.claimantEvidenceHash) : settlementPayoutReference(settlement.id);
  if (originalDepositor) {
    const account = await scopedDepositAccount(tx, actor, settlement.accountId);
    const member = await requireNidhiMember(tx, actor, account.memberProfileId);
    const claimIntent = nidhiUnclaimedClaimIntentRef(actor, account.id, member.customerId, settlement.netPayable.toFixed(2), parsed);
    await requireNidhiSandboxDecision(tx, actor, parsed.claimantDecisionId, account.id, 'closeDeposit', claimIntent);
  }
  const finished = settlement.status === 'PAID' || settlement.status === 'CLOSED';
  if (finished || claimId) {
    const line = claimId ? await tx.bankStatementLine.findFirst({
      where: { id: parsed.settlementLineId, statement: { bankAccount: scope } }, select: { reference: true },
    }) : null;
    const prior = await tx.nidhiFinancialEvent.findFirst({ where: {
      ...scope, subjectRef: settlement.accountId,
      ...(claimId ? {
        kind: { in: ['maturity_paid', 'unclaimed_maturity_paid'] },
        OR: [
          ...(finished && settlement.payoutEventId ? [{ id: settlement.payoutEventId }] : []),
          ...(line?.reference ? [{ sourceRef: payeePayoutSource(settlement.id, line.reference) }] : []),
        ],
      } : { id: settlement.payoutEventId ?? '', kind, ...(originalDepositor ? { sourceRef } : {}) }),
      policyDecisionId: parsed.decisionId, bankEvidenceId: parsed.settlementLineId,
      businessDate: date, reversal: { is: null },
    }, select: { id: true } });
    if (prior) return { settlement, payoutEventId: prior.id, replayed: true };
    if (finished) throw new Error('NIDHI_SETTLEMENT_PAYOUT_REPLAY_CONFLICT');
  }
  if (settlement.status !== (unclaimed ? 'UNCLAIMED' : 'PAYMENT_PENDING')) throw new Error('NIDHI_SETTLEMENT_STATE');

  const account = await scopedDepositAccount(tx, actor, settlement.accountId);
  await lockNidhiMemberAndDeposits(tx, scope, account.memberProfileId, [settlement.accountId]);
  // A booked liability keeps its original amount. Recheck its exceptions before
  // releasing funds, without applying a newer policy to the signed contract.
  if (settlement.settlementType === 'PREMATURE_CLOSURE') {
    const snapshot = await tx.auditLog.findFirst({ where: {
      tenantId: actor.tenantId, entityType: 'nidhi_deposit_settlement', entityId: settlement.id,
      action: 'nidhi_closure_quote_snapshot',
    }, select: { newValue: true } });
    if (bankSession() && !snapshot) throw Error('NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE');
    if (snapshot) {
      const evidence = z.object({
        appType: z.literal(actor.appType), branchId: z.literal(actor.branchId), quoteHash: z.literal(settlement.quoteHash),
        simulation: z.object({ mode: z.literal(INTERNAL_PRODUCT_MODE), profileId: z.string() }).optional(),
        overrides: z.array(z.object({ id: z.string(), versionNumber: z.number() })),
      }).parse(JSON.parse(snapshot.newValue ?? 'null'));
      if (evidence.simulation && (await internalProductProfile(tx, actor, date))?.id !== evidence.simulation.profileId) {
        throw new Error('NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE');
      }
      await requireLiveInstruments(tx,evidence.overrides.map(item=>item.id));
      for (const item of evidence.overrides) {
        if (!bankSession()) assertSandboxOnlyFeatureAllowed();
        const active = await tx.nidhiStatutoryOverride.findFirst({ where: {
          tenantId: actor.tenantId, appType: actor.appType, id: item.id, versionNumber: item.versionNumber,
          AND: [{ OR: [{ branchId: actor.branchId }, { branchId: null }] },
            { OR: [{ effectiveTo: null }, { effectiveTo: { gt: date } }] }],
          effectiveFrom: { lte: date },
        } });
        if (!active) throw new Error('NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE');
        assertSettlementOverrideLiveEligible(active);
      }
    }
  }
  const deathPayout = claimId
    ? await buildV2DeathClaimPayoutDraft(tx, actor, settlement, parsed.businessDate, parsed.settlementLineId)
    : null;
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
    sourceRef: deathPayout?.draft.sourceRef ?? sourceRef.slice(0, 128),
    sequence: 1,
    businessDate: parsed.businessDate,
    decisionId: parsed.decisionId,
    settlementLineId: parsed.settlementLineId,
    deathClaimProofHash: deathPayout?.draft.deathClaimProofHash,
    deathClaimBankReference: deathPayout?.draft.deathClaimBankReference,
    components: { amount: deathPayout?.draft.components.amount ?? settlement.netPayable.toFixed(2) },
  }, { allowUnclaimedMaturityPayment: unclaimed, allowV2DeathClaimPayout: Boolean(deathPayout) });

  if (deathPayout?.sources.length) {
    const paid = await tx.nidhiFinancialEvent.count({ where: {
      ...scope, subjectRef: account.id, kind, sourceRef: { in: deathPayout.sources }, reversal: { is: null },
    } });
    if (paid < deathPayout.sources.length) return { settlement, payoutEventId: payoutEvent.id, replayed: false };
  }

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

  return { settlement: updated, payoutEventId: payoutEvent.id, replayed: false };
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
  return runNidhiLedgerTransaction((tx) => settleNidhiMaturityPayoutInTx(tx, actor, matrix, input), closureTransactionOptions);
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
  if (recomputed.status !== 'QUOTED' || recomputed.quoteHash !== settlement.quoteHash) throw new Error('NIDHI_SETTLEMENT_STALE_QUOTE');
  for (const override of recomputed.overrides) assertSettlementOverrideLiveEligible(override);
  await enforceClosureControl(tx, actor, recomputed.control, settlement.quoteHash, { decisionId: parsed.approvalDecisionId });
  const oldAccount = recomputed.account;

  if (parsed.memberRenewalConsent === false) {
    throw new Error('NIDHI_RENEWAL_CONSENT_REQUIRED');
  }
  const activeClosureForRenewal = await tx.nidhiClosurePolicyRevision.findFirst({
    where: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      depositKind: oldAccount.kind,
      ...(contractedDepositQuote(oldAccount).terms.calculation === 'DEPOSIT_V2'
        ? { branchId: actor.branchId, id: contractedDepositQuote(oldAccount).terms.closurePolicyRef }
        : { proposalChartJson: { equals: Prisma.DbNull } }),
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

export type ClosureComparisonPreview = {
  principalOrOutstanding: string;
  contractedInterestRatePct: string;
  actualTenureInterestRatePct: string;
  statutoryCalculation: {
    interestAmount: string;
    penaltyReductionPct: string;
    grossAmount: string;
  };
  companyPolicyCalculation: {
    interestAmount: string;
    grossAmount: string;
  };
  appliedOverride: {
    overrideCode: string;
    overrideType: string;
    complianceStatus: string;
    liveTransactionEligible: boolean;
  } | null;
  overrideAdjustedCalculation: {
    interestAmount: string;
    grossAmount: string;
  } | null;
  interestAdjustments: string;
  taxDeductions: string;
  finalSettlementAmount: string;
  policyVersionId: string | null;
  complianceStatus: string;
  liveTransactionEligible: boolean;
};

/**
 * Pure server-side comparison preview separating original statutory Rule 13(6)
 * calculation, company policy calculation, and any override-adjusted result (STABLE-8).
 */
export function buildClosureComparisonPreview(input: {
  principal: string;
  contractedRatePct: string;
  actualTenureRatePct: string;
  statutoryInterest: string;
  statutoryPenaltyReductionPct: string;
  companyPolicyInterest: string;
  overrideAdjustedInterest?: string | null;
  appliedOverride?: {
    overrideCode: string;
    overrideType: string;
    complianceStatus: string;
    liveTransactionEligible: boolean;
  } | null;
  interestAdjustments?: string;
  taxDeductions?: string;
  policyVersionId?: string | null;
}): ClosureComparisonPreview {
  const principal = new DepositDecimal(input.principal);
  const statInterest = new DepositDecimal(input.statutoryInterest);
  const compInterest = new DepositDecimal(input.companyPolicyInterest);
  const overrideInterest =
    input.overrideAdjustedInterest != null ? new DepositDecimal(input.overrideAdjustedInterest) : null;
  const adjustments = new DepositDecimal(input.interestAdjustments ?? '0');
  const tax = new DepositDecimal(input.taxDeductions ?? '0');
  const effectiveInterest =
    input.appliedOverride && overrideInterest ? overrideInterest : compInterest;
  const finalAmount = DepositDecimal.max(0, principal.plus(effectiveInterest).plus(adjustments).minus(tax));

  return {
    principalOrOutstanding: principal.toFixed(2),
    contractedInterestRatePct: new DepositDecimal(input.contractedRatePct).toFixed(2),
    actualTenureInterestRatePct: new DepositDecimal(input.actualTenureRatePct).toFixed(2),
    statutoryCalculation: {
      interestAmount: statInterest.toFixed(2),
      penaltyReductionPct: new DepositDecimal(input.statutoryPenaltyReductionPct).toFixed(2),
      grossAmount: principal.plus(statInterest).toFixed(2),
    },
    companyPolicyCalculation: {
      interestAmount: compInterest.toFixed(2),
      grossAmount: principal.plus(compInterest).toFixed(2),
    },
    appliedOverride: input.appliedOverride ?? null,
    overrideAdjustedCalculation:
      input.appliedOverride && overrideInterest
        ? {
            interestAmount: overrideInterest.toFixed(2),
            grossAmount: principal.plus(overrideInterest).toFixed(2),
          }
        : null,
    interestAdjustments: adjustments.toFixed(2),
    taxDeductions: tax.toFixed(2),
    finalSettlementAmount: finalAmount.toFixed(2),
    policyVersionId: input.policyVersionId ?? null,
    complianceStatus: input.appliedOverride?.complianceStatus ?? 'COMPLIANT',
    liveTransactionEligible: input.appliedOverride ? input.appliedOverride.liveTransactionEligible : true,
  };
}

/**
 * Blocks live financial settlement whenever a referenced statutory override is
 * non-compliant, unverified, expired, or revoked.
 */
export function assertSettlementOverrideLiveEligible(
  override: { liveTransactionEligible: boolean; complianceStatus: string; workflowStatus: string } | null,
): void {
  if (!override) return;
  if (override.workflowStatus !== 'ACTIVE' || !override.liveTransactionEligible ||
      !['COMPLIANT', 'VERIFIED_STATUTORY_EXCEPTION'].includes(override.complianceStatus)) {
    throw new Error('NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE');
  }
}
