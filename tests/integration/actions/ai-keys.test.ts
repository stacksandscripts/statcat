import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { Principal } from '@/lib/auth/authorize';
import type { Shop } from '@/lib/shops/shops';
import { closeDatabase } from '@/lib/db/client';
import { form, request, reset, signIn } from '../../unit/actions/harness';
import { scene, withoutTriggers } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/shops/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/features', () => import('../../unit/actions/harness'));

const actions = await import('@/app/ai/actions');

/**
 * The AI access page's forms (app/ai/actions.ts) against the real database: a
 * key is made by the owner alone (SC076), for the shops and things ticked, is
 * shown once and kept only as a hash, and is revoked with a reason, after
 * which nothing about it changes again (SC077).
 */

const here = scene('AI Key Actions');
const PRIOR = {};
const OWNER_ONLY = { error: 'Only the owner can make or revoke AI access keys.' };

let harbour: Shop;
let mill: Shop;
let owner: Principal;
let admin: Principal;

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });

function keyForm(fields: Record<string, string | string[]> = {}) {
  return form({
    label: 'Back office laptop',
    shops: [String(harbour.id)],
    scopes: ['books', 'stock'],
    days: '30',
    ...fields,
  });
}

async function keys() {
  const { rows } = await here.owner.query<{
    id: number;
    label: string;
    token_hash: string;
    all_shops: boolean;
    scopes: string[];
    revoked: boolean;
    revoke_reason: string | null;
    version: number;
    shops: number[];
  }>(
    `SELECT k.id::int, k.label, k.token_hash, k.all_shops, k.scopes,
            k.revoked_at IS NOT NULL AS revoked, k.revoke_reason, k.version,
            coalesce(array_agg(s.shop_id::int ORDER BY s.shop_id)
                       FILTER (WHERE s.shop_id IS NOT NULL), '{}') AS shops
       FROM claude_keys k LEFT JOIN claude_key_shops s ON s.key_id = k.id
      WHERE k.made_by = ANY($1::uuid[])
      GROUP BY k.id ORDER BY k.id`,
    [[owner.id, admin.id]],
  );
  return rows;
}

beforeAll(async () => {
  harbour = await here.shop('Harbour');
  mill = await here.shop('Mill');
  owner = await here.account('owner');
  admin = await here.account('admin');
  here.later(async () => {
    const ids = [owner.id, admin.id];
    await withoutTriggers(here.owner, 'claude_key_shops', () =>
      here.owner.query(
        `DELETE FROM claude_key_shops
          WHERE key_id IN (SELECT id FROM claude_keys WHERE made_by = ANY($1::uuid[]))`,
        [ids],
      ),
    );
    await withoutTriggers(here.owner, 'revenue_audit', () =>
      here.owner.query(
        `DELETE FROM revenue_audit
          WHERE table_name IN ('claude_keys', 'claude_key_shops')
            AND coalesce(row_after ->> 'made_by', row_before ->> 'made_by') = ANY($1::text[])`,
        [ids],
      ),
    );
    await withoutTriggers(here.owner, 'claude_keys', () =>
      here.owner.query('DELETE FROM claude_keys WHERE made_by = ANY($1::uuid[])', [ids]),
    );
  });
});

afterAll(async () => {
  await here.teardown();
  await closeDatabase();
});

beforeEach(() => {
  reset();
  here.at(harbour, [harbour, mill]);
});

