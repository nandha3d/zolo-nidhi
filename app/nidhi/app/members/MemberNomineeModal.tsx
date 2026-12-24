'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  ActionButton,
  ActionLink,
  EmptyState,
  InlineNotice,
  ModalDialog,
  SectionTabs,
  StatusBadge,
} from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_MEMBERS_API_PATH } from '@/lib/nidhi/edition';
import type { OnboardingAccess } from '@/lib/nidhi/membership/onboarding';
import type {
  getNomineeWorkspace,
  NomineeEvidencePurpose,
  NomineePersonRole,
} from '@/lib/nidhi/membership/nomineeWorkspace';
import { documentLabel, membersHref, stageLabel, type Labels } from './onboardingUi';
import type { MemberModalTarget } from './MemberExitModal';

type WorkspaceData = Awaited<ReturnType<typeof getNomineeWorkspace>>;
type RevisionView = WorkspaceData['revisions'][number];
type NomineeModalTab = 'summary' | 'edit' | 'evidence' | 'history';

interface DraftNomineeRow {
  localKey: string;
  nomineeRef?: string;
  nomineeName: string;
  relationship: string;
  dateOfBirth: string;
  contactPhone: string;
  contactEmail: string;
  contactAddress: string;
  identityType: '' | 'PAN' | 'AADHAAR_LAST4' | 'PASSPORT' | 'DRIVING_LICENSE' | 'VOTER_ID';
  identityRef: string;
  sharePct: string;
  guardianRef?: string;
  guardianName: string;
  guardianRelation: string;
  guardianDob: string;
  guardianPhone: string;
  guardianIdentityType: '' | 'PAN' | 'AADHAAR_LAST4' | 'PASSPORT' | 'DRIVING_LICENSE' | 'VOTER_ID';
  guardianIdentityRef: string;
}

function calcAgeYears(dob: string, refDate: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || !/^\d{4}-\d{2}-\d{2}$/.test(refDate)) return null;
  if (dob > refDate) return -1;
  return (
    Number(refDate.slice(0, 4)) -
    Number(dob.slice(0, 4)) -
    (refDate.slice(5) < dob.slice(5) ? 1 : 0)
  );
}

function createEmptyNominee(index: number, sharePct = '100'): DraftNomineeRow {
  return {
    localKey: `new-${Date.now()}-${index}`,
    nomineeName: '',
    relationship: 'spouse',
    dateOfBirth: '',
    contactPhone: '',
    contactEmail: '',
    contactAddress: '',
    identityType: 'AADHAAR_LAST4',
    identityRef: '',
    sharePct,
    guardianName: '',
    guardianRelation: '',
    guardianDob: '',
    guardianPhone: '',
    guardianIdentityType: 'AADHAAR_LAST4',
    guardianIdentityRef: '',
  };
}

function mapRevisionToDraft(rev: RevisionView | null | undefined, today: string) {
  if (!rev) {
    return {
      revision: undefined as string | undefined,
      scopeType: 'MEMBER' as 'MEMBER' | 'ACCOUNT',
      depositAccountId: '',
      effectiveFrom: today,
      declarationAccepted: false,
      rows: [createEmptyNominee(0, '100')],
    };
  }
  return {
    revision: rev.status === 'DRAFT' ? rev.revision : undefined,
    scopeType: rev.scopeType,
    depositAccountId: rev.depositAccountId ?? '',
    effectiveFrom: rev.effectiveFrom || today,
    declarationAccepted: rev.declarationAccepted,
    rows: rev.nominees.map((n, idx) => ({
      localKey: `${rev.revision}-${idx}`,
      nomineeRef: n.nomineeRef,
      nomineeName: n.nomineeName,
      relationship: n.relationship,
      dateOfBirth: n.dateOfBirth ?? '',
      contactPhone: n.contactPhone,
      contactEmail: n.contactEmail,
      contactAddress: n.contactAddress,
      identityType: (n.identityType as DraftNomineeRow['identityType']) || 'AADHAAR_LAST4',
      identityRef: '',
      sharePct: n.sharePct,
      guardianRef: n.guardianRef ?? undefined,
      guardianName: n.guardianName,
      guardianRelation: n.guardianRelation,
      guardianDob: n.guardianDob,
      guardianPhone: n.guardianPhone,
      guardianIdentityType: (n.guardianIdentityType as DraftNomineeRow['guardianIdentityType']) || 'AADHAAR_LAST4',
      guardianIdentityRef: '',
    })),
  };
}

