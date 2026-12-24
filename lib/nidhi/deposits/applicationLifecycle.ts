import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  assertCurrentNidhiLedgerMaker,
  lockSandboxLedger,
  postNidhiSandboxEventInTx,
  runNidhiLedgerTransaction,
  sandboxLedgerBusinessDay,
} from '@/lib/accounting/nidhiLedger';
import prisma from '@/lib/db';
import { NIDHI_APP_TYPE } from '../edition';
import { buildSandboxLedgerMatrixSummary } from '../activation';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from '../approvalIntent';
import { confirmNidhiSyntheticStatement, previewNidhiSyntheticStatement, stageNidhiSyntheticStatement } from '../banking/syntheticStatements';
import { requireNidhiBranchAuthority } from '../branchAuthority';
import { requireNidhiDepositShareEligibility } from '../membership/members';
import { recordSandboxPolicyDecision, type NidhiPolicyActor } from '../policyStore';
import {
  applyNidhiDepositAccount,
  approveNidhiDepositAccount,
  contractedDepositQuote,
  depositAccountAdmissionIntent,
  fixedDepositFundingDraft,
  fixedDepositFundingReference,
  fundNidhiFixedDeposit,
  scopedDepositAccount,
} from './accounts';
import { effectiveAccrualsByCutoff } from './accrual';
import { cumulativeDepositInterest, actualDepositInterest, compoundQuarterlyDepositInterest, depositCalendarDay } from './calculation';
import { evaluateRdInstallmentStatus } from './productLifecycleRules';
import { quoteNidhiDepositInTx } from './products';
import { getNidhiDepositPositionInTx } from './settlement';
import { DepositDecimal, depositMonths } from './terms';
import { buildDepositTimelineAndMetrics } from '../timeline';

type Actor = NidhiPolicyActor;

export const depositApplicationDraftSchema = z.object({
  draftId: nidhiReference.optional(),
  requestKey: nidhiReference,
  memberId: nidhiReference,
  productCode: nidhiReference,
  openedOn: z.iso.date(),
  amount: nidhiMoney,
  tenureMonths: depositMonths,
  quoteHash: nidhiEvidenceHash,
  payoutOption: z.enum(['MATURITY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUALLY']).optional(),
  paymentModePreference: z.enum(['SANDBOX_BANK', 'BRANCH_CASH']).default('SANDBOX_BANK'),
  maturityInstruction: z.enum(['PAYOUT_TO_BANK', 'RENEW_PRINCIPAL', 'RENEW_PRINCIPAL_AND_INTEREST']).default('PAYOUT_TO_BANK'),
  payoutDestination: z.object({
    accountHolder: z.string().trim().min(2).max(120).optional(),
    bankName: z.string().trim().min(2).max(120).optional(),
    maskedAccountNo: z.string().trim().min(4).max(32).optional(),
    ifsc: z.string().trim().min(4).max(20).optional(),
  }).optional(),
  disclosuresAccepted: z.boolean().default(false),
  disclosureAcceptanceId: nidhiReference.optional(),
  disclosureDigest: nidhiEvidenceHash.optional(),
  nomineeScope: z.enum(['MEMBER', 'ACCOUNT']).default('MEMBER'),
  evidenceHash: nidhiEvidenceHash.optional(),
}).strict();

