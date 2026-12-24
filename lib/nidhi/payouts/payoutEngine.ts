import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import {
  lockSandboxLedger,
  openSandboxLedgerPeriod,
  postNidhiSandboxEventInTx,
  requireNidhiSandboxDecision,
  reverseNidhiSandboxEventInTx,
  runNidhiLedgerTransaction,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import type { NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { nidhiApprovalIntentRef, nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';
import { getActiveDepositReservation } from '../deposits/accountLocks';
import { contractedDepositQuote } from '../deposits/accounts';
import { effectiveAccrualsByCutoff } from '../deposits/accrual';
import { getNidhiDepositPositionInTx } from '../deposits/settlement';
import { requireNidhiMember } from '../membership/members';
import { depositCalendarDay } from '../deposits/calculation';
import { DepositDecimal, depositV2Config } from '../deposits/terms';
import { calculateDepositV2Position } from '../deposits/calculationV2';
import { loadDividendBeneficiary, readDividendPayoutSnapshot } from '../membership/dividendPayouts';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;

const rateSchema = z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/);

export const withholdingPolicyInputSchema = z.object({
  policyCode: nidhiReference,
  legislationRef: z.string().trim().min(3).max(191),
  residencyType: z.enum(['RESIDENT', 'NON_RESIDENT']),
  thresholdAmount: nidhiMoney,
  ratePct: rateSchema,
  missingPanRatePct: rateSchema,
  appliesFrom: z.iso.date(),
  appliesUntil: z.iso.date(),
  evidenceHash: nidhiEvidenceHash,
}).strict();

export function proposeNidhiWithholdingPolicy(actor: Actor, input: z.input<typeof withholdingPolicyInputSchema>) {
  const parsed = withholdingPolicyInputSchema.parse(input);
  const from = depositCalendarDay(parsed.appliesFrom);
  const until = depositCalendarDay(parsed.appliesUntil);
  if (until <= from) throw new Error('NIDHI_WITHHOLDING_POLICY_WINDOW');
  const triggerIso = parsed.appliesFrom;
  const taxRegime = triggerIso >= '2026-04-01' ? 'ITA_2025' : 'ITA_1961';
  const startYear = from.getUTCFullYear() - (from.getUTCMonth() + 1 < 4 ? 1 : 0);
  const taxYearCode = `FY_${startYear}_${String((startYear + 1) % 100).padStart(2, '0')}`;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    return tx.nidhiWithholdingPolicy.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        policyCode: parsed.policyCode,
        status: 'SUBMITTED',
        taxRegime,
        legislationRef: parsed.legislationRef,
        statutorySectionRef: parsed.legislationRef,
        taxYearCode,
        residencyType: parsed.residencyType,
        payeeCategory: parsed.residencyType === 'NON_RESIDENT' ? 'NON_RESIDENT' : 'RESIDENT_INDIVIDUAL',
        thresholdAmount: parsed.thresholdAmount,
        ratePct: parsed.ratePct,
        missingPanRatePct: parsed.missingPanRatePct,
        appliesFrom: from,
        appliesUntil: until,
        evidenceHash: parsed.evidenceHash,
        makerId: actor.userId,
        submittedAt: new Date(),
      },
    });
  });
}

export function approveNidhiWithholdingPolicy(actor: Actor, policyId: string) {
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const policy = await tx.nidhiWithholdingPolicy.findFirstOrThrow({
      where: { id: policyId, tenantId: actor.tenantId, appType: actor.appType },
    });
    if (policy.approvedAt) {
      if (policy.checkerId === actor.userId) return policy;
      throw new Error('NIDHI_WITHHOLDING_ALREADY_APPROVED');
    }
    if (policy.makerId === actor.userId) throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    const now = new Date();
    return tx.nidhiWithholdingPolicy.update({
      where: { id: policy.id },
      data: { status: 'APPROVED', checkerId: actor.userId, reviewedAt: now, approvedAt: now },
    });
  });
}

type PreviewTaxAmounts = Map<string, { gross: InstanceType<typeof DepositDecimal>; tax: InstanceType<typeof DepositDecimal> }>;

