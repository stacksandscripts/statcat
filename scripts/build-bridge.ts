/**
 * Builds the AI access bridge, and the assistant downloads, into .bridge/:
 *
 *   statcat-bridge.mjs  one file, for any app that starts a local MCP server
 *   statcat.mcpb        the same file with its manifest, for Claude Desktop
 *   statcat-plugin.zip  the Claude Code plugin in assistant/, which connects
 *                       and adds the skill, at this release's version
 *   statcat-skill.zip   the skill alone, for Claude Desktop and Codex
 *
 * Run by the image build (Dockerfile) so the dashboard can offer both on the
 * AI access page, and by `npm run build:bridge` locally. The .mcpb is a zip;
 * it is written here (stored, not compressed) rather than by another tool, so
 * the build needs nothing beyond esbuild.
 */
import { build } from 'esbuild';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { zip } from '../bridge/zip.ts';

const OUT = process.env.STATCAT_BRIDGE_OUT ?? '.bridge';

/** The version the bundle reports: the release's, or the package's in development. */
function version(): string {
  const release = process.env.STATCAT_VERSION?.replace(/^v/, '');
  if (release && /^\d+\.\d+\.\d+$/.test(release)) return release;
  return (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
}

/** Where the plugin and the skill live (assistant/README.md). */
const ASSISTANT = 'assistant';
const PLUGIN_MANIFEST = '.claude-plugin/plugin.json';
const SKILL = 'skills/statcat/SKILL.md';

function filesUnder(dir: string): string[] {
  return readdirSync(dir)
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? filesUnder(path) : [path];
    })
    .sort();
}

/**
 * The Claude Code plugin and the skill, each in a folder named statcat as
 * the apps expect: the plugin with its manifest at this release's version,
 * the skill as it is. Same bytes for the same release.
 */
export function assistantArchives(release: string): { plugin: Buffer; skill: Buffer } {
  const entries = filesUnder(ASSISTANT).map((path) => {
    const name = relative(ASSISTANT, path).split('\\').join('/');
    let data = readFileSync(path);
    if (name === PLUGIN_MANIFEST) {
      const manifest = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
      manifest.version = release;
      data = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    }
    return { name: `statcat/${name}`, data };
  });
  return {
    plugin: zip(entries),
    skill: zip([{ name: 'statcat/SKILL.md', data: readFileSync(join(ASSISTANT, SKILL)) }]),
  };
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const script = join(OUT, 'statcat-bridge.mjs');
  await build({
    entryPoints: ['bridge/main.ts'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    outfile: script,
    legalComments: 'none',
    // Some dependencies still call require(); give the ESM file one.
    banner: {
      js: "import { createRequire as __statcatRequire } from 'node:module'; const require = __statcatRequire(import.meta.url);",
    },
    logLevel: 'warning',
  });
  const manifest = JSON.parse(readFileSync('bridge/manifest.json', 'utf8')) as Record<
    string,
    unknown
  >;
  manifest.version = version();
  writeFileSync(
    join(OUT, 'statcat.mcpb'),
    zip([
      { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) },
      { name: 'server/statcat-bridge.mjs', data: readFileSync(script) },
    ]),
  );
  const archives = assistantArchives(manifest.version as string);
  writeFileSync(join(OUT, 'statcat-plugin.zip'), archives.plugin);
  writeFileSync(join(OUT, 'statcat-skill.zip'), archives.skill);
  console.log(`Bridge, plugin and skill ${manifest.version as string} written to ${OUT}/`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
