import type { PoolClient } from 'pg';
import { readBusinessSettings } from '@/lib/settings/business';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { can, require_, type Principal } from '@/lib/auth/authorize';
import {
  ConcurrentEditError,
  EntryNotFoundAfterRetryError,
  LedgerRefusalError,
  translateDatabaseError,
} from './errors';
import { resolveBrandId, resolveVarietyId } from './mutations';
import { baseAmount, productForSale } from './product-cost';
import { normalizeKey } from '@/lib/normalize';
import {
  costBasis,
  type AdjustmentReason,
  type Product,
  type ProductPrice,
  type ProductSize,
  type ProductType,
  type ProductVariant,
  type UnitKind,
  type MeasureUnit,
  isMeasured,
} from '@/lib/products';
import type {
  ProductCostInput,
  ProductInput,
  ProductPricesInput,
  ProductSizeInput,
  ProductTypeInput,
  ProductVariantInput,
  RenameVariantInput,
  StockAdjustmentInput,
  StockReceiptInput,
  StockTransferInput,
} from './schemas';

/**
 * The product catalog, its types and sizes, and its stock.
 *
 * A product is one brand's named item of a product type, with a cost, shared
 * by every shop. Its type says how it is measured: by weight, in grams, costed
 * per pound; or by count, in units, costed per unit. Stock is one pool per
 * product in that unit, worked out by the database from receipts,
 * adjustments and the sales that drew on it, never stored, so voiding a sale
 * puts its stock back by itself. The database refuses anything that would
 * take stock below zero (SC019).
 *
 * Cost and profit are the owner's to see (cost:read). Nothing here hands a cost
 * to anyone else: listProducts leaves it out unless asked, and only the owner
 * can set one.
 */

/** Every product type with its sizes, by name; sizes in the order they are offered. */
export async function listProductTypes({ active = true }: { active?: boolean } = {}): Promise<
  ProductType[]
> {
  const pool = getPool();
  const [types, sizes] = await Promise.all([
    pool.query<Omit<ProductType, 'sizes'>>(
      `SELECT id::int, name, unit_kind AS "unitKind", measure_unit AS "measureUnit",
              cost_unit AS "costUnit", tax_rate_id::int AS "taxRateId",
              is_active AS "isActive", version
         FROM product_types
        WHERE is_active OR NOT $1
        ORDER BY lower(name)`,
      [active],
    ),
    pool.query<ProductSize & { typeId: number; amount: string }>(
      `SELECT id::int, product_type_id::int AS "typeId", label, amount::text AS amount,
              is_active AS "isActive", version
         FROM product_sizes
        ORDER BY sort_order, amount, lower(label)`,
    ),
  ]);
  return types.rows.map((type) => ({
    ...type,
    sizes: sizes.rows
      .filter((size) => size.typeId === type.id)
      .map(({ typeId: _typeId, amount, ...size }) => ({ ...size, amount: Number(amount) })),
  }));
}

/**
 * Every product with its type and stock, by brand then name.
 *
 * Stock is kept per shop (migration 0010). Given a shop, `onHand` is that
 * shop's, for its forms and its Stock page, and `onHandAllShops` the
 * install's; without one, `onHand` is the install's.
 *
 * `withCost` is for the owner's views only; a caller passes can(user,
 * 'cost:read'), so a list sent to anyone else's browser carries no cost.
 */
