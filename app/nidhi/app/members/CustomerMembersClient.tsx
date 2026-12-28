'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useWorkflowRequestKey } from '@/components/nidhi/workflow/requestKey';

import { useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import EmbeddedComplianceSubmitter from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import {
  ActionButton,
  DashboardIllustration,
  DataTable,
  DetailLayout,
  Drawer,
  FilterBar,
  InlineNotice,
  MetricStrip,
  PageHeader,
  SectionTabs,
  StatusBadge,
  type DataColumn,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_MEMBERS_API_PATH } from '@/lib/nidhi/edition';
import CustomerMembersKycPanel from './CustomerMembersKycPanel';

const subscribeToHydration = () => () => {};

type MemberRow = {
  id: string;
  memberNumber: string;
  membershipStatus: string;
  dateOfBirth: string;
  joinedAt: string | null;
  customerId: string;
  customerCode: string;
  name: string;
  maskedPhone: string;
  kycStatus: string;
  nomineeCount: number;
  depositCount: number;
  loanCount: number;
  shareCount: number;
};

type CandidateCustomer = {
  id: string;
  customerCode: string;
  name: string;
  kycStatus: string;
};

type ShareTerms = {
  id: string;
  nominalValue: string;
  minimumFdShares: number;
  minimumRdShares: number;
  minimumAge: number;
} | null;

type PolicyDecisionOption = {
  id: string;
  command: string;
  subjectRef: string;
  status: string;
  consumed: boolean;
  evaluatedAt: string;
};

type NomineeRow = {
  id: string;
  memberProfileId: string;
  revision: string;
  nomineeNumber: number;
  nomineeRef: string;
  relationship: string;
  sharePct: string;
  effectiveFrom: string;
  verified: boolean;
};

type MemberDetail = {
  id: string;
  memberNumber: string;
  membershipStatus: string;
  dateOfBirth: string;
  joinedAt: string | null;
  customerCode: string;
  name: string;
  maskedPhone: string;
  kycStatus: string;
  netShareCount?: number;
  nominees: {
    id: string;
    revision: string;
    nomineeNumber: number;
    nomineeRef: string;
    relationship: string;
    sharePct: string;
    effectiveFrom: string;
    verified: boolean;
    hasProof: boolean;
  }[];
  allotments: {
    id: string;
    certificateNo: string;
    shareCount: number;
    paidAmount: string;
    allotmentDate: string;
  }[];
  deposits: {
    id: string;
    accountNumber: string;
    kind: string;
    status: string;
    contractedAmount: string;
    postedPrincipal?: string;
    accruedInterest?: string;
  }[];
  loans: {
    id: string;
    loanCode: string;
    status: string;
    principal: string;
    outstandingPrincipal: string;
  }[];
};

type MembersTab = 'directory' | 'candidates' | 'nominees' | 'governance';
type DetailTab = 'overview' | 'nominees' | 'portfolio';

export default function CustomerMembersClient({
  copy,
  language,
  activeBranchId,
  businessDate,
  reviewerRole,
  shareTerms,
  candidateCustomers,
  policyDecisions,
  nominees,
  members,
  focusedWorkflow,
  focusedMemberId,
}: {
  copy: typeof en.nidhi;
  language: string;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  shareTerms: ShareTerms;
  candidateCustomers: CandidateCustomer[];
  policyDecisions: PolicyDecisionOption[];
  nominees: NomineeRow[];
  members: MemberRow[];
  focusedWorkflow?: 'governance' | 'nominees';
  focusedMemberId?: string;
}) {
  const displayFormat = useWorkspaceFormats();
  const router = useRouter();
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [activeTab, setActiveTab] = useState<MembersTab>(focusedWorkflow ?? 'directory');
  const [detailTab, setDetailTab] = useState<DetailTab>('overview');
  const [newMemberOpen, setNewMemberOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [selectedDetail, setSelectedDetail] = useState<MemberDetail | null>(null);
  const [nomineeReviewMemberId, setNomineeReviewMemberId] = useState(focusedMemberId ?? '');
  const [nomineeReviewRevision, setNomineeReviewRevision] = useState(nominees[0]?.revision ?? '');
  const [exitMemberId, setExitMemberId] = useState(focusedMemberId ?? members.find((m) => m.membershipStatus === 'approved')?.id ?? '');
  const exitKey = useWorkflowRequestKey();
  const [exitType, setExitType] = useState<'VOLUNTARY_EXIT' | 'DECEASED_TRANSMISSION'>('VOLUNTARY_EXIT');
  const [admitDrawerMember, setAdmitDrawerMember] = useState<MemberRow | null>(null);

  const numbers = useWorkspaceFormats().numbers;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return members.filter((m) => {
      if (statusFilter !== 'all' && m.membershipStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        m.memberNumber.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        m.customerCode.toLowerCase().includes(q)
      );
    });
  }, [members, query, statusFilter]);

  const activeFilterCount = (query.trim() ? 1 : 0) + (statusFilter !== 'all' ? 1 : 0);
  void policyDecisions;

  async function sendMemberCommand(payload: Record<string, unknown>, onSuccess?: (data: unknown) => void, proof?: File) {
    setBusy(true);
    setNotice(undefined);
    try {
      const headers: Record<string, string> = { 'x-branch-id': activeBranchId };
      let body: FormData | string;
      if (proof) {
        const { command: _command, ...proposal } = payload;
        body = new FormData();
        body.set('proposal', JSON.stringify(proposal));
        body.set('proof', proof);
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(payload);
      }
      const res = await fetch(NIDHI_CUSTOMER_MEMBERS_API_PATH, {
        method: 'POST',
        headers,
        body,
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(proof ? copy.customerNomineeProofUploadFailed : json?.error || copy.readError);
      onSuccess?.(json?.data);
      if (payload.command !== 'getMemberDetail') {
        setNotice({ error: false, message: copy.customerReviewSaved });
        router.refresh();
      }
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      const friendly: Record<string, string> = {
        NIDHI_KYC_EVIDENCE_REQUIRED: 'Supporting KYC document must be uploaded by the Maker before verification.',
        NIDHI_SELF_APPROVAL_PROHIBITED: 'You cannot verify KYC for a candidate or document you submitted yourself.',
        NIDHI_KYC_DOC_FORMAT_INVALID: 'Document number format is invalid for the selected document type.',
        NIDHI_KYC_DOC_EXPIRED: 'Document expiry date is in the past; upload a valid unexpired document.',
        NIDHI_KYC_DOC_MISMATCH: 'Document number does not match the Maker-submitted identity details.',
      };
      setNotice({ error: true, message: friendly[code] || code || copy.readError });
    } finally {
      setBusy(false);
    }
  }

  async function submitApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fd = new FormData(form);
    await sendMemberCommand(
      {
        command: 'submitMembership',
        customerId: String(fd.get('customerId') ?? ''),
        memberNumber: String(fd.get('memberNumber') ?? '').trim(),
        dateOfBirth: String(fd.get('dateOfBirth') ?? ''),
      },
      () => {
        form.reset();
        setNewMemberOpen(false);
      },
    );
  }

  async function submitNomineeProposal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fd = new FormData(form);
    const proof = fd.get('nomineeProof');
    if (!(proof instanceof File) || !proof.size) {
      setNotice({ error: true, message: copy.customerNomineeProofUploadFailed });
      return;
    }
    const minor = fd.get('minor') === 'true';
    const guardianRef = String(fd.get('guardianRef') ?? '').trim();
    await sendMemberCommand(
      {
        command: 'proposeNominees',
        memberProfileId: String(fd.get('memberProfileId') ?? ''),
        revision: String(fd.get('revision') ?? '').trim(),
        effectiveFrom: String(fd.get('effectiveFrom') ?? businessDate),
        nominees: [
          {
            nomineeRef: String(fd.get('nomineeRef') ?? '').trim(),
            relationship: String(fd.get('relationship') ?? '').trim(),
            sharePct: String(fd.get('sharePct') ?? '').trim(),
            minor,
            ...(minor && guardianRef ? { guardianRef } : {}),
          },
        ],
      },
      () => form.reset(),
      proof,
    );
  }

  async function downloadNomineeProof(memberId: string, revision: string) {
    setBusy(true);
    setNotice(undefined);
    try {
      const params = new URLSearchParams({ memberId, proofRevision: revision });
      const response = await fetch(`${NIDHI_CUSTOMER_MEMBERS_API_PATH}?${params}`, {
        headers: { 'x-branch-id': activeBranchId },
      });
      if (!response.ok) throw new Error(copy.readError);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'nominee-proof';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      setNotice({ error: true, message: copy.readError });
    } finally {
      setBusy(false);
    }
  }

  async function submitVerifyNominees(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    await sendMemberCommand({
      command: 'verifyNominees',
      memberProfileId: String(fd.get('memberProfileId') ?? ''),
      revision: String(fd.get('revision') ?? '').trim(),
    });
  }

  async function submitMemberExit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    await sendMemberCommand({
      command: 'executeMemberExit',
      memberProfileId: String(fd.get('memberProfileId') ?? ''),
      exitType: String(fd.get('exitType') ?? 'VOLUNTARY_EXIT'),
    });
  }

  const approvedCount = members.filter((m) => m.membershipStatus === 'approved').length;
  const pendingCount = members.filter((m) => m.membershipStatus === 'verification_pending').length;

  const metrics: MetricItem[] = [
    { id: 'total-members', label: copy.members, value: numbers.format(members.length), icon: 'groups', tone: 'primary' },
    { id: 'approved-members', label: copy.policyApproved, value: numbers.format(approvedCount), icon: 'verified', tone: 'success' },
    { id: 'pending-members', label: copy.policyPending, value: numbers.format(pendingCount), icon: 'pending_actions', tone: 'warning' },
    ...(shareTerms ? [{
      id: 'nominal-value',
      label: copy.customerShareNominalValue,
      value: shareTerms.nominalValue,
      icon: 'payments',
    }] : []),
  ];

  const memberColumns: DataColumn<MemberRow>[] = [
    { key: 'memberNumber', label: copy.memberNumber, sortValue: (m) => m.memberNumber, render: (m) => <strong>{m.memberNumber}</strong> },
    {
      key: 'name',
      label: copy.fullNameLabel,
      sortValue: (m) => m.name,
      render: (m) => (
        <div>
          <div className="workspace-cell-primary">{m.name}</div>
          <div className="workspace-cell-secondary">{m.customerCode} &middot; {numbers.format(m.nomineeCount)}</div>
        </div>
      ),
    },
    { key: 'phone', label: copy.phoneLabel, render: (m) => m.maskedPhone },
    {
      key: 'kyc',
      label: copy.kycVerified,
      render: (m) => (
        <StatusBadge
          status={m.kycStatus === 'verified' ? 'APPROVED' : 'PENDING'}
          label={m.kycStatus === 'verified' ? copy.kycVerified : copy.kycPending}
        />
      ),
    },
    {
      key: 'membership',
      label: copy.membership,
      render: (m) => (
        <StatusBadge
          status={m.membershipStatus === 'approved' ? 'APPROVED' : m.membershipStatus === 'exited' ? 'CLOSED' : 'PENDING'}
          label={m.membershipStatus === 'approved' ? copy.policyApproved : m.membershipStatus === 'exited' ? copy.customerExitedStatus : copy.policyPending}
        />
      ),
    },
    {
      key: 'portfolio',
      label: `${copy.shares} / ${copy.deposits} / ${copy.securedLoansWorkbench}`,
      align: 'right',
      render: (m) => `${numbers.format(m.shareCount)} / ${numbers.format(m.depositCount)} / ${numbers.format(m.loanCount)}`,
    },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (m) => (
        <div className="workspace-row-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy || !ready}
            onClick={() =>
              void sendMemberCommand(
                { command: 'getMemberDetail', memberId: m.id },
                (detail) => {
                  setDetailTab('overview');
                  setSelectedDetail(detail as MemberDetail);
                },
              )
            }
          >
            {copy.customerViewDetailBtn}
          </button>
          {reviewerRole === 'maker' && m.membershipStatus === 'verification_pending' && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || !ready}
              onClick={() => setAdmitDrawerMember(m)}
            >
              {copy.wp28SubmitForReviewBtn}
            </button>
          )}
          {reviewerRole === 'checker' && m.membershipStatus === 'verification_pending' && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || !ready}
              onClick={() => void sendMemberCommand({ command: 'approveMembership', memberId: m.id })}
            >
              {copy.approveButton}
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="workspace-stack">
      {!focusedWorkflow && <PageHeader
        as="h1"
        variant="banner"
        size="sm"
        title={copy.customerNavMembers}
        subtitle={copy.members}
        leading={<DashboardIllustration variant="vault-shield" size="sm" />}
        actions={reviewerRole === 'maker' ? (
          <ActionButton variant="primary-pill" size="sm" icon="person_add" disabled={!ready} onClick={() => setNewMemberOpen(true)}>
            {copy.customerNewMemberTitle}
          </ActionButton>
        ) : undefined}
      />}

      {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}

      {!focusedWorkflow && <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.members} />}

      {!focusedWorkflow && <SectionTabs
        ariaLabel={copy.members}
        variant="pill-bar"
        size="md"
        activeTab={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: 'directory', label: copy.members, count: members.length, icon: 'groups' },
          { id: 'candidates', label: copy.customerCandidateTab, count: candidateCustomers.length, icon: 'person_add' },
          { id: 'nominees', label: copy.customerNomineesTitle, count: nominees.length, icon: 'family_restroom' },
          { id: 'governance', label: copy.customerMemberExitTitle, icon: 'logout' },
        ]}
      />}

      {activeTab === 'directory' && (
        <section aria-labelledby="customer-members-directory-title">
          <h2 id="customer-members-directory-title" className="sr-only">{copy.members}</h2>
          <DataTable
            copy={copy}
            rows={filtered}
            columns={memberColumns}
            rowKey={(m) => m.id}
            caption={copy.members}
            emptyTitle={copy.noMembers}
            toolbar={
              <FilterBar
                copy={copy}
                search={query}
                onSearchChange={setQuery}
                searchPlaceholder={copy.search}
                activeFilterCount={activeFilterCount}
                onClear={() => {
                  setQuery('');
                  setStatusFilter('all');
                }}
                selects={[
                  {
                    id: 'members-status-filter',
                    label: copy.statusLabel,
                    value: statusFilter,
                    onChange: setStatusFilter,
                    options: [
                      { value: 'all', label: copy.customerAllStatuses },
                      { value: 'approved', label: copy.policyApproved },
                      { value: 'verification_pending', label: copy.policyPending },
                      { value: 'exited', label: copy.customerExitedStatus },
                    ],
                  },
                ]}
              />
            }
          />
        </section>
      )}

      {activeTab === 'candidates' && (
        <CustomerMembersKycPanel
          copy={copy}
          activeBranchId={activeBranchId}
          businessDate={businessDate}
          reviewerRole={reviewerRole}
          busy={busy || !ready}
          candidateCustomers={candidateCustomers}
          sendMemberCommand={sendMemberCommand}
          onContinueMembership={() => setNewMemberOpen(true)}
        />
      )}

      {activeTab === 'nominees' && (
        <section className="card workspace-panel" aria-labelledby="customer-nominees-title">
          <div className="card-header">
            <h2 id="customer-nominees-title">{copy.customerNomineesTitle}</h2>
          </div>
          {reviewerRole === 'maker' && (
            <div className="workspace-stack">
              <form method="post" encType="multipart/form-data" className="workspace-form-grid" onSubmit={(e) => void submitNomineeProposal(e)}>
                <label className="workspace-field">
                  <span>{copy.memberNumber}</span>
                  <select
                    name="memberProfileId"
                    className="form-control"
                    required
                    value={nomineeReviewMemberId}
                    onChange={(e) => setNomineeReviewMemberId(e.target.value)}
                  >
                    <option value="" disabled>{copy.customerSelectMemberLabel}</option>
                    {members.filter((m) => m.membershipStatus === 'approved').map((m) => (
                      <option key={m.id} value={m.id}>{m.memberNumber} &middot; {m.name}</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.customerNomineeRevisionLabel}</span>
                  <input
                    name="revision"
                    className="form-control"
                    required
                    value={nomineeReviewRevision}
                    onChange={(e) => setNomineeReviewRevision(e.target.value)}
                  />
                </label>
                <label className="workspace-field">
                  <span>{copy.opsValueDate}</span>
                  <input name="effectiveFrom" type="date" className="form-control" defaultValue={businessDate} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerNomineeRefLabel}</span>
                  <input name="nomineeRef" className="form-control" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerRelationshipLabel}</span>
                  <input name="relationship" className="form-control" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerSharePctLabel}</span>
                  <input name="sharePct" className="form-control" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerMinorFlagLabel}</span>
                  <select name="minor" className="form-control" defaultValue="false">
                    <option value="false">{copy.customerNone}</option>
                    <option value="true">{copy.customerStatusActive}</option>
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.customerGuardianRefLabel}</span>
                  <input name="guardianRef" className="form-control" />
                </label>
                <label className="workspace-field workspace-field--full">
                  <span>{copy.customerNomineeProofLabel}</span>
                  <input name="nomineeProof" type="file" className="form-control" accept="application/pdf,image/png,image/jpeg" required />
                </label>
                <div className="workspace-form-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                    {copy.customerProposeNomineesBtn}
                  </button>
                </div>
              </form>
              {nomineeReviewMemberId && nomineeReviewRevision.trim() && (
                <EmbeddedComplianceSubmitter
                  copy={copy}
                  activeBranchId={activeBranchId}
                  language={language}
                  reviewerRole={reviewerRole}
                  title={copy.customerVerifyNomineesBtn}
                  targetKind="verifyNominees"
                  target={{
                    kind: 'verifyNominees',
                    memberProfileId: nomineeReviewMemberId,
                    revision: nomineeReviewRevision.trim(),
                  }}
                  onRecorded={() => router.refresh()}
                />
              )}
            </div>
          )}
          {reviewerRole === 'checker' && (
            <form className="workspace-form-grid" onSubmit={(e) => void submitVerifyNominees(e)}>
              <label className="workspace-field">
                <span>{copy.memberNumber}</span>
                <select name="memberProfileId" className="form-control" required defaultValue={focusedMemberId ?? ""}>
                  <option value="" disabled>{copy.customerSelectMemberLabel}</option>
                  {members.filter((m) => m.membershipStatus === 'approved').map((m) => (
                    <option key={m.id} value={m.id}>{m.memberNumber} &middot; {m.name}</option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.customerNomineeRevisionLabel}</span>
                {focusedMemberId ? (
                  <select name="revision" className="form-control" defaultValue={nominees[0]?.revision ?? ''} required>
                    {[...new Set(nominees.map((nominee) => nominee.revision))].map((revision) => (
                      <option key={revision} value={revision}>{nominees.find((nominee) => nominee.revision === revision)?.effectiveFrom}</option>
                    ))}
                  </select>
                ) : <input name="revision" className="form-control" defaultValue={nominees[0]?.revision ?? ''} required />}
              </label>
              <div className="workspace-form-actions">
                <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                  {copy.customerVerifyNomineesBtn}
                </button>
              </div>
            </form>
          )}
          {!reviewerRole && <p className="workspace-muted">{copy.customerMakerRequiredNote}</p>}
        </section>
      )}

      {activeTab === 'governance' && (
        <section className="card workspace-panel" aria-labelledby="customer-member-exit-title">
          <div className="card-header">
            <h2 id="customer-member-exit-title">{copy.customerMemberExitTitle}</h2>
          </div>
          {reviewerRole === 'maker' && (
            <div className="workspace-stack">
              <div className="workspace-form-grid">
                <label className="workspace-field">
                  <span>{copy.memberNumber}</span>
                  <select
                    name="memberProfileId"
                    className="form-control"
                    value={exitMemberId}
                    onChange={(e) => setExitMemberId(e.target.value)}
                  >
                    <option value="">{copy.customerSelectMemberLabel}</option>
                    {members.filter((m) => m.membershipStatus === 'approved').map((m) => (
                      <option key={m.id} value={m.id}>{m.memberNumber} &middot; {m.name}</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.customerRequestTypeLabel}</span>
                  <select
                    name="exitType"
                    className="form-control"
                    value={exitType}
                    onChange={(e) => setExitType(e.target.value as 'VOLUNTARY_EXIT' | 'DECEASED_TRANSMISSION')}
                  >
                    <option value="VOLUNTARY_EXIT">{copy.memberExitVoluntary}</option>
                    <option value="DECEASED_TRANSMISSION">{copy.memberExitDeceased}</option>
                  </select>
                </label>
              </div>
              {exitMemberId && exitKey.trim() && (
                <EmbeddedComplianceSubmitter
                  copy={copy}
                  activeBranchId={activeBranchId}
                  language={language}
                  reviewerRole={reviewerRole}
                  title={copy.customerMemberExitTitle}
                  key={exitMemberId + ':' + exitType}
                  targetKind="exitMembership"
                  evidenceHashField="evidenceHash"
                  businessRef={members.find((m) => m.id === exitMemberId)?.memberNumber}
                  memberName={members.find((m) => m.id === exitMemberId)?.name}
                  target={{
                    kind: 'exitMembership',
                    memberProfileId: exitMemberId,
                    requestKey: exitKey.trim(),
                    exitType,
                  }}
                  onRecorded={() => router.refresh()}
                />
              )}
            </div>
          )}
          {reviewerRole === 'checker' && (
            <form className="workspace-form-grid" onSubmit={(e) => void submitMemberExit(e)}>
              <label className="workspace-field">
                <span>{copy.memberNumber}</span>
                <select name="memberProfileId" className="form-control" required defaultValue="">
                  <option value="" disabled>{copy.customerSelectMemberLabel}</option>
                  {members.filter((m) => m.membershipStatus === 'approved').map((m) => (
                    <option key={m.id} value={m.id}>{m.memberNumber} &middot; {m.name}</option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.customerRequestTypeLabel}</span>
                <select name="exitType" className="form-control" defaultValue="VOLUNTARY_EXIT">
                  <option value="VOLUNTARY_EXIT">{copy.memberExitVoluntary}</option>
                  <option value="DECEASED_TRANSMISSION">{copy.memberExitDeceased}</option>
                </select>
              </label>
              <div className="workspace-form-actions">
                <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                  {copy.customerExecuteMemberExitBtn}
                </button>
              </div>
            </form>
          )}
          {!reviewerRole && <p className="workspace-muted">{copy.customerCheckerRequiredNote}</p>}
        </section>
      )}

      <Drawer
        open={newMemberOpen}
        onClose={() => setNewMemberOpen(false)}
        title={copy.customerNewMemberTitle}
        closeLabel={copy.uiClose}
      >
        <section aria-labelledby="customer-new-member-title">
          <h3 id="customer-new-member-title" className="sr-only">{copy.customerNewMemberTitle}</h3>
          {candidateCustomers.length === 0 ? (
            <p className="workspace-muted">{copy.customerNoCandidateCustomers}</p>
          ) : (
            <form className="workspace-form-grid" onSubmit={(e) => void submitApplication(e)}>
              <label className="workspace-field workspace-field--full">
                <span>{copy.customerSelectCustomerLabel}</span>
                <select name="customerId" className="form-control" required defaultValue="">
                  <option value="" disabled>{copy.customerSelectCustomerLabel}</option>
                  {candidateCustomers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.customerCode}) &middot; {c.kycStatus}
                    </option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.memberNumber}</span>
                <input name="memberNumber" className="form-control" required minLength={3} maxLength={40} />
              </label>
              <label className="workspace-field">
                <span>{copy.customerDobLabel}</span>
                <input name="dateOfBirth" type="date" className="form-control" required />
              </label>
              <div className="workspace-form-actions">
                <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                  {copy.customerSubmitMemberBtn}
                </button>
              </div>
            </form>
          )}
        </section>
      </Drawer>

      <Drawer
        open={Boolean(selectedDetail)}
        onClose={() => setSelectedDetail(null)}
        title={selectedDetail ? `${selectedDetail.memberNumber} · ${selectedDetail.name}` : ''}
        wide
        closeLabel={copy.uiClose}
      >
        {selectedDetail && (
          <DetailLayout
            reference={selectedDetail.memberNumber}
            title={selectedDetail.name}
            status={selectedDetail.membershipStatus === 'approved' ? 'APPROVED' : 'PENDING'}
            statusLabel={selectedDetail.membershipStatus}
            metadata={[
              { label: copy.customerDobLabel, value: selectedDetail.dateOfBirth },
              { label: copy.kycVerified, value: selectedDetail.kycStatus },
              { label: copy.phoneLabel, value: selectedDetail.maskedPhone },
              { label: copy.shares, value: numbers.format(selectedDetail.allotments.length) },
              { label: copy.deposits, value: numbers.format(selectedDetail.deposits.length) },
              { label: copy.securedLoansWorkbench, value: numbers.format(selectedDetail.loans.length) },
            ]}
          >
            <SectionTabs
              ariaLabel={selectedDetail.name}
              activeTab={detailTab}
              onChange={setDetailTab}
              tabs={[
                { id: 'overview', label: copy.uiOverview },
                { id: 'nominees', label: copy.customerNomineesTitle, count: selectedDetail.nominees.length },
                { id: 'portfolio', label: `${copy.shares} / ${copy.deposits} / ${copy.securedLoansWorkbench}` },
              ]}
            />
            {detailTab === 'overview' && (
              <dl className="nidhi-kv-grid">
                <div className="nidhi-kv-item"><dt>{copy.memberNumber}</dt><dd>{selectedDetail.memberNumber}</dd></div>
                <div className="nidhi-kv-item"><dt>{copy.statusLabel}</dt><dd>{selectedDetail.membershipStatus}</dd></div>
                <div className="nidhi-kv-item"><dt>{copy.kycVerified}</dt><dd>{selectedDetail.kycStatus}</dd></div>
                <div className="nidhi-kv-item"><dt>{copy.phoneLabel}</dt><dd>{selectedDetail.maskedPhone}</dd></div>
                {typeof selectedDetail.netShareCount === 'number' && (
                  <div className="nidhi-kv-item"><dt>{copy.customerNetSharesLabel}</dt><dd>{numbers.format(selectedDetail.netShareCount)}</dd></div>
                )}
              </dl>
            )}
            {detailTab === 'nominees' && (
              selectedDetail.nominees.length === 0 ? (
                <p className="workspace-muted">{copy.customerNone}</p>
              ) : (
                <div className="nidhi-table-scroll">
                  <table className="nidhi-table">
                    <thead>
                      <tr>
                        <th>{copy.customerNomineeRevisionLabel}</th>
                        <th>{copy.customerNomineeRefLabel}</th>
                        <th>{copy.customerRelationshipLabel}</th>
                        <th>{copy.statusLabel}</th>
                        {reviewerRole && <th>{copy.customerNomineeProofLabel}</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {selectedDetail.nominees.map((n) => (
                        <tr key={n.id}>
                          <td>{n.revision}</td>
                          <td>{n.nomineeRef}</td>
                          <td>{n.relationship} ({n.sharePct}%)</td>
                          <td><StatusBadge status={n.verified ? 'APPROVED' : 'PENDING'} label={n.verified ? copy.policyApproved : copy.policyPending} /></td>
                          {reviewerRole && <td>
                            {n.hasProof ? (
                              <button type="button" className="btn btn-secondary" disabled={busy}
                                onClick={() => void downloadNomineeProof(selectedDetail.id, n.revision)}>
                                {copy.customerDownloadNomineeProof}
                              </button>
                            ) : copy.customerNone}
                          </td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
            {detailTab === 'portfolio' && (
              <div className="workspace-stack">
                {selectedDetail.allotments.length > 0 && (
                  <div className="nidhi-table-scroll">
                    <table className="nidhi-table">
                      <thead>
                        <tr><th>{copy.shares}</th><th>{copy.customerShareCountLabel}</th><th>{copy.customerCollectionAmountLabel}</th></tr>
                      </thead>
                      <tbody>
                        {selectedDetail.allotments.map((a) => (
                          <tr key={a.id}><td>{a.certificateNo}</td><td>{numbers.format(a.shareCount)}</td><td className="nidhi-num">{displayFormat.value(a.paidAmount)}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {selectedDetail.deposits.length > 0 && (
                  <div className="nidhi-table-scroll">
                    <table className="nidhi-table">
                      <thead>
                        <tr>
                          <th>{copy.deposits}</th>
                          <th>{copy.statusLabel}</th>
                          <th className="nidhi-num">{copy.customerCollectionAmountLabel}</th>
                          <th className="nidhi-num">{copy.customerPostedPrincipalLabel}</th>
                          <th className="nidhi-num">{copy.customerAccruedInterestLabel}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedDetail.deposits.map((d) => (
                          <tr key={d.id}>
                            <td>{d.accountNumber} ({d.kind})</td>
                            <td>{d.status}</td>
                            <td className="nidhi-num">{displayFormat.value(d.contractedAmount)}</td>
                            <td className="nidhi-num">{d.postedPrincipal ?? '-'}</td>
                            <td className="nidhi-num">{d.accruedInterest ?? '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {selectedDetail.loans.length > 0 && (
                  <div className="nidhi-table-scroll">
                    <table className="nidhi-table">
                      <thead>
                        <tr><th>{copy.securedLoansWorkbench}</th><th>{copy.statusLabel}</th><th className="nidhi-num">{copy.customerCollectionAmountLabel}</th></tr>
                      </thead>
                      <tbody>
                        {selectedDetail.loans.map((l) => (
                          <tr key={l.id}><td>{l.loanCode}</td><td>{l.status}</td><td className="nidhi-num">{displayFormat.value(l.outstandingPrincipal)}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </DetailLayout>
        )}
      </Drawer>
      <Drawer
        open={Boolean(admitDrawerMember)}
        onClose={() => setAdmitDrawerMember(null)}
        title={admitDrawerMember ? `${admitDrawerMember.memberNumber} · ${admitDrawerMember.name}` : copy.customerSubmitMemberBtn}
        closeLabel={copy.uiClose}
      >
        {admitDrawerMember && (
          <EmbeddedComplianceSubmitter
            copy={copy}
            activeBranchId={activeBranchId}
            language={language}
            reviewerRole={reviewerRole}
            title={copy.wp28OpAdmitMember}
            targetKind="admitMember"
            memberName={admitDrawerMember.name}
            businessRef={admitDrawerMember.memberNumber}
            target={{ kind: 'admitMember', memberId: admitDrawerMember.id }}
            onRecorded={() => router.refresh()}
          />
        )}
      </Drawer>
    </div>
  );
}
