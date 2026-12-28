'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState, type FormEvent } from 'react';
import { ActionButton, DataTable, InlineNotice, ModalDialog, StatusBadge } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';

type CoaAccount = {
  id: string;
  code: string;
  name: string;
  classType: string;
  subType: string | null;
  isSystem: boolean;
  isActive: boolean;
  postedLineCount: number;
  isRestrictedControl: boolean;
};

type ManualVoucherItem = {
  approvalId: string;
  entryId: string;
  amount: string;
  status: string;
  note: string | null;
  isOwnProposal: boolean;
  createdAt: string;
};

type ReconciliationDay = {
  businessDate: string;
  held: boolean;
  mismatchCount: number;
  orphanCount: number;
  checkedAt: string;
};

type FyCarryForwardItem = {
  approvalId: string;
  fiscalYear: string;
  status: string;
  note: string | null;
  createdAt: string;
};

type VoucherLineDraft = {
  accountId: string;
  debit: string;
  credit: string;
  description: string;
};

function formatAccountClass(copy: typeof en.nidhi, classType: string): string {
  switch (classType) {
    case 'asset': return copy.acctClassAsset;
    case 'liability': return copy.acctClassLiability;
    case 'equity': return copy.acctClassEquity;
    case 'income': return copy.acctClassIncome;
    case 'expense': return copy.acctClassExpense;
    default: return classType;
  }
}

