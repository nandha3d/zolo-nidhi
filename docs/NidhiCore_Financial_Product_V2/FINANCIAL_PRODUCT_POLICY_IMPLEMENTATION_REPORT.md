# Financial product policy implementation report

Worktree `nidhi-v2-wt` on `feature/nidhi-financial-product-v2-foundation` started at `eb2c32ce`. This report covers its local continuation. The implementation brief supplies six suggested phases. Phase 7 here means verification of the requested release. The release is incomplete.

## Implemented

- **Ordinary and equivalent custom preclosure.** `closureEvidence.ts` separates the signed ordinary elapsed schedule, the scoped professionally reviewed clause and the client chart. A Checker can approve a company chart for reuse when every permitted month produces the reviewed ordinary rate. `v2Publication.ts` verifies term coverage and exact matching. `settlement.ts` binds the evidence and books eligible accrual adjustments and withholding with the closing journal. Existing scoped approvals, lien controls and bank-backed payout apply.
- **Lending.** `loanV2Contract.ts` binds the approved scheme, exact six-decimal rate, allocation order, applicant, collateral, schedule and regulatory evidence at sanction. Funding posts against matched bank evidence after rechecking the recorded contract and collateral. `loanV2Servicing.ts` posts value-dated repayments, early payoff and same-value-date returns through separate Maker–Checker intents. `customerLending.ts` renders a bank-event timeline and signed schedule. A separate decision releases collateral after payoff.
- **Historical data.** The approved revision guards apply to V2 loan economics and elapsed deposit-rate evidence. V1 quote and contract payloads retain their legacy serialization. The deposit API includes the branch-scoped Checker inventory for compound-periodic contracts. Historical rows and financial entries remain unchanged during inventory and migration checks.
- **Interface.** The deposit scheme editor displays the reviewed statutory comparison separately from the proposed chart. The opening wizard renders the server's gross maturity estimate. The lending workbench offers localized V2 sanction, repayment and foreclosure dialogs. Scoped accounting configuration keeps origination disabled by default.
- **V2 rescheduling and verified death claims.** Staff can amend future due dates under an independent decision and signed limits. A separate deposit case verifies a sole eligible adult account nominee from four encrypted proof documents. The approved claim ID binds the elapsed-rate quote and the payout references the exact independently approved bank debit.
- **Economic restructures and successor payments.** An independently approved replacement scheme re-amortizes remaining principal from the cutover date and carries unpaid interest separately. A joint survivor or legal heir can settle with independently reviewed authority. The tax posting credits the correct beneficiary's PAN history and the bank payout matches the approved amount, date and reference.

## Evidence

| Area | Local result |
| --- | --- |
| Calculation regression | 185/185 before and after |
| Nidhi gates | 222/222 |
| Targeted V2 calculation and integration suites | 42/42 |
| Migrated MySQL | Core ledger 20/20 and WP19 5/5. Phase 3, Phase 4, Phase 5, the deposit lifecycle and WP29 also passed. The V2 fixture verifies date and economic amendments, borrower and policy evidence, nominee, survivor and heir cases, exact bank payouts, and beneficiary PAN aggregation. |
| Populated migration comparison | The latest upgrade preserved all checked financial rows across seven tables. The four earlier synthetic comparisons also matched their selected rows and hashes. |
| Chromium | Phase 4 and FD/RD suites passed on isolated MySQL. The FD/RD suite verifies Maker upload, Checker approval, and the gated survivor, heir and beneficiary withholding controls. Tests exercise economic cutover and financial settlement at the service and DB layer. |
| TypeScript and locales | Passed |

The Phase 7 MySQL lifecycle passed 6/6 tests on the migrated schema, including a previously booked taxed maturity. It compared the tax row, settlement, financial events, journals and bank evidence before and after reallocation approval and matched them exactly. It covers two economic cutovers, the disputed distribution hold, replay of multiple beneficiary debits, reuse of an unclaimed liability and exact legacy tax matching. Prisma reported zero schema drift. The FD/RD Chromium suite passed and exercised beneficiary withholding fields, the legacy tax review queue and the booked claim reallocation queue. [Chromium intake evidence](../nidhicore-complete-release/evidence/screenshots/deposits-lifecycle/v2-resolved-beneficiaries-maturity-intake.png)

