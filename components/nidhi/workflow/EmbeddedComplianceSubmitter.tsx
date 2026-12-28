'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ActionButton, InlineNotice, StatusBadge } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_APPROVALS_PATH, NIDHI_CUSTOMER_WORKFLOWS_API_PATH } from '@/lib/nidhi/edition';
import type { NidhiEvidenceCategory } from '@/lib/nidhi/evidenceStorage';
import type { WorkflowComplianceCheck } from '@/lib/nidhi/workflowCompliance';
import ComplianceCheckPanel from './ComplianceCheckPanel';
import EvidenceUploader, { type UploadedWorkflowArtifact } from './EvidenceUploader';

export type RecordedPolicyDecisionResult = {
  id: string;
  decisionRef: string;
  command: string;
  subjectRef: string;
  evaluationStatus: string;
  reason: string | null;
  policyVersion: string;
  workflowRequestId?: string;
};

type PreviewResponse = {
  intent: { command: string; subjectRef: string; decisionRef: string };
  compliance: {
    policyVersionCode: string | null;
    checks: WorkflowComplianceCheck[];
    summary: { hardBlocked: boolean; overallReady: boolean; missingEvidence?: number; stale?: number };
  };
  activeRequest: {
    id: string;
    stage: string;
    revision: number;
    policyEvidenceId: string | null;
    policyReviewId: string | null;
    policyDecisionId: string | null;
    returnReason: string | null;
    reviewNotes: string | null;
    makerId: string;
    checkerId: string | null;
    expiresAt: string | null;
  } | null;
};

function inferCategory(targetKind: string): NidhiEvidenceCategory {
  if (['admitMember', 'verifyNominees', 'exitMembership'].includes(targetKind)) return 'KYC';
  if (['sanctionLoan', 'fundLoanApproval', 'fundLoanLedger', 'settleLoan', 'disburseLoanTranche'].includes(targetKind)) return 'COLLATERAL';
  return 'DOCUMENT';
}

function localizedStageLabel(copy: typeof en.nidhi, stage: string): string {
  const map: Record<string, string> = {
    DRAFT: copy.wp28StageDraft,
    SUBMITTED: copy.wp28StageSubmitted,
    IN_REVIEW: copy.wp28StageInReview,
    RETURNED: copy.wp28StageReturned,
    REJECTED: copy.wp28StageRejected,
    AUTHORIZED: copy.wp28StageAuthorized,
    EXECUTED: copy.wp28StageExecuted,
    EXPIRED: copy.wp28StageExpired,
    CANCELLED: copy.wp28StageCancelled,
  };
  return map[stage] ?? stage;
}

