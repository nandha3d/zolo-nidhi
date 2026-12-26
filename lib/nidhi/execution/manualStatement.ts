import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { bankSession } from './manualBank';
import { lockSandboxLedger, runNidhiLedgerTransaction } from '@/lib/accounting/nidhiLedger';
import { nidhiReference } from '../approvalIntent';

const balance=z.string().regex(/^-?(0|[1-9]\d{0,15})\.\d{2}$/);
const amount=balance.refine(v=>!v.startsWith('-'));
const statement=z.object({
  bankAccountId:nidhiReference,evidenceId:nidhiReference,fileName:z.string().trim().min(1).max(190),
  openingBalance:balance,closingBalance:balance,
  rows:z.array(z.object({
    reference:z.string().trim().min(1).max(191),description:z.string().trim().min(1).max(500),
    debit:amount,credit:amount,postingDate:z.iso.date(),valueDate:z.iso.date(),
  }).strict()).min(1).max(500),
}).strict();

export function reconcileStatement(raw:unknown,day:string) {
  const input=statement.parse(raw);
  let total=new Prisma.Decimal(input.openingBalance);
  const seen=new Set<string>();
  const lines=input.rows.map(row=>{
    const key=row.reference.toLowerCase();
    if (row.postingDate!==day || row.valueDate!==day || seen.has(key) ||
        (row.credit==='0.00')===(row.debit==='0.00')) throw Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
    seen.add(key);
    total=total.plus(row.credit).minus(row.debit);
    return {...row,postingDate:new Date(day),valueDate:new Date(day),runningBalance:total};
  });
  if (!total.eq(input.closingBalance)) throw Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
  return {input,lines};
}

export async function importStatement(raw:unknown) {
  const {actor,date}=bankSession()!;
  const {tenantId,appType,branchId,userId}=actor;
  const {input,lines}=reconcileStatement(raw,date);
  const {bankAccountId,fileName,openingBalance,closingBalance}=input;
  return runNidhiLedgerTransaction(async tx=>{
    await lockSandboxLedger(tx,actor,'make');
    await tx.bankAccount.findFirstOrThrow({where:{id:bankAccountId,tenantId,appType,branchId,isActive:true}});
    const proof=await tx.nidhiEncryptedEvidence.findFirstOrThrow({where:{id:input.evidenceId,tenantId,appType,branchId,
      category:'DOCUMENT',subjectRef:bankAccountId,uploadedById:userId,mimeType:'application/pdf'},select:{checksumSha256:true}});
    const fileHash=proof.checksumSha256;
    const day=new Date(date);
    const prior=await tx.bankStatement.findFirst({where:{bankAccountId,OR:[
      {fileHash},{statementFrom:{lte:day},statementTo:{gte:day}},
      {lines:{some:{reference:{in:lines.map(l=>l.reference)}}}},
    ]}});
    if (prior) throw Error('NIDHI_LEDGER_BANK_EVIDENCE_REQUIRED');
    const saved=await tx.bankStatement.create({data:{bankAccountId,fileName,fileHash,fileFormat:'pdf',
      statementFrom:day,statementTo:day,openingBalance,closingBalance,importedById:userId,lines:{create:lines}},
      select:{id:true,lines:{select:{id:true,reference:true}}}});
    await tx.auditLog.create({data:{tenantId,userId,action:'nidhi_manual_statement_imported',entityType:'bank_statement',
      entityId:saved.id,newValue:JSON.stringify({appType,branchId,fileHash,evidenceId:input.evidenceId})}});
    return saved;
  });
}
