# Company Policy Manager

The manager records branch limits for new fixed deposit, recurring deposit and loan schemes. A revision carries a maximum annual percentage rate and minimum and maximum contractual terms in months. Existing scheme editors retain pricing, closure grids, collateral terms and other details. The minimum contractual term is distinct from a premature closure lock-in.

## Enabling a tenant

1. Deploy the schema migration `20261226180000_nidhi_company_product_policy` through the normal migration process. Generate the Prisma client during the build. The migration adds a new table and immutability triggers.
2. On the regular production web host set the server-only variable `NIDHI_POLICY_ADMIN_TENANT_ID` to the intended tenant ID. The production administration page uses the signed-in staff member's active home branch, subscription and microlending module. The separate NIDHI_CORE edition is sandbox-only. Keep the local training switch and synthetic records out of production.
3. Confirm the intended branch has three separate active staff accounts with the existing Maker, Management Authority and Checker grants. The manager requires explicit grants, including for superadmins. Confirm a current company profile, professional policy, published bundle and reviewed source records in that tenant. The manager does not grant roles or certify evidence.
4. Plan the rollout for all branches. Enabling the tenant flag immediately requires an active matching branch policy for each new publication. Where no matching policy exists, publication waits for approval. Existing contracts remain unchanged.
5. With the target database selected through the normal secure environment, preview the tenant setting in PowerShell. Verify the displayed tenant before applying the setting.

```powershell
$env:TENANT = $env:NIDHI_POLICY_ADMIN_TENANT_ID
$env:KEY = 'nidhi_company_product_policies'
$env:VALUE = '1'
$env:DRY_RUN = '1'
node scripts/set-tenant-flag.js
```

To apply the reviewed change, set `$env:DRY_RUN = '0'` and run the same command. In a sandbox, select the sandbox tenant explicitly for the flag. No production host variable is needed there.

## Reviewing a revision

Open `/company-policies` on the authenticated administration host. The sandbox also links from Company Setup, phase 3. The Maker chooses **New Policy Revision**, enters limits and a reason, and submits. Management reviews the terms and endorses or rejects. The independent Checker approves or rejects. Approval replaces the active revision for that branch and product. To restore prior terms submit a new revision with the earlier values.

The evidence details show the reviewed clause references and archived source checksums. The server checks saved professional evidence locally without a new MCA request. If evidence changes during review, reject the pending revision and submit again against the updated evidence. If an active policy loses its evidence, publish a replacement policy before issuing further schemes. Publication still checks applicable product rules and any separate statutory exceptions.

## Execution boundary

The administration page alone grants no ledger access. The separately controlled [manual bank operations API](PRODUCTION_OPERATIONS.html) requires a signed production release and professional evidence. The NIDHI_CORE UI remains sandbox-only. Automatic external bank transfers are unavailable.
