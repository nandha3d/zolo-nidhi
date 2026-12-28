import { z } from 'zod';
import { bankSession, requireLiveInstruments } from '@/lib/nidhi/execution/manualBank';
import { INTERNAL_PRODUCT_MODE, localProductScope } from '../internalProducts';
import { resolveLoanRateSlabOverrideInTx } from '../loanRateGovernance';
import { loanRateSlabChartSchema } from '../loanRateSlabs';
import { readLoanSecurity } from '../loanSecurity';
import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { formatBusinessDate } from '@/lib/businessTime';
import prisma from '@/lib/db';
import { NIDHI_APP_TYPE } from '../edition';
import { computeCompanyDepositsAsOfDateInTx } from '../companyDepositAsOf';
import { nidhiMemberShareCount } from '../membership/members';
import { evaluateEntityRule84TransferCapacityInTx, readShareRestrictionIdentity } from '../membership/shareRestrictions';
import { computeNidhiDividendEntitlements, dividendDeclarationSchema } from '../membership/dividendFiscalFacts';
import {
  computeNofBreakdownPaise,
  deriveRule14ReferenceFromCalendars,
  evaluateReserveInvestmentSchedule,
} from '../phase1Calculators';
import { existingObligationCommands, type NidhiCommand } from '../policy';
import type { NidhiPolicyActor } from '../policyStore';
import { wholeCalendarMonthsBetween } from '../phase3Calculators';
import {
  ALL_COMPANY_COHORTS,
  STARTER_STATUTORY_CLAUSES,
  type NidhiCompanyCohort,
  type RegulatoryControlClass,
} from './clauseCatalogue';
import {
  evaluateSingleClause,
  parsePaise,
  formatPaise,
  resolveCohortFromIncorporationDate,
  type WP29ClauseResult,
  type WP29ClauseStatus,
  type WP29EvaluationFacts,
} from './clauseEvaluators';
import { getSourceCompletenessReport } from './sourceLibrary';
import { resolveEffectivePolicyContextInTx, type PolicyEffectiveLifecycleStatus, type PolicyOperationalEligibility } from './effectiveContext';

type DbLike = PrismaClient | Prisma.TransactionClient;

export type EvaluateStatutoryComplianceInput = {
  command: NidhiCommand;
  subjectRef: string;
  stage?: WP29EvaluationFacts['stage'];
  targetKind?: string;
  targetPayload?: Record<string, unknown>;
  evidenceArtifactIds?: string[];
  existingObligation?: boolean;
  businessDate?: string;
  valueDate?: string;
  factOverrides?: {
    company?: Partial<WP29EvaluationFacts['company']>;
    subject?: Partial<WP29EvaluationFacts['subject']>;
  };
};

export type OverallComplianceDisposition = 'ALLOW' | 'FAIL' | 'NEEDS_REVIEW' | 'MISSING_EVIDENCE';

export type StatutoryComplianceEvaluation = {
  command: NidhiCommand;
  subjectRef: string;
  stage: WP29EvaluationFacts['stage'];
  businessDate: string;
  valueDate: string;
  existingObligationRequired: boolean;
  evaluatedAt: string;
  overallDisposition: OverallComplianceDisposition;
  policyVersionId: string | null;
  policyVersionCode: string | null;
  policyDigest?: string | null;
  legalEntityRef: string | null;
  legalRegime: string | null;
  policyAppliesUntil: string | null;
  effectiveStatus?: PolicyEffectiveLifecycleStatus;
  operationalEligibility?: PolicyOperationalEligibility;
  eligibilityReasons?: string[];
  bundleId: string | null;
  bundleCode: string | null;
  bundleDigest?: string | null;
  bundleStatus: string;
  applicabilityProfileId: string | null;
  applicabilityCohort: NidhiCompanyCohort | null;
  branchOpen: boolean;
  openAccountingPeriod: boolean;
  uploadedEvidenceCount: number;
  expectedEvidenceCount: number;
  factsDigest: string;
  facts: WP29EvaluationFacts;
  clauseResults: WP29ClauseResult[];
};

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableJson(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}

function sha256Hex(value: unknown): string {
  return createHash('sha256').update(typeof value === 'string' ? value : stableJson(value)).digest('hex');
}

function asIsoDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const str = String(value).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(str) ? str.slice(0, 10) : null;
}

function asMoneyString(value: Prisma.Decimal | number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Prisma.Decimal) return value.toFixed(2);
  const str = String(value).trim();
  return str.length > 0 ? str : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function ageYearsOnDate(dob: Date | null | undefined, onDate: string): number | null {
  if (!dob) return null;
  const ref = new Date(`${onDate}T00:00:00.000Z`);
  let age = ref.getUTCFullYear() - dob.getUTCFullYear();
  const m = ref.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && ref.getUTCDate() < dob.getUTCDate())) {
    age -= 1;
  }
  return age;
}

function extractPayloadDepositKind(
  payload: Record<string, unknown>,
  accountKind: string | null | undefined,
): 'FD' | 'RD' | 'SAVINGS' | null {
  const raw = (asString(payload.kind) ?? asString(payload.depositKind) ?? accountKind ?? '').toUpperCase();
  if (raw === 'FD' || raw === 'RD' || raw === 'SAVINGS') return raw;
  return null;
}

function inferCollateralClass(
  payload: Record<string, unknown>,
  securedLoanClass?: string | null,
): string | null {
  const raw = asString(payload.collateralClass) ?? securedLoanClass ?? null;
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (upper === 'FD' || upper === 'FD_LIEN') return 'FD_LIEN';
  return upper;
}

