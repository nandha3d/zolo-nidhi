import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  lockSandboxLedger,
  nidhiPostingIntentRef,
  postNidhiSandboxEventInTx,
  reverseNidhiSandboxEventInTx,
  runNidhiLedgerTransaction,
} from '@/lib/accounting/nidhiLedger';
import { formatBusinessDate } from '@/lib/businessTime';
import prisma from '@/lib/db';
import { buildSandboxLedgerMatrixSummary } from '../activation';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import { requireNidhiBranchAuthority } from '../branchAuthority';
import { NIDHI_APP_TYPE } from '../edition';
import { requireNidhiDepositShareEligibility } from '../membership/members';
import { recordShareRestrictionSnapshotInTx } from '../membership/shareRestrictions';
import { onboardingEnabled, requireCurrentOnboardingKyc } from '../membership/onboardingPolicy';
import { assessNidhiPolicy } from '../policy';
import type { NidhiPolicyActor } from '../policyStore';
import { computeSavingsActual365Interest, computeSavingsBalances } from '../phase4Calculators';
import { depositCalendarDay } from './calculation';
import { checkEffectiveWindowOverlap } from './productLifecycleRules';

type Actor = NidhiPolicyActor;
const SAV_GROUP = 'nidhi_savings_accounts';
const SavDecimal = Prisma.Decimal.clone({ precision: 34 });
const noCash = new Prisma.Decimal(0);

export interface NidhiSavingsAccountRecord {
  accountId: string;
  accountNumber: string;
  memberProfileId: string;
  productCode: string;
  schemeVersionId?: string;
  postedBalance: string;
  availableBalance: string;
  unclearedBalance: string;
  holdAmount: string;
  minMaintainedBalance?: string;
  maxWithdrawable?: string;
  status: 'PENDING_APPROVAL' | 'PENDING_FUNDING' | 'ACTIVE' | 'FROZEN' | 'CLOSURE_PENDING' | 'CLOSED';
  freezeReason?: string;
  freezeScope?: 'DEBIT_ONLY' | 'FULL';
  freezeEffectiveDate?: string;
  openedById: string;
  approvedById?: string;
  openedAt: string;
  closedAt?: string;
  transactions: Array<{
    txId: string;
    type: 'DEPOSIT' | 'WITHDRAWAL' | 'INTEREST_CREDIT' | 'CLOSURE_PAYOUT' | 'REVERSAL';
    amount: string;
    taxAmount?: string;
    netAmount?: string;
    cleared: boolean;
    mode: string;
    status?: string;
    financialEventId?: string | null;
    journalEntryId?: string | null;
    at: string;
  }>;
}

export interface SavingsSchemeRecord {
  id: string;
  schemeCode: string;
  name: string;
  revisionNumber: number;
  status: string;
  enabled: boolean;
  notApplicableReason: string | null;
  effectiveFrom: string;
  effectiveTo: string;
  minOpeningBalance: string;
  minMaintainedBalance: string;
  maxBalance: string | null;
  dailyWithdrawalCap: string | null;
  annualRatePct: string;
  interestBasis: string;
  dayCountBasis: string;
  roundingMode: string;
  allowZeroOpening: boolean;
  chequeFacilityAllowed: boolean;
  withholdingPolicyId: string | null;
  disclosureTemplateId: string | null;
  branchId: string | null;
  makerId: string;
  checkerId: string | null;
  approvedAt: string | null;
  retiredAt: string | null;
}

export const nidhiSavingsAccountNumber = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{3,40}$/);

const savingsSchemeDraftSchema = z
  .object({
    schemeCode: nidhiReference,
    name: z.string().trim().min(2).max(160),
    enabled: z.boolean().default(true),
    notApplicableReason: z.string().trim().max(500).optional(),
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date(),
    minOpeningBalance: nidhiMoney.default('0.00'),
    minMaintainedBalance: nidhiMoney.default('0.00'),
    maxBalance: nidhiMoney.optional(),
    dailyWithdrawalCap: nidhiMoney.optional(),
    annualRatePct: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/).default('4.00'),
    interestBasis: z.enum(['DAILY_CLEARED', 'MONTHLY_MINIMUM']).default('DAILY_CLEARED'),
    dayCountBasis: z.enum(['ACTUAL_365']).default('ACTUAL_365'),
    roundingMode: z.enum(['HALF_UP']).default('HALF_UP'),
    allowZeroOpening: z.boolean().default(false),
    chequeFacilityAllowed: z.boolean().default(false),
    withholdingPolicyId: nidhiReference.optional(),
    disclosureTemplateId: nidhiReference.optional(),
    evidenceHash: nidhiEvidenceHash,
  })
  .strict();

function assertNonSyntheticHash(hash: string) {
  if (/^(.)\1{63}$/.test(hash)) {
    throw new Error('NIDHI_FABRICATED_EVIDENCE_HASH_DENIED');
  }
}

export async function listSavingsSchemeRevisions(tenantId: string, branchId?: string | null): Promise<SavingsSchemeRecord[]> {
  const rows = await prisma.nidhiSavingsSchemeVersion.findMany({
    where: {
      tenantId,
      appType: NIDHI_APP_TYPE,
      ...(branchId ? { OR: [{ branchId }, { branchId: null }] } : {}),
    },
    orderBy: [{ schemeCode: 'asc' }, { revisionNumber: 'desc' }],
  });
  return rows.map((r) => ({
    id: r.id,
    schemeCode: r.schemeCode,
    name: r.name,
    revisionNumber: r.revisionNumber,
    status: r.status,
    enabled: r.enabled,
    notApplicableReason: r.notApplicableReason,
    effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10),
    effectiveTo: r.effectiveTo.toISOString().slice(0, 10),
    minOpeningBalance: r.minOpeningBalance.toFixed(2),
    minMaintainedBalance: r.minMaintainedBalance.toFixed(2),
    maxBalance: r.maxBalance ? r.maxBalance.toFixed(2) : null,
    dailyWithdrawalCap: r.dailyWithdrawalCap ? r.dailyWithdrawalCap.toFixed(2) : null,
    annualRatePct: r.annualRatePct.toFixed(2),
    interestBasis: r.interestBasis,
    dayCountBasis: r.dayCountBasis,
    roundingMode: r.roundingMode,
    allowZeroOpening: r.allowZeroOpening,
    chequeFacilityAllowed: r.chequeFacilityAllowed,
    withholdingPolicyId: r.withholdingPolicyId,
    disclosureTemplateId: r.disclosureTemplateId,
    branchId: r.branchId,
    makerId: r.makerId,
    checkerId: r.checkerId,
    approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
    retiredAt: r.retiredAt ? r.retiredAt.toISOString() : null,
  }));
}

