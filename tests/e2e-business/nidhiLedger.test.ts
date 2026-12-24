import { seedApprovedShareCapital, seedCertifiedDividendFacts, seedExistingDividendBatch } from './helpers/shareholderFixtures';
import { dividendFiscalYearForDate } from '../../lib/nidhi/membership/dividendFiscalFacts';
import { buildSyntheticPolicySourceRegister, seedSyntheticDepositCompliance } from './helpers/policyFixtures';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import prisma from '../../lib/db';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import { type NidhiCommand } from '../../lib/nidhi/policy';
import { approveSandboxPolicyVersion, computeCanonicalPolicyDigest, proposeSandboxPolicyVersion, recordSandboxPolicyDecision } from '../../lib/nidhi/policyStore';
import { nidhiPostingIntentRef, nidhiReversalIntentRef, postNidhiSandboxEventInTx, reverseNidhiSandboxEventInTx, runNidhiLedgerTransaction } from '../../lib/accounting/nidhiLedger';
import { approveNidhiPeriodChange, deliverNidhiLedgerOutbox, reconcileNidhiBranchPair, reconcileNidhiLedgerDay, requestNidhiPeriodChange } from '../../lib/accounting/nidhiLedgerControls';
import { nidhiPostingMatrixHash, type NidhiPostingMatrix } from '../../lib/accounting/nidhiPostingPlan';
import { generateTallyXml } from '../../lib/accounting/tallyExport';
import {
  approveNidhiMembership, approveNidhiShareTerms, memberAdmissionIntent, proposeNidhiShareTerms,
  requireNidhiDepositShareEligibility, shareTermsIntent, submitNidhiMembership,
} from '../../lib/nidhi/membership/members';
import {
  allotNidhiShares, postNidhiShareSubscription, requestNidhiShares, shareAllotmentDraft, shareSubscriptionDraft,
} from '../../lib/nidhi/membership/shares';
import { nomineeRevisionIntent, proposeNidhiNominees, verifyNidhiNominees } from '../../lib/nidhi/membership/nominees';
import { listNidhiMembers } from '../../lib/nidhi/membership/register';
import { quoteNidhiSecuredLoanFromServer, readNidhiSecuredApplicationEvidence } from '../../lib/nidhi/lending';
import {
  approveNidhiDepositLimits, approveNidhiDepositProduct, depositLimitsIntent, depositProductIntent,
  proposeNidhiDepositLimits, proposeNidhiDepositProduct, quoteNidhiDeposit,
} from '../../lib/nidhi/deposits/products';
import {
  applyNidhiDepositAccount, approveNidhiDepositAccount, depositAccountAdmissionIntent, fixedDepositFundingDraft, fundNidhiFixedDeposit,
} from '../../lib/nidhi/deposits/accounts';
import { effectiveAccrualsByCutoff, postNidhiDepositAccrual, quoteNidhiDepositAccrual } from '../../lib/nidhi/deposits/accrual';
import {
  executeNidhiAccrualCorrection,
  listNidhiAccrualCorrections,
  nidhiAccrualCorrectionIntentRef,
  quoteNidhiAccrualCorrection,
} from '../../lib/nidhi/deposits/accrualCorrections';
import { calculateDepositPreview } from '../../lib/nidhi/deposits/calculation';
import { listNidhiMaturities } from '../../lib/nidhi/deposits/maturities';
import {
  activateNidhiDepositLienInTx,
  releaseNidhiDepositReservationInTx,
  reserveNidhiDepositInTx,
} from '../../lib/nidhi/deposits/accountLocks';
import {
  executeNidhiDepositRenewal,
  executeNidhiSettlement,
  listNidhiSettlements,
  nidhiSettlementApprovalIntentRef,
  nidhiRenewalApprovalIntentRef,
  nidhiUnclaimedClaimIntentRef,
  nidhiUnclaimedClaimSourceRef,
  quoteNidhiSettlement,
  settleNidhiMaturityPayout,
  settleNidhiUnclaimedMaturity,
} from '../../lib/nidhi/deposits/settlement';
import {
  approveNidhiPayoutBatch,
  approveNidhiWithholdingPolicy,
  confirmNidhiPayoutAttemptInTx,
  computeEntityWithholdingInTx,
  createNidhiPayoutBatch,
  createNidhiPayoutRetryBatch,
  listNidhiPayoutBatches,
  nidhiPayoutBatchIntentRef,
  nidhiPayoutOutcomeIntentRef,
  previewNidhiPeriodicPayouts,
  proposeNidhiWithholdingPolicy,
  recordNidhiPayoutReturnInTx,
  recordNidhiPayoutOutcome,
} from '../../lib/nidhi/payouts/payoutEngine';
import {
  exportNidhiBankPayoutFile,
  exportNidhiTallyManifest,
  listNidhiBankAndTallySummaries,
} from '../../lib/nidhi/banking/bankReconciliation';
import { quoteNidhiBankSplit, returnNidhiBankSplit, settleNidhiBankSplit } from '../../lib/nidhi/banking/bankSplitSettlement';
import {
  declareNidhiDividend,
  executeNidhiMemberExit,
  memberExitIntentRef,
  executeNidhiShareTransfer,
  issueOrReprintNidhiShareCertificate,
  listNidhiShareLifecycle,
  quoteNidhiDividend,
  shareTransferIntentRef,
} from '../../lib/nidhi/membership/shareLifecycle';
import { depositTerms } from '../../lib/nidhi/deposits/terms';
import { createNidhiDividendPayoutBatch, reconcileNidhiDividendDeclaration } from '../../lib/nidhi/membership/dividendPayouts';
import { postNidhiRecurringReceipt, postNidhiRecurringReceiptInTx, quoteNidhiRecurringReceipt, readNidhiRecurringSchedule } from '../../lib/nidhi/deposits/recurring';

