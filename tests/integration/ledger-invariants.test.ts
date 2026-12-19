import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';

/**
 * Ledger rules the database holds on its own (migration 0002), each checked
 * with direct SQL as the application role, because a rule that a statement
 * can break is one a bug can eventually break.
 *
 * Found by the pre-release review:
 *
 *  - an entry's shop, and what a payment, repayment or counter line belongs
 *    to, could be changed after the fact (SC036), which moved a repayment off
 *    a written-off loan, left a sale's payments in another shop, and let a
 *    member move a closed-period entry to another shop;
 *  - a write-off could be undone, or a written-off loan voided, leaving its
 *    bad-debt expense behind; a written-off credit sale still took payments
 *    (SC037);
 *  - any account could close, reopen, re-close or redraw a closed period
 *    (SC038);
 *  - two owners demoted at once could each see the other still an owner and
 *    leave none;
 *  - several trigger functions ran with the caller's search_path, so a
 *    temporary table could stand in for a real one inside them.
 *
 * Every test runs in a transaction that is rolled back, as the application
 * role (SET LOCAL ROLE), with the acting account set the way withActor sets it.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

const MEMBER = '31111111-1111-1111-1111-111111111111';
const ADMIN = '32222222-2222-2222-2222-222222222222';

let pool: Pool;

beforeAll(() => {
  pool = new Pool({ connectionString: OWNER_URL, max: 4 });
});

afterAll(async () => {
  await pool.end();
});

interface Seed {
  shopA: number;
  shopB: number;
  buyerA: number;
  buyerB: number;
  productId: number;
  sizeId: number;
}

/** Runs a body in a transaction that is always rolled back. */
async function inRollback(fn: (c: PoolClient, seed: Seed) => Promise<void>): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const seed = await seedLedger(c);
    await c.query('SET LOCAL ROLE statcat_app');
    await actAs(c, MEMBER, 'member');
    await fn(c, seed);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

async function actAs(c: PoolClient, id: string, role: 'member' | 'admin') {
  await c.query(`SELECT set_config('app.actor_id', $1, true)`, [id]);
  await c.query(`SELECT set_config('app.actor_role', $1, true)`, [role]);
}

/** Two shops of its own, a buyer in each, and a product with stock. */
async function seedLedger(c: PoolClient): Promise<Seed> {
  const tag = randomUUID().slice(0, 8);
  await c.query(
    `INSERT INTO app_users (id, email, role) VALUES
       ($1, 'ledger-member@authtest.local', 'member'), ($2, 'ledger-admin@authtest.local', 'admin')
     ON CONFLICT (id) DO NOTHING`,
    [MEMBER, ADMIN],
  );
  const shops = await c.query<{ id: number }>(
    `INSERT INTO shops (name) VALUES ($1), ($2) RETURNING id`,
    [`Ledger A ${tag}`, `Ledger B ${tag}`],
  );
  const [shopA, shopB] = shops.rows.map((r) => Number(r.id)) as [number, number];
  const buyers = await c.query<{ id: number }>(
    `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ($1, 'Pat', 'pat'), ($2, 'Pat', 'pat')
     RETURNING id`,
    [shopA, shopB],
  );
  const [buyerA, buyerB] = buyers.rows.map((r) => Number(r.id)) as [number, number];
  const type = await c.query<{ id: number }>(
    `INSERT INTO product_types (name, normalized_key, unit_kind) VALUES ($1, $1, 'count') RETURNING id`,
    [`ledger type ${tag}`],
  );
  const size = await c.query<{ id: number }>(
    'SELECT id FROM product_sizes WHERE product_type_id = $1',
    [type.rows[0]!.id],
  );
  const brand = await c.query<{ id: number }>(
    `INSERT INTO brands (name, normalized_key) VALUES ($1, $1) RETURNING id`,
    [`ledger brand ${tag}`],
  );
  const variety = await c.query<{ id: number }>(
    `INSERT INTO varieties (canonical_name, normalized_key) VALUES ($1, $1) RETURNING id`,
    [`ledger item ${tag}`],
  );
  const product = await c.query<{ id: number }>(
    `INSERT INTO products (product_type_id, brand_id, variety_id) VALUES ($1, $2, $3) RETURNING id`,
    [type.rows[0]!.id, brand.rows[0]!.id, variety.rows[0]!.id],
  );
  const productId = Number(product.rows[0]!.id);
  await c.query(
    `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
     VALUES ($1, '2160-01-01', $2, 'receipt', 100)`,
    [shopA, productId],
  );
  return { shopA, shopB, buyerA, buyerB, productId, sizeId: Number(size.rows[0]!.id) };
}

