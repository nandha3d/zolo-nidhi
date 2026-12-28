import { workspaceFormats } from '@/lib/nidhi/workspaceDisplay';
import {
  ActionLink,
  DashboardIllustration,
  InlineNotice,
  MetricStrip,
  PageHeader,
  PanelCard,
  QueueList,
  StatusBadge,
  TimelineList,
  type MetricItem,
  type QueueListItem,
  type TimelineEvent,
  type UiTone,
} from '@/components/nidhi/ui';
import { getNidhiCustomerDashboard } from '@/lib/nidhi/customerDashboard';
import {
  NIDHI_CUSTOMER_ACCOUNTING_PATH,
  NIDHI_CUSTOMER_APP_PATH,
  NIDHI_CUSTOMER_APPROVALS_PATH,
  NIDHI_CUSTOMER_COLLECTIONS_PATH,
  NIDHI_CUSTOMER_COMPLIANCE_PATH,
  NIDHI_CUSTOMER_DEPOSITS_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_CUSTOMER_MEMBERS_PATH,
  NIDHI_CUSTOMER_PROFILE_PATH,
  NIDHI_CUSTOMER_SHARES_PATH,
  NIDHI_CUSTOMER_TELLER_PATH,
} from '@/lib/nidhi/edition';
import CustomerWorkspaceFrame, {
  CustomerDeniedView,
  loadCustomerWorkspaceContext,
  type CustomerPreferences,
} from './CustomerWorkspaceFrame';
import { GuidedTourWelcomeBanner } from './CustomerGuidedTour';

const ACTIVITY_TONES: UiTone[] = ['primary', 'info', 'success', 'warning'];

