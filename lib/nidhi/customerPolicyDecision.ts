import { quoteNidhiDepositAccrual } from './deposits/accrual';
import { bankSession } from '@/lib/nidhi/execution/manualBank';
import { localProductScope } from './internalProducts';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { loanV2Acceptance } from './loanV2Contract';
import { loanV2PaymentInput, loanV2ReturnInput, quoteV2LoanPayment, quoteV2LoanReturn, resolveV2LoanReceiptMatrix } from './loanV2Servicing';
import { ALL_V2_BANK_RECEIPT_KINDS, ALL_V2_CASH_RECEIPT_KINDS, ALL_V2_LOAN_RECEIPT_KINDS } from './loanV2ReceiptReader';
import { loanV2TrancheQuoteInput, quoteV2LoanTranche } from './loanV2Tranches';
import type { WP29ClauseResult } from './regulatory/clauseEvaluators';
import {
  nidhiPostingIntentRef,
  nidhiReversalIntentRef,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import { planNidhiPosting } from '@/lib/accounting/nidhiPostingPlan';
import prisma from '@/lib/db';
import { buildSandboxLedgerMatrixSummary } from './activation';
import { nidhiCount, nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import { nidhiUpperRef } from './lendingLifecycleRules';
import {
  nidhiAccrualCorrectionIntentRef,
  quoteNidhiAccrualCorrection,
  type NidhiAccrualCorrectionInput,
} from './deposits/accrualCorrections';
import {
  depositAccountAdmissionIntent,
  fixedDepositFundingDraft,
  recheckNidhiDepositApplication,
  scopedDepositAccount,
} from './deposits/accounts';
import {
  depositLimitsIntent,
  depositProductIntent,
  quoteNidhiDepositInTx,
} from './deposits/products';
import { planRecurringReceipt } from './deposits/recurring';
import {
  buildV2DeathClaimPayoutDraft,
  findV2DeathClaimForSettlement,
  nidhiRenewalApprovalIntentRef,
  nidhiSettlementApprovalIntentRef,
  quoteV2DepositSettlementPosting,
  nidhiUnclaimedClaimIntentRef,
  nidhiUnclaimedClaimSourceRef, settlementPayoutReference,
} from './deposits/settlement';
import { depositMonths } from './deposits/terms';
import { NIDHI_APP_TYPE } from './edition';
import {
  buildNidhiLoanClosureIntent,
  buildNidhiLoanFundingApprovalIntent,
  buildNidhiLoanFundingDraft,
  buildNidhiLoanSanctionIntent,
  quoteNidhiSecuredLoanFromServer,
} from './lending';
import { deriveLoanRepaymentAllocationInTx, buildNidhiLoanRepaymentLedgerDraft } from './collections';
import {
  memberAdmissionIntent,
  readNidhiMembershipAdmission,
  requireNidhiMember,
  shareTermsIntent,
} from './membership/members';
import { nomineeRevisionIntent } from './membership/nominees';
import {
  computeNidhiDividendEntitlements,
  dividendTermsIntentRef,
  memberExitIntentRef,
  shareTransferIntentRef,
} from './membership/shareLifecycle';
import { shareAllotmentDraft, shareSubscriptionDraft } from './membership/shares';
import {
  nidhiPayoutBatchIntentRef,
  nidhiPayoutOutcomeIntentRef,
} from './payouts/payoutEngine';
import { readDividendPayoutSnapshot } from './membership/dividendPayouts';
import {
  commandRules,
  existingObligationCommands,
  type NidhiCommand,
  type NidhiPolicyFacts,
} from './policy';
import {
  assertSandboxPolicyAuthority,
  recordSandboxPolicyDecision,
  type NidhiPolicyActor,
} from './policyStore';
import {
  buildNidhiDayCloseApprovalIntent,
  buildNidhiDayReopenApprovalIntent,
  countCashDenominations,
} from './teller';
import { nidhiBankSplitReturnSourceRef, quoteNidhiBankSplit } from './banking/bankSplitSettlement';

const ruleOutcomeSchema = z.enum(['PASS', 'FAIL', 'UNRESOLVED']);
const ruleOutcomesMapSchema = z.record(
  z.string().regex(/^N(?:0[1-9]|1[0-3])$/),
  ruleOutcomeSchema,
);

const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('admitMember'), memberId: nidhiReference }).strict(),
  z.object({
    kind: z.literal('verifyNominees'),
    memberProfileId: nidhiReference,
    revision: nidhiReference,
  }).strict(),
  z.object({ kind: z.literal('approveShareTerms'), termsId: nidhiReference }).strict(),
  z.object({
    kind: z.literal('shareSubscription'),
    applicationId: nidhiReference,
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    kind: z.literal('shareAllotment'),
    applicationId: nidhiReference,
    businessDate: z.iso.date(),
    resolutionHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    kind: z.literal('transferShares'),
    requestKey: nidhiReference,
    fromMemberId: nidhiReference,
    toMemberId: nidhiReference,
    shares: nidhiCount,
    reason: z.string().trim().min(2).max(255),
  }).strict(),
  z.object({
    kind: z.literal('exitMembership'),
    memberProfileId: nidhiReference,
    requestKey: nidhiReference,
    exitType: z.enum(['VOLUNTARY_EXIT', 'DECEASED_TRANSMISSION']),
    claimantName: z.string().trim().min(2).max(191).optional(),
    evidenceHash: nidhiEvidenceHash,
  }).strict(),
  z.object({
    kind: z.literal('declareDividend'),
    phase: z.enum(['terms', 'posting']),
    fyCode: z.string().regex(/^FY\d{4}-\d{2}$/),
    resolutionRef: nidhiReference,
    recordDate: z.iso.date(),
    businessDate: z.iso.date(),
    distributableProfit: nidhiMoney,
    dividendRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
    statutoryCapPct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/),
    faceValue: nidhiMoney,
    evidenceHash: nidhiEvidenceHash,
  }).strict(),
  z.object({ kind: z.literal('approveDepositLimits'), limitsId: nidhiReference }).strict(),
  z.object({ kind: z.literal('publishDepositProduct'), versionId: nidhiReference }).strict(),
  z.object({ kind:z.literal('depositAccrual'), accountId:nidhiReference, through:z.iso.date() }).strict(),
  z.object({ kind: z.literal('openDeposit'), accountId: nidhiReference }).strict(),
  z.object({ kind: z.literal('fundFixedDeposit'), accountId: nidhiReference }).strict(),
  z.object({
    kind: z.literal('postRdReceipt'),
    accountId: nidhiReference,
    requestKey: nidhiReference,
    valueDate: z.iso.date(),
    amount: nidhiMoney,
  }).strict(),
  z.object({
    kind: z.literal('accrualCorrection'),
    phase: z.enum(['correction', 'receipt', 'reversal', 'adjustment']),
    accountId: nidhiReference,
    requestKey: nidhiReference,
    correctionType: z.enum(['BACKDATED_CONTRIBUTION', 'CONTRIBUTION_REVERSAL', 'REPOST_REVERSED_ACCRUAL']),
    businessDate: z.iso.date(),
    valueDate: z.iso.date(),
    reason: z.string().trim().min(3).max(500),
    amount: nidhiMoney.optional(),
    targetContributionId: nidhiReference.optional(),
  }).strict(),
  z.object({
    kind: z.literal('approveSettlement'),
    settlementId: nidhiReference,
    businessDate: z.iso.date().optional(),
    newProductCode: nidhiReference.optional(),
    tenureMonths: depositMonths.optional(),
    newEvidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    kind: z.literal('settlementLiability'),
    settlementId: nidhiReference,
    businessDate: z.iso.date(),
    postingKind: z.enum(['matured', 'unclaimed', 'renewal_transfer']),
  }).strict(),
  z.object({
    kind: z.literal('maturityPayout'),
    settlementId: nidhiReference,
    businessDate: z.iso.date(),
    settlementLineId: nidhiReference.optional(),
    unclaimed: z.boolean().optional(),
    claimantEvidenceHash: nidhiEvidenceHash.optional(),
  }).strict(),
  z.object({
    kind: z.literal('unclaimedClaim'),
    settlementId: nidhiReference,
    businessDate: z.iso.date(),
    settlementLineId: nidhiReference,
    claimantEvidenceHash: nidhiEvidenceHash,
  }).strict(),
  z.object({
    kind: z.literal('sanctionLoan'),
    loanCode: nidhiUpperRef,
    customerId: nidhiReference,
    collateralClass: z.enum(['GOLD', 'PROPERTY', 'FD_LIEN']),
    collateralId: nidhiUpperRef,
    requestedPrincipal: nidhiMoney,
    tenureMonths: z.number().int().positive().max(120),
    annualRatePct: z.number().nonnegative().max(50),
    startDate: z.iso.date(),
    lendingTermsId: nidhiReference,
    policyVersionId: nidhiReference,
    v2: loanV2Acceptance,
  }).strict(),
  z.object({
    kind: z.literal('loanV2BankPayment'),
    quote: loanV2PaymentInput,
    expectedQuoteHash: nidhiEvidenceHash,
    settlementLineId: nidhiReference,
  }).strict(),
  z.object({
    kind: z.literal('disburseLoanTranche'),
    quote: loanV2TrancheQuoteInput.omit({ settlementLineId: true }),
    expectedQuoteHash: nidhiEvidenceHash,
    settlementLineId: nidhiReference,
  }).strict(),
  loanV2ReturnInput.extend({ kind: z.literal('loanV2BankReturn') }),
  z.object({
    kind: z.literal('loanV2InterestAccrual'),
    loanId: nidhiReference,
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    businessDate: z.iso.date(),
    amount: nidhiMoney,
    direction: z.enum(['ACCRUE', 'REVERSE']),
  }).strict(),
  z.object({
    kind: z.literal('loanV2PenaltyAssess'),
    loanId: nidhiReference,
    chargeKind: z.enum(['PENALTY', 'FEE']),
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    businessDate: z.iso.date(),
    amount: nidhiMoney,
  }).strict(),
  z.object({
    kind: z.literal('loanV2PenaltyWaive'),
    loanId: nidhiReference,
    chargeKind: z.enum(['PENALTY', 'FEE']),
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    businessDate: z.iso.date(),
    amount: nidhiMoney,
  }).strict(),
  z.object({
    kind: z.literal('fundLoanApproval'),
    loanId: nidhiReference,
    settlementLineId: nidhiReference,
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    kind: z.literal('fundLoanLedger'),
    loanId: nidhiReference,
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    kind: z.literal('settleLoan'),
    loanId: nidhiReference,
    releasedById: nidhiReference,
  }).strict(),
  z.object({
    kind: z.literal('collectionLoanRepayment'),
    loanId: nidhiReference,
    requestKey: nidhiReference,
    sequence: z.number().int().positive(),
    collectionDate: z.iso.date(),
    amount: nidhiMoney,
    principalAmt: nidhiMoney.optional(),
    interestAmt: nidhiMoney.optional(),
    paymentMode: z.enum(['cash', 'verified_upi', 'cheque', 'bank_transfer']).optional(),
  }).strict(),
  z.object({
    kind: z.literal('reverseEvent'),
    originalEventId: z.string().min(1).max(191),
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    businessDate: z.iso.date(),
    settlementLineId: nidhiReference.optional(),
  }).strict(),
  z.object({
    kind: z.literal('chequeClear'),
    chequeId: nidhiReference,
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    kind: z.literal('dayClose'),
    businessDate: z.iso.date(),
    counts: z.array(z.object({
      denomination: z.number().int().positive(),
      pieceCount: z.number().int().nonnegative(),
    }).strict()).min(1),
  }).strict(),
  z.object({
    kind: z.literal('dayReopen'),
    businessDate: z.iso.date(),
    reason: z.string().trim().min(1).max(255),
  }).strict(),
  z.object({
    kind: z.literal('approvePayoutBatch'),
    batchId: nidhiReference,
  }).strict(),
  z.object({
    kind: z.literal('confirmPayoutAttempt'),
    attemptId: nidhiReference,
    businessDate: z.iso.date(),
  }).strict(),
  z.object({
    kind: z.literal('recordPayoutOutcome'),
    attemptId: nidhiReference,
    result: z.enum(['UNKNOWN', 'FAILED']),
    observedOn: z.iso.date(),
    evidenceHash: nidhiEvidenceHash,
  }).strict(),
  z.object({
    kind: z.literal('bankSplitSettle'),
    phase: z.enum(['approval', 'ledger']),
    bankLineId: nidhiReference,
    attemptIds: z.array(nidhiReference).min(2).max(500),
  }).strict(),
]);

