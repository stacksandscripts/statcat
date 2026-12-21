import { Pool } from 'pg';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { loadTestEnvironment } from '../test-database.ts';
import { seedE2eUsers } from './seed-users.ts';
import { E2E_LANDLORD, E2E_PAYEE } from './payee.ts';
import { E2E_PRODUCT } from './product.ts';
import { ensureFixtureBusiness, FIRST_SHOP, SECOND_SHOP } from '../fixtures/business.ts';

/**
 * Clears what previous end-to-end runs left behind, before the suite starts.
 *
 * Finding 8. Every spec claims far-future business dates derived from a
 * per-run number, and nothing ever removed those rows. They accumulated, so a
 * later run whose number collided with an earlier one found a stranger's data
 * inside its own query range — two pack receipts on one date made a
 * strict-mode locator match two rows, and `retries: 2` quietly absorbed it.
 *
 * Sweeping first is the fix that actually removes the collision, rather than
 * making one less likely: whatever number a run draws, the range it writes to
 * is empty when it begins.
 *
 * The cut-off is 2090, comfortably after any real business date and before
 * every year the suites use (2096 to 2194 for the specs, in the blocks
 * far-future.ts gives them, 2197 for import.spec.ts, 2198 for the drafts in ai-access.spec.ts,
 * 2199 for mobile.spec.ts,
 * and 2099 onwards in the integration suites). It is deliberately one constant rather than a list, so
 * a spec that picks a new year is swept without anyone remembering to add it.
 *
 * All of it — the sweep, the trigger bypass, the seeded accounts — runs only
 * against a test database. It used to run against whatever `.env` named, which
 * on the install machine is the development database on the machine production runs
 * from. The environment is checked twice: by name before connecting, and by
 * asking the server which database it actually is before anything is deleted.
 */

/** After every real trading date, before every date the suites invent. */
const CUTOFF = '2090-01-01';

/**
 * The two invented shops from tests/fixtures/business.ts: the first counts one
 * counter figure, the second counts two lines. Every spec runs with the
 * switcher showing, as an install with more than one shop does.
 */
export { FIRST_SHOP, SECOND_SHOP } from '../fixtures/business.ts';

/** What every shop shop-management.spec.ts adds is called, so the sweep finds them. */
export const E2E_SHOP_PREFIX = 'E2E ';

