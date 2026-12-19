import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

interface Service {
  profiles?: string[];
  ports?: string[];
  environment?: Record<string, string | number>;
  networks?: string[];
  read_only?: boolean;
  security_opt?: string[];
}

const prod = parse(readFileSync('compose.prod.yaml', 'utf8')) as {
  services: Record<string, Service>;
};
const mcp = prod.services.mcp!;

describe('the Claude service in production', () => {
  it('starts only when the owner switches on the claude profile', () => {
    expect(mcp.profiles).toEqual(['claude']);
    expect(prod.services.app!.profiles).toBeUndefined();
  });

  it('is the app started as the Claude service, on its own loopback port', () => {
    expect(mcp.environment!.STATCAT_SURFACE).toBe('claude');
    expect(mcp.environment!.PORT).toBe(3001);
    expect(mcp.ports).toEqual(['127.0.0.1:3001:3001']);
    expect(prod.services.app!.environment!.STATCAT_SURFACE).toBeUndefined();
  });

  it('reads as the least-privilege app role and holds no other secret', () => {
    expect(String(mcp.environment!.DATABASE_URL)).toMatch(/^postgres:\/\/statcat_app:/);
    const keys = Object.keys(mcp.environment!);
    for (const secret of [
      'BANK_LINK_KEY',
      'SMTP_PASSWORD',
      'MIGRATION_DATABASE_URL',
      'POSTGRES_PASSWORD',
    ]) {
      expect(keys).not.toContain(secret);
    }
  });

  it('knows the dashboard’s address, so a draft’s link opens in Statcat', () => {
    // lib/claude/tools.ts builds the link from APP_BASE_URL; without it the
    // assistant hands back a bare /drafts/<n> that opens nowhere.
    expect(mcp.environment!.APP_BASE_URL).toBe(prod.services.app!.environment!.APP_BASE_URL);
    expect(String(mcp.environment!.APP_BASE_URL)).toContain('APP_BASE_URL');
  });

  it('is locked down like the app', () => {
    expect(mcp.read_only).toBe(true);
    expect(mcp.security_opt).toContain('no-new-privileges:true');
    expect(mcp.networks).toEqual(['frontend', 'backend']);
  });
});
