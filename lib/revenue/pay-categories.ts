import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import type { Principal } from '@/lib/auth/authorize';
import { ConcurrentEditError } from './errors';

/**
 * Which expense categories pay staff (migration 0022).
 *
 * An expense in such a category names the person paid, from the Staff list,
 * and who was paid what is the owner's alone to see. The owner says which
 * categories these are, here and at first-run setup; the database refuses
 * anyone else (SC055) and fixes the answer once the category has expenses
 * (SC056).
 */

export interface CategoryPay {
  readonly paysStaff: boolean;
  /** Why the answer can no longer change, or null while it can. */
  readonly fixed: 'in_use' | 'system' | null;
}

/** Whether a category pays staff, and whether that can still be changed. */
export async function getCategoryPay(categoryId: number): Promise<CategoryPay | null> {
  const { rows } = await getPool().query<{ paysStaff: boolean; system: boolean; used: boolean }>(
    `SELECT c.pays_staff AS "paysStaff", c.system_key IS NOT NULL AS system,
            EXISTS (SELECT 1 FROM expenses e WHERE e.category_id = c.id) AS used
       FROM expense_categories c WHERE c.id = $1`,
    [categoryId],
  );
  const row = rows[0];
  if (!row) return null;
  return { paysStaff: row.paysStaff, fixed: row.system ? 'system' : row.used ? 'in_use' : null };
}

/** A category whose pay setting cannot change, with the reason. */
export class CategoryPayFixedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CategoryPayFixedError';
  }
}

const OWNER_ONLY = 'SC055';
const FIXED = 'SC056';

/**
 * Says whether a category pays staff.
 *
 * Switching it on first switches off any payee tags on the category: salary
 * names staff, never a payee, and no expense has used the tags yet or the
 * database would refuse the change.
 */
export async function setCategoryPaysStaff(
  principal: Principal,
  categoryId: number,
  version: number,
  paysStaff: boolean,
): Promise<void> {
  try {
    await withActor(principal, async (client) => {
      if (paysStaff) {
        await client.query(
          `UPDATE payee_categories SET is_active = false
            WHERE category_id = $1 AND is_active
              AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.category_id = $1)`,
          [categoryId],
        );
      }
      const { rowCount } = await client.query(
        `UPDATE expense_categories SET pays_staff = $3
          WHERE id = $1 AND version = $2 AND pays_staff IS DISTINCT FROM $3`,
        [categoryId, version, paysStaff],
      );
      if (rowCount === 0) throw new ConcurrentEditError();
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === OWNER_ONLY) {
      throw new CategoryPayFixedError('Only the owner says which categories pay staff.');
    }
    if (code === FIXED) {
      throw new CategoryPayFixedError(
        'This category already has expenses, so whether it pays staff can no longer change. Add a new category for staff pay instead.',
      );
    }
    throw error;
  }
}
