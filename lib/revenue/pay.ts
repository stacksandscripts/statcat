import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import type { Principal } from '@/lib/auth/authorize';
import { ConcurrentEditError } from './errors';
import {
  nextPayPeriod,
  type PayBasis,
  type PayKind,
  type PayPeriod,
  type PayTerms,
} from './pay-terms';

/**
 * The Pay page: the people the business pays, what each is usually paid, and
 * what each has been paid, across every shop.
 *
 * A view over the expenses ledger. Every payment is an expense in a category
 * that pays staff, recorded and corrected where expenses are; nothing here
 * keeps a second copy of an amount. What is kept here is what an expense
 * cannot hold: a person's usual pay and cycle, and the days they started and
 * finished (migration 0023).
 *
 * All of it is the owner's (pay:read). Callers check before asking, and the
 * database refuses anyone else a change to the terms (SC057). The owner works
 * every shop, so these read every shop.
 */

export {
  PAY_CYCLES,
  PAY_CYCLE_LABELS,
  PAY_KINDS,
  PAY_KIND_LABELS,
  type PayCycle,
  type PayKind,
  type PayPeriod,
  type PayTerms,
} from './pay-terms';

export interface PayPerson extends PayTerms {
  /** Null for the one line of older salary expenses that name nobody. */
  readonly id: number | null;
  readonly name: string | null;
  readonly isActive: boolean;
  /** Payments in the range, in every shop. */
  readonly payments: number;
  readonly paidCents: number;
  /** The day of the latest payment ever made, in or out of the range. */
  readonly lastPaidOn: string | null;
}

/** True when some category in use pays staff, so the business records pay. */
export async function businessPaysStaff(): Promise<boolean> {
  const { rows } = await getPool().query<{ pays: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM expense_categories WHERE pays_staff AND is_active) AS pays',
  );
  return rows[0]!.pays;
}

const TERMS = `s.pay_cents::float8 AS "payCents", s.pay_cycle AS "payCycle", s.pay_basis AS "payBasis",
               s.started_on::text AS "startedOn", s.ended_on::text AS "endedOn"`;

/**
 * Everyone on the staff list, and anyone retired from it who was paid in the
 * range, with what each was paid from `from` to `to` in every shop. People in
 * use first, by name. Salary that names nobody is one last line, so the total
 * matches the pay categories on Expenses.
 */
export async function getPayPeople(from: string, to: string): Promise<PayPerson[]> {
  const { rows } = await getPool().query<PayPerson>(
    `WITH paid AS (
       SELECT e.staff_id,
              count(*) FILTER (WHERE e.business_date BETWEEN $1 AND $2)::int AS payments,
              coalesce(sum(e.amount_cents) FILTER (WHERE e.business_date BETWEEN $1 AND $2), 0)::float8
                AS paid_cents,
              max(e.business_date)::text AS last_paid_on
         FROM expenses e
         JOIN expense_categories c ON c.id = e.category_id
        WHERE c.pays_staff AND e.voided_at IS NULL
        GROUP BY e.staff_id
     )
     SELECT * FROM (
       SELECT s.id::int, s.name, s.is_active AS "isActive", ${TERMS},
              coalesce(p.payments, 0) AS payments,
              coalesce(p.paid_cents, 0) AS "paidCents",
              p.last_paid_on AS "lastPaidOn"
         FROM staff s
         LEFT JOIN paid p ON p.staff_id = s.id
        WHERE s.is_active OR coalesce(p.payments, 0) > 0
       UNION ALL
       SELECT NULL, NULL, false, NULL, NULL, 'fixed', NULL, NULL, p.payments, p.paid_cents, p.last_paid_on
         FROM paid p
        WHERE p.staff_id IS NULL AND p.payments > 0
     ) people
     ORDER BY id IS NULL, "isActive" DESC, lower(name)`,
    [from, to],
  );
  return rows;
}

export interface PayPersonDetail extends PayTerms {
  readonly id: number;
  readonly name: string;
  readonly isActive: boolean;
  readonly version: number;
  /** Works in every shop, including ones added later. */
  readonly allShops: boolean;
  /** Otherwise, the shops the person works in. */
  readonly shopIds: readonly number[];
  /** Their own sign-in account, if the owner has said which. */
  readonly userId: string | null;
}

export async function getPayPerson(staffId: number): Promise<PayPersonDetail | null> {
  const { rows } = await getPool().query<PayPersonDetail>(
    `SELECT s.id::int, s.name, s.is_active AS "isActive", s.version, ${TERMS},
            s.all_shops AS "allShops", s.user_id AS "userId",
            coalesce((SELECT array_agg(ss.shop_id::int ORDER BY ss.shop_id)
                        FROM staff_shops ss
                       WHERE ss.staff_id = s.id AND ss.is_active), '{}') AS "shopIds"
       FROM staff s WHERE s.id = $1`,
    [staffId],
  );
  return rows[0] ?? null;
}

