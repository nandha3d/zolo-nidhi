import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { startOfBusinessDayUtc } from '@/lib/businessTime';
import { assertCurrentNidhiLedgerMaker, lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiEvidenceHash, nidhiReference } from './approvalIntent';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from './policyStore';
import { readEffectiveNidhiLoanPrincipal } from './reports';
import { readV2LoanServicingPositionInTx } from './loanV2Servicing';
import { NIDHI_V2_LOAN_RESCHEDULE_FLAG } from './loanV2Schedule';
import { anchoredCalendarMonth } from './deposits/calculationV2';

const entityType = 'nidhi_loan_reschedule';
const day = (date: Date) => date.toISOString().slice(0, 10);

export const loanRescheduleSchema = z.object({
  loanId: nidhiReference,
  firstDueDate: z.iso.date(),
  shiftDays: z.int32().positive(),
  reason: z.string().trim().min(5).max(255),
  evidenceHash: nidhiEvidenceHash,
}).strict();

const requestSchema = loanRescheduleSchema.extend({
  policyTermsId: nidhiReference,
  intentHash: nidhiEvidenceHash,
  changedDates: z.array(z.object({
    instalmentNo: z.number().int().positive(),
    previousDate: z.iso.date(),
    dueDate: z.iso.date(),
  })).min(1),
}).strict();

type Reschedule = z.infer<typeof loanRescheduleSchema>;
type Tx = Prisma.TransactionClient;

function toScope({ tenantId, appType, branchId }: NidhiPolicyActor) {
  return { tenantId, appType, branchId };
}

