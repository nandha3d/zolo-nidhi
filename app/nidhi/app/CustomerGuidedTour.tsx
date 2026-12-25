'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  GuidedTour,
  type GuidedTourLabels,
  type GuidedTourStageView,
  type GuidedTourStepView,
  type StatusTone,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_TOUR_API_PATH } from '@/lib/nidhi/edition';
import {
  buildTourStepHref,
  createDefaultPersistedTourState,
  getTourStepDetailKeys,
  getTourStepsForRole,
  NIDHI_SETUP_TOUR_STAGES,
  resolveTourRoleProfiles,
  type PersistedTourState,
  type TourFullStatePayload,
  type TourRoleScope,
  type TourStepProgress,
  type TourStepStatus,
  type TourSummaryPayload,
} from '@/lib/nidhi/setupTourCatalog';

export type NidhiTourCopy = typeof en.nidhi.tour;

type TourContextValue = {
  ready: boolean;
  busy: boolean;
  open: boolean;
  dismissedBanner: boolean;
  minimized: boolean;
  setResumeTarget: (element: HTMLDivElement | null) => void;
  roleBadgeLabel: string;
  totalSteps: number;
  overallCompleted: number | null;
  overallRequired: number | null;
  currentStepId: string;
  startTour: (stepId?: string) => Promise<void>;
  openRoadmap: () => Promise<void>;
  dismissBanner: () => Promise<void>;
};

const TourContext = createContext<TourContextValue | null>(null);

export function useCustomerGuidedTour(): TourContextValue | null {
  return useContext(TourContext);
}

function statusToTone(status: TourStepStatus): StatusTone {
  switch (status) {
    case 'completed':
      return 'success';
    case 'action_required':
      return 'danger';
    case 'waiting_review':
      return 'info';
    case 'info':
      return 'neutral';
    default:
      return 'warning';
  }
}

function statusToLabel(status: TourStepStatus, copy: NidhiTourCopy): string {
  switch (status) {
    case 'completed':
      return copy.statusCompleted;
    case 'action_required':
      return copy.statusActionRequired;
    case 'waiting_review':
      return copy.statusWaitingReview;
    case 'info':
      return copy.statusInfo;
    default:
      return copy.statusPending;
  }
}