export function saveDepositApplicationDraft(
  actor: Actor,
  rawInput: z.input<typeof depositApplicationDraftSchema>,
) {
  const parsed = depositApplicationDraftSchema.parse(rawInput);
  const { tenantId, appType, branchId, userId: makerId } = actor;
  const openedOn = depositCalendarDay(parsed.openedOn);

  return runNidhiLedgerTransaction(async (tx) => {
    await lockSandboxLedger(tx, actor, 'make');
    const quoted = await quoteNidhiDepositInTx(tx, actor, parsed.productCode, {
      openedOn: parsed.openedOn,
      tenureMonths: parsed.tenureMonths,
      amount: parsed.amount,
    });
    if (quoted.quoteHash !== parsed.quoteHash) {
      throw new Error('NIDHI_DEPOSIT_REQUOTE');
    }
    if (parsed.payoutOption && parsed.payoutOption !== quoted.terms.payoutFrequency) {
      throw new Error('NIDHI_DEPOSIT_TERMS_UNSUPPORTED');
    }
    const { shares, termsId } = await requireNidhiDepositShareEligibility(tx, actor, parsed.memberId, quoted.kind);
    const nominee = await tx.nidhiMemberNominee.findFirst({
      where: {
        tenantId,
        appType,
        branchId,
        memberProfileId: parsed.memberId,
        verifiedAt: { not: null },
        status: { notIn: ['SUPERSEDED', 'RETURNED', 'REJECTED'] },
        effectiveFrom: { lte: openedOn },
      },
      orderBy: [{ effectiveFrom: 'desc' }, { nomineeNumber: 'asc' }],
      select: { revision: true },
    });
    if (!nominee) throw new Error('NIDHI_DEPOSIT_VERIFIED_NOMINEE_REQUIRED');

    const evidenceHash = parsed.evidenceHash ?? createHash('sha256').update(JSON.stringify({
      requestKey: parsed.requestKey,
      memberId: parsed.memberId,
      productCode: parsed.productCode,
      openedOn: parsed.openedOn,
      amount: parsed.amount,
      tenureMonths: parsed.tenureMonths,
      quoteHash: parsed.quoteHash,
      maturityInstruction: parsed.maturityInstruction,
    })).digest('hex');

    const existing = parsed.draftId
      ? await tx.nidhiDepositAccount.findFirst({
          where: { id: parsed.draftId, tenantId, appType, branchId },
        })
      : await tx.nidhiDepositAccount.findUnique({
          where: { tenantId_appType_branchId_requestKey: { tenantId, appType, branchId, requestKey: parsed.requestKey } },
        });

    const metadata = {
      expiresAt: quoted.expiresAt,
      payoutFrequency: quoted.terms.payoutFrequency,
      calculation: quoted.terms.calculation,
      plannedPrincipal: quoted.quote.plannedPrincipal,
      grossInterest: quoted.quote.grossInterest,
      nomineeScope: parsed.nomineeScope,
      ...(parsed.disclosureAcceptanceId ? { disclosureAcceptanceId: parsed.disclosureAcceptanceId } : {}),
      ...(parsed.disclosureDigest ? { disclosureDigest: parsed.disclosureDigest } : {}),
    };

    // Mark any prior acceptance for a different quoteHash as STALE so revised terms require fresh consent.
    await tx.nidhiMemberDocumentAcceptance.updateMany({
      where: {
        tenantId,
        appType,
        branchId,
        applicationKey: parsed.requestKey,
        status: 'VALID',
        quoteHash: { not: quoted.quoteHash },
      },
      data: { status: 'STALE' },
    });

    if (parsed.disclosuresAccepted && quoted.terms.disclosureVersionRef) {
      const activeTemplate = await tx.nidhiDisclosureTemplateRevision.findFirst({
        where: {
          tenantId,
          appType,
          templateCode: quoted.terms.disclosureVersionRef,
          approvedAt: { not: null },
          effectiveFrom: { lte: openedOn },
          effectiveTo: { gt: openedOn },
        },
        orderBy: { revisionNumber: 'desc' },
      });
      if (activeTemplate) {
        const validAcc = await tx.nidhiMemberDocumentAcceptance.findFirst({
          where: {
            tenantId,
            appType,
            branchId,
            applicationKey: parsed.requestKey,
            memberProfileId: parsed.memberId,
            quoteHash: quoted.quoteHash,
            status: 'VALID',
            ...(parsed.disclosureDigest ? { renderedDigest: parsed.disclosureDigest } : {}),
          },
        });
        if (!validAcc) {
          throw new Error('NIDHI_DEPOSIT_DISCLOSURE_ACCEPTANCE_REQUIRED');
        }
      }
    }

    if (existing) {
      if (existing.status !== 'draft') {
        throw new Error('NIDHI_DEPOSIT_REQUEST_CONFLICT');
      }
      return tx.nidhiDepositAccount.update({
        where: { id: existing.id },
        data: {
          memberProfileId: parsed.memberId,
          productVersionId: quoted.versionId,
          shareTermsId: termsId,
          eligibleShareCount: shares,
          nomineeRevision: nominee.revision,
          kind: quoted.kind,
          openedOn,
          maturityDate: depositCalendarDay(quoted.quote.maturityDate),
          tenureMonths: parsed.tenureMonths,
          contractedAmount: parsed.amount,
          annualRate: quoted.quote.annualRate,
          quoteHash: quoted.quoteHash,
          evidenceHash,
          payoutOption: parsed.payoutOption ?? quoted.terms.payoutFrequency,
          paymentModePreference: parsed.paymentModePreference,
          maturityInstruction: parsed.maturityInstruction,
          payoutDestination: (parsed.payoutDestination ?? {}) as Prisma.InputJsonValue,
          disclosuresAcceptedAt: parsed.disclosuresAccepted ? new Date() : null,
          applicationMetadata: metadata as Prisma.InputJsonValue,
        },
      });
    }

    const accountNumber = `${quoted.kind}-${parsed.openedOn.replace(/-/g, '').slice(0, 6)}-${randomUUID().slice(0, 8).toUpperCase()}`;
    const created = await tx.nidhiDepositAccount.create({
      data: {
        tenantId,
        appType,
        branchId,
        memberProfileId: parsed.memberId,
        productVersionId: quoted.versionId,
        shareTermsId: termsId,
        eligibleShareCount: shares,
        nomineeRevision: nominee.revision,
        accountNumber,
        requestKey: parsed.requestKey,
        kind: quoted.kind,
        status: 'draft',
        openedOn,
        maturityDate: depositCalendarDay(quoted.quote.maturityDate),
        tenureMonths: parsed.tenureMonths,
        contractedAmount: parsed.amount,
        annualRate: quoted.quote.annualRate,
        quoteHash: quoted.quoteHash,
        evidenceHash,
        payoutOption: parsed.payoutOption ?? quoted.terms.payoutFrequency,
        paymentModePreference: parsed.paymentModePreference,
        maturityInstruction: parsed.maturityInstruction,
        payoutDestination: (parsed.payoutDestination ?? {}) as Prisma.InputJsonValue,
        disclosuresAcceptedAt: parsed.disclosuresAccepted ? new Date() : null,
        applicationMetadata: metadata as Prisma.InputJsonValue,
        makerId,
      },
    });
    return created;
  });
}

