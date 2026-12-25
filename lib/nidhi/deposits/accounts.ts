import { randomUUID } from 'node:crypto';
import { Prisma, type NidhiDepositAccount } from '@prisma/client';
import { z } from 'zod';
import {
  assertCurrentNidhiLedgerMaker, lockSandboxLedger, postNidhiSandboxEventInTx, requireNidhiSandboxDecision,
  runNidhiLedgerTransaction, sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import { requireSandboxMatrix, type NidhiPostingMatrix } from '@/lib/accounting/nidhiPostingPlan';
import { NIDHI_JOURNAL_SOURCE } from '@/lib/accounting/postingKeys';
import { nidhiApprovalIntentRef, nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import { requireNidhiBranchAuthority } from '../branchAuthority';
import { requireNidhiDepositShareEligibility } from '../membership/members';
import { recordShareRestrictionSnapshotInTx } from '../membership/shareRestrictions';
import type { NidhiPolicyActor } from '../policyStore';
import {
  computeDepositCapFromNof,
  evaluateStatutoryComplianceInTx,
  persistEvaluationSnapshotInTx,
} from '../regulatory/evaluator';
import { calculateDepositPreview, depositCalendarDay, depositQuoteHash } from './calculation';
import { currentNidhiDepositLimits, quoteNidhiDepositInTx } from './products';
import { DepositDecimal, depositKind, depositMonths, depositTerms } from './terms';

type Tx = Prisma.TransactionClient;
type Actor = NidhiPolicyActor;
const applicationSchema = z.object({
  requestKey: nidhiReference, memberId: nidhiReference, productCode: nidhiReference,
  openedOn: z.iso.date(), amount: nidhiMoney, tenureMonths: depositMonths, quoteHash: nidhiEvidenceHash,
  evidenceHash: nidhiEvidenceHash,
}).strict();

export function depositAccountAdmissionIntent(actor: Actor, account: NidhiDepositAccount) {
  return nidhiApprovalIntentRef(actor, 'openDeposit', account.id, [
    account.memberProfileId, account.productVersionId, account.shareTermsId, account.eligibleShareCount,
    account.kind, account.openedOn.toISOString(), account.contractedAmount.toFixed(2),
    account.quoteHash, account.evidenceHash, account.nomineeRevision, account.makerId,
  ]);
}

export function scopedDepositAccount(tx: Tx, { tenantId, appType, branchId }: Actor, id: string) {
  return tx.nidhiDepositAccount.findUniqueOrThrow({
    where: { tenantId_appType_branchId_id: { tenantId, appType, branchId, id } },
    include: { productVersion: { include: { product: true } } },
  });
}

export function contractedDepositQuote(
  account: Pick<NidhiDepositAccount, 'openedOn' | 'tenureMonths' | 'contractedAmount' | 'annualRate' | 'kind' | 'productVersionId' | 'quoteHash'>
    & { productVersion: { terms: Prisma.JsonValue } },
) {
  const terms = depositTerms.parse(account.productVersion.terms);
  const quote = calculateDepositPreview(terms, {
    openedOn: account.openedOn.toISOString().slice(0, 10),
    tenureMonths: account.tenureMonths, amount: account.contractedAmount.toFixed(2),
  });
  if (terms.calculation === 'DEPOSIT_V2' && (account.kind !== terms.kind || !account.annualRate.eq(quote.annualRate))) {
    throw new Error('NIDHI_DEPOSIT_CONTRACT_MISMATCH');
  }
  if (depositQuoteHash(account.productVersionId, quote) !== account.quoteHash) throw new Error('NIDHI_DEPOSIT_CONTRACT_MISMATCH');
  return { terms, quote };
}

async function effectiveNomineeRevision(tx: Tx, { tenantId, appType, branchId }: Actor, memberId: string, date: Date, depositAccountId?: string) {
  const scopeFilter = depositAccountId
    ? { OR: [{ scopeType: 'ACCOUNT', depositAccountId }, { scopeType: 'MEMBER' }] }
    : { scopeType: 'MEMBER' };
  const row = await tx.nidhiMemberNominee.findFirst({
    where: {
      tenantId,
      appType,
      branchId,
      memberProfileId: memberId,
      verifiedAt: { not: null },
      status: { notIn: ['SUPERSEDED', 'RETURNED', 'REJECTED'] },
      effectiveFrom: { lte: date },
      ...scopeFilter,
    },
    orderBy: [{ effectiveFrom: 'desc' }, { nomineeNumber: 'asc' }], select: { revision: true },
  });
  if (!row) throw new Error('NIDHI_DEPOSIT_VERIFIED_NOMINEE_REQUIRED');
  return row.revision;
}

export function applyNidhiDepositAccount(actor: Actor, input: z.input<typeof applicationSchema>) {
  const { tenantId, appType, branchId, userId: makerId } = actor;
  const application = applicationSchema.parse(input);
  const openedOn = sandboxLedgerBusinessDay(application.openedOn);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const opRow = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId, key: 'nidhi_company_operating_status' } },
      select: { value: true },
    });
    if (opRow?.value) {
      let opStatus: string = opRow.value;
      try {
        const parsed = JSON.parse(opRow.value) as { status?: string };
        opStatus = parsed.status ?? opRow.value;
      } catch { /* raw string */ }
      if (opStatus === 'SUSPENDED' || opStatus === 'RESTRICTED_SERVICING_ONLY') {
        throw new Error('NIDHI_COMPANY_SUSPENDED_NO_NEW_BUSINESS');
      }
    }
    const where = { tenantId_appType_branchId_requestKey: { tenantId, appType, branchId, requestKey: application.requestKey } };
    const prior = await tx.nidhiDepositAccount.findUnique({ where, include: { productVersion: { include: { product: true } } } });
    if (prior) {
      if (prior.status === 'draft' && prior.makerId === makerId) {
        const quoted = await quoteNidhiDepositInTx(tx, actor, application.productCode, application);
        if (application.quoteHash !== quoted.quoteHash) throw new Error('NIDHI_DEPOSIT_REQUOTE');
        const { shares, termsId } = await requireNidhiDepositShareEligibility(tx, actor, application.memberId, quoted.kind);
        const nomineeRevision = await effectiveNomineeRevision(tx, actor, application.memberId, openedOn);
        const updated = await tx.nidhiDepositAccount.update({
          where: { id: prior.id },
          data: {
            productVersionId: quoted.versionId,
            shareTermsId: termsId,
            eligibleShareCount: shares,
            nomineeRevision,
            kind: quoted.kind,
            status: 'approval_pending',
            openedOn,
            maturityDate: depositCalendarDay(quoted.quote.maturityDate),
            tenureMonths: application.tenureMonths,
            contractedAmount: application.amount,
            annualRate: quoted.quote.annualRate,
            quoteHash: quoted.quoteHash,
            evidenceHash: application.evidenceHash,
            submittedAt: new Date(),
            returnReason: null,
          },
        });
        return updated;
      }
      if (prior.makerId !== makerId || prior.memberProfileId !== application.memberId || prior.quoteHash !== application.quoteHash ||
        prior.evidenceHash !== application.evidenceHash || prior.openedOn.getTime() !== openedOn.getTime() ||
        prior.productVersion.product.code !== application.productCode || prior.tenureMonths !== application.tenureMonths ||
        !prior.contractedAmount.eq(application.amount)) throw new Error('NIDHI_DEPOSIT_REQUEST_CONFLICT');
      return prior;
    }
    const quoted = await quoteNidhiDepositInTx(tx, actor, application.productCode, application);
    if (application.quoteHash !== quoted.quoteHash) throw new Error('NIDHI_DEPOSIT_REQUOTE');
    const { shares, termsId } = await requireNidhiDepositShareEligibility(tx, actor, application.memberId, quoted.kind);
    const nomineeRevision = await effectiveNomineeRevision(tx, actor, application.memberId, openedOn);
    const accountNumber = `${quoted.kind}-${application.openedOn.replace(/-/g, '').slice(0, 6)}-${randomUUID().slice(0, 8).toUpperCase()}`;
    const created = await tx.nidhiDepositAccount.create({
      data: {
        tenantId, appType, branchId, memberProfileId: application.memberId, productVersionId: quoted.versionId,
        shareTermsId: termsId, eligibleShareCount: shares, nomineeRevision, accountNumber, requestKey: application.requestKey,
        kind: quoted.kind, status: 'approval_pending', openedOn, maturityDate: depositCalendarDay(quoted.quote.maturityDate),
        tenureMonths: application.tenureMonths, contractedAmount: application.amount, annualRate: quoted.quote.annualRate,
        quoteHash: quoted.quoteHash, evidenceHash: application.evidenceHash, makerId, submittedAt: new Date(),
      }
    });
    return created;
  });
}

