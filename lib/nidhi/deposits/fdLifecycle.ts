import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import prisma from '@/lib/db';
import { nidhiEvidenceHash, nidhiReference } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import {
  lockNidhiMemberAndDeposits,
  releaseNidhiDepositReservationInTx,
  reserveNidhiDepositInTx,
} from './accountLocks';
import { contractedDepositQuote, scopedDepositAccount } from './accounts';
import {
  buildFdCertificatePayload,
  fdLienOperationSchema,
  rejectSettlementSchema,
} from './productLifecycleRules';
import { DepositDecimal } from './terms';

type Actor = NidhiPolicyActor;
const FD_CERT_GROUP = 'nidhi_fd_certificates';

export type StoredFdCertificate = ReturnType<typeof buildFdCertificatePayload> & {
  kind?: 'FD_CERTIFICATE' | 'RD_PASSBOOK';
  renderedBytesChecksum?: string;
  status?: 'ACTIVE' | 'SUPERSEDED' | 'CANCELLED';
  issuedAt?: string;
  payoutFrequency?: string;
  nomineeRevision?: string;
  sandboxWatermark?: string;
};

const fdCertActionSchema = z.object({
  accountId: nidhiReference,
  mode: z.enum(['ISSUE', 'REPRINT', 'AMEND', 'CANCEL']).default('ISSUE'),
  amendmentReason: z.string().trim().min(3).max(255).optional(),
  strictDuplicateCheck: z.boolean().optional(),
}).strict();

