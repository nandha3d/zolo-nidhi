'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ActionButton, DataTable, InlineNotice, ModalDialog, StatusBadge, type DataColumn } from '@/components/nidhi/ui';
import type { ClosureChartDraft } from '@/lib/nidhi/deposits/closureChartSchema';
import { detectClosureStatutoryConflicts } from '@/lib/nidhi/deposits/closureConflicts';
import { NIDHI_CUSTOMER_COMPLIANCE_PATH, NIDHI_CUSTOMER_DEPOSITS_PATH } from '@/lib/nidhi/edition';
import type { Phase3Copy, Phase3OverviewData, Phase3PostFn } from './phase3Types';

type DialogMode = 'new' | 'edit' | 'revise';
type ClosureRow = Phase3OverviewData['closure']['policies'][number];
type TemplateRow = Phase3OverviewData['disclosures']['templates'][number];
type DeathPolicy = {
  exemptFromLockIn: boolean;
  requireDeathCertificate: boolean;
  requireMatchedClaimant: boolean;
  defaultInterestBasis: 'ELAPSED_RATE_NO_PENALTY' | 'CONTRACTED_NO_PENALTY';
};

function parseScheduleInput(raw: string) {
  const parts = raw.split(',').map(part => part.trim()).filter(Boolean);
  const rows = parts.map(part => /^(\d+)\s*-\s*(\d+)\s*:\s*((?:0|[1-9]\d{0,2})(?:\.\d{1,6})?)$/.exec(part));
  return rows.length && rows.every(match => match !== null)
    ? rows.map(([, from, to, annualRate]) => ({ fromMonths: Number(from), toMonths: Number(to), annualRate }))
    : null;
}

