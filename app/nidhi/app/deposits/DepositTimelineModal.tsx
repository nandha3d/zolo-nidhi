'use client';

import { useEffect, useState } from 'react';
import {
  ActionLink,
  DataTable,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PanelCard,
  SectionTabs,
  StatusBadge,
  type DataColumn,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_DEPOSITS_API_PATH } from '@/lib/nidhi/edition';
import type { AccountTimelineRow, DepositAsOfMetrics } from '@/lib/nidhi/timeline';

type DepositTimelinePayload = {
  account: {
    id: string;
    accountNumber: string;
    kind: string;
    status: string;
    contractedAmount: string;
    annualRatePct: string;
    tenureMonths: number;
    openedOn: string;
    maturityDate: string;
    calculation: string;
    payoutFrequency: string;
    payoutOption: string | null;
    paymentModePreference: string | null;
    maturityInstruction: string | null;
  };
  member: {
    id: string;
    memberNumber: string;
    customerCode: string;
    name: string;
    kycStatus: string;
  };
  product: {
    code: string;
    name: string;
    versionCode: string;
  };
  metrics: {
    postedPrincipal: string;
    scheduledTotal: string;
    recognizedGrossAccrual: string;
    interestAlreadyPaid: string;
    contractualGrossInterest: string;
    actualProjectedInterest: string;
    overdueAmount: string;
    paidInstallmentCount: number;
    totalInstallmentCount: number;
    nextDueDate: string | null;
    nextDueAmount: string | null;
  };
  asOfMetrics?: DepositAsOfMetrics;
  timeline?: AccountTimelineRow[];
  installments: Array<{
    id: string;
    sequence: number;
    dueDate: string;
    expectedAmount: string;
    paidAmount: string;
    unpaidAmount: string;
    status: string;
    daysPastDue: number;
    lateFeeAccrued: string;
  }>;
};

type TimelineTab = 'timeline' | 'schedule' | 'details';

