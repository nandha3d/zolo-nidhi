import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { NIDHI_APP_TYPE } from './edition';
import { readV2LoanContract } from './loanV2Contract';
import type { NidhiPolicyActor } from './policyStore';

const Dec = Prisma.Decimal.clone({ precision: 34 });

export type ExposureGeneration = 'LOAN_V2' | 'LEGACY' | 'UNSECURED_OR_ORPHAN';

export interface ExposureBucket {
  branchId: string;
  generation: ExposureGeneration;
  pendingSanctions: number;
  active: number;
  overdue: number;
  npa: number;
  closed: number;
  malformedContracts: number;
  outstandingPrincipal: string;
  openingBalance: string;
  effectiveMovements: string;
  closingBalance: string;
  reconciliationVariance: string;
  calculatedInterest: string;
  glReceivable: string;
  recognizedIncome: string;
  suspendedInterest: string;
  unappliedAmounts: string;
  activeLiens: number;
  unsettledInstruments: number;
  reversals: number;
  economicRevisions: number;
  missingLinks: string[];
}

export interface ExposureSnapshotInput {
  asOfDate: string;
  tenantId: string;
  branchId: string | null;
  loans: Array<{
    id: string;
    branchId: string;
    status: string;
    outstandingPrincipal: string;
    secured: {
      schemeVersionId: string | null;
      quoteHash: string;
      v2Contract: unknown;
      fundingEventId: string | null;
      collateralReleaseStatus: string;
      depositAccountId: string | null;
    } | null;
    contractValid: boolean;
    openingBalance: string;
    effectiveMovements: string;
    calculatedInterest: string;
    glReceivable: string;
    recognizedIncome: string;
    suspendedInterest: string;
    unappliedAmounts: string;
    reversalsCount: number;
    economicRevisionsCount: number;
    unsettledChequesCount: number;
    missingLinks: string[];
  }>;
  outstandingApprovals: number;
  unmatchedBankLines: number;
  activeDepositLiens: number;
}

export interface LoanV2ExposureReport {
  asOfDate: string;
  tenantId: string;
  branchId: string | null;
  readOnly: true;
  repairsApplied: false;
  portfolioStatus: 'EMPTY_SANDBOX_NO_EXPOSURE_INFERENCE' | 'HAS_RECORDS';
  totalLoans: number;
  hasDiscrepancies: boolean;
  hasMalformedContracts: boolean;
  hasLegacyOpenObligations: boolean;
  outstandingApprovals: number;
  unmatchedBankLines: number;
  activeDepositLiens: number;
  buckets: ExposureBucket[];
  discrepancies: Array<{ loanId: string; branchId: string; generation: ExposureGeneration; variance: string; missingLinks: string[] }>;
}

/**
 * Pure Phase 0 read-only exposure & reconciliation aggregator.
 * Never infers zero legacy exposure from an empty sandbox and applies zero repairs.
 */