export async function computeEntityWithholdingInTx(
  tx: Tx,
  actor: Actor,
  input: {
    memberProfileId: string;
    grossAmount: string;
    asOfDate: Date;
    residencyType?: 'RESIDENT' | 'NON_RESIDENT';
    rounding: 'HALF_UP' | 'HALF_EVEN';
  },
  pendingPreview?: PreviewTaxAmounts,
) {
  const { tenantId, appType, branchId } = actor;
  const scope = { tenantId, appType };
  const member = await requireNidhiMember(tx, actor, input.memberProfileId);
  const cif = await tx.customer.findFirstOrThrow({
    where: { ...scope, branchId, id: member.customerId }, select: { pan: true },
  });
  const pan = cif.pan?.trim().toUpperCase();
  if (!pan || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) throw new Error('NIDHI_WITHHOLDING_IDENTITY_REQUIRED');
  const policies = await tx.nidhiWithholdingPolicy.findMany({
    where: { ...scope, residencyType: input.residencyType ?? 'RESIDENT', approvedAt: { not: null },
      appliesFrom: { lte: input.asOfDate }, appliesUntil: { gt: input.asOfDate } },
    take: 2,
  });
  if (policies.length !== 1) throw new Error('NIDHI_WITHHOLDING_POLICY_REQUIRED');
  const [policy] = policies;
  const settings = await tx.accountingSettings.findUnique({ where: { tenantId }, select: { fiscalYearStartMonth: true } });
  const startMonth = settings?.fiscalYearStartMonth ?? 4;
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) throw new Error('NIDHI_WITHHOLDING_YEAR_INVALID');
  const year = input.asOfDate.getUTCFullYear() - (input.asOfDate.getUTCMonth() + 1 < startMonth ? 1 : 0);
  const from = new Date(Date.UTC(year, startMonth - 1, 1));
  const until = new Date(Date.UTC(year + 1, startMonth - 1, 1));

  // Entity-wide tax aggregation after authorizing the selected branch and CIF. PAN never leaves this service.
  const profiles = await tx.nidhiMemberProfile.findMany({
    where: { ...scope, customer: { ...scope, OR: [{ id: member.customerId }, { pan }] } },
    orderBy: { id: 'asc' }, select: { id: true },
  });
  const memberIds = profiles.map(({ id }) => id);
  const priorScope = { ...scope, sourceType: 'DEPOSIT_PERIOD', memberProfileId: { in: memberIds },
    periodCutoff: { gte: from, lt: until } };
  const [prior, settled] = await Promise.all([
    tx.nidhiPayoutObligation.aggregate({
      where: { ...priorScope, status: { in: ['DUE', 'APPROVED', 'SUBMITTED', 'UNKNOWN', 'CONFIRMED', 'SETTLED'] } },
      _sum: { grossAmount: true, taxAmount: true },
    }),
    tx.nidhiPayoutObligation.aggregate({
      where: { ...priorScope, status: 'SETTLED' }, _sum: { taxAmount: true },
    }),
  ]);
  const previewKey = JSON.stringify([year, startMonth, memberIds]);
  const pending = pendingPreview?.get(previewKey);
  const gross = new DepositDecimal(input.grossAmount);
  const priorGross = new DepositDecimal(prior._sum.grossAmount ?? 0).plus(pending?.gross ?? 0);
  const priorTax = new DepositDecimal(prior._sum.taxAmount ?? 0).plus(pending?.tax ?? 0);
  const total = priorGross.plus(gross);
  let tax = new DepositDecimal(0);
  if (!policy.isSyntheticNoWithholding && policy.taxRegime !== 'SANDBOX_NO_WITHHOLDING' && total.gt(policy.thresholdAmount)) {
    const mode = input.rounding === 'HALF_EVEN' ? DepositDecimal.ROUND_HALF_EVEN : DepositDecimal.ROUND_HALF_UP;
    const baseRate = new DepositDecimal(policy.ratePct).times(
      new DepositDecimal(1).plus(new DepositDecimal(policy.surchargeCessPct ?? 0).div(100)),
    );
    const taxableBase = policy.thresholdMode === 'INCREMENTAL_ABOVE_THRESHOLD'
      ? DepositDecimal.max(0, total.minus(policy.thresholdAmount))
      : total;
    const expected = taxableBase.times(baseRate).div(100).toDecimalPlaces(2, mode);
    tax = DepositDecimal.max(0, DepositDecimal.min(gross, expected.minus(priorTax)));
  }
  if (pendingPreview) pendingPreview.set(previewKey, {
    gross: gross.plus(pending?.gross ?? 0), tax: tax.plus(pending?.tax ?? 0),
  });
  return {
    policyId: policy.id, grossAmount: gross.toFixed(2), taxAmount: tax.toFixed(2),
    netAmount: gross.minus(tax).toFixed(2),
    previouslyWithheld: (settled._sum.taxAmount ?? new DepositDecimal(0)).toFixed(2),
  };
}

function actualV2PayoutRows(position: Awaited<ReturnType<typeof getNidhiDepositPositionInTx>>, cutoff: string) {
  const { terms, quote, contributions } = position;
  if (terms.calculation !== 'DEPOSIT_V2') return quote.payouts.filter(p => p.date <= cutoff);
  if (cutoff < quote.openedOn) return [];
  const through = cutoff > quote.maturityDate ? quote.maturityDate : cutoff;
  return calculateDepositV2Position(depositV2Config(terms), {
    openedOn: quote.openedOn, tenureMonths: quote.tenureMonths, annualRate: quote.annualRate,
    through, contributions: contributions.filter(row => row.valueDate < through).map(({ valueDate, amount }) => ({ valueDate, amount })),
  }).payouts.filter(p => p.date <= cutoff && new DepositDecimal(p.grossInterest).gt(0));
}

