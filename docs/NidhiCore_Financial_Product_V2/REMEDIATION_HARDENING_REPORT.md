# NidhiCore V2 Remediation Hardening Report

- **Branch:** `feature/nidhi-financial-v2-hardening`
- **Source baseline:** `feature/nidhi-financial-product-v2-foundation` @ `9b6d1bad35ddbd9898d996aafa42983517ed77a1`
- **Release posture:** **NO-GO (Production execution stays OFF)** pending external provider certification (`BLOCKED_EXTERNAL`) and written Finance/Compliance policy sign-offs (`BLOCKED_POLICY`).
- **Checkout isolation:** Original workspace `v:\pers\Freelance\zolo-nidhi` (`main` @ `3f32bc14`, 17 uncommitted files) and `nidhi-v2-wt` were left untouched and unstashed. The 3 uncommitted local-dev proxy changes (`lib/nidhi/edition.ts`, `next.config.ts`, `proxy.ts`) were excluded from this hardening branch.

## Work Package Status

| WP | Priority | Status | Commit | Summary |
|---|---|---|---|---|
| WP0 | Foundation | **DONE** (local unit/gate/i18n/prisma/calc); DB/browser suites pending | baseline `9b6d1bad` | Isolated worktree, `npm ci`, `prisma generate`, `prisma validate`, baseline verified. |
| WP1 | P0 | **PARTIAL (`BLOCKED_EXTERNAL` for live adapter & certification)** | `926bd019` | Hardened request fingerprint + full replay conflict check, P2002 race handling, separate `ingestVerifiedBankStatementLine` interface, webhook payload size cap (64 KB), strict Zod schema, same-ID different-digest `CONFLICT_HELD`, illegal transition holds, secret/PII redaction, fail-closed readiness (`openCriticalDefects`, `provider_capabilities_certified`, `exact_build_accepted`, `external_capabilities_verified`), fixed unconditional `blockingReason` strings, updated `phase5Setup.ts`. Production adapter remains fail-closed (`NIDHI_PROD_ADAPTER_UNAVAILABLE:*`). |
| WP2 | P1 | **DONE** | `b8971f58` | Added pure shared `inspectOrdinaryClosureCoverage` (`lib/nidhi/deposits/closureCoverage.ts`), re-exported from `closureEvidence.ts`. Enforced full coverage of eligible premature months `[noInterestBeforeMonths, maxPermittedTenure - 1]` (excluding maturity) and reviewed clause resolution in `v2Publication.ts`, `terms.ts`, `phase3Calculators.ts`, and diagnostic preview in `schemePreview.ts` while preserving custom chart boundary separation and draft-only illustration. |
| WP3 | P1 | **DONE (reporting)** / **cure policy `BLOCKED_POLICY`** | `0bdb35ab` | Added pure shared `buildLoanAsOfAgingView` (`lib/nidhi/loanV2Servicing.ts`). Fixed `customerLending.ts` so non-restructured `LOAN_V2` uses derived `economy.daysPastDue` (not stale `loan.npaDaysOverdue`) and pre-funding/pre-start returns `0`. Separated additive `asOfSummary` and `currentSnapshot` fields. Updated `customerReports.ts` `NPA_AND_PROVISIONING` to run in `RepeatableRead` and derive `LOAN_V2` as-of principal/DPD with explicit `classificationBasis`. Preserved inherited DPD hold (`curePolicyHold: true`) until Finance/Compliance approves written cure rules. |
| WP4 | P2 | **DONE (runner + unit tests)** / **populated backup rehearsal pending** | `256251bd` | Added `scripts/upgrade-nidhi-db.ts` (`--mode=dry-run` default zero writes; `--mode=apply --confirm-backup=<ref>` guarded by loopback sandbox allowlist, MySQL advisory lock, `_nidhi_schema_migrations` append-only checksum manifest, destructive DDL detection, partial-failure stop, post-DDL trigger verification, and Prisma diff/validate). Kept fresh `provision-nidhi-sandbox.ts` unchanged. |
| WP5 | P2 | **DONE (code + 10k replay proof)** / **DB load benchmark pending** | `0c5e6a88` | Bounded `accrualBatch.ts` detail arrays (`DEFAULT_ACCRUAL_BATCH_MAX_DETAILS = 500`) with exact incremental Decimal counts/totals, `runId`, `detailsTruncated`, `omittedDetailCount`, `nextCursor`, and `hasMore` (backward-compatible for small portfolios). Replaced hard `receiptLimit = 2048` in `loanV2Servicing.ts` with deterministic keyset-paged loader (`(sequence, id)`) + shared `simulateNidhiLoanServicingFromEvents` reducer while keeping HTTP preview schema DoS-bounded at 2,049. Verified 2,047 / 2,048 / 2,049 / 10,000 receipts with exact paise conservation in 1.09s total. |
| WP6 | P2 | **IMPLEMENTATION_HOLD (`BLOCKED_POLICY`)** | — | Confirmed `lendingConditionalPreview.ts` remains strictly `quoteOnly: true, liveExecutionAllowed: false`; `loanV2Contract.ts` does not accept `ACTUAL_365_EMI`, `INTEREST_ONLY`, `BULLET`, or `PART_PAYMENT` executable terms. Requires written Product/Finance/Compliance approval before integration. |
| WP7 | P2 | **BLOCKED_POLICY / BLOCKED_EXTERNAL** | — | Exceptional payout returns, disputed/minor/heir/unclaimed claims, legacy tax reallocation, loan returns outside same-day latest receipt, overdue charges/capitalization/collateral disposal remain governed by existing holds and Maker–Checker checks pending written per-case decision matrix. |