describe('makeClaudeKeyAction', () => {
  it('makes a key for the shops and things ticked, and shows it once', async () => {
    as(owner);
    const result = await actions.makeClaudeKeyAction(PRIOR, keyForm({ label: '  Back   office ' }));

    expect(result.made?.label).toBe('Back office');
    const [key] = await keys();
    expect(key).toMatchObject({
      label: 'Back office',
      all_shops: false,
      scopes: ['books', 'stock'],
      shops: [harbour.id],
    });
    // Only a hash of what was shown is kept.
    expect(key!.token_hash).not.toContain(result.made!.token);
    expect(key!.token_hash).toBe(
      createHash('sha256').update(result.made!.token).digest('base64url'),
    );
    expect(request.revalidated).toEqual(['/ai']);
  });

  it('makes a key for every shop when that box is ticked', async () => {
    as(owner);
    await actions.makeClaudeKeyAction(PRIOR, keyForm({ allShops: 'on', shops: [] }));
    expect((await keys()).at(-1)).toMatchObject({ all_shops: true, shops: [] });
  });

  it('makes none for an administrator', async () => {
    as(admin);
    const before = (await keys()).length;
    expect(await actions.makeClaudeKeyAction(PRIOR, keyForm())).toEqual(OWNER_ONLY);
    expect(await keys()).toHaveLength(before);
  });

  it('asks for a name, the shops and what it may read', async () => {
    as(owner);
    const result = await actions.makeClaudeKeyAction(
      PRIOR,
      keyForm({ label: ' ', shops: ['nope'], scopes: [] }),
    );
    expect(Object.keys(result.fieldErrors ?? {}).sort()).toEqual(['label', 'scopes', 'shops']);
  });

  it('says what is wrong with a scope or a lifetime the key cannot have', async () => {
    as(owner);
    const before = (await keys()).length;
    expect(
      (await actions.makeClaudeKeyAction(PRIOR, keyForm({ scopes: ['secrets'] }))).error,
    ).toMatch(/"secrets" is not something a key can read/);
    expect(
      (await actions.makeClaudeKeyAction(PRIOR, keyForm({ days: '9999' }))).error,
    ).toBeTruthy();
    expect(await keys()).toHaveLength(before);
  });
});

describe('revokeClaudeKeyAction', () => {
  it('revokes with the reason given, once', async () => {
    as(owner);
    await actions.makeClaudeKeyAction(PRIOR, keyForm());
    const key = (await keys()).at(-1)!;
    const revoke = (version: number) =>
      form({ id: String(key.id), version: String(version), reason: 'Laptop was replaced' });

    expect((await actions.revokeClaudeKeyAction(PRIOR, revoke(key.version))).notice).toMatch(
      /^Revoked/,
    );
    const revoked = (await keys()).at(-1)!;
    expect(revoked).toMatchObject({ revoked: true, revoke_reason: 'Laptop was replaced' });

    const again = await actions.revokeClaudeKeyAction(PRIOR, revoke(revoked.version));
    expect(again.error).toBeTruthy();
    expect((await keys()).at(-1)!.version).toBe(revoked.version);
  });

  it('asks for a reason', async () => {
    as(owner);
    await actions.makeClaudeKeyAction(PRIOR, keyForm());
    const key = (await keys()).at(-1)!;
    const result = await actions.revokeClaudeKeyAction(
      PRIOR,
      form({ id: String(key.id), version: String(key.version), reason: '  ' }),
    );
    expect(result.error).toBeTruthy();
    expect((await keys()).at(-1)!.revoked).toBe(false);
  });

  it('leaves revoking to the owner', async () => {
    as(owner);
    await actions.makeClaudeKeyAction(PRIOR, keyForm());
    const key = (await keys()).at(-1)!;
    as(admin);
    expect(
      await actions.revokeClaudeKeyAction(
        PRIOR,
        form({ id: String(key.id), version: String(key.version), reason: 'Not mine to keep' }),
      ),
    ).toEqual(OWNER_ONLY);
    expect((await keys()).at(-1)!.revoked).toBe(false);
  });

  it('asks for the page again when the form is not one it sent', async () => {
    as(owner);
    expect(await actions.revokeClaudeKeyAction(PRIOR, form({ id: 'x', version: '1' }))).toEqual({
      error: 'This page is out of date, so nothing was saved. Reload it and try again.',
    });
  });
});
