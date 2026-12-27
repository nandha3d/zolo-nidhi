import { createHash } from 'node:crypto';
import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import prisma from '@/lib/db';
import { nidhiReference } from '../approvalIntent';
import {
  bankAccountRegisterSchema,
  bankReconCloseSchema,
  computeBankReconciliationBalance,
  manualBankMatchSchema,
  maskBankAccountNumber,
} from '../paymentsTellerBankRules';
import type { NidhiPolicyActor } from '../policyStore';

type Actor = NidhiPolicyActor;
const BANK_ACCOUNTS_GROUP = 'nidhi_bank_accounts';
const BANK_RECON_GROUP = 'nidhi_bank_reconciliations';

export interface RegisteredBankAccount {
  id: string;
  branchId?: string;
  ownerType: 'HOUSE_BANK' | 'MEMBER_BENEFICIARY';
  customerId?: string;
  bankName: string;
  branchName: string;
  ifscCode: string;
  maskedAccountNumber: string;
  accountDigest: string;
  accountHolderName: string;
  ownershipEvidenceHash: string;
  ledgerAccountId?: string;
  effectiveFrom?: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  requestedById: string;
  approvedById?: string;
  approvedAt?: string;
  createdAt: string;
}

export interface BankReconCloseRecord {
  id: string;
  branchId?: string;
  bankAccountId: string;
  periodEndDate: string;
  openingBalance: string;
  matchedCredits: string;
  matchedDebits: string;
  computedEndingBalance: string;
  statementEndingBalance: string;
  variance: string;
  balanced: boolean;
  unmatchedLineIds: string[];
  reconHash: string;
  evidenceHash: string;
  status: 'PENDING_APPROVAL' | 'CLOSED';
  requestedById: string;
  approvedById?: string;
  approvedAt?: string;
}

export async function proposeBankAccountRegistration(
  actor: Actor,
  input: z.input<typeof bankAccountRegisterSchema>,
): Promise<RegisteredBankAccount> {
  const parsed = bankAccountRegisterSchema.parse(input);
  if (parsed.ownerType === 'MEMBER_BENEFICIARY' && !parsed.customerId) {
    throw new Error('NIDHI_MEMBER_CUSTOMER_ID_REQUIRED');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    if (parsed.customerId) {
      const cust = await tx.customer.findFirst({
        where: { id: parsed.customerId, tenantId: actor.tenantId, branchId: actor.branchId },
        select: { id: true },
      });
      if (!cust) throw new Error('NIDHI_CUSTOMER_NOT_FOUND');
    }

    const accountDigest = createHash('sha256')
      .update(`${parsed.ifscCode}:${parsed.accountNumber}`)
      .digest('hex');

    const existing = await tx.appSetting.findMany({
      where: { tenantId: actor.tenantId, group: BANK_ACCOUNTS_GROUP },
    });
    if (existing.some((r) => (JSON.parse(r.value) as RegisteredBankAccount).accountDigest === accountDigest)) {
      throw new Error('NIDHI_BANK_ACCOUNT_DUPLICATE');
    }

    const id = `bnk_${accountDigest.slice(0, 16)}`;
    const record: RegisteredBankAccount = {
      id,
      branchId: actor.branchId,
      ownerType: parsed.ownerType,
      customerId: parsed.customerId,
      bankName: parsed.bankName,
      branchName: parsed.branchName,
      ifscCode: parsed.ifscCode,
      maskedAccountNumber: maskBankAccountNumber(parsed.accountNumber),
      accountDigest,
      accountHolderName: parsed.accountHolderName,
      ownershipEvidenceHash: parsed.ownershipEvidenceHash,
      ledgerAccountId: parsed.ledgerAccountId,
      effectiveFrom: parsed.effectiveFrom,
      status: 'PENDING_APPROVAL',
      requestedById: actor.userId,
      createdAt: new Date().toISOString(),
    };

    await tx.appSetting.create({
      data: {
        tenantId: actor.tenantId,
        key: `nidhi_bank_acct:${id}`,
        value: JSON.stringify(record),
        group: BANK_ACCOUNTS_GROUP,
      },
    });
    await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_bank_account',
        entityId: id,
        amount: 0,
        approverRole: 'checker',
        requestedById: actor.userId,
        status: 'pending',
        reviewNote: `${parsed.bankName} ${record.maskedAccountNumber} (${parsed.ifscCode})`,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_BANK_ACCOUNT_PROPOSED',
        entityType: 'bank_account',
        entityId: id,
        newValue: JSON.stringify({
          ownerType: parsed.ownerType,
          maskedAccountNumber: record.maskedAccountNumber,
          ifscCode: parsed.ifscCode,
        }),
      },
    });
    return record;
  });
}

