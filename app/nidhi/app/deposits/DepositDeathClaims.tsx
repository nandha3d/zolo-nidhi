'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState, type FormEvent } from 'react';
import { ActionButton, ModalDialog, InlineNotice, PanelCard, StatusBadge } from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_WORKFLOWS_API_PATH } from '@/lib/nidhi/edition';
import EmbeddedComplianceSubmitter, { type RecordedPolicyDecisionResult } from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import type { DepositCommandRunner, DepositCopy, DepositsWorkspaceData } from './depositTypes';

type Claim = DepositsWorkspaceData['deathClaims']['claims'][number];
type Settlement = DepositsWorkspaceData['settlements'][number];

type CommonProps = {
  copy: DepositCopy;
  activeBranchId: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  busy: boolean;
  runCommand: DepositCommandRunner;
};

function claimDocuments(copy: DepositCopy) {
  return [
    { field: 'deathCertificateId', label: copy.uiV2DeathCertificate, category: 'DOCUMENT' },
    { field: 'claimantIdentityId', label: copy.uiV2DeathIdentity, category: 'KYC' },
    { field: 'entitlementEvidenceId', label: copy.uiV2DeathEntitlement, category: 'DOCUMENT' },
    { field: 'destinationEvidenceId', label: copy.uiV2DeathDestination, category: 'DOCUMENT' },
  ] as const;
}

function extendedClaimDocuments(copy: DepositCopy) {
  return {
    authority: { field: 'authorityEvidenceId', label: copy.uiClaimAuthorityEvidence, category: 'DOCUMENT' },
    tax: [
      { field: 'panEvidenceId', label: copy.uiClaimPanEvidence, category: 'KYC' },
      { field: 'taxReviewEvidenceId', label: copy.uiClaimTaxReviewEvidence, category: 'DOCUMENT' },
    ],
  } as const;
}

function claimEvidenceLinks(copy: DepositCopy, claim: Claim) {
  const docs = extendedClaimDocuments(copy);
  return [
    ...claimDocuments(copy).map(({ field, label }) => ({ id: claim[field], label })),
    ...(claim.entitlement ? [{ id: claim.entitlement.authorityEvidenceId, label: docs.authority.label }] : []),
    ...(claim.postMaturity ? [{ id: claim.postMaturity.evidenceId, label: copy.uiClaimMaturityEvidence }] : []),
    ...(claim.resolvedEntitlement ? [
      { id: claim.resolvedEntitlement.resolutionEvidenceId, label: docs.authority.label },
      ...(claim.resolvedEntitlement.withholding ? [{ id: claim.resolvedEntitlement.withholding.evidenceId, label: copy.uiClaimTaxReviewEvidence }] : []),
      ...claim.resolvedEntitlement.payees.flatMap(payee => [
        { id: payee.identityEvidenceId, label: copy.uiV2DeathIdentity },
        { id: payee.destinationEvidenceId, label: copy.uiV2DeathDestination },
        ...(payee.panEvidenceId ? [{ id: payee.panEvidenceId, label: copy.uiClaimPanEvidence }] : []),
      ]),
    ] : []),
    ...(claim.withholding ? docs.tax.map(({ field, label }) => ({ id: claim.withholding![field], label })) : []),
  ];
}

function fileBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.readAsDataURL(file);
  });
}