function laterDate(old: string, days: number) {
  const next = new Date(`${old}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + days);
  if (!Number.isFinite(next.getTime()) || !z.iso.date().safeParse(day(next)).success) {
    throw new Error('NIDHI_LOAN_RESCHEDULE_DATE_OUT_OF_RANGE');
  }
  return day(next);
}

async function planV2Reschedule(tx: Tx, actor: NidhiPolicyActor, request: Reschedule, businessDate: Date) {
  const scope = toScope(actor);
  const cutoff = day(businessDate);
  const flag = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId: scope.tenantId, key: NIDHI_V2_LOAN_RESCHEDULE_FLAG } },
  });
  if (flag?.value !== '1') throw new Error('NIDHI_LOAN_V2_RESCHEDULE_DISABLED');
  const state = await readV2LoanServicingPositionInTx(tx, actor, { loanId: request.loanId, businessDate: cutoff });
  if (state.economy.revision) throw new Error('NIDHI_LOAN_ECONOMIC_RECONCILIATION_REQUIRED');
  const { loan, secured, projection, contract, dueDates } = state;
  if (!loan.outstandingPrincipal?.gt(0) || !loan.endDate ||
      day(loan.endDate) !== projection.schedule.at(-1)?.dueDate) throw new Error('NIDHI_LOAN_RESCHEDULE_STATE');

  const signedTerms = await tx.nidhiLendingPolicyTerms.findFirst({
    where: { tenantId: scope.tenantId, appType: scope.appType, id: contract.lendingTermsId,
      approvedAt: { not: null }, collateralClass: contract.collateralClass },
  });
  const policyTerms = await tx.nidhiLendingPolicyTerms.findFirst({
    where: { tenantId: scope.tenantId, appType: scope.appType, collateralClass: contract.collateralClass,
      approvedAt: { not: null }, policyVersion: { appliesFrom: { lte: businessDate }, appliesUntil: { gt: businessDate },
        approval: { isNot: null } } },
    orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
  });
  if (!signedTerms?.maxRescheduleShiftDays || !policyTerms?.maxRescheduleShiftDays ||
      !signedTerms.checkerId || signedTerms.checkerId === signedTerms.makerId ||
      !policyTerms.checkerId || policyTerms.checkerId === policyTerms.makerId) throw new Error('NIDHI_LOAN_RESCHEDULE_POLICY_REQUIRED');

  const firstIndex = dueDates.dates.indexOf(request.firstDueDate);
  if (firstIndex < 0 || request.firstDueDate <= cutoff) throw new Error('NIDHI_LOAN_RESCHEDULE_FUTURE_DATE_REQUIRED');
  // Leave every already-due installment in place even when the account is in arrears.
  const previousSchedule = projection.schedule.map((row, index) => ({
    instalmentNo: row.instalmentNo, dueDate: dueDates.dates[index], dueAmount: row.totalDue,
    principal: row.principalComponent, interest: row.interestComponent,
  }));
  const approvedSchedule = previousSchedule.map((row, index) =>
    index < firstIndex ? row : { ...row, dueDate: laterDate(row.dueDate, request.shiftDays) });
  const maturity = approvedSchedule.at(-1)!.dueDate;
  const totalShift = (Date.parse(maturity) - Date.parse(projection.schedule.at(-1)!.dueDate)) / 86_400_000;
  if (totalShift > Math.min(signedTerms.maxRescheduleShiftDays, policyTerms.maxRescheduleShiftDays)) {
    throw new Error('NIDHI_LOAN_RESCHEDULE_LIMIT_EXCEEDED');
  }
  if (maturity > anchoredCalendarMonth(contract.startDate, Math.min(signedTerms.maxTenureMonths, policyTerms.maxTenureMonths), contract.terms.monthEnd)) {
    throw new Error('NIDHI_LOAN_RESCHEDULE_TENURE_EXCEEDED');
  }
  if (contract.collateralClass === 'FD_LIEN') {
    const lien = await tx.nidhiDepositReservation.findFirst({
      where: { ...scope, id: secured.reservationId ?? '', accountId: contract.collateralId, activeAccountId: contract.collateralId,
        referenceId: loan.id, reservationType: 'PLEDGE_LIEN', status: 'ACTIVE', releasedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gte: new Date(maturity) } }],
        account: { ...scope, kind: 'FD', status: 'active', maturityDate: { gte: new Date(maturity) } } },
      select: { id: true },
    });
    if (!lien) throw new Error('NIDHI_LOAN_RESCHEDULE_COLLATERAL_MATURITY');
  }
  const changedDates = approvedSchedule.slice(firstIndex).map(row => ({
    instalmentNo: row.instalmentNo, previousDate: previousSchedule[row.instalmentNo - 1].dueDate, dueDate: row.dueDate,
  }));
  const version = dueDates.version + 1;
  const outstandingPrincipal = state.position.outstandingPrincipal;
  const totalCollected = loan.totalCollected.toFixed(2);
  const intentHash = createHash('sha256').update(JSON.stringify([
    'LOAN_V2_DUE_DATE_AMENDMENT', scope, request, policyTerms.id, secured.quoteHash, dueDates.revisionId,
    version, previousSchedule, approvedSchedule, outstandingPrincipal, totalCollected, state.sequence,
    state.actual.map(receipt => receipt.reference),
  ])).digest('hex');
  return { scope, terms: policyTerms, previousSchedule, approvedSchedule, changedDates, maturity, version, outstandingPrincipal,
    totalCollected, intentHash, usesSignedV2: true as const };
}

async function planReschedule(tx: Tx, actor: NidhiPolicyActor, request: Reschedule, businessDate: Date) {
  const scope = toScope(actor);
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM loans WHERE id = ${request.loanId} AND tenant_id = ${scope.tenantId}
      AND app_type = ${scope.appType} AND branch_id = ${scope.branchId} AND deleted_at IS NULL FOR UPDATE`;
  if (locked.length !== 1) throw new Error('NIDHI_LOAN_NOT_FOUND');
  const [loan, securedLoan] = await Promise.all([
    tx.loan.findFirst({
      where: { ...scope, id: request.loanId, deletedAt: null },
      include: {
        instalments: {
          orderBy: { instalmentNo: 'asc' },
          include: { _count: { select: { paymentAllocations: true, penalties: true } } },
        },
      },
    }),
    tx.nidhiSecuredLoan.findFirst({
      where: { ...scope, loanId: request.loanId },
      select: { fundingEventId: true, collateralClass: true, depositAccountId: true, schemeVersionId: true },
    }),
  ]);
  if (securedLoan?.schemeVersionId) return planV2Reschedule(tx, actor, request, businessDate);
  if (!loan?.isSecured || loan.status !== 'active' || loan.frequency !== 'monthly' ||
      !securedLoan?.fundingEventId || !loan.outstandingPrincipal?.gt(0) || !loan.endDate) {
    throw new Error('NIDHI_LOAN_RESCHEDULE_STATE');
  }

  const now = new Date();
  const [terms, history, ledger, fundingEvent, priorAllocations] = await Promise.all([
    tx.nidhiLendingPolicyTerms.findFirst({
      where: {
        tenantId: scope.tenantId,
        appType: scope.appType,
        collateralClass: securedLoan.collateralClass,
        approvedAt: { lte: now },
        policyVersion: {
          appliesFrom: { lte: now }, appliesUntil: { gt: now },
          approval: { is: { approvedAt: { lte: now } } },
        },
      },
      orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, maxRescheduleShiftDays: true, maxTenureMonths: true },
    }),
    tx.nidhiLoanScheduleRevision.aggregate({
      where: { ...scope, loanId: loan.id },
      _max: { version: true },
      _sum: { shiftDays: true },
    }),
    readEffectiveNidhiLoanPrincipal(tx, scope, [loan.id], businessDate),
    tx.nidhiFinancialEvent.findFirst({
      where: { ...scope, id: securedLoan.fundingEventId, subjectRef: loan.id, kind: 'loan_funded' },
      select: { id: true },
    }),
    tx.auditLog.findMany({
      where: { tenantId: scope.tenantId, entityType: 'loan', entityId: loan.id, action: 'nidhi_loan_repayment_allocated' },
      select: { newValue: true },
    }),
  ]);
  if (!terms?.maxRescheduleShiftDays || terms.maxRescheduleShiftDays < 1) {
    throw new Error('NIDHI_LOAN_RESCHEDULE_POLICY_REQUIRED');
  }
  if ((history._sum.shiftDays ?? 0) + request.shiftDays > terms.maxRescheduleShiftDays) {
    throw new Error('NIDHI_LOAN_RESCHEDULE_LIMIT_EXCEEDED');
  }

  const previouslyPaid = new Set<string>();
  for (const entry of priorAllocations) {
    const allocation = z.object({
      instalmentAllocations: z.array(z.object({ instalmentId: z.string() })),
    }).parse(JSON.parse(entry.newValue ?? '{}'));
    for (const item of allocation.instalmentAllocations) previouslyPaid.add(item.instalmentId);
  }
  const ledgerPrincipal = ledger.get(loan.id);
  let scheduledPrincipal = new Prisma.Decimal(0);
  let scheduledTotal = new Prisma.Decimal(0);
  let collected = new Prisma.Decimal(0);
  let principalCollected = new Prisma.Decimal(0);
  const previousSchedule = loan.instalments.map((row, index) => {
    const { interestComponent, principalComponent, chargesComponent, dueAmount, receivedAmount } = row;
    if (!principalComponent?.gte(0) || !interestComponent?.gte(0) || (chargesComponent && !chargesComponent.isZero()) ||
        !dueAmount.eq(principalComponent.plus(interestComponent)) || receivedAmount.lt(0) ||
        receivedAmount.gt(dueAmount) || row.status === 'waived' || row.instalmentNo !== index + 1 ||
        (index > 0 && row.dueDate <= loan.instalments[index - 1].dueDate)) {
      throw new Error('NIDHI_LOAN_RESCHEDULE_RECONCILIATION_REQUIRED');
    }
    scheduledPrincipal = scheduledPrincipal.plus(principalComponent);
    scheduledTotal = scheduledTotal.plus(dueAmount);
    collected = collected.plus(receivedAmount);
    principalCollected = principalCollected.plus(Prisma.Decimal.max(0, receivedAmount.minus(interestComponent)));
    return {
      id: row.id, instalmentNo: row.instalmentNo, dueDate: day(row.dueDate),
      dueAmount: dueAmount.toFixed(2), principal: principalComponent.toFixed(2),
      interest: interestComponent.toFixed(2), received: receivedAmount.toFixed(2), status: row.status,
    };
  });
  if (!fundingEvent || !ledgerPrincipal || !ledgerPrincipal.funded.eq(loan.principal) ||
      !ledgerPrincipal.repaid.eq(principalCollected) || !scheduledTotal.eq(loan.totalPayable) ||
      !scheduledPrincipal.eq(loan.principal) || !collected.eq(loan.totalCollected) ||
      !scheduledPrincipal.minus(principalCollected).eq(loan.outstandingPrincipal) ||
      previousSchedule.length !== loan.totalInstalments || !previousSchedule.length ||
      !loan.endDate || previousSchedule.at(-1)?.dueDate !== day(loan.endDate)) {
    throw new Error('NIDHI_LOAN_RESCHEDULE_RECONCILIATION_REQUIRED');
  }

  const firstIndex = previousSchedule.findIndex((row) => row.dueDate === request.firstDueDate);
  if (firstIndex < 0 || request.firstDueDate <= day(businessDate)) throw new Error('NIDHI_LOAN_RESCHEDULE_FUTURE_DATE_REQUIRED');
  const affected = loan.instalments.slice(firstIndex);
  if (affected.some((row) => row.status !== 'upcoming' || !row.receivedAmount.isZero() ||
      row.receivedAt || row.correctedAt || row.lockedAt || row.collectionEntryId || row.penaltyApplied ||
      row._count.paymentAllocations || row._count.penalties || previouslyPaid.has(row.id))) {
    throw new Error('NIDHI_LOAN_RESCHEDULE_PAYMENT_HISTORY_PROTECTED');
  }
  const approvedSchedule = previousSchedule.map((row, index) =>
    index < firstIndex ? row : { ...row, dueDate: laterDate(row.dueDate, request.shiftDays) });
  const maturity = approvedSchedule[approvedSchedule.length - 1].dueDate;
  const latestAllowed = new Date(loan.startDate);
  latestAllowed.setUTCMonth(latestAllowed.getUTCMonth() + terms.maxTenureMonths);
  if (maturity > day(latestAllowed)) throw new Error('NIDHI_LOAN_RESCHEDULE_TENURE_EXCEEDED');
  if (securedLoan.collateralClass === 'FD_LIEN') {
    const deposit = await tx.nidhiDepositAccount.findFirst({
      where: { ...scope, id: securedLoan.depositAccountId ?? '', kind: 'FD', status: 'active' },
      select: { maturityDate: true },
    });
    if (!deposit || maturity > day(deposit.maturityDate)) throw new Error('NIDHI_LOAN_RESCHEDULE_COLLATERAL_MATURITY');
  }
  const changedDates = approvedSchedule.slice(firstIndex).map(({ instalmentNo, dueDate }, index) => ({
    instalmentNo, previousDate: previousSchedule[index + firstIndex].dueDate, dueDate,
  }));
  const version = (history._max.version ?? 1) + 1;
  const outstandingPrincipal = loan.outstandingPrincipal.toFixed(2);
  const totalCollected = loan.totalCollected.toFixed(2);
  const intentHash = createHash('sha256').update(JSON.stringify([
    scope, request, terms.id, version, previousSchedule, approvedSchedule, outstandingPrincipal, totalCollected,
  ])).digest('hex');
  return { scope, terms, previousSchedule, approvedSchedule, changedDates, maturity, version, outstandingPrincipal, totalCollected, intentHash,
    usesSignedV2: false as const };
}

