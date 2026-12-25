'use client';

import { useState, type FormEvent } from 'react';
import EmbeddedComplianceSubmitter, { type RecordedPolicyDecisionResult } from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import { ActionButton, InlineNotice, ModalDialog } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { LendingData } from './CustomerLendingClient';

type WorkflowFields = {
  copy: typeof en.nidhi;
  language: string;
  activeBranchId: string;
  reviewerRole: 'maker' | 'checker';
  businessDate: string;
  busy: boolean;
  onClose: () => void;
  run: (payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
};
type ActiveScheme = NonNullable<LendingData['canonicalLoanSchemes']>[number];
const field = (data: FormData, name: string) => String(data.get(name) ?? '').trim();

export function LoanV2SanctionModal({ data, schemes, ...props }: WorkflowFields & { data: LendingData; schemes: ActiveScheme[] }) {
  const { copy, businessDate, busy, run, onClose } = props;
  const [schemeId, setSchemeId] = useState(schemes[0]?.id ?? '');
  const [customerId, setCustomerId] = useState(data.approvedMembers[0]?.customerId ?? '');
  const [quote, setQuote] = useState<{ target: Record<string, unknown>; reference: string; total: string } | null>(null);
  const [decision, setDecision] = useState<RecordedPolicyDecisionResult>();
  const scheme = schemes.find(row => row.id === schemeId);
  const collateral = scheme?.collateralClass === 'FD_LIEN'
    ? data.unencumberedFds.filter(row => row.customerId === customerId).map(row => ({ id: row.id, label: row.accountNumber }))
    : data.collateralCustody.filter(row => row.customerId === customerId && row.collateralClass === scheme?.collateralClass &&
        row.custodyVerified && !row.discrepancyFlagged && !['RELEASED', 'DISPOSED'].includes(row.status))
      .map(row => ({ id: row.collateralRecordId, label: row.barcode }));

  async function price(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scheme) return;
    const data = new FormData(event.currentTarget);
    const target = {
      customerId, collateralClass: scheme.collateralClass, collateralId: field(data, 'collateral'),
      requestedPrincipal: field(data, 'principal'), tenureMonths: Number(field(data, 'tenure')), startDate: field(data, 'startDate'),
    };
    const loanCode = field(data, 'loanCode');
    setQuote(null);
    setDecision(undefined);
    const result = await run({ command: 'quoteLoan', ...target, schemeVersionId: scheme.id });
    if (!result || typeof result.quoteHash !== 'string') return;
    setQuote({ reference: loanCode, total: String(result.totalPayable), target: {
      ...target, loanCode, lendingTermsId: result.lendingTermsId, policyVersionId: result.policyVersionId,
      annualRatePct: Number(result.annualRatePct), v2: { schemeVersionId: scheme.id, expectedQuoteHash: result.quoteHash },
    } });
  }

  return <ModalDialog open onClose={onClose} title={copy.uiV2SanctionLoan} icon="calculate" size="lg" closeLabel={copy.uiClose}>
    <form className="workspace-form-grid" onSubmit={event => void price(event)} onChange={() => { setQuote(null); setDecision(undefined); }}>
      <label className="workspace-field"><span>{copy.loanCode}</span><input name="loanCode" className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.dep.schemeNameLabel}</span><select className="form-control" value={schemeId} onChange={event => setSchemeId(event.target.value)}>
        {schemes.map(row => <option key={row.id} value={row.id}>{row.name} · {row.annualRatePct}%</option>)}
      </select></label>
      <label className="workspace-field"><span>{copy.members}</span><select className="form-control" value={customerId} onChange={event => setCustomerId(event.target.value)}>
        {data.approvedMembers.map(row => <option key={row.id} value={row.customerId}>{row.memberNumber} · {row.name}</option>)}
      </select></label>
      <label className="workspace-field"><span>{copy.collateralCustodyTab}</span><select key={`${schemeId}:${customerId}`} name="collateral" className="form-control" required>
        <option value="">{copy.customerNone}</option>{collateral.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select></label>
      <label className="workspace-field"><span>{copy.requestedPrincipal}</span><input name="principal" inputMode="decimal" className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.tenureMonths}</span><input name="tenure" type="number" min={scheme?.minTenureMonths} max={scheme?.maxTenureMonths} className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.opsValueDate}</span><input name="startDate" type="date" defaultValue={businessDate} className="form-control" required /></label>
      <ActionButton type="submit" size="sm" disabled={busy || collateral.length === 0}>{copy.quoteLoanBtn}</ActionButton>
    </form>
    {quote && <div className="workspace-stack">
      <InlineNotice tone="info" message={`${copy.quoteTotalPayable} · ${quote.total}`} />
      <EmbeddedComplianceSubmitter copy={copy} language={props.language} activeBranchId={props.activeBranchId}
        reviewerRole={props.reviewerRole} title={copy.uiV2SanctionLoan} targetKind="sanctionLoan" target={quote.target}
        businessRef={quote.reference} amount={String(quote.target.requestedPrincipal)} onRecorded={setDecision} />
      {props.reviewerRole === 'checker' && <ActionButton size="sm" disabled={busy || !decision} onClick={() => {
        void run({ command: 'sanctionLoan', ...quote.target, decisionId: decision?.id, workflowRequestId: decision?.workflowRequestId })
          .then(result => { if (result) onClose(); });
      }}>{copy.wp28ExecuteApprovedBtn}</ActionButton>}
    </div>}
  </ModalDialog>;
}