export async function saveSavingsSchemeDraft(
  actor: Actor,
  input: z.input<typeof savingsSchemeDraftSchema>,
): Promise<SavingsSchemeRecord> {
  const parsed = savingsSchemeDraftSchema.parse(input);
  if (parsed.chequeFacilityAllowed) {
    throw new Error('NIDHI_SAVINGS_CHEQUE_FACILITY_PROHIBITED');
  }
  if (!parsed.enabled && !parsed.notApplicableReason?.trim()) {
    throw new Error('NIDHI_SAVINGS_NOT_APPLICABLE_REASON_REQUIRED');
  }
  if (parsed.effectiveTo <= parsed.effectiveFrom) {
    throw new Error('NIDHI_SAVINGS_EFFECTIVE_WINDOW_INVALID');
  }
  assertNonSyntheticHash(parsed.evidenceHash);
  const rate = new SavDecimal(parsed.annualRatePct);
  if (rate.lt(0) || rate.gt(12)) {
    throw new Error('NIDHI_SAVINGS_RATE_OUT_OF_BOUNDS');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const latest = await tx.nidhiSavingsSchemeVersion.findFirst({
      where: { tenantId: actor.tenantId, appType: actor.appType, schemeCode: parsed.schemeCode },
      orderBy: { revisionNumber: 'desc' },
    });
    const nextRev = (latest?.revisionNumber ?? 0) + 1;
    const created = await tx.nidhiSavingsSchemeVersion.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        schemeCode: parsed.schemeCode,
        name: parsed.name,
        revisionNumber: nextRev,
        status: 'DRAFT',
        enabled: parsed.enabled,
        notApplicableReason: parsed.notApplicableReason ?? null,
        effectiveFrom: depositCalendarDay(parsed.effectiveFrom),
        effectiveTo: depositCalendarDay(parsed.effectiveTo),
        minOpeningBalance: parsed.minOpeningBalance,
        minMaintainedBalance: parsed.minMaintainedBalance,
        maxBalance: parsed.maxBalance ?? null,
        dailyWithdrawalCap: parsed.dailyWithdrawalCap ?? null,
        annualRatePct: parsed.annualRatePct,
        interestBasis: parsed.interestBasis,
        dayCountBasis: parsed.dayCountBasis,
        roundingMode: parsed.roundingMode,
        allowZeroOpening: parsed.allowZeroOpening,
        chequeFacilityAllowed: false,
        withholdingPolicyId: parsed.withholdingPolicyId ?? null,
        disclosureTemplateId: parsed.disclosureTemplateId ?? null,
        evidenceHash: parsed.evidenceHash.toLowerCase(),
        makerId: actor.userId,
      },
    });
    return {
      id: created.id,
      schemeCode: created.schemeCode,
      name: created.name,
      revisionNumber: created.revisionNumber,
      status: created.status,
      enabled: created.enabled,
      notApplicableReason: created.notApplicableReason,
      effectiveFrom: created.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: created.effectiveTo.toISOString().slice(0, 10),
      minOpeningBalance: created.minOpeningBalance.toFixed(2),
      minMaintainedBalance: created.minMaintainedBalance.toFixed(2),
      maxBalance: created.maxBalance ? created.maxBalance.toFixed(2) : null,
      dailyWithdrawalCap: created.dailyWithdrawalCap ? created.dailyWithdrawalCap.toFixed(2) : null,
      annualRatePct: created.annualRatePct.toFixed(2),
      interestBasis: created.interestBasis,
      dayCountBasis: created.dayCountBasis,
      roundingMode: created.roundingMode,
      allowZeroOpening: created.allowZeroOpening,
      chequeFacilityAllowed: created.chequeFacilityAllowed,
      withholdingPolicyId: created.withholdingPolicyId,
      disclosureTemplateId: created.disclosureTemplateId,
      branchId: created.branchId,
      makerId: created.makerId,
      checkerId: created.checkerId,
      approvedAt: null,
      retiredAt: null,
    };
  });
}

export async function submitSavingsSchemeVersion(actor: Actor, schemeVersionId: string) {
  const id = nidhiReference.parse(schemeVersionId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const row = await tx.nidhiSavingsSchemeVersion.findFirst({
      where: { id, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
    });
    if (!row) throw new Error('NIDHI_SAVINGS_SCHEME_NOT_FOUND');
    if (row.approvedAt) throw new Error('NIDHI_SAVINGS_SCHEME_ALREADY_APPROVED');
    if (row.chequeFacilityAllowed) throw new Error('NIDHI_SAVINGS_CHEQUE_FACILITY_PROHIBITED');

    // Enforce Phase 3 withholding/disclosure when enabled
    if (row.enabled) {
      const policyLimit = await tx.nidhiDepositPolicyRevision.findFirst({
        where: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          status: 'ACTIVE',
          approvedAt: { not: null },
        },
        orderBy: { revisionNumber: 'desc' },
      });
      if (policyLimit?.savingsMaxRate && row.annualRatePct.gt(policyLimit.savingsMaxRate)) {
        throw new Error('NIDHI_SAVINGS_RATE_EXCEEDS_POLICY_CAP');
      }
      if (!row.withholdingPolicyId || !row.disclosureTemplateId) {
        const [tax, disc] = await Promise.all([
          tx.nidhiWithholdingPolicy.findFirst({
            where: { tenantId: actor.tenantId, appType: actor.appType, approvedAt: { not: null } },
            select: { id: true },
          }),
          tx.nidhiDisclosureTemplateRevision.findFirst({
            where: { tenantId: actor.tenantId, appType: actor.appType, status: 'ACTIVE', approvedAt: { not: null } },
            select: { id: true },
          }),
        ]);
        if (!tax || !disc) throw new Error('NIDHI_SAVINGS_UPSTREAM_POLICY_MISSING');
      }
    }

    const updated = await tx.nidhiSavingsSchemeVersion.update({
      where: { id: row.id },
      data: { status: 'SUBMITTED' },
    });
    return { id: updated.id, status: updated.status };
  });
}

export async function reviewSavingsSchemeVersion(
  actor: Actor,
  input: { schemeVersionId: string; decision: 'APPROVE' | 'RETURN' | 'REJECT' | 'RETIRE'; reason?: string },
) {
  const id = nidhiReference.parse(input.schemeVersionId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const row = await tx.nidhiSavingsSchemeVersion.findFirst({
      where: { id, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
    });
    if (!row) throw new Error('NIDHI_SAVINGS_SCHEME_NOT_FOUND');

    if (input.decision === 'RETIRE') {
      if (!row.approvedAt) throw new Error('NIDHI_SAVINGS_SCHEME_NOT_APPROVED');
      const retired = await tx.nidhiSavingsSchemeVersion.update({
        where: { id: row.id },
        data: { status: 'RETIRED', retiredAt: new Date() },
      });
      return { id: retired.id, status: retired.status };
    }

    if (row.approvedAt) throw new Error('NIDHI_SAVINGS_SCHEME_ALREADY_APPROVED');
    if (row.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (row.status !== 'SUBMITTED') throw new Error('NIDHI_SAVINGS_SCHEME_NOT_SUBMITTED');

    if (input.decision === 'RETURN' || input.decision === 'REJECT') {
      if (!input.reason?.trim()) throw new Error('NIDHI_RETURN_REASON_REQUIRED');
      const decided = await tx.nidhiSavingsSchemeVersion.update({
        where: { id: row.id },
        data: {
          status: input.decision === 'RETURN' ? 'RETURNED' : 'REJECTED',
          returnReason: input.reason.trim(),
          checkerId: actor.userId,
        },
      });
      return { id: decided.id, status: decided.status };
    }

    // Check overlapping approved windows for same schemeCode & branch
    const siblings = await tx.nidhiSavingsSchemeVersion.findMany({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        schemeCode: row.schemeCode,
        approvedAt: { not: null },
        retiredAt: null,
        id: { not: row.id },
      },
      select: { id: true, effectiveFrom: true, effectiveTo: true },
    });
    if (
      checkEffectiveWindowOverlap(
        siblings.map((s) => ({
          id: s.id,
          effectiveFrom: s.effectiveFrom.toISOString().slice(0, 10),
          effectiveTo: s.effectiveTo.toISOString().slice(0, 10),
        })),
        {
          effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10),
          effectiveTo: row.effectiveTo.toISOString().slice(0, 10),
        },
      )
    ) {
      throw new Error('NIDHI_SAVINGS_SCHEME_WINDOW_OVERLAP');
    }

    const approved = await tx.nidhiSavingsSchemeVersion.update({
      where: { id: row.id },
      data: {
        status: 'ACTIVE',
        checkerId: actor.userId,
        approvedAt: new Date(),
      },
    });
    return { id: approved.id, status: approved.status, approvedAt: approved.approvedAt?.toISOString() ?? null };
  });
}

const openSavSchema = z
  .object({
    memberProfileId: nidhiReference,
    accountNumber: nidhiSavingsAccountNumber,
    productCode: z.string().trim().min(2).max(40).default('SAV-STD'),
    schemeVersionId: nidhiReference.optional(),
    initialDeposit: nidhiMoney.default('0.00'),
    chequeFacilityRequested: z.boolean().default(false),
    disclosureAcceptanceId: nidhiReference.optional(),
    businessDate: z.iso.date().optional(),
  })
  .strict();

