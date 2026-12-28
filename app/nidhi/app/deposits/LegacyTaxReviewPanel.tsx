'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState } from 'react';
import { ActionButton, DataTable, ModalDialog, PanelCard, StatusBadge } from '@/components/nidhi/ui';
import EvidenceUploader, { type UploadedWorkflowArtifact } from '@/components/nidhi/workflow/EvidenceUploader';
import { NIDHI_CUSTOMER_WORKFLOWS_API_PATH } from '@/lib/nidhi/edition';
import type { listLegacyTaxReviews } from '@/lib/nidhi/deposits/legacyTaxReview';
import type { DepositCommandRunner, DepositCopy } from './depositTypes';

type Page = Awaited<ReturnType<typeof listLegacyTaxReviews>>;
type Row = Page['records'][number];

export default function LegacyTaxReviewPanel({ copy, role, activeBranchId, busy, runCommand }: {
  copy: DepositCopy;
  role: 'maker' | 'checker';
  activeBranchId: string;
  busy: boolean;
  runCommand: DepositCommandRunner;
}) {
  const displayFormat = useWorkspaceFormats();
  const [page, setPage] = useState<Page>();
  const [cursor, setCursor] = useState<string>();
  const [selected, setSelected] = useState<Row>();
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [requestKey, setRequestKey] = useState('');
  const [artifacts, setArtifacts] = useState<UploadedWorkflowArtifact[]>([]);
  const pending = selected?.reviews.find(review => review.status === 'PENDING');

  async function load(afterId?: string) {
    const result = await runCommand({ command: 'listLegacyTaxReviews', input: { afterId } }, { silent: true });
    if (result) {
      setPage(result as unknown as Page);
      setCursor(afterId);
    }
  }

  function open(row: Row) {
    setReference('');
    setNotes('');
    setArtifacts([]);
    setRequestKey(crypto.randomUUID());
    setSelected(row);
  }

  async function submit(action?: 'APPROVE' | 'HOLD') {
    if (!selected) return;
    const result = action && pending
      ? await runCommand({ command: 'decideLegacyTaxReview', input: { reviewId: pending.id, action, notes } })
      : await runCommand({ command: 'submitLegacyTaxReview', input: {
        taxEventId: selected.id, requestKey, postingReference: reference.trim() || undefined,
        evidenceId: artifacts[0]?.evidenceId, reason: notes,
      } });
    if (result) {
      setSelected(undefined);
      await load(cursor);
    }
  }

  const statusLabel = (status?: string) => status === 'APPROVED' ? copy.policyApproved :
    status === 'PENDING' ? copy.wp28AwaitingCheckerMsg : copy.uiMigReconcileReq;

  return <PanelCard variant="outlined" size="lg" title={copy.uiLegacyTaxReview}
    headerAction={<ActionButton size="sm" variant="secondary" disabled={busy} onClick={() => void load()}>{copy.uiLegacyTaxLoad}</ActionButton>}>
    {page && <DataTable copy={copy} rows={page.records} rowKey={row => row.id} emptyTitle={copy.customerNone} columns={[
      { key: 'account', label: copy.uiV2DeathBankReference, render: row => <>{row.accountNumber ?? copy.customerNone} · {row.reference}</> },
      { key: 'date', label: copy.opsValueDate, render: row => displayFormat.calendarValue(row.date) },
      { key: 'gross', label: copy.grossInterest, render: row => displayFormat.value(row.gross) },
      { key: 'net', label: copy.netPayable, render: row => displayFormat.value(row.net) },
      { key: 'status', label: copy.statusLabel, render: row => <StatusBadge status={row.reviews[0]?.status ?? 'PENDING'} label={statusLabel(row.reviews[0]?.status)} /> },
      { key: 'review', label: copy.uiLegacyTaxReview, render: row => <ActionButton size="sm" variant="secondary"
        onClick={() => open(row)}>{copy.uiLegacyTaxReview}</ActionButton> },
    ]} />}
    {page?.next && <ActionButton size="sm" variant="secondary" disabled={busy} onClick={() => void load(page.next!)}>{copy.uiLegacyTaxNext}</ActionButton>}
    {selected && <ModalDialog open title={copy.uiLegacyTaxReview} closeLabel={copy.uiClose} onClose={() => setSelected(undefined)} size="md">
      <div className="workspace-stack">
        <p>{selected.reference} · {displayFormat.calendarValue(selected.date)} · {copy.grossInterest} {displayFormat.value(selected.gross)} · {copy.uiClaimWithholding} {displayFormat.value(selected.tax)}</p>
        {selected.reviews.map(review => <PanelCard key={review.id} size="sm" variant="outlined" title={statusLabel(review.status)}>
          <p>{review.postingReference ?? copy.customerNone} · {review.reason}</p>
          {review.reviewNote && <p>{review.reviewNote}</p>}
          <a className="nidhi-cell-link" target="_blank" rel="noreferrer"
            href={`${NIDHI_CUSTOMER_WORKFLOWS_API_PATH}?${new URLSearchParams({ branch: activeBranchId, artifactId: review.evidenceId })}`}>{copy.wp28UploadEvidenceLabel}</a>
        </PanelCard>)}
        {role === 'maker' && !pending && !selected.reviews.some(review => review.status === 'APPROVED') && <>
          <label className="workspace-field"><span>{copy.uiLegacyTaxPostingReference}</span>
            <input className="form-control" value={reference} maxLength={128} onChange={event => setReference(event.target.value)} />
          </label>
          <EvidenceUploader copy={copy} activeBranchId={activeBranchId} category="DOCUMENT" subjectRef={selected.id} legalHold
            artifacts={artifacts} onUploaded={artifact => setArtifacts([artifact])} />
        </>}
        {(role === 'checker' ? Boolean(pending) : !pending && !selected.reviews.some(review => review.status === 'APPROVED')) && <>
          <label className="workspace-field"><span>{copy.notesLabel}</span>
            <textarea className="form-control" value={notes} maxLength={500} onChange={event => setNotes(event.target.value)} />
          </label>
          {role === 'checker' ? <div className="workspace-row-actions">
            <ActionButton disabled={busy || notes.trim().length < 8 || !pending?.postingReference} onClick={() => void submit('APPROVE')}>
              {copy.approveButton}
            </ActionButton>
            <ActionButton variant="secondary" disabled={busy || notes.trim().length < 8} onClick={() => void submit('HOLD')}>{copy.uiLegacyTaxHold}</ActionButton>
          </div> : <ActionButton disabled={busy || !artifacts.length || notes.trim().length < 8} onClick={() => void submit()}>{copy.uiLegacyTaxSubmit}</ActionButton>}
        </>}
      </div>
    </ModalDialog>}
  </PanelCard>;
}
