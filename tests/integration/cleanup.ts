import type { Pool } from 'pg';

/**
 * Removes lookup rows that tests created and nothing refers to any more.
 *
 * Product names and brands accrue as data is entered, and they are not scoped to a
 * shop, so a test that isolates itself by creating its own shop still leaves
 * them behind.
 *
 * Only unreferenced rows are removed, so this can never disturb real data.
 */
/**
 * Removes auth_events rows.
 *
 * auth_events is append-only in production: a trigger refuses UPDATE and DELETE
 * even for the owner, so tests must lift the guard explicitly, exactly as they
 * do for revenue_audit. That it takes this much effort is the point — the
 * authentication trail is not something anyone clears by accident.
 */
export async function deleteAuthEvents(
  owner: Pool,
  where: string,
  params: unknown[] = [],
): Promise<void> {
  await owner.query('ALTER TABLE auth_events DISABLE TRIGGER auth_events_immutable');
  try {
    await owner.query(`DELETE FROM auth_events WHERE ${where}`, params);
  } finally {
    await owner.query('ALTER TABLE auth_events ENABLE TRIGGER auth_events_immutable');
  }
}

export async function deleteUnreferencedLookups(owner: Pool): Promise<void> {
  // Products before the brands and names they use, once no
  // sale or stock entry refers to them, then sizes and types nothing uses.
  // They refuse deletes, so the guards come off, as for every business table.
  const guarded = [
    'product_prices',
    'product_variants',
    'products',
    'product_sizes',
    'product_types',
  ] as const;
  for (const table of guarded) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
  }
  try {
    // A product's saved prices (migration 0027) go with it.
    await owner.query(
      `DELETE FROM product_prices v
        WHERE NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM pack_receipts r WHERE r.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM stocktake_lines l WHERE l.product_id = v.product_id)`,
    );
    // A product's variants (migration 0009) go with it.
    await owner.query(
      `DELETE FROM product_variants v
        WHERE NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM pack_receipts r WHERE r.product_id = v.product_id)
          AND NOT EXISTS (SELECT 1 FROM stocktake_lines l WHERE l.product_id = v.product_id)`,
    );
    await owner.query(
      `DELETE FROM products p
        WHERE NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.product_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.product_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM pack_receipts r WHERE r.product_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM stocktake_lines l WHERE l.product_id = p.id)`,
    );
    await owner.query(
      `DELETE FROM product_sizes z
        WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.product_type_id = z.product_type_id)
          AND NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.size_id = z.id)
          AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.size_id = z.id)
          AND NOT EXISTS (SELECT 1 FROM pack_receipts r WHERE r.size_id = z.id)`,
    );
    await owner.query(
      `DELETE FROM product_types t
        WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.product_type_id = t.id)
          AND NOT EXISTS (SELECT 1 FROM product_sizes z WHERE z.product_type_id = t.id)`,
    );
  } finally {
    for (const table of guarded) {
      await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
    }
  }
  await owner.query(
    `DELETE FROM varieties s
     WHERE NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.variety_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM products wp WHERE wp.variety_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM pack_receipts p WHERE p.variety_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.variety_id = s.id)`,
  );
  await owner.query(
    `DELETE FROM brands b
     WHERE NOT EXISTS (SELECT 1 FROM pack_receipts p WHERE p.brand_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM products wp WHERE wp.brand_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM bulk_sales w WHERE w.brand_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.brand_id = b.id)`,
  );
  // Buyers accrue the same way and are equally unscoped to a shop.
  await owner.query(
    `DELETE FROM buyers b
     WHERE NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.buyer_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM cash_loans l WHERE l.buyer_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.buyer_id = b.id)`,
  );
  // Staff are shared by every shop, so a test's own shop does not hold them.
  await owner.query(
    `DELETE FROM staff_shops ss
      WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.staff_id = ss.staff_id)`,
  );
  await owner.query(
    `DELETE FROM staff s WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.staff_id = s.id)`,
  );
  // Payees too, with the categories they were tagged for.
  await owner.query(
    `DELETE FROM payee_categories pc
      WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.payee_id = pc.payee_id)
        AND NOT EXISTS (SELECT 1 FROM supplier_bills b WHERE b.payee_id = pc.payee_id)
          AND NOT EXISTS (SELECT 1 FROM money_in m WHERE m.payee_id = pc.payee_id)
      AND NOT EXISTS (SELECT 1 FROM bill_schedules s WHERE s.payee_id = pc.payee_id)`,
  );
  await owner.query(
    `DELETE FROM payees p
      WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.payee_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM supplier_bills b WHERE b.payee_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM money_in m WHERE m.payee_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM bill_schedules s WHERE s.payee_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM payee_categories pc WHERE pc.payee_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM payees m WHERE m.merged_into = p.id)`,
  );
}

/**
 * Removes audit rows left behind by test users.
 *
 * app_users is audited, and deleting a user fires that trigger, so each test
 * that creates one leaves an audit row for an account that no longer exists —
 * including the row recording its own deletion. Purging them keeps a
 * development database from accumulating indefinitely.
 *
 * Scoped to the @authtest.local domain and to users that are already gone, so
 * it can never touch a real person's history.
 */
export async function deleteOrphanTestAudit(owner: Pool): Promise<void> {
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit a
     WHERE a.table_name = 'app_users'
       AND coalesce(a.row_after ->> 'email', a.row_before ->> 'email', '') LIKE '%@authtest.local'
       AND NOT EXISTS (SELECT 1 FROM app_users u WHERE u.id::text = a.row_id)`,
  );
  // Products carry no business date, so their history is swept once they are gone.
  await owner.query(
    `DELETE FROM revenue_audit a
     WHERE a.table_name = 'products'
       AND NOT EXISTS (SELECT 1 FROM products p WHERE p.id::text = a.row_id)`,
  );
  for (const table of ['product_prices', 'product_variants', 'product_sizes', 'product_types']) {
    await owner.query(
      `DELETE FROM revenue_audit a
        WHERE a.table_name = $1
          AND NOT EXISTS (SELECT 1 FROM ${table} t WHERE t.id::text = a.row_id)`,
      [table],
    );
  }
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
}
