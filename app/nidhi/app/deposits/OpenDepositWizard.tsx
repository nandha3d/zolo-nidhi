'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActionButton,
  InlineNotice,
  PanelCard,
  ProgressCircle,
  StatusBadge,
  StepTimeline,
  type StepTimelineItem,
  type StepTimelineStatus,
} from '@/components/nidhi/ui';
import { NIDHI_CUSTOMER_PHASE3_API_PATH } from '@/lib/nidhi/edition';
import {
  type DepositCommandRunner,
  type DepositCopy,
  type DepositsWorkspaceData,
} from './depositTypes';

type ServerQuoteResult = {
  productCode: string;
  name: string;
  kind: 'FD' | 'RD';
  versionId: string;
  versionCode: string;
  payoutFrequency: string;
  calculation: string;
  expiresAt: string;
  quoteHash: string;
  grossMaturityPayout: string | null;
  quote: {
    openedOn: string;
    maturityDate: string;
    maturityPayoutDate?: string;
    tenureMonths: number;
    annualRate: string;
    plannedPrincipal: string;
    grossInterest: string;
    periodicInterest?: string;
    payouts?: Array<{ date: string; grossInterest: string }>;
  };
};

export default function OpenDepositWizard({
  copy,
  language,
  activeBranchId,
  businessDate,
  reviewerRole,
  data,
  initialMember,
  initialKind,
  busy,
  runCommand,
  onCreatedAccount,
  onCancel,
  headerActions,
}: {
  copy: DepositCopy;
  language: string;
  activeBranchId?: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: DepositsWorkspaceData;
  initialMember?: string;
  initialKind?: 'FD' | 'RD' | 'SAVINGS';
  busy: boolean;
  runCommand: DepositCommandRunner;
  onCreatedAccount: (accountId: string) => void;
  onCancel: () => void;
  headerActions?: ReactNode;
}) {
  const displayFormat = useWorkspaceFormats();
  const { amount: formatDepositInr } = useWorkspaceFormats();
  const d = copy.dep;
  const activeProducts = useMemo(
    () =>
      data.products.filter((p) =>
        initialKind === 'FD' || initialKind === 'RD' ? p.kind === initialKind : true,
      ),
    [data.products, initialKind],
  );
  const allActiveProducts = data.products;
  const firstProduct =
    initialKind === 'FD' || initialKind === 'RD'
      ? (activeProducts[0] ?? null)
      : (activeProducts[0] ?? allActiveProducts[0] ?? null);

  const [step, setStep] = useState(0);
  const [requestKey] = useState(() => `dep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  const [memberId, setMemberId] = useState(initialMember ?? data.approvedMembers[0]?.id ?? '');
  const [productCode, setProductCode] = useState(firstProduct?.productCode ?? '');
  const [openedOn, setOpenedOn] = useState(businessDate);
  const [amount, setAmount] = useState(
    initialKind === 'RD' || firstProduct?.kind === 'RD' ? '1000.00' : '50000.00',
  );
  const [tenureMonths, setTenureMonths] = useState<number>(firstProduct?.minimumMonths ?? 12);
  const [paymentModePreference, setPaymentModePreference] = useState<'SANDBOX_BANK' | 'BRANCH_CASH'>('SANDBOX_BANK');
  const [maturityInstruction, setMaturityInstruction] = useState<'PAYOUT_TO_BANK' | 'RENEW_PRINCIPAL' | 'RENEW_PRINCIPAL_AND_INTEREST'>('PAYOUT_TO_BANK');
  const [accountHolder, setAccountHolder] = useState('');
  const [bankName, setBankName] = useState('Sandbox Co-op Bank');
  const [maskedAccountNo, setMaskedAccountNo] = useState('XXXX-4210');
  const [ifsc, setIfsc] = useState('SBIN0000001');
  const [disclosuresAccepted, setDisclosuresAccepted] = useState(false);
  const [quoteData, setQuoteData] = useState<ServerQuoteResult | null>(null);
  const [disclosureTplId, setDisclosureTplId] = useState<string | null>(null);
  const [disclosurePreview, setDisclosurePreview] = useState<{ renderedText: string; renderedDigest: string; templateLanguage: string } | null>(null);
  const [disclosureConsent, setDisclosureConsent] = useState<{ id: string; renderedDigest: string; quoteHash: string } | null>(null);
  const [disclosureNotice, setDisclosureNotice] = useState<string | null>(null);
  const [consentMethod, setConsentMethod] = useState<'IN_PERSON_SIGNED' | 'PORTAL_OTP' | 'BRANCH_WITNESSED'>('IN_PERSON_SIGNED');

  const selectedMember = data.approvedMembers.find((m) => m.id === memberId) ?? null;
  const selectedProduct = activeProducts.find((p) => p.productCode === productCode) ?? firstProduct;

  const memberEligible = useMemo(() => {
    if (!selectedMember || !selectedProduct) return false;
    const minShares = selectedProduct.kind === 'FD'
      ? (selectedMember.minimumFdShares ?? 10)
      : (selectedMember.minimumRdShares ?? 1);
    return (
      Boolean(selectedMember.kycVerified) &&
      (selectedMember.netShareCount ?? 0) >= minShares &&
      (selectedMember.verifiedNomineesCount ?? 0) >= 1
    );
  }, [selectedMember, selectedProduct]);

  async function handleQuote(): Promise<ServerQuoteResult | null> {
    if (!selectedProduct) return null;
    const res = await runCommand(
      {
        command: 'quoteDeposit',
        productCode: selectedProduct.productCode,
        openedOn,
        tenureMonths,
        amount,
      },
      { silent: true },
    );
    if (res && typeof res.quoteHash === 'string') {
      const q = res as unknown as ServerQuoteResult;
      if (quoteData?.quoteHash !== q.quoteHash) {
        setDisclosureConsent(null);
        setDisclosurePreview(null);
        setDisclosuresAccepted(false);
      }
      setQuoteData(q);
      return q;
    }
    return null;
  }

  const normalizedAmount = Number.isFinite(Number(amount)) ? Number(amount).toFixed(2) : '';

  async function buildDraftPayload() {
    if (!selectedProduct) return null;
    let q = quoteData;
    if (
      !q ||
      q.productCode !== selectedProduct.productCode ||
      q.quote.openedOn !== openedOn ||
      q.quote.tenureMonths !== tenureMonths ||
      Number(q.quote.plannedPrincipal).toFixed(2) !== normalizedAmount
    ) {
      q = await handleQuote();
    }
    if (!q) return null;
    return {
      requestKey,
      memberId,
      productCode: selectedProduct.productCode,
      openedOn,
      amount,
      tenureMonths,
      quoteHash: q.quoteHash,
      payoutOption: q.payoutFrequency as 'MATURITY' | 'MONTHLY' | 'QUARTERLY' | 'ANNUALLY',
      paymentModePreference,
      maturityInstruction,
      payoutDestination: {
        ...(accountHolder.trim() ? { accountHolder: accountHolder.trim() } : { accountHolder: selectedMember?.name ?? 'Member' }),
        ...(bankName.trim() ? { bankName: bankName.trim() } : {}),
        ...(maskedAccountNo.trim() ? { maskedAccountNo: maskedAccountNo.trim() } : {}),
        ...(ifsc.trim() ? { ifsc: ifsc.trim() } : {}),
      },
      disclosuresAccepted,
      ...(disclosureConsent?.quoteHash === q.quoteHash
        ? {
            disclosureAcceptanceId: disclosureConsent.id,
            disclosureDigest: disclosureConsent.renderedDigest,
          }
        : {}),
      nomineeScope: 'MEMBER' as const,
    };
  }

  useEffect(() => {
    if (step !== 4 || !activeBranchId || !selectedProduct || !quoteData || !memberId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${NIDHI_CUSTOMER_PHASE3_API_PATH}?branch=${encodeURIComponent(activeBranchId)}`, {
          headers: { 'x-branch-id': activeBranchId },
        });
        if (!res.ok) return;
        const overview = (await res.json()) as {
          disclosureTemplates?: Array<{ id: string; templateCode: string; depositKind: string; language: string; approvedAt: string | null }>;
        };
        const approved = (overview.disclosureTemplates ?? []).filter((t) => Boolean(t.approvedAt));
        const ref = selectedProduct.disclosureVersionRef;
        const langShort = language.slice(0, 2);
        const match =
          (ref ? approved.find((t) => t.templateCode === ref && t.language === langShort) : undefined) ??
          (ref ? approved.find((t) => t.templateCode === ref) : undefined) ??
          approved.find((t) => (t.depositKind === selectedProduct.kind || t.depositKind === 'ALL') && t.language === langShort) ??
          approved.find((t) => t.depositKind === selectedProduct.kind || t.depositKind === 'ALL') ??
          null;
        if (cancelled) return;
        if (!match) {
          setDisclosureTplId(null);
          setDisclosurePreview(null);
          return;
        }
        setDisclosureTplId(match.id);
        const prevRes = await fetch(NIDHI_CUSTOMER_PHASE3_API_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-branch-id': activeBranchId },
          body: JSON.stringify({
            branchId: activeBranchId,
            action: 'previewMemberDisclosureAcceptance',
            payload: {
              templateRevisionId: match.id,
              applicationKey: requestKey,
              memberProfileId: memberId,
              quoteHash: quoteData.quoteHash,
              language: (['en', 'ta', 'hi', 'te', 'kn', 'ml'].includes(langShort) ? langShort : 'en'),
              fallbackConfirmed: match.language !== langShort,
              consentMethod,
              principalAmount: Number(quoteData.quote.plannedPrincipal).toFixed(2),
              annualRatePct: quoteData.quote.annualRate,
              tenureMonths: quoteData.quote.tenureMonths,
              openedOn: quoteData.quote.openedOn,
              maturityDate: quoteData.quote.maturityDate,
              grossInterest: Number(quoteData.quote.grossInterest).toFixed(2),
              productCode: quoteData.productCode,
              versionCode: quoteData.versionCode,
            },
          }),
        });
        if (!prevRes.ok || cancelled) return;
        const prevJson = (await prevRes.json()) as {
          result?: { renderedText: string; renderedDigest: string; templateLanguage: string };
        };
        if (prevJson.result && !cancelled) {
          setDisclosurePreview(prevJson.result);
        }
      } catch {
        // Non-blocking fallback when no Phase 3 template applies
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [step, activeBranchId, selectedProduct, quoteData, memberId, language, requestKey, consentMethod]);

  async function handleRecordDisclosureConsent() {
    if (!activeBranchId || !disclosureTplId || !quoteData) return;
    setDisclosureNotice(null);
    const langShort = ['en', 'ta', 'hi', 'te', 'kn', 'ml'].includes(language.slice(0, 2)) ? language.slice(0, 2) : 'en';
    const res = await fetch(NIDHI_CUSTOMER_PHASE3_API_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-branch-id': activeBranchId },
      body: JSON.stringify({
        branchId: activeBranchId,
        action: 'recordMemberDisclosureAcceptance',
        payload: {
          templateRevisionId: disclosureTplId,
          applicationKey: requestKey,
          memberProfileId: memberId,
          quoteHash: quoteData.quoteHash,
          language: langShort,
          fallbackConfirmed: disclosurePreview ? disclosurePreview.templateLanguage !== langShort : true,
          consentMethod,
          principalAmount: Number(quoteData.quote.plannedPrincipal).toFixed(2),
          annualRatePct: quoteData.quote.annualRate,
          tenureMonths: quoteData.quote.tenureMonths,
          openedOn: quoteData.quote.openedOn,
          maturityDate: quoteData.quote.maturityDate,
          grossInterest: Number(quoteData.quote.grossInterest).toFixed(2),
          productCode: quoteData.productCode,
          versionCode: quoteData.versionCode,
        },
      }),
    });
    const body = (await res.json()) as { result?: { id: string; renderedDigest: string }; error?: string };
    if (!res.ok || !body.result) {
      setDisclosureNotice(body.error ?? copy.readError);
      return;
    }
    setDisclosureConsent({
      id: body.result.id,
      renderedDigest: body.result.renderedDigest,
      quoteHash: quoteData.quoteHash,
    });
    setDisclosuresAccepted(true);
  }

  async function handleSaveDraft() {
    const draft = await buildDraftPayload();
    if (!draft) return;
    await runCommand({ command: 'saveDepositDraft', draft }, { successMessage: copy.dividendSaved });
  }

  async function handleSubmitApplication() {
    const draft = await buildDraftPayload();
    if (!draft) return;
    const res = await runCommand(
      { command: 'submitDepositApplication', draft },
      { successMessage: d.approvalRecordedBadge },
    );
    const accountId = (res?.account as { id?: unknown } | undefined)?.id;
    if (typeof accountId === 'string') {
      onCreatedAccount(accountId);
    }
  }

  const steps = [
    d.stepMember,
    d.stepScheme,
    d.stepTermsQuote,
    d.stepNominationPayout,
    d.stepReviewSubmit,
  ];

  const stepIcons = ['person', 'account_balance', 'calculate', 'family_restroom', 'fact_check'];
  const disclosureReady =
    disclosuresAccepted &&
    (!selectedProduct?.disclosureVersionRef || !disclosureTplId || disclosureConsent?.quoteHash === quoteData?.quoteHash);
  const progressPct = Math.round(((step + 1) / steps.length) * 100);
  const stepPositionLabel = `${step + 1} / ${steps.length}`;

  const stepState = (idx: number): StepTimelineStatus => {
    if (step === idx) return 'active';
    if (idx === 0) return memberEligible ? 'done' : 'attention';
    if (idx === 1) return selectedProduct ? 'done' : 'attention';
    if (idx === 2) return quoteData ? 'done' : 'pending';
    if (idx === 3) return (selectedMember?.verifiedNomineesCount ?? 0) >= 1 && step > 3 ? 'done' : 'pending';
    return disclosureReady ? 'done' : 'pending';
  };

  const timelineSteps: StepTimelineItem[] = steps.map((label, idx) => ({
    id: `deposit-step-${idx}`,
    label,
    icon: stepIcons[idx],
    status: stepState(idx),
    description:
      idx === 0 ? (selectedMember ? selectedMember.memberNumber : '—')
        : idx === 1 ? (selectedProduct ? selectedProduct.productCode : '—')
          : idx === 2 ? (quoteData ? `${quoteData.quote.annualRate}%` : d.getServerQuoteBtn)
            : idx === 3 ? String(selectedMember?.verifiedNomineesCount ?? 0)
              : (disclosureReady ? d.readyBadge : copy.policyPending),
    onSelect: () => setStep(idx),
  }));

  if (reviewerRole !== 'maker') {
    return (
      <PanelCard
        variant="elevated"
        size="lg"
        icon="lock"
        iconTone="warning"
        title={d.openDepositWizardTitle}
        subtitle={d.openDepositWizardSub}
      >
        <div className="workspace-stack">
          <InlineNotice tone="warning" message={copy.customerMakerRequiredNote} />
          <div className="nidhi-wizard-footer">
            <ActionButton type="button" variant="outline-pill" size="md" icon="arrow_back" onClick={onCancel}>
              {d.backBtn}
            </ActionButton>
          </div>
        </div>
      </PanelCard>
    );
  }

  return (
    <div className="workspace-stack">
      <div className="nidhi-wizard-head">
        <div className="nidhi-wizard-head__copy">
          <div className="dep-eyebrow">{d.eyebrowOps}</div>
          <h2 className="nidhi-wizard-head__title">{d.openDepositWizardTitle}</h2>
          <p className="nidhi-wizard-head__sub">{d.openDepositWizardSub}</p>
        </div>
        <div className="nidhi-wizard-head__actions">
          {headerActions}
          <ActionButton type="button" variant="outline-pill" size="md" icon="arrow_back" onClick={onCancel}>
            {d.backBtn}
          </ActionButton>
        </div>
      </div>

      <StepTimeline
        variant="horizontal-stepper"
        size="md"
        tone="primary"
        ariaLabel={d.openDepositWizardTitle}
        steps={timelineSteps}
      />

      <div className="nidhi-onboarding-layout">
        <PanelCard
          variant="elevated"
          size="lg"
          icon={stepIcons[step]}
          iconTone="primary"
          title={steps[step]}
          subtitle={stepPositionLabel}
        >
          <div className="workspace-stack">
            {step === 0 && (
              <div className="workspace-stack">
                <label className="workspace-field">
                  <span className="nidhi-field-label__head">
                    <span className="material-icons-outlined" aria-hidden="true">person</span>
                    <span>{d.selectMemberLabel}</span>
                  </span>
                  <select
                    className="form-control"
                    value={memberId}
                    onChange={(e) => setMemberId(e.target.value)}
                  >
                    {data.approvedMembers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.memberNumber} — {m.name} ({m.netShareCount ?? 0} {d.sharesCountLabel})
                      </option>
                    ))}
                  </select>
                </label>
                {selectedMember && (
                  <div className="dep-kv-rows">
                    <div className="dep-kv-row">
                      <span>{d.kycLabel}</span>
                      <StatusBadge status={selectedMember.kycVerified ? 'APPROVED' : 'BLOCKED'} label={selectedMember.kycVerified ? d.readyBadge : copy.wp28CheckKycRequired} />
                    </div>
                    <div className="dep-kv-row">
                      <span>{copy.memberOnboarding.shares}</span>
                      <strong>{selectedMember.netShareCount ?? 0}</strong>
                    </div>
                    <div className="dep-kv-row">
                      <span>{copy.customerNomineesTitle}</span>
                      <StatusBadge
                        status={(selectedMember.verifiedNomineesCount ?? 0) > 0 ? 'APPROVED' : 'BLOCKED'}
                        label={`${selectedMember.verifiedNomineesCount ?? 0}`}
                      />
                    </div>
                  </div>
                )}
                {!memberEligible && (
                  <InlineNotice
                    tone="danger"
                    message={!selectedProduct ? d.depNoActiveSchemeKindNotice : copy.statusBlockedLabel}
                  />
                )}
              </div>
            )}

            {step === 1 && (
              <div className="workspace-stack">
                <label className="workspace-field">
                  <span className="nidhi-field-label__head">
                    <span className="material-icons-outlined" aria-hidden="true">account_balance</span>
                    <span>{d.selectSchemeLabel}</span>
                  </span>
                  <select
                    className="form-control"
                    value={productCode}
                    onChange={(e) => {
                      const next = activeProducts.find((p) => p.productCode === e.target.value);
                      setProductCode(e.target.value);
                      setQuoteData(null);
                      if (next) {
                        setAmount(next.kind === 'RD' ? '1000.00' : '50000.00');
                        setTenureMonths(next.allowedTenures?.[0] ?? next.minimumMonths);
                      }
                    }}
                  >
                    {activeProducts.map((p) => (
                      <option key={p.versionId} value={p.productCode}>
                        {p.kind} · {p.name} ({p.productCode}:{p.versionCode}) — {p.payoutFrequency}
                      </option>
                    ))}
                  </select>
                </label>
                {activeProducts.length === 0 && (
                  <InlineNotice tone="warning" message={d.depNoActiveSchemeKindNotice} />
                )}
                {selectedProduct && (
                  <div className="dep-kv-rows">
                    <div className="dep-kv-row"><span>{d.schemeCodeLabel}</span><strong>{selectedProduct.productCode}:{selectedProduct.versionCode}</strong></div>
                    <div className="dep-kv-row"><span>{d.payoutFrequencyLabel}</span><strong>{selectedProduct.payoutFrequency}</strong></div>
                    <div className="dep-kv-row"><span>{d.allowedTenuresLabel}</span><strong>{selectedProduct.allowedTenures?.join(', ') || `${selectedProduct.minimumMonths}–${selectedProduct.maximumMonths}`}</strong></div>
                    <div className="dep-kv-row"><span>{d.amountLabel}</span><strong>{formatDepositInr(selectedProduct.minimumAmount)} – {formatDepositInr(selectedProduct.maximumAmount)}</strong></div>
                  </div>
                )}
              </div>
            )}

            {step === 2 && (
              <div className="workspace-stack">
                <div className="workspace-form-grid">
                  <label className="workspace-field">
                    <span className="nidhi-field-label__head">
                      <span className="material-icons-outlined" aria-hidden="true">event</span>
                      <span>{d.openingDateLabel}</span>
                    </span>
                    <input type="date" className="form-control" value={openedOn} onChange={(e) => { setOpenedOn(e.target.value); setQuoteData(null); }} />
                  </label>
                  <label className="workspace-field">
                    <span className="nidhi-field-label__head">
                      <span className="material-icons-outlined" aria-hidden="true">payments</span>
                      <span>{d.amountLabel}</span>
                    </span>
                    <input className="form-control" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setQuoteData(null); }} />
                  </label>
                  <label className="workspace-field">
                    <span className="nidhi-field-label__head">
                      <span className="material-icons-outlined" aria-hidden="true">schedule</span>
                      <span>{d.tenureLabel}</span>
                    </span>
                    {selectedProduct?.allowedTenures && selectedProduct.allowedTenures.length > 0 ? (
                      <select className="form-control" value={tenureMonths} onChange={(e) => { setTenureMonths(Number(e.target.value)); setQuoteData(null); }}>
                        {selectedProduct.allowedTenures.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="number"
                        min={selectedProduct?.minimumMonths ?? 1}
                        max={selectedProduct?.maximumMonths ?? 120}
                        className="form-control"
                        value={tenureMonths}
                        onChange={(e) => { setTenureMonths(Number(e.target.value)); setQuoteData(null); }}
                      />
                    )}
                  </label>
                </div>
                <div className="workspace-row-actions">
                  <ActionButton type="button" variant="primary-pill" size="md" icon="calculate" disabled={busy || !selectedProduct} onClick={() => void handleQuote()}>
                    {d.getServerQuoteBtn}
                  </ActionButton>
                  <ActionButton type="button" variant="outline-pill" size="md" icon="save" disabled={busy || !quoteData} onClick={() => void handleSaveDraft()}>
                    {d.saveDraftBtn}
                  </ActionButton>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="workspace-stack">
                <div className="workspace-form-grid">
                  <label className="workspace-field">
                    <span className="nidhi-field-label__head">
                      <span className="material-icons-outlined" aria-hidden="true">account_balance_wallet</span>
                      <span>{d.paymentModeLabel}</span>
                    </span>
                    <select className="form-control" value={paymentModePreference} onChange={(e) => setPaymentModePreference(e.target.value as 'SANDBOX_BANK' | 'BRANCH_CASH')}>
                      <option value="SANDBOX_BANK">SANDBOX_BANK</option>
                      <option value="BRANCH_CASH">BRANCH_CASH</option>
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span className="nidhi-field-label__head">
                      <span className="material-icons-outlined" aria-hidden="true">event_available</span>
                      <span>{d.maturityInstructionLabel}</span>
                    </span>
                    <select className="form-control" value={maturityInstruction} onChange={(e) => setMaturityInstruction(e.target.value as 'PAYOUT_TO_BANK' | 'RENEW_PRINCIPAL' | 'RENEW_PRINCIPAL_AND_INTEREST')}>
                      <option value="PAYOUT_TO_BANK">PAYOUT_TO_BANK</option>
                      <option value="RENEW_PRINCIPAL">RENEW_PRINCIPAL</option>
                      <option value="RENEW_PRINCIPAL_AND_INTEREST">RENEW_PRINCIPAL_AND_INTEREST</option>
                    </select>
                  </label>
                  <label className="workspace-field">
                    <span className="nidhi-field-label__head">
                      <span className="material-icons-outlined" aria-hidden="true">account_balance</span>
                      <span>{d.payoutAccountBankLabel}</span>
                    </span>
                    <input className="form-control" value={bankName} onChange={(e) => setBankName(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span className="nidhi-field-label__head">
                      <span className="material-icons-outlined" aria-hidden="true">person</span>
                      <span>{d.payoutAccountHolderLabel}</span>
                    </span>
                    <input className="form-control" value={accountHolder || selectedMember?.name || ''} onChange={(e) => setAccountHolder(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span className="nidhi-field-label__head">
                      <span className="material-icons-outlined" aria-hidden="true">credit_card</span>
                      <span>{d.payoutAccountNoLabel}</span>
                    </span>
                    <input className="form-control" value={maskedAccountNo} onChange={(e) => setMaskedAccountNo(e.target.value)} />
                  </label>
                  <label className="workspace-field">
                    <span className="nidhi-field-label__head">
                      <span className="material-icons-outlined" aria-hidden="true">tag</span>
                      <span>{d.payoutIfscLabel}</span>
                    </span>
                    <input className="form-control" value={ifsc} onChange={(e) => setIfsc(e.target.value)} />
                  </label>
                </div>
              </div>
            )}

            {step === 4 && (
              <div className="workspace-stack">
                {disclosurePreview && (
                  <div className="nidhi-disclosure-preview">
                    <div className="dep-cardhead">
                      <strong>{copy.ph3AcceptanceEvidenceTitle}</strong>
                      <StatusBadge
                        status={disclosureConsent?.quoteHash === quoteData?.quoteHash ? 'APPROVED' : 'PENDING'}
                        label={disclosureConsent?.quoteHash === quoteData?.quoteHash ? d.readyBadge : copy.policyPending}
                      />
                    </div>
                    <pre className="nidhi-disclosure-preview__text" data-testid="wizard-disclosure-preview">
                      {disclosurePreview.renderedText}
                    </pre>
                    <div className="workspace-form-grid">
                      <label className="workspace-field">
                        <span>{copy.ph3DocLibraryTitle}</span>
                        <select className="form-control" value={consentMethod} onChange={(e) => setConsentMethod(e.target.value as 'IN_PERSON_SIGNED' | 'PORTAL_OTP' | 'BRANCH_WITNESSED')}>
                          <option value="IN_PERSON_SIGNED">IN_PERSON_SIGNED</option>
                          <option value="PORTAL_OTP">PORTAL_OTP</option>
                          <option value="BRANCH_WITNESSED">BRANCH_WITNESSED</option>
                        </select>
                      </label>
                    </div>
                    <div className="workspace-row-actions">
                      <ActionButton
                        type="button"
                        variant="outline-pill"
                        size="sm"
                        icon="verified_user"
                        testId="record-disclosure-consent-btn"
                        disabled={busy || !quoteData || !disclosureTplId}
                        onClick={() => void handleRecordDisclosureConsent()}
                      >
                        {`${d.readyBadge}: ${disclosurePreview.renderedDigest.slice(0, 12)}...`}
                      </ActionButton>
                    </div>
                    {disclosureNotice && <p className="workspace-muted">{disclosureNotice}</p>}
                  </div>
                )}
                <label className="nidhi-checkbox-row">
                  <input
                    type="checkbox"
                    checked={disclosuresAccepted}
                    onChange={(e) => setDisclosuresAccepted(e.target.checked)}
                  />
                  <span>{d.disclosuresCheckboxLabel}</span>
                </label>
                <div className="workspace-row-actions">
                  <ActionButton
                    type="button"
                    variant="primary-pill"
                    size="md"
                    icon="send"
                    disabled={
                      busy ||
                      !memberEligible ||
                      !disclosuresAccepted ||
                      (Boolean(selectedProduct?.disclosureVersionRef && disclosureTplId) &&
                        disclosureConsent?.quoteHash !== quoteData?.quoteHash)
                    }
                    onClick={() => void handleSubmitApplication()}
                  >
                    {d.submitApplicationBtn}
                  </ActionButton>
                </div>
              </div>
            )}

            <div className="nidhi-wizard-footer">
              <ActionButton
                type="button"
                variant="outline-pill"
                size="md"
                icon="arrow_back"
                disabled={step === 0}
                onClick={() => setStep((s) => Math.max(0, s - 1))}
              >
                {d.backBtn}
              </ActionButton>
              {step < steps.length - 1 && (
                <ActionButton
                  type="button"
                  variant="primary-pill"
                  size="md"
                  trailingIcon="arrow_forward"
                  onClick={() => setStep((s) => Math.min(steps.length - 1, s + 1))}
                >
                  {d.nextBtn}
                </ActionButton>
              )}
            </div>
          </div>
        </PanelCard>

        <PanelCard
          variant="tinted"
          size="md"
          icon="calculate"
          iconTone="primary"
          title={d.serverQuoteTitle}
          subtitle={selectedProduct ? `${selectedProduct.productCode}:${selectedProduct.versionCode}` : steps[step]}
        >
          <div className="nidhi-onboarding-sidebar-card">
            <div className="nidhi-onboarding-sidebar-card__hero">
              <ProgressCircle value={progressPct} label={stepPositionLabel} sublabel={steps[step]} size="md" tone="primary" />
            </div>

            <div className="dep-kv-row">
              <span>{copy.statusLabel}</span>
              <StatusBadge status={quoteData ? 'APPROVED' : 'PENDING'} label={quoteData ? d.readyBadge : copy.policyPending} />
            </div>

            {quoteData ? (
              <div className="dep-kv-rows">
                <div className="dep-kv-row"><span>{d.selectSchemeLabel}</span><strong>{quoteData.name} ({quoteData.productCode}:{quoteData.versionCode})</strong></div>
                <div className="dep-kv-row"><span>{d.annualRateShort}</span><strong>{quoteData.quote.annualRate}%</strong></div>
                <div className="dep-kv-row"><span>{copy.customerPostedPrincipalLabel}</span><strong>{formatDepositInr(quoteData.quote.plannedPrincipal)}</strong></div>
                <div className="dep-kv-row"><span>{copy.quoteInterestDue}</span><strong>{formatDepositInr(quoteData.quote.grossInterest)}</strong></div>
                <div className="dep-kv-row"><span>{d.maturityPayoutLabel}</span><strong>{quoteData.grossMaturityPayout === null ? '—' : formatDepositInr(quoteData.grossMaturityPayout)}</strong></div>
                <div className="dep-kv-row"><span>{d.maturityDateLabel}</span><strong>{displayFormat.calendarValue(quoteData.quote.maturityDate)}</strong></div>
                {quoteData.quote.periodicInterest && (
                  <div className="dep-kv-row"><span>{d.payoutFrequencyLabel} ({quoteData.payoutFrequency})</span><strong>{formatDepositInr(quoteData.quote.periodicInterest)}</strong></div>
                )}
                <div className="dep-kv-row"><span>{d.quoteValidUntilLabel}</span><strong>{displayFormat.eventTime(quoteData.expiresAt)}</strong></div>
                <div className="dep-kv-row"><span>{copy.approvalHash}</span><code>{quoteData.quoteHash.slice(0, 16)}...</code></div>
              </div>
            ) : (
              <InlineNotice tone="info" message={d.getServerQuoteBtn} />
            )}

            <ActionButton
              type="button"
              variant="outline-pill"
              size="sm"
              icon="calculate"
              disabled={busy || !selectedProduct}
              onClick={() => void handleQuote()}
            >
              {d.getServerQuoteBtn}
            </ActionButton>
          </div>
        </PanelCard>
      </div>
    </div>
  );
}
