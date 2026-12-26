window.NIDHICORE_SEARCH_INDEX = [
  {
    "id": "home",
    "title": "NidhiCore Client Manual Home",
    "category": "Start Here",
    "url": "index.html",
    "keywords": "welcome overview home manual phases",
    "snippet": "Complete NidhiCore Finance client user manual, training centre, walkthroughs, worked examples, and printable guides."
  },
  {
    "id": "getting-started",
    "title": "Chapters 1 & 2: Introduction & Getting Started with NidhiCore Finance",
    "category": "Module Guide",
    "url": "guides/getting-started/index.html",
    "keywords": "Chapters 1 & 2 All Staff & Members Username / Email Password Branch Selector Language Theme Unauthenticated → Active Session → Expired / Signed Out.",
    "snippet": "Understand what NidhiCore Finance does, how the workspace is organized, and how to sign in, navigate, switch branch/language/theme, and sign out safely. NidhiCore Finance is an end-to-end operational platform designed specifically for Nidhi Companies. It unifies member onboarding, share capital, Savings, Fixed Deposits (FD), Recurring Deposits (RD), secured lending, collateral custody, collections, teller cash drawer"
  },
  {
    "id": "administration",
    "title": "Chapter 3: Organisation Setup & Configuration (Phases 1–5)",
    "category": "Module Guide",
    "url": "guides/administration/index.html",
    "keywords": "Chapter 3 Organisation Admin / Owner, Maker, Checker, Compliance Officer, Accountant Legal Company Name Incorporation Identifier (CIN) Incorporation Date Branch Code & Name Authority Role & Reason Paid-up Equity & Free Reserves Fiscal Year / Business Date Draft → Submitted / Pending Review → Approved (Active) or Returned (Editable) → Superseded (by New Revision).",
    "snippet": "Complete mandatory company setup in strict order: legal identity, regulatory baseline, branches, staff roles, banks, Chart of Accounts, policies, products, and readiness checks. NidhiCore organizes initial setup into five sequential phases inside Company Setup (/nidhi/app/company/setup), plus Company Profile (/nidhi/app/company) and Staff & Role Grants (/nidhi/app/staff). Completing phases in order ensures legal, cap"
  },
  {
    "id": "members",
    "title": "Chapter 4: Member & Customer Management",
    "category": "Module Guide",
    "url": "guides/members/index.html",
    "keywords": "Chapter 4 Maker, Checker, Branch Manager, Compliance Officer, Admin, Teller/Agent (view) Full Legal Name Date of Birth Mobile Number Residential Address & PIN KYC Document Upload Nominee Name & Relationship Bank Account Details Draft → Screening → Pending Approval → Returned (Editable) OR Active → Suspended / Exited.",
    "snippet": "Onboard new members with KYC documents, nominee details, duplicate screening, and Checker approval; search, update profiles, and handle suspension or exit. Nidhi Companies may accept deposits and grant loans strictly to registered members. The Members module (/nidhi/app/members) manages the entire member lifecycle from initial application to admission, profile changes, statements, suspension, and exit. Members cannot"
  },
  {
    "id": "share-capital",
    "title": "Chapter 5: Share Capital Management",
    "category": "Module Guide",
    "url": "guides/share-capital/index.html",
    "keywords": "Chapter 5 Organisation Admin, Maker, Checker, Accountant, Compliance Officer, Auditor Member Share Quantity Face Value (₹) Payment Mode Transfer Target Member Reason / Narration Draft → Pending Approval → Allotted (Active) → Transferred / Surrendered / Redeemed.",
    "snippet": "Allocate qualifying equity shares, issue share certificates, and process share transfers, surrenders, and redemptions with full accounting traceability. Shareholders are the owners/members of a Nidhi Company. The Share Capital module (/nidhi/app/shares) tracks authorized capital, qualifying shares, share purchases, allotments, certificates, transfers, surrenders, and redemptions. Minimum qualifying shareholding must "
  },
  {
    "id": "savings",
    "title": "Chapter 6: Savings Account Management",
    "category": "Module Guide",
    "url": "guides/savings/index.html",
    "keywords": "Chapter 6 Maker, Checker, Teller, Accountant, Branch Manager, Admin, Member (view) Member Savings Scheme Opening / Transaction Amount (₹) Payment Mode Narration / Reference Nominee Draft → Pending Approval → Active → Restricted / Frozen → Closed.",
    "snippet": "Open member savings accounts, process deposits and balance-checked withdrawals, track interest, issue receipts, and handle closures safely. Member savings accounts live inside the Deposits workspace (/nidhi/app/deposits → Savings tab). They provide everyday deposit and withdrawal facilities subject to minimum balance rules and approved savings schemes. Only approved Savings scheme versions accept new accounts. Member"
  },
  {
    "id": "fixed-deposits",
    "title": "Chapter 7: Fixed Deposit (FD) Management",
    "category": "Module Guide",
    "url": "guides/fixed-deposits/index.html",
    "keywords": "Chapter 7 Maker, Checker, Teller, Accountant, Branch Manager, Admin, Member (view) Member FD Scheme Principal Amount (₹) Tenure (Months) Payout Frequency Nominee Closure Reason Draft → Submitted / Pending Approval → Active → Matured → Renewed OR Closed (Maturity / Premature).",
    "snippet": "Configure and open Fixed Deposits, calculate monthly or cumulative interest accurately, issue certificates, and manage renewals, maturities, and Rule 13(6) premature closures. Fixed Deposits allow members to invest a lump sum for a fixed tenure at a fixed interest rate. All calculations run strictly on the server using approved scheme versions and Rule 13(6) premature closure controls. Monthly payout rounding adjusts"
  },
  {
    "id": "recurring-deposits",
    "title": "Chapter 8: Recurring Deposit (RD) Management",
    "category": "Module Guide",
    "url": "guides/recurring-deposits/index.html",
    "keywords": "Chapter 8 Maker, Checker, Teller, Collection Agent, Accountant, Branch Manager, Member (view) Member RD Scheme Monthly Instalment (₹) Tenure (Months) Instalment Payment Amount Value Date / Payment Mode Draft → Pending Approval → Active (Current / In Arrears) → Matured → Closed / Prematurely Closed.",
    "snippet": "Open monthly recurring deposit plans, post normal/late/partial instalments, monitor arrears ageing, accrue interest, and process maturity or premature closures. Recurring Deposits help members save a fixed amount every month toward a maturity goal. The RD workspace inside /nidhi/app/deposits tracks every instalment due date, payment history, arrears ageing, interest accrual, and closure. Confirm your company’s approv"
  },
  {
    "id": "loans",
    "title": "Chapter 9: Loan Management",
    "category": "Module Guide",
    "url": "guides/loans/index.html",
    "keywords": "Chapter 9 Maker, Checker, Branch Manager, Accountant, Collection Agent, Admin, Member (view) Member / Borrower Loan Scheme Requested Principal (₹) Tenure (Months) Linked Collateral Repayment Amount (₹) Closure / Foreclosure Reason Draft → Quoted → Pending Approval → Sanctioned → Disbursed (Active / Overdue / NPA) → Settled / Foreclosed / Closed / Cancelled / Reversed.",
    "snippet": "Manage the complete secured loan lifecycle: scheme selection, eligibility, quotation, application, sanction, disbursement, repayment allocation, foreclosure, closure, and reversals. NidhiCore Lending (/nidhi/app/lending) manages secured member loans end to end. Every loan must link to an eligible active member, an approved loan scheme, and verified collateral meeting Loan-to-Value (LTV) limits. Repayment allocation a"
  },
  {
    "id": "collateral",
    "title": "Chapter 10: Collateral & Secured Lending",
    "category": "Module Guide",
    "url": "guides/collateral/index.html",
    "keywords": "Chapter 10 Maker, Checker, Branch Manager, Compliance Officer, Auditor Asset Category Description & Weight Appraised Value (₹) LTV Ceiling (%) Vault / Packet Reference Notice & Disposal Evidence Disposal Proceeds (₹) Draft → Valued → Under Custody (Linked) → Released OR Disposed.",
    "snippet": "Register pledged assets, record appraised valuations and Loan-to-Value (LTV) limits, enforce dual-control custody, release cleared pledges, and run overdue loan disposal. Every secured loan relies on properly valued, safely stored collateral. Inside Lending (/nidhi/app/lending), the Collateral workflow tracks registration, valuation, LTV eligibility, vault custody, linkage to loans, release after closure, and overdue"
  },
  {
    "id": "collections",
    "title": "Chapter 11: Collections Management",
    "category": "Module Guide",
    "url": "guides/collections/index.html",
    "keywords": "Chapter 11 Collection Agent, Teller, Branch Manager, Accountant, Admin Member / Account Lookup Amount Collected (₹) Payment Mode Reference / Cheque No. Receipt Notes Pending (Cheque/Digital) → Posted (Receipted) → Reconciled (Handed Over) OR Reversed.",
    "snippet": "Assign members to field agents, look up overdue dues, collect cash/cheque/digital payments safely, prevent duplicate receipts, and reconcile daily handovers. The Collections module (/nidhi/app/collections) streamlines daily collection of loan repayments and Recurring Deposit instalments at the counter or in the field, generating traceable receipts and clear daily handover totals. Never retry a timed-out or pending di"
  },
  {
    "id": "teller",
    "title": "Chapter 12: Teller & Cash Operations",
    "category": "Module Guide",
    "url": "guides/teller/index.html",
    "keywords": "Chapter 12 Teller / Cashier, Checker, Branch Manager, Accountant, Auditor Business Date Opening Balance (₹) Movement Type Movement Amount (₹) Physical Closing Cash (₹) Variance Reason Closed (Previous) → Open → Pending Close Approval → Locked (Reopen Restricted).",
    "snippet": "Complete daily cash drawer SOP: open session, execute receipts/payments/vault transfers, handle shortages or excesses, and close/lock the day-end drawer with Checker approval. The Teller module (/nidhi/app/teller) controls physical cash inside each branch drawer. For security and least-privilege discipline, pure Teller accounts see only operational counter screens — Governance, Setup, Company, Staff, and Sandbox menu"
  },
  {
    "id": "cheques",
    "title": "Chapter 13: Cheque Management",
    "category": "Module Guide",
    "url": "guides/cheques/index.html",
    "keywords": "Chapter 13 Teller, Maker, Checker, Accountant, Branch Manager, Auditor Cheque Number Bank Name & Branch Cheque Date Amount (₹) Linked Member / Account Clearing / Bounce Reason Received (Pending) → Deposited → Cleared OR Bounced / Rejected / Cancelled (Reversed if post-clear).",
    "snippet": "Register incoming cheques, track pending deposit status, clear confirmed cheques exactly once, and handle bounces, rejections, cancellations, and bank reconciliation. Incoming cheques are managed inside Teller (/nidhi/app/teller → Cheques tab). NidhiCore strictly separates cheque receipt from financial clearing so member balances never reflect unrealized funds. Critical rule: Member balances and bank ledger update ST"
  },
  {
    "id": "accounting",
    "title": "Chapter 14: Accounting & Financial Management",
    "category": "Module Guide",
    "url": "guides/accounting/index.html",
    "keywords": "Chapter 14 Accountant, Organisation Admin, Checker, Branch Manager (reports), Auditor As-Of Date / Period Branch Account Code (COA) Debit / Credit (₹) Reversal Reference & Reason Draft Entry → Pending Approval → Posted (Immutable) OR Reversed (with counter-entry).",
    "snippet": "Inspect Chart of Accounts, Journal Entries, General Ledger, subledgers, Cash/Bank Books, Trial Balance, accruals, bank reconciliation, Tally exports, and audit-safe reversals. NidhiCore uses strict double-entry accounting (/nidhi/app/accounting). Every operational transaction generates balanced Debit and Credit journal lines automatically, ensuring subledgers always reconcile with control accounts in the General Ledg"
  },
  {
    "id": "approvals",
    "title": "Chapter 15: Approvals, Policy Governance & Statutory Overrides",
    "category": "Module Guide",
    "url": "guides/approvals/index.html",
    "keywords": "Chapter 15 System Admin (grants only), Authorized Management (MD/Board), Maker, Checker, CA, CS/Compliance, Legal, Branch Manager, Auditor (view) Override Code & Rule Code Override Subject Override Type Original vs Proposed Value Board Resolution / Delegation Ref Professional Review Evidence Approval Limit (INR) Compliance Status & Live Settlement Override: DRAFT → SUBMITTED → PROFESSIONAL_REVIEW → COMPANY_AUTHORITY_APPROVAL → AUTHORIZED_CHECKER_APPROVAL → APPROVED → ACTIVE → EXPIRED / REVOKED / SUPERSEDED (plus REJECTED / CANCELLED). Operational Policy: SUBMITTED → ACTIVE → SUPERSEDED / REVOKED / REJECTED.",
    "snippet": "Operate the centralized Approvals Queue, manage Category A–D policies (Statutory, Company Financial, Operational, Compliance), and run controlled Statutory Override workflows with separate compliance tracking. Maker-Checker (four-eyes) control and granular policy governance are enforced on the server. Use Approvals (/nidhi/app/approvals) for routine reviews, Compliance → Statutory Overrides (/nidhi/app/compliance?tab"
  },
  {
    "id": "reports",
    "title": "Chapter 16: Reports & Dashboards",
    "category": "Module Guide",
    "url": "guides/reports/index.html",
    "keywords": "Chapter 16 Organisation Admin, Branch Manager, Accountant, Compliance Officer, Auditor, Read-Only Viewer As-Of Date Branch Scope Register Code Search / Pagination Live Snapshot / Empty (No records in range) / Access Restricted.",
    "snippet": "Navigate live dashboards, all 9 operational and statutory registers, Compliance snapshots, filters, exports, printing, and how to interpret key metrics accurately. NidhiCore provides role-scoped Dashboards (/nidhi/app), Accounting registers (/nidhi/app/accounting), and Compliance reports (/nidhi/app/compliance). All figures are computed on the server so displayed values reconcile directly with posted database and led"
  },
  {
    "id": "integrations",
    "title": "Chapter 17: External Integrations & Safe Status Handling",
    "category": "Module Guide",
    "url": "guides/integrations/index.html",
    "keywords": "Chapter 17 Organisation Admin, Accountant, Compliance Officer, Auditor, All Staff (payment status rules) Payment Gateway / UPI Banking & Settlement Feeds Tally Accounting Export Email / SMS / Push Alerts Antivirus / Document Scan Mobile Application (Flutter) Simulated Success / Simulated Failure / Pending / Ambiguous (Hold & Reconcile).",
    "snippet": "Understand exactly which external services are live, sandbox-only, or not yet provisioned — and how to handle pending, failed, or ambiguous payment statuses safely. NidhiCore is designed with strict execution safety boundaries. In sandbox and demo deployments, productionFinancialExecution is permanently OFF (false), and external payment/banking/notification integrations run via controlled simulators so no real money "
  },
  {
    "id": "role-guides",
    "title": "Role Guides & Feature Permission Matrix",
    "category": "Roles",
    "url": "role-guides/index.html",
    "keywords": "permissions access admin teller maker checker auditor member agent compliance",
    "snippet": "Exact responsibilities and permission matrix for all 11 NidhiCore roles."
  },
  {
    "id": "role-playbooks",
    "title": "Role-Based End-to-End Step-by-Step Playbooks",
    "category": "Roles",
    "url": "role-playbooks/index.html",
    "keywords": "playbook checklist steps end to end daily admin maker checker teller accountant agent compliance auditor member",
    "snippet": "Interactive end-to-end step-by-step checklists for all 11 NidhiCore roles with screenshots and handoff chains."
  },
  {
    "id": "workflows",
    "title": "Interactive Walkthroughs & Process Diagrams",
    "category": "Learning",
    "url": "workflows/index.html",
    "keywords": "walkthrough simulation diagram swimlane lifecycle flow maker checker",
    "snippet": "16 interactive step-by-step training walkthroughs and 13 SVG lifecycle diagrams."
  },
  {
    "id": "financial-examples",
    "title": "Worked Financial Examples (INR)",
    "category": "Finance",
    "url": "financial-examples/index.html",
    "keywords": "EMI interest FD RD NOF Rule 14 premature closure reversal penalty allocation",
    "snippet": "15 INR worked examples with independent decimal verification."
  },
  {
    "id": "daily-operations",
    "title": "Daily, Monthly & Annual Operations Checklists",
    "category": "Operations",
    "url": "daily-operations/index.html",
    "keywords": "checklist opening closing day-end monthly annual reconciliation",
    "snippet": "Interactive checklists covering every daily, monthly, and annual operational step."
  },
  {
    "id": "ts-0",
    "title": "Unable to log in / Invalid credentials",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-0",
    "keywords": "Authentication error issue fix",
    "snippet": "Wrong username/password, Caps Lock enabled, wrong portal (staff vs member), or deactivated account. Use Forgot Password if unsure, or ask your Organisation Admin to confirm account status."
  },
  {
    "id": "ts-1",
    "title": "Forgotten password / Reset link expired",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-1",
    "keywords": "Authentication error issue fix",
    "snippet": "Password reset links are time-limited and single-use. Submit a fresh request on /nidhi/forgot-password and complete the reset promptly."
  },
  {
    "id": "ts-2",
    "title": "Access Denied / Missing permissions",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-2",
    "keywords": "Authorization error issue fix",
    "snippet": "Your role or branch does not grant access to that screen or action (e.g., pure Teller cannot open Governance/Setup). Request the appropriate role/authority grant from your Organisation Admin with business justification."
  },
  {
    "id": "ts-3",
    "title": "Member not found in search",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-3",
    "keywords": "Members error issue fix",
    "snippet": "Member is in another branch, typo in name/code, or still in Draft/Pending status. Review Pending Approvals queue or confirm with Maker whether onboarding was submitted."
  },
  {
    "id": "ts-4",
    "title": "Duplicate member blocked",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-4",
    "keywords": "Members error issue fix",
    "snippet": "Existing member shares the same identity number, phone, or key demographic details. Reuse the existing approved member profile or ask Checker to document why it is distinct."
  },
  {
    "id": "ts-5",
    "title": "Invalid KYC document / Upload rejected",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-5",
    "keywords": "Members / Setup error issue fix",
    "snippet": "Unsupported file format, oversized file, or unreadable/missing mandatory document. Re-scan clearly in a supported format and upload again."
  },
  {
    "id": "ts-6",
    "title": "Transaction stuck in Pending status",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-6",
    "keywords": "Deposits / Loans / Approvals error issue fix",
    "snippet": "Awaiting independent Checker approval or bank/cheque clearing confirmation. Notify the assigned Checker (or await bank clearing confirmation)."
  },
  {
    "id": "ts-7",
    "title": "Payment failed during posting",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-7",
    "keywords": "Collections / Sandbox error issue fix",
    "snippet": "Network drop, validation error, or simulated payment gateway failure in sandbox. Only after confirming status is Failed/Not Posted, correct inputs and retry once."
  },
  {
    "id": "ts-8",
    "title": "Payment status unknown / timeout",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-8",
    "keywords": "Integrations / Payments error issue fix",
    "snippet": "Browser or network interrupted before confirmation returned. Wait for status reconciliation or ask Accountant to verify ledger/bank statement."
  },
  {
    "id": "ts-9",
    "title": "Approval button unavailable / hidden",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-9",
    "keywords": "Approvals error issue fix",
    "snippet": "You are the Maker who submitted the record, lack Checker authority, or the record is already decided. Route the pending item to a separate authorized Checker user."
  },
  {
    "id": "ts-10",
    "title": "Incorrect balance displayed",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-10",
    "keywords": "Deposits / Loans / Teller error issue fix",
    "snippet": "Unapproved pending transaction, uncleared cheque, wrong branch selected, or wrong as-of date. Confirm uncleared cheques are excluded until cleared; request reversal only if a posted entry is genuinely wrong."
  },
  {
    "id": "ts-11",
    "title": "Cheque still Pending after deposit",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-11",
    "keywords": "Cheques error issue fix",
    "snippet": "Clearing confirmation has not yet been recorded and Checker-approved. Once bank confirms realization, update clearing status and obtain Checker approval."
  },
  {
    "id": "ts-12",
    "title": "Report not generated / Empty report",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-12",
    "keywords": "Reports / Compliance error issue fix",
    "snippet": "Selected date is in the future, branch has no transactions in range, or user lacks Company-level report rights. Adjust date range or ask an authorized superadmin Checker for Company-wide reports."
  },
  {
    "id": "ts-13",
    "title": "Unable to print receipt or manual",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-13",
    "keywords": "Receipts / Browser error issue fix",
    "snippet": "Pop-up blocker enabled, print preview disabled, or printer offline. Download PDF where available and print from your PDF viewer."
  },
  {
    "id": "ts-14",
    "title": "Unable to download export file",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-14",
    "keywords": "Reports / Exports error issue fix",
    "snippet": "Browser download block, expired session, or missing export permission. Refresh, re-authenticate if needed, and retry the export."
  },
  {
    "id": "ts-15",
    "title": "Session expired message",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-15",
    "keywords": "Authentication error issue fix",
    "snippet": "Idle timeout or logout in another tab/window. Sign in again on /nidhi/login and verify whether your draft saved before continuing."
  },
  {
    "id": "ts-16",
    "title": "Statutory conflict warning in Closure Policy",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-16",
    "keywords": "Phase 3 / Compliance error issue fix",
    "snippet": "Proposed lock-in (< 3m), 0% interest window (< 6m), penalty (< 2%), overlapping slab, or rate exceeds Rule 13(6) / Rule 13(5) defaults. Either adjust values back inside statutory bounds OR click \"Initiate Statutory Override\" to follow the controlled override workflow."
  },
  {
    "id": "ts-17",
    "title": "NIDHI_SETTLEMENT_BLOCKED_NON_COMPLIANT_OVERRIDE",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-17",
    "keywords": "Statutory Overrides / Closure error issue fix",
    "snippet": "Referenced override is a COMPANY_EXCEPTION without legal exemption, unverified, expired, or revoked. Use the standard statutory rule or obtain a verified statutory exemption/amendment override with full approvals."
  },
  {
    "id": "ts-18",
    "title": "NIDHI_GOVERNANCE_PERMISSION_DENIED",
    "category": "Troubleshooting",
    "url": "troubleshooting/index.html#ts-18",
    "keywords": "RBAC / Governance error issue fix",
    "snippet": "Active user lacks the required granular permission (e.g., System Admin attempting to approve/activate an override, or CA attempting activation). Hand off the action to the properly designated Maker, CA/CS/Legal Reviewer, Authorized Management, or independent Checker."
  },
  {
    "id": "faq",
    "title": "Frequently Asked Questions (FAQ)",
    "category": "Help",
    "url": "faq/index.html",
    "keywords": "Getting Started Administration Member Management Deposits Loans Collections Cash Management Accounting Approvals Reports Troubleshooting Policy Governance",
    "snippet": "Which browser should I use for NidhiCore? Does NidhiCore support multiple languages? What does \"DEMO / NOT FOR FINANCIAL USE\" mean? Why must Phase 1 setup be completed before Phase 4 products? Can I edit an already approved legal entity or policy snapshot? Can a member be admitted without KYC documents? How can a member view their own balance? Can a Fixed Deposit be closed before 3 months? What happens if an RD insta"
  },
  {
    "id": "glossary",
    "title": "Business & Financial Glossary (A–Z)",
    "category": "Reference",
    "url": "glossary/index.html",
    "keywords": "Accrual Audit Trail Authorized Management Balance Sheet Branch Scope Chart of Accounts (COA) Checker Collateral Day-Count Convention Double-Entry Accounting EMI (Equated Monthly Instalment) External Professional Evidence Fixed Deposit (FD) Foreclosure General Ledger (GL) Idempotency Interest-Only Schedule KYC (Know Your Customer) LTV (Loan-to-Value) Maker Maker-Checker Maturity Net Owned Funds (NOF) Nominee Non-Compliant Deviation NPA (Non-Performing Asset) Operational Policy (Category C) Premature Closure Reconciliation Recurring Deposit (RD) Reversal Rule 13(6) Rule 14 Reserve Sandbox Mode Share Certificate Statutory Override Subledger Trial Balance Unencumbered Term Deposit",
    "snippet": "Accrual: Recording interest earned or owed over time before cash is actually paid out or received. | Audit Trail: A permanent, chronological, read-only record showing who created, modified, approved, or reversed every entry and when. | Authorized Management: Delegated company authority (MD / Board representative) authorized to configure operational limits and approve the company-authority stage of statutory overrides"
  },
  {
    "id": "training",
    "title": "Training & Practice Centre (Learning Paths & Quiz)",
    "category": "Training",
    "url": "training/index.html",
    "keywords": "quiz training learning path certificate bookmarks progress",
    "snippet": "5 role-based learning paths, practice exercises, bookmarks, and graded 8-question quiz."
  },
  {
    "id": "release-notes",
    "title": "Release Notes, Limitations & Maintenance",
    "category": "Release Notes",
    "url": "release-notes/index.html",
    "keywords": "changelog version limitations update offline",
    "snippet": "Version metadata, disclosed limitations, changelog, and documentation maintenance map."
  },
  {
    "id": "lang-ta",
    "title": "நிதிகோர் பைனான்ஸ் — வாடிக்கையாளர் பயனர் கையேடு (தமிழ் சுருக்கம்)",
    "category": "Translations",
    "url": "translations/ta/index.html",
    "keywords": "ta தமிழ் (Tamil) tamil hindi translation",
    "snippet": "நிதிகோர் பைனான்ஸ் (NidhiCore Finance) என்பது நிதி நிறுவனங்கள் (Nidhi Companies) உறுப்பினர் சேர்க்கை, பங்கு மூலதனம், சேமிப்பு, நிரந்தர வைப்பு (FD), தொடர் வைப்பு (RD), பாதுகாப்பான கடன்கள், வசூல்கள், காசாளர் நடவடிக்கைகள் மற்றும் கணக்கியலை ஒரே இடத்தில் பாதுகாப்பாக நிர்வகிக்க உதவும் மென்பொருள் ஆகும்."
  },
  {
    "id": "lang-hi",
    "title": "निधिकोर फाइनेंस — ग्राहक उपयोगकर्ता मार्गदर्शिका (हिन्दी सारांश)",
    "category": "Translations",
    "url": "translations/hi/index.html",
    "keywords": "hi हिन्दी (Hindi) tamil hindi translation",
    "snippet": "निधिकोर फाइनेंस (NidhiCore Finance) निधि कंपनियों के लिए सदस्य प्रबंधन, शेयर पूँजी, बचत खाते, सावधि जमा (FD), आवर्ती जमा (RD), सुरक्षित ऋण, वसूली (Collections), कैशियर संचालन और दोहरी-प्रविष्टि लेखांकन को एक ही सुरक्षित मंच पर संचालित करने की प्रणाली है।"
  },
  {
    "id": "downloads",
    "title": "Printable Guides & PDF Downloads",
    "category": "Downloads",
    "url": "downloads/index.html",
    "keywords": "pdf print manual handbook checklist download",
    "snippet": "10 printable HTML manuals and matching A4 PDFs."
  },
  {
    "id": "screenshots",
    "title": "Annotated Screenshot Gallery (57 Screens)",
    "category": "Reference",
    "url": "screenshots/index.html",
    "keywords": "screenshots gallery images original annotated screens ui",
    "snippet": "Complete gallery of 64 original and annotated NidhiCore screenshots."
  }
];