export interface PayPayment {
  readonly expenseId: number;
  readonly businessDate: string;
  readonly shopId: number;
  readonly shopName: string;
  readonly categoryName: string;
  readonly amountCents: number;
  readonly notes: string | null;
  /** Regular pay unless the Pay page recorded it as something else (migration 0024). */
  readonly payKind: PayKind;
  readonly payPeriodStart: string | null;
  readonly payPeriodEnd: string | null;
  /** How much of the person's advances this pay took off (migration 0025). */
  readonly advanceSettledCents: number | null;
  /** For pay worked out from a rate: the days or hours, and the rate then (migration 0026). */
  readonly payUnits: number | null;
  readonly payUnit: 'day' | 'hour' | null;
  readonly payRateCents: number | null;
}

/** One person's payments in the range, in every shop, newest first. */
export async function getPayPayments(
  staffId: number,
  from: string,
  to: string,
): Promise<PayPayment[]> {
  const { rows } = await getPool().query<PayPayment>(
    `SELECT e.id::int AS "expenseId", e.business_date::text AS "businessDate",
            e.shop_id::int AS "shopId", sh.name AS "shopName", c.name AS "categoryName",
            e.amount_cents::float8 AS "amountCents", e.notes,
            coalesce(e.pay_kind, 'regular') AS "payKind",
            e.pay_period_start::text AS "payPeriodStart", e.pay_period_end::text AS "payPeriodEnd",
            e.advance_settled_cents::float8 AS "advanceSettledCents",
            e.pay_units::float8 AS "payUnits", e.pay_unit AS "payUnit",
            e.pay_rate_cents::float8 AS "payRateCents"
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       JOIN shops sh ON sh.id = e.shop_id
      WHERE e.staff_id = $1 AND c.pays_staff AND e.voided_at IS NULL
        AND e.business_date BETWEEN $2 AND $3
      ORDER BY e.business_date DESC, e.id DESC`,
    [staffId, from, to],
  );
  return rows;
}

export interface LinkableAccount {
  readonly id: string;
  readonly label: string;
}

/**
 * The accounts a person can be linked to: active ones no one else is linked
 * to, and the one this person already has, whatever its state, so saving
 * unchanged never changes it.
 */
export async function listLinkableAccounts(staffId: number): Promise<LinkableAccount[]> {
  const { rows } = await getPool().query<LinkableAccount>(
    `SELECT u.id, coalesce(u.display_name || ' (' || u.email || ')', u.email) AS label
       FROM app_users u
      WHERE (u.status = 'active'
             AND NOT EXISTS (SELECT 1 FROM staff o WHERE o.user_id = u.id AND o.id <> $1))
         OR u.id = (SELECT user_id FROM staff WHERE id = $1)
      ORDER BY lower(coalesce(u.display_name, u.email))`,
    [staffId],
  );
  return rows;
}

export interface PayProfile extends PayTerms {
  readonly allShops: boolean;
  readonly shopIds: readonly number[];
  readonly userId: string | null;
}

/** A profile that cannot be saved as given, with the reason. */
export class PayProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayProfileError';
  }
}

const OWNER_ONLY = 'SC057';
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

/**
 * Saves a person's pay profile: what they are usually paid, the shops they
 * work in and their account. The whole profile is written, so a field left
 * empty is cleared. A shop is switched off, not deleted, and the expenses
 * already recorded there keep the person.
 */
