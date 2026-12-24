# FD, RD and lending V2 — implementation progress

Date: 2026-12-24. Starting point: `5a67ef4` (isolated foundation), based on main `3f32bc149993811661fc2915b8a1f11c7db717c1`.

This increment composes the existing Nidhi sandbox governance, product versions and accounting paths. It is **not** a completed Phase 2–7 release or production certification. Do not deploy this branch to production, activate financial execution, or treat a preview as an authorized financial quote.

## What is in the branch

| Area | Delivered in this increment | Outstanding release condition |
| --- | --- | --- |
| Backward compatibility | Unchanged legacy deposit parser/serializer, calculation/hash domain and existing quarterly scheme behavior; explicit `DEPOSIT_V2` versioned terms. Nullable additive JSON columns for lending terms and company closure proposals; no V1 rewrites. | Migrated MySQL data and rollback/replay compatibility; hosted CI and snapshot reconciliation. |
| Company policy | Raw client FD/RD closure chart can be saved/submitted/returned in a separate versioned proposal field. No default conversion of “Monthly Interest” into a monthly or annual rate. V2 deposit drafts can retain over-limit proposals; publication separately checks approved effective rate source, exact closure/tax/disclosure revisions and distinct Maker/Checker. | Reusable company proposal selection and live scheme revision binding; complete policy/legal crosswalk, professional review, authorized exception workflow and evidence of closure/tax/disclosure equality across every settlement path. |
| FD | Explicit none/monthly/quarterly/half-yearly/yearly/custom compounding, half-yearly payout, actual/365 and rounding; quote, accrual/correction, payout backing, maturity and accounting handoff integrated with version dispatch. | End-to-end journal, receipts, bank callbacks, idempotency, tax and reversal reconciliation in a migrated sandbox; authorized closure/deceased and renewal paths verified. |
| RD | Monthly/daily installment schedule, actual effective receipts, late/reversed receipt recalculation, versioned maturity; cumulative interest only. | Full collection lifecycle for daily schedules and missed/partial/late/advance/returned installments, grace, penalties, correction, maturity/closure and accounting under DB concurrency. |
| Lending | Versioned draft regular reducing balance EMI/equal principal, frequency, rounding, allocation order, exact six-place rate, scheme-based server preview, company/statutory comparison. | Canonical binding at sanction and disbursement; repayment schedule and servicing, irregular periods, flat/bullet where approved, partial/prepayment/foreclosure, penalties, delinquency/NPA, collateral/ledger/tax, payment reversals and allocation. V2 Checker approval intentionally denied until this is implemented and verified. |
| UI | Localized FD/RD Maker scheme editor, proposal chart, frequency fields, server-calculated illustrative quote; company closure proposal editor; lending V2 scheme creation and saved-scheme preview. | Browser interaction and responsiveness, accessible review diff, policy revision picker and evidence-driven readiness, full localized QA. |
| Release | New gate cases and DB test assertions, additive migration validated at the schema level. | Run all DB/browser and acceptance register scenarios; reconcile economic outcomes; review legal applicability, security and approval evidence, pass deployment gates and produce signed release evidence. |

## Client chart (proposal, not statutory)

The Maker may store the exact source label `Monthly Interest` and rate `10.25`, and original four labelled rows `1 to 3 Months: 2.55`, `3 to 6 Months: 5.10`, `6 to 9 Months: 7.65`, `9 to 12 Months: 8.25`. The meanings of the percentage and the overlapping labelled endpoints are not assumed. Source values are kept as strings, untouched by the legal comparator; boundary/rate interpretation can be explicitly provided. The hypothetical scheme preview uses confirmed nominal annual final rates, actual/365 and lower-inclusive/upper-exclusive calendar boundaries, never as an authorized payout. Company proposal simulation preserves the raw chart and returns a review-required outcome, no net payable. Existing V1 closure behavior is unchanged. Proposed configuration may differ from the legal floor, but Checker approval and live financial execution are distinct, and mandatory statutory requirements cannot be bypassed merely through a tenant preference.

## Intentional limitations

- Compound plus periodic payouts, RD periodic payouts and unsupported bases are rejected for V2, not silently downgraded. Frequency changes do not modify existing accounts. Periodic payouts require exact backing accruals and matching approved withholding revision; unsettled earlier payouts hold maturity. No new production-execution flag has been enabled.
- New ordinary premature closure/deceased settlement is held for review; the illustrative client chart never authorizes closure execution. V2 loan approval is held for servicing verification; an illustrative schedule does not establish lending entitlement, loan sanction or recovery policy.
- Economic methods not covered by the new engines are not implemented by this increment. There is no claim that the entire developer prompt or all 136 scenarios have passed.

## Verification and handover

- `test:nidhi-gates`: 217/217 passed including the 21 foundation and 16 integration cases. The latter exercise persisted terms, frequency parity, actual RD receipts, half-year payout, strict version dispatch, limit/closure draft distinction, scoped evidence and lending proposal/preview validation.
- `test:calc-run`: 185/185 passed. The existing V1 golden hashes and financial outputs remain covered.
- TypeScript no-emit and Prisma generate/validate passed. Prisma validation uses a syntactically valid synthetic connection string; it is not a database migration test.
- `tests/e2e-business/nidhiPhase3LifecycleDb.test.ts` and `nidhiPhase4LifecycleDb.test.ts`: additional assertions for raw FD/RD closure proposals and V2 lending draft/preview/approval hold. Not run here: no provisioned MySQL test instance. Playwright and hosted CI not run here. No real financial transactions, production database changes or legal certification.
- Before migration in a real test environment, take a snapshot and run existing migration deployment and full Nidhi DB/browser suites against isolated MySQL. Confirm V1 data/terms/hash unchanged, verify both new JSON columns start NULL for legacy rows, and verify migration roll-forward and rollback strategy. Authorize no new financial flow until independent sign-off.
