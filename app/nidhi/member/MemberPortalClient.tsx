'use client';

import { formRequestKey } from '@/components/nidhi/workflow/requestKey';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { InlineNotice, MetricStrip, PageHeader, type MetricItem } from '@/components/nidhi/ui';
import { workspaceFormats, type DisplayPreferences } from '@/lib/nidhi/workspaceDisplay';
import type { en } from '@/i18n/en';
import { NIDHI_MEMBER_PORTAL_API_PATH, NIDHI_MEMBER_PORTAL_LOGIN_PATH } from '@/lib/nidhi/edition';

type PortalOverview = {
  asOf: string;
  member: {
    id: string;
    memberNumber: string;
    name: string;
    customerCode: string;
    phone: string;
    membershipStatus: string;
  };
  deposits: { id: string; accountNumber: string; kind: string; status: string; contractedAmount: string; maturityDate: string }[];
  loans: { id: string; loanCode: string; principal: string; outstanding: string; status: string }[];
  savingsAccounts: { accountNumber: string; availableBalance: string; status: string }[];
  serviceRequests: { requestId: string; kind: string; status: string; createdAt: string }[];
  grievances: { caseId: string; category: string; description: string; status: string }[];
  payments: {
    paymentRef: string;
    targetRef: string;
    amount: string;
    receiptRef: string | null;
    generation?: 'LOAN_V2';
    quoteDigest?: string;
    expiresAt?: string;
    businessDate?: string;
    status: 'PENDING_SANDBOX_COLLECTION' | 'PENDING_V2_EVIDENCE' | 'SETTLED_SANDBOX' | 'REVERSED';
  }[];
};

type V2QuoteMetadata = {
  paymentRef: string;
  targetRef: string;
  amount: string;
  quoteDigest: string;
  expiresAt: string;
  businessDate: string;
  receiptRef: string | null;
  status: string;
};

function resolvePortalPaymentError(code: string | undefined, copy: typeof en.nidhi): string {
  if (!code) return copy.readError;
  if (code === 'NIDHI_MEMBER_V2_PAYMENT_CHANNEL_DISABLED') return copy.mpV2ChannelDisabled;
  if (code === 'NIDHI_MEMBER_PAYMENT_CHANNEL_DISABLED') return copy.lv2ErrChannelDisabled;
  if (code === 'NIDHI_MEMBER_PAYMENT_REPLAY_CONFLICT' || code === 'NIDHI_PAYMENT_INTENT_IDEMPOTENCY_CONFLICT') {
    return copy.lv2ErrIntentConflict;
  }
  if (code === 'NIDHI_PAYMENT_EVIDENCE_CONFLICT') return copy.lv2ErrEvidenceConflict;
  if (code.startsWith('NIDHI_CASH_POLICY_')) return copy.lv2ErrCashPolicyBlocked;
  return code;
}

