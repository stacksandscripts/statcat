import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { BridgeError, bridgeAddress, bridgeKey } from '@/bridge/bridge';
import { zip } from '@/bridge/zip';
import { isBridgeFile, readBridgeFile } from '@/lib/claude/bridge-files';
import { assistantArchives } from '../../scripts/build-bridge.ts';

/**
 * The AI access bridge's own checks, the .mcpb it is packed into, and the
 * dashboard's list of what it hands out. The bridge talking to the service is
 * in tests/integration/claude-service.test.ts. Every key here is invented.
 */

const KEY = `statcat_ck_${'A'.repeat(43)}`;

describe('bridgeAddress', () => {
  it('takes the address the AI access page shows', () => {
    expect(bridgeAddress(' https://shop.example.ts.net:8443/mcp ').href).toBe(
      'https://shop.example.ts.net:8443/mcp',
    );
  });

  it('refuses plain http, so the key never leaves unencrypted', () => {
    expect(() => bridgeAddress('http://shop.example.ts.net:8443/mcp')).toThrow(/https:\/\//);
    expect(bridgeAddress('http://127.0.0.1:9/mcp', true).protocol).toBe('http:');
  });

  it('refuses a missing address, a non-address and anything after the path', () => {
    expect(() => bridgeAddress(undefined)).toThrow(BridgeError);
    expect(() => bridgeAddress('  ')).toThrow(/STATCAT_URL/);
    expect(() => bridgeAddress('shop box')).toThrow(/not an address/);
    for (const extra of ['?k=1', '#x']) {
      expect(() => bridgeAddress(`https://shop.example.ts.net/mcp${extra}`)).toThrow(/plain/);
    }
    expect(() => bridgeAddress('https://user:pw@shop.example.ts.net/mcp')).toThrow(/plain/);
  });
});

describe('bridgeKey', () => {
  it('takes a key the AI access page made', () => {
    expect(bridgeKey(` ${KEY}\n`)).toBe(KEY);
  });

  it('refuses anything else, without repeating it', () => {
    for (const wrong of [undefined, '', 'statcat_ck_short', `sk-${'A'.repeat(43)}`]) {
      expect(() => bridgeKey(wrong)).toThrow(BridgeError);
    }
    try {
      bridgeKey('statcat_ck_not-this-one');
    } catch (error) {
      expect((error as Error).message).not.toContain('not-this-one');
    }
  });
});

/** Reads a stored zip back from its central directory, checking each entry's CRC. */
function unzip(archive: Buffer): Map<string, Buffer> {
  const end = archive.length - 22;
  expect(archive.readUInt32LE(end)).toBe(0x06054b50);
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < count; index += 1) {
    expect(archive.readUInt32LE(at)).toBe(0x02014b50);
    const crc = archive.readUInt32LE(at + 16);
    const size = archive.readUInt32LE(at + 24);
    const nameLength = archive.readUInt16LE(at + 28);
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const local = archive.readUInt32LE(at + 42);
    expect(archive.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const data = archive.subarray(start, start + size);
    expect(crc32(data)).toBe(crc);
    files.set(name, data);
    at += 46 + nameLength;
  }
  return files;
}

describe('zip', () => {
  it('writes an archive that reads back entry for entry', () => {
    const entries = [
      { name: 'manifest.json', data: Buffer.from('{"name":"statcat"}\n') },
      { name: 'server/statcat-bridge.mjs', data: Buffer.from('console.error("ünïcode");\n') },
    ];
    const files = unzip(zip(entries));
    expect([...files.keys()]).toEqual(['manifest.json', 'server/statcat-bridge.mjs']);
    expect(files.get('server/statcat-bridge.mjs')!.toString()).toContain('ünïcode');
  });

  it('gives the same bytes for the same input', () => {
    const entries = [{ name: 'a.txt', data: Buffer.from('a') }];
    expect(zip(entries).equals(zip(entries))).toBe(true);
  });
});

describe('the Claude Desktop manifest', () => {
  const manifest = JSON.parse(readFileSync('bridge/manifest.json', 'utf8'));
  const build = readFileSync('scripts/build-bridge.ts', 'utf8');
  const main = readFileSync('bridge/main.ts', 'utf8');

  it('starts the file the build packs, and passes it what it reads', () => {
    expect(manifest.server.entry_point).toBe('server/statcat-bridge.mjs');
    expect(build).toContain(`name: '${manifest.server.entry_point}'`);
    expect(manifest.server.mcp_config.args).toEqual([
      `\${__dirname}/${manifest.server.entry_point}`,
    ]);
    for (const name of Object.keys(manifest.server.mcp_config.env)) {
      expect(main).toContain(`process.env.${name}`);
    }
    expect(manifest.server.mcp_config.env).toEqual({
      STATCAT_URL: '${user_config.url}',
      STATCAT_AI_KEY: '${user_config.key}',
    });
  });

  it('keeps the key as a secret Claude Desktop stores in the keychain', () => {
    expect(manifest.user_config.key).toMatchObject({ sensitive: true, required: true });
    expect(manifest.user_config.url.sensitive).toBeUndefined();
  });
});

describe('the bridge downloads', () => {
  it('hands out the bridge, the plugin and the skill, and nothing else', () => {
    for (const file of [
      'statcat.mcpb',
      'statcat-bridge.mjs',
      'statcat-plugin.zip',
      'statcat-skill.zip',
    ]) {
      expect(isBridgeFile(file), file).toBe(true);
    }
    for (const other of ['../.env', 'package.json', 'constructor', '__proto__', '']) {
      expect(isBridgeFile(other)).toBe(false);
    }
  });

  it('reads a built file, and answers null when the build has none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'statcat-bridge-'));
    expect(await readBridgeFile('statcat.mcpb', dir)).toBeNull();
    writeFileSync(join(dir, 'statcat.mcpb'), 'PK');
    expect((await readBridgeFile('statcat.mcpb', dir))!.toString()).toBe('PK');
  });
});

describe('the assistant downloads', () => {
  const skill = readFileSync('assistant/skills/statcat/SKILL.md');
  const archives = assistantArchives('9.8.7');

  it('pack the Claude Code plugin in one folder, at this release’s version', () => {
    const files = unzip(archives.plugin);
    expect([...files.keys()].sort()).toEqual([
      'statcat/.claude-plugin/marketplace.json',
      'statcat/.claude-plugin/plugin.json',
      'statcat/.mcp.json',
      'statcat/README.md',
      'statcat/skills/statcat/SKILL.md',
    ]);
    const plugin = JSON.parse(files.get('statcat/.claude-plugin/plugin.json')!.toString());
    expect(plugin).toMatchObject({ name: 'statcat', version: '9.8.7' });
    expect(files.get('statcat/skills/statcat/SKILL.md')!.equals(skill)).toBe(true);
    expect(files.get('statcat/.mcp.json')!.equals(readFileSync('assistant/.mcp.json'))).toBe(true);
  });

  it('pack the skill alone, in the folder Claude Desktop and Codex expect', () => {
    const files = unzip(archives.skill);
    expect([...files.keys()]).toEqual(['statcat/SKILL.md']);
    expect(files.get('statcat/SKILL.md')!.equals(skill)).toBe(true);
  });

  it('give the same bytes for the same release', () => {
    const again = assistantArchives('9.8.7');
    expect(again.plugin.equals(archives.plugin)).toBe(true);
    expect(again.skill.equals(archives.skill)).toBe(true);
  });
});
