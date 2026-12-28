'use client';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

import type { en } from '@/i18n/en';
import type { ShareholdingLedger } from '@/lib/nidhi/membership/shareholdingLedger';
import { ActionLink, EmptyState, InlineNotice, StatusBadge } from '@/components/nidhi/ui';

type Copy = typeof en.nidhi;

export interface PendingShareItem {
  id: string;
  shareClass: string;
  shareCount: number;
  nominalValue: string;
  totalAmount: string;
  createdAt: string;
}

function eventTypeLabel(eventType: string, sh: Copy['memberShareholding']): string {
  switch (eventType) {
    case 'ALLOTMENT':
      return sh.typeAllotment;
    case 'BONUS':
      return sh.typeBonus;
    case 'TRANSFER_IN':
      return sh.typeTransferIn;
    case 'TRANSFER_OUT':
      return sh.typeTransferOut;
    case 'DIVIDEND':
      return sh.typeDividend;
    default:
      return sh.typeAdjustment;
  }
}

function eventStatusTone(eventType: string): 'success' | 'info' | 'warning' | 'danger' | 'primary' {
  switch (eventType) {
    case 'ALLOTMENT':
      return 'success';
    case 'BONUS':
      return 'primary';
    case 'TRANSFER_IN':
      return 'info';
    case 'TRANSFER_OUT':
      return 'warning';
    case 'DIVIDEND':
      return 'primary';
    default:
      return 'info';
  }
}

