import { z } from 'zod';
import { nidhiMoney } from '../approvalIntent';
import { DepositDecimal } from './terms';
import { actualDepositInterest, type DatedContribution } from './calculation';
import { anchoredCalendarMonth } from './calculationV2';

const maxClosureMonths = 120;
// Preserve the exact entered decimal text and label. This is a proposal,
// not the legacy elapsedRates normalization or an executable policy.
const rawPct = z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/);
export const closureChartDraftSchema = z.object({
  sourceLabel: z.string().min(1).max(256),
  sourceRatePct: rawPct,
  rateInterpretation: z.enum(['PENDING_CLIENT_CONFIRMATION', 'NOMINAL_ANNUAL_PCT']),
  slabMode: z.enum(['PENDING_CLIENT_CONFIRMATION', 'FINAL_ANNUAL_RATE']),
  boundaryConvention: z.enum(['PENDING_CLIENT_CONFIRMATION', 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE']),
  rows: z.array(z.object({
    sourceLabel: z.string().min(1).max(256),
    fromMonths: z.number().int().min(0).max(maxClosureMonths),
    toMonths: z.number().int().min(1).max(maxClosureMonths),
    ratePct: rawPct,
  }).strict()).min(1).max(maxClosureMonths),
}).strict();

export type ClosureChartDraft = z.input<typeof closureChartDraftSchema>;

/**
 * Draft validation retains requested values. No legal comparison or approval
 * can be inferred from a syntactically valid chart.
 */
export function inspectClosureChartDraft(input: ClosureChartDraft) {
  const draft = closureChartDraftSchema.parse(input);
  const diagnostics: string[] = [];
  if (draft.rateInterpretation === 'PENDING_CLIENT_CONFIRMATION') diagnostics.push('NIDHI_CLOSURE_RATE_BASIS_UNCONFIRMED');
  if (draft.slabMode === 'PENDING_CLIENT_CONFIRMATION') diagnostics.push('NIDHI_CLOSURE_SLAB_MODE_UNCONFIRMED');
  if (draft.boundaryConvention === 'PENDING_CLIENT_CONFIRMATION') diagnostics.push('NIDHI_CLOSURE_BOUNDARY_UNCONFIRMED');
  const sorted = [...draft.rows].sort((a, b) => a.fromMonths - b.fromMonths || a.toMonths - b.toMonths);
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].toMonths <= sorted[i].fromMonths) diagnostics.push('NIDHI_CLOSURE_SLAB_RANGE_INVALID');
    if (i) {
      const previous = sorted[i - 1];
      if (sorted[i].fromMonths < previous.toMonths) diagnostics.push('NIDHI_CLOSURE_SLAB_OVERLAP');
      if (sorted[i].fromMonths > previous.toMonths) diagnostics.push('NIDHI_CLOSURE_SLAB_GAP');
    }
  }
  return {
    draft,
    diagnostics: [...new Set(diagnostics)],
    // Even a fully specified draft is never live-ready. Legal applicability,
    // source evidence, Maker–Checker and scope are owned by existing policy
    // services and must be integrated before publication.
    liveExecutionAllowed: false as const,
    legalReviewRequired: true as const,
  };
}

const simulationInputSchema = z.object({
  openedOn: z.iso.date(),
  maturityDate: z.iso.date(),
  requestedDate: z.iso.date(),
  rounding: z.enum(['HALF_UP', 'HALF_EVEN']),
  monthEnd: z.enum(['CLAMP', 'PRESERVE_END']),
  contributions: z.array(z.object({ valueDate: z.iso.date(), amount: nidhiMoney }).strict()).min(1).max(20_000),
}).strict();

/**
 * Synthetic final-annual-rate, actual/365 simple-interest comparison only.
 * Caller must clearly label hypothetical assumptions. No statutory conclusion,
 * authorized rate, tax/fee deduction, excess recovery or bank payout is returned.
 */
export function simulateClosureChartDraft(draft: ClosureChartDraft, input: z.input<typeof simulationInputSchema>) {
  const inspection = inspectClosureChartDraft(draft);
  if (inspection.diagnostics.length) return { ...inspection, quoteOnly: true as const, status: 'NEEDS_REVIEW' as const, quote: null };
  const { openedOn, maturityDate, requestedDate, rounding, monthEnd, contributions } = simulationInputSchema.parse(input);
  if (requestedDate <= openedOn || requestedDate >= maturityDate) throw new Error('NIDHI_DEPOSIT_CLOSURE_DATE_INVALID');
  const slab = inspection.draft.rows.find(row =>
    requestedDate >= anchoredCalendarMonth(openedOn, row.fromMonths, monthEnd) &&
    requestedDate < anchoredCalendarMonth(openedOn, row.toMonths, monthEnd));
  if (!slab) return {
    ...inspection, quoteOnly: true as const, status: 'NEEDS_REVIEW' as const, quote: null,
    diagnostics: ['NIDHI_CLOSURE_SLAB_OUTSIDE_COVERAGE'],
  };
  const eligible: DatedContribution[] = contributions.filter(row => row.valueDate <= requestedDate);
  if (contributions.some(row => row.valueDate < openedOn || row.valueDate >= maturityDate || !new DepositDecimal(row.amount).gt(0))) {
    throw new Error('NIDHI_DEPOSIT_CONTRIBUTION_OUTSIDE_TERMS');
  }
  const principal = eligible.reduce((sum, row) => sum.plus(row.amount), new DepositDecimal(0));
  if (!principal.gt(0)) throw new Error('NIDHI_DEPOSIT_NO_DUES');
  const interest = actualDepositInterest(eligible, requestedDate, slab.ratePct, rounding);
  return {
    ...inspection,
    quoteOnly: true as const,
    status: 'SIMULATED_NOT_AUTHORIZED' as const,
    quote: {
      requestedDate,
      slab,
      fundedPrincipal: principal.toFixed(2),
      proposedAnnualRatePct: slab.ratePct,
      proposedGrossInterest: interest.toFixed(2),
      hypotheticalGrossBeforeRecoveryTaxAndFees: principal.plus(interest).toFixed(2),
      tax: null,
      netPayable: null,
    },
  };
}
