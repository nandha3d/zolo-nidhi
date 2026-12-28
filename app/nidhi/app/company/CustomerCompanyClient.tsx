'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  DashboardIllustration,
  DataTable,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PageHeader,
  SectionTabs,
  StatusBadge,
  type DataColumn,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { ReadinessCheckRow } from '@/lib/nidhi/activation';
import type { getNidhiCompanyAdminWorkspace } from '@/lib/nidhi/customerAdmin';
import type { getDepositReadiness } from '@/lib/nidhi/deposits/policyRevisions';
import { NIDHI_CUSTOMER_COMPANY_API_PATH, NIDHI_CUSTOMER_COMPANY_SETUP_PATH } from '@/lib/nidhi/edition';
import CustomerOrgGovernanceTab from './CustomerOrgGovernanceTab';

type CompanyProfile = {
  legalName: string;
  registrationNumber: string;
  address: string;
  supportEmail: string;
  supportPhone: string;
  timezone: string;
  fiscalYearStartMonth: number;
};

type BranchRow = { id: string; name: string; code: string | null; status: string };

type ReadinessSummary = {
  productionExecutionDisabled: true;
  subscription: { plan: string; status: string; premiumAccountingEnabled: boolean } | null;
  checks: ReadinessCheckRow[];
  governanceGates: ReadinessCheckRow[];
};

type CompanyTab = 'profile' | 'branches' | 'governance';

