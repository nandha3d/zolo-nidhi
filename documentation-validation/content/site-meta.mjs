// Shared site metadata, real role matrix, navigation, and offline HTML layout shell
// Strictly customer-facing: zero internal QA defect IDs, credentials, or source code.

export const SITE_META = {
  productName: 'NidhiCore Finance',
  docTitle: 'NidhiCore Finance — Client User Manual & Training Centre',
  docVersion: '1.1.0',
  appVersion: '1.0.0',
  gitBranch: 'feature/nidhi-v2-policy-governance-overrides',
  commitSha: 'e4bd9ebe',
  commitShort: 'e4bd9ebe',
  generatedDate: '2026-12-25',
  lastVerifiedDate: '2026-12-25',
  phases: ['Phase 1: Legal Entity & Statutory Setup', 'Phase 2: Branches, Staff, Banking & Share Capital', 'Phase 3: Financial Policies, Limits & Disclosures', 'Phase 4: Deposit & Loan Products Lifecycle', 'Phase 5: Daily Operations & Go-Live Readiness'],
  supportNote: 'All examples, figures, and screenshots use synthetic demonstration data. Production financial execution is disabled in sandbox and demo environments.',
};

export const ROLES = [
  { id: 'all', label: 'All Roles' },
  { id: 'owner_admin', label: 'System Admin / Owner' },
  { id: 'management_authority', label: 'Authorized Management (MD / Board)' },
  { id: 'branch_manager', label: 'Branch Manager' },
  { id: 'maker', label: 'Maker (Preparer)' },
  { id: 'checker', label: 'Checker (Approver)' },
  { id: 'ca_reviewer', label: 'Chartered Accountant (CA)' },
  { id: 'cs_reviewer', label: 'Company Secretary (CS)' },
  { id: 'legal_reviewer', label: 'Legal Reviewer' },
  { id: 'teller', label: 'Teller / Cashier' },
  { id: 'accountant', label: 'Accountant' },
  { id: 'collection_agent', label: 'Collection Agent' },
  { id: 'compliance_officer', label: 'Compliance Officer' },
  { id: 'auditor', label: 'Auditor' },
  { id: 'member', label: 'Member / Customer' },
  { id: 'readonly', label: 'Read-Only Viewer' },
];

