import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { testPayeeFor } from './payees';

/**
 * Schema guarantees, exercised against a real PostgreSQL.
 *
 * These assert what the database enforces on its own. If a rule here can be
 * broken by a direct SQL statement, it can eventually be broken by a bug in
 * application code, so each is checked at the layer that actually holds it.
 *
 * Every test runs inside a transaction that is rolled back, so the suite leaves
 * no rows behind and can be run repeatedly against a development database.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;

const MEMBER = '11111111-1111-1111-1111-111111111111';
const ADMIN = '22222222-2222-2222-2222-222222222222';

let pool: Pool;

beforeAll(() => {
  pool = new Pool({ connectionString: OWNER_URL, max: 4 });
});

afterAll(async () => {
  await pool.end();
});

/** Runs a test body in a transaction and always rolls it back. */
async function inRollback<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

/**
 * Seeds the users, and the product and size a product sale is of, with stock to
 * sell from.
 */
async function seedActors(
  client: PoolClient,
): Promise<{ shopId: number; productId: number; sizeId: number }> {
  await client.query(
    `INSERT INTO app_users (id, email, role) VALUES ($1,'member@test','member'), ($2,'admin@test','admin')
     ON CONFLICT (id) DO NOTHING`,
    [MEMBER, ADMIN],
  );
  const shop = await client.query<{ id: number }>('SELECT id FROM shops ORDER BY id LIMIT 1');
  const type = await client.query<{ id: number }>(
    `INSERT INTO product_types (name, normalized_key, unit_kind)
     VALUES ('Schema Type', 'schema type', 'weight')
     ON CONFLICT (normalized_key) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
  );
  const size = await client.query<{ id: number }>(
    `INSERT INTO product_sizes (product_type_id, label, normalized_key, amount)
     VALUES ($1, '1/8', '1/8', 3.5)
     ON CONFLICT (product_type_id, normalized_key) DO UPDATE SET label = EXCLUDED.label
     RETURNING id`,
    [type.rows[0]!.id],
  );
  const brand = await client.query<{ id: number }>(
    `INSERT INTO brands (name, normalized_key) VALUES ('Test Brand','test brand')
     ON CONFLICT (normalized_key) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
  );
  const variety = await client.query<{ id: number }>(
    `INSERT INTO varieties (canonical_name, normalized_key) VALUES ('Test Strain','test strain')
     ON CONFLICT (normalized_key) DO UPDATE SET canonical_name = EXCLUDED.canonical_name
     RETURNING id`,
  );
  const product = await client.query<{ id: number }>(
    `INSERT INTO products (product_type_id, brand_id, variety_id) VALUES ($1, $2, $3)
     ON CONFLICT (product_type_id, brand_id, variety_id) DO UPDATE SET is_active = true
     RETURNING id`,
    [type.rows[0]!.id, brand.rows[0]!.id, variety.rows[0]!.id],
  );
  await client.query(
    `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
     VALUES ($1, '2026-01-01', $2, 'receipt', 1000)`,
    [shop.rows[0]!.id, product.rows[0]!.id],
  );
  return {
    shopId: shop.rows[0]!.id,
    productId: product.rows[0]!.id,
    sizeId: size.rows[0]!.id,
  };
}

async function actAs(client: PoolClient, id: string, role: 'member' | 'admin') {
  await client.query(`SELECT set_config('app.actor_id', $1, true)`, [id]);
  await client.query(`SELECT set_config('app.actor_role', $1, true)`, [role]);
}

/**
 * Asserts a statement fails, then rewinds to a savepoint.
 *
 * PostgreSQL aborts the entire transaction on the first error, so a test that
 * checks several rejections has to reset between them or every later statement
 * fails with "current transaction is aborted" instead of the rule under test.
 */
