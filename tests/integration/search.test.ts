import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import process from 'node:process';
import { hasSearchableTerms, search, HIGHLIGHT_START, HIGHLIGHT_END } from '@/lib/search/queries';
import { closeDatabase } from '@/lib/db/client';
import { deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Searching the books, against a real database.
 *
 * The phase exists for one scenario: an entry written a year ago is needed
 * again and nobody remembers the date. So the tests are about finding it — by
 * a phrase, by a word that has since been inflected differently, and narrowed
 * by when it happened and what kind of entry it was.
 *
 * Fixtures live in 2099 so the suite's sweep removes them; business rows cannot
 * be hard-deleted, so cleanup lifts the guard deliberately and briefly, which
 * only the schema owner can do.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
let shopId: number;
let saleId: number;

/** Every fixture date, so the range filter has something to exclude. */
const EARLY = '2099-03-01';
const MID = '2099-03-02';
const LATE = '2099-03-05';
const MUCH_LATER = '2101-01-01';

async function clearSearchRows(): Promise<void> {
  // Payments reference sales, so they go first or the foreign key refuses.
  for (const table of [
    'deferred_payments',
    'deferred_sales',
    'daily_revenue',
    'expenses',
    'pack_receipts',
    'stock_movements',
  ]) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE business_date >= '2099-01-01'`);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }

  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date') >= '2099-01-01'`,
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
}

/** A reference row by name, created if this is the first test to want it. */
async function ref(table: string, column: string, name: string): Promise<number> {
  const { rows } = await owner.query<{ id: number }>(
    `INSERT INTO ${table} (${column}, normalized_key) VALUES ($1, lower($1))
     ON CONFLICT (normalized_key) DO UPDATE SET ${column} = EXCLUDED.${column}
     RETURNING id`,
    [name],
  );
  return rows[0]!.id;
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  await clearSearchRows();

  const { rows: shop } = await owner.query<{ id: number }>(
    'SELECT id FROM shops ORDER BY id LIMIT 1',
  );
  shopId = shop[0]!.id;

  const { rows: category } = await owner.query<{ id: number }>(
    `SELECT id FROM expense_categories WHERE normalized_key = 'premises'`,
  );
  const brandId = await ref('brands', 'name', 'Searchtest Supplier');
  const strainId = await ref('varieties', 'canonical_name', 'Searchtest Strain');
  // A credit sale is of a product with stock, in one of its type's sizes
  //.
  const { rows: type } = await owner.query<{ id: number }>(
    `INSERT INTO product_types (name, normalized_key, unit_kind)
     VALUES ('Searchtest Type', 'searchtest type', 'weight')
     ON CONFLICT (normalized_key) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
  );
  const { rows: size } = await owner.query<{ id: number }>(
    `INSERT INTO product_sizes (product_type_id, label, normalized_key, amount)
     VALUES ($1, 'HP', 'hp', 224)
     ON CONFLICT (product_type_id, normalized_key) DO UPDATE SET label = EXCLUDED.label
     RETURNING id`,
    [type[0]!.id],
  );
  const { rows: product } = await owner.query<{ id: number }>(
    `INSERT INTO products (product_type_id, brand_id, variety_id) VALUES ($1, $2, $3)
     ON CONFLICT (product_type_id, brand_id, variety_id) DO UPDATE SET is_active = true
     RETURNING id`,
    [type[0]!.id, brandId, strainId],
  );
  // Buyers belong to a shop, so the shared helper's conflict target does not fit.
  const { rows: buyer } = await owner.query<{ id: number }>(
    `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ($1, $2, lower($2))
     ON CONFLICT (shop_id, normalized_key) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [shopId, 'Searchtest Buyer'],
  );
  const buyerId = buyer[0]!.id;

  // Counter revenue: contains "awning" and "repair" but never adjacently, so a
  // quoted phrase must not match it while a two-word search does.
  await owner.query(
    `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, notes)
     VALUES ($1, $2, 120000, 'Awning blew off overnight; the door repair is booked for Monday')`,
    [shopId, EARLY],
  );

  // The expense is the row the phrase search should find.
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, notes, payee_id)
     VALUES ($1, $2, 45000, $3, 'Paid the landlord for the awning repair in full', $4)`,
    [shopId, MID, category[0]!.id, await testPayee(owner, category[0]!.id)],
  );

  await owner.query(
    `INSERT INTO pack_receipts
       (shop_id, business_date, product_id, size_id, expected_quantity, actual_quantity, notes)
     VALUES ($1, $2, $3, $4, 10, 8, 'Short by two, supplier promised a credit next delivery')`,
    [shopId, LATE, product[0]!.id, size[0]!.id],
  );

  await owner.query(
    `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
     VALUES ($1, $2, $3, 'receipt', 448)`,
    [shopId, LATE, product[0]!.id],
  );
  const { rows: sale } = await owner.query<{ id: number }>(
    `INSERT INTO deferred_sales
       (shop_id, business_date, buyer_id, product_id, size_id, quantity, unit_price_cents, notes)
     VALUES ($1, $2, $3, $4, $5, 1, 90000, 'Running tab for the regular, settling on Friday')
     RETURNING id`,
    [shopId, LATE, buyerId, product[0]!.id, size[0]!.id],
  );
  saleId = sale[0]!.id;

  await owner.query(
    `INSERT INTO deferred_payments (shop_id, deferred_sale_id, business_date, amount_cents, notes)
     VALUES ($1, $2, $3, 45000, 'Settled half the tab, awning money')`,
    [shopId, saleId, LATE],
  );

  // Far outside the range the filtering tests ask for. It carries both words
  // so the stemming test still sees it, but deliberately not adjacently —
  // otherwise it would match the quoted phrase too and that test would be
  // asserting the fixture rather than the behaviour.
  await owner.query(
    `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, notes)
     VALUES ($1, $2, 99000, 'Another repair, years later, new awning ordered')`,
    [shopId, MUCH_LATER],
  );
});

afterAll(async () => {
  await clearSearchRows();
  await deleteUnreferencedLookups(owner);
  await owner.end();
  await closeDatabase();
});

const ALL = { shopId: 0, from: '2099-01-01', to: '2199-01-01', kinds: [] as never[] };
const run = (query: string, overrides: Partial<Parameters<typeof search>[0]> = {}) =>
  search({ ...ALL, shopId, query, ...overrides });

describe('finding an entry by what was written on it', () => {
  it('finds an entry from a phrase in its note', async () => {
    // The exit criterion for the phase.
    const hits = await run('landlord');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.kind).toBe('expense');
    expect(hits[0]!.businessDate).toBe(MID);
    expect(hits[0]!.amountCents).toBe(45000);
  });

  it('matches a word that was written in a different form', async () => {
    // "repairs" must find "repair". This is the whole reason for a tsvector
    // rather than LIKE with a trailing wildcard.
    const hits = await run('repairs');
    const dates = hits.map((h) => h.businessDate).sort();
    expect(dates).toEqual([EARLY, MID, MUCH_LATER].sort());
  });

  it('honours a quoted phrase, rather than matching the words anywhere', async () => {
    // The counter-revenue note has both words far apart; only the expense has
    // them adjacent. Without phrase support both would come back and the
    // quoting would be silently decorative.
    const hits = await run('"awning repair"');
    expect(hits.map((h) => h.kind)).toEqual(['expense']);
  });

  it('excludes a word with a leading minus', async () => {
    const hits = await run('awning -landlord');
    expect(hits.every((h) => h.kind !== 'expense')).toBe(true);
    expect(hits.length).toBeGreaterThan(0);
  });

  it('returns nothing for a query it was never given', async () => {
    // Guarded before the database is touched: an empty search is not a search.
    expect(await run('')).toEqual([]);
    expect(await run('   ')).toEqual([]);
  });
});

describe('narrowing', () => {
  it('filters by date range', async () => {
    const hits = await run('awning', { from: '2099-01-01', to: MID });
    expect(hits.map((h) => h.businessDate).sort()).toEqual([EARLY, MID]);
  });

  it('filters by kind', async () => {
    const hits = await run('awning', { kinds: ['payment'] });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.kind).toBe('payment');
  });

  it('treats no kind as every kind', async () => {
    const all = await run('awning', { kinds: [] });
    expect(new Set(all.map((h) => h.kind)).size).toBeGreaterThan(1);
  });

  it('respects the result limit', async () => {
    const hits = await run('awning', { limit: 1 });
    expect(hits).toHaveLength(1);
  });
});

describe('what a result says', () => {
  it('links each result to the screen that owns it', async () => {
    const [pack] = await run('supplier promised');
    expect(pack!.href).toBe('/deliveries');

    const [credit] = await run('settling');
    expect(credit!.href).toBe('/deferred');

    const [expense] = await run('landlord');
    // Entries that appear on a day go to that day.
    expect(expense!.href).toBe(`/days/${MID}`);
  });

  it('names what the entry was about', async () => {
    const [credit] = await run('settling');
    expect(credit!.label).toBe('Searchtest Buyer');

    const [expense] = await run('landlord');
    expect(expense!.label).toBe('Premises');
  });

  it('marks the matching words in the snippet', async () => {
    const [hit] = await run('landlord');
    expect(hit!.snippet).toContain(`${HIGHLIGHT_START}landlord${HIGHLIGHT_END}`);
  });

  it('orders by rank, best first', async () => {
    const hits = await run('awning');
    const ranks = hits.map((h) => h.rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => b - a));
  });
});

describe('entries that were voided', () => {
  it('still finds them, and says so', async () => {
    // A voided entry is still something that happened. Hiding it would make
    // search quietly disagree with the day it belongs to, which shows it.
    await owner.query(
      `UPDATE daily_revenue SET voided_at = now(), void_reason = 'counted twice'
        WHERE shop_id = $1 AND business_date = $2`,
      [shopId, EARLY],
    );
    try {
      const hits = await run('awning', { from: '2099-01-01', to: EARLY });
      expect(hits).toHaveLength(1);
      expect(hits[0]!.isVoided).toBe(true);
    } finally {
      await owner.query(
        `UPDATE daily_revenue SET voided_at = NULL, void_reason = NULL
          WHERE shop_id = $1 AND business_date = $2`,
        [shopId, EARLY],
      );
    }
  });
});

describe('queries that cannot match anything', () => {
  it('reports a stopword-only query as having nothing to search for', async () => {
    // Distinct from "no results": the difference is whether the books were
    // actually consulted, and a reader deciding if an entry exists needs to
    // know which answer they are being given.
    expect(await hasSearchableTerms('the and of')).toBe(false);
    expect(await hasSearchableTerms('')).toBe(false);
    expect(await hasSearchableTerms('awning')).toBe(true);
  });
});

describe('the index behind it', () => {
  it('can answer a text match from the GIN index rather than a scan', async () => {
    // The fixtures are far too small for the planner to prefer an index, so
    // sequential scans are disabled for this one statement. That does not prove
    // the index is used in production — it proves the query is shaped so the
    // index *can* serve it, which is the thing a future edit might break.
    //
    // The text predicate stands alone here, without the shop filter. With both,
    // the planner satisfies shop_id from the composite btree and rechecks the
    // vector as an ordinary filter — a perfectly good plan that says nothing
    // about whether the GIN index works, which is what this test is for.
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT id FROM daily_revenue
          WHERE search_vector @@ websearch_to_tsquery('english'::regconfig, $1)`,
        ['awning'],
      );
      const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(plan).toContain('daily_revenue_search_idx');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