The [acceptance register](FD_RD_LOAN_TEST_EXECUTION_REGISTER.csv) lists all 136 source acceptance IDs and distinguishes partial evidence, implementation holds and cases still unverified. See [migration rehearsal](FINANCIAL_SCHEMA_MIGRATION_AND_ROLLBACK.md), [implementation progress](IMPLEMENTATION_PROGRESS.md) and [golden fixtures](FINANCIAL_CALCULATION_SPEC_AND_GOLDEN_FIXTURES.md) for commands and coverage.

## V2 lending controls and API

The sandbox tenant setting `nidhi_v2_loan_origination` is disabled unless specifically set to `1`. Finance maps `nidhi_v2_loan_interest_income` to an active tenant GL account in the income class. Its mapping is included in the receipt approval digest. Missing legal, bank, account or period evidence halts execution.

All four servicing commands use the existing `POST /api/nidhi/customer/lending` route and branch-scoped authorization.

| Command | Input and approval |
| --- | --- |
| `quoteLoan` and `sanctionLoan` | Quote with `schemeVersionId` and `startDate`. Sanction requires `v2.schemeVersionId`, `v2.expectedQuoteHash` and the existing independent sanction approval. |
| `fundLoan` | Existing funding and ledger approvals, signed value date, source reference and matched debit. |
| `quoteV2LoanPayment` and `executeV2LoanPayment` | Quote accepts loan ID, request key, business date and `REPAYMENT` or `FORECLOSURE`. Repayment includes an amount. Foreclosure derives its amount. Execution requires the current quote hash, an exact bank credit and approval under `loanV2BankPayment`. |
| `quoteV2LoanReturn` and `executeV2LoanReturn` | Loan ID, original receipt event ID, business date and linked bank debit from the same account. Execution requires `loanV2BankReturn` approval. The current path covers the last effective receipt of an open loan on its original value date. |
| `settleLoan` | Existing collateral release approval after the V2 payoff event settles the loan in full. |
| `proposeLoanReschedule` and `approveLoanReschedule` | With `nidhi_v2_loan_reschedule=1`, propose a future effective due date, shift, reason and evidence. Approve the exact returned hash as a Checker. Check signed and current shift and tenure bounds and pledged FD maturity. |
| `proposeV2LoanRestructure` and `approveV2LoanRestructure` | With `nidhi_v2_loan_restructure=1`, submit an approved scheme, term, two scoped evidence files and a reason on the current open business date. Review or approve the exact economic quote via the lending workbench. |

## Verified deposit death claim

Set `nidhi_v2_death_claim=1` only for a tenant where the reviewed path is authorized. The closure-policy editor can select the signed ordinary elapsed-period rate basis. Supply an approved rate band for the applicable elapsed month, including month zero if authorized. Use the deposit maturity workbench to submit the claim, review the documents, quote the settlement and approve its financial steps.

| Deposit API step | Evidence and approval |
| --- | --- |
| `proposeV2DeathClaim` | Account, request key, verified nominee, death date, four retained evidence IDs and verified transfer reference. Use the existing scoped encrypted evidence uploader. |
| `reviewV2DeathClaim` | Separate Checker approves or rejects the case and records review notes. |
| `quoteSettlement` | Use `DECEASED_CLAIM` and the approved `deathClaimId`. Authorize `approveSettlement` and `settlementLiability` for the same quote before execution. |
| `maturityPayout` / `settleMaturityPayout` | Authorize the exact bank line ID, posting date, amount and approved proof and transfer reference. |

With `nidhi_v2_extended_death_claim=1`, the Maker can select a single joint survivor or single legal heir. The survivor path requires the original scoped joint account link and independently reviewed survivorship authority. The legal heir path requires independently reviewed legal authority and a deposit with no competing joint or nominee entitlement. When withholding applies, include the verified beneficiary's PAN evidence, tax review and independently approved policy. The settlement stops for unresolved prior withholding or a bank date different from the quoted repayment date.

## Open release conditions

The Phase 7 increment adds three default-off sandbox capabilities.

