import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { canReview, checkLimits, proposal } from '../lib/nidhi/companyProductPolicy';

test('company policies validate all products and accept only the documented terms', () => {
  const input = { action:'SUBMIT', maximumRate:'10.25', minimumMonths:12, maximumMonths:24, reason:'Revision' };
  for (const product of ['FD','RD','LOAN']) {
    assert.equal(proposal.parse({ ...input,product }).maximumRate,'10.250000');
    for (const patch of [{ reason:' ' }, { minimumMonths:25 }, { maximumRate:'10.2500001' },
      { evidence:{} }, { stage:'ACTIVE' }, { branchId:'other' }, { makerId:'someone' }]) {
      assert.equal(proposal.safeParse({ ...input,product,...patch }).success,false);
    }
  }
});

test('the original maker and management cannot sign as checker even after a change of role', () => {
  const rights = { maker:false,management:false,checker:true };
  const row = {stage:'CHECKER',makerId:'a',managementId:'b'};
  assert.equal(canReview(row,'a',rights),false);
  assert.equal(canReview(row,'b',rights),false);
  assert.equal(canReview(row,'c',rights),true);
  assert.equal(canReview({...row,stage:'ACTIVE'},'c',rights),false);
});

test('every band and both tenure endpoints must fit the additional policy', () => {
  const policy = {minimumMonths:12,maximumMonths:36,maximumRate:new Prisma.Decimal('10.25')};
  checkLimits(policy,12,36,['2.55','5.10','7.65','8.25','10.25']);
  assert.throws(()=>checkLimits(policy,11,36,['10.25']), /POLICY_LIMIT/);
  assert.throws(()=>checkLimits(policy,12,37,['10.25']), /POLICY_LIMIT/);
  assert.throws(()=>checkLimits(policy,12,36,['10.25','10.250001']), /POLICY_LIMIT/);
  assert.throws(()=>checkLimits(policy,12,36,[]), /POLICY_LIMIT/);
});