export type CustomerDecisionTarget = z.infer<typeof targetSchema>;
export type CustomerDecisionTargetKind = CustomerDecisionTarget['kind'];

const KIND_COMMAND_META: Record<CustomerDecisionTargetKind, {
  command: NidhiCommand;
  rules: readonly string[];
  existingObligationRequired: boolean;
}> = {
  admitMember: { command: 'admitMember', rules: commandRules.admitMember, existingObligationRequired: existingObligationCommands.has('admitMember') },
  verifyNominees: { command: 'verifyNominees', rules: commandRules.verifyNominees, existingObligationRequired: existingObligationCommands.has('verifyNominees') },
  approveShareTerms: { command: 'approveShareTerms', rules: commandRules.approveShareTerms, existingObligationRequired: existingObligationCommands.has('approveShareTerms') },
  shareSubscription: { command: 'allotShares', rules: commandRules.allotShares, existingObligationRequired: existingObligationCommands.has('allotShares') },
  shareAllotment: { command: 'allotShares', rules: commandRules.allotShares, existingObligationRequired: existingObligationCommands.has('allotShares') },
  transferShares: { command: 'transferShares', rules: commandRules.transferShares, existingObligationRequired: existingObligationCommands.has('transferShares') },
  exitMembership: { command: 'exitMembership', rules: commandRules.exitMembership, existingObligationRequired: existingObligationCommands.has('exitMembership') },
  declareDividend: { command: 'payDividend', rules: commandRules.payDividend, existingObligationRequired: existingObligationCommands.has('payDividend') },
  approveDepositLimits: { command: 'approveDepositLimits', rules: commandRules.approveDepositLimits, existingObligationRequired: existingObligationCommands.has('approveDepositLimits') },
  publishDepositProduct: { command: 'publishDepositProduct', rules: commandRules.publishDepositProduct, existingObligationRequired: existingObligationCommands.has('publishDepositProduct') },
  openDeposit: { command: 'openDeposit', rules: commandRules.openDeposit, existingObligationRequired: existingObligationCommands.has('openDeposit') },
  fundFixedDeposit: { command: 'openDeposit', rules: commandRules.openDeposit, existingObligationRequired: existingObligationCommands.has('openDeposit') },
  depositAccrual: { command:'payInterest', rules:commandRules.payInterest, existingObligationRequired:existingObligationCommands.has('payInterest') },
  postRdReceipt: { command: 'acceptDeposit', rules: commandRules.acceptDeposit, existingObligationRequired: existingObligationCommands.has('acceptDeposit') },
  accrualCorrection: { command: 'correctFinancialEvent', rules: commandRules.correctFinancialEvent, existingObligationRequired: existingObligationCommands.has('correctFinancialEvent') },
  approveSettlement: { command: 'closeDeposit', rules: commandRules.closeDeposit, existingObligationRequired: existingObligationCommands.has('closeDeposit') },
  settlementLiability: { command: 'closeDeposit', rules: commandRules.closeDeposit, existingObligationRequired: existingObligationCommands.has('closeDeposit') },
  maturityPayout: { command: 'closeDeposit', rules: commandRules.closeDeposit, existingObligationRequired: existingObligationCommands.has('closeDeposit') },
  unclaimedClaim: { command: 'closeDeposit', rules: commandRules.closeDeposit, existingObligationRequired: existingObligationCommands.has('closeDeposit') },
  sanctionLoan: { command: 'sanctionSecuredLoan', rules: commandRules.sanctionSecuredLoan, existingObligationRequired: existingObligationCommands.has('sanctionSecuredLoan') },
  fundLoanApproval: { command: 'fundSecuredLoan', rules: commandRules.fundSecuredLoan, existingObligationRequired: existingObligationCommands.has('fundSecuredLoan') },
  fundLoanLedger: { command: 'fundSecuredLoan', rules: commandRules.fundSecuredLoan, existingObligationRequired: existingObligationCommands.has('fundSecuredLoan') },
  disburseLoanTranche: { command: 'fundSecuredLoan', rules: commandRules.fundSecuredLoan, existingObligationRequired: true },
  settleLoan: { command: 'recoverLoan', rules: commandRules.recoverLoan, existingObligationRequired: existingObligationCommands.has('recoverLoan') },
  loanV2BankPayment: { command: 'repayLoan', rules: commandRules.repayLoan, existingObligationRequired: true },
  loanV2BankReturn: { command: 'correctFinancialEvent', rules: commandRules.correctFinancialEvent, existingObligationRequired: true },
  loanV2InterestAccrual: { command: 'repayLoan', rules: commandRules.repayLoan, existingObligationRequired: true },
  loanV2PenaltyAssess: { command: 'recoverLoan', rules: commandRules.recoverLoan, existingObligationRequired: true },
  loanV2PenaltyWaive: { command: 'correctFinancialEvent', rules: commandRules.correctFinancialEvent, existingObligationRequired: true },
  collectionLoanRepayment: { command: 'repayLoan', rules: commandRules.repayLoan, existingObligationRequired: existingObligationCommands.has('repayLoan') },
  reverseEvent: { command: 'correctFinancialEvent', rules: commandRules.correctFinancialEvent, existingObligationRequired: existingObligationCommands.has('correctFinancialEvent') },
  chequeClear: { command: 'repayLoan', rules: commandRules.repayLoan, existingObligationRequired: existingObligationCommands.has('repayLoan') },
  dayClose: { command: 'transferBranchCash', rules: commandRules.transferBranchCash, existingObligationRequired: existingObligationCommands.has('transferBranchCash') },
  dayReopen: { command: 'transferBranchCash', rules: commandRules.transferBranchCash, existingObligationRequired: existingObligationCommands.has('transferBranchCash') },
  approvePayoutBatch: { command: 'payInterest', rules: commandRules.payInterest, existingObligationRequired: existingObligationCommands.has('payInterest') },
  confirmPayoutAttempt: { command: 'payInterest', rules: commandRules.payInterest, existingObligationRequired: existingObligationCommands.has('payInterest') },
  recordPayoutOutcome: { command: 'payInterest', rules: commandRules.payInterest, existingObligationRequired: existingObligationCommands.has('payInterest') },
  bankSplitSettle: { command: 'payInterest', rules: commandRules.payInterest, existingObligationRequired: existingObligationCommands.has('payInterest') },
};

export const CUSTOMER_POLICY_TARGET_RULES = KIND_COMMAND_META;