async function contractualPeriodicRows(tx: Tx, actor: Actor, accountId: string,
  contract: ReturnType<typeof contractedDepositQuote>, cutoff: string) {
  if (contract.terms.calculation !== 'DEPOSIT_V2') return contract.quote.payouts.filter(p => p.date <= cutoff);
  return actualV2PayoutRows(await getNidhiDepositPositionInTx(tx, actor, accountId, depositCalendarDay(cutoff)), cutoff);
}

async function requirePeriodicPayoutBacking(tx: Tx, actor: Actor, accountId: string, cutoff: string, grossAmount: string, asOf: Date) {
  const position = await getNidhiDepositPositionInTx(tx, actor, accountId, asOf);
  const gross = new DepositDecimal(grossAmount);
  const accruals = await effectiveAccrualsByCutoff(tx, actor, accountId, position.terms.calculation === 'DEPOSIT_V2' ? asOf : undefined);
  const earned = accruals.find(({ through }) =>
    through === cutoff || (cutoff === position.quote.maturityPayoutDate && through === position.quote.maturityDate),
  );
  const v2 = position.terms.calculation === 'DEPOSIT_V2';
  const contractualCutoff = cutoff === position.quote.maturityPayoutDate ? position.quote.maturityDate : cutoff;
  const cumulativeAtCutoff = accruals.filter(row => row.through <= contractualCutoff)
    .reduce((sum, row) => sum.plus(row.effectiveAmount), new DepositDecimal(0));
  const dueRows = v2 ? actualV2PayoutRows(position, cutoff) : [];
  const cumulativeDue = dueRows.reduce((sum, row) => sum.plus(row.grossInterest), new DepositDecimal(0));
  const exactDue = dueRows.find(row => row.date === cutoff);
  if (position.account.status !== 'active' || position.activeReservation ||
      !earned || (v2 ? (!exactDue || !gross.eq(exactDue.grossInterest) || cumulativeAtCutoff.lt(cumulativeDue)) : earned.effectiveAmount.lt(gross)) ||
      new DepositDecimal(position.recognizedGrossAccrual).minus(position.interestAlreadyPaid).lt(gross)) {
    throw new Error('NIDHI_PAYOUT_ACCRUED_LIABILITY_REQUIRED');
  }
  const member = await requireNidhiMember(tx, actor, position.account.memberProfileId);
  const cif = await tx.customer.findFirstOrThrow({
    where: { id: member.customerId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
    select: { name: true, kycVerifiedAt: true, kycVerifiedById: true },
  });
  return { memberProfileId: member.id, customerId: member.customerId, name: cif.name,
    verifiedAt: cif.kycVerifiedAt?.toISOString(), verifiedById: cif.kycVerifiedById };
}

export const previewPayoutsSchema = z.object({
  cutoffDate: z.iso.date(),
  cursor: nidhiReference.nullable().optional(),
  limit: z.number().int().min(1).max(200).default(100),
}).strict();

export function previewNidhiPeriodicPayouts(actor: Actor, input: z.input<typeof previewPayoutsSchema>) {
  const parsed = previewPayoutsSchema.parse(input);
  const cutoff = depositCalendarDay(parsed.cutoffDate);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };

  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const accounts = await tx.nidhiDepositAccount.findMany({
      where: {
        ...scope,
        kind: 'FD',
        status: 'active',
        ...(parsed.cursor ? { id: { gt: parsed.cursor } } : {}),
      },
      include: {
        productVersion: true,
      },
      orderBy: { id: 'asc' },
      take: parsed.limit + 1,
    });
    const page = accounts.slice(0, parsed.limit);
    const eligible: Array<{
      accountId: string;
      accountNumber: string;
      memberProfileId: string;
      contractVersionId: string;
      periodCutoff: string;
      grossAmount: string;
      taxAmount: string;
      netAmount: string;
      previouslyWithheld: string;
      withholdingPolicyId: string;
      beneficiaryName: string;
    }> = [];
    const blocked: Array<{ accountId: string; accountNumber: string; reason: string }> = [];
    const skipped: Array<{ accountId: string; accountNumber: string; reason: string }> = [];
    const pendingPreview: PreviewTaxAmounts = new Map();

    for (const account of page) {
      const { terms, quote } = contractedDepositQuote(account);
      if (terms.payoutFrequency === 'MATURITY') {
        skipped.push({ accountId: account.id, accountNumber: account.accountNumber, reason: 'MATURITY_PAYOUT_ONLY' });
        continue;
      }
      const reservation = await getActiveDepositReservation(tx, scope, account.id);
      if (reservation && ['SETTLEMENT', 'RENEWAL'].includes(reservation.reservationType)) {
        blocked.push({ accountId: account.id, accountNumber: account.accountNumber, reason: 'RESERVED_FOR_SETTLEMENT' });
        continue;
      }
      const dueRows = await contractualPeriodicRows(tx, actor, account.id, { terms, quote }, parsed.cutoffDate);
      for (const due of dueRows) {
        const dueDate = depositCalendarDay(due.date);
        const existing = await tx.nidhiPayoutObligation.findUnique({
          where: {
            tenantId_appType_branchId_sourceType_sourceId_periodCutoff: {
              ...scope,
              sourceType: 'DEPOSIT_PERIOD',
              sourceId: account.id,
              periodCutoff: dueDate,
            },
          },
        });
        if (existing) {
          skipped.push({ accountId: account.id, accountNumber: account.accountNumber, reason: `OBLIGATION_${existing.status}` });
          continue;
        }
        try {
          const beneficiary = await requirePeriodicPayoutBacking(tx, actor, account.id, due.date, due.grossInterest, cutoff);
          const wh = await computeEntityWithholdingInTx(tx, actor, {
            memberProfileId: account.memberProfileId,
            grossAmount: due.grossInterest,
            asOfDate: dueDate,
            rounding: terms.rounding,
          }, pendingPreview);
          if (terms.calculation === 'DEPOSIT_V2' && wh.policyId !== terms.taxPolicyRef) throw new Error('NIDHI_V2_APPROVED_POLICY_REFERENCES_REQUIRED');
          eligible.push({
            accountId: account.id,
            accountNumber: account.accountNumber,
            memberProfileId: account.memberProfileId,
            contractVersionId: account.productVersionId,
            periodCutoff: due.date,
            grossAmount: wh.grossAmount,
            taxAmount: wh.taxAmount,
            netAmount: wh.netAmount,
            previouslyWithheld: wh.previouslyWithheld,
            withholdingPolicyId: wh.policyId,
            beneficiaryName: beneficiary.name,
          });
        } catch (err) {
          blocked.push({
            accountId: account.id,
            accountNumber: account.accountNumber,
            reason: err instanceof Error ? err.message : 'WITHHOLDING_BLOCKED',
          });
        }
      }
    }

    const totalGross = eligible.reduce((s, r) => s.plus(r.grossAmount), new DepositDecimal(0)).toFixed(2);
    const totalTax = eligible.reduce((s, r) => s.plus(r.taxAmount), new DepositDecimal(0)).toFixed(2);
    const totalNet = eligible.reduce((s, r) => s.plus(r.netAmount), new DepositDecimal(0)).toFixed(2);

    return {
      eligible,
      skipped,
      blocked,
      totals: { totalGross, totalTax, totalNet, count: eligible.length },
      nextCursor: accounts.length > parsed.limit ? page.at(-1)?.id ?? null : null,
    };
  });
}

