# Nidhi closure browser tests

The Chromium suite covers FD and RD early closure and V2 loan foreclosure in a local sandbox. It uses real browser sessions for maker submission, delegated sign-off, checker approval, statement import and posting. Only the funded account fixtures and the loan credit are set up before the browser starts.

Use a fresh disposable loopback MySQL schema named `nidhi_sandbox_e2e_*`, `nidhi_sandbox_test_*` or `nidhi_sandbox_ci_*`. The suite rejects a schema with existing tenants. Use a new schema for each run and drop it when finished.

Install the repo dependencies and install Chromium if it is missing.

```powershell
npx playwright install chromium
```

Apply the project's migration chain and launch the suite from the repo root.

```powershell
$env:NIDHI_CLOSURE_BROWSER_TEST_DATABASE_URL = 'mysql://USER:PASSWORD@127.0.0.1:3307/nidhi_sandbox_e2e_closure'
$env:NIDHI_CLOSURE_BROWSER_ACCOUNTS_FILE = 'nidhi-sandbox-credentials.txt'
$env:NIDHI_PRODUCTION_FINANCIAL_EXECUTION = 'false'
npm run test:ci:nidhi-closure-browser
```

For a schema that already has all migrations and triggers, set `TEST_DATABASE_URL` to that schema and run `npm run test:e2e-nidhi-closure-browser`. The credential file is optional. When supplied, the test reads the local maker, checker, branch manager and management passwords and hashes them into the disposable tenant. In CI, omit the file to generate disposable passwords for the same sandbox roles. Keep the file outside version control.

The first post in each case uses the UI. The suite then resends the same request in the checker's browser session to simulate a client retry. It verifies the replay result, one ledger event per operation, balanced journals and that unrelated bank lines remain unmatched. The loan sits exactly at the manager's personal limit. The RD exceeds the escalation threshold and the suite verifies that the branch manager sees no sign-off action and the server rejects a sign-off attempt for that account.