function friendlyNomineeError(code: string, copy: Labels): string {
  const nw = copy.nomineeWorkspace;
  switch (code) {
    case 'NIDHI_NOMINEE_DISTRIBUTION': return nw.errShareTotal;
    case 'NIDHI_NOMINEE_DOB_INVALID': return nw.errInvalidDob;
    case 'NIDHI_NOMINEE_GUARDIAN_REQUIRED': return nw.errGuardianRequired;
    case 'NIDHI_NOMINEE_GUARDIAN_PROOF_REQUIRED': return nw.errGuardianProofRequired;
    case 'NIDHI_NOMINEE_PROOF_REQUIRED': return nw.errNomineeProofRequired;
    case 'NIDHI_NOMINATION_DECLARATION_REQUIRED':
    case 'NIDHI_NOMINATION_DECLARATION_DOCUMENT_REQUIRED': return nw.errDeclarationRequired;
    case 'NIDHI_MEMBER_ID_NOT_NOMINEE_PROOF': return nw.errMemberIdExcluded;
    case 'NIDHI_EVIDENCE_CROSS_MEMBER_DENIED': return nw.errCrossMemberDenied;
    case 'NIDHI_SELF_APPROVAL_PROHIBITED': return nw.errSelfApprovalDenied;
    case 'NIDHI_NOMINEE_ALREADY_SUBMITTED': return nw.errAlreadySubmitted;
    case 'NIDHI_NOMINEE_ALREADY_VERIFIED':
    case 'NIDHI_NOMINEE_REVISION_STATE': return nw.errAlreadyVerified;
    case 'NIDHI_NOMINEE_EFFECTIVE_DATE_CONFLICT': return nw.errEffectiveDateConflict;
    case 'NIDHI_POLICY_AUTHORITY_DENIED':
    case 'NIDHI_BRANCH_AUTHORITY_REQUIRED': return nw.errAuthorityDenied;
    case 'NIDHI_WORKFLOW_COMPLIANCE_BLOCKED':
    case 'NIDHI_POLICY_DECISION_REQUIRED':
    case 'NIDHI_POLICY_MAKER_REQUIRED': return nw.errComplianceBlocked;
    case 'NIDHI_NOMINEE_REVISION_LOCKED': return nw.errRevisionLocked;
    case 'NIDHI_NOMINEE_EVIDENCE_INVALID': return nw.errEvidenceInvalid;
    default: return copy.readError;
  }
}