export const createPayoutBatchSchema = z.object({
  batchKey: nidhiReference,
  businessDate: z.iso.date(),
  cutoffDate: z.iso.date(),
  leaseOwner: nidhiReference.optional(),
}).strict();

export function createNidhiPayoutBatch(actor: Actor, input: z.input<typeof createPayoutBatchSchema>) {
  const parsed = createPayoutBatchSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const bDate = sandboxLedgerBusinessDay(parsed.businessDate);
  if (depositCalendarDay(parsed.cutoffDate) > bDate) throw new Error('NIDHI_PAYOUT_CUTOFF_AFTER_POSTING');

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const existingBatch = await tx.nidhiPayoutBatch.findUnique({
      where: { tenantId_appType_branchId_batchKey: { ...scope, batchKey: parsed.batchKey } },
      include: { attempts: true },
    });
    if (existingBatch) {
      if (existingBatch.payoutType !== 'PERIODIC_INTEREST') throw new Error('NIDHI_PAYOUT_BATCH_CONFLICT');
      return existingBatch;
    }

    const accounts = await tx.nidhiDepositAccount.findMany({
      where: { ...scope, kind: 'FD', status: 'active' },
      include: {
        productVersion: true,
      },
      orderBy: { id: 'asc' },
    });

    const items: Array<{
      obligationId: string;
      grossAmount: string;
      taxAmount: string;
      netAmount: string;
      beneficiaryName: string;
    }> = [];

    for (const account of accounts) {
      const { terms, quote } = contractedDepositQuote(account);
      if (terms.payoutFrequency === 'MATURITY') continue;
      const reservation = await getActiveDepositReservation(tx, scope, account.id);
      if (reservation && ['SETTLEMENT', 'RENEWAL'].includes(reservation.reservationType)) continue;

      for (const due of await contractualPeriodicRows(tx, actor, account.id, { terms, quote }, parsed.cutoffDate)) {
        const dueDate = depositCalendarDay(due.date);
        const existingObl = await tx.nidhiPayoutObligation.findUnique({
          where: {
            tenantId_appType_branchId_sourceType_sourceId_periodCutoff: {
              ...scope,
              sourceType: 'DEPOSIT_PERIOD',
              sourceId: account.id,
              periodCutoff: dueDate,
            },
          },
        });
        if (existingObl) continue;

        const beneficiary = await requirePeriodicPayoutBacking(tx, actor, account.id, due.date, due.grossInterest, bDate)
          .catch((error: unknown) => {
            if (error instanceof Error && ['NIDHI_PAYOUT_ACCRUED_LIABILITY_REQUIRED', 'NIDHI_APPROVED_MEMBER_REQUIRED'].includes(error.message)) return null;
            throw error;
          });
        if (!beneficiary) continue;
        const wh = await computeEntityWithholdingInTx(tx, actor, {
          memberProfileId: account.memberProfileId,
          grossAmount: due.grossInterest,
          asOfDate: dueDate,
          rounding: terms.rounding,
        });
        if (terms.calculation === 'DEPOSIT_V2' && wh.policyId !== terms.taxPolicyRef) throw new Error('NIDHI_V2_APPROVED_POLICY_REFERENCES_REQUIRED');

        const obl = await tx.nidhiPayoutObligation.create({
          data: {
            ...scope,
            sourceType: 'DEPOSIT_PERIOD',
            sourceId: account.id,
            periodCutoff: dueDate,
            memberProfileId: account.memberProfileId,
            accountId: account.id,
            contractVersionId: account.productVersionId,
            withholdingPolicyId: wh.policyId,
            grossAmount: wh.grossAmount,
            previouslyWithheld: wh.previouslyWithheld,
            taxAmount: wh.taxAmount,
            netAmount: wh.netAmount,
            beneficiarySnapshot: beneficiary,
            status: 'DUE',
          },
        });
        items.push({
          obligationId: obl.id,
          grossAmount: wh.grossAmount,
          taxAmount: wh.taxAmount,
          netAmount: wh.netAmount,
          beneficiaryName: beneficiary.name,
        });
      }
    }

    if (items.length === 0) throw new Error('NIDHI_PAYOUT_NO_ELIGIBLE_ITEMS');

    const totalGross = items.reduce((s, i) => s.plus(i.grossAmount), new DepositDecimal(0)).toFixed(2);
    const totalTax = items.reduce((s, i) => s.plus(i.taxAmount), new DepositDecimal(0)).toFixed(2);
    const totalNet = items.reduce((s, i) => s.plus(i.netAmount), new DepositDecimal(0)).toFixed(2);
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ ...scope, batchKey: parsed.batchKey, totalGross, totalTax, totalNet, items }))
      .digest('hex');

    const batch = await tx.nidhiPayoutBatch.create({
      data: {
        ...scope,
        batchKey: parsed.batchKey,
        payoutType: 'PERIODIC_INTEREST',
        businessDate: bDate,
        status: 'DRAFT',
        totalGross,
        totalTax,
        totalNet,
        itemCount: items.length,
        payloadHash,
        leaseOwner: parsed.leaseOwner ?? actor.userId,
        leaseExpiresAt: new Date(Date.now() + 15 * 60_000),
        makerId: actor.userId,
      },
    });

    for (const item of items) {
      await tx.nidhiPayoutAttempt.create({
        data: {
          ...scope,
          obligationId: item.obligationId,
          activeObligationId: item.obligationId,
          batchId: batch.id,
          attemptNo: 1,
          grossAmount: item.grossAmount,
          taxAmount: item.taxAmount,
          netAmount: item.netAmount,
          status: 'CREATED',
        },
      });
    }

    return tx.nidhiPayoutBatch.findUniqueOrThrow({
      where: { id: batch.id },
      include: { attempts: true },
    });
  });
}