export async function savePayProfile(
  principal: Principal,
  staffId: number,
  version: number,
  profile: PayProfile,
): Promise<void> {
  const shopIds = [...new Set(profile.shopIds)];
  if (!profile.allShops && shopIds.length === 0) {
    throw new PayProfileError('Choose at least one shop this person works in.');
  }
  try {
    await withActor(principal, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE staff
            SET pay_cents = $3, pay_cycle = $4, started_on = $5, ended_on = $6,
                all_shops = $7, user_id = $8, pay_basis = $9
          WHERE id = $1 AND version = $2`,
        [
          staffId,
          version,
          profile.payCents,
          profile.payCycle,
          profile.startedOn,
          profile.endedOn,
          profile.allShops,
          profile.userId,
          profile.payBasis ?? 'fixed',
        ],
      );
      if (rowCount === 0) throw new ConcurrentEditError();
      // With every shop, the named ones are left as they were: they are what
      // the person goes back to if "every shop" is later unticked.
      if (profile.allShops) return;
      await client.query(
        `UPDATE staff_shops SET is_active = false
          WHERE staff_id = $1 AND is_active AND NOT (shop_id = ANY($2::bigint[]))`,
        [staffId, shopIds],
      );
      await client.query(
        `INSERT INTO staff_shops (staff_id, shop_id)
         SELECT $1, unnest($2::bigint[])
         ON CONFLICT (staff_id, shop_id) DO UPDATE SET is_active = true
          WHERE NOT staff_shops.is_active`,
        [staffId, shopIds],
      );
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === OWNER_ONLY) {
      throw new PayProfileError('Only the owner sets what a person is paid and where they work.');
    }
    if (code === UNIQUE_VIOLATION) {
      throw new PayProfileError('That account is already linked to another person.');
    }
    if (code === FOREIGN_KEY_VIOLATION) {
      throw new PayProfileError('That shop or account no longer exists. Reload and try again.');
    }
    throw error;
  }
}

/**
 * The last day each person's regular pay covers: the end of the period a
 * payment was for, or the day it was recorded when it names no period. A
 * bonus moves nothing on.
 */
const PAID_THROUGH = `SELECT e.staff_id, max(coalesce(e.pay_period_end, e.business_date))::text AS paid_through
                        FROM expenses e
                        JOIN expense_categories c ON c.id = e.category_id AND c.pays_staff
                       WHERE e.staff_id IS NOT NULL AND e.voided_at IS NULL
                         AND coalesce(e.pay_kind, 'regular') = 'regular'
                       GROUP BY e.staff_id`;

/** The last day a person's regular pay covers, or null when they were never paid. */
export async function getPaidThrough(staffId: number): Promise<string | null> {
  const { rows } = await getPool().query<{ paidThrough: string | null }>(
    `SELECT p.paid_through AS "paidThrough" FROM (${PAID_THROUGH}) p WHERE p.staff_id = $1`,
    [staffId],
  );
  return rows[0]?.paidThrough ?? null;
}

export interface PayDue {
  readonly id: number;
  readonly name: string;
  readonly payCents: number;
  readonly payCycle: 'daily' | 'weekly' | 'fortnightly' | 'monthly';
  /** How `payCents` is meant: a fixed amount, or a rate per day or hour (migration 0026). */
  readonly payBasis: PayBasis;
  readonly paidThrough: string | null;
  /** The period they are to be paid for next; it falls due on its last day. */
  readonly period: PayPeriod;
  /** Advances not yet taken off their pay (migration 0025). */
  readonly advanceOwedCents: number;
}

/**
 * Who is to be paid next and for which days, soonest first: everyone in use
 * with a usual amount and a fixed cycle who has not finished. What is
 * expected comes from the person's profile; what was paid, from the ledger.
 */
export async function getPayDue(today: string): Promise<PayDue[]> {
  const { rows } = await getPool().query<
    PayTerms & { id: number; name: string; paidThrough: string | null; advanceOwedCents: number }
  >(
    `SELECT s.id::int, s.name, ${TERMS}, p.paid_through AS "paidThrough",
            staff_advance_owed(s.id)::float8 AS "advanceOwedCents"
       FROM staff s
       LEFT JOIN (${PAID_THROUGH}) p ON p.staff_id = s.id
      WHERE s.is_active AND s.pay_cents IS NOT NULL
        AND s.pay_cycle IN ('daily', 'weekly', 'fortnightly', 'monthly')
      ORDER BY lower(s.name), s.id`,
  );
  const due: PayDue[] = [];
  for (const row of rows) {
    const period = nextPayPeriod(row, row.paidThrough, today);
    if (!period) continue;
    due.push({
      id: row.id,
      name: row.name,
      payCents: row.payCents!,
      payCycle: row.payCycle as PayDue['payCycle'],
      payBasis: row.payBasis ?? 'fixed',
      paidThrough: row.paidThrough,
      period,
      advanceOwedCents: row.advanceOwedCents,
    });
  }
  // Stable, so people due the same day stay in name order.
  return due.sort((a, b) =>
    a.period.end < b.period.end ? -1 : a.period.end > b.period.end ? 1 : 0,
  );
}

/** The categories pay can be recorded in: those in use that pay staff, by name. */
export async function listPayCategories(): Promise<{ id: number; name: string }[]> {
  const { rows } = await getPool().query<{ id: number; name: string }>(
    `SELECT id::int, name FROM expense_categories
      WHERE pays_staff AND is_active ORDER BY lower(name), id`,
  );
  return rows;
}

/** Whether a person works in a shop, so pay for them can be recorded there (SC058). */
export async function worksIn(staffId: number, shopId: number): Promise<boolean> {
  const { rows } = await getPool().query<{ works: boolean }>(
    'SELECT staff_works_in($1, $2) AS works',
    [staffId, shopId],
  );
  return rows[0]!.works;
}

/**
 * What a person still owes in advances: their advances less what later pay
 * has taken off, in every shop (migration 0025). The database keeps it from
 * going below zero (SC059).
 */
export async function getAdvanceOwed(staffId: number): Promise<number> {
  const { rows } = await getPool().query<{ owed: number }>(
    'SELECT staff_advance_owed($1)::float8 AS owed',
    [staffId],
  );
  return rows[0]!.owed;
}

/** Everyone who owes an advance, with how much, by name. */
export async function getAdvancesOwed(): Promise<
  { id: number; name: string; owedCents: number }[]
> {
  const { rows } = await getPool().query<{ id: number; name: string; owedCents: number }>(
    `SELECT s.id::int, s.name, staff_advance_owed(s.id)::float8 AS "owedCents"
       FROM staff s
      WHERE s.id IN (SELECT staff_id FROM expenses WHERE pay_kind = 'advance' AND voided_at IS NULL)
        AND staff_advance_owed(s.id) > 0
      ORDER BY lower(s.name), s.id`,
  );
  return rows;
}
