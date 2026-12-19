/**
 * The one-time code that opens first-run setup at /welcome.
 *
 * An install with no accounts would otherwise hand the business to whoever
 * reached /welcome first. The code is printed once on the install machine by
 * `npm run setup -- code` and typed into the page by the owner, so someone
 * else on the network who reaches the page first gets nowhere.
 *
 * Twelve characters from Crockford's base-32 alphabet (no I, L, O or U), shown
 * as XXXX-XXXX-XXXX: 60 bits, easy to read off a screen and type. Only its
 * SHA-256 is stored. A wrong code costs a try, and five lock setup for fifteen
 * minutes (the database counts them), so guessing is hopeless
 * well before the code runs out after a day.
 *
 * Erasable TypeScript with relative imports, so Node can run the command line
 * by stripping types.
 */
import { createHash, randomInt } from 'node:crypto';
import type { Pool } from 'pg';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const SETUP_CODE_LENGTH = 12;

/** A code lasts a day: long enough to install in the evening and set up next morning. */
export const SETUP_CODE_TTL_MS = 24 * 60 * 60 * 1000;

/** Where the owner types it. Kept here so the command line and the app agree. */
export const WELCOME_PATH = '/welcome';

/** A new code, as the owner will see it: XXXX-XXXX-XXXX. */
export function createSetupCode(): string {
  let raw = '';
  for (let i = 0; i < SETUP_CODE_LENGTH; i += 1) raw += ALPHABET[randomInt(ALPHABET.length)];
  return formatSetupCode(raw);
}

/** Twelve code characters in groups of four. */
export function formatSetupCode(canonical: string): string {
  return canonical.match(/.{1,4}/g)!.join('-');
}

/**
 * A code as typed, made canonical, or null if it cannot be one.
 *
 * Forgiving where a person reading it off a screen would be: case, spaces and
 * hyphens don't matter, and the letters Crockford leaves out read as the
 * digits they look like (O as 0, I and L as 1). Anything else is refused
 * rather than guessed at, which costs no try.
 */
export function normalizeSetupCode(typed: string): string | null {
  const canonical = typed
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (canonical.length !== SETUP_CODE_LENGTH) return null;
  for (const char of canonical) if (!ALPHABET.includes(char)) return null;
  return canonical;
}

/** What is stored and compared: the SHA-256 of the canonical code. */
export function hashSetupCode(canonical: string): string {
  return createHash('sha256').update(`statcat-setup:${canonical}`).digest('base64url');
}

export class SetupCodeError extends Error {}

/**
 * Issues a new setup code, replacing any earlier one and clearing a lock.
 * Run as the schema owner. Refused once any account exists: setup is done,
 * and accounts are then added from the Accounts page or `npm run user`.
 */
export async function issueSetupCode(pool: Pool, now: Date = new Date()): Promise<string> {
  const code = createSetupCode();
  const canonical = normalizeSetupCode(code)!;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // The same row lock the setup functions take, so a code cannot be issued
    // halfway through someone finishing setup.
    await client.query('SELECT 1 FROM setup_code WHERE id = 1 FOR UPDATE');
    const accounts = await client.query('SELECT 1 FROM app_users LIMIT 1');
    if (accounts.rowCount) {
      throw new SetupCodeError(
        'Setup is already done: this install has an account. Add others from the Accounts page, or with npm run user.',
      );
    }
    await client.query(
      `INSERT INTO setup_code (id, code_hash, expires_at) VALUES (1, $1, $2)
       ON CONFLICT (id) DO UPDATE
         SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at,
             failed_count = 0, locked_until = NULL, used_at = NULL, updated_at = now()`,
      [hashSetupCode(canonical), new Date(now.getTime() + SETUP_CODE_TTL_MS)],
    );
    await client.query(
      `INSERT INTO auth_events (event, detail) VALUES ('setup_code_issued', 'from the command line')`,
    );
    await client.query('COMMIT');
    return code;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
