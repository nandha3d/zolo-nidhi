import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { formatBusinessDate } from '@/lib/businessTime';
import prisma from '@/lib/db';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from './approvalIntent';
import { assertLegacyLoanServicing, readV2LoanContract } from './loanV2Contract';
import { readV2LoanEconomics } from './loanV2Servicing';
import type { NidhiPolicyActor } from './policyStore';
import {
  buildExportArtifactDigest,
  computeNidhiAssetClassification,
  computeProvisionDelta,
  type NidhiAssetClass,
  otsSettlementSchema,
  PROVISION_RATES_PCT,
  recoveryFollowUpSchema,
  trackedExportSchema,
} from './recoveryProvisioningRules';

type Actor = NidhiPolicyActor;
const REC_CLASS_GROUP = 'nidhi_recovery_classifications';
const REC_PROVISION_GROUP = 'nidhi_provisioning_batches';
const REC_FOLLOWUP_GROUP = 'nidhi_recovery_followups';
const RPT_EXPORT_GROUP = 'nidhi_tracked_exports';

export interface ClassificationHistoryRecord {
  loanId: string;
  loanCode: string;
  asOfDate: string;
  daysPastDue: number;
  agingBucket: string;
  computedClass: NidhiAssetClass;
  effectiveClass: NidhiAssetClass;
  provisionRatePct: string;
  overrideRequested: boolean;
  overrideApproved: boolean;
  overrideReason?: string;
  classifiedById: string;
  approvedById?: string;
  monthsInNpa?: number;
  incomeSuspended?: boolean;
  curePolicyHold?: boolean;
}

export interface ProvisionBatchRecord {
  batchRef: string;
  businessDate: string;
  totalTargetProvision: string;
  totalPreviousProvision: string;
  totalDelta: string;
  itemsCount: number;
  createdById: string;
  createdAt: string;
}

export interface RecoveryFollowUpCase {
  caseId: string;
  loanId: string;
  templateCode: string;
  contactedAt: string;
  outcome: string;
  notes: string;
  disputeFrozen: boolean;
  recordedById: string;
}

export interface TrackedExportJob {
  exportId: string;
  reportType: string;
  asOfDate: string;
  branchId: string;
  maskedSensitiveFields: boolean;
  checksum: string;
  expiresAt: string;
  createdById: string;
  createdAt: string;
}

const classifyLoanSchema = z.object({
  loanId: nidhiReference,
  asOfDate: z.iso.date(),
  daysPastDue: z.number().int().min(0).max(5000),
  overrideClass: z.enum(['STANDARD', 'SUB_STANDARD', 'DOUBTFUL_1', 'DOUBTFUL_2', 'DOUBTFUL_3', 'LOSS']).optional(),
  overrideReason: z.string().trim().min(5).max(255).optional(),
  evidenceHash: nidhiEvidenceHash.optional(),
}).strict();

