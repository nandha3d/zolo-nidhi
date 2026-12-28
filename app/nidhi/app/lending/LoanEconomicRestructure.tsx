'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState, type FormEvent } from 'react';
import { ActionButton, DataTable, ModalDialog, PanelCard } from '@/components/nidhi/ui';
import EvidenceUploader, { type UploadedWorkflowArtifact } from '@/components/nidhi/workflow/EvidenceUploader';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_WORKFLOWS_API_PATH } from '@/lib/nidhi/edition';
import type { LendingData } from './CustomerLendingClient';

type Loan = LendingData['loans'][number];
type Approval = LendingData['pendingEconomicApprovals'][number];
type Copy = typeof en.nidhi;
type Run = (payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
type Common = { copy: Copy; activeBranchId: string; busy: boolean; run: Run };

export function LoanEconomicProposal({ copy, activeBranchId, busy, run, close, loans, schemes, businessDate }:
  Common & { close: () => void; loans: Loan[]; schemes: NonNullable<LendingData['canonicalLoanSchemes']>; businessDate: string }) {
  const [loanId, setLoanId] = useState('');
  const [schemeId, setSchemeId] = useState('');
  const [amendment, setAmendment] = useState<UploadedWorkflowArtifact>();
  const [policy, setPolicy] = useState<UploadedWorkflowArtifact>();
  const loan = loans.find(row => row.loanId === loanId);
  const available = schemes.filter(scheme => scheme.collateralClass === loan?.collateralClass && scheme.status === 'ACTIVE' &&
    scheme.pricingMethod === 'REDUCING_BALANCE_V2' && scheme.effectiveFrom <= businessDate && scheme.effectiveTo > businessDate);
  const scheme = available.find(row => row.id === schemeId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!loan || !scheme || !amendment || !policy) return;
    const values = new FormData(event.currentTarget);
    const response = await run({ command: 'proposeV2LoanRestructure', loanId, schemeVersionId: scheme.id,
      tenureMonths: Number(values.get('tenure')), businessDate, reason: values.get('reason'),
      amendmentEvidenceId: amendment.evidenceId, policyEvidenceId: policy.evidenceId });
    if (response) close();
  }

  return <ModalDialog open title={copy.uiEconomicRestructure} onClose={close} closeLabel={copy.uiClose} size="lg">
    <form className="workspace-stack" onSubmit={submit}>
      <label className="workspace-field"><span>{copy.loanCode}</span>
        <select className="form-control" required value={loanId} onChange={event => {
          setLoanId(event.target.value);
          setSchemeId('');
          setAmendment(undefined);
          setPolicy(undefined);
        }}>
          <option value="">{copy.customerNone}</option>
          {loans.map(row => <option key={row.loanId} value={row.loanId}>{row.loanCode} · {row.memberName}</option>)}
        </select>
      </label>
      <label className="workspace-field"><span>{copy.ph4CanonicalLoanSchemesTitle}</span>
        <select className="form-control" required value={schemeId} onChange={event => setSchemeId(event.target.value)}>
          <option value="">{copy.customerNone}</option>
          {available.map(row => <option key={row.id} value={row.id}>{row.name} · {row.annualRatePct}%</option>)}
        </select>
      </label>
      <label className="workspace-field"><span>{copy.tenureMonths}</span>
        <input name="tenure" type="number" className="form-control" required min={scheme?.minTenureMonths} max={scheme?.maxTenureMonths} />
      </label>
      <label className="workspace-field"><span>{copy.notesLabel}</span>
        <textarea name="reason" className="form-control" required minLength={8} maxLength={255} />
      </label>
      {loan && <div className="workspace-grid-2" key={loan.loanId}>
        <EvidenceUploader copy={copy} activeBranchId={activeBranchId} category="DOCUMENT" subjectRef={loan.loanId}
          label={copy.uiBorrowerAmendmentEvidence} legalHold artifacts={amendment ? [amendment] : []} onUploaded={setAmendment} />
        <EvidenceUploader copy={copy} activeBranchId={activeBranchId} category="DOCUMENT" subjectRef={loan.loanId}
          label={copy.uiRestructurePolicyEvidence} legalHold artifacts={policy ? [policy] : []} onUploaded={setPolicy} />
      </div>}
      <ActionButton type="submit" size="sm" disabled={busy || !loan || !scheme || !amendment || !policy}>
        {copy.wp28SubmitForReviewBtn}
      </ActionButton>
    </form>
  </ModalDialog>;
}

export function LoanEconomicApprovals({ copy, activeBranchId, busy, run, approvals, allowApproval, businessDate }:
  Common & { approvals: Approval[]; allowApproval: boolean; businessDate: string }) {
  const displayFormat = useWorkspaceFormats();
  const [selected, setSelected] = useState<Approval | null>(null);
  if (!approvals.length) return null;
  return <PanelCard variant="elevated" size="md" icon="receipt_long" title={copy.uiReviewEconomicRestructure}>
    <DataTable copy={copy} rowKey={row => row.approvalId} rows={approvals} columns={[
      { key: 'loan', label: copy.loanCode, render: row => row.loanCode },
      { key: 'date', label: copy.opsValueDate, render: row => displayFormat.calendarValue(row.request.businessDate) },
      { key: 'review', label: copy.customerActionsLabel, render: row =>
        <ActionButton size="sm" variant="secondary" onClick={() => setSelected(row)}>{copy.uiReviewEconomicRestructure}</ActionButton> },
    ]} />
    {selected && <ModalDialog open title={copy.uiReviewEconomicRestructure} onClose={() => setSelected(null)} closeLabel={copy.uiClose} size="md">
      <div className="workspace-stack">
        <dl className="workspace-kv-list">
          <div><dt>{copy.loanCode}</dt><dd>{selected.loanCode}</dd></div>
          <div><dt>{copy.annualRatePct}</dt><dd>{selected.currentRate}% · {selected.newRate}%</dd></div>
          <div><dt>{copy.outstandingPrincipal}</dt><dd>{displayFormat.value(selected.principal)}</dd></div>
          <div><dt>{copy.uiCarriedLoanInterest}</dt><dd>{selected.carriedInterest}</dd></div>
          <div><dt>{copy.quoteTotalPayable}</dt><dd>{displayFormat.value(selected.projectedAmount)}</dd></div>
          <div><dt>{copy.dep.maturityDateLabel}</dt><dd>{selected.maturity}</dd></div>
          <div><dt>{copy.notesLabel}</dt><dd>{selected.request.reason}</dd></div>
        </dl>
        <ul>{[
          { id: selected.request.amendmentEvidenceId, label: copy.uiBorrowerAmendmentEvidence },
          { id: selected.request.policyEvidenceId, label: copy.uiRestructurePolicyEvidence },
        ].map(({ id, label }) => <li key={id}><a className="nidhi-cell-link" target="_blank" rel="noreferrer"
          href={`${NIDHI_CUSTOMER_WORKFLOWS_API_PATH}?${new URLSearchParams({ branch: activeBranchId, artifactId: id })}`}>{label}</a></li>)}</ul>
        {allowApproval && <ActionButton size="sm" disabled={busy || selected.request.businessDate !== businessDate} onClick={async () => {
          const response = await run({ command: 'approveV2LoanRestructure', approvalId: selected.approvalId, expectedHash: selected.intentHash });
          if (response) setSelected(null);
        }}>{copy.approveButton}</ActionButton>}
      </div>
    </ModalDialog>}
  </PanelCard>;
}
