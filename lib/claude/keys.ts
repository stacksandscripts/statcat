/**
 * Keys that let Claude read the books (migration 0036).
 *
 * The owner gives Claude Code or Claude Desktop, on a computer in the
 * business's tailnet, a key for Statcat's MCP service. A key is shown once and
 * kept only as its sha256 hash, which the application role cannot select:
 * claude_key_check() answers for a presented key. It reads only the kinds of
 * records its scopes name, in its shops (or every shop its maker works in),
 * until it expires or is revoked. Keys are never deleted.
 *
 * The database holds the rules: only the owner makes, renames or revokes a
 * key (SC076); what a key reads and when it expires never change, a revoked
 * key stays revoked, and a key's shops are chosen when it is made (SC077).
 *
 * Erasable TypeScript with relative imports, so `npm run claude-key` can run
 * it by stripping types. Every function takes the pool or client it uses; the
 * app passes a client from withActor, so the triggers know who is acting.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

/** Every key starts with this, so a leaked one is easy to recognise and scan for. */
export const CLAUDE_KEY_PREFIX = 'statcat_ck_';

/** What a key may read. Pay and bank are the owner's and are never on by default. */
export const CLAUDE_SCOPES = ['books', 'stock', 'owed', 'pay', 'bank', 'drafts'] as const;
export type ClaudeScope = (typeof CLAUDE_SCOPES)[number];
export const DEFAULT_CLAUDE_SCOPES: readonly ClaudeScope[] = ['books', 'stock', 'owed'];

export const DEFAULT_KEY_DAYS = 90;
export const MAX_KEY_DAYS = 366;
export const MAX_LABEL_LENGTH = 80;
export const MAX_REASON_LENGTH = 300;

const KEY_PATTERN = /^statcat_ck_[A-Za-z0-9_-]{43}$/;

export class ClaudeKeyError extends Error {
  /** The database's SCxxx code, when the refusal came from it. */
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'ClaudeKeyError';
    this.code = code;
  }
}

type Db = Pool | PoolClient;

export interface NewClaudeKey {
  /** The key itself. Shown once, never stored. */
  readonly token: string;
  readonly hash: string;
  readonly hint: string;
}

export function hashClaudeKey(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/** A fresh key: the prefix and 32 random bytes. */
export function newClaudeKey(): NewClaudeKey {
  const token = `${CLAUDE_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashClaudeKey(token), hint: token.slice(-4) };
}

/**
 * The key in an Authorization header, or null when there is none or it is not
 * shaped like one of ours. A malformed key never reaches the database.
 */
export function readBearer(header: string | null | undefined): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  const token = match?.[1];
  return token && KEY_PATTERN.test(token) ? token : null;
}

export function isClaudeScope(value: string): value is ClaudeScope {
  return (CLAUDE_SCOPES as readonly string[]).includes(value);
}

export function cleanLabel(raw: string | undefined): string {
  const label = (raw ?? '').trim().replace(/\s+/g, ' ');
  if (label === '')
    throw new ClaudeKeyError('Give the key a name, such as the computer it is for.');
  if (label.length > MAX_LABEL_LENGTH) {
    throw new ClaudeKeyError(`A key's name can be at most ${MAX_LABEL_LENGTH} characters.`);
  }
  return label;
}

export function cleanScopes(raw: readonly string[]): ClaudeScope[] {
  const scopes: ClaudeScope[] = [];
  for (const value of raw) {
    const scope = value.trim().toLowerCase();
    if (!isClaudeScope(scope)) {
      throw new ClaudeKeyError(
        `"${value}" is not something a key can read. Choose from ${CLAUDE_SCOPES.join(', ')}.`,
      );
    }
    if (!scopes.includes(scope)) scopes.push(scope);
  }
  if (scopes.length === 0) throw new ClaudeKeyError('Choose at least one thing the key can read.');
  return CLAUDE_SCOPES.filter((scope) => scopes.includes(scope));
}

export function cleanDays(raw: number | string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_KEY_DAYS;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) throw new ClaudeKeyError('Give the number of days as a whole number.');
  const days = Number(text);
  if (days < 1 || days > MAX_KEY_DAYS) {
    throw new ClaudeKeyError(`A key lasts from 1 to ${MAX_KEY_DAYS} days.`);
  }
  return days;
}

/** A refusal from the database, as a sentence; anything else is rethrown. */
function refusal(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === 'SC076' || code === 'SC077') {
    throw new ClaudeKeyError((error as Error).message, code);
  }
  throw error;
}

function isClient(db: Db): db is PoolClient {
  return typeof (db as PoolClient).release === 'function';
}

export interface MakeClaudeKeyInput {
  readonly madeBy: string;
  readonly label: string | undefined;
  readonly scopes: readonly string[];
  /** 'all' for every shop its maker works in, now and later. */
  readonly shops: 'all' | readonly number[];
  readonly days?: number | string | undefined;
}

/**
 * Makes a key and returns it, the only time it is ever seen. Given a client,
 * it runs inside the caller's transaction (the app's withActor); given a
 * pool, it opens its own.
 */