export async function recordLoanClassificationRun(
  actor: Actor,
  input: z.input<typeof classifyLoanSchema>,
  options?: { deriveCurrent: true },
): Promise<ClassificationHistoryRecord> {
  const parsed = classifyLoanSchema.parse(input);
  if (parsed.overrideClass && (!parsed.overrideReason || !parsed.evidenceHash)) {
    throw new Error('NIDHI_CLASSIFICATION_OVERRIDE_EVIDENCE_REQUIRED');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, parsed.overrideClass ? 'make' : 'check');
    const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
    const loan = await tx.loan.findFirst({
      where: {
        id: parsed.loanId,
        ...scope,
      },
      select: { id: true, loanCode: true, lastNpaReviewDate: true, status: true, deletedAt: true },
    });
    if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');

    const key = `nidhi_rec_class:${loan.id}:${parsed.asOfDate}`;
    let daysPastDue = parsed.daysPastDue;
    const secured = await tx.nidhiSecuredLoan.findFirst({
      where: { ...scope, loanId: loan.id, schemeVersionId: { not: null } },
    });
    if (options?.deriveCurrent) {
      if (parsed.asOfDate !== formatBusinessDate(new Date()) || parsed.overrideClass ||
        loan.deletedAt || !['active', 'npa', ...(secured ? ['overdue'] : [])].includes(loan.status) ||
        (loan.lastNpaReviewDate && formatBusinessDate(loan.lastNpaReviewDate) > parsed.asOfDate)) {
        throw new Error('NIDHI_SCHEDULED_CLASSIFICATION_DATE_OR_LOAN_INVALID');
      }
      const prior = await tx.appSetting.findUnique({
        where: { tenantId_key: { tenantId: actor.tenantId, key }, group: REC_CLASS_GROUP },
      });
      if (prior) return JSON.parse(prior.value) as ClassificationHistoryRecord;
    }
    const date = new Date(`${parsed.asOfDate}T00:00:00.000Z`);
    let curePolicyHold = false;
    if (secured) {
      if (loan.deletedAt || date > new Date(`${formatBusinessDate(new Date())}T00:00:00.000Z`)) {
        throw new Error('NIDHI_SCHEDULED_CLASSIFICATION_DATE_OR_LOAN_INVALID');
      }
      const events = await tx.nidhiFinancialEvent.findMany({
        where: { ...scope, subjectRef: loan.id, businessDate: { lte: date },
          OR: [{ reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: date } } } }],
          AND: [{ OR: [{ kind: 'loan_v2_bank_receipt' }, { kind: 'loan_funded' }] }] },
        orderBy: [{ sequence: 'asc' }, { id: 'asc' }],
        select: { id: true, businessDate: true, allocation: true, kind: true },
      });
      if (!events.some(event => event.id === secured.fundingEventId)) throw new Error('NIDHI_LOAN_V2_RECONCILIATION_REQUIRED');
      const receipts = events.filter(event => event.kind === 'loan_v2_bank_receipt')
        .map(event => ({ ...event, valueDate: event.businessDate.toISOString().slice(0, 10) }));
      const additionalTranches = events
        .filter(event => event.kind === 'loan_funded' && event.id !== secured.fundingEventId)
        .flatMap(event => {
          const part = Array.isArray(event.allocation)
            ? event.allocation.find(
                (entry): entry is { component?: string; amount?: string } =>
                  Boolean(entry && typeof entry === 'object' && (entry as { component?: string }).component === 'principal'),
              )
            : undefined;
          return part?.amount ? [{ reference: event.id, valueDate: event.businessDate.toISOString().slice(0, 10), amount: part.amount }] : [];
        });
      const signed = readV2LoanContract(scope, secured);
      const economy = await readV2LoanEconomics(
        tx, scope, loan.id, secured.quoteHash, signed, parsed.asOfDate, receipts,
        additionalTranches.length > 0 ? additionalTranches : undefined,
      );
      daysPastDue = economy.daysPastDue;
      curePolicyHold = Boolean(economy.revision && daysPastDue > 0);
    } else if (options?.deriveCurrent) {
      const oldest = await tx.instalment.findFirst({
        where: {
          loanId: loan.id, loan: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
          dueDate: { lt: date }, receivedAmount: { lt: tx.instalment.fields.dueAmount },
        },
        orderBy: { dueDate: 'asc' },
        select: { dueDate: true },
      });
      daysPastDue = oldest ? (date.getTime() - oldest.dueDate.getTime()) / 86_400_000 : 0;
    }
    const computed = computeNidhiAssetClassification(daysPastDue);
    const overrideRequested = Boolean(parsed.overrideClass && parsed.overrideClass !== computed.assetClass);
    const effectiveClass = overrideRequested ? computed.assetClass : computed.assetClass;

    const record: ClassificationHistoryRecord = {
      loanId: loan.id,
      loanCode: loan.loanCode,
      asOfDate: parsed.asOfDate,
      daysPastDue,
      agingBucket: computed.agingBucket,
      computedClass: computed.assetClass,
      effectiveClass,
      provisionRatePct: PROVISION_RATES_PCT[effectiveClass],
      overrideRequested,
      overrideApproved: !overrideRequested,
      overrideReason: parsed.overrideReason,
      classifiedById: actor.userId,
      incomeSuspended: daysPastDue > 90,
      curePolicyHold,
    };

    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: actor.tenantId, key } },
      create: {
        tenantId: actor.tenantId,
        key,
        value: JSON.stringify(record),
        group: REC_CLASS_GROUP,
      },
      update: {
        value: JSON.stringify(record),
      },
    });

    if (overrideRequested && parsed.overrideClass) {
      await tx.accountingApproval.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          entityType: 'nidhi_asset_class_override',
          entityId: key,
          amount: 0,
          approverRole: 'checker',
          requestedById: actor.userId,
          status: 'pending',
          reviewNote: JSON.stringify({
            requestedClass: parsed.overrideClass,
            reason: parsed.overrideReason,
            evidenceHash: parsed.evidenceHash,
          }),
        },
      });
    }

    await tx.loan.update({
      where: { id: loan.id },
      data: {
        npaStatus: effectiveClass,
        npaDaysOverdue: daysPastDue,
        lastNpaReviewDate: new Date(`${parsed.asOfDate}T00:00:00.000Z`),
      },
    });

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_LOAN_ASSET_CLASSIFIED',
        entityType: 'loan',
        entityId: loan.id,
        newValue: JSON.stringify(record),
      },
    });
    return record;
  });
}