export async function recheckNidhiDepositApplication(
  tx: Tx, actor: Actor, account: Awaited<ReturnType<typeof scopedDepositAccount>>,
) {
  const { quote } = contractedDepositQuote(account);
  const latest = await quoteNidhiDepositInTx(tx, actor, account.productVersion.product.code, {
    openedOn: quote.openedOn, tenureMonths: account.tenureMonths, amount: account.contractedAmount.toFixed(2),
  });
  const eligibility = await requireNidhiDepositShareEligibility(tx, actor, account.memberProfileId, depositKind.parse(account.kind));
  const nomineeRevision = await effectiveNomineeRevision(tx, actor, account.memberProfileId, account.openedOn);
  if (latest.quoteHash !== account.quoteHash || account.shareTermsId !== eligibility.termsId ||
    nomineeRevision !== account.nomineeRevision) throw new Error('NIDHI_DEPOSIT_REQUOTE');

  const acceptanceTotal = await tx.nidhiMemberDocumentAcceptance.count({
    where: {
      tenantId: actor.tenantId,
      appType: actor.appType,
      branchId: actor.branchId,
      applicationKey: account.requestKey,
    },
  });
  if (acceptanceTotal > 0) {
    const validForQuote = await tx.nidhiMemberDocumentAcceptance.count({
      where: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        applicationKey: account.requestKey,
        quoteHash: account.quoteHash,
        status: 'VALID',
      },
    });
    if (validForQuote === 0) throw new Error('NIDHI_DEPOSIT_DISCLOSURE_ACCEPTANCE_REQUIRED');
  }
}

