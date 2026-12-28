'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge, StepTimeline, type StepTimelineItem } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import {
  NIDHI_CUSTOMER_APPROVALS_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_MEMBERS_PATH,
  NIDHI_CUSTOMER_SHARES_API_PATH,
} from '@/lib/nidhi/edition';
import type { ShareTransactionLifecycle } from '@/lib/nidhi/membership/shareLifecyclePolicy';

type Copy = typeof en.nidhi;

export type ShareApplicationItem = {
  id: string;
  fundingReference: string;
  memberProfileId: string;
  memberNumber: string;
  memberName: string;
  shareClass: string;
  shareCount: number;
  nominalValue: string;
  totalAmount: string;
  funded: boolean;
  allotment: { id: string; certificateNo: string; range: string; date: string } | null;
  certificate?: { id: string; serialNumber: string } | null;
  onboardingCaseId?: string | null;
  subscriptionWorkflow?: {
    id: string;
    stage: string;
    revision: number;
    decisionId: string | null;
    passedChecks: number;
    blockedChecks: number;
  } | null;
  allotmentWorkflow?: {
    id: string;
    stage: string;
    revision: number;
    decisionId: string | null;
    passedChecks: number;
    blockedChecks: number;
  } | null;
  matchedBankLine?: { id: string; bankLabel: string; amount: string; postingDate: string } | null;
  amountMismatchLines?: Array<{ id: string; amount: string; reference: string }>;
  stagedPayment?: {
    lineId: string;
    statementId: string;
    fileHash: string | null;
    bankName: string;
    amount: string;
    postingDate: string;
  } | null;
  lifecycle?: ShareTransactionLifecycle;
  createdAt: string;
};

type BankAccountOption = { id: string; name: string; bankName: string; accountNo: string };

function roleText(copy: Copy, role: ShareTransactionLifecycle['responsibleRole']) {
  const m = copy.memberOnboarding;
  if (role === 'MAKER') return m.roleMaker;
  if (role === 'CHECKER') return m.roleChecker;
  return m.roleCompleted;
}

function stepLabel(copy: Copy, key: ShareTransactionLifecycle['steps'][number]['key']) {
  const m = copy.memberOnboarding;
  const map: Record<ShareTransactionLifecycle['steps'][number]['key'], string> = {
    requested: m.shareStepRequested,
    subscriptionApproval: m.shareStepSubApproval,
    paymentSettlement: m.shareStepPayment,
    allotmentApproval: m.shareStepAllotApproval,
    allottedRegister: m.shareStepAllotted,
    certificateIssued: m.shareStepCertificate,
  };
  return map[key];
}

function actionLabel(copy: Copy, code: string) {
  const m = copy.memberOnboarding;
  const map: Record<string, string> = {
    SUBMIT_SUBSCRIPTION: m.shareActSubmitSub,
    APPROVE_SUBSCRIPTION: m.shareActApproveSub,
    SUBMIT_PAYMENT: m.shareActSubmitPay,
    CONFIRM_AND_POST_PAYMENT: m.shareActConfirmPay,
    SUBMIT_ALLOTMENT: m.shareActSubmitAllot,
    APPROVE_ALLOTMENT: m.shareActApproveAllot,
    EXECUTE_ALLOTMENT: m.shareActExecuteAllot,
    ISSUE_CERTIFICATE: m.shareActIssueCert,
    COMPLETE: m.shareActComplete,
  };
  return map[code] ?? m.shareActSubmitSub;
}

