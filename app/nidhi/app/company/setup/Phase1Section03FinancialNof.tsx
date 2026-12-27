'use client';

import { useState, type FormEvent } from 'react';
import { ActionButton, DataTable, EmptyState, InlineNotice, ModalDialog, StatusBadge, type DataColumn } from '@/components/nidhi/ui';
import EvidenceUploader, { type UploadedWorkflowArtifact } from '@/components/nidhi/workflow/EvidenceUploader';
import { NIDHI_CUSTOMER_PHASE1_API_PATH, NIDHI_CUSTOMER_WORKFLOWS_API_PATH } from '@/lib/nidhi/edition';
import {
  NOF_FORMULA_VERSION,
  deriveDefaultFiscalPeriodEnd,
  type RawReserveInvestmentInput,
} from '@/lib/nidhi/phase1Calculators';
import type { Phase1Copy, Phase1OverviewData, Phase1PostFn } from './phase1Types';

export default function Phase1Section03FinancialNof({
  copy,
  activeBranchId,
  data,
  busy,
  activeScreen,
  onSelectScreen,
  postPhase1,
}: {
  copy: Phase1Copy;
  activeBranchId: string;
  data: Phase1OverviewData;
  busy: boolean;
  activeScreen: string;
  onSelectScreen: (screen: string) => void;
  postPhase1: Phase1PostFn;
}) {
  const { actor, legalRevisions, statutoryInputs, reconciliation, businessDate, asOfDate } = data;
  const approvedLegal = legalRevisions.find((r) => r.status === 'APPROVED') ?? null;
  const approvedStat = statutoryInputs.find((s) => Boolean(s.approvedAt) && s.reviewStatus !== 'LEGACY_IMPORTED') ?? null;
  const pendingStat = statutoryInputs.find((s) => !s.approvedAt && s.reviewStatus === 'SUBMITTED') ?? null;
  const draftStat = statutoryInputs.find((s) => !s.approvedAt && s.reviewStatus === 'DRAFT' && s.makerId === actor.userId) ?? null;
  const seedStat = draftStat ?? pendingStat ?? approvedStat ?? statutoryInputs[0] ?? null;

  const fyStartMonth = approvedLegal?.fiscalYearStartMonth ?? (Number(data.legacyProfile?.fiscalYearStartMonth) || null);
  const defaultEffTo =
    seedStat?.effectiveTo ??
    (fyStartMonth && fyStartMonth >= 1 && fyStartMonth <= 12
      ? deriveDefaultFiscalPeriodEnd(businessDate, fyStartMonth)
      : '');

  const [editingStatId, setEditingStatId] = useState<string | null>(draftStat?.id ?? null);
  const [effFrom, setEffFrom] = useState(seedStat?.effectiveFrom ?? businessDate);
  const [effTo, setEffTo] = useState(defaultEffTo);
  const [stmtFrom, setStmtFrom] = useState(seedStat?.statementPeriodFrom ?? '');
  const [stmtTo, setStmtTo] = useState(seedStat?.statementPeriodTo ?? '');
  const [auditedHistoryStatus, setAuditedHistoryStatus] = useState<'AUDITED_AVAILABLE' | 'UNAVAILABLE_NEW_COMPANY'>(
    (seedStat?.auditedHistoryStatus as 'AUDITED_AVAILABLE' | 'UNAVAILABLE_NEW_COMPANY') ?? 'AUDITED_AVAILABLE',
  );
  const [unauditedReason, setUnauditedReason] = useState(seedStat?.unauditedHistoryReason ?? '');
  const [paidUpEquity, setPaidUpEquity] = useState(seedStat?.paidUpEquityShareCapital ?? '');
  const [freeReserves, setFreeReserves] = useState(seedStat?.auditedFreeReserves ?? '');
  const [accLosses, setAccLosses] = useState(seedStat?.accumulatedLosses ?? '0.00');
  const [intangibles, setIntangibles] = useState(seedStat?.intangibleAssets ?? '0.00');
  const [excludedCapital, setExcludedCapital] = useState(seedStat?.excludedCapital ?? '0.00');
  const [auditedDeposits, setAuditedDeposits] = useState(seedStat?.auditedDepositTotal ?? '');
  const [dividendFiscalYear, setDividendFiscalYear] = useState(seedStat?.dividendFiscalYear ?? '');
  const [dividendProfit, setDividendProfit] = useState(seedStat?.dividendDistributableProfit ?? '');
  const [npaStatus, setNpaStatus] = useState<'KNOWN' | 'UNKNOWN'>((seedStat?.npaStatus as 'KNOWN' | 'UNKNOWN') ?? 'UNKNOWN');
  const [npaGross, setNpaGross] = useState(seedStat?.npaGrossAmount ?? '');
  const [npaProv, setNpaProv] = useState(seedStat?.npaProvisionHeld ?? '');
  const [sourceDocRef, setSourceDocRef] = useState(seedStat?.sourceDocumentRef ?? '');
  const [caReviewerId, setCaReviewerId] = useState(seedStat?.caReviewerId ?? '');
  const [csReviewerId, setCsReviewerId] = useState(seedStat?.csReviewerId ?? '');
  const [profStatus, setProfStatus] = useState<'UNVERIFIED_SYNTHETIC' | 'SIMULATION_REVIEWED' | 'CA_PROFESSIONALLY_SIGNED'>(
    (seedStat?.professionalReviewStatus as 'UNVERIFIED_SYNTHETIC') ?? 'UNVERIFIED_SYNTHETIC',
  );
  const [evidenceArtifactId, setEvidenceArtifactId] = useState<string | null>(seedStat?.evidenceArtifactId ?? null);
  const [uploadedArtifacts, setUploadedArtifacts] = useState<UploadedWorkflowArtifact[]>([]);

  // Server-computed NOF preview
  const [serverPreview, setServerPreview] = useState<{
    netOwnedFunds: string;
    statutoryCeiling20x: string;
    formulaVersion: string;
  } | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [certifyingRevision, setCertifyingRevision] = useState<Phase1OverviewData['statutoryInputs'][number] | null>(null);
  const [certificationNotes, setCertificationNotes] = useState('');

  async function requestServerNofPreview() {
    const res = await fetch(NIDHI_CUSTOMER_PHASE1_API_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
      body: JSON.stringify({
        command: 'previewNofCalculation',
        paidUpEquityShareCapital: paidUpEquity || '0.00',
        auditedFreeReserves: freeReserves || '0.00',
        accumulatedLosses: accLosses || '0.00',
        intangibleAssets: intangibles || '0.00',
        excludedCapital: excludedCapital || '0.00',
      }),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.data) {
      setServerPreview(json.data);
    }
  }

  function preserveReserveItems(): RawReserveInvestmentInput[] {
    return (seedStat?.reserveInvestments ?? []).map((it) => ({
      institutionName: it.institutionName,
      instrumentType: it.instrumentType as RawReserveInvestmentInput['instrumentType'],
      instrumentRef: it.instrumentRef,
      ownerEntityName: it.ownerEntityName,
      principalAmount: it.principalAmount,
      valuationDate: it.valuationDate,
      maturityDate: it.maturityDate,
      encumbranceStatus: it.encumbranceStatus as RawReserveInvestmentInput['encumbranceStatus'],
      evidenceArtifactId: it.evidenceArtifactId,
    }));
  }

  function buildPayload(submit: boolean) {
    return {
      command: 'saveOrSubmitFinancialReserveRevision',
      statutoryInputId: editingStatId,
      submit,
      asOfDate,
      effectiveFrom: effFrom,
      effectiveTo: effTo,
      statementPeriodFrom: stmtFrom || null,
      statementPeriodTo: stmtTo || null,
      auditedHistoryStatus,
      unauditedHistoryReason: unauditedReason || null,
      paidUpEquityShareCapital: auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : (paidUpEquity || '0.00'),
      auditedFreeReserves: auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : (freeReserves || '0.00'),
      accumulatedLosses: auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : (accLosses || '0.00'),
      intangibleAssets: auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : (intangibles || '0.00'),
      excludedCapital: auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? '0.00' : (excludedCapital || '0.00'),
      auditedDepositTotal: auditedDeposits || null,
      dividendFiscalYear: dividendFiscalYear || null,
      dividendDistributableProfit: dividendProfit || null,
      npaStatus,
      npaGrossAmount: npaStatus === 'KNOWN' ? (npaGross || '0.00') : null,
      npaProvisionHeld: npaStatus === 'KNOWN' ? (npaProv || '0.00') : null,
      sourceDocumentRef: sourceDocRef,
      caReviewerId,
      csReviewerId: csReviewerId || null,
      evidenceArtifactId,
      professionalReviewStatus: profStatus,
      reserveInvestments: preserveReserveItems(),
    };
  }

  function handleSaveOrSubmit(submit: boolean, e?: FormEvent) {
    e?.preventDefault();
    void postPhase1(buildPayload(submit), (resData) => {
      const saved = resData as { id?: string } | null;
      if (saved?.id && !submit) setEditingStatId(saved.id);
      if (submit) setEditingStatId(null);
    });
  }

  const statColumns: DataColumn<Phase1OverviewData['statutoryInputs'][number]>[] = [
    { key: 'rev', label: copy.ph1RevisionCol, render: (r) => <strong>Rev {r.revisionNumber}</strong> },
    { key: 'asOf', label: copy.opsValueDate, render: (r) => `${r.asOfDate} (${r.effectiveFrom}..${r.effectiveTo})` },
    { key: 'nof', label: copy.customerNofLabel, render: (r) => `₹${r.netOwnedFunds}` },
    { key: 'npa', label: copy.customerNpaGrossLabel, render: (r) => (r.npaStatus === 'UNKNOWN' ? copy.ph1UnknownStatusLabel : `₹${r.npaGrossAmount}`) },
    { key: 'status', label: copy.statusLabel, render: (r) => <StatusBadge status={r.reviewStatus} label={r.reviewStatus} /> },
    { key: 'doc', label: copy.customerSourceDocRefLabel, render: (r) => r.sourceDocumentRef },
    { key: 'dividendProfit', label: copy.customerCertifiedDividendProfitLabel, render: (r) => r.dividendFiscalYear && r.dividendDistributableProfit !== null
      ? `${r.dividendFiscalYear} · ₹${r.dividendDistributableProfit}` : copy.wp29NotCalculatedMissingInputs },
    ...(actor.canCertifyDividendFacts || actor.canCertifyFinancialCa
      ? [{
          key: 'action',
          label: copy.customerActionsLabel,
          render: (r: Phase1OverviewData['statutoryInputs'][number]) => {
            if (r.dividendFiscalYear) {
              return actor.canCertifyDividendFacts &&
                r.reviewStatus === 'SUBMITTED' &&
                r.professionalReviewStatus !== 'CA_PROFESSIONALLY_SIGNED' &&
                r.makerId !== actor.userId &&
                r.checkerId !== actor.userId ? (
                <ActionButton
                  variant="primary-pill"
                  size="sm"
                  onClick={() => { setCertificationNotes(''); setCertifyingRevision(r); }}
                >
                  {copy.customerCertifyDividendFactsLabel}
                </ActionButton>
              ) : null;
            }
            return actor.canCertifyFinancialCa &&
              r.professionalReviewStatus !== 'CA_PROFESSIONALLY_SIGNED' &&
              r.makerId !== actor.userId ? (
              <ActionButton
                variant="primary-pill"
                size="sm"
                onClick={() => { setCertificationNotes(''); setCertifyingRevision(r); }}
              >
                {copy.ph1CertifyFinancialCaBtn}
              </ActionButton>
            ) : null;
          },
        }]
      : []),
  ];

  return (
    <div className="workspace-stack" data-testid="phase1-section-03">
      <div className="ph1-subnav">
        {[
          { id: 'P1-S08', label: copy.ph1FinancialWizardTitle },
          { id: 'P1-S09', label: copy.ph1ReconciliationTitle },
          { id: 'P1-S10', label: copy.ph1FinancialReviewTitle },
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

      {(activeScreen === 'P1-S08' || !['P1-S09', 'P1-S10'].includes(activeScreen)) && (
        <div className="ph1-split" data-testid="screen-p1-s08">
          <section className="card workspace-panel">
            <div className="card-header">
              <div>
                <h2>{copy.ph1FinancialWizardTitle}</h2>
                <p className="workspace-cell-secondary">{copy.ph1FinancialWizardSubtitle}</p>
              </div>
              <StatusBadge status={approvedStat ? 'APPROVED' : 'PENDING'} label={approvedStat ? `Rev ${approvedStat.revisionNumber}` : copy.ph1PendingBadge} />
            </div>

            {pendingStat && actor.canMake && (
              <InlineNotice
                tone="warning"
                message={`${copy.ph1PendingRevisionNotice} (Rev ${pendingStat.revisionNumber})`}
              />
            )}

            {!actor.canMake ? (
              <InlineNotice tone="info" message={copy.ph1ReadOnlySectionNotice} />
            ) : (
              <form className="workspace-form-grid" onSubmit={(e) => handleSaveOrSubmit(false, e)}>
                <label className="workspace-field workspace-field--full">
                  <span>{copy.ph1AuditedHistoryAvailabilityLabel}</span>
                  <select className="form-control" value={auditedHistoryStatus} onChange={(e) => setAuditedHistoryStatus(e.target.value as typeof auditedHistoryStatus)}>
                    <option value="AUDITED_AVAILABLE">{copy.ph1AuditedAvailableOpt}</option>
                    <option value="UNAVAILABLE_NEW_COMPANY">{copy.ph1AuditedUnavailableOpt}</option>
                  </select>
                </label>

                {auditedHistoryStatus === 'UNAVAILABLE_NEW_COMPANY' ? (
                  <label className="workspace-field workspace-field--full">
                    <span>{copy.ph1UnauditedReasonLabel}</span>
                    <input className="form-control" value={unauditedReason} onChange={(e) => setUnauditedReason(e.target.value)} required />
                  </label>
                ) : (
                  <>
                    <label className="workspace-field">
                      <span>{copy.ph1StmtPeriodFromLabel}</span>
                      <input type="date" className="form-control" value={stmtFrom} onChange={(e) => setStmtFrom(e.target.value)} />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.ph1StmtPeriodToLabel}</span>
                      <input type="date" className="form-control" value={stmtTo} onChange={(e) => setStmtTo(e.target.value)} max={businessDate} />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.customerPaidUpEquityLabel}</span>
                      <input className="form-control" value={paidUpEquity} onChange={(e) => setPaidUpEquity(e.target.value)} inputMode="decimal" required />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.wp29FreeReservesLabel}</span>
                      <input className="form-control" value={freeReserves} onChange={(e) => setFreeReserves(e.target.value)} inputMode="decimal" required />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.wp29AccumulatedLossesLabel}</span>
                      <input className="form-control" value={accLosses} onChange={(e) => setAccLosses(e.target.value)} inputMode="decimal" required />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.wp29IntangibleAssetsLabel}</span>
                      <input className="form-control" value={intangibles} onChange={(e) => setIntangibles(e.target.value)} inputMode="decimal" required />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.ph1ExcludedCapitalLabel}</span>
                      <input className="form-control" value={excludedCapital} onChange={(e) => setExcludedCapital(e.target.value)} inputMode="decimal" />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.wp29AuditedDepositsLabel}</span>
                      <input className="form-control" value={auditedDeposits} onChange={(e) => setAuditedDeposits(e.target.value)} inputMode="decimal" />
                    </label>
                  </>
                )}

                <label className="workspace-field">
                  <span>{copy.customerPeriodFromLabel}</span>
                  <input type="date" className="form-control" value={effFrom} onChange={(e) => setEffFrom(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerPeriodToLabel}</span>
                  <input type="date" className="form-control" value={effTo} onChange={(e) => setEffTo(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.ph1NpaAvailabilityLabel}</span>
                  <select className="form-control" value={npaStatus} onChange={(e) => setNpaStatus(e.target.value as 'KNOWN' | 'UNKNOWN')}>
                    <option value="UNKNOWN">{copy.ph1UnknownStatusLabel}</option>
                    <option value="KNOWN">{copy.ph1KnownNpaOpt}</option>
                  </select>
                </label>
                {npaStatus === 'KNOWN' && (
                  <>
                    <label className="workspace-field">
                      <span>{copy.customerNpaGrossLabel}</span>
                      <input className="form-control" value={npaGross} onChange={(e) => setNpaGross(e.target.value)} inputMode="decimal" required />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.customerNpaProvisionLabel}</span>
                      <input className="form-control" value={npaProv} onChange={(e) => setNpaProv(e.target.value)} inputMode="decimal" required />
                    </label>
                  </>
                )}
                <label className="workspace-field">
                  <span>{copy.customerSourceDocRefLabel}</span>
                  <input className="form-control" value={sourceDocRef} onChange={(e) => setSourceDocRef(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerFyCodeLabel}</span>
                  <input className="form-control" value={dividendFiscalYear} onChange={(e) => setDividendFiscalYear(e.target.value)} />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerCertifiedDividendProfitLabel}</span>
                  <input className="form-control" value={dividendProfit} onChange={(e) => setDividendProfit(e.target.value)} inputMode="decimal" />
                </label>
                <div className="workspace-field workspace-field--full">
                  <InlineNotice tone="info" message={copy.customerDividendProfitReviewNotice} />
                </div>
                <label className="workspace-field">
                  <span>{copy.customerCaReviewerLabel}</span>
                  <input className="form-control" value={caReviewerId} onChange={(e) => setCaReviewerId(e.target.value)} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerCsReviewerLabel}</span>
                  <input className="form-control" value={csReviewerId} onChange={(e) => setCsReviewerId(e.target.value)} />
                </label>
                <label className="workspace-field">
                  <span>{copy.ph1ProfessionalReviewStatusLabel}</span>
                  <select className="form-control" value={profStatus} onChange={(e) => setProfStatus(e.target.value as typeof profStatus)}>
                    <option value="UNVERIFIED_SYNTHETIC">UNVERIFIED_SYNTHETIC</option>
                    <option value="SIMULATION_REVIEWED">SIMULATION_REVIEWED</option>
                  </select>
                </label>

                <div className="workspace-field workspace-field--full">
                  <EvidenceUploader
                    copy={copy}
                    activeBranchId={activeBranchId}
                    category="DOCUMENT"
                    subjectRef="ph1-financial-ca-statement"
                    disabled={busy}
                    artifacts={uploadedArtifacts}
                    onUploaded={(a) => {
                      setUploadedArtifacts((prev) => [...prev, a]);
                      setEvidenceArtifactId(a.evidenceId);
                    }}
                  />
                </div>

                <div className="workspace-form-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => void requestServerNofPreview()}>
                    {copy.ph1ComputeServerNofBtn}
                  </button>
                  <button type="submit" className="btn btn-secondary" disabled={busy}>
                    {copy.ph1SaveDraftBtn}
                  </button>
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => handleSaveOrSubmit(true)}>
                    {copy.ph1SubmitForReviewBtn}
                  </button>
                </div>
              </form>
            )}
          </section>

          <aside className="card workspace-panel" aria-label={copy.ph1ServerNofCardTitle}>
            <div className="card-header">
              <h3>{copy.ph1ServerNofCardTitle}</h3>
              <StatusBadge status="APPROVED" label={serverPreview?.formulaVersion ?? NOF_FORMULA_VERSION} />
            </div>
            <dl className="workspace-kv-list">
              <div>
                <dt>{copy.customerNofLabel}</dt>
                <dd>{serverPreview ? `₹${serverPreview.netOwnedFunds}` : (reconciliation.statutoryNofFormatted ? `₹${reconciliation.statutoryNofFormatted}` : copy.wp29NotCalculatedMissingInputs)}</dd>
              </div>
              <div>
                <dt>{copy.depositCap}</dt>
                <dd>{reconciliation.statutoryCeilingFormatted ? `₹${reconciliation.statutoryCeilingFormatted}` : copy.wp29NotCalculatedMissingInputs}</dd>
              </div>
              <div>
                <dt>{copy.ph1CurrentCompanyLiabilityLabel}</dt>
                <dd>₹{reconciliation.currentCompanyDeposits.totalDepositsFormatted}</dd>
              </div>
              <div>
                <dt>{copy.ph1RemainingHeadroomLabel}</dt>
                <dd>{reconciliation.remainingCapacityFormatted ? `₹${reconciliation.remainingCapacityFormatted}` : copy.wp29NotCalculatedMissingInputs}</dd>
              </div>
            </dl>
            {reconciliation.capacityExceeded && (
              <InlineNotice tone="danger" message={copy.ph1CapacityExceededNotice} />
            )}
          </aside>
        </div>
      )}

      {activeScreen === 'P1-S09' && (
        <section className="card workspace-panel" data-testid="screen-p1-s09">
          <div className="card-header">
            <div>
              <h2>{copy.ph1ReconciliationTitle}</h2>
              <p className="workspace-cell-secondary">{copy.ph1ReconciliationSubtitle}</p>
            </div>
            <StatusBadge
              status={reconciliation.nofMismatchWithProfile ? 'REJECTED' : 'APPROVED'}
              label={reconciliation.nofMismatchWithProfile ? copy.ph1MismatchBadge : copy.ph1ReconciledBadge}
            />
          </div>

          {reconciliation.nofMismatchWithProfile && (
            <InlineNotice tone="danger" message={copy.ph1NofMismatchBlockerNotice} />
          )}

          <div className="nidhi-table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>{copy.ph1FieldCol}</th>
                  <th>{copy.ph1ProfileConsumerCol}</th>
                  <th>{copy.ph1StatutoryConsumerCol}</th>
                  <th>{copy.ph1CanonicalLedgerCol}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>{copy.customerNofLabel}</strong></td>
                  <td>{reconciliation.profileNofFormatted ? `₹${reconciliation.profileNofFormatted}` : '-'}</td>
                  <td>{reconciliation.statutoryNofFormatted ? `₹${reconciliation.statutoryNofFormatted}` : '-'}</td>
                  <td>—</td>
                </tr>
                <tr>
                  <td><strong>{copy.depositCap}</strong></td>
                  <td>—</td>
                  <td>{reconciliation.statutoryCeilingFormatted ? `₹${reconciliation.statutoryCeilingFormatted}` : '-'}</td>
                  <td>{reconciliation.effectiveCeilingFormatted ? `₹${reconciliation.effectiveCeilingFormatted}` : '-'}</td>
                </tr>
                <tr>
                  <td><strong>{copy.ph1CurrentCompanyLiabilityLabel}</strong></td>
                  <td>{seedStat?.auditedDepositTotal ? `₹${seedStat.auditedDepositTotal} (${copy.ph1AuditedTag})` : '-'}</td>
                  <td>—</td>
                  <td>₹{reconciliation.currentCompanyDeposits.totalDepositsFormatted} ({reconciliation.currentCompanyDeposits.asOfDate})</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeScreen === 'P1-S10' && (
        <section className="card workspace-panel" data-testid="screen-p1-s10">
          <div className="card-header">
            <div>
              <h2>{copy.ph1FinancialReviewTitle}</h2>
              <p className="workspace-cell-secondary">{copy.ph1FinancialReviewSubtitle}</p>
            </div>
          </div>

          {!pendingStat ? (
            <EmptyState
              icon="fact_check"
              title={copy.ph1NoPendingReviewTitle}
              description={copy.ph1NoPendingFinancialDesc}
            />
          ) : (
            <div className="workspace-stack">
              <dl className="workspace-kv-list">
                <div><dt>{copy.ph1RevisionCol}</dt><dd>Rev {pendingStat.revisionNumber} · {pendingStat.asOfDate}</dd></div>
                <div><dt>{copy.customerPaidUpEquityLabel}</dt><dd>₹{pendingStat.paidUpEquityShareCapital}</dd></div>
                <div><dt>{copy.wp29FreeReservesLabel}</dt><dd>₹{pendingStat.auditedFreeReserves ?? '0.00'}</dd></div>
                <div><dt>{copy.wp29AccumulatedLossesLabel}</dt><dd>₹{pendingStat.accumulatedLosses ?? '0.00'}</dd></div>
                <div><dt>{copy.wp29IntangibleAssetsLabel}</dt><dd>₹{pendingStat.intangibleAssets ?? '0.00'}</dd></div>
                <div><dt>{copy.customerNofLabel}</dt><dd><strong>₹{pendingStat.netOwnedFunds}</strong> ({pendingStat.formulaVersion})</dd></div>
                {pendingStat.dividendFiscalYear && <div><dt>{copy.customerCertifiedDividendProfitLabel}</dt><dd>{pendingStat.dividendFiscalYear} · ₹{pendingStat.dividendDistributableProfit}</dd></div>}
                <div><dt>{copy.customerSourceDocRefLabel}</dt><dd>{pendingStat.sourceDocumentRef} · {pendingStat.caReviewerId}</dd></div>
              </dl>

              {pendingStat.dividendFiscalYear && pendingStat.professionalReviewStatus !== 'CA_PROFESSIONALLY_SIGNED' && <InlineNotice tone="warning" message={copy.customerDividendProfitReviewNotice} />}

              {pendingStat.evidenceArtifactId && (
                <div>
                  <a
                    href={`${NIDHI_CUSTOMER_WORKFLOWS_API_PATH}?artifactId=${encodeURIComponent(pendingStat.evidenceArtifactId)}&branch=${encodeURIComponent(activeBranchId)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secondary btn-sm"
                  >
                    {copy.ph1PreviewDocumentBtn}
                  </a>
                </div>
              )}

              {actor.canCheck && pendingStat.makerId !== actor.userId ? (
                <div className="workspace-stack">
                  <label className="workspace-field workspace-field--full">
                    <span>{copy.ph1ReviewNotesLabel}</span>
                    <input className="form-control" value={reviewNotes} onChange={(e) => setReviewNotes(e.target.value)} minLength={5} />
                  </label>
                  <div className="workspace-row-actions">
                    {actor.canCertifyFinancialCa &&
                      pendingStat.professionalReviewStatus !== 'CA_PROFESSIONALLY_SIGNED' &&
                      pendingStat.makerId !== actor.userId &&
                      (!pendingStat.dividendFiscalYear || (actor.canCertifyDividendFacts && pendingStat.checkerId !== actor.userId)) && (
                      <ActionButton
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => { setCertificationNotes(''); setCertifyingRevision(pendingStat); }}
                      >
                        {pendingStat.dividendFiscalYear ? copy.customerCertifyDividendFactsLabel : copy.ph1CertifyFinancialCaBtn}
                      </ActionButton>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || reviewNotes.trim().length < 5 || Boolean(pendingStat.dividendFiscalYear && (pendingStat.professionalReviewStatus !== 'CA_PROFESSIONALLY_SIGNED' || pendingStat.caReviewerId === actor.userId))}
                      onClick={() =>
                        void postPhase1({
                          command: 'reviewFinancialReserveRevision',
                          statutoryInputId: pendingStat.id,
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
                          command: 'reviewFinancialReserveRevision',
                          statutoryInputId: pendingStat.id,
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
                          command: 'reviewFinancialReserveRevision',
                          statutoryInputId: pendingStat.id,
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
          )}
        </section>
      )}

      <section className="card workspace-panel">
        <div className="card-header">
          <h3>{copy.customerStatutoryInputsTitle}</h3>
        </div>
        <DataTable
          copy={copy}
          rows={statutoryInputs}
          columns={statColumns}
          rowKey={(r) => r.id}
          caption={copy.customerStatutoryInputsTitle}
          emptyTitle={copy.customerNoStatutoryInputs}
        />
      </section>
      <ModalDialog
        open={Boolean(certifyingRevision)}
        onClose={() => setCertifyingRevision(null)}
        title={certifyingRevision?.dividendFiscalYear ? copy.customerCertifyDividendFactsLabel : copy.ph1CertifyFinancialModalTitle}
        size="md"
        closeLabel={copy.uiClose}
      >
        {certifyingRevision && <div className="workspace-stack">
          <InlineNotice
            tone="info"
            message={certifyingRevision.dividendFiscalYear ? copy.customerDividendProfitReviewNotice : copy.ph1FinancialReviewSubtitle}
          />
          <dl className="workspace-kv-list">
            {certifyingRevision.dividendFiscalYear ? (
              <>
                <div><dt>{copy.customerFyCodeLabel}</dt><dd>{certifyingRevision.dividendFiscalYear}</dd></div>
                <div><dt>{copy.customerCertifiedDividendProfitLabel}</dt><dd>{certifyingRevision.dividendDistributableProfit}</dd></div>
              </>
            ) : (
              <>
                <div><dt>{copy.opsValueDate}</dt><dd>{certifyingRevision.asOfDate}</dd></div>
                <div><dt>{copy.customerNofLabel}</dt><dd>₹{certifyingRevision.netOwnedFunds}</dd></div>
                <div><dt>{copy.customerReserveHeldLabel}</dt><dd>₹{certifyingRevision.eligibleUnencumberedReserve}</dd></div>
              </>
            )}
            <div><dt>{copy.customerSourceDocRefLabel}</dt><dd>{certifyingRevision.sourceDocumentRef}</dd></div>
          </dl>
          {certifyingRevision.evidenceArtifactId && <a href={`${NIDHI_CUSTOMER_WORKFLOWS_API_PATH}?artifactId=${encodeURIComponent(certifyingRevision.evidenceArtifactId)}&branch=${encodeURIComponent(activeBranchId)}`} target="_blank" rel="noopener noreferrer" className="btn btn-secondary">{copy.ph1PreviewDocumentBtn}</a>}
          <label className="workspace-field"><span>{copy.ph1ReviewNotesLabel}</span><input className="form-control" value={certificationNotes} onChange={(e) => setCertificationNotes(e.target.value)} /></label>
          <ActionButton variant="primary-pill" disabled={busy || certificationNotes.trim().length < 5} onClick={() => void postPhase1({ command: 'certifyFinancialNofRevision', statutoryInputId: certifyingRevision.id, notes: certificationNotes }, () => setCertifyingRevision(null))}>
            {certifyingRevision.dividendFiscalYear ? copy.customerCertifyDividendFactsLabel : copy.ph1CertifyFinancialCaBtn}
          </ActionButton>
        </div>}
      </ModalDialog>
    </div>
  );
}
