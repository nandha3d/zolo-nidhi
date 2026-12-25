import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '@/lib/db';
import { assertCurrentNidhiLedgerMaker, lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { formatBusinessDate } from '@/lib/businessTime';
import { decryptField } from '@/lib/pii';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import { assertSandboxPolicyAuthority, type NidhiPolicyActor } from '../policyStore';
import { scopedDepositAccount } from './accounts';
import { readApprovedV2DeathClaim } from './deathClaimsV2';
import { DepositDecimal } from './terms';

type Tx = Prisma.TransactionClient;
type Scope = Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;
const scopeOf = ({ tenantId, appType, branchId }: Scope) => ({ tenantId, appType, branchId });
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const total = (values: string[]) => values.reduce((sum, value) => sum.plus(value), new DepositDecimal(0));

export const NIDHI_CLAIM_TAX_REALLOCATION_FLAG = 'nidhi_v2_claim_tax_reallocation';
const allocationInput = z.object({ memberId: nidhiReference, interest: nidhiMoney, withholding: nidhiMoney }).strict();
export const claimTaxReallocationProposal = z.object({
  taxEventId: nidhiReference, requestKey: nidhiReference,
  declarationId: nidhiReference, reviewEvidenceId: nidhiReference,
  allocations: z.array(allocationInput).min(1).max(20), reason: z.string().trim().min(8).max(500),
}).strict();
export const claimTaxReallocationDecision = z.object({
  reviewId: nidhiReference, expectedHash: nidhiEvidenceHash, action: z.enum(['APPROVE', 'RETURN']),
  notes: z.string().trim().min(8).max(500),
}).strict();
export const claimTaxReallocationList = z.object({ afterId: nidhiReference.optional() }).strict();

const snapshotSchema = z.object({
  claimId: nidhiReference, claimHash: nidhiEvidenceHash, postingId: nidhiReference, postingHash: nidhiEvidenceHash,
  policyId: nidhiReference, triggerDate: z.iso.date(), regime: z.enum(['ITA_1961', 'ITA_2025']),
  original: allocationInput.extend({ panDigest: nidhiEvidenceHash }),
  allocations: z.array(allocationInput.extend({ panDigest: nidhiEvidenceHash })),
  declarationHash: nidhiEvidenceHash, reviewEvidenceHash: nidhiEvidenceHash,
}).strict();
const postingAllocation = z.array(z.object({ component: z.string(), amount: nidhiMoney, creditKey: z.string() }));

export async function claimTaxReallocationEnabled(tx: Pick<Tx, 'appSetting'>, tenantId: string) {
  const setting = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: NIDHI_CLAIM_TAX_REALLOCATION_FLAG } }, select: { value: true },
  });
  return setting?.value === '1';
}

async function bookedOrigin(tx: Tx, scope: Scope, taxEventId: string) {
  const row = await tx.nidhiTaxEventLedger.findFirst({
    where: { ...scope, id: taxEventId, eventStatus: 'BOOKED', parentTaxableEventId: null, financialEventId: { not: null },
      sourceEventType: { in: ['CLOSURE_PAYOUT', 'MATURITY_PAYOUT', 'CLAIM_BENEFICIARY'] }, taxDeducted: { gt: 0 } },
  });
  if (!row?.panDigest || !row.financialEventId || !row.accountId ||
      (row.taxRegime !== 'ITA_1961' && row.taxRegime !== 'ITA_2025') ||
      (row.sourceEventType === 'CLAIM_BENEFICIARY' && !row.claimSettlementId)) return null;
  const settlement = await tx.nidhiDepositSettlement.findFirst({
    where: { ...scope, id: row.claimSettlementId ?? row.sourceEventId, accountId: row.accountId,
      liabilityEventId: row.financialEventId, status: { in: ['PAYMENT_PENDING', 'UNCLAIMED', 'PAID', 'CLOSED'] },
      settlementType: row.sourceEventType === 'MATURITY_PAYOUT' ? 'MATURITY' : 'DECEASED_CLAIM' },
    select: { id: true, accountId: true, deathClaimId: true, settlementType: true, status: true, businessDate: true,
      netPayable: true, taxWithheld: true, grossEarnedInterest: true, interestAlreadyPaid: true,
      account: { select: { accountNumber: true } } },
  });
  if (!settlement) return null;
  const claim = await tx.nidhiDepositDeathClaim.findFirst({
    where: { ...scope, accountId: row.accountId, status: 'APPROVED',
      ...(settlement.deathClaimId ? { id: settlement.deathClaimId } : {
        proof: { path: '$.postMaturity.settlementId', equals: settlement.id },
      }) },
    select: { id: true, proofHash: true },
  });
  return claim ? { row, settlement, claim } : null;
}