export default function ShareTransactionWorkspace({
  copy,
  language,
  activeBranchId,
  businessDate,
  reviewerRole,
  applications,
  selectedAppId,
  onSelectAppId,
  bankAccounts,
  busy,
  ready,
  sendShareCommand,
  onViewCertificate,
  inModal = false,
}: {
  copy: Copy;
  language: string;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  applications: ShareApplicationItem[];
  selectedAppId: string;
  onSelectAppId: (id: string) => void;
  bankAccounts: BankAccountOption[];
  busy: boolean;
  ready: boolean;
  sendShareCommand: (payload: Record<string, unknown>, onSuccess?: () => void) => Promise<void>;
  onViewCertificate?: (certificateId: string, autoPrint?: boolean) => void;
  inModal?: boolean;
}) {
  const m = copy.memberOnboarding;
  const app = applications.find((item) => item.id === selectedAppId) ?? applications[0] ?? null;
  const [selectedBankId, setSelectedBankId] = useState(bankAccounts[0]?.id ?? '');
  const [checkerNotes, setCheckerNotes] = useState('');
  const [actionDate, setActionDate] = useState(businessDate);
  const scopeQs = `branch=${encodeURIComponent(activeBranchId)}&lang=${encodeURIComponent(language)}`;

  const { amount: inr } = useWorkspaceFormats();
  if (!app || !app.lifecycle) return null;

  const lc = app.lifecycle;
  const member360Href = `${NIDHI_CUSTOMER_MEMBERS_PATH}?${scopeQs}&view=profile&memberId=${encodeURIComponent(app.memberProfileId)}`;
  const approvalsHref = `${NIDHI_CUSTOMER_APPROVALS_PATH}?${scopeQs}`;
  const fdHref = `${NIDHI_CUSTOMER_DEPOSITS_PATH}?${scopeQs}&member=${encodeURIComponent(app.memberProfileId)}&kind=FD`;
  const rdHref = `${NIDHI_CUSTOMER_DEPOSITS_PATH}?${scopeQs}&member=${encodeURIComponent(app.memberProfileId)}&kind=RD`;
  const savingsHref = `${NIDHI_CUSTOMER_DEPOSITS_PATH}?${scopeQs}&member=${encodeURIComponent(app.memberProfileId)}&kind=SAVINGS`;
  const onboardingHref = app.onboardingCaseId
    ? `${NIDHI_CUSTOMER_MEMBERS_PATH}?${scopeQs}&view=case&caseId=${encodeURIComponent(app.onboardingCaseId)}`
    : null;

  const activeWf = app.funded ? app.allotmentWorkflow : app.subscriptionWorkflow;
  const hasMismatch = (app.amountMismatchLines?.length ?? 0) > 0;
  const paymentReady = Boolean(app.matchedBankLine || app.stagedPayment);
  const subWfPendingOrApproved = Boolean(app.subscriptionWorkflow && ['SUBMITTED', 'IN_REVIEW', 'AUTHORIZED', 'EXECUTED'].includes(app.subscriptionWorkflow.stage));
  const allotWfPendingOrApproved = Boolean(app.allotmentWorkflow && ['SUBMITTED', 'IN_REVIEW', 'AUTHORIZED', 'EXECUTED'].includes(app.allotmentWorkflow.stage));

  const timelineSteps: StepTimelineItem[] = lc.steps.map((step) => ({
    id: step.key,
    label: stepLabel(copy, step.key),
    description: step.status === 'DONE' ? m.complete : roleText(copy, step.responsibleRole),
    status: step.status === 'DONE' ? 'done' : step.status === 'CURRENT' ? 'active' : 'pending',
  }));

  const statusText = (item: ShareApplicationItem) =>
    item.allotment ? copy.policyApproved : item.funded ? copy.fundingPending : copy.policyPending;

  return (
    <section
      className={inModal ? 'workspace-stack' : 'card workspace-panel workspace-stack nidhi-share-lifecycle-card'}
      aria-labelledby="share-lifecycle-workspace-title"
    >
      {!inModal && (
        <div className="workspace-panel-header">
          <div>
            <h2 id="share-lifecycle-workspace-title">{m.shareLifecycleTitle}</h2>
            <p className="workspace-muted">
              {app.memberNumber} · {app.memberName} · {app.shareCount} {m.sharesCountSuffix} ({inr(app.totalAmount)})
            </p>
          </div>
          <div className="workspace-row-actions">
            <StatusBadge
              status={lc.responsibleRole === 'COMPLETED' ? 'APPROVED' : 'PENDING'}
              label={`${m.responsibleRoleLabel}: ${roleText(copy, lc.responsibleRole)}`}
            />
            {applications.length > 1 && (
              <select
                aria-label={copy.customerShareApplicationsTitle}
                className="form-control nidhi-select-compact"
                value={app.id}
                onChange={(e) => onSelectAppId(e.target.value)}
              >
                {applications.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.memberNumber} · {item.memberName} ({item.shareCount} {m.sharesCountSuffix} · {statusText(item)})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      )}
      {inModal && <h3 id="share-lifecycle-workspace-title" className="sr-only">{m.shareLifecycleTitle}</h3>}

      <dl className="nidhi-kpi-grid-4">
        <div className="nidhi-kpi-tile">
          <dt>{copy.memberNumber}</dt>
          <dd>{app.memberNumber} · {app.memberName}</dd>
        </div>
        <div className="nidhi-kpi-tile">
          <dt>{copy.customerShareCountLabel}</dt>
          <dd>{app.shareCount} × {inr(app.nominalValue)}</dd>
        </div>
        <div className="nidhi-kpi-tile">
          <dt>{m.calculatedSubAmount}</dt>
          <dd>{inr(app.totalAmount)}</dd>
        </div>
        <div className="nidhi-kpi-tile">
          <dt>{m.pendingActionLabel}</dt>
          <dd>{app.allotment ? `#${app.allotment.certificateNo} (${app.allotment.range})` : actionLabel(copy, lc.pendingActionCode)}</dd>
        </div>
      </dl>

      <StepTimeline
        variant="compact-pills"
        size="sm"
        tone="primary"
        ariaLabel={m.shareLifecycleTitle}
        steps={timelineSteps}
      />

      {hasMismatch && !app.funded && (
        <div role="alert" className="workspace-alert workspace-alert--error">
          <strong>{m.paymentMismatchWarning}</strong>
        </div>
      )}

      {!app.funded && !paymentReady && (
        <div role="status" className="workspace-alert workspace-alert--warn">
          <span>{m.paymentMissingWarning}</span>
        </div>
      )}

      {app.stagedPayment && !app.funded && (
        <div role="status" className="workspace-alert">
          <StatusBadge status="PENDING" label={m.syntheticPaymentBadge} />{' '}
          <span>{m.stagedPaymentReadyNote}: {app.stagedPayment.bankName} ({inr(app.stagedPayment.amount)})</span>
        </div>
      )}

      {app.matchedBankLine && !app.funded && (
        <div role="status" className="workspace-alert">
          <span>{m.confirmedPaymentReadyNote}: {app.matchedBankLine.bankLabel} ({inr(app.matchedBankLine.amount)})</span>
        </div>
      )}

      {reviewerRole === 'maker' && !app.allotment && (
        <div className="nidhi-action-strip">
          {!app.funded && (
            <div className="workspace-row-actions">
              {!subWfPendingOrApproved && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !ready}
                  onClick={() => void sendShareCommand({
                    command: 'submitShareCompliance',
                    applicationId: app.id,
                    phase: 'subscription',
                    businessDate: actionDate,
                  })}
                >
                  {m.submitSubscriptionReviewBtn}
                </button>
              )}
              {!paymentReady && (
                <>
                  {bankAccounts.length > 0 && (
                    <select
                      aria-label={copy.customerBankAccountLabel}
                      className="form-control nidhi-select-compact"
                      value={selectedBankId}
                      onChange={(e) => setSelectedBankId(e.target.value)}
                    >
                      {bankAccounts.map((b) => (
                        <option key={b.id} value={b.id}>{b.name} ({b.bankName})</option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy || !ready}
                    onClick={() => void sendShareCommand({
                      command: 'recordSyntheticSharePayment',
                      applicationId: app.id,
                      bankAccountId: selectedBankId || undefined,
                      businessDate: actionDate,
                    })}
                  >
                    {m.simulateSandboxPaymentBtn} ({inr(app.totalAmount)})
                  </button>
                </>
              )}
              {subWfPendingOrApproved && paymentReady && (
                <span className="workspace-muted">{m.shareActConfirmPay}</span>
              )}
            </div>
          )}

          {app.funded && !app.allotment && (
            <div className="workspace-row-actions">
              {!allotWfPendingOrApproved ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !ready}
                  onClick={() => void sendShareCommand({
                    command: 'submitShareCompliance',
                    applicationId: app.id,
                    phase: 'allotment',
                    businessDate: actionDate,
                  })}
                >
                  {m.submitAllotmentReviewBtn}
                </button>
              ) : (
                <span className="workspace-muted">{m.shareActApproveAllot}</span>
              )}
            </div>
          )}
        </div>
      )}

      {reviewerRole === 'checker' && !app.allotment && (
        <div className="nidhi-action-strip" aria-labelledby="checker-share-workspace-heading">
          <div className="member-row-heading">
            <h3 id="checker-share-workspace-heading">{m.checkerShareWorkspaceTitle}</h3>
            {activeWf && (
              <StatusBadge
                status="APPROVED"
                label={`${copy.wp28ComplianceTitle}: ${activeWf.passedChecks} ${copy.wp28CheckPassed}`}
              />
            )}
          </div>
          <div className="workspace-form-grid">
            <label className="workspace-field">
              <span>{copy.opsValueDate}</span>
              <input
                type="date"
                className="form-control"
                value={actionDate}
                onChange={(e) => setActionDate(e.target.value)}
              />
            </label>
            <label className="workspace-field">
              <span>{copy.notesLabel}</span>
              <input
                type="text"
                className="form-control"
                maxLength={300}
                value={checkerNotes}
                onChange={(e) => setCheckerNotes(e.target.value)}
                placeholder={copy.wp28ReturnReasonRequired}
              />
            </label>
          </div>
          <div className="workspace-row-actions">
            {!app.funded && subWfPendingOrApproved && paymentReady && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy || !ready}
                onClick={() => void sendShareCommand({
                  command: 'confirmAndPostShareSubscription',
                  applicationId: app.id,
                  businessDate: actionDate,
                  settlementLineId: app.matchedBankLine?.id,
                  statementId: app.stagedPayment?.statementId,
                  fileHash: app.stagedPayment?.fileHash ?? undefined,
                  workflowRequestId: app.subscriptionWorkflow?.id,
                  approveWorkflow: app.subscriptionWorkflow ? ['SUBMITTED', 'IN_REVIEW'].includes(app.subscriptionWorkflow.stage) : false,
                  notes: checkerNotes || undefined,
                })}
              >
                {m.confirmAndPostPaymentBtn}
              </button>
            )}
            {app.funded && !app.allotment && allotWfPendingOrApproved && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy || !ready}
                onClick={() => void sendShareCommand({
                  command: 'approveAndAllotShares',
                  applicationId: app.id,
                  businessDate: actionDate,
                  workflowRequestId: app.allotmentWorkflow?.id,
                  approveWorkflow: app.allotmentWorkflow ? ['SUBMITTED', 'IN_REVIEW'].includes(app.allotmentWorkflow.stage) : false,
                  autoIssueCertificate: true,
                  notes: checkerNotes || undefined,
                })}
              >
                {m.approveAndAllotSharesBtn}
              </button>
            )}
            {((!app.funded && !subWfPendingOrApproved) || (app.funded && !allotWfPendingOrApproved)) && (
              <span className="workspace-muted">{actionLabel(copy, lc.pendingActionCode)}</span>
            )}
            <Link className="btn btn-secondary btn-sm" href={approvalsHref}>{copy.customerNavApprovals}</Link>
          </div>
        </div>
      )}

      {app.allotment && (
        <div className="nidhi-action-strip">
          <div className="member-row-heading">
            <strong>{m.shareRegisterUpdatedMsg}</strong>
            <StatusBadge status="APPROVED" label={`#${app.allotment.certificateNo} (${app.allotment.range})`} />
          </div>
          <div className="workspace-row-actions">
            {app.certificate ? (
              <>
                {onViewCertificate && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy || !ready}
                    onClick={() => onViewCertificate(app.certificate!.id, false)}
                  >
                    {copy.shareCertificate.viewCertificateBtn}
                  </button>
                )}
                <a
                  className="btn btn-secondary btn-sm"
                  href={`${NIDHI_CUSTOMER_SHARES_API_PATH}?certificateId=${encodeURIComponent(app.certificate.id)}&download=1&branch=${encodeURIComponent(activeBranchId)}`}
                >
                  {m.download}
                </a>
                {onViewCertificate && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy || !ready}
                    onClick={() => onViewCertificate(app.certificate!.id, true)}
                  >
                    {copy.uiPrint}
                  </button>
                )}
              </>
            ) : (
              reviewerRole === 'checker' && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !ready}
                  onClick={() => void sendShareCommand({
                    command: 'issueShareCertificate',
                    allotmentId: app.allotment!.id,
                    serialNumber: `CERT-${app.allotment!.certificateNo}`,
                    templateVersion: 'v1',
                  })}
                >
                  {copy.customerIssueCertificateBtn}
                </button>
              )
            )}
            <Link className="btn btn-secondary btn-sm" href={member360Href}>{m.backToMember360}</Link>
            {onboardingHref && (
              <Link className="btn btn-secondary btn-sm" href={onboardingHref}>{m.continueToOnboarding}</Link>
            )}
            {reviewerRole === 'maker' && (
              <>
                <Link className="btn btn-secondary btn-sm" href={fdHref}>{m.fd}</Link>
                <Link className="btn btn-secondary btn-sm" href={rdHref}>{m.rd}</Link>
                <Link className="btn btn-secondary btn-sm" href={savingsHref}>{m.savings}</Link>
              </>
            )}
          </div>
        </div>
      )}

      <details className="member-terms-details">
        <summary>{copy.uiDetails}</summary>
        <dl className="nidhi-kpi-grid-4">
          <div className="nidhi-kpi-tile"><dt>{copy.referenceLabel}</dt><dd><code>{app.fundingReference}</code></dd></div>
          {app.subscriptionWorkflow?.decisionId && (
            <div className="nidhi-kpi-tile"><dt>{copy.customerPostSubscriptionBtn}</dt><dd><code>{app.subscriptionWorkflow.decisionId}</code></dd></div>
          )}
          {app.allotmentWorkflow?.decisionId && (
            <div className="nidhi-kpi-tile"><dt>{copy.customerAllotSharesBtn}</dt><dd><code>{app.allotmentWorkflow.decisionId}</code></dd></div>
          )}
        </dl>
      </details>
    </section>
  );
}