export async function approveBankAccountRegistration(
  actor: Actor,
  accountId: string,
): Promise<RegisteredBankAccount> {
  const cleanId = nidhiReference.parse(accountId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const row = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key: `nidhi_bank_acct:${cleanId}` } },
    });
    if (!row) throw new Error('NIDHI_BANK_ACCOUNT_NOT_FOUND');
    const record = JSON.parse(row.value) as RegisteredBankAccount;
    if (record.branchId && record.branchId !== actor.branchId) {
      throw new Error('NIDHI_SCOPE_DENIED');
    }
    if (record.status !== 'PENDING_APPROVAL') {
      throw new Error('NIDHI_BANK_ACCOUNT_STATE_INVALID');
    }
    if (record.requestedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }

    const now = new Date();
    if (record.ownerType === 'HOUSE_BANK') {
      const ledgerAcct = record.ledgerAccountId
        ? await tx.account.findFirst({ where: { id: record.ledgerAccountId, tenantId: actor.tenantId, isActive: true, deletedAt: null } })
        : await tx.account.findFirst({ where: { tenantId: actor.tenantId, classType: 'asset', subType: 'bank', isActive: true, deletedAt: null } });
      if (record.ledgerAccountId && (!ledgerAcct || ledgerAcct.classType !== 'asset')) {
        throw new Error('NIDHI_COA_MAPPING_CLASS_INVALID');
      }
      if (ledgerAcct) {
        const openingAsOf = record.effectiveFrom ? new Date(`${record.effectiveFrom}T00:00:00.000Z`) : new Date(now.toISOString().slice(0, 10) + 'T00:00:00.000Z');
        const existingCanonical = await tx.bankAccount.findUnique({
          where: { tenantId_appType_accountNo: { tenantId: actor.tenantId, appType: actor.appType, accountNo: record.maskedAccountNumber + ':' + cleanId.slice(-6) } },
          select: { id: true },
        });
        if (!existingCanonical) {
          await tx.bankAccount.create({
            data: {
              tenantId: actor.tenantId,
              appType: actor.appType,
              branchId: actor.branchId,
              name: `${record.bankName} ${record.maskedAccountNumber}`.slice(0, 120),
              bankName: record.bankName,
              accountNo: `${record.maskedAccountNumber}:${cleanId.slice(-6)}`,
              ifsc: record.ifscCode,
              ledgerAccountId: ledgerAcct.id,
              openingAsOf,
              isActive: true,
            },
          });
        }
      }
    }
    const updated: RegisteredBankAccount = {
      ...record,
      status: 'APPROVED',
      approvedById: actor.userId,
      approvedAt: now.toISOString(),
    };
    await tx.appSetting.update({
      where: { id: row.id },
      data: { value: JSON.stringify(updated) },
    });
    await tx.accountingApproval.updateMany({
      where: {
        tenantId: actor.tenantId,
        entityType: 'nidhi_bank_account',
        entityId: cleanId,
        status: 'pending',
      },
      data: {
        status: 'approved',
        approvedById: actor.userId,
        reviewedAt: now,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_BANK_ACCOUNT_APPROVED',
        entityType: 'bank_account',
        entityId: cleanId,
        newValue: JSON.stringify({ approvedById: actor.userId }),
      },
    });
    return updated;
  });
}