// Grounded in actual customerWorkspace.ts / customerNavigation.ts / governancePermissions.ts capabilities
export const ROLE_PERMISSION_MATRIX = [
  { module: 'Dashboard', route: '/nidhi/app', owner_admin: 'Full', management_authority: 'View', branch_manager: 'Branch', maker: 'View', checker: 'View', ca_reviewer: 'View', cs_reviewer: 'View', legal_reviewer: 'View', teller: 'View', accountant: 'View', collection_agent: 'View', compliance_officer: 'View', auditor: 'View', member: 'No (Portal)', readonly: 'View' },
  { module: 'Members & KYC', route: '/nidhi/app/members', owner_admin: 'Manage', management_authority: 'View', branch_manager: 'Branch', maker: 'Prepare', checker: 'Approve', ca_reviewer: 'View', cs_reviewer: 'View', legal_reviewer: 'View', teller: 'View', accountant: 'View', collection_agent: 'View', compliance_officer: 'Review', auditor: 'View', member: 'Self Only', readonly: 'View' },
  { module: 'Share Capital', route: '/nidhi/app/shares', owner_admin: 'Manage', management_authority: 'View', branch_manager: 'Branch', maker: 'Prepare', checker: 'Approve', ca_reviewer: 'View', cs_reviewer: 'Review', legal_reviewer: 'View', teller: 'View', accountant: 'Post/View', collection_agent: 'No', compliance_officer: 'Review', auditor: 'View', member: 'Self Only', readonly: 'View' },
  { module: 'Deposits (SB / FD / RD)', route: '/nidhi/app/deposits', owner_admin: 'Manage', management_authority: 'View', branch_manager: 'Branch', maker: 'Prepare', checker: 'Approve', ca_reviewer: 'View', cs_reviewer: 'View', legal_reviewer: 'View', teller: 'Counter', accountant: 'View', collection_agent: 'View', compliance_officer: 'Review', auditor: 'View', member: 'Self Only', readonly: 'View' },
  { module: 'Loans & Collateral', route: '/nidhi/app/lending', owner_admin: 'Manage', management_authority: 'View', branch_manager: 'Branch', maker: 'Prepare', checker: 'Approve', ca_reviewer: 'View', cs_reviewer: 'View', legal_reviewer: 'View', teller: 'View', accountant: 'View', collection_agent: 'View', compliance_officer: 'Review', auditor: 'View', member: 'Self Only', readonly: 'View' },
  { module: 'Collections', route: '/nidhi/app/collections', owner_admin: 'Manage', management_authority: 'View', branch_manager: 'Branch', maker: 'Prepare', checker: 'Approve', ca_reviewer: 'View', cs_reviewer: 'View', legal_reviewer: 'View', teller: 'Receive', accountant: 'Reconcile', collection_agent: 'Collect', compliance_officer: 'View', auditor: 'View', member: 'Self Receipts', readonly: 'View' },
  { module: 'Teller & Cash Drawer', route: '/nidhi/app/teller', owner_admin: 'Oversee', management_authority: 'View', branch_manager: 'Branch', maker: 'Prepare', checker: 'Approve Close', ca_reviewer: 'No', cs_reviewer: 'No', legal_reviewer: 'No', teller: 'Operate', accountant: 'Reconcile', collection_agent: 'No', compliance_officer: 'View', auditor: 'View', member: 'No', readonly: 'View' },
  { module: 'Accounting & Ledger', route: '/nidhi/app/accounting', owner_admin: 'Manage', management_authority: 'View', branch_manager: 'Branch Reports', maker: 'Prepare', checker: 'Approve', ca_reviewer: 'Review', cs_reviewer: 'View', legal_reviewer: 'No', teller: 'View', accountant: 'Manage', compliance_officer: 'View', auditor: 'View', member: 'No', readonly: 'View' },
  { module: 'Approvals Queue', route: '/nidhi/app/approvals', owner_admin: 'No Auto*', management_authority: 'Propose/View', branch_manager: 'Routine Closure Limit', maker: 'Submit/Track', checker: 'Approve/Return', ca_reviewer: 'View', cs_reviewer: 'View', legal_reviewer: 'View', teller: 'Hidden', accountant: 'If Maker/Checker*', collection_agent: 'Hidden', compliance_officer: 'Review', auditor: 'View', member: 'No', readonly: 'View' },
  { module: 'Compliance & Governance', route: '/nidhi/app/compliance', owner_admin: 'View Only*', management_authority: 'View/Propose', branch_manager: 'Branch View', maker: 'Submit', checker: 'Review', ca_reviewer: 'Financial Review', cs_reviewer: 'Statutory Review', legal_reviewer: 'Legal Review', teller: 'Hidden', accountant: 'View', compliance_officer: 'Manage', auditor: 'View', member: 'No', readonly: 'View' },
  { module: 'Statutory Overrides (NIDHI-52)', route: '/nidhi/app/compliance?tab=statutoryOverrides', owner_admin: 'View Only (No Bypass)', management_authority: 'Create / Authority Approve', branch_manager: 'View Only', maker: 'Create / Submit / Upload External Evidence', checker: 'Final Checker Approve / Activate / Revoke', ca_reviewer: 'Financial Review Only', cs_reviewer: 'Compliance Review Only', legal_reviewer: 'Legal Review Only', teller: 'No', accountant: 'View Only', collection_agent: 'No', compliance_officer: 'Compliance Review', auditor: 'View Only', member: 'No', readonly: 'View Only' },
  { module: 'Operational Policies (Cat. C)', route: '/nidhi/app/compliance?tab=operationalPolicies', owner_admin: 'View Only (No Bypass)', management_authority: 'Configure / Propose / Revoke', branch_manager: 'View Only', maker: 'Create / Propose', checker: 'Approve / Reject / Revoke', ca_reviewer: 'View Only', cs_reviewer: 'View Only', legal_reviewer: 'View Only', teller: 'No', accountant: 'View Only', collection_agent: 'No', compliance_officer: 'View Only', auditor: 'View Only', member: 'No', readonly: 'View Only' },
  { module: 'Company Setup (Phases 1–5)', route: '/nidhi/app/company/setup', owner_admin: 'Manage', management_authority: 'View', branch_manager: 'Branch View', maker: 'Prepare', checker: 'Approve', ca_reviewer: 'P1 Financials', cs_reviewer: 'P1 Statutory', legal_reviewer: 'P1 Legal', teller: 'Hidden', accountant: 'Sections 03/06', compliance_officer: 'Sections 01–04', auditor: 'View', member: 'No', readonly: 'View' },
  { module: 'Company Profile & Branches', route: '/nidhi/app/company', owner_admin: 'Full', management_authority: 'Restricted', branch_manager: 'Restricted', maker: 'Restricted', checker: 'Restricted', ca_reviewer: 'Restricted', cs_reviewer: 'Restricted', legal_reviewer: 'Restricted', teller: 'Hidden', accountant: 'Restricted', collection_agent: 'Hidden', compliance_officer: 'Restricted', auditor: 'Restricted', member: 'No', readonly: 'Restricted' },
  { module: 'Staff & Role Grants', route: '/nidhi/app/staff', owner_admin: 'Full (No Self-Grant)', management_authority: 'Restricted', branch_manager: 'Restricted', maker: 'Restricted', checker: 'Restricted', ca_reviewer: 'Restricted', cs_reviewer: 'Restricted', legal_reviewer: 'Restricted', teller: 'Hidden', accountant: 'Restricted', collection_agent: 'Hidden', compliance_officer: 'Restricted', auditor: 'Restricted', member: 'No', readonly: 'Restricted' },
  { module: 'Practice Sandbox', route: '/nidhi/app/sandbox', owner_admin: 'Sandbox Only', management_authority: 'Sandbox Only', branch_manager: 'Sandbox Only', maker: 'Sandbox Only', checker: 'Sandbox Only', ca_reviewer: 'Sandbox Only', cs_reviewer: 'Sandbox Only', legal_reviewer: 'Sandbox Only', teller: 'Hidden', accountant: 'Sandbox Only', collection_agent: 'Hidden', compliance_officer: 'Sandbox Only', auditor: 'View', member: 'No', readonly: 'View' },
  { module: 'Member Self-Service Portal', route: '/nidhi/member', owner_admin: 'No', management_authority: 'No', branch_manager: 'No', maker: 'No', checker: 'No', ca_reviewer: 'No', cs_reviewer: 'No', legal_reviewer: 'No', teller: 'No', accountant: 'No', collection_agent: 'No', compliance_officer: 'No', auditor: 'No', member: 'Full (Self)', readonly: 'No' },
  { module: 'My Profile & Password', route: '/nidhi/app/profile', owner_admin: 'Full', management_authority: 'Full', branch_manager: 'Full', maker: 'Full', checker: 'Full', ca_reviewer: 'Full', cs_reviewer: 'Full', legal_reviewer: 'Full', teller: 'Full', accountant: 'Full', collection_agent: 'Full', compliance_officer: 'Full', auditor: 'Full', member: 'Member Portal', readonly: 'Restricted' },
];