export default function DepositTimelineModal({
  copy,
  language,
  activeBranchId,
  businessDate,
  accountId,
  fullViewHref,
  onClose,
}: {
  copy: typeof en.nidhi;
  language: string;
  activeBranchId: string;
  businessDate: string;
  accountId: string | null;
  fullViewHref?: string;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<DepositTimelinePayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TimelineTab>('timeline');

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `${NIDHI_CUSTOMER_DEPOSITS_API_PATH}?accountId=${encodeURIComponent(accountId!)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}`,
          { headers: { 'x-branch-id': activeBranchId }, cache: 'no-store' },
        );
        const json = await res.json().catch(() => null);
        if (!cancelled) {
          if (!res.ok || !json?.data) {
            setError(typeof json?.error === 'string' ? json.error : copy.readError);
            setDetail(null);
          } else {
            setDetail(json.data as DepositTimelinePayload);
            setTab('timeline');
          }
        }
      } catch {
        if (!cancelled) {
          setError(copy.readError);
          setDetail(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [accountId, activeBranchId, businessDate, copy.readError]);

  if (!accountId) return null;

  const fmt = (val: string | number | null | undefined) => {
    const n = Number(val ?? 0);
    if (!Number.isFinite(n)) return '—';
    return new Intl.NumberFormat(language, { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(n);
  };

  const pdfHref = `${NIDHI_CUSTOMER_DEPOSITS_API_PATH}?accountId=${encodeURIComponent(accountId)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}&format=pdf`;
  const csvHref = `${NIDHI_CUSTOMER_DEPOSITS_API_PATH}?accountId=${encodeURIComponent(accountId)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}&format=csv`;

  const metrics: MetricItem[] = detail
    ? [
        {
          id: 'dep-principal',
          label: copy.timelineDepositedTillDate,
          value: fmt(detail.asOfMetrics?.totalDepositedTillDate ?? detail.metrics.postedPrincipal),
          icon: 'savings',
          tone: 'primary',
        },
        {
          id: 'dep-interest',
          label: copy.timelineInterestTillDate,
          value: fmt(detail.asOfMetrics?.calculatedInterestTillDate ?? detail.metrics.recognizedGrossAccrual),
          icon: 'percent',
          tone: 'warning',
        },
        {
          id: 'dep-accumulated',
          label: copy.timelineAccumulatedTillDate,
          value: fmt(detail.asOfMetrics?.accumulatedTillDate ?? detail.metrics.postedPrincipal),
          icon: 'account_balance_wallet',
          tone: 'success',
        },
        {
          id: 'dep-maturity',
          label: copy.timelineProjectedMaturity,
          value: fmt(detail.asOfMetrics?.projectedMaturityValue ?? detail.metrics.actualProjectedInterest),
          icon: 'trending_up',
          tone: 'info',
        },
      ]
    : [];

  const timelineCols: DataColumn<AccountTimelineRow>[] = [
    { key: 'date', label: copy.opsValueDate, sortValue: (r) => r.date, render: (r) => r.date },
    {
      key: 'event',
      label: copy.timelineEventLabel,
      render: (r) => (
        <div>
          <div className="workspace-cell-primary">{r.label}</div>
          <div className="workspace-cell-secondary"><code>{r.reference}</code></div>
        </div>
      ),
    },
    { key: 'deposit', label: copy.timelineDepositedTillDate, align: 'right', render: (r) => Number(r.depositAmount) > 0 ? fmt(r.depositAmount) : '—' },
    { key: 'withdraw', label: copy.timelinePaidCol, align: 'right', render: (r) => Number(r.withdrawalAmount) > 0 ? fmt(r.withdrawalAmount) : '—' },
    { key: 'int', label: copy.timelineInterestCol, align: 'right', render: (r) => Number(r.interestAmount) > 0 ? fmt(r.interestAmount) : '—' },
    { key: 'bal', label: copy.timelineRunningBalance, align: 'right', render: (r) => <strong>{fmt(r.accumulatedBalance)}</strong> },
    {
      key: 'status',
      label: copy.statusLabel,
      render: (r) => (
        <StatusBadge
          status={r.status === 'REVERSED' ? 'BLOCKED' : r.status === 'PAID' ? 'APPROVED' : 'INFO'}
          label={r.status}
          size="sm"
        />
      ),
    },
  ];

  const scheduleCols: DataColumn<DepositTimelinePayload['installments'][number]>[] = [
    { key: 'seq', label: '#', render: (r) => r.sequence },
    { key: 'dueDate', label: copy.opsValueDate, render: (r) => r.dueDate },
    { key: 'expected', label: copy.quoteTotalDue, align: 'right', render: (r) => fmt(r.expectedAmount) },
    { key: 'paid', label: copy.timelinePaidCol, align: 'right', render: (r) => fmt(r.paidAmount) },
    { key: 'unpaid', label: copy.timelineRunningBalance, align: 'right', render: (r) => <strong>{fmt(r.unpaidAmount)}</strong> },
    {
      key: 'status',
      label: copy.statusLabel,
      render: (r) => (
        <StatusBadge
          status={r.status === 'paid' ? 'APPROVED' : r.status === 'overdue' ? 'BLOCKED' : 'PENDING'}
          label={r.status}
          size="sm"
        />
      ),
    },
  ];

  const timelineRows = detail?.timeline ?? [];

  return (
    <ModalDialog
      open={Boolean(accountId)}
      onClose={onClose}
      closeLabel={copy.uiClose}
      size="lg"
      icon="savings"
      title={detail ? `${detail.account.accountNumber} · ${copy.timelineCompleteTitle}` : copy.timelineCompleteTitle}
      subtitle={
        detail
          ? `${detail.member.memberNumber} — ${detail.member.name} · ${detail.account.kind} · ${detail.account.annualRatePct}% p.a. · ${detail.account.tenureMonths}m`
          : undefined
      }
      headerExtra={fullViewHref ? (
        <ActionLink href={fullViewHref} variant="outline-pill" size="sm" icon="open_in_new">
          {copy.memberModalOpenFullBtn}
        </ActionLink>
      ) : undefined}
      footer={(
        <div className="nidhi-member-row-actions">
          <ActionLink href={pdfHref} variant="primary-pill" size="sm" icon="picture_as_pdf">
            PDF
          </ActionLink>
          <ActionLink href={csvHref} variant="outline-pill" size="sm" icon="download">
            CSV
          </ActionLink>
          {fullViewHref && (
            <ActionLink href={fullViewHref} variant="outline-pill" size="sm" icon="open_in_new">
              {copy.memberModalOpenFullBtn}
            </ActionLink>
          )}
        </div>
      )}
    >
      <div className="workspace-stack">
        {loading && <p className="workspace-muted">{copy.memberModalLoading}</p>}
        {error && <InlineNotice tone="danger" message={error} />}

        {detail && (
          <>
            <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.timelineCompleteTitle} />

            <SectionTabs
              ariaLabel={copy.timelineCompleteTitle}
              activeTab={tab}
              onChange={(next) => setTab(next as TimelineTab)}
              tabs={[
                { id: 'timeline', label: copy.uiTimeline, count: timelineRows.length, icon: 'timeline' },
                ...(detail.installments.length > 0
                  ? [{ id: 'schedule' as const, label: copy.dep.tabRdCollections, count: detail.installments.length, icon: 'calendar_month' }]
                  : []),
                { id: 'details', label: copy.dep.account360Title, icon: 'fact_check' },
              ]}
            />

            {tab === 'timeline' && (
              <DataTable
                copy={copy}
                rows={timelineRows}
                columns={timelineCols}
                rowKey={(r) => `${r.date}-${r.eventType}-${r.reference}`}
                caption={copy.timelineCompleteTitle}
                emptyTitle={copy.memberOnboarding.noAccounts}
              />
            )}

            {tab === 'schedule' && (
              <DataTable
                copy={copy}
                rows={detail.installments}
                columns={scheduleCols}
                rowKey={(r) => r.id}
                caption={copy.dep.tabRdCollections}
                emptyTitle={copy.memberOnboarding.noAccounts}
              />
            )}

            {tab === 'details' && (
              <PanelCard variant="outlined" size="sm" icon="description" title={copy.dep.account360Title}>
                <dl className="workspace-kv-list">
                  <div><dt>{copy.dep.schemeNameLabel}</dt><dd>{`${detail.product.name} (${detail.product.code})`}</dd></div>
                  <div><dt>{copy.opsValueDate}</dt><dd>{`${detail.account.openedOn} → ${detail.account.maturityDate}`}</dd></div>
                  <div><dt>{copy.annualRatePct}</dt><dd>{`${detail.account.annualRatePct}%`}</dd></div>
                  <div><dt>{copy.statusLabel}</dt><dd><StatusBadge status={detail.account.status.toUpperCase()} label={detail.account.status} size="sm" /></dd></div>
                  <div><dt>{copy.dep.paymentModeLabel}</dt><dd>{detail.account.paymentModePreference || '—'}</dd></div>
                  <div><dt>{copy.dep.maturityInstructionLabel}</dt><dd>{detail.account.maturityInstruction || '—'}</dd></div>
                </dl>
              </PanelCard>
            )}
          </>
        )}
      </div>
    </ModalDialog>
  );
}
