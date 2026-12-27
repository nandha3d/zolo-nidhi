'use client';

import { useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import CustomerCollateralCustodyPanel from '@/components/nidhi/CustomerCollateralCustodyPanel';
import EmbeddedComplianceSubmitter from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import type { CollateralCustodyRecord } from '@/lib/nidhi/collateralCustody';
import {
  ActionButton,
  DashboardIllustration,
  ModalDialog,
  InlineNotice,
  MetricStrip,
  PageHeader,
  SectionTabs,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_LENDING_API_PATH, NIDHI_CUSTOMER_MEMBERS_PATH } from '@/lib/nidhi/edition';
import LoanTimelineModal from './LoanTimelineModal';
import LoanSchemeV2Modal from './LoanSchemeV2Modal';
import { LoanV2PaymentModal, LoanV2SanctionModal } from './LoanV2LifecycleModal';
import { LoanEconomicApprovals, LoanEconomicProposal } from './LoanEconomicRestructure';

const subscribeToHydration = () => () => {};

export type LendingData = {
  v2OriginationEnabled: boolean;
  v2RescheduleEnabled: boolean;
  v2RestructureEnabled: boolean;
  v2RepeatRestructureEnabled: boolean;
  pendingEconomicApprovals: Awaited<ReturnType<typeof import('@/lib/nidhi/customerLending').getNidhiCustomerLendingData>>['pendingEconomicApprovals'];
  summary: {
    totalLoans: number;
    pendingFunding: number;
    activeLoans: number;
    approvedTerms: number;
  };
  loans: {
    id: string;
    loanId: string;
    loanCode: string;
    memberProfileId?: string;
    memberNumber: string;
    memberName: string;
    collateralClass: string;
    principal: string;
    outstandingPrincipal: string;
    interestRate: string;
    tenure: number;
    status: string;
    npaBucket: string;
    collateralReleaseStatus: string;
    funded: boolean;
    schemeVersionId: string | null;
    hasEconomicRevision: boolean;
    lastEconomicCutoff: string | null;
    signedStartDate: string | null;
    v2ReadyForRelease: boolean;
  }[];
  terms: {
    id: string;
    collateralClass: string;
    maxLtvPct: string;
    maxTenureMonths: number;
    maxRateSpreadPct: string;
    memberExposureCap: string;
    maxValuationAgeDays: number;
    maxRescheduleShiftDays: number | null;
  }[];
  pendingTerms: {
    id: string;
    collateralClass: string;
    maxLtvPct: string;
    maxTenureMonths: number;
    maxRateSpreadPct: string;
    memberExposureCap: string;
    maxValuationAgeDays: number;
    maxRescheduleShiftDays: number | null;
    evidenceHash: string;
  }[];
  activePolicyVersionId: string | null;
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
    valueDate: string | null;
    reference: string;
    description: string;
    direction: 'CREDIT' | 'DEBIT';
    amount: string;
    bankLabel: string;
  }[];
  checkerUsers: { id: string; username: string }[];
  approvedMembers: { id: string; customerId: string; memberNumber: string; name: string }[];
  unencumberedFds: { id: string; accountNumber: string; customerId: string; memberNumber: string; amount: string; maturityDate: string }[];
  collateralCustody: CollateralCustodyRecord[];
  loanDrafts?: {
    draftId: string;
    loanCode: string;
    customerId: string;
    memberNumber: string;
    memberName: string;
    collateralClass: 'GOLD' | 'PROPERTY' | 'FD_LIEN';
    collateralId?: string;
    collateralLabel?: string;
    requestedPrincipal: string;
    tenureMonths: number;
    annualRatePct: number;
    purpose?: string;
    status: 'DRAFT_ENTRY' | 'COLLATERAL_LINKED' | 'SANCTIONED';
    createdAt: string;
    updatedAt: string;
  }[];
  pendingLifecycleApprovals: {
    id: string;
    entityType: string;
    entityId: string;
    requestedById: string;
    reviewNote: string;
    createdAt: string;
  }[];
  loanSchemes?: {
    id: string;
    code: string;
    versionCode: string;
    securityType: string;
    annualRatePct: string;
    maxLtvPct: string;
    minTenureMonths: number;
    maxTenureMonths: number;
    effectiveFrom: string;
    effectiveTo: string;
    retiredAt: string | null;
  }[];
  canonicalLoanSchemes?: {
    id: string;
    schemeCode: string;
    name: string;
    revisionNumber: number;
    lendingTermsId: string;
    collateralClass: string;
    status: string;
    effectiveFrom: string;
    effectiveTo: string;
    minPrincipal: string;
    maxPrincipal: string;
    annualRatePct: string;
    maxLtvPct: string;
    minTenureMonths: number;
    maxTenureMonths: number;
    pricingMethod: string;
    repaymentFrequency: string;
    calculationTerms?: import('@/lib/nidhi/lendingCalculationV2').NidhiLoanCalculationV2Terms | null;
  }[];
  collateralValuations?: {
    id: string;
    collateralRef: string;
    collateralClass: string;
    valuationDate: string;
    validUntilDate: string;
    grossMarketValue: string;
    eligibleValue: string;
    status: string;
  }[];
  collateralCustodyEvents?: {
    id: string;
    collateralRef: string;
    loanId: string | null;
    eventType: string;
    vaultLocation: string | null;
    handoverReceiptRef: string | null;
    createdAt: string;
  }[];
  pendingLoanSchemes?: {
    approvalId: string;
    schemeId: string;
    requestedById: string;
    createdAt: string;
    code: string;
    versionCode: string;
    collateralClass: string;
    effectiveFrom: string;
    effectiveTo: string;
  }[];
};

type LendingDecisionKind = 'sanctionLoan' | 'fundLoanApproval' | 'fundLoanLedger' | 'settleLoan';

type LendingTab = 'portfolio' | 'pipeline' | 'custody' | 'terms';

function normalizeLendingTab(raw?: string): LendingTab {
  switch (raw) {
    case 'portfolio':
    case 'pipeline':
    case 'custody':
    case 'terms':
      return raw;
    default:
      return 'portfolio';
  }
}