function payoutCommand(payoutType: string | undefined) {
  return payoutType === 'DIVIDEND' ? 'payDividend' as const : 'payInterest' as const;
}

export function nidhiPayoutBatchIntentRef(
  actor: Actor,
  batch: { id: string; batchKey: string; payloadHash: string; totalNet: Prisma.Decimal | string; payoutType?: string },
) {
  return nidhiApprovalIntentRef(actor, payoutCommand(batch.payoutType), batch.id, [
    batch.batchKey,
    batch.payloadHash,
    typeof batch.totalNet === 'string' ? batch.totalNet : batch.totalNet.toFixed(2),
  ]);
}

export function approveNidhiPayoutBatch(actor: Actor, batchId: string, expectedPayloadHash: string, decisionId: string, payoutType?: 'DIVIDEND') {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const batch = await tx.nidhiPayoutBatch.findFirstOrThrow({
      where: { id: batchId, ...scope, payoutType },
      include: { attempts: true },
    });
    if (batch.payloadHash !== expectedPayloadHash) throw new Error('NIDHI_PAYOUT_BATCH_TAMPERED');
    if (batch.status === 'APPROVED' && batch.approvalDecisionId === decisionId) return batch;
    if (batch.status !== 'DRAFT') throw new Error('NIDHI_PAYOUT_BATCH_STATE');

    await requireNidhiSandboxDecision(
      tx,
      actor,
      decisionId,
      batch.id,
      payoutCommand(batch.payoutType),
      nidhiPayoutBatchIntentRef(actor, batch),
    );

    const obligationIds = batch.attempts.map((a) => a.obligationId);
    await tx.nidhiPayoutObligation.updateMany({
      where: { id: { in: obligationIds }, ...scope },
      data: { status: 'APPROVED' },
    });

    return tx.nidhiPayoutBatch.update({
      where: { id: batch.id },
      data: { status: 'APPROVED', checkerId: actor.userId, approvalDecisionId: decisionId },
      include: { attempts: true },
    });
  });
}

