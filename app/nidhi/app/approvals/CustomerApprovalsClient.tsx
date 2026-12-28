'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import ClosureQueue, { signoffLabel } from './ClosureQueue';
import type { ClosureSignoff } from '@/lib/nidhi/governanceOperationalPolicies';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ActionLink,
  DashboardIllustration,
  ModalDialog,
  FilterBar,
  InlineNotice,
  MetricStrip,
  PageHeader,
  SectionTabs,
  StatusBadge,
  type MetricItem,
} from '@/components/nidhi/ui';
import ComplianceCheckPanel from '@/components/nidhi/workflow/ComplianceCheckPanel';
import TransactionComplianceDrawer from '@/components/nidhi/regulatory/TransactionComplianceDrawer';
import WorkflowTimeline, { type WorkflowTimelineItem } from '@/components/nidhi/workflow/WorkflowTimeline';
import type { en } from '@/i18n/en';
import {
  NIDHI_CUSTOMER_ACCOUNTING_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_GOVERNANCE_API_PATH,
  NIDHI_CUSTOMER_TELLER_PATH,
  NIDHI_CUSTOMER_WORKFLOWS_API_PATH,
} from '@/lib/nidhi/edition';
import type { WorkflowComplianceCheck } from '@/lib/nidhi/workflowCompliance';

const subscribeToHydration = () => () => {};

function localizedOpLabel(copy: typeof en.nidhi, titleKey: string | undefined, fallback: string): string {
  if (titleKey && Object.hasOwn(copy, titleKey)) {
    const val = (copy as Record<string, unknown>)[titleKey];
    if (typeof val === 'string' && val.length > 0) return val;
  }
  return fallback;
}

function localizedStage(copy: typeof en.nidhi, stage: string): string {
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
    PENDING: copy.policyPending,
    APPROVED: copy.customerReviewAcknowledged,
  };
  return map[stage] ?? stage;
}

function localizedExecution(copy: typeof en.nidhi, exec: string): string {
  const map: Record<string, string> = {
    NOT_STARTED: copy.wp28ExecNotStarted,
    AWAITING_SETTLEMENT: copy.wp28ExecAwaitingSettlement,
    POSTED: copy.wp28ExecPosted,
    FAILED: copy.wp28ExecFailed,
    REVERSED: copy.wp28ExecReversed,
  };
  return map[exec] ?? exec;
}

type ApprovalsData = {
  queues: {
    pendingApprovals: number;
    heldLedgerDays: number;
    reviewSettlements: number;
    unknownPayoutAttempts: number;
    tellerExceptions: number;
  };
  requests: {
    id: string;
    requestType: string;
    entityType?: string;
    subject: string;
    payloadHash?: string;
    status: string;
    reason: string | null;
    reviewNotes: string | null;
    canReview: boolean;
    requestedBy: string;
    assignedTo: string | null;
    reviewedBy: string | null;
    createdAt: string;
    reviewedAt: string | null;
  }[];
};