export async function makeClaudeKey(
  db: Db,
  input: MakeClaudeKeyInput,
): Promise<{ id: number; token: string; expiresAt: Date }> {
  const label = cleanLabel(input.label);
  const scopes = cleanScopes(input.scopes);
  const days = cleanDays(input.days);
  const allShops = input.shops === 'all';
  const shopIds = allShops ? [] : [...new Set(input.shops as readonly number[])];
  if (!allShops && shopIds.length === 0) {
    throw new ClaudeKeyError('Choose the shops the key can read, or every shop.');
  }
  const key = newClaudeKey();

  const run = async (client: PoolClient) => {
    const { rows } = await client.query<{ id: string; expires_at: Date }>(
      `INSERT INTO claude_keys (label, token_hash, token_hint, made_by, all_shops, scopes, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7))
       RETURNING id, expires_at`,
      [label, key.hash, key.hint, input.madeBy, allShops, scopes, days],
    );
    const id = Number(rows[0]!.id);
    for (const shopId of shopIds) {
      await client.query(`INSERT INTO claude_key_shops (key_id, shop_id) VALUES ($1, $2)`, [
        id,
        shopId,
      ]);
    }
    return { id, token: key.token, expiresAt: rows[0]!.expires_at };
  };

  try {
    if (isClient(db)) {
      // The caller's transaction. A savepoint would not help: the shops are
      // checked when the caller commits.
      return await run(db);
    }
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const made = await run(client);
      await client.query('COMMIT');
      return made;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    refusal(error);
  }
}

export type ClaudeKeyStatus = 'active' | 'expired' | 'revoked';

export interface ClaudeKeyRow {
  readonly id: number;
  readonly label: string;
  readonly hint: string;
  readonly madeBy: string;
  readonly madeByName: string;
  readonly allShops: boolean;
  readonly shopIds: readonly number[];
  readonly shopNames: readonly string[];
  readonly scopes: readonly ClaudeScope[];
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly revokeReason: string | null;
  readonly status: ClaudeKeyStatus;
  readonly version: number;
}

/** Every key, newest first. Never the hash. */
export async function listClaudeKeys(db: Db): Promise<ClaudeKeyRow[]> {
  const { rows } = await db.query<{
    id: string;
    label: string;
    token_hint: string;
    made_by: string;
    made_by_name: string;
    all_shops: boolean;
    shop_ids: string[] | null;
    shop_names: string[] | null;
    scopes: ClaudeScope[];
    created_at: Date;
    expires_at: Date;
    revoked_at: Date | null;
    revoke_reason: string | null;
    expired: boolean;
    version: number;
  }>(
    `SELECT k.id, k.label, k.token_hint, k.made_by,
            coalesce(u.display_name, u.email) AS made_by_name,
            k.all_shops, k.scopes, k.created_at, k.expires_at, k.revoked_at, k.revoke_reason,
            k.expires_at <= now() AS expired, k.version,
            array_agg(s.id ORDER BY s.id) FILTER (WHERE s.id IS NOT NULL) AS shop_ids,
            array_agg(s.name ORDER BY s.id) FILTER (WHERE s.id IS NOT NULL) AS shop_names
       FROM claude_keys k
       JOIN app_users u ON u.id = k.made_by
       LEFT JOIN claude_key_shops ks ON ks.key_id = k.id
       LEFT JOIN shops s ON s.id = ks.shop_id
      GROUP BY k.id, u.display_name, u.email
      ORDER BY k.created_at DESC, k.id DESC`,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    label: row.label,
    hint: row.token_hint,
    madeBy: row.made_by,
    madeByName: row.made_by_name,
    allShops: row.all_shops,
    shopIds: (row.shop_ids ?? []).map(Number),
    shopNames: row.shop_names ?? [],
    scopes: row.scopes,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    revokeReason: row.revoke_reason,
    status: row.revoked_at ? 'revoked' : row.expired ? 'expired' : 'active',
    version: row.version,
  }));
}

/**
 * Revokes a key. It stops working on its next call. Given the version the
 * owner saw, a key changed since is refused rather than revoked unseen.
 */
export async function revokeClaudeKey(
  db: Db,
  input: { id: number; revokedBy: string | null; reason: string | undefined; version?: number },
): Promise<void> {
  const reason = (input.reason ?? '').trim().replace(/\s+/g, ' ');
  if (reason === '') throw new ClaudeKeyError('Say why the key is being revoked.');
  if (reason.length > MAX_REASON_LENGTH) {
    throw new ClaudeKeyError(`A reason can be at most ${MAX_REASON_LENGTH} characters.`);
  }
  try {
    const { rowCount } = await db.query(
      `UPDATE claude_keys
          SET revoked_at = now(), revoked_by = $2, revoke_reason = $3, updated_at = now()
        WHERE id = $1 AND revoked_at IS NULL AND ($4::int IS NULL OR version = $4)`,
      [input.id, input.revokedBy, reason, input.version ?? null],
    );
    if (rowCount === 0) {
      throw new ClaudeKeyError(
        `Key ${input.id} was not revoked: it does not exist, is already revoked, or changed since it was shown.`,
      );
    }
  } catch (error) {
    refusal(error);
  }
}

/** What a key in force may read, now. */
export interface ClaudeGrant {
  readonly keyId: number;
  readonly madeBy: string;
  readonly scopes: readonly ClaudeScope[];
  readonly allShops: boolean;
  /** The shops it reads, of those its maker still works in. */
  readonly shopIds: readonly number[];
}

/**
 * The grant for a presented key, or null when the key is malformed, unknown,
 * revoked, expired, or its maker is no longer an active owner. The caller
 * answers every null the same way, so a guess learns nothing.
 */
export async function checkClaudeKey(db: Db, token: string): Promise<ClaudeGrant | null> {
  if (!KEY_PATTERN.test(token)) return null;
  const { rows } = await db.query<{
    key_id: string;
    made_by: string;
    scopes: ClaudeScope[];
    all_shops: boolean;
    shop_ids: string[];
  }>(`SELECT key_id, made_by, scopes, all_shops, shop_ids FROM claude_key_check($1)`, [
    hashClaudeKey(token),
  ]);
  const row = rows[0];
  if (!row) return null;
  return {
    keyId: Number(row.key_id),
    madeBy: row.made_by,
    scopes: row.scopes,
    allShops: row.all_shops,
    shopIds: row.shop_ids.map(Number),
  };
}