const payoutOutcomeSchema = z.object({
  attemptId: nidhiReference,
  result: z.enum(['UNKNOWN', 'FAILED']),
  observedOn: z.iso.date(),
  evidenceHash: nidhiEvidenceHash,
  decisionId: nidhiReference,
}).strict();

export function nidhiPayoutOutcomeIntentRef(actor: Actor, outcome: Omit<z.infer<typeof payoutOutcomeSchema>, 'decisionId'>, payoutType?: string) {
  return nidhiApprovalIntentRef(actor, payoutCommand(payoutType), outcome.attemptId, [outcome.result, outcome.observedOn, outcome.evidenceHash]);
}

export function recordNidhiPayoutOutcome(actor: Actor, input: z.input<typeof payoutOutcomeSchema>) {
  const outcome = payoutOutcomeSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const attempt = await tx.nidhiPayoutAttempt.findFirstOrThrow({
      where: { ...scope, id: outcome.attemptId }, include: { batch: true, obligation: true },
    });
    const observedOn = sandboxLedgerBusinessDay(outcome.observedOn);
    const existing = await tx.nidhiPayoutAttemptOutcome.findUnique({
      where: { attemptId_result: { attemptId: attempt.id, result: outcome.result } },
    });
    if (existing) {
      if (existing.decisionId !== outcome.decisionId || existing.observedOn.getTime() !== observedOn.getTime() ||
          existing.evidenceHash !== outcome.evidenceHash) throw new Error('NIDHI_PAYOUT_OUTCOME_CONFLICT');
      return existing;
    }
    const allowed = attempt.status === 'EXPORTED' || (attempt.status === 'UNKNOWN' && outcome.result === 'FAILED');
    if (!allowed || attempt.activeObligationId !== attempt.obligationId || observedOn < attempt.batch.businessDate ||
        attempt.financialEventId || attempt.bankLineId ||
        !['APPROVED', 'UNKNOWN'].includes(attempt.obligation.status)) throw new Error('NIDHI_PAYOUT_OUTCOME_STATE');
    if (attempt.status === 'UNKNOWN' && await tx.nidhiPayoutAttemptOutcome.findFirst({
      where: { attemptId: attempt.id, result: 'UNKNOWN', observedOn: { gt: observedOn } }, select: { id: true },
    })) throw new Error('NIDHI_PAYOUT_OUTCOME_STATE');
    const makerId = await requireNidhiSandboxDecision(tx, actor, outcome.decisionId, attempt.id,
      payoutCommand(attempt.batch.payoutType), nidhiPayoutOutcomeIntentRef(actor, outcome, attempt.batch.payoutType));
    const result = await tx.nidhiPayoutAttemptOutcome.create({ data: {
      ...scope, attemptId: attempt.id, result: outcome.result, observedOn, evidenceHash: outcome.evidenceHash,
      decisionId: outcome.decisionId, makerId, checkerId: actor.userId,
    } });
    await tx.nidhiPayoutAttempt.update({
      where: { id: attempt.id },
      data: { status: outcome.result, activeObligationId: outcome.result === 'UNKNOWN' ? attempt.obligationId : null },
    });
    await tx.nidhiPayoutObligation.update({
      where: { id: attempt.obligationId }, data: { status: outcome.result === 'UNKNOWN' ? 'UNKNOWN' : 'APPROVED' },
    });
    await refreshNidhiPayoutBatch(tx, scope, attempt.batchId);
    return result;
  });
}

const payoutRetrySchema = z.object({
  failedAttemptId: nidhiReference,
  batchKey: nidhiReference,
  businessDate: z.iso.date(),
}).strict();

export function createNidhiPayoutRetryBatch(actor: Actor, input: z.input<typeof payoutRetrySchema>) {
  const request = payoutRetrySchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const date = sandboxLedgerBusinessDay(request.businessDate);
    const failed = await tx.nidhiPayoutAttempt.findFirstOrThrow({
      where: { ...scope, id: request.failedAttemptId }, include: { obligation: true, batch: true },
    });
    const failure = await tx.nidhiPayoutAttemptOutcome.findUnique({
      where: { attemptId_result: { attemptId: failed.id, result: 'FAILED' } },
    });
    if (!failure || failed.status !== 'FAILED' || date < failure.observedOn) throw new Error('NIDHI_PAYOUT_RETRY_NOT_AVAILABLE');
    const nextAttemptNo = failed.attemptNo + 1;
    const payloadHash = createHash('sha256').update(JSON.stringify([scope, request, failed.obligationId, nextAttemptNo,
      failed.grossAmount.toFixed(2), failed.taxAmount.toFixed(2), failed.netAmount.toFixed(2), failure.id])).digest('hex');
    const existing = await tx.nidhiPayoutBatch.findUnique({
      where: { tenantId_appType_branchId_batchKey: { ...scope, batchKey: request.batchKey } }, include: { attempts: true },
    });
    if (existing) {
      if (existing.payloadHash !== payloadHash) throw new Error('NIDHI_PAYOUT_BATCH_CONFLICT');
      return existing;
    }
    if (failed.obligation.status !== 'APPROVED' || await tx.nidhiPayoutAttempt.findFirst({
      where: { ...scope, obligationId: failed.obligationId, attemptNo: { gte: nextAttemptNo } }, select: { id: true },
    })) throw new Error('NIDHI_PAYOUT_RETRY_NOT_AVAILABLE');
    await requireIndividualPayoutBacking(tx, actor, failed, date);
    return tx.nidhiPayoutBatch.create({
      data: {
        ...scope, batchKey: request.batchKey, payoutType: failed.batch.payoutType, businessDate: date, status: 'DRAFT',
        totalGross: failed.grossAmount, totalTax: failed.taxAmount, totalNet: failed.netAmount, itemCount: 1,
        payloadHash, makerId: actor.userId,
        attempts: { create: {
          ...scope, obligationId: failed.obligationId, activeObligationId: failed.obligationId, attemptNo: nextAttemptNo,
          grossAmount: failed.grossAmount, taxAmount: failed.taxAmount, netAmount: failed.netAmount, status: 'CREATED',
        } },
      },
      include: { attempts: true },
    });
  });
}

