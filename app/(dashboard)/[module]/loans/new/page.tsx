import { redirect } from 'next/navigation';
import { NIDHI_CUSTOMER_LENDING_PATH } from '@/lib/nidhi/edition';

export default function NewLoanPage() {
  // Legacy loan origination UI is removed; redirect all new loan origination to V2.
  redirect(NIDHI_CUSTOMER_LENDING_PATH);
}
