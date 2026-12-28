'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActionButton,
  DataTable,
  InlineNotice,
  ModalDialog,
  StatusBadge,
  StepTimeline,
  type StepTimelineItem,
} from '@/components/nidhi/ui';
import { canEditDepositSchemeDraft, type DepositCommandRunner, type DepositCopy, type DepositsWorkspaceData } from './depositTypes';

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
  sourceLabel?: string;
};

export function formatDepositCalcMethod(copy: DepositCopy, value: string): string {
  switch (value) {
    case 'DEPOSIT_V2': return copy.uiCalcV2;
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
    case 'HALF_YEARLY': return copy.uiFreqHalfYearly;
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
  approvedClosurePolicies,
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
  approvedClosurePolicies: DepositsWorkspaceData['approvedClosurePolicies'];
  busy: boolean;
  runCommand: DepositCommandRunner;
}) {
  const displayFormat = useWorkspaceFormats();
  const d = copy.dep;
  const isEditingDraft = seedVersion !== null && canEditDepositSchemeDraft(seedVersion);
  const [step, setStep] = useState(0);
  const [draftId, setDraftId] = useState(isEditingDraft ? seedVersion?.id : undefined);
  const [commandError, setCommandError] = useState<string>();
  const [schKind, setSchKind] = useState<'FD' | 'RD'>(seedVersion?.kind === 'RD' ? 'RD' : seedVersion?.kind === 'FD' ? 'FD' : seedKind);
  const [schCode, setSchCode] = useState(seedVersion?.code ?? '');
  const [schName, setSchName] = useState(seedVersion?.name ?? '');
  const [schVersionCode, setSchVersionCode] = useState(
    seedVersion ? (isEditingDraft ? seedVersion.versionCode : `${seedVersion.versionCode}-next`) : 'v1',
  );
  const [schFrom, setSchFrom] = useState(seedVersion?.effectiveFrom ?? businessDate);
  const [schThrough, setSchThrough] = useState(seedVersion?.effectiveTo ?? '2099-12-31');
  const [schMinMonths, setSchMinMonths] = useState(seedVersion?.terms.minimumMonths ?? 12);
  const [schMaxMonths, setSchMaxMonths] = useState(seedVersion?.terms.maximumMonths ?? 36);
  const [schAllowedTenures, setSchAllowedTenures] = useState(seedVersion?.terms.allowedTenures?.join(', ') ?? '');
  const [schMinAmt, setSchMinAmt] = useState(seedVersion?.terms.minimumAmount ?? '1000.00');
  const [schMaxAmt, setSchMaxAmt] = useState(seedVersion?.terms.maximumAmount ?? '500000.00');
  const [schIncrement, setSchIncrement] = useState(seedVersion?.terms.amountIncrement ?? '100.00');
  const [schCalc, setSchCalc] = useState<'SIMPLE_ACTUAL_365' | 'COMPOUND_QUARTERLY_ACTUAL_365' | 'SIMPLE_EQUAL_MONTHS' | 'DEPOSIT_V2'>(
    seedVersion?.terms.calculation ?? 'SIMPLE_ACTUAL_365',
  );
  const [schPayoutFreq, setSchPayoutFreq] = useState<'MATURITY' | 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'ANNUALLY'>(
    seedVersion?.terms.payoutFrequency ?? 'MATURITY',
  );
  const seedV2 = seedVersion?.terms.calculation === 'DEPOSIT_V2' ? seedVersion.terms : null;
  const [compound, setCompound] = useState<'NONE' | 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY' | 'CUSTOM'>(seedV2?.compoundingFrequency ?? 'NONE');
  const [customMonths, setCustomMonths] = useState(seedV2?.customCompoundingIntervalMonths ?? 2);
  const [rdFrequency, setRdFrequency] = useState<'MONTHLY' | 'DAILY'>(seedV2?.contributionFrequency === 'DAILY' ? 'DAILY' : 'MONTHLY');
  const [rounding, setRounding] = useState<'HALF_UP' | 'HALF_EVEN'>(seedVersion?.terms.rounding ?? 'HALF_UP');
  const [closureEvidence, setClosureEvidence] = useState(seedV2?.settlementPolicy?.evidenceHash ?? '');
  const [calendarVersion, setCalendarVersion] = useState(seedVersion?.terms.calendar.version ?? '');
  const [sourceLabel, setSourceLabel] = useState(seedV2?.closureChartDraft?.sourceLabel ?? '');
  const [sourceRate, setSourceRate] = useState(seedV2?.closureChartDraft?.sourceRatePct ?? '');
  const [rateInterpretation, setRateInterpretation] = useState<'PENDING_CLIENT_CONFIRMATION' | 'NOMINAL_ANNUAL_PCT'>(seedV2?.closureChartDraft?.rateInterpretation ?? 'PENDING_CLIENT_CONFIRMATION');
  const [slabMode, setSlabMode] = useState<'PENDING_CLIENT_CONFIRMATION' | 'FINAL_ANNUAL_RATE'>(seedV2?.closureChartDraft?.slabMode ?? 'PENDING_CLIENT_CONFIRMATION');
  const [boundaryConvention, setBoundaryConvention] = useState<'PENDING_CLIENT_CONFIRMATION' | 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE'>(seedV2?.closureChartDraft?.boundaryConvention ?? 'PENDING_CLIENT_CONFIRMATION');
  const [previewAmount, setPreviewAmount] = useState(seedVersion?.terms.minimumAmount ?? '1000.00');
  const [previewMonths, setPreviewMonths] = useState(seedVersion?.terms.minimumMonths ?? 12);
  const [previewClosureDate, setPreviewClosureDate] = useState('');
  const [preview, setPreview] = useState<{ key: string; data: Record<string, unknown> } | null>(null);
  const isV2 = schCalc === 'DEPOSIT_V2';
  const maturityOnly = schKind === 'RD' || (isV2 && compound !== 'NONE');
  const payoutFrequency = maturityOnly || (!isV2 && schPayoutFreq === 'HALF_YEARLY')
    ? 'MATURITY'
    : schPayoutFreq;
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
    seedV2?.closureChartDraft ? 'CLIENT_CUSTOM_SLAB' : seedClosure?.policyMode ?? 'STATUTORY_RULE_13_6',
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
    seedV2?.closureChartDraft ? seedV2.closureChartDraft.rows.map(row => ({ minMonths: row.fromMonths, maxMonths: row.toMonths, annualRate: row.ratePct, sourceLabel: row.sourceLabel })) : seedClosure?.elapsedRates.length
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

  const missingV2References = isV2 ? [
    [calendarVersion, copy.uiV2CalendarVersion],
    [schClosurePolicyRef, d.closurePolicyRefLabel],
    [schTaxPolicyRef, d.taxPolicyRefLabel],
    [schDisclosureVersionRef, d.disclosureRefLabel],
  ].filter(([value]) => !value.trim()).map(([, label]) => label) : [];
  const referenceNotice = missingV2References.length > 0
    ? copy.uiV2MissingReferences.replace('{fields}', missingV2References.join(', '))
    : null;

  const bandDiagnostics = useMemo(() => {
    const issues: string[] = [];
    if (!schCode.trim() || !schName.trim()) issues.push(copy.uiSchemeIdentityReq);
    if (schBands.length === 0) issues.push(copy.uiRateBandReq);
    for (let i = 0; i < schBands.length; i += 1) {
      const b = schBands[i];
      if (!b.annualRate.trim() || Number(b.annualRate) <= 0) issues.push(`#${i + 1}: ${d.annualRateShort}`);
      if (b.minMonths > b.maxMonths) issues.push(`#${i + 1}: ${d.minMonthsShort} > ${d.maxMonthsShort}`);
      if (Number(b.minAmount) > Number(b.maxAmount)) issues.push(`#${i + 1}: ${d.minAmountShort} > ${d.maxAmountShort}`);
      if (!isV2 && Number(b.annualRate) > policyCeilingPct) issues.push(`#${i + 1}: ${b.annualRate}% > ${policyCeilingPct}%`);
    }
    if (schPolicyMode === 'CLIENT_CUSTOM_SLAB' && isV2) {
      if (!sourceLabel.trim() || !sourceRate.trim() || schClosureTiers.length === 0) issues.push(copy.uiClosureTierReq);
    } else if (schPolicyMode === 'CLIENT_CUSTOM_SLAB') {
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
  }, [schCode, schName, schBands, schPolicyMode, schLockIn, schNoIntBefore, schPenaltyPct, schClosureTiers, policyCeilingPct, copy, d, isV2, sourceLabel, sourceRate]);

  const diagnostics = referenceNotice ? [referenceNotice, ...bandDiagnostics] : bandDiagnostics;

  const availableClosurePolicies = approvedClosurePolicies.filter(policy => policy.kind === schKind &&
    policy.effectiveFrom <= schFrom && schFrom < policy.effectiveTo);

  function pickApprovedClosurePolicy(id: string) {
    if (!id) {
      setSchClosurePolicyRef('');
      setClosureEvidence('');
      return;
    }
    const policy = availableClosurePolicies.find(row => row.id === id);
    if (!policy) return;
    setSchClosurePolicyRef(policy.id);
    setClosureEvidence(policy.evidenceHash);
    setSchLockIn(policy.minLockInMonths);
    setSchNoIntBefore(policy.noInterestBeforeMonths);
    setSchPenaltyPct(policy.penaltyRateReductionPct);
    setSchPolicyMode(policy.chart ? 'CLIENT_CUSTOM_SLAB' : 'STATUTORY_RULE_13_6');
    if (policy.chart) {
      setSourceLabel(policy.chart.sourceLabel);
      setSourceRate(policy.chart.sourceRatePct);
      setRateInterpretation(policy.chart.rateInterpretation);
      setSlabMode(policy.chart.slabMode);
      setBoundaryConvention(policy.chart.boundaryConvention);
      setSchClosureTiers(policy.chart.rows.map(row => ({
        minMonths: row.fromMonths, maxMonths: row.toMonths, annualRate: row.ratePct, sourceLabel: row.sourceLabel,
      })));
    } else {
      setSchClosureTiers(policy.elapsedRates.map(row => ({ minMonths: row.fromMonths, maxMonths: row.toMonths, annualRate: row.annualRate })));
    }
  }

  function buildPayload() {
    return {
      ...(draftId ? { versionId: draftId } : {}),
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
        ...(isV2 ? {
          calculationEngineVersion: 'DEPOSIT_V2' as const, kind: schKind, rateBasis: 'NOMINAL_ANNUAL_PCT' as const,
          dayCountConvention: 'ACTUAL_365' as const, interestMethod: compound === 'NONE' ? 'SIMPLE' as const : 'COMPOUND' as const,
          compoundingFrequency: compound, ...(compound === 'CUSTOM' ? { customCompoundingIntervalMonths: customMonths } : {}),
          ...(schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? { closureChartDraft: {
            sourceLabel, sourceRatePct: sourceRate, rateInterpretation, slabMode, boundaryConvention,
            rows: schClosureTiers.map(t => ({ sourceLabel: t.sourceLabel || `${t.minMonths}–${t.maxMonths}`, fromMonths: t.minMonths, toMonths: t.maxMonths, ratePct: t.annualRate })),
          } } : {}),
        } : {}),
        rounding: isV2 ? rounding : 'HALF_UP' as const,
        contributionFrequency: schKind === 'FD' ? ('LUMP_SUM' as const) : (isV2 ? rdFrequency : 'MONTHLY' as const),
        firstContribution: schKind === 'FD' ? ('OPENING' as const) : schFirstContrib,
        payoutFrequency,
        monthEnd: schMonthEnd,
        calendar: {
          version: isV2 ? calendarVersion.trim() : 'cal-1',
          holidays: isV2 ? seedVersion?.terms.calendar.holidays ?? [] : [],
          nonWorkingWeekdays: isV2 ? seedVersion?.terms.calendar.nonWorkingWeekdays ?? [] : [],
          maturityShift: schMaturityShift,
          contributionHolidays: isV2 ? seedVersion?.terms.calendar.contributionHolidays ?? 'INCLUDE' as const : 'INCLUDE' as const,
        },
        partialContributions: schKind === 'RD' ? schPartial : false,
        earlyContributions: schKind === 'RD' ? schEarly : false,
        lateContributions: schKind === 'RD' ? schLate : false,
        graceDays: schGraceDays,
        lateFeeRatePct: schLateFeeRate.trim(),
        maturityInstructionDefault: schMatInstruction,
        autoRenewOptIn: schAutoRenew,
        closurePolicyRef: isV2 ? schClosurePolicyRef.trim() : schClosurePolicyRef.trim() || (schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? 'cls-client-custom' : 'cls-rule-13-6'),
        taxPolicyRef: isV2 ? schTaxPolicyRef.trim() : schTaxPolicyRef.trim() || 'tax-policy-v1',
        disclosureVersionRef: isV2 ? schDisclosureVersionRef.trim() : schDisclosureVersionRef.trim() || 'disc-v1',
        settlementPolicy: {
          taxTreatment: schTaxTreatment,
          ...(isV2 ? (closureEvidence.trim() ? { evidenceHash: closureEvidence.trim() } : {}) : { evidenceHash: '0'.repeat(64) }),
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

  type Sample = { date: string; endExclusive: string; annualRate: string; interest: string; gross: string };
  const [sampleDate, setSampleDate] = useState(businessDate);
  const [samples, setSamples] = useState<{ key: string; rows: Sample[] } | null>(null);
  const sampleTable = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (samples) sampleTable.current?.scrollIntoView({ block: 'center' });
  }, [samples]);
  const sampleInput = {
    openedOn: sampleDate, amount: previewAmount, tenureMonths: previewMonths,
    minLockInMonths: schLockIn, noInterestBeforeMonths: schNoIntBefore,
    monthEnd: schMonthEnd, rounding, boundaries: isV2 ? 'LOWER_INCLUSIVE_UPPER_EXCLUSIVE' : 'INCLUSIVE',
    rows: schClosureTiers.map(t => ({ fromMonths: t.minMonths, toMonths: t.maxMonths, annualRate: t.annualRate })),
  };
  const sampleKey = JSON.stringify(sampleInput);
  async function previewSlabs() {
    setCommandError(undefined);
    setSamples(null);
    const result = await runCommand({ command: 'previewInternalFd', input: sampleInput }, {
      silent: true, onError: message => setCommandError(message.includes('NIDHI_DEPOSIT_CLOSURE_RATE_INVALID') ? copy.uiInternalSlabsInvalid : message),
    });
    if (result && Array.isArray(result.rows)) setSamples({ key: sampleKey, rows: result.rows });
  }

  function previewRequest() {
    const draft = buildPayload();
    return { kind: draft.kind, terms: draft.terms, openedOn: businessDate, tenureMonths: previewMonths,
      amount: previewAmount, ...(previewClosureDate ? { closureDate: previewClosureDate } : {}) };
  }
  function previewKey() { return JSON.stringify(previewRequest()); }
  const closureResult = preview?.data.closure as { status?: string; diagnostics?: string[]; quote?: { proposedAnnualRatePct: string; proposedGrossInterest: string; hypotheticalGrossBeforeRecoveryTaxAndFees: string } | null } | null | undefined;
  const statutoryClosure = preview?.data.statutoryClosureComparator as {
    status: string; annualRatePct?: string; grossInterest: string | null;
  } | undefined;
  async function refreshPreview() {
    if (referenceNotice) return;
    setCommandError(undefined);
    const input = previewRequest();
    const result = await runCommand({ command: 'previewDepositScheme', input }, { silent: true, onError: setCommandError });
    if (result) setPreview({ key: JSON.stringify(input), data: result });
    else setCommandError((message) => message ?? copy.readError);
  }

  async function save(submitAfterSave: boolean) {
    if (referenceNotice) return;
    setCommandError(undefined);
    const saved = await runCommand(
      { command: 'saveSchemeDraft', draft: buildPayload() },
      { onError: setCommandError, ...(submitAfterSave ? { silent: true } : { successMessage: copy.dividendSaved }) },
    );
    if (!saved) {
      setCommandError((message) => message ?? copy.readError);
      return;
    }
    if (submitAfterSave) {
      const savedId = typeof saved.id === 'string' ? saved.id : draftId;
      if (!savedId) {
        setCommandError(copy.readError);
        return;
      }
      setDraftId(savedId);
      const submitted = await runCommand(
        { command: 'submitSchemeVersion', versionId: savedId },
        { successMessage: d.approvalRecordedBadge, onError: setCommandError },
      );
      if (!submitted) {
        setCommandError((message) => message ?? copy.readError);
        return;
      }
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
      footer={(
        <div className="workspace-stack nidhi-deposit-editor-footer">
          {commandError && <InlineNotice tone="danger" message={commandError} />}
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
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy || Boolean(referenceNotice) || !schCode.trim() || !schName.trim()} onClick={() => void save(false)}>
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
      )}
    >
      <div className="workspace-stack">
        <StepTimeline
          variant="theme-band"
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
                <span>{copy.uiDepositInterestEngine}</span>
                <select className="form-control" value={schCalc} onChange={(e) => setSchCalc(e.target.value as typeof schCalc)}>
                  <option value="DEPOSIT_V2">{copy.uiCalcV2}</option>
                  <option value="SIMPLE_ACTUAL_365">{copy.uiCalcSimple365}</option>
                  <option disabled={schKind === 'RD'} value="COMPOUND_QUARTERLY_ACTUAL_365">{copy.uiCalcCompoundQ365}</option>
                  <option disabled={schKind === 'RD'} value="SIMPLE_EQUAL_MONTHS">{copy.uiCalcSimpleMonths}</option>
                </select>
              </label>
              <label className="workspace-field">
                <span>{d.payoutFrequencyLabel}</span>
                <select className="form-control" value={payoutFrequency} disabled={maturityOnly} onChange={(e) => setSchPayoutFreq(e.target.value as typeof schPayoutFreq)}>
                  <option value="MATURITY">{copy.uiFreqMaturity}</option>
                  <option value="MONTHLY">{copy.uiFreqMonthly}</option>
                  <option value="QUARTERLY">{copy.uiFreqQuarterly}</option>
                  {isV2 && <option value="HALF_YEARLY">{copy.uiFreqHalfYearly}</option>}
                  <option value="ANNUALLY">{copy.uiFreqAnnually}</option>
                </select>
              </label>
            </div>
            {isV2 && <div className="nidhi-modal-grid-3">
              <label className="workspace-field"><span>{copy.uiCompoundFrequency}</span><select className="form-control" value={compound} onChange={e => setCompound(e.target.value as typeof compound)}>
                <option value="NONE">{copy.uiCalcSimple365}</option><option value="MONTHLY">{copy.uiFreqMonthly}</option>
                <option value="QUARTERLY">{copy.uiFreqQuarterly}</option><option value="HALF_YEARLY">{copy.uiFreqHalfYearly}</option>
                <option value="YEARLY">{copy.uiFreqAnnually}</option><option value="CUSTOM">{copy.uiCustomInterval}</option>
              </select></label>
              {compound === 'CUSTOM' && <label className="workspace-field"><span>{copy.uiCustomInterval}</span><input type="number" min={1} max={120} className="form-control" value={customMonths} onChange={e => setCustomMonths(Number(e.target.value))} /></label>}
              {schKind === 'RD' && <label className="workspace-field"><span>{copy.uiContributionFrequency}</span><select className="form-control" value={rdFrequency} onChange={e => setRdFrequency(e.target.value as typeof rdFrequency)}><option value="MONTHLY">{copy.uiFreqMonthly}</option><option value="DAILY">{copy.uiFreqDaily}</option></select></label>}
              <label className="workspace-field"><span>{copy.uiV2Rounding}</span><select className="form-control" value={rounding} onChange={e => setRounding(e.target.value as typeof rounding)}><option value="HALF_UP">{copy.uiRoundHalfUp}</option><option value="HALF_EVEN">{copy.uiRoundHalfEven}</option></select></label>
            </div>}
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
            {referenceNotice && <InlineNotice tone="warning" message={referenceNotice} />}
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
              <label className="workspace-field"><span>{schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? copy.uiCustomLock : d.minLockInMonthsLabel}</span><input type="number" min={schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? 0 : 3} className="form-control" value={schLockIn} onChange={(e) => setSchLockIn(Number(e.target.value))} /></label>
              <label className="workspace-field"><span>{schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? copy.uiInterestStart : d.noInterestBeforeMonthsLabel}</span><input type="number" min={schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? 0 : 6} className="form-control" value={schNoIntBefore} onChange={(e) => setSchNoIntBefore(Number(e.target.value))} /></label>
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
              {isV2 && <label className="workspace-field"><span>{copy.uiEvidenceDigest}</span><input className="form-control" value={closureEvidence} onChange={e => setClosureEvidence(e.target.value)} /></label>}
              {isV2 && <label className="workspace-field"><span>{copy.uiV2CalendarVersion}</span><input className="form-control" required value={calendarVersion} onChange={e => setCalendarVersion(e.target.value)} /></label>}
              {isV2 && availableClosurePolicies.length > 0 && <label className="workspace-field">
                <span>{copy.ph3ClosureCatalogueTitle}</span>
                <select className="form-control" value={availableClosurePolicies.some(row => row.id === schClosurePolicyRef) ? schClosurePolicyRef : ''}
                  onChange={event => pickApprovedClosurePolicy(event.target.value)}>
                  <option value="">{copy.customerNone}</option>
                  {availableClosurePolicies.map(policy => <option key={policy.id} value={policy.id}>
                    {policy.policyCode} · {policy.revision} · {policy.effectiveFrom}
                  </option>)}
                </select>
              </label>}
              <label className="workspace-field"><span>{d.closurePolicyRefLabel}</span><input className="form-control" required={isV2} value={schClosurePolicyRef} onChange={(e) => setSchClosurePolicyRef(e.target.value)} /></label>
              <label className="workspace-field"><span>{d.taxPolicyRefLabel}</span><input className="form-control" required={isV2} value={schTaxPolicyRef} onChange={(e) => setSchTaxPolicyRef(e.target.value)} /></label>
              <label className="workspace-field"><span>{d.disclosureRefLabel}</span><input className="form-control" required={isV2} value={schDisclosureVersionRef} onChange={(e) => setSchDisclosureVersionRef(e.target.value)} /></label>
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
            {isV2 && schPolicyMode === 'CLIENT_CUSTOM_SLAB' && <div className="nidhi-modal-grid-3">
              <label className="workspace-field"><span>{copy.uiSourceLabel}</span><input className="form-control" value={sourceLabel} onChange={e => setSourceLabel(e.target.value)} /></label>
              <label className="workspace-field"><span>{copy.uiSourceRate}</span><input className="form-control" value={sourceRate} onChange={e => setSourceRate(e.target.value)} /></label>
              <label className="workspace-field"><span>{copy.uiRateInterpretation}</span><select className="form-control" value={rateInterpretation} onChange={e => setRateInterpretation(e.target.value as typeof rateInterpretation)}><option value="PENDING_CLIENT_CONFIRMATION">{copy.uiPendingConfirmation}</option><option value="NOMINAL_ANNUAL_PCT">{d.annualRateShort}</option></select></label>
              <label className="workspace-field"><span>{copy.uiSlabInterpretation}</span><select className="form-control" value={slabMode} onChange={e => setSlabMode(e.target.value as typeof slabMode)}><option value="PENDING_CLIENT_CONFIRMATION">{copy.uiPendingConfirmation}</option><option value="FINAL_ANNUAL_RATE">{copy.uiFinalAnnualRate}</option></select></label>
              <label className="workspace-field"><span>{copy.uiBoundaryConvention}</span><select className="form-control" value={boundaryConvention} onChange={e => setBoundaryConvention(e.target.value as typeof boundaryConvention)}><option value="PENDING_CLIENT_CONFIRMATION">{copy.uiPendingConfirmation}</option><option value="LOWER_INCLUSIVE_UPPER_EXCLUSIVE">{copy.uiLowerInclusive}</option></select></label>
            </div>}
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
                      if (isV2) {
                        if (schKind === 'FD') { setSchLockIn(1); setSchNoIntBefore(1); }
                        setSourceLabel('Monthly Interest'); setSourceRate('10.25');
                        setRateInterpretation('PENDING_CLIENT_CONFIRMATION'); setSlabMode('PENDING_CLIENT_CONFIRMATION'); setBoundaryConvention('PENDING_CLIENT_CONFIRMATION');
                        setSchClosureTiers([{ minMonths: 1, maxMonths: 3, annualRate: '2.55', sourceLabel: '1 to 3 Months' }, { minMonths: 3, maxMonths: 6, annualRate: '5.10', sourceLabel: '3 to 6 Months' }, { minMonths: 6, maxMonths: 9, annualRate: '7.65', sourceLabel: '6 to 9 Months' }, { minMonths: 9, maxMonths: 12, annualRate: '8.25', sourceLabel: '9 to 12 Months' }]);
                        return;
                      }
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
                <thead><tr>{isV2 && schPolicyMode === 'CLIENT_CUSTOM_SLAB' && <th>{copy.uiSourceLabel}</th>}<th>{d.minMonthsShort}</th><th>{d.maxMonthsShort}</th><th>{d.annualRateShort}</th><th /></tr></thead>
                <tbody>
                  {schClosureTiers.map((tier, idx) => (
                    <tr key={idx}>
                      {isV2 && schPolicyMode === 'CLIENT_CUSTOM_SLAB' && <td><input aria-label={copy.uiSourceLabel} className="form-control" value={tier.sourceLabel ?? ''} onChange={e => setSchClosureTiers(p => p.map((x, i) => i === idx ? { ...x, sourceLabel: e.target.value } : x))} /></td>}
                      <td><input type="number" className="form-control" value={tier.minMonths} onChange={(e) => setSchClosureTiers((p) => p.map((x, i) => i === idx ? { ...x, minMonths: Number(e.target.value) } : x))} /></td>
                      <td><input type="number" className="form-control" value={tier.maxMonths} onChange={(e) => setSchClosureTiers((p) => p.map((x, i) => i === idx ? { ...x, maxMonths: Number(e.target.value) } : x))} /></td>
                      <td><input className="form-control" value={tier.annualRate} onChange={(e) => setSchClosureTiers((p) => p.map((x, i) => i === idx ? { ...x, annualRate: e.target.value } : x))} /></td>
                      <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => setSchClosureTiers((p) => p.filter((_, i) => i !== idx))}>{d.removeBandBtn}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {schKind === 'FD' && schPolicyMode === 'CLIENT_CUSTOM_SLAB' && <>
              <InlineNotice tone="info" message={copy.uiInternalSlabsHint} />
              <div className="nidhi-modal-grid-3">
                <label className="workspace-field"><span>{d.openingDateLabel}</span><input className="form-control" type="date" value={sampleDate} onChange={e => setSampleDate(e.target.value)} /></label>
                <label className="workspace-field"><span>{copy.uiPreviewPrincipal}</span><input className="form-control" value={previewAmount} onChange={e => setPreviewAmount(e.target.value)} /></label>
                <label className="workspace-field"><span>{d.tenureLabel}</span><input className="form-control" type="number" value={previewMonths} onChange={e => setPreviewMonths(Number(e.target.value))} /></label>
              </div>
              <ActionButton type="button" disabled={busy} onClick={() => void previewSlabs()}>{copy.uiInternalSlabs}</ActionButton>
              {samples?.key === sampleKey && <div ref={sampleTable} role="status"><DataTable copy={copy} rows={samples.rows} rowKey={row => row.date}
                caption={copy.uiInternalSlabs} emptyTitle={copy.uiNoRecordsFound} columns={[
                  { key: 'date', label: copy.uiPreviewClosureDate, render: row => displayFormat.calendarValue(row.date) },
                  { key: 'end', label: copy.uiUntilExclusive, render: row => row.endExclusive },
                  { key: 'rate', label: copy.uiFinalAnnualRate, render: row => row.annualRate + '%' },
                  { key: 'interest', label: copy.uiPreviewInterest, render: row => row.interest },
                  { key: 'gross', label: copy.uiPreviewGross, render: row => displayFormat.value(row.gross) },
                ]} /></div>}
            </>}
          </div>
        )}

        {isV2 && step === 3 && <div className="workspace-stack">
          <InlineNotice tone="warning" message={copy.uiV2IllustrationNotice} />
          <div className="nidhi-modal-grid-3">
            <label className="workspace-field"><span>{d.minAmountShort}</span><input className="form-control" value={previewAmount} onChange={e => setPreviewAmount(e.target.value)} /></label>
            <label className="workspace-field"><span>{d.minMonthsShort}</span><input type="number" className="form-control" value={previewMonths} onChange={e => setPreviewMonths(Number(e.target.value))} /></label>
            {schPolicyMode === 'CLIENT_CUSTOM_SLAB' && <label className="workspace-field"><span>{copy.uiPreviewClosureDate}</span><input type="date" className="form-control" value={previewClosureDate} onChange={e => setPreviewClosureDate(e.target.value)} /></label>}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || Boolean(referenceNotice)} onClick={() => void refreshPreview()}>{copy.uiRefreshIllustration}</button>
          {preview && preview.key === previewKey() && <div className="nidhi-modal-grid-3">
            <span>{copy.uiPreviewPrincipal}: {String(preview.data.principal ?? '—')}</span>
            <span>{copy.uiPreviewInterest}: {String(preview.data.grossInterest ?? '—')}</span>
            <span>{copy.uiPreviewGross}: {String(preview.data.lifetimeGross ?? '—')}</span>
            {Array.isArray(preview.data.diagnostics) && preview.data.diagnostics.map(error => <InlineNotice key={String(error)} tone="warning" message={String(error)} />)}
            {closureResult && <InlineNotice tone="warning" message={copy.uiClosureClientCustomWarning} />}
            {closureResult?.quote && <><span>{d.annualRateShort}: {closureResult.quote.proposedAnnualRatePct}%</span><span>{copy.uiPreviewInterest}: {closureResult.quote.proposedGrossInterest}</span><span>{copy.uiPreviewGross}: {closureResult.quote.hypotheticalGrossBeforeRecoveryTaxAndFees}</span></>}
            {statutoryClosure?.status === 'MATCH' && statutoryClosure.annualRatePct && statutoryClosure.grossInterest && <>
              <span>{copy.uiClosureStatutoryRate} {statutoryClosure.annualRatePct}%</span>
              <span>{copy.uiClosureStatutoryGross} {displayFormat.value(statutoryClosure.grossInterest)}</span>
            </>}
            {previewClosureDate && closureResult && statutoryClosure?.status !== 'MATCH' &&
              <InlineNotice tone="warning" message={statutoryClosure?.status === 'LOCKED'
                ? copy.uiClosureStatutoryBlocked : copy.uiClosureStatutoryUnavailable} />}
            {closureResult?.diagnostics?.map(error => <InlineNotice key={error} tone="warning" message={error} />)}
          </div>}
        </div>}
        {step === 3 && (
          <div className="workspace-stack">
            <dl className="nidhi-kpi-grid-4">
              <div className="nidhi-kpi-tile"><dt>{d.schemeNameLabel}</dt><dd>{schName || '—'}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.schemeCodeLabel}</dt><dd>{schCode || '—'} · {schVersionCode}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{copy.customerTraceKindLabel}</dt><dd>{schKind}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.payoutFrequencyLabel}</dt><dd>{formatDepositPayoutFreq(copy, payoutFrequency)}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{copy.uiDepositInterestEngine}</dt><dd>{formatDepositCalcMethod(copy, schCalc)}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.tenureLabel}</dt><dd>{schMinMonths}–{schMaxMonths}M</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.rateBandsHeading}</dt><dd>{schBands.length}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{copy.uiClosurePolicyModeLabel}</dt><dd>{schPolicyMode === 'CLIENT_CUSTOM_SLAB' ? copy.uiClosureModeClientCustom : copy.uiClosureModeRule13}</dd></div>
              <div className="nidhi-kpi-tile"><dt>{d.bandDiagnosticsTitle}</dt><dd><StatusBadge status={diagnostics.length === 0 ? 'APPROVED' : 'NON_COMPLIANT'} label={diagnostics.length === 0 ? d.readyBadge : String(diagnostics.length)} /></dd></div>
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

      </div>
    </ModalDialog>
  );
}