export function DepositDeathClaims({ copy, activeBranchId, businessDate, reviewerRole, busy, runCommand, data }: CommonProps & {
  data: DepositsWorkspaceData;
}) {
  const displayFormat = useWorkspaceFormats();
  const [create, setCreate] = useState(false);
  const [review, setReview] = useState<Claim | null>(null);
  const [notes, setNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(false);
  const [kind, setKind] = useState<'NOMINEE' | 'SURVIVOR' | 'LEGAL_HEIR' | 'RESOLUTION'>('NOMINEE');
  const [postMaturity, setPostMaturity] = useState(false);
  const [selectedAccount, setSelectedAccount] = useState('');
  const [payees, setPayees] = useState<string[]>([]);
  const [withholding, setWithholding] = useState(false);
  const [pendingUpload, setPendingUpload] = useState<Record<string, { checksum: string; id: string }>>({});
  const { claims, enabled, extendedEnabled, exceptionalEnabled, multiTaxEnabled } = data.deathClaims;
  const bookedLiabilities = data.settlements.filter(row => row.settlementType === 'MATURITY' &&
    (row.status === 'PAYMENT_PENDING' || row.status === 'UNCLAIMED'));
  const accounts = data.accounts.filter(account => account.isV2 &&
    ((account.status === 'active' && !account.encumbered) ||
      (exceptionalEnabled && postMaturity && bookedLiabilities.some(row => row.accountId === account.id))));
  const selected = accounts.find(account => account.id === selectedAccount);
  const booked = selected?.status === 'matured' ? bookedLiabilities.find(row => row.accountId === selected.id) : undefined;
  const claimantMembers = data.approvedMembers.filter(member => member.kycVerified);
  const candidates = accounts.flatMap(account =>
    data.deathClaims.nominees.filter(row => row.depositAccountId === account.id && row.nomineeName)
      .map(nominee => ({ account, nominee }))
  );
  if (!reviewerRole || (!enabled && !claims.length)) return null;

  const extraDocs = extendedClaimDocuments(copy);
  const resolved = kind === 'RESOLUTION';
  const splitTax = resolved && multiTaxEnabled && withholding && !booked;
  const docs = [...claimDocuments(copy), ...(kind === 'NOMINEE' ? [] : [extraDocs.authority]),
    ...(withholding && !resolved ? extraDocs.tax : splitTax ? [extraDocs.tax[1]] : []),
    ...(postMaturity ? [{ field: 'maturityEvidence', label: copy.uiClaimMaturityEvidence, category: 'DOCUMENT' }] : []),
  ];
  const uploadFields = [...docs, ...payees.flatMap(key => resolved ? [
    { field: `identity-${key}`, category: 'KYC' },
    { field: `destination-${key}`, category: 'DOCUMENT' },
    ...(splitTax ? [{ field: `pan-${key}`, category: 'KYC' }] : []),
  ] : [])];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const candidate = kind === 'NOMINEE' ? candidates.find(row => row.nominee.id === form.get('nomineeId')) : null;
    const account = candidate?.account ?? accounts.find(row => row.id === form.get('accountId'));
    if (!account || ((splitTax || !resolved && withholding) && !account.withholdingPolicyId) || (resolved && payees.length === 0)) {
      setUploadError(true);
      return;
    }
    setUploading(true);
    setUploadError(false);
    try {
      const saved: Record<string, string> = {};
      for (const { field, category } of uploadFields) {
        const file = form.get(field);
        if (!(file instanceof File) || !file.size) throw new Error();
        const key = `${account.id}:${field}`;
        const prior = pendingUpload[key];
        const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
        const checksum = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        if (prior?.checksum === checksum) {
          saved[field] = prior.id;
          continue;
        }
        const response = await fetch(NIDHI_CUSTOMER_WORKFLOWS_API_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-branch-id': activeBranchId },
          body: JSON.stringify({ command: 'attachEvidence', category, subjectRef: account.id,
            fileBase64: await fileBase64(file), mimeType: file.type, legalHold: true }),
        });
        const result = await response.json();
        if (!response.ok || typeof result.data?.evidenceId !== 'string') throw new Error();
        saved[field] = result.data.evidenceId;
        setPendingUpload(previous => ({ ...previous, [key]: { checksum, id: result.data.evidenceId } }));
      }
      const { authorityEvidenceId, panEvidenceId, taxReviewEvidenceId, maturityEvidence } = saved;
      const baseProof = Object.fromEntries(claimDocuments(copy).map(({ field }) => [field, saved[field]]));
      const beneficiaryMemberId = form.get('beneficiaryMemberId');
      const result = await runCommand({ command: 'proposeV2DeathClaim', accountId: account.id,
        ...(resolved ? { resolvedEntitlement: { resolutionEvidenceId: authorityEvidenceId,
          ...(splitTax ? { withholding: { policyId: account.withholdingPolicyId, evidenceId: taxReviewEvidenceId } } : {}), payees: payees.map(key => ({
          memberId: form.get(`member-${key}`), amount: form.get(`amount-${key}`),
          bankReference: form.get(`reference-${key}`),
          ...(splitTax ? { interest: form.get(`interest-${key}`), panEvidenceId: saved[`pan-${key}`] } : {}),
          identityEvidenceId: saved[`identity-${key}`], destinationEvidenceId: saved[`destination-${key}`],
        })) } } : candidate ? { nomineeId: candidate.nominee.id } : { entitlement: { kind, beneficiaryMemberId, authorityEvidenceId } }),
        ...(postMaturity ? { postMaturity: { evidenceId: maturityEvidence,
          ...(account.status === 'matured' ? { settlementId: bookedLiabilities.find(row => row.accountId === account.id)?.id } : {}),
        } } : {}),
        ...(withholding && !resolved ? { withholding: { beneficiaryMemberId, panEvidenceId, taxReviewEvidenceId, withholdingPolicyId: account.withholdingPolicyId } } : {}),
        requestKey: crypto.randomUUID(), deathDate: form.get('deathDate'),
        ...(!resolved ? { bankReference: form.get('bankReference') } : {}), ...baseProof }, { successMessage: copy.wp28AwaitingCheckerMsg });
      if (result) {
        setCreate(false);
        setPendingUpload({});
        setPayees([]);
        setSelectedAccount('');
        setPostMaturity(false);
        setKind('NOMINEE');
        setWithholding(false);
      } else {
        setUploadError(true);
      }
    } catch {
      setUploadError(true);
    } finally {
      setUploading(false);
    }
  }

  return <PanelCard variant="elevated" size="lg" icon="verified_user" title={copy.uiSettleDeceased}
    headerAction={reviewerRole === 'maker' && enabled && (candidates.length > 0 || ((extendedEnabled || exceptionalEnabled) && accounts.length > 0) || (exceptionalEnabled && bookedLiabilities.length > 0))
      ? <ActionButton size="sm" onClick={() => { setUploadError(false); setCreate(true); }}>{copy.uiV2DeathSubmit}</ActionButton>
      : undefined}>
    {claims.length > 0 ? <div className="nidhi-table-scroll"><table className="nidhi-table">
      <thead><tr><th>{copy.dep.depositAccountColLabel}</th><th>{copy.uiV2DeathDate}</th>
        <th>{copy.statusLabel}</th><th>{copy.customerActionsLabel}</th></tr></thead>
      <tbody>{claims.map(claim => <tr key={claim.id}>
        <td>{claim.accountNumber} · {claim.memberName}</td><td>{claim.deathDate}</td>
        <td><StatusBadge status={claim.status} label={claim.status === 'APPROVED' ? copy.wp28StageAuthorized : copy.wp28StageSubmitted} /></td>
        <td><ActionButton size="sm" variant="secondary" onClick={() => { setNotes(''); setReview(claim); }}>{copy.uiV2DeathReview}</ActionButton></td>
      </tr>)}</tbody>
    </table></div> : <InlineNotice tone="info" message={copy.customerNone} />}

    <ModalDialog open={create} title={copy.uiV2DeathSubmit} closeLabel={copy.uiClose} onClose={() => { if (!uploading) setCreate(false); }} size="lg">
      <form onSubmit={submit} className="workspace-stack">
        {uploadError && <InlineNotice tone="danger" message={copy.approvalError} />}
        <div className="nidhi-modal-grid-3">
          {(extendedEnabled || exceptionalEnabled) && <label className="workspace-field nidhi-span-2"><span>{copy.uiClaimEntitlementKind}</span>
            <select className="form-control" value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
              <option value="NOMINEE">{copy.customerNomineesTitle}</option>
              {extendedEnabled && <><option value="SURVIVOR">{copy.uiClaimSurvivor}</option><option value="LEGAL_HEIR">{copy.uiClaimLegalHeir}</option></>}
              {exceptionalEnabled && <option value="RESOLUTION">{copy.uiClaimResolution}</option>}
            </select>
          </label>}
          {exceptionalEnabled && <label className="workspace-field">
            <span>{copy.uiClaimMaturityEvidence}</span>
            <input type="checkbox" checked={postMaturity} onChange={event => setPostMaturity(event.target.checked)} />
          </label>}
          {kind === 'NOMINEE' ? <label className="workspace-field nidhi-span-2"><span>{copy.customerNomineesTitle}</span>
            <select className="form-control" name="nomineeId" required defaultValue="">
              <option value="">{copy.customerNone}</option>
              {candidates.map(({ account, nominee }) => <option value={nominee.id} key={nominee.id}>{account.accountNumber} · {nominee.nomineeName}</option>)}
            </select>
          </label> : <label className="workspace-field nidhi-span-2"><span>{copy.dep.depositAccountColLabel}</span>
            <select className="form-control" name="accountId" required value={selectedAccount} onChange={event => setSelectedAccount(event.target.value)}>
              <option value="">{copy.customerNone}</option>
              {accounts.map(account => <option value={account.id} key={account.id}>{account.accountNumber} · {account.memberName}</option>)}
            </select>
          </label>}
          {booked && <InlineNotice tone="info" message={`${copy.netPayable} · ${booked.netPayable}`} />}
          {((extendedEnabled && !resolved) || (multiTaxEnabled && resolved && !booked)) && <label className="workspace-field">
            <span>{copy.uiClaimWithholding}</span>
            <input type="checkbox" checked={withholding} onChange={event => setWithholding(event.target.checked)} />
          </label>}
          {!resolved && (kind !== 'NOMINEE' || withholding) && <label className="workspace-field nidhi-span-2"><span>{copy.uiClaimantNameLabel}</span>
            <select className="form-control" name="beneficiaryMemberId" required defaultValue="">
              <option value="">{copy.customerNone}</option>
              {claimantMembers.map(member =>
                <option value={member.id} key={member.id}>{member.name} · {member.memberNumber}</option>)}
            </select>
          </label>}
          <label className="workspace-field"><span>{copy.uiV2DeathDate}</span>
            <input name="deathDate" type="date" className="form-control" max={businessDate} required /></label>
          {!resolved && <label className="workspace-field nidhi-span-2"><span>{copy.uiV2DeathBankReference}</span>
            <input name="bankReference" className="form-control" required maxLength={128} /></label>}
          {docs.map(({ field, label }) => <label key={field} className="workspace-field"><span>{label}</span>
            <input type="file" name={field} className="form-control" accept="application/pdf,image/png,image/jpeg" required /></label>)}
        </div>
        {resolved && <>
          {payees.map(key => <PanelCard key={key} variant="outlined" size="sm" title={copy.uiClaimantNameLabel}
            headerAction={<ActionButton size="sm" variant="secondary" onClick={() => setPayees(previous => previous.filter(row => row !== key))}>{copy.uiClaimRemovePayee}</ActionButton>}>
            <div className="nidhi-modal-grid-3">
              <label className="workspace-field"><span>{copy.uiClaimantNameLabel}</span>
                <select name={`member-${key}`} className="form-control" required defaultValue="">
                  <option value="">{copy.customerNone}</option>
                  {claimantMembers.map(member => <option key={member.id} value={member.id}>{member.name} · {member.memberNumber}</option>)}
                </select>
              </label>
              <label className="workspace-field"><span>{splitTax ? copy.uiClaimGrossEntitlement : copy.netPayable}</span>
                <input name={`amount-${key}`} className="form-control" inputMode="decimal" required />
              </label>
              {splitTax && <>
                <label className="workspace-field"><span>{copy.grossInterest}</span>
                  <input name={`interest-${key}`} className="form-control" inputMode="decimal" required />
                </label>
                <label className="workspace-field"><span>{copy.uiClaimPanEvidence}</span>
                  <input name={`pan-${key}`} type="file" className="form-control" accept="application/pdf,image/png,image/jpeg" required />
                </label>
              </>}
              <label className="workspace-field"><span>{copy.uiV2DeathBankReference}</span>
                <input name={`reference-${key}`} className="form-control" required maxLength={128} />
              </label>
              <label className="workspace-field"><span>{copy.uiV2DeathIdentity}</span>
                <input name={`identity-${key}`} type="file" className="form-control" accept="application/pdf,image/png,image/jpeg" required />
              </label>
              <label className="workspace-field"><span>{copy.uiV2DeathDestination}</span>
                <input name={`destination-${key}`} type="file" className="form-control" accept="application/pdf,image/png,image/jpeg" required />
              </label>
            </div>
          </PanelCard>)}
          <ActionButton size="sm" variant="secondary" onClick={() => setPayees(previous => [...previous, crypto.randomUUID()])}>{copy.uiClaimAddPayee}</ActionButton>
        </>}
        <ActionButton type="submit" disabled={uploading || busy || (resolved && !payees.length)} size="sm">{copy.uiV2DeathSubmit}</ActionButton>
      </form>
    </ModalDialog>
    {review && <ModalDialog open title={copy.uiV2DeathReview} closeLabel={copy.uiClose} onClose={() => setReview(null)} size="md">
      <div className="workspace-stack">
        <p>{review.accountNumber} · {review.memberName} · {review.deathDate}</p>
        <p>{[review.beneficiaryName ?? review.nomineeName, review.entitlement
          ? review.entitlement.kind === 'SURVIVOR' ? copy.uiClaimSurvivor : copy.uiClaimLegalHeir
          : review.nomineeRelationship].filter(Boolean).join(' · ') || copy.customerNone}</p>
        {review.bankReference && <p>{copy.uiV2DeathBankReference} · {review.bankReference}</p>}
        {review.resolvedEntitlement && <ul>{review.resolvedEntitlement.payees.map(payee => <li key={payee.memberId}>
          {review.payeeNames.find(entry => entry.memberId === payee.memberId)?.name ?? copy.customerNone} · {displayFormat.value(payee.amount)} · {payee.bankReference}{payee.interest !== undefined && <> · {copy.grossInterest} {payee.interest}</>}
        </li>)}</ul>}
        <ul>{claimEvidenceLinks(copy, review).map(({ id, label }) => <li key={id}><a className="nidhi-cell-link" target="_blank" rel="noreferrer"
          href={`${NIDHI_CUSTOMER_WORKFLOWS_API_PATH}?${new URLSearchParams({ branch: activeBranchId, artifactId: id })}`}>{label}</a></li>)}</ul>
        {reviewerRole === 'checker' && review.status === 'PENDING' && <>
          <label className="workspace-field"><span>{copy.notesLabel}</span>
            <textarea className="form-control" value={notes} onChange={event => setNotes(event.target.value)} maxLength={500} /></label>
          <div className="workspace-row-actions">
            {(['APPROVE', 'REJECT'] as const).map(action => <ActionButton key={action} size="sm"
              variant={action === 'APPROVE' ? 'primary-pill' : 'secondary'}
              disabled={busy || notes.trim().length < 8 || (action === 'APPROVE' && !enabled)}
              onClick={async () => {
                const result = await runCommand({ command: 'reviewV2DeathClaim', claimId: review.id, action, notes }, { successMessage: copy.dep.approvalRecordedBadge });
                if (result) setReview(null);
              }}>{action === 'APPROVE' ? copy.approveButton : copy.rejectButton}</ActionButton>)}
          </div>
        </>}
      </div>
    </ModalDialog>}
  </PanelCard>;
}

