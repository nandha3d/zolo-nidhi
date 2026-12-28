# ZoloFund — Engineering Reference

**Status: NORMATIVE.** This document is binding on every change to this repository, whether made by a human or an agent.
Rules are numbered (`SCOPE-1`, `MONEY-4`, `CHIT-7`, …) so they can be cited in review: *"rejected, violates SCOPE-3"*.

**Last verified against the codebase:** 2026-08-12 (branch `merged-all-branches`).

---

## 0. How to use this document

| | |
|---|---|
| **Precedence** | This file > `AGENTS.md` > `docs/**` > `.planning/**`. Where they disagree, this file wins and the other is stale. |
| **Source of truth** | The *code* is the source of truth for behaviour. This file is the source of truth for **what the behaviour must be**. If code contradicts a rule here, the code is a bug — fix the code, or change this file first with a stated reason. |
| **Before writing code** | Read §1–§5 always. Read the relevant part of §10 for any change that touches money. |
| **Changing this file** | Allowed and expected. Amend it in the same commit as the change it describes. Never let it drift silently. |

### Rules about the rules

- **DOC-1** — A change that makes a rule here false MUST update this file in the same commit.
- **DOC-2** — A new invariant discovered during debugging MUST be written down here, not just fixed in code. A bug fixed twice is a rule that was never written.
- **DOC-3** — `.planning/codebase/*.md` are auto-generated, stale, and superseded by this file. Each carries a SUPERSEDED banner. They MUST NOT be used as guidance.
- **DOC-4** — `SYSTEM_SPECIFICATION.md`, `PRODUCT_OVERVIEW.md`, `MCOLLECT_SPEC.md`, `CHIT_MODULE.md` and `docs/**` are **product/feature specs**. They describe *what to build*. This file describes *how it must be built*. Do not treat a product spec as an architecture decision.
- **DOC-5** — §18 records known deviations from these rules that exist in the code today. A deviation listed there is a **debt item, not a licence** — do not copy the pattern into new code.

---

## 1. What the system is

ZoloFund is a **multi-tenant SaaS lending platform** for Indian micro-finance operators. One deployment, one MySQL database, many tenants.

A tenant runs the **Micro Lending** (`microlending`) module. All operational data (customers, loans, accounting ledgers, collections, and field agents) is scoped by `appType = 'microlending'` (see SCOPE-17).

| Module key | Label | Distinct machinery |
|---|---|---|
| `microlending` | Micro Lending | Daily/weekly field collection, routes, agent float |

Canonical list: `types/modules.ts` → `ALL_MODULES` (`['microlending']`). **This is the only place modules are enumerated.** (Note: `nidhi-care` branch removed `autofinance`, `chitfunds`, `goldloan`, `property`, and `productfinance` from the web/API surface while keeping `prisma/schema.prisma` intact.)

Surfaces: **Next.js web app** (staff + borrower portals), **Flutter mobile app** (`mobile/`, field agents + borrowers) talking to `/api/v1/*`, **cron endpoints** for scheduled work, and **webhooks** for payment gateways.

### NidhiCore Finance sandbox on `nidhi-care`

- **NIDHI-1** — `DEPLOYMENT_EDITION=NIDHI_CORE` selects a server-owned, local API sandbox. It requires a dedicated loopback MySQL database with exactly one active tenant matching the configured identity. Missing or inconsistent Nidhi configuration fails closed. The default deployment keeps its current behavior.
- **NIDHI-2** — The operational partition is `microlending`. Sandbox bearer tokens have a separate issuer. Staff must belong to the bound tenant, retain their role and module grant, and resolve an active, authorized branch. Sandbox scope has no tenant-wide branch selection. REQ-1 and SCOPE-1 through SCOPE-17 still apply.
- **NIDHI-3** — The sandbox exposes scoped customer and loan reads and session endpoints for mobile staff and the dedicated Auth.js credentials workspace. The browser session contains no API bearer. Server-side workspace calls use the bound loopback origin. Business writes, legacy loan funding, cron, webhook and payment routes stay disabled. An allowlisted operations preview may use POST to carry input. A preview or policy review result cannot grant execution. Gate A evidence and pending approvals are recorded in `docs/NidhiCore_V2/evidence/GATE_A.md`.
- **NIDHI-4** — The offline sandbox policy store accepts proposals and approvals only from separate deployment-appointed identities with active branch and module access. Entity-wide policy approvals serialize on the tenant row. Version, approval and decision rows are append-only in MySQL. A decision reference is bound to its input and branch and always returns the first recorded outcome. Policy evidence uses hashes and sources. Store signed documents outside the repository.
- **NIDHI-4A** — Lending terms are unique per tenant, application, policy version and collateral class. Check statutory bounds before returning a duplicate conflict. A second proposal cannot replace the approved row. Phase 3 must flag unresolved deposit limits when the external rate cap or source is missing or its validity window excludes the business date.
- **NIDHI-5** — The sandbox policy review workspace reuses NIDHI-4. It opens only for the appointed maker or checker with a valid scoped staff session. An approval requires the appointed checker, a same-origin JSON request, and an independently recorded evidence hash. This approval records synthetic governance evidence without enabling financial execution.
- **NIDHI-6** — Offline ledger fixtures reuse the existing journal, cash book, account balance, period, approval, and bank match models. The dedicated sandbox, premium plan, appointed identities, fresh branch-scoped synthetic decision, and configured matrix hash are required. The tenant lock serializes financial events and period controls. A caller-owned transaction commits the immutable event, scoped journal, cash or bank evidence, and outbox together. Reversals append a compensating event. The shared legacy accounting paths retain their existing behavior.
- **NIDHI-7** — Nidhi posting keys use an explicitly configured matrix with no fallback to legacy default account codes. Use India calendar dates and Prisma Decimal end to end. Every bank movement requires a scoped statement match for its direction, reference, date and exact amount. The daily reconciliation hold is scoped to the branch and business date. Closing an entity period requires independent approval and current, clear reports for every posted branch date. The ledger rejects production-mode execution and has no financial API, cron or provider entry point.
- **NIDHI-8** — The maker records the normalized posting intent, including scope, source, date, matrix and allocation, or the original event for a reversal. The checker revalidates both identities and the intent in the posting transaction. The journal records maker and checker separately. An outbox lease prevents simultaneous claims before expiry. Delivery can repeat after expiry or an ambiguous acknowledgement, so the receiver deduplicates by financial event ID.
- **NIDHI-9** — Daily reconciliation requires independent movements for affected interest, matured, unclaimed, and withholding payables. Period closure requires reports using these checks. The checker revalidates the maker's current branch and module grant before executing a pending close or reopen request. Future product writes use the common ledger and immutable intent in their caller-owned transaction, with scoped source validation and idempotent replay.
- **NIDHI-9A** — Count a cash book entry once per event and cash account. A V2 bank receipt has one matched bank line for the sum of its allocations, followed by one line per component. Its scoped reversal retains line order and swaps debit and credit. An invalid prior reconciliation report blocks reconciliation and period closure without overwriting the report.
- **NIDHI-10** — Membership extends the existing CIF and requires independent KYC and policy approval. A share subscription uses matched bank evidence and credits pending allotment. Approved allotment transfers that balance to equity and records the certificate range and immutable share register in the same transaction. Member and share writes run only in the offline sandbox. The staff register exposes scoped, minimal fields to appointed reviewers.
- **NIDHI-10A** — Guided membership binds each KYC review to an immutable submitted revision, scoped evidence slots and an independent Checker. A returned case has a successor revision. Enabled tenants require current evidence-backed KYC for guided admission and applicable new business. Existing obligations retain their command-specific servicing rules. Approval commits the linked workflow and canonical membership without posting funds.
- **NIDHI-11** — Deposit schemes have immutable, effective-dated terms and an independently approved entity ceiling. The authoritative calculation uses decimal amounts, a signed rate table and an explicit India-calendar and rounding convention. Undefined tax, closure and other settlement rules supply no default result. Sandbox approval grants no production authority.
- **NIDHI-12** — A deposit application binds the saved quote, member and share eligibility, nominee revision and disclosure evidence. Approval records no balance. Receipt posting rechecks eligibility, matches the funding evidence and tests company-wide liability capacity under the entity lock. The shared ledger owns the journal. The account contribution and posted balance derive from the same transaction.
- **NIDHI-13** — RD installments are scheduled savings contributions. Receipt allocation uses the account's approved calendar and late, early and partial rules. The immutable posting reference binds the allocation. A reversal restores the projected due without modifying either source. A receipt or reversal that changes the eligible principal of an already posted accrual requires a compensating accrual correction first. Compose the contribution service with collection and teller updates in one caller-owned transaction.
- **NIDHI-14** — The sandbox maturity forecast is an appointed-reviewer read of currently active deposit contracts. Derive principal and posted gross accrual from scoped contributions and ledger events effective on the requested India business date. Apply reversals by their business date. Verify the stored contract quote and use its approved terms to project gross interest on recorded funding through contractual maturity. Show scheduled payout date and posted accrual separately. The forecast grants no settlement or bank authority. It does not supply paid interest, tax, lien status or payable balances.
- **NIDHI-15** — Compensating accrual corrections (`lib/nidhi/deposits/accrualCorrections.ts`) lock the deposit account row, verify an open ledger period, block paid-interest adjustments without signed policy, and atomically post child receipt/reversal + net delta (`interest_accrued` or `interest_accrual_reduction`) + immutable `NidhiDepositAccrualCorrection` and `NidhiDepositAccrualRevision` rows without mutating or deleting prior accrual history.
- **NIDHI-16** — Settlement and renewal use the approved product version, exact elapsed-term controls, current governance, and scoped effective journal evidence. They take the entity lock, member and deposit locks, and open accounting period in that order. A unique active reservation excludes liens and competing settlements. Maturity payout requires the outstanding liability and its reservation, and a retry must match the original bank evidence and decision. Missing verified claimant, tax, and excess-interest rules hold the settlement for review. Premature closure defaults to `STATUTORY_RULE_13_6` (lock-in ≥ 3m, zero interest < 6m, penalty ≥ 2%); schemes may opt into `CLIENT_CUSTOM_SLAB` to apply exact non-overlapping net annual elapsed-slab rates (no double penalty subtraction) with readiness advisory requiring CS confirmation of Rule 13(6) applicability. Deposit policy revision overlap checks apply across all `policyVersionId`s within the tenant/appType scope.
- **NIDHI-17** — Periodic payouts use effective-dated withholding policy, entity-wide member/PAN aggregation within one accounting year, verified beneficiary snapshots, and posted accrual. Each obligation has one active attempt. An unknown bank result retains that attempt. A persistently recorded, independently approved failure permits a new approved batch for the same obligation. Bank returns use a compensating posting.
- **NIDHI-18** — Bank export remains a synthetic SHA-256 artifact. A split settlement binds exact attempts and their amounts to independent approval, consumes one scoped bank line, and writes one ledger event and all attempt allocations atomically. The split return reverses the linked amounts together. The Tally export uses the same scoped posted journals for its XML, manifest, and accounting totals.
- **NIDHI-19** — Certificate replay binds scope, allotment, serial, template, and superseding identity. Share transfers check approved minimum holdings and scoped obligations. An independent immutable exit decision binds the member and request, and the transition checks legal-entity obligations. Dividend declaration binds the effective record-date shareholdings, approved synthetic inputs, and per-member entitlement snapshot to distinct maker and checker identities and one ledger event.
- **NIDHI-20** — A sandbox dividend payment uses one obligation per immutable member entitlement in the declaring branch. An appointed checker approves the draft hash, which binds the verified CIF and the documented withholding amount. Exact bank evidence and a separate posting decision consume the obligation and debit dividend payable. A verified bank return compensates the posting and restores the outstanding amount. Cross-branch settlement requires an approved interbranch posting design.
- **NIDHI-21** — A verified original depositor can claim a sandbox unclaimed maturity through a scoped decision that binds the claimant, documentary evidence, settlement, date, amount and bank line. The checker verifies the effective unclaimed liability and reservation before paying and closing in one transaction. Deceased or disputed claims require an approved claimant workflow.
- **NIDHI-22** — Scoped financial maker, checker, and teller authority (`lib/nidhi/authority.ts`) may be granted or temporarily delegated by a Superadmin per branch (or tenant-wide `*`) and revoked via `nidhi_authority_grants` (`AppSetting` + `AuditLog`), alongside `NIDHI_POLICY_MAKER_ID`/`NIDHI_POLICY_CHECKER_ID` env appointments. Separation of duties fails closed if any user holds both `maker` and `checker`. Password recovery (`lib/nidhi/authRecovery.ts`) locks, verifies, and consumes the single-use token inside one transaction with `revokeAllSessionsForUser` and `nidhi_session_revoked_at:<userId>` JWT invalidation; `sandboxCode` responses require the engineering sandbox profile, `NIDHI_SANDBOX_RETURN_RECOVERY_CODE=1`, and either `NODE_ENV === 'test'` or `NIDHI_ISOLATED_TEST_MODE === '1'`.
- **NIDHI-23** — Cheque return reversal (`lib/nidhi/teller.ts`) and collection receipt reversal (`lib/nidhi/collections.ts`) require exact persisted `nidhi_loan_repayment_allocated` evidence and never fall back to LIFO estimation. Missing original allocation evidence creates an idempotent `cheque_return_reconciliation_exception` `ApprovalRequest` without mutating the ledger, instalments, or loan balances.
- **NIDHI-24** — The local customer workspace access contract requires the loopback Nidhi edition, a development or test runtime, `NIDHI_CUSTOMER_WORKSPACE=local_demo`, and the tenant's default-off `nidhi_customer_workspace_enabled` flag. Each request revalidates the Auth.js staff session, tenant, microlending module and one authorized branch. An active sandbox subscription permits the read-only context endpoint. Staff status and scoped financial authority are separate. This endpoint does not authorize financial execution or hosted UAT.
- **NIDHI-25** — The local customer demo has its own public HTTP allowlist. It serves the customer dashboard and context plus the shared login and recovery surface. Workbench routes, command APIs and test-only recovery code responses remain on the engineering sandbox profile. The dashboard reads only the authorized branch and exposes read-only operational summaries (including pending/draft queue counts) to scoped financial reviewers and `superadmin` (read-only oversight; never widening write/approval execution under `NIDHI-22`). Branch, locale and theme controls do not select the deployment edition.
- **NIDHI-26** — The central Developer customer registry is enabled only for the platform tenant named by `NIDHI_CONTROL_PLANE_TENANT_ID` on the ZoloFund edition. Reads and commands require an active Developer and a non-monitoring password session that proved the authenticator factor. Requests and audits are stored within the control-plane tenant. Local plan validation does not create a subscription, deployment, account, financial authority or customer data. Hosted UAT stays in draft until domain/TLS evidence and an authorized infrastructure adapter exist.
- **NIDHI-27** — The operator demo bootstrap accepts a validated synthetic request and two separate, disposable loopback MySQL schemas. The target name is bound to the customer slug and the target schema must match the current Prisma datamodel. The registry reserves one target reference before any target write. One target transaction initializes the company, first branch, local subscription, synthetic chart and open period, then binds the target to the exact request. A retry may finish the registry update after that transaction without rebuilding the target. Administrator invitation and financial authorization are separate gates.
- **NIDHI-28** — A customer maker's policy evidence submission and the independent checker attestation are immutable, scoped to the branch and policy version, and separate from the canonical financial decision. The customer maker records that decision against the same resolved intent and unexpired evidence. Recheck current authority and canonical eligibility before execution. Generic review queue acknowledgments never authorize financial posting.
- **NIDHI-29** — Customer report exports require a scoped financial reviewer. Entity exports additionally require an explicitly appointed checker or active entity-wide checker grant and a Superadmin role. Label current registers accordingly and reject earlier dates when their history is unavailable. Historical posted principal uses effective-dated, scoped funding and repayment events and applies reversals as of their own business dates.
- **NIDHI-30** — The local customer workspace stages synthetic bank statement lines with a scoped content digest. A separate checker revalidates the maker's authority and the persisted digest before releasing staged lines for exact matching. Statement approval creates no journal. The approved financial transaction consumes its matching line in the ledger transaction.
- **NIDHI-31** — Teller day-close decisions bind the normalized denomination breakdown. Equivalent zero counts and order have no effect. Variance approval checks the breakdown recorded at review. Exact replays must use the same decision and counts.
- **NIDHI-28** — Recovery mail uses private delivery. Delivery audit retains state and routing metadata only. Message content and SMTP responses are excluded from logs, and an unconfigured provider records a failed delivery instead of using the development mail fallback. The public recovery confirmation stays neutral.
- **NIDHI-32** — The hosted client demo runtime (`NIDHI_CUSTOMER_WORKSPACE=hosted_demo`) extends `NIDHI_CORE` (`sandbox`, `productionExecutionDisabled: true`) via `getNidhiHostedProfile()` (`lib/nidhi/edition.ts`). It permits `NODE_ENV=production` only with an exact `https:` `NIDHI_HOSTED_ORIGIN` matching `NIDHI_ORIGIN`, an explicit `NIDHI_HOSTED_DB_HOST_ALLOWLIST`, a `nidhi_sandbox_*` MySQL schema, and `NIDHI_DEMO_MODE` (`read_only` | `interactive`). Engineering workbench routes remain disabled; `/api/health` requires loopback or `x-nidhi-health-token`. `nidhi_demo_viewer` assignments (`nidhi_demo_viewer_users`) and `read_only` mode enforce server-side mutation denial (`NIDHI_DEMO_READ_ONLY`) across all `/api/nidhi/customer/*` POST handlers, access windows expire via `nidhi_demo_access_expiry:<userId>`, CSV/receipt artifacts carry demo watermarks, and `lib/nidhi/demoEgressSink.ts` suppresses outbound notifications/emails in hosted sandbox mode.
- **NIDHI-33** — Member portal authentication requires an operator-issued random access code bound to an approved member in the configured tenant and module. The server stores a digest and expiry, applies durable IP and member throttling, and revalidates the credential revision, member status and logout revocation on every session read. Hosted sessions use HTTPS Secure cookies. Hosted read-only mode allows authentication and denies member service, grievance and payment commands.
- **NIDHI-34** — Simulated member loan payments require an explicit default-off tenant channel flag and an interactive sandbox. The payment request binds the tenant, module, branch, member, owned loan, exact amount and unique reference. The canonical staff digital collection transaction validates that binding, an approved decision and independent matched bank evidence before creating its journal and receipt. The portal derives settlement and reversal from this receipt. Historical portal confirmations with no canonical receipt cannot evidence settlement.
- **NIDHI-35** — A scoped scheduled job records completed results only after the corresponding domain service runs. Accruals with missing decisions remain pending and per-account processing failures remain retryable. NPA jobs derive days past due from current instalment evidence and accept only the current India business date. Operator-entered backup drill details remain unverified; executed local restore evidence requires independent ledger and trigger comparison and measured recovery times.
- **NIDHI-36** — Staff handover reassigns pending work to an active maker with access to the selected branch. It preserves the original requester, payload hash and reviewer history. The subject controls review-request branch scope, and an accounting task keeps its own branch. Handover writes the assignment and audit together. Neither the original requester nor the assignee can acknowledge the assigned review as checker.
- **NIDHI-37** — Customer-portal nominee proposals require a file. The server validates the media signature and size, derives the revision digest, and stores encrypted evidence with the revision and its audit in the same transaction. Authorized makers and checkers may retrieve evidence for the scoped revision. Retrieval checks integrity and writes an audit. Existing digest-only history retains its original evidence reference.
- **NIDHI-38** — Member account activity CSVs are opt-in per tenant. The server uses the active member session to scope loan collections, deposit contributions and savings activity to the member and their own account. Private demo downloads carry the demo watermark and preserve recorded activity status.
- **NIDHI-39** — A portal payment reversal requires a single loan item, a separate maker-checker decision and one unconsumed bank debit. The debit must match the original collection bank account, exact reference, amount and business date. The same transaction restores the recorded allocations, posts the original journal's inverse, links the bank debit and marks the receipt reversed. The portal reads this recorded status under NIDHI-34.
- **NIDHI-40** — All Nidhi encrypted evidence uploads apply file format, size and active content checks before persistence. An explicitly configured private ClamAV daemon must return a definitive clean result. A required scanner that is absent, unavailable or inconclusive blocks persistence. Configure the required scanner before accepting real customer documents.

---

## 2. Stack

| Layer | Choice | Version | Notes |
|---|---|---|---|
| Framework | Next.js App Router | **16.3.0** | Not the Next.js you remember — see NEXT-1 |
| UI | React | 19.2.4 | Server Components by default |
| Language | TypeScript | 5.x | `tsc --noEmit` must be clean; build fails on type errors |
| ORM | Prisma Client | 5.22 | 113 models, `prisma/schema.prisma` |
| Database | MySQL | 8.x | Single shared DB, row-level tenant isolation |
| Web auth | NextAuth / Auth.js | 5.0.0-beta.32 | JWT strategy, credentials + Google |
| Mobile auth | `jose` HS256 JWT | — | Separate token family, see §6 |
| Validation | Zod | 4.x | |
| PDF / Excel | `@react-pdf/renderer`, `exceljs` | | Receipts, statements, report exports |
| Mobile | Flutter | — | `mobile/` |

- **NEXT-1** — This Next.js version has breaking changes from what any model was trained on. Before writing framework-level code (routing, caching, `middleware`/`proxy`, server actions, `params`/`searchParams` shapes, metadata), **read the relevant guide under `node_modules/next/dist/docs/`**. Do not write from memory.
- **NEXT-2** — The middleware entry point in this repo is **`proxy.ts` at the repo root**, exporting `proxy()` and `config.matcher`. There is no `middleware.ts`. Do not create one.
- **DEP-1** — No new runtime dependency without a stated reason in the PR description. This app runs on shared/low-resource hosting; bundle and memory cost is real.

---

## 3. Repository map

```
app/                      Next.js App Router
  (dashboard)/            Staff app — module-prefixed routes: /[module]/loans, /[module]/collection …
  (marketing)/            Public marketing pages (anonymous)
  admin/                  Developer/superadmin panel
  borrower/               Borrower self-service portal
  portal/                 Module + branch selector
  api/                    Session-authenticated web routes + infrastructure (§8)
  api/v1/                 JWT-authenticated API — mobile + the growth path
  api/cron/               Scheduled jobs (bearer-secret authenticated)
  api/webhooks/           Inbound gateway callbacks
lib/                      All business logic. Route handlers orchestrate; lib decides.
  accounting/             Double-entry GL, postings, exports (Tally/GST)
  autofinance/            HP schedule, allocation, ledger, origination terms
  chits/                  Chit groups, auctions, bidding, settlement, payouts
  gold/                   Valuation, ornaments, LTV, pledge interest, servicing
  npa/                    NPA classification, provisioning, upgrade
  reports/builders/       One file per report — ~80 report builders
  notify/                 Channel fan-out: email, sms, whatsapp, push
  api/                    v1 envelope, v1 auth, pagination, dual auth
components/               Shared React components
prisma/                   schema.prisma, migrations, seeds
tests/                    tsx + node:assert scripts (see §14)
mobile/                   Flutter app
proxy.ts                  Middleware: tenant headers, auth gate, role redirects, CORS
types/modules.ts          Module registry — single source of truth
```

- **STRUCT-1** — Business logic lives in `lib/`. A route handler or server action MUST be thin: authenticate → validate → call `lib` → shape response. If a route handler contains a formula, it belongs in `lib`.
- **STRUCT-2** — `lib/` modules MUST be usable from **both** the session-authenticated web path and the JWT-authenticated mobile path. That means: no `next/headers`, no `auth()`, no NextAuth imports inside a shared calculation module. Pass context in as arguments. (`lib/roles.ts`, `lib/branchScope.ts`, `lib/loanCalculator.ts`, `lib/chits/calculations.ts` are the reference examples — read their file headers.)
- **STRUCT-3** — Where the web action and the mobile route both perform a business operation, the operation lives in ONE shared `lib` function taking `tx` as its first argument. `placeChitBid`, `finalizeAuctionInTx`, `rescheduleAuctionInTx`, `collectChitSubscriptionPayment` are the pattern. Never fork the logic per surface.
- **STRUCT-4** — Test files live in `tests/`. `lib/foreclosure.test.ts` is a legacy exception; do not add more.

---

## 4. Request lifecycle

```
Browser / Flutter
      │
      ▼
proxy.ts  ──  /api/v1/*  → CORS (allowlist, never '*') + tenant headers, no auth here
          │
          ├─  public path?  → pass through with tenant headers
          ├─  no session?   → redirect /login?callbackUrl=…
          └─  role redirect (getRoleRedirectTarget) → or continue
      │  injects: x-zolofund-tenant-slug, x-zolofund-path,
      │           x-zolofund-active-branch, x-zolofund-host
      ▼
Route handler / Server Component / Server Action
      │  resolves context (§5): tenantId, appType, branchId, role
      ▼
lib/*  — business logic, pure where possible
      ▼
Prisma  — with the middleware guards in lib/db.ts
      ▼
MySQL
```

- **REQ-1** — `proxy.ts` performs **routing and coarse gating only**. It is never the authorization boundary. Every route handler, server action and page MUST re-authorize independently. A hand-crafted request that bypasses the browser must fail on its own merits.
- **REQ-2** — The `x-zolofund-*` headers are set by `proxy.ts` and consumed by `lib/tenant.ts` / `lib/branch.ts`. Never trust a `x-zolofund-*` header arriving from outside; never set one client-side.
- **REQ-3** — `/api/v1/*` skips the proxy's session gate by design — those routes carry their own bearer token. Adding a v1 route without `requireMobileContext()` publishes it to the internet unauthenticated.

---

## 5. The four scoping axes — the core invariant

**Every** read and write is scoped along four axes. Getting any one wrong is a data leak between paying customers.

| Axis | Column | Resolver (web) | Resolver (mobile) |
|---|---|---|---|
| **Tenant** | `tenantId` | `getCurrentTenantId()` — `lib/tenant.ts` | `ctx.tenantId` from JWT claims |
| **Module** | `appType` | `getUserAppType()` — `lib/tenant.ts` | `ctx.appType` (JWT, overridable by `X-App-Type` only for privileged roles) |
| **Branch** | `branchId` | `getActiveBranchId()` — `lib/branch.ts` | `ctx.branchId` from JWT claims |
| **Role** | — | session `role` + `isPrimaryAdmin` | JWT `role` |

### Rules