export function buildLoanV2ExposureReportFromSnapshot(input: ExposureSnapshotInput): LoanV2ExposureReport {
  const bucketMap = new Map<string, ExposureBucket>();
  const discrepancies: LoanV2ExposureReport['discrepancies'] = [];
  let hasMalformedContracts = false;
  let hasLegacyOpenObligations = false;

  const getBucket = (branchId: string, generation: ExposureGeneration): ExposureBucket => {
    const key = `${branchId}::${generation}`;
    const existing = bucketMap.get(key);
    if (existing) return existing;
    const fresh: ExposureBucket = {
      branchId,
      generation,
      pendingSanctions: 0,
      active: 0,
      overdue: 0,
      npa: 0,
      closed: 0,
      malformedContracts: 0,
      outstandingPrincipal: '0.00',
      openingBalance: '0.00',
      effectiveMovements: '0.00',
      closingBalance: '0.00',
      reconciliationVariance: '0.00',
      calculatedInterest: '0.00',
      glReceivable: '0.00',
      recognizedIncome: '0.00',
      suspendedInterest: '0.00',
      unappliedAmounts: '0.00',
      activeLiens: 0,
      unsettledInstruments: 0,
      reversals: 0,
      economicRevisions: 0,
      missingLinks: [],
    };
    bucketMap.set(key, fresh);
    return fresh;
  };

  for (const loan of input.loans) {
    const generation: ExposureGeneration = !loan.secured
      ? 'UNSECURED_OR_ORPHAN'
      : loan.secured.schemeVersionId
        ? 'LOAN_V2'
        : 'LEGACY';
    const b = getBucket(loan.branchId, generation);

    if (loan.status === 'sanctioned' || loan.status === 'pending_review') b.pendingSanctions += 1;
    else if (loan.status === 'active') b.active += 1;
    else if (loan.status === 'overdue') b.overdue += 1;
    else if (loan.status === 'npa') b.npa += 1;
    else if (loan.status === 'closed' || loan.status === 'settled' || loan.status === 'written_off') b.closed += 1;

    if (generation !== 'LOAN_V2' && !['closed', 'settled', 'written_off'].includes(loan.status)) {
      hasLegacyOpenObligations = true;
    }
    if (generation === 'LOAN_V2' && !loan.contractValid) {
      b.malformedContracts += 1;
      hasMalformedContracts = true;
    }

    const closing = new Dec(loan.outstandingPrincipal);
    const opening = new Dec(loan.openingBalance);
    const moves = new Dec(loan.effectiveMovements);
    const variance = opening.plus(moves).minus(closing).toDecimalPlaces(2, Dec.ROUND_HALF_UP);

    b.outstandingPrincipal = new Dec(b.outstandingPrincipal).plus(closing).toFixed(2);
    b.openingBalance = new Dec(b.openingBalance).plus(opening).toFixed(2);
    b.effectiveMovements = new Dec(b.effectiveMovements).plus(moves).toFixed(2);
    b.closingBalance = new Dec(b.closingBalance).plus(closing).toFixed(2);
    b.reconciliationVariance = new Dec(b.reconciliationVariance).plus(variance).toFixed(2);
    b.calculatedInterest = new Dec(b.calculatedInterest).plus(loan.calculatedInterest).toFixed(2);
    b.glReceivable = new Dec(b.glReceivable).plus(loan.glReceivable).toFixed(2);
    b.recognizedIncome = new Dec(b.recognizedIncome).plus(loan.recognizedIncome).toFixed(2);
    b.suspendedInterest = new Dec(b.suspendedInterest).plus(loan.suspendedInterest).toFixed(2);
    b.unappliedAmounts = new Dec(b.unappliedAmounts).plus(loan.unappliedAmounts).toFixed(2);
    if (loan.secured && loan.secured.collateralReleaseStatus !== 'RELEASED') b.activeLiens += 1;
    b.unsettledInstruments += loan.unsettledChequesCount;
    b.reversals += loan.reversalsCount;
    b.economicRevisions += loan.economicRevisionsCount;
    if (loan.missingLinks.length > 0) {
      b.missingLinks.push(...loan.missingLinks.map((m) => `${loan.id}:${m}`));
    }
    if (!variance.isZero() || loan.missingLinks.length > 0 || (generation === 'LOAN_V2' && !loan.contractValid)) {
      discrepancies.push({
        loanId: loan.id,
        branchId: loan.branchId,
        generation,
        variance: variance.toFixed(2),
        missingLinks: [...loan.missingLinks],
      });
    }
  }

  return {
    asOfDate: input.asOfDate,
    tenantId: input.tenantId,
    branchId: input.branchId,
    readOnly: true,
    repairsApplied: false,
    portfolioStatus: input.loans.length === 0 ? 'EMPTY_SANDBOX_NO_EXPOSURE_INFERENCE' : 'HAS_RECORDS',
    totalLoans: input.loans.length,
    hasDiscrepancies: discrepancies.length > 0,
    hasMalformedContracts,
    hasLegacyOpenObligations,
    outstandingApprovals: input.outstandingApprovals,
    unmatchedBankLines: input.unmatchedBankLines,
    activeDepositLiens: input.activeDepositLiens,
    buckets: [...bucketMap.values()].sort((a, b) =>
      a.branchId.localeCompare(b.branchId) || a.generation.localeCompare(b.generation),
    ),
    discrepancies,
  };
}

/**
 * Scoped, read-only Phase 0 DB report across the caller's tenant/branch.
 */
