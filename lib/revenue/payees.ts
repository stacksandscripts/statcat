import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import type { Principal } from '@/lib/auth/authorize';
import { createReferenceRow } from './reference-data';

/**
 * Who an expense other than salary is paid to, and what each was paid
 * (migration 0033).
 *
 * A payee is tagged with the expense categories it is paid under, so a rent
 * expense offers the landlord and not a farm. Unlike staff, nothing here is
 * private: anyone who sees expenses sees who they paid.
 */

export interface Payee {
  readonly id: number;
  readonly name: string;
  /** The categories this payee is paid under, by id. */
  readonly categoryIds: readonly number[];
}

/** A payee that cannot be tagged with a category, with the reason. */
export class PayeeCategoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayeeCategoryError';
  }
}

/**
 * Every payee and its categories, by name.
 *
 * `active` limits it to those that can be chosen on a new expense; the Lists
 * page passes false to show the retired ones' categories too.
 */
export async function listPayees({ active = true } = {}): Promise<Payee[]> {
  const { rows } = await getPool().query<{ id: number; name: string; categoryIds: string[] }>(
    `SELECT p.id::int, p.name,
            coalesce(array_agg(pc.category_id ORDER BY pc.category_id)
                       FILTER (WHERE pc.is_active), '{}') AS "categoryIds"
       FROM payees p
       LEFT JOIN payee_categories pc ON pc.payee_id = p.id
      WHERE p.is_active OR NOT $1
      GROUP BY p.id, p.name
      ORDER BY lower(p.name)`,
    [active],
  );
  return rows.map((row) => ({ ...row, categoryIds: row.categoryIds.map(Number) }));
}

/**
 * Sets exactly which categories a payee is paid under.
 *
 * A tag is switched on or off rather than inserted and deleted: the
 * application never deletes, and the audit trail records each change. Only
 * the tags that change are written. Expenses already filed against a payee
 * keep it when a tag is switched off; the database checks the tag only when an
 * expense's payee or category changes.
 */
export async function setPayeeCategories(
  principal: Principal,
  payeeId: number,
  requested: readonly number[],
): Promise<void> {
  // Once each: a request can repeat an id, and one statement cannot switch
  // the same tag on twice.
  const categoryIds = [...new Set(requested)];
  if (categoryIds.length === 0) {
    throw new PayeeCategoryError('Choose at least one category this payee is paid under.');
  }
  await withActor(principal, async (client) => {
    const chosen = await client.query<{ id: number; pays_staff: boolean }>(
      'SELECT id::int, pays_staff FROM expense_categories WHERE id = ANY($1::bigint[])',
      [categoryIds],
    );
    if (chosen.rows.length !== categoryIds.length) {
      throw new PayeeCategoryError('One of those categories no longer exists. Reload and retry.');
    }
    if (chosen.rows.some((row) => row.pays_staff)) {
      throw new PayeeCategoryError(
        'Salary is paid to staff, chosen from the Staff list, so a payee cannot be tagged with it.',
      );
    }

    await client.query(
      `UPDATE payee_categories SET is_active = false
        WHERE payee_id = $1 AND is_active AND NOT (category_id = ANY($2::bigint[]))`,
      [payeeId, categoryIds],
    );
    await client.query(
      `INSERT INTO payee_categories (payee_id, category_id)
       SELECT $1, unnest($2::bigint[])
       ON CONFLICT (payee_id, category_id) DO UPDATE SET is_active = true
        WHERE NOT payee_categories.is_active`,
      [payeeId, categoryIds],
    );
  });
}

/**
 * Adds a payee with its categories. Adding a name already on the list says
 * so, as every list does, and leaves its categories as they were.
 */
export async function addPayee(
  principal: Principal,
  shopId: number,
  name: string,
  categoryIds: readonly number[],
): Promise<{ id: number; created: boolean; mergedInto?: string }> {
  if (categoryIds.length === 0) {
    throw new PayeeCategoryError('Choose at least one category this payee is paid under.');
  }
  const added = await createReferenceRow(principal, 'payee', shopId, name);
  if (added.created) await setPayeeCategories(principal, added.id, categoryIds);
  return added;
}

export interface PaidByPayee {
  /** Null for expenses that name nobody: older ones, and loans' bad debts. */
  readonly payeeId: number | null;
  readonly name: string | null;
  readonly payments: number;
  readonly amountCents: number;
}

/**
 * Expenses other than salary paid by one shop over a range, per payee,
 * largest first. Those that name nobody are one line, so the total still
 * matches the expenses it covers.
 */
export async function getPaidByPayee(
  shopId: number,
  from: string,
  to: string,
): Promise<PaidByPayee[]> {
  const { rows } = await getPool().query<PaidByPayee>(
    `SELECT e.payee_id::int AS "payeeId", p.name,
            count(*)::int AS payments, sum(e.amount_cents)::bigint AS "amountCents"
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN payees p ON p.id = e.payee_id
      WHERE e.shop_id = $1 AND e.voided_at IS NULL AND NOT c.pays_staff
        AND e.business_date BETWEEN $2 AND $3
      GROUP BY e.payee_id, p.name
      ORDER BY (e.payee_id IS NULL), sum(e.amount_cents) DESC, lower(p.name)`,
    [shopId, from, to],
  );
  return rows.map((row) => ({ ...row, amountCents: Number(row.amountCents) }));
}
