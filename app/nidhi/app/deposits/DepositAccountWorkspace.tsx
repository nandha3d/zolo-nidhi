'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ActionLink,
  DataTable,
  MetricStrip,
  PanelCard,
  StatusBadge,
  StepTimeline,
  type DataColumn,
  type MetricItem,
  type StepTimelineItem,
} from '@/components/nidhi/ui';
import DepositCertificateTemplate from '@/components/nidhi/DepositCertificateTemplate';
import { NIDHI_CUSTOMER_DEPOSITS_API_PATH, NIDHI_CUSTOMER_MEMBERS_PATH } from '@/lib/nidhi/edition';
import type { AccountTimelineRow, DepositAsOfMetrics } from '@/lib/nidhi/timeline';
import {
  type DepositCommandRunner,
  type DepositCopy,
  type DepositsWorkspaceData,
} from './depositTypes';

type AccountDetailPayload = {
  account: {
    id: string;
    accountNumber: string;
    requestKey: string;
    kind: string;
    status: string;
    revision: number;
    returnReason: string | null;
    openedOn: string;
    maturityDate: string;
    maturityPayoutDate: string;
    tenureMonths: number;
    contractedAmount: string;
    annualRate: string;
    calculation: string;
    payoutFrequency: string;
    payoutOption: string | null;
    paymentModePreference: string | null;
    maturityInstruction: string | null;
    submittedAt?: string | null;
    approvedAt?: string | null;
    makerId: string;
    checkerId: string | null;
  };
  issuer?: {
    companyName: string;
    companyCin: string | null;
    companyAddress: string | null;
    branchName: string | null;
    branchCode: string | null;
    branchAddress: string | null;
    branchPhone: string | null;
  };
  signatories?: {
    makerName: string | null;
    checkerName: string | null;
  };
  jointHolders?: Array<{
    holderOrder: number;
    isPrimary: boolean;
    memberNumber: string;
    name: string;
  }>;
  member: {
    id: string;
    memberNumber: string;
    customerCode: string;
    name: string;
    address?: string | null;
    dateOfBirth?: string | null;
    isMinor?: boolean;
    kycStatus: string;
    eligibleShareCount: number;
  };
  product: {
    code: string;
    name: string;
    versionCode: string;
  };
  nominee: {
    revision: number;
    nominationRef: string | null;
    nomineeName: string | null;
    relationship: string | null;
    sharePct: string | null;
    status: string;
  };
  metrics: {
    postedPrincipal: string;
    scheduledTotal: string;
    recognizedGrossAccrual: string;
    interestAlreadyPaid: string;
    contractualGrossInterest: string;
    actualProjectedInterest: string;
    contractualMaturityValue?: string;
    projectedMaturityValue?: string;
    displayMaturityValue?: string;
    overdueAmount: string;
    paidInstallmentCount: number;
    totalInstallmentCount: number;
    nextDueDate: string | null;
    nextDueAmount: string | null;
  };
  asOfMetrics?: DepositAsOfMetrics;
  timeline?: AccountTimelineRow[];
  payoutSchedule: Array<{ date: string; grossInterest: string }>;
  installments: Array<{
    id: string;
    sequence: number;
    dueDate: string;
    expectedAmount: string;
    paidAmount: string;
    unpaidAmount: string;
    status: string;
    daysPastDue: number;
    lateFeeAccrued: string;
  }>;
  contributions: Array<{
    id: string;
    requestKey: string;
    amount: string;
    valueDate: string;
    eventId: string;
    eventKind: string;
    reversed: boolean;
  }>;
  activeLien: { id: string; referenceId: string; amount: string; status: string } | null;
  activeCertificate: Record<string, unknown> | null;
  certificateHistory: Array<{
    id: string;
    kind: string;
    serialNumber: string;
    versionNo: number;
    status: string;
    reprintCount: number;
    renderedBytesChecksum: string;
    amendmentReason: string | null;
    issuedAt: string;
  }>;
  ledgerEvents: Array<{
    id: string;
    kind: string;
    sourceRef: string;
    businessDate: string;
    reversed: boolean;
  }>;
};