test('Gate B against a freshly migrated EnvKit MySQL sandbox', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');
  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'Synthetic ledger', slug: 'synthetic-ledger' } });
  const subscription = await prisma.tenantSubscription.create({ data: {
    tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true,
  } });
  const checker = await prisma.user.create({ data: {
    tenantId, appType, role: 'superadmin', name: 'Synthetic checker', username: 'synthetic-checker', phone: '0000000301',
  } });
  const [north, south] = await Promise.all(['North', 'South'].map((name) => prisma.branch.create({
    data: { tenantId, name, superadminId: checker.id, enabledModules: '["microlending"]' },
  })));
  const scope = { tenantId, appType, branchId: north.id };
  const maker = await prisma.user.create({ data: {
    ...scope, role: 'admin', name: 'Synthetic maker', username: 'synthetic-maker', phone: '0000000302',
  } });
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  const wrongBranchActor = { ...checkerActor, branchId: south.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;
  const date = startOfBusinessDayUtc();
  const day = date.toISOString().slice(0, 10);
  const periodKey = day.slice(0, 7);
  const period = await prisma.accountingPeriod.create({ data: {
    tenantId, appType, periodKey,
    periodFrom: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)),
    periodTo: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)),
    fiscalYear: 'synthetic',
  } });
  const accounts = {
    bank_account: 'fixture-bank', fd_liability: 'fixture-fd', agent_cash: 'fixture-agent',
    rd_liability: 'fixture-rd', branch_cash: 'fixture-branch', loan_receivable: 'fixture-loan',
    loan_interest_receivable: 'fixture-loan-interest', interest_payable: 'fixture-payable',
    deposit_interest_expense: 'fixture-expense', share_capital: 'fixture-equity',
    share_subscription_pending: 'fixture-subscription',
    tds_payable: 'fixture-withholding', interbranch_clearing: 'fixture-clearing',
    matured_payable: 'fixture-matured', unclaimed_payable: 'fixture-unclaimed',
    dividend_payable: 'fixture-dividend-payable', retained_earnings: 'fixture-retained-earnings',
  };
  const chart = new Map<string, string>();
  for (const code of Object.values(accounts)) {
    const account = await prisma.account.create({ data: { tenantId, code, name: code, classType: 'asset', normalSide: 'debit' } });
    chart.set(code, account.id);
  }
  const matrix: NidhiPostingMatrix = { version: 'synthetic-v1', accounts };
  const matrixHash = nidhiPostingMatrixHash(matrix);
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = matrixHash;
  const observedAt = new Date(Date.now() - 60_000);
  const validUntil = new Date(Date.now() + 60 * 60_000);
  const rules = Object.fromEntries(Array.from({ length: 13 }, (_, index) => [
    `N${String(index + 1).padStart(2, '0')}`, 'PASS' as const,
  ]));
  const version = await proposeSandboxPolicyVersion(makerActor, {
    versionCode: 'synthetic-v1', legalEntityRef: 'synthetic-company', legalRegime: 'synthetic-legal-regime',
    evidenceHash: 'a'.repeat(64), appliesFrom: new Date(Date.now() - 400 * 86_400_000), appliesUntil: new Date(Date.now() + 30 * 86_400_000),
    sourceRegister: buildSyntheticPolicySourceRegister(),
  });
  await approveSandboxPolicyVersion(checkerActor, version.id, 'b'.repeat(64), { expectedCanonicalDigest: computeCanonicalPolicyDigest(version) });
  await seedSyntheticDepositCompliance(makerActor, checkerActor, date);

  type Posting = Parameters<typeof postNidhiSandboxEventInTx>[3];
  type Draft = Pick<Posting, 'kind' | 'components'> | { originalId: string };
  async function decision<T extends Draft>(
    ref: string, command: NidhiCommand, subjectRef: string, draft: T,
    { expires = validUntil, actor = makerActor, sourceRef = ref } = {},
  ) {
    const input = { ...draft, sourceRef, sequence: 1, businessDate: day, subjectRef };
    const decisionRef = 'originalId' in input
      ? nidhiReversalIntentRef(actor, input)
      : nidhiPostingIntentRef(actor, matrix, input);
    const result = await recordSandboxPolicyDecision(actor, {
      decisionRef, command, subjectRef,
      facts: { tenantId, appType, branchId: actor.branchId, ref: `facts-${ref}`, command,
        subjectId: subjectRef, policyVersionId: version.id,
        observedAt, validUntil: expires, existingObligation: true, rules },
    });
    return { ...input, decisionId: result.id };
  }

  const bank = await prisma.bankAccount.create({ data: {
    ...scope, name: 'Synthetic settlement bank', bankName: 'Synthetic bank', accountNo: '0000000000',
    ledgerAccountId: chart.get(accounts.bank_account)!, openingAsOf: date,
  } });
  const statement = await prisma.bankStatement.create({ data: {
    bankAccountId: bank.id, fileName: 'synthetic.csv', fileFormat: 'csv', statementFrom: date,
    statementTo: date, openingBalance: 0, closingBalance: 0, importedById: maker.id,
  } });
  const evidence = async (reference: string, debit: string, credit: string) => prisma.bankStatementLine.create({
    data: { statementId: statement.id, postingDate: date, reference, description: 'Synthetic settlement', debit, credit },
  });
  const fdDraft = { kind: 'fd_receipt', components: { principal: '100000' } } as const;
  const fdAuthorization = await decision('fd-receipt', 'openDeposit', 'fd', fdDraft);
  const fd = { ...fdAuthorization, settlementLineId: (await evidence('fd-receipt', '0', '100000')).id };
  const post = (input: Parameters<typeof postNidhiSandboxEventInTx>[3], actor = checkerActor) =>
    runNidhiLedgerTransaction((tx) => postNidhiSandboxEventInTx(tx, actor, matrix, input));
  let fdEventId = '';
  let fdJournalId = '';

  await t.test('fail closed on authority, matrix, policy, branch, and plan', async () => {
    await assert.rejects(post(fd, makerActor), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await assert.rejects(post(fd, wrongBranchActor), /NIDHI_LEDGER_POLICY_REQUIRED/);
    await assert.rejects(post(fd, { ...checkerActor, tenantId: 'foreign' }), /NIDHI_LEDGER_DISABLED/);
    await assert.rejects(post(fd, { ...checkerActor, appType: 'goldloan' }), /NIDHI_LEDGER_DISABLED/);
    const expired = await decision('expired', 'openDeposit', 'fd', fdDraft, { expires: new Date(Date.now() - 1) });
    await assert.rejects(post({ ...fd, ...expired }), /NIDHI_LEDGER_POLICY_REQUIRED/);
    await assert.rejects(post(fdAuthorization), /NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED/);
    await assert.rejects(post({ ...fd, components: { principal: '100000.01' } }), /NIDHI_LEDGER_POLICY_REQUIRED/);
    await assert.rejects(decision('checker-intent', 'openDeposit', 'fd', fdDraft, { actor: checkerActor }),
      /NIDHI_POLICY_AUTHORITY_DENIED/);
    await prisma.user.update({ where: { id: maker.id }, data: { status: 'inactive' } });
    await assert.rejects(post(fd), /NIDHI_LEDGER_POLICY_REQUIRED/);
    await prisma.user.update({ where: { id: maker.id }, data: { status: 'active' } });
    delete process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256;
    await assert.rejects(post(fd), /NIDHI_LEDGER_MATRIX_UNAPPROVED/);
    process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = matrixHash;
    await prisma.tenantSubscription.update({ where: { id: subscription.id }, data: { premiumAccountingEnabled: false } });
    await assert.rejects(post(fd), /NIDHI_LEDGER_PLAN_REQUIRED/);
    await prisma.tenantSubscription.update({ where: { id: subscription.id }, data: { premiumAccountingEnabled: true } });
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), 0);
  });

  await t.test('one event, journal, and cash effect; replay and rollback are atomic', async () => {
    await assert.rejects(runNidhiLedgerTransaction(async (tx) => {
      await postNidhiSandboxEventInTx(tx, checkerActor, matrix, fd);
      throw new Error('simulated subledger failure');
    }), /simulated subledger failure/);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), 0);
    assert.equal(await prisma.journalEntry.count({ where: scope }), 0);
    assert.equal(await prisma.accountEntry.count({ where: scope }), 0);
    assert.equal(await prisma.accountBalance.count({ where: { tenantId } }), 0);
    assert.equal(await prisma.nidhiLedgerOutbox.count({ where: { event: scope } }), 0);

    const results = await Promise.all([post(fd), post({ ...fd, components: { principal: '100000.00' } }), post(fd)]);
    assert.equal(results.filter((result) => !result.replayed).length, 1);
    assert.equal(new Set(results.map((result) => result.event.id)).size, 1);
    ({ id: fdEventId, journalEntryId: fdJournalId } = results[0].event);
    await assert.rejects(post({ ...fd, components: { principal: '100000.01' } }), /NIDHI_LEDGER_SOURCE_CONFLICT/);
    await assert.rejects(post(fd, wrongBranchActor), /NIDHI_LEDGER_SOURCE_CONFLICT/);
    await assert.rejects(post({ ...fd, sequence: 2 }), /NIDHI_LEDGER_POLICY_REQUIRED/);
    const journal = await prisma.journalEntry.findFirstOrThrow({ where: { ...scope, id: fdJournalId } });
    assert.equal(journal.totalDebit.toFixed(2), '100000.00');
    assert.equal(journal.totalCredit.toFixed(2), '100000.00');
    assert.equal(journal.createdById, maker.id);
    assert.equal(journal.approvedById, checker.id);
    await assert.rejects(prisma.journalEntry.update({ where: { id: fdJournalId }, data: { status: 'draft' } }), /IMMUTABLE_NIDHI_JOURNAL/);
    await assert.rejects(prisma.journalLine.deleteMany({ where: { entryId: fdJournalId } }), /IMMUTABLE_NIDHI_JOURNAL_LINE/);
    await assert.rejects(prisma.journalLine.create({ data: { entryId: fdJournalId, accountId: chart.get(accounts.bank_account)! } }),
      /IMMUTABLE_NIDHI_JOURNAL_LINE/);
    await assert.rejects(prisma.nidhiFinancialEvent.update({ where: { id: fdEventId }, data: { sequence: 2 } }), /IMMUTABLE_NIDHI_FINANCIAL_EVENT/);
    await assert.rejects(prisma.accountEntry.update({ where: { id: results[0].event.cashEntryId! }, data: { amount: '1.00' } }),
      /IMMUTABLE_NIDHI_CASH_ENTRY/);
  });

  await t.test('reversal is compensating, scoped, and unique under concurrency', async () => {
    const undo = { ...await decision('fd-reverse', 'correctFinancialEvent', 'fd', { originalId: fdEventId }),
      settlementLineId: (await evidence('fd-reverse', '100000', '0')).id };
    const reverse = (input: typeof undo, actor = checkerActor) =>
      runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, actor, input));
    await assert.rejects(reverse(undo, wrongBranchActor), /NIDHI_LEDGER_NOT_REVERSIBLE/);
    const alternate = { ...await decision('fd-reverse-alternate', 'correctFinancialEvent', 'fd', { originalId: fdEventId }),
      settlementLineId: (await evidence('fd-reverse-alternate', '100000', '0')).id };
    const race = await Promise.allSettled([reverse(undo), reverse(alternate)]);
    const winner = race.find((result) => result.status === 'fulfilled');
    assert.ok(winner);
    assert.equal(race.filter((result) => result.status === 'fulfilled').length, 1);
    assert.match(String(race.find((result) => result.status === 'rejected')?.reason), /NIDHI_LEDGER_NOT_REVERSIBLE/);
    const reverted = winner.value.event;
    assert.equal((await reverse(reverted.sourceRef === undo.sourceRef ? undo : alternate)).replayed, true);
    await assert.rejects(reverse({ ...await decision('second-reversal', 'correctFinancialEvent', 'fd', { originalId: reverted.id }),
      settlementLineId: undo.settlementLineId }), /NIDHI_LEDGER_NOT_REVERSIBLE/);
    const original = await prisma.journalEntry.findFirstOrThrow({ where: { ...scope, id: fdJournalId } });
    assert.equal(original.reversedById, null);
    assert.equal(reverted.reversesEventId, fdEventId);
    const cash = await prisma.accountEntry.findFirstOrThrow({ where: { ...scope, id: reverted.cashEntryId! } });
    assert.equal(cash.type, 'nidhi_payment');
  });

  await t.test('daily scoped reconciliation, retryable outbox, Tally and close/reopen', { timeout: 15_000 }, async () => {
    await post(await decision('rd-receipt', 'collectFieldDeposit', 'rd', { kind: 'rd_receipt', components: { principal: '100.00' } }));
    await post(await decision('loan-repayment', 'repayLoan', 'loan', { kind: 'loan_repaid', components: { principal: '2000', interest: '500' } }));
    const accrued = await decision('interest-accrual', 'payInterest', 'dep', {
      kind: 'interest_accrued', components: { interest: '9999999998998999.99' },
    });
    await post(accrued);
    const overflowing = await decision('interest-overflow', 'payInterest', 'dep', {
      kind: 'interest_accrued', components: { interest: '1001000.01' },
    });
    await assert.rejects(post(overflowing), /out of range/i);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, sourceRef: overflowing.sourceRef } }), 0);
    await post(await decision('day-matured', 'closeDeposit', 'dep', {
      kind: 'fd_matured', components: { interest: '30.00' },
    }));
    await post(await decision('day-unclaimed', 'closeDeposit', 'dep', {
      kind: 'maturity_unclaimed', components: { amount: '20.00' },
    }));
    const withholding = await decision('day-withholding', 'payInterest', 'dep', {
      kind: 'interest_paid', components: { net: '1.00', withholding: '2.00' },
    });
    await post({ ...withholding, settlementLineId: (await evidence('day-withholding', '1', '0')).id });
    const entries = Object.entries({
      [accounts.bank_account]: '-1.00', [accounts.fd_liability]: '0.00', [accounts.agent_cash]: '100.00',
      [accounts.rd_liability]: '-100.00', [accounts.branch_cash]: '2500.00',
      [accounts.loan_receivable]: '-2000.00', [accounts.loan_interest_receivable]: '-500.00',
      [accounts.interest_payable]: '-9999999998998966.99', [accounts.matured_payable]: '-10.00',
      [accounts.unclaimed_payable]: '-20.00', [accounts.tds_payable]: '-2.00',
    }).map(([code, netDebit]) => ({ accountId: chart.get(code)!, reference: `daily-book-${code}`, netDebit }));
    assert.equal((await reconcileNidhiLedgerDay(wrongBranchActor, day, [])).sourceEvents.length, 0);
    await assert.rejects(reconcileNidhiLedgerDay(checkerActor, day, [{ ...entries[0], accountId: 'absent-account' }]),
      /NIDHI_RECONCILIATION_ACCOUNT_SCOPE/);
    const payables = new Set([accounts.interest_payable, accounts.matured_payable, accounts.unclaimed_payable, accounts.tds_payable]
      .map((code) => chart.get(code)!));
    const missing = await reconcileNidhiLedgerDay(checkerActor, day, entries.filter(({ accountId }) => !payables.has(accountId)));
    assert.equal(missing.held, true);
    assert.deepEqual(new Set(missing.checks.filter(({ matches }) => !matches).map(({ accountId }) => accountId)), payables);
    const unclaimedId = chart.get(accounts.unclaimed_payable);
    const mismatch = await reconcileNidhiLedgerDay(checkerActor, day,
      entries.map((entry) => entry.accountId === unclaimedId ? { ...entry, netDebit: '-20.01' } : entry));
    assert.equal(mismatch.held, true);
    assert.deepEqual(mismatch.mismatchedEventIds, []);
    const blocked = await decision('blocked-rd', 'collectFieldDeposit', 'rd', {
      kind: 'rd_receipt', components: { principal: '100' },
    });
    await assert.rejects(post(blocked), /NIDHI_LEDGER_RECONCILIATION_HOLD/);
    const close = await requestNidhiPeriodChange(makerActor, periodKey, 'close', 'Synthetic closing review');
    await assert.rejects(approveNidhiPeriodChange(checkerActor, periodKey, 'close', close.id), /NIDHI_LEDGER_RECONCILIATION_HOLD/);
    const reconciled = await reconcileNidhiLedgerDay(checkerActor, day, entries);
    assert.equal(reconciled.held, false);
    // Reports recorded before payable validation must be rerun, even with the same event count.
    await prisma.nidhiLedgerDay.update({
      where: { tenantId_appType_branchId_businessDate: { ...scope, businessDate: date } },
      data: { report: { sourceEvents: reconciled.sourceEvents, checks: reconciled.checks } },
    });
    await assert.rejects(approveNidhiPeriodChange(checkerActor, periodKey, 'close', close.id),
      /NIDHI_LEDGER_RECONCILIATION_REQUIRED/);
    assert.equal((await reconcileNidhiLedgerDay(checkerActor, day, entries)).held, false);

    let attempted = '';
    await assert.rejects(deliverNidhiLedgerOutbox(checkerActor, async (id) => {
      attempted = id;
      throw new Error('offline receiver');
    }), /offline receiver/);
    assert.ok(attempted);
    const concurrentIds: string[] = [];
    const bothSending = Promise.withResolvers<void>();
    const concurrent = await Promise.all([0, 1].map(() => deliverNidhiLedgerOutbox(checkerActor, async (id) => {
      concurrentIds.push(id);
      if (concurrentIds.length === 2) bothSending.resolve();
      await bothSending.promise;
    })));
    assert.equal(new Set(concurrentIds).size, 2);
    assert.ok(concurrent.includes(attempted));
    assert.ok((await prisma.nidhiLedgerOutbox.findUnique({ where: { eventId: attempted } }))?.deliveredAt);
    assert.equal(await deliverNidhiLedgerOutbox(wrongBranchActor, async () => assert.fail('cross-branch delivery')), null);

    const tally = await generateTallyXml({ ...scope, fromDate: date, toDate: date });
    assert.equal(tally.voucherCount, 8);
    assert.match(tally.xml, /<AMOUNT>-9999999998998999\.99<\/AMOUNT>/);
    assert.match(tally.xml, /<AMOUNT>9999999998998999\.99<\/AMOUNT>/);
    assert.ok(tally.xml.includes(`<DATE>${day.replaceAll('-', '')}</DATE>`));
    assert.equal((await generateTallyXml({ ...scope, branchId: south.id, fromDate: date, toDate: date })).voucherCount, 0);

    await assert.rejects(approveNidhiPeriodChange(makerActor, periodKey, 'close', close.id), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await prisma.user.update({ where: { id: maker.id }, data: { status: 'inactive' } });
    await assert.rejects(approveNidhiPeriodChange(checkerActor, periodKey, 'close', close.id), /NIDHI_LEDGER_POLICY_REQUIRED/);
    assert.equal((await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: period.id } })).status, 'open');
    await prisma.user.update({ where: { id: maker.id }, data: { status: 'active' } });
    await approveNidhiPeriodChange(checkerActor, periodKey, 'close', close.id);
    await assert.rejects(post(blocked), /NIDHI_LEDGER_PERIOD_CLOSED/);
    assert.equal((await post(fd)).replayed, true);
    const reopen = await requestNidhiPeriodChange(makerActor, periodKey, 'reopen', 'Synthetic reopen review');
    await assert.rejects(approveNidhiPeriodChange(wrongBranchActor, periodKey, 'reopen', reopen.id), /NIDHI_LEDGER_PERIOD_APPROVAL_REQUIRED/);
    await prisma.user.update({ where: { id: maker.id }, data: { branchId: south.id } });
    await assert.rejects(approveNidhiPeriodChange(checkerActor, periodKey, 'reopen', reopen.id), /NIDHI_POLICY_AUTHORITY_DENIED/);
    assert.equal((await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: period.id } })).status, 'closed');
    await prisma.user.update({ where: { id: maker.id }, data: { branchId: north.id } });
    await approveNidhiPeriodChange(checkerActor, periodKey, 'reopen', reopen.id);
    assert.equal((await post(blocked)).replayed, false);
    const history = await prisma.periodLock.findMany({ where: { periodId: period.id }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(history.map(({ action }) => action), ['close', 'reopen']);
    const secondClose = await requestNidhiPeriodChange(makerActor, periodKey, 'close', 'Synthetic second closing review');
    await assert.rejects(approveNidhiPeriodChange(checkerActor, periodKey, 'close', secondClose.id),
      /NIDHI_LEDGER_RECONCILIATION_REQUIRED/);
  });

  await t.test('32 scoped collection postings and a transaction retry retain exact totals', async () => {
    const batch = await Promise.all(Array.from({ length: 32 }, async (_, index) => {
      const ref = `stress-rd-${index}`;
      return decision(ref, 'collectFieldDeposit', 'rd', { kind: 'rd_receipt', components: { principal: '0.01' } });
    }));
    for (let start = 0; start < batch.length; start += 8) {
      await Promise.all(batch.slice(start, start + 8).map((input) => post(input)));
    }
    let attempts = 0;
    const retried = await runNidhiLedgerTransaction(async (tx) => {
      attempts++;
      const replay = await postNidhiSandboxEventInTx(tx, checkerActor, matrix, batch[0]);
      if (attempts === 1) throw new Prisma.PrismaClientKnownRequestError('synthetic deadlock', { code: 'P2034', clientVersion: 'test' });
      return replay;
    });
    assert.equal(attempts, 2);
    assert.equal(retried.replayed, true);
    const count = await prisma.nidhiFinancialEvent.count({ where: { ...scope, sourceRef: { startsWith: 'stress-rd-' } } });
    assert.equal(count, 32);
    const balance = await prisma.accountBalance.findFirstOrThrow({
      where: { tenantId, accountId: chart.get(accounts.rd_liability), periodKey },
    });
    assert.equal(balance.periodCr.toFixed(2), '200.32');
  });

  await t.test('bank clearance is exact, unique and required for a payout and its reversal', async () => {
    const payoutDraft = { kind: 'interest_paid', components: { net: '804.17', withholding: '50' } } as const;
    const payout = await decision('payout', 'payInterest', 'dep', payoutDraft);
    await assert.rejects(post(payout), /NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED/);
    const incorrect = await evidence('payout', '804.16', '0');
    await assert.rejects(post({ ...payout, settlementLineId: incorrect.id }), /NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED/);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, kind: 'interest_paid', sourceRef: payout.sourceRef } }), 0);
    const confirmed = await evidence('payout', '804.17', '0');
    const posted = await post({ ...payout, settlementLineId: confirmed.id });
    assert.equal(posted.event.bankEvidenceId, confirmed.id);
    const payoutCash = await prisma.accountEntry.findFirstOrThrow({ where: { ...scope, id: posted.event.cashEntryId! } });
    assert.equal(payoutCash.amount.toFixed(2), '804.17');
    const duplicate = await decision('different-payout', 'payInterest', 'dep', payoutDraft);
    await assert.rejects(post({ ...payout, ...duplicate, settlementLineId: confirmed.id }), /NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED/);
    await assert.rejects(prisma.bankStatementLine.update({ where: { id: confirmed.id }, data: { status: 'unmatched' } }),
      /IMMUTABLE_NIDHI_BANK_EVIDENCE/);
    const undo = await decision('payout-returned', 'correctFinancialEvent', 'dep', { originalId: posted.event.id });
    await assert.rejects(runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, undo)),
      /NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED/);
    const returned = await evidence('payout-returned', '0', '804.17');
    assert.equal((await runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, {
      ...undo, settlementLineId: returned.id,
    }))).event.bankEvidenceId, returned.id);
  });

  await t.test('internal handover and independently authorized branch clearing balance without cash duplication', async () => {
    const combined = await post(await decision('mixed-receipt', 'collectMixedReceipt', 'receipt', {
      kind: 'mixed_collection', components: { deposit: '1100', principal: '2000', interest: '500' } }));
    const receipt = await prisma.accountEntry.findFirstOrThrow({ where: { ...scope, id: combined.event.cashEntryId! } });
    assert.equal(receipt.amount.toFixed(2), '3600.00');
    assert.equal(await prisma.accountEntry.count({ where: { ...scope, referenceId: combined.event.id } }), 1);
    const mixedJournal = await prisma.journalEntry.findFirstOrThrow({ where: { ...scope, id: combined.event.journalEntryId } });
    assert.equal(mixedJournal.totalCredit.toFixed(2), '3600.00');
    const handover = await post(await decision('handover', 'transferBranchCash', 'agent', {
      kind: 'cash_handover', components: { amount: '10.01' },
    }));
    assert.equal(handover.event.cashEntryId, null);
    const out = await post(await decision('branch-transfer-out', 'transferBranchCash', south.id, {
      kind: 'branch_transfer_out', components: { amount: '250.01' },
    }, { sourceRef: 'branch-transfer' }));
    assert.equal(out.event.cashEntryId, null);
    const pending = await reconcileNidhiBranchPair(checkerActor, south.id, day);
    assert.deepEqual(pending.map(({ clearingNet, matched }) => [clearingNet, matched]), [['250.01', false]]);
    const destinationMaker = await prisma.user.create({ data: {
      ...scope, branchId: south.id, role: 'admin', name: 'Synthetic destination maker', username: 'synthetic-destination',
      phone: '0000000303',
    } });
    // Appoint the destination branch maker for this separate acceptance.
    process.env.NIDHI_POLICY_MAKER_ID = destinationMaker.id;
    const destination = { ...makerActor, branchId: south.id, userId: destinationMaker.id };
    const wrongAmount = await decision('branch-transfer-in-wrong', 'transferBranchCash', north.id,
      { kind: 'branch_transfer_in', components: { amount: '250.00' } }, { actor: destination, sourceRef: 'branch-transfer' });
    await assert.rejects(post(wrongAmount, wrongBranchActor), /NIDHI_LEDGER_TRANSFER_UNMATCHED/);
    const accepted = await decision('branch-transfer-in', 'transferBranchCash', north.id,
      { kind: 'branch_transfer_in', components: { amount: '250.01' } }, { actor: destination, sourceRef: 'branch-transfer' });
    assert.equal((await post(accepted, wrongBranchActor)).event.cashEntryId, null);
    const matched = await reconcileNidhiBranchPair(checkerActor, south.id, day);
    assert.deepEqual(matched.map(({ clearingNet, matched }) => [clearingNet, matched]), [['0.00', true]]);
    process.env.NIDHI_POLICY_MAKER_ID = maker.id;
    const pairedUndo = await decision('paired-undo', 'correctFinancialEvent', south.id, { originalId: out.event.id });
    await assert.rejects(runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, pairedUndo)),
      /NIDHI_LEDGER_TRANSFER_PAIRED/);
  });

  const authorizeIntent = (command: NidhiCommand, subjectRef: string, decisionRef: string) =>
    recordSandboxPolicyDecision(makerActor, {
      decisionRef, command, subjectRef,
      facts: { ...scope, ref: 'synthetic-product-facts', command, subjectId: subjectRef,
        policyVersionId: version.id, observedAt, validUntil, existingObligation: true, rules },
    });
  const authorizePosting = (command: NidhiCommand, draft: Omit<Posting, 'decisionId'>) =>
    authorizeIntent(command, draft.subjectRef, nidhiPostingIntentRef(makerActor, matrix, draft));

  let qualifiedMemberId = '';
  await t.test('Gate C: separate membership and KYC approval with exact share terms and nominee records', async () => {
    const proposedTerms = await proposeNidhiShareTerms(makerActor, {
      policyVersionId: version.id, nominalValue: '10', minimumFdShares: 10, minimumRdShares: 1, minimumAge: 18, evidenceHash: 'c'.repeat(64),
    });
    const termsDecision = await authorizeIntent('approveShareTerms', proposedTerms.id, shareTermsIntent(makerActor, proposedTerms));
    await assert.rejects(approveNidhiShareTerms(makerActor, proposedTerms.id, termsDecision.id), /NIDHI_POLICY_AUTHORITY_DENIED/);
    const terms = await approveNidhiShareTerms(checkerActor, proposedTerms.id, termsDecision.id);
    await assert.rejects(prisma.nidhiShareTerms.update({ where: { id: terms.id }, data: { nominalValue: '0.01' } }),
      /IMMUTABLE_NIDHI_SHARE_TERMS/);
    const customer = await prisma.customer.create({ data: {
      ...scope, customerCode: 'fixture-cif-001', name: 'Synthetic member', phone: '0000000228',
    } });
    const application = { customerId: customer.id, memberNumber: 'fixture-member-001', applicantType: 'individual' as const,
      dateOfBirth: '1980-02-29', evidenceHash: 'd'.repeat(64) };
    await assert.rejects(submitNidhiMembership(makerActor, { ...application, dateOfBirth: day }), /NIDHI_MEMBER_AGE/);
    const profile = await submitNidhiMembership(makerActor, application);
    const memberDecision = await authorizeIntent('admitMember', profile.id, memberAdmissionIntent(makerActor, profile, terms));
    await assert.rejects(approveNidhiMembership(wrongBranchActor, profile.id, memberDecision.id), /NIDHI_MEMBER_APPROVAL_STATE/);
    await assert.rejects(approveNidhiMembership(checkerActor, profile.id, memberDecision.id), /NIDHI_MEMBER_KYC_REQUIRED/);
    await prisma.customer.update({ where: { id: customer.id }, data: { kycStatus: 'verified', kycVerifiedById: checker.id, kycVerifiedAt: new Date() } });
    const admitted = await approveNidhiMembership(checkerActor, profile.id, memberDecision.id);
    assert.equal(admitted.customerId, customer.id);
    assert.equal(admitted.membershipStatus, 'approved');
    qualifiedMemberId = admitted.id;
    await assert.rejects(runNidhiLedgerTransaction((tx) => requireNidhiDepositShareEligibility(tx, checkerActor, admitted.id, 'RD')),
      /NIDHI_DEPOSIT_SHARES_REQUIRED/);
    const nomineeData = { revision: 'nominee-rev-1', effectiveFrom: '2020-01-01', evidenceHash: 'e'.repeat(64),
      nominees: [{ nomineeRef: 'synthetic-one', relationship: 'relative', sharePct: '60.25', minor: false },
        { nomineeRef: 'synthetic-two', relationship: 'relative', sharePct: '39.75', minor: true, guardianRef: 'synthetic-guardian' }] };
    const nominees = await proposeNidhiNominees(makerActor, admitted.id, nomineeData);
    const nomineeDecision = await authorizeIntent('verifyNominees', admitted.id, nomineeRevisionIntent(makerActor, admitted.id, nominees));
    const verified = await verifyNidhiNominees(checkerActor, admitted.id, nomineeData.revision, nomineeDecision.id);
    assert.equal(verified.length, 2);
    assert.ok(verified.every((row) => row.checkerId === checker.id && row.verifiedAt));
  });

  await t.test('Gate C: bank-funded subscription and allotment commit once with an immutable share register', async () => {
    const request = { memberId: qualifiedMemberId, shareCount: 10, idempotencyKey: 'synthetic-share-payment' };
    await assert.rejects(requestNidhiShares(makerActor, request), /NIDHI_SHARE_CAPITAL_UNVERIFIED/);
    await seedApprovedShareCapital(makerActor, checkerActor, day);
    const application = await requestNidhiShares(makerActor, request);
    assert.equal(application.totalAmount.toFixed(2), '100.00');
    assert.equal((await requestNidhiShares(makerActor, request)).id, application.id);
    await assert.rejects(requestNidhiShares(makerActor, { ...request, shareCount: 11 }), /NIDHI_SHARE_REQUEST_CONFLICT/);
    const funding = shareSubscriptionDraft(application, day);
    const fundDecision = await authorizePosting('allotShares', funding);
    const resolution = 'f'.repeat(64);
    const allotmentDecision = await authorizePosting('allotShares', shareAllotmentDraft(application, day, resolution));
    const allot = () => allotNidhiShares(checkerActor, matrix, application.id, day, resolution, allotmentDecision.id);
    await assert.rejects(allot(), /NIDHI_SHARE_SUBSCRIPTION_REQUIRED/);
    const settlement = await evidence(funding.sourceRef, '0', '100.00');
    const fund = () => postNidhiShareSubscription(checkerActor, matrix, application.id, day, fundDecision.id, settlement.id);
    const accepted = await Promise.all([fund(), fund()]);
    assert.equal(accepted[0].id, accepted[1].id);
    const allotted = await Promise.all([allot(), allot()]);
    assert.equal(allotted[0].id, allotted[1].id);
    assert.equal(allotted[0].distinctiveTo - allotted[0].distinctiveFrom + 1, 10);
    assert.equal(await prisma.nidhiShareTransaction.count({ where: { ...scope, memberProfileId: qualifiedMemberId } }), 1);
    assert.equal((await runNidhiLedgerTransaction((tx) => requireNidhiDepositShareEligibility(tx, checkerActor, qualifiedMemberId, 'FD'))).shares, 10);
    await assert.rejects(prisma.nidhiShareAllotment.delete({ where: { id: allotted[0].id } }), /IMMUTABLE_NIDHI_SHARE_ALLOTMENT/);
    const result = await listNidhiMembers(checkerActor, { query: 'fixture-cif-001', cursor: null, limit: 10 });
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].shareCount, 10);
    assert.equal(Object.hasOwn(result.rows[0], 'dateOfBirth'), false);
    assert.deepEqual((await listNidhiMembers(wrongBranchActor, { query: '', cursor: null, limit: 10 })).rows, []);

    const refund = await decision('allotted-share-refund', 'correctFinancialEvent', qualifiedMemberId,
      { originalId: accepted[0].id });
    const refundLine = await evidence(refund.sourceRef, '100.00', '0');
    await assert.rejects(
      runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, { ...refund, settlementLineId: refundLine.id })),
      /NIDHI_SHARE_ALLOTMENT_MUST_REVERSE_FIRST/,
    );
    const pending = await prisma.journalLine.aggregate({
      where: { accountId: chart.get(accounts.share_subscription_pending)!,
        entry: { ...scope, nidhiEvent: { is: { subjectRef: qualifiedMemberId } } } },
      _sum: { debit: true, credit: true },
    });
    assert.ok(pending._sum.credit?.eq(pending._sum.debit ?? 0));
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, reversesEventId: accepted[0].id } }), 0);
    assert.equal((await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: refundLine.id } })).matchedJournalLineId, null);
  });

  const productFixture = {
    code: 'synthetic-fd', kind: 'FD' as const, versionCode: 'product-v1', effectiveFrom: day, effectiveTo: '2099-01-01',
    evidenceHash: 'e'.repeat(64),
    terms: {
      currency: 'INR' as const, minimumMonths: 6, maximumMonths: 60, minimumAmount: '1000', maximumAmount: '1000000',
      rateBands: [{ minMonths: 6, maxMonths: 60, minAmount: '1000', maxAmount: '1000000', annualRate: '10.25' }],
      calculation: 'SIMPLE_EQUAL_MONTHS' as const, rounding: 'HALF_UP' as const, contributionFrequency: 'LUMP_SUM' as const,
      firstContribution: 'OPENING' as const, payoutFrequency: 'MONTHLY' as const, monthEnd: 'CLAMP' as const,
      calendar: { version: 'synthetic-calendar', holidays: [], nonWorkingWeekdays: [], maturityShift: 'NONE' as const,
        contributionHolidays: 'INCLUDE' as const },
      partialContributions: false, earlyContributions: false, lateContributions: false,
      closurePolicyRef: 'synthetic-closure', taxPolicyRef: 'synthetic-tax', disclosureVersionRef: 'synthetic-disclosure',
    },
  };

  await t.test('Gate D product master: current signed limits, exact approval, complete slabs and immutable versions', async () => {
    const proposedLimits = await proposeNidhiDepositLimits(makerActor, {
      policyVersionId: version.id, minimumFdMonths: 6, minimumRdMonths: 12, maximumMonths: 60,
      maximumRate: '12.5', maximumDepositLiability: '500000', evidenceHash: 'a'.repeat(64),
    });
    const limitDecision = await authorizeIntent('approveDepositLimits', proposedLimits.id, depositLimitsIntent(makerActor, proposedLimits));
    await approveNidhiDepositLimits(checkerActor, proposedLimits.id, limitDecision.id);
    await assert.rejects(proposeNidhiDepositProduct(makerActor, {
      ...productFixture, terms: { ...productFixture.terms, minimumMonths: 5 },
    }), /NIDHI_DEPOSIT_TENURE_LIMIT/);
    await assert.rejects(proposeNidhiDepositProduct(makerActor, {
      ...productFixture, terms: { ...productFixture.terms, rateBands: [
        { ...productFixture.terms.rateBands[0], annualRate: '12.500001' },
      ] },
    }), /NIDHI_DEPOSIT_RATE_LIMIT/);
    await assert.rejects(proposeNidhiDepositProduct(makerActor, {
      ...productFixture, terms: { ...productFixture.terms, rateBands: [
        productFixture.terms.rateBands[0], { ...productFixture.terms.rateBands[0], minAmount: '30000' },
      ] },
    }), /NIDHI_DEPOSIT_RATE_BAND_AMBIGUOUS/);
    const proposed = await proposeNidhiDepositProduct(makerActor, productFixture);
    const inputs = { openedOn: day, tenureMonths: 12, amount: '100000.00' };
    await assert.rejects(quoteNidhiDeposit(makerActor, productFixture.code, inputs), /NIDHI_DEPOSIT_APPROVED_PRODUCT_REQUIRED/);
    const publication = await authorizeIntent('publishDepositProduct', proposed.id,
      depositProductIntent(makerActor, proposed, productFixture.code, productFixture.kind));
    await assert.rejects(approveNidhiDepositProduct(makerActor, proposed.id, publication.id), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await approveNidhiDepositProduct(checkerActor, proposed.id, publication.id);
    const first = await quoteNidhiDeposit(makerActor, productFixture.code, inputs);
    assert.equal(first.quote.grossInterest, '10250.00');
    assert.equal(first.quote.payouts.length, 12);
    assert.equal(first.quote.payouts.reduce((sum, row) => sum.plus(row.grossInterest), new Prisma.Decimal(0)).toFixed(2), '10250.00');
    assert.equal((await quoteNidhiDeposit(makerActor, productFixture.code, inputs)).quoteHash, first.quoteHash);
    await assert.rejects(quoteNidhiDeposit(wrongBranchActor, productFixture.code, inputs), /NIDHI_DEPOSIT_APPROVED_PRODUCT_REQUIRED/);
    const overlap = await proposeNidhiDepositProduct(makerActor, { ...productFixture, versionCode: 'product-v2' });
    const overlapDecision = await authorizeIntent('publishDepositProduct', overlap.id,
      depositProductIntent(makerActor, overlap, productFixture.code, productFixture.kind));
    await assert.rejects(approveNidhiDepositProduct(checkerActor, overlap.id, overlapDecision.id), /NIDHI_DEPOSIT_VERSION_OVERLAP/);
    await assert.rejects(prisma.nidhiDepositProductVersion.update({ where: { id: proposed.id }, data: { evidenceHash: '0'.repeat(64) } }),
      /IMMUTABLE_NIDHI_DEPOSIT_VERSION/);
  });

  await t.test('Gate D FD: account approval, matched lump-sum funding, and exact accrual are atomic and replay safe', async () => {
    const opening = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 10));
    const openedOn = opening.toISOString().slice(0, 10);
    const nextDay = new Date(Date.UTC(opening.getUTCFullYear(), opening.getUTCMonth(), 11));
    const accruedThrough = nextDay.toISOString().slice(0, 10);
    await prisma.accountingPeriod.create({ data: {
      tenantId, appType, periodKey: openedOn.slice(0, 7),
      periodFrom: new Date(Date.UTC(opening.getUTCFullYear(), opening.getUTCMonth(), 1)),
      periodTo: new Date(Date.UTC(opening.getUTCFullYear(), opening.getUTCMonth() + 1, 0)), fiscalYear: 'synthetic',
    } });
    const fixture = { ...productFixture, code: 'synthetic-accrual-fd', effectiveFrom: openedOn,
      terms: { ...productFixture.terms, calculation: 'SIMPLE_ACTUAL_365' as const } };
    const version = await proposeNidhiDepositProduct(makerActor, fixture);
    const publication = await authorizeIntent('publishDepositProduct', version.id,
      depositProductIntent(makerActor, version, fixture.code, fixture.kind));
    await approveNidhiDepositProduct(checkerActor, version.id, publication.id);
    const input = { openedOn, tenureMonths: 12, amount: '100000.00' };
    const quoted = await quoteNidhiDeposit(makerActor, fixture.code, input);
    const requested = { ...input, memberId: qualifiedMemberId, productCode: fixture.code, quoteHash: quoted.quoteHash,
      requestKey: 'fd-opening-one', evidenceHash: 'b'.repeat(64) };
    await assert.rejects(applyNidhiDepositAccount(makerActor, { ...requested, amount: '100001' }), /NIDHI_DEPOSIT_REQUOTE/);
    const account = await applyNidhiDepositAccount(makerActor, requested);
    assert.equal((await applyNidhiDepositAccount(makerActor, requested)).id, account.id);
    const admission = await authorizeIntent('openDeposit', account.id, depositAccountAdmissionIntent(makerActor, account));
    await assert.rejects(approveNidhiDepositAccount(makerActor, account.id, admission.id), /NIDHI_POLICY_AUTHORITY_DENIED/);
    const approved = await approveNidhiDepositAccount(checkerActor, account.id, admission.id);
    assert.equal(approved.status, 'funding_pending');
    assert.equal(await prisma.nidhiDepositContribution.count({ where: { ...scope, accountId: account.id } }), 0);
    const draft = fixedDepositFundingDraft(account);
    const funding = await authorizePosting('openDeposit', draft);
    const openingStatement = await prisma.bankStatement.create({ data: {
      bankAccountId: bank.id, fileName: 'synthetic-historical-fd.csv', fileFormat: 'csv',
      statementFrom: opening, statementTo: opening, openingBalance: 0, closingBalance: 100000, importedById: maker.id,
    } });
    const bankLine = await prisma.bankStatementLine.create({ data: {
      statementId: openingStatement.id, postingDate: opening, reference: draft.sourceRef,
      description: 'Synthetic FD opening', debit: '0', credit: '100000',
    } });
    const fund = () => fundNidhiFixedDeposit(checkerActor, matrix, account.id, funding.id, bankLine.id);
    const [first, replay] = await Promise.all([fund(), fund()]);
    assert.equal(first.id, replay.id);
    assert.equal(first.amount.toFixed(2), '100000.00');
    const accrual = await quoteNidhiDepositAccrual(makerActor, account.id, accruedThrough);
    assert.equal(accrual?.components.interest, '28.08');
    assert.ok(accrual);
    const approval = await authorizePosting('payInterest', accrual);
    const post = () => postNidhiDepositAccrual(checkerActor, matrix, account.id, accruedThrough, approval.id);
    const [record, retried] = await Promise.all([post(), post()]);
    assert.equal(record.id, retried.id);
    assert.equal(record.amount.toFixed(2), '28.08');
    const reversal = await decision('fd-funding-reversal-with-accrual', 'correctFinancialEvent', account.id, { originalId: first.eventId });
    await assert.rejects(runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, reversal)),
      /NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED/);
  });

  await t.test('Gate D RD: calendar, partial and advance receipts, retry and reversal use the deposit liability', async () => {
    const fixture = {
      ...productFixture, code: 'synthetic-rd', kind: 'RD' as const,
      terms: { ...productFixture.terms, minimumMonths: 12, minimumAmount: '100', maximumAmount: '10000',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '100', maxAmount: '10000', annualRate: '10.25' }],
        calculation: 'SIMPLE_ACTUAL_365' as const, contributionFrequency: 'DAILY' as const, payoutFrequency: 'MATURITY' as const,
        partialContributions: true, earlyContributions: true, lateContributions: true },
    };
    const daily = calculateDepositPreview(depositTerms.parse(fixture.terms), { openedOn: '2025-01-01', tenureMonths: 12, amount: '100' });
    assert.equal(daily.contributions.length, 365);
    assert.equal(daily.plannedPrincipal, '36500.00');
    assert.equal(daily.grossInterest, '1875.75');
    const monthly = calculateDepositPreview(depositTerms.parse({ ...fixture.terms, contributionFrequency: 'MONTHLY' }),
      { openedOn: '2024-01-31', tenureMonths: 12, amount: '100' });
    assert.equal(monthly.contributions.length, 12);
    assert.equal(monthly.contributions[1].valueDate, '2024-02-29');
    assert.equal(monthly.contributions[2].valueDate, '2024-03-31');
    const proposed = await proposeNidhiDepositProduct(makerActor, fixture);
    const publication = await authorizeIntent('publishDepositProduct', proposed.id,
      depositProductIntent(makerActor, proposed, fixture.code, fixture.kind));
    await approveNidhiDepositProduct(checkerActor, proposed.id, publication.id);
    const inputs = { openedOn: day, tenureMonths: 12, amount: '100' };
    const quote = await quoteNidhiDeposit(makerActor, fixture.code, inputs);
    const account = await applyNidhiDepositAccount(makerActor, {
      ...inputs, memberId: qualifiedMemberId, productCode: fixture.code, requestKey: 'rd-one', quoteHash: quote.quoteHash,
      evidenceHash: '9'.repeat(64),
    });
    const approval = await authorizeIntent('openDeposit', account.id, depositAccountAdmissionIntent(makerActor, account));
    await approveNidhiDepositAccount(checkerActor, account.id, approval.id);
    const schedule = () => readNidhiRecurringSchedule(checkerActor, account.id);
    assert.equal((await schedule()).length, quote.quote.contributions.length);
    const receipt = { accountId: account.id, requestKey: 'rd-part-one', valueDate: day, mode: 'BRANCH_CASH' as const, amount: '40' };
    const receiptQuote = await quoteNidhiRecurringReceipt(makerActor, receipt);
    const receiptDecision = await authorizePosting('acceptDeposit', receiptQuote.draft);
    const post = () => postNidhiRecurringReceipt(checkerActor, matrix, receipt, receiptDecision.id);
    await assert.rejects(runNidhiLedgerTransaction(async (tx) => {
      await postNidhiRecurringReceiptInTx(tx, checkerActor, matrix, receipt, receiptDecision.id);
      throw new Error('synthetic teller rollback');
    }), /synthetic teller rollback/);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, sourceRef: receiptQuote.draft.sourceRef } }), 0);
    assert.equal(await prisma.nidhiDepositContribution.count({ where: { ...scope, accountId: account.id } }), 0);
    assert.equal((await schedule())[0].remaining, '100.00');
    const [first, replay] = await Promise.all([post(), post()]);
    assert.equal(first.id, replay.id);
    assert.equal((await schedule())[0].remaining, '60.00');
    await assert.rejects(postNidhiRecurringReceipt(checkerActor, matrix, { ...receipt, amount: '41' }, receiptDecision.id),
      /NIDHI_RD_RECEIPT_CONFLICT/);
    const advance = { ...receipt, requestKey: 'rd-catch-up', amount: '160' };
    const advanceQuote = await quoteNidhiRecurringReceipt(makerActor, advance);
    assert.deepEqual(advanceQuote.allocation.map((row) => row.amount), ['60.00', '100.00']);
    const advanceDecision = await authorizePosting('acceptDeposit', advanceQuote.draft);
    await postNidhiRecurringReceipt(checkerActor, matrix, advance, advanceDecision.id);
    assert.deepEqual((await schedule()).slice(0, 2).map((row) => row.remaining), ['0.00', '0.00']);
    await assert.rejects(quoteNidhiRecurringReceipt(makerActor, { ...receipt, requestKey: 'rd-overpay', amount: '100000' }),
      /NIDHI_RD_UNALLOCATED_AMOUNT/);
    const reversal = await decision('rd-correction', 'correctFinancialEvent', account.id, { originalId: first.eventId });
    await runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, reversal));
    assert.deepEqual((await schedule()).slice(0, 2).map((row) => row.remaining), ['40.00', '0.00']);
    assert.equal(await prisma.nidhiDepositAllocation.count({ where: { ...scope, contributionId: first.id } }), 1);
  });

  await t.test('Gate D RD: reject a preapproved backdated receipt after the accrual cutoff posts', async () => {
    const opening = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 10));
    const openedOn = opening.toISOString().slice(0, 10);
    const through = new Date(Date.UTC(opening.getUTCFullYear(), opening.getUTCMonth(), 12)).toISOString().slice(0, 10);
    const fixture = { ...productFixture, code: 'backdated-rd', kind: 'RD' as const, effectiveFrom: openedOn,
      terms: { ...productFixture.terms, minimumMonths: 12, minimumAmount: '100', maximumAmount: '100',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '100', maxAmount: '100', annualRate: '10.25' }],
        calculation: 'SIMPLE_ACTUAL_365' as const, contributionFrequency: 'DAILY' as const, payoutFrequency: 'MATURITY' as const,
        partialContributions: true, earlyContributions: true, lateContributions: true },
    };
    const proposed = await proposeNidhiDepositProduct(makerActor, fixture);
    const publication = await authorizeIntent('publishDepositProduct', proposed.id,
      depositProductIntent(makerActor, proposed, fixture.code, fixture.kind));
    await approveNidhiDepositProduct(checkerActor, proposed.id, publication.id);
    const inputs = { openedOn, tenureMonths: 12, amount: '100' };
    const quote = await quoteNidhiDeposit(makerActor, fixture.code, inputs);
    const account = await applyNidhiDepositAccount(makerActor, {
      ...inputs, memberId: qualifiedMemberId, productCode: fixture.code, requestKey: 'backdated-rd-application',
      quoteHash: quote.quoteHash, evidenceHash: '9'.repeat(64),
    });
    const approval = await authorizeIntent('openDeposit', account.id, depositAccountAdmissionIntent(makerActor, account));
    await approveNidhiDepositAccount(checkerActor, account.id, approval.id);

    const first = { accountId: account.id, requestKey: 'backdated-rd-first', valueDate: openedOn, mode: 'BRANCH_CASH' as const, amount: '100' };
    const firstQuote = await quoteNidhiRecurringReceipt(makerActor, first);
    const firstDecision = await authorizePosting('acceptDeposit', firstQuote.draft);
    const receipt = await postNidhiRecurringReceipt(checkerActor, matrix, first, firstDecision.id);
    const backdated = { ...first, requestKey: 'backdated-rd-second' };
    const secondQuote = await quoteNidhiRecurringReceipt(makerActor, backdated);
    const secondDecision = await authorizePosting('acceptDeposit', secondQuote.draft);
    const accrual = await quoteNidhiDepositAccrual(makerActor, account.id, through);
    assert.ok(accrual);
    const accrue = await authorizePosting('payInterest', accrual);
    assert.equal((await postNidhiDepositAccrual(checkerActor, matrix, account.id, through, accrue.id)).amount.toFixed(2), '0.06');

    await assert.rejects(quoteNidhiRecurringReceipt(makerActor, backdated), /NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED/);
    await assert.rejects(postNidhiRecurringReceipt(checkerActor, matrix, backdated, secondDecision.id),
      /NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED/);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, sourceRef: secondQuote.draft.sourceRef } }), 0);
    assert.equal(await prisma.nidhiDepositContribution.count({ where: { ...scope, accountId: account.id } }), 1);
    assert.equal((await postNidhiRecurringReceipt(checkerActor, matrix, first, firstDecision.id)).id, receipt.id);

    // The calculation's cutoff excludes receipts valued on the cutoff itself.
    const boundary = { ...first, requestKey: 'rd-exact-accrual-cutoff', valueDate: through };
    const boundaryQuote = await quoteNidhiRecurringReceipt(makerActor, boundary);
    const boundaryDecision = await authorizePosting('acceptDeposit', boundaryQuote.draft);
    await postNidhiRecurringReceipt(checkerActor, matrix, boundary, boundaryDecision.id);
    assert.equal(await prisma.nidhiDepositContribution.count({ where: { ...scope, accountId: account.id } }), 2);

    // 02_ACCRUAL_CORRECTIONS: approved backdated RD receipt produces net +0.05 (0.06 -> 0.11 effective).
    const corrBusinessDate = startOfBusinessDayUtc().toISOString().slice(0, 10);
    const corrInput = {
      accountId: account.id,
      requestKey: 'rd-corr-backdated-001',
      correctionType: 'BACKDATED_CONTRIBUTION' as const,
      businessDate: corrBusinessDate,
      valueDate: openedOn,
      reason: 'Delayed cash deposit receipt entry',
      amount: '100',
      mode: 'BRANCH_CASH' as const,
    };
    const corrQuote = await quoteNidhiAccrualCorrection(makerActor, corrInput);
    assert.equal(corrQuote.priorAccruedTotal, '0.06');
    assert.equal(corrQuote.recomputedAccruedTotal, '0.11');
    assert.equal(corrQuote.netDelta, '0.05');
    assert.ok(corrQuote.receiptDraft);
    assert.ok(corrQuote.adjustmentDraft);

    const corrDecision = await authorizeIntent('correctFinancialEvent', account.id, nidhiAccrualCorrectionIntentRef(makerActor, corrQuote));
    const rcptDecision = await authorizePosting('acceptDeposit', corrQuote.receiptDraft);
    const adjDecision = await authorizePosting('payInterest', corrQuote.adjustmentDraft);

    // Unauthorized maker/checker rejected
    await assert.rejects(
      executeNidhiAccrualCorrection(makerActor, matrix, corrInput, {
        expectedQuoteHash: corrQuote.quoteHash,
        correctionDecisionId: corrDecision.id,
        receiptDecisionId: rcptDecision.id,
        adjustmentDecisionId: adjDecision.id,
      }),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );

    const applied = await executeNidhiAccrualCorrection(checkerActor, matrix, corrInput, {
      expectedQuoteHash: corrQuote.quoteHash,
      correctionDecisionId: corrDecision.id,
      receiptDecisionId: rcptDecision.id,
      adjustmentDecisionId: adjDecision.id,
    });
    assert.equal(applied.replayed, false);
    assert.equal(applied.correction.netDelta.toFixed(2), '0.05');
    assert.equal(applied.correction.revisions.length, 1);
    assert.equal(applied.correction.revisions[0].revision, 1);
    assert.equal(applied.correction.revisions[0].effectiveAmount.toFixed(2), '0.11');

    // Replay with same requestKey & quoteHash is idempotent; different quoteHash conflicts.
    const replayed = await executeNidhiAccrualCorrection(checkerActor, matrix, corrInput, {
      expectedQuoteHash: corrQuote.quoteHash,
      correctionDecisionId: corrDecision.id,
      receiptDecisionId: rcptDecision.id,
      adjustmentDecisionId: adjDecision.id,
    });
    assert.equal(replayed.replayed, true);
    await assert.rejects(
      executeNidhiAccrualCorrection(checkerActor, matrix, corrInput, {
        expectedQuoteHash: 'a'.repeat(64),
        correctionDecisionId: corrDecision.id,
      }),
      /NIDHI_ACCRUAL_CORRECTION_CONFLICT/,
    );

    // Verify effective accrual projection and GL match 0.11.
    const cutoffsAfterAdd = await prisma.$transaction((tx) => effectiveAccrualsByCutoff(tx, checkerActor, account.id));
    assert.equal(cutoffsAfterAdd[0].effectiveAmount.toFixed(2), '0.11');
    const listedCorrections = await listNidhiAccrualCorrections(checkerActor, account.id);
    assert.equal(listedCorrections.length, 1);

    // Immutability triggers on correction & revision tables.
    await assert.rejects(
      prisma.$executeRawUnsafe(`UPDATE nidhi_deposit_accrual_corrections SET reason = 'tamper' WHERE id = '${applied.correction.id}'`),
      /IMMUTABLE_NIDHI_ACCRUAL_CORRECTION/,
    );
    await assert.rejects(
      prisma.$executeRawUnsafe(`UPDATE nidhi_deposit_accrual_revisions SET delta_amount = 9.99 WHERE correction_id = '${applied.correction.id}'`),
      /IMMUTABLE_NIDHI_ACCRUAL_REVISION/,
    );

    // Paid-interest adjustment blocked without signed policy when interest_paid exists.
    await assert.rejects(
      quoteNidhiAccrualCorrection(makerActor, {
        ...corrInput,
        requestKey: 'rd-corr-reversal-002',
        correctionType: 'CONTRIBUTION_REVERSAL',
        targetContributionId: applied.correction.sourceContributionId!,
      }).then(async (revQuote) => {
        assert.equal(revQuote.netDelta, '-0.05');
        assert.ok(revQuote.reversalDraft);
        assert.ok(revQuote.adjustmentDraft);
        const cDec = await authorizeIntent('correctFinancialEvent', account.id, nidhiAccrualCorrectionIntentRef(makerActor, revQuote));
        const rDec = await authorizeIntent('correctFinancialEvent', account.id, nidhiReversalIntentRef(makerActor, revQuote.reversalDraft));
        const aDec = await authorizePosting('correctFinancialEvent', revQuote.adjustmentDraft);
        // Trigger stale quote check before executing real reversal
        await assert.rejects(
          executeNidhiAccrualCorrection(checkerActor, matrix, {
            ...corrInput,
            requestKey: 'rd-corr-reversal-002',
            correctionType: 'CONTRIBUTION_REVERSAL',
            targetContributionId: applied.correction.sourceContributionId!,
          }, {
            expectedQuoteHash: 'b'.repeat(64),
            correctionDecisionId: cDec.id,
            reversalDecisionId: rDec.id,
            adjustmentDecisionId: aDec.id,
          }),
          /NIDHI_ACCRUAL_CORRECTION_STALE_QUOTE/,
        );
        const revApplied = await executeNidhiAccrualCorrection(checkerActor, matrix, {
          ...corrInput,
          requestKey: 'rd-corr-reversal-002',
          correctionType: 'CONTRIBUTION_REVERSAL',
          targetContributionId: applied.correction.sourceContributionId!,
        }, {
          expectedQuoteHash: revQuote.quoteHash,
          correctionDecisionId: cDec.id,
          reversalDecisionId: rDec.id,
          adjustmentDecisionId: aDec.id,
        });
        assert.equal(revApplied.correction.netDelta.toFixed(2), '-0.05');
        assert.equal(revApplied.correction.revisions[0].revision, 2);
        assert.equal(revApplied.correction.revisions[0].effectiveAmount.toFixed(2), '0.06');
        throw new Error('VERIFIED_REVERSAL_SENTINEL');
      }),
      /VERIFIED_REVERSAL_SENTINEL/,
    );

    // Closed period rejection
    await assert.rejects(
      quoteNidhiAccrualCorrection(makerActor, {
        ...corrInput,
        requestKey: 'rd-corr-closed-period',
        businessDate: '2020-01-15',
        valueDate: openedOn,
      }),
      /NIDHI_LEDGER_PERIOD_CLOSED/,
    );

    // Reversing an accrual retains nidhi_deposit_accruals row; ordinary repost is blocked; correction repost creates revision 3.
    const baseAccrualRow = await prisma.nidhiDepositAccrual.findFirstOrThrow({
      where: { ...scope, accountId: account.id },
    });
    const revAccrualDraft = {
      sourceRef: 'rev-base-accrual-001',
      sequence: 1,
      businessDate: corrBusinessDate,
      originalId: baseAccrualRow.eventId,
    };
    const revAccrualDec = await authorizeIntent('correctFinancialEvent', account.id, nidhiReversalIntentRef(makerActor, revAccrualDraft));
    await runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, { ...revAccrualDraft, decisionId: revAccrualDec.id }));
    await assert.rejects(
      postNidhiDepositAccrual(checkerActor, matrix, account.id, through, accrue.id),
      /NIDHI_DEPOSIT_ACCRUAL_ADJUSTMENT_REQUIRED/,
    );
    const repostInput = {
      accountId: account.id,
      requestKey: 'rd-corr-repost-reversed',
      correctionType: 'REPOST_REVERSED_ACCRUAL' as const,
      businessDate: corrBusinessDate,
      valueDate: through,
      reason: 'Repost after reversed accrual',
    };
    const repostQuote = await quoteNidhiAccrualCorrection(makerActor, repostInput);
    assert.equal(repostQuote.netDelta, '0.06');
    assert.ok(repostQuote.adjustmentDraft);
    const repostCorrDec = await authorizeIntent('correctFinancialEvent', account.id, nidhiAccrualCorrectionIntentRef(makerActor, repostQuote));
    const repostAdjDec = await authorizePosting('payInterest', repostQuote.adjustmentDraft);
    const repostApplied = await executeNidhiAccrualCorrection(checkerActor, matrix, repostInput, {
      expectedQuoteHash: repostQuote.quoteHash,
      correctionDecisionId: repostCorrDec.id,
      adjustmentDecisionId: repostAdjDec.id,
    });
    assert.equal(repostApplied.correction.revisions[0].revision, 3);
    assert.equal(repostApplied.correction.revisions[0].effectiveAmount.toFixed(2), '0.06');
  });

  await t.test('Gate D maturity forecast reads scoped, posted FD and RD facts without changing the ledger', async () => {
    const input = { openedOn: day, tenureMonths: 12, amount: '100000.00' };
    const quoted = await quoteNidhiDeposit(makerActor, productFixture.code, input);
    const account = await applyNidhiDepositAccount(makerActor, {
      ...input, memberId: qualifiedMemberId, productCode: productFixture.code, quoteHash: quoted.quoteHash,
      requestKey: 'mis-forecast-opening', evidenceHash: 'b'.repeat(64),
    });
    const admission = await authorizeIntent('openDeposit', account.id, depositAccountAdmissionIntent(makerActor, account));
    await approveNidhiDepositAccount(checkerActor, account.id, admission.id);
    const filters = { asOf: day, through: quoted.quote.maturityDate, query: account.accountNumber, cursor: null, limit: 20 };
    assert.deepEqual((await listNidhiMaturities(checkerActor, filters)).rows, []);
    const draft = fixedDepositFundingDraft(account);
    const decision = await authorizePosting('openDeposit', draft);
    const bankLine = await evidence(draft.sourceRef, '0.00', '100000.00');
    await fundNidhiFixedDeposit(checkerActor, matrix, account.id, decision.id, bankLine.id);

    const before = await prisma.nidhiFinancialEvent.count({ where: scope });
    const [mis] = (await listNidhiMaturities(makerActor, filters)).rows;
    assert.equal(mis?.id, account.id);
    assert.equal(mis?.payoutFrequency, 'MONTHLY');
    assert.equal(mis?.postedPrincipal, '100000.00');
    assert.equal(mis?.recognizedGrossAccrual, '0.00');
    assert.equal(mis?.maturityGrossInterest, '10250.00');
    assert.deepEqual((await listNidhiMaturities(wrongBranchActor, filters)).rows, []);
    assert.deepEqual((await listNidhiMaturities(checkerActor, { ...filters, through: day })).rows, []);
    assert.deepEqual((await listNidhiMaturities(checkerActor, { ...filters, kind: 'RD' })).rows, []);
    await assert.rejects(listNidhiMaturities({ ...makerActor, branchId: south.id }, filters), /NIDHI_POLICY_AUTHORITY_DENIED/);

    const [rd] = (await listNidhiMaturities(checkerActor, { ...filters, query: 'synthetic-rd', kind: 'RD' })).rows;
    assert.equal(rd?.postedPrincipal, '160.00');
    assert.equal(rd?.recognizedGrossAccrual, '0.00');
    assert.ok(new Prisma.Decimal(rd?.maturityGrossInterest ?? 0).gt(0));
    const accrued = (await listNidhiMaturities(checkerActor, { ...filters, query: 'backdated-rd' })).rows
      .find(({ productCode }) => productCode === 'backdated-rd');
    assert.equal(accrued?.recognizedGrossAccrual, '0.06');

    const all = { ...filters, query: '', limit: 1 };
    const first = await listNidhiMaturities(checkerActor, all);
    assert.ok(first.nextCursor);
    const next = await listNidhiMaturities(checkerActor, { ...all, cursor: first.nextCursor });
    assert.equal(next.rows.length, 1);
    assert.notEqual(first.rows[0]?.id, next.rows[0]?.id);
    assert.ok(first.rows[0].maturityDate <= next.rows[0].maturityDate);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), before);
  });

  await t.test('Gate E evidence recognizes verified membership and funded FD without allowing a quote or lien', async () => {
    const profile = await prisma.nidhiMemberProfile.findFirstOrThrow({ where: { ...scope, id: qualifiedMemberId } });
    const fd = await prisma.nidhiDepositAccount.findFirstOrThrow({
      where: { ...scope, memberProfileId: profile.id, kind: 'FD', status: 'active' },
    });
    const rd = await prisma.nidhiDepositAccount.findFirstOrThrow({
      where: { ...scope, memberProfileId: profile.id, kind: 'RD', status: 'active' },
    });
    const input = { member: { memberNumber: profile.memberNumber },
      deposit: { accountNumber: fd.accountNumber } };
    const before = await prisma.nidhiFinancialEvent.count({ where: scope });
    assert.deepEqual(await readNidhiSecuredApplicationEvidence(checkerActor, input), {
      memberNumber: profile.memberNumber,
      deposit: { accountNumber: fd.accountNumber, maturityDate: fd.maturityDate.toISOString().slice(0, 10), postedPrincipal: '100000.00' },
    });
    assert.deepEqual(await readNidhiSecuredApplicationEvidence(makerActor, { member: { customerId: profile.customerId } }),
      { memberNumber: profile.memberNumber, deposit: null });
    await assert.rejects(readNidhiSecuredApplicationEvidence(wrongBranchActor, input), /NIDHI_APPROVED_MEMBER_REQUIRED/);
    await assert.rejects(readNidhiSecuredApplicationEvidence(checkerActor, { ...input, deposit: null }),
      /NIDHI_FD_EVIDENCE_REQUIRED/);
    await assert.rejects(readNidhiSecuredApplicationEvidence(checkerActor, { ...input, deposit: { id: rd.id } }),
      /NIDHI_FD_EVIDENCE_REQUIRED/);
    await assert.rejects(quoteNidhiSecuredLoanFromServer(checkerActor, {
      customerId: profile.customerId, collateralClass: 'FD_LIEN', collateralId: fd.id,
      requestedPrincipal: '100.00', tenureMonths: 1, annualRatePct: 10,
    }), /NIDHI_LENDING_TERMS_AND_COLLATERAL_APPROVAL_REQUIRED/);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: scope }), before);
  });

  await t.test('03_SETTLEMENT_CLOSURE_RENEWAL: lien lock, closure rules, renewal, and bank-confirmed maturity', async () => {
    const todayStr = startOfBusinessDayUtc().toISOString().slice(0, 10);
    const pastOpen = new Date(Date.UTC(date.getUTCFullYear() - 1, date.getUTCMonth(), date.getUTCDate()));
    const openedOn = pastOpen.toISOString().slice(0, 10);

    // 1. Open and fund a 12-month ₹100,000 FD at 10.25% (equal months -> ₹10,250.00 gross)
    const misFixture = {
      ...productFixture,
      code: 'settle-mis-fd',
      effectiveFrom: openedOn,
      terms: {
        ...productFixture.terms,
        minimumMonths: 12,
        minimumAmount: '100000',
        maximumAmount: '100000',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '100000', maxAmount: '100000', annualRate: '10.25' }],
        calculation: 'SIMPLE_EQUAL_MONTHS' as const,
        payoutFrequency: 'MONTHLY' as const,
        settlementPolicy: {
          taxTreatment: 'SYNTHETIC_NO_WITHHOLDING' as const, evidenceHash: '9'.repeat(64),
          prematureClosure: { minLockInMonths: 3, noInterestBeforeMonths: 6, penaltyRateReductionPct: '2',
            elapsedRates: [{ fromMonths: 6, toMonths: 11, annualRate: '8.5' }] },
        },
      },
    };
    const prod = await proposeNidhiDepositProduct(makerActor, misFixture);
    const pubDec = await authorizeIntent('publishDepositProduct', prod.id, depositProductIntent(makerActor, prod, misFixture.code, misFixture.kind));
    await approveNidhiDepositProduct(checkerActor, prod.id, pubDec.id);

    const q = await quoteNidhiDeposit(makerActor, misFixture.code, { openedOn, tenureMonths: 12, amount: '100000' });
    const fd = await applyNidhiDepositAccount(makerActor, {
      openedOn, tenureMonths: 12, amount: '100000', memberId: qualifiedMemberId, productCode: misFixture.code,
      requestKey: 'settle-fd-app-1', quoteHash: q.quoteHash, evidenceHash: 'a'.repeat(64),
    });
    const admDec = await authorizeIntent('openDeposit', fd.id, depositAccountAdmissionIntent(makerActor, fd));
    await approveNidhiDepositAccount(checkerActor, fd.id, admDec.id);

    const pastStmt = await prisma.bankStatement.create({
      data: {
        bankAccountId: statement.bankAccountId,
        fileName: 'past-stmt.csv',
        fileFormat: 'csv',
        statementFrom: pastOpen,
        statementTo: date,
        openingBalance: 0,
        closingBalance: 200000,
        importedById: maker.id,
      },
    });
    const pastPeriodKey = openedOn.slice(0, 7);
    const pastPeriodStart = new Date(Date.UTC(pastOpen.getUTCFullYear(), pastOpen.getUTCMonth(), 1));
    const pastPeriodEnd = new Date(Date.UTC(pastOpen.getUTCFullYear(), pastOpen.getUTCMonth() + 1, 0));
    await prisma.accountingPeriod.upsert({
      where: { tenantId_appType_periodKey: { tenantId, appType, periodKey: pastPeriodKey } },
      update: {},
      create: { tenantId, appType, periodKey: pastPeriodKey, fiscalYear: String(pastOpen.getUTCFullYear()), periodFrom: pastPeriodStart, periodTo: pastPeriodEnd, status: 'open' },
    });
    const fundDraft = fixedDepositFundingDraft(fd);
    const fundDec = await authorizePosting('openDeposit', fundDraft);
    const fundLine = await prisma.bankStatementLine.create({
      data: { statementId: pastStmt.id, postingDate: pastOpen, reference: fundDraft.sourceRef, description: 'FD funding', debit: '0.00', credit: '100000.00' },
    });
    await fundNidhiFixedDeposit(checkerActor, matrix, fd.id, fundDec.id, fundLine.id);

    // 2. Shared FD lien lock blocks settlement/renewal until released
    await runNidhiLedgerTransaction(async (tx) => {
      await reserveNidhiDepositInTx(tx, makerActor, {
        accountId: fd.id, reservationType: 'PLEDGE_LIEN', referenceId: 'loan-lien-001', amount: '80000.00',
      });
      await activateNidhiDepositLienInTx(tx, checkerActor, fd.id, 'loan-lien-001');
    });
    await assert.rejects(
      quoteNidhiSettlement(makerActor, {
        accountId: fd.id, requestKey: 'settle-blocked-lien', settlementType: 'MATURITY',
        requestedDate: todayStr, businessDate: todayStr, evidenceHash: 'b'.repeat(64), policyVersionId: version.id,
      }),
      /NIDHI_DEPOSIT_ENCUMBERED/,
    );
    await runNidhiLedgerTransaction((tx) => releaseNidhiDepositReservationInTx(tx, checkerActor, {
      accountId: fd.id, reservationType: 'PLEDGE_LIEN', referenceId: 'loan-lien-001',
      terminalStatus: 'RELEASED', releaseRef: 'loan-settled-001',
    }));

    // 3. Premature closure rules (on a second active FD opened 4 months ago & 8 months ago)
    const eightMonthsAgo = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 8, date.getUTCDate())).toISOString().slice(0, 10);
    const unsignedFd = await prisma.nidhiDepositAccount.findFirstOrThrow({
      where: { ...scope, productVersion: { product: { code: 'synthetic-accrual-fd', ...scope } } },
    });
    const earlyNoRule = await quoteNidhiSettlement(makerActor, {
      accountId: unsignedFd.id, requestKey: 'early-no-rule', settlementType: 'PREMATURE_CLOSURE',
      requestedDate: todayStr, businessDate: todayStr, evidenceHash: 'c'.repeat(64), policyVersionId: version.id,
    });
    assert.equal(earlyNoRule.status, 'REVIEW_REQUIRED');
    assert.equal(earlyNoRule.reviewReason, 'SIGNED_CLOSURE_POLICY_REQUIRED');
    assert.throws(() => quoteNidhiSettlement(makerActor, {
      accountId: fd.id, requestKey: 'caller-tax', settlementType: 'MATURITY', requestedDate: todayStr,
      businessDate: todayStr, evidenceHash: 'c'.repeat(64), policyVersionId: version.id, taxWithheld: '0.00',
    } as Parameters<typeof quoteNidhiSettlement>[1]), /taxWithheld/);

    // < 3 months -> blocked
    await assert.rejects(
      quoteNidhiSettlement(makerActor, {
        accountId: fd.id, requestKey: 'early-2m', settlementType: 'PREMATURE_CLOSURE',
        requestedDate: new Date(Date.UTC(pastOpen.getUTCFullYear(), pastOpen.getUTCMonth() + 2, pastOpen.getUTCDate())).toISOString().slice(0, 10),
        businessDate: todayStr, evidenceHash: 'c'.repeat(64), policyVersionId: version.id,
      }),
      /NIDHI_SETTLEMENT_LOCKIN_BLOCKED/,
    );

    // 4 months -> 0.00 interest
    const early4m = await quoteNidhiSettlement(makerActor, {
      accountId: fd.id, requestKey: 'early-4m', settlementType: 'PREMATURE_CLOSURE',
      requestedDate: new Date(Date.UTC(pastOpen.getUTCFullYear(), pastOpen.getUTCMonth() + 4, pastOpen.getUTCDate())).toISOString().slice(0, 10),
      businessDate: todayStr, evidenceHash: 'c'.repeat(64), policyVersionId: version.id,
    });
    assert.equal(early4m.grossEarnedInterest.toFixed(2), '0.00');
    assert.equal(early4m.netPayable.toFixed(2), '100000.00');

    // Eight elapsed months use the approved 8.5% elapsed rate and 2-point reduction.
    const early8m = await quoteNidhiSettlement(makerActor, {
      accountId: fd.id, requestKey: 'early-8m', settlementType: 'PREMATURE_CLOSURE',
      requestedDate: new Date(Date.UTC(pastOpen.getUTCFullYear(), pastOpen.getUTCMonth() + 8, pastOpen.getUTCDate())).toISOString().slice(0, 10),
      businessDate: todayStr, evidenceHash: 'c'.repeat(64), policyVersionId: version.id,
    });
    assert.equal(early8m.eligibleRate.toFixed(6), '6.500000');
    assert.ok(early8m.grossEarnedInterest.gt(0));

    // Deceased claim disputed -> REVIEW_REQUIRED
    const disputedClaim = await quoteNidhiSettlement(makerActor, {
      accountId: fd.id, requestKey: 'death-disputed', settlementType: 'DECEASED_CLAIM',
      requestedDate: eightMonthsAgo, businessDate: todayStr, evidenceHash: 'd'.repeat(64), policyVersionId: version.id,
    });
    assert.equal(disputedClaim.status, 'REVIEW_REQUIRED');
    assert.equal(disputedClaim.reviewReason, 'VERIFIED_CLAIMANT_REQUIRED');

    const beforeAccrual = await quoteNidhiSettlement(makerActor, {
      accountId: fd.id, requestKey: 'before-maturity-accrual', settlementType: 'MATURITY', requestedDate: todayStr,
      businessDate: todayStr, evidenceHash: 'c'.repeat(64), policyVersionId: version.id,
    });
    assert.equal(beforeAccrual.reviewReason, 'SETTLEMENT_ACCRUAL_RECONCILIATION_REQUIRED');
    async function postContractAccrual(accountId: string) {
      const accrual = await quoteNidhiDepositAccrual(makerActor, accountId, todayStr);
      assert.ok(accrual);
      const approval = await authorizePosting('payInterest', accrual);
      await postNidhiDepositAccrual(checkerActor, matrix, accountId, todayStr, approval.id);
    }
    await postContractAccrual(fd.id);

    // 4. Maturity quote & renewal on matured FD (100,000 + 10,250 = 110,250.00)
    const renewQuote = await quoteNidhiSettlement(makerActor, {
      accountId: fd.id, requestKey: 'renew-matured-fd', settlementType: 'RENEWAL',
      requestedDate: todayStr, businessDate: todayStr, evidenceHash: 'e'.repeat(64), policyVersionId: version.id,
    });
    assert.equal(renewQuote.status, 'QUOTED');
    assert.equal(renewQuote.grossEarnedInterest.toFixed(2), '10250.00');
    assert.equal(renewQuote.netPayable.toFixed(2), '110250.00');

    // Create renewal product accepting 110,250.00
    const renewProdFixture = {
      ...productFixture,
      code: 'renew-fd-prod',
      effectiveFrom: openedOn,
      terms: {
        ...productFixture.terms,
        minimumMonths: 12,
        minimumAmount: '100000',
        maximumAmount: '200000',
        rateBands: [{ minMonths: 12, maxMonths: 60, minAmount: '100000', maxAmount: '200000', annualRate: '10.25' }],
      },
    };
    const rProd = await proposeNidhiDepositProduct(makerActor, renewProdFixture);
    const rPubDec = await authorizeIntent('publishDepositProduct', rProd.id, depositProductIntent(makerActor, rProd, renewProdFixture.code, renewProdFixture.kind));
    await approveNidhiDepositProduct(checkerActor, rProd.id, rPubDec.id);

    const liabDraft = {
      kind: 'fd_matured' as const,
      subjectRef: fd.id,
      sourceRef: `renew-liab-${renewQuote.id}`.slice(0, 128),
      sequence: 1,
      businessDate: todayStr,
      components: { principal: '100000.00', interest: '10250.00' },
    };
    const xferDraft = {
      kind: 'deposit_renewal_transfer' as const,
      subjectRef: fd.id,
      sourceRef: `renew-xfer-${renewQuote.id}`.slice(0, 128),
      sequence: 1,
      businessDate: todayStr,
      components: { principal: '110250.00' },
    };
    const liabDec = await authorizePosting('closeDeposit', liabDraft);
    const xferDec = await authorizePosting('renewDeposit', xferDraft);
    const renewalTerms = { businessDate: todayStr, newProductCode: renewProdFixture.code, tenureMonths: 12, newEvidenceHash: 'a'.repeat(64) };
    const renewalApproval = await authorizeIntent('renewDeposit', fd.id,
      nidhiRenewalApprovalIntentRef(makerActor, renewQuote, renewalTerms, rProd.id));
    const renewalExecution = {
      settlementId: renewQuote.id,
      expectedQuoteHash: renewQuote.quoteHash,
      ...renewalTerms,
      approvalDecisionId: renewalApproval.id,
      liabilityDecisionId: liabDec.id,
      renewalDecisionId: xferDec.id,
    };
    const renewed = await executeNidhiDepositRenewal(checkerActor, matrix, renewalExecution);
    assert.equal(renewed.settlement.status, 'CLOSED');
    assert.ok(renewed.renewedAccountId);
    const oldFd = await prisma.nidhiDepositAccount.findUniqueOrThrow({ where: { id: fd.id } });
    const newFd = await prisma.nidhiDepositAccount.findUniqueOrThrow({ where: { id: renewed.renewedAccountId } });
    assert.equal(oldFd.status, 'closed');
    assert.equal(newFd.status, 'active');
    assert.notEqual(oldFd.accountNumber, newFd.accountNumber);
    assert.equal((await executeNidhiDepositRenewal(checkerActor, matrix, renewalExecution)).renewedAccountId, newFd.id);
    await assert.rejects(executeNidhiDepositRenewal(checkerActor, matrix, { ...renewalExecution, tenureMonths: 24 }),
      /NIDHI_SETTLEMENT_RENEWAL_REPLAY_CONFLICT/);

    // 5. Also test maturity payout settlement on a second matured FD (bank-matched maturity_paid)
    async function fundedMaturedDeposit(requestKey: string) {
      const account = await applyNidhiDepositAccount(makerActor, {
        openedOn, tenureMonths: 12, amount: '100000', memberId: qualifiedMemberId, productCode: misFixture.code,
        requestKey, quoteHash: q.quoteHash, evidenceHash: '1'.repeat(64),
      });
      const admission = await authorizeIntent('openDeposit', account.id, depositAccountAdmissionIntent(makerActor, account));
      await approveNidhiDepositAccount(checkerActor, account.id, admission.id);
      const funding = fixedDepositFundingDraft(account);
      const decision = await authorizePosting('openDeposit', funding);
      const line = await prisma.bankStatementLine.create({
        data: { statementId: pastStmt.id, postingDate: pastOpen, reference: funding.sourceRef,
          description: 'Synthetic maturity deposit funding', debit: '0.00', credit: '100000.00' },
      });
      await fundNidhiFixedDeposit(checkerActor, matrix, account.id, decision.id, line.id);
      await postContractAccrual(account.id);
      return { account, line };
    }
    const { account: fd2, line: fund2Line } = await fundedMaturedDeposit('settle-fd-app-2');
    const matQuote = await quoteNidhiSettlement(makerActor, {
      accountId: fd2.id, requestKey: 'mat-fd2', settlementType: 'MATURITY',
      requestedDate: todayStr, businessDate: todayStr, evidenceHash: '2'.repeat(64), policyVersionId: version.id,
    });
    const matLiabDraft = {
      kind: 'fd_matured' as const,
      subjectRef: fd2.id,
      sourceRef: `settle-liab-${matQuote.id}`.slice(0, 128),
      sequence: 1,
      businessDate: todayStr,
      components: { principal: '100000.00', interest: '10250.00' },
    };
    const matLiabDec = await authorizePosting('closeDeposit', matLiabDraft);
    const matApproval = await authorizeIntent('closeDeposit', fd2.id, nidhiSettlementApprovalIntentRef(makerActor, matQuote));
    const execution = { settlementId: matQuote.id, expectedQuoteHash: matQuote.quoteHash, businessDate: todayStr,
      decisionId: matLiabDec.id, approvalDecisionId: matApproval.id };
    await assert.rejects(executeNidhiSettlement(checkerActor, matrix, { ...execution, approvalDecisionId: matLiabDec.id }),
      /NIDHI_LEDGER_POLICY_REQUIRED/);
    assert.equal(await prisma.nidhiDepositReservation.count({ where: { ...scope, accountId: fd2.id } }), 0);
    const execSettle = await executeNidhiSettlement(checkerActor, matrix, execution);
    assert.equal(execSettle.settlement.status, 'PAYMENT_PENDING');
    const reversal = { originalId: execSettle.settlement.liabilityEventId!, sourceRef: 'reverse-settlement-liability', sequence: 1, businessDate: todayStr };
    const reversalDecision = await authorizeIntent('correctFinancialEvent', fd2.id, nidhiReversalIntentRef(makerActor, reversal));
    await assert.rejects(runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, {
      ...reversal, decisionId: reversalDecision.id,
    })), /NIDHI_SETTLEMENT_REVERSAL_REVIEW_REQUIRED/);

    const payDraft = {
      kind: 'maturity_paid' as const,
      subjectRef: fd2.id,
      sourceRef: `settle-pay-${matQuote.id}`.slice(0, 128),
      sequence: 1,
      businessDate: todayStr,
      components: { amount: '110250.00' },
    };
    const payDec = await authorizePosting('closeDeposit', payDraft);
    const payLine = await evidence(payDraft.sourceRef, '110250.00', '0.00');
    const payout = {
      settlementId: matQuote.id, businessDate: todayStr, decisionId: payDec.id, settlementLineId: payLine.id,
    };
    const paidSettle = await settleNidhiMaturityPayout(checkerActor, matrix, payout);
    assert.equal(paidSettle.settlement.status, 'PAID');
    assert.equal((await settleNidhiMaturityPayout(checkerActor, matrix, payout)).settlement.id, paidSettle.settlement.id);
    await assert.rejects(settleNidhiMaturityPayout(checkerActor, matrix, { ...payout, settlementLineId: fund2Line.id }),
      /NIDHI_SETTLEMENT_PAYOUT_REPLAY_CONFLICT/);
    assert.equal((await prisma.nidhiDepositAccount.findUniqueOrThrow({ where: { id: fd2.id } })).status, 'closed');
    assert.ok((await listNidhiSettlements(checkerActor, fd2.id)).length >= 1);

    const { account: unclaimed } = await fundedMaturedDeposit('settle-fd-app-unclaimed');
    const quote = await quoteNidhiSettlement(makerActor, {
      accountId: unclaimed.id, requestKey: 'mat-unclaimed', settlementType: 'MATURITY',
      requestedDate: todayStr, businessDate: todayStr, evidenceHash: '3'.repeat(64), policyVersionId: version.id,
    });
    const liabilityDecision = await authorizePosting('closeDeposit', { ...matLiabDraft, subjectRef: unclaimed.id,
      sourceRef: `settle-liab-${quote.id}` });
    const quoteDecision = await authorizeIntent('closeDeposit', unclaimed.id, nidhiSettlementApprovalIntentRef(makerActor, quote));
    const unclaimedDecision = await authorizePosting('closeDeposit', { ...payDraft, kind: 'maturity_unclaimed',
      subjectRef: unclaimed.id, sourceRef: `settle-unclaimed-${quote.id}` });
    const held = await executeNidhiSettlement(checkerActor, matrix, { ...execution, settlementId: quote.id,
      expectedQuoteHash: quote.quoteHash, decisionId: liabilityDecision.id, approvalDecisionId: quoteDecision.id,
      unclaimed: true, unclaimedDecisionId: unclaimedDecision.id });
    assert.equal(held.settlement.status, 'UNCLAIMED');
    const claimantEvidenceHash = '4'.repeat(64);
    const sourceRef = nidhiUnclaimedClaimSourceRef(quote.id, claimantEvidenceHash);
    const claimPosting = await authorizePosting('closeDeposit', { ...payDraft, kind: 'unclaimed_maturity_paid',
      subjectRef: unclaimed.id, sourceRef });
    const claimLine = await evidence(sourceRef, '110250.00', '0.00');
    const claim = { settlementId: quote.id, businessDate: todayStr, settlementLineId: claimLine.id,
      decisionId: claimPosting.id, claimantEvidenceHash };
    const member = await prisma.nidhiMemberProfile.findUniqueOrThrow({ where: { id: qualifiedMemberId } });
    const claimDecision = await authorizeIntent('closeDeposit', unclaimed.id,
      nidhiUnclaimedClaimIntentRef(makerActor, unclaimed.id, member.customerId, '110250.00', claim));
    await assert.rejects(settleNidhiUnclaimedMaturity(checkerActor, matrix,
      { ...claim, claimantDecisionId: claimDecision.id, claimantEvidenceHash: '5'.repeat(64) }), /NIDHI_LEDGER_POLICY_REQUIRED/);
    const takeClaim = () => settleNidhiUnclaimedMaturity(checkerActor, matrix, { ...claim, claimantDecisionId: claimDecision.id });
    const [claimed, replayedClaim] = await Promise.all([takeClaim(), takeClaim()]);
    assert.equal(claimed.settlement.status, 'PAID');
    assert.equal(claimed.settlement.payoutEventId, replayedClaim.settlement.payoutEventId);
  });

  await t.test('04_PAYOUTS_WITHHOLDING: periodic MIS payout preview, entity withholding, batch approval, bank confirmation and return', async () => {
    const todayStr = startOfBusinessDayUtc().toISOString().slice(0, 10);
    const twoMonthsAgo = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 2, date.getUTCDate()));
    const openedOn = twoMonthsAgo.toISOString().slice(0, 10);
    const firstPayoutDate = new Date(Date.UTC(twoMonthsAgo.getUTCFullYear(), twoMonthsAgo.getUTCMonth() + 1, twoMonthsAgo.getUTCDate())).toISOString().slice(0, 10);

    const pKey = openedOn.slice(0, 7);
    const p1Date = new Date(Date.UTC(twoMonthsAgo.getUTCFullYear(), twoMonthsAgo.getUTCMonth() + 1, 1));
    const p1Key = firstPayoutDate.slice(0, 7);
    for (const [k, d] of [[pKey, twoMonthsAgo], [p1Key, p1Date]] as const) {
      await prisma.accountingPeriod.upsert({
        where: { tenantId_appType_periodKey: { tenantId, appType, periodKey: k } },
        update: {},
        create: {
          tenantId, appType, periodKey: k, fiscalYear: String(d.getUTCFullYear()),
          periodFrom: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)),
          periodTo: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)),
          status: 'open',
        },
      });
    }
    const stmt2 = await prisma.bankStatement.create({
      data: {
        bankAccountId: statement.bankAccountId, fileName: 'mis-open.csv', fileFormat: 'csv',
        statementFrom: twoMonthsAgo, statementTo: date, openingBalance: 0, closingBalance: 100000, importedById: maker.id,
      },
    });

    const misProd = await quoteNidhiDeposit(makerActor, 'settle-mis-fd', { openedOn, tenureMonths: 12, amount: '100000' });
    const misFd = await applyNidhiDepositAccount(makerActor, {
      openedOn, tenureMonths: 12, amount: '100000', memberId: qualifiedMemberId, productCode: 'settle-mis-fd',
      requestKey: 'mis-payout-fd-1', quoteHash: misProd.quoteHash, evidenceHash: '3'.repeat(64),
    });
    const adm = await authorizeIntent('openDeposit', misFd.id, depositAccountAdmissionIntent(makerActor, misFd));
    await approveNidhiDepositAccount(checkerActor, misFd.id, adm.id);
    const fDraft = fixedDepositFundingDraft(misFd);
    const fDec = await authorizePosting('openDeposit', fDraft);
    const fLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt2.id, postingDate: twoMonthsAgo, reference: fDraft.sourceRef, description: 'MIS FD', debit: '0.00', credit: '100000.00' },
    });
    await fundNidhiFixedDeposit(checkerActor, matrix, misFd.id, fDec.id, fLine.id);

    const accountMember = await prisma.nidhiMemberProfile.findFirstOrThrow({ where: { ...scope, id: qualifiedMemberId } });
    await prisma.customer.update({ where: { id: accountMember.customerId }, data: { pan: 'ABCDE1234F' } });
    const withoutAccrual = await previewNidhiPeriodicPayouts(makerActor, { cutoffDate: firstPayoutDate });
    assert.ok(withoutAccrual.blocked.some((row) => row.accountId === misFd.id && row.reason === 'NIDHI_PAYOUT_ACCRUED_LIABILITY_REQUIRED'));
    for (const due of misProd.quote.payouts.filter(({ date: dueDate }) => dueDate <= todayStr)) {
      const draft = await quoteNidhiDepositAccrual(makerActor, misFd.id, due.date);
      assert.ok(draft);
      const approval = await authorizePosting('payInterest', draft);
      await postNidhiDepositAccrual(checkerActor, matrix, misFd.id, due.date, approval.id);
    }

    // Without approved withholding policy -> preview blocks account
    const blockedPreview = await previewNidhiPeriodicPayouts(makerActor, { cutoffDate: firstPayoutDate });
    assert.ok(blockedPreview.blocked.some((b) => b.accountId === misFd.id && b.reason === 'NIDHI_WITHHOLDING_POLICY_REQUIRED'));

    // Approve synthetic withholding policy (10% above 0.00 threshold -> ₹85.42 on ₹854.17)
    const whPolicy = await proposeNidhiWithholdingPolicy(makerActor, {
      policyCode: 'synth-tds-10',
      legislationRef: 'Synthetic CA Test Rule',
      residencyType: 'RESIDENT',
      thresholdAmount: '0.00',
      ratePct: '10.000000',
      missingPanRatePct: '20.000000',
      appliesFrom: openedOn,
      appliesUntil: new Date(Date.UTC(date.getUTCFullYear() + 2, 0, 1)).toISOString().slice(0, 10),
      evidenceHash: '4'.repeat(64),
    });
    await assert.rejects(approveNidhiWithholdingPolicy(makerActor, whPolicy.id), /NIDHI_POLICY_AUTHORITY_DENIED/);
    await approveNidhiWithholdingPolicy(checkerActor, whPolicy.id);

    // The linked branch profile is historical so it contributes tax history without duplicating an active legal member.
    // The fixture's next accounting year is outside the live batch window. The
    // linked CIF's 1.00 withholding belongs to this April 1, the March 31 row does not.
    const crossBranch = { ...scope, branchId: south.id };
    const linked = await prisma.customer.create({ data: {
      ...crossBranch, customerCode: 'TAX-ENTITY-LINK', name: 'Synthetic linked taxpayer', phone: '9000000077', pan: 'ABCDE1234F',
    } });
    const linkedProfile = await prisma.nidhiMemberProfile.create({ data: {
      ...crossBranch, memberNumber: 'tax-entity-link', membershipStatus: 'exited', customerId: linked.id,
      dateOfBirth: new Date('1980-01-01'), evidenceHash: 'e'.repeat(64), makerId: maker.id, checkerId: checker.id,
    } });
    const nextYear = date.getUTCFullYear() + 1;
    const accountingYearStart = new Date(Date.UTC(nextYear, 3, 1));
    const priorYearEnd = new Date(Date.UTC(nextYear, 2, 31));
    const taxFixture = {
      ...crossBranch, sourceType: 'DEPOSIT_PERIOD', memberProfileId: linkedProfile.id, contractVersionId: misFd.productVersionId,
      withholdingPolicyId: whPolicy.id, previouslyWithheld: '0.00', beneficiarySnapshot: {}, status: 'SETTLED',
    };
    await prisma.nidhiPayoutObligation.createMany({ data: [
      { ...taxFixture, sourceId: 'prior-tax-year', periodCutoff: priorYearEnd, grossAmount: '500.00', taxAmount: '0.00', netAmount: '500.00' },
      { ...taxFixture, sourceId: 'current-tax-year', periodCutoff: accountingYearStart, grossAmount: '100.00', taxAmount: '1.00', netAmount: '99.00' },
    ] });
    const withholding = await runNidhiLedgerTransaction(async (tx) => {
      const pending = new Map();
      const inputs = { memberProfileId: qualifiedMemberId, asOfDate: accountingYearStart, rounding: 'HALF_UP' as const };
      return [
        await computeEntityWithholdingInTx(tx, checkerActor, { ...inputs, grossAmount: '50.00' }, pending),
        await computeEntityWithholdingInTx(tx, checkerActor, { ...inputs, grossAmount: '100.00' }, pending),
      ];
    });
    assert.deepEqual(withholding.map(({ taxAmount, previouslyWithheld }) => [taxAmount, previouslyWithheld]),
      [['14.00', '1.00'], ['10.00', '1.00']]);

    const preview = await previewNidhiPeriodicPayouts(makerActor, { cutoffDate: firstPayoutDate });
    const row = preview.eligible.find((e) => e.accountId === misFd.id);
    assert.ok(row);
    assert.equal(row.grossAmount, '854.17');
    assert.equal(new Prisma.Decimal(row.taxAmount).plus(row.netAmount).toFixed(2), '854.17');

    // Create & approve batch; tamper rejected
    const batch = await createNidhiPayoutBatch(makerActor, {
      batchKey: 'mis-batch-001', businessDate: todayStr, cutoffDate: firstPayoutDate,
    });
    assert.equal(batch.attempts.length >= 1, true);
    const batchDec = await authorizeIntent('payInterest', batch.id, nidhiPayoutBatchIntentRef(makerActor, batch));
    await assert.rejects(
      approveNidhiPayoutBatch(checkerActor, batch.id, '5'.repeat(64), batchDec.id),
      /NIDHI_PAYOUT_BATCH_TAMPERED/,
    );
    const approvedBatch = await approveNidhiPayoutBatch(checkerActor, batch.id, batch.payloadHash, batchDec.id);
    assert.equal(approvedBatch.status, 'APPROVED');

    // Confirm attempt with bank evidence
    const first = approvedBatch.attempts.find((a) => a.netAmount.gt(0))!;
    // Simulate a completed export in this payout-only branch. Banking export joins the stack in the next PR.
    await prisma.nidhiPayoutAttempt.update({ where: { id: first.id }, data: { status: 'EXPORTED' } });
    await prisma.nidhiPayoutBatch.update({ where: { id: batch.id }, data: { status: 'EXPORTED' } });
    const retry = { failedAttemptId: first.id, batchKey: 'mis-retry-001', businessDate: todayStr };
    const unknown = { attemptId: first.id, result: 'UNKNOWN' as const, observedOn: todayStr, evidenceHash: 'a'.repeat(64) };
    const unknownDecision = await authorizeIntent('payInterest', first.id, nidhiPayoutOutcomeIntentRef(makerActor, unknown));
    const unknownInput = { ...unknown, decisionId: unknownDecision.id };
    await assert.rejects(recordNidhiPayoutOutcome(makerActor, unknownInput), /NIDHI_POLICY_AUTHORITY_DENIED/);
    const [observed, outcomeReplay] = await Promise.all([
      recordNidhiPayoutOutcome(checkerActor, unknownInput), recordNidhiPayoutOutcome(checkerActor, unknownInput),
    ]);
    assert.equal(observed.id, outcomeReplay.id);
    assert.equal(observed.makerId, maker.id);
    assert.equal(observed.checkerId, checker.id);
    assert.equal((await prisma.nidhiPayoutAttempt.findUniqueOrThrow({ where: { id: first.id } })).activeObligationId, first.obligationId);
    await assert.rejects(createNidhiPayoutRetryBatch(makerActor, retry), /NIDHI_PAYOUT_RETRY_NOT_AVAILABLE/);
    await assert.rejects(recordNidhiPayoutOutcome(checkerActor, { ...unknownInput, evidenceHash: 'b'.repeat(64) }),
      /NIDHI_PAYOUT_OUTCOME_CONFLICT/);

    const failed = { ...unknown, result: 'FAILED' as const, evidenceHash: 'c'.repeat(64) };
    const failedDecision = await authorizeIntent('payInterest', first.id, nidhiPayoutOutcomeIntentRef(makerActor, failed));
    await assert.rejects(recordNidhiPayoutOutcome(checkerActor, { ...failed, decisionId: unknownDecision.id }),
      /NIDHI_LEDGER_POLICY_REQUIRED/);
    const rejected = await recordNidhiPayoutOutcome(checkerActor, { ...failed, decisionId: failedDecision.id });
    assert.equal((await prisma.nidhiPayoutBatch.findUniqueOrThrow({ where: { id: batch.id } })).status, 'FAILED');
    await assert.rejects(prisma.nidhiPayoutAttemptOutcome.delete({ where: { id: rejected.id } }), /IMMUTABLE_NIDHI_PAYOUT_OUTCOME/);
    const [retryBatch, retryReplay] = await Promise.all([
      createNidhiPayoutRetryBatch(makerActor, retry), createNidhiPayoutRetryBatch(makerActor, retry),
    ]);
    assert.equal(retryBatch.id, retryReplay.id);
    await assert.rejects(createNidhiPayoutRetryBatch(makerActor, { ...retry, batchKey: 'mis-retry-other' }),
      /NIDHI_PAYOUT_RETRY_NOT_AVAILABLE/);
    const retryDecision = await authorizeIntent('payInterest', retryBatch.id, nidhiPayoutBatchIntentRef(makerActor, retryBatch));
    const retryApproved = await approveNidhiPayoutBatch(checkerActor, retryBatch.id, retryBatch.payloadHash, retryDecision.id);
    const [att] = retryApproved.attempts;
    assert.equal(att.attemptNo, 2);
    assert.equal(att.obligationId, first.obligationId);
    const obl = await prisma.nidhiPayoutObligation.findUniqueOrThrow({ where: { id: att.obligationId } });
    const payDraft = {
      kind: 'interest_paid' as const,
      subjectRef: obl.accountId ?? obl.sourceId,
      sourceRef: `payout-att-${att.id}`.slice(0, 128),
      sequence: att.attemptNo,
      businessDate: firstPayoutDate,
      components: {
        net: att.netAmount.toFixed(2),
        ...(att.taxAmount.gt(0) ? { withholding: att.taxAmount.toFixed(2) } : {}),
      },
    };
    const payDec = await authorizePosting('payInterest', payDraft);
    const payLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt2.id, postingDate: new Date(`${firstPayoutDate}T00:00:00.000Z`), reference: payDraft.sourceRef, description: 'MIS payout', debit: att.netAmount.toFixed(2), credit: '0.00' },
    });
    const confirm = () => runNidhiLedgerTransaction((tx) => confirmNidhiPayoutAttemptInTx(tx, checkerActor, matrix, {
      attemptId: att.id, businessDate: firstPayoutDate, decisionId: payDec.id, settlementLineId: payLine.id,
    }));
    const cif = await prisma.customer.findUniqueOrThrow({ where: { id: accountMember.customerId } });
    await prisma.customer.update({ where: { id: cif.id }, data: { name: 'Synthetic changed beneficiary' } });
    await assert.rejects(confirm(), /NIDHI_PAYOUT_BENEFICIARY_CHANGED/);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, sourceRef: payDraft.sourceRef } }), 0);
    await prisma.customer.update({ where: { id: cif.id }, data: { name: cif.name } });
    const [confirmed, confirmedReplay] = await Promise.all([confirm(), confirm()]);
    assert.equal(confirmed.id, confirmedReplay.id);
    assert.equal((await prisma.nidhiPayoutBatch.findUniqueOrThrow({ where: { id: retryBatch.id } })).status, 'SETTLED');
    assert.equal(confirmed.status, 'CONFIRMED');
    assert.equal((await prisma.nidhiPayoutObligation.findUniqueOrThrow({ where: { id: obl.id } })).status, 'SETTLED');

    // Bank return reinstates obligation
    const retDraft = {
      sourceRef: `payout-ret-${att.id}`.slice(0, 128),
      sequence: att.attemptNo,
      businessDate: firstPayoutDate,
      originalId: confirmed.financialEventId!,
    };
    const retDec = await authorizeIntent('correctFinancialEvent', obl.accountId ?? obl.sourceId, nidhiReversalIntentRef(makerActor, retDraft));
    const retLine = await prisma.bankStatementLine.create({
      data: { statementId: stmt2.id, postingDate: new Date(`${firstPayoutDate}T00:00:00.000Z`), reference: retDraft.sourceRef, description: 'MIS return', debit: '0.00', credit: att.netAmount.toFixed(2) },
    });
    const returned = await runNidhiLedgerTransaction((tx) => recordNidhiPayoutReturnInTx(tx, checkerActor, {
      attemptId: att.id, businessDate: firstPayoutDate, decisionId: retDec.id, settlementLineId: retLine.id, reason: 'Account closed at beneficiary bank',
    }));
    assert.equal(returned.status, 'RETURNED');
    assert.equal((await prisma.nidhiPayoutBatch.findUniqueOrThrow({ where: { id: retryBatch.id } })).status, 'RECONCILIATION_REQUIRED');
    assert.equal((await prisma.nidhiPayoutObligation.findUniqueOrThrow({ where: { id: obl.id } })).status, 'RETURNED');
    assert.ok((await listNidhiPayoutBatches(checkerActor)).length >= 1);
  });

  await t.test('05_BANK_EXPORT_RECONCILIATION_TALLY: idempotent bank export, split mismatch rejection, and Tally manifest', async () => {
    const todayStr = startOfBusinessDayUtc().toISOString().slice(0, 10);

    const firstAccount = await prisma.nidhiDepositAccount.findFirstOrThrow({ where: { ...scope, requestKey: 'mis-payout-fd-1' } });
    const openedOn = firstAccount.openedOn.toISOString().slice(0, 10);
    const splitProduct = { ...productFixture, code: 'bank-split-mis-fd', effectiveFrom: openedOn };
    const splitVersion = await proposeNidhiDepositProduct(makerActor, splitProduct);
    const publication = await authorizeIntent('publishDepositProduct', splitVersion.id,
      depositProductIntent(makerActor, splitVersion, splitProduct.code, splitProduct.kind));
    await approveNidhiDepositProduct(checkerActor, splitVersion.id, publication.id);
    const secondTerms = { openedOn, tenureMonths: firstAccount.tenureMonths, amount: '1000.00' };
    const secondQuote = await quoteNidhiDeposit(makerActor, splitProduct.code, secondTerms);
    const secondAccount = await applyNidhiDepositAccount(makerActor, {
      ...secondTerms, memberId: qualifiedMemberId, productCode: splitProduct.code,
      requestKey: 'mis-payout-fd-split', quoteHash: secondQuote.quoteHash, evidenceHash: 'c'.repeat(64),
    });
    const secondApproval = await authorizeIntent('openDeposit', secondAccount.id, depositAccountAdmissionIntent(makerActor, secondAccount));
    await approveNidhiDepositAccount(checkerActor, secondAccount.id, secondApproval.id);
    const funding = fixedDepositFundingDraft(secondAccount);
    const fundingDecision = await authorizePosting('openDeposit', funding);
    const fundingStatement = await prisma.bankStatement.findFirstOrThrow({ where: { fileName: 'mis-open.csv', bankAccountId: statement.bankAccountId } });
    const fundingLine = await prisma.bankStatementLine.create({ data: {
      statementId: fundingStatement.id, postingDate: firstAccount.openedOn, reference: funding.sourceRef,
      description: 'Synthetic split fixture funding', debit: 0, credit: secondTerms.amount,
    } });
    await fundNidhiFixedDeposit(checkerActor, matrix, secondAccount.id, fundingDecision.id, fundingLine.id);
    for (const due of secondQuote.quote.payouts.filter(({ date: dueDate }) => dueDate <= todayStr)) {
      const draft = await quoteNidhiDepositAccrual(makerActor, secondAccount.id, due.date);
      assert.ok(draft);
      await postNidhiDepositAccrual(checkerActor, matrix, secondAccount.id, due.date, (await authorizePosting('payInterest', draft)).id);
    }

    // Use the second monthly payout cutoff (todayStr) for the existing MIS FD from 04_PAYOUTS_WITHHOLDING
    const expBatch = await createNidhiPayoutBatch(makerActor, {
      batchKey: 'mis-export-batch-002', businessDate: todayStr, cutoffDate: todayStr,
    });
    // Cannot export DRAFT batch
    await assert.rejects(exportNidhiBankPayoutFile(checkerActor, expBatch.id), /NIDHI_BANK_EXPORT_BATCH_NOT_APPROVED/);

    const expDec = await authorizeIntent('payInterest', expBatch.id, nidhiPayoutBatchIntentRef(makerActor, expBatch));
    await approveNidhiPayoutBatch(checkerActor, expBatch.id, expBatch.payloadHash, expDec.id);

    const exported1 = await exportNidhiBankPayoutFile(checkerActor, expBatch.id);
    const exported2 = await exportNidhiBankPayoutFile(checkerActor, expBatch.id);
    assert.equal(exported1.id, exported2.id);
    assert.equal(exported1.fileHash, exported2.fileHash);
    assert.match(exported1.artifactBody, /NOT_FOR_BANK_UPLOAD_SYNTHETIC_SANDBOX_ONLY/);

    // Split mismatch rejected
    const attemptIds = expBatch.attempts.map(({ id }) => id);
    assert.ok(attemptIds.length > 1);
    const wrongLine = await evidence('split-mismatch-ref', '1.00', '0.00');
    await assert.rejects(quoteNidhiBankSplit(makerActor, { bankLineId: wrongLine.id, attemptIds }), /NIDHI_BANK_SPLIT_MISMATCH/);
    const exactLine = await evidence('split-exact-ref', expBatch.totalNet.toFixed(2), '0.00');
    const splitInput = { bankLineId: exactLine.id, attemptIds };
    const quote = await quoteNidhiBankSplit(makerActor, splitInput);
    const makerReview = await authorizeIntent('payInterest', quote.draft.subjectRef, quote.intentRef);
    const posting = await authorizePosting('payInterest', quote.draft);
    const execution = { ...splitInput, approvalDecisionId: makerReview.id, decisionId: posting.id };
    await assert.rejects(settleNidhiBankSplit(checkerActor, matrix, { ...execution, decisionId: makerReview.id }), /NIDHI_LEDGER_POLICY_REQUIRED/);
    assert.equal((await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: exactLine.id } })).matchedJournalLineId, null);
    assert.equal(await prisma.nidhiBankSplitMapping.count({ where: { ...scope, bankLineId: exactLine.id } }), 0);
    const [split, replay] = await Promise.all([
      settleNidhiBankSplit(checkerActor, matrix, execution),
      settleNidhiBankSplit(checkerActor, matrix, { ...execution, attemptIds: [...attemptIds].reverse() }),
    ]);
    assert.equal(split.eventId, replay.eventId);
    assert.equal(await prisma.nidhiBankSplitMapping.count({ where: { ...scope, bankLineId: exactLine.id } }), attemptIds.length);
    assert.equal(await prisma.nidhiFinancialEvent.count({ where: { ...scope, bankEvidenceId: exactLine.id } }), 1);
    assert.equal((await prisma.nidhiPayoutBatch.findUniqueOrThrow({ where: { id: expBatch.id } })).status, 'SETTLED');
    await assert.rejects(settleNidhiBankSplit(checkerActor, matrix, { ...execution, decisionId: makerReview.id }), /NIDHI_BANK_SPLIT_REPLAY_CONFLICT/);
    await assert.rejects(quoteNidhiAccrualCorrection(makerActor, {
      accountId: secondAccount.id, requestKey: 'paid-split-repost', correctionType: 'REPOST_REVERSED_ACCRUAL',
      businessDate: todayStr, valueDate: openedOn, reason: 'Synthetic paid split guard',
    }), /NIDHI_ACCRUAL_PAID_ADJUSTMENT_BLOCKED/);

    const reversal = { originalId: split.eventId, sourceRef: `payout-split-return-${split.eventId}`, sequence: 1, businessDate: todayStr };
    const returnDecision = await authorizeIntent('correctFinancialEvent', quote.draft.subjectRef, nidhiReversalIntentRef(makerActor, reversal));
    const returnLine = await evidence(reversal.sourceRef, '0.00', expBatch.totalNet.toFixed(2));
    await assert.rejects(runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, {
      ...reversal, decisionId: returnDecision.id, settlementLineId: returnLine.id,
    })), /NIDHI_BANK_SPLIT_RETURN_REQUIRED/);
    const returned = await returnNidhiBankSplit(checkerActor, {
      eventId: split.eventId, businessDate: todayStr, settlementLineId: returnLine.id, decisionId: returnDecision.id,
    });
    assert.equal((await prisma.nidhiFinancialEvent.findUniqueOrThrow({ where: { id: returned.eventId } })).reversesEventId, split.eventId);
    assert.equal(await prisma.nidhiPayoutAttempt.count({ where: { ...scope, splitSettlementEventId: split.eventId, status: 'RETURNED' } }), attemptIds.length);

    // Tally export manifest (scoped to last month's payout date to avoid today's 10^16 overflow test fixture)
    const tallyDate = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, date.getUTCDate())).toISOString().slice(0, 10);
    const legacyVoucher = await prisma.journalEntry.create({ data: {
      ...scope, entryDate: new Date(tallyDate), sourceType: 'manual', createdById: maker.id,
      narration: 'Legacy voucher outside the Nidhi export',
      totalDebit: '1.00', totalCredit: '1.00',
      lines: { create: [
        { accountId: chart.get(accounts.branch_cash)!, debit: '1.00', lineNo: 1 },
        { accountId: chart.get(accounts.fd_liability)!, credit: '1.00', lineNo: 2 },
      ] },
    } });
    const manifest = await exportNidhiTallyManifest(checkerActor, { from: tallyDate, to: tallyDate });
    assert.equal((manifest.xmlPayload.match(/<VOUCHER /g) ?? []).length, manifest.voucherCount);
    assert.equal((manifest.voucherIdsJson as string[]).length, manifest.voucherCount);
    assert.equal((manifest.sourceEventIdsJson as string[]).length, manifest.voucherCount);
    assert.ok(!(manifest.voucherIdsJson as string[]).includes(legacyVoucher.id));
    assert.doesNotMatch(manifest.xmlPayload, /Legacy voucher outside the Nidhi export/);
    await assert.rejects(exportNidhiTallyManifest(checkerActor, { from: tallyDate, to: tallyDate, ledgerVersion: 'unexpected-version' }),
      /NIDHI_TALLY_LEDGER_VERSION_CONFLICT/);
    assert.equal(manifest.totalDebit.toFixed(2), manifest.totalCredit.toFixed(2));
    assert.ok(manifest.voucherCount > 0);
    const manifestReplay = await exportNidhiTallyManifest(checkerActor, { from: tallyDate, to: tallyDate });
    assert.equal(manifestReplay.id, manifest.id);

    const summary = await listNidhiBankAndTallySummaries(checkerActor);
    assert.ok(summary.bankExports.length >= 1);
    assert.ok(summary.tallyManifests.length >= 1);
  });

  await t.test('06_SHARE_LIFECYCLE: controlled certificate, share transfer, exit obligation block, and dividend declaration', async () => {
    const todayStr = startOfBusinessDayUtc().toISOString().slice(0, 10);
    const allotment = await prisma.nidhiShareAllotment.findFirstOrThrow({
      where: { ...scope, memberProfileId: qualifiedMemberId },
    });

    // 1. Controlled certificate issue & reprint (supersedes original without creating shares)
    const cert1 = await issueOrReprintNidhiShareCertificate(checkerActor, {
      allotmentId: allotment.id, serialNumber: 'CERT-0001', templateVersion: 'v1',
    });
    assert.equal(cert1.status, 'ACTIVE');
    const cert2 = await issueOrReprintNidhiShareCertificate(checkerActor, {
      allotmentId: allotment.id, serialNumber: 'CERT-0002', templateVersion: 'v1', supersedesId: cert1.id,
    });
    assert.equal(cert2.status, 'ACTIVE');
    assert.equal((await prisma.nidhiShareCertificate.findUniqueOrThrow({ where: { id: cert1.id } })).status, 'SUPERSEDED');

    assert.equal((await issueOrReprintNidhiShareCertificate(checkerActor, {
      allotmentId: allotment.id, serialNumber: 'CERT-0002', templateVersion: 'v1', supersedesId: cert1.id,
    })).id, cert2.id);
    await assert.rejects(issueOrReprintNidhiShareCertificate(checkerActor, {
      allotmentId: allotment.id, serialNumber: 'CERT-0002', templateVersion: 'v2', supersedesId: cert1.id,
    }), /NIDHI_SHARE_CERTIFICATE_REQUEST_CONFLICT/);
    await assert.rejects(issueOrReprintNidhiShareCertificate(checkerActor, {
      allotmentId: allotment.id, serialNumber: 'CERT-0003', templateVersion: 'v1',
    }), /NIDHI_SHARE_CERTIFICATE_ALREADY_ACTIVE/);

    const qualified = await prisma.nidhiMemberProfile.findFirstOrThrow({ where: { ...scope, id: qualifiedMemberId } });
    await prisma.customer.update({ where: { id: qualified.customerId }, data: { pan: 'ABCDE1234F' } });
    const blockedExit = {
      memberProfileId: qualifiedMemberId, requestKey: 'exit-blocked-001', exitType: 'VOLUNTARY_EXIT' as const,
      evidenceHash: '7'.repeat(64),
    };
    await assert.rejects(executeNidhiMemberExit(checkerActor, { ...blockedExit, decisionId: 'exit-dec-1' }),
      /NIDHI_LEDGER_POLICY_REQUIRED/);
    const blockedDecision = await authorizeIntent('exitMembership', qualifiedMemberId, memberExitIntentRef(makerActor, blockedExit));
    await assert.rejects(executeNidhiMemberExit(checkerActor, { ...blockedExit, decisionId: blockedDecision.id }),
      /NIDHI_MEMBER_EXIT_BLOCKED_ACTIVE_DEPOSITS/);

    // 3. Historical deposits cannot supply a proven inception baseline.
    // Keep that transfer blocked and exercise a separately eligible member's transfer.
    const activeTerms = await prisma.nidhiShareTerms.findFirstOrThrow({
      where: { tenantId, appType, approvedAt: { not: null } },
      orderBy: { approvedAt: 'desc' },
    });
    const admit = async (suffix: '2' | '3', pan: string) => {
      const cif = await prisma.customer.create({ data: {
        ...scope, customerCode: `NC-MEM${suffix}`, name: `Synthetic member ${suffix}`,
        phone: `900000009${suffix}`, pan, kycStatus: 'verified', kycVerifiedAt: new Date(), kycVerifiedById: checker.id,
      } });
      await prisma.kycDocument.create({ data: {
        customerId: cif.id, docType: 'aadhaar', fileName: 'kyc.pdf', filePath: 'synthetic/kyc.pdf',
      } });
      const member = await submitNidhiMembership(makerActor, {
        customerId: cif.id, memberNumber: `nm-000${suffix}`, applicantType: 'individual',
        dateOfBirth: '1990-01-01', evidenceHash: '8'.repeat(64),
      });
      const decision = await authorizeIntent('admitMember', member.id, memberAdmissionIntent(makerActor, member, activeTerms));
      return approveNidhiMembership(checkerActor, member.id, decision.id);
    };
    const m2 = await admit('2', 'BBCDE1234F');
    const m3 = await admit('3', 'CBCDE1234F');

    const xferInput = {
      requestKey: 'xfer-001',
      fromMemberId: qualifiedMemberId,
      toMemberId: m2.id,
      shares: 1,
      reason: 'Voluntary partial transfer',
    };
    const xferDec = await authorizeIntent('transferShares', qualifiedMemberId, shareTransferIntentRef(makerActor, xferInput));
    await assert.rejects(
      executeNidhiShareTransfer(checkerActor, { ...xferInput, decisionId: xferDec.id }),
      /NIDHI_SHARE_TRANSFER_BASELINE_MISSING/,
    );
    assert.equal(await prisma.nidhiShareTransfer.count({ where: { ...scope, requestKey: xferInput.requestKey } }), 0);
    assert.equal((await prisma.nidhiShareCertificate.findUniqueOrThrow({ where: { id: cert2.id } })).status, 'ACTIVE');

    const exit = {
      memberProfileId: m2.id, requestKey: 'exit-clear-001', exitType: 'VOLUNTARY_EXIT' as const,
      evidenceHash: '9'.repeat(64),
    };
    const exitDecision = await authorizeIntent('exitMembership', m2.id, memberExitIntentRef(makerActor, exit));
    await assert.rejects(executeNidhiMemberExit(makerActor, { ...exit, decisionId: exitDecision.id }), /NIDHI_POLICY_AUTHORITY_DENIED/);
    const crossBranchCif = await prisma.customer.create({ data: {
      tenantId, appType, branchId: south.id, customerCode: 'OTHER-BRANCH-EXIT', name: 'Synthetic linked CIF',
      phone: '9000000055', pan: 'BBCDE1234F', kycStatus: 'verified', kycVerifiedAt: new Date(), kycVerifiedById: checker.id,
    } });
    const crossBranchLoan = await prisma.loan.create({ data: {
      tenantId, appType, branchId: south.id, customerId: crossBranchCif.id, loanCode: 'EXIT-OTHER-BRANCH',
      principal: '100.00', totalPayable: '100.00', interestRate: 0,
      deduction: '0.00', disbursed: '100.00', frequency: 'monthly', startDate: date,
      perInstalment: '100.00', penaltyRate: '0.00', totalInstalments: 1, tenure: 1, status: 'active',
    } });
    await assert.rejects(executeNidhiMemberExit(checkerActor, { ...exit, decisionId: exitDecision.id }),
      /NIDHI_MEMBER_EXIT_BLOCKED_ACTIVE_LOANS/);
    assert.equal((await prisma.nidhiMemberProfile.findUniqueOrThrow({ where: { id: m2.id } })).membershipStatus, 'approved');
    await prisma.loan.update({ where: { id: crossBranchLoan.id }, data: { status: 'closed' } });

    const supplemental = await requestNidhiShares(makerActor, {
      memberId: m3.id, shareCount: 1, idempotencyKey: 'supplemental-dividend-share',
    });
    const funding = shareSubscriptionDraft(supplemental, todayStr);
    const fundingDecision = await authorizePosting('allotShares', funding);
    const fundingLine = await evidence(funding.sourceRef, '0.00', supplemental.totalAmount.toFixed(2));
    await postNidhiShareSubscription(checkerActor, matrix, supplemental.id, todayStr, fundingDecision.id, fundingLine.id);
    const resolution = 'b'.repeat(64);
    const allotmentDecision = await authorizePosting('allotShares', shareAllotmentDraft(supplemental, todayStr, resolution));
    const supplementalAllotment = await allotNidhiShares(checkerActor, matrix, supplemental.id, todayStr, resolution, allotmentDecision.id);
    await issueOrReprintNidhiShareCertificate(checkerActor, { allotmentId: supplementalAllotment.id, serialNumber: 'CERT-SUPPLEMENTAL', templateVersion: 'v1' });
    const eligibleTransfer = { ...xferInput, requestKey: 'xfer-proven-001', fromMemberId: m3.id };
    const eligibleDecision = await authorizeIntent('transferShares', m3.id, shareTransferIntentRef(makerActor, eligibleTransfer));
    const transfer = await executeNidhiShareTransfer(checkerActor, { ...eligibleTransfer, decisionId: eligibleDecision.id });
    assert.equal(transfer.makerId, maker.id);
    assert.equal((await executeNidhiShareTransfer(checkerActor, { ...eligibleTransfer, decisionId: eligibleDecision.id })).id, transfer.id);
    await assert.rejects(executeNidhiShareTransfer(checkerActor, { ...eligibleTransfer, shares: 2, decisionId: eligibleDecision.id }),
      /NIDHI_SHARE_TRANSFER_REQUEST_CONFLICT/);

    const fyCode = dividendFiscalYearForDate(todayStr);
    const dividendTerms = { fyCode, resolutionRef: 'br-2026-01', recordDate: todayStr, businessDate: todayStr,
      distributableProfit: '1000.00', dividendRatePct: '10.000000', statutoryCapPct: '25.000000',
      faceValue: '10.00', evidenceHash: 'c'.repeat(64) };
    await assert.rejects(quoteNidhiDividend(makerActor, { ...dividendTerms, dividendRatePct: '30.000000' }),
      /NIDHI_DIVIDEND_CAP_EXCEEDED/);
    await assert.rejects(quoteNidhiDividend(makerActor, dividendTerms), /NIDHI_DIVIDEND_PROFIT_UNVERIFIED/);
    dividendTerms.evidenceHash = await seedCertifiedDividendFacts(makerActor, checkerActor, todayStr, dividendTerms.distributableProfit, dividendTerms.resolutionRef);
    const dividend = await quoteNidhiDividend(makerActor, dividendTerms);
    assert.deepEqual(new Map(dividend.entitlements.map((row) => [row.memberProfileId, row.grossAmount])),
      new Map([[qualifiedMemberId, '10.00'], [m2.id, '1.00']]));
    const termsDecision = await authorizeIntent('payDividend', dividendTerms.resolutionRef, dividend.intentRef);
    const posting = await authorizePosting('payDividend', {
      kind: 'dividend_declared', subjectRef: dividendTerms.resolutionRef,
      sourceRef: `div-decl-${fyCode.toLowerCase()}-${dividendTerms.resolutionRef}`, sequence: 1,
      businessDate: todayStr, components: { gross: dividend.totalGross },
    });
    const declaration = { ...dividendTerms, termsDecisionId: termsDecision.id, decisionId: posting.id };
    await assert.rejects(declareNidhiDividend(checkerActor, matrix, { ...declaration, distributableProfit: '999.00' }),
      /NIDHI_DIVIDEND_REQUEST_CONFLICT/);
    const [declared, dividendReplay] = await Promise.all([
      declareNidhiDividend(checkerActor, matrix, declaration), declareNidhiDividend(checkerActor, matrix, declaration),
    ]);
    assert.equal(declared.id, dividendReplay.id);
    assert.equal(declared.makerId, maker.id);
    assert.equal(declared.checkerId, checker.id);
    assert.equal(declared.totalGross.toFixed(2), '11.00');
    assert.deepEqual(declared.entitlements, dividend.entitlements);
    await assert.rejects(prisma.nidhiDividendDeclaration.update({ where: { id: declared.id }, data: { totalGross: '1.00' } }),
      /IMMUTABLE_NIDHI_DIVIDEND_DECLARATION/);

    const dividendPayment = { declarationId: declared.id, memberProfileId: qualifiedMemberId,
      batchKey: 'dividend-member-payment', businessDate: todayStr, taxAmount: '2.00', evidenceHash: 'd'.repeat(64) };
    const beforeDividendBatches = await prisma.nidhiPayoutBatch.count({ where: scope });
    const beforeDividendObligations = await prisma.nidhiPayoutObligation.count({ where: scope });
    await assert.rejects(createNidhiDividendPayoutBatch(makerActor, dividendPayment), /NIDHI_DIVIDEND_TAX_POLICY_REQUIRED/);
    assert.equal(await prisma.nidhiPayoutBatch.count({ where: scope }), beforeDividendBatches);
    assert.equal(await prisma.nidhiPayoutObligation.count({ where: scope }), beforeDividendObligations);
    // Historical dividend obligations remain payable. The production-facing service cannot create one without a reviewed tax policy.
    const batch = await seedExistingDividendBatch(makerActor, dividendPayment);
    const repeatedBatch = await createNidhiDividendPayoutBatch(makerActor, dividendPayment);
    assert.equal(batch.id, repeatedBatch.id);
    assert.equal(batch.totalNet.toFixed(2), '8.00');
    await assert.rejects(createNidhiDividendPayoutBatch(makerActor, { ...dividendPayment, taxAmount: '0.00' }),
      /NIDHI_PAYOUT_BATCH_CONFLICT/);
    await assert.rejects(createNidhiDividendPayoutBatch(makerActor, { ...dividendPayment, batchKey: 'duplicate-dividend' }),
      /NIDHI_DIVIDEND_TAX_POLICY_REQUIRED/);
    const batchApproval = await authorizeIntent('payDividend', batch.id, nidhiPayoutBatchIntentRef(makerActor, batch));
    await approveNidhiPayoutBatch(checkerActor, batch.id, batch.payloadHash, batchApproval.id);
    const attempt = batch.attempts[0];
    const payDraft = { kind: 'dividend_paid' as const, subjectRef: declared.id, sourceRef: `payout-att-${attempt.id}`,
      sequence: attempt.attemptNo, businessDate: todayStr, components: { net: '8.00', withholding: '2.00' } };
    const paymentDecision = await authorizePosting('payDividend', payDraft);
    const paymentLine = await evidence(payDraft.sourceRef, '8.00', '0.00');
    const confirmation = { attemptId: attempt.id, businessDate: todayStr,
      decisionId: paymentDecision.id, settlementLineId: paymentLine.id };
    const confirm = () => runNidhiLedgerTransaction((tx) => confirmNidhiPayoutAttemptInTx(tx, checkerActor, matrix, confirmation));
    await assert.rejects(confirm(), /NIDHI_PAYOUT_ATTEMPT_STATE/);
    await exportNidhiBankPayoutFile(checkerActor, batch.id);
    const [paid, samePayment] = await Promise.all([confirm(), confirm()]);
    assert.equal(paid.financialEventId, samePayment.financialEventId);
    assert.deepEqual(await reconcileNidhiDividendDeclaration(checkerActor, declared.id),
      { declaredGross: '11.00', outstandingGross: '1.00', confirmedNet: '8.00', confirmedTax: '2.00' });
    const returnDraft = { originalId: paid.financialEventId!, sourceRef: `payout-ret-${attempt.id}`,
      sequence: attempt.attemptNo, businessDate: todayStr };
    const returnDecision = await authorizeIntent('correctFinancialEvent', declared.id, nidhiReversalIntentRef(makerActor, returnDraft));
    const returnLine = await evidence(returnDraft.sourceRef, '0.00', '8.00');
    const returned = { ...returnDraft, decisionId: returnDecision.id, settlementLineId: returnLine.id };
    await assert.rejects(runNidhiLedgerTransaction((tx) => reverseNidhiSandboxEventInTx(tx, checkerActor, returned)),
      /NIDHI_DIVIDEND_REVERSAL_REVIEW_REQUIRED/);
    await runNidhiLedgerTransaction((tx) => recordNidhiPayoutReturnInTx(tx, checkerActor,
      { ...returned, attemptId: attempt.id, reason: 'Synthetic bank return' }));
    assert.deepEqual(await reconcileNidhiDividendDeclaration(checkerActor, declared.id),
      { declaredGross: '11.00', outstandingGross: '11.00', confirmedNet: '0.00', confirmedTax: '0.00' });

    const returning = { ...xferInput, requestKey: 'xfer-return-001', fromMemberId: m2.id, toMemberId: qualifiedMemberId };
    const returningDecision = await authorizeIntent('transferShares', m2.id, shareTransferIntentRef(makerActor, returning));
    await executeNidhiShareTransfer(checkerActor, { ...returning, decisionId: returningDecision.id });
    await assert.rejects(executeNidhiMemberExit(checkerActor, { ...exit, decisionId: exitDecision.id }),
      /NIDHI_MEMBER_EXIT_BLOCKED_PENDING_DIVIDEND/);
    const clearExit = { ...exit, memberProfileId: m3.id };
    const clearDecision = await authorizeIntent('exitMembership', m3.id, memberExitIntentRef(makerActor, clearExit));
    await assert.rejects(executeNidhiMemberExit(checkerActor, { ...clearExit, decisionId: clearDecision.id }), /NIDHI_MEMBER_EXIT_MINIMUM_MEMBER_COUNT_BLOCKED/);
    // Seed distinct synthetic legal members to exercise the permitted exit boundary at 201.
    const activeMembers = await prisma.nidhiMemberProfile.count({ where: { tenantId, appType, membershipStatus: 'approved' } });
    const extra = Array.from({ length: 201 - activeMembers }, (_, index) => {
      const suffix = String(index).padStart(4, '0');
      return { id: `floor-cif-${suffix}`, customerCode: `FLOOR-${suffix}`, name: `Synthetic floor member ${suffix}`, phone: `98765${suffix}0`, pan: `ZTEST${suffix}A` };
    });
    await prisma.customer.createMany({ data: extra.map((customer) => ({ ...scope, ...customer, kycStatus: 'verified', kycVerifiedAt: new Date(), kycVerifiedById: checker.id })) });
    await prisma.nidhiMemberProfile.createMany({ data: extra.map((customer) => ({ ...scope, customerId: customer.id, memberNumber: customer.customerCode, membershipStatus: 'approved', dateOfBirth: new Date('1990-01-01'), evidenceHash: 'f'.repeat(64), makerId: maker.id, checkerId: checker.id })) });
    const [exited, replay] = await Promise.all([
      executeNidhiMemberExit(checkerActor, { ...clearExit, decisionId: clearDecision.id }),
      executeNidhiMemberExit(checkerActor, { ...clearExit, decisionId: clearDecision.id }),
    ]);
    assert.equal(exited.id, replay.id);
    assert.equal(exited.makerId, maker.id);
    assert.equal(exited.checkerId, checker.id);
    assert.equal((await prisma.nidhiMemberProfile.findUniqueOrThrow({ where: { id: m3.id } })).membershipStatus, 'exited');
    await assert.rejects(executeNidhiMemberExit(checkerActor, { ...clearExit, decisionId: clearDecision.id, evidenceHash: 'a'.repeat(64) }),
      /NIDHI_MEMBER_EXIT_REQUEST_CONFLICT/);

    const lifecycle = await listNidhiShareLifecycle(checkerActor);
    assert.ok(lifecycle.certificates.length >= 2);
    assert.ok(lifecycle.transfers.length >= 1);
    assert.ok(lifecycle.dividends.length >= 1);
  });
});
