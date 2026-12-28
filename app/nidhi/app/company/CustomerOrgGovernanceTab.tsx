'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState, type FormEvent } from 'react';
import { ModalDialog } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { getNidhiCompanyAdminWorkspace } from '@/lib/nidhi/customerAdmin';

type OrgGovernanceData = Awaited<ReturnType<typeof getNidhiCompanyAdminWorkspace>>['orgGovernance'];
type GovernanceModal = 'status' | 'planned_branch' | 'limits' | null;

export default function CustomerOrgGovernanceTab({
  copy,
  busy,
  activeBranchId,
  orgGovernance,
  postCompany,
}: {
  copy: typeof en.nidhi;
  busy: boolean;
  activeBranchId: string;
  orgGovernance: OrgGovernanceData;
  postCompany: (payload: Record<string, unknown>, onSuccess?: () => void) => Promise<void>;
}) {
  const displayFormat = useWorkspaceFormats();
  const plannedBranches = orgGovernance.allBranches.filter((b) => b.status === 'planned');
  const activeBranches = orgGovernance.allBranches.filter((b) => b.status === 'active');
  const [openModal, setOpenModal] = useState<GovernanceModal>(null);
  const [branchProfitChecked, setBranchProfitChecked] = useState<Record<string, boolean>>({});
  const [branchFilingsChecked, setBranchFilingsChecked] = useState<Record<string, boolean>>({});
  const [branchPermissionChecked, setBranchPermissionChecked] = useState<Record<string, boolean>>({});

  function handleSubmit(e: FormEvent<HTMLFormElement>, build: (fd: FormData) => Record<string, unknown>) {
    e.preventDefault();
    const form = e.currentTarget;
    void postCompany(build(new FormData(form)), () => {
      form.reset();
      setOpenModal(null);
    });
  }

  return (
    <div className="workspace-stack">
      <div className="nidhi-compact-card-row">
        <section className="card workspace-panel" aria-labelledby="org-op-status-title">
          <div className="card-header">
            <h2 id="org-op-status-title">{copy.customerOperatingStatusLabel}</h2>
            <span className="badge badge-pending">{orgGovernance.operatingStatus.status}</span>
          </div>
          <p className="workspace-cell-secondary">
            {copy.customerEffectiveFromLabel}: {orgGovernance.operatingStatus.effectiveDate || '-'}
          </p>
          <div className="workspace-row-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpenModal('status')}>
              {copy.customerOperatingStatusLabel}
            </button>
          </div>
        </section>

        <section className="card workspace-panel" aria-labelledby="org-planned-branch-title">
          <div className="card-header">
            <h2 id="org-planned-branch-title">{copy.customerProposePlannedBranchBtn}</h2>
            <span className="badge badge-neutral">{plannedBranches.length}</span>
          </div>
          <div className="workspace-row-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpenModal('planned_branch')}>
              {copy.customerProposePlannedBranchBtn}
            </button>
          </div>
          {plannedBranches.length > 0 && (
            <div className="workspace-subtable">
              {plannedBranches.map((b) => (
                <div key={b.id} className="workspace-row-actions">
                  <span>{b.name} ({b.code}) &middot; {b.status}</span>
                  <label className="workspace-checkbox-inline">
                    <input
                      type="checkbox"
                      checked={Boolean(branchProfitChecked[b.id])}
                      onChange={(e) => setBranchProfitChecked((prev) => ({ ...prev, [b.id]: e.target.checked }))}
                    />
                    <span>{copy.wp29ThreeProfitYearsLabel}</span>
                  </label>
                  <label className="workspace-checkbox-inline">
                    <input
                      type="checkbox"
                      checked={Boolean(branchFilingsChecked[b.id])}
                      onChange={(e) => setBranchFilingsChecked((prev) => ({ ...prev, [b.id]: e.target.checked }))}
                    />
                    <span>{copy.wp29CommencementVerifiedLabel}</span>
                  </label>
                  <label className="workspace-checkbox-inline">
                    <input
                      type="checkbox"
                      checked={Boolean(branchPermissionChecked[b.id])}
                      onChange={(e) => setBranchPermissionChecked((prev) => ({ ...prev, [b.id]: e.target.checked }))}
                    />
                    <span>{copy.wp29FitAndProperVerifiedLabel}</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void postCompany({
                        command: 'activatePlannedBranch',
                        branchId: b.id,
                        profitableThreeYears: Boolean(branchProfitChecked[b.id]),
                        filingsCurrent: Boolean(branchFilingsChecked[b.id]),
                        hasPermission: Boolean(branchPermissionChecked[b.id]),
                      })
                    }
                  >
                    {copy.customerActivateBranchBtn}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card workspace-panel" aria-labelledby="org-limits-title">
          <div className="card-header">
            <h2 id="org-limits-title">{copy.customerBranchLimitsTitle}</h2>
            <span className="badge badge-neutral">{orgGovernance.pendingOrgApprovals.length}</span>
          </div>
          <div className="workspace-row-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpenModal('limits')}>
              {copy.customerProposeLimitBtn}
            </button>
          </div>
          {orgGovernance.pendingOrgApprovals.length > 0 && (
            <div className="workspace-subtable">
              {orgGovernance.pendingOrgApprovals.map((req) => (
                <div key={req.id} className="workspace-row-actions">
                  {req.authority ? (
                    <span>{copy.customerBranchAuthorityReview} &middot; {copy.customerCollectionAmountLabel} {displayFormat.value(req.authority.amount)}
                      {' · '}{copy.customerBranchCashLimitLabel} {req.authority.cash}</span>
                  ) : <span>{req.entityType} &middot; {req.note}</span>}
                  {!req.isOwnProposal && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => {
                        const cmd =
                          req.entityType === 'nidhi_company_legal_rev'
                            ? 'approveLegalRevision'
                            : req.entityType === 'nidhi_operating_status'
                              ? 'approveOperatingStatus'
                              : req.entityType === 'nidhi_branch_closure'
                                ? 'approveBranchClosure'
                                : req.authority ? 'approveBranchAuthority' : 'approveBranchLimits';
                        void postCompany({ command: cmd, approvalId: req.id });
                      }}
                    >
                      {copy.approveButton}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="card workspace-panel" aria-labelledby="org-interbranch-title">
        <div className="card-header">
          <h2 id="org-interbranch-title">{copy.customerInterbranchTitle}</h2>
        </div>
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>{copy.branch}</th>
                <th>{copy.customerVoucherRefLabel}</th>
                <th>{copy.customerNetBalanceLabel}</th>
                <th>{copy.statusLabel}</th>
              </tr>
            </thead>
            <tbody>
              {orgGovernance.interbranchTransfers.length === 0 ? (
                <tr><td colSpan={4}>{copy.customerNone}</td></tr>
              ) : (
                orgGovernance.interbranchTransfers.map((tr) => (
                  <tr key={`${tr.counterpartyBranchId}:${tr.sourceRef}:${tr.sequence}`}>
                    <td>{tr.counterpartyName}</td>
                    <td>{tr.sourceRef} #{tr.sequence}</td>
                    <td>{tr.clearingNet}</td>
                    <td>{tr.matched ? copy.customerBalancedLabel : copy.customerUnbalancedLabel}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <ModalDialog
        open={openModal === 'status'}
        onClose={() => setOpenModal(null)}
        title={copy.customerOperatingStatusLabel}
        icon="policy"
        size="md"
        closeLabel={copy.uiClose}
        footer={
          <div className="nidhi-compact-modal-actions">
            <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setOpenModal(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="gov-status-modal-form" className="btn btn-primary" disabled={busy}>
              {copy.customerSaveCompanyBtn}
            </button>
          </div>
        }
      >
        <form
          id="gov-status-modal-form"
          className="nidhi-compact-form-grid nidhi-compact-form-grid--2"
          onSubmit={(e) =>
            handleSubmit(e, (fd) => ({
              command: 'proposeOperatingStatus',
              nextStatus: String(fd.get('nextStatus') ?? 'SANDBOX'),
              effectiveDate: String(fd.get('effectiveDate') ?? ''),
              reason: String(fd.get('reason') ?? '').trim(),
            }))
          }
        >
          <label className="workspace-field">
            <span>{copy.customerOperatingStatusLabel}</span>
            <select name="nextStatus" className="form-control" defaultValue={orgGovernance.operatingStatus.status}>
              <option value="DRAFT">DRAFT</option>
              <option value="SANDBOX">SANDBOX</option>
              <option value="ACTIVE_SANDBOX_SIM">ACTIVE_SANDBOX_SIM</option>
              <option value="RESTRICTED_SERVICING_ONLY">RESTRICTED_SERVICING_ONLY</option>
              <option value="SUSPENDED">SUSPENDED</option>
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.customerEffectiveFromLabel}</span>
            <input name="effectiveDate" type="date" className="form-control" required />
          </label>
          <label className="workspace-field nidhi-compact-span-2">
            <span>{copy.remarksLabel}</span>
            <input name="reason" className="form-control" minLength={3} maxLength={300} required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={openModal === 'planned_branch'}
        onClose={() => setOpenModal(null)}
        title={copy.customerProposePlannedBranchBtn}
        icon="domain_add"
        size="lg"
        closeLabel={copy.uiClose}
        footer={
          <div className="nidhi-compact-modal-actions">
            <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setOpenModal(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="gov-planned-branch-modal-form" className="btn btn-primary" disabled={busy}>
              {copy.customerProposePlannedBranchBtn}
            </button>
          </div>
        }
      >
        <form
          id="gov-planned-branch-modal-form"
          className="nidhi-compact-form-grid nidhi-compact-form-grid--3"
          onSubmit={(e) =>
            handleSubmit(e, (fd) => ({
              command: 'proposePlannedBranch',
              name: String(fd.get('name') ?? '').trim(),
              code: String(fd.get('code') ?? '').trim().toUpperCase(),
              state: String(fd.get('state') ?? '').trim(),
              district: String(fd.get('district') ?? '').trim(),
              address: String(fd.get('address') ?? '').trim(),
            }))
          }
        >
          <label className="workspace-field">
            <span>{copy.branchNameLabel}</span>
            <input name="name" className="form-control" minLength={2} maxLength={80} required />
          </label>
          <label className="workspace-field">
            <span>{copy.branchCodeLabel}</span>
            <input name="code" className="form-control" minLength={2} maxLength={16} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerStateLabel}</span>
            <input name="state" className="form-control" minLength={2} maxLength={80} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerDistrictLabel}</span>
            <input name="district" className="form-control" minLength={2} maxLength={80} required />
          </label>
          <label className="workspace-field nidhi-compact-span-2">
            <span>{copy.customerAddressLabel}</span>
            <input name="address" className="form-control" minLength={5} maxLength={240} required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={openModal === 'limits'}
        onClose={() => setOpenModal(null)}
        title={copy.customerBranchLimitsTitle}
        icon="tune"
        size="lg"
        closeLabel={copy.uiClose}
        footer={
          <div className="nidhi-compact-modal-actions">
            <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setOpenModal(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="gov-limits-modal-form" className="btn btn-primary" disabled={busy}>
              {copy.customerProposeLimitBtn}
            </button>
          </div>
        }
      >
        <form
          id="gov-limits-modal-form"
          className="nidhi-compact-form-grid nidhi-compact-form-grid--3"
          onSubmit={(e) =>
            handleSubmit(e, (fd) => ({
              command: 'proposeBranchLimits',
              branchId: String(fd.get('branchId') ?? ''),
              effectiveFrom: String(fd.get('effectiveFrom') ?? ''),
              maxMakerAmount: String(fd.get('maxMakerAmount') ?? '').trim(),
              maxCashAmount: String(fd.get('maxCashAmount') ?? '').trim(),
              reason: String(fd.get('reason') ?? '').trim(),
            }))
          }
        >
          <label className="workspace-field">
            <span>{copy.branch}</span>
            <select name="branchId" className="form-control" required defaultValue={activeBranchId}>
              {activeBranches.filter((b) => b.id === activeBranchId).map((b) => (
                <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.customerEffectiveFromLabel}</span>
            <input name="effectiveFrom" type="date" className="form-control" required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerMaxMakerLimitLabel}</span>
            <input name="maxMakerAmount" className="form-control" inputMode="decimal" required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerBranchCashLimitLabel}</span>
            <input name="maxCashAmount" className="form-control" inputMode="decimal" required />
          </label>
          <label className="workspace-field nidhi-compact-span-2">
            <span>{copy.remarksLabel}</span>
            <input name="reason" className="form-control" minLength={3} maxLength={300} required />
          </label>
        </form>
      </ModalDialog>
    </div>
  );
}
