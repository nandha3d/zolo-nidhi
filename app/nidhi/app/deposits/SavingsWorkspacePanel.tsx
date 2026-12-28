'use client';

import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';
import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { StatusBadge } from '@/components/nidhi/ui';
import {
  type DepositCommandRunner,
  type DepositCopy,
  type DepositsWorkspaceData,
} from './depositTypes';

const noopSubscribe = () => () => {};

export default function SavingsWorkspacePanel({
  copy,
  businessDate,
  reviewerRole,
  data,
  busy,
  runCommand,
}: {
  copy: DepositCopy;
  language: string;
  businessDate: string;
  reviewerRole: 'maker' | 'checker' | null;
  data: DepositsWorkspaceData;
  busy: boolean;
  runCommand: DepositCommandRunner;
}) {
  const { amount: formatDepositInr } = useWorkspaceFormats();
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const d = copy.dep;
  const activeScheme = data.savingsSchemes.find((s) => s.enabled && s.status === 'ACTIVE') ?? data.savingsSchemes[0] ?? null;

  // Scheme Draft Form (P4-S17)
  const [schemeCode, setSchemeCode] = useState('sav-std-01');
  const [schemeName, setSchemeName] = useState('Member Regular Savings');
  const [annualRatePct, setAnnualRatePct] = useState('4.00');
  const [minOpeningBalance, setMinOpeningBalance] = useState('500.00');
  const [minMaintainedBalance, setMinMaintainedBalance] = useState('200.00');
  const [allowZeroOpening, setAllowZeroOpening] = useState(false);
  const [effectiveFrom, setEffectiveFrom] = useState(businessDate);
  const [effectiveTo, setEffectiveTo] = useState('2028-12-31');
  const [reviewReason, setReviewReason] = useState('');

  // Open Account Form (P4-S18)
  const [memberProfileId, setMemberProfileId] = useState(data.approvedMembers[0]?.id ?? '');
  const [accountNumber, setAccountNumber] = useState(`SAV-${businessDate.replaceAll('-', '').slice(2)}-01`);
  const [initialDeposit, setInitialDeposit] = useState('1000.00');

  // Account 360 & Transaction Controls (P4-S19 / P4-S20)
  const [selectedAccNo, setSelectedAccNo] = useState(data.savingsAccounts[0]?.accountNumber ?? '');
  const selectedAccount = data.savingsAccounts.find((a) => a.accountNumber === selectedAccNo) ?? data.savingsAccounts[0] ?? null;

  const [txAmount, setTxAmount] = useState('500.00');
  const [txMode, setTxMode] = useState<'CASH' | 'BANK_TRANSFER' | 'CHEQUE'>('CASH');
  const [txCleared, setTxCleared] = useState(true);
  const [holdAmount, setHoldAmount] = useState('250.00');
  const [holdReason, setHoldReason] = useState('Regulatory verification hold');
  const [interestDays, setInterestDays] = useState(30);
  const [interestCap, setInterestCap] = useState('100000.00');

  async function sha256Hex(payload: unknown): Promise<string> {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  async function handleCreateSchemeDraft(e: FormEvent) {
    e.preventDefault();
    const evidenceHash = await sha256Hex({ schemeCode, schemeName, annualRatePct, effectiveFrom, effectiveTo, ts: Date.now() });
    await runCommand(
      {
        command: 'saveSavingsSchemeDraft',
        scheme: {
          schemeCode,
          name: schemeName,
          enabled: true,
          effectiveFrom,
          effectiveTo,
          minOpeningBalance,
          minMaintainedBalance,
          annualRatePct,
          allowZeroOpening,
          chequeFacilityAllowed: false,
          evidenceHash,
        },
      },
      { successMessage: copy.ph4ActionSuccess },
    );
  }

  return (
    <div className="workspace-stack">
      {/* P4-S17: Savings Schemes Governance */}
      <section className="dep-card workspace-stack">
        <div className="ph1-case-header">
          <div>
            <h2>{copy.ph4SavingsSchemesTitle} (P4-S17)</h2>
            <p className="workspace-cell-secondary">{copy.ph4SavingsChequeBlockedNote}</p>
          </div>
          {activeScheme && (
            <StatusBadge
              status={activeScheme.status}
              tone={activeScheme.status === 'ACTIVE' ? 'success' : 'warning'}
              label={`${activeScheme.schemeCode} v${activeScheme.revisionNumber} · ${activeScheme.status}`}
            />
          )}
        </div>

        <div className="nidhi-table-scroll">
          <table className="nidhi-table">
            <thead>
              <tr>
                <th>{copy.ph4SchemeCodeLabel}</th>
                <th>{copy.ph4SchemeNameLabel}</th>
                <th>{copy.ph4AnnualRateLabel}</th>
                <th>{copy.ph4MinOpeningLabel}</th>
                <th>{copy.ph4MinMaintainedLabel}</th>
                <th>Status</th>
                <th>{copy.customerActionsLabel}</th>
              </tr>
            </thead>
            <tbody>
              {data.savingsSchemes.map((s) => (
                <tr key={s.id}>
                  <td><code>{s.schemeCode}</code> v{s.revisionNumber}</td>
                  <td>{s.name}</td>
                  <td>{s.annualRatePct}%</td>
                  <td>{formatDepositInr(s.minOpeningBalance)}</td>
                  <td>{formatDepositInr(s.minMaintainedBalance)}</td>
                  <td><StatusBadge status={s.status} tone={s.status === 'ACTIVE' ? 'success' : 'warning'} label={s.status} /></td>
                  <td>
                    <div className="workspace-row-actions">
                      {reviewerRole === 'maker' && (s.status === 'DRAFT' || s.status === 'RETURNED') && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy}
                          onClick={() => void runCommand({ command: 'submitSavingsSchemeVersion', schemeVersionId: s.id })}
                        >
                          {copy.ph4SubmitBtn}
                        </button>
                      )}
                      {reviewerRole === 'checker' && s.status === 'SUBMITTED' && (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => void runCommand({ command: 'reviewSavingsSchemeVersion', schemeVersionId: s.id, decision: 'APPROVE' })}
                          >
                            {copy.ph4ApproveBtn}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() => void runCommand({ command: 'reviewSavingsSchemeVersion', schemeVersionId: s.id, decision: 'RETURN', reason: reviewReason || 'Needs adjustment' })}
                          >
                            {copy.ph4ReturnBtn}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {data.savingsSchemes.length === 0 && (
                <tr>
                  <td colSpan={7} className="workspace-cell-secondary">{copy.ph4NoSavingsSchemes}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {reviewerRole === 'maker' && (
          <form onSubmit={handleCreateSchemeDraft} className="workspace-form-grid" data-savings-hydrated={hydrated ? '1' : undefined}>
            <label className="workspace-field">
              <span>{copy.ph4SchemeCodeLabel}</span>
              <input className="form-control" value={schemeCode} onChange={(e) => setSchemeCode(e.target.value)} required />
            </label>
            <label className="workspace-field">
              <span>{copy.ph4SchemeNameLabel}</span>
              <input className="form-control" value={schemeName} onChange={(e) => setSchemeName(e.target.value)} required />
            </label>
            <label className="workspace-field">
              <span>{copy.ph4AnnualRateLabel}</span>
              <input className="form-control" value={annualRatePct} onChange={(e) => setAnnualRatePct(e.target.value)} required />
            </label>
            <label className="workspace-field">
              <span>{copy.ph4MinOpeningLabel}</span>
              <input className="form-control" value={minOpeningBalance} onChange={(e) => setMinOpeningBalance(e.target.value)} required />
            </label>
            <label className="workspace-field">
              <span>{copy.ph4MinMaintainedLabel}</span>
              <input className="form-control" value={minMaintainedBalance} onChange={(e) => setMinMaintainedBalance(e.target.value)} required />
            </label>
            <label className="workspace-field">
              <span>{copy.ph4EffectiveFromLabel}</span>
              <input type="date" className="form-control" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} required />
            </label>
            <label className="workspace-field">
              <span>{copy.ph4EffectiveToLabel}</span>
              <input type="date" className="form-control" value={effectiveTo} onChange={(e) => setEffectiveTo(e.target.value)} required />
            </label>
            <label className="workspace-field">
              <input type="checkbox" checked={allowZeroOpening} onChange={(e) => setAllowZeroOpening(e.target.checked)} />
              <span>{copy.ph4AllowZeroOpeningLabel}</span>
            </label>
            <div className="workspace-form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {copy.ph4SaveSavingsDraftBtn}
              </button>
            </div>
          </form>
        )}

        {reviewerRole === 'checker' && (
          <label className="workspace-field" data-savings-hydrated={hydrated ? '1' : undefined}>
            <span>{copy.ph4ReturnReasonLabel}</span>
            <input className="form-control" value={reviewReason} onChange={(e) => setReviewReason(e.target.value)} />
          </label>
        )}
      </section>

      {/* P4-S18: Open Savings Account */}
      {reviewerRole === 'maker' && (
        <section className="dep-card workspace-stack">
          <h2>{d.savingsOpenBtn} (P4-S18)</h2>
          <div className="workspace-form-grid">
            <label className="workspace-field">
              <span>{d.memberColLabel}</span>
              <select className="form-control" value={memberProfileId} onChange={(e) => setMemberProfileId(e.target.value)}>
                {data.approvedMembers.map((m) => (
                  <option key={m.id} value={m.id}>{m.memberNumber} — {m.name}</option>
                ))}
              </select>
            </label>
            <label className="workspace-field">
              <span>{d.depositAccountColLabel}</span>
              <input className="form-control" value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} />
            </label>
            <label className="workspace-field">
              <span>{d.amountLabel}</span>
              <input className="form-control" value={initialDeposit} onChange={(e) => setInitialDeposit(e.target.value)} />
            </label>
          </div>
          <div className="workspace-form-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !memberProfileId}
              onClick={() =>
                void runCommand({
                  command: 'openSavingsAccount',
                  memberProfileId,
                  accountNumber,
                  productCode: activeScheme?.schemeCode ?? 'SAV-STD',
                  schemeVersionId: activeScheme?.id,
                  initialDeposit,
                  chequeFacilityRequested: false,
                })
              }
            >
              {d.savingsOpenBtn}
            </button>
          </div>
        </section>
      )}

      {/* P4-S19 & P4-S20: Savings Account 360 & Transaction Review */}
      <section className="dep-card workspace-stack">
        <div className="ph1-case-header">
          <h2>{copy.ph4SavingsAccount360Title} (P4-S19 / P4-S20)</h2>
          <select
            className="form-control"
            style={{ maxWidth: 260 }}
            value={selectedAccount?.accountNumber ?? ''}
            onChange={(e) => setSelectedAccNo(e.target.value)}
          >
            {data.savingsAccounts.map((a) => (
              <option key={a.accountId} value={a.accountNumber}>{a.accountNumber} ({a.status})</option>
            ))}
          </select>
        </div>

        {selectedAccount ? (
          <>
            <dl className="workspace-kv-grid">
              <div>
                <dt>{copy.ph4PostedBalanceLabel}</dt>
                <dd>{formatDepositInr(selectedAccount.postedBalance)}</dd>
              </div>
              <div>
                <dt>{copy.ph4PendingUnclearedLabel}</dt>
                <dd>{formatDepositInr(selectedAccount.unclearedBalance)}</dd>
              </div>
              <div>
                <dt>{copy.ph4HoldAmountLabel}</dt>
                <dd>{formatDepositInr(selectedAccount.holdAmount)}</dd>
              </div>
              <div>
                <dt>{copy.ph4AvailableBalanceLabel}</dt>
                <dd>{formatDepositInr(selectedAccount.availableBalance)}</dd>
              </div>
            </dl>

            <div className="workspace-form-grid">
              <label className="workspace-field">
                <span>{d.amountLabel}</span>
                <input className="form-control" value={txAmount} onChange={(e) => setTxAmount(e.target.value)} />
              </label>
              <label className="workspace-field">
                <span>Mode</span>
                <select className="form-control" value={txMode} onChange={(e) => setTxMode(e.target.value as typeof txMode)}>
                  <option value="CASH">CASH</option>
                  <option value="BANK_TRANSFER">BANK_TRANSFER</option>
                  <option value="CHEQUE">CHEQUE</option>
                </select>
              </label>
              <label className="workspace-field">
                <input type="checkbox" checked={txCleared} onChange={(e) => setTxCleared(e.target.checked)} />
                <span>{copy.ph4ClearedLabel}</span>
              </label>
            </div>

            <div className="workspace-row-actions">
              {reviewerRole === 'maker' && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() =>
                    void runCommand({
                      command: 'postSavingsDeposit',
                      accountNumber: selectedAccount.accountNumber,
                      amount: txAmount,
                      mode: txMode,
                      cleared: txCleared,
                    })
                  }
                >
                  {d.savingsDepositBtn}
                </button>
              )}
              {reviewerRole === 'checker' && (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy || txMode === 'CHEQUE'}
                    onClick={() =>
                      void runCommand({
                        command: 'withdrawSavings',
                        accountNumber: selectedAccount.accountNumber,
                        amount: txAmount,
                        mode: txMode === 'CHEQUE' ? 'BANK_TRANSFER' : txMode,
                      })
                    }
                  >
                    {copy.ph4WithdrawBtn}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void runCommand({
                        command: 'creditSavingsInterest',
                        accountNumber: selectedAccount.accountNumber,
                        businessDate,
                        qualifyingCap: interestCap,
                        annualRatePct: activeScheme?.annualRatePct ?? '4.00',
                        days: interestDays,
                      })
                    }
                  >
                    {copy.ph4CreditInterestBtn}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void runCommand({
                        command: 'placeOrReleaseSavingsHold',
                        accountNumber: selectedAccount.accountNumber,
                        action: 'PLACE',
                        holdAmount,
                        reason: holdReason,
                      })
                    }
                  >
                    {copy.ph4PlaceHoldBtn}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void runCommand({
                        command: 'freezeOrCloseSavingsAccount',
                        accountNumber: selectedAccount.accountNumber,
                        action: 'CLOSE',
                        reason: 'Member requested closure',
                        finalInterestGross: '0.00',
                      })
                    }
                  >
                    {copy.ph4CloseAccountBtn}
                  </button>
                </>
              )}
            </div>

            {reviewerRole === 'checker' && (
              <div className="workspace-form-grid">
                <label className="workspace-field">
                  <span>{copy.ph4HoldAmountLabel}</span>
                  <input className="form-control" value={holdAmount} onChange={(e) => setHoldAmount(e.target.value)} />
                </label>
                <label className="workspace-field">
                  <span>{copy.ph4HoldReasonLabel}</span>
                  <input className="form-control" value={holdReason} onChange={(e) => setHoldReason(e.target.value)} />
                </label>
                <label className="workspace-field">
                  <span>{copy.ph4InterestDaysLabel}</span>
                  <input type="number" className="form-control" value={interestDays} onChange={(e) => setInterestDays(Number(e.target.value))} />
                </label>
                <label className="workspace-field">
                  <span>{copy.ph4InterestCapLabel}</span>
                  <input className="form-control" value={interestCap} onChange={(e) => setInterestCap(e.target.value)} />
                </label>
              </div>
            )}

            <div className="nidhi-table-scroll">
              <table className="nidhi-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Type</th>
                    <th>{d.amountLabel}</th>
                    <th>Mode</th>
                    <th>Status</th>
                    <th>{copy.customerActionsLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedAccount.transactions.map((t) => (
                    <tr key={t.txId}>
                      <td><code>{t.txId}</code></td>
                      <td>{t.type}</td>
                      <td>{formatDepositInr(t.amount)}</td>
                      <td>{t.mode}</td>
                      <td>{t.status ?? (t.cleared ? 'POSTED' : 'PENDING')}</td>
                      <td>
                        <div className="workspace-row-actions">
                          {reviewerRole === 'checker' && !t.cleared && t.status === 'PENDING' && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void runCommand({
                                  command: 'clearSavingsDeposit',
                                  accountNumber: selectedAccount.accountNumber,
                                  transactionId: t.txId,
                                })
                              }
                            >
                              {copy.ph4ClearDepositBtn}
                            </button>
                          )}
                          {reviewerRole === 'checker' && t.status === 'POSTED' && t.type !== 'REVERSAL' && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void runCommand({
                                  command: 'reverseSavingsTransaction',
                                  accountNumber: selectedAccount.accountNumber,
                                  transactionId: t.txId,
                                  reason: 'Controlled accounting reversal',
                                })
                              }
                            >
                              {copy.ph4ReverseBtn}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="workspace-cell-secondary">{copy.ph4NoSavingsAccounts}</p>
        )}
      </section>
    </div>
  );
}