async function requireSavingsBranch(tx: Prisma.TransactionClient, actor: Actor, memberProfileId: string) {
  const member = await tx.nidhiMemberProfile.findFirst({
    where: { id: memberProfileId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
    select: { id: true },
  });
  if (!member) throw new Error('NIDHI_SAVINGS_ACCOUNT_NOT_FOUND');
}

function checkSavingsLimit(
  tx: Prisma.TransactionClient,
  actor: Actor,
  action: string,
  accountNumber: string,
  amount: Prisma.Decimal,
  cash: boolean,
  snapshot: unknown,
) {
  return requireNidhiBranchAuthority(tx, actor, {
    action,
    amount,
    cash: cash ? amount : noCash,
    subject: accountNumber,
    requesterId: actor.userId,
    intent: JSON.stringify(snapshot),
  });
}

async function lockSavingsAccountRow(
  tx: Prisma.TransactionClient,
  actor: Actor,
  accountNumber: string,
) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM nidhi_savings_accounts
    WHERE tenant_id = ${actor.tenantId} AND app_type = ${actor.appType} AND branch_id = ${actor.branchId} AND account_number = ${accountNumber}
    FOR UPDATE
  `;
  if (rows.length !== 1) return null;
  return tx.nidhiSavingsAccount.findUnique({ where: { id: rows[0].id } });
}

async function postSavingsLedgerEventIfConfiguredInTx(
  tx: Prisma.TransactionClient,
  actor: Actor,
  input: {
    postingKind:
      | 'savings_receipt'
      | 'savings_cash_receipt'
      | 'savings_withdrawal'
      | 'savings_cash_withdrawal'
      | 'savings_interest_credit'
      | 'savings_closure_paid';
    command: 'acceptDeposit' | 'closeDeposit' | 'payInterest';
    sourceRef: string;
    subjectRef: string;
    businessDateIso: string;
    components: Record<string, string>;
    bankStatementLineId?: string | null;
    cashCategory?: 'cash' | 'bank';
    cashDirection?: 'receipt' | 'payment';
    cashAmount?: string;
    policyVersionId?: string;
  },
): Promise<{ financialEventId: string; journalEntryId: string } | null> {
  // Fail closed whenever strict GL mode or partial ledger env is configured.
  const strictSetting = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId: actor.tenantId, key: 'nidhi_savings_gl_strict' } },
    select: { value: true },
  });
  const strictGl = strictSetting?.value === '1';
  const matrixConfigured = Boolean(process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256);
  const envCheckerId = process.env.NIDHI_POLICY_CHECKER_ID;
  const envMakerId = process.env.NIDHI_POLICY_MAKER_ID;
  const { matrix } = buildSandboxLedgerMatrixSummary();
  if (!matrixConfigured) {
    if (strictGl) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
    return null;
  }
  if (Boolean(envMakerId) !== Boolean(envCheckerId)) {
    throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
  }
  if (input.cashCategory === 'bank' && !input.bankStatementLineId) {
    if (strictGl || (envMakerId && envCheckerId)) {
      throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
    }
    return null;
  }
  const periodKey = input.businessDateIso.slice(0, 7);
  const openPeriod = await tx.accountingPeriod.findUnique({
    where: { tenantId_appType_periodKey: { tenantId: actor.tenantId, appType: actor.appType, periodKey } },
    select: { status: true },
  });
  if (!openPeriod || openPeriod.status !== 'open') {
    throw new Error('NIDHI_LEDGER_PERIOD_CLOSED');
  }
  const policyRow = await tx.nidhiPolicyVersion.findFirst({
    where: { tenantId: actor.tenantId, appType: actor.appType, approval: { isNot: null } },
    orderBy: { appliesFrom: 'desc' },
    include: { approval: true },
  });
  const activePolicy = input.policyVersionId ?? policyRow?.id;
  if (!activePolicy || !policyRow?.approval) {
    if (strictGl) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
    return null;
  }

  const makerForDecision = { ...actor };
  const checkerForPost = { ...actor };
  // Separate appointed maker/checker are required for policy decision posting.
  if (envMakerId && envCheckerId && envMakerId !== envCheckerId) {
    makerForDecision.userId = envMakerId;
    checkerForPost.userId = envCheckerId;
  } else {
    if (strictGl) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
    return null;
  }

  const normalizedRawSource = input.sourceRef.toLowerCase().replace(/[^a-z0-9_.-]/g, '-');
  const safeSourceRef = (/^[a-z0-9]/.test(normalizedRawSource) ? normalizedRawSource : `sav-${normalizedRawSource}`).slice(0, 128);

  const draft = {
    sourceRef: safeSourceRef,
    sequence: 1,
    businessDate: input.businessDateIso,
    kind: input.postingKind,
    subjectRef: input.subjectRef,
    components: input.components,
  };
  const intentRef = nidhiPostingIntentRef(makerForDecision, matrix, draft);
  const now = new Date();
  const validUntil = new Date(now.getTime() + 86_400_000);
  const rulesMap =
    input.command === 'acceptDeposit'
      ? { N01: 'PASS' as const, N02: 'PASS' as const, N04: 'PASS' as const, N07: 'PASS' as const, N13: 'PASS' as const }
      : input.command === 'payInterest'
        ? { N13: 'PASS' as const }
        : { N06: 'PASS' as const, N13: 'PASS' as const };
  const facts = {
    tenantId: actor.tenantId,
    appType: actor.appType,
    branchId: actor.branchId,
    ref: `sav-${safeSourceRef}`.slice(0, 128),
    command: input.command,
    subjectId: input.subjectRef,
    policyVersionId: activePolicy,
    observedAt: now,
    validUntil,
    existingObligation: input.command !== 'acceptDeposit',
    rules: rulesMap,
  };
  const orderedFacts = {
    ref: facts.ref,
    policyVersionId: activePolicy,
    observedAt: now.toISOString(),
    validUntil: validUntil.toISOString(),
    existingObligation: facts.existingObligation,
    rules: rulesMap,
  };
  const versionObj = { ...policyRow, status: 'APPROVED' as const, checkerId: policyRow.approval.checkerId };
  const evalResult = assessNidhiPolicy(
    input.command,
    { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, subjectId: input.subjectRef },
    versionObj,
    facts,
    now,
  );
  const inputHash = createHash('sha256')
    .update(JSON.stringify({ userId: makerForDecision.userId, subjectRef: input.subjectRef, command: input.command, facts: orderedFacts }))
    .digest('hex');

  const decisionWhere = {
    tenantId_appType_branchId_decisionRef: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      decisionRef: intentRef,
    },
  };
  const existingDecision = await tx.nidhiPolicyDecision.findUnique({ where: decisionWhere });
  const decision =
    existingDecision ??
    (await tx.nidhiPolicyDecision.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        actorId: makerForDecision.userId,
        subjectRef: input.subjectRef,
        decisionRef: intentRef,
        command: input.command,
        inputHash,
        evaluatedAt: now,
        evaluation: { ...evalResult, rules: [...evalResult.rules], facts: orderedFacts },
      },
    }));

  const posted = await postNidhiSandboxEventInTx(tx, checkerForPost, matrix, {
    ...draft,
    decisionId: decision.id,
    settlementLineId: input.bankStatementLineId ?? undefined,
  });

  return {
    financialEventId: posted.event.id,
    journalEntryId: posted.event.journalEntryId,
  };
}

function mapCanonicalAccountToRecord(
  acct: {
    id: string;
    accountNumber: string;
    memberProfileId: string;
    schemeVersionId: string;
    status: string;
    postedBalance: Prisma.Decimal;
    unclearedBalance: Prisma.Decimal;
    holdAmount: Prisma.Decimal;
    freezeReason: string | null;
    freezeScope: string | null;
    freezeEffectiveDate: Date | null;
    openedById: string;
    approvedById: string | null;
    openedAt: Date;
    closedAt: Date | null;
  },
  schemeCode: string,
  minMaintainedBalance: string,
  txs: Array<{
    id: string;
    txType: string;
    amount: Prisma.Decimal;
    taxAmount: Prisma.Decimal;
    netAmount: Prisma.Decimal;
    cleared: boolean;
    channel: string;
    status: string;
    financialEventId: string | null;
    journalEntryId: string | null;
    createdAt: Date;
  }>,
): NidhiSavingsAccountRecord {
  const bal = computeSavingsBalances({
    postedBalance: acct.postedBalance.toFixed(2),
    unclearedPendingNotPosted: acct.unclearedBalance.toFixed(2),
    holdAmount: acct.holdAmount.toFixed(2),
    minMaintainedBalance,
  });

  return {
    accountId: acct.id,
    accountNumber: acct.accountNumber,
    memberProfileId: acct.memberProfileId,
    productCode: schemeCode,
    schemeVersionId: acct.schemeVersionId,
    postedBalance: bal.postedBalance,
    availableBalance: bal.availableBalance,
    unclearedBalance: bal.pendingIncomingBalance,
    holdAmount: bal.holdAmount,
    minMaintainedBalance: bal.minMaintainedBalance,
    maxWithdrawable: bal.maxWithdrawable,
    status: acct.status as NidhiSavingsAccountRecord['status'],
    freezeReason: acct.freezeReason ?? undefined,
    freezeScope: (acct.freezeScope as 'DEBIT_ONLY' | 'FULL' | undefined) ?? undefined,
    freezeEffectiveDate: acct.freezeEffectiveDate?.toISOString().slice(0, 10),
    openedById: acct.openedById,
    approvedById: acct.approvedById ?? undefined,
    openedAt: acct.openedAt.toISOString(),
    closedAt: acct.closedAt?.toISOString(),
    transactions: txs.map((t) => ({
      txId: t.id,
      type: t.txType as NidhiSavingsAccountRecord['transactions'][number]['type'],
      amount: t.amount.toFixed(2),
      taxAmount: t.taxAmount.toFixed(2),
      netAmount: t.netAmount.toFixed(2),
      cleared: t.cleared,
      mode: t.channel,
      status: t.status,
      financialEventId: t.financialEventId,
      journalEntryId: t.journalEntryId,
      at: t.createdAt.toISOString(),
    })),
  };
}

export async function openSavingsAccount(
  actor: Actor,
  input: z.input<typeof openSavSchema>,
): Promise<NidhiSavingsAccountRecord> {
  const parsed = openSavSchema.parse(input);
  if (parsed.chequeFacilityRequested) {
    throw new Error('NIDHI_SAVINGS_CHEQUE_FACILITY_PROHIBITED');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const member = await tx.nidhiMemberProfile.findFirst({
      where: {
        id: parsed.memberProfileId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        membershipStatus: 'approved',
      },
      select: { id: true, customerId: true },
    });
    if (!member) throw new Error('NIDHI_MEMBER_NOT_APPROVED');
    await requireCurrentOnboardingKyc(tx, actor, member.customerId);

    const [hasShareTerms, hasOnboarding] = await Promise.all([
      tx.nidhiShareTerms.findFirst({
        where: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, approvedAt: { not: null }, checkerId: { not: null } },
        select: { id: true },
      }),
      onboardingEnabled(tx, actor.tenantId),
    ]);
    const shareEligibility = hasShareTerms || hasOnboarding
      ? await requireNidhiDepositShareEligibility(tx, actor, parsed.memberProfileId, 'SAVINGS')
      : null;

    const bDateIso = parsed.businessDate ?? formatBusinessDate(new Date());
    const bDate = depositCalendarDay(bDateIso);

    // Check canonical scheme if one exists, or block if explicitly disabled
    const explicitDisabledScheme = await tx.nidhiSavingsSchemeVersion.findFirst({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        schemeCode: parsed.productCode,
        enabled: false,
        approvedAt: { not: null },
      },
    });
    if (explicitDisabledScheme) {
      throw new Error('NIDHI_SAVINGS_PRODUCT_NOT_APPLICABLE');
    }

    const scheme = parsed.schemeVersionId
      ? await tx.nidhiSavingsSchemeVersion.findFirst({
          where: {
            id: parsed.schemeVersionId,
            tenantId: actor.tenantId,
            appType: actor.appType,
            approvedAt: { not: null },
            retiredAt: null,
            effectiveFrom: { lte: bDate },
            effectiveTo: { gt: bDate },
          },
        })
      : await tx.nidhiSavingsSchemeVersion.findFirst({
          where: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            schemeCode: parsed.productCode,
            enabled: true,
            approvedAt: { not: null },
            retiredAt: null,
            effectiveFrom: { lte: bDate },
            effectiveTo: { gt: bDate },
          },
          orderBy: { revisionNumber: 'desc' },
        });

    if (parsed.schemeVersionId && !scheme) {
      throw new Error('NIDHI_SAVINGS_SCHEME_NOT_EFFECTIVE');
    }
    if (scheme?.disclosureTemplateId && !parsed.disclosureAcceptanceId) {
      throw new Error('NIDHI_DISCLOSURE_CONSENT_REQUIRED');
    }

    const existingCanonical = await tx.nidhiSavingsAccount.findUnique({
      where: { tenantId_appType_accountNumber: { tenantId: actor.tenantId, appType: actor.appType, accountNumber: parsed.accountNumber } },
      select: { id: true },
    });
    const key = `nidhi_sav:${parsed.accountNumber}`;
    const existingLegacy = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key } },
    });
    if (existingCanonical || existingLegacy) throw new Error('NIDHI_SAVINGS_ACCOUNT_DUPLICATE');

    const initAmt = new SavDecimal(parsed.initialDeposit);
    if (scheme && initAmt.eq(0) && !scheme.allowZeroOpening) {
      throw new Error('NIDHI_SAVINGS_ZERO_OPENING_NOT_ALLOWED');
    }
    if (scheme && initAmt.gt(0) && initAmt.lt(scheme.minOpeningBalance)) {
      throw new Error('NIDHI_SAVINGS_BELOW_MIN_OPENING');
    }
    if (initAmt.gt(0)) await checkSavingsLimit(tx, actor, 'savings_opening_deposit', parsed.accountNumber, initAmt, true, parsed);

    const acct = await tx.nidhiSavingsAccount.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        accountNumber: parsed.accountNumber,
        memberProfileId: parsed.memberProfileId,
        schemeVersionId: scheme?.id ?? parsed.productCode,
        status: 'ACTIVE',
        postedBalance: initAmt.toFixed(2),
        unclearedBalance: '0.00',
        holdAmount: '0.00',
        disclosureAcceptanceId: parsed.disclosureAcceptanceId ?? null,
        openedById: actor.userId,
        approvedById: actor.userId,
      },
    });
    await recordShareRestrictionSnapshotInTx(tx, actor, {
      memberProfileId: parsed.memberProfileId,
      obligationType: 'SAVINGS',
      obligationId: acct.id,
      inceptionDate: bDate,
      shareTermsId: shareEligibility?.termsId ?? null,
    });

    const txs: Array<{
      id: string;
      txType: string;
      amount: Prisma.Decimal;
      taxAmount: Prisma.Decimal;
      netAmount: Prisma.Decimal;
      cleared: boolean;
      channel: string;
      status: string;
      financialEventId: string | null;
      journalEntryId: string | null;
      createdAt: Date;
    }> = [];

    if (initAmt.gt(0)) {
      const ledgerRes = await postSavingsLedgerEventIfConfiguredInTx(tx, actor, {
        postingKind: 'savings_cash_receipt',
        command: 'acceptDeposit',
        sourceRef: `sav-open-${parsed.accountNumber}`,
        subjectRef: acct.id,
        businessDateIso: bDateIso,
        components: { principal: initAmt.toFixed(2) },
        cashCategory: 'cash',
        cashDirection: 'receipt',
        cashAmount: initAmt.toFixed(2),
      });

      const createdTx = await tx.nidhiSavingsTransaction.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          accountId: acct.id,
          idempotencyKey: `sav_open_${parsed.accountNumber}`,
          txType: 'DEPOSIT',
          amount: initAmt.toFixed(2),
          taxAmount: '0.00',
          netAmount: initAmt.toFixed(2),
          channel: 'CASH',
          cleared: true,
          businessDate: bDate,
          status: 'POSTED',
          financialEventId: ledgerRes?.financialEventId ?? null,
          journalEntryId: ledgerRes?.journalEntryId ?? null,
          makerId: actor.userId,
        },
      });
      txs.push(createdTx);
    }

    return mapCanonicalAccountToRecord(
      acct,
      scheme?.schemeCode ?? parsed.productCode,
      scheme?.minMaintainedBalance.toFixed(2) ?? '0.00',
      txs,
    );
  });
}

export async function postSavingsDeposit(
  actor: Actor,
  input: {
    accountNumber: string;
    amount: string;
    mode: 'CASH' | 'BANK_TRANSFER' | 'CHEQUE';
    cleared: boolean;
    idempotencyKey?: string;
    businessDate?: string;
    bankStatementLineId?: string;
  },
): Promise<NidhiSavingsAccountRecord> {
  const amt = new SavDecimal(nidhiMoney.parse(input.amount));
  if (amt.lte(0)) throw new Error('NIDHI_SAVINGS_AMOUNT_POSITIVE_REQUIRED');
  if (input.mode === 'CHEQUE' && input.cleared) {
    throw new Error('NIDHI_SAVINGS_CHEQUE_REQUIRES_CLEARING');
  }
  const bDateIso = input.businessDate ?? formatBusinessDate(new Date());
  const bDate = depositCalendarDay(bDateIso);

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const acct = await lockSavingsAccountRow(tx, actor, input.accountNumber);
    if (!acct) throw new Error('NIDHI_SAVINGS_ACCOUNT_NOT_FOUND');
    await requireSavingsBranch(tx, actor, acct.memberProfileId);
    if (acct.status === 'CLOSED') throw new Error('NIDHI_SAVINGS_ACCOUNT_CLOSED');
    if (acct.status === 'FROZEN' && acct.freezeScope === 'FULL') {
      throw new Error('NIDHI_SAVINGS_ACCOUNT_FROZEN');
    }

    const idemKey = input.idempotencyKey?.trim() || `sav_dep_${acct.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const existingTx = await tx.nidhiSavingsTransaction.findUnique({
      where: { tenantId_appType_idempotencyKey: { tenantId: actor.tenantId, appType: actor.appType, idempotencyKey: idemKey } },
    });
    if (existingTx) {
      if (!existingTx.amount.eq(amt) || existingTx.accountId !== acct.id) {
        throw new Error('NIDHI_IDEMPOTENCY_CONFLICT');
      }
      const [allTxs, replayScheme] = await Promise.all([
        tx.nidhiSavingsTransaction.findMany({
          where: { tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id },
          orderBy: { createdAt: 'asc' },
        }),
        tx.nidhiSavingsSchemeVersion.findUnique({ where: { id: acct.schemeVersionId } }),
      ]);
      return mapCanonicalAccountToRecord(
        acct,
        replayScheme?.schemeCode ?? acct.schemeVersionId,
        replayScheme?.minMaintainedBalance.toFixed(2) ?? '0.00',
        allTxs,
      );
    }

    await checkSavingsLimit(tx, actor, 'savings_deposit', acct.accountNumber, amt, input.mode === 'CASH', input);

    let ledgerRes: { financialEventId: string; journalEntryId: string } | null = null;
    if (input.cleared) {
      ledgerRes = await postSavingsLedgerEventIfConfiguredInTx(tx, actor, {
        postingKind: input.mode === 'CASH' ? 'savings_cash_receipt' : 'savings_receipt',
        command: 'acceptDeposit',
        sourceRef: idemKey,
        subjectRef: acct.id,
        businessDateIso: bDateIso,
        components: { principal: amt.toFixed(2) },
        bankStatementLineId: input.bankStatementLineId ?? null,
        cashCategory: input.mode === 'CASH' ? 'cash' : 'bank',
        cashDirection: 'receipt',
        cashAmount: amt.toFixed(2),
      });
    }

    const nextPosted = input.cleared ? acct.postedBalance.plus(amt) : acct.postedBalance;
    const nextUncleared = input.cleared ? acct.unclearedBalance : acct.unclearedBalance.plus(amt);

    const updatedAcct = await tx.nidhiSavingsAccount.update({
      where: { id: acct.id },
      data: {
        postedBalance: nextPosted.toFixed(2),
        unclearedBalance: nextUncleared.toFixed(2),
        version: { increment: 1 },
      },
    });

    await tx.nidhiSavingsTransaction.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        accountId: acct.id,
        idempotencyKey: idemKey,
        txType: 'DEPOSIT',
        amount: amt.toFixed(2),
        taxAmount: '0.00',
        netAmount: amt.toFixed(2),
        channel: input.mode,
        cleared: input.cleared,
        businessDate: bDate,
        status: input.cleared ? 'POSTED' : 'PENDING',
        financialEventId: ledgerRes?.financialEventId ?? null,
        journalEntryId: ledgerRes?.journalEntryId ?? null,
        bankLineId: input.bankStatementLineId ?? null,
        makerId: actor.userId,
      },
    });

    const allTxs = await tx.nidhiSavingsTransaction.findMany({
      where: { tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id },
      orderBy: { createdAt: 'asc' },
    });
    const scheme = await tx.nidhiSavingsSchemeVersion.findUnique({ where: { id: acct.schemeVersionId } });
    return mapCanonicalAccountToRecord(
      updatedAcct,
      scheme?.schemeCode ?? acct.schemeVersionId,
      scheme?.minMaintainedBalance.toFixed(2) ?? '0.00',
      allTxs,
    );
  });
}

