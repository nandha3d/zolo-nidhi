'use client';

import { useState, type FormEvent } from 'react';
import {
  ActionButton,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PanelCard,
  StatusBadge,
  type MetricItem,
} from '@/components/nidhi/ui';
import EvidenceUploader, { type UploadedWorkflowArtifact } from '@/components/nidhi/workflow/EvidenceUploader';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_REGULATORY_API_PATH } from '@/lib/nidhi/edition';
import { deriveLastWeekdayOfMonth, deriveSecondPrecedingYearMonth } from '@/lib/nidhi/phase1Calculators';

export type ApplicabilityProfileItem = {
  id: string;
  revision: number;
  legalName: string;
  incorporationDate: string;
  cohort: string;
  declarationStatus: string;
  gazetteReference: string | null;
  gazetteDate?: string | null;
  ndh4FilingRef?: string | null;
  ndh4FiledAt?: string | null;
  commencementFilingRef?: string | null;
  commencementVerified: boolean;
  fitAndProperVerified: boolean;
  operatingStatus: string;
  registeredState: string;
  registeredDistrict: string;
  threeConsecutiveProfitYears: boolean;
  fieldCollectionPermitted?: boolean;
  auditedDepositTotal: string | null;
  auditedStatementDate: string | null;
  auditedPaidUpCapital: string | null;
  auditedFreeReserves: string | null;
  accumulatedLosses: string | null;
  intangibleAssets: string | null;
  auditedNof?: string | null;
  depositCeiling?: string | null;
  priorYearDividendPct?: string | null;
  externalDepositRateCapPct: string | null;
  externalRateSourceRef?: string | null;
  highestOfferedDepositRatePct: string | null;
  savingsBenchmarkRatePct: string | null;
  governanceRecordsJson?: unknown;
  evidenceArtifactIdsJson?: unknown;
  isSyntheticTraining: boolean;
  professionalReviewStatus?: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  approvedAt: string | null;
};

const FORM_ID = 'wp29-applicability-form';

