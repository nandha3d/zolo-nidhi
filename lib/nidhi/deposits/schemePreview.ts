import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiMoney } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import { calculateDepositPreview } from './calculation';
import { inspectClosureChartDraft, simulateClosureChartDraft } from './closureChartDraft';
import { currentNidhiDepositLimits } from './products';
import { DepositDecimal, depositKind, depositMonths, depositTerms, validateDepositTerms } from './terms';

export const depositSchemePreviewInput = z.object({
  kind: depositKind, terms: depositTerms,
  openedOn: z.iso.date(), tenureMonths: depositMonths, amount: nidhiMoney,
  closureDate: z.iso.date().optional(),
}).strict();

/** Nothing from this response is a usable contract or approval hash. */
export function illustrateDepositScheme(input: z.input<typeof depositSchemePreviewInput>, limits: Parameters<typeof validateDepositTerms>[2]) {
  const { kind, terms, openedOn, tenureMonths, amount, closureDate } = depositSchemePreviewInput.parse(input);
  validateDepositTerms(kind, terms, limits, { proposalOnly: true });
  const quote = calculateDepositPreview(terms, { openedOn, tenureMonths, amount });
  const diagnostics: string[] = [];
  try { validateDepositTerms(kind, terms, limits); }
  catch (error) { diagnostics.push(error instanceof Error ? error.message : 'NIDHI_POLICY_REVIEW_REQUIRED'); }
  const chart = terms.calculation === 'DEPOSIT_V2' ? terms.closureChartDraft : undefined;
  const closure = chart ? closureDate ? simulateClosureChartDraft(chart, {
    openedOn, requestedDate: closureDate, maturityDate: quote.maturityDate,
    contributions: quote.contributions, monthEnd: terms.monthEnd, rounding: terms.rounding,
  }) : inspectClosureChartDraft(chart) : null;
  return {
    calculation: quote.calculation, principal: quote.plannedPrincipal, grossInterest: quote.grossInterest,
    lifetimeGross: new DepositDecimal(quote.plannedPrincipal).plus(quote.grossInterest).toFixed(2),
    annualRate: quote.annualRate, maturityDate: quote.maturityDate, payouts: quote.payouts,
    closure, diagnostics, liveExecutionAllowed: false as const, quoteOnly: true as const,
  };
}

export function previewDepositScheme(actor: NidhiPolicyActor, input: z.input<typeof depositSchemePreviewInput>) {
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    const limits = await currentNidhiDepositLimits(tx, actor);
    return illustrateDepositScheme(input, limits);
  });
}
