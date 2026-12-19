import { getPool } from '@/lib/db/client';

/**
 * The people salary is paid to, and what each was paid (migration 0032).
 *
 * The list is names only and anyone recording an expense may read it. What a
 * person was paid is the owner's (pay:read): callers check before asking.
 */

export interface StaffMember {
  readonly id: number;
  readonly name: string;
}

/**
 * Everyone who can be chosen on a new salary expense in a shop: the people
 * in use who work there (migration 0023), by name.
 */
export async function listStaff(shopId: number): Promise<StaffMember[]> {
  const { rows } = await getPool().query<StaffMember>(
    `SELECT id::int, name FROM staff
      WHERE is_active AND staff_works_in(id, $1) ORDER BY lower(name)`,
    [shopId],
  );
  return rows;
}

export interface PayByPerson {
  /** Null for older salary expenses that name nobody yet. */
  readonly staffId: number | null;
  readonly name: string | null;
  readonly payments: number;
  readonly amountCents: number;
}

/**
 * Salary paid by one shop over a range, per person, largest first. Expenses
 * from before a person was recorded are one line with no name, so the total
 * still matches the Salary category and the owner can see what is left to
 * correct.
 */
export async function getPayByPerson(
  shopId: number,
  from: string,
  to: string,
): Promise<PayByPerson[]> {
  const { rows } = await getPool().query<PayByPerson>(
    `SELECT e.staff_id::int AS "staffId", s.name,
            count(*)::int AS payments, sum(e.amount_cents)::bigint AS "amountCents"
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN staff s ON s.id = e.staff_id
      WHERE e.shop_id = $1 AND e.voided_at IS NULL AND c.pays_staff
        AND e.business_date BETWEEN $2 AND $3
      GROUP BY e.staff_id, s.name
      ORDER BY (e.staff_id IS NULL), sum(e.amount_cents) DESC, lower(s.name)`,
    [shopId, from, to],
  );
  return rows.map((row) => ({ ...row, amountCents: Number(row.amountCents) }));
}