export async function refreshNidhiPayoutBatch(tx: Tx, scope: { tenantId: string; appType: string; branchId: string }, id: string) {
  const attempts = await tx.nidhiPayoutAttempt.findMany({ where: { ...scope, batchId: id }, select: { status: true } });
  let status = 'PARTIALLY_SETTLED';
  if (attempts.every((attempt) => attempt.status === 'CONFIRMED')) status = 'SETTLED';
  else if (attempts.every((attempt) => attempt.status === 'FAILED')) status = 'FAILED';
  else if (attempts.some((attempt) => ['UNKNOWN', 'FAILED', 'RETURNED'].includes(attempt.status))) status = 'RECONCILIATION_REQUIRED';
  await tx.nidhiPayoutBatch.update({ where: { ...scope, id }, data: { status } });
}

export async function requirePayoutAttemptBacking(
  tx: Tx,
  actor: Actor,
  attempt: { grossAmount: Prisma.Decimal; obligation: { accountId: string | null; sourceType: string; periodCutoff: Date; beneficiarySnapshot: Prisma.JsonValue } },
  date: Date,
) {
  if (attempt.obligation.sourceType !== 'DEPOSIT_PERIOD' || !attempt.obligation.accountId || attempt.obligation.periodCutoff > date) {
    throw new Error('NIDHI_PAYOUT_ATTEMPT_STATE');
  }
  const verified = await requirePeriodicPayoutBacking(tx, actor, attempt.obligation.accountId,
    attempt.obligation.periodCutoff.toISOString().slice(0, 10), attempt.grossAmount.toFixed(2), date);
  const snapshot = attempt.obligation.beneficiarySnapshot as Record<string, unknown>;
  if (Object.entries(verified).some(([key, value]) => snapshot[key] !== value)) throw new Error('NIDHI_PAYOUT_BENEFICIARY_CHANGED');
}

async function requireIndividualPayoutBacking(
  tx: Tx, actor: Actor,
  attempt: { grossAmount: Prisma.Decimal; obligation: {
    accountId: string | null; sourceType: string; periodCutoff: Date; beneficiarySnapshot: Prisma.JsonValue;
    memberProfileId: string;
  } },
  date: Date,
) {
  if (attempt.obligation.sourceType !== 'DIVIDEND') return requirePayoutAttemptBacking(tx, actor, attempt, date);
  const snapshot = readDividendPayoutSnapshot(attempt.obligation.beneficiarySnapshot);
  if (attempt.obligation.periodCutoff > date) throw new Error('NIDHI_PAYOUT_ATTEMPT_STATE');
  const beneficiary = await loadDividendBeneficiary(tx, actor, attempt.obligation.memberProfileId);
  if (Object.entries(beneficiary).some(([key, value]) => snapshot.beneficiary[key as keyof typeof beneficiary] !== value)) {
    throw new Error('NIDHI_PAYOUT_BENEFICIARY_CHANGED');
  }
}

