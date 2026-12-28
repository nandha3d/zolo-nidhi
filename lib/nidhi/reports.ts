import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { isV2DepositSettlementKind, type NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { classifyNidhiLoanNpa } from '@/lib/nidhi/lending';
import { resolveNidhiAuthorityRoleInTx } from '@/lib/nidhi/authority';
import { readV2LoanContract } from '@/lib/nidhi/loanV2Contract';
import { readV2LoanEconomics } from '@/lib/nidhi/loanV2Servicing';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '@/lib/nidhi/policyStore';

export type NidhiReportCategory =
  | 'MEMBERS_AND_SHARES'
  | 'DEPOSITS'
  | 'SECURED_LOANS'
  | 'OPERATIONS_AND_TELLER'
  | 'STATUTORY_AND_GL';

export interface NidhiReportDefinition {
  code: string;
  category: NidhiReportCategory;
  basis: 'accrual' | 'cash';
  scope: 'branch' | 'company_authorized';
  maskedFields: string[];
  requiresCaCsSignoff: boolean;
}

export const NIDHI_REPORT_CATALOGUE: NidhiReportDefinition[] = [
  { code: 'MEMBER_REGISTER', category: 'MEMBERS_AND_SHARES', basis: 'accrual', scope: 'branch', maskedFields: ['pan', 'aadhaar', 'phone'], requiresCaCsSignoff: false },
  { code: 'SHARE_ALLOTMENT_AND_TRANSFER', category: 'MEMBERS_AND_SHARES', basis: 'accrual', scope: 'branch', maskedFields: ['pan'], requiresCaCsSignoff: true },
  { code: 'DIVIDEND_REGISTER', category: 'MEMBERS_AND_SHARES', basis: 'accrual', scope: 'company_authorized', maskedFields: ['bankAccount'], requiresCaCsSignoff: true },
  { code: 'FD_RD_DEPOSIT_LEDGER', category: 'DEPOSITS', basis: 'accrual', scope: 'branch', maskedFields: ['nomineeId'], requiresCaCsSignoff: false },
  { code: 'RD_ARREARS_AGEING', category: 'DEPOSITS', basis: 'accrual', scope: 'branch', maskedFields: [], requiresCaCsSignoff: false },
  { code: 'UPCOMING_MATURITIES', category: 'DEPOSITS', basis: 'accrual', scope: 'branch', maskedFields: [], requiresCaCsSignoff: false },
  { code: 'DEPOSIT_INTEREST_SUMMARY', category: 'DEPOSITS', basis: 'accrual', scope: 'branch', maskedFields: [], requiresCaCsSignoff: false },
  { code: 'PRODUCT_VERSION_USAGE', category: 'DEPOSITS', basis: 'accrual', scope: 'branch', maskedFields: [], requiresCaCsSignoff: false },
  { code: 'LOAN_OUTSTANDING_AND_OVERDUE', category: 'SECURED_LOANS', basis: 'accrual', scope: 'branch', maskedFields: ['phone'], requiresCaCsSignoff: false },
  { code: 'GOLD_CUSTODY_AND_VALUATION', category: 'SECURED_LOANS', basis: 'accrual', scope: 'branch', maskedFields: [], requiresCaCsSignoff: true },
  { code: 'NPA_AND_PROVISIONING', category: 'SECURED_LOANS', basis: 'accrual', scope: 'company_authorized', maskedFields: [], requiresCaCsSignoff: true },
  { code: 'TELLER_DAYBOOK_AND_HANDOVER', category: 'OPERATIONS_AND_TELLER', basis: 'cash', scope: 'branch', maskedFields: [], requiresCaCsSignoff: false },
  { code: 'GL_TRIAL_BALANCE_AND_REC', category: 'STATUTORY_AND_GL', basis: 'accrual', scope: 'branch', maskedFields: [], requiresCaCsSignoff: true },
  { code: 'NDH_3_HALF_YEARLY_WORKPAPER', category: 'STATUTORY_AND_GL', basis: 'accrual', scope: 'company_authorized', maskedFields: ['pan', 'aadhaar'], requiresCaCsSignoff: true },
  { code: 'RULE_14_RESERVE_SNAPSHOT', category: 'STATUTORY_AND_GL', basis: 'accrual', scope: 'company_authorized', maskedFields: [], requiresCaCsSignoff: true },
];

function parsePaise(value: string, field: string): bigint {
  const trimmed = value.trim();
  if (!/^-?(?:0|[1-9][0-9]{0,13})(?:\.[0-9]{1,2})?$/.test(trimmed)) {
    throw new Error(`NIDHI_INVALID_AMOUNT:${field}`);
  }
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [whole, frac = ''] = unsigned.split('.');
  const paise = BigInt(whole) * BigInt(100) + BigInt(frac.padEnd(2, '0'));
  return negative ? -paise : paise;
}

function formatPaise(paise: bigint): string {
  const zero = BigInt(0);
  const hundred = BigInt(100);
  const sign = paise < zero ? '-' : '';
  const abs = paise < zero ? -paise : paise;
  const whole = abs / hundred;
  const frac = (abs % hundred).toString().padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

export const DEFAULT_MIN_PAID_UP_EQUITY = '1000000.00'; // ₹10,00,000
export const DEFAULT_MIN_NOF = '2000000.00'; // ₹20,00,000
export const DEFAULT_MIN_MEMBERS = 200;

/**
 * Per Nidhi Rules, 2014 Rule 14: 10% unencumbered term deposit reserve is computed
 * on the last working day of the second preceding month relative to `asOfDate`.
 */
export function computeRule14ReferenceDate(asOfDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDate) || Number.isNaN(Date.parse(asOfDate)) ||
      new Date(asOfDate).toISOString().slice(0, 10) !== asOfDate) {
    throw new Error('NIDHI_INVALID_AS_OF_DATE');
  }
  const [yStr, mStr] = asOfDate.split('-');
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1; // 0-based
  // Last calendar day of (monthIdx - 2): day 0 of (monthIdx - 1)
  const d = new Date(Date.UTC(year, monthIdx - 1, 0));
  // If Sunday (0), step back to Saturday (last working day)
  if (d.getUTCDay() === 0) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return d.toISOString().slice(0, 10);
}

