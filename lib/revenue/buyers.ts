import type { PoolClient } from 'pg';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import type { Principal } from '@/lib/auth/authorize';
import { normalizeKey } from '@/lib/normalize';
import { ConcurrentEditError, LedgerRefusalError, translateDatabaseError } from './errors';
import { findExisting } from './reference-data';

/**
 * Buyers, as a list someone chooses from rather than a name they retype.
 *
 * Until now a buyer was created implicitly by whatever text was typed into the
 * credit-sale form. That is the mechanism by which one person becomes three
 * debtors: "Marcus", "Marcus M" and "marcus" normalize to three different keys,
 * each with its own balance, and "who owes us money" then has no correct
 * answer. Adding a buyer deliberately and picking from the list removes the
 * mechanism instead of cleaning up after it.
 *
 * Each shop keeps its own buyers: a buyer owes one shop, and the same name at
 * two shops is two buyers with two balances. Brands and product names are shared.
 */

export interface BuyerOption {
  readonly id: number;
  readonly name: string;
}

/**
 * Buyers available to be picked for a new debt.
 *
 * Filters on is_active, which nothing currently sets — the column has been
 * inert since the table was created, exactly as expense_categories.is_active
 * was. Filtering now means retiring a buyer works the day that lands rather
 * than needing this query found and changed later. Anywhere a buyer is already
 * attached to a debt must still render them, so the correction form keeps its
 * own fallback.
 */
export async function listBuyers(shopId: number): Promise<BuyerOption[]> {
  const { rows } = await getPool().query<BuyerOption>(
    `SELECT id, name FROM buyers WHERE shop_id = $1 AND is_active ORDER BY lower(name)`,
    [shopId],
  );
  return rows;
}

export interface AddedBuyer {
  readonly id: number;
  /** False when the name already existed, so the caller can say so plainly. */
  readonly created: boolean;
  /** The buyer this name was merged into, when it was. `id` is that buyer's. */
  readonly mergedInto?: string;
}

/**
 * Adds a buyer, or returns the one that already answers to that name.
 *
 * Idempotent on the normalized key rather than an error, because adding a name
 * that is already on the list is a thing people do and there is nothing wrong
 * with it. The caller is told which happened so it can say "added" or "already
 * on the list" rather than claiming something untrue.
 */
export async function addBuyer(
  principal: Principal,
  shopId: number,
  name: string,
): Promise<AddedBuyer> {
  const trimmed = name.trim();
  const key = normalizeKey(trimmed);

  return withActor(principal, async (client) => {
    const inserted = await client
      .query<{ id: number }>(
        `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ($1, $2, $3)
         ON CONFLICT (shop_id, normalized_key) DO NOTHING
         RETURNING id`,
        [shopId, trimmed, key],
      )
      .catch((error: unknown) => translateDatabaseError(error, ''));
    if (inserted.rows[0]) return { id: inserted.rows[0].id, created: true };

    // DO NOTHING rather than a no-op UPDATE: the update would take a row lock
    // and write a dead tuple on every attempt, which is what made concurrent
    // reference-data writes deadlock before.
    const existing = await findExisting(
      client,
      { table: 'buyers', nameColumn: 'name', perShop: true },
      key,
      shopId,
    );
    return { ...existing, created: false };
  });
}

/**
 * The name a buyer answers to right now, refusing a buyer from another shop.
 *
 * Read server-side when recording a debt so `buyer_source_text` records what
 * the shop actually chose. Taking a name from the form alongside an id would
 * let the two disagree, and the disagreement would be invisible. The database
 * refuses another shop's buyer too (deferred_sales_buyer_same_shop_fk); this
 * says so in words rather than as a foreign-key violation.
 */
export async function buyerNameFor(
  client: PoolClient,
  shopId: number,
  buyerId: number,
): Promise<string> {
  const { rows } = await client.query<{ name: string }>(
    'SELECT name FROM buyers WHERE id = $1 AND shop_id = $2',
    [buyerId, shopId],
  );
  if (!rows[0]) throw new LedgerRefusalError('buyer_not_in_shop');
  return rows[0].name;
}

/**
 * What an invoice to a buyer prints under "Bill to", and the days it is
 * given to pay (migration 0013). Every field may be empty: a walk-in buyer
 * has none of them.
 */
export interface BuyerDetails {
  readonly id: number;
  readonly name: string;
  readonly version: number;
  readonly contactName: string | null;
  readonly billingAddress: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly taxNumber: string | null;
  readonly paymentTermsDays: number | null;
  /** Their sales tax exemption number (migration 0016); set means exempt. */
  readonly taxExemptNumber: string | null;
}

const DETAILS = `SELECT id::int, name, version, contact_name AS "contactName",
         billing_address AS "billingAddress", email, phone, tax_number AS "taxNumber",
         payment_terms_days AS "paymentTermsDays", tax_exempt_number AS "taxExemptNumber"
    FROM buyers`;

/** A shop's buyers with their billing details, for the invoice form and the Lists page. */
export async function listBuyerDetails(shopId: number): Promise<BuyerDetails[]> {
  const { rows } = await getPool().query<BuyerDetails>(
    `${DETAILS} WHERE shop_id = $1 AND is_active ORDER BY lower(name)`,
    [shopId],
  );
  return rows;
}

/** One buyer of the shop with its billing details; null if not this shop's. */
export async function getBuyerDetails(shopId: number, id: number): Promise<BuyerDetails | null> {
  const { rows } = await getPool().query<BuyerDetails>(
    `${DETAILS} WHERE shop_id = $1 AND id = $2`,
    [shopId, id],
  );
  return rows[0] ?? null;
}

/**
 * Saves a buyer's billing details, at the version the form was opened with.
 * Invoices already issued keep the details they were issued with (SC045);
 * the next one issued to this buyer prints these.
 */
export async function saveBuyerDetails(
  principal: Principal,
  shopId: number,
  input: Omit<BuyerDetails, 'name'>,
): Promise<void> {
  await withActor(principal, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE buyers
          SET contact_name = $4, billing_address = $5, email = $6, phone = $7,
              tax_number = $8, payment_terms_days = $9, tax_exempt_number = $10
        WHERE id = $1 AND shop_id = $2 AND version = $3`,
      [
        input.id,
        shopId,
        input.version,
        input.contactName,
        input.billingAddress,
        input.email,
        input.phone,
        input.taxNumber,
        input.paymentTermsDays,
        input.taxExemptNumber,
      ],
    );
    if (rowCount !== 1) throw new ConcurrentEditError();
  });
}
