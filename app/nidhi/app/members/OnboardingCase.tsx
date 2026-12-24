'use client';

import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  ActionButton,
  ActionLink,
  InlineNotice,
  ModalDialog,
  PageHeader,
  PanelCard,
  ProgressCircle,
  StatusBadge,
  StepTimeline,
  type StepTimelineItem,
} from '@/components/nidhi/ui';
import type { OnboardingCaseView } from '@/lib/nidhi/membership/onboarding';
import { onboardingSteps, type OnboardingStep } from '@/lib/nidhi/membership/onboardingSteps';
import { NIDHI_CUSTOMER_APPROVALS_PATH, NIDHI_CUSTOMER_SHARES_PATH } from '@/lib/nidhi/edition';
import MemberLifecyclePanel from './MemberLifecyclePanel';
import { caseDocumentHref, documentLabel, duplicateLabel, membersHref, paymentConditionLabel, stageLabel, type Labels } from './onboardingUi';
import { OnboardingError, useOnboardingAction } from './OnboardingActions';

function stepIcon(step: OnboardingStep): string {
  switch (step) {
    case 'personal': return 'person';
    case 'contact': return 'contact_mail';
    case 'documents': return 'badge';
    case 'duplicates': return 'manage_search';
    case 'membership': return 'card_membership';
    case 'submit': return 'fact_check';
  }
}

function stepTip(copy: Labels, step: OnboardingStep): string {
  const m = copy.memberOnboarding;
  switch (step) {
    case 'personal': return m.wizardStepTipPersonal;
    case 'contact': return m.wizardStepTipContact;
    case 'documents': return m.wizardStepTipDocuments;
    case 'duplicates': return m.wizardStepTipDuplicates;
    case 'membership': return m.wizardStepTipMembership;
    case 'submit': return m.wizardStepTipSubmit;
  }
}

type Case = OnboardingCaseView;
type Document = Case['documents'][number];
type Send = (command: string, value?: Record<string, unknown>, file?: File, skipRefresh?: boolean) => Promise<boolean>;
type Navigate = (step?: OnboardingStep) => void;

function Field({ label, icon, children }: { label: string; icon?: string; children: ReactNode }) {
  return (
    <label className="workspace-field">
      <span className="nidhi-field-label__head">
        {icon && <span className="material-icons-outlined" aria-hidden="true">{icon}</span>}
        <span>{label}</span>
      </span>
      {children}
    </label>
  );
}

function Definition({ fields }: { fields: [string, ReactNode][] }) {
  return <dl className="workspace-kv-list">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>)}</dl>;
}

function Summary({ value, copy, edit }: { value: Case; copy: Labels; edit?: (step: OnboardingStep) => void }) {
  const m = copy.memberOnboarding;
  const { personal, contact, membership } = value.data;
  const sections: [OnboardingStep, [string, ReactNode][]][] = [
    ['personal', [[copy.fullNameLabel, personal?.name], [copy.customerDobLabel, personal?.birthDate], [m.applicantType, m.individual]]],
    ['contact', [[m.phone, contact?.phone], [m.email, contact?.email], [m.address, [contact?.address, contact?.city, contact?.region, contact?.postalCode].filter(Boolean).join(', ')],
      [m.correspondence, contact?.correspondence]]],
    ['documents', value.documents.map((doc) => [documentLabel(copy, doc.requirement),
      [doc.maskedReference, doc.fileName, doc.expiresOn].filter(Boolean).join(' · ')])],
    ['duplicates', [[m.duplicates, duplicateLabel(copy, value.screening.status)]]],
    ...(value.kind === 'ADMISSION' ? [['membership', [
      [m.eligibilityResultLabel, value.membershipSummary.ageStatus === 'ELIGIBLE' ? m.eligibleStatus : value.membershipSummary.ageStatus === 'UNDERAGE' ? m.ineligibleUnderageStatus : m.incomplete],
      [m.admissionSharesRequiredLabel, value.membershipSummary.membershipSharesRequired > 0
        ? `${value.membershipSummary.membershipSharesRequired} ${m.sharesCountSuffix}` : m.noSharesUpfront],
      [m.nomineeReason, membership?.nominationDeclinedReason],
      [copy.customerNomineesTitle, membership?.nominees?.map((nominee) => nominee.name + ' · ' + nominee.sharePct + '%').join(', ')],
    ]]] as [OnboardingStep, [string, ReactNode][]][] : []),
  ];
  return <div className="member-summary">
    {sections.map(([step, fields]) => <section key={step}>
      <div className="member-row-heading">
        <h3 className="nidhi-section-heading-icon">
          <span className="material-icons-outlined" aria-hidden="true">{stepIcon(step)}</span>
          <span>{m[step]}</span>
        </h3>
        {edit && <button type="button" className="btn btn-secondary" onClick={() => edit(step)}>{m.editField}</button>}
      </div>
      {fields.length ? <Definition fields={fields} /> : <p>{m.missing}</p>}
    </section>)}
  </div>;
}

function DocumentUpload({ value, requirement, copy, branch, send, busy }: {
  value: Case; requirement: { key: string; types: readonly string[]; required: boolean }; copy: Labels;
  branch: string; send: Send; busy: boolean;
}) {
  const current = value.documents.find((document) => document.requirement === requirement.key);
  const [type, setType] = useState(current?.type ?? requirement.types[0]);
  const m = copy.memberOnboarding;
  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const proof = form.get('proof');
    if (!(proof instanceof File) || !proof.size) return;
    await send('upload', { requirement: requirement.key, type, reference: String(form.get('reference') ?? ''),
      expiresOn: String(form.get('expiry') ?? '') }, proof);
  }
  return <section className="member-document">
    <div className="member-row-heading">
      <h3 className="nidhi-section-heading-icon">
        <span className="material-icons-outlined" aria-hidden="true">badge</span>
        <span>{documentLabel(copy, requirement.key)}</span>
      </h3>
      <span className="badge badge-pending">{requirement.required ? m.required : m.optional}</span>
    </div>
    {current && <div className="member-file">
      <strong>{current.fileName}</strong>
      <span>{current.maskedReference} · {current.size.toLocaleString()} B · {new Date(current.uploadedAt).toLocaleDateString()} · {current.scanner === 'clamav' ? m.externalScan : m.builtinScan}</span>
      <a href={caseDocumentHref(branch, value.id, value.revision.id, current.id, true)}>{m.download}</a>
    </div>}
    <form className="workspace-form-grid" onSubmit={upload}>
      <Field label={m.docType} icon="description"><select className="form-control" value={type} onChange={(event) => setType(event.target.value)}>
        {requirement.types.map((option) => <option value={option} key={option}>{documentLabel(copy, option)}</option>)}
      </select></Field>
      {!['ADDRESS_PROOF', 'NOMINEE_PROOF'].includes(type) && <Field label={m.docRef} icon="tag">
        <input className="form-control" name="reference" placeholder={current?.maskedReference ?? (type === 'PAN' ? 'ABCDE1234F' : undefined)}
          required maxLength={type === 'AADHAAR_LAST4' ? 4 : 40} pattern={type === 'PAN' ? '[A-Za-z]{5}[0-9]{4}[A-Za-z]' :
            type === 'AADHAAR_LAST4' ? '[0-9]{4}' : undefined} autoComplete="off" />
      </Field>}
      {type === 'PASSPORT' && <Field label={m.expiry} icon="event"><input className="form-control" name="expiry" type="date" required /></Field>}
      <Field label={requirement.key === 'nominee' ? copy.customerNomineeProofLabel : m.attach} icon="upload_file">
        <input aria-label={m.attach + ' ' + documentLabel(copy, requirement.key)} className="form-control" name="proof" type="file"
          accept="application/pdf,image/png,image/jpeg" required />
      </Field>
      <div className="workspace-form-actions"><button type="submit" className="btn btn-secondary" disabled={busy}>{current ? m.replace : m.attach}</button></div>
    </form>
  </section>;
}