export const NAV_GROUPS = [
  {
    label: 'Start Here',
    items: [
      { id: 'home', title: 'Documentation Home', url: 'index.html', roles: 'all' },
      { id: 'getting-started', title: '1–2. Getting Started & Layout', url: 'guides/getting-started/index.html', roles: 'all' },
      { id: 'role-guides', title: 'Role Guides & Permissions', url: 'role-guides/index.html', roles: 'all' },
      { id: 'role-playbooks', title: 'Role Step-by-Step Playbooks', url: 'role-playbooks/index.html', roles: 'all' },
    ],
  },
  {
    label: 'Setup & Administration',
    items: [
      { id: 'administration', title: '3. Organisation Setup (P1–P5)', url: 'guides/administration/index.html', roles: 'owner_admin,branch_manager,maker,checker,compliance_officer,accountant,auditor,readonly' },
    ],
  },
  {
    label: 'Members & Deposits',
    items: [
      { id: 'members', title: '4. Members & Customers', url: 'guides/members/index.html', roles: 'owner_admin,branch_manager,maker,checker,teller,collection_agent,compliance_officer,auditor,readonly' },
      { id: 'share-capital', title: '5. Share Capital', url: 'guides/share-capital/index.html', roles: 'owner_admin,branch_manager,maker,checker,accountant,compliance_officer,auditor,readonly' },
      { id: 'savings', title: '6. Savings Accounts', url: 'guides/savings/index.html', roles: 'owner_admin,branch_manager,maker,checker,teller,accountant,member,readonly' },
      { id: 'fixed-deposits', title: '7. Fixed Deposits (FD)', url: 'guides/fixed-deposits/index.html', roles: 'owner_admin,branch_manager,maker,checker,teller,accountant,member,readonly' },
      { id: 'recurring-deposits', title: '8. Recurring Deposits (RD)', url: 'guides/recurring-deposits/index.html', roles: 'owner_admin,branch_manager,maker,checker,teller,collection_agent,accountant,member,readonly' },
    ],
  },
  {
    label: 'Lending & Operations',
    items: [
      { id: 'loans', title: '9. Loan Management', url: 'guides/loans/index.html', roles: 'owner_admin,branch_manager,maker,checker,accountant,collection_agent,member,readonly' },
      { id: 'collateral', title: '10. Collateral & Secured Lending', url: 'guides/collateral/index.html', roles: 'owner_admin,branch_manager,maker,checker,compliance_officer,auditor,readonly' },
      { id: 'collections', title: '11. Collections Management', url: 'guides/collections/index.html', roles: 'owner_admin,branch_manager,maker,checker,teller,collection_agent,accountant,readonly' },
      { id: 'teller', title: '12. Teller & Cash Operations', url: 'guides/teller/index.html', roles: 'owner_admin,branch_manager,maker,checker,teller,accountant,auditor,readonly' },
      { id: 'cheques', title: '13. Cheque Management', url: 'guides/cheques/index.html', roles: 'owner_admin,branch_manager,maker,checker,teller,accountant,auditor,readonly' },
    ],
  },
  {
    label: 'Finance, Governance & Reports',
    items: [
      { id: 'accounting', title: '14. Accounting & Ledger', url: 'guides/accounting/index.html', roles: 'owner_admin,branch_manager,maker,checker,accountant,auditor,readonly' },
      { id: 'approvals', title: '15. Approvals & Governance', url: 'guides/approvals/index.html', roles: 'owner_admin,branch_manager,maker,checker,compliance_officer,auditor,readonly' },
      { id: 'reports', title: '16. Reports & Dashboards', url: 'guides/reports/index.html', roles: 'owner_admin,branch_manager,accountant,compliance_officer,auditor,readonly' },
      { id: 'integrations', title: '17. External Integrations', url: 'guides/integrations/index.html', roles: 'owner_admin,accountant,compliance_officer,auditor,readonly' },
    ],
  },
  {
    label: 'Interactive Learning & Help',
    items: [
      { id: 'workflows', title: 'Walkthroughs & Diagrams', url: 'workflows/index.html', roles: 'all' },
      { id: 'screenshots', title: 'Screenshot Gallery (64)', url: 'screenshots/index.html', roles: 'all' },
      { id: 'financial-examples', title: 'Worked Financial Examples', url: 'financial-examples/index.html', roles: 'owner_admin,branch_manager,maker,checker,accountant,teller,auditor,readonly' },
      { id: 'daily-operations', title: '18. Daily / Monthly / Annual Ops', url: 'daily-operations/index.html', roles: 'all' },
      { id: 'troubleshooting', title: '19. Troubleshooting KB', url: 'troubleshooting/index.html', roles: 'all' },
      { id: 'faq', title: '20. Frequently Asked Questions', url: 'faq/index.html', roles: 'all' },
      { id: 'glossary', title: '21. Glossary (A–Z)', url: 'glossary/index.html', roles: 'all' },
      { id: 'training', title: '22. Training & Practice Centre', url: 'training/index.html', roles: 'all' },
    ],
  },
  {
    label: 'Print & Release Info',
    items: [
      { id: 'downloads', title: 'Printable Guides & PDFs', url: 'downloads/index.html', roles: 'all' },
      { id: 'release-notes', title: 'Release Notes & Maintenance', url: 'release-notes/index.html', roles: 'all' },
    ],
  },
];

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderShotCard(shot, basePrefix, showOriginalFirst = false) {
  if (!shot) return '';
  const orig = `${basePrefix}screenshots/original/${shot.file}`;
  const annot = `${basePrefix}screenshots/annotated/${shot.file}`;
  const initialSrc = showOriginalFirst ? orig : annot;
  const curAttr = showOriginalFirst ? 'orig' : 'annot';
  const toggleText = showOriginalFirst ? 'Show Annotated' : 'Show Original';
  return `
  <figure class="shot-card">
    <div class="shot-card-bar">
      <span><strong>${esc(shot.title)}</strong> <span class="badge badge-neutral">${esc(shot.roleLabel || 'Staff')}</span></span>
      <span>
        <button type="button" class="btn btn-secondary btn-sm" data-toggle-shot>${toggleText}</button>
      </span>
    </div>
    <img src="${initialSrc}" data-orig="${orig}" data-annot="${annot}" data-current="${curAttr}" data-zoomable data-title="${esc(shot.title)}" data-caption="${esc(shot.caption)}" alt="${esc(shot.title)}" loading="lazy" />
    <figcaption class="shot-caption">${esc(shot.caption)} <em>(Click image to zoom or inspect full-screen.)</em></figcaption>
  </figure>`;
}