export interface NidhiComplianceSnapshotInput {
  asOfDate: string; // YYYY-MM-DD
  memberCount: number;
  paidUpEquityShareCapital: string;
  netOwnedFunds: string;
  currentDepositsOutstanding: string;
  eligibleUnencumberedReserve: string;
  reserveReferenceDate: string | null;
  referenceDepositsOutstanding?: string;
  approvedReserveReferenceDate?: string;
  npaGrossAmount: string;
  npaProvisionHeld: string;
  nofDepositMultiplier?: number; // default 20 per Rule 11 (server-authorized only)
  minReservePct?: number; // default 10 per Rule 14 (server-authorized only)
  minPaidUpEquity?: string;
  minNof?: string;
  signedCaInputsPresent: boolean;
  policyVersionStatus: 'draft' | 'approved' | 'expired';
  policyVersionCode: string;
}

export function buildNidhiComplianceSnapshot(input: NidhiComplianceSnapshotInput) {
  const zero = BigInt(0);
  const equityPaise = parsePaise(input.paidUpEquityShareCapital, 'paidUpEquityShareCapital');
  const nofPaise = parsePaise(input.netOwnedFunds, 'netOwnedFunds');
  const depositsPaise = parsePaise(input.currentDepositsOutstanding, 'currentDepositsOutstanding');
  const reservePaise = parsePaise(input.eligibleUnencumberedReserve, 'eligibleUnencumberedReserve');
  const npaGrossPaise = parsePaise(input.npaGrossAmount, 'npaGrossAmount');
  const npaProvPaise = parsePaise(input.npaProvisionHeld, 'npaProvisionHeld');

  const minEquityPaise = parsePaise(input.minPaidUpEquity ?? DEFAULT_MIN_PAID_UP_EQUITY, 'minPaidUpEquity');
  const minNofPaise = parsePaise(input.minNof ?? DEFAULT_MIN_NOF, 'minNof');

  const multiplier = BigInt(input.nofDepositMultiplier ?? 20);
  const depositCapPaise = nofPaise > zero ? nofPaise * multiplier : zero;
  const remainingDepositCapacityPaise = depositCapPaise - depositsPaise;

  const minReservePct = BigInt(input.minReservePct ?? 10);
  const historicalPaise = input.referenceDepositsOutstanding === undefined ? null :
    parsePaise(input.referenceDepositsOutstanding, 'referenceDepositsOutstanding');
  if (historicalPaise !== null && historicalPaise < zero) throw new Error('NIDHI_INVALID_RESERVE_REFERENCE_BALANCE');
  const requiredReservePaise = historicalPaise === null ? zero :
    (historicalPaise * minReservePct + BigInt(99)) / BigInt(100);
  const reserveShortfallPaise = requiredReservePaise - reservePaise;

  const calendarCandidate = computeRule14ReferenceDate(input.asOfDate);
  const expectedRule14ReferenceDate = input.approvedReserveReferenceDate ?? calendarCandidate;

  const reviewReasons: string[] = [];
  if (!input.signedCaInputsPresent) reviewReasons.push('MISSING_SIGNED_CA_INPUTS');
  if (historicalPaise === null) reviewReasons.push('MISSING_RESERVE_REFERENCE_BALANCE');
  if (!input.approvedReserveReferenceDate) reviewReasons.push('MISSING_APPROVED_WORKING_DAY');
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(input.approvedReserveReferenceDate) ||
      Number.isNaN(Date.parse(input.approvedReserveReferenceDate)) ||
      new Date(input.approvedReserveReferenceDate).toISOString().slice(0, 10) !== input.approvedReserveReferenceDate ||
      input.approvedReserveReferenceDate.slice(0, 7) !== calendarCandidate.slice(0, 7)) reviewReasons.push('INVALID_APPROVED_WORKING_DAY');
  if (input.policyVersionStatus !== 'approved') reviewReasons.push('POLICY_VERSION_NOT_APPROVED');
  if (!input.reserveReferenceDate) {
    reviewReasons.push('MISSING_RESERVE_REFERENCE_DATE');
  } else if (input.reserveReferenceDate < expectedRule14ReferenceDate) {
    reviewReasons.push('STALE_RESERVE_REFERENCE_SNAPSHOT');
  } else if (input.reserveReferenceDate !== expectedRule14ReferenceDate) {
    reviewReasons.push('RULE_14_REFERENCE_DATE_MISMATCH');
  }
  if (equityPaise < minEquityPaise) reviewReasons.push('BELOW_MINIMUM_PAID_UP_EQUITY');
  if (nofPaise < minNofPaise) reviewReasons.push('BELOW_MINIMUM_NOF');
  if (remainingDepositCapacityPaise < zero) reviewReasons.push('DEPOSIT_CAP_EXCEEDED');
  if (historicalPaise !== null && reserveShortfallPaise > zero) reviewReasons.push('RULE_14_RESERVE_SHORTFALL');
  if (input.memberCount < DEFAULT_MIN_MEMBERS) reviewReasons.push('BELOW_200_MEMBER_THRESHOLD');

  return {
    asOfDate: input.asOfDate,
    policyVersionCode: input.policyVersionCode,
    expectedRule14ReferenceDate,
    reserveEvidenceAvailable: historicalPaise !== null && Boolean(input.approvedReserveReferenceDate) && input.signedCaInputsPresent,
    overallStatus: reviewReasons.length > 0 ? ('REVIEW_REQUIRED' as const) : ('COMPLIANT' as const),
    reviewReasons,
    metrics: {
      memberCount: input.memberCount,
      paidUpEquityShareCapital: formatPaise(equityPaise),
      netOwnedFunds: formatPaise(nofPaise),
      depositCap: formatPaise(depositCapPaise),
      currentDepositsOutstanding: formatPaise(depositsPaise),
      remainingDepositCapacity: formatPaise(remainingDepositCapacityPaise),
      requiredRule14Reserve: formatPaise(requiredReservePaise),
      referenceDepositsOutstanding: historicalPaise === null ? null : formatPaise(historicalPaise),
      eligibleUnencumberedReserve: formatPaise(reservePaise),
      reserveShortfall: formatPaise(reserveShortfallPaise > zero ? reserveShortfallPaise : zero),
      reserveReferenceDate: input.reserveReferenceDate,
      npaGrossAmount: formatPaise(npaGrossPaise),
      npaProvisionHeld: formatPaise(npaProvPaise),
    },
  };
}

