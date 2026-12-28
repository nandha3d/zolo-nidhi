'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ActionButton, ActionLink, EmptyState, RecordList, type RecordListBadge, type RecordListItem, type UiTone } from '@/components/nidhi/ui';
import type { OnboardingAccess } from '@/lib/nidhi/membership/onboarding';
import MemberApplicationModal from './MemberApplicationModal';
import MemberExitModal, { type MemberModalTarget } from './MemberExitModal';
import MemberNomineeModal from './MemberNomineeModal';
import { StartOnboardingButton } from './OnboardingActions';
import { membersHref, stageLabel, type Labels } from './onboardingUi';

export type SerializableCandidate = {
  id: string;
  name: string;
  customerCode: string;
  nidhiMembership: { id: string; memberNumber: string } | null;
};

export type SerializableMember = {
  id: string;
  memberNumber: string;
  membershipStatus: string;
  customer: { name: string; customerCode: string; kycStatus: string; kycMethod: string | null };
  latestCase: { id: string; caseRef: string; stage: string; kind: string } | null;
  kycNeedsReview: boolean;
};

export type SerializableApplicationRow = {
  id: string;
  caseRef: string;
  personName: string | null;
  stage: string;
  kind: string;
  customerCode: string | null;
  owner: string | null;
  updatedAtIso: string;
  responsibleRole: string;
};

function stageTone(stage: string): UiTone {
  switch (stage) {
    case 'ADMITTED':
    case 'approved':
    case 'KYC_COMPLETE':
      return 'success';
    case 'REJECTED':
    case 'DUPLICATE_REVIEW_REQUIRED':
    case 'exited':
      return 'danger';
    case 'RETURNED':
    case 'KYC_REVIEW_REQUIRED':
    case 'MEMBERSHIP_REVIEW_REQUIRED':
    case 'verification_pending':
      return 'warning';
    case 'DRAFT':
      return 'neutral';
    default:
      return 'info';
  }
}