export default function CustomerManualVoucherPanel({
  copy,
  businessDate,
  reviewerRole,
  busy,
  coaAccounts,
  manualVouchers,
  reconciliationDays,
  fyCarryForwards,
  send,
}: {
  copy: typeof en.nidhi;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  busy: boolean;
  coaAccounts: CoaAccount[];
  manualVouchers: ManualVoucherItem[];
  reconciliationDays: ReconciliationDay[];
  fyCarryForwards: FyCarryForwardItem[];
  send: (payload: Record<string, unknown>, message?: string, preview?: (value: unknown) => void) => Promise<void>;
}) {
  const displayFormat = useWorkspaceFormats();
  const activeCoa = coaAccounts.filter((a) => a.isActive);
  const isMaker = reviewerRole === 'maker';
  const isChecker = reviewerRole === 'checker';

  const [voucherModalOpen, setVoucherModalOpen] = useState(false);
  const [coaModalOpen, setCoaModalOpen] = useState(false);
  const [fyModalOpen, setFyModalOpen] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<ManualVoucherItem | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<CoaAccount | null>(null);
  const [accrualPostDate, setAccrualPostDate] = useState<string | null>(null);
  const [batchPreview, setBatchPreview] = useState<Record<string, unknown> | null>(null);
  const [batchThroughDate, setBatchThroughDate] = useState(businessDate);
  const [coaSearch, setCoaSearch] = useState('');

  const [voucherLines, setVoucherLines] = useState<VoucherLineDraft[]>(() => [
    { accountId: activeCoa[0]?.id ?? '', debit: '', credit: '0.00', description: '' },
    { accountId: activeCoa[1]?.id ?? activeCoa[0]?.id ?? '', debit: '0.00', credit: '', description: '' },
  ]);

  const filteredCoa = coaSearch.trim()
    ? coaAccounts.filter((acc) => {
        const q = coaSearch.trim().toLowerCase();
        return acc.code.toLowerCase().includes(q) || acc.name.toLowerCase().includes(q);
      })
    : coaAccounts;

  function openVoucherModal() {
    setVoucherLines([
      { accountId: activeCoa[0]?.id ?? '', debit: '', credit: '0.00', description: '' },
      { accountId: activeCoa[1]?.id ?? activeCoa[0]?.id ?? '', debit: '0.00', credit: '', description: '' },
    ]);
    setVoucherModalOpen(true);
  }

  function updateLine(index: number, patch: Partial<VoucherLineDraft>) {
    setVoucherLines((prev) => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  function addLine() {
    if (voucherLines.length >= 40) return;
    setVoucherLines((prev) => [
      ...prev,
      { accountId: activeCoa[0]?.id ?? '', debit: '0.00', credit: '0.00', description: '' },
    ]);
  }

  function removeLine(index: number) {
    if (voucherLines.length <= 2) return;
    setVoucherLines((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleProposeVoucher(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    await send({
      command: 'proposeManualVoucher',
      voucher: {
        entryDate: String(fd.get('entryDate') ?? businessDate),
        voucherRef: String(fd.get('voucherRef') ?? '').trim(),
        reason: String(fd.get('reason') ?? '').trim(),
        lines: voucherLines.map((line) => ({
          accountId: line.accountId,
          debit: line.debit.trim() || '0.00',
          credit: line.credit.trim() || '0.00',
          ...(line.description.trim() ? { description: line.description.trim() } : {}),
        })),
      },
    });
    setVoucherModalOpen(false);
  }

  async function handleCreateCoa(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const subType = String(fd.get('subType') ?? '').trim();
    await send({
      command: 'createCoaAccount',
      account: {
        code: String(fd.get('code') ?? '').trim(),
        name: String(fd.get('name') ?? '').trim(),
        classType: String(fd.get('classType') ?? 'expense'),
        ...(subType ? { subType } : {}),
      },
    });
    setCoaModalOpen(false);
  }

  async function handleRejectVoucher(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!rejectTarget) return;
    const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim();
    await send({
      command: 'rejectManualVoucher',
      approvalId: rejectTarget.approvalId,
      reason,
    });
    setRejectTarget(null);
  }

  async function handleDeactivateCoa(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!deactivateTarget) return;
    const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim();
    await send({
      command: 'deactivateCoaAccount',
      accountId: deactivateTarget.id,
      reason,
    });
    setDeactivateTarget(null);
  }

  async function handleFyRequest(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    await send({
      command: 'requestFyCarryForward',
      fiscalYear: String(fd.get('fiscalYear') ?? '').trim(),
      reason: String(fd.get('reason') ?? '').trim(),
    });
    setFyModalOpen(false);
  }

  return (
    <div className="workspace-stack">
      {reviewerRole === null && <InlineNotice tone="info" message={copy.accountingReadOnlyNotice} />}

      <div className="workspace-grid-2">
        <section className="card workspace-panel" aria-labelledby="customer-manual-voucher-title">
          <div className="card-header">
            <h2 id="customer-manual-voucher-title">{copy.customerManualVoucherTitle}</h2>
            {isMaker && activeCoa.length > 0 && (
              <ActionButton
                type="button"
                variant="primary-pill"
                size="sm"
                icon="add"
                disabled={busy}
                onClick={openVoucherModal}
              >
                {copy.customerProposeVoucherBtn}
              </ActionButton>
            )}
          </div>
          {!isMaker && <p className="workspace-muted">{copy.customerMakerRequiredNote}</p>}

          <DataTable
            copy={copy}
            rows={manualVouchers}
            rowKey={(v) => v.approvalId}
            caption={copy.customerManualVoucherTitle}
            pageSize={10}
            columns={[
              { key: 'date', label: copy.opsValueDate, sortValue: (v) => v.createdAt, render: (v) => displayFormat.eventTime(v.createdAt) },
              { key: 'amount', label: copy.quoteTotalDue, align: 'right', render: (v) => displayFormat.value(v.amount) },
              {
                key: 'status',
                label: copy.statusLabel,
                sortValue: (v) => v.status,
                render: (v) => (
                  <div className="nidhi-acc-actions-cell">
                    <StatusBadge status={v.status} size="sm" />
                    {v.note?.includes('[CONTROL_ACCOUNT]') && (
                      <StatusBadge status="PENDING" label={copy.customerControlOverrideBadge} size="sm" />
                    )}
                  </div>
                ),
              },
              {
                key: 'actions',
                label: copy.customerActionsLabel,
                render: (v) =>
                  isChecker && v.status === 'pending' && !v.isOwnProposal ? (
                    <div className="nidhi-acc-actions-cell">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() => void send({ command: 'approveManualVoucher', approvalId: v.approvalId })}
                      >
                        {copy.approveButton}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() => setRejectTarget(v)}
                      >
                        {copy.rejectButton}
                      </button>
                    </div>
                  ) : (
                    <span>—</span>
                  ),
              },
            ]}
          />
        </section>

        <section className="card workspace-panel" aria-labelledby="customer-coa-manage-title">
          <div className="card-header">
            <h2 id="customer-coa-manage-title">{copy.customerCoaTitle}</h2>
            {isMaker && (
              <ActionButton
                type="button"
                variant="outline-pill"
                size="sm"
                icon="add"
                disabled={busy}
                onClick={() => setCoaModalOpen(true)}
              >
                {copy.customerCreateCoaBtn}
              </ActionButton>
            )}
          </div>

          <DataTable
            copy={copy}
            rows={filteredCoa}
            rowKey={(acc) => acc.id}
            caption={copy.customerCoaTitle}
            pageSize={10}
            toolbar={
              <div className="nidhi-p2-toolbar">
                <input
                  type="search"
                  className="form-control"
                  value={coaSearch}
                  onChange={(e) => setCoaSearch(e.target.value)}
                  placeholder={copy.accountingFilterSearchPlaceholder}
                  aria-label={copy.accountingFilterSearchPlaceholder}
                />
              </div>
            }
            columns={[
              { key: 'code', label: copy.customerAccountCodeLabel, sortValue: (a) => a.code, render: (a) => <code>{a.code}</code> },
              { key: 'name', label: copy.customerAccountNameLabel, sortValue: (a) => a.name, render: (a) => a.name },
              { key: 'class', label: copy.customerAccountClassLabel, sortValue: (a) => a.classType, render: (a) => formatAccountClass(copy, a.classType) },
              { key: 'lines', label: copy.customerPostedLinesLabel, align: 'right', sortValue: (a) => a.postedLineCount, render: (a) => a.postedLineCount },
              {
                key: 'actions',
                label: copy.customerActionsLabel,
                render: (acc) =>
                  isChecker && acc.isActive && !acc.isSystem && acc.postedLineCount === 0 ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => setDeactivateTarget(acc)}
                    >
                      {copy.customerDeactivateCoaBtn}
                    </button>
                  ) : (
                    <span>—</span>
                  ),
              },
            ]}
          />
        </section>
      </div>

      <div className="workspace-grid-2">
        <section className="card workspace-panel" aria-labelledby="customer-subledger-rec-title">
          <div className="card-header">
            <h2 id="customer-subledger-rec-title">{copy.customerSubledgerRecTitle}</h2>
          </div>
          {isChecker && (
            <form
              className="workspace-inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                const date = String(new FormData(e.currentTarget).get('businessDate') ?? businessDate);
                void send({ command: 'runSubledgerReconciliation', businessDate: date });
              }}
            >
              <input name="businessDate" type="date" className="form-control" defaultValue={businessDate} max={businessDate} required />
              <ActionButton type="submit" variant="primary-pill" size="sm" icon="fact_check" disabled={busy}>
                {copy.customerRunRecBtn}
              </ActionButton>
            </form>
          )}
          <div className="nidhi-acc-section-gap">
            <DataTable
              copy={copy}
              rows={reconciliationDays}
              rowKey={(d) => d.businessDate}
              caption={copy.customerSubledgerRecTitle}
              pageSize={10}
              columns={[
                { key: 'date', label: copy.opsValueDate, sortValue: (d) => d.businessDate, render: (d) => displayFormat.calendarValue(d.businessDate) },
                {
                  key: 'status',
                  label: copy.statusLabel,
                  render: (day) => (
                    <StatusBadge
                      status={day.held ? 'FAILED' : 'CLEARED'}
                      label={day.held ? copy.customerRecHeldLabel : copy.customerRecClearLabel}
                      size="sm"
                    />
                  ),
                },
                {
                  key: 'count',
                  label: copy.customerRecHeldLabel,
                  align: 'right',
                  render: (day) => day.mismatchCount + day.orphanCount,
                },
              ]}
            />
          </div>
        </section>

        <section className="card workspace-panel" aria-labelledby="customer-fy-carry-title">
          <div className="card-header">
            <h2 id="customer-fy-carry-title">{copy.customerFyCarryForwardTitle}</h2>
            {isMaker && (
              <ActionButton
                type="button"
                variant="outline-pill"
                size="sm"
                icon="add"
                disabled={busy}
                onClick={() => setFyModalOpen(true)}
              >
                {copy.customerRequestCarryForwardBtn}
              </ActionButton>
            )}
          </div>

          <DataTable
            copy={copy}
            rows={fyCarryForwards}
            rowKey={(item) => item.approvalId}
            caption={copy.customerFyCarryForwardTitle}
            pageSize={6}
            columns={[
              { key: 'fy', label: copy.customerFyCarryForwardTitle, render: (item) => item.fiscalYear },
              { key: 'status', label: copy.statusLabel, render: (item) => <StatusBadge status={item.status} size="sm" /> },
              {
                key: 'actions',
                label: copy.customerActionsLabel,
                render: (item) =>
                  isChecker && item.status === 'pending' ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => void send({ command: 'approveFyCarryForward', approvalId: item.approvalId })}
                    >
                      {copy.approveButton}
                    </button>
                  ) : (
                    <span>—</span>
                  ),
              },
            ]}
          />

          <div className="workspace-subtable">
            <h3 className="nidhi-subhead">{copy.customerAccrualBatchTitle}</h3>
            {isChecker && (
              <form
                className="workspace-inline-form nidhi-section-gap-top"
                onSubmit={(e) => {
                  e.preventDefault();
                  const through = String(new FormData(e.currentTarget).get('through') ?? businessDate);
                  setBatchThroughDate(through);
                  void send(
                    { command: 'runDepositAccrualBatch', through, dryRun: true },
                    undefined,
                    (val) => setBatchPreview((val as Record<string, unknown>) ?? null),
                  );
                }}
              >
                <input
                  name="through"
                  type="date"
                  className="form-control"
                  value={batchThroughDate}
                  onChange={(e) => setBatchThroughDate(e.target.value)}
                  max={businessDate}
                  required
                />
                <ActionButton type="submit" variant="outline-pill" size="sm" icon="preview" disabled={busy}>
                  {copy.customerRunBatchDryRunBtn}
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="primary-pill"
                  size="sm"
                  icon="task_alt"
                  disabled={busy}
                  onClick={() => setAccrualPostDate(batchThroughDate)}
                >
                  {copy.accrualBatchPostBtn}
                </ActionButton>
              </form>
            )}
            {batchPreview && (
              <dl className="workspace-kv-list workspace-subtable">
                <div><dt>{copy.opsValueDate}</dt><dd>{String(batchPreview.through ?? '-')}</dd></div>
                <div><dt>{copy.quoteTotalDue}</dt><dd>{String(batchPreview.reconciledTotalAmount ?? '0.00')}</dd></div>
                <div><dt>{copy.statusLabel}</dt><dd>{String(batchPreview.totalActiveChecked ?? 0)}</dd></div>
              </dl>
            )}
          </div>
        </section>
      </div>

      <ModalDialog
        open={voucherModalOpen}
        onClose={() => setVoucherModalOpen(false)}
        title={copy.customerManualVoucherTitle}
        icon="receipt_long"
        size="lg"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setVoucherModalOpen(false)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-manual-voucher-form" className="btn btn-primary btn-sm" disabled={busy}>
              {copy.customerProposeVoucherBtn}
            </button>
          </>
        }
      >
        <form id="nidhi-manual-voucher-form" className="nidhi-modal-stack-sm" onSubmit={handleProposeVoucher}>
          <div className="nidhi-compact-form-grid nidhi-compact-form-grid--2">
            <label className="workspace-field">
              <span>{copy.customerVoucherRefLabel}</span>
              <input name="voucherRef" className="form-control" pattern="[a-z0-9][a-z0-9_.-]{0,127}" required />
            </label>
            <label className="workspace-field">
              <span>{copy.opsValueDate}</span>
              <input name="entryDate" type="date" className="form-control" defaultValue={businessDate} max={businessDate} required />
            </label>
            <label className="workspace-field nidhi-field-span-all">
              <span>{copy.customerVoucherReasonLabel}</span>
              <input name="reason" className="form-control" minLength={3} maxLength={500} required />
            </label>
          </div>
          <div className="nidhi-voucher-line-list">
            {voucherLines.map((line, index) => (
              <div key={index} className="nidhi-voucher-line-row">
                <label className="workspace-field">
                  <span>{copy.customerAccountNameLabel} #{index + 1}</span>
                  <select
                    className="form-control"
                    value={line.accountId}
                    onChange={(e) => updateLine(index, { accountId: e.target.value })}
                    required
                  >
                    {activeCoa.map((acc) => (
                      <option key={acc.id} value={acc.id}>{acc.code} · {acc.name}</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.customerDebitLabel}</span>
                  <input
                    className="form-control"
                    inputMode="decimal"
                    value={line.debit}
                    onChange={(e) => updateLine(index, { debit: e.target.value })}
                    required
                  />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerCreditLabel}</span>
                  <input
                    className="form-control"
                    inputMode="decimal"
                    value={line.credit}
                    onChange={(e) => updateLine(index, { credit: e.target.value })}
                    required
                  />
                </label>
                <label className="workspace-field">
                  <span>{copy.voucherLineDescriptionLabel}</span>
                  <input
                    className="form-control"
                    maxLength={240}
                    value={line.description}
                    onChange={(e) => updateLine(index, { description: e.target.value })}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={voucherLines.length <= 2}
                  onClick={() => removeLine(index)}
                >
                  {copy.voucherRemoveLineBtn}
                </button>
              </div>
            ))}
          </div>
          {voucherLines.length < 40 && (
            <div>
              <ActionButton type="button" variant="outline-pill" size="sm" icon="add" onClick={addLine}>
                {copy.voucherAddLineBtn}
              </ActionButton>
            </div>
          )}
        </form>
      </ModalDialog>

      <ModalDialog
        open={coaModalOpen}
        onClose={() => setCoaModalOpen(false)}
        title={copy.customerCreateCoaBtn}
        icon="account_balance"
        size="md"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCoaModalOpen(false)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-create-coa-form" className="btn btn-primary btn-sm" disabled={busy}>
              {copy.customerCreateCoaBtn}
            </button>
          </>
        }
      >
        <form id="nidhi-create-coa-form" className="nidhi-compact-form-grid nidhi-compact-form-grid--2" onSubmit={handleCreateCoa}>
          <label className="workspace-field">
            <span>{copy.customerAccountCodeLabel}</span>
            <input name="code" className="form-control" pattern="[A-Za-z0-9_-]{2,24}" required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerAccountNameLabel}</span>
            <input name="name" className="form-control" minLength={2} maxLength={120} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerAccountClassLabel}</span>
            <select name="classType" className="form-control" defaultValue="expense">
              <option value="asset">{copy.acctClassAsset}</option>
              <option value="liability">{copy.acctClassLiability}</option>
              <option value="equity">{copy.acctClassEquity}</option>
              <option value="income">{copy.acctClassIncome}</option>
              <option value="expense">{copy.acctClassExpense}</option>
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.customerSubTypeLabel}</span>
            <input name="subType" className="form-control" maxLength={48} />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={fyModalOpen}
        onClose={() => setFyModalOpen(false)}
        title={copy.customerFyCarryForwardTitle}
        icon="calendar_today"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setFyModalOpen(false)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-fy-carry-form" className="btn btn-primary btn-sm" disabled={busy}>
              {copy.customerRequestCarryForwardBtn}
            </button>
          </>
        }
      >
        <form id="nidhi-fy-carry-form" className="nidhi-modal-stack-sm" onSubmit={handleFyRequest}>
          <label className="workspace-field">
            <span>{copy.customerFyCarryForwardTitle}</span>
            <input name="fiscalYear" className="form-control" placeholder={copy.fiscalYearFormatPlaceholder} pattern="FY\d{4}-\d{2}" required />
          </label>
          <label className="workspace-field">
            <span>{copy.remarksLabel}</span>
            <textarea name="reason" className="form-control" rows={3} minLength={2} maxLength={500} required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={rejectTarget !== null}
        onClose={() => setRejectTarget(null)}
        title={copy.voucherRejectModalTitle}
        subtitle={rejectTarget ? `${rejectTarget.createdAt} · ${rejectTarget.amount}` : undefined}
        icon="cancel"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRejectTarget(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-reject-voucher-form" className="btn btn-primary btn-sm" disabled={busy}>
              {copy.rejectButton}
            </button>
          </>
        }
      >
        <form id="nidhi-reject-voucher-form" className="nidhi-modal-stack-sm" onSubmit={handleRejectVoucher}>
          <label className="workspace-field">
            <span>{copy.remarksLabel}</span>
            <textarea name="reason" className="form-control" rows={3} minLength={2} maxLength={500} required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={deactivateTarget !== null}
        onClose={() => setDeactivateTarget(null)}
        title={copy.coaDeactivateModalTitle}
        subtitle={deactivateTarget ? `${deactivateTarget.code} · ${deactivateTarget.name}` : undefined}
        icon="block"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDeactivateTarget(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-deactivate-coa-form" className="btn btn-primary btn-sm" disabled={busy}>
              {copy.customerDeactivateCoaBtn}
            </button>
          </>
        }
      >
        <form id="nidhi-deactivate-coa-form" className="nidhi-modal-stack-sm" onSubmit={handleDeactivateCoa}>
          <label className="workspace-field">
            <span>{copy.remarksLabel}</span>
            <textarea name="reason" className="form-control" rows={3} minLength={2} maxLength={240} required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={accrualPostDate !== null}
        onClose={() => setAccrualPostDate(null)}
        title={copy.accrualBatchPostBtn}
        subtitle={accrualPostDate ?? undefined}
        icon="task_alt"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAccrualPostDate(null)}>
              {copy.uiCancel}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || !accrualPostDate}
              onClick={() => {
                if (!accrualPostDate) return;
                const through = accrualPostDate;
                setAccrualPostDate(null);
                void send(
                  { command: 'runDepositAccrualBatch', through, dryRun: false },
                  undefined,
                  (val) => setBatchPreview((val as Record<string, unknown>) ?? null),
                );
              }}
            >
              {copy.accrualBatchPostBtn}
            </button>
          </>
        }
      >
        <p>{copy.accrualBatchPostConfirm}</p>
      </ModalDialog>
    </div>
  );
}
