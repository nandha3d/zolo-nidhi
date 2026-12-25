'use client';

import { useState, type ChangeEvent } from 'react';
import {
  ActionButton,
  DataTable,
  ModalDialog,
  PanelCard,
  StatusBadge,
  type DataColumn,
} from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_FINANCE_API_PATH } from '@/lib/nidhi/edition';
import {
  type DepositCommandRunner,
  type DepositCopy,
  type DepositsWorkspaceData,
} from './depositTypes';

import ClaimTaxReallocationPanel from './ClaimTaxReallocationPanel';
import LegacyTaxReviewPanel from './LegacyTaxReviewPanel';

const DEPOSIT_CSV_HEADER = 'externalRef,memberNumber,kind,openedOn,tenureMonths,principalOrMonthly,annualRate,maskedIdentity';

const REPORT_DEFS = [
  { code: 'FD_RD_DEPOSIT_LEDGER', icon: 'account_balance_wallet', titleKey: 'repLedgerTitle', descKey: 'repLedgerDesc' },
  { code: 'RD_ARREARS_AGEING', icon: 'event_busy', titleKey: 'repArrearsTitle', descKey: 'repArrearsDesc' },
  { code: 'UPCOMING_MATURITIES', icon: 'event_available', titleKey: 'repMaturitiesTitle', descKey: 'repMaturitiesDesc' },
  { code: 'DEPOSIT_INTEREST_SUMMARY', icon: 'percent', titleKey: 'repInterestTitle', descKey: 'repInterestDesc' },
  { code: 'PRODUCT_VERSION_USAGE', icon: 'layers', titleKey: 'repProductUsageTitle', descKey: 'repProductUsageDesc' },
] as const;

type BatchRow = DepositsWorkspaceData['migrationBatches'][number];

type QuarantineEntry = {
  rowRef?: string;
  legacyAccountRef?: string;
  reason?: string;
  error?: string;
  memberNumber?: string;
};

function parseQuarantineRows(batch: BatchRow): QuarantineEntry[] {
  const raw = (batch as { quarantineReportJson?: unknown }).quarantineReportJson;
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(parsed)) return parsed as QuarantineEntry[];
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { quarantined?: unknown }).quarantined)) {
      return (parsed as { quarantined: QuarantineEntry[] }).quarantined;
    }
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { rows?: unknown }).rows)) {
      return (parsed as { rows: QuarantineEntry[] }).rows;
    }
    return [];
  } catch {
    return [];
  }
}

