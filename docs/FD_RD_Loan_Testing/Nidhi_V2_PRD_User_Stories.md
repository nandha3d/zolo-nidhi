# Zolo-Nidhi V2 — Product requirements and user stories

**Version:** 1.0 | **Baseline:** 26 December 2026 | **Status:** Proposed requirements / QA baseline, not release certification.

## Scope and architecture constraint

Preserve the existing V2 architecture, domain boundaries, public contracts, data model and versioned policies. Map each requirement to existing implementation before proposing remediation. Do not assume a route, enum, database table, permission or role exists just because this PRD names a logical capability. A gap is a finding. No destructive migration or architecture rewrite is authorized.

This PRD covers **384 original scenarios** plus **33 product/security/repayment variants (417 total)**. Core IDs are unchanged. Variant IDs are additional coverage, not a replacement. All cases start Not Run. Cases describe expected behavior conditional on valid policy, contract, facts, approvals and statutory rules; support for a proposed product does not mean it is lawful to enable.

### Actors and authority
- Member/authorized claimant supplies instruction and evidence; Maker prepares; Checker independently approves under Board-delegated authority; Cashier executes permitted receipts/payouts. Roles are logical labels, to be mapped to actual RBAC.
- Finance/CA verifies tax, audited figures, recognition/postings; CS/legal verifies statutory interpretation, exception evidence and legal processes; Board/delegated authority approves company policies within law.
- Only statutory configuration updates or expressly permitted statutory exceptions use the exceptional review workflow. Never allow an operator, CA, CS, director, or administrator to bypass law. Company policy changes use role-based authority; stricter policies remain within statutory bounds. No silent overwrite of prior policy or contract.
- Audit/QA reads evidence. No tester may alter financial facts in a live environment; test fixtures are synthetic, isolated and reproducible.

### Functional acceptance standards
1. Every active contract has immutable effective policy/rate version, principal, timestamps, business date, status and member ID. Historic changes are approved, versioned and traceable.
2. Keep approval, funds, lifecycle, settlement, delinquency, classification, lien, reconciliation and accounting state distinct. A UI success toast is not proof of committed money.
3. Enforce eligibility and legal limits on the server at every relevant commitment and after races. Compare before/after state for every rejection. Invalid operations create no unauthorized posting or state transition.
4. Every posted event must be balanced, linked to source transaction, auditable, idempotent, and reconciled to subledger/GL and external payment status. Reversals are compensating entries, not deletion.
5. Store monetary values at agreed decimal precision; apply CA-approved rounding and day-count. Independent oracle must use actual acceptance/receipt dates and signed terms; do not copy application calculation to expected results.
6. Test member permissions, tenant boundaries, PII masking, back-end authorization, concurrent commitment, retries, lost callbacks and crash recovery. P0 findings block dependent phases.
7. Require evidence for cash limits, TDS, Form 15G/H, legal claims, charges, foreclosure arrangements, security, recovery and accounting before declaring passes. Unsupported lawful variants are gaps; unapproved variants must remain disabled.

## Legal baseline and review gates

Primary sources checked for baseline: Nidhi Rules, 2014 (G.S.R. 258(E), 31 March 2014), official Gazette copy hosted by Tripura High Court [PDF](https://thc.nic.in/Central%20Governmental%20Rules/Nidhi%20Rules%2C2014.pdf) and MCA [2022 amendment G.S.R. 301(E)](https://www.mca.gov.in/bin/dms/getdocument?mds=LTZyclKMNK0LX6JwM%252BaPeA%253D%253D&type=open). QA must reconcile all amendments and any applicable orders with the CS; do not treat these links as exhaustive legal advice. Legal/CA gate means stop the disputed case if the effective interpretation or evidence is missing. Do not use historic numeric tax or RBI rate ceilings as current facts.

| Rule | Binding acceptance constraint / oracle |
|---|---|
| 6–8 | Member-only business subject to statutory exceptions, e.g. minor deposit by member guardian; no body corporate/trust admission; applicable shareholding and joint-member eligibility must be verified. No public solicitation or unapproved brokerage. |
| 11 | Deposit acceptance uses audited NOF, maximum twenty times, with incremental/renewal capacity validated as applicable. |
| 12 | Deposit application and required disclosures; opening/renewal contract records terms and premature repayment basis. |
| 13(1)–(3) | FD 6–60 months; RD 12–60 months; mortgage-linked RD maximum corresponds to repayment period. |
| 13(5) | Rate cannot exceed applicable RBI NBFC public-deposit ceiling. Obtain effective source/date and verify ceiling boundary. |
| 13(6) | Ordinary deposit repayment blocked within first three months. After three months no interest up to six months. Earlier-than-maturity repayment rate is ordinary actual-run-period rate minus two percentage points where applicable. Death exception: verified survivor, nominee or lawful heir receives ordinary rate for actual duration through repayment; no ordinary premature reduction. Exact three/six-month day boundary and missing rate slab must be CS-approved. |
| 14 | Unencumbered reserve at least 10% of outstanding deposits at close of last working day of second preceding month; eligible bank/post office assets. Document lawfully approved temporary withdrawal, conditions, deadline and restoration. |
| 15(1)–(3) | Member-only; last audited annual financial statements determine deposit tier: below 2 crore cap 2 lakh; above 2/below 20 crore cap 7.5 lakh; above 20/below 50 crore cap 12 lakh; above 50 crore cap 15 lakh. Exact boundary equality needs CS decision. Fresh loans reduced to 50% if continuous preceding 3-year profit test fails. Prior-default restriction cannot be erased by arbitrary regularisation. Validate aggregate exposure interpretation. |
| 15(4) | Gold/silver/jewellery tenure max one year; property individual max 50% value, tenure max 7 years; applicable non-excluded property lending portfolio limit 50% overall outstanding at Board approval. Eligible duly discharged receipts/NSC/government securities/insurance only; maturity constraints require CS validation including FD unexpired tenure. |
| 16 | Loan interest on reducing balance, ceiling highest offered deposit rate + 7.5 percentage points, same rate across same loan class and displayed branch/office rates. |
| 20 | Nidhi-specific prudential recognition/classification; CA-signed mortgage provisioning basis and eligible collateral adjustment. Gold/jewellery LTV max 80%; recovery/renewal within three months from due date, sale/provision/recognition controls. Do not assume silver LTV from gold rule. |
| Tax / cash / claims | CA/CS to supply applicable income tax, cash transaction, claim, enforcement and legal documents for effective dates; no unverified rate or fee assumption. |

### Mandatory parameterized subtests (within mapped cases; separate result IDs)
- FD-15: 5,6,60,61 months. RD-06/RD-07: 11,12,60,61 and linked mortgage exception. FD-44/45 / RD-53–55: day before/on/day after 3- and 6-month mark; leap-year and month-end acceptance; maturity day. Death exception before each boundary.
- FD-16 / PL-04: verified effective deposit ceiling minus 0.01, exact, plus 0.01 pp. LN-14 / CO-10: highest offered +7.49, +7.50, +7.51 pp, same-class unequal rate rejected; rate disclosure visible.
- LN-11 / CO-06–08: audited deposits ₹2/20/50 crore minus ₹1, exact and plus ₹1; each permitted cap minus ₹1, exact and plus ₹1; 3 profitable years versus any nonprofitable/missing year. Exact gaps HOLD for signed legal decision.
- CO-01–04: audited NOF ×20 minus ₹1, exactly, plus ₹1; two simultaneous acceptances; renewal/no new funding distinction must be approved. CO-11: second-preceding-month reference date, reserve rate below/exact/above 10%, lawful Regional Director authority and deadline.
- LN-13/15/26–40: gold 79.99/80/80.01% LTV; property 49.99/50/50.01%, portfolio scope and Board-date denominator; gold 12/13 months; property 84/85 months; FD days remaining vs excess one day. Silver cap separate policy/CS review.
- FD-01 / RD-01 / LN-06,08: individual member, nonmember, minor member (deny), member guardian opening minor deposit (review eligible statutory exception), body corporate/trust (deny), joint eligibility and share requirements. Avoid unsupported assumptions about exact joint eligibility.
- LN-95–97,106: Rule 20 mortgage classification and provisions (standard, sub-standard, doubtful, loss) plus gold overdue 3-month boundary, realized vs unrealized income, collateral sale/provision and surplus. Use CA-signed effective rules.
- FD-33–35 / RD-49 / AC-11: applicable tax-year thresholds just below/equal/above; aggregate member interest, verified declaration eligibility and PAN; compare signed rate, gross/net and remittance.
- SYS-01–04, SYS-08–14, SYS-19–23: at least two sessions, replay same/different idempotency keys, role/tenant negative API assertions and atomicity. Test clock/job failures without production changes.

### Test fixture register (illustrative, not production policy)
- Tenant A and Tenant B; one distinct Maker, Checker, Cashier, Valuer, Finance, CS reviewer, Auditor, read-only role each as supported. Synthetic member M01 eligible, M02 nonmember/inactive, M03 active loan, M04 prior default, M05 joint/survivor, M06 claimant/guardian. Use unique IDs per run, no real PII.
- FD-BASE INR 100,000; FD fixed 12 months, illustrative 8%; simple 12-month interest 8,000 before tax, quarterly compounded 8,243.22. Signed day count overrides these examples. FD-CLOSE open 2025-01-01, maturity 2026-01-01, actual duration rate 7% for an 8-month example, contract 9%; simple eligible 5% x 8/12 = 3,333.33 before tax/prior payouts. Never auto-invent duration slab.
- RD-BASE 5,000 x 12 monthly; 60,000 contracted principal; if two installments missing and one half-paid, actual principal 47,500. Interest is per contribution/approved effective receipt date; not interest on entire target principal.
- LOAN-BASE 100,000 at illustrative 12% annual, monthly reducing balance, 12 months, rate below example highest-deposit 8% + 7.5 pp, EMI 8,884.88 (round final installment per signed policy); 25,000 part-prepayment immediately after EMI 3, independently recompute reducing balance and schedule.
- All examples are overrides only in approved isolated QA fixtures, not operational policy. Dates may be shifted together into a controllable test period. Never alter real financial clock, statutory or audited facts. Use audited synthetic datasets with evidence, valid legal-policy version and fixed business timezone Asia/Kolkata.

## Release phases

| Phase | Coverage | Gate |
|---|---|---|
| P0 | Discover repo/commit, environment, seed, legal oracle, RBAC, API/UI mapping, smoke | Reproducible isolated run, known versions and approvals; no tests falsely executed. |
| P1 | Company compliance and policy | No unresolved legal or privilege bypass; signed fact/version snapshot. |
| P2 | FD opening | Valid opening/funding and negative eligibility/limit gates reconcile. |
| P3 | FD servicing/closure/maturity, variants | Interest and settlement independent oracle; lock-in/lien and maturity tested. |
| P4 | RD lifecycle, variants | Receipts, arrears, accrual and actual-principal settlement reconcile. |
| P5 | Loans: underwriting, collateral, disbursement, security variants | Legal/security and funding gates; signed collateral and exposure oracle. |
| P6 | Loans: repayment, default/recovery, closure, repayment variants | Reducing balance, delinquency, lawful recovery, zero-close reconciliation. |
| P7 | Combined products | Cross-account atomics, lien and set-off. |
| P8 | Ledger/reconciliation | Every financial event reconciled, zero unexplained difference. |
| P9 | Security/resilience | Independent concurrency, fault, auth, tenant and restore testing. |
| P10 | Final regression/release decision | Retest all fixed defects with new evidence; final counts and cleanup. |

Phase order is recommended, not proof of current feature implementation. Dependencies: P0 first; P1 before financial commitments; P2/P3 FD before cross FD; P4 RD, P5 then P6 loan; P7–9 use seeded P2–6 baselines. Run security smoke (SYS-19/20) in P0 as well; authoritative case result belongs to P9.

## Detailed user stories and acceptance criteria
Each scenario maps one-to-one to the Excel matrix and machine-readable catalogue. Given/When/Then is the scenario contract; a blocked/legal-gated case may not be counted as a passing enabled feature. Run every subcase identified by the test oracle. Screenshot each UI step and obtain independent backend evidence for all non-UI assertions.

### FD opening (P2)

#### FD-01 — New member opens FD

**User story:** As Maker / Checker, I want to handle new member opens FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: New member opens FD.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: New member opens FD.

**Then:** Verify accepted funds, unique account, membership and contract snapshot.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-02 — Existing member opens FD

**User story:** As Maker / Checker, I want to handle existing member opens FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Existing member opens FD.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Existing member opens FD.

**Then:** Reuse verified member ID; no duplicate membership or KYC record.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-03 — Member opens multiple FDs

**User story:** As Maker / Checker, I want to handle member opens multiple FDs so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Member opens multiple FDs.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Member opens multiple FDs.

**Then:** Two contracts and liability balances remain independent.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-04 — Joint FD opening

**User story:** As Maker / Checker, I want to handle joint FD opening so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Joint FD opening.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Joint FD opening.

**Then:** Require eligible holders and valid operating/survivor instructions. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-05 — FD with nominee

**User story:** As Maker / Checker, I want to handle fD with nominee so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: FD with nominee.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: FD with nominee.

**Then:** Persist nominee and share/relationship details; nomination is not a payout instruction.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-06 — FD without nominee

**User story:** As Maker / Checker, I want to handle fD without nominee so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: FD without nominee.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: FD without nominee.

**Then:** Record declared nomination status; do not invent a nominee.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-07 — Cash-funded FD

**User story:** As Maker / Checker, I want to handle cash-funded FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Cash-funded FD.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Cash-funded FD.

**Then:** Apply approved cash restrictions; reconcile receipt only when permitted. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-08 — Bank transfer-funded FD

**User story:** As Maker / Checker, I want to handle bank transfer-funded FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Bank transfer-funded FD.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Bank transfer-funded FD.

**Then:** Match bank reference and post once after confirmed receipt.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-09 — Cheque-funded FD

**User story:** As Maker / Checker, I want to handle cheque-funded FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Cheque-funded FD.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Cheque-funded FD.

**Then:** Remain pending until cheque clearance; accrue from accepted date per policy.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-10 — Savings balance-funded FD

**User story:** As Maker / Checker, I want to handle savings balance-funded FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Savings balance-funded FD.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Savings balance-funded FD.

**Then:** Debit available savings and credit FD liability atomically on mandate.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-11 — Existing FD maturity-funded FD

**User story:** As Maker / Checker, I want to handle existing FD maturity-funded FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Existing FD maturity-funded FD.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Existing FD maturity-funded FD.

**Then:** Link old settlement to new funded contract; avoid double liability.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-12 — Partial funding received

**User story:** As Maker / Checker, I want to handle partial funding received so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Partial funding received.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Partial funding received.

**Then:** Keep pending or reject per approved policy; no full-value activation.

**Verification:** Receipt / FD principal liability; no posting on rejection; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-13 — Cheque dishonoured

**User story:** As Maker / Checker, I want to handle cheque dishonoured so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Cheque dishonoured.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Cheque dishonoured.

**Then:** Reverse provisional receipt and prevent activation.

**Verification:** Receipt / FD principal liability; no posting on rejection. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-14 — Amount below product minimum

**User story:** As Maker / Checker, I want to handle amount below product minimum so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: Minimum 10000; try 9999.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Amount below product minimum.

**Then:** Reject with minimum amount; no financial posting.

**Verification:** Receipt / FD principal liability; no posting on rejection; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-15 — Tenure outside legal range

**User story:** As Maker / Checker, I want to handle tenure outside legal range so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Tenure outside legal range.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Tenure outside legal range.

**Then:** Reject outside 6–60 months; test 5, 6, 60, 61 months.

**Verification:** Receipt / FD principal liability; no posting on rejection; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-16 — Interest above statutory ceiling

**User story:** As Maker / Checker, I want to handle interest above statutory ceiling so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Interest above statutory ceiling.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Interest above statutory ceiling.

**Then:** Reject ceiling plus 0.01 percentage point; allow approved ceiling only.

**Verification:** Receipt / FD principal liability; no posting on rejection; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-17 — Inactive or ineligible member

**User story:** As Maker / Checker, I want to handle inactive or ineligible member so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Inactive or ineligible member.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Inactive or ineligible member.

**Then:** Reject even if funding and product valid.

**Verification:** Receipt / FD principal liability; no posting on rejection; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-18 — Deposit-to-NOF limit exceeded

**User story:** As Maker / Checker, I want to handle deposit-to-NOF limit exceeded so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Deposit-to-NOF limit exceeded.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Deposit-to-NOF limit exceeded.

**Then:** Reject additional acceptance that exceeds ratio; no liabilities posted.

**Verification:** Receipt / FD principal liability; no posting on rejection; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-19 — Backdated FD request

**User story:** As Maker / Checker, I want to handle backdated FD request so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Backdated FD request.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Backdated FD request.

**Then:** Require allowed open period, authorized effective date and documented audit; otherwise reject.

**Verification:** Receipt / FD principal liability; no posting on rejection; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).

