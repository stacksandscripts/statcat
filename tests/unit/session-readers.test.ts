import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal, Role } from '@/lib/auth/authorize';

/**
 * The request-scoped readers every page, route and action starts with:
 * lib/auth/current.ts (who is asking) and lib/shops/current.ts (which shop).
 *
 * Next's request APIs and the database lookups are replaced with stand-ins, so
 * each rule is tested on its own: who is sent to sign in, who gets a 403, who
 * must change their password first, and which saves are refused for want of a
 * shop.
 */

const request = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  headers: new Map<string, string>(),
  principal: null as Principal | null,
  shops: [] as { id: number; name: string }[],
  chosen: null as number | null,
  /** The shops the session's account works in (migration 0018). */
  access: { allShops: true, shopIds: [] as number[] },
  setupNeeded: false,
}));

class Redirect extends Error {
  readonly target: string;
  constructor(target: string) {
    super(`redirect ${target}`);
    this.target = target;
  }
}
class Forbidden extends Error {}

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'statcat_session' && request.cookie ? { value: request.cookie } : undefined,
  }),
  headers: async () => ({ get: (name: string) => request.headers.get(name) ?? null }),
}));
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Redirect(target);
  },
  forbidden: () => {
    throw new Forbidden();
  },
}));
vi.mock('@/lib/auth/session', async (original) => ({
  ...(await original<typeof import('@/lib/auth/session')>()),
  SESSION_COOKIE: 'statcat_session',
}));
vi.mock('@/lib/auth/service', () => ({
  resolveSession: async (token: string | undefined) => (token ? request.principal : null),
}));
vi.mock('@/lib/setup/first-run', () => ({
  isSetupNeeded: async () => request.setupNeeded,
}));
vi.mock('@/lib/shops/shops', async (original) => ({
  ...(await original<typeof import('@/lib/shops/shops')>()),
  listShops: async () => request.shops,
  sessionShopChoice: async (token: string | undefined) =>
    token ? { userId: '00000000-0000-0000-0000-000000000001', shopId: request.chosen } : null,
}));
vi.mock('@/lib/shops/access', async (original) => ({
  ...(await original<typeof import('@/lib/shops/access')>()),
  shopAccessFor: async () => request.access,
}));

const auth = await import('@/lib/auth/current');
const shops = await import('@/lib/shops/current');

function signIn(role: Role, mustChangePassword = false): Principal {
  request.cookie = 'token';
  request.principal = {
    id: '00000000-0000-0000-0000-000000000001',
    email: 'someone@example.test',
    displayName: null,
    role,
    status: 'active',
    mustChangePassword,
  };
  return request.principal;
}

async function thrown(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a throw');
    },
    (error: unknown) => error,
  );
}

const NORTH = { id: 1, name: 'North' };
const SOUTH = { id: 2, name: 'South' };

beforeEach(() => {
  request.cookie = undefined;
  request.headers = new Map();
  request.principal = null;
  request.shops = [NORTH, SOUTH];
  request.chosen = null;
  request.access = { allShops: true, shopIds: [] };
  request.setupNeeded = false;
});

describe('currentUser', () => {
  it('is nobody without a session cookie', async () => {
    expect(await auth.currentUser()).toBeNull();
  });

  it('is whoever the cookie resolves to', async () => {
    const principal = signIn('member');
    expect(await auth.currentUser()).toBe(principal);
  });
});

