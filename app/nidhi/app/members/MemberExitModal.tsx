'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ActionButton, InlineNotice, ModalDialog, StatusBadge } from '@/components/nidhi/ui';
import EmbeddedComplianceSubmitter from '@/components/nidhi/workflow/EmbeddedComplianceSubmitter';
import { useWorkflowRequestKey } from '@/components/nidhi/workflow/requestKey';
import { NIDHI_CUSTOMER_MEMBERS_API_PATH } from '@/lib/nidhi/edition';
import type { OnboardingAccess } from '@/lib/nidhi/membership/onboarding';
import type { Labels } from './onboardingUi';

export type MemberModalTarget = {
  id: string;
  name: string;
  memberNumber: string;
};

type ExitContext = {
  id: string;
  name: string;
  memberNumber: string;
  membershipStatus: string;
  netShareCount: number;
  depositPrincipal: string | null;
  loanOutstanding: string | null;
  liens: number;
  exits: { id: string; requestKey: string; status: string; createdAt: string }[];
};

export default function MemberExitModal({
  open,
  onClose,
  member,
  copy,
  language,
  branch,
  access,
  onCompleted,
}: {
  open: boolean;
  onClose: () => void;
  member: MemberModalTarget | null;
  copy: Labels;
  language: string;
  branch: string;
  access: OnboardingAccess;
  onCompleted?: () => void;
}) {
  const router = useRouter();
  const exitKey = useWorkflowRequestKey();
  const [exitType, setExitType] = useState<'VOLUNTARY_EXIT' | 'DECEASED_TRANSMISSION'>('VOLUNTARY_EXIT');
  const [context, setContext] = useState<ExitContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!open || !member) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setContext(null);
      setNotice(null);
      setExitType('VOLUNTARY_EXIT');
      try {
        const res = await fetch(
          `${NIDHI_CUSTOMER_MEMBERS_API_PATH}?branch=${encodeURIComponent(branch)}&exitContext=1&memberId=${encodeURIComponent(member.id)}`,
          { cache: 'no-store' },
        );
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.ok) throw new Error(json?.error || copy.readError);
        if (!cancelled) setContext(json.data as ExitContext);
      } catch (err) {
        if (!cancelled) setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, member, branch, copy.readError]);

  async function executeCheckerExit() {
    if (!member) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(NIDHI_CUSTOMER_MEMBERS_API_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': branch,
        },
        body: JSON.stringify({
          command: 'executeMemberExit',
          memberProfileId: member.id,
          exitType,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || copy.readError);
      setNotice({ error: false, message: copy.customerReviewSaved });
      router.refresh();
      onCompleted?.();
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
    } finally {
      setBusy(false);
    }
  }

  const m = copy.memberOnboarding;
  const nums = useWorkspaceFormats().numbers;

  return (
    <ModalDialog
      open={open && Boolean(member)}
      onClose={onClose}
      variant="standard"
      size="sm"
      icon="logout"
      title={copy.customerMemberExitTitle}
      subtitle={member ? `${member.name} · ${member.memberNumber}` : undefined}
      closeLabel={copy.uiClose}
      footer={
        <>
          <ActionButton type="button" variant="outline-pill" size="sm" onClick={onClose}>
            {copy.uiClose}
          </ActionButton>
          {access === 'checker' && member && (
            <ActionButton
              type="button"
              variant="primary-pill"
              size="sm"
              icon="logout"
              disabled={busy || loading}
              onClick={() => void executeCheckerExit()}
            >
              {copy.customerExecuteMemberExitBtn}
            </ActionButton>
          )}
        </>
      }
    >
      <div className="nidhi-modal--compact workspace-stack">
        {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}

        {loading ? (
          <div className="nidhi-modal-loading">
            <span className="material-icons-outlined" aria-hidden="true">hourglass_top</span>
            <span>{copy.memberModalLoading}</span>
          </div>
        ) : context ? (
          <>
            <div className="nidhi-compact-stat-row nidhi-compact-stat-row--4">
              <div className="nidhi-compact-stat-tile">
                <span className="nidhi-compact-stat-tile__label">{m.shares}</span>
                <strong className="nidhi-compact-stat-tile__value">{nums.format(context.netShareCount)}</strong>
              </div>
              <div className="nidhi-compact-stat-tile">
                <span className="nidhi-compact-stat-tile__label">{m.deposits}</span>
                <strong className="nidhi-compact-stat-tile__value">{context.depositPrincipal ?? m.noDeposits}</strong>
              </div>
              <div className="nidhi-compact-stat-tile">
                <span className="nidhi-compact-stat-tile__label">{m.loans}</span>
                <strong className="nidhi-compact-stat-tile__value">{context.loanOutstanding ?? m.noLoans}</strong>
              </div>
              <div className="nidhi-compact-stat-tile">
                <span className="nidhi-compact-stat-tile__label">{copy.customerLienLabel}</span>
                <strong className="nidhi-compact-stat-tile__value">{nums.format(context.liens)}</strong>
              </div>
            </div>

            {context.exits.length > 0 && (
              <div className="nidhi-p4-chip-row">
                {context.exits.map((entry) => (
                  <StatusBadge
                    key={entry.id}
                    status={entry.status}
                    label={`${entry.requestKey} · ${entry.createdAt.slice(0, 10)}`}
                    tone="warning"
                    size="sm"
                  />
                ))}
              </div>
            )}

            <label className="workspace-field">
              <span>{copy.customerRequestTypeLabel}</span>
              <select
                className="form-control"
                value={exitType}
                onChange={(e) => setExitType(e.target.value as 'VOLUNTARY_EXIT' | 'DECEASED_TRANSMISSION')}
              >
                <option value="VOLUNTARY_EXIT">{copy.memberExitVoluntary}</option>
                <option value="DECEASED_TRANSMISSION">{copy.memberExitDeceased}</option>
              </select>
            </label>

            {access === 'maker' && member && exitKey.trim() && (
              <EmbeddedComplianceSubmitter
                compact
                copy={copy}
                activeBranchId={branch}
                language={language}
                reviewerRole={access}
                title={copy.customerMemberExitTitle}
                key={`${member.id}:${exitType}`}
                targetKind="exitMembership"
                evidenceHashField="evidenceHash"
                businessRef={member.memberNumber}
                memberName={member.name}
                target={{
                  kind: 'exitMembership',
                  memberProfileId: member.id,
                  requestKey: exitKey.trim(),
                  exitType,
                }}
                onRecorded={() => {
                  router.refresh();
                  onCompleted?.();
                }}
              />
            )}

            {!access && <p className="nidhi-modal-scroll-hint">{copy.customerCheckerRequiredNote}</p>}
          </>
        ) : null}
      </div>
    </ModalDialog>
  );
}
