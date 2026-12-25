import { z } from 'zod';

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
