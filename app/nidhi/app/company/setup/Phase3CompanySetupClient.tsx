'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  ActionButton,
  ActionLink,
  DashboardIllustration,
  DataTable,
  InlineNotice,
  ModalDialog,
  PageHeader,
  PanelCard,
  ProgressCircle,
  SetupStepBoard,
  StatusBadge,
  StepTimeline,
  type DataColumn,
  type SetupStepBoardItem,
  type SetupStepState,
  type StepTimelineItem,
} from '@/components/nidhi/ui';
import {
  NIDHI_CUSTOMER_COMPANY_SETUP_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_PHASE3_API_PATH,
} from '@/lib/nidhi/edition';
import type { Phase3Copy, Phase3OverviewData, Phase3PostFn } from './phase3Types';
import Phase3SectionLimits from './Phase3SectionLimits';
import Phase3SectionTax from './Phase3SectionTax';
import Phase3SectionClosureDisclosures from './Phase3SectionClosureDisclosures';

type Phase3Tab = 'overview' | 'tasks' | 'limits' | 'tax' | 'closure' | 'disclosures';
type Phase3WizardStep = 'limits' | 'tax' | 'closure' | 'disclosures' | 'tasks';

const WIZARD_STEPS: readonly Phase3WizardStep[] = ['limits', 'tax', 'closure', 'disclosures', 'tasks'];

function normalizeTab(raw?: string | null): Phase3Tab {
  if (raw === 'tasks' || raw === 'limits' || raw === 'tax' || raw === 'closure' || raw === 'disclosures') return raw;
  return 'overview';
}

function defaultScreenForTab(tab: Phase3Tab): string {
  switch (tab) {
    case 'overview': return 'P3-S01';
    case 'tasks': return 'P3-S02';
    case 'limits': return 'P3-S03';
    case 'tax': return 'P3-S07';
    case 'closure': return 'P3-S11';
    case 'disclosures': return 'P3-S15';
  }
}

function stepIcon(step: Phase3WizardStep): string {
  switch (step) {
    case 'limits': return 'tune';
    case 'tax': return 'receipt_long';
    case 'closure': return 'event_busy';
    case 'disclosures': return 'description';
    case 'tasks': return 'fact_check';
  }
}

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  const s = status.toUpperCase();
  if (
    s === 'READY' ||
    s === 'PASS' ||
    s === 'EFFECTIVE' ||
    s === 'APPROVED' ||
    s === 'ACTIVE' ||
    s === 'COMPLIANT' ||
    s === 'READY_FOR_PHASE_4'
  ) return 'success';
  if (s === 'HELD' || s === 'FAIL' || s === 'REJECTED' || s === 'NOT_AUTHORIZED') return 'danger';
  if (s === 'AWAITING_REVIEW' || s === 'SUBMITTED' || s === 'PENDING') return 'info';
  return 'warning';
}

function isReadyStatus(status: string): boolean {
  const s = status.toUpperCase();
  return (
    s === 'READY' ||
    s === 'PASS' ||
    s === 'EFFECTIVE' ||
    s === 'APPROVED' ||
    s === 'ACTIVE' ||
    s === 'READY_FOR_NEXT_PHASE' ||
    s === 'READY_FOR_PHASE_4'
  );
}

