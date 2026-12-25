import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { assertCurrentNidhiLedgerMaker, lockSandboxLedger, openSandboxLedgerPeriod, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { formatBusinessDate } from '@/lib/businessTime';
import { decryptField } from '@/lib/pii';
import { nidhiEvidenceHash, nidhiReference } from './approvalIntent';
import { depositCalendarDay } from './deposits/calculation';
import { anchoredCalendarMonth } from './deposits/calculationV2';
import { depositMonths, DepositDecimal } from './deposits/terms';
import { quoteV2LoanContractInTx } from './loanV2Contract';
import { economicLoanSnapshot, readV2LoanServicingPositionInTx } from './loanV2Servicing';
import type { NidhiPolicyActor } from './policyStore';

export const NIDHI_V2_LOAN_RESTRUCTURE_FLAG = 'nidhi_v2_loan_restructure';
export const NIDHI_V2_REPEAT_RESTRUCTURE_FLAG = 'nidhi_v2_repeat_restructure';
export const NIDHI_LOAN_RESTRUCTURE_APPROVAL = 'nidhi_loan_economic_restructure';
export const loanRestructureInput = z.object({
  loanId: nidhiReference,
  schemeVersionId: nidhiReference,
  tenureMonths: depositMonths,
  businessDate: z.iso.date(),
  amendmentEvidenceId: nidhiReference,
  policyEvidenceId: nidhiReference,
  reason: z.string().trim().min(8).max(255),
}).strict();
export const loanRestructureReviewInput = z.object({ approvalId: nidhiReference, expectedHash: nidhiEvidenceHash }).strict();
export const economicLoanApprovalSummary = z.object({ request: loanRestructureInput, intentHash: nidhiEvidenceHash,
  currentRate: z.string(), newRate: z.string(), principal: z.string(), carriedInterest: z.string(),
  maturity: z.iso.date(), projectedAmount: z.string() }).strict();
type Tx = Prisma.TransactionClient;
type Input = z.output<typeof loanRestructureInput>;
const scopeOf = ({ tenantId, appType, branchId }: NidhiPolicyActor) => ({ tenantId, appType, branchId });
const evidenceDigest = (input: Buffer | string) => createHash('sha256').update(input).digest('hex');

async function plan(tx: Tx, actor: NidhiPolicyActor, request: Input) {
  const scope = scopeOf(actor);
  const flag = await tx.appSetting.findUnique({ where: { tenantId_key: { tenantId: scope.tenantId, key: NIDHI_V2_LOAN_RESTRUCTURE_FLAG } } });
  if (flag?.value !== '1') throw new Error('NIDHI_LOAN_ECONOMIC_RESTRUCTURE_DISABLED');
  if (request.businessDate !== formatBusinessDate(new Date())) throw new Error('NIDHI_LOAN_ECONOMIC_CUTOFF');
  const state = await readV2LoanServicingPositionInTx(tx, actor, request);
  const { contract, secured, position, loan, economy } = state;
  const previous = economy.revision;
  if (previous) {
    const repeated = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: scope.tenantId, key: NIDHI_V2_REPEAT_RESTRUCTURE_FLAG } },
    });
    if (repeated?.value !== '1') throw new Error('NIDHI_LOAN_ECONOMIC_CUTOFF');
  }
  if (request.businessDate <= economy.terms.contract.startDate ||
      state.actual.some(receipt => receipt.valueDate >= request.businessDate) ||
      !new DepositDecimal(position.outstandingPrincipal).gt(0)) {
    throw new Error('NIDHI_LOAN_ECONOMIC_CUTOFF');
  }

  const documentIds = [request.amendmentEvidenceId, request.policyEvidenceId];
  const artifacts = await tx.nidhiEncryptedEvidence.findMany({
    where: { ...scope, id: { in: documentIds }, subjectRef: loan.id, category: 'DOCUMENT', legalHold: true },
  });
  const hashes = documentIds.map(id => {
    const row = artifacts.find(artifact => artifact.id === id);
    if (!row) throw new Error('NIDHI_LOAN_ECONOMIC_EVIDENCE_REQUIRED');
    const plaintext = decryptField(row.encryptedContent);
    const bytes = Buffer.from(plaintext ?? '', 'base64');
    if (plaintext === row.encryptedContent || !bytes.length || bytes.length !== row.sizeBytes || evidenceDigest(bytes) !== row.checksumSha256) {
      throw new Error('NIDHI_EVIDENCE_INTEGRITY_FAILED');
    }
    return row.checksumSha256;
  });
  if (hashes[0] === hashes[1]) throw new Error('NIDHI_LOAN_ECONOMIC_EVIDENCE_REQUIRED');

  const newTerms = await quoteV2LoanContractInTx(tx, actor, {
    schemeVersionId: request.schemeVersionId, customerId: contract.customerId, collateralClass: contract.collateralClass,
    collateralId: contract.collateralId, principal: position.outstandingPrincipal, tenureMonths: request.tenureMonths,
    startDate: request.businessDate,
  }, { existingSanction: true });
  const maturity = newTerms.projection.schedule.at(-1)!.dueDate;
  const capIds = [...new Set([contract.lendingTermsId, economy.terms.contract.lendingTermsId, newTerms.contract.lendingTermsId])];
  const caps = await tx.nidhiLendingPolicyTerms.findMany({
    where: { tenantId: scope.tenantId, appType: scope.appType, id: { in: capIds },
      collateralClass: contract.collateralClass, approvedAt: { not: null } },
    select: { id: true, makerId: true, checkerId: true, maxTenureMonths: true, maxLtvPct: true },
  });
  if (caps.length !== capIds.length ||
      caps.some(cap => !cap.checkerId || cap.makerId === cap.checkerId ||
        maturity > anchoredCalendarMonth(contract.startDate, cap.maxTenureMonths, contract.terms.monthEnd)) ||
      new DepositDecimal(newTerms.contract.annualRatePct).gt(economy.terms.contract.annualRatePct)) {
    throw new Error('NIDHI_LOAN_ECONOMIC_POLICY_LIMIT');
  }
  const ltv = DepositDecimal.min(newTerms.maxLtvPct.toFixed(6), ...caps.map(cap => cap.maxLtvPct.toFixed(6)));
  const outstanding = new DepositDecimal(position.outstandingPrincipal);
  if (contract.collateralClass === 'FD_LIEN') {
    const lien = await tx.nidhiDepositReservation.findFirst({
      where: { ...scope, id: secured.reservationId ?? '', accountId: contract.collateralId, activeAccountId: contract.collateralId,
        referenceId: loan.id, reservationType: 'PLEDGE_LIEN', status: 'ACTIVE', releasedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gte: depositCalendarDay(maturity) } }],
        account: { ...scope, kind: 'FD', status: 'active', memberProfileId: secured.memberProfileId,
          maturityDate: { gte: depositCalendarDay(maturity) } } },
      select: { account: { select: { contractedAmount: true } } },
    });
    const paid = lien ? await tx.nidhiDepositContribution.aggregate({
      where: { ...scope, accountId: contract.collateralId, valueDate: { lte: state.date },
        event: { ...scope, businessDate: { lte: state.date }, reversal: { is: null } } }, _sum: { amount: true },
    }) : null;
    if (!lien || !paid?._sum.amount?.eq(lien.account.contractedAmount) ||
        outstanding.times(100).gt(new DepositDecimal(lien.account.contractedAmount.toFixed(2)).times(ltv))) {
      throw new Error('NIDHI_LOAN_RESCHEDULE_COLLATERAL_MATURITY');
    }
  } else {
    // These collateral tables relate to a scoped loan and do not carry a separate app-type field.
    const collateral = { tenantId: scope.tenantId, branchId: scope.branchId, loanId: loan.id, customerId: contract.customerId, id: contract.collateralId };
    const appraisal = contract.collateralClass === 'GOLD' ? await tx.goldLoanCollateral.findFirst({
      where: { ...collateral, releaseStatus: 'pledged' }, select: { assessedValue: true, valuationDate: true },
    }).then(row => row && { value: row.assessedValue, date: row.valuationDate }) : await tx.propertyCollateral.findFirst({
      where: { ...collateral, mortgageStatus: 'mortgaged' }, select: { marketValue: true, valuationDate: true },
    }).then(row => row && { value: row.marketValue, date: row.valuationDate });
    const age = appraisal?.date ? (state.date.getTime() - appraisal.date.getTime()) / 86_400_000 : null;
    if (!appraisal?.value || age === null || age < 0 || age > newTerms.maxValuationAgeDays ||
        outstanding.times(100).gt(new DepositDecimal(appraisal.value.toFixed(2)).times(ltv))) {
      throw new Error('NIDHI_LOAN_ECONOMIC_COLLATERAL_REQUIRED');
    }
  }

  if (economy.evidenceHashes.some(hash => hashes.includes(hash))) {
    throw new Error('NIDHI_LOAN_ECONOMIC_EVIDENCE_REQUIRED');
  }
  const snapshot = economicLoanSnapshot.parse({
    ...(previous ? { priorEconomicRevisionId: previous.id } : {}),
    replacementSchemeId: newTerms.contract.schemeVersionId, replacementContract: newTerms.contract,
    priorScheduleRevisionId: economy.dueDates.revisionId, priorReceiptIds: state.actual.map(receipt => receipt.reference),
    carriedInterest: position.unpaidOrdinaryInterest, priorDaysPastDue: economy.daysPastDue,
    amendmentEvidenceHash: hashes[0], policyEvidenceHash: hashes[1],
  });
  const intentHash = evidenceDigest(JSON.stringify([
    scope, request, secured.quoteHash, newTerms.quoteHash, snapshot.priorScheduleRevisionId, snapshot.priorReceiptIds,
    state.sequence, snapshot.carriedInterest, snapshot.priorDaysPastDue, hashes,
    ...(previous ? [previous.id, previous.replacementHash] : []),
  ]));
  const summary = { request, intentHash, principal: position.outstandingPrincipal,
    currentRate: economy.terms.contract.annualRatePct, newRate: newTerms.contract.annualRatePct, carriedInterest: snapshot.carriedInterest, maturity,
    projectedAmount: newTerms.projection.schedule.reduce((sum, row) => sum.plus(row.totalDue),
      new DepositDecimal(snapshot.carriedInterest)).toFixed(2) };
  return { summary, originalHash: secured.quoteHash, replacementHash: newTerms.quoteHash, snapshot, date: state.date };
}

