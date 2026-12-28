'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import CustomerCashTransferPanel from '@/components/nidhi/CustomerCashTransferPanel';
import EmbeddedComplianceSubmitter from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import type { VaultDrawerTransferRecord } from '@/lib/nidhi/tellerCustodyOps';
import {
  ActionButton,
  DataTable,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PanelCard,
  SectionTabs,
  StatusBadge,
  type DataColumn,
  type MetricItem,
  type UiTone,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { CustomerDecisionTarget } from '@/lib/nidhi/customerPolicyDecision';
import { NIDHI_CUSTOMER_TELLER_API_PATH } from '@/lib/nidhi/edition';

const subscribeToHydration = () => () => {};
const DENOMINATIONS = [2000, 500, 200, 100, 50, 20, 10, 5, 2, 1] as const;

type TellerSessionRow = {
  id: string;
  businessDate: string;
  status: string;
  tellerName: string;
  closedAt: string | null;
  openingBalance: string;
  receiptsIn: string;
  disbursalsOut: string;
  expectedClosing: string;
  countedClosing: string | null;
  variance: string | null;
  receiptCount: number;
};

type TellerMovementRow = {
  id: string;
  businessDate: string;
  direction: string;
  amount: string;
  balanceBefore: string;
  balanceAfter: string;
};

type TellerChequeRow = {
  id: string;
  chequeNumber: string;
  bankName: string;
  chequeDate: string;
  targetType: string;
  targetId: string;
  memberLabel: string;
  loanCode: string;
  amount: string;
  principalAmt: string;
  interestAmt: string;
  status: string;
  clearedEventId: string | null;
  returnReason: string | null;
};

type DayClosePreviewData = {
  expectedClosing: string;
  countedClosing: string;
  variance: string;
  varianceType: string;
  blockers: string[];
  breakdown: { denomination: number; pieceCount: number; lineTotal: string }[];
};

type TellerData = {
  summary: {
    activeSessionStatus: string;
    openingBalance: string;
    expectedClosing: string;
    pendingCheques: number;
  };
  sessions: TellerSessionRow[];
  movements: TellerMovementRow[];
  cheques: TellerChequeRow[];
  approvedMembers: { id: string; customerId: string; memberNumber: string; name: string }[];
  loanTargets: { id: string; code: string; customerId: string; suggestedAmount: string }[];
  staffUsers: { id: string; name: string; username: string }[];
  policyDecisions: {
    id: string;
    command: string;
    subjectRef: string;
    status: string;
    consumed: boolean;
    evaluatedAt: string;
    teller: Extract<CustomerDecisionTarget, { kind: 'dayClose' | 'dayReopen' }> | null;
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
  cashTransfers: VaultDrawerTransferRecord[];
};

type TellerTab = 'session' | 'cheques' | 'movements';
type ChequeStatusFilter = 'ALL' | 'RECEIVED' | 'PRESENTED' | 'CLEARED' | 'RETURNED';
type MovementFilter = 'ALL' | 'IN' | 'OUT';

function normalizeTellerTab(raw?: string): TellerTab {
  switch (raw) {
    case 'session':
    case 'cheques':
    case 'movements':
      return raw;
    default:
      return 'session';
  }
}

function sessionStatusTone(status: string): UiTone {
  switch (status) {
    case 'OPEN':
      return 'success';
    case 'EXCEPTION_REVIEW':
      return 'warning';
    case 'CLOSED':
      return 'info';
    default:
      return 'neutral';
  }
}

export default function CustomerTellerClient({
  copy,
  language,
  activeBranchId,
  businessDate,
  reviewerRole,
  currentUserId,
  data,
  initialTab,
}: {
  copy: typeof en.nidhi;
  language: string;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  currentUserId?: string;
  data: TellerData;
  initialTab?: string;
}) {
  const displayFormat = useWorkspaceFormats();
  const router = useRouter();
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [activeTab, setActiveTab] = useState<TellerTab>(normalizeTellerTab(initialTab));
  const [lastUrlTab, setLastUrlTab] = useState(initialTab);
  if (initialTab !== lastUrlTab) {
    setLastUrlTab(initialTab);
    setActiveTab(normalizeTellerTab(initialTab));
  }

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [preview, setPreview] = useState<DayClosePreviewData | null>(null);
  const [dDate, setDDate] = useState(businessDate);
  const [dReopenReason, setDReopenReason] = useState('');
  const [dCounts, setDCounts] = useState<Record<number, number>>({});

  // Modal states (UI-7)
  const [openSessionModal, setOpenSessionModal] = useState(false);
  const [dayCloseModalOpen, setDayCloseModalOpen] = useState(false);
  const [dayReopenModalOpen, setDayReopenModalOpen] = useState(false);
  const [receiveChequeModalOpen, setReceiveChequeModalOpen] = useState(false);
  const [clearModalCheque, setClearModalCheque] = useState<TellerChequeRow | null>(null);
  const [returnModalCheque, setReturnModalCheque] = useState<TellerChequeRow | null>(null);
  const [submitClearingCheque, setSubmitClearingCheque] = useState<TellerChequeRow | null>(null);
  const [reversalModalCheque, setReversalModalCheque] = useState<TellerChequeRow | null>(null);
  const [transferCreateOpen, setTransferCreateOpen] = useState(false);

  // Filters
  const [chequeFilter, setChequeFilter] = useState<ChequeStatusFilter>('ALL');
  const [movementFilter, setMovementFilter] = useState<MovementFilter>('ALL');

  // Receive cheque dependent member -> loan state
  const defaultMember = useMemo(() => {
    const loanCustomerIds = new Set(data.loanTargets.map((l) => l.customerId));
    return data.approvedMembers.find((m) => loanCustomerIds.has(m.customerId)) ?? data.approvedMembers[0] ?? null;
  }, [data.approvedMembers, data.loanTargets]);
  const [selectedMemberId, setSelectedMemberId] = useState(defaultMember?.id ?? '');
  const selectedMember = useMemo(
    () => data.approvedMembers.find((m) => m.id === selectedMemberId) ?? defaultMember,
    [data.approvedMembers, selectedMemberId, defaultMember],
  );
  const memberLoans = useMemo(
    () => (selectedMember ? data.loanTargets.filter((l) => l.customerId === selectedMember.customerId) : []),
    [data.loanTargets, selectedMember],
  );
  const [selectedLoanId, setSelectedLoanId] = useState('');
  const activeLoan = useMemo(
    () => memberLoans.find((l) => l.id === selectedLoanId) ?? memberLoans[0] ?? null,
    [memberLoans, selectedLoanId],
  );
  const [chequePrincipal, setChequePrincipal] = useState(activeLoan?.suggestedAmount ?? '');

  // Compliance modal source ref
  const [modalSourceRef, setModalSourceRef] = useState('');

  const numbers = useWorkspaceFormats().numbers;
  const activeSession = useMemo(
    () => data.sessions.find((s) => s.businessDate === businessDate) ?? data.sessions[0] ?? null,
    [data.sessions, businessDate],
  );
  const activeDecisions = useMemo(
    () => data.policyDecisions.filter((d) => !d.consumed && d.status === 'ALLOW'),
    [data.policyDecisions],
  );
  const closeDecisions = activeDecisions.filter((decision) => decision.teller?.kind === 'dayClose');
  const selectedClose = closeDecisions[0]?.teller?.kind === 'dayClose' ? closeDecisions[0].teller : null;
  const reopenDecisions = activeDecisions.filter((decision) => decision.teller?.kind === 'dayReopen');
  const selectedReopen = reopenDecisions[0]?.teller?.kind === 'dayReopen' ? reopenDecisions[0].teller : null;
  const creditBankLines = useMemo(
    () => data.bankLines.filter((l) => l.direction === 'CREDIT'),
    [data.bankLines],
  );

  const chequeCounts = useMemo(() => ({
    ALL: data.cheques.length,
    RECEIVED: data.cheques.filter((c) => c.status === 'RECEIVED').length,
    PRESENTED: data.cheques.filter((c) => c.status === 'PRESENTED').length,
    CLEARED: data.cheques.filter((c) => c.status === 'CLEARED').length,
    RETURNED: data.cheques.filter((c) => c.status === 'RETURNED').length,
  }), [data.cheques]);

  const filteredCheques = useMemo(
    () => (chequeFilter === 'ALL' ? data.cheques : data.cheques.filter((c) => c.status === chequeFilter)),
    [data.cheques, chequeFilter],
  );

  const movementCounts = useMemo(() => ({
    ALL: data.movements.length,
    IN: data.movements.filter((m) => m.direction === 'IN').length,
    OUT: data.movements.filter((m) => m.direction === 'OUT').length,
  }), [data.movements]);

  const filteredMovements = useMemo(
    () => (movementFilter === 'ALL' ? data.movements : data.movements.filter((m) => m.direction === movementFilter)),
    [data.movements, movementFilter],
  );

  function switchTab(next: TellerTab) {
    setActiveTab(next);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', next);
      window.history.replaceState(null, '', url.toString());
    }
  }

  function openReceiveCheque() {
    const member = defaultMember;
    setSelectedMemberId(member?.id ?? '');
    const firstLoan = member ? data.loanTargets.find((l) => l.customerId === member.customerId) : undefined;
    setSelectedLoanId(firstLoan?.id ?? '');
    setChequePrincipal(firstLoan?.suggestedAmount ?? '');
    setReceiveChequeModalOpen(true);
  }

  function handleMemberChange(nextMemberId: string) {
    setSelectedMemberId(nextMemberId);
    const nextMember = data.approvedMembers.find((m) => m.id === nextMemberId);
    const firstLoan = nextMember ? data.loanTargets.find((l) => l.customerId === nextMember.customerId) : undefined;
    setSelectedLoanId(firstLoan?.id ?? '');
    setChequePrincipal(firstLoan?.suggestedAmount ?? '');
  }

  function handleLoanChange(nextLoanId: string) {
    setSelectedLoanId(nextLoanId);
    const loan = memberLoans.find((l) => l.id === nextLoanId);
    if (loan) setChequePrincipal(loan.suggestedAmount);
  }

  async function postTeller(
    payload: Record<string, unknown>,
    options?: { isPreview?: boolean; successMsg?: string },
  ): Promise<boolean> {
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_TELLER_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || copy.readError);
      if (options?.isPreview) {
        setPreview((json.data as DayClosePreviewData) ?? null);
      } else {
        setNotice({ error: false, message: options?.successMsg ?? copy.dividendSaved });
        router.refresh();
      }
      return true;
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function countsFromState() {
    return DENOMINATIONS.map((denomination) => ({
      denomination,
      pieceCount: Math.max(0, Number(dCounts[denomination] ?? 0)),
    }));
  }

  function handlePreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const counts = countsFromState();
    void postTeller(
      {
        command: 'previewDayClose',
        businessDate: dDate,
        counts,
      },
      { isPreview: true },
    );
  }

  function varianceLabel(varianceType: string) {
    switch (varianceType) {
      case 'BALANCED':
        return copy.tellerVarianceBalanced;
      case 'OVERAGE':
        return copy.tellerVarianceOverage;
      case 'SHORTAGE':
        return copy.tellerVarianceShortage;
      default:
        return varianceType;
    }
  }

  const metrics: MetricItem[] = [
    {
      id: 'session-status',
      label: copy.statusLabel,
      value: data.summary.activeSessionStatus,
      icon: 'point_of_sale',
      tone: sessionStatusTone(data.summary.activeSessionStatus),
      onClick: () => switchTab('session'),
    },
    {
      id: 'expected-closing',
      label: copy.tellerBalance,
      value: displayFormat.value(data.summary.expectedClosing),
      icon: 'account_balance',
      tone: 'success',
      onClick: () => switchTab('session'),
    },
    {
      id: 'movements',
      label: copy.customerCashMovementsTitle,
      value: numbers.format(data.movements.length),
      icon: 'payments',
      tone: 'info',
      onClick: () => switchTab('movements'),
    },
    {
      id: 'pending-cheques',
      label: copy.customerPendingChequesLabel,
      value: numbers.format(data.summary.pendingCheques),
      icon: 'fact_check',
      tone: 'warning',
      onClick: () => switchTab('cheques'),
    },
  ];

  const tabAction = (() => {
    if (!reviewerRole) return undefined;
    if (activeTab === 'session') {
      return (
        <ActionButton
          variant="primary-pill"
          size="sm"
          icon="point_of_sale"
          className="nidhi-tab-cta"
          disabled={!ready || busy}
          onClick={() => setOpenSessionModal(true)}
        >
          {copy.openSessionBtn}
        </ActionButton>
      );
    }
    if (activeTab === 'cheques' && data.approvedMembers.length > 0 && data.loanTargets.length > 0) {
      return (
        <ActionButton
          variant="primary-pill"
          size="sm"
          icon="post_add"
          className="nidhi-tab-cta"
          disabled={!ready || busy}
          onClick={openReceiveCheque}
        >
          {copy.customerReceiveChequeBtn}
        </ActionButton>
      );
    }
    if (activeTab === 'movements' && reviewerRole === 'maker' && data.staffUsers.length >= 2) {
      return (
        <ActionButton
          variant="primary-pill"
          size="sm"
          icon="swap_horiz"
          className="nidhi-tab-cta"
          disabled={!ready || busy}
          onClick={() => setTransferCreateOpen(true)}
        >
          {copy.tellerNewTransferBtn}
        </ActionButton>
      );
    }
    return undefined;
  })();

  const sessionColumns: DataColumn<TellerSessionRow>[] = [
    {
      key: 'businessDate',
      label: copy.opsValueDate,
      sortValue: (s) => s.businessDate,
      render: (s) => (
        <div className="nidhi-teller-row-main">
          <strong>{displayFormat.calendarValue(s.businessDate)}</strong>
          <span className="nidhi-teller-row-sub">{s.tellerName}</span>
        </div>
      ),
    },
    {
      key: 'status',
      label: copy.statusLabel,
      sortValue: (s) => s.status,
      render: (s) => <StatusBadge status={s.status} size="sm" />,
    },
    {
      key: 'openingBalance',
      label: copy.tellerOpeningBalanceLabel,
      align: 'right',
      sortValue: (s) => Number(s.openingBalance),
      render: (s) => displayFormat.value(s.openingBalance),
    },
    {
      key: 'receiptsIn',
      label: copy.tellerReceiptsInLabel,
      align: 'right',
      sortValue: (s) => Number(s.receiptsIn),
      render: (s) => s.receiptsIn,
    },
    {
      key: 'disbursalsOut',
      label: copy.tellerDisbursalsOutLabel,
      align: 'right',
      sortValue: (s) => Number(s.disbursalsOut),
      render: (s) => s.disbursalsOut,
    },
    {
      key: 'expectedClosing',
      label: copy.tellerBalance,
      align: 'right',
      sortValue: (s) => Number(s.expectedClosing),
      render: (s) => <strong>{displayFormat.value(s.expectedClosing)}</strong>,
    },
    {
      key: 'countedClosing',
      label: copy.tellerCountedClosingLabel,
      align: 'right',
      render: (s) => s.countedClosing ?? '-',
    },
    {
      key: 'variance',
      label: copy.tellerVarianceLabel,
      align: 'right',
      render: (s) => s.variance ?? '-',
    },
    {
      key: 'receiptCount',
      label: copy.tellerReceiptCountLabel,
      align: 'right',
      sortValue: (s) => s.receiptCount,
      render: (s) => numbers.format(s.receiptCount),
    },
  ];

  const chequeColumns: DataColumn<TellerChequeRow>[] = [
    {
      key: 'chequeNumber',
      label: copy.chequeNumber,
      sortValue: (c) => c.chequeNumber,
      render: (c) => (
        <div className="nidhi-teller-row-main">
          <strong>{c.chequeNumber}</strong>
          <span className="nidhi-teller-row-sub">{c.bankName} &middot; {displayFormat.calendarValue(c.chequeDate)}</span>
        </div>
      ),
    },
    {
      key: 'memberLoan',
      label: copy.tellerMemberLoanLabel,
      sortValue: (c) => c.memberLabel,
      render: (c) => (
        <div className="nidhi-teller-row-main">
          <span>{c.memberLabel}</span>
          <span className="nidhi-teller-row-sub">{c.loanCode}</span>
        </div>
      ),
    },
    {
      key: 'amount',
      label: copy.tellerAmountLabel,
      align: 'right',
      sortValue: (c) => Number(c.amount),
      render: (c) => <strong>{displayFormat.value(c.amount)}</strong>,
    },
    {
      key: 'status',
      label: copy.statusLabel,
      sortValue: (c) => c.status,
      render: (c) => (
        <div className="nidhi-teller-row-main">
          <StatusBadge status={c.status} size="sm" />
          {c.returnReason && <span className="nidhi-teller-row-sub">{c.returnReason}</span>}
        </div>
      ),
    },
    ...(reviewerRole ? [{
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (c: TellerChequeRow) => (
        <div className="nidhi-teller-table-actions">
          {c.status === 'RECEIVED' && (
            <ActionButton
              variant="secondary"
              size="sm"
              icon="send"
              disabled={busy || !ready}
              onClick={() =>
                void postTeller(
                  { command: 'presentCheque', chequeId: c.id },
                  { successMsg: copy.tellerChequePresentedMsg },
                )
              }
            >
              {copy.customerPresentChequeBtn}
            </ActionButton>
          )}
          {reviewerRole === 'maker' && c.status === 'PRESENTED' && (
            <ActionButton
              variant="outline-pill"
              size="sm"
              icon="verified"
              disabled={busy || !ready}
              onClick={() => {
                setModalSourceRef('');
                setSubmitClearingCheque(c);
              }}
            >
              {copy.tellerSubmitClearingBtn}
            </ActionButton>
          )}
          {reviewerRole === 'checker' && c.status === 'PRESENTED' && (
            <>
              <ActionButton
                variant="primary-pill"
                size="sm"
                icon="task_alt"
                disabled={busy || !ready}
                onClick={() => setClearModalCheque(c)}
              >
                {copy.customerClearChequeBtn}
              </ActionButton>
              <ActionButton
                variant="outline-pill"
                size="sm"
                tone="danger"
                icon="assignment_return"
                disabled={busy || !ready}
                onClick={() => setReturnModalCheque(c)}
              >
                {copy.customerBounceChequeBtn}
              </ActionButton>
            </>
          )}
          {reviewerRole === 'maker' && c.status === 'CLEARED' && c.clearedEventId && (
            <ActionButton
              variant="outline-pill"
              size="sm"
              tone="warning"
              icon="undo"
              disabled={busy || !ready}
              onClick={() => {
                setModalSourceRef('');
                setReversalModalCheque(c);
              }}
            >
              {copy.tellerRequestReversalBtn}
            </ActionButton>
          )}
        </div>
      ),
    }] : []),
  ];

  const movementColumns: DataColumn<TellerMovementRow>[] = [
    {
      key: 'businessDate',
      label: copy.opsValueDate,
      sortValue: (m) => m.businessDate,
      render: (m) => <strong>{displayFormat.calendarValue(m.businessDate)}</strong>,
    },
    {
      key: 'direction',
      label: copy.tellerDirectionLabel,
      sortValue: (m) => m.direction,
      render: (m) => (
        <StatusBadge
          status={m.direction}
          label={m.direction === 'IN' ? copy.tellerCashInLabel : copy.tellerCashOutLabel}
          size="sm"
        />
      ),
    },
    {
      key: 'amount',
      label: copy.tellerAmountLabel,
      align: 'right',
      sortValue: (m) => Number(m.amount),
      render: (m) => <strong>{displayFormat.value(m.amount)}</strong>,
    },
    {
      key: 'balanceBefore',
      label: copy.tellerBalanceBeforeLabel,
      align: 'right',
      render: (m) => displayFormat.value(m.balanceBefore),
    },
    {
      key: 'balanceAfter',
      label: copy.tellerBalanceAfterLabel,
      align: 'right',
      render: (m) => <strong>{displayFormat.value(m.balanceAfter)}</strong>,
    },
  ];

  const chequeFilterItems: { id: ChequeStatusFilter; label: string; count: number }[] = [
    { id: 'ALL', label: copy.tellerChequeFilterAll, count: chequeCounts.ALL },
    { id: 'RECEIVED', label: copy.tellerChequeFilterReceived, count: chequeCounts.RECEIVED },
    { id: 'PRESENTED', label: copy.tellerChequeFilterPresented, count: chequeCounts.PRESENTED },
    { id: 'CLEARED', label: copy.tellerChequeFilterCleared, count: chequeCounts.CLEARED },
    { id: 'RETURNED', label: copy.tellerChequeFilterReturned, count: chequeCounts.RETURNED },
  ];

  const movementFilterItems: { id: MovementFilter; label: string; count: number }[] = [
    { id: 'ALL', label: copy.tellerFilterAll, count: movementCounts.ALL },
    { id: 'IN', label: copy.tellerCashInLabel, count: movementCounts.IN },
    { id: 'OUT', label: copy.tellerCashOutLabel, count: movementCounts.OUT },
  ];

  return (
    <div className="workspace-stack">
      <h1 className="sr-only">{copy.tellerWorkbench}</h1>

      {notice && (
        <InlineNotice
          tone={notice.error ? 'danger' : 'success'}
          message={notice.message}
          onDismiss={() => setNotice(undefined)}
          dismissLabel={copy.uiClose}
        />
      )}

      <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.tellerWorkbench} />

      <SectionTabs
        ariaLabel={copy.tellerWorkbench}
        activeTab={activeTab}
        onChange={switchTab}
        actions={tabAction}
        tabs={[
          { id: 'session', label: copy.customerTellerSessionTitle, icon: 'point_of_sale' },
          { id: 'cheques', label: copy.customerChequeRegisterTitle, count: data.cheques.length, icon: 'fact_check' },
          { id: 'movements', label: copy.customerCashMovementsTitle, count: data.movements.length, icon: 'payments' },
        ]}
      />

      {activeTab === 'session' && (
        <div id="panel-session" role="tabpanel" aria-labelledby="tab-session" className="workspace-stack">
          <div className="nidhi-teller-session-grid">
            <PanelCard
              id="customer-teller-session-title"
              title={copy.customerTellerSessionTitle}
              subtitle={activeSession ? `${activeSession.businessDate} · ${activeSession.tellerName}` : businessDate}
              icon="point_of_sale"
              iconTone={sessionStatusTone(activeSession?.status ?? 'NONE')}
              variant="summary-cap"
              size="md"
              headerAction={<StatusBadge status={activeSession?.status ?? 'NONE'} size="sm" />}
            >
              {activeSession ? (
                <dl className="workspace-kv-grid">
                  <div>
                    <dt>{copy.tellerOpeningBalanceLabel}</dt>
                    <dd>{displayFormat.value(activeSession.openingBalance)}</dd>
                  </div>
                  <div>
                    <dt>{copy.tellerReceiptsInLabel}</dt>
                    <dd>{activeSession.receiptsIn}</dd>
                  </div>
                  <div>
                    <dt>{copy.tellerDisbursalsOutLabel}</dt>
                    <dd>{activeSession.disbursalsOut}</dd>
                  </div>
                  <div>
                    <dt>{copy.tellerBalance}</dt>
                    <dd>{displayFormat.value(activeSession.expectedClosing)}</dd>
                  </div>
                  <div>
                    <dt>{copy.tellerCountedClosingLabel}</dt>
                    <dd>{activeSession.countedClosing ?? '-'}</dd>
                  </div>
                  <div>
                    <dt>{copy.tellerVarianceLabel} &middot; {copy.tellerReceiptCountLabel}</dt>
                    <dd>{activeSession.variance ?? '-'} &middot; {numbers.format(activeSession.receiptCount)}</dd>
                  </div>
                </dl>
              ) : (
                <InlineNotice tone="info" message={copy.tellerNoClosedSessionNote} />
              )}

              {activeSession?.closedAt && (
                <div className="nidhi-teller-row-sub">
                  {copy.tellerClosedAtLabel}: {activeSession.closedAt.replace('T', ' ').slice(0, 16)}
                </div>
              )}

              {reviewerRole ? (
                reviewerRole === 'maker' ? (
                  <div className="nidhi-teller-card-actions">
                    <ActionButton
                      variant="primary-pill"
                      size="sm"
                      icon="fact_check"
                      disabled={busy || !ready}
                      onClick={() => setDayCloseModalOpen(true)}
                    >
                      {copy.tellerSubmitDayCloseModalBtn}
                    </ActionButton>
                    <ActionButton
                      variant="outline-pill"
                      size="sm"
                      icon="restore"
                      disabled={busy || !ready}
                      onClick={() => {
                        setDReopenReason('');
                        setDayReopenModalOpen(true);
                      }}
                    >
                      {copy.tellerRequestReopenModalBtn}
                    </ActionButton>
                  </div>
                ) : null
              ) : (
                <InlineNotice tone="info" message={copy.customerMakerRequiredNote} />
              )}
            </PanelCard>

            <PanelCard
              id="customer-day-close-preview-title"
              title={copy.customerDayClosePreviewTitle}
              icon="calculate"
              iconTone="info"
              variant="elevated"
              size="md"
              headerAction={
                reviewerRole ? (
                  <ActionButton
                    variant="ghost"
                    size="sm"
                    icon="restart_alt"
                    disabled={busy || !ready}
                    onClick={() => {
                      setDCounts({});
                      setPreview(null);
                    }}
                  >
                    {copy.tellerResetCountsBtn}
                  </ActionButton>
                ) : undefined
              }
            >
              {reviewerRole ? (
                <form className="workspace-stack" onSubmit={handlePreview}>
                  <label className="workspace-field">
                    <span>{copy.opsValueDate}</span>
                    <input
                      name="businessDate"
                      type="date"
                      className="form-control"
                      value={dDate}
                      onChange={(e) => setDDate(e.target.value)}
                      required
                    />
                  </label>
                  <div className="nidhi-denom-grid">
                    {DENOMINATIONS.map((d) => {
                      const val = dCounts[d] ?? 0;
                      return (
                        <label
                          key={d}
                          className={`nidhi-denom-tile${val > 0 ? ' nidhi-denom-tile--active' : ''}`}
                        >
                          <span className="nidhi-denom-tile__label">&#8377;{numbers.format(d)}</span>
                          <input
                            name={`denom_${d}`}
                            type="number"
                            min={0}
                            step={1}
                            value={val}
                            onChange={(e) =>
                              setDCounts((prev) => ({
                                ...prev,
                                [d]: Math.max(0, Number(e.target.value || 0)),
                              }))
                            }
                            className="form-control"
                          />
                        </label>
                      );
                    })}
                  </div>
                  <div className="workspace-form-actions">
                    <ActionButton
                      type="submit"
                      variant="primary-pill"
                      size="sm"
                      icon="preview"
                      disabled={busy || !ready}
                    >
                      {copy.previewDayCloseBtn}
                    </ActionButton>
                  </div>
                </form>
              ) : (
                <InlineNotice tone="info" message={copy.customerMakerRequiredNote} />
              )}

              {preview && (
                <div className="nidhi-teller-preview-box">
                  <div className="nidhi-teller-preview-head">
                    <strong>{copy.tellerPreviewSummaryTitle}</strong>
                    <StatusBadge
                      status={preview.varianceType}
                      label={varianceLabel(preview.varianceType)}
                      size="sm"
                    />
                  </div>
                  <dl className="workspace-kv-grid">
                    <div>
                      <dt>{copy.tellerBalance}</dt>
                      <dd>{displayFormat.value(preview.expectedClosing)}</dd>
                    </div>
                    <div>
                      <dt>{copy.tellerCountedClosingLabel}</dt>
                      <dd>{preview.countedClosing}</dd>
                    </div>
                    <div>
                      <dt>{copy.tellerVarianceLabel}</dt>
                      <dd>{preview.variance}</dd>
                    </div>
                    <div>
                      <dt>{copy.tellerBlockersLabel}</dt>
                      <dd>{numbers.format(preview.blockers.length)}</dd>
                    </div>
                  </dl>
                  {preview.breakdown.some((b) => b.pieceCount > 0) && (
                    <div>
                      <div className="nidhi-teller-row-sub">{copy.tellerDenominationBreakdownLabel}</div>
                      <ul className="nidhi-chip-list">
                        {preview.breakdown
                          .filter((b) => b.pieceCount > 0)
                          .map((b) => (
                            <li key={b.denomination} className="nidhi-chip">
                              &#8377;{numbers.format(b.denomination)} &times; {numbers.format(b.pieceCount)} = {displayFormat.value(b.lineTotal)}
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                  {preview.blockers.length > 0 && (
                    <div className="nidhi-teller-blockers">
                      {preview.blockers.map((blocker) => (
                        <StatusBadge key={blocker} status="PENDING" label={blocker} tone="warning" size="sm" />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </PanelCard>
          </div>

          {reviewerRole === 'checker' && (
            <div className="workspace-grid-2">
              <PanelCard
                id="customer-execute-day-close-title"
                title={copy.customerExecuteDayCloseBtn}
                icon="verified"
                iconTone={data.summary.activeSessionStatus === 'EXCEPTION_REVIEW' ? 'warning' : 'success'}
                variant="elevated"
                size="md"
              >
                <form
                  className="workspace-form-grid"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fd = new FormData(e.currentTarget);
                    const remarks = String(fd.get('remarks') ?? '').trim();
                    const variance = data.summary.activeSessionStatus === 'EXCEPTION_REVIEW';
                    void postTeller(
                      {
                        command: variance ? 'approveCashVarianceClose' : 'executeDayClose',
                        businessDate: selectedClose?.businessDate ?? String(fd.get('businessDate') ?? businessDate),
                        counts: selectedClose?.counts ?? countsFromState(),
                        ...(remarks ? { remarks } : {}),
                      },
                      {
                        successMsg: variance ? copy.tellerVarianceApprovedMsg : copy.tellerDayClosedMsg,
                      },
                    );
                  }}
                >
                  <label className="workspace-field">
                    <span>{copy.opsValueDate}</span>
                    <input
                      name="businessDate"
                      type="date"
                      className="form-control"
                      defaultValue={selectedClose?.businessDate ?? businessDate}
                      required
                    />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.remarksLabel}</span>
                    <input
                      name="remarks"
                      className="form-control"
                      required={data.summary.activeSessionStatus === 'EXCEPTION_REVIEW'}
                    />
                  </label>
                  {selectedClose && selectedClose.counts.some((row) => row.pieceCount > 0) && (
                    <div className="nidhi-field-span-all">
                      <span className="nidhi-teller-row-sub">{copy.tellerApprovedCountsLabel}</span>
                      <ul className="nidhi-chip-list">
                        {selectedClose.counts
                          .filter((row) => row.pieceCount > 0)
                          .map((row) => (
                            <li key={row.denomination} className="nidhi-chip">
                              &#8377;{numbers.format(row.denomination)} &times; {numbers.format(row.pieceCount)}
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                  <div className="workspace-form-actions nidhi-field-span-all">
                    <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                      {data.summary.activeSessionStatus === 'EXCEPTION_REVIEW'
                        ? copy.customerApproveCashVariance
                        : copy.customerExecuteDayCloseBtn}
                    </button>
                  </div>
                </form>
              </PanelCard>

              <PanelCard
                id="customer-reopen-day-title"
                title={copy.customerReopenDayBtn}
                icon="restore"
                iconTone="info"
                variant="elevated"
                size="md"
              >
                <form
                  className="workspace-form-grid"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fd = new FormData(e.currentTarget);
                    void postTeller(
                      {
                        command: 'reopenBusinessDay',
                        businessDate: selectedReopen?.businessDate ?? String(fd.get('businessDate') ?? businessDate),
                        reason: selectedReopen?.reason ?? String(fd.get('reason') ?? '').trim(),
                      },
                      { successMsg: copy.tellerDayReopenedMsg },
                    );
                  }}
                >
                  <label className="workspace-field">
                    <span>{copy.opsValueDate}</span>
                    <input
                      name="businessDate"
                      type="date"
                      className="form-control"
                      defaultValue={selectedReopen?.businessDate ?? businessDate}
                      required
                    />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.remarksLabel}</span>
                    <input
                      name="reason"
                      className="form-control"
                      defaultValue={selectedReopen?.reason ?? ''}
                      required
                      minLength={3}
                    />
                  </label>
                  <div className="workspace-form-actions nidhi-field-span-all">
                    <button type="submit" className="btn btn-secondary" disabled={busy || !ready}>
                      {copy.customerReopenDayBtn}
                    </button>
                  </div>
                </form>
              </PanelCard>
            </div>
          )}

          <PanelCard
            id="customer-session-history-title"
            title={copy.tellerSessionHistoryTitle}
            icon="history"
            iconTone="neutral"
            variant="elevated"
            size="md"
            className="nidhi-teller-history-panel"
          >
            <DataTable
              copy={copy}
              rows={data.sessions}
              columns={sessionColumns}
              rowKey={(s) => s.id}
              caption={copy.tellerSessionHistoryTitle}
              emptyTitle={copy.tellerNoClosedSessionNote}
            />
          </PanelCard>
        </div>
      )}

      {activeTab === 'cheques' && (
        <div id="panel-cheques" role="tabpanel" aria-labelledby="tab-cheques" className="workspace-stack">
          <PanelCard
            id="customer-cheque-register-title"
            title={copy.customerChequeRegisterTitle}
            icon="fact_check"
            iconTone="warning"
            variant="elevated"
            size="md"
          >
            <DataTable
              copy={copy}
              rows={filteredCheques}
              columns={chequeColumns}
              rowKey={(c) => c.id}
              caption={copy.customerChequeRegisterTitle}
              emptyTitle={copy.customerNoCheques}
              toolbar={
                <div className="nidhi-p4-filter-pills" role="group" aria-label={copy.customerChequeRegisterTitle}>
                  {chequeFilterItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`nidhi-p4-filter-pill${chequeFilter === item.id ? ' is-active' : ''}`}
                      onClick={() => setChequeFilter(item.id)}
                    >
                      <span>{item.label}</span>
                      <span>({item.count})</span>
                    </button>
                  ))}
                </div>
              }
            />
          </PanelCard>
        </div>
      )}

      {activeTab === 'movements' && (
        <div id="panel-movements" role="tabpanel" aria-labelledby="tab-movements" className="workspace-stack">
          <CustomerCashTransferPanel
            copy={copy}
            reviewerRole={reviewerRole}
            currentUserId={currentUserId}
            ready={ready}
            busy={busy}
            businessDate={businessDate}
            transfers={data.cashTransfers}
            staffUsers={data.staffUsers}
            createOpen={transferCreateOpen}
            onCreateOpenChange={setTransferCreateOpen}
            runTellerCommand={async (payload, successMsg) =>
              postTeller(payload, { successMsg })
            }
          />
          <PanelCard
            id="customer-cash-movements-title"
            title={copy.customerCashMovementsTitle}
            icon="payments"
            iconTone="info"
            variant="elevated"
            size="md"
          >
            <DataTable
              copy={copy}
              rows={filteredMovements}
              columns={movementColumns}
              rowKey={(m) => m.id}
              caption={copy.customerCashMovementsTitle}
              emptyTitle={copy.customerNoMovements}
              toolbar={
                <div className="nidhi-p4-filter-pills" role="group" aria-label={copy.customerCashMovementsTitle}>
                  {movementFilterItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`nidhi-p4-filter-pill${movementFilter === item.id ? ' is-active' : ''}`}
                      onClick={() => setMovementFilter(item.id)}
                    >
                      <span>{item.label}</span>
                      <span>({item.count})</span>
                    </button>
                  ))}
                </div>
              }
            />
          </PanelCard>
        </div>
      )}

      {/* Open Teller Session Modal */}
      <ModalDialog
        open={openSessionModal}
        onClose={() => setOpenSessionModal(false)}
        title={copy.openSessionBtn}
        subtitle={copy.customerTellerSessionTitle}
        icon="point_of_sale"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <ActionButton variant="secondary" size="sm" onClick={() => setOpenSessionModal(false)}>
              {copy.uiCancel}
            </ActionButton>
            <ActionButton
              type="submit"
              form="teller-open-session-form"
              variant="primary-pill"
              size="sm"
              icon="lock_open"
              disabled={busy || !ready}
            >
              {copy.openSessionBtn}
            </ActionButton>
          </>
        }
      >
        <form
          id="teller-open-session-form"
          className="workspace-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const opening = String(fd.get('openingBalance') ?? '').trim();
            const ok = await postTeller(
              {
                command: 'openSession',
                businessDate: String(fd.get('businessDate') ?? businessDate),
                ...(opening ? { openingBalance: opening } : {}),
              },
              { successMsg: copy.tellerSessionOpenedMsg },
            );
            if (ok) setOpenSessionModal(false);
          }}
        >
          <label className="workspace-field">
            <span>{copy.opsValueDate}</span>
            <input name="businessDate" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
          <label className="workspace-field">
            <span>{copy.tellerOpeningBalanceLabel}</span>
            <input name="openingBalance" className="form-control" inputMode="decimal" placeholder="0.00" />
          </label>
        </form>
      </ModalDialog>

      {/* Maker Submit Day-End Modal */}
      <ModalDialog
        open={dayCloseModalOpen}
        onClose={() => setDayCloseModalOpen(false)}
        title={copy.tellerSubmitDayCloseModalBtn}
        subtitle={dDate}
        icon="fact_check"
        size="md"
        closeLabel={copy.uiClose}
      >
        <div className="workspace-stack">
          <label className="workspace-field">
            <span>{copy.opsValueDate}</span>
            <input
              name="dayCloseDate"
              type="date"
              className="form-control"
              value={dDate}
              onChange={(e) => setDDate(e.target.value)}
            />
          </label>
          <EmbeddedComplianceSubmitter
            copy={copy}
            language={language}
            activeBranchId={activeBranchId}
            reviewerRole={reviewerRole}
            compact
            targetKind="dayClose"
            businessRef={dDate}
            title={copy.customerExecuteDayCloseBtn}
            target={{ businessDate: dDate, counts: countsFromState() }}
            onRecorded={() => router.refresh()}
          />
        </div>
      </ModalDialog>

      {/* Maker Request Day Reopen Modal */}
      <ModalDialog
        open={dayReopenModalOpen}
        onClose={() => setDayReopenModalOpen(false)}
        title={copy.tellerRequestReopenModalBtn}
        subtitle={dDate}
        icon="restore"
        size="md"
        closeLabel={copy.uiClose}
      >
        <div className="workspace-stack">
          <div className="nidhi-compact-form-grid nidhi-compact-form-grid--2">
            <label className="workspace-field">
              <span>{copy.opsValueDate}</span>
              <input
                name="tellerReopenDate"
                type="date"
                className="form-control"
                value={dDate}
                onChange={(e) => setDDate(e.target.value)}
              />
            </label>
            <label className="workspace-field">
              <span>{copy.remarksLabel}</span>
              <input
                name="tellerReopenReason"
                className="form-control"
                value={dReopenReason}
                onChange={(e) => setDReopenReason(e.target.value)}
                placeholder={copy.reopenReasonLabel}
              />
            </label>
          </div>
          {dReopenReason.trim() && (
            <EmbeddedComplianceSubmitter
              copy={copy}
              language={language}
              activeBranchId={activeBranchId}
              reviewerRole={reviewerRole}
              compact
              targetKind="dayReopen"
              businessRef={dDate}
              title={copy.customerReopenDayBtn}
              target={{ businessDate: dDate, reason: dReopenReason.trim() }}
              onRecorded={() => router.refresh()}
            />
          )}
        </div>
      </ModalDialog>

      {/* Receive Cheque Modal */}
      <ModalDialog
        open={receiveChequeModalOpen}
        onClose={() => setReceiveChequeModalOpen(false)}
        title={copy.customerReceiveChequeBtn}
        subtitle={copy.customerChequeRegisterTitle}
        icon="post_add"
        size="md"
        closeLabel={copy.uiClose}
        footer={
          <>
            <ActionButton variant="secondary" size="sm" onClick={() => setReceiveChequeModalOpen(false)}>
              {copy.uiCancel}
            </ActionButton>
            <ActionButton
              type="submit"
              form="teller-receive-cheque-form"
              variant="primary-pill"
              size="sm"
              icon="save"
              disabled={busy || !ready || !activeLoan}
            >
              {copy.customerReceiveChequeBtn}
            </ActionButton>
          </>
        }
      >
        <form
          id="teller-receive-cheque-form"
          className="nidhi-compact-form-grid nidhi-compact-form-grid--2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!selectedMember || !activeLoan) return;
            const fd = new FormData(e.currentTarget);
            const interestRaw = String(fd.get('interestAmt') ?? '').trim();
            const ok = await postTeller(
              {
                command: 'receiveCheque',
                chequeNumber: String(fd.get('chequeNumber') ?? '').trim(),
                bankName: String(fd.get('bankName') ?? '').trim(),
                chequeDate: String(fd.get('chequeDate') ?? businessDate),
                memberProfileId: selectedMember.id,
                loanId: activeLoan.id,
                principalAmt: String(fd.get('principalAmt') ?? '').trim(),
                ...(interestRaw ? { interestAmt: interestRaw } : {}),
              },
              { successMsg: copy.tellerChequeReceivedMsg },
            );
            if (ok) setReceiveChequeModalOpen(false);
          }}
        >
          <label className="workspace-field">
            <span>{copy.chequeNumber}</span>
            <input
              name="chequeNumber"
              className="form-control"
              required
              minLength={2}
              maxLength={40}
              placeholder={copy.tellerChequeNumberPlaceholder}
            />
          </label>
          <label className="workspace-field">
            <span>{copy.customerBankNameLabel}</span>
            <input
              name="bankName"
              className="form-control"
              required
              minLength={2}
              maxLength={100}
              placeholder={copy.tellerBankNamePlaceholder}
            />
          </label>
          <label className="workspace-field">
            <span>{copy.tellerChequeDateLabel}</span>
            <input name="chequeDate" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
          <label className="workspace-field">
            <span>{copy.members}</span>
            <select
              name="memberProfileId"
              className="form-control"
              required
              value={selectedMember?.id ?? ''}
              onChange={(e) => handleMemberChange(e.target.value)}
            >
              {data.approvedMembers.map((m) => (
                <option key={m.id} value={m.id}>{m.memberNumber} &middot; {m.name}</option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.loanCode}</span>
            <select
              name="loanId"
              className="form-control"
              required
              value={activeLoan?.id ?? ''}
              onChange={(e) => handleLoanChange(e.target.value)}
              disabled={memberLoans.length === 0}
            >
              {memberLoans.length === 0 ? (
                <option value="">{copy.customerNone}</option>
              ) : memberLoans.map((l) => (
                <option key={l.id} value={l.id}>{l.code} ({l.suggestedAmount})</option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>{copy.tellerPrincipalAmtLabel}</span>
            <input
              name="principalAmt"
              className="form-control"
              inputMode="decimal"
              required
              value={chequePrincipal}
              onChange={(e) => setChequePrincipal(e.target.value)}
              placeholder="0.00"
            />
          </label>
          <label className="workspace-field nidhi-field-span-all">
            <span>{copy.tellerInterestAmtLabel}</span>
            <input name="interestAmt" className="form-control" inputMode="decimal" placeholder="0.00" />
          </label>
          {memberLoans.length === 0 && (
            <div className="nidhi-field-span-all">
              <InlineNotice tone="warning" message={copy.tellerNoMatchingLoansNote} />
            </div>
          )}
        </form>
      </ModalDialog>

      {/* Maker Submit Clearing Modal */}
      <ModalDialog
        open={Boolean(submitClearingCheque)}
        onClose={() => setSubmitClearingCheque(null)}
        title={copy.tellerSubmitClearingBtn}
        subtitle={submitClearingCheque ? `${submitClearingCheque.chequeNumber} · ${submitClearingCheque.amount}` : undefined}
        icon="verified"
        size="md"
        closeLabel={copy.uiClose}
      >
        <div className="workspace-stack">
          <div className="nidhi-compact-form-grid nidhi-compact-form-grid--2">
            <label className="workspace-field">
              <span>{copy.opsRequestRef}</span>
              <input
                name="dSourceRef"
                className="form-control"
                value={modalSourceRef}
                onChange={(e) => setModalSourceRef(e.target.value)}
                placeholder={copy.tellerSourceRefPlaceholder}
              />
            </label>
            <label className="workspace-field">
              <span>{copy.opsValueDate}</span>
              <input
                name="clearingBusinessDate"
                type="date"
                className="form-control"
                value={dDate}
                onChange={(e) => setDDate(e.target.value)}
              />
            </label>
          </div>
          {submitClearingCheque && modalSourceRef.trim() && (
            <EmbeddedComplianceSubmitter
              key={submitClearingCheque.id}
              copy={copy}
              language={language}
              activeBranchId={activeBranchId}
              reviewerRole={reviewerRole}
              compact
              targetKind="chequeClear"
              businessRef={modalSourceRef.trim()}
              title={copy.customerClearChequeBtn}
              target={{
                chequeId: submitClearingCheque.id,
                sourceRef: modalSourceRef.trim(),
                sequence: 1,
                businessDate: dDate,
              }}
              onRecorded={() => router.refresh()}
            />
          )}
        </div>
      </ModalDialog>

      {/* Maker Request Reversal Modal */}
      <ModalDialog
        open={Boolean(reversalModalCheque)}
        onClose={() => setReversalModalCheque(null)}
        title={copy.tellerRequestReversalBtn}
        subtitle={reversalModalCheque ? `${reversalModalCheque.chequeNumber} · ${reversalModalCheque.amount}` : undefined}
        icon="undo"
        size="md"
        closeLabel={copy.uiClose}
      >
        <div className="workspace-stack">
          <div className="nidhi-compact-form-grid nidhi-compact-form-grid--2">
            <label className="workspace-field">
              <span>{copy.opsRequestRef}</span>
              <input
                name="dRevSourceRef"
                className="form-control"
                value={modalSourceRef}
                onChange={(e) => setModalSourceRef(e.target.value)}
                placeholder={copy.tellerSourceRefPlaceholder}
              />
            </label>
            <label className="workspace-field">
              <span>{copy.opsValueDate}</span>
              <input
                name="revBusinessDate"
                type="date"
                className="form-control"
                value={dDate}
                onChange={(e) => setDDate(e.target.value)}
              />
            </label>
          </div>
          {reversalModalCheque?.clearedEventId && modalSourceRef.trim() && (
            <EmbeddedComplianceSubmitter
              key={reversalModalCheque.id}
              copy={copy}
              language={language}
              activeBranchId={activeBranchId}
              reviewerRole={reviewerRole}
              compact
              targetKind="reverseEvent"
              businessRef={modalSourceRef.trim()}
              title={copy.customerBounceChequeBtn}
              target={{
                originalEventId: reversalModalCheque.clearedEventId,
                sourceRef: modalSourceRef.trim(),
                sequence: 1,
                businessDate: dDate,
              }}
              onRecorded={() => router.refresh()}
            />
          )}
        </div>
      </ModalDialog>

      {/* Checker Clear Cheque Modal */}
      <ModalDialog
        open={Boolean(clearModalCheque)}
        onClose={() => setClearModalCheque(null)}
        title={copy.customerClearChequeBtn}
        subtitle={clearModalCheque ? `${clearModalCheque.chequeNumber} · ${clearModalCheque.amount}` : undefined}
        icon="task_alt"
        size="md"
        closeLabel={copy.uiClose}
        footer={
          <>
            <ActionButton variant="secondary" size="sm" onClick={() => setClearModalCheque(null)}>
              {copy.uiCancel}
            </ActionButton>
            <ActionButton
              type="submit"
              form="teller-clear-cheque-form"
              variant="primary-pill"
              size="sm"
              icon="task_alt"
              disabled={busy || !ready || creditBankLines.length === 0}
            >
              {copy.customerClearChequeBtn}
            </ActionButton>
          </>
        }
      >
        <form
          id="teller-clear-cheque-form"
          className="nidhi-compact-form-grid nidhi-compact-form-grid--2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!clearModalCheque) return;
            const fd = new FormData(e.currentTarget);
            const ok = await postTeller(
              {
                command: 'settleCheque',
                chequeId: clearModalCheque.id,
                sourceRef: String(fd.get('sourceRef') ?? '').trim(),
                sequence: 1,
                businessDate: String(fd.get('businessDate') ?? businessDate),
                outcome: 'CLEARED',
                settlementLineId: String(fd.get('settlementLineId') ?? ''),
              },
              { successMsg: copy.tellerChequeClearedMsg },
            );
            if (ok) setClearModalCheque(null);
          }}
        >
          {creditBankLines.length === 0 && (
            <div className="nidhi-field-span-all">
              <InlineNotice tone="warning" message={copy.tellerNoBankLinesNote} />
            </div>
          )}
          <label className="workspace-field">
            <span>{copy.opsRequestRef}</span>
            <input
              name="sourceRef"
              className="form-control"
              required
              placeholder={copy.tellerSourceRefPlaceholder}
            />
          </label>
          <label className="workspace-field">
            <span>{copy.opsValueDate}</span>
            <input name="businessDate" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
          <label className="workspace-field nidhi-field-span-all">
            <span>{copy.customerBankLineLabel}</span>
            <select name="settlementLineId" className="form-control" required defaultValue="">
              <option value="" disabled>{copy.customerBankLineLabel}</option>
              {creditBankLines.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.reference || l.postingDate} &middot; {l.bankLabel} ({displayFormat.value(l.amount)})
                </option>
              ))}
            </select>
          </label>
        </form>
      </ModalDialog>

      {/* Checker Return Cheque Modal */}
      <ModalDialog
        open={Boolean(returnModalCheque)}
        onClose={() => setReturnModalCheque(null)}
        title={copy.customerBounceChequeBtn}
        subtitle={returnModalCheque ? `${returnModalCheque.chequeNumber} · ${returnModalCheque.amount}` : undefined}
        icon="assignment_return"
        size="sm"
        closeLabel={copy.uiClose}
        footer={
          <>
            <ActionButton variant="secondary" size="sm" onClick={() => setReturnModalCheque(null)}>
              {copy.uiCancel}
            </ActionButton>
            <ActionButton
              type="submit"
              form="teller-return-cheque-form"
              variant="primary-pill"
              size="sm"
              tone="danger"
              icon="assignment_return"
              disabled={busy || !ready}
            >
              {copy.customerBounceChequeBtn}
            </ActionButton>
          </>
        }
      >
        <form
          id="teller-return-cheque-form"
          className="workspace-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!returnModalCheque) return;
            const fd = new FormData(e.currentTarget);
            const ok = await postTeller(
              {
                command: 'settleCheque',
                chequeId: returnModalCheque.id,
                sourceRef: String(fd.get('sourceRef') ?? '').trim(),
                sequence: 1,
                businessDate: String(fd.get('businessDate') ?? businessDate),
                outcome: 'RETURNED',
                returnReason: String(fd.get('returnReason') ?? '').trim(),
              },
              { successMsg: copy.tellerChequeReturnedMsg },
            );
            if (ok) setReturnModalCheque(null);
          }}
        >
          <label className="workspace-field">
            <span>{copy.opsRequestRef}</span>
            <input
              name="sourceRef"
              className="form-control"
              required
              placeholder={copy.tellerSourceRefPlaceholder}
            />
          </label>
          <label className="workspace-field">
            <span>{copy.opsValueDate}</span>
            <input name="businessDate" type="date" className="form-control" defaultValue={businessDate} required />
          </label>
          <label className="workspace-field">
            <span>{copy.tellerReturnReasonLabel}</span>
            <input
              name="returnReason"
              className="form-control"
              required
              minLength={2}
              maxLength={255}
              placeholder={copy.tellerReturnReasonPlaceholder}
            />
          </label>
        </form>
      </ModalDialog>
    </div>
  );
}
