import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import {
  addCategory,
  addLine,
  addShop,
  BusinessAdminError,
  cleanName,
  listCategories,
  listShops,
  MAX_NAME_LENGTH,
  setShopRetired,
} from '@/lib/setup/business-admin';

/**
 * `npm run shop` and `npm run category`: how a fresh install gets its first
 * shops, lines and categories until the app can add them itself.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);
const SHOP = `Admin Shop ${RUN}`;
const CATEGORY = `Admin Category ${RUN}`;
const STAFF_CATEGORY = `Admin Pay ${RUN}`;

let owner: Pool;

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
});

afterAll(async () => {
  await owner.query(
    `DELETE FROM revenue_lines WHERE shop_id IN (SELECT id FROM shops WHERE name = $1)`,
    [SHOP],
  );
  await owner.query('DELETE FROM shops WHERE name = $1', [SHOP]);
  await owner.query('DELETE FROM expense_categories WHERE name = ANY($1)', [
    [CATEGORY, STAFF_CATEGORY],
  ]);
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE table_name IN ('shops', 'revenue_lines', 'expense_categories')
        AND coalesce(row_after ->> 'name', row_before ->> 'name') LIKE '%' || $1`,
    [RUN],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.end();
});

describe('names', () => {
  it('are trimmed and their spaces collapsed', () => {
    expect(cleanName('shop', '  Elm   Street ')).toBe('Elm Street');
  });

  it('are refused when blank or too long', () => {
    expect(() => cleanName('shop', '   ')).toThrow(BusinessAdminError);
    expect(() => cleanName('shop', undefined)).toThrow(/Give the shop a name/);
    expect(() => cleanName('line', 'x'.repeat(MAX_NAME_LENGTH + 1))).toThrow(/at most/);
  });
});

describe('shops', () => {
  it('adds a shop, which the list then shows with no lines', async () => {
    const id = await addShop(owner, `  ${SHOP} `);
    expect((await listShops(owner)).find((shop) => shop.id === id)).toEqual({
      id,
      name: SHOP,
      retired: false,
      lines: [],
    });
  });

  it('refuses a second shop of the same name, in any case', async () => {
    await expect(addShop(owner, SHOP.toUpperCase())).rejects.toThrow(/already a shop/);
  });

  it('adds lines in order, and refuses a repeated one', async () => {
    await addLine(owner, SHOP, 'Till one');
    await addLine(owner, SHOP.toLowerCase(), 'Till two');
    await expect(addLine(owner, SHOP, 'till ONE')).rejects.toThrow(/already has a line/);
    expect((await listShops(owner)).find((shop) => shop.name === SHOP)?.lines).toEqual([
      'Till one',
      'Till two',
    ]);
  });

  it('refuses a line for a shop that does not exist', async () => {
    await expect(addLine(owner, `Nowhere ${RUN}`, 'Till')).rejects.toThrow(/no shop called/);
  });

  it('retires a shop, which the list then marks, and reactivates it', async () => {
    await setShopRetired(owner, SHOP, true);
    expect((await listShops(owner)).find((shop) => shop.name === SHOP)?.retired).toBe(true);
    await expect(setShopRetired(owner, SHOP, true)).rejects.toThrow(/already retired/);
    await expect(addLine(owner, SHOP, 'Till three')).rejects.toMatchObject({ code: 'SC027' });
    await setShopRetired(owner, SHOP, false);
    expect((await listShops(owner)).find((shop) => shop.name === SHOP)?.retired).toBe(false);
    await expect(setShopRetired(owner, `Nowhere ${RUN}`, true)).rejects.toThrow(/no shop called/);
  });
});

describe('categories', () => {
  it('adds a category, and one that pays staff', async () => {
    await addCategory(owner, CATEGORY);
    await addCategory(owner, STAFF_CATEGORY, { paysStaff: true });
    const listed = await listCategories(owner);
    expect(listed.find((c) => c.name === CATEGORY)).toEqual({
      name: CATEGORY,
      paysStaff: false,
      isActive: true,
    });
    expect(listed.find((c) => c.name === STAFF_CATEGORY)?.paysStaff).toBe(true);
  });

  it('refuses a category that already exists, in any case', async () => {
    await expect(addCategory(owner, CATEGORY.toLowerCase())).rejects.toThrow(/already a category/);
  });

  it('lists the system bad debt category as not offered', async () => {
    expect((await listCategories(owner)).find((c) => c.name === 'Bad debt')).toEqual({
      name: 'Bad debt',
      paysStaff: false,
      isActive: false,
    });
  });
});