export async function resolveIntentForTarget(
  actor: NidhiPolicyActor,
  target: CustomerDecisionTarget,
  reviewRequestId?: string,
): Promise<{
  command: NidhiCommand; subjectRef: string; decisionRef: string;
  correctionPlan?: { quoteHash: string; phases: string[]; input: NidhiAccrualCorrectionInput };
}> {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const matrix = bankSession()?.matrix ?? buildSandboxLedgerMatrixSummary().matrix;

  switch (target.kind) {
    case 'admitMember': {
      return prisma.$transaction(async (tx) => {
        const { member, terms } = await readNidhiMembershipAdmission(tx, actor, target.memberId);
        return {
          command: 'admitMember',
          subjectRef: member.id,
          decisionRef: memberAdmissionIntent(actor, member, terms),
        };
      });
    }
    case 'verifyNominees': {
      return prisma.$transaction(async (tx) => {
        await requireNidhiMember(tx, actor, target.memberProfileId);
        const rows = await tx.nidhiMemberNominee.findMany({
          where: { ...scope, memberProfileId: target.memberProfileId, revision: target.revision },
          orderBy: { nomineeNumber: 'asc' },
        });
        if (!rows.length) throw new Error('NIDHI_NOMINEE_REVISION_REQUIRED');
        return {
          command: 'verifyNominees',
          subjectRef: target.memberProfileId,
          decisionRef: nomineeRevisionIntent(actor, target.memberProfileId, rows),
        };
      });
    }
    case 'approveShareTerms': {
      const terms = await prisma.nidhiShareTerms.findFirstOrThrow({
        where: { id: target.termsId, ...scope },
      });
      return {
        command: 'approveShareTerms',
        subjectRef: terms.id,
        decisionRef: shareTermsIntent(actor, terms),
      };
    }
    case 'shareSubscription': {
      const application = await prisma.nidhiShareApplication.findFirstOrThrow({
        where: { id: target.applicationId, ...scope },
      });
      const draft = shareSubscriptionDraft(application, target.businessDate);
      return {
        command: planNidhiPosting(draft.kind, draft.components).command,
        subjectRef: draft.subjectRef,
        decisionRef: nidhiPostingIntentRef(actor, matrix, draft),
      };
    }
    case 'shareAllotment': {
      const application = await prisma.nidhiShareApplication.findFirstOrThrow({
        where: { id: target.applicationId, ...scope },
      });
      const resolutionHash = target.resolutionHash ?? createHash('sha256')
        .update(JSON.stringify({ applicationId: target.applicationId, businessDate: target.businessDate }))
        .digest('hex');
      const draft = shareAllotmentDraft(application, target.businessDate, resolutionHash);
      return {
        command: planNidhiPosting(draft.kind, draft.components).command,
        subjectRef: draft.subjectRef,
        decisionRef: nidhiPostingIntentRef(actor, matrix, draft),
      };
    }
    case 'transferShares': {
      await prisma.$transaction(async (tx) => {
        await requireNidhiMember(tx, actor, target.fromMemberId);
        await requireNidhiMember(tx, actor, target.toMemberId);
      });
      return {
        command: 'transferShares',
        subjectRef: target.fromMemberId,
        decisionRef: shareTransferIntentRef(actor, target),
      };
    }
    case 'exitMembership': {
      await prisma.$transaction((tx) => requireNidhiMember(tx, actor, target.memberProfileId));
      return {
        command: 'exitMembership',
        subjectRef: target.memberProfileId,
        decisionRef: memberExitIntentRef(actor, target),
      };
    }
    case 'declareDividend': {
      const termsInput = {
        fyCode: target.fyCode,
        resolutionRef: target.resolutionRef,
        recordDate: target.recordDate,
        businessDate: target.businessDate,
        distributableProfit: target.distributableProfit,
        dividendRatePct: target.dividendRatePct,
        statutoryCapPct: target.statutoryCapPct,
        faceValue: target.faceValue,
        evidenceHash: target.evidenceHash,
      };
      const entitlements = await prisma.$transaction((tx) =>
        computeNidhiDividendEntitlements(tx, actor, termsInput),
      );
      if (target.phase === 'terms') {
        return {
          command: 'payDividend',
          subjectRef: target.resolutionRef,
          decisionRef: dividendTermsIntentRef(actor, termsInput, entitlements),
        };
      }
      const draft = {
        kind: 'dividend_declared' as const,
        subjectRef: target.resolutionRef,
        sourceRef: `div-decl-${target.fyCode.toLowerCase()}-${target.resolutionRef}`.slice(0, 128),
        sequence: 1,
        businessDate: target.businessDate,
        components: { gross: entitlements.totalGross },
      };
      return {
        command: 'payDividend',
        subjectRef: target.resolutionRef,
        decisionRef: nidhiPostingIntentRef(actor, matrix, draft),
      };
    }
    case 'approveDepositLimits': {
      const limits = await prisma.nidhiDepositLimits.findFirstOrThrow({
        where: { id: target.limitsId, ...scope },
      });
      return {
        command: 'approveDepositLimits',
        subjectRef: limits.id,
        decisionRef: depositLimitsIntent(actor, limits),
      };
    }
    case 'publishDepositProduct': {
      const version = await prisma.nidhiDepositProductVersion.findFirstOrThrow({
        where: { id: target.versionId, ...scope },
        include: { product: true },
      });
      return {
        command: 'publishDepositProduct',
        subjectRef: version.id,
        decisionRef: depositProductIntent(actor, version, version.product.code, version.product.kind),
      };
    }
    case 'openDeposit': {
      const account = await prisma.$transaction(async (tx) => {
        const scoped = await scopedDepositAccount(tx, actor, target.accountId);
        if (scoped.status !== 'approval_pending') throw new Error('NIDHI_DEPOSIT_APPROVAL_STATE');
        await recheckNidhiDepositApplication(tx, actor, scoped);
        return scoped;
      });
      return {
        command: 'openDeposit',
        subjectRef: account.id,
        decisionRef: depositAccountAdmissionIntent(actor, account),
      };
    }
    case 'fundFixedDeposit': {
      const account = await prisma.$transaction(async (tx) => {
        const scoped = await scopedDepositAccount(tx, actor, target.accountId);
        if (scoped.kind !== 'FD' || scoped.status !== 'funding_pending') throw new Error('NIDHI_FD_FUNDING_STATE');
        await recheckNidhiDepositApplication(tx, actor, scoped);
        return scoped;
      });
      const draft = fixedDepositFundingDraft(account);
      return {
        command: planNidhiPosting(draft.kind, draft.components).command,
        subjectRef: draft.subjectRef,
        decisionRef: nidhiPostingIntentRef(actor, matrix, draft),
      };
    }
    case 'depositAccrual': {
      const live=bankSession();
      if (!live || target.through!==live.date) throw Error('NIDHI_EXECUTION_DATE_INVALID');
      const draft=await quoteNidhiDepositAccrual(actor,target.accountId,target.through);
      if (!draft) throw Error('NIDHI_DEPOSIT_NO_ACCRUAL');
      return {command:'payInterest',subjectRef:draft.subjectRef,decisionRef:nidhiPostingIntentRef(actor,matrix,draft)};
    }
    case 'postRdReceipt': {
      const plan = await prisma.$transaction((tx) =>
        planRecurringReceipt(tx, actor, {
          accountId: target.accountId,
          requestKey: target.requestKey,
          valueDate: target.valueDate,
          amount: target.amount,
          mode: 'BRANCH_CASH',
        }),
      );
      return {
        command: planNidhiPosting(plan.draft.kind, plan.draft.components).command,
        subjectRef: plan.draft.subjectRef,
        decisionRef: nidhiPostingIntentRef(actor, matrix, plan.draft),
      };
    }
    case 'accrualCorrection': {
      const input: NidhiAccrualCorrectionInput = {
        accountId: target.accountId,
        requestKey: target.requestKey,
        correctionType: target.correctionType,
        businessDate: target.businessDate,
        valueDate: target.valueDate,
        reason: target.reason,
        amount: target.amount,
        mode: target.correctionType === 'BACKDATED_CONTRIBUTION' ? 'BRANCH_CASH' : undefined,
        targetContributionId: target.targetContributionId,
      };
      const quote = await quoteNidhiAccrualCorrection(actor, input);
      const correctionPlan = {
        quoteHash: quote.quoteHash, input,
        phases: [
          'correction',
          ...(quote.receiptDraft ? ['receipt'] : []),
          ...(quote.reversalDraft ? ['reversal'] : []),
          ...(quote.adjustmentDraft ? ['adjustment'] : []),
        ],
      };
      if (target.phase === 'correction') {
        return {
          command: 'correctFinancialEvent',
          subjectRef: quote.accountId,
          decisionRef: nidhiAccrualCorrectionIntentRef(actor, quote),
          correctionPlan,
        };
      }
      if (target.phase === 'receipt') {
        if (!quote.receiptDraft) throw new Error('NIDHI_ACCRUAL_CORRECTION_INPUT_INVALID');
        return {
          command: planNidhiPosting(quote.receiptDraft.kind, quote.receiptDraft.components).command,
          subjectRef: quote.receiptDraft.subjectRef,
          decisionRef: nidhiPostingIntentRef(actor, matrix, quote.receiptDraft),
          correctionPlan,
        };
      }
      if (target.phase === 'reversal') {
        if (!quote.reversalDraft) throw new Error('NIDHI_ACCRUAL_CORRECTION_INPUT_INVALID');
        return {
          command: 'correctFinancialEvent',
          subjectRef: quote.accountId,
          decisionRef: nidhiReversalIntentRef(actor, quote.reversalDraft),
          correctionPlan,
        };
      }
      if (!quote.adjustmentDraft) throw new Error('NIDHI_ACCRUAL_CORRECTION_NO_DELTA');
      return {
        command: planNidhiPosting(quote.adjustmentDraft.kind, quote.adjustmentDraft.components).command,
        subjectRef: quote.adjustmentDraft.subjectRef,
        decisionRef: nidhiPostingIntentRef(actor, matrix, quote.adjustmentDraft),
        correctionPlan,
      };
    }
    case 'approveSettlement': {
      const settlement = await prisma.nidhiDepositSettlement.findFirstOrThrow({
        where: { id: target.settlementId, ...scope },
        include: { account: { select: { productVersion: { select: { terms: true } } } } },
      });
      if (settlement.settlementType === 'RENEWAL') {
        if (!target.newProductCode || !target.tenureMonths || !target.newEvidenceHash) {
          throw new Error('NIDHI_SETTLEMENT_RENEWAL_INPUT_REQUIRED');
        }
        const bDate = target.businessDate ?? settlement.businessDate.toISOString().slice(0, 10);
        const quoted = await prisma.$transaction((tx) =>
          quoteNidhiDepositInTx(tx, actor, target.newProductCode!, {
            openedOn: bDate,
            tenureMonths: target.tenureMonths!,
            amount: settlement.netPayable.toFixed(2),
          }),
        );
        return {
          command: 'renewDeposit',
          subjectRef: settlement.accountId,
          decisionRef: nidhiRenewalApprovalIntentRef(
            actor,
            settlement,
            {
              businessDate: bDate,
              newProductCode: target.newProductCode,
              tenureMonths: target.tenureMonths,
              newEvidenceHash: target.newEvidenceHash,
            },
            quoted.versionId,
          ),
        };
      }
      const terms = settlement.account.productVersion.terms as { calculation?: string } | null;
      if (reviewRequestId && (terms?.calculation === 'DEPOSIT_V2' || (localProductScope(actor) && settlement.settlementType === 'PREMATURE_CLOSURE')) &&
          ['MATURITY', 'PREMATURE_CLOSURE'].includes(settlement.settlementType)) {
        await quoteV2DepositSettlementPosting(actor, settlement.id, settlement.businessDate.toISOString().slice(0, 10), reviewRequestId);
      }
      return {
        command: 'closeDeposit',
        subjectRef: settlement.accountId,
        decisionRef: nidhiSettlementApprovalIntentRef(actor, settlement),
      };
    }
    case 'settlementLiability': {
      const settlement = await prisma.nidhiDepositSettlement.findFirstOrThrow({
        where: { id: target.settlementId, ...scope },
        include: { account: { select: { kind: true, productVersion: { select: { terms: true } } } } },
      });
      if (target.postingKind === 'unclaimed') {
        const draft = {
          kind: 'maturity_unclaimed' as const,
          subjectRef: settlement.accountId,
          sourceRef: `settle-unclaimed-${settlement.id}`.slice(0, 128),
          sequence: 1,
          businessDate: target.businessDate,
          components: { amount: settlement.netPayable.toFixed(2) },
        };
        return {
          command: 'closeDeposit',
          subjectRef: settlement.accountId,
          decisionRef: nidhiPostingIntentRef(actor, matrix, draft),
        };
      }
      if (target.postingKind === 'renewal_transfer') {
        const draft = {
          kind: 'deposit_renewal_transfer' as const,
          subjectRef: settlement.accountId,
          sourceRef: `renew-xfer-${settlement.id}`.slice(0, 128),
          sequence: 1,
          businessDate: target.businessDate,
          components: { principal: settlement.netPayable.toFixed(2) },
        };
        return {
          command: 'renewDeposit',
          subjectRef: settlement.accountId,
          decisionRef: nidhiPostingIntentRef(actor, matrix, draft),
        };
      }
      const terms = settlement.account.productVersion.terms as { calculation?: string } | null;
      if ((terms?.calculation === 'DEPOSIT_V2' || (localProductScope(actor) && settlement.settlementType === 'PREMATURE_CLOSURE')) && ['PREMATURE_CLOSURE', 'DECEASED_CLAIM', 'MATURITY'].includes(settlement.settlementType)) {
        const draft = await quoteV2DepositSettlementPosting(actor, settlement.id, target.businessDate);
        if (draft) return { command: 'closeDeposit', subjectRef: settlement.accountId, decisionRef: nidhiPostingIntentRef(actor, matrix, draft) };
      }
      const maturedKind = settlement.account.kind === 'FD' ? ('fd_matured' as const) : ('rd_matured' as const);
      const unpaidInterest = settlement.grossEarnedInterest.minus(settlement.interestAlreadyPaid);
      const netPrincipal = settlement.settlementType === 'RENEWAL'
        ? settlement.fundedPrincipal
        : settlement.fundedPrincipal.minus(settlement.excessInterestRecovery);
      const components: Record<string, string> = { principal: netPrincipal.toFixed(2) };
      if (unpaidInterest.gt(0)) components.interest = unpaidInterest.toFixed(2);
      const sourceRef = settlement.settlementType === 'RENEWAL'
        ? `renew-liab-${settlement.id}`.slice(0, 128)
        : `settle-liab-${settlement.id}`.slice(0, 128);
      const draft = {
        kind: maturedKind,
        subjectRef: settlement.accountId,
        sourceRef,
        sequence: 1,
        businessDate: target.businessDate,
        components,
      };
      return {
        command: 'closeDeposit',
        subjectRef: settlement.accountId,
        decisionRef: nidhiPostingIntentRef(actor, matrix, draft),
      };
    }
    case 'maturityPayout': {
      const settlement = await prisma.nidhiDepositSettlement.findFirstOrThrow({
        where: { id: target.settlementId, ...scope },
      });
      const unclaimed = Boolean(target.unclaimed);
      if (await findV2DeathClaimForSettlement(prisma, actor, settlement)) {
        if (unclaimed) throw new Error('NIDHI_SETTLEMENT_STATE');
        const { draft } = await prisma.$transaction(tx =>
          buildV2DeathClaimPayoutDraft(tx, actor, settlement, target.businessDate, target.settlementLineId));
        return { command: 'closeDeposit', subjectRef: settlement.accountId, decisionRef: nidhiPostingIntentRef(actor, matrix, draft) };
      }
      if (unclaimed && !target.claimantEvidenceHash) {
        throw new Error('NIDHI_CLAIMANT_EVIDENCE_REQUIRED');
      }
      const kind = unclaimed ? ('unclaimed_maturity_paid' as const) : ('maturity_paid' as const);
      const sourceRef = unclaimed
        ? nidhiUnclaimedClaimSourceRef(settlement.id, nidhiEvidenceHash.parse(target.claimantEvidenceHash))
        : settlementPayoutReference(settlement.id);
      const draft = {
        kind,
        subjectRef: settlement.accountId,
        sourceRef: sourceRef.slice(0, 128),
        sequence: 1,
        businessDate: target.businessDate,
        components: { amount: settlement.netPayable.toFixed(2) },
      };
      return {
        command: 'closeDeposit',
        subjectRef: settlement.accountId,
        decisionRef: nidhiPostingIntentRef(actor, matrix, draft),
      };
    }
    case 'unclaimedClaim': {
      const settlement = await prisma.nidhiDepositSettlement.findFirstOrThrow({
        where: { id: target.settlementId, ...scope },
        include: { account: { include: { memberProfile: { select: { customerId: true } } } } },
      });
      if (settlement.status !== 'UNCLAIMED') throw new Error('NIDHI_SETTLEMENT_STATE');
      await prisma.$transaction((tx) => requireNidhiMember(tx, actor, settlement.account.memberProfileId));
      const bankLine = await prisma.bankStatementLine.findFirst({
        where: {
          id: target.settlementLineId, postingDate: sandboxLedgerBusinessDay(target.businessDate),
          reference: nidhiUnclaimedClaimSourceRef(settlement.id, target.claimantEvidenceHash),
          debit: settlement.netPayable, credit: 0, matchedJournalLineId: null, status: 'unmatched',
          statement: { bankAccount: { ...scope, isActive: true } },
        },
        select: { id: true },
      });
      if (!bankLine) throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
      return {
        command: 'closeDeposit',
        subjectRef: settlement.accountId,
        decisionRef: nidhiUnclaimedClaimIntentRef(
          actor,
          settlement.accountId,
          settlement.account.memberProfile.customerId,
          settlement.netPayable.toFixed(2),
          target,
        ),
      };
    }
    case 'sanctionLoan': {
      const startDate = new Date(`${target.startDate}T00:00:00.000Z`);
      const quote = await quoteNidhiSecuredLoanFromServer(actor, { ...target, startDate, schemeVersionId: target.v2.schemeVersionId });
      if (quote.lendingTermsId !== target.lendingTermsId || quote.policyVersionId !== target.policyVersionId ||
          target.v2.expectedQuoteHash !== quote.quoteHash) {
        throw new Error('NIDHI_LENDING_TERMS_MISMATCH');
      }
      return {
        command: 'sanctionSecuredLoan',
        subjectRef: target.loanCode,
        decisionRef: buildNidhiLoanSanctionIntent(actor, {
          ...target,
          startDate,
        }),
      };
    }
    case 'loanV2BankPayment': {
      const quote = await quoteV2LoanPayment(actor, matrix, target.quote, target.settlementLineId, reviewRequestId);
      if (!quote.decisionRef || quote.quoteHash !== target.expectedQuoteHash) throw new Error('NIDHI_LOAN_V2_PAYMENT_STALE');
      return { command: 'repayLoan', subjectRef: target.quote.loanId, decisionRef: quote.decisionRef };
    }
    case 'disburseLoanTranche': {
      const quote = await quoteV2LoanTranche(actor, matrix, { ...target.quote, settlementLineId: target.settlementLineId });
      if (!quote.decisionRef || quote.quoteHash !== target.expectedQuoteHash) throw new Error('NIDHI_LOAN_TRANCHE_STALE');
      return { command: 'fundSecuredLoan', subjectRef: target.quote.loanId, decisionRef: quote.decisionRef };
    }
    case 'loanV2BankReturn': {
      const { kind: _kind, ...input } = target;
      void _kind;
      const quote = await quoteV2LoanReturn(actor, input);
      return { command: 'correctFinancialEvent', subjectRef: input.loanId, decisionRef: quote.decisionRef };
    }
    case 'loanV2InterestAccrual': {
      const approvedMatrix = await prisma.$transaction((tx) => resolveV2LoanReceiptMatrix(tx, actor, matrix));
      const kind = target.direction === 'REVERSE' ? ('loan_v2_interest_accrual_reversal' as const) : ('loan_v2_interest_accrued' as const);
      const command = target.direction === 'REVERSE' ? ('correctFinancialEvent' as const) : ('repayLoan' as const);
      return {
        command,
        subjectRef: target.loanId,
        decisionRef: nidhiPostingIntentRef(actor, approvedMatrix, {
          kind,
          subjectRef: target.loanId,
          sourceRef: target.sourceRef,
          sequence: target.sequence,
          businessDate: target.businessDate,
          components: { interest: target.amount },
        }),
      };
    }
    case 'loanV2PenaltyAssess': {
      const kind = target.chargeKind === 'FEE' ? ('loan_v2_fee_assessed' as const) : ('loan_v2_penalty_assessed' as const);
      const components: Record<string, string> =
        target.chargeKind === 'FEE' ? { fee: target.amount } : { penalty: target.amount };
      return {
        command: 'recoverLoan',
        subjectRef: target.loanId,
        decisionRef: nidhiPostingIntentRef(actor, matrix, {
          kind,
          subjectRef: target.loanId,
          sourceRef: target.sourceRef,
          sequence: target.sequence,
          businessDate: target.businessDate,
          components,
        }),
      };
    }
    case 'loanV2PenaltyWaive': {
      const kind = target.chargeKind === 'FEE' ? ('loan_v2_fee_waived' as const) : ('loan_v2_penalty_waived' as const);
      const components: Record<string, string> =
        target.chargeKind === 'FEE' ? { fee: target.amount } : { penalty: target.amount };
      return {
        command: 'correctFinancialEvent',
        subjectRef: target.loanId,
        decisionRef: nidhiPostingIntentRef(actor, matrix, {
          kind,
          subjectRef: target.loanId,
          sourceRef: target.sourceRef,
          sequence: target.sequence,
          businessDate: target.businessDate,
          components,
        }),
      };
    }
    case 'fundLoanApproval': {
      const [loan, secured] = await Promise.all([
        prisma.loan.findFirstOrThrow({ where: { id: target.loanId, ...scope, deletedAt: null } }),
        prisma.nidhiSecuredLoan.findFirstOrThrow({ where: { loanId: target.loanId, ...scope } }),
      ]);
      return {
        command: 'fundSecuredLoan',
        subjectRef: loan.id,
        decisionRef: buildNidhiLoanFundingApprovalIntent(actor, {
          loanId: loan.id,
          loanCode: loan.loanCode,
          principal: loan.principal.toFixed(2),
          collateralClass: secured.collateralClass,
          collateralId: secured.collateralId,
          sanctionDecisionId: secured.sanctionDecisionId,
          settlementLineId: target.settlementLineId,
          businessDate: target.businessDate,
          ...(secured.schemeVersionId ? { contractHash: secured.quoteHash } : {}),
        }),
      };
    }
    case 'fundLoanLedger': {
      const loan = await prisma.loan.findFirstOrThrow({
        where: { id: target.loanId, ...scope, deletedAt: null },
      });
      const built = buildNidhiLoanFundingDraft(actor, matrix, {
        sourceRef: target.sourceRef,
        sequence: target.sequence,
        businessDate: target.businessDate,
        loanId: loan.id,
        principal: loan.principal.toFixed(2),
      });
      return {
        command: 'fundSecuredLoan',
        subjectRef: loan.id,
        decisionRef: built.intentReference,
      };
    }
    case 'settleLoan': {
      const [loan, secured] = await Promise.all([
        prisma.loan.findFirstOrThrow({ where: { id: target.loanId, ...scope, deletedAt: null } }),
        prisma.nidhiSecuredLoan.findFirstOrThrow({ where: { loanId: target.loanId, ...scope } }),
      ]);
      if (!secured.fundingEventId) throw new Error('NIDHI_COLLATERAL_RELEASE_STATE_INVALID');
      return {
        command: 'recoverLoan',
        subjectRef: loan.id,
        decisionRef: buildNidhiLoanClosureIntent(actor, {
          loanId: loan.id,
          loanCode: loan.loanCode,
          collateralClass: secured.collateralClass,
          collateralId: secured.collateralId,
          fundingEventId: secured.fundingEventId,
          releasedById: target.releasedById,
        }),
      };
    }
    case 'collectionLoanRepayment': {
      const derived = await prisma.$transaction(async (tx) => {
        const allocation = await deriveLoanRepaymentAllocationInTx(tx, scope, target.loanId, target.amount);
        if ((target.principalAmt !== undefined && target.principalAmt !== allocation.principalAmt) ||
            (target.interestAmt !== undefined && target.interestAmt !== allocation.interestAmt)) {
          throw new Error('NIDHI_CUSTOMER_ALLOCATION_CHANGED');
        }
        return allocation;
      });
      const built = buildNidhiLoanRepaymentLedgerDraft(actor, matrix, {
        sourceRef: target.requestKey,
        sequence: target.sequence,
        businessDate: target.collectionDate,
        loanId: target.loanId,
        principal: derived.principalAmt,
        interest: derived.interestAmt,
      });
      return {
        command: 'repayLoan',
        subjectRef: target.loanId,
        decisionRef: built.intentReference,
      };
    }
    case 'reverseEvent': {
      const original = await prisma.nidhiFinancialEvent.findFirstOrThrow({
        where: { id: target.originalEventId, ...scope },
        select: { id: true, subjectRef: true, _count: { select: { splitPayoutAttempts: true } } },
      });
      if (target.sourceRef === nidhiBankSplitReturnSourceRef(original.id) &&
          (original._count.splitPayoutAttempts < 2 || !target.settlementLineId || target.sequence !== 1)) {
        throw new Error('NIDHI_BANK_SPLIT_RETURN_REQUIRED');
      }
      return {
        command: 'correctFinancialEvent',
        subjectRef: original.subjectRef,
        decisionRef: nidhiReversalIntentRef(actor, {
          sourceRef: target.sourceRef,
          sequence: target.sequence,
          businessDate: target.businessDate,
          originalId: original.id,
          settlementLineId: target.settlementLineId,
        }),
      };
    }
    case 'chequeClear': {
      const cheque = await prisma.nidhiChequeInstrument.findFirstOrThrow({
        where: { id: target.chequeId, ...scope },
      });
      const built = buildNidhiLoanRepaymentLedgerDraft(actor, matrix, {
        sourceRef: target.sourceRef,
        sequence: target.sequence,
        businessDate: target.businessDate,
        loanId: cheque.targetId,
        principal: cheque.principalAmt.toFixed(2),
        interest: cheque.interestAmt.toFixed(2),
      });
      return {
        command: 'repayLoan',
        subjectRef: cheque.targetId,
        decisionRef: built.intentReference,
      };
    }
    case 'dayClose': {
      const day = sandboxLedgerBusinessDay(target.businessDate);
      const session = await prisma.nidhiTellerSession.findUniqueOrThrow({
        where: {
          tenantId_appType_branchId_businessDate: { ...scope, businessDate: day },
        },
        select: { id: true, openingBalance: true },
      });
      const movements = await prisma.nidhiTellerMovement.findMany({
        where: { ...scope, tellerSessionId: session.id },
        select: { direction: true, amount: true },
      });
      let collected = new Prisma.Decimal(0);
      let disbursed = new Prisma.Decimal(0);
      let receiptCount = 0;
      for (const m of movements) {
        if (m.direction === 'IN') {
          collected = collected.plus(m.amount);
          receiptCount += 1;
        } else {
          disbursed = disbursed.plus(m.amount);
        }
      }
      const expected = new Prisma.Decimal(session.openingBalance).plus(collected).minus(disbursed);
      const counted = countCashDenominations(target.counts);
      return {
        command: 'transferBranchCash',
        subjectRef: session.id,
        decisionRef: buildNidhiDayCloseApprovalIntent(actor, {
          sessionId: session.id,
          businessDate: target.businessDate,
          openingCash: session.openingBalance.toFixed(2),
          collectedCash: collected.toFixed(2),
          disbursedCash: disbursed.toFixed(2),
          expectedClosing: expected.toFixed(2),
          countedClosing: counted.totalAmount,
          receiptCount,
          counts: target.counts,
        }),
      };
    }
    case 'dayReopen': {
      const day = sandboxLedgerBusinessDay(target.businessDate);
      const session = await prisma.nidhiTellerSession.findUniqueOrThrow({
        where: {
          tenantId_appType_branchId_businessDate: { ...scope, businessDate: day },
        },
        select: { id: true },
      });
      return {
        command: 'transferBranchCash',
        subjectRef: session.id,
        decisionRef: buildNidhiDayReopenApprovalIntent(actor, {
          sessionId: session.id,
          businessDate: target.businessDate,
          reason: target.reason,
        }),
      };
    }
    case 'approvePayoutBatch': {
      const batch = await prisma.nidhiPayoutBatch.findFirstOrThrow({
        where: { id: target.batchId, ...scope },
      });
      return {
        command: batch.payoutType === 'DIVIDEND' ? 'payDividend' : 'payInterest',
        subjectRef: batch.id,
        decisionRef: nidhiPayoutBatchIntentRef(actor, batch),
      };
    }
    case 'confirmPayoutAttempt': {
      const attempt = await prisma.nidhiPayoutAttempt.findFirstOrThrow({
        where: { id: target.attemptId, ...scope },
        include: { obligation: true, batch: true },
      });
      const dividend = attempt.obligation.sourceType === 'DIVIDEND';
      const components: Record<string, string> = { net: attempt.netAmount.toFixed(2) };
      if (attempt.taxAmount.gt(0)) components.withholding = attempt.taxAmount.toFixed(2);
      const subjectRef = dividend
        ? readDividendPayoutSnapshot(attempt.obligation.beneficiarySnapshot).declarationId
        : attempt.obligation.accountId ?? attempt.obligation.sourceId;
      const draft = {
        kind: dividend ? ('dividend_paid' as const) : ('interest_paid' as const),
        subjectRef,
        sourceRef: `payout-att-${attempt.id}`.slice(0, 128),
        sequence: attempt.attemptNo,
        businessDate: target.businessDate,
        components,
      };
      return {
        command: dividend ? 'payDividend' : 'payInterest',
        subjectRef,
        decisionRef: nidhiPostingIntentRef(actor, matrix, draft),
      };
    }
    case 'recordPayoutOutcome': {
      const attempt = await prisma.nidhiPayoutAttempt.findFirstOrThrow({
        where: { id: target.attemptId, ...scope },
        include: { batch: true },
      });
      if (attempt.status !== 'EXPORTED' && !(attempt.status === 'UNKNOWN' && target.result === 'FAILED')) {
        throw new Error('NIDHI_PAYOUT_OUTCOME_STATE');
      }
      return {
        command: attempt.batch.payoutType === 'DIVIDEND' ? 'payDividend' : 'payInterest',
        subjectRef: attempt.id,
        decisionRef: nidhiPayoutOutcomeIntentRef(
          actor,
          {
            attemptId: attempt.id,
            result: target.result,
            observedOn: target.observedOn,
            evidenceHash: target.evidenceHash,
          },
          attempt.batch.payoutType,
        ),
      };
    }
    case 'bankSplitSettle': {
      const quoted = await quoteNidhiBankSplit(actor, {
        bankLineId: target.bankLineId,
        attemptIds: target.attemptIds,
      });
      if (target.phase === 'approval') {
        return {
          command: 'payInterest',
          subjectRef: quoted.draft.subjectRef,
          decisionRef: quoted.intentRef,
        };
      }
      return {
        command: 'payInterest',
        subjectRef: quoted.draft.subjectRef,
        decisionRef: nidhiPostingIntentRef(actor, matrix, quoted.draft),
      };
    }
  }
}

