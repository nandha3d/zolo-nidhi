# Shareholder and corporate actions integration review

Review date: 24 December 2026. Base: `integration/nidhi-v4-customer-product` (`ea62f2beef93819737566e751a0e22b1a9d05ca4`). Original PR #38 head: `551fd6966be19a5dea617d88329028dd4fbfc314`.

Reviewed all six specifications in `NidhiCore_Shareholder_Corporate_Actions_Developer_Pack.zip`, the accompanying local evidence logs, the feature diff against the integration base, migrated test results, and the implementation's relevant services, schema, customer APIs, UI and portal. The developer pack's original audit is pinned to `cef1b23c`; the integration base advanced. The Markdown specifications are available in the local ZIP; the extracted folder currently contains evidence logs only. This review assesses software against the supplied requirements. It does not certify statutory interpretation or professional evidence.

## Decision

Partial implementation. Core safeguards and a review-only corporate action catalogue exist. The complete pack's P0/P1 acceptance and operational evidence requirements are not satisfied. All conditional corporate action execution remains disabled. `NIDHI_PRODUCTION_FINANCIAL_EXECUTION=false` remains mandatory. Technical integration and production readiness are distinct gates.

## Finding and story coverage

Status: **Partial** means implementation exists with gaps or insufficient execution evidence. **Review-only** is intended default-deny behavior pending external authority. **Blocked** means new execution is intentionally held. **Missing** means the specified capability was not identified in the reviewed feature changes. Existing base functionality is included where relevant.

| Findings / stories | Assessment | Source evidence and gap |
|---|---|---|
| SH-01 / CA-01 | Partial | `membership/members.ts`, onboarding and share register projections. No authoritative legal folio separate from branch membership or reviewed legacy identity consolidation. |
| SH-02 / CA-03 | Partial | `members.ts`, `shareClaimsRules.ts` and WP29 minimum checks. Alternate denomination and signed statutory-versus-company interpretation remain unverified. |
| SH-03, SH-14 / CA-03 | Partial | `membership/shares.ts` existing purchase, matched funding, allotment, pending refund and reversal safeguards; earlier migrated WP17 passes. Full CA acceptance traceability pending. |
| SH-04 / CA-02 | Partial | Effective-dated approved capital ceiling and funded commitments are checked in `shares.ts`; no authoritative MoA filing/capital revision register or complete cross-branch headroom race and migration evidence. |
| SH-05 / CA-06 | Partial | `shareLifecycle.ts` and `shareClaimsRules.ts` prevent missing/overlapping active certificate slices and retain lineage; delivery date and evidence checks. No complete signed-artifact reprint/dispatch UAT. |
| SH-06 / CA-04 | Partial | Quote and execution apply scoped member locks, checks and certificate changes. Missing structured stamped instrument, legal effective date and independent CS exception workflow. |
| SH-07, SH-08 / CA-04 | Partial | `shareRestrictions.ts` records and evaluates per-obligation baselines. Review fix moves FD/RD capture to activation and holds earlier/backdated evidence. Historical reconstruct/backfill, independently reviewed transfer effective date and split transformation remain outstanding. |
| SH-09, SH-32 / CA-11 | Partial | `prohibitedActivities.ts`, lending allowlist and corporate action execution guard reject prohibited classes. Exhaustive legacy/import/repledge/public solicitation negative tests are absent. |
| SH-10 / CA-26 | Review-only | Capability catalogue labels external encumbrance as conditional; dedicated evidence registry and lawful discharge workflow are pending. |
| SH-11 / CA-05 | Partial | Joint equity holder model, maker/checker approval and first-name lending guard. Full folio parties, legal evidence and migrated joint-holder scenario coverage pending. |
| SH-12 / CA-10 | Partial | Scoped nomination/transmission and replay digest. Legacy claim, disputed heir, non-member/minor successor and verified legal proof handling remain incomplete. |
| SH-13 / CA-09 | Blocked | New cessation purchases fail closed rather than reversing historical allotments; member exit checks obligations and population. Approved current-period accounting, transferred-in lot handling and settlement require separate legal/CA scope. |
| SH-15 / CA-07 | Partial | `dividendFiscalFacts.ts` and shares API derive CA-certified profit, face value and FY ceiling; cumulative rates/gross and date checks. Cross-branch declaration execution is held, record-date transfer timing is imperfect and signed corporate resolution/cap methodology requires review. |
| SH-16 / CA-08 | Partial / blocked | `dividendPayouts.ts` preserves historical servicing and holds new batches without equity tax policy. Full recipient tax, zero-net and chargeback handling and cross-branch reconciled execution remain pending. |
| SH-17 / CA-16 | Partial | Dividend workbench exposes candidate aging milestones. No complete evidence-backed unpaid account/member credit/IEPF workflow or virtual-time journey. |
| SH-18 / CA-17 | Review-only | Pure bonus allocation/reserve preview and default-deny execution. No approved reserve capability, noncash posting or execution. |
| SH-19 / CA-18 | Review-only | Subdivision preview keeps total nominal value and checks floor. No title/certificate/obligation transformation execution. |
| SH-20 / CA-19 | Review-only | Consolidation preview flags fractions and Tribunal/voting review. No executable approved method. |
| SH-21 / CA-21, SH-22 / CA-22 | Review-only | Capability entries present; no member offer/selected placement lifecycle. Await CS-approved route. |
| SH-23 / CA-23, SH-24 / CA-24 | Review-only | General buyback and reduction catalogue entries held. No approved executable workflow. |
| SH-25 / CA-20 | Partial / review-only | Existing capital ceiling approval plus authorized capital change preview. Amended MoA, filing and legal publication workflow pending. |
| SH-26 / CA-25 | Review-only | Optional demat catalogue entry held; no DP/RTA reconciliation. |
| SH-27 / CA-12 | Partial | `corporateGovernance.ts` meeting drafts, quorum check, minutes evidence and candidate poll cap. Full agenda, notices, proxies, vote record and professionally certified resolution workflow absent. |
| SH-28 / CA-14 | Partial | `customerReports.ts` movement distinction and reversal handling, share/member projections. Full statutory MGT-1 as-of register, capital GL reconciliation and snapshot digests pending. |
| SH-29 / CA-10, CA-26 | Partial | Existing nominee revisions and proof. Beneficial interest/court hold/inspection and rectification registry pending. |
| SH-30 / CA-13 | Partial | Filing obligation model and evidence workflow. Source-specific verified CS applicability, due-date authority, source scope linkage and independent statutory acknowledgement review are incomplete. |
| SH-31 / CA-15 | Partial | Own member share view and service request command in `memberPortal.ts` / member API; independent authenticated member certificate download and cross-member browser/HTTP proof pending. |
| SH-33 / CA-27, CA-28 | Partial | Existing sandbox isolation, additive migration and deny-by-default execution. No new shareholder-specific scenario catalog/fault playback, historical backfill/reconciliation or backup/restore proof. |

