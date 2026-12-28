'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ActionButton,
  DataTable,
  EmptyState,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PanelCard,
  StatusBadge,
  type DataColumn,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_REGULATORY_API_PATH } from '@/lib/nidhi/edition';
import type { RegulatorySourceArtifactItem } from './RegulatoryLibraryPanel';

type StarterClause = {
  clauseCode: string;
  legacyGroup: string;
  controlClass: 'STATUTORY_RULE' | 'COMPANY_POLICY' | 'PRODUCT_TERM' | 'OPERATIONAL_CONTROL' | 'MANUAL_ATTESTATION';
  executionMode: 'MACHINE' | 'HUMAN' | 'EXTERNAL' | 'MANUAL_MONITORING' | 'NOT_OFFERED' | 'DEFINITION';
  citation: string;
  title: string;
  paraphrase: string;
  sourceCode: string;
  sourcePage: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  applicableCohorts: string[];
  commands: string[];
  handlerKey: string;
  handlerVersion: string;
  parameters: Record<string, unknown>;
  evidenceContract?: Record<string, unknown>;
};

type ClauseRevisionRow = {
  id: string;
  clauseCode: string;
  revision: number;
  legacyGroup: string;
  controlClass: string;
  executionMode: string;
  citation: string;
  title: string;
  sourceArtifactId: string | null;
  sourceCode: string;
  sourcePage: string;
  reviewStatus: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  handlerKey: string;
  handlerVersion: string;
  curatorId: string;
  reviewerId: string | null;
};

type BundleRow = {
  id: string;
  bundleCode: string;
  title: string;
  legalRegime: string;
  reviewStatus: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  clauseRevisionIdsJson: unknown;
  publishedAt: string | null;
};

const ALL_COHORTS = ['PRE_2014', 'COHORT_2014_2019', 'COHORT_2019_2022', 'POST_2022'] as const;

function clauseBadgeStatus(status: string): 'ACTIVE' | 'APPROVED' | 'PENDING' | 'REJECTED' | 'DRAFT' {
  if (status === 'PROFESSIONALLY_REVIEWED' || status === 'PUBLISHED_PROFESSIONAL') return 'ACTIVE';
  if (status === 'SIMULATION_REVIEWED') return 'APPROVED';
  if (status === 'REJECTED') return 'REJECTED';
  if (status === 'DRAFT_REVIEW_REQUIRED') return 'DRAFT';
  return 'PENDING';
}

