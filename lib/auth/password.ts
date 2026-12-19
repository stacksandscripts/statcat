import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';
import { promisify } from 'node:util';

/**
 * Password hashing.
 *
 * Uses Node's built-in scrypt (RFC 7914) deliberately, rather than an Argon2
 * package. Every Argon2 binding for Node ships a native binary, and this
 * project's Docker image is cross-built: dependencies are installed on the
 * build host and the runtime image targets arm64. A native module would be
 * compiled for the wrong architecture, build cleanly, and fail on the install machine.
 * scrypt has no such problem and is more than adequate for a handful of users.
 *
 * Hashes are stored self-describing, so the work factor can be raised later
 * without invalidating existing credentials.
 *
 *   scrypt$N$r$p$<salt base64url>$<hash base64url>
 */

// promisify loses the overload that accepts tuning options, so the shape is
// restated here rather than casting at each call site.
const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
) => Promise<Buffer>;

/** Current parameters. Existing hashes keep whatever they were written with. */
const N = 65536; // CPU/memory cost
const R = 8; // block size
const P = 1; // parallelism
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;

// scrypt needs roughly 128 * N * r bytes; Node's default cap is well below that.
const MAX_MEMORY = 128 * N * R * 2;

export class PasswordFormatError extends Error {}

function encode(buffer: Buffer): string {
  return buffer.toString('base64url');
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const derived = await scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, {
    N,
    r: R,
    p: P,
    maxmem: MAX_MEMORY,
  });
  return `scrypt$${N}$${R}$${P}$${encode(salt)}$${encode(derived)}`;
}

/**
 * Verifies a password against a stored hash.
 *
 * Comparison is timing-safe. A malformed stored hash raises rather than
 * returning false, because silently treating corruption as "wrong password"
 * would hide a real problem behind a plausible-looking login failure.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    throw new PasswordFormatError('Stored password hash is not in the expected format');
  }

  const [, rawN, rawR, rawP, rawSalt, rawHash] = parts;
  const n = Number(rawN);
  const r = Number(rawR);
  const p = Number(rawP);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) {
    throw new PasswordFormatError('Stored password hash has non-numeric parameters');
  }

  const salt = Buffer.from(rawSalt!, 'base64url');
  const expected = Buffer.from(rawHash!, 'base64url');

  const derived = await scrypt(password.normalize('NFKC'), salt, expected.length, {
    N: n,
    r,
    p,
    maxmem: 128 * n * r * 2,
  });

  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/**
 * Burns roughly the same work as a real verification.
 *
 * Called when no user matches the submitted address, so that a missing account
 * and a wrong password take comparable time and the login form cannot be used
 * to enumerate who has an account.
 */
export async function fakeVerify(password: string): Promise<void> {
  await scrypt(password.normalize('NFKC'), randomBytes(SALT_LENGTH), KEY_LENGTH, {
    N,
    r: R,
    p: P,
    maxmem: MAX_MEMORY,
  });
}

/** Reports whether a stored hash was written with weaker parameters than current. */
export function needsRehash(stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return true;
  return Number(parts[1]) < N || Number(parts[2]) < R || Number(parts[3]) < P;
}

/**
 * Minimum password policy.
 *
 * Length is the requirement that actually matters. Composition rules mostly
 * push people towards predictable substitutions, so this checks length and
 * rejects the handful of obvious choices instead.
 */
const OBVIOUS = new Set([
  'password',
  'password1',
  'passw0rd',
  '12345678',
  '123456789',
  'qwertyui',
  'letmein!',
  'statcat',
  'statcat123',
]);

/** Letters and digits only, lower-cased: "North-Side 2026!" is "northside2026". */
function bare(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Checks a new password. `localWords` are names anyone near the business
 * knows, the business's own name and its shops' (lib/auth/password-words.ts):
 * a password that is one of them, give or take spaces, symbols and a number
 * on the end, is refused as too easy to guess.
 */
export function validatePasswordStrength(
  password: string,
  localWords: readonly string[] = [],
): string | null {
  if (password.length < 12) return 'Password must be at least 12 characters.';
  if (password.length > 256) return 'Password must be 256 characters or fewer.';
  if (OBVIOUS.has(password.toLowerCase().trim())) return 'That password is too easy to guess.';
  const stem = bare(password).replace(/\p{N}+$/u, '');
  if (localWords.some((word) => bare(word).length >= 4 && bare(word) === stem)) {
    return 'That password is the name of the business or a shop, which is too easy to guess.';
  }
  if (/^(.)\1+$/.test(password)) return 'Password cannot be a single repeated character.';
  return null;
}
