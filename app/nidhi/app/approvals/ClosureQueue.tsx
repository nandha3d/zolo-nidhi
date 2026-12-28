'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ActionButton, InlineNotice, ModalDialog, PanelCard, QueueList, RecordList } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_GOVERNANCE_API_PATH } from '@/lib/nidhi/edition';
import type { ClosureSignoff } from '@/lib/nidhi/governanceOperationalPolicies';

type Copy = typeof en.nidhi;

export function signoffLabel(copy: Copy, row: ClosureSignoff) {
  const mandate = row.mandate === 'branch_manager' ? copy.govRoleBranchManager : copy.govRoleManagement;
  return mandate + ' · ' + (row.signedBy ? copy.closureSigned + ' ' + row.signedBy : copy.closurePending);
}

export default function ClosureQueue({ copy, rows, branch, ready }: {
  ready: boolean; copy: Copy; rows: ClosureSignoff[]; branch: string;
}) {
  const { amount: displayAmount } = useWorkspaceFormats();
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const [saving, setSaving] = useState(false);
  const [selected, select] = useState<ClosureSignoff | null>(null);
  const [result, setResult] = useState<'success' | 'danger' | null>(null);
  const busy = !ready || refreshing || saving;
  const refresh = () => start(() => router.refresh());
  const title = (row: ClosureSignoff) => row.operation === 'LOAN_FORECLOSURE' ? copy.closureLoan : copy.wp28OpApproveSettlement;

  async function confirm(row: ClosureSignoff) {
    setSaving(true);
    try {
      const { requestId, expectedRevision, amount, expectedQuoteHash } = row;
      const res = await fetch(NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-branch-id': branch },
        body: JSON.stringify({ command: 'signOffClosureLimit', requestId, expectedRevision, amount, expectedQuoteHash }),
      });
      setResult(res.ok ? 'success' : 'danger');
    } catch {
      setResult('danger');
    } finally {
      select(null);
      refresh();
      setSaving(false);
    }
  }

  return (
    <PanelCard title={copy.closureQueue} subtitle={copy.closureHint} icon="verified_user" variant="elevated"
      headerAction={<ActionButton variant="ghost" icon="refresh" size="sm" disabled={busy}
        onClick={() => { setResult(null); refresh(); }}>{copy.closureRefresh}</ActionButton>}>
      {result && <InlineNotice tone={result} message={result === 'success' ? copy.customerReviewSaved : copy.closureFailure} />}
      {!rows.length ? <InlineNotice tone="info" message={copy.closureEmpty} /> :
        <RecordList variant="compact-rows" items={rows.map(row => ({
          id: row.requestId, title: title(row) + ' · ' + displayAmount(row.amount), subtitle: row.reference,
          meta: copy.customerRequestedByLabel + ' · ' + (row.maker ?? copy.wp28UnknownLegacyActor),
          avatarIcon: 'account_balance',
          badges: [{ status: row.mandate, tone: row.signedBy ? 'success' : 'warning', label: signoffLabel(copy, row) }],
          actions: !row.signedBy && <ActionButton size="sm" icon="fact_check" disabled={busy}
            onClick={() => { setResult(null); select(row); }}>{copy.closureReview}</ActionButton>,
        }))} />}
      <ModalDialog open={!!selected} onClose={() => { if (!saving) select(null); }} closeLabel={copy.uiClose}
        title={selected ? title(selected) : copy.closureQueue} subtitle={selected?.reference} icon="verified_user">
        {selected && <div className="workspace-stack">
          <QueueList variant="kv-divider" items={[
            { id: 'amount', label: copy.closureAmount, value: displayAmount(selected.amount) },
            { id: 'maker', label: copy.customerRequestedByLabel, value: selected.maker ?? copy.wp28UnknownLegacyActor },
            { id: 'role', label: copy.closureQueue, value: signoffLabel(copy, selected) },
            ...(selected.expires ? [{ id: 'expires', label: copy.customerQuoteExpiresLabel, value: selected.expires }] : []),
            ...(selected.documents.length ? [{ id: 'docs', label: copy.closureDocs, value: selected.documents.join(', ') }] : []),
          ]} />
          <InlineNotice tone="info" message={copy.closureHint} />
          <div className="workspace-form-actions">
            <ActionButton variant="outline-pill" disabled={busy} onClick={() => select(null)}>{copy.uiCancelBtn}</ActionButton>
            <ActionButton disabled={busy} onClick={() => void confirm(selected)}>{copy.closureConfirm}</ActionButton>
          </div>
        </div>}
      </ModalDialog>
    </PanelCard>
  );
}
