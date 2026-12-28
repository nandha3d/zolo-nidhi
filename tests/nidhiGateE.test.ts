import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNidhiLoanFundingDraft,
  buildNidhiReducingBalanceSchedule,
  computeNidhiMonthlySimpleInterest,
  validateNidhiSecuredLoanPolicy,
} from '@/lib/nidhi/lending';
import { nidhiPostingMatrixHash } from '@/lib/accounting/nidhiPostingPlan';
import { isNidhiSandboxRoute } from '@/lib/nidhi/edition';
import { Prisma } from '@prisma/client';
import { auditedLoanLimit } from '@/lib/nidhi/regulatory/clauseEvaluators';
import { readLoanSecurity, requireNoBorrowerDefault } from '@/lib/nidhi/loanSecurity';
import { securityOptions } from '@/app/nidhi/app/lending/loanSecurityOptions';
import type { CollateralCustodyRecord } from '@/lib/nidhi/collateralCustody';

const baseInput = {
  tenantId: 'tenant-nidhi-1',
  appType: 'microlending',
  branchId: 'branch-1',
  memberStatus: 'approved',
  isFirstNamedJointHolder: true,
  collateralClass: 'GOLD',
  assessedValue: '100000.00',
  requestedPrincipal: '80000.00',
  tenureMonths: 12,
  annualRatePct: 14.75,
  highestDepositRatePct: 8.0,
  existingMemberExposure: '0.00',
  memberExposureCap: '1000000.00',
};

test('audited deposit tiers halve without continuous profit and hold unsigned boundaries', () => {
  const company = { auditedDepositTotal: '19999999.99', threeConsecutiveProfitYears: false, exactTierEqualitySignedInterpretation: false };
  assert.equal(auditedLoanLimit(company)?.effectiveTierCap, BigInt(10000000));
  assert.equal(auditedLoanLimit({ ...company, auditedDepositTotal: '20000000' }), null);
  assert.equal(auditedLoanLimit({ ...company, auditedDepositTotal: '20000000.01', threeConsecutiveProfitYears: true })?.effectiveTierCap, BigInt(75000000));
  assert.equal(auditedLoanLimit({ ...company, auditedDepositTotal: null }), null);
});

test('member without an FD can use verified, unencumbered metal or property only for the selected member', () => {
  const packet = { barcode: 'PKT-A', customerId: 'a', collateralClass: 'GOLD', status: 'IN_CUSTODY',
    securityEvidenceId: 'proof', securityCheckerId: 'checker', custodyVerified: true, collateralRecordId: 'valuation',
    marketValue: '100000.00' } as CollateralCustodyRecord;
  const data = { unencumberedFds: [], collateralCustody: [packet, { ...packet, discrepancyFlagged: true },
    { ...packet, securityEvidenceId: undefined }, { ...packet, status: 'PLEDGED' as const }, { ...packet, coverageBreach: true }] };
  assert.deepEqual(securityOptions(data, 'a', 'FD_LIEN'), []);
  assert.deepEqual(securityOptions(data, 'b', 'GOLD'), []);
  assert.deepEqual(securityOptions(data, 'a', 'PROPERTY'), []);
  assert.deepEqual(securityOptions(data, 'a', 'GOLD').map(c => c.id), ['valuation']);
  assert.equal(validateNidhiSecuredLoanPolicy({ ...baseInput, existingMemberExposure: '925000', requestedPrincipal: '75000' }).maxEligibleAmount, '75000.00');
  assert.throws(() => validateNidhiSecuredLoanPolicy({ ...baseInput, collateralClass: 'PROPERTY', maxLtvPct: 90 }), /LTV_EXCEEDED/);
  assert.throws(() => validateNidhiSecuredLoanPolicy({ ...baseInput, valuationAgeDays: -1 }), /STALE/);
});