export async function listProducts({
  active = true,
  withCost = false,
  shopId,
}: { active?: boolean; withCost?: boolean; shopId?: number } = {}): Promise<Product[]> {
  const pool = getPool();
  const { rows } = await pool.query<
    Omit<Product, 'onHand' | 'onHandAllShops' | 'costCents'> & {
      onHand: string;
      onHandAllShops: string;
      costCents: number | null;
    }
  >(
    `SELECT p.id::int, t.id::int AS "typeId", t.name AS "typeName", t.unit_kind AS "unitKind",
            t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit",
            b.name AS "brandName", v.canonical_name AS "varietyName",
            coalesce(here.on_hand, 0)::text AS "onHand",
            coalesce(total.on_hand, 0)::text AS "onHandAllShops",
            p.is_active AS "isActive", p.version, p.cost_cents AS "costCents"
       FROM products p
       JOIN product_types t ON t.id = p.product_type_id
       JOIN brands b ON b.id = p.brand_id
       JOIN varieties v ON v.id = p.variety_id
       LEFT JOIN (SELECT product_id, sum(on_hand) AS on_hand FROM shop_stock
                   GROUP BY product_id) total ON total.product_id = p.id
       LEFT JOIN (SELECT product_id, sum(on_hand) AS on_hand FROM shop_stock
                   WHERE shop_id = $2 OR $2::bigint IS NULL
                   GROUP BY product_id) here ON here.product_id = p.id
      WHERE p.is_active OR NOT $1
      ORDER BY lower(b.name), lower(v.canonical_name), lower(t.name)`,
    [active, shopId ?? null],
  );
  // Every variant, retired ones too: the Stock page lists them to bring back,
  // and a form offers only the active ones.
  const variants = await pool.query<
    Omit<ProductVariant, 'onHand' | 'onHandAllShops'> & {
      productId: number;
      onHand: string;
      onHandAllShops: string;
    }
  >(
    `SELECT pv.id::int, pv.product_id::int AS "productId", pv.label,
            coalesce((SELECT sum(on_hand) FROM shop_stock s
                       WHERE s.variant_id = pv.id
                         AND (s.shop_id = $1 OR $1::bigint IS NULL)), 0)::text AS "onHand",
            coalesce((SELECT sum(on_hand) FROM shop_stock s
                       WHERE s.variant_id = pv.id), 0)::text AS "onHandAllShops",
            pv.is_active AS "isActive", pv.version
       FROM product_variants pv
      ORDER BY pv.sort_order, pv.id`,
    [shopId ?? null],
  );
  const prices = await pool.query<ProductPrice & { productId: number }>(
    `SELECT product_id::int AS "productId", size_id::int AS "sizeId",
            price_cents::float8 AS "priceCents", version
       FROM product_prices`,
  );
  const pricesOf = new Map<number, ProductPrice[]>();
  for (const { productId, ...price } of prices.rows) {
    pricesOf.set(productId, [...(pricesOf.get(productId) ?? []), price]);
  }
  const byProduct = new Map<number, ProductVariant[]>();
  for (const { productId, onHand, onHandAllShops, ...variant } of variants.rows) {
    const list = byProduct.get(productId) ?? [];
    list.push({ ...variant, onHand: Number(onHand), onHandAllShops: Number(onHandAllShops) });
    byProduct.set(productId, list);
  }
  return rows.map(({ costCents, onHand, onHandAllShops, ...row }) => ({
    ...row,
    onHand: Number(onHand),
    onHandAllShops: Number(onHandAllShops),
    variants: byProduct.get(row.id) ?? [],
    prices: pricesOf.get(row.id) ?? [],
    ...(withCost ? { costCents } : {}),
  }));
}

/**
 * Adds a size or colour to a product, after its others (migration 0009).
 * From its first variant on, the product is received, counted and sold by
 * variant; the database refuses the first while the product has stock not
 * counted by variant (SC044), so no stock is left belonging to none.
 */
export async function addVariant(
  principal: Principal,
  input: ProductVariantInput,
): Promise<{ id: number; created: boolean }> {
  require_(principal, 'reference:edit');
  return withActor(principal, async (client) => {
    try {
      const key = normalizeKey(input.label);
      const product = await client.query('SELECT 1 FROM products WHERE id = $1', [input.productId]);
      if (!product.rows[0]) throw new LedgerRefusalError('product_unknown');
      const inserted = await client.query<{ id: number }>(
        `INSERT INTO product_variants
           (product_id, label, normalized_key, sort_order, created_by, updated_by)
         VALUES ($1, $2, $3,
                 coalesce((SELECT max(sort_order) + 1 FROM product_variants WHERE product_id = $1), 0),
                 $4, $4)
         ON CONFLICT (product_id, normalized_key) DO NOTHING
         RETURNING id::int`,
        [input.productId, input.label, key, principal.id],
      );
      if (inserted.rows[0]) return { id: inserted.rows[0].id, created: true };
      const existing = await client.query<{ id: number }>(
        'SELECT id::int FROM product_variants WHERE product_id = $1 AND normalized_key = $2',
        [input.productId, key],
      );
      if (!existing.rows[0]) throw new ConcurrentEditError();
      return { id: existing.rows[0].id, created: false };
    } catch (error) {
      if (error instanceof LedgerRefusalError || error instanceof ConcurrentEditError) throw error;
      translateDatabaseError(error, '');
    }
  });
}