/**
 * Authoritative server-side compliance snapshot:
 * Pulls member count, loan/NPA figures, and approved NidhiPolicyVersion parameters from DB.
 * Regulatory parameters cannot be overridden by the API caller.
 */
export async function buildNidhiComplianceSnapshotFromServer(
  scope: { tenantId: string; appType: string; branchId: string },
  asOfDate: string,
) {
  if (scope.appType !== NIDHI_APP_TYPE) {
    throw new Error('NIDHI_INVALID_APP_SCOPE');
  }
  const now = new Date();
  const policyVersion = await prisma.nidhiPolicyVersion.findFirst({
    where: { tenantId: scope.tenantId, appType: scope.appType,
      appliesFrom: { lte: now }, appliesUntil: { gt: now }, approval: { isNot: null } },
    orderBy: { appliesFrom: 'desc' }, select: { versionCode: true },
  });
  // KYC customers are not the member register and overdue principal is not NPA.
  // Citation arrays cannot establish signed financial figures. Until Gate C/D
  // provides authoritative records, the numeric fixture is explicitly unavailable.
  const preview = buildNidhiComplianceSnapshot({
    asOfDate, memberCount: 0, paidUpEquityShareCapital: '0.00', netOwnedFunds: '0.00',
    currentDepositsOutstanding: '0.00', eligibleUnencumberedReserve: '0.00',
    reserveReferenceDate: null, npaGrossAmount: '0.00', npaProvisionHeld: '0.00',
    signedCaInputsPresent: false, policyVersionStatus: policyVersion ? 'approved' : 'draft',
    policyVersionCode: policyVersion?.versionCode ?? 'UNAPPROVED',
  });
  return { ...preview, dataAvailable: false as const, executionAllowed: false as const,
    overallStatus: 'REVIEW_REQUIRED' as const,
    reviewReasons: ['AUTHORITATIVE_FINANCIAL_FACTS_REQUIRED', ...preview.reviewReasons] };
}

export async function proposeNidhiStatutoryInput(
  actor: NidhiPolicyActor,
  input: {
    asOfDate: string;
    effectiveFrom: string;
    effectiveTo: string;
    paidUpEquityShareCapital: string;
    netOwnedFunds: string;
    eligibleUnencumberedReserve: string;
    approvedReserveReferenceDate: string;
    npaGrossAmount: string;
    npaProvisionHeld: string;
    evidenceHash: string;
    sourceDocumentRef: string;
    caReviewerId: string;
    csReviewerId?: string;
  },
) {
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'make');
    if (!/^[a-f0-9]{64}$/i.test(input.evidenceHash)) {
      throw new Error('NIDHI_STATUTORY_EVIDENCE_HASH_REQUIRED');
    }
    return tx.nidhiStatutoryInput.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        asOfDate: new Date(`${input.asOfDate}T00:00:00.000Z`),
        effectiveFrom: new Date(`${input.effectiveFrom}T00:00:00.000Z`),
        effectiveTo: new Date(`${input.effectiveTo}T00:00:00.000Z`),
        paidUpEquityShareCapital: input.paidUpEquityShareCapital,
        netOwnedFunds: input.netOwnedFunds,
        eligibleUnencumberedReserve: input.eligibleUnencumberedReserve,
        approvedReserveReferenceDate: new Date(`${input.approvedReserveReferenceDate}T00:00:00.000Z`),
        npaGrossAmount: input.npaGrossAmount,
        npaProvisionHeld: input.npaProvisionHeld,
        evidenceHash: input.evidenceHash.toLowerCase(),
        sourceDocumentRef: input.sourceDocumentRef.trim(),
        caReviewerId: input.caReviewerId.trim(),
        csReviewerId: input.csReviewerId?.trim() || null,
        makerId: actor.userId,
      },
    });
  });
}

export async function approveNidhiStatutoryInput(
  actor: NidhiPolicyActor,
  statutoryInputId: string,
  evidenceHash: string,
) {
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'check');
    const existing = await tx.nidhiStatutoryInput.findFirst({
      where: { id: statutoryInputId, tenantId: actor.tenantId, appType: actor.appType },
    });
    if (!existing) throw new Error('NIDHI_STATUTORY_INPUT_NOT_FOUND');
    if (existing.approvedAt) throw new Error('NIDHI_STATUTORY_INPUT_ALREADY_APPROVED');
    if (existing.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (existing.evidenceHash !== evidenceHash.toLowerCase()) {
      throw new Error('NIDHI_STATUTORY_EVIDENCE_MISMATCH');
    }
    return tx.nidhiStatutoryInput.update({
      where: { id: existing.id },
      data: { checkerId: actor.userId, approvedAt: new Date() },
    });
  });
}

function effectiveNidhiEventWhere(tenantId: string, appType: string, asOfDt: Date) {
  return {
    tenantId,
    appType,
    businessDate: { lte: asOfDt },
    OR: [
      { reversal: { is: null } },
      { reversal: { is: { tenantId, appType, businessDate: { gt: asOfDt } } } },
    ],
  };
}

export async function computeEffectiveDepositLiabilityInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  appType: string,
  asOfDt: Date,
): Promise<string> {
  const eventWhere = effectiveNidhiEventWhere(tenantId, appType, asOfDt);
  const [contribs, accruals, revisions, paidInterest, settledPaid, closureAdjustments, settledRenewed] = await Promise.all([
    tx.nidhiDepositContribution.aggregate({
      where: {
        tenantId,
        appType,
        valueDate: { lte: asOfDt },
        event: eventWhere,
      },
      _sum: { amount: true },
    }),
    tx.nidhiDepositAccrual.aggregate({
      where: {
        tenantId,
        appType,
        through: { lte: asOfDt },
        event: eventWhere,
      },
      _sum: { amount: true },
    }),
    tx.nidhiDepositAccrualRevision.aggregate({
      where: {
        tenantId,
        appType,
        through: { lte: asOfDt },
        event: eventWhere,
      },
      _sum: { deltaAmount: true },
    }),
    tx.nidhiPayoutAttempt.aggregate({
      where: {
        tenantId,
        appType,
        obligation: { sourceType: 'DEPOSIT_PERIOD' },
        financialEvent: { is: eventWhere },
      },
      _sum: { grossAmount: true },
    }),
    tx.nidhiDepositSettlement.aggregate({
      where: {
        tenantId,
        appType,
        status: 'PAID',
        payoutEvent: { is: eventWhere },
      },
      _sum: { fundedPrincipal: true, grossEarnedInterest: true, interestAlreadyPaid: true },
    }),
    tx.nidhiFinancialEvent.findMany({
      where: { ...eventWhere, kind: { in: ['fd_v2_preclosed', 'rd_v2_preclosed', 'fd_v2_taxed_maturity', 'rd_v2_taxed_maturity'] } },
      select: { allocation: true, settlementLiability: { select: { payoutEvent: { select: { businessDate: true } } } } },
    }),
    tx.nidhiDepositSettlement.aggregate({
      where: {
        tenantId,
        appType,
        status: 'CLOSED',
        renewedAccountId: { not: null },
        liabilityEvent: { is: eventWhere },
      },
      _sum: { fundedPrincipal: true, grossEarnedInterest: true, interestAlreadyPaid: true },
    }),
  ]);

  const gross = new Prisma.Decimal(contribs._sum.amount ?? 0)
    .plus(accruals._sum.amount ?? 0)
    .plus(revisions._sum.deltaAmount ?? 0)
    .plus(closureAdjustments.reduce((sum, row) => sum.plus(extractEventComponentAmount(row.allocation, ['accrualIncrease']))
      .minus(extractEventComponentAmount(row.allocation, ['accrualReduction', 'recovery']))
      .minus(!row.settlementLiability?.payoutEvent || row.settlementLiability.payoutEvent.businessDate > asOfDt
        ? extractEventComponentAmount(row.allocation, ['withholding']) : 0), new Prisma.Decimal(0)));
  const paidInt = new Prisma.Decimal(paidInterest._sum.grossAmount ?? 0);
  const settledPaidAmt = new Prisma.Decimal(settledPaid._sum.fundedPrincipal ?? 0)
    .plus(settledPaid._sum.grossEarnedInterest ?? 0)
    .minus(settledPaid._sum.interestAlreadyPaid ?? 0);
  const settledRenewedAmt = new Prisma.Decimal(settledRenewed._sum.fundedPrincipal ?? 0)
    .plus(settledRenewed._sum.grossEarnedInterest ?? 0)
    .minus(settledRenewed._sum.interestAlreadyPaid ?? 0);

  const net = gross.minus(paidInt).minus(settledPaidAmt).minus(settledRenewedAmt);
  return net.toFixed(2);
}

function extractEventComponentAmount(allocation: Prisma.JsonValue, keys: string[]): Prisma.Decimal {
  if (!allocation) return new Prisma.Decimal(0);
  if (Array.isArray(allocation)) {
    let sum = new Prisma.Decimal(0);
    for (const item of allocation) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const comp = entry.component;
      const amt = entry.amount;
      if (typeof comp === 'string' && keys.includes(comp) && (typeof amt === 'string' || typeof amt === 'number')) {
        sum = sum.plus(amt);
      }
    }
    return sum;
  }
  if (typeof allocation !== 'object') return new Prisma.Decimal(0);
  const obj = allocation as Record<string, unknown>;
  const comps = (obj.components && typeof obj.components === 'object' && !Array.isArray(obj.components)
    ? obj.components
    : obj) as Record<string, unknown>;
  let sum = new Prisma.Decimal(0);
  for (const key of keys) {
    const val = comps[key];
    if (typeof val === 'string' || typeof val === 'number') {
      sum = sum.plus(val);
    }
  }
  return sum;
}

export async function readEffectiveNidhiLoanPrincipal(
  tx: Prisma.TransactionClient,
  scope: { tenantId: string; appType: string; branchId: string },
  loanIds: string[],
  asOf: Date,
) {
  const events = await tx.nidhiFinancialEvent.findMany({
    where: {
      ...effectiveNidhiEventWhere(scope.tenantId, scope.appType, asOf),
      branchId: scope.branchId,
      subjectRef: { in: loanIds },
      kind: { in: ['loan_funded', 'loan_repaid', 'loan_v2_bank_receipt'] },
      reversesEventId: null,
    },
    select: { subjectRef: true, kind: true, allocation: true },
  });
  const byLoan = new Map<string, { funded: Prisma.Decimal; repaid: Prisma.Decimal }>();
  for (const event of events) {
    const principal = extractEventComponentAmount(event.allocation, ['principal']);
    const balance = byLoan.get(event.subjectRef) ?? { funded: new Prisma.Decimal(0), repaid: new Prisma.Decimal(0) };
    if (event.kind === 'loan_funded') balance.funded = balance.funded.plus(principal);
    else balance.repaid = balance.repaid.plus(principal);
    byLoan.set(event.subjectRef, balance);
  }
  return byLoan;
}