export default function CustomerCompanyClient({
  copy,
  activeBranchId,
  scopeQuery,
  profile,
  branches,
  readiness,
  orgGovernance,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
  scopeQuery?: string;
  language?: string;
  themeKey?: string;
  profile: CompanyProfile;
  branches: BranchRow[];
  readiness: ReadinessSummary;
  orgGovernance?: Awaited<ReturnType<typeof getNidhiCompanyAdminWorkspace>>['orgGovernance'];
  depositReadiness?: Awaited<ReturnType<typeof getDepositReadiness>>;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const validTabs: CompanyTab[] = ['profile', 'branches', 'governance'];
  const urlTab: CompanyTab =
    requestedTab === 'governance' && !orgGovernance
      ? 'profile'
      : validTabs.includes(requestedTab as CompanyTab)
        ? (requestedTab as CompanyTab)
        : 'profile';
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [activeTab, setActiveTab] = useState<CompanyTab>(urlTab);
  const [lastUrlTab, setLastUrlTab] = useState<CompanyTab>(urlTab);
  if (urlTab !== lastUrlTab) {
    setLastUrlTab(urlTab);
    setActiveTab(urlTab);
  }
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(searchParams.get('edit') === 'profile');

  const handleTabChange = (nextTab: CompanyTab) => {
    setActiveTab(nextTab);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', nextTab);
      window.history.replaceState(null, '', url.pathname + url.search);
    }
  };

  const activeBranches = branches.filter((b) => b.status === 'active').length;
  const setupHref = `${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}${scopeQuery ? `${scopeQuery.startsWith('?') ? scopeQuery : `?${scopeQuery}`}` : `?branch=${encodeURIComponent(activeBranchId)}`}`;

  async function postCompany(payload: Record<string, unknown>, onSuccess?: () => void) {
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_COMPANY_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || copy.readError);
      setNotice({ error: false, message: copy.dividendSaved });
      onSuccess?.();
      router.refresh();
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
    } finally {
      setBusy(false);
    }
  }

  function submitForm(event: FormEvent<HTMLFormElement>, build: (fd: FormData) => Record<string, unknown>, onSuccess?: () => void) {
    event.preventDefault();
    const form = event.currentTarget;
    void postCompany(build(new FormData(form)), () => {
      form.reset();
      onSuccess?.();
    });
  }

  const metrics: MetricItem[] = [
    {
      id: 'branches',
      label: copy.branch,
      value: `${activeBranches} / ${branches.length}`,
      icon: 'domain',
      onClick: () => handleTabChange('branches'),
    },
    {
      id: 'approvals',
      label: copy.customerOrgGovernanceTab,
      value: `${orgGovernance?.pendingOrgApprovals.length ?? 0}`,
      icon: 'pending_actions',
      onClick: orgGovernance ? () => handleTabChange('governance') : undefined,
    },
    {
      id: 'plan',
      label: copy.statusLabel,
      value: readiness.subscription ? `${readiness.subscription.plan} · ${readiness.subscription.status}` : copy.uiUnavailableLabel,
      unavailable: !readiness.subscription,
      icon: 'workspace_premium',
      onClick: () => handleTabChange('profile'),
    },
  ];

  const branchColumns: DataColumn<BranchRow>[] = [
    { key: 'name', label: copy.branchNameLabel, sortValue: (r) => r.name, render: (r) => <span className="workspace-cell-primary">{r.name}</span> },
    { key: 'code', label: copy.branchCodeLabel, sortValue: (r) => r.code ?? '', render: (r) => <code>{r.code ?? '-'}</code> },
    {
      key: 'status',
      label: copy.statusLabel,
      render: (r) => (
        <StatusBadge
          status={r.status === 'active' ? 'ACTIVE' : 'LOCKED'}
          label={r.status === 'active' ? copy.customerStatusActive : copy.customerStatusInactive}
        />
      ),
    },
  ];

  return (
    <div className="workspace-stack">
      <PageHeader
        as="h1"
        variant="banner"
        size="sm"
        title={copy.customerNavCompany}
        subtitle={profile.legalName}
        leading={<DashboardIllustration variant="company-pillar" size="sm" />}
        actions={<>
          <Link
            href={setupHref}
            className="btn btn-secondary"
            data-testid="company-setup-cta"
          >
            {copy.ph1NavCompanySetup}
          </Link>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              handleTabChange('profile');
              setProfileModalOpen(true);
            }}
          >
            {copy.editCompanyProfileBtn}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              handleTabChange('branches');
              setBranchModalOpen(true);
            }}
          >
            {copy.createBranchBtn}
          </button>
        </>}
      />

      {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}

      <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.customerNavCompany} />

      <SectionTabs
        ariaLabel={copy.customerNavCompany}
        activeTab={activeTab}
        onChange={handleTabChange}
        tabs={[
          { id: 'profile', label: copy.customerCompanyProfileTitle, icon: 'business' },
          { id: 'branches', label: copy.branch, count: branches.length, icon: 'domain' },
          ...(orgGovernance ? [{ id: 'governance' as const, label: copy.customerOrgGovernanceTab, icon: 'policy' }] : []),
        ]}
      />

      {activeTab === 'branches' && (
        <section id="panel-branches" role="tabpanel" aria-labelledby="tab-branches" className="card workspace-panel">
          <div className="card-header">
            <h2 id="customer-branches-title">{copy.createBranchTitle}</h2>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setBranchModalOpen(true)}>
              {copy.createBranchBtn}
            </button>
          </div>
          <DataTable
            copy={copy}
            rows={branches}
            columns={branchColumns}
            rowKey={(r) => r.id}
            caption={copy.createBranchTitle}
          />
        </section>
      )}

      {activeTab === 'profile' && (
        <section id="panel-profile" role="tabpanel" aria-labelledby="tab-profile" className="card workspace-panel">
          <div className="card-header">
            <h2 id="customer-company-profile-title">{copy.customerCompanyProfileTitle}</h2>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setProfileModalOpen(true)} data-testid="edit-company-profile-btn">
              {copy.editCompanyProfileBtn}
            </button>
          </div>
          <dl className="nidhi-kv-grid">
            <div className="nidhi-kv-item"><dt>{copy.legalEntityNameLabel}</dt><dd>{profile.legalName}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.customerRegNumberLabel}</dt><dd>{profile.registrationNumber || '-'}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.customerTimezoneLabel}</dt><dd>{profile.timezone}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.customerFiscalStartMonth}</dt><dd>{profile.fiscalYearStartMonth === 1 ? '1 (Jan - Dec)' : '4 (Apr - Mar)'}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.emailLabel}</dt><dd>{profile.supportEmail || '-'}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.phoneLabel}</dt><dd>{profile.supportPhone || '-'}</dd></div>
            <div className="nidhi-kv-item nidhi-kv-item--full"><dt>{copy.customerAddressLabel}</dt><dd>{profile.address || '-'}</dd></div>
          </dl>
        </section>
      )}

      {activeTab === 'governance' && orgGovernance && (
        <div id="panel-governance" role="tabpanel" aria-labelledby="tab-governance">
          <CustomerOrgGovernanceTab
            copy={copy}
            busy={busy}
            activeBranchId={activeBranchId}
            orgGovernance={orgGovernance}
            postCompany={postCompany}
          />
        </div>
      )}

      <ModalDialog
        open={branchModalOpen}
        onClose={() => setBranchModalOpen(false)}
        title={copy.createBranchTitle}
        icon="domain_add"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <div className="nidhi-compact-modal-actions">
            <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setBranchModalOpen(false)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="create-branch-modal-form" className="btn btn-primary" disabled={busy}>
              {copy.createBranchBtn}
            </button>
          </div>
        }
      >
        <form
          id="create-branch-modal-form"
          className="nidhi-compact-form-grid nidhi-compact-form-grid--2"
          onSubmit={(e) =>
            submitForm(
              e,
              (fd) => ({
                command: 'createBranch',
                name: String(fd.get('name') ?? '').trim(),
                code: String(fd.get('code') ?? '').trim().toUpperCase(),
              }),
              () => setBranchModalOpen(false),
            )
          }
        >
          <label className="workspace-field">
            <span>{copy.branchNameLabel}</span>
            <input name="name" className="form-control" required minLength={2} maxLength={80} />
          </label>
          <label className="workspace-field">
            <span>{copy.branchCodeLabel}</span>
            <input name="code" className="form-control" required minLength={2} maxLength={16} />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        title={copy.editCompanyProfileBtn}
        subtitle={profile.legalName}
        icon="business"
        size="lg"
        closeLabel={copy.uiClose}
        footer={
          <div className="nidhi-compact-modal-actions">
            <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setProfileModalOpen(false)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="company-profile-modal-form" className="btn btn-primary" disabled={busy}>
              {copy.customerSaveCompanyBtn}
            </button>
          </div>
        }
      >
        <form
          id="company-profile-modal-form"
          className="nidhi-compact-form-grid nidhi-compact-form-grid--3"
          data-testid="company-profile-modal-form"
          onSubmit={(e) =>
            submitForm(
              e,
              (fd) => ({
                command: 'updateCompanyProfile',
                legalName: String(fd.get('legalName') ?? '').trim(),
                registrationNumber: String(fd.get('registrationNumber') ?? '').trim(),
                address: String(fd.get('address') ?? '').trim(),
                supportEmail: String(fd.get('supportEmail') ?? '').trim(),
                supportPhone: String(fd.get('supportPhone') ?? '').trim(),
                timezone: String(fd.get('timezone') ?? 'Asia/Kolkata').trim(),
                fiscalYearStartMonth: Number(fd.get('fiscalYearStartMonth') ?? 4),
              }),
              () => setProfileModalOpen(false),
            )
          }
        >
          <label className="workspace-field nidhi-compact-span-2">
            <span>{copy.legalEntityNameLabel}</span>
            <input name="legalName" className="form-control" defaultValue={profile.legalName} required minLength={2} maxLength={120} />
          </label>
          <label className="workspace-field">
            <span>{copy.customerRegNumberLabel}</span>
            <input name="registrationNumber" className="form-control" defaultValue={profile.registrationNumber} maxLength={80} />
          </label>
          <label className="workspace-field">
            <span>{copy.customerTimezoneLabel}</span>
            <input name="timezone" className="form-control" defaultValue={profile.timezone} required maxLength={60} />
          </label>
          <label className="workspace-field">
            <span>{copy.customerFiscalStartMonth}</span>
            <select name="fiscalYearStartMonth" className="form-control" defaultValue={String(profile.fiscalYearStartMonth)}>
              <option value="4">4 (Apr - Mar)</option>
              <option value="1">1 (Jan - Dec)</option>
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.phoneLabel}</span>
            <input name="supportPhone" className="form-control" defaultValue={profile.supportPhone} maxLength={24} />
          </label>
          <label className="workspace-field">
            <span>{copy.emailLabel}</span>
            <input name="supportEmail" type="email" className="form-control" defaultValue={profile.supportEmail} />
          </label>
          <label className="workspace-field nidhi-compact-span-2">
            <span>{copy.customerAddressLabel}</span>
            <input name="address" className="form-control" defaultValue={profile.address} maxLength={240} />
          </label>
        </form>
      </ModalDialog>
    </div>
  );
}