export async function manualMatchBankStatementLine(
  actor: Actor,
  input: z.input<typeof manualBankMatchSchema> & { journalLineId?: string },
) {
  const { journalLineId: rawJournalLineId, ...baseInput } = input;
  const parsed = manualBankMatchSchema.parse(baseInput);
  const journalLineId = nidhiReference.safeParse(rawJournalLineId);
  if (!journalLineId.success) {
    throw new Error('NIDHI_BANK_MATCH_JOURNAL_LINE_REQUIRED');
  }
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const line = await tx.bankStatementLine.findFirst({
      where: {
        id: parsed.lineId,
        statement: { bankAccount: { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId } },
      },
    });
    if (!line) throw new Error('NIDHI_BANK_LINE_NOT_FOUND');
    if (line.status === 'matched' || Boolean(line.matchedJournalLineId)) {
      throw new Error('NIDHI_BANK_LINE_ALREADY_MATCHED');
    }

    const journalLine = await tx.journalLine.findFirst({
      where: {
        id: journalLineId.data,
        entry: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          status: 'posted',
        },
        bankStatementLine: { is: null },
      },
      select: { id: true, debit: true, credit: true },
    });
    if (!journalLine) throw new Error('NIDHI_BANK_MATCH_JOURNAL_LINE_INVALID');
    const matchesCredit = line.credit.gt(0) && line.debit.isZero() && journalLine.debit.eq(line.credit) && journalLine.credit.isZero();
    const matchesDebit = line.debit.gt(0) && line.credit.isZero() && journalLine.credit.eq(line.debit) && journalLine.debit.isZero();
    if (!matchesCredit && !matchesDebit) {
      throw new Error('NIDHI_BANK_MATCH_JOURNAL_AMOUNT_MISMATCH');
    }

    const updated = await tx.bankStatementLine.update({
      where: { id: line.id },
      data: {
        status: 'matched',
        matchedJournalLineId: journalLine.id,
        matchedAt: new Date(),
        matchedById: actor.userId,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_BANK_LINE_MANUALLY_MATCHED',
        entityType: 'bank_statement_line',
        entityId: line.id,
        newValue: JSON.stringify({ ...parsed, journalLineId: journalLine.id }),
      },
    });
    return updated;
  });
}

export async function proposeBankReconciliationClose(
  actor: Actor,
  input: z.input<typeof bankReconCloseSchema>,
): Promise<BankReconCloseRecord> {
  const parsed = bankReconCloseSchema.parse(input);
  const math = computeBankReconciliationBalance(parsed);
  if (!math.balanced) {
    throw new Error('NIDHI_BANK_RECON_VARIANCE_UNBALANCED');
  }

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const id = `recon_${parsed.bankAccountId}_${parsed.periodEndDate}`;
    const existing = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key: `nidhi_recon:${id}` } },
    });
    if (existing) throw new Error('NIDHI_BANK_RECON_ALREADY_EXISTS');

    const record: BankReconCloseRecord = {
      id,
      branchId: actor.branchId,
      bankAccountId: parsed.bankAccountId,
      periodEndDate: parsed.periodEndDate,
      ...math,
      unmatchedLineIds: parsed.unmatchedLineIds,
      evidenceHash: parsed.evidenceHash,
      status: 'PENDING_APPROVAL',
      requestedById: actor.userId,
    };

    await tx.appSetting.create({
      data: {
        tenantId: actor.tenantId,
        key: `nidhi_recon:${id}`,
        value: JSON.stringify(record),
        group: BANK_RECON_GROUP,
      },
    });
    await tx.accountingApproval.create({
      data: {
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
        entityType: 'nidhi_bank_recon_close',
        entityId: id,
        amount: 0,
        approverRole: 'checker',
        requestedById: actor.userId,
        status: 'pending',
        reviewNote: `Recon ${parsed.periodEndDate} ending ${math.computedEndingBalance}`,
      },
    });
    return record;
  });
}

