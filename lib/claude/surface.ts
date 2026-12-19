/**
 * Which face of the app this process serves.
 *
 * The same image runs twice on an install where the owner has switched Claude
 * access on: once as the dashboard (port 3000, Tailscale Serve on 443) and
 * once as the Claude service (port 3001, Tailscale Serve on 8443), started
 * with STATCAT_SURFACE=claude. Each answers only for its own face, so the
 * tailnet ACL can let staff devices reach the dashboard and only the chosen
 * computers reach Claude's port, and neither port serves the other's pages.
 *
 * No imports, so the proxy and the tests can load it as is.
 */

export type Surface = 'app' | 'claude';

/** The path Claude's MCP service answers on. */
export const CLAUDE_PATH = '/mcp';

/** The Claude service's port inside the container, published to 127.0.0.1 only. */
export const CLAUDE_PORT = 3001;

export function surfaceOf(env: Record<string, string | undefined> = process.env): Surface {
  return env.STATCAT_SURFACE === 'claude' ? 'claude' : 'app';
}

/**
 * Whether this face serves a path. The Claude service answers its MCP path
 * and the liveness probe, and nothing else: no page, no sign-in, no export.
 * The dashboard answers everything except the MCP path.
 */
export function servesPath(surface: Surface, pathname: string): boolean {
  const isClaude = pathname === CLAUDE_PATH || pathname.startsWith(`${CLAUDE_PATH}/`);
  if (surface === 'claude') return isClaude || pathname === '/api/health';
  return !isClaude;
}

/** The tailnet port Tailscale Serve gives the Claude service (docs/RUNBOOK.md). */
export const CLAUDE_SERVE_PORT = 8443;

/**
 * The address Claude Code is given: the dashboard's own tailnet name on the
 * Claude port. Read from APP_BASE_URL, the dashboard's https address; null
 * when it is not set or is not an https address, and the page says to ask
 * whoever installed Statcat.
 */
export function claudeAddress(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const base = env.APP_BASE_URL?.trim();
  if (!base) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname === '') return null;
  return `https://${url.hostname}:${CLAUDE_SERVE_PORT}${CLAUDE_PATH}`;
}