#### FD-20 — Duplicate application

**User story:** As Maker / Checker, I want to handle duplicate application so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Verified test member; active FD version and audited capacity; empty account baseline. Test data: FD-BASE: INR 100,000; 12 months; illustrative 8% fixed rate; funded only after confirmation; case variation: Duplicate application.

**When:** Open FD creation; enter scenario-specific holder, amount, term, funding or constraint; submit as Maker; approve only when eligible. Case condition: Duplicate application.

**Then:** Same idempotency key cannot create second FD or journal.

**Verification:** Receipt / FD principal liability; no posting on rejection. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 6, 7, 8, 11, 12, 13(1),(5).


### FD interest (P3)

#### FD-21 — Simple interest calculation

**User story:** As Deposit servicing / Finance, I want to handle simple interest calculation so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: 100000; 8% annual; 12 months; interest 8000 before tax.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Simple interest calculation.

**Then:** Independent P×r×t calculation matches accrual and payout.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-22 — Compound interest calculation

**User story:** As Deposit servicing / Finance, I want to handle compound interest calculation so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: 100000; 8%; quarterly; 12 months; interest 8243.22 rounded.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Compound interest calculation.

**Then:** Independent P(1+r/n)^(nt) matches term basis/rounding.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-23 — Monthly compounding

**User story:** As Deposit servicing / Finance, I want to handle monthly compounding so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Monthly compounding.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Monthly compounding.

**Then:** Compound at each monthly boundary using signed terms; not simple interest.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-24 — Quarterly compounding

**User story:** As Deposit servicing / Finance, I want to handle quarterly compounding so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Quarterly compounding.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Quarterly compounding.

**Then:** Exactly four compounding periods in one year.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-25 — Half-yearly compounding

**User story:** As Deposit servicing / Finance, I want to handle half-yearly compounding so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Half-yearly compounding.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Half-yearly compounding.

**Then:** Exactly two compounding periods in one year.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-26 — Annual compounding

**User story:** As Deposit servicing / Finance, I want to handle annual compounding so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Annual compounding.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Annual compounding.

**Then:** Annual interest capitalization only at defined anniversary.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-27 — Monthly interest payout

**User story:** As Deposit servicing / Finance, I want to handle monthly interest payout so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Monthly interest payout.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Monthly interest payout.

**Then:** One payout per due period and corresponding liability decrease.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-28 — Quarterly interest payout

**User story:** As Deposit servicing / Finance, I want to handle quarterly interest payout so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Quarterly interest payout.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Quarterly interest payout.

**Then:** One payout per quarter; no double accrual/payout.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-29 — Partial-period interest calculation

**User story:** As Deposit servicing / Finance, I want to handle partial-period interest calculation so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Partial-period interest calculation.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Partial-period interest calculation.

**Then:** Day-count convention, dates and accrual independently recomputed.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-30 — Leap-year interest calculation

**User story:** As Deposit servicing / Finance, I want to handle leap-year interest calculation so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Leap-year interest calculation.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Leap-year interest calculation.

**Then:** Use contractual day-count basis including 29 Feb.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-31 — Month-end and February calculations

**User story:** As Deposit servicing / Finance, I want to handle month-end and February calculations so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Month-end and February calculations.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Month-end and February calculations.

**Then:** Apply approved calendar convention without skipping/doubling dates.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-32 — Interest rounding adjustment

**User story:** As Deposit servicing / Finance, I want to handle interest rounding adjustment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Interest rounding adjustment.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Interest rounding adjustment.

**Then:** Round at configured event; reconcile paise residual at maturity.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-33 — TDS deduction where applicable

**User story:** As Deposit servicing / Finance, I want to handle tDS deduction where applicable so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: TDS deduction where applicable.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: TDS deduction where applicable.

**Then:** Apply signed tax-year thresholds and rates; reconcile gross/net/TDS payable. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-34 — Valid Form 15G/15H processing

**User story:** As Deposit servicing / Finance, I want to handle valid Form 15G/15H processing so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Valid Form 15G/15H processing.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Valid Form 15G/15H processing.

**Then:** Validate declaration eligibility, period and receipt before applying non-deduction. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-35 — Missing or invalid PAN

**User story:** As Deposit servicing / Finance, I want to handle missing or invalid PAN so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Missing or invalid PAN.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Missing or invalid PAN.

**Then:** Apply verified tax rule or block until required data supplied. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-36 — Interest payout transaction failure

**User story:** As Deposit servicing / Finance, I want to handle interest payout transaction failure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Interest payout transaction failure.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Interest payout transaction failure.

**Then:** Do not mark paid; preserve payable and retry idempotently.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-37 — Unclaimed periodic interest

**User story:** As Deposit servicing / Finance, I want to handle unclaimed periodic interest so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Unclaimed periodic interest.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Unclaimed periodic interest.

**Then:** Keep unsettled entitlement distinct from principal and paid interest.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-38 — Interest payout reversal

**User story:** As Deposit servicing / Finance, I want to handle interest payout reversal so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Interest payout reversal.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Interest payout reversal.

**Then:** Authorized compensating journal restores payable; original stays immutable.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-39 — Product interest rate changes after activation

**User story:** As Deposit servicing / Finance, I want to handle product interest rate changes after activation so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Product interest rate changes after activation.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Product interest rate changes after activation.

**Then:** Existing contract rate remains historical unless lawful signed amendment.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.

#### FD-40 — Incorrect interest posting correction

**User story:** As Deposit servicing / Finance, I want to handle incorrect interest posting correction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active funded FD; dated accrual schedule; immutable policy/rate snapshot. Test data: FD-BASE; compare independent decimal calculation by signed day-count, compounding and round rule; case variation: Incorrect interest posting correction.

**When:** Open FD ledger/interest schedule; set controlled accrual date or execute eligible payout/correction; retrieve accrual breakdown. Case condition: Incorrect interest posting correction.

**Then:** Post approved compensating adjustment and identify affected periods.

**Verification:** Interest expense / interest payable; payout or compensating entries as applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(5); tax rules separately signed.


### FD premature closure (P3)

#### FD-41 — Closure within 3 months

**User story:** As Servicing Maker / Checker, I want to handle closure within 3 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: Open Jan 1; request Mar 31.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Closure within 3 months.

**Then:** Reject ordinary payout; no settlement or ledger movement.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-42 — Closure after 3 but before 6 months

**User story:** As Servicing Maker / Checker, I want to handle closure after 3 but before 6 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: Open Jan 1; close May 1.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Closure after 3 but before 6 months.

**Then:** Return actual principal only; reverse/recover prior excess interest under signed terms.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-43 — Closure after 6 months

**User story:** As Servicing Maker / Checker, I want to handle closure after 6 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: 100000; 12-month contract 9%; 8-month ordinary rate 7%; simple interest 3333.33 if signed day count uses 8/12.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Closure after 6 months.

**Then:** Use ordinary actual-run-period rate less 2 percentage points, not original contract rate; reconcile prior payouts.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-44 — Closure exactly at 3 months

**User story:** As Servicing Maker / Checker, I want to handle closure exactly at 3 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Closure exactly at 3 months.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Closure exactly at 3 months.

**Then:** Run day-before/on/day-after; apply CS-approved boundary convention or block pending decision. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(6).

#### FD-45 — Closure exactly at 6 months

**User story:** As Servicing Maker / Checker, I want to handle closure exactly at 6 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Closure exactly at 6 months.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Closure exactly at 6 months.

**Then:** Run day-before/on/day-after; no guessed interest boundary; approved legal oracle required. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(6).

#### FD-46 — Closure one day before maturity

**User story:** As Servicing Maker / Checker, I want to handle closure one day before maturity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Closure one day before maturity.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Closure one day before maturity.

**Then:** Compute premature quote under rule, not full maturity value.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-47 — Closure on maturity date

**User story:** As Servicing Maker / Checker, I want to handle closure on maturity date so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Closure on maturity date.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Closure on maturity date.

**Then:** Settle contracted maturity amount; no premature penalty.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-48 — Depositor death within 3 months

**User story:** As Servicing Maker / Checker, I want to handle depositor death within 3 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Depositor death within 3 months.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Depositor death within 3 months.

**Then:** Verify death evidence and authorized claimant; apply death exception with ordinary actual-run-period rate.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-49 — Depositor death before 6 months

**User story:** As Servicing Maker / Checker, I want to handle depositor death before 6 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Depositor death before 6 months.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Depositor death before 6 months.

**Then:** Apply death exception without ordinary lock-in/no-interest rule; verify claimant.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-50 — Depositor death after 6 months

**User story:** As Servicing Maker / Checker, I want to handle depositor death after 6 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Depositor death after 6 months.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Depositor death after 6 months.

**Then:** Ordinary actual-run-period rate without 2-point reduction; verify claimant.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-51 — Joint holder death

**User story:** As Servicing Maker / Checker, I want to handle joint holder death so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Joint holder death.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Joint holder death.

**Then:** Check survivor mandate or lawful claim evidence; no automatic payout to any holder. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(6).

#### FD-52 — Interest already paid before closure

**User story:** As Servicing Maker / Checker, I want to handle interest already paid before closure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Interest already paid before closure.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Interest already paid before closure.

**Then:** Net legally recoverable prior excess interest against entitlement with transparent breakdown. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(6).

#### FD-53 — FD pledged against loan

**User story:** As Servicing Maker / Checker, I want to handle fD pledged against loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: FD pledged against loan.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: FD pledged against loan.

**Then:** Block unrestricted payout; require lien release or valid settlement authority.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6).

#### FD-54 — Partial withdrawal requested

**User story:** As Servicing Maker / Checker, I want to handle partial withdrawal requested so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Partial withdrawal requested.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Partial withdrawal requested.

**Then:** Block by default until explicit legal/contract approval; no implicit partial closure. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(6).

#### FD-55 — Premature closure request cancelled

**User story:** As Servicing Maker / Checker, I want to handle premature closure request cancelled so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Premature closure request cancelled.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Premature closure request cancelled.

**Then:** No payout or release; account remains prior valid state.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-56 — Closure approved but payment failed

**User story:** As Servicing Maker / Checker, I want to handle closure approved but payment failed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Closure approved but payment failed.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Closure approved but payment failed.

**Then:** Keep settlement pending and liability intact; retry once using same reference.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-57 — Duplicate closure request

**User story:** As Servicing Maker / Checker, I want to handle duplicate closure request so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Duplicate closure request.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Duplicate closure request.

**Then:** Only one settlement and one closing journal.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6).

#### FD-58 — Legal or court-ordered freeze

**User story:** As Servicing Maker / Checker, I want to handle legal or court-ordered freeze so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active FD with acceptance date, rate card for actual duration, restriction state and prior payouts. Test data: FD-CLOSE: accept 2025-01-01, maturity 2026-01-01; use one day before/on/after 3m, 6m, maturity; prior payout if relevant; case variation: Legal or court-ordered freeze.

**When:** Open premature closure quote; set as-of date and reason; review calculation, lien/claim evidence; submit and approve only eligible settlement. Case condition: Legal or court-ordered freeze.

**Then:** Block conflicting payout; preserve liability and audit restriction.

**Verification:** Debit eligible deposit/interest liabilities; credit cash/bank or authorized transfer; no entry for denied quote; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6).


### FD maturity and renewal (P3)

#### FD-59 — Principal and interest paid

**User story:** As Servicing Maker / Checker, I want to handle principal and interest paid so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Principal and interest paid.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Principal and interest paid.

**Then:** Settle exactly principal plus earned interest less deductions/prior paid; close after success.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-60 — Principal-only renewal

**User story:** As Servicing Maker / Checker, I want to handle principal-only renewal so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Principal-only renewal.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Principal-only renewal.

**Then:** Pay interest due; create new linked principal contract at new approved terms.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-61 — Principal and interest renewal

**User story:** As Servicing Maker / Checker, I want to handle principal and interest renewal so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Principal and interest renewal.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Principal and interest renewal.

**Then:** Create new contract equal to eligible net proceeds; no overlap liability.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-62 — Partial payout and balance renewal

**User story:** As Servicing Maker / Checker, I want to handle partial payout and balance renewal so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Partial payout and balance renewal.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Partial payout and balance renewal.

**Then:** Split authorized proceeds exactly; new principal plus payout equals net entitlement.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-63 — Renewal with additional deposit

**User story:** As Servicing Maker / Checker, I want to handle renewal with additional deposit so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Renewal with additional deposit.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Renewal with additional deposit.

**Then:** Validate new capacity and funding; sum eligible renewal and cleared top-up.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-64 — Renewal with different tenure

**User story:** As Servicing Maker / Checker, I want to handle renewal with different tenure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Renewal with different tenure.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Renewal with different tenure.

**Then:** New contract uses valid selected term; old record unchanged.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-65 — Renewal under new interest rate

**User story:** As Servicing Maker / Checker, I want to handle renewal under new interest rate so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Renewal under new interest rate.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Renewal under new interest rate.

**Then:** New approved rate applies; old contract settlement stays unchanged.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-66 — Auto-renewal with valid mandate

**User story:** As Servicing Maker / Checker, I want to handle auto-renewal with valid mandate so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Auto-renewal with valid mandate.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Auto-renewal with valid mandate.

**Then:** At maturity create exactly one new contract if all eligibility/capacity checks pass.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-67 — Auto-renewal cancelled before maturity

**User story:** As Servicing Maker / Checker, I want to handle auto-renewal cancelled before maturity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Auto-renewal cancelled before maturity.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Auto-renewal cancelled before maturity.

**Then:** Do not create new contract; settle or retain unclaimed amounts as instructed.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-68 — Maturity amount transferred to savings

**User story:** As Servicing Maker / Checker, I want to handle maturity amount transferred to savings so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Maturity amount transferred to savings.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Maturity amount transferred to savings.

**Then:** Internal transfer balances both accounts; authorized destination only.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-69 — Matured FD remains unclaimed

**User story:** As Servicing Maker / Checker, I want to handle matured FD remains unclaimed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Matured FD remains unclaimed.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Matured FD remains unclaimed.

**Then:** Retain liability with matured/unclaimed state; no deemed payout.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-70 — Claim overdue maturity amount

**User story:** As Servicing Maker / Checker, I want to handle claim overdue maturity amount so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Claim overdue maturity amount.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Claim overdue maturity amount.

**Then:** Validate claimant and signed overdue-interest treatment; settle once.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-71 — Maturity on bank holiday

**User story:** As Servicing Maker / Checker, I want to handle maturity on bank holiday so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Maturity on bank holiday.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Maturity on bank holiday.

**Then:** Apply approved business-day settlement rule; preserve contractual maturity date.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-72 — Matured FD linked to outstanding loan

**User story:** As Servicing Maker / Checker, I want to handle matured FD linked to outstanding loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Matured FD linked to outstanding loan.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Matured FD linked to outstanding loan.

**Then:** Keep lien and calculate authorized loan settlement before surplus payout.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-73 — Maturity proceeds adjusted against loan

**User story:** As Servicing Maker / Checker, I want to handle maturity proceeds adjusted against loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Maturity proceeds adjusted against loan.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Maturity proceeds adjusted against loan.

**Then:** Post authorized offset to principal/interest due and pay only net residual.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-74 — Depositor dies after maturity before settlement

**User story:** As Servicing Maker / Checker, I want to handle depositor dies after maturity before settlement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Depositor dies after maturity before settlement.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Depositor dies after maturity before settlement.

**Then:** Validate claimant and existing matured entitlement; prevent duplicate payout. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 11, 12, 13; mandate and company policy.

#### FD-75 — Renewal fails eligibility checks

**User story:** As Servicing Maker / Checker, I want to handle renewal fails eligibility checks so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded FD with maturity date, contract and optional mandate; test clock near maturity. Test data: FD-BASE; maturity date; linked savings/loan/renewal mandate when applicable; case variation: Renewal fails eligibility checks.

**When:** Trigger maturity job or open matured FD; choose payout or renewal instructions; approve settlement; confirm result and original/new contracts. Case condition: Renewal fails eligibility checks.

**Then:** Do not activate new FD; maintain existing matured liability.

**Verification:** Debit old deposit/interest liability; credit payout or new deposit liability; reconcile transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 11, 12, 13; mandate and company policy.


### RD opening and instalments (P4)

#### RD-01 — New RD opening

**User story:** As Maker / Checker / Cashier, I want to handle new RD opening so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: New RD opening.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: New RD opening.

**Then:** Create schedule with correct first and last dates and fixed installment.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6–8, 11–13.