/** Asserts a statement is refused with a SQLSTATE, then rewinds to before it. */
async function refused(c: PoolClient, code: string, sql: string, params: unknown[] = []) {
  await c.query('SAVEPOINT attempt');
  await expect(c.query(sql, params)).rejects.toMatchObject({ code });
  await c.query('ROLLBACK TO SAVEPOINT attempt');
}

async function loan(c: PoolClient, s: Seed, principal = 10_000): Promise<number> {
  const { rows } = await c.query<{ id: number }>(
    `INSERT INTO cash_loans (shop_id, business_date, buyer_id, principal_cents)
     VALUES ($1, '2160-02-01', $2, $3) RETURNING id`,
    [s.shopA, s.buyerA, principal],
  );
  return Number(rows[0]!.id);
}

async function repay(c: PoolClient, s: Seed, loanId: number, cents: number): Promise<number> {
  const { rows } = await c.query<{ id: number }>(
    `INSERT INTO loan_repayments (shop_id, cash_loan_id, business_date, amount_cents)
     VALUES ($1, $2, '2160-02-02', $3) RETURNING id`,
    [s.shopA, loanId, cents],
  );
  return Number(rows[0]!.id);
}

async function creditSale(c: PoolClient, s: Seed): Promise<number> {
  const { rows } = await c.query<{ id: number }>(
    `INSERT INTO deferred_sales
       (shop_id, business_date, buyer_id, brand_id, variety_id, product_id, size_id, size_label,
        size_amount, quantity, unit_price_cents)
     SELECT $1, '2160-02-01', $2, p.brand_id, p.variety_id, p.id, $4, 'Each', 1, 2, 1000
       FROM products p WHERE p.id = $3
     RETURNING id`,
    [s.shopA, s.buyerA, s.productId, s.sizeId],
  );
  return Number(rows[0]!.id);
}

async function pay(c: PoolClient, s: Seed, saleId: number, cents: number): Promise<number> {
  const { rows } = await c.query<{ id: number }>(
    `INSERT INTO deferred_payments (shop_id, deferred_sale_id, business_date, amount_cents)
     VALUES ($1, $2, '2160-02-02', $3) RETURNING id`,
    [s.shopA, saleId, cents],
  );
  return Number(rows[0]!.id);
}

const writeOff = (table: 'cash_loans' | 'deferred_sales', id: number) =>
  `UPDATE ${table} SET written_off_at = now(), write_off_reason = 'gone' WHERE id = ${id}`;

