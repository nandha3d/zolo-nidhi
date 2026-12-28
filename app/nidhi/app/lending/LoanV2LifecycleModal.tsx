'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState, type FormEvent } from 'react';
import EmbeddedComplianceSubmitter, { type RecordedPolicyDecisionResult } from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import { ActionButton, InlineNotice, ModalDialog } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { securityLabel, securityOptions } from './loanSecurityOptions';
import type { LendingData } from './CustomerLendingClient';

type WorkflowFields = {
  copy: typeof en.nidhi;
  language: string;
  activeBranchId: string;
  reviewerRole: 'maker' | 'checker';
  businessDate: string;
  busy: boolean;
  errorMessage?: string | null;
  onClose: () => void;
  run: (payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
};
type ActiveScheme = NonNullable<LendingData['canonicalLoanSchemes']>[number];
export type LoanV2DraftSeed = NonNullable<LendingData['loanDrafts']>[number];
type ScheduleRow = {
  instalmentNo: number;
  dueDate: string;
  openingPrincipal: string;
  principalComponent: string;
  interestComponent: string;
  totalDue: string;
};
const field = (data: FormData, name: string) => String(data.get(name) ?? '').trim();

export function LoanV2SanctionModal({
  data,
  schemes,
  initialCustomerId,
  initialDraft,
  ...props
}: WorkflowFields & {
  data: LendingData;
  schemes: ActiveScheme[];
  initialCustomerId?: string;
  initialDraft?: LoanV2DraftSeed | null;
}) {
  const { copy, businessDate, busy, run, onClose } = props;
  const defaultSchemeId =
    initialDraft?.schemeVersionId && schemes.some(row => row.id === initialDraft.schemeVersionId)
      ? initialDraft.schemeVersionId
      : (schemes[0]?.id ?? '');
  const defaultCustomerId =
    initialDraft?.customerId && data.approvedMembers.some(row => row.customerId === initialDraft.customerId)
      ? initialDraft.customerId
      : initialCustomerId && data.approvedMembers.some(row => row.customerId === initialCustomerId)
        ? initialCustomerId
        : (data.approvedMembers[0]?.customerId ?? '');

  const [schemeId, setSchemeId] = useState(defaultSchemeId);
  const [customerId, setCustomerId] = useState(defaultCustomerId);
  const [loanCode, setLoanCode] = useState(initialDraft?.loanCode ?? '');
  const [collateralId, setCollateralId] = useState(initialDraft?.collateralId ?? '');
  const [principal, setPrincipal] = useState(initialDraft?.requestedPrincipal ?? '');
  const [tenure, setTenure] = useState(initialDraft?.tenureMonths ? String(initialDraft.tenureMonths) : '');
  const [startDate, setStartDate] = useState(businessDate);
  const [draftSaved, setDraftSaved] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [quote, setQuote] = useState<{
    target: Record<string, unknown>;
    reference: string;
    memberNumber: string;
    assessedValue: string;
    memberExposureCap: string;
    ltvPct: string;
    maxAllowedRatePct: string;
    maximum: string;
    total: string;
    quoteHash: string;
    review: boolean;
    remaining: string | null;
    schedule: ScheduleRow[];
  } | null>(null);
  const [decision, setDecision] = useState<RecordedPolicyDecisionResult>();
  const scheme = schemes.find(row => row.id === schemeId);
  const collateral = securityOptions(data, customerId, scheme?.collateralClass);

  function resetQuote() {
    setQuote(null);
    setDecision(undefined);
    setDraftSaved(false);
    setLocalError(null);
  }

  async function saveDraft() {
    if (!scheme) return;
    if (!loanCode.trim() || !principal.trim() || !tenure.trim()) {
      setLocalError(copy.securityDraftFields);
      return;
    }
    setLocalError(null);
    setDraftSaved(false);
    const saved = await run({
      command: 'saveLoanApplicationDraft',
      ...(initialDraft?.draftId ? { draftId: initialDraft.draftId } : {}),
      loanCode: loanCode.trim().toUpperCase(),
      customerId,
      collateralClass: scheme.collateralClass,
      requestedPrincipal: principal.trim(),
      tenureMonths: Number(tenure),
      annualRatePct: Number(scheme.annualRatePct),
      generation: 'LOAN_V2',
      schemeVersionId: scheme.id,
    });
    if (saved) setDraftSaved(true);
  }

  async function price(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scheme) return;
    const cleanLoanCode = loanCode.trim().toUpperCase();
    const cleanCollateralId = collateralId.trim();
    if (!cleanCollateralId) {
      setLocalError(scheme.collateralClass === 'FD_LIEN' ? copy.securedDepositMissing : copy.securedCollateralRequired);
      return;
    }
    const target = {
      customerId,
      collateralClass: scheme.collateralClass,
      collateralId: cleanCollateralId,
      requestedPrincipal: principal.trim(),
      tenureMonths: Number(tenure),
      startDate,
    };
    resetQuote();
    const result = await run({ command: 'quoteLoan', ...target, schemeVersionId: scheme.id });
    if (!result || typeof result.quoteHash !== 'string') return;
    setQuote({
      reference: cleanLoanCode,
      memberNumber: String(result.memberNumber ?? '-'),
      assessedValue: String(result.assessedValue ?? '-'),
      memberExposureCap: String(result.memberExposureCap ?? '-'),
      ltvPct: String(result.ltvPct ?? '-'),
      maxAllowedRatePct: String(result.maxAllowedRatePct ?? '-'),
      maximum: String(result.maxEligibleAmount ?? '-'),
      total: String(result.totalPayable ?? '-'),
      quoteHash: result.quoteHash,
      review: result.eligibilityReviewRequired === true,
      remaining: typeof result.statutoryRemaining === 'string' ? result.statutoryRemaining : null,
      schedule: Array.isArray(result.schedule) ? (result.schedule as ScheduleRow[]) : [],
      target: {
        ...target,
        loanCode: cleanLoanCode,
        lendingTermsId: result.lendingTermsId,
        policyVersionId: result.policyVersionId,
        annualRatePct: Number(result.annualRatePct),
        v2: { schemeVersionId: scheme.id, expectedQuoteHash: result.quoteHash },
      },
    });
  }

  return <ModalDialog open onClose={onClose} title={copy.uiV2SanctionLoan} icon="calculate" size="lg" closeLabel={copy.uiClose}>
    <InlineNotice tone="info" message={`${copy.customerLoanQuoteNote} ${copy.securityHelp}`} />
    {(localError || props.errorMessage) && <InlineNotice tone="danger" message={localError || props.errorMessage || ''} />}
    {draftSaved && <InlineNotice tone="success" message={copy.dividendSaved} />}
    <form className="workspace-form-grid" onSubmit={event => void price(event)}>
      <label className="workspace-field"><span>{copy.loanCode}</span><input name="loanCode" className="form-control" value={loanCode} onChange={e => { setLoanCode(e.target.value); resetQuote(); }} required /></label>
      <label className="workspace-field"><span>{copy.dep.schemeNameLabel}</span><select className="form-control" value={schemeId} onChange={event => { setSchemeId(event.target.value); setCollateralId(''); resetQuote(); }}>
        {schemes.map(row => <option key={row.id} value={row.id}>{row.name} · {securityLabel(copy, row.collateralClass)} · {row.annualRatePct}%</option>)}
      </select></label>
      <label className="workspace-field"><span>{copy.members}</span><select className="form-control" value={customerId} onChange={event => { setCustomerId(event.target.value); setCollateralId(''); resetQuote(); }}>
        {data.approvedMembers.map(row => <option key={row.id} value={row.customerId}>{row.memberNumber} · {row.name}</option>)}
      </select></label>
      <label className="workspace-field"><span>{scheme ? securityLabel(copy, scheme.collateralClass) : copy.collateralClass}</span><select key={`${schemeId}:${customerId}`} name="collateral" className="form-control" value={collateralId} onChange={e => { setCollateralId(e.target.value); resetQuote(); }} required>
        <option value="">{copy.customerNone}</option>{collateral.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select></label>
      <label className="workspace-field"><span>{copy.requestedPrincipal}</span><input name="principal" inputMode="decimal" className="form-control" value={principal} onChange={e => { setPrincipal(e.target.value); resetQuote(); }} required /></label>
      <label className="workspace-field"><span>{copy.tenureMonths}</span><input name="tenure" type="number" min={scheme?.minTenureMonths} max={scheme?.maxTenureMonths} className="form-control" value={tenure} onChange={e => { setTenure(e.target.value); resetQuote(); }} required /></label>
      <label className="workspace-field"><span>{copy.opsValueDate}</span><input name="startDate" type="date" value={startDate} onChange={e => { setStartDate(e.target.value); resetQuote(); }} className="form-control" required /></label>
      {!collateral.length && <small className="workspace-muted">{scheme?.collateralClass === 'FD_LIEN' ? copy.securedNoEligibleFd : copy.securedNoEligibleCollateral}</small>}
      <div className="workspace-form-actions workspace-field--full">
        <ActionButton type="submit" size="sm" disabled={busy || collateral.length === 0}>{copy.quoteLoanBtn}</ActionButton>
        {props.reviewerRole === 'maker' && (
          <ActionButton type="button" variant="secondary" size="sm" disabled={busy || !scheme || !customerId} onClick={() => void saveDraft()}>
            {copy.memberOnboarding.initiateLoanApplicationBtn}
          </ActionButton>
        )}
      </div>
    </form>
    {quote && <div className="workspace-stack">
      {quote.review && <InlineNotice tone="warning" message={copy.wp28CheckReviewRequired} />}
      <dl className="workspace-kv-list">
        <div><dt>{copy.memberNumber}</dt><dd>{quote.memberNumber}</dd></div>
        <div><dt>{copy.securityValue}</dt><dd>{quote.assessedValue}</dd></div>
        <div><dt>{copy.memberExposureCap}</dt><dd>{quote.memberExposureCap}</dd></div>
        <div><dt>{copy.securityRemaining}</dt><dd>{quote.remaining ?? copy.wp28CheckReviewRequired}</dd></div>
        <div><dt>{copy.quoteMaxEligible}</dt><dd>{quote.maximum}</dd></div>
        <div><dt>{copy.quoteLtvPct}</dt><dd>{quote.ltvPct}%</dd></div>
        <div><dt>{copy.quoteMaxAllowedRate}</dt><dd>{quote.maxAllowedRatePct}%</dd></div>
        <div><dt>{copy.quoteTotalPayable}</dt><dd>{quote.total}</dd></div>
        <div><dt>{copy.approvalHash}</dt><dd><code>{quote.quoteHash.slice(0, 16)}...</code></dd></div>
      </dl>
      {quote.schedule.length > 0 && (
        <div className="table-container workspace-subtable">
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>{copy.opsValueDate}</th>
                <th>{copy.quoteOpeningPrincipal}</th>
                <th>{copy.quotePrincipalDue}</th>
                <th>{copy.quoteInterestDue}</th>
                <th>{copy.quoteTotalDue}</th>
              </tr>
            </thead>
            <tbody>
              {quote.schedule.map((row) => (
                <tr key={row.instalmentNo}>
                  <td>{row.instalmentNo}</td>
                  <td>{row.dueDate}</td>
                  <td>{row.openingPrincipal}</td>
                  <td>{row.principalComponent}</td>
                  <td>{row.interestComponent}</td>
                  <td>{row.totalDue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
  const displayFormat = useWorkspaceFormats();
  const { copy, busy, run, onClose } = props;
  const [operation, setOperation] = useState('REPAYMENT');
  const [channel, setChannel] = useState<'BANK_TRANSFER' | 'UPI' | 'CHEQUE' | 'BRANCH_CASH' | 'AGENT_CASH' | 'PORTAL_INITIATED'>('BANK_TRANSFER');
  const [lineId, setLineId] = useState('');
  const [requestKey, setRequestKey] = useState(() => `lv2-pay-${crypto.randomUUID()}`);
  const [postedReceiptRef, setPostedReceiptRef] = useState<string | null>(null);
  const [quote, setQuote] = useState<{
    target: Record<string, unknown>;
    decisionRef: unknown;
    amount: string;
    principal: string;
    interest: string;
    penalty: string;
    fee: string;
    expiresAt: string | null;
    appliedRatePct?: string;
    matchedSlabLabel?: string | null;
  } | null>(null);
  const [decision, setDecision] = useState<RecordedPolicyDecisionResult>();
  const credits = bankLines.filter(line => line.direction === 'CREDIT' && line.reference);
  const line = credits.find(entry => entry.id === lineId);
  const channelDisabled = channel !== 'BANK_TRANSFER';

  function resetQuote() {
    setQuote(null);
    setDecision(undefined);
    setPostedReceiptRef(null);
    setRequestKey(`lv2-pay-${crypto.randomUUID()}`);
  }

  async function price(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (channelDisabled) return;
    const data = new FormData(event.currentTarget);
    const input = { loanId: loan.loanId, requestKey, operation,
      businessDate: line?.valueDate ?? line?.postingDate ?? field(data, 'businessDate'),
      ...(operation === 'REPAYMENT' ? { amount: line?.amount ?? field(data, 'amount') } : {}) };
    setQuote(null);
    setDecision(undefined);
    setPostedReceiptRef(null);
    const result = await run({ command: 'quoteV2LoanPayment', input, settlementLineId: line?.id });
    if (!result || typeof result.quoteHash !== 'string' || !result.amounts || typeof result.amounts !== 'object') return;
    const amounts = result.amounts as { principal: string; interest: string; penalty?: string; fee?: string };
    setQuote({
      target: { quote: input, expectedQuoteHash: result.quoteHash, settlementLineId: line?.id },
      amount: String(result.amount),
      principal: amounts.principal,
      interest: amounts.interest,
      penalty: amounts.penalty ?? '0.00',
      fee: amounts.fee ?? '0.00',
      expiresAt: typeof result.expiresAt === 'string' ? result.expiresAt : null,
      decisionRef: result.decisionRef,
      appliedRatePct: typeof result.appliedRatePct === 'string' ? result.appliedRatePct : undefined,
      matchedSlabLabel: typeof result.matchedSlabLabel === 'string' ? result.matchedSlabLabel : null,
    });
  }

  return <ModalDialog open onClose={onClose} title={copy.wp28OpCollectionLoanRepayment} subtitle={loan.loanCode} icon="payments" size="md" closeLabel={copy.uiClose}>
    {props.errorMessage && <InlineNotice tone="danger" message={props.errorMessage} />}
    <form className="workspace-form-grid" onSubmit={event => void price(event)} onChange={resetQuote}>
      <label className="workspace-field"><span>{copy.customerActionsLabel}</span><select className="form-control" value={operation} onChange={event => { setOperation(event.target.value); resetQuote(); }}>
        <option value="REPAYMENT">{copy.manualMatchLoanRepayment}</option><option value="FORECLOSURE">{copy.foreclosureQuoteAction}</option>
      </select></label>
      <label className="workspace-field"><span>{copy.lv2ChannelLabel}</span><select className="form-control" value={channel} onChange={event => { setChannel(event.target.value as typeof channel); resetQuote(); }}>
        <option value="BANK_TRANSFER">{copy.lv2ChannelBank}</option>
        <option value="UPI">{copy.lv2ChannelUpi}</option>
        <option value="CHEQUE">{copy.lv2ChannelCheque}</option>
        <option value="BRANCH_CASH">{copy.lv2ChannelBranchCash}</option>
        <option value="AGENT_CASH">{copy.lv2ChannelAgentCash}</option>
        <option value="PORTAL_INITIATED">{copy.lv2ChannelPortal}</option>
      </select></label>
      {channelDisabled && <InlineNotice tone="warning" message={copy.lv2ChannelDisabledHint} />}
      {!channelDisabled && <label className="workspace-field"><span>{copy.customerBankLineLabel}</span><select className="form-control" value={lineId} onChange={event => { setLineId(event.target.value); resetQuote(); }}>
        <option value="">{copy.customerNone}</option>
        {credits.map(entry => <option key={entry.id} value={entry.id}>{entry.reference} · {entry.valueDate ?? entry.postingDate} · {displayFormat.value(entry.amount)} · {entry.bankLabel}</option>)}
      </select></label>}
      {!channelDisabled && !line && <label className="workspace-field"><span>{copy.opsValueDate}</span><input name="businessDate" type="date" defaultValue={props.businessDate} className="form-control" required /></label>}
      {!channelDisabled && !line && operation === 'REPAYMENT' && <label className="workspace-field"><span>{copy.customerCollectionAmountLabel}</span><input name="amount" inputMode="decimal" className="form-control" required /></label>}
      <ActionButton type="submit" size="sm" disabled={busy || channelDisabled}>{copy.opsQuote}</ActionButton>
    </form>
    {quote && <div className="workspace-stack">
      <div className="table-scroll">
        <table className="data-table">
          <tbody>
            <tr><th>{copy.lv2PaymentRefLabel}</th><td>{requestKey}</td></tr>
            <tr><th>{copy.lv2BreakdownPrincipal}</th><td>{quote.principal}</td></tr>
            <tr><th>{copy.lv2BreakdownInterest}</th><td>{quote.interest}</td></tr>
            <tr><th>{copy.lv2BreakdownPenalty}</th><td>{quote.penalty}</td></tr>
            <tr><th>{copy.lv2BreakdownFee}</th><td>{quote.fee}</td></tr>
            <tr><th>{copy.lv2BreakdownTotal}</th><td>{quote.amount}</td></tr>
            {quote.expiresAt && <tr><th>{copy.lv2QuoteExpiresAt}</th><td>{quote.expiresAt}</td></tr>}
            {quote.appliedRatePct && <tr><th>{copy.uiLoanAppliedRate}</th><td>{quote.appliedRatePct}%{quote.matchedSlabLabel ? ` (${quote.matchedSlabLabel})` : ''}</td></tr>}
          </tbody>
        </table>
      </div>
      {postedReceiptRef && (
        <div className="workspace-stack">
          <InlineNotice tone="success" message={`${copy.lv2ReceiptRefLabel}: ${postedReceiptRef}`} />
          <ActionButton size="sm" variant="secondary" icon="print" onClick={() => window.print()}>{copy.lv2PrintReceipt}</ActionButton>
        </div>
      )}
      {!postedReceiptRef && Boolean(quote.decisionRef) && <>
        <EmbeddedComplianceSubmitter copy={copy} language={props.language} activeBranchId={props.activeBranchId}
          reviewerRole={props.reviewerRole} title={copy.wp28OpCollectionLoanRepayment} targetKind="loanV2BankPayment"
          target={quote.target} businessRef={loan.loanCode} amount={quote.amount} onRecorded={setDecision} />
        {props.reviewerRole === 'checker' && <ActionButton size="sm" disabled={busy || !decision} onClick={() => {
          void run({ command: 'executeV2LoanPayment', input: quote.target, decisionId: decision?.id, workflowRequestId: decision?.workflowRequestId })
            .then(result => {
              if (!result) return;
              if (typeof result.eventId === 'string') setPostedReceiptRef(result.eventId);
              else onClose();
            });
        }}>{copy.wp28ExecuteApprovedBtn}</ActionButton>}
      </>}
    </div>}
  </ModalDialog>;
}

export function LoanV2TrancheModal({ loan, bankLines, ...props }: WorkflowFields & {
  loan: LendingData['loans'][number]; bankLines: LendingData['bankLines'];
}) {
  const displayFormat = useWorkspaceFormats();
  const { copy, busy, run, onClose } = props;
  const [lineId, setLineId] = useState('');
  const [requestKey, setRequestKey] = useState('');
  const [quote, setQuote] = useState<{
    target: Record<string, unknown>;
    decisionRef: unknown;
    amount: string;
    newTotalDisbursed: string;
    newLtvPct: string;
    remainingExposureCap: string;
  } | null>(null);
  const [decision, setDecision] = useState<RecordedPolicyDecisionResult>();
  const debits = bankLines.filter(line => line.direction === 'DEBIT' && line.reference);
  const line = debits.find(entry => entry.id === lineId);

  async function price(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const key = requestKey.trim() || line?.id || '';
    if (!key) return;
    const input = {
      loanId: loan.loanId,
      requestKey: key,
      businessDate: line?.valueDate ?? line?.postingDate ?? field(formData, 'businessDate'),
      amount: line?.amount ?? field(formData, 'amount'),
      ...(line ? { settlementLineId: line.id } : {}),
    };
    setQuote(null);
    setDecision(undefined);
    const result = await run({ command: 'quoteV2LoanTranche', input });
    if (!result || typeof result.quoteHash !== 'string') return;
    setQuote({
      target: {
        quote: {
          loanId: input.loanId,
          requestKey: input.requestKey,
          businessDate: input.businessDate,
          amount: input.amount,
        },
        expectedQuoteHash: result.quoteHash,
        settlementLineId: line?.id,
      },
      amount: String(result.amount),
      newTotalDisbursed: String(result.newTotalDisbursed),
      newLtvPct: String(result.newLtvPct),
      remainingExposureCap: String(result.remainingExposureCap),
      decisionRef: result.decisionRef,
    });
  }

  return <ModalDialog open onClose={onClose} title={copy.uiLoanDisburseTranche} subtitle={loan.loanCode} icon="payments" size="md" closeLabel={copy.uiClose}>
    {props.errorMessage && <InlineNotice tone="danger" message={props.errorMessage} />}
    <form className="workspace-form-grid" onSubmit={event => void price(event)} onChange={() => { setQuote(null); setDecision(undefined); }}>
      <label className="workspace-field">
        <span>{copy.opsRequestRef}</span>
        <input
          name="requestKey"
          className="form-control"
          value={requestKey}
          onChange={e => setRequestKey(e.target.value)}
          required={!line}
        />
      </label>
      <label className="workspace-field">
        <span>{copy.customerBankLineLabel}</span>
        <select className="form-control" value={lineId} onChange={event => setLineId(event.target.value)}>
          <option value="">{copy.customerNone}</option>
          {debits.map(entry => (
            <option key={entry.id} value={entry.id}>
              {entry.reference} · {entry.valueDate ?? entry.postingDate} · {displayFormat.value(entry.amount)} · {entry.bankLabel}
            </option>
          ))}
        </select>
      </label>
      {!line && <label className="workspace-field"><span>{copy.opsValueDate}</span><input name="businessDate" type="date" defaultValue={props.businessDate} className="form-control" required /></label>}
      {!line && <label className="workspace-field"><span>{copy.requestedPrincipal}</span><input name="amount" inputMode="decimal" className="form-control" required /></label>}
      <ActionButton type="submit" size="sm" disabled={busy}>{copy.opsQuote}</ActionButton>
    </form>
    {quote && <div className="workspace-stack">
      <InlineNotice
        tone="info"
        message={`${copy.uiLoanTrancheNewTotal} ${quote.newTotalDisbursed} · ${copy.uiLoanTrancheNewLtv} ${quote.newLtvPct}% · ${copy.uiLoanTrancheRemainingCap} ${quote.remainingExposureCap}`}
      />
      {Boolean(quote.decisionRef) && <>
        <EmbeddedComplianceSubmitter
          copy={copy}
          language={props.language}
          activeBranchId={props.activeBranchId}
          reviewerRole={props.reviewerRole}
          title={copy.wp28OpDisburseLoanTranche}
          targetKind="disburseLoanTranche"
          target={quote.target}
          businessRef={loan.loanCode}
          amount={quote.amount}
          onRecorded={setDecision}
        />
        {props.reviewerRole === 'checker' && (
          <ActionButton
            size="sm"
            disabled={busy || !decision}
            onClick={() => {
              void run({
                command: 'executeV2LoanTranche',
                input: quote.target,
                decisionId: decision?.id,
                workflowRequestId: decision?.workflowRequestId,
              }).then(result => { if (result) onClose(); });
            }}
          >
            {copy.wp28ExecuteApprovedBtn}
          </ActionButton>
        )}
      </>}
    </div>}
  </ModalDialog>;
}
