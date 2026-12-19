import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Principal } from '@/lib/auth/authorize';
import type { Shop } from '@/lib/shops/shops';
import { closeDatabase } from '@/lib/db/client';
import { addProduct, receiveStock } from '@/lib/revenue/products';
import { form, request, reset, signIn } from '../../unit/actions/harness';
import { testType } from '../products';
import { scene } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/shops/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/features', () => import('../../unit/actions/harness'));

const actions = await import('@/app/shops/actions');

/**
 * The Shops page's forms (app/shops/actions.ts) against the real database:
 * only the owner adds, renames, recolours and retires shops and their counter
 * lines, and what the database refuses — a name already taken, a shop still
 * holding stock, a change over someone else's — comes back as a sentence,
 * with nothing changed.
 */

const here = scene('Shop Actions');
const PRIOR = {};
const OWNER_ONLY = { error: 'Only the owner can add, rename or retire shops and their lines.' };

let home: Shop;
let owner: Principal;
let admin: Principal;

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });
/** A new line's form: its shop is the one the line is for, not the one the page is in. */
const lineForm = (shop: Shop, name: string) => form({ name }, String(shop.id));
const unique = (label: string) => `Shop Action ${label} ${randomUUID().slice(0, 8)}`;

async function shopRow(id: number) {
  const { rows } = await here.owner.query<{
    name: string;
    tone: number;
    retired: boolean;
    version: number;
  }>('SELECT name, tone, retired_at IS NOT NULL AS retired, version FROM shops WHERE id = $1', [
    id,
  ]);
  return rows[0]!;
}

async function lines(shop: Shop) {
  const { rows } = await here.owner.query<{
    id: number;
    name: string;
    is_active: boolean;
    version: number;
  }>(
    `SELECT id::int, name, is_active, version FROM revenue_lines
      WHERE shop_id = $1 ORDER BY sort_order, id`,
    [shop.id],
  );
  return rows;
}

beforeAll(async () => {
  home = await here.shop('Home');
  owner = await here.account('owner');
  admin = await here.account('admin');
});

afterAll(async () => {
  await here.teardown();
  await closeDatabase();
});

beforeEach(() => {
  reset();
  here.at(home);
});

