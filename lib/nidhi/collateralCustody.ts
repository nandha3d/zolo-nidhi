import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import prisma from '@/lib/db';
import { NIDHI_APP_TYPE } from './edition';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import {
  allocateDisposalProceeds,
  collateralDisposalSchema,
  computeGoldAppraisedValue,
  computeSilverAppraisedValue,
  goldAppraisalSchema,
  nidhiUpperRef,
  propertyCollateralSchema,
} from './lendingLifecycleRules';
import type { NidhiPolicyActor } from './policyStore';
import { prepareEncryptedEvidence, readEncryptedEvidence, storeEncryptedEvidenceInTx } from './evidenceStorage';

type Actor = NidhiPolicyActor;
const CUSTODY_GROUP = 'nidhi_collateral_custody';
const CustodyDecimal = Prisma.Decimal.clone({ precision: 34 });

export interface CollateralCustodyRecord {
  securityEvidenceId?: string;
  securityCheckerId?: string;
  evidenceRevision?: string;
  valuationDate?: string;
  pledgedLoanId?: string;
  barcode: string;
  collateralClass: 'GOLD' | 'PROPERTY';
  metalType?: 'GOLD' | 'SILVER';
  customerId: string;
  titleNumber?: string;
  grossWeightGrams?: string;
  netWeightGrams?: string;
  purityKarat?: number;
  silverFineness?: number;
  itemSummary?: string;
  marketValue: string;
  maxLoanable: string;
  vaultLocation: string;
  custodyVerified: boolean;
  custodyVerifiedById?: string;
  custodyVerifiedAt?: string;
  discrepancyFlagged: boolean;
  discrepancyNote?: string;
  coverageBreach: boolean;
  status: 'INTAKE' | 'IN_CUSTODY' | 'PLEDGED' | 'DISCREPANCY_LOCKED' | 'RELEASED' | 'DISPOSED';
  collateralRecordId: string;
  createdById: string;
  createdAt: string;
  valuations: Array<{
    valuedAt: string;
    marketValue: string;
    source: string;
    evidenceHash?: string;
  }>;
  movements: Array<{
    movedAt: string;
    fromLocation: string;
    toLocation: string;
    reason: string;
    movedById: string;
  }>;
  releaseReceipt?: {
    releasedAt: string;
    releasedById: string;
    recipientName: string;
    recipientIdProof: string;
    evidenceHash: string;
  };
  disposalSummary?: {
    disposedAt: string;
    loanId: string;
    auctionProceeds: string;
    disposalCharges: string;
    chargesRecovered: string;
    interestRecovered: string;
    principalRecovered: string;
    surplusRefund: string;
    shortfall: string;
    noticeEvidenceHash: string;
  };
}

function custodyKey(barcode: string) {
  return `nidhi_custody:${barcode}`;
}

async function recordCustodyAuditAndValuationInTx(
  tx: Prisma.TransactionClient,
  actor: Actor,
  input: {
    collateralRef: string;
    collateralClass: 'GOLD' | 'PROPERTY' | 'FD_LIEN';
    customerId: string;
    grossMarketValue: string;
    haircutPct: string;
    eligibleValue: string;
    evidenceHash: string;
    eventType: 'INTAKE' | 'DUAL_CUSTODY' | 'LIEN_CREATED' | 'MOVED' | 'DISCREPANCY' | 'RELEASED' | 'DISPOSED';
    valuationDate?: string;
    vaultLocation?: string;
    notes?: string;
  },
) {
  const member = await tx.nidhiMemberProfile.findFirst({
    where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId, customerId: input.customerId },
    select: { id: true },
  });
  const now = input.valuationDate ? new Date(input.valuationDate) : new Date();
  const validUntil = new Date(now.getTime() + 90 * 86_400_000);
  if (member) {
    await tx.nidhiCollateralValuation.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        collateralRef: input.collateralRef,
        collateralClass: input.collateralClass,
        memberProfileId: member.id,
        valuerId: actor.userId,
        valuationDate: now,
        validUntilDate: validUntil,
        grossMarketValue: input.grossMarketValue,
        haircutPct: input.haircutPct,
        eligibleValue: input.eligibleValue,
        evidenceHash: input.evidenceHash.toLowerCase(),
        status: 'ACTIVE',
      },
    });
  }
  await tx.nidhiCollateralCustodyEvent.create({
    data: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      branchId: actor.branchId,
      collateralRef: input.collateralRef,
      eventType: input.eventType,
      vaultLocation: input.vaultLocation ?? null,
      evidenceHash: input.evidenceHash.toLowerCase(),
      actorId: actor.userId,
      notes: input.notes ?? null,
    },
  });
}

