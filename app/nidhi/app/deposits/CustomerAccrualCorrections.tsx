'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { formRequestKey } from '@/components/nidhi/workflow/requestKey';

import { useState } from 'react';
import EmbeddedComplianceSubmitter from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import type { en } from '@/i18n/en';
import type { NidhiAccrualCorrectionInput, NidhiAccrualCorrectionQuote } from '@/lib/nidhi/deposits/accrualCorrections';
import type { getNidhiCustomerDepositsData } from '@/lib/nidhi/customerDeposits';

type Data = Awaited<ReturnType<typeof getNidhiCustomerDepositsData>>;
type Decision = Pick<Data['policyDecisions'][number], 'id' | 'status' | 'consumed' | 'correction'>;

export default function CustomerAccrualCorrections({
  copy, language = 'en', activeBranchId, reviewer, businessDate, accounts, contributions, decisions, busy, send,
}: {
  copy: typeof en.nidhi;
  language?: string;
  activeBranchId: string;
  reviewer: 'maker' | 'checker';
  businessDate: string;
  accounts: Data['accounts'];
  contributions: Data['contributions'];
  decisions: Decision[];
  busy: boolean;
  send: (payload: Record<string, unknown>, options?: { onData: (value: unknown) => void }) => Promise<void>;
}) {
  const displayFormat = useWorkspaceFormats();
  const [accountId, setAccountId] = useState('');
  const [correctionType, setCorrectionType] = useState<NidhiAccrualCorrectionInput['correctionType']>('BACKDATED_CONTRIBUTION');
  const [proposal, setProposal] = useState<{ input: NidhiAccrualCorrectionInput; quote: NidhiAccrualCorrectionQuote } | null>(null);
  const validDecisions = decisions.filter((decision) => decision.status === 'ALLOW' && !decision.consumed && decision.correction);
  const ready = validDecisions.flatMap((decision) => {
    if (decision.correction?.phase !== 'correction') return [];
    const plan = decision.correction;
    const byPhase = new Map(validDecisions.filter((candidate) => candidate.correction?.quoteHash === plan.quoteHash)
      .map((candidate) => [candidate.correction!.phase, candidate.id]));
    return plan.phases.every((phase) => byPhase.has(phase)) ? [{ plan, byPhase }] : [];
  });
  const phaseTitles: Record<string, string> = {
    correction: copy.customerAccrualCorrection,
    receipt: copy.customerPostRdReceiptBtn,
    reversal: copy.customerReverseContributionBtn,
    adjustment: copy.customerAccrualAdjustment,
  };
  return (
    <section className="card workspace-panel" aria-labelledby="customer-accrual-work-queue">
      <div className="card-header"><h2 id="customer-accrual-work-queue">{copy.customerAccrualCorrection}</h2></div>
      {reviewer === 'maker' && (
        <>
          <form className="workspace-form-grid" onChange={() => setProposal(null)} onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const input: NidhiAccrualCorrectionInput = {
              accountId, correctionType, requestKey: formRequestKey(event.currentTarget),
              businessDate: String(fields.get('businessDate')), valueDate: String(fields.get('valueDate')),
              reason: String(fields.get('reason')),
              ...(correctionType === 'BACKDATED_CONTRIBUTION' ? {
                amount: String(fields.get('amount')), mode: 'BRANCH_CASH' as const,
              } : {}),
              ...(correctionType === 'CONTRIBUTION_REVERSAL' ? { targetContributionId: String(fields.get('contributionId')) } : {}),
            };
            void send({ command: 'quoteAccrualCorrection', input }, { onData: (value) => {
              setProposal({ input, quote: value as NidhiAccrualCorrectionQuote });
            } });
          }}>
            <label className="workspace-field"><span>{copy.opsAccountId}</span>
              <select name="accountId" className="form-control" value={accountId} onChange={(event) => setAccountId(event.target.value)} required>
                <option value="">{copy.customerNone}</option>
                {accounts.filter((account) => account.status === 'active').map((account) => (
                  <option key={account.id} value={account.id}>{account.accountNumber}</option>
                ))}
              </select>
            </label>
            <label className="workspace-field"><span>{copy.customerRequestTypeLabel}</span>
              <select name="correctionType" className="form-control" value={correctionType}
                onChange={(event) => setCorrectionType(event.target.value as typeof correctionType)}>
                <option value="BACKDATED_CONTRIBUTION">{copy.customerBackdatedContribution}</option>
                <option value="CONTRIBUTION_REVERSAL">{copy.customerReverseContributionBtn}</option>
                <option value="REPOST_REVERSED_ACCRUAL">{copy.customerRepostAccrual}</option>
              </select>
            </label>
            <label className="workspace-field"><span>{copy.customerPostingDateLabel}</span>
              <input name="businessDate" type="date" className="form-control" defaultValue={businessDate} max={businessDate} required /></label>
            <label className="workspace-field"><span>{copy.opsValueDate}</span>
              <input name="valueDate" type="date" className="form-control" max={businessDate} required /></label>
            {correctionType === 'BACKDATED_CONTRIBUTION' && <label className="workspace-field"><span>{copy.customerCollectionAmountLabel}</span>
              <input name="amount" className="form-control" inputMode="decimal" required /></label>}
            {correctionType === 'CONTRIBUTION_REVERSAL' && (
              <label className="workspace-field"><span>{copy.customerContributionEventLabel}</span>
                <select name="contributionId" className="form-control" defaultValue="" required>
                  <option value="">{copy.customerNone}</option>
                  {contributions.filter((item) => item.accountId === accountId).map((item) => (
                    <option key={item.id} value={item.id}>{displayFormat.calendarValue(item.valueDate)} · {displayFormat.value(item.amount)}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="workspace-field workspace-field--full"><span>{copy.remarksLabel}</span>
              <input name="reason" className="form-control" minLength={3} maxLength={500} required /></label>
            <div className="workspace-form-actions">
              <button className="btn btn-secondary" type="submit" disabled={busy}>{copy.customerCollectionQuoteTitle}</button>
            </div>
          </form>
          {proposal && (
            <>
              <dl className="workspace-kv-list workspace-subtable" role="status">
                <div><dt>{copy.customerPeriodFromLabel}</dt><dd>{proposal.quote.impactedFrom}</dd></div>
                <div><dt>{copy.customerPeriodToLabel}</dt><dd>{proposal.quote.impactedThrough}</dd></div>
                <div><dt>{copy.recognizedGrossAccrual}</dt><dd>{proposal.quote.priorAccruedTotal}</dd></div>
                <div><dt>{copy.customerAccrualAdjustment}</dt><dd>{proposal.quote.netDelta}</dd></div>
              </dl>
              {(['correction', ...(proposal.quote.receiptDraft ? ['receipt'] : []),
                ...(proposal.quote.reversalDraft ? ['reversal'] : []), ...(proposal.quote.adjustmentDraft ? ['adjustment'] : [])]).map((phase) => {
                const { mode: _mode, ...inputWithoutMode } = proposal.input;
                void _mode;
                return (
                  <EmbeddedComplianceSubmitter
                    key={phase}
                    copy={copy}
                    language={language}
                    activeBranchId={activeBranchId}
                    reviewerRole={reviewer}
                    targetKind="accrualCorrection"
                    businessRef={accounts.find((account) => account.id === proposal.input.accountId)?.accountNumber}
                    amount={proposal.quote.netDelta}
                    target={{ phase, ...inputWithoutMode }}
                    title={phaseTitles[phase]}
                  />
                );
              })}
            </>
          )}
        </>
      )}
      {reviewer === 'checker' && (ready.length === 0 ? <p className="workspace-muted">{copy.customerNoPolicyDecisions}</p> :
        ready.map(({ plan, byPhase }) => (
          <div className="workspace-row-actions" key={plan.quoteHash}>
            <span>{accounts.find((account) => account.id === plan.input.accountId)?.accountNumber} · {displayFormat.calendarValue(plan.input.valueDate)} · {plan.input.reason}</span>
            <button type="button" className="btn btn-primary" disabled={busy}
              onClick={() => void send({
                command: 'executeAccrualCorrection', input: plan.input, expectedQuoteHash: plan.quoteHash,
                correctionDecisionId: byPhase.get('correction'), receiptDecisionId: byPhase.get('receipt'),
                reversalDecisionId: byPhase.get('reversal'), adjustmentDecisionId: byPhase.get('adjustment'),
              })}>
              {copy.customerExecuteAccrualCorrection}
            </button>
          </div>
        )))}
    </section>
  );
}
