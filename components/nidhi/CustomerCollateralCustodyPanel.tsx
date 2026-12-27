'use client';

import { useState, type FormEvent } from 'react';
import { ActionButton, InlineNotice, ModalDialog } from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_LENDING_API_PATH } from '@/lib/nidhi/edition';
import { useRouter } from 'next/navigation';
import type { en } from '@/i18n/en';
import type { CollateralCustodyRecord } from '@/lib/nidhi/collateralCustody';

type LifecycleApprovalRow = {
  id: string;
  entityType: string;
  entityId: string;
  requestedById: string;
  reviewNote: string;
  createdAt: string;
};

type LendingLoanRow = {
  id: string;
  loanId: string;
  loanCode: string;
  memberNumber: string;
  memberName: string;
  collateralClass: string;
  principal: string;
  outstandingPrincipal: string;
  status: string;
};

type Props = {
  activeBranchId: string;
  copy: typeof en.nidhi;
  reviewerRole: 'maker' | 'checker' | null;
  ready: boolean;
  businessDate: string;
  approvedMembers: { id: string; customerId: string; memberNumber: string; name: string }[];
  loans: LendingLoanRow[];
  custodyRecords: CollateralCustodyRecord[];
  pendingApprovals: LifecycleApprovalRow[];
  runCommand: (payload: Record<string, unknown>, onSuccessMessage?: string) => Promise<Record<string, unknown> | null>;
};

