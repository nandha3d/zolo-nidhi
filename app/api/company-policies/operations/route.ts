import { z } from 'zod';
import prisma from '@/lib/db';
import { fail,ok } from '@/lib/api/v1-envelope';
import { policyStaff } from '@/app/company-policies/staff';
import { POST as deposits } from '@/app/api/nidhi/customer/deposits/route';
import { POST as lending } from '@/app/api/nidhi/customer/lending/route';
import { bankSession,runBankOperation } from '@/lib/nidhi/execution/manualBank';
import { assertSandboxPolicyAuthority } from '@/lib/nidhi/policyStore';
import { postNidhiDepositAccrual } from '@/lib/nidhi/deposits/accrual';
import { importStatement } from '@/lib/nidhi/execution/manualStatement';
import { attachWorkflowEvidence,resolveDecisionIdForOperation,markWorkflowExecuted,submitWorkflowRequest,reviewWorkflowRequest } from '@/lib/nidhi/workflowOrchestrator';
import { listAvailableBankStatementLines } from '@/lib/nidhi/customerPolicyDecision';
import { signOffClosureLimit } from '@/lib/nidhi/governanceOperationalPolicies';
import { saveOrSubmitClosurePolicy,reviewPhase3ClosurePolicy } from '@/lib/nidhi/phase3Setup';
import { nidhiReference,nidhiMoney,nidhiEvidenceHash } from '@/lib/nidhi/approvalIntent';

const depositCommands = new Set(['saveSchemeDraft','submitSchemeVersion','reviewSchemeVersion','quoteDeposit',
  'applyDeposit','approveDeposit','fundFixedDeposit','quoteRdReceipt','postRdReceipt','quoteSettlement',
  'executeSettlement','settleMaturityPayout','getRdScheduleStatus']);
const loanCommands = new Set(['saveCanonicalLoanSchemeDraft','reviewCanonicalLoanScheme','quoteLoan',
  'sanctionLoan','fundLoan','quoteV2LoanPayment','executeV2LoanPayment','settleLoan']);
const workflows = new Set(['depositAccrual','openDeposit','fundFixedDeposit','postRdReceipt','approveSettlement','settlementLiability',
  'maturityPayout','sanctionLoan','fundLoanApproval','fundLoanLedger','loanV2BankPayment','settleLoan']);
const note=z.string().trim().min(3).max(500);
const submit=z.object({target:z.record(z.string(),z.unknown()),subjectLabel:note,reason:note,
  idempotencyKey:nidhiReference,evidenceArtifactIds:z.array(nidhiReference).min(1)}).strict();
const review=z.object({requestId:nidhiReference,expectedRevision:z.number().int().positive(),
  action:z.enum(['APPROVE','REJECT','RETURN']),notes:note}).strict();
const signoff=z.object({requestId:nidhiReference,expectedQuoteHash:nidhiEvidenceHash,amount:nidhiMoney,
  expectedRevision:z.number().int().positive()}).strict();

