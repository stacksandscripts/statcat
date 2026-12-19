import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '@/lib/auth/authorize';
import type { Shop } from '@/lib/shops/shops';
import { closeDatabase } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { makeClaudeKey } from '@/lib/claude/keys';
import { makeDraft } from '@/lib/claude/drafts';
import { form, redirectOf, reset, signIn } from '../../unit/actions/harness';
import { testPayee } from '../payees';
import { scene, withoutTriggers } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/shops/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/features', () => import('../../unit/actions/harness'));

const actions = await import('@/app/drafts/actions');

/**
 * Confirming or discarding an assistant's draft (app/drafts/actions.ts)
 * against the real database: a confirmed expense draft is saved as the person
 * signed in, in the shop it was drafted for, once however often it is
 * pressed; a draft of another shop, or one already closed, saves nothing.
 */

const here = scene('AI Draft Actions');
const PRIOR = {};
const GONE = 'This draft is no longer waiting: someone confirmed or discarded it, or it expired.';

let harbour: Shop;
let mill: Shop;
let owner: Principal;
let member: Principal;
let keyId: number;
let premises: number;
let payee: number;

let day = 0;
function nextDate(): string {
  day += 1;
  return new Date(Date.UTC(2236, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });

async function draft(shop = harbour, amountCents = 2_500): Promise<number> {
  const made = await makeDraft(owner, {
    keyId,
    shopId: shop.id,
    kind: 'expense',
    proposal: {
      businessDate: nextDate(),
      amountCents,
      categoryId: premises,
      payeeId: payee,
      notes: 'Drafted by an assistant',
    },
  });
  return made.id;
}

async function state(id: number) {
  const { rows } = await here.owner.query<{ outcome: string | null; closed_by: string | null }>(
    'SELECT outcome, closed_by::text FROM claude_drafts WHERE id = $1',
    [id],
  );
  return rows[0]!;
}

async function expensesFor(id: number) {
  const { rows } = await here.owner.query<{
    shop_id: number;
    amount_cents: number;
    created_by: string;
  }>(
    `SELECT e.shop_id::int, e.amount_cents::int, e.created_by::text
       FROM expenses e JOIN claude_drafts d ON d.idempotency_key = e.idempotency_key
      WHERE d.id = $1`,
    [id],
  );
  return rows;
}

beforeAll(async () => {
  harbour = await here.shop('Harbour');
  mill = await here.shop('Mill');
  owner = await here.account('owner');
  member = await here.account('member');
  premises = (
    await here.owner.query<{ id: number }>(
      `SELECT id::int FROM expense_categories WHERE normalized_key = 'premises'`,
    )
  ).rows[0]!.id;
  payee = await testPayee(here.owner, premises);
  keyId = (
    await withActor(owner, (client) =>
      makeClaudeKey(client, {
        madeBy: owner.id,
        label: 'Drafting assistant',
        scopes: ['books', 'drafts'],
        shops: [harbour.id, mill.id],
      }),
    )
  ).id;
  here.later(async () => {
    await withoutTriggers(here.owner, 'claude_key_shops', () =>
      here.owner.query('DELETE FROM claude_key_shops WHERE key_id = $1', [keyId]),
    );
    await withoutTriggers(here.owner, 'claude_keys', () =>
      here.owner.query('DELETE FROM claude_keys WHERE id = $1', [keyId]),
    );
    await withoutTriggers(here.owner, 'revenue_audit', () =>
      here.owner.query(
        `DELETE FROM revenue_audit
          WHERE table_name IN ('claude_keys', 'claude_key_shops', 'claude_drafts')
            AND (row_id = $1 OR coalesce(row_after ->> 'key_id', row_before ->> 'key_id') = $1)`,
        [String(keyId)],
      ),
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

const post = (fields: Record<string, string>, shop = harbour) => form(fields, String(shop.id));

describe('confirmExpenseDraftAction', () => {
  it('saves the expense as the person signed in, and opens the closed draft', async () => {
    const id = await draft();
    as(member);
    expect(
      await redirectOf(actions.confirmExpenseDraftAction(PRIOR, post({ draft: String(id) }))),
    ).toBe(`/drafts/${id}`);
    expect(await expensesFor(id)).toEqual([
      { shop_id: harbour.id, amount_cents: 2_500, created_by: member.id },
    ]);
    expect(await state(id)).toEqual({ outcome: 'confirmed', closed_by: member.id });
  });

  it('saves nothing new when pressed a second time', async () => {
    const id = await draft();
    as(member);
    await redirectOf(actions.confirmExpenseDraftAction(PRIOR, post({ draft: String(id) })));
    expect(await actions.confirmExpenseDraftAction(PRIOR, post({ draft: String(id) }))).toEqual({
      error: GONE,
    });
    expect(await expensesFor(id)).toHaveLength(1);
  });

  it("will not save a draft of another shop from this shop's page", async () => {
    const id = await draft(mill);
    as(member);
    expect(await actions.confirmExpenseDraftAction(PRIOR, post({ draft: String(id) }))).toEqual({
      error: GONE,
    });
    expect(await expensesFor(id)).toEqual([]);
    expect((await state(id)).outcome).toBeNull();
  });

  it('refuses someone signed out, and a form opened for the other shop', async () => {
    const id = await draft();
    expect(await actions.confirmExpenseDraftAction(PRIOR, post({ draft: String(id) }))).toEqual({
      error: 'You are signed out, so nothing was saved. Sign in again, then try again.',
    });
    as(member);
    const other = await actions.confirmExpenseDraftAction(PRIOR, post({ draft: String(id) }, mill));
    expect(other.error).toMatch(new RegExp(`opened for ${mill.name}`));
    expect(await expensesFor(id)).toEqual([]);
  });

  it('answers a draft that is not there as one that is no longer waiting', async () => {
    as(member);
    expect(await actions.confirmExpenseDraftAction(PRIOR, post({ draft: 'nonsense' }))).toEqual({
      error: GONE,
    });
  });
});

describe('discardDraftAction', () => {
  it('closes the draft with the note, and records nothing', async () => {
    const id = await draft();
    as(member);
    expect(
      await redirectOf(
        actions.discardDraftAction(
          PRIOR,
          post({ draft: String(id), note: 'Already paid in cash' }),
        ),
      ),
    ).toBe(`/drafts/${id}`);
    expect(await state(id)).toEqual({ outcome: 'discarded', closed_by: member.id });
    expect(await expensesFor(id)).toEqual([]);
  });

  it("leaves another shop's draft open", async () => {
    const id = await draft(mill);
    as(member);
    expect(await actions.discardDraftAction(PRIOR, post({ draft: String(id) }))).toEqual({
      error: GONE,
    });
    expect((await state(id)).outcome).toBeNull();
  });

  it('refuses someone who may not deal with it', async () => {
    const id = await draft();
    expect(await actions.discardDraftAction(PRIOR, post({ draft: String(id) }))).toEqual({
      error: 'You are signed out, so nothing was saved. Sign in again, then try again.',
    });
    expect((await state(id)).outcome).toBeNull();
  });

  it('says a closed draft is no longer waiting', async () => {
    const id = await draft();
    as(member);
    await redirectOf(actions.discardDraftAction(PRIOR, post({ draft: String(id) })));
    const again = await actions.discardDraftAction(PRIOR, post({ draft: String(id) }));
    expect(again.error).toBeTruthy();
    expect((await state(id)).outcome).toBe('discarded');
  });
});
