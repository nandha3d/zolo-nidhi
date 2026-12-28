# Zolo-Nidhi V2 — Policy Governance, RBAC & Statutory Overrides Manual Testing Guide

This guide covers end-to-end manual verification of the V2 Policy Governance, Role-Based Authorization, and Statutory Override framework built on top of the existing Zolo-Nidhi V2 architecture.

## 1. Initial Company Setup & Database Migration

1. Ensure MySQL 8.x is running on the configured sandbox database (`nidhi_sandbox_*`).
2. Apply migration `20261225120000_nidhi_policy_governance_overrides` (creates `nidhi_statutory_overrides` plus immutability triggers).
3. Verify Prisma client generation (`npx prisma generate`).
4. Complete Phase 1–3 setup under `/nidhi/app/company/setup` if testing on a fresh tenant.

## 2. Role Creation & User Assignment

Open `/nidhi/app/staff` as a `superadmin`:

1. Confirm `superadmin` manages users and staff assignments, but does not automatically receive policy approval or statutory override activation buttons.
2. Under **Financial Authority Grants**, click **Grant Authority** and assign separate active users:
   - **Maker** (`maker`) — configures FD/RD/Loan products, closure policies, operational policies, and override drafts.
   - **Checker** (`checker`) — approves valid company policies, operational policies, and final override activations.
   - **Authorized Management** (`management_authority`) — approves Board-delegated company authority on statutory overrides and configures operational approval limits. Optionally supply a **Delegated Authority Ref**.
   - **Branch Manager** (`branch_manager`) — reviews/approves routine premature closures and loan foreclosures up to their **Approval Limit (INR)**.
   - **Teller** (`teller`) — executes only previously approved deposits, collections, and closure payouts.
3. Under **Professional Designations** (optional — external uploaded evidence also works without separate logins), assign:
   - **Chartered Accountant (CA)** (`chartered_accountant`)
   - **Company Secretary (CS)** (`company_secretary`)
   - **Legal Reviewer** (`legal_reviewer`)
4. Verify self-granting is blocked and assigning both `maker` and `checker` to the same user fails closed.

## 3. Statutory Rule Configuration & Viewing

Open `/nidhi/app/compliance`:

1. Navigate to **Statutory Source Library** and **Policy Review** to verify existing statutory rules (N01–N13) remain preserved separately from overrides.
2. Open the **Statutory Overrides** tab to inspect the summary dashboard strip:
   - Active Overrides
   - Pending Reviews
   - Non-Compliant Deviations
   - Expiring Within 30d

## 4. Company Financial & Operational Policy Configuration

1. Open `/nidhi/app/compliance` → **Operational Policies** tab as **Maker** or **Authorized Management**.
2. Click **New Operational Policy** and create one version of each Category C policy:
   - `OPERATIONAL_APPROVAL_LIMITS` (Branch Manager closure limit, foreclosure limit, Checker routine limit, escalation threshold, required documents).
   - `MATURITY_CLOSURE_POLICY` (MANUAL/AUTO mode, settlement/renewal instructions, tax deduction, allowed payment methods, timeline days).
   - `LOAN_FORECLOSURE_POLICY` (partial prepayment, full foreclosure, minimum holding months, foreclosure charge %, approval hierarchy, security release checklist).
3. Attempt to approve the submitted policy as the same Maker — confirm denial (`403`).
4. Sign in as **Checker** and approve the policy — confirm status changes to `ACTIVE` and any prior active version for the same code becomes `SUPERSEDED`.

## 5. FD/RD/Loan Product Creation & Conflict Escalation

1. Open `/nidhi/app/company/setup?phase=3` → **Closure & Maturity** tab as **Maker**.
2. Open the **Closure Policy** modal.
3. Enter a valid Rule 13(6) configuration (`minLockInMonths >= 3`, `noInterestBeforeMonths >= 6`, `penaltyRateReductionPct >= 2.00`). Confirm no warning appears.
4. Change `minLockInMonths` to `1` or `penaltyRateReductionPct` to `1.00`. Confirm the warning appears:
   > "Your proposed configuration conflicts with an applicable statutory rule. A statutory override request and additional authorization are required."
