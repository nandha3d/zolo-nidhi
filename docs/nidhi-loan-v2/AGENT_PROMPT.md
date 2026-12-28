# Implementation agent prompt

Copy the following prompt into a coding agent at the repository root.

---

Implement [the Nidhi loan V2 and deposit payments plan](./IMPLEMENTATION_PLAN.md) in this repository. The file is docs/nidhi-loan-v2/IMPLEMENTATION_PLAN.md. Use the plan as the product scope. Deliver working, tested increments in phase order. Start with phase 0 now. Continue through independent work when external prerequisites are unavailable. Report blocked live capabilities accurately.

## Before editing

1. Read AGENTS.md, ENGINEERING_REFERENCE.md §16.0 first, then §§0–5, 10, 17, applicable Nidhi sections including §§34–35, and SESSION_MEMORY.md. Read relevant installed Next.js guides before writing framework code. Follow the project's Codebase Memory workflow and verify findings against current files. Preserve all unrelated and in-progress work. Do not reset, stash, clean or overwrite user changes.
2. Record git status, existing flags, posting keys, event readers, approval commands, scope checks, migration guards, test scripts and current failures. Run npm run test:calc before changes. Use synthetic fixtures and an isolated test database. Never touch live records, initiate payments, activate production features or run destructive migrations.
3. Trace one legacy and one V2 loan through sanction, funding, interest, payment, correction and reports. Trace one FD through opening, accrual, withholding, lien and payout. Provide path and test evidence for each gap. Distinguish calculated dues from booked income. Do not assume duplicate income, missing provisioning or missing FD functionality. Reproduce defects first.

## Implementation order

- Build the scoped exposure and reconciliation report. Add default-off V2-only origination with explicit readiness checks. Keep legacy servicing and historical reads. Preserve signed terms and current bank-only payouts.
- Implement versioned payment intents, evidence, policy decisions and atomic settlement. Reuse existing Nidhi commands, ledger controls, decision workflow and execution router. Prove old bank behavior and hash parity first. Update all receipt readers before writing new kinds. Keep generic V1 posting and reversal guards.
- Implement reviewed interest recognition, cutoff reconciliation, NPA and provisioning controls. Then implement independently authorized penalty assessment, allocation, waiver and reversal. Never credit accrued income twice. Never silently reinterpret old contracts.
- Add verified bank and UPI, central cash aggregation, teller custody, field handover, cleared cheques and member-portal initiation in that order. Implement provider interfaces and synthetic failure/retry tests. Keep unavailable live integrations blocked. Validate the plan's FD, RD, savings and share paths using existing services. Fix only demonstrated defects or add explicitly gated capabilities.
- Complete scoped UI, localized notices, receipts, approvals, exception queues, statements, daily reconciliation, corrections and rollback controls. Follow the plan's examples and exit gates for every phase.

## Non-negotiable constraints

Apply STABLE-1–8, SCOPE-1–18, NIDHI-51H–J, NIDHI-52 and DOC-1. Version new behavior alongside existing contracts. Update normative rules with each authorized extension. Do not create V3. No hardcoded rates, tax limits, dates, account IDs, fake evidence, fallback approvals or client-side financial calculations. Fail closed when required policy or authority is absent. Use exact decimals and signed allocation order. All mutations require scoped server authorization, durable idempotency and independently approved evidence where applicable.

Keep web routes thin. Use shared UI templates, modal-first actions, tenant CSS tokens, no inline styles and all six locales. Use existing route helpers. Only run browser checks for browser-visible work.

## Verification and handoff

For each phase, write failing tests for the intended new behavior or demonstrated defect, implement the smallest complete increment, run targeted tests and record results. Include database races, injected rollback, stale approvals, cross-scope denial, flags-off parity, old-event replay, balanced entries and end-of-day reconciliation. Register new tests in CI. Run affected Nidhi gates, applicable type and localization checks, and npm run test:calc again. Never weaken tests or replace failed checks with claims of success.

Update documentation and SESSION_MEMORY.md. Finish with a phase-by-phase status, changed files, exact commands and results, reconciled examples, migration and rollback steps, default flags, unresolved exceptions and external approvals still needed. Distinguish implemented sandbox behavior from verified live integration. Do not deploy, enable flags, migrate customer balances or delete legacy data.
