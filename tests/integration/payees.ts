/**
 * A payee for test expenses.
 *
 * Every expense other than salary names who it was paid to, from a payee
 * tagged for its category (migration 0033). Tests that are about something
 * else still have to say who, so they share this one, tagged for whichever
 * categories they use. Removed with the other unreferenced lookups
 * (cleanup.ts) once nothing points at it.
 */
export async function testPayee(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> },
  categoryId: number | string,
): Promise<number> {
  const payee = await db.query(
    `INSERT INTO payees (name, normalized_key) VALUES ('Fixture Payee', 'fixture payee')
     ON CONFLICT (normalized_key) DO UPDATE SET is_active = true
     RETURNING id::int`,
  );
  const id = (payee.rows[0] as { id: number }).id;
  await db.query(
    `INSERT INTO payee_categories (payee_id, category_id) VALUES ($1, $2)
     ON CONFLICT (payee_id, category_id) DO UPDATE SET is_active = true`,
    [id, categoryId],
  );
  return id;
}

/** The same, for a category named by its key. */
export async function testPayeeFor(
  db: Parameters<typeof testPayee>[0],
  categoryKey: string,
): Promise<number> {
  const category = await db.query(
    'SELECT id::int FROM expense_categories WHERE normalized_key = $1',
    [categoryKey],
  );
  return testPayee(db, (category.rows[0] as { id: number }).id);
}