/**
 * Renames a variant. Sales already made keep the label they were made with,
 * as they keep a size's; stock and new sales take the new one.
 */
export async function renameVariant(
  principal: Principal,
  input: RenameVariantInput,
): Promise<void> {
  require_(principal, 'reference:edit');
  await withActor(principal, async (client) => {
    const key = normalizeKey(input.label);
    const clash = await client.query(
      `SELECT 1 FROM product_variants a
         JOIN product_variants b ON b.product_id = a.product_id
        WHERE a.id = $1 AND b.id <> a.id AND b.normalized_key = $2`,
      [input.id, key],
    );
    if (clash.rows[0]) throw new LedgerRefusalError('variant_taken');
    const { rowCount } = await client.query(
      `UPDATE product_variants SET label = $3, normalized_key = $4, updated_by = $5
        WHERE id = $1 AND version = $2`,
      [input.id, input.version, input.label, key, principal.id],
    );
    if (rowCount === 0) throw new ConcurrentEditError();
  });
}

/**
 * Retires a variant from the forms, or brings it back. Its stock and sales
 * stay as they are; a retired variant takes no new entry (SC043).
 */
export async function setVariantActive(
  principal: Principal,
  id: number,
  version: number,
  active: boolean,
): Promise<void> {
  require_(principal, 'reference:edit');
  await withActor(principal, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE product_variants SET is_active = $3, updated_by = $4
        WHERE id = $1 AND version = $2`,
      [id, version, active, principal.id],
    );
    if (rowCount === 0) throw new ConcurrentEditError();
  });
}

/**
 * Adds a product type. Anyone who keeps the other lists may (reference:edit):
 * types are one of them. A count type gets
 * its "Each" size from the database as it is created; a weight type has no
 * size until one is added.
 */
export async function addProductType(
  principal: Principal,
  input: ProductTypeInput,
): Promise<{ id: number; created: boolean }> {
  require_(principal, 'reference:edit');
  return withActor(principal, async (client) => {
    const key = normalizeKey(input.name);
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO product_types
         (name, normalized_key, unit_kind, measure_unit, cost_unit, created_by, updated_by)
       VALUES ($1, $2, $3, $5, $6, $4, $4)
       ON CONFLICT (normalized_key) DO NOTHING
       RETURNING id::int`,
      [
        input.name,
        key,
        input.unitKind,
        principal.id,
        // None given: the database's grams and pounds, as before units.
        isMeasured(input.unitKind) ? (input.measureUnit ?? null) : null,
        isMeasured(input.unitKind) ? (input.costUnit ?? null) : null,
      ],
    );
    if (inserted.rows[0]) return { id: inserted.rows[0].id, created: true };
    const existing = await client.query<{ id: number }>(
      'SELECT id::int FROM product_types WHERE normalized_key = $1',
      [key],
    );
    // Asked of this shop only: a key another shop used answers nothing here.
    if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('stock entry');
    return { id: existing.rows[0].id, created: false };
  });
}

/** Adds a size to a type, after its others. Whole units only for a count type (SC022). */
export async function addProductSize(
  principal: Principal,
  input: ProductSizeInput,
): Promise<{ id: number; created: boolean }> {
  require_(principal, 'reference:edit');
  return withActor(principal, async (client) => {
    try {
      const key = normalizeKey(input.label);
      const type = await client.query<{
        unitKind: UnitKind;
        measureUnit: MeasureUnit | null;
        costUnit: MeasureUnit | null;
      }>(
        `SELECT unit_kind AS "unitKind", measure_unit AS "measureUnit", cost_unit AS "costUnit"
           FROM product_types WHERE id = $1`,
        [input.typeId],
      );
      if (!type.rows[0]) throw new LedgerRefusalError('product_type_unknown');
      const amount = await baseAmount(client, input.amount, type.rows[0]);
      const inserted = await client.query<{ id: number }>(
        `INSERT INTO product_sizes
           (product_type_id, label, normalized_key, amount, sort_order, created_by, updated_by)
         SELECT t.id, $2, $3, $4,
                coalesce((SELECT max(sort_order) + 1 FROM product_sizes WHERE product_type_id = t.id), 0),
                $5, $5
           FROM product_types t WHERE t.id = $1
         ON CONFLICT (product_type_id, normalized_key) DO NOTHING
         RETURNING id::int`,
        [input.typeId, input.label, key, amount, principal.id],
      );
      if (inserted.rows[0]) return { id: inserted.rows[0].id, created: true };
      const existing = await client.query<{ id: number }>(
        'SELECT id::int FROM product_sizes WHERE product_type_id = $1 AND normalized_key = $2',
        [input.typeId, key],
      );
      if (!existing.rows[0]) throw new LedgerRefusalError('product_type_unknown');
      return { id: existing.rows[0].id, created: false };
    } catch (error) {
      translateDatabaseError(error, '');
    }
  });
}

