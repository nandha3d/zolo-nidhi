import { requireCurrentOnboardingKyc } from './membership/onboardingPolicy';
import { readLoanSecurity, requireNoBorrowerDefault } from './loanSecurity';
import { updateLoanPacket } from './collateralCustody';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { requireNidhiBranchAuthority } from './branchAuthority';
import { z } from 'zod';
import prisma from '@/lib/db';
import { formatBusinessDate } from '@/lib/businessTime';
import { contractedDepositQuote, scopedDepositAccount } from './deposits/accounts';
import { depositCalendarDay } from './deposits/calculation';
import { depositTerms } from './deposits/terms';
import {
  activateNidhiDepositLienInTx,
  assertNidhiDepositUnencumberedInTx,
  lockNidhiMemberAndDeposits,
  releaseNidhiDepositReservationInTx,
  reserveNidhiDepositInTx,
} from './deposits/accountLocks';
import { requireNidhiMember } from './membership/members';
import { assertNidhiCollateralPermitted } from './membership/prohibitedActivities';
import { recordShareRestrictionSnapshotInTx } from './membership/shareRestrictions';
import { nidhiApprovalIntentRef, nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import { NIDHI_APP_TYPE } from './edition';
import { computeForeclosureQuote, nidhiUpperRef } from './lendingLifecycleRules';
import { assertLegacyLoanServicing, quoteV2LoanContractInTx, readV2LoanContract, type LoanV2Acceptance } from './loanV2Contract';
import { ALL_V2_BANK_RECEIPT_KINDS, ALL_V2_CASH_RECEIPT_KINDS } from './loanV2ReceiptReader';
import { resolveV2LoanReceiptMatrix } from './loanV2Servicing';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from './policyStore';
import { validateCompanyPolicyAgainstStatutoryBounds } from './regulatory/bundleService';
import { evaluateStatutoryComplianceInTx, persistEvaluationSnapshotInTx } from './regulatory/evaluator';
import { STARTER_STATUTORY_CLAUSES } from './regulatory/clauseCatalogue';
import { auditedLoanLimit } from './regulatory/clauseEvaluators';
import {
  lockSandboxLedger,
  nidhiPostingIntentRef,
  postNidhiSandboxEventInTx,
  requireNidhiSandboxDecision,
  runNidhiLedgerTransaction,
} from '@/lib/accounting/nidhiLedger';
import { planNidhiPosting, type NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';

export const NIDHI_ALLOWED_COLLATERAL_CLASSES = ['GOLD', 'PROPERTY', 'FD_LIEN'] as const;
export type NidhiCollateralClass = (typeof NIDHI_ALLOWED_COLLATERAL_CLASSES)[number];

export const NIDHI_GATED_COLLATERAL_CLASSES = ['GOVT_SECURITY', 'INSURANCE'] as const;

export const NIDHI_COLLATERAL_LIMITS: Record<
  NidhiCollateralClass,
  { maxLtvPct: number; maxTenureMonths: number }
> = {
  GOLD: { maxLtvPct: 80, maxTenureMonths: 12 },
  PROPERTY: { maxLtvPct: 50, maxTenureMonths: 84 },
  FD_LIEN: { maxLtvPct: 90, maxTenureMonths: 120 },
};

function parsePaise(raw: string | number): bigint {
  const s = typeof raw === 'number' ? raw.toFixed(2) : String(raw).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) {
    throw new Error(`NIDHI_INVALID_DECIMAL_AMOUNT: ${raw}`);
  }
  const [whole, frac = ''] = s.split('.');
  return BigInt(whole) * BigInt(100) + BigInt(frac.padEnd(2, '0'));
}

function formatPaise(paise: bigint): string {
  const sign = paise < BigInt(0) ? '-' : '';
  const abs = paise < BigInt(0) ? -paise : paise;
  const whole = abs / BigInt(100);
  const frac = String(abs % BigInt(100)).padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

/** Half-up integer division for positive BigInts. */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  const q = numerator / denominator;
  const r = numerator % denominator;
  return r * BigInt(2) >= denominator ? q + BigInt(1) : q;
}

/**
 * Pure Decimal/BigInt-paise equal-month reducing-balance interest:
 * interest = roundHalfUp(principalPaise * annualRatePct / 1200)
 * Example: ₹100,000.00 @ 14.75% -> ₹1,229.17; ₹90,000.00 @ 14.75% -> ₹1,106.25.
 */
export function computeNidhiMonthlySimpleInterest(
  principalStr: string | number,
  annualRatePct: number,
): string {
  const principalPaise = parsePaise(principalStr);
  if (principalPaise <= BigInt(0)) throw new Error('Principal must be positive');
  if (!Number.isFinite(annualRatePct) || annualRatePct < 0) {
    throw new Error('Annual rate must be non-negative');
  }
  const rateBps = BigInt(Math.round(annualRatePct * 100)); // 14.75% -> 1475 bps
  const interestPaise = divRoundHalfUp(principalPaise * rateBps, BigInt(120000));
  return formatPaise(interestPaise);
}

export type NidhiScheduleInstallment = {
  instalmentNo: number;
  dueDate: string;
  openingPrincipal: string;
  principalComponent: string;
  interestComponent: string;
  totalDue: string;
  closingPrincipal: string;
};

/**
 * Pure reducing-balance schedule using equal-month simple interest accrual
 * and deterministic final-instalment residual absorption.
 */
export function buildNidhiReducingBalanceSchedule(input: {
  principal: string | number;
  annualRatePct: number;
  tenureMonths: number;
  startDate: Date;
}): NidhiScheduleInstallment[] {
  const principalPaise = parsePaise(input.principal);
  if (principalPaise <= BigInt(0)) throw new Error('Principal must be positive');
  const tenure = Math.trunc(input.tenureMonths);
  if (!(tenure > 0)) throw new Error('Tenure months must be positive');

  const basePrincipalPerMonth = principalPaise / BigInt(tenure);
  let remaining = principalPaise;
  const rows: NidhiScheduleInstallment[] = [];

  for (let i = 1; i <= tenure; i++) {
    const due = new Date(input.startDate);
    due.setUTCMonth(due.getUTCMonth() + i);
    const opening = remaining;
    const interestStr = computeNidhiMonthlySimpleInterest(
      formatPaise(opening),
      input.annualRatePct,
    );
    const interestPaise = parsePaise(interestStr);
    const principalComponent =
      i === tenure ? remaining : basePrincipalPerMonth;
    const closing = remaining - principalComponent;
    remaining = closing;

    rows.push({
      instalmentNo: i,
      dueDate: due.toISOString().slice(0, 10),
      openingPrincipal: formatPaise(opening),
      principalComponent: formatPaise(principalComponent),
      interestComponent: interestStr,
      totalDue: formatPaise(principalComponent + interestPaise),
      closingPrincipal: formatPaise(closing),
    });
  }
  return rows;
}

export type NidhiLoanPolicyCheckInput = {
  tenantId: string;
  appType: string;
  branchId: string;
  memberStatus: string;
  isFirstNamedJointHolder: boolean;
  collateralClass: string;
  assessedValue: string | number;
  requestedPrincipal: string | number;
  tenureMonths: number;
  annualRatePct: number;
  highestDepositRatePct: number;
  existingMemberExposure: string | number;
  memberExposureCap: string | number;
  maxLtvPct?: number;
  maxTenureMonths?: number;
  maxRateSpreadPct?: number;
  fundingSource?: string;
  valuationAgeDays?: number;
  maxValuationAgeDays?: number;
  fdMaturityDate?: Date | null;
  loanMaturityDate?: Date | null;
  fdAlreadyLiened?: boolean;
  allowUnapprovedRateStep?: boolean;
  skipRule16RateCap?: boolean;
};

export function validateNidhiSecuredLoanPolicy(
  input: NidhiLoanPolicyCheckInput,
): { maxEligibleAmount: string; ltvPct: string; maxAllowedRatePct: number } {
  if (!input.tenantId || !input.branchId || input.appType !== NIDHI_APP_TYPE) {
    throw new Error('NIDHI_SCOPE_MISMATCH');
  }
  if (input.allowUnapprovedRateStep) {
    throw new Error('NIDHI_UNAPPROVED_RATE_STEP_PROHIBITED');
  }
  if (input.fundingSource === 'BANK_BORROWING') {
    throw new Error('NIDHI_RULE_6L_BORROW_TO_ON_LEND_PROHIBITED');
  }
  if (input.memberStatus !== 'approved') {
    throw new Error('NIDHI_MEMBER_NOT_ELIGIBLE');
  }
  if (!input.isFirstNamedJointHolder) {
    throw new Error('NIDHI_FIRST_NAMED_JOINT_HOLDER_REQUIRED');
  }

  const colClass = String(input.collateralClass || '').toUpperCase();
  assertNidhiCollateralPermitted(colClass);
  if ((NIDHI_GATED_COLLATERAL_CLASSES as readonly string[]).includes(colClass)) {
    throw new Error(`NIDHI_COLLATERAL_CLASS_GATED: ${colClass} requires approved valuation rules`);
  }
  if (!(NIDHI_ALLOWED_COLLATERAL_CLASSES as readonly string[]).includes(colClass)) {
    throw new Error(`NIDHI_PROHIBITED_COLLATERAL_OR_UNSECURED: ${colClass || 'NONE'}`);
  }

  const typedClass = colClass as NidhiCollateralClass;
  const fallbackLimits = NIDHI_COLLATERAL_LIMITS[typedClass];
  const maxLtvPct = typedClass === 'FD_LIEN' ? input.maxLtvPct ?? fallbackLimits.maxLtvPct
    : Math.min(input.maxLtvPct ?? fallbackLimits.maxLtvPct, fallbackLimits.maxLtvPct);
  const maxTenureMonths = typedClass === 'FD_LIEN' ? input.maxTenureMonths ?? fallbackLimits.maxTenureMonths
    : Math.min(input.maxTenureMonths ?? fallbackLimits.maxTenureMonths, fallbackLimits.maxTenureMonths);
  const maxRateSpreadPct = input.maxRateSpreadPct ?? 7.5;

  if (input.tenureMonths <= 0 || input.tenureMonths > maxTenureMonths) {
    throw new Error(
      `NIDHI_TENURE_EXCEEDS_STATUTORY_MAX: ${typedClass} max ${maxTenureMonths} months`,
    );
  }

  const maxAge = input.maxValuationAgeDays ?? 30;
  if (input.valuationAgeDays != null && (input.valuationAgeDays < 0 || input.valuationAgeDays > maxAge)) {
    throw new Error('NIDHI_STALE_COLLATERAL_VALUATION');
  }

  const maxAllowedRatePct = Math.round((input.highestDepositRatePct + maxRateSpreadPct) * 100) / 100;
  if (!input.skipRule16RateCap && input.annualRatePct > maxAllowedRatePct + 1e-9) {
    throw new Error(
      `NIDHI_RULE_16_RATE_EXCEEDS_CAP: Max allowed is ${maxAllowedRatePct}% (highest deposit + ${maxRateSpreadPct}%)`,
    );
  }

  const assessedPaise = parsePaise(input.assessedValue);
  const requestedPaise = parsePaise(input.requestedPrincipal);
  if (assessedPaise <= BigInt(0) || requestedPaise <= BigInt(0)) {
    throw new Error('Assessed value and requested principal must be positive');
  }

  const maxLtvBps = BigInt(Math.round(maxLtvPct * 100));
  const maxEligiblePaise = (assessedPaise * maxLtvBps) / BigInt(10000);
  if (requestedPaise > maxEligiblePaise) {
    throw new Error(
      `NIDHI_LTV_EXCEEDED: ${typedClass} max ${maxLtvPct}% LTV allows ${formatPaise(maxEligiblePaise)}`,
    );
  }

  const existingExposurePaise = parsePaise(input.existingMemberExposure);
  const memberCapPaise = parsePaise(input.memberExposureCap);
  if (existingExposurePaise + requestedPaise > memberCapPaise) {
    throw new Error('NIDHI_MEMBER_EXPOSURE_CAP_EXCEEDED');
  }

  if (typedClass === 'FD_LIEN') {
    if (input.fdAlreadyLiened) {
      throw new Error('NIDHI_FD_ALREADY_LIENED_CONCURRENT_PLEDGE');
    }
    if (
      !input.fdMaturityDate ||
      !input.loanMaturityDate ||
      input.fdMaturityDate.getTime() < input.loanMaturityDate.getTime()
    ) {
      throw new Error('NIDHI_FD_MATURITY_BEFORE_LOAN_MATURITY');
    }
  }

  const ltvBps = divRoundHalfUp(requestedPaise * BigInt(10000), assessedPaise);
  return {
    maxEligibleAmount: formatPaise(maxEligiblePaise < memberCapPaise - existingExposurePaise
      ? maxEligiblePaise : memberCapPaise - existingExposurePaise),
    ltvPct: formatPaise(ltvBps),
    maxAllowedRatePct,
  };
}

export async function proposeNidhiLendingPolicyTerms(
  actor: NidhiPolicyActor,
  input: {
    policyVersionId: string;
    collateralClass: NidhiCollateralClass;
    maxLtvPct: string;
    maxTenureMonths: number;
    maxRateSpreadPct: string;
    memberExposureCap: string;
    maxValuationAgeDays: number;
    maxRescheduleShiftDays?: number;
    requireFirstNamedJointHolder?: boolean;
    evidenceHash: string;
  },
) {
  assertNidhiCollateralPermitted(input.collateralClass);
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'make');
    const version = await tx.nidhiPolicyVersion.findFirst({
      where: {
        id: input.policyVersionId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        approval: { isNot: null },
      },
      select: { id: true },
    });
    if (!version) throw new Error('NIDHI_APPROVED_POLICY_VERSION_REQUIRED');
    if (!/^[a-f0-9]{64}$/i.test(input.evidenceHash) || /^0{64}$/.test(input.evidenceHash)) {
      throw new Error('NIDHI_LENDING_EVIDENCE_HASH_REQUIRED');
    }
    const maxRescheduleShiftDays = z.int32().positive().optional().parse(input.maxRescheduleShiftDays);
    const bounds = validateCompanyPolicyAgainstStatutoryBounds({
      goldMaxLtvPct: input.collateralClass === 'GOLD' ? input.maxLtvPct : null,
      goldMaxTenureMonths: input.collateralClass === 'GOLD' ? input.maxTenureMonths : null,
      propertyMaxLtvPct: input.collateralClass === 'PROPERTY' ? input.maxLtvPct : null,
      propertyMaxTenureMonths: input.collateralClass === 'PROPERTY' ? input.maxTenureMonths : null,
      loanMaxRateSpreadPct: input.maxRateSpreadPct,
    });
    if (!bounds.valid) throw new Error(bounds.code);

    const key = {
      tenantId: actor.tenantId,
      appType: actor.appType,
      policyVersionId: version.id,
      collateralClass: input.collateralClass,
    };
    const existing = await tx.nidhiLendingPolicyTerms.findFirst({ where: key, select: { id: true } });
    if (existing) throw new Error('NIDHI_LENDING_TERMS_ALREADY_EXIST');

    return tx.nidhiLendingPolicyTerms.create({
      data: {
        ...key,
        maxLtvPct: input.maxLtvPct,
        maxTenureMonths: input.maxTenureMonths,
        maxRateSpreadPct: input.maxRateSpreadPct,
        memberExposureCap: input.memberExposureCap,
        maxValuationAgeDays: input.maxValuationAgeDays,
        maxRescheduleShiftDays,
        requireFirstNamedJointHolder: input.requireFirstNamedJointHolder ?? true,
        evidenceHash: input.evidenceHash.toLowerCase(),
        makerId: actor.userId,
      },
    }).catch((error: unknown) => {
      // A concurrent proposal can win after the scoped read (MONEY-7).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' &&
          error.meta?.target === 'nidhi_lending_policy_class_key') {
        throw new Error('NIDHI_LENDING_TERMS_ALREADY_EXIST');
      }
      throw error;
    });
  });
}

