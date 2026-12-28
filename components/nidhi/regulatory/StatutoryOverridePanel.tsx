'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ActionButton,
  DataTable,
  EmptyState,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PanelCard,
  StatusBadge,
  type DataColumn,
  type MetricItem,
} from '@/components/nidhi/ui';
import EvidenceUploader, { type UploadedWorkflowArtifact } from '@/components/nidhi/workflow/EvidenceUploader';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_REGULATORY_API_PATH } from '@/lib/nidhi/edition';
import type {
  StatutoryOverrideDTO,
  StatutoryOverrideScopeType,
  StatutoryOverrideSubject,
  StatutoryOverrideType,
} from '@/lib/nidhi/regulatory/statutoryOverride';

const OVERRIDE_TYPES: StatutoryOverrideType[] = [
  'REGULATORY_AMENDMENT',
  'TRANSITIONAL_PROVISION',
  'STATUTORY_EXEMPTION',
  'REGULATORY_ORDER',
  'LEGAL_INTERPRETATION',
  'COMPANY_EXCEPTION',
  'OTHER',
];

const OVERRIDE_SUBJECTS: StatutoryOverrideSubject[] = [
  'PREMATURE_CLOSURE_STATUTORY',
  'STATUTORY_INTEREST_ELIGIBILITY',
  'DEPOSIT_INTEREST_RATE',
  'AUDITED_NOF_BASIS',
  'DEPOSIT_TO_NOF_RATIO',
  'LOAN_EXPOSURE_LIMITS',
  'TAX_AND_TDS_BASIS',
  'REGULATORY_INTERPRETATION',
  'EXCEPTIONAL_DEATH_CLAIM',
];

const SCOPE_TYPES: StatutoryOverrideScopeType[] = [
  'COMPANY',
  'PRODUCT_CATEGORY',
  'PRODUCT',
  'POLICY_VERSION',
  'BRANCH',
  'TRANSACTION',
];

type DashboardSummary = {
  asOfDate: string;
  totalOverrides: number;
  activeOverrides: number;
  liveEligibleOverrides: number;
  expiringSoonOverrides: Array<{ id: string; overrideCode: string; effectiveTo: string | null }>;
  nonCompliantDeviations: number;
  pendingOverrideReviews: number;
  activeOperationalPolicies: number;
  pendingOperationalPolicies: number;
};

type SimulationResult = {
  overrideId: string;
  overrideCode: string;
  asOfDate: string;
  complianceStatus: string;
  simulationEligible: boolean;
  liveTransactionEligible: boolean;
  reasonCodes: string[];
  note: string;
};

function statusTone(status: string): 'APPROVED' | 'PENDING' | 'REJECTED' | 'DRAFT' | 'ACTIVE' {
  if (status === 'VERIFIED_STATUTORY_EXCEPTION' || status === 'COMPLIANT' || status === 'ACTIVE') return 'ACTIVE';
  if (status === 'APPROVED') return 'APPROVED';
  if (status === 'NON_COMPLIANT_DEVIATION' || status === 'EXPIRED_EXCEPTION' || status === 'REJECTED' || status === 'REVOKED') return 'REJECTED';
  if (status === 'DRAFT') return 'DRAFT';
  return 'PENDING';
}