#### RD-02 — Multiple RDs same member

**User story:** As Maker / Checker / Cashier, I want to handle multiple RDs same member so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Multiple RDs same member.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Multiple RDs same member.

**Then:** Separate contracts and allocations; no cross-posting.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-03 — Joint RD opening

**User story:** As Maker / Checker / Cashier, I want to handle joint RD opening so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Joint RD opening.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Joint RD opening.

**Then:** Verify holders and mandate; maintain one independent schedule. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6–8, 11–13.

#### RD-04 — First instalment paid immediately

**User story:** As Maker / Checker / Cashier, I want to handle first instalment paid immediately so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: First instalment paid immediately.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: First instalment paid immediately.

**Then:** Activate only after confirmed contribution and receipt.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-05 — First instalment pending

**User story:** As Maker / Checker / Cashier, I want to handle first instalment pending so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: First instalment pending.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: First instalment pending.

**Then:** No funded activation or invented interest.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-06 — Tenure below 12 months

**User story:** As Maker / Checker / Cashier, I want to handle tenure below 12 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Tenure below 12 months.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Tenure below 12 months.

**Then:** Reject 11 months; allow 12 if otherwise eligible.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6–8, 11–13.

#### RD-07 — Tenure above 60 months

**User story:** As Maker / Checker / Cashier, I want to handle tenure above 60 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Tenure above 60 months.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Tenure above 60 months.

**Then:** Reject 61 absent qualifying mortgage link; verify maximum linked repayment period.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6–8, 11–13.

#### RD-08 — Instalment paid on due date

**User story:** As Maker / Checker / Cashier, I want to handle instalment paid on due date so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Instalment paid on due date.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Instalment paid on due date.

**Then:** Mark one installment paid and post exactly once.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-09 — Instalment before due date

**User story:** As Maker / Checker / Cashier, I want to handle instalment before due date so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Instalment before due date.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Instalment before due date.

**Then:** Apply to identified future due under policy; distinguish advance balance.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-10 — Instalment after due date

**User story:** As Maker / Checker / Cashier, I want to handle instalment after due date so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Instalment after due date.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Instalment after due date.

**Then:** Apply signed late-payment rules and effective dates.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-11 — Instalment partial payment

**User story:** As Maker / Checker / Cashier, I want to handle instalment partial payment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Instalment partial payment.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Instalment partial payment.

**Then:** Track paid and outstanding portions; do not mark fully paid.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-12 — Multiple instalments paid together

**User story:** As Maker / Checker / Cashier, I want to handle multiple instalments paid together so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Multiple instalments paid together.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Multiple instalments paid together.

**Then:** Allocate in configured order; totals equal receipt.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-13 — Future instalments paid in advance

**User story:** As Maker / Checker / Cashier, I want to handle future instalments paid in advance so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Future instalments paid in advance.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Future instalments paid in advance.

**Then:** Track future allocations and accrual basis without creating fictional due dates.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-14 — Excess instalment

**User story:** As Maker / Checker / Cashier, I want to handle excess instalment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Excess instalment.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Excess instalment.

**Then:** Allocate or refund only under signed policy; reconcile remainder.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-15 — Instalment missed

**User story:** As Maker / Checker / Cashier, I want to handle instalment missed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Instalment missed.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Instalment missed.

**Then:** Mark overdue without invented principal.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-16 — Consecutive missed instalments

**User story:** As Maker / Checker / Cashier, I want to handle consecutive missed instalments so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Consecutive missed instalments.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Consecutive missed instalments.

**Then:** Compute overdue count; trigger authorized discontinuance threshold.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-17 — Missed instalments recovered

**User story:** As Maker / Checker / Cashier, I want to handle missed instalments recovered so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Missed instalments recovered.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Missed instalments recovered.

**Then:** Clear corresponding arrears; recompute eligible interest.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-18 — Automatic debit fails

**User story:** As Maker / Checker / Cashier, I want to handle automatic debit fails so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Automatic debit fails.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Automatic debit fails.

**Then:** Keep unpaid, record failure, retry only with valid mandate.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-19 — Cheque bounced

**User story:** As Maker / Checker / Cashier, I want to handle cheque bounced so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Cheque bounced.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Cheque bounced.

**Then:** Reverse provisional payment and restore outstanding installment.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-20 — Duplicate payment

**User story:** As Maker / Checker / Cashier, I want to handle duplicate payment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Duplicate payment.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Duplicate payment.

**Then:** Only one receipt and journal per idempotent transaction.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-21 — Instalment amount changed

**User story:** As Maker / Checker / Cashier, I want to handle instalment amount changed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Instalment amount changed.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Instalment amount changed.

**Then:** Require approved contract change or reject; preserve history. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6–8, 11–13.

#### RD-22 — Instalment due date changed

**User story:** As Maker / Checker / Cashier, I want to handle instalment due date changed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Instalment due date changed.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Instalment due date changed.

**Then:** Require permitted amendment; do not rewrite settled schedule. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6–8, 11–13.

#### RD-23 — Payment on holiday

**User story:** As Maker / Checker / Cashier, I want to handle payment on holiday so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Payment on holiday.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Payment on holiday.

**Then:** Apply business-day convention; no unapproved lateness.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-24 — Payment at another branch

**User story:** As Maker / Checker / Cashier, I want to handle payment at another branch so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Payment at another branch.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Payment at another branch.

**Then:** Route to same RD subledger; branch cash/bank reconciliation matches.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.

#### RD-25 — Collection unreconciled

**User story:** As Maker / Checker / Cashier, I want to handle collection unreconciled so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible test member and approved RD product; initial funding or active schedule as needed. Test data: RD-BASE: INR 5,000 monthly x 12; first due 2025-01-01; 8% illustrative; isolate payment reference; case variation: Collection unreconciled.

**When:** Open RD creation/instalment collection; set amount, due date, effective receipt, funding status or change described; confirm or simulate failure. Case condition: Collection unreconciled.

**Then:** Flag unresolved receipt; no fabricated bank match.

**Verification:** Cash/bank debit, RD principal liability credit; reversals restore instalment and balance. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13.


### RD delinquency and charges (P4)

#### RD-26 — One missed instalment within grace

**User story:** As RD Servicing / Checker, I want to handle one missed instalment within grace so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: One missed instalment within grace.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: One missed instalment within grace.

**Then:** Show grace status; no premature unapproved penalty.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-27 — One missed instalment beyond grace

**User story:** As RD Servicing / Checker, I want to handle one missed instalment beyond grace so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: One missed instalment beyond grace.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: One missed instalment beyond grace.

**Then:** Apply approved delinquency rule; compute correct overdue balance.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-28 — Multiple missed instalments

**User story:** As RD Servicing / Checker, I want to handle multiple missed instalments so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Multiple missed instalments.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Multiple missed instalments.

**Then:** Count outstanding dues separately from funded principal.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-29 — Late-payment penalty charged

**User story:** As RD Servicing / Checker, I want to handle late-payment penalty charged so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Late-payment penalty charged.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Late-payment penalty charged.

**Then:** Calculate only authorized basis, amount and frequency.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-30 — Partial penalty paid

**User story:** As RD Servicing / Checker, I want to handle partial penalty paid so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Partial penalty paid.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Partial penalty paid.

**Then:** Reduce charge due by receipt allocation; leave remainder.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-31 — Penalty waiver requested

**User story:** As RD Servicing / Checker, I want to handle penalty waiver requested so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Penalty waiver requested.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Penalty waiver requested.

**Then:** Require authorized approval; preserve original charge and waiver entry.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-32 — Penalty incorrectly calculated

**User story:** As RD Servicing / Checker, I want to handle penalty incorrectly calculated so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Penalty incorrectly calculated.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Penalty incorrectly calculated.

**Then:** Correct by compensating adjustment; recalculate outstanding.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-33 — Penalty/instalment payment allocation

**User story:** As RD Servicing / Checker, I want to handle penalty/instalment payment allocation so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Penalty/instalment payment allocation.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Penalty/instalment payment allocation.

**Then:** Apply approved hierarchy; allocation equals receipt.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-34 — Defaulted RD regularized

**User story:** As RD Servicing / Checker, I want to handle defaulted RD regularized so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Defaulted RD regularized.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Defaulted RD regularized.

**Then:** Clear delinquency when required sums received; retain history.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-35 — RD discontinued

**User story:** As RD Servicing / Checker, I want to handle rD discontinued so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: RD discontinued.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: RD discontinued.

**Then:** Use approved criteria; preserve accrued member liability.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-36 — Discontinued RD revived

**User story:** As RD Servicing / Checker, I want to handle discontinued RD revived so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Discontinued RD revived.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Discontinued RD revived.

**Then:** Require policy eligibility and arrears treatment; preserve prior transactions.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-37 — Maturity with unpaid instalments

**User story:** As RD Servicing / Checker, I want to handle maturity with unpaid instalments so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Maturity with unpaid instalments.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Maturity with unpaid instalments.

**Then:** Compute only actual accepted principal and eligible interest.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-38 — Maturity with unpaid penalties

**User story:** As RD Servicing / Checker, I want to handle maturity with unpaid penalties so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Maturity with unpaid penalties.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Maturity with unpaid penalties.

**Then:** Apply authorized charge adjustment; show gross/net amounts.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-39 — Temporary payment suspension

**User story:** As RD Servicing / Checker, I want to handle temporary payment suspension so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Temporary payment suspension.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Temporary payment suspension.

**Then:** Require permitted policy and mandate; no fictitious contribution. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Company policy subject to Rules 13 and legal review.

#### RD-40 — Penalty policy changes during active RD

**User story:** As RD Servicing / Checker, I want to handle penalty policy changes during active RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD with due schedule and signed grace/charge/discontinuance policy. Test data: RD-BASE; omit March and June, pay INR 2,500 September as partial when relevant; test one/multiple overdue; case variation: Penalty policy changes during active RD.

**When:** Advance test date or create unpaid/partial installment; perform scenario action in delinquency/charge view; verify schedule and balance. Case condition: Penalty policy changes during active RD.

**Then:** Historical contract terms preserved unless valid prospective amendment. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Record only received money; approved charge/waiver journal; no fictitious principal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Company policy subject to Rules 13 and legal review.


### RD interest (P4)

#### RD-41 — All instalments paid on time

**User story:** As Deposit servicing / Finance, I want to handle all instalments paid on time so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: 5000×12 = 60000 principal.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: All instalments paid on time.

**Then:** Calculate each contribution from applicable dates; aggregate principal and interest.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-42 — Actual receipt dates used

**User story:** As Deposit servicing / Finance, I want to handle actual receipt dates used so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: Actual receipt dates used.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: Actual receipt dates used.

**Then:** Use signed day-count and each effective receipt date.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-43 — Delayed instalment interest adjustment

**User story:** As Deposit servicing / Finance, I want to handle delayed instalment interest adjustment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: Delayed instalment interest adjustment.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: Delayed instalment interest adjustment.

**Then:** Calculate from approved delayed-receipt basis; no interest on nonexistent money.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-44 — Advance instalment interest treatment

**User story:** As Deposit servicing / Finance, I want to handle advance instalment interest treatment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: Advance instalment interest treatment.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: Advance instalment interest treatment.

**Then:** Follow signed advance receipt/accrual terms and reconcile allocations.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-45 — Partial instalment interest

**User story:** As Deposit servicing / Finance, I want to handle partial instalment interest so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: Partial instalment interest.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: Partial instalment interest.

**Then:** Interest only on eligible amount and effective dates.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-46 — Missing instalment excluded

**User story:** As Deposit servicing / Finance, I want to handle missing instalment excluded so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: Missing instalment excluded.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: Missing instalment excluded.

**Then:** Exclude unpaid principal from accrual; keep overdue outstanding.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-47 — Compounding across financial years

**User story:** As Deposit servicing / Finance, I want to handle compounding across financial years so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: Compounding across financial years.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: Compounding across financial years.

**Then:** Preserve prior accrual and compounding date; no reset on FY rollover.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-48 — Leap-year and month-end adjustment

**User story:** As Deposit servicing / Finance, I want to handle leap-year and month-end adjustment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: Leap-year and month-end adjustment.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: Leap-year and month-end adjustment.

**Then:** Independently check date math across Feb 29 and month ends.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-49 — TDS deduction

**User story:** As Deposit servicing / Finance, I want to handle tDS deduction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: TDS deduction.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: TDS deduction.

**Then:** Use signed tax-year and aggregate member basis; gross=net+tax. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-50 — Interest recalculation after reversal

**User story:** As Deposit servicing / Finance, I want to handle interest recalculation after reversal so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: Interest recalculation after reversal.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: Interest recalculation after reversal.

**Then:** Reverse contribution effect and related accrual with audit trail.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-51 — New product interest rate change

**User story:** As Deposit servicing / Finance, I want to handle new product interest rate change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: New product interest rate change.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: New product interest rate change.

**Then:** Old account keeps its contracted terms; new account uses approved version.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.

#### RD-52 — Rounding differences at maturity

**User story:** As Deposit servicing / Finance, I want to handle rounding differences at maturity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active RD contributions with exact accepted dates, signed rate and day count. Test data: RD-BASE; vary receipt dates, partial/advance/missing contribution; independent per-contribution oracle; case variation: Rounding differences at maturity.

**When:** Retrieve schedule and receipt dates; run accrual through target date; compare each contribution and aggregate to oracle. Case condition: Rounding differences at maturity.

**Then:** Net settlement reconciles principal, interest, tax, payments and charges to paise.

**Verification:** Interest expense / interest payable; TDS payable when applicable. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(2),(3),(5); tax rules separately signed.


### RD closure and maturity (P4)

#### RD-53 — Premature closure within 3 months

**User story:** As Servicing Maker / Checker, I want to handle premature closure within 3 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Premature closure within 3 months.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Premature closure within 3 months.

**Then:** Reject ordinary repayment; no payout.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6); signed mandate.

#### RD-54 — Premature closure after 3 before 6 months

**User story:** As Servicing Maker / Checker, I want to handle premature closure after 3 before 6 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Premature closure after 3 before 6 months.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Premature closure after 3 before 6 months.

**Then:** Return actual accepted principal with no eligible interest; reconcile prior postings.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6); signed mandate.

#### RD-55 — Premature closure after 6 months

**User story:** As Servicing Maker / Checker, I want to handle premature closure after 6 months so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Premature closure after 6 months.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Premature closure after 6 months.

**Then:** Apply ordinary actual-duration rate minus 2 points to eligible contribution timing.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6); signed mandate.

#### RD-56 — Premature closure with unpaid instalments

**User story:** As Servicing Maker / Checker, I want to handle premature closure with unpaid instalments so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Premature closure with unpaid instalments.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Premature closure with unpaid instalments.

**Then:** Exclude missing contributions from principal and interest.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6); signed mandate.

#### RD-57 — Premature closure with unpaid penalties

**User story:** As Servicing Maker / Checker, I want to handle premature closure with unpaid penalties so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Premature closure with unpaid penalties.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Premature closure with unpaid penalties.

**Then:** Reconcile lawful charges without breaching mandatory closure interest. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(6); signed mandate.

#### RD-58 — Closure of discontinued RD

**User story:** As Servicing Maker / Checker, I want to handle closure of discontinued RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Closure of discontinued RD.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Closure of discontinued RD.

**Then:** Discontinued state does not waive statutory closure restrictions.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6); signed mandate.

#### RD-59 — Death-related premature closure

**User story:** As Servicing Maker / Checker, I want to handle death-related premature closure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Death-related premature closure.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Death-related premature closure.

**Then:** Validate claimant evidence; ordinary rate for actual run, without normal penalty.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6); signed mandate.

#### RD-60 — Joint-holder death settlement

**User story:** As Servicing Maker / Checker, I want to handle joint-holder death settlement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Joint-holder death settlement.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Joint-holder death settlement.

**Then:** Apply survivor mandate or lawful claimant evidence. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(6); signed mandate.

#### RD-61 — Normal maturity all instalments paid

**User story:** As Servicing Maker / Checker, I want to handle normal maturity all instalments paid so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Normal maturity all instalments paid.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Normal maturity all instalments paid.

**Then:** Settle accepted principal and accrued interest net of applicable deductions.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6); signed mandate.

#### RD-62 — Maturity with missing instalments

**User story:** As Servicing Maker / Checker, I want to handle maturity with missing instalments so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Maturity with missing instalments.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Maturity with missing instalments.

**Then:** Pay actual funded principal and eligible interest, not target amount.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6); signed mandate.

#### RD-63 — Maturity with advance instalments

**User story:** As Servicing Maker / Checker, I want to handle maturity with advance instalments so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Maturity with advance instalments.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Maturity with advance instalments.