export async function approveNidhiLendingPolicyTerms(
  actor: NidhiPolicyActor,
  termsId: string,
  evidenceHash: string,
) {
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'check');
    const existing = await tx.nidhiLendingPolicyTerms.findFirst({
      where: { id: termsId, tenantId: actor.tenantId, appType: actor.appType },
    });
    if (!existing) throw new Error('NIDHI_LENDING_TERMS_NOT_FOUND');
    if (existing.approvedAt) throw new Error('NIDHI_LENDING_TERMS_ALREADY_APPROVED');
    if (existing.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (existing.evidenceHash !== evidenceHash.toLowerCase()) {
      throw new Error('NIDHI_LENDING_TERMS_EVIDENCE_MISMATCH');
    }
    const bounds = validateCompanyPolicyAgainstStatutoryBounds({
      goldMaxLtvPct: existing.collateralClass === 'GOLD' ? existing.maxLtvPct.toFixed(2) : null,
      goldMaxTenureMonths: existing.collateralClass === 'GOLD' ? existing.maxTenureMonths : null,
      propertyMaxLtvPct: existing.collateralClass === 'PROPERTY' ? existing.maxLtvPct.toFixed(2) : null,
      propertyMaxTenureMonths: existing.collateralClass === 'PROPERTY' ? existing.maxTenureMonths : null,
      loanMaxRateSpreadPct: existing.maxRateSpreadPct.toFixed(2),
    });
    if (!bounds.valid) throw new Error(bounds.code);

    return tx.nidhiLendingPolicyTerms.update({
      where: { id: existing.id },
      data: { checkerId: actor.userId, approvedAt: new Date() },
    });
  });
}

export async function readApprovedNidhiLendingTermsInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  appType: string,
  collateralClass: NidhiCollateralClass,
  asOfDate: Date,
) {
  const terms = await tx.nidhiLendingPolicyTerms.findFirst({
    where: {
      tenantId,
      appType,
      collateralClass,
      approvedAt: { not: null },
      policyVersion: {
        approval: { isNot: null },
        appliesFrom: { lte: asOfDate },
        appliesUntil: { gt: asOfDate },
      },
    },
    orderBy: { approvedAt: 'desc' },
  });
  if (!terms) throw new Error('NIDHI_LENDING_TERMS_AND_COLLATERAL_APPROVAL_REQUIRED');
  return terms;
}

export async function registerNidhiDepositJointHoldersInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  accountId: string,
  holders: Array<{ memberProfileId: string; holderOrder: number; isPrimary?: boolean }>,
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  await scopedDepositAccount(tx, actor, accountId);
  const created = [];
  for (const h of holders) {
    await requireNidhiMember(tx, actor, h.memberProfileId);
    created.push(
      await tx.nidhiDepositJointHolder.create({
        data: {
          ...scope,
          accountId,
          memberProfileId: h.memberProfileId,
          holderOrder: h.holderOrder,
          isPrimary: h.isPrimary ?? h.holderOrder === 1,
        },
      }),
    );
  }
  return created;
}

export async function resolveFirstNamedJointHolderInTx(
  tx: Prisma.TransactionClient,
  scope: { tenantId: string; appType: string; branchId: string },
  accountId: string,
  accountOwnerMemberProfileId: string,
  applicantMemberProfileId: string,
): Promise<boolean> {
  // Rule 15(1): secondary joint equity holders in the Register of Members may not borrow as first-named.
  const secondaryShareHolder = await tx.nidhiShareJointHolder.findFirst({
    where: {
      tenantId: scope.tenantId,
      appType: scope.appType,
      jointMemberProfileId: applicantMemberProfileId,
      holderOrder: { gte: 2 },
      endedAt: null,
    },
    select: { id: true },
  });
  if (secondaryShareHolder) {
    throw new Error('NIDHI_JOINT_HOLDER_NOT_FIRST');
  }
  const jointHolders = await tx.nidhiDepositJointHolder.findMany({
    where: { ...scope, accountId },
    orderBy: { holderOrder: 'asc' },
    select: { memberProfileId: true, holderOrder: true, isPrimary: true },
  });
  if (jointHolders.length === 0) {
    return accountOwnerMemberProfileId === applicantMemberProfileId;
  }
  const first = jointHolders[0];
  return first.holderOrder === 1 && first.memberProfileId === applicantMemberProfileId;
}