function appendScope(base: string, scopeQuery: string, extra?: Record<string, string>): string {
  const params = new URLSearchParams(scopeQuery ? scopeQuery.replace(/^\?/, '') : '');
  if (extra) {
    for (const [k, v] of Object.entries(extra)) params.set(k, v);
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export default function Phase3SectionClosureDisclosures({
  copy,
  data,
  scopeQuery,
  busy,
  postPhase3,
  mode,
}: {
  copy: Phase3Copy;
  data: Phase3OverviewData;
  scopeQuery: string;
  busy: boolean;
  postPhase3: Phase3PostFn;
  mode: 'closure' | 'disclosures';
}) {
  const { actor, closure, disclosures, members, businessDateIso } = data;
  const isMaker = actor.reviewerRole === 'maker' && !actor.isReadOnlyViewer;
  const isChecker = actor.reviewerRole === 'checker' && !actor.isReadOnlyViewer;

  // Closure Editor (P3-S11..S14)
  const [closureDialogOpen, setClosureDialogOpen] = useState(false);
  const [closureDialogMode, setClosureDialogMode] = useState<DialogMode>('new');
  const [editClosureId, setEditClosureId] = useState('');
  const [clsCode, setClsCode] = useState('cls-fd-rule13-6');
  const [clsKind, setClsKind] = useState<'FD' | 'RD'>('FD');
  const [clsFrom, setClsFrom] = useState(businessDateIso);
  const [clsTo, setClsTo] = useState('2030-12-31');
  const [clsLockIn, setClsLockIn] = useState(3);
  const [clsNoInt, setClsNoInt] = useState(6);
  const [clsPenalty, setClsPenalty] = useState('2.00');
  const [clsRateSchedule, setClsRateSchedule] = useState('6-12:8.00, 13-36:9.00');
  const [deathPolicy, setDeathPolicy] = useState<DeathPolicy | null>(null);
  const closureSchedule = parseScheduleInput(clsRateSchedule);
  const [clsNotes, setClsNotes] = useState('Workbook 2.55/5.10/7.65/8.25 values held as historical reference only; signed Rule 13(6) elapsed schedule applied.');
  const [clsReviewNote, setClsReviewNote] = useState('');
  const [clsChart, setClsChart] = useState<ClosureChartDraft | null>(null);
  const chartPreset = (): ClosureChartDraft => ({ sourceLabel: 'Monthly Interest', sourceRatePct: '10.25', rateInterpretation: 'PENDING_CLIENT_CONFIRMATION', slabMode: 'PENDING_CLIENT_CONFIRMATION', boundaryConvention: 'PENDING_CLIENT_CONFIRMATION', rows: [{sourceLabel:'1 to 3 Months',fromMonths:1,toMonths:3,ratePct:'2.55'},{sourceLabel:'3 to 6 Months',fromMonths:3,toMonths:6,ratePct:'5.10'},{sourceLabel:'6 to 9 Months',fromMonths:6,toMonths:9,ratePct:'7.65'},{sourceLabel:'9 to 12 Months',fromMonths:9,toMonths:12,ratePct:'8.25'}] });

  const [simClsId, setSimClsId] = useState(closure.policies[0]?.id ?? '');
  const [simOpenedOn, setSimOpenedOn] = useState('2026-01-31');
  const [simCloseDate, setSimCloseDate] = useState('2026-04-30');
  const [simReceived, setSimReceived] = useState('50000.00');
  const [simPaidAlready, setSimPaidAlready] = useState('0.00');
  const [simDeceased, setSimDeceased] = useState(false);
  const [simClsOut, setSimClsOut] = useState<Record<string, unknown> | null>(null);

  // Disclosures & Documents (P3-S15..S18)
  const [tplDialogOpen, setTplDialogOpen] = useState(false);
  const [tplDialogMode, setTplDialogMode] = useState<DialogMode>('new');
  const [editTplId, setEditTplId] = useState('');
  const [tplCode, setTplCode] = useState('disc-fd-std');
  const [tplCategory, setTplCategory] = useState<'APPLICATION' | 'TERMS' | 'DISCLOSURES' | 'RECEIPT' | 'CERTIFICATE' | 'PASSBOOK' | 'ACKNOWLEDGEMENT' | 'MATURITY_INSTRUCTION'>('DISCLOSURES');
  const [tplKind, setTplKind] = useState<'FD' | 'RD' | 'ALL'>('FD');
  const [tplLang, setTplLang] = useState<'en' | 'ta' | 'hi' | 'te' | 'kn' | 'ml'>('en');
  const [tplTitle, setTplTitle] = useState('Standard Deposit Terms & Statutory Disclosures');
  const [tplClauses, setTplClauses] = useState('WP29-CLAUSE-D-10, WP29-CLAUSE-D-12');
  const [tplNotices, setTplNotices] = useState('Nidhi Rules 2014 Rule 12 statutory depositor notice; Rule 13(6) premature lock-in 3m & 0% < 6m');
  const [tplBody, setTplBody] = useState(
    '{{sandboxNotice}}\nCompany: {{companyLegalName}} · Member: {{memberName}} ({{memberNumber}})\nScheme: {{productCode}}:{{versionCode}} · Principal: INR {{principalAmount}} at {{annualRatePct}}% p.a. for {{tenureMonths}} months ({{openedOn}} to {{maturityDate}}).\nMaturity Payout Estimate: INR {{maturityPayout}} ({{calculationMethod}}). Lock-in: {{minLockInMonths}}m, No-interest < {{noInterestBeforeMonths}}m, Penalty reduction: {{penaltyRateReductionPct}}%.',
  );
  const [tplReviewNote, setTplReviewNote] = useState('');
  const [tplTranslator, setTplTranslator] = useState('');

  const [accTplId, setAccTplId] = useState(disclosures.templates[0]?.id ?? '');
  const [accMemberId, setAccMemberId] = useState(members[0]?.id ?? '');
  const [accPreview, setAccPreview] = useState<{ renderedText?: string; renderedDigest?: string } | null>(null);
  const [certAccountId, setCertAccountId] = useState(closure.accounts[0]?.id ?? '');
  const [certReason, setCertReason] = useState('');

  function openClosureDialog(nextMode: DialogMode, row?: ClosureRow) {
    setClosureDialogMode(nextMode);
    if (row) {
      setEditClosureId(nextMode === 'edit' ? row.id : '');
      setClsCode(row.policyCode);
      setClsKind(row.depositKind as 'FD' | 'RD');
      setClsFrom(row.effectiveFrom);
      setClsTo(row.effectiveTo);
      setClsLockIn(row.minLockInMonths);
      setClsNoInt(row.noInterestBeforeMonths);
      setClsPenalty(Number(row.penaltyRateReductionPct).toFixed(2));
      setClsNotes(row.workbookReferenceNotes ?? '');
      setClsChart(row.proposalChart);
      setDeathPolicy(row.deceasedClaimPolicy as DeathPolicy | null);
      setClsRateSchedule((row.elapsedRateSchedule as Array<{fromMonths:number;toMonths:number;annualRate:string}>).map(b => `${b.fromMonths}-${b.toMonths}:${b.annualRate}`).join(', '));
    } else {
      setEditClosureId('');
      setClsChart(null);
      setDeathPolicy(null);
      setClsCode('cls-fd-rule13-6');
      setClsKind('FD');
      setClsFrom(businessDateIso);
      setClsTo('2030-12-31');
      setClsLockIn(3);
      setClsNoInt(6);
      setClsPenalty('2.00');
      setClsRateSchedule('6-12:8.00, 13-36:9.00');
      setClsNotes('Workbook 2.55/5.10/7.65/8.25 values held as historical reference only; signed Rule 13(6) elapsed schedule applied.');
    }
    setClosureDialogOpen(true);
  }

  function openTplDialog(nextMode: DialogMode, row?: TemplateRow) {
    setTplDialogMode(nextMode);
    if (row) {
      setEditTplId(nextMode === 'edit' ? row.id : '');
      setTplCode(row.templateCode);
      setTplCategory(row.category as typeof tplCategory);
      setTplKind(row.depositKind as typeof tplKind);
      setTplLang(row.language as typeof tplLang);
      setTplTitle(row.title);
      setTplBody(row.bodyMarkdown);
      setTplTranslator(row.translationReviewedBy ?? '');
      const clauses = Array.isArray(row.regulatoryClauseRefs)
        ? (row.regulatoryClauseRefs as string[]).join(', ')
        : 'WP29-CLAUSE-D-10, WP29-CLAUSE-D-12';
      const notices = Array.isArray(row.requiredNotices)
        ? (row.requiredNotices as string[]).join('; ')
        : 'Nidhi Rules 2014 Rule 12 statutory depositor notice';
      setTplClauses(clauses);
      setTplNotices(notices);
    } else {
      setEditTplId('');
      setTplCode('disc-fd-std');
      setTplCategory('DISCLOSURES');
      setTplKind('FD');
      setTplLang('en');
      setTplTitle('Standard Deposit Terms & Statutory Disclosures');
      setTplClauses('WP29-CLAUSE-D-10, WP29-CLAUSE-D-12');
      setTplNotices('Nidhi Rules 2014 Rule 12 statutory depositor notice; Rule 13(6) premature lock-in 3m & 0% < 6m');
      setTplBody(
        '{{sandboxNotice}}\nCompany: {{companyLegalName}} · Member: {{memberName}} ({{memberNumber}})\nScheme: {{productCode}}:{{versionCode}} · Principal: INR {{principalAmount}} at {{annualRatePct}}% p.a. for {{tenureMonths}} months ({{openedOn}} to {{maturityDate}}).\nMaturity Payout Estimate: INR {{maturityPayout}} ({{calculationMethod}}). Lock-in: {{minLockInMonths}}m, No-interest < {{noInterestBeforeMonths}}m, Penalty reduction: {{penaltyRateReductionPct}}%.',
      );
      setTplTranslator('');
    }
    setTplDialogOpen(true);
  }

  const clsCols: DataColumn<ClosureRow>[] = [
    { key: 'code', label: copy.ph3PolicyCodeLabel, render: (c) => <strong>{c.policyCode} v{c.revisionNumber}</strong> },
    { key: 'kind', label: copy.dep.selectSchemeLabel, render: (c) => c.depositKind },
    { key: 'rules', label: copy.ph3ClosureRulesLabel, render: (c) => c.proposalChart ? `${copy.uiClosureModeClientCustom} · ${copy.uiV2IllustrationNotice}` : `Lock ${c.minLockInMonths}m · 0% <${c.noInterestBeforeMonths}m · -${Number(c.penaltyRateReductionPct).toFixed(2)}%` },
    { key: 'win', label: copy.customerPeriodFromLabel, render: (c) => `${c.effectiveFrom} -> ${c.effectiveTo}` },
    { key: 'st', label: copy.statusLabel, render: (c) => <StatusBadge status={c.status} /> },
    {
      key: 'act',
      label: copy.customerActionsCol,
      render: (c) => (
        <div className="ph1-action-row">
          {isMaker && !c.approvedAt && ['DRAFT', 'RETURNED'].includes(c.status) && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openClosureDialog('edit', c)}>
              {copy.uiEditAction}
            </button>
          )}
          {isMaker && (c.approvedAt || c.status === 'ACTIVE') && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openClosureDialog('revise', c)}>
              {copy.uiReviseAction}
            </button>
          )}
          {isChecker && !c.approvedAt && c.status === 'SUBMITTED' && c.makerId !== actor.userId && (
            <>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy || Boolean(c.proposalChart)}
                onClick={() =>
                  void postPhase3({
                    action: 'reviewClosurePolicy',
                    payload: {
                      closurePolicyId: c.id,
                      action: 'APPROVE',
                      businessDate: businessDateIso,
                      reason: clsReviewNote || 'Rule 13(6) closure boundaries verified',
                    },
                  })
                }
              >
                {copy.approveButton}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() =>
                  void postPhase3({
                    action: 'reviewClosurePolicy',
                    payload: {
                      closurePolicyId: c.id,
                      action: 'RETURN',
                      businessDate: businessDateIso,
                      reason: clsReviewNote || 'Returned for closure tier revision',
                    },
                  })
                }
              >
                {copy.ph1ReturnBtn}
              </button>
            </>
          )}
        </div>
      ),
    },
  ];

  const tplCols: DataColumn<TemplateRow>[] = [
    { key: 'code', label: copy.ph3TemplateCodeLabel, render: (t) => <strong>{t.templateCode} v{t.revisionNumber}</strong> },
    { key: 'cat', label: copy.ph3TemplateCategoryLabel, render: (t) => `${t.category} (${t.depositKind})` },
    { key: 'lang', label: copy.customerLanguage, render: (t) => t.language.toUpperCase() },
    { key: 'win', label: copy.customerPeriodFromLabel, render: (t) => `${t.effectiveFrom} -> ${t.effectiveTo}` },
    { key: 'st', label: copy.statusLabel, render: (t) => <StatusBadge status={t.status} /> },
    {
      key: 'act',
      label: copy.customerActionsCol,
      render: (t) => (
        <div className="ph1-action-row">
          {isMaker && !t.approvedAt && ['DRAFT', 'RETURNED'].includes(t.status) && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openTplDialog('edit', t)}>
              {copy.uiEditAction}
            </button>
          )}
          {isMaker && (t.approvedAt || t.status === 'ACTIVE') && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openTplDialog('revise', t)}>
              {copy.uiReviseAction}
            </button>
          )}
          {isChecker && !t.approvedAt && t.status === 'SUBMITTED' && t.makerId !== actor.userId && (
            <>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() =>
                  void postPhase3({
                    action: 'reviewDisclosureTemplate',
                    payload: {
                      templateId: t.id,
                      action: 'APPROVE',
                      businessDate: businessDateIso,
                      reason: tplReviewNote || 'Disclosures and required Rule 12 notices verified',
                    },
                  })
                }
              >
                {copy.approveButton}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() =>
                  void postPhase3({
                    action: 'reviewDisclosureTemplate',
                    payload: {
                      templateId: t.id,
                      action: 'RETURN',
                      businessDate: businessDateIso,
                      reason: tplReviewNote || 'Returned for legal notice correction',
                    },
                  })
                }
              >
                {copy.ph1ReturnBtn}
              </button>
            </>
          )}
        </div>
      ),
    },
  ];

  function handleSaveClosure(submitForReview: boolean) {
    if (!closureSchedule) return;
    void postPhase3(
      {
        action: submitForReview ? 'submitClosurePolicy' : 'saveClosurePolicyDraft',
        payload: {
          ...(editClosureId ? { id: editClosureId } : {}),
          policyCode: clsCode.trim(),
          depositKind: clsKind,
          effectiveFrom: clsFrom,
          effectiveTo: clsTo,
          sourceClauseRef: 'WP29-CLAUSE-D-10',
          monthConvention: 'EXACT_CALENDAR_MONTH',
          minLockInMonths: Number(clsLockIn),
          noInterestBeforeMonths: Number(clsNoInt),
          penaltyRateReductionPct: clsPenalty.trim(),
          elapsedRateSchedule: closureSchedule,
          ...(deathPolicy ? { deceasedClaimPolicy: deathPolicy } : {}),
          ...(clsChart ? { proposalChart: clsChart } : {}),
          priorInterestRecoveryMode: 'HOLD_FOR_REVIEW',
          workbookReferenceNotes: clsNotes.trim(),
        },
      },
      () => setClosureDialogOpen(false),
    );
  }

  function handleSaveTemplate(submitForReview: boolean) {
    void postPhase3(
      {
        action: submitForReview ? 'submitDisclosureTemplate' : 'saveDisclosureTemplateDraft',
        payload: {
          ...(editTplId ? { id: editTplId } : {}),
          templateCode: tplCode.trim(),
          category: tplCategory,
          depositKind: tplKind,
          language: tplLang,
          effectiveFrom: businessDateIso,
          effectiveTo: '2030-12-31',
          title: tplTitle.trim(),
          regulatoryClauseRefs: tplClauses.split(',').map((s) => s.trim()).filter(Boolean),
          requiredNotices: tplNotices.split(';').map((s) => s.trim()).filter(Boolean),
          bodyMarkdown: tplBody,
          ...(tplTranslator.trim() ? { translationReviewedBy: tplTranslator.trim() } : {}),
        },
      },
      () => setTplDialogOpen(false),
    );
  }

  if (mode === 'closure') {
    const closureTitle =
      closureDialogMode === 'edit'
        ? `${copy.uiEditAction} · ${copy.ph3TabClosure}`
        : closureDialogMode === 'revise'
          ? `${copy.uiReviseAction} · ${copy.ph3TabClosure}`
          : copy.ph3NewClosurePolicyBtn;

    return (
      <div className="nidhi-page-stack">
        <section className="card workspace-panel" data-testid="screen-p3-s11">
          <div className="ph1-card-head">
            <h3><span className="sr-only">P3-S11 </span>{copy.ph3ClosureCatalogueTitle}</h3>
            {isMaker && (
              <ActionButton
                type="button"
                variant="primary-pill"
                size="sm"
                icon="add"
                disabled={busy}
                testId="open-closure-dialog-btn"
                onClick={() => openClosureDialog('new')}
              >
                {copy.ph3NewClosurePolicyBtn}
              </ActionButton>
            )}
          </div>
          <div className="nidhi-table-scroll">
            <DataTable copy={copy} columns={clsCols} rows={closure.policies} rowKey={(r) => r.id} emptyTitle={copy.noPolicyVersions} emptyDescription={copy.ph3ClosureEditorTitle} />
          </div>
        </section>

        <section className="card workspace-panel" data-testid="screen-p3-s13">
          <h3><span className="sr-only">P3-S13 </span>{copy.ph3ClosureSimTitle}</h3>
          <form
            className="workspace-form-grid"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (!simClsId) return;
              void postPhase3(
                {
                  action: 'simulateClosureCalculation',
                  payload: {
                    closurePolicyId: simClsId,
                    openedOn: simOpenedOn,
                    closureDate: simCloseDate,
                    receivedPrincipal: simReceived.trim(),
                    interestAlreadyPaid: simPaidAlready.trim(),
                    isDeceasedClaim: simDeceased,
                    claimantVerified: simDeceased,
                  },
                },
                (res) => setSimClsOut((res as Record<string, unknown>) ?? null),
              );
            }}
          >
            <label className="workspace-field"><span>{copy.ph3PolicyCodeLabel}</span><select className="form-control" value={simClsId} onChange={(e) => setSimClsId(e.target.value)}>{closure.policies.map((c) => <option key={c.id} value={c.id}>{c.policyCode} ({c.depositKind})</option>)}</select></label>
            <label className="workspace-field"><span>Opened Date</span><input type="date" className="form-control" value={simOpenedOn} onChange={(e) => setSimOpenedOn(e.target.value)} /></label>
            <label className="workspace-field"><span>Closure Date</span><input type="date" className="form-control" value={simCloseDate} onChange={(e) => setSimCloseDate(e.target.value)} /></label>
            <label className="workspace-field"><span>Received Principal</span><input className="form-control" value={simReceived} onChange={(e) => setSimReceived(e.target.value)} /></label>
            <label className="workspace-field"><span>Interest Already Paid</span><input className="form-control" value={simPaidAlready} onChange={(e) => setSimPaidAlready(e.target.value)} /></label>
            <label className="workspace-field"><span>Deceased Claim Exception</span><select className="form-control" value={simDeceased ? 'YES' : 'NO'} onChange={(e) => setSimDeceased(e.target.value === 'YES')}><option value="NO">Ordinary Premature Closure</option><option value="YES">Verified Death Claim Exception</option></select></label>
            <div className="workspace-form-actions"><button type="submit" className="btn btn-primary" disabled={busy || !simClsId}>{copy.ph3RunSimBtn}</button></div>
          </form>
          {isChecker && (
            <label className="workspace-field nidhi-section-gap-top">
              <span>{copy.ph3ReviewNotesLabel}</span>
              <input className="form-control" value={clsReviewNote} onChange={(e) => setClsReviewNote(e.target.value)} />
            </label>
          )}
          {simClsOut && <pre className="ph1-code-pre nidhi-section-gap-top">{JSON.stringify(simClsOut, null, 2)}</pre>}
        </section>

        <section className="card workspace-panel" data-testid="screen-p3-s14">
          <div className="ph1-card-head">
            <h3><span className="sr-only">P3-S14 </span>{copy.ph3ClosureHandoffTitle}</h3>
            <Link href={appendScope(NIDHI_CUSTOMER_DEPOSITS_PATH, scopeQuery, { tab: 'maturities' })} className="btn btn-secondary btn-sm">
              Open Deposit Maturity &amp; Closure &rarr;
            </Link>
          </div>
          <p className="muted">Active Liens: {closure.activeLiens.length} · Accounts: {closure.accounts.length} · Settlements: {closure.settlements.length}</p>
        </section>

        <ModalDialog
          open={closureDialogOpen}
          onClose={() => setClosureDialogOpen(false)}
          variant="standard"
          size="lg"
          icon="event_busy"
          title={closureTitle}
          subtitle={copy.ph3ClosureEditorTitle}
          closeLabel={copy.uiCancelBtn}
          footer={(
            <div className="nidhi-setup-wizard-nav">
              <ActionButton type="button" variant="ghost" size="sm" onClick={() => setClosureDialogOpen(false)}>
                {copy.uiCancelBtn}
              </ActionButton>
              <ActionButton type="button" variant="outline-pill" size="sm" disabled={busy || !closureSchedule} onClick={() => handleSaveClosure(false)}>
                {copy.ph1SaveDraftBtn}
              </ActionButton>
              <ActionButton type="button" variant="primary-pill" size="sm" icon="send" disabled={busy || !closureSchedule} testId="submit-closure-policy-btn" onClick={() => handleSaveClosure(true)}>
                {copy.customerEvidenceSubmit}
              </ActionButton>
            </div>
          )}
        >
          <div className="nidhi-compact-form-grid nidhi-compact-form-grid--2" data-testid="screen-p3-s12">
            <label className="workspace-field"><span>{copy.ph3PolicyCodeLabel}</span><input className="form-control" value={clsCode} onChange={(e) => setClsCode(e.target.value)} /></label>
            <label className="workspace-field"><span>{copy.dep.selectSchemeLabel}</span><select className="form-control" value={clsKind} onChange={(e) => setClsKind(e.target.value as 'FD' | 'RD')}><option value="FD">FD</option><option value="RD">RD</option></select></label>
            <label className="workspace-field"><span>{copy.customerPeriodFromLabel}</span><input type="date" className="form-control" value={clsFrom} onChange={(e) => setClsFrom(e.target.value)} /></label>
            <label className="workspace-field"><span>{copy.customerPeriodToLabel}</span><input type="date" className="form-control" value={clsTo} onChange={(e) => setClsTo(e.target.value)} /></label>
            <label className="workspace-field"><span>Min Lock-in (Months &ge; 3)</span><input type="number" className="form-control" value={clsLockIn} onChange={(e) => setClsLockIn(Number(e.target.value))} /></label>
            <label className="workspace-field"><span>0% Interest Window (Months &ge; 6)</span><input type="number" className="form-control" value={clsNoInt} onChange={(e) => setClsNoInt(Number(e.target.value))} /></label>
            <label className="workspace-field"><span>Penalty Reduction (% p.a. &ge; 2)</span><input className="form-control" value={clsPenalty} onChange={(e) => setClsPenalty(e.target.value)} /></label>
            <label className="workspace-field"><span>Elapsed Rate Schedule (m-m:rate)</span><input className="form-control" value={clsRateSchedule} onChange={(e) => setClsRateSchedule(e.target.value)} /></label>
            {(() => {
              const conflictCheck = detectClosureStatutoryConflicts({
                minLockInMonths: clsLockIn,
                noInterestBeforeMonths: clsNoInt,
                penaltyRateReductionPct: clsPenalty,
                customSlabs: clsChart?.rows.map((r) => ({ fromMonths: r.fromMonths, toMonths: r.toMonths, ratePct: r.ratePct })),
              });
              if (!conflictCheck.hasConflict) return null;
              return (
                <div className="workspace-field workspace-field--full">
                  <InlineNotice
                    tone="warning"
                    message={`${copy.govStatutoryConflictWarning} (${conflictCheck.conflicts.map((c) => c.ruleCode).join(', ')})`}
                  />
                  <div className="ph1-action-row">
                    <Link
                      href={appendScope(NIDHI_CUSTOMER_COMPLIANCE_PATH, scopeQuery, { tab: 'statutoryOverrides' })}
                      className="btn btn-secondary btn-sm"
                    >
                      {copy.govInitiateOverrideBtn}
                    </Link>
                  </div>
                </div>
              );
            })()}
            <label className="workspace-field nidhi-field-span-all">
              <span>{copy.uiV2DeathElapsedRate}</span>
              <input type="checkbox" checked={deathPolicy?.defaultInterestBasis === 'ELAPSED_RATE_NO_PENALTY'}
                onChange={event => setDeathPolicy(event.target.checked ? {
                  exemptFromLockIn: true, requireDeathCertificate: true, requireMatchedClaimant: true,
                  defaultInterestBasis: 'ELAPSED_RATE_NO_PENALTY',
                } : null)} />
            </label>
            <div className="workspace-field nidhi-field-span-all">
              <label><input type="checkbox" checked={Boolean(clsChart)} disabled={Boolean(editClosureId && clsChart)} onChange={e => setClsChart(e.target.checked ? chartPreset() : null)} /> {copy.uiClosureModeClientCustom}</label>
            </div>
            {clsChart && <>
              <p className="muted nidhi-field-span-all">{copy.uiV2IllustrationNotice}</p>
              <label className="workspace-field"><span>{copy.uiSourceLabel}</span><input className="form-control" value={clsChart.sourceLabel} onChange={e => setClsChart({...clsChart, sourceLabel:e.target.value})} /></label>
              <label className="workspace-field"><span>{copy.uiSourceRate}</span><input className="form-control" value={clsChart.sourceRatePct} onChange={e => setClsChart({...clsChart, sourceRatePct:e.target.value})} /></label>
              <label className="workspace-field"><span>{copy.uiRateInterpretation}</span><select className="form-control" value={clsChart.rateInterpretation} onChange={e => setClsChart({...clsChart,rateInterpretation:e.target.value as ClosureChartDraft['rateInterpretation']})}><option value="PENDING_CLIENT_CONFIRMATION">{copy.uiPendingConfirmation}</option><option value="NOMINAL_ANNUAL_PCT">{copy.dep.annualRateShort}</option></select></label>
              <label className="workspace-field"><span>{copy.uiSlabInterpretation}</span><select className="form-control" value={clsChart.slabMode} onChange={e => setClsChart({...clsChart,slabMode:e.target.value as ClosureChartDraft['slabMode']})}><option value="PENDING_CLIENT_CONFIRMATION">{copy.uiPendingConfirmation}</option><option value="FINAL_ANNUAL_RATE">{copy.uiFinalAnnualRate}</option></select></label>
              <label className="workspace-field"><span>{copy.uiBoundaryConvention}</span><select className="form-control" value={clsChart.boundaryConvention} onChange={e => setClsChart({...clsChart,boundaryConvention:e.target.value as ClosureChartDraft['boundaryConvention']})}><option value="PENDING_CLIENT_CONFIRMATION">{copy.uiPendingConfirmation}</option><option value="LOWER_INCLUSIVE_UPPER_EXCLUSIVE">{copy.uiLowerInclusive}</option></select></label>
              <div className="workspace-field nidhi-field-span-all nidhi-table-scroll"><table className="table"><thead><tr><th>{copy.uiSourceLabel}</th><th>{copy.dep.minMonthsShort}</th><th>{copy.dep.maxMonthsShort}</th><th>{copy.dep.annualRateShort}</th><th /></tr></thead><tbody>{clsChart.rows.map((row, i) => <tr key={i}>
                <td><input aria-label={copy.uiSourceLabel} className="form-control" value={row.sourceLabel} onChange={e => setClsChart({...clsChart, rows:clsChart.rows.map((r,j) => i===j ? {...r,sourceLabel:e.target.value} : r)})}/></td>
                <td><input aria-label={copy.dep.minMonthsShort} type="number" className="form-control" value={row.fromMonths} onChange={e => setClsChart({...clsChart,rows:clsChart.rows.map((r,j) => i===j ? {...r,fromMonths:Number(e.target.value)} : r)})}/></td>
                <td><input aria-label={copy.dep.maxMonthsShort} type="number" className="form-control" value={row.toMonths} onChange={e => setClsChart({...clsChart,rows:clsChart.rows.map((r,j) => i===j ? {...r,toMonths:Number(e.target.value)} : r)})}/></td>
                <td><input aria-label={copy.dep.annualRateShort} className="form-control" value={row.ratePct} onChange={e => setClsChart({...clsChart,rows:clsChart.rows.map((r,j) => i===j ? {...r,ratePct:e.target.value} : r)})}/></td>
                <td><button type="button" className="btn btn-secondary btn-sm" disabled={clsChart.rows.length===1} onClick={() => setClsChart({...clsChart,rows:clsChart.rows.filter((_,j) => i!==j)})}>{copy.dep.removeBandBtn}</button></td>
              </tr>)}</tbody></table><button type="button" className="btn btn-secondary btn-sm" onClick={() => setClsChart({...clsChart,rows:[...clsChart.rows,{sourceLabel:'',fromMonths:0,toMonths:1,ratePct:'0.00'}]})}>{copy.dep.addBandBtn}</button></div>
            </>}
            <label className="workspace-field nidhi-field-span-all"><span>Workbook Comparison Note</span><input className="form-control" value={clsNotes} onChange={(e) => setClsNotes(e.target.value)} /></label>
          </div>
        </ModalDialog>
      </div>
    );
  }

  // mode === 'disclosures'
  const tplTitleText =
    tplDialogMode === 'edit'
      ? `${copy.uiEditAction} · ${copy.ph3TabDisclosures}`
      : tplDialogMode === 'revise'
        ? `${copy.uiReviseAction} · ${copy.ph3TabDisclosures}`
        : copy.ph3NewDisclosureTplBtn;

  return (
    <div className="nidhi-page-stack">
      <section className="card workspace-panel" data-testid="screen-p3-s15">
        <div className="ph1-card-head">
          <h3><span className="sr-only">P3-S15 </span>{copy.ph3DocLibraryTitle}</h3>
          {isMaker && (
            <ActionButton
              type="button"
              variant="primary-pill"
              size="sm"
              icon="add"
              disabled={busy}
              testId="open-tpl-dialog-btn"
              onClick={() => openTplDialog('new')}
            >
              {copy.ph3NewDisclosureTplBtn}
            </ActionButton>
          )}
        </div>
        <div className="nidhi-table-scroll">
          <DataTable copy={copy} columns={tplCols} rows={disclosures.templates} rowKey={(r) => r.id} emptyTitle={copy.noPolicyVersions} emptyDescription={copy.ph3DocEditorTitle} />
        </div>
        {isChecker && (
          <label className="workspace-field nidhi-section-gap-top">
            <span>{copy.ph3ReviewNotesLabel}</span>
            <input className="form-control" value={tplReviewNote} onChange={(e) => setTplReviewNote(e.target.value)} />
          </label>
        )}
      </section>

      <section className="card workspace-panel" data-testid="screen-p3-s17">
        <h3><span className="sr-only">P3-S17 </span>{copy.ph3AcceptanceEvidenceTitle}</h3>
        <div className="workspace-form-grid">
          <label className="workspace-field"><span>Template Revision</span><select className="form-control" value={accTplId} onChange={(e) => setAccTplId(e.target.value)}>{disclosures.templates.map((t) => <option key={t.id} value={t.id}>{t.templateCode} v{t.revisionNumber} ({t.language})</option>)}</select></label>
          <label className="workspace-field"><span>{copy.members}</span><select className="form-control" value={accMemberId} onChange={(e) => setAccMemberId(e.target.value)}>{members.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.memberNumber})</option>)}</select></label>
          <div className="workspace-form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || !accTplId || !accMemberId}
              onClick={() =>
                void postPhase3(
                  {
                    action: 'previewDisclosureTemplate',
                    payload: {
                      templateRevisionId: accTplId,
                      applicationKey: 'preview-demo-01',
                      memberProfileId: accMemberId,
                      quoteHash: '0'.repeat(64),
                      language: 'en',
                      fallbackConfirmed: true,
                    },
                  },
                  (res) => setAccPreview((res as { renderedText?: string; renderedDigest?: string }) ?? null),
                )
              }
            >
              Preview Synthetic Render
            </button>
          </div>
        </div>
        {accPreview?.renderedText && <pre className="ph1-code-pre nidhi-section-gap-top">{accPreview.renderedText}</pre>}
      </section>

      <section className="card workspace-panel" data-testid="screen-p3-s18">
        <h3><span className="sr-only">P3-S18 </span>{copy.ph3IssuedArchiveTitle}</h3>
        {closure.accounts.length > 0 && (
          <div className="workspace-form-grid">
            <label className="workspace-field"><span>Deposit Account</span><select className="form-control" value={certAccountId} onChange={(e) => setCertAccountId(e.target.value)}>{closure.accounts.map((a) => <option key={a.id} value={a.id}>{a.accountNumber} ({a.kind} · {a.status})</option>)}</select></label>
            <label className="workspace-field"><span>Amendment / Cancellation Reason</span><input className="form-control" value={certReason} onChange={(e) => setCertReason(e.target.value)} /></label>
            <div className="workspace-form-actions">
              {isMaker && <button type="button" className="btn btn-secondary" disabled={busy || !certAccountId} onClick={() => void postPhase3({ action: 'manageCertificate', payload: { accountId: certAccountId, mode: 'ISSUE' } })}>Issue Certificate</button>}
              {isChecker && <button type="button" className="btn btn-secondary" disabled={busy || !certAccountId || !certReason.trim()} onClick={() => void postPhase3({ action: 'manageCertificate', payload: { accountId: certAccountId, mode: 'CANCEL', amendmentReason: certReason.trim() } })}>Cancel Certificate</button>}
            </div>
          </div>
        )}
        <p className="muted">Issued Certificates / Passbooks: {disclosures.certificates.length} · Accepted Disclosures: {disclosures.acceptances.length}</p>
      </section>

      <ModalDialog
        open={tplDialogOpen}
        onClose={() => setTplDialogOpen(false)}
        variant="standard"
        size="lg"
        icon="description"
        title={tplTitleText}
        subtitle={copy.ph3DocEditorTitle}
        closeLabel={copy.uiCancelBtn}
        footer={(
          <div className="nidhi-setup-wizard-nav">
            <ActionButton type="button" variant="ghost" size="sm" onClick={() => setTplDialogOpen(false)}>
              {copy.uiCancelBtn}
            </ActionButton>
            <ActionButton type="button" variant="outline-pill" size="sm" disabled={busy} onClick={() => handleSaveTemplate(false)}>
              {copy.ph1SaveDraftBtn}
            </ActionButton>
            <ActionButton type="button" variant="primary-pill" size="sm" icon="send" disabled={busy} testId="submit-disclosure-tpl-btn" onClick={() => handleSaveTemplate(true)}>
              {copy.customerEvidenceSubmit}
            </ActionButton>
          </div>
        )}
      >
        <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3" data-testid="screen-p3-s16">
          <label className="workspace-field"><span>{copy.ph3TemplateCodeLabel}</span><input className="form-control" value={tplCode} onChange={(e) => setTplCode(e.target.value)} /></label>
          <label className="workspace-field"><span>{copy.ph3TemplateCategoryLabel}</span>
            <select className="form-control" value={tplCategory} onChange={(e) => setTplCategory(e.target.value as typeof tplCategory)}>
              <option value="APPLICATION">APPLICATION</option>
              <option value="TERMS">TERMS</option>
              <option value="DISCLOSURES">DISCLOSURES</option>
              <option value="RECEIPT">RECEIPT</option>
              <option value="CERTIFICATE">CERTIFICATE</option>
              <option value="PASSBOOK">PASSBOOK</option>
              <option value="ACKNOWLEDGEMENT">ACKNOWLEDGEMENT</option>
              <option value="MATURITY_INSTRUCTION">MATURITY_INSTRUCTION</option>
            </select>
          </label>
          <label className="workspace-field"><span>{copy.dep.selectSchemeLabel}</span><select className="form-control" value={tplKind} onChange={(e) => setTplKind(e.target.value as 'FD' | 'RD' | 'ALL')}><option value="FD">FD</option><option value="RD">RD</option><option value="ALL">ALL</option></select></label>
          <label className="workspace-field"><span>{copy.customerLanguage}</span><select className="form-control" value={tplLang} onChange={(e) => setTplLang(e.target.value as typeof tplLang)}><option value="en">EN</option><option value="ta">TA</option><option value="hi">HI</option><option value="te">TE</option><option value="kn">KN</option><option value="ml">ML</option></select></label>
          <label className="workspace-field"><span>Title</span><input className="form-control" value={tplTitle} onChange={(e) => setTplTitle(e.target.value)} /></label>
          <label className="workspace-field"><span>Translator / Reviewer (Non-EN)</span><input className="form-control" value={tplTranslator} onChange={(e) => setTplTranslator(e.target.value)} placeholder="CS-LOC-REV-01" /></label>
          <label className="workspace-field nidhi-field-span-all"><span>Clause References (comma-separated)</span><input className="form-control" value={tplClauses} onChange={(e) => setTplClauses(e.target.value)} /></label>
          <label className="workspace-field nidhi-field-span-all"><span>Required Statutory Notices (;-separated)</span><input className="form-control" value={tplNotices} onChange={(e) => setTplNotices(e.target.value)} /></label>
          <label className="workspace-field nidhi-field-span-all"><span>Sanitized Body &amp; Merge Tokens</span><textarea className="form-control" rows={4} value={tplBody} onChange={(e) => setTplBody(e.target.value)} /></label>
        </div>
      </ModalDialog>
    </div>
  );
}