describe('what an entry belongs to is fixed (SC036)', () => {
  it('refuses moving a repayment off a written-off loan onto another', async () => {
    await inRollback(async (c, s) => {
      const first = await loan(c, s);
      const second = await loan(c, s);
      const repayment = await repay(c, s, first, 3_000);
      await c.query(writeOff('cash_loans', first));
      await refused(c, 'SC036', 'UPDATE loan_repayments SET cash_loan_id = $2 WHERE id = $1', [
        repayment,
        second,
      ]);
    });
  });

  it('refuses moving a credit payment to another sale', async () => {
    await inRollback(async (c, s) => {
      const first = await creditSale(c, s);
      const second = await creditSale(c, s);
      const payment = await pay(c, s, first, 500);
      await refused(
        c,
        'SC036',
        'UPDATE deferred_payments SET deferred_sale_id = $2 WHERE id = $1',
        [payment, second],
      );
    });
  });

  it('refuses moving a loan or a credit sale to another shop, leaving its payments behind', async () => {
    await inRollback(async (c, s) => {
      const loanId = await loan(c, s);
      await repay(c, s, loanId, 1_000);
      await refused(c, 'SC036', 'UPDATE cash_loans SET shop_id = $2, buyer_id = $3 WHERE id = $1', [
        loanId,
        s.shopB,
        s.buyerB,
      ]);
      const saleId = await creditSale(c, s);
      await pay(c, s, saleId, 500);
      await refused(
        c,
        'SC036',
        'UPDATE deferred_sales SET shop_id = $2, buyer_id = $3 WHERE id = $1',
        [saleId, s.shopB, s.buyerB],
      );
    });
  });

  it('refuses a member moving a closed-period entry to another shop', async () => {
    await inRollback(async (c, s) => {
      const { rows } = await c.query<{ id: number }>(
        `INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
         VALUES ($1, '2160-03-10', 100) RETURNING id`,
        [s.shopA],
      );
      await actAs(c, ADMIN, 'admin');
      await c.query(
        `INSERT INTO closed_periods (shop_id, period_start, period_end)
         VALUES ($1, '2160-03-01', '2160-03-31')`,
        [s.shopA],
      );
      await actAs(c, MEMBER, 'member');
      // The closed-period guard now speaks first (SC001, migration 0003); with
      // the period open, the same move is refused by SC036 like any other.
      await refused(c, 'SC001', 'UPDATE daily_revenue SET shop_id = $2 WHERE id = $1', [
        rows[0]!.id,
        s.shopB,
      ]);
      await c.query('RESET ROLE');
      await c.query('UPDATE closed_periods SET reopened_at = now() WHERE shop_id = $1', [s.shopA]);
      await c.query('SET LOCAL ROLE statcat_app');
      await refused(c, 'SC036', 'UPDATE daily_revenue SET shop_id = $2 WHERE id = $1', [
        rows[0]!.id,
        s.shopB,
      ]);
    });
  });

  it('refuses moving a counter line to another day', async () => {
    await inRollback(async (c, s) => {
      await c.query('RESET ROLE');
      const line = await c.query<{ id: number }>(
        `INSERT INTO revenue_lines (shop_id, name, normalized_key) VALUES ($1, 'Till', 'till')
         RETURNING id`,
        [s.shopA],
      );
      await c.query('SET LOCAL ROLE statcat_app');
      const days = await c.query<{ id: number }>(
        `INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
         VALUES ($1, '2160-04-01', 100), ($1, '2160-04-02', 100) RETURNING id`,
        [s.shopA],
      );
      const [first, second] = days.rows.map((r) => Number(r.id)) as [number, number];
      const lines = await c.query<{ id: number }>(
        `INSERT INTO counter_revenue_lines (daily_revenue_id, line_id, shop_id, business_date, amount_cents)
         VALUES ($1, $2, $3, '2160-04-01', 100) RETURNING id`,
        [first, line.rows[0]!.id, s.shopA],
      );
      await refused(
        c,
        'SC036',
        `UPDATE counter_revenue_lines SET daily_revenue_id = $2, business_date = '2160-04-02'
          WHERE id = $1`,
        [lines.rows[0]!.id, second],
      );
    });
  });

  it('still lets a correction change what it should', async () => {
    await inRollback(async (c, s) => {
      const loanId = await loan(c, s);
      const repayment = await repay(c, s, loanId, 1_000);
      await c.query('UPDATE loan_repayments SET amount_cents = 2000 WHERE id = $1', [repayment]);
      await c.query('UPDATE cash_loans SET principal_cents = 20000 WHERE id = $1', [loanId]);
      const saleId = await creditSale(c, s);
      const payment = await pay(c, s, saleId, 500);
      await c.query('UPDATE deferred_payments SET amount_cents = 600 WHERE id = $1', [payment]);
      await c.query(
        `UPDATE deferred_payments SET voided_at = now(), void_reason = 'typo' WHERE id = $1`,
        [payment],
      );
    });
  });
});

