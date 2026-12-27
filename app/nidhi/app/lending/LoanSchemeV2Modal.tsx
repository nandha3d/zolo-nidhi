'use client';

import { useState, type FormEvent } from 'react';
import { ActionButton, ModalDialog, InlineNotice } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { NidhiLoanCalculationV2Terms } from '@/lib/nidhi/lendingCalculationV2';
import type { LoanRateSlabTriggerKind } from '@/lib/nidhi/loanRateSlabs';

export type LoanSchemeV2ModalMode = 'create' | 'edit' | 'revise' | 'preview';

type Term = {
  id: string;
  collateralClass: string;
  maxLtvPct: string;
  maxTenureMonths: number;
  memberExposureCap: string;
  companyRateCap?: string | null;
};

export type CanonicalLoanSchemeItem = {
  id: string;
  schemeCode: string;
  name: string;
  revisionNumber?: number;
  lendingTermsId?: string;
  collateralClass?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  minPrincipal: string;
  maxPrincipal?: string;
  annualRatePct?: string;
  maxLtvPct?: string;
  minTenureMonths: number;
  maxTenureMonths?: number;
  repaymentFrequency?: string;
  allocationOrder?: string[];
  calculationTerms?: NidhiLoanCalculationV2Terms | null;
};

type DraftTier = {
  key: number;
  label: string;
  triggerKind: LoanRateSlabTriggerKind;
  fromValue: string;
  toValue: string;
  annualRatePct: string;
};

type SlabIllustrationPayload = {
  principal: string;
  rounding: string;
  rows: Array<{
    label: string;
    triggerKind: LoanRateSlabTriggerKind;
    fromValue: number;
    toValue: number | null;
    annualRatePct: string;
    monthlyInterest: string;
  }>;
};

function buildInitialTiers(seed: CanonicalLoanSchemeItem | null, isSeeded: boolean): { tiers: DraftTier[]; nextKey: number } {
  const existing = isSeeded ? seed?.calculationTerms?.rateSlabs?.tiers : undefined;
  if (existing && existing.length > 0) {
    return {
      tiers: existing.map((tier, idx) => ({
        key: idx + 1,
        label: tier.label,
        triggerKind: tier.triggerKind,
        fromValue: String(tier.fromValue),
        toValue: tier.toValue === null ? '' : String(tier.toValue),
        annualRatePct: tier.annualRatePct,
      })),
      nextKey: existing.length + 1,
    };
  }
  return {
    tiers: [{ key: 1, label: '', triggerKind: 'DUE_DAY_WINDOW', fromValue: '', toValue: '', annualRatePct: '' }],
    nextKey: 2,
  };
}