**Then:** Account for every accepted advance/remaining liability exactly once.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6); signed mandate.

#### RD-64 — Maturity transferred to savings

**User story:** As Servicing Maker / Checker, I want to handle maturity transferred to savings so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Maturity transferred to savings.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Maturity transferred to savings.

**Then:** Authorized balanced internal transfer.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6); signed mandate.

#### RD-65 — Maturity converted into FD

**User story:** As Servicing Maker / Checker, I want to handle maturity converted into FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Maturity converted into FD.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Maturity converted into FD.

**Then:** Close RD and create valid new FD with linked funding and capacity check.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6); signed mandate.

#### RD-66 — Maturity used for loan repayment

**User story:** As Servicing Maker / Checker, I want to handle maturity used for loan repayment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Maturity used for loan repayment.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Maturity used for loan repayment.

**Then:** Only valid set-off mandate; reconcile loan allocation and remaining payout. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 13(6); signed mandate.

#### RD-67 — Matured RD unclaimed

**User story:** As Servicing Maker / Checker, I want to handle matured RD unclaimed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Matured RD unclaimed.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Matured RD unclaimed.

**Then:** Retain payable and unclaimed status, not closed/paid.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6); signed mandate.

#### RD-68 — Maturity payment failed

**User story:** As Servicing Maker / Checker, I want to handle maturity payment failed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Maturity payment failed.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Maturity payment failed.

**Then:** Keep settlement pending and no false disbursement.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6); signed mandate.

#### RD-69 — Duplicate maturity processing

**User story:** As Servicing Maker / Checker, I want to handle duplicate maturity processing so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Duplicate maturity processing.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Duplicate maturity processing.

**Then:** Single settlement and journal for same RD maturity.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 13(6); signed mandate.

#### RD-70 — Closure reversal and correction

**User story:** As Servicing Maker / Checker, I want to handle closure reversal and correction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active or matured RD; actual receipt/arrears history; approved rates for actual duration. Test data: RD-BASE; acceptance 2025-01-01; maturity per contract; use 3m/6m boundary and death/arrears cases as applicable; case variation: Closure reversal and correction.

**When:** Open RD closure/maturity quote; set date, claim/mandate and charges; review actual contribution-based entitlement; approve only eligible settlement. Case condition: Closure reversal and correction.

**Then:** Compensating entries and authorized state correction; original immutable.

**Verification:** Debit actual RD liability and eligible interest; credit payout or authorized transfer. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rule 13(6); signed mandate.


### Loan application and approval (P5)

#### LN-01 — First loan application

**User story:** As Loan Maker / Checker, I want to handle first loan application so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: First loan application.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: First loan application.

**Then:** Eligible member, security, rate, tenure and limits pass; approve once.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-02 — Existing borrower applies another loan

**User story:** As Loan Maker / Checker, I want to handle existing borrower applies another loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Existing borrower applies another loan.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Existing borrower applies another loan.

**Then:** Check prior default and aggregate exposure before approval.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-03 — Active loan additional loan

**User story:** As Loan Maker / Checker, I want to handle active loan additional loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Active loan additional loan.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Active loan additional loan.

**Then:** Only available eligible exposure and valid independent collateral accepted.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-04 — Defaulting borrower seeks fresh loan

**User story:** As Loan Maker / Checker, I want to handle defaulting borrower seeks fresh loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Defaulting borrower seeks fresh loan.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Defaulting borrower seeks fresh loan.

**Then:** Reject further loan; no disbursement.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6, 8, 15, 16.

#### LN-05 — Previously defaulted borrower regularizes

**User story:** As Loan Maker / Checker, I want to handle previously defaulted borrower regularizes so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Previously defaulted borrower regularizes.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Previously defaulted borrower regularizes.

**Then:** Do not assume renewed eligibility; require approved interpretation of prior-default restriction. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 8, 15, 16.

#### LN-06 — Non-member applies

**User story:** As Loan Maker / Checker, I want to handle non-member applies so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Non-member applies.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Non-member applies.

**Then:** Reject under member-only obligation.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6, 8, 15, 16.

#### LN-07 — Inactive member applies

**User story:** As Loan Maker / Checker, I want to handle inactive member applies so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Inactive member applies.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Inactive member applies.

**Then:** Reject ineligible membership per policy and statutory status.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6, 8, 15, 16.

#### LN-08 — Joint shareholder applies

**User story:** As Loan Maker / Checker, I want to handle joint shareholder applies so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Joint shareholder applies.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Joint shareholder applies.

**Then:** Check first-named holder restriction and approved membership eligibility. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 8, 15, 16.

#### LN-09 — Incomplete KYC

**User story:** As Loan Maker / Checker, I want to handle incomplete KYC so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Incomplete KYC.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Incomplete KYC.

**Then:** Block approval until required verification.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-10 — Missing collateral documents

**User story:** As Loan Maker / Checker, I want to handle missing collateral documents so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Missing collateral documents.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Missing collateral documents.

**Then:** Block approval/disbursement.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-11 — Loan exceeds statutory cap

**User story:** As Loan Maker / Checker, I want to handle loan exceeds statutory cap so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Loan exceeds statutory cap.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Loan exceeds statutory cap.

**Then:** Reject excess by 1 rupee; verify actual audited tier.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6, 8, 15, 16.

#### LN-12 — Aggregate exposure exceeds limit

**User story:** As Loan Maker / Checker, I want to handle aggregate exposure exceeds limit so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Aggregate exposure exceeds limit.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Aggregate exposure exceeds limit.

**Then:** Compute member exposure under signed interpretation atomically; reject excess. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 8, 15, 16.

#### LN-13 — Loan exceeds collateral eligibility

**User story:** As Loan Maker / Checker, I want to handle loan exceeds collateral eligibility so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Loan exceeds collateral eligibility.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Loan exceeds collateral eligibility.

**Then:** Reject above applicable LTV and company cap.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6, 8, 15, 16.

#### LN-14 — Loan interest exceeds ceiling

**User story:** As Loan Maker / Checker, I want to handle loan interest exceeds ceiling so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Loan interest exceeds ceiling.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Loan interest exceeds ceiling.

**Then:** Reject offered highest deposit rate + 7.5 points + 0.01.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6, 8, 15, 16.

#### LN-15 — Loan tenure exceeds collateral-specific limit

**User story:** As Loan Maker / Checker, I want to handle loan tenure exceeds collateral-specific limit so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Loan tenure exceeds collateral-specific limit.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Loan tenure exceeds collateral-specific limit.

**Then:** Reject; gold/silver/jewellery 12-month maximum, property 84-month maximum, FD unexpired term.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 6, 8, 15, 16.

#### LN-16 — Maker creates application

**User story:** As Loan Maker / Checker, I want to handle maker creates application so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Maker creates application.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Maker creates application.

**Then:** Draft/submit only; no money movement.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-17 — Checker returns for correction

**User story:** As Loan Maker / Checker, I want to handle checker returns for correction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Checker returns for correction.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Checker returns for correction.

**Then:** Record reason and reopen allowed fields; no approval.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-18 — Checker rejects

**User story:** As Loan Maker / Checker, I want to handle checker rejects so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Checker rejects.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Checker rejects.

**Then:** Rejected status and reason; no disbursement.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-19 — Checker approves

**User story:** As Loan Maker / Checker, I want to handle checker approves so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Checker approves.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Checker approves.

**Then:** Record distinct approver and approved terms; no automatic disbursement.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-20 — Member withdraws application

**User story:** As Loan Maker / Checker, I want to handle member withdraws application so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Member withdraws application.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Member withdraws application.

**Then:** Cancel before disbursement; retain history.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-21 — Approved offer expires

**User story:** As Loan Maker / Checker, I want to handle approved offer expires so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Approved offer expires.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Approved offer expires.

**Then:** Block disbursement after expiry; reapproval if allowed.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-22 — Revised loan amount

**User story:** As Loan Maker / Checker, I want to handle revised loan amount so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Revised loan amount.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Revised loan amount.

**Then:** Revalidate all eligibility and approval; retain original offer.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-23 — Revised tenure

**User story:** As Loan Maker / Checker, I want to handle revised tenure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Revised tenure.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Revised tenure.

**Then:** Regenerate quote; check security and legal caps before approval.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-24 — Duplicate loan application

**User story:** As Loan Maker / Checker, I want to handle duplicate loan application so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Duplicate loan application.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Duplicate loan application.

**Then:** Detect duplicate idempotency; no additional exposure.

**Verification:** No cash movement at application/approval; exposure reservation only if supported. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.

#### LN-25 — Company ineligible for fresh loans

**User story:** As Loan Maker / Checker, I want to handle company ineligible for fresh loans so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Test member, audited company facts, loan-class version, verified security/valuation as required. Test data: LOAN-BASE: INR 100,000; 12 months; 12% illustrative; highest offered deposit rate 8%; audited deposits INR 1.5 crore; nondefaulted; case variation: Company ineligible for fresh loans.

**When:** Open loan application; vary member, amount, rate, security, tenure or approval role as described; submit and review/approve only when eligible. Case condition: Company ineligible for fresh loans.

**Then:** Block fresh sanction/disbursement; continue lawful servicing.

**Verification:** No cash movement at application/approval; exposure reservation only if supported; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 8, 15, 16.


### Collateral and valuation (P5)

#### LN-26 — Single gold ornament pledged

**User story:** As Valuer / Custodian / Checker, I want to handle single gold ornament pledged so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Single gold ornament pledged.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Single gold ornament pledged.

**Then:** Unique custody ID, measured net value, compliant LTV and chain of custody.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-27 — Multiple ornaments pledged

**User story:** As Valuer / Custodian / Checker, I want to handle multiple ornaments pledged so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Multiple ornaments pledged.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Multiple ornaments pledged.

**Then:** Record each item and aggregate eligible value; no duplicate pledge.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-28 — Gold purity and net weight

**User story:** As Valuer / Custodian / Checker, I want to handle gold purity and net weight so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Gold purity and net weight.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Gold purity and net weight.

**Then:** Calculate eligible weight×purity/approved pricing basis; exclude ineligible weight.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-29 — Gold contains stones/non-gold components

**User story:** As Valuer / Custodian / Checker, I want to handle gold contains stones/non-gold components so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Gold contains stones/non-gold components.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Gold contains stones/non-gold components.

**Then:** Exclude non-gold components from eligible valuation.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-30 — Gold valuation revised

**User story:** As Valuer / Custodian / Checker, I want to handle gold valuation revised so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Gold valuation revised.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Gold valuation revised.

**Then:** Version valuation and revalidate loan before commitment.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-31 — Gold price falls after disbursement

**User story:** As Valuer / Custodian / Checker, I want to handle gold price falls after disbursement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Gold price falls after disbursement.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Gold price falls after disbursement.

**Then:** Flag approved collateral shortfall workflow; no retrospective invented valuation.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-32 — Silver collateral valuation

**User story:** As Valuer / Custodian / Checker, I want to handle silver collateral valuation so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Silver collateral valuation.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Silver collateral valuation.

**Then:** Apply approved silver valuation and legally validated cap; do not assume gold Rule 20(6) LTV automatically. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-33 — Property ownership verification

**User story:** As Valuer / Custodian / Checker, I want to handle property ownership verification so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Property ownership verification.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Property ownership verification.

**Then:** Require ownership/title and permitted charge verification.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-34 — Jointly owned property

**User story:** As Valuer / Custodian / Checker, I want to handle jointly owned property so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Jointly owned property.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Jointly owned property.

**Then:** Require legal authority and necessary owner consent. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-35 — Property existing encumbrance

**User story:** As Valuer / Custodian / Checker, I want to handle property existing encumbrance so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Property existing encumbrance.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Property existing encumbrance.

**Then:** Assess prior rights and eligible value; reject unsupported security. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-36 — Property valuation revised

**User story:** As Valuer / Custodian / Checker, I want to handle property valuation revised so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Property valuation revised.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Property valuation revised.

**Then:** Recalculate individual 50% cap plus applicable portfolio test.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-37 — FD pledged

**User story:** As Valuer / Custodian / Checker, I want to handle fD pledged so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: FD pledged.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: FD pledged.

**Then:** Create valid receipt security and lien; verify unexpired tenure.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-38 — Multiple FDs offered

**User story:** As Valuer / Custodian / Checker, I want to handle multiple FDs offered so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Multiple FDs offered.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Multiple FDs offered.

**Then:** Allocate only available eligible balances; distinct liens.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-39 — FD already pledged

**User story:** As Valuer / Custodian / Checker, I want to handle fD already pledged so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: FD already pledged.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: FD already pledged.

**Then:** Prevent unauthorized over-encumbrance; no duplicate pledge.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-40 — FD matures before proposed loan maturity

**User story:** As Valuer / Custodian / Checker, I want to handle fD matures before proposed loan maturity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: FD matures before proposed loan maturity.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: FD matures before proposed loan maturity.

**Then:** Reject loan tenor beyond unexpired FD. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-41 — Insurance policy surrendered/lapsed

**User story:** As Valuer / Custodian / Checker, I want to handle insurance policy surrendered/lapsed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Insurance policy surrendered/lapsed.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Insurance policy surrendered/lapsed.

**Then:** Flag collateral deficiency; prevent unsupported new disbursement. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-42 — Government security matures during loan

**User story:** As Valuer / Custodian / Checker, I want to handle government security matures during loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Government security matures during loan.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Government security matures during loan.

**Then:** Validate duly discharged pledge and statutory maturity constraint; handle proceeds by mandate. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-43 — Collateral substitution

**User story:** As Valuer / Custodian / Checker, I want to handle collateral substitution so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Collateral substitution.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Collateral substitution.

**Then:** Require approved replacement valuation, legal validity and atomic lien transfer. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-44 — Additional collateral requested

**User story:** As Valuer / Custodian / Checker, I want to handle additional collateral requested so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Additional collateral requested.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Additional collateral requested.

**Then:** Verify ownership, custody and additive allocation.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-45 — Partial collateral release

**User story:** As Valuer / Custodian / Checker, I want to handle partial collateral release so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Partial collateral release.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Partial collateral release.

**Then:** Recalculate remaining exposure/security and approve only permitted release. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-46 — Custody discrepancy

**User story:** As Valuer / Custodian / Checker, I want to handle custody discrepancy so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Custody discrepancy.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Custody discrepancy.

**Then:** Log exception, block unauthorized release, reconcile inventory.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-47 — Collateral lost/damaged

**User story:** As Valuer / Custodian / Checker, I want to handle collateral lost/damaged so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Collateral lost/damaged.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Collateral lost/damaged.

**Then:** Open incident and preserve audit; legal/insurance workflow required. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6(g), 15(4), 20(6).

#### LN-48 — Collateral released after repayment

**User story:** As Valuer / Custodian / Checker, I want to handle collateral released after repayment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Loan application or active loan; collateral record and approved valuation/custody evidence. Test data: Gold value INR 150,000; 80% cap INR 120,000; property value INR 400,000; 50% cap INR 200,000 before other constraints; case variation: Collateral released after repayment.

**When:** Open collateral/valuation view; add or modify item, lien, value, custody or release request; apply approved workflow; inspect allocation. Case condition: Collateral released after repayment.

**Then:** Confirm all obligations settled and release approved with acknowledgment.

**Verification:** No cash posting for pledge/release alone; custody and lien audit must reconcile. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6(g), 15(4), 20(6).


### Disbursement (P5)

#### LN-49 — Full disbursement

**User story:** As Cashier / Disbursement Checker, I want to handle full disbursement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Full disbursement.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Full disbursement.

**Then:** Disburse approved amount once; start interest on actual contractual funding basis.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-50 — Partial disbursement

**User story:** As Cashier / Disbursement Checker, I want to handle partial disbursement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Partial disbursement.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Partial disbursement.

**Then:** Disburse only permitted amount; remaining approval tracked separately. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-51 — Multiple tranches

**User story:** As Cashier / Disbursement Checker, I want to handle multiple tranches so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Multiple tranches.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Multiple tranches.

**Then:** Validate each tranche, cumulative cap, accrual on eligible disbursed balances. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-52 — Bank transfer

**User story:** As Cashier / Disbursement Checker, I want to handle bank transfer so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Bank transfer.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Bank transfer.

**Then:** Verify authorized beneficiary, confirmation and single journal.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-53 — Cash disbursement

**User story:** As Cashier / Disbursement Checker, I want to handle cash disbursement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Cash disbursement.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Cash disbursement.

**Then:** Permit only if verified statutory/tax/cash policy allows; otherwise reject. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-54 — Disbursement to savings

**User story:** As Cashier / Disbursement Checker, I want to handle disbursement to savings so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Disbursement to savings.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Disbursement to savings.

**Then:** Valid mandate; balanced internal cross-product posting.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-55 — Processing fee separately collected