export default function DepositReportsMigrationPanel({
  copy,
  activeBranchId,
  businessDate,
  reviewerRole,
  data,
  busy,
  runCommand,
}: {
  copy: DepositCopy;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: DepositsWorkspaceData;
  busy: boolean;
  runCommand: DepositCommandRunner;
}) {
  const d = copy.dep;
  const [reportAsOf, setReportAsOf] = useState(businessDate);
  const [migModalOpen, setMigModalOpen] = useState(false);
  const [inspectBatch, setInspectBatch] = useState<BatchRow | null>(null);
  const [batchRef, setBatchRef] = useState(`mig-${businessDate.replace(/-/g, '')}`);
  const [legacyCsv, setLegacyCsv] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);

  function parseCsvRows(csv: string) {
    const lines = csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const dataLines = lines[0]?.toLowerCase().includes('externalref') ? lines.slice(1) : lines;
    return dataLines.map((line, i) => {
      const cols = line.split(',').map((c) => c.trim());
      const legacyRef = cols[0] || `row-${i + 1}`;
      const memberNumber = cols[1] || undefined;
      const kind = cols[2]?.toUpperCase() === 'RD' ? ('RD' as const) : ('FD' as const);
      const openingDate = /^\d{4}-\d{2}-\d{2}$/.test(cols[3] ?? '') ? cols[3]! : businessDate;
      const tenureMonths = Number.parseInt(cols[4] ?? '', 10);
      const amtRaw = Number.parseFloat(cols[5] ?? '');
      const annualRatePct = cols[6] || undefined;
      const maskedIdentityRef = cols[7] || undefined;
      return {
        rowRef: `row-${i + 1}`,
        kind,
        legacyAccountRef: legacyRef,
        ...(memberNumber ? { memberNumber } : {}),
        ...(maskedIdentityRef ? { maskedIdentityRef } : {}),
        openingDate,
        monthlyOrOpeningAmount: Number.isFinite(amtRaw) && amtRaw > 0 ? amtRaw.toFixed(2) : '0.00',
        tenureMonths: Number.isFinite(tenureMonths) && tenureMonths > 0 ? tenureMonths : 12,
        ...(annualRatePct ? { annualRatePct } : {}),
      };
    });
  }

  function downloadTemplate() {
    const blob = new Blob([`${DEPOSIT_CSV_HEADER}\n`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'deposit-migration-template.csv';
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function handleFilePick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setFileError(null);
    if (!file) return;
    try {
      const text = await file.text();
      setLegacyCsv(text);
    } catch {
      setFileError(copy.readError);
    }
  }

  function migrationStatusLabel(status: string) {
    switch (status) {
      case 'APPROVED':
        return copy.policyApproved;
      case 'DRY_RUN':
      case 'DRY_RUN_READY':
        return copy.uiMigDryRunReady;
      case 'RECONCILIATION_REQUIRED':
      case 'QUARANTINED':
        return copy.uiMigReconcileReq;
      default:
        return status;
    }
  }

  function canCheckerApprove(status: string) {
    return ['DRY_RUN', 'RECONCILIATION_REQUIRED', 'DRY_RUN_READY', 'QUARANTINED'].includes(status);
  }

  const batchColumns: DataColumn<BatchRow>[] = [
    { key: 'ref', label: copy.uiBatchRefLabel, sortValue: (m) => m.batchRef, render: (m) => <strong>{m.batchRef}</strong> },
    {
      key: 'status',
      label: copy.statusLabel,
      sortValue: (m) => m.status,
      render: (m) => (
        <StatusBadge
          status={m.status === 'APPROVED' ? 'APPROVED' : m.status === 'RECONCILIATION_REQUIRED' || m.status === 'QUARANTINED' ? 'BLOCKED' : 'PENDING'}
          label={migrationStatusLabel(m.status)}
        />
      ),
    },
    { key: 'total', label: copy.uiTotalRowsLabel, align: 'right', render: (m) => m.totalRows },
    { key: 'matched', label: copy.uiMatchedRowsLabel, align: 'right', render: (m) => m.matchedRows },
    { key: 'quarantined', label: copy.uiQuarantinedRowsLabel, align: 'right', render: (m) => m.quarantinedRows },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (m) => (
        <div className="workspace-row-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setInspectBatch(m)}>
            {copy.uiInspectBtn}
          </button>
          {reviewerRole === 'checker' && canCheckerApprove(m.status) && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => void runCommand({
                command: 'approveLegacyMigration',
                batchId: m.id,
                allowSkipQuarantined: true,
              }, { successMessage: d.approvalRecordedBadge })}
            >
              {d.approveMigrationBtn}
            </button>
          )}
        </div>
      ),
    },
  ];

  const quarantinedEntries = inspectBatch ? parseQuarantineRows(inspectBatch) : [];
  const parsedRowCount = legacyCsv.trim() ? parseCsvRows(legacyCsv).length : 0;

  return (
    <div className="workspace-stack">
      {data.claimTaxReallocationEnabled && reviewerRole && <ClaimTaxReallocationPanel copy={copy} role={reviewerRole}
        activeBranchId={activeBranchId} busy={busy} runCommand={runCommand} members={data.approvedMembers} />}
      {data.legacyTaxReviewEnabled && reviewerRole && <LegacyTaxReviewPanel copy={copy} role={reviewerRole}
        activeBranchId={activeBranchId} busy={busy} runCommand={runCommand} />}
      <PanelCard
        variant="elevated"
        size="lg"
        icon="summarize"
        iconTone="primary"
        title={d.reportsExportsTitle}
        subtitle={copy.uiReportsExportsHint}
        headerAction={(
          <label className="nidhi-inline-date">
            <span>{copy.opsValueDate}</span>
            <input
              type="date"
              className="form-control"
              value={reportAsOf}
              onChange={(e) => setReportAsOf(e.target.value)}
            />
          </label>
        )}
      >
        <div className="nidhi-export-grid">
          {REPORT_DEFS.map((rep) => (
            <div key={rep.code} className="nidhi-export-card">
              <div className="nidhi-export-card__head">
                <span className="nidhi-export-card__icon" aria-hidden="true">
                  <span className="material-icons-outlined">{rep.icon}</span>
                </span>
                <div>
                  <strong className="nidhi-export-card__title">{copy[rep.titleKey]}</strong>
                  <p className="nidhi-export-card__desc">{copy[rep.descKey]}</p>
                </div>
              </div>
              <div className="nidhi-export-card__foot">
                <span className="nidhi-export-card__code">{rep.code}</span>
                <div className="workspace-row-actions">
                  <a
                    className="btn btn-primary btn-sm"
                    href={`${NIDHI_CUSTOMER_FINANCE_API_PATH}?branchId=${encodeURIComponent(activeBranchId)}&report=${encodeURIComponent(rep.code)}&format=pdf&asOf=${encodeURIComponent(reportAsOf)}`}
                    download
                  >
                    <span className="material-icons-outlined" aria-hidden="true">picture_as_pdf</span>
                    {copy.customerDownloadPdfBtn}
                  </a>
                  <a
                    className="btn btn-secondary btn-sm"
                    href={`${NIDHI_CUSTOMER_FINANCE_API_PATH}?branchId=${encodeURIComponent(activeBranchId)}&report=${encodeURIComponent(rep.code)}&format=csv&asOf=${encodeURIComponent(reportAsOf)}`}
                    download
                  >
                    <span className="material-icons-outlined" aria-hidden="true">download</span>
                    {d.downloadCsvBtn}
                  </a>
                </div>
              </div>
            </div>
          ))}
        </div>
      </PanelCard>

      <PanelCard
        variant="elevated"
        size="lg"
        icon="upload_file"
        iconTone="info"
        title={d.legacyMigrationTitle}
        subtitle={d.legacyMigrationSub}
        headerAction={reviewerRole === 'maker' ? (
          <ActionButton
            type="button"
            variant="primary-pill"
            size="sm"
            icon="upload"
            disabled={busy}
            onClick={() => setMigModalOpen(true)}
          >
            {d.dryRunMigrationBtn}
          </ActionButton>
        ) : undefined}
      >
        <DataTable
          copy={copy}
          rows={data.migrationBatches}
          columns={batchColumns}
          rowKey={(m) => m.id}
          caption={d.legacyMigrationTitle}
          emptyTitle={copy.uiNoMigrationBatches}
        />
      </PanelCard>

      <ModalDialog
        open={migModalOpen}
        onClose={() => setMigModalOpen(false)}
        title={d.dryRunMigrationBtn}
        subtitle={d.legacyMigrationSub}
        icon="upload_file"
        size="lg"
        closeLabel={copy.uiClose}
      >
        <div className="workspace-stack">
          <div className="workspace-form-grid">
            <label className="workspace-field">
              <span>{copy.uiBatchRefLabel}</span>
              <input
                className="form-control"
                value={batchRef}
                onChange={(e) => setBatchRef(e.target.value)}
                required
              />
            </label>
            <label className="workspace-field">
              <span>{copy.uiUploadCsvFile}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="form-control"
                onChange={(e) => void handleFilePick(e)}
              />
            </label>
          </div>
          {fileError && <p className="nidhi-text-danger">{fileError}</p>}
          <label className="workspace-field">
            <span>{copy.uiPasteCsvLabel}</span>
            <textarea
              className="form-control"
              rows={5}
              value={legacyCsv}
              placeholder={DEPOSIT_CSV_HEADER}
              onChange={(e) => setLegacyCsv(e.target.value)}
            />
          </label>
          <div className="workspace-row-actions nidhi-modal-split-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={downloadTemplate}>
              {copy.uiDownloadCsvTemplate}
            </button>
            <div className="workspace-row-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setMigModalOpen(false)}>
                {copy.uiCancel}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !batchRef.trim() || parsedRowCount === 0}
                onClick={() => void runCommand({
                  command: 'dryRunLegacyMigration',
                  input: {
                    batchRef: batchRef.trim(),
                    rows: parseCsvRows(legacyCsv),
                  },
                }, { successMessage: copy.dividendSaved }).then((res) => {
                  if (res) {
                    setLegacyCsv('');
                    setMigModalOpen(false);
                  }
                })}
              >
                {d.dryRunMigrationBtn}
              </button>
            </div>
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        open={Boolean(inspectBatch)}
        onClose={() => setInspectBatch(null)}
        title={inspectBatch ? `${copy.uiInspectBtn} · ${inspectBatch.batchRef}` : ''}
        icon="fact_check"
        size="lg"
        closeLabel={copy.uiClose}
      >
        {inspectBatch && (
          <div className="workspace-stack">
            <dl className="nidhi-kpi-grid-4">
              <div className="nidhi-kpi-tile"><dt>{copy.statusLabel}</dt><dd>{migrationStatusLabel(inspectBatch.status)}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{copy.uiTotalRowsLabel}</dt><dd>{inspectBatch.totalRows}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{copy.uiMatchedRowsLabel}</dt><dd>{inspectBatch.matchedRows}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{copy.uiQuarantinedRowsLabel}</dt><dd>{inspectBatch.quarantinedRows}</dd></div>
            </dl>
            {quarantinedEntries.length > 0 ? (
              <div className="nidhi-table-scroll">
                <table className="nidhi-table">
                  <thead>
                    <tr>
                      <th>{copy.referenceLabel}</th>
                      <th>{copy.memberNumber}</th>
                      <th>{copy.customerVoucherReasonLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quarantinedEntries.map((entry, idx) => (
                      <tr key={`${entry.rowRef ?? idx}`}>
                        <td>{entry.legacyAccountRef ?? entry.rowRef ?? '—'}</td>
                        <td>{entry.memberNumber ?? '—'}</td>
                        <td>{entry.reason ?? entry.error ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="workspace-muted">{copy.uiNoQuarantinedRows}</p>
            )}
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
