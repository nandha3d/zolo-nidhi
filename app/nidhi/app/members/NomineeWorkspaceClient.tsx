'use client';

import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import {
  ActionButton,
  ActionLink,
  EmptyState,
  InlineNotice,
  ModalDialog,
  PageHeader,
  PanelCard,
  StatusBadge,
  type UiTone,
} from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_MEMBERS_API_PATH } from '@/lib/nidhi/edition';
import type { OnboardingAccess } from '@/lib/nidhi/membership/onboarding';
import type {
  getNomineeWorkspace,
  NomineeEvidencePurpose,
  NomineePersonRole,
} from '@/lib/nidhi/membership/nomineeWorkspace';
import { documentLabel, membersHref, stageLabel, type Labels } from './onboardingUi';

type WorkspaceData = Awaited<ReturnType<typeof getNomineeWorkspace>>;
type RevisionView = WorkspaceData['revisions'][number];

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
  const years =
    Number(refDate.slice(0, 4)) -
    Number(dob.slice(0, 4)) -
    (refDate.slice(5) < dob.slice(5) ? 1 : 0);
  return years;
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

function mapRevisionToDraft(rev: RevisionView | null | undefined, today: string): {
  revision?: string;
  scopeType: 'MEMBER' | 'ACCOUNT';
  depositAccountId: string;
  effectiveFrom: string;
  declarationAccepted: boolean;
  rows: DraftNomineeRow[];
} {
  if (!rev) {
    return {
      scopeType: 'MEMBER',
      depositAccountId: '',
      effectiveFrom: today,
      declarationAccepted: false,
      rows: [createEmptyNominee(0, '100')],
    };
  }
  const editableExisting = rev.status === 'DRAFT' ? rev.revision : undefined;
  return {
    revision: editableExisting,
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
    case 'NIDHI_NOMINEE_DISTRIBUTION':
      return nw.errShareTotal;
    case 'NIDHI_NOMINEE_DOB_INVALID':
      return nw.errInvalidDob;
    case 'NIDHI_NOMINEE_GUARDIAN_REQUIRED':
      return nw.errGuardianRequired;
    case 'NIDHI_NOMINEE_GUARDIAN_PROOF_REQUIRED':
      return nw.errGuardianProofRequired;
    case 'NIDHI_NOMINEE_PROOF_REQUIRED':
      return nw.errNomineeProofRequired;
    case 'NIDHI_NOMINATION_DECLARATION_REQUIRED':
    case 'NIDHI_NOMINATION_DECLARATION_DOCUMENT_REQUIRED':
      return nw.errDeclarationRequired;
    case 'NIDHI_MEMBER_ID_NOT_NOMINEE_PROOF':
      return nw.errMemberIdExcluded;
    case 'NIDHI_EVIDENCE_CROSS_MEMBER_DENIED':
      return nw.errCrossMemberDenied;
    case 'NIDHI_SELF_APPROVAL_PROHIBITED':
      return nw.errSelfApprovalDenied;
    case 'NIDHI_NOMINEE_ALREADY_SUBMITTED':
      return nw.errAlreadySubmitted;
    case 'NIDHI_NOMINEE_ALREADY_VERIFIED':
    case 'NIDHI_NOMINEE_REVISION_STATE':
      return nw.errAlreadyVerified;
    case 'NIDHI_NOMINEE_EFFECTIVE_DATE_CONFLICT':
      return nw.errEffectiveDateConflict;
    case 'NIDHI_POLICY_AUTHORITY_DENIED':
    case 'NIDHI_BRANCH_AUTHORITY_REQUIRED':
      return nw.errAuthorityDenied;
    case 'NIDHI_WORKFLOW_COMPLIANCE_BLOCKED':
    case 'NIDHI_POLICY_DECISION_REQUIRED':
    case 'NIDHI_POLICY_MAKER_REQUIRED':
      return nw.errComplianceBlocked;
    case 'NIDHI_NOMINEE_REVISION_LOCKED':
      return nw.errRevisionLocked;
    case 'NIDHI_NOMINEE_EVIDENCE_INVALID':
      return nw.errEvidenceInvalid;
    default:
      return copy.readError;
  }
}

