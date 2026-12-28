'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ActionButton,
  ActionLink,
  DashboardIllustration,
  DataTable,
  Drawer,
  EmptyState,
  FilterBar,
  InlineNotice,
  MetricStrip,
  ModalDialog,
  PageHeader,
  PanelCard,
  SectionTabs,
  StatusBadge,
  type DataColumn,
  type MetricItem,
} from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import CustomerRecoveryReportsPanel from '@/components/nidhi/CustomerRecoveryReportsPanel';
import CustomerGovernanceOpsPanel, { type GovernanceOpsData } from '@/components/nidhi/CustomerGovernanceOpsPanel';
import CompanyApplicabilityPanel, { type ApplicabilityProfileItem } from '@/components/nidhi/regulatory/CompanyApplicabilityPanel';
import HistoricalProvenanceBanner, { type ProvenanceAnnotationItem } from '@/components/nidhi/regulatory/HistoricalProvenanceBanner';
import LegalCertificationGuidePanel from '@/components/nidhi/regulatory/LegalCertificationGuidePanel';
import OperationalPolicyPanel from '@/components/nidhi/regulatory/OperationalPolicyPanel';
import PolicyComparisonPanel from '@/components/nidhi/regulatory/PolicyComparisonPanel';
import RegulatoryLibraryPanel, {
  type RegulatorySourceArtifactItem,
  type SourceCompletenessSummary,
} from '@/components/nidhi/regulatory/RegulatoryLibraryPanel';
import StatutoryOverridePanel from '@/components/nidhi/regulatory/StatutoryOverridePanel';
import TransactionComplianceDrawer from '@/components/nidhi/regulatory/TransactionComplianceDrawer';
import EvidenceUploader, { type UploadedWorkflowArtifact } from '@/components/nidhi/workflow/EvidenceUploader';
import { buildVerifiedSourceRegister, type OfficialRegulatorySourceSpec } from '@/lib/nidhi/regulatorySourceCatalogue';
import type { WP29ClauseResult } from '@/lib/nidhi/regulatory/clauseEvaluators';
import type {
  ClassificationHistoryRecord,
  ProvisionBatchRecord,
  RecoveryFollowUpCase,
  TrackedExportJob,
} from '@/lib/nidhi/recoveryLifecycle';
import {
  NIDHI_CUSTOMER_ACCOUNTING_PATH,
  NIDHI_CUSTOMER_APPROVALS_PATH,
  NIDHI_CUSTOMER_COLLECTIONS_PATH,
  NIDHI_CUSTOMER_COMPANY_SETUP_PATH,
  NIDHI_CUSTOMER_COMPLIANCE_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_GOVERNANCE_API_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_CUSTOMER_MEMBERS_PATH,
  NIDHI_CUSTOMER_SHARES_PATH,
  NIDHI_CUSTOMER_STAFF_PATH,
} from '@/lib/nidhi/edition';

const subscribeToHydration = () => () => {};
const ALL_RULE_IDS = ['N01', 'N02', 'N03', 'N04', 'N05', 'N06', 'N07', 'N08', 'N09', 'N10', 'N11', 'N12', 'N13'] as const;

type ComplianceTab =
  | 'overview'
  | 'certificationGuide'
  | 'regulatoryLibrary'
  | 'applicability'
  | 'policyCompare'
  | 'policies'
  | 'statutoryOverrides'
  | 'operationalPolicies'
  | 'evidence'
  | 'statutory'
  | 'provenance'
  | 'reports'
  | 'governanceOps';

const VALID_TABS = new Set<ComplianceTab>([
  'overview',
  'certificationGuide',
  'regulatoryLibrary',
  'applicability',
  'policyCompare',
  'policies',
  'statutoryOverrides',
  'operationalPolicies',
  'evidence',
  'statutory',
  'provenance',
  'reports',
  'governanceOps',
]);

function normalizeComplianceTab(raw: string | null): ComplianceTab {
  return raw && VALID_TABS.has(raw as ComplianceTab) ? (raw as ComplianceTab) : 'overview';
}

const PROPOSE_POLICY_FORM_ID = 'nidhi-propose-policy-form';
const PROPOSE_STATUTORY_FORM_ID = 'nidhi-propose-statutory-form';

type PolicyVersionRow = {
  id: string;
  versionCode: string;
  legalEntityRef: string;
  legalRegime: string;
  evidenceHash: string;
  canonicalDigest: string;
  signedEvidenceHash: string | null;
  appliesFrom: string;
  appliesUntil: string;
  createdAt: string;
  status: 'PENDING' | 'APPROVED' | 'EXPIRED' | 'REJECTED' | 'REVOKED' | 'SCHEDULED';
  reviewStatus?: string;
  effectiveStatus?: string;
  operationalEligibility?: string;
  eligibilityReasons?: string[];
  isSyntheticTraining?: boolean;
  approved: boolean;
  expired: boolean;
  rejected: boolean;
  revoked?: boolean;
  approvedAt: string | null;
  makerId: string;
  maker: string | null;
  makerBranchId: string;
  checkerId: string | null;
  checker: string | null;
  checkerBranchId: string | null;
  rejection: { checker: string | null; reason: string; rejectedAt: string } | null;
  revocation?: { checker: string | null; reason: string; revokedAt: string } | null;
  activation?: { actor: string | null; note: string; activatedAt: string } | null;
  activated?: boolean;
  canApprove: boolean;
  canReject: boolean;
  canActivate?: boolean;
  canRevoke?: boolean;
  sourceRegister: { ruleId: string; url: string; section: string; isSafeUrl?: boolean; defectCategory?: string | null; reviewStatus?: string }[];
  configuredParameters: {
    lendingTerms: {
      id: string;
      collateralClass: string;
      maxLtvPct: string;
      maxTenureMonths: number;
      maxRateSpreadPct: string;
      memberExposureCap: string;
      maxValuationAgeDays: number;
      maxRescheduleShiftDays: number | null;
      requireFirstNamedJointHolder: boolean;
      approved: boolean;
    }[];
    depositLimits: {
      minimumFdMonths: number;
      minimumRdMonths: number;
      maximumMonths: number;
      maximumRate: string;
      maximumDepositLiability: string;
      approved: boolean;
    } | null;
    shareTerms: {
      nominalValue: string;
      minimumFdShares: number;
      minimumRdShares: number;
      minimumAge: number;
      approved: boolean;
    } | null;
  };
  availableDocuments: { kind: 'SOURCE' | 'TEMPLATE' | 'ENCRYPTED_EVIDENCE'; label: string; ref: string; hash?: string }[];
  approvalHistory: {
    event: 'PROPOSED' | 'APPROVED' | 'ACTIVATED' | 'REJECTED' | 'REVOKED';
    actor: string | null;
    at: string;
    branchId: string | null;
    note: string | null;
    historicalNote?: boolean;
  }[];
};

type PolicyDecisionRow = {
  id: string;
  decisionRef: string;
  command: string;
  subjectRef: string;
  subjectLabel: string;
  subjectModule: string | null;
  status: string;
  reason: string | null;
  factsRef: string | null;
  policyVersionId: string | null;
  policyVersionCode: string | null;
  legalEntityRef: string | null;
  legalRegime: string | null;
  ruleOutcomes: Record<string, 'PASS' | 'FAIL' | 'UNRESOLVED'>;
  evaluatedRules: string[];
  maker: string | null;
  checker: string | null;
  verifiedEvidence: {
    id: string;
    evidenceRef: string;
    evidenceHash: string;
    reason: string;
    verifiedBy: string | null;
    verifiedAt: string | null;
    expiresAt: string | null;
  } | null;
  expiresAt: string | null;
  isExpired: boolean;
  consumed: boolean;
  financialEvent: {
    id: string;
    kind: string;
    sourceRef: string;
    sequence: number;
    businessDate: string;
  } | null;
  evaluatedAt: string;
  valueDate?: string | null;
  businessDate?: string | null;
  evaluationSnapshotId?: string | null;
  overallDisposition?: string;
  clauseResults?: WP29ClauseResult[];
  factsDigest?: string | null;
  isHistoricalLegacy?: boolean;
  provenanceAnnotations?: Array<{
    id: string;
    defectCategory: string;
    originalReference: string;
    correctedReference: string | null;
    correctedLabel: string | null;
    approvalRef: string | null;
    annotatedAt: string;
  }>;
};

type PolicyEvidenceRow = {
  id: string;
  maker: string | null;
  evidenceRef: string;
  evidenceHash: string;
  reason: string;
  ruleOutcomes: Record<string, 'PASS' | 'FAIL' | 'UNRESOLVED'>;
  expiresAt: string;
  targetKind: string;
  status: 'VERIFIED' | 'REJECTED' | 'PENDING';
  canVerify: boolean;
};

type ReportCatalogueRow = {
  code: string;
  category: string;
  basis: string;
  scope: string;
  requiresCaCsSignoff: boolean;
  canDownload: boolean;
  currentOnly: boolean;
};

type ComplianceData = {
  policyVersions: PolicyVersionRow[];
  policyDecisions: PolicyDecisionRow[];
  statutoryInputs: {
    id: string;
    asOfDate: string;
    sourceDocumentRef: string;
    evidenceHash: string | null;
    effectiveFrom: string;
    effectiveTo: string;
    paidUpEquityShareCapital: string;
    netOwnedFunds: string;
    eligibleUnencumberedReserve: string;
    approvedReserveReferenceDate: string;
    npaGrossAmount: string;
    npaProvisionHeld: string;
    caReviewerId: string;
    csReviewerId: string | null;
    makerName?: string | null;
    makerUnknown?: boolean;
    checkerName?: string | null;
    checkerUnknown?: boolean;
    approved: boolean;
  }[];
  snapshot: {
    asOfDate: string;
    policyVersionCode: string;
    expectedRule14ReferenceDate: string;
    overallStatus: 'COMPLIANT' | 'REVIEW_REQUIRED';
    reviewReasons: string[];
    metrics: {
      memberCount: number;
      paidUpEquityShareCapital: string;
      netOwnedFunds: string;
      depositCap: string;
      currentDepositsOutstanding: string;
      requiredRule14Reserve: string;
      eligibleUnencumberedReserve: string;
      reserveShortfall: string;
      npaGrossAmount: string;
      npaProvisionHeld: string;
    };
  } | null;
  reportCatalogue: ReportCatalogueRow[];
  policyEvidence: PolicyEvidenceRow[];
  recoveryAndExports: {
    classifications: ClassificationHistoryRecord[];
    provisionBatches: ProvisionBatchRecord[];
    followUps: RecoveryFollowUpCase[];
    trackedExports: TrackedExportJob[];
  };
  governanceOps?: GovernanceOpsData;
  wp29?: {
    sourceCompleteness: SourceCompletenessSummary;
    sourceInventory: readonly OfficialRegulatorySourceSpec[];
    sourceArtifacts: RegulatorySourceArtifactItem[];
    bundles?: Array<{ id: string; bundleCode: string; reviewStatus: string }>;
    clauseRevisions?: Array<{ id: string; clauseCode: string; reviewStatus: string }>;
    applicabilityProfiles: ApplicabilityProfileItem[];
    provenanceAnnotations: ProvenanceAnnotationItem[];
    evaluationSnapshots: Array<{
      id: string;
      command: string;
      stage: string;
      subjectRef: string;
      policyDecisionId: string | null;
      workflowRequestId: string | null;
      overallDisposition: string;
      factsDigest: string;
      evaluatedAt: string;
      isHistoricalLegacy: boolean;
    }>;
  };
};