export async function submitDepositApplicationWithWorkflow(
  actor: Actor,
  rawInput: z.input<typeof depositApplicationDraftSchema>,
) {
  const parsed = depositApplicationDraftSchema.parse(rawInput);
  if (!parsed.disclosuresAccepted) {
    throw new Error('NIDHI_DEPOSIT_DISCLOSURES_REQUIRED');
  }

  const draft = await saveDepositApplicationDraft(actor, parsed);
  const submitted = await applyNidhiDepositAccount(actor, {
    requestKey: draft.requestKey,
    memberId: parsed.memberId,
    productCode: parsed.productCode,
    openedOn: parsed.openedOn,
    amount: parsed.amount,
    tenureMonths: parsed.tenureMonths,
    quoteHash: parsed.quoteHash,
    evidenceHash: draft.evidenceHash,
  });

  const finalAccountNumber = submitted.accountNumber;

  const member = await prisma.nidhiMemberProfile.findFirst({
    where: { id: submitted.memberProfileId, tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId },
    include: { customer: { select: { name: true } } },
  });

  const payloadJson = {
    kind: 'openDeposit',
    accountId: submitted.id,
    accountNumber: finalAccountNumber,
    memberId: submitted.memberProfileId,
    depositKind: submitted.kind,
  };
  const payloadHash = createHash('sha256').update(JSON.stringify(payloadJson)).digest('hex');

  const workflow = await prisma.$transaction(async (tx) => {
    const existingWf = submitted.workflowRequestId
      ? await tx.nidhiWorkflowRequest.findFirst({ where: { id: submitted.workflowRequestId, tenantId: actor.tenantId } })
      : null;

    let wf;
    if (existingWf && ['DRAFT', 'RETURNED'].includes(existingWf.stage)) {
      const nextRev = existingWf.revision + 1;
      wf = await tx.nidhiWorkflowRequest.update({
        where: { id: existingWf.id },
        data: {
          stage: 'SUBMITTED',
          revision: nextRev,
          payloadHash,
          payloadJson: payloadJson as Prisma.InputJsonValue,
          businessRef: finalAccountNumber.slice(0, 128),
          subjectLabel: `${submitted.kind} ${finalAccountNumber}`,
          memberName: member?.customer.name ?? null,
          amount: submitted.contractedAmount,
          returnReason: null,
          remediationPath: `/nidhi/app/deposits?tab=accounts&accountId=${encodeURIComponent(submitted.id)}`,
          submittedAt: new Date(),
        },
      });
      await tx.nidhiWorkflowRevision.create({
        data: {
          requestId: wf.id,
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          revision: nextRev,
          eventType: 'SUBMITTED',
          actorId: actor.userId,
          actorRole: actor.role,
          payloadHash,
          snapshotJson: payloadJson as Prisma.InputJsonValue,
        },
      });
    } else {
      wf = await tx.nidhiWorkflowRequest.create({
        data: {
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          operationKind: 'openDeposit',
          subjectRef: submitted.id,
          businessRef: finalAccountNumber.slice(0, 128),
          subjectLabel: `${submitted.kind} ${finalAccountNumber}`,
          memberName: member?.customer.name ?? null,
          amount: submitted.contractedAmount,
          stage: 'SUBMITTED',
          executionStatus: 'NOT_STARTED',
          revision: submitted.revision,
          makerId: actor.userId,
          payloadHash,
          payloadJson: payloadJson as Prisma.InputJsonValue,
          checksJson: [] as Prisma.InputJsonValue,
          evidenceArtifactIds: [] as Prisma.InputJsonValue,
          correlationId: randomUUID(),
          remediationPath: `/nidhi/app/deposits?tab=accounts&accountId=${encodeURIComponent(submitted.id)}`,
          submittedAt: new Date(),
        },
      });
      await tx.nidhiWorkflowRevision.create({
        data: {
          requestId: wf.id,
          tenantId: actor.tenantId,
          appType: actor.appType,
          branchId: actor.branchId,
          revision: submitted.revision,
          eventType: 'SUBMITTED',
          actorId: actor.userId,
          actorRole: actor.role,
          payloadHash,
          snapshotJson: payloadJson as Prisma.InputJsonValue,
        },
      });
    }

    const updatedAccount = await tx.nidhiDepositAccount.update({
      where: { id: submitted.id },
      data: {
        workflowRequestId: wf.id,
        submittedAt: new Date(),
        returnReason: null,
      },
    });

    return { wf, updatedAccount };
  });

  return {
    account: workflow.updatedAccount,
    workflowRequestId: workflow.wf.id,
  };
}

