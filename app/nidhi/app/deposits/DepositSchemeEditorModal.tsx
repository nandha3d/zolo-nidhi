'use client';

import { useMemo, useState } from 'react';
import {
  ActionButton,
  InlineNotice,
  ModalDialog,
  StatusBadge,
  StepTimeline,
  type StepTimelineItem,
} from '@/components/nidhi/ui';
import type { DepositCommandRunner, DepositCopy, DepositsWorkspaceData } from './depositTypes';

type ProductVersionRow = DepositsWorkspaceData['productVersions'][number];

type RateBandDraft = {
  minMonths: number;
  maxMonths: number;
  minAmount: string;
  maxAmount: string;
  annualRate: string;
};

type ClosureTierDraft = {
  minMonths: number;
  maxMonths: number;
  annualRate: string;
};

export function formatDepositCalcMethod(copy: DepositCopy, value: string): string {
  switch (value) {
    case 'SIMPLE_ACTUAL_365': return copy.uiCalcSimple365;
    case 'COMPOUND_QUARTERLY_ACTUAL_365': return copy.uiCalcCompoundQ365;
    case 'SIMPLE_EQUAL_MONTHS': return copy.uiCalcSimpleMonths;
    default: return value;
  }
}

export function formatDepositPayoutFreq(copy: DepositCopy, value: string): string {
  switch (value) {
    case 'MATURITY': return copy.uiFreqMaturity;
    case 'MONTHLY': return copy.uiFreqMonthly;
    case 'QUARTERLY': return copy.uiFreqQuarterly;
    case 'ANNUALLY': return copy.uiFreqAnnually;
    default: return value;
  }
}

export function formatMaturityInstruction(copy: DepositCopy, value: string): string {
  switch (value) {
    case 'PAYOUT_TO_BANK': return copy.uiMatPayoutBank;
    case 'RENEW_PRINCIPAL': return copy.uiMatRenewPrincipal;
    case 'RENEW_PRINCIPAL_AND_INTEREST': return copy.uiMatRenewBoth;
    default: return value;
  }
}