**User story:** As Cashier / Disbursement Checker, I want to handle processing fee separately collected so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Processing fee separately collected.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Processing fee separately collected.

**Then:** Record authorized fee receipt separately from principal. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-56 — Permissible fees deducted

**User story:** As Cashier / Disbursement Checker, I want to handle permissible fees deducted so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Permissible fees deducted.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Permissible fees deducted.

**Then:** Disclose gross loan, fee, net funding and correct receivable; validate legality. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-57 — Disbursement fails

**User story:** As Cashier / Disbursement Checker, I want to handle disbursement fails so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Disbursement fails.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Disbursement fails.

**Then:** No settled disbursement or interest on unfunded amount; preserve pending/failed status.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-58 — Disbursement reversed

**User story:** As Cashier / Disbursement Checker, I want to handle disbursement reversed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Disbursement reversed.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Disbursement reversed.

**Then:** Authorized compensation restores balances and schedule; original immutable.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-59 — Approved differs from disbursed

**User story:** As Cashier / Disbursement Checker, I want to handle approved differs from disbursed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Approved differs from disbursed.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Approved differs from disbursed.

**Then:** Track actual exposure and remaining approved amount; no interest on undisbursed funds.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-60 — Attempt before collateral verification

**User story:** As Cashier / Disbursement Checker, I want to handle attempt before collateral verification so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Attempt before collateral verification.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Attempt before collateral verification.

**Then:** Reject before cash movement.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-61 — Duplicate disbursement request

**User story:** As Cashier / Disbursement Checker, I want to handle duplicate disbursement request so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Duplicate disbursement request.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Duplicate disbursement request.

**Then:** Exactly one confirmed funding and principal posting.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-62 — Interest commencement differs from approval

**User story:** As Cashier / Disbursement Checker, I want to handle interest commencement differs from approval so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Interest commencement differs from approval.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Interest commencement differs from approval.

**Then:** Interest starts from approved actual funding/effective basis, not merely sanction.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16; verified cash/fee rules.

#### LN-63 — Loan cancelled before funding

**User story:** As Cashier / Disbursement Checker, I want to handle loan cancelled before funding so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved loan; cleared collateral and disbursement authorization; mock payment provider. Test data: LOAN-BASE; approved 100000; partial 60000 then 40000 if allowed; unique funding ref; case variation: Loan cancelled before funding.

**When:** Open approved loan; choose permitted channel/tranche/fee; submit disbursement and simulate confirmation/failure/retry; inspect schedule. Case condition: Loan cancelled before funding.

**Then:** Cancel approval, release provisional reservations; no loan receivable.

**Verification:** Debit loan receivable; credit cash/bank; authorized fees separate; compensating reversal. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16; verified cash/fee rules.


### Loan repayment (P6)

#### LN-64 — EMI paid on due date

**User story:** As Cashier / Loan Servicing, I want to handle eMI paid on due date so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: EMI paid on due date.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: EMI paid on due date.

**Then:** Allocate principal/interest per signed schedule and reduce balances.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-65 — EMI paid early

**User story:** As Cashier / Loan Servicing, I want to handle eMI paid early so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: EMI paid early.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: EMI paid early.

**Then:** Apply approved early allocation; correct interest dates.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-66 — EMI paid late

**User story:** As Cashier / Loan Servicing, I want to handle eMI paid late so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: EMI paid late.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: EMI paid late.

**Then:** Apply authorized overdue calculation and charges. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 16; signed repayment policy.

#### LN-67 — Partial EMI

**User story:** As Cashier / Loan Servicing, I want to handle partial EMI so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Partial EMI.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Partial EMI.

**Then:** Allocate by hierarchy; keep unpaid residual overdue.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-68 — Multiple EMIs paid together

**User story:** As Cashier / Loan Servicing, I want to handle multiple EMIs paid together so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Multiple EMIs paid together.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Multiple EMIs paid together.

**Then:** Allocate in policy order with correct per-installment balances.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-69 — Advance EMI payment

**User story:** As Cashier / Loan Servicing, I want to handle advance EMI payment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Advance EMI payment.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Advance EMI payment.

**Then:** Track advance separately or apply under mandate; no unintended principal reduction.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-70 — Excess EMI payment

**User story:** As Cashier / Loan Servicing, I want to handle excess EMI payment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Excess EMI payment.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Excess EMI payment.

**Then:** Handle excess under approved allocation/refund rule.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-71 — Principal-only payment

**User story:** As Cashier / Loan Servicing, I want to handle principal-only payment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Principal-only payment.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Principal-only payment.

**Then:** Reduce principal once; recalculate future reducing-balance interest.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-72 — Interest-only payment

**User story:** As Cashier / Loan Servicing, I want to handle interest-only payment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Interest-only payment.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Interest-only payment.

**Then:** Reduce eligible interest due; principal unchanged.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-73 — Penalty-only payment

**User story:** As Cashier / Loan Servicing, I want to handle penalty-only payment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Penalty-only payment.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Penalty-only payment.

**Then:** Reduce authorized charge due only.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-74 — Part-prepayment with EMI reduction

**User story:** As Cashier / Loan Servicing, I want to handle part-prepayment with EMI reduction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Part-prepayment with EMI reduction.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Part-prepayment with EMI reduction.

**Then:** Recompute remaining payment amounts on reduced principal; preserve tenor if allowed. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 16; signed repayment policy.

#### LN-75 — Part-prepayment with tenure reduction

**User story:** As Cashier / Loan Servicing, I want to handle part-prepayment with tenure reduction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Part-prepayment with tenure reduction.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Part-prepayment with tenure reduction.

**Then:** Maintain permitted EMI; recompute shorter tenor and final payment. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 16; signed repayment policy.

#### LN-76 — Part-prepayment revised final installment

**User story:** As Cashier / Loan Servicing, I want to handle part-prepayment revised final installment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Part-prepayment revised final installment.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Part-prepayment revised final installment.

**Then:** Recalculate residual accurately; no negative outstanding. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rule 16; signed repayment policy.

#### LN-77 — Payment across overdue EMIs

**User story:** As Cashier / Loan Servicing, I want to handle payment across overdue EMIs so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Payment across overdue EMIs.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Payment across overdue EMIs.

**Then:** Allocate by configured hierarchy; allocation sum=receipt.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-78 — Cross-branch payment

**User story:** As Cashier / Loan Servicing, I want to handle cross-branch payment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Cross-branch payment.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Cross-branch payment.

**Then:** Post central loan and matching branch cash/bank reconciliation.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-79 — Automatic debit failure

**User story:** As Cashier / Loan Servicing, I want to handle automatic debit failure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Automatic debit failure.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Automatic debit failure.

**Then:** Keep dues outstanding; retry with mandate only.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-80 — Cheque dishonour

**User story:** As Cashier / Loan Servicing, I want to handle cheque dishonour so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Cheque dishonour.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Cheque dishonour.

**Then:** Reverse provisional receipt; restore dues and related accrual.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-81 — Repayment reversal

**User story:** As Cashier / Loan Servicing, I want to handle repayment reversal so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Repayment reversal.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Repayment reversal.

**Then:** Compensating entries restore exact prior balances and schedule.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-82 — Duplicate repayment

**User story:** As Cashier / Loan Servicing, I want to handle duplicate repayment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Duplicate repayment.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Duplicate repayment.

**Then:** Only one receipt, allocation and journal.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-83 — Backdated repayment

**User story:** As Cashier / Loan Servicing, I want to handle backdated repayment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Backdated repayment.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Backdated repayment.

**Then:** Validate open period and permitted effective date; recalculate affected accruals.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-84 — Payment after loan closure

**User story:** As Cashier / Loan Servicing, I want to handle payment after loan closure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Payment after loan closure.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Payment after loan closure.

**Then:** Reject or route to suspense/refund; no negative loan principal.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-85 — Final installment rounding

**User story:** As Cashier / Loan Servicing, I want to handle final installment rounding so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Final installment rounding.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Final installment rounding.

**Then:** Settle exact paise residual; no residual/negative principal.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.

#### LN-86 — Bullet repayment at maturity

**User story:** As Cashier / Loan Servicing, I want to handle bullet repayment at maturity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with signed schedule, allocation order and balances. Test data: LOAN-BASE reducing monthly balance; test regular, early, late, partial or 25000 prepayment after 3 installments; case variation: Bullet repayment at maturity.

**When:** Open repayment quote/schedule; select date/amount and payment type; submit/confirm or reverse; compare allocation and revised schedule. Case condition: Bullet repayment at maturity.

**Then:** Settle permitted principal and accrued interest; zero outstanding.

**Verification:** Debit cash/bank; credit principal/interest/charge receivables per actual allocation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rule 16; signed repayment policy.


### Overdue, default and recovery (P6)

#### LN-87 — EMI overdue by one day

**User story:** As Collections / Finance / Legal, I want to handle eMI overdue by one day so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: EMI overdue by one day.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: EMI overdue by one day.

**Then:** Compute days past due from scheduled effective date; no invented receipt.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-88 — Overdue within grace

**User story:** As Collections / Finance / Legal, I want to handle overdue within grace so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Overdue within grace.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Overdue within grace.

**Then:** Distinguish DPD from charge grace; apply approved rule.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-89 — Multiple EMIs overdue

**User story:** As Collections / Finance / Legal, I want to handle multiple EMIs overdue so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Multiple EMIs overdue.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Multiple EMIs overdue.

**Then:** Track all due unpaid amounts and aging correctly.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-90 — Overdue principal paid

**User story:** As Collections / Finance / Legal, I want to handle overdue principal paid so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Overdue principal paid.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Overdue principal paid.

**Then:** Allocate principal and update DPD/balance according to schedule.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-91 — Overdue interest paid

**User story:** As Collections / Finance / Legal, I want to handle overdue interest paid so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Overdue interest paid.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Overdue interest paid.

**Then:** Allocate interest due; principal untouched unless policy allocation requires.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-92 — Penal charges applied

**User story:** As Collections / Finance / Legal, I want to handle penal charges applied so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Penal charges applied.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Penal charges applied.

**Then:** Use legally validated, disclosed, authorized method; no unsupported compounding. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-93 — Penal charge waiver

**User story:** As Collections / Finance / Legal, I want to handle penal charge waiver so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Penal charge waiver.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Penal charge waiver.

**Then:** Role-approved adjustment; preserve waived and original amounts.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-94 — Borrower regularizes

**User story:** As Collections / Finance / Legal, I want to handle borrower regularizes so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Borrower regularizes.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Borrower regularizes.

**Then:** Recompute current delinquency; preserve prior default history.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-95 — Loan becomes non-performing

**User story:** As Collections / Finance / Legal, I want to handle loan becomes non-performing so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Loan becomes non-performing.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Loan becomes non-performing.

**Then:** Apply CA-signed Nidhi Rule 20 classification, not generic bank thresholds.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Statutory; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-96 — Income recognition after NPA

**User story:** As Collections / Finance / Legal, I want to handle income recognition after NPA so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Income recognition after NPA.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Income recognition after NPA.

**Then:** Stop/reverse recognition as required by approved classification; reconcile cash receipts.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Statutory; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-97 — Loan provisioning

**User story:** As Collections / Finance / Legal, I want to handle loan provisioning so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Loan provisioning.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Loan provisioning.

**Then:** Calculate on Rule 20 category and eligible outstanding; signed finance oracle.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Statutory; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-98 — Recovery notice generated

**User story:** As Collections / Finance / Legal, I want to handle recovery notice generated so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Recovery notice generated.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Recovery notice generated.

**Then:** Document valid notice, due amounts and authorized dispatch.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P2; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-99 — Repayment extension request

**User story:** As Collections / Finance / Legal, I want to handle repayment extension request so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Repayment extension request.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Repayment extension request.

**Then:** Require legal/contract/security tenure validation; reject prohibited extensions. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-100 — Restructuring request

**User story:** As Collections / Finance / Legal, I want to handle restructuring request so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Restructuring request.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Restructuring request.

**Then:** Require signed approved terms and accounting; do not reset history. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-101 — Moratorium requested

**User story:** As Collections / Finance / Legal, I want to handle moratorium requested so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Moratorium requested.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Moratorium requested.

**Then:** Hold unless legally/contractually permitted; preserve accruing obligations as approved. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-102 — Borrower insolvency

**User story:** As Collections / Finance / Legal, I want to handle borrower insolvency so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Borrower insolvency.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Borrower insolvency.

**Then:** Require legal workflow, preserve debt and collateral; no unauthorized coercive actions. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-103 — Borrower dies

**User story:** As Collections / Finance / Legal, I want to handle borrower dies so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Borrower dies.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Borrower dies.

**Then:** Verify estate/claim and lawful repayment/settlement authority. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-104 — Borrower unreachable

**User story:** As Collections / Finance / Legal, I want to handle borrower unreachable so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Borrower unreachable.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Borrower unreachable.

**Then:** Record contact attempts under approved workflow; retain liability.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-105 — Legal recovery referral

**User story:** As Collections / Finance / Legal, I want to handle legal recovery referral so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Legal recovery referral.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Legal recovery referral.

**Then:** Create approved case and evidence; no unauthorized sale. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-106 — Gold auction initiated

**User story:** As Collections / Finance / Legal, I want to handle gold auction initiated so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Gold auction initiated.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Gold auction initiated.

**Then:** Require legal notice/valuation/approval and lawful sale process; enforce Rule 20(6) timeline. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-107 — Auction cancelled after repayment

**User story:** As Collections / Finance / Legal, I want to handle auction cancelled after repayment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Auction cancelled after repayment.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Auction cancelled after repayment.

**Then:** Stop sale, reconcile dues and release through approved custody process.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-108 — Auction surplus

**User story:** As Collections / Finance / Legal, I want to handle auction surplus so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Auction surplus.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Auction surplus.

**Then:** Apply lawful dues and return documented surplus to entitled party. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-109 — Auction shortfall

**User story:** As Collections / Finance / Legal, I want to handle auction shortfall so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Auction shortfall.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Auction shortfall.

**Then:** Apply proceeds and retain remaining lawful receivable or approved write-off. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-110 — Property enforcement

**User story:** As Collections / Finance / Legal, I want to handle property enforcement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Property enforcement.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Property enforcement.

**Then:** Require counsel-validated procedure and authorization; never auto-enforce. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-111 — Loan write-off

**User story:** As Collections / Finance / Legal, I want to handle loan write-off so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Loan write-off.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Loan write-off.

**Then:** Require approved CA accounting; preserve recovery rights separately. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-112 — Recovery after write-off

**User story:** As Collections / Finance / Legal, I want to handle recovery after write-off so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Recovery after write-off.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Recovery after write-off.

**Then:** Post approved recovery income/receivable treatment; maintain link to written-off account. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-113 — One-time settlement requested

**User story:** As Collections / Finance / Legal, I want to handle one-time settlement requested so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: One-time settlement requested.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: One-time settlement requested.

**Then:** Quote and require authorized/legal approval; original dues preserved until approval. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-114 — Settlement completed

**User story:** As Collections / Finance / Legal, I want to handle settlement completed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Settlement completed.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Settlement completed.

**Then:** Apply approved amounts/waiver and settle only on receipt. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.

#### LN-115 — Settlement payment default

**User story:** As Collections / Finance / Legal, I want to handle settlement payment default so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Funded loan with unpaid scheduled dues; signed recovery and classification policy. Test data: LOAN-BASE; controlled dates beyond due and relevant classification thresholds; legal mock case for recovery; case variation: Settlement payment default.

**When:** Open delinquency/recovery; advance controlled clock; create approved action or receipt described; compare classification, accounting and case history. Case condition: Settlement payment default.

**Then:** Track breached terms; apply legally approved reinstatement/recovery rule. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Accrual, realization, provision, reversal, recovery or write-off per CA-approved accounts. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15(2), 16, 20; legal review for enforcement.


### Loan closure (P6)

#### LN-116 — Final EMI normal closure

**User story:** As Loan Servicing / Checker / Custodian, I want to handle final EMI normal closure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Final EMI normal closure.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Final EMI normal closure.

**Then:** Principal, interest and charges settled; close once and initiate collateral release.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-117 — Full premature foreclosure

**User story:** As Loan Servicing / Checker / Custodian, I want to handle full premature foreclosure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Full premature foreclosure.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Full premature foreclosure.

**Then:** Calculate dated reducing-balance payoff; settle with permitted charges.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-118 — Foreclosure outstanding interest

**User story:** As Loan Servicing / Checker / Custodian, I want to handle foreclosure outstanding interest so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Foreclosure outstanding interest.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Foreclosure outstanding interest.

**Then:** Include accrued eligible unpaid interest through value date.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-119 — Foreclosure unpaid charges

