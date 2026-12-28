'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ActionButton,
  DataTable,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PanelCard,
  SectionTabs,
  StatusBadge,
  TimelineList,
  type DataColumn,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_REGULATORY_API_PATH } from '@/lib/nidhi/edition';
import {
  resolveSourceCategory,
  type OfficialRegulatorySourceSpec,
  type RegulatorySourceCategory,
} from '@/lib/nidhi/regulatorySourceCatalogue';
import ClausesAndBundlesPanel from './ClausesAndBundlesPanel';

export type RegulatorySourceArtifactItem = {
  id: string;
  sourceCode: string;
  revision: number;
  title: string;
  issuer: string;
  notificationNumber: string;
  language: string;
  sourceClass: string;
  sourceCategory?: RegulatorySourceCategory;
  notificationDate: string | null;
  publicationDate: string | null;
  commencementDate: string | null;
  originalUrl: string;
  finalUrl: string | null;
  httpStatus: number | null;
  retrievedAt: string | null;
  contentType: string | null;
  byteLength: number | null;
  checksumSha256: string | null;
  pageCount: number | null;
  verifiedPagesJson: unknown;
  verificationState: string;
  reviewState: string;
  reviewerRole: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
};

export type SourceCompletenessSummary = {
  asOf: string;
  totalCatalogued: number;
  archivedCount: number;
  simulationReviewedCount: number;
  professionallyReviewedCount: number;
  missingOrPendingCodes: string[];
};

type ViewerTabId =
  | 'overview'
  | 'document'
  | 'manage'
  | 'archived'
  | 'applicability'
  | 'review'
  | 'policies'
  | 'history'
  | 'audit';

type ActorPerms = {
  canView: boolean;
  canReportBrokenUrl: boolean;
  canProposeCorrection: boolean;
  canRetrieveAndArchive: boolean;
  canUploadDocument: boolean;
  canSubmitForReview: boolean;
  canApproveFinancialSources: boolean;
  canApproveLegalSources: boolean;
  canApproveStatutorySources?: boolean;
  canApproveLegalInterpretation?: boolean;
  canApproveDelegatedSources: boolean;
  canRecordSupportingReview: boolean;
  canOverrideProfessionalCertification: false;
  designations: string[];
  verifiedDesignations: string[];
};

type MaintenanceTicket = {
  id: string;
  sourceCode: string;
  kind: string;
  status: string;
  observedUrl: string | null;
  proposedUrl: string | null;
  reason: string;
  createdAt: string;
};

type UrlValidation = {
  checkedUrl: string;
  finalUrl: string | null;
  httpStatus: number | null;
  redirected: boolean;
  contentType: string | null;
  tlsError: string | null;
  defectCode: string | null;
  reachable: boolean;
  checkedAt: string;
};

type LinkedPolicyBucket = {
  groups: Array<{ ruleId: string; title: string; statuteRef: string }>;
  clauses: Array<{ id: string; clauseCode: string; title: string; citation: string; reviewStatus: string }>;
  policies: Array<{ id: string; versionCode: string; legalRegime: string; reassessmentRequired: boolean }>;
};

type AuditEntry = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  userId: string;
  newValue: string | null;
  createdAt: string;
};

type SupportingReview = {
  id: string;
  entityType: string;
  entityId: string;
  reviewerName: string | null;
  designations: string[];
  notes: string;
  createdAt: string;
};

function formatShortStatusLabel(state: string): string {
  switch (state) {
    case 'PROFESSIONALLY_REVIEWED':
      return 'Certified';
    case 'SIMULATION_REVIEWED':
      return 'Simulated';
    case 'RETURNED_FOR_CORRECTION':
      return 'Returned';
    case 'REJECTED':
      return 'Rejected';
    case 'BROKEN_LINK':
      return 'Broken 404';
    case 'MISSING_EXACT_ARTIFACT':
      return 'Portal Only';
    case 'SECONDARY_ONLY':
      return 'Secondary';
    case 'ADVISORY_ONLY':
      return 'Advisory';
    case 'PENDING_PAGE_VERIFICATION':
      return 'Verify Pages';
    case 'PENDING_ARCHIVE':
    case 'PENDING_REVIEW':
    default:
      return 'Pending';
  }
}

function requiredReviewerRole(category: RegulatorySourceCategory): string {
  if (category === 'FINANCIAL') return 'CHARTERED_ACCOUNTANT';
  if (category === 'LEGAL') return 'COMPANY_SECRETARY';
  return 'DELEGATED_CHECKER';
}