describe('a write-off is final (SC037)', () => {
  it('refuses undoing a loan write-off, or voiding the written-off loan', async () => {
    await inRollback(async (c, s) => {
      const loanId = await loan(c, s);
      await c.query(writeOff('cash_loans', loanId));
      await refused(c, 'SC037', 'UPDATE cash_loans SET written_off_at = NULL WHERE id = $1', [
        loanId,
      ]);
      await refused(
        c,
        'SC037',
        `UPDATE cash_loans SET voided_at = now(), void_reason = 'oops' WHERE id = $1`,
        [loanId],
      );
      await refused(c, 'SC037', 'UPDATE cash_loans SET principal_cents = 1 WHERE id = $1', [
        loanId,
      ]);
    });
  });

  it('refuses undoing a credit write-off, or changing or voiding the sale', async () => {
    await inRollback(async (c, s) => {
      const saleId = await creditSale(c, s);
      // A credit write-off is an administrator's (SC039, migration 0003).
      await actAs(c, ADMIN, 'admin');
      await c.query(writeOff('deferred_sales', saleId));
      await actAs(c, MEMBER, 'member');
      await refused(c, 'SC037', 'UPDATE deferred_sales SET written_off_at = NULL WHERE id = $1', [
        saleId,
      ]);
      await refused(c, 'SC037', 'UPDATE deferred_sales SET quantity = 1 WHERE id = $1', [saleId]);
      await refused(
        c,
        'SC037',
        `UPDATE deferred_sales SET voided_at = now(), void_reason = 'oops' WHERE id = $1`,
        [saleId],
      );
    });
  });

  it('refuses a payment against a written-off credit sale, and fixes its earlier ones', async () => {
    await inRollback(async (c, s) => {
      const saleId = await creditSale(c, s);
      const payment = await pay(c, s, saleId, 500);
      // A credit write-off is an administrator's (SC039, migration 0003).
      await actAs(c, ADMIN, 'admin');
      await c.query(writeOff('deferred_sales', saleId));
      await actAs(c, MEMBER, 'member');
      await refused(
        c,
        'SC037',
        `INSERT INTO deferred_payments (shop_id, deferred_sale_id, business_date, amount_cents)
         VALUES ($1, $2, '2160-02-03', 100)`,
        [s.shopA, saleId],
      );
      await refused(c, 'SC037', 'UPDATE deferred_payments SET amount_cents = 100 WHERE id = $1', [
        payment,
      ]);
      await refused(
        c,
        'SC037',
        `UPDATE deferred_payments SET voided_at = now(), void_reason = 'x' WHERE id = $1`,
        [payment],
      );
    });
  });

  it('still lets a merge repoint a written-off sale or loan to another buyer', async () => {
    await inRollback(async (c, s) => {
      const other = await c.query<{ id: number }>(
        `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ($1, 'Pat B', 'pat b') RETURNING id`,
        [s.shopA],
      );
      const saleId = await creditSale(c, s);
      const loanId = await loan(c, s);
      // A credit write-off is an administrator's (SC039, migration 0003).
      await actAs(c, ADMIN, 'admin');
      await c.query(writeOff('deferred_sales', saleId));
      await actAs(c, MEMBER, 'member');
      await c.query(writeOff('cash_loans', loanId));
      await c.query('UPDATE deferred_sales SET buyer_id = $2 WHERE id = $1', [
        saleId,
        other.rows[0]!.id,
      ]);
      await c.query('UPDATE cash_loans SET buyer_id = $2 WHERE id = $1', [
        loanId,
        other.rows[0]!.id,
      ]);
    });
  });
});

describe('closed periods are an administrator’s, and keep their range (SC038)', () => {
  const close = `INSERT INTO closed_periods (shop_id, period_start, period_end)
                 VALUES ($1, '2160-05-01', '2160-05-31') RETURNING id`;

  it('refuses a member closing or reopening a period', async () => {
    await inRollback(async (c, s) => {
      await refused(c, 'SC038', close, [s.shopA]);
      await actAs(c, ADMIN, 'admin');
      const { rows } = await c.query<{ id: number }>(close, [s.shopA]);
      await actAs(c, MEMBER, 'member');
      await refused(c, 'SC038', 'UPDATE closed_periods SET reopened_at = now() WHERE id = $1', [
        rows[0]!.id,
      ]);
    });
  });

  it('keeps a period’s shop and range, and a reopened period reopened', async () => {
    await inRollback(async (c, s) => {
      await actAs(c, ADMIN, 'admin');
      const { rows } = await c.query<{ id: number }>(close, [s.shopA]);
      const id = rows[0]!.id;
      await refused(
        c,
        'SC038',
        `UPDATE closed_periods SET period_end = '2160-12-31' WHERE id = $1`,
        [id],
      );
      await refused(c, 'SC038', 'UPDATE closed_periods SET shop_id = $2 WHERE id = $1', [
        id,
        s.shopB,
      ]);
      await c.query('UPDATE closed_periods SET reopened_at = now() WHERE id = $1', [id]);
      await refused(c, 'SC038', 'UPDATE closed_periods SET reopened_at = NULL WHERE id = $1', [id]);
      const after = await c.query<{ reopened_by: string }>(
        'SELECT reopened_by FROM closed_periods WHERE id = $1',
        [id],
      );
      expect(after.rows[0]!.reopened_by).toBe(ADMIN);
    });
  });
});