export default function CompanyApplicabilityPanel({
  copy,
  activeBranchId,
  reviewerRole,
  profiles,
  onMutated,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
  reviewerRole: 'maker' | 'checker' | null;
  profiles: ApplicabilityProfileItem[];
  onMutated: () => void;
}) {
  const active = profiles.find((p) => Boolean(p.approvedAt)) ?? profiles[0] ?? null;
  const pending = profiles.find((p) => !p.approvedAt) ?? null;

  const govObj = active?.governanceRecordsJson && typeof active.governanceRecordsJson === 'object' && !Array.isArray(active.governanceRecordsJson)
    ? (active.governanceRecordsJson as Record<string, unknown>)
    : null;
  const initialWorkingDays = Array.isArray(govObj?.approvedWorkingDays)
    ? govObj.approvedWorkingDays.map(String).join(', ')
    : '';

  const [proposeOpen, setProposeOpen] = useState(false);
  const [legalName, setLegalName] = useState(active?.legalName ?? '');
  const [incorporationDate, setIncorporationDate] = useState(active?.incorporationDate ?? '');
  const [declarationStatus, setDeclarationStatus] = useState<'DECLARED' | 'PENDING_DECLARATION' | 'REJECTED' | 'UNDECLARED' | 'DEEMED_REVIEW_REQUIRED'>(
    (active?.declarationStatus as 'DECLARED') ?? 'PENDING_DECLARATION',
  );
  const [gazetteReference, setGazetteReference] = useState(active?.gazetteReference ?? '');
  const [gazetteDate, setGazetteDate] = useState(active?.gazetteDate ?? '');
  const [ndh4FilingRef, setNdh4FilingRef] = useState(active?.ndh4FilingRef ?? '');
  const [ndh4FiledAt, setNdh4FiledAt] = useState(active?.ndh4FiledAt ?? '');
  const [commencementFilingRef, setCommencementFilingRef] = useState(active?.commencementFilingRef ?? '');
  const [operatingStatus, setOperatingStatus] = useState<'SANDBOX_ACTIVE' | 'RESTRICTED_SERVICING_ONLY' | 'SUSPENDED'>(
    (active?.operatingStatus as 'SANDBOX_ACTIVE') ?? 'RESTRICTED_SERVICING_ONLY',
  );
  const [registeredState, setRegisteredState] = useState(active?.registeredState ?? '');
  const [registeredDistrict, setRegisteredDistrict] = useState(active?.registeredDistrict ?? '');
  const [auditedPaidUpCapital, setAuditedPaidUpCapital] = useState(active?.auditedPaidUpCapital ?? '');
  const [auditedFreeReserves, setAuditedFreeReserves] = useState(active?.auditedFreeReserves ?? '');
  const [accumulatedLosses, setAccumulatedLosses] = useState(active?.accumulatedLosses ?? '');
  const [intangibleAssets, setIntangibleAssets] = useState(active?.intangibleAssets ?? '');
  const [auditedDepositTotal, setAuditedDepositTotal] = useState(active?.auditedDepositTotal ?? '');
  const [auditedStatementDate, setAuditedStatementDate] = useState(active?.auditedStatementDate ?? '');
  const [priorYearDividendPct, setPriorYearDividendPct] = useState(active?.priorYearDividendPct ?? '');
  const [externalRateCap, setExternalRateCap] = useState(active?.externalDepositRateCapPct ?? '');
  const [externalRateSourceRef, setExternalRateSourceRef] = useState(active?.externalRateSourceRef ?? '');
  const [highestOfferedDepositRatePct, setHighestOfferedDepositRatePct] = useState(active?.highestOfferedDepositRatePct ?? '');
  const [savingsBenchmarkRatePct, setSavingsBenchmarkRatePct] = useState(active?.savingsBenchmarkRatePct ?? '');
  const [commencementVerified, setCommencementVerified] = useState(Boolean(active?.commencementVerified));
  const [fitAndProperVerified, setFitAndProperVerified] = useState(Boolean(active?.fitAndProperVerified));
  const [threeConsecutiveProfitYears, setThreeConsecutiveProfitYears] = useState(Boolean(active?.threeConsecutiveProfitYears));
  const [fieldCollectionPermitted, setFieldCollectionPermitted] = useState(Boolean(active?.fieldCollectionPermitted));
  const [isSyntheticTraining, setIsSyntheticTraining] = useState(Boolean(active?.isSyntheticTraining));
  const [approvedWorkingDaysText, setApprovedWorkingDaysText] = useState(initialWorkingDays);
  const [artifacts, setArtifacts] = useState<UploadedWorkflowArtifact[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger' | 'warning'; message: string } | null>(null);

  function loadSyntheticTemplate() {
    const todayIso = new Date().toISOString().slice(0, 10);
    const rule14Day = deriveLastWeekdayOfMonth(deriveSecondPrecedingYearMonth(todayIso));
    setLegalName('Navodaya Nidhi Limited (Synthetic Sandbox)');
    setIncorporationDate('2017-06-15');
    setDeclarationStatus('DECLARED');
    setGazetteReference('G.S.R. 258(E)');
    setGazetteDate('2020-04-15');
    setNdh4FilingRef('NDH4-SANDBOX-01');
    setNdh4FiledAt('2020-05-01');
    setCommencementFilingRef('INC20A-SANDBOX-01');
    setOperatingStatus('SANDBOX_ACTIVE');
    setRegisteredState('Tamil Nadu');
    setRegisteredDistrict('Chennai');
    setAuditedPaidUpCapital('1500000.00');
    setAuditedFreeReserves('3000000.00');
    setAccumulatedLosses('100000.00');
    setIntangibleAssets('50000.00');
    setAuditedDepositTotal('45000000.00');
    setAuditedStatementDate(rule14Day);
    setPriorYearDividendPct('10.00');
    setExternalRateCap('12.50');
    setExternalRateSourceRef('RBI-NBFC-ND-SANDBOX');
    setHighestOfferedDepositRatePct('10.00');
    setSavingsBenchmarkRatePct('3.50');
    setCommencementVerified(true);
    setFitAndProperVerified(true);
    setThreeConsecutiveProfitYears(true);
    setFieldCollectionPermitted(false);
    setApprovedWorkingDaysText(rule14Day);
    setIsSyntheticTraining(true);
    setNotice({ tone: 'warning', message: copy.wp29SyntheticTemplateLoadedMsg });
  }

  async function handlePropose(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const workingDays = approvedWorkingDaysText
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
      const existingEvidence = Array.isArray(active?.evidenceArtifactIdsJson)
        ? active.evidenceArtifactIdsJson.map(String)
        : [];
      const evidenceIds = [
        ...existingEvidence,
        ...artifacts.map((a) => a.evidenceId),
      ].filter((id) => /^[a-z0-9][a-z0-9_.-]{0,127}$/.test(id));
      const res = await fetch(NIDHI_CUSTOMER_REGULATORY_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
        body: JSON.stringify({
          command: 'proposeApplicabilityProfile',
          legalName,
          incorporationDate,
          declarationStatus,
          gazetteReference: gazetteReference || null,
          gazetteDate: gazetteDate || null,
          ndh4FilingRef: ndh4FilingRef || null,
          ndh4FiledAt: ndh4FiledAt || null,
          commencementFilingRef: commencementFilingRef || null,
          commencementVerified,
          fitAndProperVerified,
          operatingStatus,
          registeredState,
          registeredDistrict,
          threeConsecutiveProfitYears,
          fieldCollectionPermitted,
          auditedPaidUpCapital: auditedPaidUpCapital || null,
          auditedFreeReserves: auditedFreeReserves || null,
          accumulatedLosses: accumulatedLosses || '0.00',
          intangibleAssets: intangibleAssets || '0.00',
          auditedDepositTotal: auditedDepositTotal || null,
          auditedStatementDate: auditedStatementDate || null,
          priorYearDividendPct: priorYearDividendPct || null,
          externalDepositRateCapPct: externalRateCap || null,
          externalRateSourceRef: externalRateSourceRef || null,
          highestOfferedDepositRatePct: highestOfferedDepositRatePct || null,
          savingsBenchmarkRatePct: savingsBenchmarkRatePct || null,
          isSyntheticTraining,
          effectiveFrom: incorporationDate,
          governanceRecordsJson: workingDays.length > 0 ? { approvedWorkingDays: workingDays } : null,
          evidenceArtifactIdsJson: evidenceIds.length > 0 ? evidenceIds : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || copy.approvalError);
      setNotice({ tone: 'success', message: copy.wp29ApplicabilityProposedMsg });
      setArtifacts([]);
      setProposeOpen(false);
      onMutated();
    } catch (err) {
      setNotice({ tone: 'danger', message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove(profileId: string) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(NIDHI_CUSTOMER_REGULATORY_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
        body: JSON.stringify({ command: 'approveApplicabilityProfile', profileId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || copy.approvalError);
      setNotice({ tone: 'success', message: copy.wp29ApplicabilityApprovedMsg });
      onMutated();
    } catch (err) {
      setNotice({ tone: 'danger', message: err instanceof Error ? err.message : copy.approvalError });
    } finally {
      setBusy(false);
    }
  }

  const metrics: MetricItem[] = active
    ? [
        {
          id: 'cohort',
          label: copy.wp29CohortLabel,
          value: active.cohort,
          helper: active.incorporationDate,
          icon: 'calendar_today',
          tone: 'primary',
        },
        {
          id: 'nof',
          label: copy.wp29AuditedNofLabel,
          value: active.auditedNof ? `₹${active.auditedNof}` : copy.wp29NotCalculatedMissingInputs,
          icon: 'account_balance',
          tone: active.auditedNof ? 'success' : 'warning',
        },
        {
          id: 'ceiling',
          label: copy.wp29DepositCeilingLabel,
          value: active.depositCeiling ? `₹${active.depositCeiling}` : copy.wp29NotCalculatedMissingInputs,
          icon: 'savings',
          tone: active.depositCeiling ? 'info' : 'warning',
        },
        {
          id: 'rateCap',
          label: copy.wp29ExternalRateCapLabel,
          value: active.externalDepositRateCapPct ? `${active.externalDepositRateCapPct}%` : copy.wp29NotCalculatedMissingInputs,
          helper: active.externalRateSourceRef ?? copy.wp29NotConfiguredLabel,
          icon: 'percent',
          tone: active.externalDepositRateCapPct ? 'primary' : 'warning',
        },
      ]
    : [];

  return (
    <div className="workspace-stack" data-testid="wp29-company-applicability">
      <PanelCard
        title={copy.wp29ApplicabilityTitle}
        subtitle={copy.wp29ApplicabilitySubtitle}
        icon="business"
        variant="summary-cap"
        headerAction={(
          <div className="nidhi-compliance-inline-actions">
            <StatusBadge
              status={active?.approvedAt ? 'APPROVED' : 'PENDING'}
              label={active ? `${active.cohort} · Rev ${active.revision}` : copy.wp29NotConfiguredLabel}
            />
            {reviewerRole === 'maker' && (
              <ActionButton
                variant="primary-pill"
                size="sm"
                icon="edit_note"
                onClick={() => setProposeOpen(true)}
              >
                {copy.wp29ProposeApplicabilityBtn}
              </ActionButton>
            )}
          </div>
        )}
      >
        <div className="workspace-stack">
          {notice && (
            <InlineNotice
              tone={notice.tone}
              message={notice.message}
              onDismiss={() => setNotice(null)}
              dismissLabel={copy.customerCloseBtn}
            />
          )}

          {!active ? (
            <InlineNotice tone="warning" message={copy.wp29MissingApplicabilityNotice} />
          ) : (
            <>
              <MetricStrip items={metrics} ariaLabel={copy.wp29ApplicabilityTitle} variant="wave-compact" size="sm" />
              <dl className="nidhi-kv-grid">
                <div className="nidhi-kv-item"><dt>{copy.wp29LegalNameLabel}</dt><dd>{active.legalName}</dd></div>
                <div className="nidhi-kv-item"><dt>{copy.wp29DeclarationStatusLabel}</dt><dd>{active.declarationStatus}{active.gazetteReference ? ` (${active.gazetteReference})` : ''}</dd></div>
                <div className="nidhi-kv-item"><dt>{copy.wp29OperatingStatusLabel}</dt><dd>{active.operatingStatus}</dd></div>
                <div className="nidhi-kv-item"><dt>{copy.wp29RegisteredLocationLabel}</dt><dd>{active.registeredDistrict}, {active.registeredState}</dd></div>
                <div className="nidhi-kv-item"><dt>{copy.wp29AuditedDepositsLabel}</dt><dd>{active.auditedDepositTotal ? `₹${active.auditedDepositTotal}` : copy.wp29NotCalculatedMissingInputs}</dd></div>
                <div className="nidhi-kv-item"><dt>{copy.wp29SyntheticFixtureLabel}</dt><dd>{active.isSyntheticTraining ? copy.wp29SyntheticOnlyBadge : copy.wp29ProductionCandidateBadge}</dd></div>
              </dl>
            </>
          )}

          {pending && reviewerRole === 'checker' && (
            <InlineNotice
              tone="info"
              message={`${copy.wp29PendingRevisionMsg} Rev ${pending.revision} (${pending.cohort})`}
              action={(
                <ActionButton
                  variant="primary-pill"
                  size="sm"
                  icon="verified"
                  disabled={busy}
                  onClick={() => void handleApprove(pending.id)}
                >
                  {copy.wp29ApproveApplicabilityBtn}
                </ActionButton>
              )}
            />
          )}
        </div>
      </PanelCard>

      {reviewerRole === 'maker' && (
        <ModalDialog
          open={proposeOpen}
          onClose={() => setProposeOpen(false)}
          title={copy.wp29ProposeApplicabilityTitle}
          subtitle={copy.wp29ApplicabilitySubtitle}
          icon="business"
          variant="wizard"
          size="lg"
          closeLabel={copy.customerCloseBtn}
          footer={(
            <div className="nidhi-compact-modal-actions">
              <ActionButton variant="secondary" size="sm" onClick={() => setProposeOpen(false)}>
                {copy.customerCloseBtn}
              </ActionButton>
              <ActionButton type="submit" form={FORM_ID} variant="primary-pill" size="sm" icon="send" disabled={busy}>
                {copy.wp29ProposeApplicabilityBtn}
              </ActionButton>
            </div>
          )}
        >
          <form id={FORM_ID} onSubmit={handlePropose} className="workspace-stack">
            <div className="nidhi-drawer-row-between">
              <InlineNotice tone="info" message={copy.wp29AppServerCalcNote} />
              <ActionButton
                variant="secondary"
                size="sm"
                icon="science"
                disabled={busy}
                onClick={loadSyntheticTemplate}
              >
                {copy.wp29LoadSyntheticTemplateBtn}
              </ActionButton>
            </div>
            {isSyntheticTraining && (
              <InlineNotice tone="warning" message={copy.wp29SyntheticTemplateLoadedMsg} />
            )}

            <fieldset className="nidhi-modal-fieldset">
              <legend>{copy.wp29AppSectionIdentity}</legend>
              <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
                <label className="workspace-field">
                  <span>{copy.wp29LegalNameLabel}</span>
                  <input type="text" className="form-control" value={legalName} onChange={(e) => setLegalName(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29IncorpDateLabel}</span>
                  <input type="date" className="form-control" value={incorporationDate} onChange={(e) => setIncorporationDate(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29DeclarationStatusLabel}</span>
                  <select className="form-control" value={declarationStatus} onChange={(e) => setDeclarationStatus(e.target.value as typeof declarationStatus)}>
                    <option value="DECLARED">DECLARED</option>
                    <option value="PENDING_DECLARATION">PENDING_DECLARATION</option>
                    <option value="DEEMED_REVIEW_REQUIRED">DEEMED_REVIEW_REQUIRED</option>
                    <option value="UNDECLARED">UNDECLARED</option>
                    <option value="REJECTED">REJECTED</option>
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29OperatingStatusLabel}</span>
                  <select className="form-control" value={operatingStatus} onChange={(e) => setOperatingStatus(e.target.value as typeof operatingStatus)}>
                    <option value="RESTRICTED_SERVICING_ONLY">RESTRICTED_SERVICING_ONLY</option>
                    <option value="SANDBOX_ACTIVE">SANDBOX_ACTIVE</option>
                    <option value="SUSPENDED">SUSPENDED</option>
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29GazetteRefLabel}</span>
                  <input type="text" className="form-control" value={gazetteReference} onChange={(e) => setGazetteReference(e.target.value)} />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29GazetteDateLabel}</span>
                  <input type="date" className="form-control" value={gazetteDate} onChange={(e) => setGazetteDate(e.target.value)} />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29Ndh4RefLabel}</span>
                  <input type="text" className="form-control" value={ndh4FilingRef} onChange={(e) => setNdh4FilingRef(e.target.value)} />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29Ndh4FiledDateLabel}</span>
                  <input type="date" className="form-control" value={ndh4FiledAt} onChange={(e) => setNdh4FiledAt(e.target.value)} />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29CommencementRefLabel}</span>
                  <input type="text" className="form-control" value={commencementFilingRef} onChange={(e) => setCommencementFilingRef(e.target.value)} />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29RegisteredStateLabel}</span>
                  <input type="text" className="form-control" value={registeredState} onChange={(e) => setRegisteredState(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29RegisteredDistrictLabel}</span>
                  <input type="text" className="form-control" value={registeredDistrict} onChange={(e) => setRegisteredDistrict(e.target.value)} required />
                </label>
              </div>
            </fieldset>

            <fieldset className="nidhi-modal-fieldset">
              <legend>{copy.wp29AppSectionFinancials}</legend>
              <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
                <label className="workspace-field">
                  <span>{copy.wp29AuditedStatementDateLabel}</span>
                  <input type="date" className="form-control" value={auditedStatementDate} onChange={(e) => setAuditedStatementDate(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29PaidUpCapitalLabel}</span>
                  <input type="text" className="form-control" value={auditedPaidUpCapital} onChange={(e) => setAuditedPaidUpCapital(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29FreeReservesLabel}</span>
                  <input type="text" className="form-control" value={auditedFreeReserves} onChange={(e) => setAuditedFreeReserves(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29AccumulatedLossesLabel}</span>
                  <input type="text" className="form-control" value={accumulatedLosses} onChange={(e) => setAccumulatedLosses(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29IntangibleAssetsLabel}</span>
                  <input type="text" className="form-control" value={intangibleAssets} onChange={(e) => setIntangibleAssets(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29AuditedDepositsLabel}</span>
                  <input type="text" className="form-control" value={auditedDepositTotal} onChange={(e) => setAuditedDepositTotal(e.target.value)} required />
                </label>
              </div>
            </fieldset>

            <fieldset className="nidhi-modal-fieldset">
              <legend>{copy.wp29AppSectionRatesGov}</legend>
              <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
                <label className="workspace-field">
                  <span>{copy.wp29ExternalRateCapLabel}</span>
                  <input type="text" className="form-control" value={externalRateCap} onChange={(e) => setExternalRateCap(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29ExternalRateSourceLabel}</span>
                  <input type="text" className="form-control" value={externalRateSourceRef} onChange={(e) => setExternalRateSourceRef(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29HighestOfferedRateLabel}</span>
                  <input type="text" className="form-control" value={highestOfferedDepositRatePct} onChange={(e) => setHighestOfferedDepositRatePct(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29SavingsBenchmarkRateLabel}</span>
                  <input type="text" className="form-control" value={savingsBenchmarkRatePct} onChange={(e) => setSavingsBenchmarkRatePct(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.wp29PriorYearDividendLabel}</span>
                  <input type="text" className="form-control" value={priorYearDividendPct} onChange={(e) => setPriorYearDividendPct(e.target.value)} />
                </label>
                <label className="workspace-field nidhi-compact-span-2">
                  <span>{copy.wp29WorkingDaysLabel}</span>
                  <input type="text" className="form-control" value={approvedWorkingDaysText} onChange={(e) => setApprovedWorkingDaysText(e.target.value)} />
                </label>
              </div>
              <div className="nidhi-checkbox-grid nidhi-section-gap-top">
                <label className="nidhi-checkbox-tile">
                  <input type="checkbox" checked={commencementVerified} onChange={(e) => setCommencementVerified(e.target.checked)} />
                  <span>{copy.wp29CommencementVerifiedLabel}</span>
                </label>
                <label className="nidhi-checkbox-tile">
                  <input type="checkbox" checked={fitAndProperVerified} onChange={(e) => setFitAndProperVerified(e.target.checked)} />
                  <span>{copy.wp29FitAndProperVerifiedLabel}</span>
                </label>
                <label className="nidhi-checkbox-tile">
                  <input type="checkbox" checked={threeConsecutiveProfitYears} onChange={(e) => setThreeConsecutiveProfitYears(e.target.checked)} />
                  <span>{copy.wp29ThreeProfitYearsLabel}</span>
                </label>
                <label className="nidhi-checkbox-tile">
                  <input type="checkbox" checked={fieldCollectionPermitted} onChange={(e) => setFieldCollectionPermitted(e.target.checked)} />
                  <span>{copy.wp29FieldCollectionLabel}</span>
                </label>
                <label className="nidhi-checkbox-tile">
                  <input type="checkbox" checked={isSyntheticTraining} onChange={(e) => setIsSyntheticTraining(e.target.checked)} />
                  <span>{copy.wp29SyntheticFixtureLabel}</span>
                </label>
              </div>
            </fieldset>

            <EvidenceUploader
              copy={copy}
              activeBranchId={activeBranchId}
              category="DOCUMENT"
              subjectRef="applicability-declaration"
              disabled={busy}
              artifacts={artifacts}
              onUploaded={(artifact) => setArtifacts((prev) => [...prev, artifact])}
            />
          </form>
        </ModalDialog>
      )}
    </div>
  );
}
