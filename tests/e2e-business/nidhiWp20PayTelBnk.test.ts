import assert from 'node:assert/strict';
import { test } from 'node:test';
import './helpers/apiClient';
import prisma from '../../lib/db';
import { startOfBusinessDayUtc } from '../../lib/businessTime';
import {
  buildSandboxLedgerMatrixSummary,
  ensureNidhiSandboxCoaAndPeriodInTx,
} from '../../lib/nidhi/activation';
import {
  approveBankAccountRegistration,
  approveBankReconciliationClose,
  listBankGovernanceData,
  manualMatchBankStatementLine,
  proposeBankAccountRegistration,
  proposeBankReconciliationClose,
} from '../../lib/nidhi/banking/bankGovernance';
import { getNidhiEdition, NIDHI_APP_TYPE } from '../../lib/nidhi/edition';
import { previewNidhiSyntheticStatement, stageNidhiSyntheticStatement } from '../../lib/nidhi/banking/syntheticStatements';
import { openNidhiTellerSessionInTx, requireOpenTellerSessionInTx } from '../../lib/nidhi/teller';
import { assertNoUnresolvedCashTransfersInTx } from '../../lib/nidhi/tellerCustodyOps';
import {
  actOnVaultDrawerTransfer,
  listTellerCustodyOps,
  logReceiptReprint,
  proposeVaultDrawerTransfer,
  recordOfflineCollectionException,
  resolveOfflineCollectionException,
} from '../../lib/nidhi/tellerCustodyOps';