export async function confirmNidhiPayoutAttemptInTx(
  tx: Tx,
  actor: Actor,
  matrix: NidhiPostingMatrix,
  input: {
    attemptId: string;
    businessDate: string;
    decisionId: string;
    settlementLineId: string;
  },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  await lockSandboxLedger(tx, actor);

  const attempt = await tx.nidhiPayoutAttempt.findFirstOrThrow({
    where: { id: input.attemptId, ...scope },
    include: { obligation: true, batch: true },
  });
  if (attempt.status === 'CONFIRMED') {
    const prior = await tx.nidhiFinancialEvent.findFirst({
      where: { ...scope, id: attempt.financialEventId ?? '', policyDecisionId: input.decisionId, bankEvidenceId: input.settlementLineId,
        businessDate: sandboxLedgerBusinessDay(input.businessDate) },
      select: { id: true },
    });
    if (!prior) throw new Error('NIDHI_PAYOUT_ATTEMPT_REPLAY_CONFLICT');
    return attempt;
  }
  if (!['CREATED', 'EXPORTED', 'UNKNOWN'].includes(attempt.status) || attempt.activeObligationId !== attempt.obligationId) {
    throw new Error('NIDHI_PAYOUT_ATTEMPT_STATE');
  }
  if (!['APPROVED', 'EXPORTED', 'PARTIALLY_SETTLED', 'RECONCILIATION_REQUIRED'].includes(attempt.batch.status)) {
    throw new Error('NIDHI_PAYOUT_BATCH_STATE');
  }

  const bDate = sandboxLedgerBusinessDay(input.businessDate);
  await openSandboxLedgerPeriod(tx, actor, bDate);

  if (!['APPROVED', 'UNKNOWN'].includes(attempt.obligation.status)) throw new Error('NIDHI_PAYOUT_ATTEMPT_STATE');
  const dividend = attempt.obligation.sourceType === 'DIVIDEND';
  if (dividend && (attempt.status === 'CREATED' || bDate < attempt.batch.businessDate)) {
    throw new Error('NIDHI_PAYOUT_ATTEMPT_STATE');
  }
  await requireIndividualPayoutBacking(tx, actor, attempt, bDate);

  const components: Record<string, string> = { net: attempt.netAmount.toFixed(2) };
  if (attempt.taxAmount.gt(0)) components.withholding = attempt.taxAmount.toFixed(2);

  const { event } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
    kind: dividend ? 'dividend_paid' : 'interest_paid',
    subjectRef: dividend ? readDividendPayoutSnapshot(attempt.obligation.beneficiarySnapshot).declarationId
      : attempt.obligation.accountId ?? attempt.obligation.sourceId,
    sourceRef: `payout-att-${attempt.id}`.slice(0, 128),
    sequence: attempt.attemptNo,
    businessDate: input.businessDate,
    decisionId: input.decisionId,
    settlementLineId: input.settlementLineId,
    components,
  }, { allowDividendPayment: dividend });

  await tx.nidhiPayoutObligation.update({
    where: { id: attempt.obligationId },
    data: { status: 'SETTLED' },
  });

  const updated = await tx.nidhiPayoutAttempt.update({
    where: { id: attempt.id },
    data: {
      status: 'CONFIRMED',
      activeObligationId: null,
      bankLineId: input.settlementLineId,
      financialEventId: event.id,
    },
  });
  await refreshNidhiPayoutBatch(tx, scope, attempt.batchId);
  return updated;
}

export async function recordNidhiPayoutReturnInTx(
  tx: Tx,
  actor: Actor,
  input: {
    attemptId: string;
    businessDate: string;
    decisionId: string;
    settlementLineId: string;
    reason: string;
  },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  await lockSandboxLedger(tx, actor);

  const attempt = await tx.nidhiPayoutAttempt.findFirstOrThrow({
    where: { id: input.attemptId, ...scope },
    include: { obligation: true },
  });
  if (attempt.status === 'RETURNED') {
    const reversal = await tx.nidhiFinancialEvent.findFirst({
      where: { ...scope, id: attempt.reversalEventId ?? '', policyDecisionId: input.decisionId,
        bankEvidenceId: input.settlementLineId, businessDate: sandboxLedgerBusinessDay(input.businessDate) },
      select: { id: true },
    });
    if (!reversal || attempt.failureReason !== input.reason) throw new Error('NIDHI_PAYOUT_RETURN_REPLAY_CONFLICT');
    return attempt;
  }
  if (attempt.status !== 'CONFIRMED' || !attempt.financialEventId) {
    throw new Error('NIDHI_PAYOUT_ATTEMPT_NOT_RETURNABLE');
  }

  const { event: revEvent } = await reverseNidhiSandboxEventInTx(tx, actor, {
    sourceRef: `payout-ret-${attempt.id}`.slice(0, 128),
    sequence: attempt.attemptNo,
    businessDate: input.businessDate,
    originalId: attempt.financialEventId,
    decisionId: input.decisionId,
    settlementLineId: input.settlementLineId,
  }, { allowDividendReturn: attempt.obligation.sourceType === 'DIVIDEND' });

  await tx.nidhiPayoutObligation.update({
    where: { id: attempt.obligationId },
    data: { status: 'RETURNED' },
  });

  await tx.nidhiPayoutBatch.update({
    where: { ...scope, id: attempt.batchId }, data: { status: 'RECONCILIATION_REQUIRED' },
  });

  return tx.nidhiPayoutAttempt.update({
    where: { id: attempt.id },
    data: {
      status: 'RETURNED',
      activeObligationId: null,
      reversalEventId: revEvent.id,
      failureReason: input.reason,
    },
  });
}

export async function listNidhiPayoutBatches(actor: Actor) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const batches = await tx.nidhiPayoutBatch.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return batches.map((b) => ({
      id: b.id,
      batchKey: b.batchKey,
      payoutType: b.payoutType,
      businessDate: b.businessDate.toISOString().slice(0, 10),
      status: b.status,
      itemCount: b.itemCount,
      totalGross: b.totalGross.toFixed(2),
      totalTax: b.totalTax.toFixed(2),
      totalNet: b.totalNet.toFixed(2),
    }));
  });
}