export default function CustomerLendingClient({
  copy,
  language,
  activeBranchId,
  businessDate,
  reviewerRole,
  data,
  initialMember,
  initialTab,
  initialLoanId,
}: {
  copy: typeof en.nidhi;
  language: string;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  initialMember?: string;
  initialTab?: string;
  initialLoanId?: string;
  data: LendingData;
}) {
  const router = useRouter();
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [collateralFilter, setCollateralFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [activeTab, setActiveTab] = useState<LendingTab>(normalizeLendingTab(initialTab));
  const [timelineLoanId, setTimelineLoanId] = useState<string | null>(initialLoanId ?? null);
  const [schemeV2Open, setSchemeV2Open] = useState(false);
  const [v2SanctionOpen, setV2SanctionOpen] = useState(false);
  const [v2PaymentLoan, setV2PaymentLoan] = useState<LendingData['loans'][number] | null>(null);
  const [economicOpen, setEconomicOpen] = useState(false);
  const [schemeV2Preview, setSchemeV2Preview] = useState<NonNullable<LendingData['canonicalLoanSchemes']>[number] | null>(null);
  const [quoteDrawerOpen, setQuoteDrawerOpen] = useState(Boolean(initialMember));
  const [selectedCustomerId, setSelectedCustomerId] = useState(initialMember ?? data.approvedMembers[0]?.customerId ?? '');
  const [selectedClass, setSelectedClass] = useState<'FD_LIEN' | 'GOLD' | 'PROPERTY'>('FD_LIEN');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const [quoteOutput, setQuoteOutput] = useState<Record<string, unknown> | null>(null);

  const [sLoanCode, setSLoanCode] = useState('');
  const [sCustomerId, setSCustomerId] = useState(initialMember ?? data.approvedMembers[0]?.customerId ?? '');
  const [sCollateralId, setSCollateralId] = useState(data.unencumberedFds[0]?.id ?? '');
  const [sPrincipal, setSPrincipal] = useState('');
  const [sTenure, setSTenure] = useState('');
  const [sRate, setSRate] = useState('');
  const [sStartDate, setSStartDate] = useState(businessDate);
  const [sTermsId, setSTermsId] = useState(data.terms[0]?.id ?? '');
  const [dLoanId, setDLoanId] = useState(data.loans[0]?.loanId ?? '');
  const [dSettlementLineId, setDSettlementLineId] = useState(
    data.bankLines.find((l) => l.direction === 'DEBIT')?.id ?? '',
  );
  const [dSourceRef, setDSourceRef] = useState('');
  const [dReleasedById, setDReleasedById] = useState(data.checkerUsers[0]?.id ?? '');
  const [settleLoanId, setSettleLoanId] = useState(
    data.loans.find((l) => l.v2ReadyForRelease || (!l.schemeVersionId && ['active', 'overdue'].includes(l.status)))?.loanId ?? '',
  );

  const numbers = new Intl.NumberFormat('en-IN');

  const memberFds = useMemo(
    () => data.unencumberedFds.filter((fd) => !selectedCustomerId || fd.customerId === selectedCustomerId),
    [data.unencumberedFds, selectedCustomerId],
  );

  const filteredLoans = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.loans.filter((l) => {
      if (collateralFilter !== 'all' && l.collateralClass !== collateralFilter) return false;
      if (!q) return true;
      return (
        l.loanCode.toLowerCase().includes(q) ||
        l.memberNumber.toLowerCase().includes(q) ||
        l.memberName.toLowerCase().includes(q)
      );
    });
  }, [data.loans, collateralFilter, query]);

  const debitBankLines = useMemo(
    () => data.bankLines.filter((l) => l.direction === 'DEBIT'),
    [data.bankLines],
  );

  async function postLending(payload: Record<string, unknown>, onQuote = false): Promise<Record<string, unknown> | null> {
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_LENDING_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (res.status === 409 && json?.error === 'NIDHI_LENDING_TERMS_ALREADY_EXIST') {
        throw new Error(copy.lendingTermsAlreadyExist);
      }
      if (!res.ok) throw new Error(json?.error || copy.readError);
      if (payload.command === 'previewCanonicalLoanScheme' || payload.command === 'quoteV2LoanPayment' ||
          (payload.command === 'quoteLoan' && !onQuote)) return (json?.data as Record<string, unknown>) ?? null;
      if (onQuote) {
        setQuoteOutput((json?.data as Record<string, unknown>) ?? null);
      } else {
        setNotice({ error: false, message: copy.dividendSaved });
        router.refresh();
      }
      return (json?.data as Record<string, unknown>) ?? null;
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
      return null;
    } finally {
      setBusy(false);
    }
  }

  function handleQuote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    const collateralId = String(fd.get('collateralId') ?? '').trim();
    void postLending(
      {
        command: 'quoteLoan',
        customerId: String(fd.get('customerId') ?? ''),
        collateralClass: String(fd.get('collateralClass') ?? 'FD_LIEN'),
        ...(collateralId ? { collateralId } : {}),
        requestedPrincipal: String(fd.get('requestedPrincipal') ?? '').trim(),
        tenureMonths: Number(fd.get('tenureMonths') ?? 6),
        annualRatePct: Number(fd.get('annualRatePct') ?? 12),
      },
      true,
    );
  }

  const [historyLoanId, setHistoryLoanId] = useState(data.loans[0]?.loanId ?? '');
  const [scheduleHistory, setScheduleHistory] = useState<{
    id: string;
    version: number;
    shiftDays: number;
    reason: string;
    businessDate: string;
    outstandingPrincipal: string;
  }[]>([]);
  const activeLoans = useMemo(
    () => data.loans.filter(loan => (loan.status === 'active' || loan.status === 'overdue') &&
      (!loan.schemeVersionId || (data.v2RescheduleEnabled && !loan.hasEconomicRevision))),
    [data.loans, data.v2RescheduleEnabled],
  );
  const eligibleEconomicLoans = data.loans.filter(loan => loan.schemeVersionId && loan.funded &&
    (!loan.lastEconomicCutoff || (data.v2RepeatRestructureEnabled && loan.lastEconomicCutoff < businessDate)) &&
    ['active', 'overdue', 'npa'].includes(loan.status));
  const pendingReschedules = useMemo(
    () =>
      data.pendingLifecycleApprovals
        .filter((a) => a.entityType === 'nidhi_loan_reschedule')
        .flatMap((a) => {
          try {
            const note = JSON.parse(a.reviewNote) as {
              loanId: string;
              firstDueDate: string;
              shiftDays: number;
              reason: string;
              intentHash: string;
            };
            return [{ approvalId: a.id, ...note }];
          } catch {
            return [];
          }
        }),
    [data.pendingLifecycleApprovals],
  );

  async function loadScheduleHistory(loanId: string) {
    if (!loanId) return;
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(`${NIDHI_CUSTOMER_LENDING_API_PATH}?scheduleHistoryLoanId=${encodeURIComponent(loanId)}`);
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setNotice({ error: true, message: body?.error ?? copy.readError });
        return;
      }
      setScheduleHistory(Array.isArray(body?.data) ? body.data : []);
    } finally {
      setBusy(false);
    }
  }

  const pendingLoans = data.loans.filter((l) => l.status === 'sanctioned' && !l.funded);
  const releasableLoans = data.loans.filter((l) => l.v2ReadyForRelease || (!l.schemeVersionId && ['active', 'overdue'].includes(l.status)));
  const executableSchemes = (data.canonicalLoanSchemes ?? []).filter(row => row.status === 'ACTIVE' && row.calculationTerms?.servicing);
  const fundingDate = pendingLoans.find(loan => loan.loanId === dLoanId)?.signedStartDate ?? businessDate;
  const lifecycleProps = { copy, language, activeBranchId, businessDate, busy, run: postLending };
  const metrics: MetricItem[] = [
    { id: 'total-loans', label: copy.securedLoansWorkbench, value: numbers.format(data.summary.totalLoans), icon: 'account_balance_wallet', tone: 'primary', onClick: () => setActiveTab('portfolio') },
    { id: 'pending-funding', label: copy.customerPendingFunding, value: numbers.format(data.summary.pendingFunding), icon: 'hourglass_top', tone: 'warning', onClick: () => setActiveTab('pipeline') },
    { id: 'active-loans', label: copy.customerActiveLoans, value: numbers.format(data.summary.activeLoans), icon: 'trending_up', tone: 'success', onClick: () => setActiveTab('portfolio') },
    { id: 'approved-terms', label: copy.lendingTermsTitle, value: numbers.format(data.summary.approvedTerms), icon: 'verified_user', tone: 'info', onClick: () => setActiveTab('terms') },
  ];

  return (
    <div className="workspace-stack">
      <PageHeader
        as="h1"
        variant="banner"
        size="sm"
        title={copy.securedLoansWorkbench}
        subtitle={copy.customerLoanQuoteNote}
        leading={<DashboardIllustration variant="growth-coins" size="sm" />}
        actions={reviewerRole ? (
          <>
          <ActionButton variant="primary-pill" size="md" icon="calculate" disabled={!ready} onClick={() => setQuoteDrawerOpen(true)}>
            {copy.customerLoanQuoteTitle}
          </ActionButton>
          {data.v2OriginationEnabled && executableSchemes.length > 0 && <ActionButton size="sm" icon="assignment"
            disabled={!ready} onClick={() => setV2SanctionOpen(true)}>{copy.uiV2SanctionLoan}</ActionButton>}
          </>
        ) : undefined}
      />

      {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}

      <MetricStrip variant="wave-compact" size="sm" items={metrics} ariaLabel={copy.securedLoansWorkbench} />

      <SectionTabs
        ariaLabel={copy.securedLoansWorkbench}
        activeTab={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: 'portfolio', label: copy.customerActiveLoans, count: data.loans.length, icon: 'account_balance_wallet' },
          { id: 'pipeline', label: copy.customerSanctionLoanTitle, count: pendingLoans.length, icon: 'hourglass_top' },
          { id: 'custody', label: copy.collateralCustodyTab, count: data.collateralCustody.length, icon: 'inventory_2' },
          { id: 'terms', label: copy.lendingTermsTitle, count: data.terms.length, icon: 'verified_user' },
        ]}
      />

      {schemeV2Open && <LoanSchemeV2Modal copy={copy} businessDate={businessDate} terms={data.terms} busy={busy} seed={schemeV2Preview} onClose={() => { setSchemeV2Open(false); setSchemeV2Preview(null); }} run={postLending} />}
      {reviewerRole && v2SanctionOpen && <LoanV2SanctionModal {...lifecycleProps} reviewerRole={reviewerRole}
        data={data} schemes={executableSchemes} onClose={() => setV2SanctionOpen(false)} />}
      {reviewerRole && v2PaymentLoan && <LoanV2PaymentModal {...lifecycleProps} reviewerRole={reviewerRole}
        loan={v2PaymentLoan} bankLines={data.bankLines} onClose={() => setV2PaymentLoan(null)} />}
      {economicOpen && <LoanEconomicProposal {...lifecycleProps} run={postLending} close={() => setEconomicOpen(false)}
        schemes={data.canonicalLoanSchemes ?? []} loans={eligibleEconomicLoans} />}
      <ModalDialog
        open={quoteDrawerOpen}
        onClose={() => setQuoteDrawerOpen(false)}
        title={copy.customerLoanQuoteTitle}
        subtitle={copy.customerLoanQuoteNote}
        icon="calculate"
        size="lg"
        closeLabel={copy.uiClose}
      >
        <section className="card workspace-panel" aria-labelledby="customer-loan-quote-title">
          <div className="card-header">
            <h2 id="customer-loan-quote-title">{copy.customerLoanQuoteTitle}</h2>
          </div>
          <p className="workspace-muted">{copy.customerLoanQuoteNote}</p>
          {reviewerRole ? (
            data.approvedMembers.length === 0 ? (
              <p className="workspace-muted">{copy.noMembers}</p>
            ) : (
              <form className="workspace-form-grid" onSubmit={handleQuote}>
                <label className="workspace-field">
                  <span>{copy.members}</span>
                  <select
                    name="customerId"
                    className="form-control"
                    value={selectedCustomerId}
                    onChange={(e) => setSelectedCustomerId(e.target.value)}
                    required
                  >
                    {data.approvedMembers.map((m) => (
                      <option key={m.id} value={m.customerId}>{m.memberNumber} &middot; {m.name}</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.collateralClass}</span>
                  <select
                    name="collateralClass"
                    className="form-control"
                    value={selectedClass}
                    onChange={(e) => setSelectedClass(e.target.value as 'FD_LIEN' | 'GOLD' | 'PROPERTY')}
                  >
                    <option value="FD_LIEN">FD_LIEN</option>
                    <option value="GOLD">GOLD</option>
                    <option value="PROPERTY">PROPERTY</option>
                  </select>
                </label>
                {selectedClass === 'FD_LIEN' ? (
                  <label className="workspace-field workspace-field--full">
                    <span>{copy.securedFdOptional}</span>
                    <select name="collateralId" className="form-control" defaultValue="">
                      <option value="">-</option>
                      {memberFds.map((fd) => (
                        <option key={fd.id} value={fd.id}>
                          {fd.accountNumber} &middot; {fd.amount} ({fd.maturityDate})
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="workspace-field workspace-field--full">
                    <span>{copy.packetBarcodeLabel}</span>
                    <select name="collateralId" className="form-control" defaultValue="">
                      <option value="">-</option>
                      {data.collateralCustody
                        .filter((c) => c.collateralClass === selectedClass && c.customerId === selectedCustomerId && c.status !== 'RELEASED' && c.status !== 'DISPOSED')
                        .map((c) => (
                          <option key={c.collateralRecordId} value={c.collateralRecordId}>
                            {c.barcode} &middot; {c.marketValue} (Max {c.maxLoanable})
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                <label className="workspace-field">
                  <span>{copy.requestedPrincipal}</span>
                  <input name="requestedPrincipal" className="form-control" defaultValue="25000.00" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.tenureMonths}</span>
                  <input name="tenureMonths" type="number" min={1} max={120} className="form-control" defaultValue={6} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.annualRatePct}</span>
                  <input name="annualRatePct" type="number" min={0} max={50} step="0.01" className="form-control" defaultValue={12} required />
                </label>
                <div className="workspace-form-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                    {copy.quoteLoanBtn}
                  </button>
                  {reviewerRole === 'maker' && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={busy || !ready || !selectedCustomerId}
                      onClick={(e) => {
                        const form = e.currentTarget.form;
                        if (!form) return;
                        const fd = new FormData(form);
                        void postLending({
                          command: 'saveLoanApplicationDraft',
                          loanCode: `SLN-${Date.now().toString().slice(-6)}`,
                          customerId: String(fd.get('customerId') ?? selectedCustomerId),
                          collateralClass: String(fd.get('collateralClass') ?? 'FD_LIEN'),
                          requestedPrincipal: String(fd.get('requestedPrincipal') ?? '25000.00').trim(),
                          tenureMonths: Number(fd.get('tenureMonths') ?? 6),
                          annualRatePct: Number(fd.get('annualRatePct') ?? 12),
                        });
                      }}
                    >
                      {copy.memberOnboarding.initiateLoanApplicationBtn}
                    </button>
                  )}
                </div>
              </form>
            )
          ) : (
            <p className="workspace-muted">{copy.customerMakerRequiredNote}</p>
          )}

          {quoteOutput && (
            <div className="workspace-subtable">
              <dl className="workspace-kv-list">
                <div><dt>{copy.memberNumber}</dt><dd>{String(quoteOutput.memberNumber ?? '-')}</dd></div>
                <div><dt>{copy.quoteMaxEligible}</dt><dd>{String(quoteOutput.maxEligibleAmount ?? '-')}</dd></div>
                <div><dt>{copy.quoteLtvPct}</dt><dd>{String(quoteOutput.ltvPct ?? '-')}%</dd></div>
                <div><dt>{copy.quoteMaxAllowedRate}</dt><dd>{String(quoteOutput.maxAllowedRatePct ?? '-')}%</dd></div>
                <div><dt>{copy.quoteTotalPayable}</dt><dd>{String(quoteOutput.totalPayable ?? '-')}</dd></div>
                <div><dt>{copy.approvalHash}</dt><dd><code>{String(quoteOutput.quoteHash ?? '-').slice(0, 16)}...</code></dd></div>
              </dl>
              {Array.isArray(quoteOutput.schedule) && quoteOutput.schedule.length > 0 && (
                <div className="table-container workspace-subtable">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>{copy.opsValueDate}</th>
                        <th>{copy.quoteOpeningPrincipal}</th>
                        <th>{copy.quotePrincipalDue}</th>
                        <th>{copy.quoteInterestDue}</th>
                        <th>{copy.quoteTotalDue}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(quoteOutput.schedule as Array<{
                        instalmentNo: number;
                        dueDate: string;
                        openingPrincipal: string;
                        principalComponent: string;
                        interestComponent: string;
                        totalDue: string;
                      }>).map((row) => (
                        <tr key={row.instalmentNo}>
                          <td>{row.instalmentNo}</td>
                          <td>{row.dueDate}</td>
                          <td>{row.openingPrincipal}</td>
                          <td>{row.principalComponent}</td>
                          <td>{row.interestComponent}</td>
                          <td>{row.totalDue}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      </ModalDialog>

        {activeTab === 'pipeline' && (
          <section className="card workspace-panel" aria-labelledby="customer-sanction-loan-title">
            <div className="card-header">
              <h2 id="customer-sanction-loan-title">{copy.customerSanctionLoanTitle}</h2>
            </div>
            {(data.loanDrafts?.length ?? 0) > 0 && (
              <div className="workspace-subtable">
                <h3>{copy.memberOnboarding.initiatedLoanDraftsHeading}</h3>
                <ul className="member-records">
                  {(data.loanDrafts ?? []).map((draft) => {
                    const eligibleFds = data.unencumberedFds.filter((f) => f.customerId === draft.customerId);
                    const eligibleCustody = data.collateralCustody.filter(
                      (c) => c.collateralClass === draft.collateralClass && c.customerId === draft.customerId && c.status !== 'RELEASED' && c.status !== 'DISPOSED',
                    );
                    const canAttachCount = draft.collateralClass === 'FD_LIEN' ? eligibleFds.length : eligibleCustody.length;
                    return (
                      <li key={draft.draftId}>
                        <div>
                          <strong>{draft.loanCode}</strong> · {draft.memberNumber} ({draft.memberName}) · {draft.collateralClass} · {draft.requestedPrincipal}
                          <small>
                            {draft.collateralLabel
                              ? `${copy.collateralClass}: ${draft.collateralLabel}`
                              : copy.memberOnboarding.prereqNeedsCollateral}
                          </small>
                        </div>
                        <div className="workspace-row-actions">
                          <span className={draft.collateralId ? 'badge badge-approved' : 'badge badge-pending'}>
                            {draft.status}
                          </span>
                          {reviewerRole === 'maker' && canAttachCount > 0 && !draft.collateralId && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => {
                                const cid = draft.collateralClass === 'FD_LIEN'
                                  ? eligibleFds[0]!.id
                                  : eligibleCustody[0]!.collateralRecordId;
                                void postLending({
                                  command: 'attachCollateralToLoanDraft',
                                  draftId: draft.draftId,
                                  collateralClass: draft.collateralClass,
                                  collateralId: cid,
                                });
                              }}
                            >
                              {copy.memberOnboarding.attachCollateralBtn}
                            </button>
                          )}
                          {reviewerRole === 'maker' && !draft.collateralId && canAttachCount === 0 && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setActiveTab('custody')}
                            >
                              {copy.collateralCustodyTab}
                            </button>
                          )}
                          {draft.collateralId && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                setSLoanCode(draft.loanCode);
                                setSCustomerId(draft.customerId);
                                setSCollateralId(draft.collateralId!);
                                setSPrincipal(draft.requestedPrincipal);
                                setSTenure(String(draft.tenureMonths));
                                setSRate(String(draft.annualRatePct));
                              }}
                            >
                              {copy.memberOnboarding.prepareSanctionBtn}
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {reviewerRole === 'maker' && data.activePolicyVersionId && data.terms.length > 0 && (
              <div className="workspace-stack">
                <div className="workspace-form-grid">
                  <label className="workspace-field">
                    <span>{copy.loanCode}</span>
                    <input name="sLoanCode" className="form-control" value={sLoanCode} onChange={(e) => setSLoanCode(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.members}</span>
                    <select name="sCustomerId" className="form-control" value={sCustomerId} onChange={(e) => setSCustomerId(e.target.value)}>
                      {data.approvedMembers.map((m) => (
                        <option key={m.id} value={m.customerId}>{m.memberNumber} &middot; {m.name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span>{copy.securedFdOptional}</span>
                    <select name="sCollateralId" className="form-control" value={sCollateralId} onChange={(e) => setSCollateralId(e.target.value)}>
                      <option value="">{copy.customerNone}</option>
                      {data.unencumberedFds.map((fd) => (
                        <option key={fd.id} value={fd.id}>{fd.accountNumber} ({fd.amount})</option>
                      ))}
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span>{copy.lendingTermsTitle}</span>
                    <select name="sTermsId" className="form-control" value={sTermsId} onChange={(e) => setSTermsId(e.target.value)}>
                      {data.terms.map((t) => (
                        <option key={t.id} value={t.id}>{t.collateralClass} ({t.maxLtvPct}%)</option>
                      ))}
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span>{copy.requestedPrincipal}</span>
                    <input name="sPrincipal" className="form-control" value={sPrincipal} onChange={(e) => setSPrincipal(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.tenureMonths}</span>
                    <input name="sTenure" type="number" className="form-control" value={sTenure} onChange={(e) => setSTenure(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.annualRatePct}</span>
                    <input name="sRate" type="number" step="0.01" className="form-control" value={sRate} onChange={(e) => setSRate(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span>{copy.opsValueDate}</span>
                    <input name="sStartDate" type="date" className="form-control" value={sStartDate} onChange={(e) => setSStartDate(e.target.value)} />
                  </label>
                </div>
                {sLoanCode.trim() && sCustomerId && sCollateralId && sTermsId && sPrincipal.trim() && sTenure.trim() && sRate.trim() && (
                  <EmbeddedComplianceSubmitter
                    copy={copy}
                    language={language}
                    activeBranchId={activeBranchId}
                    reviewerRole={reviewerRole}
                    targetKind="sanctionLoan"
                    businessRef={sLoanCode.trim()}
                    amount={sPrincipal.trim()}
                    title={copy.customerSanctionLoanBtn}
                    target={{
                      loanCode: sLoanCode.trim(),
                      customerId: sCustomerId,
                      collateralClass: 'FD_LIEN',
                      collateralId: sCollateralId,
                      requestedPrincipal: sPrincipal.trim(),
                      tenureMonths: Number(sTenure),
                      annualRatePct: Number(sRate),
                      startDate: sStartDate,
                      lendingTermsId: sTermsId,
                      policyVersionId: data.activePolicyVersionId,
                    }}
                    onRecorded={() => router.refresh()}
                  />
                )}
              </div>
            )}
            {reviewerRole === 'checker' && data.activePolicyVersionId && data.terms.length > 0 && (
              <form
                className="workspace-form-grid"
                onSubmit={(e) => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  void postLending({
                    command: 'sanctionLoan',
                    loanCode: String(fd.get('loanCode') ?? '').trim(),
                    customerId: String(fd.get('customerId') ?? ''),
                    collateralClass: 'FD_LIEN',
                    collateralId: String(fd.get('collateralId') ?? ''),
                    requestedPrincipal: String(fd.get('requestedPrincipal') ?? '').trim(),
                    tenureMonths: Number(fd.get('tenureMonths') ?? 6),
                    annualRatePct: Number(fd.get('annualRatePct') ?? 12),
                    startDate: String(fd.get('startDate') ?? businessDate),
                    lendingTermsId: String(fd.get('lendingTermsId') ?? ''),
                    policyVersionId: data.activePolicyVersionId,
                  });
                }}
              >
                <label className="workspace-field">
                  <span>{copy.loanCode}</span>
                  <input name="loanCode" className="form-control" defaultValue="ln-nidhi-01" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.members}</span>
                  <select name="customerId" className="form-control" required defaultValue={data.approvedMembers[0]?.customerId ?? ''}>
                    {data.approvedMembers.map((m) => (
                      <option key={m.id} value={m.customerId}>{m.memberNumber} &middot; {m.name}</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.securedFdOptional}</span>
                  <select name="collateralId" className="form-control" required defaultValue={data.unencumberedFds[0]?.id ?? ''}>
                    {data.unencumberedFds.map((fd) => (
                      <option key={fd.id} value={fd.id}>{fd.accountNumber} ({fd.amount})</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.lendingTermsTitle}</span>
                  <select name="lendingTermsId" className="form-control" required defaultValue={data.terms[0]?.id ?? ''}>
                    {data.terms.map((t) => (
                      <option key={t.id} value={t.id}>{t.collateralClass} ({t.maxLtvPct}%)</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.requestedPrincipal}</span>
                  <input name="requestedPrincipal" className="form-control" defaultValue="25000.00" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.tenureMonths}</span>
                  <input name="tenureMonths" type="number" min={1} max={120} className="form-control" defaultValue={6} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.annualRatePct}</span>
                  <input name="annualRatePct" type="number" min={0} max={50} step="0.01" className="form-control" defaultValue={12} required />
                </label>
                <label className="workspace-field">
                  <span>{copy.opsValueDate}</span>
                  <input name="startDate" type="date" className="form-control" defaultValue={businessDate} required />
                </label>
                <div className="workspace-form-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                    {copy.customerSanctionLoanBtn}
                  </button>
                </div>
              </form>
            )}
          </section>
        )}

      {activeTab === 'pipeline' && (
      <section className="card workspace-panel" aria-labelledby="customer-checker-loans-title">
        <div className="card-header">
          <h2 id="customer-checker-loans-title">{copy.fundLoanBtn}</h2>
        </div>
        {reviewerRole === 'checker' ? (
          pendingLoans.length === 0 ? (
            <p className="workspace-muted">{copy.customerNoLoans}</p>
          ) : (
            <form
              className="workspace-form-grid"
              onSubmit={(e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                void postLending({
                  command: 'fundLoan',
                  loanId: String(fd.get('loanId') ?? ''),
                  sourceRef: String(fd.get('sourceRef') ?? '').trim(),
                  sequence: Number(fd.get('sequence') ?? 1),
                  businessDate: String(fd.get('businessDate') ?? businessDate),
                  settlementLineId: String(fd.get('settlementLineId') ?? '').trim(),
                });
              }}
            >
              <label className="workspace-field workspace-field--full">
                <span>{copy.loanCode}</span>
                <select name="loanId" className="form-control" required defaultValue={pendingLoans[0]?.loanId}>
                  {pendingLoans.map((l) => (
                    <option key={l.id} value={l.loanId}>{l.loanCode} &middot; {l.memberName} &middot; {l.principal}</option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.opsRequestRef}</span>
                <input name="sourceRef" className="form-control" defaultValue="loan-fund-01" required minLength={4} />
              </label>
              <label className="workspace-field">
                <span>{copy.sequenceLabel}</span>
                <input name="sequence" type="number" min={1} defaultValue={1} className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.opsValueDate}</span>
                <input name="businessDate" type="date" defaultValue={businessDate} className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.settlementLineId}</span>
                <select name="settlementLineId" className="form-control" required defaultValue="">
                  <option value="" disabled>{copy.customerBankLineLabel}</option>
                  {debitBankLines.map((l) => (
                    <option key={l.id} value={l.id}>{l.reference || l.id.slice(0, 10)} ({l.amount})</option>
                  ))}
                </select>
              </label>
              <div className="workspace-form-actions">
                <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                  {copy.fundLoanBtn}
                </button>
              </div>
            </form>
          )
        ) : pendingLoans.length === 0 ? (
          <p className="workspace-muted">{copy.customerNoLoans}</p>
        ) : (
          <div className="workspace-stack">
            <div className="workspace-form-grid">
              <label className="workspace-field">
                <span>{copy.loanCode}</span>
                <select name="dLoanId" className="form-control" value={dLoanId} onChange={(e) => setDLoanId(e.target.value)}>
                  <option value="">{copy.customerNone}</option>
                  {pendingLoans.map((l) => (
                    <option key={l.id} value={l.loanId}>{l.loanCode} &middot; {l.principal}</option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.settlementLineId}</span>
                <select name="dSettlementLineId" className="form-control" value={dSettlementLineId} onChange={(e) => setDSettlementLineId(e.target.value)}>
                  <option value="">{copy.customerNone}</option>
                  {debitBankLines.map((l) => (
                    <option key={l.id} value={l.id}>{l.reference || l.id.slice(0, 10)} ({l.amount})</option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.opsRequestRef}</span>
                <input name="dSourceRef" className="form-control" value={dSourceRef} onChange={(e) => setDSourceRef(e.target.value)} />
              </label>
            </div>
            {dLoanId && dSettlementLineId && (
              <EmbeddedComplianceSubmitter
                copy={copy}
                language={language}
                activeBranchId={activeBranchId}
                reviewerRole={reviewerRole}
                targetKind="fundLoanApproval"
                businessRef={dLoanId}
                title={copy.fundLoanBtn}
                target={{ loanId: dLoanId, settlementLineId: dSettlementLineId, businessDate: fundingDate }}
                onRecorded={() => router.refresh()}
              />
            )}
            {dLoanId && dSourceRef.trim() && (
              <EmbeddedComplianceSubmitter
                copy={copy}
                language={language}
                activeBranchId={activeBranchId}
                reviewerRole={reviewerRole}
                targetKind="fundLoanLedger"
                businessRef={dSourceRef.trim()}
                title={copy.wp28OpFundLoanLedger}
                target={{ loanId: dLoanId, sourceRef: dSourceRef.trim(), sequence: 1, businessDate: fundingDate }}
                onRecorded={() => router.refresh()}
              />
            )}
          </div>
        )}
      </section>
      )}

      {activeTab === 'pipeline' && reviewerRole && <>
        {reviewerRole === 'maker' && data.v2RestructureEnabled && eligibleEconomicLoans.length > 0 && (
          <ActionButton size="sm" variant="secondary" onClick={() => setEconomicOpen(true)}>{copy.uiEconomicRestructure}</ActionButton>
        )}
        <LoanEconomicApprovals {...lifecycleProps} run={postLending} approvals={data.pendingEconomicApprovals}
          allowApproval={reviewerRole === 'checker' && data.v2RestructureEnabled} />
      </>}

      {activeTab === 'pipeline' && pendingReschedules.length > 0 && (
      <section className="card workspace-panel" aria-labelledby="customer-pending-reschedules-title">
        <div className="card-header">
          <h2 id="customer-pending-reschedules-title">{copy.nidhiReschedulePendingTitle}</h2>
        </div>
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>{copy.loanCode}</th>
                <th>{copy.nidhiFirstDueDateLabel}</th>
                <th>{copy.nidhiShiftDaysLabel}</th>
                <th>{copy.notesLabel}</th>
                <th>{copy.customerActionsLabel}</th>
              </tr>
            </thead>
            <tbody>
              {pendingReschedules.map((item) => (
                <tr key={item.approvalId}>
                  <td>{item.loanId}</td>
                  <td>{item.firstDueDate}</td>
                  <td>{item.shiftDays}</td>
                  <td>{item.reason}</td>
                  <td>
                    {reviewerRole === 'checker' ? (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || !ready}
                        onClick={() =>
                          void postLending({
                            command: 'approveLoanReschedule',
                            approvalId: item.approvalId,
                            expectedHash: item.intentHash,
                          })
                        }
                      >
                        {copy.nidhiApproveRescheduleBtn}
                      </button>
                    ) : (
                      <span className="workspace-muted">{copy.customerCheckerRequiredNote}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {activeTab === 'portfolio' && (
      <section className="card workspace-panel" aria-labelledby="customer-loan-portfolio-title">
        <div className="card-header">
          <h2 id="customer-loan-portfolio-title">{copy.customerLoanPortfolioTitle}</h2>
          <div className="workspace-filters">
            <label className="workspace-filter">
              <span>{copy.search}</span>
              <input id="lending-search" name="query" type="search" className="form-control" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={copy.search} />
            </label>
            <label className="workspace-filter">
              <span>{copy.collateralClass}</span>
              <select id="lending-collateral-filter" name="collateralFilter" className="form-control" value={collateralFilter} onChange={(e) => setCollateralFilter(e.target.value)}>
                <option value="all">{copy.customerAllCollaterals}</option>
                <option value="FD_LIEN">FD_LIEN</option>
                <option value="GOLD">GOLD</option>
                <option value="PROPERTY">PROPERTY</option>
              </select>
            </label>
          </div>
        </div>
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>{copy.loanCode}</th>
                <th>{copy.members}</th>
                <th>{copy.collateralClass}</th>
                <th>{copy.outstandingPrincipal}</th>
                <th>{copy.annualRatePct}</th>
                <th>{copy.npaBucket}</th>
                <th>{copy.statusLabel}</th>
                {reviewerRole && <th>{copy.customerActionsLabel}</th>}
              </tr>
            </thead>
            <tbody>
              {filteredLoans.length === 0 ? (
                <tr><td colSpan={reviewerRole ? 8 : 7}>{copy.customerNoLoans}</td></tr>
              ) : filteredLoans.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <button
                        type="button"
                        className="nidhi-cell-link nidhi-cell-link--primary nidhi-cell-link--btn"
                        onClick={() => setTimelineLoanId(l.loanId)}
                      >
                        {l.loanCode}
                      </button>
                    </td>
                    <td>
                      {l.memberProfileId ? (
                        <Link
                          href={`${NIDHI_CUSTOMER_MEMBERS_PATH}?branch=${encodeURIComponent(activeBranchId)}&view=profile&memberId=${encodeURIComponent(l.memberProfileId)}`}
                          className="nidhi-cell-link"
                        >
                          {l.memberNumber} &middot; {l.memberName}
                        </Link>
                      ) : (
                        `${l.memberNumber} · ${l.memberName}`
                      )}
                    </td>
                    <td>{l.collateralClass} ({l.collateralReleaseStatus})</td>
                    <td>{l.outstandingPrincipal}</td>
                    <td>{l.interestRate}% ({l.tenure}m)</td>
                    <td>{l.npaBucket}</td>
                    <td><span className={`badge ${l.status === 'active' ? 'badge-approved' : 'badge-pending'}`}>{l.status}</span></td>
                    {reviewerRole && (
                      <td>
                        <div className="workspace-row-actions">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setTimelineLoanId(l.loanId)}
                          >
                            {copy.timelineViewBtn}
                          </button>
                          {l.schemeVersionId && ['active', 'overdue', 'npa'].includes(l.status) && <ActionButton
                            variant="outline-pill" size="sm" disabled={busy || !ready}
                            onClick={() => setV2PaymentLoan(l)}>{copy.manualMatchLoanRepayment}</ActionButton>}
                          {reviewerRole === 'checker' && (l.v2ReadyForRelease || (!l.schemeVersionId && ['active', 'overdue'].includes(l.status))) ? (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => void postLending({ command: 'settleLoan', loanId: l.loanId })}
                            >
                              {copy.customerSettleLoanBtn}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {reviewerRole === 'maker' && releasableLoans.length > 0 && (
          <div className="workspace-subtable workspace-stack">
            <div className="workspace-form-grid">
              <label className="workspace-field">
                <span>{copy.loanCode}</span>
                <select name="settleLoanId" className="form-control" value={settleLoanId} onChange={(e) => setSettleLoanId(e.target.value)}>
                  <option value="">{copy.customerNone}</option>
                  {releasableLoans.map((l) => (
                    <option key={l.id} value={l.loanId}>{l.loanCode} &middot; {l.memberName}</option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.customerCheckerUserLabel}</span>
                <select name="dReleasedById" className="form-control" value={dReleasedById} onChange={(e) => setDReleasedById(e.target.value)}>
                  <option value="">{copy.customerNone}</option>
                  {data.checkerUsers.map((u) => (
                    <option key={u.id} value={u.id}>{u.username}</option>
                  ))}
                </select>
              </label>
            </div>
            {settleLoanId && dReleasedById && (
              <EmbeddedComplianceSubmitter
                copy={copy}
                language={language}
                activeBranchId={activeBranchId}
                reviewerRole={reviewerRole}
                targetKind="settleLoan"
                businessRef={settleLoanId}
                title={copy.customerSettleLoanBtn}
                target={{ loanId: settleLoanId, releasedById: dReleasedById }}
                onRecorded={() => router.refresh()}
              />
            )}
          </div>
        )}
      </section>
      )}

      {activeTab === 'portfolio' && (
      <section className="card workspace-panel" aria-labelledby="customer-loan-reschedule-title">
        <div className="card-header">
          <h2 id="customer-loan-reschedule-title">{copy.nidhiRescheduleSectionTitle}</h2>
        </div>
        {reviewerRole === 'maker' && activeLoans.length > 0 && (
          <form
            className="workspace-form-grid"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              void postLending({
                command: 'proposeLoanReschedule',
                loanId: String(fd.get('loanId') ?? ''),
                firstDueDate: String(fd.get('firstDueDate') ?? ''),
                shiftDays: Number(fd.get('shiftDays') ?? 1),
                reason: String(fd.get('reason') ?? '').trim(),
              });
            }}
          >
            <label className="workspace-field">
              <span>{copy.loanCode}</span>
              <select name="loanId" className="form-control" required defaultValue={activeLoans[0]?.loanId}>
                {activeLoans.map((l) => (
                  <option key={l.id} value={l.loanId}>{l.loanCode} &middot; {l.memberName}</option>
                ))}
              </select>
            </label>
            <label className="workspace-field">
              <span>{copy.nidhiFirstDueDateLabel}</span>
              <input name="firstDueDate" type="date" defaultValue={businessDate} className="form-control" required />
            </label>
            <label className="workspace-field">
              <span>{copy.nidhiShiftDaysLabel}</span>
              <input name="shiftDays" type="number" min={1} max={365} defaultValue={7} className="form-control" required />
            </label>
            <label className="workspace-field">
              <span>{copy.notesLabel}</span>
              <input name="reason" className="form-control" minLength={5} required />
            </label>
            <div className="workspace-form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                {copy.nidhiProposeRescheduleBtn}
              </button>
            </div>
          </form>
        )}
        <div className="workspace-form-grid workspace-subtable">
          <label className="workspace-field">
            <span>{copy.nidhiScheduleHistoryTitle}</span>
            <select
              className="form-control"
              value={historyLoanId}
              onChange={(e) => setHistoryLoanId(e.target.value)}
            >
              {data.loans.map((l) => (
                <option key={l.id} value={l.loanId}>{l.loanCode} &middot; {l.memberName}</option>
              ))}
            </select>
          </label>
          <div className="workspace-form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || !ready || !historyLoanId}
              onClick={() => void loadScheduleHistory(historyLoanId)}
            >
              {copy.nidhiLoadScheduleHistoryBtn}
            </button>
          </div>
        </div>
        {scheduleHistory.length > 0 && (
          <div className="table-container workspace-subtable">
            <table className="table">
              <thead>
                <tr>
                  <th>{copy.versionLabel}</th>
                  <th>{copy.nidhiShiftDaysLabel}</th>
                  <th>{copy.outstandingPrincipal}</th>
                  <th>{copy.notesLabel}</th>
                </tr>
              </thead>
              <tbody>
                {scheduleHistory.map((rev) => (
                  <tr key={rev.id}>
                    <td>v{rev.version}</td>
                    <td>{rev.shiftDays}</td>
                    <td>{rev.outstandingPrincipal}</td>
                    <td>{rev.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      )}

      {activeTab === 'terms' && (
      <section className="card workspace-panel" aria-labelledby="customer-lending-terms-title">
        <div className="card-header">
          <h2 id="customer-lending-terms-title">{copy.lendingTermsTitle}</h2>
        </div>
        {reviewerRole === 'maker' && data.activePolicyVersionId && (
          <form
            className="workspace-form-grid"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              const rescheduleDays = fd.get('maxRescheduleShiftDays');
              void postLending({
                command: 'proposeTerms',
                policyVersionId: data.activePolicyVersionId,
                collateralClass: String(fd.get('collateralClass') ?? 'FD_LIEN'),
                maxLtvPct: String(fd.get('maxLtvPct') ?? '75.00').trim(),
                maxTenureMonths: Number(fd.get('maxTenureMonths') ?? 36),
                maxRateSpreadPct: String(fd.get('maxRateSpreadPct') ?? '5.00').trim(),
                memberExposureCap: String(fd.get('memberExposureCap') ?? '500000.00').trim(),
                maxValuationAgeDays: Number(fd.get('maxValuationAgeDays')),
                ...(rescheduleDays ? { maxRescheduleShiftDays: Number(rescheduleDays) } : {}),
              });
            }}
          >
            <label className="workspace-field">
              <span>{copy.collateralClass}</span>
              <select name="collateralClass" className="form-control" defaultValue="FD_LIEN">
                <option value="FD_LIEN">FD_LIEN</option>
                <option value="GOLD">GOLD</option>
                <option value="PROPERTY">PROPERTY</option>
              </select>
            </label>
            <label className="workspace-field">
              <span>{copy.maxLtvPct}</span>
              <input name="maxLtvPct" className="form-control" defaultValue="75.00" required />
            </label>
            <label className="workspace-field">
              <span>{copy.maxTenureMonths}</span>
              <input name="maxTenureMonths" type="number" min={1} max={120} className="form-control" defaultValue={36} required />
            </label>
            <label className="workspace-field">
              <span>{copy.maxRateSpreadPct}</span>
              <input name="maxRateSpreadPct" className="form-control" defaultValue="5.00" required />
            </label>
            <label className="workspace-field">
              <span>{copy.memberExposureCap}</span>
              <input name="memberExposureCap" className="form-control" defaultValue="500000.00" required />
            </label>
            <label className="workspace-field">
              <span>{copy.maxValuationAgeDays}</span>
              <input name="maxValuationAgeDays" type="number" className="form-control" required />
            </label>
            <label className="workspace-field">
              <span>{copy.nidhiMaxRescheduleShift}</span>
              <input name="maxRescheduleShiftDays" type="number" min={1} className="form-control" />
            </label>
            <div className="workspace-form-actions">
              <button type="submit" className="btn btn-secondary" disabled={busy || !ready}>
                {copy.customerProposeTermsBtn}
              </button>
            </div>
          </form>
        )}
        {reviewerRole === 'checker' && data.pendingTerms.length > 0 && (
          <div className="table-container workspace-subtable">
            <table className="table">
              <thead>
                <tr>
                  <th>{copy.collateralClass}</th>
                  <th>{copy.maxLtvPct}</th>
                  <th>{copy.maxTenureMonths}</th>
                  <th>{copy.nidhiMaxRescheduleShift}</th>
                  <th>{copy.customerActionsLabel}</th>
                </tr>
              </thead>
              <tbody>
                {data.pendingTerms.map((pt) => (
                  <tr key={pt.id}>
                    <td>{pt.collateralClass}</td>
                    <td>{pt.maxLtvPct}%</td>
                    <td>{pt.maxTenureMonths}</td>
                    <td>{pt.maxRescheduleShiftDays ?? copy.customerNone}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || !ready}
                        onClick={() => void postLending({ command: 'approveTerms', termsId: pt.id, evidenceHash: pt.evidenceHash })}
                      >
                        {copy.approveButton}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="table-container workspace-subtable">
          <table className="table">
            <thead>
              <tr>
                <th>{copy.collateralClass}</th>
                <th>{copy.maxLtvPct}</th>
                <th>{copy.maxTenureMonths}</th>
                <th>{copy.maxRateSpreadPct}</th>
                <th>{copy.memberExposureCap}</th>
                <th>{copy.nidhiMaxRescheduleShift}</th>
              </tr>
            </thead>
            <tbody>
              {data.terms.length === 0 ? (
                <tr><td colSpan={6}>{copy.securedApprovalRequired}</td></tr>
              ) : data.terms.map((t) => (
                <tr key={t.id}>
                  <td>{t.collateralClass}</td>
                  <td>{t.maxLtvPct}%</td>
                  <td>{t.maxTenureMonths}</td>
                  <td>{t.maxRateSpreadPct}%</td>
                  <td>{t.memberExposureCap}</td>
                  <td>{t.maxRescheduleShiftDays ?? copy.customerNone}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {activeTab === 'terms' && (
        <section className="card workspace-panel" aria-labelledby="customer-lending-schemes-title">
          <div className="card-header">
            <h2 id="customer-lending-schemes-title">{copy.customerLoanSchemesTitle} ({data.loanSchemes?.length ?? 0})</h2>
            {reviewerRole === 'maker' && <button type="button" className="btn btn-primary btn-sm" disabled={busy || !ready || !data.terms.length} onClick={() => { setSchemeV2Preview(null); setSchemeV2Open(true); }}>{copy.uiLoanSchemeV2}</button>}
          </div>
          {reviewerRole === 'maker' && (
            <form
              className="workspace-form-grid"
              onSubmit={(event) => {
                event.preventDefault();
                const fd = new FormData(event.currentTarget);
                void postLending({
                  command: 'proposeLoanScheme',
                  scheme: {
                    code: String(fd.get('code') ?? '').trim(),
                    versionCode: String(fd.get('versionCode') ?? 'v1').trim(),
                    securityType: String(fd.get('securityType') ?? 'GOLD_ORNAMENTS'),
                    calculationRule: 'REDUCING_BALANCE',
                    annualRatePct: String(fd.get('annualRatePct') ?? '14.50').trim(),
                    maxLtvPct: String(fd.get('maxLtvPct') ?? '75.00').trim(),
                    minTenureMonths: Number(fd.get('minTenureMonths') ?? 3),
                    maxTenureMonths: Number(fd.get('maxTenureMonths') ?? 12),
                    effectiveFrom: String(fd.get('effectiveFrom') ?? ''),
                    effectiveTo: String(fd.get('effectiveTo') ?? ''),
                  },
                });
              }}
            >
              <label className="workspace-field"><span>{copy.customerDepositProductLabel}</span>
                <input name="code" className="form-control" required /></label>
              <label className="workspace-field"><span>{copy.customerWithholdingPolicyCode}</span>
                <input name="versionCode" className="form-control" defaultValue="v1" required /></label>
              <label className="workspace-field"><span>{copy.collateralClass}</span>
                <select name="securityType" className="form-control" defaultValue="GOLD_ORNAMENTS">
                  <option value="GOLD_ORNAMENTS">GOLD_ORNAMENTS</option>
                  <option value="PROPERTY_MORTGAGE">PROPERTY_MORTGAGE</option>
                  <option value="FD_LIEN">FD_LIEN</option>
                  <option value="GOVT_SECURITIES">GOVT_SECURITIES</option>
                </select></label>
              <label className="workspace-field"><span>{copy.customerDepositBandRate}</span>
                <input name="annualRatePct" className="form-control" defaultValue="14.50" required /></label>
              <label className="workspace-field"><span>{copy.maxLtvPct}</span>
                <input name="maxLtvPct" className="form-control" defaultValue="75.00" required /></label>
              <label className="workspace-field"><span>{copy.tenureMonths} (Min)</span>
                <input name="minTenureMonths" type="number" min={1} defaultValue={3} className="form-control" required /></label>
              <label className="workspace-field"><span>{copy.tenureMonths} (Max)</span>
                <input name="maxTenureMonths" type="number" min={1} defaultValue={12} className="form-control" required /></label>
              <label className="workspace-field"><span>{copy.customerPeriodFromLabel}</span>
                <input name="effectiveFrom" type="date" className="form-control" required /></label>
              <label className="workspace-field"><span>{copy.customerPeriodToLabel}</span>
                <input name="effectiveTo" type="date" className="form-control" required /></label>
              <div className="workspace-form-actions">
                <button type="submit" className="btn btn-secondary" disabled={busy || !ready}>{copy.customerProposeLoanSchemeBtn}</button>
              </div>
            </form>
          )}
          {reviewerRole === 'checker' && (data.pendingLoanSchemes?.length ?? 0) > 0 && (
            <form
              className="workspace-inline-form"
              onSubmit={(event) => {
                event.preventDefault();
                const fd = new FormData(event.currentTarget);
                void postLending({ command: 'approveLoanScheme', approvalId: String(fd.get('approvalId') ?? '') });
              }}
            >
              <select name="approvalId" className="form-control" required>
                {(data.pendingLoanSchemes ?? []).map((p) => (
                  <option key={p.approvalId} value={p.approvalId}>{p.schemeId}</option>
                ))}
              </select>
              <button type="submit" className="btn btn-primary" disabled={busy || !ready}>{copy.approveButton}</button>
            </form>
          )}
          {(data.loanSchemes?.length ?? 0) > 0 && (
            <div className="table-container workspace-subtable">
              <table className="table">
                <thead>
                  <tr>
                    <th>{copy.customerDepositProductLabel}</th>
                    <th>{copy.collateralClass}</th>
                    <th>{copy.customerDepositBandRate}</th>
                    <th>{copy.maxLtvPct}</th>
                    <th>{copy.statusLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.loanSchemes ?? []).map((s) => (
                    <tr key={s.id}>
                      <td>{s.code} · {s.versionCode}</td>
                      <td>{s.securityType}</td>
                      <td>{s.annualRatePct}%</td>
                      <td>{s.maxLtvPct}%</td>
                      <td>{s.retiredAt ? copy.dep.retiredBadge : copy.policyApproved}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(data.canonicalLoanSchemes?.length ?? 0) > 0 && (
            <div className="table-container workspace-subtable">
              <h3>{copy.ph4CanonicalLoanSchemesTitle}</h3>
              <table className="table">
                <thead>
                  <tr>
                    <th>{copy.ph4SchemeCodeLabel}</th>
                    <th>{copy.collateralClass}</th>
                    <th>{copy.customerDepositBandRate}</th>
                    <th>{copy.maxLtvPct}</th>
                    <th>{copy.statusLabel}</th>
                    <th>{copy.customerActionsLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.canonicalLoanSchemes ?? []).map((cs) => (
                    <tr key={cs.id}>
                      <td>{cs.schemeCode} v{cs.revisionNumber}</td>
                      <td>{cs.collateralClass}</td>
                      <td>{cs.annualRatePct}%</td>
                      <td>{cs.maxLtvPct}%</td>
                      <td>{cs.status}{cs.calculationTerms && <span className="workspace-muted"> · {copy.uiV2IllustrationNotice}</span>}</td>
                      <td>
                        <div className="workspace-row-actions">
                          {reviewerRole && cs.calculationTerms && <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setSchemeV2Preview(cs); setSchemeV2Open(true); }}>{copy.uiRefreshIllustration}</button>}
                          {reviewerRole === 'maker' && cs.status === 'DRAFT' && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => void postLending({ command: 'reviewCanonicalLoanScheme', schemeVersionId: cs.id, decision: 'SUBMIT' })}
                            >
                              {copy.ph4SubmitBtn}
                            </button>
                          )}
                          {reviewerRole === 'checker' && cs.status === 'SUBMITTED' && !cs.calculationTerms && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => void postLending({ command: 'reviewCanonicalLoanScheme', schemeVersionId: cs.id, decision: 'APPROVE' })}
                            >
                              {copy.ph4ApproveBtn}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {activeTab === 'custody' && (
        <CustomerCollateralCustodyPanel
          copy={copy}
          reviewerRole={reviewerRole}
          ready={ready}
          businessDate={businessDate}
          approvedMembers={data.approvedMembers}
          loans={data.loans}
          custodyRecords={data.collateralCustody}
          pendingApprovals={data.pendingLifecycleApprovals}
          runCommand={async (payload, successMsg) => {
            setBusy(true);
            setNotice(undefined);
            try {
              const res = await fetch(NIDHI_CUSTOMER_LENDING_API_PATH, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-branch-id': activeBranchId,
                },
                body: JSON.stringify(payload),
              });
              const json = await res.json().catch(() => null);
              if (!res.ok) throw new Error(json?.error || copy.readError);
              if (successMsg) {
                setNotice({ error: false, message: successMsg });
                router.refresh();
              }
              return (json?.data as Record<string, unknown>) ?? null;
            } catch (err) {
              setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
              return null;
            } finally {
              setBusy(false);
            }
          }}
        />
      )}

      <LoanTimelineModal
        key={timelineLoanId ?? 'none'}
        copy={copy}
        language={language}
        activeBranchId={activeBranchId}
        businessDate={businessDate}
        loanId={timelineLoanId}
        onClose={() => setTimelineLoanId(null)}
      />
    </div>
  );
}