async function evidenceHash(tx: Tx, scope: Scope, subject: string, evidenceId: string) {
  const evidence = await tx.nidhiEncryptedEvidence.findFirst({
    where: { ...scope, id: evidenceId, subjectRef: subject, legalHold: true, category: 'DOCUMENT' },
    select: { encryptedContent: true, sizeBytes: true, checksumSha256: true },
  });
  const plaintext = evidence && decryptField(evidence.encryptedContent);
  const bytes = Buffer.from(plaintext || '', 'base64');
  if (!evidence || !plaintext || plaintext === evidence.encryptedContent || !bytes.length || bytes.length !== evidence.sizeBytes ||
      createHash('sha256').update(bytes).digest('hex') !== evidence.checksumSha256) {
    throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_EVIDENCE');
  }
  return evidence.checksumSha256;
}

async function prepare(tx: Tx, actor: NidhiPolicyActor, input: Omit<z.output<typeof claimTaxReallocationProposal>, 'requestKey' | 'reason'>) {
  const scope = scopeOf(actor);
  const origin = await bookedOrigin(tx, scope, input.taxEventId);
  if (!origin) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_NOT_FOUND');
  const { row, settlement, claim } = origin;
  const [posting, policy, adjustments, children, recipients, account, declarationHash, reviewEvidenceHash] = await Promise.all([
    tx.nidhiFinancialEvent.findFirst({
      where: { ...scope, id: row.financialEventId!, subjectRef: settlement.accountId, reversal: { is: null }, reversesEventId: null,
        businessDate: settlement.businessDate, kind: { in: ['fd_v2_taxed_maturity', 'rd_v2_taxed_maturity', 'fd_v2_preclosed', 'rd_v2_preclosed'] } },
      select: { id: true, requestHash: true, allocation: true },
    }),
    tx.nidhiWithholdingPolicy.findFirst({
      where: { tenantId: scope.tenantId, appType: scope.appType, id: row.withholdingPolicyId,
        OR: [{ branchId: scope.branchId }, { branchId: null }], status: 'APPROVED', approvedAt: { not: null },
        isSyntheticNoWithholding: false, taxRegime: row.taxRegime, taxYearCode: row.taxYearCode, caEvidenceRef: { not: null },
        appliesFrom: { lte: row.triggerDate }, appliesUntil: { gt: row.triggerDate } },
      select: { id: true, checkerId: true, makerId: true },
    }),
    tx.nidhiTaxAdjustment.count({ where: { ...scope, originalTaxEventId: row.id, approvedAt: { not: null } } }),
    tx.nidhiTaxEventLedger.findMany({ where: { ...scope, accountId: settlement.accountId, financialEventId: row.financialEventId,
      parentTaxableEventId: null }, select: { id: true, grossInterest: true, taxDeducted: true, eventStatus: true } }),
    tx.nidhiMemberProfile.findMany({
      where: { ...scope, id: { in: input.allocations.map(allocation => allocation.memberId) }, membershipStatus: 'approved',
        customer: { ...scope, deletedAt: null, status: 'active', kycStatus: 'verified', kycVerifiedAt: { not: null } } },
      select: { id: true, customer: { select: { pan: true } } },
    }),
    scopedDepositAccount(tx, actor, settlement.accountId),
    evidenceHash(tx, scope, row.id, input.declarationId),
    evidenceHash(tx, scope, row.id, input.reviewEvidenceId),
  ]);
  const journal = postingAllocation.safeParse(posting?.allocation);
  const journalTax = journal.success ? total(journal.data.filter(entry => entry.component === 'withholding' && entry.creditKey === 'tds_payable')
    .map(entry => entry.amount)) : new DepositDecimal(0);
  const journalInterest = journal.success ? total(journal.data.filter(entry => entry.component === 'interest' && entry.creditKey === 'matured_payable')
    .map(entry => entry.amount)) : new DepositDecimal(0);
  if (!posting || !policy?.checkerId || policy.checkerId === policy.makerId || adjustments || declarationHash === reviewEvidenceHash ||
      !row.grossInterest.minus(row.taxDeducted).eq(row.netInterest) ||
      !children.some(entry => entry.id === row.id) || children.some(entry => entry.eventStatus !== 'BOOKED') ||
      !settlement.taxWithheld.eq(journalTax) || !journalTax.eq(total(children.map(entry => entry.taxDeducted.toFixed(2)))) ||
      !journalInterest.plus(journalTax).eq(total(children.map(entry => entry.grossInterest.toFixed(2)))) ||
      !settlement.grossEarnedInterest.minus(settlement.interestAlreadyPaid).eq(journalInterest.plus(journalTax))) {
    throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_UNRECONCILED');
  }

  const verifiedClaim = await readApprovedV2DeathClaim(tx, scope, account, claim.id, formatBusinessDate(new Date()), true);
  const allocations = input.allocations.map(allocation => {
    const pan = recipients.find(member => member.id === allocation.memberId)?.customer.pan?.trim().toUpperCase();
    if (!pan || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan) || new DepositDecimal(allocation.interest).lte(0) ||
        new DepositDecimal(allocation.withholding).gt(allocation.interest)) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_RECIPIENT');
    return { memberId: allocation.memberId, interest: new DepositDecimal(allocation.interest).toFixed(2),
      withholding: new DepositDecimal(allocation.withholding).toFixed(2), panDigest: createHash('sha256').update(pan).digest('hex') };
  }).sort((a, b) => a.memberId.localeCompare(b.memberId));
  if (new Set(allocations.map(allocation => allocation.panDigest)).size !== allocations.length ||
      allocations.every(allocation => allocation.panDigest === row.panDigest) ||
      !row.grossInterest.eq(total(allocations.map(allocation => allocation.interest))) ||
      !row.taxDeducted.eq(total(allocations.map(allocation => allocation.withholding)))) {
    throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_TOTALS');
  }
  if (settlement.settlementType === 'MATURITY') {
    const payees = verifiedClaim.payees;
    if (!payees || !settlement.interestAlreadyPaid.isZero() || !settlement.netPayable.eq(total(payees.map(payee => payee.amount))) ||
        allocations.some(allocation => {
          const payee = payees.find(entry => entry.memberId === allocation.memberId);
          return !payee || new DepositDecimal(allocation.interest).minus(allocation.withholding).gt(payee.amount);
        })) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_RECIPIENT');
  }

  const snapshot = snapshotSchema.parse({
    claimId: claim.id, claimHash: claim.proofHash, postingId: posting.id, postingHash: posting.requestHash,
    policyId: policy.id, triggerDate: row.triggerDate.toISOString().slice(0, 10), regime: row.taxRegime,
    original: { memberId: row.memberProfileId, panDigest: row.panDigest, interest: row.grossInterest.toFixed(2), withholding: row.taxDeducted.toFixed(2) },
    allocations, declarationHash, reviewEvidenceHash,
  });
  return { origin, snapshot, snapshotHash: digest([scope, row.id, settlement.id, row.taxYearCode, input.declarationId, input.reviewEvidenceId, snapshot]) };
}

