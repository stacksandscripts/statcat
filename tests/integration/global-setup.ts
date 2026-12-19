import { Pool } from 'pg';
import process from 'node:process';
import { loadTestEnvironment } from '../test-database.ts';
import { ensureFixtureBusiness } from '../fixtures/business.ts';

/**
 * Creates the invented business the integration suites record against, once,
 * before any of them start. A fresh install has no shops or categories, so
 * without this every suite would have to make its own.
 *
 * The environment is checked by name in loadTestEnvironment, and again here by
 * asking the server which database it is, before anything is written.
 */
export default async function globalSetup(): Promise<void> {
  loadTestEnvironment();
  const pool = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
    max: 1,
  });
  try {
    const { rows } = await pool.query<{ name: string }>('SELECT current_database() AS name');
    if (!rows[0]!.name.endsWith('_test')) {
      throw new Error(`Refusing to seed "${rows[0]!.name}": it is not a test database.`);
    }
    await ensureFixtureBusiness(pool);
  } finally {
    await pool.end();
  }
}