export async function readNidhiSecuredApplicationEvidence(
  actor: NidhiPolicyActor,
  input: {
    member: { customerId: string } | { memberNumber: string };
    deposit?: { id: string } | { accountNumber: string } | null;
  },
) {
  const { tenantId, appType, branchId } = actor;
  const scope = { tenantId, appType, branchId };
  const today = depositCalendarDay(formatBusinessDate(new Date()));
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const memberLookup = 'customerId' in input.member
      ? { customerId: input.member.customerId }
      : { memberNumber: input.member.memberNumber };
    const profile = await tx.nidhiMemberProfile.findFirst({
      where: { ...scope, ...memberLookup }, select: { id: true },
    });
    if (!profile) throw new Error('NIDHI_APPROVED_MEMBER_REQUIRED');
    const member = await requireNidhiMember(tx, actor, profile.id);
    await requireCurrentOnboardingKyc(tx, actor, member.customerId);
    if (input.deposit === undefined) {
      return { memberNumber: member.memberNumber, deposit: null };
    }

    if (!input.deposit) throw new Error('NIDHI_FD_EVIDENCE_REQUIRED');
    const depositLookup = 'id' in input.deposit ? { id: input.deposit.id } : { accountNumber: input.deposit.accountNumber };
    const target = await tx.nidhiDepositAccount.findFirst({
      where: { ...scope, ...depositLookup, kind: 'FD', status: 'active',
        openedOn: { lte: today }, maturityDate: { gt: today } },
      select: { id: true, memberProfileId: true },
    });
    if (!target) throw new Error('NIDHI_FD_EVIDENCE_REQUIRED');
    const isFirstNamedJointHolder = await resolveFirstNamedJointHolderInTx(
      tx,
      scope,
      target.id,
      target.memberProfileId,
      member.id,
    );
    if (!isFirstNamedJointHolder) {
      throw new Error('NIDHI_FIRST_NAMED_JOINT_HOLDER_REQUIRED');
    }
    const account = await scopedDepositAccount(tx, actor, target.id);
    const version = account.productVersion;
    const { quote } = contractedDepositQuote(account);
    if (!version.approvedAt || version.tenantId !== tenantId || version.appType !== appType || version.branchId !== branchId ||
        quote.maturityDate !== account.maturityDate.toISOString().slice(0, 10)) {
      throw new Error('NIDHI_FD_EVIDENCE_REQUIRED');
    }
    const funding = await tx.nidhiDepositContribution.aggregate({
      where: { ...scope, accountId: account.id, valueDate: { lte: today },
        event: { ...scope, businessDate: { lte: today }, reversal: { is: null } } },
      _sum: { amount: true },
    });
    if (!funding._sum.amount?.eq(account.contractedAmount)) throw new Error('NIDHI_FD_EVIDENCE_REQUIRED');
    return {
      memberNumber: member.memberNumber,
      deposit: {
        accountNumber: account.accountNumber,
        maturityDate: quote.maturityDate,
        postedPrincipal: funding._sum.amount.toFixed(2),
      },
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function readAuthoritativeHighestDepositRate(
  tx: Prisma.TransactionClient,
  tenantId: string,
  appType: string,
  asOfDate: Date,
): Promise<number> {
  const versions = await tx.nidhiDepositProductVersion.findMany({
    where: {
      tenantId,
      appType,
      approvedAt: { not: null },
      effectiveFrom: { lte: asOfDate },
      effectiveTo: { gt: asOfDate },
    },
    select: { terms: true },
  });
  let maxRate = 0;
  for (const v of versions) {
    const parsed = depositTerms.safeParse(v.terms);
    if (parsed.success) {
      for (const band of parsed.data.rateBands) {
        const rate = Number(band.annualRate);
        if (Number.isFinite(rate) && rate > maxRate) maxRate = rate;
      }
    }
  }
  return maxRate;
}

export async function quoteNidhiSecuredLoanFromServer(
  actor: NidhiPolicyActor,
  input: {
    customerId: string;
    collateralClass: NidhiCollateralClass;
    collateralId?: string;
    requestedPrincipal: string;
    tenureMonths: number;
    annualRatePct?: number;
    startDate?: Date;
    schemeVersionId?: string;
  },
) {
  if (!input.schemeVersionId) {
    throw new Error('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');
  }
  if (!input.collateralId) {
    throw new Error('NIDHI_COLLATERAL_RECORD_REQUIRED');
  }
  const deposit = input.collateralClass === 'FD_LIEN'
    ? { id: input.collateralId }
    : undefined;
  const evidence = await readNidhiSecuredApplicationEvidence(actor, { member: { customerId: input.customerId }, deposit });

  return prisma.$transaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    await requireNoBorrowerDefault(tx, actor, input.customerId);
    const startDate = input.startDate ?? depositCalendarDay(formatBusinessDate(new Date()));
    const v2 = await quoteV2LoanContractInTx(tx, actor, {
      ...input, schemeVersionId: input.schemeVersionId!, collateralId: nidhiReference.parse(input.collateralId),
      principal: input.requestedPrincipal, startDate: startDate.toISOString().slice(0, 10),
    });
    const annualRatePct = Number(v2.contract.annualRatePct);
    if (input.annualRatePct !== undefined && !new Prisma.Decimal(v2.contract.annualRatePct).eq(input.annualRatePct)) {
      throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
    }
    if (input.collateralClass === 'FD_LIEN' && input.collateralId) {
      await assertNidhiDepositUnencumberedInTx(tx, {
        tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId,
      }, input.collateralId);
    }
    const terms = await readApprovedNidhiLendingTermsInTx(
      tx,
      actor.tenantId,
      actor.appType,
      input.collateralClass,
      startDate,
    );
    const highestDepositRatePct = await readAuthoritativeHighestDepositRate(
      tx,
      actor.tenantId,
      actor.appType,
      startDate,
    );
    const activeLoans = await tx.loan.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        customerId: input.customerId,
        status: { in: v2 ? ['sanctioned', 'active', 'overdue', 'npa'] : ['sanctioned', 'active', 'overdue'] },
        deletedAt: null,
      },
      select: { principal: true, outstandingPrincipal: true },
    });
    const existingExposure = activeLoans.reduce(
      (sum, l) => sum.plus(l.outstandingPrincipal ?? l.principal),
      new Prisma.Decimal(0),
    );

    let assessedValue = '0.00';
    let valuationAgeDays = 0;
    let fdMaturityDate: Date | null = null;
    if (!input.collateralId) throw new Error('NIDHI_COLLATERAL_REQUIRED');
    const packet = await readLoanSecurity(tx, actor, { ...input, collateralId: input.collateralId }, startDate);
    if (packet) {
      assessedValue = packet.valuation.grossMarketValue.toFixed(2);
      valuationAgeDays = Math.floor((startDate.getTime() - packet.valuation.valuationDate.getTime()) / 86_400_000);
      if (new Prisma.Decimal(input.requestedPrincipal).gt(packet.record.maxLoanable)) throw new Error('NIDHI_LTV_EXCEEDED');
    } else if (input.collateralClass === 'FD_LIEN') {
      if (!evidence.deposit) throw new Error('NIDHI_FD_EVIDENCE_REQUIRED');
      assessedValue = evidence.deposit.postedPrincipal;
      fdMaturityDate = new Date(`${evidence.deposit.maturityDate}T00:00:00.000Z`);
    } else if (input.collateralClass === 'GOLD') {
      if (!input.collateralId) throw new Error('NIDHI_COLLATERAL_RECORD_REQUIRED');
      const gold = await tx.goldLoanCollateral.findFirst({
        where: { id: input.collateralId, tenantId: actor.tenantId, branchId: actor.branchId, customerId: input.customerId },
        select: { assessedValue: true, valuationDate: true, releaseStatus: true },
      });
      if (!gold?.assessedValue || gold.releaseStatus !== 'pledged') throw new Error('NIDHI_GOLD_COLLATERAL_NOT_FOUND');
      assessedValue = gold.assessedValue.toFixed(2);
      valuationAgeDays = gold.valuationDate
        ? Math.floor((startDate.getTime() - gold.valuationDate.getTime()) / 86_400_000)
        : 999;
    } else {
      if (!input.collateralId) throw new Error('NIDHI_COLLATERAL_RECORD_REQUIRED');
      const prop = await tx.propertyCollateral.findFirst({
        where: { id: input.collateralId, tenantId: actor.tenantId, branchId: actor.branchId, customerId: input.customerId },
        select: { marketValue: true, valuationDate: true, mortgageStatus: true },
      });
      if (!prop?.marketValue || prop.mortgageStatus !== 'mortgaged') throw new Error('NIDHI_PROPERTY_COLLATERAL_NOT_FOUND');
      assessedValue = prop.marketValue.toFixed(2);
      valuationAgeDays = prop.valuationDate
        ? Math.floor((startDate.getTime() - prop.valuationDate.getTime()) / 86_400_000)
        : 999;
    }

    if (v2 && (terms.id !== v2.contract.lendingTermsId ||
        new Prisma.Decimal(input.requestedPrincipal).times(100).gt(new Prisma.Decimal(assessedValue).times(v2.maxLtvPct)))) {
      throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
    }
    const loanMaturityDate = v2 ? depositCalendarDay(v2.projection.schedule.at(-1)!.dueDate) : new Date(
      Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + input.tenureMonths, startDate.getUTCDate()),
    );
    const policyResult = validateNidhiSecuredLoanPolicy({
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      memberStatus: 'approved',
      isFirstNamedJointHolder: true,
      collateralClass: input.collateralClass,
      assessedValue,
      requestedPrincipal: input.requestedPrincipal,
      tenureMonths: input.tenureMonths,
      annualRatePct,
      highestDepositRatePct: v2 ? Number(v2.contract.highestRate) : highestDepositRatePct,
      existingMemberExposure: existingExposure.toFixed(2),
      memberExposureCap: terms.memberExposureCap.toFixed(2),
      maxLtvPct: Number(terms.maxLtvPct),
      maxTenureMonths: terms.maxTenureMonths,
      maxRateSpreadPct: Number(terms.maxRateSpreadPct),
      valuationAgeDays,
      maxValuationAgeDays: terms.maxValuationAgeDays,
      fdMaturityDate,
      loanMaturityDate,
    });

    const review = await evaluateStatutoryComplianceInTx(tx, actor, {
      command: 'sanctionSecuredLoan', stage: 'PREVIEW', subjectRef: input.customerId, targetKind: 'sanctionLoan',
      targetPayload: { customerId: input.customerId, collateralId: input.collateralId, collateralClass: input.collateralClass,
        requestedPrincipal: input.requestedPrincipal, tenureMonths: input.tenureMonths, annualRatePct,
        valueDate: formatBusinessDate(startDate), ...(v2 ? { v2: { schemeVersionId: v2.contract.schemeVersionId } } : {}) },
    });
    const limit = auditedLoanLimit(review.facts.company);
    const exposure = review.facts.subject.existingMemberLoanExposure;
    const statutoryRemaining = limit && exposure !== null
      ? Prisma.Decimal.max(0, new Prisma.Decimal(formatPaise(limit.effectiveTierCap)).minus(exposure)) : null;
    const schedule = v2.projection.schedule;
    const totalPayablePaise = schedule.reduce((acc, row) => acc + parsePaise(row.totalDue), BigInt(0));
    const quoteHash = createHash('sha256')
      .update(JSON.stringify({
        customerId: input.customerId,
        collateralClass: input.collateralClass,
        collateralId: input.collateralId ?? null,
        lendingTermsId: terms.id,
        policyVersionId: terms.policyVersionId,
        schedule,
      }))
      .digest('hex');

    return {
      memberNumber: evidence.memberNumber,
      lendingTermsId: terms.id,
      policyVersionId: terms.policyVersionId,
      maxEligibleAmount: Prisma.Decimal.min(policyResult.maxEligibleAmount,
        ...(statutoryRemaining ? [statutoryRemaining] : []),
        packet?.record.maxLoanable ?? policyResult.maxEligibleAmount,
        ...(v2 ? [v2.maxPrincipal, new Prisma.Decimal(assessedValue).times(v2.maxLtvPct).div(100)] : []),
      ).toFixed(2, Prisma.Decimal.ROUND_DOWN),
      assessedValue, existingMemberExposure: existingExposure.toFixed(2),
      statutoryRemaining: statutoryRemaining?.toFixed(2) ?? null,
      eligibilityReviewRequired: !statutoryRemaining || review.overallDisposition !== 'ALLOW',
      memberExposureCap: terms.memberExposureCap.toFixed(2),
      ltvPct: policyResult.ltvPct,
      maxAllowedRatePct: policyResult.maxAllowedRatePct,
      totalPayable: formatPaise(totalPayablePaise),
      quoteHash: v2?.quoteHash ?? quoteHash,
      ...(v2 ? { schemeVersionId: v2.contract.schemeVersionId, annualRatePct: v2.contract.annualRatePct,
        slabIllustration: v2.slabIllustration ?? null } : {}),
      schedule,
      executionAllowed: false as const,
    };
  });
}