**User story:** As Loan Servicing / Checker / Custodian, I want to handle foreclosure unpaid charges so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Foreclosure unpaid charges.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Foreclosure unpaid charges.

**Then:** Include authorized outstanding charges separately. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-120 — Foreclosure advance balance

**User story:** As Loan Servicing / Checker / Custodian, I want to handle foreclosure advance balance so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Foreclosure advance balance.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Foreclosure advance balance.

**Then:** Apply/refund valid advance; reconcile zero debt and residual.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-121 — Loan closed from FD proceeds

**User story:** As Loan Servicing / Checker / Custodian, I want to handle loan closed from FD proceeds so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Loan closed from FD proceeds.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Loan closed from FD proceeds.

**Then:** Validate lien/set-off authority and reconcile both accounts. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-122 — Loan closed from RD proceeds

**User story:** As Loan Servicing / Checker / Custodian, I want to handle loan closed from RD proceeds so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Loan closed from RD proceeds.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Loan closed from RD proceeds.

**Then:** Require valid authority and statutory RD settlement eligibility. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-123 — Loan closed from savings

**User story:** As Loan Servicing / Checker / Custodian, I want to handle loan closed from savings so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Loan closed from savings.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Loan closed from savings.

**Then:** Authorize available balance transfer and balanced posting.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-124 — Loan closed through settlement

**User story:** As Loan Servicing / Checker / Custodian, I want to handle loan closed through settlement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Loan closed through settlement.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Loan closed through settlement.

**Then:** Verify approved settlement fulfilled; post authorized waiver/settlement. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-125 — Loan closed through collateral recovery

**User story:** As Loan Servicing / Checker / Custodian, I want to handle loan closed through collateral recovery so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Loan closed through collateral recovery.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Loan closed through collateral recovery.

**Then:** Apply proceeds, handle surplus/shortfall; close only when obligation resolved. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-126 — Loan closed after death

**User story:** As Loan Servicing / Checker / Custodian, I want to handle loan closed after death so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Loan closed after death.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Loan closed after death.

**Then:** Verify estate/authorized claimant and lawful settlement. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-127 — No-dues certificate generated

**User story:** As Loan Servicing / Checker / Custodian, I want to handle no-dues certificate generated so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: No-dues certificate generated.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: No-dues certificate generated.

**Then:** Only after settled obligations; certificate references actual loan and date.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P2; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-128 — Collateral release pending after closure

**User story:** As Loan Servicing / Checker / Custodian, I want to handle collateral release pending after closure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Collateral release pending after closure.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Collateral release pending after closure.

**Then:** Loan closed but custody state distinct; no premature release.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-129 — Collateral released and acknowledged

**User story:** As Loan Servicing / Checker / Custodian, I want to handle collateral released and acknowledged so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Collateral released and acknowledged.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Collateral released and acknowledged.

**Then:** Record approval, item identity, recipient and acknowledgment.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-130 — Closure payment reversed

**User story:** As Loan Servicing / Checker / Custodian, I want to handle closure payment reversed so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Closure payment reversed.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Closure payment reversed.

**Then:** Reopen/reconcile debt through authorized compensation; protect collateral status.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-131 — Duplicate closure request

**User story:** As Loan Servicing / Checker / Custodian, I want to handle duplicate closure request so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Duplicate closure request.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Duplicate closure request.

**Then:** One payoff, closure and release instruction.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.

#### LN-132 — Incorrect closure correction

**User story:** As Loan Servicing / Checker / Custodian, I want to handle incorrect closure correction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Active/settled loan with dated payoff quote, security and any advance/charges. Test data: LOAN-BASE; final balance or dated foreclosure; linked FD/RD/savings only on verified valid authority; case variation: Incorrect closure correction.

**When:** Open payoff/closure; fetch principal, interest, authorized charges/advance; submit and approve settlement or correction; inspect collateral state. Case condition: Incorrect closure correction.

**Then:** Authorized corrective state and journal; no deletion of original.

**Verification:** Debit cash or authorized deposit liability; credit loan receivables; reconcile surplus/waiver. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 15,16,20; mandate/contract.


### Cross-product (P7)

#### CP-01 — FD, RD and loan simultaneously

**User story:** As Servicing / Checker / Finance, I want to handle fD, RD and loan simultaneously so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: FD, RD and loan simultaneously.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: FD, RD and loan simultaneously.

**Then:** Consolidated member exposure while separate contracts/subledgers reconcile.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-02 — FD used as loan collateral

**User story:** As Servicing / Checker / Finance, I want to handle fD used as loan collateral so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: FD used as loan collateral.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: FD used as loan collateral.

**Then:** Create linked lien and verify receipt/loan identity.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-03 — Pledged FD premature closure

**User story:** As Servicing / Checker / Finance, I want to handle pledged FD premature closure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Pledged FD premature closure.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Pledged FD premature closure.

**Then:** Reject unrestricted payout; retain lien.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-04 — Pledged FD reaches maturity

**User story:** As Servicing / Checker / Finance, I want to handle pledged FD reaches maturity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Pledged FD reaches maturity.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Pledged FD reaches maturity.

**Then:** Retain lien until lawful loan obligation and payout assessed. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-05 — FD maturity exceeds loan outstanding

**User story:** As Servicing / Checker / Finance, I want to handle fD maturity exceeds loan outstanding so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: FD maturity exceeds loan outstanding.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: FD maturity exceeds loan outstanding.

**Then:** With mandate settle loan and pay exact surplus. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-06 — FD maturity below loan outstanding

**User story:** As Servicing / Checker / Finance, I want to handle fD maturity below loan outstanding so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: FD maturity below loan outstanding.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: FD maturity below loan outstanding.

**Then:** Apply authorized proceeds; remaining receivable stays open. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-07 — Loan repaid before FD maturity

**User story:** As Servicing / Checker / Finance, I want to handle loan repaid before FD maturity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Loan repaid before FD maturity.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Loan repaid before FD maturity.

**Then:** Release lien via authorized workflow; FD continues contract.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-08 — Loan partially repaid

**User story:** As Servicing / Checker / Finance, I want to handle loan partially repaid so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Loan partially repaid.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Loan partially repaid.

**Then:** Only permitted partial lien release; remaining coverage verified. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-09 — Multiple FDs pledged one loan

**User story:** As Servicing / Checker / Finance, I want to handle multiple FDs pledged one loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Multiple FDs pledged one loan.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Multiple FDs pledged one loan.

**Then:** Track allocations, maturities and release independently.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-10 — Same FD offered for multiple loans

**User story:** As Servicing / Checker / Finance, I want to handle same FD offered for multiple loans so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Same FD offered for multiple loans.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Same FD offered for multiple loans.

**Then:** Reject over-encumbrance or unapproved reuse. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-11 — RD maturity converted into FD

**User story:** As Servicing / Checker / Finance, I want to handle rD maturity converted into FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: RD maturity converted into FD.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: RD maturity converted into FD.

**Then:** Authorized balanced linked transaction; new terms and capacity check.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-12 — FD maturity funds RD

**User story:** As Servicing / Checker / Finance, I want to handle fD maturity funds RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: FD maturity funds RD.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: FD maturity funds RD.

**Then:** Only permitted RD advance policy; allocations equal proceeds. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-13 — FD interest used for EMI

**User story:** As Servicing / Checker / Finance, I want to handle fD interest used for EMI so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: FD interest used for EMI.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: FD interest used for EMI.

**Then:** Mandate-linked payout/repayment reconciles exactly. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-14 — RD maturity used for loan repayment

**User story:** As Servicing / Checker / Finance, I want to handle rD maturity used for loan repayment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: RD maturity used for loan repayment.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: RD maturity used for loan repayment.

**Then:** Validate eligibility and set-off mandate; prevent double settlement. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-15 — Mortgage-linked RD maturity

**User story:** As Servicing / Checker / Finance, I want to handle mortgage-linked RD maturity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Mortgage-linked RD maturity.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Mortgage-linked RD maturity.

**Then:** Follow approved linked mortgage settlement mandate; preserve independent liabilities. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-16 — Member dies with FD/RD/loan

**User story:** As Servicing / Checker / Finance, I want to handle member dies with FD/RD/loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Member dies with FD/RD/loan.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Member dies with FD/RD/loan.

**Then:** Coordinate verified estate claims without arbitrary offset; each liability reconciles. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-17 — Loan default and active FD

**User story:** As Servicing / Checker / Finance, I want to handle loan default and active FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Loan default and active FD.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Loan default and active FD.

**Then:** Evaluate lawful contractual set-off, not automatic confiscation. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-18 — Member requests membership termination

**User story:** As Servicing / Checker / Finance, I want to handle member requests membership termination so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Member requests membership termination.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Member requests membership termination.

**Then:** Block or route review until all outstanding obligations resolved. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-19 — Member accounts legally frozen

**User story:** As Servicing / Checker / Finance, I want to handle member accounts legally frozen so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Member accounts legally frozen.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Member accounts legally frozen.

**Then:** Scope restrictions to lawful order across affected products. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-20 — Deposit renewal while loan active

**User story:** As Servicing / Checker / Finance, I want to handle deposit renewal while loan active so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Deposit renewal while loan active.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Deposit renewal while loan active.

**Then:** Check lien transfer/mandate; no unapproved release. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-21 — Internal transfer fails halfway

**User story:** As Servicing / Checker / Finance, I want to handle internal transfer fails halfway so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Internal transfer fails halfway.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Internal transfer fails halfway.

**Then:** Atomic rollback or tracked compensating reconciliation; no one-sided net movement.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-22 — Concurrent loan and FD closure

**User story:** As Servicing / Checker / Finance, I want to handle concurrent loan and FD closure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Concurrent loan and FD closure.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Concurrent loan and FD closure.

**Then:** Serialize conflicting operations; exactly one authorized outcome.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-23 — FD funds membership obligations

**User story:** As Servicing / Checker / Finance, I want to handle fD funds membership obligations so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: FD funds membership obligations.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: FD funds membership obligations.

**Then:** Hold unless legally permitted and authorized; reconcile transfer. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.

#### CP-24 — Cross-branch deposit and loan transactions

**User story:** As Servicing / Checker / Finance, I want to handle cross-branch deposit and loan transactions so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Same synthetic member; independently funded FD/RD/loan as required; signed mandates. Test data: FD-BASE + RD-BASE + LOAN-BASE; use separate account IDs and exact starting balances; set lien/offset amounts as applicable; case variation: Cross-branch deposit and loan transactions.

**When:** Open originating and destination product views; record initial balances, request interaction, approve with proper authority; inspect both accounts and linked transaction. Case condition: Cross-branch deposit and loan transactions.

**Then:** Central member balances and branch entries reconcile.

**Verification:** Balanced linked journals; no orphan, duplicate or unauthorized offset. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 6, 11, 13, 15, 16; legal set-off authority.


### Accounting and reconciliation (P8)

#### AC-01 — Duplicate journal posting

**User story:** As Finance / Auditor, I want to handle duplicate journal posting so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Duplicate journal posting.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Duplicate journal posting.

**Then:** Same transaction/event cannot produce second effective posting.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-02 — Debit/credit mismatch

**User story:** As Finance / Auditor, I want to handle debit/credit mismatch so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Debit/credit mismatch.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Debit/credit mismatch.

**Then:** Reject unbalanced journal atomically.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-03 — Business transaction succeeds ledger fails

**User story:** As Finance / Auditor, I want to handle business transaction succeeds ledger fails so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Business transaction succeeds ledger fails.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Business transaction succeeds ledger fails.

**Then:** No falsely final state; recover atomically or reconcile tracked pending event.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-04 — Ledger posted bank transaction fails

**User story:** As Finance / Auditor, I want to handle ledger posted bank transaction fails so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Ledger posted bank transaction fails.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Ledger posted bank transaction fails.

**Then:** Preserve pending liability/compensate on verified failure; reconcile.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-05 — Backdated open period transaction

**User story:** As Finance / Auditor, I want to handle backdated open period transaction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Backdated open period transaction.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Backdated open period transaction.

**Then:** Permit only approved open period; preserve effective/created timestamps.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-06 — Backdated closed period transaction

**User story:** As Finance / Auditor, I want to handle backdated closed period transaction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Backdated closed period transaction.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Backdated closed period transaction.

**Then:** Block direct posting; approved current-period correction only if permitted. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-07 — Transaction reversal

**User story:** As Finance / Auditor, I want to handle transaction reversal so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Transaction reversal.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Transaction reversal.

**Then:** Opposite compensating entries linked to immutable original.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-08 — Interest accrual reversal

**User story:** As Finance / Auditor, I want to handle interest accrual reversal so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Interest accrual reversal.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Interest accrual reversal.

**Then:** Exactly reverse affected accrual and recalculate entitlement.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-09 — Year-end interest accrual

**User story:** As Finance / Auditor, I want to handle year-end interest accrual so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Year-end interest accrual.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Year-end interest accrual.

**Then:** Recognize eligible accrual through cutoff once.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-10 — Financial year rollover

**User story:** As Finance / Auditor, I want to handle financial year rollover so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Financial year rollover.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Financial year rollover.

**Then:** Opening balances equal closing balances; no reset or duplicate accrual.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-11 — TDS correction

**User story:** As Finance / Auditor, I want to handle tDS correction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: TDS correction.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: TDS correction.

**Then:** CA-approved adjustment and payable/remittance reconciliation. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-12 — Bank reconciliation mismatch

**User story:** As Finance / Auditor, I want to handle bank reconciliation mismatch so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Bank reconciliation mismatch.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Bank reconciliation mismatch.

**Then:** Show unmatched difference; no false matched status.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-13 — Cash collection reconciliation mismatch

**User story:** As Finance / Auditor, I want to handle cash collection reconciliation mismatch so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Cash collection reconciliation mismatch.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Cash collection reconciliation mismatch.

**Then:** Identify branch cashier discrepancy; approval and audit trail.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-14 — Rounding residual at closure

**User story:** As Finance / Auditor, I want to handle rounding residual at closure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Rounding residual at closure.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Rounding residual at closure.

**Then:** Approved rounding account or exact adjustment; no unexplained balance.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-15 — Subledger vs general ledger mismatch

**User story:** As Finance / Auditor, I want to handle subledger vs general ledger mismatch so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Subledger vs general ledger mismatch.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Subledger vs general ledger mismatch.

**Then:** Detect and report difference by product/account date.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-16 — Branch accounting mismatch

**User story:** As Finance / Auditor, I want to handle branch accounting mismatch so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Branch accounting mismatch.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Branch accounting mismatch.

**Then:** Identify interbranch difference; no fabricated balancing entry.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-17 — Unclaimed deposit liability reporting

**User story:** As Finance / Auditor, I want to handle unclaimed deposit liability reporting so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Unclaimed deposit liability reporting.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Unclaimed deposit liability reporting.

**Then:** Reconcile aged unpaid liability to underlying contracts. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.

#### AC-18 — Suspense settlement

**User story:** As Finance / Auditor, I want to handle suspense settlement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Isolated tenant with seeded product event and known chart of accounts; finance/admin access. Test data: Use actual transaction ID; compare independent debit/credit totals, opening and closing subledger, bank statement and cutoff; case variation: Suspense settlement.

**When:** Record ledger baseline; perform source event or controlled failure/period/reversal described; inspect journal, trial balance, reconciliation and audit. Case condition: Suspense settlement.

**Then:** Apply authorized matching/resolution with trail; balance reduced exactly.

**Verification:** Debits=credits per event; subledger=GL; immutable original; zero unexplained residual. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Accounting; **Reference:** CA-approved chart of accounts; Rules 20,21 where applicable.


### Policy and governance (P1)

#### PL-01 — New FD product

**User story:** As Policy Maker / Checker / CS / CA, I want to handle new FD product so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: New FD product.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: New FD product.

**Then:** Validate legal range, rate and version; distinct approval required per authority map.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-02 — New RD product

**User story:** As Policy Maker / Checker / CS / CA, I want to handle new RD product so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: New RD product.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: New RD product.

**Then:** Validate cadence, tenure, interest and product rules before activation.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-03 — New loan product

**User story:** As Policy Maker / Checker / CS / CA, I want to handle new loan product so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: New loan product.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: New loan product.

**Then:** Validate permitted collateral, reducing-balance rate and tenure; approve version.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-04 — Deposit interest rate change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle deposit interest rate change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Deposit interest rate change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Deposit interest rate change.

**Then:** New version passes ceiling; existing contracts unchanged absent lawful amendment.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-05 — Loan interest rate change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle loan interest rate change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Loan interest rate change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Loan interest rate change.

**Then:** Validate highest offered deposit rate plus 7.5 points and same loan-class pricing.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-06 — RD late-payment policy change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle rD late-payment policy change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: RD late-payment policy change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: RD late-payment policy change.