export async function reviewDepositApplication(
  actor: Actor,
  input: { accountId: string; action: 'APPROVE' | 'RETURN' | 'REJECT'; reason?: string },
) {
  const id = nidhiReference.parse(input.accountId);
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };

  const account = await prisma.nidhiDepositAccount.findFirstOrThrow({
    where: { id, ...scope },
    include: { productVersion: { include: { product: true, limits: { select: { policyVersionId: true } } } } },
  });
  if (account.makerId === actor.userId) {
    throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  }
  if (account.status !== 'approval_pending') {
    throw new Error('NIDHI_DEPOSIT_APPROVAL_STATE');
  }

  if (input.action === 'RETURN' || input.action === 'REJECT') {
    const reason = input.reason?.trim() || 'Returned by Checker for correction';
    return prisma.$transaction(async (tx) => {
      const nextRev = account.revision + 1;
      const updated = await tx.nidhiDepositAccount.update({
        where: { id: account.id },
        data: {
          status: input.action === 'RETURN' ? 'draft' : 'rejected',
          revision: nextRev,
          returnReason: reason,
          checkerId: actor.userId,
        },
      });
      if (account.workflowRequestId) {
        const nextStage = input.action === 'RETURN' ? 'RETURNED' : 'REJECTED';
        await tx.nidhiWorkflowRequest.update({
          where: { id: account.workflowRequestId },
          data: {
            stage: nextStage,
            checkerId: actor.userId,
            returnReason: input.action === 'RETURN' ? reason : null,
            reviewNotes: reason,
            reviewedAt: new Date(),
          },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: input.action === 'RETURN' ? 'nidhi_deposit_application_returned' : 'nidhi_deposit_application_rejected',
          entityType: 'nidhi_deposit_account',
          entityId: account.id,
          newValue: JSON.stringify({ revision: nextRev, reason }),
        },
      });
      return updated;
    });
  }

  const makerUser = await prisma.user.findUnique({ where: { id: account.makerId }, select: { role: true } });
  const makerActorForAccount = { ...actor, userId: account.makerId, role: makerUser?.role ?? 'admin' };
  const intent = depositAccountAdmissionIntent(makerActorForAccount, account);
  const existingDecision = await prisma.nidhiPolicyDecision.findUnique({
    where: { tenantId_appType_branchId_decisionRef: { ...scope, decisionRef: intent } },
    select: { id: true, command: true, subjectRef: true, evaluation: true },
  });
  const existingEval = (existingDecision?.evaluation ?? {}) as { status?: string; facts?: { validUntil?: string } };
  const canReuseExisting =
    Boolean(existingDecision) &&
    existingDecision!.command === 'openDeposit' &&
    existingDecision!.subjectRef === account.id &&
    existingEval.status === 'ALLOW' &&
    (!existingEval.facts?.validUntil || new Date(existingEval.facts.validUntil) > new Date());
  const decision = canReuseExisting
    ? existingDecision!
    : await recordSandboxPolicyDecision(
        makerActorForAccount,
        {
          decisionRef: intent,
          command: 'openDeposit',
          subjectRef: account.id,
          facts: {
            tenantId: actor.tenantId,
            appType: actor.appType,
            branchId: actor.branchId,
            ref: `open-dep-${account.id}`,
            command: 'openDeposit',
            subjectId: account.id,
            policyVersionId: account.productVersion.limits.policyVersionId,
            observedAt: new Date(),
            validUntil: new Date(Date.now() + 86_400_000),
            existingObligation: false,
            rules: { N01: 'PASS', N02: 'PASS', N03: 'PASS', N04: 'PASS', N05: 'PASS', N07: 'PASS', N13: 'PASS' },
          },
        },
      );

  const approved = await approveNidhiDepositAccount(actor, account.id, decision.id);
  if (account.workflowRequestId) {
    await prisma.nidhiWorkflowRequest.update({
      where: { id: account.workflowRequestId },
      data: {
        stage: 'EXECUTED',
        executionStatus: 'AWAITING_SETTLEMENT',
        checkerId: actor.userId,
        policyDecisionId: decision.id,
        reviewedAt: new Date(),
        executedAt: new Date(),
      },
    });
  }
  return approved;
}

export async function stageSyntheticFundingCreditForDeposit(
  actor: Actor,
  input: { accountId: string; bankAccountId: string; businessDate: string },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const account = await prisma.nidhiDepositAccount.findFirstOrThrow({
    where: { id: input.accountId, ...scope },
  });
  if (account.kind !== 'FD' || account.status !== 'funding_pending') {
    throw new Error('NIDHI_FD_FUNDING_STATE');
  }
  const ref = fixedDepositFundingReference(account.id);
  const amount = account.contractedAmount.toFixed(2);

  // Idempotent reuse if already staged or confirmed for this exact account reference
  const existingLine = await prisma.bankStatementLine.findFirst({
    where: {
      reference: ref,
      credit: amount,
      debit: '0.00',
      matchedJournalLineId: null,
      statement: { bankAccount: { ...scope, id: input.bankAccountId, isActive: true } },
    },
    include: { statement: { select: { id: true, fileHash: true, status: true, importedById: true } } },
  });
  if (existingLine) {
    return {
      reused: true,
      statementId: existingLine.statement.id,
      fileHash: existingLine.statement.fileHash,
      statementStatus: existingLine.statement.status,
      lineId: existingLine.id,
      reference: ref,
      amount,
    };
  }

  const lastStmt = await prisma.bankStatement.findFirst({
    where: { bankAccountId: input.bankAccountId, bankAccount: { ...scope, isActive: true } },
    orderBy: [{ statementTo: 'desc' }, { importedAt: 'desc' }],
    select: { closingBalance: true },
  });
  const opening = new DepositDecimal(lastStmt?.closingBalance ?? 0);
  const closing = opening.plus(amount);
  const day = input.businessDate;
  const csv = `date,reference,debit,credit\n${day},${ref},0.00,${amount}`;
  const preview = await previewNidhiSyntheticStatement(actor, {
    bankAccountId: input.bankAccountId,
    from: day,
    to: day,
    openingBalance: opening.toFixed(2),
    closingBalance: closing.toFixed(2),
    csv,
  });
  const staged = await stageNidhiSyntheticStatement(actor, {
    bankAccountId: input.bankAccountId,
    from: day,
    to: day,
    openingBalance: opening.toFixed(2),
    closingBalance: closing.toFixed(2),
    csv,
  }, preview.fileHash);

  const line = await prisma.bankStatementLine.findFirstOrThrow({
    where: { statementId: staged.id, reference: ref },
    select: { id: true },
  });

  return {
    reused: false,
    statementId: staged.id,
    fileHash: staged.fileHash,
    statementStatus: staged.status,
    lineId: line.id,
    reference: ref,
    amount,
  };
}