export async function evaluateStatutoryComplianceInTx(
  db: DbLike,
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'> & { userId?: string },
  input: EvaluateStatutoryComplianceInput,
): Promise<StatutoryComplianceEvaluation> {
  const now = new Date();
  const businessDate = input.businessDate ?? formatBusinessDate(now);
  const targetPayload = input.targetPayload ?? {};
  const paymentQuote = input.targetKind === 'loanV2BankPayment' && targetPayload.quote && typeof targetPayload.quote === 'object'
    ? targetPayload.quote as Record<string, unknown> : null;
  const payloadValueDate = asString(targetPayload.valueDate) ?? asString(targetPayload.openedOn) ?? asString(targetPayload.startDate) ??
    asString(paymentQuote?.businessDate) ?? (input.targetKind === 'loanV2BankReturn' ? asString(targetPayload.businessDate) : null);
  const valueDate = input.valueDate ?? payloadValueDate ?? businessDate;
  const valDateObj = new Date(`${valueDate}T00:00:00.000Z`);
  const bizDateObj = new Date(`${businessDate}T00:00:00.000Z`);
  const existingObligation = input.existingObligation ?? existingObligationCommands.has(input.command);

  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE };
  const branchScope = { ...scope, branchId: actor.branchId };
  const evidenceIdsInput = input.evidenceArtifactIds ?? [];

  const [
    effectiveContext,
    statutoryInputsMatching,
    approvedCalendars,
    shareTerms,
    depositLimits,
    branch,
    openPeriod,
    openTeller,
    operatingStatusSetting,
    activeMemberCount,
    depositLiabilityAgg,
    totalLoanAgg,
    propertyLoans,
    recentLedgerDays,
    uploadedEvidence,
  ] = await Promise.all([
    resolveEffectivePolicyContextInTx(db, scope, { valueDate, knowledgeAt: now, ...(bankSession() ? {mode:'PROFESSIONAL' as const} : {}) }),
    db.nidhiStatutoryInput.findMany({
      where: {
        ...scope,
        approvedAt: { not: null },
        reviewStatus: { notIn: ['SUPERSEDED', 'LEGACY_IMPORTED', 'RETURNED', 'REJECTED'] },
        effectiveFrom: { lte: valDateObj },
        effectiveTo: { gt: valDateObj },
      },
      orderBy: [{ revisionNumber: 'desc' }, { asOfDate: 'desc' }, { createdAt: 'desc' }],
      include: { reserveInvestments: true },
      take: 2,
    }),
    db.nidhiWorkingDayCalendar.findMany({
      where: {
        ...scope,
        status: 'APPROVED',
        effectiveFrom: { lte: valDateObj },
      },
      orderBy: [{ yearMonth: 'desc' }, { calendarVersion: 'desc' }],
      take: 24,
    }),
    db.nidhiShareTerms.findFirst({
      where: {
        ...branchScope,
        approvedAt: { not: null },
        AND: [
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: valDateObj } }] },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gte: valDateObj } }] },
        ],
      },
      orderBy: [{ revisionNumber: 'desc' }, { approvedAt: 'desc' }],
    }),
    db.nidhiDepositLimits.findFirst({
      where: { ...scope, approvedAt: { not: null } },
      orderBy: { approvedAt: 'desc' },
    }),
    db.branch.findFirst({
      where: { id: actor.branchId, tenantId: actor.tenantId, status: 'active', deletedAt: null },
      select: { id: true, name: true, code: true },
    }),
    db.accountingPeriod.findFirst({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, status: 'open' },
      orderBy: { periodFrom: 'desc' },
      select: { id: true, periodKey: true },
    }),
    db.nidhiTellerSession.findFirst({
      where: { ...branchScope, status: 'OPEN', businessDate: bizDateObj },
      orderBy: { openedAt: 'desc' },
      select: { id: true, businessDate: true },
    }),
    db.appSetting.findFirst({
      where: { tenantId: actor.tenantId, key: 'nidhi_company_operating_status' },
      select: { value: true },
    }),
    db.nidhiMemberProfile.count({
      where: { ...scope, membershipStatus: 'approved' },
    }),
    db.nidhiDepositAccount.aggregate({
      where: {
        ...scope,
        approvedAt: { not: null },
        status: { notIn: ['closed', 'cancelled', 'rejected', 'CLOSED', 'CANCELLED', 'REJECTED'] },
      },
      _sum: { contractedAmount: true },
    }),
    db.loan.aggregate({
      where: {
        ...scope,
        deletedAt: null,
        status: { in: ['sanctioned', 'active', 'overdue', 'npa'] },
      },
      _sum: { principal: true },
    }),
    db.nidhiSecuredLoan.findMany({
      where: { ...scope, collateralClass: 'PROPERTY', collateralReleaseStatus: { not: 'RELEASED' } },
      select: { loanId: true },
    }),
    db.nidhiLedgerDay.findMany({
      where: { ...branchScope, held: false },
      orderBy: { businessDate: 'desc' },
      take: 120,
      select: { businessDate: true },
    }),
    evidenceIdsInput.length > 0
      ? db.nidhiEncryptedEvidence.findMany({
        where: { ...branchScope, id: { in: evidenceIdsInput } },
        select: { id: true, category: true, checksumSha256: true, legalHold: true, sizeBytes: true },
      })
      : Promise.resolve([]),
  ]);

  const activePolicy = effectiveContext.policy;
  const activeBundle = effectiveContext.bundle;
  const applicabilityProfile = effectiveContext.applicabilityProfile
    ? await db.nidhiCompanyApplicabilityProfile.findFirst({
        where: { id: effectiveContext.applicabilityProfile.id, ...scope },
      })
    : null;

  const propertyLoanIds = propertyLoans.map((p) => p.loanId);
  const propertyLoanAgg = propertyLoanIds.length > 0
    ? await db.loan.aggregate({
      where: {
        id: { in: propertyLoanIds },
        ...scope,
        deletedAt: null,
        status: { in: ['sanctioned', 'active', 'overdue', 'npa'] },
      },
      _sum: { principal: true },
    })
    : null;

  // Subject entity lookup
  const accountIdRef = asString(targetPayload.accountId) ?? asString(targetPayload.depositAccountId);
  const settlementIdRef = asString(targetPayload.settlementId);
  const shareAppIdRef = asString(targetPayload.applicationId);
  const loanIdRef = asString(targetPayload.loanId);
  const productVersionIdRef = asString(targetPayload.productVersionId);
  const explicitMemberRef =
    asString(targetPayload.memberId) ??
    asString(targetPayload.memberProfileId) ??
    asString(targetPayload.customerId);

  const [depositAccount, settlementRow, shareAppRow, loanRow, productVersionRow] = await Promise.all([
    accountIdRef || (!loanIdRef && !explicitMemberRef && input.subjectRef)
      ? db.nidhiDepositAccount.findFirst({
        where: {
          ...branchScope,
          OR: [
            ...(accountIdRef ? [{ id: accountIdRef }] : []),
            { id: input.subjectRef },
            { accountNumber: input.subjectRef },
          ],
        },
        include: {
          productVersion: true,
          jointHolders: { select: { id: true, memberProfileId: true } },
        },
      })
      : Promise.resolve(null),
    settlementIdRef
      ? db.nidhiDepositSettlement.findFirst({
        where: { ...branchScope, id: settlementIdRef },
        include: {
          account: { select: { id: true, memberProfileId: true, kind: true, annualRate: true, tenureMonths: true } },
          deathClaim: { select: { status: true, makerId: true, checkerId: true, reviewedAt: true } },
        },
      })
      : Promise.resolve(null),
    shareAppIdRef
      ? db.nidhiShareApplication.findFirst({
        where: { ...branchScope, id: shareAppIdRef },
        select: { id: true, memberProfileId: true },
      })
      : Promise.resolve(null),
    loanIdRef || ['fundSecuredLoan', 'recoverLoan', 'repayLoan'].includes(input.command)
      ? db.loan.findFirst({
        where: {
          ...branchScope,
          deletedAt: null,
          OR: [...(loanIdRef ? [{ id: loanIdRef }] : []), { id: input.subjectRef }, { loanCode: input.subjectRef }],
        },
      })
      : Promise.resolve(null),
    productVersionIdRef
      ? db.nidhiDepositProductVersion.findFirst({
        where: { ...branchScope, id: productVersionIdRef },
        include: { product: { select: { kind: true } } },
      })
      : Promise.resolve(null),
  ]);

  const securedLoanRow = loanRow
    ? await db.nidhiSecuredLoan.findFirst({
      where: { ...branchScope, loanId: loanRow.id },
      include: { lendingTerms: true },
    })
    : null;

  const memberLookupRef =
    explicitMemberRef ??
    depositAccount?.memberProfileId ??
    settlementRow?.account.memberProfileId ??
    shareAppRow?.memberProfileId ??
    securedLoanRow?.memberProfileId ??
    loanRow?.customerId ??
    (input.command === 'admitMember' || input.command === 'verifyNominees' || input.command === 'exitMembership' ||
      input.command === 'allotShares' || input.command === 'transferShares' || input.command === 'openDeposit' ||
      input.command === 'sanctionSecuredLoan'
      ? input.subjectRef
      : null);

  const memberRow = memberLookupRef
    ? await db.nidhiMemberProfile.findFirst({
      where: {
        ...branchScope,
        OR: [{ id: memberLookupRef }, { customerId: memberLookupRef }, { memberNumber: memberLookupRef }],
      },
      include: {
        customer: { select: { id: true, kycStatus: true, status: true, businessType: true, pan: true } },
      },
    })
    : null;

  const collateralClass = inferCollateralClass(targetPayload, securedLoanRow?.collateralClass);
  const collateralId = asString(targetPayload.collateralId) ?? securedLoanRow?.collateralId ?? null;
  const packet = memberRow && collateralId && (collateralClass === 'GOLD' || collateralClass === 'PROPERTY') &&
    (input.command === 'sanctionSecuredLoan' || input.command === 'fundSecuredLoan')
    ? await readLoanSecurity(db, branchScope, { collateralId, collateralClass, customerId: memberRow.customerId },
      valDateObj, input.command === 'fundSecuredLoan' ? loanRow?.id : undefined) : null;

  const [
    memberPaidShares,
    memberActiveDeposits,
    memberActiveLoansAgg,
    memberDefaultLoansCount,
    lendingTermsRow,
    collateralCustodySetting,
    goldRow,
    propRow,
    fdCollateralRow,
  ] = await Promise.all([
    memberRow
      ? nidhiMemberShareCount(
        db as Prisma.TransactionClient,
        { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId, userId: actor.userId ?? 'system', role: 'admin' },
        memberRow.id,
      )
      : Promise.resolve(null),
    memberRow
      ? db.nidhiDepositAccount.count({
        where: { ...branchScope, memberProfileId: memberRow.id, status: { in: ['active', 'open', 'funded', 'ACTIVE', 'OPEN', 'FUNDED'] } },
      })
      : Promise.resolve(0),
    memberRow
      ? db.loan.aggregate({
        where: {
          ...branchScope,
          customerId: memberRow.customerId,
          deletedAt: null,
          status: { in: ['sanctioned', 'active', 'overdue', 'npa'] },
        },
        _sum: { principal: true },
      })
      : Promise.resolve(null),
    memberRow
      ? db.loan.count({
        where: {
          ...branchScope,
          customerId: memberRow.customerId,
          deletedAt: null,
          OR: [{ status: { in: ['overdue', 'npa', 'written_off'] } }, { npaDaysOverdue: { gt: 0 } }],
        },
      })
      : Promise.resolve(0),
    collateralClass
      ? db.nidhiLendingPolicyTerms.findFirst({
        where: { ...scope, collateralClass, approvedAt: { not: null } },
        orderBy: { approvedAt: 'desc' },
      })
      : Promise.resolve(null),
    collateralId
      ? db.appSetting.findFirst({
        where: { tenantId: actor.tenantId, group: 'nidhi_collateral_custody', key: 'nidhi_custody:' + (packet?.record.barcode ?? collateralId) },
        select: { value: true },
      })
      : Promise.resolve(null),
    collateralClass === 'GOLD' && collateralId
      ? db.goldLoanCollateral.findFirst({
        where: { tenantId: actor.tenantId, branchId: actor.branchId, id: collateralId },
        select: { id: true, assessedValue: true, releaseStatus: true, storageLocation: true, valuerName: true },
      })
      : Promise.resolve(null),
    collateralClass === 'PROPERTY' && collateralId
      ? db.propertyCollateral.findFirst({
        where: { tenantId: actor.tenantId, branchId: actor.branchId, id: collateralId },
        select: { id: true, marketValue: true, mortgageStatus: true, registrationNo: true, titleDeedPath: true },
      })
      : Promise.resolve(null),
    collateralClass === 'FD_LIEN' && collateralId
      ? db.nidhiDepositAccount.findFirst({
        where: { ...branchScope, id: collateralId, kind: 'FD' },
        select: {
          id: true,
          status: true,
          memberProfileId: true,
          contractedAmount: true,
          maturityDate: true,
          reservations: {
            where: {
              ...branchScope,
              releasedAt: null,
              ...(loanRow ? { referenceId: { not: loanRow.id } } : {}),
            },
            select: { id: true },
            take: 1,
          },
        },
      })
      : Promise.resolve(null),
  ]);

  let collateralParsed: { custodyVerified?: boolean; discrepancyFlagged?: boolean; marketValue?: string } | null = null;
  if (collateralCustodySetting?.value) {
    try {
      collateralParsed = JSON.parse(collateralCustodySetting.value);
    } catch {
      collateralParsed = null;
    }
  }

  const latestStatutory = statutoryInputsMatching[0] ?? null;
  const ambiguousStatutory =
    statutoryInputsMatching.length > 1 &&
    (statutoryInputsMatching[0].revisionNumber === statutoryInputsMatching[1].revisionNumber ||
      statutoryInputsMatching[1].asOfDate > statutoryInputsMatching[0].asOfDate);

  // Extract governanceRecordsJson structured metadata from company applicability profile
  const govMeta = (applicabilityProfile?.governanceRecordsJson ?? {}) as Record<string, unknown>;
  const calCandidates = approvedCalendars.map((c) => ({
    id: c.id,
    yearMonth: c.yearMonth,
    calendarVersion: c.calendarVersion,
    lastWorkingDay: asIsoDate(c.lastWorkingDay) ?? '',
    workingDays: Array.isArray(c.workingDaysJson) ? c.workingDaysJson.map(String) : [],
    rationale: c.rationale,
    effectiveFrom: asIsoDate(c.effectiveFrom) ?? '',
    effectiveTo: asIsoDate(c.effectiveTo),
    approvedAt: c.approvedAt?.toISOString() ?? null,
  }));
  const calResolution =
    approvedCalendars.length > 0 ? deriveRule14ReferenceFromCalendars(valueDate, calCandidates) : null;
  const approvedWorkingDays =
    approvedCalendars.length > 0
      ? calResolution?.referenceDateIso
        ? [calResolution.referenceDateIso]
        : []
      : Array.isArray(govMeta.approvedWorkingDays)
        ? govMeta.approvedWorkingDays.map(String)
        : recentLedgerDays.map((d) => asIsoDate(d.businessDate)).filter((d): d is string => Boolean(d));

  const ledgerRefDepositSnapshot = calResolution?.referenceDateIso
    ? await computeCompanyDepositsAsOfDateInTx(db, actor.tenantId, calResolution.referenceDateIso)
    : null;

  const parsedOperatingSettingStatus = (() => {
    if (!operatingStatusSetting?.value) return null;
    try {
      const parsed = JSON.parse(operatingStatusSetting.value) as { status?: string };
      return parsed.status ?? operatingStatusSetting.value;
    } catch {
      return operatingStatusSetting.value;
    }
  })();

  const resolvedOperatingStatus =
    parsedOperatingSettingStatus === 'SUSPENDED' || applicabilityProfile?.operatingStatus === 'SUSPENDED'
      ? 'SUSPENDED'
      : parsedOperatingSettingStatus === 'RESTRICTED_SERVICING_ONLY' ||
        applicabilityProfile?.operatingStatus === 'RESTRICTED_SERVICING_ONLY'
        ? 'RESTRICTED_SERVICING_ONLY'
        : applicabilityProfile?.operatingStatus ?? parsedOperatingSettingStatus ?? null;

  const profileNofPaise =
    applicabilityProfile?.auditedPaidUpCapital && applicabilityProfile?.auditedFreeReserves
      ? computeNofBreakdownPaise({
        paidUpEquityShareCapital: applicabilityProfile.auditedPaidUpCapital.toFixed(2),
        auditedFreeReserves: applicabilityProfile.auditedFreeReserves.toFixed(2),
        accumulatedLosses: (applicabilityProfile.accumulatedLosses ?? new Prisma.Decimal(0)).toFixed(2),
        intangibleAssets: (applicabilityProfile.intangibleAssets ?? new Prisma.Decimal(0)).toFixed(2),
      }).netOwnedFundsPaise
      : null;

  const statutoryNofBreakdown =
    latestStatutory && latestStatutory.auditedHistoryStatus !== 'UNAVAILABLE_NEW_COMPANY'
      ? latestStatutory.auditedFreeReserves != null
        ? computeNofBreakdownPaise({
          paidUpEquityShareCapital: latestStatutory.paidUpEquityShareCapital.toFixed(2),
          auditedFreeReserves: latestStatutory.auditedFreeReserves.toFixed(2),
          accumulatedLosses: (latestStatutory.accumulatedLosses ?? new Prisma.Decimal(0)).toFixed(2),
          intangibleAssets: (latestStatutory.intangibleAssets ?? new Prisma.Decimal(0)).toFixed(2),
          excludedCapital: (latestStatutory.excludedCapital ?? new Prisma.Decimal(0)).toFixed(2),
        })
        : null
      : null;

  const statutoryUnavailableNewEntity = latestStatutory?.auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY';
  const nofMismatch = Boolean(
    profileNofPaise !== null &&
    statutoryNofBreakdown !== null &&
    profileNofPaise !== statutoryNofBreakdown.netOwnedFundsPaise,
  );

  const extRateFromIso = asIsoDate(applicabilityProfile?.externalRateEffectiveFrom);
  const extRateToIso = asIsoDate(applicabilityProfile?.externalRateEffectiveTo);
  const externalRateWithinWindow =
    (!extRateFromIso || extRateFromIso <= valueDate) && (!extRateToIso || valueDate <= extRateToIso);

  const reserveEvalFromSchedule =
    latestStatutory && latestStatutory.reserveInvestments.length > 0
      ? evaluateReserveInvestmentSchedule({
        items: latestStatutory.reserveInvestments.map((it) => ({
          id: it.id,
          institutionName: it.institutionName,
          instrumentType: it.instrumentType as 'FD_SCHEDULED_BANK' | 'POST_OFFICE_DEPOSIT' | 'GSEC_TREASURY' | 'OTHER',
          instrumentRef: it.instrumentRef,
          ownerEntityName: it.ownerEntityName,
          principalAmount: it.principalAmount.toFixed(2),
          valuationDate: asIsoDate(it.valuationDate) ?? '',
          maturityDate: asIsoDate(it.maturityDate),
          encumbranceStatus: it.encumbranceStatus as 'UNENCUMBERED' | 'PLEDGED' | 'ENCUMBERED' | 'UNKNOWN',
          evidenceArtifactId: it.evidenceArtifactId,
        })),
        companyLegalName: applicabilityProfile?.legalName ?? null,
        referenceDateIso: calResolution?.referenceDateIso ?? asIsoDate(latestStatutory.approvedReserveReferenceDate),
        evaluationDateIso: valueDate,
      })
      : null;

  // Compute remaining FD maturity months when FD_LIEN collateral is pledged
  let fdRemainingMonths: number | null = asNumber(targetPayload.fdRemainingMaturityMonths);
  if (fdRemainingMonths === null && fdCollateralRow?.maturityDate) {
    const msDiff = fdCollateralRow.maturityDate.getTime() - valDateObj.getTime();
    const v2Loan = targetPayload.v2 !== undefined || Boolean(securedLoanRow?.schemeVersionId);
    fdRemainingMonths = v2Loan ? wholeCalendarMonthsBetween(valueDate, fdCollateralRow.maturityDate.toISOString().slice(0, 10))
      : Math.max(0, Math.floor(msDiff / (30 * 86_400_000)));
  }

  const depositKind = extractPayloadDepositKind(targetPayload, depositAccount?.kind ?? productVersionRow?.product.kind ?? settlementRow?.account.kind);
  const requestedAmountStr =
    asMoneyString(targetPayload.amount as string | undefined) ??
    asMoneyString(targetPayload.contractedAmount as string | undefined) ??
    asMoneyString(targetPayload.requestedPrincipal as string | undefined) ??
    asMoneyString(targetPayload.principal as string | undefined) ??
    (depositAccount ? asMoneyString(depositAccount.contractedAmount) : null) ??
    (loanRow ? asMoneyString(loanRow.principal) : null);

  const collateralValStr =
    packet?.valuation.grossMarketValue.toFixed(2) ??
    asMoneyString(goldRow?.assessedValue) ??
    asMoneyString(propRow?.marketValue) ??
    asMoneyString(fdCollateralRow?.contractedAmount) ??
    asString(targetPayload.collateralValue) ??
    collateralParsed?.marketValue ??
    null;

  const baseCompanyFacts: WP29EvaluationFacts['company'] = {
    profileId: applicabilityProfile?.id ?? null,
    legalName: applicabilityProfile?.legalName ?? null,
    incorporationDate: asIsoDate(applicabilityProfile?.incorporationDate),
    cohort: (applicabilityProfile?.cohort as NidhiCompanyCohort | undefined) ?? resolveCohortFromIncorporationDate(asIsoDate(applicabilityProfile?.incorporationDate)),
    declarationStatus: applicabilityProfile?.declarationStatus ?? null,
    gazetteReference: applicabilityProfile?.gazetteReference ?? null,
    commencementVerified: applicabilityProfile?.commencementStatus
      ? applicabilityProfile.commencementStatus === 'YES'
      : Boolean(applicabilityProfile?.commencementVerified),
    fitAndProperVerified: applicabilityProfile?.fitAndProperStatus
      ? applicabilityProfile.fitAndProperStatus === 'YES'
      : Boolean(applicabilityProfile?.fitAndProperVerified),
    ndh4FiledWithinWindow: applicabilityProfile ? Boolean(applicabilityProfile.ndh4FilingRef && applicabilityProfile.ndh4FiledAt) : null,
    isPublicCompany: govMeta.isPublicCompany !== false,
    hasPreferenceShares: Boolean(govMeta.hasPreferenceShares),
    operatingStatus: resolvedOperatingStatus,
    reviewedServicingAuthorized: govMeta.reviewedServicingAuthorized !== false && Boolean(activePolicy),
    registeredState: applicabilityProfile?.registeredState ?? null,
    registeredDistrict: applicabilityProfile?.registeredDistrict ?? null,
    threeConsecutiveProfitYears: applicabilityProfile?.threeProfitYearsStatus
      ? applicabilityProfile.threeProfitYearsStatus === 'YES'
      : Boolean(applicabilityProfile?.threeConsecutiveProfitYears),
    activeMemberCount,
    auditedPaidUpCapital:
      statutoryUnavailableNewEntity || ambiguousStatutory || nofMismatch
        ? null
        : statutoryNofBreakdown?.paidUpFormatted ??
        asMoneyString(applicabilityProfile?.auditedPaidUpCapital ?? latestStatutory?.paidUpEquityShareCapital),
    auditedFreeReserves:
      statutoryUnavailableNewEntity || ambiguousStatutory || nofMismatch
        ? null
        : statutoryNofBreakdown?.reservesFormatted ?? asMoneyString(applicabilityProfile?.auditedFreeReserves),
    accumulatedLosses:
      statutoryUnavailableNewEntity || ambiguousStatutory || nofMismatch
        ? null
        : statutoryNofBreakdown?.lossesFormatted ?? asMoneyString(applicabilityProfile?.accumulatedLosses ?? '0.00'),
    intangibleAssets:
      statutoryUnavailableNewEntity || ambiguousStatutory || nofMismatch
        ? null
        : statutoryNofBreakdown?.intangiblesFormatted ?? asMoneyString(applicabilityProfile?.intangibleAssets ?? '0.00'),
    auditedDepositTotal: asMoneyString(latestStatutory?.auditedDepositTotal ?? applicabilityProfile?.auditedDepositTotal),
    auditedStatementDate: asIsoDate(latestStatutory?.statementPeriodTo ?? applicabilityProfile?.auditedStatementDate ?? latestStatutory?.asOfDate),
    currentDepositsOutstanding: asMoneyString(depositLiabilityAgg._sum.contractedAmount ?? '0.00'),
    companyDepositCap: asMoneyString(depositLimits?.maximumDepositLiability),
    highestOfferedDepositRatePct: asMoneyString(applicabilityProfile?.highestOfferedDepositRatePct ?? depositLimits?.maximumRate),
    externalDepositRateCapPct: asMoneyString(applicabilityProfile?.externalDepositRateCapPct),
    externalRateSourceReviewed: Boolean(
      applicabilityProfile?.externalRateSourceRef &&
      applicabilityProfile?.externalDepositRateCapPct &&
      externalRateWithinWindow,
    ),
    savingsBenchmarkRatePct: asMoneyString(applicabilityProfile?.savingsBenchmarkRatePct),
    approvedWorkingDays: approvedWorkingDays.length > 0 ? approvedWorkingDays : null,
    historicalDepositsByDate:
      govMeta.historicalDepositsByDate && typeof govMeta.historicalDepositsByDate === 'object'
        ? Object.fromEntries(Object.entries(govMeta.historicalDepositsByDate as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
        : ledgerRefDepositSnapshot && ledgerRefDepositSnapshot.complete && calResolution?.referenceDateIso
          ? { [calResolution.referenceDateIso]: ledgerRefDepositSnapshot.totalDepositsFormatted }
          : null,
    eligibleUnencumberedReserve: reserveEvalFromSchedule
      ? reserveEvalFromSchedule.includedTotalFormatted
      : asMoneyString(latestStatutory?.eligibleUnencumberedReserve ?? (govMeta.eligibleUnencumberedReserve as string | undefined)),
    reserveExcludesEncumbered: govMeta.reserveExcludesEncumbered !== false,
    temporaryWithdrawalApprovedUntil: asString(govMeta.temporaryWithdrawalApprovedUntil),
    fieldCollectionPermitted: Boolean(applicabilityProfile?.fieldCollectionPermitted),
    propertyLoanPortfolioOutstanding: asMoneyString(propertyLoanAgg?._sum.principal ?? '0.00'),
    totalLoanPortfolioOutstanding: asMoneyString(totalLoanAgg._sum.principal ?? '0.00'),
    approvedActiveBranchesSameDistrict: asNumber(govMeta.approvedActiveBranchesSameDistrict) ?? 1,
    exactTierEqualitySignedInterpretation: Boolean(govMeta.exactTierEqualitySignedInterpretation),
    priorYearDividendPct: asMoneyString(applicabilityProfile?.priorYearDividendPct),
    distributableProfit: asMoneyString(govMeta.distributableProfit as string | undefined),
    directorAuditorCompliant: typeof govMeta.directorAuditorCompliant === 'boolean' ? govMeta.directorAuditorCompliant : (applicabilityProfile ? true : null),
    activeEnforcementHold: Boolean(govMeta.activeEnforcementHold),
    statutoryFilingsUpToDate: typeof govMeta.statutoryFilingsUpToDate === 'boolean' ? govMeta.statutoryFilingsUpToDate : Boolean(applicabilityProfile),
  };

  // Fallback historical deposit snapshot if latestStatutory exists without explicit map
  if (!baseCompanyFacts.historicalDepositsByDate && latestStatutory) {
    const refDate = asIsoDate(latestStatutory.approvedReserveReferenceDate);
    if (refDate && latestStatutory.eligibleUnencumberedReserve.gt(0) && applicabilityProfile?.auditedDepositTotal) {
      baseCompanyFacts.historicalDepositsByDate = { [refDate]: asMoneyString(applicabilityProfile.auditedDepositTotal) ?? '0.00' };
    }
  }

  const targetShareTermsId = asString(targetPayload.termsId) ?? (input.command === 'approveShareTerms' ? input.subjectRef : null);
  const proposedTermsRow = targetShareTermsId
    ? await db.nidhiShareTerms.findFirst({ where: { ...branchScope, id: targetShareTermsId } })
    : null;
  const effectiveShareTerms = proposedTermsRow ?? shareTerms;

  const reqMinShares =
    input.command === 'admitMember'
      ? (effectiveShareTerms?.minimumAdmissionShares ?? 0)
      : depositKind === 'SAVINGS'
        ? (effectiveShareTerms?.minimumSavingsShares ?? 1)
        : depositKind === 'RD'
          ? (effectiveShareTerms?.minimumRdShares ?? 1)
          : (effectiveShareTerms?.minimumFdShares ?? 10);

  const jointHoldersCount = depositAccount?.jointHolders.length ?? 0;
  let dividendInput: WP29EvaluationFacts['subject']['dividendInput'];
  let dividendSettlementVerified = false;
  if (input.command === 'payDividend') {
    if (input.targetKind === 'declareDividend') {
      const terms = dividendDeclarationSchema.pick({ fyCode: true, recordDate: true, businessDate: true,
        dividendRatePct: true, statutoryCapPct: true, distributableProfit: true, faceValue: true }).safeParse({
        fyCode: targetPayload.fyCode, recordDate: targetPayload.recordDate, businessDate: targetPayload.businessDate,
        dividendRatePct: targetPayload.dividendRatePct, statutoryCapPct: targetPayload.statutoryCapPct,
        distributableProfit: targetPayload.distributableProfit, faceValue: targetPayload.faceValue,
      });
      if (terms.success) {
        try {
          const quote = await computeNidhiDividendEntitlements(db, scope, terms.data);
          dividendInput = { cumulativeFiscalRatePct: quote.cumulativeFiscalRatePct,
            distributableProfitAvailable: quote.distributableProfitAvailable, proposedDividendAmount: quote.totalGross };
        } catch (error) {
          if (!(error instanceof Error) || !error.message.startsWith('NIDHI_')) throw error;
          // Missing or conflicting trusted inputs leave the clause on hold.
        }
      }
    } else if (['approvePayoutBatch', 'confirmPayoutAttempt', 'recordPayoutOutcome'].includes(input.targetKind ?? '')) {
      const batchId = input.targetKind === 'approvePayoutBatch' ? asString(targetPayload.batchId) : null;
      const attemptId = input.targetKind !== 'approvePayoutBatch' ? asString(targetPayload.attemptId) : null;
      if (batchId || attemptId) {
        const attempts = await db.nidhiPayoutAttempt.findMany({ where: { ...branchScope,
          ...(batchId ? { batchId } : { id: attemptId! }), batch: { payoutType: 'DIVIDEND' }, obligation: { sourceType: 'DIVIDEND' } },
          select: { obligation: { select: { contractVersionId: true, memberProfileId: true, grossAmount: true } } } });
        if (attempts.length) {
          const declarations = await db.nidhiDividendDeclaration.findMany({ where: { ...branchScope,
            id: { in: attempts.map(({ obligation }) => obligation.contractVersionId) }, status: 'DECLARED', declarationEvent: { is: { reversal: { is: null } } } },
            select: { id: true, entitlements: true } });
          dividendSettlementVerified = attempts.every(({ obligation }) => {
            const declaration = declarations.find((row) => row.id === obligation.contractVersionId);
            return Array.isArray(declaration?.entitlements) && declaration.entitlements.some((row) => {
              if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
              return row.memberProfileId === obligation.memberProfileId && row.grossAmount === obligation.grossAmount.toFixed(2);
            });
          });
        }
      }
    }
  }
  const evaluatesShareRestriction = input.command === 'transferShares' || input.command === 'exitMembership';
  let hasEntityObligations = false;
  let rule84Baseline: number | null = null;
  let rule84Outbound: number | null = null;
  if (evaluatesShareRestriction) {
    const identity = memberRow ? await readShareRestrictionIdentity(db, scope, memberRow.customerId, memberRow.customer.pan) : null;
    if (!identity || identity.profiles.length !== 1) {
      // Unknown or ambiguous identity must hold until company registry reconciliation.
      hasEntityObligations = true;
    } else {
      const [deposits, savings, loans] = await Promise.all([
        db.nidhiDepositAccount.findMany({
          where: { ...scope, memberProfileId: { in: identity.profileIds }, status: { notIn: ['closed', 'cancelled', 'rejected', 'CLOSED', 'CANCELLED', 'REJECTED'] } },
          select: { id: true, kind: true, shareTermsId: true },
        }),
        db.nidhiSavingsAccount.findMany({
          where: { ...scope, memberProfileId: { in: identity.profileIds }, status: { not: 'CLOSED' } },
          select: { id: true },
        }),
        db.loan.findMany({
          where: { ...scope, customerId: { in: identity.customerIds }, status: { notIn: ['closed', 'rejected', 'cancelled'] } },
          select: { id: true },
        }),
      ]);
      hasEntityObligations = deposits.length > 0 || savings.length > 0 || loans.length > 0;
      if (hasEntityObligations && memberPaidShares !== null) {
        const capacity = await evaluateEntityRule84TransferCapacityInTx(db, scope, {
          profileIds: identity.profileIds,
          customerIds: identity.customerIds,
          holding: memberPaidShares,
          proposed: asNumber(targetPayload.shares ?? targetPayload.shareCount) ?? 0,
          activeDeposits: deposits,
          activeSavings: savings,
          activeLoans: loans,
        });
        rule84Baseline = capacity.tightestBaseline;
        rule84Outbound = capacity.tightestOutbound;
      }
    }
  }
  const allArtifactsCleanAndVerified = uploadedEvidence.length === evidenceIdsInput.length &&
    uploadedEvidence.every((ev) => ev.sizeBytes > 0 && Boolean(ev.checksumSha256));

  const admissionSharePending =
    memberRow && memberRow.membershipStatus === 'verification_pending' && input.command === 'allotShares'
      ? Boolean(
        await db.nidhiOnboardingCase.findFirst({
          where: {
            ...branchScope,
            memberId: memberRow.id,
            stage: { in: ['SHARE_SUBSCRIPTION_PENDING', 'SHARE_PAYMENT_PENDING', 'SHARE_ALLOTMENT_PENDING'] },
          },
          select: { id: true },
        }),
      )
      : false;

  const manual=bankSession();
  const premature=manual && settlementRow?.settlementType==='PREMATURE_CLOSURE' ? settlementRow : null;
  let verifiedClosureOverrides:string[]|undefined;
  if (manual && premature && input.command==='closeDeposit') {
    const snapshot=await db.auditLog.findFirstOrThrow({where:{tenantId:actor.tenantId,
      action:'nidhi_closure_quote_snapshot',entityType:'nidhi_deposit_settlement',entityId:premature.id},select:{newValue:true}});
    const quote=z.object({appType:z.literal(actor.appType),branchId:z.literal(actor.branchId),
      manualReleaseId:z.literal(manual.releaseId),quoteHash:z.literal(premature.quoteHash),
      overrides:z.array(z.object({id:z.string(),liveTransactionEligible:z.literal(true)}))})
      .parse(JSON.parse(snapshot.newValue??'null'));
    if (quote.overrides.length) {
      verifiedClosureOverrides=quote.overrides.map(row=>row.id);
      await requireLiveInstruments(db,verifiedClosureOverrides);
    }
  }
  let verifiedLoanRateSlabOverrideId: string | null | undefined;
  if (input.command === 'sanctionSecuredLoan') {
    const v2Payload = targetPayload.v2 as { schemeVersionId?: string } | undefined;
    const schemeId = typeof v2Payload?.schemeVersionId === 'string' ? v2Payload.schemeVersionId : null;
    if (schemeId) {
      const schemeRow = await db.nidhiLoanSchemeVersion.findFirst({
        where: { ...branchScope, id: schemeId },
        select: { id: true, calculationTermsJson: true },
      });
      const calcTerms = schemeRow?.calculationTermsJson && typeof schemeRow.calculationTermsJson === 'object'
        ? (schemeRow.calculationTermsJson as { rateSlabs?: unknown })
        : null;
      const parsedSlabs = calcTerms?.rateSlabs ? loanRateSlabChartSchema.safeParse(calcTerms.rateSlabs) : null;
      if (parsedSlabs?.success && parsedSlabs.data.policyMode === 'CLIENT_CUSTOM_SLAB') {
        const isInternalSynthetic = Boolean(
          applicabilityProfile?.isSyntheticTraining &&
            applicabilityProfile.approvedAt &&
            applicabilityProfile.checkerId &&
            applicabilityProfile.checkerId !== applicabilityProfile.makerId &&
            localProductScope(actor),
        );
        if (isInternalSynthetic) {
          verifiedLoanRateSlabOverrideId = INTERNAL_PRODUCT_MODE;
        } else {
          const res = await resolveLoanRateSlabOverrideInTx(
            db,
            {
              tenantId: actor.tenantId,
              appType: actor.appType,
              branchId: actor.branchId,
              productCategory: 'LOAN',
              productId: schemeRow!.id,
              policyVersionId: activePolicy?.id ?? null,
            },
            valueDate,
            parsedSlabs.data,
          );
          if (res.eligible && res.overrideId) {
            verifiedLoanRateSlabOverrideId = res.overrideId;
          }
        }
      }
    }
  }
  const baseSubjectFacts: WP29EvaluationFacts['subject'] = {
    dividendInput,
    dividendSettlementVerified,
    memberPresent: Boolean(memberRow),
    memberStatus: memberRow?.membershipStatus ?? null,
    admissionSharePending,
    kycStatus: memberRow?.customer.kycStatus ?? null,
    applicantType: asString(targetPayload.applicantType) ?? (memberRow?.customer.businessType === 'minor' ? 'minor' : 'individual'),
    ageYears: ageYearsOnDate(memberRow?.dateOfBirth, valueDate) ?? asNumber(targetPayload.ageYears),
    guardianMemberVerified: Boolean(targetPayload.guardianMemberVerified),
    isJointHolder: Boolean(targetPayload.isJointHolder) || jointHoldersCount > 0,
    isFirstNamedJointHolder:
      typeof targetPayload.isFirstNamedJointHolder === 'boolean'
        ? targetPayload.isFirstNamedJointHolder
        : depositAccount
          ? true
          : null,
    paidShareCount: memberPaidShares,
    shareNominalValue: asMoneyString(effectiveShareTerms?.nominalValue) ?? asString(targetPayload.shareNominalValue),
    issueChargeAmount: asMoneyString(targetPayload.issueChargeAmount as string | undefined) ?? '0.00',
    inceptionBaselineShares: rule84Baseline,
    cumulativeTransferredShares: rule84Outbound,
    proposedTransferShares: asNumber(targetPayload.shares ?? targetPayload.shareCount),
    requiredMinimumShares: reqMinShares,
    companyMinimumAge: effectiveShareTerms?.minimumAge ?? null,
    minimumAdmissionShares: effectiveShareTerms?.minimumAdmissionShares ?? null,
    minimumFdShares: effectiveShareTerms?.minimumFdShares ?? null,
    minimumRdShares: effectiveShareTerms?.minimumRdShares ?? null,
    minimumSavingsShares: effectiveShareTerms?.minimumSavingsShares ?? null,
    hasActiveObligations: evaluatesShareRestriction ? hasEntityObligations : memberActiveDeposits > 0 || (memberActiveLoansAgg?._sum.principal?.gt(0) ?? false),
    hasPriorLoanDefault: memberDefaultLoansCount > 0,
    existingMemberLoanExposure: asMoneyString(memberActiveLoansAgg?._sum.principal ?? '0.00'),
    requestedAmount: requestedAmountStr,
    depositKind,
    tenureMonths:
      asNumber(targetPayload.tenureMonths) ??
      depositAccount?.tenureMonths ??
      settlementRow?.account.tenureMonths ??
      null,
    annualRatePct:
      asString(targetPayload.annualRatePct) ??
      asMoneyString(depositAccount?.annualRate) ??
      asMoneyString(settlementRow?.account.annualRate) ??
      null,
    mortgageLinkedRdExceptionVerified: Boolean(targetPayload.mortgageLinkedRdExceptionVerified),
    savingsBalance: asString(targetPayload.savingsBalance),
    interestEligibleBasisClaimed: asString(targetPayload.interestEligibleBasisClaimed),
    ...(verifiedClosureOverrides ? {verifiedClosureOverrides} : {}),
    ...(verifiedLoanRateSlabOverrideId ? { verifiedLoanRateSlabOverrideId } : {}),
    closureMonthsElapsed: premature ? premature.elapsedMonths : settlementRow?.deathClaimId ? settlementRow.elapsedMonths : asNumber(targetPayload.closureMonthsElapsed),
    earlyClosurePenaltyAppliedPct: asString(targetPayload.earlyClosurePenaltyAppliedPct),
    isDeathClaim: settlementRow?.deathClaimId ? settlementRow.settlementType === 'DECEASED_CLAIM' : Boolean(targetPayload.isDeathClaim),
    deathProofAndBeneficiaryVerified: settlementRow?.deathClaim
      ? settlementRow.deathClaim.status === 'APPROVED' && Boolean(settlementRow.deathClaim.reviewedAt &&
        settlementRow.deathClaim.checkerId && settlementRow.deathClaim.checkerId !== settlementRow.deathClaim.makerId)
      : Boolean(targetPayload.deathProofAndBeneficiaryVerified),
    collateralClass,
    collateralValue: collateralValStr,
    companyMaxLtvPct: lendingTermsRow ? lendingTermsRow.maxLtvPct.toFixed(2) : (securedLoanRow?.lendingTerms ? securedLoanRow.lendingTerms.maxLtvPct.toFixed(2) : null),
    companyMaxTenureMonths: lendingTermsRow?.maxTenureMonths ?? securedLoanRow?.lendingTerms?.maxTenureMonths ?? null,
    custodyVerified:
      collateralClass === 'GOLD'
        ? Boolean(packet || (goldRow && goldRow.releaseStatus === 'pledged' && (collateralParsed ? Boolean(collateralParsed.custodyVerified) : true)))
        : Boolean(collateralParsed?.custodyVerified),
    custodyDiscrepancy: Boolean(collateralParsed?.discrepancyFlagged),
    propertyTitleVerified:
      collateralClass === 'PROPERTY'
        ? Boolean(packet?.record.titleNumber || (propRow && propRow.mortgageStatus === 'mortgaged' && (propRow.registrationNo || propRow.titleDeedPath || collateralParsed?.custodyVerified)))
        : false,
    fdCollateralActiveUnencumbered:
      collateralClass === 'FD_LIEN'
        ? Boolean(fdCollateralRow && ['ACTIVE', 'OPEN', 'FUNDED'].includes(fdCollateralRow.status.toUpperCase()) && fdCollateralRow.reservations.length === 0)
        : false,
    fdRemainingMaturityMonths: fdRemainingMonths,
    interestMethod: (asString(targetPayload.interestMethod) as 'REDUCING_BALANCE' | 'FLAT' | null) ?? 'REDUCING_BALANCE',
    classEqualityViolated: Boolean(targetPayload.classEqualityViolated),
    branchActive: Boolean(branch),
    branchState: asString(targetPayload.branchState) ?? (['openBranch', 'approveBranch'].includes(input.command as string) ? applicabilityProfile?.registeredState ?? null : null),
    branchSameDistrict: typeof targetPayload.branchSameDistrict === 'boolean' ? targetPayload.branchSameDistrict : true,
    branchRdPermissionVerified: typeof targetPayload.branchRdPermissionVerified === 'boolean' ? targetPayload.branchRdPermissionVerified : null,
    tellerSessionOpen: Boolean(openTeller),
    accountingPeriodOpen: Boolean(openPeriod),
    privateMemberCommsExceptionReviewed: true,
    evidenceArtifactIds: uploadedEvidence.map((e) => e.id),
    allArtifactsCleanAndVerified,
    disclosureAcknowledged:
      targetPayload.disclosureAcknowledged === false
        ? false
        : typeof targetPayload.disclosureAcknowledged === 'boolean'
          ? targetPayload.disclosureAcknowledged
          : Boolean(depositAccount || productVersionRow || activePolicy),
  };

  if (input.factOverrides?.subject?.verifiedClosureOverrides || input.factOverrides?.subject?.verifiedLoanRateSlabOverrideId) throw Error('NIDHI_SCOPE_DENIED');
  const facts: WP29EvaluationFacts = {
    command: input.command,
    stage: input.stage ?? 'PREVIEW',
    businessDate,
    valueDate,
    existingObligation,
    company: { ...baseCompanyFacts, ...(input.factOverrides?.company ?? {}) },
    subject: { ...baseSubjectFacts, ...(manual ? {} : input.factOverrides?.subject ?? {}) },
  };

  // Load published bundle clause revisions OR fall back to starter catalogue metadata
  type ClauseMeta = {
    clauseCode: string;
    legacyGroup: string;
    controlClass: RegulatoryControlClass;
    citation: string;
    title: string;
    sourceCode: string;
    sourcePage: string;
    handlerKey: string;
    parameters: Record<string, unknown>;
    applicableCohorts: readonly string[];
    commands: readonly string[];
    effectiveFrom: string;
    effectiveTo: string | null;
  };

  let activeClauses: ClauseMeta[] = [];
  if (activeBundle) {
    const revIds = Array.isArray(activeBundle.clauseRevisionIdsJson)
      ? activeBundle.clauseRevisionIdsJson.map(String)
      : [];
    const revisions = revIds.length > 0
      ? await db.nidhiStatutoryClauseRevision.findMany({
        where: { ...scope, id: { in: revIds } },
      })
      : [];
    const artifactIds = revisions.map((r) => r.sourceArtifactId).filter((v): v is string => Boolean(v));
    const artifacts = artifactIds.length > 0
      ? await db.nidhiRegulatorySourceArtifact.findMany({
        where: { ...scope, id: { in: artifactIds } },
        select: { id: true, sourceCode: true, verificationState: true, reviewState: true },
      })
      : [];
    const artifactById = new Map(artifacts.map((a) => [a.id, a]));
    const requireVerifiedSource = activeBundle.reviewStatus === 'PUBLISHED_PROFESSIONAL';
    activeClauses = revisions.map((r) => {
      const art = r.sourceArtifactId ? artifactById.get(r.sourceArtifactId) : null;
      return {
        clauseCode: r.clauseCode,
        legacyGroup: r.legacyGroup,
        controlClass: r.controlClass as RegulatoryControlClass,
        citation: r.citation,
        title: r.title,
        sourceCode: art?.sourceCode ?? (requireVerifiedSource ? '' : 'UNVERIFIED_SOURCE'),
        sourcePage: r.sourcePage ?? '',
        handlerKey: r.handlerKey,
        parameters: (r.parametersJson ?? {}) as Record<string, unknown>,
        applicableCohorts: Array.isArray(r.applicableCohortsJson) ? r.applicableCohortsJson.map(String) : [...ALL_COMPANY_COHORTS],
        commands: Array.isArray(r.commandsJson) ? r.commandsJson.map(String) : [],
        effectiveFrom: asIsoDate(r.effectiveFrom) ?? '2014-04-01',
        effectiveTo: asIsoDate(r.effectiveTo),
      };
    });
  } else {
    activeClauses = STARTER_STATUTORY_CLAUSES.map((c) => ({
      clauseCode: c.clauseCode,
      legacyGroup: c.legacyGroup,
      controlClass: c.controlClass,
      citation: c.citation,
      title: c.title,
      sourceCode: c.sourceCode,
      sourcePage: c.sourcePage,
      handlerKey: c.handlerKey,
      parameters: c.parameters,
      applicableCohorts: [...c.applicableCohorts],
      commands: [...c.commands],
      effectiveFrom: c.effectiveFrom,
      effectiveTo: c.effectiveTo,
    }));
  }

  const commandClauses = activeClauses.filter((c) => c.commands.includes(input.command));
  const cohort = facts.company.cohort;

  const clauseResults: WP29ClauseResult[] = commandClauses.map((clause) => {
    const outOfWindow =
      valueDate < clause.effectiveFrom ||
      (clause.effectiveTo !== null && valueDate >= clause.effectiveTo);
    const outOfCohort = cohort !== null && !clause.applicableCohorts.includes(cohort);

    if (outOfWindow || outOfCohort) {
      return {
        clauseCode: clause.clauseCode,
        legacyGroup: clause.legacyGroup,
        controlClass: clause.controlClass,
        citation: clause.citation,
        title: clause.title,
        applicable: false,
        applicabilityReason: outOfWindow
          ? `Value date ${valueDate} outside clause effective window (${clause.effectiveFrom}..${clause.effectiveTo ?? 'open'})`
          : `Cohort ${cohort} excluded from clause applicability`,
        status: 'NOT_APPLICABLE',
        severity: 'HARD',
        sourceCode: clause.sourceCode,
        sourcePage: clause.sourcePage,
        expected: 'Not applicable',
        observed: 'Excluded by applicability filter',
        unit: 'rule',
        formulaTrace: `effective=${clause.effectiveFrom}..${clause.effectiveTo ?? 'open'}; cohort=${cohort}`,
        evidenceIds: facts.subject.evidenceArtifactIds,
        remediationPath: null,
        factTimestamps: {
          businessDate,
          valueDate,
          auditedStatementDate: facts.company.auditedStatementDate,
        },
        reviewRequired: false,
        messageKey: 'wp28CheckNotApplicable',
      };
    }

    if (activeBundle?.reviewStatus === 'PUBLISHED_PROFESSIONAL' && (!clause.sourceCode || !clause.sourcePage)) {
      return {
        clauseCode: clause.clauseCode,
        legacyGroup: clause.legacyGroup,
        controlClass: clause.controlClass,
        citation: clause.citation,
        title: clause.title,
        applicable: true,
        applicabilityReason: 'Published professional clause is missing verified source artifact or page locator',
        status: 'MISSING_EVIDENCE' as WP29ClauseStatus,
        severity: 'HARD',
        sourceCode: clause.sourceCode || 'UNVERIFIED',
        sourcePage: clause.sourcePage || 'N/A',
        expected: 'Verified source artifact and page locator',
        observed: 'Missing source reference',
        unit: 'source',
        formulaTrace: `bundle=${activeBundle.bundleCode}`,
        evidenceIds: [],
        remediationPath: '/nidhi/app/compliance',
        factTimestamps: {
          businessDate,
          valueDate,
          auditedStatementDate: facts.company.auditedStatementDate,
        },
        reviewRequired: true,
        messageKey: 'wp28CheckMissingEvidence',
      };
    }

    return evaluateSingleClause(
      clause.handlerKey,
      {
        clauseCode: clause.clauseCode,
        legacyGroup: clause.legacyGroup,
        controlClass: clause.controlClass,
        citation: clause.citation,
        title: clause.title,
        sourceCode: clause.sourceCode,
        sourcePage: clause.sourcePage,
        parameters: clause.parameters,
      },
      facts,
    );
  });

  // Fail closed when zero clauses match the command or when overlapping policies create ambiguity (P1-R02 R02-05).
  if (commandClauses.length === 0) {
    clauseResults.push({
      clauseCode: 'NO_REGISTERED_CLAUSES_FOR_COMMAND',
      legacyGroup: 'N01',
      controlClass: 'STATUTORY_RULE',
      citation: 'P1-R02 complete coverage guard',
      title: 'Missing registered statutory clause coverage for command',
      applicable: true,
      applicabilityReason: `No statutory clause is registered for command ${input.command}`,
      status: 'NEEDS_REVIEW',
      severity: 'HARD',
      sourceCode: 'UNVERIFIED',
      sourcePage: 'N/A',
      expected: '>= 1 registered clause covering command',
      observed: '0 clauses matched',
      unit: 'clause',
      formulaTrace: `command=${input.command}; activeClauses=${activeClauses.length}`,
      evidenceIds: [],
      remediationPath: '/nidhi/app/compliance',
      factTimestamps: { businessDate, valueDate, auditedStatementDate: facts.company.auditedStatementDate },
      reviewRequired: true,
      messageKey: 'wp28CheckNeedsReview',
    });
  }

  if (effectiveContext.ambiguousPolicyConflict) {
    clauseResults.push({
      clauseCode: 'AMBIGUOUS_OVERLAPPING_POLICIES',
      legacyGroup: 'N01',
      controlClass: 'STATUTORY_RULE',
      citation: 'P1-R02 single effective policy guard',
      title: 'Multiple active policies overlap the selected value date',
      applicable: true,
      applicabilityReason: `Multiple approved policy versions match valueDate=${valueDate}`,
      status: 'NEEDS_REVIEW',
      severity: 'HARD',
      sourceCode: 'UNVERIFIED',
      sourcePage: 'N/A',
      expected: 'Exactly 1 active policy for value date',
      observed: 'Ambiguous overlapping policies detected',
      unit: 'policy',
      formulaTrace: `valueDate=${valueDate}`,
      evidenceIds: [],
      remediationPath: '/nidhi/app/compliance',
      factTimestamps: { businessDate, valueDate, auditedStatementDate: facts.company.auditedStatementDate },
      reviewRequired: true,
      messageKey: 'wp28CheckNeedsReview',
    });
  }

  // P0-03: Enforce regulatory operational eligibility failures (fail closed).
  // Keep source provenance visible. Only the training execution decision uses simulation eligibility.
  const internal = effectiveContext.operationalEligibility === 'SOURCE_UNVERIFIED' &&
    applicabilityProfile?.isSyntheticTraining && applicabilityProfile.approvedAt && applicabilityProfile.checkerId &&
    applicabilityProfile.checkerId !== applicabilityProfile.makerId && localProductScope(actor) &&
    (['publishDepositProduct', 'openDeposit', 'acceptDeposit', 'closeDeposit', 'payInterest', 'renewDeposit',
      'sanctionSecuredLoan', 'fundSecuredLoan', 'repayLoan', 'recoverLoan'].includes(input.command) ||
      (input.command === 'correctFinancialEvent' && input.targetKind === 'loanV2BankReturn'));
  const eligibility = internal ? 'ELIGIBLE_SANDBOX_SIMULATION' : effectiveContext.operationalEligibility;
  const isRestrictedServicingViolation = eligibility === 'RESTRICTED_SERVICING_ONLY' && !existingObligation;
  if (bankSession() && (eligibility !== 'ELIGIBLE_PROFESSIONAL' || effectiveContext.policy?.id !== bankSession()?.policyId)) {
    throw Error('NIDHI_LEDGER_POLICY_REQUIRED');
  }
  const eligibilityBlocks =
    eligibility === 'BLOCKED' ||
    eligibility === 'STALE' ||
    eligibility === 'SOURCE_UNVERIFIED' ||
    eligibility === 'NEEDS_PROFESSIONAL_REVIEW' ||
    isRestrictedServicingViolation;
  if (eligibilityBlocks && !effectiveContext.ambiguousPolicyConflict) {
    const blockedStatus: WP29ClauseStatus =
      eligibility === 'SOURCE_UNVERIFIED'
        ? 'MISSING_EVIDENCE'
        : eligibility === 'NEEDS_PROFESSIONAL_REVIEW'
          ? 'NEEDS_REVIEW'
          : eligibility === 'STALE'
            ? 'STALE'
            : 'FAIL';
    clauseResults.push({
      clauseCode: 'POLICY_OPERATIONAL_ELIGIBILITY_BLOCK',
      legacyGroup: 'N01',
      controlClass: 'STATUTORY_RULE',
      citation: 'P1-R02 operational eligibility guard',
      title: 'Effective policy is not operationally eligible for this transaction',
      applicable: true,
      applicabilityReason: `operationalEligibility=${eligibility}; reasons=${effectiveContext.reasonCodes.join(',') || 'none'}`,
      status: blockedStatus,
      severity: 'HARD',
      sourceCode: activePolicy?.versionCode ?? 'UNVERIFIED',
      sourcePage: 'N/A',
      expected: isRestrictedServicingViolation
        ? 'Existing obligation servicing command only'
        : 'ELIGIBLE_PROFESSIONAL or ELIGIBLE_SANDBOX_SIMULATION',
      observed: eligibility,
      unit: 'policy',
      formulaTrace: `valueDate=${valueDate}; effectiveStatus=${effectiveContext.effectiveStatus}`,
      evidenceIds: [],
      remediationPath: '/nidhi/app/compliance',
      factTimestamps: { businessDate, valueDate, auditedStatementDate: facts.company.auditedStatementDate },
      reviewRequired: true,
      messageKey: blockedStatus === 'MISSING_EVIDENCE' ? 'wp28CheckMissingEvidence' : 'wp28CheckNeedsReview',
    });
  }

  // Fail-closed disposition synthesis from clause results (never infer PASS from ALLOW)
  let overallDisposition: OverallComplianceDisposition = 'ALLOW';
  if (
    clauseResults.some((r) => r.status === 'FAIL' || r.status === 'STALE') ||
    eligibility === 'BLOCKED' ||
    eligibility === 'STALE' ||
    isRestrictedServicingViolation
  ) {
    overallDisposition = 'FAIL';
  } else if (
    clauseResults.some((r) => r.status === 'MISSING_EVIDENCE') ||
    eligibility === 'SOURCE_UNVERIFIED'
  ) {
    overallDisposition = 'MISSING_EVIDENCE';
  } else if (
    clauseResults.some((r) => r.status === 'NEEDS_REVIEW' || r.status === 'UNKNOWN_HISTORICAL') ||
    eligibility === 'NEEDS_PROFESSIONAL_REVIEW'
  ) {
    overallDisposition = 'NEEDS_REVIEW';
  }

  return {
    command: input.command,
    subjectRef: input.subjectRef,
    stage: facts.stage,
    businessDate,
    valueDate,
    existingObligationRequired: existingObligation,
    evaluatedAt: now.toISOString(),
    overallDisposition,
    policyVersionId: activePolicy?.id ?? null,
    policyVersionCode: activePolicy?.versionCode ?? null,
    policyDigest: effectiveContext.policyDigest,
    legalEntityRef: activePolicy?.legalEntityRef ?? null,
    legalRegime: activePolicy?.legalRegime ?? null,
    policyAppliesUntil: activePolicy?.appliesUntil ?? null,
    effectiveStatus: effectiveContext.effectiveStatus,
    operationalEligibility: eligibility,
    eligibilityReasons: internal ? [...effectiveContext.reasonCodes, INTERNAL_PRODUCT_MODE] : effectiveContext.reasonCodes,
    bundleId: activeBundle?.id ?? null,
    bundleCode: activeBundle?.bundleCode ?? null,
    bundleDigest: effectiveContext.bundleDigest,
    bundleStatus: activeBundle?.reviewStatus ?? 'UNPUBLISHED_FALLBACK',
    applicabilityProfileId: applicabilityProfile?.id ?? null,
    applicabilityCohort: cohort,
    branchOpen: Boolean(branch),
    openAccountingPeriod: Boolean(openPeriod),
    uploadedEvidenceCount: uploadedEvidence.length,
    expectedEvidenceCount: evidenceIdsInput.length,
    factsDigest: sha256Hex(facts),
    facts,
    clauseResults,
  };
}

export async function evaluateStatutoryCompliance(
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'> & { userId?: string },
  input: EvaluateStatutoryComplianceInput,
): Promise<StatutoryComplianceEvaluation> {
  return evaluateStatutoryComplianceInTx(prisma, actor, input);
}

export async function persistEvaluationSnapshotInTx(
  tx: Prisma.TransactionClient,
  params: {
    actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>;
    evaluation: StatutoryComplianceEvaluation;
    workflowRequestId?: string | null;
    policyDecisionId?: string | null;
    financialEventId?: string | null;
    payloadHash: string;
    stage: WP29EvaluationFacts['stage'];
    subjectRef: string;
    productVersionId?: string | null;
    makerId?: string | null;
    checkerId?: string | null;
  },
) {
  const { actor, evaluation } = params;
  return tx.nidhiComplianceEvaluationSnapshot.create({
    data: {
      tenantId: actor.tenantId,
      appType: NIDHI_APP_TYPE,
      branchId: actor.branchId,
      workflowRequestId: params.workflowRequestId ?? null,
      policyDecisionId: params.policyDecisionId ?? null,
      financialEventId: params.financialEventId ?? null,
      command: evaluation.command,
      stage: params.stage,
      subjectRef: params.subjectRef,
      payloadHash: params.payloadHash,
      policyVersionId: evaluation.policyVersionId,
      bundleId: evaluation.bundleId,
      applicabilityProfileId: evaluation.applicabilityProfileId,
      productVersionId: params.productVersionId ?? null,
      businessDate: new Date(`${evaluation.businessDate}T00:00:00.000Z`),
      valueDate: new Date(`${evaluation.valueDate}T00:00:00.000Z`),
      evaluatedAt: new Date(evaluation.evaluatedAt),
      overallDisposition: evaluation.overallDisposition,
      isHistoricalLegacy: false,
      factsDigest: evaluation.factsDigest,
      // P0-04: Persist complete policy and bundle digests inside the immutable snapshot record.
      factsJson: {
        ...evaluation.facts,
        _governanceBinding: {
          policyVersionId: evaluation.policyVersionId,
          policyVersionCode: evaluation.policyVersionCode,
          policyDigest: evaluation.policyDigest ?? null,
          bundleId: evaluation.bundleId,
          bundleCode: evaluation.bundleCode,
          bundleDigest: evaluation.bundleDigest ?? null,
          bundleStatus: evaluation.bundleStatus,
          effectiveStatus: evaluation.effectiveStatus ?? null,
          operationalEligibility: evaluation.operationalEligibility ?? null,
          eligibilityReasons: evaluation.eligibilityReasons ?? [],
        },
      } as unknown as Prisma.InputJsonValue,
      clauseResultsJson: evaluation.clauseResults as unknown as Prisma.InputJsonValue,
      makerId: params.makerId ?? null,
      checkerId: params.checkerId ?? null,
    },
  });
}

/**
 * Retrieves detailed compliance explanation for S29-05/S29-06 without fabricating clause PASSes
 * on legacy decisions that predate NidhiComplianceEvaluationSnapshot.
 */
export async function getSnapshotDetail(
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType' | 'branchId'>,
  query: { snapshotId?: string | null; decisionId?: string | null; workflowRequestId?: string | null },
) {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const snapshot = await prisma.nidhiComplianceEvaluationSnapshot.findFirst({
    where: {
      ...scope,
      ...(query.snapshotId
        ? { id: query.snapshotId }
        : query.decisionId
          ? { policyDecisionId: query.decisionId }
          : query.workflowRequestId
            ? { workflowRequestId: query.workflowRequestId }
            : { id: '__none__' }),
    },
    orderBy: [{ evaluatedAt: 'desc' }, { createdAt: 'desc' }],
  });

  const sourceCompleteness = await getSourceCompletenessReport({ tenantId: actor.tenantId }, prisma);

  if (snapshot) {
    const clauseResults = Array.isArray(snapshot.clauseResultsJson)
      ? (snapshot.clauseResultsJson as unknown as WP29ClauseResult[])
      : [];
    const factsObj = (snapshot.factsJson as Record<string, unknown> | null) ?? {};
    const binding = (factsObj._governanceBinding as Record<string, unknown> | undefined) ?? null;
    return {
      found: true as const,
      isHistoricalLegacy: snapshot.isHistoricalLegacy,
      snapshotId: snapshot.id,
      workflowRequestId: snapshot.workflowRequestId,
      policyDecisionId: snapshot.policyDecisionId,
      financialEventId: snapshot.financialEventId,
      command: snapshot.command,
      stage: snapshot.stage,
      subjectRef: snapshot.subjectRef,
      businessDate: asIsoDate(snapshot.businessDate),
      valueDate: asIsoDate(snapshot.valueDate),
      evaluatedAt: snapshot.evaluatedAt.toISOString(),
      overallDisposition: snapshot.overallDisposition,
      policyVersionId: snapshot.policyVersionId,
      policyVersionCode: (binding?.policyVersionCode as string | null | undefined) ?? null,
      policyDigest: (binding?.policyDigest as string | null | undefined) ?? null,
      bundleId: snapshot.bundleId,
      bundleCode: (binding?.bundleCode as string | null | undefined) ?? null,
      bundleDigest: (binding?.bundleDigest as string | null | undefined) ?? null,
      effectiveStatus: (binding?.effectiveStatus as string | null | undefined) ?? null,
      operationalEligibility: (binding?.operationalEligibility as string | null | undefined) ?? null,
      factsDigest: snapshot.factsDigest,
      facts: factsObj,
      clauseResults,
      sourceCompleteness,
      historicalMessage: null,
    };
  }

  // Fallback for legacy pre-WP29 decisions: retrieve factual decision row + provenance annotations without inferring PASS
  const decision = query.decisionId
    ? await prisma.nidhiPolicyDecision.findFirst({
      where: { id: query.decisionId, ...scope },
    })
    : null;
  const annotations = query.decisionId
    ? await prisma.nidhiProvenanceAnnotation.findMany({
      where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, targetRecordId: query.decisionId },
      orderBy: { createdAt: 'desc' },
    })
    : [];

  return {
    found: Boolean(decision),
    isHistoricalLegacy: true,
    snapshotId: null,
    workflowRequestId: query.workflowRequestId ?? null,
    policyDecisionId: decision?.id ?? query.decisionId ?? null,
    financialEventId: null,
    command: decision?.command ?? null,
    stage: 'HISTORICAL_LEGACY',
    subjectRef: decision?.subjectRef ?? null,
    businessDate: null,
    valueDate: null,
    evaluatedAt: decision?.evaluatedAt?.toISOString() ?? null,
    overallDisposition: ((decision?.evaluation as Record<string, unknown> | null)?.status as string | undefined) ?? 'UNKNOWN_HISTORICAL',
    factsDigest: null,
    facts: ((decision?.evaluation as Record<string, unknown> | null)?.facts as Record<string, unknown> | undefined) ?? null,
    clauseResults: [] as WP29ClauseResult[],
    sourceCompleteness,
    provenanceAnnotations: annotations.map((a) => ({
      id: a.id,
      defectCategory: a.defectCategory,
      correctedReference: a.correctedReference,
      correctedLabel: a.correctedLabel,
      approvalRef: a.approvalRef,
      annotatedAt: a.createdAt.toISOString(),
    })),
    historicalMessage:
      'Historical clause-level evaluation snapshot unavailable (decision predates WP29 statutory engine). Recorded decision status is displayed without fabricating individual clause PASS results.',
  };
}