describe('a closed period holds for everyone, and covers every dated entry (SC001)', () => {
  const close = `INSERT INTO closed_periods (shop_id, period_start, period_end)
                 VALUES ($1, '2160-02-01', '2160-02-28') RETURNING id`;

  /** One of each entry dated in February 2160, then the month closed, as an admin. */
  async function closedMonth(c: PoolClient, s: Seed) {
    const loanId = await loan(c, s);
    const saleId = await creditSale(c, s);
    const day = await c.query<{ id: number }>(
      `INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
       VALUES ($1, '2160-02-03', 5000) RETURNING id`,
      [s.shopA],
    );
    const stock = await c.query<{ id: number }>(
      `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
       VALUES ($1, '2160-02-04', $2, 'receipt', 5) RETURNING id`,
      [s.shopA, s.productId],
    );
    await actAs(c, ADMIN, 'admin');
    const period = await c.query<{ id: number }>(close, [s.shopA]);
    return {
      loanId,
      saleId,
      dayId: Number(day.rows[0]!.id),
      stockId: Number(stock.rows[0]!.id),
      periodId: Number(period.rows[0]!.id),
    };
  }

  it('refuses an administrator and the owner, not only a member', async () => {
    await inRollback(async (c, s) => {
      const m = await closedMonth(c, s);
      for (const role of ['admin', 'owner', 'member'] as const) {
        await c.query(`SELECT set_config('app.actor_role', $1, true)`, [role]);
        await refused(c, 'SC001', 'UPDATE daily_revenue SET amount_cents = 1 WHERE id = $1', [
          m.dayId,
        ]);
        await refused(
          c,
          'SC001',
          `UPDATE daily_revenue SET voided_at = now(), void_reason = 'x' WHERE id = $1`,
          [m.dayId],
        );
        await refused(
          c,
          'SC001',
          `INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
           VALUES ($1, '2160-02-10', 100)`,
          [s.shopA],
        );
      }
    });
  });

  it('covers credit sales, loans, stock entries and pack receipts', async () => {
    await inRollback(async (c, s) => {
      const m = await closedMonth(c, s);
      await refused(c, 'SC001', 'UPDATE deferred_sales SET unit_price_cents = 1 WHERE id = $1', [
        m.saleId,
      ]);
      await refused(c, 'SC001', 'UPDATE cash_loans SET principal_cents = 1 WHERE id = $1', [
        m.loanId,
      ]);
      await refused(c, 'SC001', 'UPDATE stock_movements SET amount = 1 WHERE id = $1', [m.stockId]);
      await refused(
        c,
        'SC001',
        `UPDATE cash_loans SET voided_at = now(), void_reason = 'x' WHERE id = $1`,
        [m.loanId],
      );
      // New entries dated in the month, in each table the guard did not cover.
      await refused(
        c,
        'SC001',
        `INSERT INTO cash_loans (shop_id, business_date, buyer_id, principal_cents)
         VALUES ($1, '2160-02-11', $2, 100)`,
        [s.shopA, s.buyerA],
      );
      await refused(
        c,
        'SC001',
        `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
         VALUES ($1, '2160-02-11', $2, 'receipt', 1)`,
        [s.shopA, s.productId],
      );
      await refused(
        c,
        'SC001',
        `INSERT INTO deferred_sales
           (shop_id, business_date, buyer_id, brand_id, variety_id, product_id, size_id,
            size_label, size_amount, quantity, unit_price_cents)
         SELECT $1, '2160-02-11', $2, p.brand_id, p.variety_id, p.id, $4, 'Each', 1, 1, 1000
           FROM products p WHERE p.id = $3`,
        [s.shopA, s.buyerA, s.productId, s.sizeId],
      );
      await refused(
        c,
        'SC001',
        `INSERT INTO pack_receipts
           (shop_id, business_date, brand_id, variety_id, product_id, size_id, size_label,
            size_amount, expected_quantity, actual_quantity)
         SELECT $1, '2160-02-11', p.brand_id, p.variety_id, p.id, $3, 'Each', 1, 1, 1
           FROM products p WHERE p.id = $2`,
        [s.shopA, s.productId, s.sizeId],
      );
      // And an entry cannot be redated into the month, or out of it.
      const outside = await c.query<{ id: number }>(
        `INSERT INTO cash_loans (shop_id, business_date, buyer_id, principal_cents)
         VALUES ($1, '2160-03-05', $2, 100) RETURNING id`,
        [s.shopA, s.buyerA],
      );
      await refused(
        c,
        'SC001',
        `UPDATE cash_loans SET business_date = '2160-02-05' WHERE id = $1`,
        [outside.rows[0]!.id],
      );
      await refused(
        c,
        'SC001',
        `UPDATE cash_loans SET business_date = '2160-03-05' WHERE id = $1`,
        [m.loanId],
      );
    });
  });

  it('still takes a merge and a write-off, which change no figure in the period', async () => {
    await inRollback(async (c, s) => {
      const m = await closedMonth(c, s);
      const other = await c.query<{ id: number }>(
        `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ($1, 'Sam', 'sam') RETURNING id`,
        [s.shopA],
      );
      // A merge marks the absorbed buyer first, then repoints what named it.
      await c.query('UPDATE buyers SET is_active = false, merged_into = $2 WHERE id = $1', [
        s.buyerA,
        other.rows[0]!.id,
      ]);
      await c.query('UPDATE deferred_sales SET buyer_id = $2 WHERE id = $1', [
        m.saleId,
        other.rows[0]!.id,
      ]);
      await c.query('UPDATE cash_loans SET buyer_id = $2 WHERE id = $1', [
        m.loanId,
        other.rows[0]!.id,
      ]);
      await c.query(writeOff('deferred_sales', m.saleId));
      await c.query(writeOff('cash_loans', m.loanId));
    });
  });

  it('refuses re-pointing a closed entry that follows no merge (migration 0028)', async () => {
    // The buyer, brand, name, category, person and payee columns were free
    // for any change, not only a merge's: a closed month's expense could be
    // re-filed under another category by anything that reached the table.
    await inRollback(async (c, s) => {
      const m = await closedMonth(c, s);
      const other = await c.query<{ id: number }>(
        `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ($1, 'Sam', 'sam') RETURNING id`,
        [s.shopA],
      );
      await refused(c, 'SC001', 'UPDATE deferred_sales SET buyer_id = $2 WHERE id = $1', [
        m.saleId,
        other.rows[0]!.id,
      ]);
      await refused(c, 'SC001', 'UPDATE cash_loans SET buyer_id = $2 WHERE id = $1', [
        m.loanId,
        other.rows[0]!.id,
      ]);
      // Merged the other way round is not this entry's merge either.
      await c.query('UPDATE buyers SET is_active = false, merged_into = $2 WHERE id = $1', [
        other.rows[0]!.id,
        s.buyerA,
      ]);
      await refused(c, 'SC001', 'UPDATE cash_loans SET buyer_id = $2 WHERE id = $1', [
        m.loanId,
        other.rows[0]!.id,
      ]);
    });
  });

  it('opens again once the period is reopened', async () => {
    await inRollback(async (c, s) => {
      const m = await closedMonth(c, s);
      await c.query('UPDATE closed_periods SET reopened_at = now() WHERE id = $1', [m.periodId]);
      await c.query('UPDATE daily_revenue SET amount_cents = 1 WHERE id = $1', [m.dayId]);
      await c.query('UPDATE cash_loans SET principal_cents = 20000 WHERE id = $1', [m.loanId]);
    });
  });
});