async function computeCanonicalLedgerBalancesFromEventsInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  appType: string,
  cutoff: Date,
): Promise<{ deposits: Prisma.Decimal; loanPrincipal: Prisma.Decimal }> {
  const events = await tx.nidhiFinancialEvent.findMany({
    where: {
      tenantId,
      appType,
      businessDate: { lte: cutoff },
      OR: [
        { reversal: { is: null } },
        { reversal: { is: { tenantId, appType, businessDate: { gt: cutoff } } } },
      ],
    },
    select: { kind: true, allocation: true, reversesEventId: true },
  });

  let deposits = new Prisma.Decimal(0);
  let loanPrincipal = new Prisma.Decimal(0);
  for (const ev of events) {
    if (ev.reversesEventId) continue;
    if (ev.kind === 'fd_receipt' || ev.kind === 'deposit_funded') {
      deposits = deposits.plus(extractEventComponentAmount(ev.allocation, ['principal']));
    } else if (ev.kind === 'rd_receipt' || ev.kind === 'rd_branch_receipt' || ev.kind === 'rd_installment_received') {
      deposits = deposits.plus(extractEventComponentAmount(ev.allocation, ['deposit', 'principal']));
    } else if (ev.kind === 'mixed_collection') {
      deposits = deposits.plus(extractEventComponentAmount(ev.allocation, ['deposit']));
      loanPrincipal = loanPrincipal.minus(extractEventComponentAmount(ev.allocation, ['principal']));
    } else if (ev.kind === 'interest_accrued') {
      deposits = deposits.plus(extractEventComponentAmount(ev.allocation, ['interest']));
    } else if (ev.kind === 'interest_accrual_reduction') {
      deposits = deposits.minus(extractEventComponentAmount(ev.allocation, ['interest']));
    } else if (isV2DepositSettlementKind(ev.kind)) {
      deposits = deposits.plus(extractEventComponentAmount(ev.allocation, ['accrualIncrease']))
        .minus(extractEventComponentAmount(ev.allocation, ['accrualReduction', 'withholding', 'recovery']));
    } else if (ev.kind === 'interest_paid') {
      deposits = deposits.minus(extractEventComponentAmount(ev.allocation, ['net', 'withholding']));
    } else if (ev.kind === 'maturity_paid' || ev.kind === 'unclaimed_maturity_paid') {
      deposits = deposits.minus(extractEventComponentAmount(ev.allocation, ['amount']));
    } else if (ev.kind === 'loan_funded') {
      loanPrincipal = loanPrincipal.plus(extractEventComponentAmount(ev.allocation, ['principal']));
    } else if (ev.kind === 'loan_repaid' || ev.kind === 'loan_v2_bank_receipt') {
      loanPrincipal = loanPrincipal.minus(extractEventComponentAmount(ev.allocation, ['principal']));
    }
  }
  return { deposits, loanPrincipal };
}

export async function reconcileComplianceWithLedgerInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  appType: string,
  asOfDt: Date,
  refDt: Date,
  expected: {
    currentDepositsOutstanding: string;
    referenceDepositsOutstanding: string;
    loanPrincipalOutstanding: string;
  },
  matrix?: NidhiPostingMatrix,
) {
  if (!matrix) {
    const [asOfBal, refBal] = await Promise.all([
      computeCanonicalLedgerBalancesFromEventsInTx(tx, tenantId, appType, asOfDt),
      computeCanonicalLedgerBalancesFromEventsInTx(tx, tenantId, appType, refDt),
    ]);
    return {
      source: 'events' as const,
      ledgerDepositsOutstanding: asOfBal.deposits.toFixed(2),
      ledgerReferenceDepositsOutstanding: refBal.deposits.toFixed(2),
      ledgerLoanPrincipalOutstanding: asOfBal.loanPrincipal.toFixed(2),
      depositDiscrepancy: !asOfBal.deposits.eq(expected.currentDepositsOutstanding),
      historicalDepositDiscrepancy: !refBal.deposits.eq(expected.referenceDepositsOutstanding),
      loanPrincipalDiscrepancy: !asOfBal.loanPrincipal.eq(expected.loanPrincipalOutstanding),
    };
  }

  const accountsMap = matrix.accounts;
  const depositKeys = ['fd_liability', 'rd_liability', 'interest_payable', 'matured_payable', 'unclaimed_payable'] as const;
  const depositCodes = depositKeys.map((k) => accountsMap[k]).filter((c): c is string => Boolean(c));
  const loanCode = accountsMap.loan_receivable;
  const allCodes = Array.from(new Set([...depositCodes, ...(loanCode ? [loanCode] : [])]));

  const glAccounts = allCodes.length > 0
    ? await tx.account.findMany({
        where: { tenantId, code: { in: allCodes }, deletedAt: null },
        select: { id: true, code: true },
      })
    : [];
  const codeToId = new Map(glAccounts.map((a) => [a.code, a.id]));
  const depositIds = new Set(depositCodes.map((c) => codeToId.get(c)).filter((id): id is string => Boolean(id)));
  const loanAccountId = loanCode ? codeToId.get(loanCode) : undefined;
  const allIds = Array.from(new Set([...depositIds, ...(loanAccountId ? [loanAccountId] : [])]));

  const sumNetByAccount = async (cutoff: Date) => {
    if (allIds.length === 0) return new Map<string, Prisma.Decimal>();
    const rows = await tx.journalLine.groupBy({
      by: ['accountId'],
      where: {
        accountId: { in: allIds },
        entry: { tenantId, appType, entryDate: { lte: cutoff } },
      },
      _sum: { debit: true, credit: true },
    });
    return new Map(
      rows.map((r) => [
        r.accountId,
        new Prisma.Decimal(r._sum.credit ?? 0).minus(r._sum.debit ?? 0),
      ]),
    );
  };

  const [asOfMap, refMap] = await Promise.all([sumNetByAccount(asOfDt), sumNetByAccount(refDt)]);
  let ledgerDep = new Prisma.Decimal(0);
  let ledgerRefDep = new Prisma.Decimal(0);
  for (const id of depositIds) {
    ledgerDep = ledgerDep.plus(asOfMap.get(id) ?? 0);
    ledgerRefDep = ledgerRefDep.plus(refMap.get(id) ?? 0);
  }
  const ledgerLoan = loanAccountId ? (asOfMap.get(loanAccountId) ?? new Prisma.Decimal(0)).negated() : new Prisma.Decimal(0);

  return {
    source: 'journal' as const,
    ledgerDepositsOutstanding: ledgerDep.toFixed(2),
    ledgerReferenceDepositsOutstanding: ledgerRefDep.toFixed(2),
    ledgerLoanPrincipalOutstanding: ledgerLoan.toFixed(2),
    depositDiscrepancy: !ledgerDep.eq(expected.currentDepositsOutstanding),
    historicalDepositDiscrepancy: !ledgerRefDep.eq(expected.referenceDepositsOutstanding),
    loanPrincipalDiscrepancy: !ledgerLoan.eq(expected.loanPrincipalOutstanding),
  };
}