**Then:** Role-approved prospective version; past postings unchanged.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-07 — Loan grace period change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle loan grace period change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Loan grace period change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Loan grace period change.

**Then:** Authorized prospective version; no concealment of actual DPD.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-08 — Company LTV limit change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle company LTV limit change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Company LTV limit change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Company LTV limit change.

**Then:** Stricter than or equal to applicable statutory cap; no legal bypass.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-09 — Minimum deposit amount change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle minimum deposit amount change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Minimum deposit amount change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Minimum deposit amount change.

**Then:** Role-approved new version; existing contracts unaffected.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-10 — Statutory premature closure rule change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle statutory premature closure rule change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Statutory premature closure rule change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Statutory premature closure rule change.

**Then:** Only controlled statutory version with legal evidence, effective date and approval; reject bypass. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No financial posting for policy change alone; immutable version/approval audit; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-11 — Statutory loan limit change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle statutory loan limit change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Statutory loan limit change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Statutory loan limit change.

**Then:** Require legal source/evidence; no company-approved breach. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-12 — Audited NOF basis change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle audited NOF basis change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Audited NOF basis change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Audited NOF basis change.

**Then:** CA-verified audited basis, effective date and approval; audit previous value. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-13 — Tax rules change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle tax rules change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Tax rules change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Tax rules change.

**Then:** CA-verified tax year/rates and evidence, versioned; no fabricated rates. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-14 — Future effective policy

**User story:** As Policy Maker / Checker / CS / CA, I want to handle future effective policy so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Future effective policy.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Future effective policy.

**Then:** Do not apply before effective instant; apply correct version at/after.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-15 — Policy on existing accounts

**User story:** As Policy Maker / Checker / CS / CA, I want to handle policy on existing accounts so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Policy on existing accounts.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Policy on existing accounts.

**Then:** Only lawful signed amendment; preserve contractual/history evidence. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-16 — Policy rejected

**User story:** As Policy Maker / Checker / CS / CA, I want to handle policy rejected so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Policy rejected.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Policy rejected.

**Then:** Keep prior active policy; rejected version audit visible.

**Verification:** No financial posting for policy change alone; immutable version/approval audit; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-17 — Policy rollback

**User story:** As Policy Maker / Checker / CS / CA, I want to handle policy rollback so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Policy rollback.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Policy rollback.

**Then:** Create approved new version; no destructive rewrite.

**Verification:** No financial posting for policy change alone; immutable version/approval audit. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-18 — Product discontinued

**User story:** As Policy Maker / Checker / CS / CA, I want to handle product discontinued so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Product discontinued.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Product discontinued.

**Then:** Block new originations; allow authorized servicing.

**Verification:** No financial posting for policy change alone; immutable version/approval audit; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-19 — Maker self-approval

**User story:** As Policy Maker / Checker / CS / CA, I want to handle maker self-approval so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Maker self-approval.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Maker self-approval.

**Then:** Reject even if maker has other roles when separation required.

**Verification:** No financial posting for policy change alone; immutable version/approval audit; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.

#### PL-20 — Unauthorized role change

**User story:** As Policy Maker / Checker / CS / CA, I want to handle unauthorized role change so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Existing approved product/policy revision; separate Maker, Checker, CS/CA review roles. Test data: Create v2 draft with effective date; run v1/v2 boundary; include rejected/self-approval and missing legal evidence; case variation: Unauthorized role change.

**When:** Open policy console; create/change/review item described; submit and approve or reject; compare active version, authorization and old contract. Case condition: Unauthorized role change.

**Then:** Reject UI and API path, audit actor/attempt.

**Verification:** No financial posting for policy change alone; immutable version/approval audit; if denied, compare before/after: no unauthorized posting.. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Relevant Nidhi rule + Board delegation; statutory-only controlled legal version updates.


### Company compliance (P1)

#### CO-01 — Deposit-to-NOF ratio approaches cap

**User story:** As Compliance / CA / CS / Checker, I want to handle deposit-to-NOF ratio approaches cap so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Deposit-to-NOF ratio approaches cap.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Deposit-to-NOF ratio approaches cap.

**Then:** Expose headroom against audited NOF and alert threshold.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-02 — FD causes deposit limit breach

**User story:** As Compliance / CA / CS / Checker, I want to handle fD causes deposit limit breach so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: FD causes deposit limit breach.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: FD causes deposit limit breach.

**Then:** Reject acceptance; at-limit and plus-one tests.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-03 — RD contribution causes deposit limit breach

**User story:** As Compliance / CA / CS / Checker, I want to handle rD contribution causes deposit limit breach so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: RD contribution causes deposit limit breach.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: RD contribution causes deposit limit breach.

**Then:** Reject/hold according to signed lawful handling; never accept prohibited incremental deposit. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-04 — FD renewal causes deposit limit breach

**User story:** As Compliance / CA / CS / Checker, I want to handle fD renewal causes deposit limit breach so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: FD renewal causes deposit limit breach.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: FD renewal causes deposit limit breach.

**Then:** Reject renewal where prohibited; retain matured liability.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-05 — Audited NOF changes

**User story:** As Compliance / CA / CS / Checker, I want to handle audited NOF changes so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Audited NOF changes.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Audited NOF changes.

**Then:** Version signed audited value and recalculate headroom; do not rewrite history.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-06 — Higher loan eligibility tier

**User story:** As Compliance / CA / CS / Checker, I want to handle higher loan eligibility tier so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Higher loan eligibility tier.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Higher loan eligibility tier.

**Then:** Use last audited statement, correct effective version and tier. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-07 — Lower loan eligibility tier

**User story:** As Compliance / CA / CS / Checker, I want to handle lower loan eligibility tier so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Lower loan eligibility tier.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Lower loan eligibility tier.

**Then:** Restrict fresh loans; preserve existing servicing/obligations. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-08 — Fails 3-year continuous profit test

**User story:** As Compliance / CA / CS / Checker, I want to handle fails 3-year continuous profit test so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Fails 3-year continuous profit test.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Fails 3-year continuous profit test.

**Then:** Fresh loan ceiling 50% of applicable statutory amount.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-09 — Highest offered deposit rate changes

**User story:** As Compliance / CA / CS / Checker, I want to handle highest offered deposit rate changes so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Highest offered deposit rate changes.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Highest offered deposit rate changes.

**Then:** Recompute fresh loan rate validation using verified offered rate; retain valid existing contracts subject to legal review. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-10 — New loan rate exceeds ceiling

**User story:** As Compliance / CA / CS / Checker, I want to handle new loan rate exceeds ceiling so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: New loan rate exceeds ceiling.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: New loan rate exceeds ceiling.

**Then:** Reject at ceiling+0.01 percentage point.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-11 — Unencumbered reserve below requirement

**User story:** As Compliance / CA / CS / Checker, I want to handle unencumbered reserve below requirement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Unencumbered reserve below requirement.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Unencumbered reserve below requirement.

**Then:** Use Rule 14 prior-month cutoff; alert/escalate and only allow RD-approved temporary exception when documented. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-12 — Insufficient disbursement liquidity

**User story:** As Compliance / CA / CS / Checker, I want to handle insufficient disbursement liquidity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Insufficient disbursement liquidity.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Insufficient disbursement liquidity.

**Then:** Block or defer funding; no fictitious bank balance.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-13 — Insufficient maturity payout liquidity

**User story:** As Compliance / CA / CS / Checker, I want to handle insufficient maturity payout liquidity so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Insufficient maturity payout liquidity.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Insufficient maturity payout liquidity.

**Then:** Keep liability outstanding, escalate urgent settlement; do not mark paid.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-14 — Nidhi declaration/regulatory eligibility issue

**User story:** As Compliance / CA / CS / Checker, I want to handle nidhi declaration/regulatory eligibility issue so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Nidhi declaration/regulatory eligibility issue.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Nidhi declaration/regulatory eligibility issue.

**Then:** Check applicable incorporation/declaration status and block prohibited new business. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-15 — Branch authorization expires/withdrawn

**User story:** As Compliance / CA / CS / Checker, I want to handle branch authorization expires/withdrawn so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Branch authorization expires/withdrawn.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Branch authorization expires/withdrawn.

**Then:** Block unauthorized origination/collection per legal order; keep lawful service pathway. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-16 — Security lending concentration breached

**User story:** As Compliance / CA / CS / Checker, I want to handle security lending concentration breached so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Security lending concentration breached.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Security lending concentration breached.

**Then:** Apply Rule 15 property portfolio scope/exclusion and board-date basis; reject prohibited sanction. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-17 — Regulatory order restricts new deposits

**User story:** As Compliance / CA / CS / Checker, I want to handle regulatory order restricts new deposits so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Regulatory order restricts new deposits.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Regulatory order restricts new deposits.

**Then:** Block affected new acceptance/renewal; retain existing liability servicing.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-18 — Regulatory order restricts new loans

**User story:** As Compliance / CA / CS / Checker, I want to handle regulatory order restricts new loans so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Regulatory order restricts new loans.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Regulatory order restricts new loans.

**Then:** Block affected new sanctions/disbursements; service existing loans.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-19 — Financial statements overdue

**User story:** As Compliance / CA / CS / Checker, I want to handle financial statements overdue so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Financial statements overdue.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Financial statements overdue.

**Then:** Flag missing audited basis and hold affected approvals where legally required. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.

#### CO-20 — Returns/audit discrepancy

**User story:** As Compliance / CA / CS / Checker, I want to handle returns/audit discrepancy so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Synthetic tenant with audited financial statements, NOF, deposit totals, profit history and legal status. Test data: NOF INR 20 lakh illustration, deposits INR 4 crore cap only if audited basis valid; run at/below/above; independent signed fact set; case variation: Returns/audit discrepancy.

**When:** Open company compliance and product workflow; change approved fixture or controlled status; attempt acceptance/sanction; inspect restriction, headroom and audit. Case condition: Returns/audit discrepancy.

**Then:** Expose NDH/report reconciliation evidence and exception; do not fabricate filing.

**Verification:** No forbidden originations; existing liability retained; reconcile change to audited fact snapshot. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Policy / contract; **Reference:** Rules 5, 6, 9–11, 14–16, 20–21; amendments.


### Technical resilience and security (P9)

#### SYS-01 — Double-click payment submit

**User story:** As QA / Admin / Auditor, I want to handle double-click payment submit so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Double-click payment submit.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Double-click payment submit.

**Then:** Idempotent operation; one receipt and journal.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-02 — Two employees process same FD closure

**User story:** As QA / Admin / Auditor, I want to handle two employees process same FD closure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Two employees process same FD closure.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Two employees process same FD closure.

**Then:** Race test: one settlement, losing request rejected/conflict.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-03 — Concurrent loan approvals exceed exposure

**User story:** As QA / Admin / Auditor, I want to handle concurrent loan approvals exceed exposure so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Concurrent loan approvals exceed exposure.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Concurrent loan approvals exceed exposure.

**Then:** Atomic exposure check under concurrency; no combined breach.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-04 — Two branches accept deposits exceeding NOF

**User story:** As QA / Admin / Auditor, I want to handle two branches accept deposits exceeding NOF so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Two branches accept deposits exceeding NOF.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Two branches accept deposits exceeding NOF.

**Then:** Atomic company capacity reservation/check; no combined breach.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-05 — Duplicate gateway callback

**User story:** As QA / Admin / Auditor, I want to handle duplicate gateway callback so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Duplicate gateway callback.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Duplicate gateway callback.

**Then:** Exactly one business effect and audit duplicate.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-06 — Out-of-order callback

**User story:** As QA / Admin / Auditor, I want to handle out-of-order callback so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Out-of-order callback.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Out-of-order callback.

**Then:** Reject stale transition or reconcile monotonic state; no reversal by stale event.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry; if denied, compare before/after: no unauthorized posting.. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-07 — Network failure during financial transaction

**User story:** As QA / Admin / Auditor, I want to handle network failure during financial transaction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Network failure during financial transaction.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Network failure during financial transaction.

**Then:** Retry safely, inspect canonical state; no duplicate or lost money.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-08 — DB failure during ledger posting

**User story:** As QA / Admin / Auditor, I want to handle dB failure during ledger posting so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: DB failure during ledger posting.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: DB failure during ledger posting.

**Then:** Atomic rollback or observable recoverable pending event; no partial posting.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-09 — Accrual job fails

**User story:** As QA / Admin / Auditor, I want to handle accrual job fails so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Accrual job fails.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Accrual job fails.

**Then:** Record failed job and retry/replay safely; no missing or duplicated accrual.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-10 — Accrual job executes twice

**User story:** As QA / Admin / Auditor, I want to handle accrual job executes twice so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Accrual job executes twice.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Accrual job executes twice.

**Then:** Same period/event accrues once.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-11 — Maturity scheduler fails

**User story:** As QA / Admin / Auditor, I want to handle maturity scheduler fails so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Maturity scheduler fails.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Maturity scheduler fails.

**Then:** Matured obligations remain discoverable; safe retry.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-12 — Maturity scheduler executes twice

**User story:** As QA / Admin / Auditor, I want to handle maturity scheduler executes twice so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Maturity scheduler executes twice.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Maturity scheduler executes twice.

**Then:** One settlement/renewal per event.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-13 — Server restart during disbursement

**User story:** As QA / Admin / Auditor, I want to handle server restart during disbursement so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Server restart during disbursement.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Server restart during disbursement.

**Then:** Recover exactly-once effect; resolve unknown bank state before retry.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-14 — Policy changes during approval

**User story:** As QA / Admin / Auditor, I want to handle policy changes during approval so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Policy changes during approval.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Policy changes during approval.

**Then:** Revalidate effective policy and snapshot version; reject stale approval where necessary.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry; if denied, compare before/after: no unauthorized posting.. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-15 — Stale collateral valuation

**User story:** As QA / Admin / Auditor, I want to handle stale collateral valuation so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Stale collateral valuation.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Stale collateral valuation.

**Then:** Reject or require revaluation based on authorized validity.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry; if denied, compare before/after: no unauthorized posting.. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-16 — Invalid system date/timezone

**User story:** As QA / Admin / Auditor, I want to handle invalid system date/timezone so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Invalid system date/timezone.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Invalid system date/timezone.

**Then:** Use authoritative business date, Asia/Kolkata and correct cutoff; fail safe on inconsistency.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-17 — Month-end overlaps daily processing

**User story:** As QA / Admin / Auditor, I want to handle month-end overlaps daily processing so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Month-end overlaps daily processing.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Month-end overlaps daily processing.

**Then:** Lock/deduplicate periods; no gaps/double accrual.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-18 — FY close overlaps transaction

**User story:** As QA / Admin / Auditor, I want to handle fY close overlaps transaction so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: FY close overlaps transaction.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: FY close overlaps transaction.

**Then:** Respect cutoff/period lock; no unauthorized backdated posting.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-19 — Unauthorized direct API access

**User story:** As QA / Admin / Auditor, I want to handle unauthorized direct API access so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Unauthorized direct API access.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Unauthorized direct API access.

**Then:** Reject forbidden role at backend; no state change.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-20 — Cross-company/tenant access

**User story:** As QA / Admin / Auditor, I want to handle cross-company/tenant access so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Cross-company/tenant access.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Cross-company/tenant access.

**Then:** Reject read/write/list/export of other tenant; no leaked IDs or values.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-21 — Financial record deletion attempt

**User story:** As QA / Admin / Auditor, I want to handle financial record deletion attempt so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Financial record deletion attempt.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Financial record deletion attempt.

**Then:** Reject destructive deletion; only authorized reversal.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-22 — Historical policy version unavailable

**User story:** As QA / Admin / Auditor, I want to handle historical policy version unavailable so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Historical policy version unavailable.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Historical policy version unavailable.

**Then:** Fail closed on calculation/approval; expose missing version.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-23 — Audit trail tampering attempt

**User story:** As QA / Admin / Auditor, I want to handle audit trail tampering attempt so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Audit trail tampering attempt.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Audit trail tampering attempt.

**Then:** Reject unauthorized modification; record security event.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry; if denied, compare before/after: no unauthorized posting.. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-24 — Backup restore/reconciliation

**User story:** As QA / Admin / Auditor, I want to handle backup restore/reconciliation so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Backup restore/reconciliation.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Backup restore/reconciliation.

**Then:** Restore in isolated environment, reconcile counts, balances, sequence and pending events.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Backend/job + related UI evidence; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.

#### SYS-25 — Notification failure after success

**User story:** As QA / Admin / Auditor, I want to handle notification failure after success so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Disposable test tenant; backup/reset; fault injection via supported test harness only. Test data: Two unique actors/sessions and stable request key; controlled failpoint, retry or time fixture; capture before/after balances; case variation: Notification failure after success.