export default function LoanSchemeV2Modal({
  copy,
  businessDate,
  terms,
  busy,
  mode,
  seed,
  run,
  onClose,
}: {
  copy: typeof en.nidhi;
  businessDate: string;
  terms: Term[];
  busy: boolean;
  mode: LoanSchemeV2ModalMode;
  seed: CanonicalLoanSchemeItem | null;
  run: (payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  onClose: () => void;
}) {
  const isSeeded = (mode === 'edit' || mode === 'revise') && seed !== null;
  const isCalendarSeed = isSeeded && seed.calculationTerms?.interestAccrualBasis === 'CALENDAR_MONTH';
  const initialTiers = buildInitialTiers(seed, isSeeded);

  const [termsId, setTermsId] = useState(
    isSeeded && seed.lendingTermsId && terms.some(t => t.id === seed.lendingTermsId)
      ? seed.lendingTermsId
      : (terms[0]?.id ?? ''),
  );
  const [saved, setSaved] = useState<CanonicalLoanSchemeItem | null>(mode === 'preview' ? seed : null);
  const [principal, setPrincipal] = useState(seed?.minPrincipal ?? '');
  const [months, setMonths] = useState(seed?.minTenureMonths ?? 12);
  const [date, setDate] = useState(seed?.effectiveFrom ?? businessDate);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [ratePricingMode, setRatePricingMode] = useState<'STATUTORY_RULE_16' | 'CLIENT_CUSTOM_SLAB'>(
    isSeeded && seed.calculationTerms?.rateSlabs?.policyMode === 'CLIENT_CUSTOM_SLAB'
      ? 'CLIENT_CUSTOM_SLAB'
      : 'STATUTORY_RULE_16',
  );
  const [nextKey, setNextKey] = useState(initialTiers.nextKey);
  const [tiers, setTiers] = useState<DraftTier[]>(initialTiers.tiers);
  const [formError, setFormError] = useState<string | null>(null);
  const [calendar, setCalendar] = useState(isCalendarSeed);
  const company = terms.find(t => t.id === termsId);

  const modalTitle =
    mode === 'edit'
      ? copy.uiLoanSchemeEditTitle
      : mode === 'revise'
        ? copy.uiLoanSchemeReviseTitle
        : mode === 'preview'
          ? copy.uiLoanSchemePreviewTitle
          : copy.uiLoanSchemeV2;

  function addTier() {
    setTiers(prev => [...prev, { key: nextKey, label: '', triggerKind: 'OVERDUE_MONTHS', fromValue: '', toValue: '', annualRatePct: '' }]);
    setNextKey(k => k + 1);
  }

  function removeTier(key: number) {
    setTiers(prev => prev.length > 1 ? prev.filter(t => t.key !== key) : prev);
  }

  function updateTier(key: number, patch: Partial<DraftTier>) {
    setTiers(prev => prev.map(t => t.key === key ? { ...t, ...patch } : t));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!company) return;
    setFormError(null);
    const fd = new FormData(event.currentTarget);
    const value = (name: string) => String(fd.get(name) ?? '').trim();
    const repaymentFrequency = calendar ? 'MONTHLY' : value('frequency');
    let rateSlabs: {
      policyMode: 'CLIENT_CUSTOM_SLAB';
      rateInterpretation: 'FINAL_ANNUAL_PCT';
      tiers: Array<{ label: string; triggerKind: LoanRateSlabTriggerKind; fromValue: number; toValue: number | null; annualRatePct: string }>;
    } | undefined;

    if (ratePricingMode === 'CLIENT_CUSTOM_SLAB') {
      const normalized = tiers.map(t => ({
        label: t.label.trim(),
        triggerKind: t.triggerKind,
        fromValue: Number(t.fromValue),
        toValue: t.toValue.trim() === '' ? null : Number(t.toValue),
        annualRatePct: t.annualRatePct.trim(),
      }));
      if (normalized.some(t => !t.label || !Number.isInteger(t.fromValue) || (t.toValue !== null && !Number.isInteger(t.toValue)) || !t.annualRatePct)) {
        setFormError(copy.uiLoanRateSlabNotice);
        return;
      }
      rateSlabs = {
        policyMode: 'CLIENT_CUSTOM_SLAB',
        rateInterpretation: 'FINAL_ANNUAL_PCT',
        tiers: normalized,
      };
    }

    const evidence = value('evidence');
    const scheme: Record<string, unknown> = {
      schemeCode: value('code'),
      name: value('name'),
      lendingTermsId: company.id,
      collateralClass: company.collateralClass,
      effectiveFrom: value('from'),
      effectiveTo: value('to'),
      minPrincipal: value('minPrincipal'),
      maxPrincipal: value('maxPrincipal'),
      minTenureMonths: Number(value('minMonths')),
      maxTenureMonths: Number(value('maxMonths')),
      annualRatePct: value('rate'),
      maxLtvPct: value('ltv'),
      pricingMethod: 'REDUCING_BALANCE_V2',
      repaymentFrequency,
      calculationTerms: {
        calculationEngineVersion: 'LOAN_V2',
        interestMethod: 'REDUCING_BALANCE',
        interestAccrualBasis: calendar ? 'CALENDAR_MONTH' : 'EQUAL_MONTH',
        ...(calendar ? { monthlyDueDay: Number(value('monthlyDueDay')) } : {}),
        repaymentMethod: calendar ? 'INTEREST_ONLY' : value('method'),
        repaymentFrequency,
        rounding: value('rounding'),
        monthEnd: value('monthEnd'),
        ...(fd.has('allowMultiTranche') ? { allowMultiTranche: true } : {}),
        ...(rateSlabs ? { rateSlabs } : {}),
        ...(calendar || fd.has('signedServicing') ? {
          servicing: {
            accrualConvention: calendar ? 'ACTUAL_365_FIXED' : 'PRORATE_ANCHORED_EQUAL_MONTH_PERIOD',
            afterMaturity: 'STOP_AT_MATURITY',
            charges: 'NO_CHARGES',
          },
        } : {}),
      },
      allocationOrder: value('allocation').split(','),
      ...(evidence ? { evidenceHash: evidence } : {}),
    };

    const row = await run({
      command: 'saveCanonicalLoanSchemeDraft',
      ...(mode === 'edit' && seed ? { draftId: seed.id } : {}),
      scheme,
    });
    if (row && typeof row.id === 'string') {
      setSaved({
        id: row.id,
        schemeCode: String(scheme.schemeCode),
        name: String(scheme.name),
        minPrincipal: String(scheme.minPrincipal),
        minTenureMonths: Number(scheme.minTenureMonths),
        effectiveFrom: String(scheme.effectiveFrom),
      });
      setPrincipal(String(scheme.minPrincipal));
      setMonths(Number(scheme.minTenureMonths));
      setDate(String(scheme.effectiveFrom));
    }
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saved) return;
    setResult(await run({
      command: 'previewCanonicalLoanScheme',
      input: { schemeVersionId: saved.id, principal, tenureMonths: months, startDate: date },
    }));
  }

  const triggerLabel = (kind: LoanRateSlabTriggerKind) => {
    if (kind === 'DUE_DAY_WINDOW') return copy.uiLoanRateSlabTriggerDueDay;
    if (kind === 'OVERDUE_DAYS') return copy.uiLoanRateSlabTriggerOverdueDays;
    return copy.uiLoanRateSlabTriggerOverdueMonths;
  };

  const slabIllustration = (result?.slabIllustration as SlabIllustrationPayload | null | undefined) ?? null;

  return (
    <ModalDialog
      open
      onClose={onClose}
      title={modalTitle}
      subtitle={copy.uiV2IllustrationNotice}
      icon="calculate"
      size="lg"
      closeLabel={copy.uiClose}
    >
      <div className="workspace-stack">
        <InlineNotice tone="warning" message={copy.uiV2IllustrationNotice} />
        {formError && <InlineNotice tone="danger" message={formError} />}
        {!saved ? (
          <form className="workspace-stack" onSubmit={e => void save(e)}>
            <div className="nidhi-modal-grid-3">
              <label className="workspace-field">
                <span>{copy.ph4SchemeCodeLabel}</span>
                <input
                  name="code"
                  className="form-control"
                  defaultValue={isSeeded ? seed.schemeCode : ''}
                  readOnly={isSeeded}
                  required
                />
              </label>
              <label className="workspace-field">
                <span>{copy.dep.schemeNameLabel}</span>
                <input
                  name="name"
                  className="form-control"
                  defaultValue={isSeeded ? seed.name : ''}
                  required
                />
              </label>
              <label className="workspace-field">
                <span>{copy.lendingTermsTitle}</span>
                <select className="form-control" value={termsId} onChange={e => setTermsId(e.target.value)} required>
                  {terms.map(t => (
                    <option key={t.id} value={t.id}>{t.collateralClass} · {t.maxLtvPct}% · {t.maxTenureMonths}</option>
                  ))}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.customerPeriodFromLabel}</span>
                <input
                  name="from"
                  type="date"
                  className="form-control"
                  defaultValue={isSeeded ? (seed.effectiveFrom ?? businessDate) : businessDate}
                  required
                />
              </label>
              <label className="workspace-field">
                <span>{copy.customerPeriodToLabel}</span>
                <input
                  name="to"
                  type="date"
                  className="form-control"
                  defaultValue={isSeeded ? (seed.effectiveTo ?? '') : ''}
                  required
                />
              </label>
              <label className="workspace-field">
                <span>{copy.customerDepositBandRate}</span>
                <input
                  name="rate"
                  className="form-control"
                  defaultValue={isSeeded ? (seed.annualRatePct ?? '') : ''}
                  required
                />
                {company?.companyRateCap && (
                  <small className="workspace-muted">{copy.securityRateCap} {company.companyRateCap}%</small>
                )}
              </label>
              <label className="workspace-field">
                <span>{copy.dep.minAmountShort}</span>
                <input
                  name="minPrincipal"
                  className="form-control"
                  defaultValue={isSeeded ? seed.minPrincipal : ''}
                  required
                />
              </label>
              <label className="workspace-field">
                <span>{copy.dep.maxAmountShort}</span>
                <input
                  name="maxPrincipal"
                  className="form-control"
                  defaultValue={isSeeded ? (seed.maxPrincipal ?? '') : ''}
                  required
                />
              </label>
              <label className="workspace-field">
                <span>{copy.maxLtvPct}</span>
                <input
                  name="ltv"
                  className="form-control"
                  defaultValue={isSeeded ? (seed.maxLtvPct ?? '') : ''}
                  required
                />
              </label>
              <label className="workspace-field">
                <span>{copy.dep.minMonthsShort}</span>
                <input
                  name="minMonths"
                  type="number"
                  min={1}
                  max={120}
                  className="form-control"
                  defaultValue={isSeeded ? seed.minTenureMonths : ''}
                  required
                />
              </label>
              <label className="workspace-field">
                <span>{copy.dep.maxMonthsShort}</span>
                <input
                  name="maxMonths"
                  type="number"
                  min={1}
                  max={120}
                  className="form-control"
                  defaultValue={isSeeded ? (seed.maxTenureMonths ?? '') : ''}
                  required
                />
              </label>
              <label className="workspace-field">
                <span>{copy.uiLoanRepaymentMethod}</span>
                <select
                  name="method"
                  className="form-control"
                  defaultValue={isCalendarSeed ? 'CALENDAR_MONTH' : (isSeeded ? (seed.calculationTerms?.repaymentMethod ?? 'EQUAL_PRINCIPAL') : 'EQUAL_PRINCIPAL')}
                  onChange={e => setCalendar(e.target.value === 'CALENDAR_MONTH')}
                >
                  <option value="EQUAL_PRINCIPAL">{copy.uiLoanEqualPrincipal}</option>
                  <option value="EMI">EMI</option>
                  <option value="INTEREST_ONLY">{copy.uiLoanInterestOnly}</option>
                  <option value="CALENDAR_MONTH">{copy.uiCalendarLoan}</option>
                </select>
              </label>
              {calendar ? (
                <label className="workspace-field">
                  <span>{copy.uiLoanRateSlabTriggerDueDay}</span>
                  <input
                    className="form-control"
                    name="monthlyDueDay"
                    type="number"
                    min={1}
                    max={31}
                    defaultValue={isSeeded && seed.calculationTerms?.monthlyDueDay ? seed.calculationTerms.monthlyDueDay : ''}
                    required
                  />
                </label>
              ) : (
                <label className="workspace-field">
                  <span>{copy.uiLoanRepaymentFrequency}</span>
                  <select
                    name="frequency"
                    className="form-control"
                    defaultValue={isSeeded ? (seed.calculationTerms?.repaymentFrequency ?? seed.repaymentFrequency ?? 'MONTHLY') : 'MONTHLY'}
                  >
                    <option value="MONTHLY">{copy.uiFreqMonthly}</option>
                    <option value="QUARTERLY">{copy.uiFreqQuarterly}</option>
                    <option value="HALF_YEARLY">{copy.uiFreqHalfYearly}</option>
                    <option value="ANNUALLY">{copy.uiFreqAnnually}</option>
                  </select>
                </label>
              )}
              <label className="workspace-field">
                <span>{copy.uiV2Rounding}</span>
                <select
                  name="rounding"
                  className="form-control"
                  defaultValue={isSeeded ? (seed.calculationTerms?.rounding ?? 'HALF_UP') : 'HALF_UP'}
                >
                  <option value="HALF_UP">{copy.uiRoundHalfUp}</option>
                  <option value="HALF_EVEN">{copy.uiRoundHalfEven}</option>
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.dep.monthEndRuleLabel}</span>
                <select
                  name="monthEnd"
                  className="form-control"
                  defaultValue={isSeeded ? (seed.calculationTerms?.monthEnd ?? 'CLAMP') : 'CLAMP'}
                >
                  <option value="CLAMP">{copy.uiMonthEndClamp}</option>
                  <option value="PRESERVE_END">{copy.uiMonthEndPreserve}</option>
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.uiAllocationOrder}</span>
                <select
                  name="allocation"
                  className="form-control"
                  defaultValue={isSeeded && seed.allocationOrder?.length === 3 ? seed.allocationOrder.join(',') : 'CHARGES,INTEREST,PRINCIPAL'}
                >
                  <option value="CHARGES,INTEREST,PRINCIPAL">{copy.uiAllocationChargesFirst}</option>
                  <option value="INTEREST,CHARGES,PRINCIPAL">{copy.uiAllocationInterestFirst}</option>
                  <option value="PRINCIPAL,INTEREST,CHARGES">{copy.uiAllocationPrincipalFirst}</option>
                </select>
              </label>
              <label className="workspace-field nidhi-span-2">
                <span>{copy.uiEvidenceDigest}</span>
                <input name="evidence" className="form-control" pattern="[0-9a-fA-F]{64}" />
                <small className="workspace-muted">{copy.uiLoanEvidenceOptionalHint}</small>
              </label>
              <label className="workspace-field workspace-field--full">
                <span>{copy.uiLoanRatePricingMode}</span>
                <select
                  className="form-control"
                  value={ratePricingMode}
                  onChange={e => setRatePricingMode(e.target.value as 'STATUTORY_RULE_16' | 'CLIENT_CUSTOM_SLAB')}
                >
                  <option value="STATUTORY_RULE_16">{copy.uiLoanRatePricingStatutory}</option>
                  <option value="CLIENT_CUSTOM_SLAB">{copy.uiLoanRatePricingCustomSlab}</option>
                </select>
              </label>
            </div>

            {ratePricingMode === 'CLIENT_CUSTOM_SLAB' && (
              <div className="nidhi-slab-builder">
                <div className="nidhi-slab-builder__head">
                  <h4 className="nidhi-slab-builder__title">{copy.uiLoanRateSlabTiersTitle}</h4>
                  <ActionButton type="button" variant="outline-pill" size="sm" icon="add" onClick={addTier}>
                    {copy.uiLoanRateSlabAddTier}
                  </ActionButton>
                </div>
                <InlineNotice tone="warning" message={copy.uiLoanRateSlabNotice} />
                {tiers.map((tier) => (
                  <div key={tier.key} className="nidhi-slab-builder__row">
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabLabel}</span>
                      <input
                        className="form-control"
                        required
                        value={tier.label}
                        onChange={e => updateTier(tier.key, { label: e.target.value })}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabTrigger}</span>
                      <select
                        className="form-control"
                        value={tier.triggerKind}
                        onChange={e => updateTier(tier.key, { triggerKind: e.target.value as LoanRateSlabTriggerKind })}
                      >
                        <option value="DUE_DAY_WINDOW">{copy.uiLoanRateSlabTriggerDueDay}</option>
                        <option value="OVERDUE_DAYS">{copy.uiLoanRateSlabTriggerOverdueDays}</option>
                        <option value="OVERDUE_MONTHS">{copy.uiLoanRateSlabTriggerOverdueMonths}</option>
                      </select>
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabFrom}</span>
                      <input
                        type="number"
                        min={tier.triggerKind === 'DUE_DAY_WINDOW' ? 1 : 0}
                        max={tier.triggerKind === 'DUE_DAY_WINDOW' ? 31 : undefined}
                        className="form-control"
                        required
                        value={tier.fromValue}
                        onChange={e => updateTier(tier.key, { fromValue: e.target.value })}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabTo}</span>
                      <input
                        type="number"
                        min={1}
                        max={tier.triggerKind === 'DUE_DAY_WINDOW' ? 31 : undefined}
                        className="form-control"
                        value={tier.toValue}
                        onChange={e => updateTier(tier.key, { toValue: e.target.value })}
                      />
                    </label>
                    <label className="workspace-field">
                      <span>{copy.uiLoanRateSlabRatePct}</span>
                      <input
                        className="form-control"
                        inputMode="decimal"
                        required
                        value={tier.annualRatePct}
                        onChange={e => updateTier(tier.key, { annualRatePct: e.target.value })}
                      />
                    </label>
                    <ActionButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={tiers.length <= 1}
                      onClick={() => removeTier(tier.key)}
                    >
                      {copy.uiLoanRateSlabRemoveTier}
                    </ActionButton>
                  </div>
                ))}
              </div>
            )}

            <label className="workspace-field workspace-field--full">
              <span>
                <input
                  name="allowMultiTranche"
                  type="checkbox"
                  defaultChecked={isSeeded ? Boolean(seed.calculationTerms?.allowMultiTranche) : false}
                />{' '}
                {copy.uiLoanAllowMultiTranche}
              </span>
            </label>
            {calendar ? (
              <InlineNotice tone="info" message={copy.uiCalendarLoanHelp} />
            ) : (
              <label className="workspace-field workspace-field--full">
                <span>
                  <input
                    name="signedServicing"
                    type="checkbox"
                    defaultChecked={isSeeded ? Boolean(seed.calculationTerms?.servicing) : false}
                  />{' '}
                  {copy.uiV2SignedServicing}
                </span>
              </label>
            )}
            <div className="workspace-form-actions">
              <ActionButton type="button" variant="secondary" size="sm" onClick={onClose}>
                {copy.uiCancelBtn}
              </ActionButton>
              <button type="submit" className="btn btn-primary" disabled={busy || !company}>
                {copy.dep.saveDraftBtn}
              </button>
            </div>
          </form>
        ) : (
          <form className="workspace-stack" onSubmit={e => void preview(e)}>
            <strong>{saved.name} · {saved.schemeCode}</strong>
            <div className="nidhi-modal-grid-3">
              <label className="workspace-field">
                <span>{copy.uiPreviewPrincipal}</span>
                <input className="form-control" required value={principal} onChange={e => { setPrincipal(e.target.value); setResult(null); }} />
              </label>
              <label className="workspace-field">
                <span>{copy.tenureMonths}</span>
                <input type="number" min={1} max={120} className="form-control" value={months} onChange={e => { setMonths(Number(e.target.value)); setResult(null); }} />
              </label>
              <label className="workspace-field">
                <span>{copy.customerPeriodFromLabel}</span>
                <input type="date" required className="form-control" value={date} onChange={e => { setDate(e.target.value); setResult(null); }} />
              </label>
            </div>
            <button type="submit" className="btn btn-secondary" disabled={busy}>{copy.uiRefreshIllustration}</button>
            {result && (
              <div className="workspace-stack">
                <div className="nidhi-modal-grid-3">
                  <span>{copy.uiPreviewPrincipal}: {String(result.totalPrincipal)}</span>
                  <span>{copy.uiPreviewInterest}: {String(result.totalInterest)}</span>
                  <span>{copy.uiPreviewGross}: {String(result.totalPayable)}</span>
                </div>
                {Array.isArray(result.diagnostics) && result.diagnostics.map(d => (
                  <InlineNotice key={String(d)} tone="warning" message={String(d)} />
                ))}
                {slabIllustration && slabIllustration.rows.length > 0 && (
                  <div className="nidhi-table-scroll">
                    <table className="nidhi-table">
                      <thead>
                        <tr>
                          <th>{copy.uiLoanRateSlabLabel}</th>
                          <th>{copy.uiLoanRateSlabTrigger}</th>
                          <th>{copy.uiLoanRateSlabFrom}</th>
                          <th>{copy.uiLoanRateSlabTo}</th>
                          <th>{copy.uiLoanRateSlabRatePct}</th>
                          <th>{copy.uiLoanRateSlabMonthlyInterest}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {slabIllustration.rows.map((r, idx) => (
                          <tr key={`${r.label}-${idx}`}>
                            <td>{r.label}</td>
                            <td>{triggerLabel(r.triggerKind)}</td>
                            <td>{r.fromValue}</td>
                            <td>{r.toValue ?? '∞'}</td>
                            <td>{r.annualRatePct}%</td>
                            <td>{r.monthlyInterest}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {typeof result.maximumRatePct === 'string' && <span>{copy.quoteMaxAllowedRate} {result.maximumRatePct}</span>}
                {Array.isArray(result.schedule) && (
                  <div className="nidhi-table-scroll">
                    <table className="nidhi-table">
                      <thead>
                        <tr>
                          <th>{copy.dueDateLabel}</th>
                          <th>{copy.uiPreviewPrincipal}</th>
                          <th>{copy.uiPreviewInterest}</th>
                          <th>{copy.uiPreviewGross}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.schedule.map((r: Record<string, unknown>) => (
                          <tr key={String(r.instalmentNo)}>
                            <td>{String(r.dueDate)}</td>
                            <td>{String(r.principalComponent)}</td>
                            <td>{String(r.interestComponent)}</td>
                            <td>{String(r.totalDue)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </form>
        )}
      </div>
    </ModalDialog>
  );
}