export function approveNidhiDepositAccount(actor: Actor, id: string, decisionId: string) {
  const { tenantId, appType, branchId, userId: checkerId } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const account = await scopedDepositAccount(tx, actor, id);
    if (account.approvalDecisionId === decisionId && account.checkerId === checkerId) return account;
    if (account.status !== 'approval_pending') throw new Error('NIDHI_DEPOSIT_APPROVAL_STATE');
    await recheckNidhiDepositApplication(tx, actor, account);
    const intent = depositAccountAdmissionIntent(actor, account);
    const makerId = await requireNidhiSandboxDecision(tx, actor, decisionId, id, 'openDeposit', intent);
    if (makerId !== account.makerId) throw new Error('NIDHI_DEPOSIT_APPLICATION_MAKER');
    await requireNidhiBranchAuthority(tx, actor, {
      action: 'deposit_admission', subject: id, intent, requesterId: makerId,
      amount: account.contractedAmount, cash: new Prisma.Decimal(0),
    });
    if (account.kind === 'RD') {
      const { quote } = contractedDepositQuote(account);
      await tx.nidhiDepositInstallment.createMany({
        data: quote.contributions.map((installment, index) => ({
          tenantId, appType, branchId, accountId: id, sequence: index + 1,
          dueDate: depositCalendarDay(installment.valueDate), amount: installment.amount,
        }))
      });
    }
    return tx.nidhiDepositAccount.update({
      where: { id, tenantId, appType, branchId }, data: {
        checkerId, approvalDecisionId: decisionId, approvedAt: new Date(), status: 'funding_pending',
      }
    });
  });
}

