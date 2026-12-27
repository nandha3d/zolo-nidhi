import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allocateDisposalProceeds,
  collateralDisposalSchema,
  computeForeclosureQuote,
  computeGoldAppraisedValue,
  computeSilverAppraisedValue,
  goldAppraisalSchema,
  propertyCollateralSchema,
} from '../lib/nidhi/lendingLifecycleRules';

test('WP19 pure rules: gold/property schemas, foreclosure quote, and disposal waterfall', async (t) => {
  await t.test('US-COL-001/002: gold weight validation and valuation math', () => {
    const valid = goldAppraisalSchema.parse({
      customerId: 'cust_1',
      metalType: 'GOLD',
      packetBarcode: 'PKT-GOLD-001',
      grossWeightGrams: '22.500',
      netWeightGrams: '20.000',
      purityKarat: 22,
      marketRatePerGram: '6500.00',
      rateSource: 'IBJA_DAILY',
      vaultLocation: 'VAULT-A1',
      itemSummary: '22K Bangles',
    });
    assert.equal(valid.metalType, 'GOLD');
    assert.throws(() => goldAppraisalSchema.parse({ ...valid, metalType: 'SILVER' }), /METAL_PURITY_INVALID/);
    const silver = goldAppraisalSchema.parse({ ...valid, metalType: 'SILVER', purityKarat: undefined,
      silverFineness: 925, marketRatePerGram: '100.00' });
    assert.deepEqual(computeSilverAppraisedValue(silver.netWeightGrams, silver.silverFineness!, silver.marketRatePerGram, '75'),
      { marketValue: '1850.00', maxLoanable: '1387.50' });

    assert.throws(
      () =>
        goldAppraisalSchema.parse({
          customerId: 'cust_1',
          metalType: 'GOLD',
          packetBarcode: 'PKT-GOLD-002',
          grossWeightGrams: '10.000',
          netWeightGrams: '12.000',
          purityKarat: 22,
          marketRatePerGram: '6500.00',
          rateSource: 'IBJA_DAILY',
          vaultLocation: 'VAULT-A1',
          itemSummary: 'Invalid weight',
        }),
      /NIDHI_GOLD_WEIGHT_INVALID/,
    );

    const valued = computeGoldAppraisedValue({
      netWeightGrams: '20.000',
      purityKarat: 22,
      marketRatePerGram: '6500.00',
    });
    assert.equal(valued.marketValue, '130000.00');
    assert.equal(valued.maxLoanable, '104000.00');
  });

  await t.test('US-COL-003: property collateral schema validation', () => {
    const prop = propertyCollateralSchema.parse({
      customerId: 'cust_1',
      packetBarcode: 'PKT-PROP-001',
      propertyType: 'RESIDENTIAL',
      titleNumber: 'DOC-2026-001',
      address: '12 Anna Nagar Chennai',
      ownerName: 'Member One',
      valuationAmount: '1500000.00',
      valuationDate: '2026-12-01',
      encumbranceClear: true,
      vaultLocation: 'SAFE-01',
      evidenceHash: 'a'.repeat(64),
    });
    assert.equal(prop.encumbranceClear, true);
  });

  await t.test('US-LON-005: foreclosure quote precision and hash stability', () => {
    const q1 = computeForeclosureQuote({
      outstandingPrincipal: '50000.00',
      accruedInterest: '1250.45',
      permittedCharges: '350.00',
      asOfDateIso: '2026-12-10',
    });
    const q2 = computeForeclosureQuote({
      outstandingPrincipal: '50000.00',
      accruedInterest: '1250.45',
      permittedCharges: '350.00',
      asOfDateIso: '2026-12-10',
    });
    assert.equal(q1.totalPayable, '51600.45');
    assert.equal(q1.quoteHash, q2.quoteHash);
  });

  await t.test('US-COL-007: disposal proceeds waterfall with surplus and shortfall', () => {
    const surplusCase = allocateDisposalProceeds({
      auctionProceeds: '150000.00',
      disposalCharges: '5000.00',
      accruedInterest: '12000.00',
      outstandingPrincipal: '100000.00',
    });
    assert.equal(surplusCase.chargesRecovered, '5000.00');
    assert.equal(surplusCase.interestRecovered, '12000.00');
    assert.equal(surplusCase.principalRecovered, '100000.00');
    assert.equal(surplusCase.surplusRefund, '33000.00');
    assert.equal(surplusCase.shortfall, '0.00');

    const shortfallCase = allocateDisposalProceeds({
      auctionProceeds: '80000.00',
      disposalCharges: '5000.00',
      accruedInterest: '15000.00',
      outstandingPrincipal: '100000.00',
    });
    assert.equal(shortfallCase.principalRecovered, '60000.00');
    assert.equal(shortfallCase.surplusRefund, '0.00');
    assert.equal(shortfallCase.shortfall, '40000.00');

    const disposal = collateralDisposalSchema.parse({
      loanId: 'loan_1',
      noticeEvidenceHash: 'b'.repeat(64),
      noticeDate: '2026-11-01',
      disposalDate: '2026-11-20',
      auctionProceeds: '150000.00',
      disposalCharges: '5000.00',
      reason: 'Default after notice',
    });
    assert.equal(disposal.minimumWaitingDays, 14);
  });
});
