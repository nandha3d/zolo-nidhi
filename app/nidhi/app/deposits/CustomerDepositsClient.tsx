'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { DepositCommandOptions } from './depositTypes';
import {
  ActionButton,
  DataTable,
  ModalDialog,
  InlineNotice,
  SectionTabs,
  StatusBadge,
  type DataColumn,
} from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_DEPOSITS_API_PATH, NIDHI_CUSTOMER_MEMBERS_PATH } from '@/lib/nidhi/edition';
import DepositAccountWorkspace from './DepositAccountWorkspace';
import DepositInterestPayoutPanel from './DepositInterestPayoutPanel';
import DepositMaturityClosurePanel from './DepositMaturityClosurePanel';
import DepositOverviewPanel from './DepositOverviewPanel';
import DepositReportsMigrationPanel from './DepositReportsMigrationPanel';
import DepositSetupWorkspace from './DepositSetupWorkspace';
import OpenDepositWizard from './OpenDepositWizard';
import SavingsWorkspacePanel from './SavingsWorkspacePanel';
import {
  normalizeDepositTab,
  normalizeSetupSubTab,
  type DepositCopy,
  type DepositTabId,
  type DepositsWorkspaceData,
  type SetupSubTabId,
} from './depositTypes';

type AccountRow = DepositsWorkspaceData['accounts'][number];