export default function MemberPortalClient({
  copy,
  data,
  readOnly,
  paymentsAllowed,
  statementsAllowed,
  preferences,
}: {
  copy: typeof en.nidhi;
  data: PortalOverview;
  readOnly: boolean;
  paymentsAllowed: boolean;
  statementsAllowed: boolean;
  preferences?: DisplayPreferences;
}) {
  const router = useRouter();
  const displayAmount = preferences ? workspaceFormats(preferences.language, preferences).amount : (amount: string) => amount;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string } | null>(null);
  const [paymentRef, setPaymentRef] = useState<string | null>(null);
  const [v2Quote, setV2Quote] = useState<V2QuoteMetadata | null>(null);
  const [myShares, setMyShares] = useState<{
    memberNumber: string;
    shareCount: number;
    nominalValue: string | null;
    paidUpNominal: string | null;
    certificates: Array<{ serialNumber: string; range: string; shareCount: number; status: string; issuedAt: string }>;
    dividends: Array<{ id: string; periodCutoff: string; grossAmount: string; taxAmount: string; netAmount: string; status: string }>;
  } | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`${NIDHI_MEMBER_PORTAL_API_PATH}?view=shares`)
      .then((res) => res.ok ? res.json() : null)
      .then((json) => { if (active && json?.data) setMyShares(json.data); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);
  const payableLoans = data.loans.filter(({ status }) => ['active', 'overdue', 'npa'].includes(status));
  const accountLabel = copy.customerTargetAccountLabel;
  const typeLabel = copy.collectionTargetTypeLabel;
  const amountLabel = copy.memberAccountAmountLabel;
  const statusLabel = copy.statusLabel;

  function statementLink(statement: 'deposit' | 'loan' | 'savings', accountId: string, accountLabel: string) {
    const params = new URLSearchParams({ statement, accountId });
    return (
      <td data-label={copy.customerActionsLabel}>
        <a className="btn btn-secondary btn-sm" aria-label={`${copy.memberDownloadStatement} · ${accountLabel}`}
          href={`${NIDHI_MEMBER_PORTAL_API_PATH}?${params}`}>
          {copy.memberDownloadStatement}
        </a>
      </td>
    );
  }

  const metrics: MetricItem[] = [
    { id: 'deposits', label: copy.deposits, value: String(data.deposits.length), icon: 'savings' },
    { id: 'loans', label: copy.securedLoansWorkbench, value: String(data.loans.length), icon: 'account_balance_wallet' },
    { id: 'savings', label: copy.memberSavingsLabel, value: String(data.savingsAccounts.length), icon: 'account_balance' },
    { id: 'requests', label: copy.memberServiceRequestAction, value: String(data.serviceRequests.length), icon: 'assignment' },
  ];

  async function postMember(payload: Record<string, unknown>, successMsg: string): Promise<{ ok: boolean; data?: Record<string, unknown> }> {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(NIDHI_MEMBER_PORTAL_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const message = payload.command === 'initiatePayment'
          ? resolvePortalPaymentError(typeof json?.error === 'string' ? json.error : undefined, copy)
          : (typeof json?.error === 'string' ? json.error : copy.readError);
        throw new Error(message);
      }
      setNotice({ error: false, message: successMsg });
      router.refresh();
      return { ok: true, data: (json?.data as Record<string, unknown>) ?? undefined };
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
      return { ok: false };
    } finally {
      setBusy(false);
    }
  }

  async function handlePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const reference = paymentRef ?? crypto.randomUUID();
    setPaymentRef(reference);
    setV2Quote(null);
    const result = await postMember({
      command: 'initiatePayment', paymentRef: reference,
      targetRef: String(fields.get('targetRef') ?? ''), amount: String(fields.get('amount') ?? ''),
    }, copy.memberPaymentPending);
    if (result.ok) {
      const resData = result.data;
      if (resData?.generation === 'LOAN_V2' && typeof resData.quoteDigest === 'string' && typeof resData.expiresAt === 'string') {
        setV2Quote({
          paymentRef: String(resData.paymentRef ?? reference),
          targetRef: String(resData.targetRef ?? ''),
          amount: String(resData.amount ?? ''),
          quoteDigest: resData.quoteDigest,
          expiresAt: resData.expiresAt,
          businessDate: String(resData.businessDate ?? ''),
          receiptRef: typeof resData.receiptRef === 'string' ? resData.receiptRef : null,
          status: String(resData.status ?? 'PENDING_V2_EVIDENCE'),
        });
      }
      setPaymentRef(null);
      form.reset();
    }
  }

  async function handleLogout() {
    await postMember({ command: 'logout' }, copy.memberLogoutAction);
    router.push(NIDHI_MEMBER_PORTAL_LOGIN_PATH);
  }

  async function handleRequest(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const result = await postMember(
      {
        command: 'submitServiceRequest',
        requestId: formRequestKey(form),
        kind: String(fd.get('kind') ?? 'STATEMENT_COPY'),
        details: String(fd.get('details') ?? '').trim(),
      },
      copy.memberServiceRequestAction,
    );
    if (result.ok) form.reset();
  }

  async function handleGrievance(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const result = await postMember(
      {
        command: 'submitGrievance',
        caseId: formRequestKey(form),
        category: String(fd.get('category') ?? 'SERVICE'),
        description: String(fd.get('description') ?? '').trim(),
        consentGiven: true,
      },
      copy.memberGrievanceAction,
    );
    if (result.ok) form.reset();
  }

  return (
    <div className="workspace-stack">
      <PageHeader
        as="h1"
        title={`${copy.memberPortalTitle} · ${data.member.memberNumber}`}
        subtitle={`${data.member.name} · ${copy.uiAsOfLabel} ${data.asOf.slice(0, 10)}`}
        actions={
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void handleLogout()}>
            {copy.memberLogoutAction}
          </button>
        }
      />

      {notice && <InlineNotice tone={notice.error ? 'danger' : 'success'} message={notice.message} />}
      <MetricStrip items={metrics} ariaLabel={copy.memberPortalTitle} />

      <div className="workspace-grid-2">
        <section className="card workspace-panel">
          <div className="card-header">
            <h2>{copy.deposits} &amp; {copy.securedLoansWorkbench}</h2>
          </div>
          <div className="table-container workspace-subtable">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{accountLabel}</th>
                  <th scope="col">{typeLabel}</th>
                  <th scope="col">{amountLabel}</th>
                  <th scope="col">{statusLabel}</th>
                  {statementsAllowed && <th scope="col">{copy.customerActionsLabel}</th>}
                </tr>
              </thead>
              <tbody>
                {data.deposits.map((d) => (
                  <tr key={d.id}>
                    <td data-label={accountLabel}><code>{d.accountNumber}</code></td>
                    <td data-label={typeLabel}>{d.kind}</td>
                    <td data-label={amountLabel}>{displayAmount(d.contractedAmount)}</td>
                    <td data-label={statusLabel}>{d.status}</td>
                    {statementsAllowed && statementLink('deposit', d.id, d.accountNumber)}
                  </tr>
                ))}
                {data.savingsAccounts.map((s) => (
                  <tr key={s.accountNumber}>
                    <td data-label={accountLabel}><code>{s.accountNumber}</code></td>
                    <td data-label={typeLabel}>{copy.memberSavingsLabel}</td>
                    <td data-label={amountLabel}>{displayAmount(s.availableBalance)}</td>
                    <td data-label={statusLabel}>{s.status}</td>
                    {statementsAllowed && statementLink('savings', s.accountNumber, s.accountNumber)}
                  </tr>
                ))}
                {data.loans.map((l) => (
                  <tr key={l.id}>
                    <td data-label={accountLabel}><code>{l.loanCode}</code></td>
                    <td data-label={typeLabel}>{copy.securedLoansWorkbench}</td>
                    <td data-label={amountLabel}>{displayAmount(l.outstanding)}</td>
                    <td data-label={statusLabel}>{l.status}</td>
                    {statementsAllowed && statementLink('loan', l.id, l.loanCode)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {!readOnly && <section className="card workspace-panel">
          <div className="card-header">
            <h2>{copy.memberServiceRequestAction} &amp; {copy.memberGrievanceAction}</h2>
          </div>
          <form method="post" className="workspace-form-grid" onSubmit={handleRequest}>
            <label className="workspace-field">
              <span>{copy.mpFieldType}</span>
              <select name="kind" className="form-control" defaultValue="STATEMENT_COPY">
                <option value="STATEMENT_COPY">{copy.mpRequestTypeStatement}</option>
                <option value="SHARE_CERTIFICATE_COPY">{copy.customerCertificateLabel}</option>
                <option value="SHARE_TRANSFER_REQUEST">{copy.caMemberMySharesTitle}</option>
                <option value="CONTACT_UPDATE">{copy.mpRequestTypeAddress}</option>
                <option value="NOMINEE_CHANGE">{copy.mpRequestTypeNominee}</option>
                <option value="CLOSURE_REQUEST">{copy.mpRequestTypeOther}</option>
              </select>
            </label>
            <label className="workspace-field workspace-field--full">
              <span>{copy.mpFieldDetails}</span>
              <input name="details" className="form-control" required placeholder={copy.mpFieldDetailsPlaceholder} />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {copy.memberServiceRequestAction}
            </button>
          </form>

          <form method="post" className="workspace-form-grid" onSubmit={handleGrievance}>
            <label className="workspace-field">
              <span>{copy.mpFieldCategory}</span>
              <select name="category" className="form-control" defaultValue="SERVICE">
                <option value="SERVICE">{copy.mpGrievanceCatService}</option>
                <option value="STATEMENT">{copy.mpRequestTypeStatement}</option>
                <option value="PAYMENT">{copy.mpGrievanceCatPayment}</option>
                <option value="PRIVACY">{copy.mpGrievanceCatOther}</option>
              </select>
            </label>
            <label className="workspace-field workspace-field--full">
              <span>{copy.mpFieldDescription}</span>
              <input name="description" className="form-control" required placeholder={copy.mpFieldDescriptionPlaceholder} />
            </label>
            <button type="submit" className="btn btn-secondary" disabled={busy}>
              {copy.memberGrievanceAction}
            </button>
          </form>
        </section>}
      </div>
      {myShares && (
        <section className="card workspace-panel">
          <div className="card-header">
            <h2>{copy.caMemberMySharesTitle}</h2>
          </div>
          <MetricStrip
            size="sm"
            items={[
              { id: 'shareCount', label: copy.customerShareCountLabel, value: String(myShares.shareCount), icon: 'pie_chart' },
              { id: 'nominal', label: copy.customerShareNominalValue, value: myShares.nominalValue ? displayAmount(myShares.nominalValue) : '—', icon: 'currency_rupee' },
              { id: 'paidUp', label: copy.memberAccountAmountLabel, value: myShares.paidUpNominal ? displayAmount(myShares.paidUpNominal) : '—', icon: 'account_balance' },
            ]}
            ariaLabel={copy.caMemberMySharesTitle}
          />
          {myShares.certificates.length > 0 && (
            <div className="table-container workspace-subtable">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{copy.customerCertificateLabel}</th>
                    <th scope="col">{copy.customerShareCountLabel}</th>
                    <th scope="col">{statusLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {myShares.certificates.map((cert) => (
                    <tr key={cert.serialNumber}>
                      <td data-label={copy.customerCertificateLabel}><code>{cert.serialNumber}</code> ({cert.range})</td>
                      <td data-label={copy.customerShareCountLabel}>{cert.shareCount}</td>
                      <td data-label={statusLabel}>{cert.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {(data.payments.length > 0 || (paymentsAllowed && payableLoans.length > 0)) && (
        <section className="card workspace-panel">
          <div className="card-header"><h2>{copy.memberSandboxPayments}</h2></div>
          {paymentsAllowed && payableLoans.length > 0 && (
            <form method="post" className="workspace-form-grid" onSubmit={handlePayment}>
              <label className="workspace-field">
                <span>{copy.customerTargetAccountLabel}</span>
                <select name="targetRef" className="form-control" required>
                  {payableLoans.map((loan) => <option key={loan.id} value={loan.loanCode}>{loan.loanCode}</option>)}
                </select>
              </label>
              <label className="workspace-field">
                <span>{copy.customerCollectionAmountLabel}</span>
                <input name="amount" className="form-control" inputMode="decimal" required />
              </label>
              <button type="submit" className="btn btn-primary" disabled={busy}>{copy.memberPaymentAction}</button>
            </form>
          )}
          {v2Quote && (
            <div className="workspace-subtable workspace-stack">
              <InlineNotice tone="info" message={`${copy.mpV2QuoteTitle} · ${copy.mpV2PendingStatus}`} />
              <dl className="workspace-kv-list">
                <div><dt>{copy.mpV2PaymentRef}</dt><dd><code>{v2Quote.paymentRef}</code></dd></div>
                <div><dt>{copy.customerTargetAccountLabel}</dt><dd><code>{v2Quote.targetRef}</code></dd></div>
                <div><dt>{copy.memberAccountAmountLabel}</dt><dd>{v2Quote.amount}</dd></div>
                <div><dt>{copy.mpV2QuoteExpiry}</dt><dd>{v2Quote.expiresAt}</dd></div>
                <div><dt>{copy.mpV2FinalReceipt}</dt><dd>{v2Quote.receiptRef ?? copy.mpV2PendingStatus}</dd></div>
              </dl>
            </div>
          )}
          {data.payments.length > 0 && (
            <ul className="workspace-stack">
              {data.payments.map((payment) => (
                <li key={payment.paymentRef}>
                  {payment.targetRef} · {displayAmount(payment.amount)} · {payment.receiptRef ?? payment.paymentRef} · {
                    payment.status === 'SETTLED_SANDBOX'
                      ? (payment.generation === 'LOAN_V2' ? copy.mpV2FinalReceipt : copy.memberPaymentSettled)
                      : payment.status === 'REVERSED'
                        ? copy.memberPaymentReversed
                        : payment.status === 'PENDING_V2_EVIDENCE'
                          ? copy.mpV2PendingStatus
                          : copy.memberPaymentPending
                  }{payment.expiresAt ? ` · ${copy.mpV2QuoteExpiry}: ${payment.expiresAt}` : ''}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
