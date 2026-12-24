'use client';

import { useState, type FormEvent } from 'react';
import { EmptyState, InlineNotice, StatusBadge } from '@/components/nidhi/ui';
import EvidenceUploader, { type UploadedWorkflowArtifact } from '@/components/nidhi/workflow/EvidenceUploader';
import {
  deriveDefaultFiscalPeriodEnd,
  deriveLastWeekdayOfMonth,
  type RawReserveInvestmentInput,
} from '@/lib/nidhi/phase1Calculators';
import type { Phase1Copy, Phase1OverviewData, Phase1PostFn } from './phase1Types';

export default function Phase1Section04Reserve({
  copy,
  activeBranchId,
  data,
  busy,
  activeScreen,
  onSelectScreen,
  onOpenFinancialSection,
  postPhase1,
}: {
  copy: Phase1Copy;
  activeBranchId: string;
  data: Phase1OverviewData;
  busy: boolean;
  activeScreen: string;
  onSelectScreen: (screen: string) => void;
  onOpenFinancialSection?: () => void;
  postPhase1: Phase1PostFn;
}) {
  const { actor, legalRevisions, calendarResolution, calendars, reconciliation, reserveEvaluation, statutoryInputs, businessDate, asOfDate } = data;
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
  const [scheduleError, setScheduleError] = useState('');

  // Working day calendar form state (Maker)
  const [calYearMonth, setCalYearMonth] = useState(calendarResolution.targetYearMonth);
  const [calLastWorkingDay, setCalLastWorkingDay] = useState(() =>
    deriveLastWeekdayOfMonth(calendarResolution.targetYearMonth),
  );
  const [calRationale, setCalRationale] = useState('');
  const [calReviewNotes, setCalReviewNotes] = useState('');

  // Itemized Reserve Investments draft state
  const [items, setItems] = useState<RawReserveInvestmentInput[]>(() =>
    (seedStat?.reserveInvestments ?? []).map((it) => ({
      institutionName: it.institutionName,
      instrumentType: it.instrumentType as RawReserveInvestmentInput['instrumentType'],
      instrumentRef: it.instrumentRef,
      ownerEntityName: it.ownerEntityName,
      principalAmount: it.principalAmount,
      valuationDate: it.valuationDate,
      maturityDate: it.maturityDate,
      encumbranceStatus: it.encumbranceStatus as RawReserveInvestmentInput['encumbranceStatus'],
      evidenceArtifactId: it.evidenceArtifactId,
    })),
  );
  const [instName, setInstName] = useState('');
  const [instType, setInstType] = useState<RawReserveInvestmentInput['instrumentType']>('FD_SCHEDULED_BANK');
  const [instRef, setInstRef] = useState('');
  const [ownerName, setOwnerName] = useState(approvedLegal?.legalName ?? data.tenant.name);
  const [principalAmt, setPrincipalAmt] = useState('');
  const [valDate, setValDate] = useState(calendarResolution.referenceDateIso ?? businessDate);
  const [matDate, setMatDate] = useState('');
  const [encumbrance, setEncumbrance] = useState<RawReserveInvestmentInput['encumbranceStatus']>('UNENCUMBERED');
  const [itemArtifactId, setItemArtifactId] = useState<string | null>(null);
  const [itemArtifacts, setItemArtifacts] = useState<UploadedWorkflowArtifact[]>([]);

  const [reserveReviewNotes, setReserveReviewNotes] = useState('');

  const pendingCalendar = calendars.find((c) => c.status === 'SUBMITTED') ?? null;

  function handleProposeCalendar(e: FormEvent) {
    e.preventDefault();
    void postPhase1({
      command: 'proposeWorkingDayCalendar',
      yearMonth: calYearMonth,
      lastWorkingDay: calLastWorkingDay,
      workingDays: [calLastWorkingDay],
      rationale: calRationale,
      effectiveFrom: `${calYearMonth}-01`,
      effectiveTo: null,
    });
  }

  function addInvestmentItem(e: FormEvent) {
    e.preventDefault();
    if (!instName.trim() || !instRef.trim() || !principalAmt.trim()) return;
    setItems((prev) => [
      ...prev,
      {
        institutionName: instName.trim(),
        instrumentType: instType,
        instrumentRef: instRef.trim(),
        ownerEntityName: ownerName.trim(),
        principalAmount: principalAmt.trim(),
        valuationDate: valDate,
        maturityDate: matDate || null,
        encumbranceStatus: encumbrance,
        evidenceArtifactId: itemArtifactId,
      },
    ]);
    setInstName('');
    setInstRef('');
    setPrincipalAmt('');
    setMatDate('');
    setItemArtifactId(null);
  }

  function submitReserveSchedule(submit: boolean) {
    const sourceDocRef = seedStat?.sourceDocumentRef?.trim() ?? '';
    const caReviewerId = seedStat?.caReviewerId?.trim() ?? '';
    if (!defaultEffTo || !sourceDocRef || !caReviewerId) {
      setScheduleError(copy.ph1ReserveMissingFinancialsNotice);
      return;
    }
    setScheduleError('');
    void postPhase1(
      {
        command: 'saveOrSubmitFinancialReserveRevision',
        statutoryInputId: editingStatId,
        submit,
        asOfDate,
        effectiveFrom: seedStat?.effectiveFrom ?? businessDate,
        effectiveTo: defaultEffTo,
        statementPeriodFrom: seedStat?.statementPeriodFrom ?? null,
        statementPeriodTo: seedStat?.statementPeriodTo ?? null,
        auditedHistoryStatus:
          (seedStat?.auditedHistoryStatus as 'AUDITED_AVAILABLE' | 'UNAVAILABLE_NEW_COMPANY') ?? 'AUDITED_AVAILABLE',
        unauditedHistoryReason: seedStat?.unauditedHistoryReason ?? null,
        paidUpEquityShareCapital: seedStat?.paidUpEquityShareCapital ?? '0.00',
        auditedFreeReserves: seedStat?.auditedFreeReserves ?? '0.00',
        accumulatedLosses: seedStat?.accumulatedLosses ?? '0.00',
        intangibleAssets: seedStat?.intangibleAssets ?? '0.00',
        excludedCapital: seedStat?.excludedCapital ?? '0.00',
        auditedDepositTotal: seedStat?.auditedDepositTotal ?? null,
        dividendFiscalYear: seedStat?.dividendFiscalYear ?? null,
        dividendDistributableProfit: seedStat?.dividendDistributableProfit ?? null,
        npaStatus: (seedStat?.npaStatus as 'KNOWN' | 'UNKNOWN') ?? 'UNKNOWN',
        npaGrossAmount: seedStat?.npaStatus === 'KNOWN' ? (seedStat?.npaGrossAmount ?? '0.00') : null,
        npaProvisionHeld: seedStat?.npaStatus === 'KNOWN' ? (seedStat?.npaProvisionHeld ?? '0.00') : null,
        sourceDocumentRef: sourceDocRef,
        caReviewerId,
        csReviewerId: seedStat?.csReviewerId ?? null,
        evidenceArtifactId: seedStat?.evidenceArtifactId ?? items.find((i) => i.evidenceArtifactId)?.evidenceArtifactId ?? null,
        professionalReviewStatus:
          (seedStat?.professionalReviewStatus as 'UNVERIFIED_SYNTHETIC') ?? 'UNVERIFIED_SYNTHETIC',
        approvedReserveReferenceDate: calendarResolution.referenceDateIso ?? null,
        reserveInvestments: items,
      },
      (resData) => {
        const saved = resData as { id?: string } | null;
        if (saved?.id && !submit) setEditingStatId(saved.id);
        if (submit) setEditingStatId(null);
      },
    );
  }

  return (
    <div className="workspace-stack" data-testid="phase1-section-04">
      <div className="ph1-subnav">
        {[
          { id: 'P1-S11', label: copy.ph1ReserveRefLedgerTitle },
          { id: 'P1-S12', label: copy.ph1InvestmentScheduleTitle },
          { id: 'P1-S13', label: copy.ph1ReserveReviewTitle },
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

      {(activeScreen === 'P1-S11' || !['P1-S12', 'P1-S13'].includes(activeScreen)) && (
        <div className="workspace-stack" data-testid="screen-p1-s11">
          <section className="card workspace-panel">
            <div className="card-header">
              <div>
                <h2>{copy.ph1ReserveRefLedgerTitle}</h2>
                <p className="workspace-cell-secondary">{copy.ph1ReserveRefLedgerSubtitle}</p>
              </div>
              <StatusBadge
                status={calendarResolution.status === 'RESOLVED' ? 'APPROVED' : 'PENDING'}
                label={calendarResolution.referenceDateIso ?? copy.ph1CalendarUnresolvedBadge}
              />
            </div>

            <dl className="workspace-kv-list">
              <div><dt>{copy.opsValueDate}</dt><dd>{asOfDate}</dd></div>
              <div><dt>{copy.ph1SecondPrecedingMonthLabel}</dt><dd>{calendarResolution.targetYearMonth}</dd></div>
              <div><dt>{copy.rule14ReferenceDate}</dt><dd><strong>{calendarResolution.referenceDateIso ?? copy.ph1CalendarUnresolvedBadge}</strong></dd></div>
              <div><dt>{copy.ph1CalendarRationaleLabel}</dt><dd>{calendarResolution.rationale}</dd></div>
              <div>
                <dt>{copy.ph1CompanyDepositsOnRefDateLabel}</dt>
                <dd>
                  {reconciliation.referenceCompanyDeposits
                    ? `₹${reconciliation.referenceCompanyDeposits.totalDepositsFormatted} (${reconciliation.referenceCompanyDeposits.complete ? copy.ph1LedgerCompleteTag : copy.ph1LedgerIncompleteTag})`
                    : copy.ph1CalendarUnresolvedBadge}
                </dd>
              </div>
            </dl>

            {reconciliation.referenceCompanyDeposits && (
              <div className="nidhi-table-scroll">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{copy.branchNameLabel}</th>
                      <th>{copy.branchCodeLabel}</th>
                      <th>{copy.ph1BranchDepositTotalCol}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reconciliation.referenceCompanyDeposits.branchBreakdown.map((b) => (
                      <tr key={b.branchId}>
                        <td>{b.branchName}</td>
                        <td><code>{b.branchCode}</code></td>
                        <td>₹{b.principalFormatted} ({b.accountCount})</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card workspace-panel">
            <div className="card-header">
              <h3>{copy.ph1WorkingCalendarTitle}</h3>
            </div>
            {actor.canMake && (
              <form className="workspace-form-grid" onSubmit={handleProposeCalendar}>
                <label className="workspace-field">
                  <span>{copy.ph1CalendarMonthLabel}</span>
                  <input className="form-control" value={calYearMonth} onChange={(e) => setCalYearMonth(e.target.value)} pattern="\d{4}-\d{2}" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.ph1LastWorkingDayLabel}</span>
                  <input type="date" className="form-control" value={calLastWorkingDay} onChange={(e) => setCalLastWorkingDay(e.target.value)} required />
                </label>
                <label className="workspace-field workspace-field--full">
                  <span>{copy.ph1CalendarRationaleLabel}</span>
                  <input className="form-control" value={calRationale} onChange={(e) => setCalRationale(e.target.value)} required minLength={5} />
                </label>
                <div className="workspace-form-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {copy.ph1ProposeCalendarBtn}
                  </button>
                </div>
              </form>
            )}

            {pendingCalendar && actor.canCheck && pendingCalendar.makerId !== actor.userId && (
              <div className="workspace-stack nidhi-source-card-gap">
                <InlineNotice
                  tone="info"
                  message={`${pendingCalendar.yearMonth} v${pendingCalendar.calendarVersion} · ${pendingCalendar.lastWorkingDay}`}
                />
                <label className="workspace-field">
                  <span>{copy.ph1ReviewNotesLabel}</span>
                  <input className="form-control" value={calReviewNotes} onChange={(e) => setCalReviewNotes(e.target.value)} minLength={5} />
                </label>
                <div className="workspace-row-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy || calReviewNotes.trim().length < 5}
                    onClick={() =>
                      void postPhase1({
                        command: 'reviewWorkingDayCalendar',
                        calendarId: pendingCalendar.id,
                        action: 'APPROVE',
                        notes: calReviewNotes,
                      })
                    }
                  >
                    {copy.approveButton}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy || calReviewNotes.trim().length < 5}
                    onClick={() =>
                      void postPhase1({
                        command: 'reviewWorkingDayCalendar',
                        calendarId: pendingCalendar.id,
                        action: 'RETURN',
                        notes: calReviewNotes,
                      })
                    }
                  >
                    {copy.ph1ReturnBtn}
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {activeScreen === 'P1-S12' && (
        <section className="card workspace-panel" data-testid="screen-p1-s12">
          <div className="card-header">
            <div>
              <h2>{copy.ph1InvestmentScheduleTitle}</h2>
              <p className="workspace-cell-secondary">{copy.ph1InvestmentScheduleSubtitle}</p>
            </div>
            <StatusBadge
              status={reserveEvaluation.outcome === 'COMPLIANT' ? 'APPROVED' : 'PENDING'}
              label={`₹${reserveEvaluation.eligibleReserveFormatted} / ₹${reserveEvaluation.requiredReserveFormatted}`}
            />
          </div>

          {pendingStat && actor.canMake && (
            <InlineNotice
              tone="warning"
              message={`${copy.ph1PendingRevisionNotice} (Rev ${pendingStat.revisionNumber})`}
            />
          )}

          {scheduleError && (
            <InlineNotice
              tone="danger"
              message={scheduleError}
              action={onOpenFinancialSection ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenFinancialSection}>
                  {copy.ph1OpenFinancialsBtn}
                </button>
              ) : undefined}
            />
          )}

          {actor.canMake && (
            <form className="workspace-form-grid ph1-form-gap-bottom" onSubmit={addInvestmentItem}>
              <label className="workspace-field">
                <span>{copy.ph1InstitutionNameLabel}</span>
                <input className="form-control" value={instName} onChange={(e) => setInstName(e.target.value)} required />
              </label>
              <label className="workspace-field">
                <span>{copy.ph1InstrumentTypeLabel}</span>
                <select className="form-control" value={instType} onChange={(e) => setInstType(e.target.value as typeof instType)}>
                  <option value="FD_SCHEDULED_BANK">FD_SCHEDULED_BANK</option>
                  <option value="POST_OFFICE_DEPOSIT">POST_OFFICE_DEPOSIT</option>
                  <option value="GSEC_TREASURY">GSEC_TREASURY</option>
                  <option value="OTHER">OTHER</option>
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.ph1InstrumentRefLabel}</span>
                <input className="form-control" value={instRef} onChange={(e) => setInstRef(e.target.value)} required />
              </label>
              <label className="workspace-field">
                <span>{copy.ph1OwnerEntityLabel}</span>
                <input className="form-control" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerCollectionAmountLabel}</span>
                <input className="form-control" value={principalAmt} onChange={(e) => setPrincipalAmt(e.target.value)} inputMode="decimal" required />
              </label>
              <label className="workspace-field">
                <span>{copy.ph1EncumbranceStatusLabel}</span>
                <select className="form-control" value={encumbrance} onChange={(e) => setEncumbrance(e.target.value as typeof encumbrance)}>
                  <option value="UNENCUMBERED">UNENCUMBERED</option>
                  <option value="PLEDGED">PLEDGED</option>
                  <option value="ENCUMBERED">ENCUMBERED</option>
                  <option value="UNKNOWN">UNKNOWN</option>
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.ph1ValuationDateLabel}</span>
                <input type="date" className="form-control" value={valDate} onChange={(e) => setValDate(e.target.value)} required />
              </label>
              <label className="workspace-field">
                <span>{copy.ph1MaturityDateLabel}</span>
                <input type="date" className="form-control" value={matDate} onChange={(e) => setMatDate(e.target.value)} />
              </label>
              <div className="workspace-field workspace-field--full">
                <EvidenceUploader
                  copy={copy}
                  activeBranchId={activeBranchId}
                  category="DOCUMENT"
                  subjectRef="ph1-rule14-investment"
                  disabled={busy}
                  artifacts={itemArtifacts}
                  onUploaded={(a) => {
                    setItemArtifacts((prev) => [...prev, a]);
                    setItemArtifactId(a.evidenceId);
                  }}
                />
              </div>
              <div className="workspace-form-actions">
                <button type="submit" className="btn btn-secondary">
                  {copy.ph1AddInvestmentBtn}
                </button>
              </div>
            </form>
          )}

          <div className="nidhi-table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>{copy.ph1InstitutionNameLabel}</th>
                  <th>{copy.ph1InstrumentRefLabel}</th>
                  <th>{copy.customerCollectionAmountLabel}</th>
                  <th>{copy.ph1EncumbranceStatusLabel}</th>
                  <th>{copy.statusLabel}</th>
                  {actor.canMake && <th>{copy.customerActionsLabel}</th>}
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr><td colSpan={actor.canMake ? 6 : 5}>{copy.customerNone}</td></tr>
                ) : items.map((it, idx) => {
                  const evaluated = reserveEvaluation.evaluatedItems[idx];
                  return (
                    <tr key={`${it.instrumentRef}-${idx}`}>
                      <td><strong>{it.institutionName}</strong><div className="workspace-cell-secondary">{it.instrumentType} · {it.ownerEntityName}</div></td>
                      <td><code>{it.instrumentRef}</code></td>
                      <td>₹{it.principalAmount}</td>
                      <td>{it.encumbranceStatus}</td>
                      <td>
                        <StatusBadge status={evaluated?.eligibilityStatus ?? 'PENDING'} label={evaluated?.eligibilityStatus ?? 'DRAFT'} />
                        {evaluated?.exclusionReason && (
                          <div className="workspace-cell-secondary">{evaluated.exclusionReason}</div>
                        )}
                      </td>
                      {actor.canMake && (
                        <td>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            {copy.uiClose}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {actor.canMake && (
            <div className="workspace-form-actions nidhi-source-card-gap">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => submitReserveSchedule(false)}>
                {copy.ph1SaveDraftBtn}
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => submitReserveSchedule(true)}>
                {copy.ph1SubmitReserveScheduleBtn}
              </button>
            </div>
          )}
        </section>
      )}

      {activeScreen === 'P1-S13' && (
        <section className="card workspace-panel" data-testid="screen-p1-s13">
          <div className="card-header">
            <div>
              <h2>{copy.ph1ReserveReviewTitle}</h2>
              <p className="workspace-cell-secondary">{copy.ph1ReserveReviewSubtitle}</p>
            </div>
            <StatusBadge
              status={reserveEvaluation.outcome === 'COMPLIANT' ? 'APPROVED' : reserveEvaluation.outcome === 'SHORTFALL' ? 'REJECTED' : 'PENDING'}
              label={reserveEvaluation.outcome}
            />
          </div>

          <dl className="workspace-kv-list">
            <div><dt>{copy.rule14ReferenceDate}</dt><dd>{calendarResolution.referenceDateIso ?? copy.ph1CalendarUnresolvedBadge}</dd></div>
            <div><dt>{copy.requiredReserve}</dt><dd>₹{reserveEvaluation.requiredReserveFormatted}</dd></div>
            <div><dt>{copy.customerReserveHeldLabel}</dt><dd>₹{reserveEvaluation.eligibleReserveFormatted}</dd></div>
            <div>
              <dt>{reserveEvaluation.outcome === 'SHORTFALL' ? copy.ph1ReserveShortfallLabel : copy.ph1ReserveSurplusLabel}</dt>
              <dd>₹{reserveEvaluation.outcome === 'SHORTFALL' ? reserveEvaluation.shortfallFormatted : reserveEvaluation.surplusFormatted}</dd>
            </div>
          </dl>

          {reserveEvaluation.outcome === 'SHORTFALL' && (
            <InlineNotice
              tone="danger"
              message={`${copy.ph1ReserveShortfallNotice}: ₹${reserveEvaluation.shortfallFormatted}`}
              action={actor.canMake ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => onSelectScreen('P1-S12')}>
                  {copy.ph1ResolveShortfallBtn}
                </button>
              ) : undefined}
            />
          )}

          {pendingStat ? (
            <div className="workspace-stack nidhi-source-card-gap">
              {actor.canCheck && pendingStat.makerId !== actor.userId ? (
                <div className="workspace-stack">
                  <label className="workspace-field workspace-field--full">
                    <span>{copy.ph1ReviewNotesLabel}</span>
                    <input className="form-control" value={reserveReviewNotes} onChange={(e) => setReserveReviewNotes(e.target.value)} minLength={5} />
                  </label>
                  <div className="workspace-row-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || reserveReviewNotes.trim().length < 5}
                      onClick={() =>
                        void postPhase1({
                          command: 'reviewFinancialReserveRevision',
                          statutoryInputId: pendingStat.id,
                          action: 'APPROVE',
                          notes: reserveReviewNotes,
                        })
                      }
                    >
                      {copy.approveButton}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={busy || reserveReviewNotes.trim().length < 5}
                      onClick={() =>
                        void postPhase1({
                          command: 'reviewFinancialReserveRevision',
                          statutoryInputId: pendingStat.id,
                          action: 'RETURN',
                          notes: reserveReviewNotes,
                        })
                      }
                    >
                      {copy.ph1ReturnBtn}
                    </button>
                  </div>
                </div>
              ) : (
                <InlineNotice tone="info" message={copy.ph1CheckerRequiredToReviewNotice} />
              )}
            </div>
          ) : (
            <EmptyState
              icon="savings"
              title={copy.ph1NoPendingReviewTitle}
              description={copy.ph1NoPendingReserveDesc}
            />
          )}
        </section>
      )}
    </div>
  );
}
