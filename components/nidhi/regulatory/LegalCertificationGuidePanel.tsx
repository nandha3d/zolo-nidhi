'use client';

import {
  ActionButton,
  ActionLink,
  ChecklistTimeline,
  InlineNotice,
  MetricStrip,
  PanelCard,
  StatusBadge,
  type ChecklistStepItem,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { ApplicabilityProfileItem } from './CompanyApplicabilityPanel';
import type { SourceCompletenessSummary } from './RegulatoryLibraryPanel';

export type CertificationGuideTabTarget =
  | 'regulatoryLibrary'
  | 'applicability'
  | 'policies'
  | 'statutoryOverrides'
  | 'statutory';

type BundleSummary = {
  id: string;
  bundleCode: string;
  reviewStatus: string;
};

type ClauseSummary = {
  id: string;
  clauseCode: string;
  reviewStatus: string;
};

type PolicySummary = {
  id: string;
  status: string;
};

type StatutoryInputSummary = {
  id: string;
  approved: boolean;
};

export default function LegalCertificationGuidePanel({
  copy,
  sourceCompleteness,
  bundles,
  clauseRevisions,
  applicabilityProfiles,
  policyVersions,
  statutoryInputs,
  staffHref,
  companySetupHref,
  depositsHref,
  lendingHref,
  onSwitchTab,
}: {
  copy: typeof en.nidhi;
  sourceCompleteness?: SourceCompletenessSummary | null;
  bundles: BundleSummary[];
  clauseRevisions: ClauseSummary[];
  applicabilityProfiles: ApplicabilityProfileItem[];
  policyVersions: PolicySummary[];
  statutoryInputs: StatutoryInputSummary[];
  staffHref: string;
  companySetupHref: string;
  depositsHref: string;
  lendingHref: string;
  onSwitchTab: (tab: CertificationGuideTabTarget) => void;
}) {
  const certifiedSources = sourceCompleteness?.professionallyReviewedCount ?? 0;
  const totalSources = sourceCompleteness?.totalCatalogued ?? 0;
  const archivedSources = sourceCompleteness?.archivedCount ?? 0;
  const profClausesCount = clauseRevisions.filter((c) => c.reviewStatus === 'PROFESSIONALLY_REVIEWED').length;
  const profBundlesCount = bundles.filter((b) => b.reviewStatus === 'PUBLISHED_PROFESSIONAL').length;
  const hasSignedApplicability = applicabilityProfiles.some(
    (p) => Boolean(p.approvedAt) && !p.isSyntheticTraining && p.professionalReviewStatus === 'CS_LEGAL_SIGNED',
  );
  const approvedPolicyCount = policyVersions.filter((p) => p.status === 'APPROVED').length;
  const approvedStatutoryCount = statutoryInputs.filter((s) => s.approved).length;

  const sourcesReady = totalSources > 0 && certifiedSources >= totalSources;
  const bundleReady = profBundlesCount > 0;
  const policyReady = approvedPolicyCount > 0 && approvedStatutoryCount > 0;

  const metrics: MetricItem[] = [
    {
      id: 'cert-sources',
      label: copy.certGuideMetricSources,
      value: `${certifiedSources} / ${totalSources}`,
      helper: `${copy.certGuideMetricArchivedHint}: ${archivedSources}`,
      icon: 'menu_book',
      tone: sourcesReady ? 'success' : 'warning',
      onClick: () => onSwitchTab('regulatoryLibrary'),
    },
    {
      id: 'cert-bundles',
      label: copy.certGuideMetricBundles,
      value: profBundlesCount,
      helper: `${copy.certGuideMetricClausesHint}: ${profClausesCount}`,
      icon: 'inventory_2',
      tone: bundleReady ? 'success' : 'warning',
      onClick: () => onSwitchTab('regulatoryLibrary'),
    },
    {
      id: 'cert-applicability',
      label: copy.certGuideMetricApplicability,
      value: hasSignedApplicability ? copy.certGuideStatusDone : copy.certGuideStatusPending,
      helper: 'CS_LEGAL_SIGNED',
      icon: 'verified',
      tone: hasSignedApplicability ? 'success' : 'warning',
      onClick: () => onSwitchTab('applicability'),
    },
    {
      id: 'cert-policies',
      label: copy.certGuideMetricPolicies,
      value: approvedPolicyCount,
      helper: `${copy.certGuideMetricStatutoryHint}: ${approvedStatutoryCount}`,
      icon: 'policy',
      tone: approvedPolicyCount > 0 ? 'success' : 'warning',
      onClick: () => onSwitchTab('policies'),
    },
  ];

  const timelineSteps: ChecklistStepItem[] = [
    {
      key: 'step-1',
      title: copy.certGuideStep1Title,
      subtitle: copy.certGuideStep1Role,
      icon: 'badge',
      status: 'DONE',
      statusLabel: copy.certGuideReadinessReady,
      statusTone: 'success',
    },
    {
      key: 'step-2',
      title: copy.certGuideStep2Title,
      subtitle: `${certifiedSources} / ${totalSources}`,
      icon: 'menu_book',
      status: sourcesReady ? 'DONE' : archivedSources > 0 ? 'CURRENT' : 'PENDING',
      statusLabel: sourcesReady ? copy.certGuideStatusDone : copy.certGuideStatusPending,
      statusTone: sourcesReady ? 'success' : 'warning',
    },
    {
      key: 'step-3',
      title: copy.certGuideStep3Title,
      subtitle: `${profBundlesCount} PUBLISHED_PROFESSIONAL`,
      icon: 'layers',
      status: bundleReady ? 'DONE' : profClausesCount > 0 ? 'CURRENT' : 'PENDING',
      statusLabel: bundleReady ? copy.certGuideStatusDone : copy.certGuideStatusPending,
      statusTone: bundleReady ? 'success' : 'warning',
    },
    {
      key: 'step-4',
      title: copy.certGuideStep4Title,
      subtitle: copy.certGuideStep4Role,
      icon: 'gavel',
      status: 'CURRENT',
      statusLabel: copy.certGuideStatusOptional,
      statusTone: 'info',
    },
    {
      key: 'step-5',
      title: copy.certGuideStep5Title,
      subtitle: hasSignedApplicability ? 'CS_LEGAL_SIGNED' : copy.certGuideStep5Role,
      icon: 'business',
      status: hasSignedApplicability ? 'DONE' : 'PENDING',
      statusLabel: hasSignedApplicability ? copy.certGuideStatusDone : copy.certGuideStatusPending,
      statusTone: hasSignedApplicability ? 'success' : 'warning',
    },
    {
      key: 'step-6',
      title: copy.certGuideStep6Title,
      subtitle: copy.certGuideStep6Role,
      icon: 'verified_user',
      status: policyReady ? 'DONE' : 'PENDING',
      statusLabel: policyReady ? copy.certGuideStatusDone : copy.certGuideStatusPending,
      statusTone: policyReady ? 'success' : 'warning',
    },
  ];

  const detailedSteps: Array<{
    num: string;
    title: string;
    role: string;
    where: string;
    capabilityStatus: 'READY' | 'PARTIAL';
    capabilityLabel: string;
    summary: string;
    bullets: string[];
    gapNote?: string;
    actions: Array<
      | { kind: 'tab'; label: string; tab: CertificationGuideTabTarget; icon: string }
      | { kind: 'link'; label: string; href: string; icon: string }
    >;
  }> = [
    {
      num: '1',
      title: copy.certGuideStep1Title,
      role: copy.certGuideStep1Role,
      where: copy.certGuideStep1Where,
      capabilityStatus: 'READY',
      capabilityLabel: copy.certGuideReadinessReady,
      summary: copy.certGuideStep1Summary,
      bullets: [copy.certGuideStep1B1, copy.certGuideStep1B2, copy.certGuideStep1B3],
      actions: [{ kind: 'link', label: copy.certGuideOpenStaffBtn, href: staffHref, icon: 'badge' }],
    },
    {
      num: '2',
      title: copy.certGuideStep2Title,
      role: copy.certGuideStep2Role,
      where: copy.certGuideStep2Where,
      capabilityStatus: 'READY',
      capabilityLabel: copy.certGuideReadinessReady,
      summary: copy.certGuideStep2Summary,
      bullets: [copy.certGuideStep2B1, copy.certGuideStep2B2, copy.certGuideStep2B3],
      actions: [{ kind: 'tab', label: copy.certGuideOpenLibraryBtn, tab: 'regulatoryLibrary', icon: 'menu_book' }],
    },
    {
      num: '3',
      title: copy.certGuideStep3Title,
      role: copy.certGuideStep3Role,
      where: copy.certGuideStep3Where,
      capabilityStatus: 'READY',
      capabilityLabel: copy.certGuideReadinessReady,
      summary: copy.certGuideStep3Summary,
      bullets: [copy.certGuideStep3B1, copy.certGuideStep3B2, copy.certGuideStep3B3],
      actions: [{ kind: 'tab', label: copy.certGuideOpenClausesBtn, tab: 'regulatoryLibrary', icon: 'layers' }],
    },
    {
      num: '4',
      title: copy.certGuideStep4Title,
      role: copy.certGuideStep4Role,
      where: copy.certGuideStep4Where,
      capabilityStatus: 'READY',
      capabilityLabel: copy.certGuideReadinessReady,
      summary: copy.certGuideStep4Summary,
      bullets: [copy.certGuideStep4B1, copy.certGuideStep4B2, copy.certGuideStep4B3],
      actions: [{ kind: 'tab', label: copy.certGuideOpenOverridesBtn, tab: 'statutoryOverrides', icon: 'gavel' }],
    },
    {
      num: '5',
      title: copy.certGuideStep5Title,
      role: copy.certGuideStep5Role,
      where: copy.certGuideStep5Where,
      capabilityStatus: 'READY',
      capabilityLabel: copy.certGuideReadinessReady,
      summary: copy.certGuideStep5Summary,
      bullets: [copy.certGuideStep5B1, copy.certGuideStep5B2, copy.certGuideStep5B3],
      actions: [
        { kind: 'tab', label: copy.certGuideOpenApplicabilityBtn, tab: 'applicability', icon: 'business' },
        { kind: 'tab', label: copy.certGuideOpenStatutoryBtn, tab: 'statutory', icon: 'assignment' },
        { kind: 'link', label: copy.certGuideOpenSetupBtn, href: companySetupHref, icon: 'settings' },
      ],
    },
    {
      num: '6',
      title: copy.certGuideStep6Title,
      role: copy.certGuideStep6Role,
      where: copy.certGuideStep6Where,
      capabilityStatus: 'READY',
      capabilityLabel: copy.certGuideReadinessReady,
      summary: copy.certGuideStep6Summary,
      bullets: [copy.certGuideStep6B1, copy.certGuideStep6B2, copy.certGuideStep6B3],
      gapNote: copy.certGuideStep6Gap,
      actions: [
        { kind: 'tab', label: copy.certGuideOpenPoliciesBtn, tab: 'policies', icon: 'policy' },
        { kind: 'link', label: copy.certGuideOpenDepositsBtn, href: depositsHref, icon: 'savings' },
        { kind: 'link', label: copy.certGuideOpenLendingBtn, href: lendingHref, icon: 'account_balance' },
      ],
    },
  ];

  const matrixRows = [
    { id: 'm1', step: copy.certGuideStep1Title, backend: copy.certGuideBackendReady, ui: copy.certGuideUiReady, note: copy.certGuideMatrixNoteStaff, uiTone: 'APPROVED' as const },
    { id: 'm2', step: copy.certGuideStep2Title, backend: copy.certGuideBackendReady, ui: copy.certGuideUiReady, note: copy.certGuideMatrixNoteLibrary, uiTone: 'APPROVED' as const },
    { id: 'm3', step: copy.certGuideStep3Title, backend: copy.certGuideBackendReady, ui: copy.certGuideUiReady, note: copy.certGuideMatrixNoteBundles, uiTone: 'APPROVED' as const },
    { id: 'm4', step: copy.certGuideStep4Title, backend: copy.certGuideBackendReady, ui: copy.certGuideUiReady, note: copy.certGuideMatrixNoteOverrides, uiTone: 'APPROVED' as const },
    { id: 'm5', step: copy.certGuideStep5Title, backend: copy.certGuideBackendReady, ui: copy.certGuideUiReady, note: copy.certGuideMatrixNotePhase1, uiTone: 'APPROVED' as const },
    { id: 'm6', step: copy.certGuideStep6Title, backend: copy.certGuideBackendReady, ui: copy.certGuideUiReady, note: copy.certGuideStep6Gap, uiTone: 'APPROVED' as const },
  ];

  return (
    <div className="workspace-stack" data-testid="nidhi-cert-guide-panel">
      <PanelCard
        title={copy.certGuideIntroTitle}
        subtitle={copy.certGuideIntroSubtitle}
        icon="assignment_turned_in"
        variant="summary-cap"
      >
        <div className="workspace-stack">
          <InlineNotice tone="info" message={copy.certGuideTourSeparateNote} />
          <div className="nidhi-cert-meaning-grid">
            <div className="nidhi-cert-meaning-card">
              <strong>{copy.certGuideElement1Title}</strong>
              <p>{copy.certGuideElement1Body}</p>
            </div>
            <div className="nidhi-cert-meaning-card">
              <strong>{copy.certGuideElement2Title}</strong>
              <p>{copy.certGuideElement2Body}</p>
            </div>
            <div className="nidhi-cert-meaning-card">
              <strong>{copy.certGuideElement3Title}</strong>
              <p>{copy.certGuideElement3Body}</p>
            </div>
            <div className="nidhi-cert-meaning-card">
              <strong>{copy.certGuideElement4Title}</strong>
              <p>{copy.certGuideElement4Body}</p>
            </div>
          </div>
          <MetricStrip items={metrics} ariaLabel={copy.certGuideIntroTitle} variant="wave-compact" size="sm" />
        </div>
      </PanelCard>

      <PanelCard
        title={copy.certGuideRoadmapTitle}
        subtitle={copy.certGuideRoadmapSubtitle}
        icon="route"
        variant="elevated"
      >
        <ChecklistTimeline
          steps={timelineSteps}
          ariaLabel={copy.certGuideRoadmapTitle}
          variant="lifecycle-track"
          size="sm"
        />
      </PanelCard>

      <section className="nidhi-cert-steps-grid" aria-label={copy.certGuideStepsSectionTitle}>
        {detailedSteps.map((step) => (
          <article key={step.num} className="nidhi-cert-step-card">
            <div className="nidhi-cert-step-card__head">
              <div className="nidhi-cert-step-card__title-wrap">
                <span className="nidhi-cert-step-card__num" aria-hidden="true">{step.num}</span>
                <h3>{step.title}</h3>
              </div>
              <div className="nidhi-cert-step-card__badges">
                <StatusBadge
                  status={step.capabilityStatus === 'READY' ? 'APPROVED' : 'PENDING'}
                  label={step.capabilityLabel}
                  size="sm"
                />
              </div>
            </div>

            <dl className="nidhi-cert-step-card__meta">
              <div>
                <dt>{copy.certGuideRoleLabel}</dt>
                <dd>{step.role}</dd>
              </div>
              <div>
                <dt>{copy.certGuideWhereLabel}</dt>
                <dd>{step.where}</dd>
              </div>
            </dl>

            <p className="nidhi-cert-step-card__summary">{step.summary}</p>

            <ul className="nidhi-cert-bullets">
              {step.bullets.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>

            {step.gapNote && <InlineNotice tone="warning" message={step.gapNote} />}

            <div className="nidhi-cert-step-card__actions">
              {step.actions.map((act) =>
                act.kind === 'tab' ? (
                  <ActionButton
                    key={act.label}
                    variant="secondary"
                    size="sm"
                    icon={act.icon}
                    onClick={() => onSwitchTab(act.tab)}
                  >
                    {act.label}
                  </ActionButton>
                ) : (
                  <ActionLink
                    key={act.label}
                    variant="outline-pill"
                    size="sm"
                    icon={act.icon}
                    href={act.href}
                  >
                    {act.label}
                  </ActionLink>
                ),
              )}
            </div>
          </article>
        ))}
      </section>

      <PanelCard
        title={copy.certGuideExampleTitle}
        subtitle={copy.certGuideExampleSubtitle}
        icon="description"
        variant="outlined"
      >
        <div className="workspace-stack">
          <dl className="nidhi-kv-grid">
            <div className="nidhi-kv-item">
              <dt>{copy.certGuideExFieldRule}</dt>
              <dd>{copy.certGuideExFieldRuleVal}</dd>
            </div>
            <div className="nidhi-kv-item">
              <dt>{copy.certGuideExFieldCitation}</dt>
              <dd>{copy.certGuideExFieldCitationVal}</dd>
            </div>
            <div className="nidhi-kv-item">
              <dt>{copy.certGuideExFieldSigner}</dt>
              <dd>{copy.certGuideExFieldSignerVal}</dd>
            </div>
            <div className="nidhi-kv-item">
              <dt>{copy.certGuideExFieldEvidence}</dt>
              <dd>{copy.certGuideExFieldEvidenceVal}</dd>
            </div>
          </dl>

          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>{copy.certGuideExColCondition}</th>
                  <th>{copy.certGuideExColRule}</th>
                  <th>{copy.certGuideExColOracle}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{copy.certGuideExRow1Cond}</td>
                  <td>{copy.certGuideExRow1Rule}</td>
                  <td>{copy.certGuideExRow1Oracle}</td>
                </tr>
                <tr>
                  <td>{copy.certGuideExRow2Cond}</td>
                  <td>{copy.certGuideExRow2Rule}</td>
                  <td>{copy.certGuideExRow2Oracle}</td>
                </tr>
                <tr>
                  <td>{copy.certGuideExRow3Cond}</td>
                  <td>{copy.certGuideExRow3Rule}</td>
                  <td>{copy.certGuideExRow3Oracle}</td>
                </tr>
                <tr>
                  <td>{copy.certGuideExRow4Cond}</td>
                  <td>{copy.certGuideExRow4Rule}</td>
                  <td>{copy.certGuideExRow4Oracle}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </PanelCard>

      <PanelCard
        title={copy.certGuideMatrixTitle}
        subtitle={copy.certGuideMatrixSubtitle}
        icon="fact_check"
        variant="outlined"
      >
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>{copy.certGuideMatrixColProcedure}</th>
                <th>{copy.certGuideMatrixColBackend}</th>
                <th>{copy.certGuideMatrixColUi}</th>
                <th>{copy.certGuideMatrixColNotes}</th>
              </tr>
            </thead>
            <tbody>
              {matrixRows.map((row) => (
                <tr key={row.id}>
                  <td>{row.step}</td>
                  <td><StatusBadge status="APPROVED" label={row.backend} size="sm" /></td>
                  <td><StatusBadge status={row.uiTone} label={row.ui} size="sm" /></td>
                  <td>{row.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </PanelCard>
    </div>
  );
}
