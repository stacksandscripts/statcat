import { Client, SdkHttpError, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { fromJsonSchema, McpServer, type JsonSchemaType } from '@modelcontextprotocol/server';

/**
 * The AI access bridge: a local MCP server for apps that only start a
 * program (Claude Desktop, and any other app that speaks MCP over stdio),
 * passing every call on to Statcat's AI access service over the tailnet.
 *
 * It keeps nothing and adds nothing: it lists the service's tools as the
 * service gives them, sends each call on with the key, and hands back the
 * answer. What a key may read is decided by the service, never here.
 *
 * No imports from the app, so it bundles to one file (scripts/build-bridge.ts)
 * that runs on the owner's own computer with nothing installed but Node.
 */

export const BRIDGE_VERSION = '1.0.0';

export class BridgeError extends Error {}

const KEY_PATTERN = /^statcat_ck_[A-Za-z0-9_-]{43}$/;

/**
 * The service's address, checked: https only, on the tailnet's Claude port by
 * convention, and nothing after the path. `allowHttp` is for the tests alone.
 */
export function bridgeAddress(raw: string | undefined, allowHttp = false): URL {
  const text = raw?.trim();
  if (!text) {
    throw new BridgeError(
      'Set STATCAT_URL to the address the AI access page shows, such as https://shop.example.ts.net:8443/mcp.',
    );
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new BridgeError(`STATCAT_URL is not an address: ${text}`);
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new BridgeError(
      'STATCAT_URL must start with https://. The key never goes over plain http.',
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new BridgeError('STATCAT_URL must be the plain address, with nothing after the path.');
  }
  return url;
}

export function bridgeKey(raw: string | undefined): string {
  const key = raw?.trim() ?? '';
  if (!KEY_PATTERN.test(key)) {
    throw new BridgeError(
      'Set STATCAT_AI_KEY to the key the owner made on the AI access page. It starts statcat_ck_.',
    );
  }
  return key;
}

export interface BridgeOptions {
  readonly url: URL;
  readonly key: string;
  /** For the tests: how requests reach the service. */
  readonly fetch?: typeof fetch;
}

/** Connects to the service and builds the local server that stands in for it. */
export async function createBridge(options: BridgeOptions): Promise<{
  server: McpServer;
  remote: Client;
}> {
  const remote = new Client({ name: 'statcat-bridge', version: BRIDGE_VERSION });
  const transport = new StreamableHTTPClientTransport(options.url, {
    requestInit: { headers: { Authorization: `Bearer ${options.key}` } },
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  try {
    await remote.connect(transport);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new BridgeError(
      SdkHttpError.isInstance(error) && error.status === 401
        ? 'Statcat refused the key. It may be revoked or expired: ask the owner for a new one.'
        : `Statcat's AI access service did not answer at ${options.url.href}: ${reason}`,
    );
  }
  const { tools } = await remote.listTools();

  const server = new McpServer(
    { name: 'statcat', version: BRIDGE_VERSION },
    {
      instructions:
        remote.getInstructions() ??
        'Statcat holds one business’s books. These tools only read; nothing here changes the books.',
    },
  );
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        ...(tool.title ? { title: tool.title } : {}),
        ...(tool.description ? { description: tool.description } : {}),
        inputSchema: fromJsonSchema(tool.inputSchema as JsonSchemaType),
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      },
      async (args: unknown) => {
        try {
          const result = await remote.callTool({
            name: tool.name,
            arguments: (args ?? {}) as Record<string, unknown>,
          });
          return {
            content: (result.content ?? []) as never,
            ...(result.isError ? { isError: true as const } : {}),
          };
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return {
            content: [{ type: 'text' as const, text: `Statcat did not answer: ${reason}` }],
            isError: true as const,
          };
        }
      },
    );
  }
  return { server, remote };
}
