'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  ActionButton,
  DataTable,
  ModalDialog,
  PanelCard,
  StatusBadge,
  type DataColumn,
} from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_LENDING_PATH } from '@/lib/nidhi/edition';
import DepositPolicyRevisionModal from './DepositPolicyRevisionModal';
import DepositSchemeEditorModal, { formatDepositCalcMethod, formatDepositPayoutFreq } from './DepositSchemeEditorModal';
import {
  canEditDepositSchemeDraft,
  type DepositCommandRunner,
  type DepositCopy,
  type DepositsWorkspaceData,
  type SetupSubTabId,
} from './depositTypes';

type ReviewItem =
  | { kind: 'policy'; id: string; title: string; subtitle: string; status: string; effective: string; rateSummary: string; capOrCalc: string }
  | { kind: 'scheme'; id: string; title: string; subtitle: string; status: string; effective: string; rateSummary: string; capOrCalc: string };

function humanizeReasonCode(copy: DepositCopy, raw: string): string {
  switch (raw) {
    case 'PRODUCTION_FINANCIAL_EXECUTION_DISABLED':
      return copy.uiReasonProdDisabled;
    case 'SYNTHETIC_TRAINING_FIXTURE_PRESENT':
      return copy.uiReasonSyntheticFixture;
    case 'NONE':
      return copy.uiNoActionNeeded;
    default:
      return raw.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
  }
}

function humanizeRole(copy: DepositCopy, role: string | null | undefined): string {
  const val = (role ?? '').trim().toUpperCase();
  if (!val || val === 'NONE') return '—';
  if (val === 'MAKER') return copy.memberOnboarding.roleMaker;
  if (val === 'CHECKER') return copy.memberOnboarding.roleChecker;
  return val.replace(/_/g, ' ');
}