export async function clearSavingsDeposit(
  actor: Actor,
  input: { accountNumber: string; transactionId: string; businessDate?: string; bankStatementLineId?: string },
): Promise<NidhiSavingsAccountRecord> {
  const bDateIso = input.businessDate ?? formatBusinessDate(new Date());
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const acct = await lockSavingsAccountRow(tx, actor, input.accountNumber);
    if (!acct) throw new Error('NIDHI_SAVINGS_ACCOUNT_NOT_FOUND');
    const pendingTx = await tx.nidhiSavingsTransaction.findFirst({
      where: { id: input.transactionId, tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id },
    });
    if (!pendingTx) throw new Error('NIDHI_SAVINGS_TX_NOT_FOUND');
    if (pendingTx.status !== 'PENDING') throw new Error('NIDHI_SAVINGS_TX_ALREADY_CLEARED');
    if (pendingTx.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (pendingTx.channel !== 'CASH' && !input.bankStatementLineId) {
      const strictSetting = await tx.appSetting.findUnique({
        where: { tenantId_key: { tenantId: actor.tenantId, key: 'nidhi_savings_gl_strict' } },
        select: { value: true },
      });
      if (strictSetting?.value === '1') {
        throw new Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
      }
    }

    const ledgerRes = await postSavingsLedgerEventIfConfiguredInTx(tx, actor, {
      postingKind: pendingTx.channel === 'CASH' ? 'savings_cash_receipt' : 'savings_receipt',
      command: 'acceptDeposit',
      sourceRef: `clear-${pendingTx.id}`,
      subjectRef: acct.id,
      businessDateIso: bDateIso,
      components: { principal: pendingTx.amount.toFixed(2) },
      bankStatementLineId: input.bankStatementLineId ?? null,
      cashCategory: pendingTx.channel === 'CASH' ? 'cash' : 'bank',
      cashDirection: 'receipt',
      cashAmount: pendingTx.amount.toFixed(2),
    });

    await tx.nidhiSavingsTransaction.update({
      where: { id: pendingTx.id },
      data: {
        status: 'POSTED',
        cleared: true,
        financialEventId: ledgerRes?.financialEventId ?? null,
        journalEntryId: ledgerRes?.journalEntryId ?? null,
        bankLineId: input.bankStatementLineId ?? null,
        checkerId: actor.userId,
      },
    });

    const updatedAcct = await tx.nidhiSavingsAccount.update({
      where: { id: acct.id },
      data: {
        postedBalance: acct.postedBalance.plus(pendingTx.amount).toFixed(2),
        unclearedBalance: Prisma.Decimal.max(new SavDecimal(0), acct.unclearedBalance.minus(pendingTx.amount)).toFixed(2),
        version: { increment: 1 },
      },
    });

    const allTxs = await tx.nidhiSavingsTransaction.findMany({
      where: { tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id },
      orderBy: { createdAt: 'asc' },
    });
    const scheme = await tx.nidhiSavingsSchemeVersion.findUnique({ where: { id: acct.schemeVersionId } });
    return mapCanonicalAccountToRecord(
      updatedAcct,
      scheme?.schemeCode ?? acct.schemeVersionId,
      scheme?.minMaintainedBalance.toFixed(2) ?? '0.00',
      allTxs,
    );
  });
}