| Setting | Supported workflow |
| --- | --- |
| `nidhi_v2_repeat_restructure` | On a later open day, submit a new signed amendment and independent policy evidence through the existing restructure command. The Checker sees the current rate and the candidate schedule. The original contract and each earlier revision remain available for as-of replay. |
| `nidhi_v2_exceptional_death_claim` | Submit `resolvedEntitlement` with the reviewed resolution, verified adult payees, exact currency amounts and separate evidence and bank references. Use `postMaturity.evidenceId` for contractual-maturity-only authority. Supply `postMaturity.settlementId` for an existing payment-pending or unclaimed liability. Review and approve each exact bank debit. |
| `nidhi_v2_legacy_tax_reconciliation` | Resolve an unlinked booked tax row against the unique scoped settlement or periodic payout, effective posting and exact gross/tax/net values. A periodic credit also requires an exact settled bank-backed attempt. The new withholding trace records matched event IDs for audit. |

The multiple-beneficiary withholding path uses `nidhi_v2_multi_beneficiary_withholding` plus the existing claim flags. Record the approved gross and interest allocation, each beneficiary’s PAN evidence, and the signed tax review. Book the new liability once, with one tax credit per beneficiary. Use the amounts shown in the booked distribution to match each bank debit.

Open **Reports and Migration** in Deposits to review unlinked historical tax records. A Maker attaches retained evidence and enters the original ledger posting reference when known. A separate Checker approves a validated link or keeps the record on hold with a reason. Approved matches enter later calculations without altering the original import or posting. The existing exact-match path remains available when no review has intervened.

Live activation remains under the existing deployment and finance controls. Unresolved legacy evidence, capitalization, principal relief, collateral disposal, unresolved legal disputes, overdue-interest additions and bank payout returns remain held. Existing V1 obligations continue on their established paths.

### Sandbox demonstration

1. Save the raw client chart with its original rate label and pending interpretation. Preview it beside the reviewed ordinary closure schedule and attempt Checker approval. The conflicting chart stays in review.
2. Submit a confirmed equivalent company chart under the independently reviewed statutory clause. Approve it as a different user and select the revision in a V2 scheme. The synthetic fixture uses zero interest at months three through five and a six-percent final rate from month six.
3. Inspect paired positive and negative preclosure adjustments and the bank payout. Review the second taxable closure's TDS posting and its linked prior cumulative proof.
4. Sanction an EMI loan, fund it against an exact debit, review the split repayment, reverse and replace it, then quote and settle early payoff before collateral release. Use the FD-lien case for the equal-principal scheme, maturity boundary and duplicate lien check.
5. Compare a legacy secured-loan row before and after migration. Inspect the Checker-only historical FD payout inventory, and compare the FD/RD and lending browser evidence with the acceptance register.

Client confirmation must resolve the chart's rate units, rate meaning and endpoints. CA, CS or legal reviewers must verify applicable rule versions, ordinary elapsed rates and any exception. Finance must approve reconciliation and withholding conventions before any affected financial activation. Local tests exercised synthetic data only. Hosted CI and production activation were outside this run.


For a previously booked claim, enable `nidhi_v2_claim_tax_reallocation` and open **Booked claim tax reallocation** under **Reports and Migration**. The Maker selects the original credit, records the exact interest and TDS amounts attributable to verified recipients, and attaches the declarant’s evidence and signed tax review. The Checker reviews the same source and allocations, then approves or returns the request. Approval stores an independently verified attribution. Reviewers can see the original credit and the approved transfer together. New withholding calculations use the corrected PAN history without booking a second tax credit. For an unpaid, previously taxed maturity, payout still consumes the original net liability and requires each exact bank debit.

