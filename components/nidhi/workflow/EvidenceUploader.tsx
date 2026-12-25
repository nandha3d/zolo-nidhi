'use client';

import { useState, type ChangeEvent } from 'react';
import { InlineNotice, StatusBadge } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_WORKFLOWS_API_PATH } from '@/lib/nidhi/edition';
import type { NidhiEvidenceCategory } from '@/lib/nidhi/evidenceStorage';

export type UploadedWorkflowArtifact = {
  evidenceId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  scanStatus: 'CLEAN';
};

export default function EvidenceUploader({
  copy,
  activeBranchId,
  category,
  subjectRef,
  requestId,
  legalHold,
  label,
  disabled,
  artifacts,
  onUploaded,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
  category: NidhiEvidenceCategory;
  subjectRef: string;
  requestId?: string;
  legalHold?: boolean;
  label?: string;
  disabled?: boolean;
  artifacts: UploadedWorkflowArtifact[];
  onUploaded: (artifact: UploadedWorkflowArtifact) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const mimeType = file.type;
      if (!['application/pdf', 'image/png', 'image/jpeg'].includes(mimeType)) {
        throw new Error(copy.approvalError);
      }
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
      }
      const fileBase64 = btoa(binary);

      const response = await fetch(NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify({
          command: 'attachEvidence',
          category,
          subjectRef: subjectRef || 'draft-evidence',
          fileBase64,
          mimeType,
          ...(requestId ? { requestId } : {}),
          ...(legalHold ? { legalHold: true } : {}),
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        throw new Error(json.error || copy.approvalError);
      }
      onUploaded({
        evidenceId: json.data.evidenceId,
        fileName: file.name,
        mimeType: json.data.mimeType,
        sizeBytes: json.data.sizeBytes,
        checksumSha256: json.data.checksumSha256,
        scanStatus: 'CLEAN',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.approvalError);
    } finally {
      setBusy(false);
      event.target.value = '';
    }
  }

  return (
    <div style={{ display: 'grid', gap: '0.5rem' }}>
      <label className="workspace-field">
        <span>{label ?? copy.wp28UploadEvidenceLabel}</span>
        <input
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          className="form-control"
          disabled={busy || disabled}
          onChange={(e) => void handleFileChange(e)}
        />
        <span className="workspace-cell-secondary">{copy.wp28UploadEvidenceHint}</span>
      </label>
      {busy && <div className="workspace-cell-secondary">{copy.wp28UploadingLabel}</div>}
      {error && <InlineNotice tone="danger" message={error} />}
      {artifacts.length > 0 && (
        <div style={{ display: 'grid', gap: '0.35rem' }}>
          {artifacts.map((art) => (
            <div
              key={art.evidenceId}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.5rem',
                padding: '0.45rem 0.65rem',
                borderRadius: '0.5rem',
                border: '1px solid var(--border, #e2e8f0)',
                background: 'var(--bg, #f8fafc)',
              }}
            >
              <span style={{ fontSize: '0.88rem' }}>{art.fileName}</span>
              <StatusBadge status="APPROVED" label={copy.wp28ScanCleanLabel} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