export async function generateLoanV2ExposureReport(
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>,
  asOfDate: string,
): Promise<LoanV2ExposureReport> {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const asOfDt = new Date(`${asOfDate}T00:00:00.000Z`);

  return prisma.$transaction(async (tx) => {
    const [loans, securedRows, events, chequeCounts, econRevisions, outstandingApprovals, unmatchedBankLines, activeDepositLiens] =
      await Promise.all([
        tx.loan.findMany({
          where: { ...scope, deletedAt: null },
          select: { id: true, branchId: true, status: true, principal: true, outstandingPrincipal: true },
        }),
        tx.nidhiSecuredLoan.findMany({
          where: scope,
          select: {
            loanId: true,
            schemeVersionId: true,
            quoteHash: true,
            v2Contract: true,
            fundingEventId: true,
            collateralReleaseStatus: true,
            depositAccountId: true,
          },
        }),
        tx.nidhiFinancialEvent.findMany({
          where: { ...scope, businessDate: { lte: asOfDt } },
          select: { id: true, subjectRef: true, kind: true, allocation: true, reversesEventId: true, bankEvidenceId: true },
        }),
        tx.nidhiChequeInstrument.groupBy({
          by: ['targetId'],
          where: { ...scope, status: { in: ['RECEIVED', 'PRESENTED'] } },
          _count: { _all: true },
        }),
        tx.nidhiLoanEconomicRevision.groupBy({
          by: ['loanId'],
          where: { ...scope, effectiveDate: { lte: asOfDt } },
          _count: { _all: true },
        }),
        tx.accountingApproval.count({ where: { ...scope, status: 'pending' } }),
        tx.bankStatementLine.count({
          where: { status: 'unmatched', statement: { bankAccount: { ...scope, isActive: true } } },
        }),
        tx.nidhiDepositReservation.count({
          where: { ...scope, reservationType: 'PLEDGE_LIEN', releasedAt: null },
        }),
      ]);

    const securedByLoan = new Map(securedRows.map((s) => [s.loanId, s]));
    const chequesByLoan = new Map(chequeCounts.map((c) => [c.targetId, c._count._all]));
    const revisionsByLoan = new Map(econRevisions.map((r) => [r.loanId, r._count._all]));
    const reversedEventIds = new Set(events.filter((e) => e.reversesEventId).map((e) => e.reversesEventId!));
    const eventsByLoan = new Map<string, typeof events>();
    for (const ev of events) {
      const list = eventsByLoan.get(ev.subjectRef) ?? [];
      list.push(ev);
      eventsByLoan.set(ev.subjectRef, list);
    }

    const extractComponent = (allocation: unknown, keys: string[]): InstanceType<typeof Dec> => {
      if (!Array.isArray(allocation)) return new Dec(0);
      return allocation.reduce((sum, entry) => {
        if (entry && typeof entry === 'object') {
          const item = entry as { component?: string; amount?: string };
          if (item.component && keys.includes(item.component) && item.amount) {
            return sum.plus(item.amount);
          }
        }
        return sum;
      }, new Dec(0));
    };

    const loanSnapshots: ExposureSnapshotInput['loans'] = loans.map((loan) => {
      const secured = securedByLoan.get(loan.id) ?? null;
      const loanEvents = eventsByLoan.get(loan.id) ?? [];
      const missingLinks: string[] = [];
      let contractValid = true;
      if (secured?.schemeVersionId) {
        try {
          readV2LoanContract(scope, secured);
        } catch {
          contractValid = false;
          missingLinks.push('MALFORMED_V2_CONTRACT');
        }
      }
      if (!['sanctioned', 'pending_review'].includes(loan.status) && secured && !secured.fundingEventId) {
        missingLinks.push('MISSING_FUNDING_EVENT_LINK');
      }
      let effectiveMoves = new Dec(0);
      let recognizedIncome = new Dec(0);
      let glReceivable = new Dec(0);
      let reversalsCount = 0;
      for (const ev of loanEvents) {
        if (ev.kind === 'reversal' || ev.reversesEventId) {
          reversalsCount += 1;
          continue;
        }
        if (reversedEventIds.has(ev.id)) continue;
        if (ev.kind === 'loan_funded') {
          effectiveMoves = effectiveMoves.plus(extractComponent(ev.allocation, ['principal']));
        } else if (ev.kind === 'loan_v2_bank_receipt' || ev.kind === 'loan_repaid' || ev.kind === 'mixed_collection') {
          effectiveMoves = effectiveMoves.minus(extractComponent(ev.allocation, ['principal']));
          if (ev.kind === 'loan_v2_bank_receipt') {
            recognizedIncome = recognizedIncome.plus(extractComponent(ev.allocation, ['interest']));
          } else {
            glReceivable = glReceivable.minus(extractComponent(ev.allocation, ['interest']));
          }
        } else if (ev.kind === 'loan_v2_interest_accrued') {
          const interest = extractComponent(ev.allocation, ['interest']);
          glReceivable = glReceivable.plus(interest);
          recognizedIncome = recognizedIncome.plus(interest);
        }
      }
      return {
        id: loan.id,
        branchId: loan.branchId ?? scope.branchId,
        status: loan.status,
        outstandingPrincipal: (loan.outstandingPrincipal ?? loan.principal).toFixed(2),
        secured,
        contractValid,
        openingBalance: '0.00',
        effectiveMovements: effectiveMoves.toFixed(2),
        calculatedInterest: '0.00',
        glReceivable: glReceivable.toFixed(2),
        recognizedIncome: recognizedIncome.toFixed(2),
        suspendedInterest: '0.00',
        unappliedAmounts: '0.00',
        reversalsCount,
        economicRevisionsCount: revisionsByLoan.get(loan.id) ?? 0,
        unsettledChequesCount: chequesByLoan.get(loan.id) ?? 0,
        missingLinks,
      };
    });

    return buildLoanV2ExposureReportFromSnapshot({
      asOfDate,
      tenantId: scope.tenantId,
      branchId: scope.branchId,
      loans: loanSnapshots,
      outstandingApprovals,
      unmatchedBankLines,
      activeDepositLiens,
    });
  }, { isolationLevel: 'RepeatableRead' });
}
