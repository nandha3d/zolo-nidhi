import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { prepareDecimalJournal } from '@/lib/accounting/journalInput';

const root = process.cwd();
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

test('lending route strips command key for strict service schemas and maps status codes cleanly', () => {
  const src = read('app/api/nidhi/customer/lending/route.ts');

  for (const fn of [
    'quoteLoanForeclosure',
    'executeLoanForeclosureQuote',
    'moveCollateralPacket',
    'reportCustodyDiscrepancy',
    'revalueCollateral',
  ]) {
    assert.equal(
      src.includes(`${fn}(actor, input)`),
      false,
      `${fn} must not receive raw input containing the command key`,
    );
    assert.equal(
      src.includes(`${fn}(actor, payload)`),
      true,
      `${fn} should receive command-stripped payload`,
    );
  }

  assert.match(src, /if \(err instanceof z\.ZodError\) return withNoStore\(fail\('NIDHI_LOAN_COMMAND_INVALID', 400\)\);/);
  assert.match(src, /if \(code === 'NIDHI_LOAN_NOT_FOUND'\) return withNoStore\(fail\(code, 404\)\);/);
  assert.match(src, /if \(code === 'NIDHI_LENDING_TERMS_ALREADY_EXIST'\) return withNoStore\(fail\(code, 409\)\);/);
});

test('finance route preserves UNBALANCED_JOURNAL error code and maps journal input errors to HTTP 400', () => {
  assert.throws(
    () =>
      prepareDecimalJournal([
        { accountId: 'acc-1', debit: '100.00', credit: '0.00' },
        { accountId: 'acc-2', debit: '0.00', credit: '99.00' },
      ]),
    /UNBALANCED_JOURNAL/,
  );

  const src = read('app/api/nidhi/customer/finance/route.ts');
  for (const code of [
    'INVALID_JOURNAL_LINES',
    'INVALID_JOURNAL_AMOUNT',
    'INVALID_JOURNAL_SIDES',
    'JOURNAL_TOTAL_OVERFLOW',
    'UNBALANCED_JOURNAL',
    'JOURNAL_REVERSAL_SCOPE_MISMATCH',
    'JOURNAL_NOT_REVERSIBLE',
    'JOURNAL_SOURCE_TOTAL_MISMATCH',
  ]) {
    assert.equal(src.includes(`'${code}'`), true, `Missing ${code} in JOURNAL_INPUT_CLIENT_ERRORS`);
  }
  assert.match(src, /if \(err instanceof z\.ZodError\) \{\s*return withNoStore\(fail\('NIDHI_FINANCE_COMMAND_INVALID', 400\)\);/);
  assert.match(src, /if \(JOURNAL_INPUT_CLIENT_ERRORS\.has\(code\)\) \{\s*return withNoStore\(fail\(code, 400\)\);/);
});

test('LegalCertificationGuidePanel obeys zero inline styles, zero hex colors, and zero left-accent borders', () => {
  const tsx = read('components/nidhi/regulatory/LegalCertificationGuidePanel.tsx');
  assert.equal(tsx.includes('style={{'), false, 'Inline styles are forbidden (UI-4)');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tsx), false, 'Hardcoded hex colors are forbidden (UI-3)');
  assert.equal(/\brgba?\(/.test(tsx), false, 'Hardcoded rgb/rgba colors are forbidden (UI-3)');
  assert.equal(/border-left/i.test(tsx), false, 'Left accent borders are forbidden');
});

test('Certification Guide tab is wired in Compliance client without modifying GuidedTour', () => {
  const compliance = read('app/nidhi/app/compliance/CustomerComplianceClient.tsx');
  assert.equal(compliance.includes("'certificationGuide'"), true);
  assert.equal(compliance.includes('LegalCertificationGuidePanel'), true);
});

test('all three CS/CA/Legal certification UI gaps are wired with zero inline styles', () => {
  const staff = read('app/nidhi/app/staff/CustomerStaffClient.tsx');
  assert.equal(staff.includes('EvidenceUploader'), true);
  assert.equal(staff.includes('credentialEvidenceId: evidenceId'), true);
  assert.equal(staff.includes('style={{'), false);

  const overrides = read('components/nidhi/regulatory/StatutoryOverridePanel.tsx');
  assert.equal(overrides.includes('EvidenceUploader'), true);
  assert.equal(overrides.includes('setReviewEvidenceHash(art.checksumSha256)'), true);
  assert.equal(overrides.includes('setAuthorityEvidenceHash(art.checksumSha256)'), true);
  assert.equal(overrides.includes('style={{'), false);

  const appSetup = read('app/nidhi/app/company/setup/Phase1Section02Applicability.tsx');
  assert.equal(appSetup.includes("command: 'certifyApplicabilityRevision'"), true);
  assert.equal(appSetup.includes("reviewDomain: 'STATUTORY_VERIFICATION'"), true);
  assert.equal(appSetup.includes("reviewDomain: 'LEGAL_INTERPRETATION'"), true);
  assert.equal(appSetup.includes('style={{'), false);

  const finSetup = read('app/nidhi/app/company/setup/Phase1Section03FinancialNof.tsx');
  assert.equal(finSetup.includes("command: 'certifyFinancialNofRevision'"), true);
  assert.equal(finSetup.includes('actor.canCertifyFinancialCa'), true);
  assert.equal(finSetup.includes('style={{'), false);

  const phase1Route = read('app/api/nidhi/customer/phase1/route.ts');
  assert.equal(phase1Route.includes("reviewDomain: z.enum(['STATUTORY_VERIFICATION', 'LEGAL_INTERPRETATION']).optional()"), true);
});
