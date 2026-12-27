# Nidhi loan V2 and deposit payments implementation plan

**Status** — Proposed engineering work. No permission to move money, enable live channels, retire historical records or change signed contracts. [Agent prompt](AGENT_PROMPT.md) · [Discussion](chatgpt-conversation://6b311c64-efe0-83ee-8d8e-524a2cc1c73d) · [Engineering reference](../../ENGINEERING_REFERENCE.md)

## Decision

Use LOAN_V2 for all new secured loans after each tenant passes readiness. Keep legacy loans serviceable through payoff and historical review. Keep funding and additional tranches bank-debit-only. Give V2 one server-side allocation path shared by authorized payment modes. Keep a separate accounting policy for recognizing income. No V3, destructive reset, silent loan conversion or general-purpose ledger bypass.

Three decisions must remain independent. The signed contract determines what is owed. Evidence and policy determine when money counts as received. The approved posting matrix determines how to book it. A portal or field agent initiates a payment. Neither proves settlement.

## What the working tree shows

| Evidence | Consequence |
|---|---|
| [Contract](../../lib/nidhi/loanV2Contract.ts), [tranches](../../lib/nidhi/loanV2Tranches.ts), NIDHI-51H–J and NIDHI-52M–Q | Preserve opt-in, immutable economics, rate slabs, calendars, security and custody. A missing or invalid V2 payload on a versioned record must block servicing. |
| [Posting plan](../../lib/accounting/nidhiPostingPlan.ts) and [ledger](../../lib/accounting/nidhiLedger.ts) | V2 bank receipts credit interest income. Legacy cash credits interest receivable. The existing interest_accrued rule books deposit expense. These facts alone do not establish duplicate income or correct legacy receivables. Trace actual journals before changing recognition. |
| [V2 servicing](../../lib/nidhi/loanV2Servicing.ts) | Reads bank receipts, adds principal and interest, blocks pending cheques and unpaid penalties. Adding a UI option alone cannot settle either. |
| [Collections](../../lib/nidhi/collections.ts), [portal](../../lib/nidhi/memberPortalPayments.ts), [lending route](../../app/api/nidhi/customer/lending/route.ts) | Legacy guard, portal balance check and loanV2BankPayment approval serve different purposes. Route V2 to its own quote before accepting a portal request. Preserve existing legacy guards. |
| [FD lifecycle](../../lib/nidhi/deposits/fdLifecycle.ts), [accrual](../../lib/nidhi/deposits/accrual.ts), [withholding](../../lib/nidhi/deposits/settlementWithholding.ts), [provisioning](../../lib/nidhi/provisioning.ts) | Existing implementations need reconciliation tests and coverage assessment. Reuse verified behavior. |

## Delivery sequence

Each phase ends with executable evidence and an independently reversible enablement decision. New flags below describe capabilities, not existing setting names. Register tenant gates using lib/features.ts and established Nidhi settings. Default all new capabilities off. Keep approved policy versions and effective dates with each transaction.

### 0. Establish baseline and exceptions

- Run calculation and targeted Nidhi tests. Record worktree state, existing failures and current matrix hashes. Preserve in-progress edits. Read NIDHI-51 and NIDHI-52 in the current checkout.
- Build a scoped, read-only report by branch and contract generation. Include pending sanctions, active, overdue, closed, malformed contracts, unsettled instruments, outstanding approvals, liens, reversals, economic revisions and unmatched bank lines. Use synthetic fixtures if no authorized data exists. Never infer zero legacy exposure from an empty sandbox.
- Trace funding, accrual, receipt, return, manual journal, provisioning and closure entries to subledgers. Reconcile opening balances plus effective movements to closing balances per account and loan. Separate calculated interest, GL receivable, recognized income, suspended interest and unapplied amounts. Report missing links and discrepancies without repairs.
- **Exit** — Known-good bank receipt and legacy examples reproduce exactly. Every unexplained balance blocks that portfolio's cutover. A proven defect gets a failing regression test before a fix (STABLE-1).

### 1. Control origination and eligibility

- Add a tenant V2-only origination gate distinct from nidhi_v2_loan_origination. Require approved effective schemes for every enabled branch/product, reviewed terms, policy evidence, posting mappings and trained authorized roles. Gate all creation paths including direct API, imports and copied applications. Reject missing prerequisites with a localized reason. Never fall back to legacy.
- Bind in-flight applications to their original generation. Inventory and explicitly resolve pending legacy sanctions before cutover. Revalidate at approval and funding. Route existing loans by persisted contract, independent of current origination settings. Keep the historical reader indefinitely. Consider retiring legacy writes only after no open obligations, pending returns, disputes or reconciliation items remain and retention review is complete.
- **Exit** — Untouched tenants behave identically. Enabled tenants cannot originate legacy loans. Turning origination off still permits valid servicing, returns and audit reads.

### 2. Establish common payment and evidence records

- Extend existing intents, decisions, instruments and events where possible. Add nullable links or new tables through additive Prisma migrations only where missing. Store scope, member, loan, operation, channel, initiator, currency, decimal amount, value date, evidence identity, quote digest, policy and matrix versions, contract hash, last effective sequence, expiry, idempotency key, request hash and decision. Link posted event, journal, cash/bank entry, receipt and any compensating event. Preserve old hashes and serializers.
- Use separate approval and settlement states. An intent starts quoted, then submitted, approved, returned, rejected, cancelled or expired. Evidence can be pending, verified, failed or returned. Post only when approval and final evidence both hold for the same payload. Changed amount, date, economics, exposure or policy requires a new quote and decision. Release expired reservations with audit evidence. Never erase posted history.
- Keep routes thin. In lib/nidhi, resolve actor and subject scope, membership, pinned economics, arrears, authority limits, business date, open period and permitted channels. Return allowed actions, guidance, allocation and totals from the server. Use the existing decision workflow and a different Checker. Retain additional foreclosure authorization and separate collateral release.
- In one transaction lock subject, exposure, intent and evidence in deterministic order. Recheck the quote and authority, consume the decision and unique evidence, post balanced journal, event, book movement, subledger, receipt and audit. Enforce database uniqueness for scoped operation keys, evidence consumption across all paths and one successful posting per intent. Exact retry returns the original outcome after scope checks. Conflicting reuse fails. Notify after commit. Never hold a database transaction open across a provider call.
- Add a versioned receipt reader supporting historical bank events and new channel events. Include effective reversals, stable ordering and paging. Update loanV2Servicing, loanV2Tranches, lending, customerLending, customerPolicyDecision, recoveryLifecycle, reports, customerReports, member statements and ledger controls. Search again for literal event filters. Ensure every consumer counts a receipt once. Preserve the old bank command until parity is proven.
- **Exit** — Bank-only parity, concurrent requests, interrupted writes and changed-quote tests pass before adding channels.

### 3. Reconcile income and provisioning

Proposed entries require reviewed company policy and mapped accounts. These are engineering acceptance examples. No automatic historical catch-up.

| Event | Debit | Credit |
|---|---|---|
| Funding or additional tranche | Loan receivable | Verified bank |
| Eligible earned interest under accrual policy | Loan interest receivable | Loan interest income |
| Receipt under accrual policy | Verified bank, branch cash or agent cash | Principal to loan receivable, previously accrued interest to interest receivable, other components to approved accounts |
| Historical direct-income receipt | Bank | Loan receivable and interest income under original matrix |
| Approved penalty assessment on accrual basis | Penalty receivable | Penalty income |
| Settlement of assessed penalty | Receipt account | Penalty receivable |
| Agent handover | Receiving cash account | Agent cash |
| FD opening | Verified bank | FD liability |
| FD interest accrual | Deposit interest expense | Interest payable |
| FD maturity transfer without withholding | FD liability and unpaid interest payable | Matured payable |
| Subsequent payment of matured liability | Matured payable | Verified bank |

- Version the matrix in lib/accounting/nidhiPostingPlan.ts, postingKeys.ts and nidhiLedgerControls.ts. Preserve historical hash inputs. Keep one gross bank line per settlement. Omit zero legs. Enforce debit equals credit, exact decimal precision and a single matching book movement.
- Derive earned amounts from signed V2 periods, actual value dates, tranches, revisions, overdue tiers and maturity. Compute cumulative eligible earnings less effective recognition to date. Persist period, cutoff, basis, calculation trace and event links. Prevent duplicate or overlapping runs with locks and unique keys. Retry safely. Same-day settlement must accrue only the missing eligible amount before clearing it. Unresolved differences, advance interest and closed-period corrections require approved treatment or a hold.
- Validate Nidhi-specific classification and provisioning against recoveryProvisioningRules.ts and provisioning.ts. Define reviewed rules for non-performing asset (NPA) transitions, suspended or reversed income, recoveries, upgrade and provision adjustments. Avoid reusing another module's thresholds. Keep servicing balances separate from recognized GL income. Block unsupported states.
- Prefer prospective activation for new contracts. Existing direct-income loans retain their basis unless a reconciled, independently approved opening adjustment pins a cutoff and excludes previously recognized amounts. Never replay old receipts through a new matrix.
- **Exit** — For a synthetic ₹11,000 receipt with ₹10,000 principal and ₹1,000 already accrued, credit receivables by ₹11,000 total. Incremental receipt income is zero. Repeat after partial accrual, two receipts, reversal, NPA transition and batch retry.

### 4. Enable penalties and fees independently

- Trace preview, signed terms, assessment authority, grace, caps, waiver and current unpaid-penalty guard. Distinguish overdue interest from penalties. Prevent charging the same obligation twice. Keep unsigned fees disabled. A contract without authorized allocation terms needs a separately approved settlement or remains blocked.
- Add assessed, partially paid, paid, waived and reversed evidence. Bind assessment IDs and outstanding versions to the quote. Include penalty and fee components in gross reconciliation, receipt, statement, arrears and payoff. Never count them toward principal or ordinary interest. Use a reviewed direct-income or receivable policy per component, never both.
- Replace the blanket unpaid-penalty block only for the authorized path covering those obligations. Keep old commands fail-closed. Require separate waiver approval and linked reversing entries. Reject unallocated excess and prevent closure with unresolved dues.
- **Exit** — Test penalty-only, mixed, partial, waived, stale, duplicate, unsupported and returned payments. Confirm preview creates no postings.

### 5. Roll out channels one at a time

Apply this target matrix only to enabled, reviewed workflows. Existing unrelated behaviors remain unchanged. A supported channel still requires a positive server policy decision.

| Operation | Bank transfer | UPI | Cheque | Cash |
|---|---|---|---|---|
| Loan funding and tranches | Matched debit | Deferred | Deferred | Block |
| Principal, interest, approved penalties | Matched credit | Verified credit | Cleared credit | Conditional teller or field |
| Foreclosure | Matched credit | Verified credit | Cleared with fresh payoff | Separate explicit permission |
| FD opening and shares | Matched credit | Verified credit | Cleared credit | Keep blocked |
| RD instalment and savings deposit | Matched credit | Verified credit | Cleared credit | Reviewed existing custody paths |
| FD payout | Matched debit | Deferred | Deferred | Block |
| Savings withdrawal | Matched debit | Deferred | Deferred | Reviewed branch controls |

1. **Bank and UPI.** Preserve exact account, branch, reference, direction, date, amount and unused line matching. UPI references, screenshots and portal submissions are claims only. Deduplicate across manual statements, gateway and portal. Keep unmatched, partial and ambiguous credits in a reconciliation queue.
2. **Central cash policy before cash enablement.** Resolve effective law, company policy, payer identity, direction, product, mode, outstanding balances, exemptions and aggregation windows. Include pending reservations and applicable related transactions. Serialize competing limits. Where aggregation crosses authorized scope, consume an approved restricted decision service or block. Never broaden staff reads. Record rule versions and decision evidence. Do not hardcode the conversation's historical tax references. Review effective dates against the [Income Tax Department transition guidance](https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/objective-and-scope-new-act) and applicable statutory sources.
3. **Teller and field.** Reuse teller.ts, tellerCustodyOps.ts, collections.ts and customerCollectionsTeller.ts. Require an open authorized session, assignment, custody limits and receipt numbering. Capture physical cash only through approved custody controls. Distinguish provisional acknowledgment from final loan receipt. Track rejected funds through authorized return or reconciliation. Match handover, shortages, cash deposit and end-of-day totals. Handover never reduces the loan twice. Offline retries retain the original request key.
4. **Cheque.** Register instrument, present, clear against verified credit or mark bounced, cancelled or expired. No loan reduction before clearance. Resolve the pending-cheque guard only for the exact instrument being settled under lock. Requote at approved value date and renew stale approvals. Other pending instruments retain their holds. A post-clearance return requires a linked correction.
5. **Portal.** Restrict to the authenticated member's eligible loans. Show the same server quote, expiry, payment reference, pending status and final receipt. A member cannot approve, match evidence or post. Reconcile duplicate initiations with staff and bank submissions.
6. **External integration.** Keep manual and virtual execution isolated from live adapters. Model authorized, submitted, pending, confirmed, failed, unknown, reconciled and returned payout states separately from sanction. Require provider credentials, verified callbacks, idempotent dispatch, status lookup after timeout, settlement files and exception handling. Never resend an unknown payout blindly. Preserve matched-debit activation until a separately reviewed policy authorizes any change. Use synthetic adapters for contract tests.

**Exit** — Each mode passes independent enable/disable, invalid evidence, duplicate, out-of-order, cross-channel race, reversal and daily reconciliation tests. Unsupported combinations fail at the server.

### 6. Validate deposits, corrections and customer experience

- Walk FD opening, periodic payout, capitalization, maturity, renewal, premature closure, prior interest recovery, withholding, remittance, unclaimed balances and death claims through existing deposit services. Verify net payout plus withholding and authorized recoveries reconcile to gross entitlement. Deduct tax once at the applicable reviewed recognition event. Preserve existing payable transfers and claim holds. Cover RD arrears and savings withdrawals separately.
- For a synthetic ₹100,000 FD securing a ₹70,000 loan, funding leaves FD principal at ₹100,000. Test owner, available security, expiry, concurrent pledge, blocked withdrawal, maturity under lien, authorized release and attempted double adjustment. No automatic setoff. For a no-tax maturity fixture with ₹8,000 unpaid interest and no lien, reconcile ₹108,000 through matured payable to one bank debit.
- Preserve the current same-value-date last-receipt return boundary for open loans. Reverse original allocations, custody, evidence links and GL effects through independent decisions. Never delete evidence or free a consumed bank line for reuse. Hold later returns, closed loans, intervening activity and closed periods for reviewed adjustment. Recompute effective positions without editing signed schedules.
- Extend LoanV2LifecycleModal.tsx, CustomerLendingClient.tsx, approvals, teller, reconciliation, portal and statements with eligible channels, reasons, component totals, references, pending actions and printable receipts. Keep routine approval and posting a single user action only when existing authority and final evidence permit. Maintain separate sanction, payout, reconciliation and release controls. Use UI-3–7, route helpers, six locales and server values (STABLE-5/8). Test keyboard, nested Escape, narrow screens and portal isolation.

### 7. Release and rollback

| Gate | Evidence required |
|---|---|
| Compatibility | Old commands, contract hashes, exported statements, allocation, bank return and legacy servicing unchanged with flags off. Test disabled origination after funding. |
| Economics | EMI, interest-only, calendar boundaries, rate tiers, rounding, multi-tranche, restructure, part payment, full payoff and as-of replay agree across UI, GL, reports and recovery. |
| Integrity | Two workers race on one line, intent, cheque, cash limit and accrual cutoff. Inject failure after each write. No duplicate event, partial journal, leaked reservation or orphan receipt. |
| Authorization | Wrong tenant, app, branch, member, agent, role, self-approval, revoked authority, expired policy and tampered quote denied. Verify privileged users too. |
| Operations | Daily bank, teller, agent, outstanding, payable, income, withholding, suspense and provision totals reconcile. Exception queue has owner, aging, evidence and resolution history. |

Run npm run test:calc before and after. Start with targeted tests in tests/nidhiFinancialProductV2.test.ts, tests/nidhiFinancialProductV2Integration.test.ts, tests/nidhiLoanRateSlabsAndTranches.test.ts and tests/nidhiDepositsLifecycle.test.ts as relevant. Add focused channel and accounting tests to a CI-reachable runner (X-21). Use npm run test:nidhi-journal and npm run test:nidhi-gates for affected integration gates. Run npm run i18n:check for copy changes. Use dedicated disposable MySQL for transaction tests. Never substitute mocked concurrency for database evidence.

Deploy additive schema and compatible readers first. Shadow-compare without financial writes. Pilot one approved tenant and branch under existing scope, bank first, then each channel separately. Require finance reconciliation, compliance review, operational training, tested backup recovery and provider certification where applicable. Expand only after reconciled close. No live enablement from this plan.

On any mismatch, freeze affected new intents and dispatch, preserve evidence capture, reconcile in-flight funds and route unresolved cases to review. Disable the affected capability without removing readers, historical mappings or servicing for already activated contracts. Never downgrade a posted accrual-basis loan to direct income. Use audited compensating events. Resume after replay, reconciliation and independent approval.

**Completion evidence** — Deliver migrations, feature defaults, tested role and channel matrix, signed-off policy dependencies, before/after trial balances, exception register, runbook, test results and remaining external blockers. Update ENGINEERING_REFERENCE.md alongside changed rules (DOC-1), calculation documentation and cases where applicable, and SESSION_MEMORY.md. Treat missing provider access, regulatory approval or real portfolio evidence as explicit release blockers.