export default function RegulatoryLibraryPanel({
  copy,
  activeBranchId,
  reviewerRole,
  completeness,
  inventory,
  artifacts,
  onMutated,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
  reviewerRole: 'maker' | 'checker' | null;
  completeness: SourceCompletenessSummary;
  inventory: readonly OfficialRegulatorySourceSpec[];
  artifacts: RegulatorySourceArtifactItem[];
  onMutated: () => void;
}) {
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [viewerTab, setViewerTab] = useState<ViewerTabId>('overview');
  const [filterText, setFilterText] = useState('');
  const [busy, setBusy] = useState(false);
  const [libraryNotice, setLibraryNotice] = useState<{ tone: 'success' | 'danger' | 'info' | 'warning'; message: string } | null>(null);
  const [modalNotice, setModalNotice] = useState<{ tone: 'success' | 'danger' | 'info' | 'warning'; message: string } | null>(null);

  const [allArtifacts, setAllArtifacts] = useState<RegulatorySourceArtifactItem[]>(artifacts);
  const [tickets, setTickets] = useState<MaintenanceTicket[]>([]);
  const [linkedMap, setLinkedMap] = useState<Record<string, LinkedPolicyBucket>>({});
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [supportingReviews, setSupportingReviews] = useState<SupportingReview[]>([]);
  const [perms, setPerms] = useState<ActorPerms>({
    canView: true,
    canReportBrokenUrl: true,
    canProposeCorrection: true,
    canRetrieveAndArchive: reviewerRole === 'maker',
    canUploadDocument: reviewerRole === 'maker',
    canSubmitForReview: reviewerRole === 'maker',
    canApproveFinancialSources: false,
    canApproveLegalSources: false,
    canApproveDelegatedSources: false,
    canRecordSupportingReview: false,
    canOverrideProfessionalCertification: false,
    designations: [],
    verifiedDesignations: [],
  });

  // Viewer form state
  const [urlCheckResult, setUrlCheckResult] = useState<UrlValidation | null>(null);
  const [proposedUrl, setProposedUrl] = useState('');
  const [reasonText, setReasonText] = useState('');
  const [reviewNotes, setReviewNotes] = useState('');
  const [supportingNotes, setSupportingNotes] = useState('');
  const [uploadBase64, setUploadBase64] = useState('');
  const [uploadUrl, setUploadUrl] = useState('');

  const loadGovernancePayload = useCallback(async () => {
    try {
      const res = await fetch(`${NIDHI_CUSTOMER_REGULATORY_API_PATH}?action=listSources`, {
        headers: { 'x-branch-id': activeBranchId },
      });
      if (!res.ok) return;
      const json = await res.json();
      const d = json?.data;
      if (!d) return;
      if (Array.isArray(d.artifacts)) setAllArtifacts(d.artifacts);
      if (Array.isArray(d.tickets)) setTickets(d.tickets);
      if (d.linkedPoliciesBySource) setLinkedMap(d.linkedPoliciesBySource);
      if (Array.isArray(d.auditLogs)) setAuditLogs(d.auditLogs);
      if (Array.isArray(d.supportingReviews)) setSupportingReviews(d.supportingReviews);
      if (d.actorAuthority) setPerms(d.actorAuthority);
    } catch {
      // Keep SSR props on transient network error
    }
  }, [activeBranchId]);

  useEffect(() => {
    let cancelled = false;
    fetch(`${NIDHI_CUSTOMER_REGULATORY_API_PATH}?action=listSources`, {
      headers: { 'x-branch-id': activeBranchId },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled) return;
        const d = json?.data;
        if (!d) return;
        if (Array.isArray(d.artifacts)) setAllArtifacts(d.artifacts);
        if (Array.isArray(d.tickets)) setTickets(d.tickets);
        if (d.linkedPoliciesBySource) setLinkedMap(d.linkedPoliciesBySource);
        if (Array.isArray(d.auditLogs)) setAuditLogs(d.auditLogs);
        if (Array.isArray(d.supportingReviews)) setSupportingReviews(d.supportingReviews);
        if (d.actorAuthority) setPerms(d.actorAuthority);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [activeBranchId]);

  async function postCommand(payload: Record<string, unknown>, successMsg: string, insideModal = true) {
    setBusy(true);
    if (insideModal) setModalNotice(null);
    else setLibraryNotice(null);
    try {
      const res = await fetch(NIDHI_CUSTOMER_REGULATORY_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || copy.approvalError);
      const nextNotice = { tone: 'success' as const, message: successMsg };
      if (insideModal) setModalNotice(nextNotice);
      else setLibraryNotice(nextNotice);
      await loadGovernancePayload();
      onMutated();
      return json?.data ?? null;
    } catch (err) {
      const nextErr = { tone: 'danger' as const, message: err instanceof Error ? err.message : copy.approvalError };
      if (insideModal) setModalNotice(nextErr);
      else setLibraryNotice(nextErr);
      return null;
    } finally {
      setBusy(false);
    }
  }

  function openSource(spec: OfficialRegulatorySourceSpec) {
    const latest = allArtifacts.find((a) => a.sourceCode === spec.sourceCode);
    setSelectedCode(spec.sourceCode);
    setViewerTab('overview');
    setModalNotice(null);
    setUrlCheckResult(null);
    setProposedUrl(latest?.originalUrl ?? spec.originalUrl);
    setUploadUrl(latest?.originalUrl ?? spec.originalUrl);
    setUploadBase64('');
    setReasonText('');
    setReviewNotes('');
    setSupportingNotes('');
  }

  const latestByCode = new Map<string, RegulatorySourceArtifactItem>();
  for (const a of allArtifacts) {
    if (!latestByCode.has(a.sourceCode)) latestByCode.set(a.sourceCode, a);
  }

  const filteredRows = inventory.filter((item) => {
    const q = filterText.trim().toLowerCase();
    if (!q) return true;
    return (
      item.sourceCode.toLowerCase().includes(q) ||
      item.title.toLowerCase().includes(q) ||
      item.notificationNumber.toLowerCase().includes(q) ||
      item.issuer.toLowerCase().includes(q)
    );
  });

  const selectedSpec = selectedCode ? inventory.find((s) => s.sourceCode === selectedCode) ?? null : null;
  const selectedHistory = selectedCode ? allArtifacts.filter((a) => a.sourceCode === selectedCode) : [];
  const selectedLatest = selectedHistory[0] ?? null;
  const selectedCategory: RegulatorySourceCategory = selectedSpec
    ? selectedSpec.sourceCategory ?? resolveSourceCategory(selectedSpec.sourceCode, selectedSpec.sourceClass)
    : 'LEGAL';
  const selectedTickets = selectedCode ? tickets.filter((t) => t.sourceCode === selectedCode) : [];
  const selectedPolicies = selectedCode ? linkedMap[selectedCode] : undefined;
  const selectedAudit = selectedCode
    ? auditLogs.filter(
        (l) =>
          l.entityId === selectedCode ||
          selectedHistory.some((h) => h.id === l.entityId),
      )
    : [];
  const selectedSupporting = selectedCode
    ? supportingReviews.filter(
        (r) =>
          r.entityId === selectedCode ||
          selectedHistory.some((h) => h.id === r.entityId),
      )
    : [];

  const canDecideSelected =
    (selectedCategory === 'FINANCIAL' && perms.canApproveFinancialSources) ||
    (selectedCategory === 'LEGAL' && perms.canApproveLegalSources) ||
    (selectedCategory === 'ADVISORY_OR_SECONDARY' && perms.canApproveDelegatedSources);
  const canCertifySelected =
    (selectedCategory === 'FINANCIAL' && perms.canApproveFinancialSources) ||
    (selectedCategory === 'LEGAL' && (perms.canApproveStatutorySources ?? perms.canApproveLegalSources));
  const canLegalInterpSelected = Boolean(perms.canApproveLegalInterpretation);
  const isProfLocked = selectedLatest?.reviewState === 'PROFESSIONALLY_REVIEWED';
  const formatBytes = (value: number | null | undefined) =>
    value != null && Number.isFinite(value) ? `${new Intl.NumberFormat().format(value)} bytes` : '-';

  const metrics: MetricItem[] = [
    { id: 'total', label: copy.wp29RequiredSourcesCount, value: completeness.totalCatalogued, icon: 'menu_book' },
    { id: 'archived', label: copy.wp29VerifiedArchivedCount, value: completeness.archivedCount, icon: 'inventory_2' },
    { id: 'sim', label: copy.wp29SimReviewedCount, value: completeness.simulationReviewedCount, icon: 'science' },
    { id: 'prof', label: copy.wp29ProfReviewedCount, value: completeness.professionallyReviewedCount, icon: 'verified' },
  ];

  const tableColumns: DataColumn<OfficialRegulatorySourceSpec>[] = [
    {
      key: 'source',
      label: copy.wp29SourceCodeCol,
      sortValue: (item) => item.sourceCode,
      render: (item) => (
        <div className="nidhi-src-col-source">
          <strong>{item.sourceCode}</strong>
          <div className="workspace-cell-secondary">{item.title}</div>
        </div>
      ),
    },
    {
      key: 'notification',
      label: copy.wp29NotificationCol,
      render: (item) => (
        <div className="nidhi-src-col-notif">
          <div>{item.notificationNumber}</div>
          <div className="workspace-cell-secondary">{item.commencementDate ?? item.notificationDate ?? copy.uiUnavailableLabel}</div>
        </div>
      ),
    },
    {
      key: 'category',
      label: copy.srcCategoryLabel,
      render: (item) => {
        const cat = item.sourceCategory ?? resolveSourceCategory(item.sourceCode, item.sourceClass);
        const shortCat = cat === 'ADVISORY_OR_SECONDARY' ? 'ADVISORY' : cat;
        return <StatusBadge status="INFO" label={shortCat} />;
      },
    },
    {
      key: 'checksum',
      label: copy.wp29ChecksumCol,
      render: (item) => {
        const art = latestByCode.get(item.sourceCode);
        return art?.checksumSha256 ? (
          <code className="nidhi-source-checksum">{art.checksumSha256.slice(0, 14)}…</code>
        ) : (
          <span className="workspace-cell-secondary">{item.liveAuditStatus ?? copy.wp29NotArchivedYet}</span>
        );
      },
    },
    {
      key: 'status',
      label: copy.wp29StatusCol,
      render: (item) => {
        const art = latestByCode.get(item.sourceCode);
        const rawState = art?.reviewState ?? item.defaultVerificationState;
        const badgeStatus =
          art?.reviewState === 'PROFESSIONALLY_REVIEWED'
            ? 'APPROVED'
            : item.defaultVerificationState === 'BROKEN_LINK' || item.sourceClass === 'DISCOVERY_PORTAL'
              ? 'REJECTED'
              : 'PENDING';
        return <StatusBadge status={badgeStatus} label={formatShortStatusLabel(rawState)} />;
      },
    },
    {
      key: 'actions',
      label: copy.wp29ActionsCol,
      render: (item) => (
        <ActionButton variant="outline-pill" size="sm" icon="visibility" ariaLabel={`${copy.wp29ViewDocumentBtn} ${item.sourceCode}`} onClick={() => openSource(item)}>
          View
        </ActionButton>
      ),
    },
  ];

  async function handleValidateUrl() {
    if (!selectedSpec) return;
    const data = await postCommand(
      { command: 'validateSourceUrl', sourceCode: selectedSpec.sourceCode, url: proposedUrl || selectedSpec.originalUrl },
      copy.srcBtnValidateUrl,
    );
    const v = data?.validation as UrlValidation | undefined;
    if (v) {
      setUrlCheckResult(v);
      const summary = `HTTP ${v.httpStatus ?? 'ERR'} · ${v.defectCode ?? (v.redirected ? `Redirected: ${v.finalUrl}` : 'OK')}${v.tlsError ? ` · TLS: ${v.tlsError}` : ''}`;
      setModalNotice({ tone: v.reachable ? 'success' : 'warning', message: summary });
    }
  }

  async function handleUploadPdf(e: FormEvent) {
    e.preventDefault();
    if (!selectedSpec || !uploadBase64) return;
    await postCommand(
      {
        command: 'importSource',
        sourceCode: selectedSpec.sourceCode,
        title: selectedSpec.title,
        issuer: selectedSpec.issuer,
        notificationNumber: selectedSpec.notificationNumber,
        language: 'en',
        sourceClass: selectedSpec.sourceClass,
        notificationDate: selectedSpec.notificationDate,
        publicationDate: selectedSpec.notificationDate,
        commencementDate: selectedSpec.commencementDate,
        originalUrl: uploadUrl || selectedSpec.originalUrl,
        contentType: 'application/pdf',
        contentBase64: uploadBase64,
        pageCount: 1,
      },
      copy.wp29SourceArchivedSaved,
    );
    setUploadBase64('');
  }

  return (
    <div className="workspace-stack nidhi-source-lib" data-testid="wp29-regulatory-library">
      <PanelCard
        variant="elevated"
        size="sm"
        title={copy.wp29LibraryTitle}
        subtitle={copy.wp29LibrarySubtitle}
        headerAction={
          <StatusBadge
            status={completeness.professionallyReviewedCount > 0 && completeness.missingOrPendingCodes.length === 0 ? 'APPROVED' : 'PENDING'}
            label={
              completeness.professionallyReviewedCount > 0 && completeness.missingOrPendingCodes.length === 0
                ? copy.wp29ProfReviewedLabel
                : completeness.archivedCount > 0
                  ? copy.wp29SimReviewedLabel
                  : copy.wp29ArchiveIncompleteLabel
            }
          />
        }
      >
        <div className="nidhi-source-meta-strip">
          <span className="nidhi-source-meta-strip__item">
            <span className="material-icons-outlined nidhi-source-meta-strip__icon" aria-hidden="true">warning_amber</span>
            <span>{copy.wp29ExternalSignoffPendingNotice}</span>
          </span>
          <span className="nidhi-source-meta-strip__item">
            <span className="material-icons-outlined nidhi-source-meta-strip__icon nidhi-source-meta-strip__icon--info" aria-hidden="true">info</span>
            <span>{copy.srcMonitorAdvisoryNotice}</span>
          </span>
        </div>

        {libraryNotice && (
          <div className={`nidhi-source-notice-compact nidhi-source-notice-compact--${libraryNotice.tone}`} role="status">
            <span>{libraryNotice.message}</span>
            <button type="button" className="nidhi-source-notice-compact__close" aria-label={copy.wp29CloseBtn} onClick={() => setLibraryNotice(null)}>
              <span className="material-icons-outlined">close</span>
            </button>
          </div>
        )}

        <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.wp29LibraryTitle} />

        <div className="nidhi-source-search-row">
          <input
            type="search"
            className="form-control"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={copy.wp29SearchPlaceholder}
            aria-label={copy.wp29LibraryTitle}
          />
        </div>

        <DataTable
          copy={copy}
          rows={filteredRows}
          columns={tableColumns}
          rowKey={(item) => item.sourceCode}
          caption={copy.wp29LibraryTitle}
          emptyTitle={copy.wp29ArchiveIncompleteLabel}
        />
      </PanelCard>

      <ClausesAndBundlesPanel
        copy={copy}
        activeBranchId={activeBranchId}
        sources={artifacts}
      />

      <ModalDialog
        open={Boolean(selectedSpec)}
        onClose={() => {
          setSelectedCode(null);
          setModalNotice(null);
        }}
        title={selectedSpec ? `${selectedSpec.sourceCode} — ${copy.wp29DocViewerTitle}` : copy.wp29DocViewerTitle}
        subtitle={selectedSpec?.title}
        closeLabel={copy.wp29CloseBtn}
        variant="wizard"
        size="lg"
      >
        {selectedSpec && (
          <div className="nidhi-source-modal__body">
            <div className="nidhi-source-action-bar">
              <a
                className="btn btn-secondary btn-sm"
                href={selectedLatest?.originalUrl ?? selectedSpec.originalUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {copy.srcBtnOpenOfficial}
              </a>
              <ActionButton variant="secondary" size="sm" icon="link" disabled={busy} onClick={() => void handleValidateUrl()}>
                {copy.srcBtnValidateUrl}
              </ActionButton>
              {perms.canReportBrokenUrl && (
                <ActionButton variant="secondary" size="sm" icon="link_off" disabled={busy} onClick={() => setViewerTab('manage')}>
                  {copy.srcBtnReportBroken}
                </ActionButton>
              )}
              {perms.canProposeCorrection && (
                <ActionButton variant="secondary" size="sm" icon="edit_note" disabled={busy} onClick={() => setViewerTab('manage')}>
                  {copy.srcBtnProposeCorrection}
                </ActionButton>
              )}
              {perms.canRetrieveAndArchive && (
                <ActionButton
                  variant="secondary"
                  size="sm"
                  icon="cloud_download"
                  disabled={busy}
                  onClick={() =>
                    void postCommand(
                      { command: 'retrieveAndArchiveSource', sourceCode: selectedSpec.sourceCode, url: proposedUrl || selectedSpec.originalUrl },
                      copy.wp29SourceArchivedSaved,
                    )
                  }
                >
                  {copy.srcBtnRetrieveArchive}
                </ActionButton>
              )}
              {perms.canUploadDocument && (
                <ActionButton variant="secondary" size="sm" icon="upload_file" disabled={busy} onClick={() => setViewerTab('manage')}>
                  {copy.srcBtnUploadDoc}
                </ActionButton>
              )}
              {perms.canSubmitForReview && selectedLatest && (
                <ActionButton
                  variant="primary-pill"
                  size="sm"
                  icon="send"
                  disabled={busy || isProfLocked}
                  onClick={() =>
                    void postCommand(
                      { command: 'submitSourceForReview', artifactId: selectedLatest.id, notes: reasonText.trim().length >= 5 ? reasonText : 'Submitted for independent review.' },
                      copy.srcBtnSubmitReview,
                    )
                  }
                >
                  {copy.srcBtnSubmitReview}
                </ActionButton>
              )}
              <ActionButton variant="secondary" size="sm" icon="history" onClick={() => setViewerTab('history')}>
                {copy.srcBtnViewVersions}
              </ActionButton>
            </div>

            <SectionTabs
              ariaLabel={copy.wp29DocViewerTitle}
              variant="pill-bar"
              size="sm"
              activeTab={viewerTab}
              onChange={setViewerTab}
              tabs={[
                { id: 'overview', label: copy.srcTabOverview, icon: 'info' },
                { id: 'document', label: copy.srcTabDocument, icon: 'picture_as_pdf' },
                { id: 'manage', label: copy.srcTabManage, icon: 'build' },
                { id: 'archived', label: copy.srcTabArchived, count: selectedHistory.length, icon: 'inventory_2' },
                { id: 'applicability', label: copy.srcTabApplicability, icon: 'balance' },
                { id: 'review', label: copy.srcTabReview, icon: 'verified_user' },
                { id: 'policies', label: copy.srcTabPolicies, count: selectedPolicies?.policies.length ?? 0, icon: 'policy' },
                { id: 'history', label: copy.srcTabHistory, count: selectedHistory.length, icon: 'history' },
                { id: 'audit', label: copy.srcTabAudit, count: selectedAudit.length, icon: 'receipt_long' },
              ]}
            />

            {modalNotice && (
              <div className={`nidhi-source-notice-compact nidhi-source-notice-compact--${modalNotice.tone}`} role="status">
                <span>{modalNotice.message}</span>
                <button type="button" className="nidhi-source-notice-compact__close" aria-label={copy.wp29CloseBtn} onClick={() => setModalNotice(null)}>
                  <span className="material-icons-outlined">close</span>
                </button>
              </div>
            )}

            {viewerTab === 'overview' && (
              <dl className="nidhi-source-kv-grid">
                <div className="nidhi-source-kv-card"><dt>{copy.wp29SourceCodeCol}</dt><dd>{selectedSpec.sourceCode}</dd></div>
                <div className="nidhi-source-kv-card"><dt>{copy.wp29IssuerLabel}</dt><dd>{selectedLatest?.issuer ?? selectedSpec.issuer}</dd></div>
                <div className="nidhi-source-kv-card"><dt>{copy.wp29NotificationCol}</dt><dd>{selectedLatest?.notificationNumber ?? selectedSpec.notificationNumber}</dd></div>
                <div className="nidhi-source-kv-card"><dt>{copy.srcCategoryLabel}</dt><dd>{selectedCategory}</dd></div>
                <div className="nidhi-source-kv-card"><dt>{copy.srcRoutedToLabel}</dt><dd>{requiredReviewerRole(selectedCategory)}</dd></div>
                <div className="nidhi-source-kv-card"><dt>{copy.wp29SourceClassCol}</dt><dd>{selectedSpec.sourceClass}</dd></div>
                <div className="nidhi-source-kv-card nidhi-source-kv-card--wide"><dt>{copy.customerSourceUrlLabel}</dt><dd><a href={selectedLatest?.originalUrl ?? selectedSpec.originalUrl} target="_blank" rel="noopener noreferrer">{selectedLatest?.originalUrl ?? selectedSpec.originalUrl}</a></dd></div>
                <div className="nidhi-source-kv-card"><dt>{copy.wp29VerificationStateLabel}</dt><dd>{selectedLatest?.verificationState ?? selectedSpec.defaultVerificationState}</dd></div>
                <div className="nidhi-source-kv-card"><dt>{copy.wp29ReviewStateLabel}</dt><dd>{selectedLatest?.reviewState ?? 'PENDING_REVIEW'}</dd></div>
                <div className="nidhi-source-kv-card"><dt>{copy.srcFileSizeLabel}</dt><dd>{formatBytes(selectedLatest?.byteLength)}</dd></div>
                <div className="nidhi-source-kv-card nidhi-source-kv-card--wide"><dt>{copy.fileChecksum}</dt><dd><code className="nidhi-source-checksum">{selectedLatest?.checksumSha256 ?? copy.wp29NotArchivedYet}</code></dd></div>
              </dl>
            )}

            {viewerTab === 'document' && (
              <div className="workspace-stack">
                {selectedLatest ? (
                  <>
                    <iframe
                      className="nidhi-source-pdf-frame"
                      title={selectedSpec.title}
                      src={`${NIDHI_CUSTOMER_REGULATORY_API_PATH}?action=downloadSourceArchive&sourceId=${encodeURIComponent(selectedLatest.id)}&inline=1`}
                    />
                    <div className="nidhi-source-row-actions">
                      <a
                        className="btn btn-primary btn-sm"
                        href={`${NIDHI_CUSTOMER_REGULATORY_API_PATH}?action=downloadSourceArchive&sourceId=${encodeURIComponent(selectedLatest.id)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {copy.wp29DownloadVerifiedPdfBtn}
                      </a>
                    </div>
                  </>
                ) : (
                  <InlineNotice tone="info" message={copy.srcPdfFallbackNotice} />
                )}
              </div>
            )}

            {viewerTab === 'manage' && (
              <div className="workspace-stack">
                {urlCheckResult && (
                  <InlineNotice
                    tone={urlCheckResult.reachable ? 'success' : 'warning'}
                    message={`HTTP ${urlCheckResult.httpStatus ?? 'ERR'} · ${urlCheckResult.defectCode ?? (urlCheckResult.redirected ? `Redirected: ${urlCheckResult.finalUrl}` : 'OK')}${urlCheckResult.tlsError ? ` · TLS: ${urlCheckResult.tlsError}` : ''}`}
                  />
                )}
                <div className="workspace-form-grid">
                  <label className="workspace-field workspace-field--full">
                    <span>{copy.srcProposedUrlLabel}</span>
                    <input type="url" className="form-control" value={proposedUrl} onChange={(e) => setProposedUrl(e.target.value)} />
                  </label>
                  <label className="workspace-field workspace-field--full">
                    <span>{copy.remarksLabel}</span>
                    <input type="text" className="form-control" value={reasonText} onChange={(e) => setReasonText(e.target.value)} placeholder={copy.srcReasonPlaceholder} />
                  </label>
                  <div className="nidhi-source-row-actions workspace-field--full">
                    <ActionButton variant="secondary" size="sm" disabled={busy || reasonText.trim().length < 5} onClick={() => void postCommand({ command: 'reportBrokenLink', sourceCode: selectedSpec.sourceCode, observedUrl: proposedUrl, notes: reasonText }, copy.srcBtnReportBroken)}>
                      {copy.srcBtnReportBroken}
                    </ActionButton>
                    <ActionButton variant="primary-pill" size="sm" disabled={busy || reasonText.trim().length < 5} onClick={() => void postCommand({ command: 'proposeSourceCorrection', sourceCode: selectedSpec.sourceCode, proposedUrl, reason: reasonText }, copy.srcBtnProposeCorrection)}>
                      {copy.srcBtnProposeCorrection}
                    </ActionButton>
                  </div>
                </div>

                {perms.canUploadDocument && (
                  <form onSubmit={handleUploadPdf} className="nidhi-source-review-box">
                    <h3>{copy.srcBtnUploadDoc}</h3>
                    <div className="workspace-form-grid">
                      <label className="workspace-field">
                        <span>{copy.customerSourceUrlLabel}</span>
                        <input type="url" className="form-control" value={uploadUrl} onChange={(e) => setUploadUrl(e.target.value)} required />
                      </label>
                      <label className="workspace-field">
                        <span>{copy.wp29SelectPdfFileLabel}</span>
                        <input
                          type="file"
                          accept="application/pdf,.pdf"
                          className="form-control"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            const reader = new FileReader();
                            reader.onload = () => {
                              const str = String(reader.result ?? '');
                              setUploadBase64(str.includes(',') ? str.split(',')[1] : str);
                            };
                            reader.readAsDataURL(file);
                          }}
                        />
                      </label>
                      <div className="workspace-form-actions">
                        <ActionButton type="submit" variant="primary-pill" size="sm" disabled={busy || !uploadBase64}>
                          {copy.wp29ArchiveDocumentBtn}
                        </ActionButton>
                      </div>
                    </div>
                  </form>
                )}

                <div className="nidhi-source-review-box">
                  <h3>{copy.srcTicketsTitle}</h3>
                  <TimelineList
                    variant="vertical-track"
                    emptyMessage={copy.srcNoTickets}
                    events={selectedTickets.map((t) => ({
                      id: t.id,
                      title: `${t.kind} · ${t.status}`,
                      detail: `${t.proposedUrl ?? t.observedUrl ?? ''} — ${t.reason}`,
                      timestamp: t.createdAt.slice(0, 10),
                      tone: t.status === 'PUBLISHED' || t.status === 'APPROVED' ? 'success' : t.status === 'REJECTED' ? 'danger' : 'warning',
                    }))}
                  />
                </div>
              </div>
            )}

            {viewerTab === 'archived' && (
              selectedHistory.length === 0 ? (
                <InlineNotice tone="info" message={copy.srcNoHistory} />
              ) : (
                <div className="nidhi-table-scroll">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>{copy.ph1RevisionCol}</th>
                        <th>{copy.wp29ChecksumCol}</th>
                        <th>{copy.srcFileSizeLabel}</th>
                        <th>{copy.wp29VerificationStateLabel}</th>
                        <th>{copy.wp29ActionsCol}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedHistory.map((h) => (
                        <tr key={h.id}>
                          <td>Rev {h.revision}</td>
                          <td><code className="nidhi-source-checksum">{h.checksumSha256 ?? '-'}</code></td>
                          <td>{formatBytes(h.byteLength)}</td>
                          <td><StatusBadge status="APPROVED" label={h.verificationState} /></td>
                          <td>
                            <a className="btn btn-secondary btn-sm" href={`${NIDHI_CUSTOMER_REGULATORY_API_PATH}?action=downloadSourceArchive&sourceId=${encodeURIComponent(h.id)}`} target="_blank" rel="noopener noreferrer">
                              {copy.wp29DownloadVerifiedPdfBtn}
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {viewerTab === 'applicability' && (
              <div className="workspace-stack">
                <p>{selectedSpec.pagesNote}</p>
                <p className="workspace-cell-secondary">{selectedSpec.verificationNote}</p>
                {selectedSpec.liveAuditStatus && <InlineNotice tone="warning" message={selectedSpec.liveAuditStatus} />}
                {(selectedPolicies?.groups ?? []).map((g) => (
                  <PanelCard key={g.ruleId} variant="outlined" size="sm" title={`${g.ruleId} — ${g.title}`} subtitle={g.statuteRef}>
                    <span className="workspace-cell-secondary">{g.statuteRef}</span>
                  </PanelCard>
                ))}
              </div>
            )}

            {viewerTab === 'review' && (
              <div className="workspace-stack">
                <div className="nidhi-source-meta-strip">
                  <span className="nidhi-source-meta-strip__item">
                    <span className="material-icons-outlined nidhi-source-meta-strip__icon" aria-hidden="true">lock</span>
                    <span>{copy.srcNoOverrideNotice}</span>
                  </span>
                </div>
                <dl className="nidhi-source-kv-grid">
                  <div className="nidhi-source-kv-card"><dt>{copy.srcCategoryLabel}</dt><dd>{selectedCategory}</dd></div>
                  <div className="nidhi-source-kv-card"><dt>{copy.srcRoutedToLabel}</dt><dd>{requiredReviewerRole(selectedCategory)}</dd></div>
                  <div className="nidhi-source-kv-card"><dt>{copy.wp29ReviewStateLabel}</dt><dd>{selectedLatest?.reviewState ?? 'PENDING_REVIEW'}</dd></div>
                  <div className="nidhi-source-kv-card"><dt>{copy.reviewerTag}</dt><dd>{selectedLatest?.reviewerRole ?? '-'}</dd></div>
                </dl>

                {selectedLatest && !isProfLocked && (canDecideSelected || canLegalInterpSelected) && (
                  <div className="nidhi-source-review-box">
                    <label className="workspace-field">
                      <span>{copy.remarksLabel}</span>
                      <input type="text" className="form-control" value={reviewNotes} onChange={(e) => setReviewNotes(e.target.value)} placeholder={copy.srcReasonPlaceholder} />
                    </label>
                    <div className="nidhi-source-row-actions">
                      {canCertifySelected && (
                        <ActionButton
                          variant="primary-pill"
                          size="sm"
                          disabled={busy || reviewNotes.trim().length < 5}
                          onClick={() => void postCommand({ command: 'reviewSource', artifactId: selectedLatest.id, reviewState: 'PROFESSIONALLY_REVIEWED', reviewNotes }, copy.wp29SourceReviewSaved)}
                        >
                          {copy.srcBtnApproveProf}
                        </ActionButton>
                      )}
                      {canLegalInterpSelected && (
                        <ActionButton
                          variant="primary-pill"
                          size="sm"
                          disabled={busy || reviewNotes.trim().length < 5}
                          onClick={() => void postCommand({ command: 'reviewSource', artifactId: selectedLatest.id, reviewState: 'PROFESSIONALLY_REVIEWED', reviewDomain: 'LEGAL_INTERPRETATION', reviewNotes }, copy.wp29SourceReviewSaved)}
                        >
                          {copy.srcBtnApproveLegalInterp}
                        </ActionButton>
                      )}
                      {perms.canApproveDelegatedSources && (
                        <ActionButton
                          variant="secondary"
                          size="sm"
                          disabled={busy || reviewNotes.trim().length < 5}
                          onClick={() => void postCommand({ command: 'reviewSource', artifactId: selectedLatest.id, reviewState: 'SIMULATION_REVIEWED', reviewNotes }, copy.wp29SourceReviewSaved)}
                        >
                          {copy.wp29ApproveSimReviewBtn}
                        </ActionButton>
                      )}
                      <ActionButton
                        variant="secondary"
                        size="sm"
                        disabled={busy || reviewNotes.trim().length < 5}
                        onClick={() => void postCommand({ command: 'reviewSource', artifactId: selectedLatest.id, reviewState: 'RETURNED_FOR_CORRECTION', ...(canLegalInterpSelected && !canDecideSelected ? { reviewDomain: 'LEGAL_INTERPRETATION' } : {}), reviewNotes }, copy.srcBtnReturn)}
                      >
                        {copy.srcBtnReturn}
                      </ActionButton>
                      <ActionButton
                        variant="outline-pill"
                        tone="danger"
                        size="sm"
                        disabled={busy || reviewNotes.trim().length < 5}
                        onClick={() => void postCommand({ command: 'reviewSource', artifactId: selectedLatest.id, reviewState: 'REJECTED', ...(canLegalInterpSelected && !canDecideSelected ? { reviewDomain: 'LEGAL_INTERPRETATION' } : {}), reviewNotes }, copy.wp29RejectBtn)}
                      >
                        {copy.wp29RejectBtn}
                      </ActionButton>
                    </div>
                  </div>
                )}

                {selectedLatest && perms.canRecordSupportingReview && (
                  <div className="nidhi-source-review-box">
                    <h3>{copy.srcSupportingReviewTitle}</h3>
                    <label className="workspace-field">
                      <span>{copy.remarksLabel}</span>
                      <input type="text" className="form-control" value={supportingNotes} onChange={(e) => setSupportingNotes(e.target.value)} placeholder={copy.srcReasonPlaceholder} />
                    </label>
                    <div className="nidhi-source-row-actions">
                      <ActionButton
                        variant="secondary"
                        size="sm"
                        disabled={busy || supportingNotes.trim().length < 5}
                        onClick={() => {
                          void postCommand(
                            { command: 'recordSupportingReview', entityType: 'SOURCE', entityId: selectedLatest.id, notes: supportingNotes },
                            copy.srcSupportingReviewSubmit,
                          ).then(() => setSupportingNotes(''));
                        }}
                      >
                        {copy.srcSupportingReviewSubmit}
                      </ActionButton>
                    </div>
                  </div>
                )}

                {selectedLatest && (selectedLatest.reviewState === 'PROFESSIONALLY_REVIEWED' || selectedLatest.reviewState === 'SIMULATION_REVIEWED') && canDecideSelected && (
                  <div className="nidhi-source-row-actions">
                    <ActionButton
                      variant="primary-pill"
                      size="sm"
                      disabled={busy}
                      onClick={() => void postCommand({ command: 'publishSourceVersion', artifactId: selectedLatest.id }, copy.srcBtnPublish)}
                    >
                      {copy.srcBtnPublish}
                    </ActionButton>
                  </div>
                )}

                {selectedSupporting.length > 0 && (
                  <TimelineList
                    variant="cards"
                    emptyMessage=""
                    events={selectedSupporting.map((s) => ({
                      id: s.id,
                      title: `${s.reviewerName ?? 'Reviewer'} (${s.designations.join(', ')})`,
                      detail: s.notes,
                      timestamp: s.createdAt.slice(0, 10),
                      tone: 'info',
                    }))}
                  />
                )}
              </div>
            )}

            {viewerTab === 'policies' && (
              <div className="workspace-stack">
                {(selectedPolicies?.policies ?? []).length === 0 ? (
                  <InlineNotice tone="info" message={copy.srcNoPolicies} />
                ) : (
                  <div className="nidhi-table-scroll">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Version</th>
                          <th>Regime</th>
                          <th>{copy.statusLabel}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedPolicies!.policies.map((p) => (
                          <tr key={p.id}>
                            <td><strong>{p.versionCode}</strong></td>
                            <td>{p.legalRegime}</td>
                            <td>
                              {p.reassessmentRequired ? (
                                <StatusBadge status="WARNING" label={copy.srcReassessmentRequired} />
                              ) : (
                                <StatusBadge status="APPROVED" label="ACTIVE" />
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {viewerTab === 'history' && (
              <div className="nidhi-source-inner-scroll">
                <TimelineList
                  variant="vertical-track"
                  emptyMessage={copy.srcNoHistory}
                  events={selectedHistory.map((h) => ({
                    id: h.id,
                    title: `Rev ${h.revision} · ${h.reviewState}`,
                    detail: `${h.originalUrl} · ${h.checksumSha256?.slice(0, 16) ?? '-'}`,
                    timestamp: h.reviewedAt?.slice(0, 10) ?? h.notificationDate ?? '-',
                    tone: h.reviewState === 'PROFESSIONALLY_REVIEWED' ? 'success' : h.reviewState === 'REJECTED' ? 'danger' : 'info',
                  }))}
                />
              </div>
            )}

            {viewerTab === 'audit' && (
              <div className="nidhi-source-inner-scroll">
                <TimelineList
                  variant="compact-log"
                  emptyMessage={copy.srcNoAudit}
                  events={selectedAudit.map((l) => ({
                    id: l.id,
                    title: l.action,
                    actor: l.userId,
                    detail: l.newValue ?? '',
                    timestamp: l.createdAt.slice(0, 19).replace('T', ' '),
                    tone: 'neutral',
                  }))}
                />
              </div>
            )}
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