export async function buildAuthoritativeEntityComplianceSnapshot(
  actor: NidhiPolicyActor,
  asOfDate: string,
  matrix?: NidhiPostingMatrix,
) {
  if (actor.appType !== NIDHI_APP_TYPE || actor.role !== 'superadmin') {
    throw new Error('NIDHI_ENTITY_COMPLIANCE_FORBIDDEN');
  }
  const now = new Date();
  const asOfDt = new Date(`${asOfDate}T00:00:00.000Z`);

  return prisma.$transaction(async (tx) => {
    if ((await resolveNidhiAuthorityRoleInTx(tx, actor)) !== 'checker') {
      throw new Error('NIDHI_ENTITY_COMPLIANCE_FORBIDDEN');
    }
    const asOfEndOfDay = new Date(asOfDt.getTime() + 86_399_999);
    const [memberCount, policyVersion, approvedInput, candidateLoans, effectiveLoanEvents, anyFundedLoanRefs, securedV2] =
      await Promise.all([
        tx.nidhiMemberProfile.count({
          where: { tenantId: actor.tenantId, appType: actor.appType, membershipStatus: 'approved' },
        }),
        tx.nidhiPolicyVersion.findFirst({
          where: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            appliesFrom: { lte: now },
            appliesUntil: { gt: now },
            approval: { isNot: null },
          },
          orderBy: { appliesFrom: 'desc' },
          select: { versionCode: true },
        }),
        tx.nidhiStatutoryInput.findFirst({
          where: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            approvedAt: { not: null },
            effectiveFrom: { lte: asOfDt },
            effectiveTo: { gt: asOfDt },
          },
          orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
        }),
        tx.loan.findMany({
          where: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            startDate: { lte: asOfEndOfDay },
            status: { not: 'sanctioned' },
            deletedAt: null,
          },
          select: {
            id: true,
            principal: true,
            outstandingPrincipal: true,
            npaDaysOverdue: true,
            isSecured: true,
            status: true,
            instalments: {
              orderBy: { instalmentNo: 'asc' },
              select: { dueDate: true, dueAmount: true },
            },
          },
        }),
        tx.nidhiFinancialEvent.findMany({
          where: {
            ...effectiveNidhiEventWhere(actor.tenantId, actor.appType, asOfDt),
            kind: { in: ['loan_funded', 'loan_repaid', 'loan_v2_bank_receipt', 'mixed_collection'] },
            reversesEventId: null,
          },
          select: { id: true, branchId: true, kind: true, sourceRef: true, subjectRef: true, allocation: true, businessDate: true, sequence: true },
          orderBy: [{ businessDate: 'asc' }, { sequence: 'asc' }, { id: 'asc' }],
        }),
        tx.nidhiFinancialEvent.findMany({
          where: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            kind: 'loan_funded',
          },
          select: { subjectRef: true },
        }),
        tx.nidhiSecuredLoan.findMany({
          where: { tenantId: actor.tenantId, appType: actor.appType, schemeVersionId: { not: null } },
        }),
      ]);

    const everFundedLoanIds = new Set(anyFundedLoanRefs.map((r) => r.subjectRef));
    const fundedAsOfByLoan = new Map<string, Prisma.Decimal>();
    const repaidPrinAsOfByLoan = new Map<string, Prisma.Decimal>();
    const repaidTotalAsOfByLoan = new Map<string, Prisma.Decimal>();
    const contractsByLoan = new Map(securedV2.map(secured => [secured.loanId, secured]));
    const v2ReceiptsByLoan = new Map<string, Array<{ id: string; valueDate: string; allocation: unknown }>>();
    const v2TranchesByLoan = new Map<string, Array<{ reference: string; valueDate: string; amount: string }>>();
    for (const ev of effectiveLoanEvents) {
      if (ev.kind === 'loan_funded') {
        const amt = extractEventComponentAmount(ev.allocation, ['principal']);
        fundedAsOfByLoan.set(ev.subjectRef, (fundedAsOfByLoan.get(ev.subjectRef) ?? new Prisma.Decimal(0)).plus(amt));
        const secured = contractsByLoan.get(ev.subjectRef);
        if (secured && secured.branchId === ev.branchId && secured.fundingEventId && ev.id !== secured.fundingEventId) {
          const tranches = v2TranchesByLoan.get(ev.subjectRef) ?? [];
          tranches.push({ reference: ev.sourceRef, valueDate: ev.businessDate.toISOString().slice(0, 10), amount: amt.toFixed(2) });
          v2TranchesByLoan.set(ev.subjectRef, tranches);
        }
      } else {
        const secured = ev.kind === 'loan_v2_bank_receipt' ? contractsByLoan.get(ev.subjectRef) : null;
        if (secured?.branchId === ev.branchId) {
          const receipts = v2ReceiptsByLoan.get(ev.subjectRef) ?? [];
          receipts.push({ id: ev.id, valueDate: ev.businessDate.toISOString().slice(0, 10), allocation: ev.allocation });
          v2ReceiptsByLoan.set(ev.subjectRef, receipts);
        }
        const prin = extractEventComponentAmount(ev.allocation, ['principal']);
        const intr = extractEventComponentAmount(ev.allocation, ['interest']);
        repaidPrinAsOfByLoan.set(
          ev.subjectRef,
          (repaidPrinAsOfByLoan.get(ev.subjectRef) ?? new Prisma.Decimal(0)).plus(prin),
        );
        repaidTotalAsOfByLoan.set(
          ev.subjectRef,
          (repaidTotalAsOfByLoan.get(ev.subjectRef) ?? new Prisma.Decimal(0)).plus(prin).plus(intr),
        );
      }
    }

    let derivedNpaGrossPaise = BigInt(0);
    let derivedNpaProvPaise = BigInt(0);
    let derivedLoanPrincipalPaise = BigInt(0);
    for (const l of candidateLoans) {
      let histOutstandingDec: Prisma.Decimal;
      let histDaysOverdue = 0;

      if (everFundedLoanIds.has(l.id)) {
        const funded = fundedAsOfByLoan.get(l.id) ?? new Prisma.Decimal(0);
        if (funded.lte(0)) continue; // Funded after asOfDt or reversed on/before asOfDt
        const repaidPrin = repaidPrinAsOfByLoan.get(l.id) ?? new Prisma.Decimal(0);
        histOutstandingDec = funded.minus(repaidPrin);
        if (histOutstandingDec.lte(0)) continue; // Fully repaid by asOfDt

        const secured = contractsByLoan.get(l.id);
        if (secured) {
          const signed = readV2LoanContract(secured, secured);
          const v2 = await readV2LoanEconomics(
            tx,
            secured,
            l.id,
            secured.quoteHash,
            signed,
            asOfDate,
            v2ReceiptsByLoan.get(l.id) ?? [],
            v2TranchesByLoan.get(l.id),
          );
          if (!histOutstandingDec.eq(v2.position.outstandingPrincipal)) throw new Error('NIDHI_LOAN_V2_RECONCILIATION_REQUIRED');
          histDaysOverdue = v2.daysPastDue;
        } else {
          let remRepaid = repaidTotalAsOfByLoan.get(l.id) ?? new Prisma.Decimal(0);
          for (const inst of l.instalments) {
            if (inst.dueDate > asOfEndOfDay) break;
            if (remRepaid.gte(inst.dueAmount)) {
              remRepaid = remRepaid.minus(inst.dueAmount);
              continue;
            }
            histDaysOverdue = Math.max(0, Math.floor((asOfDt.getTime() - inst.dueDate.getTime()) / 86_400_000));
            break;
          }
        }
      } else {
        if (!['active', 'overdue', 'npa'].includes(l.status)) continue;
        histOutstandingDec = l.outstandingPrincipal ?? l.principal;
        histDaysOverdue = l.npaDaysOverdue;
      }

      const outStr = histOutstandingDec.toFixed(2);
      derivedLoanPrincipalPaise += parsePaise(outStr, 'outstandingPrincipal');
      const cls = classifyNidhiLoanNpa({
        daysOverdue: histDaysOverdue,
        monthsInNpa: histDaysOverdue > 90 ? Math.floor((histDaysOverdue - 90) / 30) : 0,
        outstandingPrincipal: outStr,
        isSecured: l.isSecured,
      });
      if (histDaysOverdue > 90) {
        derivedNpaGrossPaise += parsePaise(outStr, 'outstandingPrincipal');
      }
      derivedNpaProvPaise += parsePaise(cls.provisionAmount, 'provisionAmount');
    }

    const refDateStr = approvedInput
      ? approvedInput.approvedReserveReferenceDate.toISOString().slice(0, 10)
      : computeRule14ReferenceDate(asOfDate);
    const refDt = new Date(`${refDateStr}T00:00:00.000Z`);

    const [currentEffectiveDeposits, historicalEffectiveDeposits] = await Promise.all([
      computeEffectiveDepositLiabilityInTx(tx, actor.tenantId, actor.appType, asOfDt),
      computeEffectiveDepositLiabilityInTx(tx, actor.tenantId, actor.appType, refDt),
    ]);

    const ledgerReconciliation = await reconcileComplianceWithLedgerInTx(
      tx,
      actor.tenantId,
      actor.appType,
      asOfDt,
      refDt,
      {
        currentDepositsOutstanding: currentEffectiveDeposits,
        referenceDepositsOutstanding: historicalEffectiveDeposits,
        loanPrincipalOutstanding: formatPaise(derivedLoanPrincipalPaise),
      },
      matrix,
    );

    const snapshot = buildNidhiComplianceSnapshot({
      asOfDate,
      memberCount,
      paidUpEquityShareCapital: approvedInput?.paidUpEquityShareCapital.toFixed(2) ?? '0.00',
      netOwnedFunds: approvedInput?.netOwnedFunds.toFixed(2) ?? '0.00',
      currentDepositsOutstanding: currentEffectiveDeposits,
      referenceDepositsOutstanding: historicalEffectiveDeposits,
      eligibleUnencumberedReserve: approvedInput?.eligibleUnencumberedReserve.toFixed(2) ?? '0.00',
      reserveReferenceDate: approvedInput ? refDateStr : null,
      approvedReserveReferenceDate: approvedInput ? refDateStr : undefined,
      npaGrossAmount: approvedInput ? approvedInput.npaGrossAmount.toFixed(2) : formatPaise(derivedNpaGrossPaise),
      npaProvisionHeld: approvedInput ? approvedInput.npaProvisionHeld.toFixed(2) : formatPaise(derivedNpaProvPaise),
      signedCaInputsPresent: Boolean(approvedInput),
      policyVersionStatus: policyVersion ? 'approved' : 'draft',
      policyVersionCode: policyVersion?.versionCode ?? 'UNAPPROVED',
    });

    const extraReasons: string[] = [];
    if (
      new Prisma.Decimal(currentEffectiveDeposits).isNegative() ||
      new Prisma.Decimal(historicalEffectiveDeposits).isNegative()
    ) {
      extraReasons.push('NEGATIVE_DEPOSIT_LIABILITY_DETECTED');
    }
    if (ledgerReconciliation.depositDiscrepancy) extraReasons.push('LEDGER_DEPOSIT_LIABILITY_DISCREPANCY');
    if (ledgerReconciliation.historicalDepositDiscrepancy) extraReasons.push('LEDGER_HISTORICAL_DEPOSIT_DISCREPANCY');
    if (ledgerReconciliation.loanPrincipalDiscrepancy) extraReasons.push('LEDGER_LOAN_PRINCIPAL_DISCREPANCY');

    const derivedNpaGrossStr = formatPaise(derivedNpaGrossPaise);
    const derivedNpaProvStr = formatPaise(derivedNpaProvPaise);
    const npaGrossDifference = approvedInput
      ? approvedInput.npaGrossAmount.minus(derivedNpaGrossStr).toFixed(2)
      : '0.00';
    const npaProvisionDifference = approvedInput
      ? approvedInput.npaProvisionHeld.minus(derivedNpaProvStr).toFixed(2)
      : '0.00';
    if (approvedInput && npaGrossDifference !== '0.00') {
      extraReasons.push('STATUTORY_NPA_DERIVED_DISCREPANCY');
    }
    if (approvedInput && npaProvisionDifference !== '0.00') {
      extraReasons.push('STATUTORY_PROVISION_DERIVED_DISCREPANCY');
    }

    const reviewReasons = [...snapshot.reviewReasons, ...extraReasons];

    return {
      ...snapshot,
      overallStatus: reviewReasons.length > 0 ? ('REVIEW_REQUIRED' as const) : ('COMPLIANT' as const),
      reviewReasons,
      ledgerReconciliation,
      statutoryVsDerivedDifferences: {
        npaGrossDifference,
        npaProvisionDifference,
      },
      statutoryInputId: approvedInput?.id ?? null,
      statutorySource: approvedInput ? {
        measurementDate: approvedInput.asOfDate.toISOString().slice(0, 10),
        documentRef: approvedInput.sourceDocumentRef,
        evidenceHash: approvedInput.evidenceHash,
        csReviewerReferenceRecorded: Boolean(approvedInput.csReviewerId?.trim()),
      } : null,
      derivedLoanPrincipalOutstanding: formatPaise(derivedLoanPrincipalPaise),
      derivedLoanNpaGross: derivedNpaGrossStr,
      derivedLoanProvision: derivedNpaProvStr,
      dataAvailable: Boolean(approvedInput),
      executionAllowed: false as const,
    };
  });
}

