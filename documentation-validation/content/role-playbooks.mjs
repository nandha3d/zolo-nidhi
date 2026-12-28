// Role-Based End-to-End Step-by-Step Operational Playbooks (All 11 NidhiCore Roles)
// Strictly customer-facing, plain English, grounded in verified application workflows.

export const ROLE_PLAYBOOKS = [
  {
    id: 'owner_admin',
    name: 'Organisation Admin / Owner',
    badge: 'Full Governance',
    summary: 'Complete end-to-end sequence from initial company & branch setup through staff access governance, monthly compliance review, and annual financial year closing.',
    handoffFrom: 'Board / Incorporation Documents / Practicing CA, CS & Legal Advisors',
    handoffTo: 'Maker (prepares records), Checker (approves independently), Teller (operates counter), Accountant (reconciles ledger)',
    stages: [
      {
        title: 'Stage 1 — One-Time Initial Setup (Phases 1 to 5)',
        steps: [
          { path: 'Sidebar → Management → Company Setup → Company & Branches (/nidhi/app/company)', action: 'Verify the Legal Company Profile, registered address, fiscal year start month (Apr–Mar), and timezone.', outcome: 'Company master profile matches your incorporation certificate.', guide: 'guides/administration/index.html', shot: 'company' },
          { path: 'Sidebar → Management → Staff & Authority (/nidhi/app/staff)', action: 'Click "Create & invite staff" to provision separate named accounts for Maker, Checker, Teller, Accountant, Collection Agent, and Compliance Officer.', outcome: 'Every employee has their own login — never share passwords or assign Maker + Checker to the same user.', guide: 'guides/administration/index.html', shot: 'p2_staff' },
          { path: 'Staff & Authority → Financial Authority Grants tab', action: 'Grant explicit branch-scoped Maker, Checker, Authorized Management (delegation ref), Branch Manager (INR approval limit), or Teller authorities with a clear appointment reason / order reference. Remember: System Admin manages grants only and never automatically bypasses financial or override approvals.', outcome: 'Active grants table lists every authorized user, branch scope, approval limit, and delegation reference.', guide: 'guides/administration/index.html', shot: 'p2_authority' },
          { path: 'Company Setup → Legal & Statutory (Phase 1)', action: 'Oversee completion and independent Checker approval of Legal Identity, Statutory Applicability, Audited Financials & NOF (20× deposit ceiling), and Rule 14 Reserve (10%).', outcome: 'Phase 1 shows 4/4 Completed (100% — READY_FOR_NEXT_PHASE).', guide: 'guides/administration/index.html', shot: 'setup_p1' },
          { path: 'Company Setup → Operational Setup (Phase 2)', action: 'Confirm active Branch Register, Branch Approval Limits, House Bank Registry, COA & Opening Balances, Financial Calendar, Teller Controls, and Membership & Share Policy are all approved.', outcome: 'Phase 2 shows 3/3 Completed (100% — READY_FOR_NEXT_PHASE).', guide: 'guides/administration/index.html', shot: 'setup_p2' },
          { path: 'Company Setup → Financial Policies (Phase 3)', action: 'Verify Deposit Limits, Withholding Tax, Premature Closure (Rule 13(6)), and Customer Disclosure Templates are active.', outcome: 'Phase 3 shows 4/4 Completed (100% — READY_FOR_PHASE_4).', guide: 'guides/administration/index.html', shot: 'setup_p3' },
          { path: 'Company Setup → Products & Lifecycle (Phase 4)', action: 'Ensure Savings, FD, RD, and Secured Lending scheme versions are approved and published.', outcome: 'Phase 4 shows FD/RD/SAVINGS/LENDING as SANDBOX_READY (or approved active versions).', guide: 'guides/administration/index.html', shot: 'setup_p4' },
          { path: 'Company Setup → Readiness & Release (Phase 5)', action: 'Review all 13 operational readiness gates, open blockers, and external statutory prerequisites (CA/CS/Legal sign-offs, live provider setup) before any go-live decision.', outcome: 'Clear transparent record of ready vs pending external gates.', guide: 'guides/administration/index.html', shot: 'setup_p5' },
        ],
      },
      {
        title: 'Stage 2 — Daily Oversight',
        steps: [
          { path: 'Sidebar → Main → Dashboard (/nidhi/app)', action: 'Sign in, confirm active branch and business date, and check summary KPIs and pending exception queues.', outcome: 'Immediate visibility into branch health and overdue alerts.', guide: 'guides/getting-started/index.html', shot: 'dashboard' },
          { path: 'Sidebar → Insights → Approvals & Exceptions (/nidhi/app/approvals)', action: 'Check aging pending requests and ensure designated Checkers are clearing reviews on time.', outcome: 'No member onboarding, deposit, loan, or day-end close is stuck unattended.', guide: 'guides/approvals/index.html', shot: 'approvals_checker' },
          { path: 'Staff & Authority (/nidhi/app/staff)', action: 'Rotate or revoke authority grants immediately when staff change branches, go on leave, or exit.', outcome: 'Least-privilege access stays enforced with audit log entries.', guide: 'guides/administration/index.html', shot: 'staff' },
        ],
      },
      {
        title: 'Stage 3 — Monthly & Annual Governance',
        steps: [
          { path: 'Sidebar → Insights → Compliance & Reports (/nidhi/app/compliance)', action: 'Generate the as-of-date Company Compliance Snapshot (requires superadmin + active Checker authority) and verify NOF headroom and Rule 14 10% reserve surplus.', outcome: 'Documented regulatory snapshot ready for board/CA review.', guide: 'guides/reports/index.html', shot: 'compliance' },
          { path: 'Sidebar → Insights → Accounting & Tally (/nidhi/app/accounting)', action: 'Verify Trial Balance (Total Debits = Total Credits), bank reconciliation status, and subledger alignment with Accountant.', outcome: 'Zero unexplained accounting variance.', guide: 'guides/accounting/index.html', shot: 'accounting' },
          { path: 'Annual Closing & Access Review', action: 'Sign off physical vault/cash verification, review staff access annually, approve FY closing & opening balance carry-forward with CA review.', outcome: 'Clean audit-ready close for the financial year.', guide: 'daily-operations/index.html' },
        ],
      },
    ],
    avoid: 'Never enable live production execution without signed external approvals, never share login credentials, and never attempt to self-approve a revision you personally submitted as Maker.',
  },
  {
    id: 'branch_manager',
    name: 'Branch Manager',
    badge: 'Branch Supervision',
    summary: 'End-to-end daily, weekly, and monthly branch workflow covering morning checks, approvals, counter oversight, overdue loan monitoring, and day-end locking.',
    handoffFrom: 'Organisation Admin (branch & limits setup), Makers & Collection Agents (submissions & handovers)',
    handoffTo: 'Tellers (approved opening/closing), Accountant (reconciled daybook), Compliance/Owner (escalations)',
    stages: [
      {
        title: 'Stage 1 — Daily Opening (9:00 AM)',
        steps: [
          { path: 'Sign-In (/nidhi/login) → Dashboard (/nidhi/app)', action: 'Log in and confirm the top-bar Branch selector matches your assigned branch and Business Date is today.', outcome: 'All screens and reports are scoped accurately to your branch.', guide: 'guides/getting-started/index.html', shot: 'dashboard' },
          { path: 'Teller & Day-End (/nidhi/app/teller)', action: 'Verify the Teller opened the cash drawer session with physical cash matching the previous locked closing balance.', outcome: 'No unauthorized carryover variance.', guide: 'guides/teller/index.html', shot: 'teller_open' },
          { path: 'Approvals & Exceptions (/nidhi/app/approvals)', action: 'Review overnight/pending queues and prioritize KYC, FD/RD openings, loan sanctions, and cheque clearings.', outcome: 'Branch SLA stays on track.', guide: 'guides/approvals/index.html', shot: 'approvals_checker' },
        ],
      },
      {
        title: 'Stage 2 — Core Daily Operations',
        steps: [
          { path: 'Members & KYC (/nidhi/app/members)', action: 'Spot-check new member onboarding quality, duplicate-screening reviews, and uploaded KYC evidence.', outcome: 'Zero incomplete or duplicate member files.', guide: 'guides/members/index.html', shot: 'mem_approve' },
          { path: 'Secured Lending (/nidhi/app/lending)', action: 'Review pending loan applications, appraised collateral LTV ratios, and dual-control custody verification before sanctioning.', outcome: 'Every disbursed loan stays safely within approved LTV limits.', guide: 'guides/collateral/index.html', shot: 'p5_custody' },
          { path: 'Collections & Receipts (/nidhi/app/collections)', action: 'Monitor daily field collection progress and ensure every agent hands over collected cash/cheques before closing.', outcome: 'Agent receipts match teller drawer intake.', guide: 'guides/collections/index.html', shot: 'collections' },
        ],
      },
      {
        title: 'Stage 3 — Day-End Closing & Escalations',
        steps: [
          { path: 'Teller & Day-End (/nidhi/app/teller)', action: 'Independently verify Teller physical closing cash count and any documented shortage/excess before approving session close.', outcome: 'Day-end snapshot locked with distinct Maker/Checker attribution.', guide: 'guides/teller/index.html', shot: 'teller_checker' },
          { path: 'Monthly Overdue & Arrears Review', action: 'Review RD Arrears Ageing, overdue secured loans, required borrower notices, and initiate overdue disposal workflows only with documented notices + Checker approval.', outcome: 'Controlled recovery with full legal/audit trail.', guide: 'guides/collateral/index.html', shot: 'p5_valuation' },
        ],
      },
    ],
    avoid: 'Never force a cash count to match expected cash to hide a shortage/excess, and never approve collateral release while any loan balance remains open.',
  },
  {
    id: 'maker',
    name: 'Maker (Preparer)',
    badge: 'Data Entry & Preparation',
    summary: 'Complete end-to-end preparation workflow: draft accurate records, attach evidence, run duplicate/eligibility checks, submit to Checker, and rework returned items.',
    handoffFrom: 'Member/Customer documents, Branch Manager instructions, CA/Policy circulars',
    handoffTo: 'Independent Checker (for review, approval, or return)',
    stages: [
      {
        title: 'Stage 1 — Start of Day & Rework First',
        steps: [
          { path: 'Sign-In (/nidhi/login) → Approvals (/nidhi/app/approvals)', action: 'Check for any items marked RETURNED from yesterday with Checker feedback notes.', outcome: 'Returned items are corrected and resubmitted before starting new work.', guide: 'guides/approvals/index.html', shot: 'approvals_maker' },
          { path: 'Company Setup (If onboarding company)', action: 'Complete Phase 1–5 setup drafts sequentially (Legal & Statutory → Operational Setup → Financial Policies → Products & Lifecycle → Readiness).', outcome: 'All setup tabs show green Approved/Completed before live member work.', guide: 'guides/administration/index.html', shot: 'setup_p2' },
        ],
      },
      {
        title: 'Stage 2 — Member, Share & Deposit Preparation',
        steps: [
          { path: 'Members & KYC (/nidhi/app/members)', action: 'Search first to rule out duplicates → fill Personal, Address, Contact, Bank & Nominee details → upload clear ID/address proofs → run Duplicate Screening → click Submit for Checker Review.', outcome: 'Application enters Pending Approval queue with unique reference.', guide: 'guides/members/index.html', shot: 'mem_personal' },
          { path: 'Shares & Dividends (/nidhi/app/shares)', action: 'Initiate qualifying share purchase/allotment (whole shares only) for approved active members and submit.', outcome: 'Allotment awaits Checker sign-off & certificate generation.', guide: 'guides/share-capital/index.html', shot: 'shares' },
          { path: 'Deposits & Maturity (/nidhi/app/deposits)', action: 'Verify Member Eligibility → open Savings, FD, or RD wizard → confirm amount, tenure, payout frequency & nominee → verify server-computed maturity quote → submit.', outcome: 'Account enters Submitted state awaiting Checker approval.', guide: 'guides/fixed-deposits/index.html', shot: 'fd_wizard' },
          { path: 'Maturity / Premature Closure Request', action: 'Select account, review Rule 13(6) lock-in (<3m blocked, 3–6m 0%, >6m slab − 2%) and prior paid interest deduction, enter reason, and submit.', outcome: 'Closure quote routes to Checker before any payout.', guide: 'guides/fixed-deposits/index.html', shot: 'fd_closure' },
        ],
      },
      {
        title: 'Stage 3 — Secured Lending & Collateral Preparation',
        steps: [
          { path: 'Secured Lending (/nidhi/app/lending) → Collateral & Custody', action: 'Register Gold/Silver or Property collateral with accurate net weight/valuation and vault packet barcode.', outcome: 'Asset awaits independent Checker dual-custody verification.', guide: 'guides/collateral/index.html', shot: 'p5_valuation' },
          { path: 'Secured Lending → Loan Application & Quote', action: 'Select eligible member & approved scheme, link verified collateral, generate server LTV & repayment schedule quote, and submit for sanction.', outcome: 'Loan moves to Pending Sanction review.', guide: 'guides/loans/index.html', shot: 'lending' },
          { path: 'After Loan Closure / Overdue Recovery', action: 'Submit Collateral Release once loan balance = ₹0.00 (or Overdue Disposal proposal with attached borrower notices).', outcome: 'Queued for independent Checker approval.', guide: 'guides/collateral/index.html', shot: 'p5_valuation_p2' },
        ],
      },
      {
        title: 'Stage 4 — Safe Exception Handling',
        steps: [
          { path: 'Corrections & Pending Payments', action: 'For any error in a posted record, submit a Reversal Request with factual reason. If a submission times out, check Pending/History first before clicking Submit again.', outcome: 'Zero duplicate submissions or broken audit trails.', guide: 'troubleshooting/index.html' },
        ],
      },
    ],
    avoid: 'Never ask a colleague to share Checker credentials, never click Submit twice on slow networks, and never fabricate document references or dates.',
  },
  {
    id: 'checker',
    name: 'Checker (Approver)',
    badge: 'Independent Approval',
    summary: 'Complete end-to-end independent verification workflow: inspect evidence and diffs, approve/return/reject accurately, verify dual custody, and lock day-end sessions.',
    handoffFrom: 'Makers (submitted drafts & requests), Tellers (day-end close requests)',
    handoffTo: 'Active operations (unlocked accounts/loans/drawers), Accountant (posted GL entries), Audit Trail',
    stages: [
      {
        title: 'Stage 1 — Review Queue Triage',
        steps: [
          { path: 'Sign-In (/nidhi/login) → Approvals & Exceptions (/nidhi/app/approvals)', action: 'Open the Pending queue, confirm your username differs from "Requested By" on every item, and prioritize time-sensitive customer items.', outcome: 'Segregation of duties confirmed before every review.', guide: 'guides/approvals/index.html', shot: 'approvals_checker' },
          { path: 'Setup Revisions (Phases 1–5)', action: 'Open pending Company Setup tabs (e.g., Legal Identity → Checker Identity Review & Audit Bundle, Operational Setup → Task Review & Handoff) to inspect baseline vs proposed diffs and attached PDFs.', outcome: 'Only verified, accurate revisions become Active/Effective.', guide: 'guides/administration/index.html', shot: 'p1_review' },
        ],
      },
      {
        title: 'Stage 2 — Evidence Verification & Decisions',
        steps: [
          { path: 'Members & KYC → Review Applications', action: 'Inspect uploaded ID/address proofs, duplicate-screening outcome, age eligibility, and nominee proof. Write clear review notes (min 8 chars where required) and click Approve membership OR Return to Maker.', outcome: 'Member moves to Active (or Returned with exact fix notes).', guide: 'guides/members/index.html', shot: 'mem_approve_p2' },
          { path: 'Shares, FD, RD & Closure Reviews', action: 'Confirm funds staged/received, NOF/scheme limits satisfied, Rule 13(6) closure math verified, and prior paid interest deducted accurately.', outcome: 'Certificates and ledger entries activate once upon approval.', guide: 'guides/fixed-deposits/index.html', shot: 'fd_submitted' },
          { path: 'Secured Lending → Dual Custody & Sanction', action: 'Physically verify vault packet/barcode matching appraisal, approve custody lock, then verify LTV & repayment quote before approving loan sanction.', outcome: 'Collateral locked under dual control; loan eligible for disbursement.', guide: 'guides/collateral/index.html', shot: 'p5_custody' },
          { path: 'Cheque Clearing, Reversals & Disposal', action: 'Verify actual bank statement realization before clearing a cheque. Verify mandatory borrower notices before approving overdue disposal. Verify counter-entry offsets before approving reversals.', outcome: 'Zero premature credits or undocumented disposals.', guide: 'guides/cheques/index.html', shot: 'teller_cheque_done' },
        ],
      },
      {
        title: 'Stage 3 — Day-End Session Lock & Monthly Sign-Off',
        steps: [
          { path: 'Teller & Day-End (/nidhi/app/teller)', action: 'Check physical cash count vs expected cash, ensure any shortage/excess carries a factual explanation, and approve day-end session lock.', outcome: 'Locked Teller Daybook created for the business date.', guide: 'guides/teller/index.html', shot: 'teller_checker' },
          { path: 'Monthly Compliance & Reserve Review', action: 'Verify Rule 14 reserve schedule, NOF headroom, and bank reconciliations with Accountant/Compliance.', outcome: 'Clean monthly sign-off preserved in immutable audit history.', guide: 'guides/reports/index.html', shot: 'compliance' },
        ],
      },
    ],
    avoid: 'Never rubber-stamp approvals without opening attached evidence, never write vague notes like "ok", and never approve items you initiated yourself.',
  },
  {
    id: 'teller',
    name: 'Teller / Cashier',
    badge: 'Counter & Cash Drawer',
    summary: 'Complete daily counter SOP from opening physical cash count through deposits, withdrawals, cheque intake, agent handovers, and day-end closing submission.',
    handoffFrom: 'Previous locked daybook float, Members (cash/cheques), Collection Agents (daily handover)',
    handoffTo: 'Members (numbered receipts), Checker (day-end close verification), Accountant (Teller Daybook)',
    stages: [
      {
        title: 'Stage 1 — Morning Cash Drawer Opening',
        steps: [
          { path: 'Sign-In (/nidhi/login) → Teller & Day-End (/nidhi/app/teller)', action: 'Confirm your pure Teller sidebar shows only counter modules (Governance/Setup/Staff are intentionally hidden). Confirm today’s Business Date.', outcome: 'Correct least-privilege workspace verified.', guide: 'guides/teller/index.html', shot: 'teller' },
          { path: 'Teller Cash Session → Open teller session', action: 'Count physical cash notes and coins in the drawer, confirm it matches Opening Balance, and open today’s session.', outcome: 'Session status turns OPEN for counter transactions.', guide: 'guides/teller/index.html', shot: 'teller_open' },
        ],
      },
      {
        title: 'Stage 2 — Counter Transactions (During the Day)',
        steps: [
          { path: 'Deposits & Maturity / Savings Counter', action: 'Post verified member cash deposits and balance-checked withdrawals (never below minimum balance). Always print/issue a numbered receipt.', outcome: 'Savings ledger and expected drawer cash update immediately.', guide: 'guides/savings/index.html', shot: 'savings_panel_p2' },
          { path: 'Teller → Cheque Register → Receive Cheque', action: 'Log incoming cheque number, bank, date, drawer, amount, and target account. Confirm it saves as PENDING (do NOT add to physical cash or member balance yet).', outcome: 'Cheque tracked safely until bank clearing confirmation.', guide: 'guides/cheques/index.html', shot: 'teller_cheque_modal' },
          { path: 'Teller → Teller Cash Movements', action: 'Log every Vault-to-Drawer or Drawer-to-Vault transfer and receive daily cash handovers from Collection Agents with clear narration.', outcome: 'Running Expected Cash balance stays exact all day.', guide: 'guides/teller/index.html', shot: 'teller_movements' },
        ],
      },
      {
        title: 'Stage 3 — Day-End Counting & Closing',
        steps: [
          { path: 'Teller Cash Session → Denomination Count & Day-End Preview', action: 'Count every physical denomination (₹2000 → ₹1), enter exact quantities, and click Preview day close to compare physical vs expected cash.', outcome: 'Exact variance (₹0.00 or short/excess) displayed transparently.', guide: 'guides/teller/index.html', shot: 'teller_checker' },
          { path: 'Record Variance & Submit Close', action: 'If physical ≠ expected cash, enter a factual explanation — NEVER alter counts to force ₹0.00. Submit close to an independent Checker.', outcome: 'Session locked after Checker approval; reprint Daybook for records.', guide: 'guides/teller/index.html', shot: 'teller_checker' },
        ],
      },
    ],
    avoid: 'Never count pending cheques as physical cash, never post a deposit twice if the printer jams (just reprint!), and never leave a logged-in drawer unattended.',
  },
  {
    id: 'accountant',
    name: 'Accountant',
    badge: 'Books & Reconciliation',
    summary: 'End-to-end accounting cycle covering Chart of Accounts & opening balances, daily ledger verification, bank matching, cheque clearing checks, reversals, accruals, and exports.',
    handoffFrom: 'Automated entries from Deposits/Shares/Loans/Collections/Teller, House Bank statements',
    handoffTo: 'Checker (manual journal & reversal approvals), Owner/CA/Auditor (Trial Balance & exports)',
    stages: [
      {
        title: 'Stage 1 — Foundation Setup (One-Time / As Changed)',
        steps: [
          { path: 'Company Setup → Operational Setup → Bank & Accounting', action: 'Verify House Bank Registry, COA Role Mappings, Opening Balances (Dr = Cr), and active Fiscal Calendar Periods.', outcome: 'Balanced opening trial balance ready for live postings.', guide: 'guides/administration/index.html', shot: 'p2_bank_recon' },
          { path: 'Company Setup → Legal & Statutory → Financials & NOF', action: 'Support Maker/CA with audited equity, free reserves, accumulated losses, and intangible deductions for server NOF calculation.', outcome: 'Accurate 20× deposit ceiling and Rule 14 reserve baseline.', guide: 'guides/administration/index.html', shot: 'p1_nof' },
        ],
      },
      {
        title: 'Stage 2 — Daily Accounting Verification',
        steps: [
          { path: 'Accounting & Tally (/nidhi/app/accounting)', action: 'Select active branch and business date, verify Total Debits equal Total Credits in Trial Balance, and inspect daily Cash Book / Bank Book totals.', outcome: 'Zero unbalanced entries across the day’s activity.', guide: 'guides/accounting/index.html', shot: 'accounting' },
          { path: 'Teller → Cheque Register & Bank Matching', action: 'Match bank statement realization credits against pending cheques before routing cleared status for Checker approval.', outcome: 'No premature or double-credited cheque entries.', guide: 'guides/cheques/index.html', shot: 'teller_cheques' },
          { path: 'Error Correction via Reversal', action: 'When a wrong posted entry is discovered, prepare a balanced offsetting Reversal Request (preserving original history), obtain Checker approval, then repost correctly.', outcome: 'Net effect exact; full audit trail intact.', guide: 'financial-examples/index.html' },
        ],
      },
      {
        title: 'Stage 3 — Monthly & Annual Close',
        steps: [
          { path: 'Monthly Accruals & Subledger Reconciliation', action: 'Verify Savings/FD/RD/Loan interest accruals, reconcile Member/Share/Deposit/Loan subledgers against GL control accounts, and resolve unmatched bank lines.', outcome: 'Zero unexplained subledger or bank variance.', guide: 'guides/reports/index.html', shot: 'compliance' },
          { path: 'Accounting Exports & Tally Review', action: 'Export verified ledgers/registers for CA audit and external Tally import (note: direct live Tally API sync is not active in sandbox; always verify exported totals before importing).', outcome: 'Clean audit-ready monthly and annual financial packs.', guide: 'guides/integrations/index.html', shot: 'sandbox' },
        ],
      },
    ],
    avoid: 'Never delete or directly edit posted journal entries, never mix two branches in a single-branch comparison, and never treat unverified sandbox exports as live statutory filings.',
  },
  {
    id: 'collection_agent',
    name: 'Collection Agent',
    badge: 'Field & Counter Collections',
    summary: 'Step-by-step daily route workflow: check assigned dues, collect cash/cheque/digital instalments without duplicate posting, issue receipts, and hand over cleanly.',
    handoffFrom: 'Branch Manager (assigned route/members), Borrowers & RD members (payments)',
    handoffTo: 'Teller (daily cash & physical cheque handover), Members (numbered receipts)',
    stages: [
      {
        title: 'Stage 1 — Start of Shift',
        steps: [
          { path: 'Sign-In (/nidhi/login) → Collections & Receipts (/nidhi/app/collections)', action: 'Verify your assigned branch and business date, then review today’s due loan repayments and RD instalments.', outcome: 'Clear route plan before contacting members.', guide: 'guides/collections/index.html', shot: 'collections' },
        ],
      },
      {
        title: 'Stage 2 — Collecting Payments Safely',
        steps: [
          { path: 'Collections → Member / Account Lookup', action: 'Search member by name, phone, or loan/RD code to confirm exact overdue penalties, interest, and principal due.', outcome: 'Accurate collection amount confirmed with the member.', guide: 'guides/loans/index.html', shot: 'lending' },
          { path: 'Post Collection (Cash / Cheque / Digital)', action: 'Enter exact amount received (partial applies Fees/Penalties → Interest → Principal), select mode, add unique reference for cheque/digital, and click Submit ONCE.', outcome: 'Single unique receipt number generated (check history if slow — never double-click!).', guide: 'guides/collections/index.html', shot: 'teller_cheque_modal' },
          { path: 'Print / Share Receipt', action: 'Provide the numbered receipt (DEMO watermark in sandbox). If printing fails, reprint from history — never re-post.', outcome: 'Member receives accurate proof of payment.', guide: 'guides/collections/index.html' },
        ],
      },
      {
        title: 'Stage 3 — End-of-Shift Handover',
        steps: [
          { path: 'Teller Counter Handover', action: 'Hand over all physical cash and received cheques to the Teller, verify total collected matches your receipt summary, and obtain acknowledgement.', outcome: 'Zero unhanded-over cash remaining overnight.', guide: 'guides/teller/index.html', shot: 'teller_movements' },
        ],
      },
    ],
    avoid: 'Never retry a timed-out or pending digital payment before verifying receipt history, never keep cash overnight, and never collect against an unrecorded account.',
  },
  {
    id: 'compliance_officer',
    name: 'Compliance Officer',
    badge: 'Statutory & Risk Oversight',
    summary: 'End-to-end regulatory governance cycle: maintain statutory source library, monitor NOF & Rule 14 reserves, audit KYC/duplicate screening, and inspect overdue disposal compliance.',
    handoffFrom: 'MCA/RBI/Official statutory circulars, Makers & Branch Managers (submissions)',
    handoffTo: 'Board / Organisation Owner (breach escalations), Practicing CA/CS/Legal Advisors',
    stages: [
      {
        title: 'Stage 1 — Baseline Regulatory Review',
        steps: [
          { path: 'Company Setup → Legal & Statutory (Phase 1)', action: 'Verify legal entity profile, incorporation cohort applicability, archived statutory source completeness, NOF formula inputs, and Rule 14 (10%) reserve status.', outcome: 'Complete auditable statutory baseline.', guide: 'guides/administration/index.html', shot: 'setup_p1' },
          { path: 'Company Setup → Financial Policies (Phase 3)', action: 'Confirm deposit limits, TDS rules, Rule 13(6) premature closure slabs, and customer disclosure templates match approved policies.', outcome: 'Policy enforcement active before customer origination.', guide: 'guides/administration/index.html', shot: 'setup_p3' },
        ],
      },
      {
        title: 'Stage 2 — Ongoing Compliance Monitoring',
        steps: [
          { path: 'Members & KYC → Exceptions & Duplicates', action: 'Review KYC attachment quality, duplicate-screening overrides, and nominee verification completeness.', outcome: 'Every active member meets admission criteria.', guide: 'guides/members/index.html', shot: 'mem_doc' },
          { path: 'Secured Lending → Disposal Compliance', action: 'Verify mandatory borrower notices and independent Checker approvals exist before any overdue collateral disposal.', outcome: 'Full legal protection on recovery cases.', guide: 'guides/collateral/index.html', shot: 'p5_custody' },
          { path: 'Compliance & Reports (/nidhi/app/compliance)', action: 'Review monthly as-of-date snapshots, Rule 14 surplus/shortfall, NOF 20× headroom, and exception/audit trail logs.', outcome: 'Exceptions escalated immediately to Board / Owner.', guide: 'guides/reports/index.html', shot: 'compliance' },
        ],
      },
    ],
    avoid: 'Never treat synthetic demo approvals as real statutory certifications, and never allow missing notice evidence during overdue disposal.',
  },
  {
    id: 'auditor',
    name: 'Auditor',
    badge: 'Read-Only Independent Audit',
    summary: 'Structured audit verification path across segregation of duties, double-entry ledgers, subledger reconciliation, reversals, and statutory snapshots.',
    handoffFrom: 'Completed operational & financial records across all branches',
    handoffTo: 'Board / Organisation Owner (formal audit observations)',
    stages: [
      {
        title: 'Stage 1 — Access & Control Sampling',
        steps: [
          { path: 'Staff & Authority / Approvals History', action: 'Verify no user holds overlapping Maker + Checker approval rights on the same item; inspect approval timestamps and review notes.', outcome: 'Four-eyes control verified independently.', guide: 'guides/approvals/index.html', shot: 'approvals_checker' },
          { path: 'Company Setup → Readiness & Release (Phase 5)', action: 'Inspect 13-gate readiness tracker, immutable revision history, and evidence provenance.', outcome: 'Complete traceability across setup changes.', guide: 'guides/administration/index.html', shot: 'setup_p5' },
        ],
      },
      {
        title: 'Stage 2 — Financial & Subledger Audit',
        steps: [
          { path: 'Accounting & Tally (/nidhi/app/accounting)', action: 'Verify Trial Balance (Dr = Cr), Member/Share/Deposit/Loan subledgers vs control accounts, bank reconciliation lines, and Teller Daybooks.', outcome: 'Zero unexplained variances or silent deletions.', guide: 'guides/accounting/index.html', shot: 'accounting' },
          { path: 'Sample Transactions & Reversals', action: 'Confirm posted errors retained their original entry alongside a Checker-approved offsetting reversal, and cleared cheques posted exactly once.', outcome: 'Audit trail integrity confirmed.', guide: 'financial-examples/index.html' },
        ],
      },
    ],
    avoid: 'Maintain strict read-only independence — never request mutating permissions.',
  },
  {
    id: 'member',
    name: 'Member / Customer',
    badge: 'Self-Service Portal',
    summary: 'Simple step-by-step guide for registered active members using the separate Member Self-Service Portal.',
    handoffFrom: 'Home branch (approved membership & portal access details)',
    handoffTo: 'Home branch staff (for any profile update, closure, or discrepancy query)',
    stages: [
      {
        title: 'Using the Member Self-Service Portal',
        steps: [
          { path: 'Open /nidhi/member/login (NOT /nidhi/login)', action: 'Sign in with your registered member credentials provided by your branch.', outcome: 'Secure access strictly to your own accounts.', guide: 'guides/members/index.html', shot: 'member_login' },
          { path: 'Review Balances, Schedules & Receipts (/nidhi/member)', action: 'Check your personal Savings, FD, RD, Share holdings, Loan repayment schedule, and payment receipts.', outcome: 'Clear view of upcoming dues and completed payments.', guide: 'guides/members/index.html', shot: 'member_portal' },
          { path: 'Request Changes or Report Issues', action: 'Contact your home branch for nominee updates, address changes, deposit closures, or payment receipt questions.', outcome: 'Verified through Maker-Checker controls at the branch.', guide: 'faq/index.html' },
        ],
      },
    ],
    avoid: 'Never share your login password or OTP, and never pay twice if a digital payment shows Pending — ask your branch to verify status first.',
  },
  {
    id: 'readonly',
    name: 'Read-Only Viewer',
    badge: 'Observation & Demo Review',
    summary: 'Safe guided tour sequence for executives, board members, and prospective clients reviewing NidhiCore without making changes.',
    handoffFrom: 'Organisation Admin (read-only viewer account)',
    handoffTo: 'Admin (to request a named operational role if live work is needed)',
    stages: [
      {
        title: 'Guided Observation Walkthrough',
        steps: [
          { path: 'Dashboard (/nidhi/app)', action: 'Inspect live KPIs, active branch/business date, and multi-language switcher (6 languages).', outcome: 'High-level grasp of workspace layout.', guide: 'guides/getting-started/index.html', shot: 'dashboard' },
          { path: 'Company Setup (Phases 1–5)', action: 'Click through Legal & Statutory, Operational Setup, Financial Policies, Products & Lifecycle, and Readiness & Release in read-only mode.', outcome: 'Full picture of governance and compliance controls.', guide: 'guides/administration/index.html', shot: 'setup_p2' },
          { path: 'Operations & Reports', action: 'Browse Members, Deposits, Lending, Collections, Teller, Accounting, Approvals, and Compliance dashboards.', outcome: 'Complete end-to-end review with zero risk of altering records.', guide: 'guides/reports/index.html', shot: 'accounting' },
        ],
      },
    ],
    avoid: 'Mutating actions are intentionally blocked server-side for Read-Only Viewer accounts.',
  },
  {
    id: 'management_authority',
    name: 'Authorized Management (MD / Board Delegate)',
    badge: 'Company Authority & Operational Limits',
    summary: 'Propose operational approval limits and company policies, record Board-delegated authority approvals on statutory overrides after professional review, and revoke superseded policies when needed.',
    handoffFrom: 'Board of Directors (written resolutions & delegation orders), Makers & CA/CS/Legal reviewers',
    handoffTo: 'Independent Checker (final verification & activation)',
    stages: [
      {
        title: 'Stage 1 — Operational Policies & Limits',
        steps: [
          { path: 'Compliance → Operational Policies (/nidhi/app/compliance?tab=operationalPolicies)', action: 'Propose versioned Operational Approval Limits (Branch Manager closure/foreclosure ceilings, Checker routine limit, escalation threshold), Maturity Closure Policy, or Loan Prepayment & Foreclosure Policy with Board/delegation reference.', outcome: 'Policy enters SUBMITTED state for independent Checker approval.', guide: 'guides/approvals/index.html' },
        ],
      },
      {
        title: 'Stage 2 — Statutory Override Authority Approval',
        steps: [
          { path: 'Compliance → Statutory Overrides (/nidhi/app/compliance?tab=statutoryOverrides)', action: 'Open an override in COMPANY_AUTHORITY_APPROVAL stage after required CA/CS/Legal reviews are complete. Enter the Board Resolution Ref or Delegated Authority Ref plus 64-character SHA-256 evidence hash and approve.', outcome: 'Override advances to AUTHORIZED_CHECKER_APPROVAL (still requires separate Checker sign-off).', guide: 'guides/approvals/index.html' },
        ],
      },
    ],
    avoid: 'Never attempt to act as the final Checker on an override you approved, never approve an override missing required professional reviews, and never treat internal approval as statutory legality.',
  },
  {
    id: 'ca_reviewer',
    name: 'Chartered Accountant (CA)',
    badge: 'Financial & Tax Review',
    summary: 'Review audited NOF inputs, TDS/taxation impact, deposit rate ceilings, loan exposure, and financially significant statutory override requests without approving routine daily transactions.',
    handoffFrom: 'Makers & Compliance Officer (financial configurations and override requests)',
    handoffTo: 'Authorized Management & Independent Checker',
    stages: [
      {
        title: 'Reviewing Financial & Override Requests',
        steps: [
          { path: 'Company Setup → Phase 1 Financials (P1-S08)', action: 'Inspect audited NOF figures, 20× deposit ceiling headroom, and Rule 14 reserve calculations (read-only unless designated for review).', outcome: 'Verified financial baseline before product origination.', guide: 'guides/administration/index.html', shot: 'setup_p1' },
          { path: 'Compliance → Statutory Overrides (/nidhi/app/compliance?tab=statutoryOverrides)', action: 'Open overrides awaiting CA review (Statutory Interest Eligibility, Deposit Interest Rate, Audited NOF, Deposit-to-NOF Ratio, Loan Exposure, Tax/TDS). Click Record Professional Review, enter registration number, decision, opinion on legality, notes, and evidence hash.', outcome: 'CA review slot completes with immutable audit entry.', guide: 'guides/approvals/index.html' },
        ],
      },
    ],
    avoid: 'CA review never independently activates a statutory override or confers legal authority for a statutory deviation.',
  },
  {
    id: 'cs_reviewer',
    name: 'Company Secretary (CS)',
    badge: 'Statutory & Board Compliance Review',
    summary: 'Verify statutory source documents, Nidhi Rules applicability, Board resolution/delegation evidence, and CS-scoped statutory override requests.',
    handoffFrom: 'Makers, Board Resolutions, Official Gazette Notifications',
    handoffTo: 'Authorized Management & Independent Checker',
    stages: [
      {
        title: 'Statutory Verification & Override Reviews',
        steps: [
          { path: 'Compliance → Regulatory Library (/nidhi/app/compliance?tab=regulatoryLibrary)', action: 'Inspect archived official statutory PDFs, verify SHA-256 digests, and review statutory applicability.', outcome: 'Authentic legal basis documented before company policies rely on it.', guide: 'guides/approvals/index.html', shot: 'compliance' },
          { path: 'Compliance → Statutory Overrides (/nidhi/app/compliance?tab=statutoryOverrides)', action: 'Record CS/Compliance review for premature closure, rate restrictions, deposit-to-NOF, loan exposure, or regulatory interpretation overrides. Flag non-compliant internal exceptions clearly.', outcome: 'Compliance assessment recorded separately from workflow approval.', guide: 'guides/approvals/index.html' },
        ],
      },
    ],
    avoid: 'Never mark an unsupported internal company exception as legally compliant.',
  },
  {
    id: 'legal_reviewer',
    name: 'Legal Reviewer',
    badge: 'Legal Interpretation & Disputes',
    summary: 'Review statutory interpretation disputes, legally sensitive exceptions, contractual obligations, and exceptional death claim settlements.',
    handoffFrom: 'Makers, CS/Compliance Officer, Disputed Claim Cases',
    handoffTo: 'Authorized Management & Independent Checker',
    stages: [
      {
        title: 'Legal Override & Dispute Review',
        steps: [
          { path: 'Compliance → Statutory Overrides (/nidhi/app/compliance?tab=statutoryOverrides)', action: 'Open overrides awaiting Legal review (Premature Closure, Statutory Interest Eligibility, Regulatory Interpretation, Exceptional Death Claim). Record Legal discipline review with opinion on legality, notes, and evidence reference.', outcome: 'Legal opinion persisted in the override audit trail.', guide: 'guides/approvals/index.html' },
        ],
      },
    ],
    avoid: 'Never activate overrides directly or bypass Authorized Management and Checker stages.',
  },
];