export default function NomineeWorkspaceClient({
  initialData,
  copy,
  language,
  branch,
  scope,
  access,
  businessDate,
}: {
  initialData: WorkspaceData;
  copy: Labels;
  language: string;
  branch: string;
  scope: string;
  access: OnboardingAccess;
  businessDate: string;
}) {
  const router = useRouter();
  const m = copy.memberOnboarding;
  const nw = copy.nomineeWorkspace;

  const [data, setData] = useState<WorkspaceData>(initialData);
  const initialDraft = mapRevisionToDraft(
    initialData.activePendingRevision ?? initialData.currentVerifiedRevision,
    businessDate,
  );
  const [editing, setEditing] = useState<boolean>(
    access === 'maker' &&
      (!initialData.activePendingRevision ||
        ['DRAFT', 'RETURNED'].includes(initialData.activePendingRevision.status)),
  );
  const [showVerifiedModal, setShowVerifiedModal] = useState(false);

  const [draftRevision, setDraftRevision] = useState<string | undefined>(initialDraft.revision);
  const [scopeType, setScopeType] = useState<'MEMBER' | 'ACCOUNT'>(initialDraft.scopeType);
  const [depositAccountId, setDepositAccountId] = useState<string>(initialDraft.depositAccountId);
  const [effectiveFrom, setEffectiveFrom] = useState<string>(initialDraft.effectiveFrom);
  const [declarationAccepted, setDeclarationAccepted] = useState<boolean>(initialDraft.declarationAccepted);
  const [rows, setRows] = useState<DraftNomineeRow[]>(initialDraft.rows);

  const [selectedSlot, setSelectedSlot] = useState<{
    purpose: NomineeEvidencePurpose;
    personRole: NomineePersonRole;
    personRef: string;
    label: string;
  } | null>(null);
  const [uploadDocType, setUploadDocType] = useState<string>('AADHAAR_LAST4');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [reuseSourceKey, setReuseSourceKey] = useState<string>('');

  const [checkerRemarks, setCheckerRemarks] = useState('');
  const [previewLinkId, setPreviewLinkId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const dates = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }), [language]);
  const totalAllocation = useMemo(
    () => rows.reduce((sum, r) => sum + (Number.parseFloat(r.sharePct) || 0), 0),
    [rows],
  );
  const allocationValid = Math.abs(totalAllocation - 100) < 0.005;

  const activeRevision = useMemo(() => {
    if (draftRevision) {
      return data.revisions.find((r) => r.revision === draftRevision) ?? data.activePendingRevision ?? data.currentVerifiedRevision;
    }
    return data.activePendingRevision ?? data.currentVerifiedRevision ?? data.revisions[0] ?? null;
  }, [data, draftRevision]);

  const waitingForChecker = Boolean(
    data.activePendingRevision && ['SUBMITTED', 'IN_REVIEW'].includes(data.activePendingRevision.status),
  );
  const canCheckerAct = Boolean(
    access === 'checker' &&
      activeRevision &&
      ['SUBMITTED', 'IN_REVIEW'].includes(activeRevision.status),
  );

  async function refreshWorkspace(syncForm = false) {
    const res = await fetch(
      `${NIDHI_CUSTOMER_MEMBERS_API_PATH}?branch=${encodeURIComponent(branch)}&nomineeWorkspace=1&memberId=${encodeURIComponent(data.member.id)}`,
      { cache: 'no-store' },
    );
    const body = await res.json().catch(() => null);
    if (!res.ok || Boolean(body?.error) || !body?.data) return;
    const nextData = body.data as WorkspaceData;
    setData(nextData);
    if (syncForm) {
      const target = nextData.activePendingRevision ?? nextData.currentVerifiedRevision;
      const mapped = mapRevisionToDraft(target, businessDate);
      setDraftRevision(mapped.revision);
      setScopeType(mapped.scopeType);
      setDepositAccountId(mapped.depositAccountId);
      setEffectiveFrom(mapped.effectiveFrom);
      setDeclarationAccepted(mapped.declarationAccepted);
      setRows(mapped.rows);
    }
    router.refresh();
  }

  async function runJsonCommand(payload: Record<string, unknown>) {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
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
        if (
          code === 'NIDHI_NOMINEE_ALREADY_VERIFIED' ||
          code === 'NIDHI_NOMINEE_ALREADY_SUBMITTED' ||
          code === 'NIDHI_NOMINEE_REVISION_LOCKED' ||
          code === 'NIDHI_NOMINEE_REVISION_STATE'
        ) {
          await refreshWorkspace(true).catch(() => null);
        }
        setErrorMsg(friendlyNomineeError(code, copy));
        return null;
      }
      return body.data;
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveDraft(): Promise<string | null> {
    const saved = await runJsonCommand({
      command: 'saveNomineeDraft',
      memberProfileId: data.member.id,
      ...(draftRevision ? { revision: draftRevision } : {}),
      scopeType,
      ...(scopeType === 'ACCOUNT' && depositAccountId ? { depositAccountId } : {}),
      effectiveFrom,
      declarationAccepted,
      nominees: rows.map((r, idx) => ({
        ...(r.nomineeRef ? { nomineeRef: r.nomineeRef } : { nomineeRef: `nom-${idx + 1}` }),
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
    setStatusMsg(nw.draftSavedMsg);
    await refreshWorkspace(false);
    return saved.revision as string;
  }

  async function handleUploadEvidence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSlot || !uploadFile) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      let targetRev = draftRevision;
      if (!targetRev) {
        targetRev = await handleSaveDraft() ?? undefined;
        if (!targetRev) return;
      }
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
        const code =
          (typeof body?.error === 'string' ? body.error : body?.error?.code) ?? 'NIDHI_NOMINEE_PROOF_UPLOAD_FAILED';
        setErrorMsg(friendlyNomineeError(String(code), copy));
        return;
      }
      setUploadFile(null);
      setSelectedSlot(null);
      setStatusMsg(nw.evidenceUploadedMsg);
      await refreshWorkspace(false);
    } finally {
      setBusy(false);
    }
  }

  async function handleReuseExisting() {
    if (!selectedSlot || !reuseSourceKey) return;
    const [sourceKind, sourceId] = reuseSourceKey.split(':') as ['ENCRYPTED_EVIDENCE' | 'NOMINEE_PROOF', string];
    const sourceDoc = data.eligibleExistingDocuments.find((d) => d.sourceKind === sourceKind && d.sourceId === sourceId);
    if (!sourceDoc) return;
    let targetRev = draftRevision;
    if (!targetRev) {
      targetRev = await handleSaveDraft() ?? undefined;
      if (!targetRev) return;
    }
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
      setStatusMsg(nw.evidenceReusedMsg);
      await refreshWorkspace(false);
    }
  }

  async function handleSubmitForReview() {
    let targetRev = draftRevision;
    if (!targetRev) {
      targetRev = await handleSaveDraft() ?? undefined;
      if (!targetRev) return;
    } else {
      const savedRev = await handleSaveDraft();
      if (!savedRev) return;
      targetRev = savedRev;
    }
    const res = await runJsonCommand({
      command: 'submitNomineeRevision',
      memberProfileId: data.member.id,
      revision: targetRev,
      declarationAccepted,
    });
    if (res) {
      setEditing(false);
      setStatusMsg(nw.submittedForReviewMsg);
      await refreshWorkspace(true);
    }
  }

  async function handleCheckerReview(outcome: 'verify' | 'return' | 'reject') {
    if (!activeRevision) return;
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
      setStatusMsg(
        outcome === 'verify'
          ? nw.verifiedSuccessMsg
          : outcome === 'return'
            ? nw.returnedSuccessMsg
            : nw.rejectedSuccessMsg,
      );
      await refreshWorkspace(true);
    }
  }

  function startReplacementDraft() {
    const base = mapRevisionToDraft(data.currentVerifiedRevision ?? activeRevision, businessDate);
    setDraftRevision(undefined);
    setScopeType(base.scopeType);
    setDepositAccountId(base.depositAccountId);
    setEffectiveFrom(businessDate);
    setDeclarationAccepted(false);
    setRows(base.rows.length ? base.rows : [createEmptyNominee(0, '100')]);
    setEditing(true);
    setStatusMsg(null);
    setErrorMsg(null);
  }

  const evidenceUrl = (linkId: string, download = false) =>
    `${NIDHI_CUSTOMER_MEMBERS_API_PATH}?branch=${encodeURIComponent(branch)}&nomineeEvidence=1&memberId=${encodeURIComponent(data.member.id)}&linkId=${encodeURIComponent(linkId)}${download ? '&download=1' : ''}`;

  const nomineeStatusTone = (status: string): UiTone =>
    status === 'VERIFIED'
      ? 'success'
      : status === 'RETURNED' || status === 'REJECTED'
        ? 'danger'
        : status === 'DRAFT'
          ? 'neutral'
          : 'warning';

  const evidencePurposeLabel = (purpose: NomineeEvidencePurpose): string => {
    switch (purpose) {
      case 'NOMINEE_IDENTITY_PROOF':
        return copy.customerNomineeProofLabel;
      case 'GUARDIAN_IDENTITY_PROOF':
        return `${m.guardianName} · ${m.identity}`;
      case 'NOMINATION_DECLARATION':
        return copy.customerNomineesTitle;
      default:
        return m.supporting;
    }
  };

  return (
    <div className="workspace-stack">
      <PageHeader
        variant="hero"
        size="md"
        breadcrumbs={[
          { label: copy.customerNavMembers, href: membersHref(scope) },
          { label: `${data.member.name} (${data.member.memberNumber})`, href: membersHref(scope, { view: 'profile', memberId: data.member.id }) },
          { label: copy.customerNomineesTitle },
        ]}
        title={nw.workspaceTitle}
        subtitle={`${data.member.name} · ${data.member.memberNumber} · ${data.member.customerCode}`}
        scope={(
          <div className="workspace-row-actions">
            <StatusBadge
              status={access === 'maker' ? 'ACTIVE' : 'PENDING'}
              label={access === 'maker' ? copy.customerMaker : access === 'checker' ? copy.customerChecker : copy.readOnlySandbox}
              tone="info"
              size="sm"
            />
            <StatusBadge
              status={data.member.membershipStatus}
              label={stageLabel(copy, data.member.membershipStatus)}
              tone={data.member.membershipStatus === 'approved' ? 'success' : 'warning'}
              size="sm"
            />
            <StatusBadge
              status={data.member.kycStatus === 'verified' ? 'APPROVED' : 'PENDING'}
              label={data.member.kycStatus === 'verified' ? m.kycComplete : copy.wp28CheckKycRequired}
              tone={data.member.kycStatus === 'verified' ? 'success' : 'warning'}
              size="sm"
            />
          </div>
        )}
        actions={(
          <ActionLink
            href={membersHref(scope, { view: 'profile', memberId: data.member.id })}
            variant="outline-pill"
            size="sm"
            icon="arrow_back"
          >
            {data.member.name}
          </ActionLink>
        )}
      />

      {errorMsg && <InlineNotice tone="danger" message={errorMsg} />}
      {statusMsg && <InlineNotice tone="success" message={statusMsg} />}

      {/* Workspace Summary Strip */}
      <PanelCard
        id="nominee-status-summary"
        variant="elevated"
        size="md"
        icon="verified_user"
        iconTone="primary"
        title={nw.statusSummaryHeading}
        headerAction={(
          <div className="nidhi-member-row-actions">
            {data.currentVerifiedRevision && (
              <ActionButton
                type="button"
                variant="outline-pill"
                size="sm"
                icon="visibility"
                onClick={() => setShowVerifiedModal(true)}
              >
                {nw.viewVerifiedNominationBtn}
              </ActionButton>
            )}
            {access === 'maker' && !waitingForChecker && !editing && (
              <ActionButton
                type="button"
                variant="primary-pill"
                size="sm"
                icon="edit"
                onClick={startReplacementDraft}
              >
                {data.currentVerifiedRevision ? nw.createReplacementBtn : nw.editDraftBtn}
              </ActionButton>
            )}
          </div>
        )}
      >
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
              <div className="nidhi-compact-stat-tile__value">
                <StatusBadge
                  status={activeRevision?.status ?? 'DRAFT'}
                  label={activeRevision?.status ?? nw.statusNone}
                  tone={nomineeStatusTone(activeRevision?.status ?? 'DRAFT')}
                  size="sm"
                />
              </div>
            </div>
            <div className="nidhi-compact-stat-tile">
              <span className="nidhi-compact-stat-tile__label">{m.responsibleRoleLabel}</span>
              <strong className="nidhi-compact-stat-tile__value">
                {data.responsibleRole === 'CHECKER'
                  ? m.roleChecker
                  : data.responsibleRole === 'MAKER'
                    ? m.roleMaker
                    : m.roleCompleted}
              </strong>
            </div>
            <div className="nidhi-compact-stat-tile">
              <span className="nidhi-compact-stat-tile__label">{m.pendingActionLabel}</span>
              <strong className="nidhi-compact-stat-tile__value">
                {waitingForChecker
                  ? nw.nextActionCheckerReview
                  : activeRevision?.status === 'RETURNED'
                    ? nw.nextActionMakerCorrect
                    : data.currentVerifiedRevision && !data.activePendingRevision
                      ? nw.nextActionVerified
                      : nw.nextActionMakerSubmit}
              </strong>
            </div>
          </div>
          {data.deferralReason && (
            <InlineNotice tone="info" message={`${m.nomineeReason}: ${data.deferralReason}`} />
          )}
        </div>
      </PanelCard>

      {/* Checker Side-by-Side Verified Baseline (preserved until replacement verified) */}
      {access === 'checker' && data.currentVerifiedRevision && data.activePendingRevision && (
        <PanelCard
          id="verified-nomination-title"
          variant="tinted"
          size="md"
          icon="verified"
          iconTone="success"
          title={`${nw.currentVerifiedHeading} · ${data.currentVerifiedRevision.nominationRef}`}
          headerAction={<StatusBadge status="VERIFIED" label="VERIFIED" tone="success" size="sm" />}
        >
          <div className="workspace-stack">
            <ul className="nidhi-modal-list">
              {data.currentVerifiedRevision.nominees.map((nom) => (
                <li key={nom.id} className="nidhi-modal-list__row">
                  <div className="nidhi-modal-list__main">
                    <strong>{`${nom.nomineeName} (${nom.relationship}) · ${nom.sharePct}%`}</strong>
                    <small>
                      {data.currentVerifiedRevision?.effectiveFrom}
                      {nom.isMinor ? ` · ${copy.customerMinorFlagLabel} · ${m.guardianName}: ${nom.guardianName}` : ''}
                    </small>
                  </div>
                  <StatusBadge status="VERIFIED" label="VERIFIED" tone="success" size="sm" />
                </li>
              ))}
            </ul>
            {data.revisionDiff.length > 0 && (
              <div className="nidhi-modal-fieldset workspace-stack">
                <h3>{nw.changesVsPreviousHeading}</h3>
                <ul className="nidhi-modal-list">
                  {data.revisionDiff.map((diff, idx) => (
                    <li key={idx} className="nidhi-modal-list__row">
                      <div className="nidhi-modal-list__main">
                        <strong>{diff.field}</strong>
                        <small>{`${diff.previous} → ${diff.proposed}`}</small>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </PanelCard>
      )}

      {/* Current Verified Nomination Modal */}
      {data.currentVerifiedRevision && (
        <ModalDialog
          open={showVerifiedModal}
          onClose={() => setShowVerifiedModal(false)}
          variant="standard"
          size="lg"
          icon="verified"
          title={`${nw.currentVerifiedHeading} · ${data.currentVerifiedRevision.nominationRef}`}
          subtitle={data.currentVerifiedRevision.effectiveFrom}
          closeLabel={copy.uiClose}
          footer={(
            <ActionButton type="button" variant="outline-pill" size="sm" onClick={() => setShowVerifiedModal(false)}>
              {copy.uiClose}
            </ActionButton>
          )}
        >
          <div className="workspace-stack">
            <ul className="nidhi-modal-list">
              {data.currentVerifiedRevision.nominees.map((nom) => (
                <li key={nom.id} className="nidhi-modal-list__row">
                  <div className="nidhi-modal-list__main">
                    <strong>{`${nom.nomineeName} (${nom.relationship}) · ${nom.sharePct}%`}</strong>
                    <small>
                      {nom.dateOfBirth ? `${copy.customerDobLabel}: ${nom.dateOfBirth}` : data.currentVerifiedRevision?.effectiveFrom}
                      {nom.isMinor ? ` · ${copy.customerMinorFlagLabel} · ${m.guardianName}: ${nom.guardianName}` : ''}
                    </small>
                  </div>
                  <StatusBadge status="VERIFIED" label="VERIFIED" tone="success" size="sm" />
                </li>
              ))}
            </ul>
            {data.revisionDiff.length > 0 && (
              <div className="nidhi-modal-fieldset workspace-stack">
                <h3>{nw.changesVsPreviousHeading}</h3>
                <ul className="nidhi-modal-list">
                  {data.revisionDiff.map((diff, idx) => (
                    <li key={idx} className="nidhi-modal-list__row">
                      <div className="nidhi-modal-list__main">
                        <strong>{diff.field}</strong>
                        <small>{`${diff.previous} → ${diff.proposed}`}</small>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </ModalDialog>
      )}

      {/* MAKER WAITING STATE */}
      {access === 'maker' && waitingForChecker && activeRevision && (
        <PanelCard
          id="maker-waiting-title"
          variant="elevated"
          size="md"
          icon="hourglass_top"
          iconTone="warning"
          title={nw.waitingForCheckerHeading}
          headerAction={(
            <StatusBadge
              status={activeRevision.status}
              label={activeRevision.status}
              tone={nomineeStatusTone(activeRevision.status)}
              size="sm"
            />
          )}
        >
          <div className="workspace-stack">
            <InlineNotice tone="info" message={nw.waitingForCheckerBody} />
            <ul className="nidhi-modal-list">
              {activeRevision.nominees.map((nom) => (
                <li key={nom.id} className="nidhi-modal-list__row">
                  <div className="nidhi-modal-list__main">
                    <strong>{`${nom.nomineeName} (${nom.relationship}) · ${nom.sharePct}%`}</strong>
                    {nom.isMinor && <small>{`${m.guardianName}: ${nom.guardianName}`}</small>}
                  </div>
                  <StatusBadge
                    status={activeRevision.workflowStage ?? activeRevision.status}
                    label={activeRevision.workflowStage ?? activeRevision.status}
                    tone="warning"
                    size="sm"
                  />
                </li>
              ))}
            </ul>
          </div>
        </PanelCard>
      )}

      {/* MAKER DRAFT / CORRECTION WORKSPACE */}
      {access === 'maker' && !waitingForChecker && editing && (
        <PanelCard
          id="maker-nominee-editor-title"
          variant="elevated"
          size="lg"
          icon="edit_note"
          iconTone="primary"
          title={draftRevision ? nw.editDraftBtn : nw.newRevisionHeading}
          subtitle={nw.memberKycExclusionNote}
          headerAction={(
            <StatusBadge
              status={allocationValid ? 'APPROVED' : 'PENDING'}
              label={`${nw.allocationTotalLabel}: ${totalAllocation.toFixed(2)}% / 100.00%`}
              tone={allocationValid ? 'success' : 'danger'}
              size="sm"
            />
          )}
        >
          <div className="workspace-stack">
            <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
              <label className="workspace-field">
                <span>{nw.scopeTypeLabel}</span>
                <select
                  className="form-control"
                  value={scopeType}
                  onChange={(e) => setScopeType(e.target.value as 'MEMBER' | 'ACCOUNT')}
                >
                  <option value="MEMBER">{nw.scopeMemberOption}</option>
                  <option value="ACCOUNT">{nw.scopeAccountOption}</option>
                </select>
              </label>
              {scopeType === 'ACCOUNT' && (
                <label className="workspace-field">
                  <span>{nw.depositAccountLabel}</span>
                  <select
                    className="form-control"
                    value={depositAccountId}
                    onChange={(e) => setDepositAccountId(e.target.value)}
                  >
                    <option value="">{copy.selectPlaceholder}</option>
                    {data.depositAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {`${acc.accountNumber} (${acc.kind} · ${acc.status})`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="workspace-field">
                <span>{nw.effectiveFromLabel}</span>
                <input
                  type="date"
                  className="form-control"
                  value={effectiveFrom}
                  onChange={(e) => setEffectiveFrom(e.target.value)}
                />
              </label>
            </div>

            {rows.map((row, idx) => {
              const age = calcAgeYears(row.dateOfBirth, effectiveFrom || businessDate);
              const isMinor = age !== null && age >= 0 && age < data.policy.nomineeAdultAge;
              const patch = (key: keyof DraftNomineeRow, val: string) =>
                setRows((prev) => prev.map((r) => (r.localKey === row.localKey ? { ...r, [key]: val } : r)));

              return (
                <fieldset key={row.localKey} className="nidhi-modal-fieldset workspace-stack">
                  <legend>
                    {`${copy.customerNomineesTitle} #${idx + 1}${isMinor ? ` (${copy.customerMinorFlagLabel})` : ''}`}
                  </legend>
                  <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
                    <label className="workspace-field">
                      <span>{m.nomineeName}</span>
                      <input
                        className="form-control"
                        value={row.nomineeName}
                        required
                        onChange={(e) => patch('nomineeName', e.target.value)}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.customerRelationshipLabel}</span>
                      <input
                        className="form-control"
                        value={row.relationship}
                        required
                        onChange={(e) => patch('relationship', e.target.value)}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.customerDobLabel}</span>
                      <input
                        type="date"
                        className="form-control"
                        value={row.dateOfBirth}
                        required
                        onChange={(e) => patch('dateOfBirth', e.target.value)}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.customerSharePctLabel}</span>
                      <input
                        type="number"
                        min="0.01"
                        max="100"
                        step="0.01"
                        className="form-control"
                        value={row.sharePct}
                        required
                        onChange={(e) => patch('sharePct', e.target.value)}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{m.phone}</span>
                      <input
                        type="tel"
                        className="form-control"
                        value={row.contactPhone}
                        onChange={(e) => patch('contactPhone', e.target.value)}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{m.docType}</span>
                      <select
                        className="form-control"
                        value={row.identityType}
                        onChange={(e) => patch('identityType', e.target.value)}
                      >
                        <option value="AADHAAR_LAST4">{documentLabel(copy, 'AADHAAR_LAST4')}</option>
                        <option value="PAN">{documentLabel(copy, 'PAN')}</option>
                        <option value="PASSPORT">{documentLabel(copy, 'PASSPORT')}</option>
                        <option value="DRIVING_LICENSE">{documentLabel(copy, 'DRIVING_LICENSE')}</option>
                        <option value="VOTER_ID">{documentLabel(copy, 'VOTER_ID')}</option>
                      </select>
                    </label>
                    <label className="workspace-field">
                      <span>{m.docRef}</span>
                      <input
                        className="form-control"
                        value={row.identityRef}
                        maxLength={40}
                        onChange={(e) => patch('identityRef', e.target.value)}
                      />
                    </label>
                  </div>

                  {isMinor && (
                    <div className="workspace-stack">
                      <InlineNotice tone="warning" message={`${nw.minorAutoDetectedBadge} — ${nw.guardianRequiredNote}`} />
                      <div className="nidhi-compact-form-grid nidhi-compact-form-grid--3">
                        <label className="workspace-field">
                          <span>{m.guardianName}</span>
                          <input
                            className="form-control"
                            value={row.guardianName}
                            required
                            onChange={(e) => patch('guardianName', e.target.value)}
                          />
                        </label>
                        <label className="workspace-field">
                          <span>{copy.nomineeGuardianRelationLabel}</span>
                          <input
                            className="form-control"
                            value={row.guardianRelation}
                            required
                            onChange={(e) => patch('guardianRelation', e.target.value)}
                          />
                        </label>
                        <label className="workspace-field">
                          <span>{copy.nomineeGuardianPhoneLabel}</span>
                          <input
                            type="tel"
                            className="form-control"
                            value={row.guardianPhone}
                            onChange={(e) => patch('guardianPhone', e.target.value)}
                          />
                        </label>
                        <label className="workspace-field">
                          <span>{copy.nomineeGuardianIdRefLabel}</span>
                          <input
                            className="form-control"
                            value={row.guardianIdentityRef}
                            maxLength={40}
                            onChange={(e) => patch('guardianIdentityRef', e.target.value)}
                          />
                        </label>
                      </div>
                    </div>
                  )}

                  {rows.length > 1 && (
                    <div className="nidhi-member-row-actions">
                      <ActionButton
                        type="button"
                        variant="outline-pill"
                        size="sm"
                        icon="delete_outline"
                        onClick={() => setRows((prev) => prev.filter((r) => r.localKey !== row.localKey))}
                      >
                        {m.removeNominee}
                      </ActionButton>
                    </div>
                  )}
                </fieldset>
              );
            })}

            <div className="nidhi-member-row-actions">
              <ActionButton
                type="button"
                variant="outline-pill"
                size="sm"
                icon="add"
                onClick={() => setRows((prev) => [...prev, createEmptyNominee(prev.length, '')])}
              >
                {m.addNominee}
              </ActionButton>
              <ActionButton
                type="button"
                variant="secondary"
                size="sm"
                icon="save"
                disabled={busy}
                onClick={() => void handleSaveDraft()}
              >
                {nw.saveDraftBtn}
              </ActionButton>
            </div>

            {/* Unified Evidence Checklist */}
            <div className="nidhi-modal-fieldset workspace-stack">
              <h3>{nw.documentChecklistHeading}</h3>
              {data.memberKycDocuments.length > 0 && (
                <InlineNotice tone="info" message={nw.memberKycExclusionNote} />
              )}
              {(activeRevision?.checklist ?? []).length === 0 ? (
                <EmptyState icon="attach_file" title={nw.noEvidenceLinkedMsg} />
              ) : (
                <ul className="nidhi-modal-list">
                  {(activeRevision?.checklist ?? []).map((slot) => (
                    <li key={slot.slotKey} className="nidhi-modal-list__row">
                      <div className="nidhi-modal-list__main">
                        <strong>{`${slot.personLabel} · ${evidencePurposeLabel(slot.evidencePurpose)}`}</strong>
                        <small>
                          {slot.reason}
                          {slot.fileName ? ` · ${slot.fileName} (${slot.uploadStatus})` : ''}
                        </small>
                      </div>
                      <div className="nidhi-member-row-actions">
                        <StatusBadge
                          status={slot.satisfied ? 'APPROVED' : 'PENDING'}
                          label={slot.satisfied ? m.complete : m.required}
                          tone={slot.satisfied ? 'success' : 'warning'}
                          size="sm"
                        />
                        {slot.linkedEvidenceId && (
                          <ActionButton
                            type="button"
                            variant="outline-pill"
                            size="sm"
                            icon="visibility"
                            onClick={() => setPreviewLinkId(slot.linkedEvidenceId)}
                          >
                            {m.preview}
                          </ActionButton>
                        )}
                        <ActionButton
                          type="button"
                          variant={slot.linkedEvidenceId ? 'outline-pill' : 'primary-pill'}
                          size="sm"
                          icon="upload_file"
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
              )}
            </div>

            <div className="nidhi-modal-check-row">
              <label className="member-check">
                <input
                  type="checkbox"
                  checked={declarationAccepted}
                  onChange={(e) => setDeclarationAccepted(e.target.checked)}
                />
                <span>{nw.declarationCheckboxLabel}</span>
              </label>
              <ActionButton
                type="button"
                variant="primary-pill"
                size="md"
                icon="send"
                disabled={busy || !allocationValid || !declarationAccepted}
                onClick={() => void handleSubmitForReview()}
              >
                {copy.wp28SubmitForReviewBtn}
              </ActionButton>
            </div>
          </div>
        </PanelCard>
      )}

      {/* Evidence Upload / Reuse Modal */}
      <ModalDialog
        open={Boolean(selectedSlot)}
        onClose={() => setSelectedSlot(null)}
        variant="standard"
        size="md"
        icon="upload_file"
        title={selectedSlot ? `${nw.evidenceActionHeading}: ${selectedSlot.label}` : nw.evidenceActionHeading}
        subtitle={selectedSlot ? evidencePurposeLabel(selectedSlot.purpose) : undefined}
        closeLabel={copy.uiClose}
        footer={(
          <ActionButton type="button" variant="outline-pill" size="sm" onClick={() => setSelectedSlot(null)}>
            {copy.cancelButton}
          </ActionButton>
        )}
      >
        {selectedSlot && (
          <div className="workspace-stack">
            {data.eligibleExistingDocuments.filter((d) =>
              d.eligiblePurposes.includes(selectedSlot.purpose),
            ).length > 0 && (
              <div className="nidhi-modal-fieldset workspace-stack">
                <div className="nidhi-compact-form-grid nidhi-compact-form-grid--2">
                  <label className="workspace-field">
                    <span>{nw.selectExistingEvidenceLabel}</span>
                    <select
                      className="form-control"
                      value={reuseSourceKey}
                      onChange={(e) => setReuseSourceKey(e.target.value)}
                    >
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
                  <div className="nidhi-member-row-actions">
                    <ActionButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={busy || !reuseSourceKey}
                      onClick={() => void handleReuseExisting()}
                    >
                      {nw.reuseExistingBtn}
                    </ActionButton>
                  </div>
                </div>
              </div>
            )}

            <form className="workspace-stack" onSubmit={handleUploadEvidence}>
              <div className="nidhi-compact-form-grid nidhi-compact-form-grid--2">
                <label className="workspace-field">
                  <span>{m.docType}</span>
                  <select
                    className="form-control"
                    value={uploadDocType}
                    onChange={(e) => setUploadDocType(e.target.value)}
                  >
                    <option value="AADHAAR_LAST4">{documentLabel(copy, 'AADHAAR_LAST4')}</option>
                    <option value="PAN">{documentLabel(copy, 'PAN')}</option>
                    <option value="PASSPORT">{documentLabel(copy, 'PASSPORT')}</option>
                    <option value="NOMINEE_DECLARATION">{copy.customerNomineesTitle}</option>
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
              </div>
              <div className="nidhi-member-row-actions">
                <ActionButton type="submit" variant="primary-pill" size="sm" icon="upload" disabled={busy || !uploadFile}>
                  {nw.uploadSupportingDocBtn}
                </ActionButton>
              </div>
            </form>
          </div>
        )}
      </ModalDialog>

      {/* CHECKER NOMINEE REVIEW WORKSPACE (STRICTLY READ-ONLY) */}
      {access === 'checker' && activeRevision && (
        <PanelCard
          id="checker-nominee-review-heading"
          variant="elevated"
          size="lg"
          icon="fact_check"
          iconTone="info"
          title={`${nw.checkerReviewHeading} · ${activeRevision.nominationRef}`}
          headerAction={(
            <StatusBadge
              status={activeRevision.status}
              label={activeRevision.status}
              tone={nomineeStatusTone(activeRevision.status)}
              size="sm"
            />
          )}
        >
          <div className="workspace-stack">
            <div className="nidhi-compact-stat-row nidhi-compact-stat-row--4">
              <div className="nidhi-compact-stat-tile">
                <span className="nidhi-compact-stat-tile__label">{copy.customerRequestedByLabel}</span>
                <strong className="nidhi-compact-stat-tile__value">{activeRevision.makerName}</strong>
              </div>
              <div className="nidhi-compact-stat-tile">
                <span className="nidhi-compact-stat-tile__label">{nw.scopeTypeLabel}</span>
                <strong className="nidhi-compact-stat-tile__value">{activeRevision.depositAccountLabel ?? nw.scopeMemberOption}</strong>
              </div>
              <div className="nidhi-compact-stat-tile">
                <span className="nidhi-compact-stat-tile__label">{nw.effectiveFromLabel}</span>
                <strong className="nidhi-compact-stat-tile__value">{activeRevision.effectiveFrom}</strong>
              </div>
              <div className="nidhi-compact-stat-tile">
                <span className="nidhi-compact-stat-tile__label">{nw.complianceChecksLabel}</span>
                <strong className="nidhi-compact-stat-tile__value">
                  {`${activeRevision.checksPassed} / ${activeRevision.checksTotal}`}
                </strong>
              </div>
            </div>

            <div className="nidhi-modal-fieldset workspace-stack">
              <h3>{nw.submittedNomineesHeading}</h3>
              <ul className="nidhi-modal-list">
                {activeRevision.nominees.map((nom) => (
                  <li key={nom.id} className="nidhi-modal-list__row">
                    <div className="nidhi-modal-list__main">
                      <strong>{`${nom.nomineeName} (${nom.relationship}) · ${nom.sharePct}%`}</strong>
                      <small>
                        {[
                          nom.dateOfBirth ? `${copy.customerDobLabel}: ${nom.dateOfBirth}` : '',
                          nom.maskedIdentityRef ? `${documentLabel(copy, nom.identityType ?? '')}: ${nom.maskedIdentityRef}` : '',
                          nom.isMinor && nom.guardianName
                            ? `${m.guardianName}: ${nom.guardianName}${nom.guardianRelation ? ` (${nom.guardianRelation})` : ''}`
                            : '',
                        ].filter(Boolean).join(' · ')}
                      </small>
                    </div>
                    <div className="nidhi-member-row-actions">
                      {nom.isMinor && (
                        <StatusBadge status="PENDING" label={copy.customerMinorFlagLabel} tone="warning" size="sm" />
                      )}
                      <StatusBadge
                        status={activeRevision.status}
                        label={activeRevision.status}
                        tone={nomineeStatusTone(activeRevision.status)}
                        size="sm"
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="nidhi-modal-fieldset workspace-stack">
              <h3>{nw.supportingEvidenceHeading}</h3>
              {activeRevision.evidenceLinks.length === 0 ? (
                <InlineNotice tone="warning" message={nw.noEvidenceLinkedMsg} />
              ) : (
                <ul className="nidhi-modal-list">
                  {activeRevision.evidenceLinks.map((ev) => (
                    <li key={ev.id} className="nidhi-modal-list__row">
                      <div className="nidhi-modal-list__main">
                        <strong>{`${ev.fileName} · ${evidencePurposeLabel(ev.evidencePurpose)}`}</strong>
                        <small>{`${documentLabel(copy, ev.documentType)} · ${ev.uploadStatus} · ${ev.sizeBytes.toLocaleString()} B`}</small>
                      </div>
                      <div className="nidhi-member-row-actions">
                        <ActionButton
                          type="button"
                          variant="outline-pill"
                          size="sm"
                          icon="visibility"
                          onClick={() => setPreviewLinkId(ev.id)}
                        >
                          {m.preview}
                        </ActionButton>
                        <ActionLink href={evidenceUrl(ev.id, true)} variant="outline-pill" size="sm" icon="download">
                          {m.download}
                        </ActionLink>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {canCheckerAct && (
              <div className="workspace-stack">
                <label className="workspace-field">
                  <span>{copy.notesLabel}</span>
                  <textarea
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
        </PanelCard>
      )}

      {/* DOCUMENT PREVIEW MODAL */}
      {previewLinkId && (() => {
        const activeEv = data.revisions.flatMap((r) => r.evidenceLinks).find((e) => e.id === previewLinkId);
        if (!activeEv) return null;
        const url = evidenceUrl(activeEv.id, false);
        return (
          <ModalDialog
            open={true}
            onClose={() => setPreviewLinkId(null)}
            variant="standard"
            size="lg"
            icon="description"
            title={activeEv.fileName}
            subtitle={`${documentLabel(copy, activeEv.documentType)} · ${evidencePurposeLabel(activeEv.evidencePurpose)}`}
            closeLabel={copy.uiClose}
            footer={(
              <div className="nidhi-member-row-actions">
                <ActionLink href={evidenceUrl(activeEv.id, true)} variant="outline-pill" size="sm" icon="download">
                  {m.download}
                </ActionLink>
                <ActionButton type="button" variant="outline-pill" size="sm" onClick={() => setPreviewLinkId(null)}>
                  {copy.uiClose}
                </ActionButton>
              </div>
            )}
          >
            {activeEv.mimeType.startsWith('image/') ? (
              <Image src={url} alt={activeEv.fileName} width={900} height={540} unoptimized className="member-evidence-image" />
            ) : (
              <iframe title={activeEv.fileName} src={url} className="member-evidence-frame" sandbox="" />
            )}
          </ModalDialog>
        );
      })()}

      {/* REVISION HISTORY & EXPANDABLE AUDIT DETAILS */}
      <PanelCard
        id="nominee-history-heading"
        variant="elevated"
        size="md"
        icon="history"
        iconTone="neutral"
        title={nw.revisionHistoryHeading}
      >
        {data.revisions.length === 0 ? (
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
                    {rev.reviewNotes || rev.returnReason ? ` — ${rev.reviewNotes ?? rev.returnReason}` : ''}
                  </small>
                  <details className="member-terms-details">
                    <summary>{nw.auditDetailsToggle}</summary>
                    <dl className="workspace-kv-list">
                      <div>
                        <dt>{copy.customerNomineeRevisionLabel}</dt>
                        <dd><code>{rev.revision}</code></dd>
                      </div>
                      <div>
                        <dt>{copy.fileChecksum}</dt>
                        <dd><code>{rev.evidenceHash}</code></dd>
                      </div>
                      {rev.supersededByRevision && (
                        <div>
                          <dt>{nw.supersededByLabel}</dt>
                          <dd><code>{rev.supersededByRevision}</code></dd>
                        </div>
                      )}
                    </dl>
                  </details>
                </div>
                <StatusBadge
                  status={rev.status}
                  label={rev.status}
                  tone={nomineeStatusTone(rev.status)}
                  size="sm"
                />
              </li>
            ))}
          </ul>
        )}
      </PanelCard>
    </div>
  );
}