export function DepositSettlementModal({ copy, activeBranchId, reviewerRole, busy, runCommand, claim,
  settlement, bankLine, bankLines, selectBankLine, close }: CommonProps & {
  claim?: Claim;
  settlement: Settlement;
  bankLine: Pick<DepositsWorkspaceData['bankLines'][number], 'id' | 'postingDate' | 'reference' | 'valueDate' | 'amount'> | undefined;
  bankLines: DepositsWorkspaceData['bankLines'];
  selectBankLine: (id: string) => void;
  close: () => void;
}) {
  const displayFormat = useWorkspaceFormats();
  const [failed, setFailed] = useState(false);
  const [first, setFirst] = useState<RecordedPolicyDecisionResult>();
  const [liability, setLiability] = useState<RecordedPolicyDecisionResult>();
  const payable = settlement.status === 'PAYMENT_PENDING' || settlement.status === 'UNCLAIMED';
  const selectedPayee = claim?.resolvedEntitlement?.payees.find(payee => payee.bankReference === bankLine?.reference);
  const valueDate = payable
    ? (claim && (claim.resolvedEntitlement || claim.postMaturity?.settlementId) ? bankLine?.valueDate ?? bankLine?.postingDate : bankLine?.postingDate) // normal payouts match posting date
    : settlement.businessDate;
  const target = { settlementId: settlement.id, businessDate: valueDate };
  const evidence = claim ? claimEvidenceLinks(copy, claim).map(({ id }) => id) : undefined;
  return <ModalDialog open title={claim ? copy.uiSettleDeceased : copy.wp28OpApproveSettlement} subtitle={settlement.accountNumber} closeLabel={copy.uiClose} onClose={close} size="lg">
    <div className="workspace-stack">
      {!claim && <InlineNotice tone="info" message={[settlement.kind, settlement.requestedDate, copy.netPayable, settlement.netPayable].join(' · ')} />}
      {claim && settlement.beneficiaryTaxes.length > 0 && <PanelCard variant="outlined" size="sm" title={copy.uiClaimWithholding}>
        <ul>{settlement.beneficiaryTaxes.map(payee => <li key={payee.memberId}>
          {claim.payeeNames.find(row => row.memberId === payee.memberId)?.name ?? copy.customerNone} · {payee.bankReference}
          <div>{copy.uiClaimGrossEntitlement} {displayFormat.value(payee.gross)} · {copy.uiClaimWithholding} {displayFormat.value(payee.tax)} · {copy.netPayable} {displayFormat.value(payee.net)}</div>
        </li>)}</ul>
      </PanelCard>}
      {!claim && settlement.payoutReference && <InlineNotice tone="info"
        message={copy.customerBankLineLabel + ' · ' + settlement.payoutReference} />}
      {payable && !claim && !bankLines.length && <InlineNotice tone="warning" message={copy.customerBankLineLabel + ' · ' + copy.customerNone} />}
      {payable && claim && !bankLine && <InlineNotice tone="info" message={`${copy.customerBankLineLabel} · ${claim.bankReference ?? claim.resolvedEntitlement?.payees.map(payee => payee.bankReference).join(', ') ?? ''}`} />}
      {payable && bankLines.length > (claim ? 1 : 0) && <label className="workspace-field"><span>{copy.customerBankLineLabel}</span>
        <select className="form-control" value={bankLine?.id ?? ''} onChange={event => { setFirst(undefined); selectBankLine(event.target.value); }}>
          {!claim && <option value="">{copy.customerNone}</option>}
          {bankLines.map(line => <option key={line.id} value={line.id}>{line.reference} · {line.valueDate ?? line.postingDate} · {displayFormat.value(line.amount)} · {line.bankLabel}</option>)}
        </select>
      </label>}
      <EmbeddedComplianceSubmitter key={bankLine?.id ?? settlement.id} copy={copy} activeBranchId={activeBranchId} reviewerRole={reviewerRole}
        title={payable ? copy.dep.approveSettlementBtn : claim ? copy.uiV2DeathReview : copy.wp28OpApproveSettlement}
        businessRef={settlement.accountNumber}
        targetKind={payable ? 'maturityPayout' : 'approveSettlement'}
        target={payable ? bankLine ? { ...target, settlementLineId: bankLine.id } : null : target}
        amount={payable ? bankLine?.amount ?? settlement.netPayable : settlement.netPayable} memberName={claim && selectedPayee ? claim.payeeNames.find(row => row.memberId === selectedPayee.memberId)?.name ?? claim.memberName : claim?.memberName} linkedEvidenceIds={evidence} onRecorded={setFirst} />
      {!payable && <EmbeddedComplianceSubmitter copy={copy} activeBranchId={activeBranchId} reviewerRole={reviewerRole}
        title={copy.wp28OpSettlementLiability} targetKind="settlementLiability" target={{ ...target, postingKind: 'matured' }}
        amount={settlement.netPayable} businessRef={settlement.accountNumber} memberName={claim?.memberName} linkedEvidenceIds={evidence} onRecorded={setLiability} />}
      {failed && <InlineNotice tone="danger" message={copy.readError} />}
      {reviewerRole === 'checker' && <ActionButton size="sm" disabled={busy || !first || (payable ? !bankLine : !liability)}
        onClick={async () => {
          setFailed(false);
          const result = await runCommand(payable ? {
            command: 'settleMaturityPayout', ...target, settlementLineId: bankLine?.id, decisionId: first?.id, workflowRequestId: first?.workflowRequestId,
          } : { command: 'executeSettlement', ...target, expectedQuoteHash: settlement.quoteHash,
            decisionId: first?.id, workflowRequestId: first?.workflowRequestId, approvalDecisionId: liability?.id }, { successMessage: copy.dep.approvalRecordedBadge });
          if (result) close();
          else setFailed(true);
        }}>{copy.wp28ExecuteApprovedBtn}</ActionButton>}
    </div>
  </ModalDialog>;
}