describe('requireUser', () => {
  it('sends an anonymous visitor to sign in, remembering where they were headed', async () => {
    const error = await thrown(auth.requireUser('/days/2090-01-01?x=1'));
    expect(error).toBeInstanceOf(Redirect);
    expect((error as Redirect).target).toBe('/login?next=%2Fdays%2F2090-01-01%3Fx%3D1');
  });

  it('sends an anonymous visitor to plain sign in when no destination is given', async () => {
    expect(((await thrown(auth.requireUser())) as Redirect).target).toBe('/login');
  });

  it('sends everyone to first-run setup while the install has no accounts', async () => {
    request.setupNeeded = true;
    expect(((await thrown(auth.requireUser('/days/2090-01-01'))) as Redirect).target).toBe(
      '/welcome',
    );
    expect(((await thrown(auth.requireCapability('settings:edit'))) as Redirect).target).toBe(
      '/welcome',
    );
  });

  it('sends someone who must change their password to do that first', async () => {
    signIn('member', true);
    expect(((await thrown(auth.requireUser('/'))) as Redirect).target).toBe('/account/password');
  });

  it('lets the password page itself through, so it does not redirect to itself', async () => {
    const principal = signIn('member', true);
    expect(await auth.requireUser('/account/password', { skipPasswordGate: true })).toBe(principal);
  });

  it('returns the principal of an ordinary session', async () => {
    const principal = signIn('admin');
    expect(await auth.requireUser('/')).toBe(principal);
  });

  it('sends a role that must use two steps to set it up before anything else', async () => {
    signIn('owner');
    request.principal = { ...request.principal!, mustSetUpTwoStep: true };
    expect(((await thrown(auth.requireUser('/'))) as Redirect).target).toBe('/account/security');
    expect(await auth.requireUser('/account/security', { skipTwoStepGate: true })).toBe(
      request.principal,
    );
  });

  it('asks for the password change first, and its page skips both gates', async () => {
    signIn('owner', true);
    request.principal = { ...request.principal!, mustSetUpTwoStep: true };
    expect(
      ((await thrown(auth.requireUser('/account/security', { skipTwoStepGate: true }))) as Redirect)
        .target,
    ).toBe('/account/password');
    expect(
      await auth.requireUser('/account/password', {
        skipPasswordGate: true,
        skipTwoStepGate: true,
      }),
    ).toBe(request.principal);
  });
});

describe('requireCapability', () => {
  it('gives a signed-in person without the capability a 403', async () => {
    signIn('member');
    expect(await thrown(auth.requireCapability('period:close'))).toBeInstanceOf(Forbidden);
  });

  it('returns the principal when the capability is held', async () => {
    const principal = signIn('admin');
    expect(await auth.requireCapability('period:close')).toBe(principal);
  });

  it('sends an anonymous visitor to sign in rather than a 403', async () => {
    expect(await thrown(auth.requireCapability('period:close', '/periods'))).toBeInstanceOf(
      Redirect,
    );
  });
});

describe('authorize', () => {
  it('answers 401 for nobody, 403 for the wrong role, and the principal otherwise', async () => {
    expect(await auth.authorize('revenue:read')).toEqual({ ok: false, status: 401 });
    signIn('member');
    expect(await auth.authorize('users:manage')).toEqual({ ok: false, status: 403 });
    const principal = signIn('owner');
    expect(await auth.authorize('users:manage')).toEqual({ ok: true, principal });
  });

  it('refuses everything while a password must be changed, not only the pages', async () => {
    // The pages redirect to the change-password form, but an action or an
    // export posted directly used to go through with the old password.
    signIn('owner', true);
    expect(await auth.authorize('revenue:read')).toEqual({ ok: false, status: 403 });
    expect(await auth.authorize('users:manage')).toEqual({ ok: false, status: 403 });
  });

  it('refuses everything while two-step sign-in must be set up', async () => {
    signIn('owner');
    request.principal = { ...request.principal!, mustSetUpTwoStep: true };
    expect(await auth.authorize('revenue:read')).toEqual({ ok: false, status: 403 });
  });
});

describe('requestMeta', () => {
  it('takes the address our proxy appended, not one the client wrote, and bounds the agent', async () => {
    // The client sent "203.0.113.9" itself; Tailscale Serve appended the peer
    // it actually received the request from.
    request.headers.set('x-forwarded-for', ' 203.0.113.9 , 100.64.0.7');
    request.headers.set('user-agent', 'a'.repeat(600));
    const meta = await auth.requestMeta();
    expect(meta.ipAddress).toBe('100.64.0.7');
    expect(meta.userAgent).toHaveLength(512);
  });

  it('believes no address that is not an address', async () => {
    request.headers.set('x-forwarded-for', 'x'.repeat(300));
    expect((await auth.requestMeta()).ipAddress).toBeUndefined();
  });

  it('leaves both out when the headers are absent', async () => {
    expect(await auth.requestMeta()).toEqual({ ipAddress: undefined, userAgent: undefined });
  });
});