export default function DepositAccountWorkspace({
  copy,
  activeBranchId,
  activeBranchName,
  businessDate,
  companyName,
  reviewerRole,
  accountId,
  bankAccounts,
  bankLines,
  busy,
  runCommand,
  onBack,
  onGoToMaturity,
}: {
  copy: DepositCopy;
  language: string;
  activeBranchId: string;
  activeBranchName?: string;
  businessDate: string;
  companyName: string;
  reviewerRole: 'maker' | 'checker' | null;
  accountId: string;
  bankAccounts: DepositsWorkspaceData['bankAccounts'];
  bankLines: DepositsWorkspaceData['bankLines'];
  busy: boolean;
  runCommand: DepositCommandRunner;
  onBack: () => void;
  onGoToMaturity: (accountId: string) => void;
}) {
  const displayFormat = useWorkspaceFormats();
  const { amount: formatDepositInr } = useWorkspaceFormats();
  const d = copy.dep;
  const [detail, setDetail] = useState<AccountDetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadTick, setReloadTick] = useState(0);
  const [reviewReason, setReviewReason] = useState('');
  const [stagedLineId, setStagedLineId] = useState('');
  const [rdAmount, setRdAmount] = useState('');
  const [rdDate, setRdDate] = useState(businessDate);
  const [rdQuote, setRdQuote] = useState<Record<string, unknown> | null>(null);
  const [lienRef, setLienRef] = useState('LOAN-LIEN-01');
  const [lienAmt, setLienAmt] = useState('');
  const [amendReason, setAmendReason] = useState('');
  const [showCertModal, setShowCertModal] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const res = await fetch(`${NIDHI_CUSTOMER_DEPOSITS_API_PATH}?accountId=${encodeURIComponent(accountId)}`, {
          headers: { 'x-branch-id': activeBranchId },
        });
        const json = await res.json();
        if (!cancelled && res.ok && json?.data) {
          const payload = json.data as AccountDetailPayload;
          setDetail(payload);
          setRdAmount(payload.metrics.nextDueAmount ?? payload.account.contractedAmount);
          setLienAmt(payload.account.contractedAmount);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [accountId, activeBranchId, reloadTick]);

  async function refreshCommand(payload: Record<string, unknown>, msg?: string) {
    const res = await runCommand(payload, msg ? { successMessage: msg } : { silent: false });
    if (res) setReloadTick((t) => t + 1);
    return res;
  }

  if (loading && !detail) {
    return <div className="dep-card"><p>{copy.uiUnavailableLabel}...</p></div>;
  }
  if (!detail) {
    return (
      <div className="dep-card">
        <p>{copy.readError}</p>
        <button type="button" className="btn btn-secondary" onClick={onBack}>{d.backBtn}</button>
      </div>
    );
  }

  const acc = detail.account;
  const isFd = acc.kind === 'FD';
  const creditBankLines = bankLines.filter((l) => l.direction === 'CREDIT');
  const matchingFdLine = creditBankLines.find((l) => l.reference === `fd-fund-${acc.id}`);
  const effectiveLineId = stagedLineId || matchingFdLine?.id || creditBankLines[0]?.id || '';
  const rdProgressPct = detail.metrics.totalInstallmentCount > 0
    ? Math.min(100, Math.round((detail.metrics.paidInstallmentCount / detail.metrics.totalInstallmentCount) * 100))
    : 0;
  const lastActiveContrib = [...detail.contributions].reverse().find((c) => !c.reversed);

  return (
    <div className="workspace-stack">
      <div className="dep-cardhead">
        <div>
          <div className="dep-eyebrow">{d.account360Title}</div>
          <h2>{acc.accountNumber} · {detail.product.name}</h2>
          <p className="workspace-cell-secondary">
            <Link
              href={`${NIDHI_CUSTOMER_MEMBERS_PATH}?branch=${encodeURIComponent(activeBranchId)}&view=profile&memberId=${encodeURIComponent(detail.member.id)}`}
              className="nidhi-cell-link nidhi-cell-link--primary"
            >
              {detail.member.memberNumber} — {detail.member.name}
            </Link>
            {' · '}{detail.product.code}:{detail.product.versionCode}
          </p>
        </div>
        <div className="workspace-row-actions">
          <ActionLink
            href={`${NIDHI_CUSTOMER_DEPOSITS_API_PATH}?accountId=${encodeURIComponent(acc.id)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}&format=pdf`}
            variant="primary-pill"
            size="sm"
            icon="picture_as_pdf"
          >
            {copy.customerDownloadPdfBtn}
          </ActionLink>
          <ActionLink
            href={`${NIDHI_CUSTOMER_DEPOSITS_API_PATH}?accountId=${encodeURIComponent(acc.id)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}&format=csv`}
            variant="outline-pill"
            size="sm"
            icon="download"
          >
            {copy.customerDownloadCsvBtn}
          </ActionLink>
          <StatusBadge status={acc.status === 'active' ? 'APPROVED' : 'PENDING'} label={acc.status} />
          <button type="button" className="btn btn-secondary" onClick={onBack}>{d.backBtn}</button>
        </div>
      </div>

      {/* Horizontal Lifecycle Timeline */}
      <StepTimeline
        variant="horizontal-stepper"
        size="md"
        tone="primary"
        ariaLabel={d.applicationTimelineTitle}
        steps={[
          {
            id: 'submitted',
            label: '1. Submitted',
            icon: 'assignment',
            description: acc.submittedAt ? acc.openedOn : acc.status,
            status: acc.submittedAt ? 'done' : 'pending',
          },
          {
            id: 'approval',
            label: '2. Checker review',
            icon: 'fact_check',
            description: acc.approvedAt ? 'Approved' : acc.status === 'approval_pending' ? 'Awaiting Checker' : acc.status,
            status: acc.approvedAt ? 'done' : acc.status === 'approval_pending' ? 'active' : acc.status === 'returned' ? 'attention' : 'pending',
          },
          {
            id: 'funded',
            label: '3. Funded',
            icon: 'payments',
            description: Number(detail.metrics.postedPrincipal) > 0 ? formatDepositInr(detail.metrics.postedPrincipal) : 'Pending',
            status: Number(detail.metrics.postedPrincipal) > 0 ? 'done' : ['approved', 'funding_pending'].includes(acc.status) ? 'active' : 'pending',
          },
          {
            id: 'active',
            label: '4. Active',
            icon: 'verified',
            description: acc.status === 'active' ? 'Live' : acc.status,
            status: acc.status === 'active' ? 'active' : ['matured', 'closed'].includes(acc.status) ? 'done' : 'pending',
          },
          {
            id: 'maturity',
            label: '5. Maturity',
            icon: 'event_available',
            description: acc.maturityDate,
            status: ['matured', 'closed'].includes(acc.status) ? 'done' : 'pending',
          },
        ] satisfies StepTimelineItem[]}
      />

      {/* Application Review & Bank Settlement */}
      {(acc.status === 'approval_pending' || acc.status === 'returned' || acc.status === 'approved' || acc.status === 'funding_pending') && (
        <div className="dep-card">
          <h3>{d.applicationTimelineTitle}</h3>
          {acc.returnReason && (
            <div className="dep-callout dep-callout--warn">
              <span>{acc.returnReason}</span>
            </div>
          )}

          {acc.status === 'approval_pending' && (
            reviewerRole === 'checker' ? (
              <div className="workspace-stack">
                <label className="workspace-field"><span>{d.reviewNotesLabel}</span>
                  <input className="form-control" value={reviewReason} onChange={(e) => setReviewReason(e.target.value)} /></label>
                <div className="workspace-row-actions">
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void refreshCommand({ command: 'reviewDepositApplication', accountId: acc.id, action: 'APPROVE', reason: reviewReason.trim() || undefined }, d.approvalRecordedBadge)}>
                    {copy.approveButton}
                  </button>
                  <button type="button" className="btn btn-secondary" disabled={busy || reviewReason.trim().length < 2} onClick={() => void refreshCommand({ command: 'reviewDepositApplication', accountId: acc.id, action: 'RETURN', reason: reviewReason.trim() }, d.approvalRecordedBadge)}>
                    {d.returnForCorrectionBtn}
                  </button>
                  <button type="button" className="btn btn-secondary" disabled={busy || reviewReason.trim().length < 2} onClick={() => void refreshCommand({ command: 'reviewDepositApplication', accountId: acc.id, action: 'REJECT', reason: reviewReason.trim() }, d.approvalRecordedBadge)}>
                    {d.rejectRevisionBtn}
                  </button>
                </div>
              </div>
            ) : (
              <p className="workspace-muted">{d.approvalRequiredNote}</p>
            )
          )}

          {['approved', 'funding_pending'].includes(acc.status) && isFd && (
            <div className="workspace-stack">
              {reviewerRole === 'maker' && bankAccounts[0] && (
                <div className="workspace-row-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={async () => {
                      const res = await refreshCommand({
                        command: 'stageDepositFunding',
                        accountId: acc.id,
                        bankAccountId: bankAccounts[0].id,
                        businessDate,
                      }, copy.dividendSaved);
                      if (res && typeof res.statementLineId === 'string') setStagedLineId(res.statementLineId);
                    }}
                  >
                    {d.stageFundingBtn}
                  </button>
                </div>
              )}
              {reviewerRole === 'checker' && (
                <div className="workspace-form-grid">
                  <label className="workspace-field"><span>{copy.customerBankLineLabel}</span>
                    <select className="form-control" value={effectiveLineId} onChange={(e) => setStagedLineId(e.target.value)}>
                      <option value="">{copy.customerNone}</option>
                      {creditBankLines.map((l) => (
                        <option key={l.id} value={l.id}>{l.reference} · {displayFormat.value(l.amount)} ({l.bankLabel})</option>
                      ))}
                    </select>
                  </label>
                  <div className="workspace-form-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || !effectiveLineId}
                      onClick={() => void refreshCommand({ command: 'confirmAndFundDeposit', accountId: acc.id, settlementLineId: effectiveLineId }, d.approvalRecordedBadge)}
                    >
                      {d.confirmFundBtn}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Top 3 Account KPIs */}
      <div className="dep-grid-3">
        <div className="dep-card">
          <span className="dep-eyebrow">{isFd ? copy.customerPostedPrincipalLabel : d.amountLabel}</span>
          <div className="dep-metric">{formatDepositInr(isFd ? detail.metrics.postedPrincipal : acc.contractedAmount)}</div>
          <span className="workspace-cell-secondary">
            {d.annualRateShort}: {acc.annualRate}% · {acc.tenureMonths}M
          </span>
        </div>

        <div className="dep-card">
          <span className="dep-eyebrow">{isFd ? d.accrualBatchTitle : d.rdProgressLabel}</span>
          <div className="dep-metric">
            {isFd
              ? formatDepositInr(detail.metrics.recognizedGrossAccrual)
              : `${detail.metrics.paidInstallmentCount} / ${detail.metrics.totalInstallmentCount}`}
          </div>
          {!isFd && (
            <div className="dep-progress-track">
              <progress className="nidhi-progress-native" value={rdProgressPct} max={100} />
            </div>
          )}
          <span className="workspace-cell-secondary">
            {copy.customerPostedPrincipalLabel}: {formatDepositInr(detail.metrics.postedPrincipal)} / {formatDepositInr(detail.metrics.scheduledTotal)}
          </span>
        </div>

        <div className="dep-card">
          <span className="dep-eyebrow">{d.maturityDateLabel}</span>
          <div className="dep-metric">{displayFormat.calendarValue(acc.maturityDate)}</div>
          <span className="workspace-cell-secondary">
            {copy.quoteInterestDue}: {formatDepositInr(detail.metrics.actualProjectedInterest)}
          </span>
        </div>
      </div>

      {/* Contract Details & Actions */}
      <div className="dep-grid-2">
        <div className="dep-card">
          <h3>Contract & Nominee</h3>
          <div className="dep-kv-rows">
            <div className="dep-kv-row"><span>{d.selectSchemeLabel}</span><strong>{detail.product.name} ({detail.product.code}:{detail.product.versionCode})</strong></div>
            <div className="dep-kv-row"><span>{copy.customerCalcTraceTab}</span><strong>{acc.calculation} · {acc.payoutFrequency}</strong></div>
            <div className="dep-kv-row"><span>{copy.customerNomineesTitle}</span><strong>{detail.nominee.nomineeName ?? 'Verified'} ({detail.nominee.nominationRef ?? `rev ${detail.nominee.revision}`})</strong></div>
            <div className="dep-kv-row"><span>{d.maturityInstructionLabel}</span><strong>{acc.maturityInstruction ?? 'PAYOUT_TO_BANK'}</strong></div>
          </div>
        </div>

        <div className="dep-card">
          <h3>{copy.customerActionsLabel}</h3>
          <div className="workspace-row-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setShowCertModal((v) => !v)}>
              {d.viewCertPassbookBtn}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => onGoToMaturity(acc.id)}>
              {d.maturitySettlementTitle}
            </button>
          </div>
          {isFd && acc.status === 'active' && reviewerRole === 'checker' && (
            <div className="workspace-form-grid">
              <label className="workspace-field"><span>{d.lienSummaryTitle} Ref</span>
                <input className="form-control" value={lienRef} onChange={(e) => setLienRef(e.target.value)} /></label>
              <label className="workspace-field"><span>{d.amountLabel}</span>
                <input className="form-control" value={lienAmt} onChange={(e) => setLienAmt(e.target.value)} /></label>
              <div className="workspace-row-actions">
                {!detail.activeLien ? (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void refreshCommand({ command: 'placeFdLien', accountId: acc.id, referenceId: lienRef, amount: lienAmt, reason: 'Lien placed in Sandbox' }, d.approvalRecordedBadge)}>
                    {d.placeLienBtn}
                  </button>
                ) : (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void refreshCommand({ command: 'releaseFdLien', accountId: acc.id, referenceId: detail.activeLien!.referenceId, reason: 'Lien released in Sandbox' }, d.approvalRecordedBadge)}>
                    {d.releaseLienBtn} ({detail.activeLien.referenceId})
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* RD Collect Instalment & Schedule (D-S13) */}
      {!isFd && (
        <div className="dep-card">
          <div className="dep-cardhead">
            <h3>{d.tabRdCollections}</h3>
            {['funding_pending', 'active'].includes(acc.status) && (
              <div className="workspace-row-actions">
                <input type="date" className="form-control nidhi-input-compact" value={rdDate} onChange={(e) => setRdDate(e.target.value)} />
                <input className="form-control nidhi-input-amount" value={rdAmount} onChange={(e) => setRdAmount(e.target.value)} />
                {reviewerRole === 'maker' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={async () => {
                      const res = await runCommand({
                        command: 'quoteRdReceipt',
                        accountId: acc.id,
                        requestKey: `rd-q-${Date.now()}`,
                        valueDate: rdDate,
                        amount: rdAmount,
                      }, { silent: true });
                      if (res) setRdQuote(res);
                    }}
                  >
                    {d.quoteInstallmentBtn}
                  </button>
                )}
                {reviewerRole === 'checker' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => void refreshCommand({
                      command: 'postRdReceipt',
                      accountId: acc.id,
                      requestKey: `rd-rcp-${Date.now()}`,
                      valueDate: rdDate,
                      amount: rdAmount,
                    }, d.approvalRecordedBadge)}
                  >
                    {d.collectInstallmentBtn}
                  </button>
                )}
              </div>
            )}
          </div>
          {rdQuote && (
            <div className="dep-callout">
              <span>{JSON.stringify(rdQuote)}</span>
            </div>
          )}
          <div className="nidhi-table-scroll">
            <table className="nidhi-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{copy.opsValueDate}</th>
                  <th className="nidhi-num">Expected</th>
                  <th className="nidhi-num">Paid</th>
                  <th className="nidhi-num">Late Fee</th>
                  <th>{copy.statusLabel}</th>
                </tr>
              </thead>
              <tbody>
                {detail.installments.map((inst) => (
                  <tr key={inst.id}>
                    <td>{inst.sequence}</td>
                    <td>{displayFormat.calendarValue(inst.dueDate)}</td>
                    <td className="nidhi-num">{formatDepositInr(inst.expectedAmount)}</td>
                    <td className="nidhi-num">{formatDepositInr(inst.paidAmount)}</td>
                    <td className="nidhi-num">{formatDepositInr(inst.lateFeeAccrued)}</td>
                    <td><StatusBadge status={inst.status === 'PAID' ? 'APPROVED' : inst.status === 'OVERDUE' ? 'BLOCKED' : 'PENDING'} label={inst.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {reviewerRole === 'checker' && lastActiveContrib && (
            <div className="workspace-row-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void refreshCommand({
                  command: 'reverseDepositContribution',
                  originalEventId: lastActiveContrib.eventId,
                  sourceRef: `rev-${lastActiveContrib.requestKey}`,
                  businessDate,
                }, d.approvalRecordedBadge)}
              >
                {d.reverseReceiptBtn} ({formatDepositInr(lastActiveContrib.amount)})
              </button>
            </div>
          )}
        </div>
      )}

      {/* Printable Certificate / Passbook Sheet (D-S16) */}
      {(acc.status === 'active' || showCertModal || detail.certificateHistory.length > 0) && (
        <div className="share-certificate-sheet">
          <div className="share-certificate-toolbar nidhi-no-print">
            <h3>{d.tabCertificates}</h3>
            <div className="workspace-row-actions">
              {reviewerRole === 'maker' && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || acc.status !== 'active'}
                  onClick={() => void refreshCommand({ command: 'issueOrReprintFdCertificate', accountId: acc.id, mode: 'ISSUE', strictDuplicateCheck: true }, d.approvalRecordedBadge)}
                >
                  {d.issueCertBtn}
                </button>
              )}
              {detail.certificateHistory.length > 0 && (
                <>
                  {reviewerRole === 'maker' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void refreshCommand({ command: 'issueOrReprintFdCertificate', accountId: acc.id, mode: 'REPRINT' }, copy.dividendSaved)}
                    >
                      {d.reprintCertBtn}
                    </button>
                  )}
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.print()}>
                    {d.printWindowBtn}
                  </button>
                </>
              )}
            </div>
          </div>

          {detail.certificateHistory.length > 0 && (
            <div className="workspace-form-grid nidhi-no-print">
              <label className="workspace-field"><span>{d.amendCertBtn}</span>
                <input className="form-control" value={amendReason} onChange={(e) => setAmendReason(e.target.value)} /></label>
              <div className="workspace-form-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy || amendReason.trim().length < 3}
                  onClick={() => void refreshCommand({ command: 'issueOrReprintFdCertificate', accountId: acc.id, mode: 'AMEND', amendmentReason: amendReason.trim() }, d.approvalRecordedBadge)}
                >
                  {d.amendCertBtn}
                </button>
              </div>
            </div>
          )}

          {detail.activeCertificate && (
            <DepositCertificateTemplate
              copy={copy}
              data={{
                kind: acc.kind,
                status: detail.certificateHistory[0]?.status ?? 'ACTIVE',
                accountNumber: acc.accountNumber,
                serialNumber: detail.certificateHistory[0]?.serialNumber ?? String(detail.activeCertificate.serialNumber ?? acc.accountNumber),
                versionNo: detail.certificateHistory[0]?.versionNo ?? 1,
                reprintCount: detail.certificateHistory[0]?.reprintCount ?? 0,
                amendedFromSerial: typeof detail.activeCertificate.amendedFromSerial === 'string'
                  ? detail.activeCertificate.amendedFromSerial
                  : null,
                amendmentReason: detail.certificateHistory[0]?.amendmentReason ?? null,
                issuedAt: detail.certificateHistory[0]?.issuedAt ?? null,
                renderedBytesChecksum: detail.certificateHistory[0]?.renderedBytesChecksum ?? null,
                isSandbox: true,
                companyName: detail.issuer?.companyName || companyName,
                companyCin: detail.issuer?.companyCin ?? null,
                companyAddress: detail.issuer?.companyAddress ?? null,
                branchName: detail.issuer?.branchName || activeBranchName || null,
                branchCode: detail.issuer?.branchCode ?? null,
                branchAddress: detail.issuer?.branchAddress ?? null,
                branchPhone: detail.issuer?.branchPhone ?? null,
                productName: detail.product.name,
                productCode: detail.product.code,
                versionCode: detail.product.versionCode,
                memberName: detail.member.name,
                memberNumber: detail.member.memberNumber,
                customerCode: detail.member.customerCode,
                memberAddress: detail.member.address ?? null,
                memberDateOfBirth: detail.member.dateOfBirth ?? null,
                isMinor: detail.member.isMinor ?? false,
                jointHolders: detail.jointHolders ?? [],
                contractedAmount: acc.contractedAmount,
                postedPrincipal: detail.metrics.postedPrincipal,
                scheduledTotal: detail.metrics.scheduledTotal,
                annualRate: acc.annualRate,
                tenureMonths: acc.tenureMonths,
                openedOn: acc.openedOn,
                maturityDate: acc.maturityDate,
                maturityPayoutDate: acc.maturityPayoutDate,
                calculation: acc.calculation,
                payoutFrequency: acc.payoutFrequency,
                maturityInstruction: acc.maturityInstruction,
                maturityValue: detail.metrics.displayMaturityValue
                  ?? detail.metrics.contractualMaturityValue
                  ?? detail.metrics.scheduledTotal,
                nominationRef: detail.nominee.nominationRef,
                nomineeName: detail.nominee.nomineeName,
                nomineeRelationship: detail.nominee.relationship,
                nomineeSharePct: detail.nominee.sharePct,
                makerName: detail.signatories?.makerName ?? null,
                checkerName: detail.signatories?.checkerName ?? null,
                paidInstallmentCount: detail.metrics.paidInstallmentCount,
                totalInstallmentCount: detail.metrics.totalInstallmentCount,
                installments: detail.installments,
              }}
            />
          )}
        </div>
      )}

      {/* Complete Chronological Timeline & Accumulation Summary */}
      {detail.asOfMetrics && (
        <PanelCard
          variant="elevated"
          size="md"
          icon="timeline"
          iconTone="primary"
          title={copy.timelineCompleteTitle}
          subtitle={`${acc.openedOn} → ${businessDate} → ${acc.maturityDate} (${detail.asOfMetrics.daysElapsed}d / ${detail.asOfMetrics.daysRemaining}d)`}
          headerAction={(
            <div className="workspace-row-actions">
              <ActionLink
                href={`${NIDHI_CUSTOMER_DEPOSITS_API_PATH}?accountId=${encodeURIComponent(acc.id)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}&format=pdf`}
                variant="primary-pill"
                size="sm"
                icon="picture_as_pdf"
              >
                {copy.customerDownloadPdfBtn}
              </ActionLink>
              <ActionLink
                href={`${NIDHI_CUSTOMER_DEPOSITS_API_PATH}?accountId=${encodeURIComponent(acc.id)}&asOf=${encodeURIComponent(businessDate)}&branchId=${encodeURIComponent(activeBranchId)}&format=csv`}
                variant="outline-pill"
                size="sm"
                icon="download"
              >
                {copy.customerDownloadCsvBtn}
              </ActionLink>
            </div>
          )}
        >
          <div className="workspace-stack">
            <MetricStrip
              variant="wave-compact"
              size="sm"
              ariaLabel={copy.timelineCompleteTitle}
              items={[
                { id: 'dep-total', label: copy.timelineDepositedTillDate, value: formatDepositInr(detail.asOfMetrics.totalDepositedTillDate), icon: 'savings', tone: 'primary' },
                { id: 'dep-int', label: copy.timelineInterestTillDate, value: formatDepositInr(detail.asOfMetrics.calculatedInterestTillDate), icon: 'percent', tone: 'info' },
                { id: 'dep-accum', label: copy.timelineAccumulatedTillDate, value: formatDepositInr(detail.asOfMetrics.accumulatedTillDate), icon: 'account_balance_wallet', tone: 'success' },
                { id: 'dep-mat', label: copy.timelineProjectedMaturity, value: formatDepositInr(detail.asOfMetrics.projectedMaturityValue), icon: 'event_available', tone: 'warning' },
              ] satisfies MetricItem[]}
            />

            {detail.asOfMetrics.rdComparison && (
              <div className="nidhi-rd-compare-box">
                <strong>{copy.timelineRdChartComparison}</strong>
                <div className="nidhi-kpi-grid-4">
                  <div className="nidhi-kpi-tile"><dt>{copy.timelineRdChartUnit}</dt><dd>{formatDepositInr(detail.asOfMetrics.rdComparison.chartUnitQuarterlyRounded)}</dd></div>
                  <div className="nidhi-kpi-tile"><dt>{copy.timelineRdExactQuarterly}</dt><dd>{formatDepositInr(detail.asOfMetrics.rdComparison.exactQuarterlyCompound)}</dd></div>
                  <div className="nidhi-kpi-tile"><dt>{copy.timelineRdSimpleEqual}</dt><dd>{formatDepositInr(detail.asOfMetrics.rdComparison.simpleEqualMonth)}</dd></div>
                  <div className="nidhi-kpi-tile"><dt>{copy.timelineRdActual365}</dt><dd>{formatDepositInr(detail.asOfMetrics.rdComparison.actual365Simple)}</dd></div>
                </div>
                <p className="workspace-cell-secondary">{detail.asOfMetrics.rdComparison.methodologyNote}</p>
              </div>
            )}

            <DataTable
              copy={copy}
              rows={detail.timeline ?? []}
              rowKey={(r) => `${r.date}-${r.eventType}-${r.reference}`}
              caption={copy.timelineCompleteTitle}
              emptyTitle={copy.uiUnavailableLabel}
              columns={[
                { key: 'date', label: copy.opsValueDate, sortValue: (r) => r.date, render: (r) => displayFormat.calendarValue(r.date) },
                {
                  key: 'event',
                  label: copy.timelineEventLabel,
                  render: (r) => (
                    <div>
                      <div className="workspace-cell-primary">{r.label}</div>
                      <div className="workspace-cell-secondary"><code>{r.reference}</code></div>
                    </div>
                  ),
                },
                { key: 'dep', label: copy.timelineDepositedCol, align: 'right', render: (r) => Number(r.depositAmount) > 0 ? formatDepositInr(r.depositAmount) : '—' },
                { key: 'wdr', label: copy.timelineRefunds, align: 'right', render: (r) => Number(r.withdrawalAmount) > 0 ? formatDepositInr(r.withdrawalAmount) : '—' },
                { key: 'int', label: copy.timelineInterestCol, align: 'right', render: (r) => Number(r.interestAmount) > 0 ? formatDepositInr(r.interestAmount) : '—' },
                { key: 'cumDep', label: copy.timelineCumulativeDeposited, align: 'right', render: (r) => formatDepositInr(r.cumulativeDeposited) },
                { key: 'cumInt', label: copy.timelineCumulativeInterest, align: 'right', render: (r) => formatDepositInr(r.cumulativeInterest) },
                { key: 'bal', label: copy.timelineRunningBalance, align: 'right', render: (r) => <strong>{formatDepositInr(r.accumulatedBalance)}</strong> },
                { key: 'status', label: copy.statusLabel, render: (r) => <StatusBadge status={r.status === 'REVERSED' ? 'BLOCKED' : r.status === 'POSTED' || r.status === 'MATURED' ? 'APPROVED' : 'INFO'} label={r.status} size="sm" /> },
              ] satisfies DataColumn<AccountTimelineRow>[]}
            />
          </div>
        </PanelCard>
      )}

      {/* Ledger Events Table */}
      <div className="dep-card">
        <h3>Financial Events ({detail.ledgerEvents.length})</h3>
        <div className="nidhi-table-scroll">
          <table className="nidhi-table">
            <thead>
              <tr><th>{copy.opsValueDate}</th><th>Kind</th><th>Ref</th><th>{copy.statusLabel}</th></tr>
            </thead>
            <tbody>
              {detail.ledgerEvents.map((ev) => (
                <tr key={ev.id}>
                  <td>{displayFormat.calendarValue(ev.businessDate)}</td>
                  <td>{ev.kind}</td>
                  <td><code>{ev.sourceRef}</code></td>
                  <td><StatusBadge status={ev.reversed ? 'BLOCKED' : 'APPROVED'} label={ev.reversed ? 'REVERSED' : 'POSTED'} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
