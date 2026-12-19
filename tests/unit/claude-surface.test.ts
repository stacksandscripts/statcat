import { describe, expect, it } from 'vitest';
import { CallLimiter } from '@/lib/claude/limit';
import { CLAUDE_PATH, claudeAddress, servesPath, surfaceOf } from '@/lib/claude/surface';

describe('the two faces of the app', () => {
  it('is the dashboard unless started as the Claude service', () => {
    expect(surfaceOf({})).toBe('app');
    expect(surfaceOf({ STATCAT_SURFACE: 'app' })).toBe('app');
    expect(surfaceOf({ STATCAT_SURFACE: 'Claude' })).toBe('app');
    expect(surfaceOf({ STATCAT_SURFACE: 'claude' })).toBe('claude');
  });

  it('keeps the Claude service to its MCP path and the liveness probe', () => {
    expect(servesPath('claude', CLAUDE_PATH)).toBe(true);
    expect(servesPath('claude', '/api/health')).toBe(true);
    for (const path of ['/', '/login', '/reports', '/api/reports/export', '/settings', '/mcpx']) {
      expect(servesPath('claude', path)).toBe(false);
    }
  });

  it('keeps the dashboard off the MCP path', () => {
    expect(servesPath('app', CLAUDE_PATH)).toBe(false);
    expect(servesPath('app', `${CLAUDE_PATH}/anything`)).toBe(false);
    expect(servesPath('app', '/')).toBe(true);
    expect(servesPath('app', '/mcpx')).toBe(true);
  });
});

describe('the call limit', () => {
  it('lets a key make so many calls a minute, each key on its own', () => {
    const limiter = new CallLimiter(3, 60_000);
    const start = 1_000_000;
    expect([1, 2, 3].map((n) => limiter.take(7, start + n))).toEqual([true, true, true]);
    expect(limiter.take(7, start + 10)).toBe(false);
    expect(limiter.take(8, start + 10)).toBe(true);
    expect(limiter.take(7, start + 60_002)).toBe(true);
  });
});

describe('the address Claude Code is given', () => {
  it('is the dashboard’s tailnet name on the Claude port', () => {
    expect(claudeAddress({ APP_BASE_URL: 'https://shop-box.example.ts.net' })).toBe(
      'https://shop-box.example.ts.net:8443/mcp',
    );
    expect(claudeAddress({ APP_BASE_URL: 'https://shop-box.example.ts.net/ ' })).toBe(
      'https://shop-box.example.ts.net:8443/mcp',
    );
  });

  it('is unknown without an https dashboard address', () => {
    expect(claudeAddress({})).toBeNull();
    expect(claudeAddress({ APP_BASE_URL: '' })).toBeNull();
    expect(claudeAddress({ APP_BASE_URL: 'http://shop-box.example.ts.net' })).toBeNull();
    expect(claudeAddress({ APP_BASE_URL: 'not an address' })).toBeNull();
  });
});
