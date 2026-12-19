import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import * as shops from '@/lib/shops/shops';
import type { Shop } from '@/lib/shops/shops';

/**
 * With only one shop someone could be in, nobody is asked which shop they are
 * at: not when signing in, and not by a change-shop link that leads nowhere.
 */

const FIRST: Shop = { id: 1, name: 'North', tone: 1, retired: false };
const SECOND: Shop = { id: 2, name: 'South', tone: 2, retired: false };
const CLOSED: Shop = { id: 3, name: 'East', tone: 3, retired: true };

// Looked up rather than imported by name, so this file fails as a test, not as
// a compile error, on code that does not have it yet.
const otherShops = (all: Shop[], current: Shop | null, mayOpenRetired: boolean): Shop[] => {
  const fn = (shops as Record<string, unknown>).otherShops;
  if (typeof fn !== 'function') throw new Error('otherShops is missing');
  return fn(all, current, mayOpenRetired) as Shop[];
};

describe('the shops someone could move to', () => {
  it('is none with a single shop', () => {
    expect(otherShops([FIRST], FIRST, true)).toEqual([]);
  });

  it('is none for someone who may not open retired shops, when the rest are retired', () => {
    expect(otherShops([FIRST, CLOSED], FIRST, false)).toEqual([]);
  });

  it('includes a retired shop for someone who may correct its entries', () => {
    expect(otherShops([FIRST, CLOSED], FIRST, true)).toEqual([CLOSED]);
  });

  it('is the other trading shop once a second is added', () => {
    expect(otherShops([FIRST, SECOND], FIRST, false)).toEqual([SECOND]);
  });

  it('is every choosable shop for a session that has none', () => {
    expect(otherShops([FIRST, SECOND, CLOSED], null, false)).toEqual([FIRST, SECOND]);
  });
});

describe('the shell', () => {
  const shell = readFileSync('components/app-shell.tsx', 'utf8');

  it('offers to change shop only when there is another shop to go to', () => {
    expect(shell).toMatch(/otherShops\(/);
    expect(shell).toMatch(/mayChange \? \(\s*<Link href="\/shop"/);
  });
});

// Looked up the same way: the shop step after the password.
const asksForShop = async (offered: Shop[]): Promise<boolean> => {
  const signIn = (await import('@/lib/shops/sign-in')) as Record<string, unknown>;
  const fn = signIn.asksForShop;
  if (typeof fn !== 'function') throw new Error('asksForShop is missing');
  return fn(offered) as boolean;
};

describe('signing in', () => {
  // The shop is asked after the password, of that account's shops only, so
  // the sign-in form names none to someone who has not signed in.
  it('names no shop on the sign-in form, however many there are', async () => {
    const { LoginForm } = await import('@/app/login/login-form');
    const html = renderToStaticMarkup(
      createElement(LoginForm, { next: '/', shops: [FIRST, SECOND] } as { next: string }),
    );
    expect(html).toContain('Sign in');
    expect(html).not.toContain('Which shop are you at?');
    expect(html).not.toContain('name="shop"');
    expect(html).not.toContain('South');
  });

  it('does not ask which shop of an account with a single trading shop', async () => {
    expect(await asksForShop([FIRST])).toBe(false);
    expect(await asksForShop([])).toBe(false);
  });

  it('asks which shop of an account with two', async () => {
    expect(await asksForShop([FIRST, SECOND])).toBe(true);
  });
});

describe('the shop choice', () => {
  it('is a numbered, ruled list with one line per shop and none chosen', async () => {
    const { ShopChoice } = await import('@/components/shop-choice');
    const html = renderToStaticMarkup(
      createElement(ShopChoice, { shops: [FIRST, SECOND, CLOSED], exclude: FIRST.id }),
    );
    expect(html).toContain('<legend>Which shop are you at?</legend>');
    expect(html).toMatch(/<ol class="shop-choice-options">/);
    expect(html.match(/<li /g)).toHaveLength(2);
    expect(html).not.toContain('North');
    expect(html).toMatch(/shop-choice-number" aria-hidden="true">01<.*South.*>02<.*East/s);
    expect(html).toContain('Retired');
    expect(html).not.toContain('checked');
  });
});
