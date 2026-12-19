import { getPool } from '@/lib/db/client';
import { getTotals } from './queries';
import { addDays } from './range';

/**
 * What the menu shows beside its links: only what is waiting for someone to
 * act on it, so a number there always means "go and look". Nothing here is a
 * figure of the books in its own right; each count is the same rule the page
 * it sits beside uses, so the menu and the page never disagree.
 */

/** How far ahead a bill counts as due: the Bills page's "due soon". */
export const BILLS_DUE_WITHIN_DAYS = 7;

/**
 * A shop's bills still to pay that are late, or due within the next week
 * (getBillsOwed's due soon, counted rather than added up).
 */
export async function countBillsDue(shopId: number, today: string): Promise<number> {
  const { rows } = await getPool().query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM supplier_bills b
      WHERE b.shop_id = $1 AND b.voided_at IS NULL
        AND b.due_date <= $2::date
        AND bill_paid(b.id) < b.amount_cents`,
    [shopId, addDays(today, BILLS_DUE_WITHIN_DAYS)],
  );
  return rows[0]!.n;
}

/**
 * A shop's issued credit invoices still owed past their due date: the
 * invoices list's "Overdue" (invoiceStatus), counted in the database rather
 * than by reading every invoice the shop has ever issued on every page.
 */
export async function countOverdueInvoices(shopId: number, today: string): Promise<number> {
  const { rows } = await getPool().query<{ n: number }>(
    `WITH owed AS (
       SELECT i.id,
              coalesce(sum(l.total_cents + l.tax_cents - l.paid - l.credited
                           - CASE WHEN l.written_off_at IS NOT NULL
                                  THEN l.total_cents + l.tax_cents - l.paid - l.credited
                                  ELSE 0 END)
                       FILTER (WHERE l.voided_at IS NULL), 0) AS cents
         FROM invoices i
         JOIN (
           SELECT s.invoice_id, s.total_cents, s.tax_cents, s.voided_at, s.written_off_at,
                  coalesce((SELECT sum(p.amount_cents) FROM deferred_payments p
                             WHERE p.deferred_sale_id = s.id AND p.voided_at IS NULL), 0) AS paid,
                  coalesce((SELECT r.cents + r.tax_cents FROM credit_returned(s.id) r), 0)
                    AS credited
             FROM deferred_sales s
            WHERE s.invoice_id IS NOT NULL
           UNION ALL
           -- As the invoice summary counts them: a product sale line on an
           -- invoice is owed in full until the invoice says otherwise.
           SELECT w.invoice_id, w.line_total_cents, w.tax_cents, w.voided_at,
                  NULL::timestamptz, 0, 0
             FROM bulk_sales w
            WHERE w.invoice_id IS NOT NULL
         ) l ON l.invoice_id = i.id
        WHERE i.shop_id = $1 AND i.kind = 'credit' AND i.status <> 'draft'
          AND i.voided_at IS NULL AND i.due_date < $2::date
        GROUP BY i.id
     )
     SELECT count(*)::int AS n FROM owed WHERE cents > 0`,
    [shopId, today],
  );
  return rows[0]!.n;
}

/**
 * Drafts an assistant proposed that nobody has confirmed or discarded yet and
 * that are still open, in every shop: the AI access page lists them all.
 */
export async function countOpenDrafts(): Promise<number> {
  const { rows } = await getPool().query<{ n: number }>(
    `SELECT count(*)::int AS n FROM claude_drafts
      WHERE outcome IS NULL AND expires_at > now()`,
  );
  return rows[0]!.n;
}

export interface DayGlance {
  readonly day: string;
  /** Money in that day: counter, product sales, credit paid, interest. */
  readonly takingsCents: number;
  /** The same day of the week before, for comparison. */
  readonly weekBefore: string;
  readonly weekBeforeCents: number;
  /** Whether that day's till has a standing check. */
  readonly tillChecked: boolean;
}

/**
 * One day at a glance for one shop: the menu's card, which shows yesterday.
 * Yesterday rather than today, because a shop that records once at closing
 * has nothing for today until the day is over.
 */
export async function getDayGlance(shopId: number, day: string): Promise<DayGlance> {
  const weekBefore = addDays(day, -7);
  const [then, before, till] = await Promise.all([
    getTotals(shopId, day, day),
    getTotals(shopId, weekBefore, weekBefore),
    getPool().query<{ checked: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM till_checks
                       WHERE shop_id = $1 AND business_date = $2 AND voided_at IS NULL)
              AS checked`,
      [shopId, day],
    ),
  ]);
  return {
    day,
    takingsCents: Number(then.totalRevenueCents),
    weekBefore,
    weekBeforeCents: Number(before.totalRevenueCents),
    tillChecked: till.rows[0]!.checked,
  };
}
