'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ProgressCircle } from './ProgressCircle';
import { StatusBadge, type StatusTone } from './StatusBadge';
import type { UiSize, UiTone } from './uiTypes';

const subscribeNoop = () => () => {};

export type GuidedTourVariant = 'docked' | 'roadmap' | 'resume-pill';

export type GuidedTourStepView = {
  id: string;
  order: number;
  stageId: string;
  icon: string;
  title: string;
  body: string;
  actionHint: string;
  roleTip: string;
  statusLabel: string;
  statusTone: StatusTone;
  statusKey: 'completed' | 'action_required' | 'waiting_review' | 'pending' | 'info';
  visited: boolean;
  observedSummary?: string | null;
  current: boolean;
  whereToGo: string;
  stepLines: readonly string[];
  onError: string;
  howToFinish: string;
  issues?: readonly string[];
};

export type GuidedTourStageView = {
  id: string;
  phaseLabel: string;
  icon: string;
  title: string;
  completedCount: number;
  totalRequired: number;
  totalSteps: number;
};

export type GuidedTourLabels = {
  stepWord: string;
  ofWord: string;
  whatToDoLabel: string;
  roleLabel: string;
  observedLabel: string;
  visitedTag: string;
  roadmapBtn: string;
  minimizeBtn: string;
  closeBtn: string;
  prevBtn: string;
  nextBtn: string;
  finishBtn: string;
  jumpBtn: string;
  continueBtn: string;
  restartBtn: string;
  refreshBtn: string;
  roadmapTitle: string;
  roadmapSubtitle: string;
  overallProgressLabel: string;
  allStagesFilter: string;
  noAnchorNote: string;
  resumeLabel: string;
  filterCompleted: string;
  filterPending: string;
  scopeMyRole: string;
  scopeAllSteps: string;
  whereToGoLabel: string;
  stepByStepLabel: string;
  onErrorLabel: string;
  howToFinishLabel: string;
  guideSummaryLabel: string;
  tabSummary: string;
  tabSteps: string;
  tabErrorsFinish: string;
  openScreenBtn: string;
  wrongScreenNote: string;
};

function statusIconName(status: GuidedTourStepView['statusKey']): string {
  switch (status) {
    case 'completed':
      return 'check_circle';
    case 'action_required':
      return 'error_outline';
    case 'waiting_review':
      return 'hourglass_top';
    case 'info':
      return 'info';
    default:
      return 'radio_button_unchecked';
  }
}

/**
 * Multi-variant, portal-rendered interactive guided tour primitive (`UI-3..6`).
 * Supports `docked` (non-blocking coachmark), `roadmap` (full multi-stage drawer/dialog),
 * and `resume-pill` (minimized toolbar launcher). Zero inline styles.
 */
