import { z } from 'zod';
import { fail, ok } from '@/lib/api/v1-envelope';
import prisma from '@/lib/db';
import { buildSandboxLedgerMatrixSummary } from '@/lib/nidhi/activation';
import { nidhiEvidenceHash, nidhiMoney, nidhiReference } from '@/lib/nidhi/approvalIntent';
import { resolveNidhiAuthorityRole } from '@/lib/nidhi/authority';
import { getNidhiEdition } from '@/lib/nidhi/edition';
import {
  approveNidhiLendingPolicyTerms,
  fundNidhiSecuredLoanInTx,
  proposeNidhiLendingPolicyTerms,
  settleNidhiSecuredLoanInTx,
} from '@/lib/nidhi/lending';
import { getNidhiWebPolicyActor } from '@/lib/nidhi/webPolicyActor';

const collateralClassSchema = z.enum(['GOLD', 'PROPERTY', 'FD_LIEN']);

const commandSchema = z.discriminatedUnion('command', [
  z.object({
    command: z.literal('quoteLoan'),
    customerId: nidhiReference,
    collateralClass: collateralClassSchema,
    collateralId: nidhiReference.optional(),
    requestedPrincipal: nidhiMoney,
    tenureMonths: z.number().int().positive().max(120),
    annualRatePct: z.number().nonnegative().max(50),
  }).strict(),
  z.object({
    command: z.literal('proposeTerms'),
    policyVersionId: nidhiReference,
    collateralClass: collateralClassSchema,
    maxLtvPct: nidhiMoney,
    maxTenureMonths: z.number().int().positive().max(120),
    maxRateSpreadPct: nidhiMoney,
    memberExposureCap: nidhiMoney,
    maxValuationAgeDays: z.number().int().positive().max(365),
    requireFirstNamedJointHolder: z.boolean().optional(),
    evidenceHash: nidhiEvidenceHash,
  }).strict(),
  z.object({
    command: z.literal('approveTerms'),
    termsId: nidhiReference,
    evidenceHash: nidhiEvidenceHash,
  }).strict(),
  z.object({
    command: z.literal('sanctionLoan'),
    loanCode: nidhiReference,
    customerId: nidhiReference,
    collateralClass: collateralClassSchema,
    collateralId: nidhiReference,
    requestedPrincipal: nidhiMoney,
    tenureMonths: z.number().int().positive().max(120),
    annualRatePct: z.number().nonnegative().max(50),
    startDate: z.iso.date(),
    lendingTermsId: nidhiReference,
    policyVersionId: nidhiReference,
    decisionId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('fundLoan'),
    loanId: nidhiReference,
    sourceRef: nidhiReference,
    sequence: z.number().int().positive(),
    businessDate: z.iso.date(),
    fundingDecisionId: nidhiReference,
    ledgerDecisionId: nidhiReference,
    settlementLineId: nidhiReference,
  }).strict(),
  z.object({
    command: z.literal('settleLoan'),
    loanId: nidhiReference,
    closureDecisionId: nidhiReference,
  }).strict(),
]);

const MAKER_COMMANDS = new Set(['quoteLoan', 'proposeTerms']);

export async function POST(request: Request) {
  const edition = getNidhiEdition();
  if (!edition || process.env.NODE_ENV === 'production') return fail('NIDHI_ROUTE_DISABLED', 404);
  if (request.headers.get('origin') !== edition.origin || request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return fail('NIDHI_POLICY_ORIGIN_DENIED', 403);
  }
  const branch = nidhiReference.safeParse(request.headers.get('x-branch-id'));
  if (!branch.success) return fail('NIDHI_POLICY_AUTHORITY_DENIED', 403);
  const actor = await getNidhiWebPolicyActor(branch.data);
  if (!actor) return fail('NIDHI_POLICY_AUTHORITY_DENIED', 403);

  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail('NIDHI_LOAN_COMMAND_INVALID', 400);

  const input = parsed.data;
  const role = await resolveNidhiAuthorityRole({
    tenantId: actor.tenantId,
    branchId: actor.branchId,
    userId: actor.userId,
  });
  if (input.command === 'quoteLoan') {
    if (!role) return fail('NIDHI_POLICY_AUTHORITY_DENIED', 403);
  } else if (role !== (MAKER_COMMANDS.has(input.command) ? 'maker' : 'checker')) {
    return fail('NIDHI_POLICY_AUTHORITY_DENIED', 403);
  }

  try {
    if (input.command === 'quoteLoan' || input.command === 'sanctionLoan') {
      return fail('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED', 403);
    }
    if (input.command === 'proposeTerms') {
      const terms = await proposeNidhiLendingPolicyTerms(actor, input);
      return ok({ termsId: terms.id, collateralClass: terms.collateralClass });
    }
    if (input.command === 'approveTerms') {
      const terms = await approveNidhiLendingPolicyTerms(actor, input.termsId, input.evidenceHash);
      return ok({ termsId: terms.id, approvedAt: terms.approvedAt });
    }
    if (input.command === 'fundLoan') {
      const { matrix } = buildSandboxLedgerMatrixSummary();
      const funded = await prisma.$transaction(
        (tx) =>
          fundNidhiSecuredLoanInTx(tx, actor, matrix, {
            loanId: input.loanId,
            sourceRef: input.sourceRef,
            sequence: input.sequence,
            businessDate: input.businessDate,
            fundingDecisionId: input.fundingDecisionId,
            ledgerDecisionId: input.ledgerDecisionId,
            settlementLineId: input.settlementLineId,
          }),
        { isolationLevel: 'RepeatableRead' },
      );
      return ok({
        loanId: funded.loan.id,
        loanCode: funded.loan.loanCode,
        status: funded.loan.status,
        eventId: funded.event.id,
      });
    }
    const loan = await prisma.$transaction(
      (tx) =>
        settleNidhiSecuredLoanInTx(tx, actor, {
          loanId: input.loanId,
          closureDecisionId: input.closureDecisionId,
          releasedById: actor.userId,
        }),
      { isolationLevel: 'RepeatableRead' },
    );
    return ok({ loanId: loan.id, status: loan.status, closureType: loan.closureType });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'NIDHI_LOAN_COMMAND_FAILED';
    return fail(message, message.startsWith('NIDHI_') ? 400 : 500);
  }
}
