'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useEffect, useState } from 'react';
import Link from 'next/link';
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
import {
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_LENDING_API_PATH,
  NIDHI_CUSTOMER_MEMBERS_PATH,
} from '@/lib/nidhi/edition';
import type { AccountTimelineRow, LoanTimelineMetrics } from '@/lib/nidhi/timeline';

type LoanTimelinePayload = {
  asOf: string;
  loan: {
    id: string;
    securedLoanId: string;
    loanCode: string;
    status: string;
    npaBucket: string;
    npaDaysOverdue: number;
    startDate: string;
    maturityDate: string;
    tenureMonths: number;
    frequency: string;
    interestRate: string;
    dueInterest?: string;
    appliedRatePct?: string;
    penaltyRate: string;
    perInstalment: string;
    totalPayable: string;
    dbOutstandingPrincipal: string;
    funded: boolean;
    schemeVersionId: string | null;
  };
  member: {
    id: string;
    memberNumber: string;
    customerId: string;
    customerCode: string;
    name: string;
    kycStatus: string;
  };
  collateral: {
    class: string;
    reference: string;
    description: string;
    details: string;
    assessedValue: string;
    releaseStatus: string;
    linkedDepositAccountId: string | null;
  };
  metrics: LoanTimelineMetrics;
  timeline: AccountTimelineRow[];
  instalments: Array<{
    id: string;
    instalmentNo: number;
    dueDate: string;
    principalDue: string;
    interestDue: string;
    amountDue: string;
    amountPaid: string;
    balanceDue: string;
    status: string;
  }>;
  economicRestructure: {
    id: string;
    effectiveDate: string;
    carriedInterest: string;
    schedule: Array<{ instalmentNo: number; dueDate: string; principalComponent: string; interestComponent: string; totalDue: string }>;
  } | null;
  reschedules: Array<{
    id: string;
    version: number;
    shiftDays: number;
    reason: string;
    createdAt: string;
  }>;
  ledgerEvents: Array<{
    id: string;
    kind: string;
    sourceRef: string;
    businessDate: string;
    reversed: boolean;
  }>;
};

type TimelineTab = 'timeline' | 'schedule' | 'details';