/** The caller holds the entity lock. Signed capacity covers the complete Nidhi ledger. */
export async function assertNidhiDepositCapacity(tx: Tx, actor: Actor, matrix: NidhiPostingMatrix, increment: Prisma.Decimal) {
  requireSandboxMatrix(matrix);
  const { tenantId, appType } = actor;
  const limits = await currentNidhiDepositLimits(tx, actor);
  const codes = [matrix.accounts.fd_liability, matrix.accounts.rd_liability, matrix.accounts.matured_payable, matrix.accounts.unclaimed_payable];
  if (codes.some((code) => !code)) throw new Error('NIDHI_DEPOSIT_LIABILITY_ACCOUNTS_REQUIRED');
  const accounts = await tx.account.findMany({ where: { tenantId, code: { in: codes as string[] }, isActive: true }, select: { id: true } });
  if (accounts.length !== codes.length) throw new Error('NIDHI_DEPOSIT_LIABILITY_ACCOUNTS_REQUIRED');
  // Entity-wide by design, signed capacity cannot be allocated independently per branch.
  const [{ _sum }, pendingCompanyRes, branchLedgerRes, branchPendingRes] = await Promise.all([
    tx.journalLine.aggregate({
      where: { accountId: { in: accounts.map(({ id }) => id) }, entry: { tenantId, appType, status: 'posted', sourceType: NIDHI_JOURNAL_SOURCE } },
      _sum: { debit: true, credit: true },
    }),
    limits.companyExposureIncludePending
      ? tx.nidhiDepositReservation.aggregate({
        where: { tenantId, appType, reservationType: 'CAPACITY_RESERVATION', status: { in: ['RESERVED', 'ACTIVE'] } },
        _sum: { amount: true },
      })
      : Promise.resolve({ _sum: { amount: null } }),
    tx.journalLine.aggregate({
      where: {
        accountId: { in: accounts.map(({ id }) => id) },
        entry: { tenantId, appType, branchId: actor.branchId, status: 'posted', sourceType: NIDHI_JOURNAL_SOURCE },
      },
      _sum: { debit: true, credit: true },
    }),
    limits.companyExposureIncludePending
      ? tx.nidhiDepositReservation.aggregate({
        where: { tenantId, appType, branchId: actor.branchId, reservationType: 'CAPACITY_RESERVATION', status: { in: ['RESERVED', 'ACTIVE'] } },
        _sum: { amount: true },
      })
      : Promise.resolve({ _sum: { amount: null } }),
  ]);
  const liability = new DepositDecimal(_sum.credit ?? 0).minus(_sum.debit ?? 0);
  const pendingExposure = new DepositDecimal(pendingCompanyRes._sum.amount ?? 0);
  const projectedTotal = liability.plus(pendingExposure).plus(increment);
  if (liability.lt(0) || projectedTotal.gt(limits.maximumDepositLiability)) {
    throw new Error('NIDHI_DEPOSIT_CAPACITY_EXCEEDED');
  }
  const branchAllocList = Array.isArray(limits.branchAllocations)
    ? (limits.branchAllocations as Array<{ branchId?: string; allocatedCap?: string }>)
    : [];
  const thisBranchAlloc = branchAllocList.find((item) => item.branchId === actor.branchId && item.allocatedCap);
  if (thisBranchAlloc?.allocatedCap) {
    const branchLiab = new DepositDecimal(branchLedgerRes._sum.credit ?? 0).minus(branchLedgerRes._sum.debit ?? 0);
    const branchPending = new DepositDecimal(branchPendingRes._sum.amount ?? 0);
    if (branchLiab.plus(branchPending).plus(increment).gt(thisBranchAlloc.allocatedCap)) {
      throw new Error('NIDHI_DEPOSIT_BRANCH_CAPACITY_EXCEEDED');
    }
  }
  const appProfile = await tx.nidhiCompanyApplicabilityProfile.findFirst({
    where: { tenantId, appType, approvedAt: { not: null } },
    orderBy: { revision: 'desc' },
    select: {
      auditedPaidUpCapital: true,
      auditedFreeReserves: true,
      accumulatedLosses: true,
      intangibleAssets: true,
    },
  });
  const statCapPaise = appProfile ? computeDepositCapFromNof(appProfile) : null;
  if (statCapPaise !== null) {
    const projectedPaise = BigInt(projectedTotal.times(100).toFixed(0));
    if (projectedPaise > statCapPaise) {
      throw new Error('NIDHI_STATUTORY_DEPOSIT_CAP_EXCEEDED');
    }
  }
}

export function fixedDepositFundingReference(accountId: string) {
  return 'fd-fund-' + accountId;
}

export function fixedDepositFundingDraft(account: NidhiDepositAccount) {
  return {
    kind: 'fd_receipt' as const, businessDate: account.openedOn.toISOString().slice(0, 10),
    subjectRef: account.id, sourceRef: fixedDepositFundingReference(account.id), sequence: 1,
    components: { principal: account.contractedAmount.toFixed(2) },
  };
}