async function readCustodyRecord(tx: Prisma.TransactionClient, tenantId: string, barcode: string) {
  const row = await tx.appSetting.findUnique({
    where: { tenantId_key: { tenantId, key: custodyKey(barcode) } },
  });
  return row ? (JSON.parse(row.value) as CollateralCustodyRecord) : null;
}

async function writeCustodyRecord(
  tx: Prisma.TransactionClient,
  tenantId: string,
  record: CollateralCustodyRecord,
) {
  await tx.appSetting.upsert({
    where: { tenantId_key: { tenantId, key: custodyKey(record.barcode) } },
    create: {
      tenantId,
      key: custodyKey(record.barcode),
      value: JSON.stringify(record),
      group: CUSTODY_GROUP,
    },
    update: {
      value: JSON.stringify(record),
    },
  });
}

async function assertUniquePacketBarcode(
  tx: Prisma.TransactionClient,
  tenantId: string,
  barcode: string,
) {
  const existingSetting = await readCustodyRecord(tx, tenantId, barcode);
  if (existingSetting) throw new Error('NIDHI_PACKET_BARCODE_DUPLICATE');

  const existingGold = await tx.goldLoanCollateral.findFirst({
    where: { tenantId, packetNo: barcode },
    select: { id: true },
  });
  if (existingGold) throw new Error('NIDHI_PACKET_BARCODE_DUPLICATE');
}

export async function intakeGoldOrSilverAppraisal(
  actor: Actor,
  input: z.input<typeof goldAppraisalSchema>,
): Promise<CollateralCustodyRecord> {
  const parsed = goldAppraisalSchema.parse(input);
  if (parsed.manualOverridePct && !parsed.overrideEvidenceHash) {
    throw new Error('NIDHI_OVERRIDE_EVIDENCE_REQUIRED');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await assertUniquePacketBarcode(tx, actor.tenantId, parsed.packetBarcode);

    const customer = await tx.customer.findFirst({
      where: { id: parsed.customerId, tenantId: actor.tenantId, branchId: actor.branchId },
      select: { id: true },
    });
    if (!customer) throw new Error('NIDHI_CUSTOMER_NOT_FOUND');

    const maxLtvPct = parsed.manualOverridePct ?? '80.00';
    const { marketValue, maxLoanable } = parsed.metalType === 'SILVER'
      ? computeSilverAppraisedValue(parsed.netWeightGrams, parsed.silverFineness!, parsed.marketRatePerGram, maxLtvPct)
      : computeGoldAppraisedValue({
      netWeightGrams: parsed.netWeightGrams,
      purityKarat: parsed.purityKarat!,
      marketRatePerGram: parsed.marketRatePerGram,
      maxLtvPct,
    });

    const now = new Date().toISOString();
    const record: CollateralCustodyRecord = {
      barcode: parsed.packetBarcode,
      collateralClass: 'GOLD',
      metalType: parsed.metalType,
      silverFineness: parsed.silverFineness,
      itemSummary: parsed.itemSummary,
      customerId: parsed.customerId,
      grossWeightGrams: parsed.grossWeightGrams,
      netWeightGrams: parsed.netWeightGrams,
      purityKarat: parsed.purityKarat,
      marketValue,
      maxLoanable,
      vaultLocation: parsed.vaultLocation,
      custodyVerified: false,
      discrepancyFlagged: false,
      coverageBreach: false,
      status: 'INTAKE',
      collateralRecordId: parsed.packetBarcode,
      createdById: actor.userId,
      createdAt: now,
      valuations: [
        {
          valuedAt: now,
          marketValue,
          source: parsed.rateSource,
          evidenceHash: parsed.overrideEvidenceHash,
        },
      ],
      movements: [],
    };
    await writeCustodyRecord(tx, actor.tenantId, record);
    await recordCustodyAuditAndValuationInTx(tx, actor, {
      collateralRef: parsed.packetBarcode,
      collateralClass: 'GOLD',
      customerId: parsed.customerId,
      grossMarketValue: marketValue,
      haircutPct: '0.00',
      eligibleValue: marketValue,
      evidenceHash: parsed.overrideEvidenceHash ?? createHash('sha256').update(`${parsed.packetBarcode}:${marketValue}:${parsed.rateSource}`).digest('hex'),
      eventType: 'INTAKE',
      vaultLocation: parsed.vaultLocation,
      notes: `Gold intake ${parsed.metalType} ${parsed.netWeightGrams}g`,
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_COLLATERAL_APPRAISAL_INTAKE',
        entityType: 'gold_collateral',
        entityId: parsed.packetBarcode,
        newValue: JSON.stringify({
          barcode: parsed.packetBarcode,
          metalType: parsed.metalType,
          marketValue,
          maxLoanable,
        }),
      },
    });
    return record;
  });
}