export default function CustomerComplianceClient({
  copy,
  language,
  themeKey,
  companyName,
  activeBranchName,
  activeBranchId,
  businessDate,
  reviewerRole,
  canReadEntityReport,
  asOf,
  reportUrl,
  data,
}: {
  copy: typeof en.nidhi;
  language: string;
  themeKey: string;
  companyName: string;
  activeBranchName: string;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  canReadEntityReport: boolean;
  asOf: string | null;
  reportUrl: string | null;
  data: ComplianceData;
}) {
  const displayFormat = useWorkspaceFormats();
  const router = useRouter();
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const returnTo = searchParams.get('returnTo');

  const urlTab = normalizeComplianceTab(requestedTab);
  const [lastUrlTab, setLastUrlTab] = useState<ComplianceTab>(urlTab);
  const [activeTab, setActiveTab] = useState<ComplianceTab>(urlTab);
  if (urlTab !== lastUrlTab) {
    setLastUrlTab(urlTab);
    setActiveTab(urlTab);
  }

  function handleTabChange(nextTab: ComplianceTab) {
    setActiveTab(nextTab);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', nextTab);
      window.history.replaceState(null, '', url.pathname + url.search);
    }
  }

  const [inspectDecisionId, setInspectDecisionId] = useState<string | null>(null);
  const [inspectSnapshotId, setInspectSnapshotId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reportAsOf, setReportAsOf] = useState(businessDate);
  const [reportCategory, setReportCategory] = useState('ALL');
  const [reportSearch, setReportSearch] = useState('');
  const [notice, setNotice] = useState<{
    error: boolean;
    message: string;
    issues?: { field: string; message: string; howToFix: string }[];
  }>();

  // Modal controls (UI-7)
  const [proposePolicyOpen, setProposePolicyOpen] = useState(false);
  const [proposeStatutoryOpen, setProposeStatutoryOpen] = useState(false);
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | null>(null);

  // Policy versions search & filter
  const [policySearch, setPolicySearch] = useState('');
  const [policyStatusFilter, setPolicyStatusFilter] = useState('ALL');
  const [selectedPolicyId, setSelectedPolicyId] = useState<string | null>(null);
  const [checkerReviewConfirmed, setCheckerReviewConfirmed] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [revokeReason, setRevokeReason] = useState('');
  const [activationNote, setActivationNote] = useState('');
  const [policyRegime, setPolicyRegime] = useState('NIDHI_RULES_2014');
  const [policyArtifacts, setPolicyArtifacts] = useState<UploadedWorkflowArtifact[]>([]);
  const [statutoryArtifacts, setStatutoryArtifacts] = useState<UploadedWorkflowArtifact[]>([]);

  // Evidence queue search & filter
  const [evidenceSearch, setEvidenceSearch] = useState('');
  const [evidenceStatusFilter, setEvidenceStatusFilter] = useState('ALL');

  const reviewedSources = useMemo(
    () => buildVerifiedSourceRegister(policyRegime === 'NIDHI_RULES_2014_AMENDED_2022' ? 'Nidhi (Amendment) Rules 2022' : 'Nidhi Rules 2014'),
    [policyRegime],
  );

  // Policy decisions search & filter
  const [decisionSearch, setDecisionSearch] = useState('');
  const [decisionStatusFilter, setDecisionStatusFilter] = useState('ALL');
  const [decisionCommandFilter, setDecisionCommandFilter] = useState('ALL');
  const [decisionConsumedFilter, setDecisionConsumedFilter] = useState('ALL');
  const [selectedDecisionId, setSelectedDecisionId] = useState<string | null>(null);

  const numbers = useWorkspaceFormats().numbers;

  function workspaceHref(basePath: string) {
    const params = new URLSearchParams({ branch: activeBranchId, lang: language, theme: themeKey });
    return `${basePath}?${params.toString()}`;
  }

  function moduleHref(mod: string | null) {
    switch (mod) {
      case 'members': return workspaceHref(NIDHI_CUSTOMER_MEMBERS_PATH);
      case 'shares': return workspaceHref(NIDHI_CUSTOMER_SHARES_PATH);
      case 'deposits': return workspaceHref(NIDHI_CUSTOMER_DEPOSITS_PATH);
      case 'lending': return workspaceHref(NIDHI_CUSTOMER_LENDING_PATH);
      case 'collections': return workspaceHref(NIDHI_CUSTOMER_COLLECTIONS_PATH);
      case 'accounting': return workspaceHref(NIDHI_CUSTOMER_ACCOUNTING_PATH);
      default: return null;
    }
  }

  const reportTitleMap = useMemo<Record<string, string>>(() => ({
    MEMBER_REGISTER: copy.reportTitle_MEMBER_REGISTER,
    SHARE_ALLOTMENT_AND_TRANSFER: copy.reportTitle_SHARE_ALLOTMENT_AND_TRANSFER,
    DIVIDEND_REGISTER: copy.reportTitle_DIVIDEND_REGISTER,
    FD_RD_DEPOSIT_LEDGER: copy.reportTitle_FD_RD_DEPOSIT_LEDGER,
    RD_ARREARS_AGEING: copy.reportTitle_RD_ARREARS_AGEING,
    UPCOMING_MATURITIES: copy.reportTitle_UPCOMING_MATURITIES,
    DEPOSIT_INTEREST_SUMMARY: copy.reportTitle_DEPOSIT_INTEREST_SUMMARY,
    PRODUCT_VERSION_USAGE: copy.reportTitle_PRODUCT_VERSION_USAGE,
    LOAN_OUTSTANDING_AND_OVERDUE: copy.customerReportPostedPrincipal,
    GOLD_CUSTODY_AND_VALUATION: copy.reportTitle_GOLD_CUSTODY_AND_VALUATION,
    NPA_AND_PROVISIONING: copy.reportTitle_NPA_AND_PROVISIONING,
    TELLER_DAYBOOK_AND_HANDOVER: copy.reportTitle_TELLER_DAYBOOK_AND_HANDOVER,
    GL_TRIAL_BALANCE_AND_REC: copy.reportTitle_GL_TRIAL_BALANCE_AND_REC,
    NDH_3_HALF_YEARLY_WORKPAPER: copy.reportTitle_NDH_3_HALF_YEARLY_WORKPAPER,
    RULE_14_RESERVE_SNAPSHOT: copy.reportTitle_RULE_14_RESERVE_SNAPSHOT,
  }), [copy]);

  const reportCategoryLabels = useMemo<Record<string, string>>(() => ({
    ALL: copy.reportCatAll,
    MEMBERS_AND_SHARES: copy.reportCatMembersShares,
    DEPOSITS: copy.reportCatDeposits,
    SECURED_LOANS: copy.reportCatSecuredLoans,
    OPERATIONS_AND_TELLER: copy.reportCatOpsTeller,
    STATUTORY_AND_GL: copy.reportCatStatutoryGl,
  }), [copy]);

  const selectedPolicy = useMemo(
    () => data.policyVersions.find((p) => p.id === selectedPolicyId) ?? null,
    [data.policyVersions, selectedPolicyId],
  );

  const selectedDecision = useMemo(
    () => data.policyDecisions.find((d) => d.id === selectedDecisionId) ?? null,
    [data.policyDecisions, selectedDecisionId],
  );

  const selectedEvidence = useMemo(
    () => data.policyEvidence.find((e) => e.id === selectedEvidenceId) ?? null,
    [data.policyEvidence, selectedEvidenceId],
  );

  const approvedPolicyCount = useMemo(
    () => data.policyVersions.filter((pv) => pv.status === 'APPROVED').length,
    [data.policyVersions],
  );

  const filteredPolicies = useMemo(() => {
    const q = policySearch.trim().toLowerCase();
    return data.policyVersions.filter((pv) => {
      if (policyStatusFilter !== 'ALL' && pv.status !== policyStatusFilter) return false;
      if (!q) return true;
      return [pv.versionCode, pv.legalEntityRef, pv.legalRegime, pv.maker ?? '', pv.checker ?? '']
        .some((val) => val.toLowerCase().includes(q));
    });
  }, [data.policyVersions, policySearch, policyStatusFilter]);

  const filteredEvidence = useMemo(() => {
    const q = evidenceSearch.trim().toLowerCase();
    return data.policyEvidence.filter((item) => {
      if (evidenceStatusFilter !== 'ALL' && item.status !== evidenceStatusFilter) return false;
      if (!q) return true;
      return [item.evidenceRef, item.maker ?? '', item.targetKind, item.reason]
        .some((val) => val.toLowerCase().includes(q));
    });
  }, [data.policyEvidence, evidenceSearch, evidenceStatusFilter]);

  const reportCategoryCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: data.reportCatalogue.length };
    for (const rep of data.reportCatalogue) {
      counts[rep.category] = (counts[rep.category] ?? 0) + 1;
    }
    return counts;
  }, [data.reportCatalogue]);

  const filteredReports = useMemo(() => {
    const q = reportSearch.trim().toLowerCase();
    return data.reportCatalogue.filter((rep) => {
      if (reportCategory !== 'ALL' && rep.category !== reportCategory) return false;
      if (!q) return true;
      const title = reportTitleMap[rep.code] ?? rep.code;
      return [title, rep.code, rep.category, rep.basis, rep.scope]
        .some((val) => val.toLowerCase().includes(q));
    });
  }, [data.reportCatalogue, reportCategory, reportSearch, reportTitleMap]);

  const commandLabels = useMemo<Record<string, string>>(() => ({
    admitMember: copy.wp28OpAdmitMember,
    verifyNominees: copy.wp28OpVerifyNominees,
    approveShareTerms: copy.wp28OpApproveShareTerms,
    approveDepositLimits: copy.wp28OpApproveDepositLimits,
    publishDepositProduct: copy.wp28OpPublishDepositProduct,
    allotShares: copy.wp28OpShareAllotment,
    transferShares: copy.wp28OpTransferShares,
    exitMembership: copy.wp28OpExitMembership,
    openDeposit: copy.wp28OpOpenDeposit,
    acceptDeposit: copy.customerContributionsTitle,
    collectFieldDeposit: copy.customerNavCollections,
    collectMixedReceipt: copy.customerReceiptsTitle,
    renewDeposit: copy.customerRenewDepositBtn,
    sanctionSecuredLoan: copy.wp28OpSanctionLoan,
    fundSecuredLoan: copy.wp28OpFundLoanLedger,
    repayLoan: copy.wp28OpCollectionLoanRepayment,
    closeDeposit: copy.wp28OpApproveSettlement,
    payInterest: copy.wp28InterestPayment,
    payDividend: copy.wp28DividendPayment,
    recoverLoan: copy.wp28OpSettleLoan,
    transferBranchCash: copy.customerCashMovementsTitle,
    correctFinancialEvent: copy.wp28EventCorrection,
    activateImport: copy.wp28ActivateImport,
  }), [copy]);
  const commandLabel = (command: string) => commandLabels[command] ?? copy.wp28OpGeneric;

  const decisionCommands = useMemo(
    () => Array.from(new Set(data.policyDecisions.map((d) => d.command))).sort(),
    [data.policyDecisions],
  );

  const filteredDecisions = useMemo(() => {
    const q = decisionSearch.trim().toLowerCase();
    return data.policyDecisions.filter((dec) => {
      if (decisionStatusFilter !== 'ALL' && dec.status !== decisionStatusFilter) return false;
      if (decisionCommandFilter !== 'ALL' && dec.command !== decisionCommandFilter) return false;
      if (decisionConsumedFilter === 'CONSUMED' && !dec.consumed) return false;
      if (decisionConsumedFilter === 'UNCONSUMED' && dec.consumed) return false;
      if (!q) return true;
      return [commandLabels[dec.command] ?? '', ...(reviewerRole ? [dec.id, dec.decisionRef, dec.command] : []), dec.subjectLabel, dec.subjectRef, dec.reason ?? '', dec.policyVersionCode ?? '']
        .some((val) => val.toLowerCase().includes(q));
    });
  }, [commandLabels, reviewerRole, data.policyDecisions, decisionSearch, decisionStatusFilter, decisionCommandFilter, decisionConsumedFilter]);

  async function sendGovernanceCommand(payload: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    setNotice(undefined);
    try {
      const res = await fetch(NIDHI_CUSTOMER_GOVERNANCE_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': activeBranchId,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const issues = Array.isArray(json?.data?.issues)
          ? (json.data.issues as { field: string; message: string; howToFix: string }[])
          : undefined;
        const remediation = typeof json?.data?.remediation === 'string' ? json.data.remediation : '';
        const baseError = json?.error === 'NIDHI_GOVERNANCE_COMMAND_INVALID'
          ? copy.governanceCommandInvalidSummary
          : json?.error === 'NIDHI_STATUTORY_EFFECTIVE_WINDOW_INVALID'
            ? copy.statutoryEffectiveWindowInvalidSummary
            : (json?.error || copy.approvalError);
        const fullMessage = remediation ? `${baseError} — ${remediation}` : baseError;
        setNotice({ error: true, message: fullMessage, issues });
        return false;
      }
      setNotice({
        error: false,
        message: payload.command === 'verifyPolicyEvidence' || payload.command === 'rejectPolicyVersion'
          ? copy.customerReviewSaved
          : copy.dividendSaved,
      });
      if (payload.command === 'approvePolicyVersion' || payload.command === 'rejectPolicyVersion') {
        setCheckerReviewConfirmed(false);
        setRejectReason('');
      }
      router.refresh();
      return true;
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.approvalError });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function proposePolicyVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    const legalRegime = String(fd.get('legalRegime') ?? 'NIDHI_RULES_2014').trim();
    const artifactId = policyArtifacts[policyArtifacts.length - 1]?.evidenceId;
    const ok = await sendGovernanceCommand({
      command: 'proposePolicyVersion',
      versionCode: String(fd.get('versionCode') ?? '').trim(),
      legalEntityRef: String(fd.get('legalEntityRef') ?? '').trim(),
      legalRegime,
      ...(artifactId ? { evidenceArtifactId: artifactId } : {}),
      appliesFrom: String(fd.get('appliesFrom') ?? businessDate),
      appliesUntil: String(fd.get('appliesUntil') ?? ''),
      sourceRegister: reviewedSources.map((entry) => ({
        ruleId: entry.ruleId,
        url: entry.url,
        section: entry.section,
      })),
    });
    if (ok) {
      setPolicyArtifacts([]);
      setProposePolicyOpen(false);
    }
  }

  async function proposeInput(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    const artifactId = statutoryArtifacts[statutoryArtifacts.length - 1]?.evidenceId;
    const ok = await sendGovernanceCommand({
      command: 'proposeStatutoryInput',
      asOfDate: String(fd.get('asOfDate') ?? businessDate),
      effectiveFrom: String(fd.get('effectiveFrom') ?? businessDate),
      effectiveTo: String(fd.get('effectiveTo') ?? ''),
      paidUpEquityShareCapital: String(fd.get('paidUpEquityShareCapital') ?? ''),
      netOwnedFunds: String(fd.get('netOwnedFunds') ?? ''),
      eligibleUnencumberedReserve: String(fd.get('eligibleUnencumberedReserve') ?? ''),
      approvedReserveReferenceDate: String(fd.get('approvedReserveReferenceDate') ?? businessDate),
      npaGrossAmount: String(fd.get('npaGrossAmount') ?? ''),
      npaProvisionHeld: String(fd.get('npaProvisionHeld') ?? ''),
      ...(artifactId ? { evidenceArtifactId: artifactId } : {}),
      sourceDocumentRef: String(fd.get('sourceDocumentRef') ?? ''),
      caReviewerId: String(fd.get('caReviewerId') ?? ''),
    });
    if (ok) {
      setStatutoryArtifacts([]);
      setProposeStatutoryOpen(false);
    }
  }

  function policyStatusBadge(pv: PolicyVersionRow) {
    const label = pv.status === 'REVOKED'
      ? copy.policyStatusRevoked
      : pv.status === 'SCHEDULED'
        ? copy.policyStatusScheduled
        : pv.status === 'APPROVED'
          ? copy.policyApproved
          : pv.status === 'REJECTED'
            ? copy.policyRejectedStatus
            : pv.status === 'EXPIRED'
              ? copy.policyExpiredStatus
              : copy.policyPending;
    const badgeStatus = pv.status === 'EXPIRED' || pv.status === 'SCHEDULED'
      ? 'DRAFT'
      : pv.status === 'REVOKED'
        ? 'REJECTED'
        : pv.status;
    return <StatusBadge status={badgeStatus} label={label} size="sm" />;
  }

  function decisionStatusBadge(dec: PolicyDecisionRow) {
    const label = dec.status === 'ALLOW'
      ? copy.policyDecisionAllow
      : dec.status === 'DENY'
        ? copy.policyDecisionDeny
        : dec.status === 'EXPIRED'
          ? copy.policyDecisionExpired
          : copy.policyDecisionReview;
    const statusKey = dec.status === 'EXPIRED' ? 'DRAFT' : dec.status === 'REVIEW_REQUIRED' ? 'PENDING' : dec.status;
    return (
      <span className="nidhi-badge-pair">
        <StatusBadge status={statusKey} label={label} size="sm" />
        <StatusBadge
          status={dec.consumed ? 'APPROVED' : 'PENDING'}
          tone={dec.consumed ? 'info' : 'neutral'}
          label={dec.consumed ? copy.customerConsumedTag : copy.policyUnconsumedTag}
          size="sm"
        />
      </span>
    );
  }

  function correctiveActionForReason(code: string) {
    if (['AUTHORITATIVE_FINANCIAL_FACTS_REQUIRED', 'MISSING_SIGNED_CA_INPUTS', 'MISSING_RESERVE_REFERENCE_BALANCE', 'MISSING_APPROVED_WORKING_DAY', 'INVALID_APPROVED_WORKING_DAY', 'MISSING_RESERVE_REFERENCE_DATE', 'STALE_RESERVE_REFERENCE_SNAPSHOT', 'RULE_14_REFERENCE_DATE_MISMATCH', 'BELOW_MINIMUM_PAID_UP_EQUITY', 'BELOW_MINIMUM_NOF'].includes(code)) {
      return { kind: 'tab' as const, tab: 'statutory' as const, label: copy.customerStatutoryInputsTitle };
    }
    if (code === 'POLICY_VERSION_NOT_APPROVED') {
      return { kind: 'tab' as const, tab: 'policies' as const, label: copy.policyReview };
    }
    if (code === 'BELOW_200_MEMBER_THRESHOLD') {
      return { kind: 'link' as const, href: workspaceHref(NIDHI_CUSTOMER_MEMBERS_PATH), label: copy.members };
    }
    if (['DEPOSIT_CAP_EXCEEDED', 'RULE_14_RESERVE_SHORTFALL'].includes(code)) {
      return { kind: 'link' as const, href: workspaceHref(NIDHI_CUSTOMER_DEPOSITS_PATH), label: copy.deposits };
    }
    return null;
  }

  const headerKpis: MetricItem[] = [
    {
      id: 'status',
      label: copy.complianceStatus,
      value: data.snapshot
        ? (data.snapshot.overallStatus === 'COMPLIANT' ? copy.policyCompliantLabel : copy.policyReviewRequiredLabel)
        : copy.complianceSnapshot,
      icon: 'gavel',
      tone: data.snapshot ? (data.snapshot.overallStatus === 'COMPLIANT' ? 'success' : 'warning') : 'info',
      onClick: () => handleTabChange('overview'),
    },
    {
      id: 'policies',
      label: copy.complianceKpiPoliciesLabel,
      value: `${numbers.format(approvedPolicyCount)} / ${numbers.format(data.policyVersions.length)}`,
      icon: 'policy',
      tone: 'primary',
      onClick: () => handleTabChange('policies'),
    },
    {
      id: 'sources',
      label: copy.complianceKpiSourcesLabel,
      value: data.wp29
        ? `${numbers.format(data.wp29.sourceCompleteness.archivedCount)} / ${numbers.format(data.wp29.sourceCompleteness.totalCatalogued)}`
        : numbers.format(0),
      icon: 'menu_book',
      tone: 'info',
      onClick: () => handleTabChange('regulatoryLibrary'),
    },
    {
      id: 'reports',
      label: copy.complianceKpiReportsLabel,
      value: numbers.format(data.reportCatalogue.length),
      icon: 'description',
      tone: 'success',
      onClick: () => handleTabChange('reports'),
    },
  ];

  const policyColumns: DataColumn<PolicyVersionRow>[] = [
    {
      key: 'versionCode',
      label: copy.opsPolicyVersion,
      sortValue: (pv) => pv.versionCode,
      render: (pv) => (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setCheckerReviewConfirmed(false);
            setRejectReason('');
            setSelectedPolicyId(pv.id);
          }}
        >
          <strong>{pv.versionCode}</strong>
        </button>
      ),
    },
    {
      key: 'legalEntityRef',
      label: copy.customerLegalEntityRefLabel,
      sortValue: (pv) => pv.legalEntityRef,
      render: (pv) => (
        <div>
          <div>{pv.legalEntityRef}</div>
          <div className="workspace-cell-secondary">{pv.legalRegime}</div>
        </div>
      ),
    },
    {
      key: 'effective',
      label: copy.opsValueDate,
      sortValue: (pv) => pv.appliesFrom,
      render: (pv) => `${pv.appliesFrom} – ${pv.appliesUntil}`,
    },
    {
      key: 'maker',
      label: copy.policyProposedByLabel,
      sortValue: (pv) => pv.maker ?? '',
      render: (pv) => pv.maker ?? pv.makerId,
    },
    {
      key: 'status',
      label: copy.statusLabel,
      sortValue: (pv) => pv.status,
      render: (pv) => policyStatusBadge(pv),
    },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (pv) => (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            setCheckerReviewConfirmed(false);
            setRejectReason('');
            setSelectedPolicyId(pv.id);
          }}
        >
          {copy.policyInspectBtn}
        </button>
      ),
    },
  ];

  const decisionColumns: DataColumn<PolicyDecisionRow>[] = [
    {
      key: 'command',
      label: copy.customerRequestTypeLabel,
      sortValue: (d) => commandLabel(d.command),
      render: (d) => commandLabel(d.command),
    },
    {
      key: 'subject',
      label: copy.customerSubjectRefLabel,
      sortValue: (d) => d.subjectLabel,
      render: (d) => (
        <div>
          {d.subjectLabel === d.subjectRef ? copy.customerNone : d.subjectLabel}
        </div>
      ),
    },
    {
      key: 'status',
      label: copy.statusLabel,
      sortValue: (d) => d.status,
      render: (d) => decisionStatusBadge(d),
    },
    {
      key: 'policyVersionCode',
      label: copy.opsPolicyVersion,
      sortValue: (d) => d.policyVersionCode ?? '',
      render: (d) => d.policyVersionCode ?? copy.customerNone,
    },
    {
      key: 'evaluatedAt',
      label: copy.opsValueDate,
      sortValue: (d) => d.evaluatedAt,
      render: (d) => d.evaluatedAt.slice(0, 10),
    },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (d) => (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setSelectedDecisionId(d.id)}
        >
          {copy.policyInspectBtn}
        </button>
      ),
    },
  ];

  const evidenceColumns: DataColumn<PolicyEvidenceRow>[] = [
    {
      key: 'evidenceRef',
      label: copy.customerEvidenceDocumentRef,
      sortValue: (e) => e.evidenceRef,
      render: (e) => <strong>{e.evidenceRef}</strong>,
    },
    {
      key: 'maker',
      label: copy.customerRequestedByLabel,
      sortValue: (e) => e.maker ?? '',
      render: (e) => e.maker ?? copy.customerNone,
    },
    {
      key: 'targetKind',
      label: copy.customerCommandLabel,
      sortValue: (e) => e.targetKind,
      render: (e) => e.targetKind,
    },
    {
      key: 'status',
      label: copy.statusLabel,
      sortValue: (e) => e.status,
      render: (e) => (
        <StatusBadge
          status={e.status}
          label={e.status === 'VERIFIED' ? copy.customerEvidenceVerified : e.status === 'REJECTED' ? copy.customerReviewRejected : copy.customerReviewPending}
          size="sm"
        />
      ),
    },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (item) => (
        <ActionButton
          variant="secondary"
          size="sm"
          icon="fact_check"
          onClick={() => setSelectedEvidenceId(item.id)}
        >
          {copy.complianceEvidenceInspectBtn}
        </ActionButton>
      ),
    },
  ];

  const reportColumns: DataColumn<ReportCatalogueRow>[] = [
    {
      key: 'code',
      label: copy.reportCode,
      sortValue: (rep) => reportTitleMap[rep.code] ?? rep.code,
      render: (rep) => (
        <div>
          <strong>{reportTitleMap[rep.code] ?? rep.code}</strong>
          <div className="nidhi-report-code-sub">{rep.code}</div>
          {rep.currentOnly && <div className="workspace-cell-secondary">{copy.customerReportCurrentRegister}</div>}
        </div>
      ),
    },
    {
      key: 'basis',
      label: copy.reportBasis,
      sortValue: (rep) => rep.basis,
      render: (rep) => (
        <StatusBadge
          status="INFO"
          tone={rep.basis === 'cash' ? 'info' : 'neutral'}
          icon={rep.basis === 'cash' ? 'payments' : 'account_balance'}
          label={rep.basis === 'cash' ? copy.reportBasisCash : copy.reportBasisAccrual}
          size="sm"
        />
      ),
    },
    {
      key: 'scope',
      label: copy.reportScope,
      sortValue: (rep) => rep.scope,
      render: (rep) => (
        <StatusBadge
          status="INFO"
          tone={rep.scope === 'company_authorized' ? 'primary' : 'neutral'}
          icon={rep.scope === 'company_authorized' ? 'domain' : 'store'}
          label={rep.scope === 'company_authorized' ? copy.reportScopeCompany : copy.reportScopeBranch}
          size="sm"
        />
      ),
    },
    {
      key: 'signoff',
      label: copy.reportSignoff,
      sortValue: (rep) => (rep.requiresCaCsSignoff ? 1 : 0),
      render: (rep) => (
        <StatusBadge
          status={rep.requiresCaCsSignoff ? 'PENDING' : 'NONE'}
          tone={rep.requiresCaCsSignoff ? 'warning' : 'neutral'}
          label={rep.requiresCaCsSignoff ? copy.policySignoffRequired : copy.policySignoffNotRequired}
          size="sm"
        />
      ),
    },
    {
      key: 'actions',
      label: copy.customerActionsLabel,
      render: (rep) => {
        if (!rep.canDownload) {
          return <span className="workspace-cell-secondary">{copy.customerReportAccessRequired}</span>;
        }
        if (rep.currentOnly && reportAsOf && reportAsOf !== businessDate) {
          return <span className="workspace-cell-secondary">{copy.customerReportCurrentRegister}</span>;
        }
        const params = new URLSearchParams({
          report: rep.code,
          asOf: reportAsOf || businessDate,
          branchId: activeBranchId,
        });
        const pdfParams = new URLSearchParams({
          report: rep.code,
          asOf: reportAsOf || businessDate,
          branchId: activeBranchId,
          format: 'pdf',
        });
        return (
          <div className="workspace-row-actions">
            <a
              className="btn btn-primary btn-sm"
              href={`${NIDHI_CUSTOMER_GOVERNANCE_API_PATH}?${pdfParams}`}
            >
              <span className="material-icons-outlined nidhi-icon--sm" aria-hidden="true">picture_as_pdf</span>
              <span>{copy.customerDownloadPdfBtn}</span>
            </a>
            <a
              className="btn btn-secondary btn-sm"
              href={`${NIDHI_CUSTOMER_GOVERNANCE_API_PATH}?${params}`}
            >
              <span className="material-icons-outlined nidhi-icon--sm" aria-hidden="true">download</span>
              <span>{copy.customerDownloadCsvBtn}</span>
            </a>
          </div>
        );
      },
    },
  ];

  const policyExportUrl = `${NIDHI_CUSTOMER_GOVERNANCE_API_PATH}?${new URLSearchParams({
    report: 'POLICY_VERSIONS_REGISTER',
    asOf: businessDate,
    branchId: activeBranchId,
  })}`;
  const policyPdfUrl = `${policyExportUrl}&format=pdf`;
  const decisionExportUrl = `${NIDHI_CUSTOMER_GOVERNANCE_API_PATH}?${new URLSearchParams({
    report: 'POLICY_DECISIONS_REGISTER',
    asOf: businessDate,
    branchId: activeBranchId,
  })}`;
  const decisionPdfUrl = `${decisionExportUrl}&format=pdf`;

  const snapshotMissingCa = Boolean(data.snapshot?.reviewReasons.includes('MISSING_SIGNED_CA_INPUTS'));
  const snapshotMissingReserve = Boolean(data.snapshot?.reviewReasons.includes('MISSING_RESERVE_REFERENCE_BALANCE'));

  const snapshotMetrics: MetricItem[] = data.snapshot
    ? [
        {
          id: 'refDate',
          label: copy.rule14ReferenceDate,
          value: data.snapshot.expectedRule14ReferenceDate,
          icon: 'event',
          tone: 'primary',
        },
        {
          id: 'depositCap',
          label: copy.depositCap,
          value: snapshotMissingCa ? copy.wp29NotCalculatedMissingInputs : data.snapshot.metrics.depositCap,
          icon: 'account_balance',
          tone: snapshotMissingCa ? 'warning' : 'success',
        },
        {
          id: 'requiredReserve',
          label: copy.requiredReserve,
          value: snapshotMissingReserve ? copy.wp29NotCalculatedMissingInputs : data.snapshot.metrics.requiredRule14Reserve,
          icon: 'savings',
          tone: snapshotMissingReserve ? 'warning' : 'info',
        },
        {
          id: 'members',
          label: copy.members,
          value: numbers.format(data.snapshot.metrics.memberCount),
          icon: 'groups',
          tone: 'primary',
        },
      ]
    : [];

  return (
    <div className="workspace-stack">
      <PageHeader
        as="h1"
        variant="banner"
        size="sm"
        leading={<DashboardIllustration variant="vault-shield" size="sm" />}
        title={copy.customerNavCompliance}
        subtitle={`${companyName} · ${activeBranchName} · ${copy.forecastAsOf}: ${businessDate}`}
        scope={data.snapshot ? (
          <StatusBadge
            status={data.snapshot.overallStatus === 'COMPLIANT' ? 'APPROVED' : 'PENDING'}
            label={data.snapshot.overallStatus === 'COMPLIANT' ? copy.policyCompliantLabel : copy.policyReviewRequiredLabel}
          />
        ) : undefined}
        actions={(
          <div className="nidhi-row-gap-sm">
            {returnTo && returnTo.startsWith('/nidhi/app/') && (
              <ActionLink href={returnTo} variant="outline-pill" size="sm" icon="arrow_back">
                {copy.backToSetupBtn}
              </ActionLink>
            )}
            <ActionLink href={workspaceHref(NIDHI_CUSTOMER_COMPANY_SETUP_PATH)} variant="outline-pill" size="sm" icon="verified_user">
              {copy.ph1NavCompanySetup}
            </ActionLink>
            {reportUrl && (
              <a className="btn btn-primary btn-sm" href={reportUrl}>
                <span className="material-icons-outlined nidhi-icon--sm" aria-hidden="true">download</span>
                <span>{copy.customerDownloadComplianceReport}</span>
              </a>
            )}
          </div>
        )}
      />

      <MetricStrip items={headerKpis} ariaLabel={copy.customerNavCompliance} variant="wave-compact" size="sm" />

      {notice && (
        <div className="workspace-stack">
          <InlineNotice
            tone={notice.error ? 'danger' : 'success'}
            message={notice.message}
            onDismiss={() => setNotice(undefined)}
            dismissLabel={copy.customerCloseBtn}
          />
          {notice.error && notice.issues && notice.issues.length > 0 && (
            <div role="alert" className="nidhi-issue-box">
              <strong className="nidhi-issue-box__title">{copy.howToFixTitle}</strong>
              <ul className="nidhi-issue-box__list">
                {notice.issues.map((issue, idx) => (
                  <li key={`${issue.field}-${idx}`}>
                    <code>{issue.field}</code>: {issue.howToFix}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <SectionTabs
        ariaLabel={copy.customerNavCompliance}
        activeTab={activeTab}
        onChange={handleTabChange}
        tabs={[
          { id: 'overview', label: copy.complianceSnapshot, icon: 'gavel' },
          { id: 'certificationGuide', label: copy.certGuideTabLabel, icon: 'assignment_turned_in' },
          { id: 'regulatoryLibrary', label: copy.wp29TabLibrary, count: data.wp29?.sourceInventory.length, icon: 'menu_book' },
          { id: 'applicability', label: copy.wp29TabApplicability, icon: 'business' },
          { id: 'policyCompare', label: copy.wp29TabCompare, icon: 'compare_arrows' },
          { id: 'policies', label: copy.policyReview, count: data.policyVersions.length, icon: 'policy' },
          { id: 'statutoryOverrides', label: copy.govTabStatutoryOverrides, icon: 'gavel' },
          { id: 'operationalPolicies', label: copy.govTabOperationalPolicies, icon: 'tune' },
          { id: 'evidence', label: copy.customerEvidenceQueue, count: data.policyEvidence.length, icon: 'fact_check' },
          { id: 'statutory', label: copy.customerStatutoryInputsTitle, count: data.statutoryInputs.length, icon: 'assignment' },
          { id: 'provenance', label: copy.wp29TabProvenance, count: data.wp29?.provenanceAnnotations.length ?? 0, icon: 'history_edu' },
          { id: 'reports', label: copy.reportCatalogue, count: data.reportCatalogue.length, icon: 'description' },
          { id: 'governanceOps', label: copy.nidhiGovernanceOpsTab, icon: 'admin_panel_settings' },
        ]}
      />

      {activeTab === 'overview' && (
        <div role="tabpanel" id="panel-overview" aria-labelledby="tab-overview" className="workspace-stack">
          <PanelCard
            id="customer-compliance-snapshot-title"
            title={copy.complianceSnapshot}
            icon="gavel"
            variant="summary-cap"
            headerAction={data.snapshot ? (
              <StatusBadge
                status={data.snapshot.overallStatus === 'COMPLIANT' ? 'APPROVED' : 'PENDING'}
                label={data.snapshot.overallStatus === 'COMPLIANT' ? copy.policyCompliantLabel : copy.policyReviewRequiredLabel}
              />
            ) : undefined}
          >
            <div className="workspace-stack">
              {canReadEntityReport && (
                <form method="get" action={NIDHI_CUSTOMER_COMPLIANCE_PATH} className="nidhi-compliance-asof-bar">
                  <input type="hidden" name="branch" value={activeBranchId} />
                  <input type="hidden" name="lang" value={language} />
                  <input type="hidden" name="theme" value={themeKey} />
                  <label className="workspace-field nidhi-compliance-asof-bar__field">
                    <span>{copy.forecastAsOf}</span>
                    <input type="date" name="asOf" className="form-control" defaultValue={asOf ?? businessDate} max={businessDate} required />
                  </label>
                  <div className="nidhi-compliance-asof-bar__actions">
                    <button className="btn btn-primary btn-sm" type="submit">{copy.customerLoadComplianceReport}</button>
                    {reportUrl && <a className="btn btn-secondary btn-sm" href={reportUrl}>{copy.customerDownloadComplianceReport}</a>}
                  </div>
                  {!asOf && <p role="alert" className="nidhi-text-danger">{copy.customerInvalidReportDate}</p>}
                </form>
              )}

              {data.snapshot ? (
                <div className="workspace-stack">
                  {(data.snapshot.reviewReasons.includes('MISSING_SIGNED_CA_INPUTS') ||
                    data.snapshot.reviewReasons.includes('AUTHORITATIVE_FINANCIAL_FACTS_REQUIRED')) && (
                    <InlineNotice tone="warning" message={copy.wp28CaCsUnavailableNotice} />
                  )}

                  <MetricStrip items={snapshotMetrics} ariaLabel={copy.complianceSnapshot} variant="wave-compact" size="md" />

                  <PanelCard
                    title={copy.complianceMetricsDetailTitle}
                    icon="account_balance"
                    variant="outlined"
                    size="sm"
                  >
                    <dl className="nidhi-kv-grid">
                      <div className="nidhi-kv-item">
                        <dt>{copy.customerPaidUpEquityLabel}</dt>
                        <dd>{snapshotMissingCa ? copy.wp29NotCalculatedMissingInputs : data.snapshot.metrics.paidUpEquityShareCapital}</dd>
                      </div>
                      <div className="nidhi-kv-item">
                        <dt>{copy.customerNofLabel}</dt>
                        <dd>{snapshotMissingCa ? copy.wp29NotCalculatedMissingInputs : data.snapshot.metrics.netOwnedFunds}</dd>
                      </div>
                      <div className="nidhi-kv-item">
                        <dt>{copy.complianceDepositsOutstandingLabel}</dt>
                        <dd>{data.snapshot.metrics.currentDepositsOutstanding}</dd>
                      </div>
                      <div className="nidhi-kv-item">
                        <dt>{copy.customerReserveHeldLabel}</dt>
                        <dd>{snapshotMissingReserve ? copy.wp29NotCalculatedMissingInputs : data.snapshot.metrics.eligibleUnencumberedReserve}</dd>
                      </div>
                      <div className="nidhi-kv-item">
                        <dt>{copy.complianceReserveShortfallLabel}</dt>
                        <dd>{snapshotMissingReserve ? copy.wp29NotCalculatedMissingInputs : data.snapshot.metrics.reserveShortfall}</dd>
                      </div>
                      <div className="nidhi-kv-item">
                        <dt>{copy.customerNpaGrossLabel}</dt>
                        <dd>{data.snapshot.metrics.npaGrossAmount}</dd>
                      </div>
                      <div className="nidhi-kv-item">
                        <dt>{copy.customerNpaProvisionLabel}</dt>
                        <dd>{data.snapshot.metrics.npaProvisionHeld}</dd>
                      </div>
                    </dl>
                  </PanelCard>

                  {data.snapshot.reviewReasons.length > 0 && (
                    <div className="workspace-stack" aria-label={copy.reviewReasons}>
                      <h3 className="nidhi-subhead">{copy.reviewReasons}</h3>
                      {data.snapshot.reviewReasons.map((code) => {
                        const explanation = (copy.policyReviewReasonLabels as Record<string, string>)[code] ?? code;
                        const action = correctiveActionForReason(code);
                        return (
                          <InlineNotice
                            key={code}
                            tone="warning"
                            message={explanation}
                            action={action ? (
                              action.kind === 'tab' ? (
                                <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleTabChange(action.tab)}>
                                  {copy.policyCorrectiveActionLabel}: {action.label}
                                </button>
                              ) : (
                                <Link className="btn btn-secondary btn-sm" href={action.href}>
                                  {copy.policyCorrectiveActionLabel}: {action.label}
                                </Link>
                              )
                            ) : undefined}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="workspace-stack">
                  <InlineNotice tone="info" message={copy.complianceCheckerRequired} />
                  <h3 className="nidhi-subhead">{copy.complianceQuickNavTitle}</h3>
                  <div className="nidhi-compliance-quick-grid">
                    {[
                      { tab: 'regulatoryLibrary' as const, icon: 'menu_book', title: copy.wp29TabLibrary, meta: `${data.wp29?.sourceInventory.length ?? 0}` },
                      { tab: 'policies' as const, icon: 'policy', title: copy.policyReview, meta: `${data.policyVersions.length}` },
                      { tab: 'evidence' as const, icon: 'fact_check', title: copy.customerEvidenceQueue, meta: `${data.policyEvidence.length}` },
                      { tab: 'reports' as const, icon: 'description', title: copy.reportCatalogue, meta: `${data.reportCatalogue.length}` },
                    ].map((card) => (
                      <button
                        key={card.tab}
                        type="button"
                        className="nidhi-compliance-quick-card"
                        onClick={() => handleTabChange(card.tab)}
                      >
                        <span className="nidhi-compliance-quick-card__icon" aria-hidden="true">
                          <span className="material-icons-outlined">{card.icon}</span>
                        </span>
                        <span className="nidhi-compliance-quick-card__body">
                          <span className="nidhi-compliance-quick-card__title">{card.title}</span>
                          <span className="nidhi-compliance-quick-card__meta">{card.meta}</span>
                        </span>
                        <span className="material-icons-outlined nidhi-compliance-quick-card__arrow" aria-hidden="true">chevron_right</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </PanelCard>
        </div>
      )}

      {activeTab === 'policies' && (
        <div role="tabpanel" id="panel-policies" aria-labelledby="tab-policies" className="workspace-stack">
          <PanelCard
            id="customer-policy-versions-title"
            title={copy.policyReview}
            icon="policy"
            variant="elevated"
            headerAction={(
              <div className="nidhi-compliance-inline-actions">
                {reviewerRole && (
                  <>
                    <a className="btn btn-primary btn-sm" href={policyPdfUrl}>
                      <span className="material-icons-outlined nidhi-icon--sm" aria-hidden="true">picture_as_pdf</span>
                      <span>{copy.customerDownloadPdfBtn}</span>
                    </a>
                    <a className="btn btn-secondary btn-sm" href={policyExportUrl}>
                      <span className="material-icons-outlined nidhi-icon--sm" aria-hidden="true">download</span>
                      <span>{copy.policyExportCsvBtn}</span>
                    </a>
                  </>
                )}
                {reviewerRole === 'maker' && (
                  <ActionButton
                    variant="primary-pill"
                    size="sm"
                    icon="add"
                    disabled={busy || !ready}
                    onClick={() => setProposePolicyOpen(true)}
                  >
                    {copy.customerProposePolicyVersionBtn}
                  </ActionButton>
                )}
              </div>
            )}
          >
            <DataTable
              copy={copy}
              rows={filteredPolicies}
              columns={policyColumns}
              rowKey={(pv) => pv.id}
              caption={copy.policyReview}
              pageSize={10}
              emptyTitle={copy.noPolicyVersions}
              toolbar={(
                <FilterBar
                  copy={copy}
                  search={policySearch}
                  onSearchChange={setPolicySearch}
                  searchPlaceholder={copy.policySearchPlaceholder}
                  activeFilterCount={(policySearch ? 1 : 0) + (policyStatusFilter !== 'ALL' ? 1 : 0)}
                  onClear={() => {
                    setPolicySearch('');
                    setPolicyStatusFilter('ALL');
                  }}
                  selects={[
                    {
                      id: 'policy-status-filter',
                      label: copy.statusLabel,
                      value: policyStatusFilter,
                      onChange: setPolicyStatusFilter,
                      options: [
                        { value: 'ALL', label: copy.policyAllStatuses },
                        { value: 'PENDING', label: copy.policyPending },
                        { value: 'APPROVED', label: copy.policyApproved },
                        { value: 'EXPIRED', label: copy.policyExpiredStatus },
                        { value: 'REJECTED', label: copy.policyRejectedStatus },
                      ],
                    },
                  ]}
                />
              )}
            />
          </PanelCard>

          <PanelCard
            id="customer-policy-decisions-title"
            title={copy.customerPolicyDecisionsTitle}
            icon="gavel"
            variant="elevated"
            headerAction={reviewerRole ? (
              <div className="workspace-row-actions">
                <a className="btn btn-primary btn-sm" href={decisionPdfUrl}>
                  <span className="material-icons-outlined nidhi-icon--sm" aria-hidden="true">picture_as_pdf</span>
                  <span>{copy.customerDownloadPdfBtn}</span>
                </a>
                <a className="btn btn-secondary btn-sm" href={decisionExportUrl}>
                  <span className="material-icons-outlined nidhi-icon--sm" aria-hidden="true">download</span>
                  <span>{copy.policyExportCsvBtn}</span>
                </a>
              </div>
            ) : undefined}
          >
            <DataTable
              copy={copy}
              rows={filteredDecisions}
              columns={decisionColumns}
              rowKey={(dec) => dec.id}
              caption={copy.customerPolicyDecisionsTitle}
              pageSize={10}
              emptyTitle={copy.customerNoPolicyDecisions}
              toolbar={(
                <FilterBar
                  copy={copy}
                  search={decisionSearch}
                  onSearchChange={setDecisionSearch}
                  searchPlaceholder={copy.decisionSearchPlaceholder}
                  activeFilterCount={
                    (decisionSearch ? 1 : 0) +
                    (decisionStatusFilter !== 'ALL' ? 1 : 0) +
                    (decisionCommandFilter !== 'ALL' ? 1 : 0) +
                    (decisionConsumedFilter !== 'ALL' ? 1 : 0)
                  }
                  onClear={() => {
                    setDecisionSearch('');
                    setDecisionStatusFilter('ALL');
                    setDecisionCommandFilter('ALL');
                    setDecisionConsumedFilter('ALL');
                  }}
                  selects={[
                    {
                      id: 'decision-status-filter',
                      label: copy.statusLabel,
                      value: decisionStatusFilter,
                      onChange: setDecisionStatusFilter,
                      options: [
                        { value: 'ALL', label: copy.policyAllStatuses },
                        { value: 'ALLOW', label: copy.policyDecisionAllow },
                        { value: 'DENY', label: copy.policyDecisionDeny },
                        { value: 'REVIEW_REQUIRED', label: copy.policyDecisionReview },
                        { value: 'EXPIRED', label: copy.policyDecisionExpired },
                      ],
                    },
                    {
                      id: 'decision-command-filter',
                      label: copy.customerRequestTypeLabel,
                      value: decisionCommandFilter,
                      onChange: setDecisionCommandFilter,
                      options: [
                        { value: 'ALL', label: copy.policyAllCommands },
                        ...decisionCommands.map((cmd) => ({ value: cmd, label: commandLabel(cmd) })),
                      ],
                    },
                    {
                      id: 'decision-consumed-filter',
                      label: copy.customerConsumedTag,
                      value: decisionConsumedFilter,
                      onChange: setDecisionConsumedFilter,
                      options: [
                        { value: 'ALL', label: copy.policyConsumptionFilterAll },
                        { value: 'CONSUMED', label: copy.customerConsumedTag },
                        { value: 'UNCONSUMED', label: copy.policyUnconsumedTag },
                      ],
                    },
                  ]}
                />
              )}
            />
          </PanelCard>
        </div>
      )}

      {activeTab === 'evidence' && (
        <div role="tabpanel" id="panel-evidence" aria-labelledby="tab-evidence">
          <PanelCard
            id="customer-policy-evidence-title"
            title={copy.customerEvidenceQueue}
            icon="fact_check"
            variant="elevated"
          >
            {!reviewerRole ? (
              <InlineNotice tone="info" message={copy.policyEvidenceReviewerOnly} />
            ) : (
              <DataTable
                copy={copy}
                rows={filteredEvidence}
                columns={evidenceColumns}
                rowKey={(item) => item.id}
                caption={copy.customerEvidenceQueue}
                pageSize={10}
                emptyTitle={copy.customerNoPolicyDecisions}
                toolbar={(
                  <FilterBar
                    copy={copy}
                    search={evidenceSearch}
                    onSearchChange={setEvidenceSearch}
                    searchPlaceholder={copy.complianceEvidenceSearchPlaceholder}
                    activeFilterCount={(evidenceSearch ? 1 : 0) + (evidenceStatusFilter !== 'ALL' ? 1 : 0)}
                    onClear={() => {
                      setEvidenceSearch('');
                      setEvidenceStatusFilter('ALL');
                    }}
                    selects={[
                      {
                        id: 'evidence-status-filter',
                        label: copy.statusLabel,
                        value: evidenceStatusFilter,
                        onChange: setEvidenceStatusFilter,
                        options: [
                          { value: 'ALL', label: copy.policyAllStatuses },
                          { value: 'PENDING', label: copy.customerReviewPending },
                          { value: 'VERIFIED', label: copy.customerEvidenceVerified },
                          { value: 'REJECTED', label: copy.customerReviewRejected },
                        ],
                      },
                    ]}
                  />
                )}
              />
            )}
          </PanelCard>
        </div>
      )}

      {activeTab === 'statutory' && (
        <div role="tabpanel" id="panel-statutory" aria-labelledby="tab-statutory" className="workspace-stack">
          <PanelCard
            id="customer-statutory-inputs-title"
            title={copy.customerStatutoryInputsTitle}
            icon="assignment"
            variant="elevated"
            headerAction={(
              <div className="nidhi-compliance-inline-actions">
                <Link
                  href={`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?branch=${encodeURIComponent(activeBranchId)}&section=financials`}
                  className="btn btn-secondary btn-sm"
                >
                  {copy.ph1NavCompanySetup}
                </Link>
                {reviewerRole === 'maker' && (
                  <ActionButton
                    variant="primary-pill"
                    size="sm"
                    icon="add"
                    disabled={busy || !ready}
                    onClick={() => setProposeStatutoryOpen(true)}
                  >
                    {copy.customerProposeInputTitle}
                  </ActionButton>
                )}
              </div>
            )}
          >
            {reviewerRole !== 'maker' && (
              <div className="ph1-form-gap-bottom">
                <InlineNotice tone="info" message={copy.customerMakerRequiredNote} />
              </div>
            )}
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    <th>{copy.opsValueDate}</th>
                    <th>{copy.customerSourceDocRefLabel}</th>
                    <th>{copy.customerNofLabel}</th>
                    <th>{copy.customerNpaGrossLabel}</th>
                    <th>{copy.statusLabel}</th>
                    {reviewerRole === 'checker' && <th>{copy.customerActionsLabel}</th>}
                  </tr>
                </thead>
                <tbody>
                  {data.statutoryInputs.length === 0 ? (
                    <tr><td colSpan={reviewerRole === 'checker' ? 6 : 5}>{copy.customerNoStatutoryInputs}</td></tr>
                  ) : data.statutoryInputs.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <div>{displayFormat.calendarValue(item.asOfDate)}</div>
                        <div className="workspace-cell-secondary">
                          {item.makerUnknown ? copy.wp28UnknownLegacyActor : (item.makerName ?? copy.customerNone)}
                        </div>
                      </td>
                      <td>{item.sourceDocumentRef}</td>
                      <td>{item.netOwnedFunds}</td>
                      <td>{item.npaGrossAmount}</td>
                      <td>
                        <StatusBadge
                          status={item.approved ? 'APPROVED' : 'PENDING'}
                          label={item.approved ? copy.policyApproved : copy.policyPending}
                          size="sm"
                        />
                        {item.approved && (
                          <div className="workspace-cell-secondary">
                            {item.checkerUnknown ? copy.wp28UnknownLegacyActor : (item.checkerName ?? '')}
                          </div>
                        )}
                      </td>
                      {reviewerRole === 'checker' && (
                        <td>
                          {!item.approved ? (
                            <details>
                              <summary className="nidhi-details-summary">{copy.customerReviewEvidence}</summary>
                              <div className="nidhi-inline-review__panel">
                                <dl className="nidhi-modal-kv-grid">
                                  <div><dt>{copy.customerPeriodFromLabel}</dt><dd>{item.effectiveFrom}</dd></div>
                                  <div><dt>{copy.customerPeriodToLabel}</dt><dd>{item.effectiveTo}</dd></div>
                                  <div><dt>{copy.customerPaidUpEquityLabel}</dt><dd>{item.paidUpEquityShareCapital}</dd></div>
                                  <div><dt>{copy.customerReserveHeldLabel}</dt><dd>{item.eligibleUnencumberedReserve}</dd></div>
                                  <div><dt>{copy.rule14ReferenceDate}</dt><dd>{item.approvedReserveReferenceDate}</dd></div>
                                  <div><dt>{copy.customerNpaProvisionLabel}</dt><dd>{item.npaProvisionHeld}</dd></div>
                                  <div><dt>{copy.customerCaReviewerLabel}</dt><dd>{item.caReviewerId}</dd></div>
                                  {item.csReviewerId && <div><dt>{copy.customerCsReviewerLabel}</dt><dd>{item.csReviewerId}</dd></div>}
                                </dl>
                                <div>
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    disabled={busy || !ready}
                                    onClick={() => {
                                      void sendGovernanceCommand({
                                        command: 'approveStatutoryInput',
                                        statutoryInputId: item.id,
                                      });
                                    }}
                                  >
                                    {copy.customerApproveInputBtn}
                                  </button>
                                </div>
                              </div>
                            </details>
                          ) : copy.customerNone}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </PanelCard>
        </div>
      )}

      {activeTab === 'reports' && (
        <div role="tabpanel" id="panel-reports" aria-labelledby="tab-reports" className="workspace-stack">
          <PanelCard
            id="customer-report-catalogue-title"
            title={copy.reportCatalogue}
            icon="description"
            variant="summary-cap"
            headerAction={(
              <label className="nidhi-compliance-asof-inline">
                <span className="nidhi-compliance-asof-inline__label">{copy.forecastAsOf}</span>
                <input
                  type="date"
                  className="form-control nidhi-compliance-asof-inline__input"
                  value={reportAsOf}
                  max={businessDate}
                  onChange={(e) => setReportAsOf(e.target.value)}
                />
              </label>
            )}
          >
            <div className="workspace-stack">
              <div className="nidhi-p4-filter-pills" role="group" aria-label={copy.reportCatalogue}>
                {['ALL', 'MEMBERS_AND_SHARES', 'DEPOSITS', 'SECURED_LOANS', 'OPERATIONS_AND_TELLER', 'STATUTORY_AND_GL'].map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`nidhi-p4-filter-pill${reportCategory === cat ? ' is-active' : ''}`}
                    onClick={() => setReportCategory(cat)}
                  >
                    <span>{reportCategoryLabels[cat] ?? cat}</span>
                    <span> ({reportCategoryCounts[cat] ?? 0})</span>
                  </button>
                ))}
              </div>

              <DataTable
                copy={copy}
                rows={filteredReports}
                columns={reportColumns}
                rowKey={(rep) => rep.code}
                caption={copy.reportCatalogue}
                pageSize={15}
                emptyTitle={copy.uiNoRecords}
                toolbar={(
                  <FilterBar
                    copy={copy}
                    search={reportSearch}
                    onSearchChange={setReportSearch}
                    searchPlaceholder={copy.reportSearchPlaceholder}
                    activeFilterCount={(reportSearch ? 1 : 0) + (reportCategory !== 'ALL' ? 1 : 0)}
                    onClear={() => {
                      setReportSearch('');
                      setReportCategory('ALL');
                    }}
                    selects={[]}
                  />
                )}
              />
            </div>
          </PanelCard>

          <CustomerRecoveryReportsPanel
            copy={copy}
            reviewerRole={reviewerRole}
            ready={ready}
            businessDate={businessDate}
            activeBranchId={activeBranchId}
            recoveryAndExports={data.recoveryAndExports}
            sendGovernanceCommand={async (payload) => {
              await sendGovernanceCommand(payload);
            }}
          />
        </div>
      )}

      {activeTab === 'certificationGuide' && (
        <div role="tabpanel" id="panel-certificationGuide" aria-labelledby="tab-certificationGuide">
          <LegalCertificationGuidePanel
            copy={copy}
            sourceCompleteness={data.wp29?.sourceCompleteness}
            bundles={data.wp29?.bundles ?? []}
            clauseRevisions={data.wp29?.clauseRevisions ?? []}
            applicabilityProfiles={data.wp29?.applicabilityProfiles ?? []}
            policyVersions={data.policyVersions}
            statutoryInputs={data.statutoryInputs}
            staffHref={workspaceHref(NIDHI_CUSTOMER_STAFF_PATH)}
            companySetupHref={workspaceHref(NIDHI_CUSTOMER_COMPANY_SETUP_PATH)}
            depositsHref={workspaceHref(NIDHI_CUSTOMER_DEPOSITS_PATH)}
            lendingHref={workspaceHref(NIDHI_CUSTOMER_LENDING_PATH)}
            onSwitchTab={(tab) => handleTabChange(tab)}
          />
        </div>
      )}

      {activeTab === 'regulatoryLibrary' && data.wp29 && (
        <div role="tabpanel" id="panel-regulatoryLibrary" aria-labelledby="tab-regulatoryLibrary">
          <RegulatoryLibraryPanel
            copy={copy}
            activeBranchId={activeBranchId}
            reviewerRole={reviewerRole}
            completeness={data.wp29.sourceCompleteness}
            inventory={data.wp29.sourceInventory}
            artifacts={data.wp29.sourceArtifacts}
            onMutated={() => router.refresh()}
          />
        </div>
      )}

      {activeTab === 'applicability' && data.wp29 && (
        <div role="tabpanel" id="panel-applicability" aria-labelledby="tab-applicability">
          <CompanyApplicabilityPanel
            copy={copy}
            activeBranchId={activeBranchId}
            reviewerRole={reviewerRole}
            profiles={data.wp29.applicabilityProfiles}
            onMutated={() => router.refresh()}
          />
        </div>
      )}

      {activeTab === 'policyCompare' && (
        <div role="tabpanel" id="panel-policyCompare" aria-labelledby="tab-policyCompare">
          <PolicyComparisonPanel
            copy={copy}
            activeBranchId={activeBranchId}
            policies={data.policyVersions}
          />
        </div>
      )}

      {activeTab === 'provenance' && data.wp29 && (
        <div role="tabpanel" id="panel-provenance" aria-labelledby="tab-provenance">
          <HistoricalProvenanceBanner
            copy={copy}
            activeBranchId={activeBranchId}
            reviewerRole={reviewerRole}
            annotations={data.wp29.provenanceAnnotations}
            onMutated={() => router.refresh()}
          />
        </div>
      )}

      {activeTab === 'statutoryOverrides' && (
        <div role="tabpanel" id="panel-statutoryOverrides" aria-labelledby="tab-statutoryOverrides">
          <StatutoryOverridePanel
            copy={copy}
            activeBranchId={activeBranchId}
            businessDate={businessDate}
          />
        </div>
      )}

      {activeTab === 'operationalPolicies' && (
        <div role="tabpanel" id="panel-operationalPolicies" aria-labelledby="tab-operationalPolicies">
          <OperationalPolicyPanel
            copy={copy}
            activeBranchId={activeBranchId}
          />
        </div>
      )}

      {activeTab === 'governanceOps' && data.governanceOps && (
        <div role="tabpanel" id="panel-governanceOps" aria-labelledby="tab-governanceOps">
          <CustomerGovernanceOpsPanel
            copy={copy}
            reviewerRole={reviewerRole}
            ready={ready}
            activeBranchId={activeBranchId}
            governanceOps={data.governanceOps}
            sendGovernanceCommand={async (payload) => {
              await sendGovernanceCommand(payload);
            }}
          />
        </div>
      )}

      {/* Propose Policy Version Modal (UI-7) */}
      {reviewerRole === 'maker' && (
        <ModalDialog
          open={proposePolicyOpen}
          onClose={() => setProposePolicyOpen(false)}
          title={copy.customerProposePolicyVersionBtn}
          icon="policy"
          variant="wizard"
          size="lg"
          closeLabel={copy.customerCloseBtn}
          footer={(
            <div className="nidhi-compact-modal-actions">
              <ActionButton variant="secondary" size="sm" onClick={() => setProposePolicyOpen(false)}>
                {copy.customerCloseBtn}
              </ActionButton>
              <ActionButton type="submit" form={PROPOSE_POLICY_FORM_ID} variant="primary-pill" size="sm" icon="send" disabled={busy || !ready}>
                {copy.customerProposePolicyVersionBtn}
              </ActionButton>
            </div>
          )}
        >
          <form id={PROPOSE_POLICY_FORM_ID} className="workspace-stack" onSubmit={(e) => void proposePolicyVersion(e)}>
            <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
              <label className="workspace-field">
                <span>{copy.opsPolicyVersion}</span>
                <input name="versionCode" className="form-control" placeholder={copy.complianceFormPlaceholderVersion} required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerLegalEntityRefLabel}</span>
                <input name="legalEntityRef" className="form-control" placeholder={copy.complianceFormPlaceholderEntity} required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerLegalRegimeLabel}</span>
                <select
                  name="legalRegime"
                  className="form-control"
                  value={policyRegime}
                  onChange={(e) => setPolicyRegime(e.target.value)}
                >
                  <option value="NIDHI_RULES_2014">NIDHI_RULES_2014</option>
                  <option value="NIDHI_RULES_2014_AMENDED_2022">NIDHI_RULES_2014_AMENDED_2022</option>
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.customerPeriodFromLabel}</span>
                <input name="appliesFrom" type="date" className="form-control" defaultValue={businessDate} required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerPeriodToLabel}</span>
                <input name="appliesUntil" type="date" className="form-control" required />
              </label>
            </div>
            <div className="workspace-field">
              <span>{copy.wp28RegSourceRegisterLabel}</span>
              <p className="workspace-cell-secondary">{copy.wp28RegSourcesAutoNote}</p>
              <details>
                <summary className="nidhi-details-summary">
                  {reviewedSources.length} {copy.customerRuleOutcomeLabel}
                </summary>
                <ul className="nidhi-details-list">
                  {reviewedSources.map((src) => (
                    <li key={src.ruleId} className="workspace-cell-secondary">
                      <strong>{src.ruleId}</strong>: {src.title} — <a href={src.url} target="_blank" rel="noopener noreferrer">{src.statuteRef}</a>
                    </li>
                  ))}
                </ul>
              </details>
            </div>
            <EvidenceUploader
              copy={copy}
              activeBranchId={activeBranchId}
              category="DOCUMENT"
              subjectRef="policy-version-draft"
              disabled={busy || !ready}
              artifacts={policyArtifacts}
              onUploaded={(artifact) => setPolicyArtifacts((prev) => [...prev, artifact])}
            />
          </form>
        </ModalDialog>
      )}

      {/* Propose Statutory Financial Inputs Modal (UI-7) */}
      {reviewerRole === 'maker' && (
        <ModalDialog
          open={proposeStatutoryOpen}
          onClose={() => setProposeStatutoryOpen(false)}
          title={copy.customerProposeInputTitle}
          icon="assignment"
          variant="wizard"
          size="lg"
          closeLabel={copy.customerCloseBtn}
          footer={(
            <div className="nidhi-compact-modal-actions">
              <ActionButton variant="secondary" size="sm" onClick={() => setProposeStatutoryOpen(false)}>
                {copy.customerCloseBtn}
              </ActionButton>
              <ActionButton type="submit" form={PROPOSE_STATUTORY_FORM_ID} variant="primary-pill" size="sm" icon="send" disabled={busy || !ready}>
                {copy.customerProposeInputTitle}
              </ActionButton>
            </div>
          )}
        >
          <form id={PROPOSE_STATUTORY_FORM_ID} className="workspace-stack" onSubmit={(e) => void proposeInput(e)}>
            <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
              <label className="workspace-field">
                <span>{copy.opsValueDate}</span>
                <input name="asOfDate" type="date" className="form-control" defaultValue={businessDate} required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerPeriodFromLabel}</span>
                <input name="effectiveFrom" type="date" className="form-control" defaultValue={businessDate} required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerPeriodToLabel}</span>
                <input name="effectiveTo" type="date" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.rule14ReferenceDate}</span>
                <input
                  name="approvedReserveReferenceDate"
                  type="date"
                  className="form-control"
                  defaultValue={data.snapshot?.expectedRule14ReferenceDate ?? businessDate}
                  required
                />
                <small className="workspace-cell-secondary">
                  {copy.rule14ReferenceDateHint}: {data.snapshot?.expectedRule14ReferenceDate ?? businessDate}
                </small>
              </label>
              <label className="workspace-field">
                <span>{copy.customerPaidUpEquityLabel}</span>
                <input name="paidUpEquityShareCapital" className="form-control" placeholder="0.00" required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerNofLabel}</span>
                <input name="netOwnedFunds" className="form-control" placeholder="0.00" required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerReserveHeldLabel}</span>
                <input name="eligibleUnencumberedReserve" className="form-control" placeholder="0.00" required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerNpaGrossLabel}</span>
                <input name="npaGrossAmount" className="form-control" placeholder="0.00" required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerNpaProvisionLabel}</span>
                <input name="npaProvisionHeld" className="form-control" placeholder="0.00" required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerSourceDocRefLabel}</span>
                <input name="sourceDocumentRef" className="form-control" placeholder={copy.complianceFormPlaceholderDocRef} required />
              </label>
              <label className="workspace-field">
                <span>{copy.customerCaReviewerLabel}</span>
                <input name="caReviewerId" className="form-control" placeholder={copy.complianceFormPlaceholderCaId} required />
                <small className="workspace-cell-secondary">{copy.caReviewerIdFormatHint}</small>
              </label>
            </div>
            <EvidenceUploader
              copy={copy}
              activeBranchId={activeBranchId}
              category="DOCUMENT"
              subjectRef="statutory-ca-certificate"
              disabled={busy || !ready}
              artifacts={statutoryArtifacts}
              onUploaded={(artifact) => setStatutoryArtifacts((prev) => [...prev, artifact])}
            />
          </form>
        </ModalDialog>
      )}

      {/* Evidence Review Modal (UI-7) */}
      <ModalDialog
        open={Boolean(selectedEvidence)}
        onClose={() => setSelectedEvidenceId(null)}
        title={selectedEvidence ? `${copy.customerReviewEvidence}: ${selectedEvidence.evidenceRef}` : copy.customerReviewEvidence}
        icon="fact_check"
        size="md"
        closeLabel={copy.customerCloseBtn}
      >
        {selectedEvidence ? (
          <div className="workspace-stack">
            <div className="nidhi-drawer-row-between">
              <StatusBadge
                status={selectedEvidence.status}
                label={selectedEvidence.status === 'VERIFIED' ? copy.customerEvidenceVerified : selectedEvidence.status === 'REJECTED' ? copy.customerReviewRejected : copy.customerReviewPending}
              />
              <span className="workspace-cell-secondary">{selectedEvidence.expiresAt.slice(0, 10)}</span>
            </div>
            <dl className="nidhi-modal-kv-grid">
              <div><dt>{copy.customerEvidenceRequest}</dt><dd><code className="nidhi-code-wrap">{selectedEvidence.id}</code></dd></div>
              <div><dt>{copy.customerCommandLabel}</dt><dd>{selectedEvidence.targetKind}</dd></div>
              <div className="nidhi-kv-item--full"><dt>{copy.fileChecksum}</dt><dd><code className="nidhi-code-wrap">{selectedEvidence.evidenceHash}</code></dd></div>
              <div className="nidhi-kv-item--full"><dt>{copy.remarksLabel}</dt><dd>{selectedEvidence.reason}</dd></div>
              {Object.entries(selectedEvidence.ruleOutcomes).map(([rule, outcome]) => (
                <div key={rule}>
                  <dt>{(copy.customerPolicyRuleNames as Record<string, string>)[rule] ?? rule}</dt>
                  <dd>{outcome === 'PASS' ? copy.customerRulePass : outcome === 'FAIL' ? copy.customerRuleFail : copy.customerRuleUnresolved}</dd>
                </div>
              ))}
            </dl>
            {selectedEvidence.canVerify && (
              <form
                className="workspace-inline-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
                  const review = submitter?.value;
                  if (review !== 'VERIFIED' && review !== 'REJECTED') return;
                  void sendGovernanceCommand({
                    command: 'verifyPolicyEvidence',
                    evidenceId: selectedEvidence.id,
                    review,
                    notes: String(new FormData(event.currentTarget).get('notes') ?? ''),
                  }).then((ok) => {
                    if (ok) setSelectedEvidenceId(null);
                  });
                }}
              >
                <input name="notes" aria-label={copy.remarksLabel} placeholder={copy.complianceFormPlaceholderNotes} className="form-control" required minLength={8} maxLength={500} />
                <button type="submit" value="VERIFIED" className="btn btn-primary btn-sm" disabled={busy || !ready}>{copy.customerEvidenceVerify}</button>
                <button type="submit" value="REJECTED" className="btn btn-secondary btn-sm" disabled={busy || !ready}>{copy.rejectButton}</button>
              </form>
            )}
          </div>
        ) : (
          <EmptyState icon="fact_check" title={copy.customerNoPolicyDecisions} />
        )}
      </ModalDialog>

      {/* Policy Version Details Drawer */}
      <Drawer
        open={Boolean(selectedPolicy)}
        onClose={() => setSelectedPolicyId(null)}
        title={selectedPolicy ? `${copy.policyDetailsTitle}: ${selectedPolicy.versionCode}` : copy.policyDetailsTitle}
        subtitle={selectedPolicy ? `${selectedPolicy.legalEntityRef} · ${selectedPolicy.legalRegime}` : undefined}
        wide
        closeLabel={copy.customerCloseBtn}
      >
        {selectedPolicy && (
          <div className="workspace-stack">
            <div className="nidhi-drawer-row-between">
              <span className="nidhi-badge-pair">
                {policyStatusBadge(selectedPolicy)}
                {selectedPolicy.effectiveStatus && (
                  <StatusBadge
                    status={selectedPolicy.effectiveStatus === 'ACTIVE' ? 'APPROVED' : selectedPolicy.effectiveStatus === 'REVOKED' ? 'REJECTED' : 'DRAFT'}
                    label={`${copy.policyEffectiveStatusLabel}: ${selectedPolicy.effectiveStatus}`}
                    size="sm"
                  />
                )}
                {selectedPolicy.operationalEligibility && (
                  <StatusBadge
                    status={selectedPolicy.operationalEligibility === 'ELIGIBLE_PROFESSIONAL' ? 'APPROVED' : selectedPolicy.operationalEligibility === 'BLOCKED' ? 'REJECTED' : 'PENDING'}
                    label={`${copy.policyOperationalEligibilityLabel}: ${selectedPolicy.operationalEligibility}`}
                    size="sm"
                  />
                )}
              </span>
              <span className="workspace-cell-secondary">
                {selectedPolicy.appliesFrom} – {selectedPolicy.appliesUntil}
              </span>
            </div>

            {selectedPolicy.isSyntheticTraining && (
              <InlineNotice tone="warning" message={copy.policySyntheticTrainingNotice} />
            )}

            {selectedPolicy.revocation && (
              <InlineNotice
                tone="danger"
                message={`${copy.policyStatusRevoked}: ${selectedPolicy.revocation.checker ?? copy.customerNone} (${selectedPolicy.revocation.revokedAt}) — ${selectedPolicy.revocation.reason}`}
              />
            )}

            <dl className="nidhi-modal-kv-grid">
              <div><dt>{copy.customerLegalEntityRefLabel}</dt><dd>{selectedPolicy.legalEntityRef}</dd></div>
              <div><dt>{copy.customerLegalRegimeLabel}</dt><dd>{selectedPolicy.legalRegime}</dd></div>
              <div>
                <dt>{copy.policyProposedByLabel}</dt>
                <dd>{selectedPolicy.maker ?? copy.wp28UnknownLegacyActor} ({selectedPolicy.makerBranchId})</dd>
              </div>
              <div>
                <dt>{copy.policyApprovedByLabel}</dt>
                <dd>
                  {selectedPolicy.checker
                    ? `${selectedPolicy.checker} (${selectedPolicy.checkerBranchId ?? ''})`
                    : selectedPolicy.approved
                      ? copy.wp28UnknownLegacyActor
                      : copy.customerNone}
                </dd>
              </div>
            </dl>
            <details className="workspace-panel">
              <summary className="nidhi-details-summary">{copy.wp28AdvancedTechnicalSummary}</summary>
              <dl className="nidhi-modal-kv-grid nidhi-kv-detail-gap">
                <div className="nidhi-kv-item--full"><dt>{copy.approvalHash}</dt><dd><code className="nidhi-code-wrap">{selectedPolicy.evidenceHash}</code></dd></div>
                <div className="nidhi-kv-item--full"><dt>{copy.policySignedEvidenceHashLabel}</dt><dd><code className="nidhi-code-wrap">{selectedPolicy.signedEvidenceHash ?? copy.customerNone}</code></dd></div>
              </dl>
            </details>

            {selectedPolicy.rejection && (
              <InlineNotice
                tone="danger"
                message={`${copy.policyRejectedByLabel}: ${selectedPolicy.rejection.checker ?? copy.customerNone} (${selectedPolicy.rejection.rejectedAt}) — ${selectedPolicy.rejection.reason}`}
              />
            )}

            <section className="workspace-stack">
              <h3>{copy.policyStatutoryCitationsTitle}</h3>
              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{copy.customerRuleOutcomeLabel}</th>
                      <th>{copy.customerSourceSectionLabel}</th>
                      <th>{copy.customerSourceUrlLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ALL_RULE_IDS.map((ruleId) => {
                      const src = selectedPolicy.sourceRegister.find((s) => s.ruleId === ruleId);
                      return (
                        <tr key={ruleId}>
                          <td><strong>{ruleId}</strong> — {(copy.customerPolicyRuleNames as Record<string, string>)[ruleId]}</td>
                          <td>{src?.section ?? copy.customerNone}</td>
                          <td>
                            {src?.url ? (
                              src.isSafeUrl ? (
                                <a href={src.url} target="_blank" rel="noopener noreferrer">{src.url}</a>
                              ) : (
                                <span className="nidhi-badge-pair">
                                  <code className="nidhi-code-wrap">{src.url}</code>
                                  <StatusBadge status="PENDING" label={copy.policyUnverifiedLegacyLink} size="sm" />
                                </span>
                              )
                            ) : copy.customerNone}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="workspace-stack">
              <h3>{copy.policyConfiguredParamsTitle}</h3>
              {selectedPolicy.configuredParameters.lendingTerms.length === 0 &&
              !selectedPolicy.configuredParameters.depositLimits &&
              !selectedPolicy.configuredParameters.shareTerms ? (
                <p className="workspace-muted">{copy.policyNoParamsConfigured}</p>
              ) : (
                <div className="workspace-stack">
                  {selectedPolicy.configuredParameters.lendingTerms.length > 0 && (
                    <div className="table-container">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>{copy.policyParamCollateralCol}</th>
                            <th>{copy.policyParamMaxLtvCol}</th>
                            <th>{copy.policyParamMaxTenureCol}</th>
                            <th>{copy.policyParamRateSpreadCol}</th>
                            <th>{copy.policyParamExposureCapCol}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedPolicy.configuredParameters.lendingTerms.map((lt) => (
                            <tr key={lt.id}>
                              <td>{lt.collateralClass}</td>
                              <td>{lt.maxLtvPct}%</td>
                              <td>{lt.maxTenureMonths}m</td>
                              <td>{lt.maxRateSpreadPct}%</td>
                              <td>{lt.memberExposureCap}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {selectedPolicy.configuredParameters.depositLimits && (
                    <dl className="nidhi-modal-kv-grid">
                      <div><dt>{copy.policyParamDepositTenureLabel}</dt><dd>{selectedPolicy.configuredParameters.depositLimits.minimumFdMonths}–{selectedPolicy.configuredParameters.depositLimits.maximumMonths}m / {selectedPolicy.configuredParameters.depositLimits.minimumRdMonths}m+</dd></div>
                      <div><dt>{copy.policyParamDepositRateCapLabel}</dt><dd>{selectedPolicy.configuredParameters.depositLimits.maximumRate}% / {selectedPolicy.configuredParameters.depositLimits.maximumDepositLiability}</dd></div>
                    </dl>
                  )}
                  {selectedPolicy.configuredParameters.shareTerms && (
                    <dl className="nidhi-modal-kv-grid">
                      <div><dt>{copy.policyParamShareNominalLabel}</dt><dd>{displayFormat.value(selectedPolicy.configuredParameters.shareTerms.nominalValue)}</dd></div>
                      <div><dt>{copy.policyParamShareMinLabel}</dt><dd>{selectedPolicy.configuredParameters.shareTerms.minimumFdShares} / {selectedPolicy.configuredParameters.shareTerms.minimumRdShares}</dd></div>
                    </dl>
                  )}
                </div>
              )}
            </section>

            <section className="workspace-stack">
              <h3>{copy.policyAvailableDocsTitle}</h3>
              {selectedPolicy.availableDocuments.length === 0 ? (
                <p className="workspace-muted">{copy.policyNoDocsAvailable}</p>
              ) : (
                <ul className="workspace-stack">
                  {selectedPolicy.availableDocuments.map((doc, idx) => (
                    <li key={`${doc.kind}-${doc.ref}-${idx}`}>
                      <strong>{doc.label}</strong> — <code className="nidhi-code-wrap">{doc.hash ?? doc.ref}</code>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="workspace-stack">
              <h3>{copy.policyApprovalHistoryTitle}</h3>
              <ul className="workspace-stack">
                {selectedPolicy.approvalHistory.map((item, idx) => (
                  <li key={`${item.event}-${idx}`}>
                    <strong>{item.event}</strong> · {item.actor ?? copy.wp28UnknownLegacyActor} · {item.at.slice(0, 19).replace('T', ' ')}
                    {item.note && <div className="workspace-cell-secondary">{item.historicalNote ? copy.policyHistoricalGapNote : item.note}</div>}
                  </li>
                ))}
              </ul>
            </section>

            {selectedPolicy.canApprove && (
              <section className="card workspace-panel">
                <label className="nidhi-drawer-check">
                  <input
                    type="checkbox"
                    checked={checkerReviewConfirmed}
                    onChange={(e) => setCheckerReviewConfirmed(e.target.checked)}
                  />
                  <span>{copy.policyReviewChecklistLabel}</span>
                </label>
                <div className="nidhi-drawer-actions-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || !ready || !checkerReviewConfirmed}
                    onClick={() => void sendGovernanceCommand({
                      command: 'approvePolicyVersion',
                      versionId: selectedPolicy.id,
                      expectedCanonicalDigest: selectedPolicy.canonicalDigest,
                      reviewedConfirmed: true,
                    })}
                  >
                    {copy.customerApprovePolicyVersionBtn}
                  </button>
                </div>
                {selectedPolicy.canReject && (
                  <form
                    className="workspace-inline-form nidhi-drawer-form-gap"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void sendGovernanceCommand({
                        command: 'rejectPolicyVersion',
                        versionId: selectedPolicy.id,
                        reason: rejectReason,
                      });
                    }}
                  >
                    <input
                      className="form-control"
                      aria-label={copy.policyRejectReasonLabel}
                      placeholder={copy.policyRejectReasonLabel}
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      minLength={8}
                      maxLength={500}
                      required
                    />
                    <button type="submit" className="btn btn-secondary" disabled={busy || !ready || rejectReason.trim().length < 8}>
                      {copy.policyRejectBtn}
                    </button>
                  </form>
                )}
              </section>
            )}
            {selectedPolicy.activation && (
              <InlineNotice
                tone="info"
                message={`${copy.policyActivatedLabel}: ${selectedPolicy.activation.actor ?? copy.customerNone} (${selectedPolicy.activation.activatedAt}) — ${selectedPolicy.activation.note}`}
              />
            )}
            {selectedPolicy.canActivate && (
              <section className="card workspace-panel">
                <form
                  className="workspace-inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendGovernanceCommand({
                      command: 'activatePolicyVersion',
                      versionId: selectedPolicy.id,
                      authorizationNote: activationNote,
                    }).then((ok) => {
                      if (ok) setActivationNote('');
                    });
                  }}
                >
                  <input
                    className="form-control"
                    aria-label={copy.policyActivateNoteLabel}
                    placeholder={copy.policyActivateNoteLabel}
                    value={activationNote}
                    onChange={(e) => setActivationNote(e.target.value)}
                    minLength={8}
                    maxLength={500}
                    required
                  />
                  <button type="submit" className="btn btn-primary" disabled={busy || !ready || activationNote.trim().length < 8}>
                    {copy.policyActivateBtn}
                  </button>
                </form>
              </section>
            )}
            {selectedPolicy.canRevoke && (
              <section className="card workspace-panel">
                <form
                  className="workspace-inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendGovernanceCommand({
                      command: 'revokePolicyVersion',
                      versionId: selectedPolicy.id,
                      reason: revokeReason,
                    }).then((ok) => {
                      if (ok) setRevokeReason('');
                    });
                  }}
                >
                  <input
                    className="form-control"
                    aria-label={copy.policyRevokeReasonLabel}
                    placeholder={copy.policyRevokeReasonLabel}
                    value={revokeReason}
                    onChange={(e) => setRevokeReason(e.target.value)}
                    minLength={8}
                    maxLength={500}
                    required
                  />
                  <button type="submit" className="btn btn-secondary" disabled={busy || !ready || revokeReason.trim().length < 8}>
                    {copy.policyRevokeBtn}
                  </button>
                </form>
              </section>
            )}
          </div>
        )}
      </Drawer>

      {/* Recorded Policy Decision Details Drawer */}
      <Drawer
        open={Boolean(selectedDecision)}
        onClose={() => setSelectedDecisionId(null)}
        title={selectedDecision ? `${copy.policyDecisionDetailsTitle}: ${commandLabel(selectedDecision.command)}` : copy.policyDecisionDetailsTitle}
        subtitle={selectedDecision && selectedDecision.subjectLabel !== selectedDecision.subjectRef ? selectedDecision.subjectLabel : undefined}
        wide
        closeLabel={copy.customerCloseBtn}
      >
        {selectedDecision && (
          <div className="workspace-stack">
            <div>{decisionStatusBadge(selectedDecision)}</div>

            {reviewerRole && (
              <details>
                <summary className="nidhi-details-summary">{copy.wp28AdvancedTechnicalSummary}</summary>
                <dl className="nidhi-modal-kv-grid nidhi-kv-detail-gap">
                  <div className="nidhi-kv-item--full"><dt>{copy.customerDecisionIdLabel}</dt><dd><code className="nidhi-code-wrap">{selectedDecision.id}</code></dd></div>
                  <div className="nidhi-kv-item--full"><dt>{copy.wp28DecisionReference}</dt><dd><code className="nidhi-code-wrap">{selectedDecision.decisionRef}</code></dd></div>
                  <div><dt>{copy.customerCommandLabel}</dt><dd>{selectedDecision.command}</dd></div>
                  <div><dt>{copy.customerSubjectRefLabel}</dt><dd><code className="nidhi-code-wrap">{selectedDecision.subjectRef}</code></dd></div>
                  <div className="nidhi-kv-item--full"><dt>{copy.remarksLabel}</dt><dd>{selectedDecision.reason ?? copy.customerNone}</dd></div>
                  {selectedDecision.verifiedEvidence && (
                    <div className="nidhi-kv-item--full"><dt>{copy.fileChecksum}</dt><dd><code className="nidhi-code-wrap">{selectedDecision.verifiedEvidence.evidenceHash}</code></dd></div>
                  )}
                  {selectedDecision.financialEvent && (
                    <div className="nidhi-kv-item--full"><dt>{copy.policyLinkedEventLabel}</dt><dd>
                      <code className="nidhi-code-wrap">{selectedDecision.financialEvent.id} · {selectedDecision.financialEvent.kind} · {selectedDecision.financialEvent.sourceRef}</code>
                    </dd></div>
                  )}
                </dl>
              </details>
            )}
            <dl className="nidhi-modal-kv-grid">
              <div className="nidhi-kv-item--full">
                <dt>{copy.policyLinkedVersionLabel}</dt>
                <dd>
                  {selectedDecision.policyVersionCode ? (
                    <span className="nidhi-badge-pair">
                      <span>{selectedDecision.policyVersionCode} ({selectedDecision.legalEntityRef})</span>
                      {selectedDecision.policyVersionId && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            const targetId = selectedDecision.policyVersionId!;
                            setSelectedDecisionId(null);
                            setSelectedPolicyId(targetId);
                          }}
                        >
                          {copy.policyOpenPolicyBtn}
                        </button>
                      )}
                    </span>
                  ) : copy.customerNone}
                </dd>
              </div>
              <div><dt>{copy.policyProposedByLabel}</dt><dd>{selectedDecision.maker ?? copy.customerNone}</dd></div>
              <div><dt>{copy.policyApprovedByLabel}</dt><dd>{selectedDecision.checker ?? copy.customerNone}</dd></div>
              <div><dt>{copy.policyValueDateLabel}</dt><dd>{selectedDecision.valueDate ?? copy.customerNone}</dd></div>
              <div><dt>{copy.policyEvaluatedAtLabel}</dt><dd>{selectedDecision.evaluatedAt}</dd></div>
              <div><dt>{copy.policyExpiryLabel}</dt><dd>{selectedDecision.expiresAt ?? copy.customerNone}</dd></div>
            </dl>

            <section className="workspace-stack">
              <div className="nidhi-drawer-row-between">
                <h3>{copy.policyRuleOutcomesTitle}</h3>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setInspectSnapshotId(selectedDecision.evaluationSnapshotId ?? null);
                    setInspectDecisionId(selectedDecision.id);
                  }}
                >
                  {copy.wp29InspectClausesBtn}
                </button>
              </div>
              {selectedDecision.isHistoricalLegacy && Object.keys(selectedDecision.ruleOutcomes).length === 0 && (
                <InlineNotice tone="warning" message={copy.wp29HistoricalClauseUnavailableMsg} />
              )}
              {selectedDecision.clauseResults && selectedDecision.clauseResults.length > 0 ? (
                <dl className="nidhi-modal-kv-grid">
                  {selectedDecision.clauseResults.map((clause) => (
                    <div key={clause.clauseCode}>
                      <dt><strong>{clause.clauseCode}</strong> — {clause.citation}</dt>
                      <dd>{clause.status} · {clause.observed}</dd>
                    </div>
                  ))}
                </dl>
              ) : Object.keys(selectedDecision.ruleOutcomes).length > 0 ? (
                <dl className="nidhi-modal-kv-grid">
                  {Object.entries(selectedDecision.ruleOutcomes).map(([rule, outcome]) => (
                    <div key={rule}>
                      <dt><strong>{rule}</strong> — {(copy.customerPolicyRuleNames as Record<string, string>)[rule] ?? rule}</dt>
                      <dd>{outcome === 'PASS' ? copy.customerRulePass : outcome === 'FAIL' ? copy.customerRuleFail : copy.customerRuleUnresolved}</dd>
                    </div>
                  ))}
                </dl>
              ) : selectedDecision.evaluatedRules.length > 0 ? (
                <dl className="nidhi-modal-kv-grid">
                  {selectedDecision.evaluatedRules.map((rule) => (
                    <div key={rule}>
                      <dt><strong>{rule}</strong> — {(copy.customerPolicyRuleNames as Record<string, string>)[rule] ?? rule}</dt>
                      <dd>{copy.wp29UnknownHistoricalLabel}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="workspace-muted">{copy.wp29HistoricalClauseUnavailableMsg}</p>
              )}
            </section>

            <section className="workspace-stack">
              <h3>{copy.policyVerifiedEvidenceTitle}</h3>
              {selectedDecision.verifiedEvidence ? (
                <dl className="nidhi-modal-kv-grid">
                  <div><dt>{copy.customerEvidenceRefLabel}</dt><dd>{selectedDecision.verifiedEvidence.evidenceRef}</dd></div>
                  <div><dt>{copy.remarksLabel}</dt><dd>{selectedDecision.verifiedEvidence.reason}</dd></div>
                  <div><dt>{copy.policyApprovedByLabel}</dt><dd>{selectedDecision.verifiedEvidence.verifiedBy ?? copy.customerNone}</dd></div>
                </dl>
              ) : (
                <p className="workspace-muted">{copy.policyNoVerifiedEvidence}</p>
              )}
            </section>

            <section className="workspace-stack">
              <h3>{copy.policyLinkedEventLabel}</h3>
              {selectedDecision.financialEvent ? (
                <dl className="nidhi-modal-kv-grid">
                  <div><dt>{copy.opsValueDate}</dt><dd>{displayFormat.calendarValue(selectedDecision.financialEvent.businessDate)}</dd></div>
                </dl>
              ) : (
                <p className="workspace-muted">{copy.policyNoLinkedEvent}</p>
              )}
            </section>

            <section className="workspace-stack">
              <h3>{copy.policyCrossNavTitle}</h3>
              <div className="nidhi-drawer-actions-row">
                {moduleHref(selectedDecision.subjectModule) && (
                  <Link className="btn btn-secondary btn-sm" href={moduleHref(selectedDecision.subjectModule)!}>
                    {copy.policyOpenSubjectBtn}
                  </Link>
                )}
                <Link className="btn btn-secondary btn-sm" href={workspaceHref(NIDHI_CUSTOMER_APPROVALS_PATH)}>
                  {copy.policyOpenApprovalsBtn}
                </Link>
                <Link className="btn btn-secondary btn-sm" href={workspaceHref(NIDHI_CUSTOMER_ACCOUNTING_PATH)}>
                  {copy.policyOpenAccountingBtn}
                </Link>
              </div>
            </section>
          </div>
        )}
      </Drawer>

      {inspectDecisionId && (
        <TransactionComplianceDrawer
          copy={copy}
          activeBranchId={activeBranchId}
          decisionId={inspectDecisionId}
          snapshotId={inspectSnapshotId}
          onClose={() => {
            setInspectDecisionId(null);
            setInspectSnapshotId(null);
          }}
        />
      )}
    </div>
  );
}