export function issueOrReprintFdCertificate(
  actor: Actor,
  input: z.input<typeof fdCertActionSchema>,
): Promise<StoredFdCertificate> {
  const parsed = fdCertActionSchema.parse(input);
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, (parsed.mode === 'AMEND' || parsed.mode === 'CANCEL') ? 'check' : 'make');
    const account = await scopedDepositAccount(tx, actor, parsed.accountId);
    if (!['FD', 'RD'].includes(account.kind) || !['active', 'matured', 'closing', 'closed'].includes(account.status)) {
      throw new Error('NIDHI_FD_CERTIFICATE_ACCOUNT_STATE');
    }
    const member = await tx.nidhiMemberProfile.findFirstOrThrow({
      where: {
        id: account.memberProfileId,
        tenantId: actor.tenantId,
        appType: actor.appType,
        branchId: actor.branchId,
      },
      include: { customer: { select: { name: true } } },
    });

    const certKind = account.kind === 'RD' ? 'RD_PASSBOOK' : 'FD_CERTIFICATE';
    const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
    const activeDbCert = await tx.nidhiDepositCertificate.findFirst({
      where: { ...scope, accountId: account.id, status: 'ACTIVE' },
      orderBy: { versionNo: 'desc' },
    });

    const settingKey = `nidhi_fd_cert:${account.id}`;
    const existingRow = await tx.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key: settingKey } },
    });
    const existing = activeDbCert
      ? (activeDbCert.snapshotJson as StoredFdCertificate)
      : existingRow
        ? (JSON.parse(existingRow.value) as StoredFdCertificate)
        : null;

    if (parsed.mode === 'ISSUE' && existing) {
      if (parsed.strictDuplicateCheck) {
        throw new Error('NIDHI_DEPOSIT_CERTIFICATE_ALREADY_ISSUED');
      }
      return existing;
    }
    if ((parsed.mode === 'REPRINT' || parsed.mode === 'AMEND' || parsed.mode === 'CANCEL') && !existing) {
      throw new Error('NIDHI_FD_CERTIFICATE_NOT_ISSUED');
    }
    if ((parsed.mode === 'AMEND' || parsed.mode === 'CANCEL') && !parsed.amendmentReason) {
      throw new Error('NIDHI_FD_CERTIFICATE_AMEND_REASON_REQUIRED');
    }
    if (parsed.mode === 'CANCEL') {
      if (activeDbCert) {
        await tx.nidhiDepositCertificate.update({
          where: { id: activeDbCert.id },
          data: {
            status: 'CANCELLED',
            amendmentReason: parsed.amendmentReason ?? null,
            supersededAt: new Date(),
          },
        });
      }
      const cancelledSnapshot: StoredFdCertificate = {
        ...existing!,
        status: 'CANCELLED',
        sandboxWatermark: 'CANCELLED · DEMO / NOT FOR FINANCIAL USE',
      };
      await tx.appSetting.upsert({
        where: { tenantId_key: { tenantId: actor.tenantId, key: settingKey } },
        create: { tenantId: actor.tenantId, key: settingKey, value: JSON.stringify(cancelledSnapshot), group: FD_CERT_GROUP },
        update: { value: JSON.stringify(cancelledSnapshot) },
      });
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: 'nidhi_fd_certificate_cancelled',
          entityType: 'nidhi_fd_certificate',
          entityId: account.id,
          newValue: JSON.stringify({ serialNumber: existing?.serialNumber, reason: parsed.amendmentReason }),
        },
      });
      return cancelledSnapshot;
    }

    const { terms } = contractedDepositQuote(account);
    const nextSeq = existing
      ? parsed.mode === 'AMEND'
        ? Number(existing.serialNumber.split('-').pop() ?? '1') + 1
        : Number(existing.serialNumber.split('-').pop() ?? '1')
      : 1;
    const prefix = account.kind === 'RD' ? 'RD' : 'FD';
    const serialNumber = existing && parsed.mode === 'REPRINT'
      ? existing.serialNumber
      : `${prefix}-${account.accountNumber.replace(/[^a-zA-Z0-9]/g, '').slice(-8).toUpperCase()}-${String(nextSeq).padStart(2, '0')}`;

    const baseCert = buildFdCertificatePayload({
      accountId: account.id,
      accountNumber: account.accountNumber,
      memberNumber: member.memberNumber,
      memberName: member.customer.name,
      productCode: account.productVersion.product.code,
      versionCode: account.productVersion.versionCode,
      principal: account.contractedAmount.toFixed(2),
      annualRate: account.annualRate.toFixed(2),
      openedOn: account.openedOn.toISOString().slice(0, 10),
      maturityDate: account.maturityDate.toISOString().slice(0, 10),
      calculation: terms.calculation,
      serialNumber,
      reprintCount: parsed.mode === 'REPRINT' && existing ? existing.reprintCount + 1 : existing?.reprintCount ?? 0,
      amendedFromSerial: parsed.mode === 'AMEND' && existing ? existing.serialNumber : existing?.amendedFromSerial ?? null,
    });

    const renderedDocumentText = [
      `SANDBOX DEMO - NOT FOR FINANCIAL USE`,
      `${certKind}|${serialNumber}|v${nextSeq}`,
      `ACCOUNT:${account.accountNumber}|MEMBER:${member.memberNumber}|${member.customer.name}`,
      `SCHEME:${account.productVersion.product.code}:${account.productVersion.versionCode}`,
      `AMOUNT:${account.contractedAmount.toFixed(2)}|RATE:${account.annualRate.toFixed(2)}%|PAYOUT:${terms.payoutFrequency}`,
      `OPENED:${baseCert.openedOn}|MATURITY:${baseCert.maturityDate}|METHOD:${terms.calculation}`,
      `NOMINEE_REV:${account.nomineeRevision}|DISCLOSURES:${baseCert.disclosures}`,
    ].join('\n');
    const renderedBytesChecksum = createHash('sha256').update(Buffer.from(renderedDocumentText, 'utf8')).digest('hex');

    const cert: StoredFdCertificate = {
      ...baseCert,
      kind: certKind,
      renderedBytesChecksum,
      status: 'ACTIVE',
      issuedAt: new Date().toISOString(),
      payoutFrequency: terms.payoutFrequency,
      nomineeRevision: account.nomineeRevision,
      sandboxWatermark: 'DEMO / NOT FOR FINANCIAL USE',
    };

    if (parsed.mode === 'REPRINT' && activeDbCert) {
      await tx.nidhiDepositCertificate.update({
        where: { id: activeDbCert.id },
        data: {
          reprintCount: cert.reprintCount,
          snapshotJson: cert as Prisma.InputJsonValue,
          renderedBytesChecksum,
        },
      });
    } else {
      if (parsed.mode === 'AMEND' && activeDbCert) {
        await tx.nidhiDepositCertificate.update({
          where: { id: activeDbCert.id },
          data: { status: 'SUPERSEDED', supersededAt: new Date() },
        });
      }
      await tx.nidhiDepositCertificate.create({
        data: {
          ...scope,
          accountId: account.id,
          kind: certKind,
          serialNumber: cert.serialNumber,
          versionNo: nextSeq,
          status: 'ACTIVE',
          snapshotJson: cert as Prisma.InputJsonValue,
          renderedBytesChecksum,
          reprintCount: cert.reprintCount,
          amendmentReason: parsed.amendmentReason ?? null,
          supersedesId: parsed.mode === 'AMEND' ? activeDbCert?.id ?? null : null,
          issuedById: actor.userId,
          authorizedById: parsed.mode === 'AMEND' ? actor.userId : account.checkerId,
        },
      });
    }

    await tx.appSetting.upsert({
      where: { tenantId_key: { tenantId: actor.tenantId, key: settingKey } },
      create: {
        tenantId: actor.tenantId,
        key: settingKey,
        value: JSON.stringify(cert),
        group: FD_CERT_GROUP,
      },
      update: { value: JSON.stringify(cert) },
    });

    const auditAction =
      parsed.mode === 'REPRINT'
        ? 'nidhi_fd_certificate_reprinted'
        : parsed.mode === 'AMEND'
          ? 'nidhi_fd_certificate_amended'
          : 'nidhi_fd_certificate_issued';

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: auditAction,
        entityType: 'nidhi_fd_certificate',
        entityId: account.id,
        newValue: JSON.stringify({
          serialNumber: cert.serialNumber,
          reprintCount: cert.reprintCount,
          amendedFromSerial: cert.amendedFromSerial,
          reason: parsed.amendmentReason ?? null,
          artifactHash: cert.artifactHash,
          renderedBytesChecksum,
        }),
      },
    });
    return cert;
  });
}