const evidenceProposal = z.object({
  evidenceRef: nidhiReference,
  evidenceHash: nidhiEvidenceHash.refine((hash) => new Set(hash).size > 1),
  reason: z.string().trim().min(8).max(500),
  ruleOutcomes: ruleOutcomesMapSchema,
  target: targetSchema,
}).strict();

const storedEvidence = evidenceProposal.extend({
  purpose: z.literal('customer_evidence_proposal'),
  intentRef: nidhiReference,
  policyVersionId: nidhiReference,
  validUntil: z.iso.datetime(),
}).strict();

function evidenceDecisionRef(purpose: 'evidence' | 'review', parts: string[]) {
  return `${purpose}-${createHash('sha256').update(JSON.stringify(parts)).digest('hex')}`;
}

async function currentCustomerPolicy(at: Date, actor: NidhiPolicyActor) {
  const policy = await prisma.nidhiPolicyVersion.findFirst({
    where: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      approval: { is: { approvedAt: { lte: at } } },
      appliesFrom: { lte: at },
      appliesUntil: { gt: at },
    },
    select: { id: true, versionCode: true, appliesUntil: true },
  });
  if (!policy) throw new Error('NIDHI_POLICY_VERSION_REQUIRED');
  return policy;
}

async function readVerifiedObligation(
  actor: NidhiPolicyActor, target: CustomerDecisionTarget,
  command: NidhiCommand, subjectRef: string,
) {
  if (!existingObligationCommands.has(command)) return false;
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  if (target.kind==='depositAccrual') return !!await prisma.nidhiDepositAccount.findFirst({
    where:{...scope,id:subjectRef,status:'active'},select:{id:true},
  });
  if (command === 'closeDeposit' && 'settlementId' in target) {
    const settlement = await prisma.nidhiDepositSettlement.findFirst({
      where: { ...scope, id: target.settlementId, accountId: subjectRef,
        status: { notIn: ['PAID', 'CLOSED', 'REVIEW_REQUIRED'] }, fundedPrincipal: { gt: 0 } },
      select: { id: true },
    });
    return Boolean(settlement);
  }
  if (command === 'repayLoan' || command === 'recoverLoan') {
    const loan = await prisma.loan.findFirst({
      where: { ...scope, id: subjectRef, deletedAt: null },
      select: { status: true, outstandingPrincipal: true },
    });
    if (loan && ['active', 'overdue', 'npa'].includes(loan.status)) return true;
    if (target.kind !== 'settleLoan' || loan?.status !== 'closed' || !loan.outstandingPrincipal?.isZero()) return false;
    const secured = await prisma.nidhiSecuredLoan.findFirst({
      where: { ...scope, loanId: subjectRef, schemeVersionId: { not: null }, collateralReleaseStatus: 'ACTIVE', closureEventId: { not: null } },
      select: { closureEventId: true },
    });
    return Boolean(secured?.closureEventId && await prisma.nidhiFinancialEvent.findFirst({
      where: {
        ...scope,
        id: secured.closureEventId,
        subjectRef,
        reversal: { is: null },
        OR: [
          { kind: { in: [...ALL_V2_BANK_RECEIPT_KINDS] }, bankEvidenceId: { not: null } },
          { kind: { in: [...ALL_V2_CASH_RECEIPT_KINDS] } },
        ],
      },
      select: { id: true },
    }));
  }
  if (target.kind === 'reverseEvent' || target.kind === 'loanV2BankReturn') {
    return Boolean(await prisma.nidhiFinancialEvent.findFirst({
      where: { ...scope, id: target.kind === 'reverseEvent' ? target.originalEventId : target.receiptEventId,
        ...(target.kind === 'loanV2BankReturn' ? { subjectRef, kind: { in: [...ALL_V2_LOAN_RECEIPT_KINDS] } } : {}),
        reversesEventId: null, reversal: null },
      select: { id: true },
    }));
  }
  if (target.kind === 'loanV2InterestAccrual' || target.kind === 'loanV2PenaltyAssess' || target.kind === 'loanV2PenaltyWaive') {
    return Boolean(await prisma.nidhiSecuredLoan.findFirst({
      where: { ...scope, loanId: subjectRef, schemeVersionId: { not: null } },
      select: { id: true },
    }));
  }
  // These intent builders require persisted account revisions, payout attempts or bank matches.
  return target.kind === 'accrualCorrection' || target.kind === 'approvePayoutBatch' ||
    target.kind === 'confirmPayoutAttempt' || target.kind === 'recordPayoutOutcome' ||
    target.kind === 'bankSplitSettle';
}