export function mapClauseStatusToWorkflowStatus(
  status: WP29ClauseStatus,
): 'PASSED' | 'FAILED' | 'NEEDS_REVIEW' | 'MISSING_EVIDENCE' | 'NOT_APPLICABLE' | 'STALE' {
  switch (status) {
    case 'PASS':
      return 'PASSED';
    case 'FAIL':
      return 'FAILED';
    case 'MISSING_EVIDENCE':
      return 'MISSING_EVIDENCE';
    case 'NOT_APPLICABLE':
      return 'NOT_APPLICABLE';
    case 'STALE':
      return 'STALE';
    case 'NEEDS_REVIEW':
    case 'UNKNOWN_HISTORICAL':
    default:
      return 'NEEDS_REVIEW';
  }
}

export function computeDepositCapFromNof(company: {
  auditedPaidUpCapital: Prisma.Decimal | null;
  auditedFreeReserves: Prisma.Decimal | null;
  accumulatedLosses: Prisma.Decimal | null;
  intangibleAssets: Prisma.Decimal | null;
}): bigint | null {
  if (!company.auditedPaidUpCapital || !company.auditedFreeReserves) return null;
  const nof =
    parsePaise(company.auditedPaidUpCapital.toFixed(2)) +
    parsePaise(company.auditedFreeReserves.toFixed(2)) -
    parsePaise((company.accumulatedLosses ?? new Prisma.Decimal(0)).toFixed(2)) -
    parsePaise((company.intangibleAssets ?? new Prisma.Decimal(0)).toFixed(2));
  return nof > BigInt(0) ? nof * BigInt(20) : BigInt(0);
}

export { formatPaise, parsePaise };