async function rejects(client: PoolClient, matcher: RegExp, run: () => Promise<unknown>) {
  await client.query('SAVEPOINT attempt');
  await expect(run()).rejects.toThrow(matcher);
  await client.query('ROLLBACK TO SAVEPOINT attempt');
}

describe('the test fixture business', () => {
  // A fresh install ships no categories (see fresh-install.test.ts); these come
  // from tests/fixtures/business.ts, which the suite seeds before it starts.
  it('marks Salary, and only Salary, as paying staff', async () => {
    const { rows } = await pool.query<{ normalized_key: string }>(
      'SELECT normalized_key FROM expense_categories WHERE pays_staff',
    );
    expect(rows.map((r) => r.normalized_key)).toEqual(['salary']);
  });
});

describe('money and quantity constraints', () => {
  it('rejects a negative daily revenue amount', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      await expect(
        c.query(
          'INSERT INTO daily_revenue (shop_id, business_date, amount_cents) VALUES ($1,$2,$3)',
          [shopId, '2026-03-01', -1],
        ),
      ).rejects.toThrow(/daily_revenue_amount_non_negative/);
    });
  });

  it('rejects a zero or negative expense, which the owner confirmed never occurs', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      const payee = await testPayeeFor(c, 'premises');
      for (const amount of [0, -500]) {
        await rejects(c, /expenses_amount_positive/, () =>
          c.query(
            'INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id) VALUES ($1,$2,$3,(SELECT id FROM expense_categories WHERE normalized_key=$4),$5)',
            [shopId, '2026-03-01', amount, 'premises', payee],
          ),
        );
      }
    });
  });

  it('rejects a non-positive product sale quantity', async () => {
    await inRollback(async (c) => {
      const { shopId, productId, sizeId } = await seedActors(c);
      await expect(
        c.query(
          `INSERT INTO bulk_sales (shop_id,business_date,product_id,size_id,size_label,size_amount,quantity,unit_price_cents)
           VALUES ($1,$2,$3,$4,'1/8',3.5,0,3500)`,
          [shopId, '2026-03-01', productId, sizeId],
        ),
      ).rejects.toThrow(/bulk_sales_quantity_positive/);
    });
  });

  it('computes the line total from quantity and unit price', async () => {
    await inRollback(async (c) => {
      const { shopId, productId, sizeId } = await seedActors(c);
      const { rows } = await c.query<{ line_total_cents: number }>(
        `INSERT INTO bulk_sales (shop_id,business_date,product_id,size_id,size_label,size_amount,quantity,unit_price_cents)
         VALUES ($1,$2,$3,$4,'1/8',3.5,3,3500) RETURNING line_total_cents`,
        [shopId, '2026-03-02', productId, sizeId],
      );
      expect(rows[0]!.line_total_cents).toBe(10500);
    });
  });

  it('refuses to let the line total be written directly', async () => {
    await inRollback(async (c) => {
      const { shopId, productId, sizeId } = await seedActors(c);
      await expect(
        c.query(
          `INSERT INTO bulk_sales (shop_id,business_date,product_id,size_id,size_label,size_amount,quantity,unit_price_cents,line_total_cents)
           VALUES ($1,$2,$3,$4,'1/8',3.5,3,3500,1)`,
          [shopId, '2026-03-02', productId, sizeId],
        ),
      ).rejects.toThrow();
    });
  });
});

describe('one accepted revenue row per business day', () => {
  it('rejects a second non-voided row for the same date', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      await c.query(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,$3)',
        [shopId, '2026-03-03', 1000],
      );
      await expect(
        c.query(
          'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,$3)',
          [shopId, '2026-03-03', 2000],
        ),
      ).rejects.toThrow(/daily_revenue_shop_date_uq/);
    });
  });

  it('allows a replacement once the original is voided', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      await c.query(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,$3)',
        [shopId, '2026-03-04', 1000],
      );
      await c.query(
        'UPDATE daily_revenue SET voided_at = now() WHERE shop_id=$1 AND business_date=$2',
        [shopId, '2026-03-04'],
      );
      await c.query(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,$3)',
        [shopId, '2026-03-04', 2000],
      );
      const { rows } = await c.query<{ count: number }>(
        'SELECT count(*) FROM daily_revenue WHERE shop_id=$1 AND business_date=$2',
        [shopId, '2026-03-04'],
      );
      // The voided original survives alongside its replacement.
      expect(rows[0]!.count).toBe(2);
    });
  });
});