export function placeFdLien(
  actor: Actor,
  input: z.input<typeof fdLienOperationSchema>,
) {
  const parsed = fdLienOperationSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const account = await scopedDepositAccount(tx, actor, parsed.accountId);
    if (account.status !== 'active') throw new Error('NIDHI_FD_LIEN_ACCOUNT_STATE');
    await lockNidhiMemberAndDeposits(tx, scope, account.memberProfileId, [account.id]);
    if (new DepositDecimal(parsed.amount).gt(account.contractedAmount)) {
      throw new Error('NIDHI_FD_LIEN_AMOUNT_EXCEEDS_PRINCIPAL');
    }
    const reservation = await reserveNidhiDepositInTx(tx, actor, {
      accountId: account.id,
      reservationType: 'PLEDGE_LIEN',
      referenceId: parsed.referenceId,
      amount: parsed.amount,
      status: 'ACTIVE',
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_fd_lien_placed',
        entityType: 'nidhi_deposit_reservation',
        entityId: reservation.id,
        newValue: JSON.stringify(parsed),
      },
    });
    return reservation;
  });
}

const releaseLienSchema = z.object({
  accountId: nidhiReference,
  referenceId: nidhiReference,
  reason: z.string().trim().min(3).max(255),
  substitutionRef: nidhiReference.optional(),
}).strict();