## Verification Summary (Current Branch)

- `npm run test:nidhi-gates`: **228/228 passed** (0 failed)
- `npm run test:calc-run`: **185/185 passed** (0 failed)
- `npm run i18n:check`: **passed** (web 6219–6362 keys & mobile 1703 blocks across `en, ta, hi, te, kn, ml`)
- `tests/nidhiLoanAgingAsOf.test.ts`: **4/4 passed**
- `tests/nidhiDbUpgrade.test.ts`: **3/3 passed**
- `tests/nidhiBoundedBatchAndReceiptReplay.test.ts`: **1/1 passed** (2,047 / 2,048 / 2,049 / 10,000 receipts in 1,090.2ms)
- `npx prisma validate`: **passed** (`The schema at prisma\schema.prisma is valid`)
- `npx tsc --noEmit` (6 GB heap): **passed** (exit 0; caught and fixed `customerReports.ts:494` `string | number | null`)
- `npx eslint` (all 17 modified TS files): **passed** (0 errors, 0 warnings)
- `npm run test:ci`: **passed** (exit 0 across all suites including `test:security`, `test:money-core`, `test:routing-core`, `test:calc-run`, and `test:nidhi-gates`)

## Still Blocked / External Dependencies Required

1. **WP1 (P0 Payment/Bank Provider — `BLOCKED_EXTERNAL`):** Provider name(s), API versions, sandbox docs/URLs, merchant & house-bank account mapping per branch, secret-store refs, webhook signing/rotation spec, settlement/statement schema, test beneficiary & failure/delay/return fixtures, required vs excluded custody/notification/evidence capabilities, and named Finance/provider reviewer.
2. **WP3 (P1 Cure Policy — `BLOCKED_POLICY`):** Written Finance/Compliance rule for inherited arrears after reschedule/restructure, carried interest, DPD/NPA cure date, and approval/evidence.
3. **WP4 (P2 Populated Backup Rehearsal):** Authorized anonymized populated backup to rehearse `--mode=dry-run` / `--mode=apply` and record before/after row digests, balances, and restore timing.
4. **WP6 (P2 Conditional Lending LN-09/10/19 — `IMPLEMENTATION_HOLD`):** Approved day-count, stub, rounding, collateral/LTV, interim interest, capitalization, recast consent, and borrower disclosure rules.
5. **WP7 (P2 Exceptional Workflows — `BLOCKED_POLICY` / `BLOCKED_EXTERNAL`):** Per-case authority matrix, tax/TDS treatment, beneficiary succession evidence, late/cross-cutover loan returns, and recovery/disposal policy.

## Normative Rules Cited

- `SCOPE-1`, `SCOPE-3`: Scoped `getVirtualPaymentIntent` and all queries/reads strictly by `(tenantId, appType, branchId)`.
- `STABLE-8`: All calculations, coverage checks, aging, and totals remain server-side in Decimal.
- `STRUCT-3`: Single shared helpers (`inspectOrdinaryClosureCoverage`, `buildLoanAsOfAgingView`, `runLoanServicingReducer`) reused across callers instead of duplicate logic.
- `MONEY-10`: Exact paise Decimal arithmetic and six-decimal rate precision retained; custom vs ordinary closure conventions kept strictly separate.
- `DOC-1`: Hardening report added in the same branch; existing V1/V2 frozen contracts and hashes remain byte-compatible.