export default function CustomerDepositsClient({
  copy,
  language,
  activeBranchId,
  activeBranchName,
  companyName,
  businessDate,
  reviewerRole,
  data,
  initialMember,
  initialKind,
  initialTab,
  initialSub,
  initialAccountId,
  initialVersionId,
  initialRevisionId,
  initialWorkflowRequestId,
}: {
  copy: DepositCopy;
  language: string;
  activeBranchId: string;
  activeBranchName?: string;
  companyName?: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: DepositsWorkspaceData;
  initialMember?: string;
  initialKind?: 'FD' | 'RD' | 'SAVINGS';
  initialTab?: string;
  initialSub?: string;
  initialAccountId?: string;
  initialVersionId?: string;
  initialRevisionId?: string;
  initialWorkflowRequestId?: string;
}) {
  const displayFormat = useWorkspaceFormats();
  const { amount: formatDepositInr } = useWorkspaceFormats();
  const d = copy.dep;
  const router = useRouter();
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);

  const resolvedInitialTab: DepositTabId = initialAccountId
    ? 'accounts'
    : initialVersionId || initialRevisionId
      ? 'schemes'
      : normalizeDepositTab(initialTab);
  const resolvedInitialSub: SetupSubTabId = initialRevisionId
    ? 'policy'
    : initialVersionId
      ? 'builder'
      : normalizeSetupSubTab(initialSub);

  const [activeTab, setActiveTab] = useState<DepositTabId>(resolvedInitialTab);
  const [setupSubTab, setSetupSubTab] = useState<SetupSubTabId>(resolvedInitialSub);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(initialAccountId ?? null);
  const [wizardOpen, setWizardOpen] = useState<boolean>(Boolean(initialMember) && reviewerRole === 'maker');
  const [wizardKind, setWizardKind] = useState<'FD' | 'RD' | 'SAVINGS' | undefined>(initialKind);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();

  // Savings Drawer states (preserved wp23 continuity)
  const [savMemberId, setSavMemberId] = useState(initialMember ?? data.approvedMembers[0]?.id ?? '');
  const [savAccNo, setSavAccNo] = useState(data.savingsAccounts[0]?.accountNumber ?? '');
  const [savAmount, setSavAmount] = useState('');
  const [savingsDrawerOpen, setSavingsDrawerOpen] = useState(initialKind === 'SAVINGS');

  void initialWorkflowRequestId;
  void activeBranchName;

  async function runCommand(
    payload: Record<string, unknown>,
    options?: DepositCommandOptions,
  ): Promise<Record<string, unknown> | null> {
    setBusy(true);
    if (!options?.silent) setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_DEPOSITS_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || copy.readError);
      if (options?.successMessage) {
        setNotice({ error: false, message: options.successMessage });
      }
      if (!options?.silent) router.refresh();
      return (json?.data as Record<string, unknown>) ?? null;
    } catch (err) {
      const message = err instanceof Error ? err.message : copy.readError;
      const localized = message === 'NIDHI_CLAIM_TAX_REALLOCATION_TOTALS' ? copy.uiClaimTaxTotalsMismatch
        : message === 'NIDHI_CLAIM_TAX_REALLOCATION_REQUIRED' ? copy.uiClaimTaxApprovalRequired
          : message.startsWith('NIDHI_CLAIM_TAX_REALLOCATION_') ? copy.uiClaimTaxReviewError : message;
      if (options?.onError) options.onError(localized);
      else setNotice({ error: true, message: localized });
      return null;
    } finally {
      setBusy(false);
    }
  }

  function openAccount360(accountId: string) {
    setWizardOpen(false);
    setSelectedAccountId(accountId);
    setActiveTab('accounts');
  }

  function handleNavigateTab(tab: DepositTabId, sub?: SetupSubTabId) {
    setWizardOpen(false);
    if (tab !== 'accounts') setSelectedAccountId(null);
    setActiveTab(tab);
    if (sub) setSetupSubTab(sub);
  }

  const applicationRows = data.accounts.filter((a) =>
    ['draft', 'approval_pending', 'returned', 'approved', 'rejected'].includes(a.status),
  );
  const rdAccounts = data.accounts.filter((a) => a.kind === 'RD');

  const accountColumns: DataColumn<AccountRow>[] = [
    {
      key: 'accountNumber',
      label: d.depositAccountColLabel,
      sortValue: (r) => r.accountNumber,
      render: (r) => (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => openAccount360(r.id)}>
          {r.accountNumber}
        </button>
      ),
    },
    { key: 'kind', label: copy.customerTraceKindLabel, sortValue: (r) => r.kind, render: (r) => r.kind },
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
    { key: 'productCode', label: d.selectSchemeLabel, render: (r) => `${r.productCode}:${r.versionCode}` },
    {
      key: 'contractedAmount',
      label: d.amountLabel,
      align: 'right',
      sortValue: (r) => Number(r.contractedAmount),
      render: (r) => formatDepositInr(r.contractedAmount),
    },
    {
      key: 'postedPrincipal',
      label: copy.customerPostedPrincipalLabel,
      align: 'right',
      sortValue: (r) => Number(r.postedPrincipal),
      render: (r) => formatDepositInr(r.postedPrincipal),
    },
    { key: 'maturityDate', label: d.maturityDateLabel, render: (r) => displayFormat.calendarValue(r.maturityDate) },
    {
      key: 'status',
      label: copy.statusLabel,
      sortValue: (r) => r.status,
      render: (r) => {
        const badgeStatus = r.status === 'active'
          ? 'APPROVED'
          : r.status === 'closed'
            ? 'CLOSED'
            : 'PENDING';
        const badgeLabel = r.status === 'active'
          ? copy.customerStatusActive
          : r.status === 'funding_pending'
            ? copy.fundingPending
            : r.status === 'closed'
              ? copy.customerPeriodClosed
              : r.status.replace(/_/g, ' ');
        return <StatusBadge status={badgeStatus} label={badgeLabel} size="sm" />;
      },
    },
  ];

  const depositQuickActions = (
    <>
      <ActionButton
        type="button"
        variant="outline-pill"
        size="sm"
        icon="savings"
        onClick={() => setSavingsDrawerOpen(true)}
      >
        {copy.memberOnboarding.savings}
      </ActionButton>
      <ActionButton
        type="button"
        variant="outline-pill"
        size="sm"
        icon="tune"
        onClick={() => handleNavigateTab('schemes', 'readiness')}
      >
        {d.manageSchemesBtn}
      </ActionButton>
      {reviewerRole === 'maker' && data.products.length > 0 && (
        <ActionButton
          type="button"
          variant="primary-pill"
          size="sm"
          icon="add"
          onClick={() => {
            setSelectedAccountId(null);
            setWizardKind(undefined);
            setWizardOpen(true);
          }}
        >
          {d.openNewDepositBtn}
        </ActionButton>
      )}
    </>
  );

  return (
    <div className="workspace-stack" data-deposits-hydrated={hydrated ? '1' : undefined}>
      <h1 className="sr-only">{copy.customerNavDeposits}</h1>

      {notice && (
        <InlineNotice
          tone={notice.error ? 'danger' : 'success'}
          message={notice.message}
          onDismiss={() => setNotice(undefined)}
          dismissLabel={copy.uiClose}
        />
      )}

      {!wizardOpen && (
        <>
          <div className="nidhi-compact-actions">{depositQuickActions}</div>
          <SectionTabs
            ariaLabel={copy.customerNavDeposits}
            activeTab={activeTab}
            onChange={(next) => handleNavigateTab(next as DepositTabId)}
            tabs={[
              { id: 'overview', label: d.tabOverview, icon: 'dashboard' },
              { id: 'accounts', label: d.tabAccounts, count: data.accounts.length, icon: 'account_balance_wallet' },
              { id: 'applications', label: d.tabApplications, count: applicationRows.length, icon: 'assignment' },
              { id: 'rd', label: d.tabRdCollections, count: rdAccounts.length, icon: 'event_repeat' },
              { id: 'payouts', label: d.tabInterestPayouts, count: data.payoutBatches.length, icon: 'payments' },
              { id: 'maturity', label: d.tabMaturityClosure, count: data.settlements.length, icon: 'event_available' },
              { id: 'certificates', label: d.tabCertificates, count: data.certificates.length, icon: 'verified' },
              { id: 'reports', label: d.tabReportsImports, icon: 'summarize' },
              { id: 'schemes', label: d.tabSchemesSettings, count: data.productVersions.length, icon: 'tune' },
              { id: 'savings', label: copy.memberOnboarding.savings, count: data.savingsAccounts.length, icon: 'savings' },
            ]}
          />
        </>
      )}

      {wizardOpen ? (
        <OpenDepositWizard
          copy={copy}
          language={language}
          activeBranchId={activeBranchId}
          businessDate={businessDate}
          reviewerRole={reviewerRole}
          data={data}
          initialMember={initialMember}
          initialKind={wizardKind}
          busy={busy}
          runCommand={runCommand}
          headerActions={depositQuickActions}
          onCreatedAccount={(id) => openAccount360(id)}
          onCancel={() => setWizardOpen(false)}
        />
      ) : (
        <>
          {activeTab === 'overview' && (
            <DepositOverviewPanel
              copy={copy}
              language={language}
              activeBranchId={activeBranchId}
              reviewerRole={reviewerRole}
              data={data}
              onNavigateTab={handleNavigateTab}
              onOpenWizard={(k) => { setWizardKind(k); setWizardOpen(true); }}
              onSelectAccount={openAccount360}
            />
          )}

          {activeTab === 'accounts' && (
            selectedAccountId ? (
              <DepositAccountWorkspace
                copy={copy}
                language={language}
                activeBranchId={activeBranchId}
                activeBranchName={activeBranchName}
                businessDate={businessDate}
                companyName={companyName ?? ''}
                reviewerRole={reviewerRole}
                accountId={selectedAccountId}
                bankAccounts={data.bankAccounts}
                bankLines={data.bankLines}
                busy={busy}
                runCommand={runCommand}
                onBack={() => setSelectedAccountId(null)}
                onGoToMaturity={(id) => {
                  setSelectedAccountId(null);
                  setActiveTab('maturity');
                  void id;
                }}
              />
            ) : (
              <DataTable
                copy={copy}
                rows={data.accounts}
                columns={accountColumns}
                rowKey={(r) => r.id}
                caption={d.tabAccounts}
              />
            )
          )}

          {activeTab === 'applications' && (
            <DataTable
              copy={copy}
              rows={applicationRows}
              columns={accountColumns}
              rowKey={(r) => r.id}
              caption={d.tabApplications}
            />
          )}

          {activeTab === 'rd' && (
            <DataTable
              copy={copy}
              rows={rdAccounts}
              columns={accountColumns}
              rowKey={(r) => r.id}
              caption={d.tabRdCollections}
            />
          )}

          {activeTab === 'payouts' && (
            <DepositInterestPayoutPanel
              copy={copy}
              language={language}
              activeBranchId={activeBranchId}
              businessDate={businessDate}
              reviewerRole={reviewerRole}
              data={data}
              busy={busy}
              runCommand={runCommand}
            />
          )}

          {activeTab === 'maturity' && (
            <DepositMaturityClosurePanel
              copy={copy}
              language={language}
              activeBranchId={activeBranchId}
              businessDate={businessDate}
              reviewerRole={reviewerRole}
              data={data}
              initialAccountId={selectedAccountId ?? undefined}
              busy={busy}
              runCommand={runCommand}
            />
          )}

          {activeTab === 'certificates' && (
            <div className="dep-card">
              <h2>{d.tabCertificates} ({data.certificates.length})</h2>
              <div className="nidhi-table-scroll">
                <table className="nidhi-table">
                  <thead>
                    <tr>
                      <th>Serial</th>
                      <th>{copy.customerTraceKindLabel}</th>
                      <th>Version / Reprints</th>
                      <th>Checksum</th>
                      <th>{copy.statusLabel}</th>
                      <th>{copy.customerActionsLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.certificates.map((cert) => (
                      <tr key={cert.id}>
                        <td><code>{cert.serialNumber}</code></td>
                        <td>{cert.kind}</td>
                        <td>v{cert.versionNo} · #{cert.reprintCount}</td>
                        <td><code>{cert.renderedBytesChecksum.slice(0, 12)}...</code></td>
                        <td><StatusBadge status={cert.status === 'ACTIVE' ? 'APPROVED' : 'PENDING'} label={cert.status} /></td>
                        <td>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openAccount360(cert.accountId)}>
                            {d.account360Title}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'reports' && (
            <DepositReportsMigrationPanel
              copy={copy}
              activeBranchId={activeBranchId}
              businessDate={businessDate}
              reviewerRole={reviewerRole}
              data={data}
              busy={busy}
              runCommand={runCommand}
            />
          )}

          {activeTab === 'schemes' && (
            <DepositSetupWorkspace
              copy={copy}
              language={language}
              activeBranchId={activeBranchId}
              businessDate={businessDate}
              reviewerRole={reviewerRole}
              data={data}
              subTab={setupSubTab}
              initialKind={initialKind}
              initialVersionId={initialVersionId}
              initialRevisionId={initialRevisionId}
              busy={busy}
              runCommand={runCommand}
              onChangeSubTab={setSetupSubTab}
            />
          )}

          {activeTab === 'savings' && (
            <SavingsWorkspacePanel
              copy={copy}
              language={language}
              businessDate={businessDate}
              reviewerRole={reviewerRole}
              data={data}
              busy={busy}
              runCommand={runCommand}
            />
          )}
        </>
      )}

      {/* Savings Quick Drawer (wp23 continuity) */}
      <ModalDialog
        open={savingsDrawerOpen}
        onClose={() => setSavingsDrawerOpen(false)}
        title={copy.memberOnboarding.savings}
        icon="savings"
        size="md"
        closeLabel={copy.uiClose}
      >
        <div className="workspace-stack">
          <div className="workspace-form-grid">
            <label className="workspace-field"><span>{d.memberColLabel}</span>
              <select className="form-control" value={savMemberId} onChange={(e) => setSavMemberId(e.target.value)}>
                {data.approvedMembers.map((m) => (
                  <option key={m.id} value={m.id}>{m.memberNumber} — {m.name}</option>
                ))}
              </select></label>
            <label className="workspace-field"><span>{d.depositAccountColLabel}</span>
              <input className="form-control" value={savAccNo} onChange={(e) => setSavAccNo(e.target.value)} /></label>
            <label className="workspace-field"><span>{d.amountLabel}</span>
              <input className="form-control" value={savAmount} onChange={(e) => setSavAmount(e.target.value)} /></label>
          </div>
          {reviewerRole === 'maker' && (
            <div className="workspace-row-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !savMemberId}
                onClick={() => void runCommand({ command: 'openSavingsAccount', memberProfileId: savMemberId, accountNumber: savAccNo }, { successMessage: d.approvalRecordedBadge })}
              >
                {d.savingsOpenBtn}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void runCommand({ command: 'postSavingsDeposit', accountNumber: savAccNo, amount: savAmount, mode: 'CASH' }, { successMessage: d.approvalRecordedBadge })}
              >
                {d.savingsDepositBtn}
              </button>
            </div>
          )}
        </div>
      </ModalDialog>
    </div>
  );
}
