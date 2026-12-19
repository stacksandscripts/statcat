import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { normalizeKey } from '@/lib/normalize';
import type { PoolClient } from 'pg';
import type { Principal } from '@/lib/auth/authorize';
import { ConcurrentEditError } from './errors';

/**
 * Looking after the lists that everything else points at.
 *
 * Buyers, brands, product names, expense categories, staff and payees accrue as data is entered.
 * Until now nothing could correct them, so a name typed two ways was two rows
 * with two balances and "who owes us money" had no correct answer. Choosing a
 * buyer from a list stopped new duplicates; this is how the existing ones get
 * resolved.
 *
 * Renaming and merging are deliberately different operations with different
 * privileges. Renaming changes what the list says and nothing else — the
 * *_source_text columns record what each row was called when it was written,
 * so the books still say what they said. Merging repoints rows, including rows
 * inside closed periods, which is why it needs an administrator: the database
 * would refuse a member anyway, through enforce_closed_period.
 */

export type ReferenceKind = 'buyer' | 'brand' | 'variety' | 'category' | 'staff' | 'payee';

interface ReferenceTable {
  readonly table: string;
  /** varieties calls it canonical_name; everything else calls it name. */
  readonly nameColumn: string;
  readonly label: string;
  /** Every foreign key a merge has to repoint, or rows are orphaned. */
  readonly references: ReadonlyArray<{ table: string; column: string }>;
  /**
   * The column that decides display order, where one exists.
   *
   * Only expense categories have it. Buyers, brands and product names are read
   * alphabetically because that is how someone looks for a name; a category
   * list is short and read as a whole, so the order it is presented in is a
   * choice worth making.
   */
  readonly sortColumn?: string;
  /**
   * Whether each shop keeps its own list. Only buyers: a buyer owes one shop.
   * Brands, product names and expense categories are shared by every shop.
   */
  readonly perShop?: boolean;
  /**
   * Run before the references are repointed, with the absorbed row as $1 and
   * the one kept as $2. Payees are tagged with the categories they are paid
   * under, and an expense's payee must be tagged for its category (migration
   * 0033), so a merge first gives the kept row every tag the absorbed one had.
   */
  readonly beforeMerge?: string;
  /**
   * For a shared list that a shop sees only part of: the condition on a row
   * (alias `r`) that the shop at parameter `$n` sees it. Staff: the people who
   * work there (migration 0023). The name stays unique across every shop.
   */
  readonly seenBy?: (position: number, alias: string) => string;
  /**
   * Run after a name is added, or found already on the list, with the row as
   * $1 and the shop it was added from as $2.
   */
  readonly afterAdd?: string;
}

/** Every tag of $1 on $2 as well, for a merge of payees or of categories. */
const UNION_PAYEE_TAGS = (who: 'payee' | 'category') =>
  who === 'payee'
    ? `INSERT INTO payee_categories (payee_id, category_id)
       SELECT $2, category_id FROM payee_categories WHERE payee_id = $1 AND is_active
       ON CONFLICT (payee_id, category_id) DO UPDATE SET is_active = true
        WHERE NOT payee_categories.is_active`
    : // Not onto a category that pays staff: salary names a person, never a
      // payee, and a payee tagged with it could not be saved from Lists again.
      `INSERT INTO payee_categories (payee_id, category_id)
       SELECT payee_id, $2 FROM payee_categories
        WHERE category_id = $1 AND is_active
          AND NOT (SELECT pays_staff FROM expense_categories WHERE id = $2)
       ON CONFLICT (payee_id, category_id) DO UPDATE SET is_active = true
        WHERE NOT payee_categories.is_active`;

