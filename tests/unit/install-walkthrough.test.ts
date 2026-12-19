import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * docs/RUNBOOK.md walks an installer through a client install from choosing
 * the hardware to handing over. The figures and platform rules it gives come
 * from the code: which architectures a release is built for, when the backup
 * runs, how long backups are kept, how much write-ahead log is held. These
 * keep the walkthrough in step with them, so a change to one fails here until
 * the other says the same.
 */

const runbook = readFileSync('docs/RUNBOOK.md', 'utf8');
const releaseImages = readFileSync('.github/workflows/release-images.yml', 'utf8');
const backupTimer = readFileSync('ops/systemd/statcat-backup.timer', 'utf8');
const pgbackrest = readFileSync('ops/pgbackrest/pgbackrest.conf', 'utf8');
const compose = readFileSync('compose.prod.yaml', 'utf8');
const install = readFileSync('ops/install', 'utf8');

function section(heading: string): string {
  const start = runbook.indexOf(`\n${heading}\n`);
  if (start === -1) return '';
  const level = heading.split(' ')[0]!;
  const rest = runbook.slice(start + heading.length + 2);
  const next = rest.search(new RegExp(`\\n#{1,${level.length}} `));
  return next === -1 ? rest : rest.slice(0, next);
}

describe('docs/RUNBOOK.md, a client install start to finish', () => {
  it('orders the walkthrough before the steps it points to', () => {
    const order = [
      '## A client install, start to finish',
      '## Choose the machine',
      '## Prepare the machine',
      '## Before the first install',
      '## New install',
    ].map((heading) => runbook.indexOf(`\n${heading}\n`));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('has a part for each kind of hardware it lists', () => {
    for (const part of ['### Raspberry Pi', '### NVIDIA Jetson', '### Mac mini']) {
      expect(section(part).length).toBeGreaterThan(200);
    }
  });

  it('ends the install with a hand-over step', () => {
    const handOver = section('### 8. Hand over');
    expect(handOver).toMatch(/key expiry/i);
    expect(handOver).toMatch(/\.env/);
    expect(handOver).toMatch(/passphrase/);
  });
});

describe('docs/RUNBOOK.md, what the machine needs', () => {
  const needs = section('### What every install needs');

  it('names exactly the architectures a release is built for', () => {
    const platforms = /PLATFORMS: (\S+)/.exec(releaseImages)?.[1];
    expect(platforms).toBe('linux/amd64,linux/arm64');
    expect(needs).toMatch(/\*\*amd64 and arm64 only\*\*/);
    expect(needs).toMatch(/32-bit/);
  });

  it('asks for Linux with systemd, which the install and backups rely on', () => {
    expect(readFileSync('ops/update-check', 'utf8')).toMatch(/exec runuser -u "\$owner"/);
    expect(readFileSync('ops/systemd/mnt-statcat.mount', 'utf8')).toMatch(
      /\/dev\/disk\/by-label\//,
    );
    expect(needs).toMatch(/Linux with systemd/);
    expect(section('### Mac mini')).toMatch(/Ubuntu Server 24\.04/);
  });

  it('checks for every tool ops/install refuses to run without', () => {
    const tools = /for tool in ([a-z ]+); do/.exec(install)?.[1]?.split(' ') ?? [];
    expect(tools).toEqual(['docker', 'openssl', 'curl']);
    const check = section('### Common steps (Ubuntu Server or Debian)');
    for (const tool of tools) expect(check).toContain(tool);
    expect(check).toContain('docker compose version');
  });
});

describe('docs/RUNBOOK.md, space requirements', () => {
  const space = section('### Space requirements');

  it('keeps Backblaze for as long as pgBackRest is told to', () => {
    expect(pgbackrest).toMatch(/^repo1-retention-full=520$/m);
    expect(pgbackrest).toMatch(/^repo1-retention-full-type=count$/m);
    // 520 weekly full backups is ten years.
    expect(space).toContain('`repo1-retention-full=520`');
    expect(space).toMatch(/10 years/);
  });

  it('counts the write-ahead log the database keeps', () => {
    expect(compose).toMatch(/wal_keep_size=256MB/);
    expect(space).toMatch(/256 MB/);
  });

  it('says when the weekly backup runs, in the machine’s own time', () => {
    expect(backupTimer).toMatch(/^OnCalendar=Mon \*-\*-\* 00:00:00$/m);
    expect(section('### Common steps (Ubuntu Server or Debian)')).toMatch(
      /Monday 12:00am\s+in the machine's own timezone/,
    );
  });

  it('gives the disk, Backblaze and drive figures', () => {
    for (const row of ['Database', 'Release images', 'Backblaze B2', 'Backup drive']) {
      expect(space).toContain(`| ${row}`);
    }
    expect(space).toMatch(/2 to 3 busy shops/);
  });
});