describe('audit trail', () => {
  it('records an insert and an update with the acting user', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      await actAs(c, MEMBER, 'member');
      const { rows: inserted } = await c.query<{ id: number }>(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,$3) RETURNING id',
        [shopId, '2026-03-05', 12345],
      );
      const id = inserted[0]!.id;
      await c.query('UPDATE daily_revenue SET amount_cents = $2 WHERE id = $1', [id, 15000]);

      const { rows } = await c.query<{
        operation: string;
        actor_id: string | null;
        row_before: Record<string, unknown> | null;
        row_after: Record<string, unknown> | null;
      }>(
        `SELECT operation, actor_id, row_before, row_after FROM revenue_audit
         WHERE table_name='daily_revenue' AND row_id=$1 ORDER BY id`,
        [id],
      );

      expect(rows.map((r) => r.operation)).toEqual(['INSERT', 'UPDATE']);
      expect(rows.every((r) => r.actor_id === MEMBER)).toBe(true);
      expect(rows[0]!.row_before).toBeNull();
      expect(rows[1]!.row_before?.amount_cents).toBe(12345);
      expect(rows[1]!.row_after?.amount_cents).toBe(15000);
    });
  });

  it('still records a change made without an actor, marking it unattributed', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      // No app.actor_id is set: this is what a direct psql change looks like.
      const { rows: inserted } = await c.query<{ id: number }>(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,$3) RETURNING id',
        [shopId, '2026-03-06', 100],
      );
      const { rows } = await c.query<{ actor_id: string | null }>(
        `SELECT actor_id FROM revenue_audit WHERE table_name='daily_revenue' AND row_id=$1`,
        [inserted[0]!.id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.actor_id).toBeNull();
    });
  });

  it('is append-only, even for the schema owner', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      const { rows: inserted } = await c.query<{ id: number }>(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,$3) RETURNING id',
        [shopId, '2026-03-07', 100],
      );
      await rejects(c, /append-only/, () =>
        c.query(`UPDATE revenue_audit SET actor_id=NULL WHERE row_id=$1`, [inserted[0]!.id]),
      );
      await rejects(c, /append-only/, () =>
        c.query(`DELETE FROM revenue_audit WHERE row_id=$1`, [inserted[0]!.id]),
      );
    });
  });
});