async function dispatch(request:Request,body:Record<string,unknown>,command:string) {
  const session=bankSession()!;
  const {actor,date,reviewer,releaseId,policyId}=session;
  const {tenantId,appType,branchId,userId}=actor;
  const scope={tenantId,appType,branchId};
  const signer=command==='signOffClosure';
  if (!signer && !(command==='inspectWorkflow' && !reviewer)) await assertSandboxPolicyAuthority(prisma,actor,'evaluate');
  if (request.headers.has('x-branch-id') && request.headers.get('x-branch-id')!==branchId) throw Error('NIDHI_SCOPE_DENIED');
  const checkDates=(data:Record<string,unknown>)=>{
    for (const key of ['businessDate','openedOn','requestedDate','startDate','valueDate']) {
      if (data[key]!==undefined && data[key]!==date) throw Error('NIDHI_EXECUTION_DATE_INVALID');
    }
    if (data.policyVersionId!==undefined && data.policyVersionId!==policyId) throw Error('NIDHI_LEDGER_POLICY_REQUIRED');
  };
  checkDates(body);
  for (const item of [body.input,body.quote]) if (item && typeof item==='object') checkDates(item as Record<string,unknown>);
  if (command==='status') return ok({releaseId,policyId,branchId,date,reviewer,channel:'MANUAL_BANK'});
  if (command==='attachEvidence') {
    if (reviewer!=='maker') throw Error('NIDHI_MAKER_AUTHORITY_REQUIRED');
    const data=z.object({subjectRef:nidhiReference,fileBase64:z.base64(),mimeType:z.string().min(1)}).strict().parse(body.input);
    return ok(await attachWorkflowEvidence(actor,{...data,category:'DOCUMENT'}));
  }
  if (command==='importStatement') return ok(await importStatement(body.input));
  if (command==='postAccrual') {
    const {accountId,workflowRequestId}=z.object({accountId:nidhiReference,workflowRequestId:nidhiReference}).strict().parse(body.input);
    const operation={operationKind:'depositAccrual',subjectRef:accountId} as const;
    const decisionId=await resolveDecisionIdForOperation(actor,{workflowRequestId,...operation});
    const record=await postNidhiDepositAccrual(actor,session.matrix,accountId,date,decisionId);
    await markWorkflowExecuted(actor,{requestId:workflowRequestId,policyDecisionId:decisionId,...operation,financialEventId:record.eventId});
    return ok({id:record.id,eventId:record.eventId});
  }
  if (command==='bankLines') return ok(await listAvailableBankStatementLines(actor));
  if (command==='submitClosurePolicy' || command==='reviewClosurePolicy') {
    const input=z.record(z.string(),z.unknown()).parse(body.input);
    checkDates(input);
    if (command==='submitClosurePolicy') {
      if (!input.evidenceHash || !await prisma.nidhiEncryptedEvidence.findFirst({
        where:{...scope,category:'DOCUMENT',checksumSha256:nidhiEvidenceHash.parse(input.evidenceHash),
          subjectRef:nidhiReference.parse(input.policyCode)},select:{id:true},
      })) throw Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
      return ok(await saveOrSubmitClosurePolicy(actor,input,true));
    }
    return ok(await reviewPhase3ClosurePolicy(actor,input));
  }
  if (command==='submitWorkflow') {
    const input=submit.parse(body.input);
    checkDates(input.target);
    if (!workflows.has(String(input.target.kind)) || (input.target.kind==='sanctionLoan' && !input.target.v2)) {
      throw Error('NIDHI_SCOPE_DENIED');
    }
    if (input.target.quote && typeof input.target.quote==='object') checkDates(input.target.quote as Record<string,unknown>);
    return ok(await submitWorkflowRequest(actor,input));
  }
  if (['reviewWorkflow','signOffClosure','inspectWorkflow'].includes(command)) {
    const {requestId}=z.object({requestId:nidhiReference}).parse(body.input);
    const row=await prisma.nidhiWorkflowRequest.findFirstOrThrow({where:{...scope,id:requestId,
      operationKind:{in:[...workflows]}}});
    if (command==='inspectWorkflow') return ok({stage:row.stage,revision:row.revision,subject:row.subjectLabel,
      operation:row.operationKind,terms:row.payloadJson,checks:row.checksJson,evidence:row.evidenceArtifactIds});
    if (signer) return ok(await signOffClosureLimit(actor,signoff.parse(body.input)));
    if (reviewer!=='checker' || row.makerId===userId) throw Error('NIDHI_POLICY_AUTHORITY_DENIED');
    return ok(await reviewWorkflowRequest(actor,review.parse(body.input)));
  }
  if (['approveDeposit','fundFixedDeposit','executeSettlement','settleMaturityPayout',
      'sanctionLoan','settleLoan','executeV2LoanPayment'].includes(command) && !body.workflowRequestId) throw Error('NIDHI_WORKFLOW_REQUIRED');
  if (command==='fundLoan' && (!body.fundingWorkflowRequestId || !body.ledgerWorkflowRequestId)) throw Error('NIDHI_WORKFLOW_REQUIRED');
  if (command==='postRdReceipt' && (!body.requestKey || !body.workflowRequestId)) throw Error('NIDHI_WORKFLOW_REQUIRED');
  if (command==='quoteSettlement' && !['MATURITY','PREMATURE_CLOSURE'].includes(String(body.settlementType))) throw Error('NIDHI_SCOPE_DENIED');
  if (command==='executeSettlement' && body.unclaimed) throw Error('NIDHI_SCOPE_DENIED');
  if (command==='quoteLoan' && (!body.schemeVersionId || !body.startDate)) throw Error('NIDHI_LOAN_V2_SCHEME_REQUIRED');
  if (command==='sanctionLoan' && !body.v2) throw Error('NIDHI_LOAN_V2_SCHEME_REQUIRED');
  if (['quoteSettlement','applyDeposit'].includes(command) && (!body.evidenceArtifactId || body.evidenceHash)) {
    throw Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
  }
  if (command==='saveCanonicalLoanSchemeDraft') {
    const loan=z.object({pricingMethod:z.literal('REDUCING_BALANCE_V2'),schemeCode:nidhiReference,evidenceHash:nidhiEvidenceHash}).parse(body.scheme);
    if (!await prisma.nidhiEncryptedEvidence.findFirst({where:{...scope,subjectRef:loan.schemeCode,
      category:'DOCUMENT',checksumSha256:loan.evidenceHash},select:{id:true}})) throw Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
  }
  if (command==='saveSchemeDraft') {
    const draft=z.object({strictEvidenceRefs:z.literal(true),code:nidhiReference,evidenceHash:nidhiEvidenceHash}).parse(body.draft);
    if (!await prisma.nidhiEncryptedEvidence.findFirst({where:{...scope,subjectRef:draft.code,
      category:'DOCUMENT',checksumSha256:draft.evidenceHash},select:{id:true}})) throw Error('NIDHI_WORKFLOW_EVIDENCE_NOT_FOUND');
  }
  if (command==='reviewCanonicalLoanScheme' && body.decision==='RETIRE') throw Error('NIDHI_SCOPE_DENIED');
  if (depositCommands.has(command)) return deposits(request);
  if (loanCommands.has(command)) return lending(request);
  throw Error('NIDHI_SCOPE_DENIED');
}

