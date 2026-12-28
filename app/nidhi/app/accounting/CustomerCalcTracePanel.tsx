'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState, type FormEvent } from 'react';
import { ActionButton, DataTable } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';

export default function CustomerCalcTracePanel({
  copy,
  businessDate,
  busy,
  send,
}: {
  copy: typeof en.nidhi;
  businessDate: string;
  busy: boolean;
  send: (payload: Record<string, unknown>, message?: string, preview?: (value: unknown) => void) => Promise<void>;
}) {
  const displayFormat = useWorkspaceFormats();
  const [traceKind, setTraceKind] = useState<'LOAN_REDUCING_BALANCE' | 'DEPOSIT' | 'WITHHOLDING_TDS'>('LOAN_REDUCING_BALANCE');
  const [traceResult, setTraceResult] = useState<Record<string, unknown> | null>(null);

  function handleRunTrace(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    if (traceKind === 'LOAN_REDUCING_BALANCE') {
      void send(
        {
          command: 'previewCalculationTrace',
          traceKind,
          principal: String(fd.get('principal') ?? '').trim(),
          annualRatePct: Number(fd.get('annualRatePct') ?? 0),
          tenureMonths: Number(fd.get('tenureMonths') ?? 0),
          startDate: String(fd.get('startDate') ?? businessDate),
        },
        undefined,
        (val) => setTraceResult((val as Record<string, unknown>) ?? null),
      );
      return;
    }

    if (traceKind === 'DEPOSIT') {
      void send(
        {
          command: 'previewCalculationTrace',
          traceKind,
          openedOn: String(fd.get('openedOn') ?? businessDate),
          tenureMonths: Number(fd.get('tenureMonths') ?? 0),
          amount: String(fd.get('amount') ?? '').trim(),
          annualRate: String(fd.get('annualRate') ?? '').trim(),
          calculation: String(fd.get('calculation') ?? 'COMPOUND_QUARTERLY_ACTUAL_365'),
        },
        undefined,
        (val) => setTraceResult((val as Record<string, unknown>) ?? null),
      );
      return;
    }

    void send(
      {
        command: 'previewCalculationTrace',
        traceKind,
        grossAmount: String(fd.get('grossAmount') ?? '').trim(),
        priorGross: String(fd.get('priorGross') ?? '0.00').trim() || '0.00',
        priorTax: '0.00',
        thresholdAmount: String(fd.get('thresholdAmount') ?? '').trim(),
        ratePct: String(fd.get('ratePct') ?? '').trim(),
        missingPanRatePct: String(fd.get('missingPanRatePct') ?? '').trim(),
        hasValidPan: fd.get('hasValidPan') === 'on',
        declaration15G15HVerified: fd.get('decl15gh') === 'on',
      },
      undefined,
      (val) => setTraceResult((val as Record<string, unknown>) ?? null),
    );
  }

  function traceKindLabel(kind: string): string {
    switch (kind) {
      case 'LOAN_REDUCING_BALANCE': return copy.calcTraceLoanOption;
      case 'DEPOSIT': return copy.calcTraceDepositOption;
      case 'WITHHOLDING_TDS': return copy.calcTraceTdsOption;
      default: return kind;
    }
  }

  const steps = Array.isArray(traceResult?.steps)
    ? (traceResult.steps as Array<Record<string, unknown>>)
    : [];

  return (
    <section className="card workspace-panel" aria-labelledby="customer-calc-trace-title">
      <div className="card-header">
        <div>
          <h2 id="customer-calc-trace-title">{copy.customerCalcTraceTitle}</h2>
          <p className="workspace-muted">{copy.customerPendingCaSignoff}</p>
        </div>
      </div>

      <form className="nidhi-compact-form-grid nidhi-compact-form-grid--2" onSubmit={handleRunTrace}>
        <label className="workspace-field nidhi-field-span-all">
          <span>{copy.customerTraceKindLabel}</span>
          <select
            className="form-control"
            value={traceKind}
            onChange={(e) => {
              setTraceKind(e.target.value as typeof traceKind);
              setTraceResult(null);
            }}
          >
            <option value="LOAN_REDUCING_BALANCE">{copy.calcTraceLoanOption}</option>
            <option value="DEPOSIT">{copy.calcTraceDepositOption}</option>
            <option value="WITHHOLDING_TDS">{copy.calcTraceTdsOption}</option>
          </select>
        </label>

        {traceKind === 'LOAN_REDUCING_BALANCE' && (
          <>
            <label className="workspace-field">
              <span>{copy.requestedPrincipal}</span>
              <input name="principal" className="form-control" inputMode="decimal" required />
            </label>
            <label className="workspace-field">
              <span>{copy.annualRatePct}</span>
              <input name="annualRatePct" type="number" step="0.01" min="0" max="50" className="form-control" required />
            </label>
            <label className="workspace-field">
              <span>{copy.tenureMonths}</span>
              <input name="tenureMonths" type="number" min={1} max={120} className="form-control" required />
            </label>
            <label className="workspace-field">
              <span>{copy.opsValueDate}</span>
              <input name="startDate" type="date" className="form-control" defaultValue={businessDate} required />
            </label>
          </>
        )}

        {traceKind === 'DEPOSIT' && (
          <>
            <label className="workspace-field">
              <span>{copy.requestedPrincipal}</span>
              <input name="amount" className="form-control" inputMode="decimal" required />
            </label>
            <label className="workspace-field">
              <span>{copy.annualRatePct}</span>
              <input name="annualRate" className="form-control" inputMode="decimal" required />
            </label>
            <label className="workspace-field">
              <span>{copy.tenureMonths}</span>
              <input name="tenureMonths" type="number" min={1} max={120} className="form-control" required />
            </label>
            <label className="workspace-field">
              <span>{copy.opsValueDate}</span>
              <input name="openedOn" type="date" className="form-control" defaultValue={businessDate} required />
            </label>
            <label className="workspace-field nidhi-field-span-all">
              <span>{copy.customerTraceKindLabel}</span>
              <select name="calculation" className="form-control" defaultValue="COMPOUND_QUARTERLY_ACTUAL_365">
                <option value="COMPOUND_QUARTERLY_ACTUAL_365">{copy.calcModeCompoundQuarterly}</option>
                <option value="SIMPLE_ACTUAL_365">{copy.calcModeSimpleActual365}</option>
                <option value="SIMPLE_EQUAL_MONTHS">{copy.calcModeSimpleEqualMonths}</option>
              </select>
            </label>
          </>
        )}

        {traceKind === 'WITHHOLDING_TDS' && (
          <>
            <label className="workspace-field">
              <span>{copy.quoteTotalDue}</span>
              <input name="grossAmount" className="form-control" inputMode="decimal" required />
            </label>
            <label className="workspace-field">
              <span>{copy.customerWithholdingThreshold}</span>
              <input name="thresholdAmount" className="form-control" inputMode="decimal" required />
            </label>
            <label className="workspace-field">
              <span>{copy.customerWithholdingRate}</span>
              <input name="ratePct" className="form-control" inputMode="decimal" required />
            </label>
            <label className="workspace-field">
              <span>{copy.customerWithholdingMissingPanRate}</span>
              <input name="missingPanRatePct" className="form-control" inputMode="decimal" required />
            </label>
            <label className="nidhi-modal-check-inline">
              <input name="hasValidPan" type="checkbox" defaultChecked />
              <span>{copy.calcHasValidPanLabel}</span>
            </label>
            <label className="nidhi-modal-check-inline">
              <input name="decl15gh" type="checkbox" />
              <span>{copy.calcDecl15ghLabel}</span>
            </label>
          </>
        )}

        <div className="nidhi-field-span-all">
          <ActionButton type="submit" variant="primary-pill" size="sm" icon="calculate" disabled={busy}>
            {copy.customerRunTraceBtn}
          </ActionButton>
        </div>
      </form>

      {traceResult && (
        <div className="workspace-subtable">
          <dl className="workspace-kv-list">
            <div><dt>{copy.customerTraceKindLabel}</dt><dd>{traceKindLabel(String(traceResult.kind ?? '-'))}</dd></div>
            <div><dt>{copy.customerTraceHashLabel}</dt><dd><code className="nidhi-hash-block">{String(traceResult.traceHash ?? '-')}</code></dd></div>
            {typeof traceResult.totalPayable === 'string' && (
              <div><dt>{copy.quoteTotalPayable}</dt><dd>{displayFormat.value(traceResult.totalPayable)}</dd></div>
            )}
            {typeof traceResult.grossInterest === 'string' && (
              <div><dt>{copy.quoteInterestDue}</dt><dd>{displayFormat.value(traceResult.grossInterest)}</dd></div>
            )}
            {typeof traceResult.netAmount === 'string' && (
              <div><dt>{copy.netPayable}</dt><dd>{displayFormat.value(traceResult.netAmount)}</dd></div>
            )}
          </dl>
          {steps.length > 0 && (
            <div className="nidhi-acc-section-gap">
              <DataTable
                copy={copy}
                rows={steps}
                rowKey={(s) => `${String(s.stepNo ?? s.instalmentNo ?? '')}-${String(s.toDate ?? s.dueDate ?? '')}`}
                caption={copy.customerCalcTraceTitle}
                pageSize={24}
                columns={[
                  { key: 'num', label: '#', render: (s) => String(s.stepNo ?? s.instalmentNo ?? '-') },
                  { key: 'date', label: copy.opsValueDate, render: (s) => String(s.toDate ?? s.dueDate ?? '-') },
                  { key: 'open', label: copy.quoteOpeningPrincipal, align: 'right', render: (s) => String(s.principalBase ?? s.openingPrincipal ?? '-') },
                  { key: 'int', label: copy.quoteInterestDue, align: 'right', render: (s) => String(s.periodInterest ?? s.interestComponent ?? '-') },
                  { key: 'total', label: copy.quoteTotalDue, align: 'right', render: (s) => String(s.cumulativeInterest ?? s.totalDue ?? '-') },
                ]}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