- **SCOPE-1** — Every query against a tenant-owned model MUST filter by `tenantId`. No exceptions. Not "the id is a cuid so it's unguessable" — filter by `tenantId`.
- **SCOPE-2** — Every query against a model in `SCOPED_MODELS` (`lib/scope.ts`) MUST also filter by `appType`, either directly or through a relation that is itself `appType`-filtered. A dev-only Prisma middleware in `lib/db.ts` warns when a list/aggregate on a **money-bearing** scoped model omits it. **A `[scope]` warning in dev output is a bug to fix, not noise to ignore.**
- **SCOPE-3** — Branch scoping is exactly `branchScopeWhere(branchId)` → `{ branchId }`, or `{}` when no branch is active. **A record belongs to exactly one branch: its own `branchId`.** Never widen this. Read the file header of `lib/branchScope.ts` before touching it — the previously-shipped "reach" variant (`branchId: null` OR the filer's branch) leaked records across branches in two distinct ways and was removed deliberately.
- **SCOPE-4** — Unbranched records (`branchId: null`) are visible to superadmins/developers only. An unbranched **admin** is the same defect on the user row: it never resolves to "All Branches" (`resolveUnbranchedAdminBranch`), and an admin is never saved without a branch. That is the safe failure direction. Orphans are a **data** problem, repaired by backfill scripts (`scripts/backfill-customer-route-agent.js`, then `scripts/backfill-loan-branch.js`) — never by widening a `where` clause.
- **SCOPE-5** — Agents scope by **customer linkage**, not by branch (`buildAgentCustomerAccessWhere` in `lib/loanPolicy.ts`, route assignments via `getAgentRouteIds` in `lib/access.ts`). Pinning an agent to a branch falsely hides their own customers' loans.
- **SCOPE-6** — Resolve `branchId` with `getActiveBranchId()`, never from `session.user.branchId`. The session copy goes stale when a user is moved and it ignores the superadmin branch switcher entirely. Only an explicit `'all'` selection resolves to `null` ("All Branches"): a stale, deactivated or unknown branch selection (web cookie or `X-Branch-Id`) falls back to the default/home branch, never to `null`. Failing to `null` silently turned a single-branch Settings → Data wipe into a wipe of every branch.
- **SCOPE-7** — A record is stamped with the branch of its **subject**, never its author. Resolve it with `resolveWriteBranchId(ctx, subjectBranchId)` (`lib/api/v1-auth.ts`), which tries, in order: the subject's branch (a loan's customer, a customer's route) → the caller's **active** branch → the caller's home branch → the tenant's only branch. Taking the author's branch first is what put one branch's loans in another branch admin's list: a superadmin sits on one branch and files for all of them, and since reads match the record's own branch (SCOPE-3), the branch that owned the customer lost the record entirely.
- **SCOPE-8** — Spell module scope as `{ tenantId, appType }` directly in the where-clause. There is deliberately no wrapper helper — one existed (`appScope()`) and reached zero call sites, because the plain spelling is already the shortest and most greppable. Enforcement lives in the tripwire, not in a helper.
- **SCOPE-9** — A tenant-wide sweep (cron, platform reporting) that intentionally omits `appType` MUST carry a comment saying so. Otherwise a reviewer cannot tell a deliberate sweep from the leak bug.
- **SCOPE-10** — Notification *reach* may be wider than record *visibility* (see NOTIF-4), and that asymmetry is intentional. Never justify widening a data `where` clause by pointing at notification fan-out.
- **SCOPE-11** — **Master data** may be branch-owned or published tenant-wide; use `branchOrSharedWhere(branchId)` → `{ OR: [{ branchId }, { branchId: null }] }`. `LoanPackage` is the only model on it today: a null branch means "every branch sees this product", and anything created from a branch is stamped with it. This is the sole sanctioned exception to SCOPE-4 and it applies to **catalogue rows only** — for a customer, loan, route or ledger row an unbranched record is still a defect to repair, never a feature. Split a tenant's catalogue per branch with `scripts/backfill-package-branch.js`.
- **SCOPE-12** — Anything a branch *works* is branch-scoped, not just the four headline lists. That includes the vehicle registry, the KYC review queue, the Auto Finance pending-task queues, finance partners, the agent-performance report, the routes and staff pickers in Settings, and the agent list served to mobile (`/api/v1/agents`). Each of these shipped tenant-wide once; a page that lists rows without a branch filter is the bug, and the reviewer's question is always "which branch's work is this?"
- **SCOPE-13** — Every branch-bearing row is stamped at **write** time, including staff and ledger rows. `POST /api/v1/agents` stamps `resolveWriteBranchId(ctx)`, and `applyAgent` in `lib/wallet.ts` stamps the agent's own branch on the ledger row. An unbranched agent is tenant-wide everywhere else in the app, and an unbranched wallet movement is invisible to the branch-filtered wallet view — so leaving either null silently breaks isolation in opposite directions. Repair legacy ledger rows with `scripts/backfill-wallet-branch.js`.
- **SCOPE-15** — Branch scoping has **NO role exemption**. `superadmin` and `developer` are not exempt: the active branch is already resolved before any scoping helper runs (`getActiveBranchId()` on web, `resolveScopeBranchId()` for v1), and it is `null` for "All Branches". "Sees every branch" is expressed by SELECTING All Branches, never by ignoring the selection. Any `role === 'superadmin' ? null : branchId` shape is the bug — it makes the branch switcher inert for the one role that has one. This shipped in 8 places at once (`scopedBranchWhere` in `lib/api/v1-auth.ts`, the wallet page, `buildLoanDetailWhere`, self-pay web + v1, the v1 approvals route, and chit actions); because 63 v1 routes share `scopedBranchWhere` and the dashboard reaches them through `serverFetch`, the leak was identical on web and mobile. `tests/branchScoping.test.ts` asserts every role gets the same where-clause.
- **SCOPE-16** — Every **picker, modal and detail page** is branch work too, not just lists. The customer/loan pickers on the new-vehicle form, the chit member picker, the staff picker in the vehicle seize modal, and the vehicle detail page each shipped tenant-wide, letting one branch attach a vehicle to another branch's loan or enrol another branch's customers into a chit. If a control offers rows to choose from, ask "which branch's rows?" — the answer is never "all of them" unless a branch is not selected.
- **SCOPE-14** — Moving a book of business between branches is a **data** operation, never a visibility one: re-stamp the rows with `scripts/backfill-branch-merge.js`, which moves operational rows (routes, customers, notifications, collection sheets) and re-derives `Loan.branchId` from the customer. It deliberately does **not** move `BranchCashAccount`, `WalletTransaction` or `AccountEntry` — a branch's cash pool is physical cash in a physical office, and merging two pools is a money decision taken through the wallet (MONEY-16..18), not a side effect of a data repair.
- **SCOPE-17** — **Strict module isolation: Customers, Loans, Accounting, Collections, and Agents MUST NOT be shared across modules.** Each vertical (`microlending`, `autofinance`, `chitfunds`, `goldloan`, `property`, `productfinance`) maintains completely separate operational, financial, and personnel silos under the same tenant:
  - **SCOPE-17.1 (Customers)** — A customer belongs strictly to one module (`appType`). A customer registered in one vertical does not exist in, cannot be loaned to, cannot be picked in, and cannot be enrolled in another. Uniqueness is checked per `(tenantId, appType, phone)`. Cross-module linking is rejected with `404 Not Found` or `400 Bad Request`.
  - **SCOPE-17.2 (Loans & Products)** — `Loan`, `LoanPackage`, `Instalment`, and `Penalty` records are strictly module-scoped (`appType`). A loan product created in Auto Finance cannot disburse in Micro Lending, and repayment schedules/dues are never aggregated or linked across modules.
  - **SCOPE-17.3 (Accounting & Money)** — Double-entry GL journals (`JournalEntry`), cash books (`AccountEntry`), branch office cash pools (`BranchCashAccount`), and wallet movements (`WalletTransaction`) carry `appType`. Physical float and accounting ledgers NEVER cross or consolidate between verticals.
  - **SCOPE-17.6 (Premium Accounting)** — Module-specific premium accounting reads and writes filter `appType` on journals, bank accounts, fiscal periods, vendors, bills, budgets, tax summaries, approvals, exports, and audit logs. A historical row with no reliable same-tenant module source keeps `appType: null` and is excluded from module views until reviewed. Do not infer its module from a shared chart-of-accounts code.
  - **SCOPE-17.4 (Collections)** — Daily collection sheets, collection runs (`CollectionRun`, `DailyCollection`), route beats, and `CollectionEntry` rows belong strictly to the active module. Doorstep micro-lending beats never include counter payments or dues from other verticals.
  - **SCOPE-17.5 (Agents & Field Staff)** — Field agents (`role: 'agent'`) are permanently pinned to their designated `appType` (rule AUTH-3) and cannot switch modules. Agent wallets (`AgentAccount`), float releases, and route assignments (`RouteAgent`) operate strictly within that module.
- **SCOPE-18** — `ApprovalRequest` has no `branchId`. Never spread `scopedBranchWhere()` into its `where` clause. The microlending mobile dashboard's approval feed follows the v1 approval queue: agents see only requests they filed; branch-scoped staff see ordinary requests through `requestedBy.branchId` and `loan_preclose` requests through the subject loan's branch via `precloseApprovalVisibility()`.

---

## 6. Identity & authentication

Three independent authentication families. Do not blur them.

### 6.1 Web session — NextAuth (`lib/auth.ts`)

- JWT session strategy, cookie `next-auth.session-token`, 30-day max age.
- Providers: credentials (username/phone + password, bcrypt) and Google.
- TOTP second factor when `user.totpSecret` is set (`otplib`).
- The `session` callback re-reads role/tenant/branch/module **from the database on every session read** — the JWT deliberately does not carry them. Keep it that way: it is what makes a role or branch change take effect immediately.
- `session.apiToken` carries a mobile-family token so server components can call `/api/v1/*` through `lib/api-client/server.ts`.

### 6.2 Mobile / API — `lib/api/v1-auth.ts`

- HS256 JWT, issuer `zolofund`, audience `mobile`, **1 hour** access token; opaque refresh token, 30 days, stored in `MobileRefreshToken` and **rotated on every use** (old token revoked).
- `issueMobileToken()` sets a unique `jti` (`randomUUID()`) per token so rapid logout → same-second re-login never shares a SHA-256 `revoked_jwt:<hash>` key.
- Claims: `userId`, `tenantId`, `branchId`, `role`, `appType`.
- Headers: `Authorization: Bearer <jwt>`, plus `X-Tenant-Slug`, `X-Branch-Id`, `X-App-Type`.
- Auth routes (`login`, `2fa`, `google`, `forgot-password`, `reset-password`, `register`) filter `deletedAt: null`, support `{ username } | { phone } | { email }`, surface `409 TENANT_REQUIRED` with `tenants[]` choices after password verification when multiple tenants match, and return `refreshToken` + `verticals` consistently (`2fa` and `google` included).
- Mobile client `AuthStorage` increments a monotonic `sessionEpoch` on `saveTokens`/`clear` and serializes `EncryptedSharedPreferences` writes; `DioClient` ignores `401` refreshes/logout callbacks from stale epochs or `/auth/*` routes so a prior session's late failure never wipes a fresh login.
- The Auto Finance login-window check runs **when a token is minted** (login, 2FA, Google, refresh), not per request — bounded by the 1h token life.

### 6.3 Cron — `lib/cronAuth.ts`

- `Authorization: Bearer $CRON_SECRET`, compared with `crypto.timingSafeEqual`.
- Optional `CRON_IP_ALLOWLIST`.

### Rules

- **AUTH-1** — Every route handler MUST start with a context helper and MUST return its `response` immediately if present:
  - `/api/v1/*` → `requireMobileContext(req)`
  - `/api/*` (session) → `requireApiContext([...roles])` from `lib/apiAuth.ts`
  - server actions → `withActionAuth([...roles], fn)` from `lib/serverActionAuth.ts`
  - `/api/cron/*` → `authorizeCron(req)`
- **AUTH-2** — Never hand-roll session parsing, `getToken()` calls, or bearer parsing in a route. If a helper does not fit, extend the helper.
- **AUTH-3** — `X-App-Type` may switch the active module **only** for `superadmin`, `developer`, `admin`. Everyone else is pinned to their JWT `appType`. This is enforced in `requireMobileContext`; do not re-implement it.
- **AUTH-4** — Secrets are read from env at call time (`MOBILE_JWT_SECRET` → `NEXTAUTH_SECRET` → `AUTH_SECRET`). Never hardcode, never log, never return a secret in a response body.
- **AUTH-5** — Login and other abuse-prone endpoints MUST go through `checkRateLimit()` (`lib/rateLimit.ts`, MySQL-backed) with the `loginIpKey` / `loginUserKey` / `routeKey` helpers.

---

## 7. Authorization

### 7.1 Role hierarchy — `lib/roles.ts`

```
agent (10)  <  admin (20)  <  primary admin (30)  <  superadmin (40)  <  developer (50)
```

- **"Primary admin" is not a role string.** It is `role: 'admin'` + `isPrimaryAdmin: true`. This was chosen so that ~250 existing `role === 'admin'` guards keep admitting primary admins.
- **ROLE-1** — Compare privilege with `roleRank()`, `canManageUser()`, `canManageAdmins()`, `isPrimaryAdmin()`. Never invent a new rank table or a new role string.
- **ROLE-2** — `canManageUser()` requires **strictly greater** rank. Peers can never edit each other. Do not relax this to `>=`.
- **ROLE-3** — Adding a role means editing `lib/roles.ts` and auditing every `role ===` comparison. Prefer a capability flag on `User` (as with `bypassLoanApproval`, `autoReleaseFloat`) over a new role.
- **ROLE-6** — **Developer credentials isolation in user management**: Developer accounts (`role: 'developer'`) represent platform-level administration above the tenant boundary. They MUST NEVER be shown, listed, returned, or manageable by `superadmin`, `admin`, or `agent` in any user management view or API (including `/api/v1/admin/users`, `/admin/users`, mobile `Team / Agents`, or staff pickers). Only authenticated users with role `developer` themselves may see or manage developer accounts. If the caller's role is not `developer`, user queries MUST filter out developer accounts (`role: { notIn: ['developer', 'DEVELOPER'] }`), and mutation endpoints MUST refuse modification of developer accounts with `403 Forbidden`.

### 7.2 Agent restrictions

Agents are field staff on shared devices. They may: create customers (pending review), view their route's collection schedule, submit collections, originate loans **if** `bypassLoanApproval` is set. They may not: edit or delete customers, see the dashboard/reports/penalties/settings/accounting/analytics, or switch modules. Agents may not access the `/penalties` page, but may collect a penalty (settle) and request a penalty waiver from the loan detail page (DEC-06); they never waive.

- **ROLE-4** — `AGENT_BLOCKED` in `proxy.ts` is a **redirect convenience, not a security control**. Every blocked capability MUST also be refused server-side by the handler.
- **ROLE-5** — Agent permission toggles (`bypassLoanApproval`, `autoReleaseFloat`) MUST NEVER gate non-agent users. Non-agents keep full privilege unconditionally — see the explicit branch in `app/api/v1/loans/route.ts`.
- **ROLE-7** — **Payment edit and collection correction permissions**: Field agents (`role: 'agent'`) MUST NEVER directly alter, edit, or delete existing recorded collections or instalment payments. Any payment modification by an agent requires an `ApprovalRequest` (`requestType: 'edit_collection'`) stating `requestedAmount` and a mandatory `reason`, pending review by `admin` or `superadmin`. Administrators (`role: 'admin'`, `superadmin`, `developer`) hold direct privilege to correct/update instalment payment totals (`correctInstalmentPayment`). Direct admin edits do not require approval and adjust the instalment's `receivedAmount`, synchronize ledger/collection records, and trigger `reallocateLoanRepayments`. Payment corrections (by admin or upon approval of agent requests) bypass the `already_paid: Instalment is already fully collected` submission block designed for new collection submissions.
- **ROLE-8** — **Agent loan origination: direct vs request (DEC-04)**: When creating a loan, field agents (`role: 'agent'`) without `bypassLoanApproval` create loans in status `pending_review` (generating an approval request and notifications to approvers). Agents with `bypassLoanApproval: true` and all administrative roles create loans directly in status `active`. UI presentations on web and mobile MUST reflect this capability: display "Request loan" (and request titles/messages) when `bypassLoanApproval` is false for an agent, and "New loan" when true or for non-agents. Upon creating a loan in `pending_review` status, clients navigate to approvals rather than the loan view.
- **ROLE-9** — **Manual KYC status (D5, CUST-06)**: `admin`, `superadmin` and `developer` may set a customer's `kycStatus` directly from the customer edit form (web and mobile). Setting it to `verified` stamps `kycVerifiedById`/`kycVerifiedAt` and is audited with the edit. Agents can never set it — not directly, and not through a `customer_edit` request (the server drops the field).

### 7.3 Module gating

- Enabled modules resolve per **branch** and per **user** (`getActiveModules()` → `getBranchEnabledModules` / `getUserModulesForBranch`).
- **MOD-1** — A module-specific route or action MUST call `assertModuleEnabled(module)` (`lib/moduleGate.ts`). Rendering a hidden nav item is not gating.
- **MOD-2** — Adding a module means updating `ALL_MODULES`, `MODULE_LABELS`, `MODULE_SLUGS`, `MODULE_ROUTES` in `types/modules.ts` — and nothing else may hardcode a module list.
- **MOD-3** — Staff URLs are module-prefixed: `/[module]/loans`. Build them with `modulePath()` / `prefixDashboardHref()`; parse them with `parseModulePath()`. Never string-concatenate a module route.

### 7.4 Plan-bundled features — `lib/planFeatures.ts`

Premium capabilities (KYC, preclose, receipt PDF, WhatsApp/SMS, GPS, bureau, eNACH, premium accounting, NPA) are **bundled into subscription plans**, not sold as add-ons.

- **PLAN-2** — Which plan includes which feature is data: `SubscriptionPlanCatalog.includedFeatures` (JSON array of keys), edited in Developer → Billing → Pricing. Code holds only the key ↔ `TenantSubscription` flag mapping (`PLAN_FEATURES`). `NULL` = unconfigured: activating the plan leaves flags alone.
- **PLAN-3** — On every plan activation (webhook, `/api/subscribe/confirm`, simulated/mock upgrade, Developer form, registration, downgrade) the tenant's flags are recomputed with `planFeatureUpdate()`. A paid plan's checklist is the whole truth; the Developer's per-tenant toggles apply only to the Free plan (demo) and plans with no checklist.
- **PLAN-4** — `TenantSubscription.grandfatheredFeatures` holds extras a live tenant had before bundling. They survive renewals on the same plan and are cleared on any plan change.
- **PLAN-5** — eNACH is gated by `nachEnabled` (`nachGate()` in `lib/featureGate.ts` on every `/api/v1/nach/*` route, the `nach-present` cron, and the loan-detail panel). No grandfathering.
- **PLAN-6** — Add-ons are no longer sold: registration ignores client-sent add-ons, the pricing APIs return `addons: []`, and `/api/v1/billing/{addon-checkout,verify-addon-payment}` return 410. `AddonCatalog` data is kept.
- **PLAN-7** — Free is a permanent plan (no paywall, no trial clock). An unpaid expired trial is moved to Free by `downgradeToFree()` (lazily in `getSubscription`/`assertTenantSubscriptionAccess`, and by `/api/cron/trial-expiry`). Cancelled/expired/lapsed *paid* subscriptions still hit the paywall.
- **PLAN-9** — A feature locked by the plan must lead somewhere. Mobile: `showPlanUpgradeSheet()` is the single sheet for every lock, and it is role-aware — superadmin gets "View plans" (`/microlending/subscription?feature=<key>`) and "Open on web" (`/<module>/subscription?feature=<key>#feature-<key>`), admin gets "View plans" only, every other role is told to ask the account owner (this mirrors the route guards: web `/subscription` is superadmin-only, mobile `/microlending/subscription` is superadmin/admin/developer). Features hidden when locked (preclose, receipt PDF, WhatsApp/SMS, customer KYC) show a `PlanLockBadge` entry that opens the same sheet. Both subscription pages take an optional `?feature=` that highlights that card; no param = the unchanged page. The "included in <plan>" name is server-computed (`cheapestPlanByFeature()`, returned as `featurePlans` by `GET /api/v1/admin/billing`) — clients never derive it (STABLE-8). No API gating changes: only eNACH has a 403 gate (PLAN-5).
- **PLAN-8** — Plan limits are reconciled by `reconcilePlanLimits()`: over the limit, the earliest-created branches/agents stay and the rest become `plan_locked` (reversible, never deleted; owners never locked); on upgrade the earliest are unlocked. Loans are never locked — `checkLimit` only refuses *new* ones. Trial length comes from `trialDays`, defaulting to `DEFAULT_TRIAL_DAYS`.
- **PLAN-10** — The superadmin profile's subscription block (`getSuperadminProfile()`, `GET /api/v1/profile`) shows what the tenant is actually billed, worked out on the server exactly as the web My Subscription page does, and clients render it (STABLE-8): `planPrice` = the plan's catalog yearly price when `billingCycle` is yearly and a yearly price exists, else its monthly price; `expiry` = `{ kind: trial|renewal|none, date }` (trial end only while plan is `trial`, else `currentPeriodEnd`); each `addOns[]` carries `featureKey` and, when locked, `includedIn` (`cheapestPlanByFeature()`). The stored `pricing.totalMonthlyPrice` multiplies the plan price by the vertical count and is **not** what is billed — never show it as the price. `usage.activeLoans` counts **open** loans (`active` + `overdue` — the penalty cron flips a loan to `overdue`, it is still live; counting `active` alone under-reported). `addOns[]` is generated from `PLAN_FEATURES`, never a hand-kept list. `usage.limitInfo` = `{ max, unlimited }` per limit is the language-neutral twin of the English `usage.limits` strings; mobile localises it. Mobile's profile screen renders these and links to the in-app plans screen (`/microlending/subscription`) and the web subscription page; tapping a locked feature opens `showPlanUpgradeSheet()` (PLAN-9).
- **PLAN-11** — A superadmin creates branches directly, within the plan: `createTenantBranchFor()` (`lib/branches.ts`) is the only create path (web Settings and `POST /api/v1/admin/branches`) and enforces the subscription state, `maxBranches` over *active* branches, a unique code per tenant, and that a branch's `enabledModules` are a subset of the plan's. `getBranchCapacity()` (`GET /api/v1/admin/branches/capacity`) returns the used/limit/`canCreate`/`remaining` figures and the plan's module list for the form — mobile renders them and never counts branches itself (STABLE-8). Mobile `/microlending/branches` (superadmin only) is the create/edit screen with name, code, phone, address and module picker; `/microlending/branch-requests` redirects there for old links. The branch-request flow (web `/branch-requests` + `/admin/branch-requests` pages and their server actions, mobile review screen) is removed; `BranchRequest` rows are kept as history only. Mobile no longer has a superadmin Module Requests screen (developer review stays at `/admin/module-requests`). Branch edits always send the address (the update replaces it).
- **SET-10** — Mobile Settings are the *business owner's* controls, nothing the platform owns. **App lock:** `GET/POST /api/v1/settings/security` (`lib/appLock.ts`) holds `biometric_lock_required` and `app_lock_timeout_minutes`; read by admin+, written only by superadmin/developer; the allowed timeouts are served by the API (`timeoutOptions`) and `/api/v1/auth/me` returns `appLockTimeoutMinutes`. Both keys are deliberately **not** in the generic `/api/v1/settings` allow-list (that endpoint answers `Unknown setting key`, which is why the old toggle never saved). The app locks via `AppLockObserver` (background/idle for ≥ the timeout, as an overlay so open screens keep their state) and accepts the phone's screen lock as a fallback to biometrics. **Branding & documents:** `GET/POST /api/v1/theme` — GET also returns the `presets` the owner can pick (mobile carries no palette list), POST `{preset}` applies one exactly like the web Theme tab (superadmin/developer); the receipt/statement-PDF switch is `receipt_pdf_active`, shown locked without the `receipt_pdf` plan feature. Prefixes, counters, taglines and logo URLs are not tenant settings on mobile. **Integrations:** a section that fails to load (undecryptable secret, missing table) degrades to "not configured" and is logged (`[INTEGRATIONS_*_LOAD_FAILED]`) instead of 500-ing the whole screen.
- **PLAN-13** — Two affiliate surfaces, two scopes. `GET/POST /api/v1/admin/affiliates` is the **developer's** all-partners console (every other role gets 403) and mobile `/admin/affiliates` renders it. A superadmin's own referral dashboard (link, progress, reward, referrals) is `GET /api/v1/affiliate/me` (`getAffiliateDashboard()`, `lib/affiliateDashboard.ts`; roles superadmin/admin/developer, scoped to the caller's own `Affiliate` row by `userId`), rendered by mobile `/microlending/affiliate`. Never point a tenant screen at the developer endpoint. The dashboard prices the affiliate's own plan from the catalog and takes the term from `billingCycle` — no literal fallback prices — and returns `progressPercent` and `referralPath` (clients prefix their web origin).
- **PLAN-12** — "View plans" lists **every active plan**, not only the tenant's own. `GET /api/v1/admin/billing` returns `plans[]` built by `buildPlanCatalogView()` (`lib/planCatalogView.ts`) from `SubscriptionPlanCatalog` — price, limits, bundled feature keys, bullets, `includesPlan`, `isCurrent` and the `unlimited` flags are all catalog/server values; the only client choice is monthly vs yearly view. `yearlyPrice` is non-null only when yearly can really be charged (price **and** Razorpay yearly plan), `yearlySavingsPercent` is server-computed. Mobile (`TenantBillingScreen`) renders these and sends the superadmin to the web subscription page to pay (Razorpay checkout stays web-only); admin sees the plans read-only. A server that omits `plans` hides the section.

---

## 8. API contracts

Two API namespaces coexist under `app/api/`. They are **not** two competing implementations of the same thing — there is exactly one origination path, one collection path, and one chit-bid path, all shared through `lib/` (STRUCT-3). The split is by **authentication family**:

| | `/api/v1/*` — JWT (canonical) | `/api/*` — session + infrastructure |
|---|---|---|
| Auth | Bearer JWT — `requireMobileContext` | NextAuth session — `requireApiContext` |
| Success | `{ data, error: null, pagination }` via `ok()` | `{ success: true, data }` via `apiSuccess()` |
| Failure | `{ data: null, error, pagination: null }` via `fail(msg, status)` | `{ success: false, error }` via `apiError()` |
| Paging | offset (`?page&limit`) **or** cursor (`?cursor&limit`) | offset |
| Routes | 196 | 90 |

**Permanent** `/api/*` namespaces — these are infrastructure and will never move to v1: `auth/`, `cron/`, `webhooks/`, `health/`, `files/`, `upload/`, `borrower/`, `register/`, `host/`, `portal/`, `developer/`, `debug/`, `backup/`, `export/`, `affiliate/`.

**Frozen** `/api/*` namespaces — a v1 equivalent exists; these are read/maintenance surfaces for the web app only: `loans/`, `customers/`, `collection/`, `penalties/`, `packages/`, `instalments/`, `reports/`, `dashboard/`, `notifications/`, `settings/`, `routes/`, `approvals/`, `receipts/`, `pricing/`, `kyc/`, `gps/`, `users/`, `bureau/`.

### Rules

- **API-1** — New endpoints go under `/api/v1/*` with the envelope, unless they belong to a **permanent** namespace above. Do not add a new resource under a frozen namespace.
- **API-2** — Never construct a v1 response by hand. Use `ok()` / `fail()` from `lib/api/v1-envelope.ts`, so the mobile client's single decoder keeps working. An error that must carry figures for the client (the FUND-2 `409`) uses `failWithData(msg, status, data)` — same envelope, `data` populated.
- **API-3** — Cursor pagination uses `parseCursorPaging()`, fetches `limit + 1`, and returns `nextCursor: null` at end of stream. Offset limits are clamped (max 100–200). Never return an unbounded list.
- **API-4** — HTTP status codes carry meaning and the mobile app branches on them: `400` invalid input, `401` unauthenticated, `403` forbidden/feature-not-enabled, `404` not found *or not in scope*, `409` conflict (duplicate voucher/registration, insufficient float, accounting misconfiguration), `500` unexpected. Do not return `200` with an error string.
- **API-5** — Out-of-scope records return `404`, never `403`. Do not confirm the existence of another tenant's data.
- **API-6** — CORS for `/api/v1/*` reflects an origin from a strict allowlist (`lib/cors.ts`). **Never `*`.**
- **API-7** — Any change to a v1 response shape MUST be reflected in `mobile/` in the same PR, and covered by `npm run test:mobile-parity-api`.
- **API-8** — A frozen-namespace route and its v1 counterpart MUST delegate to the same `lib` function. If you find business logic duplicated between the two, that is a bug: extract it, do not patch both.

---

## 9. Data layer

### 9.1 Prisma

- Single client singleton, `lib/db.ts`. **DB-1** — Import `prisma` from `@/lib/db`. Never `new PrismaClient()` anywhere else.
- Naming: models PascalCase, fields camelCase mapped to snake_case via `@map`/`@@map`, named relations for multiple FKs to the same model.
- Connection pool is tuned via `DATABASE_URL` query params (`connection_limit`, `pool_timeout`) — the Prisma default is too high for shared hosting.

### 9.2 Guards enforced in `lib/db.ts` — do not remove

- **DB-2** — `NpaHistory` is **immutable**: update/delete throw `IMMUTABLE_RECORD`. RBI audit trail.
- **DB-3** — `LoanProvisioning` may not be deleted (updates allowed for same-day cron upserts).
- **DB-4** — The dev-only `appType` tripwire (see SCOPE-2) is a debugging aid. It never throws and is skipped in production; do not "fix" a warning by disabling the middleware.

### 9.3 Transactions

- **DB-5** — Anything that moves money MUST be a single `prisma.$transaction`. Loan origination is the reference: contract number, loan, schedule, collateral, guarantors, vehicle, wallet debit, cash-book entry, GL journal and audit log all commit or all roll back.
- **DB-6** — Origination runs at `isolationLevel: 'Serializable'`. Keep it. It is what makes the contract-sequence increment and the float check race-free.
- **DB-7** — Inside a transaction, pass `tx` down. A `lib` function that participates in a transaction takes `tx: Prisma.TransactionClient` as its first argument (`postLoanOrigination`, `disburseFromAgent`, `nextContractCode`, `finalizeAuctionInTx`, `placeChitBid`). Never reach for the global `prisma` inside a transaction.
- **DB-8** — Validation that can fail MUST run **before** side effects, and security-critical validation MUST be **re-run inside** the transaction against fresh reads (gold LTV exposure is re-validated inside the tx precisely because concurrent originations would otherwise breach the ceiling; the live auction room re-reads its own row before closing so two requests cannot double-close).

### 9.4 Idempotency and duplicate suppression

Money paths are retried — by mobile clients on flaky networks, by cron re-runs, by users double-tapping. Every one of them needs a duplicate guard, and the guard must be one the **database** enforces.

- **DB-9** — Prefer a UNIQUE constraint over a read-then-write check. Two concurrent callers can both pass a `count() === 0` check; only the database can arbitrate. Existing constraints: `JournalEntry.dedupKey`, `ChitBid(auctionId, idempotencyKey)`, `ContractSequence(tenantId, appType, prefix)`, `LoanProvisioning(loanId, snapshotDate)`.
- **DB-10** — GL dedup keys are built by `buildDedupKey(sourceType, tenantId, sourceId)` (`lib/accounting/postingKeys.ts`) — never by string template at the call site, or the two posting paths for the same event produce different keys and both post. Catch the violation with `isDuplicateJournalEntry(e)` and return quietly; it means the work was already done.
- **DB-11** — Collection writes dedup on `buildCollectionIdempotencyKey()` (§10.3). Chit prize payouts dedup on the existing `AccountEntry` for the auction.

### 9.5 Money representation

- **DB-12** — Money columns are Prisma `Decimal`. Convert with `Number()` at the boundary; never do arithmetic on the Decimal-as-string.
- **DB-13** — Round to 2 decimals at posting boundaries (`round2` in `lib/accounting/originationPosting.ts`, `roundMoney` in `lib/chits/calculations.ts`). Rupee-level rounding remainders in a loan schedule are absorbed by the **final** instalment (`distributeInstalmentAmounts`), never spread. In chit dividends the remainder is not absorbed at all — it is recognised as foreman income (`roundingIncome`, see CHIT-3).

### 9.6 Migrations

- **DB-14** — Schema changes ship as Prisma migrations (`npm run db:migrate` locally, `npm run db:deploy` in production). `db push` is for local scratch only.
- **DB-15** — Migrations MUST be backward-compatible with the running release: add nullable, backfill, then tighten in a later migration. There is no maintenance window.
- **DB-16** — New columns on a model in `SCOPED_MODELS` that carry money or customer data MUST be considered for `tenantId`/`appType`/`branchId` denormalisation, matching the model's existing columns.

---

## 10. Domain logic

> This section is the part most often got wrong. Every rule here exists because something broke.

### 10.1 Loan products & interest — `lib/loanCalculator.ts`

| `interestType` / `deductionType` | Behaviour |
|---|---|
| `upfront_fixed` | Flat amount deducted at disbursal; `totalPayable = principal` |
| `upfront_percentage` | Percentage of principal deducted at disbursal; `totalPayable = principal` |
| `emi_flat` | Flat interest added; `totalPayable = principal + principal × rate%` |
| `emi_floating` | Reducing-balance EMI |
| `interest_only` | Monthly dues are **interest only**; principal is a bullet settled at closure |

- **MONEY-1** — All schedule generation goes through `calculateLoanPreview()`. Never inline a schedule formula in a route, action or component.
- **MONEY-2** — `interest_only` is opt-in **per tenant** (`isInterestOnlyEnabled`, AppSetting `interest_only_enabled`). Enforce it server-side in every entry path — the web form is only one of several ways into origination.
- **MONEY-3** — `interest_only` requires `frequency: 'monthly'`; the quoted rate is per month. Reject anything else rather than silently billing a monthly figure daily.
- **MONEY-4** — Branch on `isInterestOnly(type)`, never on the string literal. Schedule shape, auto-close and outstanding-principal maths all differ.
- **MONEY-5** — `interest_only` loans persist `interestRate` and `outstandingPrincipal`; every other model persists only the computed result. Interest is recomputed on prepayment.
- **MONEY-19** — **The term shape is a second axis, independent of the interest model.** `Loan.termType` is `scheduled` (n instalments at `frequency`, the shape every loan had before the column existed) or `bullet` (one payment `termDays` after the start date). It defaults to `scheduled`, so an omitted field and an old payload produce byte-identical output. Branch with `isBulletTerm(type)`, never the string literal.
- **MONEY-20** — A `bullet` term admits only `upfront_fixed`, `upfront_percentage` and `emi_flat` (`BULLET_INTEREST_TYPES`). `emi_floating` is an annuity over n periods and degenerates at n=1; `interest_only` bills a monthly rate and has no meaning over a term of days. Both are rejected at `calculateLoanPreview`, and the tenure of a bullet loan is always 1. Bullet is opt-in per tenant (`bullet_term_enabled`, CFG-2), enforced server-side in `/api/v1/loans` — the web form is one of several ways in.

### 10.2 Origination — `app/api/v1/loans/route.ts` (the only path)

Order of operations, all inside one Serializable transaction:

1. `nextContractCode(tx, …)` — upsert-increment on `ContractSequence`, keyed `(tenantId, prefix)`, followed by a collision guard. Frequency prefixes `DL`/`WL`/`BWL`/`ML`, falling back to the tenant's `loanCodePrefix`.
   - **ORIG-1** — The counter is **tenant-wide, never module-scoped**, because `Loan.loanCode` is unique on `(tenantId, loanCode)` with no `appType` axis. A sequence key MUST be a prefix of the uniqueness it feeds. This is a deliberate, documented exception to SCOPE-8. `ContractSequence.appType` still exists but is **informational only** — it records which module first created the counter. Never filter, upsert or key on it; doing so re-creates the per-module counter that caused the outage. `tests/contractNumber.test.ts` asserts the key shape.
   - **ORIG-2** — The increment runs inside the origination transaction, so a failed loan insert rewinds the counter with it. A code collision is therefore **permanent, not transient**: every retry re-requests the same taken code and origination stays wedged. Because of that, `nextContractCode` treats the counter as a **hint, not truth** — it checks whether the code it produced is already taken and, if so, steps forward to the first free code and parks the counter there. Never "just retry" an origination unique-constraint failure, and never remove that guard: it is what makes a counter that has fallen behind self-healing rather than fatal.
   - **ORIG-3** — Introducing or re-keying a sequence table MUST ship a backfill in the same migration, seeding `current_value` from `MAX()` of the numeric suffix of existing codes. `contract_sequences` originally shipped without one, defaulted to 0, and reissued `DL00001` on top of live loans. Note that prod deploys run `prisma db push`, not `migrate deploy` (see DEPLOY-4), so a migration's data steps do **not** run there — ship them as a script and run them by hand.
   - **ORIG-4** — A schema change that reaches production through `db push --accept-data-loss` MUST NOT require a destructive DDL. Widen a column to `NULL` and leave it unused rather than dropping it; a dropped column on a live database is unrecoverable and the flag makes it silent. Retiring a column is a separate, deliberate operation.
2. Re-validate module-specific policy against fresh reads (gold LTV exposure).
3. Create guarantors, loan + instalments, security cheques.
4. Write the audit log row.
5. Create collateral: gold/ornaments, property, product, HP detail + vehicle + photos.
6. **Wallet debit** — only cash legs move physical float.
7. **Cash-book entries** (`AccountEntry`, one per payout leg).
8. **GL journal** (`postLoanOrigination`), gated on the tenant's statutory-accounting subscription.

- **MONEY-6** — Cross-entity references supplied by the client (broker, dealer, customer, vehicle) MUST be re-fetched with a `tenantId` filter before use. A crafted id must not link a loan across tenants.
- **MONEY-7** — Uniqueness that the user can collide on (voucher ref, vehicle registration) is checked early for a clean `409`, **and** protected by a DB constraint. The early check is UX; the constraint is correctness.
- **MONEY-8** — Loan status is `pending_review` unless approval is bypassed; `pending_review` loans disburse nothing and notify approvers via `notifyApprovers()`.
- **MONEY-9** — Terms are snapshotted onto the loan at origination (`termsSnapshot` `HP_TERMS_V1`, `policySnapshot` `RBI_GOLD_SILVER_2025_V1`). Policy and rate changes MUST NOT retroactively alter an existing contract. Bump the version string when the snapshot shape changes.
- **MONEY-31** — **Single payment is a bullet (D3, LOAN-02)**: `frequency: single_payment` is always stored as `termType: bullet` with `termDays` = whole days from `startDate` to `endDate` when the client omits it (`resolveTermShape` in `lib/loanCalculator.ts`, used by `POST /api/v1/loans` and `/api/v1/loans/calculate`), so web and mobile produce the same shape and the `BTL` prefix. Both clients list Single payment, Bullet (feature `bullet_term_enabled`) and Custom duration under a "Custom loans" group.

### 10.3 Repayment allocation — `lib/repayments.ts`

- **MONEY-10** — Loan-level fill order is **today's due first, then overdue oldest-first, then future soonest-first** (`orderInstalmentsForCollectionFill`). Paying today's amount keeps today clean even when a backlog exists. This applies exclusively to collections received on the current business date (`cToday`). Prior historical collections (`cYesterday`) strictly settle past dues chronologically.
- **MONEY-22** — **No Historical Spillover to Today's Due or Future Instalments**: In-memory payment distribution (`getDistributedInstalmentsAndMetrics`) strictly partitions lifetime collections into historical collections (`cYesterday = cTotal - cToday`) and collections received on today's business date (`cToday`).
  1. `cYesterday` belongs exclusively to past-due instalments (`dueDate < today`). It MUST NOT spill forward into today's due date (`dueDate === today`) or future instalments (`dueDate > today`), even if lifetime collections exceed all past arrears.
  2. Today's instalment (`dueDate === today`) can ONLY receive allocations from collections actually received on today's business date (`cToday`).
  3. When `cToday == 0`, today's instalment MUST strictly remain unpaid (`receivedAmount: 0`, `outstandingAmount: dueAmount`, `status: 'due today'` / `'upcoming'`) on Collection Entry, Collection Worklists, and Dashboards.
  4. Only actual collections recorded on today's business date (`cToday > 0`) can populate today's `receivedAmount` (via priority fill per MONEY-10).
- **MONEY-11** — Instalment status is derived, never hand-set: `paid` / `partial` / `missed` / `upcoming` / `waived`. Loan status is derived by `resolveLoanStatus()`.
- **MONEY-12** — Schedules MUST NOT be modified once `hasFinancialActivity(loanId)` is true.
- **MONEY-13** — Collection writes are idempotent through `buildCollectionIdempotencyKey()` — `(tenantId, agentId, instalmentId, amount, mode, date)`. A retried mobile submission must not double-post. Never bypass it.
- **MONEY-21** — **Collection submission vs Payment correction**: `submitCollectionEntry` records new incoming collections and is strictly blocked on fully collected instalments by `getCollectionSubmissionBlockReason`. Modifying or correcting existing payments MUST use `correctInstalmentPayment` / `correctInstalmentPaymentInTx`, which updates the instalment amount, records a ledger adjustment for the delta, and executes `reallocateLoanRepayments` inside a transaction. Never call `submitCollectionEntry` inside a transaction or for a payment correction.
- **MONEY-23** — Mobile Micro Lending collection cards group dues by `loanId`, because `QuickCollectSheet` submits against one loan. The card amount must match the dues preloaded by that sheet; never add two loans under one customer card. Cadence labels use `Loan.frequency`, and dates beside collection actions use the persisted `Instalment.dueDate`. The existing `/api/v1/collection/today` cadence-day worklist remains unchanged.
- **MONEY-24** — **Collection Idempotency at Payment Request Level**: Replayed collection submissions with the same client `idempotencyKey` and `tenantId` return the existing recorded payment and instalment details immediately, preventing duplicate money movement or re-targeting subsequent instalments.
- **MONEY-25** — **Cash Handover Atomic Settlement**: Approval of a `cash_handover` request executes `collectFromAgentInTx` inside the approval transaction, atomically debiting the agent's cash float with a hard block, crediting the branch pool, locking `DailyCollection` as `settled`, and approving the request. If the agent float is insufficient, the transaction fails completely.
- **MONEY-26** — The dashboard's `todayCollected` measures money applied to today's scheduled instalments, capped by each instalment's due amount. Collections received today against overdue or future instalments are included separately in `cashCollectedToday` (all payment modes despite its legacy name). Web and v1 use `getTodayDueMetrics` after repayment distribution and the same `businessTime` day boundary; that total must not replace the due-progress KPI. Collection Entry (`/api/v1/collection/dashboard`) follows the same rule: past dues cleared today stay in its list but count only toward overdue recovered-today, never the Today card. Its overdue rows are the distributed rows with `overdueAmount > 0` (never a raw `status` filter), and its per-route cards come from `collectionSummaryByRoute`, built by the same `summarizeCollectionWorklist`, so routes sum to the all-routes card.
- **MONEY-27** — Staff web and v1 dashboards derive `currentCapital` and lifetime collections from the same tenant/module/active-branch cash-book entries, and `totalDisbursed` from gross loan principal. Net cash disbursed and `Loan.totalCollected` are different measures and must not replace those headline KPIs on one surface.

#### Micro Lending agent preclose requests

- **PRECLOSE-1** — `agent_preclose_requests_enabled` is a per-tenant opt-in, default off. Only `microlending` agents may submit `loan_preclose` approval requests, and only for linked customers' active/overdue, non-interest-only loans. The direct preclose endpoint continues to reject agents.
- **PRECLOSE-2** — A request stores the full current outstanding amount (`totalPayable - totalCollected`, rounded to paise), payment mode, remarks and reason. Filing or rejecting it never records a payment or closes the loan. An admin/superadmin (or existing developer reviewer) approves the specific settlement; it is not a reusable permission grant.
- **PRECLOSE-3** — Review visibility follows the subject loan's own branch, never the requester's branch. Review rechecks tenant, module, active branch, loan status and current balance. A stale request must be rejected and resubmitted; approval must not silently substitute another amount.
- **PRECLOSE-4** — Request creation serializes on the loan row; review atomically claims a pending request and performs the existing settlement and audit within one transaction. Direct Micro Lending preclose and approval execution lock the same loan before reading unpaid dues. Notifications run after commit. No request may settle twice.
- **PRECLOSE-5** — `lib/loanPreclose.ts` holds the existing settlement implementation shared by direct admin preclose and approved requests. Its allocation/accounting behavior is preserved; no interest-only principal servicing or other module gains an agent preclose path. The frozen legacy `/api/approvals` handlers do not expose or process this new request type.
- **PRECLOSE-6** — **Settlement Date Anchoring**: When settling a loan via preclosure (direct admin or approval execution), the settlement payment MUST anchor to today's instalment (`sameBusinessDay(dueDate, today)`) if one exists, ensuring the payment records on today's business date and does NOT jump forward to the next day's instalment. All subsequent future instalments (`instalmentNo > closureInst.instalmentNo`) and any remaining arrears are marked `waived`.
- **PRECLOSE-7** — **Paid Period & Remaining Counts (Web & Mobile Parity)**:
  - `Paid Period` reflects the actual active loan duration prior to closure. When instalments are waived due to preclosure/early settlement, Paid Period is computed from the instalments up to the preclosure anchor (`firstWaivedNo - 1`, or `totalInstalments - waivedCount`), never blindly displaying full tenure (`totalInstalments`) upon closure.
  - When a loan is closed or has zero outstanding (`outstanding <= 0`), remaining counts (`Remaining Actual` and `Remaining Extended`) and missed counts MUST clamp to 0 across both web (`LoanDetailClient.tsx`) and mobile (`loan_detail_screen.dart`).
  - Dynamic status mappers across web and mobile MUST honour `status: 'waived'` and never override past-due waived rows to `missed`.
- **PRECLOSE-8** — **One preclose quote, server-enforced (DEC-01)**: `buildForeclosureCalculation` (`lib/foreclosure.ts`) is the only payoff calculation; both clients read it from `GET /api/v1/loans/[id]/foreclosure-calc` (the frozen `/api/loans/[id]/foreclosure-calc` returns the same lib result). Payoff = `max(0, totalPayable − totalCollected)` (interest-only: outstanding principal), less a discount capped at the payoff. Pending penalty is **not** part of the payoff: the quote returns it as `penaltyDue` (after `ensurePendingPenaltiesForMissedLoans` for that loan) with an `info` line item. `precloseLoanInTx` re-quotes inside its transaction and rejects an amount below `totalSettlementAmount` with 409 `{ required }`.
- **PRECLOSE-9** — **Penalty popup (DEC-01)**: when `penaltyDue > 0` a preclose (direct, or an agent request) MUST carry `penaltyResolution { action: paid | discount | waived, amount, paymentMode }` (`validatePenaltyResolution`: paid = due, 0 < discount < due, waived = 0, mode required when money is collected; else 400 `penalty_resolution_required` / `penalty_resolution_invalid`). In the preclose transaction the collected part is settled oldest-first through `settlePenaltyInTx` (MONEY-32 money posting, GL after commit) and the rest is waived (`preclose_discount` / `preclose_waived`). An agent's proposed resolution is stored on the request and applied only when an admin approves (D6). The outcome `{ due, paid, discount, waived }` is returned as `penaltyOutcome`, stored on the preclose audit row and shown in the outcome popup and the loan timeline.
- **MONEY-29** — **Missed Instalment Definition**: An instalment or extended row is "missed" if and only if its status is `missed`. A `partial` (partially paid) row is **never** counted as a missed day in any display count (`metrics.missedCount`), report, or penalty calculation. When a loan is closed or has zero outstanding (`outstanding <= 0`), `metrics.missedCount` is 0 across all surfaces.
- **MONEY-30** — **Loan detail metrics (LD-01)**: `GET /api/v1/loans/[id]` `metrics` is the only source both clients render. `overdueAmount` = `calculateDynamicOverdueAmount` (0 when closed or outstanding <= 0). `remainingExtended` = ceil(outstanding / perInstalment). `remainingActual` = periods left to `endDate` by calendar (daily = days, weekly = ceil(days/7), monthly = ceil(days/30)). `paidPeriod` = first waived instalment no − 1 when instalments were waived (or totalInstalments − waived count when the first is no 1); otherwise totalInstalments when closed/settled, else totalInstalments − remainingExtended. Closed or zero-outstanding loans show remaining 0 (PRECLOSE-7).
- **MONEY-34** — **Schedule and event timestamps**: a schedule row shows a received time only when money is on it (`receivedAmount > 0` in the view shown — posted, ledger or distributed), as time alone on the due day and date + time otherwise. `Instalment.receivedAt` is the original receipt and never moves: today's collection lists (`/api/v1/collection/today`, `/collection/dashboard`) and the advance-payment / EMI reports read it. A payment correction (`correctInstalmentPaymentInTx`) stamps `Instalment.correctedAt` instead (null when corrected to 0), and the schedule shows `correctedAt ?? receivedAt`; an extended day that is one edited payment (`editInstalmentId`) shows its `correctedAt`. The distributed view ignores `correctedAt` (a spread row is not the edited row). `GET /api/v1/loans/[id]` `startedAt` = the loan's first `disburse` WalletTransaction (written in the activation transaction), else `createdAt`; null while `pending_review`. Approval request and review times (`createdAt`, `reviewedAt`), the agent float ledger and cash handovers show date + time on web (`formatDateTime`, `lib/utils.ts`) and mobile.
- **EXT-1** — **Extended Term Schedule & Collection Parity (Web & Mobile)**:
  - When an active loan has an outstanding balance that extends beyond its original scheduled end date (`lastScheduledDate < today`), continuous calendar periods are generated past the end date up to today and into future projection until the balance is settled.
  - Elapsed periods without collections are marked `missed` (Overdue); today's period is marked `due today` with an active Pay button; future periods are marked `projected`.
  - When a payment is collected on an extended date (via Web or Mobile QuickCollectSheet), the entry is recorded with full GPS and accounting ledger linkage, and the date row becomes `paid`. No phantom `Instalment` DB rows are created (preserving `MONEY-12` and loan closure invariants).
  - **Original rows stay as they were at the end of the term.** A missed row stays missed; its unpaid due moves on to the extended days. A payment taken after the term is still posted on an original row (no phantom rows), so `computeTenureLedger` shows each row as its posted amount less the collections posted to it after the last scheduled date. `GET /api/v1/loans/[id]` sends this as `ledgerReceivedAmount` / `ledgerStatus` beside the posted `receivedAmount` / `status`. Entries do not store their row, so `pairEntriesWithInstalments` recovers it from the Payment + PaymentAllocation written in the same transaction (same amount and mode, created within 10 s). The view is display only: corrections (web `openPaymentModal`, mobile `_requestCollectionEdit`) act on the posted row, and the penalty summary stays on posted rows.
  - An extended day shows the cash collected **on that business date** (`DailyCollection.date`, not `submittedAt`) — the only place after-term cash appears, so everything shown adds up to cash collected. `metrics.missedCount` counts missed original rows plus missed extended days (the red cells on the calendar).
  - Worked rule: days 1–4 paid, 5–10 missed → 5–10 stay missed and days 11–16 are projected. Missed 11, paid 12 → finish slides to 17. A payment above the daily amount pulls the finish in by `ceil(outstanding / perInstalment)`.
  - **Penalty days past the term** (`pastTermMissedDays`): rows missed at the end of the term plus extended days missed since, × `Loan.penaltyRate`. The loan page's `penaltySummary.potential` and the pending accrual (`ensurePendingPenaltiesForMissedLoans`) both use it, so Settle/Waive act on the figure the page shows. While the term runs both keep counting instalments marked `missed`.
  - **Edit on an extended day** (`editInstalmentId`): offered only when the day is one collection entry that is its instalment's linked entry and the only cash on that row. A correction rewrites the row total and its linked entry, so for any other day a row correction would change other payments — no Edit there.
  - The restructured rate is for the tenure only. Once the last scheduled due is behind today `computeRestructure` returns `available: false` and a zero rate, and web and mobile hide the "Show restructured rate" toggle.
  - Collections on the same business day are summed into that day's row. When today's period is already collected it is a paid history row, and the `remainingPayments = ceil(outstanding / perInstalment)` still owed are projected from the **next** period — today never counts both as paid and as a payment still due (`projectedEndDate` = today + `remainingPayments` periods).
  - The Calendar Tracker tail cells (web `LoanDetailClient.tsx`, mobile `loan_heatmap.dart`) take each extended row's status (paid / partial / missed / due today); only `projected` rows keep the dashed indigo style.
  - **Distributed view (DEC-03 B).** `distributedInstalments` (`distributeScheduleView`) lays `totalCollected` over the original rows oldest-first, so cash taken on an extended day is already counted there. Its extended days are `distributedExtendedRows` (`distributeExtendedRowsView`): only what is left after the whole original schedule reaches them, in order; a day it does not reach shows ₹0 received and takes its status from its date (missed / due today / projected), with no entry, mode or Edit. Both views stamp each filled row's `receivedAt` with the collection entry whose running total (entries oldest-first by `submittedAt`) first reaches that row's share; `null` when entries never reach it. Clients render these in the Distributed view, list and calendar alike, and never redistribute locally (STABLE-8). The Actual view is unchanged.

### 10.4 Penalties — `lib/penalties.ts`

- **MONEY-14** — Accrual = `Σ max(0, daysOverdue − grace) × penaltyPerDay`, capped by `maxCap` when non-zero. Per-tenant settings: `default_penalty_per_day`, `penalty_grace_period`, `penalty_max_cap`. **This describes `calculatePenaltyAccrual` (the cron) only.** A second accrual, `ensurePendingPenaltiesForMissedLoans`, runs on every dashboard load (web and v1), the penalties pages and `GET /api/penalties` / `/api/v1/penalties` — a bulk (no `loanId`) run is throttled to once per 60 s per tenant/module/branch/route scope per server process, and concurrent loads share the run in flight; a single-loan run (preclose quote, approval, foreclosure) is never throttled — and computes `count(missed instalments) × Loan.penaltyRate` (past the term: `pastTermMissedDays`, EXT-1) — no grace, no cap — writing the same `Penalty.grossPenalty` rows, where the larger figure wins. Opening a page can therefore push a borrower's penalty past the tenant's configured cap. Live divergence, documented in `docs/CALCULATION_LOGIC.md` §14.1; one of the two has to move.
- **MONEY-15** — Recorded gross penalty only ever **increases** (`shouldUpdatePenaltyGross`). Reductions are waivers, recorded as `waivedAmount` — never by rewriting gross. The accrual job runs inside a transaction to prevent duplicate penalty rows.
- **MONEY-28** — **Penalty Settlement & Waiver Discipline (`settlePenalty`, `waivePenalty`)**: Settle amounts are increments (`settledAmount += amount`), never overwrites. Settle transitions status to `settled` if `settledAmount + waivedAmount >= grossPenalty`, otherwise `partial`. Settle rejects `amount <= 0` or `amount > remaining`. Agents may collect penalties (settle) for linked customers, but cannot waive. Waiving is strictly restricted to `admin`, `superadmin`, and `developer` roles. Agents may request a penalty waiver via an approval request (`requestType: 'penalty_waive'`, `entityType: 'penalty'`) with a required reason; administrators review and upon approval execute `waivePenalty` with the approver's identity.
- **MONEY-32** — **A penalty collection is money in, like a loan collection (DEC-06)**: `settlePenalty` requires `paymentMode` (`cash | upi | bank_transfer | cheque`, `PENALTY_PAYMENT_MODES`) and, in the same transaction as the penalty update, writes one cash-book `AccountEntry { type: 'penalty_collection', category: cash|upi|bank by mode, referenceType: 'penalty' }` and, for cash only (MONEY-17), credits the collector's float (`creditPenaltyCollection`, ledger type `penalty_collection`); the cash reaches the office by the normal handover. After commit `autoPostPenaltyCollection` posts Dr cash/bank / Cr `penalty_income` (ACC-7). The penalty row is re-read and written conditionally inside the transaction so concurrent settles cannot both pass the remaining check. Loan totals, instalments and `DailyCollection` are never touched. Waivers post nothing. Accounting summary `penaltyIncome` (Σ `penalty_collection`) counts as cash in and revenue.


### 10.5 Cash & float — `lib/wallet.ts`

Physical cash moves through two account types: `BranchCashAccount` (office pool) and `AgentAccount` (agent float). `WalletTransaction` is the ledger.

```
inject capital → branch pool → release to agent → agent float
                     ▲                                │
                     └──── deposit / collect ◄────  collections
                     │                                │
                     └──── disburse from branch    disburse from agent
```

- **MONEY-16** — Float never goes negative. `disburseFromAgent` / `disburseFromBranch` throw `InsufficientFloatError`, surfaced as `409` with available/required amounts. Never suppress it.
- **MONEY-17** — **Only cash legs move float.** Bank, UPI, cheque and DD legs appear in the cash book and GL but do not touch physical float.
- **MONEY-18** — Every wallet mutation happens inside the caller's transaction (`tx` first argument).
- **MONEY-35** — A wallet branch capital top-up writes a scoped cash-book `capital_add` entry and credits the branch pool in the same transaction (`injectBranchCashInTx`). Its wallet ledger row references that entry, and its supplemental GL posting uses the entry's persisted id and date. Increasing float without the cash-book entry lets funded loans appear as negative dashboard/accounting capital (ACC-6, MONEY-27). Legacy manual top-ups require cash-book reconciliation; hiding a negative figure with a clamp does not repair the books.
- **MONEY-33** — **One cash settlement path (MON-02, STRUCT-3)**: every way an admin takes field cash from an agent — wallet *Collect* on a handover, *Collect from agent*, approval of a `cash_handover` request, an admin reconciling an agent's route run — calls `settleAgentCashInTx` (`lib/cashSettlement.ts`) inside its transaction: agent float − amount → branch pool + amount (hard-blocked, MONEY-16; the agent must have a branch), then the agent's pending **cash** collections are verified oldest-first while the amount covers them, each getting its cash-book `collection` row; any remainder is unused float returning (no cash-book/GL effect). GL for verified entries posts after commit (`postSettledCollections` → `autoPostCollectionEntry`, ACC-7). An agent never verifies their own collections: an agent's handover is a pending `CashHandover` (`requestCashHandover`), and an agent reconciling their own run only moves float (`depositToOfficeInTx`). `reconcileRun` claims the run and writes the deposit, variance approval, run update and audit in one transaction. `CashHandover` rows carry `appType` + `branchId` stamped at write; wallet screens scope them with `handoverScopeWhere`.

#### Loan funding gate — `lib/loanFundingPolicy.ts` (pure), `lib/loanFunding.ts` (reads + alerts)

MONEY-16 is the block; these rules are the figures and alerts around it. Nothing here moves cash.

- **FUND-1** — **One funding calculation, on the server.** `computeLoanFunding` is the only place a loan's payout is compared with its source: an **agent's float** for agent-originated loans, the **branch pool** of the loan's branch (the customer's, resolved as origination does) for admin/superadmin loans. It returns `required` (net cash payout, `Loan.disbursed`), `available`, `shortfall = max(0, required − available)`, `capitalNeeded` and `sufficient`, all rounded to paise. `POST /api/v1/loans/funding { amount, customerId }` serves it to both clients' loan forms; they render it and never compare amounts themselves (STABLE-8).
- **FUND-2** — **Branch capital short ⇒ no loan; agent float short ⇒ queued, approval blocked.** An admin/superadmin loan whose branch pool cannot cover the payout is refused (the form's popup offers *Add capital*; the server still 409s via MONEY-16). An agent's loan is accepted into `pending_review` with its `funding` on the create response; approving it stays blocked by MONEY-16 until enough float is released — the approve button opens the funding popup with *Release ₹X*. Every MONEY-16 409 from origination or approval keeps its message and adds `data: { code: 'insufficient_float', funding }`.
- **FUND-3** — **Pending loans are committed against the agent's float.** `committed` = Σ `disbursed` of the agent's other `pending_review` loans, keyed on the same `(tenantId, appType, agentId)` axis as `AgentAccount` — never a branch, and only a number is returned. `queueShortfall = max(0, required + committed − available)` is the release that clears the agent's whole queue; it is advisory — approval gates on `shortfall` only. Approvals lists (web page and `GET /api/v1/approvals`) send `funding` per pending loan from `buildPendingLoanFunding`.
- **FUND-4** — **Capital chain and deep links.** A release debits the agent's branch pool, so `capitalNeeded = max(0, shortfall − branchPool)` tells the admin to add capital first (the wallet's existing *Add capital and release* step does both). Popups and alerts link to the wallet with the server's figure: `?agent=<id>&release=<amount>` or `?branch=<id>&topup=<amount>` (`fundingWalletLink`); web and mobile wallets open that row prefilled — the admin still confirms.
- **FUND-5** — **Alerts are opt-in, Micro Lending only, after commit.** AppSetting `loan_funding_alerts_enabled` (default off, Settings → Features). When on: an agent's short loan notifies the agent (`notifyUser`) and the approvers (`notifyApprovers`) with the amount to release; an approval blocked by MONEY-16 also notifies the agent; a release that makes a pending loan payable (`newlyFundableLoans`: payout fits the float after, not before) sends `float_ready` to the agent and approvers. The pre-existing approver alert on a MONEY-16 block (`float_insufficient`) is always sent, now translated (dictionary `loanFunding`) and linked to the prefilled wallet. All alerts run after the transaction and never throw (NOTIF-1, X-19).
- **FUND-6** — Guarded by `tests/loanFunding.test.ts` (exact figures + wiring, in `test:money-core`) and section 12 of `tests/mobileParityAuditValidation.test.ts`.

### 10.6 Accounting — `lib/accounting/`

Double-entry general ledger: `Account` (4-digit codes) → `JournalEntry` → `JournalLine`, with `AccountBalance` maintained by `bumpAccountBalance`.

- **ACC-1** — Account codes are resolved through `POSTING_DEFAULTS` (`lib/accounting/postingKeys.ts`) with per-tenant overrides from `AccountingSettings.postingOverrides` (JSON). Never hardcode a 4-digit code in business logic.
- **ACC-2** — `postingKeys.ts` is the single posting-key module: default codes, `buildDedupKey`, `isDuplicateJournalEntry`. (A parallel `POSTING_MAP` in `postings.ts` was dead on arrival and has been deleted — do not resurrect a second key registry.)
- **ACC-3** — A posting plan MUST balance. `buildOriginationPostingPlan` throws on unbalanced debit/credit and on payout legs that do not sum to the disbursed amount. Keep every new posting builder pure and testable the same way.
- **ACC-4** — Statutory accounting is a **plan feature** (Enterprise by default, see §7.4). Tenants without it keep base cash-book behaviour. `postLoanOrigination` checks the subscription and returns `null`; `autoPost*` checks `isPremiumAccountingEnabled` — new posting code MUST respect the same gate.
- **ACC-5** — Auto-generated journal entries MUST set `sourceType`, `sourceId` and `dedupKey` (DB-10). The unique index is the guard; the narration-tag scan in `autoPost.ts` is a legacy fallback for pre-`dedupKey` rows and must not be relied on for new paths.
- **ACC-6** — Cash book (`AccountEntry`) and GL (`JournalEntry`) are **both** written for a money event. They are different ledgers for different audiences; writing only one is a bug.
- **ACC-7** — `autoPost*` functions are fire-and-forget and swallow their own errors by design — a GL failure must never roll back the operational record. That is precisely why they cannot be the *only* place a money event is recorded (ACC-6).
- **ACC-8** — `AccountBalance` is a consolidated tenant-wide cache. Module and branch financial views derive balances from posted `JournalLine` rows filtered by tenant, module, and active branch. Never display `AccountBalance` as a module balance.
- **ACC-9** — Premium approval review changes the approval, underlying journal or bill, account balance and audit in one transaction. A bill becomes unpaid only after its GL journal posts. Level-2 approvals require the configured developer approver role.
- **ACC-10** — Tally voucher exports must fail when the configured `tally_export_max_vouchers` limit is exceeded. Truncating a valid date range silently produces incomplete books.
- **ACC-11** — Cash-book `AccountEntry.type` values that count as cash **in** are `capital_add`, `collection` and `penalty_collection` (DEC-06). Every total that sums the cash book by type (`lib/accounting/summary.ts`, `lib/dashboard/bookTotals.ts`, `classifyCashFlowEntryType`) MUST treat them alike. Penalty income posts to posting key `penalty_income` (default `4200`), `sourceType: 'penalty_settlement'`, dedup key `penalty_collection:<tenant>:<accountEntryId>`.
- **ACC-12** — A Nidhi share subscription reversal requires its linked allotment to be absent or reversed (NIDHI-10).

### 10.7 Auto Finance (hire purchase) — `lib/autofinance/`

- **AF-1** — HP terms come from `buildHpOriginationTerms()` (`lib/autofinance/origination.ts`): flat or diminishing interest, charges recovered from payout, up to two payout legs, hand-loan advances financed inside the HP schedule. Origination MUST use the returned terms rather than recomputing principal/EMI.
- **AF-2** — HP loans are always `frequency: 'monthly'`, and `tenure` comes from the generated schedule length, not from the request body.
- **AF-3** — Financed vehicle, `AutoFinanceDetail`, broker/dealer links and vehicle photos are created in the **same transaction** as the loan. The 4-step wizard is one atomic operation from the operator's point of view.
- **AF-4** — `Vehicle.registrationNo` is unique per `(tenantId, appType)` and normalised to trimmed uppercase before comparison or insert.
- **AF-5** — The allowed-login-window restriction (`checkLoginWindow`) is an Auto Finance field-ops control, applied at token mint (§6.2). Owners (`superadmin`, `developer`) are exempt — keep the carve-out consistent between `lib/auth.ts` and `lib/api/v1-auth.ts`.

### 10.8 Gold loans — `lib/gold/`

- **GOLD-1** — LTV ceilings are RBI-mandated (`validateGoldOrigination`). Exposure is computed across the borrower's **existing** active/pending gold loans and re-validated inside the transaction. Never raise a ceiling from configuration.
- **GOLD-2** — Ornament line values come from `resolveOrnamentLine` / `ornamentTotals`. Weight rules: `0 < netWeight ≤ grossWeight`, both required. When itemised lines exist they are authoritative over the header-level totals.
- **GOLD-3** — A `goldloan`-module origination without collateral is rejected outright — collateral is not optional for the module.
- **GOLD-4** — The applied policy is snapshotted (`RBI_GOLD_SILVER_2025_V1`) onto both the loan and the `GoldLoanCollateral` row, including `maximumLtvPercent`, `appliedLtvPercent` and `exposureForLtv`. Later rate movements never restate an originated pledge.

### 10.9 Chit funds — `lib/chits/`

The most stateful module. A chit group is a fixed-size savings pool: every period each member pays a subscription, one member wins the pot via auction, and the discount they accept is redistributed to the others as dividend.

#### Entities

```
ChitGroup ──┬── ChitMember (ticketNo, ticketShare, hasWon, subscriberStatus)
            │        └── ChitSubscription   one row per member per period (+ baseDueAmount, premiumAmount, deferredDividendAmount, dividendForfeited, goldRateApplied, goldGramsCredited)
            ├── ChitPoolTransaction         within-module ASCA/SHG internal pool loans, repayments, interest & expenses
            └── ChitAuction (period)        (+ calculationBreakdown snapshot, reserveFloorAmount, goldRatePerGram)
                     ├── ChitAuctionWinner  multi-division per-cycle winners (lottery + M auction)
                     ├── ChitBid            (+ idempotencyKey, source: tap|voice|remote)
                     ├── ChitAuctionEvent   (open / extend / winner / close — the room's log)
                     ├── ChitAuctionAttendance, ChitRoomMessage
                     └── ChitSecurity       the gate between winning and being paid (+ guarantorMemberId for internal Jameen lock)
ChitReceipt        every collection, payout and dividend payout
ChitPaymentIntent  borrower-initiated payment awaiting staff approval
```

#### 18 Chit Fund Engines & Per-Tenant Settings — `lib/chits/engineTypes.ts`, `engineCalculator.ts`, `settings.ts`

- **CHIT-31 (18-Engine Taxonomy & Configurable Defaults)** — `ChitGroup.chitEngineType` + `engineConfig` JSON support 18 chit engines across 4 categories (`AUCTION_*`, `BASE_PLUS_PREMIUM`, `FIXED_*`, `PURE_LOTTERY`, `FIXED_ROTATION`, `NEED_BASED_CONSENSUS`, `MICRO_DAILY_COLLECTION`, `GOLD_*`, `FESTIVAL_COMMODITY`, `HYBRID_SPLIT_PHASE`, `ASCA_SHG_REVOLVING`, `CUSTOM_MANUAL_SCHEDULE`), all 6 foreman compensation modes, 7 frequencies (`frequency.ts`), and 7 collateral types (`CHIT_SECURITY_TYPES`). Per-tenant enable/disable lists (`chit_enabled_types`) and per-type default rules (`chit_type_defaults`) are managed via **Settings → Chit Types** (`lib/chits/settings.ts`, `/api/v1/chits/settings`). Untouched tenants default strictly to `['AUCTION_STANDARD', 'PURE_LOTTERY', 'FIXED_ROTATION']` (**STABLE-2**), and both `createChitGroup` and `POST /api/v1/chits` call `assertChitEngineTypeEnabled()`.
- **CHIT-32 (Calculation Transparency & Member Dividend Ledger)** — `calculateChitPeriodEngine()` derives all engine-specific payouts, reserve floors (`R_t = (x% * V) * (N - t + 1)`), multi-division discount pools, base+premium collection pools, gold weight credits (`g_t = S_t / R_t`), and ASCA profit shares on the server (**STABLE-8**). `finalizeAuctionInTx()` persists an immutable JSON `calculationBreakdown` snapshot on `ChitAuction`. `buildChitGroupDividendLedger()` (staff) and `buildMemberChitDividendStatement()` (customer portal, scoped strictly to requesting `customerId`) in `lib/chits/memberDividendLedger.ts` serve authoritative post-chit and per-member dividend statements (`/api/v1/chits/[id]/ledger`, `/borrower/dashboard`, `/borrower/chits`). `computeSubscriptionBalances()` avoids double-subtracting `dividendAmount` under `ADJUST_NEXT_DUE`. Template what-if previews run through `simulateChitLifecycle()` (`lib/chits/simulator.ts`) via `simulateChitTemplateAction()`, keeping client explainer modals strictly presentation-only (**STABLE-8**).
- **CHIT-33 (`SCOPE-17` Module Isolation)** — Spec §5 cross-module lending/chit coupling (Lending Bridge Loans, Loan EMI Auto-Settlement, and combined Microlending+Chit route sheets) is intentionally **excluded** so lending modules and `chitfunds` remain strictly isolated under `SCOPE-17`. Within-module internal guarantor locks (`ChitSecurity.guarantorMemberId` Jameen hold) and `ASCA_SHG_REVOLVING` pool lending (`ChitPoolTransaction`) stay strictly within `appType: 'chitfunds'`.
- **CHIT-34 (Multi-Tenant GroupCode, Cash-Only Float & Isolation Hardening)** — `ChitGroup.groupCode` is unique per tenant via `@@unique([tenantId, groupCode])` (never globally `@unique`). All chit collection, prize payout, penalty settlement, and receipt reversal paths follow **MONEY-17** (only `paymentMode === 'cash'` touches branch physical float) and use atomic inside-transaction state claims for auction finalization and receipt reversals. All lending web routes, portal labels, Flutter routes/notifications, and lending/NACH/bureau APIs reject or hide under `chitfunds`; `superadmin|developer` gates chit-type configuration writes (`/api/v1/chits/settings`, `saveChitTypesConfigAction`); and `registered` chits never auto-bypass prize security.

#### Auction arithmetic — `calculateChitAuction()`

```
bidDiscount   = chitValue − prizeAmount
commissionBase= commissionBasis === 'CHIT_VALUE' ? chitValue : bidDiscount
commission    = commissionBase × commissionPct%          (foreman's income)
gstAmount     = commission × gstPct%
distributable = max(0, bidDiscount − commission)
eligible      = dividendPolicy === 'NON_WINNERS_ONLY' ? max(1, totalMembers−1) : totalMembers
dividend      = floorTo(dividendRounding, distributable / eligible)   per ticket
roundingIncome= distributable − dividend × eligible                   (foreman's income)
```

- **CHIT-1** — All auction money is derived by `calculateChitAuction()`. Never recompute a dividend, commission or bid discount at a call site.
- **CHIT-2** — Guards are absolute: `chitValue > 0`, `0 < prizeAmount ≤ chitValue`, `totalMembers > 0`, `commissionPct ≥ 0`, `gstPct ≥ 0`.
- **CHIT-3** — Dividend is rounded **down** to `dividendRounding`, and the remainder becomes `roundingIncome` — foreman income, not a rounding error. It must be recorded, never discarded, or the group's books will not balance.
- **CHIT-4** — Per-member dividend is scaled by `ticketShare`. Fractional tickets are real: a half ticket receives half the dividend. Never assume one member equals one ticket.

#### Configuration enums — `lib/chits/types.ts`, validated by `validateChitConfig()`

| Setting | Values |
|---|---|
| `auctionType` | `open_manual`, `open_live`, `sealed`, `lottery`, `fixed_rotation` |
| `tieBreakRule` | `EARLIEST_BID`, `LOTTERY_AMONG_TIED`, `MANUAL_FOREMAN_PICK` |
| `dividendPolicy` | `ALL_MEMBERS`, `NON_WINNERS_ONLY`, `NON_PRIZED_ONLY`, `NONE` |
| `dividendDistribution` | `ADJUST_NEXT_DUE`, `CASH_PAYOUT`, `ACCUMULATE`, `DEFERRED_BONUS_POOL`, `NONE` |
| `commissionBasis` | `BID_DISCOUNT`, `CHIT_VALUE` |
| `winnerInterestType` | `NONE`, `FIXED`, `PERCENT` |

- **CHIT-5** — Every enum above is validated by `validateChitConfig()` before persistence. Adding a value means adding it to the array in `types.ts` **and** the validator. An unvalidated string reaching the calculator silently changes how money is split.

#### Bidding — `placeChitBid()` (`lib/chits/bidService.ts`)

The single entry point for both the staff web action and the mobile route. Checks, in order:

1. Idempotency: an existing bid for `(auctionId, idempotencyKey)` is returned as-is.
2. Auction not locked (`confirmed`, `paid`, `cancelled` reject).
3. `lottery` / `fixed_rotation` groups reject bids entirely — those use the draw action.
4. Member has not already won; `subscriberStatus === 'active'`.
5. `assertValidPrizeAmount()` — enforces the discount floor and ceiling.
6. Live rooms only: sync bells, require an open room, apply anti-snipe extension.
7. Bid increment: must exceed the current highest by `bidIncrement`, **except** an exact-at-cap bid, which is always accepted so cap ties can form.

- **CHIT-6** — The bid floor is `effectiveMinDiscountPct()`: an explicit `minDiscountPct` always wins; otherwise the floor is `commissionPct` unless `bidStartAtCommission === false`. This is the single source of truth and has four consumers — the hard validator, automated floor/template computation (`computeAutomatedBidBounds`), the customer live-state builder, and the staff live-room poll. If they disagree, staff and customers see different "starting bid" numbers for the same auction.
- **CHIT-35 (Automated Reverse Bid Bounds & Monotonic Direction)** — `computeAutomatedBidBounds()` (`lib/chits/validation.ts`) computes `startingDiscount`, `startingPrize`, strictly downward `nextValidPrize`, and premade quick-bid options; `placeChitBid()` enforces `assertMonotonicBidDirection()` on all non-sealed auctions even when `bidIncrement` is `0`/`null` (allowing exact cap ties). Web auction server actions (`app/(dashboard)/[module]/chits/actions.ts`) execute via `wrapChitAction()` and strip `Decimal`s to numbers so expected rejections return `{ ok: false, error }` cleanly instead of triggering Next.js production `Minified React error #441`.
- **CHIT-36 (Live Room Voice & Text Chat)** — `ChitRoomMessage` stores `messageType` (`'text' | 'voice'`), `audioUrl`, and `audioDurationSec`. Both staff (`postRoomVoiceMessage`, `/api/v1/chits/[id]/auctions/[auctionId]/messages`) and enrolled borrower routes (`/api/v1/borrower/chits/[id]/auctions/[auctionId]/messages`, `/borrower/chits/[id]/auctions/[auctionId]`) stream voice notes and live transcripts; `/api/files/[...path]` authorizes borrower bearer/cookie access only for `visibility === 'public'` `ChitRoomMessage.audioUrl` records in enrolled chit groups (`lib/fileAccessPolicy.ts`).
- **CHIT-37 (Type-Specific Collateral Fields & Documents)** — `lib/chits/securityTypes.ts` defines the canonical 7 `CHIT_SECURITY_TYPES`, normalizes legacy aliases (`guarantor`, `cheque`, `gold`, `property`, `fd`), and governs which fields (`guarantorMemberId`, `securityValue`, `guarantorName`, `guarantorPhone`, `details`) and document upload types (`ALLOWED_SECURITY_DOCUMENT_TYPES`) apply per type across Web (`AuctionDetailClient`, `submitChitSecurity`), API v1 (`/security`, `/security/documents`), and Mobile (`chit_detail_screen.dart`), clearing inapplicable fields (`guarantorMemberId = null`, etc.) when changing collateral types.
- **CHIT-38 (Per-Period Settlement & Cash-in-Hand PDF Report)** — `buildChitPeriodReportData()` (`lib/chits/periodReport.ts`) and `ChitPeriodReportPDF` (`lib/chits/periodReportPdf.tsx`) serve per-period PDF statements via `/api/chits/[id]/auctions/[auctionId]/report`, `/api/v1/chits/[id]/auctions/[auctionId]/report`, `/api/borrower/chits/[id]/auctions/[auctionId]/report`, and `/api/v1/borrower/chits/[id]/auctions/[auctionId]/report` using server-computed engine math (`STABLE-8`), showing Foreman Commission separately from gross discount share (`bidDiscount / N`), Net Member Installment (`Base - Net Dividend`), Winner's Period Installment deduction (`Net Payable in Winner's Hand`), pool money-flow reconciliation, cash denominations, collateral gate, bid register, minutes, and member-by-member period ledger.
- **CHIT-39 (WhatsApp Chat Export Import & Signed Invite Onboarding)** — `lib/chits/whatsappImport.ts` parses WhatsApp `_chat.txt` / `.zip` exports (`extractWhatsAppTxtFromUpload`, `parseWhatsAppChatExport`) and pasted CSV/text rosters (`parseChitRosterText`), and `importRunningChitGroup()` creates mid-running chit groups with historical `completedPeriods`, past winners, opening arrears, and signed/verified agreements in one transaction (`POST /chits/import`, `parseWhatsAppImportAction`, `importRunningChitGroupAction`). `lib/chits/inviteToken.ts` mints HMAC-SHA256 invite tokens (`createChitInviteToken`, `verifyChitInviteToken`) for `/join/[groupCode]` (`/api/chits/invite`) so WhatsApp group members verify by phone OTP and self-enroll up to `totalMembers` without manual entry.
- **CHIT-40 (24×7 Persistent Multi-Member Chit Group Chat & Live Auction Room)** — `ChitGroup` stores `roomChatMode` (`open | announcements_only | auction_live`) and `pinnedAnnouncement`, while `ChitRoomMessage` scopes messages to `chitGroupId` (nullable `auctionId`), quote-replies (`replyToId`), and rich event cards (`bid_event`, `settlement_card`, `payment_reminder`). `lib/chits/groupRoom.ts` (`buildGroupRoomState`, `postGroupRoomMessage`, `postRoomBidEvent`, `postRoomSettlementCard`), `placeChitBid()`, and `finalizeAuctionInTx()` power continuous member-and-staff rooms across `/chits/[id]/room`, `/borrower/chits/[id]/room`, `/api/chits/[id]/room`, `/api/borrower/chits/[id]/room`, `/api/v1/chits/[id]/room`, `/api/v1/borrower/chits/[id]/room`, and Flutter `ChitGroupRoomScreen` (enforcing `announcements_only` server-side via `canMemberPostInRoom()`, scoping voice clip access via `lib/fileAccessPolicy.ts` on both `chitGroup` and `auction.chitGroup`).
- **CHIT-41 (Persisted Cash Denomination Breakdown & 6-Language Unicode PDF Reports)** — `ChitReceipt.cashDenominationsJson` persists `{500,200,100,50,20,10}` note counts across `releaseChitPrizePayout()`, `updatePayoutDenominationsAction`, `/api/v1/chits/[id]/auctions/[auctionId]/payout`, and Flutter `_showPayoutReleaseSheet`, validating note sum `<= payout amount` (`lib/chits/denominations.ts`), and `buildChitPeriodReportData()` automatically hydrates saved receipt denominations (with `?d500=...` query-param override). `lib/reports/pdfFonts.ts` bundles static Noto Sans TTF fonts (`public/fonts/pdf/`) with multi-script fallback and real `₹` glyph rendering across `ChitPeriodReportPDF`, `CollectionReportPDF`, and `TableReportPDF` in all 6 languages (`en`, `ta`, `hi`, `te`, `kn`, `ml`) via `?lang=` override or tenant default (`getCurrentLanguage`).
- **CHIT-7** — Bids are placed only through `placeChitBid()`. Never write a `ChitBid` row directly.
- **CHIT-8** — Mobile and web bid submissions MUST carry an `idempotencyKey`. Retrying a bid on a flaky connection must not create a second bid.

#### Live auction rooms (`auctionType: 'open_live'`) — `lib/chits/liveAuction.ts`, `bell.ts`

Deliberately a **polling** architecture — 2–3 second client polls, no sockets or SSE. Room state: `scheduled → open → extended → closed`.

- **CHIT-9** — The room closes **lazily**, on the first request after expiry, and `closeRoomIfExpired()` re-reads its own row inside the caller's transaction so two concurrent requests cannot double-close. Never close a room from a client timer.
- **CHIT-10** — Anti-snipe: a bid landing within the final `autoExtendSeconds` pushes `biddingClosesAt` forward by that many seconds and records an `extend` event. A room that can be sniped is not a fair auction.
- **CHIT-11** — The bell countdown ("going once / twice / sold") resets on every new bid (`bellAnchorAt`, `bellsRung`) and on every room open.
- **CHIT-12** — **The room never moves money.** It opens, accepts bids, extends and closes. Winner selection and settlement are the confirm/draw flow. Keep that separation.

#### Winner selection and finalisation — `finalizeAuctionInTx()`

- **CHIT-13** — The winning bid is the highest `bidDiscount`, tie-broken by earliest `bidTime` (`getWinningBid`). When `tieBreakRule === 'LOTTERY_AMONG_TIED'` and `getTopBids()` returns more than one, the winner MUST come from a `lottery.ts` draw and the draw evidence MUST be stored on the auction minutes.
- **CHIT-14** — `finalizeAuctionInTx()` is the only finaliser — shared by the web confirm/draw actions, the mobile routes, and the period-1 foreman auto-resolution. In one transaction it: demotes any previous winner, marks the winning bid, sets the auction `confirmed` / `payoutStatus: security_pending`, flags the member `hasWon`, records a `winner` event, **creates a pending `ChitSecurity` row**, distributes dividend, applies winner interest, and writes a chit audit row.
- **CHIT-15** — **Finalisation never pays the prize.** It sets `payoutStatus: 'security_pending'` and stops. Any code path that pays a winner without passing the security gate is a defect.
- **CHIT-16** — Auction minutes are generated (`generateAuctionMinutes`) and persisted for every finalisation. For registered chits these are a statutory record, not a UI nicety.

#### The payout gate

- **CHIT-17** — `assertCanReleasePrizePayout()` must pass before any prize money moves: auction status in `confirmed | payout_pending`, `securityStatus === 'approved'`, `payoutStatus === 'ready'`, a winner, a positive prize amount, and no blocking internal guarantor lock (`activeGuaranteeLock` — Jameen hold on `ChitSecurity.guarantorMemberId` when the guaranteed member still has unpaid overdue periods). Call it — do not re-implement the condition.
- **CHIT-18** — `releaseChitPrizePayout()` refuses to post twice: it first looks for an existing `AccountEntry` on `(auctionId, 'chit_auction', 'chit_payout')` and throws if found. It then writes the receipt, the cash-book entry, and debits the branch pool via `chitPayoutFromBranch`.

#### Dividend distribution — `applyDividendDistribution()`

| Mode | Effect |
|---|---|
| `ADJUST_NEXT_DUE` | Credits the **next** period's subscription: `dividendAmount +=`, `dueAmount −=`. No cash moves. |
| `ACCUMULATE` | Records `dividendAmount` on the current period. No cash moves, no due change. |
| `CASH_PAYOUT` | Records the accrual **and** moves cash: receipt + `AccountEntry` + `chitPayoutFromBranch`. |
| `DEFERRED_BONUS_POOL` | Accrues into `deferredDividendAmount` (maturity bonus pool released at completion for non-defaulting members). No cash moves mid-cycle. |
| `NONE` | Records zero dividend distribution (used by fixed-chart / lottery / gold / commodity / pooled modes without cash dividends). |

- **CHIT-19** — `ADJUST_NEXT_DUE` only ever touches subscriptions that are `status != 'paid'`. Never reduce a due a member has already settled.
- **CHIT-20** — Only `CASH_PAYOUT` moves cash. If you add a distribution mode, decide explicitly which side of that line it sits on.

#### Winner interest — `applyWinnerInterest()`

A member who has taken the pot early may owe extra per remaining period.

- **CHIT-21** — The window is `wonPeriod + 1 … min(totalMembers, wonPeriod + winnerInterestPeriods)`. It never extends past the group's last period, and never touches the period they won in.
- **CHIT-22** — It increments **both** `interestAmount` and `dueAmount`, and only on subscriptions that are not yet `paid`. Incrementing one without the other silently loses or invents money.

#### Subscription collection — `collectChitSubscriptionPayment()`

- **CHIT-23** — Two modes: `ADD_PAYMENT` (delta) and `SET_TOTAL_PAID` (absolute). The posted amount is always `receivedDelta`, which must be `> 0`. Never post the raw input amount — under `SET_TOTAL_PAID` that would double-count everything paid so far.
- **CHIT-24** — One collection writes: subscription update, `ChitReceipt`, `AccountEntry`, and a branch pool credit. All in the caller's transaction.
- **CHIT-25** — Receipt numbers come from `generateChitReceiptNo(tx, …)`, which is branch- and type-aware. Never format a receipt number by hand.

#### Group lifecycle

Group: `draft → registered → active → suspended | cancelled | closed`.
Member: `active | defaulted | substituted | removed | closed | vacant`.
Auction: `pending → notice_sent → in_progress → completed → confirmed → payout_pending → paid | cancelled`.
Payout: `not_ready → security_pending → ready → paid`.
Security: `pending → submitted → verified → approved | rejected`.

- **CHIT-26** — Status strings come from the `CHIT_*_STATUS` constants in `lib/chits/status.ts`. Never inline a status literal.
- **CHIT-27** — Activation is gated by `validateChitGroupActivation()`. For `chitType: 'registered'` this requires registration number, registration date, registrar office, by-law number, commencement certificate, approved bank and foreman name — plus ticket integrity (every member ticketed, no duplicates, distinct count equals `totalMembers`), all agreements signed/verified, and exactly one foreman ticket where applicable. Never bypass it to "activate a group quickly"; for a registered chit these are legal preconditions.
- **CHIT-28** — Foreman commission is capped by `foremanCommissionCapPct` (`assertValidCommissionPct`), and bid discount by `maxDiscountPct`. Both are statutory ceilings for registered chits.
- **CHIT-29** — Chit access control uses `lib/chits/access.ts` (`canViewChits`, `canAdminChits`, `canConductChitAuction`, `canCollectChits`, `canApproveChitSecurity`, `canReleaseChitPayout`, `scopedChitGroupWhere`). Security approval is deliberately a *different* capability from collection — do not collapse them. Custom Staff / Foreman roles (`CustomRole` + `User.staffPermissions` + `lib/staffPermissions.ts`) extend `User.role === 'agent'` additively per `ROLE-3`; untouched agents (`staffPermissions == null`) keep exact baseline restrictions (`STABLE-2`).
- **CHIT-30** — Every chit state change writes a `createChitAudit()` row inside the same transaction.
- **CHIT-31** — **Multi-ticket customer enrollment**: A single `Customer` may hold multiple `ChitMember` ticket rows within the same `ChitGroup` (`@@index([chitGroupId, customerId])`, no unique `(chitGroupId, customerId)` constraint). Member-facing portals (`getMyChitMemberships`, `findOwnLiveAuction`, `buildGroupRoomState`) always resolve by explicit `memberId` or prefer an unprized active ticket first (`orderBy: [{ hasWon: 'asc' }, { memberNumber: 'asc' }]`).
- **CHIT-32** — **Multiple Foremen & Foreman Portal**: A `ChitGroup` supports multiple assigned foreman logins via `ChitGroupForeman` (`@@unique([chitGroupId, userId])`), managed by Admin/Superadmin. Foremen/staff with `canAccessForemanPortal` or `canViewChits` access `/[module]/foreman` scoped strictly to their tenant/branch and `ChitGroupForeman` assignments.

### 10.10 NPA classification & provisioning — `lib/npa/`

RBI IRACP asset classification. Runs nightly per tenant via `/api/cron/npa-classify`.

#### The ladder — `determineCategory()`

| Days overdue | Category |
|---|---|
| 0 | `standard` |
| 1–30 | `sma_0` |
| 31–60 | `sma_1` |
| 61–90 | `sma_2` |
| 90+ | NPA — sub-category by **time since first NPA classification**: ≤365d `sub_standard`, ≤730d `doubtful_d1`, ≤1095d `doubtful_d2`, else `doubtful_d3` |

`loss` and `written_off` exist as categories but are not reached by the automatic ladder — they are set by explicit business decision.

- **NPA-1** — The overdue clock starts at the **oldest unpaid instalment's due date** (`calculateMaxOverdueDays`), not the most recent. A partially paid instalment still counts as overdue unless `receivedAmount >= dueAmount`.
- **NPA-2** — Once a loan is classified NPA, `npaClassifiedAt` is set **once** and drives the doubtful sub-category ladder thereafter. Do not restamp it on subsequent runs — that would reset a 3-year-old doubtful asset to sub-standard.
- **NPA-3** — A loan at `sub_standard` or worse also moves `Loan.status` to `npa`.
- **NPA-11** — **Gross NPA for reporting includes SMA (D2, NPA-01)**: Gross NPA outstanding = Σ outstanding of `GROSS_NPA_CATEGORIES` (`sma_0..2`, `sub_standard`, `doubtful_d1..3`, `loss`, `written_off`; `lib/npa/npaClassifier.ts`). Gross NPA ratio = that ÷ Σ `max(0, totalPayable − totalCollected)` over every non-deleted loan in scope (tenant, module, branch). `getNpaSummary` (mobile) and the NPA classification report (web) both use this definition.

#### Provisioning — `calculateProvisioning()`

| Category | Secured | Unsecured |
|---|---|---|
| `standard`, `sma_0/1/2` | 0.40% | 0.40% |
| `sub_standard` | 15% | 15% |
| `doubtful_d1` | 25% | **100%** |
| `doubtful_d2` | 40% | **100%** |
| `doubtful_d3`, `loss`, `written_off` | 100% | 100% |

- **NPA-4** — For MFI tenants every loan is unsecured; `isSecured` exists for NBFC clients. The default is `false` — the conservative direction. Never default it to `true`.
- **NPA-5** — A `LoanProvisioning` snapshot is written **every run, for every loan**, changed or not, keyed `(loanId, snapshotDate)` and upserted. The provisioning report reads snapshots, not live loan state, so a missing snapshot is a hole in the balance sheet.
- **NPA-6** — `NpaHistory` and `LoanProvisioning` are immutable/undeletable (DB-2, DB-3). Corrections are new rows.

#### Upgrade

- **NPA-7** — An NPA loan returns to `standard` only after **3 consecutive clean instalments** (`checkUpgradeEligibility`), and only by **explicit admin action** (`upgradeNpaToStandard`). Never automate the upgrade. `upgradeNpaToStandard` re-checks eligibility itself — never call it behind an unchecked UI toggle.
- **NPA-8** — Upgrade clears `npaClassifiedAt`, resets provisioning to standard, and writes an `NpaHistory` row with `triggeredBy: 'manual_admin'` and the acting user.

#### Batch behaviour

- **NPA-9** — Per-loan failures are caught and counted; the sweep continues. One bad loan must never abort a tenant's nightly classification (CRON-4).
- **NPA-10** — The classification sweep reads across all modules for the tenant by design (a tenant's balance sheet is not per-module). It is one of the SCOPE-9 exceptions and must stay annotated as such.

---

### 10.11 Nidhi secured lending evidence

- **NIDHI-LEND-1** — The sandbox secured-lending evidence read resolves the member through the authoritative membership service using current tenant, app, branch and staff appointment. For an FD it also requires the same member's active, unexpired, fully funded account, validates the approved contract snapshot and derives principal from effective unreversed ledger events. The evidence read makes no collateral reservation. A quote remains blocked until approved loan terms and authoritative collateral and lien controls are available.

---

## 11. Background jobs

Endpoints under `app/api/cron/`: `accrue-penalties`, `dunning`, `npa-classify`, `nach-present`, `send-reminders`, `send-reports`, `reports`, `recompute-balances`, `subscription-reminders`, `trial-expiry`, `chit-auction-reminders`, `gps-purge`, `affiliate-sync`. Standalone Zolo Nidhi CI does not schedule these endpoints. Any required schedule belongs to the host.

- **CRON-1** — Every cron route starts with `authorizeCron(req)`.
- **CRON-2** — Cron jobs MUST be **idempotent**. They will be re-run — manually, by retry, by overlapping schedules. Covered by `npm run test:e2e-cron`.
- **CRON-3** — Use `CronLock` for jobs that must not overlap.
- **CRON-4** — A cron job MUST NOT abort the whole tenant sweep on one tenant's or one record's failure. Log, continue, report a summary (`{ processed, changed, errors }` is the established shape).
- **CRON-5** — Tenant-wide sweeps legitimately omit `appType`; annotate them (SCOPE-9).
- **CRON-6** — Reminder jobs stamp what they sent (`reminder1DayAt`, `reminder1HourAt` on `ChitAuction`) so a re-run does not re-notify. Rescheduling clears those stamps deliberately — see `rescheduleAuctionInTx`.

---

## 12. Notifications

Two separate systems with different audiences, guarantees and gates. Do not mix them up.

### 12.1 Customer-facing — `notify()` in `lib/notify/events.ts`

Reaches borrowers on SMS, WhatsApp, email and push. Events: `payment_received`, `payment_due_reminder`, `loan_disbursed`, `loan_overdue`, `loan_closed`, `penalty_accrued`, and six `chit_*` events.

Dispatch order, per call:

1. **Subscription gate** — `TenantSubscription.whatsappSmsEnabled`. Off ⇒ no SMS/WhatsApp at all.
2. **Per-event gate** — AppSetting `notify_event_<event>` (default on).
3. **Global gate** — AppSetting `whatsapp_sms_active` (default on).
4. **Template resolution** — `NotificationTemplate` rows for `(tenantId, name=event, channel, lang)`, falling back to the requested language, then `en`, then the hardcoded `MESSAGES` map. Inactive templates are skipped.
5. **WhatsApp first, SMS on failure** — a failed or unconfigured WhatsApp send falls through to SMS. They are alternatives, not duplicates.
6. **Push** — only when a push template exists and the customer is linked to a `User`.
7. **Email** — independent of the SMS/WhatsApp path; sent whenever an address is supplied.

- **NOTIF-1** — `notify()` is fire-and-forget and **never throws**. Notification failure must never roll back or fail a money operation. Call it *after* the transaction commits, never inside it.
- **NOTIF-2** — Never call a provider SDK from a route handler or action. Go through `notify()` and the channel adapters in `lib/notify/channels/`.
- **NOTIF-3** — A new event means: add the `EventKey`, a message in `MESSAGES` (at minimum `en`), and a `WA_TEMPLATES` entry — and register the WhatsApp template in the provider dashboard, or WhatsApp sends will fail and silently fall back to SMS.
- **NOTIF-13** — `NotificationLog` delivery attempts are stamped with `appType` and `branchId` (resolved automatically from the loan/customer meta). Delivery logs are scoped to the active module and branch (`listNotificationLogs`); legacy unscoped records (`appType: null`) are hidden from module views (SCOPE-17.6 precedent).

### 12.2 Staff-facing — `notifyUser()` / `notifyApprovers()` in `lib/notify/`

Creates in-app `SystemNotification` rows and pushes to devices via FCM.

- **NOTIF-4** — Notifications are **always per-user**: a role broadcast fans out into one row per matching user, each with its own read state. Never write a single shared "role row" — one user reading it would mark it read for everyone.
- **NOTIF-5** — `notifyUser()` returns the number of users reached so callers can detect a broadcast that landed on nobody and fall back rather than dropping it.
- **NOTIF-6** — `notifyApprovers()` is the only correct way to raise an approval. It notifies admins on the **record's** branch, unbranched admins, and — only when the filer is an **agent** — the admins of that agent's own branch. Superadmins are always notified tenant-wide. There is **no** all-admin fallback: when no admin matches, that is logged and the superadmins carry it. Both removed widenings sent one branch's approvals to another branch's bell, for records the recipient's queue (scoped by SCOPE-3) would not even open — a superadmin files for every branch, so honouring a non-agent filer's branch pinged their branch's admin about all of them, and the fallback sprayed customer names and amounts tenant-wide.
- **NOTIF-7** — This wider *reach* never widens *visibility*. Who can SEE a record stays pinned to `branchScopeWhere` (SCOPE-3, SCOPE-10).
- **NOTIF-12** — The bell honours the branch switcher. `buildSystemNotificationWhere` (`lib/notificationVisibility.ts`) filters a **superadmin/developer**'s own rows to the active branch + unbranched rows, because NOTIF-6 fans them out tenant-wide at write time; All Branches (`null`) shows every row. Branch staff are scoped at write time, so their own rows stay unfiltered — filtering them would drop an agent's cross-branch ping to their own admin. `tests/approvalNotifications.test.ts` guards both cases.
- **NOTIF-8** — Both helpers swallow their own errors per stage (recipient resolution, in-app write, push dispatch) so one broken channel cannot take down the others.
- **NOTIF-9** — Creating an `ApprovalRequest` and notifying approvers are **one step**. Every `approvalRequest.create` is paired with a `notifyApprovers()` call on the same path, unconditionally — never gated on the entity type, the request type, or how the request arrived. A request the queue holds but nobody was told about is invisible until someone happens to open the Approvals page. `tests/approvalNotifications.test.ts` guards the pairing.
- **NOTIF-10** — Pass `branchId` (the record's branch), `requesterBranchId` (the filer's) and `requesterRole` as three separate values. Collapsing the two branches with `||` silently drops the admins of whichever branch lost; omitting the role makes the filer's branch inert, since it only widens the fan-out for an `agent`.
- **NOTIF-11** — Push (FCM) is **per-deployment configuration, not code**: without `FIREBASE_SERVICE_ACCOUNT_BASE64` server-side, `sendPushToUsers` is a documented no-op, and without `NEXT_PUBLIC_FIREBASE_*` + `NEXT_PUBLIC_FIREBASE_VAPID_KEY` no browser ever registers a `DeviceToken`. The in-app bell (30s poll) is then the only live channel. Verify both before diagnosing a missing notification as a code bug.
- **NOTIF-14** — A staff notification is created ONLY through `notifyUser()` / `notifyApprovers()`. A bare `prisma.systemNotification.create` writes the bell row but never pushes, and a row with neither `targetUserId` nor a role matching `buildSystemNotificationWhere` is invisible to everyone. Platform-level module/branch-request rows and the GPS idle alert are the only remaining direct writers (deliberately untouched: not per-tenant microlending staff events). `tests/staffNotifications.test.ts` guards the migrated sites.
- **NOTIF-15** — Push shape. **Android is sent data-only** (no `notification` block): with one, the OS draws the notification itself while the app is closed — no logo, no Approve/Reject buttons. The background handler (`NotificationActionService.showBackgroundNotification`) draws both. iOS/web keep the `notification` block. `imageUrl` must be a real `https://` URL (`validImageUrl`): an icon name or relative path makes FCM answer `invalid-argument`, which fails the whole batch and **prunes the tokens** — the device then never receives another push.
- **NOTIF-16** — **Actionable means the server said so.** A push/row is actionable (Approve/Reject buttons) only for a still-pending request the recipient may decide: `notifyApprovers` sets `data.actionable` + `approvalId` and appends `?id=<approvalId>` to the link; `GET /api/v1/notifications` returns `approvalId`, `approvalStatus` (`pending`/`handled`) and `canAct` per row (`lib/notificationApprovalState.ts`). Clients render those flags and never infer approval-ness from the words in a title (that matched "Request approved" result notices and showed agents buttons they cannot use). Approve from the shade runs in-place in a background isolate (falls back to opening the request on any failure; 404/409 = "already handled"); Reject always opens the app so a reason can be typed.
- **NOTIF-17** — Scheduled staff alerts are **digests** (`lib/notify/staffAlerts.ts`): EMIs due tomorrow/today (`send-reminders` cron), newly overdue + periodic overdue summary + new penalties (`accrue-penalties` cron), one row per agent / branch admin set / tenant superadmin per run — never one per instalment. Each is idempotent through `SystemNotification.dedupeKey`, switchable per tenant via AppSetting `staff_notify_<event>` (default on), and the overdue-summary cadence is AppSetting `staff_overdue_digest_days` (default 7). Single-payment alerts (`notifyPaymentReceived`) go to the customer's agent unless they took the payment, plus admins on paths that notified nobody (borrower self-pay, UPI self-pay). Figures are formatted server-side and shipped in `params` (STABLE-8).
- **NOTIF-18** — Notification copy is i18n by key: `SystemNotification.titleKey/messageKey/params` (nullable, additive — null = legacy row) travel to the clients, which render `notif.staff.*` in the device language and fall back to the stored English `title`/`message`. New keys ship in all six locales in web `notifications.staff_*` and mobile `app_strings.dart` (STABLE-5).

---

## 13. Cross-cutting concerns

| Concern | Where | Rule |
|---|---|---|
| **PII** | `lib/pii.ts` | **SEC-1** — Aadhaar, PAN and equivalent personal identifiers are encrypted at rest (`encryptField`/`encryptAadharNumber`) and masked in any UI, API response or export (`maskAadharNumber`, `maskPan`). Business company PAN is not masked. Never log raw PII; `redactPii()` in `lib/audit.ts` before writing audit values. |
| **Audit** | `lib/audit.ts`, `AuditLog`, `createChitAudit` | **SEC-2** — Every state change to a loan, customer, user, payment, chit or setting writes an audit row **inside the same transaction** as the change. |
| **Files** | `lib/fileUpload.ts`, `lib/fileAccessPolicy.ts` | **SEC-3** — Uploads are validated and re-encoded via `sharp`; downloads are authorized by `fileAccessPolicy`, never served by raw path. |
| **Rate limits** | `lib/rateLimit.ts` | **SEC-4** — MySQL-backed `checkRateLimit` is the production implementation. The in-memory fixed-window store is test-only. |
| **i18n** | `i18n/*.ts` (en, ta, hi, te, kn, ml) | **I18N-1** — No user-facing string is hardcoded in a component. Add the key to `i18n/en.ts` first; `npm run i18n:check` reports gaps. **I18N-2** — A key lands in **all six** locales in the **same commit**; an English value copied into `ta.ts` is a missing translation, not a translation. **I18N-3** — `npm run i18n:scan` lists literal English still sitting in JSX; the count is a debt figure that must go down, never up. Options, status labels, table headers, placeholders, `title`/`aria-label` and toast text are user-facing. |
| **Config** | `lib/env.ts`, `lib/config.ts`, `AppSetting` | **CFG-1** — Per-tenant behaviour is an `AppSetting` read via `getSetting()` (cached, invalidated by `setSetting()`), **not** an env var. Env vars are per-deployment only. |
| **Feature flags** | `lib/features.ts` | **CFG-2** — Behaviour flags live here and default **off**, so an existing tenant is never affected by a new flag landing. Billable capabilities live on `TenantSubscription`, not here. Register every UI-reachable flag in `FEATURE_FLAG_KEYS`. |
| **Logging** | `lib/logger.ts` | **LOG-1** — Use `logger`. Legacy `console.*` calls exist; do not add more. Never log secrets, tokens or PII. |

---

## 14. Testing & quality gates

Tests are **`tsx` scripts using `node:assert/strict`**, run via npm scripts. There is no Jest/Vitest. Playwright covers UI e2e.

```
tests/                    unit + integration (tsx scripts)
tests/e2e-business/       business-flow integration against a real DB
tests/e2e/, e2e/          Playwright UI
```

Key commands:

| Command | Scope |
|---|---|
| `npm run typecheck` | `tsc --noEmit` — must be clean |
| `npm run test:ci` | 17 suites: repayments, **calculation logic**, calculator, interest-only, roles, branch scoping, approvals, security, **money-core**, **routing-core** |
| `npm run test:calc` | 184 declarative money cases + the HTML page. Formulas: `docs/CALCULATION_LOGIC.md`. For a non-Claude agent: `tests/calc/AGENT_RUNBOOK.md` |
| `npm run test:money-core` | Origination integrity, atomicity, posting/dedup, contract numbering, wallet float |
| `npm run test:routing-core` | Proxy public paths, module routing, subscription lifecycle, file-upload safety |
| `npm run test:full-regression` | CI set + parity, RBAC, autofinance, dashboard |
| `npm run test:e2e-final` | Full business e2e + UI critical path |
| `npm run test:chits` / `test:gold` | Module suites |
| `npm run test:coverage` | c8 thresholds: 40% lines/statements, 45% functions, 60% branches |

- **TEST-1** — A change to money logic MUST ship with a test asserting the numbers. `tests/originationPosting.test.ts` is the model: pure function, exact expected values, an assertion that invalid input throws.
- **TEST-2** — Write logic as a **pure function in `lib/`** so it can be tested without a database. If a rule can only be tested by standing up MySQL, it is in the wrong place. `calculateChitAuction`, `calculateProvisioning`, `determineCategory`, `buildOriginationPostingPlan`, `effectiveMinDiscountPct` are all pure for exactly this reason.
- **TEST-3** — A bug fix MUST add the test that would have caught it, in the same commit.
- **TEST-4** — New npm test scripts MUST be reachable from `test:ci` or `test:full-regression`. **An unreferenced test script does not exist** — 24 of them were orphaned at one point, including every origination and wallet test. Verify reachability, do not assume it.
- **TEST-5** — Standalone CI (`.github/workflows/nidhi-ci.yml`) checks the proposed merge on PRs to `main`, pushes to `main` and manual runs. It generates Prisma during installation, checks types and locales, pushes and seeds a disposable schema, runs `test:coverage` (which runs `test:ci`), builds the web app and sandbox images, runs Gitleaks and enforces `npm audit --audit-level=high`. The reusable `nidhi-mysql.yml` tests migrations on separate empty MySQL instances, including browser evidence and WP28 restore verification. Do not merge red or lower coverage thresholds.
- **TEST-6** — The pre-push hook (`npm run hooks:install` → `scripts/self-heal/healer.mjs`) is the local gate. Do not `--no-verify`.
- **TEST-7** — Each migrated Nidhi sandbox suite generates a fresh Auth.js signing secret and passes it only to its test process and descendants. The test runner must not use a deployment signing secret. The application recovery path still requires explicit secret configuration.

---

## 15. Deployment & configuration

- `output: 'standalone'`, build = `prisma generate && next build && node scripts/postbuild.js`.
- Security headers and CSP are defined in `next.config.ts`. **DEPLOY-1** — Any new external origin (CDN, API, font host) MUST be added to the CSP there, and justified in a comment, as the existing `unpkg`/OpenStreetMap/Supabase entries are.
- `basePath` is env-driven (`NEXT_PUBLIC_BASE_PATH`); build URLs with the helpers in `proxy.ts` / `lib/public-path.ts`, never by concatenation.
- Tenant resolution by host: **custom domain first** (`Tenant.customDomain`), then subdomain slug of `NEXT_PUBLIC_ROOT_DOMAIN`. Reserved slugs: `www, api, admin, app, portal, support, static, assets`.
- Suspended tenants: `getCurrentTenantId()` calls `assertTenantSubscriptionAccess()` on server actions and non-billing paths, so an unpaid tenant hits the payment wall but can still reach billing.
- **DEPLOY-2** — Secrets live in the deploy environment. `.env*` files in this repo are for local development; never commit a real secret (gitleaks runs on every PR).
- **DEPLOY-3** — Deployment procedure is `deploy/README.md` and `docs/DEPLOYMENT.md`; migration procedure is `docs/MIGRATIONS.md`. Update them when the procedure changes.
- **DEPLOY-4** — The VPS deploy script runs **`npx prisma db push --accept-data-loss`**, not `prisma migrate deploy`. Consequences, all verified in production on 2026-08-25:
  - `_prisma_migrations` on prod is **stale** (last row `20260808090000`). Migration files are not the source of truth there; `schema.prisma` is.
  - A migration's **data steps — backfills, collapses, seeds — never run in production.** `db push` only reconciles shape. Ship any data step as a script under `scripts/` and run it by hand, before the deploy that changes the shape.
  - `--accept-data-loss` makes destructive DDL **silent**. See ORIG-4: never let a schema change require one.
  - A `db push` that adds a UNIQUE index **hard-fails** if duplicate rows exist. Dedupe first, in a script, as part of the same manual step.
  - A schema field with no migration behind it still works in production (`db push` infers it) while breaking every environment that uses `migrate deploy` — CI, a fresh deploy, a developer's local database. `LoanPackage.branchId` shipped that way and went unnoticed for exactly this reason. **Every `schema.prisma` change still needs its migration file.**
- **DEPLOY-5** — Database backups: `deploy/backup-db.sh` runs from root's crontab on the VPS daily at 02:00 (config `/etc/zolofund/backup.env`, dumps in `/var/backups/zolofund`, 30-day retention, root-only). The public `/security` page states this; if backups change, change the page.

### 15.1 Google Play build (`PLAY_RELEASE`)

The unified Play profile uses `PLAY_RELEASE=true` and the protected `play_bundle` job in *Build Android APK*. The existing web, mobile JWT API and non-Play Flutter entry point continue to operate through their original routes. See [Play staff runbook](docs/PLAY_STAFF_RUNBOOK.md).

- **PLAY-1** — The Play profile uses the dedicated staff entry point and the `/api/v1/play/*` audience. Play staff sessions are short-lived opaque tokens stored by hash. Only active `agent`, `admin` and `superadmin` accounts can sign in. Borrower, affiliate and developer accounts have no access. Staff-only distribution still requires financial-policy classification.
- **PLAY-2** — The Play app is **consumption-only**. Its router exposes sign-in, workspaces, approved staff operations, profile and privacy. Purchase, signup, borrower flows and their aliases are outside that router and the Play API. The current Play API has no money writes.
- **PLAY-3** — `config/play-staff-policy.json` defines the immutable, versioned maximum. Generate and verify Dart values with `npm run play:policy` and `npm run play:policy:check`. New workspaces default to no access. Each read requires active staff and tenant, explicit branch/module, existing assignments and subscription, Play opt-in and unexpired verification. Operational switches can only remove access. Active agents remain pinned to their own module and linked customers (SCOPE-5, SCOPE-17.5).
- **PLAY-4** — The conservative overlay disables cleartext and removes sensitive permissions including all location, camera, microphone, contacts and broad media or storage access. The staff entry point skips legacy caches, replay and Firebase initialization. Verify final merged bundle permissions, exported components, dependencies and network traffic before distribution. A reviewed change to the ceiling requires matching capability and disclosure evidence.
- **PLAY-5** — Public legal pages (`app/(marketing)/privacy|security|terms|refund|delete-account`) describe the running system. Play Data safety uses verified binary, SDK and data-flow evidence. Legal entity facts live only in `lib/legalEntity.ts`.
- **PLAY-6** — A Play bundle requires approval evidence, nonempty approved operations and the expected upload certificate. Review released capabilities, package identity, version, SDK 36, 16 KB alignment, merged manifests and checksum. Keep distribution gated on legal, security, QA, Android artifact, declaration and launch evidence.

---

## 16. Change protocol

### 16.0 Change discipline — the standing rules

This system is live and carries other people's money. The default answer to
"should I change this?" is **no**. New capability is added *alongside* what
ships, never by reshaping it.

- **STABLE-1 — Shipped behaviour is frozen.** Change existing logic only to fix a
  defect that is *demonstrated*: a failing test, a reproduction, or a rule in this
  document it contradicts. Never to tidy, restyle, rename, "simplify" or
  modernise. A refactor that changes no behaviour still risks the behaviour it
  claims to preserve — it needs the same justification as a fix.
- **STABLE-2 — New capability is additive and defaults to today.** Every new
  column, flag, setting or parameter carries a default that reproduces current
  behaviour exactly, so a migration is a no-op for existing rows and an untouched
  tenant sees no change. Gate anything that alters a user-visible flow behind a
  per-tenant flag (`lib/features.ts`), off by default.
- **STABLE-3 — The four scoping axes are frozen** (§5). No new query, route,
  action or component may widen `tenantId`, `appType`, `branchId` or role scope,
  and none may exempt a privileged role from branch scope (SCOPE-15). Tenant
  isolation has collapsed here before; it does not get a second chance.
- **STABLE-4 — Nothing is hardcoded.** Rates, fees, day counts, caps, grace
  periods, cadences, limits, thresholds and labels come from `AppSetting` /
  `TenantSubscription` / the loan's own snapshot / the dictionary — never from a
  literal in a route, action or component. Never hardcode fake metadata, HTTP
  statuses, MIME types, languages, page counts, calendar dates/days, fiscal year
  ends, default owner/tenant names, reviewer IDs, or fallback reference strings
  in UI or server adapters; forward real DB fields, compute derived values in
  pure `lib/` helpers, and fail/prompt when required inputs are absent. A magic
  number or fabricated fallback in business logic or UI adapters is a defect
  even when it is currently correct.
- **STABLE-5 — Every user-visible string is translated.** New copy goes into
  `i18n/en.ts` **and** all five other locales (`ta`, `hi`, `te`, `kn`, `ml`) in the
  same commit, plus `mobile/lib/core/l10n/app_strings.dart` where mobile shows it.
  `npm run i18n:check` must pass. An English literal in JSX is untranslatable for
  every non-English tenant and counts as an incomplete change (I18N-1).
- **STABLE-6 — The money maths is guarded before and after.** `npm run test:calc`
  is green before you start and green when you finish. If a change makes a case
  fail, either the change is wrong, or the rule genuinely moved — and then this
  document, `docs/CALCULATION_LOGIC.md` and the case move in the same commit
  (DOC-1).
- **STABLE-7 — UI charts and metrics must never overflow or bleed.** Chart heights must
  scale against the maximum of all plotted series (both collected and expected), clamp bar
  heights within 0–100%, clip child elements with `overflow: hidden`, and support responsive
  layouts on mobile and desktop without unstyled column squishing (UI-1).
- **STABLE-8 — Calculations are done on the server; clients only render.** Every
  money, float, capital, shortfall, total or count a screen shows is computed by
  a `lib/` function and delivered through the API. The Flutter app and the web
  client display those values — they never derive one figure from others, not
  even a comparison such as "payout > float". A screen that needs a new figure
  gets a new API field, never local arithmetic (MONEY-1, FUND-1, X-29).

- **UI-2 — Mobile dark mode must retain readable foregrounds.** Neutral text and
  control foregrounds use brightness-aware tokens; dark brand colours remain
  available for filled surfaces, with a separate readable accent for text.
  Charts use theme-aware titles, legends, axes and visible grid lines. Chart
  headers and legends reflow at 320px and at the supported 1.6 text scale.
  An explicit theme choice made while preferences load takes precedence over
  the saved value; hydration must not undo the user's toggle.
- **UI-3 — Zero hardcoded UI values.** Never hardcode colors (`#...`, `rgb(...)`),
  spacing/sizing pixel literals in TSX, user-visible strings (`STABLE-5`), route
  strings (`X-9`), or computed figures (`STABLE-8`) inside UI pages or components.
  Every colour, surface, spacing, radius, and shadow MUST come from global CSS
  custom properties (`--primary`, `--primary-dark`, `--primary-light`, `--primary-tint`,
  `--primary-border`, `--primary-glow`, `--surface`, `--bg`, `--text`, `--text-secondary`,
  `--border`, `--success`, `--warning`, `--danger`, `--info`, `--space-*`, `--radius-*`).
- **UI-4 — Zero inline styling (`style={{ ... }}`).** Never use inline `style={{ ... }}`
  in UI components or pages. The sole permitted exception is binding dynamic CSS custom
  properties at the single theme-root provider (`CustomerWorkspaceFrame` / `ModuleThemeSync`).
  All layout, typography, sizing, alignment, and decorative styling belong in global CSS
  classes (`app/globals.css`, `app/nidhi/app/customer.css`).
- **UI-5 — Multi-variant, size-adjustable global UI templates.** Never build one-off
  page markup or single-variant wrappers. Shared primitives under `components/nidhi/ui/`
  (`PageHeader`, `MetricStrip`, `PanelCard`, `QueueList`, `TimelineList`, `StatusBadge`,
  `ActionLink`/`ActionButton`, `DashboardIllustration`) MUST expose multiple visual
  templates (`variant`), adjustable size presets (`size`: `'sm' | 'md' | 'lg'`), and
  semantic tones (`tone`: `'primary' | 'info' | 'success' | 'warning' | 'danger' | 'neutral'`)
  so any screen picks the appropriate template and size without inventing ad-hoc styles.
- **UI-6 — Global design parity across similar pages.** Sibling workspace pages
  (dashboard, operational workbenches, registers, and detail views) MUST compose these
  global templates rather than hand-rolling divergent headers, metric cards, or panels.

### Adding an API endpoint
1. `/api/v1/<resource>/route.ts` (or a permanent `/api/*` namespace — §8).
2. `requireMobileContext` → role check → `tenantId` + `appType` + branch scope in the `where`.
3. Validate input; return `fail(msg, status)` with the correct code (API-4).
4. Business logic in `lib/`; response via `ok()`.
5. Update the Flutter client if it consumes it (API-7); add to the parity test.

### Adding a field to a model
1. Edit `prisma/schema.prisma`; create a migration (DB-14, DB-15).
2. Consider `tenantId`/`appType`/`branchId` (DB-16).
3. Update creates/updates, the API shape, the UI, and any report builder that lists the model.
4. If it holds PII: encrypt + mask (SEC-1).

### Adding a report
1. One builder file in `lib/reports/builders/`.
2. Register it in the report catalog; `tests/reportCatalog.test.ts` guards registration.
3. Scope by all four axes (§5).

### Adding a module
1. `types/modules.ts` only (MOD-2).
2. Route allow-list, gating (MOD-1), seed data, module pricing catalog.
3. Do not fork the loan lifecycle — `property` and `productfinance` reuse it and only add collateral models.

### Touching money
1. Read the relevant part of §10 in full.
2. Pure function in `lib/` + test with exact numbers (TEST-1, TEST-2).
3. Single transaction, `tx` threaded through (DB-5, DB-7).
4. A database-enforced duplicate guard (DB-9).
5. Cash book **and** GL (ACC-6). Wallet float if cash moves (MONEY-17).
6. Audit row in the same transaction (SEC-2).
7. Notify only **after** commit (NOTIF-1).

### Touching chits
1. Read §10.9 in full — the state machine is the hard part, not the arithmetic.
2. Money maths goes in `calculations.ts` (pure); state transitions go in the shared `*InTx` functions.
3. Respect the two gates: the security gate before payout (CHIT-15, CHIT-17), and the activation gate before a group goes live (CHIT-27).

---

## 17. Forbidden patterns

Each of these has shipped a bug in this repository.

- **X-1** — A `where` clause without `tenantId`.
- **X-2** — A `where` clause without `appType` on a `SCOPED_MODELS` model, unannotated.
- **X-3** — Widening branch scope beyond `{ branchId }` (e.g. OR-ing `branchId: null`).
- **X-4** — Reading `branchId`/`role`/`appType` off the session object instead of the resolvers.
- **X-5** — Trusting `proxy.ts` as the authorization boundary.
- **X-6** — A money mutation outside a transaction, or a partial write path where one step can commit without the others.
- **X-7** — Inline schedule/interest/penalty/dividend arithmetic in a route handler, action or component.
- **X-8** — Hardcoded 4-digit account codes, or a second posting-key registry.
- **X-9** — Hardcoded module lists, role rank tables, chit status literals, or route strings.
- **X-10** — `new PrismaClient()` outside `lib/db.ts`.
- **X-11** — Hand-built API response objects on `/api/v1/*`.
- **X-12** — Returning `403`/`200` where the record is simply out of scope (must be `404`).
- **X-13** — Logging or returning PII, tokens or secrets.
- **X-14** — Suppressing `InsufficientFloatError`, `AccountingConfigurationError`, or `IMMUTABLE_RECORD`.
- **X-15** — Mutating or deleting `NpaHistory`; deleting `LoanProvisioning`; restamping `npaClassifiedAt`.
- **X-16** — Retroactively changing an originated contract's terms instead of writing a new snapshot version.
- **X-17** — Paying a chit prize without passing `assertCanReleasePrizePayout`, or activating a registered group without `validateChitGroupActivation`.
- **X-18** — A read-then-write duplicate check where a UNIQUE constraint is available (DB-9).
- **X-19** — Calling a notification inside a money transaction, or letting a notification failure fail the operation.
- **X-20** — Writing Next.js framework code from memory instead of reading `node_modules/next/dist/docs/` (NEXT-1); adding a `middleware.ts` (NEXT-2).
- **X-21** — Committing a test that is not reachable from a CI runner script.
- **X-22** — Lowering a coverage threshold or `--no-verify`-ing a hook to get green.
- **X-23** — Creating an `ApprovalRequest` without a paired `notifyApprovers()` call, or gating that call on the entity/request type (NOTIF-9).
- **X-24** — Exposing or returning developer credentials/accounts to non-developer roles (`superadmin`, `admin`, `agent`) in user management APIs, lists, or pickers (ROLE-6).
- **X-25** — Allowing agents to directly edit or modify collection payments without admin/superadmin approval (`edit_collection`), or calling `submitCollectionEntry` inside a transaction or for a payment correction (ROLE-7, MONEY-21).
- **X-26** — Unbounded bar charts or graph heights that scale solely off expected amount without tracking collections, or lacking overflow protection on bar containers (UI-1).
- **X-27** — Inflating subscription plan pricing cards with per-module multipliers or tenant add-ons instead of showing the authoritative developer subscription plan catalog price (PLAN-1).
- **X-28** — Allowing historical collections (`cYesterday`) or cumulative lifetime collections (`cTotal`) to spill over into today's instalment (`dueDate === today`) or future instalments in payment distribution helpers (`getDistributedInstalmentsAndMetrics`), which falsely causes unpaid today instalments to appear 'paid' and inflates 'collected today' metrics on Collection Entry and the Dashboard when zero payment was collected today (MONEY-22).
- **X-29** — Computing or comparing money/float figures in a client (Flutter or web component) instead of rendering the API's server-computed value (STABLE-8).
- **X-30** — Writing a staff notification with a bare `prisma.systemNotification.create` (no push, often invisible), sending an FCM `imageUrl` that is not an `https://` URL (kills the batch and prunes the tokens), or deciding "show Approve/Reject" from the words in a title instead of the server's `canAct` (NOTIF-14, NOTIF-15, NOTIF-16).
- **X-31** — Letting Next.js `'use server'` actions throw expected business-rule errors directly across the RSC/Client boundary or return raw Prisma `Decimal` values, which Next.js production redacts into `Minified React error #441` (`CHIT-35`).
- **X-32** — Signing mobile JWTs without a unique `jti` (causing same-second logout → re-login tokens to hit the prior `revoked_jwt:<hash>`), or firing provider invalidations during logout *before* switching auth state and incrementing `sessionEpoch` (`§6.2`).

---

## 18. Known debt and live deviations

Recorded so it is not mistaken for a pattern to copy. Items marked **VIOLATION** contradict a rule above and should be fixed when the area is next touched.

| Item | Status |
|---|---|
| Two API namespaces (`/api/*`, `/api/v1/*`) | **Resolved as a boundary, not a duplication.** Verified: exactly one origination path (`/api/v1/loans`), no duplicated business logic. §8 now lists permanent vs frozen namespaces (API-1, API-8) |
| `POSTING_MAP` / `lib/accounting/postings.ts` | **Deleted.** It was dead on arrival; `postingKeys.ts` is the single registry (ACC-2). `buildDedupKey` was salvaged from it and wired up |
| GL duplicate suppression by narration scan | **Fixed.** All five `autoPost*` paths now write `sourceId` + `dedupKey` and rely on the UNIQUE index, with the narration scan kept only as a legacy pre-check (ACC-5, DB-10) |
| `appScope()` helper with zero call sites | **Deleted.** The rule (SCOPE-2) is universal; the wrapper added nothing over `{ tenantId, appType }` and advertised a convention nobody followed (SCOPE-8) |
| 24 orphaned test scripts | **Partly fixed.** The 9 money- and routing-critical ones are now in `test:ci` via `test:money-core` / `test:routing-core`. The rest (`test:ml-*`, `test:gps`, `test:dashboard-kpi`, `test:links`, e2e variants) are still unreferenced — wire or delete them (TEST-4) |
| NPA audit rows written outside the transaction | **Fixed (SEC-2).** `npaClassifier.ts` and `npaUpgrade.ts` now write `auditLog` via `tx` inside their `$transaction`, guarded by `tests/security.test.ts` |
| NPA unchanged-branch writes are non-transactional | **Fixed (DB-5).** The unchanged branch in `npaClassifier.ts` now wraps `loan.update` and `loanProvisioning.upsert` in `prisma.$transaction`, guarded by `tests/security.test.ts` |
| `notify()` customer messages exist only in en/ta/hi | `te`, `kn`, `ml` are accepted as languages but silently fall back to English in `MESSAGES`. DB templates can cover the gap per tenant |
| Mobile i18n gaps (ta/hi/te/kn/ml) | CI check is non-blocking pending native-speaker translation |
| Mixed `console.*` and `logger` | New code uses `logger` (LOG-1) |
| No test framework (raw `tsx` + `assert`) | Deliberate for now; keep tests as standalone scripts (TEST-2) |
| `lib/foreclosure.test.ts` lives in `lib/` | Legacy exception (STRUCT-4) |
| `.planning/codebase/*.md` | Stale, banner-marked, superseded (DOC-3) |
| Settings → Data wipe and `/api/backup/export` scoped by `tenantId` only | **Fixed.** Both now scope `{ tenantId, appType, ...branch }`; wiping on one branch no longer deletes every branch and module (SCOPE-2, SCOPE-3) |
| Branch admin with `branchId: null` resolved to "All Branches" | **Fixed (fail closed).** `resolveUnbranchedAdminBranch` (`lib/branchScope.ts`): no active branch → null, one → that branch, several → `UNBRANCHED_ADMIN_ERROR` (403 on web API and v1). `manageMasterUser` refuses to save an admin without a branch. Repair existing rows with `scripts/backfill-admin-branch.js` **before** deploying |
| By-id lookups with `tenantId` only (no `appType`/branch) | **Fixed.** Loan lookups by id use `loanAccessWhere` (`lib/loanPolicy.ts`): repossession, property-release, gold receipt, NACH (loan, mandate list/detail/cancel, present — which now also requires the instalment to be on the mandate's loan), foreclosure calc + settlement letter, HP receipt. Also reset-password, collection runs (`runAccessWhere`), finance-partner actions, vehicle create/update/flag, GPS latest-location, collection-receipt (web + v1, which also had an agent `OR` overwriting the id `OR`) |
| Unscoped lists/aggregates | **Fixed.** Finance-partner pickers (web) and partner validation on `POST /api/v1/loans` now match the branch-scoped Finance Partners page; gold report weights scope through the loan; day-close is per branch as its UNIQUE key always said ("All Branches" gate counts any branch's close) |
| Superadmin/developer exempt from branch scope | **Fixed (SCOPE-15).** `lib/npa/npaService.ts`, `scopedChitGroupWhere` (`lib/chits/access.ts`), chit payment intents, and the v1 approve/reject/settle/waive routes each exempted privileged roles; all now use the active branch for every role |
| Mobile had no branch switcher | **Fixed.** Superadmins switch branch from the app-bar title (`mobile/lib/shared/widgets/branch_switcher.dart`), fed by `GET /api/v1/auth/me/branches` — the same list as the web header (`getSuperadminBranches`, plus "All Branches" when there are two or more). The choice is sent as `X-Branch-Id`; switching clears domain caches and re-emits auth state so providers refetch. Before this a superadmin on mobile was pinned to their home branch. The same pass scoped `v1/customers/[id]/loans`, `v1/loans/[id]/instalments`, `v1/loans/[id]/print/[doc]`, chit payment-intent review and GPS idle-check. `v1/guarantors/check-aadhaar` stays tenant+module-wide on purpose: it is a duplicate-identity check across branches |
| `tests/desktopMobileParity.test.ts` §3 | Fails on `app/api/v1/routes/route.ts`: it text-matches `scopedBranchWhere(ctx)`, but the route now delegates to `routeWhere` in `lib/routes/service.ts`, which scopes correctly. Stale assertion, pre-existing |
| Duplicated `extractTenantSlugFromHost` in `proxy.ts` and `lib/tenant.ts` | Intentional — the proxy runs in a restricted runtime. Keep both in sync if either changes |

---

## 19. NidhiCore WP29 Statutory Regulatory Rule Engine (`20261212100000_nidhi_regulatory_engine`)

Added as strictly additive NidhiCore compliance infrastructure (tenant + `NIDHI_CORE` module + branch scoped per `SCOPE-3`):

- **Schema & Immutability Triggers:** `NidhiRegulatorySourceArtifact`, `NidhiStatutoryClauseRevision`, `NidhiRegulatoryBundle`, `NidhiCompanyApplicabilityProfile`, `NidhiComplianceEvaluationSnapshot`, and `NidhiProvenanceAnnotation`. Both snapshot and provenance annotation tables enforce MySQL `BEFORE UPDATE` and `BEFORE DELETE` triggers denying mutation or deletion.
- **Legal Hierarchy & Review Gates:** Company policies, deposit limits/product versions, and lending terms (`bundleService.ts`, `deposits/products.ts`, `lending.ts`) validate against `validateCompanyPolicyAgainstStatutoryBounds`; company settings may tighten limits inside statutory bounds but can never relax statutory floors/ceilings (`NIDHI_STATUTORY_BOUND_EXCEEDED`). Sandbox evaluations run against `SIMULATION_REVIEWED` bundles; `PROFESSIONALLY_REVIEWED` external CA/CS/legal approval stays explicitly pending and distinct from internal company checker approval.
- **API & Evaluation Snapshots:** `/api/nidhi/customer/regulatory` (`app/api/nidhi/customer/regulatory/route.ts`) exposes source library/archive retrieval, clause bundle & applicability profile lifecycle, policy comparison, snapshot inspection, dry-run/apply fixture provenance repair, and preview checks. `workflowOrchestrator.ts`, `deposits/accounts.ts`, and `lending.ts` persist `SUBMIT`, `REVIEW`, and `EXECUTE` snapshots and verify `canonicalJsonHash`. Pre-WP29 legacy decisions lacking leaf snapshots display `UNKNOWN_HISTORICAL` rather than fabricating per-clause `PASS` outcomes.
- **Non-Destructive Synthetic Repair:** `lib/nidhi/syntheticFixtureRepair.ts` and `scripts/repair-nidhi-synthetic-fixtures.ts` require explicit `--tenant`, `--approval-ref`, and `--backup-ref` flags on `--apply`, block non-synthetic/production tenants, append immutable `NidhiProvenanceAnnotation` records without mutating historical approved policy rows, and reject invalid/deprecated MCA or `example.invalid` URLs on new proposals (`NIDHI_INVALID_REGULATORY_SOURCE_URL`).

## 20. NidhiCore Guided Membership Onboarding & KYC Review (`20261212130000_nidhi_membership_onboarding`)

Added as an additive, feature-flagged workflow (`nidhi_membership_onboarding === '1'` + active versioned `nidhi_membership_kyc:<policyVersionId>` definition; tenant + `NIDHI_CORE` module + branch scoped per `SCOPE-3`):

- **Schema & Immutability Triggers:** `NidhiOnboardingCase`, `NidhiOnboardingRevision`, `NidhiOnboardingDocument`, `NidhiOnboardingScreening`, and `NidhiOnboardingEvent`. Submitted revisions (`submitted_at IS NOT NULL`) and their attached document slots, screening snapshots, and activity events are locked via MySQL `BEFORE INSERT/UPDATE/DELETE` triggers so returned applications always preserve prior submitted snapshots and advance via Revision `N+1`.
- **State Machine & Strict Separation (`lib/nidhi/membership/onboarding.ts`, `onboardingContract.ts`, `onboardingPolicy.ts`):**
  - Maker steps (`M-S01`–`M-S08`): idempotent `start` (`ADMISSION` / `KYC_RENEWAL` / `CHANGE`), optimistic version concurrency (`version` match -> `409 NIDHI_ONBOARDING_STALE` on conflict), PNG/JPEG/PDF trailer byte verification (`prepareEncryptedEvidence` + `storeEncryptedEvidenceInTx`), conditional `validateOnboardingDocument` checks (`PASSPORT` requires future expiry; `PAN`/`AADHAAR_LAST4` forbid expiry; `ADDRESS_PROOF` forbids reference/expiry), and SHA-256 `identityDigest` duplicate screening that invalidates to `STALE` whenever identity fields/docs change.
  - Checker steps (`M-S09`–`M-S11`): strictly enforces `checkerId !== makerId` and `makerId !== actor.userId`, requires resolving blocking duplicates (`resolveDuplicate`) before `reviewKyc`, requires `DOCUMENT_OPENED` server events and full attestation checkboxes before KYC verification, rejects replacement identity inputs via `.strict()` Zod schema (`MEM-AC-26`), and denies viewer/cross-branch/bypass download access (`404`). Approved admissions activate a canonical `NidhiMemberProfile` cleanly with zero financial ledger postings.
- **Member 360, Legacy Review Guard & Share Allotment Parity:** `getMemberWorkspace` (`lib/nidhi/membership/memberWorkspace.ts`) enforces `requireCurrentOnboardingKyc` — legacy customers verified without encrypted evidence display the review warning and keep origination disabled while preserving read/servicing access. `lib/nidhi/customerPolicyDecision.ts` mirrors `app/api/nidhi/customer/shares/route.ts` by making `resolutionHash` optional on `shareAllotment` workflow targets and computing the canonical SHA-256 `{ applicationId, businessDate }` digest when omitted (`STABLE-2`).

## 21. NidhiCore FD & RD Deposit Lifecycle (`20261214120000_nidhi_deposits_lifecycle`)

Added complete Maker/Checker deposit product governance, individualized account lifecycle, interest/payouts, certificates/passbooks, maturity/closure/renewal, and legacy migration (`SCOPE-3`, `MONEY-10`, `STABLE-5`, `STABLE-8`):

- **Schema & Non-Blocking Immutability Triggers:** Added `NidhiDepositPolicyRevision`, `NidhiDepositChartImport`, `NidhiDepositChartImportRow`, `NidhiDepositCertificate`, and `NidhiDepositMigrationBatch` (registered in `SCOPED_MODELS` in `lib/scope.ts`). Updated `nidhi_deposit_version_no_update` and `nidhi_deposit_account_contract_no_update` `BEFORE UPDATE` triggers so Maker edits during `DRAFT`/`RETURNED`/`RETURNED_FOR_CORRECTION` and Checker transitions (`SUBMITTED` -> `APPROVED`/`RETURNED`/`REJECTED`, `RETIRE`) succeed cleanly while post-approval contract/version rows remain immutable.
- **Policy Revisions, 7-Step Scheme Builder & 39-Cell Chart Reconciliation (`lib/nidhi/deposits/{policyRevisions,schemeBuilder,chartImport,terms,calculation}.ts`):**
  - Enforces company tenure bounds, rate ceiling, 20x NOF deposit cap headroom, placeholder-reference rejection when `strictEvidenceRefs` is active, and Nidhi Rules 2014 Rule 13(6) closure checks (`minLockInMonths >= 3`, `noInterestBeforeMonths >= 6`, `penaltyRateReductionPct >= 2`).
  - Supports `SIMPLE_ACTUAL_365`, `SIMPLE_EQUAL_MONTHS`, and `COMPOUND_QUARTERLY_ACTUAL_365` with holiday/working-day shift; reconciles 39-cell maturity charts and quarantines Row 10 variance (`VARIANCE_FLAGGED`) for explicit Checker sign-off.
- **Account Lifecycle, Settlement & Certificates (`lib/nidhi/deposits/{applicationLifecycle,fdLifecycle,recurring,settlement,accrualBatch}.ts`):**
  - Guided 5-step origination wizard (`OpenDepositWizard.tsx`) with hashed authoritative server quotes, Maker submission, independent Checker approval (`approval_pending` -> `funding_pending`), Maker synthetic bank credit staging + Checker `confirmAndFundFixedDeposit` (`openDeposit`), canonical `rd_branch_receipt` (`acceptDeposit`) RD instalment collection, daily accrual batch dry-run/post (`runNidhiDepositAccrualBatch`), versioned FD Certificate / RD Passbook issuance & reprint (`NidhiDepositCertificate`), Rule 13(6) lock-in & deceased-claim settlement quoting, and legacy migration dry-run/quarantine/approval.
- **Secured Lending Separation & 5 CSV Reports (`app/nidhi/app/lending/CustomerLendingClient.tsx`, `lib/nidhi/customerReports.ts`):** Loan Schemes management (`proposeLoanScheme`, `approveLoanScheme`, retirement) lives strictly under `/nidhi/app/lending`; 5 deposit CSV exports (`FD_RD_DEPOSIT_LEDGER`, `RD_ARREARS_AGEING`, `UPCOMING_MATURITIES`, `DEPOSIT_INTEREST_SUMMARY`, `PRODUCT_VERSION_USAGE`) are available under `/api/nidhi/customer/finance`.
- **i18n & Visual Fidelity:** 191-key `nidhi.dep` dictionary synced across all 6 locales (`en, ta, hi, te, kn, ml`) with theme-variable CSS classes (`.dep-*` in `app/nidhi/app/customer.css`, zero hardcoded hex/AI left-border stripes, verified across `1440/1024/768/360px` viewports).

## 22. NidhiCore Phase 1 Company Foundation & Statutory Configuration (`20261215120000_nidhi_phase1_company_setup`)

Added centralized Phase 1 onboarding & statutory configuration across Sections 01–04 (`NIDHI-41`):

- **Centralized Wizard & API (`/nidhi/app/company/setup`, `/api/nidhi/customer/phase1`):** Implements all 14 screens (`P1-S01`–`P1-S14`) covering Legal Identity & Registered Office, Statutory Applicability & Cohort Derivation, Audited Financials & NOF (`NOF-R11-V1`), Rule 14 Working-Day Calendar & Statutory Reserve Verification, and consolidated Phase 2 Readiness Handoff (`lib/nidhi/phase1Setup.ts`, `lib/nidhi/phase1Calculators.ts`, `lib/nidhi/companyDepositAsOf.ts`).
- **Immutability Triggers & Append-Only Revisions:** `NidhiCompanyLegalRevision`, `NidhiCompanyApplicabilityRevision`, `NidhiWorkingDayCalendar`, and `NidhiStatutoryReserveItem` are tenant-scoped (`SCOPED_MODELS`). MySQL `BEFORE UPDATE` triggers (`nidhi_legal_rev_no_update`, `nidhi_statutory_input_no_update`, `nidhi_working_calendar_no_update`) prevent overwriting approved records while supporting sequential revision numbering and non-blocking Maker/Checker workflow transitions.
- **No False Pass & Production Gate:** Missing calendars, missing CA certificates, unknown tri-state legal attestations, or Rule 14 shortfalls (`SHORTFALL` holding overall readiness at `HELD` and failing `WP29-CLAUSE-D-11`) never default to `PASS`. Production financial execution remains locked (`productionFinancialExecution: false` / `NOT_AUTHORIZED`) alongside explicit pending external CA/CS/legal sign-off.

## 23. NidhiCore Phase 2 Operational Infrastructure (`20261215180000_nidhi_phase2_ops_infrastructure`)

Added centralized Phase 2 operational infrastructure across Sections 05–07 (`NIDHI-42`):

- **Schema, Immutability Triggers & Tenant Scope (`prisma/schema.prisma`, `20261215180000_nidhi_phase2_ops_infrastructure`, `lib/scope.ts`):** Extended `Branch` & `NidhiShareTerms` and added `NidhiBranchGovernanceRevision`, `NidhiBranchLimitRevision`, `NidhiBranchLimitReservation`, `NidhiCoaRoleMapping`, and `NidhiOpeningBalanceSnapshot` with `SCOPED_MODELS` enforcement and three MySQL `BEFORE UPDATE` immutability triggers (`nidhi_branch_gov_no_update`, `nidhi_branch_limit_rev_no_update`, `nidhi_opening_snap_no_update`).
- **Centralized Workspace & API (`/nidhi/app/company/setup?phase=2`, `/api/nidhi/customer/phase2`):** Implements all 18 screens (`P2-S01`–`P2-S18`) across `app/nidhi/app/company/setup/Phase2*.tsx`, `lib/nidhi/phase2Calculators.ts`, and `lib/nidhi/phase2Setup.ts`, registered in `lib/nidhi/edition.ts` (`isNidhiRoute` GET/POST & `isNidhiWorkspaceRoute`), reusing canonical `ok()`/`fail()` envelopes, `orgLifecycle.ts` (including open-obligation branch closure blocks & Phase 1 operating prerequisites), `bankGovernance.ts` (auto `cuid()` bank IDs), `members.ts` / `onboardingPolicy.ts` / `regulatory/{evaluator,clauseEvaluators}.ts` (strict `effectiveFrom <= date <= effectiveTo` isolation and verified `admissionSharePending` payment/allotment support).
- **Channel Separation & Production Lock:** Head Office readiness (`REG_OFFICE_OK`) and optional planned/future branches evaluate independently; Bank settlement readiness (`BANK_READY`) and optional Cash/Teller drawer readiness (`CASH_READY`, variance `EXCEPTION_REVIEW`) evaluate independently; Share Policy enforces Rule 7/8 statutory floors (`₹10`, zero issue fee, `10` FD minimum, age &ge; 18, no overlapping effective dates, no capital ceiling reduction below issued); `productionFinancialExecution` remains strictly `false` (`NOT_AUTHORIZED`).

## 24. NidhiCore Phase 3 Financial Policies & Configuration (`20261216100000_nidhi_phase3_financial_policies`)

Added centralized Phase 3 financial policy governance across Sections 08–09C & Shared Handoff (`NIDHI-43`):

- **Schema, Immutability Triggers & Money/Tenant Scope (`prisma/schema.prisma`, `20261216100000_nidhi_phase3_financial_policies`, `lib/scope.ts`):** Extended `NidhiDepositLimits`, `NidhiDepositPolicyRevision`, and `NidhiWithholdingPolicy`, and added `NidhiTaxExemptionDeclaration`, `NidhiTaxEventLedger`, `NidhiTaxRemittance`, `NidhiTaxAdjustment`, `NidhiClosurePolicyRevision`, `NidhiDisclosureTemplateRevision`, and `NidhiMemberDocumentAcceptance` (registered in `SCOPED_MODELS` and `NidhiTaxEventLedger`/`NidhiTaxRemittance`/`NidhiTaxAdjustment` in `MONEY_SCOPED_MODELS`), protected by 8 MySQL `BEFORE UPDATE`/`BEFORE DELETE` immutability triggers (`nidhi_withholding_policy_no_update`, `nidhi_withholding_policy_no_delete`, `nidhi_tax_event_no_update`, `nidhi_tax_event_no_delete`, `nidhi_tax_adj_no_update`, `nidhi_closure_policy_no_update`, `nidhi_disclosure_tpl_no_update`, `nidhi_mem_doc_acc_no_delete`).
- **Centralized Workspace & Canonical Financial Engines (`/nidhi/app/company/setup?phase=3`, `/api/nidhi/customer/phase3`):** Implements all 18 screens (`P3-S01`–`P3-S18`) via `app/nidhi/app/company/setup/Phase3*.tsx`, `lib/nidhi/phase3Calculators.ts`, and `lib/nidhi/phase3Setup.ts` with 69 `ph3*` keys synced across all 6 locales (`en, ta, hi, te, kn, ml`). Reuses `policyRevisions.ts`, `accounts.ts` (company/branch headroom + atomic `CAPACITY_RESERVATION`), `products.ts` (active `NidhiDepositPolicyRevision` resolution without mutating immutable `NidhiDepositLimits` rows), `payoutEngine.ts` (`ITA_1961` pre-2026-04-01 vs `ITA_2025` Sec 393 from 2026-04-01, company PAN/payee aggregation, `parentTaxableEventId` zero double-deduction), `settlement.ts` (`wholeCalendarMonthsBetween` + dynamic closure/tax lookup), `applicationLifecycle.ts` (quote/digest-bound `NidhiMemberDocumentAcceptance` & stale invalidation on quote changes), `OpenDepositWizard.tsx` (Step 4 preview & consent), `DepositSetupWorkspace.tsx` (localized Phase 3 policy ref guidance), and `fdLifecycle.ts` (`CANCEL`).
- **Granular Readiness & Production Lock:** `getPhase3SetupOverview` & `getDepositReadiness` evaluate limits, Rule 14 reserve, withholding tax, FD+RD closure, and 5-category disclosure readiness independently without false greens; `productionFinancialExecution` remains strictly `false` (`NOT_AUTHORIZED`).

## 25. NidhiCore Phase 4 Financial Product Schemes & Account Lifecycle (`20261216180000_nidhi_phase4_products_lifecycle`)

Added canonical product scheme governance, savings lifecycle models, secured lending schemes/custody audits, and unified Phase 4 readiness (`NIDHI-44`):

- **Schema, Immutability Triggers & Money/Tenant Scope (`prisma/schema.prisma`, `20261216180000_nidhi_phase4_products_lifecycle`, `lib/scope.ts`):** Added 8 scoped models (`NidhiSavingsSchemeVersion`, `NidhiSavingsAccount`, `NidhiSavingsTransaction`, `NidhiSavingsHold`, `NidhiSavingsInterestBatch`, `NidhiLoanSchemeVersion`, `NidhiCollateralValuation`, `NidhiCollateralCustodyEvent`) registered in `SCOPED_MODELS` (and the 4 monetary savings models in `MONEY_SCOPED_MODELS`), protected by 9 MySQL `BEFORE UPDATE`/`BEFORE DELETE` immutability triggers (`nidhi_sav_scheme_no_update`, `nidhi_sav_tx_no_delete`, `nidhi_sav_tx_no_update`, `nidhi_sav_int_batch_no_update`, `nidhi_sav_int_batch_no_delete`, `nidhi_loan_scheme_no_update`, `nidhi_col_val_no_delete`, `nidhi_col_custody_no_update`, `nidhi_col_custody_no_delete`).
- **Shared Readiness, COA & Calculators (`lib/nidhi/{phase4Setup,phase4Calculators,activation}.ts`, `lib/accounting/{postingKeys,nidhiPostingPlan}.ts`, `lib/nidhi/edition.ts`, `app/api/nidhi/customer/phase4/route.ts`):** Added `savings_liability` (`2125`) and 6 canonical savings posting rules (`savings_receipt`, `savings_cash_receipt`, `savings_withdrawal`, `savings_cash_withdrawal`, `savings_interest_credit`, `savings_closure_paid`), registered `/api/nidhi/customer/phase4` in all 3 `edition.ts` allowlists, implemented pure decimal verification vectors (`FD-V1..V4`, `RD-V2..V3`, `SAV-V1..V3`, `LON-V1..V4`), and built honest per-product readiness gating (never faking green when Phase 1–3 statutory, Rule 14, tax/closure/disclosure, or Phase 2 bank channel prerequisites are absent).
- **Canonical Savings & Secured Lending (`lib/nidhi/{deposits/savingsAccount,loanSchemes,collateralCustody,customerDeposits,customerLending}.ts`):** Migrated Savings from `AppSetting` blobs to canonical MySQL tables with `FOR UPDATE` row serialization, cheque prohibition, onboarding KYC verification, uncleared/hold balance separation, idempotent interest batches, linked reversals, fail-closed in-transaction `NidhiPolicyDecision` + GL postings, and added canonical `NidhiLoanSchemeVersion` + `NidhiCollateralValuation`/`NidhiCollateralCustodyEvent` audit trails.
- **UI, 6-Locale i18n & Production Lock (`app/nidhi/app/{company/setup/Phase4CompanySetupClient.tsx,deposits/SavingsWorkspacePanel.tsx,lending/CustomerLendingClient.tsx}`, `i18n/*`):** Surfaced `?phase=4`, `?tab=savings`, and Lending scheme/custody controls using active theme variables (`0` AI left-border stripes) and 62 `ph4*` keys across `en, ta, hi, te, kn, ml`; `productionFinancialExecution` remains strictly `false` (`NOT_AUTHORIZED`).


## 26. NidhiCore Financial Sandbox, Simulation Engine & Production Execution Router (`20261217003000_nidhi_financial_sandbox_engine`)

Added unified Financial Execution Router, 7 adapter interfaces, persistent Virtual Payment Gateway, signed Webhook Recovery Engine, Controlled BusinessClock, and Financial Scenario Studio (`NIDHI-45`):

- **Schema, Immutability Triggers & Tenant Scope (`prisma/schema.prisma`, `20261217003000_nidhi_financial_sandbox_engine`, `lib/scope.ts`):** Added 5 scoped models (`NidhiExecutionIntent`, `NidhiPaymentWebhookEvent`, `NidhiSandboxClockState`, `NidhiScenarioRun`, `NidhiScenarioStepLog`) registered in `SCOPED_MODELS` (with `NidhiExecutionIntent` & `NidhiPaymentWebhookEvent` in `MONEY_SCOPED_MODELS`), protected by MySQL immutability triggers (`nidhi_exec_intent_immutable_core`, `nidhi_exec_intent_no_delete`, `nidhi_wh_event_no_delete`, `nidhi_scenario_step_no_delete`).
- **One Shared Financial Business Engine + Fail-Closed Router (`lib/nidhi/execution/{types,router,adapters,businessClock}.ts`):** Sandbox and production share the exact same canonical calculation, Maker–Checker, tax, accrual, settlement, and GL posting logic (`lib/nidhi/deposits/*`, `lib/nidhi/lending.ts`, `lib/accounting/*`). `resolveFinancialExecutionContext()` uses `NIDHI_PRODUCTION_FINANCIAL_EXECUTION` (`false` by default) plus strict live-credential separation (`NIDHI_LIVE_*` vs SaaS `RAZORPAY_*`), release authorization tokens, emergency stop (`NIDHI_EMERGENCY_FINANCIAL_STOP`), immutable per-tx `executionMode`, and zero fallback from production adapters (`NIDHI_PROD_ADAPTER_UNAVAILABLE`). `SandboxBusinessClock` enforces strictly forward business-date progression; `ProductionBusinessClock` rejects clock mutations.
- **Virtual Payment Gateway, Signed Webhook Recovery & Virtual Bank (`lib/nidhi/execution/{virtualPaymentGateway,webhookEngine,virtualBankSimulator}.ts`, `app/api/nidhi/webhooks/payment/route.ts`):** Persists synthetic provider intents with 17 configurable outcomes (`TIMEOUT`/`UNKNOWN` -> `PENDING_RECONCILIATION`, idempotent retry deduplication), enforces HMAC-SHA256 webhook verification in both sandbox and production with `FOR UPDATE` locking and cross-scope spoof blocking, and records discrepancy-aware synthetic bank statement lines reusing `BankAccount` / `BankStatement` / `BankStatementLine`.
- **Financial Scenario Studio (`lib/nidhi/execution/{scenarioRunner,scenarioStudio}.ts`, `app/api/nidhi/customer/sandbox/route.ts`, `app/nidhi/app/sandbox/*`):** Registered `/nidhi/app/sandbox`, `/api/nidhi/customer/sandbox`, and `/api/nidhi/webhooks/payment` in `lib/nidhi/edition.ts` and `lib/nidhi/customerNavigation.ts` (hidden and server-blocked `403` whenever `productionFinancialExecution === true`), localized across all 6 locales (`24` `sbx*` keys), and styled strictly with project CSS theme custom properties. `productionFinancialExecution` remains strictly `false` (`NOT_AUTHORIZED` / `NO-GO`).

## 27. NidhiCore Phase 5 Operational Readiness, Release Manifest & E2E Verification (`20261217090000_nidhi_phase5_readiness_release`)

Added 13-gate company readiness evaluation, immutable release manifests, append-only UAT evidence tracking, `SB-01`–`SB-15` scenario contract verification, day-end `UNKNOWN` payment hold, and post-close delayed webhook date separation (`NIDHI-46`):

- **Schema, Immutability Triggers & Tenant Scope (`prisma/schema.prisma`, `20261217090000_nidhi_phase5_readiness_release`, `lib/scope.ts`):** Added `NidhiOperationalBlocker`, `NidhiReleaseManifest`, and `NidhiUatEvidenceRecord` to `SCOPED_MODELS`, protected by 3 MySQL triggers (`nidhi_release_manifest_no_prod_toggle_ins`, `nidhi_release_manifest_no_prod_toggle_upd` blocking `production_authorized = 1` with `NIDHI_PROD_RELEASE_NOT_ALLOWED_IN_UI`, and `nidhi_uat_evidence_no_delete` preventing deletion of evidence history).
- **Authoritative 13-Gate Readiness, Release Gate & Parity Calculators (`lib/nidhi/{phase5Setup,phase5Calculators}.ts`, `app/api/nidhi/customer/phase5/route.ts`, `lib/nidhi/edition.ts`):**
  - Evaluates all 13 readiness gates (`evaluateOperationalReadiness`), synchronizes persistent blockers (`syncOperationalBlockersFromEvaluation`), blocks manual blocker closure (`NIDHI_BLOCKER_REQUIRES_REEVALUATION`), blocks `REVIEWED_NA` on mandatory statutory/reserve gates (`NIDHI_MANDATORY_GATE_CANNOT_BE_NA`), and separates origination holds from historic servicing via `evaluateOperationCapabilityMatrix`.
  - Enforces append-only UAT evidence (`SUITE_ONLY`/`SCREENSHOT_ONLY` held as `EVIDENCE_REVIEW_PENDING`), independent Checker release manifest approval blocked on hosted SHA mismatch (`NIDHI_HOSTED_BUILD_MISMATCH_BLOCKS_RELEASE`), revocation workflow, `evaluateRdComparatorParity()` (`comparable: false` between `+15/+140/+635` equal-month variance and `actual/365` `12,516.00`), and `evaluateHostedBuildParity()` (`LOCAL_ONLY` vs `HOSTED_MISMATCHED` vs `HOSTED_UNVERIFIED` vs `HOSTED_VALIDATED`).
- **Day-End `UNKNOWN` Hold, Post-Close Callbacks & `SB-01`–`SB-15` (`lib/nidhi/teller.ts`, `lib/nidhi/execution/{webhookEngine,scenarioCatalog,scenarioRunner}.ts`):** `executeNidhiBusinessDayCloseInTx` holds day close (`EXCEPTION_REVIEW`) whenever any active `UNKNOWN` / `PENDING_RECONCILIATION` payment intent exists; delayed webhooks arriving after closed business dates reconcile without reopening `NidhiDayClosingLog` (`reconciledAfterDayClose: true`, retaining `valueDate` while routing to next open `bookingDate`). Scenario Studio covers all 15 `SB-01`–`SB-15` contract scenarios with `0` live external calls.
- **UI, 6-Locale i18n & Production Lock (`app/nidhi/app/company/setup/Phase5CompanySetupClient.tsx`, `app/nidhi/app/company/setup/page.tsx`, `lib/nidhi/customerNavigation.ts`, `i18n/*`):** Wired `?phase=5` readiness, evidence, release manifest, and support triage (`P5-S01..S05`, `P5-S24`) using CSS theme variables and 24 `ph5*` keys across all 6 locales; `productionFinancialExecution` remains strictly `false` (`NOT_AUTHORIZED` / `NO-GO`).

- **NIDHI-46A** — The Phase 5 production reconciliation prerequisite requires a versioned, clear ledger daily report for the selected scope and business date. A changed event or journal set requires re-evaluation. The branch also needs a balanced trial, no unresolved payment intents or unmatched active bank lines through that day, and a scoped, balanced bank close independently approved for that date. Reconciliation evidence cannot authorize production or enable provider adapters.

## 28. NidhiCore Interactive Five-Phase Guided Tour (`NIDHI-47`)

- **NIDHI-47** — The interactive five-phase guided tour (`lib/nidhi/{setupTourCatalog,setupTour}.ts`, `app/api/nidhi/customer/tour/route.ts`, `components/nidhi/ui/GuidedTour.tsx`, `app/nidhi/app/CustomerGuidedTour.tsx`) spans 7 stages and 35 stops from Company/Branch bootstrap through Phase 1–5 readiness and daily operations (`sandboxOnly` stops omitted whenever `isProductionFinancialExecutionEnabled()` is `true`). Steps carry explicit `audiences` (`all | superadmin | maker | checker | teller | viewer`) and `requiresSuperadmin` flags: `getTourStepsForRole()` always blocks `superadmin`-only routes (`/nidhi/app/company`, `/nidhi/app/staff`) for non-superadmins and defaults to role-scoped steps (`scope=role`, with optional `scope=all` toggle for all accessible steps). Personal UI preferences persist per `userId + branchId` in existing `AppSetting` (`group: 'nidhi_setup_tour'`, zero schema migration), remain safe for `read_only` demo viewers (never mutating financial or governance tables), and never mark steps `completed` from `visited` alone — completion derives strictly from canonical server readiness evaluators and scoped Prisma counts (`STABLE-8`, `SCOPE-1..17`). The tour uses non-blocking launch (topbar trigger + dismissible `/nidhi/app` banner + portal-rendered `docked | roadmap | resume-pill` variants layered below `<Drawer>`/`<ModalDialog>` at `z-index: 1050` for dock/pill and `1210` for roadmap dialog) with Completed/Pending filters, visual progress bar, zero inline styles (`UI-4`), theme CSS variables (`UI-3`), and all 6 locales (`en, ta, hi, te, kn, ml`, `STABLE-5`).

## 29. P1-R01 Statutory Source Governance, Professional Authority & Document Management (`NIDHI-48`)

- **NIDHI-48** — Operational roles (`maker`, `checker`, `teller`) and professional designations (`finance_officer`, `chartered_accountant`, `company_secretary`, `legal_reviewer`, `compliance_officer`, `auditor`) are strictly separated via existing `AppSetting` keys (`nidhi_authority_grants` with optional `delegatedSourceApproval` on `checker` grants, and `nidhi_professional_designations`, zero schema migration) in `lib/nidhi/authority.ts`. `superadmin` manages staff permissions and designations but never self-grants and never automatically acquires source-approval or professional certification authority. Nobody (including `superadmin` and `checker`) can override a recorded professional certification (`NIDHI_PROFESSIONAL_OVERRIDE_FORBIDDEN`).
- **Source-Category Routing & Bypass Closure:** `reviewRegulatorySourceArtifact` (`lib/nidhi/regulatory/sourceLibrary.ts`), `reviewClauseRevision` / `publishRegulatoryBundle` (`lib/nidhi/regulatory/bundleService.ts`), and `certifyApplicabilityRevision` / `certifyFinancialNofRevision` (`lib/nidhi/phase1Setup.ts`) verify active server-side designations (`FINANCIAL` -> CA, `LEGAL` -> CS/Legal, `ADVISORY_OR_SECONDARY` -> delegated `checker`), reject self-review (`curatorId`/`makerId === actor.userId`), block `SYNTHETIC` credentials and `SIMULATION_REVIEWED` reviews in production mode, and reject client-supplied `CS_LEGAL_SIGNED`/`CA_PROFESSIONALLY_SIGNED` on Maker submissions.
- **P1-S05 Viewer, Workflow & Advisory Monitoring:** `P1-S05` hosts the 9-tab Official Source Document Viewer (`components/nidhi/regulatory/RegulatoryLibraryPanel.tsx`, zero inline styles, `SAMEORIGIN` iframe override on `/api/nidhi/customer/regulatory` in `next.config.ts`) and `P1-S04` hosts the Applicability Wizard (`Phase1Section02Applicability.tsx`). `lib/nidhi/regulatory/sourceWorkflow.ts` adds SSRF-safe URL validation/redirect/TLS probing (never disabling TLS verification globally), broken-link reporting, URL correction proposals, auto-retrieval with ClamAV/SHA-256 archival and manual fallback, `RETURNED_FOR_CORRECTION`, and post-publish policy reassessment alerts (`nidhi_source_reassessment_alerts`). `/api/cron/nidhi-statutory-monitor` (`authorizeNidhiCron`, `SCOPE-9`) performs strictly advisory monitoring without mutating approved policies or certifications.

## 30. Modal-First Create/Edit Standard (`UI-7`)

- **UI-7** — Every catalogue/register table in NidhiCore setup wizards and operational workbenches MUST provide a header Create/Add action and per-row Edit/Revise actions (`Edit` for `DRAFT`/`RETURNED`, `Revise`/`New Revision` for `APPROVED`/`ACTIVE`, `Approve`/`Return` for eligible Checkers) opening a centered `<ModalDialog>` (`components/nidhi/ui/ModalDialog.tsx`). Always-open stacked forms above/below tables and nested multi-step sub-wizards inside parent wizard modals are forbidden. `ModalDialog` maintains a module-level `openModalStack` so `Escape` closes only the topmost dialog and `document.body.style.overflow` resets only when all dialogs close. Tables and authority columns MUST display resolved human-readable labels (branch name/code, staff username) instead of raw database CUIDs.

## 31. P1-R01/P1-R02 Unified Effective Policy Context & Fail-Closed Gates (`NIDHI-49`)

- **NIDHI-49** — `lib/nidhi/regulatory/effectiveContext.ts` provides the single authoritative `resolveEffectivePolicyContextInTx()` resolver using Asia/Kolkata calendar dates, half-open `[from, to)` windows, and `approvedAt`/`publishedAt <= knowledgeAt` filtering, separating `reviewStatus`, `effectiveStatus` (`NOT_APPROVED | SCHEDULED | ACTIVE | EXPIRED | REVOKED`), and `operationalEligibility` (`ELIGIBLE_PROFESSIONAL | ELIGIBLE_SANDBOX_SIMULATION | NEEDS_PROFESSIONAL_REVIEW | SOURCE_UNVERIFIED | STALE | RESTRICTED_SERVICING_ONLY | BLOCKED`) while holding on ambiguous overlapping policies (`AMBIGUOUS_OVERLAPPING_POLICIES`).
- **Exact Authority Matrix Alignment:** Upload/retrieve/submit regulatory sources (`canUploadDocument`, `canRetrieveAndArchive`, `canSubmitForReview`) are restricted strictly to `maker`. Financial verification requires `chartered_accountant` (`NIDHI_CA_AUTHORITY_REQUIRED`), statutory verification and `PUBLISHED_PROFESSIONAL` bundle publication require `company_secretary` (`NIDHI_CS_AUTHORITY_REQUIRED`), legal interpretation (`reviewDomain: 'LEGAL_INTERPRETATION'`) requires `legal_reviewer` (`NIDHI_LEGAL_AUTHORITY_REQUIRED`), internal policy approval requires `checker`, and policy activation authorization requires `superadmin` via `activateSandboxPolicyVersion()` (`NIDHI_OWNER_ACTIVATION_REQUIRED`, `confersStatutoryAuthority: false`). Overriding statutory restrictions and modifying historical decisions remain blocked for all roles.
- **Source Governance & Repair:** `SRC-ACT` retains its historical URL alongside the pending `CANDIDATE_COMPANIES_ACT_2013_URL`, root `https://indiacode.gov.in/` redirects classify as `PORTAL_HOMEPAGE_ONLY`, `reviewRegulatorySourceArtifact()` enforces transactional CAS + forged `reviewerRole` rejection + `expectedChecksumSha256`, `revokeOrSupersedeSourceArtifact()` emits policy reassessment alerts, and `repairNidhiSyntheticFixtures()` maps per-rule `N01..N13` URLs or marks unknown codes `UNRESOLVED_SOURCE_MAPPING`.
- **Canonical policy approval (NIDHI-49):** Both policy review workspaces must submit the server-computed digest of the version shown to the checker with the approval request. New approvals reject absent or mismatched digests, incomplete N01–N13 source registers, and invalid source URLs. Synthetic fixtures must retain their synthetic provenance and provide effective-dated company and reserve evidence for any new deposit funding.
- **Fail-Closed Execution & Release Gates:** `evaluateStatutoryComplianceInTx()` returns `NEEDS_REVIEW` on zero registered command clauses or ambiguous policy overlaps and never falls back to `'SRC-NCA-2013'` / `'1'` for published professional bundles. `confirmAndFundFixedDeposit()` always runs in-transaction evaluation and blocks any non-`ALLOW` disposition. `assertDecisionValidAndAllow()` rejects revoked policies, `policyRevisions.ts` enforces effective non-revoked parent policy windows, and `reviewReleaseManifest()` recomputes live `evaluateOperationalReadiness()` and open blockers before approval. `recordSandboxPolicyDecision()` uses explicit `valueDate` UTC midnight when supplied and `evaluatedAt` otherwise so intraday effective windows match cleanly.

## 32. Tenant Staff Authentication Code (2FA) Policy (`MFA-1`)

- **MFA-1** — Tenant-level staff TOTP/2FA requirements are governed by `lib/mfaPolicy.ts` persisted in existing `AppSetting` (`key: 'staff_mfa_policy'`, `group: 'security'`, zero schema migration). Default when unset is `{ companyEnabled: true, staffOverrides: {} }` (`STABLE-2`). Only `superadmin` and `developer` may update the policy, and every change writes an `AuditLog` row in the same transaction (`SEC-2`). `developer` accounts are never exempted by tenant policy (`ROLE-6`). Disabling the company policy or assigning a `'disabled'` staff override skips the TOTP challenge at login (`lib/auth.ts`, `app/api/v1/auth/login/route.ts`) and hosted Nidhi MFA session/enrollment enforcement (`lib/nidhi/staffMfa.ts`) without deleting `user.totpSecret`, so re-enabling immediately restores enrolled authenticators. Selective `'required'` overrides still enforce authentication codes even when the company-wide policy is disabled.

## 33. NidhiCore Shareholder Register, Rule 8(4) Snapshots & Review-Only Corporate Actions (`NIDHI-50`)

- **NIDHI-50** — Added strictly additive shareholder governance tables (`20261223100000_nidhi_shareholder_register_corporate_actions`, registered in `SCOPED_MODELS`): `NidhiShareRestrictionSnapshot`, `NidhiShareJointHolder`, `NidhiCorporateAction`, `NidhiCorporateMeeting`, `NidhiFilingObligation`, and nullable delivery columns (`deliveryDueDate`, `deliveredAt`, `dispatchEvidenceHash`) on `NidhiShareCertificate`.
- **Rule 8(4) Per-Obligation Snapshots:** Capture immutable holdings under the entity lock at initial FD funding, first RD receipt, renewal, savings activation, and secured loan origination. Drafts and approval-pending deposit accounts do not establish inception. Only current IST business-day captures with proven applicable share terms (loan minimum remains zero) use `ACTIVATION` provenance. Outbound transfers are counted from that capture timestamp. Historical, legacy, premature `ORIGINATION`, and otherwise unverified baselines fail closed (`NIDHI_SHARE_TRANSFER_BASELINE_MISSING`) without rewriting prior history or blocking existing servicing. Transfer timestamps still use `createdAt` pending a verified legal effective-date register.
- **Joint Holder First-Named & Prohibited Collateral:** Secondary active joint equity holders (`holderOrder >= 2`) recorded via maker/checker (`proposeShareJointHolder` / `approveShareJointHolder`) are blocked in `resolveFirstNamedJointHolderInTx` (`NIDHI_JOINT_HOLDER_NOT_FIRST`). `assertNidhiCollateralPermitted` (`lib/nidhi/membership/prohibitedActivities.ts`) rejects equity/share/securities/debenture collateral in `validateNidhiSecuredLoanPolicy` and `proposeNidhiLendingPolicyTerms` with `NIDHI_SHARE_COLLATERAL_PROHIBITED`.
- **Dividend Server-Fact Hardening:** CA certification of a submitted dividend fiscal revision must precede independent Checker approval, preserving the database immutability invariant for approved financial facts. The Checker must be distinct from the Maker and CA. `/api/nidhi/customer/shares` checks the 25% Rule 18 statutory cap before fact lookup (`NIDHI_DIVIDEND_CAP_EXCEEDED`), derives `distributableProfit`, `statutoryCapPct`, and `faceValue` server-side from CA-certified `NidhiStatutoryInput` and effective authorized capital (`NIDHI_DIVIDEND_PROFIT_UNVERIFIED` when absent, `NIDHI_DIVIDEND_REQUEST_CONFLICT` on mismatch). `createNidhiDividendPayoutBatch` holds new batches until a reviewed equity-dividend tax policy exists (`NIDHI_DIVIDEND_TAX_POLICY_REQUIRED`). `getNidhiDividendWorkbench` exposes company-wide aggregates and candidate 30-day / 7-year aging milestones labelled CS review.
- **Review-Only Corporate Actions, Meetings, Filings & Portal:** Pure `corporateActionEngine.ts` previews bonus (zero cash, revaluation blocked, odd fractions held), split (Rule 7 ₹10 floor enforced, nominal unchanged), consolidation (tribunal/voting review flagged), authorized capital changes, and 5% poll vote caps. `executeCorporateAction` unconditionally denies (`403 NIDHI_CORPORATE_ACTION_CAPABILITY_DISABLED` / `403 NIDHI_CORPORATE_ACTION_PROHIBITED`) before maker/checker routing. Meetings enforce maker != checker, quorum, and uploaded minutes evidence; filings keep `dueDate` null until CS supplies it and never mark `VERIFIED` from an export. `GET /api/nidhi/member?view=shares` serves strictly own-account read-only share/certificate/dividend data (`403 NIDHI_MEMBER_SCOPE_DENIED` on cross-member params). `NIDHI_PRODUCTION_FINANCIAL_EXECUTION` remains `false` (**NO-GO**).

- **Certificate dispatch and review actions:** Certificate dispatch requires scoped document evidence linked to the certificate and a real delivery date between issuance and the current IST day. A replay with an explicit changed date or changed evidence conflicts. Corporate action draft replay is limited to the original branch and maker even though request keys remain company-wide. Large preview ratios use exact integer arithmetic and reject values that cannot be represented safely.

## 34. Nidhi financial product V2 calculation foundation (`NIDHI-51`)

- **NIDHI-51** — Explicit economic engine versioning: legacy deposit calculation terms, quote hashes, approvals, and contract financial execution must remain reproducible. `readDepositCalculationVersion` exposes read-only V1 metadata; never persist or rehash that metadata as V1 contract terms. A V2 preview must have a separate version and hash domain and must not enter legacy or authorized execution paths without integrated policy/scheme binding and lifecycle regression evidence.
- `calculationV2.ts`, `closureChartDraft.ts` and `lendingCalculationV2.ts` are pure illustrative foundations, not part of live financial execution. Actual contributions must eventually be sourced from scoped, effective and non-reversed receipts, not the scheduled forecast; payout designations are not cash settlement. V2 periodic compound and unsupported day-count/schedule combinations must fail explicitly, never silently downgrade.
- Company-policy draft proposals retain raw client semantics and may be inspected despite statutory differences; illustrative closure output always denies live execution. Mandatory legal floors, effective policy context, professional evidence and maker/checker authority remain controlled by existing governance services, and must be integrated before any new product publication/execution. No financial flag, existing contract or existing authority path changes in this milestone. See `docs/NidhiCore_Financial_Product_V2/FOUNDATION.md`.

### 34.1 V2 policy, scheme and sandbox integration increment (2026-12-24)

- Supersedes the foundation-only implementation description above for FD/RD: explicit `DEPOSIT_V2` terms now dispatch through authoritative product quotes, actual receipt accrual/correction, payout backing and maturity/settlement paths. Legacy V1 economic terms and quote hashes remain unchanged (`NIDHI-51`). V2 publication requires effective external rate evidence and exact approved scoped closure, tax and disclosure revisions; a custom chart remains a non-executable proposal. Periodic payout designations alone are not payments.
- Existing company closure revision records may hold a separate raw proposal chart; unapproved client values can be saved without rewriting them. V2 loan economic JSON is nullable. Section 34.4 governs approval and servicing of contracts with explicit bank-servicing terms.
- Additional DB/browser and complete acceptance-register evidence remain release conditions. See `docs/NidhiCore_Financial_Product_V2/IMPLEMENTATION_PROGRESS.md` for completed work and unimplemented paths.

### 34.2 V2 settlement evidence and historical review

- **NIDHI-51A** — V2 deposit publication compares every signed elapsed rate band with the independently approved scoped closure revision. At ordinary premature settlement, the exact opening revision supplies the ordinary elapsed rate and the effective professionally reviewed clause supplies the lock-in, zero-interest period and reduction. The server requires exact agreement on those controls and binds the rule, bundle, company profile and source digests to the settlement quote under the existing lock. A mismatch, uncovered period or absent source requires review. Historical V1 terms, date logic and settlement payloads retain their existing serialization.
- **NIDHI-51B** — The V2 closure comparator is available in the draft scheme preview when the scoped comparator is verified. Draft client rates remain separate. An illustrated difference confers no settlement authority. A qualifying sandbox settlement must reconcile paid interest, accruals, liens, reservations, withholding policy and bank evidence. Section 34.5 governs supported accrual and withholding adjustments.
- **NIDHI-51C** — V2 scheme preview resolves an exact stored revision, validates the complete allocation order and identifies a reviewed rate clause when available. A separate sanction quote under §34.4 supplies the application-specific contract hash.
- **NIDHI-51D** — The migration `20261224180000_nidhi_financial_v2_revision_guards` guards approved closure evidence and V2 lending economics against mutation, including during retirement. It performs no data backfill. The branch-scoped Checker command `reviewLegacyCompoundPayouts` inventories historical compound-periodic FD contracts and verifies their original quote hashes without proposing a financial adjustment. Its payment aggregates cover recorded settled periodic payout attempts only.

### 34.3 Confirmed chart gate and lending servicing simulation

- **NIDHI-51E** — A confirmed V2 final annual closure chart can be published in the sandbox only when it covers the full executable term and every half-open slab produces the exact ordinary result of the signed elapsed schedule and current reviewed rule. The scoped ordinary revision remains separate from the proposed chart. Publication records the evidence, and settlement verifies the active clause and applicable signed slab again. Unconfirmed or conflicting charts remain proposals. V2 payout destination changes require review and a caller-supplied reference alone cannot clear the hold.
- **NIDHI-51F** — A V2 lending preview can opt into the synthetic servicing convention `PRORATE_ANCHORED_EQUAL_MONTH_PERIOD`. It prorates each projected equal-month period by time elapsed within its original calendar boundaries, changes principal at each dated synthetic receipt, and allocates only principal and ordinary interest. Fees, taxes, an authorized payoff and financial execution remain unavailable. The output does not change the contractual schedule or a loan balance.
- **NIDHI-51G** — Customer deposit quotes expose gross maturity payout outside the hashed contract payload. The browser renders the server figure. V2 includes interest designated at maturity and assumes earlier scheduled payouts settle. V1 keeps the existing displayed basis and historical payload.

### 34.4 V2 secured lending execution in the sandbox

- **NIDHI-51H** — V2 origination requires the tenant opt-in, approved effective branch scheme, approved company terms, professionally reviewed applicable rate evidence and signed servicing conventions. A sanction binds the applicant, collateral, exact six-place rate, schedule, order, and evidence to an immutable contract hash. Funding rechecks that contract, current collateral and effective regulatory evaluation, and matches an authorized same-branch bank debit on the signed start date. The funding ledger transaction activates the collateral lock.
- **NIDHI-51I** — Service funded V2 contracts from actual scoped bank-backed events and the pinned economics, including after scheme retirement or origination disablement. Ordinary interest prorates each anchored month, rounds each installment period, and stops accruing at signed maturity. Receipts allocate only ordinary interest and principal. The Checker posts one balanced receipt event per approved intent and bank line. A full early payoff requires a foreclosure quote and a separate decision for collateral release. A same-value-date return can reverse the last effective repayment on an open loan, using a linked bank debit and a distinct correction decision.
- **NIDHI-51J** — Keep sanctioned schedules and V1 serializers intact. V2 timelines and as-of arrears replay bank events and the signed accrual convention. Arrears compare cumulative principal and interest due against effective allocations. V1 servicing, generic ledger posting, generic reversal and reschedule paths cannot mutate V2 obligations. The nullable contract migration has no backfill. Live activation, other accrual and repayment methods, fee collection, post-payoff corrections and revised schedules require their own reviewed policies and verification.

### 34.5 V2 company closure revisions and closing journal

- **NIDHI-51K** — A V2 company closure chart requires independent Checker approval, a scoped professional rule and exact reconciliation with the ordinary result at every signed boundary and month. The product can select the approved branch revision, carry forward the exact chart, and bind its evidence hash. Historical policy-code lookups and backfills exclude V2 chart revisions. Do not approve a conflicting chart under the ordinary path.
- **NIDHI-51L** — A same-business-date V2 preclosure moves principal and net interest into settlement payable. Journal components reconcile recognized and independently recalculated gross interest. The quote and approval bind the adjustment and its accrual and payout references. A signed offset policy permits principal recovery only for scoped, settled bank payments with zero withholding and sufficient principal and accrual. A later effective event, split payout, unresolved or taxed recovery requires review.
- **NIDHI-51M** — A supported taxable V2 closing credit uses an approved company PAN tax-year basis, reconciled prior tax events, verified payee identity and an explicit signed policy. Book withholding and the linked tax event in the same transaction as the settlement payable. Hold cases involving periodic payout history, unlinked tax credits, approved adjustments or active exemptions until their subledgers are reconciled. Beneficiary death claims require a separate verified entitlement flow.

### 34.6 V2 due-date amendments and verified deposit death claims

- **NIDHI-51N** — The default-off tenant setting `nidhi_v2_loan_reschedule` enables prospective due-date amendments for funded contracts. The Maker proposes the first future effective due date, number of days, reason and evidence. The Checker revalidates the contract, receipt position, signed and effective company shift and tenure caps, and the active FD lien and maturity if applicable. Approval adds an immutable scoped revision with no financial posting. Sanction dates, principal, installment amounts and the signed interest clock remain authoritative for economics. Repayment, classification, reports and customer timelines use the as-of amended due dates for servicing.
- **NIDHI-51O** — The default-off tenant setting `nidhi_v2_death_claim` enables a separate scoped case for a sole eligible verified adult account nominee. Require distinct, encrypted, retained evidence for the death certificate, claimant identity, legal entitlement and beneficiary bank transfer. Record independent Checker review, preserve the proof and digests, and pin the case to the settlement. The sandbox premature exception requires a reviewed applicable clause and the signed ordinary elapsed-period rate without penalty. Retain the existing lien and reservation controls. Post a reconciled liability and settle only against the exact reviewed bank debit. The payout intent binds the proof hash and the bank line ID. Joint, minor, disputed and legal-heir cases, post-maturity terms and beneficiary-specific real withholding need their respective reviewed routes. Turning off the opt-in stops new approvals and quotes. A booked liability remains payable with valid proof and bank evidence.

### 34.7 V2 economic loan amendments and verified successor payments

- **NIDHI-51P** — The default-off `nidhi_v2_loan_restructure` setting allows an independently approved economic cutover on the current open business day. The scoped approval binds a signed borrower amendment, separate retained policy evidence, the original signed contract, effective receipts, the reviewed replacement scheme and the proposed financial position. Match the signed and current company tenure and collateral limits. The supported amendment keeps the outstanding principal, retains accrued unpaid ordinary interest as a separate balance, preserves earlier arrears, and switches only subsequent periods to the replacement schedule. It posts no cash or journal event. Servicing and reports replay both periods. The default permits one economic amendment per loan. Capitalization, forgiveness, top-ups and rate increases remain outside this approved servicing path.
- **NIDHI-51Q** — The default-off `nidhi_v2_extended_death_claim` setting adds a single verified joint survivor with a reviewed mandate, or a single verified legal heir with separate retained legal authority and no competing joint or nominee entitlement on record. Require a branch-scoped verified individual and independent Checker approval. Hold competing active proposals for resolution. Bind the claim value date, interest cutoff and bank debit to the same repayment date. Multiple payees, unresolved disputes and already-booked claims with a different bank value date require review. [Gazette of India, Nidhi Rules, 2014](https://thc.nic.in/Central%20Governmental%20Rules/Nidhi%20Rules%2C2014.pdf)
- **NIDHI-51R** — When an approved beneficiary policy applies, bind the verified beneficiary, PAN digest, signed tax review and applicable policy revision into the death-claim and settlement intents. For supported resident individuals, aggregate verified booked credits by the beneficiary's company-level PAN and tax year. Use the applicable signed policy and post its withholding with the liability journal and beneficiary tax event in one transaction. Keep the beneficiary separate from the deceased depositor in the tax subledger. Legacy unlinked credits, unmatched adjustments, qualifying declaration cases and prior interest paid to the deceased require reconciliation. [Income Tax Department, tax payments and withholding regimes](https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/tax-payments)

### 34.8 Phase 7 exceptional servicing and reconciliation

- **NIDHI-51S** — The default-off `nidhi_v2_repeat_restructure` flag permits subsequent NIDHI-51P amendments. Each cutover requires a later open business date, new retained evidence and a separate Checker. Bind the immediate prior revision, signed origin, active/replacement policy caps and ordered receipt history. Replay all effective segments in date order. Require each cutover to conserve principal, unpaid interest and arrears without posting a journal. Servicing can read previously approved segments after the flag is disabled. The database permits one revision per loan and effective date and retains the immutable rows.
- **NIDHI-51T** — The default-off `nidhi_v2_exceptional_death_claim` flag allows a Maker to submit a reviewed legal distribution, including a resolved dispute, with a retained resolution and separate identity and destination evidence for each eligible verified adult. A separate Checker must resolve other proposals before approving. An outstanding exceptional proposal holds ordinary payment. The approved exact payee amounts must sum to the liability. Each independently approved bank debit consumes only its payee amount. Close the deposit and consume the reservation after every debit posts. New-quote multiple-payee settlements use either the signed synthetic no-withholding policy or the reviewed allocation in NIDHI-51V. Use approved post-maturity evidence to settle only contractual maturity earnings for a new claim. A claim against an existing mature or unclaimed liability binds that liability without altering the original posting or quote. That route requires a reconciled liability and either the signed synthetic no-withholding policy or NIDHI-51X approval for previously withheld amounts. Keep unresolved disputes, minors, new overdue interest and payout returns under review.
- **NIDHI-51U** — The default-off `nidhi_v2_legacy_tax_reconciliation` setting allows an existing unlinked booked credit to enter the V2 PAN/tax-year aggregate only when the historical source, branch, date, recipient, gross, tax, net and effective journal allocation reconcile uniquely. A periodic credit additionally requires one settled attempt and the matching bank debit. Tax calculations bind the accepted history in the new quote and tax trace. Historical rows are immutable. Hold missing, duplicated, reversed, adjusted or otherwise ambiguous tax evidence until resolved through NIDHI-51W.


- **NIDHI-51V** — The default-off `nidhi_v2_multi_beneficiary_withholding` flag enables withholding on a new V2 legal distribution. Approved case evidence must state each beneficiary’s gross entitlement and interest, together with verified PAN evidence and the signed withholding policy. Gross entitlements and interest must reconcile to the settlement. The server calculates withholding per PAN and tax year, binds every calculation to the liability quote, and writes one liability journal plus one immutable tax credit per beneficiary in the same transaction. Payout uses each beneficiary’s booked net amount and exact bank evidence. Previously credited liabilities use the independent tax reallocation in NIDHI-51X.
- **NIDHI-51W** — The existing default-off legacy tax reconciliation flag enables a branch-scoped review queue for unlinked history. A Maker submits retained evidence with an optional posting reference. A different Checker can approve an exact link or keep the entry on hold. The service verifies the historic recipient, account, date, figures, effective posting and any periodic bank attempt. Pending, held, stale and ambiguous matches remain blocked. Resolution creates an independently reviewed link. It does not update historical rows, create tax credits, or post a journal. Later quotes bind the approved review and revalidate the posting.


- **NIDHI-51X** — The default-off `nidhi_v2_claim_tax_reallocation` setting allows a Maker to propose a new attribution for an original V2 booked claim tax credit. A retained declaration and signed tax review must support the verified payee PANs, original tax year, and the proposed interest and withheld amounts. An independent Checker revalidates the scope, original claim, effective financial event and policy, evidence and exact totals. Approval appends one immutable attribution per source credit. The original credit, settlement, cash records and general ledger remain intact. Withholding history applies the approved attribution without double-counting the source. A previously taxed unclaimed maturity requires complete approved attribution tied to its approved claimant distribution before net bank payouts can resume. The workflow neither changes the amount withheld nor submits tax return corrections.

- **NIDHI-51Y** — Daily deposit accrual reads scoped accounts in 100-account keyset pages by account number. Load contribution and accrual evidence for each page and use the shared contract calculation. The posting transaction revalidates the date, decision and financial evidence per account. A concurrent replay returns the original record and is counted as already posted. A cutoff with a correction or reversal requires adjustment review.

- **NIDHI-51Z** — Conditional V2 loan comparisons use the existing sandbox scheme preview under branch scope. The stored scheme supplies the rate, cadence, calendar, rounding and allocation order. `INTEREST_ONLY` is now also executable inside `LOAN_V2` (`principalComponent = 0.00` before maturity, full principal on the final instalment, `regularEmi = null`). Actual/365 EMI, bullet and part-payment recast comparisons return a distinct preview digest with no sanction, repayment or amendment authority. Preserve the executable terms schema, signed schedules, financial events, bank evidence and ledger during these comparisons.

## 35. NidhiCore V2 Policy Governance, Granular RBAC & Statutory Overrides (`NIDHI-52`)

- **NIDHI-52** — Additive V2 governance extension preserving all existing policy, calculation, approval, and audit pipelines:
  - **Schema & Immutability (`20261225120000_nidhi_policy_governance_overrides`, `lib/scope.ts`):** Added `NidhiStatutoryOverride` (`nidhi_statutory_overrides`) registered in `SCOPED_MODELS` with MySQL `BEFORE DELETE` (`nidhi_stat_override_no_delete`) and post-approval `BEFORE UPDATE` (`nidhi_stat_override_immutable_approved`) triggers. Original statutory rule values are stored separately and never overwritten.
  - **Role & Permission Matrix (`lib/nidhi/authority.ts`, `lib/nidhi/governancePermissions.ts`):** Additively extended `NidhiFinancialAuthorityRole` with `management_authority` and `branch_manager` (plus optional `approvalLimitAmount` and `delegationRef`). `resolveNidhiGovernancePermissions()` enforces granular permissions where `superadmin` (System Administrator) does NOT automatically hold financial policy approval, company authority override approval, checker override approval, activation, or closure approval rights; CA/CS/Legal reviews stay isolated to their disciplines; Branch Manager is bounded by delegated limits; and Teller executes only previously approved transactions.
  - **Controlled Statutory Override Workflow (`lib/nidhi/regulatory/statutoryOverride.ts`):** Implements `DRAFT -> SUBMITTED -> PROFESSIONAL_REVIEW -> COMPANY_AUTHORITY_APPROVAL -> AUTHORIZED_CHECKER_APPROVAL -> APPROVED -> ACTIVE -> EXPIRED | REVOKED | SUPERSEDED` with `REJECTED`/`CANCELLED` paths, tenant-row locking (`FOR UPDATE`), CAS transitions, strict segregation (`initiator != authorityApprover != checker`), professional review routing for all 9 subjects (supporting both in-app reviewers and external uploaded CA/CS/Legal evidence), and separate `complianceStatus` (`COMPLIANT | VERIFIED_STATUTORY_EXCEPTION | PENDING_COMPLIANCE_REVIEW | NON_COMPLIANT_DEVIATION | EXPIRED_EXCEPTION`). `COMPANY_EXCEPTION` defaults to `NON_COMPLIANT_DEVIATION` with `liveTransactionEligible = false`, blocked from live settlement by `assertSettlementOverrideLiveEligible()`.
  - **Policy Resolver, Operational Policies & Closure Checks (`lib/nidhi/regulatory/policyResolver.ts`, `lib/nidhi/governanceOperationalPolicies.ts`, `lib/nidhi/deposits/{closureEvidence,settlement}.ts`):** Extends `resolveEffectivePolicyContextInTx()` with scope-precedence override resolution (`TRANSACTION > BRANCH > PRODUCT > PRODUCT_CATEGORY > POLICY_VERSION > COMPANY`), tenant isolation, and expiration/revocation enforcement. Stores Category C policies (`OPERATIONAL_APPROVAL_LIMITS`, `MATURITY_CLOSURE_POLICY`, `LOAN_FORECLOSURE_POLICY`) in `AppSetting` (`group: 'nidhi_operational_policy'`) with Maker–Checker activation and server-side previews (`evaluateLoanForeclosurePreview`, `evaluateOperationalApprovalAuthority`, `buildClosureComparisonPreview`, `detectClosureStatutoryConflicts`).
  - **APIs, UI & i18n:** Extended `/api/nidhi/customer/{regulatory,governance,staff}`, `Compliance` (`Statutory Overrides` & `Operational Policies` tabs), `Phase3SectionClosureDisclosures` (conflict warning + override link), `CustomerStaffClient` (new authority roles + limits), and all 6 locales (`en, ta, hi, te, kn, ml`).
- **NIDHI-52 integration boundary (2026-12-26)** — Override reads, reviews, mutations and dashboard totals must respect the active branch and any stored branch restrictions. Only the designated reviewer for the current stage can reject an override. Activation uses the server business date. The policy resolver must respect product restrictions, the effective policy version and professional eligibility. An override cannot grant eligibility on its own. Conditional opinions can complete review for simulation but cannot establish live eligibility.

### 35.1 V2 sandbox settlement and approval controls

- **NIDHI-52E** — In the sandbox, `previewInternalFd` accepts only illustrative inputs from scoped staff with ledger evaluation access. It samples each final annual slab at its first eligible date with simple Actual/365 interest. V1 includes the final completed month. V2 excludes the upper endpoint. Coverage must run continuously from the interest threshold to the selected contractual tenure. No penalty is deducted again. This read-only tool uses no regulatory lookup, produces no approval or payable quote, and leaves chart confirmations and product versions unchanged.
- **NIDHI-52F** — The tenant setting `nidhi_fd_v2_verified_closure_overrides` defaults off. When enabled, the FD closure checker may bind an approved custom chart to all three verified, applicable scalar exceptions and any applicable verified slab exception. The reviewed source, exact rate equivalence (including boundary months), independent approval, evidence and date coverage are still required. Publication and opening recheck the approval IDs, scope, expiry, ordinary schedule and cap. A change to the bound overrides holds settlement for review. Internal illustrations never qualify as this evidence.
- **NIDHI-52G** — Local internal product execution is separate from professional verification and from preview. It defaults off. Set `NIDHI_INTERNAL_PRODUCTS_BRANCH` to the selected branch ID only in the local sandbox. The local development/test edition must match the tenant, app and branch, use a loopback sandbox database, have no production execution or live credentials, and use an approved synthetic profile. The ordinary deposit and lending execution evaluator may treat source-only unavailability as sandbox simulation for the listed commands, retaining the original reasons. No statutory source, review or exception is promoted. Keep the ledger, bank, authority, tax, eligibility, company limits, independent approval and emergency-stop checks.
- **NIDHI-52H** — In that mode the independently approved `CLIENT_CUSTOM_SLAB` embedded schedule supplies the final annual rate. V2 interprets proposals as annual, lower-inclusive and upper-exclusive for testing only, including pending chart confirmations. V1 includes the last completed month. Validate coverage and the V2 chart against the submitted rows. Use the signed terms, actual contributions and preclosure accrual adjustment journal. Bind the training mode and profile to the quote and check them again before payout. The V2 loan contract records the local profile and company spread instead of a professional bundle. Explicitly disabled loan origination stays disabled. Use a disposable schema and `NIDHI_TEST_INTERNAL_PRODUCTS=1` with `npm run test:ci:nidhi-phase4` for the internal scenario, then a fresh schema without the switch for professional regression coverage. Never migrate training contracts or settings into production.

- **NIDHI-52A** — FD and RD premature settlement checks the professionally reviewed D10 clause and the signed closure revision. The supported rule codes are `RULE_13_6_MIN_LOCK_IN`, `RULE_13_6_ZERO_INTEREST_PERIOD`, `RULE_13_6_RATE_REDUCTION`, and `RULE_13_6_PRECLOSURE_SLAB_CHART`. Scalar inputs are respectively `minLockInMonths`, `noInterestBeforeMonths`, and `penaltyRateReductionPct`. `RULE_13_6_PRECLOSURE_SLAB_CHART` (subject `STATUTORY_INTEREST_ELIGIBILITY`, requiring both `CS_OR_LEGAL` and `CA` reviews) validates `{ rateInterpretation: 'FINAL_ANNUAL_PCT', boundaryConvention: 'INCLUSIVE_LOWER_FIRST', slabs: [{ fromMonths, toMonths, annualRatePct }] }`, rejects inverted ranges and interior overlaps while permitting touching boundaries, applies the matched final annual rate without double penalty subtraction, and blocks live settlement when non-verified (`COMPANY_EXCEPTION` / expired / revoked). `resolveClosureRules()` runs on both `DEPOSIT_V2` and `V1` premature closure quotes (no-op when no active `RULE_13_6_*` overrides exist). The original value and review subject must match. The resolver uses product ID, FD/RD category, active branch, policy version and the scoped approval intent derived from the account and request key. Conflicts with the signed rate, incomplete evidence and noncompliant exceptions hold the quote. The quote records a comparison and binds applicable overrides. A later expiry or revocation blocks payment on a booked exception. A booked liability is never repriced.
- **NIDHI-52B** — V2 sandbox quotes bind the active company policy IDs, versions and digests. Missing policies preserve the old path. Invalid or competing active configurations block use. The maturity policy checks the bank or renewal channel and required tax evidence. An automatic processing preference never authorizes an automatic debit. V2 loan prepayment checks principal paid ahead of the signed schedule. Full foreclosure uses the reconciled servicing balance, effective economic revisions and signed accrual convention. Policy fees are for comparison only on signed `NO_CHARGES` contracts. Pending cheques and unresolved penalties still block settlement.
- **NIDHI-52C** — For governed closures, review and posting recheck decision authority. The net deposit payment or contractual loan payoff determines the limit. A required branch manager signature must fit both personal and policy limits. Management can approve escalations. Neither can replace the independent ledger checker. Before checker review, the sandbox Approvals page shows eligible branch managers and management delegates the scoped, unexpired requests they can sign. The confirmation sends `signOffClosureLimit` with `requestId`, `expectedRevision`, `expectedQuoteHash` and `amount`. A valid signature prevents duplicate sign-off and enables approval by a different checker. Signing does not execute the transaction. The server verifies these against the scoped request and binds sign-off to its policy evidence and payload. Required documents need distinct scoped evidence records for the subject. The checker verifies their content. Successful ledger replays return the original event. Production execution remains disabled.
- **NIDHI-52D** — In the sandbox deposit workspace, the maker submits a quoted closure and its liability posting for independent review. The checker posts the liability with both authorized decisions and records the same event on both workflow requests. An ordinary payout requires a separate approval and an unmatched debit with the settlement's reference, amount, and posting date. The payout records its own ledger event. Preview shows evidence from the matching submitted request.
- **Verification** — `tests/e2e-business/nidhiLoanV2LifecycleDb.test.ts` exercises bank-backed payoff, FD and RD posting and payout, stale quotes, override review, expiry, escalation, tax and replay. Run migrated suites against separate disposable loopback schemas or sequentially because each fixture controls the single active tenant. The closure browser suite uses the real maker, checker, branch manager and management screens. It covers FD and RD early closure, loan foreclosure, threshold routing, exact bank matches, balanced journals and retries of all three posting commands. See `tests/e2e-business/nidhiClosureBrowser.md` for the run commands.

- **NIDHI-52I** — Company Policy Manager at `/company-policies` uses branch-specific FD, RD and loan limits for new scheme publications. The default-off tenant setting `nidhi_company_product_policies` enables the queue and requires an independently approved policy for each product being published. Explicit branch-valid Maker, Management Authority and Checker grants are required. Only the Checker can replace the active revision. Preserve immutable submitted terms, reviewed evidence, user identities, timestamps and audit entries. Management or Checker can reject a pending revision. Revert business terms by submitting a fresh revision.
- **NIDHI-52J** — Reuse the professional effective context, archived source and reviewed clauses D07, D09 and D10 for FD/RD or E06 for loans. Resolve them on submission, endorsement and approval and again for both the publication day and scheme start date. Stale evidence blocks approval and publication. A policy ceiling can only further restrict the underlying product controls. Existing contracts remain unchanged. The standard production web host can expose policy administration only to the configured `NIDHI_POLICY_ADMIN_TENANT_ID` and the authenticated user's home branch. NIDHI_CORE continues to accept only sandbox editions. This feature grants no live ledger access. See [activation notes](docs/COMPANY_POLICY_MANAGER.md).
- **NIDHI-52K** — The standard host can separately enable the manual bank operations API under a time-limited, dual-signed, branch-specific release. The sandbox manifest table, provider router and internal training mode confer no manual authority. Revalidate the staff grant, scope, approved professional context, release digest and posting matrix inside the ledger lock. Use only approved V2 contracts, independently reviewed workflows and current India dates. Preserve the standard workflow and ledger controls. Manual statements require a retained PDF, independent matching and single-use evidence. No bank network request is made.
- **NIDHI-52L** — For an exceptional live FD chart, bind the three scalar exceptions and separate final slab exception to the release, archived instruments, professional opinions, company revision, submitted chart and signed rate schedule. Resolve each applicable month before publication, preserve the original comparison, revalidate at settlement and check the recorded exceptions again before payout. Administrative approval cannot grant an exemption. See [operations guide](docs/PRODUCTION_OPERATIONS.html).
- **NIDHI-52M** — Loan stepped-rate / overdue-tier slabs (`RULE_16_LOAN_STEPPED_RATE_SLAB`, subject `STATUTORY_INTEREST_ELIGIBILITY` requiring `CS_OR_LEGAL` + `CA`, default-off tenant flag `nidhi_loan_v2_verified_rate_slabs`) mirror the FD custom-slab governance model with zero hardcoded client rates or day cutoffs. `lib/nidhi/loanRateSlabs.ts` validates Maker-input non-overlapping `DUE_DAY_WINDOW`, `OVERDUE_DAYS`, and `OVERDUE_MONTHS` tiers (`FINAL_ANNUAL_PCT`) and computes exact sample monthly interest server-side. `lib/nidhi/loanRateGovernance.ts` requires an `ACTIVE` `VERIFIED_STATUTORY_EXCEPTION` matching the scheme's tiers (or local sandbox synthetic mode under `localProductScope`); `COMPANY_EXCEPTION` and expired/revoked overrides fail closed. `enforceCompanyPolicy()` checks every slab tier against the active Company Policy `maximumRate`. Optional `allowMultiTranche: true` on `LOAN_V2` schemes enables subsequent bank-debit-backed top-up disbursements (`lib/nidhi/loanV2Tranches.ts`, targetKind `disburseLoanTranche`) stored as additional `NidhiFinancialEvent` (`kind: 'loan_funded'`, `sequence >= 2`) rows without mutating `nidhi_secured_loans.v2_contract` or requiring a schema migration, while enforcing cumulative scheme principal, member exposure cap, collateral LTV, and chronological event ordering across servicing, repayments, and Loan Timeline reads. Canonical V2 loan schemes expose Checker `Approve` and `Return` actions directly in `/nidhi/app/lending?tab=terms`.

- **NIDHI-52N** — The optional LOAN_V2 CALENDAR_MONTH basis requires monthly INTEREST_ONLY, a signed monthlyDueDay from 1 through 31, and ACTUAL_365_FIXED servicing. Existing EQUAL_MONTH contracts retain NIDHI-51I. Count the disbursement day and exclude the cutoff day. Apply value-dated funding and principal receipts before that day's accrual. Sum principal times annual percentage over actual days, divide by 36,500 and round once per bill. Bill at month-end for the next month's clamped due day. Combine any final amounts falling due at or after signed maturity into the maturity bill. Never compound unpaid interest. The signed allocation order applies to billed interest and principal. Settle residual earned interest at payoff.
- **NIDHI-52O** — Calendar servicing uses the signed base rate until a qualifying bill remains unpaid after its effective due date. Age the oldest unpaid bill, including partial payments. Apply completed-month tiers starting the day after each clamped anniversary, then overdue days, then the late day window held across month rollover. Clearing overdue bills restores the base rate on the value date. Schedule quotes assume timely payments. The timeline distinguishes current interest due from all earned interest. Preview compares all custom rates to the effective ceiling. Outside internal synthetic training, NIDHI-52M chart approval does not waive the rate ceiling or same-class base-rate check.

- **NIDHI-52P** — Fresh secured lending requires approved membership and eligible security. Only FD_LIEN requires a deposit. Keep GOLD (including silver with explicit millesimal fineness and a pure-silver rate), PROPERTY and FD_LIEN independent of repayment method. The branch lending workbench uses effective approved terms, funded unexpired FD candidates and verified packets. A quote reserves nothing. Compare collateral, current exposure, scheme and available audited tier limits on the server. A missing or unsigned boundary needs review. Checks for recorded overdue, NPA, written-off or positive DPD loans run before quote, sanction, funding and additional draws. A company spread warning does not authorize an override.
- **NIDHI-52Q** — Intake and dual custody alone cannot establish a pledge or mortgage. For newly linked packets, require the scoped valuation ID, approved member, independent custody event, encrypted document and independent SECURITY_VERIFIED event. The packet barcode identifies the document, while the valuation ID links the quote, decision and loan security. Create the loan-backed collateral row and pledge the packet in the sanction transaction. Recheck ownership, document, validity and reservation at funding and additional draws. Release the matching packet atomically with collateral release. Preserve previously originated loan-linked collateral without intake valuation IDs. NSC, other government securities, insurance and RD security remain unavailable.

## 36. NidhiCore Loan V2 Payments, Accrual Accounting, Penalties & Channel Controls (`NIDHI-53`)

- **NIDHI-53** — Additive contract implementing `docs/nidhi-loan-v2/IMPLEMENTATION_PLAN.md` (Phases 0–6) while preserving shipped legacy behaviour, historical `nidhiPostingMatrixHash`, `rules`, `loanV2ReceiptRule`, `v2SettlementRules`, and V1/V2 quote hashes byte-identically:
  - **Default-Off Capability Flags (`lib/features.ts`):** Added 8 tenant flags to `FEATURE_FLAG_KEYS`, all defaulting to `'0'`: `nidhi_loan_v2_only_origination` (distinct from `nidhi_v2_loan_origination`), `nidhi_loan_v2_accrual_accounting`, `nidhi_loan_v2_penalties`, `nidhi_loan_v2_upi_channel`, `nidhi_loan_v2_cash_channel`, `nidhi_loan_v2_cheque_channel`, `nidhi_loan_v2_portal_channel`, and `nidhi_loan_v2_external_adapter`. Existing loans always route by persisted contract generation (`schemeVersionId` / `v2Contract`), never by current flags.
  - **Additive Schema & Immutability (`20261227203000_nidhi_loan_v2_payments_accrual_penalties`, `lib/scope.ts`):** Added 6 scoped models — `NidhiPaymentIntent` (`nidhi_payment_intents`), `NidhiPaymentEvidence` (`nidhi_payment_evidence`), `NidhiLoanInterestAccrual` (`nidhi_loan_interest_accruals`), `NidhiLoanChargeObligation` (`nidhi_loan_charge_obligations`, CHECK `nidhi_loan_charge_amounts_check`), `NidhiLoanChargeSettlement` (`nidhi_loan_charge_settlements`), and `NidhiCashPolicyReservation` (`nidhi_cash_policy_reservations`) — protected by 12 MySQL 8.4 triggers (no DELETE on any table, freeze posted/consumed/identity fields on update, append-only charge settlements, guarded cash reservation transitions). Uniqueness enforces `(tenantId, appType, idempotencyKey)` on intents/charge settlements, `(tenantId, appType, channel, providerRef)` cross-channel evidence dedup, `(tenantId, appType, loanId, cutoffDate, basis, sequence)` on accruals, and `(tenantId, appType, loanId, chargeKind, sourceRuleRef)` on obligations.
  - **Phase 0 & Phase 1 (`lib/nidhi/loanV2ExposureReport.ts`, `lib/nidhi/loanV2Readiness.ts`, `lib/nidhi/loanV2Contract.ts`, `lib/nidhi/lending.ts`, `app/api/nidhi/loans/route.ts`, `app/api/v1/loans/route.ts`, `app/api/v1/loans/[id]/renew/route.ts`):** Scoped read-only exposure & reconciliation report by branch and contract generation (`readOnly: true`, `repairsApplied: false`, never infers zero legacy exposure from an empty sandbox). When `nidhi_loan_v2_only_origination === '1'`, all origination entry points require passing readiness prerequisites (approved effective V2 scheme with servicing, approved terms, active policy, applicability profile, explicit interest-income mapping, distinct active maker/checker) and reject legacy sanctions with zero fallback while preserving `existingSanction: true` funding for already-sanctioned loans.
  - **Phase 2 (`lib/nidhi/paymentIntents.ts`, `lib/nidhi/loanV2ReceiptReader.ts`, `lib/nidhi/customerLending.ts`, `lib/nidhi/customerPolicyDecision.ts`):** Separate `approvalState`, `settlementState`, and `evidenceState` machines; posting requires `APPROVED` + `VERIFIED` + fresh quote + independent approver (`checker !== initiator`), deterministic lock order (`nidhi_secured_loans` → `nidhi_payment_intents` → `nidhi_payment_evidence` → `bank_statement_lines`), zero external HTTP calls inside DB transactions, compensating reversals keeping history intact. Versioned receipt & disbursement reader handles historical `loan_v2_bank_receipt` plus all new V2 channel receipt kinds with keyset paging, effective reversal filtering, and multi-tranche `loan_funded` reads.
  - **Phase 3 & Phase 4 (`lib/accounting/postingKeys.ts`, `lib/accounting/nidhiPostingPlan.ts`, `lib/accounting/nidhiLedger.ts`, `lib/accounting/nidhiLedgerControls.ts`, `lib/nidhi/loanV2Accrual.ts`, `lib/nidhi/loanV2Penalties.ts`, `lib/nidhi/recoveryProvisioningRules.ts`, `lib/nidhi/recoveryLifecycle.ts`):** Added posting keys `penalty_receivable`, `loan_provision_expense`, `loan_loss_provision`. New direct-income and accrual-basis V2 receipt rules (`loan_v2_direct_bank_receipt`, `loan_v2_{upi,cheque,branch_cash,agent_cash}_receipt`, `loan_v2_accrual_{bank,upi,cheque,branch_cash,agent_cash}_receipt`), accrual/penalty/fee/handover/provision rules all live outside frozen `rules` with single gross debit lines and zero-leg omission. Accrual-basis receipts credit `loan_interest_receivable` / `penalty_receivable` (zero duplicate income at receipt; never mix direct-income and receivable basis). `independentBooks` covers `savings_liability`, `interest_income`, `penalty_income`, and `penalty_receivable`; `combinedReceipt` generalizes across single-gross-debit receipt kinds. NPA/recovery fixes add `appType`/`branchId` scope (`SCOPE-1/2/3`), pass `additionalTranches` to `readV2LoanEconomics`, unify `monthsInNpa`, and support income-suspension/cure-hold hooks. Penalties/fees bind exact obligation ID + version, reject unallocated excess, require separate waiver authority, and block closure with open dues (`executeLoanForeclosureQuote` also guards unpaid penalties).
  - **Phase 5 & Phase 6 (`lib/nidhi/cashPolicy.ts`, `lib/nidhi/execution/channelContracts.ts`, `lib/nidhi/teller.ts`, `lib/nidhi/banking/bankGovernance.ts`, `lib/nidhi/deposits/{fdLifecycle,savingsAccount}.ts`, `lib/nidhi/collections.ts`, `lib/nidhi/customerCollectionsTeller.ts`, `lib/nidhi/reports.ts`, `lib/nidhi/customerReports.ts`, `lib/nidhi/memberPortal*.ts`):** Central dynamic cash policy engine with zero hardcoded statutory tax thresholds/dates and atomic `NidhiCashPolicyReservation` limits (`payerKey` SHA-256 digest). Isolated synthetic channel contracts enforce timeout → `UNKNOWN` → status lookup (no blind resend) and cross-source callback dedup. Fixed cheque `targetType: 'LOAN'` casing and `assertLegacyLoanServicing` intake/clearing guards; `manualMatchBankStatementLine` requires and persists `matchedJournalLineId`; `savingsAccount.ts` rejects instant cleared `CHEQUE`, handles `INTEREST_CREDIT`/`CLOSURE_PAYOUT` reversals cleanly, fails closed on missing cash-limit policy or strict/partial GL config; `fdLifecycle.ts` adds `SCOPE-3` checks, real replacement-lien verification, and blocks V2 collateral substitution without amendment; reports pass `additionalTranches` + `monthsInNpa`, include accrual revisions, fix RD reversal cutoffs and maturity lien filters, enrich `FD_RD_DEPOSIT_LEDGER`, and emit `cin: null` instead of `tenant.slug`; member portal DB-scopes reads, reveals `REVERSED` savings rows, includes V2 loan events in statements, and gates/routes V2 loan payments through server quotes.
  - **Release Boundary:** Live external payment/bank providers, real legacy portfolio migration, and production enablement of these flags remain disabled and blocked pending external CA/CS/Legal review, security audit, and real-MySQL staging sign-off.
  - **NIDHI-53A — Permanent V2-Only Origination Cutover (2026-12-27):** Per explicit product directive, legacy loan origination and legacy loan UI are permanently disabled and removed in favor of `LOAN_V2`:
    - `lib/features.ts` (`isNidhiLoanV2OnlyOriginationEnabled`) and `lib/nidhi/loanV2Readiness.ts` (`isLoanV2OnlyOriginationEnabled`, `assertLegacyOriginationPermitted`, `resolveDraftGeneration`) always enforce `LOAN_V2`-only origination and reject `LEGACY` drafts/sanctions with `NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED` (preserving `isExistingSanction: true` for already-sanctioned loans awaiting funding).
    - `quoteNidhiSecuredLoanFromServer`, `sanctionNidhiSecuredLoanInTx`, `customerPolicyDecision.ts` (`sanctionLoan`), `proposeNidhiLoanScheme`, `approveNidhiLoanScheme`, `/api/nidhi/customer/lending`, `/api/nidhi/customer/deposits`, `/api/nidhi/loans`, `/api/v1/nidhi/loans/quote`, `POST /api/v1/loans`, `POST /api/v1/loans/[id]/renew`, and `createLoan` server action unconditionally require `LOAN_V2` (`schemeVersionId`/`v2`) or return `403 NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED`. Legacy `GET /api/v1/loans` read-only access and `assertLegacyLoanServicing` guards remain intact for historical audit/reconciliation.
    - UI consolidation: `CustomerLendingClient.tsx` removes the separate `Secured Loan Quotation` button/modal, legacy Maker/Checker sanction forms, legacy `approveLoanScheme`/`loanSchemes` tables, and `!schemeVersionId` servicing fallbacks; `LoanV2SanctionModal` is the single V2 origination entry point with full V2 quote breakdown, repayment schedule preview, Maker-only V2 draft intake (`saveLoanApplicationDraft` bound to `generation: 'LOAN_V2'` + `schemeVersionId`), and `?member=` / draft handoff. `/nidhi/loans` and `/[module]/loans/new` redirect to `/nidhi/app/lending`, `SecuredLoansWork.tsx` is removed, and `customerLending.ts` excludes archived/soft-deleted and non-V2 loans from portfolio lists and summaries.
    - In loopback `nidhi_sandbox_local`, the 5 synthetic legacy trial loans (`LN-TRIAL-001..005`) were archived (`status: 'closed'`, `closureType: 'archived_legacy'`, `deletedAt` set, collateral released, `auditLog` appended) without mutating or deleting immutable `nidhi_financial_events`, `journal_entries`, or `nidhi_policy_decisions`.


- **NIDHI-54** — The default-off tenant flag `nidhi_workspace_settings_enabled` exposes `/nidhi/app/settings` to company superadmins in the customer workspace. Use the authenticated tenant and authorized branch, the existing demo write guard, and the tenant lock to apply versioned `nidhi_display_preferences` with an atomic audit entry. Preserve explicit personal language and theme choices. Keep logo bytes out of audit history. Currency and time zone affect presentation only. Preserve INR accounting, India business dates, immutable document values and machine-readable exports. The native Nidhi directory may consume additive formatted loan, deposit and schedule fields while preserving existing raw API fields and permissions.