export async function POST(request:Request) {
  const origin=process.env.NIDHI_MANUAL_ORIGIN;
  if (!origin || !origin.startsWith('https://') || request.headers.get('origin')!==origin ||
      request.headers.get('host')!==new URL(origin).host || request.headers.get('content-type')?.split(';')[0]!=='application/json') {
    return fail('NIDHI_POLICY_ORIGIN_DENIED',403);
  }
  const staff=await policyStaff();
  if (!staff) return fail('NIDHI_SCOPE_DENIED',403);
  const parsed=z.object({command:z.string().min(1).max(64)}).passthrough().safeParse(await request.clone().json().catch(()=>null));
  if (!parsed.success) return fail('NIDHI_COMMAND_INVALID',400);
  const {command}=parsed.data;
  try {
    const response=await runBankOperation(prisma,staff.actor,command,async()=>{
      const session=bankSession()!;
      await prisma.auditLog.create({data:{tenantId:staff.actor.tenantId,userId:staff.actor.userId,
        action:'nidhi_manual_command_requested',entityType:'NidhiReleaseManifest',entityId:session.releaseId,
        newValue:JSON.stringify({command,branchId:staff.actor.branchId,appType:staff.actor.appType,date:session.date})}});
      return dispatch(request,parsed.data,command);
    });
    response.headers.set('Cache-Control','private, no-store');
    return response;
  } catch(error) {
    const code=error instanceof Error && /^NIDHI_[A-Z0-9_]+$/.test(error.message) ? error.message : 'NIDHI_COMMAND_INVALID';
    return fail(code, /DENIED|RELEASE_REQUIRED/.test(code) ? 403 : 400);
  }
}