export function renderPage({ id, title, description, depth = 0, lang = 'en', breadcrumbs = [], toc = [], bodyHtml, prev = null, next = null, extraScripts = '' }) {
  const base = depth === 0 ? '' : '../'.repeat(depth);
  const roleOptions = ROLES.map((r) => `<option value="${r.id}">${esc(r.label)}</option>`).join('');
  const sidebarHtml = NAV_GROUPS.map((g) => {
    const itemsHtml = g.items.map((item) => {
      const active = item.id === id ? ' active' : '';
      return `<a class="nav-link${active}" data-id="${item.id}" data-roles="${item.roles}" href="${base}${item.url}"><span>${esc(item.title)}</span></a>`;
    }).join('');
    return `<div class="nav-group"><button type="button" class="nav-group-btn"><span>${esc(g.label)}</span><span>▾</span></button><div class="nav-group-items">${itemsHtml}</div></div>`;
  }).join('');

  const bcHtml = breadcrumbs.length
    ? `<nav class="breadcrumbs" aria-label="Breadcrumb"><a href="${base}index.html">Home</a>${breadcrumbs.map((b, i) => `<span class="sep">/</span>${b.url && i < breadcrumbs.length - 1 ? `<a href="${base}${b.url}">${esc(b.label)}</a>` : `<span>${esc(b.label)}</span>`}`).join('')}</nav>`
    : '';

  const tocHtml = toc.length
    ? `<aside class="toc-panel" aria-label="On this page"><div class="toc-title">On this page</div><ul class="toc-list">${toc.map((t) => `<li><a href="#${t.id}">${esc(t.label)}</a></li>`).join('')}</ul></aside>`
    : '';

  const pagerHtml = (prev || next)
    ? `<div class="article-pager">
        ${prev ? `<a class="pager-card" href="${base}${prev.url}"><div class="pager-label">← Previous</div><div class="pager-title">${esc(prev.title)}</div></a>` : '<div></div>'}
        ${next ? `<a class="pager-card" style="text-align:right" href="${base}${next.url}"><div class="pager-label">Next →</div><div class="pager-title">${esc(next.title)}</div></a>` : '<div></div>'}
      </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="${esc(lang)}" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)} — ${esc(SITE_META.productName)} User Manual</title>
  <meta name="description" content="${esc(description || SITE_META.docTitle)}" />
  <link rel="stylesheet" href="${base}assets/css/portal.css" />
</head>
<body data-base="${base}" data-page-id="${esc(id)}" data-lang="${esc(lang)}">
  <header class="topbar">
    <button type="button" class="icon-btn menu-toggle" id="menuToggle" aria-label="Toggle navigation">☰</button>
    <a class="brand" href="${base}index.html">
      <span class="brand-mark">NC</span>
      <span><span>NidhiCore Finance</span><span class="brand-sub">Client User Manual</span></span>
    </a>
    <div class="topbar-search">
      <span class="search-icon" aria-hidden="true">⌕</span>
      <input type="search" id="globalSearch" placeholder="Search guides, fields, errors, terms... (/)" aria-label="Search documentation" autocomplete="off" />
    </div>
    <div class="topbar-controls">
      <select id="roleFilter" class="control-select hide-mobile" aria-label="Filter documentation by role">${roleOptions}</select>
      <select id="langSelect" class="control-select hide-mobile" aria-label="Select documentation language">
        <option value="en">English (EN)</option>
        <option value="ta">தமிழ் (TA)</option>
        <option value="hi">हिन्दी (HI)</option>
      </select>
      <button type="button" class="icon-btn hide-mobile" id="focusToggle" title="Toggle full-screen reading mode">Focus</button>
      <button type="button" class="icon-btn" id="themeToggle" title="Toggle light or dark theme">Dark</button>
    </div>
  </header>
  <div id="searchDropdown" class="search-results-dropdown" role="region" aria-label="Search results"></div>

  <div class="shell">
    <nav id="portalSidebar" class="sidebar" aria-label="Documentation navigation">
      ${sidebarHtml}
    </nav>

    <div class="main-area">
      <main class="content-wrap">
        <div id="roleBanner" class="role-banner">
          <span>Filtering view for role: <strong id="roleBannerName">All Roles</strong>. <em>(Role filtering is a documentation convenience only and does not enforce application permissions.)</em></span>
          <button type="button" class="btn btn-secondary btn-sm" id="clearRoleFilter">Show All</button>
        </div>
        ${bcHtml}
        ${bodyHtml}
        ${pagerHtml}
        <footer class="portal-footer">
          <span><strong>${esc(SITE_META.productName)}</strong> Client User Manual v${SITE_META.docVersion} (App v${SITE_META.appVersion}) · Branch: ${esc(SITE_META.gitBranch)} · Last updated: ${SITE_META.lastVerifiedDate}</span>
          <span>Offline-ready · Demonstration data only (DEMO / NOT FOR FINANCIAL USE)</span>
        </footer>
      </main>
      ${tocHtml}
    </div>
  </div>

  <script src="${base}search-index/search-index.js"></script>
  <script src="${base}assets/js/portal.js"></script>
  ${extraScripts}
</body>
</html>`;
}
