import { createMcpHandler, type McpHttpHandler } from '@modelcontextprotocol/server';
import { recordActivity } from '@/lib/activity';
import { authenticateClaude, claudeRequestMeta, type ClaudeContext } from '@/lib/claude/context';
import { CallLimiter } from '@/lib/claude/limit';
import { surfaceOf } from '@/lib/claude/surface';
import { buildClaudeServer } from '@/lib/claude/tools';

export const dynamic = 'force-dynamic';

/**
 * Claude's MCP service: Claude Code, or Claude Desktop through Statcat's
 * extension, on a computer in the business's tailnet, reads the books with
 * a key the owner made (lib/claude/keys.ts).
 *
 * Only the Claude service answers here (STATCAT_SURFACE=claude, its own
 * port, its own Tailscale Serve port and ACL); the dashboard answers 404, as
 * proxy.ts also makes sure. Stateless: each POST is one exchange with a
 * server built for that request's key, so no session outlives a call and a
 * revoked key stops at its next one.
 */

const limiter = new CallLimiter();
let handler: McpHttpHandler | null = null;

function mcp(): McpHttpHandler {
  handler ??= createMcpHandler(
    ({ authInfo }) => buildClaudeServer(authInfo!.extra!.statcat as ClaudeContext),
    {
      responseMode: 'json',
      // Requests carry no more than a question; a bigger body is not ours.
      maxRequestBodySize: 64 * 1024,
      onerror: (error) => console.error('Claude service:', error.message),
    },
  );
  return handler;
}

function refuse(status: number, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error: message }, { status, headers });
}

export async function POST(request: Request): Promise<Response> {
  if (surfaceOf() !== 'claude') return new Response(null, { status: 404 });

  const ctx = await authenticateClaude(request);
  if (!ctx) {
    return refuse(
      401,
      'This needs an AI access key from Statcat that has not expired or been revoked.',
      {
        'WWW-Authenticate': 'Bearer realm="statcat"',
      },
    );
  }
  if (!limiter.take(ctx.grant.keyId)) {
    await recordActivity(
      ctx.principal,
      'claude_call',
      { key_id: ctx.grant.keyId, tool: null, outcome: 'limited' },
      claudeRequestMeta(request),
    );
    return refuse(429, 'Too many calls with this key. Wait a minute.', { 'Retry-After': '60' });
  }

  return mcp().fetch(request, {
    authInfo: {
      token: 'withheld',
      clientId: `claude-key-${ctx.grant.keyId}`,
      scopes: [...ctx.grant.scopes],
      extra: { statcat: ctx },
    },
  });
}

/** No streams and no sessions: everything is a POST. */
function notAllowed(): Response {
  if (surfaceOf() !== 'claude') return new Response(null, { status: 404 });
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}

export const GET = notAllowed;
export const DELETE = notAllowed;