const TABLES: Record<ReferenceKind, ReferenceTable> = {
  buyer: {
    table: 'buyers',
    nameColumn: 'name',
    label: 'buyer',
    references: [
      { table: 'deferred_sales', column: 'buyer_id' },
      // A borrower is on the same list (migration 0031).
      { table: 'cash_loans', column: 'buyer_id' },
      // And an invoice names its buyer (migration 0008); its credit lines
      // move with it, checked together at commit.
      { table: 'invoices', column: 'buyer_id' },
    ],
    perShop: true,
  },
  brand: {
    table: 'brands',
    nameColumn: 'name',
    label: 'brand',
    references: [
      // Products first: if both brands already have a product of the same
      // type and name, the merge is refused before anything moves.
      { table: 'products', column: 'brand_id' },
      { table: 'deferred_sales', column: 'brand_id' },
      { table: 'pack_receipts', column: 'brand_id' },
      { table: 'bulk_sales', column: 'brand_id' },
    ],
  },
  variety: {
    table: 'varieties',
    nameColumn: 'canonical_name',
    label: 'product name',
    references: [
      // Products first: if both names already have a product of the same type
      // and brand, the merge is refused before anything moves.
      { table: 'products', column: 'variety_id' },
      { table: 'deferred_sales', column: 'variety_id' },
      { table: 'pack_receipts', column: 'variety_id' },
      { table: 'bulk_sales', column: 'variety_id' },
    ],
  },
  category: {
    table: 'expense_categories',
    nameColumn: 'name',
    label: 'expense category',
    references: [
      { table: 'expenses', column: 'category_id' },
      // Migration 0032: a bill is filed under a category, like its payments.
      { table: 'supplier_bills', column: 'category_id' },
      // Migration 0033: and so is a repeating bill.
      { table: 'bill_schedules', column: 'category_id' },
      // Migration 0044: the category a supplier's refund comes off.
      { table: 'money_in', column: 'category_id' },
    ],
    sortColumn: 'sort_order',
    beforeMerge: UNION_PAYEE_TAGS('category'),
  },
  // The people salary is paid to, shared by every shop (migration 0032).
  // Each works in some shops or all of them (migration 0023), and a shop's
  // list shows its own people.
  staff: {
    table: 'staff',
    nameColumn: 'name',
    label: 'staff member',
    references: [{ table: 'expenses', column: 'staff_id' }],
    seenBy: (position, alias) => `staff_works_in(${alias}.id, $${position})`,
    // Added from a shop's list, the person works in that shop. So does
    // someone already on the list whose name is added from another shop.
    afterAdd: `INSERT INTO staff_shops (staff_id, shop_id)
               SELECT $1, $2 WHERE NOT (SELECT all_shops FROM staff WHERE id = $1)
               ON CONFLICT (staff_id, shop_id) DO UPDATE SET is_active = true
                WHERE NOT staff_shops.is_active`,
    // The person kept works wherever the absorbed one worked or was paid, so
    // every expense that moves still names someone who works in its shop.
    beforeMerge: `INSERT INTO staff_shops (staff_id, shop_id)
                  SELECT $2, sh.id FROM shops sh
                   WHERE NOT (SELECT all_shops FROM staff WHERE id = $2)
                     AND (staff_works_in($1, sh.id)
                          OR EXISTS (SELECT 1 FROM expenses e
                                      WHERE e.staff_id = $1 AND e.shop_id = sh.id))
                  ON CONFLICT (staff_id, shop_id) DO UPDATE SET is_active = true
                   WHERE NOT staff_shops.is_active`,
  },
  // Who any other expense is paid to, shared by every shop (migration 0033).
  payee: {
    table: 'payees',
    nameColumn: 'name',
    label: 'payee',
    references: [
      { table: 'expenses', column: 'payee_id' },
      // Migration 0032: the supplier a bill is from.
      { table: 'supplier_bills', column: 'payee_id' },
      // Migration 0033: who a repeating bill is from.
      { table: 'bill_schedules', column: 'payee_id' },
      // Migration 0044: the supplier a refund came from.
      { table: 'money_in', column: 'payee_id' },
    ],
    beforeMerge: UNION_PAYEE_TAGS('payee'),
  },
};

export function referenceTable(kind: ReferenceKind): ReferenceTable {
  return TABLES[kind];
}

/**
 * The condition that keeps a statement to one shop's rows, for a list each
 * shop keeps for itself, and nothing for a shared one. The shop is always the
 * parameter at `position`, so every statement passes it either way.
 */
/** inShop, and for a shared list a shop sees part of, only that part. */
function seenIn(t: ReferenceTable, position: number, alias: string): string {
  return t.seenBy ? t.seenBy(position, alias) : inShop(t, position, alias);
}

function inShop(t: Pick<ReferenceTable, 'perShop'>, position: number, alias = ''): string {
  const column = alias ? `${alias}.shop_id` : 'shop_id';
  return t.perShop ? `${column} = $${position}` : `$${position}::bigint IS NOT NULL`;
}

/** A name is already taken, so the remedy is a merge rather than a rename. */
export class NameTakenError extends Error {
  constructor(label: string) {
    super(`Another ${label} already uses that name. Merge them instead of renaming.`);
    this.name = 'NameTakenError';
  }
}