function Fields({ value, step, copy, language, scope, introducer, send, busy, navigate }: {
  value: Case; step: OnboardingStep; copy: Labels; language: string; scope: string; introducer?: string;
  send: Send; busy: boolean; navigate: Navigate;
}) {
  const m = copy.memberOnboarding;
  const inr = (amount: string) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(amount));
  const summary = value.membershipSummary;
  const ageBlocked = step === 'membership' && value.kind === 'ADMISSION' && !summary.ageEligible;
  const { personal, contact, membership } = value.data;
  const [dirty, setDirty] = useState(false);
  const [nominees, setNominees] = useState(() => (membership?.nominees ?? []).map((nominee, index) => ({ ...nominee, key: index })));
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? '');
    let saved = false;
    const isContinue = event.nativeEvent instanceof SubmitEvent && event.nativeEvent.submitter?.getAttribute('value') === 'continue';
    if (step === 'personal') saved = await send('savePersonal', { value: { name: field('name'), birthDate: field('birthDate'), applicantType: 'individual' } }, undefined, isContinue);
    if (step === 'contact') saved = await send('saveContact', { value: {
      phone: field('phone'), email: field('email'), address: field('address'), city: field('city'), region: field('region'),
      postalCode: field('postalCode'), correspondence: field('correspondence'),
    } }, undefined, isContinue);
    if (step === 'membership') saved = await send('saveMembership', { value: {
      acknowledgedTermsId: form.has('terms') ? value.policy?.termsId : undefined,
      nominees: nominees.map(({
        name,
        birthDate,
        relation,
        sharePct,
        guardian,
        phone,
        email,
        address,
        identityType,
        identityRef,
        guardianRelation,
        guardianPhone,
        guardianIdentityType,
        guardianIdentityRef,
      }) => {
        const adultAge = value.policy?.nomineeAdultAge ?? 18;
        const todayStr = new Date().toISOString().slice(0, 10);
        const isMinor = /^\d{4}-\d{2}-\d{2}$/.test(birthDate) && birthDate <= todayStr &&
          (Number(todayStr.slice(0, 4)) - Number(birthDate.slice(0, 4)) - Number(todayStr.slice(5) < birthDate.slice(5))) < adultAge;
        return {
          name,
          birthDate,
          relation,
          sharePct,
          ...(phone?.trim() ? { phone: phone.trim() } : {}),
          ...(email?.trim() ? { email: email.trim() } : {}),
          ...(address?.trim() ? { address: address.trim() } : {}),
          ...(identityType ? { identityType } : {}),
          ...(identityRef?.trim() ? { identityRef: identityRef.trim() } : {}),
          ...(isMinor ? {
            guardian: guardian?.trim() || undefined,
            guardianRelation: guardianRelation?.trim() || undefined,
            guardianPhone: guardianPhone?.trim() || undefined,
            ...(guardianIdentityType ? { guardianIdentityType } : {}),
            ...(guardianIdentityRef?.trim() ? { guardianIdentityRef: guardianIdentityRef.trim() } : {}),
          } : {}),
        };
      }),
      nominationDeclinedReason: nominees.length ? undefined : field('nomineeReason'), introducerId: introducer ?? membership?.introducerId,
    } }, undefined, isContinue);
    if (!saved) return;
    setDirty(false);
    if (isContinue) {
      if (step === 'membership' && (!summary.ageEligible || (nominees.length && !value.documents.some((doc) => doc.requirement === 'nominee')))) return;
      navigate(step === 'personal' ? 'contact' : step === 'contact' ? 'documents' : 'submit');
    }
  }
  return <form onSubmit={save} onChange={() => setDirty(true)} className="workspace-form-grid">
    {step === 'personal' && <>
      <Field label={copy.fullNameLabel} icon="person"><input name="name" className="form-control" maxLength={120} defaultValue={personal?.name} autoComplete="off" /></Field>
      <Field label={copy.customerDobLabel} icon="cake"><input name="birthDate" type="date" className="form-control" defaultValue={personal?.birthDate} /></Field>
      <Field label={m.applicantType} icon="badge"><select className="form-control" name="applicantType"><option>{m.individual}</option></select></Field>
    </>}
    {step === 'contact' && <>
      <Field label={m.phone} icon="phone"><input name="phone" type="tel" className="form-control" defaultValue={contact?.phone} /></Field>
      <Field label={m.email} icon="mail"><input name="email" type="email" className="form-control" defaultValue={contact?.email} /></Field>
      <Field label={m.address} icon="home"><input name="address" className="form-control" defaultValue={contact?.address} /></Field>
      <Field label={m.city} icon="location_city"><input name="city" className="form-control" defaultValue={contact?.city} /></Field>
      <Field label={m.region} icon="map"><input name="region" className="form-control" defaultValue={contact?.region} /></Field>
      <Field label={m.postalCode} icon="pin_drop"><input name="postalCode" inputMode="numeric" className="form-control" pattern="[1-9][0-9]{5}" defaultValue={contact?.postalCode} /></Field>
      <Field label={m.correspondence} icon="mark_email_read"><input name="correspondence" className="form-control" defaultValue={contact?.correspondence} /></Field>
    </>}
    {step === 'membership' && <>
      {value.kind !== 'ADMISSION' ? <p>{m.manual}</p> : <>
        <section className="workspace-field--full member-document" aria-labelledby="member-age-eligibility-heading">
          <div className="member-row-heading">
            <h3 id="member-age-eligibility-heading" className="nidhi-section-heading-icon"><span className="material-icons-outlined" aria-hidden="true">verified_user</span><span>{m.ageCheckHeading}</span></h3>
            <span className={summary.ageEligible ? 'badge badge-approved' : 'badge badge-rejected'}>
              {summary.ageStatus === 'ELIGIBLE' ? m.eligibleStatus : summary.ageStatus === 'UNDERAGE' ? m.ineligibleUnderageStatus : m.incomplete}
            </span>
          </div>
          <Definition fields={[
            [copy.customerDobLabel, personal?.birthDate],
            [m.applicantAgeLabel, summary.applicantAge != null ? `${summary.applicantAge} ${m.yearsSuffix}` : '—'],
            [m.minimumAgeLabel, summary.minimumAge != null ? `${summary.minimumAge} ${m.yearsSuffix}` : '—'],
            [m.eligibilityResultLabel, summary.ageStatus === 'ELIGIBLE' ? m.eligibleStatus : summary.ageStatus === 'UNDERAGE' ? m.ineligibleUnderageStatus : m.incomplete],
          ]} />
          {(summary.ageStatus === 'UNDERAGE' || summary.ageStatus === 'DOB_REQUIRED') && (
            <div role="alert" className="workspace-alert workspace-alert--error member-row-heading">
              <span>{m.ageError}</span>
              <button type="button" className="btn btn-secondary" onClick={() => navigate('personal')}>{m.updateDobLink}</button>
            </div>
          )}
        </section>

        <section className="workspace-field--full member-document" aria-labelledby="member-share-requirements-heading">
          <div className="member-row-heading">
            <h3 id="member-share-requirements-heading" className="nidhi-section-heading-icon"><span className="material-icons-outlined" aria-hidden="true">pie_chart</span><span>{m.shareRequirementsTitle}</span></h3>
            {summary.isSyntheticTraining && <span className="badge badge-pending">{m.syntheticPolicyBadge}</span>}
          </div>
          <p className="member-note"><strong>{m.membershipVsServicesTitle}:</strong> {m.membershipScopeNote}</p>
          <Definition fields={[
            [m.admissionShares, `${summary.membershipSharesRequired} ${m.sharesCountSuffix}`],
            [m.existingHoldings, `${summary.existingQualifyingShares} ${m.sharesCountSuffix}`],
            [m.additionalRequiredShares, `${summary.additionalRequiredShares} ${m.sharesCountSuffix}`],
            [m.admissionSubscriptionValue, summary.additionalRequiredShares === 0
              ? m.noSharesUpfront
              : summary.admissionSubscriptionAmount != null ? inr(summary.admissionSubscriptionAmount) : '—'],
            [m.sharePaymentConditionLabel, paymentConditionLabel(copy, summary.sharePaymentCondition)],
            [copy.customerShareNominalValue, summary.nominalValue != null ? inr(summary.nominalValue) : '—'],
            [copy.customerMinFdShares, summary.minimumFdShares != null ? `${summary.minimumFdShares} ${m.sharesCountSuffix}` : '—'],
            [m.fdSubscriptionValueLabel, summary.minimumFdValue != null ? inr(summary.minimumFdValue) : '—'],
            [copy.customerMinRdShares, summary.minimumRdShares != null ? `${summary.minimumRdShares} ${m.sharesCountSuffix}` : '—'],
            [m.rdSubscriptionValueLabel, summary.minimumRdValue != null ? inr(summary.minimumRdValue) : '—'],
            [m.minimumSavingsSharesLabel, summary.minimumSavingsShares != null ? `${summary.minimumSavingsShares} ${m.sharesCountSuffix}` : '—'],
            [m.savingsSubscriptionValueLabel, summary.minimumSavingsValue != null ? inr(summary.minimumSavingsValue) : '—'],
          ]} />
        </section>

        <section className="workspace-field--full member-document" aria-labelledby="member-services-prereq-heading">
          <h3 id="member-services-prereq-heading" className="nidhi-section-heading-icon"><span className="material-icons-outlined" aria-hidden="true">account_balance</span><span>{m.availableServicesTitle}</span></h3>
          <ul className="member-prereq-list">
            <li><strong>{m.purchaseShares}</strong><span>{m.prereqPurchaseShares}</span></li>
            <li><strong>{m.savings}</strong><span>{paymentConditionLabel(copy, summary.sharePaymentCondition)}</span></li>
            <li><strong>{m.fd}</strong><span>{m.prereqFd}</span></li>
            <li><strong>{m.rd}</strong><span>{m.prereqRd}</span></li>
            <li><strong>{m.loan}</strong><span>{m.prereqLoan}</span></li>
          </ul>
          <details className="member-terms-details">
            <summary>{m.termsDetailsToggle}</summary>
            <Definition fields={[
              [copy.versionLabel, summary.policyVersionCode],
              [m.shareTermsRevisionLabel, summary.shareTermsRevision != null ? `#${summary.shareTermsRevision}` : '—'],
              [m.legalRegimeLabel, summary.legalRegime],
              [m.termsApprovedOnLabel, summary.shareTermsApprovedAt],
              [m.nomineeAdultAgeLabel, summary.nomineeAdultAge != null ? `${summary.nomineeAdultAge} ${m.yearsSuffix}` : '—'],
              [copy.memberNumber, summary.memberNumberPrefix ? `${summary.memberNumberPrefix}-...` : '—'],
              [copy.fileChecksum, summary.policyDigest ? <code>{summary.policyDigest}</code> : '—'],
            ]} />
          </details>
        </section>

        {(value.policy?.requireIntroducer || introducer || membership?.introducerId) && <Link className="btn btn-secondary"
          href={membersHref(scope, { tab: 'directory', stage: 'approved', introducerFor: value.id })}>{m.introducer}</Link>}
        <label className="member-check workspace-field--full"><input name="terms" type="checkbox" defaultChecked={!!value.policy && membership?.acknowledgedTermsId === value.policy.termsId} />{m.terms}</label>
        <p className="workspace-field--full member-note">{m.nomineesOptionalNote}</p>
        {value.policy?.nomineeAdultAge && <div className="workspace-field--full member-summary">
          {nominees.map((nominee) => {
            function update(
              field:
                | 'name'
                | 'birthDate'
                | 'sharePct'
                | 'relation'
                | 'guardian'
                | 'phone'
                | 'identityType'
                | 'identityRef'
                | 'guardianRelation'
                | 'guardianPhone'
                | 'guardianIdentityType'
                | 'guardianIdentityRef',
              val: string,
            ) {
              setNominees((rows) => rows.map((row) => row.key === nominee.key ? { ...row, [field]: val } : row));
            }
            const adultAge = value.policy?.nomineeAdultAge ?? 18;
            const todayStr = new Date().toISOString().slice(0, 10);
            const isMinor = /^\d{4}-\d{2}-\d{2}$/.test(nominee.birthDate) && nominee.birthDate <= todayStr &&
              (Number(todayStr.slice(0, 4)) - Number(nominee.birthDate.slice(0, 4)) - Number(todayStr.slice(5) < nominee.birthDate.slice(5))) < adultAge;
            return <fieldset key={nominee.key} className="workspace-form-grid member-document">
              <legend>{copy.customerNomineesTitle}</legend>
              <Field label={m.nomineeName}><input className="form-control" value={nominee.name} required onChange={(e) => update('name', e.target.value)} /></Field>
              <Field label={copy.customerDobLabel}><input type="date" className="form-control" value={nominee.birthDate} required onChange={(e) => update('birthDate', e.target.value)} /></Field>
              <Field label={copy.customerRelationshipLabel}><input className="form-control" value={nominee.relation} required onChange={(e) => update('relation', e.target.value.toLowerCase())} /></Field>
              <Field label={copy.customerSharePctLabel}><input type="number" min="0.01" max="100" step="0.01" className="form-control" value={nominee.sharePct} required onChange={(e) => update('sharePct', e.target.value)} /></Field>
              <Field label={m.phone}><input type="tel" className="form-control" value={nominee.phone ?? ''} onChange={(e) => update('phone', e.target.value)} /></Field>
              <Field label={m.docType}>
                <select className="form-control" value={nominee.identityType ?? ''} onChange={(e) => update('identityType', e.target.value)}>
                  <option value="">{copy.selectPlaceholder}</option>
                  {(['AADHAAR_LAST4', 'PAN', 'PASSPORT', 'DRIVING_LICENSE', 'VOTER_ID'] as const).map((opt) => (
                    <option key={opt} value={opt}>{documentLabel(copy, opt)}</option>
                  ))}
                </select>
              </Field>
              <Field label={m.docRef}><input className="form-control" maxLength={40} value={nominee.identityRef ?? ''} onChange={(e) => update('identityRef', e.target.value)} /></Field>
              {isMinor && <>
                <div className="workspace-field--full">
                  <span className="badge badge-pending">{copy.customerMinorFlagLabel}</span>
                </div>
                <Field label={m.guardianName}><input className="form-control" value={nominee.guardian ?? ''} required onChange={(e) => update('guardian', e.target.value)} /></Field>
                <Field label={copy.nomineeGuardianRelationLabel}><input className="form-control" value={nominee.guardianRelation ?? ''} onChange={(e) => update('guardianRelation', e.target.value)} /></Field>
                <Field label={copy.nomineeGuardianPhoneLabel}><input type="tel" className="form-control" value={nominee.guardianPhone ?? ''} onChange={(e) => update('guardianPhone', e.target.value)} /></Field>
                <Field label={copy.nomineeGuardianIdRefLabel}><input className="form-control" maxLength={40} value={nominee.guardianIdentityRef ?? ''} onChange={(e) => update('guardianIdentityRef', e.target.value)} /></Field>
              </>}
              <div className="workspace-form-actions">
                <button type="button" className="btn btn-secondary" onClick={() => { setDirty(true); setNominees((rows) => rows.filter((row) => row.key !== nominee.key)); }}>{m.removeNominee}</button>
              </div>
            </fieldset>;
          })}
          <button type="button" className="btn btn-secondary" onClick={() => {
            setDirty(true);
            setNominees((rows) => [...rows, { key: Math.max(-1, ...rows.map((row) => row.key)) + 1,
              name: '', birthDate: '', relation: '', sharePct: rows.length ? '' : '100', guardian: '' }]);
          }}>{m.addNominee}</button>
        </div>}
        {value.policy?.allowNominationDeferral && !nominees.length && <Field label={m.nomineeReason}><textarea className="form-control" name="nomineeReason"
          maxLength={300} defaultValue={membership?.nominationDeclinedReason} /></Field>}
    </>}
    </>}
    <div className="workspace-form-actions member-footer">
      <button type="button" className="btn btn-secondary" onClick={() => navigate(onboardingSteps[Math.max(0, onboardingSteps.indexOf(step) - 1)])}>{m.back}</button>
      <button className="btn btn-secondary" type="submit" value="save" disabled={busy}>{m.save}</button>
      <button className="btn btn-primary" type="submit" value="continue" disabled={busy || ageBlocked}>{m.continue}</button>
    </div>
  </form>;
}

