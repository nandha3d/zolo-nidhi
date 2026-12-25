import { createHash, randomUUID } from 'node:crypto';
import prisma from '../../../lib/db';
import { ensureNidhiSandboxCoaAndPeriodInTx } from '../../../lib/nidhi/activation';
import { NIDHI_APP_TYPE } from '../../../lib/nidhi/edition';
import { buildVerifiedSourceRegister } from '../../../lib/nidhi/regulatorySourceCatalogue';

function sha(val: string) {
  return createHash('sha256').update(val).digest('hex');
}

export async function seedPhase1MultiBranchBaseline(params: {
  tenantId: string;
  brHoId: string;
  brSecondId: string;
  makerId: string;
  checkerId: string;
  businessDate: string;
  lastWorkingDay: string;
  sourceRegister?: ReturnType<typeof buildVerifiedSourceRegister>;
}) {
  const { tenantId, brHoId, brSecondId, makerId, checkerId, businessDate, lastWorkingDay } = params;
  const appType = NIDHI_APP_TYPE;
  const refDt = new Date(`${lastWorkingDay}T00:00:00.000Z`);
  const bizDt = new Date(`${businessDate}T00:00:00.000Z`);
  const matDt = new Date('2027-10-30T00:00:00.000Z');
  const matStr = matDt.toISOString().slice(0, 10);

  await prisma.$transaction((tx) => ensureNidhiSandboxCoaAndPeriodInTx(tx, tenantId, appType));

  await prisma.nidhiLedgerDay.createMany({
    data: [
      { tenantId, appType, branchId: brHoId, businessDate: refDt, held: false, report: { seeded: true } },
      { tenantId, appType, branchId: brSecondId, businessDate: refDt, held: false, report: { seeded: true } },
      { tenantId, appType, branchId: brHoId, businessDate: bizDt, held: false, report: { seeded: true } },
      { tenantId, appType, branchId: brSecondId, businessDate: bizDt, held: false, report: { seeded: true } },
    ],
  });

  // ── Customers, Active Members, Verified Nominees ──
  const cust1 = await prisma.customer.create({
    data: { id: `cust-1-${randomUUID().slice(0, 8)}`, tenantId, branchId: brHoId, customerCode: `CUST-${tenantId.slice(-5)}-01`, name: 'Arjun Raman', phone: `9840${Math.floor(100000 + Math.random() * 899999)}`, address: 'Chennai' },
  });
  const cust2 = await prisma.customer.create({
    data: { id: `cust-2-${randomUUID().slice(0, 8)}`, tenantId, branchId: brSecondId, customerCode: `CUST-${tenantId.slice(-5)}-02`, name: 'Meenakshi Sundaram', phone: `9841${Math.floor(100000 + Math.random() * 899999)}`, address: 'Madurai' },
  });

  const mem1 = await prisma.nidhiMemberProfile.create({
    data: {
      tenantId,
      appType,
      branchId: brHoId,
      customerId: cust1.id,
      memberNumber: `MEM-${tenantId.slice(-6)}-01`,
      membershipStatus: 'ACTIVE',
      dateOfBirth: new Date('1988-05-10T00:00:00.000Z'),
      evidenceHash: sha(`mem1-${tenantId}`),
      makerId,
      checkerId,
      joinedAt: new Date('2026-08-01T00:00:00.000Z'),
    },
  });
  const mem2 = await prisma.nidhiMemberProfile.create({
    data: {
      tenantId,
      appType,
      branchId: brSecondId,
      customerId: cust2.id,
      memberNumber: `MEM-${tenantId.slice(-6)}-02`,
      membershipStatus: 'ACTIVE',
      dateOfBirth: new Date('1990-07-14T00:00:00.000Z'),
      evidenceHash: sha(`mem2-${tenantId}`),
      makerId,
      checkerId,
      joinedAt: new Date('2026-08-01T00:00:00.000Z'),
    },
  });

  await prisma.nidhiMemberNominee.createMany({
    data: [
      {
        tenantId,
        appType,
        branchId: brHoId,
        memberProfileId: mem1.id,
        revision: 'NOM-1',
        nomineeNumber: 1,
        nomineeName: 'Lakshmi Raman',
        relationship: 'SPOUSE',
        sharePct: '100.00',
        nomineeRef: 'NOMPAN001A',
        status: 'ACTIVE',
        scopeType: 'MEMBER',
        effectiveFrom: new Date('2026-08-01T00:00:00.000Z'),
        evidenceHash: sha(`nom1-${tenantId}`),
        makerId,
        checkerId,
        verifiedAt: new Date(),
      },
      {
        tenantId,
        appType,
        branchId: brSecondId,
        memberProfileId: mem2.id,
        revision: 'NOM-1',
        nomineeNumber: 1,
        nomineeName: 'Siva Sundaram',
        relationship: 'SPOUSE',
        sharePct: '100.00',
        nomineeRef: 'NOMPAN002B',
        status: 'ACTIVE',
        scopeType: 'MEMBER',
        effectiveFrom: new Date('2026-08-01T00:00:00.000Z'),
        evidenceHash: sha(`nom2-${tenantId}`),
        makerId,
        checkerId,
        verifiedAt: new Date(),
      },
    ],
  });

  // ── Policy, Share Terms, Seeded 15 Shares + Allotment Cert + 2 Journal Entries ──
  const activePol = await prisma.nidhiPolicyVersion.create({
    data: {
      tenantId,
      appType,
      versionCode: `PH1-POL-${tenantId.slice(-6)}`,
      legalEntityRef: tenantId,
      legalRegime: 'NIDHI_RULES_2014_AMENDED_2022',
      sourceRegister: params.sourceRegister ?? buildVerifiedSourceRegister('Nidhi Rules 2014'),
      evidenceHash: sha(`pol-${tenantId}`),
      appliesFrom: new Date('2025-01-01T00:00:00.000Z'),
      appliesUntil: new Date('2028-12-31T00:00:00.000Z'),
      makerId,
      makerBranchId: brHoId,
      approval: {
        create: {
          checkerId,
          checkerBranchId: brHoId,
          signedEvidenceHash: sha(`pol-appr-${tenantId}`),
          approvedAt: new Date(),
        },
      },
    },
  });

  const shareTermsHo = await prisma.nidhiShareTerms.create({
    data: {
      tenantId,
      appType,
      branchId: brHoId,
      policyVersionId: activePol.id,
      nominalValue: '10.00',
      minimumAdmissionShares: 10,
      minimumFdShares: 10,
      minimumRdShares: 10,
      minimumSavingsShares: 1,
      minimumAge: 18,
      evidenceHash: sha(`sh-ho-${tenantId}`),
      makerId,
      checkerId,
      approvedAt: new Date(),
    },
  });
  const shareTermsSecond = await prisma.nidhiShareTerms.create({
    data: {
      tenantId,
      appType,
      branchId: brSecondId,
      policyVersionId: activePol.id,
      nominalValue: '10.00',
      minimumAdmissionShares: 10,
      minimumFdShares: 10,
      minimumRdShares: 10,
      minimumSavingsShares: 1,
      minimumAge: 18,
      evidenceHash: sha(`sh-2-${tenantId}`),
      makerId,
      checkerId,
      approvedAt: new Date(),
    },
  });

  async function createDecisionJournalEvent(
    branchId: string,
    kind: string,
    subjectRef: string,
    sourceRef: string,
    amountStr: string,
    entryDate: Date,
  ) {
    const dec = await prisma.nidhiPolicyDecision.create({
      data: {
        tenantId,
        appType,
        branchId,
        actorId: makerId,
        subjectRef,
        decisionRef: `dec-${sourceRef}-${randomUUID().slice(0, 6)}`,
        command: kind,
        inputHash: sha(`${sourceRef}-in`),
        evaluation: { overall: 'ALLOW' },
        evaluatedAt: entryDate,
      },
    });
    const je = await prisma.journalEntry.create({
      data: {
        tenantId,
        appType,
        branchId,
        entryNo: `JE-${sourceRef.slice(-8)}-${randomUUID().slice(0, 4)}`,
        entryDate,
        narration: `Seeded ${kind} (${amountStr})`,
        status: 'posted',
        sourceType: 'nidhi',
        sourceId: sourceRef,
        totalDebit: amountStr,
        totalCredit: amountStr,
        createdById: makerId,
      },
    });
    const ev = await prisma.nidhiFinancialEvent.create({
      data: {
        tenantId,
        appType,
        branchId,
        kind,
        sourceRef,
        sequence: 1,
        subjectRef,
        businessDate: entryDate,
        requestHash: sha(`req-${sourceRef}`),
        matrixHash: sha(`mat-${sourceRef}`),
        policyDecisionId: dec.id,
        journalEntryId: je.id,
        allocation: { amount: amountStr },
      },
    });
    return { dec, je, ev };
  }

  // Share Allotment (15 shares) + 1 Share Transaction + 2 Journal Entries (share allot + fd ho / second)
  const shSub = await createDecisionJournalEvent(brHoId, 'share_subscription', mem1.id, `sh-sub-${tenantId}`, '150.00', refDt);
  const shApp = await prisma.nidhiShareApplication.create({
    data: {
      tenantId,
      appType,
      branchId: brHoId,
      memberProfileId: mem1.id,
      termsId: shareTermsHo.id,
      shareCount: 15,
      nominalValue: '10.00',
      totalAmount: '150.00',
      idempotencyKey: `sh-app-${tenantId}`,
      makerId,
      subscriptionEventId: shSub.ev.id,
    },
  });
  const shAllot = await createDecisionJournalEvent(brHoId, 'share_allotment', mem1.id, `sh-allot-${tenantId}`, '150.00', refDt);
  const shareAllotment = await prisma.nidhiShareAllotment.create({
    data: {
      tenantId,
      appType,
      branchId: brHoId,
      memberProfileId: mem1.id,
      applicationId: shApp.id,
      shareCount: 15,
      nominalValue: '10.00',
      paidAmount: '150.00',
      allotmentDate: refDt,
      resolutionHash: sha(`res-${tenantId}`),
      certificateNo: `SHR-${tenantId.slice(-5).toUpperCase()}-001`,
      distinctiveFrom: 1,
      distinctiveTo: 15,
      eventId: shAllot.ev.id,
    },
  });
  await prisma.nidhiShareTransaction.create({
    data: {
      tenantId,
      appType,
      branchId: brHoId,
      memberProfileId: mem1.id,
      txnType: 'ALLOTMENT',
      shareCount: 15,
      amount: '150.00',
      eventId: shAllot.ev.id,
    },
  });

  // Deposit Product + Versions on HO & Second Branch -> Active FDs (₹30L + ₹20L = ₹50,00,000)
  const depLimitsHo = await prisma.nidhiDepositLimits.create({
    data: {
      tenantId,
      appType,
      branchId: brHoId,
      policyVersionId: activePol.id,
      minimumFdMonths: 6,
      minimumRdMonths: 12,
      maximumMonths: 60,
      maximumRate: '12.50',
      maximumDepositLiability: '40000000.00',
      evidenceHash: sha(`lim-${tenantId}`),
      makerId,
      checkerId,
      approvedAt: new Date(),
    },
  });
  const prodHo = await prisma.nidhiDepositProduct.create({ data: { tenantId, appType, branchId: brHoId, code: 'fd12', kind: 'FD' } });
  const prodSecond = await prisma.nidhiDepositProduct.create({ data: { tenantId, appType, branchId: brSecondId, code: 'fd12', kind: 'FD' } });
  const termsJson = {
    currency: 'INR',
    minimumMonths: 6,
    maximumMonths: 60,
    allowedTenures: [6, 12, 24],
    minimumAmount: '1000.00',
    maximumAmount: '10000000.00',
    amountIncrement: '100.00',
    rateBands: [
      { minMonths: 6, maxMonths: 60, minAmount: '1000.00', maxAmount: '10000000.00', annualRate: '8.500000' },
    ],
    calculation: 'COMPOUND_QUARTERLY_ACTUAL_365',
    rounding: 'HALF_UP',
    contributionFrequency: 'LUMP_SUM',
    firstContribution: 'OPENING',
    payoutFrequency: 'MATURITY',
    monthEnd: 'CLAMP',
    calendar: {
      version: 'in-tn-2026',
      holidays: [],
      nonWorkingWeekdays: [0],
      maturityShift: 'NONE',
      contributionHolidays: 'INCLUDE',
    },
    partialContributions: false,
    earlyContributions: false,
    lateContributions: false,
    closurePolicyRef: 'cl-v1',
    taxPolicyRef: 'tx-v1',
    disclosureVersionRef: 'ds-v1',
  };
  const prodVerHo = await prisma.nidhiDepositProductVersion.create({
    data: {
      tenantId,
      appType,
      branchId: brHoId,
      productId: prodHo.id,
      limitsId: depLimitsHo.id,
      versionCode: 'FD12-V1',
      name: '12M Fixed Deposit',
      status: 'PUBLISHED',
      effectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
      effectiveTo: new Date('2028-12-31T00:00:00.000Z'),
      terms: termsJson,
      evidenceHash: sha(`pv-ho-${tenantId}`),
      makerId,
      checkerId,
      approvedAt: new Date(),
    },
  });
  const prodVerSecond = await prisma.nidhiDepositProductVersion.create({
    data: {
      tenantId,
      appType,
      branchId: brSecondId,
      productId: prodSecond.id,
      limitsId: depLimitsHo.id,
      versionCode: 'FD12-V1',
      name: '12M Fixed Deposit',
      status: 'PUBLISHED',
      effectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
      effectiveTo: new Date('2028-12-31T00:00:00.000Z'),
      terms: termsJson,
      evidenceHash: sha(`pv-2-${tenantId}`),
      makerId,
      checkerId,
      approvedAt: new Date(),
    },
  });

  const fdEvHo = await createDecisionJournalEvent(brHoId, 'fd_receipt', 'fd-ho-1', `fd-ho-${tenantId}`, '3000000.00', refDt);
  const fdEvSecond = await createDecisionJournalEvent(brSecondId, 'fd_receipt', 'fd-2-1', `fd-2-${tenantId}`, '2000000.00', refDt);

  const fdHo = await prisma.nidhiDepositAccount.create({
    data: {
      tenantId,
      appType,
      branchId: brHoId,
      requestKey: `rk-ho-${tenantId}`,
      accountNumber: `FD-HO-${tenantId.slice(-5).toUpperCase()}`,
      memberProfileId: mem1.id,
      productVersionId: prodVerHo.id,
      shareTermsId: shareTermsHo.id,
      eligibleShareCount: 15,
      nomineeRevision: 'NOM-1',
      kind: 'FD',
      status: 'active',
      openedOn: refDt,
      maturityDate: matDt,
      tenureMonths: 12,
      contractedAmount: '3000000.00',
      annualRate: '8.50',
      quoteHash: sha(`qh-ho-${matStr}`),
      evidenceHash: sha(`eh-ho-${tenantId}`),
      makerId,
      checkerId,
      approvedAt: new Date(),
    },
  });
  const fdSecond = await prisma.nidhiDepositAccount.create({
    data: {
      tenantId,
      appType,
      branchId: brSecondId,
      requestKey: `rk-2-${tenantId}`,
      accountNumber: `FD-B2-${tenantId.slice(-5).toUpperCase()}`,
      memberProfileId: mem2.id,
      productVersionId: prodVerSecond.id,
      shareTermsId: shareTermsSecond.id,
      eligibleShareCount: 15,
      nomineeRevision: 'NOM-1',
      kind: 'FD',
      status: 'active',
      openedOn: refDt,
      maturityDate: matDt,
      tenureMonths: 12,
      contractedAmount: '2000000.00',
      annualRate: '8.50',
      quoteHash: sha(`qh-2-${matStr}`),
      evidenceHash: sha(`eh-2-${tenantId}`),
      makerId,
      checkerId,
      approvedAt: new Date(),
    },
  });

  await prisma.nidhiDepositContribution.createMany({
    data: [
      { tenantId, appType, branchId: brHoId, accountId: fdHo.id, requestKey: 'c-ho', amount: '3000000.00', valueDate: refDt, eventId: fdEvHo.ev.id },
      { tenantId, appType, branchId: brSecondId, accountId: fdSecond.id, requestKey: 'c-2', amount: '2000000.00', valueDate: refDt, eventId: fdEvSecond.ev.id },
    ],
  });

  return {
    mem1,
    mem2,
    activePol,
    shareAllotment,
    seededJournalIds: [shSub.je.id, shAllot.je.id, fdEvHo.je.id, fdEvSecond.je.id],
  };
}