export async function intakePropertyCollateral(
  actor: Actor,
  input: z.input<typeof propertyCollateralSchema>,
): Promise<CollateralCustodyRecord> {
  const parsed = propertyCollateralSchema.parse(input);
  if (!parsed.encumbranceClear) {
    throw new Error('NIDHI_PROPERTY_ENCUMBRANCE_NOT_CLEAR');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await assertUniquePacketBarcode(tx, actor.tenantId, parsed.packetBarcode);

    const customer = await tx.customer.findFirst({
      where: { id: parsed.customerId, tenantId: actor.tenantId, branchId: actor.branchId },
      select: { id: true },
    });
    if (!customer) throw new Error('NIDHI_CUSTOMER_NOT_FOUND');

    const existingCustodyRows = await tx.appSetting.findMany({
      where: { tenantId: actor.tenantId, group: CUSTODY_GROUP },
    });
    const activeCustodyTitle = existingCustodyRows.some((row) => {
      const rec = JSON.parse(row.value) as CollateralCustodyRecord;
      return (
        rec.titleNumber === parsed.titleNumber &&
        rec.status !== 'RELEASED' &&
        rec.status !== 'DISPOSED'
      );
    });
    if (activeCustodyTitle) throw new Error('NIDHI_DUPLICATE_COLLATERAL_PLEDGE');

    const duplicateTitle = await tx.propertyCollateral.findFirst({
      where: {
        tenantId: actor.tenantId,
        registrationNo: parsed.titleNumber,
        mortgageStatus: { in: ['mortgaged', 'pledged'] },
      },
      select: { id: true },
    });
    if (duplicateTitle) throw new Error('NIDHI_DUPLICATE_COLLATERAL_PLEDGE');

    const valuation = new CustodyDecimal(parsed.valuationAmount);
    const maxLoanable = valuation.times(50).div(100).toDecimalPlaces(2, CustodyDecimal.ROUND_HALF_UP);

    const now = new Date().toISOString();
    const record: CollateralCustodyRecord = {
      barcode: parsed.packetBarcode,
      collateralClass: 'PROPERTY',
      customerId: parsed.customerId,
      titleNumber: parsed.titleNumber,
      valuationDate: parsed.valuationDate,
      marketValue: valuation.toFixed(2),
      maxLoanable: maxLoanable.toFixed(2),
      vaultLocation: parsed.vaultLocation,
      custodyVerified: false,
      discrepancyFlagged: false,
      coverageBreach: false,
      status: 'INTAKE',
      collateralRecordId: parsed.packetBarcode,
      createdById: actor.userId,
      createdAt: now,
      valuations: [
        {
          valuedAt: now,
          marketValue: valuation.toFixed(2),
          source: 'PROPERTY_VALUATION',
          evidenceHash: parsed.evidenceHash,
        },
      ],
      movements: [],
    };
    await writeCustodyRecord(tx, actor.tenantId, record);
    await recordCustodyAuditAndValuationInTx(tx, actor, {
      collateralRef: parsed.packetBarcode,
      collateralClass: 'PROPERTY',
      customerId: parsed.customerId,
      grossMarketValue: valuation.toFixed(2),
      valuationDate: parsed.valuationDate,
      haircutPct: '0.00',
      eligibleValue: valuation.toFixed(2),
      evidenceHash: parsed.evidenceHash,
      eventType: 'INTAKE',
      vaultLocation: parsed.vaultLocation,
      notes: `Property intake title ${parsed.titleNumber}`,
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_PROPERTY_COLLATERAL_INTAKE',
        entityType: 'property_collateral',
        entityId: parsed.packetBarcode,
        newValue: JSON.stringify({
          barcode: parsed.packetBarcode,
          titleNumber: parsed.titleNumber,
          marketValue: valuation.toFixed(2),
        }),
      },
    });
    return record;
  });
}