export function submitClaimTaxReallocation(actor: NidhiPolicyActor, input: z.output<typeof claimTaxReallocationProposal>) {
  const scope = scopeOf(actor);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'make');
    if (!await claimTaxReallocationEnabled(tx, scope.tenantId)) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_DISABLED');
    const { origin, snapshot, snapshotHash } = await prepare(tx, actor, input);
    const prior = await tx.nidhiClaimTaxReallocation.findFirst({ where: { ...scope, requestKey: input.requestKey } });
    if (prior) {
      if (prior.snapshotHash !== snapshotHash || prior.makerId !== actor.userId || prior.reason !== input.reason) {
        throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_CONFLICT');
      }
      return { id: prior.id, status: prior.status, snapshotHash };
    }
    if (await tx.nidhiClaimTaxReallocation.count({ where: { ...scope, taxEventId: input.taxEventId, status: { in: ['PENDING', 'APPROVED'] } } })) {
      throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_EXISTS');
    }
    return tx.nidhiClaimTaxReallocation.create({ data: {
      ...scope, settlementId: origin.settlement.id, taxEventId: input.taxEventId, taxYearCode: origin.row.taxYearCode,
      requestKey: input.requestKey, declarationId: input.declarationId, reviewEvidenceId: input.reviewEvidenceId,
      snapshot, snapshotHash, reason: input.reason, makerId: actor.userId,
    }, select: { id: true, status: true, snapshotHash: true } });
  });
}