5. Click **Initiate Statutory Override** to navigate to `/nidhi/app/compliance?tab=statutoryOverrides`.

## 6. Statutory Override Workflow Scenarios

### Scenario A: Verified Statutory Amendment / Exemption
1. As **Maker**, click **New Override Request**.
2. Fill Override Code (e.g., `OVR-RULE13-6-AMEND`), Rule Code (`RULE_13_6_RATE_REDUCTION`), Source Ref (`Nidhi Rules, 2014 — Rule 13(6)`), Subject (`PREMATURE_CLOSURE_STATUTORY`), Type (`REGULATORY_AMENDMENT`), Legal Basis (gazette notification reference), original value, proposed value, and effective dates.
3. Save draft and click **Submit**. Status moves to `PROFESSIONAL_REVIEW`; `complianceStatus` is `PENDING_COMPLIANCE_REVIEW`; `liveTransactionEligible` is `Blocked`.
4. Click **Record Professional Review**:
   - Either sign in as an in-app **CS** / **Legal** user (`IN_APP_REVIEWER`), **or** upload external signed evidence (`EXTERNAL_UPLOADED_EVIDENCE`) with reviewer name, registration number, document ref, and SHA-256 hash.
   - Check **Opinion supports legality of override** and submit. Status advances to `COMPANY_AUTHORITY_APPROVAL`.
5. Sign in as **Authorized Management** and click **Approve Company Authority**. Enter Board Resolution Ref or Delegated Authority Ref + 64-char SHA-256 evidence hash. Status advances to `AUTHORIZED_CHECKER_APPROVAL`.
6. Sign in as **Checker** (distinct from Maker and Management approver) and click **Checker Approval** → status becomes `APPROVED`.
7. Click **Activate Override** → status becomes `ACTIVE`, `complianceStatus` is `VERIFIED_STATUTORY_EXCEPTION`, and `liveTransactionEligible` is `Eligible`.

### Scenario B: Non-Compliant Company Exception
1. Create an override with Type `COMPANY_EXCEPTION` and no legal exemption basis.
2. Complete professional review, company authority approval, checker approval, and activation.
3. Confirm `complianceStatus` displays `NON_COMPLIANT_DEVIATION`, the red non-compliant banner renders, and **Live Settlement** remains `Blocked` (`liveTransactionEligible = false`).

### Scenario C: Revocation & Expiration
1. On an `ACTIVE` override, click **Revoke**, enter an audit reason (≥ 8 chars), and submit.
2. Confirm status becomes `REVOKED`, `complianceStatus` becomes `EXPIRED_EXCEPTION`, and `liveTransactionEligible` becomes `Blocked`.

### Scenario D: Impact Simulation
1. Open any override detail modal and click **Simulate Impact**.
2. Confirm the simulation displays eligibility status and reason codes without modifying any historical deposit or loan transaction.

## 7. Premature Closure, Maturity Closure & Foreclosure Verification

1. Verify premature closure comparison previews display original statutory Rule 13(6) interest, company policy interest, and override-adjusted interest separately.
2. Verify existing deposits/loans retain pinned contractual terms and completed transactions remain unchanged.
3. Verify Branch Manager approvals respect both the operational policy limit and personal `approvalLimitAmount`.
4. Verify Teller can execute only previously approved payouts.

## 8. Audit Verification

Inspect the `audit_logs` table (or `/nidhi/app/compliance` → **Governance & Audit**):

- Confirm events are logged with actor identity, previous/new values, timestamps, reasons, evidence hashes, and policy version/override references:
  - `nidhi_statutory_override_created`
  - `nidhi_statutory_override_submitted`
  - `nidhi_statutory_override_professional_review`
  - `nidhi_statutory_override_authority_approved`
  - `nidhi_statutory_override_checker_approved`
  - `nidhi_statutory_override_activated`
  - `nidhi_statutory_override_revoked`
  - `nidhi_operational_policy_submitted`
  - `nidhi_operational_policy_activated`
  - `nidhi_operational_policy_rejected`
  - `nidhi_operational_policy_revoked`