export function proposeV2LoanRestructure(actor: NidhiPolicyActor, raw: unknown) {
  const request = loanRestructureInput.parse(raw);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'make');
    const scope = scopeOf(actor);
    const { summary } = await plan(tx, actor, request);
    const data = { ...scope, entityType: NIDHI_LOAN_RESTRUCTURE_APPROVAL, entityId: request.loanId,
      requestedById: actor.userId, status: 'pending', approverRole: 'nidhi_policy_checker', reviewNote: JSON.stringify(summary) };
    const existing = await tx.accountingApproval.findFirst({ where: data, select: { id: true } });
    const approval = existing ?? await tx.accountingApproval.create({ data: { ...data, amount: summary.principal }, select: { id: true } });
    return { approvalId: approval.id, ...summary };
  });
}

export function approveV2LoanRestructure(actor: NidhiPolicyActor, raw: unknown) {
  const { approvalId, expectedHash } = loanRestructureReviewInput.parse(raw);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'check');
    const scope = scopeOf(actor);
    const approval = await tx.accountingApproval.findFirst({
      where: { ...scope, id: approvalId, entityType: NIDHI_LOAN_RESTRUCTURE_APPROVAL, approverRole: 'nidhi_policy_checker' },
    });
    if (!approval?.reviewNote) throw new Error('NIDHI_APPROVAL_NOT_FOUND');
    if (approval.requestedById === actor.userId) throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
    const record = economicLoanApprovalSummary.parse(JSON.parse(approval.reviewNote));
    if (record.intentHash !== expectedHash || record.request.loanId !== approval.entityId) throw new Error('NIDHI_LOAN_ECONOMIC_STALE');
    const existing = await tx.nidhiLoanEconomicRevision.findFirst({ where: { ...scope, approvalId } });
    if (existing?.intentHash === expectedHash && existing.checkerId === actor.userId) return { id: existing.id, replayed: true };
    if (approval.status !== 'pending') throw new Error('NIDHI_APPROVAL_ALREADY_DECIDED');
    await assertCurrentNidhiLedgerMaker(tx, actor, approval.requestedById);
    const { summary, date, snapshot, originalHash, replacementHash } = await plan(tx, actor, record.request);
    if (summary.intentHash !== expectedHash || !approval.amount.eq(summary.principal)) throw new Error('NIDHI_LOAN_ECONOMIC_STALE');
    await openSandboxLedgerPeriod(tx, actor, date);
    const revision = await tx.nidhiLoanEconomicRevision.create({
      data: { ...scope, loanId: record.request.loanId, approvalId, effectiveDate: date, originalHash, replacementHash,
        intentHash: expectedHash, snapshot: snapshot as Prisma.InputJsonValue, makerId: approval.requestedById, checkerId: actor.userId },
    });
    await tx.accountingApproval.update({ where: { id: approval.id, ...scope },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: new Date() } });
    await tx.auditLog.create({ data: { tenantId: scope.tenantId, userId: actor.userId,
      action: 'nidhi_v2_loan_economic_restructured', entityType: 'loan', entityId: revision.loanId,
      newValue: JSON.stringify({ revisionId: revision.id, originalHash, replacementHash, intentHash: expectedHash }) } });
    return { id: revision.id, replayed: false };
  });
}
