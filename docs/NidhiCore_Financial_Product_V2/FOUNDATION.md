# FD, RD and Lending V2 — Foundation milestone

Baseline: main `3f32bc149993811661fc2915b8a1f11c7db717c1`. This is the first repository implementation of the FD/RD/lending developer prompt dated 2026-12-24. The milestone is isolated from existing transaction paths: no scheme publication, financial execution, or new persisted contract format is enabled by this change.

## Delivered

| Workstream | Implementation |
| --- | --- |
| V1 compatibility | `calculationVersion.ts` parses the old terms as before and exposes read-only simple/compound frequency metadata. Five golden cases lock down exact pre-change V1 hashes and interest totals, including legacy quarterly compound periodic payout. No migration or reserialization of V1 contracts. |
| FD | `calculationV2.ts`: independent method, actual/365 and compounding frequency; none, monthly, quarterly, half-yearly, yearly and explicit integer-month custom; maturity cumulative and simple periodic payouts including half-yearly. Strict schema, calendar, decimal rates, trace, separate projection hash domain. |
| RD | Same pure engine, monthly or daily scheduled contributions and actual effective value-dated contribution positions. No earnings before funded date; late, missing, partial or removed receipts affect interest. Callers must supply authoritative net-effective receipt facts in future integrations. |
| Closure proposals | `closureChartDraft.ts`: exact raw labels/rates retained, pending unit/slab/boundary choices, gap/overlap diagnostics, synthetic simple actual/365 final annual-rate evaluation. Always `liveExecutionAllowed: false`; no legal conclusion or net payout is inferred. |
| Lending | `lendingCalculationV2.ts`: pure regular equal-month reducing-balance equal-principal and EMI schedules, monthly/quarterly/half-yearly/annual frequencies, six-decimal nominal annual rate inputs, money rounding, original calendar anchor and final principal residual reconciliation. |

## Explicit decisions and limits

- V2 deposit compound plus periodic payout and RD periodic payouts are rejected until approved economic semantics are implemented. The existing V1 periodic behavior is retained for historical reproducibility, not recommended for new terms.
- Completed non-final compounding rests capitalize rounded accrued interest. The final stub pays accrued interest without another rest. Simple interest periodic designations are rounded cumulatively; already designated interest never enters the principal base. A designation is not proof of payment. The scheduled maturity gross assumes earlier designated payouts settle; actual payable requires receipt, reversal, recovery, tax and ledger facts.
- The V2 basis is only ACTUAL_365 at this stage; existing V1 SIMPLE_EQUAL_MONTHS remains unchanged. Holiday shifting changes the illustrative maturity payment date, not the contract interest cutoff. Calendar and amount/tenure input bounds are technical preview bounds, not statutory eligibility decisions.
- Lending V2 covers regular schedules only, not irregular stubs, flat, bullet/interest-only, delinquency, repayment allocation, variable rates, or foreclosure. It is not the application's authorized loan pricing or ledger service.
- The client's “Monthly Interest” 10.25% and 1–3 / 3–6 / 6–9 / 9–12 month slab values 2.55%, 5.10%, 7.65%, 8.25% are retained as test inputs, not installed as a default or labeled statutory. Unit, meaning and boundaries require confirmation. The simulated interpretation is annual rates and lower-inclusive/upper-exclusive calendar-date slabs; it is a hypothesis only. Dates not covered require review. The existing legacy custom closure implementation is untouched.

## Next implementation increments (not delivered)

1. Define versioned draft/revision storage and canonical company/tenant-scoped scheme terms; prove V1/V2 read and rollback compatibility with migration, snapshots and approval-intent tests. V2 must be explicit opt-in; preserve the original old hashes and contractual behavior.
2. Integrate the existing effective-date statutory source governance, applicable legal floor, maker/checker and readiness services with an independent configurable company policy layer. Draft authoring must retain client proposals even where differences exist; live authority must fail closed for mandatory legal conflicts or unverified facts. Implement statutory vs proposed vs authorized closure results with documented decision evidence, no silent clamping. Existing law and authority classification must be reviewed against current primary sources before publication.
3. Wire an authoritative server quote service, V2 calculation dispatch and exact approved policy/scheme reference binding into FD/RD application lifecycle, actual receipt/reversal accrual, corrections, payout, settlement, maturity, closure and disclosure. Ensure a quote cannot serve as financial execution authorization and that replay/idempotency and journal reconciliation remain intact.
4. Implement maker/checker FD/RD and lending editors, field compatibility, accessible localized previews, closure tier edit/diagnostics, diff view and approval blockers. No live UI is added in this milestone.
5. Implement scoped canonical lending scheme resolver on the server; extend authorized loan economic methods, disbursement, servicing, settlement and allocation policies only after existing evidence is frozen and parity determined.
6. Validate MySQL migrations, tenant and role boundaries, full database/browser E2E, sandbox reconciliation, regulatory decision evidence and deployment readiness. No production feature flag or setting may be activated merely because pure calculations pass.

## Local test evidence

- Original calculation suite: 185 / 185 before and after the foundation. TypeScript no-emit check passed.
- New test file `tests/nidhiFinancialProductV2.test.ts`: 21 cases, included in `test:nidhi-gates` and therefore the existing CI path. Independent expected FD/RD interest, exact V1 quote hashes, receipt timing, payout designations, calendar, custom intervals, closure proposal and reducing-balance residual examples.
- Combined Nidhi gates: 201 cases (180 existing plus 21 new).
- In the local restricted execution environment, use `node --import tsx --test tests/nidhiFinancialProductV2.test.ts`; the standard tsx CLI IPC socket is denied. CI retains the repo's standard script.
- Hosted CI, full MySQL and browser E2E, production transactions, and the original prompt's overall release gates are not verified by this milestone.
