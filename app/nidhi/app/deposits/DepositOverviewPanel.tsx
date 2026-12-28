'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import Link from 'next/link';
import { DataTable, StatusBadge, type DataColumn } from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_LENDING_PATH, NIDHI_CUSTOMER_MEMBERS_PATH } from '@/lib/nidhi/edition';
import {
  type DepositCopy,
  type DepositTabId,
  type DepositsWorkspaceData,
  type SetupSubTabId,
} from './depositTypes';

type AccountRow = DepositsWorkspaceData['accounts'][number];

export default function DepositOverviewPanel({
  copy,
  activeBranchId,
  reviewerRole,
  data,
  onNavigateTab,
  onOpenWizard,
  onSelectAccount,
}: {
  copy: DepositCopy;
  language: string;
  activeBranchId: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: DepositsWorkspaceData;
  onNavigateTab: (tab: DepositTabId, sub?: SetupSubTabId) => void;
  onOpenWizard: (kind?: 'FD' | 'RD') => void;
  onSelectAccount: (accountId: string) => void;
}) {
  const displayFormat = useWorkspaceFormats();
  const { amount: formatDepositInr } = useWorkspaceFormats();
  const d = copy.dep;
  const activeFdCount = data.products.filter((p) => p.kind === 'FD').length;
  const activeRdCount = data.products.filter((p) => p.kind === 'RD').length;
  const draftFdCount = data.productVersions.filter((v) => v.kind === 'FD' && !v.approved).length;
  const draftRdCount = data.productVersions.filter((v) => v.kind === 'RD' && !v.approved).length;

  const accountColumns: DataColumn<AccountRow>[] = [
    {
      key: 'accountNumber',
      label: d.depositAccountColLabel,
      sortValue: (r) => r.accountNumber,
      render: (r) => (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => onSelectAccount(r.id)}
        >
          {r.accountNumber}
        </button>
      ),
    },
    {
      key: 'kind',
      label: copy.customerTraceKindLabel,
      sortValue: (r) => r.kind,
      render: (r) => <strong>{r.kind}</strong>,
    },
    {
      key: 'memberName',
      label: d.memberColLabel,
      sortValue: (r) => r.memberNumber,
      render: (r) => (
        <div>
          <Link
            href={`${NIDHI_CUSTOMER_MEMBERS_PATH}?branch=${encodeURIComponent(activeBranchId)}&view=profile&memberId=${encodeURIComponent(r.memberId)}`}
            className="nidhi-cell-link nidhi-cell-link--primary"
          >
            {r.memberName}
          </Link>
          <div className="workspace-cell-secondary">
            <Link
              href={`${NIDHI_CUSTOMER_MEMBERS_PATH}?branch=${encodeURIComponent(activeBranchId)}&view=profile&memberId=${encodeURIComponent(r.memberId)}`}
              className="nidhi-cell-link"
            >
              {r.memberNumber}
            </Link>
          </div>
        </div>
      ),
    },
    {
      key: 'productCode',
      label: d.selectSchemeLabel,
      sortValue: (r) => r.productCode,
      render: (r) => `${r.productCode} · ${r.versionCode}`,
    },
    {
      key: 'contractedAmount',
      label: d.amountLabel,
      align: 'right',
      sortValue: (r) => Number(r.contractedAmount),
      render: (r) => formatDepositInr(r.contractedAmount),
    },
    {
      key: 'annualRate',
      label: d.annualRateShort,
      align: 'right',
      sortValue: (r) => Number(r.annualRate),
      render: (r) => `${r.annualRate}%`,
    },
    {
      key: 'maturityDate',
      label: d.maturityDateLabel,
      sortValue: (r) => r.maturityDate,
      render: (r) => displayFormat.calendarValue(r.maturityDate),
    },
    {
      key: 'status',
      label: copy.statusLabel,
      sortValue: (r) => r.status,
      render: (r) => (
        <StatusBadge
          status={r.status === 'active' ? 'ACTIVE' : r.status === 'approval_pending' ? 'PENDING' : r.status.toUpperCase()}
          label={r.status}
        />
      ),
    },
  ];

  return (
    <div className="workspace-stack">
      <div className="dep-grid-3">
        <div className="dep-card">
          <span className="dep-eyebrow">{d.activeFdSchemesLabel}</span>
          <div className="dep-metric">{activeFdCount}</div>
          <div className="dep-cardhead">
            <StatusBadge
              status={activeFdCount > 0 ? 'APPROVED' : 'PENDING'}
              label={activeFdCount > 0 ? d.readyBadge : `${draftFdCount} ${copy.policyPending}`}
            />
            <span className="workspace-cell-secondary">
              {d.activeRdSchemesLabel}: {activeRdCount} ({draftRdCount} {copy.policyPending})
            </span>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('schemes')}>
            {d.manageSchemesBtn}
          </button>
        </div>

        <div className="dep-card">
          <span className="dep-eyebrow">{d.totalPrincipalLabel}</span>
          <div className="dep-metric">{formatDepositInr(data.summary.totalPostedPrincipal)}</div>
          <div className="workspace-cell-secondary">
            FD: {formatDepositInr(data.summary.activeFdPrincipal)} · RD: {formatDepositInr(data.summary.activeRdPrincipal)}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('accounts')}>
            {d.tabAccounts}
          </button>
        </div>

        <div className="dep-card">
          <span className="dep-eyebrow">{d.headroomLabel}</span>
          <div className="dep-metric">
            {data.summary.availableHeadroom != null
              ? formatDepositInr(data.summary.availableHeadroom)
              : copy.uiUnavailableLabel}
          </div>
          <div className="workspace-cell-secondary">
            {d.maxLiabilityCapLabel}: {data.summary.companyDepositCap ? formatDepositInr(data.summary.companyDepositCap) : '—'}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('schemes', 'policy')}>
            {d.manageSchemesBtn}
          </button>
        </div>
      </div>

      <div className="dep-grid-3">
        <div className="dep-card">
          <span className="dep-eyebrow">{d.activeAccountsLabel}</span>
          <div className="dep-metric">{data.summary.activeFds + data.summary.activeRds}</div>
          <span className="workspace-cell-secondary">
            FD: {data.summary.activeFds} · RD: {data.summary.activeRds}
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('accounts')}>
            {d.tabAccounts}
          </button>
        </div>

        <div className="dep-card">
          <span className="dep-eyebrow">{d.pendingAppsLabel}</span>
          <div className="dep-metric">{data.summary.applicationsAwaitingReview}</div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('applications')}>
            {d.tabApplications}
          </button>
        </div>

        <div className="dep-card">
          <span className="dep-eyebrow">{d.overdueRdsLabel} / {d.maturingSoonLabel}</span>
          <div className="dep-metric">{data.summary.rdDuesToday} / {data.summary.maturingNext30d}</div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('rd')}>
            {d.tabRdCollections}
          </button>
        </div>
      </div>

      {(!data.readiness.fdReady || !data.readiness.rdReady || activeFdCount === 0 || activeRdCount === 0) && (
        <div className="dep-callout dep-callout--warn" role="status">
          <div>
            <strong>{d.readinessTitle}</strong>
            <p className="workspace-cell-secondary">{d.readinessSub}</p>
          </div>
          <div className="workspace-row-actions">
            <button type="button" className="btn btn-primary" onClick={() => onNavigateTab('schemes', 'readiness')}>
              {d.manageSchemesBtn}
            </button>
          </div>
        </div>
      )}

      <div className="dep-callout">
        <div>
          <strong>{d.eyebrowOps}</strong>
          <p className="workspace-cell-secondary">{d.lendingCrossLinkNote}</p>
        </div>
        <div className="workspace-row-actions">
          {reviewerRole === 'maker' && (activeFdCount > 0 || activeRdCount > 0) && (
            <button type="button" className="btn btn-primary" onClick={() => onOpenWizard(activeFdCount > 0 ? 'FD' : 'RD')}>
              {d.openNewDepositBtn}
            </button>
          )}
          <Link className="btn btn-secondary" href={`${NIDHI_CUSTOMER_LENDING_PATH}?branch=${encodeURIComponent(activeBranchId)}`}>
            {d.goToLendingBtn}
          </Link>
        </div>
      </div>

      <DataTable
        copy={copy}
        rows={data.accounts}
        columns={accountColumns}
        rowKey={(r) => r.id}
        caption={d.tabAccounts}
      />
    </div>
  );
}
