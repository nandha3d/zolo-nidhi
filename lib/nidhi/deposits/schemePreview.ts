import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiMoney } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import { actualDepositInterest, calculateDepositPreview, depositCalendarDay } from './calculation';
import { inspectClosureChartDraft, simulateClosureChartDraft } from './closureChartDraft';
import { currentNidhiDepositLimits } from './products';
import { DepositDecimal, depositKind, depositMonths, depositTerms, validateDepositTerms } from './terms';
import { compareV2ClosureWithReviewedRule, inspectOrdinaryClosureCoverage, resolveV2ClosureRule, v2ClosureElapsedMonths } from './closureEvidence';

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
  let ordinaryClosureCoverage: ReturnType<typeof inspectOrdinaryClosureCoverage> | null = null;
  if (terms.calculation === 'DEPOSIT_V2' && !chart && terms.settlementPolicy?.prematureClosure) {
    const permittedTenures = terms.allowedTenures && terms.allowedTenures.length > 0
      ? terms.allowedTenures
      : [terms.maximumMonths];
    ordinaryClosureCoverage = inspectOrdinaryClosureCoverage(
      terms.settlementPolicy.prematureClosure,
      permittedTenures,
      limits.maximumRate.toFixed(6),
    );
    if (!ordinaryClosureCoverage.valid) {
      for (const issue of ordinaryClosureCoverage.issues) {
        if (!diagnostics.includes(issue)) diagnostics.push(issue);
      }
    }
  }
  const closure = chart ? closureDate ? simulateClosureChartDraft(chart, {
    openedOn, requestedDate: closureDate, maturityDate: quote.maturityDate,
    contributions: quote.contributions, monthEnd: terms.monthEnd, rounding: terms.rounding,
  }) : { ...inspectClosureChartDraft(chart), quote: null } : null;
  return {
    calculation: quote.calculation, principal: quote.plannedPrincipal, grossInterest: quote.grossInterest,
    lifetimeGross: new DepositDecimal(quote.plannedPrincipal).plus(quote.grossInterest).toFixed(2),
    annualRate: quote.annualRate, maturityDate: quote.maturityDate, payouts: quote.payouts,
    closure, ordinaryClosureCoverage, diagnostics, liveExecutionAllowed: false as const, quoteOnly: true as const,
  };
}

export function previewDepositScheme(actor: NidhiPolicyActor, raw: z.input<typeof depositSchemePreviewInput>) {
  const input = depositSchemePreviewInput.parse(raw);
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    const limits = await currentNidhiDepositLimits(tx, actor);
    const result = illustrateDepositScheme(input, limits);
    const { terms, closureDate, openedOn } = input;
    if (terms.calculation !== 'DEPOSIT_V2' || !closureDate || !result.closure) return result;

    const scope = { tenantId: actor.tenantId, appType: actor.appType };
    const openingDate = depositCalendarDay(openedOn);
    const revision = await tx.nidhiClosurePolicyRevision.findFirst({
      where: { ...scope, branchId: actor.branchId, id: terms.closurePolicyRef, depositKind: terms.kind,
        approvedAt: { not: null }, effectiveFrom: { lte: openingDate }, effectiveTo: { gt: openingDate } },
    });
    if (!revision || revision.monthConvention !== 'EXACT_CALENDAR_MONTH') return result;
    const rule = await resolveV2ClosureRule(tx, actor, closureDate, null, revision.sourceClauseRef);
    if (!rule) return result;
    const elapsedMonths = v2ClosureElapsedMonths(openedOn, closureDate, terms.monthEnd);
    const comparison = compareV2ClosureWithReviewedRule(revision, rule.parameters, elapsedMonths);
    const proposal = result.closure.quote;
    const projected = calculateDepositPreview(terms, input);
    const comparisonInterest = comparison.status === 'MATCH'
      ? actualDepositInterest(projected.contributions, closureDate, comparison.annualRatePct, terms.rounding).toFixed(2)
      : null;
    return {
      ...result,
      statutoryClosureComparator: {
        ...comparison,
        evidence: rule.evidence,
        grossInterest: comparisonInterest,
        differsFromProposal: comparison.status === 'MATCH' && proposal
          ? !new DepositDecimal(proposal.proposedAnnualRatePct).eq(comparison.annualRatePct)
          : null,
      },
    };
  });
}
