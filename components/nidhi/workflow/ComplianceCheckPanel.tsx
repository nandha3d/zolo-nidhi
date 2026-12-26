'use client';

import Link from 'next/link';
import { StatusBadge } from '@/components/nidhi/ui';
import type { en } from '@/i18n/en';
import type { WorkflowComplianceCheck } from '@/lib/nidhi/workflowCompliance';

export default function ComplianceCheckPanel({
  copy,
  checks,
  activeBranchId,
  language,
  policyVersionCode,
}: {
  copy: typeof en.nidhi;
  checks: WorkflowComplianceCheck[];
  activeBranchId: string;
  language?: string;
  policyVersionCode?: string | null;
}) {
  if (checks.length === 0) return null;

  const badgeTone: Record<WorkflowComplianceCheck['status'], string> = {
    PASSED: 'APPROVED',
    NOT_APPLICABLE: 'APPROVED',
    NEEDS_REVIEW: 'PENDING',
    MISSING_EVIDENCE: 'PENDING',
    STALE: 'REJECTED',
    FAILED: 'REJECTED',
  };

  return (
    <div className="workspace-panel" style={{ display: 'grid', gap: '0.65rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <strong>{copy.wp28ComplianceTitle}</strong>
        {policyVersionCode && (
          <span className="workspace-cell-secondary">{policyVersionCode}</span>
        )}
      </div>
      <div style={{ display: 'grid', gap: '0.5rem' }}>
        {checks.map((check, idx) => {
          const legacy = check as WorkflowComplianceCheck & {
            ruleId?: string;
            label?: string;
            detail?: string;
            category?: string;
          };
          const dict = copy as Record<string, unknown>;
          const title = (dict[check.titleKey] as string | undefined) ?? legacy.label ?? check.titleKey ?? check.expected ?? legacy.ruleId ?? '';
          const message = (dict[check.messageKey] as string | undefined) ?? check.status;
          const observedText = check.observed ?? legacy.detail ?? '';
          const ruleLabel = check.clauseCode
            ? `${check.clauseCode} (${check.ruleCode})`
            : (check.ruleCode ?? legacy.ruleId ?? '');
          const sourceLabel = check.citation ?? check.sourceRef ?? legacy.category ?? '';
          const remediationQuery = new URLSearchParams({ branch: activeBranchId });
          if (language) remediationQuery.set('lang', language);
          const itemKey = check.checkId ?? legacy.ruleId ?? String(idx);
          return (
            <div
              key={itemKey}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
                padding: '0.6rem 0.75rem',
                borderRadius: '0.6rem',
                border: '1px solid var(--border, #e2e8f0)',
                background: 'var(--surface, #ffffff)',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'grid', gap: '0.15rem', minWidth: 0, flex: '1 1 240px' }}>
                <div style={{ fontWeight: 600 }}>{title}</div>
                {observedText && <div className="workspace-cell-secondary">{observedText}</div>}
                <details>
                  <summary className="workspace-cell-secondary" style={{ cursor: 'pointer', fontSize: '0.78rem' }}>
                    {copy.wp28AdvancedTechnicalSummary}
                  </summary>
                  <div className="workspace-cell-secondary" style={{ fontSize: '0.78rem', marginTop: '0.2rem', display: 'grid', gap: '0.15rem' }}>
                    <div>
                      {ruleLabel}
                      {sourceLabel ? ` · ${sourceLabel}` : ''}
                      {check.sourceType ? ` · ${check.sourceType}` : ''}
                      {check.sourceCode ? ` · ${check.sourceCode} p.${check.sourcePage ?? '1'}` : ''}
                    </div>
                    {check.expected && (
                      <div>{check.expected}{check.businessDate ? ` (${check.businessDate})` : ''}</div>
                    )}
                    {check.formulaTrace && <code>{check.formulaTrace}</code>}
                  </div>
                </details>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <StatusBadge status={badgeTone[check.status]} label={message} />
                {check.remediationPath && check.status !== 'PASSED' && (
                  <Link
                    href={`${check.remediationPath}${check.remediationPath.includes('?') ? '&' : '?'}${remediationQuery.toString()}`}
                    className="btn btn-secondary btn-sm"
                  >
                    {copy.wp28OpenWorkspaceBtn}
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
