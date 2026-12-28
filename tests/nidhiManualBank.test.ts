import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {manualReleaseDigest,releaseFile,verifyBankManifest,verifyBankRuntime,verifyReleaseSignatures} from '../lib/nidhi/execution/manualBank';
import {nidhiPostingMatrixHash} from '../lib/accounting/nidhiPostingPlan';
import {reconcileStatement} from '../lib/nidhi/execution/manualStatement';

const day='2026-07-10';
const time=day+'T00:00:00.000Z';
const matrix={version:'approved',accounts:{bank_account:'101'}};
const auth=createHash('sha256').update('unit').digest('hex');
function fixture(){
  const row=releaseFile.parse({
    id:'release',tenantId:'tenant',appType:'microlending',branchId:'branch',manifestCode:'release',revision:1,
    environment:'PRODUCTION',buildSha:'build',migrationVersion:'migration',hostedParityStatus:'VERIFIED',
    enabledScopeJson:{channel:'MANUAL_BANK',commands:['status'],matrix,matrixHash:nidhiPostingMatrixHash(matrix),overrideInstruments:[]},
    excludedScopeJson:[],upstreamSnapshotsJson:{authorizationHash:auth},
    qaSummaryJson:{openCriticalDefects:0,mandatoryCriteriaPassed:true,exactBuildAccepted:true,manualBankCertified:true,evidenceHash:auth},
    reconciliationSummaryJson:{reconciliationReady:true,accountingConfigured:true,evidenceHash:auth},
    digest:auth,status:'APPROVED_SCOPED',productionAuthorized:true,submittedById:'one',approvedById:'two',
    submittedAt:time,approvedAt:time,revokedAt:null,revokedById:null,revokedReason:null,
    expiresAt:'2026-07-11T00:00:00.000Z',createdAt:time,updatedAt:time,
  });
  row.digest=manualReleaseDigest(row);
  const env:NodeJS.ProcessEnv={NODE_ENV:'production',NIDHI_MANUAL_RELEASE_ID:row.id,NIDHI_MANUAL_RELEASE_DIGEST:row.digest,
    NIDHI_RELEASE_AUTHORIZATION_TOKEN:'unit',NIDHI_BUILD_SHA:'build',NIDHI_MIGRATION_VERSION:'migration'};
  return {row,env};
}
test('production requires scoped release, current dates and unchanged approvals',()=>{
  const {row,env}=fixture();
  const now=new Date(time);
  assert.equal(verifyBankManifest(row,'status',env,now).channel,'MANUAL_BANK');
  assert.throws(()=>verifyBankManifest(row,'fundLoan',env,now));
  assert.throws(()=>verifyBankManifest(row,'status',env,row.expiresAt));
  assert.throws(()=>verifyBankManifest(row,'status',{...env,NIDHI_RELEASE_AUTHORIZATION_TOKEN:'wrong'},now));
  row.enabledScopeJson.commands.push('fundLoan');
  assert.throws(()=>verifyBankManifest(row,'fundLoan',env,now));
  assert.throws(()=>verifyBankRuntime(env,{tenantId:'tenant',appType:'microlending',branchId:'branch',role:'admin',userId:'one'}));
});
test('both independent release signatures are bound to the same digest',()=>{
  const {row,env}=fixture();
  const keys=[generateKeyPairSync('ed25519'),generateKeyPairSync('ed25519')];
  const pair=keys.map(k=>sign(null,Buffer.from(row.digest),k.privateKey).toString('base64'));
  [env.NIDHI_RELEASE_SUBMITTER_KEY,env.NIDHI_RELEASE_APPROVER_KEY]=keys.map(k=>k.publicKey.export({format:'der',type:'spki'}).toString('base64'));
  verifyReleaseSignatures(row.digest,pair,env);
  assert.throws(()=>verifyReleaseSignatures(auth,pair,env));
  env.NIDHI_RELEASE_APPROVER_KEY=env.NIDHI_RELEASE_SUBMITTER_KEY;
  assert.throws(()=>verifyReleaseSignatures(row.digest,[pair[0],pair[0]],env));
});
test('manual bank totals use decimal arithmetic and reject ambiguous evidence',()=>{
  const line={postingDate:day,valueDate:day,reference:'UTR',description:'bank transfer',credit:'0.20',debit:'0.00'};
  const data={bankAccountId:'bank',evidenceId:'file',fileName:'bank.pdf',openingBalance:'0.10',closingBalance:'0.30',rows:[line]};
  assert.equal(reconcileStatement(data,day).lines[0].runningBalance.toFixed(2),'0.30');
  assert.throws(()=>reconcileStatement({...data,closingBalance:'0.50',rows:[line,{...line,reference:'utr'}]},day));
  assert.throws(()=>reconcileStatement({...data,closingBalance:'0.31'},day));
  assert.throws(()=>reconcileStatement({...data,rows:[{...line,debit:'0.10'}]},day));
  assert.throws(()=>reconcileStatement(data,'2026-07-11'));
});

import {checkEquivalentClosureChart, findConfirmedClosureChartSlab} from '../lib/nidhi/deposits/closureEvidence';
import {pickInclusiveLowerFirstSlab,closureSlabChartSchema} from '../lib/nidhi/deposits/closureGovernance';
test('12-month FD final annual rates agree with inclusive exception at every completed month',()=>{
  const rows=['2.55','5.10','7.65','8.25'].map((ratePct,i)=>({ratePct,sourceLabel:String(i),
    fromMonths:[1,3,6,9][i],toMonths:[3,6,9,12][i]}));
  const chart={sourceLabel:'12M',sourceRatePct:'10.25',rateInterpretation:'NOMINAL_ANNUAL_PCT',
    slabMode:'FINAL_ANNUAL_RATE',boundaryConvention:'LOWER_INCLUSIVE_UPPER_EXCLUSIVE',rows} as const;
  const ordinary=rows.map((r,i)=>({fromMonths:r.fromMonths,toMonths:r.toMonths-1,annualRate:['3.55','6.10','8.65','9.25'][i]}));
  const rule={lockInMonths:1,zeroInterestUntilMonths:1,earlyClosureRatePenaltyPct:'1.00'};
  assert.ok(checkEquivalentClosureChart(chart,ordinary,rule,12));
  assert.equal(checkEquivalentClosureChart(chart,ordinary,rule,36),false);
  const {slabs}=closureSlabChartSchema.parse({rateInterpretation:'FINAL_ANNUAL_PCT',boundaryConvention:'INCLUSIVE_LOWER_FIRST',
    slabs:ordinary.map((r,i)=>({fromMonths:r.fromMonths,toMonths:r.toMonths,annualRatePct:rows[i].ratePct}))});
  const expected=[undefined,2.55,2.55,5.1,5.1,5.1,7.65,7.65,7.65,8.25,8.25,8.25,undefined];
  expected.forEach((value,m)=>{
    const a=findConfirmedClosureChartSlab(chart,m);
    const b=pickInclusiveLowerFirstSlab(slabs,m);
    assert.equal(a && Number(a.ratePct),value);
    assert.equal(b ? Number(b.annualRatePct) : undefined,value);
  });
});
