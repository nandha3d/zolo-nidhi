'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import { useMemo, useState, useSyncExternalStore } from 'react';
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
  PanelCard,
  SectionTabs,
  StatusBadge,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import { NIDHI_CUSTOMER_LENDING_API_PATH, NIDHI_CUSTOMER_MEMBERS_PATH } from '@/lib/nidhi/edition';
import LoanTimelineModal from './LoanTimelineModal';
import LoanSchemeV2Modal, { type LoanSchemeV2ModalMode } from './LoanSchemeV2Modal';
import { securityLabel, securityOptions } from './loanSecurityOptions';
import { LoanV2PaymentModal, LoanV2SanctionModal, LoanV2TrancheModal, type LoanV2DraftSeed } from './LoanV2LifecycleModal';
import { LoanEconomicApprovals, LoanEconomicProposal } from './LoanEconomicRestructure';

const subscribeToHydration = () => () => {};

export type LendingData = {
  v2OriginationEnabled: boolean;
  v2OnlyOriginationEnabled?: boolean;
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
    allowMultiTranche?: boolean;
    hasRateSlabs?: boolean;
    hasEconomicRevision: boolean;
    lastEconomicCutoff: string | null;
    signedStartDate: string | null;
    v2ReadyForRelease: boolean;
  }[];
  terms: {
    id: string;
    policyVersionId: string;
    companyRateCap: string | null;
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
    schemeVersionId?: string;
    generation?: 'LOAN_V2' | 'LEGACY';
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
    companyRateCap: string | null;
    exceedsCompanyRate: boolean | null;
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
    allocationOrder?: string[];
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

function resolveLendingErrorMessage(code: string | undefined, copy: typeof en.nidhi): string {
  if (code?.startsWith('NIDHI_RULE_16_RATE_EXCEEDS_CAP')) return copy.securityRateConflict;
  switch (code) {
    case 'NIDHI_PRIOR_LOAN_DEFAULT': return copy.securityDefault;
    case 'NIDHI_STALE_COLLATERAL_VALUATION': return copy.securityStale;
    case 'NIDHI_COLLATERAL_ALREADY_ENCUMBERED': return copy.securedNoEligibleCollateral;
    case 'NIDHI_FD_EVIDENCE_REQUIRED':
      return copy.securedDepositMissing;
    case 'NIDHI_APPROVED_MEMBER_REQUIRED':
    case 'NIDHI_MEMBER_KYC_REQUIRED':
      return copy.securedMemberMissing;
    case 'NIDHI_LENDING_TERMS_AND_COLLATERAL_APPROVAL_REQUIRED':
    case 'NIDHI_LENDING_TERMS_REQUIRED':
      return copy.securedApprovalRequired;
    case 'NIDHI_COLLATERAL_RECORD_REQUIRED':
    case 'NIDHI_COLLATERAL_REQUIRED':
      return copy.securedCollateralRequired;
    case 'NIDHI_GOLD_COLLATERAL_NOT_FOUND':
    case 'NIDHI_PROPERTY_COLLATERAL_NOT_FOUND':
      return copy.wp28CheckCollateralMissing;
    case 'NIDHI_LENDING_TERMS_ALREADY_EXIST':
      return copy.lendingTermsAlreadyExist;
    case 'NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED':
      return copy.lv2ErrOnlyOrigination;
    case 'NIDHI_V2_ONLY_FLAG_OFF':
    case 'NIDHI_V2_SCHEME_MISSING':
    case 'NIDHI_V2_TERMS_UNAPPROVED':
    case 'NIDHI_V2_POLICY_MISSING':
    case 'NIDHI_V2_APPLICABILITY_MISSING':
    case 'NIDHI_V2_POSTING_MAPPING_MISSING':
    case 'NIDHI_V2_AUTHORIZED_ROLES_MISSING':
      return copy.lv2ErrReadinessBlocked;
    case 'NIDHI_PAYMENT_INTENT_IDEMPOTENCY_CONFLICT':
    case 'NIDHI_PAYMENT_INTENT_STATE_CONFLICT':
      return copy.lv2ErrIntentConflict;
    case 'NIDHI_PAYMENT_EVIDENCE_CONFLICT':
    case 'NIDHI_PAYMENT_EVIDENCE_ALREADY_CONSUMED':
      return copy.lv2ErrEvidenceConflict;
    case 'NIDHI_PAYMENT_INTENT_EXPIRED':
    case 'NIDHI_PAYMENT_INTENT_QUOTE_STALE':
      return copy.lv2ErrQuoteExpired;
    case 'NIDHI_LOAN_V2_CHANNEL_DISABLED':
      return copy.lv2ErrChannelDisabled;
    case 'NIDHI_LOAN_V2_ACCRUAL_DISABLED':
      return copy.lv2ErrAccrualDisabled;
    case 'NIDHI_LOAN_V2_PENALTIES_DISABLED':
      return copy.lv2ErrPenaltyDisabled;
    case 'NIDHI_LOAN_CHARGE_UNALLOCATED_EXCESS':
    case 'NIDHI_LOAN_CHARGE_EXCESS_REJECTED':
      return copy.lv2ErrUnallocatedExcess;
    case 'NIDHI_CASH_POLICY_BLOCKED':
      return copy.lv2ErrCashPolicyBlocked;
    case 'NIDHI_MEMBER_V2_PAYMENT_CHANNEL_DISABLED':
      return copy.lv2ErrPortalDisabled;
    case 'NIDHI_LOAN_UNSETTLED_CHEQUES_REMAIN':
      return copy.lv2PendingInstrumentNote;
    case 'NIDHI_LOAN_UNPAID_PENALTIES_REMAIN':
      return copy.lv2PendingPenaltyNote;
    default:
      return code || copy.readError;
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
  const [termsModalOpen, setTermsModalOpen] = useState(false);
  const [schemeModalState, setSchemeModalState] = useState<{
    mode: LoanSchemeV2ModalMode;
    seed: NonNullable<LendingData['canonicalLoanSchemes']>[number] | null;
  } | null>(null);
  const [retireSchemeModal, setRetireSchemeModal] = useState<{ id: string; label: string } | null>(null);
  const executableSchemes = useMemo(
    () => (data.canonicalLoanSchemes ?? []).filter(row => row.status === 'ACTIVE' && row.calculationTerms?.servicing),
    [data.canonicalLoanSchemes],
  );
  const [v2SanctionOpen, setV2SanctionOpen] = useState(Boolean(initialMember) && executableSchemes.length > 0);
  const [activeV2Draft, setActiveV2Draft] = useState<LoanV2DraftSeed | null>(null);
  const [v2PaymentLoan, setV2PaymentLoan] = useState<LendingData['loans'][number] | null>(null);
  const [v2TrancheLoan, setV2TrancheLoan] = useState<LendingData['loans'][number] | null>(null);
  const [exposureModalOpen, setExposureModalOpen] = useState(false);
  const [exposureReport, setExposureReport] = useState<import('@/lib/nidhi/loanV2ExposureReport').LoanV2ExposureReport | null>(null);
  const [readinessResult, setReadinessResult] = useState<import('@/lib/nidhi/loanV2Readiness').LoanV2ReadinessResult | null>(null);
  const [returnSchemeModal, setReturnSchemeModal] = useState<{ id: string; label: string } | null>(null);
  const [returnSchemeReason, setReturnSchemeReason] = useState('');
  const [economicOpen, setEconomicOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();

  const [dLoanId, setDLoanId] = useState(
    data.loans.find((l) => l.status === 'sanctioned' && !l.funded)?.loanId ?? '',
  );
  const [checkerFundLoanId, setCheckerFundLoanId] = useState(
    data.loans.find((l) => l.status === 'sanctioned' && !l.funded)?.loanId ?? '',
  );
  const [dSettlementLineId, setDSettlementLineId] = useState(
    data.bankLines.find((l) => l.direction === 'DEBIT')?.id ?? '',
  );
  const [dSourceRef, setDSourceRef] = useState(
    data.bankLines.find((l) => l.direction === 'DEBIT')?.reference ?? '',
  );
  const [checkerSettlementLineId, setCheckerSettlementLineId] = useState('');
  const [checkerSourceRef, setCheckerSourceRef] = useState('');
  const [dReleasedById, setDReleasedById] = useState(data.checkerUsers[0]?.id ?? '');
  const [settleLoanId, setSettleLoanId] = useState(
    data.loans.find((l) => l.v2ReadyForRelease)?.loanId ?? '',
  );

  const displayFormat = useWorkspaceFormats();
  const numbers = displayFormat.numbers;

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

  async function postLending(
    payload: Record<string, unknown>,
    targetNotice: 'page' | 'modal' = 'page',
  ): Promise<Record<string, unknown> | null> {
    const showNotice = targetNotice === 'modal'
      ? (n: { error: boolean; message: string } | undefined) => {
          setModalError(n?.error ? n.message : null);
          if (!n?.error && n) setNotice(n);
        }
      : setNotice;
    setBusy(true);
    showNotice(undefined);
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
      if (!res.ok) throw new Error(resolveLendingErrorMessage(json?.error, copy));
      if (
        payload.command === 'previewCanonicalLoanScheme' ||
        payload.command === 'quoteV2LoanPayment' ||
        payload.command === 'quoteV2LoanTranche' ||
        payload.command === 'quoteLoan'
      ) return (json?.data as Record<string, unknown>) ?? null;
      showNotice({ error: false, message: copy.dividendSaved });
      router.refresh();
      return (json?.data as Record<string, unknown>) ?? null;
    } catch (err) {
      showNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
      return null;
    } finally {
      setBusy(false);
    }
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
      Boolean(loan.schemeVersionId) && data.v2RescheduleEnabled && !loan.hasEconomicRevision),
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
  const releasableLoans = data.loans.filter((l) => l.v2ReadyForRelease);
  const fundingDate = pendingLoans.find(loan => loan.loanId === dLoanId)?.signedStartDate ?? businessDate;
  const activeCheckerFundLoanId = pendingLoans.some(loan => loan.loanId === checkerFundLoanId)
    ? checkerFundLoanId
    : (pendingLoans[0]?.loanId ?? '');
  const checkerFundingDate = pendingLoans.find(loan => loan.loanId === activeCheckerFundLoanId)?.signedStartDate ?? businessDate;
  const lifecycleProps = {
    copy,
    language,
    activeBranchId,
    businessDate,
    busy,
    errorMessage: modalError,
    run: (payload: Record<string, unknown>) => postLending(payload, 'modal'),
  };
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
          <ActionButton
            variant="primary-pill"
            size="md"
            icon="calculate"
            disabled={!ready || executableSchemes.length === 0}
            onClick={() => {
              setModalError(null);
              setActiveV2Draft(null);
              setV2SanctionOpen(true);
            }}
          >
            {copy.uiV2SanctionLoan}
          </ActionButton>
          <ActionButton
            size="sm"
            icon="assessment"
            disabled={!ready || busy}
            onClick={() => {
              setExposureModalOpen(true);
              void Promise.all([
                postLending({ command: 'exposureReport', asOfDate: businessDate }),
                postLending({ command: 'originationReadiness', businessDate }),
              ]).then(([rep, rdy]) => {
                if (rep) setExposureReport(rep as unknown as import('@/lib/nidhi/loanV2ExposureReport').LoanV2ExposureReport);
                if (rdy) setReadinessResult(rdy as unknown as import('@/lib/nidhi/loanV2Readiness').LoanV2ReadinessResult);
              });
            }}
          >
            {copy.lv2ExposureReportBtn}
          </ActionButton>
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

      {schemeModalState && (
        <LoanSchemeV2Modal
          copy={copy}
          businessDate={businessDate}
          terms={data.terms}
          busy={busy}
          mode={schemeModalState.mode}
          seed={schemeModalState.seed}
          onClose={() => setSchemeModalState(null)}
          run={postLending}
        />
      )}
      {retireSchemeModal && (
        <ModalDialog
          open
          onClose={() => setRetireSchemeModal(null)}
          title={copy.uiLoanSchemeRetireTitle}
          subtitle={retireSchemeModal.label}
          icon="block"
          size="sm"
          closeLabel={copy.uiClose}
        >
          <div className="workspace-stack">
            <InlineNotice tone="warning" message={copy.uiLoanSchemeRetireConfirm} />
            <div className="workspace-form-actions">
              <ActionButton type="button" variant="secondary" size="sm" onClick={() => setRetireSchemeModal(null)}>
                {copy.uiCancelBtn}
              </ActionButton>
              <ActionButton
                type="button"
                variant="primary-pill"
                size="sm"
                disabled={busy || !ready}
                onClick={() => {
                  void postLending({
                    command: 'reviewCanonicalLoanScheme',
                    schemeVersionId: retireSchemeModal.id,
                    decision: 'RETIRE',
                  }).then((res) => {
                    if (res) setRetireSchemeModal(null);
                  });
                }}
              >
                {copy.uiLoanSchemeRetireBtn}
              </ActionButton>
            </div>
          </div>
        </ModalDialog>
      )}
      {termsModalOpen && (() => {
        const configuredClasses = new Set([
          ...data.terms.map((t) => t.collateralClass),
          ...data.pendingTerms.map((t) => t.collateralClass),
        ]);
        const unconfiguredClasses = (['FD_LIEN', 'GOLD', 'PROPERTY'] as const).filter(
          (cls) => !configuredClasses.has(cls),
        );
        return (
          <ModalDialog
            open
            onClose={() => setTermsModalOpen(false)}
            title={copy.customerProposeTermsBtn}
            subtitle={copy.lendingTermsTitle}
            icon="verified_user"
            size="md"
            closeLabel={copy.uiClose}
          >
            {unconfiguredClasses.length === 0 ? (
              <div className="workspace-stack">
                <InlineNotice tone="info" message={copy.uiLoanTermsAllConfigured} />
                <div className="workspace-form-actions">
                  <ActionButton type="button" variant="secondary" size="sm" onClick={() => setTermsModalOpen(false)}>
                    {copy.uiClose}
                  </ActionButton>
                </div>
              </div>
            ) : (
              <form
                className="workspace-form-grid"
                onSubmit={(e) => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  const rescheduleDays = String(fd.get('maxRescheduleShiftDays') ?? '').trim();
                  void postLending({
                    command: 'proposeTerms',
                    policyVersionId: data.activePolicyVersionId,
                    collateralClass: String(fd.get('collateralClass') ?? ''),
                    maxLtvPct: String(fd.get('maxLtvPct') ?? '').trim(),
                    maxTenureMonths: Number(fd.get('maxTenureMonths')),
                    maxRateSpreadPct: String(fd.get('maxRateSpreadPct') ?? '').trim(),
                    memberExposureCap: String(fd.get('memberExposureCap') ?? '').trim(),
                    maxValuationAgeDays: Number(fd.get('maxValuationAgeDays')),
                    ...(rescheduleDays ? { maxRescheduleShiftDays: Number(rescheduleDays) } : {}),
                  }).then((res) => {
                    if (res) setTermsModalOpen(false);
                  });
                }}
              >
                <label className="workspace-field">
                  <span>{copy.collateralClass}</span>
                  <select name="collateralClass" className="form-control" defaultValue={unconfiguredClasses[0]} required>
                    {unconfiguredClasses.map((cls) => (
                      <option key={cls} value={cls}>{securityLabel(copy, cls)}</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>{copy.maxLtvPct}</span>
                  <input name="maxLtvPct" className="form-control" inputMode="decimal" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.maxTenureMonths}</span>
                  <input name="maxTenureMonths" type="number" min={1} max={120} className="form-control" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.maxRateSpreadPct}</span>
                  <input name="maxRateSpreadPct" className="form-control" inputMode="decimal" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.memberExposureCap}</span>
                  <input name="memberExposureCap" className="form-control" inputMode="decimal" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.maxValuationAgeDays}</span>
                  <input name="maxValuationAgeDays" type="number" min={1} max={365} className="form-control" required />
                </label>
                <label className="workspace-field">
                  <span>{copy.nidhiMaxRescheduleShift}</span>
                  <input name="maxRescheduleShiftDays" type="number" min={1} className="form-control" />
                </label>
                <div className="workspace-form-actions workspace-field--full">
                  <ActionButton type="button" variant="secondary" size="sm" onClick={() => setTermsModalOpen(false)}>
                    {copy.uiCancelBtn}
                  </ActionButton>
                  <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
                    {copy.customerProposeTermsBtn}
                  </button>
                </div>
              </form>
            )}
          </ModalDialog>
        );
      })()}
      {reviewerRole && v2SanctionOpen && (
        <LoanV2SanctionModal
          key={activeV2Draft?.draftId ?? initialMember ?? 'new-v2-loan'}
          {...lifecycleProps}
          reviewerRole={reviewerRole}
          data={data}
          schemes={executableSchemes}
          initialCustomerId={initialMember}
          initialDraft={activeV2Draft}
          onClose={() => {
            setModalError(null);
            setActiveV2Draft(null);
            setV2SanctionOpen(false);
          }}
        />
      )}
      {reviewerRole && v2PaymentLoan && <LoanV2PaymentModal {...lifecycleProps} reviewerRole={reviewerRole}
        loan={v2PaymentLoan} bankLines={data.bankLines} onClose={() => { setModalError(null); setV2PaymentLoan(null); }} />}
      {reviewerRole && v2TrancheLoan && <LoanV2TrancheModal {...lifecycleProps} reviewerRole={reviewerRole}
        loan={v2TrancheLoan} bankLines={data.bankLines} onClose={() => { setModalError(null); setV2TrancheLoan(null); }} />}
      {exposureModalOpen && (
        <ModalDialog
          open
          onClose={() => setExposureModalOpen(false)}
          title={copy.lv2ExposureReportTitle}
          subtitle={businessDate}
          icon="assessment"
          size="lg"
          closeLabel={copy.uiClose}
        >
          <div className="workspace-stack">
            <InlineNotice tone="info" message={copy.lv2ExposureReadOnlyHint} />
            {readinessResult && (
              <div className="workspace-stack">
                <StatusBadge
                  status={readinessResult.ready ? 'ACTIVE' : 'PENDING'}
                  tone={readinessResult.ready ? 'success' : 'warning'}
                  label={`${copy.lv2ReadinessTitle}: ${readinessResult.ready ? copy.lv2ReadinessReady : copy.lv2ReadinessBlocked}`}
                />
                {!readinessResult.ready && readinessResult.reasons.length > 0 && (
                  <InlineNotice
                    tone="warning"
                    message={readinessResult.reasons.map((code) => resolveLendingErrorMessage(code, copy)).join(' · ')}
                  />
                )}
              </div>
            )}
            {exposureReport?.portfolioStatus === 'EMPTY_SANDBOX_NO_EXPOSURE_INFERENCE' && (
              <InlineNotice tone="warning" message={copy.lv2EmptySandboxNote} />
            )}
            {exposureReport && exposureReport.buckets.length > 0 && (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{copy.lv2ExposureGeneration}</th>
                      <th>{copy.lv2ExposurePending}</th>
                      <th>{copy.lv2ExposureActive}</th>
                      <th>{copy.lv2ExposureOverdue}</th>
                      <th>{copy.lv2ExposureClosed}</th>
                      <th>{copy.lv2ExposureMalformed}</th>
                      <th>{copy.lv2ExposureVariance}</th>
                      <th>{copy.lv2ExposureCalcInterest}</th>
                      <th>{copy.lv2ExposureGlReceivable}</th>
                      <th>{copy.lv2ExposureRecognizedIncome}</th>
                      <th>{copy.lv2ExposureSuspendedInterest}</th>
                      <th>{copy.lv2ExposureUnapplied}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {exposureReport.buckets.map((b) => (
                      <tr key={`${b.branchId}:${b.generation}`}>
                        <td>{b.generation}</td>
                        <td>{b.pendingSanctions}</td>
                        <td>{b.active}</td>
                        <td>{b.overdue}</td>
                        <td>{b.closed}</td>
                        <td>{b.malformedContracts}</td>
                        <td>{b.reconciliationVariance}</td>
                        <td>{b.calculatedInterest}</td>
                        <td>{b.glReceivable}</td>
                        <td>{b.recognizedIncome}</td>
                        <td>{b.suspendedInterest}</td>
                        <td>{b.unappliedAmounts}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {exposureReport && (
              <small className="workspace-muted">
                {copy.lv2ExposureUnmatchedBank}: {exposureReport.unmatchedBankLines}
              </small>
            )}
          </div>
        </ModalDialog>
      )}
      {returnSchemeModal && (
        <ModalDialog
          open
          onClose={() => { setReturnSchemeModal(null); setReturnSchemeReason(''); }}
          title={copy.uiLoanReturnSchemeTitle}
          subtitle={returnSchemeModal.label}
          icon="undo"
          size="sm"
          closeLabel={copy.uiClose}
        >
          <form
            className="workspace-stack"
            onSubmit={(e) => {
              e.preventDefault();
              const reason = returnSchemeReason.trim();
              if (!reason) return;
              void postLending({
                command: 'reviewCanonicalLoanScheme',
                schemeVersionId: returnSchemeModal.id,
                decision: 'RETURN',
                reason,
              }).then((res) => {
                if (res) {
                  setReturnSchemeModal(null);
                  setReturnSchemeReason('');
                }
              });
            }}
          >
            <label className="workspace-field">
              <span>{copy.uiLoanReturnReasonLabel}</span>
              <textarea
                className="form-control"
                required
                minLength={3}
                value={returnSchemeReason}
                onChange={(e) => setReturnSchemeReason(e.target.value)}
              />
            </label>
            <div className="workspace-form-actions">
              <ActionButton type="button" variant="secondary" size="sm" onClick={() => { setReturnSchemeModal(null); setReturnSchemeReason(''); }}>
                {copy.uiCancelBtn}
              </ActionButton>
              <ActionButton type="submit" variant="primary-pill" size="sm" disabled={busy || !ready || !returnSchemeReason.trim()}>
                {copy.ph4ReturnBtn}
              </ActionButton>
            </div>
          </form>
        </ModalDialog>
      )}
      {economicOpen && <LoanEconomicProposal {...lifecycleProps} run={postLending} close={() => setEconomicOpen(false)}
        schemes={data.canonicalLoanSchemes ?? []} loans={eligibleEconomicLoans} />}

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
                    const options = securityOptions(data, draft.customerId, draft.collateralClass);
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
                          {reviewerRole === 'maker' && options.length > 0 && !draft.collateralId && (
                            <form className="workspace-form-actions" onSubmit={e => {
                              e.preventDefault();
                              void postLending({ command: 'attachCollateralToLoanDraft', draftId: draft.draftId,
                                collateralClass: draft.collateralClass, collateralId: new FormData(e.currentTarget).get('collateralId') });
                            }}>
                              <select name="collateralId" className="form-control" aria-label={copy.collateralClass} defaultValue="" required>
                                <option value="">{copy.customerNone}</option>
                                {options.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                              </select>
                              <button type="submit" className="btn btn-secondary btn-sm" disabled={busy || !ready}>
                                {copy.memberOnboarding.attachCollateralBtn}
                              </button>
                            </form>
                          )}
                          {reviewerRole === 'maker' && !draft.collateralId && options.length === 0 && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setActiveTab('custody')}
                            >
                              {copy.collateralCustodyTab}
                            </button>
                          )}
                          {draft.collateralId && reviewerRole && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                setModalError(null);
                                setActiveV2Draft(draft);
                                setV2SanctionOpen(true);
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
            <div className="workspace-stack">
              <InlineNotice
                tone={executableSchemes.length > 0 ? 'info' : 'warning'}
                message={executableSchemes.length > 0 ? copy.lv2OnlyOriginationActive : copy.uiLoanNoSchemesYet}
              />
              {reviewerRole && (
                <div className="workspace-form-actions">
                  <ActionButton
                    variant="primary-pill"
                    size="sm"
                    icon="calculate"
                    disabled={!ready || executableSchemes.length === 0}
                    onClick={() => {
                      setModalError(null);
                      setActiveV2Draft(null);
                      setV2SanctionOpen(true);
                    }}
                  >
                    {copy.uiV2SanctionLoan}
                  </ActionButton>
                </div>
              )}
            </div>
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
                <select
                  name="loanId"
                  className="form-control"
                  required
                  value={activeCheckerFundLoanId}
                  onChange={(e) => setCheckerFundLoanId(e.target.value)}
                >
                  {pendingLoans.map((l) => (
                    <option key={l.id} value={l.loanId}>{l.loanCode} &middot; {l.memberName} &middot; {displayFormat.value(l.principal)}</option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.opsRequestRef}</span>
                <input
                  name="sourceRef"
                  className="form-control"
                  value={checkerSourceRef}
                  onChange={(e) => setCheckerSourceRef(e.target.value)}
                  required
                  minLength={4}
                />
              </label>
              <label className="workspace-field">
                <span>{copy.sequenceLabel}</span>
                <input name="sequence" type="number" min={1} defaultValue={1} className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.opsValueDate}</span>
                <input key={activeCheckerFundLoanId} name="businessDate" type="date" defaultValue={checkerFundingDate} className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.settlementLineId}</span>
                <select
                  name="settlementLineId"
                  className="form-control"
                  required
                  value={checkerSettlementLineId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setCheckerSettlementLineId(nextId);
                    const matched = debitBankLines.find((l) => l.id === nextId);
                    if (matched?.reference) setCheckerSourceRef(matched.reference);
                  }}
                >
                  <option value="" disabled>{copy.customerBankLineLabel}</option>
                  {debitBankLines.map((l) => (
                    <option key={l.id} value={l.id}>{l.reference || l.id.slice(0, 10)} ({displayFormat.value(l.amount)})</option>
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
                    <option key={l.id} value={l.loanId}>{l.loanCode} &middot; {displayFormat.value(l.principal)}</option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.settlementLineId}</span>
                <select
                  name="dSettlementLineId"
                  className="form-control"
                  value={dSettlementLineId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setDSettlementLineId(nextId);
                    const matched = debitBankLines.find((l) => l.id === nextId);
                    if (matched?.reference) setDSourceRef(matched.reference);
                  }}
                >
                  <option value="">{copy.customerNone}</option>
                  {debitBankLines.map((l) => (
                    <option key={l.id} value={l.id}>{l.reference || l.id.slice(0, 10)} ({displayFormat.value(l.amount)})</option>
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
                  <td>{displayFormat.calendarValue(item.firstDueDate)}</td>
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
                    <td>{displayFormat.value(l.outstandingPrincipal)}</td>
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
                          {l.schemeVersionId && l.allowMultiTranche && ['active', 'overdue'].includes(l.status) && <ActionButton
                            variant="outline-pill" size="sm" disabled={busy || !ready}
                            onClick={() => setV2TrancheLoan(l)}>{copy.uiLoanDisburseTranche}</ActionButton>}
                          {reviewerRole === 'checker' && l.v2ReadyForRelease ? (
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
                    <td>{displayFormat.value(rev.outstandingPrincipal)}</td>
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
        <PanelCard
          id="customer-lending-terms-title"
          variant="elevated"
          icon="verified_user"
          title={copy.lendingTermsTitle}
          headerAction={reviewerRole === 'maker' && data.activePolicyVersionId ? (
            <ActionButton
              variant="primary-pill"
              size="sm"
              icon="add"
              disabled={busy || !ready}
              onClick={() => setTermsModalOpen(true)}
            >
              {copy.customerProposeTermsBtn}
            </ActionButton>
          ) : undefined}
        >
          {data.pendingTerms.length > 0 && (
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
                    <th>{copy.statusLabel}</th>
                    {reviewerRole === 'checker' && <th>{copy.customerActionsLabel}</th>}
                  </tr>
                </thead>
                <tbody>
                  {data.pendingTerms.map((pt) => (
                    <tr key={pt.id}>
                      <td>{securityLabel(copy, pt.collateralClass)}</td>
                      <td>{pt.maxLtvPct}%</td>
                      <td>{pt.maxTenureMonths}</td>
                      <td>{pt.maxRateSpreadPct}%</td>
                      <td>{pt.memberExposureCap}</td>
                      <td>{pt.maxRescheduleShiftDays ?? copy.customerNone}</td>
                      <td><StatusBadge status="PENDING" size="sm" /></td>
                      {reviewerRole === 'checker' && (
                        <td>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy || !ready}
                            onClick={() => void postLending({ command: 'approveTerms', termsId: pt.id, evidenceHash: pt.evidenceHash })}
                          >
                            {copy.approveButton}
                          </button>
                        </td>
                      )}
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
                  <th>{copy.securityRateCap}</th>
                  <th>{copy.memberExposureCap}</th>
                  <th>{copy.maxValuationAgeDays}</th>
                  <th>{copy.nidhiMaxRescheduleShift}</th>
                </tr>
              </thead>
              <tbody>
                {data.terms.length === 0 ? (
                  <tr><td colSpan={8}>{copy.securedApprovalRequired}</td></tr>
                ) : data.terms.map((t) => (
                  <tr key={t.id}>
                    <td>{securityLabel(copy, t.collateralClass)}</td>
                    <td>{t.maxLtvPct}%</td>
                    <td>{t.maxTenureMonths}</td>
                    <td>{t.maxRateSpreadPct}%</td>
                    <td>{t.companyRateCap ? `${Number(t.companyRateCap).toFixed(2)}%` : copy.customerNone}</td>
                    <td>{t.memberExposureCap}</td>
                    <td>{t.maxValuationAgeDays}</td>
                    <td>{t.maxRescheduleShiftDays ?? copy.customerNone}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </PanelCard>
      )}

      {activeTab === 'terms' && (
        <PanelCard
          id="customer-lending-schemes-title"
          variant="elevated"
          icon="tune"
          title={`${copy.customerLoanSchemesTitle} (${data.canonicalLoanSchemes?.length ?? 0})`}
          headerAction={reviewerRole === 'maker' ? (
            <ActionButton
              variant="primary-pill"
              size="sm"
              icon="add"
              disabled={busy || !ready || !data.terms.length}
              onClick={() => setSchemeModalState({ mode: 'create', seed: null })}
            >
              {copy.uiLoanSchemeV2}
            </ActionButton>
          ) : undefined}
        >
          {!data.terms.length && <InlineNotice tone="info" message={copy.securedApprovalRequired} />}
          <div className="table-container workspace-subtable">
            <table className="table">
              <thead>
                <tr>
                  <th>{copy.ph4SchemeCodeLabel}</th>
                  <th>{copy.collateralClass}</th>
                  <th>{copy.customerPeriodFromLabel} / {copy.customerPeriodToLabel}</th>
                  <th>{copy.uiLoanLimitsCol}</th>
                  <th>{copy.uiLoanPricingCol}</th>
                  <th>{copy.statusLabel}</th>
                  <th>{copy.customerActionsLabel}</th>
                </tr>
              </thead>
              <tbody>
                {(data.canonicalLoanSchemes?.length ?? 0) === 0 ? (
                  <tr><td colSpan={7}>{copy.uiLoanNoSchemesYet}</td></tr>
                ) : (data.canonicalLoanSchemes ?? []).map((cs) => {
                  const hasSlabs = cs.calculationTerms?.rateSlabs?.policyMode === 'CLIENT_CUSTOM_SLAB';
                  const hasMultiTranche = Boolean(cs.calculationTerms?.allowMultiTranche);
                  const repaymentTag = cs.calculationTerms?.interestAccrualBasis === 'CALENDAR_MONTH'
                    ? copy.uiCalendarLoan
                    : cs.calculationTerms?.repaymentMethod === 'INTEREST_ONLY'
                      ? copy.uiLoanInterestOnly
                      : cs.calculationTerms?.repaymentMethod === 'EMI'
                        ? 'EMI'
                        : cs.calculationTerms?.repaymentMethod === 'EQUAL_PRINCIPAL'
                          ? copy.uiLoanEqualPrincipal
                          : cs.pricingMethod;
                  return (
                    <tr key={cs.id}>
                      <td>
                        <div className="workspace-cell-primary">{cs.name}</div>
                        <div className="workspace-cell-secondary">{cs.schemeCode} · v{cs.revisionNumber}</div>
                      </td>
                      <td>{securityLabel(copy, cs.collateralClass)}</td>
                      <td>{cs.effectiveFrom} – {cs.effectiveTo}</td>
                      <td>
                        <div className="workspace-cell-primary">{cs.minPrincipal} – {cs.maxPrincipal}</div>
                        <div className="workspace-cell-secondary">{cs.minTenureMonths}–{cs.maxTenureMonths}m · LTV {cs.maxLtvPct}%</div>
                      </td>
                      <td>
                        <div className="workspace-cell-primary">{cs.annualRatePct}%</div>
                        {cs.companyRateCap && <div className="workspace-cell-secondary">{copy.securityRateCap} {cs.companyRateCap}%</div>}
                        <div className="workspace-row-actions">
                          <StatusBadge status="INFO" tone="neutral" size="sm" label={repaymentTag} />
                          {hasSlabs && <StatusBadge status="PENDING" tone="warning" size="sm" label={copy.uiLoanSlabsBadge} />}
                          {hasMultiTranche && <StatusBadge status="INFO" tone="primary" size="sm" label={copy.uiLoanMultiTrancheBadge} />}
                        </div>
                        {cs.exceedsCompanyRate && <InlineNotice tone="warning" message={copy.securityRateConflict} />}
                      </td>
                      <td><StatusBadge status={cs.status} label={cs.status} size="sm" /></td>
                      <td>
                        <div className="workspace-row-actions">
                          {reviewerRole && cs.calculationTerms && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setSchemeModalState({ mode: 'preview', seed: cs })}
                            >
                              {copy.uiRefreshIllustration}
                            </button>
                          )}
                          {reviewerRole === 'maker' && (cs.status === 'DRAFT' || cs.status === 'RETURNED') && (
                            <>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={busy || !ready}
                                onClick={() => setSchemeModalState({ mode: 'edit', seed: cs })}
                              >
                                {copy.uiEdit}
                              </button>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busy || !ready}
                                onClick={() => void postLending({ command: 'reviewCanonicalLoanScheme', schemeVersionId: cs.id, decision: 'SUBMIT' })}
                              >
                                {copy.ph4SubmitBtn}
                              </button>
                            </>
                          )}
                          {reviewerRole === 'maker' && ['ACTIVE', 'RETIRED', 'REJECTED'].includes(cs.status) && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => setSchemeModalState({ mode: 'revise', seed: cs })}
                            >
                              {copy.uiRevise}
                            </button>
                          )}
                          {reviewerRole === 'checker' && cs.status === 'SUBMITTED' && (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busy || !ready}
                                onClick={() => void postLending({ command: 'reviewCanonicalLoanScheme', schemeVersionId: cs.id, decision: 'APPROVE' })}
                              >
                                {copy.ph4ApproveBtn}
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={busy || !ready}
                                onClick={() => { setReturnSchemeReason(''); setReturnSchemeModal({ id: cs.id, label: `${cs.schemeCode} v${cs.revisionNumber}` }); }}
                              >
                                {copy.ph4ReturnBtn}
                              </button>
                            </>
                          )}
                          {reviewerRole === 'checker' && cs.status === 'ACTIVE' && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy || !ready}
                              onClick={() => setRetireSchemeModal({ id: cs.id, label: `${cs.schemeCode} v${cs.revisionNumber}` })}
                            >
                              {copy.uiLoanSchemeRetireBtn}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </PanelCard>
      )}

      {activeTab === 'custody' && (
        <CustomerCollateralCustodyPanel
          activeBranchId={activeBranchId}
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