/** Retires a type or one of its sizes from the forms, or brings it back. */
export async function setCatalogRowActive(
  principal: Principal,
  table: 'product_types' | 'product_sizes',
  id: number,
  version: number,
  active: boolean,
): Promise<void> {
  require_(principal, 'reference:edit');
  await withActor(principal, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE ${table} SET is_active = $3, updated_by = $4 WHERE id = $1 AND version = $2`,
      [id, version, active, principal.id],
    );
    if (rowCount === 0) throw new ConcurrentEditError();
  });
}

/**
 * Says what sales tax a sale of a product type charges off an invoice, or
 * that there is none (migration 0050). Each sale keeps the rate it was
 * written under, so this changes the sales recorded from now on and none
 * before. Whether a price has the tax in it is a business setting. Owner
 * only, like every tax choice; a rate no longer charged cannot be chosen,
 * unless it is the type's own already.
 */
export async function setProductTypeTax(
  principal: Principal,
  id: number,
  version: number,
  taxRateId: number | null,
): Promise<void> {
  require_(principal, 'settings:edit');
  await withActor(principal, async (client) => {
    if (taxRateId !== null) {
      const rate = await client.query(
        `SELECT 1 FROM tax_rates t
          WHERE t.id = $1
            AND (t.is_active OR EXISTS (
                  SELECT 1 FROM product_types y WHERE y.id = $2 AND y.tax_rate_id = t.id))`,
        [taxRateId, id],
      );
      if (!rate.rowCount) throw new LedgerRefusalError('tax_rate_unknown');
    }
    const { rowCount } = await client.query(
      `UPDATE product_types SET tax_rate_id = $3, updated_by = $4
        WHERE id = $1 AND version = $2`,
      [id, version, taxRateId, principal.id],
    );
    if (rowCount === 0) throw new ConcurrentEditError();
  });
}

/**
 * Sets a product's cost, per pound or per unit as its type is measured, and
 * the first time it is set, costs the sales made before it.
 *
 * Staff can add a product in the middle of a sale without knowing its cost.
 * Those sales were made with no cost rather than a cost of nothing, so when
 * the owner first gives the product a cost, it is what they cost. Sales in a
 * closed period are left as they are. Every later change of cost applies to
 * sales from then on only.
 */
async function writeCost(
  client: PoolClient,
  principal: Principal,
  productId: number,
  costCents: number,
  expectedVersion: number | null,
): Promise<void> {
  const { rows } = await client.query<{
    hadCost: boolean;
    unitKind: UnitKind;
    costUnit: MeasureUnit | null;
  }>(
    `UPDATE products p
        SET cost_cents = $2, updated_by = $3
       FROM (SELECT p0.id, p0.cost_cents IS NOT NULL AS had, t.unit_kind, t.cost_unit
               FROM products p0 JOIN product_types t ON t.id = p0.product_type_id
              WHERE p0.id = $1 FOR UPDATE OF p0) before
      WHERE p.id = before.id AND ($4::int IS NULL OR p.version = $4)
      RETURNING before.had AS "hadCost", before.unit_kind AS "unitKind",
                before.cost_unit AS "costUnit"`,
    [productId, costCents, principal.id, expectedVersion],
  );
  if (!rows[0]) throw new ConcurrentEditError();
  if (rows[0].hadCost) return;
  const basis = costBasis(rows[0], (await readBusinessSettings(client)).gramsPerOunce);

  for (const table of ['bulk_sales', 'deferred_sales'] as const) {
    await client.query(
      `UPDATE ${table} s
          SET unit_cost_cents = round($2::numeric * s.size_amount / $4)::bigint,
              updated_by = $3
        WHERE s.product_id = $1 AND s.unit_cost_cents IS NULL AND s.voided_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM closed_periods c
             WHERE c.shop_id = s.shop_id AND c.reopened_at IS NULL
               AND s.business_date BETWEEN c.period_start AND c.period_end)`,
      [productId, costCents, principal.id, String(basis)],
    );
  }
}

export interface AddedProduct {
  readonly id: number;
  /** As the catalog names them, which may differ in case from what was typed. */
  readonly brandName: string;
  readonly varietyName: string;
  readonly typeId: number;
  readonly typeName: string;
  readonly unitKind: UnitKind;
  readonly measureUnit: MeasureUnit | null;
  readonly costUnit: MeasureUnit | null;
  /** False when the type, brand and name were already a product, which is returned. */
  readonly created: boolean;
}

/**
 * Puts a product in the catalog, or finds the one already there.
 *
 * Anyone who records sales may add one, so a missing product never stops a
 * sale. Only the owner's cost is kept; anyone else's form has no cost field,
 * and a cost sent anyway is ignored rather than trusted.
 */
export async function addProduct(principal: Principal, input: ProductInput): Promise<AddedProduct> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    const type = await client.query<{ isActive: boolean }>(
      'SELECT is_active AS "isActive" FROM product_types WHERE id = $1',
      [input.typeId],
    );
    if (!type.rows[0]) throw new LedgerRefusalError('product_type_unknown');
    if (!type.rows[0].isActive) throw new LedgerRefusalError('product_type_retired');
    // Brand before name, matching every other mutation.
    const brandId = await resolveBrandId(client, input.brandName);
    const variety = await resolveVarietyId(client, input.varietyName);
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO products (product_type_id, brand_id, variety_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $4)
       ON CONFLICT (product_type_id, brand_id, variety_id) DO NOTHING
       RETURNING id::int`,
      [input.typeId, brandId, variety.id, principal.id],
    );
    if (inserted.rows[0]) {
      const id = inserted.rows[0].id;
      if (input.costCents !== null && can(principal, 'cost:read')) {
        await writeCost(client, principal, id, input.costCents, null);
      }
      return { id, created: true, ...(await namesOf(client, id)) };
    }

    const existing = await client.query<{ id: number; isActive: boolean }>(
      `SELECT id::int, is_active AS "isActive" FROM products
        WHERE product_type_id = $1 AND brand_id = $2 AND variety_id = $3`,
      [input.typeId, brandId, variety.id],
    );
    const row = existing.rows[0];
    if (!row) throw new ConcurrentEditError();
    if (!row.isActive) throw new LedgerRefusalError('product_retired');
    return { id: row.id, created: false, ...(await namesOf(client, row.id)) };
  });
}

