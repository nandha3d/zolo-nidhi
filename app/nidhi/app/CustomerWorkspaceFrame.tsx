import Link from 'next/link';
import { Suspense, type CSSProperties, type ReactNode } from 'react';
import { notFound, redirect } from 'next/navigation';
import ModuleThemeSync from '@/components/layout/ModuleThemeSync';
import WorkspacePreference from '@/components/layout/WorkspacePreference';
import WorkspaceShell from '@/components/layout/WorkspaceShell';
import { InlineNotice } from '@/components/nidhi/ui';
import { readDisplay } from '@/lib/nidhi/workspaceSettings';
import { displayTheme, workspaceFormats } from '@/lib/nidhi/workspaceDisplay';
import { WorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import { auth } from '@/lib/auth';
import { getCurrentLanguage, getDictionarySync, supportedLanguages } from '@/lib/i18n';
import { getNidhiCustomerBranches } from '@/lib/nidhi/customerDashboard';
import { getNidhiCustomerNavigation } from '@/lib/nidhi/customerNavigation';
import { getNidhiCustomerWorkspace } from '@/lib/nidhi/customerWorkspace';
import {
  getNidhiCustomerProfile,
  NIDHI_CUSTOMER_APP_PATH,
  NIDHI_CUSTOMER_PROFILE_PATH,
  NIDHI_LOGIN_PATH,
  NIDHI_PRODUCT_NAME,
} from '@/lib/nidhi/edition';
import { getSetting } from '@/lib/tenant';
import { getThemePreset, THEME_PRESETS, THEME_SETTING_KEY } from '@/lib/themes';
import SignOutButton from '../SignOutButton';
import { CustomerGuidedTourProvider, GuidedTourTriggerButton } from './CustomerGuidedTour';
import './customer.css';

export type CustomerPreferences = { branch?: string; lang?: string; theme?: string };

export async function loadCustomerWorkspaceContext(requested: CustomerPreferences) {
  const profile = getNidhiCustomerProfile();
  if (!profile) notFound();
  const session = await auth();
  if (!session?.user?.id) redirect(NIDHI_LOGIN_PATH);

  const display = await readDisplay(profile.tenantId);
  const preferences = display?.preferences;
  const language = supportedLanguages.find((option) => option.code === requested.lang)?.code ??
    preferences?.language ?? await getCurrentLanguage(profile.tenantId);
  const dict = getDictionarySync(language);
  const result = await getNidhiCustomerWorkspace(requested.branch);
  if (result.status === 'unavailable') notFound();
  if (result.status === 'denied') {
    return { status: 'denied' as const, language, dict };
  }

  const [branches, defaultTheme] = await Promise.all([
    getNidhiCustomerBranches(result),
    getSetting(profile.tenantId, THEME_SETTING_KEY, 'default'),
  ]);
  const workspace = result.workspace;
  const themeOverride = requested.theme === 'default' ? 'default' : getThemePreset(requested.theme)?.key;
  const themeKey = themeOverride ?? preferences?.theme ?? getThemePreset(defaultTheme)?.key ?? 'default';
  const theme = displayTheme(themeKey, preferences);
  const variables = {
    '--primary': theme.primary,
    '--primary-dark': theme.primaryDark,
    '--primary-light': theme.primaryLight,
    '--accent': theme.accent,
    '--primary-border': `color-mix(in srgb, ${theme.primary} 28%, var(--surface))`,
    '--primary-tint': `color-mix(in srgb, ${theme.primary} 12%, var(--surface))`,
    '--primary-glow': `color-mix(in srgb, ${theme.primary} 28%, transparent)`,
  } as CSSProperties;
  const scopeQuery = '?' + new URLSearchParams({
    branch: workspace.activeBranch.id,
    ...(!display || requested.lang === language ? { lang: language } : {}),
    ...(!display || themeOverride ? { theme: themeKey } : {}),
  }).toString();
  const formattedDate = workspaceFormats(language, preferences).calendar
    .format(new Date(workspace.businessDate + 'T00:00:00Z'));

  return {
    status: 'ready' as const,
    profile,
    session,
    language,
    dict,
    result,
    workspace,
    branches,
    theme,
    display,
    themeKey,
    themeOverride,
    languageOverride: requested.lang === language,
    variables,
    scopeQuery,
    formattedDate,
  };
}

export type ReadyCustomerContext = Extract<Awaited<ReturnType<typeof loadCustomerWorkspaceContext>>, { status: 'ready' }>;

export function CustomerDeniedView({
  language,
  dict,
}: {
  language: string;
  dict: ReturnType<typeof getDictionarySync>;
}) {
  return (
    <main lang={language} className="page-content">
      <section className="card">
        <h1>{dict.nidhi.customerAccessDenied}</h1>
        <SignOutButton label={dict.nidhi.signOut} error={dict.nidhi.readError} />
      </section>
    </main>
  );
}

export default function CustomerWorkspaceFrame({
  ctx,
  title,
  activePath,
  children,
}: {
  ctx: ReadyCustomerContext;
  title: string;
  activePath: string;
  children: ReactNode;
}) {
  const { language, dict, workspace, branches, theme, themeKey, variables, scopeQuery, session, formattedDate } = ctx;
  const label = dict.nidhi;
  const roleLabel = dict.roles[workspace.role as keyof typeof dict.roles] ?? workspace.role;
  const initials = (session.user.name || 'N')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part: string) => part[0]?.toUpperCase() ?? '')
    .join('') || 'N';

  const activeHref = activePath.includes('?')
    ? `${activePath}&${scopeQuery.replace(/^\?/, '')}`
    : activePath + scopeQuery;

  return (
    <div lang={language} style={variables} className="nidhi-customer">
      <ModuleThemeSync {...theme} />
      <Suspense fallback={<InlineNotice tone="info" message={dict.pa.common.loading} />}>
        <CustomerGuidedTourProvider
          activeBranchId={workspace.activeBranch.id}
          scopeQuery={scopeQuery}
          productionFinancialExecution={workspace.productionFinancialExecution}
          role={workspace.role}
          financialAuthority={workspace.financialAuthority}
          isReadOnlyViewer={workspace.isReadOnlyViewer}
          copy={label.tour}
        >
        <WorkspaceShell
          brand={ctx.display?.preferences.brand || NIDHI_PRODUCT_NAME}
          logo={ctx.display?.logo}
          home={NIDHI_CUSTOMER_APP_PATH + scopeQuery}
          title={title}
          activeHref={activeHref}
          navigation={getNidhiCustomerNavigation(dict, workspace.capabilities, scopeQuery, {
            settingsEnabled: !!ctx.display,
            role: workspace.role,
            reviewer: workspace.financialAuthority.reviewer,
            teller: workspace.financialAuthority.teller,
            isReadOnlyViewer: workspace.isReadOnlyViewer,
          })}
          labels={{
            navigation: label.workspace,
            menu: label.customerOpenMenu,
            close: label.customerCloseMenu,
            collapse: label.customerCollapseMenu,
            expand: label.customerExpandMenu,
          }}
          footerSlot={
            <Link href={NIDHI_CUSTOMER_PROFILE_PATH + scopeQuery} className="user-info user-info-link" aria-label={label.customerNavProfile}>
              <span className="avatar" aria-hidden="true">{initials}</span>
              <span className="workspace-nav-label nidhi-sidebar-user">
                <span className="user-name">{session.user.name}</span>
                <span className="user-role">{roleLabel}</span>
              </span>
            </Link>
          }
          controls={<>
            <GuidedTourTriggerButton copy={label.tour} />
            <span className="nidhi-topbar-meta" title={workspace.companyName}>
              <span className="material-icons-outlined" aria-hidden="true">calendar_today</span>
              <time dateTime={workspace.businessDate}>{formattedDate}</time>
            </span>
            {branches.length > 1 ? (
              <WorkspacePreference
                name="branch"
                label={label.branch}
                value={workspace.activeBranch.id}
                options={branches.map((branch) => ({ value: branch.id, label: branch.name }))}
              />
            ) : (
              <span className="nidhi-topbar-meta">
                <span className="material-icons-outlined" aria-hidden="true">location_on</span>
                <span>{workspace.activeBranch.name}</span>
              </span>
            )}
            <WorkspacePreference
              name="lang"
              label={label.customerLanguage}
              value={ctx.display && !ctx.languageOverride ? '' : language}
              options={[
                ...(ctx.display ? [{ value: '', label: label.wsInherit + ' · ' + language }] : []),
                ...supportedLanguages.map((option) => ({ value: option.code, label: option.nativeName })),
              ]}
            />
            <WorkspacePreference
              name="theme"
              label={dict.settings.themeTitle}
              value={ctx.display && !ctx.themeOverride ? '' : themeKey}
              options={[
                ...(ctx.display ? [{ value: '', label: label.wsInherit }] : []),
                { value: 'default', label: dict.settings.themeDefault },
                ...THEME_PRESETS.map((preset) => ({ value: preset.key, label: preset.name })),
              ]}
            />
            <SignOutButton label={label.signOut} error={label.readError} />
          </>}
        >
          {workspace.isReadOnlyViewer && (
            <div className="nidhi-env-strip" role="status">
              <span className="nidhi-env-pill">{label.demoReadOnlyNotice}</span>
            </div>
          )}
          <WorkspaceFormats language={language} preferences={ctx.display?.preferences}>{children}</WorkspaceFormats>
        </WorkspaceShell>
        </CustomerGuidedTourProvider>
      </Suspense>
    </div>
  );
}