/**
 * Two brands, or two product names, that each already have a product of the
 * same type with the same other half. Merging them would make two products of
 * one, each with its own stock, so it is refused rather than guessed at.
 */
export class ProductMergeConflictError extends Error {
  constructor(label: string) {
    super(
      `Both ${label}s already have a product of the same type and the same other half, each with its own stock and sales, so they cannot be merged.`,
    );
    this.name = 'ProductMergeConflictError';
  }
}

export class MergeIntoSelfError extends Error {
  constructor() {
    super('Choose two different rows to merge.');
    this.name = 'MergeIntoSelfError';
  }
}

export interface ReferenceRow {
  readonly id: number;
  readonly name: string;
  readonly isActive: boolean;
  readonly version: number;
  /** How many rows point at this one, across every table that can. */
  readonly usageCount: number;
  /** Null for the lists that have no chosen order. */
  readonly sortOrder: number | null;
}

/**
 * The list, with how much each row is actually used.
 *
 * The count is what makes a merge decidable: it is the difference between
 * absorbing a typo used once and absorbing a name that half the ledger points
 * at. Retired rows are included, because they are exactly what someone is
 * looking for when they wonder where a name went.
 */
export async function listReferenceRows(
  kind: ReferenceKind,
  shopId: number,
): Promise<ReferenceRow[]> {
  const t = TABLES[kind];
  const usage = t.references
    .map((r) => `(SELECT count(*) FROM ${r.table} x WHERE x.${r.column} = r.id)`)
    .join(' + ');

  // A list with a chosen order is read in that order, including its retired
  // rows: moving one and seeing it stay put would make the control look broken.
  const order = t.sortColumn
    ? `r.${t.sortColumn}, lower(r.${t.nameColumn})`
    : `r.is_active DESC, lower(r.${t.nameColumn})`;

  const { rows } = await getPool().query<ReferenceRow>(
    `SELECT r.id,
            r.${t.nameColumn} AS name,
            r.is_active AS "isActive",
            r.version,
            (${usage})::int AS "usageCount",
            ${t.sortColumn ? `r.${t.sortColumn}` : 'NULL::int'} AS "sortOrder"
       FROM ${t.table} r
      WHERE ${seenIn(t, 1, 'r')}
      ORDER BY ${order}`,
    [shopId],
  );
  return rows;
}

/**
 * Adds a row to a list.
 *
 * Goes through withActor like every other write here. An insert made on a
 * plain pool connection records a null actor in the audit trail, and a null
 * actor is this schema's signal that a change did not come through the
 * dashboard at all — so an unattributed insert would not merely lose the name,
 * it would actively misreport a screen action as a hand-written one.
 *
 * Idempotent on the normalized key: adding a name already on the list is
 * something people do, and the caller is told which happened rather than being
 * shown an error for a harmless act.
 */
export async function createReferenceRow(
  principal: Principal,
  kind: ReferenceKind,
  shopId: number,
  name: string,
): Promise<{ id: number; created: boolean; mergedInto?: string }> {
  const t = TABLES[kind];
  const trimmed = name.trim();
  const key = normalizeKey(trimmed);

  return withActor(principal, async (client) => {
    // A new category goes to the end. Without this it took the column default
    // of zero and jumped to the top of every category list in the application,
    // ahead of rows that were deliberately ordered.
    const columns = [
      t.nameColumn,
      'normalized_key',
      ...(t.sortColumn ? [t.sortColumn] : []),
      ...(t.perShop ? ['shop_id'] : []),
    ];
    const values = [
      '$1',
      '$2',
      ...(t.sortColumn ? [`(SELECT coalesce(max(${t.sortColumn}), 0) + 10 FROM ${t.table})`] : []),
      ...(t.perShop ? ['$3'] : []),
    ];
    const conflict = t.perShop ? '(shop_id, normalized_key)' : '(normalized_key)';

    const inserted = await client.query<{ id: number }>(
      `INSERT INTO ${t.table} (${columns.join(', ')}) VALUES (${values.join(', ')})
       ON CONFLICT ${conflict} DO NOTHING
       RETURNING id`,
      t.perShop ? [trimmed, key, shopId] : [trimmed, key],
    );
    const added = inserted.rows[0]
      ? { id: inserted.rows[0].id, created: true }
      : { ...(await findExisting(client, t, key, shopId)), created: false };
    if (t.afterAdd) await client.query(t.afterAdd, [added.id, shopId]);
    return added;
  });
}

/**
 * The row a name already answers to — the surviving row, if it was merged.
 *
 * Second review, M3. Returning the absorbed row here meant "already on the
 * list" for a name that had been merged away, and new entries written against
 * the retired row.
 */