describe('concurrency and deletion', () => {
  it('increments version on update so a stale writer matches no row', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      const { rows: inserted } = await c.query<{ id: number; version: number }>(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,$3) RETURNING id, version',
        [shopId, '2026-03-08', 100],
      );
      const { id, version } = inserted[0]!;
      expect(version).toBe(1);

      const fresh = await c.query(
        'UPDATE daily_revenue SET amount_cents=200 WHERE id=$1 AND version=$2',
        [id, 1],
      );
      expect(fresh.rowCount).toBe(1);

      // A second writer still holding version 1 must not overwrite the change.
      const stale = await c.query(
        'UPDATE daily_revenue SET amount_cents=999 WHERE id=$1 AND version=$2',
        [id, 1],
      );
      expect(stale.rowCount).toBe(0);

      const { rows } = await c.query<{ amount_cents: number; version: number }>(
        'SELECT amount_cents, version FROM daily_revenue WHERE id=$1',
        [id],
      );
      expect(rows[0]!.amount_cents).toBe(200);
      expect(rows[0]!.version).toBe(2);
    });
  });

  it('pins the initial version at 1 however the caller asks for it', async () => {
    // The application role holds INSERT on every version column and cannot be
    // made not to: a column-level REVOKE does not subtract from a table-level
    // grant, so `REVOKE INSERT (version)` succeeds and changes nothing. The
    // initial value is therefore owned by a trigger, the way bump_row_version
    // owns the increments.
    //
    // Left open, a caller could insert a row that claims to have been edited
    // ninety-eight times, or start high enough to slip past a stale-writer
    // check. Asserted behaviourally rather than by reading the catalogue,
    // because reading the catalogue is exactly what made the first attempt at
    // this look like it had worked.
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      const revenue = await c.query<{ version: number }>(
        `INSERT INTO daily_revenue (shop_id,business_date,amount_cents,version)
         VALUES ($1,$2,100,99) RETURNING version`,
        [shopId, '2026-03-10'],
      );
      expect(revenue.rows[0]!.version).toBe(1);

      // A reference table too: the trigger is on all ten versioned tables, and
      // these are the ones a merge relies on versions being honest about.
      const name = `Version Probe ${randomUUID().slice(0, 8)}`;
      const buyer = await c.query<{ version: number }>(
        'INSERT INTO buyers (shop_id,name,normalized_key,version) VALUES ((SELECT min(id) FROM shops),$1,lower($1),99) RETURNING version',
        [name],
      );
      expect(buyer.rows[0]!.version).toBe(1);

      // And an update still moves it to 2, so pinning the floor did not break
      // the increment the concurrency checks depend on.
      await c.query(
        'UPDATE daily_revenue SET amount_cents=150 WHERE shop_id=$1 AND business_date=$2',
        [shopId, '2026-03-10'],
      );
      const { rows: after } = await c.query<{ version: number }>(
        'SELECT version FROM daily_revenue WHERE shop_id=$1 AND business_date=$2',
        [shopId, '2026-03-10'],
      );
      expect(after[0]!.version).toBe(2);
    });
  });

  it('blocks hard deletes on every business table', async () => {
    await inRollback(async (c) => {
      const { shopId, productId, sizeId } = await seedActors(c);
      await c.query(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,100)',
        [shopId, '2026-03-09'],
      );
      await c.query(
        `INSERT INTO expenses (shop_id,business_date,amount_cents,category_id,payee_id)
         VALUES ($1,$2,100,(SELECT id FROM expense_categories WHERE normalized_key='premises'),$3)`,
        [shopId, '2026-03-09', await testPayeeFor(c, 'premises')],
      );
      await c.query(
        `INSERT INTO bulk_sales (shop_id,business_date,product_id,size_id,size_label,size_amount,quantity,unit_price_cents)
         VALUES ($1,$2,$3,$4,'1/8',3.5,1,3500)`,
        [shopId, '2026-03-09', productId, sizeId],
      );

      for (const table of ['daily_revenue', 'expenses', 'bulk_sales']) {
        await rejects(c, /cannot be deleted/, () =>
          c.query(`DELETE FROM ${table} WHERE business_date='2026-03-09'`),
        );
      }
    });
  });
});

