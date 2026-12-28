'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState } from 'react';
import type { z } from 'zod';
import { DataTable, EmptyState, InlineNotice, StatusBadge } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { listNidhiSyntheticStatements, syntheticBankStatementInput } from '@/lib/nidhi/banking/syntheticStatements';

type Accounts = Awaited<ReturnType<typeof listNidhiSyntheticStatements>>;
type Statement = z.infer<typeof syntheticBankStatementInput>;
type Preview = {
  fileHash: string;
  openingBalance: string;
  closingBalance: string;
  rows: { day: string; reference: string; debit: string; credit: string }[];
};

export default function CustomerBankStatements({
  copy, accounts, reviewer, busy, send,
}: {
  copy: typeof en.nidhi;
  accounts: Accounts;
  reviewer: 'maker' | 'checker' | null;
  busy: boolean;
  send: (data: Record<string, unknown>, message?: string, preview?: (value: unknown) => void) => Promise<void>;
}) {
  const displayFormat = useWorkspaceFormats();
  const [validated, setValidated] = useState<{ input: Statement; preview: Preview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const statementList = accounts.flatMap((account) =>
    account.statements.map((statement) => ({ accountName: account.name, statement })),
  );

  return (
    <section className="card workspace-panel" aria-labelledby="customer-bank-statement-import">
      <div className="card-header">
        <h2 id="customer-bank-statement-import">{copy.customerSyntheticBankStatement}</h2>
      </div>
      <p className="workspace-muted">
        {copy.customerSyntheticStatementFormat} <code>date,reference,debit,credit</code>
      </p>
      {reviewer === null && <InlineNotice tone="info" message={copy.accountingReadOnlyNotice} />}
      {reviewer === 'maker' && accounts.length > 0 && (
        <form
          className="workspace-form-grid"
          onChange={() => setValidated(null)}
          onSubmit={async (event) => {
            event.preventDefault();
            setError(null);
            const fields = new FormData(event.currentTarget);
            const file = fields.get('statementFile');
            if (!(file instanceof File) || file.size < 1 || file.size > 80_000) {
              setError(copy.customerStatementFileInvalid);
              return;
            }
            try {
              const statement = {
                bankAccountId: String(fields.get('bankAccountId')),
                from: String(fields.get('from')),
                to: String(fields.get('to')),
                openingBalance: String(fields.get('openingBalance')),
                closingBalance: String(fields.get('closingBalance')),
                csv: await file.text(),
              };
              await send(
                { command: 'previewSyntheticStatement', statement },
                undefined,
                (preview) => setValidated({ input: statement, preview: preview as Preview }),
              );
            } catch {
              setError(copy.customerStatementFileInvalid);
            }
          }}
        >
          <label className="workspace-field">
            <span>{copy.customerBankAccountLabel}</span>
            <select className="form-control" name="bankAccountId" defaultValue="" required>
              <option value="">{copy.customerNone}</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>{account.name}</option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.customerStatementFile}</span>
            <input type="file" className="form-control" name="statementFile" accept=".csv,text/csv" required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodFromLabel}</span>
            <input type="date" name="from" className="form-control" required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodToLabel}</span>
            <input type="date" name="to" className="form-control" required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerStatementOpening}</span>
            <input name="openingBalance" className="form-control" inputMode="decimal" required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerStatementClosing}</span>
            <input name="closingBalance" className="form-control" inputMode="decimal" required />
          </label>
          <div className="workspace-form-actions">
            <button type="submit" className="btn btn-secondary" disabled={busy}>
              {copy.customerStatementValidate}
            </button>
          </div>
        </form>
      )}
      {error && <InlineNotice tone="danger" message={error} />}
      {validated && (
        <div className="nidhi-acc-section-gap">
          <DataTable
            copy={copy}
            rows={validated.preview.rows}
            rowKey={(row) => row.reference}
            caption={copy.customerSyntheticBankStatement}
            columns={[
              { key: 'day', label: copy.opsValueDate, render: (row) => row.day },
              { key: 'ref', label: copy.opsRequestRef, render: (row) => row.reference },
              { key: 'dr', label: copy.customerDebitLabel, align: 'right', render: (row) => displayFormat.value(row.debit) },
              { key: 'cr', label: copy.customerCreditLabel, align: 'right', render: (row) => displayFormat.value(row.credit) },
            ]}
          />
          <p className="workspace-muted">
            {copy.customerStatementClosing} · {displayFormat.value(validated.preview.closingBalance)}
          </p>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              void send(
                {
                  command: 'stageSyntheticStatement',
                  statement: validated.input,
                  expectedHash: validated.preview.fileHash,
                },
                copy.customerReviewPending,
              );
            }}
          >
            {copy.customerEvidenceSubmit}
          </button>
        </div>
      )}
      <div className="workspace-subtable">
        {statementList.length === 0 ? (
          <EmptyState title={copy.uiNoRecords} />
        ) : (
          statementList.map(({ accountName, statement }) => (
            <details key={statement.id}>
              <summary>
                {accountName} · {statement.from} – {statement.to} ·{' '}
                <StatusBadge
                  status={statement.status === 'staged' ? 'PENDING' : 'APPROVED'}
                  label={statement.status === 'staged' ? copy.customerReviewPending : copy.customerStatementImported}
                  size="sm"
                />
              </summary>
              <dl className="workspace-kv-list">
                <div><dt>{copy.customerStatementOpening}</dt><dd>{displayFormat.value(statement.openingBalance)}</dd></div>
                <div><dt>{copy.customerStatementClosing}</dt><dd>{displayFormat.value(statement.closingBalance)}</dd></div>
                <div><dt>{copy.fileChecksum}</dt><dd><code className="nidhi-hash-block">{statement.fileHash}</code></dd></div>
              </dl>
              {reviewer === 'checker' && statement.status === 'staged' && statement.fileHash && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() =>
                    void send(
                      {
                        command: 'confirmSyntheticStatement',
                        statementId: statement.id,
                        expectedHash: statement.fileHash,
                      },
                      copy.customerStatementImported,
                    )
                  }
                >
                  {copy.customerStatementConfirm}
                </button>
              )}
            </details>
          ))
        )}
      </div>
    </section>
  );
}
