import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  formatBytes,
  formatRoom,
  growthOf,
  monthsOfRoom,
  type Sample,
} from '../../lib/reporting/storage.ts';

/**
 * The storage figures on the Backups page, with no database involved. Sizes
 * are invented.
 */

const MIB = 1024 ** 2;
const at = (daysAgo: number, usedBytes: number): Sample => ({
  takenAt: new Date(Date.UTC(2026, 11, 18) - daysAgo * 86_400_000),
  usedBytes,
});

describe('growthOf', () => {
  it('needs at least a week of measurements', () => {
    // A day or two of entries says little about a month.
    expect(growthOf([])).toBeNull();
    expect(growthOf([at(0, 10 * MIB)])).toBeNull();
    expect(growthOf([at(6, 10 * MIB), at(0, 20 * MIB)])).toBeNull();
  });

  it('is the monthly rate over the last thirty days', () => {
    const growth = growthOf([at(60, 0), at(30, 100 * MIB), at(10, 110 * MIB), at(0, 130 * MIB)]);
    expect(growth!.spanDays).toBe(30);
    // 30 MiB in 30 days, scaled to an average month of 30.44 days.
    expect(growth!.perMonthBytes / MIB).toBeCloseTo(30.44, 1);
  });

  it('uses what history there is when it is shorter than a month', () => {
    const growth = growthOf([at(10, 100 * MIB), at(0, 110 * MIB)]);
    expect(growth!.spanDays).toBe(10);
  });

  it('reports a shrinking database as no growth, not negative room', () => {
    // After a restore onto a new volume, say.
    expect(growthOf([at(30, 200 * MIB), at(0, 100 * MIB)])!.perMonthBytes).toBe(0);
  });

  it('does not depend on the order the samples arrive in', () => {
    const samples = [at(0, 130 * MIB), at(30, 100 * MIB), at(15, 110 * MIB)];
    expect(growthOf(samples)).toEqual(growthOf([...samples].reverse()));
  });
});

describe('monthsOfRoom', () => {
  it('is free space over the monthly growth', () => {
    expect(monthsOfRoom(600 * MIB, 100 * MIB)).toBe(6);
  });

  it('has no answer when nothing is growing', () => {
    expect(monthsOfRoom(600 * MIB, 0)).toBeNull();
  });
});

describe('formatRoom', () => {
  it.each([
    [0.5, 'Under a month'],
    [1, 'About 1 month'],
    [8.9, 'About 8 months'],
    [30, 'About 2 years'],
    [119, 'About 9 years'],
    [500, 'More than 10 years'],
  ])('%s months reads as "%s"', (months, words) => {
    expect(formatRoom(months)).toBe(words);
  });
});

describe('formatBytes', () => {
  it('reads in the units people use', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(3.25 * 1024 ** 3)).toBe('3.3 GB');
  });
});

describe('the storage check', () => {
  const script = readFileSync('ops/backup/storage.sh', 'utf8');

  it('measures the disk Docker keeps the database on', () => {
    expect(script).toMatch(/docker info --format '\{\{\.DockerRootDir\}\}'/);
  });

  it('judges "nearly full" by the rule the page uses', () => {
    // One definition, in the database, so the email and the page cannot
    // disagree about whether there is room.
    expect(script).toMatch(/storage_low\(/);
    expect(readFileSync('lib/reporting/storage.ts', 'utf8')).toMatch(/storage_low\(/);
    expect(readFileSync('ops/backup/snapshot.sh', 'utf8')).toMatch(/storage_low\(/);
  });

  it('runs daily from its own timer', () => {
    expect(readFileSync('ops/systemd/statcat-storage.timer', 'utf8')).toMatch(
      /^OnCalendar=\*-\*-\* \d\d:\d\d:\d\d$/m,
    );
    expect(readFileSync('ops/systemd/statcat-storage.service', 'utf8')).toMatch(
      /^ExecStart=\/opt\/statcat\/ops\/backup\/storage\.sh$/m,
    );
  });

  it('is enabled wherever the other timers are', () => {
    // A timer the install steps never enable never runs, and nothing says so.
    for (const doc of ['docs/RUNBOOK.md', 'ops/BACKUP.md']) {
      for (const line of readFileSync(doc, 'utf8').split('\n')) {
        if (/systemctl enable --now statcat-backup\.timer/.test(line)) {
          expect(line, doc).toMatch(/statcat-storage\.timer/);
        }
      }
    }
  });
});