function lookupCopy(copy: NidhiTourCopy, key: string): string {
  const value = (copy as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : key;
}

const SESSION_CACHE_PREFIX = 'nidhi_tour_ui:';

export function CustomerGuidedTourProvider({
  activeBranchId,
  scopeQuery,
  productionFinancialExecution,
  role = 'superadmin',
  financialAuthority = { reviewer: null, teller: false },
  isReadOnlyViewer = false,
  copy,
  children,
}: {
  activeBranchId: string;
  scopeQuery: string;
  productionFinancialExecution: boolean;
  role?: string;
  financialAuthority?: { reviewer: 'maker' | 'checker' | null; teller: boolean };
  isReadOnlyViewer?: boolean;
  copy: NidhiTourCopy;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const reviewerRole = financialAuthority.reviewer;
  const isTeller = financialAuthority.teller;
  const roleProfiles = useMemo(
    () => resolveTourRoleProfiles(role, { reviewer: reviewerRole, teller: isTeller }, isReadOnlyViewer),
    [role, reviewerRole, isTeller, isReadOnlyViewer],
  );
  const [roleScope, setRoleScope] = useState<TourRoleScope>('role');
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'pending'>('all');
  const steps = useMemo(
    () => getTourStepsForRole(productionFinancialExecution, roleProfiles, roleScope),
    [productionFinancialExecution, roleProfiles, roleScope],
  );
  const firstStepId = steps[0]?.id ?? 'boot-dashboard';
  const storageKey = `${SESSION_CACHE_PREFIX}${activeBranchId}`;

  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [roadmapOpen, setRoadmapOpen] = useState(false);
  const [resumeTarget, setResumeTarget] = useState<HTMLDivElement | null>(null);
  const [selectedStageId, setSelectedStageId] = useState('all');
  const [matchedAnchorKey, setMatchedAnchorKey] = useState<string | null>(null);
  const [persisted, setPersisted] = useState<PersistedTourState>(() => createDefaultPersistedTourState(firstStepId));
  const [fullState, setFullState] = useState<TourFullStatePayload | null>(null);

  const persistLocal = useCallback(
    (next: PersistedTourState) => {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
    },
    [storageKey],
  );

  const postTourPatch = useCallback(
    async (payload: Record<string, unknown>): Promise<PersistedTourState | null> => {
      try {
        const res = await fetch(NIDHI_CUSTOMER_TOUR_API_PATH, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-branch-id': activeBranchId,
          },
          body: JSON.stringify(payload),
        });
        const json = (await res.json().catch(() => null)) as { data?: { persisted?: PersistedTourState } } | null;
        if (res.ok && json?.data?.persisted) {
          setPersisted(json.data.persisted);
          persistLocal(json.data.persisted);
          return json.data.persisted;
        }
      } catch {
        // keep optimistic local UI state
      }
      return null;
    },
    [activeBranchId, persistLocal],
  );

  const loadFullProgress = useCallback(async (overrideScope?: TourRoleScope) => {
    const activeScope = overrideScope ?? roleScope;
    setBusy(true);
    try {
      const res = await fetch(`${NIDHI_CUSTOMER_TOUR_API_PATH}?mode=full&scope=${activeScope}`, {
        headers: { 'x-branch-id': activeBranchId },
        cache: 'no-store',
      });
      const json = (await res.json().catch(() => null)) as { data?: TourFullStatePayload } | null;
      if (res.ok && json?.data) {
        setFullState(json.data);
        setPersisted(json.data.persisted);
        persistLocal(json.data.persisted);
      }
    } catch {
      // ignore transient network error
    } finally {
      setBusy(false);
    }
  }, [activeBranchId, persistLocal, roleScope]);

  // Fast summary hydrate on mount / branch change
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const cached = sessionStorage.getItem(storageKey);
        if (cached && !cancelled) {
          const parsed = JSON.parse(cached) as PersistedTourState;
          if (parsed && typeof parsed.currentStepId === 'string') {
            setPersisted(parsed);
          }
        }
      } catch {
        // ignore invalid cache
      }

      try {
        const res = await fetch(`${NIDHI_CUSTOMER_TOUR_API_PATH}?mode=summary&scope=${roleScope}`, {
          headers: { 'x-branch-id': activeBranchId },
          cache: 'no-store',
        });
        const json = (await res.json().catch(() => null)) as { data?: TourSummaryPayload } | null;
        if (!cancelled && res.ok && json?.data) {
          setPersisted(json.data.persisted);
          persistLocal(json.data.persisted);
          if (json.data.persisted.active) {
            void loadFullProgress();
          }
        }
      } catch {
        // keep default state
      } finally {
        if (!cancelled) setReady(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeBranchId, storageKey, persistLocal, loadFullProgress, roleScope]);

  const currentIndex = Math.max(0, steps.findIndex((s) => s.id === persisted.currentStepId));
  const currentStepDef = steps[currentIndex] ?? steps[0];
  const onExpectedRoute = Boolean(currentStepDef && pathname === currentStepDef.routePath);
  const anchorKey = currentStepDef ? `${pathname}?${searchParams.toString()}#${currentStepDef.id}` : null;
  const anchorFound = onExpectedRoute && matchedAnchorKey === anchorKey;

  // Scroll & pulse highlight on active step's anchor selector
  useEffect(() => {
    if (!persisted.active || persisted.minimized || roadmapOpen || !currentStepDef || !onExpectedRoute || !anchorKey) {
      document.querySelectorAll('.nidhi-tour-target').forEach((el) => el.classList.remove('nidhi-tour-target'));
      return;
    }

    let cancelled = false;
    let highlighted: Element | null = null;
    let timerId: number | null = null;

    const applyHighlight = () => {
      if (cancelled) return false;
      const el = document.querySelector(currentStepDef.anchorSelector);
      if (!el) return false;
      document.querySelectorAll('.nidhi-tour-target').forEach((node) => {
        if (node !== el) node.classList.remove('nidhi-tour-target');
      });
      el.classList.add('nidhi-tour-target');
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      highlighted = el;
      setMatchedAnchorKey(anchorKey);
      return true;
    };

    let attempts = 0;
    const probe = () => {
      if (cancelled) return;
      if (applyHighlight()) return;
      attempts += 1;
      if (attempts < 16) {
        timerId = window.setTimeout(probe, 150);
      }
    };
    timerId = window.setTimeout(probe, 0);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      if (highlighted) highlighted.classList.remove('nidhi-tour-target');
    };
  }, [persisted.active, persisted.minimized, roadmapOpen, currentStepDef, onExpectedRoute, anchorKey]);

  const navigateToStep = useCallback(
    async (stepId: string, openDocked = true) => {
      const target = steps.find((s) => s.id === stepId) ?? steps[0];
      if (!target) return;

      const optimistic: PersistedTourState = {
        ...persisted,
        active: openDocked ? true : persisted.active,
        minimized: false,
        currentStepId: target.id,
        visitedStepIds: Array.from(new Set([...persisted.visitedStepIds, target.id])),
        updatedAt: new Date().toISOString(),
      };
      setPersisted(optimistic);
      persistLocal(optimistic);
      setRoadmapOpen(false);

      const href = buildTourStepHref(target, scopeQuery);
      const currentQs = searchParams.toString();
      const currentHref = currentQs ? `${pathname}?${currentQs}` : pathname;
      if (currentHref !== href) {
        router.push(href);
      }

      await postTourPatch(openDocked ? { action: 'start', stepId: target.id } : { action: 'visit', stepId: target.id });
    },
    [steps, persisted, persistLocal, scopeQuery, searchParams, pathname, router, postTourPatch],
  );

  const startTour = useCallback(
    async (stepId?: string) => {
      const targetId = stepId ?? persisted.currentStepId ?? firstStepId;
      void loadFullProgress();
      await navigateToStep(targetId, true);
    },
    [persisted.currentStepId, firstStepId, loadFullProgress, navigateToStep],
  );

  const openRoadmap = useCallback(async () => {
    setRoadmapOpen(true);
    await loadFullProgress();
  }, [loadFullProgress]);

  const dismissBanner = useCallback(async () => {
    const optimistic: PersistedTourState = { ...persisted, dismissedBanner: true };
    setPersisted(optimistic);
    persistLocal(optimistic);
    await postTourPatch({ action: 'dismiss_banner' });
  }, [persisted, persistLocal, postTourPatch]);

  const handleClose = useCallback(async () => {
    setRoadmapOpen(false);
    const optimistic: PersistedTourState = { ...persisted, active: false, minimized: false };
    setPersisted(optimistic);
    persistLocal(optimistic);
    await postTourPatch({ action: 'dismiss' });
  }, [persisted, persistLocal, postTourPatch]);

  const handleMinimize = useCallback(async () => {
    const optimistic: PersistedTourState = { ...persisted, active: true, minimized: true };
    setPersisted(optimistic);
    persistLocal(optimistic);
    await postTourPatch({ action: 'minimize', minimized: true });
  }, [persisted, persistLocal, postTourPatch]);

  const handleExpand = useCallback(async () => {
    const optimistic: PersistedTourState = { ...persisted, active: true, minimized: false };
    setPersisted(optimistic);
    persistLocal(optimistic);
    await postTourPatch({ action: 'minimize', minimized: false });
    void loadFullProgress();
  }, [persisted, persistLocal, postTourPatch, loadFullProgress]);

  const handleRestart = useCallback(async () => {
    setRoadmapOpen(false);
    const next = await postTourPatch({ action: 'reset' });
    const startId = next?.currentStepId ?? firstStepId;
    await navigateToStep(startId, true);
    void loadFullProgress();
  }, [postTourPatch, firstStepId, navigateToStep, loadFullProgress]);

  const progressById = useMemo(() => {
    const map = new Map<string, TourStepProgress>();
    if (fullState) {
      for (const row of fullState.steps) map.set(row.id, row);
    }
    return map;
  }, [fullState]);

  const visitedSet = useMemo(() => new Set(persisted.visitedStepIds), [persisted.visitedStepIds]);

  const allStepViews: GuidedTourStepView[] = useMemo(
    () =>
      steps.map((def) => {
        const p = progressById.get(def.id);
        const statusKey: TourStepStatus = def.informational ? 'info' : (p?.status ?? 'pending');
        const detailKeys = getTourStepDetailKeys(def);
        const rawSteps = lookupCopy(copy, detailKeys.stepsKey);
        const stepLines = rawSteps
          .split('\n')
          .map((line) => line.replace(/^\s*\d+[.)]\s*/, '').trim())
          .filter(Boolean);
        return {
          id: def.id,
          order: def.order,
          stageId: def.stage,
          icon: def.icon,
          title: lookupCopy(copy, def.titleKey),
          body: lookupCopy(copy, def.bodyKey),
          actionHint: lookupCopy(copy, def.actionHintKey),
          roleTip: lookupCopy(copy, def.roleTipKey),
          statusKey,
          statusLabel: statusToLabel(statusKey, copy),
          statusTone: statusToTone(statusKey),
          visited: visitedSet.has(def.id),
          observedSummary: p?.observedSummary ?? null,
          current: def.id === currentStepDef?.id,
          whereToGo: lookupCopy(copy, detailKeys.whereKey),
          stepLines,
          onError: lookupCopy(copy, detailKeys.errorKey),
          howToFinish: lookupCopy(copy, detailKeys.finishKey),
          issues: p?.issues ?? [],
        };
      }),
    [steps, progressById, copy, visitedSet, currentStepDef?.id],
  );

  const isSuperadmin = roleProfiles.includes('superadmin');
  const roleBadgeLabel = useMemo(() => {
    const names = roleProfiles.map((r) => {
      switch (r) {
        case 'superadmin':
          return copy.roleBadgeSuperadmin;
        case 'maker':
          return copy.roleBadgeMaker;
        case 'checker':
          return copy.roleBadgeChecker;
        case 'teller':
          return copy.roleBadgeTeller;
        case 'admin':
          return copy.roleBadgeAdmin;
        default:
          return copy.roleBadgeViewer;
      }
    });
    return names.join(' / ');
  }, [roleProfiles, copy]);

  const stageViews: GuidedTourStageView[] = useMemo(
    () =>
      NIDHI_SETUP_TOUR_STAGES.map((stage) => {
        const sp = fullState?.stages.find((s) => s.id === stage.id);
        const localSteps = steps.filter((s) => s.stage === stage.id);
        const title = stage.id === 'bootstrap' && !isSuperadmin
          ? copy.stageGettingStarted
          : lookupCopy(copy, stage.titleKey);
        return {
          id: stage.id,
          phaseLabel: stage.phaseLabel,
          icon: stage.icon,
          title,
          completedCount: sp?.completedCount ?? 0,
          totalRequired: sp?.totalRequired ?? localSteps.filter((s) => !s.informational).length,
          totalSteps: sp?.totalSteps ?? localSteps.length,
        };
      }).filter((stage) => stage.totalSteps > 0),
    [fullState, steps, copy, isSuperadmin],
  );

  const labels: GuidedTourLabels = useMemo(
    () => ({
      stepWord: copy.stepWord,
      ofWord: copy.ofWord,
      whatToDoLabel: copy.whatToDoLabel,
      roleLabel: copy.roleLabel,
      observedLabel: copy.observedLabel,
      visitedTag: copy.visitedTag,
      roadmapBtn: copy.roadmapBtn,
      minimizeBtn: copy.minimizeBtn,
      closeBtn: copy.closeBtn,
      prevBtn: copy.prevBtn,
      nextBtn: copy.nextBtn,
      finishBtn: copy.finishBtn,
      jumpBtn: copy.jumpBtn,
      continueBtn: copy.continueBtn,
      restartBtn: copy.restartBtn,
      refreshBtn: copy.refreshBtn,
      roadmapTitle: copy.roadmapTitle,
      roadmapSubtitle: copy.roadmapSubtitle,
      overallProgressLabel: copy.overallProgressLabel,
      allStagesFilter: copy.allStagesFilter,
      noAnchorNote: copy.noAnchorNote,
      resumeLabel: copy.resumeBtn,
      filterCompleted: copy.filterCompleted,
      filterPending: copy.filterPending,
      scopeMyRole: copy.scopeMyRole,
      scopeAllSteps: copy.scopeAllSteps,
      whereToGoLabel: copy.whereToGoLabel,
      stepByStepLabel: copy.stepByStepLabel,
      onErrorLabel: copy.onErrorLabel,
      howToFinishLabel: copy.howToFinishLabel,
      guideSummaryLabel: copy.guideSummaryLabel,
      tabSummary: copy.tabSummary,
      tabSteps: copy.tabSteps,
      tabErrorsFinish: copy.tabErrorsFinish,
      openScreenBtn: copy.openScreenBtn,
      wrongScreenNote: copy.wrongScreenNote,
    }),
    [copy],
  );

  const contextValue: TourContextValue = useMemo(
    () => ({
      ready,
      busy,
      open: persisted.active || roadmapOpen,
      dismissedBanner: persisted.dismissedBanner,
      minimized: persisted.active && persisted.minimized && !roadmapOpen,
      setResumeTarget,
      roleBadgeLabel,
      totalSteps: steps.length,
      overallCompleted: fullState?.overallCompleted ?? null,
      overallRequired: fullState?.overallRequired ?? null,
      currentStepId: currentStepDef?.id ?? firstStepId,
      startTour,
      openRoadmap,
      dismissBanner,
    }),
    [ready, busy, persisted.active, persisted.dismissedBanner, persisted.minimized, roadmapOpen, roleBadgeLabel, steps.length, fullState, currentStepDef?.id, firstStepId, startTour, openRoadmap, dismissBanner],
  );

  const currentStepView = allStepViews[currentIndex] ?? null;
  const activeVariant = roadmapOpen ? 'roadmap' : persisted.minimized ? 'resume-pill' : 'docked';
  const isTourVisible = roadmapOpen || persisted.active;

  return (
    <TourContext.Provider value={contextValue}>
      {children}
      <GuidedTour
        open={isTourVisible}
        variant={activeVariant}
        resumeTarget={resumeTarget}
        size="md"
        tone="primary"
        step={currentStepView}
        stepIndex={currentIndex}
        totalSteps={steps.length}
        stages={stageViews}
        allSteps={allStepViews}
        selectedStageId={selectedStageId}
        onSelectStage={setSelectedStageId}
        statusFilter={statusFilter}
        onSelectStatusFilter={setStatusFilter}
        roleScope={roleScope}
        onSelectRoleScope={(nextScope) => {
          setRoleScope(nextScope);
          setSelectedStageId('all');
          void loadFullProgress(nextScope);
        }}
        overallCompleted={fullState?.overallCompleted ?? null}
        overallRequired={fullState?.overallRequired ?? null}
        anchorFound={anchorFound}
        onExpectedRoute={onExpectedRoute}
        onJumpToCurrent={currentStepDef ? () => void navigateToStep(currentStepDef.id, true) : undefined}
        roleBadgeLabel={roleBadgeLabel}
        busy={busy}
        labels={labels}
        onPrev={() => {
          const prev = steps[Math.max(0, currentIndex - 1)];
          if (prev) void navigateToStep(prev.id, true);
        }}
        onNext={() => {
          const next = steps[Math.min(steps.length - 1, currentIndex + 1)];
          if (next) void navigateToStep(next.id, true);
        }}
        onFinish={() => void handleClose()}
        onJump={(stepId) => void navigateToStep(stepId, true)}
        onContinueNextPending={() => {
          const nextId = fullState?.nextRecommendedStepId ?? currentStepDef?.id ?? firstStepId;
          void navigateToStep(nextId, true);
        }}
        onOpenRoadmap={() => void openRoadmap()}
        onCloseRoadmap={() => setRoadmapOpen(false)}
        onMinimize={() => void handleMinimize()}
        onExpand={() => void handleExpand()}
        onClose={() => void handleClose()}
        onRestart={() => void handleRestart()}
        onRefresh={() => void loadFullProgress()}
      />
    </TourContext.Provider>
  );
}

