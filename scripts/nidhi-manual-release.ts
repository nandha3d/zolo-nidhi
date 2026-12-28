import {readFileSync} from 'node:fs';
import {nidhiPostingMatrixHash} from '../lib/accounting/nidhiPostingPlan';
import {manualReleaseDigest,releaseFile,verifyBankManifest,verifyReleaseSignatures} from '../lib/nidhi/execution/manualBank';

// Read only. Produces neither approvals nor signatures.
const [mode,path,command]=process.argv.slice(2);
if (!path || !['matrix','digest','verify'].includes(mode)) throw Error('Expected matrix|digest|verify file [command]');
const data=JSON.parse(readFileSync(path,'utf8'));
if (mode==='matrix') {
  console.log(nidhiPostingMatrixHash(data));
} else {
  const row=releaseFile.parse(mode==='digest'?{...data,digest:'0'.repeat(64)}:data.row);
  if (mode==='digest') console.log(manualReleaseDigest(row));
  else {
    verifyReleaseSignatures(row.digest,data.signatures,process.env);
    verifyBankManifest(row,command,process.env,new Date());
    console.log(row.id,command,row.expiresAt.toISOString());
  }
}