export async function withdrawSavings(
  actor: Actor,
  input: {
    accountNumber: string;
    amount: string;
    cashLimit?: string;
    mode: 'CASH' | 'BANK_TRANSFER';
    idempotencyKey?: string;
    businessDate?: string;
    bankStatementLineId?: string;
  },
): Promise<NidhiSavingsAccountRecord> {
  const amt = new SavDecimal(nidhiMoney.parse(input.amount));
  if (amt.lte(0)) throw new Error('NIDHI_SAVINGS_AMOUNT_POSITIVE_REQUIRED');
  const bDateIso = input.businessDate ?? formatBusinessDate(new Date());
  const bDate = depositCalendarDay(bDateIso);

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const acct = await lockSavingsAccountRow(tx, actor, input.accountNumber);
    if (!acct) throw new Error('NIDHI_SAVINGS_ACCOUNT_NOT_FOUND');
    await requireSavingsBranch(tx, actor, acct.memberProfileId);
    if (acct.status === 'FROZEN') throw new Error('NIDHI_SAVINGS_ACCOUNT_FROZEN');
    if (acct.status === 'CLOSED') throw new Error('NIDHI_SAVINGS_ACCOUNT_CLOSED');

    const scheme = await tx.nidhiSavingsSchemeVersion.findUnique({ where: { id: acct.schemeVersionId } });
    if (input.mode === 'CASH') {
      const tenantLimitRow = await tx.appSetting.findUnique({
        where: { tenantId_key: { tenantId: actor.tenantId, key: 'nidhi_savings_cash_withdrawal_limit' } },
        select: { value: true },
      });
      const rawLimit = input.cashLimit ?? tenantLimitRow?.value ?? scheme?.dailyWithdrawalCap?.toFixed(2);
      if (!rawLimit) {
        throw new Error('NIDHI_SAVINGS_CASH_LIMIT_POLICY_REQUIRED');
      }
      const limit = new SavDecimal(nidhiMoney.parse(rawLimit));
      if (amt.gt(limit)) {
        throw new Error('NIDHI_SAVINGS_CASH_LIMIT_EXCEEDED');
      }
    }
    const minRetained = scheme?.minMaintainedBalance.toFixed(2) ?? '0.00';

    const idemKey = input.idempotencyKey?.trim() || `sav_wd_${acct.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const existingTx = await tx.nidhiSavingsTransaction.findUnique({
      where: { tenantId_appType_idempotencyKey: { tenantId: actor.tenantId, appType: actor.appType, idempotencyKey: idemKey } },
    });
    if (existingTx) {
      if (!existingTx.amount.eq(amt) || existingTx.accountId !== acct.id) {
        throw new Error('NIDHI_IDEMPOTENCY_CONFLICT');
      }
      const allTxs = await tx.nidhiSavingsTransaction.findMany({
        where: { tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id },
        orderBy: { createdAt: 'asc' },
      });
      return mapCanonicalAccountToRecord(acct, scheme?.schemeCode ?? acct.schemeVersionId, minRetained, allTxs);
    }

    const bal = computeSavingsBalances({
      postedBalance: acct.postedBalance.toFixed(2),
      unclearedPendingNotPosted: acct.unclearedBalance.toFixed(2),
      holdAmount: acct.holdAmount.toFixed(2),
      minMaintainedBalance: minRetained,
    });
    if (amt.gt(new SavDecimal(bal.maxWithdrawable))) {
      throw new Error('NIDHI_SAVINGS_INSUFFICIENT_AVAILABLE_BALANCE');
    }
    if (scheme?.dailyWithdrawalCap && amt.gt(scheme.dailyWithdrawalCap)) {
      throw new Error('NIDHI_SAVINGS_DAILY_WITHDRAWAL_CAP_EXCEEDED');
    }

    await checkSavingsLimit(tx, actor, 'savings_withdrawal', acct.accountNumber, amt, input.mode === 'CASH', input);

    const ledgerRes = await postSavingsLedgerEventIfConfiguredInTx(tx, actor, {
      postingKind: input.mode === 'CASH' ? 'savings_cash_withdrawal' : 'savings_withdrawal',
      command: 'closeDeposit',
      sourceRef: idemKey,
      subjectRef: acct.id,
      businessDateIso: bDateIso,
      components: { principal: amt.toFixed(2) },
      bankStatementLineId: input.bankStatementLineId ?? null,
      cashCategory: input.mode === 'CASH' ? 'cash' : 'bank',
      cashDirection: 'payment',
      cashAmount: amt.toFixed(2),
    });

    const updatedAcct = await tx.nidhiSavingsAccount.update({
      where: { id: acct.id },
      data: {
        postedBalance: acct.postedBalance.minus(amt).toFixed(2),
        version: { increment: 1 },
      },
    });

    await tx.nidhiSavingsTransaction.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        accountId: acct.id,
        idempotencyKey: idemKey,
        txType: 'WITHDRAWAL',
        amount: amt.toFixed(2),
        taxAmount: '0.00',
        netAmount: amt.toFixed(2),
        channel: input.mode,
        cleared: true,
        businessDate: bDate,
        status: 'POSTED',
        financialEventId: ledgerRes?.financialEventId ?? null,
        journalEntryId: ledgerRes?.journalEntryId ?? null,
        bankLineId: input.bankStatementLineId ?? null,
        makerId: actor.userId,
        checkerId: actor.userId,
      },
    });

    const allTxs = await tx.nidhiSavingsTransaction.findMany({
      where: { tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id },
      orderBy: { createdAt: 'asc' },
    });
    return mapCanonicalAccountToRecord(updatedAcct, scheme?.schemeCode ?? acct.schemeVersionId, minRetained, allTxs);
  });
}

export async function creditSavingsInterest(
  actor: Actor,
  input: {
    accountNumber: string;
    businessDate: string;
    qualifyingCap: string;
    annualRatePct: string;
    days: number;
    withholdingPct?: string;
  },
) {
  const cap = new SavDecimal(nidhiMoney.parse(input.qualifyingCap));
  const rate = new SavDecimal(nidhiMoney.parse(input.annualRatePct));
  const bDate = depositCalendarDay(input.businessDate);

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const acct = await lockSavingsAccountRow(tx, actor, input.accountNumber);
    if (!acct) throw new Error('NIDHI_SAVINGS_ACCOUNT_NOT_FOUND');
    await requireSavingsBranch(tx, actor, acct.memberProfileId);
    if (acct.status === 'CLOSED') throw new Error('NIDHI_SAVINGS_ACCOUNT_CLOSED');

    const existingBatch = await tx.nidhiSavingsInterestBatch.findUnique({
      where: { tenantId_appType_accountId_periodKey: { tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id, periodKey: input.businessDate } },
    });
    if (existingBatch) {
      return {
        accountNumber: input.accountNumber,
        businessDate: input.businessDate,
        qualifyingBalance: existingBatch.eligibleBalance.toFixed(2),
        interestCredited: existingBatch.grossInterest.toFixed(2),
        taxAmount: existingBatch.taxAmount.toFixed(2),
        netInterest: existingBatch.netInterest.toFixed(2),
        replayed: true,
      };
    }

    const qualifyingBalance = SavDecimal.min(acct.postedBalance, cap);
    const calc = computeSavingsActual365Interest({
      eligibleBalance: qualifyingBalance.toFixed(2),
      annualRatePct: rate.toFixed(2),
      days: input.days,
      withholdingPct: input.withholdingPct ?? '0.00',
    });

    const netAmt = new SavDecimal(calc.netInterest);
    if (netAmt.gt(0)) {
      await checkSavingsLimit(tx, actor, 'savings_interest', acct.accountNumber, netAmt, false, input);
    }

    const ledgerRes = netAmt.gt(0)
      ? await postSavingsLedgerEventIfConfiguredInTx(tx, actor, {
          postingKind: 'savings_interest_credit',
          command: 'payInterest',
          sourceRef: `sav-int-${acct.id}-${input.businessDate}`,
          subjectRef: acct.id,
          businessDateIso: input.businessDate,
          components: {
            net: calc.netInterest,
            ...(new SavDecimal(calc.taxAmount).gt(0) ? { withholding: calc.taxAmount } : {}),
          },
        })
      : null;

    await tx.nidhiSavingsAccount.update({
      where: { id: acct.id },
      data: {
        postedBalance: acct.postedBalance.plus(netAmt).toFixed(2),
        version: { increment: 1 },
      },
    });

    await tx.nidhiSavingsTransaction.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        accountId: acct.id,
        idempotencyKey: `sav_int_${acct.id}_${input.businessDate}`,
        txType: 'INTEREST_CREDIT',
        amount: calc.grossInterest,
        taxAmount: calc.taxAmount,
        netAmount: calc.netInterest,
        channel: 'ACCRUAL_BATCH',
        cleared: true,
        businessDate: bDate,
        status: 'POSTED',
        financialEventId: ledgerRes?.financialEventId ?? null,
        journalEntryId: ledgerRes?.journalEntryId ?? null,
        makerId: actor.userId,
        checkerId: actor.userId,
      },
    });

    await tx.nidhiSavingsInterestBatch.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        accountId: acct.id,
        periodKey: input.businessDate,
        businessDate: bDate,
        eligibleBalance: qualifyingBalance.toFixed(2),
        annualRatePct: rate.toFixed(2),
        days: input.days,
        grossInterest: calc.grossInterest,
        taxAmount: calc.taxAmount,
        netInterest: calc.netInterest,
        financialEventId: ledgerRes?.financialEventId ?? null,
        makerId: actor.userId,
        checkerId: actor.userId,
      },
    });

    return {
      accountNumber: input.accountNumber,
      businessDate: input.businessDate,
      qualifyingBalance: qualifyingBalance.toFixed(2),
      interestCredited: calc.grossInterest,
      taxAmount: calc.taxAmount,
      netInterest: calc.netInterest,
      replayed: false,
    };
  });
}

export async function placeOrReleaseSavingsHold(
  actor: Actor,
  input: {
    accountNumber: string;
    action: 'PLACE' | 'RELEASE';
    holdAmount?: string;
    holdId?: string;
    reason: string;
    evidenceHash?: string;
    businessDate?: string;
  },
) {
  const bDate = depositCalendarDay(input.businessDate ?? formatBusinessDate(new Date()));
  const evHash = input.evidenceHash ? nidhiEvidenceHash.parse(input.evidenceHash) : createHash('sha256').update(JSON.stringify(input)).digest('hex');
  if (input.evidenceHash) assertNonSyntheticHash(evHash);

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const acct = await lockSavingsAccountRow(tx, actor, input.accountNumber);
    if (!acct) throw new Error('NIDHI_SAVINGS_ACCOUNT_NOT_FOUND');
    await requireSavingsBranch(tx, actor, acct.memberProfileId);

    if (input.action === 'PLACE') {
      const hAmt = new SavDecimal(nidhiMoney.parse(input.holdAmount ?? '0.00'));
      if (hAmt.lte(0)) throw new Error('NIDHI_SAVINGS_HOLD_AMOUNT_POSITIVE_REQUIRED');
      const hold = await tx.nidhiSavingsHold.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          accountId: acct.id,
          holdAmount: hAmt.toFixed(2),
          reason: input.reason,
          evidenceHash: evHash,
          status: 'ACTIVE',
          makerId: actor.userId,
          checkerId: actor.userId,
          effectiveDate: bDate,
        },
      });
      await tx.nidhiSavingsAccount.update({
        where: { id: acct.id },
        data: { holdAmount: acct.holdAmount.plus(hAmt).toFixed(2), version: { increment: 1 } },
      });
      return hold;
    }

    const hold = await tx.nidhiSavingsHold.findFirst({
      where: {
        id: input.holdId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        accountId: acct.id,
        status: 'ACTIVE',
      },
    });
    if (!hold) throw new Error('NIDHI_SAVINGS_HOLD_NOT_FOUND');
    const updatedHold = await tx.nidhiSavingsHold.update({
      where: { id: hold.id },
      data: { status: 'RELEASED', releasedAt: new Date(), releasedById: actor.userId, releaseReason: input.reason },
    });
    await tx.nidhiSavingsAccount.update({
      where: { id: acct.id },
      data: {
        holdAmount: Prisma.Decimal.max(new SavDecimal(0), acct.holdAmount.minus(hold.holdAmount)).toFixed(2),
        version: { increment: 1 },
      },
    });
    return updatedHold;
  });
}

export async function reverseSavingsTransaction(
  actor: Actor,
  input: {
    accountNumber: string;
    transactionId: string;
    reason: string;
    businessDate?: string;
    reversalDecisionId?: string;
    settlementLineId?: string;
  },
) {
  const bDateIso = input.businessDate ?? formatBusinessDate(new Date());
  const bDate = depositCalendarDay(bDateIso);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const acct = await lockSavingsAccountRow(tx, actor, input.accountNumber);
    if (!acct) throw new Error('NIDHI_SAVINGS_ACCOUNT_NOT_FOUND');
    const orig = await tx.nidhiSavingsTransaction.findFirst({
      where: { id: input.transactionId, tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id },
    });
    if (!orig) throw new Error('NIDHI_SAVINGS_TX_NOT_FOUND');
    if (orig.makerId === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    if (orig.status === 'REVERSED') throw new Error('NIDHI_SAVINGS_TX_ALREADY_REVERSED');
    if (orig.txType === 'REVERSAL') throw new Error('NIDHI_SAVINGS_CANNOT_REVERSE_REVERSAL');
    if (orig.txType === 'CLOSURE_PAYOUT') throw new Error('NIDHI_SAVINGS_CLOSURE_REVERSAL_REVIEW_REQUIRED');

    let reversalFinancialEventId: string | null = null;
    let reversalJournalEntryId: string | null = null;
    if (orig.financialEventId) {
      if (!input.reversalDecisionId) throw new Error('NIDHI_LEDGER_POLICY_REQUIRED');
      const { event: revEvent } = await reverseNidhiSandboxEventInTx(tx, actor, {
        sourceRef: `sav-rev-${orig.id}`.slice(0, 128),
        sequence: 1,
        businessDate: bDateIso,
        originalId: orig.financialEventId,
        decisionId: input.reversalDecisionId,
        ...(input.settlementLineId ? { settlementLineId: input.settlementLineId } : {}),
      });
      reversalFinancialEventId = revEvent.id;
      reversalJournalEntryId = revEvent.journalEntryId;
    }

    let nextPosted = acct.postedBalance;
    let nextUncleared = acct.unclearedBalance;
    if (orig.txType === 'DEPOSIT') {
      if (orig.cleared) {
        if (acct.postedBalance.lt(orig.amount)) throw new Error('NIDHI_SAVINGS_INSUFFICIENT_FOR_REVERSAL');
        nextPosted = acct.postedBalance.minus(orig.amount);
      } else {
        nextUncleared = Prisma.Decimal.max(new SavDecimal(0), acct.unclearedBalance.minus(orig.amount));
      }
    } else if (orig.txType === 'WITHDRAWAL') {
      nextPosted = acct.postedBalance.plus(orig.amount);
    } else if (orig.txType === 'INTEREST_CREDIT') {
      if (orig.taxAmount.gt(0)) throw new Error('NIDHI_SAVINGS_INTEREST_TAX_REVERSAL_REVIEW_REQUIRED');
      if (acct.postedBalance.lt(orig.netAmount)) throw new Error('NIDHI_SAVINGS_INSUFFICIENT_FOR_REVERSAL');
      nextPosted = acct.postedBalance.minus(orig.netAmount);
    }

    const revTx = await tx.nidhiSavingsTransaction.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        accountId: acct.id,
        idempotencyKey: `sav_rev_${orig.id}`,
        txType: 'REVERSAL',
        amount: orig.amount.toFixed(2),
        taxAmount: orig.taxAmount.toFixed(2),
        netAmount: orig.netAmount.toFixed(2),
        channel: orig.channel,
        cleared: true,
        businessDate: bDate,
        status: 'POSTED',
        originalTxId: orig.id,
        financialEventId: reversalFinancialEventId,
        journalEntryId: reversalJournalEntryId,
        makerId: orig.makerId,
        checkerId: actor.userId,
      },
    });

    await tx.nidhiSavingsTransaction.update({
      where: { id: orig.id },
      data: { status: 'REVERSED', reversedByTxId: revTx.id },
    });

    await tx.nidhiSavingsAccount.update({
      where: { id: acct.id },
      data: { postedBalance: nextPosted.toFixed(2), unclearedBalance: nextUncleared.toFixed(2), version: { increment: 1 } },
    });

    return { reversedTxId: orig.id, reversalTxId: revTx.id, postedBalance: nextPosted.toFixed(2) };
  });
}

export async function freezeOrCloseSavingsAccount(
  actor: Actor,
  input: {
    accountNumber: string;
    action: 'FREEZE' | 'UNFREEZE' | 'CLOSE';
    reason: string;
    scope?: 'DEBIT_ONLY' | 'FULL';
    evidenceHash?: string;
    finalInterestGross?: string;
    businessDate?: string;
    bankStatementLineId?: string;
  },
): Promise<NidhiSavingsAccountRecord> {
  if (input.evidenceHash) {
    nidhiEvidenceHash.parse(input.evidenceHash);
    assertNonSyntheticHash(input.evidenceHash);
  }
  const bDateIso = input.businessDate ?? formatBusinessDate(new Date());
  const bDate = depositCalendarDay(bDateIso);

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const acct = await lockSavingsAccountRow(tx, actor, input.accountNumber);
    if (!acct) throw new Error('NIDHI_SAVINGS_ACCOUNT_NOT_FOUND');
    await requireSavingsBranch(tx, actor, acct.memberProfileId);

    const scheme = await tx.nidhiSavingsSchemeVersion.findUnique({ where: { id: acct.schemeVersionId } });
    const minRetained = scheme?.minMaintainedBalance.toFixed(2) ?? '0.00';

    if (input.action === 'CLOSE') {
      if (acct.status === 'CLOSED') {
        throw new Error('NIDHI_SAVINGS_ACCOUNT_CLOSED');
      }
      if (acct.unclearedBalance.gt(0)) {
        throw new Error('NIDHI_SAVINGS_PENDING_FUNDS_ACTIVE');
      }
      if (acct.holdAmount.gt(0) || acct.status === 'FROZEN') {
        throw new Error('NIDHI_SAVINGS_HOLD_ACTIVE');
      }

      const finalInterest = new SavDecimal(input.finalInterestGross ?? '0.00');
      const totalPayout = acct.postedBalance.plus(finalInterest);

      if (totalPayout.gt(0) && input.finalInterestGross === undefined) {
        throw new Error('NIDHI_SAVINGS_CLOSE_NONZERO_BALANCE');
      }

      if (totalPayout.gt(0)) {
        const ledgerRes = await postSavingsLedgerEventIfConfiguredInTx(tx, actor, {
          postingKind: 'savings_closure_paid',
          command: 'closeDeposit',
          sourceRef: `sav-close-${acct.id}`,
          subjectRef: acct.id,
          businessDateIso: bDateIso,
          components: { amount: totalPayout.toFixed(2) },
          bankStatementLineId: input.bankStatementLineId ?? null,
          cashCategory: 'bank',
          cashDirection: 'payment',
          cashAmount: totalPayout.toFixed(2),
        });

        await tx.nidhiSavingsTransaction.create({
          data: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            branchId: actor.branchId,
            accountId: acct.id,
            idempotencyKey: `sav_close_${acct.id}`,
            txType: 'CLOSURE_PAYOUT',
            amount: totalPayout.toFixed(2),
            taxAmount: '0.00',
            netAmount: totalPayout.toFixed(2),
            channel: 'BANK_TRANSFER',
            cleared: true,
            businessDate: bDate,
            status: 'POSTED',
            financialEventId: ledgerRes?.financialEventId ?? null,
            journalEntryId: ledgerRes?.journalEntryId ?? null,
            bankLineId: input.bankStatementLineId ?? null,
            makerId: actor.userId,
            checkerId: actor.userId,
          },
        });
      }

      const closedAcct = await tx.nidhiSavingsAccount.update({
        where: { id: acct.id },
        data: {
          status: 'CLOSED',
          postedBalance: '0.00',
          closedAt: new Date(),
          version: { increment: 1 },
        },
      });
      const allTxs = await tx.nidhiSavingsTransaction.findMany({
        where: { tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id },
        orderBy: { createdAt: 'asc' },
      });
      return mapCanonicalAccountToRecord(closedAcct, scheme?.schemeCode ?? acct.schemeVersionId, minRetained, allTxs);
    }

    const updated = await tx.nidhiSavingsAccount.update({
      where: { id: acct.id },
      data: {
        status: input.action === 'FREEZE' ? 'FROZEN' : 'ACTIVE',
        freezeReason: input.action === 'FREEZE' ? input.reason : null,
        freezeScope: input.action === 'FREEZE' ? (input.scope ?? 'DEBIT_ONLY') : null,
        freezeEffectiveDate: input.action === 'FREEZE' ? bDate : null,
        version: { increment: 1 },
      },
    });
    const allTxs = await tx.nidhiSavingsTransaction.findMany({
      where: { tenantId: actor.tenantId, appType: actor.appType, accountId: acct.id },
      orderBy: { createdAt: 'asc' },
    });
    return mapCanonicalAccountToRecord(updated, scheme?.schemeCode ?? acct.schemeVersionId, minRetained, allTxs);
  });
}

export async function getSavingsAccount(tx: Prisma.TransactionClient, tenantId: string, accountId: string) {
  const acct = await tx.nidhiSavingsAccount.findFirst({
    where: { tenantId, appType: NIDHI_APP_TYPE, OR: [{ accountNumber: accountId }, { id: accountId }] },
  });
  if (acct) {
    const [txs, scheme] = await Promise.all([
      tx.nidhiSavingsTransaction.findMany({
        where: { tenantId, appType: NIDHI_APP_TYPE, accountId: acct.id },
        orderBy: { createdAt: 'asc' },
      }),
      tx.nidhiSavingsSchemeVersion.findUnique({
        where: { id: acct.schemeVersionId },
        select: { schemeCode: true, minMaintainedBalance: true },
      }),
    ]);
    return mapCanonicalAccountToRecord(
      acct,
      scheme?.schemeCode ?? acct.schemeVersionId,
      scheme ? scheme.minMaintainedBalance.toFixed(2) : '0.00',
      txs,
    );
  }
  const row = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: `nidhi_sav:${accountId}` }, group: SAV_GROUP },
    select: { value: true },
  });
  return row ? (JSON.parse(row.value) as NidhiSavingsAccountRecord) : null;
}

export async function listSavingsAccounts(tenantId: string, branchId?: string): Promise<NidhiSavingsAccountRecord[]> {
  const accts = await prisma.nidhiSavingsAccount.findMany({
    where: { tenantId, appType: NIDHI_APP_TYPE, ...(branchId ? { branchId } : {}) },
    orderBy: { updatedAt: 'desc' },
  });
  if (accts.length === 0) return [];
  const schemeIds = Array.from(new Set(accts.map((a) => a.schemeVersionId)));
  const [txs, schemes] = await Promise.all([
    prisma.nidhiSavingsTransaction.findMany({
      where: { tenantId, appType: NIDHI_APP_TYPE, accountId: { in: accts.map((a) => a.id) } },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.nidhiSavingsSchemeVersion.findMany({
      where: { tenantId, appType: NIDHI_APP_TYPE, id: { in: schemeIds } },
      select: { id: true, schemeCode: true, minMaintainedBalance: true },
    }),
  ]);
  const schemeMap = new Map(schemes.map((s) => [s.id, s]));
  const byAccount = new Map<string, typeof txs>();
  for (const t of txs) {
    const arr = byAccount.get(t.accountId) ?? [];
    arr.push(t);
    byAccount.set(t.accountId, arr);
  }
  return accts.map((a) => {
    const scheme = schemeMap.get(a.schemeVersionId);
    return mapCanonicalAccountToRecord(
      a,
      scheme?.schemeCode ?? a.schemeVersionId,
      scheme ? scheme.minMaintainedBalance.toFixed(2) : '0.00',
      byAccount.get(a.id) ?? [],
    );
  });
}

export async function reconcileSavingsControlBalance(actor: Actor) {
  const scopedAccounts = await listSavingsAccounts(actor.tenantId, actor.branchId);
  let totalAvailable = new SavDecimal(0);
  let totalUncleared = new SavDecimal(0);
  let totalPosted = new SavDecimal(0);
  let totalHeld = new SavDecimal(0);
  for (const acct of scopedAccounts) {
    totalPosted = totalPosted.plus(acct.postedBalance);
    totalAvailable = totalAvailable.plus(acct.availableBalance);
    totalUncleared = totalUncleared.plus(acct.unclearedBalance);
    totalHeld = totalHeld.plus(acct.holdAmount);
  }
  return {
    branchId: actor.branchId,
    accountCount: scopedAccounts.length,
    totalPosted: totalPosted.toFixed(2),
    totalAvailable: totalAvailable.toFixed(2),
    totalUncleared: totalUncleared.toFixed(2),
    totalHeld: totalHeld.toFixed(2),
    totalCombined: totalPosted.plus(totalUncleared).toFixed(2),
    reconciledAt: new Date().toISOString(),
  };
}