export function acceptCollateralDualCustody(
  actor: Actor,
  barcode: string,
): Promise<CollateralCustodyRecord> {
  const cleanBarcode = nidhiUpperRef.parse(barcode);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const record = await readCustodyRecord(tx, actor.tenantId, cleanBarcode);
    if (!record) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');
    await requirePacketMember(tx, actor, record);
    if (record.pledgedLoanId || record.securityEvidenceId) throw new Error('NIDHI_COLLATERAL_ALREADY_ENCUMBERED');
    if (record.createdById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }
    if (record.status === 'RELEASED' || record.status === 'DISPOSED') {
      throw new Error('NIDHI_COLLATERAL_ALREADY_TERMINAL');
    }

    const updated: CollateralCustodyRecord = {
      ...record,
      custodyVerified: true,
      custodyVerifiedById: actor.userId,
      custodyVerifiedAt: new Date().toISOString(),
      status: record.discrepancyFlagged ? 'DISCREPANCY_LOCKED' : 'IN_CUSTODY',
    };
    await writeCustodyRecord(tx, actor.tenantId, updated);
    await tx.nidhiCollateralCustodyEvent.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        collateralRef: cleanBarcode,
        eventType: 'DUAL_CUSTODY',
        vaultLocation: updated.vaultLocation,
        actorId: record.createdById,
        checkerId: actor.userId,
        notes: 'Dual custody accepted',
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_COLLATERAL_DUAL_CUSTODY_ACCEPTED',
        entityType: 'collateral_custody',
        entityId: cleanBarcode,
        newValue: JSON.stringify({ verifiedById: actor.userId }),
      },
    });
    return updated;
  });
}

async function requirePacketMember(tx: Prisma.TransactionClient, actor: Actor, record: CollateralCustodyRecord) {
  const member = await tx.nidhiMemberProfile.findFirst({
    where: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId,
      customerId: record.customerId, membershipStatus: 'approved' }, select: { id: true },
  });
  if (!member) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');
  return member.id;
}

/** Separate legal security evidence from physical dual custody. */
export function verifyLoanSecurity(actor: Actor, barcode: string, revision: string) {
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'check');
    const record = await readCustodyRecord(tx, actor.tenantId, barcode);
    if (!record || record.barcode !== barcode || record.status !== 'IN_CUSTODY' || !record.custodyVerified ||
        record.discrepancyFlagged || record.coverageBreach || record.securityEvidenceId || record.pledgedLoanId ||
        record.createdById === actor.userId || record.createdById === record.custodyVerifiedById ||
        (record.metalType === 'SILVER' && !record.silverFineness) ||
        (record.collateralClass === 'PROPERTY' && (!record.titleNumber || !record.valuationDate))) {
      throw new Error('NIDHI_COLLATERAL_REQUIRED');
    }
    const memberProfileId = await requirePacketMember(tx, actor, record);
    const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
    const proof = await tx.nidhiEncryptedEvidence.findFirst({
      where: { ...scope, category: 'COLLATERAL', subjectRef: barcode, revision, uploadedById: { not: actor.userId } },
      select: { id: true, checksumSha256: true, uploadedById: true },
    });
    const valuation = await tx.nidhiCollateralValuation.findFirst({
      where: { ...scope, memberProfileId, collateralClass: record.collateralClass, collateralRef: barcode,
        status: 'ACTIVE', grossMarketValue: record.marketValue }, orderBy: { createdAt: 'desc' },
    });
    if (!proof || !valuation || !record.custodyVerifiedById || !await tx.nidhiCollateralCustodyEvent.findFirst({
      where: { ...scope, collateralRef: barcode, eventType: 'DUAL_CUSTODY', actorId: record.createdById,
        checkerId: record.custodyVerifiedById }, select: { id: true },
    })) throw new Error('NIDHI_COLLATERAL_REQUIRED');
    await tx.nidhiCollateralCustodyEvent.create({ data: { ...scope, collateralRef: barcode,
      actorId: proof.uploadedById, checkerId: actor.userId, evidenceHash: proof.checksumSha256, eventType: 'SECURITY_VERIFIED' } });
    await writeCustodyRecord(tx, actor.tenantId, { ...record, securityEvidenceId: proof.id,
      securityCheckerId: actor.userId, collateralRecordId: valuation.id });
    return { barcode, revision };
  });
}

export async function updateLoanPacket(tx: Prisma.TransactionClient, actor: Actor, record: CollateralCustodyRecord,
  loanId: string, status: 'PLEDGED' | 'RELEASED') {
  if (status === 'PLEDGED' ? record.status !== 'IN_CUSTODY' : record.pledgedLoanId !== loanId) {
    throw new Error('NIDHI_COLLATERAL_RELEASE_STATE_INVALID');
  }
  await writeCustodyRecord(tx, actor.tenantId, { ...record, status, pledgedLoanId: loanId });
  await tx.nidhiCollateralCustodyEvent.create({ data: { tenantId: actor.tenantId, appType: actor.appType,
    branchId: actor.branchId, collateralRef: record.barcode, loanId, actorId: actor.userId, eventType: status } });
}