/**
 * Integrates secured loan funding directly with Developer 1's atomic Nidhi sandbox ledger.
 * Builds the `loan_funded` posting plan, verifies policy intent, and posts in `tx`.
 */
export function buildNidhiLoanFundingDraft(
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    sourceRef: string;
    sequence: number;
    businessDate: string;
    loanId: string;
    principal: string;
  },
) {
  const plan = planNidhiPosting('loan_funded', { principal: input.principal });
  const draft = {
    sourceRef: input.sourceRef,
    sequence: input.sequence,
    businessDate: input.businessDate,
    kind: 'loan_funded' as const,
    subjectRef: input.loanId,
    components: { principal: input.principal },
  };
  const intentReference = nidhiPostingIntentRef(actor, matrix, draft);
  return { plan, draft, intentReference };
}

export async function postNidhiLoanFundingInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    sourceRef: string;
    sequence: number;
    businessDate: string;
    decisionId: string;
    settlementLineId: string;
    loanId: string;
    principal: string;
  },
  allowV2 = false,
) {
  return postNidhiSandboxEventInTx(tx, actor, matrix, {
    sourceRef: input.sourceRef,
    sequence: input.sequence,
    businessDate: input.businessDate,
    decisionId: input.decisionId,
    settlementLineId: input.settlementLineId,
    kind: 'loan_funded',
    subjectRef: input.loanId,
    components: { principal: input.principal },
  }, { allowV2LoanOperation: allowV2 });
}

export interface NidhiLoanSanctionInput {
  loanCode: string;
  customerId: string;
  collateralClass: NidhiCollateralClass;
  collateralId: string;
  requestedPrincipal: string;
  tenureMonths: number;
  annualRatePct: number;
  startDate: Date;
  lendingTermsId: string;
  policyVersionId: string;
  decisionId: string;
  v2?: LoanV2Acceptance;
}

function hasCompleteV2OriginationReview(evaluation: Awaited<ReturnType<typeof evaluateStatutoryComplianceInTx>>) {
  const covered = new Set(evaluation.clauseResults.map(result => result.clauseCode));
  return STARTER_STATUTORY_CLAUSES.filter(clause => clause.commands.includes(evaluation.command))
    .every(clause => covered.has(clause.clauseCode));
}

export function buildNidhiLoanSanctionIntent(
  actor: NidhiPolicyActor,
  input: Omit<NidhiLoanSanctionInput, 'decisionId'>,
) {
  return nidhiApprovalIntentRef(actor, 'sanctionSecuredLoan', input.loanCode, [
    input.customerId,
    input.collateralClass,
    input.collateralId,
    input.requestedPrincipal,
    input.tenureMonths,
    input.annualRatePct,
    input.startDate.toISOString().slice(0, 10),
    input.lendingTermsId,
    input.policyVersionId,
    ...(input.v2 ? ['LOAN_V2', input.v2.schemeVersionId, input.v2.expectedQuoteHash] : []),
  ]);
}

export function buildNidhiLoanFundingApprovalIntent(
  actor: NidhiPolicyActor,
  input: {
    loanId: string;
    loanCode: string;
    principal: string;
    collateralClass: string;
    collateralId: string;
    sanctionDecisionId: string;
    settlementLineId: string;
    businessDate: string;
    contractHash?: string;
  },
) {
  return nidhiApprovalIntentRef(actor, 'fundSecuredLoan', input.loanId, [
    input.loanCode,
    input.principal,
    input.collateralClass,
    input.collateralId,
    input.sanctionDecisionId,
    input.settlementLineId,
    input.businessDate,
    ...(input.contractHash ? ['LOAN_V2', input.contractHash] : []),
  ]);
}

export function buildNidhiLoanClosureIntent(
  actor: NidhiPolicyActor,
  input: {
    loanId: string;
    loanCode: string;
    collateralClass: string;
    collateralId: string;
    fundingEventId: string;
    releasedById: string;
  },
) {
  return nidhiApprovalIntentRef(actor, 'recoverLoan', input.loanId, [
    input.loanCode,
    input.collateralClass,
    input.collateralId,
    input.fundingEventId,
    input.releasedById,
  ]);
}

export async function sanctionNidhiSecuredLoanInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  input: NidhiLoanSanctionInput,
) {
  if (!input.v2) {
    throw new Error('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED');
  }
  await lockSandboxLedger(tx, actor, 'check');
  const { tenantId, appType, branchId } = actor;
  const scope = { tenantId, appType, branchId };

  const existing = await tx.loan.findFirst({
    where: { tenantId, appType, loanCode: input.loanCode, deletedAt: null },
    include: { instalments: { orderBy: { instalmentNo: 'asc' } } },
  });
  const intentRef = buildNidhiLoanSanctionIntent(actor, input);
  if (existing) {
    const existingSecured = await tx.nidhiSecuredLoan.findFirst({
      where: { loanId: existing.id, ...scope },
      include: { lendingTerms: { select: { policyVersionId: true } } },
    });
    if (
      existing.branchId !== branchId ||
      existing.customerId !== input.customerId ||
      existing.status !== 'sanctioned' ||
      !existing.principal.eq(input.requestedPrincipal) ||
      existing.tenure !== input.tenureMonths ||
      (!input.v2 && !existing.interestRate?.eq(input.annualRatePct)) ||
      existing.startDate.toISOString().slice(0, 10) !== input.startDate.toISOString().slice(0, 10) ||
      !existingSecured ||
      existingSecured.collateralClass !== input.collateralClass ||
      existingSecured.collateralId !== input.collateralId ||
      existingSecured.lendingTermsId !== input.lendingTermsId ||
      existingSecured.lendingTerms.policyVersionId !== input.policyVersionId ||
      existingSecured.sanctionDecisionId !== input.decisionId ||
      (input.v2
        ? existingSecured.schemeVersionId !== input.v2.schemeVersionId || existingSecured.quoteHash !== input.v2.expectedQuoteHash ||
          !new Prisma.Decimal(readV2LoanContract(scope, existingSecured).contract.annualRatePct).eq(input.annualRatePct)
        : existingSecured.schemeVersionId !== null)
    ) {
      throw new Error('NIDHI_LOAN_SANCTION_CONFLICT');
    }
    await requireNidhiSandboxDecision(tx, actor, input.decisionId, input.loanCode, 'sanctionSecuredLoan', intentRef);
    return existing;
  }

  const makerId = await requireNidhiSandboxDecision(tx, actor, input.decisionId, input.loanCode, 'sanctionSecuredLoan', intentRef);
  const v2 = await quoteV2LoanContractInTx(tx, actor, {
    ...input, schemeVersionId: input.v2.schemeVersionId, principal: input.requestedPrincipal,
    startDate: input.startDate.toISOString().slice(0, 10),
  });
  if (v2.quoteHash !== input.v2.expectedQuoteHash || v2.contract.lendingTermsId !== input.lendingTermsId ||
      v2.contract.policyVersionId !== input.policyVersionId || !new Prisma.Decimal(v2.contract.annualRatePct).eq(input.annualRatePct)) {
    throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
  }

  const profile = await tx.nidhiMemberProfile.findFirst({
    where: { ...scope, customerId: input.customerId },
    select: { id: true },
  });
  if (!profile) throw new Error('NIDHI_APPROVED_MEMBER_REQUIRED');
  await lockNidhiMemberAndDeposits(
    tx,
    scope,
    profile.id,
    input.collateralClass === 'FD_LIEN' ? [input.collateralId] : [],
  );
  const member = await requireNidhiMember(tx, actor, profile.id);
  await requireCurrentOnboardingKyc(tx, actor, member.customerId);

  const terms = await readApprovedNidhiLendingTermsInTx(
    tx,
    tenantId,
    appType,
    input.collateralClass,
    depositCalendarDay(formatBusinessDate(input.startDate)),
  );
  if (terms.id !== input.lendingTermsId || terms.policyVersionId !== input.policyVersionId) {
    throw new Error('NIDHI_LENDING_TERMS_MISMATCH');
  }

  const activeLoans = await tx.loan.findMany({
    where: {
      tenantId,
      appType,
      customerId: input.customerId,
      status: { in: v2 ? ['sanctioned', 'active', 'overdue', 'npa'] : ['sanctioned', 'active', 'overdue'] },
      deletedAt: null,
    },
    select: { id: true, principal: true, outstandingPrincipal: true },
  });
  const existingExposure = activeLoans.reduce(
    (sum, l) => sum.plus(l.outstandingPrincipal ?? l.principal),
    new Prisma.Decimal(0),
  );

  const today = depositCalendarDay(formatBusinessDate(input.startDate));
  const derivedMaxDepositRate = await readAuthoritativeHighestDepositRate(tx, tenantId, appType, today);

  let assessedValue = '0.00';
  let valuationAgeDays = 0;
  let fdMaturityDate: Date | null = null;
  let depositAccountId: string | null = null;
  let goldCollateralId: string | null = null;
  let propertyCollateralId: string | null = null;
  let isFirstNamedJointHolder = true;
  await requireNoBorrowerDefault(tx, actor, input.customerId);
  const packet = await readLoanSecurity(tx, actor, input, today);
  if (packet) {
    assessedValue = packet.valuation.grossMarketValue.toFixed(2);
    valuationAgeDays = Math.floor((today.getTime() - packet.valuation.valuationDate.getTime()) / 86_400_000);
    if (new Prisma.Decimal(input.requestedPrincipal).gt(packet.record.maxLoanable)) throw new Error('NIDHI_LTV_EXCEEDED');
    if (input.collateralClass === 'GOLD') goldCollateralId = packet.valuation.id;
    else propertyCollateralId = packet.valuation.id;
  } else if (input.collateralClass === 'FD_LIEN') {
    await assertNidhiDepositUnencumberedInTx(tx, scope, input.collateralId);
    const fd = await scopedDepositAccount(tx, actor, input.collateralId);
    if (fd.kind !== 'FD' || fd.status !== 'active' || fd.openedOn > today || fd.maturityDate <= today) {
      throw new Error('NIDHI_FD_EVIDENCE_REQUIRED');
    }
    isFirstNamedJointHolder = await resolveFirstNamedJointHolderInTx(
      tx,
      scope,
      fd.id,
      fd.memberProfileId,
      member.id,
    );
    const { quote } = contractedDepositQuote(fd);
    const funding = await tx.nidhiDepositContribution.aggregate({
      where: {
        ...scope,
        accountId: fd.id,
        valueDate: { lte: today },
        event: { ...scope, businessDate: { lte: today }, reversal: { is: null } },
      },
      _sum: { amount: true },
    });
    if (!funding._sum.amount?.eq(fd.contractedAmount)) throw new Error('NIDHI_FD_EVIDENCE_REQUIRED');
    const existingLien = await tx.nidhiSecuredLoan.findFirst({
      where: { ...scope, depositAccountId: fd.id, collateralReleaseStatus: { not: 'RELEASED' } },
      select: { id: true },
    });
    if (existingLien) throw new Error('NIDHI_FD_ALREADY_LIENED_CONCURRENT_PLEDGE');
    assessedValue = funding._sum.amount.toFixed(2);
    fdMaturityDate = new Date(`${quote.maturityDate}T00:00:00.000Z`);
    depositAccountId = fd.id;
  } else if (input.collateralClass === 'GOLD') {
    const gold = await tx.goldLoanCollateral.findFirst({
      where: { id: input.collateralId, tenantId, branchId, customerId: input.customerId },
      select: { id: true, assessedValue: true, valuationDate: true, releaseStatus: true },
    });
    if (!gold?.assessedValue || gold.releaseStatus !== 'pledged') {
      throw new Error('NIDHI_GOLD_COLLATERAL_NOT_FOUND');
    }
    const existingGoldLock = await tx.nidhiSecuredLoan.findFirst({
      where: { ...scope, goldCollateralId: gold.id, collateralReleaseStatus: { not: 'RELEASED' } },
      select: { id: true },
    });
    if (existingGoldLock) throw new Error('NIDHI_COLLATERAL_ALREADY_ENCUMBERED');
    assessedValue = gold.assessedValue.toFixed(2);
    valuationAgeDays = gold.valuationDate
      ? Math.floor((input.startDate.getTime() - gold.valuationDate.getTime()) / 86_400_000)
      : 999;
    goldCollateralId = gold.id;
  } else {
    const prop = await tx.propertyCollateral.findFirst({
      where: { id: input.collateralId, tenantId, branchId, customerId: input.customerId },
      select: { id: true, marketValue: true, valuationDate: true, mortgageStatus: true },
    });
    if (!prop?.marketValue || prop.mortgageStatus !== 'mortgaged') {
      throw new Error('NIDHI_PROPERTY_COLLATERAL_NOT_FOUND');
    }
    const existingPropLock = await tx.nidhiSecuredLoan.findFirst({
      where: { ...scope, propertyCollateralId: prop.id, collateralReleaseStatus: { not: 'RELEASED' } },
      select: { id: true },
    });
    if (existingPropLock) throw new Error('NIDHI_COLLATERAL_ALREADY_ENCUMBERED');
    assessedValue = prop.marketValue.toFixed(2);
    valuationAgeDays = prop.valuationDate
      ? Math.floor((input.startDate.getTime() - prop.valuationDate.getTime()) / 86_400_000)
      : 999;
    propertyCollateralId = prop.id;
  }

  if (v2 && (valuationAgeDays < 0 ||
      new Prisma.Decimal(input.requestedPrincipal).times(100).gt(new Prisma.Decimal(assessedValue).times(v2.maxLtvPct)))) {
    throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
  }
  const loanMaturityDate = v2 ? depositCalendarDay(v2.projection.schedule.at(-1)!.dueDate) : new Date(
    Date.UTC(input.startDate.getUTCFullYear(), input.startDate.getUTCMonth() + input.tenureMonths, input.startDate.getUTCDate()),
  );

  const skipRule16RateCap = Boolean(
    v2 &&
      v2.contract.terms.rateSlabs?.policyMode === 'CLIENT_CUSTOM_SLAB' &&
      (v2.contract.slabOverrideId || 'mode' in v2.contract.regulatoryEvidence),
  );
  validateNidhiSecuredLoanPolicy({
    tenantId,
    appType,
    branchId,
    memberStatus: member.membershipStatus,
    isFirstNamedJointHolder: terms.requireFirstNamedJointHolder ? isFirstNamedJointHolder : true,
    collateralClass: input.collateralClass,
    assessedValue,
    requestedPrincipal: input.requestedPrincipal,
    tenureMonths: input.tenureMonths,
    annualRatePct: input.annualRatePct,
    highestDepositRatePct: v2 ? Number(v2.contract.highestRate) : derivedMaxDepositRate,
    existingMemberExposure: existingExposure.toFixed(2),
    memberExposureCap: terms.memberExposureCap.toFixed(2),
    maxLtvPct: Number(terms.maxLtvPct),
    maxTenureMonths: terms.maxTenureMonths,
    maxRateSpreadPct: Number(terms.maxRateSpreadPct),
    valuationAgeDays,
    maxValuationAgeDays: terms.maxValuationAgeDays,
    fdMaturityDate,
    loanMaturityDate,
    fdAlreadyLiened: false,
    skipRule16RateCap,
  });

  const [appProfile, opSetting] = await Promise.all([
    tx.nidhiCompanyApplicabilityProfile.findFirst({
      where: { tenantId, appType, approvedAt: { not: null } },
      select: { id: true },
    }),
    tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId, key: 'nidhi_company_operating_status' } },
      select: { value: true },
    }),
  ]);
  if (opSetting?.value) {
    let opStatus: string = opSetting.value;
    try {
      const parsed = JSON.parse(opSetting.value) as { status?: string };
      opStatus = parsed.status ?? opSetting.value;
    } catch { /* raw string */ }
    if (opStatus === 'SUSPENDED' || opStatus === 'RESTRICTED_SERVICING_ONLY') {
      throw new Error('NIDHI_COMPANY_SUSPENDED_NO_NEW_BUSINESS');
    }
  }
  let sanctionStatEval: Awaited<ReturnType<typeof evaluateStatutoryComplianceInTx>> | null = null;
  if (appProfile) {
    sanctionStatEval = await evaluateStatutoryComplianceInTx(tx, actor, {
      command: 'sanctionSecuredLoan',
      subjectRef: input.loanCode,
      stage: 'EXECUTE',
      targetKind: 'sanctionLoan',
      targetPayload: {
        memberProfileId: member.id,
        collateralClass: input.collateralClass,
        collateralId: input.collateralId,
        requestedPrincipal: input.requestedPrincipal,
        tenureMonths: input.tenureMonths,
        annualRatePct: v2 ? new Prisma.Decimal(v2.contract.annualRatePct).toFixed(2) : input.annualRatePct,
        valueDate: formatBusinessDate(input.startDate),
        ...(v2 ? { v2: input.v2 } : {}),
      },
      existingObligation: false,
    });
    if (sanctionStatEval.overallDisposition === 'FAIL' || (v2 &&
        (sanctionStatEval.overallDisposition !== 'ALLOW' || !hasCompleteV2OriginationReview(sanctionStatEval)))) {
      const capFail = sanctionStatEval.clauseResults.some((c) => c.status === 'FAIL' && c.clauseCode === 'WP29-CLAUSE-E-02');
      const propFail = sanctionStatEval.clauseResults.some((c) => c.status === 'FAIL' && c.clauseCode === 'WP29-CLAUSE-E-04');
      const rateFail = sanctionStatEval.clauseResults.some((c) => c.status === 'FAIL' && c.clauseCode === 'WP29-CLAUSE-E-06');
      throw new Error(
        capFail
          ? 'NIDHI_STATUTORY_LOAN_CAP_EXCEEDED'
          : propFail
            ? 'NIDHI_STATUTORY_PROPERTY_CONCENTRATION_EXCEEDED'
            : rateFail
              ? 'NIDHI_STATUTORY_RATE_CAP_EXCEEDED'
              : 'NIDHI_WORKFLOW_COMPLIANCE_BLOCKED',
      );
    }
  }

  if (!sanctionStatEval) throw new Error('NIDHI_LOAN_RATE_EVIDENCE_REQUIRED');
  const schedule = v2.projection.schedule;
  const totalPayablePaise = schedule.reduce((acc, row) => acc + parsePaise(row.totalDue), BigInt(0));
  const quoteHash = v2.quoteHash;
  await requireNidhiBranchAuthority(tx, actor, {
    action: 'loan_sanction', subject: input.loanCode, intent: intentRef, requesterId: makerId,
    amount: new Prisma.Decimal(input.requestedPrincipal), cash: new Prisma.Decimal(0),
  });

  const createdLoan = await tx.loan.create({
    data: {
      tenantId,
      appType,
      branchId,
      customerId: input.customerId,
      loanCode: input.loanCode,
      loanType: input.collateralClass === 'GOLD' ? 'gold' : input.collateralClass === 'PROPERTY' ? 'property' : 'fd_lien',
      isSecured: true,
      principal: input.requestedPrincipal,
      outstandingPrincipal: input.requestedPrincipal,
      deduction: '0.00',
      disbursed: input.requestedPrincipal,
      frequency: v2 ? v2.contract.terms.repaymentFrequency.toLowerCase() : 'monthly',
      tenure: input.tenureMonths,
      startDate: input.startDate,
      endDate: loanMaturityDate,
      perInstalment: schedule[0]?.totalDue ?? input.requestedPrincipal,
      penaltyRate: '0.00',
      totalInstalments: schedule.length,
      totalPayable: formatPaise(totalPayablePaise),
      interestRate: String(input.annualRatePct),
      status: 'sanctioned',
      createdById: actor.userId,
      collateralDetails: JSON.stringify({
        collateralClass: input.collateralClass,
        collateralId: input.collateralId,
        depositAccountId,
        goldCollateralId,
        propertyCollateralId,
        quoteHash,
        lendingTermsId: terms.id,
        policyVersionId: terms.policyVersionId,
        lienStatus: 'RESERVED',
      }),
      instalments: {
        create: schedule.map((row) => ({
          instalmentNo: row.instalmentNo,
          dueDate: new Date(`${row.dueDate}T00:00:00.000Z`),
          dueAmount: row.totalDue,
          principalComponent: row.principalComponent,
          interestComponent: row.interestComponent,
          chargesComponent: '0.00',
          status: 'upcoming',
        })),
      },
    },
    include: { instalments: { orderBy: { instalmentNo: 'asc' } } },
  });

  if (packet) {
    const { record, valuation } = packet;
    const base = { id: valuation.id, tenantId, branchId, loanId: createdLoan.id, customerId: input.customerId,
      valuationDate: valuation.valuationDate, eligibleAmount: record.maxLoanable };
    if (record.collateralClass === 'GOLD') {
      const purity = record.metalType === 'SILVER' ? record.silverFineness : record.purityKarat;
      if (!record.grossWeightGrams || !record.netWeightGrams || !purity) throw new Error('NIDHI_COLLATERAL_REQUIRED');
      await tx.goldLoanCollateral.create({ data: { ...base, packetNo: record.barcode,
        grossWeightGrams: record.grossWeightGrams, netWeightGrams: record.netWeightGrams,
        purityKarat: record.metalType === 'SILVER' ? `${purity}‰` : String(purity), ornamentDescription: record.itemSummary,
        assessedValue, storageLocation: record.vaultLocation, releaseStatus: 'pledged' } });
    } else {
      if (!record.titleNumber) throw new Error('NIDHI_COLLATERAL_REQUIRED');
      await tx.propertyCollateral.create({ data: { ...base, registrationNo: record.titleNumber,
        marketValue: assessedValue, mortgageStatus: 'mortgaged' } });
    }
    await updateLoanPacket(tx, actor, record, createdLoan.id, 'PLEDGED');
  }

  await recordShareRestrictionSnapshotInTx(tx, actor, {
    memberProfileId: member.id,
    obligationType: 'LOAN',
    obligationId: createdLoan.id,
    inceptionDate: input.startDate,
    minimumShares: 0,
  });

  let reservationId: string | null = null;
  if (depositAccountId) {
    const reservation = await reserveNidhiDepositInTx(tx, actor, {
      accountId: depositAccountId,
      reservationType: 'PLEDGE_LIEN',
      referenceId: createdLoan.id,
      amount: input.requestedPrincipal,
      status: 'RESERVED',
    });
    reservationId = reservation.id;
  }

  await tx.nidhiSecuredLoan.create({
    data: {
      ...scope,
      loanId: createdLoan.id,
      memberProfileId: member.id,
      lendingTermsId: terms.id,
      collateralClass: input.collateralClass,
      collateralId: input.collateralId,
      depositAccountId,
      reservationId,
      goldCollateralId,
      propertyCollateralId,
      sanctionDecisionId: input.decisionId,
      collateralReleaseStatus: 'RESERVED',
      quoteHash,
      ...(v2 ? { schemeVersionId: v2.contract.schemeVersionId, v2Contract: v2.contract } : {}),
    },
  });

  await tx.auditLog.create({
    data: {
      tenantId,
      userId: actor.userId,
      action: 'nidhi_secured_loan_sanctioned',
      entityType: 'loan',
      entityId: createdLoan.id,
      newValue: JSON.stringify({
        loanCode: createdLoan.loanCode,
        collateralClass: input.collateralClass,
        collateralId: input.collateralId,
        principal: input.requestedPrincipal,
        sanctionDecisionId: input.decisionId,
        quoteHash,
      }),
    },
  });

  if (sanctionStatEval) {
    await persistEvaluationSnapshotInTx(tx, {
      actor,
      evaluation: sanctionStatEval,
      policyDecisionId: input.decisionId,
      payloadHash: quoteHash,
      stage: 'EXECUTE',
      subjectRef: createdLoan.id,
      makerId,
      checkerId: actor.userId,
    });
  }

  return createdLoan;
}

export async function fundNidhiSecuredLoanInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  matrix: NidhiPostingMatrix,
  input: {
    loanId: string;
    sourceRef: string;
    sequence: number;
    businessDate: string;
    fundingDecisionId: string;
    ledgerDecisionId: string;
    settlementLineId: string;
  },
) {
  await lockSandboxLedger(tx, actor, 'check');
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const loan = await tx.loan.findFirst({
    where: { id: input.loanId, ...scope, deletedAt: null },
  });
  if (!loan) throw new Error('NIDHI_LOAN_NOT_SANCTIONED');

  const securedLoan = await tx.nidhiSecuredLoan.findFirst({
    where: { loanId: loan.id, ...scope },
  });
  if (securedLoan?.schemeVersionId && securedLoan.fundingEventId) {
    const prior = await tx.nidhiFinancialEvent.findFirst({
      where: { ...scope, id: securedLoan.fundingEventId, subjectRef: loan.id, kind: 'loan_funded', sourceRef: input.sourceRef,
        sequence: input.sequence, businessDate: depositCalendarDay(input.businessDate), policyDecisionId: input.ledgerDecisionId,
        bankEvidenceId: input.settlementLineId, reversal: { is: null } },
    });
    if (!prior || securedLoan.fundingDecisionId !== input.fundingDecisionId) throw new Error('NIDHI_LOAN_FUNDING_CONFLICT');
    return { loan, event: prior };
  }
  if (loan.status !== 'sanctioned') throw new Error('NIDHI_LOAN_NOT_SANCTIONED');
  if (!securedLoan || securedLoan.collateralReleaseStatus !== 'RESERVED') {
    throw new Error('NIDHI_SECURED_LOAN_RECORD_INVALID');
  }
  const v2 = securedLoan.schemeVersionId ? readV2LoanContract(scope, securedLoan).contract : null;
  await requireNoBorrowerDefault(tx, actor, loan.customerId);
  const packet = await readLoanSecurity(tx, actor, { ...securedLoan, customerId: loan.customerId },
    depositCalendarDay(input.businessDate), loan.id);
  if (packet && loan.principal.gt(packet.record.maxLoanable)) throw new Error('NIDHI_LTV_EXCEEDED');
  if (v2) {
    await resolveV2LoanReceiptMatrix(tx, actor, matrix);
    if (v2.startDate !== input.businessDate || !loan.principal.eq(v2.principal) || loan.customerId !== v2.customerId) {
      throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
    }
    const refreshed = await quoteV2LoanContractInTx(tx, actor, v2, { existingSanction: true });
    if (refreshed.quoteHash !== securedLoan.quoteHash) throw new Error('NIDHI_LOAN_V2_CONTRACT_MISMATCH');
    const member = await requireNidhiMember(tx, actor, securedLoan.memberProfileId);
    await requireCurrentOnboardingKyc(tx, actor, member.customerId);
    const valuationDate = depositCalendarDay(input.businessDate);
    if (v2.collateralClass === 'FD_LIEN') {
      const reservation = await tx.nidhiDepositReservation.findFirst({
        where: { ...scope, id: securedLoan.reservationId ?? undefined, accountId: v2.collateralId, activeAccountId: v2.collateralId,
          reservationType: 'PLEDGE_LIEN', referenceId: loan.id, status: 'RESERVED', releasedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gte: valuationDate } }],
          account: { ...scope, kind: 'FD', status: 'active', memberProfileId: member.id,
            maturityDate: { gte: depositCalendarDay(refreshed.projection.schedule.at(-1)!.dueDate) } } },
        select: { id: true, account: { select: { contractedAmount: true } } },
      });
      if (!reservation || reservation.id !== securedLoan.reservationId || securedLoan.depositAccountId !== v2.collateralId) {
        throw new Error('NIDHI_DEPOSIT_LIEN_NOT_RESERVED');
      }
      const funding = await tx.nidhiDepositContribution.aggregate({
        where: { ...scope, accountId: v2.collateralId, valueDate: { lte: valuationDate },
          event: { ...scope, businessDate: { lte: valuationDate }, reversal: { is: null } } },
        _sum: { amount: true },
      });
      if (!funding._sum.amount?.eq(reservation.account.contractedAmount) ||
          loan.principal.times(100).gt(funding._sum.amount.times(refreshed.maxLtvPct))) {
        throw new Error('NIDHI_FD_EVIDENCE_REQUIRED');
      }
    } else {
      const collateralScope = { id: v2.collateralId, tenantId: scope.tenantId, branchId: scope.branchId, customerId: loan.customerId };
      const appraisal = v2.collateralClass === 'GOLD'
        ? await tx.goldLoanCollateral.findFirst({
          where: { ...collateralScope, releaseStatus: 'pledged' },
          select: { assessedValue: true, valuationDate: true },
        }).then(row => row && { value: row.assessedValue, date: row.valuationDate })
        : await tx.propertyCollateral.findFirst({
          where: { ...collateralScope, mortgageStatus: 'mortgaged' },
          select: { marketValue: true, valuationDate: true },
        }).then(row => row && { value: row.marketValue, date: row.valuationDate });
      const age = appraisal?.date ? Math.floor((valuationDate.getTime() - appraisal.date.getTime()) / 86_400_000) : null;
      if (!appraisal?.value || age === null || age < 0 || age > refreshed.maxValuationAgeDays ||
          loan.principal.times(100).gt(appraisal.value.times(refreshed.maxLtvPct))) {
        throw new Error('NIDHI_LOAN_SCHEME_RANGE_INVALID');
      }
    }
  }

  const fundingIntentRef = buildNidhiLoanFundingApprovalIntent(actor, {
    loanId: loan.id,
    loanCode: loan.loanCode,
    principal: loan.principal.toFixed(2),
    collateralClass: securedLoan.collateralClass,
    collateralId: securedLoan.collateralId,
    sanctionDecisionId: securedLoan.sanctionDecisionId,
    settlementLineId: input.settlementLineId,
    businessDate: input.businessDate,
    ...(v2 ? { contractHash: securedLoan.quoteHash } : {}),
  });
  await requireNidhiSandboxDecision(tx, actor, input.fundingDecisionId, loan.id, 'fundSecuredLoan', fundingIntentRef);

  const appProfile = await tx.nidhiCompanyApplicabilityProfile.findFirst({
    where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } },
    select: { id: true },
  });
  let fundStatEval: Awaited<ReturnType<typeof evaluateStatutoryComplianceInTx>> | null = null;
  if (appProfile) {
    fundStatEval = await evaluateStatutoryComplianceInTx(tx, actor, {
      command: 'fundSecuredLoan',
      subjectRef: loan.id,
      stage: 'EXECUTE',
      targetKind: 'fundLoanLedger',
      targetPayload: {
        loanId: loan.id,
        memberProfileId: securedLoan.memberProfileId,
        collateralClass: securedLoan.collateralClass,
        collateralId: securedLoan.collateralId,
        requestedPrincipal: '0.00', // Already included in sanctioned exposure
        tenureMonths: loan.tenure,
        annualRatePct: v2 ? new Prisma.Decimal(v2.annualRatePct).toFixed(2) : loan.interestRate?.toFixed(2) ?? null,
        valueDate: input.businessDate,
      },
      existingObligation: true,
    });
    if (fundStatEval.overallDisposition === 'FAIL' || (v2 &&
        (fundStatEval.overallDisposition !== 'ALLOW' || !hasCompleteV2OriginationReview(fundStatEval)))) {
      const capFail = fundStatEval.clauseResults.some((c) => c.status === 'FAIL' && c.clauseCode === 'WP29-CLAUSE-E-02');
      const propFail = fundStatEval.clauseResults.some((c) => c.status === 'FAIL' && c.clauseCode === 'WP29-CLAUSE-E-04');
      throw new Error(
        capFail
          ? 'NIDHI_STATUTORY_LOAN_CAP_EXCEEDED'
          : propFail
            ? 'NIDHI_STATUTORY_PROPERTY_CONCENTRATION_EXCEEDED'
            : 'NIDHI_WORKFLOW_COMPLIANCE_BLOCKED',
      );
    }
  }
  if (v2 && !fundStatEval) throw new Error('NIDHI_LOAN_RATE_EVIDENCE_REQUIRED');

  const { event } = await postNidhiLoanFundingInTx(tx, actor, matrix, {
    sourceRef: input.sourceRef,
    sequence: input.sequence,
    businessDate: input.businessDate,
    decisionId: input.ledgerDecisionId,
    settlementLineId: input.settlementLineId,
    loanId: loan.id,
    principal: loan.principal.toFixed(2),
  }, Boolean(v2));

  if (securedLoan.depositAccountId) {
    await activateNidhiDepositLienInTx(tx, actor, securedLoan.depositAccountId, loan.id);
  }

  await tx.nidhiSecuredLoan.update({
    where: { id: securedLoan.id },
    data: {
      fundingDecisionId: input.fundingDecisionId,
      fundingEventId: event.id,
      collateralReleaseStatus: 'ACTIVE',
    },
  });

  const existingDetails = loan.collateralDetails ? (JSON.parse(loan.collateralDetails) as Record<string, unknown>) : {};
  const updatedLoan = await tx.loan.update({
    where: { id: loan.id },
    data: {
      status: 'active',
      voucherRef: event.id,
      collateralDetails: JSON.stringify({ ...existingDetails, lienStatus: 'ACTIVE', fundingEventId: event.id }),
    },
  });

  if (fundStatEval) {
    await persistEvaluationSnapshotInTx(tx, {
      actor,
      evaluation: fundStatEval,
      policyDecisionId: input.fundingDecisionId,
      financialEventId: event.id,
      payloadHash: securedLoan.quoteHash,
      stage: 'EXECUTE',
      subjectRef: loan.id,
      checkerId: actor.userId,
    });
  }

  await tx.auditLog.create({
    data: {
      tenantId: actor.tenantId,
      userId: actor.userId,
      action: 'nidhi_secured_loan_funded',
      entityType: 'loan',
      entityId: loan.id,
      oldValue: loan.status,
      newValue: JSON.stringify({
        loanCode: loan.loanCode,
        fundingDecisionId: input.fundingDecisionId,
        fundingEventId: event.id,
        settlementLineId: input.settlementLineId,
      }),
    },
  });
  return { loan: updatedLoan, event };
}