describe('assertSameOrigin', () => {
  it('allows a post with no Origin header, as same-origin forms may send', async () => {
    await expect(auth.assertSameOrigin()).resolves.toBeUndefined();
  });

  it('allows a post whose Origin matches the host', async () => {
    request.headers.set('origin', 'https://statcat.example.test');
    request.headers.set('host', 'statcat.example.test');
    await expect(auth.assertSameOrigin()).resolves.toBeUndefined();
  });

  it('rejects a post from another origin, or with no host to compare', async () => {
    request.headers.set('origin', 'https://elsewhere.example.test');
    request.headers.set('host', 'statcat.example.test');
    await expect(auth.assertSameOrigin()).rejects.toThrow('Cross-origin request rejected');
    request.headers.delete('host');
    await expect(auth.assertSameOrigin()).rejects.toThrow('Cross-origin request rejected');
  });
});

describe('the current shop', () => {
  it('is the chosen one, with the list beside it', async () => {
    request.cookie = 'token';
    request.chosen = SOUTH.id;
    expect(await shops.currentShops()).toEqual({
      shop: SOUTH,
      shops: [NORTH, SOUTH],
      everyShop: [NORTH, SOUTH],
    });
    expect(await shops.currentShop()).toEqual(SOUTH);
  });

  it('offers only the shops the account works in, and names every shop beside them', async () => {
    request.cookie = 'token';
    request.access = { allShops: false, shopIds: [NORTH.id] };
    // Its only shop needs no choosing.
    expect(await shops.currentShops()).toEqual({
      shop: NORTH,
      shops: [NORTH],
      everyShop: [NORTH, SOUTH],
    });
  });

  it('does not keep a session in a shop the account no longer works in', async () => {
    request.cookie = 'token';
    request.chosen = SOUTH.id;
    request.access = { allShops: false, shopIds: [NORTH.id] };
    expect(await shops.currentShop()).toEqual(NORTH);
  });

  it('sends an account that works in no shop to the change-shop page', async () => {
    request.cookie = 'token';
    request.access = { allShops: false, shopIds: [] };
    const error = await thrown(shops.currentShops());
    expect((error as Redirect).target).toBe(shops.CHOOSE_SHOP_PATH);
  });

  it('is the only shop when there is just one, chosen or not', async () => {
    request.cookie = 'token';
    request.shops = [NORTH];
    expect(await shops.currentShop()).toEqual(NORTH);
  });

  it('sends a session that has not chosen to choose, before anything is read', async () => {
    request.cookie = 'token';
    const error = await thrown(shops.currentShops());
    expect((error as Redirect).target).toBe(shops.CHOOSE_SHOP_PATH);
  });

  it('sends a business with no shop yet to the change-shop page, rather than failing', async () => {
    request.cookie = 'token';
    request.shops = [];
    const error = await thrown(shops.currentShops());
    expect((error as Redirect).target).toBe(shops.CHOOSE_SHOP_PATH);
  });

  it('refuses a save, without failing, when the business has no shop yet', async () => {
    request.cookie = 'token';
    request.shops = [];
    const data = new FormData();
    data.set('shopId', '1');
    expect((await shops.shopForForm(data)).ok).toBe(false);
  });
});

describe('shopForForm', () => {
  function form(shopId?: string): FormData {
    const data = new FormData();
    if (shopId !== undefined) data.set('shopId', shopId);
    return data;
  }

  it('refuses a save when the session has no shop, without redirecting', async () => {
    const result = await shops.shopForForm(form('1'));
    expect(result).toEqual({
      ok: false,
      error: expect.stringMatching(/^No shop is chosen, so nothing was saved/),
    });
  });

  it('refuses a form opened for the other shop', async () => {
    request.cookie = 'token';
    request.chosen = SOUTH.id;
    const result = await shops.shopForForm(form(String(NORTH.id)));
    expect(result).toEqual({ ok: false, error: expect.stringContaining('opened for North') });
  });

  it('refuses a form that does not say which shop it was for', async () => {
    request.cookie = 'token';
    request.chosen = SOUTH.id;
    expect((await shops.shopForForm(form())).ok).toBe(false);
  });

  it('accepts a form for the current shop', async () => {
    request.cookie = 'token';
    request.chosen = SOUTH.id;
    expect(await shops.shopForForm(form(String(SOUTH.id)))).toEqual({ ok: true, shop: SOUTH });
  });
});
