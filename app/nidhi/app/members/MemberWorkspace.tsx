'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useState } from 'react';
import {
  ActionButton,
  ActionLink,
  DashboardIllustration,
  EmptyState,
  FilterBar,
  InlineNotice,
  MetricStrip,
  PageHeader,
  PanelCard,
  RecordList,
  ServiceCardGrid,
  StatusBadge,
  TabLinkStrip,
  type MetricItem,
  type NavTabItem,
  type RecordListItem,
  type ServiceCardItem,
  type UiTone,
} from '@/components/nidhi/ui';
import type { getMemberWorkspace, MemberServiceBlocker } from '@/lib/nidhi/membership/memberWorkspace';
import type { OnboardingAccess } from '@/lib/nidhi/membership/onboarding';
import {
  NIDHI_CUSTOMER_COLLECTIONS_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_CUSTOMER_MEMBERS_API_PATH,
  NIDHI_CUSTOMER_SHARES_PATH,
} from '@/lib/nidhi/edition';
import MemberLifecyclePanel from './MemberLifecyclePanel';
import MemberProfileQuickActions from './MemberProfileQuickActions';
import MemberShareholdingTable from '@/components/nidhi/MemberShareholdingTable';
import MemberApplicationModal from './MemberApplicationModal';
import DepositTimelineModal from '../deposits/DepositTimelineModal';
import LoanTimelineModal from '../lending/LoanTimelineModal';
import { membersHref, stageLabel, type Labels } from './onboardingUi';
import { StartOnboardingButton } from './OnboardingActions';

type Data = Awaited<ReturnType<typeof getMemberWorkspace>>;

const SERVICE_META: Record<string, { icon: string; tone: UiTone }> = {
  shares: { icon: 'shopping_cart', tone: 'info' },
  fd: { icon: 'savings', tone: 'success' },
  rd: { icon: 'sync', tone: 'warning' },
  savings: { icon: 'account_balance_wallet', tone: 'primary' },
  lending: { icon: 'payments', tone: 'success' },
  statements: { icon: 'description', tone: 'info' },
  collections: { icon: 'receipt_long', tone: 'primary' },
};

function serviceRequirementCopy(
  copy: Labels,
  data: Data,
  reason: MemberServiceBlocker,
  minShares?: number | null,
  minValue?: string | null,
  money?: Intl.NumberFormat,
) {
  const m = copy.memberOnboarding;
  switch (reason) {
    case 'ELIGIBLE':
      return minShares != null && minValue && money
        ? `${m.shares}: ${data.netShareCount} / ${minShares} (${money.format(minValue as `${number}`)})`
        : null;
    case 'MEMBERSHIP_REQUIRED':
      return stageLabel(copy, data.membershipStatus);
    case 'KYC_REQUIRED':
      return copy.wp28CheckKycRequired;
    case 'POLICY_REQUIRED':
      return m.policyBlock;
    case 'INSUFFICIENT_SHARES': {
      const valueText = minValue && money ? ` · ${money.format(minValue as `${number}`)}` : '';
      return `${m.prereqNeedsSharesPrefix} ${minShares ?? '—'}${valueText} (${m.shares}: ${data.netShareCount})`;
    }
    case 'NOMINEE_REQUIRED':
      return m.prereqNeedsNominee;
    case 'PRODUCT_REQUIRED':
      return m.prereqNeedsProduct;
    case 'LENDING_TERMS_REQUIRED':
      return m.prereqNeedsLendingTerms;
    case 'COLLATERAL_REQUIRED':
      return m.prereqNeedsCollateral;
    case 'UNSUPPORTED':
    case 'UNAUTHORIZED':
      return copy.statusBlockedLabel;
  }
}