describe('writing off a credit sale is an administrator’s (SC039)', () => {
  it('refuses a member and takes an administrator or the owner', async () => {
    await inRollback(async (c, s) => {
      const first = await creditSale(c, s);
      const second = await creditSale(c, s);
      await refused(c, 'SC039', writeOff('deferred_sales', first));
      await actAs(c, ADMIN, 'admin');
      await c.query(writeOff('deferred_sales', first));
      await c.query(`SELECT set_config('app.actor_role', 'owner', true)`);
      await c.query(writeOff('deferred_sales', second));
    });
  });
});

describe('an entry cannot be dated far in the future (SC040)', () => {
  // The suites run with the limit lifted (tests/test-database.ts), because
  // they date everything in years no real day reaches. Here it is put back.
  const limit = (c: PoolClient, days: string) =>
    c.query(`SELECT set_config('statcat.entry_days_ahead', $1, true)`, [days]);
  const insertDay = `INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
                     VALUES ($1, current_date + $2::int, 100) RETURNING id`;

  it('refuses a date past the limit, for every role, and takes one inside it', async () => {
    await inRollback(async (c, s) => {
      await limit(c, '7');
      await refused(c, 'SC040', insertDay, [s.shopA, 30]);
      await actAs(c, ADMIN, 'admin');
      await refused(c, 'SC040', insertDay, [s.shopA, 30]);
      await refused(c, 'SC040', insertDay, [s.shopA, 9]);
      await c.query(insertDay, [s.shopA, 6]);
      await c.query(insertDay, [s.shopA, -400]);
    });
  });

  it('allows seven days when nothing sets the limit', async () => {
    await inRollback(async (c, s) => {
      await limit(c, '');
      await refused(c, 'SC040', insertDay, [s.shopA, 9]);
      await c.query(insertDay, [s.shopA, 6]);
    });
  });

  it('refuses redating an entry past the limit, on every dated table', async () => {
    await inRollback(async (c, s) => {
      await limit(c, '7');
      const day = await c.query<{ id: number }>(insertDay, [s.shopA, 0]);
      await refused(
        c,
        'SC040',
        `UPDATE daily_revenue SET business_date = current_date + 400 WHERE id = $1`,
        [day.rows[0]!.id],
      );
      await refused(
        c,
        'SC040',
        `INSERT INTO cash_loans (shop_id, business_date, buyer_id, principal_cents)
         VALUES ($1, current_date + 400, $2, 100)`,
        [s.shopA, s.buyerA],
      );
      await refused(
        c,
        'SC040',
        `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
         VALUES ($1, current_date + 400, $2, 'receipt', 1)`,
        [s.shopA, s.productId],
      );
      const { rows } = await c.query<{ name: string }>(
        `SELECT tgrelid::regclass::text AS name FROM pg_trigger
          WHERE tgname LIKE '%\\_entry\\_date' AND NOT tgisinternal ORDER BY 1`,
      );
      expect(rows.map((r) => r.name)).toEqual([
        'bulk_sales',
        'cash_loans',
        'counter_revenue_lines',
        'daily_revenue',
        'deferred_payments',
        'deferred_sales',
        'expenses',
        'invoices',
        'loan_repayments',
        // Migration 0044: money in that is not revenue.
        'money_in',
        'pack_receipts',
        // Migration 0029: returns.
        'sale_returns',
        'stock_movements',
        // Migration 0030: stock counts.
        'stocktakes',
        // Migration 0032: bills from suppliers.
        'supplier_bills',
        // Migration 0047: the daily till check.
        'till_checks',
      ]);
    });
  });

  it('leaves an entry already dated far ahead correctable', async () => {
    await inRollback(async (c, s) => {
      const day = await c.query<{ id: number }>(
        `INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
         VALUES ($1, current_date + 400, 100) RETURNING id`,
        [s.shopA],
      );
      await limit(c, '7');
      await c.query('UPDATE daily_revenue SET amount_cents = 200 WHERE id = $1', [day.rows[0]!.id]);
    });
  });
});

