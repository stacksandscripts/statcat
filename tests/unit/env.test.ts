import { describe, expect, it } from 'vitest';
import { parseServerEnv } from '@/lib/env';

const DATABASE_URL = 'postgres://statcat_app:pw@127.0.0.1:5432/statcat';

describe('parseServerEnv', () => {
  it('applies the documented defaults', () => {
    const env = parseServerEnv({ DATABASE_URL });

    expect(env.APP_TIMEZONE).toBe('America/New_York');
    expect(env.PORT).toBe(3000);
    expect(env.NODE_ENV).toBe('development');
  });

  it('fails loudly when the database URL is missing', () => {
    expect(() => parseServerEnv({})).toThrow(/DATABASE_URL/);
  });

  it('coerces PORT to a number', () => {
    expect(parseServerEnv({ DATABASE_URL, PORT: '8080' }).PORT).toBe(8080);
  });

  it('rejects a non-numeric PORT', () => {
    expect(() => parseServerEnv({ DATABASE_URL, PORT: 'http' })).toThrow(/PORT/);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => parseServerEnv({ DATABASE_URL, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });
});