const custodyMoveSchema = z.object({
  barcode: nidhiUpperRef,
  fromLocation: z.string().trim().min(2).max(120),
  toLocation: z.string().trim().min(2).max(120),
  reason: z.string().trim().min(3).max(255),
}).strict();

export function moveCollateralPacket(
  actor: Actor,
  input: z.input<typeof custodyMoveSchema>,
): Promise<CollateralCustodyRecord> {
  const parsed = custodyMoveSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const record = await readCustodyRecord(tx, actor.tenantId, parsed.barcode);
    if (!record) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');
    if (record.discrepancyFlagged || record.status === 'RELEASED' || record.status === 'DISPOSED') {
      throw new Error('NIDHI_COLLATERAL_MOVEMENT_BLOCKED');
    }
    if (record.vaultLocation !== parsed.fromLocation) {
      throw new Error('NIDHI_COLLATERAL_LOCATION_MISMATCH');
    }

    const movedAt = new Date().toISOString();
    const updated: CollateralCustodyRecord = {
      ...record,
      vaultLocation: parsed.toLocation,
      movements: [
        ...record.movements,
        {
          movedAt,
          fromLocation: parsed.fromLocation,
          toLocation: parsed.toLocation,
          reason: parsed.reason,
          movedById: actor.userId,
        },
      ],
    };
    if (record.collateralClass === 'GOLD') {
      await tx.goldLoanCollateral.updateMany({
        where: { packetNo: record.barcode, tenantId: actor.tenantId },
        data: { storageLocation: parsed.toLocation },
      });
    }
    await writeCustodyRecord(tx, actor.tenantId, updated);
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_COLLATERAL_VAULT_MOVEMENT',
        entityType: 'collateral_custody',
        entityId: parsed.barcode,
        newValue: JSON.stringify(parsed),
      },
    });
    return updated;
  });
}

const discrepancySchema = z.object({
  barcode: nidhiUpperRef,
  expectedLocation: z.string().trim().min(2).max(120),
  actualLocation: z.string().trim().min(2).max(120),
  details: z.string().trim().min(5).max(500),
}).strict();

export function reportCustodyDiscrepancy(
  actor: Actor,
  input: z.input<typeof discrepancySchema>,
): Promise<CollateralCustodyRecord> {
  const parsed = discrepancySchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const record = await readCustodyRecord(tx, actor.tenantId, parsed.barcode);
    if (!record) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');

    const updated: CollateralCustodyRecord = {
      ...record,
      discrepancyFlagged: true,
      discrepancyNote: `${parsed.expectedLocation} -> ${parsed.actualLocation}: ${parsed.details}`,
      status: 'DISCREPANCY_LOCKED',
    };
    await writeCustodyRecord(tx, actor.tenantId, updated);
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_COLLATERAL_CUSTODY_DISCREPANCY',
        entityType: 'collateral_custody',
        entityId: parsed.barcode,
        newValue: JSON.stringify(parsed),
      },
    });
    return updated;
  });
}

const revaluationSchema = z.object({
  barcode: nidhiUpperRef,
  newMarketValue: nidhiMoney,
  loanOutstandingPrincipal: nidhiMoney,
  source: z.string().trim().min(2).max(120),
  evidenceHash: nidhiEvidenceHash.optional(),
}).strict();

