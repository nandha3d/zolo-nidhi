import './apiClient';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../../lib/db';
import { approveAuthorizedCapitalCeiling, proposeAuthorizedCapitalCeiling } from '../../../lib/nidhi/membership/shares';
import { grantProfessionalDesignation } from '../../../lib/nidhi/authority';
import { certifyFinancialNofRevision, reviewFinancialReserveRevision } from '../../../lib/nidhi/phase1Setup';
import { dividendFiscalYearForDate } from '../../../lib/nidhi/membership/dividendFiscalFacts';
import { loadDividendBeneficiary } from '../../../lib/nidhi/membership/dividendPayouts';
import type { NidhiPolicyActor } from '../../../lib/nidhi/policyStore';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/** Synthetic capital must pass the same maker/checker gate as an operator request. */
export async function seedApprovedShareCapital(maker: NidhiPolicyActor, checker: NidhiPolicyActor, day: string) {
  const proposal = await proposeAuthorizedCapitalCeiling(maker, {
    authorizedShares: 100000, nominalValue: '10.00', effectiveFrom: day,
    evidenceHash: digest(`DEMO-CAPITAL-${maker.tenantId}-${day}`), reason: 'Synthetic authorized capital fixture for migrated tests',
  });
  return approveAuthorizedCapitalCeiling(checker, proposal.approvalId);
}

async function seedDocument(actor: NidhiPolicyActor, subjectRef: string) {
  const content = Buffer.from(`DEMO / NOT FOR FINANCIAL USE: ${subjectRef}`);
  return prisma.nidhiEncryptedEvidence.create({ data: {
    tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId,
    category: 'DOCUMENT', subjectRef, revision: 'fixture-v1', mimeType: 'text/plain', sizeBytes: content.length,
    checksumSha256: createHash('sha256').update(content).digest('hex'), encryptedContent: content.toString('base64'), uploadedById: actor.userId,
  } });
}

/** Independently certify synthetic financial data and return the stored resolution checksum. */
export async function seedCertifiedDividendFacts(maker: NidhiPolicyActor, checker: NidhiPolicyActor, day: string, profit: string, resolutionRef: string) {
  const scope = { tenantId: maker.tenantId, appType: maker.appType, branchId: maker.branchId };
  const ca = await prisma.user.create({ data: { ...scope, role: 'admin', name: 'Synthetic dividend CA', username: `div-ca-${maker.tenantId}`, phone: '9000000199', status: 'active' } });
  const caActor = { ...scope, userId: ca.id, role: ca.role };
  await grantProfessionalDesignation(checker, { targetUserId: ca.id, designation: 'chartered_accountant', branchId: '*', credentialStatus: 'SYNTHETIC', reason: 'DEMO-only independent dividend fiscal fixture' });
  const statement = await seedDocument(maker, 'synthetic-dividend-financial-statement');
  const resolution = await seedDocument(maker, resolutionRef);
  const date = new Date(`${day}T00:00:00.000Z`);
  const effectiveTo = new Date(date.getTime() + 86_400_000);
  const entity = { tenantId: scope.tenantId, appType: scope.appType };
  // Reuse the reviewed synthetic company financials so later deposit tests retain the same NOF and reserve facts.
  const profile = await prisma.nidhiCompanyApplicabilityProfile.findFirstOrThrow({ where: { ...entity, approvedAt: { not: null } }, orderBy: { approvedAt: 'desc' } });
  if (!profile.auditedPaidUpCapital || !profile.auditedFreeReserves) throw new Error('Synthetic company financials missing');
  const paidUp = profile.auditedPaidUpCapital;
  const reserves = profile.auditedFreeReserves;
  const losses = profile.accumulatedLosses ?? new Prisma.Decimal(0);
  const intangibles = profile.intangibleAssets ?? new Prisma.Decimal(0);
  const governance = profile.governanceRecordsJson as { eligibleUnencumberedReserve?: string } | null;
  if (!governance?.eligibleUnencumberedReserve) throw new Error('Synthetic reserve evidence missing');
  const revision = await prisma.nidhiStatutoryInput.create({ data: {
    ...entity, asOfDate: date, effectiveFrom: date, effectiveTo, statementPeriodTo: profile.auditedStatementDate,
    paidUpEquityShareCapital: paidUp, auditedFreeReserves: reserves, accumulatedLosses: losses, intangibleAssets: intangibles,
    netOwnedFunds: paidUp.plus(reserves).minus(losses).minus(intangibles), auditedDepositTotal: profile.auditedDepositTotal,
    eligibleUnencumberedReserve: governance.eligibleUnencumberedReserve, approvedReserveReferenceDate: date, npaGrossAmount: '0.00', npaProvisionHeld: '0.00',
    evidenceHash: digest(`DEMO-DIVIDEND-${maker.tenantId}-${day}-${profit}`), evidenceArtifactId: statement.id,
    sourceDocumentRef: statement.subjectRef, caReviewerId: ca.id, makerId: maker.userId,
    reviewStatus: 'SUBMITTED', dividendFiscalYear: dividendFiscalYearForDate(day), dividendDistributableProfit: profit,
  } });
  await assert.rejects(reviewFinancialReserveRevision(checker, { statutoryInputId: revision.id, action: 'APPROVE', notes: 'Attempt approval without certification' }), /NIDHI_DIVIDEND_PROFIT_UNVERIFIED/);
  await certifyFinancialNofRevision(caActor, { statutoryInputId: revision.id, notes: 'Certified synthetic dividend fiscal evidence' });
  await reviewFinancialReserveRevision(checker, { statutoryInputId: revision.id, action: 'APPROVE', notes: 'Approved synthetic financial evidence' });
  return resolution.checksumSha256;
}

