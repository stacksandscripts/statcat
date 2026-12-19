import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '@/lib/auth/authorize';
import type { Shop } from '@/lib/shops/shops';
import { closeDatabase } from '@/lib/db/client';
import { recordCounterRevenue } from '@/lib/revenue/mutations';
import { MAX_IMPORT_BYTES } from '@/lib/import/check';
import { randomUUID } from 'node:crypto';
import { form, request, reset, signIn } from '../../unit/actions/harness';
import { scene } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/shops/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/features', () => import('../../unit/actions/harness'));

const actions = await import('@/app/import/actions');

/**
 * The Import page (app/import/actions.ts) against the real database: a file is
 * checked and shown first, saving nothing; saved, its rows land in the shop
 * the page was opened in; a day already recorded is named by its line and
 * the whole file is refused; and one checked file is saved once.
 */

const here = scene('Import Actions');
const PRIOR = {};

let harbour: Shop;
let mill: Shop;
let admin: Principal;
let member: Principal;

let day = 0;
function nextDate(): string {
  day += 1;
  return new Date(Date.UTC(2238, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });

function upload(csv: string, fields: Record<string, string> = {}, shop = harbour) {
  return form(
    {
      kind: 'revenue',
      file: new File([csv], 'C:\\exports\\takings\u0007.csv', { type: 'text/csv' }),
      ...fields,
    },
    String(shop.id),
  );
}

function save(csv: string, importKey: string, shop = harbour) {
  return form(
    { kind: 'revenue', intent: 'save', csv, importKey, fileName: 'takings.csv' },
    String(shop.id),
  );
}

async function revenue(shop: Shop) {
  const { rows } = await here.owner.query<{ day: string; amount_cents: number }>(
    `SELECT business_date::text AS day, amount_cents::int FROM daily_revenue
      WHERE shop_id = $1 AND voided_at IS NULL ORDER BY business_date`,
    [shop.id],
  );
  return rows;
}

beforeAll(async () => {
  harbour = await here.shop('Harbour');
  mill = await here.shop('Mill');
  admin = await here.account('admin');
  member = await here.account('member');
});

afterAll(async () => {
  await here.teardown();
  await closeDatabase();
});

beforeEach(() => {
  reset();
  here.at(harbour, [harbour, mill]);
});

describe('importAction', () => {
  it('checks a file and shows it, saving nothing', async () => {
    as(admin);
    const [a, b] = [nextDate(), nextDate()];
    const result = await actions.importAction(
      PRIOR,
      upload(`Date,Amount,Notes\n${b},80,\n${a},120.50,first`),
    );

    expect(result.fileName).toBe('takings.csv');
    expect(result.ready).toMatchObject({ count: 2, from: a, to: b, totalCents: 20050 });
    expect(result.ready?.importKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(await revenue(harbour)).toEqual([]);
  });

  it('saves the checked file in the shop the page was opened in, once', async () => {
    as(admin);
    const a = nextDate();
    const csv = `Date,Amount\n${a},42`;
    const checked = await actions.importAction(PRIOR, upload(csv));
    const key = checked.ready!.importKey;

    expect((await actions.importAction(PRIOR, save(csv, key))).saved).toBe(1);
    expect(await revenue(harbour)).toEqual([{ day: a, amount_cents: 4200 }]);
    expect(await revenue(mill)).toEqual([]);
    expect(request.revalidated).toEqual(['/']);

    // Pressed again, the day is now recorded, which the second check finds.
    const again = await actions.importAction(PRIOR, save(csv, key));
    expect(again.problems).toEqual([expect.objectContaining({ line: 2 })]);
    expect(again.saved).toBeUndefined();

    // And the same key cannot save another file.
    const other = `Date,Amount\n${nextDate()},9`;
    const reused = await actions.importAction(PRIOR, save(other, key));
    expect(reused.error).toBeTruthy();
    expect(reused.saved).toBeUndefined();
    expect(await revenue(harbour)).toEqual([{ day: a, amount_cents: 4200 }]);
  });

  it('lists every problem in the file, by line, and saves none of it', async () => {
    as(admin);
    const result = await actions.importAction(
      PRIOR,
      upload(`Date,Amount\n${nextDate()},ten\n2238-02-30,5`),
    );
    expect(result.problems?.map((problem) => problem.line)).toEqual([2, 3]);
    expect(result.ready).toBeUndefined();
  });

  it('names a day the shop has already recorded', async () => {
    as(admin);
    const taken = nextDate();
    const before = (await revenue(harbour)).length;
    await recordCounterRevenue(admin, harbour.id, {
      businessDate: taken,
      amountCents: 100,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const csv = `Date,Amount\n${nextDate()},5\n${taken},7`;
    const result = await actions.importAction(PRIOR, upload(csv));
    expect(result.problems).toEqual([expect.objectContaining({ line: 3 })]);
    expect(await revenue(harbour)).toHaveLength(before + 1);
  });

  it('is for an administrator or the owner', async () => {
    as(member);
    expect(await actions.importAction(PRIOR, upload(`Date,Amount\n${nextDate()},5`))).toEqual({
      error: 'Only an administrator or the owner can import entries.',
    });
  });

  it('refuses a file sent from the other shop’s page', async () => {
    as(admin);
    const csv = `Date,Amount\n${nextDate()},5`;
    const result = await actions.importAction(PRIOR, save(csv, randomUUID(), mill));
    expect(result.error).toMatch(new RegExp(`opened for ${mill.name}`));
    expect(await revenue(mill)).toEqual([]);
  });

  it('asks what the file holds, for a file, and for one small enough', async () => {
    as(admin);
    expect((await actions.importAction(PRIOR, upload('x', { kind: 'stock' }))).error).toMatch(
      /^Choose what the file holds/,
    );
    expect((await actions.importAction(PRIOR, upload(''))).error).toBe(
      'Choose a CSV file to check.',
    );
    const big = 'x'.repeat(MAX_IMPORT_BYTES + 1);
    expect((await actions.importAction(PRIOR, upload(big))).error).toMatch(/Files up to 512 KB/);
    expect((await actions.importAction(PRIOR, save(big, randomUUID()))).error).toMatch(/too large/);
  });

  it('says the file was lost when the save comes without it or its key', async () => {
    as(admin);
    const csv = `Date,Amount\n${nextDate()},5`;
    expect((await actions.importAction(PRIOR, save('', randomUUID()))).error).toBe(
      'The checked file was lost. Choose it again.',
    );
    expect((await actions.importAction(PRIOR, save(csv, 'not-a-key'))).error).toBe(
      'The checked file was lost. Choose it again.',
    );
    expect(await revenue(harbour)).not.toContainEqual(
      expect.objectContaining({ amount_cents: 500 }),
    );
  });
});
