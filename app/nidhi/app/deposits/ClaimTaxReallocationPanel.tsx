'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState } from 'react';
import { ActionButton, DataTable, ModalDialog, PanelCard, StatusBadge } from '@/components/nidhi/ui';
import EvidenceUploader, { type UploadedWorkflowArtifact } from '@/components/nidhi/workflow/EvidenceUploader';
import { NIDHI_CUSTOMER_WORKFLOWS_API_PATH } from '@/lib/nidhi/edition';
import type { listClaimTaxReallocations } from '@/lib/nidhi/deposits/claimTaxReallocation';
import type { DepositCommandRunner, DepositCopy, DepositsWorkspaceData } from './depositTypes';

type Page = Awaited<ReturnType<typeof listClaimTaxReallocations>>;
type BookedCredit = Page['records'][number];

export default function ClaimTaxReallocationPanel({ copy, role, activeBranchId, busy, runCommand, members }: {
  copy: DepositCopy;
  role: 'maker' | 'checker';
  activeBranchId: string;
  busy: boolean;
  runCommand: DepositCommandRunner;
  members: DepositsWorkspaceData['approvedMembers'];
}) {
  const displayFormat = useWorkspaceFormats();
  const [page, setPage] = useState<Page>();
  const [cursor, setCursor] = useState<string>();
  const [credit, setCredit] = useState<BookedCredit>();
  const [notes, setNotes] = useState('');
  const [requestKey, setRequestKey] = useState('');
  const [payees, setPayees] = useState<string[]>([]);
  const [declaration, setDeclaration] = useState<UploadedWorkflowArtifact>();
  const [evidence, setEvidence] = useState<UploadedWorkflowArtifact>();
  const pending = credit?.reviews.find(review => review.status === 'PENDING');
  const canPropose = role === 'maker' && !pending && !credit?.reviews.some(review => review.status === 'APPROVED');
  const canReview = role === 'checker' && Boolean(pending);
  const name = (id: string) => members.find(member => member.id === id)?.name ?? copy.customerNone;
  const statusLabel = (status?: string) => status === 'APPROVED' ? copy.policyApproved :
    status === 'PENDING' ? copy.wp28AwaitingCheckerMsg : copy.uiMigReconcileReq;

  async function load(afterId?: string) {
    const result = await runCommand({ command: 'listClaimTaxReallocations', input: { afterId } }, { silent: true });
    if (result) {
      setPage(result as unknown as Page);
      setCursor(afterId);
    }
  }

  function open(row: BookedCredit) {
    setCredit(row);
    setNotes('');
    setRequestKey(crypto.randomUUID());
    setPayees([crypto.randomUUID()]);
    setDeclaration(undefined);
    setEvidence(undefined);
  }

  async function propose(form: HTMLFormElement) {
    if (!credit || !declaration || !evidence || !canPropose) return;
    const fields = new FormData(form);
    const result = await runCommand({ command: 'submitClaimTaxReallocation', input: {
      taxEventId: credit.id, requestKey, declarationId: declaration.evidenceId, reviewEvidenceId: evidence.evidenceId,
      reason: notes, allocations: payees.map(key => ({
        memberId: fields.get(`member-${key}`), interest: fields.get(`interest-${key}`), withholding: fields.get(`withholding-${key}`),
      })),
    } });
    if (result) {
      setCredit(undefined);
      await load(cursor);
    }
  }

  async function decide(action: 'APPROVE' | 'RETURN') {
    if (!pending || !canReview) return;
    const result = await runCommand({ command: 'decideClaimTaxReallocation', input: {
      reviewId: pending.id, expectedHash: pending.snapshotHash, action, notes,
    } });
    if (result) {
      setCredit(undefined);
      await load(cursor);
    }
  }

  const evidenceHref = (id: string) =>
    `${NIDHI_CUSTOMER_WORKFLOWS_API_PATH}?${new URLSearchParams({ branch: activeBranchId, artifactId: id })}`;

  return <PanelCard variant="outlined" size="lg" title={copy.uiClaimTaxReallocation}
    headerAction={<ActionButton size="sm" variant="secondary" disabled={busy} onClick={() => void load()}>{copy.uiClaimTaxLoad}</ActionButton>}>
    {page && <DataTable copy={copy} rows={page.records} rowKey={row => row.id} emptyTitle={copy.customerNone} columns={[
      { key: 'account', label: copy.dep.depositAccountColLabel, render: row => row.accountNumber },
      { key: 'date', label: copy.opsValueDate, render: row => displayFormat.calendarValue(row.date) },
      { key: 'gross', label: copy.grossInterest, render: row => row.interest },
      { key: 'tax', label: copy.uiClaimWithholding, render: row => row.withholding },
      { key: 'status', label: copy.statusLabel, render: row => <StatusBadge status={row.reviews[0]?.status ?? 'PENDING'} label={statusLabel(row.reviews[0]?.status)} /> },
      { key: 'review', label: copy.uiClaimTaxReallocation, render: row => <ActionButton size="sm" variant="secondary"
        onClick={() => open(row)}>{copy.uiClaimTaxReallocation}</ActionButton> },
    ]} />}
    {page?.next && <ActionButton size="sm" variant="secondary" disabled={busy} onClick={() => void load(page.next!)}>{copy.uiLegacyTaxNext}</ActionButton>}
    {credit && <ModalDialog open title={copy.uiClaimTaxReallocation} closeLabel={copy.uiClose} onClose={() => setCredit(undefined)} size="lg">
      <form className="workspace-stack" onSubmit={event => { event.preventDefault(); void propose(event.currentTarget); }}>
        <p>{credit.accountNumber} · {credit.taxYear} · {name(credit.originalMemberId)} · {copy.grossInterest} {credit.interest} · {copy.uiClaimWithholding} {credit.withholding}</p>
        {credit.reviews.map(review => <PanelCard key={review.id} size="sm" variant="outlined" title={statusLabel(review.status)}>
          <p>{review.reason}</p>
          <ul>{review.allocations.map(allocation => <li key={allocation.memberId}>
            {name(allocation.memberId)} · {copy.grossInterest} {allocation.interest} · {copy.uiClaimWithholding} {allocation.withholding}
          </li>)}</ul>
          {review.reviewNote && <p>{review.reviewNote}</p>}
          <div className="workspace-row-actions">
            <a className="nidhi-cell-link" target="_blank" rel="noreferrer" href={evidenceHref(review.declarationId)}>{copy.uiClaimTaxDeclaration}</a>
            <a className="nidhi-cell-link" target="_blank" rel="noreferrer" href={evidenceHref(review.reviewEvidenceId)}>{copy.uiClaimTaxReviewEvidence}</a>
          </div>
        </PanelCard>)}
        {canPropose && <>
          {payees.map(key => <PanelCard key={key} size="sm" variant="outlined" title={copy.uiClaimantNameLabel}
            headerAction={<ActionButton size="sm" variant="secondary" disabled={payees.length === 1}
              onClick={() => setPayees(previous => previous.filter(value => value !== key))}>{copy.uiClaimRemovePayee}</ActionButton>}>
            <div className="nidhi-modal-grid-3">
              <label className="workspace-field"><span>{copy.uiClaimantNameLabel}</span>
                <select name={`member-${key}`} required className="form-control" defaultValue="">
                  <option value="">{copy.customerNone}</option>
                  {members.filter(member => member.kycVerified).map(member => <option key={member.id} value={member.id}>{member.name} · {member.memberNumber}</option>)}
                </select>
              </label>
              <label className="workspace-field"><span>{copy.grossInterest}</span>
                <input name={`interest-${key}`} required className="form-control" inputMode="decimal" />
              </label>
              <label className="workspace-field"><span>{copy.uiClaimWithholding}</span>
                <input name={`withholding-${key}`} required className="form-control" inputMode="decimal" />
              </label>
            </div>
          </PanelCard>)}
          <ActionButton size="sm" variant="secondary" onClick={() => setPayees(previous => [...previous, crypto.randomUUID()])}>{copy.uiClaimAddPayee}</ActionButton>
          <EvidenceUploader copy={copy} activeBranchId={activeBranchId} category="DOCUMENT" subjectRef={credit.id} legalHold
            label={copy.uiClaimTaxDeclaration} artifacts={declaration ? [declaration] : []} onUploaded={setDeclaration} />
          <EvidenceUploader copy={copy} activeBranchId={activeBranchId} category="DOCUMENT" subjectRef={credit.id} legalHold
            label={copy.uiClaimTaxReviewEvidence} artifacts={evidence ? [evidence] : []} onUploaded={setEvidence} />
        </>}
        {(canPropose || canReview) && <>
          <label className="workspace-field"><span>{copy.notesLabel}</span>
            <textarea className="form-control" required value={notes} maxLength={500} onChange={event => setNotes(event.target.value)} />
          </label>
          {canReview ? <div className="workspace-row-actions">
            <ActionButton disabled={busy || notes.trim().length < 8} onClick={() => void decide('APPROVE')}>{copy.approveButton}</ActionButton>
            <ActionButton variant="secondary" disabled={busy || notes.trim().length < 8} onClick={() => void decide('RETURN')}>{copy.uiClaimTaxReturn}</ActionButton>
          </div> : <ActionButton type="submit" disabled={busy || !declaration || !evidence || notes.trim().length < 8}>{copy.uiLegacyTaxSubmit}</ActionButton>}
        </>}
      </form>
    </ModalDialog>}
  </PanelCard>;
}
