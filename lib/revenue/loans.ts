/**
 * Reading the cash loans.
 *
 * As with the credit ledger, what is outstanding is computed from the loan and
 * its unvoided repayments every time, never stored. Interest received comes
 * from the loan_interest_received view (migration 0031), so the split between
 * principal returned and interest earned is decided in one place.
 */
import { businessToday } from '@/lib/reporting/today';
import { getPool } from '@/lib/db/client';

export interface CashLoanRow {
  id: number;
  businessDate: string;
  buyerId: number;
  buyerName: string;
  principalCents: number;
  interestCents: number;
  totalCents: number;
  repaidCents: number;
  outstandingCents: number;
  /** Interest received so far, which is what the loan has earned. */
  interestReceivedCents: number;
  /** For a loan written off: the principal never recovered, booked as bad debt. */
  badDebtCents: number;
  dueDate: string | null;
  notes: string | null;
  version: number;
  writtenOffAt: Date | null;
  writeOffReason: string | null;
  /** Days since the money went out. */
  ageDays: number;
}

export interface LoanTotals {
  /** Still to come back, on loans not written off. */
  outstandingCents: number;
  /** Of that, the principal: the shop's own money still out. */
  principalOutCents: number;
  openLoans: number;
  /** Outstanding on loans past their agreed date. */
  overdueCents: number;
  /** Interest received, ever. It is revenue, counted on the day it arrived. */
  interestReceivedCents: number;
  /** Principal lost on loans written off. It is in expenses as Bad debt. */
  badDebtCents: number;
}

export interface LoanRepaymentRow {
  id: number;
  loanId: number;
  businessDate: string;
  amountCents: number;
  interestCents: number;
  buyerName: string;
  notes: string | null;
}

const withBalance = (today: string) => `
  SELECT l.id, l.business_date::text AS "businessDate", l.buyer_id::int AS "buyerId",
         b.name AS "buyerName",
         l.principal_cents::bigint AS "principalCents",
         l.interest_cents::bigint AS "interestCents",
         l.total_cents::bigint AS "totalCents",
         coalesce(r.repaid, 0)::bigint AS "repaidCents",
         (l.total_cents - coalesce(r.repaid, 0))::bigint AS "outstandingCents",
         coalesce(i.cents, 0)::bigint AS "interestReceivedCents",
         coalesce(e.amount_cents, 0)::bigint AS "badDebtCents",
         l.due_date::text AS "dueDate", l.notes, l.version,
         l.written_off_at AS "writtenOffAt", l.write_off_reason AS "writeOffReason",
         (${today}::date - l.business_date)::int AS "ageDays"
  FROM cash_loans l
  JOIN buyers b ON b.id = l.buyer_id
  LEFT JOIN (
    SELECT cash_loan_id, sum(amount_cents)::bigint AS repaid
    FROM loan_repayments WHERE voided_at IS NULL GROUP BY cash_loan_id
  ) r ON r.cash_loan_id = l.id
  LEFT JOIN (
    SELECT cash_loan_id, sum(amount_cents)::bigint AS cents
    FROM loan_interest_received GROUP BY cash_loan_id
  ) i ON i.cash_loan_id = l.id
  LEFT JOIN expenses e ON e.cash_loan_id = l.id AND e.voided_at IS NULL
  WHERE l.shop_id = $1 AND l.voided_at IS NULL`;

export async function getCashLoans(
  shopId: number,
  status: 'open' | 'repaid' | 'written_off',
  today?: string,
): Promise<CashLoanRow[]> {
  today ??= await businessToday();
  const filter =
    status === 'open'
      ? 'AND l.written_off_at IS NULL AND l.total_cents > coalesce(r.repaid, 0)'
      : status === 'repaid'
        ? 'AND l.written_off_at IS NULL AND l.total_cents <= coalesce(r.repaid, 0)'
        : 'AND l.written_off_at IS NOT NULL';
  // Open loans oldest first, the one most likely to need chasing; closed ones
  // newest first.
  const order = status === 'open' ? 'l.business_date, l.id' : 'l.business_date DESC, l.id DESC';
  const { rows } = await getPool().query<CashLoanRow>(
    `${withBalance('$2')} ${filter} ORDER BY ${order}`,
    [shopId, today],
  );
  return rows;
}

export async function getLoanTotals(shopId: number, today?: string): Promise<LoanTotals> {
  today ??= await businessToday();
  const { rows } = await getPool().query<LoanTotals>(
    `WITH loans AS (${withBalance('$2')}),
     open_loans AS (
       SELECT * FROM loans WHERE "writtenOffAt" IS NULL AND "outstandingCents" > 0
     )
     SELECT coalesce((SELECT sum("outstandingCents") FROM open_loans), 0)::bigint
              AS "outstandingCents",
            coalesce((SELECT sum(greatest(0, "principalCents" - "repaidCents")) FROM open_loans), 0)::bigint
              AS "principalOutCents",
            (SELECT count(*) FROM open_loans)::int AS "openLoans",
            coalesce((SELECT sum("outstandingCents") FROM open_loans
                      WHERE "dueDate" IS NOT NULL AND "dueDate"::date < $2::date), 0)::bigint
              AS "overdueCents",
            coalesce((SELECT sum("interestReceivedCents") FROM loans), 0)::bigint
              AS "interestReceivedCents",
            coalesce((SELECT sum("badDebtCents") FROM loans), 0)::bigint AS "badDebtCents"`,
    [shopId, today],
  );
  return rows[0]!;
}

/** The latest repayments, with the part of each that was interest. */
export async function getRecentRepayments(shopId: number, limit = 20): Promise<LoanRepaymentRow[]> {
  const { rows } = await getPool().query<LoanRepaymentRow>(
    `SELECT r.id, r.cash_loan_id::int AS "loanId", r.business_date::text AS "businessDate",
            r.amount_cents::bigint AS "amountCents",
            coalesce(i.amount_cents, 0)::bigint AS "interestCents",
            b.name AS "buyerName", r.notes
     FROM loan_repayments r
     JOIN cash_loans l ON l.id = r.cash_loan_id
     JOIN buyers b ON b.id = l.buyer_id
     LEFT JOIN loan_interest_received i ON i.repayment_id = r.id
     WHERE r.shop_id = $1 AND r.voided_at IS NULL AND l.voided_at IS NULL
     ORDER BY r.business_date DESC, r.id DESC
     LIMIT $2`,
    [shopId, limit],
  );
  return rows;
}