type ProductNames = Omit<AddedProduct, 'id' | 'created'>;

async function namesOf(client: PoolClient, id: number): Promise<ProductNames> {
  const { rows } = await client.query<ProductNames>(
    `SELECT b.name AS "brandName", v.canonical_name AS "varietyName",
            t.id::int AS "typeId", t.name AS "typeName", t.unit_kind AS "unitKind",
            t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit"
       FROM products p
       JOIN product_types t ON t.id = p.product_type_id
       JOIN brands b ON b.id = p.brand_id
       JOIN varieties v ON v.id = p.variety_id
      WHERE p.id = $1`,
    [id],
  );
  return rows[0]!;
}

/**
 * Saves a product's selling prices (migration 0027): one for each size given,
 * and per unit of weight for a weight type (sizeId null). A blank clears a
 * price; nothing is deleted. Each price is saved against the version it was
 * opened at, so two people pricing at once cannot overwrite each other
 * unseen. An administrator's or the owner's (SC061).
 */
export async function setProductPrices(
  principal: Principal,
  input: ProductPricesInput,
): Promise<void> {
  require_(principal, 'prices:edit');
  await withActor(principal, async (client) => {
    try {
      for (const price of input.prices) {
        if (price.version === null) {
          if (price.priceCents === null) continue;
          const { rowCount } = await client.query(
            `INSERT INTO product_prices (product_id, size_id, price_cents, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $4)
             ON CONFLICT DO NOTHING`,
            [input.productId, price.sizeId, price.priceCents, principal.id],
          );
          // Someone else saved a price here first.
          if (rowCount === 0) throw new ConcurrentEditError();
          continue;
        }
        const { rowCount } = await client.query(
          `UPDATE product_prices SET price_cents = $4, updated_by = $5
            WHERE product_id = $1 AND size_id IS NOT DISTINCT FROM $2 AND version = $3`,
          [input.productId, price.sizeId, price.version, price.priceCents, principal.id],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
      }
    } catch (error) {
      if (error instanceof ConcurrentEditError) throw error;
      translateDatabaseError(error, '');
    }
  });
}

/** The owner's alone: cost is what profit is measured against. */
export async function setProductCost(principal: Principal, input: ProductCostInput): Promise<void> {
  require_(principal, 'cost:read');
  await withActor(principal, (client) =>
    writeCost(client, principal, input.id, input.costCents, input.version),
  );
}

/**
 * Retires a product from the sale forms, or brings it back. Its sales and
 * stock history stay as they are; nothing is deleted.
 */
export async function setProductActive(
  principal: Principal,
  id: number,
  version: number,
  active: boolean,
): Promise<void> {
  require_(principal, 'reference:edit');
  await withActor(principal, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE products SET is_active = $3, updated_by = $4
        WHERE id = $1 AND version = $2`,
      [id, version, active, principal.id],
    );
    if (rowCount === 0) throw new ConcurrentEditError();
  });
}

async function insertMovement(
  client: PoolClient,
  principal: Principal,
  shopId: number,
  values: {
    businessDate: string;
    productId: number;
    variantId: number | null;
    kind: 'receipt' | 'adjustment' | 'transfer';
    /** Where a transfer moves the stock to; null for anything else. */
    toShopId?: number | null;
    /** Why an adjustment changed the count (migration 0030); null for anything else. */
    reason?: string | null;
    amount: string;
    costCents: number | null;
    notes: string | null;
    idempotencyKey: string;
  },
): Promise<{ id: number; created: boolean }> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO stock_movements
       (shop_id, business_date, product_id, kind, amount, cost_cents, notes,
        created_by, updated_by, idempotency_key, variant_id, to_shop_id, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, $11, $12)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id::int`,
    [
      shopId,
      values.businessDate,
      values.productId,
      values.kind,
      values.amount,
      values.costCents,
      values.notes,
      principal.id,
      values.idempotencyKey,
      values.variantId,
      values.toShopId ?? null,
      values.reason ?? null,
    ],
  );
  if (rows[0]) return { id: rows[0].id, created: true };
  const existing = await client.query<{ id: number }>(
    'SELECT id::int FROM stock_movements WHERE idempotency_key = $1 AND shop_id = $2',
    [values.idempotencyKey, shopId],
  );
  // Asked of this shop only: a key another shop used answers nothing here.
  if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('stock entry');
  return { id: existing.rows[0].id, created: false };
}

/**
 * Stock received. The owner may give the delivery's cost, which becomes the
 * product's cost from now on; anyone else records the amount only.
 */
export async function receiveStock(
  principal: Principal,
  shopId: number,
  input: StockReceiptInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      const product = await productForSale(client, input.productId, { allowRetired: true });
      const cost = can(principal, 'cost:read') ? input.costCents : null;
      const movement = await insertMovement(client, principal, shopId, {
        ...input,
        variantId: input.variantId ?? null,
        amount: await baseAmount(client, input.amount, product),
        kind: 'receipt',
        costCents: cost,
      });
      if (movement.created && cost !== null) {
        await writeCost(client, principal, input.productId, cost, null);
      }
      return movement.id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** A recount, up or down, with its reason. Refused if it would leave less than nothing. */
export async function adjustStock(
  principal: Principal,
  shopId: number,
  input: StockAdjustmentInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      const product = await productForSale(client, input.productId, { allowRetired: true });
      const movement = await insertMovement(client, principal, shopId, {
        ...input,
        variantId: input.variantId ?? null,
        amount: await baseAmount(client, input.amount, product),
        kind: 'adjustment',
        costCents: null,
      });
      return movement.id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/**
 * Stock moved from this shop to another (migration 0010): one entry that
 * leaves this shop and arrives in the other, so the product's total is
 * unchanged. Refused if this shop has too little (SC019, per shop and per
 * variant), the other is retired (SC027), or either has closed the date
 * (SC001). Anyone who records stock may; it is corrected or voided from
 * the shop it left.
 */
export async function transferStock(
  principal: Principal,
  shopId: number,
  input: StockTransferInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      if (input.toShopId === shopId) throw new LedgerRefusalError('transfer_same_shop');
      const product = await productForSale(client, input.productId, { allowRetired: true });
      const movement = await insertMovement(client, principal, shopId, {
        ...input,
        variantId: input.variantId ?? null,
        amount: await baseAmount(client, input.amount, product),
        kind: 'transfer',
        costCents: null,
      });
      return movement.id;
    } catch (error) {
      if (error instanceof LedgerRefusalError) throw error;
      translateDatabaseError(error, input.businessDate);
    }
  });
}

