import { describe, expect, it } from 'vitest';
import { clientAddress, trustedProxyHops } from '@/lib/auth/client-address';

/**
 * The address sign-in limits and the audit trail are keyed on.
 *
 * Whatever a client writes into X-Forwarded-For arrives on the left; each proxy
 * appends on the right. These pin that only the proxies' own entries are read,
 * so a client cannot pick the address its attempts are counted under.
 */

describe('clientAddress', () => {
  it('reads the entry the one trusted proxy appended, not what the client sent', () => {
    expect(clientAddress('203.0.113.9, 100.64.0.7', 1)).toBe('100.64.0.7');
    expect(clientAddress('100.64.0.7', 1)).toBe('100.64.0.7');
  });

  it('a forged leftmost entry changes nothing', () => {
    const honest = clientAddress('100.64.0.7', 1);
    for (const forged of ['1.1.1.1', '10.0.0.1, 10.0.0.2', '::1']) {
      expect(clientAddress(`${forged}, 100.64.0.7`, 1)).toBe(honest);
    }
  });

  it('counts back past each trusted proxy', () => {
    expect(clientAddress('203.0.113.9, 198.51.100.4, 10.0.0.2', 2)).toBe('198.51.100.4');
  });

  it('believes nothing when fewer proxies appended than are configured', () => {
    expect(clientAddress('198.51.100.4', 2)).toBeUndefined();
  });

  it('reads nothing when no proxy is trusted, or there is no header', () => {
    expect(clientAddress('100.64.0.7', 0)).toBeUndefined();
    expect(clientAddress(null, 1)).toBeUndefined();
    expect(clientAddress('', 1)).toBeUndefined();
  });

  it('refuses anything that is not an IP address', () => {
    expect(clientAddress('1.2.3.4, not-an-address', 1)).toBeUndefined();
    expect(clientAddress('x'.repeat(300), 1)).toBeUndefined();
    expect(clientAddress("1.2.3.4' OR 1=1", 1)).toBeUndefined();
  });

  it('gives one client one key, whatever decoration the proxy adds', () => {
    expect(clientAddress('100.64.0.7:51234', 1)).toBe('100.64.0.7');
    expect(clientAddress('::ffff:100.64.0.7', 1)).toBe('100.64.0.7');
    expect(clientAddress('[FD7A:115C:A1E0::1]:443', 1)).toBe('fd7a:115c:a1e0::1');
  });
});

describe('trustedProxyHops', () => {
  it('defaults to the one proxy an install runs, Tailscale Serve', () => {
    expect(trustedProxyHops({})).toBe(1);
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: '' })).toBe(1);
  });

  it('takes a whole number from 0 to 5 and refuses anything else', () => {
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: '0' })).toBe(0);
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: ' 2 ' })).toBe(2);
    for (const bad of ['-1', '6', '1.5', 'one']) {
      expect(() => trustedProxyHops({ TRUSTED_PROXY_HOPS: bad })).toThrow(/TRUSTED_PROXY_HOPS/);
    }
  });
});
