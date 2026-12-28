import { notFound } from 'next/navigation';
import prisma from '@/lib/db';
import { supportedLanguages } from '@/lib/i18n';
import { readStaffMfaPolicyInTx } from '@/lib/mfaPolicy';
import { getTenantSettings } from '@/lib/tenant';
import { getSubscription } from '@/lib/subscription';
import { isSystemEmailConfigured } from '@/lib/notify/channels/email';
import { getNidhiCompanyAdminWorkspace } from '@/lib/nidhi/customerAdmin';
import { memberStatementDownloadsEnabled } from '@/lib/nidhi/memberPortalStatements';
import { displayHistory, zones } from '@/lib/nidhi/workspaceSettings';
import {
  NIDHI_CUSTOMER_SETTINGS_PATH, NIDHI_CUSTOMER_COMPANY_PATH, NIDHI_CUSTOMER_STAFF_PATH,
  NIDHI_CUSTOMER_PROFILE_PATH, NIDHI_CUSTOMER_COMPANY_SETUP_PATH, NIDHI_CUSTOMER_ACCOUNTING_PATH,
  NIDHI_CUSTOMER_COMPLIANCE_PATH,
} from '@/lib/nidhi/edition';
import { ActionLink, PanelCard, PageHeader } from '@/components/nidhi/ui';
import CustomerWorkspaceFrame, { CustomerDeniedView, loadCustomerWorkspaceContext, type CustomerPreferences } from '../CustomerWorkspaceFrame';
import SettingsClient from './SettingsClient';

export default async function SettingsPage({ searchParams }: { searchParams: Promise<CustomerPreferences> }) {
  const ctx = await loadCustomerWorkspaceContext(await searchParams);
  if (ctx.status === 'denied') return <CustomerDeniedView language={ctx.language} dict={ctx.dict} />;
  const { display, workspace, result, scopeQuery, dict } = ctx;
  if (!display || !workspace.capabilities.adminCompany || result.staff.role !== 'superadmin') notFound();
  const { tenantId, branchId, appType } = result.staff;
  const [company, mfa, enrolled, history, settings, plan, statements, email, templates] = await Promise.all([
    getNidhiCompanyAdminWorkspace(result.staff),
    readStaffMfaPolicyInTx(prisma, tenantId),
    prisma.user.count({ where: { tenantId, branchId, appType, deletedAt: null, status: 'active', totpSecret: { not: null } } }),
    displayHistory(tenantId), getTenantSettings(tenantId), getSubscription(tenantId),
    memberStatementDownloadsEnabled(tenantId), isSystemEmailConfigured(tenantId).catch(() => false),
    prisma.notificationTemplate.count({ where: { tenantId, isActive: true } }),
  ]);
  const c = dict.nidhi;
  const s = dict.settings;
  const profile = company.profile;
  const status = (enabled: boolean) => enabled ? s.enabled : s.disabled;
  const channel = (key: string, configured: boolean, allowed = true) => {
    if (!allowed) return c.wsLocked;
    if (!configured) return c.wsUnavailable;
    return status(settings.whatsapp_sms_active !== 'false' && settings[key] === 'true');
  };
  const links = [
    [NIDHI_CUSTOMER_ACCOUNTING_PATH + scopeQuery, c.customerNavAccounting],
    [NIDHI_CUSTOMER_COMPLIANCE_PATH + scopeQuery, c.customerNavCompliance],
    [NIDHI_CUSTOMER_COMPANY_SETUP_PATH + scopeQuery + '&phase=2', c.customerBankSplitTitle],
    [NIDHI_CUSTOMER_COMPANY_SETUP_PATH + scopeQuery + '&phase=3', c.ph3NavFinancialPolicies],
  ];
  return (
    <CustomerWorkspaceFrame ctx={ctx} title={dict.sidebar.settings} activePath={NIDHI_CUSTOMER_SETTINGS_PATH}>
      <PageHeader title={workspace.companyName} subtitle={c.wsScope} variant="banner" size="sm" />
      <SettingsClient display={display} branch={branchId} copy={c} labels={s} history={history}
        languages={supportedLanguages} zones={zones} sampleTime={new Date().toISOString()}>
        <div className="nidhi-settings-grid">
          <PanelCard title={c.customerCompanyProfileTitle} icon="domain" variant="tinted"
            headerAction={<ActionLink size="sm" href={NIDHI_CUSTOMER_COMPANY_PATH + scopeQuery + '&edit=profile'}>{s.edit}</ActionLink>}>
            <dl className="nidhi-kv-grid">
              {[[c.legalEntityNameLabel, profile.legalName], [c.customerRegNumberLabel, profile.registrationNumber],
                [c.emailLabel, profile.supportEmail], [c.phoneLabel, profile.supportPhone],
                [c.customerAddressLabel, profile.address], [c.customerTimezoneLabel, profile.timezone],
                [c.customerFiscalStartMonth, profile.fiscalYearStartMonth]].map(([label, value]) =>
                <div className="nidhi-kv-item" key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>)}
            </dl>
          </PanelCard>
          <PanelCard title={c.mfaCompanyTitle} icon="verified_user" iconTone="success">
            <p>{mfa.companyEnabled ? c.mfaCompanyEnabled : c.mfaCompanyDisabled}</p>
            <p>{c.wsEnrolled} · {enrolled}</p>
            <div className="nidhi-settings-actions">
              <ActionLink href={NIDHI_CUSTOMER_STAFF_PATH + scopeQuery}>{c.customerNavStaff}</ActionLink>
              <ActionLink href={NIDHI_CUSTOMER_PROFILE_PATH + scopeQuery} variant="outline-pill">{c.customerNavProfile}</ActionLink>
            </div>
          </PanelCard>
          <PanelCard title={dict.sidebar.notifications} icon="notifications" iconTone="info">
            <dl className="nidhi-kv-grid">
              {[[s.channelSms, channel('notify_channel_sms', !!settings.msg91_auth_key, plan?.whatsappSmsEnabled === true)],
                [s.channelWhatsapp, channel('notify_channel_whatsapp', !!settings.msg91_auth_key && !!settings.msg91_whatsapp_number, plan?.whatsappSmsEnabled === true)],
                [s.channelEmail, channel('notify_channel_email', email)], [c.wsTemplates, templates]].map(([label, value]) =>
                <div className="nidhi-kv-item" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </PanelCard>
          <PanelCard title={dict.sidebar.reports} icon="description">
            <p>{c.wsReceipt} · {plan?.receiptPdfAllowed ? status(settings.receipt_pdf_active === 'true') : c.wsLocked}</p>
            <p>{c.memberDownloadStatement} · {status(statements)}</p>
            <div className="nidhi-settings-actions">{links.map(([href, title]) =>
              <ActionLink key={href} href={href} size="sm" variant="outline-pill">{title}</ActionLink>)}</div>
          </PanelCard>
        </div>
      </SettingsClient>
    </CustomerWorkspaceFrame>
  );
}