export async function confirmAndFundFixedDeposit(
  actor: Actor,
  input: { accountId: string; settlementLineId: string; decisionId?: string },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType, branchId: actor.branchId };
  const account = await prisma.nidhiDepositAccount.findFirstOrThrow({
    where: { id: input.accountId, ...scope },
    include: { productVersion: { include: { limits: { select: { policyVersionId: true } } } } },
  });
  if (account.makerId === actor.userId) {
    throw new Error('NIDHI_SELF_APPROVAL_PROHIBITED');
  }

  const line = await prisma.bankStatementLine.findFirstOrThrow({
    where: { id: input.settlementLineId, statement: { bankAccount: scope } },
    include: { statement: true },
  });
  if (line.statement.status === 'staged' && line.statement.fileFormat === 'nidhi_synthetic_csv' && line.statement.fileHash) {
    await confirmNidhiSyntheticStatement(actor, line.statement.id, line.statement.fileHash);
  }

  const { matrix } = buildSandboxLedgerMatrixSummary();
  const draft = fixedDepositFundingDraft(account);
  let resolvedDecisionId = input.decisionId;
  if (!resolvedDecisionId) {
    const makerUser = await prisma.user.findUnique({ where: { id: account.makerId }, select: { role: true } });
    const makerActorForAccount = { ...actor, userId: account.makerId, role: makerUser?.role ?? 'admin' };
    const { nidhiPostingIntentRef } = await import('@/lib/accounting/nidhiLedger');
    const intentRef = nidhiPostingIntentRef(makerActorForAccount, matrix, draft);
    const existingDecision = await prisma.nidhiPolicyDecision.findUnique({
      where: { tenantId_appType_branchId_decisionRef: { ...scope, decisionRef: intentRef } },
      select: { id: true, command: true, subjectRef: true, evaluation: true },
    });
    const existingEval = (existingDecision?.evaluation ?? {}) as { status?: string; facts?: { validUntil?: string } };
    const canReuseExisting =
      Boolean(existingDecision) &&
      existingDecision!.command === 'openDeposit' &&
      existingDecision!.subjectRef === draft.subjectRef &&
      existingEval.status === 'ALLOW' &&
      (!existingEval.facts?.validUntil || new Date(existingEval.facts.validUntil) > new Date());
    const canonicalDecision = canReuseExisting
      ? existingDecision!
      : await recordSandboxPolicyDecision(
          makerActorForAccount,
          {
            decisionRef: intentRef,
            command: 'openDeposit',
            subjectRef: draft.subjectRef,
            facts: {
              tenantId: actor.tenantId,
              appType: actor.appType,
              branchId: actor.branchId,
              ref: `fd-fund-${account.id}`,
              command: 'openDeposit',
              subjectId: draft.subjectRef,
              policyVersionId: account.productVersion.limits.policyVersionId,
              observedAt: new Date(),
              validUntil: new Date(Date.now() + 86_400_000),
              existingObligation: true,
              rules: { N01: 'PASS', N02: 'PASS', N03: 'PASS', N04: 'PASS', N05: 'PASS', N07: 'PASS', N13: 'PASS' },
            },
          },
        );
    resolvedDecisionId = canonicalDecision.id;
  }

  return fundNidhiFixedDeposit(actor, matrix, account.id, resolvedDecisionId, line.id);
}

