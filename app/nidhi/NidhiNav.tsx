import Link from 'next/link';
import type { en } from '@/i18n/en';
import {
  NIDHI_ACTIVATION_PATH,
  NIDHI_COLLECTIONS_PATH,
  NIDHI_CUSTOMER_LENDING_PATH,
  NIDHI_DIVIDEND_PATH,
  NIDHI_OPERATIONS_PATH,
  NIDHI_POLICY_PATH,
  NIDHI_STAFF_PATH,
  NIDHI_TELLER_PATH,
  NIDHI_WORKSPACE_PATH,
} from '@/lib/nidhi/edition';

type Props = {
  currentPath: string;
  reviewer: 'maker' | 'checker' | null;
  role: string;
  copy: typeof en.nidhi;
  branchId?: string | null;
};

export default function NidhiNav({ currentPath, reviewer, role, copy, branchId }: Props) {
  const dividendHref = branchId
    ? `${NIDHI_DIVIDEND_PATH}?branch=${encodeURIComponent(branchId)}`
    : NIDHI_DIVIDEND_PATH;

  return (
    <nav className="nidhi-nav" aria-label={copy.workspace}>
      <Link
        className="btn btn-secondary"
        href={NIDHI_WORKSPACE_PATH}
        aria-current={currentPath === NIDHI_WORKSPACE_PATH ? 'page' : undefined}
      >
        {copy.workspace}
      </Link>
      <Link
        className="btn btn-secondary"
        href={branchId ? `${NIDHI_CUSTOMER_LENDING_PATH}?branch=${encodeURIComponent(branchId)}` : NIDHI_CUSTOMER_LENDING_PATH}
        aria-current={currentPath === NIDHI_CUSTOMER_LENDING_PATH ? 'page' : undefined}
      >
        {copy.securedLoansWorkbench}
      </Link>
      <Link
        className="btn btn-secondary"
        href={NIDHI_COLLECTIONS_PATH}
        aria-current={currentPath === NIDHI_COLLECTIONS_PATH ? 'page' : undefined}
      >
        {copy.collectionsWorkbench}
      </Link>
      <Link
        className="btn btn-secondary"
        href={NIDHI_TELLER_PATH}
        aria-current={currentPath === NIDHI_TELLER_PATH ? 'page' : undefined}
      >
        {copy.tellerWorkbench}
      </Link>
      {reviewer && role !== 'agent' && process.env.NODE_ENV !== 'production' && (
        <Link
          className="btn btn-secondary"
          href={dividendHref}
          aria-current={currentPath === NIDHI_DIVIDEND_PATH ? 'page' : undefined}
        >
          {copy.dividendPayments}
        </Link>
      )}
      {reviewer && (
        <Link
          className="btn btn-secondary"
          href={NIDHI_OPERATIONS_PATH}
          aria-current={currentPath === NIDHI_OPERATIONS_PATH ? 'page' : undefined}
        >
          {copy.operationsWorkbench}
        </Link>
      )}
      {reviewer && (
        <Link
          className="btn btn-secondary"
          href={NIDHI_POLICY_PATH}
          aria-current={currentPath === NIDHI_POLICY_PATH ? 'page' : undefined}
        >
          {copy.policyReview}
        </Link>
      )}
      {role === 'superadmin' && (
        <Link
          className="btn btn-secondary"
          href={NIDHI_STAFF_PATH}
          aria-current={currentPath === NIDHI_STAFF_PATH ? 'page' : undefined}
        >
          {copy.staffManagement}
        </Link>
      )}
      {role === 'superadmin' && (
        <Link
          className="btn btn-secondary"
          href={NIDHI_ACTIVATION_PATH}
          aria-current={currentPath === NIDHI_ACTIVATION_PATH ? 'page' : undefined}
        >
          {copy.activationOnboarding}
        </Link>
      )}
    </nav>
  );
}