export function GuidedTour({
  open,
  variant = 'docked',
  resumeTarget,
  size = 'md',
  tone = 'primary',
  step,
  stepIndex,
  totalSteps,
  stages,
  allSteps,
  selectedStageId,
  onSelectStage,
  statusFilter = 'all',
  onSelectStatusFilter,
  roleScope = 'role',
  onSelectRoleScope,
  overallCompleted,
  overallRequired,
  anchorFound,
  onExpectedRoute = true,
  onJumpToCurrent,
  roleBadgeLabel,
  busy = false,
  labels,
  onPrev,
  onNext,
  onFinish,
  onJump,
  onContinueNextPending,
  onOpenRoadmap,
  onCloseRoadmap,
  onMinimize,
  onExpand,
  onClose,
  onRestart,
  onRefresh,
  headerExtra,
}: {
  open: boolean;
  variant?: GuidedTourVariant;
  resumeTarget?: HTMLElement | null;
  size?: UiSize;
  tone?: UiTone;
  step: GuidedTourStepView | null;
  stepIndex: number;
  totalSteps: number;
  stages: readonly GuidedTourStageView[];
  allSteps: readonly GuidedTourStepView[];
  selectedStageId: string;
  onSelectStage: (stageId: string) => void;
  statusFilter?: 'all' | 'completed' | 'pending';
  onSelectStatusFilter?: (filter: 'all' | 'completed' | 'pending') => void;
  roleScope?: 'role' | 'all';
  onSelectRoleScope?: (scope: 'role' | 'all') => void;
  overallCompleted: number | null;
  overallRequired: number | null;
  anchorFound: boolean;
  onExpectedRoute?: boolean;
  onJumpToCurrent?: () => void;
  roleBadgeLabel?: string;
  busy?: boolean;
  labels: GuidedTourLabels;
  onPrev: () => void;
  onNext: () => void;
  onFinish: () => void;
  onJump: (stepId: string) => void;
  onContinueNextPending: () => void;
  onOpenRoadmap: () => void;
  onCloseRoadmap: () => void;
  onMinimize: () => void;
  onExpand: () => void;
  onClose: () => void;
  onRestart: () => void;
  onRefresh: () => void;
  headerExtra?: ReactNode;
}) {
  const mounted = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [dockTab, setDockTab] = useState<'summary' | 'steps' | 'errors'>('summary');
  const [lastDockStepId, setLastDockStepId] = useState<string | null>(step?.id ?? null);
  if ((step?.id ?? null) !== lastDockStepId) {
    setLastDockStepId(step?.id ?? null);
    setDockTab('summary');
  }

  useEffect(() => {
    if (!open || variant !== 'roadmap') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRoadmap();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, variant, onCloseRoadmap]);

  useEffect(() => {
    if (!open || variant !== 'docked') return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      const inField = target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if (inField) return;
      if (event.key === 'Escape') onMinimize();
      if (event.altKey && event.key === 'ArrowRight' && stepIndex < totalSteps - 1) onNext();
      if (event.altKey && event.key === 'ArrowLeft' && stepIndex > 0) onPrev();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, variant, stepIndex, totalSteps, onMinimize, onNext, onPrev]);

  if (!mounted || !open) return null;

  const pct = overallCompleted !== null && overallRequired && overallRequired > 0
    ? Math.round((overallCompleted / overallRequired) * 100)
    : 0;
  const activeStage = step ? stages.find((s) => s.id === step.stageId) : null;
  const isLastStep = stepIndex >= totalSteps - 1;

  if (variant === 'resume-pill') {
    if (!resumeTarget) return null;
    const progress = `${labels.stepWord} ${Math.max(1, stepIndex + 1)}/${totalSteps}`;
    return createPortal(
      <div
        className={`nidhi-tour-pill nidhi-tour-pill--${size} nidhi-tour-tone--${tone}`}
        role="region"
        aria-label={labels.resumeLabel}
      >
        <button
          type="button"
          className="nidhi-tour-pill__main"
          onClick={onExpand}
          data-testid="tour-resume-pill"
          aria-label={`${labels.resumeLabel} · ${progress}`}
        >
          <span className="material-icons-outlined" aria-hidden="true">explore</span>
          <span className="nidhi-tour-trigger__label">{labels.resumeLabel}</span>
          <span className="nidhi-tour-trigger__count">{progress}</span>
        </button>
        <button
          type="button"
          className="nidhi-tour-icon-btn"
          onClick={onClose}
          aria-label={labels.closeBtn}
        >
          <span className="material-icons-outlined" aria-hidden="true">close</span>
        </button>
      </div>,
      resumeTarget,
    );
  }

  if (variant === 'roadmap') {
    const byStage = selectedStageId === 'all'
      ? allSteps
      : allSteps.filter((s) => s.stageId === selectedStageId);
    const filteredSteps = statusFilter === 'completed'
      ? byStage.filter((s) => s.statusKey === 'completed')
      : statusFilter === 'pending'
        ? byStage.filter((s) => s.statusKey !== 'completed' && s.statusKey !== 'info')
        : byStage;
    const completedTotal = allSteps.filter((s) => s.statusKey === 'completed').length;
    const pendingTotal = allSteps.filter((s) => s.statusKey !== 'completed' && s.statusKey !== 'info').length;

    return createPortal(
      <div className="nidhi-tour-backdrop" onClick={onCloseRoadmap}>
        <section
          role="dialog"
          aria-modal="true"
          aria-label={labels.roadmapTitle}
          className={`nidhi-tour-roadmap nidhi-tour-roadmap--${size} nidhi-tour-tone--${tone}`}
          data-testid="tour-roadmap-dialog"
          onClick={(e) => e.stopPropagation()}
        >
          <header className="nidhi-tour-roadmap__head">
            <div className="nidhi-tour-roadmap__head-main">
              <ProgressCircle
                value={pct}
                label={overallCompleted !== null && overallRequired !== null ? `${overallCompleted}/${overallRequired}` : `${totalSteps}`}
                sublabel={labels.overallProgressLabel}
                tone="primary"
                size="sm"
              />
              <div>
                <h2>
                  {labels.roadmapTitle}
                  {roleBadgeLabel && <span className="nidhi-tour-role-pill-head">{roleBadgeLabel}</span>}
                </h2>
                <p>{labels.roadmapSubtitle}</p>
              </div>
            </div>
            <div className="nidhi-tour-roadmap__head-actions">
              <button type="button" className="btn btn-outline btn-sm" onClick={onRefresh} disabled={busy}>
                <span className="material-icons-outlined" aria-hidden="true">refresh</span>
                <span>{labels.refreshBtn}</span>
              </button>
              <button type="button" className="btn btn-outline btn-sm" onClick={onRestart} disabled={busy}>
                <span className="material-icons-outlined" aria-hidden="true">restart_alt</span>
                <span>{labels.restartBtn}</span>
              </button>
              <button
                ref={closeRef}
                type="button"
                className="nidhi-tour-icon-btn nidhi-tour-icon-btn--light"
                onClick={onCloseRoadmap}
                aria-label={labels.closeBtn}
              >
                <span className="material-icons-outlined" aria-hidden="true">close</span>
              </button>
            </div>
          </header>

          <div className="nidhi-tour-stage-strip" role="tablist" aria-label={labels.roadmapTitle}>
            <button
              type="button"
              role="tab"
              aria-selected={selectedStageId === 'all'}
              className={`nidhi-tour-stage-chip ${selectedStageId === 'all' ? 'nidhi-tour-stage-chip--active' : ''}`}
              onClick={() => onSelectStage('all')}
            >
              {labels.allStagesFilter}
            </button>
            {stages.map((st) => (
              <button
                key={st.id}
                type="button"
                role="tab"
                aria-selected={selectedStageId === st.id}
                className={`nidhi-tour-stage-chip ${selectedStageId === st.id ? 'nidhi-tour-stage-chip--active' : ''}`}
                onClick={() => onSelectStage(st.id)}
              >
                <span className="material-icons-outlined" aria-hidden="true">{st.icon}</span>
                <span>{st.title}</span>
                {st.totalRequired > 0 && (
                  <span className="nidhi-tour-stage-chip__count">
                    {st.completedCount}/{st.totalRequired}
                  </span>
                )}
              </button>
            ))}
          </div>

          {(onSelectStatusFilter || onSelectRoleScope) && (
            <div className="nidhi-tour-filter-bar">
              {onSelectStatusFilter && (
                <div className="nidhi-tour-filter-group">
                  <button
                    type="button"
                    className={`nidhi-tour-filter-chip ${statusFilter === 'all' ? 'nidhi-tour-filter-chip--active' : ''}`}
                    onClick={() => onSelectStatusFilter('all')}
                  >
                    {labels.allStagesFilter} ({byStage.length})
                  </button>
                  <button
                    type="button"
                    className={`nidhi-tour-filter-chip ${statusFilter === 'completed' ? 'nidhi-tour-filter-chip--active' : ''}`}
                    onClick={() => onSelectStatusFilter('completed')}
                  >
                    {labels.filterCompleted} ({completedTotal})
                  </button>
                  <button
                    type="button"
                    className={`nidhi-tour-filter-chip ${statusFilter === 'pending' ? 'nidhi-tour-filter-chip--active' : ''}`}
                    onClick={() => onSelectStatusFilter('pending')}
                  >
                    {labels.filterPending} ({pendingTotal})
                  </button>
                </div>
              )}
              {onSelectRoleScope && (
                <div className="nidhi-tour-filter-group">
                  <button
                    type="button"
                    className={`nidhi-tour-filter-chip ${roleScope === 'role' ? 'nidhi-tour-filter-chip--active' : ''}`}
                    onClick={() => onSelectRoleScope('role')}
                  >
                    {labels.scopeMyRole}
                  </button>
                  <button
                    type="button"
                    className={`nidhi-tour-filter-chip ${roleScope === 'all' ? 'nidhi-tour-filter-chip--active' : ''}`}
                    onClick={() => onSelectRoleScope('all')}
                  >
                    {labels.scopeAllSteps}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="nidhi-tour-roadmap__list">
            {filteredSteps.map((item) => {
              const stageMeta = stages.find((s) => s.id === item.stageId);
              return (
                <article
                  key={item.id}
                  className={`nidhi-tour-row nidhi-tour-row--${item.statusKey} ${item.current ? 'nidhi-tour-row--current' : ''}`}
                >
                  <div className="nidhi-tour-row__icon" aria-hidden="true">
                    <span className="material-icons-outlined">{statusIconName(item.statusKey)}</span>
                  </div>
                  <div className="nidhi-tour-row__content">
                    <div className="nidhi-tour-row__meta">
                      <span className="nidhi-tour-meta-tag">
                        {stageMeta ? `${stageMeta.title}` : item.stageId}
                      </span>
                      <span className="nidhi-tour-meta-tag">
                        {labels.stepWord} {item.order}
                      </span>
                      <StatusBadge
                        status={item.statusKey}
                        tone={item.statusTone}
                        label={item.statusLabel}
                        size="sm"
                      />
                      {item.visited && (
                        <span className="nidhi-tour-visited-tag">{labels.visitedTag}</span>
                      )}
                    </div>
                    <h3>{item.title}</h3>
                    <p>{item.body}</p>
                    <div className="nidhi-tour-row__foot">
                      <span className="nidhi-tour-role-chip">
                        <span className="material-icons-outlined" aria-hidden="true">badge</span>
                        <span>{item.roleTip}</span>
                      </span>
                      {item.observedSummary && (
                        <span className="nidhi-tour-observed">
                          {labels.observedLabel}: <strong>{item.observedSummary}</strong>
                        </span>
                      )}
                    </div>
                    {item.issues && item.issues.length > 0 && item.statusKey !== 'completed' && item.statusKey !== 'info' && (
                      <div className="nidhi-tour-guide-card nidhi-tour-guide-card--error">
                        <strong><span className="material-icons-outlined" aria-hidden="true">error_outline</span>{labels.onErrorLabel}</strong>
                        <ul className="nidhi-tour-guide-list">
                          {item.issues.map((issue, i) => <li key={i}>{issue}</li>)}
                        </ul>
                      </div>
                    )}
                    <details className="nidhi-tour-details">
                      <summary>{labels.guideSummaryLabel}</summary>
                      <div className="nidhi-tour-guide-grid">
                        <div className="nidhi-tour-guide-card nidhi-tour-guide-card--where">
                          <strong><span className="material-icons-outlined" aria-hidden="true">navigation</span>{labels.whereToGoLabel}</strong>
                          <p>{item.whereToGo}</p>
                        </div>
                        <div className="nidhi-tour-guide-card nidhi-tour-guide-card--steps">
                          <strong><span className="material-icons-outlined" aria-hidden="true">format_list_numbered</span>{labels.stepByStepLabel}</strong>
                          <ol className="nidhi-tour-guide-list">
                            {item.stepLines.map((line, i) => <li key={i}>{line}</li>)}
                          </ol>
                        </div>
                        <div className="nidhi-tour-guide-card nidhi-tour-guide-card--error">
                          <strong><span className="material-icons-outlined" aria-hidden="true">warning_amber</span>{labels.onErrorLabel}</strong>
                          <p>{item.onError}</p>
                        </div>
                        <div className="nidhi-tour-guide-card nidhi-tour-guide-card--finish">
                          <strong><span className="material-icons-outlined" aria-hidden="true">task_alt</span>{labels.howToFinishLabel}</strong>
                          <p>{item.howToFinish}</p>
                        </div>
                      </div>
                    </details>
                  </div>
                  <div className="nidhi-tour-row__action">
                    <button
                      type="button"
                      className={`btn btn-sm ${item.current ? 'btn-primary' : 'btn-outline'}`}
                      onClick={() => onJump(item.id)}
                    >
                      <span>{labels.jumpBtn}</span>
                      <span className="material-icons-outlined" aria-hidden="true">arrow_forward</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          <footer className="nidhi-tour-roadmap__foot">
            <button type="button" className="btn btn-primary btn-sm" onClick={onContinueNextPending}>
              <span className="material-icons-outlined" aria-hidden="true">play_arrow</span>
              <span>{labels.continueBtn}</span>
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onCloseRoadmap}>
              {labels.closeBtn}
            </button>
          </footer>
        </section>
      </div>,
      document.body,
    );
  }

  if (!step) return null;

  return createPortal(
    <aside
      role="region"
      aria-label={`${labels.stepWord} ${stepIndex + 1} ${labels.ofWord} ${totalSteps}: ${step.title}`}
      className={`nidhi-tour-dock nidhi-tour-dock--${size} nidhi-tour-tone--${tone}`}
      data-testid="tour-docked-card"
    >
      <header className="nidhi-tour-dock__head">
        <div className="nidhi-tour-dock__stage">
          <span className="nidhi-tour-dock__icon" aria-hidden="true">
            <span className="material-icons-outlined">{step.icon}</span>
          </span>
          <div>
            <div className="nidhi-tour-dock__eyebrow">
              {roleBadgeLabel && <span className="nidhi-tour-role-pill-head">{roleBadgeLabel}</span>}
              <span>{activeStage?.title ?? ''}</span>
              <span aria-hidden="true">·</span>
              <span>
                {labels.stepWord} {stepIndex + 1} {labels.ofWord} {totalSteps}
              </span>
            </div>
            <h3 className="nidhi-tour-dock__title">{step.title}</h3>
          </div>
        </div>
        <div className="nidhi-tour-dock__head-actions">
          {headerExtra}
          <button
            type="button"
            className="nidhi-tour-icon-btn nidhi-tour-icon-btn--light"
            onClick={onOpenRoadmap}
            aria-label={labels.roadmapBtn}
            title={labels.roadmapBtn}
            data-testid="tour-open-roadmap-btn"
          >
            <span className="material-icons-outlined" aria-hidden="true">map</span>
          </button>
          <button
            type="button"
            className="nidhi-tour-icon-btn nidhi-tour-icon-btn--light"
            onClick={onMinimize}
            aria-label={labels.minimizeBtn}
            title={labels.minimizeBtn}
          >
            <span className="material-icons-outlined" aria-hidden="true">remove</span>
          </button>
          <button
            type="button"
            className="nidhi-tour-icon-btn nidhi-tour-icon-btn--light"
            onClick={onClose}
            aria-label={labels.closeBtn}
            title={labels.closeBtn}
            data-testid="tour-close-btn"
          >
            <span className="material-icons-outlined" aria-hidden="true">close</span>
          </button>
        </div>
      </header>

      <div className="nidhi-tour-dock__progress" aria-hidden="true">
        <progress className="nidhi-tour-progress-bar" value={pct} max={100} />
        <span className="nidhi-tour-dock__progress-meta">
          {overallCompleted !== null && overallRequired !== null ? `${overallCompleted}/${overallRequired} ${labels.overallProgressLabel}` : ''}
        </span>
      </div>

      <div className="nidhi-tour-dock-tabs" role="tablist" aria-label={step.title}>
        <button
          type="button"
          role="tab"
          aria-selected={dockTab === 'summary'}
          className={`nidhi-tour-dock-tab ${dockTab === 'summary' ? 'nidhi-tour-dock-tab--active' : ''}`}
          onClick={() => setDockTab('summary')}
        >
          {labels.tabSummary}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={dockTab === 'steps'}
          className={`nidhi-tour-dock-tab ${dockTab === 'steps' ? 'nidhi-tour-dock-tab--active' : ''}`}
          onClick={() => setDockTab('steps')}
        >
          {labels.tabSteps}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={dockTab === 'errors'}
          className={`nidhi-tour-dock-tab ${dockTab === 'errors' ? 'nidhi-tour-dock-tab--active' : ''}`}
          onClick={() => setDockTab('errors')}
        >
          {labels.tabErrorsFinish}
        </button>
      </div>

      <div className="nidhi-tour-dock__body">
        {dockTab === 'summary' && (
          <>
            <div className="nidhi-tour-dock__badges">
              <StatusBadge status={step.statusKey} tone={step.statusTone} label={step.statusLabel} size="sm" />
              <span className="nidhi-tour-role-chip">
                <span className="material-icons-outlined" aria-hidden="true">badge</span>
                <span>{labels.roleLabel}: {step.roleTip}</span>
              </span>
              {step.observedSummary && (
                <span className="nidhi-tour-observed">
                  {labels.observedLabel}: <strong>{step.observedSummary}</strong>
                </span>
              )}
            </div>

            <p className="nidhi-tour-dock__desc">{step.body}</p>

            {step.issues && step.issues.length > 0 && step.statusKey !== 'completed' && step.statusKey !== 'info' && (
              <div className="nidhi-tour-guide-card nidhi-tour-guide-card--error">
                <strong><span className="material-icons-outlined" aria-hidden="true">error_outline</span>{labels.onErrorLabel}</strong>
                <ul className="nidhi-tour-guide-list">
                  {step.issues.map((issue, i) => <li key={i}>{issue}</li>)}
                </ul>
              </div>
            )}

            <div className="nidhi-tour-dock__action-box">
              <span className="material-icons-outlined" aria-hidden="true">lightbulb</span>
              <div>
                <strong>{labels.whatToDoLabel}</strong>
                <p>{step.actionHint}</p>
                {!onExpectedRoute ? (
                  <div className="nidhi-tour-wrong-screen">
                    <small>{labels.wrongScreenNote}</small>
                    {onJumpToCurrent && (
                      <button type="button" className="btn btn-primary btn-sm" onClick={onJumpToCurrent}>
                        <span>{labels.openScreenBtn}</span>
                        <span className="material-icons-outlined" aria-hidden="true">open_in_new</span>
                      </button>
                    )}
                  </div>
                ) : (
                  !anchorFound && <small>{labels.noAnchorNote}</small>
                )}
              </div>
            </div>
          </>
        )}

        {dockTab === 'steps' && (
          <div className="nidhi-tour-guide-grid">
            <div className="nidhi-tour-guide-card nidhi-tour-guide-card--where">
              <strong><span className="material-icons-outlined" aria-hidden="true">navigation</span>{labels.whereToGoLabel}</strong>
              <p>{step.whereToGo}</p>
            </div>
            <div className="nidhi-tour-guide-card nidhi-tour-guide-card--steps">
              <strong><span className="material-icons-outlined" aria-hidden="true">format_list_numbered</span>{labels.stepByStepLabel}</strong>
              <ol className="nidhi-tour-guide-list">
                {step.stepLines.map((line, i) => <li key={i}>{line}</li>)}
              </ol>
            </div>
          </div>
        )}

        {dockTab === 'errors' && (
          <div className="nidhi-tour-guide-grid">
            {step.issues && step.issues.length > 0 && step.statusKey !== 'completed' && step.statusKey !== 'info' && (
              <div className="nidhi-tour-guide-card nidhi-tour-guide-card--error">
                <strong><span className="material-icons-outlined" aria-hidden="true">error_outline</span>{labels.onErrorLabel}</strong>
                <ul className="nidhi-tour-guide-list">
                  {step.issues.map((issue, i) => <li key={i}>{issue}</li>)}
                </ul>
              </div>
            )}
            <div className="nidhi-tour-guide-card nidhi-tour-guide-card--error">
              <strong><span className="material-icons-outlined" aria-hidden="true">warning_amber</span>{labels.onErrorLabel}</strong>
              <p>{step.onError}</p>
            </div>
            <div className="nidhi-tour-guide-card nidhi-tour-guide-card--finish">
              <strong><span className="material-icons-outlined" aria-hidden="true">task_alt</span>{labels.howToFinishLabel}</strong>
              <p>{step.howToFinish}</p>
            </div>
          </div>
        )}
      </div>

      <footer className="nidhi-tour-dock__foot">
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={onPrev}
          disabled={stepIndex <= 0 || busy}
          data-testid="tour-prev-btn"
        >
          <span className="material-icons-outlined" aria-hidden="true">arrow_back</span>
          <span>{labels.prevBtn}</span>
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onOpenRoadmap}
        >
          <span>{labels.roadmapBtn}</span>
        </button>

        {isLastStep ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onFinish}
            disabled={busy}
            data-testid="tour-finish-btn"
          >
            <span className="material-icons-outlined" aria-hidden="true">check_circle</span>
            <span>{labels.finishBtn}</span>
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onNext}
            disabled={busy}
            data-testid="tour-next-btn"
          >
            <span>{labels.nextBtn}</span>
            <span className="material-icons-outlined" aria-hidden="true">arrow_forward</span>
          </button>
        )}
      </footer>
    </aside>,
    document.body,
  );
}