export default function ClausesAndBundlesPanel({
  copy,
  activeBranchId,
  sources,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
  sources: RegulatorySourceArtifactItem[];
}) {
  const [revisions, setRevisions] = useState<ClauseRevisionRow[]>([]);
  const [bundles, setBundles] = useState<BundleRow[]>([]);
  const [starterCatalogue, setStarterCatalogue] = useState<StarterClause[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [modalNotice, setModalNotice] = useState<string>();

  const [proposeOpen, setProposeOpen] = useState(false);
  const [starterCode, setStarterCode] = useState('');
  const [clauseCode, setClauseCode] = useState('');
  const [legacyGroup, setLegacyGroup] = useState('N06');
  const [controlClass, setControlClass] = useState<StarterClause['controlClass']>('STATUTORY_RULE');
  const [executionMode, setExecutionMode] = useState<StarterClause['executionMode']>('MACHINE');
  const [citation, setCitation] = useState('');
  const [title, setTitle] = useState('');
  const [paraphrase, setParaphrase] = useState('');
  const [sourceArtifactId, setSourceArtifactId] = useState('');
  const [sourceCode, setSourceCode] = useState('SRC-2014');
  const [sourcePage, setSourcePage] = useState('p.7-8');
  const [effectiveFrom, setEffectiveFrom] = useState('2014-04-01');
  const [effectiveTo, setEffectiveTo] = useState('');
  const [selectedCohorts, setSelectedCohorts] = useState<string[]>([...ALL_COHORTS]);
  const [commandsCsv, setCommandsCsv] = useState('publishDepositProduct,closeDeposit,renewDeposit');
  const [handlerKey, setHandlerKey] = useState('D10_PREMATURE_CLOSURE_DEATH_CLAIM');
  const [handlerVersion, setHandlerVersion] = useState('1.0.0');
  const [parametersText, setParametersText] = useState('{}');

  const [reviewTarget, setReviewTarget] = useState<ClauseRevisionRow | null>(null);
  const [reviewStatus, setReviewStatus] = useState<'PROFESSIONALLY_REVIEWED' | 'SIMULATION_REVIEWED' | 'REJECTED'>('PROFESSIONALLY_REVIEWED');

  const [bundleOpen, setBundleOpen] = useState(false);
  const [bundleCode, setBundleCode] = useState('');
  const [bundleTitle, setBundleTitle] = useState('');
  const [legalRegime, setLegalRegime] = useState('NIDHI_RULES_2014');
  const [bundleFrom, setBundleFrom] = useState('2026-04-01');
  const [bundleTo, setBundleTo] = useState('');
  const [publishMode, setPublishMode] = useState<'PUBLISHED_PROFESSIONAL' | 'PUBLISHED_SANDBOX'>('PUBLISHED_PROFESSIONAL');
  const [bundleClauseIds, setBundleClauseIds] = useState<string[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${NIDHI_CUSTOMER_REGULATORY_API_PATH}?action=listClauses`, {
        cache: 'no-store',
        headers: { 'x-branch-id': activeBranchId },
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || json?.error) {
        throw new Error(typeof json?.error === 'string' ? json.error : copy.approvalError);
      }
      const data = json?.data as {
        revisions?: ClauseRevisionRow[];
        bundles?: BundleRow[];
        starterCatalogue?: StarterClause[];
      };
      setRevisions(data?.revisions ?? []);
      setBundles(data?.bundles ?? []);
      setStarterCatalogue(data?.starterCatalogue ?? []);
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, copy.approvalError]);

  useEffect(() => {
    let active = true;
    void fetch(`${NIDHI_CUSTOMER_REGULATORY_API_PATH}?action=listClauses`, {
      cache: 'no-store',
      headers: { 'x-branch-id': activeBranchId },
    })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok || json?.error) {
          throw new Error(typeof json?.error === 'string' ? json.error : copy.approvalError);
        }
        return json?.data as {
          revisions?: ClauseRevisionRow[];
          bundles?: BundleRow[];
          starterCatalogue?: StarterClause[];
        };
      })
      .then((data) => {
        if (!active) return;
        setRevisions(data?.revisions ?? []);
        setBundles(data?.bundles ?? []);
        setStarterCatalogue(data?.starterCatalogue ?? []);
      })
      .catch((err) => {
        if (!active) return;
        setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeBranchId, copy.approvalError]);

  const verifiedSources = useMemo(
    () => sources.filter((s) => s.verificationState === 'ARCHIVED_BYTES_VERIFIED'),
    [sources],
  );

  const reviewableForBundle = useMemo(
    () =>
      revisions.filter((r) =>
        publishMode === 'PUBLISHED_PROFESSIONAL'
          ? r.reviewStatus === 'PROFESSIONALLY_REVIEWED'
          : ['PROFESSIONALLY_REVIEWED', 'SIMULATION_REVIEWED'].includes(r.reviewStatus),
      ),
    [publishMode, revisions],
  );

  const postCommand = useCallback(
    async (payload: Record<string, unknown>, onSuccess: () => void) => {
      setBusy(true);
      setNotice(undefined);
      setModalNotice(undefined);
      try {
        const res = await fetch(NIDHI_CUSTOMER_REGULATORY_API_PATH, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-branch-id': activeBranchId,
          },
          body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || json?.error) {
          throw new Error(typeof json?.error === 'string' ? json.error : copy.approvalError);
        }
        setNotice({ error: false, message: copy.govActionSaved });
        onSuccess();
        await loadData();
      } catch (err) {
        const message = err instanceof Error ? err.message : copy.approvalError;
        setNotice({ error: true, message });
        setModalNotice(message);
      } finally {
        setBusy(false);
      }
    },
    [activeBranchId, copy.approvalError, copy.govActionSaved, loadData],
  );

  function applyStarterPreset(code: string) {
    setStarterCode(code);
    const preset = starterCatalogue.find((item) => item.clauseCode === code);
    if (!preset) return;
    setClauseCode(preset.clauseCode);
    setLegacyGroup(preset.legacyGroup);
    setControlClass(preset.controlClass);
    setExecutionMode(preset.executionMode);
    setCitation(preset.citation);
    setTitle(preset.title);
    setParaphrase(preset.paraphrase);
    setSourceCode(preset.sourceCode);
    setSourcePage(preset.sourcePage);
    setEffectiveFrom(preset.effectiveFrom);
    setEffectiveTo(preset.effectiveTo ?? '');
    setSelectedCohorts(preset.applicableCohorts.length ? preset.applicableCohorts : [...ALL_COHORTS]);
    setCommandsCsv(preset.commands.join(','));
    setHandlerKey(preset.handlerKey);
    setHandlerVersion(preset.handlerVersion);
    setParametersText(JSON.stringify(preset.parameters, null, 2));
    const matchedSource = verifiedSources.find((s) => s.sourceCode === preset.sourceCode);
    if (matchedSource) setSourceArtifactId(matchedSource.id);
  }

  function handleProposeSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    let parsedParams: Record<string, unknown>;
    try {
      const raw = JSON.parse(parametersText || '{}');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(copy.l1ParamsJsonInvalid);
      }
      parsedParams = raw as Record<string, unknown>;
    } catch {
      setModalNotice(copy.l1ParamsJsonInvalid);
      return;
    }
    const commands = commandsCsv.split(',').map((s) => s.trim()).filter(Boolean);
    void postCommand(
      {
        command: 'proposeClause',
        clauseCode: clauseCode.trim(),
        legacyGroup: legacyGroup.trim(),
        controlClass,
        executionMode,
        citation: citation.trim(),
        title: title.trim(),
        paraphrase: paraphrase.trim(),
        sourceArtifactId: sourceArtifactId || null,
        sourceCode: sourceCode.trim(),
        sourcePage: sourcePage.trim(),
        effectiveFrom,
        effectiveTo: effectiveTo.trim() || null,
        applicableCohorts: selectedCohorts,
        commands,
        handlerKey: handlerKey.trim(),
        handlerVersion: handlerVersion.trim(),
        parameters: parsedParams,
      },
      () => setProposeOpen(false),
    );
  }

  function handleReviewSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!reviewTarget) return;
    void postCommand(
      {
        command: 'reviewClause',
        clauseRevisionId: reviewTarget.id,
        reviewStatus,
      },
      () => setReviewTarget(null),
    );
  }

  function handlePublishBundleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (bundleClauseIds.length === 0) {
      setModalNotice(copy.l1SelectClauseRequired);
      return;
    }
    void postCommand(
      {
        command: 'publishBundle',
        bundleCode: bundleCode.trim(),
        title: bundleTitle.trim(),
        legalRegime: legalRegime.trim(),
        effectiveFrom: bundleFrom,
        effectiveTo: bundleTo.trim() || null,
        clauseRevisionIds: bundleClauseIds,
        publishMode,
      },
      () => {
        setBundleOpen(false);
        setBundleClauseIds([]);
      },
    );
  }

  const metrics: MetricItem[] = [
    { id: 'total-clauses', label: copy.l1TotalClausesLabel, value: revisions.length, tone: 'primary', icon: 'gavel' },
    {
      id: 'prof-clauses',
      label: copy.l1ProfReviewedClausesLabel,
      value: revisions.filter((r) => r.reviewStatus === 'PROFESSIONALLY_REVIEWED').length,
      tone: 'success',
      icon: 'verified_user',
    },
    {
      id: 'draft-clauses',
      label: copy.l1DraftClausesLabel,
      value: revisions.filter((r) => r.reviewStatus === 'DRAFT_REVIEW_REQUIRED').length,
      tone: 'warning',
      icon: 'pending_actions',
    },
    {
      id: 'pub-bundles',
      label: copy.l1PublishedBundlesLabel,
      value: bundles.length,
      tone: 'info',
      icon: 'inventory_2',
    },
  ];

  const clauseColumns: DataColumn<ClauseRevisionRow>[] = [
    {
      key: 'code',
      label: copy.l1ClauseCodeLabel,
      render: (r) => (
        <div>
          <strong>{r.clauseCode} · v{r.revision}</strong>
          <div className="workspace-cell-secondary">{r.title}</div>
        </div>
      ),
    },
    { key: 'group', label: copy.l1LegacyGroupLabel, render: (r) => r.legacyGroup },
    {
      key: 'source',
      label: copy.wp29SourceCodeCol,
      render: (r) => `${r.sourceCode} (${r.sourcePage})`,
    },
    {
      key: 'status',
      label: copy.statusLabel,
      render: (r) => <StatusBadge status={clauseBadgeStatus(r.reviewStatus)} label={r.reviewStatus} size="sm" />,
    },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (r) =>
        r.reviewStatus === 'DRAFT_REVIEW_REQUIRED' ? (
          <ActionButton
            type="button"
            variant="primary-pill"
            size="sm"
            icon="fact_check"
            disabled={busy}
            onClick={() => {
              setModalNotice(undefined);
              setReviewStatus('PROFESSIONALLY_REVIEWED');
              setReviewTarget(r);
            }}
          >
            {copy.l1ReviewClauseBtn}
          </ActionButton>
        ) : (
          <span className="workspace-cell-secondary">{r.effectiveFrom.slice(0, 10)}</span>
        ),
    },
  ];

  const bundleColumns: DataColumn<BundleRow>[] = [
    {
      key: 'code',
      label: copy.l1BundleCodeLabel,
      render: (b) => (
        <div>
          <strong>{b.bundleCode}</strong>
          <div className="workspace-cell-secondary">{b.title}</div>
        </div>
      ),
    },
    { key: 'regime', label: copy.l1LegalRegimeLabel, render: (b) => b.legalRegime },
    {
      key: 'window',
      label: copy.customerPeriodFromLabel,
      render: (b) => `${b.effectiveFrom.slice(0, 10)} → ${b.effectiveTo ? b.effectiveTo.slice(0, 10) : copy.govOpenEndedLabel}`,
    },
    {
      key: 'clauses',
      label: copy.l1TotalClausesLabel,
      render: (b) => Array.isArray(b.clauseRevisionIdsJson) ? b.clauseRevisionIdsJson.length : 0,
    },
    {
      key: 'status',
      label: copy.statusLabel,
      render: (b) => <StatusBadge status={clauseBadgeStatus(b.reviewStatus)} label={b.reviewStatus} size="sm" />,
    },
  ];

  return (
    <div className="workspace-stack">
      <PanelCard
        variant="elevated"
        size="sm"
        title={copy.l1PanelTitle}
        subtitle={copy.l1PanelSubtitle}
        headerAction={(
          <div className="ph1-action-row">
            <ActionButton
              type="button"
              variant="secondary"
              size="sm"
              icon="add"
              disabled={busy}
              onClick={() => {
                setModalNotice(undefined);
                setProposeOpen(true);
              }}
            >
              {copy.l1ProposeClauseBtn}
            </ActionButton>
            <ActionButton
              type="button"
              variant="primary-pill"
              size="sm"
              icon="publish"
              disabled={busy}
              onClick={() => {
                setModalNotice(undefined);
                setPublishMode('PUBLISHED_PROFESSIONAL');
                setBundleClauseIds([]);
                setBundleOpen(true);
              }}
            >
              {copy.l1PublishBundleBtn}
            </ActionButton>
          </div>
        )}
      >
        {notice && (
          <InlineNotice
            tone={notice.error ? 'danger' : 'success'}
            message={notice.message}
            onDismiss={() => setNotice(undefined)}
            dismissLabel={copy.customerCloseBtn}
          />
        )}

        <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.l1PanelTitle} />

        {loading ? (
          <EmptyState icon="hourglass_top" title={copy.govLoadingLabel} description={copy.l1PanelSubtitle} />
        ) : (
          <div className="workspace-stack">
            <DataTable
              copy={copy}
              columns={clauseColumns}
              rows={revisions}
              rowKey={(r) => r.id}
              emptyTitle={copy.l1NoClausesTitle}
              emptyDescription={copy.l1NoClausesDesc}
            />
            <DataTable
              copy={copy}
              columns={bundleColumns}
              rows={bundles}
              rowKey={(b) => b.id}
              emptyTitle={copy.l1NoBundlesTitle}
              emptyDescription={copy.l1NoBundlesDesc}
            />
          </div>
        )}
      </PanelCard>

      <ModalDialog
        open={proposeOpen}
        onClose={() => { setModalNotice(undefined); setProposeOpen(false); }}
        title={copy.l1ProposeClauseBtn}
        subtitle={copy.l1PanelSubtitle}
        icon="gavel"
        size="lg"
        closeLabel={copy.customerCloseBtn}
      >
        <form className="nidhi-compact-form-grid nidhi-compact-form-grid--2" onSubmit={handleProposeSubmit}>
          {modalNotice && (
            <div className="workspace-field workspace-field--full">
              <InlineNotice tone="danger" message={modalNotice} onDismiss={() => setModalNotice(undefined)} dismissLabel={copy.customerCloseBtn} />
            </div>
          )}
          <label className="workspace-field workspace-field--full">
            <span>{copy.l1StarterPresetLabel}</span>
            <select className="form-control" value={starterCode} onChange={(e) => applyStarterPreset(e.target.value)}>
              <option value="">{copy.l1StarterPresetPlaceholder}</option>
              {starterCatalogue.map((item) => (
                <option key={item.clauseCode} value={item.clauseCode}>
                  {item.clauseCode} ({item.legacyGroup}) — {item.title}
                </option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.l1ClauseCodeLabel}</span>
            <input className="form-control" value={clauseCode} onChange={(e) => setClauseCode(e.target.value)} required placeholder="WP29-CLAUSE-D-10" />
          </label>
          <label className="workspace-field">
            <span>{copy.l1LegacyGroupLabel}</span>
            <input className="form-control" value={legacyGroup} onChange={(e) => setLegacyGroup(e.target.value)} required pattern="N(?:0[1-9]|1[0-3])" placeholder="N06" />
          </label>
          <label className="workspace-field">
            <span>{copy.l1ControlClassLabel}</span>
            <select className="form-control" value={controlClass} onChange={(e) => setControlClass(e.target.value as StarterClause['controlClass'])}>
              <option value="STATUTORY_RULE">STATUTORY_RULE</option>
              <option value="COMPANY_POLICY">COMPANY_POLICY</option>
              <option value="PRODUCT_TERM">PRODUCT_TERM</option>
              <option value="OPERATIONAL_CONTROL">OPERATIONAL_CONTROL</option>
              <option value="MANUAL_ATTESTATION">MANUAL_ATTESTATION</option>
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.l1ExecutionModeLabel}</span>
            <select className="form-control" value={executionMode} onChange={(e) => setExecutionMode(e.target.value as StarterClause['executionMode'])}>
              <option value="MACHINE">MACHINE</option>
              <option value="HUMAN">HUMAN</option>
              <option value="EXTERNAL">EXTERNAL</option>
              <option value="MANUAL_MONITORING">MANUAL_MONITORING</option>
              <option value="NOT_OFFERED">NOT_OFFERED</option>
              <option value="DEFINITION">DEFINITION</option>
            </select>
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.l1CitationLabel}</span>
            <input className="form-control" value={citation} onChange={(e) => setCitation(e.target.value)} required />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govPolicyTitleLabel}</span>
            <input className="form-control" value={title} onChange={(e) => setTitle(e.target.value)} required />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govSummaryNotesLabel}</span>
            <input className="form-control" value={paraphrase} onChange={(e) => setParaphrase(e.target.value)} required minLength={5} />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.l1SourceArtifactLabel}</span>
            <select className="form-control" value={sourceArtifactId} onChange={(e) => setSourceArtifactId(e.target.value)}>
              <option value="">{copy.customerNone}</option>
              {verifiedSources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.sourceCode} · rev {s.revision} · {s.reviewState}
                </option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.wp29SourceCodeCol}</span>
            <input className="form-control" value={sourceCode} onChange={(e) => setSourceCode(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.l1SourcePageLabel}</span>
            <input className="form-control" value={sourcePage} onChange={(e) => setSourcePage(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodFromLabel}</span>
            <input type="date" className="form-control" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodToLabel}</span>
            <input type="date" className="form-control" value={effectiveTo} onChange={(e) => setEffectiveTo(e.target.value)} />
          </label>
          <label className="workspace-field">
            <span>{copy.l1HandlerKeyLabel}</span>
            <input className="form-control" value={handlerKey} onChange={(e) => setHandlerKey(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.l1HandlerVersionLabel}</span>
            <input className="form-control" value={handlerVersion} onChange={(e) => setHandlerVersion(e.target.value)} required />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.l1CommandsLabel}</span>
            <input className="form-control" value={commandsCsv} onChange={(e) => setCommandsCsv(e.target.value)} required />
          </label>
          <div className="workspace-field workspace-field--full">
            <span>{copy.l1CohortsLabel}</span>
            <div className="ph1-action-row">
              {ALL_COHORTS.map((cohort) => (
                <label key={cohort} className="ph1-action-row">
                  <input
                    type="checkbox"
                    checked={selectedCohorts.includes(cohort)}
                    onChange={(e) =>
                      setSelectedCohorts((prev) =>
                        e.target.checked ? [...prev, cohort] : prev.filter((c) => c !== cohort),
                      )
                    }
                  />
                  <span>{cohort}</span>
                </label>
              ))}
            </div>
          </div>
          <label className="workspace-field workspace-field--full">
            <span>{copy.l1ParametersJsonLabel}</span>
            <textarea className="form-control" rows={4} value={parametersText} onChange={(e) => setParametersText(e.target.value)} required />
          </label>
          <div className="workspace-form-actions">
            <ActionButton type="button" variant="secondary" size="sm" onClick={() => { setModalNotice(undefined); setProposeOpen(false); }}>
              {copy.customerCloseBtn}
            </ActionButton>
            <ActionButton type="submit" variant="primary-pill" size="sm" icon="save" disabled={busy}>
              {copy.l1ProposeClauseBtn}
            </ActionButton>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={Boolean(reviewTarget)}
        onClose={() => { setModalNotice(undefined); setReviewTarget(null); }}
        title={reviewTarget ? `${copy.l1ReviewClauseBtn} · ${reviewTarget.clauseCode} v${reviewTarget.revision}` : copy.l1ReviewClauseBtn}
        subtitle={reviewTarget?.citation}
        icon="fact_check"
        size="md"
        closeLabel={copy.customerCloseBtn}
      >
        {reviewTarget && (
          <form className="workspace-form-grid" onSubmit={handleReviewSubmit}>
            {modalNotice && (
              <div className="workspace-field workspace-field--full">
                <InlineNotice tone="danger" message={modalNotice} onDismiss={() => setModalNotice(undefined)} dismissLabel={copy.customerCloseBtn} />
              </div>
            )}
            <label className="workspace-field workspace-field--full">
              <span>{copy.govDecisionLabel}</span>
              <select
                className="form-control"
                value={reviewStatus}
                onChange={(e) => setReviewStatus(e.target.value as 'PROFESSIONALLY_REVIEWED' | 'SIMULATION_REVIEWED' | 'REJECTED')}
              >
                <option value="PROFESSIONALLY_REVIEWED">PROFESSIONALLY_REVIEWED</option>
                <option value="SIMULATION_REVIEWED">SIMULATION_REVIEWED</option>
                <option value="REJECTED">REJECTED</option>
              </select>
            </label>
            <div className="workspace-form-actions">
              <ActionButton type="button" variant="secondary" size="sm" onClick={() => { setModalNotice(undefined); setReviewTarget(null); }}>
                {copy.customerCloseBtn}
              </ActionButton>
              <ActionButton type="submit" variant="primary-pill" size="sm" icon="verified_user" disabled={busy}>
                {copy.l1ReviewClauseBtn}
              </ActionButton>
            </div>
          </form>
        )}
      </ModalDialog>

      <ModalDialog
        open={bundleOpen}
        onClose={() => { setModalNotice(undefined); setBundleOpen(false); }}
        title={copy.l1PublishBundleBtn}
        subtitle={copy.l1PanelSubtitle}
        icon="publish"
        size="lg"
        closeLabel={copy.customerCloseBtn}
      >
        <form className="nidhi-compact-form-grid nidhi-compact-form-grid--2" onSubmit={handlePublishBundleSubmit}>
          {modalNotice && (
            <div className="workspace-field workspace-field--full">
              <InlineNotice tone="danger" message={modalNotice} onDismiss={() => setModalNotice(undefined)} dismissLabel={copy.customerCloseBtn} />
            </div>
          )}
          <label className="workspace-field">
            <span>{copy.l1BundleCodeLabel}</span>
            <input className="form-control" value={bundleCode} onChange={(e) => setBundleCode(e.target.value)} required placeholder="NIDHI-RULES-2014-PROF-V1" />
          </label>
          <label className="workspace-field">
            <span>{copy.l1LegalRegimeLabel}</span>
            <input className="form-control" value={legalRegime} onChange={(e) => setLegalRegime(e.target.value)} required />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govPolicyTitleLabel}</span>
            <input className="form-control" value={bundleTitle} onChange={(e) => setBundleTitle(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.l1PublishModeLabel}</span>
            <select
              className="form-control"
              value={publishMode}
              onChange={(e) => {
                setPublishMode(e.target.value as 'PUBLISHED_PROFESSIONAL' | 'PUBLISHED_SANDBOX');
                setBundleClauseIds([]);
              }}
            >
              <option value="PUBLISHED_PROFESSIONAL">PUBLISHED_PROFESSIONAL</option>
              <option value="PUBLISHED_SANDBOX">PUBLISHED_SANDBOX</option>
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodFromLabel}</span>
            <input type="date" className="form-control" value={bundleFrom} onChange={(e) => setBundleFrom(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodToLabel}</span>
            <input type="date" className="form-control" value={bundleTo} onChange={(e) => setBundleTo(e.target.value)} />
          </label>
          <div className="workspace-field workspace-field--full">
            <span>{copy.l1SelectClausesLabel} ({bundleClauseIds.length})</span>
            {reviewableForBundle.length === 0 ? (
              <p className="workspace-cell-secondary">{copy.l1NoClausesDesc}</p>
            ) : (
              <div className="workspace-stack">
                {reviewableForBundle.map((clause) => (
                  <label key={clause.id} className="ph1-action-row">
                    <input
                      type="checkbox"
                      checked={bundleClauseIds.includes(clause.id)}
                      onChange={(e) =>
                        setBundleClauseIds((prev) =>
                          e.target.checked ? [...prev, clause.id] : prev.filter((id) => id !== clause.id),
                        )
                      }
                    />
                    <span>
                      <strong>{clause.clauseCode} · v{clause.revision}</strong> ({clause.reviewStatus})
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="workspace-form-actions">
            <ActionButton type="button" variant="secondary" size="sm" onClick={() => { setModalNotice(undefined); setBundleOpen(false); }}>
              {copy.customerCloseBtn}
            </ActionButton>
            <ActionButton type="submit" variant="primary-pill" size="sm" icon="publish" disabled={busy}>
              {copy.l1PublishBundleBtn}
            </ActionButton>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
