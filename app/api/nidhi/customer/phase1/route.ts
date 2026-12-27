import { z } from 'zod';
import { fail, ok } from '@/lib/api/v1-envelope';
import { nidhiMoney, nidhiReference } from '@/lib/nidhi/approvalIntent';
import { assertNidhiCustomerMutationAllowed, getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import { getNidhiCustomerProfile } from '@/lib/nidhi/edition';
import { computeNofBreakdownPaise } from '@/lib/nidhi/phase1Calculators';
import {
  certifyApplicabilityRevision,
  certifyFinancialNofRevision,
  exportLegalIdentityAuditBundle,
  getPhase1SetupOverview,
  proposeWorkingDayCalendar,
  reviewApplicabilityRevision,
  reviewFinancialReserveRevision,
  reviewLegalIdentityRevision,
  reviewWorkingDayCalendar,
  saveLegalIdentityDraft,
  saveOrSubmitApplicabilityRevision,
  saveOrSubmitFinancialReserveRevision,
  submitLegalIdentityRevision,
} from '@/lib/nidhi/phase1Setup';

function withNoStore(res: Response) {
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

const triStateSchema = z.enum(['YES', 'NO', 'UNKNOWN', 'NOT_APPLICABLE']);

const directorSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  role: z.enum(['DIRECTOR', 'MANAGING_DIRECTOR', 'AUTHORIZED_SIGNATORY', 'COMPANY_SECRETARY']),
  dinOrRef: z.string().trim().min(2).max(64),
  appointedOn: z.iso.date(),
  evidenceArtifactId: nidhiReference.nullable().optional(),
}).strict();

const evidenceLinkSchema = z.object({
  purpose: z.enum(['INCORPORATION_CERTIFICATE', 'MOA_AOA', 'REGISTERED_OFFICE', 'BOARD_AUTHORITY', 'DECLARATION_NDH4']),
  label: z.string().trim().min(2).max(191),
  artifactId: nidhiReference,
  checksumSha256: z.string().trim().length(64).nullable().optional(),
}).strict();

const reserveInvestmentSchema = z.object({
  id: nidhiReference.optional(),
  institutionName: z.string().trim().min(2).max(191),
  instrumentType: z.enum(['FD_SCHEDULED_BANK', 'POST_OFFICE_DEPOSIT', 'GSEC_TREASURY', 'OTHER']),
  instrumentRef: z.string().trim().min(2).max(128),
  ownerEntityName: z.string().trim().min(2).max(255),
  principalAmount: nidhiMoney,
  valuationDate: z.iso.date(),
  maturityDate: z.iso.date().nullable().optional(),
  encumbranceStatus: z.enum(['UNENCUMBERED', 'PLEDGED', 'ENCUMBERED', 'UNKNOWN']),
  evidenceArtifactId: nidhiReference.nullable().optional(),
}).strict();

