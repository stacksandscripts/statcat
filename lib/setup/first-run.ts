/**
 * First-run setup: an install with no accounts becomes a working business.
 *
 * Every page of an install with no accounts sends to /welcome (see
 * requireUser and the sign-in page). There the owner types the one-time setup
 * code from `npm run setup -- code`, and one transaction creates their
 * account, the business settings with the features it uses, the shops and
 * their counter lines, and the starting expense categories, then signs them
 * in.
 *
 * The rules live in the database: setup_check_code counts
 * wrong codes and locks after five; setup_create_owner refuses once any
 * account exists (SC031) or when the code is no longer good (SC032), and makes
 * the new owner the transaction's actor, so the settings and shops pass the
 * owner-only rules as the owner's own work and the audit trail says so.
 *
 * Every function takes the pool it works through, so the integration suite
 * can run setup against an empty database of its own.
 */
import { cache } from 'react';
import type { Pool } from 'pg';
import { getPool } from '@/lib/db/client';
import { hashPassword } from '@/lib/auth/password';
import { openSession, type RequestMeta } from '@/lib/auth/service';
import { normalizeKey } from '@/lib/normalize';
import { hashSetupCode, normalizeSetupCode } from './setup-code';
import type { WelcomeInput } from './welcome-input';

/** What the database said about a code (setup_check_code). */
export type SetupCodeStatus = 'ok' | 'wrong' | 'locked' | 'expired' | 'none' | 'done';

export const SETUP_CODE_MESSAGES: Record<Exclude<SetupCodeStatus, 'ok'>, string> = {
  wrong: 'That is not the setup code. Check it against the one shown when the install finished.',
  locked:
    'Setup is locked for 15 minutes after five wrong codes. Wait, or run npm run setup -- code on the install machine for a new code.',
  expired: 'That code has run out. Run npm run setup -- code on the install machine for a new one.',
  none: 'No setup code has been issued. Run npm run setup -- code on the install machine.',
  done: 'Setup is already done. Sign in instead.',
};

/** True while the install has no accounts, so setup is still open. */
export async function setupNeeded(pool: Pool = getPool()): Promise<boolean> {
  const { rows } = await pool.query<{ needed: boolean }>(
    'SELECT NOT EXISTS (SELECT 1 FROM app_users) AS needed',
  );
  return rows[0]!.needed;
}

/** setupNeeded, asked once per request. */
export const isSetupNeeded = cache(() => setupNeeded());

/**
 * Checks a code as typed. A code that cannot be one (wrong length, a
 * character no code uses) is refused here without costing a try; anything
 * else goes to the database, which counts it.
 */
export async function checkSetupCode(
  typed: string,
  meta: RequestMeta,
  pool: Pool = getPool(),
): Promise<SetupCodeStatus> {
  const canonical = normalizeSetupCode(typed);
  const { rows } = await pool.query<{ status: SetupCodeStatus }>(
    'SELECT setup_check_code($1, $2, $3) AS status',
    [canonical ? hashSetupCode(canonical) : null, meta.ipAddress ?? null, meta.userAgent ?? null],
  );
  return rows[0]!.status;
}

/** Category names the install keeps for itself, which setup may not reuse. */
export async function reservedCategoryNames(pool: Pool = getPool()): Promise<string[]> {
  const { rows } = await pool.query<{ name: string }>('SELECT name FROM expense_categories');
  return rows.map((row) => row.name);
}

export type FirstRunResult =
  | {
      readonly ok: true;
      readonly userId: string;
      readonly token: string;
      readonly shopIds: readonly number[];
    }
  | { readonly ok: false; readonly status: Exclude<SetupCodeStatus, 'ok'> };

/**
 * Sets the business up and signs the owner in, all or nothing.
 *
 * With one shop the session is in it; with more there is no default, and the
 * owner is asked which shop they are at, as at every sign-in.
 */
export async function completeFirstRun(
  input: WelcomeInput,
  meta: RequestMeta,
  pool: Pool = getPool(),
): Promise<FirstRunResult> {
  // Counted, and committed whatever happens next.
  const status = await checkSetupCode(input.code, meta, pool);
  if (status !== 'ok') return { ok: false, status };

  // Hashing is slow on purpose; done before any connection is held.
  const passwordHash = await hashPassword(input.owner.password);
  const codeHash = hashSetupCode(normalizeSetupCode(input.code)!);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      'SELECT setup_create_owner($1, $2, $3, $4, $5, $6) AS id',
      [
        codeHash,
        input.owner.email,
        input.owner.name,
        passwordHash,
        meta.ipAddress ?? null,
        meta.userAgent ?? null,
      ],
    );
    const userId = rows[0]!.id;

    // The owner is now the transaction's actor (setup_create_owner).
    await client.query(
      `INSERT INTO business_settings
         (id, name, currency, timezone, feature_packs, feature_stock, feature_credit, feature_loans)
       VALUES (1, $1, $2, $3, $4, $5, $6, $7)`,
      [
        input.business.name,
        input.business.currency,
        input.business.timezone,
        input.features.packs,
        input.features.stock,
        input.features.credit,
        input.features.loans,
      ],
    );

    const shopIds: number[] = [];
    for (const shop of input.shops) {
      const inserted = await client.query<{ id: number }>(
        'INSERT INTO shops (name) VALUES ($1) RETURNING id::int AS id',
        [shop.name],
      );
      const shopId = inserted.rows[0]!.id;
      shopIds.push(shopId);
      for (const [index, line] of shop.lines.entries()) {
        await client.query(
          `INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
           VALUES ($1, $2, $3, $4)`,
          [shopId, line, normalizeKey(line), (index + 1) * 10],
        );
      }
    }

    // The category staff pay is filed under asks for the person paid on
    // every expense (migration 0022 lets the owner, who is this transaction's
    // actor, say which one it is).
    const payKey = input.payCategory === null ? null : normalizeKey(input.payCategory);
    // Stock bought counts in profit and loss's cost of goods (migration 0031),
    // so a first week's margin is not read off stock that was never costed.
    const stockKeys = new Set(input.stockCategories.map(normalizeKey));
    for (const [index, name] of input.categories.entries()) {
      await client.query(
        `INSERT INTO expense_categories (name, normalized_key, sort_order, pays_staff, buys_stock)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          name,
          normalizeKey(name),
          (index + 1) * 10,
          normalizeKey(name) === payKey,
          stockKeys.has(normalizeKey(name)),
        ],
      );
    }

    const token = await openSession(
      client,
      userId,
      meta,
      shopIds.length === 1 ? shopIds[0]! : null,
    );
    await client.query('COMMIT');
    return { ok: true, userId, token, shopIds };
  } catch (error) {
    await client.query('ROLLBACK');
    const code = (error as { code?: unknown }).code;
    // Someone finished setup, or a new code was issued, between the check and now.
    if (code === 'SC031') return { ok: false, status: 'done' };
    if (code === 'SC032') return { ok: false, status: 'wrong' };
    throw error;
  } finally {
    client.release();
  }
}
