import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import type { Principal } from '@/lib/auth/authorize';
import { ConcurrentEditError } from './errors';

/**
 * Which expense categories buy stock to sell (migration 0031).
 *
 * Profit and loss counts an expense in such a category as stock bought, in
 * the cost of goods sold, rather than with the running costs. The owner says
 * which they are, on the Lists page, and may change it at any time: it moves
 * no money. The database refuses anyone else, and a category that pays staff
 * or that the app files into itself (SC069).
 */
export interface CategoryStock {
  readonly buysStock: boolean;
  /**
   * Money out that is not a cost of the business, such as what the owner
   * draws (migration 0042): profit and loss lists it under the result.
   */
  readonly outsideProfit: boolean;
  /**
   * Why the category must stay a running cost, or null when the owner may
   * say otherwise.
   */
  readonly blocked: 'pays_staff' | 'system' | null;
}

export async function getCategoryStock(categoryId: number): Promise<CategoryStock | null> {
  const { rows } = await getPool().query<{
    buysStock: boolean;
    outsideProfit: boolean;
    paysStaff: boolean;
    system: boolean;
  }>(
    `SELECT buys_stock AS "buysStock", outside_profit AS "outsideProfit",
            pays_staff AS "paysStaff",
            system_key IS NOT NULL AS system
       FROM expense_categories WHERE id = $1`,
    [categoryId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    buysStock: row.buysStock,
    outsideProfit: row.outsideProfit,
    blocked:
      row.buysStock || row.outsideProfit
        ? null
        : row.system
          ? 'system'
          : row.paysStaff
            ? 'pays_staff'
            : null,
  };
}

export async function setCategoryBuysStock(
  principal: Principal,
  categoryId: number,
  version: number,
  buysStock: boolean,
): Promise<void> {
  await withActor(principal, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE expense_categories SET buys_stock = $3
        WHERE id = $1 AND version = $2 AND buys_stock IS DISTINCT FROM $3`,
      [categoryId, version, buysStock],
    );
    if (rowCount === 0) throw new ConcurrentEditError();
  });
}

/**
 * Says whether a category's expenses are money out that is not a cost of the
 * business (migration 0042). The owner's; the database refuses anyone else,
 * and a category that buys stock, pays staff or that the app files into
 * itself (SC085).
 */
export async function setCategoryOutsideProfit(
  principal: Principal,
  categoryId: number,
  version: number,
  outsideProfit: boolean,
): Promise<void> {
  await withActor(principal, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE expense_categories SET outside_profit = $3
        WHERE id = $1 AND version = $2 AND outside_profit IS DISTINCT FROM $3`,
      [categoryId, version, outsideProfit],
    );
    if (rowCount === 0) throw new ConcurrentEditError();
  });
}
