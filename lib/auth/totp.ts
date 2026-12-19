import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Time-based one-time codes (RFC 6238), as every authenticator app makes them:
 * HMAC-SHA1, six digits, a new code every 30 seconds.
 *
 * Written against node:crypto rather than a package, for the same reason the
 * password hashing is: it is thirty lines, and every line can be read.
 */

const STEP_SECONDS = 30;
const DIGITS = 6;
/** A code from the step before or after is accepted too, for a clock that drifts. */
const DRIFT_STEPS = 1;
const SECRET_BYTES = 20;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('Not a base32 secret.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new secret, base32 as authenticator apps take it. 160 bits, as RFC 4226 advises. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(SECRET_BYTES));
}

/** The 30-second step a moment falls in. */
export function stepAt(now: Date): number {
  return Math.floor(now.getTime() / 1000 / STEP_SECONDS);
}

/** The code for one step. */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * The step a typed code belongs to, or null.
 *
 * A step at or before `lastUsedStep` is refused, so a code that has been used
 * once (and anything older) cannot be used again: someone who watched it being
 * typed gets nothing from it.
 */
export function verifyTotp(
  secret: string,
  typed: string,
  now: Date,
  lastUsedStep: number | null,
): number | null {
  const code = typed.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return null;
  const current = stepAt(now);
  for (let step = current - DRIFT_STEPS; step <= current + DRIFT_STEPS; step += 1) {
    if (lastUsedStep !== null && step <= lastUsedStep) continue;
    const expected = Buffer.from(totpCode(secret, step));
    if (timingSafeEqual(expected, Buffer.from(code))) return step;
  }
  return null;
}

/**
 * The link an authenticator app reads from the QR code. The issuer is the
 * business's own name, so the entry in the app says whose dashboard it is.
 */
export function otpauthUri(issuer: string, account: string, secret: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** How many recovery codes an account is given at a time. */
export const RECOVERY_CODE_COUNT = 10;

/**
 * Recovery codes: ten random 50-bit codes, shown once, stored as hashes.
 * Grouped for reading aloud or copying by hand: `abcde-fghij`.
 */
export function generateRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const raw = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}

/** What a recovery code is stored and looked up as. Case and dashes are ignored. */
export function hashRecoveryCode(code: string): string {
  const normal = code.replace(/[\s-]/g, '').toLowerCase();
  return createHash('sha256').update(`statcat-recovery:${normal}`).digest('base64url');
}

/** Whether a typed answer looks like a recovery code rather than a six-digit one. */
export function looksLikeRecoveryCode(typed: string): boolean {
  return /^[a-z2-7]{5}-?[a-z2-7]{5}$/i.test(typed.trim());
}
