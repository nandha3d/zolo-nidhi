'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import { useState } from 'react';
import { StatusBadge } from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_FINANCE_API_PATH } from '@/lib/nidhi/edition';
import CustomerAccrualCorrections from './CustomerAccrualCorrections';
import {
  type DepositCommandRunner,
  type DepositCopy,
  type DepositsWorkspaceData,
} from './depositTypes';

export default function DepositInterestPayoutPanel({
  copy,
  language,
  activeBranchId,
  businessDate,
  reviewerRole,
  data,
  busy,
  runCommand,
}: {
  copy: DepositCopy;
  language: string;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: DepositsWorkspaceData;
  busy: boolean;
  runCommand: DepositCommandRunner;
}) {
  const displayFormat = useWorkspaceFormats();
  const { amount: formatDepositInr } = useWorkspaceFormats();
  const d = copy.dep;
  const [accrualThrough, setAccrualThrough] = useState(businessDate);
  const [accrualResult, setAccrualResult] = useState<Record<string, unknown> | null>(null);
  const [cutoffDate, setCutoffDate] = useState(businessDate);
  const [payoutPreview, setPayoutPreview] = useState<Record<string, unknown> | null>(null);
  const [financeBusy, setFinanceBusy] = useState(false);
  const [financeError, setFinanceError] = useState<string | null>(null);
  const [selectedDebitLineId, setSelectedDebitLineId] = useState(
    data.bankLines.find((l) => l.direction === 'DEBIT')?.id ?? '',
  );

  const debitLines = data.bankLines.filter((l) => l.direction === 'DEBIT');

  async function callFinance(payload: Record<string, unknown>) {
    setFinanceBusy(true);
    setFinanceError(null);
    try {
      const res = await fetch(NIDHI_CUSTOMER_FINANCE_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || copy.readError);
      return (json?.data as Record<string, unknown>) ?? null;
    } catch (err) {
      setFinanceError(err instanceof Error ? err.message : copy.readError);
      return null;
    } finally {
      setFinanceBusy(false);
    }
  }

  return (
    <div className="workspace-stack">
      {/* Daily Accrual Batch (D-S14) */}
      <div className="dep-card">
        <div className="dep-cardhead">
          <h2>{d.accrualBatchTitle}</h2>
          <span className="workspace-cell-secondary">{businessDate}</span>
        </div>
        <div className="workspace-form-grid">
          <label className="workspace-field">
            <span>{copy.opsValueDate}</span>
            <input type="date" className="form-control" value={accrualThrough} onChange={(e) => setAccrualThrough(e.target.value)} />
          </label>
          <div className="workspace-form-actions">
            {reviewerRole === 'checker' && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={async () => {
                    const res = await runCommand({ command: 'runDepositAccrualBatch', through: accrualThrough, dryRun: true }, { silent: true });
                    if (res) setAccrualResult(res);
                  }}
                >
                  {d.accrualDryRunBtn}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={async () => {
                    const res = await runCommand({ command: 'runDepositAccrualBatch', through: accrualThrough, dryRun: false }, { successMessage: d.approvalRecordedBadge });
                    if (res) setAccrualResult(res);
                  }}
                >
                  {d.accrualRunBtn}
                </button>
              </>
            )}
          </div>
        </div>
        {accrualResult && (
          <dl className="nidhi-kpi-grid-4">
            <div className="nidhi-kpi-tile"><dt>{copy.uiCheckedLabel}</dt><dd>{String(accrualResult.totalActiveChecked ?? 0)}</dd></div>
            <div className="nidhi-kpi-tile"><dt>{copy.uiPostedLabel}</dt><dd>{Array.isArray(accrualResult.posted) ? accrualResult.posted.length : 0}</dd></div>
            <div className="nidhi-kpi-tile"><dt>{copy.uiQuotedLabel}</dt><dd>{Array.isArray(accrualResult.quoted) ? accrualResult.quoted.length : 0}</dd></div>
            <div className="nidhi-kpi-tile"><dt>{copy.uiTotalRowsLabel}</dt><dd>{formatDepositInr(String(accrualResult.reconciledTotalAmount ?? '0.00'))}</dd></div>
          </dl>
        )}
      </div>

      {/* Periodic Interest Payouts */}
      <div className="dep-card">
        <div className="dep-cardhead">
          <h2>{d.periodicPayoutsTitle}</h2>
          <span className="workspace-cell-secondary">{data.payoutBatches.length} batches</span>
        </div>
        {financeError && (
          <div className="dep-callout dep-callout--danger"><span>{financeError}</span></div>
        )}
        <div className="workspace-form-grid">
          <label className="workspace-field"><span>{copy.opsValueDate}</span>
            <input type="date" className="form-control" value={cutoffDate} onChange={(e) => setCutoffDate(e.target.value)} /></label>
          <div className="workspace-form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={financeBusy}
              onClick={async () => {
                const res = await callFinance({ command: 'previewPeriodicPayouts', businessDate, cutoffDate });
                if (res) setPayoutPreview(res);
              }}
            >
              {d.previewPayoutsBtn}
            </button>
            {reviewerRole === 'maker' && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={financeBusy}
                onClick={() => void callFinance({
                  command: 'createPayoutBatch',
                  batch: {
                    batchKey: `pout-${Date.now().toString(36)}`,
                    businessDate,
                    cutoffDate,
                    obligationIds: [],
                  },
                })}
              >
                {d.createPayoutBatchBtn}
              </button>
            )}
          </div>
        </div>

        {payoutPreview && (
          <dl className="nidhi-kpi-grid-4">
            {Object.entries(payoutPreview)
              .filter(([, value]) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
              .slice(0, 8)
              .map(([key, value]) => (
                <div key={key} className="nidhi-kpi-tile">
                  <dt>{key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())}</dt>
                  <dd>{String(value)}</dd>
                </div>
              ))}
          </dl>
        )}

        {debitLines.length > 0 && (
          <label className="workspace-field">
            <span>{copy.customerBankLineLabel}</span>
            <select className="form-control" value={selectedDebitLineId} onChange={(e) => setSelectedDebitLineId(e.target.value)}>
              {debitLines.map((l) => (
                <option key={l.id} value={l.id}>{l.reference} · {displayFormat.value(l.amount)} ({l.bankLabel})</option>
              ))}
            </select>
          </label>
        )}

        <div className="nidhi-table-scroll">
          <table className="nidhi-table">
            <thead>
              <tr>
                <th>Batch</th>
                <th>{copy.opsValueDate}</th>
                <th className="nidhi-num">Items</th>
                <th className="nidhi-num">Gross</th>
                <th className="nidhi-num">Tax</th>
                <th className="nidhi-num">Net</th>
                <th>{copy.statusLabel}</th>
                <th>{copy.customerActionsLabel}</th>
              </tr>
            </thead>
            <tbody>
              {data.payoutBatches.map((b) => (
                <tr key={b.id}>
                  <td><code>{b.batchKey}</code></td>
                  <td>{displayFormat.calendarValue(b.businessDate)}</td>
                  <td className="nidhi-num">{b.itemCount}</td>
                  <td className="nidhi-num">{formatDepositInr(b.totalGross)}</td>
                  <td className="nidhi-num">{formatDepositInr(b.totalTax)}</td>
                  <td className="nidhi-num">{formatDepositInr(b.totalNet)}</td>
                  <td><StatusBadge status={b.status === 'PAID' || b.status === 'APPROVED' ? 'APPROVED' : 'PENDING'} label={b.status} /></td>
                  <td>
                    {reviewerRole === 'checker' && b.status === 'PENDING' && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={financeBusy}
                        onClick={() => void callFinance({ command: 'approvePayoutBatch', batchId: b.id, expectedPayloadHash: b.payloadHash })}
                      >
                        {d.approvePayoutBatchBtn}
                      </button>
                    )}
                    {reviewerRole === 'checker' && b.status === 'APPROVED' && b.attempts[0] && selectedDebitLineId && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={financeBusy}
                        onClick={() => void callFinance({
                          command: 'confirmPayoutAttempt',
                          attemptId: b.attempts[0].id,
                          businessDate,
                          settlementLineId: selectedDebitLineId,
                        })}
                      >
                        {d.confirmPayoutBtn}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Withholding Policies Summary */}
      <div className="dep-card">
        <h3>{d.withholdingTitle} ({data.withholdingPolicies.length})</h3>
        <div className="nidhi-table-scroll">
          <table className="nidhi-table">
            <thead>
              <tr><th>Code</th><th>Residency</th><th className="nidhi-num">Rate</th><th className="nidhi-num">Threshold</th><th>Window</th></tr>
            </thead>
            <tbody>
              {data.withholdingPolicies.map((w) => (
                <tr key={w.id}>
                  <td>{w.policyCode}</td>
                  <td>{w.residencyType}</td>
                  <td className="nidhi-num">{w.ratePct}%</td>
                  <td className="nidhi-num">{formatDepositInr(w.thresholdAmount)}</td>
                  <td>{w.appliesFrom} – {w.appliesUntil}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Accrual Corrections (reused canonical component) */}
      {reviewerRole && (
        <CustomerAccrualCorrections
          copy={copy}
          language={language}
          activeBranchId={activeBranchId}
          reviewer={reviewerRole}
          businessDate={businessDate}
          accounts={data.accounts}
          contributions={data.contributions}
          decisions={data.policyDecisions}
          busy={busy}
          send={async (payload, options) => {
            const res = await runCommand(payload);
            if (res && options?.onData) options.onData(res);
          }}
        />
      )}
    </div>
  );
}