test('WP20 PAY, TEL & BNK migrated MySQL suite: bank accounts, recon close, cash transfers, receipt reprint & offline exceptions', async (t) => {
  const edition = getNidhiEdition();
  assert.ok(edition);
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.tenant.count(), 0, 'The sandbox must be empty before seeding.');

  const tenantId = edition.tenantId;
  const appType = NIDHI_APP_TYPE;
  await prisma.tenant.create({ data: { id: tenantId, name: 'WP20 Nidhi Co', slug: 'wp20-nidhi' } });
  await prisma.tenantSubscription.create({
    data: { tenantId, enabledModules: '["microlending"]', premiumAccountingEnabled: true },
  });
  const checker = await prisma.user.create({
    data: { tenantId, appType, role: 'superadmin', name: 'WP20 Checker', username: 'wp20-checker', phone: '0000001001' },
  });
  const branchA = await prisma.branch.create({
    data: { tenantId, name: 'Branch A', code: 'BR-A', superadminId: checker.id, enabledModules: '["microlending"]' },
  });
  const scope = { tenantId, appType, branchId: branchA.id };
  const maker = await prisma.user.create({
    data: { ...scope, role: 'admin', name: 'WP20 Maker', username: 'wp20-maker', phone: '0000001002' },
  });
  const makerActor = { ...scope, role: maker.role, userId: maker.id };
  const checkerActor = { ...scope, role: checker.role, userId: checker.id };
  process.env.NIDHI_POLICY_MAKER_ID = maker.id;
  process.env.NIDHI_POLICY_CHECKER_ID = checker.id;

  const today = startOfBusinessDayUtc();
  const todayIso = today.toISOString().slice(0, 10);
  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType, today));
  const { matrix, sha256 } = buildSandboxLedgerMatrixSummary();
  process.env.NIDHI_SANDBOX_LEDGER_MATRIX_SHA256 = sha256;

  await t.test('BNK-001/003/005: bank account masking + maker-checker, manual line match, and recon close', async () => {
    const acct = await proposeBankAccountRegistration(makerActor, {
      ownerType: 'HOUSE_BANK',
      bankName: 'State Bank of India',
      branchName: 'Chennai Main',
      ifscCode: 'SBIN0000800',
      accountNumber: '109876543210',
      accountHolderName: 'WP20 Nidhi Co',
      ownershipEvidenceHash: 'a'.repeat(64),
    });
    assert.equal(acct.maskedAccountNumber, 'XXXXXXXX3210');

    await assert.rejects(
      () => approveBankAccountRegistration(makerActor, acct.id),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );
    const approvedAcct = await approveBankAccountRegistration(checkerActor, acct.id);
    assert.equal(approvedAcct.status, 'APPROVED');

    const bankCoa = await prisma.account.findFirstOrThrow({
      where: { tenantId, classType: 'asset' },
    });
    const bankAcct = await prisma.bankAccount.create({
      data: {
        tenantId,
        appType,
        branchId: branchA.id,
        name: 'SBI Main',
        bankName: 'State Bank of India',
        accountNo: '109876543210',
        ifsc: 'SBIN0000800',
        ledgerAccountId: bankCoa.id,
        openingBalance: 100000,
        openingAsOf: today,
      },
    });
    const stmt = await prisma.bankStatement.create({
      data: {
        bankAccountId: bankAcct.id,
        fileName: 'wp20-stmt.csv',
        fileFormat: 'CSV',
        statementFrom: today,
        statementTo: today,
        openingBalance: 100000,
        closingBalance: 125000,
        importedById: maker.id,
        status: 'imported',
      },
    });
    const line = await prisma.bankStatementLine.create({
      data: {
        statementId: stmt.id,
        postingDate: today,
        debit: 0,
        credit: 25000,
        reference: 'UTR-WP20-1',
        description: 'Manual deposit',
        status: 'unmatched',
      },
    });
    const offsetCoa = await prisma.account.findFirstOrThrow({
      where: { tenantId, id: { not: bankCoa.id } },
    });
    const postedJe = await prisma.journalEntry.create({
      data: {
        tenantId,
        appType,
        branchId: branchA.id,
        entryNo: 'JV-WP20-MATCH-1',
        entryDate: today,
        narration: 'Manual bank deposit match fixture',
        status: 'posted',
        sourceType: 'manual_journal',
        voucherType: 'Receipt',
        totalDebit: 25000,
        totalCredit: 25000,
        createdById: maker.id,
        approvedById: checker.id,
        approvedAt: today,
        lines: {
          create: [
            { accountId: bankCoa.id, debit: 25000, credit: 0, lineNo: 1 },
            { accountId: offsetCoa.id, debit: 0, credit: 25000, lineNo: 2 },
          ],
        },
      },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    const bankDebitLine = postedJe.lines[0];
    await assert.rejects(
      () =>
        manualMatchBankStatementLine(checkerActor, {
          lineId: line.id,
          targetType: 'BANK_CHARGE',
          targetRef: 'CHG-WP20-1',
          reason: 'Missing journal line must fail closed',
        }),
      /NIDHI_BANK_MATCH_JOURNAL_LINE_REQUIRED/,
    );
    const matched = await manualMatchBankStatementLine(checkerActor, {
      lineId: line.id,
      journalLineId: bankDebitLine.id,
      targetType: 'BANK_CHARGE',
      targetRef: 'CHG-WP20-1',
      reason: 'Bank interest credit matched manually',
    });
    assert.equal(matched.status, 'matched');
    assert.equal(matched.matchedJournalLineId, bankDebitLine.id);

    await assert.rejects(
      () =>
        proposeBankReconciliationClose(makerActor, {
          bankAccountId: acct.id,
          periodEndDate: todayIso,
          openingBalance: '100000.00',
          matchedCredits: '25000.00',
          matchedDebits: '10000.00',
          statementEndingBalance: '120000.00',
          unmatchedLineIds: [],
          evidenceHash: 'b'.repeat(64),
        }),
      /NIDHI_BANK_RECON_VARIANCE_UNBALANCED/,
    );

    const recon = await proposeBankReconciliationClose(makerActor, {
      bankAccountId: acct.id,
      periodEndDate: todayIso,
      openingBalance: '100000.00',
      matchedCredits: '25000.00',
      matchedDebits: '10000.00',
      statementEndingBalance: '115000.00',
      unmatchedLineIds: [],
      evidenceHash: 'b'.repeat(64),
    });
    const closedRecon = await approveBankReconciliationClose(checkerActor, recon.id);
    assert.equal(closedRecon.status, 'CLOSED');

    const data = await listBankGovernanceData(tenantId);
    assert.equal(data.bankAccounts.length, 1);
    assert.equal(data.reconciliations.length, 1);
  });

  await t.test('AC-BNK-002-01 rejects malformed rows and stages an identical file once', async () => {
    const bankCoa = await prisma.account.findFirstOrThrow({ where: { tenantId, code: matrix.accounts.bank_account } });
    const account = await prisma.bankAccount.create({
      data: {
        ...scope, name: 'Statement validation', bankName: 'Synthetic bank', accountNo: '99900020',
        ledgerAccountId: bankCoa.id, openingBalance: '100.00', openingAsOf: today,
      },
    });
    const header = 'date,reference,debit,credit';
    const row = `${todayIso},validation-credit,0.00,25.00`;
    const input = {
      bankAccountId: account.id, from: todayIso, to: todayIso, openingBalance: '100.00',
      closingBalance: '125.00', csv: `${header}\n${row}`,
    };
    await assert.rejects(
      previewNidhiSyntheticStatement(makerActor, { ...input, csv: `invalid-header\n${row}` }),
      /NIDHI_BANK_STATEMENT_FORMAT/,
    );
    await assert.rejects(
      previewNidhiSyntheticStatement(makerActor, { ...input, csv: `${header}\n${row}\n${row}`, closingBalance: '150.00' }),
      /NIDHI_BANK_STATEMENT_ROW/,
    );
    const preview = await previewNidhiSyntheticStatement(makerActor, input);
    const staged = await stageNidhiSyntheticStatement(makerActor, input, preview.fileHash);
    assert.equal((await stageNidhiSyntheticStatement(makerActor, input, preview.fileHash)).id, staged.id);
    assert.equal(await prisma.bankStatementLine.count({ where: { statementId: staged.id } }), 1);
  });

  await t.test('AC-TEL-001-01 and AC-TEL-001-02: opening requires a scoped teller and reuses the active session', async () => {
    await assert.rejects(
      prisma.$transaction((tx) => requireOpenTellerSessionInTx(tx, checkerActor, todayIso)),
      /NIDHI_TELLER_SESSION_NOT_OPEN/,
    );
    await assert.rejects(
      prisma.$transaction((tx) => openNidhiTellerSessionInTx(tx, checkerActor, {
        businessDate: todayIso, tellerUserId: 'missing-teller', openingBalance: '500.00',
      })),
      /NIDHI_TELLER_NOT_AUTHORIZED/,
    );
    const open = () => prisma.$transaction((tx) => openNidhiTellerSessionInTx(tx, checkerActor, {
      businessDate: todayIso, tellerUserId: checker.id, openingBalance: '500.00',
    }));
    const session = await open();
    assert.equal(session.openingBalance.toFixed(2), '500.00');
    assert.equal((await open()).id, session.id);
    assert.equal(await prisma.nidhiTellerSession.count({ where: { ...scope, status: 'OPEN' } }), 1);
  });

  await t.test('TEL-003/005 & PAY-004/006: cash transfer dual acknowledgment, day-close block, receipt reprint audit & offline exceptions', async () => {
    const xfer = await proposeVaultDrawerTransfer(makerActor, {
      transferRef: 'XFER-WP20-01',
      direction: 'VAULT_TO_DRAWER',
      fromHolderId: maker.id,
      toHolderId: checker.id,
      amount: '15000.00',
      businessDate: todayIso,
      notes: 'Morning teller float',
    });
    assert.equal(xfer.status, 'PENDING_ACCEPTANCE');

    await assert.rejects(
      () =>
        prisma.$transaction((tx) => assertNoUnresolvedCashTransfersInTx(tx, tenantId, todayIso)),
      /NIDHI_UNRESOLVED_CASH_TRANSFERS_REMAIN/,
    );

    await assert.rejects(
      () =>
        actOnVaultDrawerTransfer(makerActor, {
          transferRef: 'XFER-WP20-01',
          decision: 'ACCEPT',
        }),
      /NIDHI_POLICY_AUTHORITY_DENIED/,
    );

    const rejected = await actOnVaultDrawerTransfer(checkerActor, {
      transferRef: 'XFER-WP20-01',
      decision: 'REJECT',
      reason: 'Shortage of 500 note bundle',
    });
    assert.equal(rejected.status, 'REJECTED');

    const returned = await actOnVaultDrawerTransfer(makerActor, {
      transferRef: 'XFER-WP20-01',
      decision: 'ACKNOWLEDGE_RETURN',
    });
    assert.equal(returned.status, 'RETURNED_ACKNOWLEDGED');

    await prisma.$transaction((tx) => assertNoUnresolvedCashTransfersInTx(tx, tenantId, todayIso));

    const exc = await recordOfflineCollectionException(makerActor, {
      exceptionId: 'EXC-WP20-01',
      channelRef: 'UPI-UNMATCHED-991',
      amount: '1200.00',
      reason: 'Customer UTR not in imported statement',
    });
    assert.equal(exc.status, 'OPEN');

    const resolved = await resolveOfflineCollectionException(checkerActor, {
      exceptionId: 'EXC-WP20-01',
      status: 'RESOLVED',
      resolutionNote: 'Matched in T+1 statement cycle',
    });
    assert.equal(resolved.status, 'RESOLVED');

    const customer = await prisma.customer.create({
      data: {
        ...scope,
        customerCode: 'CUST-WP20-1',
        name: 'WP20 Member',
        phone: '9999900020',
        address: 'Chennai',
        status: 'active',
      },
    });
    const receipt = await prisma.nidhiCollectionReceipt.create({
      data: {
        ...scope,
        memberProfileId: customer.id,
        customerId: customer.id,
        collectorId: maker.id,
        receiptRef: 'RCPT-WP20-01',
        requestId: 'req-wp20-1',
        collectionDate: today,
        paymentMode: 'cash',
        totalAmount: 1500,
        intentHash: 'c'.repeat(64),
        status: 'POSTED',
      },
    });

    const rep1 = await logReceiptReprint(makerActor, receipt.id, 'Member requested duplicate slip');
    const rep2 = await logReceiptReprint(checkerActor, receipt.id, 'Audit file copy');
    assert.equal(rep1.reprintCount, 1);
    assert.equal(rep2.reprintCount, 2);

    const ops = await listTellerCustodyOps(scope);
    assert.equal(ops.cashTransfers.length, 1);
    assert.deepEqual(ops.offlineExceptions, [resolved]);
    assert.equal(resolved.createdById, maker.id);
    assert.equal(resolved.resolvedById, checker.id);
    assert.equal(resolved.amount, '1200.00');
    assert.equal(resolved.resolutionNote, 'Matched in T+1 statement cycle');
    assert.equal((await listTellerCustodyOps({ ...scope, branchId: 'another-branch' })).offlineExceptions.length, 0);
    assert.equal((await listTellerCustodyOps({ ...scope, branchId: 'another-branch' })).cashTransfers.length, 0);
    await assert.rejects(
      () => resolveOfflineCollectionException(checkerActor, {
        exceptionId: exc.exceptionId, status: 'REJECTED', resolutionNote: 'Invalid second decision',
      }),
      /NIDHI_OFFLINE_EXCEPTION_ALREADY_DECIDED/,
    );
  });
});
