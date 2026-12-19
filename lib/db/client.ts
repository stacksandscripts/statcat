// Must come first: it registers the bigint parser the rest of the code assumes.
import './types';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { endPool } from './end-pool';
import { serverEnv } from '@/lib/env';
import * as schema from './schema';

/**
 * Database access.
 *
 * A single pool is shared per process and created on first use, so importing
 * this module during a build does not open a connection. The connection string
 * belongs to a least-privilege application role; no request path uses a
 * PostgreSQL superuser.
 */

let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: serverEnv().DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }
  return pool;
}

let database: ReturnType<typeof drizzle<typeof schema>> | undefined;

export function db() {
  if (!database) {
    database = drizzle(getPool(), { schema });
  }
  return database;
}

/** Closes the pool. Used by tests and by graceful shutdown. */
export async function closeDatabase(): Promise<void> {
  if (pool) {
    const closing = pool;
    pool = undefined;
    database = undefined;
    await endPool(closing);
  }
}
