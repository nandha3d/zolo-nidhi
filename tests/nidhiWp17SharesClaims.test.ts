import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  authorizedCapitalCeilingSchema,
  computeDeceasedClaimInterestRate,
  evaluateAuthorizedCapitalCeiling,
  planCertificateSplit,
} from '../lib/nidhi/membership/shareClaimsRules';

test('WP17 pure rules: authorized capital ceiling, deceased claim special interest, and certificate splitting', async (t) => {
  await t.test('US-SHR-002: authorized capital ceiling validation and boundary enforcement', () => {
    const parsed = authorizedCapitalCeilingSchema.parse({
      authorizedShares: 1000,
      nominalValue: '10.00',
      effectiveFrom: '2026-12-01',
      evidenceHash: 'a'.repeat(64),
      reason: 'Board resolution for authorized capital ceiling',
    });
    assert.equal(parsed.authorizedShares, 1000);

    const ok = evaluateAuthorizedCapitalCeiling(950, 50, 1000);
    assert.equal(ok.allowed, true);
    assert.equal(ok.remainingShares, 50);

    const blocked = evaluateAuthorizedCapitalCeiling(950, 51, 1000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remainingShares, 50);
    assert.equal(blocked.code, 'NIDHI_AUTHORIZED_CAPITAL_EXCEEDED');
  });

  await t.test('US-FD-007: deceased claim interest rules apply without premature penalty', () => {
    assert.equal(computeDeceasedClaimInterestRate('9.50', '8.25', 'CONTRACTED_NO_PENALTY').toFixed(2), '9.50');
    assert.equal(computeDeceasedClaimInterestRate('9.50', '8.25', 'ELAPSED_NO_PENALTY').toFixed(2), '8.25');
    assert.equal(computeDeceasedClaimInterestRate('9.50', null, 'ELAPSED_NO_PENALTY').toFixed(2), '9.50');
  });

  await t.test('US-SHR-003 & US-SHR-005: partial and multi-certificate FIFO split preserves distinctive ranges', () => {
    const partial = planCertificateSplit(
      [
        {
          id: 'cert-1',
          allotmentId: 'allot-1',
          serialNumber: 'CERT-1',
          distinctiveFrom: 1,
          distinctiveTo: 10,
          shareCount: 10,
        },
      ],
      4,
      'xfer-01',
      'TRANSFERRED',
    );
    assert.deepEqual(partial.updates, [{ id: 'cert-1', status: 'SUPERSEDED' }]);
    assert.equal(partial.transfereeCerts.length, 1);
    assert.equal(partial.transfereeCerts[0]?.distinctiveFrom, 1);
    assert.equal(partial.transfereeCerts[0]?.distinctiveTo, 4);
    assert.equal(partial.transfereeCerts[0]?.shareCount, 4);
    assert.equal(partial.transferorRemainder?.distinctiveFrom, 5);
    assert.equal(partial.transferorRemainder?.distinctiveTo, 10);
    assert.equal(partial.transferorRemainder?.shareCount, 6);
    assert.equal(partial.transferorRemainder?.supersedesId, 'cert-1');

    const fullMulti = planCertificateSplit(
      [
        {
          id: 'cert-a',
          allotmentId: 'allot-1',
          serialNumber: 'CERT-A',
          distinctiveFrom: 11,
          distinctiveTo: 15,
          shareCount: 5,
        },
        {
          id: 'cert-b',
          allotmentId: 'allot-2',
          serialNumber: 'CERT-B',
          distinctiveFrom: 16,
          distinctiveTo: 20,
          shareCount: 5,
        },
      ],
      8,
      'tx-02',
      'TRANSMITTED',
    );
    assert.deepEqual(fullMulti.updates, [
      { id: 'cert-a', status: 'TRANSMITTED' },
      { id: 'cert-b', status: 'SUPERSEDED' },
    ]);
    assert.equal(fullMulti.transfereeCerts.length, 2);
    assert.equal(fullMulti.transfereeCerts[0]?.shareCount, 5);
    assert.equal(fullMulti.transfereeCerts[1]?.distinctiveFrom, 16);
    assert.equal(fullMulti.transfereeCerts[1]?.distinctiveTo, 18);
    assert.equal(fullMulti.transfereeCerts[1]?.shareCount, 3);
    assert.equal(fullMulti.transferorRemainder?.distinctiveFrom, 19);
    assert.equal(fullMulti.transferorRemainder?.distinctiveTo, 20);
    assert.equal(fullMulti.transferorRemainder?.shareCount, 2);

    assert.throws(
      () =>
        planCertificateSplit(
          [{ id: 'c1', allotmentId: 'a1', serialNumber: 'S1', distinctiveFrom: 1, distinctiveTo: 5, shareCount: 5 }],
          6,
          'x',
        ),
      /NIDHI_SHARE_CERTIFICATE_INSUFFICIENT/,
    );
  });
});

test('SH-05: certificate split must reject inconsistent and overlapping active ranges', () => {
  const first = { id: 'one', allotmentId: 'a', serialNumber: 'A', distinctiveFrom: 1, distinctiveTo: 10, shareCount: 10 };
  assert.throws(() => planCertificateSplit([first, { ...first, id: 'two', serialNumber: 'B', distinctiveFrom: 5, distinctiveTo: 14 }], 1, 'transfer'), /NIDHI_SHARE_CERTIFICATE_RANGE_CONFLICT/);
  assert.throws(() => planCertificateSplit([{ ...first, shareCount: 11 }], 1, 'transfer'), /NIDHI_SHARE_CERTIFICATE_RANGE_CONFLICT/);
});
