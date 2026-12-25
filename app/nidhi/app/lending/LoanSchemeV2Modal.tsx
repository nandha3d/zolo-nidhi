'use client';

import { useState, type FormEvent } from 'react';
import { ModalDialog, InlineNotice } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { NidhiLoanCalculationV2Terms } from '@/lib/nidhi/lendingCalculationV2';

type Term = { id: string; collateralClass: string; maxLtvPct: string; maxTenureMonths: number; memberExposureCap: string };
type Scheme = {
  id: string; schemeCode: string; name: string; minPrincipal: string; minTenureMonths: number;
  calculationTerms?: NidhiLoanCalculationV2Terms | null;
};

export default function LoanSchemeV2Modal({ copy, businessDate, terms, busy, seed, run, onClose }: {
  copy: typeof en.nidhi; businessDate: string; terms: Term[]; busy: boolean; seed: Scheme | null;
  run: (payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>; onClose: () => void;
}) {
  const [termsId, setTermsId] = useState(terms[0]?.id ?? '');
  const [saved, setSaved] = useState<Scheme | null>(seed);
  const [principal, setPrincipal] = useState(seed?.minPrincipal ?? '');
  const [months, setMonths] = useState(seed?.minTenureMonths ?? 12);
  const [date, setDate] = useState(businessDate);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const company = terms.find(t => t.id === termsId);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!company) return;
    const fd = new FormData(event.currentTarget);
    const value = (name: string) => String(fd.get(name) ?? '').trim();
    const repaymentFrequency = value('frequency');
    const scheme = {
      schemeCode: value('code'), name: value('name'), lendingTermsId: company.id,
      collateralClass: company.collateralClass, effectiveFrom: value('from'), effectiveTo: value('to'),
      minPrincipal: value('minPrincipal'), maxPrincipal: value('maxPrincipal'),
      minTenureMonths: Number(value('minMonths')), maxTenureMonths: Number(value('maxMonths')),
      annualRatePct: value('rate'), maxLtvPct: value('ltv'),
      pricingMethod: 'REDUCING_BALANCE_V2', repaymentFrequency,
      calculationTerms: { calculationEngineVersion: 'LOAN_V2', interestMethod: 'REDUCING_BALANCE',
        interestAccrualBasis: 'EQUAL_MONTH', repaymentMethod: value('method'), repaymentFrequency, rounding: value('rounding'), monthEnd: value('monthEnd'),
        ...(fd.has('signedServicing') ? { servicing: { accrualConvention: 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
          afterMaturity: 'STOP_AT_MATURITY', charges: 'NO_CHARGES' } } : {}) },
      allocationOrder: value('allocation').split(','),
      evidenceHash: value('evidence'),
    };
    const row = await run({ command: 'saveCanonicalLoanSchemeDraft', scheme });
    if (row && typeof row.id === 'string') {
      setSaved({ id: row.id, schemeCode: scheme.schemeCode, name: scheme.name, minPrincipal: scheme.minPrincipal,
        minTenureMonths: scheme.minTenureMonths });
      setPrincipal(scheme.minPrincipal); setMonths(scheme.minTenureMonths); setDate(scheme.effectiveFrom);
    }
  }
  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saved) return;
    setResult(await run({ command: 'previewCanonicalLoanScheme', input: { schemeVersionId: saved.id, principal, tenureMonths: months, startDate: date } }));
  }
  return <ModalDialog open onClose={onClose} title={copy.uiLoanSchemeV2} subtitle={copy.uiV2IllustrationNotice} icon="calculate" size="lg" closeLabel={copy.uiClose}>
    <InlineNotice tone="warning" message={copy.uiV2IllustrationNotice} />
    {!saved ? <form className="nidhi-modal-grid-3" onSubmit={e => void save(e)}>
      <label className="workspace-field"><span>{copy.ph4SchemeCodeLabel}</span><input name="code" className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.dep.schemeNameLabel}</span><input name="name" className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.lendingTermsTitle}</span><select className="form-control" value={termsId} onChange={e => setTermsId(e.target.value)} required>
        {terms.map(t => <option key={t.id} value={t.id}>{t.collateralClass} · {t.maxLtvPct}% · {t.maxTenureMonths}</option>)}
      </select></label>
      <label className="workspace-field"><span>{copy.customerPeriodFromLabel}</span><input name="from" type="date" className="form-control" defaultValue={businessDate} required /></label>
      <label className="workspace-field"><span>{copy.customerPeriodToLabel}</span><input name="to" type="date" className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.customerDepositBandRate}</span><input name="rate" className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.dep.minAmountShort}</span><input name="minPrincipal" className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.dep.maxAmountShort}</span><input name="maxPrincipal" className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.maxLtvPct}</span><input name="ltv" className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.dep.minMonthsShort}</span><input name="minMonths" type="number" min={1} max={120} className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.dep.maxMonthsShort}</span><input name="maxMonths" type="number" min={1} max={120} className="form-control" required /></label>
      <label className="workspace-field"><span>{copy.uiLoanRepaymentMethod}</span><select name="method" className="form-control"><option value="EQUAL_PRINCIPAL">{copy.uiLoanEqualPrincipal}</option><option value="EMI">EMI</option></select></label>
      <label className="workspace-field"><span>{copy.uiLoanRepaymentFrequency}</span><select name="frequency" className="form-control">
        <option value="MONTHLY">{copy.uiFreqMonthly}</option><option value="QUARTERLY">{copy.uiFreqQuarterly}</option><option value="HALF_YEARLY">{copy.uiFreqHalfYearly}</option><option value="ANNUALLY">{copy.uiFreqAnnually}</option>
      </select></label>
      <label className="workspace-field"><span>{copy.uiV2Rounding}</span><select name="rounding" className="form-control"><option value="HALF_UP">{copy.uiRoundHalfUp}</option><option value="HALF_EVEN">{copy.uiRoundHalfEven}</option></select></label>
      <label className="workspace-field"><span>{copy.dep.monthEndRuleLabel}</span><select name="monthEnd" className="form-control"><option value="CLAMP">{copy.uiMonthEndClamp}</option><option value="PRESERVE_END">{copy.uiMonthEndPreserve}</option></select></label>
      <label className="workspace-field"><span>{copy.uiAllocationOrder}</span><select name="allocation" className="form-control"><option value="CHARGES,INTEREST,PRINCIPAL">{copy.uiAllocationChargesFirst}</option><option value="INTEREST,CHARGES,PRINCIPAL">{copy.uiAllocationInterestFirst}</option><option value="PRINCIPAL,INTEREST,CHARGES">{copy.uiAllocationPrincipalFirst}</option></select></label>
      <label className="workspace-field nidhi-span-2"><span>{copy.uiEvidenceDigest}</span><input name="evidence" className="form-control" required pattern="[0-9a-fA-F]{64}" /></label>
      <label className="workspace-field workspace-field--full"><span><input name="signedServicing" type="checkbox" /> {copy.uiV2SignedServicing}</span></label>
      <button type="submit" className="btn btn-primary" disabled={busy || !company}>{copy.dep.saveDraftBtn}</button>
    </form> : <form className="workspace-stack" onSubmit={e => void preview(e)}>
      <strong>{saved.name} · {saved.schemeCode}</strong>
      <div className="nidhi-modal-grid-3">
        <label className="workspace-field"><span>{copy.uiPreviewPrincipal}</span><input className="form-control" required value={principal} onChange={e => { setPrincipal(e.target.value); setResult(null); }} /></label>
        <label className="workspace-field"><span>{copy.tenureMonths}</span><input type="number" min={1} max={120} className="form-control" value={months} onChange={e => { setMonths(Number(e.target.value)); setResult(null); }} /></label>
        <label className="workspace-field"><span>{copy.customerPeriodFromLabel}</span><input type="date" required className="form-control" value={date} onChange={e => { setDate(e.target.value); setResult(null); }} /></label>
      </div>
      <button type="submit" className="btn btn-secondary" disabled={busy}>{copy.uiRefreshIllustration}</button>
      {result && <div className="workspace-stack">
        <div className="nidhi-modal-grid-3"><span>{copy.uiPreviewPrincipal}: {String(result.totalPrincipal)}</span><span>{copy.uiPreviewInterest}: {String(result.totalInterest)}</span><span>{copy.uiPreviewGross}: {String(result.totalPayable)}</span></div>
        {Array.isArray(result.diagnostics) && result.diagnostics.map(d => <InlineNotice key={String(d)} tone="warning" message={String(d)} />)}
        {Array.isArray(result.schedule) && <div className="nidhi-table-scroll"><table className="nidhi-table"><thead><tr><th>{copy.customerPeriodFromLabel}</th><th>{copy.uiPreviewPrincipal}</th><th>{copy.uiPreviewInterest}</th><th>{copy.uiPreviewGross}</th></tr></thead><tbody>{result.schedule.map((r: Record<string, unknown>) => <tr key={String(r.instalmentNo)}><td>{String(r.dueDate)}</td><td>{String(r.principalComponent)}</td><td>{String(r.interestComponent)}</td><td>{String(r.totalDue)}</td></tr>)}</tbody></table></div>}
      </div>}
    </form>}
  </ModalDialog>;
}