export default function LoanTimelineModal({
  copy,
  activeBranchId,
  businessDate,
  loanId,
  fullViewHref,
  onClose,
}: {
  copy: typeof en.nidhi;
  language: string;
  activeBranchId: string;
  businessDate: string;
  loanId: string | null;
  fullViewHref?: string;
  onClose: () => void;
}) {
  const displayFormat = useWorkspaceFormats();
  const { amount: fmt } = useWorkspaceFormats();
  const [detail, setDetail] = useState<LoanTimelinePayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TimelineTab>('timeline');

  useEffect(() => {
    if (!loanId) return;
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `${NIDHI_CUSTOMER_LENDING_API_PATH}?loanId=${encodeURIComponent(loanId!)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}`,
          { headers: { 'x-branch-id': activeBranchId } },
        );
        const json = await res.json().catch(() => null);
        if (!cancelled) {
          if (!res.ok || !json?.data) {
            setError(json?.error || copy.readError);
            setDetail(null);
          } else {
            setDetail(json.data as LoanTimelinePayload);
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
  }, [loanId, activeBranchId, businessDate, copy.readError]);

  if (!loanId) return null;



  const pdfHref = `${NIDHI_CUSTOMER_LENDING_API_PATH}?loanId=${encodeURIComponent(loanId)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}&format=pdf`;
  const csvHref = `${NIDHI_CUSTOMER_LENDING_API_PATH}?loanId=${encodeURIComponent(loanId)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}&format=csv`;

  const metrics: MetricItem[] = detail
    ? [
        { id: 'disbursed', label: copy.timelineDisbursed, value: fmt(detail.metrics.totalDisbursedTillDate), icon: 'payments', tone: 'primary' },
        { id: 'interest-accrued', label: copy.timelineInterestTillDate, value: fmt(detail.metrics.calculatedInterestTillDate), icon: 'percent', tone: 'warning' },
        { id: 'total-paid', label: copy.timelineTotalPaid, value: fmt(detail.metrics.totalPaidTillDate), icon: 'task_alt', tone: 'success' },
        { id: 'accumulated-due', label: copy.timelineAccumulatedTillDate, value: fmt(detail.metrics.totalAccumulatedDueTillDate), icon: 'account_balance_wallet', tone: 'danger' },
      ]
    : [];

  if (detail?.loan.dueInterest !== undefined) {
    metrics.push({ id: 'interest-due', label: copy.uiCalendarInterestDue, value: fmt(detail.loan.dueInterest), icon: 'calendar_month', tone: 'warning' });
  }

  const timelineCols: DataColumn<AccountTimelineRow>[] = [
    { key: 'date', label: copy.opsValueDate, sortValue: (r) => r.date, render: (r) => displayFormat.calendarValue(r.date) },
    {
      key: 'event',
      label: copy.timelineEventLabel,
      render: (r) => (
        <div>
          <div className="workspace-cell-primary">{detail?.loan.schemeVersionId ? (
            r.eventType === 'REPAYMENT' ? copy.manualMatchLoanRepayment :
              r.eventType === 'INTEREST_ACCRUED' ? copy.timelineInterestTillDate : copy.timelineDisbursed
          ) : r.label}</div>
          <div className="workspace-cell-secondary"><code>{r.reference}</code></div>
        </div>
      ),
    },
    { key: 'disb', label: copy.timelineDisbursed, align: 'right', render: (r) => Number(r.depositAmount) > 0 ? fmt(r.depositAmount) : '—' },
    { key: 'paid', label: copy.timelinePaidCol, align: 'right', render: (r) => Number(r.withdrawalAmount) > 0 ? fmt(r.withdrawalAmount) : '—' },
    { key: 'int', label: copy.timelineInterestCol, align: 'right', render: (r) => Number(r.interestAmount) > 0 ? fmt(r.interestAmount) : '—' },
    { key: 'prinBal', label: copy.outstandingPrincipal, align: 'right', render: (r) => fmt(r.principalBalance) },
    { key: 'cumInt', label: copy.timelineCumulativeInterest, align: 'right', render: (r) => fmt(r.cumulativeInterest) },
    { key: 'accum', label: copy.timelineRunningBalance, align: 'right', render: (r) => <strong>{fmt(r.accumulatedBalance)}</strong> },
    { key: 'status', label: copy.statusLabel, render: (r) => <StatusBadge status={r.status === 'REVERSED' ? 'BLOCKED' : r.status === 'PAID' ? 'APPROVED' : 'INFO'} label={r.status} size="sm" /> },
  ];

  const scheduleCols: DataColumn<LoanTimelinePayload['instalments'][number]>[] = [
    { key: 'no', label: '#', render: (r) => r.instalmentNo },
    { key: 'dueDate', label: copy.opsValueDate, render: (r) => displayFormat.calendarValue(r.dueDate) },
    { key: 'prin', label: copy.quotePrincipalDue, align: 'right', render: (r) => fmt(r.principalDue) },
    { key: 'int', label: copy.quoteInterestDue, align: 'right', render: (r) => fmt(r.interestDue) },
    { key: 'total', label: copy.quoteTotalDue, align: 'right', render: (r) => fmt(r.amountDue) },
    { key: 'paid', label: copy.timelinePaidCol, align: 'right', render: (r) => fmt(r.amountPaid) },
    { key: 'bal', label: copy.timelineRunningBalance, align: 'right', render: (r) => <strong>{fmt(r.balanceDue)}</strong> },
    { key: 'status', label: copy.statusLabel, render: (r) => <StatusBadge status={r.status === 'paid' ? 'APPROVED' : r.status === 'overdue' ? 'BLOCKED' : 'PENDING'} label={r.status} size="sm" /> },
  ];

  return (
    <ModalDialog
      open={Boolean(loanId)}
      onClose={onClose}
      closeLabel={copy.uiClose}
      variant="wizard"
      size="lg"
      title={detail ? `${detail.loan.loanCode} · ${copy.timelineCompleteTitle}` : copy.timelineCompleteTitle}
      subtitle={detail ? `${detail.member.memberNumber} — ${detail.member.name} · ${detail.loan.interestRate}% p.a. · ${detail.loan.tenureMonths}m` : undefined}
      headerExtra={fullViewHref ? (
        <ActionLink href={fullViewHref} variant="outline-pill" size="sm" icon="open_in_new">
          {copy.memberModalOpenFullBtn}
        </ActionLink>
      ) : undefined}
    >
      <div className="workspace-stack">
        {loading && <p className="workspace-muted">{copy.uiUnavailableLabel}...</p>}
        {error && <InlineNotice tone="danger" message={error} />}

        {detail && (
          <>
            <div className="nidhi-timeline-topbar">
              <div className="workspace-row-actions">
                <Link
                  href={`${NIDHI_CUSTOMER_MEMBERS_PATH}?branch=${encodeURIComponent(activeBranchId)}&view=profile&memberId=${encodeURIComponent(detail.member.id)}`}
                  className="btn btn-secondary btn-sm"
                >
                  <span className="material-icons-outlined nidhi-icon--sm" aria-hidden="true">person</span>
                  {detail.member.name} ({detail.member.memberNumber})
                </Link>
                {detail.collateral.linkedDepositAccountId && (
                  <Link
                    href={`${NIDHI_CUSTOMER_DEPOSITS_PATH}?branch=${encodeURIComponent(activeBranchId)}&tab=accounts&accountId=${encodeURIComponent(detail.collateral.linkedDepositAccountId)}`}
                    className="btn btn-secondary btn-sm"
                  >
                    <span className="material-icons-outlined nidhi-icon--sm" aria-hidden="true">savings</span>
                    {detail.collateral.reference}
                  </Link>
                )}
                <StatusBadge status={detail.loan.status === 'active' ? 'APPROVED' : detail.loan.status === 'overdue' ? 'BLOCKED' : 'PENDING'} label={detail.loan.status} size="sm" />
              </div>
              <div className="workspace-row-actions">
                <ActionLink href={pdfHref} variant="primary-pill" size="sm" icon="picture_as_pdf">
                  {copy.customerDownloadPdfBtn}
                </ActionLink>
                <ActionLink href={csvHref} variant="outline-pill" size="sm" icon="download">
                  {copy.customerDownloadCsvBtn}
                </ActionLink>
              </div>
            </div>

            <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.timelineCompleteTitle} />

            <SectionTabs
              ariaLabel={copy.timelineCompleteTitle}
              activeTab={tab}
              onChange={(next) => setTab(next as TimelineTab)}
              tabs={[
                { id: 'timeline', label: copy.uiTimeline, count: detail.timeline.length, icon: 'timeline' },
                { id: 'schedule', label: copy.timelineRepaymentSchedule, count: detail.instalments.length, icon: 'calendar_month' },
                { id: 'details', label: copy.timelineLoanDetailsTitle, icon: 'fact_check' },
              ]}
            />

            {tab === 'timeline' && (
              <DataTable
                copy={copy}
                rows={detail.timeline}
                columns={timelineCols}
                rowKey={(r) => `${r.date}-${r.eventType}-${r.reference}`}
                caption={copy.timelineCompleteTitle}
                emptyTitle={copy.customerNoLoans}
              />
            )}

            {tab === 'schedule' && <div className="workspace-stack">
              {detail.economicRestructure && <PanelCard variant="outlined" size="md" icon="edit_calendar" title={copy.uiReplacementSchedule}>
                <dl className="workspace-kv-list">
                  <div><dt>{copy.opsValueDate}</dt><dd>{displayFormat.calendarValue(detail.economicRestructure.effectiveDate)}</dd></div>
                  <div><dt>{copy.uiCarriedLoanInterest}</dt><dd>{fmt(detail.economicRestructure.carriedInterest)}</dd></div>
                </dl>
                <DataTable copy={copy} rows={detail.economicRestructure.schedule} rowKey={row => String(row.instalmentNo)}
                  columns={[
                    { key: 'dueDate', label: copy.opsValueDate, render: row => displayFormat.calendarValue(row.dueDate) },
                    { key: 'principal', label: copy.quotePrincipalDue, align: 'right', render: row => fmt(row.principalComponent) },
                    { key: 'interest', label: copy.quoteInterestDue, align: 'right', render: row => fmt(row.interestComponent) },
                    { key: 'total', label: copy.quoteTotalDue, align: 'right', render: row => fmt(row.totalDue) },
                  ]} />
              </PanelCard>}
              <DataTable
                copy={copy}
                rows={detail.instalments}
                columns={detail.loan.schemeVersionId ? scheduleCols.filter(column => !['paid', 'bal', 'status'].includes(column.key)) : scheduleCols}
                rowKey={(r) => r.id}
                caption={copy.timelineRepaymentSchedule}
                emptyTitle={copy.customerNoLoans}
              />
            </div>}

            {tab === 'details' && (
              <div className="workspace-grid-2">
                <PanelCard variant="outlined" size="sm" icon="description" title={copy.timelineLoanDetailsTitle}>
                  <dl className="workspace-kv-list">
                    <div><dt>{copy.loanCode}</dt><dd>{detail.loan.loanCode}</dd></div>
                    <div><dt>{copy.opsValueDate}</dt><dd>{detail.loan.startDate} → {displayFormat.calendarValue(detail.loan.maturityDate)}</dd></div>
                    <div><dt>{copy.timelineDaysElapsed}</dt><dd>{detail.metrics.daysElapsed}</dd></div>
                    <div><dt>{copy.annualRatePct}</dt><dd>{detail.loan.interestRate}% ({detail.loan.frequency})</dd></div>
                    {detail.loan.appliedRatePct && <div><dt>{copy.uiLoanAppliedRate}</dt><dd>{detail.loan.appliedRatePct}%</dd></div>}
                    <div><dt>{copy.timelinePrincipalPaid}</dt><dd>{fmt(detail.metrics.principalPaidTillDate)}</dd></div>
                    <div><dt>{copy.timelineInterestPaid}</dt><dd>{fmt(detail.metrics.interestPaidTillDate)}</dd></div>
                    <div><dt>{copy.npaBucket}</dt><dd>{detail.loan.npaBucket} ({detail.loan.npaDaysOverdue}d)</dd></div>
                  </dl>
                </PanelCard>
                <PanelCard variant="outlined" size="sm" icon="verified_user" title={copy.collateralClass}>
                  <dl className="workspace-kv-list">
                    <div><dt>{copy.collateralClass}</dt><dd>{detail.collateral.class}</dd></div>
                    <div><dt>{copy.opsRequestRef}</dt><dd>{detail.collateral.reference}</dd></div>
                    <div><dt>{copy.notesLabel}</dt><dd>{detail.collateral.description}</dd></div>
                    <div><dt>{copy.collateralClass}</dt><dd>{detail.collateral.details}</dd></div>
                    <div><dt>{copy.requestedPrincipal}</dt><dd>{fmt(detail.collateral.assessedValue)}</dd></div>
                    <div><dt>{copy.statusLabel}</dt><dd><StatusBadge status="INFO" label={detail.collateral.releaseStatus} size="sm" /></dd></div>
                  </dl>
                </PanelCard>
              </div>
            )}
          </>
        )}
      </div>
    </ModalDialog>
  );
}