export function releaseFdLien(
  actor: Actor,
  input: z.input<typeof releaseLienSchema>,
) {
  const parsed = releaseLienSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const account = await scopedDepositAccount(tx, actor, parsed.accountId);
    await lockNidhiMemberAndDeposits(tx, scope, account.memberProfileId, [account.id]);

    const currentLien = await tx.nidhiDepositReservation.findUnique({
      where: {
        tenantId_appType_branchId_reservationType_referenceId: {
          ...scope,
          reservationType: 'PLEDGE_LIEN',
          referenceId: parsed.referenceId,
        },
      },
    });
    const linkedSecured = await tx.nidhiSecuredLoan.findFirst({
      where: {
        ...scope,
        OR: [
          { loanId: parsed.referenceId },
          ...(currentLien ? [{ reservationId: currentLien.id }] : []),
        ],
      },
      select: { id: true, loanId: true },
    });
    const linkedLoan = await tx.loan.findFirst({
      where: { ...scope, id: linkedSecured?.loanId ?? parsed.referenceId },
      select: { id: true, status: true },
    });
    if (linkedLoan && linkedLoan.status !== 'closed') {
      if (!parsed.substitutionRef || !currentLien) {
        throw new Error('NIDHI_LIEN_RELEASE_LOAN_ACTIVE');
      }
      const replacementLien = await tx.nidhiDepositReservation.findUnique({
        where: {
          tenantId_appType_branchId_reservationType_referenceId: {
            ...scope,
            reservationType: 'PLEDGE_LIEN',
            referenceId: parsed.substitutionRef,
          },
        },
        include: { account: { select: { id: true, memberProfileId: true, status: true } } },
      });
      if (
        !replacementLien ||
        !['RESERVED', 'ACTIVE'].includes(replacementLien.status) ||
        replacementLien.accountId === account.id ||
        replacementLien.account.memberProfileId !== account.memberProfileId ||
        replacementLien.account.status !== 'active' ||
        new DepositDecimal(replacementLien.amount).lt(currentLien.amount)
      ) {
        throw new Error('NIDHI_LIEN_RELEASE_SUBSTITUTION_REQUIRED');
      }
    }

    const released = await releaseNidhiDepositReservationInTx(tx, actor, {
      accountId: account.id,
      reservationType: 'PLEDGE_LIEN',
      referenceId: parsed.referenceId,
      terminalStatus: 'RELEASED',
      releaseRef: parsed.substitutionRef ?? `rel-${parsed.referenceId}`.slice(0, 128),
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_fd_lien_released',
        entityType: 'nidhi_deposit_reservation',
        entityId: released.id,
        newValue: JSON.stringify(parsed),
      },
    });
    return released;
  });
}

const substituteLienSchema = z.object({
  fromAccountId: nidhiReference,
  toAccountId: nidhiReference,
  referenceId: nidhiReference,
  reason: z.string().trim().min(3).max(255),
  evidenceHash: nidhiEvidenceHash,
}).strict().refine((v) => v.fromAccountId !== v.toAccountId, {
  message: 'NIDHI_LIEN_SUBSTITUTION_SAME_ACCOUNT',
});

