# Financial V2 migration rehearsal

Migration `20261224180000_nidhi_financial_v2_revision_guards` adds two MySQL triggers after the nullable proposal and calculation fields in `20261224170000_nidhi_versioned_loan_calculation_terms`. Migration `20261224190000_nidhi_v2_secured_loan_contract` adds a nullable scheme revision link, nullable contract JSON, a restricted foreign key and a trigger protecting the signed contract, scoped identifiers and collateral links. Both migrations preserve existing financial rows. [MySQL trigger syntax](https://dev.mysql.com/doc/refman/8.4/en/create-trigger.html)

## Rehearsal

The repository runner applied the Nidhi migration sequence to disposable MySQL 8.4.4 schemas and reported no Prisma schema drift. The Phase 3 suite rejects a change to approved elapsed-rate evidence. Phase 4 checks that retirement cannot change a V2 loan's calculation terms or allocation order and can retire the original revision. The deposit suite verifies an existing compound-periodic contract's exact V1 hash and checks that the reviewer inventory leaves financial event counts unchanged.

The migration was also applied after seeding four schemas with the prior migration sequence. A data-only ordered dump of 13 financial tables returned the same SHA-256 digest before and after each migration. The selection included deposit product versions, accounts, contributions, settlements, closure policies, loan schemes, secured loans, loans, installments, payout obligations, financial events, journal entries and journal lines.

| Synthetic suite | Examples of identical row counts before and after | Identical row dump SHA-256 |
| --- | --- | --- |
| Deposit lifecycle | 2 deposit accounts, 2 contributions, 4 journal entries | `5608cc32c219190d477803e95294f5c0164f7972685266313addbd2bd31c3c91` |
| Phase 3 | 21 deposit accounts, 7 closure policies, 42 journal entries | `a2c66fb1437f6771602b9aa04f3a74db712836e1c9ae210fe66cfa05f74ddc1d` |
| Phase 4 | 2 loan scheme revisions, 8 financial events | `46bfa70d2f9e07a1c70ad48d6c33f6bc893ce1e7cd0c131ce470e4534759c907` |
| WP19 | 4 loans, 3 installments, 1 secured loan, 10 journal lines | `990be07a3ee6e9818a4aac646ce096b3b5d82351c10ce1a02bffefbab199fe15` |

The selected fixtures had zero periodic payout obligations. Their row digests verify migration preservation for the records present. They do not establish a populated payout migration comparison or production reconciliation.

The secured-loan migration was applied separately to a populated clone of the WP19 legacy secured-loan and scheme tables. The legacy secured-loan count remained one. The ordered digest of all legacy secured-loan columns was `7d4586c5c398cd97193469755727daa928ccc866bc6754e8c3c749a4cf896d7e` before and after. Both new fields were NULL on the legacy row. The full migrated Phase 4 suite exercised immutable V2 linkage and reported zero Prisma schema drift.

Migration `20261224200000_nidhi_v2_death_claim` adds the claim table, its scoped account foreign key, a nullable settlement link and immutable review guards. It applied to a populated disposable schema and preserved the ordered raw values of all seven checked tables. The comparison included 23 settlements, 66 deposits, 66 contributions, two payout obligations, 255 financial events, 255 journals and 509 journal lines. Existing settlement links were NULL, claim count was zero, and Prisma reported no schema drift. Scope, replay and post-review immutability were exercised separately in the V2 lifecycle fixture.

Migration `20261224210000_nidhi_v2_economic_restructure` creates a separate write-once economic amendment table. It adds no columns to historical loan, installment, receipt or journal tables. It requires a unique loan and approval and a distinct Checker. Existing V2 approving records remain readable. The new successor and beneficiary withholding evidence extends the immutable JSON claim envelope and uses the existing tax event subledger.

The populated economic-migration rehearsal preserved raw ordered digests across the nine checked tables. The checked rows included 40 loans, 102 installments, 22 secured loans, 23 deposit settlements, 12 tax events, 255 financial events, 255 journals and 509 journal lines. The new table started empty. The migration reported zero Prisma schema drift.

## Rollout and rollback

1. Keep new financial origination disabled. Rehearse migration on an authorized copy and compare scoped counts, raw quote and approval hashes, and reconciled principal, liabilities, withholding, balances and journals.
2. Apply the migrations in order. Verify the revision, contract and death-claim triggers, run the migrated suites and inspect the Checker inventory for legacy periodic compound contracts. Preserve returned history and obtain a reviewed comparator before any remedy.
3. If application rollback is needed, keep database fields, guards and V2-capable read code. Stop affected new origination. Preserve existing contracts and events and route obligations for lawful servicing. Rehearse any corrective schema migration separately. Restoring a pre-transaction snapshot cannot substitute for reconciliation after financial execution.

The rehearsal covered local synthetic data. Deployment, post-activation rollback, live payments and professional approvals remain unverified.

## Phase 7 repeat restructure index

Migration `20261224220000_nidhi_phase7_repeated_restructure` installs a unique index on `(loan_id, effective_date)` before removing the old unique index on `loan_id`. The new index also supports the existing loan foreign key. The migration changes no stored revision or approval. Existing first revisions are valid when the optional predecessor in their snapshot is absent. MySQL triggers continue to protect approved rows.

Disable the tenant opt-ins to stop new exceptional approvals and repeat restructures. Keep the newer reader available to service approved multi-segment loans and booked claims. A previous application version cannot safely service rows created by these workflows. Restoring the old uniqueness constraint requires proof that every loan still has at most one revision. Preserve approved financial history and roll forward if any loan has multiple revisions.


## Phase 7 beneficiary withholding and legacy review

Migration `20261224230000_nidhi_phase7_beneficiary_tax_review` adds a nullable settlement link to tax credits and an independently reviewed legacy reconciliation table. Existing credits retain their original identifiers and values. Disable new use through the tenant flags. Keep the current ledger reader available wherever beneficiary tax credits or legacy review decisions already exist.


## Phase 7 booked claim tax reallocation

Migration `20261225000000_nidhi_phase7_claim_tax_reallocation` creates an append-only review and attribution table. It changes no existing tax credit, settlement, journal or bank record. A database constraint reserves one approved attribution for each original tax credit. Disable new reviews through the tenant flag and retain the current reader wherever an approved attribution exists.