export default function MemberWorkspace({
  copy,
  data,
  language,
  scope,
  branch,
  access,
  tab,
  businessDate,
}: {
  copy: Labels;
  data: Data;
  language: string;
  scope: string;
  branch: string;
  access: OnboardingAccess;
  tab?: string;
  businessDate: string;
}) {
  const { amount: formatIndianInr, day: formatIndianDate, count: formatIndianNumber } = useWorkspaceFormats();
  const [applicationCaseId, setApplicationCaseId] = useState<string | null>(null);
  const [timelineDepositId, setTimelineDepositId] = useState<string | null>(null);
  const [timelineLoanId, setTimelineLoanId] = useState<string | null>(null);
  const [accountSearch, setAccountSearch] = useState('');
  const [accountTypeFilter, setAccountTypeFilter] = useState('ALL');
  const [accountStatusFilter, setAccountStatusFilter] = useState('ALL');
  const m = copy.memberOnboarding;
  const normalizedTab = tab === 'kyc' ? 'documents' : tab;
  const { money } = useWorkspaceFormats();
  const tabDefs: [string, string, string][] = [
    ['overview', m.overview, 'dashboard'],
    ['personal', m.contact, 'person'],
    ['documents', m.documents, 'badge'],
    ['nominees', copy.customerNomineesTitle, 'family_restroom'],
    ['shares', m.shares, 'pie_chart'],
    ['deposits', m.deposits, 'savings'],
    ['loans', m.loans, 'account_balance_wallet'],
    ['collections', copy.customerNavCollections, 'receipt_long'],
    ['statements', m.statements, 'description'],
    ['activity', m.timeline, 'history'],
  ];
  const validTabs = new Set(tabDefs.map(([key]) => key));
  const selected = normalizedTab && validTabs.has(normalizedTab) ? normalizedTab : 'overview';
  const href = (nextTab: string) => membersHref(scope, { view: 'profile', memberId: data.id, memberTab: nextTab });
  const service = (path: string, extra?: Record<string, string>) => {
    const params = new URLSearchParams(scope);
    params.set('member', data.id);
    for (const [key, value] of Object.entries(extra ?? {})) params.set(key, value);
    return path + '?' + params.toString();
  };
  const statement = (kind: string, accountId: string, format: 'csv' | 'pdf' = 'csv') => NIDHI_CUSTOMER_MEMBERS_API_PATH + '?' +
    new URLSearchParams({ branch, statement: kind, accountId, memberId: data.id, format }).toString();
  const amount = (value: string | null, fallback = m.noAccounts) => value == null ? fallback : money.format(value as `${number}`);
  const canManage = data.membershipStatus === 'approved' && access === 'maker';
  const overview = selected === 'overview';
  const nomineesWorkspaceHref = membersHref(scope, { view: 'nominees', memberId: data.id });

  const serviceTitleMap: Record<string, string> = {
    shares: m.purchaseShares,
    fd: m.fd,
    rd: m.rd,
    savings: m.savings,
    lending: m.loan,
    statements: m.statements,
    collections: copy.customerNavCollections,
  };
  const serviceActionMap: Record<string, string | null> = {
    shares: service(NIDHI_CUSTOMER_SHARES_PATH),
    fd: service(NIDHI_CUSTOMER_DEPOSITS_PATH, { kind: 'FD' }),
    rd: service(NIDHI_CUSTOMER_DEPOSITS_PATH, { kind: 'RD' }),
    savings: service(NIDHI_CUSTOMER_DEPOSITS_PATH, { kind: 'SAVINGS' }),
    lending: service(NIDHI_CUSTOMER_LENDING_PATH),
    statements: href('statements'),
    collections: `${NIDHI_CUSTOMER_COLLECTIONS_PATH}?${scope}&member=${encodeURIComponent(data.id)}`,
  };
  const correctiveActionMap = (item: Data['eligibility']['services'][number]): { label: string; href: string } | null => {
    if (item.eligible) return null;
    if (item.blockingRequirement === 'NOMINEE_REQUIRED') {
      return {
        label: item.responsibleRole === 'CHECKER' ? copy.customerVerifyNomineesBtn : copy.customerNomineesTitle,
        href: nomineesWorkspaceHref,
      };
    }
    if (item.blockingRequirement === 'INSUFFICIENT_SHARES') {
      const needed = item.key === 'fd' ? data.eligibility.minimumFd : item.key === 'rd' ? data.eligibility.minimumRd : data.eligibility.minimumSavings;
      const gap = needed != null ? Math.max(1, needed - data.netShareCount) : 1;
      return {
        label: `${m.actionNeeded}: ${m.purchaseShares} (+${gap})`,
        href: service(NIDHI_CUSTOMER_SHARES_PATH, { shares: String(gap) }),
      };
    }
    if (item.blockingRequirement === 'KYC_REQUIRED') {
      return { label: m.renew, href: href('documents') };
    }
    if (item.blockingRequirement === 'PRODUCT_REQUIRED' && (item.key === 'fd' || item.key === 'rd')) {
      return {
        label: item.responsibleRole === 'CHECKER' ? copy.customerNavApprovals : `${m.actionNeeded}: ${serviceTitleMap[item.key]}`,
        href: `${NIDHI_CUSTOMER_DEPOSITS_PATH}?${scope}&tab=schemes&kind=${item.key.toUpperCase()}`,
      };
    }
    if (item.blockingRequirement === 'COLLATERAL_REQUIRED' && item.initiationAllowed) {
      return {
        label: m.initiateLoanApplicationBtn,
        href: service(NIDHI_CUSTOMER_LENDING_PATH, { mode: 'entry' }),
      };
    }
    return null;
  };
  const eligibleCount = data.eligibility.services.filter((s) => s.eligible).length;
  const blockedServices = data.eligibility.services.filter((s) => !s.eligible);
  const firstBlocked = blockedServices[0];
  const commonBaseBlocker =
    blockedServices.length > 1 &&
    firstBlocked &&
    ['MEMBERSHIP_REQUIRED', 'KYC_REQUIRED', 'POLICY_REQUIRED'].includes(firstBlocked.blockingRequirement) &&
    blockedServices.every((s) => s.blockingRequirement === firstBlocked.blockingRequirement)
      ? firstBlocked
      : null;
  const commonBlockerAction = commonBaseBlocker
    ? commonBaseBlocker.blockingRequirement === 'KYC_REQUIRED'
      ? { label: m.renew, href: href('documents'), icon: 'verified_user', caseId: null as string | null }
      : commonBaseBlocker.blockingRequirement === 'MEMBERSHIP_REQUIRED' && data.cases[0]
        ? { label: m.open, href: null as string | null, icon: 'open_in_new', caseId: data.cases[0].id }
        : null
    : null;

  const sharesService = data.eligibility.services.find((s) => s.key === 'shares');
  const fdService = data.eligibility.services.find((s) => s.key === 'fd');
  const rdService = data.eligibility.services.find((s) => s.key === 'rd');
  const lendingService = data.eligibility.services.find((s) => s.key === 'lending');
  const sharesHref = serviceActionMap.shares;
  const depositHref = serviceActionMap.fd ?? serviceActionMap.rd;
  const loanHref = serviceActionMap.lending;
  const canOpenShare = Boolean(canManage && sharesHref && sharesService?.eligible);
  const canOpenDeposit = Boolean(canManage && depositHref && (fdService?.eligible || rdService?.eligible));
  const canOpenLoan = Boolean(canManage && loanHref && (lendingService?.eligible || lendingService?.initiationAllowed));

  const shareSummaryLine = [
    `${formatIndianInr(data.totalShareValue)}`,
    data.pendingShareTotal > 0 ? `+${formatIndianNumber(data.pendingShareTotal)} ${copy.policyPending}` : null,
  ].filter(Boolean).join(' · ');

  const metrics: MetricItem[] = [
    {
      id: 'member-shares',
      label: m.shares,
      value: formatIndianNumber(data.netShareCount),
      asOf: shareSummaryLine,
      icon: 'pie_chart',
      watermarkIcon: 'pie_chart',
      tone: 'primary',
      action: (
        <div className="nidhi-metric-card__actions">
          <ActionLink href={href('shares')} variant="outline-pill" size="sm">
            {m.viewHoldings}
          </ActionLink>
          {canOpenShare && sharesHref && (
            <ActionLink href={sharesHref} variant="primary-pill" size="sm" icon="add">
              {m.purchaseShares}
            </ActionLink>
          )}
        </div>
      ),
    },
    {
      id: 'member-deposits',
      label: m.deposits,
      value: amount(data.totals.depositPrincipal, m.noDeposits),
      asOf: formatIndianDate(data.asOf),
      icon: 'savings',
      watermarkIcon: 'savings',
      tone: 'success',
      action: data.totals.depositPrincipal == null && canOpenDeposit && depositHref ? (
        <ActionLink href={depositHref} variant="primary-pill" size="sm" icon="savings">
          {m.depositNow}
        </ActionLink>
      ) : data.totals.depositPrincipal != null ? (
        <ActionLink href={href('deposits')} variant="outline-pill" size="sm">
          {m.deposits}
        </ActionLink>
      ) : undefined,
    },
    {
      id: 'member-loans',
      label: m.loans,
      value: amount(data.totals.loanOutstanding, m.noLoans),
      asOf: formatIndianDate(data.asOf),
      icon: 'account_balance_wallet',
      watermarkIcon: 'account_balance_wallet',
      tone: 'info',
      action: data.totals.loanOutstanding == null && canOpenLoan && loanHref ? (
        <ActionLink href={loanHref} variant="primary-pill" size="sm" icon="account_balance_wallet">
          {m.applyLoanNow}
        </ActionLink>
      ) : data.totals.loanOutstanding != null ? (
        <ActionLink href={href('loans')} variant="outline-pill" size="sm">
          {m.loans}
        </ActionLink>
      ) : undefined,
    },
  ];

  const navTabs: NavTabItem[] = tabDefs.map(([key, label, icon]) => ({
    id: key,
    label,
    icon,
    href: href(key),
    active: selected === key,
  }));

  const serviceCards: ServiceCardItem[] = data.eligibility.services.map((item) => {
    const targetHref = serviceActionMap[item.key];
    const minReq = item.key === 'fd' ? data.eligibility.minimumFd : item.key === 'rd' ? data.eligibility.minimumRd : item.key === 'savings' ? data.eligibility.minimumSavings : null;
    const minVal = item.key === 'fd' ? data.eligibility.minimumFdValue : item.key === 'rd' ? data.eligibility.minimumRdValue : item.key === 'savings' ? data.eligibility.minimumSavingsValue : null;
    const blockerMsg = serviceRequirementCopy(copy, data, item.blockingRequirement, minReq, minVal, money);
    const corrective = correctiveActionMap(item);
    const meta = SERVICE_META[item.key] ?? { icon: 'apps', tone: 'primary' as UiTone };
    const titleText = serviceTitleMap[item.key] ?? item.key;

    if (commonBaseBlocker) {
      return {
        id: item.key,
        title: titleText,
        icon: meta.icon,
        tone: meta.tone,
        status: item.eligible ? 'APPROVED' : 'REJECTED',
        statusLabel: item.eligible ? m.eligibleStatus : copy.statusBlockedLabel,
        statusTone: item.eligible ? 'success' : 'danger',
        enabled: item.eligible,
        rows: [],
        actions: item.eligible && targetHref && (canManage || item.key === 'statements') ? (
          <ActionLink href={targetHref} variant="primary-pill" size="sm">
            {titleText}
          </ActionLink>
        ) : undefined,
      };
    }

    return {
      id: item.key,
      title: titleText,
      subtitle: blockerMsg,
      icon: meta.icon,
      tone: meta.tone,
      status: item.eligible ? 'APPROVED' : item.initiationAllowed ? 'PENDING' : 'REJECTED',
      statusLabel: item.eligible ? m.eligibleStatus : item.initiationAllowed ? m.initiationPermittedBadge : copy.statusBlockedLabel,
      statusTone: item.eligible ? 'success' : item.initiationAllowed ? 'warning' : 'danger',
      enabled: item.eligible,
      rows: [
        { label: m.observedStatusLabel, value: item.observedValue },
        { label: m.requiredStatusLabel, value: item.requiredValue },
        ...(item.responsibleRole !== 'NONE'
          ? [{ label: m.responsibleRoleLabel, value: item.responsibleRole === 'CHECKER' ? m.roleChecker : m.roleMaker }]
          : []),
      ],
      actions: item.eligible && targetHref && (canManage || item.key === 'statements') ? (
        <ActionLink href={targetHref} variant="primary-pill" size="sm">
          {titleText}
        </ActionLink>
      ) : (
        <>
          <ActionButton type="button" variant="secondary" size="sm" disabled>
            {titleText}
          </ActionButton>
          {corrective && (access === 'maker' || (access === 'checker' && (corrective.href === nomineesWorkspaceHref || item.blockingRequirement === 'PRODUCT_REQUIRED'))) && (
            <ActionLink href={corrective.href} variant="outline-pill" size="sm">
              {corrective.label}
            </ActionLink>
          )}
        </>
      ),
    };
  });

  const collectionItems: RecordListItem[] = data.collections.map((item) => ({
    id: item.ref,
    title: item.ref,
    subtitle: amount(item.amount),
    meta: item.date,
    avatarIcon: 'receipt_long',
    avatarTone: 'primary',
  }));

  const caseItems: RecordListItem[] = data.cases.map((item) => ({
    id: item.id,
    title: item.caseRef,
    avatarIcon: 'assignment_ind',
    avatarTone: 'info',
    badges: [
      {
        status: item.stage,
        label: stageLabel(copy, item.stage),
        tone: item.stage === 'ADMITTED' ? 'success' : 'warning',
      },
    ],
    actions: (
      <ActionButton
        type="button"
        onClick={() => setApplicationCaseId(item.id)}
        variant="outline-pill"
        size="sm"
        icon="open_in_new"
      >
        {m.open}
      </ActionButton>
    ),
  }));

  return (
    <div className="workspace-stack">
      <PageHeader
        variant="hero"
        size="md"
        breadcrumbs={[{ label: copy.customerNavMembers, href: membersHref(scope) }, { label: m.profile }]}
        title={data.name}
        subtitle={`${data.memberNumber} · ${data.customerCode}`}
        scope={<>
          <StatusBadge
            status={data.membershipStatus}
            label={stageLabel(copy, data.membershipStatus)}
            tone={data.membershipStatus === 'approved' ? 'success' : 'warning'}
            size="sm"
          />
          <StatusBadge
            status={data.currentKyc ? 'APPROVED' : 'PENDING'}
            label={data.currentKyc ? m.kycComplete : copy.wp28CheckKycRequired}
            tone={data.currentKyc ? 'success' : 'warning'}
            size="sm"
          />
        </>}
        illustration={<DashboardIllustration variant="vault-shield" size="sm" />}
        actions={
          <ActionLink href={membersHref(scope)} variant="outline-pill" size="sm" icon="arrow_back">
            {copy.customerNavMembers}
          </ActionLink>
        }
      />

      {data.legacyReview && <InlineNotice tone="warning" message={m.legacy} />}

      <TabLinkStrip variant="pill-bar" size="md" ariaLabel={m.profile} tabs={navTabs} />

      {overview && (
        <>
          <MetricStrip variant="wave-compact" size="md" items={metrics} ariaLabel={m.profile} />

          <MemberLifecyclePanel lifecycle={data.lifecycle} copy={copy} memberReference={data.memberNumber} />

          {data.nominationSummary.pendingCount > 0 && (
            <InlineNotice
              tone="warning"
              message={`${copy.wp28OpVerifyNominees}: ${data.nominationSummary.nominationRef ?? data.nominationSummary.pendingRevision} (${data.nominationSummary.pendingStatus})`}
              action={
                <div className="workspace-row-actions">
                  <ActionLink href={nomineesWorkspaceHref} variant="primary-pill" size="sm">
                    {copy.customerNomineesTitle}
                  </ActionLink>
                  {data.nominationSummary.onboardingCaseId && (
                    <ActionButton
                      type="button"
                      onClick={() => setApplicationCaseId(data.nominationSummary.onboardingCaseId)}
                      variant="outline-pill"
                      size="sm"
                      icon="open_in_new"
                    >
                      {m.open}
                    </ActionButton>
                  )}
                </div>
              }
            />
          )}

          <PanelCard
            id="member-services-eligibility-heading"
            variant="elevated"
            size="md"
            icon="apps"
            iconTone="primary"
            title={m.services}
            headerAction={
              <StatusBadge
                status={data.eligibility.overallEligible ? 'APPROVED' : 'PENDING'}
                label={`${eligibleCount} / ${data.eligibility.services.length}`}
                size="sm"
              />
            }
          >
            <div className="workspace-stack">
              {commonBaseBlocker && (
                <InlineNotice
                  tone="warning"
                  message={[
                    serviceRequirementCopy(copy, data, commonBaseBlocker.blockingRequirement),
                    `${m.observedStatusLabel}: ${commonBaseBlocker.observedValue}`,
                    `${m.requiredStatusLabel}: ${commonBaseBlocker.requiredValue}`,
                    commonBaseBlocker.responsibleRole !== 'NONE'
                      ? `${m.responsibleRoleLabel}: ${commonBaseBlocker.responsibleRole === 'CHECKER' ? m.roleChecker : m.roleMaker}`
                      : null,
                  ].filter(Boolean).join(' · ')}
                  action={commonBlockerAction ? (
                    commonBlockerAction.caseId ? (
                      <ActionButton
                        type="button"
                        onClick={() => setApplicationCaseId(commonBlockerAction.caseId)}
                        variant="primary-pill"
                        size="sm"
                        icon={commonBlockerAction.icon}
                      >
                        {commonBlockerAction.label}
                      </ActionButton>
                    ) : commonBlockerAction.href ? (
                      <ActionLink href={commonBlockerAction.href} variant="primary-pill" size="sm" icon={commonBlockerAction.icon}>
                        {commonBlockerAction.label}
                      </ActionLink>
                    ) : undefined
                  ) : undefined}
                />
              )}
              <ServiceCardGrid variant={commonBaseBlocker ? 'compact' : 'elevated'} size="md" items={serviceCards} />
            </div>
          </PanelCard>
        </>
      )}

      {selected === 'personal' && (
        <PanelCard id="member-personal-heading" variant="elevated" size="md" icon="person" iconTone="primary" title={m.contact}>
          <dl className="workspace-kv-list">
            {[
              [copy.customerDobLabel, data.dateOfBirth],
              [m.phone, data.maskedPhone],
              [m.email, data.maskedEmail],
              [m.address, access ? data.address : null],
            ].map(([lbl, value]) => (
              <div key={String(lbl)}>
                <dt>{lbl}</dt>
                <dd>{value || '—'}</dd>
              </div>
            ))}
          </dl>
          {canManage && (
            <StartOnboardingButton
              scope={scope}
              branch={branch}
              copy={copy}
              memberId={data.id}
              kind="CHANGE"
              className="nidhi-action nidhi-action--primary-pill nidhi-action--md"
            >
              {m.change}
            </StartOnboardingButton>
          )}
        </PanelCard>
      )}

      {selected === 'documents' && (
        <PanelCard
          id="member-documents-heading"
          variant="elevated"
          size="md"
          icon="badge"
          iconTone="primary"
          title={m.documents}
          headerAction={
            <StatusBadge
              status={data.currentKyc ? 'APPROVED' : 'PENDING'}
              label={data.currentKyc ? m.kycComplete : copy.wp28CheckKycRequired}
              tone={data.currentKyc ? 'success' : 'warning'}
              size="sm"
            />
          }
        >
          <div className="workspace-stack">
            <dl className="nidhi-modal-kv-grid">
              <div>
                <dt>{copy.membership}</dt>
                <dd>{stageLabel(copy, data.membershipStatus)}</dd>
              </div>
              <div>
                <dt>{copy.dep.kycLabel}</dt>
                <dd>{data.currentKyc ? m.kycComplete : copy.wp28CheckKycRequired}</dd>
              </div>
              <div>
                <dt>{m.onboarding}</dt>
                <dd>{data.cases.length}</dd>
              </div>
            </dl>
            <p className="workspace-muted">{data.currentKyc ? m.manual : m.legacy}</p>
            {canManage && (
              <div>
                <StartOnboardingButton
                  scope={scope}
                  branch={branch}
                  copy={copy}
                  memberId={data.id}
                  kind="KYC_RENEWAL"
                  icon="verified_user"
                  className="nidhi-action nidhi-action--primary-pill nidhi-action--md"
                >
                  {m.renew}
                </StartOnboardingButton>
              </div>
            )}
            {access && caseItems.length > 0 ? (
              <RecordList variant="compact-rows" size="md" listClassName="member-records" items={caseItems} />
            ) : (
              <EmptyState icon="badge" title={m.empty} />
            )}
          </div>
        </PanelCard>
      )}

      {selected === 'nominees' && (
        <PanelCard
          id="member-nominees-heading"
          variant="elevated"
          size="md"
          icon="family_restroom"
          iconTone="primary"
          title={copy.customerNomineesTitle}
          headerAction={access ? (
            <MemberProfileQuickActions
              mode="nominees"
              member={{ id: data.id, name: data.name, memberNumber: data.memberNumber }}
              copy={copy}
              language={language}
              branch={branch}
              scope={scope}
              access={access}
              businessDate={businessDate}
            />
          ) : undefined}
        >
          {data.nominees.length > 0 ? (
            <RecordList
              variant="directory-cards"
              size="md"
              listClassName="member-records"
              items={data.nominees.map((item) => ({
                id: item.id,
                title: item.nomineeRef,
                subtitle: `${item.relationship} · ${item.sharePct}%`,
                meta: item.effectiveFrom,
                avatarIcon: 'family_restroom',
                avatarTone: 'info',
              }))}
            />
          ) : (
            <EmptyState icon="family_restroom" title={m.empty} />
          )}
        </PanelCard>
      )}

      {selected === 'shares' && (
        <PanelCard
          id="member-shares-heading"
          variant="elevated"
          size="md"
          icon="pie_chart"
          iconTone="primary"
          title={m.shares}
          headerAction={
            <div className="workspace-row-actions">
              <StatusBadge
                status="ACTIVE"
                tone="primary"
                label={`${formatIndianNumber(data.netShareCount)} · ${formatIndianInr(data.totalShareValue)}`}
                size="sm"
              />
              {canOpenShare && sharesHref && (
                <ActionLink href={sharesHref} variant="primary-pill" size="sm" icon="shopping_cart">
                  {m.purchaseShares}
                </ActionLink>
              )}
            </div>
          }
        >
          <MemberShareholdingTable
            ledger={data.shareholdingLedger}
            pendingApplications={data.pendingShareApplications}
            pendingShareTotal={data.pendingShareTotal}
            pendingShareValue={data.pendingShareValue}
            copy={copy}
            purchaseHref={canOpenShare ? sharesHref : null}
          />
        </PanelCard>
      )}

      {['deposits', 'loans', 'statements'].includes(selected) && (
        <PanelCard
          id="member-accounts-heading"
          variant="elevated"
          size="md"
          icon={selected === 'deposits' ? 'savings' : selected === 'loans' ? 'account_balance_wallet' : 'account_balance'}
          iconTone="primary"
          title={tabDefs.find(([key]) => key === selected)?.[1] ?? m.deposits}
          headerAction={
            selected === 'deposits' && canOpenDeposit && depositHref ? (
              <ActionLink href={depositHref} variant="primary-pill" size="sm" icon="savings">
                {m.depositNow}
              </ActionLink>
            ) : selected === 'loans' && canOpenLoan && loanHref ? (
              <ActionLink href={loanHref} variant="primary-pill" size="sm" icon="account_balance_wallet">
                {m.applyLoanNow}
              </ActionLink>
            ) : undefined
          }
        >
          {(() => {
            const depositKinds = Array.from(new Set(data.deposits.map((item) => item.kind))).sort();
            const depositStatuses = Array.from(new Set(data.deposits.map((item) => item.status))).sort();
            const loanStatuses = Array.from(new Set(data.loans.map((item) => item.status))).sort();
            const statusOptions = selected === 'deposits'
              ? depositStatuses
              : selected === 'loans'
                ? loanStatuses
                : Array.from(new Set([...depositStatuses, ...loanStatuses])).sort();
            const typeOptions = selected === 'deposits'
              ? depositKinds
              : selected === 'statements'
                ? [...depositKinds, ...(data.loans.length > 0 ? ['LOAN'] : [])]
                : [];
            const needle = accountSearch.trim().toLowerCase();
            const filteredDeposits = selected !== 'loans'
              ? data.deposits.filter((item) => {
                  if (accountTypeFilter !== 'ALL' && item.kind !== accountTypeFilter) return false;
                  if (accountStatusFilter !== 'ALL' && item.status !== accountStatusFilter) return false;
                  if (needle && !item.accountNumber.toLowerCase().includes(needle) && !item.kind.toLowerCase().includes(needle)) return false;
                  return true;
                })
              : [];
            const filteredLoans = selected !== 'deposits'
              ? data.loans.filter((item) => {
                  if (selected === 'statements' && accountTypeFilter !== 'ALL' && accountTypeFilter !== 'LOAN') return false;
                  if (accountStatusFilter !== 'ALL' && item.status !== accountStatusFilter) return false;
                  if (needle && !item.loanCode.toLowerCase().includes(needle)) return false;
                  return true;
                })
              : [];
            const activeFilterCount =
              (accountSearch.trim() ? 1 : 0) +
              (accountTypeFilter !== 'ALL' ? 1 : 0) +
              (accountStatusFilter !== 'ALL' ? 1 : 0);

            const accountItems: RecordListItem[] = [
              ...filteredDeposits.map((item): RecordListItem => ({
                id: item.id,
                title: item.accountNumber,
                subtitle: `${item.kind} · ${amount(item.postedPrincipal)}`,
                avatarIcon: 'savings',
                avatarTone: 'success',
                badges: [
                  {
                    status: item.status.toUpperCase(),
                    label: item.status,
                    tone: item.status === 'active' ? 'success' : item.status === 'closed' ? 'neutral' : 'warning',
                  },
                ],
                actions: (
                  <div className="workspace-row-actions">
                    <ActionButton
                      type="button"
                      onClick={() => setTimelineDepositId(item.id)}
                      variant="outline-pill"
                      size="sm"
                      icon="timeline"
                    >
                      {copy.timelineViewBtn}
                    </ActionButton>
                    {selected === 'statements' && (
                      <>
                        <ActionLink href={statement('deposit', item.id, 'pdf')} variant="primary-pill" size="sm" icon="picture_as_pdf">
                          PDF
                        </ActionLink>
                        <ActionLink href={statement('deposit', item.id, 'csv')} variant="outline-pill" size="sm" icon="download">
                          CSV
                        </ActionLink>
                      </>
                    )}
                  </div>
                ),
              })),
              ...filteredLoans.map((item): RecordListItem => ({
                id: item.id,
                title: item.loanCode,
                subtitle: amount(item.outstandingPrincipal),
                avatarIcon: 'account_balance_wallet',
                avatarTone: 'info',
                badges: [
                  {
                    status: item.status.toUpperCase(),
                    label: item.status,
                    tone: item.status === 'active' ? 'success' : item.status === 'closed' ? 'neutral' : 'warning',
                  },
                ],
                actions: (
                  <div className="workspace-row-actions">
                    <ActionButton
                      type="button"
                      onClick={() => setTimelineLoanId(item.id)}
                      variant="outline-pill"
                      size="sm"
                      icon="timeline"
                    >
                      {copy.timelineViewBtn}
                    </ActionButton>
                    {selected === 'statements' && (
                      <>
                        <ActionLink href={statement('loan', item.id, 'pdf')} variant="primary-pill" size="sm" icon="picture_as_pdf">
                          PDF
                        </ActionLink>
                        <ActionLink href={statement('loan', item.id, 'csv')} variant="outline-pill" size="sm" icon="download">
                          CSV
                        </ActionLink>
                      </>
                    )}
                  </div>
                ),
              })),
            ];
            return (
              <div className="workspace-stack">
                {(data.deposits.length > 0 || data.loans.length > 0) && (
                  <FilterBar
                    copy={copy}
                    search={accountSearch}
                    onSearchChange={setAccountSearch}
                    searchPlaceholder={copy.uiSearchPlaceholder}
                    activeFilterCount={activeFilterCount}
                    onClear={() => {
                      setAccountSearch('');
                      setAccountTypeFilter('ALL');
                      setAccountStatusFilter('ALL');
                    }}
                    selects={[
                      ...(typeOptions.length > 0
                        ? [{
                            id: 'member-account-type-filter',
                            label: copy.dep.schemeNameLabel,
                            value: accountTypeFilter,
                            onChange: setAccountTypeFilter,
                            options: [
                              { value: 'ALL', label: copy.uiAll },
                              ...typeOptions.map((val) => ({
                                value: val,
                                label: val === 'LOAN' ? m.loans : val,
                              })),
                            ],
                          }]
                        : []),
                      ...(statusOptions.length > 0
                        ? [{
                            id: 'member-account-status-filter',
                            label: copy.statusLabel,
                            value: accountStatusFilter,
                            onChange: setAccountStatusFilter,
                            options: [
                              { value: 'ALL', label: copy.uiAll },
                              ...statusOptions.map((val) => ({ value: val, label: val })),
                            ],
                          }]
                        : []),
                    ]}
                  />
                )}
                {accountItems.length > 0 ? (
                  <RecordList variant="directory-cards" size="md" listClassName="member-records" items={accountItems} />
                ) : selected === 'deposits' ? (
                  <EmptyState
                    icon="savings"
                    title={m.noDeposits}
                    action={canOpenDeposit && depositHref ? (
                      <ActionLink href={depositHref} variant="primary-pill" size="sm" icon="savings">
                        {m.depositNow}
                      </ActionLink>
                    ) : undefined}
                  />
                ) : selected === 'loans' ? (
                  <EmptyState
                    icon="account_balance_wallet"
                    title={m.noLoans}
                    action={canOpenLoan && loanHref ? (
                      <ActionLink href={loanHref} variant="primary-pill" size="sm" icon="account_balance_wallet">
                        {m.applyLoanNow}
                      </ActionLink>
                    ) : undefined}
                  />
                ) : (
                  <EmptyState icon="description" title={m.noStatements} />
                )}
              </div>
            );
          })()}
        </PanelCard>
      )}

      {(overview || selected === 'collections') && (
        <PanelCard
          id="member-collections-heading"
          variant="elevated"
          size="md"
          icon="receipt_long"
          iconTone="primary"
          title={copy.customerNavCollections}
          headerAction={
            <ActionLink
              href={`${NIDHI_CUSTOMER_COLLECTIONS_PATH}?${scope}&member=${encodeURIComponent(data.id)}`}
              variant="outline-pill"
              size="sm"
              trailingIcon="arrow_forward"
            >
              {copy.customerNavCollections}
            </ActionLink>
          }
        >
          {collectionItems.length > 0 ? (
            <RecordList variant="compact-rows" size="md" listClassName="member-records" items={collectionItems} />
          ) : (
            <EmptyState icon="receipt_long" title={copy.customerNoReceipts} />
          )}
        </PanelCard>
      )}

      {(overview || selected === 'activity') && (
        <PanelCard
          id="member-activity-heading"
          variant="elevated"
          size="md"
          icon="analytics"
          iconTone="primary"
          title={m.timeline}
          headerAction={access ? (
            <MemberProfileQuickActions
              mode="exit"
              member={{ id: data.id, name: data.name, memberNumber: data.memberNumber }}
              copy={copy}
              language={language}
              branch={branch}
              scope={scope}
              access={access}
              businessDate={businessDate}
            />
          ) : undefined}
        >
          {access && caseItems.length > 0 ? (
            <RecordList variant="compact-rows" size="md" listClassName="member-records" items={caseItems} />
          ) : (
            <EmptyState icon="history" title={m.empty} />
          )}
        </PanelCard>
      )}

      {applicationCaseId && (
        <MemberApplicationModal
          open={Boolean(applicationCaseId)}
          onClose={() => setApplicationCaseId(null)}
          caseId={applicationCaseId}
          copy={copy}
          language={language}
          branch={branch}
          scope={scope}
          access={access}
        />
      )}

      <DepositTimelineModal
        copy={copy}
        language={language}
        activeBranchId={branch}
        businessDate={businessDate}
        accountId={timelineDepositId}
        fullViewHref={
          timelineDepositId
            ? `${NIDHI_CUSTOMER_DEPOSITS_PATH}?${scope}&tab=accounts&accountId=${encodeURIComponent(timelineDepositId)}`
            : undefined
        }
        onClose={() => setTimelineDepositId(null)}
      />

      <LoanTimelineModal
        copy={copy}
        language={language}
        activeBranchId={branch}
        businessDate={businessDate}
        loanId={timelineLoanId}
        fullViewHref={
          timelineLoanId
            ? `${NIDHI_CUSTOMER_LENDING_PATH}?${scope}&tab=portfolio&loanId=${encodeURIComponent(timelineLoanId)}`
            : undefined
        }
        onClose={() => setTimelineLoanId(null)}
      />
    </div>
  );
}