export async function submitCustomerPolicyEvidence(actor: NidhiPolicyActor, rawInput: unknown) {
  const evidence = evidenceProposal.parse(rawInput);
  await prisma.$transaction((tx) => assertSandboxPolicyAuthority(tx, actor, 'make'));
  const intent = await resolveIntentForTarget(actor, evidence.target);
  const at = new Date();
  const policy = await currentCustomerPolicy(at, actor);
  const rules = commandRules[intent.command] as readonly string[];
  if (Object.keys(evidence.ruleOutcomes).some((rule) => !rules.includes(rule)) ||
      rules.some((rule) => !Object.hasOwn(evidence.ruleOutcomes, rule))) {
    throw new Error('NIDHI_POLICY_RULE_SET_MISMATCH');
  }
  const validUntil = new Date(Math.min(at.getTime() + 24 * 3_600_000, policy.appliesUntil.getTime())).toISOString();
  const proposal = await recordSandboxPolicyDecision(actor, {
    ...intent,
    decisionRef: evidenceDecisionRef('evidence', [actor.userId, intent.decisionRef, policy.id,
      evidence.evidenceRef, evidence.evidenceHash, evidence.reason, JSON.stringify(evidence.ruleOutcomes), validUntil]),
    facts: null,
    customerEvidence: {
      ...evidence, purpose: 'customer_evidence_proposal', intentRef: intent.decisionRef,
      policyVersionId: policy.id, validUntil,
    },
  });
  return { id: proposal.id, expiresAt: validUntil, policyVersion: policy.versionCode };
}

