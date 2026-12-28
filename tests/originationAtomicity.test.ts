import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const route = readFileSync(
  join(process.cwd(), 'app', 'api', 'v1', 'loans', 'route.ts'),
  'utf8',
);
const post = route.slice(route.indexOf('export async function POST'));

// Legacy POST /api/v1/loans origination is permanently disabled under NIDHI-53A in favor of LOAN_V2.
assert.match(post, /return fail\('NIDHI_LOAN_V2_ONLY_ORIGINATION_REQUIRED', 403\)/);
assert.doesNotMatch(post, /tx\.loan\.create/);
assert.doesNotMatch(post, /persist failed for loan/);
assert.doesNotMatch(post, /autoPostLoanDisburse/);

console.log('origination atomicity contract tests passed');
