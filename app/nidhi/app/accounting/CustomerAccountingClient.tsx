'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { formRequestKey } from '@/components/nidhi/workflow/requestKey';

import { useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import CustomerBankGovernancePanel from '@/components/nidhi/CustomerBankGovernancePanel';
import EmbeddedComplianceSubmitter from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import type { BankReconCloseRecord, RegisteredBankAccount } from '@/lib/nidhi/banking/bankGovernance';
import {
  ActionButton,
  ActionLink,
  DashboardIllustration,
  DataTable,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PageHeader,
  SectionTabs,
  StatusBadge,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { listNidhiSyntheticStatements } from '@/lib/nidhi/banking/syntheticStatements';
import { NIDHI_CUSTOMER_ACCOUNTING_PATH, NIDHI_CUSTOMER_FINANCE_API_PATH } from '@/lib/nidhi/edition';
import CustomerBankStatements from './CustomerBankStatements';
import CustomerCalcTracePanel from './CustomerCalcTracePanel';
import CustomerLedgerControls from './CustomerLedgerControls';
import CustomerManualVoucherPanel from './CustomerManualVoucherPanel';
import CustomerStatementsPanel from './CustomerStatementsPanel';
import type { NidhiFinancialStatements } from '@/lib/accounting/nidhiStatements';

const subscribeToHydration = () => () => {};

type PayoutPreview = {
  eligible: { accountNumber: string; periodCutoff: string; netAmount: string }[];
  blocked: { accountNumber: string; reason: string }[];
};

type TallyManifestRow = {
  id: string;
  periodFrom: string;
  periodTo: string;
  voucherCount: number;
  totalDebit: string;
  totalCredit: string;
  fileHash: string;
};

type BankExportRow = {
  id: string;
  fileFormat: string;
  fileHash: string;
  controlCount: number;
  controlSum: string;
  exportedAt: string;
};

type BankLineRow = {
  id: string;
  postingDate: string;
  reference: string;
  description: string;
  direction: 'CREDIT' | 'DEBIT';
  amount: string;
  bankLabel: string;
};

type BankStatementSummaryRow = {
  id: string;
  bankLabel: string;
  fileName: string;
  fileFormat: string;
  from: string;
  to: string;
  openingBalance: string;
  closingBalance: string;
  status: string;
  lineCount: number;
  matchedCount: number;
  unmatchedCount: number;
};

type FinanceData = {
  statementAccounts: Awaited<ReturnType<typeof listNidhiSyntheticStatements>>;
  bankStatements: BankStatementSummaryRow[];
  asOf: string | null;
  tallyConfig?: { companyName: string | null };
  summary: {
    coaCount: number;
    openPeriods: number;
    totalDebit: string;
    totalCredit: string;
    isBalanced: boolean;
    payoutBatches: number;
    tallyManifests: number;
  };
  trialBalance: {
    id: string;
    code: string;
    name: string;
    classType: string;
    debit: string;
    credit: string;
  }[];
  periods: {
    id: string;
    periodKey: string;
    fiscalYear: string;
    status: string;
    pending: { id: string; action: string; note: string | null }[];
  }[];
  payoutBatches: {
    id: string;
    batchKey: string;
    payoutType: string;
    businessDate: string;
    status: string;
    payloadHash: string;
    itemCount: number;
    totalGross: string;
    totalTax: string;
    totalNet: string;
    attempts: {
      id: string;
      attemptNo: number;
      status: string;
      grossAmount: string;
      taxAmount: string;
      netAmount: string;
      beneficiaryName: string;
      financialEventId: string | null;
      splitSettlementEventId: string | null;
      splitReturnRef: string | null;
    }[];
  }[];
  bankExports: BankExportRow[];
  tallyManifests: TallyManifestRow[];
  withholdingPolicies: {
    id: string;
    policyCode: string;
    residencyType: string;
    ratePct: string;
    missingPanRatePct: string;
    thresholdAmount: string;
    appliesFrom: string;
    appliesUntil: string;
    legislationRef: string;
    evidenceHash: string | null;
    approved: boolean;
  }[];
  canApproveWithholding: boolean;
  canExportTrialBalance: boolean;
  policyDecisions: {
    id: string;
    command: string;
    subjectRef: string;
    status: string;
    consumed: boolean;
    evaluatedAt: string;
    payoutOutcome: { result: 'UNKNOWN' | 'FAILED'; observedOn: string; evidenceHash: string } | null;
    bankSplit: { phase: 'approval' | 'ledger'; bankLineId: string; attemptIds: string[] } | null;
    splitReturn: { eventId: string; businessDate: string; settlementLineId: string } | null;
  }[];
  bankLines: BankLineRow[];
  statements: NidhiFinancialStatements;
  consolidatedStatements: NidhiFinancialStatements | null;
  coaAccounts: {
    id: string;
    code: string;
    name: string;
    classType: string;
    subType: string | null;
    isSystem: boolean;
    isActive: boolean;
    postedLineCount: number;
    isRestrictedControl: boolean;
  }[];
  manualVouchers: {
    approvalId: string;
    entryId: string;
    amount: string;
    status: string;
    note: string | null;
    isOwnProposal: boolean;
    createdAt: string;
  }[];
  reconciliationDays: {
    businessDate: string;
    held: boolean;
    mismatchCount: number;
    orphanCount: number;
    checkedAt: string;
  }[];
  fyCarryForwards: {
    approvalId: string;
    fiscalYear: string;
    status: string;
    note: string | null;
    createdAt: string;
  }[];
  bankGovernance: {
    bankAccounts: RegisteredBankAccount[];
    reconciliations: BankReconCloseRecord[];
  };
};

type FinanceDecisionKind =
  | 'approvePayoutBatch'
  | 'confirmPayoutAttempt'
  | 'recordPayoutOutcome'
  | 'reverseEvent';

type AccountingTab = 'trialBalance' | 'statements' | 'vouchers' | 'calcTrace' | 'ledger' | 'bank' | 'payouts' | 'tally';

function normalizeAccountingTab(raw?: string): AccountingTab {
  switch (raw) {
    case 'trialBalance':
    case 'statements':
    case 'vouchers':
    case 'calcTrace':
    case 'ledger':
    case 'bank':
    case 'payouts':
    case 'tally':
      return raw;
    default:
      return 'trialBalance';
  }
}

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

export default function CustomerAccountingClient({
  copy,
  language,
  activeBranchId,
  businessDate,
  themeKey,
  reviewerRole,
  data,
  initialTab,
}: {
  copy: typeof en.nidhi;
  language: string;
  activeBranchId: string;
  businessDate: string;
  themeKey: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: FinanceData;
  initialTab?: string;
}) {
  const displayFormat = useWorkspaceFormats();
  const router = useRouter();
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const urlTab = normalizeAccountingTab(initialTab);
  const [activeTab, setActiveTab] = useState<AccountingTab>(urlTab);
  const [lastUrlTab, setLastUrlTab] = useState<AccountingTab>(urlTab);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [tbSearch, setTbSearch] = useState('');
  const [selectedLedgerAccountId, setSelectedLedgerAccountId] = useState('');
  const [payoutPreview, setPayoutPreview] = useState<PayoutPreview | null>(null);
  const [splitBankLineId, setSplitBankLineId] = useState('');
  const [splitAttemptIds, setSplitAttemptIds] = useState<string[]>([]);
  const [splitQuote, setSplitQuote] = useState<{ key: string; net: string } | null>(null);
  const [splitReturnLineId, setSplitReturnLineId] = useState('');
  const [decisionKind, setDecisionKind] = useState<FinanceDecisionKind>('approvePayoutBatch');
  const [dBatchId, setDBatchId] = useState(data.payoutBatches[0]?.id ?? '');
  const allAttempts = useMemo(
    () => data.payoutBatches.flatMap((b) => b.attempts.map((a) => ({ ...a, batchKey: b.batchKey, payoutType: b.payoutType }))),
    [data.payoutBatches],
  );
  const [dAttemptId, setDAttemptId] = useState(allAttempts[0]?.id ?? '');
  const [dDate, setDDate] = useState(businessDate);
  const [dOutcomeResult, setDOutcomeResult] = useState<'UNKNOWN' | 'FAILED' | ''>('');
  const [dEventId, setDEventId] = useState(allAttempts.find((a) => a.financialEventId)?.financialEventId ?? '');
  const [dSourceRef, setDSourceRef] = useState('');

  // Modal states (UI-7)
  const [matchLineTarget, setMatchLineTarget] = useState<BankLineRow | null>(null);
  const [withholdingModalOpen, setWithholdingModalOpen] = useState(false);
  const [payoutBatchModalOpen, setPayoutBatchModalOpen] = useState(false);
  const [confirmAttemptTarget, setConfirmAttemptTarget] = useState<(typeof allAttempts)[number] | null>(null);
  const [outcomeAttemptTarget, setOutcomeAttemptTarget] = useState<(typeof allAttempts)[number] | null>(null);
  const [returnAttemptTarget, setReturnAttemptTarget] = useState<(typeof allAttempts)[number] | null>(null);
  const [tallyExportModalOpen, setTallyExportModalOpen] = useState(false);
  const [tallySettingsModalOpen, setTallySettingsModalOpen] = useState(false);
  const [manifestDetailTarget, setManifestDetailTarget] = useState<TallyManifestRow | null>(null);
  const [bankExportDetailTarget, setBankExportDetailTarget] = useState<BankExportRow | null>(null);

  if (urlTab !== lastUrlTab) {
    setLastUrlTab(urlTab);
    setActiveTab(urlTab);
  }

  function switchTab(next: AccountingTab) {
    setActiveTab(next);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', next);
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }

  function drillToLedger(accountId: string) {
    setSelectedLedgerAccountId(accountId);
    switchTab('ledger');
  }

  const numbers = useWorkspaceFormats().numbers;
  const isChecker = reviewerRole === 'checker';
  const isMaker = reviewerRole === 'maker';
  const activeDecisions = useMemo(
    () => data.policyDecisions.filter((d) => !d.consumed && d.status === 'ALLOW'),
    [data.policyDecisions],
  );
  const debitBankLines = useMemo(
    () => data.bankLines.filter((l) => l.direction === 'DEBIT'),
    [data.bankLines],
  );
  const creditBankLines = useMemo(
    () => data.bankLines.filter((l) => l.direction === 'CREDIT'),
    [data.bankLines],
  );
  const filteredTrialBalance = useMemo(() => {
    const q = tbSearch.trim().toLowerCase();
    if (!q) return data.trialBalance;
    return data.trialBalance.filter(
      (row) => row.code.toLowerCase().includes(q) || row.name.toLowerCase().includes(q),
    );
  }, [data.trialBalance, tbSearch]);

  const splitKey = JSON.stringify([activeBranchId, splitBankLineId, splitAttemptIds]);
  const splitReturnLines = creditBankLines.filter((line) =>
    allAttempts.some((attempt) => attempt.status === 'CONFIRMED' && attempt.splitReturnRef === line.reference));
  const selectedSplitReturn = splitReturnLines.find((line) => line.id === splitReturnLineId);
  const originalSplit = allAttempts.find((attempt) => attempt.splitReturnRef === selectedSplitReturn?.reference);
  const splitPairs = activeDecisions.flatMap((approval) => {
    if (approval.bankSplit?.phase !== 'approval') return [];
    const selection = approval.bankSplit;
    const line = debitBankLines.find((item) => item.id === selection.bankLineId);
    const posting = activeDecisions.find((decision) => decision.subjectRef === approval.subjectRef &&
      decision.bankSplit?.phase === 'ledger' && decision.bankSplit.bankLineId === selection.bankLineId &&
      JSON.stringify(decision.bankSplit.attemptIds) === JSON.stringify(selection.attemptIds));
    return line && posting ? [{ approval, posting, selection, line }] : [];
  });

  function artifactLink(artifact: 'bank' | 'tally' | 'tally-ledgers', id?: string) {
    const params = new URLSearchParams({ artifact, branchId: activeBranchId, ...(id ? { id } : {}) });
    return `${NIDHI_CUSTOMER_FINANCE_API_PATH}?${params}`;
  }

  async function sendFinanceCommand(payload: Record<string, unknown>, message = copy.dividendSaved, preview?: (value: unknown) => void) {
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_FINANCE_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || copy.readError);
      if (preview) {
        preview(json.data);
        return;
      }
      if (payload.command === 'previewPeriodicPayouts') {
        setPayoutPreview(json.data as PayoutPreview);
        return;
      }
      if (payload.command === 'quoteBankSplit') {
        setSplitQuote({ key: splitKey, net: json.data.draft.components.net });
        return;
      }
      setNotice({ error: false, message });
      router.refresh();
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
    } finally {
      setBusy(false);
    }
  }

  async function exportTally(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    await sendFinanceCommand(
      {
        command: 'exportTallyManifest',
        manifest: {
          from: String(fd.get('from') ?? businessDate),
          to: String(fd.get('to') ?? businessDate),
        },
      },
      copy.customerExportFileReady,
    );
    setTallyExportModalOpen(false);
  }

  async function saveTallySettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    await sendFinanceCommand(
      {
        command: 'updateTallySettings',
        tallyCompanyName: String(fd.get('tallyCompanyName') ?? '').trim(),
      },
      copy.tallySettingsSaved,
    );
    setTallySettingsModalOpen(false);
  }

  async function handleManualBankMatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!matchLineTarget) return;
    const fd = new FormData(event.currentTarget);
    await sendFinanceCommand(
      {
        command: 'manualMatchBankLine',
        lineId: matchLineTarget.id,
        targetType: String(fd.get('targetType') ?? 'BANK_CHARGE'),
        targetRef: String(fd.get('targetRef') ?? '').trim(),
        reason: String(fd.get('reason') ?? '').trim(),
      },
      copy.manualBankMatchAction,
    );
    setMatchLineTarget(null);
  }

  const trialBalanceCsvUrl = `${NIDHI_CUSTOMER_FINANCE_API_PATH}?${new URLSearchParams({
    asOf: data.asOf ?? businessDate,
    format: 'csv',
    branchId: activeBranchId,
  })}`;
  const trialBalancePdfUrl = `${NIDHI_CUSTOMER_FINANCE_API_PATH}?${new URLSearchParams({
    asOf: data.asOf ?? businessDate,
    format: 'pdf',
    branchId: activeBranchId,
  })}`;

  const metrics: MetricItem[] = [
    { id: 'coa', label: copy.customerCoaTitle, value: numbers.format(data.summary.coaCount), icon: 'account_balance', tone: 'primary', onClick: () => switchTab('vouchers') },
    { id: 'periods', label: copy.customerOpenPeriodsLabel, value: numbers.format(data.summary.openPeriods), icon: 'event_note', tone: 'info', onClick: () => switchTab('ledger') },
    {
      id: 'tb',
      label: copy.customerTrialBalanceTitle,
      value: data.summary.isBalanced ? copy.customerBalancedLabel : copy.customerUnbalancedLabel,
      icon: 'balance',
      tone: data.summary.isBalanced ? 'success' : 'danger',
      onClick: () => switchTab('trialBalance'),
    },
    { id: 'tally', label: copy.bankingAndTally, value: numbers.format(data.summary.tallyManifests), icon: 'description', tone: 'warning', onClick: () => switchTab('tally') },
  ];

  return (
    <div className="workspace-stack">
      <PageHeader
        as="h1"
        variant="banner"
        size="sm"
        title={copy.customerNavAccounting}
        subtitle={`${copy.customerTrialBalanceTitle} · ${data.asOf ?? businessDate}`}
        leading={<DashboardIllustration variant="ledger-pulse" size="sm" />}
        actions={data.canExportTrialBalance ? (
          <div className="workspace-row-actions">
            <ActionLink href={trialBalancePdfUrl} variant="primary-pill" size="sm" icon="picture_as_pdf">
              {copy.customerDownloadPdfBtn}
            </ActionLink>
            <ActionLink href={trialBalanceCsvUrl} variant="outline-pill" size="sm" icon="download">
              {copy.customerDownloadCsvBtn}
            </ActionLink>
          </div>
        ) : undefined}
      />

      {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}

      <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.customerNavAccounting} />

      <SectionTabs
        ariaLabel={copy.customerNavAccounting}
        activeTab={activeTab}
        onChange={switchTab}
        tabs={[
          { id: 'trialBalance', label: copy.customerTrialBalanceTitle, count: data.trialBalance.length, icon: 'balance' },
          { id: 'statements', label: copy.customerStatementsTab, icon: 'assessment' },
          { id: 'vouchers', label: copy.customerVouchersTab, count: data.manualVouchers.length, icon: 'receipt_long' },
          { id: 'calcTrace', label: copy.customerCalcTraceTab, icon: 'calculate' },
          { id: 'ledger', label: copy.customerCoaTitle, count: data.summary.coaCount, icon: 'menu_book' },
          { id: 'bank', label: copy.customerBankSplitTitle, count: data.bankLines.length, icon: 'account_balance' },
          { id: 'payouts', label: copy.payouts, count: data.payoutBatches.length, icon: 'payments' },
          { id: 'tally', label: copy.bankingAndTally, count: data.summary.tallyManifests, icon: 'description' },
        ]}
      />

      {activeTab === 'trialBalance' && (
        <section className="card workspace-panel" aria-labelledby="customer-trial-balance-title">
          <div className="card-header">
            <h2 id="customer-trial-balance-title">{copy.customerTrialBalanceTitle}</h2>
            <div className="workspace-filters">
              <form method="get" action={NIDHI_CUSTOMER_ACCOUNTING_PATH} className="workspace-inline-form">
                <input type="hidden" name="branch" value={activeBranchId} />
                <input type="hidden" name="lang" value={language} />
                <input type="hidden" name="theme" value={themeKey} />
                <input type="date" name="asOf" aria-label={copy.customerLoadComplianceReport} className="form-control" defaultValue={data.asOf ?? businessDate} max={businessDate} required />
                <button type="submit" className="btn btn-secondary btn-sm">{copy.customerLoadComplianceReport}</button>
              </form>
              <StatusBadge
                status={data.summary.isBalanced ? 'BALANCED' : 'FAILED'}
                label={`${data.summary.totalDebit} / ${data.summary.totalCredit}`}
                size="sm"
              />
            </div>
          </div>
          <DataTable
            copy={copy}
            rows={filteredTrialBalance}
            rowKey={(row) => row.id}
            caption={copy.customerTrialBalanceTitle}
            pageSize={25}
            toolbar={
              <div className="nidhi-p2-toolbar">
                <input
                  type="search"
                  className="form-control"
                  value={tbSearch}
                  onChange={(e) => setTbSearch(e.target.value)}
                  placeholder={copy.accountingFilterSearchPlaceholder}
                  aria-label={copy.accountingFilterSearchPlaceholder}
                />
              </div>
            }
            columns={[
              { key: 'code', label: copy.customerAccountCodeLabel, sortValue: (r) => r.code, render: (r) => <code>{r.code}</code> },
              { key: 'name', label: copy.customerAccountNameLabel, sortValue: (r) => r.name, render: (r) => r.name },
              { key: 'classType', label: copy.customerAccountClassLabel, sortValue: (r) => r.classType, render: (r) => formatAccountClass(copy, r.classType) },
              { key: 'debit', label: copy.customerDebitLabel, align: 'right', render: (r) => displayFormat.value(r.debit) },
              { key: 'credit', label: copy.customerCreditLabel, align: 'right', render: (r) => displayFormat.value(r.credit) },
              {
                key: 'actions',
                label: copy.customerActionsLabel,
                render: (r) => (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => drillToLedger(r.id)}
                  >
                    {copy.accountingDrillToLedgerBtn}
                  </button>
                ),
              },
            ]}
          />
        </section>
      )}

      {activeTab === 'statements' && (
        <CustomerStatementsPanel
          copy={copy}
          activeBranchId={activeBranchId}
          asOf={data.asOf ?? businessDate}
          canExport={data.canExportTrialBalance}
          statements={data.statements}
          consolidatedStatements={data.consolidatedStatements}
        />
      )}

      {activeTab === 'vouchers' && (
        <CustomerManualVoucherPanel
          copy={copy}
          businessDate={businessDate}
          reviewerRole={reviewerRole}
          busy={busy || !ready}
          coaAccounts={data.coaAccounts}
          manualVouchers={data.manualVouchers}
          reconciliationDays={data.reconciliationDays}
          fyCarryForwards={data.fyCarryForwards}
          send={sendFinanceCommand}
        />
      )}

      {activeTab === 'calcTrace' && (
        <CustomerCalcTracePanel
          copy={copy}
          businessDate={businessDate}
          busy={busy || !ready}
          send={sendFinanceCommand}
        />
      )}

      {activeTab === 'ledger' && (
        <CustomerLedgerControls
          key={`${activeBranchId}:${data.asOf ?? businessDate}`}
          copy={copy}
          data={data}
          branchId={activeBranchId}
          asOf={data.asOf ?? businessDate}
          reviewer={reviewerRole}
          busy={busy || !ready}
          initialAccountId={selectedLedgerAccountId || undefined}
          send={sendFinanceCommand}
        />
      )}

      {activeTab === 'bank' && (
        <div className="workspace-stack">
          <section className="card workspace-panel" aria-labelledby="customer-unmatched-bank-lines-title">
            <div className="card-header">
              <h2 id="customer-unmatched-bank-lines-title">{copy.unmatchedBankLinesTitle}</h2>
            </div>
            <DataTable
              copy={copy}
              rows={data.bankLines}
              rowKey={(l) => l.id}
              caption={copy.unmatchedBankLinesTitle}
              pageSize={15}
              columns={[
                { key: 'date', label: copy.opsValueDate, sortValue: (l) => l.postingDate, render: (l) => displayFormat.calendarValue(l.postingDate) },
                { key: 'bank', label: copy.customerBankAccountLabel, sortValue: (l) => l.bankLabel, render: (l) => l.bankLabel },
                { key: 'ref', label: copy.opsRequestRef, render: (l) => <code>{l.reference}</code> },
                { key: 'dir', label: copy.customerAccountClassLabel, render: (l) => <StatusBadge status={l.direction === 'CREDIT' ? 'IN' : 'OUT'} label={l.direction === 'CREDIT' ? copy.customerCreditLabel : copy.customerDebitLabel} size="sm" /> },
                { key: 'amount', label: copy.quoteTotalDue, align: 'right', render: (l) => displayFormat.value(l.amount) },
                {
                  key: 'actions',
                  label: copy.customerActionsLabel,
                  render: (l) =>
                    isChecker ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy || !ready}
                        onClick={() => setMatchLineTarget(l)}
                      >
                        {copy.manualBankMatchBtn}
                      </button>
                    ) : (
                      <span>—</span>
                    ),
                },
              ]}
            />
          </section>

          <section className="card workspace-panel" aria-labelledby="customer-imported-bank-statements-title">
            <div className="card-header">
              <h2 id="customer-imported-bank-statements-title">{copy.customerStatementImported}</h2>
            </div>
            <DataTable
              copy={copy}
              rows={data.bankStatements}
              rowKey={(s) => s.id}
              caption={copy.customerStatementImported}
              emptyTitle={copy.uiNoRecords}
              columns={[
                { key: 'bank', label: copy.customerBankAccountLabel, sortValue: (s) => s.bankLabel, render: (s) => s.bankLabel },
                {
                  key: 'file',
                  label: copy.customerStatementFile,
                  sortValue: (s) => s.fileName,
                  render: (s) => (
                    <div>
                      <div className="workspace-cell-primary">{s.fileName}</div>
                      <div className="workspace-cell-secondary">{s.from} – {s.to} · {s.fileFormat}</div>
                    </div>
                  ),
                },
                { key: 'open', label: copy.customerStatementOpening, align: 'right', render: (s) => s.openingBalance },
                { key: 'close', label: copy.customerStatementClosing, align: 'right', render: (s) => s.closingBalance },
                {
                  key: 'lines',
                  label: copy.itemCount,
                  align: 'right',
                  sortValue: (s) => s.lineCount,
                  render: (s) => `${s.matchedCount}/${s.lineCount}`,
                },
                {
                  key: 'status',
                  label: copy.statusLabel,
                  sortValue: (s) => s.status,
                  render: (s) => (
                    <StatusBadge
                      status={s.status === 'staged' ? 'PENDING' : 'APPROVED'}
                      label={s.status === 'staged' ? copy.customerReviewPending : copy.customerStatementImported}
                      size="sm"
                    />
                  ),
                },
              ]}
            />
          </section>

          <CustomerBankGovernancePanel
            copy={copy}
            reviewerRole={reviewerRole}
            ready={ready}
            businessDate={businessDate}
            bankAccounts={data.bankGovernance.bankAccounts}
            reconciliations={data.bankGovernance.reconciliations}
            runFinanceCommand={async (payload, successMsg) => {
              await sendFinanceCommand(payload, successMsg);
            }}
          />

          <CustomerBankStatements
            key={activeBranchId}
            copy={copy}
            accounts={data.statementAccounts}
            reviewer={reviewerRole}
            busy={busy || !ready}
            send={sendFinanceCommand}
          />

          {(isMaker || isChecker) && (
            <section className="card workspace-panel" aria-labelledby="customer-bank-split-title">
              <div className="card-header">
                <h2 id="customer-bank-split-title">{copy.customerBankSplitTitle}</h2>
              </div>
              {isMaker && (
                <>
                  <div className="workspace-form-grid">
                    <label className="workspace-field">
                      <span>{copy.customerBankLineLabel}</span>
                      <select
                        name="splitBankLine"
                        className="form-control"
                        value={splitBankLineId}
                        onChange={(event) => setSplitBankLineId(event.target.value)}
                      >
                        <option value="">{copy.customerNone}</option>
                        {debitBankLines.map((line) => (
                          <option key={line.id} value={line.id}>
                            {line.reference} · {displayFormat.calendarValue(line.postingDate)} · {displayFormat.value(line.amount)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="workspace-field">
                      <span>{copy.payouts}</span>
                      <select
                        name="splitAttempts"
                        className="form-control"
                        multiple
                        value={splitAttemptIds}
                        onChange={(event) =>
                          setSplitAttemptIds(Array.from(event.target.selectedOptions, (option) => option.value))
                        }
                      >
                        {allAttempts
                          .filter((attempt) => attempt.payoutType !== 'DIVIDEND' && ['EXPORTED', 'UNKNOWN'].includes(attempt.status))
                          .map((attempt) => (
                            <option key={attempt.id} value={attempt.id}>
                              {attempt.batchKey} #{attempt.attemptNo} · {displayFormat.value(attempt.netAmount)}
                            </option>
                          ))}
                      </select>
                    </label>
                    <div className="workspace-form-actions">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy || !ready || !splitBankLineId || splitAttemptIds.length < 2}
                        onClick={() =>
                          void sendFinanceCommand({
                            command: 'quoteBankSplit',
                            bankLineId: splitBankLineId,
                            attemptIds: splitAttemptIds,
                          })
                        }
                      >
                        {copy.customerCollectionQuoteTitle}
                      </button>
                    </div>
                  </div>
                  {splitQuote?.key === splitKey && (
                    <>
                      <p className="workspace-muted" role="status">
                        {copy.customerCollectionAmountLabel} · {displayFormat.value(splitQuote.net)}
                      </p>
                      {(['approval', 'ledger'] as const).map((phase) => (
                        <EmbeddedComplianceSubmitter
                          key={phase}
                          copy={copy}
                          language={language}
                          activeBranchId={activeBranchId}
                          reviewerRole={reviewerRole}
                          title={phase === 'approval' ? copy.customerSplitApproveTerms : copy.customerSplitApprovePosting}
                          targetKind="bankSplitSettle"
                          businessRef={splitBankLineId}
                          target={{ phase, bankLineId: splitBankLineId, attemptIds: splitAttemptIds }}
                          onRecorded={() => router.refresh()}
                        />
                      ))}
                    </>
                  )}
                </>
              )}
              {isChecker &&
                (splitPairs.length === 0 ? (
                  <p className="workspace-muted">{copy.customerNoPolicyDecisions}</p>
                ) : (
                  splitPairs.map(({ approval, posting, selection, line }) => (
                    <div className="workspace-row-actions" key={approval.id}>
                      <span>{line.reference} · {displayFormat.calendarValue(line.postingDate)} · {displayFormat.value(line.amount)}</span>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || !ready}
                        onClick={() =>
                          void sendFinanceCommand({
                            command: 'settleBankSplit',
                            bankLineId: selection.bankLineId,
                            attemptIds: selection.attemptIds,
                            approvalDecisionId: approval.id,
                            decisionId: posting.id,
                          })
                        }
                      >
                        {copy.customerSettleBankSplit}
                      </button>
                    </div>
                  ))
                ))}
              {isMaker && splitReturnLines.length > 0 && (
                <div className="workspace-subtable">
                  <label className="workspace-field">
                    <span>{copy.customerRecordReturnBtn}</span>
                    <select
                      className="form-control"
                      value={splitReturnLineId}
                      onChange={(event) => setSplitReturnLineId(event.target.value)}
                    >
                      <option value="">{copy.customerNone}</option>
                      {splitReturnLines.map((line) => (
                        <option key={line.id} value={line.id}>
                          {line.reference} · {displayFormat.value(line.amount)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <EmbeddedComplianceSubmitter
                    copy={copy}
                    language={language}
                    activeBranchId={activeBranchId}
                    reviewerRole={reviewerRole}
                    title={copy.customerRecordReturnBtn}
                    targetKind="reverseEvent"
                    businessRef={selectedSplitReturn?.reference}
                    target={
                      selectedSplitReturn && originalSplit?.splitSettlementEventId
                        ? {
                            originalEventId: originalSplit.splitSettlementEventId,
                            sourceRef: selectedSplitReturn.reference,
                            sequence: 1,
                            businessDate: selectedSplitReturn.postingDate,
                            settlementLineId: selectedSplitReturn.id,
                          }
                        : null
                    }
                    onRecorded={() => router.refresh()}
                  />
                </div>
              )}
              {isChecker &&
                activeDecisions.flatMap((decision) => {
                  const original = decision.splitReturn;
                  const line = original && splitReturnLines.find((item) => item.id === original.settlementLineId);
                  return line && original
                    ? [
                        <div className="workspace-row-actions" key={decision.id}>
                          <span>{line.reference} · {displayFormat.calendarValue(line.postingDate)} · {displayFormat.value(line.amount)}</span>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={busy || !ready}
                            onClick={() =>
                              void sendFinanceCommand({
                                command: 'returnBankSplit',
                                ...original,
                                decisionId: decision.id,
                              })
                            }
                          >
                            {copy.customerRecordReturnBtn}
                          </button>
                        </div>,
                      ]
                    : [];
                })}
            </section>
          )}
        </div>
      )}

      {activeTab === 'payouts' && (
        <div className="workspace-stack">
          {isMaker && (
            <section className="card workspace-panel" aria-labelledby="customer-finance-policy-decision-title">
              <div className="card-header">
                <h2 id="customer-finance-policy-decision-title">{copy.wp28SubmitForReviewBtn}</h2>
              </div>
              <div className="nidhi-compact-form-grid nidhi-compact-form-grid--2">
                <label className="workspace-field">
                  <span>{copy.customerPhaseLabel}</span>
                  <select
                    name="financeDecisionKind"
                    className="form-control"
                    value={decisionKind}
                    onChange={(e) => setDecisionKind(e.target.value as FinanceDecisionKind)}
                  >
                    <option value="approvePayoutBatch">{copy.payouts}</option>
                    <option value="confirmPayoutAttempt">{copy.customerConfirmPayoutBtn}</option>
                    <option value="recordPayoutOutcome">{copy.customerRecordPayoutOutcome}</option>
                    <option value="reverseEvent">{copy.customerRecordReturnBtn}</option>
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.opsValueDate}</span>
                  <input name="financeDecisionDate" type="date" className="form-control" value={dDate} onChange={(e) => setDDate(e.target.value)} />
                </label>
                {decisionKind === 'approvePayoutBatch' && (
                  <label className="workspace-field nidhi-field-span-all">
                    <span>{copy.payoutBatchKey}</span>
                    <select name="dBatchId" className="form-control" value={dBatchId} onChange={(e) => setDBatchId(e.target.value)}>
                      <option value="">{copy.customerNone}</option>
                      {data.payoutBatches.map((b) => (
                        <option key={b.id} value={b.id}>{b.batchKey} ({b.status} · {displayFormat.value(b.totalNet)})</option>
                      ))}
                    </select>
                  </label>
                )}
                {(decisionKind === 'confirmPayoutAttempt' || decisionKind === 'recordPayoutOutcome') && (
                  <label className="workspace-field">
                    <span>{copy.payouts}</span>
                    <select name="dAttemptId" className="form-control" value={dAttemptId} onChange={(e) => setDAttemptId(e.target.value)}>
                      <option value="">{copy.customerNone}</option>
                      {allAttempts
                        .filter((attempt) => decisionKind !== 'recordPayoutOutcome' || ['EXPORTED', 'UNKNOWN'].includes(attempt.status))
                        .map((a) => (
                          <option key={a.id} value={a.id}>{a.batchKey} #{a.attemptNo} ({displayFormat.value(a.netAmount)} · {a.status})</option>
                        ))}
                    </select>
                  </label>
                )}
                {decisionKind === 'recordPayoutOutcome' && (
                  <label className="workspace-field">
                    <span>{copy.statusLabel}</span>
                    <select
                      name="dOutcomeResult"
                      className="form-control"
                      value={dOutcomeResult}
                      onChange={(e) => setDOutcomeResult(e.target.value as typeof dOutcomeResult)}
                    >
                      <option value="">{copy.customerNone}</option>
                      <option value="UNKNOWN">{copy.customerPayoutOutcomeUnknown}</option>
                      <option value="FAILED">{copy.customerPayoutOutcomeFailed}</option>
                    </select>
                  </label>
                )}
                {decisionKind === 'reverseEvent' && (
                  <>
                    <label className="workspace-field">
                      <span>{copy.customerContributionEventLabel}</span>
                      <select name="dEventId" className="form-control" value={dEventId} onChange={(e) => setDEventId(e.target.value)}>
                        <option value="">{copy.customerNone}</option>
                        {allAttempts
                          .filter((a) => a.financialEventId)
                          .map((a) => (
                            <option key={a.id} value={a.financialEventId!}>{a.batchKey} #{a.attemptNo} ({displayFormat.value(a.netAmount)})</option>
                          ))}
                      </select>
                    </label>
                    <label className="workspace-field">
                      <span>{copy.opsRequestRef}</span>
                      <input name="dSourceRef" className="form-control" value={dSourceRef} onChange={(e) => setDSourceRef(e.target.value)} />
                    </label>
                  </>
                )}
              </div>
              <div className="workspace-subtable">
                <EmbeddedComplianceSubmitter
                  key={decisionKind}
                  copy={copy}
                  language={language}
                  activeBranchId={activeBranchId}
                  reviewerRole={reviewerRole}
                  title={copy.wp28SubmitForReviewBtn}
                  targetKind={decisionKind}
                  evidenceHashField={decisionKind === 'recordPayoutOutcome' ? 'evidenceHash' : undefined}
                  businessRef={decisionKind === 'approvePayoutBatch' ? dBatchId : dAttemptId || dSourceRef}
                  target={(() => {
                    if (decisionKind === 'approvePayoutBatch') {
                      return dBatchId ? { batchId: dBatchId } : null;
                    }
                    if (decisionKind === 'confirmPayoutAttempt') {
                      return dAttemptId ? { attemptId: dAttemptId, businessDate: dDate } : null;
                    }
                    if (decisionKind === 'recordPayoutOutcome') {
                      return dAttemptId && dOutcomeResult
                        ? { attemptId: dAttemptId, result: dOutcomeResult, observedOn: dDate }
                        : null;
                    }
                    return dEventId && dSourceRef.trim()
                      ? { originalEventId: dEventId, sourceRef: dSourceRef.trim(), sequence: 1, businessDate: dDate }
                      : null;
                  })()}
                  onRecorded={() => router.refresh()}
                />
              </div>
            </section>
          )}

          {(isMaker || data.canApproveWithholding) && (
            <section className="card workspace-panel" aria-labelledby="customer-withholding-policy-title">
              <div className="card-header">
                <h2 id="customer-withholding-policy-title">{copy.customerWithholdingPolicy}</h2>
                {isMaker && (
                  <ActionButton
                    type="button"
                    variant="outline-pill"
                    size="sm"
                    icon="add"
                    disabled={busy || !ready}
                    onClick={() => setWithholdingModalOpen(true)}
                  >
                    {copy.withholdingProposeModalTitle}
                  </ActionButton>
                )}
              </div>
              <DataTable
                copy={copy}
                rows={data.withholdingPolicies}
                rowKey={(p) => p.id}
                caption={copy.customerWithholdingPolicy}
                pageSize={10}
                columns={[
                  { key: 'code', label: copy.customerWithholdingPolicyCode, render: (p) => <code>{p.policyCode}</code> },
                  { key: 'res', label: copy.customerWithholdingResidency, render: (p) => (p.residencyType === 'RESIDENT' ? copy.customerWithholdingResident : copy.customerWithholdingNonResident) },
                  { key: 'thr', label: copy.customerWithholdingThreshold, align: 'right', render: (p) => displayFormat.value(p.thresholdAmount) },
                  { key: 'rate', label: copy.customerWithholdingRate, align: 'right', render: (p) => `${p.ratePct}%` },
                  { key: 'status', label: copy.statusLabel, render: (p) => <StatusBadge status={p.approved ? 'APPROVED' : 'PENDING'} label={p.approved ? copy.policyApproved : copy.policyPending} size="sm" /> },
                  {
                    key: 'actions',
                    label: copy.customerActionsLabel,
                    render: (p) =>
                      data.canApproveWithholding && !p.approved ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy || !ready}
                          onClick={() => void sendFinanceCommand({ command: 'approveWithholdingPolicy', policyId: p.id })}
                        >
                          {copy.approveButton}
                        </button>
                      ) : (
                        <span>—</span>
                      ),
                  },
                ]}
              />
            </section>
          )}

          <section className="card workspace-panel" aria-labelledby="customer-payout-batches-title">
            <div className="card-header">
              <h2 id="customer-payout-batches-title">{copy.payouts}</h2>
              {isMaker && (
                <ActionButton
                  type="button"
                  variant="primary-pill"
                  size="sm"
                  icon="add"
                  disabled={busy || !ready}
                  onClick={() => {
                    setPayoutPreview(null);
                    setPayoutBatchModalOpen(true);
                  }}
                >
                  {copy.customerCreatePayoutBatchBtn}
                </ActionButton>
              )}
            </div>

            <DataTable
              copy={copy}
              rows={data.payoutBatches}
              rowKey={(b) => b.id}
              caption={copy.payouts}
              emptyTitle={copy.noPayoutBatches}
              pageSize={10}
              columns={[
                { key: 'batch', label: copy.payoutBatchKey, render: (b) => `${b.batchKey} (${b.payoutType})` },
                { key: 'count', label: copy.itemCount, align: 'right', render: (b) => numbers.format(b.itemCount) },
                { key: 'net', label: copy.netPayable, align: 'right', render: (b) => displayFormat.value(b.totalNet) },
                { key: 'status', label: copy.statusLabel, render: (b) => <StatusBadge status={b.status} size="sm" /> },
                ...(isChecker
                  ? [
                      {
                        key: 'actions',
                        label: copy.customerActionsLabel,
                        render: (b: FinanceData['payoutBatches'][number]) => (
                          <div className="nidhi-acc-actions-cell">
                            {b.status === 'DRAFT' && (
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busy || !ready}
                                onClick={() =>
                                  void sendFinanceCommand({
                                    command: 'approvePayoutBatch',
                                    batchId: b.id,
                                    expectedPayloadHash: b.payloadHash,
                                    ...(b.payoutType === 'DIVIDEND' ? { payoutType: 'DIVIDEND' } : {}),
                                  })
                                }
                              >
                                {copy.approveButton}
                              </button>
                            )}
                            {b.status === 'APPROVED' && (
                              <button
                                type="button"
                                className="btn btn-outline btn-sm"
                                disabled={busy || !ready}
                                onClick={() =>
                                  void sendFinanceCommand(
                                    {
                                      command: 'exportBankPayout',
                                      payoutBatchId: b.id,
                                      ...(b.payoutType === 'DIVIDEND' ? { payoutType: 'DIVIDEND' } : {}),
                                    },
                                    copy.customerExportFileReady,
                                  )
                                }
                              >
                                {copy.customerCreateBankFile}
                              </button>
                            )}
                          </div>
                        ),
                      },
                    ]
                  : []),
              ]}
            />

            {allAttempts.length > 0 && (
              <div className="nidhi-acc-section-gap">
                <DataTable
                  copy={copy}
                  rows={allAttempts}
                  rowKey={(a) => a.id}
                  caption={copy.payouts}
                  pageSize={15}
                  columns={[
                    { key: 'attempt', label: copy.payoutBatchKey, render: (a) => `${a.batchKey} #${a.attemptNo} · ${a.beneficiaryName}` },
                    { key: 'net', label: copy.netPayable, align: 'right', render: (a) => displayFormat.value(a.netAmount) },
                    { key: 'status', label: copy.statusLabel, render: (a) => <StatusBadge status={a.status} size="sm" /> },
                    {
                      key: 'actions',
                      label: copy.customerActionsLabel,
                      render: (a) => (
                        <div className="nidhi-acc-actions-cell">
                          {isChecker && ['CREATED', 'EXPORTED', 'UNKNOWN'].includes(a.status) && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => setConfirmAttemptTarget(a)}
                            >
                              {copy.customerConfirmPayoutBtn}
                            </button>
                          )}
                          {isChecker && ['EXPORTED', 'UNKNOWN'].includes(a.status) && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => setOutcomeAttemptTarget(a)}
                            >
                              {copy.customerRecordPayoutOutcome}
                            </button>
                          )}
                          {isChecker && a.status === 'CONFIRMED' && !a.splitSettlementEventId && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => setReturnAttemptTarget(a)}
                            >
                              {copy.customerRecordReturnBtn}
                            </button>
                          )}
                          {isMaker && a.status === 'FAILED' && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy || !ready}
                              onClick={() =>
                                void sendFinanceCommand({
                                  command: 'createPayoutRetryBatch',
                                  failedAttemptId: a.id,
                                  batchKey: `${a.batchKey}-retry`,
                                  businessDate,
                                })
                              }
                            >
                              {copy.customerRetryPayoutBtn}
                            </button>
                          )}
                        </div>
                      ),
                    },
                  ]}
                />
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === 'tally' && (
        <div className="workspace-stack">
          <section className="card workspace-panel" aria-labelledby="customer-tally-export-title">
            <div className="card-header">
              <h2 id="customer-tally-export-title">{copy.bankingAndTally}</h2>
              {isChecker && (
                <div className="nidhi-acc-actions-cell">
                  <ActionLink href={artifactLink('tally-ledgers')} variant="outline-pill" size="sm" icon="download">
                    {copy.tallyDownloadLedgersBtn}
                  </ActionLink>
                  <ActionButton
                    type="button"
                    variant="primary-pill"
                    size="sm"
                    icon="description"
                    disabled={busy || !ready}
                    onClick={() => setTallyExportModalOpen(true)}
                  >
                    {copy.customerExportTallyBtn}
                  </ActionButton>
                </div>
              )}
            </div>

            <div className="nidhi-tally-config-bar">
              <div className="nidhi-tally-config-bar__meta">
                <span className="nidhi-tally-config-bar__label">{copy.tallyCompanyNameLabel}</span>
                <span className="nidhi-tally-config-bar__value">
                  {data.tallyConfig?.companyName || '##SVCurrentCompany'}
                </span>
              </div>
              {isChecker && (
                <ActionButton
                  type="button"
                  variant="outline-pill"
                  size="sm"
                  icon="edit"
                  disabled={busy || !ready}
                  onClick={() => setTallySettingsModalOpen(true)}
                >
                  {copy.uiEditAction}
                </ActionButton>
              )}
            </div>

            <div className="nidhi-section-gap-top">
              <InlineNotice tone="info" message={copy.tallyImportHint} />
            </div>

            {!isChecker && (
              <div className="nidhi-section-gap-top">
                <p className="workspace-muted">{copy.customerCheckerRequiredNote}</p>
              </div>
            )}

            <div className="nidhi-acc-section-gap">
              <DataTable
                copy={copy}
                rows={data.tallyManifests}
                rowKey={(m) => m.id}
                caption={copy.bankingAndTally}
                emptyTitle={copy.noBankingManifests}
                pageSize={15}
                columns={[
                  { key: 'period', label: copy.tallyPeriodRangeLabel, sortValue: (m) => m.periodFrom, render: (m) => `${m.periodFrom} – ${m.periodTo}` },
                  { key: 'count', label: copy.tallyVoucherCountLabel, align: 'right', render: (m) => numbers.format(m.voucherCount) },
                  { key: 'debit', label: copy.customerDebitLabel, align: 'right', render: (m) => displayFormat.value(m.totalDebit) },
                  { key: 'credit', label: copy.customerCreditLabel, align: 'right', render: (m) => displayFormat.value(m.totalCredit) },
                  {
                    key: 'actions',
                    label: copy.customerActionsLabel,
                    render: (m) => (
                      <div className="nidhi-acc-actions-cell">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setManifestDetailTarget(m)}
                        >
                          {copy.uiDetails}
                        </button>
                        {isChecker && (
                          <a className="btn btn-outline btn-sm" href={artifactLink('tally', m.id)}>
                            {copy.customerDownloadTallyFile}
                          </a>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            </div>

            {data.bankExports.length > 0 && (
              <div className="nidhi-acc-section-gap">
                <DataTable
                  copy={copy}
                  rows={data.bankExports}
                  rowKey={(f) => f.id}
                  caption={copy.customerBankFileTitle}
                  pageSize={10}
                  columns={[
                    { key: 'format', label: copy.customerBankFileTitle, render: (f) => f.fileFormat },
                    { key: 'date', label: copy.opsValueDate, sortValue: (f) => f.exportedAt, render: (f) => displayFormat.eventTime(f.exportedAt) },
                    { key: 'count', label: copy.itemCount, align: 'right', render: (f) => numbers.format(f.controlCount) },
                    { key: 'sum', label: copy.tallyControlSumLabel, align: 'right', render: (f) => f.controlSum },
                    {
                      key: 'actions',
                      label: copy.customerActionsLabel,
                      render: (file) => (
                        <div className="nidhi-acc-actions-cell">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setBankExportDetailTarget(file)}
                          >
                            {copy.uiDetails}
                          </button>
                          {isChecker && (
                            <a className="btn btn-outline btn-sm" href={artifactLink('bank', file.id)}>
                              {copy.customerDownloadBankFile}
                            </a>
                          )}
                        </div>
                      ),
                    },
                  ]}
                />
              </div>
            )}
          </section>
        </div>
      )}

      {/* Modals (UI-7) */}
      <ModalDialog
        open={matchLineTarget !== null}
        onClose={() => setMatchLineTarget(null)}
        title={copy.manualBankMatchTitle}
        subtitle={matchLineTarget ? `${matchLineTarget.reference} · ${matchLineTarget.postingDate} · ${matchLineTarget.amount}` : undefined}
        icon="link"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMatchLineTarget(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-manual-match-form" className="btn btn-primary btn-sm" disabled={busy || !ready}>
              {copy.manualBankMatchBtn}
            </button>
          </>
        }
      >
        <form id="nidhi-manual-match-form" className="nidhi-modal-stack-sm" onSubmit={handleManualBankMatch}>
          <label className="workspace-field">
            <span>{copy.manualMatchTargetType}</span>
            <select name="targetType" className="form-control" defaultValue="BANK_CHARGE" required>
              <option value="LOAN_REPAYMENT">{copy.manualMatchLoanRepayment}</option>
              <option value="DEPOSIT_FUNDING">{copy.manualMatchDepositFunding}</option>
              <option value="BANK_CHARGE">{copy.manualMatchBankCharge}</option>
              <option value="EXCEPTION_ITEM">{copy.manualMatchException}</option>
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.manualMatchTargetRef}</span>
            <input name="targetRef" className="form-control" minLength={2} maxLength={128} required />
          </label>
          <label className="workspace-field">
            <span>{copy.remarksLabel}</span>
            <textarea name="reason" className="form-control" rows={3} minLength={4} maxLength={255} required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={withholdingModalOpen}
        onClose={() => setWithholdingModalOpen(false)}
        title={copy.withholdingProposeModalTitle}
        icon="percent"
        size="md"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setWithholdingModalOpen(false)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-withholding-form" className="btn btn-primary btn-sm" disabled={busy || !ready}>
              {copy.customerEvidenceSubmit}
            </button>
          </>
        }
      >
        <form
          id="nidhi-withholding-form"
          className="nidhi-compact-form-grid nidhi-compact-form-grid--2"
          onSubmit={async (event) => {
            event.preventDefault();
            await sendFinanceCommand({
              command: 'proposeWithholdingPolicy',
              policy: Object.fromEntries(new FormData(event.currentTarget)),
            });
            setWithholdingModalOpen(false);
          }}
        >
          <label className="workspace-field">
            <span>{copy.customerWithholdingPolicyCode}</span>
            <input name="policyCode" className="form-control" required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerWithholdingLegislation}</span>
            <input name="legislationRef" className="form-control" minLength={3} maxLength={191} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerWithholdingResidency}</span>
            <select name="residencyType" className="form-control" defaultValue="" required>
              <option value="">{copy.customerNone}</option>
              <option value="RESIDENT">{copy.customerWithholdingResident}</option>
              <option value="NON_RESIDENT">{copy.customerWithholdingNonResident}</option>
            </select>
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
          <label className="workspace-field">
            <span>{copy.customerPeriodFromLabel}</span>
            <input name="appliesFrom" type="date" className="form-control" required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodToLabel}</span>
            <input name="appliesUntil" type="date" className="form-control" required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={payoutBatchModalOpen}
        onClose={() => setPayoutBatchModalOpen(false)}
        title={copy.payoutBatchCreateModalTitle}
        icon="payments"
        size="md"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPayoutBatchModalOpen(false)}>
              {copy.uiCancel}
            </button>
            <button type="submit" value="preview" form="nidhi-payout-batch-form" formNoValidate className="btn btn-secondary btn-sm" disabled={busy || !ready}>
              {copy.customerPreviewPeriodicPayouts}
            </button>
            <button type="submit" form="nidhi-payout-batch-form" className="btn btn-primary btn-sm" disabled={busy || !ready}>
              {copy.customerCreatePayoutBatchBtn}
            </button>
          </>
        }
      >
        <form
          id="nidhi-payout-batch-form"
          className="nidhi-compact-form-grid nidhi-compact-form-grid--2"
          onChange={() => setPayoutPreview(null)}
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
            if (submitter?.value === 'preview') {
              await sendFinanceCommand({
                command: 'previewPeriodicPayouts',
                businessDate: String(fd.get('businessDate')),
                cutoffDate: String(fd.get('cutoffDate')),
              });
              return;
            }
            await sendFinanceCommand({
              command: 'createPayoutBatch',
              batch: {
                batchKey: formRequestKey(e.currentTarget),
                businessDate: String(fd.get('businessDate') ?? businessDate),
                cutoffDate: String(fd.get('cutoffDate') ?? businessDate),
              },
            });
            setPayoutBatchModalOpen(false);
          }}
        >
          <label className="workspace-field">
            <span>{copy.opsValueDate}</span>
            <input name="businessDate" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerCutoffDateLabel}</span>
            <input name="cutoffDate" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
        </form>
        {payoutPreview && (
          <dl className="workspace-kv-list workspace-subtable" role="status">
            {payoutPreview.eligible.length === 0 && <div><dt>{copy.noPayoutBatches}</dt></div>}
            {payoutPreview.eligible.map((row) => (
              <div key={`${row.accountNumber}:${row.periodCutoff}`}>
                <dt>{row.accountNumber} · {row.periodCutoff}</dt>
                <dd>{displayFormat.value(row.netAmount)}</dd>
              </div>
            ))}
            {payoutPreview.blocked.map((row, index) => (
              <div key={`${row.accountNumber}:${index}`}>
                <dt>{row.accountNumber}</dt>
                <dd>{row.reason}</dd>
              </div>
            ))}
          </dl>
        )}
      </ModalDialog>

      <ModalDialog
        open={confirmAttemptTarget !== null}
        onClose={() => setConfirmAttemptTarget(null)}
        title={copy.payoutConfirmModalTitle}
        subtitle={confirmAttemptTarget ? `${confirmAttemptTarget.batchKey} #${confirmAttemptTarget.attemptNo} · ${confirmAttemptTarget.netAmount}` : undefined}
        icon="check_circle"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirmAttemptTarget(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-confirm-attempt-form" className="btn btn-primary btn-sm" disabled={busy || !ready}>
              {copy.customerConfirmPayoutBtn}
            </button>
          </>
        }
      >
        <form
          id="nidhi-confirm-attempt-form"
          className="nidhi-modal-stack-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!confirmAttemptTarget) return;
            const fd = new FormData(e.currentTarget);
            await sendFinanceCommand({
              command: 'confirmPayoutAttempt',
              attemptId: confirmAttemptTarget.id,
              businessDate: String(fd.get('businessDate') ?? businessDate),
              settlementLineId: String(fd.get('settlementLineId') ?? ''),
            });
            setConfirmAttemptTarget(null);
          }}
        >
          <label className="workspace-field">
            <span>{copy.opsValueDate}</span>
            <input name="businessDate" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerBankLineLabel}</span>
            <select name="settlementLineId" className="form-control" required defaultValue="">
              <option value="" disabled>{copy.customerNone}</option>
              {debitBankLines.map((l) => (
                <option key={l.id} value={l.id}>{l.reference || l.id.slice(0, 10)} ({displayFormat.value(l.amount)})</option>
              ))}
            </select>
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={outcomeAttemptTarget !== null}
        onClose={() => setOutcomeAttemptTarget(null)}
        title={copy.payoutOutcomeModalTitle}
        subtitle={outcomeAttemptTarget ? `${outcomeAttemptTarget.batchKey} #${outcomeAttemptTarget.attemptNo} · ${outcomeAttemptTarget.netAmount}` : undefined}
        icon="help_outline"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOutcomeAttemptTarget(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-outcome-attempt-form" className="btn btn-primary btn-sm" disabled={busy || !ready}>
              {copy.customerRecordPayoutOutcome}
            </button>
          </>
        }
      >
        <form
          id="nidhi-outcome-attempt-form"
          className="nidhi-modal-stack-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!outcomeAttemptTarget) return;
            const fd = new FormData(e.currentTarget);
            await sendFinanceCommand({
              command: 'recordPayoutOutcome',
              attemptId: outcomeAttemptTarget.id,
              result: String(fd.get('result') ?? 'UNKNOWN'),
              observedOn: String(fd.get('observedOn') ?? businessDate),
            });
            setOutcomeAttemptTarget(null);
          }}
        >
          <label className="workspace-field">
            <span>{copy.statusLabel}</span>
            <select name="result" className="form-control" required defaultValue="UNKNOWN">
              <option value="UNKNOWN">{copy.customerPayoutOutcomeUnknown}</option>
              <option value="FAILED">{copy.customerPayoutOutcomeFailed}</option>
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.opsValueDate}</span>
            <input name="observedOn" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={returnAttemptTarget !== null}
        onClose={() => setReturnAttemptTarget(null)}
        title={copy.payoutReturnModalTitle}
        subtitle={returnAttemptTarget ? `${returnAttemptTarget.batchKey} #${returnAttemptTarget.attemptNo} · ${returnAttemptTarget.netAmount}` : undefined}
        icon="undo"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setReturnAttemptTarget(null)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-return-attempt-form" className="btn btn-primary btn-sm" disabled={busy || !ready}>
              {copy.customerRecordReturnBtn}
            </button>
          </>
        }
      >
        <form
          id="nidhi-return-attempt-form"
          className="nidhi-modal-stack-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!returnAttemptTarget) return;
            const fd = new FormData(e.currentTarget);
            await sendFinanceCommand({
              command: 'recordPayoutReturn',
              attemptId: returnAttemptTarget.id,
              businessDate: String(fd.get('businessDate') ?? businessDate),
              settlementLineId: String(fd.get('settlementLineId') ?? ''),
              reason: String(fd.get('reason') ?? '').trim(),
            });
            setReturnAttemptTarget(null);
          }}
        >
          <label className="workspace-field">
            <span>{copy.opsValueDate}</span>
            <input name="businessDate" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerBankLineLabel}</span>
            <select name="settlementLineId" className="form-control" required defaultValue="">
              <option value="" disabled>{copy.customerNone}</option>
              {creditBankLines.map((l) => (
                <option key={l.id} value={l.id}>{l.reference || l.id.slice(0, 10)} ({displayFormat.value(l.amount)})</option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.payoutReturnReasonLabel}</span>
            <input name="reason" className="form-control" minLength={2} maxLength={255} required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={tallyExportModalOpen}
        onClose={() => setTallyExportModalOpen(false)}
        title={copy.tallyExportModalTitle}
        icon="description"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTallyExportModalOpen(false)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-tally-export-form" className="btn btn-primary btn-sm" disabled={busy || !ready}>
              {copy.customerExportTallyBtn}
            </button>
          </>
        }
      >
        <form id="nidhi-tally-export-form" className="nidhi-modal-stack-sm" onSubmit={exportTally}>
          <label className="workspace-field">
            <span>{copy.customerPeriodFromLabel}</span>
            <input name="from" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
          <label className="workspace-field">
            <span>{copy.customerPeriodToLabel}</span>
            <input name="to" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={tallySettingsModalOpen}
        onClose={() => setTallySettingsModalOpen(false)}
        title={copy.tallyCompanyNameLabel}
        icon="settings"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTallySettingsModalOpen(false)}>
              {copy.uiCancel}
            </button>
            <button type="submit" form="nidhi-tally-settings-form" className="btn btn-primary btn-sm" disabled={busy || !ready}>
              {copy.tallySaveSettingsBtn}
            </button>
          </>
        }
      >
        <form id="nidhi-tally-settings-form" className="nidhi-modal-stack-sm" onSubmit={saveTallySettings}>
          <label className="workspace-field">
            <span>{copy.tallyCompanyNameLabel}</span>
            <input
              name="tallyCompanyName"
              className="form-control"
              defaultValue={data.tallyConfig?.companyName ?? ''}
              placeholder={copy.tallyCompanyNamePlaceholder}
              maxLength={160}
            />
          </label>
        </form>
      </ModalDialog>

      <ModalDialog
        open={manifestDetailTarget !== null}
        onClose={() => setManifestDetailTarget(null)}
        title={copy.tallyManifestDetailsTitle}
        subtitle={manifestDetailTarget ? `${manifestDetailTarget.periodFrom} – ${manifestDetailTarget.periodTo}` : undefined}
        icon="description"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          manifestDetailTarget && isChecker ? (
            <a className="btn btn-primary btn-sm" href={artifactLink('tally', manifestDetailTarget.id)}>
              {copy.customerDownloadTallyFile}
            </a>
          ) : undefined
        }
      >
        {manifestDetailTarget && (
          <dl className="workspace-kv-list">
            <div><dt>{copy.tallyPeriodRangeLabel}</dt><dd>{manifestDetailTarget.periodFrom} – {manifestDetailTarget.periodTo}</dd></div>
            <div><dt>{copy.tallyVoucherCountLabel}</dt><dd>{numbers.format(manifestDetailTarget.voucherCount)}</dd></div>
            <div><dt>{copy.customerDebitLabel}</dt><dd>{displayFormat.value(manifestDetailTarget.totalDebit)}</dd></div>
            <div><dt>{copy.customerCreditLabel}</dt><dd>{displayFormat.value(manifestDetailTarget.totalCredit)}</dd></div>
            <div><dt>{copy.fileChecksum}</dt><dd><code className="nidhi-hash-block">{manifestDetailTarget.fileHash}</code></dd></div>
          </dl>
        )}
      </ModalDialog>

      <ModalDialog
        open={bankExportDetailTarget !== null}
        onClose={() => setBankExportDetailTarget(null)}
        title={copy.customerBankFileTitle}
        subtitle={bankExportDetailTarget?.fileFormat}
        icon="file_download"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          bankExportDetailTarget && isChecker ? (
            <a className="btn btn-primary btn-sm" href={artifactLink('bank', bankExportDetailTarget.id)}>
              {copy.customerDownloadBankFile}
            </a>
          ) : undefined
        }
      >
        {bankExportDetailTarget && (
          <dl className="workspace-kv-list">
            <div><dt>{copy.customerBankFileTitle}</dt><dd>{bankExportDetailTarget.fileFormat}</dd></div>
            <div><dt>{copy.opsValueDate}</dt><dd>{displayFormat.eventTime(bankExportDetailTarget.exportedAt)}</dd></div>
            <div><dt>{copy.itemCount}</dt><dd>{numbers.format(bankExportDetailTarget.controlCount)}</dd></div>
            <div><dt>{copy.tallyControlSumLabel}</dt><dd>{bankExportDetailTarget.controlSum}</dd></div>
            <div><dt>{copy.fileChecksum}</dt><dd><code className="nidhi-hash-block">{bankExportDetailTarget.fileHash}</code></dd></div>
          </dl>
        )}
      </ModalDialog>
    </div>
  );
}
