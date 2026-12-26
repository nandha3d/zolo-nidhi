import fs from 'node:fs';
import path from 'node:path';
import { SITE_META, ROLES, ROLE_PERMISSION_MATRIX, NAV_GROUPS, esc, renderShotCard, renderPage } from './content/site-meta.mjs';
import { GUIDES_PART_1 } from './content/guides-part1.mjs';
import { GUIDES_PART_2 } from './content/guides-part2.mjs';
import { WALKTHROUGHS, PROCESS_DIAGRAMS } from './content/workflows-and-diagrams.mjs';
import { FINANCIAL_EXAMPLES } from './content/financial-examples.mjs';
import { ROLE_GUIDES, DAILY_OPS_CHECKLISTS, TROUBLESHOOTING_ITEMS, FAQ_ITEMS, GLOSSARY_TERMS, TRAINING_PATHS, QUIZ_QUESTIONS, ROUTE_ARTICLE_MAP } from './content/ops-training-kb.mjs';
import { TRANSLATION_PAGES } from './content/translations.mjs';
import { ROLE_PLAYBOOKS } from './content/role-playbooks.mjs';

const OUT = 'client-documentation';
const ALL_GUIDES = [...GUIDES_PART_1, ...GUIDES_PART_2];
const shotManifest = JSON.parse(fs.readFileSync('documentation-validation/screenshot-manifest.json', 'utf8'));
const SHOTS = Object.fromEntries(shotManifest.map((s) => [s.key, s]));