export default function EmbeddedComplianceSubmitter({
  copy,
  activeBranchId,
  language,
  reviewerRole,
  title,
  targetKind,
  target,
  memberName,
  amount,
  businessRef,
  quoteSnapshot,
  evidenceHashField,
  linkedEvidenceIds,
  compact = false,
  onRecorded,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
  language?: string;
  reviewerRole: 'maker' | 'checker' | null;
  title: string;
  targetKind: string;
  target: Record<string, unknown> | null;
  memberName?: string;
  amount?: string | number | null;
  businessRef?: string;
  quoteSnapshot?: Record<string, unknown> | null;
  evidenceHashField?: 'evidenceHash' | 'newEvidenceHash' | 'claimantEvidenceHash' | 'resolutionHash';
  linkedEvidenceIds?: readonly string[];
  compact?: boolean;
  onRecorded?: (decision: RecordedPolicyDecisionResult) => void;
}) {
  const closure = ['approveSettlement', 'settlementLiability', 'maturityPayout', 'loanV2BankPayment', 'disburseLoanTranche'].includes(targetKind);
  const [previewFailure, setPreviewFailure] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [previewState, setPreviewState] = useState<{ key: string; data: PreviewResponse } | null>(null);
  const [artifacts, setArtifacts] = useState<UploadedWorkflowArtifact[]>([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger' | 'info'; message: string } | null>(null);

  const primaryArtifactChecksum = artifacts[0]?.checksumSha256 ?? null;
  const targetKey = useMemo(
    () => JSON.stringify([activeBranchId, targetKind, target, evidenceHashField ?? null, primaryArtifactChecksum]),
    [activeBranchId, targetKind, target, evidenceHashField, primaryArtifactChecksum],
  );
  const resolvedTarget = useMemo(() => {
    if (!target) return null;
    const base = typeof target.kind === 'string' ? target : { kind: targetKind, ...target };
    if (evidenceHashField && primaryArtifactChecksum && !base[evidenceHashField]) {
      return { ...base, [evidenceHashField]: primaryArtifactChecksum };
    }
    return base;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKind, targetKey]);
  const artifactIdsKey = [...new Set([...(linkedEvidenceIds ?? []), ...artifacts.map(a => a.evidenceId)])].join(',');
  const artifactIds = useMemo(() => (artifactIdsKey ? artifactIdsKey.split(',') : []), [artifactIdsKey]);

  useEffect(() => {
    if (!resolvedTarget || !reviewerRole) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
          body: JSON.stringify({
            command: 'previewWorkflow',
            target: resolvedTarget,
            evidenceArtifactIds: artifactIds,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.data) throw new Error();
        if (!cancelled) {
          setPreviewFailure(null);
          const data = json.data as PreviewResponse;
          setPreviewState({ key: targetKey, data });
          if (data.activeRequest?.policyDecisionId) {
            onRecorded?.({
              id: data.activeRequest.policyDecisionId,
              decisionRef: data.intent.decisionRef,
              command: data.intent.command,
              subjectRef: data.intent.subjectRef,
              evaluationStatus: 'ALLOW',
              reason: null,
              policyVersion: data.compliance.policyVersionCode ?? '',
              workflowRequestId: data.activeRequest.id,
            });
          }
        }
      } catch {
        if (!cancelled && closure) setPreviewFailure(targetKey);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBranchId, targetKey, artifactIdsKey, reviewerRole, closure, retry]);

  if (!reviewerRole) return null;

  const activePreview = resolvedTarget && previewState?.key === targetKey ? previewState.data : null;
  const activeRequest = activePreview?.activeRequest ?? null;
  const stage = activeRequest?.stage ?? 'DRAFT';
  const isBlocked = Boolean(activePreview && (!activePreview.compliance.summary.overallReady || activePreview.compliance.summary.hardBlocked));
  const approvalsQuery = new URLSearchParams({ branch: activeBranchId });
  if (language) approvalsQuery.set('lang', language);

  async function handleSubmitForReview() {
    if (!resolvedTarget) {
      setNotice({ tone: 'danger', message: copy.customerPolicyTargetRequired });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const subjectLabel = [title, memberName || businessRef].filter(Boolean).join(' · ').slice(0, 191);
      const res = await fetch(NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
        body: JSON.stringify({
          command: 'submitWorkflow',
          target: resolvedTarget,
          ...(businessRef ? { businessRef } : {}),
          subjectLabel,
          ...(memberName ? { memberName } : {}),
          ...(amount !== undefined && amount !== null ? { amount } : {}),
          ...(quoteSnapshot ? { quoteSnapshot } : {}),
          reason: reason.trim() || subjectLabel,
          evidenceArtifactIds: artifactIds,
          requestId: activeRequest?.stage === 'RETURNED' ? activeRequest.id : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || copy.approvalError);
      }
      setNotice({ tone: 'success', message: copy.wp28AwaitingCheckerMsg });
      const refresh = await fetch(NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
        body: JSON.stringify({ command: 'previewWorkflow', target: resolvedTarget, evidenceArtifactIds: artifactIds }),
      });
      const refreshJson = await refresh.json();
      if (refresh.ok && refreshJson.data) setPreviewState({ key: targetKey, data: refreshJson.data as PreviewResponse });
    } catch (err) {
      setNotice({ tone: 'danger', message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={compact ? 'nidhi-compliance-box nidhi-compliance-box--compact' : 'nidhi-compliance-box'}>
      <div className="workspace-panel nidhi-compliance-box__panel">
        <div className="nidhi-compliance-box__head">
          <h3 className="nidhi-compliance-box__title">{title}</h3>
          <StatusBadge
            status={stage}
            label={localizedStageLabel(copy, stage)}
          />
        </div>

        {closure && previewFailure === targetKey && <>
          <InlineNotice tone="danger" message={copy.readError} />
          <ActionButton size="sm" variant="secondary" onClick={() => { setPreviewFailure(null); setRetry(value => value + 1); }}>
            {copy.closureRefresh}
          </ActionButton>
        </>}
        {activePreview && (
          <ComplianceCheckPanel
            copy={copy}
            checks={activePreview.compliance.checks}
            activeBranchId={activeBranchId}
            language={language}
            policyVersionCode={activePreview.compliance.policyVersionCode}
          />
        )}

        {reviewerRole === 'maker' && (!closure || (activePreview && previewFailure !== targetKey)) && (stage === 'DRAFT' || stage === 'RETURNED') && (
          <>
            {activeRequest?.returnReason && (
              <InlineNotice tone="danger" message={`${copy.wp28ReturnedMsg} (${activeRequest.returnReason})`} />
            )}
            <EvidenceUploader
              copy={copy}
              activeBranchId={activeBranchId}
              category={inferCategory(targetKind)}
              subjectRef={activePreview?.intent.subjectRef ?? String(target?.memberProfileId ?? 'draft-evidence')}
              requestId={activeRequest?.id}
              disabled={busy || !target}
              artifacts={artifacts}
              onUploaded={(artifact) => setArtifacts((prev) => [...prev, artifact])}
            />
            <label className="workspace-field">
              <span>{copy.remarksLabel}</span>
              <input
                type="text"
                className="form-control"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={title}
                maxLength={500}
              />
            </label>
            <div className="workspace-form-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !target || isBlocked}
                onClick={() => void handleSubmitForReview()}
              >
                {copy.wp28SubmitForReviewBtn}
              </button>
            </div>
          </>
        )}

        {(stage === 'SUBMITTED' || stage === 'IN_REVIEW') && (
          <div className="nidhi-compliance-box__awaiting">
            <InlineNotice tone="info" message={copy.wp28AwaitingCheckerMsg} />
            <Link
              href={`${NIDHI_CUSTOMER_APPROVALS_PATH}?${approvalsQuery.toString()}`}
              className="btn btn-secondary btn-sm"
            >
              {copy.customerNavApprovals}
            </Link>
          </div>
        )}

        {stage === 'REJECTED' && (
          <InlineNotice
            tone="danger"
            message={`${copy.wp28RejectedMsg}${activeRequest?.reviewNotes ? ` (${activeRequest.reviewNotes})` : ''}`}
          />
        )}

        {(stage === 'AUTHORIZED' || stage === 'EXECUTED') && (
          <InlineNotice tone="success" message={copy.wp28AuthorizedMsg} />
        )}

        {notice && <InlineNotice tone={notice.tone} message={notice.message} />}
      </div>
    </div>
  );
}