**When:** Execute scenario through UI where available and allowed API/job harness where required; inject fault/concurrent action; retry/restore and compare canonical persisted state. Case condition: Notification failure after success.

**Then:** Transaction remains committed; independent idempotent notification retry.

**Verification:** Invariants: one logical event, no unauthorized data, no partial or unbalanced entry. Hybrid: UI + API/job/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P2; **Authority:** Technical control; **Reference:** Security, idempotency, atomicity, audit, tenant isolation; no production fault injection.


### FD product variants (P3)

#### FD-T01 — Cumulative FD

**User story:** As Product Maker / Checker, I want to handle cumulative FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Cumulative FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Cumulative FD.

**Then:** Interest accumulates per approved basis; maturity payout includes all eligible accrued amounts.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T02 — Monthly payout FD

**User story:** As Product Maker / Checker, I want to handle monthly payout FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Monthly payout FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Monthly payout FD.

**Then:** Monthly interest schedule; no principal repayment until settlement.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T03 — Quarterly payout FD

**User story:** As Product Maker / Checker, I want to handle quarterly payout FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Quarterly payout FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Quarterly payout FD.

**Then:** Quarterly interest schedule; no duplicate payouts.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T04 — Half-yearly payout FD

**User story:** As Product Maker / Checker, I want to handle half-yearly payout FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Half-yearly payout FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Half-yearly payout FD.

**Then:** Half-yearly payout schedule; principal intact.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T05 — Annual payout FD

**User story:** As Product Maker / Checker, I want to handle annual payout FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Annual payout FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Annual payout FD.

**Then:** Annual payout schedule; principal intact.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T06 — Non-cumulative maturity payout

**User story:** As Product Maker / Checker, I want to handle non-cumulative maturity payout so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Non-cumulative maturity payout.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Non-cumulative maturity payout.

**Then:** Approved simple maturity interest basis; no interim payouts.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T07 — Senior citizen FD

**User story:** As Product Maker / Checker, I want to handle senior citizen FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Senior citizen FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Senior citizen FD.

**Then:** Validate eligibility and rate ceiling; no automatic unapproved benefit.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T08 — Special tenure FD

**User story:** As Product Maker / Checker, I want to handle special tenure FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Special tenure FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Special tenure FD.

**Then:** Test within legal term and approved promotional rate.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T09 — Joint FD

**User story:** As Product Maker / Checker, I want to handle joint FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Joint FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Joint FD.

**Then:** Validate joint membership and mandate; survivor handling tested. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T10 — Auto-renewal FD

**User story:** As Product Maker / Checker, I want to handle auto-renewal FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Auto-renewal FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Auto-renewal FD.

**Then:** Require explicit valid renewal mandate and capacity check at maturity.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### FD-T11 — Loan-linked FD

**User story:** As Product Maker / Checker, I want to handle loan-linked FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved FD product setup; fresh eligible synthetic member; signed variant authority. Test data: FD-BASE unless variant changes schedule, mandate or holder; case variation: Loan-linked FD.

**When:** Create product variant using authorized setup; approve; activate test FD and verify lifecycle/interest schedule. Case condition: Loan-linked FD.

**Then:** Create approved lien, enforce restrictions and release lifecycle.

**Verification:** Same FD liability and interest controls; no unapproved variant activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.


### RD product variants (P4)

#### RD-T01 — Standard RD

**User story:** As Product Maker / Checker, I want to handle standard RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved RD product or proposed variant; fresh synthetic member; approved terms. Test data: RD-BASE; vary cadence, mandate, term or linked mortgage; case variation: Standard RD.

**When:** Create and approve variant only when lawful; open RD; verify schedule, funding and servicing. Case condition: Standard RD.

**Then:** Fixed approved periodic contribution and term.

**Verification:** Actual RD receipts only; no unapproved activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### RD-T02 — Flexible RD

**User story:** As Product Maker / Checker, I want to handle flexible RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved RD product or proposed variant; fresh synthetic member; approved terms. Test data: RD-BASE; vary cadence, mandate, term or linked mortgage; case variation: Flexible RD.

**When:** Create and approve variant only when lawful; open RD; verify schedule, funding and servicing. Case condition: Flexible RD.

**Then:** Hold unless CS-approved classification and contract; once approved test variable contribution accounting. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Actual RD receipts only; no unapproved activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 6–8, 11–13; company policy.

#### RD-T03 — Goal-based RD

**User story:** As Product Maker / Checker, I want to handle goal-based RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved RD product or proposed variant; fresh synthetic member; approved terms. Test data: RD-BASE; vary cadence, mandate, term or linked mortgage; case variation: Goal-based RD.

**When:** Create and approve variant only when lawful; open RD; verify schedule, funding and servicing. Case condition: Goal-based RD.

**Then:** Marketing purpose does not alter statutory term or actual contribution treatment.

**Verification:** Actual RD receipts only; no unapproved activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### RD-T04 — Auto-debit RD

**User story:** As Product Maker / Checker, I want to handle auto-debit RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved RD product or proposed variant; fresh synthetic member; approved terms. Test data: RD-BASE; vary cadence, mandate, term or linked mortgage; case variation: Auto-debit RD.

**When:** Create and approve variant only when lawful; open RD; verify schedule, funding and servicing. Case condition: Auto-debit RD.

**Then:** Mandate and schedule verified; failure does not mark paid.

**Verification:** Actual RD receipts only; no unapproved activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### RD-T05 — Senior RD

**User story:** As Product Maker / Checker, I want to handle senior RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved RD product or proposed variant; fresh synthetic member; approved terms. Test data: RD-BASE; vary cadence, mandate, term or linked mortgage; case variation: Senior RD.

**When:** Create and approve variant only when lawful; open RD; verify schedule, funding and servicing. Case condition: Senior RD.

**Then:** Validate eligible segment and statutory ceiling.

**Verification:** Actual RD receipts only; no unapproved activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.

#### RD-T06 — Mortgage-linked RD

**User story:** As Product Maker / Checker, I want to handle mortgage-linked RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved RD product or proposed variant; fresh synthetic member; approved terms. Test data: RD-BASE; vary cadence, mandate, term or linked mortgage; case variation: Mortgage-linked RD.

**When:** Create and approve variant only when lawful; open RD; verify schedule, funding and servicing. Case condition: Mortgage-linked RD.

**Then:** Verify qualifying mortgage and term no greater than loan repayment period. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Actual RD receipts only; no unapproved activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 6–8, 11–13; company policy.

#### RD-T07 — Joint RD

**User story:** As Product Maker / Checker, I want to handle joint RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved RD product or proposed variant; fresh synthetic member; approved terms. Test data: RD-BASE; vary cadence, mandate, term or linked mortgage; case variation: Joint RD.

**When:** Create and approve variant only when lawful; open RD; verify schedule, funding and servicing. Case condition: Joint RD.

**Then:** Validate eligible holders and joint operating mandate. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Actual RD receipts only; no unapproved activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 6–8, 11–13; company policy.

#### RD-T08 — Special tenure RD

**User story:** As Product Maker / Checker, I want to handle special tenure RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved RD product or proposed variant; fresh synthetic member; approved terms. Test data: RD-BASE; vary cadence, mandate, term or linked mortgage; case variation: Special tenure RD.

**When:** Create and approve variant only when lawful; open RD; verify schedule, funding and servicing. Case condition: Special tenure RD.

**Then:** Approved term within legal limits or proper mortgage exception.

**Verification:** Actual RD receipts only; no unapproved activation. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 6–8, 11–13; company policy.


### Loan security variants (P5)

#### LN-T01 — Gold loan

**User story:** As Loan Maker / Valuer / Checker, I want to handle gold loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible member; audited capacity; legally permitted collateral and custody evidence. Test data: LOAN-BASE; vary security-specific valuation and maximum tenure; attempt one failing boundary; case variation: Gold loan.

**When:** Create approved secured class; apply, value, approve, fund if eligible; assert security-specific restrictions. Case condition: Gold loan.

**Then:** Rule 15 tenure and Rule 20 gold/jewellery 80% LTV; signed valuation.

**Verification:** Loan principal only on funding; liens/custody separate. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Statutory; **Reference:** Rules 15, 16, 20.

#### LN-T02 — Silver loan

**User story:** As Loan Maker / Valuer / Checker, I want to handle silver loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible member; audited capacity; legally permitted collateral and custody evidence. Test data: LOAN-BASE; vary security-specific valuation and maximum tenure; attempt one failing boundary; case variation: Silver loan.

**When:** Create approved secured class; apply, value, approve, fund if eligible; assert security-specific restrictions. Case condition: Silver loan.

**Then:** Rule 15 security and 1-year tenure; separately approved silver LTV. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Loan principal only on funding; liens/custody separate. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15, 16, 20.

#### LN-T03 — Mortgage loan

**User story:** As Loan Maker / Valuer / Checker, I want to handle mortgage loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible member; audited capacity; legally permitted collateral and custody evidence. Test data: LOAN-BASE; vary security-specific valuation and maximum tenure; attempt one failing boundary; case variation: Mortgage loan.

**When:** Create approved secured class; apply, value, approve, fund if eligible; assert security-specific restrictions. Case condition: Mortgage loan.

**Then:** Individual property 50% max, seven-year cap, portfolio concentration per Rule 15. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Loan principal only on funding; liens/custody separate. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15, 16, 20.

#### LN-T04 — Loan against FD

**User story:** As Loan Maker / Valuer / Checker, I want to handle loan against FD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible member; audited capacity; legally permitted collateral and custody evidence. Test data: LOAN-BASE; vary security-specific valuation and maximum tenure; attempt one failing boundary; case variation: Loan against FD.

**When:** Create approved secured class; apply, value, approve, fund if eligible; assert security-specific restrictions. Case condition: Loan against FD.

**Then:** Duly discharged pledge/lien and no longer than unexpired FD term; validate other Rule 15(c) wording. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Loan principal only on funding; liens/custody separate. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15, 16, 20.

#### LN-T05 — Loan against NSC

**User story:** As Loan Maker / Valuer / Checker, I want to handle loan against NSC so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible member; audited capacity; legally permitted collateral and custody evidence. Test data: LOAN-BASE; vary security-specific valuation and maximum tenure; attempt one failing boundary; case variation: Loan against NSC.

**When:** Create approved secured class; apply, value, approve, fund if eligible; assert security-specific restrictions. Case condition: Loan against NSC.

**Then:** Eligible discharged pledge and maturity within statutory constraint; approved validity. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Loan principal only on funding; liens/custody separate. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15, 16, 20.

#### LN-T06 — Loan against government security

**User story:** As Loan Maker / Valuer / Checker, I want to handle loan against government security so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible member; audited capacity; legally permitted collateral and custody evidence. Test data: LOAN-BASE; vary security-specific valuation and maximum tenure; attempt one failing boundary; case variation: Loan against government security.

**When:** Create approved secured class; apply, value, approve, fund if eligible; assert security-specific restrictions. Case condition: Loan against government security.

**Then:** Eligible discharged pledge and maturity within statutory constraint. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Loan principal only on funding; liens/custody separate. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15, 16, 20.

#### LN-T07 — Loan against insurance policy

**User story:** As Loan Maker / Valuer / Checker, I want to handle loan against insurance policy so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Eligible member; audited capacity; legally permitted collateral and custody evidence. Test data: LOAN-BASE; vary security-specific valuation and maximum tenure; attempt one failing boundary; case variation: Loan against insurance policy.

**When:** Create approved secured class; apply, value, approve, fund if eligible; assert security-specific restrictions. Case condition: Loan against insurance policy.

**Then:** Valid assignable/pledgeable eligible policy and statutory maturity restriction. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Loan principal only on funding; liens/custody separate. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P0; **Authority:** Legal / CA gate; **Reference:** Rules 15, 16, 20.


### Loan repayment variants (P6)

#### LN-R01 — EMI loan

**User story:** As Loan Maker / Checker, I want to handle eMI loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved secured loan class and signed repayment structure. Test data: LOAN-BASE; compare schedule using decimal calculation and actual reducing balance; case variation: EMI loan.

**When:** Create approved schedule variant; fund; pay at least first and last installment or simulate clock; compare totals and payoff. Case condition: EMI loan.

**Then:** Independent reducing-balance amortization; principal totals loan principal.

**Verification:** Principal sum=disbursement; eligible interest on actual outstanding. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15,16; approved contract.

#### LN-R02 — Equal principal

**User story:** As Loan Maker / Checker, I want to handle equal principal so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved secured loan class and signed repayment structure. Test data: LOAN-BASE; compare schedule using decimal calculation and actual reducing balance; case variation: Equal principal.

**When:** Create approved schedule variant; fund; pay at least first and last installment or simulate clock; compare totals and payoff. Case condition: Equal principal.

**Then:** Principal evenly scheduled with declining eligible interest; final residual rounded.

**Verification:** Principal sum=disbursement; eligible interest on actual outstanding. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Policy / contract; **Reference:** Rules 15,16; approved contract.

#### LN-R03 — Bullet repayment

**User story:** As Loan Maker / Checker, I want to handle bullet repayment so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved secured loan class and signed repayment structure. Test data: LOAN-BASE; compare schedule using decimal calculation and actual reducing balance; case variation: Bullet repayment.

**When:** Create approved schedule variant; fund; pay at least first and last installment or simulate clock; compare totals and payoff. Case condition: Bullet repayment.

**Then:** Eligible approved term; principal due at maturity, reducing-balance interest on actual outstanding. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Principal sum=disbursement; eligible interest on actual outstanding. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; approved contract.

#### LN-R04 — Interest-only periodic

**User story:** As Loan Maker / Checker, I want to handle interest-only periodic so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved secured loan class and signed repayment structure. Test data: LOAN-BASE; compare schedule using decimal calculation and actual reducing balance; case variation: Interest-only periodic.

**When:** Create approved schedule variant; fund; pay at least first and last installment or simulate clock; compare totals and payoff. Case condition: Interest-only periodic.

**Then:** Interest due per schedule with principal intact till final due date. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Principal sum=disbursement; eligible interest on actual outstanding. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; approved contract.

#### LN-R05 — Balloon loan

**User story:** As Loan Maker / Checker, I want to handle balloon loan so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved secured loan class and signed repayment structure. Test data: LOAN-BASE; compare schedule using decimal calculation and actual reducing balance; case variation: Balloon loan.

**When:** Create approved schedule variant; fund; pay at least first and last installment or simulate clock; compare totals and payoff. Case condition: Balloon loan.

**Then:** Approved schedule with larger final principal; no negative/omitted balance. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Principal sum=disbursement; eligible interest on actual outstanding. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; approved contract.

#### LN-R06 — Custom repayment schedule

**User story:** As Loan Maker / Checker, I want to handle custom repayment schedule so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved secured loan class and signed repayment structure. Test data: LOAN-BASE; compare schedule using decimal calculation and actual reducing balance; case variation: Custom repayment schedule.

**When:** Create approved schedule variant; fund; pay at least first and last installment or simulate clock; compare totals and payoff. Case condition: Custom repayment schedule.

**Then:** Hold unless approved contract; sum principal and verify reducing balance per period. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Principal sum=disbursement; eligible interest on actual outstanding. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; approved contract.

#### LN-R07 — Mortgage-linked RD

**User story:** As Loan Maker / Checker, I want to handle mortgage-linked RD so that the account, member entitlement and control outcome are correct and auditable.

**Given:** Approved secured loan class and signed repayment structure. Test data: LOAN-BASE; compare schedule using decimal calculation and actual reducing balance; case variation: Mortgage-linked RD.

**When:** Create approved schedule variant; fund; pay at least first and last installment or simulate clock; compare totals and payoff. Case condition: Mortgage-linked RD.

**Then:** Separate loan receivable and RD liability with authorized linked settlement. If signed decision/fixture is unavailable, block the disputed operation or mark QA case BLOCKED; do not infer permission.

**Verification:** Principal sum=disbursement; eligible interest on actual outstanding. UI + backend/ledger; screenshot per UI step and corresponding snapshot, actual result and backend/ledger evidence. **Priority:** P1; **Authority:** Legal / CA gate; **Reference:** Rules 15,16; approved contract.

## Definition of done

Every required scenario and parameter subcase has an actual result, evidence path and final disposition. PASS requires UI/API, business oracle, ledger/state and authorization assertions as applicable. FAIL has a reproducible defect. BLOCKED identifies missing capability, oracle or environment. NOT APPLICABLE requires documented owner sign-off; unimplemented functionality is not N/A. Release only with no P0 critical defects, no unapproved legal gates and explicitly accepted residual risk. All test data and artifacts remain isolated and redacted.