export function classifyNidhiLoanNpa(input: {
  daysOverdue: number;
  monthsInNpa?: number;
  outstandingPrincipal: string;
  isSecured: boolean;
}) {
  const principalPaise = parsePaise(input.outstandingPrincipal);
  if (principalPaise === BigInt(0)) {
    return { bucket: 'STANDARD', ratePct: '0.00', provisionAmount: '0.00' };
  }
  if (input.daysOverdue <= 90) {
    const prov = divRoundHalfUp(principalPaise * BigInt(40), BigInt(10000));
    return { bucket: input.daysOverdue === 0 ? 'STANDARD' : 'SMA', ratePct: '0.40', provisionAmount: formatPaise(prov) };
  }
  const m = input.monthsInNpa ?? 0;
  let bucket = 'SUB_STANDARD';
  let rateBps = BigInt(1500);
  if (m >= 36) {
    bucket = 'DOUBTFUL_D3';
    rateBps = BigInt(10000);
  } else if (m >= 24) {
    bucket = 'DOUBTFUL_D2';
    rateBps = input.isSecured ? BigInt(4000) : BigInt(10000);
  } else if (m >= 12) {
    bucket = 'DOUBTFUL_D1';
    rateBps = input.isSecured ? BigInt(2500) : BigInt(10000);
  }
  const prov = divRoundHalfUp(principalPaise * rateBps, BigInt(10000));
  return { bucket, ratePct: formatPaise(rateBps), provisionAmount: formatPaise(prov) };
}

export async function settleNidhiSecuredLoanInTx(
  tx: Prisma.TransactionClient,
  actor: NidhiPolicyActor,
  input: { loanId: string; closureDecisionId: string; releasedById: string },
) {
  await lockSandboxLedger(tx, actor, 'check');
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const loan = await tx.loan.findFirst({
    where: { id: input.loanId, ...scope, deletedAt: null },
    include: { instalments: true },
  });
  if (!loan) {
    throw new Error('NIDHI_LOAN_NOT_ACTIVE_FOR_SETTLEMENT');
  }
  await tx.$queryRaw`SELECT id FROM loans WHERE id = ${loan.id} FOR UPDATE`;

  const securedLoan = await tx.nidhiSecuredLoan.findFirst({
    where: { loanId: loan.id, ...scope },
  });

  const v2Payoff = securedLoan?.schemeVersionId && loan.status === 'closed' && ['foreclosed', 'matured'].includes(loan.closureType ?? '') &&
    securedLoan.closureEventId && securedLoan.collateralReleaseStatus === 'ACTIVE';
  if (v2Payoff && !await tx.nidhiFinancialEvent.findFirst({
    where: {
      ...scope,
      id: securedLoan!.closureEventId!,
      subjectRef: loan.id,
      reversal: { is: null },
      OR: [
        { kind: { in: [...ALL_V2_BANK_RECEIPT_KINDS] }, bankEvidenceId: { not: null } },
        { kind: { in: [...ALL_V2_CASH_RECEIPT_KINDS] } },
      ],
    },
    select: { id: true },
  })) throw new Error('NIDHI_LOAN_V2_RECONCILIATION_REQUIRED');

  if (loan.status === 'closed' && !v2Payoff) {
    if (
      !securedLoan ||
      securedLoan.collateralReleaseStatus !== 'RELEASED' ||
      securedLoan.closureDecisionId !== input.closureDecisionId ||
      securedLoan.releasedById !== input.releasedById ||
      !securedLoan.fundingEventId
    ) {
      throw new Error('NIDHI_LOAN_CLOSURE_CONFLICT');
    }
    const replayIntentRef = buildNidhiLoanClosureIntent(actor, {
      loanId: loan.id,
      loanCode: loan.loanCode,
      collateralClass: securedLoan.collateralClass,
      collateralId: securedLoan.collateralId,
      fundingEventId: securedLoan.fundingEventId,
      releasedById: input.releasedById,
    });
    await requireNidhiSandboxDecision(tx, actor, input.closureDecisionId, loan.id, 'recoverLoan', replayIntentRef);
    return loan;
  }

  if (!v2Payoff && !['active', 'overdue'].includes(loan.status)) {
    throw new Error('NIDHI_LOAN_NOT_ACTIVE_FOR_SETTLEMENT');
  }
  if (securedLoan?.schemeVersionId && !v2Payoff) throw new Error('NIDHI_LOAN_V2_SERVICING_REQUIRED');
  if ((loan.outstandingPrincipal ?? loan.principal).gt(0)) {
    throw new Error('NIDHI_LOAN_OUTSTANDING_PRINCIPAL_REMAINS');
  }

  const unpaid = loan.instalments.some(
    (i) => (i.status !== 'paid' && i.status !== 'waived') || i.receivedAmount.lt(i.dueAmount),
  );
  if (unpaid && !v2Payoff) throw new Error('NIDHI_LOAN_UNPAID_INSTALMENTS_REMAIN');

  const unpaidPenalties = await tx.penalty.count({
    where: {
      loanId: loan.id,
      loan: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      status: { notIn: ['paid', 'waived'] },
    },
  });
  if (unpaidPenalties > 0) throw new Error('NIDHI_LOAN_UNPAID_PENALTIES_REMAIN');

  const openV2Charges = tx.nidhiLoanChargeObligation
    ? await tx.nidhiLoanChargeObligation.count({
        where: { ...scope, loanId: loan.id, status: { in: ['ASSESSED', 'PARTIAL'] } },
      })
    : 0;
  if (openV2Charges > 0) throw new Error('NIDHI_LOAN_UNPAID_PENALTIES_REMAIN');

  const unsettledCheques = await tx.nidhiChequeInstrument.count({
    where: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      targetType: 'LOAN',
      targetId: loan.id,
      status: { in: ['RECEIVED', 'PRESENTED'] },
    },
  });
  if (unsettledCheques > 0) throw new Error('NIDHI_LOAN_UNSETTLED_CHEQUES_REMAIN');

  if (!securedLoan || securedLoan.collateralReleaseStatus !== 'ACTIVE' || !securedLoan.fundingEventId) {
    throw new Error('NIDHI_COLLATERAL_RELEASE_STATE_INVALID');
  }

  const closureIntentRef = buildNidhiLoanClosureIntent(actor, {
    loanId: loan.id,
    loanCode: loan.loanCode,
    collateralClass: securedLoan.collateralClass,
    collateralId: securedLoan.collateralId,
    fundingEventId: securedLoan.fundingEventId,
    releasedById: input.releasedById,
  });
  await requireNidhiSandboxDecision(tx, actor, input.closureDecisionId, loan.id, 'recoverLoan', closureIntentRef);

  const releasedAt = new Date();
  const packet = await readLoanSecurity(tx, actor, { ...securedLoan, customerId: loan.customerId }, releasedAt, loan.id, true);
  if (packet) await updateLoanPacket(tx, actor, packet.record, loan.id, 'RELEASED');
  if (securedLoan.collateralClass === 'FD_LIEN' && securedLoan.depositAccountId) {
    await releaseNidhiDepositReservationInTx(tx, actor, {
      accountId: securedLoan.depositAccountId,
      reservationType: 'PLEDGE_LIEN',
      referenceId: loan.id,
      terminalStatus: 'RELEASED',
      releaseRef: `loan-release:${loan.id}`,
    });
  } else if (securedLoan.collateralClass === 'GOLD' && securedLoan.goldCollateralId) {
    const updatedGold = await tx.goldLoanCollateral.updateMany({
      where: { id: securedLoan.goldCollateralId, tenantId: actor.tenantId, branchId: actor.branchId, releaseStatus: 'pledged' },
      data: { releaseStatus: 'released', releasedAt },
    });
    if (updatedGold.count !== 1) throw new Error('NIDHI_COLLATERAL_RELEASE_STATE_INVALID');
  } else if (securedLoan.collateralClass === 'PROPERTY' && securedLoan.propertyCollateralId) {
    const updatedProp = await tx.propertyCollateral.updateMany({
      where: { id: securedLoan.propertyCollateralId, tenantId: actor.tenantId, branchId: actor.branchId, mortgageStatus: 'mortgaged' },
      data: { mortgageStatus: 'released', releasedAt, releasedBy: input.releasedById },
    });
    if (updatedProp.count !== 1) throw new Error('NIDHI_COLLATERAL_RELEASE_STATE_INVALID');
  } else {
    throw new Error('NIDHI_COLLATERAL_RELEASE_STATE_INVALID');
  }

  await tx.nidhiSecuredLoan.update({
    where: { id: securedLoan.id },
    data: {
      closureDecisionId: input.closureDecisionId,
      collateralReleaseStatus: 'RELEASED',
      releasedAt,
      releasedById: input.releasedById,
    },
  });

  const existingDetails = loan.collateralDetails ? (JSON.parse(loan.collateralDetails) as Record<string, unknown>) : {};
  const closedLoan = await tx.loan.update({
    where: { id: loan.id },
    data: {
      status: 'closed',
      closedAt: v2Payoff ? loan.closedAt : releasedAt,
      closureType: v2Payoff ? loan.closureType : 'settled',
      collateralDetails: JSON.stringify({ ...existingDetails, lienStatus: 'RELEASED', releasedAt: releasedAt.toISOString() }),
    },
  });

  await tx.auditLog.create({
    data: {
      tenantId: actor.tenantId,
      userId: actor.userId,
      action: 'nidhi_secured_loan_settled',
      entityType: 'loan',
      entityId: loan.id,
      oldValue: loan.status,
      newValue: JSON.stringify({
        loanCode: loan.loanCode,
        closureDecisionId: input.closureDecisionId,
        collateralClass: securedLoan.collateralClass,
        collateralId: securedLoan.collateralId,
        releasedById: input.releasedById,
      }),
    },
  });

  return closedLoan;
}