function writeOut(relPath, content) {
  const full = path.join(OUT, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

const searchIndex = [];
function addSearch(id, title, category, url, keywords, snippet) {
  searchIndex.push({
    id,
    title,
    category,
    url,
    keywords: String(keywords || ''),
    snippet: String(snippet || '').replace(/\s+/g, ' ').trim().slice(0, 420),
  });
}

// 1. Homepage (client-documentation/index.html)
{
  const moduleCards = ALL_GUIDES.map((g) => `
    <a class="card card-link" href="guides/${g.folder}/index.html">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <span class="badge badge-primary">${esc(g.chapter)}</span>
      </div>
      <h3>${esc(g.title)}</h3>
      <p>${esc(g.lead)}</p>
    </a>`).join('');

  const roleCards = ROLE_GUIDES.slice(0, 8).map((r) => `
    <a class="card card-link" href="role-guides/index.html#${r.id}">
      <h3>${esc(r.name)}</h3>
      <p>${esc(r.purpose)}</p>
    </a>`).join('');

  const body = `
    <section class="hero">
      <div class="hero-badges">
        <span class="hero-badge">Doc v${SITE_META.docVersion}</span>
        <span class="hero-badge">App v${SITE_META.appVersion}</span>
        <span class="hero-badge">Updated ${SITE_META.lastVerifiedDate}</span>
        <span class="hero-badge">Offline Ready</span>
        <span class="hero-badge">DEMO / SYNTHETIC DATA</span>
      </div>
      <h1>Welcome to the NidhiCore Finance Client Manual &amp; Training Centre</h1>
      <p>Complete, plain-English operational guides, annotated application screenshots, interactive walkthroughs, verified INR worked examples, role-based training paths, and printable manuals to help your team run NidhiCore independently.</p>
      <div class="hero-actions">
        <a class="btn btn-white" href="guides/getting-started/index.html">Start Here: Getting Started →</a>
        <a class="btn btn-ghost-white" href="role-playbooks/index.html">Role Step-by-Step Playbooks</a>
        <a class="btn btn-ghost-white" href="workflows/index.html">Interactive Walkthroughs</a>
        <a class="btn btn-ghost-white" href="training/index.html">Training Centre</a>
        <a class="btn btn-ghost-white" href="downloads/index.html">Printable Guides &amp; PDFs</a>
      </div>
    </section>

    <div class="callout callout-info">
      <span class="callout-title">Safety &amp; Demonstration Notice</span>
      ${esc(SITE_META.supportNote)} External banking, payment gateway, SMS/email, Tally sync, and antivirus scanning run in simulated/sandbox mode until live production credentials and statutory sign-offs are completed.
    </div>

    <div class="grid grid-4" style="margin:18px 0;">
      <div class="card"><div class="card-kpi">16</div><div class="card-kpi-label">Module Guides</div><p>Standardized 24-section guides with field tables.</p></div>
      <div class="card"><div class="card-kpi">${shotManifest.length}</div><div class="card-kpi-label">Annotated Screens</div><p>Original &amp; step-annotated real UI captures.</p></div>
      <div class="card"><div class="card-kpi">16 / 13</div><div class="card-kpi-label">Walkthroughs / Diagrams</div><p>Interactive simulations &amp; SVG lifecycles.</p></div>
      <div class="card"><div class="card-kpi">${ROLE_GUIDES.length}</div><div class="card-kpi-label">Roles Covered</div><p>Full permission matrix &amp; learning paths.</p></div>
    </div>

    <h2 id="quick-access">Popular Operational Workflows</h2>
    <div class="grid grid-3">
      <a class="card card-link" href="guides/administration/index.html"><h3>Company Setup (Phases 1–5)</h3><p>Complete legal entity, NOF, Rule 14 reserve, branches, banks, COA, and policies.</p></a>
      <a class="card card-link" href="guides/members/index.html"><h3>Member Onboarding &amp; KYC</h3><p>Duplicate screening, KYC uploads, nominee setup, and Checker admission.</p></a>
      <a class="card card-link" href="guides/fixed-deposits/index.html"><h3>Open a Fixed Deposit</h3><p>Quote maturity, obtain Checker approval, issue certificate, handle Rule 13(6) closure.</p></a>
      <a class="card card-link" href="guides/loans/index.html"><h3>Loan Sanction &amp; Disbursement</h3><p>Link collateral, validate LTV, approve sanction, lock repayment schedule.</p></a>
      <a class="card card-link" href="guides/teller/index.html"><h3>Teller Day-End Closing</h3><p>Open cash drawer, record movements, reconcile counts, lock session with Checker.</p></a>
      <a class="card card-link" href="daily-operations/index.html"><h3>Daily Operations Checklist</h3><p>Interactive opening, operating, closing, monthly, and annual checklists.</p></a>
    </div>

    <h2 id="by-module">Explore by Module (Chapters 1–17)</h2>
    <div class="grid grid-2">${moduleCards}</div>

    <h2 id="by-role">Explore by Role</h2>
    <p>Select your role in the top bar filter at any time to dim unrelated sidebar items, or browse dedicated guides below:</p>
    <div class="grid grid-4">${roleCards}</div>
    <p style="margin-top:10px;"><a class="btn btn-secondary btn-sm" href="role-guides/index.html">View All ${ROLE_GUIDES.length} Roles &amp; Complete Permission Matrix →</a></p>

    <h2 id="learning-help">Training, Financial Examples &amp; Support</h2>
    <div class="grid grid-3">
      <a class="card card-link" href="financial-examples/index.html"><span class="badge badge-success">Verified INR</span><h3>15 Worked Financial Examples</h3><p>FD payouts, premature closure, RD instalments, loan allocation, NOF &amp; Rule 14 math.</p></a>
      <a class="card card-link" href="troubleshooting/index.html"><span class="badge badge-warning">16 Scenarios</span><h3>Troubleshooting Knowledge Base</h3><p>Searchable error messages, safe recovery actions, and escalation guidance.</p></a>
      <a class="card card-link" href="faq/index.html"><span class="badge badge-info">19 Answers</span><h3>Frequently Asked Questions</h3><p>Clear answers organized across 11 operational categories.</p></a>
      <a class="card card-link" href="glossary/index.html"><span class="badge badge-neutral">A–Z</span><h3>Financial Glossary</h3><p>Plain-English definitions of 34 banking, Nidhi, and accounting terms.</p></a>
      <a class="card card-link" href="translations/ta/index.html"><span class="badge badge-primary">தமிழ்</span><h3>Tamil Quick-Start Summary</h3><p>Core onboarding steps &amp; financial terms in Tamil.</p></a>
      <a class="card card-link" href="translations/hi/index.html"><span class="badge badge-primary">हिन्दी</span><h3>Hindi Quick-Start Summary</h3><p>Core onboarding steps &amp; financial terms in Hindi.</p></a>
    </div>

    <h2 id="version-info">Version &amp; Supported Phases</h2>
    <div class="table-wrap"><table>
      <tbody>
        <tr><th>Product Name</th><td>${esc(SITE_META.productName)}</td><th>Documentation Version</th><td>v${SITE_META.docVersion}</td></tr>
        <tr><th>Application Version</th><td>v${SITE_META.appVersion}</td><th>Last Updated</th><td>${SITE_META.lastVerifiedDate}</td></tr>
        <tr><th>Integrated Branch</th><td>${esc(SITE_META.gitBranch)}</td><th>Commit Reference</th><td>${esc(SITE_META.commitShort)}</td></tr>
        <tr><th>Supported Phases</th><td colspan="3">${esc(SITE_META.phases.join(' · '))}</td></tr>
      </tbody>
    </table></div>
  `;

  writeOut('index.html', renderPage({
    id: 'home',
    title: 'Documentation Home',
    description: SITE_META.docTitle,
    depth: 0,
    toc: [
      { id: 'quick-access', label: 'Popular Workflows' },
      { id: 'by-module', label: 'Explore by Module' },
      { id: 'by-role', label: 'Explore by Role' },
      { id: 'learning-help', label: 'Training & Support' },
      { id: 'version-info', label: 'Version Info' },
    ],
    bodyHtml: body,
    next: { title: '1–2. Getting Started & Layout', url: 'guides/getting-started/index.html' },
  }));
  addSearch('home', 'NidhiCore Client Manual Home', 'Start Here', 'index.html', 'welcome overview home manual phases', 'Complete NidhiCore Finance client user manual, training centre, walkthroughs, worked examples, and printable guides.');
}

// 2. All 16 Module Guides (with ALL 24 standard sections + 11-col Field Table)
const guideNavOrder = ALL_GUIDES.map((g) => ({ id: g.id, title: `${g.chapter} — ${g.title}`, url: `guides/${g.folder}/index.html` }));
ALL_GUIDES.forEach((g, idx) => {
  const fieldRows = g.fields.map((f) => `<tr>${f.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('');
  const shotsHtml = g.shots.map((k) => renderShotCard(SHOTS[k], '../../')).join('');
  const stepsHtml = g.steps.map((s) => `<li>${esc(s)}</li>`).join('');
  const sections = [
    ['sec-1', '1', 'Feature Name', `<p><strong>${esc(g.title)}</strong> (${esc(g.chapter)})</p>`],
    ['sec-2', '2', 'Overview', `<p>${esc(g.overview)}</p>`],
    ['sec-3', '3', 'Business Purpose', `<p>${esc(g.purpose)}</p>`],
    ['sec-4', '4', 'Who Can Use This Feature', `<p>${esc(g.who)}</p>`],
    ['sec-5', '5', 'Required Permissions', `<p>${esc(g.permissions)}</p>`],
    ['sec-6', '6', 'Prerequisites', `<p>${esc(g.prerequisites)}</p>`],
    ['sec-7', '7', 'Navigation Path', `<p><strong>${esc(g.navPath)}</strong></p>`],
    ['sec-8', '8', 'Step-by-Step Instructions', `<ol class="step-list">${stepsHtml}</ol>`],
    ['sec-9', '9', 'Actual Application Screenshots', `<div class="shot-grid">${shotsHtml}</div>`],
    ['sec-10', '10', 'Field-by-Field Explanation (11-Column Reference)', `<div class="table-wrap"><table><thead><tr><th>Field Name</th><th>Description</th><th>Mandatory / Optional</th><th>Data Type</th><th>Accepted Values</th><th>Default Value</th><th>Validation Rules</th><th>Example Value</th><th>Editable?</th><th>Role Restrictions</th><th>Financial Impact</th></tr></thead><tbody>${fieldRows}</tbody></table></div>`],
    ['sec-11', '11', 'Mandatory & Optional Fields', `<p>${esc(g.mandatoryNotes)}</p>`],
    ['sec-12', '12', 'Validation Rules', `<p>${esc(g.validations)}</p>`],
    ['sec-13', '13', 'Business Rules', `<p>${esc(g.businessRules)}</p>`],
    ['sec-14', '14', 'Approval Requirements', `<p>${esc(g.approvals)}</p>`],
    ['sec-15', '15', 'Financial Impact', `<p>${esc(g.financialImpact)}</p>`],
    ['sec-16', '16', 'Expected Outcome', `<p>${esc(g.outcome)}</p>`],
    ['sec-17', '17', 'Status Changes', `<div class="callout callout-info"><span class="callout-title">Lifecycle Transitions</span>${esc(g.statuses)}</div>`],
    ['sec-18', '18', 'Generated Documents', `<p>${esc(g.documents)}</p>`],
    ['sec-19', '19', 'Common Mistakes', `<div class="callout callout-warning"><span class="callout-title">Watch Out For</span>${esc(g.mistakes)}</div>`],
    ['sec-20', '20', 'Error Handling & Recovery', `<p>${esc(g.errors)}</p>`],
    ['sec-21', '21', 'Reversal or Correction Procedure', `<p>${esc(g.reversal)}</p>`],
    ['sec-22', '22', 'Frequently Asked Questions', `<p>${esc(g.faqs)}</p>`],
    ['sec-23', '23', 'Related Features', `<p>${esc(g.related)}</p>`],
    ['sec-24', '24', 'Next Recommended Activity', `<p>${esc(g.next)}</p>`],
  ];

  const body = `
    <header class="article-header">
      <div class="article-eyebrow">
        <span class="badge badge-primary">${esc(g.chapter)}</span>
        <span class="badge badge-neutral">Audience: ${esc(g.roles)}</span>
        <span class="badge badge-info">DEMO / SANDBOX VERIFIED</span>
      </div>
      <h1>${esc(g.title)}</h1>
      <p class="lead">${esc(g.lead)}</p>
      <div class="article-toolbar">
        <button type="button" class="btn btn-secondary btn-sm" id="bookmarkBtn">Bookmark</button>
        <button type="button" class="btn btn-secondary btn-sm" id="completeBtn">Mark Complete</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="window.print()">Print Guide</button>
      </div>
    </header>
    ${sections.map(([sid, num, label, html]) => `<section class="guide-section" id="${sid}"><h2><span class="section-num">${num}</span>${esc(label)}</h2>${html}</section>`).join('')}
  `;

  writeOut(`guides/${g.folder}/index.html`, renderPage({
    id: g.id,
    title: g.title,
    description: g.lead,
    depth: 2,
    breadcrumbs: [{ label: 'Guides', url: 'index.html#by-module' }, { label: g.title }],
    toc: sections.map(([sid, num, label]) => ({ id: sid, label: `${num}. ${label}` })),
    bodyHtml: body,
    prev: idx > 0 ? guideNavOrder[idx - 1] : { title: 'Documentation Home', url: 'index.html' },
    next: idx < guideNavOrder.length - 1 ? guideNavOrder[idx + 1] : { title: 'Walkthroughs & Diagrams', url: 'workflows/index.html' },
  }));

  addSearch(
    g.id,
    `${g.chapter}: ${g.title}`,
    'Module Guide',
    `guides/${g.folder}/index.html`,
    `${g.chapter} ${g.roles} ${g.fields.map((f) => f[0]).join(' ')} ${g.statuses}`,
    `${g.lead} ${g.overview} ${g.businessRules}`
  );
});

// 3. Role Guides & Permission Matrix
{
  const matrixCols = [
    ['owner_admin', 'Sys Admin'], ['management_authority', 'Mgmt Auth'], ['branch_manager', 'Branch Mgr'], ['maker', 'Maker'], ['checker', 'Checker'],
    ['ca_reviewer', 'CA'], ['cs_reviewer', 'CS'], ['legal_reviewer', 'Legal'],
    ['teller', 'Teller'], ['accountant', 'Accountant'], ['collection_agent', 'Agent'], ['compliance_officer', 'Compliance'],
    ['auditor', 'Auditor'], ['member', 'Member'], ['readonly', 'Read-Only'],
  ];
  const matrixRows = ROLE_PERMISSION_MATRIX.map((r) => `
    <tr>
      <td><strong>${esc(r.module)}</strong><br><small style="color:var(--text-muted)">${esc(r.route)}</small></td>
      ${matrixCols.map(([k]) => `<td>${esc(r[k])}</td>`).join('')}
    </tr>`).join('');

  const cards = ROLE_GUIDES.map((r) => `
    <section class="guide-section" id="${r.id}" data-role-card="${r.id},all">
      <h2>${esc(r.name)}</h2>
      <div class="table-wrap"><table><tbody>
        <tr><th style="width:220px">Purpose</th><td>${esc(r.purpose)}</td></tr>
        <tr><th>Responsibilities</th><td>${esc(r.responsibilities)}</td></tr>
        <tr><th>Accessible Modules</th><td>${esc(r.modules)}</td></tr>
        <tr><th>Available Actions</th><td>${esc(r.actions)}</td></tr>
        <tr><th>Restricted Actions</th><td>${esc(r.restricted)}</td></tr>
        <tr><th>Approval Responsibilities</th><td>${esc(r.approvals)}</td></tr>
        <tr><th>Daily Activities</th><td>${esc(r.daily)}</td></tr>
        <tr><th>Monthly Activities</th><td>${esc(r.monthly)}</td></tr>
        <tr><th>Relevant Reports</th><td>${esc(r.reports)}</td></tr>
        <tr><th>Common Scenarios</th><td>${esc(r.scenarios)}</td></tr>
        <tr><th>Escalation</th><td>${esc(r.escalation)}</td></tr>
      </tbody></table></div>
    </section>`).join('');

  writeOut('role-guides/index.html', renderPage({
    id: 'role-guides',
    title: 'Role Guides & Permission Matrix',
    description: 'Complete guide to every NidhiCore role and supported permission.',
    depth: 1,
    breadcrumbs: [{ label: 'Role Guides & Permissions' }],
    toc: [{ id: 'matrix', label: 'Permission Matrix' }, ...ROLE_GUIDES.map((r) => ({ id: r.id, label: r.name }))],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-primary">${ROLE_GUIDES.length} Roles</span><span class="badge badge-info">Server-Enforced Boundaries</span></div>
        <h1>Role Guides &amp; Feature Permission Matrix</h1>
        <p class="lead">Understand each role’s exact responsibilities, accessible modules, approval duties, and restricted actions in NidhiCore Finance.</p>
      </header>
      <div class="callout callout-info"><span class="callout-title">Note on Asterisks (*)</span>Items marked <strong>*</strong> depend on explicit Maker/Checker authority grants assigned to the staff account and active branch scope. Pure Teller accounts hide Governance, Setup, Company, Staff, and Sandbox screens by design.</div>
      <section class="guide-section" id="matrix">
        <h2>Complete Role-to-Feature Permission Matrix</h2>
        <div class="table-wrap"><table><thead><tr><th>Module / Screen</th>${matrixCols.map(([, lbl]) => `<th>${esc(lbl)}</th>`).join('')}</tr></thead><tbody>${matrixRows}</tbody></table></div>
      </section>
      ${cards}
    `,
    prev: { title: '1–2. Getting Started', url: 'guides/getting-started/index.html' },
    next: { title: '3. Organisation Setup', url: 'guides/administration/index.html' },
  }));
  addSearch('role-guides', 'Role Guides & Feature Permission Matrix', 'Roles', 'role-guides/index.html', 'permissions access admin teller maker checker auditor member agent compliance', 'Exact responsibilities and permission matrix for all 11 NidhiCore roles.');
}

// 3b. Role-Based End-to-End Step-by-Step Playbooks (client-documentation/role-playbooks/index.html)
{
  const tabsHtml = ROLE_PLAYBOOKS.map((pb, i) => `<button type="button" class="pb-tab${i === 0 ? ' active' : ''}" data-pb-tab="${pb.id}">${esc(pb.name)}</button>`).join('');
  const panelsHtml = ROLE_PLAYBOOKS.map((pb, i) => {
    const stagesHtml = pb.stages.map((st, sIdx) => {
      const stepsHtml = st.steps.map((step, stIdx) => {
        const chkId = `pb-${pb.id}-${sIdx}-${stIdx}`;
        const shot = step.shot ? SHOTS[step.shot] : null;
        const thumbHtml = shot
          ? `<img class="pb-thumb" src="../screenshots/annotated/${shot.file}" data-orig="../screenshots/original/${shot.file}" data-annot="../screenshots/annotated/${shot.file}" data-zoomable data-title="${esc(shot.title)}" data-caption="${esc(shot.caption)}" alt="${esc(shot.title)}" loading="lazy" />`
          : '';
        return `
        <div class="pb-step">
          <input type="checkbox" data-pb-chk="${chkId}" id="${chkId}" aria-label="Mark step complete" />
          <div class="pb-step-body">
            <div class="pb-step-path">${stIdx + 1}. ${esc(step.path)}</div>
            <div class="pb-step-action">${esc(step.action)}</div>
            <div class="pb-step-outcome"><strong>Expected outcome:</strong> ${esc(step.outcome)}</div>
            <div class="pb-step-meta">
              <a href="../${step.guide}">Open full guide →</a>
              ${shot ? `<span style="color:var(--text-muted)">Click thumbnail to zoom</span>` : ''}
            </div>
          </div>
          ${thumbHtml}
        </div>`;
      }).join('');
      return `<section class="guide-section"><h2>${esc(st.title)}</h2>${stepsHtml}</section>`;
    }).join('');

    return `
    <div class="pb-panel${i === 0 ? ' active' : ''}" data-pb-panel="${pb.id}" id="${pb.id}">
      <div class="guide-section">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <h2 style="margin:0;border:none;padding:0;">${esc(pb.name)}</h2>
          <span class="badge badge-primary">${esc(pb.badge)}</span>
        </div>
        <p>${esc(pb.summary)}</p>
        <div class="pb-handoff">
          <div class="callout callout-info" style="margin:0;"><span class="callout-title">Receives Work From</span>${esc(pb.handoffFrom)}</div>
          <div class="callout callout-success" style="margin:0;"><span class="callout-title">Hands Off Work To</span>${esc(pb.handoffTo)}</div>
        </div>
        <div class="callout callout-danger" style="margin:0;"><span class="callout-title">Important — Do NOT</span>${esc(pb.avoid)}</div>
      </div>
      ${stagesHtml}
    </div>`;
  }).join('');

  const pbScript = `<script>
  (function(){
    var key = 'nidhi_docs_pb_checks';
    var state = {};
    try { state = JSON.parse(localStorage.getItem(key) || '{}'); } catch(e) {}
    function activate(id) {
      document.querySelectorAll('.pb-tab').forEach(function(b){ b.classList.toggle('active', b.getAttribute('data-pb-tab') === id); });
      document.querySelectorAll('.pb-panel').forEach(function(p){ p.classList.toggle('active', p.getAttribute('data-pb-panel') === id); });
      var activeBtn = document.querySelector('.pb-tab.active');
      var lbl = document.getElementById('pbActiveRoleLabel');
      if (lbl && activeBtn) lbl.textContent = activeBtn.textContent;
      try { history.replaceState(null, '', '#' + id); } catch(e) {}
    }
    document.querySelectorAll('.pb-tab').forEach(function(btn){
      btn.addEventListener('click', function(){ activate(btn.getAttribute('data-pb-tab')); });
    });
    document.querySelectorAll('input[data-pb-chk]').forEach(function(cb){
      var id = cb.getAttribute('data-pb-chk');
      if (state[id]) { cb.checked = true; cb.closest('.pb-step').classList.add('done'); }
      cb.addEventListener('change', function(){
        state[id] = cb.checked;
        cb.closest('.pb-step').classList.toggle('done', cb.checked);
        try { localStorage.setItem(key, JSON.stringify(state)); } catch(e) {}
      });
    });
    var rst = document.getElementById('pbResetBtn');
    if (rst) rst.addEventListener('click', function(){
      var panel = document.querySelector('.pb-panel.active');
      if (!panel) return;
      panel.querySelectorAll('input[data-pb-chk]').forEach(function(cb){
        cb.checked = false;
        cb.closest('.pb-step').classList.remove('done');
        delete state[cb.getAttribute('data-pb-chk')];
      });
      try { localStorage.setItem(key, JSON.stringify(state)); } catch(e) {}
    });
    var h = (window.location.hash || '').replace('#', '');
    if (h && document.querySelector('.pb-tab[data-pb-tab="' + h + '"]')) activate(h);
  })();
  </script>`;

  writeOut('role-playbooks/index.html', renderPage({
    id: 'role-playbooks',
    title: 'Role-Based End-to-End Step-by-Step Playbooks',
    description: 'Interactive end-to-end daily, setup, closing, monthly, and annual checklists tailored to each of the 11 NidhiCore roles.',
    depth: 1,
    breadcrumbs: [{ label: 'Role Guides', url: 'role-guides/index.html' }, { label: 'End-to-End Step-by-Step Playbooks' }],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-primary">11 Roles</span><span class="badge badge-success">End-to-End Checklists</span><span class="badge badge-info">Printable Desk Handout</span></div>
        <h1>Role-Based End-to-End Step-by-Step Playbooks</h1>
        <p class="lead">Pick your role below to follow every required task in order — from initial setup and morning opening through daily workflows, handoffs, exceptions, day-end close, monthly reviews, and annual closing. Checkboxes save automatically in your browser.</p>
        <div class="article-toolbar">
          <span style="font-size:0.86rem;align-self:center;">Active playbook: <strong id="pbActiveRoleLabel">${esc(ROLE_PLAYBOOKS[0].name)}</strong></span>
          <button type="button" class="btn btn-primary btn-sm" onclick="window.print()">Print Active Role Playbook</button>
          <button type="button" class="btn btn-secondary btn-sm" id="pbResetBtn">Reset Active Role Checkboxes</button>
        </div>
      </header>
      <div class="pb-tabs" role="tablist" aria-label="Select role playbook">${tabsHtml}</div>
      ${panelsHtml}
    `,
    prev: { title: 'Role Guides & Permissions', url: 'role-guides/index.html' },
    next: { title: '3. Organisation Setup (P1–P5)', url: 'guides/administration/index.html' },
    extraScripts: pbScript,
  }));
  addSearch('role-playbooks', 'Role-Based End-to-End Step-by-Step Playbooks', 'Roles', 'role-playbooks/index.html', 'playbook checklist steps end to end daily admin maker checker teller accountant agent compliance auditor member', 'Interactive end-to-end step-by-step checklists for all 11 NidhiCore roles with screenshots and handoff chains.');
}

// 4. Interactive Guided Walkthroughs (16) & Business Process Diagrams (13)
{
  const wtHtml = WALKTHROUGHS.map((wt) => {
    const stepsPayload = wt.steps.map((s) => ({
      title: s.title,
      highlight: s.highlight,
      instruction: s.instruction,
      outcome: s.outcome,
      img: `../screenshots/annotated/${SHOTS[s.shotKey].file}`,
      orig: `../screenshots/original/${SHOTS[s.shotKey].file}`,
    }));
    const first = stepsPayload[0];
    return `
    <div class="walkthrough-card" id="${wt.id}" data-wt-id="${wt.id}" data-steps="${esc(JSON.stringify(stepsPayload))}">
      <div class="walkthrough-head">
        <div>
          <h3>${esc(wt.title)}</h3>
          <small style="color:var(--text-muted)">Roles: ${esc(wt.roles)}</small>
        </div>
        <span class="badge badge-warning">Training Simulation (No Live Action)</span>
      </div>
      <div class="wt-progress"><div class="wt-progress-fill" style="width:${Math.round(100 / wt.steps.length)}%"></div></div>
      <div class="wt-body">
        <div class="wt-image"><img class="wt-img" src="${first.img}" data-orig="${first.orig}" data-annot="${first.img}" data-zoomable data-title="${esc(wt.title)}" data-caption="${esc(first.instruction)}" alt="${esc(wt.title)}" /></div>
        <div class="wt-step-panel">
          <div><span class="badge badge-primary wt-counter">Step 1 of ${wt.steps.length}</span></div>
          <h4 class="wt-step-title" style="margin:2px 0;font-size:1.05rem;">${esc(first.title)}</h4>
          <div class="wt-step-box"><strong>Highlighted Action:</strong><br><span class="wt-step-action">${esc(first.highlight)}</span></div>
          <div class="wt-step-box"><strong>Instruction:</strong><br><span class="wt-step-instruction">${esc(first.instruction)}</span></div>
          <div class="wt-step-box" style="background:var(--success-bg);border-color:var(--success-border);"><strong>Expected Outcome:</strong><br><span class="wt-step-outcome">${esc(first.outcome)}</span></div>
        </div>
      </div>
      <div class="wt-controls">
        <button type="button" class="btn btn-secondary btn-sm wt-restart">↺ Restart</button>
        <div style="display:flex;gap:8px;">
          <button type="button" class="btn btn-secondary btn-sm wt-prev" disabled>← Previous</button>
          <button type="button" class="btn btn-primary btn-sm wt-next">Next Step →</button>
        </div>
      </div>
    </div>`;
  }).join('');

  const diagHtml = PROCESS_DIAGRAMS.map((d) => `
    <section class="guide-section" id="${d.id}">
      <h2>${esc(d.title)}</h2>
      <p>${esc(d.caption)}</p>
      <div class="diagram-box">${d.svg}</div>
    </section>`).join('');

  writeOut('workflows/index.html', renderPage({
    id: 'workflows',
    title: 'Interactive Walkthroughs & Business Process Diagrams',
    description: '16 interactive step-by-step training walkthroughs and 13 offline SVG business process diagrams.',
    depth: 1,
    breadcrumbs: [{ label: 'Walkthroughs & Diagrams' }],
    toc: [{ id: 'walkthroughs-list', label: '16 Guided Walkthroughs' }, { id: 'diagrams-list', label: '13 Process Diagrams' }],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-warning">Training Simulations</span><span class="badge badge-primary">16 Walkthroughs</span><span class="badge badge-info">13 Diagrams</span></div>
        <h1>Interactive Guided Walkthroughs &amp; Business Process Diagrams</h1>
        <p class="lead">Step safely through all 16 critical business journeys using annotated screenshots and inspect 13 end-to-end lifecycle &amp; swimlane diagrams. Walkthroughs are training simulations only and never execute live transactions.</p>
      </header>
      <h2 id="walkthroughs-list">16 Interactive Guided Walkthroughs</h2>
      ${wtHtml}
      <h2 id="diagrams-list">13 Business Process &amp; Swimlane Diagrams</h2>
      ${diagHtml}
    `,
    prev: { title: '17. External Integrations', url: 'guides/integrations/index.html' },
    next: { title: 'Worked Financial Examples', url: 'financial-examples/index.html' },
  }));
  addSearch('workflows', 'Interactive Walkthroughs & Process Diagrams', 'Learning', 'workflows/index.html', 'walkthrough simulation diagram swimlane lifecycle flow maker checker', '16 interactive step-by-step training walkthroughs and 13 SVG lifecycle diagrams.');
}

// 5. Financial Worked Examples (15)
{
  const exHtml = FINANCIAL_EXAMPLES.map((ex) => `
    <article class="example-card" id="${ex.id}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <span class="badge badge-primary">${esc(ex.module)}</span>
        <span class="badge badge-warning">${esc(ex.badge)}</span>
      </div>
      <h3 style="margin:0 0 8px;">${esc(ex.title)}</h3>
      <p><strong>Scenario:</strong> ${esc(ex.scenario)}</p>
      <div class="table-wrap"><table><thead><tr><th>Input Parameter</th><th>Value</th></tr></thead><tbody>${ex.inputs.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table></div>
      <p><strong>Applicable Business Rule:</strong> ${esc(ex.rule)}</p>
      <div class="example-formula">${esc(ex.formula)}</div>
      <p><strong>Expected Result:</strong> ${esc(ex.expected)}</p>
      <p><strong>Verified Application Result:</strong> ${esc(ex.verified)}</p>
      ${renderShotCard(SHOTS[ex.shotKey], '../', false)}
    </article>`).join('');

  writeOut('financial-examples/index.html', renderPage({
    id: 'financial-examples',
    title: 'Worked Financial Examples (INR)',
    description: '15 independently verified INR worked examples clearly marked DEMO / NOT FOR FINANCIAL USE.',
    depth: 1,
    breadcrumbs: [{ label: 'Worked Financial Examples' }],
    toc: FINANCIAL_EXAMPLES.map((ex) => ({ id: ex.id, label: ex.title.slice(0, 30) })),
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-warning">DEMO / NOT FOR FINANCIAL USE</span><span class="badge badge-success">15 Verified Examples</span></div>
        <h1>Worked Financial Examples (INR)</h1>
        <p class="lead">Practical, independently verified calculations covering Shares, Savings, FD, RD, Loans, NOF Ceiling, Rule 14 Reserve, Collateral Disposal, and Double-Entry Reversals. All figures are synthetic demonstration data.</p>
      </header>
      ${exHtml}
    `,
    prev: { title: 'Walkthroughs & Diagrams', url: 'workflows/index.html' },
    next: { title: '18. Daily Operations', url: 'daily-operations/index.html' },
  }));
  addSearch('financial-examples', 'Worked Financial Examples (INR)', 'Finance', 'financial-examples/index.html', 'EMI interest FD RD NOF Rule 14 premature closure reversal penalty allocation', '15 INR worked examples with independent decimal verification.');
}

// 6. Daily, Monthly & Annual Operations Checklists
{
  const body = `
    <header class="article-header">
      <div class="article-eyebrow"><span class="badge badge-primary">Chapter 18</span><span class="badge badge-info">Interactive Checklists</span></div>
      <h1>Daily, Monthly &amp; Annual Operating Procedures</h1>
      <p class="lead">Track routine opening, operational, closing, monthly, and annual governance tasks. Checkbox progress is saved locally in your browser (cleared via Training Centre reset if needed).</p>
      <div class="article-toolbar">
        <button type="button" class="btn btn-secondary btn-sm" onclick="window.print()">Print Checklist</button>
      </div>
    </header>
    ${DAILY_OPS_CHECKLISTS.map((grp, i) => `
      <section class="guide-section" id="ops-${i}">
        <h2>${esc(grp.group)}</h2>
        ${grp.items.map((it) => `<label class="check-item"><input type="checkbox" data-chk="${it.id}" /><span>${esc(it.text)}</span></label>`).join('')}
      </section>`).join('')}
  `;
  writeOut('daily-operations/index.html', renderPage({
    id: 'daily-operations',
    title: 'Daily, Monthly & Annual Operations',
    description: 'Operational checklists for branch opening, daily counter work, closing, monthly and annual closing.',
    depth: 1,
    breadcrumbs: [{ label: 'Daily Operations' }],
    toc: DAILY_OPS_CHECKLISTS.map((g, i) => ({ id: `ops-${i}`, label: g.group })),
    bodyHtml: body,
    prev: { title: 'Worked Financial Examples', url: 'financial-examples/index.html' },
    next: { title: '19. Troubleshooting KB', url: 'troubleshooting/index.html' },
  }));
  addSearch('daily-operations', 'Daily, Monthly & Annual Operations Checklists', 'Operations', 'daily-operations/index.html', 'checklist opening closing day-end monthly annual reconciliation', 'Interactive checklists covering every daily, monthly, and annual operational step.');
}

// 7. Troubleshooting KB
{
  const rows = TROUBLESHOOTING_ITEMS.map((t, i) => `
    <section class="guide-section kb-card" id="ts-${i}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
        <h3 style="margin:0;">${esc(t.err)}</h3>
        <span class="badge badge-info">${esc(t.mod)}</span>
      </div>
      <div class="table-wrap"><table><tbody>
        <tr><th style="width:180px">Possible Cause</th><td>${esc(t.cause)}</td></tr>
        <tr><th>User Checks</th><td>${esc(t.check)}</td></tr>
        <tr><th>Safe Corrective Action</th><td>${esc(t.fix)}</td></tr>
        <tr><th>Actions to Avoid</th><td><strong style="color:var(--danger)">${esc(t.avoid)}</strong></td></tr>
        <tr><th>Escalation Criteria</th><td>${esc(t.esc)}</td></tr>
        <tr><th>Info for Support</th><td>${esc(t.info)}</td></tr>
      </tbody></table></div>
    </section>`).join('');

  writeOut('troubleshooting/index.html', renderPage({
    id: 'troubleshooting',
    title: 'Troubleshooting Knowledge Base',
    description: 'Searchable troubleshooting guide covering 16 common operational issues and safe recovery actions.',
    depth: 1,
    breadcrumbs: [{ label: 'Troubleshooting KB' }],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-primary">Chapter 19</span><span class="badge badge-warning">16 Common Scenarios</span></div>
        <h1>Troubleshooting Knowledge Base</h1>
        <p class="lead">Find safe corrective steps for common errors, pending states, permission denials, cheque delays, and session issues.</p>
      </header>
      <input type="search" class="kb-search" placeholder="Filter issues (e.g., login, cheque, pending, balance, upload)..." data-filter-input=".kb-card" />
      ${rows}
    `,
    prev: { title: '18. Daily Operations', url: 'daily-operations/index.html' },
    next: { title: '20. Frequently Asked Questions', url: 'faq/index.html' },
  }));
  TROUBLESHOOTING_ITEMS.forEach((t, i) => addSearch(`ts-${i}`, t.err, 'Troubleshooting', `troubleshooting/index.html#ts-${i}`, `${t.mod} error issue fix`, `${t.cause} ${t.fix}`));
}

// 8. FAQ Library
{
  const cats = [...new Set(FAQ_ITEMS.map((f) => f.cat))];
  const pills = `<div class="filter-pills" data-pill-group=".faq-item" data-pill-attr="data-cat">
    <button type="button" class="pill-btn active" data-val="all">All (${FAQ_ITEMS.length})</button>
    ${cats.map((c) => `<button type="button" class="pill-btn" data-val="${esc(c)}">${esc(c)}</button>`).join('')}
  </div>`;
  const faqsHtml = FAQ_ITEMS.map((f) => `<details class="faq-item" data-cat="${esc(f.cat)}"><summary><span>${esc(f.q)}</span><span class="badge badge-neutral">${esc(f.cat)}</span></summary><div class="faq-body">${esc(f.a)}</div></details>`).join('');

  writeOut('faq/index.html', renderPage({
    id: 'faq',
    title: 'Frequently Asked Questions',
    description: '19 practical FAQs across 11 categories matching verified NidhiCore behaviour.',
    depth: 1,
    breadcrumbs: [{ label: 'FAQ Library' }],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-primary">Chapter 20</span><span class="badge badge-info">${cats.length} Categories</span></div>
        <h1>Frequently Asked Questions</h1>
        <p class="lead">Quick, verified answers grouped across Getting Started, Administration, Members, Deposits, Loans, Collections, Cash, Accounting, Approvals, Reports, and Troubleshooting.</p>
      </header>
      <input type="search" class="kb-search" placeholder="Search FAQs..." data-filter-input=".faq-item" />
      ${pills}
      ${faqsHtml}
    `,
    prev: { title: '19. Troubleshooting KB', url: 'troubleshooting/index.html' },
    next: { title: '21. Glossary (A–Z)', url: 'glossary/index.html' },
  }));
  addSearch('faq', 'Frequently Asked Questions (FAQ)', 'Help', 'faq/index.html', cats.join(' '), FAQ_ITEMS.map((f) => f.q).join(' '));
}

// 9. Alphabetical Glossary
{
  const sorted = [...GLOSSARY_TERMS].sort((a, b) => a[0].localeCompare(b[0]));
  const letters = [...new Set(sorted.map((t) => t[0][0].toUpperCase()))];
  const pills = `<div class="filter-pills" data-pill-group=".gloss-card" data-pill-attr="data-letter">
    <button type="button" class="pill-btn active" data-val="all">All (${sorted.length})</button>
    ${letters.map((l) => `<button type="button" class="pill-btn" data-val="${l}">${l}</button>`).join('')}
  </div>`;
  const listHtml = sorted.map(([term, def]) => `<div class="card gloss-card" data-letter="${term[0].toUpperCase()}" style="margin-bottom:10px;"><h3 style="color:var(--primary);">${esc(term)}</h3><p>${esc(def)}</p></div>`).join('');

  writeOut('glossary/index.html', renderPage({
    id: 'glossary',
    title: 'Glossary (A–Z)',
    description: 'Plain-English definitions of 34 banking, Nidhi, and accounting terms.',
    depth: 1,
    breadcrumbs: [{ label: 'Glossary' }],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-primary">Chapter 21</span><span class="badge badge-neutral">${sorted.length} Terms</span></div>
        <h1>Business &amp; Financial Glossary (A–Z)</h1>
        <p class="lead">Plain-English explanations of NidhiCore terminology, regulatory abbreviations, and accounting concepts.</p>
      </header>
      <input type="search" class="kb-search" placeholder="Search glossary terms..." data-filter-input=".gloss-card" />
      ${pills}
      ${listHtml}
    `,
    prev: { title: '20. FAQ Library', url: 'faq/index.html' },
    next: { title: '22. Training Centre', url: 'training/index.html' },
  }));
  addSearch('glossary', 'Business & Financial Glossary (A–Z)', 'Reference', 'glossary/index.html', sorted.map((t) => t[0]).join(' '), sorted.map((t) => `${t[0]}: ${t[1]}`).join(' | '));
}

// 10. Training & Practice Centre
{
  const pathsHtml = TRAINING_PATHS.map((p) => `
    <section class="guide-section" id="${p.id}">
      <h2>${esc(p.role)}</h2>
      <p><strong>Prerequisites:</strong> ${esc(p.prereq)}</p>
      <p><strong>Learning Objectives:</strong></p><ul>${p.objectives.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>
      <p><strong>Modules to Study:</strong> ${esc(p.modules.join(' · '))}</p>
      <div class="callout callout-info"><span class="callout-title">Practice Exercise (Synthetic Sandbox Accounts Only)</span>${esc(p.exercise)}</div>
      <p><strong>Expected Outcome:</strong> ${esc(p.outcome)}</p>
    </section>`).join('');

  const quizHtml = QUIZ_QUESTIONS.map((q, idx) => `
    <div class="quiz-item" data-answer="${q.answer}">
      <div class="quiz-q">${idx + 1}. ${esc(q.q)}</div>
      ${q.options.map((opt) => {
        const val = opt[0];
        return `<label class="quiz-opt"><input type="radio" name="${q.id}" value="${val}" /><span>${esc(opt)}</span></label>`;
      }).join('')}
      <div class="quiz-exp"><strong>Explanation:</strong> ${esc(q.exp)}</div>
    </div>`).join('');

  writeOut('training/index.html', renderPage({
    id: 'training',
    title: 'Training & Practice Centre',
    description: 'Role-based learning paths, practice exercises, bookmarks, progress tracking, and knowledge-check quiz.',
    depth: 1,
    breadcrumbs: [{ label: 'Training & Practice Centre' }],
    toc: [
      { id: 'progress', label: 'My Progress & Bookmarks' },
      ...TRAINING_PATHS.map((p) => ({ id: p.id, label: p.role })),
      { id: 'quiz', label: 'Knowledge-Check Quiz' },
    ],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-primary">Chapter 22</span><span class="badge badge-success">Synthetic Practice Only</span></div>
        <h1>Training &amp; Practice Centre</h1>
        <p class="lead">Follow structured role-based learning paths, track completed modules locally in your browser, save bookmarks, and test your knowledge with instant answer explanations.</p>
        <div class="article-toolbar">
          <button type="button" class="btn btn-secondary btn-sm" onclick="window.print()">Print Training Summary</button>
          <button type="button" class="btn btn-secondary btn-sm" id="resetTrainingBtn">Reset Local Progress</button>
        </div>
      </header>
      <section class="guide-section" id="progress">
        <h2>My Learning Progress &amp; Saved Bookmarks</h2>
        <p id="trainingProgressText" style="font-weight:600;">0 of ${ALL_GUIDES.length} modules completed (0%)</p>
        <div class="progress-bar-outer"><div class="progress-bar-inner" id="trainingProgressBar" data-total="${ALL_GUIDES.length}" style="width:0%"></div></div>
        <h3 style="margin-top:18px;">Saved Bookmarks</h3>
        <div id="savedBookmarksList"></div>
      </section>
      ${pathsHtml}
      <section class="guide-section quiz-container" id="quiz" data-quiz-id="core-ops-quiz">
        <h2>Knowledge-Check Quiz (8 Questions)</h2>
        <p>Select your answers below and click <strong>Submit Quiz</strong> to see your score and detailed explanations. Passing mark: 80%.</p>
        ${quizHtml}
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:14px;">
          <button type="button" class="btn btn-primary quiz-submit-btn">Submit Quiz &amp; Show Explanations</button>
          <strong class="quiz-score-out" id="quizScoreSummary">Not yet submitted</strong>
        </div>
      </section>
    `,
    prev: { title: '21. Glossary (A–Z)', url: 'glossary/index.html' },
    next: { title: 'Printable Guides & PDFs', url: 'downloads/index.html' },
  }));
  addSearch('training', 'Training & Practice Centre (Learning Paths & Quiz)', 'Training', 'training/index.html', 'quiz training learning path certificate bookmarks progress', '5 role-based learning paths, practice exercises, bookmarks, and graded 8-question quiz.');
}

// 11. Release Notes & Maintenance
{
  const mapRows = ROUTE_ARTICLE_MAP.map(([r, a]) => `<tr><td>${esc(r)}</td><td>${esc(a)}</td></tr>`).join('');
  writeOut('release-notes/index.html', renderPage({
    id: 'release-notes',
    title: 'Release Notes & Maintenance',
    description: 'Version metadata, changelog, disclosed client limitations, and route-to-article maintenance map.',
    depth: 1,
    breadcrumbs: [{ label: 'Release Notes & Maintenance' }],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-primary">v${SITE_META.docVersion}</span><span class="badge badge-neutral">${SITE_META.lastVerifiedDate}</span></div>
        <h1>Release Notes, Known Limitations &amp; Documentation Maintenance</h1>
        <p class="lead">Track what this manual covers, material operational limitations to keep in mind, and which guides to update when application workflows change.</p>
      </header>
      <section class="guide-section">
        <h2>Version Information</h2>
        <div class="table-wrap"><table><tbody>
          <tr><th>Documentation Version</th><td>v${SITE_META.docVersion}</td><th>Application Version</th><td>v${SITE_META.appVersion}</td></tr>
          <tr><th>Branch</th><td>${esc(SITE_META.gitBranch)}</td><th>Commit SHA</th><td>${esc(SITE_META.commitSha)}</td></tr>
          <tr><th>Generated / Verified Date</th><td>${SITE_META.generatedDate}</td><th>Production Money Execution</th><td>DISABLED (Sandbox / Demo Only)</td></tr>
        </tbody></table></div>
      </section>
      <section class="guide-section">
        <h2>Disclosed Operational Limitations</h2>
        <ul>
          <li><strong>Sandbox Execution Mode:</strong> All payment gateway callbacks, bank transfers, and settlements operate via synthetic simulations. No real money moves.</li>
          <li><strong>External Services Pending Live Setup:</strong> Live bank APIs, live payment gateway credentials, SMS/FCM notifications, direct Tally sync, and automated antivirus file scanning require provisioning prior to any production launch.</li>
          <li><strong>Statutory Archives &amp; Professional Sign-Offs:</strong> Official archived statutory documents and practicing CA/CS/Legal reviews must be completed externally before relying on compliance snapshots for regulatory filings.</li>
          <li><strong>Language Authority:</strong> Tamil and Hindi portal pages provide quick-start summaries; English remains authoritative for statutory, accounting, and compliance instructions.</li>
          <li><strong>Offline Viewing:</strong> All pages, CSS, JavaScript, diagrams, and screenshots are bundled locally. If a strict browser policy restricts any local feature over <code>file://</code>, use the optional local HTTP server command listed in <code>README.md</code>.</li>
        </ul>
      </section>
      <section class="guide-section">
        <h2>Changelog</h2>
        <ul>
          <li><strong>v1.1.0 (${SITE_META.generatedDate}):</strong> Added Zolo-Nidhi V2 Policy Governance, Granular RBAC &amp; Statutory Overrides (<code>NIDHI-52</code>): 4 policy categories (A–D), Authorized Management &amp; Branch Manager roles, CA/CS/Legal review routing &amp; external evidence upload, Statutory Override workflow with separate compliance status, Rule 13(6) closure conflict detection, Category C operational policies (Approval Limits, Maturity Closure, Loan Foreclosure), 4 new role playbooks, updated 15-role permission matrix, troubleshooting entries, FAQs, and glossary terms.</li>
          <li><strong>v1.0.0 (2026-12-22):</strong> Initial complete interactive client manual covering Phases 1–5, 16 standardized module guides, ${shotManifest.length} original &amp; annotated real screenshots, 16 interactive walkthroughs, 13 SVG process diagrams, 15 INR worked examples, 11 role guides, training centre with quiz, troubleshooting KB, FAQ, glossary, Tamil &amp; Hindi summaries, and 10 printable/PDF manuals.</li>
        </ul>
      </section>
      <section class="guide-section">
        <h2>Route-to-Article Impact Map (For Future Updates)</h2>
        <div class="table-wrap"><table><thead><tr><th>When These Application Routes Change</th><th>Update These Documentation Articles</th></tr></thead><tbody>${mapRows}</tbody></table></div>
      </section>
    `,
    prev: { title: 'Printable Guides & PDFs', url: 'downloads/index.html' },
  }));
  addSearch('release-notes', 'Release Notes, Limitations & Maintenance', 'Release Notes', 'release-notes/index.html', 'changelog version limitations update offline', 'Version metadata, disclosed limitations, changelog, and documentation maintenance map.');
}

// 12. Translations (Tamil & Hindi)
TRANSLATION_PAGES.forEach((tr) => {
  const body = `
    <header class="article-header">
      <div class="article-eyebrow"><span class="badge badge-primary">${esc(tr.nativeName)}</span><span class="badge badge-warning">Quick-Start Summary</span></div>
      <h1>${esc(tr.title)}</h1>
      <p class="lead">${esc(tr.intro)}</p>
    </header>
    <div class="callout callout-warning">${esc(tr.notice)}</div>
    <section class="guide-section">
      <h2>${esc(tr.quickStartTitle)}</h2>
      <ol class="step-list">${tr.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    </section>
    <section class="guide-section">
      <h2>${esc(tr.termsTitle)}</h2>
      <div class="table-wrap"><table><thead><tr><th>Term</th><th>Explanation</th></tr></thead><tbody>${tr.terms.map(([k, v]) => `<tr><td><strong>${esc(k)}</strong></td><td>${esc(v)}</td></tr>`).join('')}</tbody></table></div>
    </section>
    <p><a class="btn btn-primary" href="../../index.html">${esc(tr.backToEn)}</a></p>
  `;
  writeOut(`translations/${tr.code}/index.html`, renderPage({
    id: `lang-${tr.code}`,
    title: tr.title,
    description: tr.intro,
    depth: 2,
    lang: tr.code,
    breadcrumbs: [{ label: tr.nativeName }],
    bodyHtml: body,
  }));
  addSearch(`lang-${tr.code}`, tr.title, 'Translations', `translations/${tr.code}/index.html`, `${tr.code} ${tr.nativeName} tamil hindi translation`, tr.intro);
});

// 13. Printable Manuals (10 print-optimized HTML pages + downloads index)
const PRINT_MANUALS = [
  { slug: 'complete-user-manual', title: 'Complete NidhiCore Client User Manual', desc: 'All 16 modules condensed into a single printable handbook.', guides: ALL_GUIDES },
  { slug: 'administrator-guide', title: 'Organisation Administrator Guide', desc: 'Setup Phases 1–5, staff roles, approvals, compliance, and integrations.', guides: ALL_GUIDES.filter((g) => ['getting-started', 'administration', 'approvals', 'reports', 'integrations'].includes(g.id)) },
  { slug: 'branch-manager-guide', title: 'Branch Manager Operating Guide', desc: 'Members, deposits, loans, collateral, collections, teller oversight, and approvals.', guides: ALL_GUIDES.filter((g) => ['members', 'fixed-deposits', 'recurring-deposits', 'loans', 'collateral', 'collections', 'teller', 'approvals', 'reports'].includes(g.id)) },
  { slug: 'teller-guide', title: 'Teller & Cash Operations Guide', desc: 'Savings counter work, cash drawer open/close SOP, and cheque intake.', guides: ALL_GUIDES.filter((g) => ['getting-started', 'savings', 'teller', 'cheques', 'collections'].includes(g.id)) },
  { slug: 'accountant-guide', title: 'Accountant & Reconciliation Guide', desc: 'Share capital, double-entry ledger, cheques, worked math, reports, and exports.', guides: ALL_GUIDES.filter((g) => ['share-capital', 'cheques', 'accounting', 'reports', 'integrations'].includes(g.id)) },
  { slug: 'collection-agent-guide', title: 'Collection Agent Field Guide', desc: 'Member lookup, RD instalments, loan repayments, receipts, and handovers.', guides: ALL_GUIDES.filter((g) => ['getting-started', 'members', 'recurring-deposits', 'collections'].includes(g.id)) },
  { slug: 'quick-start-guide', title: 'Quick-Start Guide', desc: 'Fast orientation for new NidhiCore staff in under 15 minutes.', guides: ALL_GUIDES.filter((g) => ['getting-started', 'members', 'approvals'].includes(g.id)) },
  { slug: 'daily-operations-checklist', title: 'Daily, Monthly & Annual Operations Checklist', desc: 'Printable branch checklist ready for clipboard or binder use.', custom: 'checklist' },
  { slug: 'training-guide', title: 'Role-Based Training & Practice Guide', desc: 'Learning paths, synthetic exercises, and knowledge-check questions.', custom: 'training' },
  { slug: 'troubleshooting-guide', title: 'Troubleshooting & Support Reference', desc: '16 common errors, causes, safe fixes, and escalation checklist.', custom: 'troubleshooting' },
];

function renderPrintManual(m) {
  let inner = '';
  if (m.guides) {
    inner = m.guides.map((g) => `
      <section style="page-break-inside:avoid;margin-bottom:24px;border-bottom:1px solid #ccc;padding-bottom:16px;">
        <h2>${esc(g.chapter)} — ${esc(g.title)}</h2>
        <p><strong>Overview:</strong> ${esc(g.overview)}</p>
        <p><strong>Who &amp; Navigation:</strong> ${esc(g.who)} | <strong>Path:</strong> ${esc(g.navPath)}</p>
        <p><strong>Steps:</strong></p><ol>${g.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
        <p><strong>Approvals:</strong> ${esc(g.approvals)}</p>
        <p><strong>Financial Impact:</strong> ${esc(g.financialImpact)}</p>
        <p><strong>Common Mistakes:</strong> ${esc(g.mistakes)}</p>
      </section>`).join('');
  } else if (m.custom === 'checklist') {
    inner = DAILY_OPS_CHECKLISTS.map((grp) => `<h2>${esc(grp.group)}</h2><ul>${grp.items.map((i) => `<li style="list-style:none;margin:6px 0;">☐ ${esc(i.text)}</li>`).join('')}</ul>`).join('');
  } else if (m.custom === 'training') {
    inner = TRAINING_PATHS.map((p) => `<h2>${esc(p.role)}</h2><p><strong>Prerequisites:</strong> ${esc(p.prereq)}</p><p><strong>Exercise:</strong> ${esc(p.exercise)}</p><p><strong>Outcome:</strong> ${esc(p.outcome)}</p>`).join('') +
      `<h2>Knowledge-Check Quiz</h2><ol>${QUIZ_QUESTIONS.map((q) => `<li><strong>${esc(q.q)}</strong><br>${esc(q.options.join(' | '))}<br><em>Answer: ${q.answer} — ${esc(q.exp)}</em></li>`).join('')}</ol>`;
  } else if (m.custom === 'troubleshooting') {
    inner = `<table><thead><tr><th>Issue</th><th>Cause</th><th>Safe Action</th><th>Avoid</th></tr></thead><tbody>${TROUBLESHOOTING_ITEMS.map((t) => `<tr><td><strong>${esc(t.err)}</strong></td><td>${esc(t.cause)}</td><td>${esc(t.fix)}</td><td>${esc(t.avoid)}</td></tr>`).join('')}</tbody></table>`;
  }

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><title>${esc(m.title)}</title>
  <style>
    body{font-family:"Segoe UI",Arial,sans-serif;color:#1c1930;line-height:1.5;max-width:920px;margin:0 auto;padding:28px 32px;}
    .print-head{border-bottom:3px solid #4c1d95;padding-bottom:14px;margin-bottom:22px;}
    .print-head h1{margin:0 0 6px;color:#4c1d95;font-size:1.7rem;}
    .meta{font-size:0.84rem;color:#555;}
    h2{color:#4c1d95;font-size:1.2rem;margin-top:20px;}
    table{width:100%;border-collapse:collapse;font-size:0.85rem;margin-top:12px;}
    th,td{border:1px solid #ccc;padding:7px 9px;text-align:left;vertical-align:top;}
    th{background:#f3eeff;}
    .no-print{margin-bottom:18px;}
    @media print{.no-print{display:none!important;} body{padding:0;}}
  </style></head><body>
    <div class="no-print"><button onclick="window.print()" style="padding:8px 16px;background:#6d28d9;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600;">Print / Save as PDF</button> <a href="index.html" style="margin-left:12px;">← Back to Downloads</a></div>
    <div class="print-head"><h1>${esc(m.title)}</h1><div class="meta">${esc(SITE_META.productName)} · Manual v${SITE_META.docVersion} · Branch: ${esc(SITE_META.gitBranch)} · Updated: ${SITE_META.lastVerifiedDate} · DEMO / NOT FOR FINANCIAL USE</div></div>
    <p>${esc(m.desc)}</p>
    ${inner}
  </body></html>`;
}

PRINT_MANUALS.forEach((m) => writeOut(`downloads/${m.slug}.html`, renderPrintManual(m)));

{
  const cards = PRINT_MANUALS.map((m) => `
    <div class="card">
      <h3>${esc(m.title)}</h3>
      <p>${esc(m.desc)}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;">
        <a class="btn btn-primary btn-sm" href="${m.slug}.pdf" download>Download PDF</a>
        <a class="btn btn-secondary btn-sm" href="${m.slug}.html">Open Printable HTML</a>
      </div>
    </div>`).join('');

  writeOut('downloads/index.html', renderPage({
    id: 'downloads',
    title: 'Printable Guides & PDF Downloads',
    description: '10 print-friendly HTML manuals and matching downloadable A4 PDFs.',
    depth: 1,
    breadcrumbs: [{ label: 'Printable Guides & PDFs' }],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-primary">10 Manuals</span><span class="badge badge-success">A4 Print &amp; PDF</span></div>
        <h1>Printable Guides &amp; PDF Downloads</h1>
        <p class="lead">Every manual below is available both as a print-optimized HTML page and as a locally bundled A4 PDF for offline training binders.</p>
      </header>
      <div class="grid grid-2">${cards}</div>
    `,
    prev: { title: '22. Training Centre', url: 'training/index.html' },
    next: { title: 'Release Notes & Maintenance', url: 'release-notes/index.html' },
  }));
  addSearch('downloads', 'Printable Guides & PDF Downloads', 'Downloads', 'downloads/index.html', 'pdf print manual handbook checklist download', '10 printable HTML manuals and matching A4 PDFs.');
}

// 14. Screenshot Gallery (client-documentation/screenshots/index.html)
{
  const galleryCards = shotManifest.map((s) => renderShotCard(s, '../', false)).join('');
  writeOut('screenshots/index.html', renderPage({
    id: 'screenshots',
    title: 'Annotated Screenshot Gallery',
    description: 'Browse all 57 real NidhiCore application screenshots with Original vs Annotated toggle and click-to-zoom.',
    depth: 1,
    breadcrumbs: [{ label: 'Screenshot Gallery' }],
    bodyHtml: `
      <header class="article-header">
        <div class="article-eyebrow"><span class="badge badge-primary">${shotManifest.length} Screenshots</span><span class="badge badge-warning">DEMO / SYNTHETIC DATA</span></div>
        <h1>Complete Application Screenshot Gallery</h1>
        <p class="lead">Every screen captured from the real NidhiCore application across Phases 1–5 and all operational modules. Toggle between <strong>Annotated</strong> and <strong>Original</strong> copies or click any image to zoom full-screen.</p>
      </header>
      <div class="shot-grid">${galleryCards}</div>
    `,
    prev: { title: 'Walkthroughs & Diagrams', url: 'workflows/index.html' },
    next: { title: 'Worked Financial Examples', url: 'financial-examples/index.html' },
  }));
  addSearch('screenshots', 'Annotated Screenshot Gallery (57 Screens)', 'Reference', 'screenshots/index.html', 'screenshots gallery images original annotated screens ui', `Complete gallery of ${shotManifest.length} original and annotated NidhiCore screenshots.`);
}

// 15. Search Index JS & JSON (works offline over file:// with zero fetch/CORS issues!)
writeOut('search-index/search-index.js', `window.NIDHICORE_SEARCH_INDEX = ${JSON.stringify(searchIndex, null, 2)};\n`);
writeOut('search-index/search-index.json', JSON.stringify(searchIndex, null, 2) + '\n');

// 15. Client README.md
writeOut('README.md', `# NidhiCore Finance — Client User Manual & Training Centre

Version: **${SITE_META.docVersion}** (App v${SITE_META.appVersion}) · Updated: **${SITE_META.lastVerifiedDate}**

## How to Open This Manual (100% Offline)

### Option 1 — Direct Browser Opening (Easiest)
Double-click **\`index.html\`** to open the documentation portal in Chrome, Edge, Firefox, or Safari. No internet connection or installation is required.

### Option 2 — Optional Lightweight Local Server
If your browser restricts any local preference or print preview setting over \`file://\`, open a terminal inside this folder and run:

\`\`\`bash
npx serve .
\`\`\`

Then open \`http://localhost:3000\` in your browser.

## What Is Included
- **16 Standardized Module Guides** (\`guides/\`) with 24 standard sections & 11-column field tables
- **${shotManifest.length} Real Screenshots** (\`screenshots/original/\` & \`screenshots/annotated/\`)
- **16 Interactive Walkthroughs & 13 Process Diagrams** (\`workflows/\`)
- **15 INR Worked Financial Examples** (\`financial-examples/\`)
- **Role Guides & Permission Matrix** (\`role-guides/\`)
- **Daily, Monthly & Annual Checklists** (\`daily-operations/\`)
- **Training Centre with Quiz & Progress Tracking** (\`training/\`)
- **Troubleshooting KB** (\`troubleshooting/\`), **FAQ Library** (\`faq/\`), **Glossary** (\`glossary/\`)
- **Tamil & Hindi Quick-Start Summaries** (\`translations/\`)
- **10 Printable HTML Manuals & Matching A4 PDFs** (\`downloads/\`)

*All examples, balances, and screenshots use synthetic demonstration data (DEMO / NOT FOR FINANCIAL USE).*
`);

console.log(`Generated complete client-documentation portal: ${ALL_GUIDES.length} guides, ${WALKTHROUGHS.length} walkthroughs, ${PROCESS_DIAGRAMS.length} diagrams, ${FINANCIAL_EXAMPLES.length} financial examples, ${PRINT_MANUALS.length} printable manuals, ${searchIndex.length} search entries.`);