async function loadCustomerEvidence(actor: NidhiPolicyActor, evidenceId: string) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const row = await prisma.nidhiPolicyDecision.findFirst({
    where: { ...scope, id: evidenceId, decisionRef: { startsWith: 'evidence-' } },
  });
  const payload = z.object({ customerEvidence: storedEvidence }).safeParse(row?.evaluation);
  if (!row || !payload.success) throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  const evidence = payload.data.customerEvidence;
  const now = new Date();
  const policy = await currentCustomerPolicy(now, actor);
  const maker = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findFirst({
      where: { id: row.actorId, tenantId: scope.tenantId, appType: scope.appType, status: 'active', deletedAt: null },
      select: { role: true },
    });
    if (!user) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    const currentMaker = { ...scope, userId: row.actorId, role: user.role };
    await assertSandboxPolicyAuthority(tx, currentMaker, 'make');
    return currentMaker;
  });
  const intent = await resolveIntentForTarget(maker, evidence.target);
  if (evidence.policyVersionId !== policy.id || new Date(evidence.validUntil) <= now ||
      intent.decisionRef !== evidence.intentRef || intent.command !== row.command || intent.subjectRef !== row.subjectRef) {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_STALE');
  }
  return { row, evidence, scope, policy, intent };
}

export async function verifyCustomerPolicyEvidence(
  actor: NidhiPolicyActor, evidenceId: string, review: 'VERIFIED' | 'REJECTED', notes: string,
) {
  await prisma.$transaction((tx) => assertSandboxPolicyAuthority(tx, actor, 'check'));
  const { row, policy, intent } = await loadCustomerEvidence(actor, evidenceId);
  if (row.actorId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  const saved = await recordSandboxPolicyDecision(actor, {
    ...intent,
    decisionRef: evidenceDecisionRef('review', [row.id]),
    facts: null,
    customerEvidence: { purpose: 'customer_evidence_review', evidenceId: row.id, review, notes, policyVersionId: policy.id },
  });
  return { id: saved.id, review };
}

async function persistCustomerFinancialPolicyDecision(
  makerActor: NidhiPolicyActor,
  row: { id: string; actorId: string; command: string; subjectRef: string },
  evidence: z.infer<typeof storedEvidence>,
  scope: { tenantId: string; appType: string; branchId: string },
  policy: { id: string; versionCode: string },
  intent: Awaited<ReturnType<typeof resolveIntentForTarget>>,
  attestation: { id: string; actorId: string; evaluatedAt: Date },
) {
  const saved = await recordSandboxPolicyDecision(makerActor, {
    ...intent,
    facts: {
      ...scope, subjectId: intent.subjectRef, ref: attestation.id, command: intent.command,
      policyVersionId: policy.id, observedAt: attestation.evaluatedAt, validUntil: new Date(evidence.validUntil),
      existingObligation: await readVerifiedObligation(makerActor, evidence.target, intent.command, intent.subjectRef),
      rules: evidence.ruleOutcomes as NidhiPolicyFacts['rules'],
    },
    customerEvidence: {
      purpose: 'customer_financial_policy', proposalId: row.id, attestationId: attestation.id,
      receipt: evidence.target.kind === 'postRdReceipt' ? {
        requestKey: evidence.target.requestKey, valueDate: evidence.target.valueDate, amount: evidence.target.amount,
      } : undefined,
      payoutOutcome: evidence.target.kind === 'recordPayoutOutcome' ? {
        result: evidence.target.result, observedOn: evidence.target.observedOn, evidenceHash: evidence.target.evidenceHash,
      } : undefined,
      bankSplit: evidence.target.kind === 'bankSplitSettle' ? {
        phase: evidence.target.phase, bankLineId: evidence.target.bankLineId, attemptIds: evidence.target.attemptIds,
      } : undefined,
      correction: evidence.target.kind === 'accrualCorrection' && intent.correctionPlan ? {
        ...intent.correctionPlan, phase: evidence.target.phase,
      } : undefined,
      unclaimed: evidence.target.kind === 'unclaimedClaim' || (
        evidence.target.kind === 'maturityPayout' && evidence.target.unclaimed
      ) ? {
        phase: evidence.target.kind === 'unclaimedClaim' ? 'claimant' : 'posting',
        settlementId: evidence.target.settlementId, businessDate: evidence.target.businessDate,
        claimantEvidenceHash: evidence.target.claimantEvidenceHash,
        settlementLineId: evidence.target.kind === 'unclaimedClaim' ? evidence.target.settlementLineId : undefined,
      } : undefined,
      settlement: evidence.target.kind === 'approveSettlement' || evidence.target.kind === 'settlementLiability' ||
        evidence.target.kind === 'maturityPayout' ? evidence.target : undefined,
      splitReturn: evidence.target.kind === 'reverseEvent' && evidence.target.settlementLineId &&
        evidence.target.sourceRef === nidhiBankSplitReturnSourceRef(evidence.target.originalEventId) ? {
          eventId: evidence.target.originalEventId, businessDate: evidence.target.businessDate,
          settlementLineId: evidence.target.settlementLineId,
        } : undefined,
      teller: evidence.target.kind === 'dayClose' || evidence.target.kind === 'dayReopen' ? evidence.target : undefined,
    },
  });
  const evaluation = (saved.evaluation ?? {}) as { status?: string; reason?: string; rules?: string[] };
  return {
    id: saved.id, decisionRef: saved.decisionRef, command: saved.command, subjectRef: saved.subjectRef,
    evaluationStatus: evaluation.status ?? 'REVIEW_REQUIRED', reason: evaluation.reason ?? null,
    rules: evaluation.rules ?? [], factsRef: attestation.id, policyVersion: policy.versionCode,
    evaluatedAt: saved.evaluatedAt.toISOString(),
  };
}

async function verifyAttestedEvidence(
  scope: { tenantId: string; appType: string; branchId: string },
  row: { id: string; actorId: string; command: string; subjectRef: string },
  policyId: string,
  disallowActorId: string,
) {
  const attestation = await prisma.nidhiPolicyDecision.findFirst({
    where: { ...scope, decisionRef: evidenceDecisionRef('review', [row.id]), subjectRef: row.subjectRef, command: row.command },
  });
  const review = z.object({
    customerEvidence: z.object({ purpose: z.literal('customer_evidence_review'), evidenceId: z.literal(row.id),
      review: z.literal('VERIFIED'), policyVersionId: z.literal(policyId) }),
  }).safeParse(attestation?.evaluation);
  if (!review.success || !attestation || attestation.actorId === disallowActorId) {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  }
  await prisma.$transaction(async (tx) => {
    const verifier = await tx.user.findFirst({
      where: { id: attestation.actorId, tenantId: scope.tenantId, appType: scope.appType, status: 'active', deletedAt: null },
      select: { role: true },
    });
    if (!verifier) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    await assertSandboxPolicyAuthority(tx, { ...scope, role: verifier.role, userId: attestation.actorId }, 'check');
  });
  return attestation;
}

export async function recordCustomerPolicyDecision(actor: NidhiPolicyActor, evidenceId: string, rawTarget: unknown) {
  await prisma.$transaction((tx) => assertSandboxPolicyAuthority(tx, actor, 'make'));
  const { row, evidence, scope, policy, intent } = await loadCustomerEvidence(actor, evidenceId);
  if (row.actorId !== actor.userId ||
      JSON.stringify(targetSchema.parse(rawTarget)) !== JSON.stringify(evidence.target)) {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  }
  const attestation = await verifyAttestedEvidence(scope, row, policy.id, actor.userId);
  return persistCustomerFinancialPolicyDecision(actor, row, evidence, scope, policy, intent, attestation);
}

/**
 * Service-owned automatic authorization called strictly after independent Checker verification.
 * Preserves original Maker attribution from the DB evidence record and separate Checker attestation.
 */
export async function issueVerifiedWorkflowDecision(
  checkerActor: NidhiPolicyActor,
  evidenceId: string,
  rawTarget: unknown,
  expectedMakerId: string,
) {
  await prisma.$transaction((tx) => assertSandboxPolicyAuthority(tx, checkerActor, 'check'));
  const { row, evidence, scope, policy, intent } = await loadCustomerEvidence(checkerActor, evidenceId);
  if (row.actorId !== expectedMakerId) throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  if (row.actorId === checkerActor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  if (JSON.stringify(targetSchema.parse(rawTarget)) !== JSON.stringify(evidence.target)) {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  }
  const attestation = await verifyAttestedEvidence(scope, row, policy.id, row.actorId);
  if (attestation.actorId !== checkerActor.userId) {
    throw new Error('NIDHI_CUSTOMER_EVIDENCE_REQUIRED');
  }
  const makerUser = await prisma.user.findFirst({
    where: { id: row.actorId, tenantId: scope.tenantId, appType: scope.appType, status: 'active', deletedAt: null },
    select: { role: true },
  });
  if (!makerUser) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  const makerActor: NidhiPolicyActor = { ...scope, userId: row.actorId, role: makerUser.role };
  return persistCustomerFinancialPolicyDecision(makerActor, row, evidence, scope, policy, intent, attestation);
}

export async function listCustomerPolicyEvidence(actor: NidhiPolicyActor, reviewer: 'maker' | 'checker' | null) {
  if (!reviewer) return [];
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const rows = await prisma.nidhiPolicyDecision.findMany({
    where: { ...scope, decisionRef: { startsWith: 'evidence-' },
      ...(reviewer === 'maker' ? { actorId: actor.userId } : {}) },
    orderBy: { evaluatedAt: 'desc' },
    take: 60,
    select: { id: true, actorId: true, evaluatedAt: true, evaluation: true },
  });
  const refs = rows.map((row) => evidenceDecisionRef('review', [row.id]));
  const [reviews, makers] = await Promise.all([prisma.nidhiPolicyDecision.findMany({
    where: { ...scope, decisionRef: { in: refs } },
    select: { decisionRef: true, evaluation: true },
  }), prisma.user.findMany({
    where: { tenantId: scope.tenantId, appType: scope.appType, id: { in: rows.map((row) => row.actorId) } },
    select: { id: true, username: true },
  })]);
  const byRef = new Map(reviews.map((row) => [row.decisionRef, row.evaluation]));
  const makerNames = new Map(makers.map((maker) => [maker.id, maker.username]));
  return rows.flatMap((row, index) => {
    const result = z.object({ customerEvidence: storedEvidence }).safeParse(row.evaluation);
    if (!result.success) return [];
    const { evidenceRef, evidenceHash, reason, ruleOutcomes, validUntil, target } = result.data.customerEvidence;
    const review = z.object({ customerEvidence: z.object({ review: z.enum(['VERIFIED', 'REJECTED']) }) })
      .safeParse(byRef.get(refs[index]));
    return [{
      id: row.id, maker: makerNames.get(row.actorId) ?? null, evidenceRef, evidenceHash, reason, ruleOutcomes,
      expiresAt: validUntil, targetKind: target.kind,
      canVerify: reviewer === 'checker' && row.actorId !== actor.userId && new Date(validUntil) > new Date() && !review.success,
      status: review.success ? review.data.customerEvidence.review : 'PENDING' as const,
    }];
  });
}

export async function listCustomerPolicyDecisions(
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>,
  commands?: NidhiCommand[],
) {
  const rows = await prisma.nidhiPolicyDecision.findMany({
    where: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      branchId: actor.branchId,
      OR: [{ decisionRef: { startsWith: 'nidhi-' } }, { decisionRef: { startsWith: 'ledger-' } }],
      ...(commands && commands.length > 0 ? { command: { in: commands } } : {}),
    },
    orderBy: [{ evaluatedAt: 'desc' }, { id: 'desc' }],
    take: 100,
    select: {
      id: true,
      actorId: true,
      decisionRef: true,
      command: true,
      subjectRef: true,
      evaluatedAt: true,
      evaluation: true,
      financialEvent: {
        select: {
          id: true,
          kind: true,
          sourceRef: true,
          sequence: true,
          businessDate: true,
        },
      },
    },
  });

  type EvalShape = {
    status?: string;
    reason?: string;
    policyVersionId?: string | null;
    factsRef?: string | null;
    rules?: string[];
    facts?: {
      ref?: string;
      policyVersionId?: string;
      observedAt?: string;
      validUntil?: string;
      existingObligation?: boolean;
      rules?: Record<string, 'PASS' | 'FAIL' | 'UNRESOLVED'>;
    } | null;
    customerEvidence?: {
      evidenceId?: string;
      evidenceRef?: string;
      evidenceHash?: string;
      reason?: string;
      validUntil?: string;
      receipt?: { requestKey: string; valueDate: string; amount: string };
      payoutOutcome?: { result: 'UNKNOWN' | 'FAILED'; observedOn: string; evidenceHash: string };
      bankSplit?: { phase: 'approval' | 'ledger'; bankLineId: string; attemptIds: string[] };
      correction?: {
        phase: string; phases: string[]; quoteHash: string; input: NidhiAccrualCorrectionInput;
      };
      unclaimed?: {
        phase: 'claimant' | 'posting'; settlementId: string; businessDate: string;
        claimantEvidenceHash: string; settlementLineId?: string;
      };
      settlement?: Extract<CustomerDecisionTarget, { kind: 'approveSettlement' | 'settlementLiability' | 'maturityPayout' }>;
      splitReturn?: { eventId: string; businessDate: string; settlementLineId: string };
      teller?: Extract<CustomerDecisionTarget, { kind: 'dayClose' | 'dayReopen' }>;
    };
  };

  const parsedEvals = rows.map((row) => (row.evaluation ?? {}) as EvalShape);
  const policyVersionIds = Array.from(new Set(
    parsedEvals.flatMap((e) => [e.policyVersionId, e.facts?.policyVersionId].filter((v): v is string => Boolean(v))),
  ));
  const actorIds = Array.from(new Set(rows.map((r) => r.actorId).filter(Boolean)));
  const subjectRefs = Array.from(new Set(rows.map((r) => r.subjectRef).filter(Boolean)));
  const decisionIds = rows.map((r) => r.id);
  const evidenceRefs = Array.from(new Set(
    parsedEvals.flatMap((e) => [e.factsRef, e.customerEvidence?.evidenceRef].filter((v): v is string => Boolean(v))),
  ));

  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const [policyVersions, users, members, deposits, loans, evidenceRows, evalSnapshots, provenanceAnnotations] = await Promise.all([
    policyVersionIds.length > 0 ? prisma.nidhiPolicyVersion.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, id: { in: policyVersionIds } },
      select: { id: true, versionCode: true, legalEntityRef: true, legalRegime: true },
    }) : [],
    actorIds.length > 0 ? prisma.user.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, id: { in: actorIds } },
      select: { id: true, username: true },
    }) : [],
    subjectRefs.length > 0 ? prisma.nidhiMemberProfile.findMany({
      where: {
        ...scope,
        OR: [{ id: { in: subjectRefs } }, { memberNumber: { in: subjectRefs } }, { customerId: { in: subjectRefs } }],
      },
      select: { id: true, memberNumber: true, customerId: true, customer: { select: { name: true } } },
    }) : [],
    subjectRefs.length > 0 ? prisma.nidhiDepositAccount.findMany({
      where: {
        ...scope,
        OR: [{ id: { in: subjectRefs } }, { accountNumber: { in: subjectRefs } }],
      },
      select: { id: true, accountNumber: true, kind: true },
    }) : [],
    subjectRefs.length > 0 ? prisma.loan.findMany({
      where: {
        ...scope,
        OR: [{ id: { in: subjectRefs } }, { loanCode: { in: subjectRefs } }],
      },
      select: { id: true, loanCode: true, customer: { select: { name: true } } },
    }) : [],
    evidenceRefs.length > 0 ? prisma.nidhiPolicyDecision.findMany({
      where: { ...scope, decisionRef: { startsWith: 'evidence-' } },
      orderBy: { evaluatedAt: 'desc' },
      take: 100,
      select: { id: true, actorId: true, evaluatedAt: true, evaluation: true },
    }) : [],
    decisionIds.length > 0 ? prisma.nidhiComplianceEvaluationSnapshot.findMany({
      where: { ...scope, policyDecisionId: { in: decisionIds } },
      orderBy: { evaluatedAt: 'desc' },
      select: {
        id: true,
        policyDecisionId: true,
        overallDisposition: true,
        clauseResultsJson: true,
        factsDigest: true,
        bundleId: true,
        applicabilityProfileId: true,
        evaluatedAt: true,
        isHistoricalLegacy: true,
      },
    }) : [],
    decisionIds.length > 0 ? prisma.nidhiProvenanceAnnotation.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, targetRecordId: { in: decisionIds } },
      orderBy: { createdAt: 'desc' },
    }) : [],
  ]);

  const snapshotByDecisionId = new Map<string, (typeof evalSnapshots)[number]>();
  for (const snap of evalSnapshots) {
    if (snap.policyDecisionId && !snapshotByDecisionId.has(snap.policyDecisionId)) {
      snapshotByDecisionId.set(snap.policyDecisionId, snap);
    }
  }
  const annotationsByDecisionId = new Map<string, typeof provenanceAnnotations>();
  for (const ann of provenanceAnnotations) {
    const arr = annotationsByDecisionId.get(ann.targetRecordId) ?? [];
    arr.push(ann);
    annotationsByDecisionId.set(ann.targetRecordId, arr);
  }

  const evidenceIds = evidenceRows.map((ev) => ev.id);
  const reviewRefs = evidenceIds.map((id) => evidenceDecisionRef('review', [id]));
  const evidenceReviews = reviewRefs.length > 0 ? await prisma.nidhiPolicyDecision.findMany({
    where: { ...scope, decisionRef: { in: reviewRefs } },
    select: { decisionRef: true, actorId: true, evaluatedAt: true, evaluation: true },
  }) : [];
  const reviewerUserIds = Array.from(new Set(evidenceReviews.map((r) => r.actorId).filter(Boolean)));
  const reviewerUsers = reviewerUserIds.length > 0 ? await prisma.user.findMany({
    where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, id: { in: reviewerUserIds } },
    select: { id: true, username: true },
  }) : [];

  const versionMap = new Map(policyVersions.map((pv) => [pv.id, pv]));
  const userMap = new Map([...users, ...reviewerUsers].map((u) => [u.id, u.username]));
  const reviewByRef = new Map(evidenceReviews.map((r) => [r.decisionRef, r]));
  const evidenceByRef = new Map<string, {
    id: string;
    evidenceRef: string;
    evidenceHash: string;
    reason: string;
    verifiedBy: string | null;
    verifiedAt: string | null;
    expiresAt: string | null;
  }>();
  for (const ev of evidenceRows) {
    const parsed = z.object({ customerEvidence: storedEvidence }).safeParse(ev.evaluation);
    if (!parsed.success) continue;
    const rev = reviewByRef.get(evidenceDecisionRef('review', [ev.id]));
    const revParsed = rev
      ? z.object({ customerEvidence: z.object({ review: z.enum(['VERIFIED', 'REJECTED']) }) }).safeParse(rev.evaluation)
      : null;
    evidenceByRef.set(parsed.data.customerEvidence.evidenceRef, {
      id: ev.id,
      evidenceRef: parsed.data.customerEvidence.evidenceRef,
      evidenceHash: parsed.data.customerEvidence.evidenceHash,
      reason: parsed.data.customerEvidence.reason,
      verifiedBy: revParsed?.success ? (userMap.get(rev!.actorId) ?? rev!.actorId) : null,
      verifiedAt: revParsed?.success ? rev!.evaluatedAt.toISOString() : null,
      expiresAt: parsed.data.customerEvidence.validUntil,
    });
  }

  const subjectLookup = new Map<string, { label: string; module: string }>();
  for (const m of members) {
    const label = `${m.memberNumber} · ${m.customer.name}`;
    subjectLookup.set(m.id, { label, module: 'members' });
    subjectLookup.set(m.memberNumber, { label, module: 'members' });
    subjectLookup.set(m.customerId, { label, module: 'members' });
  }
  for (const d of deposits) {
    const label = `${d.accountNumber} (${d.kind})`;
    subjectLookup.set(d.id, { label, module: 'deposits' });
    subjectLookup.set(d.accountNumber, { label, module: 'deposits' });
  }
  for (const l of loans) {
    const label = `${l.loanCode} · ${l.customer.name}`;
    subjectLookup.set(l.id, { label, module: 'lending' });
    subjectLookup.set(l.loanCode, { label, module: 'lending' });
  }

  const commandModuleFallback = (cmd: string): string | null => {
    if (['admitMember', 'verifyNominees', 'exitMembership'].includes(cmd)) return 'members';
    if (['approveShareTerms', 'allotShares', 'transferShares', 'payDividend'].includes(cmd)) return 'shares';
    if (['approveDepositLimits', 'publishDepositProduct', 'openDeposit', 'acceptDeposit', 'collectFieldDeposit', 'renewDeposit', 'closeDeposit', 'payInterest'].includes(cmd)) return 'deposits';
    if (['sanctionSecuredLoan', 'fundSecuredLoan', 'recoverLoan'].includes(cmd)) return 'lending';
    if (['repayLoan', 'collectMixedReceipt'].includes(cmd)) return 'collections';
    if (['transferBranchCash', 'correctFinancialEvent'].includes(cmd)) return 'accounting';
    return null;
  };

  return rows.map((row, idx) => {
    const evalObj = parsedEvals[idx] ?? {};
    const linkedVersionId = evalObj.policyVersionId ?? evalObj.facts?.policyVersionId ?? null;
    const linkedVersion = linkedVersionId ? versionMap.get(linkedVersionId) ?? null : null;
    const expiresAt = evalObj.facts?.validUntil ?? evalObj.customerEvidence?.validUntil ?? null;
    const isExpired = Boolean(expiresAt && new Date(expiresAt) <= new Date());
    const resolvedSubject = subjectLookup.get(row.subjectRef);
    const evLookupKey = evalObj.factsRef ?? evalObj.customerEvidence?.evidenceRef ?? null;
    const matchedEvidence = evLookupKey ? evidenceByRef.get(evLookupKey) ?? null : null;
    const ruleOutcomes = evalObj.facts?.rules ?? {};
    const evaluatedRules = Array.isArray(evalObj.rules) ? evalObj.rules : Object.keys(ruleOutcomes);
    const snap = snapshotByDecisionId.get(row.id) ?? null;
    const decAnnotations = annotationsByDecisionId.get(row.id) ?? [];

    return {
      id: row.id,
      decisionRef: row.decisionRef,
      command: row.command,
      subjectRef: row.subjectRef,
      subjectLabel: resolvedSubject?.label ?? row.subjectRef,
      subjectModule: resolvedSubject?.module ?? commandModuleFallback(row.command),
      status: evalObj.status === 'ALLOW' && isExpired ? 'EXPIRED' : evalObj.status ?? 'UNKNOWN',
      reason: evalObj.reason ?? null,
      factsRef: evalObj.factsRef ?? null,
      policyVersionId: linkedVersionId,
      policyVersionCode: linkedVersion?.versionCode ?? null,
      legalEntityRef: linkedVersion?.legalEntityRef ?? null,
      legalRegime: linkedVersion?.legalRegime ?? null,
      ruleOutcomes,
      evaluatedRules,
      evaluationSnapshotId: snap?.id ?? null,
      overallDisposition: snap?.overallDisposition ?? (evalObj.status ?? 'UNKNOWN_HISTORICAL'),
      clauseResults: Array.isArray(snap?.clauseResultsJson) ? (snap.clauseResultsJson as unknown as WP29ClauseResult[]) : [],
      factsDigest: snap?.factsDigest ?? null,
      isHistoricalLegacy: !snap,
      provenanceAnnotations: decAnnotations.map((a) => ({
        id: a.id,
        defectCategory: a.defectCategory,
        originalReference: a.originalReference,
        correctedReference: a.correctedReference,
        correctedLabel: a.correctedLabel,
        approvalRef: a.approvalRef,
        annotatedAt: a.createdAt.toISOString(),
      })),
      maker: userMap.get(row.actorId) ?? null,
      checker: matchedEvidence?.verifiedBy ?? null,
      verifiedEvidence: matchedEvidence,
      expiresAt,
      isExpired,
      consumed: Boolean(row.financialEvent),
      financialEvent: row.financialEvent ? {
        id: row.financialEvent.id,
        kind: row.financialEvent.kind,
        sourceRef: row.financialEvent.sourceRef,
        sequence: row.financialEvent.sequence,
        businessDate: row.financialEvent.businessDate.toISOString().slice(0, 10),
      } : null,
      evaluatedAt: row.evaluatedAt.toISOString(),
      receipt: evalObj.customerEvidence?.receipt ?? null,
      payoutOutcome: evalObj.customerEvidence?.payoutOutcome ?? null,
      bankSplit: evalObj.customerEvidence?.bankSplit ?? null,
      correction: evalObj.customerEvidence?.correction ?? null,
      unclaimed: evalObj.customerEvidence?.unclaimed ?? null,
      settlement: evalObj.customerEvidence?.settlement ?? null,
      splitReturn: evalObj.customerEvidence?.splitReturn ?? null,
      teller: evalObj.customerEvidence?.teller ?? null,
    };
  });
}