## UX coverage

| UX requirements | Assessment |
|---|---|
| UX-01–04 | Partial. Existing shares workbench, capital facts, member detail and application workflow; missing authoritative shareholder folio and full reconciled company KPIs. |
| UX-05–08 | Partial. Transfer quote, certificate fields and exit/claim review exist. Structured transfer instrument, certificate dispatch/replacement, dispute and current-period cessation settlement UI still incomplete. |
| UX-09–10 | Partial. Server dividend facts, declaration and aging/reconciliation view; complete tax, per-entitlement payout and unclaimed workbench pending. |
| UX-11–12 | Review-only. Catalogue includes disabled/conditional/prohibited actions; preview and draft exist for bonus, split, consolidation and capital alteration. Approved action revision, execution and reconciliation wizard pending. |
| UX-13–14 | Partial. Meeting and filing tables and create dialogs; missing full governance detail, evidence/approval/edit actions, register audit and due calendar. Some raw internal labels/IDs remain. |
| UX-15–16 | Partial. Existing ledger and member-owned shares projection; full capital reconciliation and private certificate/notice journeys pending. |
| UX-17–18 | Partial / missing. WP29 rule review reused; dedicated legacy discrepancy reconciliation and correction workspace absent. |

## Acceptance evidence

`tests/nidhiShareholderSafety.test.ts` covers focused cap, effective-capital, profit, per-obligation capacity, joint holder, collateral, poll, preview, delivery-date and portal denial checks. These are unit/static tests where appropriate; their assertions do not establish the full browser and persisted-state acceptance requirements of T01–T92. The earlier PR head passed migrated WP15–WP23, membership browser and hosted image checks, while both play-checks jobs failed the WP28 browser suite. The local accompanying evidence includes failed/aborted migrated and shareholder browser runs. Do not treat those logs as passing evidence.

| Planned tests | Evidence coverage / remaining acceptance |
|---|---|
| T01–T13 | Existing onboarding, WP17 and capital selection/commitment checks cover portions. Authoritative folio, identity/denomination and concurrency matrix remain unverified. |
| T14–T24 | Unit capacity and joint-holder denial checks plus activation/replay regression added. Migrated multi-obligation transfer, instrument and concurrent transfer acceptance remain pending. |
| T25–T28 | Certificate slice and calendar cases in unit guards. Exact signed artifact and complete dispatch browser/migrated test matrix pending. |
| T29–T38 | Focused certified profit, cumulative cap, malicious cap, and missing-facts checks. Full multi-branch/concurrent FY, stale digest and legal effective-date acceptance pending. |
| T39–T49 | Existing migrated payout/member-exit regression and default holds. Approved tax, zero-net, multi-branch, chargeback and lawful cessation execution require further evidence. |
| T50–T54 | Transmission, replay and prohibited collateral safeguards present with limited tests. End-to-end claim, import/legacy and prohibition path matrix not executed as specified. |
| T55–T65 | Poll cap unit test, own-portal denial/static test, partial governance and aging projections. Meeting, filing, legal register, portal and IEPF acceptance not established. |
| T66–T82 | Unit previews and explicit disabled/prohibited execution checks only. Positive execution cases are blocked pending separately approved capabilities and evidence. |
| T83–T92 | Existing sandbox gates and migration replay, WP28 multi-locale checks and other WP/CI suites provide partial coverage. Complete restore, legacy backfill, fault injection, accessibility and 10k-folio load run not established. |

No complete T01–T92 PASS claim is made. G1/G2 acceptance remains incomplete and G3/G4 conditional execution remains disabled. External dependencies are authentic Gazette/source archives, entity-specific MoA/AoA and status, CS/CA/legal review, signed authority and posting/tax policies, owner authorization, reconciliation, and live credentials. Production gate G6 remains NO-GO.