export interface NidhiBranchOperationalSummary {
  branchId: string;
  asOfTimestamp: string;
  activeMembers: number;
  fdPrincipalOutstanding: string;
  rdPrincipalOutstanding: string;
  accruedInterestPayable: string;
  loanPrincipalOutstanding: string;
  loanOverdueAmount: string;
  rdPlannedContributionsDue: string;
  cashHandoverPending: string;
  reconciliationExceptions: number;
}

export function buildNidhiManagementSummary(input: {
  requestedScope: 'branch' | 'company';
  isCompanyAuthorized: boolean;
  requestedBranchId?: string;
  branches: NidhiBranchOperationalSummary[];
}) {
  if (input.requestedScope === 'company' && !input.isCompanyAuthorized) {
    throw new Error('NIDHI_COMPANY_SCOPE_FORBIDDEN');
  }
  const scopedBranches =
    input.requestedScope === 'branch' && input.requestedBranchId
      ? input.branches.filter((b) => b.branchId === input.requestedBranchId)
      : input.branches;

  let activeMembers = 0;
  let fdPaise = BigInt(0);
  let rdPaise = BigInt(0);
  let interestPaise = BigInt(0);
  let loanPaise = BigInt(0);
  let loanOverduePaise = BigInt(0);
  let rdPlannedPaise = BigInt(0);
  let handoverPaise = BigInt(0);
  let reconciliationExceptions = 0;

  for (const b of scopedBranches) {
    activeMembers += b.activeMembers;
    fdPaise += parsePaise(b.fdPrincipalOutstanding, 'fdPrincipalOutstanding');
    rdPaise += parsePaise(b.rdPrincipalOutstanding, 'rdPrincipalOutstanding');
    interestPaise += parsePaise(b.accruedInterestPayable, 'accruedInterestPayable');
    loanPaise += parsePaise(b.loanPrincipalOutstanding, 'loanPrincipalOutstanding');
    loanOverduePaise += parsePaise(b.loanOverdueAmount, 'loanOverdueAmount');
    rdPlannedPaise += parsePaise(b.rdPlannedContributionsDue, 'rdPlannedContributionsDue');
    handoverPaise += parsePaise(b.cashHandoverPending, 'cashHandoverPending');
    reconciliationExceptions += b.reconciliationExceptions;
  }

  return {
    scope: input.requestedScope,
    branchCount: scopedBranches.length,
    activeMembers,
    fdPrincipalOutstanding: formatPaise(fdPaise),
    rdPrincipalOutstanding: formatPaise(rdPaise),
    accruedInterestPayable: formatPaise(interestPaise),
    loanPrincipalOutstanding: formatPaise(loanPaise),
    // Strictly separated from RD planned contributions per spec 11 §2
    receivables: {
      loanOverdueAmount: formatPaise(loanOverduePaise),
      rdPlannedContributionsDue: formatPaise(rdPlannedPaise),
    },
    cashHandoverPending: formatPaise(handoverPaise),
    reconciliationExceptions,
  };
}