export async function approveLoanClassificationOverride(actor: Actor, approvalId: string) {
  const cleanId = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const approval = await tx.accountingApproval.findFirst({
      where: {
        id: cleanId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_asset_class_override',
        status: 'pending',
      },
    });
    if (!approval || !approval.reviewNote) throw new Error('NIDHI_APPROVAL_NOT_FOUND');
    if (approval.requestedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }

    const req = JSON.parse(approval.reviewNote) as { requestedClass: NidhiAssetClass };
    const row = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key: approval.entityId } },
    });
    if (!row) throw new Error('NIDHI_CLASSIFICATION_NOT_FOUND');
    const rec = JSON.parse(row.value) as ClassificationHistoryRecord;
    const scopedLoan = await tx.loan.findFirst({
      where: { id: rec.loanId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId, deletedAt: null },
      select: { id: true },
    });
    if (!scopedLoan) throw new Error('NIDHI_LOAN_NOT_FOUND');
    const updated: ClassificationHistoryRecord = {
      ...rec,
      effectiveClass: req.requestedClass,
      provisionRatePct: PROVISION_RATES_PCT[req.requestedClass],
      overrideApproved: true,
      approvedById: actor.userId,
    };
    await tx.appSetting.update({ where: { id: row.id }, data: { value: JSON.stringify(updated) } });
    await tx.loan.update({
      where: { id: scopedLoan.id, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      data: { npaStatus: req.requestedClass },
    });
    await tx.accountingApproval.update({
      where: { id: approval.id },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: new Date() },
    });
    return updated;
  });
}

const provisionBatchSchema = z.object({
  batchRef: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
  businessDate: z.iso.date(),
  entries: z.array(
    z.object({
      loanId: nidhiReference,
      outstandingPrincipal: nidhiMoney,
      provisionRatePct: nidhiMoney,
      previousProvision: nidhiMoney,
    }).strict(),
  ).min(1),
}).strict();

export async function runIdempotentProvisioningBatch(
  actor: Actor,
  input: z.input<typeof provisionBatchSchema>,
): Promise<{ batch: ProvisionBatchRecord; replayed: boolean }> {
  const parsed = provisionBatchSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const key = `nidhi_prov_batch:${parsed.batchRef}`;
    const existing = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key } },
    });
    if (existing) {
      return {
        batch: JSON.parse(existing.value) as ProvisionBatchRecord,
        replayed: true,
      };
    }

    const BatchDec = Prisma.Decimal.clone({ precision: 34 });
    let totalTarget = new BatchDec(0);
    let totalPrev = new BatchDec(0);
    let totalDelta = new BatchDec(0);

    for (const item of parsed.entries) {
      const calc = computeProvisionDelta(item);
      totalTarget = totalTarget.plus(calc.targetProvision);
      totalPrev = totalPrev.plus(calc.previousProvision);
      totalDelta = totalDelta.plus(calc.delta);
    }

    const batch: ProvisionBatchRecord = {
      batchRef: parsed.batchRef,
      businessDate: parsed.businessDate,
      totalTargetProvision: totalTarget.toFixed(2),
      totalPreviousProvision: totalPrev.toFixed(2),
      totalDelta: totalDelta.toFixed(2),
      itemsCount: parsed.entries.length,
      createdById: actor.userId,
      createdAt: new Date().toISOString(),
    };
    await tx.appSetting.create({
      data: {
        tenantId: actor.tenantId,
        key,
        value: JSON.stringify(batch),
        group: REC_PROVISION_GROUP,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_PROVISION_BATCH_POSTED',
        entityType: 'provisioning_batch',
        entityId: parsed.batchRef,
        newValue: JSON.stringify(batch),
      },
    });
    return { batch, replayed: false };
  });
}

export async function logRecoveryFollowUp(
  actor: Actor,
  input: z.input<typeof recoveryFollowUpSchema>,
): Promise<RecoveryFollowUpCase> {
  const parsed = recoveryFollowUpSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const loan = await tx.loan.findFirst({
      where: {
        id: parsed.loanId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
      },
      select: { id: true },
    });
    if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');

    const record: RecoveryFollowUpCase = {
      ...parsed,
      disputeFrozen: parsed.outcome === 'DISPUTE_RAISED',
      recordedById: actor.userId,
    };
    const key = `nidhi_rec_fu:${parsed.caseId}`;
    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: actor.tenantId, key } },
      create: {
        tenantId: actor.tenantId,
        key,
        value: JSON.stringify(record),
        group: REC_FOLLOWUP_GROUP,
      },
      update: { value: JSON.stringify(record) },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_RECOVERY_FOLLOWUP_LOGGED',
        entityType: 'recovery_case',
        entityId: parsed.caseId,
        newValue: JSON.stringify(record),
      },
    });
    return record;
  });
}