const foreclosureQuoteInputSchema = z.object({
  loanId: nidhiReference,
  asOfDate: z.iso.date(),
  accruedInterest: nidhiMoney.default('0.00'),
  permittedCharges: nidhiMoney.default('0.00'),
}).strict();

export async function quoteLoanForeclosure(
  actor: NidhiPolicyActor,
  input: z.input<typeof foreclosureQuoteInputSchema>,
) {
  const parsed = foreclosureQuoteInputSchema.parse(input);
  await assertLegacyLoanServicing(prisma, actor, parsed.loanId);
  const loan = await prisma.loan.findFirst({
    where: {
      id: parsed.loanId,
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
    },
    select: {
      id: true,
      loanCode: true,
      status: true,
      principal: true,
      outstandingPrincipal: true,
    },
  });
  if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');
  if (['closed', 'settled', 'written_off'].includes(loan.status)) {
    throw new Error('NIDHI_LOAN_ALREADY_CLOSED');
  }

  const quote = computeForeclosureQuote({
    outstandingPrincipal: (loan.outstandingPrincipal ?? loan.principal).toFixed(2),
    accruedInterest: parsed.accruedInterest,
    permittedCharges: parsed.permittedCharges,
    asOfDateIso: parsed.asOfDate,
  });

  return {
    loanId: loan.id,
    loanCode: loan.loanCode,
    ...quote,
  };
}

const foreclosureExecuteSchema = foreclosureQuoteInputSchema.extend({
  quoteHash: nidhiEvidenceHash,
  bankStatementLineId: nidhiReference.optional(),
  paymentMode: z.enum(['BANK_TRANSFER', 'CASH', 'INTERNAL_ADJUSTMENT']).default('BANK_TRANSFER'),
  evidenceHash: nidhiEvidenceHash.optional(),
}).strict();

export function executeLoanForeclosureQuote(
  actor: NidhiPolicyActor,
  input: z.input<typeof foreclosureExecuteSchema>,
) {
  const parsed = foreclosureExecuteSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    await assertLegacyLoanServicing(tx, actor, parsed.loanId);
    const loan = await tx.loan.findFirst({
      where: {
        id: parsed.loanId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
      },
    });
    if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');
    if (['closed', 'settled', 'written_off'].includes(loan.status)) {
      throw new Error('NIDHI_LOAN_ALREADY_CLOSED');
    }

    const quote = computeForeclosureQuote({
      outstandingPrincipal: (loan.outstandingPrincipal ?? loan.principal).toFixed(2),
      accruedInterest: parsed.accruedInterest,
      permittedCharges: parsed.permittedCharges,
      asOfDateIso: parsed.asOfDate,
    });
    if (quote.quoteHash !== parsed.quoteHash) {
      throw new Error('NIDHI_FORECLOSURE_QUOTE_MISMATCH');
    }

    const unpaidPenalties = await tx.penalty.count({
      where: {
        loanId: loan.id,
        loan: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
        status: { notIn: ['paid', 'waived'] },
      },
    });
    if (unpaidPenalties > 0) throw new Error('NIDHI_LOAN_UNPAID_PENALTIES_REMAIN');

    const unsettledCheques = await tx.nidhiChequeInstrument.count({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        targetType: 'LOAN',
        targetId: loan.id,
        status: { in: ['RECEIVED', 'PRESENTED'] },
      },
    });
    if (unsettledCheques > 0) throw new Error('NIDHI_LOAN_UNSETTLED_CHEQUES_REMAIN');

    const closedAt = new Date();
    const certificateHash = createHash('sha256')
      .update(JSON.stringify([loan.id, loan.loanCode, quote.quoteHash, closedAt.toISOString()]))
      .digest('hex');

    await tx.loan.update({
      where: { id: loan.id },
      data: {
        status: 'closed',
        closedAt,
        closureType: 'foreclosed',
        outstandingPrincipal: 0,
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_LOAN_FORECLOSURE_SETTLED',
        entityType: 'loan',
        entityId: loan.id,
        oldValue: loan.status,
        newValue: JSON.stringify({
          loanCode: loan.loanCode,
          ...quote,
          paymentMode: parsed.paymentMode,
          certificateHash,
        }),
      },
    });

    return {
      loanId: loan.id,
      loanCode: loan.loanCode,
      status: 'closed' as const,
      closureType: 'foreclosed' as const,
      ...quote,
      certificateHash,
    };
  });
}

export async function generateLoanClosureCertificate(actor: NidhiPolicyActor, loanId: string) {
  const cleanLoanId = nidhiReference.parse(loanId);
  const loan = await prisma.loan.findFirst({
    where: {
      id: cleanLoanId,
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
    },
  });
  if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');
  if (!['closed', 'settled'].includes(loan.status)) {
    throw new Error('NIDHI_LOAN_NOT_CLOSED');
  }

  const [customer, securedLoan] = await Promise.all([
    prisma.customer.findFirst({
      where: { id: loan.customerId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      select: { name: true, customerCode: true },
    }),
    prisma.nidhiSecuredLoan.findFirst({
      where: { loanId: loan.id, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      select: { collateralClass: true, collateralReleaseStatus: true },
    }),
  ]);

  const closedIso = (loan.closedAt ?? new Date()).toISOString();
  const payload = {
    loanId: loan.id,
    loanCode: loan.loanCode,
    customerName: customer?.name ?? '-',
    customerCode: customer?.customerCode ?? '-',
    closureType: loan.closureType ?? 'settled',
    closedAt: closedIso,
    collateralClass: securedLoan?.collateralClass ?? 'NONE',
    collateralReleaseStatus: securedLoan?.collateralReleaseStatus ?? 'N/A',
  };
  return {
    ...payload,
    certificateHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
  };
}

const loanWriteOffSchema = z.object({
  loanId: nidhiReference,
  reason: z.string().trim().min(5).max(500),
  boardResolutionRef: nidhiUpperRef,
  evidenceHash: nidhiEvidenceHash,
}).strict();

export function proposeLoanWriteOff(
  actor: NidhiPolicyActor,
  input: z.input<typeof loanWriteOffSchema>,
) {
  const parsed = loanWriteOffSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await assertLegacyLoanServicing(tx, actor, parsed.loanId);
    const loan = await tx.loan.findFirst({
      where: {
        id: parsed.loanId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
      },
      select: { id: true, status: true, principal: true, outstandingPrincipal: true },
    });
    if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');
    if (['closed', 'settled', 'written_off'].includes(loan.status)) {
      throw new Error('NIDHI_LOAN_ALREADY_CLOSED');
    }

    const remainingPrincipal = (loan.outstandingPrincipal ?? loan.principal).toFixed(2);
    return tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_loan_write_off',
        entityId: loan.id,
        amount: 0,
        approverRole: 'checker',
        requestedById: actor.userId,
        status: 'pending',
        reviewNote: JSON.stringify({ ...parsed, remainingPrincipal }),
      },
    });
  });
}

export function approveLoanWriteOff(actor: NidhiPolicyActor, approvalId: string) {
  const cleanId = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const approval = await tx.accountingApproval.findFirst({
      where: {
        id: cleanId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_loan_write_off',
        status: 'pending',
      },
    });
    if (!approval || !approval.reviewNote) throw new Error('NIDHI_APPROVAL_NOT_FOUND');
    if (approval.requestedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }

    const payload = JSON.parse(approval.reviewNote) as z.infer<typeof loanWriteOffSchema> & {
      remainingPrincipal: string;
    };
    await assertLegacyLoanServicing(tx, actor, payload.loanId);
    await requireNidhiBranchAuthority(tx, actor, {
      action: 'loan_write_off', subject: payload.loanId, intent: approval.reviewNote, requesterId: approval.requestedById,
      amount: new Prisma.Decimal(payload.remainingPrincipal), cash: new Prisma.Decimal(0),
    });
    const closedAt = new Date();
    await tx.loan.updateMany({
      where: { id: payload.loanId, tenantId: actor.tenantId, branchId: actor.branchId },
      data: {
        status: 'closed',
        closedAt,
        closureType: 'written_off',
      },
    });
    await tx.accountingApproval.update({
      where: { id: approval.id },
      data: {
        status: 'approved',
        approvedById: actor.userId,
        reviewedAt: closedAt,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_LOAN_WRITTEN_OFF',
        entityType: 'loan',
        entityId: payload.loanId,
        newValue: JSON.stringify(payload),
      },
    });
    return {
      loanId: payload.loanId,
      status: 'closed' as const,
      closureType: 'written_off' as const,
      boardResolutionRef: payload.boardResolutionRef,
      remainingPrincipal: payload.remainingPrincipal,
    };
  });
}