export function GuidedTourTriggerButton({ copy }: { copy: NidhiTourCopy }) {
  const tour = useCustomerGuidedTour();
  if (!tour) return null;
  const { setResumeTarget } = tour;
  if (tour.minimized) return <div ref={setResumeTarget} />;

  return (
    <button
      type="button"
      className="nidhi-tour-trigger"
      onClick={() => {
        if (tour.open) {
          void tour.openRoadmap();
        } else {
          void tour.startTour();
        }
      }}
      data-testid="topbar-guided-tour-btn"
      title={copy.trigger}
      aria-label={copy.trigger}
    >
      <span className="material-icons-outlined" aria-hidden="true">explore</span>
      <span className="nidhi-tour-trigger__label">
        {tour.roleBadgeLabel ? `${tour.roleBadgeLabel} · ${copy.trigger}` : copy.trigger}
      </span>
      {tour.overallCompleted !== null && tour.overallRequired !== null && (
        <span className="nidhi-tour-trigger__count">
          {tour.overallCompleted}/{tour.overallRequired}
        </span>
      )}
    </button>
  );
}

export function GuidedTourWelcomeBanner({ copy }: { copy: NidhiTourCopy }) {
  const tour = useCustomerGuidedTour();
  if (!tour || !tour.ready || tour.dismissedBanner || tour.open) return null;

  const hasVisited = tour.currentStepId !== 'boot-dashboard';

  return (
    <section className="nidhi-tour-banner" role="region" aria-label={copy.bannerTitle} data-testid="dashboard-tour-banner">
      <div className="nidhi-tour-banner__icon" aria-hidden="true">
        <span className="material-icons-outlined">explore</span>
      </div>
      <div className="nidhi-tour-banner__copy">
        <strong>{copy.bannerTitle}</strong>
        <p>{copy.bannerBody}</p>
      </div>
      <div className="nidhi-tour-banner__actions">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => void tour.startTour()}
          data-testid="dashboard-start-tour-btn"
        >
          <span className="material-icons-outlined" aria-hidden="true">play_arrow</span>
          <span>{hasVisited ? copy.resumeBtn : copy.startBtn}</span>
        </button>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={() => void tour.openRoadmap()}
        >
          <span className="material-icons-outlined" aria-hidden="true">map</span>
          <span>{copy.roadmapBtn}</span>
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void tour.dismissBanner()}
          aria-label={copy.dismissBannerBtn}
        >
          {copy.dismissBannerBtn}
        </button>
      </div>
    </section>
  );
}