export function decideClaimTaxReallocation(actor: NidhiPolicyActor, input: z.output<typeof claimTaxReallocationDecision>) {
  const scope = scopeOf(actor);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'check');
    if (!await claimTaxReallocationEnabled(tx, scope.tenantId)) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_DISABLED');
    const review = await tx.nidhiClaimTaxReallocation.findFirst({ where: { ...scope, id: input.reviewId } });
    if (!review) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_NOT_FOUND');
    if (review.makerId === actor.userId) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_SELF_APPROVAL');
    if (input.expectedHash !== review.snapshotHash) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_STALE');
    const status = input.action === 'APPROVE' ? 'APPROVED' : 'RETURNED';
    if (review.status === status && review.checkerId === actor.userId && review.reviewNote === input.notes) return { id: review.id, status };
    if (review.status !== 'PENDING') throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_STATE');
    if (status === 'APPROVED') {
      await assertCurrentNidhiLedgerMaker(tx, actor, review.makerId);
      const parsed = snapshotSchema.parse(review.snapshot);
      const rebuilt = await prepare(tx, actor, { taxEventId: review.taxEventId, declarationId: review.declarationId,
        reviewEvidenceId: review.reviewEvidenceId, allocations: parsed.allocations });
      if (rebuilt.snapshotHash !== review.snapshotHash) throw new Error('NIDHI_CLAIM_TAX_REALLOCATION_STALE');
    }
    return tx.nidhiClaimTaxReallocation.update({ where: { ...scope, id: review.id }, data: {
      status, checkerId: actor.userId, reviewedAt: new Date(), reviewNote: input.notes,
      approvedSourceId: status === 'APPROVED' ? review.taxEventId : null,
    }, select: { id: true, status: true } });
  });
}

