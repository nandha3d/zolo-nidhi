'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState } from 'react';
import { ActionLink, DataTable, StatusBadge } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { NidhiFinancialStatements, StatementLine } from '@/lib/accounting/nidhiStatements';
import { NIDHI_CUSTOMER_FINANCE_API_PATH } from '@/lib/nidhi/edition';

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

function StatementTable({
  copy,
  rows,
  caption,
}: {
  copy: typeof en.nidhi;
  rows: StatementLine[];
  caption: string;
}) {
  const displayFormat = useWorkspaceFormats();
  return (
    <div className="workspace-subtable">
      <DataTable
        copy={copy}
        rows={rows}
        rowKey={(row) => row.id}
        caption={caption}
        pageSize={25}
        columns={[
          { key: 'code', label: copy.customerAccountCodeLabel, sortValue: (r) => r.code, render: (r) => <code>{r.code}</code> },
          { key: 'name', label: copy.customerAccountNameLabel, sortValue: (r) => r.name, render: (r) => r.name },
          {
            key: 'classType',
            label: copy.customerAccountClassLabel,
            sortValue: (r) => r.classType,
            render: (r) => formatAccountClass(copy, r.classType),
          },
          { key: 'debit', label: copy.customerDebitLabel, align: 'right', render: (r) => displayFormat.value(r.debit) },
          { key: 'credit', label: copy.customerCreditLabel, align: 'right', render: (r) => displayFormat.value(r.credit) },
          { key: 'netBalance', label: copy.customerNetBalanceLabel, align: 'right', render: (r) => displayFormat.value(r.netBalance) },
        ]}
      />
    </div>
  );
}