export default function MemberNomineeModal({
  open,
  onClose,
  member,
  copy,
  language,
  branch,
  scope,
  access,
  businessDate,
  onCompleted,
}: {
  open: boolean;
  onClose: () => void;
  member: MemberModalTarget | null;
  copy: Labels;
  language: string;
  branch: string;
  scope: string;
  access: OnboardingAccess;
  businessDate: string;
  onCompleted?: () => void;
}) {
  const router = useRouter();
  const m = copy.memberOnboarding;
  const nw = copy.nomineeWorkspace;

  const [tab, setTab] = useState<NomineeModalTab>('summary');
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string } | null>(null);

  const [draftRevision, setDraftRevision] = useState<string | undefined>(undefined);
  const [scopeType, setScopeType] = useState<'MEMBER' | 'ACCOUNT'>('MEMBER');
  const [depositAccountId, setDepositAccountId] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(businessDate);
  const [declarationAccepted, setDeclarationAccepted] = useState(false);
  const [rows, setRows] = useState<DraftNomineeRow[]>([createEmptyNominee(0, '100')]);

  const [selectedSlot, setSelectedSlot] = useState<{
    purpose: NomineeEvidencePurpose;
    personRole: NomineePersonRole;
    personRef: string;
    label: string;
  } | null>(null);
  const [uploadDocType, setUploadDocType] = useState('AADHAAR_LAST4');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [reuseSourceKey, setReuseSourceKey] = useState('');
  const [checkerRemarks, setCheckerRemarks] = useState('');

  const applyDraft = useCallback(
    (nextData: WorkspaceData) => {
      const target = nextData.activePendingRevision ?? nextData.currentVerifiedRevision;
      const mapped = mapRevisionToDraft(target, businessDate);
      setDraftRevision(mapped.revision);
      setScopeType(mapped.scopeType);
      setDepositAccountId(mapped.depositAccountId);
      setEffectiveFrom(mapped.effectiveFrom);
      setDeclarationAccepted(mapped.declarationAccepted);
      setRows(mapped.rows);
    },
    [businessDate],
  );

  const loadWorkspace = useCallback(
    async (memberId: string, syncForm: boolean) => {
      const res = await fetch(
        `${NIDHI_CUSTOMER_MEMBERS_API_PATH}?branch=${encodeURIComponent(branch)}&nomineeWorkspace=1&memberId=${encodeURIComponent(memberId)}`,
        { cache: 'no-store' },
      );
      const body = await res.json().catch(() => null);
      if (!res.ok || Boolean(body?.error) || !body?.data) {
        const err = typeof body?.error === 'string' ? body.error : body?.error?.code;
        throw new Error(err || copy.readError);
      }
      const nextData = body.data as WorkspaceData;
      setData(nextData);
      if (syncForm) applyDraft(nextData);
      return nextData;
    },
    [branch, copy.readError, applyDraft],
  );

  useEffect(() => {
    if (!open || !member) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setData(null);
      setNotice(null);
      setSelectedSlot(null);
      setCheckerRemarks('');
      setTab('summary');
      try {
        await loadWorkspace(member.id, true);
      } catch (err) {
        if (!cancelled) setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, member, loadWorkspace, copy.readError]);

  const dates = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }), [language]);
  const totalAllocation = useMemo(
    () => rows.reduce((sum, r) => sum + (Number.parseFloat(r.sharePct) || 0), 0),
    [rows],
  );
  const allocationValid = Math.abs(totalAllocation - 100) < 0.005;

  const activeRevision = useMemo(() => {
    if (!data) return null;
    if (draftRevision) {
      return data.revisions.find((r) => r.revision === draftRevision) ?? data.activePendingRevision ?? data.currentVerifiedRevision;
    }
    return data.activePendingRevision ?? data.currentVerifiedRevision ?? data.revisions[0] ?? null;
  }, [data, draftRevision]);

  const waitingForChecker = Boolean(
    data?.activePendingRevision && ['SUBMITTED', 'IN_REVIEW'].includes(data.activePendingRevision.status),
  );
  const canCheckerAct = Boolean(
    access === 'checker' && activeRevision && ['SUBMITTED', 'IN_REVIEW'].includes(activeRevision.status),
  );
  const canMakerEdit = access === 'maker' && !waitingForChecker;

  async function runJsonCommand(payload: Record<string, unknown>) {
    if (!data) return null;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`${NIDHI_CUSTOMER_MEMBERS_API_PATH}?branch=${encodeURIComponent(branch)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || Boolean(body?.error) || !body?.data) {
        const code = String(
          (typeof body?.error === 'string' ? body.error : body?.error?.code) ?? 'NIDHI_MEMBER_COMMAND_FAILED',
        );
        setNotice({ error: true, message: friendlyNomineeError(code, copy) });
        return null;
      }
      return body.data;
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveDraft(): Promise<string | null> {
    if (!data) return null;
    const saved = await runJsonCommand({
      command: 'saveNomineeDraft',
      memberProfileId: data.member.id,
      ...(draftRevision ? { revision: draftRevision } : {}),
      scopeType,
      ...(scopeType === 'ACCOUNT' && depositAccountId ? { depositAccountId } : {}),
      effectiveFrom,
      declarationAccepted,
      nominees: rows.map((r, idx) => ({
        nomineeRef: r.nomineeRef || `nom-${idx + 1}`,
        nomineeName: r.nomineeName.trim(),
        relationship: r.relationship.trim().toLowerCase(),
        dateOfBirth: r.dateOfBirth,
        contactPhone: r.contactPhone.trim(),
        contactEmail: r.contactEmail.trim(),
        contactAddress: r.contactAddress.trim(),
        ...(r.identityType ? { identityType: r.identityType } : {}),
        identityRef: r.identityRef.trim(),
        sharePct: r.sharePct.trim(),
        guardianName: r.guardianName.trim(),
        guardianRelation: r.guardianRelation.trim(),
        guardianDob: r.guardianDob,
        guardianPhone: r.guardianPhone.trim(),
        ...(r.guardianIdentityType ? { guardianIdentityType: r.guardianIdentityType } : {}),
        guardianIdentityRef: r.guardianIdentityRef.trim(),
      })),
    });
    if (!saved) return null;
    setDraftRevision(saved.revision);
    setNotice({ error: false, message: nw.draftSavedMsg });
    await loadWorkspace(data.member.id, false);
    router.refresh();
    return saved.revision as string;
  }

  async function handleSubmitForReview() {
    if (!data) return;
    const savedRev = await handleSaveDraft();
    if (!savedRev) return;
    const res = await runJsonCommand({
      command: 'submitNomineeRevision',
      memberProfileId: data.member.id,
      revision: savedRev,
      declarationAccepted,
    });
    if (res) {
      setNotice({ error: false, message: nw.submittedForReviewMsg });
      setTab('summary');
      await loadWorkspace(data.member.id, true);
      router.refresh();
      onCompleted?.();
    }
  }

  async function handleUploadEvidence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || !selectedSlot || !uploadFile) return;
    setBusy(true);
    setNotice(null);
    try {
      const targetRev = draftRevision ?? (await handleSaveDraft() ?? undefined);
      if (!targetRev) return;
      const formData = new FormData();
      formData.set('kind', 'nomineeWorkspace');
      formData.set(
        'meta',
        JSON.stringify({
          memberProfileId: data.member.id,
          revision: targetRev,
          evidencePurpose: selectedSlot.purpose,
          personRole: selectedSlot.personRole,
          personRef: selectedSlot.personRef,
          documentType: uploadDocType,
        }),
      );
      formData.set('proof', uploadFile);
      const res = await fetch(`${NIDHI_CUSTOMER_MEMBERS_API_PATH}?branch=${encodeURIComponent(branch)}`, {
        method: 'POST',
        body: formData,
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || Boolean(body?.error) || !body?.data) {
        const code = String(
          (typeof body?.error === 'string' ? body.error : body?.error?.code) ?? 'NIDHI_NOMINEE_PROOF_UPLOAD_FAILED',
        );
        setNotice({ error: true, message: friendlyNomineeError(code, copy) });
        return;
      }
      setUploadFile(null);
      setSelectedSlot(null);
      setNotice({ error: false, message: nw.evidenceUploadedMsg });
      await loadWorkspace(data.member.id, false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleReuseExisting() {
    if (!data || !selectedSlot || !reuseSourceKey) return;
    const [sourceKind, sourceId] = reuseSourceKey.split(':') as ['ENCRYPTED_EVIDENCE' | 'NOMINEE_PROOF', string];
    const sourceDoc = data.eligibleExistingDocuments.find((d) => d.sourceKind === sourceKind && d.sourceId === sourceId);
    if (!sourceDoc) return;
    const targetRev = draftRevision ?? (await handleSaveDraft() ?? undefined);
    if (!targetRev) return;
    const res = await runJsonCommand({
      command: 'reuseExistingNomineeEvidence',
      memberProfileId: data.member.id,
      revision: targetRev,
      evidencePurpose: selectedSlot.purpose,
      personRole: selectedSlot.personRole,
      personRef: selectedSlot.personRef,
      documentType: sourceDoc.documentType || 'NOMINEE_PROOF',
      sourceKind,
      sourceId,
    });
    if (res) {
      setReuseSourceKey('');
      setSelectedSlot(null);
      setNotice({ error: false, message: nw.evidenceReusedMsg });
      await loadWorkspace(data.member.id, false);
      router.refresh();
    }
  }

  async function handleCheckerReview(outcome: 'verify' | 'return' | 'reject') {
    if (!data || !activeRevision) return;
    const res = await runJsonCommand({
      command: 'reviewNomineeRevision',
      memberProfileId: data.member.id,
      revision: activeRevision.revision,
      outcome,
      remarks: checkerRemarks.trim(),
      ...(activeRevision.workflowRequestId ? { workflowRequestId: activeRevision.workflowRequestId } : {}),
    });
    if (res) {
      setCheckerRemarks('');
      setNotice({
        error: false,
        message: outcome === 'verify' ? nw.verifiedSuccessMsg : outcome === 'return' ? nw.returnedSuccessMsg : nw.rejectedSuccessMsg,
      });
      await loadWorkspace(data.member.id, true);
      router.refresh();
      onCompleted?.();
    }
  }

  const evidenceDownloadUrl = (linkId: string) =>
    `${NIDHI_CUSTOMER_MEMBERS_API_PATH}?branch=${encodeURIComponent(branch)}&nomineeEvidence=1&memberId=${encodeURIComponent(data?.member.id ?? '')}&linkId=${encodeURIComponent(linkId)}&download=1`;

  return (
    <ModalDialog
      open={open && Boolean(member)}
      onClose={onClose}
      variant="standard"
      size="lg"
      icon="family_restroom"
      title={copy.customerNomineesTitle}
      subtitle={member ? `${member.name} · ${member.memberNumber}` : undefined}
      closeLabel={copy.uiClose}
      headerExtra={
        member ? (
          <ActionLink
            href={membersHref(scope, { view: 'nominees', memberId: member.id })}
            variant="outline-pill"
            size="sm"
            icon="open_in_new"
          >
            {copy.memberModalOpenFullBtn}
          </ActionLink>
        ) : undefined
      }
      footer={
        <>
          <ActionButton type="button" variant="outline-pill" size="sm" onClick={onClose}>
            {copy.uiClose}
          </ActionButton>
          {tab === 'edit' && canMakerEdit && (
            <div className="nidhi-member-row-actions">
              <ActionButton type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void handleSaveDraft()}>
                {nw.saveDraftBtn}
              </ActionButton>
              <ActionButton
                type="button"
                variant="primary-pill"
                size="sm"
                icon="send"
                disabled={busy || !allocationValid || !declarationAccepted}
                onClick={() => void handleSubmitForReview()}
              >
                {copy.wp28SubmitForReviewBtn}
              </ActionButton>
            </div>
          )}
        </>
      }
    >
      <div className="nidhi-modal--compact workspace-stack">
        {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}

        {loading || !data ? (
          loading ? (
            <div className="nidhi-modal-loading">
              <span className="material-icons-outlined" aria-hidden="true">hourglass_top</span>
              <span>{copy.memberModalLoading}</span>
            </div>
          ) : null
        ) : (
          <>
            <SectionTabs
              ariaLabel={copy.customerNomineesTitle}
              activeTab={tab}
              onChange={setTab}
              tabs={[
                { id: 'summary', label: copy.memberModalTabSummary, icon: 'dashboard' },
                ...(canMakerEdit ? [{ id: 'edit' as const, label: copy.memberModalTabEdit, icon: 'edit' }] : []),
                { id: 'evidence', label: copy.memberModalTabEvidence, icon: 'attach_file', count: activeRevision?.evidenceLinks.length ?? 0 },
                { id: 'history', label: copy.memberModalTabHistory, icon: 'history', count: data.revisions.length },
              ]}
            />

            {tab === 'summary' && (
              <div className="workspace-stack">
                <div className="nidhi-compact-stat-row nidhi-compact-stat-row--4">
                  <div className="nidhi-compact-stat-tile">
                    <span className="nidhi-compact-stat-tile__label">{nw.currentRevisionLabel}</span>
                    <strong className="nidhi-compact-stat-tile__value">
                      {activeRevision ? `${activeRevision.nominationRef} (#${activeRevision.revisionNumber})` : '—'}
                    </strong>
                  </div>
                  <div className="nidhi-compact-stat-tile">
                    <span className="nidhi-compact-stat-tile__label">{nw.verificationStatusLabel}</span>
                    <strong className="nidhi-compact-stat-tile__value">{activeRevision?.status ?? nw.statusNone}</strong>
                  </div>
                  <div className="nidhi-compact-stat-tile">
                    <span className="nidhi-compact-stat-tile__label">{copy.membership}</span>
                    <strong className="nidhi-compact-stat-tile__value">{stageLabel(copy, data.member.membershipStatus)}</strong>
                  </div>
                  <div className="nidhi-compact-stat-tile">
                    <span className="nidhi-compact-stat-tile__label">{nw.complianceChecksLabel}</span>
                    <strong className="nidhi-compact-stat-tile__value">
                      {activeRevision ? `${activeRevision.checksPassed} / ${activeRevision.checksTotal}` : '—'}
                    </strong>
                  </div>
                </div>

                {waitingForChecker && access === 'maker' && (
                  <InlineNotice tone="info" message={nw.waitingForCheckerBody} />
                )}

                {activeRevision && activeRevision.nominees.length > 0 ? (
                  <ul className="nidhi-modal-list">
                    {activeRevision.nominees.map((nom) => (
                      <li key={nom.id} className="nidhi-modal-list__row">
                        <div className="nidhi-modal-list__main">
                          <strong>{nom.nomineeName}</strong>
                          <small>
                            {`${nom.relationship} · ${nom.sharePct}%`}
                            {nom.dateOfBirth ? ` · ${nom.dateOfBirth}` : ''}
                            {nom.isMinor && nom.guardianName ? ` · ${m.guardianName}: ${nom.guardianName}` : ''}
                          </small>
                        </div>
                        <StatusBadge
                          status={activeRevision.status}
                          label={activeRevision.status}
                          tone={activeRevision.status === 'VERIFIED' ? 'success' : activeRevision.status === 'RETURNED' || activeRevision.status === 'REJECTED' ? 'danger' : 'warning'}
                          size="sm"
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState icon="family_restroom" title={m.empty} />
                )}

                {canMakerEdit && (
                  <div className="nidhi-member-row-actions">
                    <ActionButton type="button" variant="primary-pill" size="sm" icon="edit" onClick={() => setTab('edit')}>
                      {data.currentVerifiedRevision ? nw.createReplacementBtn : nw.editDraftBtn}
                    </ActionButton>
                  </div>
                )}

                {canCheckerAct && (
                  <div className="workspace-stack">
                    <label className="workspace-field">
                      <span>{copy.notesLabel}</span>
                      <input
                        className="form-control"
                        value={checkerRemarks}
                        maxLength={500}
                        placeholder={copy.wp28ReturnReasonRequired}
                        onChange={(e) => setCheckerRemarks(e.target.value)}
                      />
                    </label>
                    <div className="nidhi-member-row-actions">
                      <ActionButton
                        type="button"
                        variant="outline-pill"
                        size="sm"
                        disabled={busy || checkerRemarks.trim().length < 8}
                        onClick={() => void handleCheckerReview('return')}
                      >
                        {nw.returnForCorrectionBtn}
                      </ActionButton>
                      <ActionButton
                        type="button"
                        variant="outline-pill"
                        size="sm"
                        disabled={busy || checkerRemarks.trim().length < 8}
                        onClick={() => void handleCheckerReview('reject')}
                      >
                        {nw.rejectNominationBtn}
                      </ActionButton>
                      <ActionButton
                        type="button"
                        variant="primary-pill"
                        size="sm"
                        icon="verified"
                        disabled={busy || checkerRemarks.trim().length < 8}
                        onClick={() => void handleCheckerReview('verify')}
                      >
                        {copy.customerVerifyNomineesBtn}
                      </ActionButton>
                    </div>
                  </div>
                )}
              </div>
            )}

            {tab === 'edit' && canMakerEdit && (
              <div className="workspace-stack">
                <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
                  <label className="workspace-field">
                    <span>{nw.scopeTypeLabel}</span>
                    <select className="form-control" value={scopeType} onChange={(e) => setScopeType(e.target.value as 'MEMBER' | 'ACCOUNT')}>
                      <option value="MEMBER">{nw.scopeMemberOption}</option>
                      <option value="ACCOUNT">{nw.scopeAccountOption}</option>
                    </select>
                  </label>
                  {scopeType === 'ACCOUNT' && (
                    <label className="workspace-field">
                      <span>{nw.depositAccountLabel}</span>
                      <select className="form-control" value={depositAccountId} onChange={(e) => setDepositAccountId(e.target.value)}>
                        <option value="">{copy.selectPlaceholder}</option>
                        {data.depositAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>{`${acc.accountNumber} (${acc.kind})`}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="workspace-field">
                    <span>{nw.effectiveFromLabel}</span>
                    <input type="date" className="form-control" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
                  </label>
                </div>

                {rows.map((row, idx) => {
                  const age = calcAgeYears(row.dateOfBirth, effectiveFrom || businessDate);
                  const isMinor = age !== null && age >= 0 && age < data.policy.nomineeAdultAge;
                  const patch = (key: keyof DraftNomineeRow, val: string) =>
                    setRows((prev) => prev.map((r) => (r.localKey === row.localKey ? { ...r, [key]: val } : r)));
                  return (
                    <fieldset key={row.localKey} className="nidhi-modal-fieldset">
                      <legend>{`${copy.customerNomineesTitle} #${idx + 1}${isMinor ? ` (${copy.customerMinorFlagLabel})` : ''}`}</legend>
                      <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
                        <label className="workspace-field">
                          <span>{m.nomineeName}</span>
                          <input className="form-control" value={row.nomineeName} onChange={(e) => patch('nomineeName', e.target.value)} />
                        </label>
                        <label className="workspace-field">
                          <span>{copy.customerRelationshipLabel}</span>
                          <input className="form-control" value={row.relationship} onChange={(e) => patch('relationship', e.target.value)} />
                        </label>
                        <label className="workspace-field">
                          <span>{copy.customerDobLabel}</span>
                          <input type="date" className="form-control" value={row.dateOfBirth} onChange={(e) => patch('dateOfBirth', e.target.value)} />
                        </label>
                        <label className="workspace-field">
                          <span>{copy.customerSharePctLabel}</span>
                          <input type="number" min="0.01" max="100" step="0.01" className="form-control" value={row.sharePct} onChange={(e) => patch('sharePct', e.target.value)} />
                        </label>
                        <label className="workspace-field">
                          <span>{m.phone}</span>
                          <input type="tel" className="form-control" value={row.contactPhone} onChange={(e) => patch('contactPhone', e.target.value)} />
                        </label>
                        <label className="workspace-field">
                          <span>{m.docType}</span>
                          <select className="form-control" value={row.identityType} onChange={(e) => patch('identityType', e.target.value)}>
                            <option value="AADHAAR_LAST4">{documentLabel(copy, 'AADHAAR_LAST4')}</option>
                            <option value="PAN">{documentLabel(copy, 'PAN')}</option>
                            <option value="PASSPORT">{documentLabel(copy, 'PASSPORT')}</option>
                            <option value="DRIVING_LICENSE">{documentLabel(copy, 'DRIVING_LICENSE')}</option>
                            <option value="VOTER_ID">{documentLabel(copy, 'VOTER_ID')}</option>
                          </select>
                        </label>
                        <label className="workspace-field">
                          <span>{m.docRef}</span>
                          <input className="form-control" value={row.identityRef} maxLength={40} onChange={(e) => patch('identityRef', e.target.value)} />
                        </label>
                        {isMinor && (
                          <>
                            <label className="workspace-field">
                              <span>{m.guardianName}</span>
                              <input className="form-control" value={row.guardianName} onChange={(e) => patch('guardianName', e.target.value)} />
                            </label>
                            <label className="workspace-field">
                              <span>{copy.nomineeGuardianRelationLabel}</span>
                              <input className="form-control" value={row.guardianRelation} onChange={(e) => patch('guardianRelation', e.target.value)} />
                            </label>
                          </>
                        )}
                      </div>
                      {rows.length > 1 && (
                        <div className="nidhi-section-gap-top">
                          <ActionButton
                            type="button"
                            variant="outline-pill"
                            size="sm"
                            onClick={() => setRows((prev) => prev.filter((r) => r.localKey !== row.localKey))}
                          >
                            {m.removeNominee}
                          </ActionButton>
                        </div>
                      )}
                    </fieldset>
                  );
                })}

                <div className="nidhi-modal-check-row">
                  <label className="member-check">
                    <input
                      type="checkbox"
                      checked={declarationAccepted}
                      onChange={(e) => setDeclarationAccepted(e.target.checked)}
                    />
                    <span>{nw.declarationCheckboxLabel}</span>
                  </label>
                  <div className="nidhi-member-row-actions">
                    <StatusBadge
                      status={allocationValid ? 'APPROVED' : 'PENDING'}
                      label={`${nw.allocationTotalLabel}: ${totalAllocation.toFixed(2)}%`}
                      tone={allocationValid ? 'success' : 'danger'}
                      size="sm"
                    />
                    <ActionButton
                      type="button"
                      variant="outline-pill"
                      size="sm"
                      icon="add"
                      onClick={() => setRows((prev) => [...prev, createEmptyNominee(prev.length, '')])}
                    >
                      {m.addNominee}
                    </ActionButton>
                  </div>
                </div>
              </div>
            )}

            {tab === 'evidence' && (
              <div className="workspace-stack">
                {canMakerEdit && activeRevision && activeRevision.checklist.length > 0 ? (
                  <ul className="nidhi-modal-list">
                    {activeRevision.checklist.map((slot) => (
                      <li key={slot.slotKey} className="nidhi-modal-list__row">
                        <div className="nidhi-modal-list__main">
                          <strong>{`${slot.personLabel} · ${slot.evidencePurpose}`}</strong>
                          <small>{slot.fileName ? `${slot.fileName} (${slot.uploadStatus})` : slot.reason}</small>
                        </div>
                        <div className="nidhi-member-row-actions">
                          <StatusBadge
                            status={slot.satisfied ? 'APPROVED' : 'PENDING'}
                            label={slot.satisfied ? m.complete : m.required}
                            tone={slot.satisfied ? 'success' : 'warning'}
                            size="sm"
                          />
                          <ActionButton
                            type="button"
                            variant="outline-pill"
                            size="sm"
                            onClick={() =>
                              setSelectedSlot({
                                purpose: slot.evidencePurpose,
                                personRole: slot.personRole,
                                personRef: slot.personRef,
                                label: slot.personLabel,
                              })
                            }
                          >
                            {slot.linkedEvidenceId ? m.replace : nw.attachEvidenceBtn}
                          </ActionButton>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : activeRevision && activeRevision.evidenceLinks.length > 0 ? (
                  <ul className="nidhi-modal-list">
                    {activeRevision.evidenceLinks.map((ev) => (
                      <li key={ev.id} className="nidhi-modal-list__row">
                        <div className="nidhi-modal-list__main">
                          <strong>{ev.fileName}</strong>
                          <small>{`${ev.documentType} · ${ev.evidencePurpose} · ${ev.uploadStatus}`}</small>
                        </div>
                        <ActionLink href={evidenceDownloadUrl(ev.id)} variant="outline-pill" size="sm" icon="download">
                          {m.download}
                        </ActionLink>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState icon="attach_file" title={nw.noEvidenceLinkedMsg} />
                )}

                {selectedSlot && (
                  <div className="nidhi-modal-fieldset workspace-stack">
                    {data.eligibleExistingDocuments.filter((d) => d.eligiblePurposes.includes(selectedSlot.purpose)).length > 0 && (
                      <div className="nidhi-compact-form-grid nidhi-compact-form-grid--2">
                        <label className="workspace-field">
                          <span>{nw.selectExistingEvidenceLabel}</span>
                          <select className="form-control" value={reuseSourceKey} onChange={(e) => setReuseSourceKey(e.target.value)}>
                            <option value="">{copy.selectPlaceholder}</option>
                            {data.eligibleExistingDocuments
                              .filter((d) => d.eligiblePurposes.includes(selectedSlot.purpose))
                              .map((d) => (
                                <option key={`${d.sourceKind}:${d.sourceId}`} value={`${d.sourceKind}:${d.sourceId}`}>
                                  {d.label}
                                </option>
                              ))}
                          </select>
                        </label>
                        <ActionButton type="button" variant="secondary" size="sm" disabled={busy || !reuseSourceKey} onClick={() => void handleReuseExisting()}>
                          {nw.reuseExistingBtn}
                        </ActionButton>
                      </div>
                    )}
                    <form className="nidhi-compact-form-grid nidhi-compact-form-grid--3" onSubmit={handleUploadEvidence}>
                      <label className="workspace-field">
                        <span>{m.docType}</span>
                        <select className="form-control" value={uploadDocType} onChange={(e) => setUploadDocType(e.target.value)}>
                          <option value="AADHAAR_LAST4">{documentLabel(copy, 'AADHAAR_LAST4')}</option>
                          <option value="PAN">{documentLabel(copy, 'PAN')}</option>
                          <option value="PASSPORT">{documentLabel(copy, 'PASSPORT')}</option>
                          <option value="NOMINEE_PROOF">{documentLabel(copy, 'NOMINEE_PROOF')}</option>
                        </select>
                      </label>
                      <label className="workspace-field">
                        <span>{nw.uploadSupportingDocLabel}</span>
                        <input
                          type="file"
                          className="form-control"
                          accept="application/pdf,image/png,image/jpeg"
                          required
                          onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                        />
                      </label>
                      <div className="nidhi-member-row-actions">
                        <ActionButton type="submit" variant="primary-pill" size="sm" disabled={busy || !uploadFile}>
                          {nw.uploadSupportingDocBtn}
                        </ActionButton>
                        <ActionButton type="button" variant="outline-pill" size="sm" onClick={() => setSelectedSlot(null)}>
                          {copy.cancelButton}
                        </ActionButton>
                      </div>
                    </form>
                  </div>
                )}
              </div>
            )}

            {tab === 'history' && (
              data.revisions.length === 0 ? (
                <EmptyState icon="history" title={m.empty} />
              ) : (
                <ul className="nidhi-modal-list">
                  {data.revisions.map((rev) => (
                    <li key={rev.revision} className="nidhi-modal-list__row">
                      <div className="nidhi-modal-list__main">
                        <strong>{`${rev.nominationRef} · R${rev.revisionNumber} · ${rev.totalSharePct}%`}</strong>
                        <small>
                          {`${rev.makerName} · ${rev.effectiveFrom}`}
                          {rev.checkerName ? ` · ${rev.checkerName}` : ''}
                          {rev.reviewedAt ? ` (${dates.format(new Date(rev.reviewedAt))})` : ''}
                        </small>
                      </div>
                      <StatusBadge
                        status={rev.status}
                        label={rev.status}
                        tone={rev.status === 'VERIFIED' ? 'success' : rev.status === 'RETURNED' || rev.status === 'REJECTED' ? 'danger' : 'warning'}
                        size="sm"
                      />
                    </li>
                  ))}
                </ul>
              )
            )}
          </>
        )}
      </div>
    </ModalDialog>
  );
}
