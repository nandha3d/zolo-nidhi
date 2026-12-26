'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ActionButton,
  DataTable,
  EmptyState,
  InlineNotice,
  ModalDialog,
  PanelCard,
  StatusBadge,
  type DataColumn,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_GOVERNANCE_API_PATH } from '@/lib/nidhi/edition';
import type {
  OperationalPolicyRecord,
  OperationalPolicyType,
} from '@/lib/nidhi/governanceOperationalPolicies';

const POLICY_TYPES: OperationalPolicyType[] = [
  'OPERATIONAL_APPROVAL_LIMITS',
  'MATURITY_CLOSURE_POLICY',
  'LOAN_FORECLOSURE_POLICY',
];

export default function OperationalPolicyPanel({
  copy,
  activeBranchId,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
}) {
  const [policies, setPolicies] = useState<OperationalPolicyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedType, setSelectedType] = useState<OperationalPolicyType>('OPERATIONAL_APPROVAL_LIMITS');
  const [reasonAction, setReasonAction] = useState<{
    command: 'rejectOperationalPolicy' | 'revokeOperationalPolicy';
    policy: OperationalPolicyRecord;
  } | null>(null);

  const postGovernance = useCallback(
    async (payload: Record<string, unknown>) => {
      const res = await fetch(NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || json?.error) {
        throw new Error(typeof json?.error === 'string' ? json.error : copy.approvalError);
      }
      return json?.data as Record<string, unknown>;
    },
    [activeBranchId, copy.approvalError],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const data = await postGovernance({ command: 'listOperationalPolicies' });
      setPolicies((data?.policies as OperationalPolicyRecord[]) ?? []);
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setLoading(false);
    }
  }, [copy.approvalError, postGovernance]);

  useEffect(() => {
    let active = true;
    void postGovernance({ command: 'listOperationalPolicies' })
      .then((data) => {
        if (!active) return;
        setPolicies((data?.policies as OperationalPolicyRecord[]) ?? []);
      })
      .catch((err) => {
        if (!active) return;
        setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [copy.approvalError, postGovernance]);

  async function runAction(payload: Record<string, unknown>, onDone?: () => void) {
    setBusy(true);
    setNotice(undefined);
    try {
      await postGovernance(payload);
      setNotice({ error: false, message: copy.govActionSaved });
      onDone?.();
      await refresh();
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setBusy(false);
    }
  }

  async function handlePropose(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    let payload: Record<string, unknown>;
    if (selectedType === 'OPERATIONAL_APPROVAL_LIMITS') {
      payload = {
        branchManagerPrematureClosureLimit: String(fd.get('bmClosure') ?? '100000.00'),
        branchManagerForeclosureLimit: String(fd.get('bmForeclosure') ?? '200000.00'),
        checkerRoutineLimit: String(fd.get('checkerLimit') ?? '500000.00'),
        escalationThreshold: String(fd.get('escalation') ?? '1000000.00'),
        requiredDocuments: String(fd.get('docs') ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
    } else if (selectedType === 'MATURITY_CLOSURE_POLICY') {
      payload = {
        processingMode: String(fd.get('processingMode') ?? 'MANUAL'),
        settlementInstructions: String(fd.get('settlementInstructions') ?? ''),
        renewalInstructions: String(fd.get('renewalInstructions') ?? ''),
        outstandingAdjustmentAllowed: fd.get('outstandingAdjustmentAllowed') === 'on',
        taxDeductionRequired: fd.get('taxDeductionRequired') === 'on',
        approvalLimit: String(fd.get('approvalLimit') ?? '500000.00'),
        allowedPaymentMethods: ['BANK_TRANSFER', 'NEFT'],
        settlementTimelineDays: Number(fd.get('settlementTimelineDays') ?? 3),
      };
    } else {
      payload = {
        partialPrepaymentAllowed: fd.get('partialPrepaymentAllowed') === 'on',
        fullForeclosureAllowed: fd.get('fullForeclosureAllowed') === 'on',
        minHoldingMonths: Number(fd.get('minHoldingMonths') ?? 3),
        foreclosureChargePct: String(fd.get('foreclosureChargePct') ?? '0.00'),
        accruedInterestMethod: String(fd.get('accruedInterestMethod') ?? 'ACTUAL_365_DAILY'),
        penaltyHandling: String(fd.get('penaltyHandling') ?? 'COLLECT_IN_FULL'),
        advancePaymentAdjustment: String(fd.get('advancePaymentAdjustment') ?? 'ADJUST_INTEREST_FIRST'),
        securityReleaseChecklist: String(fd.get('docs') ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        approvalHierarchy: String(fd.get('approvalHierarchy') ?? 'BRANCH_MANAGER_WITHIN_LIMIT'),
        settlementDocuments: ['NOC', 'Foreclosure Statement'],
        requiresProfessionalReview: fd.get('requiresProfessionalReview') === 'on',
        professionalReviewNotes: String(fd.get('professionalReviewNotes') ?? '').trim() || undefined,
      };
    }

    await runAction(
      {
        command: 'proposeOperationalPolicy',
        policyType: selectedType,
        policyCode: String(fd.get('policyCode') ?? '').trim().toUpperCase(),
        title: String(fd.get('title') ?? '').trim(),
        boardResolutionRef: String(fd.get('boardResolutionRef') ?? '').trim() || null,
        delegatedAuthorityRef: String(fd.get('delegatedAuthorityRef') ?? '').trim() || null,
        payload,
      },
      () => setCreateOpen(false),
    );
  }

  async function handleReasonAction(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!reasonAction) return;
    const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim();
    if (reason.length < 5) return;
    await runAction(
      {
        command: reasonAction.command,
        policyId: reasonAction.policy.id,
        reason,
      },
      () => setReasonAction(null),
    );
  }

  const columns: DataColumn<OperationalPolicyRecord>[] = [
    {
      key: 'code',
      label: copy.ph3PolicyCodeLabel,
      render: (row) => (
        <div>
          <strong>{row.policyCode} v{row.versionNumber}</strong>
          <div className="workspace-cell-secondary">{row.title}</div>
        </div>
      ),
    },
    { key: 'type', label: copy.govOverrideTypeLabel, render: (row) => row.policyType },
    {
      key: 'status',
      label: copy.statusLabel,
      render: (row) => (
        <StatusBadge
          status={row.status === 'ACTIVE' ? 'ACTIVE' : row.status === 'REJECTED' || row.status === 'REVOKED' ? 'REJECTED' : 'PENDING'}
          label={row.status}
          size="sm"
        />
      ),
    },
    {
      key: 'authority',
      label: copy.govBoardResolutionRefLabel,
      render: (row) => row.boardResolutionRef || row.delegatedAuthorityRef || copy.customerNone,
    },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (row) => (
        <div className="ph1-action-row">
          {row.status === 'SUBMITTED' && (
            <>
              <ActionButton type="button" variant="primary-pill" size="sm" disabled={busy} onClick={() => void runAction({ command: 'approveOperationalPolicy', policyId: row.id })}>
                {copy.approveButton}
              </ActionButton>
              <ActionButton type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setReasonAction({ command: 'rejectOperationalPolicy', policy: row })}>
                {copy.ph1ReturnBtn}
              </ActionButton>
            </>
          )}
          {row.status === 'ACTIVE' && (
            <ActionButton type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setReasonAction({ command: 'revokeOperationalPolicy', policy: row })}>
              {copy.govRevokeBtn}
            </ActionButton>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="workspace-stack">
      {notice && (
        <InlineNotice
          tone={notice.error ? 'danger' : 'success'}
          message={notice.message}
          onDismiss={() => setNotice(undefined)}
          dismissLabel={copy.customerCloseBtn}
        />
      )}

      <PanelCard
        title={copy.govOperationalPoliciesTitle}
        subtitle={copy.govOperationalPoliciesSubtitle}
        headerAction={(
          <ActionButton type="button" variant="primary-pill" size="sm" icon="add" disabled={busy} onClick={() => setCreateOpen(true)}>
            {copy.govNewOpPolicyBtn}
          </ActionButton>
        )}
      >
        {loading ? (
          <EmptyState icon="hourglass_top" title={copy.govLoadingLabel} description={copy.govOperationalPoliciesSubtitle} />
        ) : (
          <DataTable
            copy={copy}
            columns={columns}
            rows={policies}
            rowKey={(r) => r.id}
            emptyTitle={copy.govOpPolicyEmptyTitle}
            emptyDescription={copy.govOpPolicyEmptyDesc}
          />
        )}
      </PanelCard>

      <ModalDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={copy.govNewOpPolicyBtn}
        icon="tune"
        size="lg"
        closeLabel={copy.customerCloseBtn}
      >
        <form className="nidhi-compact-form-grid nidhi-compact-form-grid--2" onSubmit={(e) => void handlePropose(e)}>
          <label className="workspace-field">
            <span>{copy.govOverrideTypeLabel}</span>
            <select className="form-control" value={selectedType} onChange={(e) => setSelectedType(e.target.value as OperationalPolicyType)}>
              {POLICY_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.ph3PolicyCodeLabel}</span>
            <input name="policyCode" className="form-control" required placeholder="OP-LIMITS-2026" />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govPolicyTitleLabel}</span>
            <input name="title" className="form-control" required minLength={3} />
          </label>
          <label className="workspace-field">
            <span>{copy.govBoardResolutionRefLabel}</span>
            <input name="boardResolutionRef" className="form-control" />
          </label>
          <label className="workspace-field">
            <span>{copy.govDelegationRefLabel}</span>
            <input name="delegatedAuthorityRef" className="form-control" />
          </label>

          {selectedType === 'OPERATIONAL_APPROVAL_LIMITS' && (
            <>
              <label className="workspace-field"><span>{copy.govBmClosureLimitLabel}</span><input name="bmClosure" className="form-control" defaultValue="100000.00" required /></label>
              <label className="workspace-field"><span>{copy.govBmForeclosureLimitLabel}</span><input name="bmForeclosure" className="form-control" defaultValue="200000.00" required /></label>
              <label className="workspace-field"><span>{copy.govCheckerLimitLabel}</span><input name="checkerLimit" className="form-control" defaultValue="500000.00" required /></label>
              <label className="workspace-field"><span>{copy.govEscalationLimitLabel}</span><input name="escalation" className="form-control" defaultValue="1000000.00" required /></label>
              <label className="workspace-field workspace-field--full"><span>{copy.govRequiredDocsLabel}</span><input name="docs" className="form-control" defaultValue="Application,KYC,Passbook" /></label>
            </>
          )}

          {selectedType === 'MATURITY_CLOSURE_POLICY' && (
            <>
              <label className="workspace-field"><span>{copy.govProcessingModeLabel}</span><select name="processingMode" className="form-control" defaultValue="MANUAL"><option value="MANUAL">MANUAL</option><option value="AUTO">AUTO</option></select></label>
              <label className="workspace-field"><span>{copy.govSettlementDaysLabel}</span><input name="settlementTimelineDays" type="number" className="form-control" defaultValue={3} /></label>
              <label className="workspace-field"><span>{copy.govCheckerLimitLabel}</span><input name="approvalLimit" className="form-control" defaultValue="500000.00" required /></label>
              <label className="workspace-field"><span>{copy.govTaxRequiredLabel}</span><input name="taxDeductionRequired" type="checkbox" defaultChecked /></label>
              <label className="workspace-field"><span>{copy.govOutstandingAdjLabel}</span><input name="outstandingAdjustmentAllowed" type="checkbox" /></label>
              <label className="workspace-field workspace-field--full"><span>{copy.govSettlementInstrLabel}</span><input name="settlementInstructions" className="form-control" required defaultValue="Credit verified member bank account upon maturity review." /></label>
              <label className="workspace-field workspace-field--full"><span>{copy.govRenewalInstrLabel}</span><input name="renewalInstructions" className="form-control" required defaultValue="Renew only on explicit member instruction and active product version." /></label>
            </>
          )}

          {selectedType === 'LOAN_FORECLOSURE_POLICY' && (
            <>
              <label className="workspace-field"><span>{copy.govPartialPrepayLabel}</span><input name="partialPrepaymentAllowed" type="checkbox" defaultChecked /></label>
              <label className="workspace-field"><span>{copy.govFullForeclosureLabel}</span><input name="fullForeclosureAllowed" type="checkbox" defaultChecked /></label>
              <label className="workspace-field"><span>{copy.govMinHoldingLabel}</span><input name="minHoldingMonths" type="number" className="form-control" defaultValue={3} /></label>
              <label className="workspace-field"><span>{copy.govForeclosureChargeLabel}</span><input name="foreclosureChargePct" className="form-control" defaultValue="0.00" /></label>
              <label className="workspace-field"><span>{copy.govApprovalHierarchyLabel}</span><select name="approvalHierarchy" className="form-control" defaultValue="BRANCH_MANAGER_WITHIN_LIMIT"><option value="CHECKER_ONLY">CHECKER_ONLY</option><option value="BRANCH_MANAGER_WITHIN_LIMIT">BRANCH_MANAGER_WITHIN_LIMIT</option><option value="MANAGEMENT_ESCALATION">MANAGEMENT_ESCALATION</option></select></label>
              <label className="workspace-field"><span>{copy.govRequiredDocsLabel}</span><input name="docs" className="form-control" defaultValue="Lien Release,Original Title" /></label>
              <label className="workspace-field"><span>{copy.govRequiresProfReviewLabel}</span><input name="requiresProfessionalReview" type="checkbox" /></label>
              <label className="workspace-field"><span>{copy.govSummaryNotesLabel}</span><input name="professionalReviewNotes" className="form-control" /></label>
            </>
          )}

          <div className="workspace-form-actions">
            <ActionButton type="button" variant="secondary" size="sm" onClick={() => setCreateOpen(false)}>
              {copy.customerCloseBtn}
            </ActionButton>
            <ActionButton type="submit" variant="primary-pill" size="sm" icon="send" disabled={busy}>
              {copy.customerEvidenceSubmit}
            </ActionButton>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={Boolean(reasonAction)}
        onClose={() => setReasonAction(null)}
        title={reasonAction?.command === 'revokeOperationalPolicy' ? copy.govRevokeBtn : copy.ph1ReturnBtn}
        subtitle={reasonAction ? `${reasonAction.policy.policyCode} v${reasonAction.policy.versionNumber}` : undefined}
        icon="feedback"
        size="md"
        closeLabel={copy.customerCloseBtn}
      >
        <form className="workspace-form-grid" onSubmit={(e) => void handleReasonAction(e)}>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govReasonLabel}</span>
            <input name="reason" className="form-control" required minLength={5} maxLength={500} />
          </label>
          <div className="workspace-form-actions">
            <ActionButton type="button" variant="secondary" size="sm" onClick={() => setReasonAction(null)}>
              {copy.customerCloseBtn}
            </ActionButton>
            <ActionButton type="submit" variant="primary-pill" size="sm" disabled={busy}>
              {reasonAction?.command === 'revokeOperationalPolicy' ? copy.govRevokeBtn : copy.ph1ReturnBtn}
            </ActionButton>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
