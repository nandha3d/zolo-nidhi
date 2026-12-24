import { proposeCompanyApplicabilityProfile, approveCompanyApplicabilityProfile } from '../../../lib/nidhi/regulatory/bundleService';
import type { NidhiPolicyActor } from '../../../lib/nidhi/policyStore';
import { computeRule14ReferenceDate } from '../../../lib/nidhi/reports';
import { buildPendingSourceRegister } from '../../../lib/nidhi/regulatorySourceCatalogue';

/** Complete register for synthetic sandbox tests; source URLs are catalogue locators only. */
export function buildSyntheticPolicySourceRegister() {
  return buildPendingSourceRegister().map((source) => ({
    ...source,
    reviewStatus: 'SYNTHETIC_TRAINING_FIXTURE' as const,
  }));
}

/** Provide reviewed synthetic company and historical reserve evidence for backdated FD funding. */
export async function seedSyntheticDepositCompliance(
  maker: NidhiPolicyActor,
  checker: NidhiPolicyActor,
  today: Date,
  effectiveTo?: string,
) {
  const monthDates = Array.from({ length: 14 }, (_, index) =>
    new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - index, 1)).toISOString().slice(0, 10));
  const reserveDates = monthDates.map(computeRule14ReferenceDate);
  const auditedDate = new Date(Date.UTC(today.getUTCFullYear() - 1, today.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const profile = await proposeCompanyApplicabilityProfile(maker, {
    legalName: 'Synthetic deposit compliance company',
    incorporationDate: '2017-06-15',
    declarationStatus: 'DECLARED',
    gazetteReference: 'SYNTHETIC-COMPANY-DECLARATION',
    commencementVerified: true,
    fitAndProperVerified: true,
    operatingStatus: 'SANDBOX_ACTIVE',
    registeredState: 'Tamil Nadu',
    registeredDistrict: 'Chennai',
    threeConsecutiveProfitYears: true,
    auditedDepositTotal: '4000000.00',
    auditedStatementDate: auditedDate,
    auditedPaidUpCapital: '5000000.00',
    auditedFreeReserves: '1000000.00',
    externalDepositRateCapPct: '12.50',
    externalRateSourceRef: 'SYNTHETIC-RATE-EVIDENCE',
    highestOfferedDepositRatePct: '12.50',
    savingsBenchmarkRatePct: '3.50',
    isSyntheticTraining: true,
    effectiveFrom: monthDates[monthDates.length - 1],
    effectiveTo,
    governanceRecordsJson: {
      isPublicCompany: true,
      hasPreferenceShares: false,
      reviewedServicingAuthorized: true,
      approvedWorkingDays: reserveDates,
      historicalDepositsByDate: Object.fromEntries(reserveDates.map((day) => [day, '4000000.00'])),
      eligibleUnencumberedReserve: '500000.00',
      reserveExcludesEncumbered: true,
    },
  });
  await approveCompanyApplicabilityProfile(checker, profile.id);
}