describe('shops', () => {
  it('adds a trading shop for the owner, and refreshes every page', async () => {
    as(owner);
    const name = unique('Added');
    expect(await actions.addShopAction(PRIOR, form({ name: `  ${name}  ` }))).toEqual({
      notice: `Added ${name}.`,
    });
    const added = await here.adopt(name);
    expect(added.retired).toBe(false);
    expect(request.revalidated).toEqual(['/']);
  });

  it('adds nothing for an administrator', async () => {
    as(admin);
    const name = unique('Refused');
    expect(await actions.addShopAction(PRIOR, form({ name }))).toEqual(OWNER_ONLY);
    await expect(here.adopt(name)).rejects.toThrow(/No shop/);
  });

  it('says why a name will not do', async () => {
    as(owner);
    expect((await actions.addShopAction(PRIOR, form({ name: '   ' }))).fieldErrors).toEqual({
      form: 'Give the shop a name.',
    });
    expect(
      (await actions.addShopAction(PRIOR, form({ name: 'Bell\u0007here' }))).error,
    ).toBeTruthy();
    expect(
      (await actions.addShopAction(PRIOR, form({ name: home.name.toUpperCase() }))).error,
    ).toBe('There is already a shop with that name. Choose another.');
  });

  it('renames and recolours a shop, and refuses doing it over a newer version', async () => {
    as(owner);
    const shop = await here.shop('Renamed');
    const name = unique('New Name');
    const change = (version: number) =>
      form({ id: String(shop.id), version: String(version), name, tone: '3' });

    expect(await actions.updateShopAction(PRIOR, change(1))).toEqual({ notice: 'Saved.' });
    expect(await shopRow(shop.id)).toMatchObject({ name, tone: 3, version: 2 });

    expect((await actions.updateShopAction(PRIOR, change(1))).error).toMatch(/^Someone else/);
    expect((await shopRow(shop.id)).version).toBe(2);
  });

  it('refuses a colour that is not one of the choices', async () => {
    as(owner);
    const result = await actions.updateShopAction(
      PRIOR,
      form({ id: String(home.id), version: '1', name: home.name, tone: '99' }),
    );
    expect(result.fieldErrors).toEqual({ tone: 'Choose a colour.' });
  });

  it('retires a shop and brings it back', async () => {
    as(owner);
    const shop = await here.shop('Retired');
    const flip = (version: number, retire: boolean) =>
      form({ id: String(shop.id), version: String(version), retire: String(retire) });

    expect((await actions.retireShopAction(PRIOR, flip(1, true))).notice).toMatch(/^Retired/);
    expect((await shopRow(shop.id)).retired).toBe(true);
    expect(await actions.retireShopAction(PRIOR, flip(2, false))).toEqual({
      notice: 'Trading again.',
    });
    expect((await shopRow(shop.id)).retired).toBe(false);
  });

  it('will not retire a shop that still holds stock', async () => {
    as(owner);
    const shop = await here.shop('Stocked');
    const type = await testType(owner, 'count');
    const { id: productId } = await addProduct(owner, {
      typeId: type.id,
      brandName: unique('Brand'),
      varietyName: 'Plain',
      costCents: null,
    });
    await receiveStock(owner, shop.id, {
      businessDate: '2234-01-01',
      productId,
      amount: '5',
      costCents: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    const result = await actions.retireShopAction(
      PRIOR,
      form({ id: String(shop.id), version: '1', retire: 'true' }),
    );
    expect(result.error).toMatch(/still holds stock/);
    expect((await shopRow(shop.id)).retired).toBe(false);
  });

  it('asks for the page again when the form is not one it sent', async () => {
    as(owner);
    expect(
      await actions.retireShopAction(
        PRIOR,
        form({ id: String(home.id), version: '1', retire: 'yes' }),
      ),
    ).toEqual({
      error: 'This page is out of date, so nothing was saved. Reload it and try again.',
    });
  });
});

describe('counter lines', () => {
  it('adds, renames, retires and reorders a shop’s lines', async () => {
    as(owner);
    const shop = await here.shop('Lines');
    for (const name of ['Till', 'Card']) {
      expect(await actions.addLineAction(PRIOR, lineForm(shop, name))).toEqual({
        notice: 'Line added.',
      });
    }
    const [till, card] = await lines(shop);
    expect([till!.name, card!.name]).toEqual(['Till', 'Card']);

    expect(
      await actions.renameLineAction(
        PRIOR,
        form({ id: String(till!.id), version: String(till!.version), name: 'Front till' }),
      ),
    ).toEqual({ notice: 'Renamed.' });

    expect(
      await actions.moveLineAction(PRIOR, form({ id: String(card!.id), direction: 'up' })),
    ).toEqual({});
    expect((await lines(shop)).map((line) => line.name)).toEqual(['Card', 'Front till']);

    const renamed = (await lines(shop)).find((line) => line.id === till!.id)!;
    expect(
      await actions.lineActiveAction(
        PRIOR,
        form({ id: String(till!.id), version: String(renamed.version), active: 'false' }),
      ),
    ).toEqual({});
    expect((await lines(shop)).find((line) => line.id === till!.id)!.is_active).toBe(false);
  });

  it('refuses a second line of the same name in one shop', async () => {
    as(owner);
    const shop = await here.shop('Twice');
    await actions.addLineAction(PRIOR, lineForm(shop, 'Till'));
    expect((await actions.addLineAction(PRIOR, lineForm(shop, 'till'))).error).toBe(
      'This shop already has a line with that name. Choose another.',
    );
    expect(await lines(shop)).toHaveLength(1);
  });

  it('refuses a line for a retired shop', async () => {
    as(owner);
    const shop = await here.shop('Closed');
    await actions.retireShopAction(
      PRIOR,
      form({ id: String(shop.id), version: '1', retire: 'true' }),
    );
    expect((await actions.addLineAction(PRIOR, lineForm(shop, 'Till'))).error).toMatch(/retired/);
    expect(await lines(shop)).toEqual([]);
  });

  it('sets the sales tax in a line’s takings, for the owner alone', async () => {
    as(owner);
    const shop = await here.shop('Taxed');
    await actions.addLineAction(PRIOR, lineForm(shop, 'Till'));
    const [till] = await lines(shop);
    const { addTaxRate } = await import('@/lib/settings/tax-rates');
    const rate = await addTaxRate(owner, { name: unique('Tax'), percent: '8' });
    const taxOf = async () =>
      (
        await here.owner.query<{ tax_rate_id: string | null }>(
          'SELECT tax_rate_id FROM revenue_lines WHERE id = $1',
          [till!.id],
        )
      ).rows[0]!.tax_rate_id;

    try {
      const set = (version: number, taxRateId: string) =>
        actions.lineTaxAction(
          PRIOR,
          form({ id: String(till!.id), version: String(version), taxRateId }),
        );

      as(admin);
      expect(await set(till!.version, String(rate.id))).toEqual(OWNER_ONLY);
      expect(await taxOf()).toBeNull();

      as(owner);
      expect(await set(till!.version, String(rate.id))).toEqual({
        notice: 'Saved. Days recorded from now on take this tax out of the line’s takings.',
      });
      expect(Number(await taxOf())).toBe(rate.id);

      // The form it was saved from is now an old copy.
      expect((await set(till!.version, '')).error).toMatch(/nothing was saved/);
      expect(Number(await taxOf())).toBe(rate.id);
      const [now] = await lines(shop);
      expect(await set(now!.version, '')).toEqual({
        notice: 'Saved. Takings on this line carry no sales tax from now on.',
      });
      expect(await taxOf()).toBeNull();

      // Held for others, such as tips (migration 0053): no tax, not revenue.
      const [later] = await lines(shop);
      expect(await set(later!.version, 'held')).toEqual({
        notice:
          'Saved. Days recorded from now on hold this line’s takings for others, not as revenue.',
      });
      const heldNow = await here.owner.query<{ held_for_others: boolean }>(
        'SELECT held_for_others FROM revenue_lines WHERE id = $1',
        [till!.id],
      );
      expect(heldNow.rows[0]!.held_for_others).toBe(true);
      const [heldLine] = await lines(shop);
      expect(await set(heldLine!.version, String(rate.id))).toMatchObject({
        notice: expect.any(String),
      });
      expect(Number(await taxOf())).toBe(rate.id);
    } finally {
      await here.owner.query('UPDATE revenue_lines SET tax_rate_id = NULL WHERE id = $1', [
        till!.id,
      ]);
      await here.owner.query('ALTER TABLE tax_rates DISABLE TRIGGER tax_rates_no_delete');
      await here.owner.query('DELETE FROM tax_rates WHERE id = $1', [rate.id]);
      await here.owner.query('ALTER TABLE tax_rates ENABLE TRIGGER tax_rates_no_delete');
    }
  });

  it('changes no line for an administrator', async () => {
    as(admin);
    const shop = await here.shop('Admin');
    expect(await actions.addLineAction(PRIOR, lineForm(shop, 'Till'))).toEqual(OWNER_ONLY);
    expect(await actions.moveLineAction(PRIOR, form({ id: '1', direction: 'up' }))).toEqual(
      OWNER_ONLY,
    );
    expect(await lines(shop)).toEqual([]);
  });
});
