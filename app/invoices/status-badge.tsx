import type { InvoiceStatus } from '@/lib/revenue/invoices';
import { invoiceStatusText } from '@/lib/revenue/invoice-text';

/** How each status is shown: the badge's tone. */
const STATUS_TONE: Record<InvoiceStatus, string> = {
  draft: 'badge',
  unsent: 'badge is-warn',
  sent: 'badge',
  part_paid: 'badge is-warn',
  overdue: 'badge is-critical',
  paid: 'badge is-good',
  written_off: 'badge',
  void: 'badge is-critical',
};

/** Where an invoice stands, as a badge whose tone says whether it needs attention. */
export function StatusBadge({ status }: { status: InvoiceStatus }) {
  return <span className={STATUS_TONE[status]}>{invoiceStatusText(status)}</span>;
}