export function substituteFdLienCollateral(
  actor: Actor,
  input: z.input<typeof substituteLienSchema>,
) {
  const parsed = substituteLienSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const [fromAcc, toAcc] = await Promise.all([
      scopedDepositAccount(tx, actor, parsed.fromAccountId),
      scopedDepositAccount(tx, actor, parsed.toAccountId),
    ]);
    if (fromAcc.memberProfileId !== toAcc.memberProfileId) {
      throw new Error('NIDHI_LIEN_SUBSTITUTION_MEMBER_MISMATCH');
    }
    if (toAcc.status !== 'active' || toAcc.kind !== 'FD') {
      throw new Error('NIDHI_LIEN_SUBSTITUTION_TARGET_INVALID');
    }
    await lockNidhiMemberAndDeposits(tx, scope, fromAcc.memberProfileId, [fromAcc.id, toAcc.id]);

    const currentLien = await tx.nidhiDepositReservation.findUnique({
      where: {
        tenantId_appType_branchId_reservationType_referenceId: {
          ...scope,
          reservationType: 'PLEDGE_LIEN',
          referenceId: parsed.referenceId,
        },
      },
    });
    if (!currentLien || currentLien.accountId !== fromAcc.id || !['RESERVED', 'ACTIVE'].includes(currentLien.status)) {
      throw new Error('NIDHI_DEPOSIT_LIEN_NOT_RESERVED');
    }
    if (new DepositDecimal(toAcc.contractedAmount).lt(currentLien.amount)) {
      throw new Error('NIDHI_LIEN_SUBSTITUTION_INSUFFICIENT_PRINCIPAL');
    }
    const linkedSecured = await tx.nidhiSecuredLoan.findFirst({
      where: {
        ...scope,
        OR: [{ loanId: parsed.referenceId }, { reservationId: currentLien.id }],
      },
      select: { id: true, loanId: true, v2Contract: true },
    });
    if (linkedSecured && linkedSecured.v2Contract !== null) {
      throw new Error('NIDHI_V2_COLLATERAL_SUBSTITUTION_REQUIRES_AMENDMENT');
    }

    const released = await releaseNidhiDepositReservationInTx(tx, actor, {
      accountId: fromAcc.id,
      reservationType: 'PLEDGE_LIEN',
      referenceId: parsed.referenceId,
      terminalStatus: 'RELEASED',
      releaseRef: `sub-${parsed.referenceId}`.slice(0, 128),
    });
    const newRef = `${parsed.referenceId}-sub`.slice(0, 128);
    const replacement = await reserveNidhiDepositInTx(tx, actor, {
      accountId: toAcc.id,
      reservationType: 'PLEDGE_LIEN',
      referenceId: newRef,
      amount: currentLien.amount.toFixed(2),
      status: 'ACTIVE',
    });
    if (linkedSecured) {
      await tx.nidhiSecuredLoan.update({
        where: { id: linkedSecured.id },
        data: {
          depositAccountId: toAcc.id,
          collateralId: toAcc.id,
          reservationId: replacement.id,
        },
      });
    }

    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_fd_lien_substituted',
        entityType: 'nidhi_deposit_reservation',
        entityId: replacement.id,
        newValue: JSON.stringify({
          fromAccountId: fromAcc.id,
          toAccountId: toAcc.id,
          releasedLienId: released.id,
          newReferenceId: newRef,
          amount: currentLien.amount.toFixed(2),
          reason: parsed.reason,
          evidenceHash: parsed.evidenceHash,
        }),
      },
    });
    return { released, replacement };
  });
}

export function rejectNidhiSettlement(
  actor: Actor,
  input: z.input<typeof rejectSettlementSchema>,
) {
  const parsed = rejectSettlementSchema.parse(input);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'check');
    const settlement = await tx.nidhiDepositSettlement.findFirstOrThrow({
      where: { id: parsed.settlementId, ...scope },
    });
    if (!['QUOTED', 'REVIEW_REQUIRED'].includes(settlement.status)) {
      throw new Error('NIDHI_SETTLEMENT_REJECT_STATE');
    }
    const updated = await tx.nidhiDepositSettlement.update({
      where: { id: settlement.id },
      data: {
        status: 'REJECTED',
        checkerId: actor.userId,
        reviewReason: parsed.reason,
      },
    });
    await tx.auditLog.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'nidhi_deposit_settlement_rejected',
        entityType: 'nidhi_deposit_settlement',
        entityId: settlement.id,
        newValue: JSON.stringify({ reason: parsed.reason }),
      },
    });
    return updated;
  });
}

export async function listStoredFdCertificates(tenantId: string): Promise<StoredFdCertificate[]> {
  const rows = await prisma.appSetting.findMany({
    where: { tenantId, group: FD_CERT_GROUP },
    orderBy: { key: 'asc' },
  });
  const out: StoredFdCertificate[] = [];
  for (const row of rows) {
    try {
      out.push(JSON.parse(row.value) as StoredFdCertificate);
    } catch {}
  }
  return out;
}

export { Prisma };