export default function CustomerStatementsPanel({
  copy,
  activeBranchId,
  asOf,
  canExport,
  statements,
  consolidatedStatements,
}: {
  copy: typeof en.nidhi;
  activeBranchId: string;
  asOf: string;
  canExport: boolean;
  statements: NidhiFinancialStatements;
  consolidatedStatements: NidhiFinancialStatements | null;
}) {
  const displayFormat = useWorkspaceFormats();
  const [consolidated, setConsolidated] = useState(false);
  const [subView, setSubView] = useState<'pl' | 'bs' | 'cashbook' | 'tb'>('pl');
  const active = consolidated && consolidatedStatements ? consolidatedStatements : statements;

  function statementUrl(kind: 'tb' | 'pl' | 'bs' | 'cashbook', format: 'csv' | 'pdf') {
    return `${NIDHI_CUSTOMER_FINANCE_API_PATH}?${new URLSearchParams({
      asOf,
      format,
      statement: kind,
      branchId: activeBranchId,
      ...(consolidated && consolidatedStatements ? { consolidated: '1' } : {}),
    })}`;
  }

  return (
    <section className="card workspace-panel" aria-labelledby="customer-statements-title">
      <div className="card-header">
        <div>
          <h2 id="customer-statements-title">{copy.customerStatementsTab}</h2>
          <p className="workspace-muted">
            {copy.customerMappingVersionLabel}: <code>{active.mappingVersion}</code> &middot; {copy.customerPendingCaSignoff}
          </p>
        </div>
        <div className="workspace-filters">
          {consolidatedStatements && (
            <label className="nidhi-modal-check-inline">
              <input
                type="checkbox"
                checked={consolidated}
                onChange={(e) => setConsolidated(e.target.checked)}
              />
              <span>{copy.customerConsolidatedToggle}</span>
            </label>
          )}
          {canExport && (
            <div className="workspace-row-actions">
              <ActionLink href={statementUrl(subView, 'pdf')} variant="primary-pill" size="sm" icon="picture_as_pdf">
                {copy.customerDownloadPdfBtn}
              </ActionLink>
              <ActionLink href={statementUrl(subView, 'csv')} variant="outline-pill" size="sm" icon="download">
                {copy.customerDownloadCsvBtn}
              </ActionLink>
            </div>
          )}
        </div>
      </div>

      <div className="nidhi-p4-filter-pills">
        <button
          type="button"
          className={`btn btn-sm ${subView === 'pl' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setSubView('pl')}
        >
          {copy.customerProfitAndLossTitle}
        </button>
        <button
          type="button"
          className={`btn btn-sm ${subView === 'bs' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setSubView('bs')}
        >
          {copy.customerBalanceSheetTitle}
        </button>
        <button
          type="button"
          className={`btn btn-sm ${subView === 'cashbook' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setSubView('cashbook')}
        >
          {copy.customerCashBankBookTitle}
        </button>
        <button
          type="button"
          className={`btn btn-sm ${subView === 'tb' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setSubView('tb')}
        >
          {copy.customerTrialBalanceTitle}
        </button>
      </div>

      {subView === 'pl' && (
        <div className="workspace-subtable">
          <dl className="workspace-kv-list">
            <div><dt>{copy.customerTotalIncomeLabel}</dt><dd>{active.profitAndLoss.totalIncome}</dd></div>
            <div><dt>{copy.customerTotalExpenseLabel}</dt><dd>{active.profitAndLoss.totalExpense}</dd></div>
            <div><dt>{copy.customerNetSurplusLabel}</dt><dd>{active.profitAndLoss.netSurplus}</dd></div>
          </dl>
          <StatementTable
            copy={copy}
            caption={copy.customerProfitAndLossTitle}
            rows={[...active.profitAndLoss.income, ...active.profitAndLoss.expense]}
          />
        </div>
      )}

      {subView === 'bs' && (
        <div className="workspace-subtable">
          <dl className="workspace-kv-list">
            <div><dt>{copy.customerTotalAssetsLabel}</dt><dd>{active.balanceSheet.totalAssets}</dd></div>
            <div><dt>{copy.customerCurrentYearSurplus}</dt><dd>{active.balanceSheet.currentYearSurplus}</dd></div>
            <div><dt>{copy.customerTotalLiabEquityLabel}</dt><dd>{active.balanceSheet.totalLiabilitiesAndEquity}</dd></div>
            <div>
              <dt>{copy.statusLabel}</dt>
              <dd>
                <StatusBadge
                  status={active.balanceSheet.isBalanced ? 'BALANCED' : 'FAILED'}
                  label={active.balanceSheet.isBalanced ? copy.customerBalancedLabel : copy.customerUnbalancedLabel}
                  size="sm"
                />
              </dd>
            </div>
          </dl>
          <StatementTable
            copy={copy}
            caption={copy.customerBalanceSheetTitle}
            rows={[...active.balanceSheet.assets, ...active.balanceSheet.liabilities, ...active.balanceSheet.equity]}
          />
        </div>
      )}

      {subView === 'cashbook' && (
        <div className="workspace-subtable">
          <dl className="workspace-kv-list">
            <div><dt>{copy.customerDebitLabel}</dt><dd>{displayFormat.value(active.cashBankBook.totalDebit)}</dd></div>
            <div><dt>{copy.customerCreditLabel}</dt><dd>{displayFormat.value(active.cashBankBook.totalCredit)}</dd></div>
            <div><dt>{copy.customerNetBalanceLabel}</dt><dd>{displayFormat.value(active.cashBankBook.netBalance)}</dd></div>
          </dl>
          <StatementTable
            copy={copy}
            caption={copy.customerCashBankBookTitle}
            rows={active.cashBankBook.rows}
          />
        </div>
      )}

      {subView === 'tb' && (
        <div className="workspace-subtable">
          <dl className="workspace-kv-list">
            <div><dt>{copy.customerDebitLabel}</dt><dd>{displayFormat.value(active.trialBalance.totalDebit)}</dd></div>
            <div><dt>{copy.customerCreditLabel}</dt><dd>{displayFormat.value(active.trialBalance.totalCredit)}</dd></div>
            <div>
              <dt>{copy.statusLabel}</dt>
              <dd>
                <StatusBadge
                  status={active.trialBalance.isBalanced ? 'BALANCED' : 'FAILED'}
                  label={active.trialBalance.isBalanced ? copy.customerBalancedLabel : copy.customerUnbalancedLabel}
                  size="sm"
                />
              </dd>
            </div>
          </dl>
          <StatementTable
            copy={copy}
            caption={copy.customerTrialBalanceTitle}
            rows={active.trialBalance.rows}
          />
        </div>
      )}

      {active.eliminations.applied && (
        <div className="workspace-subtable">
          <dl className="workspace-kv-list">
            <div><dt>{copy.customerConsolidatedToggle}</dt><dd>{active.eliminations.eliminatedAccounts.length}</dd></div>
            <div><dt>{copy.customerEliminationVariance}</dt><dd>{active.eliminations.eliminationVariance}</dd></div>
          </dl>
        </div>
      )}
    </section>
  );
}