export default async function globalSetup(): Promise<void> {
  loadTestEnvironment();
  const url = (process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL)!;

  const pool = new Pool({ connectionString: url, max: 2 });
  try {
    // The second check, against the server rather than the string: a URL can be
    // rewritten by a connection service file or a proxy, the answer to this
    // cannot.
    const { rows } = await pool.query<{ name: string }>('SELECT current_database() AS name');
    if (!rows[0]!.name.endsWith('_test')) {
      throw new Error(`Refusing to sweep "${rows[0]!.name}": it is not a test database.`);
    }

    // This run's password, generated rather than committed. Set here, in the
    // runner, so every Playwright worker inherits it; a password supplied in
    // the environment is respected, for debugging a single spec by hand.
    process.env.E2E_PASSWORD ??= randomBytes(24).toString('base64url');
    await ensureFixtureBusiness(pool);
    await seedE2eUsers(pool, process.env.E2E_PASSWORD);
    // Every spec signs in from this machine, so the wrong passwords some of
    // them try all count toward one address's sign-in limit (migration 0019),
    // and runs close together would lock the next one out. A run starts with
    // none on record. Test database only, checked above.
    await pool.query('ALTER TABLE auth_events DISABLE TRIGGER auth_events_immutable');
    try {
      await pool.query(
        `DELETE FROM auth_events
          WHERE ip_address IN ('127.0.0.1', '::1')
            AND event IN ('login_failure', 'locked_out', 'throttled')`,
      );
    } finally {
      await pool.query('ALTER TABLE auth_events ENABLE TRIGGER auth_events_immutable');
    }
    // Payments reference sales, so they go first or the foreign key refuses.
    // Business rows cannot be hard-deleted: the guard comes off deliberately
    // and briefly, which only the schema owner can do. That it takes this much
    // effort is the point — history is not something anyone removes by
    // accident.
    // Stocktakes (migration 0030): their lines, the adjustments they wrote,
    // the sales a count recorded (migration 0049), then the counts.
    const countTables = ['stocktake_lines', 'stock_movements', 'bulk_sales', 'stocktakes'];
    for (const table of countTables) {
      await pool.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    }
    try {
      const counts = 'SELECT id FROM stocktakes WHERE business_date >= $1';
      await pool.query(`DELETE FROM stocktake_lines WHERE stocktake_id IN (${counts})`, [CUTOFF]);
      await pool.query(`DELETE FROM stock_movements WHERE stocktake_id IN (${counts})`, [CUTOFF]);
      await pool.query(`DELETE FROM bulk_sales WHERE stocktake_id IN (${counts})`, [CUTOFF]);
      await pool.query(`DELETE FROM stocktakes WHERE id IN (${counts})`, [CUTOFF]);
    } finally {
      for (const table of countTables) {
        await pool.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
      }
    }
    // Returns (migration 0029) before the sales they take back, and the stock
    // a return put back before the return it names.
    for (const table of ['stock_movements', 'sale_returns']) {
      await pool.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    }
    try {
      const returns = `SELECT r.id FROM sale_returns r
          LEFT JOIN bulk_sales b ON b.id = r.bulk_sale_id
          LEFT JOIN deferred_sales d ON d.id = r.deferred_sale_id
         WHERE r.business_date >= $1 OR b.business_date >= $1 OR d.business_date >= $1`;
      await pool.query(`DELETE FROM stock_movements WHERE sale_return_id IN (${returns})`, [
        CUTOFF,
      ]);
      await pool.query(`DELETE FROM sale_returns WHERE id IN (${returns})`, [CUTOFF]);
    } finally {
      for (const table of ['stock_movements', 'sale_returns']) {
        await pool.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
      }
    }
    // Repeating bills (migration 0033) come due on real days, so their specs
    // set them up for a payee of their own, and everything from those
    // schedules is swept here: payments, bills, skips and the schedules.
    const fromSchedules = `SELECT s.id FROM bill_schedules s JOIN payees p ON p.id = s.payee_id
                            WHERE p.normalized_key = lower($1)`;
    for (const [table, where] of [
      [
        'expenses',
        `bill_id IN (SELECT id FROM supplier_bills WHERE schedule_id IN (${fromSchedules}))`,
      ],
      ['supplier_bills', `schedule_id IN (${fromSchedules})`],
      ['bill_schedule_skips', `schedule_id IN (${fromSchedules})`],
      ['bill_schedules', `id IN (${fromSchedules})`],
    ] as const) {
      await pool.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
      try {
        await pool.query(`DELETE FROM ${table} WHERE ${where}`, [E2E_LANDLORD]);
      } finally {
        await pool.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
      }
    }
    for (const table of [
      'loan_repayments',
      'deferred_payments',
      'deferred_sales',
      // Before the days they split, which their foreign key points at.
      'counter_revenue_lines',
      'daily_revenue',
      // The till checks of those days (migration 0047).
      'till_checks',
      'expenses',
      // After the payments that point at them (migration 0032).
      'supplier_bills',
      'bulk_sales',
      'pack_receipts',
      // After the sales that are their lines (migration 0008).
      'invoices',
      // Stock received and adjusted (migration 0034).
      'stock_movements',
      // After the repayments and bad debts that point at them.
      'cash_loans',
    ]) {
      await pool.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
      try {
        // A payment is dated the day it is taken, which can be before the sale
        // it pays: a far-future sale paid today. Swept by date alone, it was
        // left behind, and the next run could not delete its sale.
        await pool.query(
          table === 'deferred_payments'
            ? `DELETE FROM deferred_payments WHERE business_date >= $1
                 OR deferred_sale_id IN (SELECT id FROM deferred_sales WHERE business_date >= $1)`
            : table === 'loan_repayments'
              ? `DELETE FROM loan_repayments WHERE business_date >= $1
                   OR cash_loan_id IN (SELECT id FROM cash_loans WHERE business_date >= $1)`
              : table === 'expenses'
                ? // A written-off loan's bad debt is dated the day of the write-off.
                  `DELETE FROM expenses WHERE business_date >= $1
                     OR cash_loan_id IN (SELECT id FROM cash_loans WHERE business_date >= $1)`
                : `DELETE FROM ${table} WHERE business_date >= $1`,
          [CUTOFF],
        );
      } finally {
        await pool.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
      }
    }

    // Money in that is not revenue (migration 0044) is recorded on real
    // days, the only ones its form takes, so every run starts with none.
    await pool.query('ALTER TABLE money_in DISABLE TRIGGER money_in_no_delete');
    try {
      await pool.query('DELETE FROM money_in');
    } finally {
      await pool.query('ALTER TABLE money_in ENABLE TRIGGER money_in_no_delete');
    }

    await pool.query('DELETE FROM closed_periods WHERE period_start >= $1', [CUTOFF]);

    // The business settings, back to an install that has saved none, in case
    // a run of settings.spec.ts stopped before it could put them back. Every
    // other spec expects the product's name and dollars.
    await pool.query('ALTER TABLE business_settings DISABLE TRIGGER business_settings_no_delete');
    try {
      await pool.query('DELETE FROM business_settings');
    } finally {
      await pool.query('ALTER TABLE business_settings ENABLE TRIGGER business_settings_no_delete');
    }

    // Sales tax rates a run added (sales-tax.spec.ts, shop-management.spec.ts,
    // product-sale-tax.spec.ts),
    // once the settings no longer name one and no invoice or counter line
    // left charges it. A line's shop goes further down, so its rate goes on
    // the run after.
    // A product type a run taxed (product-sale-tax.spec.ts) lets its rate go;
    // its sales keep the tax by name and percent.
    await pool.query(
      `UPDATE product_types SET tax_rate_id = NULL
        WHERE tax_rate_id IN (SELECT id FROM tax_rates WHERE name LIKE 'Invented tax %')`,
    );
    await pool.query('ALTER TABLE tax_rates DISABLE TRIGGER tax_rates_no_delete');
    try {
      await pool.query(
        `DELETE FROM tax_rates t
          WHERE t.name LIKE 'Invented tax %'
            AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.tax_rate_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM revenue_lines l WHERE l.tax_rate_id = t.id)`,
      );
    } finally {
      await pool.query('ALTER TABLE tax_rates ENABLE TRIGGER tax_rates_no_delete');
    }

    // The audit trail refuses its own deletes, including for the owner.
    await pool.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
    try {
      await pool.query(
        `DELETE FROM revenue_audit
          WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date') >= $1
             OR coalesce(row_after ->> 'period_start', row_before ->> 'period_start') >= $1`,
        [CUTOFF],
      );
    } finally {
      await pool.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
    }

    // Buyers, brands and product names accrue from the entry forms and carry
    // no business date, so the sweep above misses them and the suite leaves
    // them behind too. Only unreferenced rows go, which is what makes this
    // safe to run against a database holding real data.
    // Products too, once nothing sold or received refers to them, and before
    // the brands and names they use; then sizes and types no product or sale
    // uses (migrations 0034 and 0001).
    for (const table of [
      'product_prices',
      'product_variants',
      'products',
      'product_sizes',
      'product_types',
    ]) {
      await pool.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    }
    try {
      // A product's saved prices (migration 0027) go with it.
      await pool.query(
        `DELETE FROM product_prices v
          WHERE NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.product_id = v.product_id)
            AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.product_id = v.product_id)
            AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = v.product_id)
            AND NOT EXISTS (SELECT 1 FROM pack_receipts r WHERE r.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM stocktake_lines l WHERE l.product_id = v.product_id)`,
      );
      // A product's variants (migration 0009) go with it.
      await pool.query(
        `DELETE FROM product_variants v
          WHERE NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.product_id = v.product_id)
            AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.product_id = v.product_id)
            AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = v.product_id)
            AND NOT EXISTS (SELECT 1 FROM pack_receipts r WHERE r.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM stocktake_lines l WHERE l.product_id = v.product_id)`,
      );
      await pool.query(
        `DELETE FROM products p
          WHERE NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.product_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.product_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM pack_receipts r WHERE r.product_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM stocktake_lines l WHERE l.product_id = p.id)`,
      );
      await pool.query(
        `DELETE FROM product_sizes z
          WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.product_type_id = z.product_type_id)
            AND NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.size_id = z.id)
            AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.size_id = z.id)
            AND NOT EXISTS (SELECT 1 FROM pack_receipts r WHERE r.size_id = z.id)`,
      );
      await pool.query(
        `DELETE FROM product_types t
          WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.product_type_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM product_sizes z WHERE z.product_type_id = t.id)`,
      );
    } finally {
      for (const table of [
        'product_prices',
        'product_variants',
        'products',
        'product_sizes',
        'product_types',
      ]) {
        await pool.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
      }
    }
    await pool.query(
      `DELETE FROM varieties s
        WHERE NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.variety_id = s.id)
          AND NOT EXISTS (SELECT 1 FROM products wp WHERE wp.variety_id = s.id)
          AND NOT EXISTS (SELECT 1 FROM pack_receipts p WHERE p.variety_id = s.id)
          AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.variety_id = s.id)`,
    );
    await pool.query(
      `DELETE FROM brands b
        WHERE NOT EXISTS (SELECT 1 FROM pack_receipts p WHERE p.brand_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM products wp WHERE wp.brand_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.brand_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.brand_id = b.id)`,
    );
    await pool.query(
      `DELETE FROM buyers b
        WHERE NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.buyer_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM cash_loans l WHERE l.buyer_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.buyer_id = b.id)`,
    );
    // Shops shop-management.spec.ts added, named for it, once the sweeps above
    // have removed their entries and buyers; and the fixture shops back to
    // trading, in case a run stopped before it could put one back.
    await pool.query(
      `UPDATE sessions SET shop_id = NULL
        WHERE shop_id IN (SELECT id FROM shops WHERE name LIKE $1)`,
      [`${E2E_SHOP_PREFIX}%`],
    );
    await pool.query(
      `DELETE FROM revenue_lines WHERE shop_id IN (SELECT id FROM shops WHERE name LIKE $1)`,
      [`${E2E_SHOP_PREFIX}%`],
    );
    // The shops a spec's staff worked in go before the shops and the staff.
    await pool.query(
      `DELETE FROM staff_shops ss
        WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.staff_id = ss.staff_id)
           OR ss.shop_id IN (SELECT id FROM shops WHERE name LIKE $1)`,
      [`${E2E_SHOP_PREFIX}%`],
    );
    await pool.query('DELETE FROM shops WHERE name LIKE $1', [`${E2E_SHOP_PREFIX}%`]);
    await pool.query(
      'UPDATE shops SET retired_at = NULL WHERE retired_at IS NOT NULL AND name = ANY($1)',
      [[FIRST_SHOP, SECOND_SHOP]],
    );
    // Staff are added by the specs that record salary, and named by nothing
    // once the far-future expenses above are gone.
    await pool.query(
      `DELETE FROM staff s WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.staff_id = s.id)`,
    );
    // Payees likewise, with their categories (migration 0033).
    await pool.query(
      `DELETE FROM payee_categories pc
        WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.payee_id = pc.payee_id)
          AND NOT EXISTS (SELECT 1 FROM supplier_bills b WHERE b.payee_id = pc.payee_id)
          AND NOT EXISTS (SELECT 1 FROM money_in m WHERE m.payee_id = pc.payee_id)
        AND NOT EXISTS (SELECT 1 FROM bill_schedules s WHERE s.payee_id = pc.payee_id)`,
    );
    await pool.query(
      `DELETE FROM payees p
        WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.payee_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM supplier_bills b WHERE b.payee_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM money_in m WHERE m.payee_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM bill_schedules s WHERE s.payee_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM payee_categories pc WHERE pc.payee_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM payees m WHERE m.merged_into = p.id)`,
    );
    // Which categories buy stock is put back as no spec has set it, so the
    // profit spec finds its notice (migration 0031).
    await pool.query('UPDATE expense_categories SET buys_stock = false WHERE buys_stock');
    await pool.query('UPDATE expense_categories SET outside_profit = false WHERE outside_profit');
    // Every expense other than salary names who it was paid to, so the specs
    // that record one for another reason choose this payee, paid under every
    // category that is not salary.
    await pool.query(
      `WITH payee AS (
         INSERT INTO payees (name, normalized_key) VALUES ($1, lower($1))
         ON CONFLICT (normalized_key) DO UPDATE SET is_active = true
         RETURNING id
       )
       INSERT INTO payee_categories (payee_id, category_id)
       SELECT payee.id, c.id FROM payee, expense_categories c WHERE NOT c.pays_staff
       ON CONFLICT (payee_id, category_id) DO UPDATE SET is_active = true`,
      [E2E_PAYEE],
    );
    // And one for the repeating bills spec alone, whose bills fall on real
    // days and are swept above.
    await pool.query(
      `WITH payee AS (
         INSERT INTO payees (name, normalized_key) VALUES ($1, lower($1))
         ON CONFLICT (normalized_key) DO UPDATE SET is_active = true
         RETURNING id
       )
       INSERT INTO payee_categories (payee_id, category_id)
       SELECT payee.id, c.id FROM payee, expense_categories c WHERE NOT c.pays_staff
       ON CONFLICT (payee_id, category_id) DO UPDATE SET is_active = true`,
      [E2E_LANDLORD],
    );
    // Every new bulk or credit sale names a product with stock to sell, in a
    // size of its type (migrations 0034 and 0001), so the specs that record
    // one for another reason choose this one: a type sold by weight in QP, HP
    // and LB, and a product of it. Its stock is a far-future receipt into
    // every shop, since each shop sells only its own (migration 0010), swept
    // and received again each run, and far more than a run sells.
    await pool.query(
      `WITH type AS (
         INSERT INTO product_types (name, normalized_key, unit_kind)
         VALUES ($1, lower($1), 'weight')
         ON CONFLICT (normalized_key) DO UPDATE SET is_active = true RETURNING id
       )
       INSERT INTO product_sizes (product_type_id, label, normalized_key, amount, sort_order)
       SELECT type.id, size.label, lower(size.label), size.amount, size.sort_order
         FROM type, (VALUES ('QP', 112, 0), ('HP', 224, 1), ('LB', 448, 2))
              AS size (label, amount, sort_order)
       ON CONFLICT (product_type_id, normalized_key) DO UPDATE SET is_active = true`,
      [E2E_PRODUCT.type],
    );
    await pool.query(
      `WITH brand AS (
         INSERT INTO brands (name, normalized_key) VALUES ($1, lower($1))
         ON CONFLICT (normalized_key) DO UPDATE SET is_active = true RETURNING id
       ), variety AS (
         INSERT INTO varieties (canonical_name, normalized_key) VALUES ($2, lower($2))
         ON CONFLICT (normalized_key) DO UPDATE SET is_active = true RETURNING id
       ), product AS (
         INSERT INTO products (product_type_id, brand_id, variety_id)
         SELECT (SELECT id FROM product_types WHERE normalized_key = lower($3)), brand.id, variety.id
           FROM brand, variety
         ON CONFLICT (product_type_id, brand_id, variety_id) DO UPDATE SET is_active = true
         RETURNING id
       )
       INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
       SELECT shop.id, $4, product.id, 'receipt', 9000000 FROM product, shops shop WHERE shop.retired_at IS NULL`,
      [E2E_PRODUCT.brand, E2E_PRODUCT.variety, E2E_PRODUCT.type, CUTOFF],
    );
  } finally {
    await pool.end();
  }
}