export default function CustomerCollateralCustodyPanel({
  activeBranchId,
  copy,
  reviewerRole,
  ready,
  businessDate,
  approvedMembers,
  loans,
  custodyRecords,
  pendingApprovals,
  runCommand,
}: Props) {
  const [quotePreview, setQuotePreview] = useState<string | null>(null);
  const [quoteHash, setQuoteHash] = useState<string>('');
  const [foreclosureLoanId, setForeclosureLoanId] = useState<string>('');
  const router = useRouter();
  const [metal, setMetal] = useState('GOLD');
  const [intake, setIntake] = useState<'metal' | 'property'>();
  const [intakeFailed, setIntakeFailed] = useState(false);
  const [packet, setPacket] = useState<CollateralCustodyRecord>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [downloaded, setDownloaded] = useState(false);

  async function handleProof(form?: FormData) {
    if (!packet || pending) return;
    setPending(true);
    setFailed(false);
    try {
      const headers = { 'x-branch-id': activeBranchId };
      if (form) {
        form.set('barcode', packet.barcode);
        const response = await fetch(NIDHI_CUSTOMER_LENDING_API_PATH, { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error();
        router.refresh();
        setPacket(undefined);
      } else if (packet.evidenceRevision) {
        const query = new URLSearchParams({ evidenceCategory: 'COLLATERAL', subjectRef: packet.barcode, revision: packet.evidenceRevision });
        const response = await fetch(`${NIDHI_CUSTOMER_LENDING_API_PATH}?${query}`, { headers });
        if (!response.ok) throw new Error();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(await response.blob());
        link.download = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? packet.barcode;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 0);
        setDownloaded(true);
      }
    } catch { setFailed(true); } finally { setPending(false); }
  }

  async function handleGoldIntake(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const manualOverride = String(fd.get('manualOverridePct') ?? '').trim();
    const overrideEvidence = String(fd.get('overrideEvidenceHash') ?? '').trim();
    const result = await runCommand(
      {
        command: 'intakeGoldCollateral',
        customerId: String(fd.get('customerId') ?? ''),
        metalType: String(fd.get('metalType') ?? 'GOLD'),
        packetBarcode: String(fd.get('packetBarcode') ?? '').trim(),
        grossWeightGrams: String(fd.get('grossWeightGrams') ?? '').trim(),
        netWeightGrams: String(fd.get('netWeightGrams') ?? '').trim(),
        ...(metal === 'SILVER' ? { silverFineness: Number(fd.get('silverFineness')) } : { purityKarat: Number(fd.get('purityKarat')) }),
        marketRatePerGram: String(fd.get('marketRatePerGram') ?? '').trim(),
        rateSource: String(fd.get('rateSource') ?? '').trim(),
        ...(manualOverride ? { manualOverridePct: manualOverride } : {}),
        ...(overrideEvidence ? { overrideEvidenceHash: overrideEvidence } : {}),
        vaultLocation: String(fd.get('vaultLocation') ?? '').trim(),
        itemSummary: String(fd.get('itemSummary') ?? '').trim(),
      },
      copy.collateralAppraisalTitle,
    );
    setIntakeFailed(!result);
    if (result) setIntake(undefined);
  }

  async function handlePropertyIntake(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const result = await runCommand(
      {
        command: 'intakePropertyCollateral',
        customerId: String(fd.get('customerId') ?? ''),
        packetBarcode: String(fd.get('packetBarcode') ?? '').trim(),
        propertyType: String(fd.get('propertyType') ?? 'RESIDENTIAL'),
        titleNumber: String(fd.get('titleNumber') ?? '').trim(),
        address: String(fd.get('address') ?? '').trim(),
        ownerName: String(fd.get('ownerName') ?? '').trim(),
        valuationAmount: String(fd.get('valuationAmount') ?? '').trim(),
        valuationDate: String(fd.get('valuationDate') ?? ''),
        encumbranceClear: fd.get('encumbranceClear') === 'on',
        vaultLocation: String(fd.get('vaultLocation') ?? '').trim(),
      },
      copy.collateralAppraisalTitle,
    );
    setIntakeFailed(!result);
    if (result) setIntake(undefined);
  }

  async function handleForeclosureQuote(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const loanId = String(fd.get('loanId') ?? '');
    const res = await runCommand({
      command: 'quoteForeclosure',
      loanId,
      asOfDate: String(fd.get('asOfDate') ?? businessDate),
      accruedInterest: String(fd.get('accruedInterest') ?? '0.00').trim(),
      permittedCharges: String(fd.get('permittedCharges') ?? '0.00').trim(),
    });
    if (res && typeof res.totalPayable === 'string' && typeof res.quoteHash === 'string') {
      setForeclosureLoanId(loanId);
      setQuoteHash(res.quoteHash);
      setQuotePreview(`${res.loanCode}: INR ${res.totalPayable} (hash ${res.quoteHash.slice(0, 12)}…)`);
    }
  }

  return (
    <div className="workspace-stack">
      {packet && <ModalDialog open title={copy.securityProof} subtitle={packet.barcode} icon="description"
        closeLabel={copy.uiClose} onClose={() => { if (!pending) setPacket(undefined); }}>
        <div className="workspace-stack">
          <InlineNotice tone="info" message={copy.securityReview} />
          {failed && <InlineNotice tone="danger" message={copy.memberOnboarding.fileError} />}
          {reviewerRole === 'maker' ? <form className="workspace-stack" onSubmit={e => {
            e.preventDefault();
            void handleProof(new FormData(e.currentTarget));
          }}>
            <label className="workspace-field">{copy.customerEvidenceDocumentRef}
              <input className="form-control" name="revision" maxLength={64} required />
            </label>
            <label className="workspace-field">{copy.securityProof}
              <input className="form-control" name="proof" type="file" required />
            </label>
            <ActionButton type="submit" disabled={pending}>{copy.customerEvidenceSubmit}</ActionButton>
          </form> : <>
            <ActionButton disabled={pending} onClick={() => void handleProof()}>{copy.uiDownload} · {packet.evidenceRevision}</ActionButton>
            <ActionButton disabled={pending || !downloaded} onClick={async () => {
              setPending(true);
              const result = await runCommand({ command: 'verifyLoanSecurity', barcode: packet.barcode,
                revision: packet.evidenceRevision }, copy.customerEvidenceVerified);
              setPending(false);
              if (result) setPacket(undefined);
              else setFailed(true);
            }}>{copy.customerEvidenceVerify}</ActionButton>
          </>}
        </div>
      </ModalDialog>}
      <section className="card workspace-panel">
        <div className="card-header">
          <h3>{copy.collateralAppraisalTitle}</h3>
        </div>
        {reviewerRole === 'maker' && approvedMembers.length > 0 && (
          <div className="workspace-stack">
            <div className="workspace-form-actions">
              <ActionButton size="sm" onClick={() => { setIntakeFailed(false); setIntake('metal'); }}>{copy.securityMetal}</ActionButton>
              <ActionButton size="sm" onClick={() => { setIntakeFailed(false); setIntake('property'); }}>{copy.securityProperty}</ActionButton>
            </div>
            {intake && <ModalDialog open size="lg" title={intake === 'metal' ? copy.securityMetal : copy.securityProperty}
              onClose={() => setIntake(undefined)} closeLabel={copy.uiClose} icon="account_balance">
            {intakeFailed && <InlineNotice tone="danger" message={copy.readError} />}
            {intake === 'metal' ? <form className="workspace-form-grid" onSubmit={handleGoldIntake}>
              <label className="workspace-field">
                <span>{copy.members}</span>
                <select name="customerId" className="form-control" required>
                  {approvedMembers.map((m) => (
                    <option key={m.customerId} value={m.customerId}>
                      {m.memberNumber} — {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.collateralClass}</span>
                <select name="metalType" className="form-control" value={metal} onChange={e => setMetal(e.target.value)}>
                  <option value="GOLD">{copy.securityGold}</option>
                  <option value="SILVER">{copy.securitySilver}</option>
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.packetBarcodeLabel}</span>
                <input name="packetBarcode" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.vaultLocationLabel}</span>
                <input name="vaultLocation" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.securityGross}</span>
                <input name="grossWeightGrams" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.securityNet}</span>
                <input name="netWeightGrams" className="form-control" required />
              </label>
              <label className="workspace-field">
                {metal === 'SILVER' ? <><span>{copy.securitySilverPurity}</span>
                  <input name="silverFineness" type="number" min={1} max={1000} className="form-control" required /></> :
                <><span>{copy.securityGoldPurity}</span>
                <input name="purityKarat" type="number" min={1} max={24} className="form-control" required /></>}
              </label>
              <label className="workspace-field">
                <span>{metal === 'SILVER' ? copy.securitySilverRate : copy.securityGoldRate}</span>
                <input name="marketRatePerGram" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.securitySource}</span>
                <input name="rateSource" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.securitySummary}</span>
                <input name="itemSummary" className="form-control" required />
              </label>
              <button type="submit" className="btn btn-primary" disabled={!ready}>
                {copy.collateralAppraisalTitle}
              </button>
            </form> : <form className="workspace-form-grid" onSubmit={handlePropertyIntake}>
              <label className="workspace-field">
                <span>{copy.members}</span>
                <select name="customerId" className="form-control" required>
                  {approvedMembers.map((m) => (
                    <option key={m.customerId} value={m.customerId}>
                      {m.memberNumber} — {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.packetBarcodeLabel}</span>
                <input name="packetBarcode" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.securityType}</span>
                <select name="propertyType" className="form-control" defaultValue="RESIDENTIAL">
                  <option value="RESIDENTIAL">{copy.securityResidential}</option>
                  <option value="COMMERCIAL">{copy.securityCommercial}</option>
                  <option value="LAND">{copy.securityLand}</option>
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.securityTitle}</span>
                <input name="titleNumber" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.securityOwner}</span>
                <input name="ownerName" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.securityAddress}</span>
                <input name="address" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.opsValueDate}</span>
                <input name="valuationDate" type="date" max={businessDate} className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.securityValue}</span>
                <input name="valuationAmount" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.vaultLocationLabel}</span>
                <input name="vaultLocation" className="form-control" required />
              </label>
              <label className="workspace-field">
                <span>{copy.securityClear}</span>
                <input name="encumbranceClear" type="checkbox" required />
              </label>
              <button type="submit" className="btn btn-secondary" disabled={!ready}>
                {copy.securityProperty}
              </button>
            </form>}
            </ModalDialog>}
          </div>
        )}

        <div className="table-container workspace-subtable">
          <table className="table">
            <thead>
              <tr>
                <th>{copy.packetBarcodeLabel}</th>
                <th>{copy.collateralClass}</th>
                <th>{copy.vaultLocationLabel}</th>
                <th>{copy.securityValue}</th>
                <th>Status</th>
                <th>{copy.uiActions}</th>
              </tr>
            </thead>
            <tbody>
              {custodyRecords.length === 0 ? (
                <tr><td colSpan={6}>{copy.noMembers}</td></tr>
              ) : custodyRecords.map((rec) => (
                <tr key={rec.barcode}>
                  <td><code>{rec.barcode}</code></td>
                  <td>{rec.metalType ?? rec.collateralClass}</td>
                  <td>{rec.vaultLocation}</td>
                  <td>{rec.marketValue} (Max {rec.maxLoanable})</td>
                  <td>{rec.status}{rec.coverageBreach ? ' • LTV BREACH' : ''}</td>
                  <td>
                    {rec.securityEvidenceId && <span>{copy.customerEvidenceVerified}</span>}
                    {rec.status === 'IN_CUSTODY' && !rec.securityEvidenceId && !rec.discrepancyFlagged && !rec.coverageBreach &&
                      (reviewerRole === 'maker' || (reviewerRole === 'checker' && rec.evidenceRevision)) &&
                      <ActionButton size="sm" disabled={!ready} onClick={() => {
                        setFailed(false); setDownloaded(false); setPacket(rec);
                      }}>{reviewerRole === 'maker' ? copy.securityProof : copy.customerReviewEvidence}</ActionButton>}
                    {reviewerRole === 'checker' && rec.status === 'INTAKE' && !rec.custodyVerified && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={!ready}
                        onClick={() => runCommand({ command: 'acceptDualCustody', barcode: rec.barcode }, copy.dualCustodyVerifyAction)}
                      >
                        {copy.dualCustodyVerifyAction}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card workspace-panel">
        <div className="card-header">
          <h3>{copy.foreclosureQuoteAction} &amp; {copy.loanWriteOffAction}</h3>
        </div>
        {quotePreview && <InlineNotice tone="success" message={quotePreview} />}
        {loans.length > 0 && reviewerRole && (
          <form className="workspace-form-grid" onSubmit={handleForeclosureQuote}>
            <label className="workspace-field">
              <span>Loan</span>
              <select name="loanId" className="form-control" required>
                {loans.map((l) => (
                  <option key={l.loanId} value={l.loanId}>
                    {l.loanCode} — {l.memberName} ({l.outstandingPrincipal})
                  </option>
                ))}
              </select>
            </label>
            <label className="workspace-field">
              <span>As Of Date</span>
              <input name="asOfDate" type="date" className="form-control" defaultValue={businessDate} required />
            </label>
            <label className="workspace-field">
              <span>Accrued Interest</span>
              <input name="accruedInterest" className="form-control" defaultValue="0.00" />
            </label>
            <label className="workspace-field">
              <span>Permitted Charges</span>
              <input name="permittedCharges" className="form-control" defaultValue="0.00" />
            </label>
            <button type="submit" className="btn btn-secondary" disabled={!ready}>
              {copy.foreclosureQuoteAction}
            </button>
            {reviewerRole === 'checker' && quoteHash && foreclosureLoanId && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={!ready}
                onClick={() =>
                  runCommand(
                    {
                      command: 'executeForeclosure',
                      loanId: foreclosureLoanId,
                      asOfDate: businessDate,
                      accruedInterest: '0.00',
                      permittedCharges: '0.00',
                      quoteHash,
                      paymentMode: 'BANK_TRANSFER',
                    },
                    copy.executeForeclosureAction,
                  )
                }
              >
                {copy.executeForeclosureAction}
              </button>
            )}
          </form>
        )}

        {pendingApprovals.length > 0 && (
          <div className="table-container workspace-subtable">
            <table className="table">
              <thead>
                <tr>
                  <th>Entity</th>
                  <th>Ref</th>
                  <th>Note</th>
                  <th>{copy.uiActions}</th>
                </tr>
              </thead>
              <tbody>
                {pendingApprovals.map((app) => {
                  const approveCmd =
                    app.entityType === 'nidhi_collateral_release'
                      ? 'approveCollateralRelease'
                      : app.entityType === 'nidhi_collateral_disposal'
                        ? 'approveCollateralDisposal'
                        : app.entityType === 'nidhi_loan_write_off'
                          ? 'approveWriteOff'
                          : null;
                  return (
                    <tr key={app.id}>
                      <td>{app.entityType}</td>
                      <td><code>{app.entityId}</code></td>
                      <td>{app.reviewNote.slice(0, 80)}</td>
                      <td>
                        {reviewerRole === 'checker' && approveCmd && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={!ready}
                            onClick={() => runCommand({ command: approveCmd, approvalId: app.id }, approveCmd)}
                          >
                            {copy.approveButton}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