export async function approveBankReconciliationClose(
  actor: Actor,
  reconId: string,
): Promise<BankReconCloseRecord> {
  const cleanId = z.string().trim().min(3).max(160).parse(reconId);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const row = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key: `nidhi_recon:${cleanId}` } },
    });
    if (!row) throw new Error('NIDHI_BANK_RECON_NOT_FOUND');
    const record = JSON.parse(row.value) as BankReconCloseRecord;
    if (record.branchId && record.branchId !== actor.branchId) {
      throw new Error('NIDHI_SCOPE_DENIED');
    }
    if (record.status !== 'PENDING_APPROVAL') {
      throw new Error('NIDHI_BANK_RECON_STATE_INVALID');
    }
    if (record.requestedById === actor.userId) {
      throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
    }

    const now = new Date();
    const closed: BankReconCloseRecord = {
      ...record,
      status: 'CLOSED',
      approvedById: actor.userId,
      approvedAt: now.toISOString(),
    };
    await tx.appSetting.update({
      where: { id: row.id },
      data: { value: JSON.stringify(closed) },
    });
    await tx.accountingApproval.updateMany({
      where: {
        tenantId: actor.tenantId,
        entityType: 'nidhi_bank_recon_close',
        entityId: cleanId,
        status: 'pending',
      },
      data: {
        status: 'approved',
        approvedById: actor.userId,
        reviewedAt: now,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'NIDHI_BANK_RECON_CLOSED',
        entityType: 'bank_reconciliation',
        entityId: cleanId,
        newValue: JSON.stringify(closed),
      },
    });
    return closed;
  });
}

export async function hasApprovedBankReconciliation(
  actor: Actor,
  businessDate: string,
  data: { bankAccounts: RegisteredBankAccount[]; reconciliations: BankReconCloseRecord[] },
) {
  const closes = data.reconciliations.filter((close) =>
    close.branchId === actor.branchId && close.periodEndDate === businessDate &&
    close.status === 'CLOSED' && close.balanced === true && close.variance === '0.00' &&
    close.unmatchedLineIds?.length === 0 && close.approvedAt &&
    close.approvedById && close.approvedById !== close.requestedById
  );
  if (!closes.length) return false;

  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const day = new Date(businessDate);
  const [unresolvedBankLines, approvals, canonicalBanks] = await Promise.all([
    prisma.bankStatementLine.count({
      where: {
        postingDate: { lte: day },
        status: { not: 'matched' },
        statement: { bankAccount: { ...scope, isActive: true } },
      },
    }),
    prisma.accountingApproval.findMany({
      where: {
        ...scope,
        entityType: 'nidhi_bank_recon_close',
        entityId: { in: closes.map((close) => close.id) },
        status: 'approved',
      },
      select: { entityId: true, requestedById: true, approvedById: true, reviewedAt: true },
    }),
    prisma.bankAccount.findMany({
      where: {
        ...scope,
        id: { in: closes.map((close) => close.bankAccountId) },
        openingAsOf: { lte: day },
        isActive: true,
      },
      select: { id: true },
    }),
  ]);
  if (unresolvedBankLines > 0) return false;

  const eligibleBankIds = new Set(canonicalBanks.map(({ id }) => id));
  for (const bank of data.bankAccounts) {
    if (bank.branchId === actor.branchId && bank.ownerType === 'HOUSE_BANK' &&
        bank.status === 'APPROVED' && (!bank.effectiveFrom || bank.effectiveFrom <= businessDate)) {
      eligibleBankIds.add(bank.id);
    }
  }
  return closes.some((close) =>
    eligibleBankIds.has(close.bankAccountId) && approvals.some((approval) =>
      approval.entityId === close.id && approval.requestedById === close.requestedById &&
      approval.approvedById === close.approvedById && approval.reviewedAt?.toISOString() === close.approvedAt
    )
  );
}

export async function listBankGovernanceData(tenantId: string, branchId?: string) {
  const [accountRows, reconRows] = await Promise.all([
    prisma.appSetting.findMany({
      where: { tenantId, group: BANK_ACCOUNTS_GROUP },
      orderBy: { updatedAt: 'desc' },
    }),
    prisma.appSetting.findMany({
      where: { tenantId, group: BANK_RECON_GROUP },
      orderBy: { updatedAt: 'desc' },
    }),
  ]);
  const allAccounts = accountRows.map((r) => JSON.parse(r.value) as RegisteredBankAccount);
  const allRecons = reconRows.map((r) => JSON.parse(r.value) as BankReconCloseRecord);
  return {
    bankAccounts: branchId ? allAccounts.filter((r) => !r.branchId || r.branchId === branchId) : allAccounts,
    reconciliations: branchId ? allRecons.filter((r) => !r.branchId || r.branchId === branchId) : allRecons,
  };
}