export interface StockMovementRow {
  readonly id: number;
  readonly businessDate: string;
  readonly kind: 'receipt' | 'adjustment' | 'transfer' | 'return';
  /** Why an adjustment changed the count (migration 0030); null before reasons were kept. */
  readonly reason?: AdjustmentReason | null;
  readonly productLabel: string;
  readonly unitKind: UnitKind;
  readonly measureUnit: MeasureUnit | null;
  readonly costUnit: MeasureUnit | null;
  /** In the product's base unit: grams or units. */
  readonly amount: number;
  readonly notes: string | null;
  readonly shopId: number;
  readonly shopName: string;
  /** Where a transfer moved the stock to (migration 0010). */
  readonly toShopId?: number | null;
  readonly toShopName?: string | null;
  readonly createdByName: string | null;
  /** The owner's view only: per the type's cost unit, as the product's cost is. */
  readonly costCents?: number | null;
}

/**
 * Recent receipts, transfers and adjustments, newest first, from every shop,
 * or only those in these shops: made there, or moved into one of them
 * (migration 0018, for someone kept to some shops).
 */
export async function listStockMovements({
  limit = 50,
  withCost = false,
  shopIds,
}: {
  limit?: number;
  withCost?: boolean;
  shopIds?: readonly number[] | undefined;
} = {}): Promise<StockMovementRow[]> {
  const { rows } = await getPool().query<
    Omit<StockMovementRow, 'amount' | 'costCents'> & {
      amount: string;
      costCents: number | null;
    }
  >(
    `SELECT m.id::int, m.business_date::text AS "businessDate", m.kind,
            concat_ws(' · ', b.name, v.canonical_name) || ' (' || t.name || ')'
              || coalesce(' · ' || pv.label, '') AS "productLabel",
            t.unit_kind AS "unitKind", t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit",
            m.amount::text AS amount, m.notes, m.reason, m.shop_id::int AS "shopId",
            sh.name AS "shopName",
            m.to_shop_id::int AS "toShopId", ts.name AS "toShopName",
            coalesce(u.display_name, u.email) AS "createdByName",
            m.cost_cents AS "costCents"
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       JOIN product_types t ON t.id = p.product_type_id
       JOIN brands b ON b.id = p.brand_id
       JOIN varieties v ON v.id = p.variety_id
       LEFT JOIN product_variants pv ON pv.id = m.variant_id
       JOIN shops sh ON sh.id = m.shop_id
       LEFT JOIN shops ts ON ts.id = m.to_shop_id
       LEFT JOIN app_users u ON u.id = m.created_by
      WHERE m.voided_at IS NULL
        AND ($2::bigint[] IS NULL OR m.shop_id = ANY ($2) OR m.to_shop_id = ANY ($2))
      ORDER BY m.business_date DESC, m.id DESC
      LIMIT $1`,
    [limit, shopIds ? [...shopIds] : null],
  );
  return rows.map(({ costCents, amount, ...row }) => ({
    ...row,
    amount: Number(amount),
    ...(withCost ? { costCents } : {}),
  }));
}

/**
 * The brands and product names already in use, for the add-product form to
 * suggest, so a new product is typed the way the rest are.
 */
export async function listCatalogNames(): Promise<{ brands: string[]; varieties: string[] }> {
  const pool = getPool();
  const [brands, varieties] = await Promise.all([
    pool.query<{ name: string }>(
      'SELECT name FROM brands WHERE is_active AND merged_into IS NULL ORDER BY lower(name)',
    ),
    pool.query<{ name: string }>(
      `SELECT canonical_name AS name FROM varieties
        WHERE is_active AND merged_into IS NULL ORDER BY lower(canonical_name)`,
    ),
  ]);
  return {
    brands: brands.rows.map((r) => r.name),
    varieties: varieties.rows.map((r) => r.name),
  };
}
