import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { signInShop } from './shop-choice';
import { OWNER_EMAIL } from './seed-users';

/**
 * The Storage panel on the Backups page (migration 0040): how much space the
 * database, this machine's disk, Backblaze and the backup drive take, and a
 * warning when the disk is nearly full. The ops scripts are not run here; their
 * rows are written straight into the test database. Every size is invented.
 *
 * Serial, because storage_samples is the whole install's, not a shop's.
 */

test.describe.configure({ mode: 'serial' });

const GIB = 1024 ** 3;
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

let db: Pool;

test.beforeAll(() => {
  db = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
    max: 2,
  });
});

test.afterAll(async () => {
  await db.query('DELETE FROM storage_samples');
  await db.end();
});

async function measured(
  rows: { place: string; used: number; total?: number; free?: number; daysAgo: number }[],
) {
  await db.query('DELETE FROM storage_samples');
  for (const row of rows) {
    await db.query(
      `INSERT INTO storage_samples (place, used_bytes, total_bytes, free_bytes, taken_at)
       VALUES ($1, $2, $3, $4, now() - make_interval(secs => $5 * 86400))`,
      [row.place, row.used, row.total ?? null, row.free ?? null, row.daysAgo],
    );
  }
}

async function openBackups(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.goto('/backups');
}

test('says what has not been measured yet, and the database size it can read itself', async ({
  page,
}) => {
  await measured([]);
  await openBackups(page);
  const panel = page.getByRole('region', { name: 'Storage' });
  await expect(
    panel.getByText('Growth shows once the daily measurements cover a week.'),
  ).toBeVisible();
  await expect(panel.getByText('Not measured', { exact: true })).toBeVisible();
  await expect(panel.getByText(/Measured after each weekly backup/)).toBeVisible();
  await expect(panel.getByText(/Measured each time a snapshot is taken/)).toBeVisible();
  await expect(page.getByText('This machine’s disk is nearly full.')).toHaveCount(0);
});

test('shows growth, room, Backblaze and the drive, and warns when the disk is nearly full', async ({
  page,
}) => {
  await measured([
    { place: 'database', used: 1 * GIB, daysAgo: 30 },
    { place: 'database', used: 2 * GIB, daysAgo: 0 },
    { place: 'system_disk', used: 115 * GIB, total: 120 * GIB, free: 5 * GIB, daysAgo: 0 },
    { place: 'backblaze', used: 40 * GIB, daysAgo: 2 },
    { place: 'backup_drive', used: 60 * GIB, total: 240 * GIB, free: 170 * GIB, daysAgo: 1 },
  ]);
  await openBackups(page);

  await expect(page.getByText('This machine’s disk is nearly full.')).toBeVisible();
  const panel = page.getByRole('region', { name: 'Storage' });
  await expect(panel.getByText('Nearly full', { exact: true })).toBeVisible();
  await expect(panel.getByText(/growing about 1\.0 GB a month/)).toBeVisible();
  await expect(panel.getByText(/5\.0 GB free of 120\.0 GB \(96% used\)\./)).toBeVisible();
  // No "years of room" beside a nearly full disk: the restore test runs out first.
  await expect(panel.getByText(/of room at the database/)).toHaveCount(0);
  await expect(panel.getByText(/40\.0 GB stored/)).toBeVisible();
  await expect(panel.getByText(/60\.0 GB of snapshots; 170\.0 GB free of 240\.0 GB/)).toBeVisible();
});

test('says when the daily measurement has stopped arriving', async ({ page }) => {
  await measured([
    { place: 'database', used: 1 * GIB, daysAgo: 35 },
    { place: 'database', used: 2 * GIB, daysAgo: 5 },
    { place: 'system_disk', used: 40 * GIB, total: 120 * GIB, free: 80 * GIB, daysAgo: 5 },
  ]);
  await openBackups(page);
  const panel = page.getByRole('region', { name: 'Storage' });
  await expect(panel.getByText('Not measured lately')).toBeVisible();
  await expect(panel.getByText(/has not reported for over two days/)).toBeVisible();
  // 80 GB free at about 1 GB a month.
  await expect(
    panel.getByText(/About 6 years of room at the database’s current rate/),
  ).toBeVisible();
});