/** Model a historical, already-created dividend obligation so the legacy servicing path stays exercised. */
export async function seedExistingDividendBatch(actor: NidhiPolicyActor, input: {
  declarationId: string; memberProfileId: string; batchKey: string; businessDate: string; taxAmount: string; evidenceHash: string;
}) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return prisma.$transaction(async (tx) => {
    const declaration = await tx.nidhiDividendDeclaration.findFirstOrThrow({ where: { ...scope, id: input.declarationId } });
    const entitlement = (declaration.entitlements as Array<{ memberProfileId: string; grossAmount: string }>).find((row) => row.memberProfileId === input.memberProfileId);
    if (!entitlement) throw new Error('Synthetic entitlement missing');
    const gross = new Prisma.Decimal(entitlement.grossAmount);
    const tax = new Prisma.Decimal(input.taxAmount);
    const net = gross.minus(tax);
    const sourceId = digest(JSON.stringify([declaration.id, input.memberProfileId]));
    const beneficiary = await loadDividendBeneficiary(tx, actor, input.memberProfileId);
    const snapshot = { declarationId: declaration.id, evidenceHash: input.evidenceHash, beneficiary };
    const payloadHash = digest(JSON.stringify([scope, input.batchKey, input.businessDate, sourceId, gross.toFixed(2), tax.toFixed(2), snapshot]));
    const obligation = await tx.nidhiPayoutObligation.create({ data: { ...scope, sourceType: 'DIVIDEND', sourceId, periodCutoff: declaration.recordDate,
      memberProfileId: input.memberProfileId, contractVersionId: declaration.id, beneficiarySnapshot: snapshot, grossAmount: gross,
      taxAmount: tax, netAmount: net, previouslyWithheld: '0.00', status: 'DUE' } });
    return tx.nidhiPayoutBatch.create({ data: { ...scope, batchKey: input.batchKey, payoutType: 'DIVIDEND', businessDate: new Date(`${input.businessDate}T00:00:00.000Z`),
      totalGross: gross, totalTax: tax, totalNet: net, status: 'DRAFT', itemCount: 1, payloadHash, makerId: actor.userId,
      attempts: { create: { ...scope, obligationId: obligation.id, activeObligationId: obligation.id, attemptNo: 1, grossAmount: gross, taxAmount: tax, netAmount: net, status: 'CREATED' } } }, include: { attempts: true } });
  });
}
