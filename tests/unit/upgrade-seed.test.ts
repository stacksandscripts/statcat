import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The upgrade check (tests/upgrade/upgrade.ts) can only notice a migration
 * changing data the seed holds, so the seed holds a little of every table of
 * the books. Tables left out are named here, each for a reason: they hold
 * sign-in state, logs, the install's own records or what the assistant keys
 * do, not a business record, or a trigger writes them from rows the seed does
 * hold.
 */
const NOT_BOOKS = new Set([
  // Sign-in, sessions and setup.
  'sessions',
  'sign_in_challenges',
  'two_step_secrets',
  'recovery_codes',
  'setup_code',
  'auth_events',
  // Logs and the install's own records.
  'activity_log',
  'revenue_audit',
  'backup_runs',
  'release_checks',
  'storage_samples',
  'update_requests',
  'business_logos',
  // AI access: keys and the drafts they propose, none of them an entry.
  'claude_keys',
  'claude_key_shops',
  'claude_drafts',
  // Written by triggers from rows the seed holds.
  'stock_balances',
  'product_costs',
]);

function schemaTables(): string[] {
  const schema = readFileSync('lib/db/schema.ts', 'utf8');
  return [...schema.matchAll(/pgTable\(\s*'([a-z_]+)'/g)].map((match) => match[1]!);
}

function seededTables(): Set<string> {
  const seed = readFileSync('tests/upgrade/seed.sql', 'utf8');
  return new Set([...seed.matchAll(/INSERT INTO ([a-z_]+)/g)].map((match) => match[1]!));
}

describe('the upgrade seed', () => {
  it('reads the tables from the schema', () => {
    expect(schemaTables().length).toBeGreaterThan(50);
  });

  it('holds rows in every table of the books', () => {
    const seeded = seededTables();
    const missing = schemaTables().filter((table) => !NOT_BOOKS.has(table) && !seeded.has(table));
    expect(missing).toEqual([]);
  });

  it('leaves out only tables that exist', () => {
    const tables = new Set(schemaTables());
    expect([...NOT_BOOKS].filter((table) => !tables.has(table))).toEqual([]);
  });
});