export async function listClaimTaxReallocations(actor: NidhiPolicyActor, input: z.output<typeof claimTaxReallocationList>) {
  const scope = scopeOf(actor);
  await assertSandboxPolicyAuthority(prisma, actor, 'evaluate');
  if (!await claimTaxReallocationEnabled(prisma, scope.tenantId)) return { records: [], next: null };
  const limit = 25;
  const candidates = await prisma.nidhiTaxEventLedger.findMany({
    where: { ...scope, eventStatus: 'BOOKED', parentTaxableEventId: null, financialEventId: { not: null },
      sourceEventType: { in: ['CLOSURE_PAYOUT', 'MATURITY_PAYOUT', 'CLAIM_BENEFICIARY'] }, taxDeducted: { gt: 0 },
      ...(input.afterId ? { id: { gt: input.afterId } } : {}) },
    orderBy: { id: 'asc' }, take: limit + 1, select: { id: true },
  });
  const page = candidates.slice(0, limit);
  const records = await prisma.$transaction(async tx => Promise.all(page.map(async candidate => {
    const origin = await bookedOrigin(tx, scope, candidate.id);
    if (!origin) return null;
    const { row, settlement } = origin;
    const reviews = await tx.nidhiClaimTaxReallocation.findMany({
      where: { ...scope, taxEventId: row.id, settlementId: settlement.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return {
      id: row.id, accountNumber: settlement.account.accountNumber, taxYear: row.taxYearCode,
      date: row.triggerDate.toISOString().slice(0, 10), interest: row.grossInterest.toFixed(2), withholding: row.taxDeducted.toFixed(2),
      originalMemberId: row.memberProfileId,
      reviews: reviews.map(review => ({
        id: review.id, declarationId: review.declarationId, reviewEvidenceId: review.reviewEvidenceId, snapshotHash: review.snapshotHash,
        reason: review.reason, status: review.status, reviewNote: review.reviewNote,
        allocations: snapshotSchema.parse(review.snapshot).allocations.map(({ memberId, interest, withholding }) => ({ memberId, interest, withholding })),
      })),
    };
  })));
  return { records: records.filter(record => record !== null), next: candidates.length > limit ? page.at(-1)!.id : null };
}

export async function claimTaxAttributionDelta(tx: Tx, company: Pick<Scope, 'tenantId' | 'appType'>,
  taxYearCode: string, taxRegime: string, through: Date, panDigest: string | null, sourceIds?: string[]) {
  if (!panDigest) return { gross: new DepositDecimal(0), tax: new DepositDecimal(0), reviewIds: [] };
  // PAN accumulation is company-wide, including approved corrections in the originating branch.
  const reviews = await tx.nidhiClaimTaxReallocation.findMany({
    where: { ...company, taxYearCode, status: 'APPROVED', approvedSourceId: { not: null } },
    select: { id: true, taxEventId: true, snapshot: true },
    orderBy: { id: 'asc' },
  });
  let gross = new DepositDecimal(0);
  let tax = new DepositDecimal(0);
  const reviewIds: string[] = [];
  const date = through.toISOString().slice(0, 10);
  for (const review of reviews) {
    const { original, allocations, regime, triggerDate } = snapshotSchema.parse(review.snapshot);
    if (triggerDate > date || regime !== taxRegime) continue;
    const incoming = allocations.find(allocation => allocation.panDigest === panDigest);
    const outgoing = sourceIds ? sourceIds.includes(review.taxEventId) : original.panDigest === panDigest;
    if (!incoming && !outgoing) continue;
    if (outgoing) {
      gross = gross.minus(original.interest);
      tax = tax.minus(original.withholding);
    }
    if (incoming) {
      gross = gross.plus(incoming.interest);
      tax = tax.plus(incoming.withholding);
    }
    reviewIds.push(review.id);
  }
  return { gross, tax, reviewIds };
}

export async function readBookedMaturityTaxReallocation(tx: Tx, scope: Scope, settlementId: string, postingId: string | null,
  claimId: string, claimHash: string, tax: Prisma.Decimal) {
  if (!postingId) return null;
  const reviews = await tx.nidhiClaimTaxReallocation.findMany({
    where: { ...scope, settlementId, status: 'APPROVED', approvedSourceId: { not: null } },
    select: { id: true, snapshot: true, snapshotHash: true }, orderBy: { id: 'asc' },
  });
  const snapshots = reviews.map(review => snapshotSchema.parse(review.snapshot));
  if (!snapshots.length || snapshots.some(snapshot => snapshot.claimId !== claimId || snapshot.claimHash !== claimHash ||
      snapshot.postingId !== postingId) || !tax.eq(total(snapshots.map(snapshot => snapshot.original.withholding)))) return null;
  const posting = await tx.nidhiFinancialEvent.findFirst({ where: { ...scope, id: postingId, reversal: { is: null } }, select: { requestHash: true } });
  if (!posting || snapshots.some(snapshot => snapshot.postingHash !== posting.requestHash)) return null;
  return reviews.map(({ id, snapshotHash }) => ({ id, snapshotHash }));
}
