import { ActionLink } from '@/components/nidhi/ui';
import prisma from '@/lib/db';
import { companyPolicyEnabled } from '@/lib/nidhi/companyProductPolicy';
import { COMPANY_POLICIES_PATH, NIDHI_CUSTOMER_COMPANY_SETUP_PATH } from '@/lib/nidhi/edition';
import { getPhase1SetupOverview } from '@/lib/nidhi/phase1Setup';
import { getPhase2SetupOverview } from '@/lib/nidhi/phase2Setup';
import { getPhase3SetupOverview } from '@/lib/nidhi/phase3Setup';
import { getPhase4SetupOverview } from '@/lib/nidhi/phase4Setup';
import { getPhase5SetupOverview } from '@/lib/nidhi/phase5Setup';
import CustomerWorkspaceFrame, {
  CustomerDeniedView,
  loadCustomerWorkspaceContext,
  type CustomerPreferences,
} from '../../CustomerWorkspaceFrame';
import Phase1CompanySetupClient from './Phase1CompanySetupClient';
import Phase2CompanySetupClient from './Phase2CompanySetupClient';
import Phase3CompanySetupClient from './Phase3CompanySetupClient';
import Phase4CompanySetupClient from './Phase4CompanySetupClient';
import Phase5CompanySetupClient from './Phase5CompanySetupClient';

function pickSingle(raw?: string | string[]): string | null {
  if (Array.isArray(raw)) return raw[0]?.trim() || null;
  return raw?.trim() || null;
}

export default async function NidhiCompanySetupPage({
  searchParams,
}: {
  searchParams: Promise<
    CustomerPreferences & { phase?: string | string[]; tab?: string | string[]; section?: string | string[]; screen?: string | string[]; asOf?: string | string[] }
  >;
}) {
  const requested = await searchParams;
  const ctx = await loadCustomerWorkspaceContext(requested);
  if (ctx.status === 'denied') {
    return <CustomerDeniedView language={ctx.language} dict={ctx.dict} />;
  }

  const { dict, workspace, result } = ctx;
  const label = dict.nidhi;

  if (!workspace.capabilities.viewGovernance && !workspace.capabilities.adminCompany) {
    return (
      <CustomerWorkspaceFrame ctx={ctx} title={label.ph1NavCompanySetup} activePath={NIDHI_CUSTOMER_COMPANY_SETUP_PATH}>
        <section className="card workspace-denied-card" role="alert">
          <h1>{label.ph1NavCompanySetup}</h1>
          <p>{label.customerAdminRequired}</p>
        </section>
      </CustomerWorkspaceFrame>
    );
  }

  const phaseParam = pickSingle(requested.phase);
  const asOfParam = pickSingle(requested.asOf);
  const initialSection = pickSingle(requested.section);
  const initialTab = pickSingle(requested.tab);
  const initialScreen = pickSingle(requested.screen);

  if (phaseParam === '5') {
    const initialPhase5 = await getPhase5SetupOverview(result.staff, asOfParam ?? undefined, workspace.activeBranch.id);
    return (
      <CustomerWorkspaceFrame
        ctx={ctx}
        title={label.ph5WorkspaceTitle}
        activePath={`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=5`}
      >
        <Phase5CompanySetupClient
          copy={label}
          activeBranchId={workspace.activeBranch.id}
          scopeQuery={ctx.scopeQuery}
          initialData={initialPhase5}
          initialTab={initialTab ?? initialSection}
        />
      </CustomerWorkspaceFrame>
    );
  }

  if (phaseParam === '4') {
    const initialPhase4 = await getPhase4SetupOverview(result.staff, asOfParam ?? undefined, workspace.activeBranch.id);
    return (
      <CustomerWorkspaceFrame
        ctx={ctx}
        title={label.ph4WorkspaceTitle}
        activePath={`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=4`}
      >
        <Phase4CompanySetupClient
          copy={label}
          activeBranchId={workspace.activeBranch.id}
          scopeQuery={ctx.scopeQuery}
          initialData={initialPhase4}
          initialTab={initialTab ?? initialSection}
        />
      </CustomerWorkspaceFrame>
    );
  }

  if (phaseParam === '3') {
    const initialPhase3 = await getPhase3SetupOverview(result.staff, asOfParam ?? undefined, workspace.activeBranch.id);
    return (
      <CustomerWorkspaceFrame
        ctx={ctx}
        title={label.ph3WorkspaceTitle}
        activePath={`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=3`}
      >
        {!workspace.isReadOnlyViewer && await companyPolicyEnabled(prisma,result.staff.tenantId) &&
          <ActionLink href={COMPANY_POLICIES_PATH + ctx.scopeQuery}>{label.companyPolicyTitle}</ActionLink>}
        <Phase3CompanySetupClient
          copy={label}
          activeBranchId={workspace.activeBranch.id}
          scopeQuery={ctx.scopeQuery}
          initialData={initialPhase3}
          initialTab={initialTab ?? initialSection}
          initialScreen={initialScreen}
        />
      </CustomerWorkspaceFrame>
    );
  }

  if (phaseParam === '2') {
    const initialPhase2 = await getPhase2SetupOverview(result.staff, asOfParam ?? undefined, workspace.activeBranch.id);
    return (
      <CustomerWorkspaceFrame
        ctx={ctx}
        title={label.ph2WorkspaceTitle}
        activePath={`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=2`}
      >
        <Phase2CompanySetupClient
          copy={label}
          activeBranchId={workspace.activeBranch.id}
          scopeQuery={ctx.scopeQuery}
          initialData={initialPhase2}
          initialTab={initialTab ?? initialSection}
          initialScreen={initialScreen}
        />
      </CustomerWorkspaceFrame>
    );
  }

  const initialData = await getPhase1SetupOverview(result.staff, asOfParam);

  return (
    <CustomerWorkspaceFrame
      ctx={ctx}
      title={label.ph1NavCompanySetup}
      activePath={`${NIDHI_CUSTOMER_COMPANY_SETUP_PATH}?phase=1`}
    >
      <Phase1CompanySetupClient
        copy={label}
        activeBranchId={workspace.activeBranch.id}
        scopeQuery={ctx.scopeQuery}
        initialData={initialData}
        initialSection={initialSection}
        initialScreen={initialScreen}
      />
    </CustomerWorkspaceFrame>
  );
}