export async function getDepositAccountDetail(
  actor: Actor,
  accountId: string,
  businessDateIso: string,
  graceDays = 0,
  lateFeeRatePct = '0.00',
) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const bDate = depositCalendarDay(businessDateIso);

  const account = await prisma.nidhiDepositAccount.findFirst({
    where: { id: accountId, ...scope },
    include: {
      memberProfile: {
        include: {
          customer: {
            select: {
              id: true,
              name: true,
              customerCode: true,
              kycStatus: true,
              address: true,
              aadhaarAddress: true,
            },
          },
        },
      },
      productVersion: { include: { product: true } },
      contributions: {
        include: {
          event: { select: { id: true, kind: true, sourceRef: true, businessDate: true, reversal: { select: { id: true, businessDate: true } } } },
          allocations: { select: { installmentId: true, amount: true } },
        },
        orderBy: [{ valueDate: 'asc' }, { createdAt: 'asc' }],
      },
      installments: { orderBy: { sequence: 'asc' } },
      reservations: { orderBy: { createdAt: 'desc' } },
      settlements: { orderBy: { createdAt: 'desc' }, include: { renewedAccount: { select: { accountNumber: true } } } },
      certificates: { orderBy: { versionNo: 'desc' } },
      payoutObligations: {
        include: { attempts: { orderBy: { attemptNo: 'desc' } } },
        orderBy: { periodCutoff: 'asc' },
      },
      jointHolders: { orderBy: { holderOrder: 'asc' } },
    },
  });
  if (!account) throw new Error('NIDHI_DEPOSIT_ACCOUNT_NOT_FOUND');

  const { terms, quote } = contractedDepositQuote(account);
  const accruals = await prisma.$transaction((tx) => effectiveAccrualsByCutoff(tx, actor, account.id));
  const activeContributions = account.contributions.filter((c) => !c.event.reversal);
  const postedPrincipal = activeContributions.reduce((sum, c) => sum.plus(c.amount), new DepositDecimal(0));
  const recognizedGrossAccrual = accruals.reduce((sum, c) => sum.plus(c.effectiveAmount), new DepositDecimal(0));

  const position = await prisma.$transaction((tx) =>
    getNidhiDepositPositionInTx(tx, actor, account.id, bDate).catch(() => null),
  );
  const interestAlreadyPaid = position?.interestAlreadyPaid ?? '0.00';

  const allocatedByInstallment = new Map<string, InstanceType<typeof DepositDecimal>>();
  for (const c of activeContributions) {
    for (const a of c.allocations) {
      allocatedByInstallment.set(a.installmentId, (allocatedByInstallment.get(a.installmentId) ?? new DepositDecimal(0)).plus(a.amount));
    }
  }

  const installmentRows = account.installments.map((inst) => {
    const paid = (allocatedByInstallment.get(inst.id) ?? new DepositDecimal(0)).toFixed(2);
    const evalStatus = evaluateRdInstallmentStatus({
      dueDateIso: inst.dueDate.toISOString().slice(0, 10),
      amount: inst.amount.toFixed(2),
      paidAmount: paid,
      businessDateIso,
      graceDays: terms.graceDays ?? graceDays,
      lateFeeRatePct: terms.lateFeeRatePct ?? lateFeeRatePct,
    });
    return {
      id: inst.id,
      sequence: inst.sequence,
      dueDate: inst.dueDate.toISOString().slice(0, 10),
      expectedAmount: inst.amount.toFixed(2),
      paidAmount: paid,
      ...evalStatus,
    };
  });

  const overdueAmount = installmentRows
    .filter((r) => r.status === 'OVERDUE')
    .reduce((s, r) => s.plus(r.unpaidAmount), new DepositDecimal(0))
    .toFixed(2);
  const nextDue = installmentRows.find((r) => r.status !== 'PAID') ?? null;

  // Actual earned gross interest through maturity based only on actual posted contributions (no fake future receipts)
  const actualProjectedInterest = activeContributions.length > 0
    ? (terms.calculation === 'DEPOSIT_V2'
        ? cumulativeDepositInterest(terms, quote, quote.maturityDate, activeContributions.map(row => ({ valueDate: row.valueDate.toISOString().slice(0, 10), amount: row.amount.toFixed(2) })))
        : terms.calculation === 'SIMPLE_EQUAL_MONTHS'
        ? new DepositDecimal(quote.grossInterest)
        : terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365'
          ? compoundQuarterlyDepositInterest(
              quote.openedOn,
              quote.maturityDate,
              postedPrincipal.toFixed(2),
              quote.annualRate,
              terms.rounding,
              terms.monthEnd === 'PRESERVE_END',
            )
          : actualDepositInterest(
              activeContributions.map((c) => ({
                valueDate: c.valueDate.toISOString().slice(0, 10),
                amount: c.amount.toFixed(2),
              })),
              quote.maturityDate,
              quote.annualRate,
              terms.rounding,
            )).toFixed(2)
    : '0.00';

  const activeCert = account.certificates.find((c) => c.status === 'ACTIVE') ?? null;
  const activeLien = account.reservations.find((r) => r.releasedAt === null && r.reservationType === 'PLEDGE_LIEN') ?? null;
  const linkedEvents = await prisma.nidhiFinancialEvent.findMany({
    where: { ...scope, subjectRef: account.id },
    orderBy: [{ businessDate: 'desc' }, { createdAt: 'desc' }],
    take: 40,
    include: { reversal: { select: { id: true, businessDate: true } } },
  });

  const auditLogs = await prisma.auditLog.findMany({
    where: {
      tenantId: actor.tenantId,
      entityId: account.id,
    },
    orderBy: { createdAt: 'desc' },
    take: 25,
    select: { id: true, action: true, userId: true, createdAt: true, newValue: true },
  });

  const signatoryIds = [account.makerId, account.checkerId].filter((id): id is string => Boolean(id));
  const jointMemberIds = account.jointHolders.map((h) => h.memberProfileId);

  const [nomineeRow, branchRow, tenantMeta, companyProfileSetting, signatoryUsers, jointMemberRows] = await Promise.all([
    prisma.nidhiMemberNominee.findFirst({
      where: {
        ...scope,
        memberProfileId: account.memberProfileId,
        revision: account.nomineeRevision,
      },
      select: { nominationRef: true, nomineeName: true, relationship: true, sharePct: true, status: true, verifiedAt: true },
    }),
    prisma.branch.findFirst({
      where: { id: actor.branchId, tenantId: actor.tenantId },
      select: { name: true, code: true, address: true, phone: true, district: true, state: true, pincode: true },
    }),
    prisma.tenant.findFirst({
      where: { id: actor.tenantId },
      select: { name: true },
    }),
    prisma.appSetting.findUnique({
      where: { tenantId_key: { tenantId: actor.tenantId, key: 'nidhi_company_profile' } },
      select: { value: true },
    }),
    signatoryIds.length > 0
      ? prisma.user.findMany({
          where: { id: { in: signatoryIds }, tenantId: actor.tenantId },
          select: { id: true, name: true },
        })
      : Promise.resolve([] as Array<{ id: string; name: string }>),
    jointMemberIds.length > 0
      ? prisma.nidhiMemberProfile.findMany({
          where: { ...scope, id: { in: jointMemberIds } },
          select: { id: true, memberNumber: true, customer: { select: { name: true } } },
        })
      : Promise.resolve([] as Array<{ id: string; memberNumber: string; customer: { name: string } }>),
  ]);

  const companyProfile = (() => {
    try {
      return companyProfileSetting?.value
        ? (JSON.parse(companyProfileSetting.value) as { legalName?: string; cin?: string; registeredOffice?: string })
        : {};
    } catch {
      return {};
    }
  })();

  const userNameById = new Map(signatoryUsers.map((u) => [u.id, u.name]));
  const jointById = new Map(jointMemberRows.map((m) => [m.id, m]));

  const branchAddressParts = [
    branchRow?.address?.trim(),
    branchRow?.district?.trim(),
    branchRow?.state?.trim(),
    branchRow?.pincode?.trim(),
  ].filter(Boolean);

  const dobIso = account.memberProfile.dateOfBirth.toISOString().slice(0, 10);
  const openedIso = account.openedOn.toISOString().slice(0, 10);
  const isMinor = (() => {
    const [by, bm, bd] = dobIso.split('-').map(Number);
    const [oy, om, od] = openedIso.split('-').map(Number);
    let age = oy - by;
    if (om < bm || (om === bm && od < bd)) age -= 1;
    return age < 18;
  })();

  const isMaturityPayout = terms.payoutFrequency === 'MATURITY';
  const contractualMaturityValue = new DepositDecimal(quote.plannedPrincipal)
    .plus(isMaturityPayout ? quote.grossInterest : '0')
    .toFixed(2);
  const projectedMaturityValue = postedPrincipal
    .plus(isMaturityPayout ? actualProjectedInterest : '0')
    .toFixed(2);
  const displayMaturityValue = account.kind === 'RD'
    ? contractualMaturityValue
    : (activeContributions.length > 0 ? projectedMaturityValue : contractualMaturityValue);

  const paidPayouts = account.payoutObligations.flatMap((o) =>
    o.attempts
      .filter((att) => att.status === 'PAID' || att.status === 'CONFIRMED')
      .map((att) => ({
        date: o.periodCutoff.toISOString().slice(0, 10),
        amount: o.grossAmount.toFixed(2),
        reference: `PAYOUT-${att.attemptNo}-${o.periodCutoff.toISOString().slice(0, 10)}`,
      })),
  );

  const { timeline, asOfMetrics } = buildDepositTimelineAndMetrics({
    kind: account.kind,
    openedOn: account.openedOn.toISOString().slice(0, 10),
    maturityDate: account.maturityDate.toISOString().slice(0, 10),
    businessDate: businessDateIso,
    annualRate: account.annualRate.toFixed(2),
    contractedAmount: account.contractedAmount.toFixed(2),
    tenureMonths: account.tenureMonths,
    contributions: account.contributions.map((c) => ({
      date: c.valueDate.toISOString().slice(0, 10),
      amount: c.amount.toFixed(2),
      reference: c.requestKey,
      reversed: Boolean(c.event.reversal),
      eventKind: c.event.kind,
    })),
    accrualsPosted: accruals.map((a) => ({
      date: a.through,
      amount: a.effectiveAmount.toFixed(2),
    })),
    payoutsPaid: paidPayouts,
    projectedMaturityInterest: quote.grossInterest,
    scheduledTotalPrincipal: quote.plannedPrincipal,
  });

  return {
    account: {
      id: account.id,
      accountNumber: account.accountNumber,
      requestKey: account.requestKey,
      kind: account.kind,
      status: account.status,
      revision: account.revision,
      returnReason: account.returnReason,
      openedOn: openedIso,
      maturityDate: account.maturityDate.toISOString().slice(0, 10),
      maturityPayoutDate: quote.maturityPayoutDate,
      tenureMonths: account.tenureMonths,
      contractedAmount: account.contractedAmount.toFixed(2),
      annualRate: account.annualRate.toFixed(2),
      calculation: terms.calculation,
      payoutFrequency: terms.payoutFrequency,
      payoutOption: account.payoutOption,
      paymentModePreference: account.paymentModePreference,
      maturityInstruction: account.maturityInstruction,
      payoutDestination: account.payoutDestination,
      disclosuresAcceptedAt: account.disclosuresAcceptedAt?.toISOString() ?? null,
      submittedAt: account.submittedAt?.toISOString() ?? null,
      approvedAt: account.approvedAt?.toISOString() ?? null,
      workflowRequestId: account.workflowRequestId,
      makerId: account.makerId,
      checkerId: account.checkerId,
    },
    issuer: {
      companyName: companyProfile.legalName?.trim() || tenantMeta?.name || 'NidhiCore Finance',
      companyCin: companyProfile.cin?.trim() || null,
      companyAddress: companyProfile.registeredOffice?.trim() || null,
      branchName: branchRow?.name ?? null,
      branchCode: branchRow?.code ?? null,
      branchAddress: branchAddressParts.length > 0 ? branchAddressParts.join(', ') : null,
      branchPhone: branchRow?.phone?.trim() || null,
    },
    signatories: {
      makerName: userNameById.get(account.makerId) ?? null,
      checkerName: account.checkerId ? (userNameById.get(account.checkerId) ?? null) : null,
    },
    jointHolders: account.jointHolders.map((jh) => {
      const m = jointById.get(jh.memberProfileId);
      return {
        holderOrder: jh.holderOrder,
        isPrimary: jh.isPrimary,
        memberNumber: m?.memberNumber ?? '',
        name: m?.customer.name ?? '',
      };
    }).filter((jh) => jh.name || jh.memberNumber),
    member: {
      id: account.memberProfile.id,
      memberNumber: account.memberProfile.memberNumber,
      customerCode: account.memberProfile.customer.customerCode,
      name: account.memberProfile.customer.name,
      address: account.memberProfile.customer.address?.trim() || account.memberProfile.customer.aadhaarAddress?.trim() || null,
      dateOfBirth: dobIso,
      isMinor,
      kycStatus: account.memberProfile.customer.kycStatus,
      eligibleShareCount: account.eligibleShareCount,
    },
    product: {
      code: account.productVersion.product.code,
      name: account.productVersion.name ?? account.productVersion.product.code,
      versionCode: account.productVersion.versionCode,
      versionId: account.productVersionId,
    },
    nominee: nomineeRow
      ? {
          revision: account.nomineeRevision,
          nominationRef: nomineeRow.nominationRef,
          nomineeName: nomineeRow.nomineeName,
          relationship: nomineeRow.relationship,
          sharePct: nomineeRow.sharePct.toFixed(2),
          status: nomineeRow.status,
        }
      : { revision: account.nomineeRevision, nominationRef: null, nomineeName: null, relationship: null, sharePct: null, status: 'VERIFIED' },
    metrics: {
      postedPrincipal: postedPrincipal.toFixed(2),
      scheduledTotal: quote.plannedPrincipal,
      recognizedGrossAccrual: recognizedGrossAccrual.toFixed(2),
      interestAlreadyPaid,
      contractualGrossInterest: quote.grossInterest,
      actualProjectedInterest,
      contractualMaturityValue,
      projectedMaturityValue,
      displayMaturityValue,
      overdueAmount,
      paidInstallmentCount: installmentRows.filter((r) => r.status === 'PAID').length,
      totalInstallmentCount: installmentRows.length,
      nextDueDate: nextDue?.dueDate ?? null,
      nextDueAmount: nextDue?.unpaidAmount ?? null,
    },
    asOfMetrics,
    timeline,
    payoutSchedule: quote.payouts,
    installments: installmentRows,
    contributions: account.contributions.map((c) => ({
      id: c.id,
      requestKey: c.requestKey,
      amount: c.amount.toFixed(2),
      valueDate: c.valueDate.toISOString().slice(0, 10),
      eventId: c.eventId,
      eventKind: c.event.kind,
      reversed: Boolean(c.event.reversal),
    })),
    accruals: accruals.map((a) => ({
      through: a.through,
      effectiveAmount: a.effectiveAmount.toFixed(2),
      baseReversed: a.baseReversed,
      latestRevision: a.latestRevision,
    })),
    payoutObligations: account.payoutObligations.map((o) => ({
      id: o.id,
      periodCutoff: o.periodCutoff.toISOString().slice(0, 10),
      grossAmount: o.grossAmount.toFixed(2),
      taxAmount: o.taxAmount.toFixed(2),
      netAmount: o.netAmount.toFixed(2),
      status: o.status,
      attempts: o.attempts.map((att) => ({
        id: att.id,
        attemptNo: att.attemptNo,
        status: att.status,
        financialEventId: att.financialEventId,
      })),
    })),
    activeLien: activeLien
      ? {
          id: activeLien.id,
          referenceId: activeLien.referenceId,
          amount: activeLien.amount.toFixed(2),
          status: activeLien.status,
        }
      : null,
    settlements: account.settlements.map((s) => ({
      id: s.id,
      settlementType: s.settlementType,
      status: s.status,
      requestedDate: s.requestedDate.toISOString().slice(0, 10),
      fundedPrincipal: s.fundedPrincipal.toFixed(2),
      grossEarnedInterest: s.grossEarnedInterest.toFixed(2),
      interestAlreadyPaid: s.interestAlreadyPaid.toFixed(2),
      excessInterestRecovery: s.excessInterestRecovery.toFixed(2),
      netPayable: s.netPayable.toFixed(2),
      eligibleRate: s.eligibleRate.toFixed(6),
      elapsedDays: s.elapsedDays,
      elapsedMonths: s.elapsedMonths,
      quoteHash: s.quoteHash,
      reviewReason: s.reviewReason,
      renewedAccountNumber: s.renewedAccount?.accountNumber ?? null,
    })),
    activeCertificate: activeCert ? activeCert.snapshotJson : null,
    certificateHistory: account.certificates.map((c) => ({
      id: c.id,
      kind: c.kind,
      serialNumber: c.serialNumber,
      versionNo: c.versionNo,
      status: c.status,
      reprintCount: c.reprintCount,
      renderedBytesChecksum: c.renderedBytesChecksum,
      amendmentReason: c.amendmentReason,
      issuedAt: c.issuedAt.toISOString(),
    })),
    ledgerEvents: linkedEvents.map((ev) => ({
      id: ev.id,
      kind: ev.kind,
      sourceRef: ev.sourceRef,
      businessDate: ev.businessDate.toISOString().slice(0, 10),
      reversed: Boolean(ev.reversal),
    })),
    auditLogs: auditLogs.map((l) => ({
      id: l.id,
      action: l.action,
      userId: l.userId,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}
