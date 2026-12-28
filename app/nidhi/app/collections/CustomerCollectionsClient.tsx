'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { formRequestKey, useWorkflowRequestKey } from '@/components/nidhi/workflow/requestKey';

import { useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import EmbeddedComplianceSubmitter from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import {
  ActionButton,
  DashboardIllustration,
  ModalDialog,
  InlineNotice,
  MetricStrip,
  PageHeader,
  ReceiptTemplate,
  SectionTabs,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_COLLECTIONS_API_PATH } from '@/lib/nidhi/edition';

const subscribeToHydration = () => () => {};

type CollectionsData = {
  summary: {
    totalReceipts: number;
    postedReceipts: number;
    reversedReceipts: number;
    activeTargets: number;
  };
  approvedMembers: { id: string; customerId: string; memberNumber: string; name: string }[];
  loanTargets: { id: string; code: string; customerId: string; customerName: string; suggestedAmount: string }[];
  rdTargets: { id: string; code: string; customerId: string; customerName: string; suggestedAmount: string }[];
  policyDecisions: {
    id: string;
    command: string;
    subjectRef: string;
    status: string;
    consumed: boolean;
    evaluatedAt: string;
  }[];
  bankLines: {
    id: string;
    postingDate: string;
    reference: string;
    description: string;
    direction: 'CREDIT' | 'DEBIT';
    amount: string;
    bankLabel: string;
  }[];
  receipts: {
    id: string;
    receiptRef: string;
    requestId: string;
    customerName: string;
    collectionDate: string;
    paymentMode: string;
    totalAmount: string;
    status: string;
    itemCount: number;
    firstEventId: string | null;
    requiresBankReturn: boolean;
    returnLines: { id: string; reference: string; postingDate: string; bankLabel: string }[];
  }[];
};

type QuoteSummary = {
  totalAmount: string;
  cashHandoverEligibleAmount: string;
  verifiedDigitalAmount: string;
  pendingClearingAmount: string;
  status: string;
};

type ReceiptDetail = {
  id: string;
  receiptRef: string;
  status: string;
  paymentMode: string;
  collectionDate: string;
  totalAmount: string;
  memberNumber: string;
  customerName: string;
  items: {
    id: string;
    targetType: string;
    targetId: string;
    amount: string;
    principalAmt: string;
    interestAmt: string;
    penaltyAmt: string;
  }[];
};

type CollectionsTab = 'receipts' | 'collect';

function normalizeCollectionsTab(raw?: string): CollectionsTab {
  return raw === 'collect' ? 'collect' : 'receipts';
}

export default function CustomerCollectionsClient({
  copy,
  language,
  activeBranchId,
  activeBranchName,
  businessDate,
  reviewerRole,
  data,
  initialTab,
}: {
  copy: typeof en.nidhi;
  language: string;
  activeBranchId: string;
  activeBranchName: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: CollectionsData;
  initialTab?: string;
}) {
  const displayFormat = useWorkspaceFormats();
  const router = useRouter();
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [activeTab, setActiveTab] = useState<CollectionsTab>(normalizeCollectionsTab(initialTab));
  const [collectDrawerOpen, setCollectDrawerOpen] = useState(false);
  const allActiveTargetCustomerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const l of data.loanTargets) ids.add(l.customerId);
    for (const r of data.rdTargets) ids.add(r.customerId);
    return ids;
  }, [data.loanTargets, data.rdTargets]);

  const initialCustomerId =
    data.approvedMembers.find((m) => allActiveTargetCustomerIds.has(m.customerId))?.customerId ??
    data.approvedMembers[0]?.customerId ??
    '';

  const [selectedCustomerId, setSelectedCustomerId] = useState(initialCustomerId);
  const [targetType, setTargetType] = useState<'loan' | 'rd_installment'>('loan');
  const [quoteTargetId, setQuoteTargetId] = useState('');
  const [quoteAmount, setQuoteAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [quote, setQuote] = useState<QuoteSummary | null>(null);
  const [receiptDetail, setReceiptDetail] = useState<ReceiptDetail | null>(null);
  const [submitMode, setSubmitMode] = useState<'collectionLoanRepayment' | 'postRdReceipt'>('collectionLoanRepayment');
  const [dTargetId, setDTargetId] = useState(data.loanTargets[0]?.id ?? '');
  const dRequestKey = useWorkflowRequestKey();
  const [dDate, setDDate] = useState(businessDate);
  const [dAmount, setDAmount] = useState(data.loanTargets[0]?.suggestedAmount ?? '1000.00');
  const [dEventId, setDEventId] = useState(data.receipts.find((r) => r.firstEventId && r.status === 'POSTED')?.firstEventId ?? '');
  const [dRevSourceRef, setDRevSourceRef] = useState('coll-rev-01');
  const [dReturnLineId, setDReturnLineId] = useState('');
  const [postMode, setPostMode] = useState<'cash' | 'verified_upi' | 'bank_transfer'>('cash');

  const numbers = useWorkspaceFormats().numbers;

  const memberTargetCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const list = targetType === 'loan' ? data.loanTargets : data.rdTargets;
    for (const t of list) {
      counts.set(t.customerId, (counts.get(t.customerId) ?? 0) + 1);
    }
    return counts;
  }, [targetType, data.loanTargets, data.rdTargets]);

  const targets = useMemo(() => {
    const list = targetType === 'loan' ? data.loanTargets : data.rdTargets;
    return list.filter((t) => !selectedCustomerId || t.customerId === selectedCustomerId);
  }, [targetType, data.loanTargets, data.rdTargets, selectedCustomerId]);

  const resolvedQuoteTargetId = targets.some((t) => t.id === quoteTargetId)
    ? quoteTargetId
    : (targets[0]?.id ?? '');
  const resolvedQuoteAmount =
    quoteAmount || targets.find((t) => t.id === resolvedQuoteTargetId)?.suggestedAmount || '1000.00';

  const creditBankLines = useMemo(
    () => data.bankLines.filter((l) => l.direction === 'CREDIT'),
    [data.bankLines],
  );
  const reversalReceipt = data.receipts.find((receipt) => receipt.firstEventId === dEventId);
  const decisionReturnLine = reversalReceipt?.returnLines.find((line) => line.id === dReturnLineId);

  async function sendCollectionCommand(
    payload: Record<string, unknown>,
    onData?: (val: unknown) => void,
    skipRefresh = false,
  ) {
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_COLLECTIONS_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || copy.readError);
      onData?.(json?.data);
      if (!skipRefresh) {
        setNotice({ error: false, message: copy.dividendSaved });
        router.refresh();
      }
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
    } finally {
      setBusy(false);
    }
  }

  async function runQuote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    const targetId = String(fd.get('targetId') ?? '');
    if (!targetId) return;
    const upiReference = String(fd.get('upiReference') ?? '').trim();
    await sendCollectionCommand(
      {
        command: 'quoteCollection',
        customerId: selectedCustomerId,
        requestId: formRequestKey(event.currentTarget),
        collectionDate: String(fd.get('collectionDate') ?? businessDate),
        paymentMode: String(fd.get('paymentMode') ?? 'cash'),
        ...(upiReference ? { upiReference } : {}),
        allocations: [
          {
            targetType,
            targetId,
            amount: String(fd.get('amount') ?? '').trim(),
          },
        ],
      },
      (d) => setQuote(d as QuoteSummary),
      true,
    );
  }

  async function openReceipt(receiptId: string) {
    await sendCollectionCommand(
      { command: 'getReceipt', receiptId },
      (d) => setReceiptDetail(d as ReceiptDetail),
      true,
    );
  }

  const selectedMember = data.approvedMembers.find((m) => m.customerId === selectedCustomerId);
  const metrics: MetricItem[] = [
    { id: 'total-receipts', label: copy.customerReceiptsTitle, value: numbers.format(data.summary.totalReceipts), icon: 'receipt_long', tone: 'primary', onClick: () => setActiveTab('receipts') },
    { id: 'posted-receipts', label: copy.policyApproved, value: numbers.format(data.summary.postedReceipts), icon: 'check_circle', tone: 'success', onClick: () => setActiveTab('receipts') },
    { id: 'reversed-receipts', label: copy.customerReversedReceiptsLabel, value: numbers.format(data.summary.reversedReceipts), icon: 'undo', tone: 'warning', onClick: () => setActiveTab('receipts') },
    { id: 'active-targets', label: copy.customerActiveTargetsLabel, value: numbers.format(data.summary.activeTargets), icon: 'assignment', tone: 'info', onClick: () => setActiveTab('collect') },
  ];

  return (
    <div className="workspace-stack">
      <PageHeader
        as="h1"
        variant="banner"
        size="sm"
        title={copy.collectionsWorkbench}
        subtitle={copy.customerCollectionQuoteNote}
        leading={<DashboardIllustration variant="ledger-pulse" size="sm" />}
        actions={reviewerRole ? (
          <ActionButton
            variant="primary-pill"
            size="md"
            icon="receipt_long"
            disabled={!ready}
            onClick={() => setCollectDrawerOpen(true)}
          >
            {copy.customerCollectionQuoteTitle}
          </ActionButton>
        ) : undefined}
      />

      {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}

      <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.collectionsWorkbench} />

      <SectionTabs
        ariaLabel={copy.collectionsWorkbench}
        activeTab={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: 'receipts', label: copy.customerReceiptsTitle, count: data.receipts.length, icon: 'receipt_long' },
          { id: 'collect', label: copy.customerPostCollectionTitle, icon: 'payments' },
        ]}
      />

      <ModalDialog
        open={collectDrawerOpen}
        onClose={() => setCollectDrawerOpen(false)}
        title={copy.customerCollectionQuoteTitle}
        subtitle={copy.customerCollectionQuoteNote}
        icon="payments"
        size="lg"
        closeLabel={copy.uiClose}
      >
        <section className="card workspace-panel" aria-labelledby="customer-collection-quote-title">
          <div className="card-header">
            <h2 id="customer-collection-quote-title">{copy.customerCollectionQuoteTitle}</h2>
          </div>
          <p className="workspace-muted">{copy.customerCollectionQuoteNote}</p>
          {reviewerRole ? (
            data.approvedMembers.length === 0 ? (
              <p className="workspace-muted">{copy.noMembers}</p>
            ) : (
              <form className="workspace-form-grid" onSubmit={(e) => void runQuote(e)}>
                <label className="workspace-field">
                  <span>{copy.members}</span>
                  <select
                    name="customerId"
                    className="form-control"
                    value={selectedCustomerId}
                    onChange={(e) => {
                      const nextCustId = e.target.value;
                      setSelectedCustomerId(nextCustId);
                      const list = targetType === 'loan' ? data.loanTargets : data.rdTargets;
                      const first = list.find((t) => t.customerId === nextCustId);
                      setQuoteTargetId(first?.id ?? '');
                      setQuoteAmount(first?.suggestedAmount ?? '');
                    }}
                    required
                  >
                    {data.approvedMembers.map((m) => (
                      <option key={m.id} value={m.customerId}>
                        {m.memberNumber} &middot; {m.name} ({memberTargetCounts.get(m.customerId) ?? 0})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.collectionTargetTypeLabel}</span>
                  <select
                    id="collections-target-type"
                    name="targetType"
                    className="form-control"
                    value={targetType}
                    onChange={(e) => {
                      const nextType = e.target.value as 'loan' | 'rd_installment';
                      setTargetType(nextType);
                      const list = nextType === 'loan' ? data.loanTargets : data.rdTargets;
                      const first = list.find((t) => !selectedCustomerId || t.customerId === selectedCustomerId);
                      setQuoteTargetId(first?.id ?? '');
                      setQuoteAmount(first?.suggestedAmount ?? '');
                    }}
                  >
                    <option value="loan">{copy.securedLoansWorkbench}</option>
                    <option value="rd_installment">{copy.recurringDeposit}</option>
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.customerTargetAccountLabel}</span>
                  <select
                    id="collections-target-id"
                    name="targetId"
                    className="form-control"
                    required
                    value={resolvedQuoteTargetId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setQuoteTargetId(nextId);
                      const match = targets.find((t) => t.id === nextId);
                      if (match) setQuoteAmount(match.suggestedAmount);
                    }}
                  >
                    {targets.length === 0 ? (
                      <option value="">{copy.customerNone}</option>
                    ) : targets.map((t) => (
                      <option key={t.id} value={t.id}>{t.code} ({t.suggestedAmount})</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.paymentMode}</span>
                  <select id="collections-payment-mode" name="paymentMode" className="form-control" defaultValue="cash">
                    <option value="cash">Cash</option>
                    <option value="verified_upi">Verified UPI</option>
                    <option value="cheque">Cheque</option>
                    <option value="bank_transfer">Bank Transfer</option>
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.customerCollectionAmountLabel}</span>
                  <input
                    id="collections-amount"
                    name="amount"
                    className="form-control"
                    value={resolvedQuoteAmount}
                    onChange={(e) => setQuoteAmount(e.target.value)}
                    required
                  />
                </label>
                <label className="workspace-field">
                  <span>{copy.opsValueDate}</span>
                  <input name="collectionDate" type="date" className="form-control" defaultValue={businessDate} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.upiReference}</span>
                  <input name="upiReference" className="form-control" />
                </label>
                <div className="workspace-form-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy || !ready || targets.length === 0}>
                    {copy.opsQuote}
                  </button>
                </div>
              </form>
            )
          ) : (
            <p className="workspace-muted">{copy.customerMakerRequiredNote}</p>
          )}

          {quote && (
            <dl className="workspace-kv-list workspace-subtable">
              <div><dt>{copy.statusLabel}</dt><dd>{quote.status}</dd></div>
              <div><dt>{copy.netPayable}</dt><dd>{displayFormat.value(quote.totalAmount)}</dd></div>
              <div><dt>{copy.tellerBalance}</dt><dd>{displayFormat.value(quote.cashHandoverEligibleAmount)}</dd></div>
              <div><dt>{copy.paymentMode}</dt><dd>{displayFormat.value(quote.verifiedDigitalAmount)} / {displayFormat.value(quote.pendingClearingAmount)}</dd></div>
            </dl>
          )}
        </section>
      </ModalDialog>

        {activeTab === 'collect' && (
          <section className="card workspace-panel" aria-labelledby="customer-post-collection-title">
            <div className="card-header">
              <h2 id="customer-post-collection-title">{copy.customerPostCollectionTitle}</h2>
            </div>
            {reviewerRole === 'maker' && (
              <div className="workspace-stack">
                <div className="workspace-form-grid">
                  <label className="workspace-field">
                    <span>{copy.collectionTargetTypeLabel}</span>
                    <select
                      name="collectionTargetAccountType"
                      className="form-control"
                      value={submitMode}
                      onChange={(e) => {
                        const next = e.target.value as 'collectionLoanRepayment' | 'postRdReceipt';
                        setSubmitMode(next);
                        if (next === 'collectionLoanRepayment') setDTargetId(data.loanTargets[0]?.id ?? '');
                        if (next === 'postRdReceipt') setDTargetId(data.rdTargets[0]?.id ?? '');
                      }}
                    >
                      <option value="collectionLoanRepayment">{copy.securedLoansWorkbench}</option>
                      <option value="postRdReceipt">{copy.recurringDeposit}</option>
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span>{copy.customerTargetAccountLabel}</span>
                    <select name="dTargetId" className="form-control" value={dTargetId} onChange={(e) => setDTargetId(e.target.value)}>
                      <option value="">{copy.customerNone}</option>
                      {(submitMode === 'collectionLoanRepayment' ? data.loanTargets : data.rdTargets).map((t) => (
                        <option key={t.id} value={t.id}>{t.code} &middot; {t.customerName} ({t.suggestedAmount})</option>
                      ))}
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span>{copy.opsValueDate}</span>
                    <input name="dDate" type="date" className="form-control" value={dDate} onChange={(e) => setDDate(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.customerCollectionAmountLabel}</span>
                    <input name="dAmount" className="form-control" value={dAmount} onChange={(e) => setDAmount(e.target.value)} />
                  </label>
                </div>
                {dTargetId && dRequestKey.trim() && (
                  <EmbeddedComplianceSubmitter
                    copy={copy}
                    language={language}
                    activeBranchId={activeBranchId}
                    reviewerRole={reviewerRole}
                    targetKind={submitMode}
                    businessRef={(submitMode === 'collectionLoanRepayment' ? data.loanTargets : data.rdTargets).find((t) => t.id === dTargetId)?.code}
                    amount={dAmount.trim()}
                    title={submitMode === 'postRdReceipt' ? copy.recurringDeposit : copy.securedLoansWorkbench}
                    target={
                      submitMode === 'collectionLoanRepayment'
                        ? {
                            loanId: dTargetId,
                            requestKey: dRequestKey.trim(),
                            sequence: 1,
                            collectionDate: dDate,
                            amount: dAmount.trim(),
                          }
                        : {
                            accountId: dTargetId,
                            requestKey: dRequestKey.trim(),
                            valueDate: dDate,
                            amount: dAmount.trim(),
                          }
                    }
                    onRecorded={() => router.refresh()}
                  />
                )}
              </div>
            )}
            {reviewerRole === 'checker' && selectedMember && (
              <form
                className="workspace-form-grid"
                onSubmit={(e) => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  const mode = String(fd.get('postMode') ?? 'cash') as 'cash' | 'verified_upi' | 'bank_transfer';
                  const child = {
                    targetType,
                    targetId: String(fd.get('targetId') ?? ''),
                    amount: String(fd.get('amount') ?? '').trim(),
                  };
                  if (mode === 'cash') {
                    void sendCollectionCommand({
                      command: 'postCashCollection',
                      memberProfileId: selectedMember.id,
                      requestId: formRequestKey(e.currentTarget),
                      collectionDate: String(fd.get('collectionDate') ?? businessDate),
                      children: [child],
                    });
                  } else {
                    void sendCollectionCommand({
                      command: 'confirmDigitalCollection',
                      memberProfileId: selectedMember.id,
                      requestId: formRequestKey(e.currentTarget),
                      collectionDate: String(fd.get('collectionDate') ?? businessDate),
                      paymentMode: mode,
                      upiReference: String(fd.get('upiReference') ?? '').trim(),
                      settlementLineId: String(fd.get('settlementLineId') ?? ''),
                      children: [child],
                    });
                  }
                }}
              >
                <label className="workspace-field">
                  <span>{copy.paymentMode}</span>
                  <select name="postMode" className="form-control" value={postMode} onChange={(e) => setPostMode(e.target.value as 'cash' | 'verified_upi' | 'bank_transfer')}>
                    <option value="cash">Cash</option>
                    <option value="verified_upi">Verified UPI</option>
                    <option value="bank_transfer">Bank Transfer</option>
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.customerTargetAccountLabel}</span>
                  <select name="targetId" className="form-control" required defaultValue={targets[0]?.id ?? ''}>
                    {targets.map((t) => (
                      <option key={t.id} value={t.id}>{t.code} ({t.suggestedAmount})</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.opsValueDate}</span>
                  <input name="collectionDate" type="date" className="form-control" defaultValue={businessDate} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.customerCollectionAmountLabel}</span>
                  <input name="amount" className="form-control" defaultValue={targets[0]?.suggestedAmount ?? '1000.00'} required />
                </label>
                {postMode !== 'cash' && (
                  <>
                    <label className="workspace-field">
                      <span>{copy.upiReference}</span>
                      <input name="upiReference" className="form-control" required />
                    </label>
                    <label className="workspace-field workspace-field--full">
                      <span>{copy.customerBankLineLabel}</span>
                      <select name="settlementLineId" className="form-control" required defaultValue="">
                        <option value="" disabled>{copy.customerBankLineLabel}</option>
                        {creditBankLines.map((l) => (
                          <option key={l.id} value={l.id}>{l.reference || l.id.slice(0, 10)} ({displayFormat.value(l.amount)})</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                <div className="workspace-form-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy || !ready || targets.length === 0}>
                    {postMode === 'cash' ? copy.postCashCollectionBtn : copy.confirmDigitalCollectionBtn}
                  </button>
                </div>
              </form>
            )}
          </section>
        )}

      {activeTab === 'receipts' && (
      <div className="workspace-stack">
      <section className="card workspace-panel" aria-labelledby="customer-receipts-title">
        <div className="card-header">
          <h2 id="customer-receipts-title">{copy.customerReceiptsTitle}</h2>
        </div>
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>{copy.receiptRef}</th>
                <th>{copy.fullNameLabel}</th>
                <th>{copy.opsValueDate}</th>
                <th>{copy.paymentMode}</th>
                <th>{copy.netPayable}</th>
                <th>{copy.statusLabel}</th>
                <th>{copy.customerActionsLabel}</th>
              </tr>
            </thead>
            <tbody>
              {data.receipts.length === 0 ? (
                <tr><td colSpan={7}>{copy.customerNoReceipts}</td></tr>
              ) : data.receipts.map((r) => {
                const digital = r.requiresBankReturn;
                return (
                  <tr key={r.id}>
                    <td>{r.receiptRef}</td>
                    <td>{r.customerName}</td>
                    <td>{displayFormat.calendarValue(r.collectionDate)}</td>
                    <td>{r.paymentMode}</td>
                    <td>{displayFormat.value(r.totalAmount)}</td>
                    <td><span className={`badge ${r.status === 'POSTED' ? 'badge-approved' : 'badge-pending'}`}>{r.status}</span></td>
                    <td>
                      <div className="workspace-row-actions">
                        {reviewerRole && (
                          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !ready} onClick={() => void openReceipt(r.id)}>
                            {copy.viewReceiptBtn}
                          </button>
                        )}
                        {reviewerRole === 'checker' && r.status === 'POSTED' && (!digital || r.itemCount === 1) && (
                          <form
                            className="workspace-inline-form"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const fd = new FormData(e.currentTarget);
                              const bankLine = r.returnLines.find((line) => line.id === fd.get('settlementLineId'));
                              if (digital && !bankLine) return;
                              void sendCollectionCommand({
                                command: 'reverseCollection',
                                receiptId: r.id,
                                sourceRef: bankLine?.reference ?? String(fd.get('sourceRef') ?? '').trim(),
                                businessDate: bankLine?.postingDate ?? String(fd.get('businessDate') ?? businessDate),
                                reason: String(fd.get('reason') ?? '').trim(),
                                ...(bankLine && { settlementLineId: bankLine.id }),
                              });
                            }}
                          >
                            {digital ? (
                              <select name="settlementLineId" aria-label={copy.customerBankLineLabel} className="form-control" required defaultValue="">
                                <option value="" disabled>{copy.customerBankLineLabel}</option>
                                {r.returnLines.map((line) => (
                                  <option key={line.id} value={line.id}>{line.reference} · {displayFormat.calendarValue(line.postingDate)} · {line.bankLabel}</option>
                                ))}
                              </select>
                            ) : (
                              <>
                                <input name="sourceRef" className="form-control" defaultValue="coll-rev-01" required />
                                <input name="businessDate" type="date" className="form-control" defaultValue={businessDate} required />
                              </>
                            )}
                            <input name="reason" className="form-control" aria-label={copy.customerVoucherReasonLabel}
                              placeholder={copy.customerVoucherReasonLabel} defaultValue={digital ? undefined : 'Customer reversal request'} required />
                            <button type="submit" className="btn btn-secondary btn-sm" disabled={busy || !ready || (digital && r.returnLines.length === 0)}>
                              {copy.reverseCollectionBtn}
                            </button>
                          </form>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {reviewerRole === 'maker' && data.receipts.some((r) => r.firstEventId && r.status === 'POSTED') && (
        <section className="card workspace-panel" aria-labelledby="customer-receipt-reversal-submit-title">
          <div className="card-header">
            <h3 id="customer-receipt-reversal-submit-title">{copy.reverseCollectionBtn}</h3>
          </div>
          <div className="workspace-form-grid">
            <label className="workspace-field">
              <span>{copy.customerContributionEventLabel}</span>
              <select name="dEventId" className="form-control" value={dEventId} onChange={(e) => {
                setDEventId(e.target.value);
                setDReturnLineId('');
              }}>
                <option value="">{copy.customerNone}</option>
                {data.receipts.filter((r) => r.firstEventId && r.status === 'POSTED').map((r) => (
                  <option key={r.id} value={r.firstEventId!}>{r.receiptRef} ({displayFormat.value(r.totalAmount)})</option>
                ))}
              </select>
            </label>
            {reversalReceipt?.requiresBankReturn ? (
              <label className="workspace-field">
                <span>{copy.customerBankLineLabel}</span>
                <select className="form-control" value={dReturnLineId} onChange={(e) => setDReturnLineId(e.target.value)}>
                  <option value="">{copy.customerNone}</option>
                  {reversalReceipt.returnLines.map((line) => (
                    <option key={line.id} value={line.id}>{line.reference} · {displayFormat.calendarValue(line.postingDate)} · {line.bankLabel}</option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="workspace-field">
                <span>{copy.opsRequestRef}</span>
                <input name="dRevSourceRef" className="form-control" value={dRevSourceRef} onChange={(e) => setDRevSourceRef(e.target.value)} />
              </label>
            )}
          </div>
          {dEventId && (!reversalReceipt?.requiresBankReturn || decisionReturnLine) && (
            <div className="workspace-subtable">
              <EmbeddedComplianceSubmitter
                copy={copy}
                language={language}
                activeBranchId={activeBranchId}
                reviewerRole={reviewerRole}
                targetKind="reverseEvent"
                businessRef={decisionReturnLine?.reference ?? dRevSourceRef.trim()}
                title={copy.reverseCollectionBtn}
                target={{
                  originalEventId: dEventId,
                  sourceRef: decisionReturnLine?.reference ?? dRevSourceRef.trim(),
                  sequence: 1,
                  businessDate: decisionReturnLine?.postingDate ?? dDate,
                  ...(decisionReturnLine && { settlementLineId: decisionReturnLine.id }),
                }}
                onRecorded={() => router.refresh()}
              />
            </div>
          )}
        </section>
      )}
      </div>
      )}

      <ModalDialog
        open={Boolean(receiptDetail)}
        onClose={() => setReceiptDetail(null)}
        title={receiptDetail ? receiptDetail.receiptRef : ''}
        icon="receipt_long"
        size="lg"
        closeLabel={copy.uiClose}
      >
        {receiptDetail && (
          <section aria-labelledby="customer-receipt-detail-title">
            <h2 id="customer-receipt-detail-title" className="sr-only">{receiptDetail.receiptRef}</h2>
            <ReceiptTemplate
              copy={copy}
              companyName={copy.collectionsWorkbench}
              branchName={activeBranchName}
              documentType={copy.customerReceiptsTitle}
              reference={receiptDetail.receiptRef}
              effectiveDate={receiptDetail.collectionDate}
              status="POSTED"
              summaryItems={[
                { label: copy.memberNumber, value: `${receiptDetail.memberNumber} · ${receiptDetail.customerName}` },
                { label: copy.opsValueDate, value: receiptDetail.collectionDate },
                { label: copy.paymentMode, value: receiptDetail.paymentMode },
                { label: copy.netPayable, value: receiptDetail.totalAmount },
              ]}
            />
          </section>
        )}
      </ModalDialog>
    </div>
  );
}