test('security validation binds ownership, evidence, branch, valuation date and loan reservation', async () => {
  const input = { customerId: 'a', collateralId: 'valuation', collateralClass: 'PROPERTY' };
  const date = new Date('2026-12-27');
  const packet = { ...input, collateralRecordId: 'valuation', barcode: 'PKT-A', marketValue: '100000',
    titleNumber: 'TITLE', securityEvidenceId: 'proof', securityCheckerId: 'checker', createdById: 'maker',
    custodyVerified: true, custodyVerifiedById: 'checker', status: 'IN_CUSTODY', pledgedLoanId: undefined as string | undefined };
  let verified = true;
  const tx = {
    nidhiCollateralValuation: { findFirst: async ({ where }: { where: typeof baseInput }) => {
      assert.equal(where.branchId, baseInput.branchId);
      return { id: input.collateralId, collateralRef: packet.barcode, collateralClass: 'PROPERTY',
        grossMarketValue: new Prisma.Decimal('100000'), status: 'ACTIVE', valuationDate: date, validUntilDate: date };
    } },
    nidhiMemberProfile: { findFirst: async () => ({ id: 'member' }) },
    appSetting: { findFirst: async () => ({ value: JSON.stringify(packet) }) },
    nidhiEncryptedEvidence: { findFirst: async () => verified ? { checksumSha256: 'proof' } : null },
    nidhiCollateralCustodyEvent: { findFirst: async () => ({ id: 'check' }) },
    loan: { findFirst: async () => ({ id: 'default' }) },
  } as unknown as Prisma.TransactionClient;
  assert.equal((await readLoanSecurity(tx, baseInput, input, date))?.record.barcode, 'PKT-A');
  await assert.rejects(requireNoBorrowerDefault(tx, baseInput, 'a'), /PRIOR_LOAN_DEFAULT/);
  await assert.rejects(readLoanSecurity(tx, baseInput, { ...input, customerId: 'b' }, date), /COLLATERAL_REQUIRED/);
  await assert.rejects(readLoanSecurity(tx, baseInput, input, new Date('2026-12-28')), /STALE/);
  verified = false;
  await assert.rejects(readLoanSecurity(tx, baseInput, input, date), /COLLATERAL_REQUIRED/);
  verified = true;
  packet.status = 'PLEDGED';
  packet.pledgedLoanId = 'loan';
  await assert.rejects(readLoanSecurity(tx, baseInput, input, date), /COLLATERAL_REQUIRED/);
  await assert.rejects(readLoanSecurity(tx, baseInput, input, date, 'other'), /COLLATERAL_REQUIRED/);
  assert.ok(await readLoanSecurity(tx, baseInput, input, date, 'loan'));
});

test('Gold LTV (80% max, <=12 months) and Property LTV (50% max, <=84 months) enforce exact caps', () => {
  const okGold = validateNidhiSecuredLoanPolicy(baseInput);
  assert.equal(okGold.maxEligibleAmount, '80000.00');
  assert.equal(okGold.ltvPct, '80.00');

  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, requestedPrincipal: '80000.01' }),
    /NIDHI_LTV_EXCEEDED/,
  );
  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, tenureMonths: 13 }),
    /NIDHI_TENURE_EXCEEDS_STATUTORY_MAX/,
  );

  const okProp = validateNidhiSecuredLoanPolicy({
    ...baseInput,
    collateralClass: 'PROPERTY',
    assessedValue: '1000000.00',
    requestedPrincipal: '500000.00',
    tenureMonths: 84,
  });
  assert.equal(okProp.maxEligibleAmount, '500000.00');

  assert.throws(
    () =>
      validateNidhiSecuredLoanPolicy({
        ...baseInput,
        collateralClass: 'PROPERTY',
        assessedValue: '1000000.00',
        requestedPrincipal: '500000.01',
        tenureMonths: 84,
      }),
    /NIDHI_LTV_EXCEEDED/,
  );
});