function DocumentReview({ value, doc, copy, branch, set }: { value: Case; doc: Document; copy: Labels; branch: string;
  set: (checkbox: string, state: boolean) => void;
}) {
  const m = copy.memberOnboarding;
  const [preview, setPreview] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const url = caseDocumentHref(branch, value.id, value.revision.id, doc.id);
  return <section className="member-review-split member-document">
    <div className="member-file">
      <h3>{documentLabel(copy, doc.requirement)}</h3>
      <strong>{doc.fileName}</strong>
      <p>{doc.size.toLocaleString()} B · {new Date(doc.uploadedAt).toLocaleDateString()} · {doc.scanner === 'clamav' ? m.externalScan : m.builtinScan}</p>
      <div className="workspace-row-actions">
        <button type="button" className="btn btn-secondary" onClick={() => setPreview(!preview)} aria-expanded={preview}>{m.preview}</button>
        <a className="btn btn-secondary" href={caseDocumentHref(branch, value.id, value.revision.id, doc.id, true)}>{m.download}</a>
      </div>
      {preview && (previewFailed ? <p role="alert">{m.fileError}</p> : doc.mimeType.startsWith('image/') ?
        <Image src={url} alt={doc.fileName} width={900} height={560} unoptimized className="member-evidence-image" onError={() => setPreviewFailed(true)} /> :
        <iframe title={doc.fileName} src={url} className="member-evidence-frame" sandbox="" />)}
    </div>
    <div>
      <Definition fields={[[copy.fullNameLabel, value.data.personal?.name], [copy.customerDobLabel, value.data.personal?.birthDate],
        [m.docType, documentLabel(copy, doc.type)], [m.docRef, doc.maskedReference], ...(doc.expiresOn ? [[m.expiry, doc.expiresOn] as [string, string]] : [])]} />
      <fieldset className="member-checks">
        <legend>{m.manual}</legend>
        {([['person', m.verifyPerson], ...(doc.maskedReference ? [['reference', m.verifyRef]] : []),
          ...(doc.expiresOn ? [['validity', m.verifyExpiry]] : []), ...(doc.requirement === 'address' ? [['address', m.verifyAddress]] : [])])
          .map(([key, label]) => <label key={key} className="member-check"><input type="checkbox" onChange={(event) => set(doc.id + ':' + key, event.target.checked)} />{label}</label>)}
      </fieldset>
    </div>
  </section>;
}

