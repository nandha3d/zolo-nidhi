'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState, type FormEvent } from 'react';
import { signOut } from 'next-auth/react';
import PasswordInput from '@/components/ui/PasswordInput';
import {
  ConfirmDialog,
  DashboardIllustration,
  DataTable,
  InlineNotice,
  MetricStrip,
  PageHeader,
  SectionTabs,
  StatusBadge,
  type DataColumn,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_PROFILE_API_PATH, NIDHI_LOGIN_PATH } from '@/lib/nidhi/edition';

type ProfileData = {
  user: {
    id: string;
    name: string;
    username: string;
    email: string | null;
    phone: string;
    role: string;
  };
  activeBranch: { id: string; name: string; code: string | null };
  financialAuthority: { reviewerRole: 'maker' | 'checker' | null; isTeller: boolean };
  activeGrants: {
    id: string;
    role: string;
    branchId: string;
    expiresAt: string | null;
    reason: string;
    isDelegation: boolean;
  }[];
};

type ProfileTab = 'personal' | 'security' | 'authority';

export default function CustomerProfileClient({
  copy,
  roleLabels,
  activeBranchId,
  profile,
}: {
  copy: typeof en.nidhi;
  roleLabels: typeof en.roles;
  language: string;
  activeBranchId: string;
  profile: ProfileData;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [activeTab, setActiveTab] = useState<ProfileTab>('personal');
  const [revokeConfirmOpen, setRevokeConfirmOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const roleText = roleLabels[profile.user.role as keyof typeof roleLabels] ?? profile.user.role;
  const authorityParts = [
    profile.financialAuthority.reviewerRole === 'maker'
      ? copy.customerMaker
      : profile.financialAuthority.reviewerRole === 'checker'
        ? copy.customerChecker
        : null,
    profile.financialAuthority.isTeller ? copy.customerTeller : null,
  ].filter(Boolean);

  async function handlePasswordSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      setNotice({ error: true, message: copy.customerPasswordMismatch });
      return;
    }
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_PROFILE_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify({
          command: 'changePassword',
          currentPassword,
          newPassword,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || copy.readError);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setNotice({ error: false, message: copy.resetSuccessNotice });
      await signOut({ redirectTo: NIDHI_LOGIN_PATH });
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeSessions() {
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_PROFILE_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify({ command: 'revokeSessions' }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || copy.readError);
      setRevokeConfirmOpen(false);
      setNotice({ error: false, message: copy.customerSessionsRevoked });
      await signOut({ redirectTo: NIDHI_LOGIN_PATH });
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
    } finally {
      setBusy(false);
    }
  }

  const dateFmt = useWorkspaceFormats().timestamps;

  const metrics: MetricItem[] = [
    { id: 'role', label: copy.roleLabel, value: roleText, icon: 'badge' },
    {
      id: 'branch',
      label: copy.branch,
      value: `${profile.activeBranch.name}${profile.activeBranch.code ? ` (${profile.activeBranch.code})` : ''}`,
      icon: 'location_on',
    },
    {
      id: 'authority',
      label: copy.authorityRoleLabel,
      value: authorityParts.length > 0 ? authorityParts.join(' · ') : copy.customerNone,
      icon: 'verified_user',
    },
  ];

  const grantColumns: DataColumn<ProfileData['activeGrants'][number]>[] = [
    {
      key: 'role',
      label: copy.authorityRoleLabel,
      render: (grant) => (
        <StatusBadge
          status="ACTIVE"
          label={grant.role === 'maker' ? copy.customerMaker : grant.role === 'checker' ? copy.customerChecker : copy.customerTeller}
        />
      ),
    },
    { key: 'reason', label: copy.authorityReasonLabel, render: (grant) => grant.reason },
    {
      key: 'expiresAt',
      label: copy.delegationExpiryLabel,
      render: (grant) => (grant.expiresAt ? dateFmt.format(new Date(grant.expiresAt)) : '—'),
    },
  ];

  return (
    <div className="workspace-stack">
      <PageHeader
        as="h1"
        variant="banner"
        size="sm"
        title={copy.customerNavProfile}
        subtitle={`${profile.user.name} (@${profile.user.username})`}
        leading={<DashboardIllustration variant="vault-shield" size="sm" />}
        actions={
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setRevokeConfirmOpen(true)}>
            {copy.customerRevokeOwnSessionsBtn}
          </button>
        }
      />

      {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}

      <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.customerNavProfile} />

      <SectionTabs
        ariaLabel={copy.customerNavProfile}
        activeTab={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: 'personal', label: copy.customerProfileIdentityTitle, icon: 'person' },
          { id: 'security', label: copy.customerChangePasswordTitle, icon: 'lock' },
          { id: 'authority', label: copy.customerAuthorityGrantsTitle, count: profile.activeGrants.length, icon: 'verified_user' },
        ]}
      />

      {activeTab === 'personal' && (
        <section className="card workspace-panel" aria-labelledby="customer-profile-identity-title">
          <div className="card-header">
            <h2 id="customer-profile-identity-title">{copy.customerProfileIdentityTitle}</h2>
          </div>
          <dl className="nidhi-kv-grid">
            <div className="nidhi-kv-item"><dt>{copy.fullNameLabel}</dt><dd>{profile.user.name}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.username}</dt><dd>@{profile.user.username}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.phoneLabel}</dt><dd>{profile.user.phone}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.emailLabel}</dt><dd>{profile.user.email ?? '-'}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.roleLabel}</dt><dd>{roleText}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.branch}</dt><dd>{profile.activeBranch.name}{profile.activeBranch.code ? ` (${profile.activeBranch.code})` : ''}</dd></div>
            <div className="nidhi-kv-item"><dt>{copy.authorityRoleLabel}</dt><dd>{authorityParts.length > 0 ? authorityParts.join(' · ') : copy.customerNone}</dd></div>
          </dl>
        </section>
      )}

      {activeTab === 'security' && (
        <section className="card workspace-panel" aria-labelledby="customer-change-password-title">
          <div className="card-header">
            <h2 id="customer-change-password-title">{copy.customerChangePasswordTitle}</h2>
          </div>
          <form className="workspace-form-grid" onSubmit={(e) => void handlePasswordSubmit(e)}>
            <label className="workspace-field workspace-field--full">
              <span>{copy.customerCurrentPasswordLabel}</span>
              <PasswordInput
                className="form-control"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
                autoComplete="current-password"
              />
            </label>
            <label className="workspace-field">
              <span>{copy.newPasswordLabel}</span>
              <PasswordInput
                className="form-control"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                minLength={8}
                autoComplete="new-password"
              />
            </label>
            <label className="workspace-field">
              <span>{copy.customerConfirmPasswordLabel}</span>
              <PasswordInput
                className="form-control"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={8}
                autoComplete="new-password"
              />
            </label>
            <div className="workspace-form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {copy.resetPasswordBtn}
              </button>
            </div>
          </form>
        </section>
      )}

      {activeTab === 'authority' && (
        <section aria-labelledby="customer-own-grants-title">
          <h2 id="customer-own-grants-title" className="sr-only">{copy.customerAuthorityGrantsTitle}</h2>
          <DataTable
            copy={copy}
            rows={profile.activeGrants}
            columns={grantColumns}
            rowKey={(g) => g.id}
            caption={copy.customerAuthorityGrantsTitle}
            emptyTitle={copy.customerNoAuthorityGrants}
          />
        </section>
      )}

      <ConfirmDialog
        open={revokeConfirmOpen}
        onClose={() => setRevokeConfirmOpen(false)}
        onConfirm={() => void handleRevokeSessions()}
        title={copy.customerRevokeOwnSessionsBtn}
        message={`${profile.user.name} (@${profile.user.username})`}
        confirmLabel={copy.uiConfirm}
        cancelLabel={copy.uiCancel}
        danger
        busy={busy}
      />
    </div>
  );
}