export function buildNdh3Workpaper(input: {
  halfYearEndDate: string;
  dueDate: string | null;
  companyName: string;
  cin: string | null;
  snapshot: ReturnType<typeof buildNidhiComplianceSnapshot>;
}) {
  return {
    form: 'NDH-3' as const,
    halfYearEndDate: input.halfYearEndDate,
    statutoryDueDate: input.dueDate,
    companyName: input.companyName,
    cin: input.cin,
    filingClaim: 'WORKPAPER_ONLY_REQUIRES_CS_FILING' as const,
    verifiedByCs: false as const,
    complianceStatus: input.snapshot.overallStatus,
    reviewReasons: input.snapshot.reviewReasons,
    formFields: {
      partI_membersCount: input.snapshot.metrics.memberCount,
      partII_paidUpEquity: input.snapshot.metrics.paidUpEquityShareCapital,
      partIII_netOwnedFunds: input.snapshot.metrics.netOwnedFunds,
      partIV_totalDeposits: input.snapshot.metrics.currentDepositsOutstanding,
      partV_unencumberedDeposits: input.snapshot.metrics.eligibleUnencumberedReserve,
      partVI_npaGross: input.snapshot.metrics.npaGrossAmount,
      partVI_npaProvision: input.snapshot.metrics.npaProvisionHeld,
    },
  };
}
