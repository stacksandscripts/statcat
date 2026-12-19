/**
 * An install nobody has set up yet, for the first-run suites.
 *
 * First-run setup only opens on an install with no accounts, and the shared
 * test database is full of them, so these suites build a database of their
 * own from the migrations, as a customer's install starts. Its name ends in
 * "_test" like every database the suites touch.
 *
 * Erasable TypeScript with relative imports, so the end-to-end suite can load
 * it as well as the integration suite.
 */
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

/** The end-to-end suite's first-run server works in this database. */
export const FIRST_RUN_DATABASE = 'statcat_first_run_e2e_test';

/** The same connection string, naming another database. */
export function withDatabase(url: string, name: string): string {
  if (!name.endsWith('_test')) throw new Error(`Refusing "${name}": it is not a test database.`);
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

/**
 * Makes the database if it is missing and migrates it, through the schema
 * owner's connection. Safe to repeat.
 */
export async function migrateScratchInstall(ownerUrl: string, name: string): Promise<void> {
  const admin = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!exists.rowCount) await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const owner = new Pool({ connectionString: withDatabase(ownerUrl, name), max: 1 });
  try {
    await migrate(drizzle(owner), { migrationsFolder: 'drizzle' });
  } finally {
    await owner.end();
  }
}

/**
 * Back to an install nobody has set up, as straight after migrating: every
 * table emptied, and the one row the migrations ship (the system "Bad debt"
 * category) put back as they write it. The install's id stays: migrations
 * make it once and nothing may change it, so an emptied install is the same
 * install. Only the schema owner can do this, and
 * only to a database whose name ends in "_test".
 */
export async function emptyInstall(owner: Pool): Promise<void> {
  const { rows } = await owner.query<{ name: string }>('SELECT current_database() AS name');
  if (!rows[0]!.name.endsWith('_test')) {
    throw new Error(`Refusing to empty "${rows[0]!.name}": it is not a test database.`);
  }
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    const tables = await client.query<{ name: string }>(
      `SELECT quote_ident(tablename) AS name FROM pg_tables
       WHERE schemaname = 'public' AND tablename <> 'install_identity'`,
    );
    await client.query(
      `TRUNCATE ${tables.rows.map((table) => table.name).join(', ')} RESTART IDENTITY CASCADE`,
    );
    await client.query(
      `INSERT INTO expense_categories (name, normalized_key, sort_order, is_active, system_key)
       VALUES ('Bad debt', 'bad debt', 900, false, 'bad_debt')`,
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