Use the approved attribution to support any applicable statutory reporting correction. Changing the withheld amount requires separate financial treatment. [Income-Tax Rules, 2026, credit for tax deducted or collected at source](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf#page=154)

Tax treatment remains driven by the approved policy and applicable earlier credit or payment date. [Income Tax Department TDS FAQ](https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/tax-payments-faq)


## Phase 7 production readiness review

**Decision: NO-GO for production financial activation.** The local sandbox checks verified the implemented servicing paths. The Phase 7 changes are still in the working tree based on `eb2c32ce`. Hosted CI and smoke evidence for an immutable release candidate are outstanding. Production tenant gate states were outside this review.

### Technical gates before sign-off

- **Live providers.** The [production adapter bundle](../../lib/nidhi/execution/adapters.ts) returns `NIDHI_PROD_ADAPTER_UNAVAILABLE` for payment initiation, payment status lookup and bank settlement verification. External custody, notifications and evidence stamping also fail closed wherever the release scope requires those adapters. Release Engineering and provider owners must supply and verify the real integrations before requesting activation.
- **Hosted candidate and acceptance.** Pin the reviewed commit and migration `20261225000000_nidhi_phase7_claim_tax_reallocation`. Run hosted CI and independently witnessed smoke checks on that exact build and schema. The [acceptance register](FD_RD_LOAN_TEST_EXECUTION_REGISTER.csv) records 1 pass, 51 with partial evidence, 81 unverified and 3 implementation holds. QA must close every applicable mandatory case with criterion-level artifacts and zero open critical defects. Record independently reviewed exclusions for eligible unavailable paths. `LN-19` remains an implementation hold for any scope offering that part-payment behavior.
- **Production readiness evidence.** The Phase 5 workspace evaluates scoped setup and approves a scoped sandbox manifest. Its production status is separate. The workspace supplies the reconciliation input from a current scoped ledger report, a balanced trial, a Checker-approved bank close and the absence of unmatched bank lines or unresolved payment intents. A scoped manifest approval and a synthetic tax gate pass provide sandbox evidence. Production requires actual reconciliations and an effective live tax policy.

### Lending holds and sandbox evidence

The existing branch-scoped lending preview, command **previewCanonicalLoanScheme**, accepts an optional **conditionalSchedule** object. Use the normal **schemeVersionId**, **principal**, **tenureMonths**, and **startDate** fields. The server reads the rate, payment frequency, calendar, rounding and allocation order from the stored scheme. The result contains a comparison digest and **liveExecutionAllowed: false**. Conditional methods remain unavailable in scheme approval, sanction and payment.

| Case | Sandbox comparison | Required decision before implementing execution |
| --- | --- | --- |
| LN-09 | **ACTUAL_365_EMI** counts actual calendar days, including February 29, on a 365-day basis. Supply **finalStub** as **REJECT** or **ACTUAL_DAYS**, and **maxFinalPaymentDifference** as a money string. The solver uses whole-paise instalments and rejects negative amortization, early payoff and a final adjustment beyond the supplied tolerance. | Product and Finance must approve the day count, permitted frequencies, first and final stub conventions, rounding tolerance and value-dated servicing. The actual-day contract, servicing and reversal paths still require implementation and verification. |
| LN-10 | **INTEREST_ONLY** collects interest at the stored cadence and all principal at maturity. **BULLET** shows a single maturity payment of principal and equal-month interest. | Product must confirm whether either method is offered. Compliance and legal reviewers must confirm applicable collateral, tenure and due rules. Finance must approve default and overdue treatment. Approved origination, default handling and servicing still require implementation and verification. |
| LN-19 | **PART_PAYMENT** accepts **method** of **REDUCE_INSTALMENT** or **REDUCE_TENURE** and a nested **servicing** simulation. Supply a synthetic payment at an existing due date on a regular V2 EMI schedule. Earlier dues and cutoff interest must be covered. The comparison carries forward the remaining principal without capitalizing interest, using the original future due dates. | Product and Finance must approve which reduction method applies, any limits and cutoff rules, and how to treat arrears, fees and payment returns. The approved bank-backed receipt and immutable replacement schedule must be linked atomically before execution is available. |

The migrated fixture compares the funded contract, instalments, scheme, events, bank evidence and ledger before and after these previews. It also verifies that a branch outside the scheme scope cannot run the comparison. Keep all three acceptance cases on implementation hold until the approved execution paths are verified or the relevant cases are formally excluded from the release scope.

### Required approvals

| Owner | Evidence to approve before activation |
| --- | --- |
| Client and Product | Written decisions for any chart in scope, covering rate units and meaning, threshold boundaries, scope, calculation conventions and recovery treatment. Approve the effective FD/RD and secured lending revisions, supported operations and exclusions. |
| Compliance and professional reviewers | CS signs the applicable legal entity profile and current statutory rule bundle. Legal reviewer signs the applicable closure, maturity and exceptional claim authority, including any requested exception. Compliance approves exact disclosures and effective dates. |
| Finance and CA | Verify audited NOF, qualifying reserve and deposit capacity. Approve the bank and chart-of-accounts setup, opening balances, posting and reversal matrix, live withholding by payee and tax year, legacy reconciliation and booked-credit attribution. Reconcile funds, open liabilities, tax, bank lines and the GL to paise precision on the authorized migration rehearsal. Document a separate filing correction where applicable. |
| Admin, Membership and Lending | Admin confirms the approved branches and distinct Maker and Checker grants. Membership approves admission and share terms. Lending approves current loan terms, collateral valuation, custody and servicing controls for the enabled scope. |
| QA, Operations and Release Engineering | Independently review the applicable acceptance evidence and exact hosted build and migration. Sign the released-scope reconciliation, migration and rollback rehearsal, provider certification, credential isolation, webhook and emergency-stop checks. Resolve open financial blockers and unknown payment intents. |
| Maker, independent Checker and Release Owner | Maker submits the scoped manifest with enabled and excluded operations, evidence and effective revisions. The independent Checker revalidates the branch readiness and approves the exact manifest. The Release Owner separately authorizes production for that scope through controlled server configuration after all earlier gates clear. |

Keep manual holds for unresolved tax evidence, minors, unresolved entitlement disputes, overdue-interest additions, payout returns, tax-amount changes, capitalization, principal relief and collateral disposal. Record any approved reporting correction separately from the original ledger credit and approved attribution.

### Local verification

- `npm run test:ci` passed, including 222 Nidhi gate tests. The focused execution safety, readiness and V2 suites passed 56 tests.
- `npm run test:calc` passed 185 cases. TypeScript and all six web and mobile locales passed.
- The full migration sequence on a fresh synthetic schema and the final two migrations on an upgrade schema both produced zero Prisma drift. The Phase 4 migrated lifecycle and all six V2 lifecycle tests passed, including exact before/after comparisons of the original withholding credit, settlement, events, journal lines, cash records and bank evidence.
- Migrated Phase 5 verification passed 12 journeys and 15 sandbox scenarios. The synthetic ledger balanced at ₹124,200.00 per side and recorded zero live endpoint attempts.
- FD/RD Chromium passed in the preceding attribution verification. The current checks used local synthetic data. Exact-SHA hosted verification and production sign-off remain open.


### Reconciliation and adapter verification

The Phase 5 overview now supplies the production reconciliation prerequisite. The ledger report and independently approved bank close must cover the selected branch and business date. The trial balance, current journal and event counts, unmatched bank lines and unresolved payment intents determine whether the prerequisite is satisfied. Approval remains a separate release decision.

The isolated MySQL suite verified the missing and pending evidence holds, the cleared prerequisite, and the holds for a new business date, stale ledger evidence, an unresolved payment and an unmatched bank line. The same exercise used the sandbox adapters to simulate a provider timeout, signed callback recovery, payment status lookup, idempotent replay, staged bank evidence and rejection of a competing settlement reference. The twelve Phase 5 journeys and fifteen sandbox scenarios passed with zero live endpoint attempts.

Unit tests used an isolated environment object to verify that the production gateway rejects initiation and lookup, and that the production bank adapter rejects statement staging and settlement verification. Real providers remain unprovisioned. Production financial execution stayed off.


### Provider sandbox handoff

The client has yet to supply the payment and bank or settlement API products and dedicated sandbox access. Provision the test credentials and webhook signing configuration in the approved secret store. The integration also needs the sandbox settlement report or statement format and a test account that can generate a settlement. The existing SaaS billing settings are separate from NidhiCore.

The migrated J05 fixture now follows one ₹50,000 synthetic FD payment from timeout through a signed confirmation, an independently confirmed bank statement line and one matched ledger posting. It verifies that the callback alone creates no contribution, a posting retry reuses the original financial event and the scoped daily reconciliation clears against independent expected balances. Phase 5 passed both tests, covering 12 journeys and 15 sandbox scenarios with zero live endpoint attempts. The 14 focused safety and readiness checks and 185 calculation cases passed. External provider settlement and certification remain pending. Production execution stayed off.


### Additional verification without provider access

- The migrated FD fixture ignores duplicate confirmation callbacks. A late failure holds the payment intent for reconciliation and preserves the settlement reference and existing receipt. A new signed confirmation recovers the intent. Replaying funding returns the original financial event. The sandbox run recorded zero external attempts and no production intents or callbacks.
- The V2 fixture disabled origination after funding, blocked a new quote, and continued servicing the signed contract. Disabling the restructure flags preserved both approved revisions and allowed the loan payoff. Disabling new tax reallocations preserved the approved attribution and original net payout. Concurrent payout retries returned one financial event and consumed one bank line.
- Local CI passed with 222 Nidhi gate tests. All 185 calculation cases, TypeScript and all six locales passed. The Phase 5 suite passed 12 journeys and 15 simulator scenarios. All six V2 lifecycle tests passed. Fresh MySQL migration runs produced zero Prisma schema drift. Bank and teller checks passed 5 tests and recovery and reporting passed 2.
- The acceptance register records partial local evidence for `GL-05`, `GL-06`, `SEC-03` and `MIG-07`. `PERF-01` remains open. The accrual verification below supplies local evidence. Large-volume maturity and payout checks remain open. Exact-build hosted acceptance and the external provider run remain open.

### Request from the client

1. **Provider and scope.** Name the payment provider and the bank or settlement provider. Specify the exact API products, enabled collections and payouts, currencies, and which branch or entity owns each sandbox account.
2. **Sandbox access.** Supply sandbox base URLs, API versions and documentation, portal or workspace access, merchant and test bank account identifiers, and the scopes needed for payment initiation, status lookup, payouts where in scope, settlement reports and statement retrieval. Provision test-only credentials in the approved secret store and share the access reference separately.
3. **Connectivity and webhooks.** Name the person who can register our test callback URL and approve IP or domain allowlisting. Supply the provider event list, signing and replay verification specification, and configure the sandbox signing secret or verification certificate as specified. Include any mTLS requirements.
4. **Reconciliation evidence.** Supply a settlement-capable test account, test beneficiary details for payouts in scope, and a matched synthetic transaction with its payment or payout ID, settlement batch ID, bank transaction reference or UTR, settlement report, and matching bank statement. Include the amount, currency, fees, net value, booking and value dates, and status. State how to generate delayed, failed or returned settlements in the sandbox.
5. **Acceptance owner.** Name the provider integration contact and the client Finance reviewer who can confirm settlement mapping, review the evidence and sign off on the sandbox result.

For production approval later, request written confirmation of the enabled products and conventions, the applicable statutory review, and the Finance-approved withholding and reconciliation rules described above. Production execution stayed off during this verification.

### Phase 7 large-volume accrual verification

Daily accrual now walks scoped account-number pages of at most 100 accounts. A page reads contract, contribution and prior accrual evidence together. Preview and posting share the same calculation. The Checker still posts each approved accrual in its own reconciled ledger transaction. A concurrent replay uses the original accrual and reports it as already posted. The existing result lists retain per-account detail.

The disposable MySQL WP15 fixture checked 307 FD accounts across pages of 100, 100, 100 and 7. One contract deliberately missed its equal-month boundary and stayed on hold. The other 306 accounts accrued ₹28.08 each by an independently checked two-day actual/365 calculation. Preview, execution and retry each reconciled to ₹8,592.48. Accrual, financial event and journal identities were unique. Each journal balanced, two overlapping runs reported exactly four new postings between them, and a full retry reported zero new postings.

The synthetic V2 lifecycle suite passed all six tests. The Playwright CLI account walkthrough verified the active FD, the closed beneficiary claim deposit, both secured loan accounts, the replacement repayment schedule and the link from the FD-backed loan to its deposit account. Production activation remained off. The full performance criterion still requires large-volume maturity and payout verification and a bounded result-delivery mechanism for larger portfolios.

The FD/RD J1–J6 and Phase 4 secured lending Chromium suites both passed. Playwright CLI independently verified the refreshed ₹1,000 paid RD instalment and two Checker previews of the V2 fixture. Both previews showed ₹490.96 and zero postings. The step-by-step gallery includes 41 screenshots.
