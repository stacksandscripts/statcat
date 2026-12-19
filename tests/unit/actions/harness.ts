import { vi } from 'vitest';
import { can, type Capability, type Principal, type Role } from '@/lib/auth/authorize';
import { shopMismatch } from '@/lib/shops/field';
import type { Shop } from '@/lib/shops/shops';
import {
  ALL_FEATURES,
  FEATURE_OFF_MESSAGE,
  type FeatureKey,
  type Features,
} from '@/lib/settings/options';

/**
 * Stand-ins for everything a server action reads from the request, so the
 * action's own rules can be tested without Next or a database: who is asking,
 * which shop they are in, whether the post came from this site, and what the
 * action asked Next to do afterwards (revalidate, redirect, set a cookie).
 *
 * The test files point the real modules here:
 *
 *   vi.mock('next/cache', () => import('./harness'));
 *   vi.mock('next/navigation', () => import('./harness'));
 *   vi.mock('next/headers', () => import('./harness'));
 *   vi.mock('@/lib/auth/current', () => import('./harness'));
 *   vi.mock('@/lib/shops/current', () => import('./harness'));
 *   vi.mock('@/lib/features', () => import('./harness'));
 *
 * Authorization uses the real capability table (lib/auth/authorize.ts), and
 * the shop check the real shopMismatch, so a role or shop rule changed there
 * is changed here too.
 */

export const NORTH: Shop = { id: 1, name: 'North', tone: 1, retired: false };
export const SOUTH: Shop = { id: 2, name: 'South', tone: 2, retired: false };

export const request = {
  principal: null as Principal | null,
  shop: NORTH as Shop | null,
  /** The shops the signed-in account works in. */
  shops: [NORTH, SOUTH] as Shop[],
  /** Every shop of the business; the account's shops unless a test says otherwise. */
  everyShop: null as Shop[] | null,
  crossOrigin: false,
  revalidated: [] as string[],
  cookies: new Map<string, string>(),
  /** The business's features: every one on unless a test switches one off. */
  features: ALL_FEATURES as Features,
};

export function reset(): void {
  request.principal = null;
  request.shop = NORTH;
  request.shops = [NORTH, SOUTH];
  request.everyShop = null;
  request.crossOrigin = false;
  request.revalidated = [];
  request.cookies = new Map();
  request.features = ALL_FEATURES;
}

/** Switches features off for the rest of a test. */
export function switchOff(...keys: FeatureKey[]): void {
  request.features = {
    ...request.features,
    ...Object.fromEntries(keys.map((key) => [key, false])),
  };
}

export async function getFeatures(): Promise<Features> {
  return request.features;
}

export async function featureRefusal(feature: FeatureKey): Promise<{ error: string } | null> {
  return request.features[feature] ? null : { error: FEATURE_OFF_MESSAGE };
}

export function signIn(role: Role, overrides: Partial<Principal> = {}): Principal {
  request.principal = {
    id: '00000000-0000-4000-8000-000000000001',
    email: `${role}@example.test`,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
    ...overrides,
  };
  return request.principal;
}

/** A form, opened in the current shop unless it says otherwise. */
export function form(fields: Record<string, string | string[] | File>, shopId = '1'): FormData {
  const data = new FormData();
  data.set('shopId', shopId);
  for (const [name, value] of Object.entries(fields)) {
    for (const each of Array.isArray(value) ? value : [value]) data.append(name, each);
  }
  return data;
}

export const KEY = '6f1c2a7e-3d4b-4c5a-9e8f-0a1b2c3d4e5f'; // gitleaks:allow (an idempotency key, not a secret)

// next/navigation
export class Redirect extends Error {
  readonly target: string;
  constructor(target: string) {
    super(`NEXT_REDIRECT ${target}`);
    this.target = target;
  }
}
export class Forbidden extends Error {}
export function redirect(target: string): never {
  throw new Redirect(target);
}
export function forbidden(): never {
  throw new Forbidden();
}

/** What an action redirected to, or a failure if it returned instead. */
export async function redirectOf(promise: Promise<unknown>): Promise<string> {
  try {
    const value = await promise;
    throw new Error(`expected a redirect, got ${JSON.stringify(value)}`);
  } catch (error) {
    if (error instanceof Redirect) return error.target;
    throw error;
  }
}

// next/cache
export const revalidatePath = vi.fn((path: string) => {
  request.revalidated.push(path);
});

// next/headers
export async function cookies() {
  return {
    get: (name: string) =>
      request.cookies.has(name) ? { name, value: request.cookies.get(name)! } : undefined,
    set: (name: string, value: string) => {
      request.cookies.set(name, value);
    },
    delete: (name: string) => {
      request.cookies.delete(name);
    },
  };
}
export async function headers() {
  return { get: () => null };
}

// @/lib/auth/current
export async function assertSameOrigin(): Promise<void> {
  if (request.crossOrigin) throw new Error('Cross-origin request rejected');
}
export async function authorize(
  capability: Capability,
): Promise<{ ok: true; principal: Principal } | { ok: false; status: 401 | 403 }> {
  if (!request.principal) return { ok: false, status: 401 };
  if (!can(request.principal, capability)) return { ok: false, status: 403 };
  return { ok: true, principal: request.principal };
}
export async function requireUser(returnTo?: string): Promise<Principal> {
  if (!request.principal) redirect(returnTo ? `/login?next=${returnTo}` : '/login');
  return request.principal;
}
export async function requestMeta() {
  return { ipAddress: '100.64.0.9', userAgent: 'test' };
}

// @/lib/shops/current
export async function sessionShops(): Promise<{
  shop: Shop | null;
  shops: Shop[];
  everyShop: Shop[];
}> {
  return {
    shop: request.shop,
    shops: request.shops,
    everyShop: request.everyShop ?? request.shops,
  };
}
export async function shopForForm(
  formData: FormData,
): Promise<{ ok: true; shop: Shop } | { ok: false; error: string }> {
  if (!request.shop) return { ok: false, error: 'Choose the shop you are at before saving.' };
  const error = shopMismatch(
    formData.get('shopId'),
    request.shop,
    request.everyShop ?? request.shops,
    request.shops,
  );
  return error ? { ok: false, error } : { ok: true, shop: request.shop };
}