export async function listAvailableBankStatementLines(
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>,
) {
  const lines = await prisma.bankStatementLine.findMany({
    where: {
      status: 'unmatched',
      matchedJournalLineId: null,
      nidhiEvent: { is: null },
      statement: {
        bankAccount: {
          tenantId: actor.tenantId,
          appType: NIDHI_APP_TYPE,
          branchId: actor.branchId,
          isActive: true,
        },
      },
    },
    orderBy: [{ postingDate: 'desc' }, { id: 'desc' }],
    take: 50,
    select: {
      id: true,
      postingDate: true,
      valueDate: true,
      reference: true,
      description: true,
      debit: true,
      credit: true,
      statement: {
        select: {
          bankAccount: { select: { bankName: true, accountNo: true } },
        },
      },
    },
  });

  return lines.map((line) => {
    const acct = line.statement.bankAccount.accountNo;
    const maskedAcct = acct.length > 4 ? `****${acct.slice(-4)}` : acct;
    return {
      id: line.id,
      postingDate: line.postingDate.toISOString().slice(0, 10),
      valueDate: line.valueDate?.toISOString().slice(0, 10) ?? null,
      reference: line.reference ?? '',
      description: line.description ?? '',
      direction: line.credit.gt(0) ? ('CREDIT' as const) : ('DEBIT' as const),
      amount: line.credit.gt(0) ? line.credit.toFixed(2) : line.debit.toFixed(2),
      bankLabel: `${line.statement.bankAccount.bankName} ${maskedAcct}`.trim(),
    };
  });
}
