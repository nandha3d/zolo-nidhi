import { DepositDecimal, type NidhiDepositTerms } from './terms';

/** Signed scheme terms supply the final annual rate only for local training. */
export function internalSlabs(terms: NidhiDepositTerms, tenure: number, cap?: string) {
  const policy = terms.settlementPolicy?.prematureClosure;
  const invalid = 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID';
  if (!policy || policy.policyMode !== 'CLIENT_CUSTOM_SLAB' || policy.minLockInMonths > policy.noInterestBeforeMonths) {
    throw new Error(invalid);
  }
  const rows = policy.elapsedRates.toSorted((a, b) => a.fromMonths - b.fromMonths);
  const v2 = terms.calculation === 'DEPOSIT_V2';
  const chart = v2 ? terms.closureChartDraft?.rows.toSorted((a, b) => a.fromMonths - b.fromMonths) : undefined;
  if (v2 && chart?.length !== rows.length) throw new Error(invalid);
  let next = policy.noInterestBeforeMonths;
  const slabs = rows.map(({ fromMonths, toMonths, annualRate }, index) => {
    const row = chart?.[index];
    const end = toMonths + (v2 ? 0 : 1);
    if (fromMonths !== next || end <= fromMonths || (cap && new DepositDecimal(annualRate).gt(cap)) ||
        (row && (row.fromMonths !== fromMonths || row.toMonths !== toMonths || !new DepositDecimal(row.ratePct).eq(annualRate)))) {
      throw new Error(invalid);
    }
    next = end;
    return { fromMonths, end, annualRate };
  });
  if (!slabs.length || next < tenure) throw new Error(invalid);
  return { policy, slabs };
}

export function internalClosureRate(terms: NidhiDepositTerms, tenure: number, elapsed: number) {
  const { policy, slabs } = internalSlabs(terms, tenure);
  if (elapsed < policy.minLockInMonths) throw new Error('NIDHI_SETTLEMENT_LOCKIN_BLOCKED');
  if (elapsed < policy.noInterestBeforeMonths) return new DepositDecimal(0);
  const rate = slabs.find(row => row.fromMonths <= elapsed && elapsed < row.end);
  if (!rate) throw new Error('NIDHI_DEPOSIT_CLOSURE_RATE_INVALID');
  return new DepositDecimal(rate.annualRate);
}