export function revalueCollateral(
  actor: Actor,
  input: z.input<typeof revaluationSchema>,
): Promise<CollateralCustodyRecord> {
  const parsed = revaluationSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const record = await readCustodyRecord(tx, actor.tenantId, parsed.barcode);
    if (!record) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');

    const newVal = new CustodyDecimal(parsed.newMarketValue);
    const ltvCap = record.collateralClass === 'GOLD' ? 80 : 50;
    const newMaxLoanable = newVal.times(ltvCap).div(100).toDecimalPlaces(2, CustodyDecimal.ROUND_HALF_UP);
    const outstanding = new CustodyDecimal(parsed.loanOutstandingPrincipal);
    const coverageBreach = outstanding.gt(newMaxLoanable);

    const updated: CollateralCustodyRecord = {
      ...record,
      marketValue: newVal.toFixed(2),
      maxLoanable: newMaxLoanable.toFixed(2),
      coverageBreach,
      valuations: [
        ...record.valuations,
        {
          valuedAt: new Date().toISOString(),
          marketValue: newVal.toFixed(2),
          source: parsed.source,
          evidenceHash: parsed.evidenceHash,
        },
      ],
    };
    await writeCustodyRecord(tx, actor.tenantId, updated);

    if (coverageBreach) {
      await tx.accountingApproval.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          entityType: 'nidhi_collateral_coverage_breach',
          entityId: parsed.barcode,
          amount: 0,
          approverRole: 'checker',
          requestedById: actor.userId,
          status: 'pending',
          reviewNote: `Outstanding ${outstanding.toFixed(2)} exceeds ${ltvCap}% LTV cap ${newMaxLoanable.toFixed(2)}`,
        },
      });
    }
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_COLLATERAL_REVALUED',
        entityType: 'collateral_custody',
        entityId: parsed.barcode,
        newValue: JSON.stringify({
          newMarketValue: newVal.toFixed(2),
          newMaxLoanable: newMaxLoanable.toFixed(2),
          coverageBreach,
        }),
      },
    });
    return updated;
  });
}

const collateralReleaseSchema = z.object({
  barcode: nidhiUpperRef,
  loanId: nidhiReference,
  recipientName: z.string().trim().min(2).max(120),
  recipientIdProof: z.string().trim().min(4).max(80),
  evidenceHash: nidhiEvidenceHash,
}).strict();

async function requireLegacyCustodyAction(tx: Prisma.TransactionClient, actor: Actor, loanId: string, collateralId: string) {
  if (await tx.nidhiSecuredLoan.findFirst({
    // Custody register keys are company-wide. This integrity check returns no loan details.
    where: { tenantId: actor.tenantId, appType: actor.appType, schemeVersionId: { not: null },
      OR: [{ branchId: actor.branchId, loanId }, { collateralId, collateralReleaseStatus: { not: 'RELEASED' } }] },
    select: { id: true },
  })) throw new Error('NIDHI_LOAN_V2_SERVICING_REQUIRED');
}

export function proposeCollateralRelease(
  actor: Actor,
  input: z.input<typeof collateralReleaseSchema>,
) {
  const parsed = collateralReleaseSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const record = await readCustodyRecord(tx, actor.tenantId, parsed.barcode);
    if (!record) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');
    await requireLegacyCustodyAction(tx, actor, parsed.loanId, record.collateralRecordId);
    if (record.status === 'RELEASED' || record.status === 'DISPOSED') {
      throw new Error('NIDHI_COLLATERAL_ALREADY_RELEASED');
    }

    const loan = await tx.loan.findFirst({
      where: {
        id: parsed.loanId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
      },
      select: { id: true, status: true },
    });
    if (!loan || !['closed', 'settled'].includes(loan.status)) {
      throw new Error('NIDHI_COLLATERAL_RELEASE_LOAN_NOT_CLOSED');
    }

    const approval = await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_collateral_release',
        entityId: parsed.barcode,
        amount: 0,
        approverRole: 'checker',
        requestedById: actor.userId,
        status: 'pending',
        reviewNote: JSON.stringify(parsed),
      },
    });
    return approval;
  });
}

