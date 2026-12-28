'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useEffect, useState } from 'react';
import {
  ActionButton,
  ActionLink,
  EmptyState,
  InlineNotice,
  ModalDialog,
  SectionTabs,
  StatusBadge,
} from '@/components/nidhi/ui';
import type { OnboardingAccess, OnboardingCaseView } from '@/lib/nidhi/membership/onboarding';
import { NIDHI_CUSTOMER_MEMBERS_API_PATH } from '@/lib/nidhi/edition';
import {
  caseDocumentHref,
  documentLabel,
  duplicateLabel,
  membersHref,
  stageLabel,
  type Labels,
} from './onboardingUi';

type ApplicationModalTab = 'overview' | 'applicant' | 'documents' | 'timeline';

export default function MemberApplicationModal({
  open,
  onClose,
  caseId,
  copy,
  branch,
  scope,
  access,
}: {
  open: boolean;
  onClose: () => void;
  caseId: string | null;
  copy: Labels;
  language: string;
  branch: string;
  scope: string;
  access: OnboardingAccess;
}) {
  const m = copy.memberOnboarding;
  const [tab, setTab] = useState<ApplicationModalTab>('overview');
  const [caseData, setCaseData] = useState<OnboardingCaseView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !caseId) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setCaseData(null);
      setError(null);
      setTab('overview');
      try {
        const res = await fetch(
          `${NIDHI_CUSTOMER_MEMBERS_API_PATH}?onboarding=1&branch=${encodeURIComponent(branch)}&caseId=${encodeURIComponent(caseId)}`,
          { cache: 'no-store' },
        );
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.data) throw new Error(body?.error || copy.readError);
        if (!cancelled) setCaseData(body.data as OnboardingCaseView);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : copy.readError);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, caseId, branch, copy.readError]);

  const dates = useWorkspaceFormats().timestamps;
  const fullHref = caseData
    ? membersHref(scope, {
        view: caseData.reviewer || (access === 'checker' && caseData.stage !== 'ADMITTED') ? 'review' : 'case',
        caseId: caseData.id,
      })
    : undefined;
  const fullLabel = caseData?.stage === 'RETURNED' && access === 'maker'
    ? m.reopen
    : caseData?.editor
      ? m.resume
      : copy.memberModalOpenFullBtn;

  return (
    <ModalDialog
      open={open && Boolean(caseId)}
      onClose={onClose}
      variant="standard"
      size="lg"
      icon="assignment_ind"
      title={caseData?.data.personal?.name || caseData?.reference || m.onboarding}
      subtitle={caseData ? `${caseData.reference}${caseData.customerRef ? ` · ${caseData.customerRef}` : ''}` : undefined}
      closeLabel={copy.uiClose}
      footer={
        <>
          <ActionButton type="button" variant="outline-pill" size="sm" onClick={onClose}>
            {copy.uiClose}
          </ActionButton>
          {caseData && (
            <div className="nidhi-member-row-actions">
              {caseData.member?.id && (
                <ActionLink
                  href={membersHref(scope, { view: 'profile', memberId: caseData.member.id })}
                  variant="outline-pill"
                  size="sm"
                  icon="person"
                >
                  {m.profile}
                </ActionLink>
              )}
              {fullHref && (
                <ActionLink href={fullHref} variant="primary-pill" size="sm" icon="open_in_new">
                  {fullLabel}
                </ActionLink>
              )}
            </div>
          )}
        </>
      }
    >
      <div className="nidhi-modal--compact workspace-stack">
        {error && <InlineNotice tone="danger" message={error} />}

        {loading || !caseData ? (
          loading ? (
            <div className="nidhi-modal-loading">
              <span className="material-icons-outlined" aria-hidden="true">hourglass_top</span>
              <span>{copy.memberModalLoading}</span>
            </div>
          ) : null
        ) : (
          <>
            <SectionTabs
              ariaLabel={m.onboarding}
              activeTab={tab}
              onChange={setTab}
              tabs={[
                { id: 'overview', label: copy.memberModalTabSummary, icon: 'dashboard' },
                { id: 'applicant', label: copy.memberModalTabApplicant, icon: 'person' },
                { id: 'documents', label: m.documents, icon: 'badge', count: caseData.documents.length },
                { id: 'timeline', label: m.timeline, icon: 'history', count: caseData.timeline.length },
              ]}
            />

            {tab === 'overview' && (
              <div className="workspace-stack">
                <div className="nidhi-compact-stat-row nidhi-compact-stat-row--4">
                  <div className="nidhi-compact-stat-tile">
                    <span className="nidhi-compact-stat-tile__label">{copy.statusLabel}</span>
                    <strong className="nidhi-compact-stat-tile__value">{stageLabel(copy, caseData.stage)}</strong>
                  </div>
                  <div className="nidhi-compact-stat-tile">
                    <span className="nidhi-compact-stat-tile__label">{copy.customerRequestedByLabel}</span>
                    <strong className="nidhi-compact-stat-tile__value">{caseData.owner ?? '—'}</strong>
                  </div>
                  <div className="nidhi-compact-stat-tile">
                    <span className="nidhi-compact-stat-tile__label">{m.duplicates}</span>
                    <strong className="nidhi-compact-stat-tile__value">{duplicateLabel(copy, caseData.screening.status)}</strong>
                  </div>
                  <div className="nidhi-compact-stat-tile">
                    <span className="nidhi-compact-stat-tile__label">{copy.createdAtLabel}</span>
                    <strong className="nidhi-compact-stat-tile__value">{dates.format(new Date(caseData.updatedAt))}</strong>
                  </div>
                </div>

                <div className="nidhi-p4-chip-row">
                  <StatusBadge
                    status={caseData.completeness.personal ? 'APPROVED' : 'PENDING'}
                    label={m.personal}
                    tone={caseData.completeness.personal ? 'success' : 'warning'}
                    size="sm"
                  />
                  <StatusBadge
                    status={caseData.completeness.contact ? 'APPROVED' : 'PENDING'}
                    label={m.contact}
                    tone={caseData.completeness.contact ? 'success' : 'warning'}
                    size="sm"
                  />
                  <StatusBadge
                    status={caseData.completeness.documents ? 'APPROVED' : 'PENDING'}
                    label={m.documents}
                    tone={caseData.completeness.documents ? 'success' : 'warning'}
                    size="sm"
                  />
                  <StatusBadge
                    status={caseData.completeness.duplicates ? 'APPROVED' : 'PENDING'}
                    label={m.duplicates}
                    tone={caseData.completeness.duplicates ? 'success' : 'warning'}
                    size="sm"
                  />
                  <StatusBadge
                    status={caseData.membershipSummary.ageEligible ? 'APPROVED' : 'PENDING'}
                    label={caseData.membershipSummary.ageEligible ? m.eligibleStatus : m.incomplete}
                    tone={caseData.membershipSummary.ageEligible ? 'success' : 'warning'}
                    size="sm"
                  />
                </div>
              </div>
            )}

            {tab === 'applicant' && (
              <dl className="nidhi-modal-kv-grid">
                <div>
                  <dt>{copy.fullNameLabel}</dt>
                  <dd>{caseData.data.personal?.name || '—'}</dd>
                </div>
                <div>
                  <dt>{copy.customerDobLabel}</dt>
                  <dd>{caseData.data.personal?.birthDate || '—'}</dd>
                </div>
                <div>
                  <dt>{m.phone}</dt>
                  <dd>{caseData.data.contact?.phone || '—'}</dd>
                </div>
                <div>
                  <dt>{m.email}</dt>
                  <dd>{caseData.data.contact?.email || '—'}</dd>
                </div>
                <div>
                  <dt>{m.address}</dt>
                  <dd>{[caseData.data.contact?.address, caseData.data.contact?.city, caseData.data.contact?.region, caseData.data.contact?.postalCode].filter(Boolean).join(', ') || '—'}</dd>
                </div>
                <div>
                  <dt>{m.admissionSharesRequiredLabel}</dt>
                  <dd>{caseData.membershipSummary.membershipSharesRequired}</dd>
                </div>
              </dl>
            )}

            {tab === 'documents' && (
              caseData.documents.length === 0 ? (
                <EmptyState icon="badge" title={m.missing} />
              ) : (
                <ul className="nidhi-modal-list">
                  {caseData.documents.map((doc) => (
                    <li key={doc.id} className="nidhi-modal-list__row">
                      <div className="nidhi-modal-list__main">
                        <strong>{documentLabel(copy, doc.requirement)}</strong>
                        <small>{[doc.fileName, doc.maskedReference, doc.expiresOn].filter(Boolean).join(' · ')}</small>
                      </div>
                      <ActionLink
                        href={caseDocumentHref(branch, caseData.id, caseData.revision.id, doc.id, true)}
                        variant="outline-pill"
                        size="sm"
                        icon="download"
                      >
                        {m.download}
                      </ActionLink>
                    </li>
                  ))}
                </ul>
              )
            )}

            {tab === 'timeline' && (
              caseData.timeline.length === 0 ? (
                <EmptyState icon="history" title={m.empty} />
              ) : (
                <ul className="nidhi-modal-list">
                  {caseData.timeline.slice(0, 8).map((entry, idx) => (
                    <li key={`${entry.action}-${entry.date}-${idx}`} className="nidhi-modal-list__row">
                      <div className="nidhi-modal-list__main">
                        <strong>{entry.action}</strong>
                        <small>{[entry.actor, dates.format(new Date(entry.date)), entry.remarks].filter(Boolean).join(' · ')}</small>
                      </div>
                    </li>
                  ))}
                </ul>
              )
            )}
          </>
        )}
      </div>
    </ModalDialog>
  );
}
