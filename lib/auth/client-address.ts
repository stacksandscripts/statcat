import { isIP } from 'node:net';

/**
 * Which address a request came from, read from X-Forwarded-For.
 *
 * Each proxy a request passes through appends the address it received the
 * request from to the right of the header. Whatever the client sent arrives
 * on the left, untouched. So only the entries added by proxies we run can be
 * believed, and they are the rightmost ones: with one proxy in front of the
 * app (Tailscale Serve), the last entry is the address that proxy saw, and
 * everything to its left is whatever the client chose to send.
 *
 * Reading the leftmost entry, as this used to, let anyone who could reach the
 * sign-in page choose the address their attempts were recorded and limited
 * under: a fresh one per attempt dodged every per-address limit, and a victim's
 * one put the victim's address in the audit trail.
 *
 * `trustedHops` is how many proxies in front of the app append to the header
 * (TRUSTED_PROXY_HOPS, default 1). Zero means none is trusted, and no address
 * is read at all. When the header holds fewer entries than that, the request
 * did not come through every proxy we expect, so no address is believed.
 *
 * Only a well-formed IP address is answered. Anything else in that position is
 * a misconfigured proxy, or a forged header reaching the app some other way,
 * and is not written to the audit trail as though it were an address.
 */
export function clientAddress(
  forwardedFor: string | null | undefined,
  trustedHops: number,
): string | undefined {
  if (!forwardedFor || trustedHops < 1) return undefined;
  const entries = forwardedFor
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (entries.length < trustedHops) return undefined;
  const candidate = normalise(entries[entries.length - trustedHops]!);
  return candidate && isIP(candidate) ? candidate : undefined;
}

/**
 * Strips the decorations a proxy may add: a port on an IPv4 address, brackets
 * and a port on an IPv6 one, and the IPv4-mapped IPv6 prefix Node reports for
 * IPv4 clients on a dual-stack socket. So one client is always one key.
 */
function normalise(entry: string): string | undefined {
  let value = entry.slice(0, 100);
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
  if (bracketed) value = bracketed[1]!;
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(value)) value = value.replace(/:\d+$/, '');
  value = value.toLowerCase();
  if (value.startsWith('::ffff:') && isIP(value.slice(7)) === 4) value = value.slice(7);
  return value;
}

/**
 * TRUSTED_PROXY_HOPS, read once per call. A value that is not a whole number
 * from 0 to 5 is a mistake in .env, and failing loudly beats quietly trusting
 * the wrong entry.
 */
export function trustedProxyHops(env: Record<string, string | undefined> = process.env): number {
  const raw = env.TRUSTED_PROXY_HOPS;
  if (raw === undefined || raw.trim() === '') return 1;
  if (!/^[0-5]$/.test(raw.trim())) {
    throw new Error('TRUSTED_PROXY_HOPS must be a whole number from 0 to 5.');
  }
  return Number(raw.trim());
}