export default function StatutoryOverridePanel({
  copy,
  activeBranchId,
  businessDate,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
  businessDate: string;
}) {
  const [overrides, setOverrides] = useState<StatutoryOverrideDTO[]>([]);
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [modalNotice, setModalNotice] = useState<string>();
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<StatutoryOverrideDTO | null>(null);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [reviewMode, setReviewMode] = useState<'IN_APP_REVIEWER' | 'EXTERNAL_UPLOADED_EVIDENCE'>('EXTERNAL_UPLOADED_EVIDENCE');
  const [reviewEvidenceRef, setReviewEvidenceRef] = useState('');
  const [reviewEvidenceHash, setReviewEvidenceHash] = useState('');
  const [reviewArtifacts, setReviewArtifacts] = useState<UploadedWorkflowArtifact[]>([]);
  const [authorityModalOpen, setAuthorityModalOpen] = useState(false);
  const [authorityEvidenceHash, setAuthorityEvidenceHash] = useState('');
  const [authorityArtifacts, setAuthorityArtifacts] = useState<UploadedWorkflowArtifact[]>([]);
  const [revokeModalOpen, setRevokeModalOpen] = useState(false);
  const [rejectOrCancelMode, setRejectOrCancelMode] = useState<'rejectOverride' | 'cancelOverride' | null>(null);
  const [simulation, setSimulation] = useState<SimulationResult | null>(null);
  const [rulePreset, setRulePreset] = useState<'CUSTOM' | 'RULE_16_LOAN_STEPPED_RATE_SLAB' | 'RULE_13_6_PRECLOSURE_SLAB_CHART'>('CUSTOM');
  const [createRuleCode, setCreateRuleCode] = useState('');
  const [createSourceRef, setCreateSourceRef] = useState('');
  const [createSubject, setCreateSubject] = useState<StatutoryOverrideSubject>('PREMATURE_CLOSURE_STATUTORY');
  const [createOriginalJson, setCreateOriginalJson] = useState('');
  const [createProposedJson, setCreateProposedJson] = useState('');
  const [nextSlabKey, setNextSlabKey] = useState(2);
  const [loanSlabDraft, setLoanSlabDraft] = useState<Array<{ key: number; label: string; triggerKind: 'DUE_DAY_WINDOW' | 'OVERDUE_DAYS' | 'OVERDUE_MONTHS'; fromValue: string; toValue: string; annualRatePct: string }>>([
    { key: 1, label: '', triggerKind: 'DUE_DAY_WINDOW', fromValue: '', toValue: '', annualRatePct: '' },
  ]);
  const [fdSlabDraft, setFdSlabDraft] = useState<Array<{ key: number; fromMonths: string; toMonths: string; annualRatePct: string }>>([
    { key: 1, fromMonths: '', toMonths: '', annualRatePct: '' },
  ]);

  function applyRulePreset(preset: 'CUSTOM' | 'RULE_16_LOAN_STEPPED_RATE_SLAB' | 'RULE_13_6_PRECLOSURE_SLAB_CHART') {
    setRulePreset(preset);
    if (preset === 'RULE_16_LOAN_STEPPED_RATE_SLAB') {
      setCreateRuleCode('RULE_16_LOAN_STEPPED_RATE_SLAB');
      setCreateSourceRef('Nidhi Rules, 2014 — Rule 16');
      setCreateSubject('STATUTORY_INTEREST_ELIGIBILITY');
      setCreateOriginalJson('"STATUTORY_RULE_16"');
      syncLoanSlabJson(loanSlabDraft);
    } else if (preset === 'RULE_13_6_PRECLOSURE_SLAB_CHART') {
      setCreateRuleCode('RULE_13_6_PRECLOSURE_SLAB_CHART');
      setCreateSourceRef('Nidhi Rules, 2014 — Rule 13(6)');
      setCreateSubject('STATUTORY_INTEREST_ELIGIBILITY');
      setCreateOriginalJson('"STATUTORY_RULE_13_6"');
      syncFdSlabJson(fdSlabDraft);
    }
  }

  function syncLoanSlabJson(rows: typeof loanSlabDraft) {
    const payload = {
      policyMode: 'CLIENT_CUSTOM_SLAB',
      rateInterpretation: 'FINAL_ANNUAL_PCT',
      tiers: rows.map((r) => ({
        label: r.label.trim(),
        triggerKind: r.triggerKind,
        fromValue: Number(r.fromValue),
        toValue: r.toValue.trim() === '' ? null : Number(r.toValue),
        annualRatePct: r.annualRatePct.trim(),
      })),
    };
    setCreateProposedJson(JSON.stringify(payload, null, 2));
  }

  function syncFdSlabJson(rows: typeof fdSlabDraft) {
    const payload = {
      rateInterpretation: 'FINAL_ANNUAL_PCT',
      boundaryConvention: 'INCLUSIVE_LOWER_FIRST',
      slabs: rows.map((r) => ({
        fromMonths: Number(r.fromMonths),
        toMonths: Number(r.toMonths),
        annualRatePct: r.annualRatePct.trim(),
      })),
    };
    setCreateProposedJson(JSON.stringify(payload, null, 2));
  }

  const postRegulatory = useCallback(
    async (payload: Record<string, unknown>) => {
      const res = await fetch(NIDHI_CUSTOMER_REGULATORY_API_PATH, {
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
      const [listData, dashData] = await Promise.all([
        postRegulatory({ command: 'listOverrides' }),
        postRegulatory({ command: 'getGovernanceDashboard', asOfDate: businessDate }),
      ]);
      setOverrides((listData?.overrides as StatutoryOverrideDTO[]) ?? []);
      setDashboard((dashData?.dashboard as DashboardSummary) ?? null);
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setLoading(false);
    }
  }, [businessDate, copy.approvalError, postRegulatory]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      postRegulatory({ command: 'listOverrides' }),
      postRegulatory({ command: 'getGovernanceDashboard', asOfDate: businessDate }),
    ])
      .then(([listData, dashData]) => {
        if (!active) return;
        setOverrides((listData?.overrides as StatutoryOverrideDTO[]) ?? []);
        setDashboard((dashData?.dashboard as DashboardSummary) ?? null);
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
  }, [businessDate, copy.approvalError, postRegulatory]);

  async function runAction(payload: Record<string, unknown>, onDone?: () => void) {
    setBusy(true);
    setNotice(undefined);
    setModalNotice(undefined);
    try {
      const data = await postRegulatory(payload);
      if (data?.override) {
        setSelected(data.override as StatutoryOverrideDTO);
      }
      if (data?.simulation) {
        setSimulation(data.simulation as SimulationResult);
      } else {
        setNotice({ error: false, message: copy.govActionSaved });
      }
      onDone?.();
      await refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : copy.approvalError;
      setNotice({ error: true, message });
      setModalNotice(message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    let originalVal: unknown;
    let proposedVal: unknown;
    try {
      originalVal = JSON.parse(String(fd.get('originalStatutoryValue') ?? '{}'));
      proposedVal = JSON.parse(String(fd.get('proposedOverrideValue') ?? '{}'));
    } catch {
      originalVal = { value: String(fd.get('originalStatutoryValue') ?? '') };
      proposedVal = { value: String(fd.get('proposedOverrideValue') ?? '') };
    }
    const effectiveTo = String(fd.get('effectiveTo') ?? '').trim();
    const legalBasis = String(fd.get('legalRegulatoryBasis') ?? '').trim();
    await runAction(
      {
        command: 'createOverride',
        overrideCode: String(fd.get('overrideCode') ?? '').trim().toUpperCase(),
        scopeType: String(fd.get('scopeType') ?? 'COMPANY'),
        scopeTargetRef: String(fd.get('scopeTargetRef') ?? '').trim() || null,
        statutoryRuleCode: String(fd.get('statutoryRuleCode') ?? '').trim(),
        statutorySourceRef: String(fd.get('statutorySourceRef') ?? '').trim(),
        overrideSubject: String(fd.get('overrideSubject') ?? 'PREMATURE_CLOSURE_STATUTORY'),
        overrideType: String(fd.get('overrideType') ?? 'COMPANY_EXCEPTION'),
        originalStatutoryValue: originalVal,
        proposedOverrideValue: proposedVal,
        reason: String(fd.get('reason') ?? '').trim(),
        legalRegulatoryBasis: legalBasis || null,
        businessJustification: String(fd.get('businessJustification') ?? '').trim(),
        financialImpact: String(fd.get('financialImpact') ?? '').trim() || null,
        effectiveFrom: String(fd.get('effectiveFrom') ?? businessDate),
        effectiveTo: effectiveTo || null,
      },
      () => setCreateOpen(false),
    );
  }

  async function handleReview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return;
    const fd = new FormData(e.currentTarget);
    const evidenceHash = reviewEvidenceHash.trim() || String(fd.get('evidenceHash') ?? '').trim();
    const evidenceRef = reviewEvidenceRef.trim() || String(fd.get('evidenceRef') ?? '').trim();
    await runAction(
      {
        command: 'recordOverrideProfessionalReview',
        overrideId: selected.id,
        slot: String(fd.get('slot') ?? selected.requiredReviews[0] ?? 'CS_OR_LEGAL'),
        discipline: String(fd.get('discipline') ?? 'CS'),
        mode: String(fd.get('mode') ?? 'EXTERNAL_UPLOADED_EVIDENCE'),
        reviewerName: String(fd.get('reviewerName') ?? '').trim(),
        registrationNo: String(fd.get('registrationNo') ?? '').trim() || null,
        decision: String(fd.get('decision') ?? 'APPROVED'),
        opinionSupportsLegality: fd.get('opinionSupportsLegality') === 'on',
        summaryNotes: String(fd.get('summaryNotes') ?? '').trim(),
        evidenceRef: evidenceRef || null,
        evidenceHash: evidenceHash || null,
      },
      () => {
        setReviewEvidenceRef('');
        setReviewEvidenceHash('');
        setReviewArtifacts([]);
        setReviewModalOpen(false);
      },
    );
  }

  async function handleAuthorityApprove(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return;
    const fd = new FormData(e.currentTarget);
    await runAction(
      {
        command: 'approveOverrideCompanyAuthority',
        overrideId: selected.id,
        boardResolutionRef: String(fd.get('boardResolutionRef') ?? '').trim() || null,
        delegatedAuthorityRef: String(fd.get('delegatedAuthorityRef') ?? '').trim() || null,
        authorityEvidenceHash: authorityEvidenceHash.trim() || String(fd.get('authorityEvidenceHash') ?? '').trim(),
        notes: String(fd.get('notes') ?? '').trim() || undefined,
      },
      () => {
        setAuthorityEvidenceHash('');
        setAuthorityArtifacts([]);
        setAuthorityModalOpen(false);
      },
    );
  }

  async function handleRevoke(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return;
    const fd = new FormData(e.currentTarget);
    await runAction(
      {
        command: 'revokeOverride',
        overrideId: selected.id,
        reason: String(fd.get('reason') ?? '').trim(),
      },
      () => setRevokeModalOpen(false),
    );
  }

  async function handleRejectOrCancel(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected || !rejectOrCancelMode) return;
    const fd = new FormData(e.currentTarget);
    await runAction(
      {
        command: rejectOrCancelMode,
        overrideId: selected.id,
        reason: String(fd.get('reason') ?? '').trim(),
      },
      () => setRejectOrCancelMode(null),
    );
  }

  const metrics: MetricItem[] = [
    {
      id: 'active',
      label: copy.govMetricActiveOverrides,
      value: dashboard ? String(dashboard.activeOverrides) : '0',
      icon: 'verified_user',
      tone: 'primary',
    },
    {
      id: 'pending',
      label: copy.govMetricPendingReviews,
      value: dashboard ? String(dashboard.pendingOverrideReviews) : '0',
      icon: 'hourglass_top',
      tone: 'warning',
    },
    {
      id: 'nonCompliant',
      label: copy.govMetricNonCompliant,
      value: dashboard ? String(dashboard.nonCompliantDeviations) : '0',
      icon: 'warning',
      tone: 'danger',
    },
    {
      id: 'expiring',
      label: copy.govMetricExpiringSoon,
      value: dashboard ? String(dashboard.expiringSoonOverrides.length) : '0',
      icon: 'schedule',
      tone: 'info',
    },
  ];

  const columns: DataColumn<StatutoryOverrideDTO>[] = [
    {
      key: 'code',
      label: copy.govOverrideCodeLabel,
      render: (row) => (
        <div>
          <strong>{row.overrideCode} v{row.versionNumber}</strong>
          <div className="workspace-cell-secondary">{row.statutoryRuleCode} · {row.scopeType}</div>
        </div>
      ),
    },
    {
      key: 'type',
      label: copy.govOverrideTypeLabel,
      render: (row) => row.overrideType,
    },
    {
      key: 'workflow',
      label: copy.govWorkflowStatusLabel,
      render: (row) => <StatusBadge status={statusTone(row.workflowStatus)} label={row.workflowStatus} size="sm" />,
    },
    {
      key: 'compliance',
      label: copy.govComplianceStatusLabel,
      render: (row) => <StatusBadge status={statusTone(row.complianceStatus)} label={row.complianceStatus} size="sm" />,
    },
    {
      key: 'eligibility',
      label: copy.govLiveEligibleLabel,
      render: (row) => (
        <StatusBadge
          status={row.liveTransactionEligible ? 'ACTIVE' : 'PENDING'}
          label={row.liveTransactionEligible ? copy.govLiveEligibleYes : copy.govLiveEligibleNo}
          size="sm"
        />
      ),
    },
    {
      key: 'window',
      label: copy.customerPeriodFromLabel,
      render: (row) => `${row.effectiveFrom} → ${row.effectiveTo ?? copy.govOpenEndedLabel}`,
    },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (row) => (
        <ActionButton
          type="button"
          variant="secondary"
          size="sm"
          icon="visibility"
          onClick={() => {
            setModalNotice(undefined);
            setSimulation(null);
            setSelected(row);
          }}
        >
          {copy.policyInspectBtn}
        </ActionButton>
      ),
    },
  ];

  return (
    <div className="workspace-stack">
      <MetricStrip items={metrics} ariaLabel={copy.govTabStatutoryOverrides} variant="wave-compact" size="sm" />

      {notice && (
        <InlineNotice
          tone={notice.error ? 'danger' : 'success'}
          message={notice.message}
          onDismiss={() => setNotice(undefined)}
          dismissLabel={copy.customerCloseBtn}
        />
      )}

      <PanelCard
        title={copy.govOverrideListTitle}
        subtitle={copy.govOverrideListSubtitle}
        headerAction={(
          <ActionButton
            type="button"
            variant="primary-pill"
            size="sm"
            icon="add"
            disabled={busy}
            onClick={() => { setModalNotice(undefined); setCreateOpen(true); }}
          >
            {copy.govNewOverrideBtn}
          </ActionButton>
        )}
      >
        {loading ? (
          <EmptyState icon="hourglass_top" title={copy.govLoadingLabel} description={copy.govOverrideListSubtitle} />
        ) : (
          <DataTable
            copy={copy}
            columns={columns}
            rows={overrides}
            rowKey={(r) => r.id}
            emptyTitle={copy.govOverrideEmptyTitle}
            emptyDescription={copy.govOverrideEmptyDesc}
          />
        )}
      </PanelCard>

      <ModalDialog
        open={createOpen}
        onClose={() => { setModalNotice(undefined); setCreateOpen(false); }}
        title={copy.govNewOverrideBtn}
        subtitle={copy.govOverrideListSubtitle}
        icon="gavel"
        size="lg"
        closeLabel={copy.customerCloseBtn}
      >
        <form className="nidhi-compact-form-grid nidhi-compact-form-grid--2" onSubmit={(e) => void handleCreate(e)}>
          {modalNotice && (
            <div className="workspace-field workspace-field--full">
              <InlineNotice
                tone="danger"
                message={modalNotice}
                onDismiss={() => setModalNotice(undefined)}
                dismissLabel={copy.customerCloseBtn}
              />
            </div>
          )}
          <label className="workspace-field workspace-field--full">
            <span>{copy.uiLoanRulePresetLabel}</span>
            <select
              className="form-control"
              value={rulePreset}
              onChange={(e) => applyRulePreset(e.target.value as 'CUSTOM' | 'RULE_16_LOAN_STEPPED_RATE_SLAB' | 'RULE_13_6_PRECLOSURE_SLAB_CHART')}
            >
              <option value="CUSTOM">{copy.uiLoanRulePresetCustom}</option>
              <option value="RULE_16_LOAN_STEPPED_RATE_SLAB">{copy.uiLoanRulePresetLoanSlab}</option>
              <option value="RULE_13_6_PRECLOSURE_SLAB_CHART">{copy.uiLoanRulePresetFdSlab}</option>
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.govOverrideCodeLabel}</span>
            <input name="overrideCode" className="form-control" required />
          </label>
          <label className="workspace-field">
            <span>{copy.govStatutoryRuleCodeLabel}</span>
            <input
              name="statutoryRuleCode"
              className="form-control"
              required
              value={createRuleCode}
              onChange={(e) => setCreateRuleCode(e.target.value)}
            />
          </label>
          <label className="workspace-field">
            <span>{copy.govStatutorySourceRefLabel}</span>
            <input
              name="statutorySourceRef"
              className="form-control"
              required
              value={createSourceRef}
              onChange={(e) => setCreateSourceRef(e.target.value)}
            />
          </label>
          <label className="workspace-field">
            <span>{copy.govOverrideSubjectLabel}</span>
            <select
              name="overrideSubject"
              className="form-control"
              value={createSubject}
              onChange={(e) => setCreateSubject(e.target.value as StatutoryOverrideSubject)}
            >
              {OVERRIDE_SUBJECTS.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.govOverrideTypeLabel}</span>
            <select name="overrideType" className="form-control" defaultValue="COMPANY_EXCEPTION">
              {OVERRIDE_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.govScopeTypeLabel}</span>
            <select name="scopeType" className="form-control" defaultValue="COMPANY">
              {SCOPE_TYPES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.govScopeTargetRefLabel}</span>
            <input name="scopeTargetRef" className="form-control" placeholder="Optional product / branch / txn ref" />
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodFromLabel}</span>
            <input name="effectiveFrom" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodToLabel}</span>
            <input name="effectiveTo" type="date" className="form-control" />
          </label>
          {(createRuleCode.trim() === 'RULE_16_LOAN_STEPPED_RATE_SLAB' || rulePreset === 'RULE_16_LOAN_STEPPED_RATE_SLAB') && (
            <div className="workspace-field workspace-field--full">
              <div className="nidhi-slab-builder">
                <div className="nidhi-slab-builder__head">
                  <h4 className="nidhi-slab-builder__title">{copy.uiLoanSlabBuilderTitle}</h4>
                  <ActionButton
                    type="button"
                    variant="outline-pill"
                    size="sm"
                    icon="add"
                    onClick={() => {
                      const next = [...loanSlabDraft, { key: nextSlabKey, label: '', triggerKind: 'OVERDUE_MONTHS' as const, fromValue: '', toValue: '', annualRatePct: '' }];
                      setNextSlabKey((k) => k + 1);
                      setLoanSlabDraft(next);
                      syncLoanSlabJson(next);
                    }}
                  >
                    {copy.uiLoanRateSlabAddTier}
                  </ActionButton>
                </div>
                <span className="workspace-cell-secondary">{copy.uiLoanSlabBuilderHint}</span>
                {loanSlabDraft.map((row) => (
                  <div key={row.key} className="nidhi-slab-builder__row">
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabLabel}</span>
                      <input
                        className="form-control"
                        value={row.label}
                        onChange={(e) => {
                          const next = loanSlabDraft.map((r) => (r.key === row.key ? { ...r, label: e.target.value } : r));
                          setLoanSlabDraft(next);
                          syncLoanSlabJson(next);
                        }}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabTrigger}</span>
                      <select
                        className="form-control"
                        value={row.triggerKind}
                        onChange={(e) => {
                          const next = loanSlabDraft.map((r) => (r.key === row.key ? { ...r, triggerKind: e.target.value as 'DUE_DAY_WINDOW' | 'OVERDUE_DAYS' | 'OVERDUE_MONTHS' } : r));
                          setLoanSlabDraft(next);
                          syncLoanSlabJson(next);
                        }}
                      >
                        <option value="DUE_DAY_WINDOW">{copy.uiLoanRateSlabTriggerDueDay}</option>
                        <option value="OVERDUE_DAYS">{copy.uiLoanRateSlabTriggerOverdueDays}</option>
                        <option value="OVERDUE_MONTHS">{copy.uiLoanRateSlabTriggerOverdueMonths}</option>
                      </select>
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabFrom}</span>
                      <input
                        type="number"
                        className="form-control"
                        value={row.fromValue}
                        onChange={(e) => {
                          const next = loanSlabDraft.map((r) => (r.key === row.key ? { ...r, fromValue: e.target.value } : r));
                          setLoanSlabDraft(next);
                          syncLoanSlabJson(next);
                        }}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabTo}</span>
                      <input
                        type="number"
                        className="form-control"
                        value={row.toValue}
                        onChange={(e) => {
                          const next = loanSlabDraft.map((r) => (r.key === row.key ? { ...r, toValue: e.target.value } : r));
                          setLoanSlabDraft(next);
                          syncLoanSlabJson(next);
                        }}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabRatePct}</span>
                      <input
                        className="form-control"
                        inputMode="decimal"
                        value={row.annualRatePct}
                        onChange={(e) => {
                          const next = loanSlabDraft.map((r) => (r.key === row.key ? { ...r, annualRatePct: e.target.value } : r));
                          setLoanSlabDraft(next);
                          syncLoanSlabJson(next);
                        }}
                      />
                    </label>
                    <ActionButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={loanSlabDraft.length <= 1}
                      onClick={() => {
                        const next = loanSlabDraft.filter((r) => r.key !== row.key);
                        setLoanSlabDraft(next);
                        syncLoanSlabJson(next);
                      }}
                    >
                      {copy.uiLoanRateSlabRemoveTier}
                    </ActionButton>
                  </div>
                ))}
              </div>
            </div>
          )}
          {(createRuleCode.trim() === 'RULE_13_6_PRECLOSURE_SLAB_CHART' || rulePreset === 'RULE_13_6_PRECLOSURE_SLAB_CHART') && (
            <div className="workspace-field workspace-field--full">
              <div className="nidhi-slab-builder">
                <div className="nidhi-slab-builder__head">
                  <h4 className="nidhi-slab-builder__title">{copy.uiLoanSlabBuilderTitle}</h4>
                  <ActionButton
                    type="button"
                    variant="outline-pill"
                    size="sm"
                    icon="add"
                    onClick={() => {
                      const next = [...fdSlabDraft, { key: nextSlabKey, fromMonths: '', toMonths: '', annualRatePct: '' }];
                      setNextSlabKey((k) => k + 1);
                      setFdSlabDraft(next);
                      syncFdSlabJson(next);
                    }}
                  >
                    {copy.uiLoanRateSlabAddTier}
                  </ActionButton>
                </div>
                <span className="workspace-cell-secondary">{copy.uiLoanSlabBuilderHint}</span>
                {fdSlabDraft.map((row) => (
                  <div key={row.key} className="nidhi-slab-builder__row--fd">
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabFrom}</span>
                      <input
                        type="number"
                        className="form-control"
                        value={row.fromMonths}
                        onChange={(e) => {
                          const next = fdSlabDraft.map((r) => (r.key === row.key ? { ...r, fromMonths: e.target.value } : r));
                          setFdSlabDraft(next);
                          syncFdSlabJson(next);
                        }}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabTo}</span>
                      <input
                        type="number"
                        className="form-control"
                        value={row.toMonths}
                        onChange={(e) => {
                          const next = fdSlabDraft.map((r) => (r.key === row.key ? { ...r, toMonths: e.target.value } : r));
                          setFdSlabDraft(next);
                          syncFdSlabJson(next);
                        }}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabRatePct}</span>
                      <input
                        className="form-control"
                        inputMode="decimal"
                        value={row.annualRatePct}
                        onChange={(e) => {
                          const next = fdSlabDraft.map((r) => (r.key === row.key ? { ...r, annualRatePct: e.target.value } : r));
                          setFdSlabDraft(next);
                          syncFdSlabJson(next);
                        }}
                      />
                    </label>
                    <ActionButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={fdSlabDraft.length <= 1}
                      onClick={() => {
                        const next = fdSlabDraft.filter((r) => r.key !== row.key);
                        setFdSlabDraft(next);
                        syncFdSlabJson(next);
                      }}
                    >
                      {copy.uiLoanRateSlabRemoveTier}
                    </ActionButton>
                  </div>
                ))}
              </div>
            </div>
          )}
          <label className="workspace-field">
            <span>{copy.govOriginalValueLabel}</span>
            <input
              name="originalStatutoryValue"
              className="form-control"
              required
              value={createOriginalJson}
              onChange={(e) => setCreateOriginalJson(e.target.value)}
            />
          </label>
          <label className="workspace-field">
            <span>{copy.govProposedValueLabel}</span>
            <input
              name="proposedOverrideValue"
              className="form-control"
              required
              value={createProposedJson}
              onChange={(e) => setCreateProposedJson(e.target.value)}
            />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govReasonLabel}</span>
            <input name="reason" className="form-control" required minLength={8} />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govLegalBasisLabel}</span>
            <input name="legalRegulatoryBasis" className="form-control" />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govJustificationLabel}</span>
            <input name="businessJustification" className="form-control" required minLength={8} />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govFinancialImpactLabel}</span>
            <input name="financialImpact" className="form-control" />
          </label>
          <div className="workspace-form-actions">
            <ActionButton type="button" variant="secondary" size="sm" onClick={() => setCreateOpen(false)}>
              {copy.customerCloseBtn}
            </ActionButton>
            <ActionButton type="submit" variant="primary-pill" size="sm" icon="save" disabled={busy}>
              {copy.ph1SaveDraftBtn}
            </ActionButton>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={Boolean(selected)}
        onClose={() => { setModalNotice(undefined); setSelected(null); }}
        title={selected ? `${selected.overrideCode} v${selected.versionNumber}` : ''}
        subtitle={selected ? `${selected.statutoryRuleCode} · ${selected.statutorySourceRef}` : undefined}
        icon="policy"
        size="lg"
        closeLabel={copy.customerCloseBtn}
      >
        {selected && (
          <div className="workspace-stack">
            {modalNotice && (
              <InlineNotice
                tone="danger"
                message={modalNotice}
                onDismiss={() => setModalNotice(undefined)}
                dismissLabel={copy.customerCloseBtn}
              />
            )}
            <div className="nidhi-row-gap-sm">
              <StatusBadge status={statusTone(selected.workflowStatus)} label={selected.workflowStatus} />
              <StatusBadge status={statusTone(selected.complianceStatus)} label={selected.complianceStatus} />
              <StatusBadge
                status={selected.liveTransactionEligible ? 'ACTIVE' : 'PENDING'}
                label={selected.liveTransactionEligible ? copy.govLiveEligibleYes : copy.govLiveEligibleNo}
              />
            </div>

            {selected.complianceStatus === 'NON_COMPLIANT_DEVIATION' && (
              <InlineNotice tone="danger" message={copy.govNonCompliantWarning} />
            )}

            <div className="workspace-grid-2">
              <PanelCard title={copy.govOriginalValueLabel} size="sm">
                <pre className="ph1-code-pre">{JSON.stringify(selected.originalStatutoryValue, null, 2)}</pre>
              </PanelCard>
              <PanelCard title={copy.govProposedValueLabel} size="sm">
                <pre className="ph1-code-pre">{JSON.stringify(selected.proposedOverrideValue, null, 2)}</pre>
              </PanelCard>
            </div>

            <PanelCard title={copy.govProfessionalReviewsTitle} size="sm">
              <p className="workspace-cell-secondary">
                {copy.govRequiredSlotsLabel}: {selected.requiredReviews.join(', ')}
              </p>
              {(selected.boardResolutionRef || selected.delegatedAuthorityRef) && (
                <p className="workspace-cell-secondary">
                  {selected.boardResolutionRef ? `${copy.govBoardResolutionRefLabel}: ${selected.boardResolutionRef}` : ''}
                  {selected.boardResolutionRef && selected.delegatedAuthorityRef ? ' · ' : ''}
                  {selected.delegatedAuthorityRef ? `${copy.govDelegationRefLabel}: ${selected.delegatedAuthorityRef}` : ''}
                </p>
              )}
              {selected.rejectionReason && (
                <p className="workspace-cell-secondary">{copy.govReasonLabel}: {selected.rejectionReason}</p>
              )}
              {selected.revocationReason && (
                <p className="workspace-cell-secondary">{copy.govReasonLabel}: {selected.revocationReason}</p>
              )}
              {selected.professionalReviews.length === 0 ? (
                <p className="muted">{copy.govNoReviewsYet}</p>
              ) : (
                <ul className="workspace-kv-list">
                  {selected.professionalReviews.map((rev) => (
                    <li key={rev.id}>
                      <strong>{rev.discipline} ({rev.mode})</strong> · {rev.reviewerName} · {rev.decision}
                      {rev.registrationNo ? ` · ${rev.registrationNo}` : ''}
                      {rev.evidenceRef ? ` · ${rev.evidenceRef}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </PanelCard>

            {simulation && (
              <PanelCard title={copy.govSimulationResultTitle} size="sm">
                <p>{simulation.note}</p>
                <p className="workspace-cell-secondary">
                  {simulation.complianceStatus} · {simulation.reasonCodes.join(', ')}
                </p>
              </PanelCard>
            )}

            <div className="ph1-action-row">
              {selected.workflowStatus === 'DRAFT' && (
                <ActionButton type="button" variant="primary-pill" size="sm" disabled={busy} onClick={() => void runAction({ command: 'submitOverride', overrideId: selected.id })}>
                  {copy.customerEvidenceSubmit}
                </ActionButton>
              )}
              {selected.workflowStatus === 'PROFESSIONAL_REVIEW' && (
                <ActionButton type="button" variant="primary-pill" size="sm" disabled={busy} onClick={() => { setModalNotice(undefined); setReviewMode('EXTERNAL_UPLOADED_EVIDENCE'); setReviewEvidenceRef(''); setReviewEvidenceHash(''); setReviewArtifacts([]); setReviewModalOpen(true); }}>
                  {copy.govRecordReviewBtn}
                </ActionButton>
              )}
              {selected.workflowStatus === 'COMPANY_AUTHORITY_APPROVAL' && (
                <ActionButton type="button" variant="primary-pill" size="sm" disabled={busy} onClick={() => { setModalNotice(undefined); setAuthorityEvidenceHash(''); setAuthorityArtifacts([]); setAuthorityModalOpen(true); }}>
                  {copy.govAuthorityApproveBtn}
                </ActionButton>
              )}
              {selected.workflowStatus === 'AUTHORIZED_CHECKER_APPROVAL' && (
                <ActionButton type="button" variant="primary-pill" size="sm" disabled={busy} onClick={() => void runAction({ command: 'approveOverrideChecker', overrideId: selected.id })}>
                  {copy.govCheckerApproveBtn}
                </ActionButton>
              )}
              {selected.workflowStatus === 'APPROVED' && (
                <ActionButton type="button" variant="primary-pill" size="sm" disabled={busy} onClick={() => void runAction({ command: 'activateOverride', overrideId: selected.id, asOfDate: businessDate })}>
                  {copy.govActivateBtn}
                </ActionButton>
              )}
              {selected.workflowStatus === 'ACTIVE' && (
                <ActionButton type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { setModalNotice(undefined); setRevokeModalOpen(true); }}>
                  {copy.govRevokeBtn}
                </ActionButton>
              )}
              {['PROFESSIONAL_REVIEW', 'COMPANY_AUTHORITY_APPROVAL', 'AUTHORIZED_CHECKER_APPROVAL'].includes(selected.workflowStatus) && (
                <ActionButton type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { setModalNotice(undefined); setRejectOrCancelMode('rejectOverride'); }}>
                  {copy.rejectButton}
                </ActionButton>
              )}
              {['DRAFT', 'PROFESSIONAL_REVIEW', 'COMPANY_AUTHORITY_APPROVAL', 'AUTHORIZED_CHECKER_APPROVAL', 'APPROVED'].includes(selected.workflowStatus) && (
                <ActionButton type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setModalNotice(undefined); setRejectOrCancelMode('cancelOverride'); }}>
                  {copy.uiCancelBtn}
                </ActionButton>
              )}
              <ActionButton type="button" variant="outline-pill" size="sm" disabled={busy} onClick={() => void runAction({ command: 'simulateOverrideImpact', overrideId: selected.id, asOfDate: businessDate })}>
                {copy.govSimulateBtn}
              </ActionButton>
            </div>
          </div>
        )}
      </ModalDialog>

      <ModalDialog
        open={reviewModalOpen}
        onClose={() => { setModalNotice(undefined); setReviewEvidenceRef(''); setReviewEvidenceHash(''); setReviewArtifacts([]); setReviewModalOpen(false); }}
        title={copy.govRecordReviewBtn}
        icon="fact_check"
        size="md"
        closeLabel={copy.customerCloseBtn}
      >
        {selected && (
          <form className="workspace-form-grid" onSubmit={(e) => void handleReview(e)}>
            {modalNotice && (
              <div className="workspace-field workspace-field--full">
                <InlineNotice
                  tone="danger"
                  message={modalNotice}
                  onDismiss={() => setModalNotice(undefined)}
                  dismissLabel={copy.customerCloseBtn}
                />
              </div>
            )}
            <label className="workspace-field">
              <span>{copy.govReviewSlotLabel}</span>
              <select name="slot" className="form-control" defaultValue={selected.requiredReviews[0] ?? 'CS_OR_LEGAL'}>
                {selected.requiredReviews.map((slot) => (
                  <option key={slot} value={slot}>{slot}</option>
                ))}
              </select>
            </label>
            <label className="workspace-field">
              <span>{copy.govDisciplineLabel}</span>
              <select name="discipline" className="form-control" defaultValue="CS">
                <option value="CA">CA</option>
                <option value="CS">CS</option>
                <option value="COMPLIANCE">COMPLIANCE</option>
                <option value="LEGAL">LEGAL</option>
              </select>
            </label>
            <label className="workspace-field">
              <span>{copy.govReviewModeLabel}</span>
              <select
                name="mode"
                className="form-control"
                value={reviewMode}
                onChange={(e) => setReviewMode(e.target.value as 'IN_APP_REVIEWER' | 'EXTERNAL_UPLOADED_EVIDENCE')}
              >
                <option value="IN_APP_REVIEWER">IN_APP_REVIEWER</option>
                <option value="EXTERNAL_UPLOADED_EVIDENCE">EXTERNAL_UPLOADED_EVIDENCE</option>
              </select>
            </label>
            <label className="workspace-field">
              <span>{copy.govReviewerNameLabel}</span>
              <input name="reviewerName" className="form-control" required minLength={2} />
            </label>
            <label className="workspace-field">
              <span>{copy.govRegistrationNoLabel}</span>
              <input name="registrationNo" className="form-control" />
            </label>
            <label className="workspace-field">
              <span>{copy.govDecisionLabel}</span>
              <select name="decision" className="form-control" defaultValue="APPROVED">
                <option value="APPROVED">APPROVED</option>
                <option value="CONDITIONAL">CONDITIONAL</option>
                <option value="REJECTED">REJECTED</option>
              </select>
            </label>
            <div className="workspace-field workspace-field--full">
              <EvidenceUploader
                copy={copy}
                activeBranchId={activeBranchId}
                category="DOCUMENT"
                subjectRef={`override-opinion-${selected.overrideCode.toLowerCase().replace(/[^a-z0-9_.-]/g, '-')}`}
                label={copy.govUploadOpinionPdfLabel}
                disabled={busy}
                artifacts={reviewArtifacts}
                onUploaded={(art) => {
                  setReviewArtifacts([art]);
                  setReviewEvidenceRef(art.evidenceId);
                  setReviewEvidenceHash(art.checksumSha256);
                }}
              />
            </div>
            <label className="workspace-field workspace-field--full">
              <span>{copy.govEvidenceRefLabel}</span>
              <input
                name="evidenceRef"
                className="form-control"
                value={reviewEvidenceRef}
                onChange={(e) => setReviewEvidenceRef(e.target.value)}
                required={reviewMode === 'EXTERNAL_UPLOADED_EVIDENCE'}
              />
            </label>
            <label className="workspace-field workspace-field--full">
              <span>{copy.govEvidenceHashLabel}</span>
              <input
                name="evidenceHash"
                className="form-control"
                value={reviewEvidenceHash}
                onChange={(e) => setReviewEvidenceHash(e.target.value)}
                required={reviewMode === 'EXTERNAL_UPLOADED_EVIDENCE'}
                minLength={64}
                maxLength={64}
                pattern="[a-fA-F0-9]{64}"
              />
            </label>
            <label className="workspace-field workspace-field--full">
              <span>{copy.govOpinionLegalityLabel}</span>
              <input name="opinionSupportsLegality" type="checkbox" />
            </label>
            <label className="workspace-field workspace-field--full">
              <span>{copy.govSummaryNotesLabel}</span>
              <input name="summaryNotes" className="form-control" required minLength={8} />
            </label>
            <div className="workspace-form-actions">
              <ActionButton type="submit" variant="primary-pill" size="sm" disabled={busy}>
                {copy.govRecordReviewBtn}
              </ActionButton>
            </div>
          </form>
        )}
      </ModalDialog>

      <ModalDialog
        open={authorityModalOpen}
        onClose={() => { setModalNotice(undefined); setAuthorityEvidenceHash(''); setAuthorityArtifacts([]); setAuthorityModalOpen(false); }}
        title={copy.govAuthorityApproveBtn}
        icon="verified"
        size="md"
        closeLabel={copy.customerCloseBtn}
      >
        <form className="workspace-form-grid" onSubmit={(e) => void handleAuthorityApprove(e)}>
          {modalNotice && (
            <div className="workspace-field workspace-field--full">
              <InlineNotice
                tone="danger"
                message={modalNotice}
                onDismiss={() => setModalNotice(undefined)}
                dismissLabel={copy.customerCloseBtn}
              />
            </div>
          )}
          <label className="workspace-field workspace-field--full">
            <span>{copy.govBoardResolutionRefLabel}</span>
            <input name="boardResolutionRef" className="form-control" placeholder="BR-2026-04-12" />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govDelegationRefLabel}</span>
            <input name="delegatedAuthorityRef" className="form-control" />
          </label>
          <div className="workspace-field workspace-field--full">
            <EvidenceUploader
              copy={copy}
              activeBranchId={activeBranchId}
              category="DOCUMENT"
              subjectRef={`override-authority-${(selected?.overrideCode ?? 'board').toLowerCase().replace(/[^a-z0-9_.-]/g, '-')}`}
              label={copy.govUploadAuthorityPdfLabel}
              disabled={busy}
              artifacts={authorityArtifacts}
              onUploaded={(art) => {
                setAuthorityArtifacts([art]);
                setAuthorityEvidenceHash(art.checksumSha256);
              }}
            />
          </div>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govEvidenceHashLabel}</span>
            <input
              name="authorityEvidenceHash"
              className="form-control"
              value={authorityEvidenceHash}
              onChange={(e) => setAuthorityEvidenceHash(e.target.value)}
              required
              minLength={64}
              maxLength={64}
              pattern="[a-fA-F0-9]{64}"
            />
          </label>
          <label className="workspace-field workspace-field--full">
            <span>{copy.govSummaryNotesLabel}</span>
            <input name="notes" className="form-control" />
          </label>
          <div className="workspace-form-actions">
            <ActionButton type="submit" variant="primary-pill" size="sm" disabled={busy}>
              {copy.govAuthorityApproveBtn}
            </ActionButton>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={revokeModalOpen}
        onClose={() => { setModalNotice(undefined); setRevokeModalOpen(false); }}
        title={copy.govRevokeBtn}
        icon="block"
        size="md"
        closeLabel={copy.customerCloseBtn}
      >
        <form className="workspace-form-grid" onSubmit={(e) => void handleRevoke(e)}>
          {modalNotice && (
            <div className="workspace-field workspace-field--full">
              <InlineNotice
                tone="danger"
                message={modalNotice}
                onDismiss={() => setModalNotice(undefined)}
                dismissLabel={copy.customerCloseBtn}
              />
            </div>
          )}
          <label className="workspace-field workspace-field--full">
            <span>{copy.govReasonLabel}</span>
            <input name="reason" className="form-control" required minLength={8} />
          </label>
          <div className="workspace-form-actions">
            <ActionButton type="submit" variant="primary-pill" size="sm" disabled={busy}>
              {copy.govRevokeBtn}
            </ActionButton>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={Boolean(rejectOrCancelMode)}
        onClose={() => { setModalNotice(undefined); setRejectOrCancelMode(null); }}
        title={rejectOrCancelMode === 'rejectOverride' ? copy.rejectButton : copy.uiCancelBtn}
        subtitle={selected ? `${selected.overrideCode} v${selected.versionNumber}` : undefined}
        icon="cancel"
        size="md"
        closeLabel={copy.customerCloseBtn}
      >
        <form className="workspace-form-grid" onSubmit={(e) => void handleRejectOrCancel(e)}>
          {modalNotice && (
            <div className="workspace-field workspace-field--full">
              <InlineNotice
                tone="danger"
                message={modalNotice}
                onDismiss={() => setModalNotice(undefined)}
                dismissLabel={copy.customerCloseBtn}
              />
            </div>
          )}
          <label className="workspace-field workspace-field--full">
            <span>{copy.govReasonLabel}</span>
            <input
              name="reason"
              className="form-control"
              required={rejectOrCancelMode === 'rejectOverride'}
              minLength={rejectOrCancelMode === 'rejectOverride' ? 8 : 0}
              maxLength={1000}
            />
          </label>
          <div className="workspace-form-actions">
            <ActionButton type="button" variant="secondary" size="sm" onClick={() => setRejectOrCancelMode(null)}>
              {copy.customerCloseBtn}
            </ActionButton>
            <ActionButton type="submit" variant="primary-pill" size="sm" disabled={busy}>
              {rejectOrCancelMode === 'rejectOverride' ? copy.rejectButton : copy.uiCancelBtn}
            </ActionButton>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
