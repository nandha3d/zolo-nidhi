'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useEffect, useState, type FormEvent } from 'react';
import { ActionButton, DataTable, InlineNotice, ModalDialog, StatusBadge } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { getNidhiCustomerFinanceData, readNidhiCustomerAccountJournal } from '@/lib/nidhi/customerFinance';
import { NIDHI_CUSTOMER_FINANCE_API_PATH } from '@/lib/nidhi/edition';

type Data = Awaited<ReturnType<typeof getNidhiCustomerFinanceData>>;
type Journal = Awaited<ReturnType<typeof readNidhiCustomerAccountJournal>>;

export default function CustomerLedgerControls({
  copy,
  data,
  branchId,
  asOf,
  reviewer,
  busy,
  initialAccountId,
  send,
}: {
  copy: typeof en.nidhi;
  data: Pick<Data, 'periods' | 'trialBalance' | 'canApproveWithholding' | 'canExportTrialBalance'>;
  branchId: string;
  asOf: string;
  reviewer: 'maker' | 'checker' | null;
  busy: boolean;
  initialAccountId?: string;
  send: (payload: Record<string, unknown>, message?: string) => Promise<void>;
}) {
  const displayFormat = useWorkspaceFormats();
  const [accountId, setAccountId] = useState(initialAccountId ?? '');
  const [lastPropAccount, setLastPropAccount] = useState(initialAccountId ?? '');
  const [journal, setJournal] = useState<Journal | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [periodTarget, setPeriodTarget] = useState<{ periodKey: string; action: 'close' | 'reopen' } | null>(null);

  if (initialAccountId && initialAccountId !== lastPropAccount) {
    setLastPropAccount(initialAccountId);
    setAccountId(initialAccountId);
    setJournal(null);
  }

  async function loadJournal(targetAccountId: string, cursor?: string) {
    if (!targetAccountId) return;
    setLoading(true);
    setError(false);
    try {
      const query = new URLSearchParams({ accountId: targetAccountId, asOf, branchId, ...(cursor ? { cursor } : {}) });
      const response = await fetch(`${NIDHI_CUSTOMER_FINANCE_API_PATH}?${query}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('Journal unavailable');
      setJournal((await response.json()).data as Journal);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialAccountId || !reviewer) return;
    let cancelled = false;
    const query = new URLSearchParams({ accountId: initialAccountId, asOf, branchId });
    fetch(`${NIDHI_CUSTOMER_FINANCE_API_PATH}?${query}`, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Journal unavailable');
        return (await response.json()).data as Journal;
      })
      .then((data) => {
        if (!cancelled) {
          setJournal(data);
          setError(false);
        }
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [initialAccountId, asOf, branchId, reviewer]);

  async function handlePeriodChangeSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!periodTarget) return;
    const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim();
    await send({
      command: 'requestPeriodChange',
      periodKey: periodTarget.periodKey,
      action: periodTarget.action,
      reason,
    });
    setPeriodTarget(null);
  }

  return (
    <div className="workspace-stack">
      {reviewer === null && <InlineNotice tone="info" message={copy.accountingReadOnlyNotice} />}

      <div className="workspace-grid-2">
        <section className="card workspace-panel" aria-labelledby="customer-ledger-journal">
          <header className="card-header">
            <h2 id="customer-ledger-journal">{copy.customerPostedJournal}</h2>
          </header>
          <form
            className="workspace-inline-form"
            onSubmit={(event) => {
              event.preventDefault();
              void loadJournal(accountId);
            }}
          >
            <label className="workspace-field">
              <span>{copy.customerAccountNameLabel}</span>
              <select
                name="account"
                className="form-control"
                value={accountId}
                disabled={loading}
                onChange={(event) => {
                  setAccountId(event.target.value);
                  setJournal(null);
                }}
                required
              >
                <option value="">{copy.customerNone}</option>
                {data.trialBalance.map((account) => (
                  <option value={account.id} key={account.id}>
                    {account.code} · {account.name}
                  </option>
                ))}
              </select>
            </label>
            <ActionButton type="submit" variant="outline-pill" size="sm" icon="search" disabled={loading || !accountId}>
              {copy.search}
            </ActionButton>
          </form>
          {error && <InlineNotice tone="danger" message={copy.readError} />}
          {journal && (
            <div className="workspace-subtable">
              <DataTable
                copy={copy}
                rows={journal.rows}
                rowKey={(row) => row.id}
                caption={copy.customerPostedJournal}
                emptyTitle={copy.customerNoPostedJournal}
                columns={[
                  { key: 'date', label: copy.customerPostingDateLabel, render: (row) => displayFormat.calendarValue(row.date) },
                  { key: 'ref', label: copy.customerJournalReference, render: (row) => row.entryNo ?? row.voucherType },
                  { key: 'debit', label: copy.customerDebitLabel, align: 'right', render: (row) => displayFormat.value(row.debit) },
                  { key: 'credit', label: copy.customerCreditLabel, align: 'right', render: (row) => displayFormat.value(row.credit) },
                ]}
              />
              {journal.nextCursor && (
                <div className="nidhi-acc-section-gap">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={loading}
                    onClick={() => void loadJournal(accountId, journal.nextCursor ?? undefined)}
                  >
                    {copy.next}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="card workspace-panel" aria-labelledby="customer-ledger-periods">
          <header className="card-header">
            <h2 id="customer-ledger-periods">{copy.customerAccountingPeriods}</h2>
          </header>
          <DataTable
            copy={copy}
            rows={data.periods}
            rowKey={(p) => p.id}
            caption={copy.customerAccountingPeriods}
            pageSize={12}
            columns={[
              { key: 'periodKey', label: copy.customerAccountingPeriods, sortValue: (p) => p.periodKey, render: (p) => p.periodKey },
              {
                key: 'status',
                label: copy.statusLabel,
                sortValue: (p) => p.status,
                render: (p) => (
                  <StatusBadge
                    status={p.status === 'open' ? 'OPEN' : 'CLOSED'}
                    label={p.status === 'open' ? copy.customerStatusActive : copy.customerPeriodClosed}
                    size="sm"
                  />
                ),
              },
              {
                key: 'actions',
                label: copy.customerActionsLabel,
                render: (period) => {
                  const action = period.status === 'open' ? 'close' : 'reopen';
                  const label = action === 'close' ? copy.customerPeriodClose : copy.customerPeriodReopen;
                  return (
                    <div className="nidhi-acc-actions-cell">
                      {reviewer === 'maker' && period.pending.length === 0 && ['open', 'closed'].includes(period.status) && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() => setPeriodTarget({ periodKey: period.periodKey, action })}
                        >
                          {label}
                        </button>
                      )}
                      {period.pending.map((item) => (
                        <div key={item.id} className="nidhi-acc-actions-cell">
                          <span>{item.note}</span>
                          {reviewer === 'checker' && data.canApproveWithholding && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void send({
                                  command: 'approvePeriodChange',
                                  periodKey: period.periodKey,
                                  action: item.action,
                                  approvalId: item.id,
                                })
                              }
                            >
                              {copy.approveButton}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                },
              },
            ]}
          />
        </section>
      </div>

      <ModalDialog
        open={periodTarget !== null}
        onClose={() => setPeriodTarget(null)}
        title={copy.periodChangeModalTitle}
        subtitle={periodTarget ? `${periodTarget.periodKey} · ${periodTarget.action === 'close' ? copy.customerPeriodClose : copy.customerPeriodReopen}` : undefined}
        icon="event_note"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPeriodTarget(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-period-change-form" className="btn btn-primary btn-sm" disabled={busy}>
              {periodTarget?.action === 'close' ? copy.customerPeriodClose : copy.customerPeriodReopen}
            </button>
          </>
        }
      >
        <form id="nidhi-period-change-form" className="nidhi-modal-stack-sm" onSubmit={handlePeriodChangeSubmit}>
          <label className="workspace-field">
            <span>{copy.remarksLabel}</span>
            <textarea name="reason" className="form-control" rows={3} minLength={2} maxLength={500} required />
          </label>
        </form>
      </ModalDialog>
    </div>
  );
}