const commandSchema = z.discriminatedUnion('command', [
  z.object({
    command: z.literal('previewNofCalculation'),
    paidUpEquityShareCapital: nidhiMoney,
    auditedFreeReserves: nidhiMoney,
    accumulatedLosses: nidhiMoney,
    intangibleAssets: nidhiMoney,
    excludedCapital: nidhiMoney.optional(),
  }).strict(),
  z.object({
    command: z.literal('saveLegalIdentityDraft'),
    revisionId: nidhiReference.nullable().optional(),
    legalName: z.string().trim().min(2).max(255),
    registrationType: z.enum(['CIN', 'REG_NO']),
    registrationNumber: z.string().trim().min(2).max(80),
    incorporationDate: z.iso.date(),
    registeredAddress: z.string().trim().min(2).max(300),
    registeredState: z.string().trim().min(2).max(96),
    registeredDistrict: z.string().trim().min(2).max(96),
    registeredPin: z.string().trim().min(4).max(12),
    fiscalYearStartMonth: z.number().int().min(1).max(12),
    timezone: z.string().trim().min(2).max(60),
    supportEmail: z.string().trim().max(191).nullable().optional(),
    supportPhone: z.string().trim().max(24).nullable().optional(),
    directors: z.array(directorSchema),
    evidenceLinks: z.array(evidenceLinkSchema),
    effectiveFrom: z.iso.date().nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('submitLegalIdentityRevision'),
    revisionId: nidhiReference,
    businessDateIso: z.iso.date().optional(),
  }).strict(),
  z.object({
    command: z.literal('reviewLegalIdentityRevision'),
    revisionId: nidhiReference,
    expectedRevisionNumber: z.number().int().positive(),
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    notes: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('saveOrSubmitApplicabilityRevision'),
    profileId: nidhiReference.nullable().optional(),
    submit: z.boolean(),
    legalIdentityRevId: nidhiReference.nullable().optional(),
    legalName: z.string().trim().min(3).max(255),
    incorporationDate: z.iso.date(),
    declarationStatus: z.enum(['DECLARED', 'PENDING_DECLARATION', 'REJECTED', 'UNDECLARED', 'DEEMED_REVIEW_REQUIRED']),
    gazetteReference: z.string().trim().max(191).nullable().optional(),
    gazetteDate: z.iso.date().nullable().optional(),
    ndh4FilingRef: z.string().trim().max(128).nullable().optional(),
    ndh4FiledAt: z.iso.date().nullable().optional(),
    commencementFilingRef: z.string().trim().max(128).nullable().optional(),
    commencementStatus: triStateSchema,
    fitAndProperStatus: triStateSchema,
    threeProfitYearsStatus: triStateSchema,
    operatingStatus: z.enum(['SANDBOX_ACTIVE', 'SUSPENDED', 'RESTRICTED_SERVICING_ONLY']),
    registeredState: z.string().trim().min(2).max(96),
    registeredDistrict: z.string().trim().min(2).max(96),
    externalDepositRateCapPct: z.string().trim().max(16).nullable().optional(),
    externalRateSourceRef: z.string().trim().max(191).nullable().optional(),
    externalRateEffectiveFrom: z.iso.date().nullable().optional(),
    externalRateEffectiveTo: z.iso.date().nullable().optional(),
    highestOfferedDepositRatePct: z.string().trim().max(16).nullable().optional(),
    savingsBenchmarkRatePct: z.string().trim().max(16).nullable().optional(),
    statutoryInputId: nidhiReference.nullable().optional(),
    auditedPaidUpCapital: nidhiMoney.nullable().optional(),
    auditedFreeReserves: nidhiMoney.nullable().optional(),
    accumulatedLosses: nidhiMoney.nullable().optional(),
    intangibleAssets: nidhiMoney.nullable().optional(),
    auditedDepositTotal: nidhiMoney.nullable().optional(),
    auditedStatementDate: z.iso.date().nullable().optional(),
    professionalReviewStatus: z.enum(['UNVERIFIED_SYNTHETIC', 'SIMULATION_REVIEWED', 'CS_LEGAL_SIGNED']).optional(),
    professionalReviewerRef: z.string().trim().max(191).nullable().optional(),
    evidenceArtifactIds: z.array(nidhiReference).optional(),
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date().nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('reviewApplicabilityRevision'),
    profileId: nidhiReference,
    expectedRevision: z.number().int().positive(),
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    notes: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('proposeWorkingDayCalendar'),
    yearMonth: z.string().regex(/^\d{4}-\d{2}$/),
    lastWorkingDay: z.iso.date(),
    workingDays: z.array(z.iso.date()).min(1),
    rationale: z.string().trim().min(5).max(300),
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date().nullable().optional(),
  }).strict(),
  z.object({
    command: z.literal('reviewWorkingDayCalendar'),
    calendarId: nidhiReference,
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    notes: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('saveOrSubmitFinancialReserveRevision'),
    statutoryInputId: nidhiReference.nullable().optional(),
    submit: z.boolean(),
    asOfDate: z.iso.date(),
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date(),
    statementPeriodFrom: z.iso.date().nullable().optional(),
    statementPeriodTo: z.iso.date().nullable().optional(),
    auditedHistoryStatus: z.enum(['AUDITED_AVAILABLE', 'UNAVAILABLE_NEW_COMPANY']),
    unauditedHistoryReason: z.string().trim().max(500).nullable().optional(),
    paidUpEquityShareCapital: nidhiMoney,
    auditedFreeReserves: nidhiMoney,
    accumulatedLosses: nidhiMoney,
    intangibleAssets: nidhiMoney,
    excludedCapital: nidhiMoney.nullable().optional(),
    clientComputedNof: z.string().trim().max(32).nullable().optional(),
    auditedDepositTotal: nidhiMoney.nullable().optional(),
    dividendFiscalYear: z.string().regex(/^FY\d{4}-\d{2}$/).nullable().optional(),
    dividendDistributableProfit: nidhiMoney.nullable().optional(),
    npaStatus: z.enum(['KNOWN', 'UNKNOWN']),
    npaGrossAmount: nidhiMoney.nullable().optional(),
    npaProvisionHeld: nidhiMoney.nullable().optional(),
    sourceDocumentRef: z.string().trim().min(2).max(191),
    caReviewerId: z.string().trim().min(2).max(128),
    csReviewerId: z.string().trim().max(128).nullable().optional(),
    evidenceArtifactId: nidhiReference.nullable().optional(),
    professionalReviewStatus: z.enum(['UNVERIFIED_SYNTHETIC', 'SIMULATION_REVIEWED', 'CA_PROFESSIONALLY_SIGNED']).optional(),
    approvedReserveReferenceDate: z.iso.date().nullable().optional(),
    reserveInvestments: z.array(reserveInvestmentSchema),
  }).strict(),
  z.object({
    command: z.literal('reviewFinancialReserveRevision'),
    statutoryInputId: nidhiReference,
    action: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    notes: z.string().trim().min(5).max(500),
  }).strict(),
  z.object({
    command: z.literal('certifyApplicabilityRevision'),
    profileId: nidhiReference,
    notes: z.string().trim().min(5).max(500),
    reviewDomain: z.enum(['STATUTORY_VERIFICATION', 'LEGAL_INTERPRETATION']).optional(),
  }).strict(),
  z.object({
    command: z.literal('certifyFinancialNofRevision'),
    statutoryInputId: nidhiReference,
    notes: z.string().trim().min(5).max(500),
  }).strict(),
]);