test('Unsecured, prohibited funding, non-member, joint-holder, stale valuation, and unapproved 15.75% step are denied', () => {
  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, collateralClass: 'UNSECURED' }),
    /NIDHI_PROHIBITED_COLLATERAL_OR_UNSECURED/,
  );
  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, collateralClass: 'GOVT_SECURITY' }),
    /NIDHI_COLLATERAL_CLASS_GATED/,
  );
  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, fundingSource: 'BANK_BORROWING' }),
    /NIDHI_RULE_6L_BORROW_TO_ON_LEND_PROHIBITED/,
  );
  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, memberStatus: 'draft' }),
    /NIDHI_MEMBER_NOT_ELIGIBLE/,
  );
  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, isFirstNamedJointHolder: false }),
    /NIDHI_FIRST_NAMED_JOINT_HOLDER_REQUIRED/,
  );
  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, valuationAgeDays: 45 }),
    /NIDHI_STALE_COLLATERAL_VALUATION/,
  );
  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, allowUnapprovedRateStep: true }),
    /NIDHI_UNAPPROVED_RATE_STEP_PROHIBITED/,
  );
  assert.throws(
    () => validateNidhiSecuredLoanPolicy({ ...baseInput, annualRatePct: 16.0, highestDepositRatePct: 8.0 }),
    /NIDHI_RULE_16_RATE_EXCEEDS_CAP/,
  );
});

test('FD-backed loan enforces FD maturity >= loan maturity and blocks concurrent pledge', () => {
  assert.throws(
    () =>
      validateNidhiSecuredLoanPolicy({
        ...baseInput,
        collateralClass: 'FD_LIEN',
        fdMaturityDate: new Date('2027-01-01'),
        loanMaturityDate: new Date('2027-06-01'),
      }),
    /NIDHI_FD_MATURITY_BEFORE_LOAN_MATURITY/,
  );
  assert.throws(
    () =>
      validateNidhiSecuredLoanPolicy({
        ...baseInput,
        collateralClass: 'FD_LIEN',
        fdMaturityDate: new Date('2028-01-01'),
        loanMaturityDate: new Date('2027-06-01'),
        fdAlreadyLiened: true,
      }),
    /NIDHI_FD_ALREADY_LIENED_CONCURRENT_PLEDGE/,
  );
});

test('Pure reducing-balance simple monthly accrual matches 14.75% synthetic scenario and absorbs final residual', () => {
  assert.equal(computeNidhiMonthlySimpleInterest('100000.00', 14.75), '1229.17');
  assert.equal(computeNidhiMonthlySimpleInterest('90000.00', 14.75), '1106.25');

  const schedule = buildNidhiReducingBalanceSchedule({
    principal: '100000.00',
    annualRatePct: 14.75,
    tenureMonths: 10,
    startDate: new Date('2026-12-01T00:00:00.000Z'),
  });
  assert.equal(schedule.length, 10);
  assert.equal(schedule[0].interestComponent, '1229.17');
  assert.equal(schedule[1].openingPrincipal, '90000.00');
  assert.equal(schedule[1].interestComponent, '1106.25');
  assert.equal(schedule[9].closingPrincipal, '0.00');

  const accounts = {
    loan_receivable: '1310',
    bank_account: '1200',
  } as const;
  const matrix = { version: 'v1', accounts };
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = nidhiPostingMatrixHash(matrix);

  const draft = buildNidhiLoanFundingDraft(
    { tenantId: 'tenant-nidhi-1', appType: 'microlending', branchId: 'branch-1', userId: 'user-checker', role: 'superadmin' },
    matrix,
    {
      sourceRef: 'nl-001',
      sequence: 1,
      businessDate: '2026-12-04',
      loanId: 'loan-1',
      principal: '80000.00',
    },
  );
  assert.equal(draft.plan.lines.length, 2);
  assert.ok(draft.intentReference.startsWith('ledger-'));
  assert.equal(isNidhiSandboxRoute('/api/v1/nidhi/loans/quote', 'POST'), true);
});
