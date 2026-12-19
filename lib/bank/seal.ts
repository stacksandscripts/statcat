import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Sealing the SimpleFIN access URL before it reaches the database.
 *
 * The access URL carries the credentials that read the business's bank
 * accounts. It is encrypted with AES-256-GCM under BANK_LINK_KEY, which
 * ops/install writes into .env (64 hex characters, generated on the machine),
 * so a copy of the database or a backup alone never reveals it. Losing the
 * key loses nothing but the connection: the owner connects again with a new
 * setup token.
 *
 * Sealed form: "v1.<iv>.<tag>.<ciphertext>", each part base64url.
 */

const VERSION = 'v1';
// Binds a sealed value to its use, so it cannot be passed off as another.
const AAD = Buffer.from('statcat:bank-link:v1');

export class BankKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BankKeyError';
  }
}

/** The key from the environment, or null when bank balances are not set up. */
export function bankLinkKey(env: Record<string, string | undefined> = process.env): Buffer | null {
  const raw = env.BANK_LINK_KEY?.trim();
  if (!raw) return null;
  // Names only, never the value: it is a secret.
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new BankKeyError('BANK_LINK_KEY must be 64 hexadecimal characters (32 bytes).');
  }
  return Buffer.from(raw, 'hex');
}

export function seal(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, body]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
}

/** The plain value, or null when it was sealed with another key or was changed. */
export function unseal(sealed: string, key: Buffer): string | null {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) return null;
  const [, iv, tag, body] = parts.map((part) => Buffer.from(part, 'base64url'));
  if (iv!.length !== 12 || tag!.length !== 16) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv!);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag!);
    return Buffer.concat([decipher.update(body!), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