function mapErrorStatus(code: string): number {
  if (
    code.includes('FORBIDDEN') ||
    code.includes('DENIED') ||
    code === 'NIDHI_DEMO_READ_ONLY' ||
    code === 'NIDHI_SELF_APPROVAL_PROHIBITED'
  ) {
    return 403;
  }
  if (code.includes('NOT_FOUND')) return 404;
  if (
    code.includes('DUPLICATE') ||
    code.includes('CONFLICT') ||
    code.includes('IMMUTABLE') ||
    code.includes('ALREADY_DECIDED') ||
    code.includes('ALREADY_APPROVED') ||
    code.includes('STATE_INVALID')
  ) {
    return 409;
  }
  return 400;
}

export async function GET(request: Request) {
  if (!getNidhiCustomerProfile()) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  const url = new URL(request.url);
  const branchId = request.headers.get('x-branch-id') ?? url.searchParams.get('branch') ?? undefined;
  const ready = await getNidhiCustomerWorkspace(branchId);
  if (ready.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (ready.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));
  if (!ready.workspace.capabilities.viewGovernance && !ready.workspace.capabilities.adminCompany) {
    return withNoStore(fail('NIDHI_GOVERNANCE_READ_FORBIDDEN', 403));
  }

  const action = url.searchParams.get('action');
  try {
    if (action === 'exportLegalAudit') {
      const targetTenantId = url.searchParams.get('tenantId');
      const bundle = await exportLegalIdentityAuditBundle(ready.staff, targetTenantId);
      return withNoStore(ok(bundle));
    }
    const asOf = url.searchParams.get('asOf');
    const overview = await getPhase1SetupOverview(ready.staff, asOf);
    return withNoStore(ok(overview));
  } catch (err) {
    const code = err instanceof Error ? err.message : 'NIDHI_PHASE1_QUERY_FAILED';
    return withNoStore(fail(code, mapErrorStatus(code)));
  }
}

