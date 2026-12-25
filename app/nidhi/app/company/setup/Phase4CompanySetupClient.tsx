'use client';

import Link from 'next/link';
import { useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  ActionButton,
  ActionLink,
  DashboardIllustration,
  DataTable,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PageHeader,
  PanelCard,
  ProgressCircle,
  StatusBadge,
  StepTimeline,
  type DataColumn,
  type MetricItem,
  type StepTimelineItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import {
  NIDHI_CUSTOMER_COMPANY_SETUP_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_CUSTOMER_PHASE4_API_PATH,
} from '@/lib/nidhi/edition';
import type { getPhase4SetupOverview } from '@/lib/nidhi/phase4Setup';

type Phase4Overview = Awaited<ReturnType<typeof getPhase4SetupOverview>>;
type Phase4Tab = 'readiness' | 'catalogue' | 'handoff';
type SchemeRow = Phase4Overview['schemeCatalogue'][number];

function appendQuery(base: string, scopeQuery?: string): string {
  if (!scopeQuery) return base;
  const clean = scopeQuery.startsWith('?') ? scopeQuery.slice(1) : scopeQuery;
  return base.includes('?') ? `${base}&${clean}` : `${base}?${clean}`;
}

function productIcon(product: string): string {
  switch (product) {
    case 'FD': return 'savings';
    case 'RD': return 'event_repeat';
    case 'SAVINGS': return 'account_balance_wallet';
    default: return 'account_balance';
  }
}

function productWorkspaceRoute(product: string): string {
  switch (product) {
    case 'FD': return `${NIDHI_CUSTOMER_DEPOSITS_PATH}?tab=schemes&kind=FD`;
    case 'RD': return `${NIDHI_CUSTOMER_DEPOSITS_PATH}?tab=schemes&kind=RD`;
    case 'SAVINGS': return `${NIDHI_CUSTOMER_DEPOSITS_PATH}?tab=schemes`;
    default: return `${NIDHI_CUSTOMER_LENDING_PATH}?tab=terms`;
  }
}

function normalizeSchemeRoute(route: string, product: string): string {
  if (product === 'LENDING' && route.includes('tab=schemes')) {
    return route.replace('tab=schemes', 'tab=terms');
  }
  return route;
}

export default function Phase4CompanySetupClient({
  copy,
  activeBranchId,
  scopeQuery,
  initialData,
  initialTab,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
  scopeQuery?: string;
  initialData: Phase4Overview;
  initialTab?: string | null;
}) {
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  const [data, setData] = useState<Phase4Overview>(initialData);
  const urlTab: Phase4Tab =
    initialTab === 'catalogue' ? 'catalogue' : initialTab === 'handoff' ? 'handoff' : 'readiness';
  const [lastUrlTab, setLastUrlTab] = useState<Phase4Tab>(urlTab);
  const [tab, setTab] = useState<Phase4Tab>(urlTab);
  if (urlTab !== lastUrlTab) {
    setLastUrlTab(urlTab);
    setTab(urlTab);
  }
  function switchTab(next: Phase4Tab) {
    setTab(next);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('phase', '4');
      url.searchParams.set('tab', next);
      window.history.replaceState(null, '', url.pathname + url.search);
    }
  }
  const [kindFilter, setKindFilter] = useState<'ALL' | 'FD' | 'RD' | 'SAVINGS' | 'LENDING'>('ALL');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger' | 'warning'; message: string } | null>(null);

  const [savingsModalOpen, setSavingsModalOpen] = useState(false);
  const [savCode, setSavCode] = useState('sav-std-01');
  const [savName, setSavName] = useState('Member Regular Savings');
  const [savEnabled, setSavEnabled] = useState(true);
  const [savNaReason, setSavNaReason] = useState('');
  const [savRate, setSavRate] = useState('4.00');
  const [savMinOpen, setSavMinOpen] = useState('500.00');
  const [savMinBal, setSavMinBal] = useState('200.00');
  const [savAllowZero, setSavAllowZero] = useState(false);
  const [savFrom, setSavFrom] = useState(data.businessDate);
  const [savTo, setSavTo] = useState('2028-12-31');

  function openSavingsModal(existing?: SchemeRow) {
    if (existing) {
      setSavCode(existing.schemeCode);
      setSavName(existing.name);
      setSavFrom(existing.effectiveFrom);
      setSavTo(existing.effectiveTo);
      setSavEnabled(true);
    } else {
      setSavCode('sav-std-01');
      setSavName('Member Regular Savings');
      setSavFrom(data.businessDate);
      setSavTo('2028-12-31');
      setSavEnabled(true);
      setSavNaReason('');
    }
    setSavingsModalOpen(true);
  }

  async function refreshOverview() {
    const res = await fetch(`${NIDHI_CUSTOMER_PHASE4_API_PATH}?branch=${encodeURIComponent(activeBranchId)}`, {
      headers: { 'x-branch-id': activeBranchId },
    });
    const json = await res.json();
    if (res.ok && json?.data) {
      setData(json.data as Phase4Overview);
    }
  }

  async function submitPhase4Action(action: string, payload: Record<string, unknown>, onSuccess?: () => void) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(NIDHI_CUSTOMER_PHASE4_API_PATH, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify({ action, ...payload }),
      });
      const json = await res.json();
      if (!res.ok || json?.error) {
        setNotice({ tone: 'danger', message: json?.error ?? copy.ph4ActionFailed });
      } else {
        setNotice({ tone: 'success', message: `${copy.ph4ActionSuccess}: ${action}` });
        await refreshOverview();
        onSuccess?.();
      }
    } catch {
      setNotice({ tone: 'danger', message: copy.ph4ActionFailed });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSavingsScheme(e: FormEvent) {
    e.preventDefault();
    const raw = JSON.stringify({ savCode, savName, savRate, savFrom, savTo, ts: Date.now() });
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    const evidenceHash = Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    await submitPhase4Action(
      'saveSavingsSchemeDraft',
      {
        scheme: {
          schemeCode: savCode,
          name: savName,
          enabled: savEnabled,
          notApplicableReason: savEnabled ? undefined : savNaReason,
          effectiveFrom: savFrom,
          effectiveTo: savTo,
          minOpeningBalance: savMinOpen,
          minMaintainedBalance: savMinBal,
          annualRatePct: savRate,
          allowZeroOpening: savAllowZero,
          chequeFacilityAllowed: false,
          evidenceHash,
        },
      },
      () => setSavingsModalOpen(false),
    );
  }

  const metrics: MetricItem[] = [
    { id: 'fdrd', icon: 'savings', label: copy.ph4MetricFdRdAccounts, value: `${data.counts.fdAccounts} / ${data.counts.rdAccounts}`, tone: 'primary' },
    { id: 'sav', icon: 'account_balance_wallet', label: copy.ph4MetricSavingsAccounts, value: String(data.counts.savingsAccounts), tone: 'info' },
    { id: 'loan', icon: 'account_balance', label: copy.ph4MetricSecuredLoans, value: String(data.counts.loans), tone: 'success' },
    { id: 'block', icon: 'warning', label: copy.ph4MetricOpenBlockers, value: String(data.phase5Manifest.openBlockers.length), tone: data.phase5Manifest.openBlockers.length > 0 ? 'danger' : 'success' },
  ];

  const readyProducts = data.products.filter((p) => p.originationReady).length;
  const totalProducts = Math.max(1, data.products.length);
  const progressPct = Math.round((readyProducts / totalProducts) * 100);

  const timelineSteps: StepTimelineItem[] = [
    {
      id: 'readiness',
      label: copy.ph4TabReadiness,
      icon: 'fact_check',
      srOnlyPrefix: 'P4-S01',
      status: tab === 'readiness' ? 'active' : readyProducts === data.products.length ? 'done' : 'pending',
      done: readyProducts === data.products.length,
      active: tab === 'readiness',
      onSelect: () => switchTab('readiness'),
    },
    {
      id: 'catalogue',
      label: copy.ph4TabCatalogue,
      icon: 'inventory_2',
      srOnlyPrefix: 'P4-S02',
      status: tab === 'catalogue' ? 'active' : data.schemeCatalogue.length > 0 ? 'done' : 'pending',
      done: data.schemeCatalogue.length > 0,
      active: tab === 'catalogue',
      onSelect: () => switchTab('catalogue'),
    },
    {
      id: 'handoff',
      label: copy.ph4TabHandoff,
      icon: 'assignment_turned_in',
      srOnlyPrefix: 'P4-S28',
      status: tab === 'handoff' ? 'active' : data.phase5Manifest.openBlockers.length === 0 ? 'done' : 'pending',
      done: data.phase5Manifest.openBlockers.length === 0,
      active: tab === 'handoff',
      onSelect: () => switchTab('handoff'),
    },
  ];

  const filteredCatalogue = data.schemeCatalogue.filter((item) => kindFilter === 'ALL' || item.product === kindFilter);

  const catalogueColumns: DataColumn<SchemeRow>[] = [
    {
      key: 'prod',
      label: copy.ph4ProductCol,
      render: (item) => (
        <div className="nidhi-p4-card-title-row nidhi-p4-product-cell">
          <span className="nidhi-p4-product-icon" aria-hidden="true">
            <span className="material-icons-outlined">{productIcon(item.product)}</span>
          </span>
          <strong>{item.product}</strong>
        </div>
      ),
    },
    { key: 'code', label: copy.ph4SchemeCodeLabel, render: (item) => <code>{item.schemeCode}</code> },
    { key: 'name', label: copy.ph4SchemeNameLabel, render: (item) => item.name },
    { key: 'rev', label: 'Rev', render: (item) => <span className="badge badge-neutral nidhi-p4-rev-badge">v{item.revisionNumber}</span> },
    {
      key: 'status',
      label: copy.statusLabel,
      render: (item) => (
        <StatusBadge
          status={item.status}
          tone={item.status === 'ACTIVE' ? 'success' : item.status === 'SCHEDULED' ? 'info' : item.status === 'EXPIRED' ? 'danger' : 'warning'}
          size="sm"
        />
      ),
    },
    { key: 'win', label: copy.ph4WindowCol, render: (item) => `${item.effectiveFrom} -> ${item.effectiveTo}` },
    {
      key: 'act',
      label: copy.customerActionsCol,
      render: (item) => (
        <div className="ph1-action-row">
          {item.product === 'SAVINGS' && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openSavingsModal(item)}>
              {copy.uiReviseAction}
            </button>
          )}
          <ActionLink className="nidhi-p4-workspace-link" variant="outline-pill" size="sm" href={appendQuery(normalizeSchemeRoute(item.route, item.product), scopeQuery)}>
            {copy.ph4OpenWorkspaceBtn}
          </ActionLink>
        </div>
      ),
    },
  ];

  const filterKeys: Array<'ALL' | 'FD' | 'RD' | 'SAVINGS' | 'LENDING'> = ['ALL', 'FD', 'RD', 'SAVINGS', 'LENDING'];

  return (
    <div className="nidhi-setup-shell" data-phase4-hydrated={hydrated ? '1' : undefined}>
      <PageHeader
        as="h2"
        variant="hero"
        size="sm"
        title={copy.ph4WorkspaceTitle}
        subtitle={`${copy.ph4WorkspaceSubtitle} · ${data.businessDate}`}
        leading={<DashboardIllustration variant="growth-coins" size="sm" />}
        actions={(
          <div className="ph1-action-row nidhi-setup-hero-actions">
            <ActionButton type="button" variant="primary-pill" size="sm" icon="add" disabled={busy} onClick={() => openSavingsModal()}>
              {copy.ph4QuickSavingsSchemeTitle}
            </ActionButton>
            <ActionButton type="button" variant="outline-pill" size="sm" icon="refresh" disabled={busy} onClick={() => void refreshOverview()}>
              {copy.ph4RefreshBtn}
            </ActionButton>
            <ActionLink href={appendQuery(`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=3`, scopeQuery)} variant="outline-pill" size="sm">
              {copy.ph3PhaseSwitch3}
            </ActionLink>
            <ActionLink href={appendQuery(`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=5`, scopeQuery)} variant="outline-pill" size="sm">
              {copy.ph5NavReadiness}
            </ActionLink>
          </div>
        )}
      />

      {notice && <InlineNotice tone={notice.tone} message={notice.message} />}

      <MetricStrip items={metrics} variant="wave-compact" size="sm" ariaLabel={copy.ph4WorkspaceTitle} />

      <StepTimeline variant="theme-band" size="sm" tone="primary" ariaLabel={copy.ph4WorkspaceTitle} steps={timelineSteps} />

      <div className="nidhi-setup-layout">
        <div className="workspace-stack">
          {tab === 'readiness' && (
            <section className="workspace-stack" aria-label={copy.ph4TabReadiness}>
              <div className="nidhi-p4-grid">
                {data.products.map((prod) => (
                  <article key={prod.product} className="nidhi-p4-product-card">
                    <div className="nidhi-p4-card-head">
                      <div className="nidhi-p4-card-title-row">
                        <span className="nidhi-p4-product-icon" aria-hidden="true">
                          <span className="material-icons-outlined">{productIcon(prod.product)}</span>
                        </span>
                        <div>
                          <h3>{prod.product}</h3>
                          <p className="workspace-cell-secondary">
                            {copy.ph4ActiveVersions}: {prod.activeVersionCount} · {copy.ph4ActiveAccounts}: {prod.activeAccountCount}
                          </p>
                        </div>
                      </div>
                      <StatusBadge
                        status={prod.originationReady ? 'ACTIVE' : prod.enabled ? 'PENDING' : 'DRAFT'}
                        tone={prod.originationReady ? 'success' : prod.enabled ? 'warning' : 'neutral'}
                        label={prod.originationReady ? 'SANDBOX_READY' : prod.enabled ? 'HELD' : 'NOT_APPLICABLE'}
                        size="sm"
                      />
                    </div>
                    <dl className="workspace-kv-grid">
                      <div>
                        <dt>{copy.ph4PublicationReady}</dt>
                        <dd><StatusBadge status={prod.publicationReady ? 'YES' : 'NO'} tone={prod.publicationReady ? 'success' : 'warning'} size="sm" /></dd>
                      </div>
                      <div>
                        <dt>{copy.ph4OriginationReady}</dt>
                        <dd><StatusBadge status={prod.originationReady ? 'YES' : 'NO'} tone={prod.originationReady ? 'success' : 'warning'} size="sm" /></dd>
                      </div>
                      <div>
                        <dt>{copy.ph4ServicingReady}</dt>
                        <dd><StatusBadge status={prod.servicingReady ? 'YES' : 'NO'} tone={prod.servicingReady ? 'success' : 'warning'} size="sm" /></dd>
                      </div>
                      <div>
                        <dt>{copy.ph4ProductionExec}</dt>
                        <dd><StatusBadge status="SANDBOX" tone="info" size="sm" /></dd>
                      </div>
                    </dl>
                    {prod.blockers.length > 0 && (
                      <ul className="workspace-stack">
                        {prod.blockers.map((b) => (
                          <li key={b.code} className="workspace-cell-secondary">
                            <strong>{b.code}</strong> ({b.ownerRole}):{' '}
                            <Link href={appendQuery(normalizeSchemeRoute(b.route, prod.product), scopeQuery)}>{b.reason}</Link>
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="nidhi-p4-card-foot">
                      <span className="ph1-muted-sm">
                        {prod.blockers.length === 0 ? copy.ph4TabReadiness : `${prod.blockers.length} blocker(s)`}
                      </span>
                      <ActionLink className="nidhi-p4-workspace-link" href={appendQuery(productWorkspaceRoute(prod.product), scopeQuery)} variant="outline-pill" size="sm" icon="arrow_forward">
                        {copy.ph4OpenWorkspaceBtn}
                      </ActionLink>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {tab === 'catalogue' && (
            <PanelCard
              variant="elevated"
              size="md"
              icon="inventory_2"
              iconTone="primary"
              title={copy.ph4TabCatalogue}
              headerAction={(
                <div className="ph1-action-row">
                  <div className="nidhi-p4-filter-pills" role="group" aria-label={copy.ph4ProductCol}>
                    {filterKeys.map((fk) => {
                      const count = fk === 'ALL' ? data.schemeCatalogue.length : data.schemeCatalogue.filter((i) => i.product === fk).length;
                      return (
                        <button
                          key={fk}
                          type="button"
                          className={`nidhi-p4-filter-pill ${kindFilter === fk ? 'is-active' : ''}`.trim()}
                          onClick={() => setKindFilter(fk)}
                        >
                          <span>{fk}</span>
                          <span>({count})</span>
                        </button>
                      );
                    })}
                  </div>
                  <ActionButton type="button" variant="primary-pill" size="sm" icon="add" disabled={busy} onClick={() => openSavingsModal()}>
                    {copy.ph4QuickSavingsSchemeTitle}
                  </ActionButton>
                </div>
              )}
            >
              <div className="nidhi-p4-catalogue-table">
                <DataTable
                  copy={copy}
                  columns={catalogueColumns}
                  rows={filteredCatalogue}
                  rowKey={(item) => `${item.product}-${item.id}`}
                  emptyTitle={copy.noPolicyVersions}
                  emptyDescription={copy.ph4QuickTipsBody}
                />
              </div>
            </PanelCard>
          )}

          {tab === 'handoff' && (
            <PanelCard
              variant="elevated"
              size="md"
              icon="assignment_turned_in"
              iconTone="primary"
              title={copy.ph4TabHandoff}
              headerAction={(
                <ActionLink href={appendQuery(`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=5`, scopeQuery)} variant="primary-pill" size="sm" icon="arrow_forward">
                  {copy.ph5NavReadiness}
                </ActionLink>
              )}
            >
              <div className="workspace-stack">
                <MetricStrip
                  variant="wave-compact"
                  size="sm"
                  ariaLabel={copy.ph4TabHandoff}
                  items={[
                    { id: 'bdate', icon: 'event', label: copy.ph4BusinessDateLabel, value: data.phase5Manifest.businessDate, tone: 'primary' },
                    { id: 'enabled', icon: 'check_circle', label: copy.ph4EnabledProductsLabel, value: String(data.phase5Manifest.enabledProducts.length), tone: 'success' },
                    { id: 'orig', icon: 'rocket_launch', label: copy.ph4ReadyOriginationLabel, value: String(data.phase5Manifest.readyForSandboxOrigination.length), tone: 'info' },
                    { id: 'prod', icon: 'shield', label: copy.ph4ProductionExec, value: data.phase5Manifest.productionFinancialExecution ? 'LIVE' : 'SANDBOX', tone: data.phase5Manifest.productionFinancialExecution ? 'success' : 'info' },
                  ] satisfies MetricItem[]}
                />

                <div className="nidhi-form-section-group">
                  <h4 className="nidhi-form-section-title">{copy.ph4EnabledProductsLabel}</h4>
                  <div className="nidhi-p4-chip-row">
                    {data.phase5Manifest.enabledProducts.map((p) => (
                      <StatusBadge
                        key={p}
                        status={data.phase5Manifest.readyForSandboxOrigination.includes(p) ? 'SANDBOX_READY' : 'PENDING'}
                        label={`${p} · ${data.phase5Manifest.readyForSandboxOrigination.includes(p) ? 'SANDBOX_READY' : 'HELD'}`}
                        tone={data.phase5Manifest.readyForSandboxOrigination.includes(p) ? 'success' : 'warning'}
                        size="sm"
                      />
                    ))}
                  </div>
                </div>

                {data.phase5Manifest.openBlockers.length === 0 ? (
                  <div className="nidhi-p4-clear-banner">
                    <span className="material-icons-outlined" aria-hidden="true">verified</span>
                    <span>0 {copy.ph4MetricOpenBlockers} — {copy.ph5NavReadiness}</span>
                  </div>
                ) : (
                  <div className="nidhi-form-section-group">
                    <h4 className="nidhi-form-section-title">{copy.ph4MetricOpenBlockers} ({data.phase5Manifest.openBlockers.length})</h4>
                    <ul className="workspace-stack">
                      {data.phase5Manifest.openBlockers.map((b, i) => (
                        <li key={`${b.product}-${b.code}-${i}`}>
                          <strong>{b.product} · {b.code}</strong> ({b.ownerRole}) —{' '}
                          <Link href={appendQuery(normalizeSchemeRoute(b.route, b.product), scopeQuery)}>{b.reason}</Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </PanelCard>
          )}
        </div>

        <PanelCard
          variant="summary-cap"
          size="md"
          icon="verified"
          title={copy.ph1SummaryTitle}
          subtitle={`${readyProducts} ${copy.ph1SummaryOfLabel} ${data.products.length} ${copy.ph1SummaryStepsDoneSuffix}`}
        >
          <div className="nidhi-onboarding-sidebar-card">
            <div className="nidhi-onboarding-sidebar-card__hero">
              <ProgressCircle
                value={progressPct}
                label={`${readyProducts} ${copy.ph1SummaryOfLabel} ${data.products.length}`}
                sublabel={copy.ph4TabReadiness}
                size="lg"
                tone="primary"
              />
            </div>
            <ul className="nidhi-setup-checklist">
              {timelineSteps.map((step) => {
                const isActive = tab === step.id;
                const isDone = Boolean(step.done);
                return (
                  <li key={step.id}>
                    <button
                      type="button"
                      className={`nidhi-setup-checklist__btn ${isDone ? 'is-done' : ''} ${isActive ? 'is-active' : ''}`.trim()}
                      onClick={step.onSelect}
                    >
                      <span className="material-icons-outlined" aria-hidden="true">
                        {isDone ? 'check_circle' : isActive ? 'radio_button_checked' : 'radio_button_unchecked'}
                      </span>
                      <span>{step.label}</span>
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
              <p>{copy.ph4QuickTipsBody}</p>
              <ActionLink href={appendQuery(`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=5`, scopeQuery)} variant="outline-pill" size="sm" icon="arrow_forward">
                {copy.ph5NavReadiness}
              </ActionLink>
            </div>
          </div>
        </PanelCard>
      </div>

      <PanelCard variant="tip-wave" size="sm" icon="lightbulb" iconTone="warning" title={copy.ph4QuickTipsTitle}>
        <p className="nidhi-setup-overview-tip">{copy.ph4QuickTipsBody}</p>
      </PanelCard>

      {/* Draft / Revise Savings Scheme Modal (UI-7) */}
      <ModalDialog
        open={savingsModalOpen}
        onClose={() => setSavingsModalOpen(false)}
        variant="standard"
        size="lg"
        icon="account_balance_wallet"
        title={copy.ph4QuickSavingsSchemeTitle}
        subtitle={copy.ph4WorkspaceSubtitle}
        closeLabel={copy.uiCancelBtn}
        footer={(
          <div className="nidhi-setup-wizard-nav">
            <ActionButton type="button" variant="ghost" size="sm" onClick={() => setSavingsModalOpen(false)}>
              {copy.uiCancelBtn}
            </ActionButton>
            <ActionButton type="submit" form="p4-savings-form" variant="primary-pill" size="sm" icon="save" disabled={busy}>
              {copy.ph4SaveSavingsDraftBtn}
            </ActionButton>
          </div>
        )}
      >
        <form id="p4-savings-form" onSubmit={handleSaveSavingsScheme} className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
          <label className="workspace-field">
            <span>{copy.ph4SchemeCodeLabel}</span>
            <input className="form-control" value={savCode} onChange={(e) => setSavCode(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.ph4SchemeNameLabel}</span>
            <input className="form-control" value={savName} onChange={(e) => setSavName(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.ph4AnnualRateLabel}</span>
            <input className="form-control" value={savRate} onChange={(e) => setSavRate(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.ph4MinOpeningLabel}</span>
            <input className="form-control" value={savMinOpen} onChange={(e) => setSavMinOpen(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.ph4MinMaintainedLabel}</span>
            <input className="form-control" value={savMinBal} onChange={(e) => setSavMinBal(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.ph4EffectiveFromLabel}</span>
            <input type="date" className="form-control" value={savFrom} onChange={(e) => setSavFrom(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.ph4EffectiveToLabel}</span>
            <input type="date" className="form-control" value={savTo} onChange={(e) => setSavTo(e.target.value)} required />
          </label>
          <label className="workspace-field">
            <span>{copy.ph4SavingsEnabledLabel}</span>
            <select
              className="form-control"
              value={savEnabled ? 'true' : 'false'}
              onChange={(e) => setSavEnabled(e.target.value === 'true')}
            >
              <option value="true">ENABLED</option>
              <option value="false">NOT_APPLICABLE</option>
            </select>
          </label>
          <label className="workspace-field nidhi-p4-checkbox">
            <input
              type="checkbox"
              checked={savAllowZero}
              onChange={(e) => setSavAllowZero(e.target.checked)}
            />
            <span>{copy.ph4AllowZeroOpeningLabel}</span>
          </label>
          {!savEnabled && (
            <label className="workspace-field nidhi-field-span-all">
              <span>{copy.ph4NotApplicableReasonLabel}</span>
              <input
                className="form-control"
                value={savNaReason}
                onChange={(e) => setSavNaReason(e.target.value)}
                required
              />
            </label>
          )}
        </form>
      </ModalDialog>
    </div>
  );
}