export function fundNidhiFixedDeposit(
  actor: Actor, matrix: NidhiPostingMatrix, id: string, decisionId: string, settlementLineId: string,
) {
  const { tenantId, appType, branchId } = actor;
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor);
    const account = await scopedDepositAccount(tx, actor, id);
    if (account.kind !== 'FD' || !['funding_pending', 'active'].includes(account.status)) throw new Error('NIDHI_FD_FUNDING_STATE');
    const requestKey = 'fd-funding';
    const prior = await tx.nidhiDepositContribution.findUnique({
      where: { tenantId_appType_branchId_accountId_requestKey: { tenantId, appType, branchId, accountId: id, requestKey } },
    });
    if (!prior) {
      if (account.status !== 'funding_pending') throw new Error('NIDHI_FD_FUNDING_STATE');
      await assertCurrentNidhiLedgerMaker(tx, actor, account.makerId);
      await recheckNidhiDepositApplication(tx, actor, account);
      const activeCapRes = await tx.nidhiDepositReservation.findFirst({
        where: { tenantId, appType, branchId, accountId: id, reservationType: 'CAPACITY_RESERVATION', status: { in: ['RESERVED', 'ACTIVE'] } },
        select: { id: true },
      });
      if (activeCapRes) {
        await tx.nidhiDepositReservation.update({
          where: { id: activeCapRes.id },
          data: { status: 'CONSUMED', releasedAt: new Date(), releaseRef: `fd-fund-${id}`.slice(0, 128), activeAccountId: null },
        });
      }
      await assertNidhiDepositCapacity(tx, actor, matrix, account.contractedAmount);
    }
    const { event } = await postNidhiSandboxEventInTx(tx, actor, matrix, {
      ...fixedDepositFundingDraft(account), decisionId, settlementLineId,
    });
    if (prior) {
      if (prior.eventId !== event.id) throw new Error('NIDHI_DEPOSIT_FUNDING_CONFLICT');
      return prior;
    }
    const contribution = await tx.nidhiDepositContribution.create({
      data: {
        tenantId, appType, branchId, accountId: id, requestKey, amount: account.contractedAmount, valueDate: account.openedOn, eventId: event.id,
      }
    });
    await recordShareRestrictionSnapshotInTx(tx, actor, {
      memberProfileId: account.memberProfileId, obligationType: 'FD', obligationId: account.id,
      inceptionDate: account.openedOn, shareTermsId: account.shareTermsId,
    });
    await tx.nidhiDepositAccount.update({ where: { id, tenantId, appType, branchId }, data: { status: 'active' } });
    const opSetting = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId, key: 'nidhi_company_operating_status' } },
      select: { value: true },
    });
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
    // Fail-closed transactional gate (P1-R02 / R02-06 / P1-R02-AC10):
    // Always re-evaluate statutory compliance inside the funding transaction — never skip when upstream rows are absent.
    const execEval = await evaluateStatutoryComplianceInTx(tx, actor, {
      command: 'acceptDeposit',
      subjectRef: account.id,
      stage: 'EXECUTE',
      targetKind: 'fundFixedDeposit',
      targetPayload: {
        accountId: account.id,
        memberProfileId: account.memberProfileId,
        depositKind: account.kind,
        tenureMonths: account.tenureMonths,
        annualRatePct: account.annualRate.toFixed(2),
        amount: '0.00', // Contracted amount already verified in assertNidhiDepositCapacity & counted in contracted liabilities
        valueDate: account.openedOn.toISOString().slice(0, 10),
      },
      existingObligation: false,
    });
    if (execEval.overallDisposition !== 'ALLOW') {
      const hasCapFail = execEval.clauseResults.some((c) => c.status === 'FAIL' && c.clauseCode === 'WP29-CLAUSE-D-05');
      if (hasCapFail) {
        throw new Error('NIDHI_STATUTORY_DEPOSIT_CAP_EXCEEDED');
      }
      if (execEval.overallDisposition === 'MISSING_EVIDENCE') {
        throw new Error('NIDHI_COMPLIANCE_MISSING_EVIDENCE');
      }
      throw new Error('NIDHI_WORKFLOW_COMPLIANCE_BLOCKED');
    }
    await persistEvaluationSnapshotInTx(tx, {
      actor,
      evaluation: execEval,
      policyDecisionId: decisionId,
      financialEventId: event.id,
      payloadHash: account.quoteHash,
      stage: 'EXECUTE',
      subjectRef: account.id,
      productVersionId: account.productVersionId,
      makerId: account.makerId,
      checkerId: account.checkerId ?? actor.userId,
    });
    return contribution;
  });
}