export default function DepositSchemeEditorModal({
  open,
  onClose,
  copy,
  businessDate,
  reviewerRole,
  policyCeilingPct,
  seedVersion,
  seedKind,
  busy,
  runCommand,
}: {
  open: boolean;
  onClose: () => void;
  copy: DepositCopy;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  policyCeilingPct: number;
  seedVersion: ProductVersionRow | null;
  seedKind: 'FD' | 'RD';
  busy: boolean;
  runCommand: DepositCommandRunner;
}) {
  const d = copy.dep;
  const isEditingDraft = Boolean(seedVersion && !seedVersion.approved);
  const [step, setStep] = useState(0);
  const [schKind, setSchKind] = useState<'FD' | 'RD'>(seedVersion?.kind === 'RD' ? 'RD' : seedVersion?.kind === 'FD' ? 'FD' : seedKind);
  const [schCode, setSchCode] = useState(seedVersion?.code ?? '');
  const [schName, setSchName] = useState(seedVersion?.name ?? '');
  const [schVersionCode, setSchVersionCode] = useState(
    seedVersion ? (seedVersion.approved ? `${seedVersion.versionCode}-next` : seedVersion.versionCode) : 'v1',
  );
  const [schFrom, setSchFrom] = useState(seedVersion?.effectiveFrom ?? businessDate);
  const [schThrough, setSchThrough] = useState(seedVersion?.effectiveTo ?? '2099-12-31');
  const [schMinMonths, setSchMinMonths] = useState(seedVersion?.terms.minimumMonths ?? 12);
  const [schMaxMonths, setSchMaxMonths] = useState(seedVersion?.terms.maximumMonths ?? 36);
  const [schAllowedTenures, setSchAllowedTenures] = useState(seedVersion?.terms.allowedTenures?.join(', ') ?? '');
  const [schMinAmt, setSchMinAmt] = useState(seedVersion?.terms.minimumAmount ?? '1000.00');
  const [schMaxAmt, setSchMaxAmt] = useState(seedVersion?.terms.maximumAmount ?? '500000.00');
  const [schIncrement, setSchIncrement] = useState(seedVersion?.terms.amountIncrement ?? '100.00');
  const [schCalc, setSchCalc] = useState<'SIMPLE_ACTUAL_365' | 'COMPOUND_QUARTERLY_ACTUAL_365' | 'SIMPLE_EQUAL_MONTHS'>(
    seedVersion?.terms.calculation ?? 'SIMPLE_ACTUAL_365',
  );
  const [schPayoutFreq, setSchPayoutFreq] = useState<'MATURITY' | 'MONTHLY' | 'QUARTERLY' | 'ANNUALLY'>(
    seedVersion?.terms.payoutFrequency ?? 'MATURITY',
  );
  const [schFirstContrib, setSchFirstContrib] = useState<'OPENING' | 'NEXT_DUE'>(
    seedVersion?.terms.firstContribution ?? 'OPENING',
  );
  const [schMonthEnd, setSchMonthEnd] = useState<'CLAMP' | 'PRESERVE_END'>(
    seedVersion?.terms.monthEnd ?? 'CLAMP',
  );
  const [schMaturityShift, setSchMaturityShift] = useState<'NONE' | 'NEXT_WORKING_DAY'>(
    seedVersion?.terms.calendar.maturityShift ?? 'NEXT_WORKING_DAY',
  );
  const [schGraceDays, setSchGraceDays] = useState(seedVersion?.terms.graceDays ?? 5);
  const [schLateFeeRate, setSchLateFeeRate] = useState(seedVersion?.terms.lateFeeRatePct ?? '0.00');
  const [schMatInstruction, setSchMatInstruction] = useState<'PAYOUT_TO_BANK' | 'RENEW_PRINCIPAL' | 'RENEW_PRINCIPAL_AND_INTEREST'>(
    seedVersion?.terms.maturityInstructionDefault ?? 'PAYOUT_TO_BANK',
  );
  const [schAutoRenew, setSchAutoRenew] = useState(Boolean(seedVersion?.terms.autoRenewOptIn));
  const [schPartial, setSchPartial] = useState(Boolean(seedVersion?.terms.partialContributions));
  const [schEarly, setSchEarly] = useState(Boolean(seedVersion?.terms.earlyContributions));
  const [schLate, setSchLate] = useState(Boolean(seedVersion?.terms.lateContributions ?? true));
  const seedClosure = seedVersion?.terms.settlementPolicy?.prematureClosure;
  const [schPolicyMode, setSchPolicyMode] = useState<'STATUTORY_RULE_13_6' | 'CLIENT_CUSTOM_SLAB'>(
    seedClosure?.policyMode ?? 'STATUTORY_RULE_13_6',
  );
  const [schLockIn, setSchLockIn] = useState(seedClosure?.minLockInMonths ?? 3);
  const [schNoIntBefore, setSchNoIntBefore] = useState(seedClosure?.noInterestBeforeMonths ?? 6);
  const [schPenaltyPct, setSchPenaltyPct] = useState(seedClosure?.penaltyRateReductionPct ?? '2.00');
  const [schClosurePolicyRef, setSchClosurePolicyRef] = useState(seedVersion?.terms.closurePolicyRef ?? '');
  const [schTaxPolicyRef, setSchTaxPolicyRef] = useState(seedVersion?.terms.taxPolicyRef ?? '');
  const [schDisclosureVersionRef, setSchDisclosureVersionRef] = useState(seedVersion?.terms.disclosureVersionRef ?? '');
  const [schTaxTreatment, setSchTaxTreatment] = useState<'SYNTHETIC_NO_WITHHOLDING' | 'APPROVED_WITHHOLDING_POLICY'>(
    seedVersion?.terms.settlementPolicy?.taxTreatment ?? 'APPROVED_WITHHOLDING_POLICY',
  );
  const [schBands, setSchBands] = useState<RateBandDraft[]>(
    seedVersion?.rateBands.length
      ? seedVersion.rateBands.map((b) => ({ ...b }))
      : [{ minMonths: 12, maxMonths: 36, minAmount: '1000.00', maxAmount: '500000.00', annualRate: '' }],
  );
  const [schClosureTiers, setSchClosureTiers] = useState<ClosureTierDraft[]>(
    seedClosure?.elapsedRates.length
      ? seedClosure.elapsedRates.map((t) => ({ minMonths: t.fromMonths, maxMonths: t.toMonths, annualRate: t.annualRate }))
      : [
          { minMonths: 6, maxMonths: 12, annualRate: '7.00' },
          { minMonths: 13, maxMonths: 36, annualRate: '8.00' },
        ],
  );

  const parsedAllowedTenures = useMemo(
    () =>
      schAllowedTenures
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0),
    [schAllowedTenures],
  );

  const diagnostics = useMemo(() => {
    const issues: string[] = [];
    if (!schCode.trim() || !schName.trim()) issues.push(copy.uiSchemeIdentityReq);
    if (schBands.length === 0) issues.push(copy.uiRateBandReq);
    for (let i = 0; i < schBands.length; i += 1) {
      const b = schBands[i];
      if (!b.annualRate.trim() || Number(b.annualRate) <= 0) issues.push(`#${i + 1}: ${d.annualRateShort}`);
      if (b.minMonths > b.maxMonths) issues.push(`#${i + 1}: ${d.minMonthsShort} > ${d.maxMonthsShort}`);
      if (Number(b.minAmount) > Number(b.maxAmount)) issues.push(`#${i + 1}: ${d.minAmountShort} > ${d.maxAmountShort}`);
      if (Number(b.annualRate) > policyCeilingPct) issues.push(`#${i + 1}: ${b.annualRate}% > ${policyCeilingPct}%`);
    }
    if (schPolicyMode === 'CLIENT_CUSTOM_SLAB') {
      if (schLockIn > schNoIntBefore || Number(schPenaltyPct) < 0 || Number(schPenaltyPct) > policyCeilingPct) {
        issues.push(copy.uiClosureTierInvalid);
      }
      if (schClosureTiers.length === 0) {
        issues.push(copy.uiClosureTierReq);
      } else {
        const sortedTiers = [...schClosureTiers].sort((a, b) => a.minMonths - b.minMonths);
        for (let i = 0; i < sortedTiers.length; i += 1) {
          const tier = sortedTiers[i];
          const rate = Number(tier.annualRate);
          if (tier.minMonths > tier.maxMonths || Number.isNaN(rate) || rate < 0 || rate > policyCeilingPct) {
            issues.push(`#${i + 1}: ${copy.uiClosureTierInvalid}`);
          }
          if (i > 0 && sortedTiers[i - 1].maxMonths >= tier.minMonths) {
            issues.push(`#${i + 1}: ${copy.uiClosureTierOverlap}`);
          }
        }
      }
    } else {
      if (schLockIn < 3) issues.push(copy.uiRule13LockInHint);
      if (schNoIntBefore < 6) issues.push(copy.uiRule13NoIntHint);
      if (Number(schPenaltyPct) < 2) issues.push(copy.uiRule13PenaltyHint);
    }
    return issues;
  }, [schCode, schName, schBands, schPolicyMode, schLockIn, schNoIntBefore, schPenaltyPct, schClosureTiers, policyCeilingPct, copy, d]);

  function buildPayload() {
    return {
      ...(isEditingDraft && seedVersion ? { versionId: seedVersion.id } : {}),
      code: schCode.trim().toLowerCase(),
      name: schName.trim(),
      kind: schKind,
      versionCode: schVersionCode.trim(),
      effectiveFrom: schFrom,
      effectiveThrough: schThrough,
      terms: {
        currency: 'INR' as const,
        minimumMonths: schMinMonths,
        maximumMonths: schMaxMonths,
        ...(parsedAllowedTenures.length > 0 ? { allowedTenures: parsedAllowedTenures } : {}),
        minimumAmount: schMinAmt.trim(),
        maximumAmount: schMaxAmt.trim(),
        ...(schIncrement.trim() ? { amountIncrement: schIncrement.trim() } : {}),
        rateBands: schBands,
        calculation: schCalc,
        rounding: 'HALF_UP' as const,
        contributionFrequency: schKind === 'FD' ? ('LUMP_SUM' as const) : ('MONTHLY' as const),
        firstContribution: schKind === 'FD' ? ('OPENING' as const) : schFirstContrib,
        payoutFrequency: schKind === 'RD' ? ('MATURITY' as const) : schPayoutFreq,
        monthEnd: schMonthEnd,
        calendar: {
          version: 'cal-1',
          holidays: [],
          nonWorkingWeekdays: [],
          maturityShift: schMaturityShift,
          contributionHolidays: 'INCLUDE' as const,
        },
        partialContributions: schKind === 'RD' ? schPartial : false,
        earlyContributions: schKind === 'RD' ? schEarly : false,
        lateContributions: schKind === 'RD' ? schLate : false,
        graceDays: schGraceDays,
        lateFeeRatePct: schLateFeeRate.trim(),
        maturityInstructionDefault: schMatInstruction,
        autoRenewOptIn: schAutoRenew,
        closurePolicyRef: schClosurePolicyRef.trim() || (schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? 'cls-client-custom' : 'cls-rule-13-6'),
        taxPolicyRef: schTaxPolicyRef.trim() || 'tax-policy-v1',
        disclosureVersionRef: schDisclosureVersionRef.trim() || 'disc-v1',
        settlementPolicy: {
          taxTreatment: schTaxTreatment,
          evidenceHash: '0'.repeat(64),
          prematureClosure: {
            policyMode: schPolicyMode,
            minLockInMonths: schLockIn,
            noInterestBeforeMonths: schNoIntBefore,
            penaltyRateReductionPct: schPenaltyPct.trim(),
            elapsedRates: schClosureTiers.map((t) => ({
              fromMonths: t.minMonths,
              toMonths: t.maxMonths,
              annualRate: t.annualRate,
            })),
          },
        },
      },
    };
  }

  async function save(submitAfterSave: boolean) {
    const saved = await runCommand(
      { command: 'saveSchemeDraft', draft: buildPayload() },
      submitAfterSave ? { silent: true } : { successMessage: copy.dividendSaved },
    );
    if (!saved) return;
    const savedId = typeof saved.id === 'string' ? saved.id : isEditingDraft ? seedVersion?.id : undefined;
    if (submitAfterSave && savedId) {
      await runCommand(
        { command: 'submitSchemeVersion', versionId: savedId },
        { successMessage: d.approvalRecordedBadge },
      );
    }
    onClose();
  }

  const wizardSteps: StepTimelineItem[] = [
    { id: 's0', label: d.stepBasics, icon: 'badge', status: step === 0 ? 'active' : step > 0 ? 'done' : 'pending', onSelect: () => setStep(0) },
    { id: 's1', label: d.stepRatesCalc, icon: 'percent', status: step === 1 ? 'active' : step > 1 ? 'done' : 'pending', onSelect: () => setStep(1) },
    { id: 's2', label: d.stepClosureMaturity, icon: 'rule', status: step === 2 ? 'active' : step > 2 ? 'done' : 'pending', onSelect: () => setStep(2) },
    { id: 's3', label: d.stepPreviewSubmit, icon: 'fact_check', status: step === 3 ? 'active' : diagnostics.length > 0 ? 'attention' : 'pending', onSelect: () => setStep(3) },
  ];

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={seedVersion ? (isEditingDraft ? `${d.schemeBuilderTitle} · ${seedVersion.name}` : `${d.cloneAsNewVersionBtn} · ${seedVersion.name}`) : `${schKind === 'RD' ? copy.uiNewRdScheme : copy.uiNewFdScheme}`}
      subtitle={d.schemeBuilderSub}
      icon="tune"
      variant="wizard"
      size="lg"
      closeLabel={copy.uiClose}
      headerExtra={(
        <div className="workspace-row-actions">
          <button type="button" className={`btn btn-sm ${schKind === 'FD' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSchKind('FD')}>FD</button>
          <button type="button" className={`btn btn-sm ${schKind === 'RD' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSchKind('RD')}>RD</button>
        </div>
      )}
    >
      <div className="workspace-stack">
        <StepTimeline
          variant="compact-pills"
          size="sm"
          tone="primary"
          ariaLabel={d.schemeBuilderTitle}
          steps={wizardSteps}
        />

        {step === 0 && (
          <div className="nidhi-modal-grid-3">
            <label className="workspace-field nidhi-span-2"><span>{d.schemeNameLabel}</span><input className="form-control" value={schName} onChange={(e) => setSchName(e.target.value)} required /></label>
            <label className="workspace-field"><span>{d.schemeCodeLabel}</span><input className="form-control" value={schCode} onChange={(e) => setSchCode(e.target.value)} required /></label>
            <label className="workspace-field"><span>{d.versionCodeLabel}</span><input className="form-control" value={schVersionCode} onChange={(e) => setSchVersionCode(e.target.value)} required /></label>
            <label className="workspace-field"><span>{d.effectiveFromLabel}</span><input type="date" className="form-control" value={schFrom} onChange={(e) => setSchFrom(e.target.value)} /></label>
            <label className="workspace-field"><span>{d.effectiveToLabel}</span><input type="date" className="form-control" value={schThrough} onChange={(e) => setSchThrough(e.target.value)} /></label>
            <label className="workspace-field"><span>{d.minMonthsShort}</span><input type="number" min={1} className="form-control" value={schMinMonths} onChange={(e) => setSchMinMonths(Number(e.target.value))} /></label>
            <label className="workspace-field"><span>{d.maxMonthsShort}</span><input type="number" min={1} className="form-control" value={schMaxMonths} onChange={(e) => setSchMaxMonths(Number(e.target.value))} /></label>
            <label className="workspace-field"><span>{d.allowedTenuresLabel}</span><input className="form-control" value={schAllowedTenures} onChange={(e) => setSchAllowedTenures(e.target.value)} placeholder="12, 24, 36" /></label>
            <label className="workspace-field"><span>{d.minAmountShort}</span><input className="form-control" value={schMinAmt} onChange={(e) => setSchMinAmt(e.target.value)} /></label>
            <label className="workspace-field"><span>{d.maxAmountShort}</span><input className="form-control" value={schMaxAmt} onChange={(e) => setSchMaxAmt(e.target.value)} /></label>
            <label className="workspace-field"><span>{d.amountIncrementLabel}</span><input className="form-control" value={schIncrement} onChange={(e) => setSchIncrement(e.target.value)} /></label>
          </div>
        )}

        {step === 1 && (
          <div className="workspace-stack">
            <div className="nidhi-modal-grid-3">
              <label className="workspace-field nidhi-span-2">
                <span>{copy.customerCalcTraceTab}</span>
                <select className="form-control" value={schCalc} onChange={(e) => setSchCalc(e.target.value as typeof schCalc)}>
                  <option value="SIMPLE_ACTUAL_365">{copy.uiCalcSimple365}</option>
                  <option value="COMPOUND_QUARTERLY_ACTUAL_365">{copy.uiCalcCompoundQ365}</option>
                  <option value="SIMPLE_EQUAL_MONTHS">{copy.uiCalcSimpleMonths}</option>
                </select>
              </label>
              <label className="workspace-field">
                <span>{d.payoutFrequencyLabel}</span>
                <select className="form-control" value={schKind === 'RD' ? 'MATURITY' : schPayoutFreq} disabled={schKind === 'RD'} onChange={(e) => setSchPayoutFreq(e.target.value as typeof schPayoutFreq)}>
                  <option value="MATURITY">{copy.uiFreqMaturity}</option>
                  <option value="MONTHLY">{copy.uiFreqMonthly}</option>
                  <option value="QUARTERLY">{copy.uiFreqQuarterly}</option>
                  <option value="ANNUALLY">{copy.uiFreqAnnually}</option>
                </select>
              </label>
            </div>
            <div className="dep-cardhead">
              <strong>{d.rateBandsHeading}</strong>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSchBands((prev) => [...prev, { minMonths: schMinMonths, maxMonths: schMaxMonths, minAmount: schMinAmt, maxAmount: schMaxAmt, annualRate: '' }])}
              >
                + {d.addBandBtn}
              </button>
            </div>
            <div className="nidhi-table-scroll">
              <table className="nidhi-table">
                <thead>
                  <tr>
                    <th>{d.minMonthsShort}</th>
                    <th>{d.maxMonthsShort}</th>
                    <th>{d.minAmountShort}</th>
                    <th>{d.maxAmountShort}</th>
                    <th>{d.annualRateShort}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {schBands.map((band, idx) => (
                    <tr key={idx}>
                      <td><input type="number" className="form-control" value={band.minMonths} onChange={(e) => setSchBands((p) => p.map((x, i) => i === idx ? { ...x, minMonths: Number(e.target.value) } : x))} /></td>
                      <td><input type="number" className="form-control" value={band.maxMonths} onChange={(e) => setSchBands((p) => p.map((x, i) => i === idx ? { ...x, maxMonths: Number(e.target.value) } : x))} /></td>
                      <td><input className="form-control" value={band.minAmount} onChange={(e) => setSchBands((p) => p.map((x, i) => i === idx ? { ...x, minAmount: e.target.value } : x))} /></td>
                      <td><input className="form-control" value={band.maxAmount} onChange={(e) => setSchBands((p) => p.map((x, i) => i === idx ? { ...x, maxAmount: e.target.value } : x))} /></td>
                      <td><input className="form-control" value={band.annualRate} onChange={(e) => setSchBands((p) => p.map((x, i) => i === idx ? { ...x, annualRate: e.target.value } : x))} /></td>
                      <td>
                        {schBands.length > 1 && (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSchBands((p) => p.filter((_, i) => i !== idx))}>{d.removeBandBtn}</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="workspace-stack">
            <div className="nidhi-modal-grid-3">
              <label className="workspace-field"><span>{d.firstContributionLabel}</span>
                <select className="form-control" value={schKind === 'FD' ? 'OPENING' : schFirstContrib} disabled={schKind === 'FD'} onChange={(e) => setSchFirstContrib(e.target.value as typeof schFirstContrib)}>
                  <option value="OPENING">{copy.uiContribOpening}</option>
                  <option value="NEXT_DUE">{copy.uiContribNextDue}</option>
                </select>
              </label>
              <label className="workspace-field"><span>{d.monthEndRuleLabel}</span>
                <select className="form-control" value={schMonthEnd} onChange={(e) => setSchMonthEnd(e.target.value as typeof schMonthEnd)}>
                  <option value="CLAMP">{copy.uiMonthEndClamp}</option>
                  <option value="PRESERVE_END">{copy.uiMonthEndPreserve}</option>
                </select>
              </label>
              <label className="workspace-field"><span>{d.maturityShiftLabel}</span>
                <select className="form-control" value={schMaturityShift} onChange={(e) => setSchMaturityShift(e.target.value as typeof schMaturityShift)}>
                  <option value="NEXT_WORKING_DAY">{copy.uiShiftNextWorking}</option>
                  <option value="NONE">{copy.uiShiftNone}</option>
                </select>
              </label>
              <label className="workspace-field"><span>{copy.uiClosurePolicyModeLabel}</span>
                <select className="form-control" value={schPolicyMode} onChange={(e) => setSchPolicyMode(e.target.value as typeof schPolicyMode)}>
                  <option value="STATUTORY_RULE_13_6">{copy.uiClosureModeRule13}</option>
                  <option value="CLIENT_CUSTOM_SLAB">{copy.uiClosureModeClientCustom}</option>
                </select>
              </label>
              <label className="workspace-field"><span>{d.minLockInMonthsLabel}</span><input type="number" min={schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? 0 : 3} className="form-control" value={schLockIn} onChange={(e) => setSchLockIn(Number(e.target.value))} /></label>
              <label className="workspace-field"><span>{d.noInterestBeforeMonthsLabel}</span><input type="number" min={schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? 0 : 6} className="form-control" value={schNoIntBefore} onChange={(e) => setSchNoIntBefore(Number(e.target.value))} /></label>
              <label className="workspace-field"><span>{d.penaltyReductionPctLabel}</span><input className="form-control" value={schPenaltyPct} onChange={(e) => setSchPenaltyPct(e.target.value)} /></label>
              <label className="workspace-field"><span>{d.maturityInstructionLabel}</span>
                <select className="form-control" value={schMatInstruction} onChange={(e) => setSchMatInstruction(e.target.value as typeof schMatInstruction)}>
                  <option value="PAYOUT_TO_BANK">{copy.uiMatPayoutBank}</option>
                  <option value="RENEW_PRINCIPAL">{copy.uiMatRenewPrincipal}</option>
                  <option value="RENEW_PRINCIPAL_AND_INTEREST">{copy.uiMatRenewBoth}</option>
                </select>
              </label>
              <label className="workspace-field"><span>{d.certTemplateLabel}</span>
                <select className="form-control" value={schTaxTreatment} onChange={(e) => setSchTaxTreatment(e.target.value as typeof schTaxTreatment)}>
                  <option value="APPROVED_WITHHOLDING_POLICY">{copy.uiTaxApproved}</option>
                  <option value="SYNTHETIC_NO_WITHHOLDING">{copy.uiTaxSyntheticNone}</option>
                </select>
              </label>
              {schKind === 'RD' && (
                <>
                  <label className="workspace-field"><span>{d.graceDaysLabel}</span><input type="number" min={0} max={30} className="form-control" value={schGraceDays} onChange={(e) => setSchGraceDays(Number(e.target.value))} /></label>
                  <label className="workspace-field"><span>{d.lateFeeRateLabel}</span><input className="form-control" value={schLateFeeRate} onChange={(e) => setSchLateFeeRate(e.target.value)} /></label>
                </>
              )}
              <label className="workspace-field"><span>{d.closurePolicyRefLabel}</span><input className="form-control" value={schClosurePolicyRef} onChange={(e) => setSchClosurePolicyRef(e.target.value)} /></label>
              <label className="workspace-field"><span>{d.taxPolicyRefLabel}</span><input className="form-control" value={schTaxPolicyRef} onChange={(e) => setSchTaxPolicyRef(e.target.value)} /></label>
              <label className="workspace-field"><span>{d.disclosureRefLabel}</span><input className="form-control" value={schDisclosureVersionRef} onChange={(e) => setSchDisclosureVersionRef(e.target.value)} /></label>
            </div>
            <div className="workspace-row-actions">
              <label className="nidhi-check-label"><input type="checkbox" checked={schAutoRenew} onChange={(e) => setSchAutoRenew(e.target.checked)} /> {d.autoRenewOptInLabel}</label>
              {schKind === 'RD' && (
                <>
                  <label className="nidhi-check-label"><input type="checkbox" checked={schPartial} onChange={(e) => setSchPartial(e.target.checked)} /> {d.partialContribLabel}</label>
                  <label className="nidhi-check-label"><input type="checkbox" checked={schEarly} onChange={(e) => setSchEarly(e.target.checked)} /> {d.earlyContribLabel}</label>
                  <label className="nidhi-check-label"><input type="checkbox" checked={schLate} onChange={(e) => setSchLate(e.target.checked)} /> {d.lateContribLabel}</label>
                </>
              )}
            </div>
            {schPolicyMode === 'CLIENT_CUSTOM_SLAB' && (
              <InlineNotice tone="warning" message={copy.uiClosureClientCustomWarning} />
            )}
            <div className="dep-cardhead">
              <strong>{d.closureScheduleHeading}</strong>
              <div className="workspace-row-actions">
                {schPolicyMode === 'CLIENT_CUSTOM_SLAB' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSchLockIn(1);
                      setSchNoIntBefore(1);
                      setSchPenaltyPct('0.00');
                      if (!schClosurePolicyRef.trim() || schClosurePolicyRef.trim() === 'cls-rule-13-6') {
                        setSchClosurePolicyRef('cls-client-custom-1025');
                      }
                      setSchClosureTiers([
                        { minMonths: 1, maxMonths: 3, annualRate: '2.55' },
                        { minMonths: 4, maxMonths: 6, annualRate: '5.10' },
                        { minMonths: 7, maxMonths: 9, annualRate: '7.65' },
                        { minMonths: 10, maxMonths: 12, annualRate: '8.25' },
                      ]);
                    }}
                  >
                    {copy.uiLoadClientSlabPresetBtn}
                  </button>
                )}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSchClosureTiers((p) => [...p, { minMonths: 6, maxMonths: 12, annualRate: '6.00' }])}>
                  + {d.addTierBtn}
                </button>
              </div>
            </div>
            <div className="nidhi-table-scroll">
              <table className="nidhi-table">
                <thead><tr><th>{d.minMonthsShort}</th><th>{d.maxMonthsShort}</th><th>{d.annualRateShort}</th><th /></tr></thead>
                <tbody>
                  {schClosureTiers.map((tier, idx) => (
                    <tr key={idx}>
                      <td><input type="number" className="form-control" value={tier.minMonths} onChange={(e) => setSchClosureTiers((p) => p.map((x, i) => i === idx ? { ...x, minMonths: Number(e.target.value) } : x))} /></td>
                      <td><input type="number" className="form-control" value={tier.maxMonths} onChange={(e) => setSchClosureTiers((p) => p.map((x, i) => i === idx ? { ...x, maxMonths: Number(e.target.value) } : x))} /></td>
                      <td><input className="form-control" value={tier.annualRate} onChange={(e) => setSchClosureTiers((p) => p.map((x, i) => i === idx ? { ...x, annualRate: e.target.value } : x))} /></td>
                      <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => setSchClosureTiers((p) => p.filter((_, i) => i !== idx))}>{d.removeBandBtn}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="workspace-stack">
            <dl className="nidhi-kpi-grid-4">
              <div className="nidhi-kpi-tile"><dt>{d.schemeNameLabel}</dt><dd>{schName || '—'}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.schemeCodeLabel}</dt><dd>{schCode || '—'} · {schVersionCode}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{copy.customerTraceKindLabel}</dt><dd>{schKind}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.payoutFrequencyLabel}</dt><dd>{formatDepositPayoutFreq(copy, schKind === 'RD' ? 'MATURITY' : schPayoutFreq)}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{copy.customerCalcTraceTab}</dt><dd>{formatDepositCalcMethod(copy, schCalc)}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.tenureLabel}</dt><dd>{schMinMonths}–{schMaxMonths}M</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.rateBandsHeading}</dt><dd>{schBands.length}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{copy.uiClosurePolicyModeLabel}</dt><dd>{schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? copy.uiClosureModeClientCustom : copy.uiClosureModeRule13}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.bandDiagnosticsTitle}</dt><dd><StatusBadge status={diagnostics.length === 0 ? 'APPROVED' : 'BLOCKED'} label={diagnostics.length === 0 ? d.readyBadge : String(diagnostics.length)} /></dd></div>
            </dl>
            {schPolicyMode === 'CLIENT_CUSTOM_SLAB' && (
              <InlineNotice tone="warning" message={copy.uiClosureClientCustomWarning} />
            )}
            {diagnostics.length === 0 ? (
              <InlineNotice tone="success" message={d.bandDiagnosticsOk} />
            ) : (
              <InlineNotice tone="danger" message={diagnostics.join(' · ')} />
            )}
          </div>
        )}

        <div className="nidhi-modal-split-actions">
          <ActionButton
            type="button"
            variant="outline-pill"
            size="sm"
            icon="arrow_back"
            disabled={step === 0}
            onClick={() => setStep((s) => Math.max(0, s - 1))}
          >
            {d.backBtn}
          </ActionButton>
          <div className="workspace-row-actions">
            {reviewerRole === 'maker' && (
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !schCode.trim() || !schName.trim()} onClick={() => void save(false)}>
                {d.saveDraftBtn}
              </button>
            )}
            {step < 3 ? (
              <ActionButton
                type="button"
                variant="primary-pill"
                size="sm"
                trailingIcon="arrow_forward"
                onClick={() => setStep((s) => Math.min(3, s + 1))}
              >
                {d.nextBtn}
              </ActionButton>
            ) : (
              reviewerRole === 'maker' && (
                <button type="button" className="btn btn-primary btn-sm" disabled={busy || diagnostics.length > 0} onClick={() => void save(true)}>
                  {d.submitForReviewBtn}
                </button>
              )
            )}
          </div>
        </div>
      </div>
    </ModalDialog>
  );
}
