'use client';

import { useState, type FormEvent } from 'react';
import RegulatoryLibraryPanel from '@/components/nidhi/regulatory/RegulatoryLibraryPanel';
import PolicyComparisonPanel from '@/components/nidhi/regulatory/PolicyComparisonPanel';
import { ActionButton, InlineNotice, StatusBadge } from '@/components/nidhi/ui';
import EvidenceUploader, { type UploadedWorkflowArtifact } from '@/components/nidhi/workflow/EvidenceUploader';
import { NIDHI_CUSTOMER_REGULATORY_API_PATH } from '@/lib/nidhi/edition';
import type { Phase1TriState } from '@/lib/nidhi/phase1Calculators';
import { REGULATORY_SOURCE_INVENTORY } from '@/lib/nidhi/regulatorySourceCatalogue';
import type { Phase1Copy, Phase1OverviewData, Phase1PostFn } from './phase1Types';

type PreviewResult = {
  command: string;
  overallDisposition: string;
  clauseResults: Array<{
    clauseCode: string;
    citation: string;
    title: string;
    status: string;
    applicable: boolean;
    applicabilityReason: string;
    observed: string;
    expected: string;
  }>;
};

export default function Phase1Section02Applicability({
  copy,
  activeBranchId,
  data,
  busy,
  activeScreen,
  onSelectScreen,
  postPhase1,
  onRefresh,
}: {
  copy: Phase1Copy;
  activeBranchId: string;
  data: Phase1OverviewData;
  busy: boolean;
  activeScreen: string;
  onSelectScreen: (screen: string) => void;
  postPhase1: Phase1PostFn;
  onRefresh: () => void;
}) {
  const { actor, legalRevisions, applicabilityProfiles, policyVersions, sourceArtifacts, sourceCompleteness, businessDate } = data;
  const approvedLegal = legalRevisions.find((r) => r.status === 'APPROVED') ?? null;
  const latestApprovedApp = applicabilityProfiles.find((p) => Boolean(p.approvedAt)) ?? null;
  const pendingApp = applicabilityProfiles.find((p) => !p.approvedAt && p.reviewStatus === 'SUBMITTED') ?? null;
  const draftApp = applicabilityProfiles.find((p) => p.reviewStatus === 'DRAFT' && p.makerId === actor.userId) ?? null;
  const seedApp = draftApp ?? latestApprovedApp ?? applicabilityProfiles[0] ?? null;

  const [wizardStep, setWizardStep] = useState<1 | 2 | 3 | 4>(1);
  const [editingProfileId, setEditingProfileId] = useState<string | null>(draftApp?.id ?? null);
  const [legalName, setLegalName] = useState(seedApp?.legalName ?? approvedLegal?.legalName ?? '');
  const [incorporationDate, setIncorporationDate] = useState(seedApp?.incorporationDate ?? approvedLegal?.incorporationDate ?? '');
  const [declarationStatus, setDeclarationStatus] = useState<'DECLARED' | 'PENDING_DECLARATION' | 'REJECTED' | 'UNDECLARED' | 'DEEMED_REVIEW_REQUIRED'>(
    (seedApp?.declarationStatus as 'PENDING_DECLARATION') ?? 'PENDING_DECLARATION',
  );
  const [gazetteReference, setGazetteReference] = useState(seedApp?.gazetteReference ?? '');
  const [gazetteDate, setGazetteDate] = useState(seedApp?.gazetteDate ?? '');
  const [ndh4FilingRef, setNdh4FilingRef] = useState(seedApp?.ndh4FilingRef ?? '');
  const [ndh4FiledAt, setNdh4FiledAt] = useState(seedApp?.ndh4FiledAt ?? '');
  const [commencementFilingRef, setCommencementFilingRef] = useState(seedApp?.commencementFilingRef ?? '');
  const [commencementStatus, setCommencementStatus] = useState<Phase1TriState>(
    (seedApp?.commencementStatus as Phase1TriState | null) ?? (seedApp?.commencementVerified ? 'YES' : 'UNKNOWN'),
  );
  const [fitAndProperStatus, setFitAndProperStatus] = useState<Phase1TriState>(
    (seedApp?.fitAndProperStatus as Phase1TriState | null) ?? (seedApp?.fitAndProperVerified ? 'YES' : 'UNKNOWN'),
  );
  const [threeProfitYearsStatus, setThreeProfitYearsStatus] = useState<Phase1TriState>(
    (seedApp?.threeProfitYearsStatus as Phase1TriState | null) ?? (seedApp?.threeConsecutiveProfitYears ? 'YES' : 'UNKNOWN'),
  );
  const [operatingStatus, setOperatingStatus] = useState<'SANDBOX_ACTIVE' | 'SUSPENDED' | 'RESTRICTED_SERVICING_ONLY'>(
    (seedApp?.operatingStatus as 'RESTRICTED_SERVICING_ONLY') ?? 'RESTRICTED_SERVICING_ONLY',
  );
  const [registeredState, setRegisteredState] = useState(seedApp?.registeredState ?? approvedLegal?.registeredState ?? '');
  const [registeredDistrict, setRegisteredDistrict] = useState(seedApp?.registeredDistrict ?? approvedLegal?.registeredDistrict ?? '');
  const [externalRateCap, setExternalRateCap] = useState(seedApp?.externalDepositRateCapPct ?? '');
  const [externalRateSourceRef, setExternalRateSourceRef] = useState(seedApp?.externalRateSourceRef ?? '');
  const [externalRateEffectiveFrom, setExternalRateEffectiveFrom] = useState(seedApp?.externalRateEffectiveFrom ?? '');
  const [externalRateEffectiveTo, setExternalRateEffectiveTo] = useState(seedApp?.externalRateEffectiveTo ?? '');
  const [effectiveFrom, setEffectiveFrom] = useState(seedApp?.effectiveFrom ?? businessDate);
  const [effectiveTo, setEffectiveTo] = useState(seedApp?.effectiveTo ?? '');
  const [statutoryInputId, setStatutoryInputId] = useState(seedApp?.statutoryInputId ?? '');
  const [profReviewStatus, setProfReviewStatus] = useState<'UNVERIFIED_SYNTHETIC' | 'SIMULATION_REVIEWED'>(
    seedApp?.professionalReviewStatus === 'SIMULATION_REVIEWED' ? 'SIMULATION_REVIEWED' : 'UNVERIFIED_SYNTHETIC',
  );
  const [profReviewerRef] = useState(seedApp?.professionalReviewerRef ?? '');
  const [artifacts, setArtifacts] = useState<UploadedWorkflowArtifact[]>([]);

  const [reviewNotes, setReviewNotes] = useState('');
  const [certNotes, setCertNotes] = useState('');
  const [previewCmd, setPreviewCmd] = useState<'admitMember' | 'openDeposit' | 'sanctionSecuredLoan'>('openDeposit');
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);

  const certTarget = pendingApp ?? latestApprovedApp;
  const canCertifyApp = Boolean(
    certTarget &&
    certTarget.professionalReviewStatus !== 'CS_LEGAL_SIGNED' &&
    certTarget.makerId !== actor.userId &&
    (actor.canCertifyApplicabilityCs || actor.canCertifyApplicabilityLegal),
  );

  const selectedStatInput = data.statutoryInputs.find((s) => s.id === statutoryInputId) ?? data.statutoryInputs[0] ?? null;

  function buildPayload(submit: boolean) {
    return {
      command: 'saveOrSubmitApplicabilityRevision',
      profileId: editingProfileId,
      submit,
      legalIdentityRevId: approvedLegal?.id ?? null,
      legalName,
      incorporationDate: incorporationDate || businessDate,
      declarationStatus,
      gazetteReference: gazetteReference || null,
      gazetteDate: gazetteDate || null,
      ndh4FilingRef: ndh4FilingRef || null,
      ndh4FiledAt: ndh4FiledAt || null,
      commencementFilingRef: commencementFilingRef || null,
      commencementStatus,
      fitAndProperStatus,
      threeProfitYearsStatus,
      operatingStatus,
      registeredState,
      registeredDistrict,
      externalDepositRateCapPct: externalRateCap || null,
      externalRateSourceRef: externalRateSourceRef || null,
      externalRateEffectiveFrom: externalRateEffectiveFrom || null,
      externalRateEffectiveTo: externalRateEffectiveTo || null,
      statutoryInputId: selectedStatInput?.id ?? null,
      auditedPaidUpCapital: selectedStatInput?.paidUpEquityShareCapital ?? null,
      auditedFreeReserves: selectedStatInput?.auditedFreeReserves ?? null,
      accumulatedLosses: selectedStatInput?.accumulatedLosses ?? null,
      intangibleAssets: selectedStatInput?.intangibleAssets ?? null,
      auditedDepositTotal: selectedStatInput?.auditedDepositTotal ?? null,
      auditedStatementDate: selectedStatInput?.asOfDate ?? null,
      professionalReviewStatus: profReviewStatus,
      professionalReviewerRef: profReviewerRef || null,
      evidenceArtifactIds: artifacts.map((a) => a.evidenceId),
      effectiveFrom,
      effectiveTo: effectiveTo || null,
    };
  }

  function handleSaveOrSubmit(submit: boolean, e?: FormEvent) {
    e?.preventDefault();
    void postPhase1(buildPayload(submit), (resData) => {
      const saved = resData as { id?: string } | null;
      if (saved?.id && !submit) setEditingProfileId(saved.id);
      if (submit) setEditingProfileId(null);
    });
  }

  async function runCommandPreview() {
    const res = await fetch(NIDHI_CUSTOMER_REGULATORY_API_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
      body: JSON.stringify({
        command: 'evaluatePreview',
        targetCommand: previewCmd,
        subjectRef: 'PHASE1-PREVIEW',
        valueDate: data.asOfDate,
        targetPayload:
          previewCmd === 'openDeposit'
            ? { depositKind: 'FD', tenureMonths: 12, annualRatePct: externalRateCap || '8.00', amount: '100000.00' }
            : previewCmd === 'sanctionSecuredLoan'
              ? { collateralClass: 'GOLD', tenureMonths: 12, annualRatePct: '15.00', requestedPrincipal: '50000.00' }
              : { ageYears: 30, applicantType: 'individual' },
      }),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.data?.evaluation) {
      setPreviewResult(json.data.evaluation as PreviewResult);
    }
  }

  return (
    <div className="workspace-stack" data-testid="phase1-section-02">
      <div className="ph1-subnav">
        {[
          { id: 'P1-S05', label: copy.wp29TabSources },
          { id: 'P1-S04', label: copy.wp29TabApplicability },
          { id: 'P1-S06', label: copy.wp29TabCompare },
          { id: 'P1-S07', label: copy.ph1StatutoryReviewTitle },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            className={`btn btn-sm ${activeScreen === item.id ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => onSelectScreen(item.id)}
          >
            <span className="sr-only">{`${item.id} `}</span>
            {item.label}
          </button>
        ))}
      </div>

      {(activeScreen === 'P1-S05' || !['P1-S04', 'P1-S06', 'P1-S07'].includes(activeScreen)) && (
        <div data-testid="screen-p1-s05">
          <RegulatoryLibraryPanel
            copy={copy}
            activeBranchId={activeBranchId}
            reviewerRole={actor.reviewerRole}
            completeness={sourceCompleteness}
            inventory={REGULATORY_SOURCE_INVENTORY}
            artifacts={sourceArtifacts}
            onMutated={onRefresh}
          />
        </div>
      )}

      {activeScreen === 'P1-S04' && (
        <section className="card workspace-panel" data-testid="screen-p1-s04">
          <div className="card-header">
            <div>
              <h2>{copy.ph1ApplicabilityWizardTitle}</h2>
              <p className="workspace-cell-secondary">{copy.ph1ApplicabilityWizardSubtitle}</p>
            </div>
            <StatusBadge
              status={latestApprovedApp?.approvedAt ? 'APPROVED' : 'PENDING'}
              label={latestApprovedApp ? `${latestApprovedApp.cohort} · Rev ${latestApprovedApp.revision}` : copy.wp29NotConfiguredLabel}
            />
          </div>

          {!approvedLegal && (
            <InlineNotice tone="info" message={copy.ph1ProvisionalAppDependencyNotice} />
          )}

          <div className="ph1-stepper" role="tablist">
            {[
              { id: 1 as const, label: copy.ph1StepEntityCohort },
              { id: 2 as const, label: copy.ph1StepDeclConditions },
              { id: 3 as const, label: copy.ph1StepRateFinance },
              { id: 4 as const, label: copy.ph1StepReviewSubmit },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={wizardStep === s.id}
                className={`ph1-step-pill ${wizardStep === s.id ? 'is-active' : ''}`}
                onClick={() => setWizardStep(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>

          {!actor.canMake ? (
            <InlineNotice tone="info" message={copy.ph1ReadOnlySectionNotice} />
          ) : (
            <form className="workspace-stack" onSubmit={(e) => handleSaveOrSubmit(false, e)}>
              {wizardStep === 1 && (
                <div className="workspace-form-grid">
                  <label className="workspace-field">
                    <span>{copy.ph1ApprovedLegalEntityRefLabel}</span>
                    <input className="form-control" value={approvedLegal?.id ?? copy.ph1UnapprovedProvisionalLabel} readOnly />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.wp29LegalNameLabel}</span>
                    <input className="form-control" value={legalName} onChange={(e) => setLegalName(e.target.value)} required />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.wp29IncorpDateLabel}</span>
                    <input type="date" className="form-control" value={incorporationDate} onChange={(e) => setIncorporationDate(e.target.value)} required />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.wp29RegisteredStateLabel}</span>
                    <input className="form-control" value={registeredState} onChange={(e) => setRegisteredState(e.target.value)} required />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.wp29RegisteredDistrictLabel}</span>
                    <input className="form-control" value={registeredDistrict} onChange={(e) => setRegisteredDistrict(e.target.value)} required />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.customerEffectiveFromLabel}</span>
                    <input type="date" className="form-control" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} required />
                  </label>
                </div>
              )}

              {wizardStep === 2 && (
                <div className="workspace-form-grid">
                  <label className="workspace-field">
                    <span>{copy.wp29DeclarationStatusLabel}</span>
                    <select className="form-control" value={declarationStatus} onChange={(e) => setDeclarationStatus(e.target.value as typeof declarationStatus)}>
                      <option value="PENDING_DECLARATION">PENDING_DECLARATION</option>
                      <option value="DECLARED">DECLARED</option>
                      <option value="UNDECLARED">UNDECLARED</option>
                      <option value="REJECTED">REJECTED</option>
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span>{copy.wp29GazetteRefLabel}</span>
                    <input className="form-control" value={gazetteReference} onChange={(e) => setGazetteReference(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.ph1GazetteDateLabel}</span>
                    <input type="date" className="form-control" value={gazetteDate} onChange={(e) => setGazetteDate(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.ph1Ndh4RefLabel}</span>
                    <input className="form-control" value={ndh4FilingRef} onChange={(e) => setNdh4FilingRef(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.ph1Ndh4DateLabel}</span>
                    <input type="date" className="form-control" value={ndh4FiledAt} onChange={(e) => setNdh4FiledAt(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.ph1CommencementFilingRefLabel}</span>
                    <input className="form-control" value={commencementFilingRef} onChange={(e) => setCommencementFilingRef(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.wp29CommencementVerifiedLabel}</span>
                    <select className="form-control" value={commencementStatus} onChange={(e) => setCommencementStatus(e.target.value as Phase1TriState)}>
                      <option value="UNKNOWN">UNKNOWN</option>
                      <option value="YES">YES</option>
                      <option value="NO">NO</option>
                      <option value="NOT_APPLICABLE">NOT_APPLICABLE</option>
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span>{copy.wp29FitAndProperVerifiedLabel}</span>
                    <select className="form-control" value={fitAndProperStatus} onChange={(e) => setFitAndProperStatus(e.target.value as Phase1TriState)}>
                      <option value="UNKNOWN">UNKNOWN</option>
                      <option value="YES">YES</option>
                      <option value="NO">NO</option>
                      <option value="NOT_APPLICABLE">NOT_APPLICABLE</option>
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span>{copy.wp29ThreeProfitYearsLabel}</span>
                    <select className="form-control" value={threeProfitYearsStatus} onChange={(e) => setThreeProfitYearsStatus(e.target.value as Phase1TriState)}>
                      <option value="UNKNOWN">UNKNOWN</option>
                      <option value="YES">YES</option>
                      <option value="NO">NO</option>
                      <option value="NOT_APPLICABLE">NOT_APPLICABLE</option>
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
                  <div className="workspace-field workspace-field--full">
                    <EvidenceUploader
                      copy={copy}
                      activeBranchId={activeBranchId}
                      category="DOCUMENT"
                      subjectRef="ph1-applicability-evidence"
                      disabled={busy}
                      artifacts={artifacts}
                      onUploaded={(a) => setArtifacts((prev) => [...prev, a])}
                    />
                  </div>
                </div>
              )}

              {wizardStep === 3 && (
                <div className="workspace-form-grid">
                  <label className="workspace-field">
                    <span>{copy.wp29ExternalRateCapLabel}</span>
                    <input className="form-control" value={externalRateCap} onChange={(e) => setExternalRateCap(e.target.value)} placeholder="12.50" />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.wp29ExternalRateSourceRefLabel}</span>
                    <input className="form-control" value={externalRateSourceRef} onChange={(e) => setExternalRateSourceRef(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.ph1RateWindowFromLabel}</span>
                    <input type="date" className="form-control" value={externalRateEffectiveFrom} onChange={(e) => setExternalRateEffectiveFrom(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.ph1RateWindowToLabel}</span>
                    <input type="date" className="form-control" value={externalRateEffectiveTo} onChange={(e) => setExternalRateEffectiveTo(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.ph1LinkedFinancialSnapshotLabel}</span>
                    <select className="form-control" value={statutoryInputId} onChange={(e) => setStatutoryInputId(e.target.value)}>
                      <option value="">{copy.ph1SelectFinancialRevisionOption}</option>
                      {data.statutoryInputs.map((s) => (
                        <option key={s.id} value={s.id}>
                          Rev {s.revisionNumber} ({s.asOfDate}) · NOF ₹{s.netOwnedFunds} · {s.reviewStatus}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span>{copy.ph1ProfessionalReviewStatusLabel}</span>
                    <select className="form-control" value={profReviewStatus} onChange={(e) => setProfReviewStatus(e.target.value as typeof profReviewStatus)}>
                      <option value="UNVERIFIED_SYNTHETIC">UNVERIFIED_SYNTHETIC</option>
                      <option value="SIMULATION_REVIEWED">SIMULATION_REVIEWED</option>
                    </select>
                  </label>
                  <label className="workspace-field workspace-field--full">
                    <span>{copy.ph1ProfessionalReviewerRefLabel}</span>
                    <input className="form-control" value={profReviewerRef || copy.srcNoOverrideNotice} readOnly />
                  </label>
                </div>
              )}

              {wizardStep === 4 && (
                <dl className="workspace-kv-list">
                  <div><dt>{copy.wp29LegalNameLabel}</dt><dd>{legalName}</dd></div>
                  <div><dt>{copy.wp29DeclarationStatusLabel}</dt><dd>{declarationStatus} ({gazetteReference || ndh4FilingRef || '-'})</dd></div>
                  <div><dt>{copy.wp29CommencementVerifiedLabel}</dt><dd>{commencementStatus}</dd></div>
                  <div><dt>{copy.wp29FitAndProperVerifiedLabel}</dt><dd>{fitAndProperStatus}</dd></div>
                  <div><dt>{copy.wp29ExternalRateCapLabel}</dt><dd>{externalRateCap ? `${externalRateCap}% (${externalRateSourceRef})` : '-'}</dd></div>
                  <div><dt>{copy.ph1ProfessionalReviewStatusLabel}</dt><dd>{profReviewStatus}</dd></div>
                </dl>
              )}

              <div className="workspace-form-actions">
                {wizardStep > 1 && (
                  <button type="button" className="btn btn-secondary" onClick={() => setWizardStep((wizardStep - 1) as 1 | 2 | 3 | 4)}>
                    {copy.ph1PrevStepBtn}
                  </button>
                )}
                {wizardStep < 4 && (
                  <button type="button" className="btn btn-secondary" onClick={() => setWizardStep((wizardStep + 1) as 1 | 2 | 3 | 4)}>
                    {copy.ph1NextStepBtn}
                  </button>
                )}
                <button type="submit" className="btn btn-secondary" disabled={busy}>
                  {copy.ph1SaveDraftBtn}
                </button>
                {wizardStep === 4 && (
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => handleSaveOrSubmit(true)}>
                    {copy.ph1SubmitForReviewBtn}
                  </button>
                )}
              </div>
            </form>
          )}
        </section>
      )}

      {activeScreen === 'P1-S06' && (
        <div data-testid="screen-p1-s06">
          <PolicyComparisonPanel
            copy={copy}
            activeBranchId={activeBranchId}
            policies={policyVersions.map((pv) => ({
              id: pv.id,
              versionCode: pv.versionCode,
              legalRegime: pv.legalRegime,
              configuredParameters: {
                lendingTerms: [],
                depositLimits: null,
                shareTerms: null,
              },
            }))}
          />
        </div>
      )}

      {activeScreen === 'P1-S07' && (
        <div className="workspace-stack" data-testid="screen-p1-s07">
          <section className="card workspace-panel">
            <div className="card-header">
              <div>
                <h2>{copy.ph1StatutoryReviewTitle}</h2>
                <p className="workspace-cell-secondary">{copy.ph1StatutoryReviewSubtitle}</p>
              </div>
              <StatusBadge status="PENDING" label={copy.ph1SandboxOnlyLabel} />
            </div>

            {pendingApp ? (
              <div className="workspace-stack">
                <dl className="workspace-kv-list">
                  <div><dt>{copy.wp29RevisionCol}</dt><dd>Rev {pendingApp.revision} · {pendingApp.cohort}</dd></div>
                  <div><dt>{copy.wp29DeclarationStatusLabel}</dt><dd>{pendingApp.declarationStatus}</dd></div>
                  <div><dt>{copy.wp29CommencementVerifiedLabel}</dt><dd>{pendingApp.commencementStatus ?? String(pendingApp.commencementVerified)}</dd></div>
                  <div><dt>{copy.wp29FitAndProperVerifiedLabel}</dt><dd>{pendingApp.fitAndProperStatus ?? String(pendingApp.fitAndProperVerified)}</dd></div>
                  <div><dt>{copy.wp29ExternalRateCapLabel}</dt><dd>{pendingApp.externalDepositRateCapPct ?? '-'}% ({pendingApp.externalRateSourceRef ?? '-'})</dd></div>
                  <div><dt>{copy.ph1ProfessionalReviewStatusLabel}</dt><dd>{pendingApp.professionalReviewStatus}</dd></div>
                </dl>

                {actor.canCheck && pendingApp.makerId !== actor.userId ? (
                  <div className="workspace-stack">
                    <label className="workspace-field workspace-field--full">
                      <span>{copy.ph1ReviewNotesLabel}</span>
                      <input className="form-control" value={reviewNotes} onChange={(e) => setReviewNotes(e.target.value)} minLength={5} />
                    </label>
                    <div className="workspace-row-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || reviewNotes.trim().length < 5}
                        onClick={() =>
                          void postPhase1({
                            command: 'reviewApplicabilityRevision',
                            profileId: pendingApp.id,
                            expectedRevision: pendingApp.revision,
                            action: 'APPROVE',
                            notes: reviewNotes,
                          })
                        }
                      >
                        {copy.approveButton}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy || reviewNotes.trim().length < 5}
                        onClick={() =>
                          void postPhase1({
                            command: 'reviewApplicabilityRevision',
                            profileId: pendingApp.id,
                            expectedRevision: pendingApp.revision,
                            action: 'RETURN',
                            notes: reviewNotes,
                          })
                        }
                      >
                        {copy.ph1ReturnBtn}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy || reviewNotes.trim().length < 5}
                        onClick={() =>
                          void postPhase1({
                            command: 'reviewApplicabilityRevision',
                            profileId: pendingApp.id,
                            expectedRevision: pendingApp.revision,
                            action: 'REJECT',
                            notes: reviewNotes,
                          })
                        }
                      >
                        {copy.rejectButton}
                      </button>
                    </div>
                  </div>
                ) : (
                  <InlineNotice tone="info" message={copy.ph1CheckerRequiredToReviewNotice} />
                )}
              </div>
            ) : (
              <InlineNotice tone="info" message={copy.ph1NoPendingApplicabilityNotice} />
            )}
          </section>

          {certTarget && (
            <section className="card workspace-panel" data-testid="p1-certify-applicability">
              <div className="card-header">
                <div>
                  <h3>{copy.ph1CertifyApplicabilityTitle}</h3>
                  <p className="workspace-cell-secondary">{copy.ph1CertifyApplicabilitySubtitle}</p>
                </div>
                <StatusBadge
                  status={certTarget.professionalReviewStatus === 'CS_LEGAL_SIGNED' ? 'APPROVED' : 'PENDING'}
                  label={certTarget.professionalReviewStatus}
                />
              </div>
              {canCertifyApp ? (
                <div className="workspace-stack">
                  <label className="workspace-field workspace-field--full">
                    <span>{copy.ph1ReviewNotesLabel}</span>
                    <input
                      className="form-control"
                      value={certNotes}
                      onChange={(e) => setCertNotes(e.target.value)}
                      minLength={5}
                    />
                  </label>
                  <div className="workspace-row-actions">
                    {actor.canCertifyApplicabilityCs && (
                      <ActionButton
                        variant="primary-pill"
                        size="sm"
                        disabled={busy || certNotes.trim().length < 5}
                        onClick={() =>
                          void postPhase1(
                            {
                              command: 'certifyApplicabilityRevision',
                              profileId: certTarget.id,
                              reviewDomain: 'STATUTORY_VERIFICATION',
                              notes: certNotes,
                            },
                            () => setCertNotes(''),
                          )
                        }
                      >
                        {copy.ph1CertifyApplicabilityCsBtn}
                      </ActionButton>
                    )}
                    {actor.canCertifyApplicabilityLegal && (
                      <ActionButton
                        variant="secondary"
                        size="sm"
                        disabled={busy || certNotes.trim().length < 5}
                        onClick={() =>
                          void postPhase1(
                            {
                              command: 'certifyApplicabilityRevision',
                              profileId: certTarget.id,
                              reviewDomain: 'LEGAL_INTERPRETATION',
                              notes: certNotes,
                            },
                            () => setCertNotes(''),
                          )
                        }
                      >
                        {copy.ph1CertifyApplicabilityLegalBtn}
                      </ActionButton>
                    )}
                  </div>
                </div>
              ) : certTarget.professionalReviewStatus !== 'CS_LEGAL_SIGNED' ? (
                <InlineNotice tone="info" message={copy.ph1CertifyApplicabilityRoleNotice} />
              ) : null}
            </section>
          )}

          <section className="card workspace-panel">
            <div className="card-header">
              <h3>{copy.ph1CommandPreviewTitle}</h3>
            </div>
            <div className="workspace-row-actions">
              <select className="form-control" value={previewCmd} onChange={(e) => setPreviewCmd(e.target.value as typeof previewCmd)}>
                <option value="admitMember">admitMember</option>
                <option value="openDeposit">openDeposit</option>
                <option value="sanctionSecuredLoan">sanctionSecuredLoan</option>
              </select>
              <button type="button" className="btn btn-secondary" onClick={() => void runCommandPreview()}>
                {copy.ph1RunCommandPreviewBtn}
              </button>
            </div>
            {previewResult && (
              <div className="workspace-stack nidhi-source-card-gap">
                <InlineNotice
                  tone={previewResult.overallDisposition === 'ALLOW' ? 'success' : 'warning'}
                  message={`${previewResult.command}: ${previewResult.overallDisposition}`}
                />
                <div className="nidhi-table-scroll">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>{copy.wp29ClauseCol}</th>
                        <th>{copy.statusLabel}</th>
                        <th>{copy.ph1ObservedCol}</th>
                        <th>{copy.ph1ExpectedCol}</th>
                        <th>{copy.wp29CitationCol}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {previewResult.clauseResults.map((c) => (
                        <tr key={c.clauseCode}>
                          <td><strong>{c.clauseCode}</strong><div className="workspace-cell-secondary">{c.title}</div></td>
                          <td><StatusBadge status={c.status} label={c.status} /></td>
                          <td>{c.observed}</td>
                          <td>{c.expected}</td>
                          <td>{c.citation}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