export function approveCollateralRelease(actor: Actor, approvalId: string) {
  const cleanId = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const approval = await tx.accountingApproval.findFirst({
      where: {
        id: cleanId,
        tenantId: actor.tenantId,
        entityType: 'nidhi_collateral_release',
        status: 'pending',
      },
    });
    if (!approval || !approval.reviewNote) throw new Error('NIDHI_APPROVAL_NOT_FOUND');
    if (approval.requestedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }

    const payload = collateralReleaseSchema.parse(JSON.parse(approval.reviewNote));
    const record = await readCustodyRecord(tx, actor.tenantId, payload.barcode);
    if (!record) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');
    await requireLegacyCustodyAction(tx, actor, payload.loanId, record.collateralRecordId);
    if (record.status === 'RELEASED' || record.status === 'DISPOSED') {
      throw new Error('NIDHI_COLLATERAL_ALREADY_RELEASED');
    }

    const releasedAt = new Date();
    const updated: CollateralCustodyRecord = {
      ...record,
      status: 'RELEASED',
      releaseReceipt: {
        releasedAt: releasedAt.toISOString(),
        releasedById: actor.userId,
        recipientName: payload.recipientName,
        recipientIdProof: payload.recipientIdProof,
        evidenceHash: payload.evidenceHash,
      },
    };
    await writeCustodyRecord(tx, actor.tenantId, updated);
    await tx.nidhiCollateralCustodyEvent.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        collateralRef: payload.barcode,
        loanId: payload.loanId,
        eventType: 'RELEASED',
        handoverReceiptRef: payload.recipientIdProof,
        evidenceHash: payload.evidenceHash,
        actorId: approval.requestedById,
        checkerId: actor.userId,
        notes: `Released to ${payload.recipientName}`,
      },
    });

    if (record.collateralClass === 'GOLD') {
      await tx.goldLoanCollateral.updateMany({
        where: { packetNo: record.barcode, tenantId: actor.tenantId },
        data: { releaseStatus: 'released', releasedAt },
      });
    } else if (record.titleNumber) {
      await tx.propertyCollateral.updateMany({
        where: { registrationNo: record.titleNumber, tenantId: actor.tenantId },
        data: { mortgageStatus: 'released', releasedAt, releasedBy: actor.userId },
      });
    }

    await tx.accountingApproval.update({
      where: { id: approval.id },
      data: {
        status: 'approved',
        approvedById: actor.userId,
        reviewedAt: releasedAt,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_COLLATERAL_RELEASED_TO_MEMBER',
        entityType: 'collateral_custody',
        entityId: payload.barcode,
        newValue: JSON.stringify(updated.releaseReceipt),
      },
    });
    return updated;
  });
}

const disposalProposalSchema = collateralDisposalSchema.extend({
  barcode: nidhiUpperRef,
});

export async function proposeCollateralDisposal(
  actor: Actor,
  input: z.input<typeof disposalProposalSchema>,
) {
  const parsed = disposalProposalSchema.parse(input);
  const noticeMs = Date.parse(`${parsed.noticeDate}T00:00:00.000Z`);
  const disposalMs = Date.parse(`${parsed.disposalDate}T00:00:00.000Z`);
  const diffDays = Math.floor((disposalMs - noticeMs) / 86_400_000);
  if (diffDays < parsed.minimumWaitingDays) {
    throw new Error('NIDHI_DISPOSAL_WAITING_PERIOD_ACTIVE');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const record = await readCustodyRecord(tx, actor.tenantId, parsed.barcode);
    if (!record) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');
    await requireLegacyCustodyAction(tx, actor, parsed.loanId, record.collateralRecordId);
    if (record.status === 'RELEASED' || record.status === 'DISPOSED') {
      throw new Error('NIDHI_COLLATERAL_ALREADY_TERMINAL');
    }

    const loan = await tx.loan.findFirst({
      where: {
        id: parsed.loanId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
      },
      select: { id: true, outstandingPrincipal: true, principal: true },
    });
    if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');

    const allocation = allocateDisposalProceeds({
      auctionProceeds: parsed.auctionProceeds,
      disposalCharges: parsed.disposalCharges,
      accruedInterest: '0.00',
      outstandingPrincipal: (loan.outstandingPrincipal ?? loan.principal).toFixed(2),
    });

    return tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_collateral_disposal',
        entityId: parsed.barcode,
        amount: 0,
        approverRole: 'checker',
        requestedById: actor.userId,
        status: 'pending',
        reviewNote: JSON.stringify({ ...parsed, allocation }),
      },
    });
  });
}