type UnifiedInboxItem = {
  source: 'WORKFLOW' | 'APPROVAL_REQUEST' | 'ONBOARDING';
  onboardingCaseId?: string;
  applicationId?: string;
  id: string;
  operationKind: string;
  operationTitleKey?: string;
  businessRef: string;
  subjectLabel: string;
  memberName: string | null;
  amount: string | null;
  currency: string;
  stage: string;
  executionStatus: string;
  revision: number;
  makerId: string;
  makerName: string | null;
  makerUnknown?: boolean;
  checkerId: string | null;
  checkerName: string | null;
  checkerUnknown?: boolean;
  assignedToName: string | null;
  canReview: boolean;
  canFinalize: boolean;
  canExecute?: boolean;
  returnReason: string | null;
  reviewNotes: string | null;
  remediationPath: string;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type UnifiedInboxData = {
  previousPage: number | null;
  nextPage: number | null;
  total: number;
  items: UnifiedInboxItem[];
  counts: {
    all: number;
    awaitingReview: number;
    returned: number;
    authorized: number;
    completed: number;
    exceptions: number;
  };
};

type WorkflowArtifact = {
  id: string;
  category: string;
  subjectRef: string;
  revision: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
};

type WorkflowDetail = {
  id: string;
  operationKind: string;
  operationTitleKey?: string;
  businessRef: string;
  subjectLabel: string;
  memberName: string | null;
  amount: string | null;
  makerName?: string | null;
  makerUnknown?: boolean;
  checkerName?: string | null;
  checkerUnknown?: boolean;
  stage: string;
  executionStatus: string;
  revision: number;
  checksJson: WorkflowComplianceCheck[];
  returnReason: string | null;
  reviewNotes: string | null;
  remediationPath: string | null;
  policyEvidenceId?: string | null;
  expiresAt: string | null;
  revisions: WorkflowTimelineItem[];
  artifacts?: WorkflowArtifact[];
};

type InboxTab = 'ALL' | 'MY_TASKS' | 'AWAITING_REVIEW' | 'RETURNED' | 'AUTHORIZED' | 'COMPLETED' | 'EXCEPTIONS';

export default function CustomerApprovalsClient({
  copy, delegate, signoffs,
  language,
  activeBranchId,
  scopeQuery,
  reviewerRole,
  data,
  unifiedInbox,
  tab,
  search,
}: {
  copy: typeof en.nidhi;
  delegate: boolean;
  signoffs: ClosureSignoff[];
  language: string;
  activeBranchId: string;
  scopeQuery: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: ApprovalsData;
  unifiedInbox: UnifiedInboxData;
  tab: string;
  search: string;
}) {
  const router = useRouter();
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const activeTab = tab as InboxTab;
  const [query, setQuery] = useState(search);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [selectedDetail, setSelectedDetail] = useState<WorkflowDetail | null>(null);
  const selectedSignoff = signoffs.find(row => row.requestId === selectedDetail?.id);
  const queue = delegate && <ClosureQueue ready={ready} copy={copy} branch={activeBranchId} rows={signoffs.filter(row => row.eligible)} />;
  const [clauseDrawerReqId, setClauseDrawerReqId] = useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const { numbers, amount: displayAmount } = useWorkspaceFormats();

  const filteredWorkflows = unifiedInbox.items;
  function navigate(nextTab: string, page: number) {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', nextTab);
    url.searchParams.set('page', String(page));
    url.searchParams.set('q', query.trim());
    router.replace(url.pathname + url.search, { scroll: false });
  }

  useEffect(() => {
    if (query.trim() === search) return;
    const timer = window.setTimeout(() => {
      const url = new URL(window.location.href);
      url.searchParams.set('q', query.trim());
      url.searchParams.delete('page');
      router.replace(url.pathname + url.search, { scroll: false });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query, search, router]);

  async function openWorkflowDetail(item: UnifiedInboxItem) {
    if (item.source !== 'WORKFLOW') return;
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(`${NIDHI_CUSTOMER_WORKFLOWS_API_PATH}?requestId=${encodeURIComponent(item.id)}`, {
        headers: { 'x-branch-id': activeBranchId },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || copy.approvalError);
      setSelectedDetail(json.data as WorkflowDetail);
      setReviewNotes('');
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setBusy(false);
    }
  }

  async function reviewWorkflow(action: 'APPROVE' | 'RETURN' | 'REJECT') {
    if (!selectedDetail) return;
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify({
          command: 'reviewWorkflow',
          requestId: selectedDetail.id,
          expectedRevision: selectedDetail.revision,
          action,
          notes: reviewNotes.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || copy.approvalError);
      setNotice({ error: false, message: copy.customerReviewSaved });
      setSelectedDetail(null);
      router.refresh();
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setBusy(false);
    }
  }

  async function evaluateLegacyRequest(approvalRequestId: string, action: 'APPROVE' | 'REJECT', notes: string, expectedPayloadHash?: string) {
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify({
          command: 'evaluateApproval',
          approvalRequestId,
          action,
          reviewNotes: notes,
          ...(expectedPayloadHash ? { expectedPayloadHash } : {}),
        }),
      });
      if (!res.ok) throw new Error(res.status === 409 ? copy.customerReviewConflict : copy.approvalError);
      setNotice({ error: false, message: copy.customerReviewSaved });
      router.refresh();
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setBusy(false);
    }
  }

  const legacyApprovalById = useMemo(
    () => new Map(data.requests.map((r) => [r.id, r])),
    [data.requests],
  );

  const metrics: MetricItem[] = [
    {
      id: 'pending',
      label: copy.pendingApprovalsCount,
      value: numbers.format(unifiedInbox?.counts.awaitingReview ?? data.queues.pendingApprovals),
      icon: 'fact_check',
      tone: 'info',
      onClick: () => navigate('AWAITING_REVIEW', 1),
    },
    {
      id: 'held-days',
      label: copy.heldLedgerDaysCount,
      value: numbers.format(data.queues.heldLedgerDays),
      icon: 'event_busy',
      tone: 'warning',
      href: `${NIDHI_CUSTOMER_ACCOUNTING_PATH}${scopeQuery}&tab=ledger`,
    },
    {
      id: 'settlements',
      label: copy.reviewSettlementsCount,
      value: numbers.format(data.queues.reviewSettlements),
      icon: 'rule',
      tone: 'primary',
      href: `${NIDHI_CUSTOMER_DEPOSITS_PATH}${scopeQuery}&tab=maturity`,
    },
    {
      id: 'payouts',
      label: copy.unknownPayoutAttemptsCount,
      value: numbers.format(data.queues.unknownPayoutAttempts),
      icon: 'warning_amber',
      tone: 'danger',
      href: `${NIDHI_CUSTOMER_ACCOUNTING_PATH}${scopeQuery}&tab=payouts`,
    },
    {
      id: 'teller',
      label: copy.tellerExceptionsCount,
      value: numbers.format(data.queues.tellerExceptions),
      icon: 'point_of_sale',
      tone: 'success',
      href: `${NIDHI_CUSTOMER_TELLER_PATH}${scopeQuery}&tab=session`,
    },
  ];

  if (delegate && !reviewerRole) return <div className="workspace-stack">
    <PageHeader as="h1" variant="banner" size="sm" title={copy.customerNavApprovals}
      leading={<DashboardIllustration variant="vault-shield" size="sm" />} />
    {queue}
  </div>;

  return (
    <div className="workspace-stack">
      <PageHeader
        as="h1"
        variant="banner"
        size="sm"
        title={copy.customerNavApprovals}
        subtitle={copy.customerReviewOnly}
        scope={<StatusBadge status="REVIEW_ONLY" label={copy.uiReviewOnlyLabel} size="sm" />}
        leading={<DashboardIllustration variant="vault-shield" size="sm" />}
      />

      {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}

      {queue}
      <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.opsQueueSummary} />

      <SectionTabs
        ariaLabel={copy.customerApprovalRequestsTitle}
        activeTab={activeTab}
        onChange={(next) => navigate(next, 1)}
        tabs={[
          { id: 'ALL', label: copy.customerAllStatuses, count: unifiedInbox?.counts.all ?? data.requests.length, icon: 'list' },
          { id: 'MY_TASKS', label: copy.wp28InboxMyTasks, icon: 'assignment_ind' },
          { id: 'AWAITING_REVIEW', label: copy.wp28InboxAwaitingReview, count: unifiedInbox?.counts.awaitingReview ?? 0, icon: 'pending_actions' },
          { id: 'RETURNED', label: copy.wp28InboxReturned, count: unifiedInbox?.counts.returned ?? 0, icon: 'undo' },
          { id: 'AUTHORIZED', label: copy.wp28InboxAuthorized, count: unifiedInbox?.counts.authorized ?? 0, icon: 'verified' },
          { id: 'COMPLETED', label: copy.wp28InboxCompleted, count: unifiedInbox?.counts.completed ?? 0, icon: 'done_all' },
          { id: 'EXCEPTIONS', label: copy.wp28InboxExceptions, count: unifiedInbox?.counts.exceptions ?? 0, icon: 'warning' },
        ]}
      />

      <section className="card workspace-panel" aria-labelledby="customer-approval-requests-title">
        <div className="card-header">
          <h2 id="customer-approval-requests-title">{copy.customerApprovalRequestsTitle}</h2>
        </div>
        <FilterBar
          copy={copy}
          search={query}
          onSearchChange={setQuery}
          searchPlaceholder={copy.search}
          activeFilterCount={query.trim() ? 1 : 0}
          onClear={() => setQuery('')}
        />
        <div className="nidhi-table-scroll">
          <table className="nidhi-table">
            <thead>
              <tr>
                <th>{copy.customerRequestTypeLabel}</th>
                <th>{copy.customerEntityLabel}</th>
                <th>{copy.statusLabel}</th>
                <th>{copy.customerRequestedByLabel}</th>
                <th>{copy.customerReviewedByLabel}</th>
                <th>{copy.remarksLabel}</th>
                <th>{copy.customerActionsLabel}</th>
              </tr>
            </thead>
            <tbody>
              {filteredWorkflows.length === 0 ? (
                <tr><td colSpan={7}>{copy.customerNoApprovalRequests}</td></tr>
              ) : filteredWorkflows.map((req) => {
                const legacy = req.source === 'APPROVAL_REQUEST' ? legacyApprovalById.get(req.id) : undefined;
                const opLabel = localizedOpLabel(copy, req.operationTitleKey, req.operationKind);
                const makerDisplay = req.makerUnknown || !req.makerName ? copy.wp28UnknownLegacyActor : req.makerName;
                const checkerDisplay = req.checkerUnknown ? copy.wp28UnknownLegacyActor : (req.checkerName ?? copy.customerNone);
                const wsParams = new URLSearchParams({ branch: activeBranchId, lang: language });
                if (req.onboardingCaseId) {
                  wsParams.set('view', reviewerRole === 'checker' ? 'review' : 'case');
                  wsParams.set('caseId', req.onboardingCaseId);
                } else if (req.source === 'WORKFLOW') {
                  if (req.applicationId) wsParams.set('applicationId', req.applicationId);
                  wsParams.set('workflowRequestId', req.id);
                }
                return (
                  <tr key={`${req.source}-${req.id}`}>
                    <td>
                      <div className="workspace-cell-primary">{opLabel}</div>
                      <div className="workspace-cell-secondary">v{req.revision}</div>
                    </td>
                    <td>
                      <div>{req.subjectLabel}</div>
                      <div className="workspace-cell-secondary">
                        {[req.memberName, req.businessRef, req.amount ? displayAmount(req.amount) : null].filter(Boolean).join(' · ')}
                      </div>
                    </td>
                    <td>
                      <div className="nidhi-stage-cell">
                        <StatusBadge
                          status={req.stage}
                          label={localizedStage(copy, req.stage)}
                        />
                        {signoffs.filter(row => row.requestId === req.id).map(row =>
                          <StatusBadge key={row.requestId} status={row.mandate} tone={row.signedBy ? 'success' : 'warning'}
                            label={signoffLabel(copy, row)} />)}
                        <span className="workspace-cell-secondary">{localizedExecution(copy, req.executionStatus)}</span>
                      </div>
                    </td>
                    <td>
                      {makerDisplay}
                      {req.assignedToName && <div className="workspace-cell-secondary">{copy.customerAssignedToLabel} · {req.assignedToName}</div>}
                    </td>
                    <td>{checkerDisplay}</td>
                    <td>{req.reviewNotes ?? req.returnReason ?? copy.customerNone}</td>
                    <td>
                      <div className="nidhi-wrap-actions">
                        {req.onboardingCaseId ? (
                          <Link href={req.remediationPath + "?" + wsParams.toString()} className="btn btn-secondary btn-sm">{copy.wp28OpenWorkspaceBtn}</Link>
                        ) : req.source === 'WORKFLOW' && (
                          <>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => void openWorkflowDetail(req)}
                            >
                              {copy.policyInspectBtn}
                            </button>
                            <Link
                              href={`${req.remediationPath}${req.remediationPath?.includes('?') ? '&' : '?'}${wsParams.toString()}`}
                              className="btn btn-secondary btn-sm"
                            >
                              {req.stage === 'AUTHORIZED' ? copy.wp28ExecuteApprovedBtn : copy.wp28OpenWorkspaceBtn}
                            </Link>
                          </>
                        )}
                        {req.source === 'APPROVAL_REQUEST' && reviewerRole === 'checker' && legacy?.canReview && (
                          <form className="workspace-inline-form" onSubmit={(event) => {
                            event.preventDefault();
                            const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
                            const action = submitter?.value;
                            if (action === 'APPROVE' || action === 'REJECT') {
                              const notes = String(new FormData(event.currentTarget).get('reviewNotes') ?? '');
                              void evaluateLegacyRequest(req.id, action, notes, legacy.payloadHash);
                            }
                          }}>
                            <input name="reviewNotes" className="form-control" aria-label={copy.remarksLabel} required minLength={2} maxLength={500} />
                            <button type="submit" value="APPROVE" className="btn btn-primary btn-sm" disabled={busy || !ready}>
                              {copy.customerReviewAcknowledge}
                            </button>
                            <button type="submit" value="REJECT" className="btn btn-secondary btn-sm" disabled={busy || !ready}>
                              {copy.rejectButton}
                            </button>
                          </form>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {(unifiedInbox.previousPage || unifiedInbox.nextPage) && (
          <div className="workspace-form-actions">
            <button type="button" className="btn btn-secondary" disabled={!ready || !unifiedInbox.previousPage}
              onClick={() => navigate(activeTab, unifiedInbox.previousPage ?? 1)}>{copy.uiPrevious}</button>
            <button type="button" className="btn btn-secondary" disabled={!ready || !unifiedInbox.nextPage}
              onClick={() => navigate(activeTab, unifiedInbox.nextPage ?? 1)}>{copy.uiNext}</button>
          </div>
        )}
      </section>

      <ModalDialog
        open={Boolean(selectedDetail)}
        onClose={() => setSelectedDetail(null)}
        title={selectedDetail ? `${localizedOpLabel(copy, selectedDetail.operationTitleKey, selectedDetail.operationKind)} · ${selectedDetail.businessRef}` : ''}
        subtitle={selectedDetail?.subjectLabel}
        icon="fact_check"
        size="lg"
        closeLabel={copy.uiClose}
      >
        {selectedDetail && (
          <div className="workspace-stack">
            <div className="nidhi-modal-split-actions">
              <StatusBadge status={selectedDetail.stage} label={`${localizedStage(copy, selectedDetail.stage)} · v${selectedDetail.revision}`} />
              {selectedDetail.remediationPath && (
                <Link
                  href={`${selectedDetail.remediationPath}${selectedDetail.remediationPath.includes('?') ? '&' : '?'}${new URLSearchParams({ branch: activeBranchId, lang: language, workflowRequestId: selectedDetail.id }).toString()}`}
                  className="btn btn-secondary btn-sm"
                >
                  {selectedDetail.stage === 'AUTHORIZED' ? copy.wp28ExecuteApprovedBtn : copy.wp28OpenWorkspaceBtn}
                </Link>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setClauseDrawerReqId(selectedDetail.id)}
              >
                {copy.wp29InspectClausesBtn}
              </button>
            </div>

            <dl className="nidhi-kv-grid">
              <div className="nidhi-kv-item">
                <dt>{copy.customerRequestedByLabel}</dt>
                <dd>{selectedDetail.makerUnknown || !selectedDetail.makerName ? copy.wp28UnknownLegacyActor : selectedDetail.makerName}</dd>
              </div>
              <div className="nidhi-kv-item">
                <dt>{copy.customerReviewedByLabel}</dt>
                <dd>{selectedDetail.checkerUnknown ? copy.wp28UnknownLegacyActor : (selectedDetail.checkerName ?? copy.customerNone)}</dd>
              </div>
              {selectedDetail.memberName && (
                <div className="nidhi-kv-item">
                  <dt>{copy.members}</dt>
                  <dd>{selectedDetail.memberName}</dd>
                </div>
              )}
              {selectedDetail.amount && (
                <div className="nidhi-kv-item">
                  <dt>{copy.customerCollectionAmountLabel}</dt>
                  <dd>{displayAmount(selectedDetail.amount)}</dd>
                </div>
              )}
            </dl>

            {selectedSignoff && <InlineNotice tone={selectedSignoff.canReview ? 'success' : 'warning'}
              message={signoffLabel(copy, selectedSignoff)} />}
            <ComplianceCheckPanel
              copy={copy}
              checks={selectedDetail.checksJson}
              activeBranchId={activeBranchId}
              language={language}
            />

            {selectedDetail.artifacts && selectedDetail.artifacts.length > 0 && (
              <div className="workspace-panel nidhi-grid-gap-sm">
                <strong>{copy.wp28EvidenceAttachedLabel}</strong>
                {selectedDetail.artifacts.map((art) => (
                  <div key={art.id} className="nidhi-modal-split-actions">
                    <span>{art.category} · {(art.sizeBytes / 1024).toFixed(1)} KB</span>
                    <a
                      href={`${NIDHI_CUSTOMER_WORKFLOWS_API_PATH}?artifactId=${encodeURIComponent(art.id)}&branch=${encodeURIComponent(activeBranchId)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secondary btn-sm"
                    >
                      {copy.wp28OpenAttachedDocBtn}
                    </a>
                  </div>
                ))}
              </div>
            )}

            <WorkflowTimeline
              copy={copy}
              language={language}
              items={selectedDetail.revisions}
            />

            {reviewerRole === 'checker' && ['SUBMITTED', 'IN_REVIEW'].includes(selectedDetail.stage) && (
              selectedDetail.operationKind === 'publishDepositProduct' && !selectedDetail.policyEvidenceId ? (
                <div className="workspace-panel nidhi-grid-gap-sm">
                  <InlineNotice tone="info" message={copy.wp28ReviewInDepositWorkspaceNotice} />
                  <div className="workspace-form-actions">
                    <ActionLink
                      href={`${selectedDetail.remediationPath ?? `${NIDHI_CUSTOMER_DEPOSITS_PATH}?tab=schemes&sub=review`}${(selectedDetail.remediationPath ?? `${NIDHI_CUSTOMER_DEPOSITS_PATH}?tab=schemes&sub=review`).includes('?') ? '&' : '?'}${new URLSearchParams({ branch: activeBranchId, lang: language, workflowRequestId: selectedDetail.id }).toString()}`}
                      variant="primary-pill"
                      size="sm"
                      icon="open_in_new"
                    >
                      {copy.wp28OpenWorkspaceBtn}
                    </ActionLink>
                  </div>
                </div>
              ) : (
              <div className="workspace-panel nidhi-grid-gap-md">
                {notice?.error && (
                  <InlineNotice tone="danger" message={notice.message} />
                )}
                <p className="workspace-cell-secondary">{copy.wp28ReturnReasonRequired}</p>
                <label className="workspace-field">
                  <span>{copy.remarksLabel}</span>
                  <textarea
                    className="form-control"
                    rows={3}
                    value={reviewNotes}
                    onChange={(e) => setReviewNotes(e.target.value)}
                    minLength={8}
                    maxLength={500}
                  />
                </label>
                <div className="workspace-form-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || reviewNotes.trim().length < 8 || selectedSignoff?.canReview === false}
                    onClick={() => void reviewWorkflow('APPROVE')}
                  >
                    {copy.wp28ApproveAndVerifyBtn}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy || reviewNotes.trim().length < 8}
                    onClick={() => void reviewWorkflow('RETURN')}
                  >
                    {copy.wp28ReturnToMakerBtn}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy || reviewNotes.trim().length < 8}
                    onClick={() => void reviewWorkflow('REJECT')}
                  >
                    {copy.rejectButton}
                  </button>
                </div>
              </div>
              )
            )}
          </div>
        )}
      </ModalDialog>
      {clauseDrawerReqId && (
        <TransactionComplianceDrawer
          copy={copy}
          activeBranchId={activeBranchId}
          workflowRequestId={clauseDrawerReqId}
          onClose={() => setClauseDrawerReqId(null)}
        />
      )}
    </div>
  );
}
