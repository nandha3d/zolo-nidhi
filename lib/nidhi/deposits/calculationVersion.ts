import { legacyDepositTerms, depositProductTermsV2 } from './terms';
import { depositCalculationV2Schema } from './calculationV2';

/**
 * Read-only metadata adapter. In particular never feed the normalized fields
 * back into the V1 terms, quote, approval intent or evidence serializer.
 * An unsupported or malformed record is not silently downgraded to V1.
 */
export function readDepositCalculationVersion(raw: unknown) {
  if (raw && typeof raw === 'object' && 'calculationEngineVersion' in raw) {
    const terms = 'calculation' in raw ? depositProductTermsV2.parse(raw) : depositCalculationV2Schema.parse(raw);
    return { version: 'DEPOSIT_V2' as const, terms };
  }
  const terms = legacyDepositTerms.parse(raw);
  const method = terms.calculation === 'COMPOUND_QUARTERLY_ACTUAL_365'
    ? { interestMethod: 'COMPOUND' as const, dayCountConvention: 'ACTUAL_365' as const, compoundingFrequency: 'QUARTERLY' as const }
    : { interestMethod: 'SIMPLE' as const, dayCountConvention: terms.calculation === 'SIMPLE_EQUAL_MONTHS' ? 'EQUAL_MONTHS' as const : 'ACTUAL_365' as const, compoundingFrequency: 'NONE' as const };
  return { version: 'DEPOSIT_V1' as const, terms, method };
}
