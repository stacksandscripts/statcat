import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The AI access downloads, as the dashboard offers them on the AI access
 * page: the Claude Desktop extension and the plain script for any app that
 * starts a local MCP server, the Claude Code plugin, and the skill alone for
 * Claude Desktop and Codex. `npm run build` writes them to .bridge/
 * (scripts/build-bridge.ts) and the image carries them beside server.js.
 *
 * None holds a secret: the address and key are entered on the owner's
 * computer. They are still the owner's to hand out, so the route is too.
 */
export const BRIDGE_FILES = {
  'statcat.mcpb': 'application/zip',
  'statcat-bridge.mjs': 'text/javascript; charset=utf-8',
  'statcat-plugin.zip': 'application/zip',
  'statcat-skill.zip': 'application/zip',
} as const;

export type BridgeFile = keyof typeof BRIDGE_FILES;

export function isBridgeFile(name: string): name is BridgeFile {
  return Object.hasOwn(BRIDGE_FILES, name);
}

/** The file's bytes, or null when this build has no bridge (a dev server, say). */
export async function readBridgeFile(
  name: BridgeFile,
  dir: string = join(/*turbopackIgnore: true*/ process.cwd(), '.bridge'),
): Promise<Buffer | null> {
  try {
    // Not traced into the build: the image and scripts/start-standalone.mjs
    // put .bridge/ beside server.js themselves.
    return await readFile(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ dir, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