describe('closed periods', () => {
  async function closePeriod(c: PoolClient, shopId: number) {
    await c.query(
      `INSERT INTO closed_periods (shop_id, period_start, period_end, closed_by)
       VALUES ($1,'2026-04-01','2026-04-30',$2)`,
      [shopId, ADMIN],
    );
  }

  it('stops a member writing into a closed period', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      await closePeriod(c, shopId);
      await actAs(c, MEMBER, 'member');
      await expect(
        c.query(
          'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,100)',
          [shopId, '2026-04-15'],
        ),
      ).rejects.toThrow(/closed accounting period/);
    });
  });

  it('refuses an administrator too: a closed period is reopened, not edited', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      await closePeriod(c, shopId);
      await actAs(c, ADMIN, 'admin');
      await expect(
        c.query(
          'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,100)',
          [shopId, '2026-04-15'],
        ),
      ).rejects.toMatchObject({ code: 'SC001' });
    });
  });

  it('stops a member moving a closed-period row out by redating it', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      await actAs(c, ADMIN, 'admin');
      const { rows } = await c.query<{ id: number }>(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,100) RETURNING id',
        [shopId, '2026-04-15'],
      );
      await closePeriod(c, shopId);
      await actAs(c, MEMBER, 'member');
      await expect(
        c.query(`UPDATE daily_revenue SET business_date='2026-05-01' WHERE id=$1`, [rows[0]!.id]),
      ).rejects.toThrow(/closed accounting period/);
    });
  });

  it('leaves dates outside the period editable', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      await closePeriod(c, shopId);
      await actAs(c, MEMBER, 'member');
      const result = await c.query(
        'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,100)',
        [shopId, '2026-05-01'],
      );
      expect(result.rowCount).toBe(1);
    });
  });

  it('rejects overlapping open periods, which would make closure ambiguous', async () => {
    await inRollback(async (c) => {
      const { shopId } = await seedActors(c);
      await closePeriod(c, shopId);
      await expect(
        c.query(
          `INSERT INTO closed_periods (shop_id, period_start, period_end) VALUES ($1,'2026-04-15','2026-05-15')`,
          [shopId],
        ),
      ).rejects.toThrow(/closed_periods_no_overlap/);
    });
  });
});

describe('application database role', () => {
  it('cannot delete from, or truncate, any business table', async () => {
    const { rows } = await pool.query<{
      table_name: string;
      can_delete: boolean;
      can_truncate: boolean;
    }>(
      `SELECT table_name,
              has_table_privilege('statcat_app', table_name, 'DELETE') AS can_delete,
              has_table_privilege('statcat_app', table_name, 'TRUNCATE') AS can_truncate
       FROM information_schema.tables
       WHERE table_schema='public' AND table_type='BASE TABLE'`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.can_delete || r.can_truncate)).toEqual([]);
  });

  it('can read the audit trail but never write it', async () => {
    const { rows } = await pool.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
    }>(
      `SELECT has_table_privilege('statcat_app','revenue_audit','SELECT') AS can_select,
              has_table_privilege('statcat_app','revenue_audit','INSERT') AS can_insert,
              has_table_privilege('statcat_app','revenue_audit','UPDATE') AS can_update`,
    );
    expect(rows[0]).toEqual({ can_select: true, can_insert: false, can_update: false });
  });

  it('is not a superuser and does not own the schema', async () => {
    const { rows } = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='statcat_app'`,
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('still records audit rows when the application role writes', async () => {
    const appPool = new Pool({ connectionString: APP_URL, max: 2 });
    try {
      const c = await appPool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.actor_id', $1, true)`, [MEMBER]);
        // Acting as the owner, who works in every shop: MEMBER is seeded only
        // in other tests' rolled-back transactions, and an account the
        // database does not know works in no shop (SC050, migration 0018).
        await c.query(`SELECT set_config('app.actor_role', 'owner', true)`);
        const shop = await c.query<{ id: number }>('SELECT id FROM shops ORDER BY id LIMIT 1');
        const { rows } = await c.query<{ id: number }>(
          'INSERT INTO daily_revenue (shop_id,business_date,amount_cents) VALUES ($1,$2,100) RETURNING id',
          [shop.rows[0]!.id, '2026-06-01'],
        );
        const audit = await c.query(
          `SELECT 1 FROM revenue_audit WHERE table_name='daily_revenue' AND row_id=$1`,
          [rows[0]!.id],
        );
        // The role cannot INSERT into revenue_audit, yet the row exists: the
        // SECURITY DEFINER trigger wrote it.
        expect(audit.rowCount).toBe(1);
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    } finally {
      await appPool.end();
    }
  });
});