export default function DepositSetupWorkspace({
  copy,
  language,
  activeBranchId,
  businessDate,
  reviewerRole,
  data,
  subTab,
  initialKind,
  initialVersionId,
  initialRevisionId,
  busy,
  runCommand,
  onChangeSubTab,
}: {
  copy: DepositCopy;
  language: string;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: DepositsWorkspaceData;
  subTab: SetupSubTabId;
  initialKind?: 'FD' | 'RD' | 'SAVINGS';
  initialVersionId?: string;
  initialRevisionId?: string;
  busy: boolean;
  runCommand: DepositCommandRunner;
  onChangeSubTab: (next: SetupSubTabId) => void;
}) {
  const displayFormat = useWorkspaceFormats();
  const { amount: formatDepositInr } = useWorkspaceFormats();
  const d = copy.dep;

  const activeRevision = useMemo(
    () =>
      data.policyRevisions.find((r) => r.id === initialRevisionId) ??
      data.policyRevisions.find((r) => r.status === 'ACTIVE') ??
      data.policyRevisions[0] ??
      null,
    [data.policyRevisions, initialRevisionId],
  );

  const initialVersion = useMemo(
    () => (initialVersionId ? data.productVersions.find((v) => v.id === initialVersionId) ?? null : null),
    [data.productVersions, initialVersionId],
  );

  const policyCeilingPct = Number(
    data.policyRevisions.find((r) => r.status === 'ACTIVE')?.maximumRate ??
    data.limits.find((l) => l.approved)?.maximumRate ??
    '100',
  );

  // Modal states
  const [policyModalOpen, setPolicyModalOpen] = useState(Boolean(initialRevisionId));
  const [policySeed, setPolicySeed] = useState<DepositsWorkspaceData['policyRevisions'][number] | null>(
    initialRevisionId ? activeRevision : null,
  );
  const [schemeModalOpen, setSchemeModalOpen] = useState(Boolean(initialVersionId) || subTab === 'builder');
  const [schemeSeed, setSchemeSeed] = useState<DepositsWorkspaceData['productVersions'][number] | null>(initialVersion);
  const [schemeSeedKind, setSchemeSeedKind] = useState<'FD' | 'RD'>(initialKind === 'RD' ? 'RD' : 'FD');
  const [chartModalOpen, setChartModalOpen] = useState(false);
  const [chartOpenedOn, setChartOpenedOn] = useState(businessDate);
  const [chartCsvText, setChartCsvText] = useState('');
  const [chartReviewNotes, setChartReviewNotes] = useState('');
  const [selectedImportId, setSelectedImportId] = useState(data.chartImports[0]?.id ?? '');
  const [reviewItem, setReviewItem] = useState<ReviewItem | null>(null);
  const [reviewReason, setReviewReason] = useState('');

  const openPolicyModal = (rev: DepositsWorkspaceData['policyRevisions'][number] | null) => {
    setPolicySeed(rev);
    setPolicyModalOpen(true);
  };

  const openSchemeModal = (ver: DepositsWorkspaceData['productVersions'][number] | null, kind: 'FD' | 'RD' = 'FD') => {
    setSchemeSeed(ver);
    setSchemeSeedKind(ver ? (ver.kind === 'RD' ? 'RD' : 'FD') : kind);
    setSchemeModalOpen(true);
  };

  const pendingRevisions = data.policyRevisions.filter((r) => ['SUBMITTED', 'PENDING_REVIEW'].includes(r.status));
  const pendingSchemes = data.productVersions.filter((v) => ['SUBMITTED', 'PENDING_REVIEW'].includes(v.status));
  const selectedImport = data.chartImports.find((c) => c.id === selectedImportId) ?? data.chartImports[0] ?? null;

  const reviewItems: ReviewItem[] = [
    ...pendingRevisions.map((rev): ReviewItem => ({
      kind: 'policy',
      id: rev.id,
      title: `${d.subPolicy} · v${rev.revisionNumber}`,
      subtitle: d.policyEditorTitle,
      status: rev.status,
      effective: `${rev.effectiveFrom} – ${rev.effectiveTo}`,
      rateSummary: `${Number(rev.maximumRate).toFixed(2)}%`,
      capOrCalc: formatDepositInr(rev.maximumDepositLiability),
    })),
    ...pendingSchemes.map((sch): ReviewItem => ({
      kind: 'scheme',
      id: sch.id,
      title: `${sch.name} (${sch.code}:${sch.versionCode})`,
      subtitle: sch.kind,
      status: sch.status,
      effective: `${sch.effectiveFrom} – ${sch.effectiveTo}`,
      rateSummary: sch.rateBands.map((b) => `${Number(b.annualRate).toFixed(2)}%`).join(' / '),
      capOrCalc: `${formatDepositCalcMethod(copy, sch.terms.calculation)} · ${formatDepositPayoutFreq(copy, sch.terms.payoutFrequency)}`,
    })),
  ];

  const contextualHref = (route: string) => {
    const [base, existingQuery] = route.split('?');
    const params = new URLSearchParams(existingQuery ?? '');
    if (!params.has('branch')) params.set('branch', activeBranchId);
    if (!params.has('lang')) params.set('lang', language);
    if (!params.has('returnTo')) {
      params.set('returnTo', `/nidhi/app/deposits?tab=schemes&sub=readiness&branch=${encodeURIComponent(activeBranchId)}&lang=${encodeURIComponent(language)}`);
    }
    return `${base}?${params.toString()}`;
  };

  const renderReadinessAction = (chk: DepositsWorkspaceData['readiness']['rows'][number]) => {
    const label = d[chk.actionLabelKey as keyof typeof d] ?? d.openActionLabel;
    if (chk.actionRoute.startsWith('/nidhi/app/deposits?tab=schemes&sub=')) {
      const qs = new URLSearchParams(chk.actionRoute.split('?')[1] ?? '');
      const targetSub = (qs.get('sub') ?? 'readiness') as SetupSubTabId;
      const targetKind = qs.get('kind');
      return (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            if (targetSub === 'builder') {
              openSchemeModal(null, targetKind === 'RD' ? 'RD' : 'FD');
              return;
            }
            onChangeSubTab(targetSub);
          }}
        >
          {label}
        </button>
      );
    }
    return (
      <Link className="btn btn-secondary btn-sm" href={contextualHref(chk.actionRoute)}>
        {label}
      </Link>
    );
  };

  const rule14Row = data.readiness.rows.find((r) => r.code === 'RULE_14_RESERVE');

  const policyColumns: DataColumn<DepositsWorkspaceData['policyRevisions'][number]>[] = [
    { key: 'ver', label: copy.versionLabel, sortValue: (r) => r.revisionNumber, render: (r) => <strong>v{r.revisionNumber}</strong> },
    { key: 'effective', label: d.effectiveFromLabel, render: (r) => `${r.effectiveFrom} – ${r.effectiveTo}` },
    { key: 'tenure', label: d.maxMonthsLabel, render: (r) => `FD ${r.minimumFdMonths}M / RD ${r.minimumRdMonths}M – ${r.maximumMonths}M` },
    { key: 'rate', label: d.maxRatePctLabel, align: 'right', render: (r) => `${Number(r.maximumRate).toFixed(2)}%` },
    { key: 'cap', label: d.maxLiabilityCapLabel, align: 'right', render: (r) => formatDepositInr(r.maximumDepositLiability) },
    { key: 'status', label: copy.statusLabel, render: (r) => <StatusBadge status={r.status === 'ACTIVE' ? 'APPROVED' : r.status} label={r.status} /> },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (r) => (
        <div className="workspace-row-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openPolicyModal(r)}>
            {r.status === 'DRAFT' || r.status === 'RETURNED' ? copy.uiEdit : copy.uiRevise}
          </button>
        </div>
      ),
    },
  ];

  const schemeColumns: DataColumn<DepositsWorkspaceData['productVersions'][number]>[] = [
    {
      key: 'name',
      label: d.schemeNameLabel,
      sortValue: (v) => v.name,
      render: (v) => (
        <div>
          <div className="workspace-cell-primary">{v.name}</div>
          <div className="workspace-cell-secondary">{v.code} · {v.versionCode}</div>
        </div>
      ),
    },
    { key: 'kind', label: copy.customerTraceKindLabel, sortValue: (v) => v.kind, render: (v) => <StatusBadge status="INFO" tone={v.kind === 'FD' ? 'primary' : 'info'} label={v.kind} /> },
    { key: 'tenure', label: d.tenureLabel, render: (v) => v.terms.allowedTenures?.join(', ') || `${v.terms.minimumMonths}–${v.terms.maximumMonths}M` },
    { key: 'rates', label: d.rateBandsHeading, render: (v) => v.rateBands.map((b) => `${Number(b.annualRate).toFixed(2)}%`).join(' / ') },
    { key: 'freq', label: d.payoutFrequencyLabel, render: (v) => formatDepositPayoutFreq(copy, v.terms.payoutFrequency) },
    { key: 'status', label: copy.statusLabel, render: (v) => <StatusBadge status={v.approved ? 'APPROVED' : v.status} label={v.status} /> },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (v) => (
        <div className="workspace-row-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openSchemeModal(v, v.kind === 'RD' ? 'RD' : 'FD')}>
            {canEditDepositSchemeDraft(v) ? copy.uiEdit : d.cloneAsNewVersionBtn}
          </button>
        </div>
      ),
    },
  ];

  const reviewColumns: DataColumn<ReviewItem>[] = [
    {
      key: 'title',
      label: d.requirementCol,
      render: (item) => (
        <div>
          <div className="workspace-cell-primary">{item.title}</div>
          <div className="workspace-cell-secondary">{item.subtitle}</div>
        </div>
      ),
    },
    { key: 'effective', label: d.effectiveFromLabel, render: (item) => item.effective },
    { key: 'rate', label: d.maxRatePctLabel, render: (item) => item.rateSummary },
    { key: 'detail', label: copy.uiDetails, render: (item) => item.capOrCalc },
    { key: 'status', label: copy.statusLabel, render: (item) => <StatusBadge status="PENDING" label={item.status} /> },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (item) => (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            setReviewReason('');
            setReviewItem(item);
          }}
        >
          {d.subReview}
        </button>
      ),
    },
  ];

  const blockingReasons = data.readiness.assessments.productionRelease.blockingReasons
    .slice(0, 3)
    .map((code) => humanizeReasonCode(copy, code));

  const statutoryBlockingReasons = data.readiness.assessments.statutoryCompliance.blockingReasons
    .map((code) => humanizeReasonCode(copy, code));

  return (
    <div className="workspace-stack">
      <div className="dep-subnav" role="tablist" aria-label={d.tabSchemesSettings}>
        {([
          ['readiness', d.subReadiness],
          ['policy', d.subPolicy],
          ['catalogue', d.subCatalogue],
          ['charts', d.subCharts],
          ['review', `${d.subReview} (${reviewItems.length})`],
        ] as [SetupSubTabId, string][]).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={subTab === id}
            className={`btn btn-sm ${subTab === id ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => onChangeSubTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Operational Readiness */}
      {subTab === 'readiness' && (
        <div className="workspace-stack">
          <div className="nidhi-readiness-grid">
            <div className="nidhi-readiness-card">
              <span className="dep-eyebrow">{d.assessSandboxLabel}</span>
              <strong>{d.assessSandboxTitle}</strong>
              <StatusBadge
                status={data.readiness.assessments.sandboxConfiguration.ready ? 'APPROVED' : 'PENDING'}
                label={data.readiness.assessments.sandboxConfiguration.ready ? d.readyBadge : d.actionNeededBadge}
              />
              <small className="workspace-cell-secondary">
                {data.readiness.assessments.sandboxConfiguration.isSyntheticData ? d.syntheticFixtureActiveNote : d.productionCandidateNote}
              </small>
            </div>
            <div className="nidhi-readiness-card">
              <span className="dep-eyebrow">{d.assessStatutoryLabel}</span>
              <strong>{d.assessStatutoryTitle}</strong>
              <StatusBadge
                status={data.readiness.assessments.statutoryCompliance.ready ? 'APPROVED' : 'BLOCKED'}
                label={data.readiness.assessments.statutoryCompliance.ready ? d.readyBadge : d.actionNeededBadge}
              />
              <small className="workspace-cell-secondary">
                {statutoryBlockingReasons.join(' · ') || d.allChecksPassedNote}
              </small>
            </div>
            <div className="nidhi-readiness-card">
              <span className="dep-eyebrow">{d.assessProductLabel}</span>
              <strong>{copy.uiFdAndRdProducts}</strong>
              <StatusBadge
                status={data.readiness.fdReady && data.readiness.rdReady ? 'APPROVED' : 'PENDING'}
                label={data.readiness.fdReady && data.readiness.rdReady ? d.readyBadge : d.actionNeededBadge}
              />
              <small className="workspace-cell-secondary">
                FD: {data.readiness.fdConfigReady ? d.readyBadge : d.actionNeededBadge} · RD: {data.readiness.rdConfigReady ? d.readyBadge : d.actionNeededBadge}
              </small>
            </div>
            <div className="nidhi-readiness-card">
              <span className="dep-eyebrow">{d.assessExecutionLabel}</span>
              <strong>{d.assessExecutionTitle}</strong>
              <StatusBadge
                status={data.readiness.assessments.financialExecutionAuthorization.sandboxAuthorized ? 'APPROVED' : 'PENDING'}
                label={d.sandboxOnlyLabel}
              />
              <small className="workspace-cell-secondary">
                {humanizeReasonCode(copy, data.readiness.assessments.financialExecutionAuthorization.reason)}
              </small>
            </div>
            <div className="nidhi-readiness-card">
              <span className="dep-eyebrow">{d.assessProductionLabel}</span>
              <strong>{d.assessProductionTitle}</strong>
              <StatusBadge status="SANDBOX" label={d.sandboxOnlyLabel} tone="info" />
              <small className="workspace-cell-secondary">
                {blockingReasons.join(' · ') || d.allChecksPassedNote}
              </small>
            </div>
          </div>

          {rule14Row?.rule14Details && (
            <PanelCard
              variant="elevated"
              size="md"
              icon="shield"
              iconTone={rule14Row.rule14Details.complianceResult === 'COMPLIANT' ? 'success' : 'danger'}
              title={d.depReadyRule14Reserve}
              headerAction={(
                <StatusBadge
                  status={rule14Row.rule14Details.complianceResult === 'COMPLIANT' ? 'APPROVED' : 'BLOCKED'}
                  label={rule14Row.rule14Details.complianceResult === 'COMPLIANT' ? d.readyBadge : d.actionNeededBadge}
                />
              )}
            >
              <dl className="nidhi-kpi-grid-4">
                <div className="nidhi-kpi-tile"><dt>{d.rule14RefDateLabel}</dt><dd>{rule14Row.rule14Details.expectedRule14RefDate}</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.rule14CalendarLabel}</dt><dd>{rule14Row.rule14Details.approvedWorkingDaysCalendar ? `${d.verifiedLabel} (${rule14Row.rule14Details.workingDaysCountInMonth})` : d.missingLabel}</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.rule14RefDepositsLabel}</dt><dd>{formatDepositInr(rule14Row.rule14Details.referenceDepositsOutstanding)}</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.rule14RequiredReserveLabel}</dt><dd>{formatDepositInr(rule14Row.rule14Details.requiredReserve)}</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.rule14ActualReserveLabel}</dt><dd>{formatDepositInr(rule14Row.rule14Details.actualEligibleReserve)}</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.rule14ShortfallExcessLabel}</dt><dd>{Number(rule14Row.rule14Details.reserveShortfall) > 0 ? `-${formatDepositInr(rule14Row.rule14Details.reserveShortfall)}` : `+${formatDepositInr(rule14Row.rule14Details.reserveExcess)}`}</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.rule14EvidenceLabel}</dt><dd>{rule14Row.rule14Details.evidenceValid ? d.verifiedLabel : d.missingOrExpiredLabel}</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.rule14LedgerReconciledLabel}</dt><dd>{rule14Row.rule14Details.ledgerReconciled ? d.reconciledLabel : d.mismatchLabel}</dd></div>
              </dl>
            </PanelCard>
          )}

          <PanelCard
            variant="elevated"
            size="md"
            icon="checklist"
            iconTone="primary"
            title={d.setupChecklistTitle}
            headerAction={(
              <StatusBadge
                status={data.readiness.fdReady && data.readiness.rdReady ? 'APPROVED' : 'PENDING'}
                label={data.readiness.fdReady && data.readiness.rdReady ? d.readyBadge : d.actionNeededBadge}
              />
            )}
          >
            <div className="nidhi-table-scroll">
              <table className="nidhi-table">
                <thead>
                  <tr>
                    <th>{d.requirementCol}</th>
                    <th>{copy.statusLabel}</th>
                    <th>{d.responsibleCol}</th>
                    <th>{d.nextActionCol}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.readiness.rows.map((chk) => {
                    const titleText = (d as Record<string, string>)[chk.titleKey] ?? chk.code;
                    return (
                      <tr key={chk.code}>
                        <td>
                          <div className="workspace-cell-primary">{titleText}</div>
                          {chk.explanation && <div className="workspace-cell-secondary">{chk.explanation}</div>}
                          <div className="workspace-cell-secondary"><strong>{d.observedLabel}:</strong> {chk.observedValue} · <strong>{d.requiredLabel}:</strong> {chk.requiredValue}</div>
                          {chk.missingInfo && chk.missingInfo.length > 0 && (
                            <div className="workspace-cell-secondary nidhi-text-danger">
                              <strong>{d.missingInfoLabel}:</strong> {chk.missingInfo.join(' · ')}
                            </div>
                          )}
                        </td>
                        <td>
                          <StatusBadge
                            status={chk.status === 'ACTIVE' ? 'APPROVED' : chk.status === 'PENDING_REVIEW' ? 'PENDING' : 'BLOCKED'}
                            label={chk.status === 'ACTIVE' ? d.readyBadge : chk.status === 'PENDING_REVIEW' ? copy.policyPending : d.actionNeededBadge}
                          />
                        </td>
                        <td>{humanizeRole(copy, chk.responsibleRole)}</td>
                        <td>{renderReadinessAction(chk)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </PanelCard>
        </div>
      )}

      {/* Company Deposit Policy & Limits */}
      {subTab === 'policy' && (
        <div className="workspace-stack">
          <PanelCard
            variant="elevated"
            size="lg"
            icon="policy"
            iconTone="primary"
            title={d.policyEditorTitle}
            subtitle={d.policyCapCeilingInfo}
            headerAction={(
              <div className="workspace-row-actions">
                {activeRevision && (
                  <StatusBadge
                    status={activeRevision.status === 'ACTIVE' ? 'APPROVED' : 'PENDING'}
                    label={`v${activeRevision.revisionNumber} · ${activeRevision.status}`}
                  />
                )}
                {reviewerRole === 'maker' && (
                  <ActionButton
                    type="button"
                    variant="primary-pill"
                    size="sm"
                    icon="edit"
                    onClick={() => openPolicyModal(null)}
                  >
                    {copy.uiNewPolicyRevision}
                  </ActionButton>
                )}
              </div>
            )}
          >
            {activeRevision && (
              <dl className="nidhi-kpi-grid-4">
                <div className="nidhi-kpi-tile"><dt>{d.minFdMonthsLabel}</dt><dd>{activeRevision.minimumFdMonths}–{activeRevision.maximumMonths}M</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.minRdMonthsLabel}</dt><dd>{activeRevision.minimumRdMonths}–{activeRevision.maximumMonths}M</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.maxRatePctLabel}</dt><dd>{Number(activeRevision.maximumRate).toFixed(2)}%</dd></div>
                <div className="nidhi-kpi-tile"><dt>{d.maxLiabilityCapLabel}</dt><dd>{formatDepositInr(activeRevision.maximumDepositLiability)}</dd></div>
              </dl>
            )}
          </PanelCard>

          <DataTable
            copy={copy}
            rows={data.policyRevisions}
            columns={policyColumns}
            rowKey={(r) => r.id}
            caption={copy.uiRevisionHistoryTitle}
            emptyTitle={copy.uiNoRecordsFound}
          />
        </div>
      )}

      {/* Scheme Catalogue */}
      {(subTab === 'catalogue' || subTab === 'builder') && (
        <PanelCard
          variant="elevated"
          size="lg"
          icon="layers"
          iconTone="primary"
          title={`${d.subCatalogue} (${data.productVersions.length})`}
          subtitle={d.schemeBuilderSub}
          headerAction={(
            <div className="workspace-row-actions">
              {reviewerRole === 'maker' && (
                <>
                  <ActionButton
                    type="button"
                    variant="outline-pill"
                    size="sm"
                    icon="add"
                    onClick={() => openSchemeModal(null, 'RD')}
                  >
                    {copy.uiNewRdScheme}
                  </ActionButton>
                  <ActionButton
                    type="button"
                    variant="primary-pill"
                    size="sm"
                    icon="add"
                    onClick={() => openSchemeModal(null, 'FD')}
                  >
                    {copy.uiNewFdScheme}
                  </ActionButton>
                </>
              )}
              <Link className="btn btn-secondary btn-sm" href={`${NIDHI_CUSTOMER_LENDING_PATH}?branch=${encodeURIComponent(activeBranchId)}`}>
                {d.goToLendingBtn}
              </Link>
            </div>
          )}
        >
          <DataTable
            copy={copy}
            rows={data.productVersions}
            columns={schemeColumns}
            rowKey={(v) => v.id}
            caption={d.subCatalogue}
            emptyTitle={copy.uiNoRecordsFound}
          />
        </PanelCard>
      )}

      {/* Maturity Chart Import & Reconciliation */}
      {subTab === 'charts' && (
        <div className="workspace-stack">
          <PanelCard
            variant="elevated"
            size="lg"
            icon="table_chart"
            iconTone="info"
            title={d.chartImportTitle}
            subtitle={d.chartImportSub}
            headerAction={reviewerRole === 'maker' ? (
              <ActionButton
                type="button"
                variant="primary-pill"
                size="sm"
                icon="upload"
                onClick={() => setChartModalOpen(true)}
              >
                {d.stageChartBtn}
              </ActionButton>
            ) : undefined}
          >
            {selectedImport ? (
              <div className="workspace-stack">
                <div className="workspace-row-actions nidhi-modal-split-actions">
                  <div>
                    <strong>{selectedImport.fileName}</strong>
                    <span className="workspace-cell-secondary"> ({selectedImport.totalRows})</span>
                  </div>
                  <StatusBadge
                    status={selectedImport.status === 'RECONCILED' || selectedImport.status === 'VERIFIED' ? 'APPROVED' : 'PENDING'}
                    label={selectedImport.status}
                  />
                </div>
                <dl className="nidhi-kpi-grid-4">
                  <div className="nidhi-kpi-tile"><dt>{copy.uiTotalRowsLabel}</dt><dd>{selectedImport.totalRows}</dd></div>
                  <div className="nidhi-kpi-tile"><dt>{copy.uiMatchedRowsLabel}</dt><dd>{selectedImport.matchedRows}</dd></div>
                  <div className="nidhi-kpi-tile"><dt>{d.varianceRowsLabel}</dt><dd>{selectedImport.varianceRows}</dd></div>
                  <div className="nidhi-kpi-tile"><dt>{copy.statusLabel}</dt><dd>{selectedImport.status}</dd></div>
                </dl>
                {reviewerRole === 'checker' && (
                  <div className="workspace-form-grid">
                    <label className="workspace-field workspace-field--full">
                      <span>{d.reviewNotesLabel}</span>
                      <input className="form-control" value={chartReviewNotes} onChange={(e) => setChartReviewNotes(e.target.value)} />
                    </label>
                    <div className="workspace-form-actions">
                      <button type="button" className="btn btn-primary btn-sm" disabled={busy || chartReviewNotes.trim().length < 3} onClick={() => void runCommand({ command: 'reviewChartImport', importId: selectedImport.id, decision: 'ACKNOWLEDGE_VARIANCES', notes: chartReviewNotes.trim() }, { successMessage: d.approvalRecordedBadge })}>
                        {d.verifyChartBtn}
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy || chartReviewNotes.trim().length < 3} onClick={() => void runCommand({ command: 'reviewChartImport', importId: selectedImport.id, decision: 'DISCARD', notes: chartReviewNotes.trim() }, { successMessage: d.approvalRecordedBadge })}>
                        {d.rejectChartBtn}
                      </button>
                    </div>
                  </div>
                )}
                <div className="nidhi-table-scroll">
                  <table className="nidhi-table">
                    <thead>
                      <tr>
                        <th>{copy.uiChartCellCol}</th>
                        <th className="nidhi-num">{d.amountLabel}</th>
                        <th>{d.tenureLabel}</th>
                        <th className="nidhi-num">{d.annualRateShort}</th>
                        <th className="nidhi-num">{copy.uiChartAmountCol}</th>
                        <th className="nidhi-num">{copy.uiEngineAmountCol}</th>
                        <th className="nidhi-num">{copy.uiVarianceCol}</th>
                        <th>{copy.statusLabel}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedImport.rows.slice(0, 40).map((r) => (
                        <tr key={r.id}>
                          <td><code>{r.sourceCell}</code></td>
                          <td className="nidhi-num">{formatDepositInr(r.monthlyAmount)}</td>
                          <td>{r.tenureMonths}M</td>
                          <td className="nidhi-num">{r.annualRate}%</td>
                          <td className="nidhi-num">{formatDepositInr(r.chartMaturityAmount)}</td>
                          <td className="nidhi-num">{formatDepositInr(r.engineMaturityAmount)}</td>
                          <td className="nidhi-num">{displayFormat.value(r.varianceAmount)}</td>
                          <td><StatusBadge status={r.status === 'MATCHED' ? 'APPROVED' : 'PENDING'} label={r.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <p className="workspace-muted">{copy.uiNoRecordsFound}</p>
            )}
          </PanelCard>
        </div>
      )}

      {/* Independent Checker Review */}
      {subTab === 'review' && (
        <DataTable
          copy={copy}
          rows={reviewItems}
          columns={reviewColumns}
          rowKey={(item) => `${item.kind}-${item.id}`}
          caption={d.subReview}
          emptyTitle={copy.uiNoPendingReviews}
        />
      )}

      {policyModalOpen && (
        <DepositPolicyRevisionModal
          key={policySeed?.id ?? 'new-policy'}
          open={policyModalOpen}
          onClose={() => setPolicyModalOpen(false)}
          copy={copy}
          businessDate={businessDate}
          reviewerRole={reviewerRole}
          activePolicyVersionId={data.activePolicyVersionId}
          seedRevision={policySeed}
          busy={busy}
          runCommand={runCommand}
        />
      )}

      {schemeModalOpen && (
        <DepositSchemeEditorModal
          key={`${schemeSeed?.id ?? 'new'}-${schemeSeedKind}`}
          open={schemeModalOpen}
          onClose={() => setSchemeModalOpen(false)}
          copy={copy}
          businessDate={businessDate}
          reviewerRole={reviewerRole}
          policyCeilingPct={policyCeilingPct}
          seedVersion={schemeSeed}
          seedKind={schemeSeedKind}
          approvedClosurePolicies={data.approvedClosurePolicies}
          busy={busy}
          runCommand={runCommand}
        />
      )}

      <ModalDialog
        open={chartModalOpen}
        onClose={() => setChartModalOpen(false)}
        title={d.chartImportTitle}
        subtitle={d.chartImportSub}
        icon="upload_file"
        size="md"
        closeLabel={copy.uiClose}
      >
        <div className="workspace-stack">
          <label className="workspace-field">
            <span>{d.openingDateLabel}</span>
            <input type="date" className="form-control" value={chartOpenedOn} onChange={(e) => setChartOpenedOn(e.target.value)} />
          </label>
          <label className="workspace-field">
            <span>{copy.uiPasteCsvLabel}</span>
            <textarea className="form-control" rows={4} value={chartCsvText} onChange={(e) => setChartCsvText(e.target.value)} placeholder="amount,tenure,rate,maturity" />
          </label>
          <div className="workspace-row-actions nidhi-modal-split-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setChartModalOpen(false)}>{copy.uiCancel}</button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                const res = await runCommand({
                  command: 'stageChartImport',
                  input: {
                    kind: 'RD',
                    fileName: chartCsvText.trim() ? 'custom-chart.csv' : 'TRIAL_SHEET_RECURRING.xlsx',
                    sheetName: chartCsvText.trim() ? 'CSV' : 'RECURRING',
                    openedOn: chartOpenedOn,
                    sourceMode: chartCsvText.trim() ? 'CSV' : 'WORKBOOK_CANDIDATE',
                    ...(chartCsvText.trim() ? { csvText: chartCsvText.trim() } : {}),
                  },
                }, { successMessage: copy.dividendSaved });
                if (res && typeof res.id === 'string') {
                  setSelectedImportId(res.id);
                  setChartCsvText('');
                  setChartModalOpen(false);
                }
              }}
            >
              {chartCsvText.trim() ? d.stageChartBtn : d.loadWorkbookChartBtn}
            </button>
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        open={Boolean(reviewItem)}
        onClose={() => setReviewItem(null)}
        title={reviewItem?.title ?? d.subReview}
        subtitle={reviewItem?.subtitle}
        icon="fact_check"
        size="md"
        closeLabel={copy.uiClose}
      >
        {reviewItem && (
          <div className="workspace-stack">
            <dl className="nidhi-kpi-grid-2">
              <div className="nidhi-kpi-tile"><dt>{d.effectiveFromLabel}</dt><dd>{reviewItem.effective}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.maxRatePctLabel}</dt><dd>{reviewItem.rateSummary}</dd></div>
              <div className="nidhi-kpi-tile nidhi-span-all"><dt>{copy.uiDetails}</dt><dd>{reviewItem.capOrCalc}</dd></div>
            </dl>
            <label className="workspace-field">
              <span>{d.reviewNotesLabel}</span>
              <input className="form-control" value={reviewReason} onChange={(e) => setReviewReason(e.target.value)} />
            </label>
            {reviewerRole === 'checker' ? (
              <div className="workspace-row-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={async () => {
                    const res = reviewItem.kind === 'policy'
                      ? await runCommand({ command: 'reviewPolicyRevision', revisionId: reviewItem.id, action: 'APPROVE', businessDate, reason: reviewReason.trim() || undefined }, { successMessage: d.approvalRecordedBadge })
                      : await runCommand({ command: 'reviewSchemeVersion', versionId: reviewItem.id, action: 'APPROVE_AND_PUBLISH', businessDate, reason: reviewReason.trim() || undefined }, { successMessage: d.approvalRecordedBadge });
                    if (res) setReviewItem(null);
                  }}
                >
                  {d.approvePublishBtn}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy || reviewReason.trim().length < 2}
                  onClick={async () => {
                    const res = reviewItem.kind === 'policy'
                      ? await runCommand({ command: 'reviewPolicyRevision', revisionId: reviewItem.id, action: 'RETURN', businessDate, reason: reviewReason.trim() }, { successMessage: d.approvalRecordedBadge })
                      : await runCommand({ command: 'reviewSchemeVersion', versionId: reviewItem.id, action: 'RETURN', businessDate, reason: reviewReason.trim() }, { successMessage: d.approvalRecordedBadge });
                    if (res) setReviewItem(null);
                  }}
                >
                  {d.returnForCorrectionBtn}
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busy || reviewReason.trim().length < 2}
                  onClick={async () => {
                    const res = reviewItem.kind === 'policy'
                      ? await runCommand({ command: 'reviewPolicyRevision', revisionId: reviewItem.id, action: 'REJECT', businessDate, reason: reviewReason.trim() }, { successMessage: d.approvalRecordedBadge })
                      : await runCommand({ command: 'reviewSchemeVersion', versionId: reviewItem.id, action: 'REJECT', businessDate, reason: reviewReason.trim() }, { successMessage: d.approvalRecordedBadge });
                    if (res) setReviewItem(null);
                  }}
                >
                  {d.rejectRevisionBtn}
                </button>
              </div>
            ) : (
              <p className="workspace-muted">{d.approvalRequiredNote}</p>
            )}
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