export function proposeNidhiLoanReschedule(actor: NidhiPolicyActor, input: z.input<typeof loanRescheduleSchema>) {
  const request = loanRescheduleSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const plan = await planReschedule(tx, actor, request, startOfBusinessDayUtc());
    const reviewNote = JSON.stringify({
      ...request, policyTermsId: plan.terms.id, intentHash: plan.intentHash, changedDates: plan.changedDates,
    });
    const data = {
      ...plan.scope, entityId: request.loanId, entityType, status: 'pending',
      approverRole: 'nidhi_policy_checker', requestedById: actor.userId, reviewNote,
    };
    const prior = await tx.accountingApproval.findFirst({ where: data, select: { id: true } });
    const approval = prior ?? await tx.accountingApproval.create({
      data: { ...data, amount: plan.outstandingPrincipal }, select: { id: true },
    });
    return { approvalId: approval.id, intentHash: plan.intentHash, changedDates: plan.changedDates };
  });
}

export function approveNidhiLoanReschedule(actor: NidhiPolicyActor, approvalId: string, expectedHash: string) {
  const id = nidhiReference.parse(approvalId);
  const hash = nidhiEvidenceHash.parse(expectedHash);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const scope = toScope(actor);
    const approval = await tx.accountingApproval.findFirst({
      where: { ...scope, id, entityType, approverRole: 'nidhi_policy_checker' },
    });
    if (!approval || !approval.reviewNote) throw new Error('NIDHI_APPROVAL_NOT_FOUND');
    if (approval.requestedById === actor.userId || approval.nidhiAssigneeId === actor.userId) {
      throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    }
    const { intentHash, changedDates, policyTermsId, ...request } = requestSchema.parse(JSON.parse(approval.reviewNote));
    if (hash !== intentHash || request.loanId !== approval.entityId) throw new Error('NIDHI_LOAN_RESCHEDULE_STALE');
    const existing = await tx.nidhiLoanScheduleRevision.findFirst({ where: { ...scope, approvalId: id } });
    if (existing?.checkerId === actor.userId && existing.intentHash === hash) return existing;
    if (approval.status !== 'pending') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    await assertCurrentNidhiLedgerMaker(tx, actor, approval.requestedById);

    const businessDate = startOfBusinessDayUtc();
    const plan = await planReschedule(tx, actor, request, businessDate);
    if (plan.intentHash !== hash || plan.terms.id !== policyTermsId ||
        JSON.stringify(plan.changedDates) !== JSON.stringify(changedDates)) {
      throw new Error('NIDHI_LOAN_RESCHEDULE_STALE');
    }

    if (!plan.usesSignedV2) {
      const firstChanged = plan.approvedSchedule.length - changedDates.length;
      for (const row of plan.approvedSchedule.slice(firstChanged)) {
        await tx.instalment.update({ where: { id: row.id }, data: { dueDate: new Date(`${row.dueDate}T00:00:00.000Z`) } });
      }
      await tx.loan.update({ where: { id: request.loanId }, data: { endDate: new Date(`${plan.maturity}T00:00:00.000Z`) } });
    }
    const revision = await tx.nidhiLoanScheduleRevision.create({
      data: {
        ...scope, loanId: request.loanId, approvalId: id, policyTermsId, version: plan.version,
        shiftDays: request.shiftDays, businessDate, makerId: approval.requestedById, checkerId: actor.userId,
        reason: request.reason, evidenceHash: request.evidenceHash, intentHash,
        priorSchedule: plan.previousSchedule, approvedSchedule: plan.approvedSchedule,
        outstandingPrincipal: plan.outstandingPrincipal, totalCollected: plan.totalCollected,
      },
    });
    await tx.accountingApproval.update({
      where: { id }, data: { status: 'approved', approvedById: actor.userId, reviewedAt: new Date() },
    });
    await tx.auditLog.create({
      data: {
        tenantId: scope.tenantId, userId: actor.userId, action: 'nidhi_loan_reschedule_approved',
        entityType: 'loan', entityId: request.loanId,
        newValue: JSON.stringify({ approvalId: id, revisionId: revision.id, version: revision.version, intentHash }),
      },
    });
    return revision;
  });
}