export function approveCollateralDisposal(actor: Actor, approvalId: string) {
  const cleanId = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const approval = await tx.accountingApproval.findFirst({
      where: {
        id: cleanId,
        tenantId: actor.tenantId,
        entityType: 'nidhi_collateral_disposal',
        status: 'pending',
      },
    });
    if (!approval || !approval.reviewNote) throw new Error('NIDHI_APPROVAL_NOT_FOUND');
    if (approval.requestedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }

    const payload = JSON.parse(approval.reviewNote) as z.infer<typeof disposalProposalSchema> & {
      allocation: ReturnType<typeof allocateDisposalProceeds>;
    };
    const record = await readCustodyRecord(tx, actor.tenantId, payload.barcode);
    if (!record) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');
    await requireLegacyCustodyAction(tx, actor, payload.loanId, record.collateralRecordId);
    if (record.status === 'DISPOSED' || record.status === 'RELEASED') {
      throw new Error('NIDHI_COLLATERAL_ALREADY_TERMINAL');
    }

    const disposedAt = new Date();
    const updated: CollateralCustodyRecord = {
      ...record,
      status: 'DISPOSED',
      disposalSummary: {
        disposedAt: disposedAt.toISOString(),
        loanId: payload.loanId,
        auctionProceeds: payload.auctionProceeds,
        disposalCharges: payload.disposalCharges,
        ...payload.allocation,
        noticeEvidenceHash: payload.noticeEvidenceHash,
      },
    };
    await writeCustodyRecord(tx, actor.tenantId, updated);
    await tx.nidhiCollateralCustodyEvent.create({
      data: {
        tenantId: actor.tenantId,
        appType: NIDHI_APP_TYPE,
        branchId: actor.branchId,
        collateralRef: payload.barcode,
        loanId: payload.loanId,
        eventType: 'DISPOSED',
        handoverReceiptRef: null,
        evidenceHash: payload.noticeEvidenceHash,
        actorId: approval.requestedById,
        checkerId: actor.userId,
        notes: 'Disposed via auction',
      },
    });

    if (record.collateralClass === 'GOLD') {
      await tx.goldLoanCollateral.updateMany({
        where: { packetNo: record.barcode, tenantId: actor.tenantId },
        data: { releaseStatus: 'disposed', releasedAt: disposedAt },
      });
    } else if (record.titleNumber) {
      await tx.propertyCollateral.updateMany({
        where: { registrationNo: record.titleNumber, tenantId: actor.tenantId },
        data: { mortgageStatus: 'disposed', releasedAt: disposedAt, releasedBy: actor.userId },
      });
    }

    await tx.loan.updateMany({
      where: { id: payload.loanId, tenantId: actor.tenantId, branchId: actor.branchId },
      data: { status: 'closed', closedAt: disposedAt },
    });

    await tx.accountingApproval.update({
      where: { id: approval.id },
      data: {
        status: 'approved',
        approvedById: actor.userId,
        reviewedAt: disposedAt,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_COLLATERAL_DISPOSAL_EXECUTED',
        entityType: 'collateral_custody',
        entityId: payload.barcode,
        newValue: JSON.stringify({
          ...updated.disposalSummary,
          digest: createHash('sha256').update(JSON.stringify(updated.disposalSummary)).digest('hex'),
        }),
      },
    });
    return updated;
  });
}

export async function listCollateralCustodyRecords(tenantId: string, scope?: { appType: string; branchId: string }): Promise<CollateralCustodyRecord[]> {
  const branch = scope && { tenantId, appType: scope.appType, branchId: scope.branchId };
  const refs = branch && await prisma.nidhiCollateralCustodyEvent.findMany({
    where: { ...branch, eventType: 'INTAKE' }, select: { collateralRef: true },
  });
  const rows = await prisma.appSetting.findMany({
    where: { tenantId, group: CUSTODY_GROUP, ...(refs ? { key: { in: refs.map(r => custodyKey(r.collateralRef)) } } : {}) },
    orderBy: { updatedAt: 'desc' },
  });
  const records = rows.map((r) => JSON.parse(r.value) as CollateralCustodyRecord);
  if (!branch || !records.length) return records;
  const proofs = await prisma.nidhiEncryptedEvidence.findMany({
    where: { ...branch, category: 'COLLATERAL', subjectRef: { in: records.map(r => r.barcode) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { subjectRef: true, revision: true },
  });
  return records.map(r => ({ ...r, evidenceRevision: proofs.find(p => p.subjectRef === r.barcode)?.revision }));
}

export async function uploadCollateralEvidence(
  actor: Actor,
  barcode: string,
  revision: string,
  content: Buffer,
  mimeType: string,
) {
  const cleanBarcode = nidhiUpperRef.parse(barcode);
  const cleanRev = z.string().trim().min(1).max(64).parse(revision);
  const prepared = await prepareEncryptedEvidence(content, mimeType);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const record = await readCustodyRecord(tx, actor.tenantId, cleanBarcode);
    if (!record || record.barcode !== cleanBarcode) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');
    if (record.securityEvidenceId || record.pledgedLoanId) throw new Error('NIDHI_COLLATERAL_ALREADY_ENCUMBERED');
    const customer = await tx.customer.findFirst({
      where: {
        id: record.customerId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!customer) throw new Error('NIDHI_COLLATERAL_CUSTODY_NOT_FOUND');
    return storeEncryptedEvidenceInTx(
      tx,
      {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        category: 'COLLATERAL',
        subjectRef: cleanBarcode,
        revision: cleanRev,
      },
      actor.userId,
      prepared,
    );
  });
}

export function readCollateralEvidence(actor: Actor, barcode: string, revision: string) {
  return readEncryptedEvidence(actor, 'COLLATERAL', barcode, revision);
}
