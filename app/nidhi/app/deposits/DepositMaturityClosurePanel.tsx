'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import { useState, useSyncExternalStore } from 'react';
import { ActionButton, ModalDialog, PanelCard, StatusBadge } from '@/components/nidhi/ui';
import { formatMaturityInstruction } from './DepositSchemeEditorModal';
import { DepositDeathClaims, DepositSettlementModal } from './DepositDeathClaims';
import {
  type DepositCommandRunner,
  type DepositCopy,
  type DepositsWorkspaceData,
} from './depositTypes';

const subscribeToHydration = () => () => {};

function formatSettlementType(copy: DepositCopy, value: string): string {
  switch (value) {
    case 'MATURITY':
    case 'NORMAL_MATURITY': return copy.uiSettleNormal;
    case 'PREMATURE_CLOSURE': return copy.uiSettlePremature;
    case 'DECEASED_CLAIM': return copy.uiSettleDeceased;
    default: return value;
  }
}

export default function DepositMaturityClosurePanel({
  copy,
  activeBranchId,
  businessDate,
  reviewerRole,
  data,
  initialAccountId,
  busy,
  runCommand,
}: {
  copy: DepositCopy;
  language: string;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: DepositsWorkspaceData;
  initialAccountId?: string;
  busy: boolean;
  runCommand: DepositCommandRunner;
}) {
  const displayFormat = useWorkspaceFormats();
  const { amount: formatDepositInr } = useWorkspaceFormats();
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const d = copy.dep;
  const activeOrMaturedAccounts = data.accounts.filter((a) => a.status === 'active' || a.status === 'matured_unpaid');
  const [quoteModalOpen, setQuoteModalOpen] = useState(false);
  const [accountId, setAccountId] = useState(initialAccountId ?? activeOrMaturedAccounts[0]?.id ?? '');
  const [settlementType, setSettlementType] = useState<'MATURITY' | 'PREMATURE_CLOSURE' | 'DECEASED_CLAIM'>('MATURITY');
  const [requestedDate, setRequestedDate] = useState(businessDate);
  const [claimantName, setClaimantName] = useState('');
  const [claimantRelation, setClaimantRelation] = useState('');
  const [deathClaimId, setDeathClaimId] = useState('');
  const [deathSettlementId, setDeathSettlementId] = useState('');
  const [selectedDebitLineId, setSelectedDebitLineId] = useState(
    data.bankLines.find((l) => l.direction === 'DEBIT')?.id ?? '',
  );
  const [renewProductCode, setRenewProductCode] = useState(data.products[0]?.productCode ?? '');
  const [renewTenure, setRenewTenure] = useState<number>(data.products[0]?.minimumMonths ?? 12);
  const [lastQuoted, setLastQuoted] = useState<Record<string, unknown> | null>(null);

  const selectedAccount = data.accounts.find((a) => a.id === accountId) ?? null;
  const debitLines = data.bankLines.filter((l) => l.direction === 'DEBIT');
  const approvedDeathClaims = data.deathClaims.claims.filter(claim => claim.accountId === accountId && claim.status === 'APPROVED' && !claim.postMaturity?.settlementId);
  const verifiedClaim = approvedDeathClaims.find(claim => claim.id === deathClaimId);
  const v2DeathQuote = selectedAccount?.isV2 && settlementType === 'DECEASED_CLAIM';
  const [reviewId, setReviewId] = useState('');
  const [payoutLineId, setPayoutLineId] = useState('');
  const review = data.settlements.find(row => row.id === reviewId && !row.deathClaimId);
  const payoutLines = debitLines.filter(line => review && line.reference === review.payoutReference &&
    line.amount === review.netPayable && line.postingDate >= review.businessDate);
  const deathSettlement = data.settlements.find(row => row.id === deathSettlementId);
  const payableClaim = data.deathClaims.claims.find(claim => claim.id === deathSettlement?.deathClaimId);
  const deathLines = debitLines.filter(line => {
    if (!payableClaim || !deathSettlement) return false;
    const exceptional = payableClaim.resolvedEntitlement || payableClaim.postMaturity?.settlementId;
    const date = exceptional ? line.valueDate ?? line.postingDate : line.postingDate;
    return (payableClaim.postMaturity?.settlementId ? date >= deathSettlement.businessDate : date === deathSettlement.businessDate) &&
      (payableClaim.resolvedEntitlement
        ? payableClaim.resolvedEntitlement.payees.some(payee => payee.bankReference === line.reference)
        : line.reference === payableClaim.bankReference);
  });
  const deathLine = deathLines.find(line => line.id === selectedDebitLineId) ?? deathLines[0];
  const claimUi = { copy, activeBranchId, businessDate, reviewerRole, busy, runCommand };

  return (
    <div className="workspace-stack">
      <PanelCard
        variant="elevated"
        size="lg"
        icon="event_available"
        iconTone="primary"
        title={`${d.settlementsTitle} (${data.settlements.length})`}
        subtitle={d.maturitySettlementTitle}
        headerAction={(
          <div className="workspace-row-actions">
            {debitLines.length > 0 && (
              <select
                aria-label={copy.customerBankLineLabel}
                className="form-control nidhi-select-compact"
                value={selectedDebitLineId}
                onChange={(e) => setSelectedDebitLineId(e.target.value)}
              >
                {debitLines.map((l) => (
                  <option key={l.id} value={l.id}>{l.reference} · {displayFormat.value(l.amount)}</option>
                ))}
              </select>
            )}
            {reviewerRole === 'maker' && data.activePolicyVersionId && (
              <ActionButton
                type="button"
                variant="primary-pill"
                size="sm"
                icon="calculate"
                disabled={!ready || busy}
                onClick={() => setQuoteModalOpen(true)}
              >
                {d.quoteSettlementBtn}
              </ActionButton>
            )}
          </div>
        )}
      >
        {lastQuoted && (
          <div className="dep-callout">
            <span>{copy.opsQuote} #{String(lastQuoted.id ?? '')} · {lastQuoted.status === 'REVIEW_REQUIRED'
              ? copy.wp28StageInReview : `${copy.netPayable} · ${formatDepositInr(String(lastQuoted.netPayable ?? '0.00'))}`}</span>
          </div>
        )}

        <div className="nidhi-table-scroll">
          <table className="nidhi-table">
            <thead>
              <tr>
                <th>{d.depositAccountColLabel}</th>
                <th>{copy.customerTraceKindLabel}</th>
                <th>{copy.opsValueDate}</th>
                <th className="nidhi-num">{copy.uiPrincipalLabel}</th>
                <th className="nidhi-num">{copy.uiInterestLabel}</th>
                <th className="nidhi-num">{copy.netPayable}</th>
                <th>{copy.statusLabel}</th>
                <th>{copy.customerActionsLabel}</th>
              </tr>
            </thead>
            <tbody>
              {data.settlements.map((s) => {
                const ordinary = !s.deathClaimId && ['MATURITY', 'PREMATURE_CLOSURE'].includes(s.settlementType);
                return (
                  <tr key={s.id}>
                    <td>{s.accountNumber}</td>
                    <td>{formatSettlementType(copy, s.settlementType)}</td>
                    <td>{s.requestedDate}</td>
                    <td className="nidhi-num">{formatDepositInr(s.fundedPrincipal)}</td>
                    <td className="nidhi-num">{formatDepositInr(s.grossEarnedInterest)}</td>
                    <td className="nidhi-num">{formatDepositInr(s.netPayable)}</td>
                    <td><StatusBadge status={s.status === 'PAID' || s.status === 'RENEWED' ? 'APPROVED' : 'PENDING'} label={s.status} /></td>
                    <td>
                      {s.deathClaimId && reviewerRole && (s.status === 'QUOTED' || s.status === 'PAYMENT_PENDING' || s.status === 'UNCLAIMED') && (
                        <ActionButton size="sm" variant="secondary" onClick={() => setDeathSettlementId(s.id)}>
                          {s.status === 'QUOTED' ? copy.uiV2DeathReview : d.approveSettlementBtn}
                        </ActionButton>
                      )}
                      {ordinary && reviewerRole && ['QUOTED', 'PAYMENT_PENDING'].includes(s.status) && (
                        <ActionButton size="sm" variant="secondary" disabled={!ready || busy}
                          onClick={() => { setPayoutLineId(''); setReviewId(s.id); }}>
                          {s.status === 'QUOTED' ? copy.policyInspectBtn : copy.wp28OpMaturityPayout}
                        </ActionButton>
                      )}
                      {!ordinary && !s.deathClaimId && reviewerRole === 'checker' && s.status === 'QUOTED' && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() => void runCommand({
                            command: 'executeSettlement',
                            settlementId: s.id,
                            expectedQuoteHash: s.quoteHash,
                            businessDate,
                          }, { successMessage: d.approvalRecordedBadge })}
                        >
                          {copy.approveButton}
                        </button>
                      )}
                      {!ordinary && !s.deathClaimId && reviewerRole === 'checker' && s.status === 'PAYMENT_PENDING' && selectedDebitLineId && (
                        <div className="workspace-row-actions">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => void runCommand({
                              command: 'settleMaturityPayout',
                              settlementId: s.id,
                              businessDate,
                              settlementLineId: selectedDebitLineId,
                            }, { successMessage: d.approvalRecordedBadge })}
                          >
                            {d.approveSettlementBtn}
                          </button>
                          {renewProductCode && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy}
                              onClick={() => void runCommand({
                                command: 'renewDeposit',
                                settlementId: s.id,
                                expectedQuoteHash: s.quoteHash,
                                businessDate,
                                newProductCode: renewProductCode,
                                tenureMonths: renewTenure,
                              }, { successMessage: d.approvalRecordedBadge })}
                            >
                              {d.renewDepositBtn}
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {data.products.length > 0 && (
          <div className="workspace-form-grid workspace-subtable">
            <label className="workspace-field"><span>{d.renewDepositBtn} ({d.selectSchemeLabel})</span>
              <select className="form-control" value={renewProductCode} onChange={(e) => setRenewProductCode(e.target.value)}>
                {data.products.map((p) => (
                  <option key={p.versionId} value={p.productCode}>{p.productCode}:{p.versionCode} ({p.kind})</option>
                ))}
              </select>
            </label>
            <label className="workspace-field"><span>{d.tenureLabel}</span>
              <input type="number" min={1} className="form-control" value={renewTenure} onChange={(e) => setRenewTenure(Number(e.target.value))} />
            </label>
          </div>
        )}
      </PanelCard>

      {review && reviewerRole && <DepositSettlementModal key={review.id + review.status} {...claimUi}
        settlement={review} bankLines={payoutLines} bankLine={payoutLines.find(line => line.id === payoutLineId)}
        selectBankLine={setPayoutLineId} close={() => setReviewId('')} />}
      <DepositDeathClaims {...claimUi} data={data} />
      {deathSettlement && payableClaim && <DepositSettlementModal key={deathSettlement.id} {...claimUi}
        claim={payableClaim} settlement={deathSettlement} bankLine={deathLine} bankLines={deathLines} selectBankLine={setSelectedDebitLineId} close={() => setDeathSettlementId('')} />}

      <ModalDialog
        open={quoteModalOpen}
        onClose={() => setQuoteModalOpen(false)}
        title={d.maturitySettlementTitle}
        icon="calculate"
        size="lg"
        closeLabel={copy.uiClose}
      >
        <div className="workspace-stack">
          <div className="nidhi-modal-grid-3">
            <label className="workspace-field nidhi-span-2">
              <span>{d.depositAccountColLabel}</span>
              <select className="form-control" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {activeOrMaturedAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.accountNumber} ({a.kind}) — {a.memberName} · {displayFormat.calendarValue(a.maturityDate)}
                  </option>
                ))}
              </select>
            </label>
            <label className="workspace-field">
              <span>{copy.customerTraceKindLabel}</span>
              <select className="form-control" value={settlementType} onChange={(e) => setSettlementType(e.target.value as typeof settlementType)}>
                <option value="MATURITY">{copy.uiSettleNormal}</option>
                <option value="PREMATURE_CLOSURE">{copy.uiSettlePremature}</option>
                <option value="DECEASED_CLAIM">{copy.uiSettleDeceased}</option>
              </select>
            </label>
            <label className="workspace-field">
              <span>{copy.opsValueDate}</span>
              <input type="date" className="form-control" value={requestedDate} onChange={(e) => setRequestedDate(e.target.value)} />
            </label>
            {v2DeathQuote && (
              <label className="workspace-field nidhi-span-2"><span>{copy.uiV2DeathSelectApproved}</span>
                <select className="form-control" value={verifiedClaim?.id ?? ''} onChange={event => setDeathClaimId(event.target.value)}>
                  <option value="">{copy.customerNone}</option>
                  {approvedDeathClaims.map(claim => <option key={claim.id} value={claim.id}>{claim.deathDate} · {claim.bankReference ?? copy.uiClaimResolution}</option>)}
                </select>
              </label>
            )}
            {settlementType === 'DECEASED_CLAIM' && !v2DeathQuote && (
              <>
                <label className="workspace-field"><span>{copy.uiClaimantNameLabel}</span>
                  <input className="form-control" value={claimantName} onChange={(e) => setClaimantName(e.target.value)} /></label>
                <label className="workspace-field"><span>{copy.uiClaimantRelationLabel}</span>
                  <input className="form-control" value={claimantRelation} onChange={(e) => setClaimantRelation(e.target.value)} /></label>
              </>
            )}
          </div>

          <dl className="nidhi-kpi-grid-4">
            <div className="nidhi-kpi-tile"><dt>{copy.uiPrincipalLabel}</dt><dd>{selectedAccount ? formatDepositInr(selectedAccount.postedPrincipal) : '—'}</dd></div>
            <div className="nidhi-kpi-tile"><dt>{copy.uiLienStatusLabel}</dt><dd><StatusBadge status={selectedAccount?.encumbered ? 'BLOCKED' : 'APPROVED'} label={selectedAccount?.encumbered ? copy.uiLienActive : copy.uiLienClear} /></dd></div>
            <div className="nidhi-kpi-tile"><dt>{d.maturityDateLabel}</dt><dd>{selectedAccount?.maturityDate ?? '—'}</dd></div>
            <div className="nidhi-kpi-tile"><dt>{d.maturityInstructionLabel}</dt><dd>{selectedAccount ? formatMaturityInstruction(copy, selectedAccount.maturityInstruction ?? '') : '—'}</dd></div>
          </dl>

          <div className="workspace-row-actions nidhi-modal-split-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setQuoteModalOpen(false)}>{copy.uiCancel}</button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !accountId || Boolean(selectedAccount?.encumbered) || !data.activePolicyVersionId ||
                Boolean(v2DeathQuote && (!verifiedClaim || !data.deathClaims.enabled))}
              onClick={async () => {
                const res = await runCommand({
                  command: 'quoteSettlement',
                  accountId,
                  requestKey: `settle-${Date.now().toString(36)}`,
                  settlementType,
                  requestedDate,
                  businessDate,
                  policyVersionId: data.activePolicyVersionId,
                  ...(v2DeathQuote ? { deathClaimId: verifiedClaim?.id } :
                    settlementType === 'DECEASED_CLAIM' && claimantName.trim() ? { claimantName: claimantName.trim(), claimantRelation: claimantRelation.trim() || 'Nominee' } : {}),
                }, { successMessage: d.approvalRecordedBadge });
                if (res) {
                  setLastQuoted(res);
                  setQuoteModalOpen(false);
                }
              }}
            >
              {d.quoteSettlementBtn}
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