export async function findExisting(
  client: PoolClient,
  t: Pick<ReferenceTable, 'table' | 'nameColumn' | 'perShop'>,
  key: string,
  shopId: number,
): Promise<{ id: number; mergedInto?: string }> {
  const { rows } = await client.query<{ id: number; merged_name: string | null }>(
    `SELECT coalesce(r.merged_into, r.id) AS id, m.${t.nameColumn} AS merged_name
       FROM ${t.table} r
       LEFT JOIN ${t.table} m ON m.id = r.merged_into
      WHERE r.normalized_key = $1 AND ${inShop(t, 2, 'r')}`,
    [key, shopId],
  );
  const row = rows[0];
  // The insert above was skipped because this key exists, and nothing here is
  // hard-deleted, so the row is there.
  if (!row) throw new ConcurrentEditError();
  return row.merged_name === null ? { id: row.id } : { id: row.id, mergedInto: row.merged_name };
}

/**
 * Renames a row, recomputing the key that decides identity.
 *
 * Version-checked, because this is reached from a list someone may have had
 * open for a while. A collision on the normalized key means another row
 * already answers to that name, and the honest answer is that they should be
 * merged rather than that the rename "failed".
 */
export async function renameReferenceRow(
  principal: Principal,
  kind: ReferenceKind,
  shopId: number,
  id: number,
  name: string,
  version: number,
): Promise<void> {
  const t = TABLES[kind];
  const trimmed = name.trim();

  return withActor(principal, async (client) => {
    try {
      const { rowCount } = await client.query(
        `UPDATE ${t.table}
            SET ${t.nameColumn} = $2, normalized_key = $3
          WHERE id = $1 AND version = $4 AND ${inShop(t, 5)}`,
        [id, trimmed, normalizeKey(trimmed), version, shopId],
      );
      if (rowCount === 0) throw new ConcurrentEditError();
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new NameTakenError(t.label);
      }
      throw error;
    }
  });
}

/** Takes a row out of the lists new entries are chosen from. History is untouched. */
export async function retireReferenceRow(
  principal: Principal,
  kind: ReferenceKind,
  shopId: number,
  id: number,
  version: number,
  active: boolean,
): Promise<void> {
  const t = TABLES[kind];
  return withActor(principal, async (client) => {
    // Restoring a merged row also undoes where its name was redirected: someone
    // bringing it back wants it answering to its own name again.
    const { rowCount } = await client.query(
      `UPDATE ${t.table}
          SET is_active = $3,
              merged_into = CASE WHEN $3 THEN NULL ELSE merged_into END
        WHERE id = $1 AND version = $2 AND ${inShop(t, 4)}`,
      [id, version, active, shopId],
    );
    if (rowCount === 0) throw new ConcurrentEditError();
  });
}

/** Which way a row moves in a list that has a chosen order. */
export type MoveDirection = 'up' | 'down';

/** A list that has no chosen order cannot be reordered. */
export class NotOrderableError extends Error {
  constructor(label: string) {
    super(`The ${label} list is read alphabetically and has no order to change.`);
    this.name = 'NotOrderableError';
  }
}

/**
 * Moves one row up or down the list.
 *
 * Written as "compute the order I want, then write only what differs" rather
 * than as a swap of two values. A swap assumes every row already holds a
 * distinct sort order, which was true of the seeded categories and not true of
 * anything created afterwards — those took the column default of zero. This
 * form repairs that as a side effect: whatever the values were, afterwards they
 * are sequential and the requested move has happened.
 *
 * In the ordinary case exactly two rows change, so the audit trail records a
 * move rather than a renumbering of the whole list.
 *
 * Returns false when the row is already at the end it was asked to move
 * towards. That is not an error — it is the button being pressed once more
 * than necessary — but the caller is told, so it can say nothing happened.
 */
