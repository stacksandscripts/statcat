import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Principal } from '@/lib/auth/authorize';
import type { Shop } from '@/lib/shops/shops';
import { closeDatabase } from '@/lib/db/client';
import { createReferenceRow } from '@/lib/revenue/reference-data';
import { form, request, reset, signIn } from '../../unit/actions/harness';
import { scene, withoutTriggers } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/shops/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/features', () => import('../../unit/actions/harness'));

const actions = await import('@/app/pay/actions');

/**
 * The Pay page's forms (app/pay/actions.ts) against the real database: a pay
 * profile is the owner's to set, and what they type is never guessed at; pay
 * recorded from it is a salary expense in the shop the page was opened in,
 * which the database refuses for someone who does not work there (SC058).
 */

const here = scene('Pay Actions');
const PRIOR = {};

let north: Shop;
let south: Shop;
let owner: Principal;
let admin: Principal;
let salary: number;
const staffIds: number[] = [];

let day = 0;
function nextDate(): string {
  day += 1;
  return new Date(Date.UTC(2232, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });
const post = (fields: Record<string, string | string[]>, shop = north) =>
  form(fields, String(shop.id));

/** Someone added from the north shop's list, who works there only. */
async function person(): Promise<number> {
  const { id } = await createReferenceRow(
    admin,
    'staff',
    north.id,
    `Pay Action Person ${randomUUID().slice(0, 8)}`,
  );
  staffIds.push(id);
  return id;
}

async function staffRow(id: number) {
  const { rows } = await here.owner.query<{
    pay_cents: string | null;
    pay_cycle: string | null;
    pay_basis: string;
    started_on: string | null;
    all_shops: boolean;
    version: number;
  }>(
    `SELECT pay_cents::text, pay_cycle, pay_basis, started_on::text, all_shops, version
       FROM staff WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function paid(staffId: number) {
  const { rows } = await here.owner.query<{
    shop_id: number;
    amount_cents: number;
    pay_kind: string;
    pay_units: string | null;
    pay_rate_cents: number | null;
  }>(
    `SELECT shop_id::int, amount_cents::int, pay_kind, pay_units::text, pay_rate_cents::int
       FROM expenses WHERE staff_id = $1 ORDER BY id`,
    [staffId],
  );
  return rows;
}

function profile(id: number, version: number, fields: Record<string, string | string[]> = {}) {
  return post({
    id: String(id),
    version: String(version),
    pay: '450.00',
    cycle: 'weekly',
    basis: 'fixed',
    startedOn: '2232-01-01',
    endedOn: '',
    shops: [String(north.id)],
    userId: '',
    ...fields,
  });
}

function payForm(staffId: number, fields: Record<string, string> = {}, shop = north) {
  return post(
    {
      businessDate: nextDate(),
      amount: '450.00',
      categoryId: String(salary),
      staffId: String(staffId),
      payKind: 'regular',
      idempotencyKey: randomUUID(),
      ...fields,
    },
    shop,
  );
}

beforeAll(async () => {
  north = await here.shop('North');
  south = await here.shop('South');
  owner = await here.account('owner');
  admin = await here.account('admin');
  salary = (
    await here.owner.query<{ id: number }>(
      `SELECT id::int FROM expense_categories WHERE normalized_key = 'salary'`,
    )
  ).rows[0]!.id;
  here.later(() =>
    withoutTriggers(here.owner, 'staff', () =>
      here.owner.query('DELETE FROM staff WHERE id = ANY($1::bigint[])', [staffIds]),
    ),
  );
});

afterAll(async () => {
  await here.teardown();
  await closeDatabase();
});

beforeEach(() => {
  reset();
  here.at(north, [north, south]);
});

describe('savePayProfileAction', () => {
  it("saves what the owner set, and refreshes the person's pages", async () => {
    const id = await person();
    as(owner);
    const result = await actions.savePayProfileAction(PRIOR, profile(id, 1));

    expect(result).toEqual({ notice: 'Saved.' });
    expect(await staffRow(id)).toMatchObject({
      pay_cents: '45000',
      pay_cycle: 'weekly',
      pay_basis: 'fixed',
      started_on: '2232-01-01',
      all_shops: false,
    });
    expect(request.revalidated).toContain(`/pay/${id}`);
  });

  it('leaves pay to the owner: an administrator changes nothing', async () => {
    const id = await person();
    as(admin);
    expect(await actions.savePayProfileAction(PRIOR, profile(id, 1))).toEqual({
      error: 'Only the owner sets what a person is paid.',
    });
    expect((await staffRow(id)).pay_cents).toBeNull();
  });

  it('refuses each field it cannot read, rather than guessing', async () => {
    const id = await person();
    as(owner);
    const result = await actions.savePayProfileAction(
      PRIOR,
      profile(id, 1, {
        pay: '4,50.0.0',
        cycle: 'yearly',
        basis: '',
        startedOn: '2232-03-01',
        endedOn: '2232-02-01',
        shops: [],
        userId: 'someone',
      }),
    );
    expect(Object.keys(result.fieldErrors ?? {}).sort()).toEqual([
      'basis',
      'cycle',
      'endedOn',
      'pay',
      'shops',
      'userId',
    ]);
    expect((await staffRow(id)).version).toBe(1);
  });

  it('refuses a profile saved over a newer one', async () => {
    const id = await person();
    as(owner);
    await actions.savePayProfileAction(PRIOR, profile(id, 1));
    const stale = await actions.savePayProfileAction(PRIOR, profile(id, 1, { pay: '500' }));
    expect(stale.error).toMatch(/^Someone else changed this person/);
    expect((await staffRow(id)).pay_cents).toBe('45000');
  });

  it('asks for the page again when the person is missing from the form', async () => {
    as(owner);
    expect(await actions.savePayProfileAction(PRIOR, post({ id: '', version: '1' }))).toEqual({
      error: 'This page is out of date, so nothing was saved. Reload it and try again.',
    });
  });
});

describe('recordPayAction', () => {
  it('records salary in the shop the page was opened in, naming who it paid', async () => {
    const id = await person();
    as(owner);
    expect(await actions.recordPayAction(PRIOR, payForm(id))).toEqual({ ok: true });
    expect(await paid(id)).toEqual([
      {
        shop_id: north.id,
        amount_cents: 45000,
        pay_kind: 'regular',
        pay_units: null,
        pay_rate_cents: null,
      },
    ]);
    expect(request.revalidated).toContain(`/pay/${id}`);
  });

  it('is the owner’s alone', async () => {
    const id = await person();
    as(admin);
    expect(await actions.recordPayAction(PRIOR, payForm(id))).toEqual({
      error: 'Only the owner records pay here.',
    });
    expect(await paid(id)).toEqual([]);
  });

  it('refuses a form opened for the other shop', async () => {
    const id = await person();
    as(owner);
    const result = await actions.recordPayAction(PRIOR, payForm(id, {}, south));
    expect(result.error).toMatch(new RegExp(`opened for ${south.name}`));
    expect(await paid(id)).toEqual([]);
  });

  it('refuses pay in a shop the person does not work in, as the database does', async () => {
    const id = await person();
    as(owner);
    here.at(south, [north, south]);
    const result = await actions.recordPayAction(PRIOR, payForm(id, {}, south));
    expect(result.error).toBeTruthy();
    expect(result.ok).toBeUndefined();
    expect(await paid(id)).toEqual([]);
  });

  it('keeps the days worked with the rate as it stands, for someone paid by the day', async () => {
    const id = await person();
    as(owner);
    await actions.savePayProfileAction(PRIOR, profile(id, 1, { basis: 'day', pay: '80' }));
    expect(
      await actions.recordPayAction(PRIOR, payForm(id, { amount: '400', payUnits: '5' })),
    ).toEqual({ ok: true });
    expect(await paid(id)).toEqual([
      {
        shop_id: north.id,
        amount_cents: 40000,
        pay_kind: 'regular',
        pay_units: '5.00',
        pay_rate_cents: 8000,
      },
    ]);
  });

  it('refuses days worked for someone on fixed pay', async () => {
    const id = await person();
    as(owner);
    await actions.savePayProfileAction(PRIOR, profile(id, 1));
    const result = await actions.recordPayAction(PRIOR, payForm(id, { payUnits: '5' }));
    expect(result.fieldErrors?.payUnits).toMatch(/not paid by the day or hour/);
    expect(await paid(id)).toEqual([]);
  });

  it('gives each field its own message', async () => {
    const id = await person();
    as(owner);
    const result = await actions.recordPayAction(
      PRIOR,
      payForm(id, { amount: 'lots', payKind: 'tip', businessDate: '2232-02-30' }),
    );
    expect(Object.keys(result.fieldErrors ?? {}).sort()).toEqual([
      'amountCents',
      'businessDate',
      'payKind',
    ]);
  });
});
