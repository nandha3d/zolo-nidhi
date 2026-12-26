'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { en } from '@/i18n/en';
import type { companyPolicyQueue } from '@/lib/nidhi/companyProductPolicy';
import { ActionButton, DataTable, InlineNotice, ModalDialog, PanelCard } from '@/components/nidhi/ui';
import { reviewPolicy } from './actions';

type Queue = NonNullable<Awaited<ReturnType<typeof companyPolicyQueue>>>;
type Row = Queue['rows'][number];
type Kind = Row['kind'];

export default function PolicyManager({branch,name,queue,copy:c}:{
  branch:string;name:string;queue:Queue;copy:typeof en.nidhi;
}) {
  const router = useRouter();
  const [edit,setEdit] = useState<{kind:Kind;row?:Row;reject?:boolean}>();
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState<'saved'|'failed'|'stale'>();
  const labels = { FD:c.fixedDeposit,RD:c.recurringDeposit,LOAN:c.customerLoanSchemesTitle };
  const stages:Record<string,string> = { MANAGEMENT:c.companyPolicyManagement,CHECKER:c.customerChecker,
    ACTIVE:c.customerStatusActive,SUPERSEDED:c.companyPolicyPast,REJECTED:c.customerReviewRejected };
  const row = edit?.row;
  const prior = row ?? queue.rows.find(r => r.kind === edit?.kind && r.stage === 'ACTIVE');
  const title = !row ? c.uiNewPolicyRevision : edit?.reject ? c.rejectButton : c.approveButton;
  const notice = message && <InlineNotice tone={message === 'saved' ? 'success':'danger'}
    message={message === 'saved' ? c.dividendSaved : message === 'stale' ? c.companyPolicyStale : c.companyPolicyFailed}/>;
  function open(next:NonNullable<typeof edit>) {
    setMessage(undefined);
    setEdit(next);
  }
  async function save(data:FormData) {
    if (!edit || busy) return;
    setBusy(true);
    try {
      const reason = data.get('reason');
      const result = await reviewPolicy(branch, row ? {
        id:row.id, stage:row.stage, action:edit.reject ? 'REJECT' : row.stage === 'MANAGEMENT' ? 'ENDORSE':'APPROVE',reason,
      } : { action:'SUBMIT',product:edit.kind,maximumRate:data.get('maximumRate'),
        minimumMonths:Number(data.get('minimumMonths')),maximumMonths:Number(data.get('maximumMonths')),reason });
      setMessage(result);
      if (result === 'saved') setEdit(undefined);
      router.refresh();
    } catch { setMessage('failed'); }
    finally { setBusy(false); }
  }
  return <div className="workspace-stack">
    <PanelCard title={c.companyPolicyTitle} subtitle={name} icon="policy">
      <div className="workspace-stack">
        <InlineNotice message={c.companyPolicyHelp}/>
        {!edit && notice}
        <DataTable copy={c} rows={queue.products} rowKey={p=>p.kind} columns={[
          {key:'product',label:c.ph4ProductCol,render:p=>labels[p.kind]},
          {key:'evidence',label:c.customerReviewEvidence,render:p=>p.clause ?
            <details><summary>{c.customerEvidenceVerified} · {p.clause}</summary><code className="company-policy-digest">{p.source}</code></details> : c.companyPolicyStale},
          {key:'actions',label:c.uiActions,render:p=>p.submit &&
            <ActionButton size="sm" onClick={()=>open({kind:p.kind})}>{c.uiNewPolicyRevision}</ActionButton>},
        ]}/>
      </div>
    </PanelCard>
    <PanelCard title={c.uiRevisionHistoryTitle} variant="outlined">
      <DataTable copy={c} rows={queue.rows} rowKey={r=>r.id} columns={[
        {key:'product',label:c.ph4ProductCol,render:r=>labels[r.kind]},
        {key:'revision',label:c.wp29RevisionCol,render:r=>r.revision},
        {key:'stage',label:c.statusLabel,render:r=>stages[r.stage]},
        {key:'rate',label:c.ph3MaxRatePctLabel,render:r=>r.maximumRate},
        {key:'min',label:c.companyPolicyMin,render:r=>r.minimumMonths},
        {key:'max',label:c.ph3MaxMonthsLabel,render:r=>r.maximumMonths},
        {key:'reason',label:c.correctionReason,render:r=><details><summary>{r.people.join(' → ') || c.uiUnavailableLabel}</summary>{r.reason}<p>{r.reviewNote}</p></details>},
        {key:'actions',label:c.uiActions,render:r=><>
          {!r.current && !['REJECTED','SUPERSEDED'].includes(r.stage) && c.companyPolicyStale}
          {r.review && <div className="workspace-stack">
            <ActionButton size="sm" disabled={!r.current} onClick={()=>open({kind:r.kind,row:r})}>{c.approveButton}</ActionButton>
            <ActionButton size="sm" tone="danger" onClick={()=>open({kind:r.kind,row:r,reject:true})}>{c.rejectButton}</ActionButton>
          </div>}
        </>},
      ]}/>
    </PanelCard>
    {edit && <ModalDialog open onClose={()=>{if (!busy) setEdit(undefined)}} title={title}
      subtitle={labels[edit.kind]} closeLabel={c.uiClose}>
      <form className="workspace-stack" action={save}>
        {notice}
        {row && <InlineNotice message={row.reason}/>}
        <div className="nidhi-modal-grid-3">
          <label className="workspace-field">{c.ph3MaxRatePctLabel}<input name="maximumRate" inputMode="decimal" className="form-control" required readOnly={!!row} defaultValue={prior?.maximumRate}/></label>
          <label className="workspace-field">{c.companyPolicyMin}<input name="minimumMonths" type="number" className="form-control" required readOnly={!!row} defaultValue={prior?.minimumMonths}/></label>
          <label className="workspace-field">{c.ph3MaxMonthsLabel}<input name="maximumMonths" type="number" className="form-control" required readOnly={!!row} defaultValue={prior?.maximumMonths}/></label>
        </div>
        <label className="workspace-field">{c.govReasonLabel}<textarea className="form-control" name="reason" required/></label>
        <ActionButton type="submit" disabled={busy}>{row ? title : c.ph4SubmitBtn}</ActionButton>
      </form>
    </ModalDialog>}
  </div>;
}