describe('the last active owner', () => {
  const ownerA = randomUUID();
  const ownerB = randomUUID();

  afterAll(async () => {
    await pool.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
    try {
      await pool.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [[ownerA, ownerB]]);
    } finally {
      await pool.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
    }
  });

  it('serialises two owners being demoted at once, so they cannot both pass the check', async () => {
    await pool.query(
      `INSERT INTO app_users (id, email, role, status) VALUES
         ($1, $3, 'owner', 'active'), ($2, $4, 'owner', 'active')`,
      [ownerA, ownerB, `owner-a-${ownerA}@authtest.local`, `owner-b-${ownerB}@authtest.local`],
    );
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      await first.query('BEGIN');
      await first.query(`UPDATE app_users SET role = 'admin' WHERE id = $1`, [ownerA]);
      // Without a lock the second demotion counts the first owner as still an
      // owner (its change is not committed) and goes straight through; with
      // one, it waits for the first to finish and then counts again.
      await second.query('BEGIN');
      await second.query(`SET LOCAL lock_timeout = '300ms'`);
      await expect(
        second.query(`UPDATE app_users SET role = 'admin' WHERE id = $1`, [ownerB]),
      ).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await second.query('ROLLBACK').catch(() => undefined);
      await first.query('ROLLBACK');
      first.release();
      second.release();
    }
  });
});

describe('trigger functions', () => {
  it('fix their search_path, so a temporary table cannot stand in for a real one', async () => {
    const { rows } = await pool.query<{ name: string }>(
      `SELECT p.proname AS name
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.prokind = 'f'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                           WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                             AND d.deptype = 'e')
          AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) AS setting
                           WHERE setting LIKE 'search_path=%')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.name)).toEqual([]);
  });
});