export default function Phase3CompanySetupClient({
  copy,
  activeBranchId,
  scopeQuery,
  initialData,
  initialTab,
  initialScreen,
}: {
  copy: Phase3Copy;
  activeBranchId: string;
  scopeQuery: string;
  initialData: Phase3OverviewData;
  initialTab?: string | null;
  initialScreen?: string | null;
}) {
  const router = useRouter();
  const [data, setData] = useState<Phase3OverviewData>(initialData);
  const startTab = normalizeTab(initialTab);
  const startScreen = initialScreen?.trim() || defaultScreenForTab(startTab);
  const urlKey = `${startTab}|${startScreen}`;
  const [lastUrlKey, setLastUrlKey] = useState<string>(urlKey);
  const [activeTab, setActiveTab] = useState<Phase3Tab>(startTab);
  const [activeScreen, setActiveScreen] = useState<string>(startScreen);
  const [wizardOpen, setWizardOpen] = useState<boolean>(startTab !== 'overview');
  if (urlKey !== lastUrlKey) {
    setLastUrlKey(urlKey);
    setActiveTab(startTab);
    setActiveScreen(startScreen);
    setWizardOpen(startTab !== 'overview');
  }
  const [asOfInput, setAsOfInput] = useState<string>(initialData.businessDateIso);
  const [taskFilter, setTaskFilter] = useState<'ALL' | 'AWAITING_REVIEW' | 'RETURNED' | 'APPROVED_FUTURE' | 'EFFECTIVE' | 'HISTORY'>('ALL');
  const [migrationRef, setMigrationRef] = useState('p3-legacy-crosswalk-01');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  const { actor, readiness, tasks, upstream, handoffManifest, migrationBatches } = data;

  const cleanScope = scopeQuery ? scopeQuery.replace(/^\?/, '') : '';
  const buildHref = (path: string, extra?: Record<string, string>) => {
    const params = new URLSearchParams(cleanScope);
    if (extra) {
      for (const [k, v] of Object.entries(extra)) params.set(k, v);
    }
    const qs = params.toString();
    return qs ? `${path}?${qs}` : path;
  };

  function switchTab(tab: Phase3Tab, screenId?: string, openPopup = true) {
    const nextScreen = screenId ?? defaultScreenForTab(tab);
    setActiveTab(tab);
    setActiveScreen(nextScreen);
    if (tab === 'overview') {
      setWizardOpen(false);
    } else if (openPopup) {
      setWizardOpen(true);
    }
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('phase', '3');
      url.searchParams.set('tab', tab);
      url.searchParams.set('screen', nextScreen);
      window.history.replaceState(null, '', url.pathname + url.search);
    }
  }

  function closeWizardToOverview() {
    setWizardOpen(false);
    setActiveTab('overview');
    setActiveScreen('P3-S01');
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('phase', '3');
      url.searchParams.set('tab', 'overview');
      url.searchParams.set('screen', 'P3-S01');
      window.history.replaceState(null, '', url.pathname + url.search);
    }
  }

  async function reloadOverview(targetAsOf?: string) {
    const query = new URLSearchParams({ asOfDate: targetAsOf ?? asOfInput });
    const res = await fetch(`${NIDHI_CUSTOMER_PHASE3_API_PATH}?${query.toString()}`, {
      cache: 'no-store',
      headers: { 'x-branch-id': activeBranchId },
    });
    const body = (await res.json().catch(() => null)) as { data?: Phase3OverviewData | null; error?: string | null } | null;
    if (res.ok && !body?.error && body?.data) setData(body.data);
  }

  const postPhase3: Phase3PostFn = async (payload, onSuccess) => {
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await fetch(NIDHI_CUSTOMER_PHASE3_API_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-branch-id': activeBranchId },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as { data?: unknown; error?: string | null } | null;
      if (!res.ok || body?.error) {
        setErrorMsg(body?.error ?? 'NIDHI_PHASE3_ACTION_FAILED');
        return;
      }
      await reloadOverview();
      onSuccess?.(body?.data);
      setStatusMsg(copy.ph2ActionSavedMsg);
      router.refresh();
    } catch {
      setErrorMsg('NIDHI_NETWORK_ERROR');
    } finally {
      setBusy(false);
    }
  };

  const pendingTaskCount = tasks.filter((t) => t.status === 'AWAITING_REVIEW').length;
  const filteredTasks = useMemo(() => {
    if (taskFilter === 'ALL') return tasks;
    return tasks.filter((t) => t.status === taskFilter);
  }, [tasks, taskFilter]);

  const totalCards = Math.max(1, readiness.cards.length);
  const doneCards = readiness.cards.filter((c) => isReadyStatus(c.status)).length;
  const progressPct = Math.round((doneCards / totalCards) * 100);
  const firstPendingCard = readiness.cards.find((c) => !isReadyStatus(c.status)) ?? null;
  const firstActionable: Phase3WizardStep = firstPendingCard ? firstPendingCard.sectionTab : 'tasks';
  const currentWizardTab: Phase3WizardStep = activeTab === 'overview' ? firstActionable : activeTab;
  const currentWizardIndex = WIZARD_STEPS.indexOf(currentWizardTab);

  function stepLabel(step: Phase3WizardStep): string {
    switch (step) {
      case 'limits': return copy.ph3TabLimits;
      case 'tax': return copy.ph3TabTax;
      case 'closure': return copy.ph3TabClosure;
      case 'disclosures': return copy.ph3TabDisclosures;
      case 'tasks': return `${copy.ph3TabTasks} (${pendingTaskCount})`;
    }
  }

  function stepSrPrefix(step: Phase3WizardStep): string {
    switch (step) {
      case 'limits': return 'P3-S03';
      case 'tax': return 'P3-S07';
      case 'closure': return 'P3-S11';
      case 'disclosures': return 'P3-S15';
      case 'tasks': return 'P3-S02';
    }
  }

  const timelineSteps: StepTimelineItem[] = WIZARD_STEPS.map((id) => {
    const match = readiness.cards.find((c) => c.sectionTab === id);
    const done = id === 'tasks' ? doneCards === readiness.cards.length && pendingTaskCount === 0 : match ? isReadyStatus(match.status) : false;
    const isFail = match ? match.status === 'HELD' || match.status === 'FAIL' : false;
    const isActive = activeTab === 'overview' ? id === firstActionable : activeTab === id;
    return {
      id,
      label: stepLabel(id),
      icon: stepIcon(id),
      srOnlyPrefix: stepSrPrefix(id),
      status: done ? 'done' : isFail ? 'attention' : isActive ? 'active' : 'pending',
      done,
      active: isActive,
      testId: `phase3-tab-${id}`,
      onSelect: () => switchTab(id),
    };
  });

  const boardItems: SetupStepBoardItem[] = [
    ...readiness.cards.map((card, idx): SetupStepBoardItem => {
      const done = isReadyStatus(card.status);
      const isFail = card.status === 'HELD' || card.status === 'FAIL';
      const isCurrent = !done && !isFail && firstPendingCard?.code === card.code;
      return {
        id: card.code,
        stepNumber: idx + 1,
        icon: stepIcon(card.sectionTab),
        iconTone: done ? 'success' : isFail ? 'danger' : 'primary',
        title: copy[card.titleKey as keyof Phase3Copy] as string,
        description: [card.observed, card.blocker, card.rateSourceUnresolved && copy.ph3RateSourceUnresolved].filter(Boolean).join(' · '),
        meta: (
          <div className="nidhi-setup-meta-row">
            <StatusBadge status={card.status} tone={statusTone(card.status)} size="sm" />
            <StatusBadge status={card.responsibleRole} size="sm" />
            {card.effectiveDates && <span className="badge badge-neutral">{card.effectiveDates}</span>}
          </div>
        ),
        state: (done ? 'done' : isFail ? 'attention' : isCurrent ? 'active' : 'pending') as SetupStepState,
        statusLabel: done ? copy.ph1StateCompleted : copy.ph1StateUpNext,
        actionLabel: done ? copy.ph1StateViewDetails : copy.ph1StateConfigureNow,
        actionIcon: stepIcon(card.sectionTab),
        testId: `p3-card-${card.code}`,
        onAction: () => switchTab(card.sectionTab, card.screenId),
      };
    }),
    {
      id: 'tasks',
      stepNumber: readiness.cards.length + 1,
      icon: stepIcon('tasks'),
      iconTone: pendingTaskCount > 0 ? 'info' : 'neutral',
      title: copy.ph3TabTasks,
      description: `${pendingTaskCount} awaiting review · ${tasks.length} total tasks`,
      state: (doneCards === readiness.cards.length && pendingTaskCount === 0 ? 'done' : firstActionable === 'tasks' ? 'active' : 'pending') as SetupStepState,
      statusLabel: pendingTaskCount > 0 ? copy.ph1StateReviewNow : copy.ph1StateUpNext,
      actionLabel: copy.ph1StateViewDetails,
      actionIcon: 'fact_check',
      testId: 'phase3-card-tasks',
      onAction: () => switchTab('tasks', 'P3-S02'),
    },
  ];

  const taskColumns: DataColumn<(typeof tasks)[number]>[] = [
    {
      key: 'title',
      label: 'Item & Revision',
      render: (t) => (
        <div>
          <strong>{t.title}</strong>
          <div className="ph1-muted-sm">{t.summary}</div>
          {t.returnReason && <div className="ph1-muted-sm">Return note: {t.returnReason}</div>}
        </div>
      ),
    },
    { key: 'dom', label: 'Module', render: (t) => t.domain },
    { key: 'eff', label: copy.customerPeriodFromLabel, render: (t) => t.effectiveAt ?? '-' },
    { key: 'st', label: copy.statusLabel, render: (t) => <StatusBadge status={t.status} /> },
    {
      key: 'act',
      label: copy.customerActionsCol,
      render: (t) => (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            const tab: Phase3Tab =
              t.domain === 'LIMITS'
                ? 'limits'
                : t.domain === 'TAX' || t.domain === 'EXEMPTION' || t.domain === 'REMITTANCE' || t.domain === 'ADJUSTMENT'
                  ? 'tax'
                  : t.domain === 'CLOSURE'
                    ? 'closure'
                    : 'disclosures';
            switchTab(tab, t.screenId);
          }}
        >
          <span className="sr-only">{`${t.screenId} `}</span>
          {copy.ph1OpenActionBtn}
        </button>
      ),
    },
  ];

  async function handleAsOfApply(e: FormEvent) {
    e.preventDefault();
    await reloadOverview(asOfInput);
  }

  function renderSummarySidebar(inModal: boolean) {
    return (
      <PanelCard
        variant="summary-cap"
        size="md"
        icon="verified"
        title={copy.ph1SummaryTitle}
        subtitle={`${doneCards} ${copy.ph1SummaryOfLabel} ${readiness.cards.length} ${copy.ph1SummaryStepsDoneSuffix}`}
      >
        <div className="nidhi-onboarding-sidebar-card">
          <div className="nidhi-onboarding-sidebar-card__hero">
            <ProgressCircle
              value={progressPct}
              label={`${doneCards} ${copy.ph1SummaryOfLabel} ${readiness.cards.length}`}
              sublabel={copy.ph1SummaryStepsDoneSuffix}
              size="lg"
              tone="primary"
            />
          </div>
          <ul className="nidhi-setup-checklist">
            {WIZARD_STEPS.map((id) => {
              const match = readiness.cards.find((c) => c.sectionTab === id);
              const isDone = id === 'tasks' ? doneCards === readiness.cards.length && pendingTaskCount === 0 : match ? isReadyStatus(match.status) : false;
              const isActive = activeTab === id || (activeTab === 'overview' && id === firstActionable);
              return (
                <li key={id}>
                  <button
                    type="button"
                    className={`nidhi-setup-checklist__btn ${isDone ? 'is-done' : ''} ${isActive ? 'is-active' : ''}`.trim()}
                    onClick={() => switchTab(id)}
                  >
                    <span className="material-icons-outlined" aria-hidden="true">
                      {isDone ? 'check_circle' : isActive ? 'radio_button_checked' : 'radio_button_unchecked'}
                    </span>
                    <span>{stepLabel(id)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="nidhi-onboarding-help-box">
            <div className="nidhi-onboarding-help-box__head">
              <span className="material-icons-outlined" aria-hidden="true">support_agent</span>
              <span>{copy.ph1NeedHelpTitle}</span>
            </div>
            <p>{copy.ph1NeedHelpBody}</p>
            <ActionButton
              type="button"
              variant="outline-pill"
              size="sm"
              icon={inModal ? 'close' : 'auto_awesome'}
              onClick={() => (inModal ? closeWizardToOverview() : switchTab(firstActionable))}
            >
              {inModal ? copy.ph1CloseWizardBtn : copy.ph1OpenWizardBtn}
            </ActionButton>
          </div>
        </div>
      </PanelCard>
    );
  }

  function renderActiveSectionBody(tab: Phase3WizardStep) {
    if (tab === 'tasks') {
      return (
        <div className="workspace-stack" data-testid="screen-p3-s02">
          <section className="card workspace-panel">
            <div className="ph1-card-head">
              <h3>{copy.ph3InboxTitle}</h3>
              <div className="ph1-action-row">
                {(['ALL', 'AWAITING_REVIEW', 'RETURNED', 'APPROVED_FUTURE', 'EFFECTIVE', 'HISTORY'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={taskFilter === f ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                    onClick={() => setTaskFilter(f)}
                  >
                    {f} ({f === 'ALL' ? tasks.length : tasks.filter((t) => t.status === f).length})
                  </button>
                ))}
              </div>
            </div>
            <div className="nidhi-table-scroll">
              <DataTable copy={copy} columns={taskColumns} rows={filteredTasks} rowKey={(t) => t.id} emptyTitle={copy.noPolicyVersions} emptyDescription="Tasks appear here." />
            </div>
          </section>

          <section className="card workspace-panel">
            <h3>Non-Destructive Legacy Policy Reference Migration</h3>
            <div className="workspace-form-grid">
              <label className="workspace-field">
                <span>Migration Batch Ref</span>
                <input className="form-control" value={migrationRef} onChange={(e) => setMigrationRef(e.target.value)} />
              </label>
              <div className="workspace-form-actions">
                {actor.reviewerRole === 'maker' && (
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void postPhase3({ action: 'runLegacyMigration', payload: { batchRef: migrationRef.trim(), mode: 'DRY_RUN' } })}>
                    Dry-Run Migration Crosswalk
                  </button>
                )}
                {actor.reviewerRole === 'checker' && (
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void postPhase3({ action: 'runLegacyMigration', payload: { batchRef: migrationRef.trim(), mode: 'APPLY' } })}>
                    Approve &amp; Record Migration
                  </button>
                )}
              </div>
            </div>
            {migrationBatches.length > 0 && (
              <pre className="ph1-code-pre nidhi-p3-pre">
                {JSON.stringify(migrationBatches[0], null, 2)}
              </pre>
            )}
          </section>

          <section className="card workspace-panel">
            <h3>Product Scheme Handoff Manifest</h3>
            <pre className="ph1-code-pre">{JSON.stringify(handoffManifest, null, 2)}</pre>
          </section>
        </div>
      );
    }
    if (tab === 'limits') return <Phase3SectionLimits copy={copy} data={data} busy={busy} postPhase3={postPhase3} />;
    if (tab === 'tax') return <Phase3SectionTax copy={copy} data={data} busy={busy} postPhase3={postPhase3} />;
    if (tab === 'closure') return <Phase3SectionClosureDisclosures copy={copy} data={data} scopeQuery={scopeQuery} busy={busy} postPhase3={postPhase3} mode="closure" />;
    return <Phase3SectionClosureDisclosures copy={copy} data={data} scopeQuery={scopeQuery} busy={busy} postPhase3={postPhase3} mode="disclosures" />;
  }

  return (
    <div className="nidhi-setup-shell" data-phase3-hydrated={hydrated ? '1' : undefined}>
      <PageHeader
        as="h2"
        variant="hero"
        size="sm"
        title={copy.ph3WorkspaceTitle}
        subtitle={copy.ph3WorkspaceSubtitle}
        leading={<DashboardIllustration variant="ledger-pulse" size="sm" />}
        actions={(
          <div className="ph1-action-row nidhi-setup-hero-actions">
            <ActionButton type="button" variant="primary-pill" size="sm" icon="auto_awesome" onClick={() => switchTab(firstActionable)}>
              {copy.ph1OpenWizardBtn}
            </ActionButton>
            <ActionLink href={buildHref(NIDHI_CUSTOMER_COMPANY_SETUP_PATH, { phase: '2' })} variant="outline-pill" size="sm" testId="switch-to-phase2-from-p3">
              {copy.ph2PhaseSwitch2}
            </ActionLink>
            <ActionLink href={buildHref(NIDHI_CUSTOMER_COMPANY_SETUP_PATH, { phase: '4' })} variant="outline-pill" size="sm">
              {copy.ph4PhaseSwitch4}
            </ActionLink>
            <ActionLink href={buildHref(NIDHI_CUSTOMER_DEPOSITS_PATH)} variant="outline-pill" size="sm">
              {copy.customerNavDeposits}
            </ActionLink>
          </div>
        )}
      />

      <section className="nidhi-setup-case-strip" data-testid="phase3-case-header">
        <div className="nidhi-setup-case-strip__row">
          <div className="nidhi-setup-case-strip__badges">
            <strong className="nidhi-setup-case-strip__name">{copy.ph3CaseHeaderTitle}</strong>
            <StatusBadge status="SANDBOX" label="SANDBOX" tone="warning" size="sm" />
            <StatusBadge status="SANDBOX" label="SANDBOX" tone="info" size="sm" />
            <StatusBadge status={readiness.overallReadiness} tone={statusTone(readiness.overallReadiness)} size="sm" />
            <span className="badge badge-neutral">{`NOF: INR ${upstream.auditedNof ?? 'Missing'} · Rule 14: ${upstream.rule14Status}`}</span>
            {actor.isReadOnlyViewer && <StatusBadge status="READ_ONLY" tone="warning" label={copy.ph2ReadOnlyNotice} size="sm" />}
          </div>
          <form className="nidhi-setup-asof-form" onSubmit={handleAsOfApply}>
            <label htmlFor="ph3-as-of-date">{copy.ph1AsOfDateLabel}</label>
            <div className="nidhi-setup-asof-form__controls">
              <input id="ph3-as-of-date" type="date" className="form-control" value={asOfInput} onChange={(e) => setAsOfInput(e.target.value)} />
              <button type="submit" className="btn btn-secondary btn-sm" disabled={busy}>{copy.ph1ApplyAsOfBtn}</button>
            </div>
          </form>
        </div>
      </section>

      {errorMsg && <InlineNotice tone="danger" message={errorMsg} />}
      {statusMsg && <InlineNotice tone="success" message={statusMsg} />}

      <StepTimeline
        variant="theme-band"
        size="sm"
        tone="primary"
        ariaLabel={copy.ph3WorkspaceTitle}
        steps={timelineSteps}
      />

      <div className="nidhi-setup-step-bar">
        <p className="nidhi-setup-overview-tip">{copy.ph1StepTipOverview}</p>
        <ActionButton type="button" variant="outline-pill" size="sm" icon="auto_awesome" testId="phase3-tab-overview" onClick={() => switchTab(firstActionable)}>
          {copy.ph1OpenWizardBtn}
        </ActionButton>
      </div>

      <section className="nidhi-setup-layout" data-testid="screen-p3-s01">
        <SetupStepBoard
          variant="guided-cards"
          size="md"
          ariaLabel={copy.ph3WorkspaceTitle}
          items={boardItems}
        />
        {renderSummarySidebar(false)}
      </section>

      <PanelCard variant="tip-wave" size="sm" icon="lightbulb" iconTone="warning" title={copy.ph1QuickTipsTitle}>
        <p className="nidhi-setup-overview-tip">{copy.ph1QuickTipsBody}</p>
      </PanelCard>

      <ModalDialog
        open={wizardOpen}
        onClose={closeWizardToOverview}
        variant="wizard"
        size="lg"
        icon="tune"
        title={copy.ph3WizardPopupTitle}
        subtitle={copy.ph3WizardPopupSubtitle}
        closeLabel={copy.ph1CloseWizardBtn}
        footer={(
          <div className="nidhi-setup-wizard-footer">
            <span className="nidhi-modal__subtitle">
              {`${copy.uiStepLabel} ${Math.max(1, currentWizardIndex + 1)} ${copy.uiOf} ${WIZARD_STEPS.length} · ${doneCards} / ${readiness.cards.length} · ${progressPct}% · ${activeScreen}`}
            </span>
            <div className="nidhi-setup-wizard-nav">
              <ActionButton
                type="button"
                variant="outline-pill"
                size="sm"
                icon="arrow_back"
                disabled={currentWizardIndex <= 0}
                onClick={() => switchTab(WIZARD_STEPS[Math.max(0, currentWizardIndex - 1)])}
              >
                {copy.ph1PrevStepBtn}
              </ActionButton>
              {currentWizardIndex < WIZARD_STEPS.length - 1 ? (
                <ActionButton
                  type="button"
                  variant="primary-pill"
                  size="sm"
                  icon="arrow_forward"
                  onClick={() => switchTab(WIZARD_STEPS[Math.min(WIZARD_STEPS.length - 1, currentWizardIndex + 1)])}
                >
                  {copy.ph1NextStepBtn}
                </ActionButton>
              ) : (
                <ActionLink href={buildHref(NIDHI_CUSTOMER_COMPANY_SETUP_PATH, { phase: '4' })} variant="primary-pill" size="sm" icon="arrow_forward">
                  {copy.ph4PhaseSwitch4}
                </ActionLink>
              )}
              <ActionButton type="button" variant="ghost" size="sm" onClick={closeWizardToOverview}>
                {copy.ph1CloseWizardBtn}
              </ActionButton>
            </div>
          </div>
        )}
      >
        <StepTimeline
          variant="theme-band"
          size="sm"
          tone="primary"
          ariaLabel={copy.ph3WizardPopupTitle}
          steps={timelineSteps}
        />
        <div className="nidhi-setup-wizard-full">
          <PanelCard variant="elevated" size="lg" icon={stepIcon(currentWizardTab)} iconTone="primary" title={stepLabel(currentWizardTab)}>
            <div className="workspace-stack">
              {renderActiveSectionBody(currentWizardTab)}
            </div>
          </PanelCard>
        </div>
      </ModalDialog>
    </div>
  );
}