export default function MemberShareholdingTable({
  ledger,
  pendingApplications,
  pendingShareTotal,
  pendingShareValue,
  copy,
  purchaseHref,
}: {
  ledger: ShareholdingLedger;
  pendingApplications: PendingShareItem[];
  pendingShareTotal: number;
  pendingShareValue: string;
  copy: Copy;
  purchaseHref?: string | null;
}) {
  const { amount: formatIndianInr, day: formatIndianDate, count: formatIndianNumber } = useWorkspaceFormats();
  const sh = copy.memberShareholding;
  const s = ledger.summary;
  const hasAnyRows = ledger.entries.length > 0 || pendingApplications.length > 0;

  return (
    <div className="workspace-stack">
      {/* 4-KPI Shareholder Summary */}
      <div className="sh-summary-grid" role="region" aria-label={sh.summaryAriaLabel}>
        <div className="sh-summary-card">
          <span className="sh-summary-label">{sh.currentSharesLabel}</span>
          <strong className="sh-summary-value">
            {formatIndianNumber(s.currentShares)}
            {pendingShareTotal > 0 && (
              <span className="sh-summary-pending"> (+{formatIndianNumber(pendingShareTotal)})</span>
            )}
          </strong>
          <span className="sh-summary-sub">
            {sh.avgFaceValueLabel}: {formatIndianInr(s.averageFaceValue)}
          </span>
        </div>

        <div className="sh-summary-card">
          <span className="sh-summary-label">{sh.shareCapitalLabel}</span>
          <strong className="sh-summary-value">{formatIndianInr(s.currentShareValue)}</strong>
          <span className="sh-summary-sub">
            {sh.allottedSubLabel}: {formatIndianNumber(s.totalAllottedShares)} · {sh.bonusSubLabel}: {formatIndianNumber(s.totalBonusShares)}
          </span>
        </div>

        <div className="sh-summary-card">
          <span className="sh-summary-label">{sh.dividendEarnedLabel}</span>
          <strong className="sh-summary-value sh-summary-value--accent">
            {formatIndianInr(s.totalDividendNet)}
          </strong>
          <span className="sh-summary-sub">
            {sh.grossLabel}: {formatIndianInr(s.totalDividendGross)} · {sh.tdsLabel}: {formatIndianInr(s.totalDividendTax)}
          </span>
        </div>

        <div className="sh-summary-card sh-summary-card--total">
          <span className="sh-summary-label">{sh.combinedValueLabel}</span>
          <strong className="sh-summary-value sh-summary-value--primary">
            {formatIndianInr(s.combinedTotalValue)}
          </strong>
          <span className="sh-summary-sub">{sh.combinedFormulaHint}</span>
        </div>
      </div>

      {pendingApplications.length > 0 && (
        <InlineNotice
          tone="warning"
          message={`${sh.pendingNoticePrefix}: ${formatIndianNumber(pendingShareTotal)} (${formatIndianInr(pendingShareValue)})`}
        />
      )}

      {!hasAnyRows ? (
        <EmptyState
          icon="pie_chart"
          title={copy.memberOnboarding.noShares}
          description={sh.emptyDescription}
          action={purchaseHref ? (
            <ActionLink href={purchaseHref} variant="primary-pill" size="sm" icon="shopping_cart">
              {copy.memberOnboarding.purchaseShares}
            </ActionLink>
          ) : undefined}
        />
      ) : (
        <div className="sh-table-shell">
          <div className="sh-table-scroll">
            <table className="sh-table">
              <thead>
                <tr>
                  <th>{sh.colDate}</th>
                  <th>{sh.colType}</th>
                  <th>{sh.colRefDistinctive}</th>
                  <th>{sh.colDetails}</th>
                  <th className="sh-num">{sh.colShares}</th>
                  <th className="sh-num">{sh.colRateValue}</th>
                  <th className="sh-num">{sh.colAmount}</th>
                  <th className="sh-num">{sh.colRunningShares}</th>
                  <th className="sh-num">{sh.colRunningCapital}</th>
                </tr>
              </thead>
              <tbody>
                {ledger.entries.map((entry) => {
                  const isDividend = entry.eventType === 'DIVIDEND';
                  const isNeg = entry.shareDelta < 0;
                  return (
                    <tr key={entry.id} className={isDividend ? 'sh-row--dividend' : undefined}>
                      <td className="sh-mono">{formatIndianDate(entry.date)}</td>
                      <td>
                        <StatusBadge
                          status={entry.status}
                          tone={eventStatusTone(entry.eventType)}
                          label={eventTypeLabel(entry.eventType, sh)}
                          size="sm"
                        />
                      </td>
                      <td>
                        <div className="sh-cell-stack">
                          <strong className="sh-mono">{entry.reference}</strong>
                          {entry.distinctiveRange && (
                            <span className="sh-cell-sub">
                              {sh.distinctiveNosLabel}: {entry.distinctiveRange}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="sh-cell-stack">
                          <span>{entry.description || eventTypeLabel(entry.eventType, sh)}</span>
                          {isDividend && entry.taxAmount && Number(entry.taxAmount) > 0 && (
                            <span className="sh-cell-sub">
                              {sh.tdsLabel}: {formatIndianInr(entry.taxAmount)} · {sh.netLabel}: {formatIndianInr(entry.netAmount)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className={`sh-num sh-mono ${isNeg ? 'sh-neg' : entry.shareDelta > 0 ? 'sh-pos' : ''}`}>
                        {entry.shareDelta === 0
                          ? '—'
                          : `${entry.shareDelta > 0 ? '+' : ''}${formatIndianNumber(entry.shareDelta)}`}
                      </td>
                      <td className="sh-num sh-mono">
                        {entry.unitValue == null
                          ? '—'
                          : entry.unitKind === 'RATE_PCT'
                            ? `${entry.unitValue}%`
                            : formatIndianInr(entry.unitValue)}
                      </td>
                      <td className={`sh-num sh-mono ${isNeg ? 'sh-neg' : ''}`}>
                        <strong>
                          {isDividend
                            ? formatIndianInr(entry.netAmount ?? entry.amount)
                            : formatIndianInr(entry.amount)}
                        </strong>
                        {isDividend && entry.taxAmount && Number(entry.taxAmount) > 0 && (
                          <span className="sh-cell-sub">{sh.grossLabel}: {formatIndianInr(entry.amount)}</span>
                        )}
                      </td>
                      <td className="sh-num sh-mono">{formatIndianNumber(entry.runningShares)}</td>
                      <td className="sh-num sh-mono"><strong>{formatIndianInr(entry.runningShareValue)}</strong></td>
                    </tr>
                  );
                })}

                {pendingApplications.map((app) => (
                  <tr key={`pending-${app.id}`} className="sh-row--pending">
                    <td className="sh-mono">{formatIndianDate(app.createdAt)}</td>
                    <td>
                      <StatusBadge
                        status="PENDING"
                        tone="warning"
                        label={sh.typePending}
                        size="sm"
                      />
                    </td>
                    <td>
                      <strong className="sh-mono">{app.shareClass}</strong>
                    </td>
                    <td>{sh.awaitingAllotmentNote}</td>
                    <td className="sh-num sh-mono">+{formatIndianNumber(app.shareCount)}</td>
                    <td className="sh-num sh-mono">{formatIndianInr(app.nominalValue)}</td>
                    <td className="sh-num sh-mono">{formatIndianInr(app.totalAmount)}</td>
                    <td className="sh-num sh-mono">—</td>
                    <td className="sh-num sh-mono">—</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                {s.totalBonusShares > 0 && (
                  <tr>
                    <td colSpan={4}>{sh.subtotalBonusLabel}</td>
                    <td className="sh-num sh-mono">+{formatIndianNumber(s.totalBonusShares)}</td>
                    <td className="sh-num">—</td>
                    <td className="sh-num sh-mono">{formatIndianInr(s.totalBonusValue)}</td>
                    <td colSpan={2} />
                  </tr>
                )}
                {(s.totalTransferInShares > 0 || s.totalTransferOutShares > 0) && (
                  <tr>
                    <td colSpan={4}>
                      {sh.subtotalTransferLabel} (+{formatIndianNumber(s.totalTransferInShares)} / -{formatIndianNumber(s.totalTransferOutShares)})
                    </td>
                    <td className="sh-num sh-mono">
                      {formatIndianNumber(s.totalTransferInShares - s.totalTransferOutShares)}
                    </td>
                    <td className="sh-num">—</td>
                    <td className="sh-num sh-mono">{formatIndianInr(s.totalTransferNetValue)}</td>
                    <td colSpan={2} />
                  </tr>
                )}
                <tr className="sh-foot-sub">
                  <td colSpan={4}><strong>{sh.totalShareCapitalRow}</strong></td>
                  <td className="sh-num sh-mono"><strong>{formatIndianNumber(s.currentShares)}</strong></td>
                  <td className="sh-num sh-mono">{formatIndianInr(s.averageFaceValue)}</td>
                  <td className="sh-num sh-mono"><strong>{formatIndianInr(s.currentShareValue)}</strong></td>
                  <td className="sh-num sh-mono"><strong>{formatIndianNumber(s.currentShares)}</strong></td>
                  <td className="sh-num sh-mono"><strong>{formatIndianInr(s.currentShareValue)}</strong></td>
                </tr>
                <tr className="sh-foot-sub">
                  <td colSpan={4}>
                    <strong>{sh.totalDividendRow}</strong>
                    <span className="sh-foot-meta">
                      {' '}({sh.grossLabel}: {formatIndianInr(s.totalDividendGross)} · {sh.tdsLabel}: {formatIndianInr(s.totalDividendTax)})
                    </span>
                  </td>
                  <td className="sh-num">—</td>
                  <td className="sh-num">{s.dividendCount}</td>
                  <td className="sh-num sh-mono"><strong>{formatIndianInr(s.totalDividendNet)}</strong></td>
                  <td colSpan={2} />
                </tr>
                <tr className="sh-foot-grand">
                  <td colSpan={6}><strong>{sh.grandTotalRow}</strong></td>
                  <td className="sh-num sh-mono"><strong>{formatIndianInr(s.combinedTotalValue)}</strong></td>
                  <td className="sh-num sh-mono"><strong>{formatIndianNumber(s.currentShares)}</strong></td>
                  <td className="sh-num sh-mono"><strong>{formatIndianInr(s.combinedTotalValue)}</strong></td>
                </tr>
              </tfoot>
            </table>
          </div>
          {s.totalBonusShares === 0 && (
            <p className="sh-table-footnote">{sh.noBonusIssuedNote}</p>
          )}
        </div>
      )}
    </div>
  );
}