export function LoanV2PaymentModal({ loan, bankLines, ...props }: WorkflowFields & {
  loan: LendingData['loans'][number]; bankLines: LendingData['bankLines'];
}) {
  const { copy, busy, run, onClose } = props;
  const [operation, setOperation] = useState('REPAYMENT');
  const [lineId, setLineId] = useState('');
  const [quote, setQuote] = useState<{ target: Record<string, unknown>; decisionRef: unknown; amount: string; principal: string; interest: string } | null>(null);
  const [decision, setDecision] = useState<RecordedPolicyDecisionResult>();
  const credits = bankLines.filter(line => line.direction === 'CREDIT' && line.reference);
  const line = credits.find(entry => entry.id === lineId);

  async function price(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const input = { loanId: loan.loanId, requestKey: line?.id ?? loan.loanId, operation,
      businessDate: line?.valueDate ?? line?.postingDate ?? field(data, 'businessDate'),
      ...(operation === 'REPAYMENT' ? { amount: line?.amount ?? field(data, 'amount') } : {}) };
    setQuote(null);
    setDecision(undefined);
    const result = await run({ command: 'quoteV2LoanPayment', input, settlementLineId: line?.id });
    if (!result || typeof result.quoteHash !== 'string' || !result.amounts || typeof result.amounts !== 'object') return;
    const amounts = result.amounts as { principal: string; interest: string };
    setQuote({ target: { quote: input, expectedQuoteHash: result.quoteHash, settlementLineId: line?.id },
      amount: String(result.amount), ...amounts, decisionRef: result.decisionRef });
  }

  return <ModalDialog open onClose={onClose} title={copy.wp28OpCollectionLoanRepayment} subtitle={loan.loanCode} icon="payments" size="md" closeLabel={copy.uiClose}>
    <form className="workspace-form-grid" onSubmit={event => void price(event)} onChange={() => { setQuote(null); setDecision(undefined); }}>
      <label className="workspace-field"><span>{copy.customerActionsLabel}</span><select className="form-control" value={operation} onChange={event => setOperation(event.target.value)}>
        <option value="REPAYMENT">{copy.manualMatchLoanRepayment}</option><option value="FORECLOSURE">{copy.foreclosureQuoteAction}</option>
      </select></label>
      <label className="workspace-field"><span>{copy.customerBankLineLabel}</span><select className="form-control" value={lineId} onChange={event => setLineId(event.target.value)}>
        <option value="">{copy.customerNone}</option>
        {credits.map(entry => <option key={entry.id} value={entry.id}>{entry.reference} · {entry.valueDate ?? entry.postingDate} · {entry.amount} · {entry.bankLabel}</option>)}
      </select></label>
      {!line && <label className="workspace-field"><span>{copy.opsValueDate}</span><input name="businessDate" type="date" defaultValue={props.businessDate} className="form-control" required /></label>}
      {!line && operation === 'REPAYMENT' && <label className="workspace-field"><span>{copy.customerCollectionAmountLabel}</span><input name="amount" inputMode="decimal" className="form-control" required /></label>}
      <ActionButton type="submit" size="sm" disabled={busy}>{copy.opsQuote}</ActionButton>
    </form>
    {quote && <div className="workspace-stack">
      <InlineNotice tone="info" message={`${copy.quotePrincipalDue} ${quote.principal} · ${copy.quoteInterestDue} ${quote.interest} · ${copy.quoteTotalDue} ${quote.amount}`} />
      {Boolean(quote.decisionRef) && <>
        <EmbeddedComplianceSubmitter copy={copy} language={props.language} activeBranchId={props.activeBranchId}
          reviewerRole={props.reviewerRole} title={copy.wp28OpCollectionLoanRepayment} targetKind="loanV2BankPayment"
          target={quote.target} businessRef={loan.loanCode} amount={quote.amount} onRecorded={setDecision} />
        {props.reviewerRole === 'checker' && <ActionButton size="sm" disabled={busy || !decision} onClick={() => {
          void run({ command: 'executeV2LoanPayment', input: quote.target, decisionId: decision?.id, workflowRequestId: decision?.workflowRequestId })
            .then(result => { if (result) onClose(); });
        }}>{copy.wp28ExecuteApprovedBtn}</ActionButton>}
      </>}
    </div>}
  </ModalDialog>;
}