function AdmissionShareTracker({ value, copy, branch, language, send, busy, reviewer }: {
  value: Case; copy: Labels; branch: string; language: string; send: Send; busy: boolean; reviewer: boolean;
}) {
  const [remarks, setRemarks] = useState('');
  const m = copy.memberOnboarding;
  const s = value.membershipSummary;
  const app = value.admissionShare;
  const inr = (amount: string) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(amount));
  const sharesLink = `${NIDHI_CUSTOMER_SHARES_PATH}?branch=${encodeURIComponent(branch)}&lang=${encodeURIComponent(language)}`;
  const approvalsLink = `${NIDHI_CUSTOMER_APPROVALS_PATH}?branch=${encodeURIComponent(branch)}&lang=${encodeURIComponent(language)}`;

  return <section className="member-document" aria-labelledby="admission-share-tracker-title">
    <div className="member-row-heading">
      <h3 id="admission-share-tracker-title">{m.admissionFulfillmentTitle}</h3>
      <span className="badge badge-pending">{stageLabel(copy, value.stage)}</span>
    </div>
    <Definition fields={[
      [m.admissionShares, `${s.membershipSharesRequired} ${m.sharesCountSuffix}`],
      [m.existingHoldings, `${s.existingQualifyingShares} ${m.sharesCountSuffix}`],
      [m.additionalRequiredShares, `${s.additionalRequiredShares} ${m.sharesCountSuffix}`],
      [m.admissionSubscriptionValue, s.admissionSubscriptionAmount != null ? inr(s.admissionSubscriptionAmount) : '—'],
      ...(app ? [
        [copy.customerShareCountLabel, `${app.shareCount} (${inr(app.totalAmount)})`] as [string, ReactNode],
        [copy.customerBankLineLabel, <code key={app.id}>{app.fundingReference}</code>] as [string, ReactNode],
        [copy.customerCertificateLabel, app.allotment ? `${app.allotment.certificateNo} (${app.allotment.range})` : copy.policyPending] as [string, ReactNode],
      ] : []),
    ]} />

    {!reviewer && value.stage === 'SHARE_SUBSCRIPTION_PENDING' && (
      <div className="workspace-row-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send('createAdmissionShareRequest')}>
          {m.requestAdmissionSharesBtn}
        </button>
        {value.member?.id && (
          <Link
            className="btn btn-secondary"
            href={`${NIDHI_CUSTOMER_SHARES_PATH}?branch=${encodeURIComponent(branch)}&lang=${encodeURIComponent(language)}&member=${encodeURIComponent(value.member.id)}&shares=${encodeURIComponent(String(Math.max(1, s.additionalRequiredShares)))}`}
          >
            {m.purchaseShares}
          </Link>
        )}
      </div>
    )}

    {(value.stage === 'SHARE_PAYMENT_PENDING' || value.stage === 'SHARE_ALLOTMENT_PENDING') && (
      <div className="workspace-row-actions">
        <Link className="btn btn-primary" href={sharesLink}>{copy.customerNavShares}</Link>
        <Link className="btn btn-secondary" href={approvalsLink}>{copy.customerNavApprovals}</Link>
      </div>
    )}

    {reviewer && value.stage === 'ACTIVATION_PENDING' && (
      <>
        <Field label={copy.notesLabel}>
          <textarea className="form-control" value={remarks} maxLength={300} onChange={(e) => setRemarks(e.target.value)} />
        </Field>
        <small>{copy.wp28ReturnReasonRequired}</small>
        <div className="member-footer">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || remarks.trim().length < 8}
            onClick={() => void send('activateMembership', { remarks })}
          >
            {m.activateMembershipBtn}
          </button>
        </div>
      </>
    )}
  </section>;
}