export async function moveReferenceRow(
  principal: Principal,
  kind: ReferenceKind,
  id: number,
  version: number,
  direction: MoveDirection,
): Promise<boolean> {
  const t = TABLES[kind];
  if (!t.sortColumn) throw new NotOrderableError(t.label);
  const sort = t.sortColumn;

  return withActor(principal, async (client) => {
    // Locked in the order they are displayed in, so two people reordering at
    // once cannot interleave into something neither of them chose.
    const { rows } = await client.query<{ id: number; sort: number; version: number }>(
      `SELECT id, ${sort} AS sort, version
         FROM ${t.table}
        ORDER BY ${sort}, lower(${t.nameColumn})
          FOR UPDATE`,
    );

    const index = rows.findIndex((row) => row.id === id);
    if (index === -1) throw new ConcurrentEditError();
    if (rows[index]!.version !== version) throw new ConcurrentEditError();

    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= rows.length) return false;

    const reordered = [...rows];
    [reordered[index], reordered[target]] = [reordered[target]!, reordered[index]!];

    // Sequential from ten, matching how the list was seeded, and written only
    // where the value actually changes.
    for (const [position, row] of reordered.entries()) {
      const desired = (position + 1) * 10;
      if (row.sort === desired) continue;
      await client.query(`UPDATE ${t.table} SET ${sort} = $2 WHERE id = $1`, [row.id, desired]);
    }

    return true;
  });
}

export interface MergeResult {
  /** Rows repointed, per table, so the interface can say what it did. */
  readonly moved: Record<string, number>;
  readonly total: number;
}

/**
 * Absorbs one row into another.
 *
 * Every referencing row is repointed and the absorbed row is retired rather
 * than deleted — nothing in this schema is hard-deleted, and keeping it means
 * the audit trail still resolves the id it references.
 *
 * One transaction, so a merge cannot half-happen and leave some debts against
 * a buyer who has been retired. Repointing fires each table's audit and
 * version triggers, which is intended: the change is attributable, and a row
 * that moved genuinely changed, so an open correction form for it should be
 * refused as stale.
 *
 * Rows inside a closed period are repointed too, which is why this needs
 * reference:merge. enforce_closed_period lets a repoint through for anyone,
 * because it changes which row a name resolves to and no figure in the period
 * (migration 0003); the capability is what keeps it to administrators.
 */
export async function mergeReferenceRows(
  principal: Principal,
  kind: ReferenceKind,
  shopId: number,
  sourceId: number,
  targetId: number,
  sourceVersion: number,
): Promise<MergeResult> {
  if (sourceId === targetId) throw new MergeIntoSelfError();
  const t = TABLES[kind];

  return withActor(principal, async (client) => {
    // Lock the row being absorbed first, so two merges of the same source
    // cannot both read it as live and both repoint.
    const { rows } = await client.query<{ version: number }>(
      `SELECT version FROM ${t.table} WHERE id = $1 AND ${inShop(t, 2)} FOR UPDATE`,
      [sourceId, shopId],
    );
    if (!rows[0] || rows[0].version !== sourceVersion) throw new ConcurrentEditError();

    // A target that was itself merged stands for the row it went into, so the
    // absorbed name never points at another absorbed name.
    const target = await client.query<{ id: number }>(
      // In the same shop, for a list each shop keeps: one shop's buyer cannot
      // absorb another's debts.
      `SELECT coalesce(merged_into, id) AS id FROM ${t.table} WHERE id = $1 AND ${inShop(t, 2)}`,
      [targetId, shopId],
    );
    const into = target.rows[0]?.id;
    if (into === undefined) throw new ConcurrentEditError();
    if (into === sourceId) throw new MergeIntoSelfError();

    if (t.beforeMerge) await client.query(t.beforeMerge, [sourceId, into]);

    // Retired, and redirected: the absorbed name keeps its key, so without
    // merged_into the next person to type it would get the retired row back
    // (second review, M3). Names already redirected here follow it, which keeps
    // every redirect one hop.
    //
    // Before the repointing below, not after: an entry in a closed period may
    // change what it points at only to follow a merge (migration 0028), and
    // this row is what says the merge happened.
    await client.query(`UPDATE ${t.table} SET merged_into = $2 WHERE merged_into = $1`, [
      sourceId,
      into,
    ]);
    await client.query(`UPDATE ${t.table} SET is_active = false, merged_into = $2 WHERE id = $1`, [
      sourceId,
      into,
    ]);

    const moved: Record<string, number> = {};
    let total = 0;
    for (const ref of t.references) {
      const result = await client
        .query(`UPDATE ${ref.table} SET ${ref.column} = $2 WHERE ${ref.column} = $1`, [
          sourceId,
          into,
        ])
        .catch((error: { code?: string; constraint?: string }) => {
          if (error.code === '23505' && error.constraint === 'products_identity_uq') {
            throw new ProductMergeConflictError(t.label);
          }
          throw error;
        });
      moved[ref.table] = result.rowCount ?? 0;
      total += result.rowCount ?? 0;
    }

    return { moved, total };
  });
}