export default async function NidhiCustomerDashboard({
  searchParams,
}: {
  searchParams: Promise<CustomerPreferences>;
}) {
  const ctx = await loadCustomerWorkspaceContext(await searchParams);
  if (ctx.status === 'denied') {
    return <CustomerDeniedView language={ctx.language} dict={ctx.dict} />;
  }

  const dashboard = await getNidhiCustomerDashboard(ctx.result);
  const { dict, language, workspace, session, formattedDate, scopeQuery } = ctx;
  const label = dict.nidhi;
  const { numbers, money: inr, timestamps: dateFmt } = workspaceFormats(language, ctx.display?.preferences);
  const reviewer = workspace.financialAuthority.reviewer;
  const authority = [
    reviewer === 'maker' ? label.customerMaker : reviewer === 'checker' ? label.customerChecker : null,
    workspace.financialAuthority.teller ? label.tellerWorkbench : null,
  ].filter(Boolean).join(' · ');
  const role = dict.roles[workspace.role as keyof typeof dict.roles];

  const primaryAction = reviewer === 'checker' && workspace.capabilities.viewGovernance
    ? { href: NIDHI_CUSTOMER_APPROVALS_PATH + scopeQuery, label: label.customerNavApprovals, icon: 'fact_check' }
    : workspace.financialAuthority.teller && workspace.capabilities.viewTeller
      ? { href: NIDHI_CUSTOMER_TELLER_PATH + scopeQuery, label: label.customerNavTeller, icon: 'point_of_sale' }
      : reviewer === 'maker' && workspace.capabilities.viewCollections
        ? { href: NIDHI_CUSTOMER_COLLECTIONS_PATH + scopeQuery, label: label.customerNavCollections, icon: 'receipt_long' }
        : { href: NIDHI_CUSTOMER_PROFILE_PATH + scopeQuery, label: label.customerNavProfile, icon: 'manage_accounts' };

  const primaryMetrics: MetricItem[] = dashboard ? [
    {
      id: 'deposit-liability',
      label: label.customerDepositBalanceLabel,
      value: inr.format(Number(dashboard.depositLiability)),
      icon: 'account_balance',
      tone: 'info',
      trendIcon: 'trending_up',
      asOf: `${label.uiAsOfLabel} ${formattedDate}`,
      href: workspace.capabilities.viewDeposits ? NIDHI_CUSTOMER_DEPOSITS_PATH + scopeQuery : undefined,
    },
    {
      id: 'loan-outstanding',
      label: label.customerLoanPrincipalLabel,
      value: inr.format(Number(dashboard.loanOutstanding)),
      icon: 'swap_horiz',
      tone: 'success',
      trendIcon: 'trending_up',
      asOf: `${label.uiAsOfLabel} ${formattedDate}`,
      href: workspace.capabilities.viewLending ? NIDHI_CUSTOMER_LENDING_PATH + scopeQuery : undefined,
    },
    {
      id: 'available-cash',
      label: label.customerCashBalanceLabel,
      value: dashboard.tellerSession ? inr.format(Number(dashboard.tellerSession.availableCash)) : label.uiUnavailableLabel,
      unavailable: !dashboard.tellerSession,
      helper: dashboard.tellerSession ? dashboard.tellerSession.status : label.customerNoActiveSession,
      icon: 'account_balance_wallet',
      tone: 'primary',
      href: workspace.capabilities.viewTeller ? NIDHI_CUSTOMER_TELLER_PATH + scopeQuery : undefined,
    },
    {
      id: 'pending-approvals',
      label: label.pendingApprovalsCount,
      value: numbers.format(dashboard.totalPendingApprovals),
      icon: 'groups',
      tone: 'warning',
      asOf: `${label.uiAsOfLabel} ${formattedDate}`,
      href: workspace.capabilities.viewGovernance ? `${NIDHI_CUSTOMER_APPROVALS_PATH}${scopeQuery}&tab=AWAITING_REVIEW` : undefined,
    },
  ] : [];

  const secondaryMetrics: MetricItem[] = dashboard ? [
    {
      id: 'active-members',
      label: label.customerActiveMembers,
      value: numbers.format(dashboard.members),
      icon: 'check_circle',
      watermarkIcon: 'groups',
      tone: 'success',
      href: workspace.capabilities.viewMembers ? NIDHI_CUSTOMER_MEMBERS_PATH + scopeQuery : undefined,
    },
    {
      id: 'active-fd',
      label: label.customerActiveFixed,
      value: numbers.format(dashboard.fixedDeposits),
      icon: 'account_balance',
      watermarkIcon: 'account_balance',
      tone: 'primary',
      href: workspace.capabilities.viewDeposits ? `${NIDHI_CUSTOMER_DEPOSITS_PATH}${scopeQuery}&tab=accounts` : undefined,
    },
    {
      id: 'active-rd',
      label: label.customerActiveRecurring,
      value: numbers.format(dashboard.recurringDeposits),
      icon: 'sync',
      watermarkIcon: 'sync',
      tone: 'info',
      href: workspace.capabilities.viewDeposits ? `${NIDHI_CUSTOMER_DEPOSITS_PATH}${scopeQuery}&tab=rd` : undefined,
    },
    {
      id: 'maturing-soon',
      label: label.customerMaturityPayoutDate,
      value: numbers.format(dashboard.maturingSoonCount),
      helper: `${label.customerOverdueLoansLabel}: ${numbers.format(dashboard.overdueLoansCount)}`,
      icon: 'event_available',
      watermarkIcon: 'event_note',
      tone: 'danger',
      href: workspace.capabilities.viewDeposits ? `${NIDHI_CUSTOMER_DEPOSITS_PATH}${scopeQuery}&tab=maturity` : undefined,
    },
  ] : [];

  const queueItems: QueueListItem[] = dashboard ? [
    {
      id: 'pending-kyc-members-row',
      label: label.wp28CheckKycRequired,
      value: numbers.format(dashboard.pendingKycMembers),
      tone: 'warning',
      href: workspace.capabilities.viewMembers ? `${NIDHI_CUSTOMER_MEMBERS_PATH}${scopeQuery}&tab=directory&filter=kyc_pending` : undefined,
    },
    {
      id: 'pending-share-apps-row',
      label: label.customerNavShares,
      value: numbers.format(dashboard.pendingShareApplications),
      tone: 'primary',
      href: workspace.capabilities.viewShares ? `${NIDHI_CUSTOMER_SHARES_PATH}${scopeQuery}&tab=applications` : undefined,
    },
    {
      id: 'draft-deposits-row',
      label: `${label.customerNavDeposits} (${label.policyPending})`,
      value: `${numbers.format(dashboard.draftDepositsCount)} · ${inr.format(Number(dashboard.draftDepositsAmount))}`,
      tone: 'info',
      href: workspace.capabilities.viewDeposits ? `${NIDHI_CUSTOMER_DEPOSITS_PATH}${scopeQuery}&tab=applications` : undefined,
    },
    {
      id: 'draft-loans-row',
      label: label.memberOnboarding.initiatedLoanDraftsHeading,
      value: numbers.format(dashboard.draftLoansCount),
      tone: 'success',
      href: workspace.capabilities.viewLending ? `${NIDHI_CUSTOMER_LENDING_PATH}${scopeQuery}&tab=pipeline` : undefined,
    },
    {
      id: 'pending-approvals-row',
      label: label.pendingApprovalsCount,
      value: numbers.format(dashboard.totalPendingApprovals),
      tone: 'info',
      href: workspace.capabilities.viewGovernance ? `${NIDHI_CUSTOMER_APPROVALS_PATH}${scopeQuery}&tab=AWAITING_REVIEW` : undefined,
    },
    {
      id: 'held-ledger-days-row',
      label: label.heldLedgerDaysCount,
      value: numbers.format(dashboard.queues.heldLedgerDays),
      tone: 'warning',
      href: workspace.capabilities.viewFinance ? `${NIDHI_CUSTOMER_ACCOUNTING_PATH}${scopeQuery}&tab=ledger` : undefined,
    },
    {
      id: 'review-settlements-row',
      label: label.reviewSettlementsCount,
      value: numbers.format(dashboard.queues.reviewSettlements),
      tone: 'primary',
      href: workspace.capabilities.viewDeposits ? `${NIDHI_CUSTOMER_DEPOSITS_PATH}${scopeQuery}&tab=maturity` : undefined,
    },
    {
      id: 'unknown-payouts-row',
      label: label.unknownPayoutAttemptsCount,
      value: numbers.format(dashboard.queues.unknownPayoutAttempts),
      tone: 'neutral',
      href: workspace.capabilities.viewFinance ? `${NIDHI_CUSTOMER_ACCOUNTING_PATH}${scopeQuery}&tab=payouts` : undefined,
    },
    {
      id: 'teller-exceptions-row',
      label: label.tellerExceptionsCount,
      value: numbers.format(dashboard.queues.tellerExceptions),
      tone: 'success',
      href: workspace.capabilities.viewTeller ? `${NIDHI_CUSTOMER_TELLER_PATH}${scopeQuery}&tab=session` : undefined,
    },
  ] : [];

  const activityEvents: TimelineEvent[] = dashboard
    ? dashboard.recentAudit.map((item, idx) => ({
        id: item.id,
        title: `${item.action} · ${item.entityType}`,
        timestamp: dateFmt.format(new Date(item.createdAt)),
        tone: ACTIVITY_TONES[idx % ACTIVITY_TONES.length],
      }))
    : [];

  const activityHref = workspace.capabilities.viewGovernance
    ? NIDHI_CUSTOMER_APPROVALS_PATH + scopeQuery
    : NIDHI_CUSTOMER_PROFILE_PATH + scopeQuery;

  return (
    <CustomerWorkspaceFrame ctx={ctx} title={dict.sidebar.dashboard} activePath={NIDHI_CUSTOMER_APP_PATH}>
      <PageHeader
        variant="hero"
        size="lg"
        title={dict.sidebar.dashboard}
        subtitle={`${workspace.companyName} · ${workspace.activeBranch.name} · ${formattedDate}`}
        scope={<>
          <StatusBadge status="ACTIVE" variant="dot" tone="primary" size="sm" label={session.user.name} />
          <StatusBadge status="ACTIVE" variant="soft" tone="success" size="sm" label={role} />
          <StatusBadge
            status={authority ? 'REVIEW_ONLY' : 'ACTIVE'}
            variant="soft"
            tone="info"
            size="sm"
            label={authority || label.customerStatusActive}
          />
        </>}
        illustration={<DashboardIllustration variant="growth-coins" size="lg" />}
        actions={
          <ActionLink
            href={primaryAction.href}
            variant="primary-pill"
            size="md"
            icon={primaryAction.icon}
            trailingIcon="arrow_forward"
          >
            {primaryAction.label}
          </ActionLink>
        }
      />

      <GuidedTourWelcomeBanner copy={label.tour} />

      {dashboard ? (
        <div className="workspace-stack">
          <MetricStrip
            variant="wave-featured"
            size="lg"
            items={primaryMetrics}
            ariaLabel={dict.sidebar.dashboard}
          />
          <MetricStrip
            variant="wave-compact"
            size="md"
            items={secondaryMetrics}
            ariaLabel={label.uiOverview}
          />

          <div className="nidhi-dashboard-split">
            <PanelCard
              id="dashboard-queues-title"
              variant="elevated"
              size="md"
              icon="list_alt"
              iconTone="primary"
              title={label.opsQueueSummary}
              headerAction={workspace.capabilities.viewGovernance ? (
                <ActionLink
                  href={NIDHI_CUSTOMER_APPROVALS_PATH + scopeQuery}
                  variant="outline-pill"
                  size="sm"
                  trailingIcon="arrow_forward"
                >
                  {label.customerNavApprovals}
                </ActionLink>
              ) : undefined}
              footer={(workspace.capabilities.viewFinance || workspace.capabilities.viewGovernance) ? (
                <div className="nidhi-action-grid-2">
                  {workspace.capabilities.viewFinance && (
                    <ActionLink
                      href={NIDHI_CUSTOMER_ACCOUNTING_PATH + scopeQuery}
                      variant="soft-tile"
                      size="md"
                      icon="analytics"
                    >
                      {label.customerNavAccounting}
                    </ActionLink>
                  )}
                  {workspace.capabilities.viewGovernance && (
                    <ActionLink
                      href={NIDHI_CUSTOMER_COMPLIANCE_PATH + scopeQuery}
                      variant="soft-tile"
                      size="md"
                      icon="verified_user"
                    >
                      {label.customerNavCompliance}
                    </ActionLink>
                  )}
                </div>
              ) : undefined}
            >
              <QueueList variant="status-dots" size="md" items={queueItems} />
            </PanelCard>

            <PanelCard
              id="dashboard-activity-title"
              variant="elevated"
              size="md"
              icon="history"
              iconTone="primary"
              title={label.customerAuditLogTitle}
              headerAction={
                <ActionLink
                  href={activityHref}
                  variant="outline-pill"
                  size="sm"
                  trailingIcon="arrow_forward"
                >
                  {dict.dashboard.viewAll}
                </ActionLink>
              }
            >
              <TimelineList
                variant="vertical-track"
                size="md"
                events={activityEvents}
                emptyMessage={label.uiNoRecords}
              />
            </PanelCard>
          </div>
        </div>
      ) : (
        <InlineNotice
          tone="info"
          message={label.customerSummaryUnavailable}
          action={
            <ActionLink href={NIDHI_CUSTOMER_PROFILE_PATH + scopeQuery} variant="outline-pill" size="sm">
              {label.customerNavProfile}
            </ActionLink>
          }
        />
      )}
    </CustomerWorkspaceFrame>
  );
}