export async function proposeOtsSettlement(
  actor: Actor,
  input: z.input<typeof otsSettlementSchema>,
) {
  const parsed = otsSettlementSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    await assertLegacyLoanServicing(tx, actor, parsed.loanId);
    const loan = await tx.loan.findFirst({
      where: {
        id: parsed.loanId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
      },
      select: { id: true, status: true },
    });
    if (!loan) throw new Error('NIDHI_LOAN_NOT_FOUND');
    if (['closed', 'settled'].includes(loan.status)) {
      throw new Error('NIDHI_LOAN_ALREADY_CLOSED');
    }

    return tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_ots_settlement',
        entityId: loan.id,
        amount: new Prisma.Decimal(parsed.approvedSettlementAmount),
        approverRole: 'checker',
        requestedById: actor.userId,
        status: 'pending',
        reviewNote: JSON.stringify(parsed),
      },
    });
  });
}

export async function approveOtsSettlement(actor: Actor, approvalId: string) {
  const cleanId = nidhiReference.parse(approvalId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const approval = await tx.accountingApproval.findFirst({
      where: {
        id: cleanId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_ots_settlement',
        status: 'pending',
      },
    });
    if (!approval || !approval.reviewNote) throw new Error('NIDHI_APPROVAL_NOT_FOUND');
    if (approval.requestedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }

    const payload = otsSettlementSchema.parse(JSON.parse(approval.reviewNote));
    await assertLegacyLoanServicing(tx, actor, payload.loanId);
    const closedAt = new Date();
    const updatedLoan = await tx.loan.updateMany({
      where: { id: payload.loanId, tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId },
      data: {
        status: 'closed',
        closedAt,
        closureType: payload.settlementType === 'OTS' ? 'ots_settled' : 'written_off',
        outstandingPrincipal: 0,
      },
    });
    if (updatedLoan.count !== 1) throw new Error('NIDHI_LOAN_NOT_FOUND');
    await tx.accountingApproval.update({
      where: { id: approval.id },
      data: { status: 'approved', approvedById: actor.userId, reviewedAt: closedAt },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: `NIDHI_LOAN_${payload.settlementType}_APPROVED`,
        entityType: 'loan',
        entityId: payload.loanId,
        newValue: JSON.stringify(payload),
      },
    });
    return {
      loanId: payload.loanId,
      settlementType: payload.settlementType,
      approvedSettlementAmount: payload.approvedSettlementAmount,
      waiverAmount: payload.waiverAmount,
      status: 'closed' as const,
    };
  });
}

export async function createTrackedReportExport(
  actor: Actor,
  input: z.input<typeof trackedExportSchema>,
): Promise<TrackedExportJob> {
  const parsed = trackedExportSchema.parse(input);
  if (parsed.branchId !== actor.branchId) {
    throw new Error('NIDHI_SCOPE_DENIED');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
    const checksum = buildExportArtifactDigest({ ...parsed, actor: actor.userId, ts: now.toISOString() });
    const exportId = `exp_${checksum.slice(0, 16)}`;

    const job: TrackedExportJob = {
      exportId,
      reportType: parsed.reportType,
      asOfDate: parsed.asOfDate,
      branchId: parsed.branchId,
      maskedSensitiveFields: parsed.maskSensitiveFields,
      checksum,
      expiresAt,
      createdById: actor.userId,
      createdAt: now.toISOString(),
    };
    await tx.appSetting.create({
      data: {
        tenantId: actor.tenantId,
        key: `nidhi_export:${exportId}`,
        value: JSON.stringify(job),
        group: RPT_EXPORT_GROUP,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_REPORT_EXPORT_CREATED',
        entityType: 'report_export',
        entityId: exportId,
        newValue: JSON.stringify(job),
      },
    });
    return job;
  });
}

export async function listRecoveryAndExportData(tenantId: string) {
  const [classifications, provisionBatches, followUps, trackedExports] = await Promise.all([
    prisma.appSetting.findMany({ where: { tenantId, group: REC_CLASS_GROUP }, orderBy: { updatedAt: 'desc' } }),
    prisma.appSetting.findMany({ where: { tenantId, group: REC_PROVISION_GROUP }, orderBy: { updatedAt: 'desc' } }),
    prisma.appSetting.findMany({ where: { tenantId, group: REC_FOLLOWUP_GROUP }, orderBy: { updatedAt: 'desc' } }),
    prisma.appSetting.findMany({ where: { tenantId, group: RPT_EXPORT_GROUP }, orderBy: { updatedAt: 'desc' } }),
  ]);

  return {
    classifications: classifications.map((r) => JSON.parse(r.value) as ClassificationHistoryRecord),
    provisionBatches: provisionBatches.map((r) => JSON.parse(r.value) as ProvisionBatchRecord),
    followUps: followUps.map((r) => JSON.parse(r.value) as RecoveryFollowUpCase),
    trackedExports: trackedExports.map((r) => JSON.parse(r.value) as TrackedExportJob),
  };
}