export default function MemberDirectoryClient({
  copy,
  scope,
  branch,
  language,
  access,
  businessDate,
  tab,
  introducerFor,
  candidates,
  members,
  rows,
}: {
  copy: Labels;
  scope: string;
  branch: string;
  language: string;
  access: OnboardingAccess;
  businessDate: string;
  tab: string;
  introducerFor?: string;
  candidates: SerializableCandidate[];
  members: SerializableMember[];
  rows: SerializableApplicationRow[];
}) {
  const router = useRouter();
  const m = copy.memberOnboarding;
  const dates = useWorkspaceFormats().timestamps;

  const [exitMember, setExitMember] = useState<MemberModalTarget | null>(null);
  const [nomineeMember, setNomineeMember] = useState<MemberModalTarget | null>(null);
  const [appCaseId, setAppCaseId] = useState<string | null>(null);

  const items: RecordListItem[] = [
    ...candidates.map((person): RecordListItem => ({
      id: `cand-${person.id}`,
      title: person.name,
      subtitle: person.customerCode,
      avatarIcon: 'person',
      avatarTone: 'info',
      actions: person.nidhiMembership ? (
        <ActionLink
          href={membersHref(scope, { view: 'profile', memberId: person.nidhiMembership.id })}
          variant="outline-pill"
          size="sm"
          icon="visibility"
        >
          {person.nidhiMembership.memberNumber}
        </ActionLink>
      ) : (
        <StartOnboardingButton
          scope={scope}
          branch={branch}
          copy={copy}
          customerId={person.id}
          className="nidhi-action nidhi-action--outline-pill nidhi-action--sm"
        >
          {m.resume}
        </StartOnboardingButton>
      ),
    })),
    ...members.map((member): RecordListItem => {
      const target: MemberModalTarget = {
        id: member.id,
        name: member.customer.name,
        memberNumber: member.memberNumber,
      };
      const badges: RecordListBadge[] = [
        {
          status: member.membershipStatus,
          label: stageLabel(copy, member.membershipStatus),
          tone: stageTone(member.membershipStatus),
        },
        ...(member.kycNeedsReview && member.membershipStatus !== 'exited'
          ? [{
              id: `kyc-${member.id}`,
              status: 'PENDING',
              label: copy.memberFilterKycPending,
              tone: 'warning' as UiTone,
            }]
          : []),
      ];
      return {
        id: `mem-${member.id}`,
        title: member.customer.name,
        subtitle: `${member.memberNumber} · ${member.customer.customerCode}`,
        avatarIcon: 'person',
        avatarTone: stageTone(member.membershipStatus),
        badges,
        actions: introducerFor ? (
          <ActionLink
            href={membersHref(scope, { view: 'case', caseId: introducerFor, step: 'membership', introducer: member.id })}
            variant="outline-pill"
            size="sm"
            icon="person_add"
          >
            {m.introducer}
          </ActionLink>
        ) : (
          <div className="nidhi-member-row-actions">
            <ActionLink
              href={membersHref(scope, { view: 'profile', memberId: member.id })}
              variant="outline-pill"
              size="sm"
              icon="visibility"
            >
              {copy.customerViewDetailBtn}
            </ActionLink>
            <ActionLink
              href={membersHref(scope, { view: 'profile', memberId: member.id, memberTab: 'documents' })}
              variant="outline-pill"
              size="sm"
              icon="badge"
            >
              {copy.dep.kycLabel}
            </ActionLink>
            {member.latestCase && (
              <ActionButton
                type="button"
                variant="outline-pill"
                size="sm"
                icon="description"
                onClick={() => setAppCaseId(member.latestCase!.id)}
              >
                {copy.memberQuickAppBtn}
              </ActionButton>
            )}
            {access && (
              <ActionButton
                type="button"
                variant="outline-pill"
                size="sm"
                icon="family_restroom"
                onClick={() => setNomineeMember(target)}
              >
                {copy.memberQuickNomineeBtn}
              </ActionButton>
            )}
            {access && member.membershipStatus === 'approved' && (
              <ActionButton
                type="button"
                variant="outline-pill"
                size="sm"
                icon="logout"
                onClick={() => setExitMember(target)}
              >
                {copy.memberExitBtn}
              </ActionButton>
            )}
          </div>
        ),
      };
    }),
    ...rows.map((row): RecordListItem => {
      const roleLabel = row.responsibleRole === 'MAKER'
        ? m.roleMaker
        : row.responsibleRole === 'CHECKER'
          ? m.roleChecker
          : m.roleCompleted;
      const roleTone: UiTone = row.responsibleRole === 'COMPLETED' ? 'success' : 'primary';
      const actionLabel = row.stage === 'RETURNED' && access === 'maker'
        ? m.reopen
        : row.stage === 'DRAFT'
          ? m.resume
          : m.open;
      return {
        id: `row-${row.id}`,
        title: row.personName || row.caseRef,
        subtitle: `${row.caseRef}${row.customerCode ? ` · ${row.customerCode}` : ''}`,
        meta: `${row.owner ? `${row.owner} · ` : ''}${dates.format(new Date(row.updatedAtIso))}`,
        avatarIcon: 'assignment_ind',
        avatarTone: stageTone(row.stage),
        badges: [
          { status: row.stage, label: stageLabel(copy, row.stage), tone: stageTone(row.stage) },
          { status: row.responsibleRole, label: roleLabel, tone: roleTone },
        ],
        actions: tab === 'review' ? (
          <ActionLink
            href={membersHref(scope, { view: 'review', caseId: row.id, tab })}
            variant="outline-pill"
            size="sm"
            icon="open_in_new"
          >
            {actionLabel}
          </ActionLink>
        ) : (
          <ActionButton
            type="button"
            variant="outline-pill"
            size="sm"
            icon="open_in_new"
            onClick={() => setAppCaseId(row.id)}
          >
            {actionLabel}
          </ActionButton>
        ),
      };
    }),
  ];

  return (
    <>
      {items.length === 0 ? (
        <EmptyState icon="groups" title={m.empty} />
      ) : (
        <RecordList
          variant="directory-cards"
          size="md"
          listClassName="member-records"
          items={items}
        />
      )}

      <MemberExitModal
        open={Boolean(exitMember)}
        onClose={() => setExitMember(null)}
        member={exitMember}
        copy={copy}
        language={language}
        branch={branch}
        access={access}
        onCompleted={() => router.refresh()}
      />

      <MemberNomineeModal
        open={Boolean(nomineeMember)}
        onClose={() => setNomineeMember(null)}
        member={nomineeMember}
        copy={copy}
        language={language}
        branch={branch}
        scope={scope}
        access={access}
        businessDate={businessDate}
        onCompleted={() => router.refresh()}
      />

      <MemberApplicationModal
        open={Boolean(appCaseId)}
        onClose={() => setAppCaseId(null)}
        caseId={appCaseId}
        copy={copy}
        language={language}
        branch={branch}
        scope={scope}
        access={access}
      />
    </>
  );
}
