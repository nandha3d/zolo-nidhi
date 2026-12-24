'use client';

import { formRequestKey } from '@/components/nidhi/workflow/requestKey';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { InlineNotice, MetricStrip, PageHeader, type MetricItem } from '@/components/nidhi/ui';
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
    paymentRef: string; targetRef: string; amount: string; receiptRef: string | null;
    status: 'PENDING_SANDBOX_COLLECTION' | 'SETTLED_SANDBOX' | 'REVERSED';
  }[];
};

export default function MemberPortalClient({
  copy,
  data,
  readOnly,
  paymentsAllowed,
  statementsAllowed,
}: {
  copy: typeof en.nidhi;
  data: PortalOverview;
  readOnly: boolean;
  paymentsAllowed: boolean;
  statementsAllowed: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string } | null>(null);
  const [paymentRef, setPaymentRef] = useState<string | null>(null);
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
  const payableLoans = data.loans.filter(({ status }) => ['active', 'overdue'].includes(status));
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

  async function postMember(payload: Record<string, unknown>, successMsg: string) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(NIDHI_MEMBER_PORTAL_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(payload.command === 'initiatePayment' ? copy.readError : json?.error || copy.readError);
      setNotice({ error: false, message: successMsg });
      router.refresh();
      return true;
    } catch (err) {
      setNotice({ error: true, message: err instanceof Error ? err.message : copy.readError });
      return false;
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
    const queued = await postMember({
      command: 'initiatePayment', paymentRef: reference,
      targetRef: String(fields.get('targetRef') ?? ''), amount: String(fields.get('amount') ?? ''),
    }, copy.memberPaymentPending);
    if (queued) {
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
    const saved = await postMember(
      {
        command: 'submitServiceRequest',
        requestId: formRequestKey(form),
        kind: String(fd.get('kind') ?? 'STATEMENT_COPY'),
        details: String(fd.get('details') ?? '').trim(),
      },
      copy.memberServiceRequestAction,
    );
    if (saved) form.reset();
  }

  async function handleGrievance(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const saved = await postMember(
      {
        command: 'submitGrievance',
        caseId: formRequestKey(form),
        category: String(fd.get('category') ?? 'SERVICE'),
        description: String(fd.get('description') ?? '').trim(),
        consentGiven: true,
      },
      copy.memberGrievanceAction,
    );
    if (saved) form.reset();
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
                    <td data-label={amountLabel}>{d.contractedAmount}</td>
                    <td data-label={statusLabel}>{d.status}</td>
                    {statementsAllowed && statementLink('deposit', d.id, d.accountNumber)}
                  </tr>
                ))}
                {data.savingsAccounts.map((s) => (
                  <tr key={s.accountNumber}>
                    <td data-label={accountLabel}><code>{s.accountNumber}</code></td>
                    <td data-label={typeLabel}>{copy.memberSavingsLabel}</td>
                    <td data-label={amountLabel}>{s.availableBalance}</td>
                    <td data-label={statusLabel}>{s.status}</td>
                    {statementsAllowed && statementLink('savings', s.accountNumber, s.accountNumber)}
                  </tr>
                ))}
                {data.loans.map((l) => (
                  <tr key={l.id}>
                    <td data-label={accountLabel}><code>{l.loanCode}</code></td>
                    <td data-label={typeLabel}>{copy.securedLoansWorkbench}</td>
                    <td data-label={amountLabel}>{l.outstanding}</td>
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
              <span>Type</span>
              <select name="kind" className="form-control" defaultValue="STATEMENT_COPY">
                <option value="STATEMENT_COPY">STATEMENT_COPY</option>
                <option value="SHARE_CERTIFICATE_COPY">SHARE_CERTIFICATE_COPY</option>
                <option value="SHARE_TRANSFER_REQUEST">SHARE_TRANSFER_REQUEST</option>
                <option value="CONTACT_UPDATE">CONTACT_UPDATE</option>
                <option value="NOMINEE_CHANGE">NOMINEE_CHANGE</option>
                <option value="CLOSURE_REQUEST">CLOSURE_REQUEST</option>
              </select>
            </label>
            <label className="workspace-field workspace-field--full">
              <span>Details</span>
              <input name="details" className="form-control" required placeholder="Request details..." />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {copy.memberServiceRequestAction}
            </button>
          </form>

          <form method="post" className="workspace-form-grid" onSubmit={handleGrievance}>
            <label className="workspace-field">
              <span>Category</span>
              <select name="category" className="form-control" defaultValue="SERVICE">
                <option value="SERVICE">SERVICE</option>
                <option value="STATEMENT">STATEMENT</option>
                <option value="PAYMENT">PAYMENT</option>
                <option value="PRIVACY">PRIVACY</option>
              </select>
            </label>
            <label className="workspace-field workspace-field--full">
              <span>Description</span>
              <input name="description" className="form-control" required placeholder="Describe issue..." />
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
              { id: 'nominal', label: copy.customerShareNominalValue, value: myShares.nominalValue ?? '—', icon: 'currency_rupee' },
              { id: 'paidUp', label: copy.memberAccountAmountLabel, value: myShares.paidUpNominal ?? '—', icon: 'account_balance' },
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
          {data.payments.length > 0 && (
            <ul className="workspace-stack">
              {data.payments.map((payment) => (
                <li key={payment.paymentRef}>
                  {payment.targetRef} · {payment.amount} · {payment.receiptRef ?? payment.paymentRef} · {
                    payment.status === 'SETTLED_SANDBOX' ? copy.memberPaymentSettled
                      : payment.status === 'REVERSED' ? copy.memberPaymentReversed : copy.memberPaymentPending
                  }
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
