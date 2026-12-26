import { z } from 'zod';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiMoney } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import { actualDepositInterest } from './calculation';
import { anchoredCalendarMonth } from './calculationV2';
import { DepositDecimal, depositMonths, depositRate } from './terms';

const threshold = z.number().int().min(0).max(120);
export const internalFdInput = z.object({
  openedOn: z.iso.date(), amount: nidhiMoney, tenureMonths: depositMonths,
  minLockInMonths: threshold, noInterestBeforeMonths: threshold,
  monthEnd: z.enum(['CLAMP', 'PRESERVE_END']), rounding: z.enum(['HALF_UP', 'HALF_EVEN']),
  boundaries: z.enum(['INCLUSIVE', 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE']),
  rows: z.array(z.object({
    fromMonths: depositMonths, toMonths: depositMonths, annualRate: depositRate,
  }).strict()).min(1).max(120),
}).strict();

// Only illustrative final annual rates. No scheme, statutory decision or payment is created.
export function illustrateInternalFd(raw: z.input<typeof internalFdInput>) {
  const input = internalFdInput.parse(raw);
  const { openedOn, tenureMonths, monthEnd, rounding, amount } = input;
  const principal = new DepositDecimal(amount);
  const invalid = 'NIDHI_DEPOSIT_CLOSURE_RATE_INVALID';
  if (!principal.gt(0) || input.minLockInMonths > input.noInterestBeforeMonths) throw new Error(invalid);
  const sorted = input.rows.toSorted((a, b) => a.fromMonths - b.fromMonths);
  let next = input.noInterestBeforeMonths;
  const rows = sorted.map(({ fromMonths, toMonths, annualRate }) => {
    const exclusive = input.boundaries === 'INCLUSIVE' ? toMonths + 1 : toMonths;
    if (fromMonths !== next || exclusive <= fromMonths || new DepositDecimal(annualRate).gt(100)) throw new Error(invalid);
    next = exclusive;
    if (fromMonths >= tenureMonths) return null;
    const date = anchoredCalendarMonth(openedOn, fromMonths, monthEnd);
    const endExclusive = anchoredCalendarMonth(openedOn, Math.min(exclusive, tenureMonths), monthEnd);
    const interest = actualDepositInterest([{ valueDate: openedOn, amount }], date, annualRate, rounding);
    return { date, endExclusive, annualRate, interest: interest.toFixed(2), gross: principal.plus(interest).toFixed(2) };
  }).filter(row => row !== null);
  if (next < tenureMonths || !rows.length) throw new Error(invalid);
  return { rows, quoteOnly: true, liveExecutionAllowed: false } as const;
}

export function previewInternalFd(actor: NidhiPolicyActor, input: z.input<typeof internalFdInput>) {
  return runNidhiLedgerTransaction(async tx => {
    await lockSandboxLedger(tx, actor, 'evaluate');
    return illustrateInternalFd(input);
  });
}