export async function POST(request: Request) {
  const profile = getNidhiCustomerProfile();
  if (!profile) return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (
    request.headers.get('origin') !== profile.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    return withNoStore(fail('NIDHI_POLICY_ORIGIN_DENIED', 403));
  }

  const ready = await getNidhiCustomerWorkspace(request.headers.get('x-branch-id') ?? undefined);
  if (ready.status === 'unavailable') return withNoStore(fail('NIDHI_ROUTE_DISABLED', 404));
  if (ready.status === 'denied') return withNoStore(fail('NIDHI_SCOPE_DENIED', 403));

  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return withNoStore(fail('NIDHI_PHASE1_COMMAND_INVALID', 400));
  }

  try {
    if (parsed.data.command !== 'previewNofCalculation') {
      await assertNidhiCustomerMutationAllowed(ready, parsed.data.command);
    }

    const input = parsed.data;
    switch (input.command) {
      case 'previewNofCalculation': {
        const res = computeNofBreakdownPaise({
          paidUpEquityShareCapital: input.paidUpEquityShareCapital,
          auditedFreeReserves: input.auditedFreeReserves,
          accumulatedLosses: input.accumulatedLosses,
          intangibleAssets: input.intangibleAssets,
          excludedCapital: input.excludedCapital ?? '0.00',
        });
        return withNoStore(
          ok({
            formulaVersion: res.formulaVersion,
            netOwnedFunds: res.netOwnedFundsFormatted,
            statutoryCeiling20x: (
              res.netOwnedFundsPaise > BigInt(0) ? res.netOwnedFundsPaise * BigInt(20) : BigInt(0)
            ).toString(),
          }),
        );
      }
      case 'saveLegalIdentityDraft':
        return withNoStore(ok(await saveLegalIdentityDraft(ready.staff, input)));
      case 'submitLegalIdentityRevision':
        return withNoStore(ok(await submitLegalIdentityRevision(ready.staff, input.revisionId, input.businessDateIso)));
      case 'reviewLegalIdentityRevision':
        return withNoStore(ok(await reviewLegalIdentityRevision(ready.staff, input)));
      case 'saveOrSubmitApplicabilityRevision':
        return withNoStore(ok(await saveOrSubmitApplicabilityRevision(ready.staff, input)));
      case 'reviewApplicabilityRevision':
        return withNoStore(ok(await reviewApplicabilityRevision(ready.staff, input)));
      case 'proposeWorkingDayCalendar':
        return withNoStore(ok(await proposeWorkingDayCalendar(ready.staff, input)));
      case 'reviewWorkingDayCalendar':
        return withNoStore(ok(await reviewWorkingDayCalendar(ready.staff, input)));
      case 'saveOrSubmitFinancialReserveRevision':
        return withNoStore(ok(await saveOrSubmitFinancialReserveRevision(ready.staff, input)));
      case 'reviewFinancialReserveRevision':
        return withNoStore(ok(await reviewFinancialReserveRevision(ready.staff, input)));
      case 'certifyApplicabilityRevision':
        return withNoStore(ok(await certifyApplicabilityRevision(ready.staff, input)));
      case 'certifyFinancialNofRevision':
        return withNoStore(ok(await certifyFinancialNofRevision(ready.staff, input)));
    }
  } catch (err) {
    const code = err instanceof Error ? err.message : 'NIDHI_PHASE1_COMMAND_FAILED';
    return withNoStore(fail(code, mapErrorStatus(code)));
  }
}
