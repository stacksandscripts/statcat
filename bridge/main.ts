import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { BridgeError, bridgeAddress, bridgeKey, createBridge } from './bridge';

/**
 * Started by the app on the owner's computer:
 *
 *   STATCAT_URL=https://<machine>.<tailnet>.ts.net:8443/mcp \
 *   STATCAT_AI_KEY=statcat_ck_... node statcat-bridge.mjs
 *
 * stdout carries MCP; anything for a person goes to stderr.
 */
async function main(): Promise<void> {
  const url = bridgeAddress(process.env.STATCAT_URL);
  const key = bridgeKey(process.env.STATCAT_AI_KEY);
  const { server } = await createBridge({ url, key });
  serveStdio(() => server);
}

main().catch((error: unknown) => {
  console.error(error instanceof BridgeError ? error.message : error);
  process.exit(1);
});