function OnboardingNominationReview({
  value,
  copy,
  branch,
  scope,
  send,
  busy,
}: {
  value: Case;
  copy: Labels;
  branch: string;
  scope: string;
  send: Send;
  busy: boolean;
}) {
  const [remarks, setRemarks] = useState('');
  const [previewDocId, setPreviewDocId] = useState<string | null>(null);
  const m = copy.memberOnboarding;
  const nr = value.nominationReview;
  if (!nr || nr.status === 'NOT_APPLICABLE') return null;

  const isVerified = nr.status === 'VERIFIED';
  const isRejected = nr.status === 'REJECTED' || nr.status === 'RETURNED';
  const badgeClass = isVerified ? 'badge badge-approved' : isRejected ? 'badge badge-rejected' : 'badge badge-pending';
  const onboardingNomineeDocs = value.documents.filter((doc) => doc.requirement === 'nominee');
  const memberId = nr.memberId ?? value.member?.id ?? null;

  return (
    <section className="member-document" aria-labelledby="onboarding-nominee-stage-heading">
      <div className="member-row-heading">
        <div>
          <h3 id="onboarding-nominee-stage-heading">{copy.wp28OpVerifyNominees}</h3>
          {nr.nominationRef && <small>{nr.nominationRef}{nr.revision ? ` · ${nr.revision}` : ''}</small>}
        </div>
        <span className={badgeClass}>{nr.status}</span>
      </div>

      {nr.status === 'DEFERRED' && (
        <div className="workspace-alert workspace-alert--warn">
          <strong>{m.checkNomineeDeferred}</strong>
          {nr.deferralReason ? ` — ${nr.deferralReason}` : ''}
        </div>
      )}

      {nr.nominees.length > 0 && (
        <ul className="member-records">
          {nr.nominees.map((nom) => (
            <li key={nom.id}>
              <div>
                <strong>{nom.nomineeName}</strong>{' '}
                <span>({nom.relationship}) · {nom.sharePct}%</span>
                {nom.isMinor && <span className="badge badge-pending"> {copy.customerMinorFlagLabel}</span>}
                <small>
                  {nom.dateOfBirth ? `${copy.customerDobLabel}: ${nom.dateOfBirth}` : ''}
                  {nom.isMinor && nom.guardianName ? ` · ${m.guardianName}: ${nom.guardianName}${nom.guardianRelation ? ` (${nom.guardianRelation})` : ''}` : ''}
                  {nom.maskedIdentityRef ? ` · ${nom.identityType}: ${nom.maskedIdentityRef}` : ''}
                </small>
              </div>
              <span className={nom.status === 'VERIFIED' ? 'badge badge-approved' : 'badge badge-pending'}>{nom.status}</span>
            </li>
          ))}
        </ul>
      )}

      {nr.evidenceLinks.length > 0 ? (
        <div className="workspace-row-actions">
          {nr.evidenceLinks.map((ev) => {
            const url = memberId
              ? `/api/nidhi/customer/members?branch=${encodeURIComponent(branch)}&nomineeEvidence=1&memberId=${encodeURIComponent(memberId)}&linkId=${encodeURIComponent(ev.id)}`
              : null;
            return (
              <div key={ev.id} className="workspace-row-actions">
                <span>{ev.fileName} ({ev.evidencePurpose})</span>
                {url && (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setPreviewDocId(previewDocId === ev.id ? null : ev.id)}
                    >
                      {m.preview}
                    </button>
                    <a className="btn btn-secondary" href={`${url}&download=1`}>{m.download}</a>
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : onboardingNomineeDocs.length > 0 && (
        <div className="workspace-row-actions">
          {onboardingNomineeDocs.map((doc) => (
            <a key={doc.id} className="btn btn-secondary" href={caseDocumentHref(branch, value.id, value.revision.id, doc.id, true)}>
              {copy.customerDownloadNomineeProof}: {doc.fileName}
            </a>
          ))}
        </div>
      )}

      {previewDocId && memberId && (() => {
        const activeEv = nr.evidenceLinks.find((e) => e.id === previewDocId);
        if (!activeEv) return null;
        const previewUrl = `/api/nidhi/customer/members?branch=${encodeURIComponent(branch)}&nomineeEvidence=1&memberId=${encodeURIComponent(memberId)}&linkId=${encodeURIComponent(activeEv.id)}`;
        return activeEv.mimeType.startsWith('image/') ? (
          <Image src={previewUrl} alt={activeEv.fileName} width={900} height={520} unoptimized className="member-evidence-image" />
        ) : (
          <iframe title={activeEv.fileName} src={previewUrl} className="member-evidence-frame" sandbox="" />
        );
      })()}

      {nr.reviewedAt && (
        <p className="member-note">
          {nr.reviewedByName ? `${nr.reviewedByName} · ` : ''}
          {new Date(nr.reviewedAt).toLocaleString()}
          {nr.reviewNotes ? ` — ${nr.reviewNotes}` : ''}
        </p>
      )}

      {nr.canReviewNominees && (
        <div className="member-review">
          <Field label={`${copy.wp28OpVerifyNominees}: ${copy.notesLabel}`}>
            <textarea
              className="form-control"
              value={remarks}
              maxLength={500}
              onChange={(e) => setRemarks(e.target.value)}
            />
          </Field>
          <small>{copy.wp28ReturnReasonRequired}</small>
          <div className="member-footer">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || remarks.trim().length < 8}
              onClick={() => void send('reviewOnboardingNominees', { outcome: 'return', remarks })}
            >
              {copy.wp28ReturnToMakerBtn}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || remarks.trim().length < 8}
              onClick={() => void send('reviewOnboardingNominees', { outcome: 'reject', remarks })}
            >
              {copy.rejectButton}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || remarks.trim().length < 8}
              onClick={() => void send('reviewOnboardingNominees', { outcome: 'verify', remarks })}
            >
              {copy.customerVerifyNomineesBtn}
            </button>
          </div>
        </div>
      )}

      {memberId && (
        <div className="workspace-row-actions">
          <Link className="btn btn-secondary" href={membersHref(scope, { view: 'nominees', memberId })}>
            {copy.customerNomineesTitle}
          </Link>
        </div>
      )}
    </section>
  );
}

function Checker({ value, copy, branch, language, send, busy }: { value: Case; copy: Labels; branch: string; language: string; send: Send; busy: boolean }) {
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [remarks, setRemarks] = useState('');
  const [affected, setAffected] = useState<OnboardingStep[]>([]);
  const m = copy.memberOnboarding;
  const isKyc = value.stage === 'KYC_REVIEW_REQUIRED';
  const isMembership = value.stage === 'MEMBERSHIP_REVIEW_REQUIRED';
  const isDuplicate = value.stage === 'DUPLICATE_REVIEW_REQUIRED';
  const isAdmissionShareStage = ['SHARE_SUBSCRIPTION_PENDING', 'SHARE_PAYMENT_PENDING', 'SHARE_ALLOTMENT_PENDING', 'ACTIVATION_PENDING'].includes(value.stage);
  if (isAdmissionShareStage) {
    return <div className="member-review">
      <h2>{m.admissionFulfillmentTitle}</h2>
      <AdmissionShareTracker value={value} copy={copy} branch={branch} language={language} send={send} busy={busy} reviewer />
    </div>;
  }
  const task = value.workflow;
  const kycDocuments = value.documents.filter((document) => document.requirement !== 'nominee');
  const attestations = kycDocuments.map((doc) => ({
    documentId: doc.id, evidenceId: doc.evidenceId, matchedPerson: !!checks[doc.id + ':person'],
    matchedReference: !!checks[doc.id + ':reference'], checkedValidity: !!checks[doc.id + ':validity'], matchedAddress: !!checks[doc.id + ':address'],
  }));
  const complete = attestations.every((check, index) => {
    const doc = kycDocuments[index];
    return check.matchedPerson && (!doc.maskedReference || check.matchedReference) &&
      (!doc.expiresOn || check.checkedValidity) && (doc.requirement !== 'address' || check.matchedAddress);
  });
  const canAct = !busy && remarks.trim().length >= 8;
  const runKyc = (outcome: string) => send('reviewKyc', { revisionId: value.revision.id, outcome, remarks,
    attestations: outcome === 'verify' ? attestations : [], affected });
  const runMembership = (outcome: string) => send('reviewMembership', { revisionId: value.revision.id,
    workflowId: task?.id, workflowRevision: task?.revision, outcome, remarks });
  return <div className="member-review">
    <h2>{isKyc ? m.manual : isDuplicate ? m.duplicates : m.memberReview}</h2>
    {value.stalePolicy && <p className="workspace-alert workspace-alert--warn">{m.policyBlock}</p>}
    {isKyc && <>
      {value.previous && <div className="member-review-split member-document">
        <div><h3>{copy.uiPrevious}</h3><Definition fields={[
          [copy.fullNameLabel, value.previous.name], [copy.customerDobLabel, value.previous.birthDate], [m.phone, value.previous.phone],
          [m.email, value.previous.email], [m.address, value.previous.address],
        ]} /></div>
        <div><h3>{m.submit}</h3><Definition fields={[
          [copy.fullNameLabel, value.data.personal?.name], [copy.customerDobLabel, value.data.personal?.birthDate],
          [m.phone, value.data.contact?.phone], [m.email, value.data.contact?.email], [m.address, value.data.contact?.address],
        ]} /></div>
      </div>}
      {!value.completeness.documents && <p className="workspace-alert workspace-alert--warn">{m.missing}</p>}
      {kycDocuments.map((doc) => <DocumentReview value={value} doc={doc} branch={branch} copy={copy} key={doc.id}
        set={(name, state) => setChecks((current) => ({ ...current, [name]: state }))} />)}
    </>}
    {isMembership && <>
      <p className="badge badge-pending">{m.kycComplete}</p>
      <section className="member-document" aria-labelledby="checker-eligibility-checklist-title">
        <h3 id="checker-eligibility-checklist-title">{m.checkerChecklistTitle}</h3>
        <ul className="member-prereq-list">
          <li>
            <strong>✓ {m.checkKycVerifiedItem}</strong>
            <span>
              {kycDocuments.map((doc) => `${documentLabel(copy, doc.type)} (${doc.maskedReference || doc.fileName})`).join(' · ')}
            </span>
          </li>
          <li>
            <strong>{value.membershipSummary.ageEligible ? '✓' : '!'} {m.checkAgeItem}</strong>
            <span>
              {value.membershipSummary.applicantAge ?? '—'} {m.yearsSuffix} / {value.membershipSummary.minimumAge ?? '—'} {m.yearsSuffix}
            </span>
          </li>
          <li>
            <strong>✓ {m.checkShareTermsItem}</strong>
            <span>
              {m.admissionShares}: {value.membershipSummary.membershipSharesRequired} {m.sharesCountSuffix} · {m.additionalRequiredShares}: {value.membershipSummary.additionalRequiredShares} {m.sharesCountSuffix}
            </span>
          </li>
          <li>
            <strong>✓ {m.checkNomineeItem}</strong>
            <span>
              {value.data.membership?.nominees?.length
                ? value.data.membership.nominees.map((nominee) => `${nominee.name} (${nominee.sharePct}%)`).join(', ')
                : m.checkNomineeDeferred}
            </span>
          </li>
        </ul>
      </section>
      <Summary value={value} copy={copy} />
      {value.documents.filter((doc) => doc.requirement === 'nominee').map((doc) => <a key={doc.id} href={caseDocumentHref(branch, value.id, value.revision.id, doc.id, true)}>{copy.customerDownloadNomineeProof}</a>)}
    </>}
    {isDuplicate && <p>{m.blocking}</p>}
    <Field label={copy.notesLabel}><textarea className="form-control" value={remarks} maxLength={300}
      onChange={(event) => setRemarks(event.target.value)} aria-describedby="membership-notes-help" /></Field>
    <small id="membership-notes-help">{copy.wp28ReturnReasonRequired}</small>
    {isDuplicate && <ul className="member-records">{value.screening.candidates.map((candidate) => <li key={candidate.id}>
      <div><strong>{candidate.maskedName}</strong><small>{candidate.customerCode} · {candidate.maskedPhone}</small>
        <small>{[...new Set(candidate.reasons.map((reason) => reason.includes('NAME') ? m.matchName : reason.includes('PHONE') ? m.matchContact : m.matchIdentity))].join(' · ')}</small>
      </div><span className="workspace-row-actions">{(['NOT_DUPLICATE', 'REJECT_DUPLICATE'] as const).map((outcome) => <button key={outcome}
        type="button" className="btn btn-secondary" disabled={!canAct}
        onClick={() => void send('resolveDuplicate', { revisionId: value.revision.id, screeningId: value.screening.id,
          candidateId: candidate.id, outcome, remarks })}>{outcome === 'NOT_DUPLICATE' ? m.distinct : m.duplicate}</button>)}</span>
    </li>)}</ul>}
    {isKyc && <fieldset className="member-checks"><legend>{m.affected}</legend>
      {onboardingSteps.slice(0, 5).map((step) => <label key={step} className="member-check">
        <input type="checkbox" checked={affected.includes(step)}
          onChange={(event) => setAffected(event.target.checked ? [...affected, step] : affected.filter((item) => item !== step))} />{m[step]}
      </label>)}
    </fieldset>}
    {!isDuplicate && <div className="member-footer">
      <button type="button" className="btn btn-secondary" disabled={!canAct || (isKyc && !affected.length)} onClick={() => void (isKyc ? runKyc('return') : runMembership('return'))}>{copy.wp28ReturnToMakerBtn}</button>
      <button type="button" className="btn btn-secondary" disabled={!canAct || (isKyc && !affected.length)} onClick={() => void (isKyc ? runKyc('reject') : runMembership('reject'))}>{copy.rejectButton}</button>
      <button type="button" className="btn btn-primary" disabled={!canAct || value.stalePolicy ||
        (isKyc ? !complete || !value.completeness.documents : !task || task.expired || !task.canResume)}
        onClick={() => void (isKyc ? runKyc('verify') : runMembership('admit'))}>{isKyc ? m.verify : m.admit}</button>
    </div>}
  </div>;
}

export default function OnboardingCase({ value, copy, branch, scope, language, requestedStep, review, introducer, access }: {
  value: Case; copy: Labels; branch: string; scope: string; language: string; requestedStep?: string; review: boolean; introducer?: string;
  access: 'maker' | 'checker' | null;
}) {
  const router = useRouter();
  const action = useOnboardingAction(copy, branch);
  const [confirmedStage, setConfirmedStage] = useState<string | null>(null);
  const [pendingVersion, setPendingVersion] = useState<number | null>(null);
  const [wizardOpen, setWizardOpen] = useState<boolean>(
    () => Boolean(value.editor && !value.data.personal?.name && !requestedStep),
  );
  const m = copy.memberOnboarding;
  const dates = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
  const found = onboardingSteps.find((step) => step === requestedStep);
  const step = found ?? onboardingSteps.find((id) => id !== 'submit' && !value.completeness[id]) ?? 'submit';
  function navigate(next?: OnboardingStep) {
    router.push(membersHref(scope, { view: review ? 'review' : 'case', caseId: value.id, step: next ?? '' }));
  }
  const send: Send = async (command, input, file, skipRefresh) => {
    const sentVersion = value.version;
    const result = await action.send({ ...(command === 'upload' ? {} : { command }), caseId: value.id, version: value.version, ...input }, file);
    if (result) {
      if ((command === 'reviewMembership' || command === 'activateMembership') && result.stage) {
        setConfirmedStage(result.stage);
      }
      if (!skipRefresh) {
        setPendingVersion(sentVersion);
        router.refresh();
      }
    }
    return !!result;
  };
  const isBusy = action.busy || pendingVersion === value.version;
  const reviewed = !!value.reviewer && (
    review ||
    ['DUPLICATE_REVIEW_REQUIRED', 'KYC_REVIEW_REQUIRED', 'MEMBERSHIP_REVIEW_REQUIRED', 'SHARE_SUBSCRIPTION_PENDING', 'SHARE_PAYMENT_PENDING', 'SHARE_ALLOTMENT_PENDING', 'ACTIVATION_PENDING'].includes(value.stage)
  );

  const timelineSteps: StepTimelineItem[] = onboardingSteps.map((id) => ({
    id,
    label: m[id],
    icon: stepIcon(id),
    done: id !== 'submit' && Boolean(value.completeness[id]),
    active: id === step,
    onSelect: () => navigate(id),
  }));
  const completedStepsCount = onboardingSteps.filter((id) => id !== 'submit' && value.completeness[id]).length;
  const progressPct = Math.round((completedStepsCount / onboardingSteps.length) * 100);
  const stepPositionLabel = `${copy.uiStepLabel} ${onboardingSteps.indexOf(step) + 1} ${copy.uiOf} ${onboardingSteps.length}`;

  function renderStepBody() {
    return (
      <>
        {!value.policy && !['personal', 'contact'].includes(step) && (
          <InlineNotice tone="warning" message={m.policyBlock} />
        )}
        {['personal', 'contact', 'membership'].includes(step) && (
          <Fields
            key={step + value.revision.id}
            value={value}
            step={step}
            copy={copy}
            language={language}
            scope={scope}
            introducer={introducer}
            send={send}
            busy={action.busy}
            navigate={navigate}
          />
        )}
        {step === 'membership' && !!value.data.membership?.nominees?.length && (
          <DocumentUpload
            key={value.documents.find((doc) => doc.requirement === 'nominee')?.evidenceId ?? 'nominee'}
            value={value}
            requirement={{ key: 'nominee', types: ['NOMINEE_PROOF'], required: true }}
            copy={copy}
            branch={branch}
            send={send}
            busy={action.busy}
          />
        )}
        {step === 'documents' && (
          <>
            <InlineNotice tone="info" message={m.trainingOnly} />
            {value.policy?.documents.map((slot) => (
              <DocumentUpload
                key={slot.key + ':' + (value.documents.find((doc) => doc.requirement === slot.key)?.evidenceId ?? '')}
                value={value}
                requirement={slot}
                copy={copy}
                branch={branch}
                send={send}
                busy={action.busy}
              />
            ))}
            <div className="member-footer">
              <button className="btn btn-secondary" type="button" onClick={() => navigate('contact')}>{m.back}</button>
              <button
                className="btn btn-primary"
                type="button"
                disabled={action.busy || !value.completeness.documents}
                onClick={async () => { if (await send('screen', undefined, undefined, true)) navigate('duplicates'); }}
              >
                {m.continue}
              </button>
            </div>
          </>
        )}
        {step === 'duplicates' && (
          <>
            <p>{duplicateLabel(copy, value.screening.status)}</p>
            <ul className="member-records">
              {value.screening.candidates.map((candidate) => (
                <li key={candidate.id}>{candidate.maskedName} · {candidate.customerCode}</li>
              ))}
            </ul>
            <div className="member-footer">
              <button className="btn btn-secondary" type="button" onClick={() => navigate('documents')}>{m.back}</button>
              <button className="btn btn-secondary" type="button" disabled={action.busy} onClick={() => void send('screen')}>{m.screen}</button>
              <button className="btn btn-primary" type="button" disabled={action.busy || !value.completeness.duplicates} onClick={() => navigate('membership')}>
                {m.continue}
              </button>
            </div>
          </>
        )}
        {step === 'submit' && (
          <>
            <Summary value={value} copy={copy} edit={navigate} />
            {!value.submitReady && (
              <InlineNotice
                tone="warning"
                message={!value.completeness.documents ? m.missing : value.kind === 'ADMISSION' && !value.membershipSummary.ageEligible ? m.ageError : m.invalid}
              />
            )}
            {value.submitReady && <InlineNotice tone="info" message={m.waiting} />}
            <div className="member-footer">
              <button className="btn btn-secondary" type="button" onClick={() => navigate('membership')}>{m.back}</button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={action.busy || !value.submitReady}
                onClick={() => void send('submit')}
              >
                {copy.wp28SubmitForReviewBtn}
              </button>
            </div>
          </>
        )}
      </>
    );
  }

  return (
    <div className="workspace-stack">
      <PageHeader
        variant="banner"
        size="sm"
        title={value.data.personal?.name || value.reference}
        subtitle={`${value.reference}${value.customerRef ? ` · ${value.customerRef}` : ''} · ${copy.versionLabel} ${value.revision.number}`}
        scope={(
          <div className="workspace-row-actions">
            <StatusBadge status={access ?? 'readonly'} label={access === 'maker' ? copy.customerMaker : access === 'checker' ? copy.customerChecker : copy.readOnlySandbox} tone="neutral" />
            <StatusBadge status={value.stage} label={stageLabel(copy, value.stage)} tone="info" />
          </div>
        )}
        actions={(
          <>
            {value.editor && (
              <ActionButton type="button" variant="primary-pill" size="md" icon="auto_awesome" onClick={() => setWizardOpen(true)}>
                {m.openWizardBtn}
              </ActionButton>
            )}
            <ActionLink href={membersHref(scope, { tab: review ? 'review' : 'cases' })} variant="outline-pill" size="md" icon="arrow_back">
              {review ? m.reviewQueue : copy.customerNavMembers}
            </ActionLink>
          </>
        )}
      />

      <OnboardingError message={action.error}>
        <button type="button" className="btn btn-secondary" onClick={() => router.refresh()}>{m.refresh}</button>
      </OnboardingError>

      {confirmedStage && confirmedStage === value.stage && ['SHARE_SUBSCRIPTION_PENDING', 'ADMITTED'].includes(value.stage) && (
        <InlineNotice
          tone="success"
          message={`${m.approvalConfirmedTitle}: ${value.stage === 'ADMITTED' ? m.memberActivatedMsg : m.applicationApprovedMsg}`}
        />
      )}

      <div className="member-live" role="status">{isBusy ? m.busy : stageLabel(copy, value.stage)}</div>

      {value.editor && (
        <>
          <StepTimeline
            variant="horizontal-stepper"
            size="md"
            tone="primary"
            ariaLabel={m.onboarding}
            steps={timelineSteps}
          />

          <div className="nidhi-onboarding-layout">
            <PanelCard
              variant="elevated"
              size="lg"
              icon={stepIcon(step)}
              iconTone="primary"
              title={m[step]}
              subtitle={stepTip(copy, step)}
            >
              <div aria-busy={action.busy} className="workspace-stack">
                {!wizardOpen ? renderStepBody() : (
                  <InlineNotice tone="info" message={m.wizardPopupSubtitle} />
                )}
              </div>
              <div className="member-footer">
                <ActionButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon="close"
                  disabled={action.busy}
                  onClick={async () => {
                    if (window.confirm(m.cancel) && await send('cancel')) router.push(membersHref(scope, { tab: 'cases' }));
                  }}
                >
                  {m.cancel}
                </ActionButton>
              </div>
            </PanelCard>

            <PanelCard variant="tinted" size="md" icon="description" iconTone="primary" title={m.onboarding} subtitle={m.status}>
              <div className="nidhi-onboarding-sidebar-card">
                <div className="nidhi-onboarding-sidebar-card__hero">
                  <ProgressCircle value={progressPct} label={stepPositionLabel} sublabel={m[step]} size="md" tone="primary" />
                </div>

                <Definition fields={[
                  [copy.statusLabel, stageLabel(copy, value.stage)],
                  [copy.customerRequestedByLabel, value.owner],
                  [copy.createdAtLabel, dates.format(new Date(value.updatedAt))],
                ]} />

                <ul className="nidhi-onboarding-highlights">
                  <li><span className="material-icons-outlined" aria-hidden="true">check_circle</span><span>{m.sidebarHighlightCompliant}</span></li>
                  <li><span className="material-icons-outlined" aria-hidden="true">check_circle</span><span>{m.sidebarHighlightKyc}</span></li>
                  <li><span className="material-icons-outlined" aria-hidden="true">check_circle</span><span>{m.sidebarHighlightAudit}</span></li>
                </ul>

                <div className="nidhi-onboarding-help-box">
                  <div className="nidhi-onboarding-help-box__head">
                    <span className="material-icons-outlined" aria-hidden="true">support_agent</span>
                    <span>{m.needHelpTitle}</span>
                  </div>
                  <p>{m.needHelpBody}</p>
                  <ActionButton type="button" variant="outline-pill" size="sm" icon="auto_awesome" onClick={() => setWizardOpen(true)}>
                    {m.openWizardBtn}
                  </ActionButton>
                </div>
              </div>
            </PanelCard>
          </div>

          <ModalDialog
            open={wizardOpen}
            onClose={() => setWizardOpen(false)}
            variant="wizard"
            size="lg"
            icon="auto_awesome"
            title={m.wizardPopupTitle}
            subtitle={m.wizardPopupSubtitle}
            closeLabel={copy.uiClose}
            footer={(
              <>
                <span className="nidhi-modal__subtitle">{`${copy.uiStepLabel} ${onboardingSteps.indexOf(step) + 1} ${copy.uiOf} ${onboardingSteps.length} · ${progressPct}%`}</span>
                <ActionButton type="button" variant="outline-pill" size="sm" onClick={() => setWizardOpen(false)}>
                  {m.closeWizardBtn}
                </ActionButton>
              </>
            )}
          >
            <StepTimeline
              variant="horizontal-stepper"
              size="md"
              tone="primary"
              ariaLabel={m.wizardPopupTitle}
              steps={timelineSteps}
            />
            <div className="nidhi-setup-wizard-full">
              <PanelCard
                variant="elevated"
                size="lg"
                icon={stepIcon(step)}
                iconTone="primary"
                title={m[step]}
                subtitle={stepTip(copy, step)}
              >
                <div aria-busy={action.busy} className="workspace-stack">
                  <InlineNotice tone="info" message={stepTip(copy, step)} />
                  {renderStepBody()}
                </div>
              </PanelCard>
            </div>
          </ModalDialog>
        </>
      )}
    {!value.editor && <>
      <MemberLifecyclePanel lifecycle={value.lifecycle} copy={copy} memberReference={value.member?.reference} />
      <section className="card workspace-panel member-status">
      {reviewed ? <>
        <Checker key={value.revision.id + value.stage} value={value} copy={copy} branch={branch} language={language} send={send} busy={isBusy} />
        {value.stage !== 'MEMBERSHIP_REVIEW_REQUIRED' && <details><summary>{m.submit}</summary><Summary value={value} copy={copy} /></details>}
      </> : <>
        <h2>{m.status}</h2>
        <p>{stageLabel(copy, value.stage)}{value.owner && ' · ' + value.owner}</p>
        {value.stage === 'KYC_REVIEW_REQUIRED' && <p className="member-note">{m.makerWaitingKyc}</p>}
        {value.stage === 'MEMBERSHIP_REVIEW_REQUIRED' && <p className="member-note">{m.makerWaitingMembership}</p>}
        {value.stage === 'ACTIVATION_PENDING' && <p className="member-note">{m.makerWaitingActivation}</p>}
        {value.stage === 'SHARE_SUBSCRIPTION_PENDING' && (
          <div className="workspace-alert">
            <p>{m.applicationApprovedMsg}</p>
          </div>
        )}
        {['SHARE_SUBSCRIPTION_PENDING', 'SHARE_PAYMENT_PENDING', 'SHARE_ALLOTMENT_PENDING', 'ACTIVATION_PENDING'].includes(value.stage) && (
          <AdmissionShareTracker value={value} copy={copy} branch={branch} language={language} send={send} busy={isBusy} reviewer={false} />
        )}
        {value.stage === 'ADMITTED' && value.member?.status === 'approved' && (
          <div className="member-document">
            <div className="member-row-heading">
              <h3>{m.approvalConfirmedTitle}</h3>
              <span className="badge badge-approved">{value.member.reference}</span>
            </div>
            <p className="member-note">{m.memberActivatedMsg}</p>
            <div className="workspace-row-actions">
              <Link className="btn btn-primary" href={membersHref(scope, { view: 'profile', memberId: value.member.id })}>{m.profile}</Link>
              {access === 'maker' && (
                <Link
                  className="btn btn-secondary"
                  href={`${NIDHI_CUSTOMER_SHARES_PATH}?branch=${encodeURIComponent(branch)}&lang=${encodeURIComponent(language)}&member=${encodeURIComponent(value.member.id)}`}
                >
                  {m.purchaseShares}
                </Link>
              )}
            </div>
          </div>
        )}
        {value.canReopen && <button className="btn btn-primary" type="button" disabled={isBusy} onClick={async () => { if (await send('reopen')) navigate(); }}>{m.reopen}</button>}
        {value.canPrepare && <button className="btn btn-primary" type="button" disabled={isBusy || value.stalePolicy} onClick={() => void send('prepareMembership')}>{m.prepare}</button>}
        {value.canPrepareNominees && <button type="button" className="btn btn-primary" disabled={isBusy} onClick={() => void send('prepareNominees')}>{copy.customerProposeNomineesBtn}</button>}
        {value.nominationReview && value.nominationReview.status !== 'NOT_APPLICABLE' && (
          <OnboardingNominationReview
            value={value}
            copy={copy}
            branch={branch}
            scope={scope}
            send={send}
            busy={isBusy}
          />
        )}
        <details open={value.stage === 'RETURNED'}><summary>{m.submit}</summary><Summary value={value} copy={copy} /></details>
    </>}
    </section>
      {reviewed && value.nominationReview && value.nominationReview.status !== 'NOT_APPLICABLE' && (
        <OnboardingNominationReview
          value={value}
          copy={copy}
          branch={branch}
          scope={scope}
          send={send}
          busy={isBusy}
        />
      )}
    </>}
    {value.timeline.length > 0 && <section className="card workspace-panel member-status">
      <h2>{m.timeline}</h2>
      <ol className="member-records">
        {value.timeline.map((item, index) => <li key={index}>
          <div><strong>{timelineLabel(copy, item.action)}</strong><small>{dates.format(new Date(item.date))}{item.actor && ' · ' + item.actor}</small></div>
          {item.remarks && <p>{item.remarks}</p>}
        </li>)}
      </ol>
    </section>}
  </div>
  );
}

function timelineLabel(copy: Labels, action: string) {
  const m = copy.memberOnboarding;
  const actions: Record<string, string> = {
    STARTED: m.draft, DOCUMENT_UPLOADED: m.attach, DUPLICATE_SCREENED: m.screen, SUBMITTED: copy.wp28StageSubmitted,
    DUPLICATE_RESOLVED: m.cleared, KYC_RETURNED: copy.wp28StageReturned, KYC_REJECTED: copy.wp28StageRejected,
    REOPENED: m.reopen, KYC_VERIFIED: m.kycComplete, MEMBERSHIP_SUBMITTED: m.memberReview,
    MEMBERSHIP_APPLICATION_APPROVED: m.stageShareSubscriptionPending,
    ADMISSION_SHARE_REQUESTED: m.stageSharePaymentPending,
    ADMISSION_SHARE_PAYMENT_CONFIRMED: m.stageShareAllotmentPending,
    ADMISSION_SHARES_ALLOTTED: m.stageActivationPending,
    MEMBERSHIP_ADMITTED: m.admitted, MEMBERSHIP_RETURNED: copy.wp28StageReturned, MEMBERSHIP_REJECTED: copy.wp28StageRejected,
    CANCELLED: copy.wp28StageCancelled, NOMINEES_SUBMITTED: copy.customerProposeNomineesBtn,
    NOMINEES_VERIFIED: copy.customerVerifyNomineesBtn, NOMINEES_RETURNED: copy.wp28ReturnToMakerBtn,
    NOMINEES_REJECTED: copy.rejectButton,
  };
  return actions[action] ?? m.timeline;
}