export function getNidhiLoanRescheduleHistory(actor: NidhiPolicyActor, loanId: string) {
  const id = nidhiReference.parse(loanId);
  return prisma.$transaction(async (tx) => {
    await assertSandboxPolicyAuthority(tx, actor, 'evaluate');
    const scope = toScope(actor);
    const loan = await tx.loan.findFirst({ where: { ...scope, id, deletedAt: null, isSecured: true }, select: { id: true } });
    if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');
    return tx.nidhiLoanScheduleRevision.findMany({ where: { ...scope, loanId: id }, orderBy: { version: 'desc' } });
  });
}

export async function listPendingNidhiLoanReschedules(actor: NidhiPolicyActor) {
  const pending = await prisma.accountingApproval.findMany({
    where: { ...toScope(actor), entityType, approverRole: 'nidhi_policy_checker', status: 'pending' },
    select: { id: true, entityId: true, reviewNote: true },
    orderBy: { createdAt: 'desc' }, take: 50,
  });
  return pending.flatMap((row) => {
    try {
      const parsed = requestSchema.safeParse(JSON.parse(row.reviewNote ?? '{}'));
      return parsed.success && parsed.data.loanId === row.entityId
        ? [{ approvalId: row.id, ...parsed.data }] : [];
    } catch {
      return [];
    }
  });
}
