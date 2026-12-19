import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '@/lib/auth/session';
import { form, NORTH, redirectOf, request, reset, signIn, SOUTH } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('next/headers', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/auth/service', () => ({
  login: vi.fn(),
  logout: vi.fn(),
  endSession: vi.fn(),
  changeOwnPassword: vi.fn(),
  resolveSetupToken: vi.fn(),
  redeemSetupToken: vi.fn(),
  setPassword: vi.fn(),
  issueSetupToken: vi.fn(),
}));
vi.mock('@/lib/auth/administration', () => ({
  createAccount: vi.fn(),
  revokeSession: vi.fn(),
  setUserRole: vi.fn(),
  setUserStatus: vi.fn(),
  setAccountShops: vi.fn(),
}));
// The names a password must not be: the business's and its shops'.
vi.mock('@/lib/auth/password-words', () => ({
  localPasswordWords: vi.fn(async () => ['Lantern Supply Co', 'North', 'South']),
}));
vi.mock('@/lib/shops/shops', async (original) => ({
  ...(await original<typeof import('@/lib/shops/shops')>()),
  listShops: vi.fn(async () => [NORTH, SOUTH]),
  sessionShopChoice: vi.fn(async () => null),
  startSessionIn: vi.fn(async () => true),
}));
// Which shops an account works at.
vi.mock('@/lib/shops/access', async (original) => ({
  ...(await original<typeof import('@/lib/shops/access')>()),
  shopAccessFor: vi.fn(async () => ({ allShops: true, shopIds: [] })),
}));

const service = await import('@/lib/auth/service');
const admin = await import('@/lib/auth/administration');
const authErrors = await import('@/lib/auth/errors');
const { listShops, sessionShopChoice, startSessionIn } = await import('@/lib/shops/shops');
const { shopAccessFor } = await import('@/lib/shops/access');
const { chooseShopAction } = await import('@/app/login/shop/actions');
const { loginAction, logoutAction } = await import('@/app/login/actions');
const { changePasswordAction } = await import('@/app/account/password/actions');
const { completeSetupAction } = await import('@/app/setup/[token]/actions');
const { changeShopAction } = await import('@/app/shop/actions');
const users = await import('@/app/users/actions');

/**
 * Signing in and out, setting and changing a password, changing shop, and
 * administering accounts. The service and database functions are stand-ins
 * (they are tested against the database in tests/integration); these prove
 * what each action refuses before reaching them, and what it does with the
 * answer.
 *
 * Every password here is generated per run: none is written down.
 */

const PRIOR = {};
const password = () => `pw-${randomUUID()}`;
const USER_ID = '00000000-0000-4000-8000-000000000002';

beforeEach(() => {
  reset();
  vi.clearAllMocks();
  vi.mocked(listShops).mockResolvedValue([NORTH, SOUTH]);
  vi.mocked(shopAccessFor).mockResolvedValue({ allShops: true, shopIds: [] });
  vi.mocked(sessionShopChoice).mockResolvedValue(null);
  vi.mocked(startSessionIn).mockResolvedValue(true);
});

describe('loginAction', () => {
  const valid = (extra: Record<string, string> = {}) =>
    form({ email: ' someone@example.test ', password: password(), ...extra });
  const signsIn = () =>
    vi.mocked(service.login).mockResolvedValueOnce({
      ok: true,
      token: 'tok',
      principal: { id: USER_ID },
    } as never);

  // The shop is asked after the password, on a page of its own.
  it('signs in without a shop, then asks which of two, keeping where they were headed', async () => {
    signsIn();
    const target = await redirectOf(loginAction(PRIOR, valid({ next: '/reports?x=1' })));
    expect(target).toBe('/login/shop?next=%2Freports%3Fx%3D1');
    expect(vi.mocked(service.login).mock.calls[0]![0]).toBe('someone@example.test');
    expect(vi.mocked(service.login).mock.calls[0]).toHaveLength(3);
    expect(request.cookies.get(SESSION_COOKIE)).toBe('tok');
  });

  it('ignores a shop sent with the form', async () => {
    signsIn();
    await redirectOf(loginAction(PRIOR, valid({ shop: '2' })));
    expect(vi.mocked(service.login).mock.calls[0]).toHaveLength(3);
  });

  it('goes straight where they were headed, in their shop, with one shop to work at', async () => {
    vi.mocked(shopAccessFor).mockResolvedValueOnce({ allShops: false, shopIds: [NORTH.id] });
    signsIn();
    expect(await redirectOf(loginAction(PRIOR, valid({ next: '/reports?x=1' })))).toBe(
      '/reports?x=1',
    );
    expect(startSessionIn).toHaveBeenCalledWith('tok', USER_ID, NORTH.id);
  });

  it('does not count a retired shop as a choice', async () => {
    vi.mocked(listShops).mockResolvedValue([NORTH, { ...SOUTH, retired: true }]);
    signsIn();
    expect(await redirectOf(loginAction(PRIOR, valid()))).toBe('/');
  });

  it('never sends anyone off this site after signing in', async () => {
    signsIn();
    expect(await redirectOf(loginAction(PRIOR, valid({ next: '//evil.example' })))).toBe(
      '/login/shop',
    );
    vi.mocked(shopAccessFor).mockResolvedValueOnce({ allShops: false, shopIds: [NORTH.id] });
    signsIn();
    expect(await redirectOf(loginAction(PRIOR, valid({ next: '//evil.example' })))).toBe('/');
  });

  it('asks for both fields, and refuses oversized ones without checking them', async () => {
    expect(await loginAction(PRIOR, form({ email: '', password: '' }))).toEqual({
      error: 'Enter your email address and password.',
    });
    expect(await loginAction(PRIOR, valid({ password: 'x'.repeat(257) }))).toEqual({
      error: 'Email address or password is incorrect.',
    });
    expect(await loginAction(PRIOR, valid({ email: `${'a'.repeat(320)}@x` }))).toEqual({
      error: 'Email address or password is incorrect.',
    });
    expect(service.login).not.toHaveBeenCalled();
  });

  it('passes a refusal on in the shared wording', async () => {
    vi.mocked(service.login).mockResolvedValueOnce({ ok: false, reason: 'inactive' });
    expect(await loginAction(PRIOR, valid())).toEqual({
      error: 'This account is no longer active.',
    });
    expect(request.cookies.size).toBe(0);
  });

  it('is rejected outright from another site', async () => {
    request.crossOrigin = true;
    await expect(loginAction(PRIOR, valid())).rejects.toThrow('Cross-origin');
  });
});

describe('chooseShopAction', () => {
  const choose = (fields: Record<string, string>) => form(fields);
  const newSession = () => {
    const me = signIn('member');
    request.cookies.set(SESSION_COOKIE, 'tok');
    vi.mocked(sessionShopChoice).mockResolvedValue({ userId: me.id, shopId: null });
    return me;
  };

  it('puts the new session in the shop chosen, without the password, and goes on', async () => {
    const me = newSession();
    expect(await redirectOf(chooseShopAction(PRIOR, choose({ shop: '2', next: '/days' })))).toBe(
      '/days',
    );
    expect(startSessionIn).toHaveBeenCalledWith('tok', me.id, SOUTH.id);
    expect(service.login).not.toHaveBeenCalled();
  });

  it('asks again when no shop was chosen', async () => {
    newSession();
    expect(await chooseShopAction(PRIOR, choose({}))).toEqual({
      error: 'Choose the shop you are at.',
    });
    expect(startSessionIn).not.toHaveBeenCalled();
  });

  it('refuses a shop the account does not work at, and says so', async () => {
    vi.mocked(listShops).mockResolvedValue([
      NORTH,
      SOUTH,
      { id: 3, name: 'East', tone: 3, retired: false },
    ]);
    vi.mocked(shopAccessFor).mockResolvedValue({ allShops: false, shopIds: [NORTH.id, 3] });
    newSession();
    expect(await chooseShopAction(PRIOR, choose({ shop: '2' }))).toEqual({
      error:
        'You are not set up to work at South. Choose a shop you work at, or ask the owner to add this one to your account.',
    });
    expect(startSessionIn).not.toHaveBeenCalled();
  });

  it('does not offer a retired shop', async () => {
    vi.mocked(listShops).mockResolvedValue([
      NORTH,
      SOUTH,
      { id: 3, name: 'East', tone: 3, retired: true },
    ]);
    newSession();
    expect(await chooseShopAction(PRIOR, choose({ shop: '3' }))).toEqual({
      error: 'Choose the shop you are at.',
    });
  });

  it('never moves a session that has already chosen: that takes the password', async () => {
    const me = signIn('member');
    request.cookies.set(SESSION_COOKIE, 'tok');
    vi.mocked(sessionShopChoice).mockResolvedValue({ userId: me.id, shopId: NORTH.id });
    expect(await redirectOf(chooseShopAction(PRIOR, choose({ shop: '2' })))).toBe('/');
    expect(startSessionIn).not.toHaveBeenCalled();
  });

  it('never sends anyone off this site', async () => {
    newSession();
    expect(
      await redirectOf(chooseShopAction(PRIOR, choose({ shop: '1', next: '//evil.example' }))),
    ).toBe('/');
  });

  it('is rejected outright from another site', async () => {
    newSession();
    request.crossOrigin = true;
    await expect(chooseShopAction(PRIOR, choose({ shop: '1' }))).rejects.toThrow('Cross-origin');
  });
});

describe('logoutAction', () => {
  it('ends the session, clears the cookie and goes to sign in', async () => {
    request.cookies.set(SESSION_COOKIE, 'tok');
    expect(await redirectOf(logoutAction())).toBe('/login');
    expect(vi.mocked(service.logout).mock.calls[0]![0]).toBe('tok');
    expect(request.cookies.has(SESSION_COOKIE)).toBe(false);
  });
});

describe('changePasswordAction', () => {
  function change(current: string, next: string, confirm = next) {
    return form({ currentPassword: current, newPassword: next, confirmPassword: confirm });
  }

  it('changes the password, signs out, and says so on the sign-in page', async () => {
    const me = signIn('member', { mustChangePassword: true });
    request.cookies.set(SESSION_COOKIE, 'tok');
    vi.mocked(service.changeOwnPassword).mockResolvedValueOnce('changed');
    const current = password();
    const next = password();
    expect(await redirectOf(changePasswordAction(PRIOR, change(current, next)))).toBe(
      '/login?changed=1',
    );
    expect(vi.mocked(service.changeOwnPassword).mock.calls[0]!.slice(0, 3)).toEqual([
      me.id,
      current,
      next,
    ]);
    expect(request.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('refuses before checking anything it can tell is wrong', async () => {
    signIn('member');
    const same = password();
    expect(await changePasswordAction(PRIOR, change('', password()))).toEqual({
      error: 'Fill in your current password and the new one twice.',
    });
    expect(await changePasswordAction(PRIOR, change('x'.repeat(257), password()))).toEqual({
      error: 'Your current password is incorrect.',
    });
    expect(await changePasswordAction(PRIOR, change(password(), password(), password()))).toEqual({
      error: 'The new passwords do not match.',
    });
    expect(await changePasswordAction(PRIOR, change(same, same))).toEqual({
      error: 'The new password must be different from the current one.',
    });
    expect(await changePasswordAction(PRIOR, change(password(), 'short'))).toEqual({
      error: 'Password must be at least 12 characters.',
    });
    expect(service.changeOwnPassword).not.toHaveBeenCalled();
  });

  it('says the current password is wrong when the service does', async () => {
    signIn('member');
    vi.mocked(service.changeOwnPassword).mockResolvedValueOnce('incorrect');
    expect(await changePasswordAction(PRIOR, change(password(), password()))).toEqual({
      error: 'Your current password is incorrect.',
    });
  });

  it('says to wait once wrong passwords have locked the account', async () => {
    signIn('member');
    vi.mocked(service.changeOwnPassword).mockResolvedValueOnce('locked');
    expect(await changePasswordAction(PRIOR, change(password(), password()))).toEqual({
      error: 'Too many wrong passwords. Wait 15 minutes, then try again.',
    });
  });

  it('sends a signed-out visitor to sign in', async () => {
    expect(await redirectOf(changePasswordAction(PRIOR, change('a', 'b')))).toMatch(/^\/login/);
  });
});

describe('completeSetupAction', () => {
  function setup(next: string, confirm = next, token = 'setup-token') {
    return form({ token, password: next, confirmPassword: confirm });
  }

  it('sets the password from a valid link and sends them to sign in', async () => {
    vi.mocked(service.redeemSetupToken).mockResolvedValueOnce(true);
    const chosen = password();
    expect(await redirectOf(completeSetupAction(PRIOR, setup(chosen)))).toBe('/login?ready=1');
    expect(vi.mocked(service.redeemSetupToken).mock.calls[0]!.slice(0, 2)).toEqual([
      'setup-token',
      chosen,
    ]);
    // Never by account id: the link itself must be what the write matches.
    expect(service.setPassword).not.toHaveBeenCalled();
  });

  it('refuses an empty, mismatched or weak password before looking at the link', async () => {
    expect(await completeSetupAction(PRIOR, setup(''))).toEqual({ error: 'Choose a password.' });
    expect(await completeSetupAction(PRIOR, setup(password(), password()))).toEqual({
      error: 'The passwords do not match.',
    });
    expect(await completeSetupAction(PRIOR, setup('password1', 'password1'))).toEqual({
      error: 'Password must be at least 12 characters.',
    });
    expect(
      await completeSetupAction(PRIOR, setup('LanternSupplyCo2026', 'LanternSupplyCo2026')),
    ).toEqual({
      error: 'That password is the name of the business or a shop, which is too easy to guess.',
    });
    expect(service.redeemSetupToken).not.toHaveBeenCalled();
  });

  it('says only that a link is no longer valid', async () => {
    vi.mocked(service.redeemSetupToken).mockResolvedValueOnce(false);
    expect(await completeSetupAction(PRIOR, setup(password()))).toEqual({
      error: 'This link is no longer valid. Ask for a new one.',
    });
    expect(service.setPassword).not.toHaveBeenCalled();
  });
});

describe('changeShopAction', () => {
  it('signs in again to the other shop, replacing the old session', async () => {
    signIn('member');
    request.cookies.set(SESSION_COOKIE, 'old');
    vi.mocked(service.login).mockResolvedValueOnce({
      ok: true,
      token: 'new',
      principal: {},
    } as never);
    expect(
      await redirectOf(changeShopAction(PRIOR, form({ shop: '2', password: password() }))),
    ).toBe('/');
    expect(vi.mocked(service.login).mock.calls[0]![3]).toBe(SOUTH.id);
    expect(service.endSession).toHaveBeenCalledWith('old', 'changed shop');
    expect(request.cookies.get(SESSION_COOKIE)).toBe('new');
  });

  it('goes straight back when the shop chosen is the one already in use', async () => {
    signIn('member');
    expect(await redirectOf(changeShopAction(PRIOR, form({ shop: '1' })))).toBe('/');
    expect(service.login).not.toHaveBeenCalled();
  });

  it('offers a retired shop only to those who may correct its entries', async () => {
    const EAST = { id: 3, name: 'East', tone: 3, retired: true };
    request.shops = [NORTH, SOUTH, EAST];
    signIn('member');
    expect(await changeShopAction(PRIOR, form({ shop: '3', password: password() }))).toEqual({
      error: 'Choose the shop you are at.',
    });
    expect(service.login).not.toHaveBeenCalled();

    signIn('admin');
    vi.mocked(service.login).mockResolvedValueOnce({
      ok: true,
      token: 'new',
      principal: {},
    } as never);
    expect(
      await redirectOf(changeShopAction(PRIOR, form({ shop: '3', password: password() }))),
    ).toBe('/');
    expect(vi.mocked(service.login).mock.calls[0]![3]).toBe(EAST.id);
  });

  // A change-shop page left open while the owner took the other shop away.
  // With one shop left, the choice used to fall to that shop, the one already
  // in use, and the form went home as if it had worked.
  it('refuses a shop the account no longer works at, rather than staying put silently', async () => {
    signIn('admin');
    request.everyShop = [NORTH, SOUTH];
    request.shops = [NORTH];
    expect(await changeShopAction(PRIOR, form({ shop: '2', password: password() }))).toEqual({
      error:
        'You are not set up to work at South. Choose a shop you work at, or ask the owner to add this one to your account.',
    });
    expect(service.login).not.toHaveBeenCalled();
  });

  it('asks for a shop and a password, and says when the password is wrong', async () => {
    signIn('member');
    expect(await changeShopAction(PRIOR, form({ shop: '9' }))).toEqual({
      error: 'Choose the shop you are at.',
    });
    expect(await changeShopAction(PRIOR, form({ shop: '2', password: '' }))).toEqual({
      error: 'Your password is incorrect.',
    });
    vi.mocked(service.login).mockResolvedValueOnce({ ok: false, reason: 'invalid_credentials' });
    expect(await changeShopAction(PRIOR, form({ shop: '2', password: password() }))).toEqual({
      error: 'Your password is incorrect.',
    });
    vi.mocked(service.login).mockResolvedValueOnce({ ok: false, reason: 'locked' });
    expect(
      (await changeShopAction(PRIOR, form({ shop: '2', password: password() }))).error,
    ).toMatch(/^Too many failed attempts/);
  });
});

describe('account administration', () => {
  it('invites an account for the owner and shows its one-time link', async () => {
    const owner = signIn('owner');
    vi.mocked(admin.createAccount).mockResolvedValueOnce({ token: 'abc' } as never);
    const result = await users.inviteAction(
      PRIOR,
      form({ email: 'new@example.test', role: 'member', displayName: '', shops: ['2', '1'] }),
    );
    expect(result).toEqual({ link: expect.stringContaining('abc'), linkFor: 'new@example.test' });
    expect(vi.mocked(admin.createAccount).mock.calls[0]!.slice(0, 2)).toEqual([
      owner,
      {
        email: 'new@example.test',
        role: 'member',
        displayName: null,
        shops: { allShops: false, shopIds: [2, 1] },
      },
    ]);
    expect(request.revalidated).toEqual(['/users']);
  });

  it('asks which shops anyone but an owner works at, and gives an owner every shop', async () => {
    signIn('owner');
    const none = form({ email: 'new@example.test', role: 'admin', displayName: '' });
    expect((await users.inviteAction(PRIOR, none)).fieldErrors).toEqual({
      shops: 'Choose the shops they work at, or every shop.',
    });
    expect(admin.createAccount).not.toHaveBeenCalled();

    vi.mocked(admin.createAccount).mockResolvedValue({ token: 'abc' } as never);
    const owner = form({ email: 'boss@example.test', role: 'owner', displayName: '' });
    await users.inviteAction(PRIOR, owner);
    const every = form({
      email: 'all@example.test',
      role: 'member',
      displayName: '',
      allShops: 'on',
    });
    await users.inviteAction(PRIOR, every);
    expect(vi.mocked(admin.createAccount).mock.calls.map((call) => call[1].shops)).toEqual([
      { allShops: true, shopIds: [] },
      { allShops: true, shopIds: [] },
    ]);
  });

  it('changes the shops someone works at for the owner alone', async () => {
    const userId = '3f0c9a52-6d1e-4b7a-9c2d-1e5f7a8b9c0d';
    signIn('admin');
    expect((await users.shopsAction(PRIOR, form({ userId, shops: '1' }))).error).toBe(
      'Only the owner can change which shops someone works at.',
    );
    const owner = signIn('owner');
    const empty = form({ userId });
    expect((await users.shopsAction(PRIOR, empty)).fieldErrors).toEqual({
      shops: 'Choose the shops they work at, or every shop.',
    });
    expect((await users.shopsAction(PRIOR, form({ userId, shops: '2' }))).notice).toMatch(
      /^Shops saved/,
    );
    expect(vi.mocked(admin.setAccountShops).mock.calls).toEqual([
      [owner, userId, { allShops: false, shopIds: [2] }],
    ]);
  });

  it('keeps inviting, linking and promoting for the owner alone', async () => {
    signIn('admin');
    expect((await users.inviteAction(PRIOR, form({}))).error).toBe(
      'Only the owner can add an account.',
    );
    expect((await users.resetLinkAction(PRIOR, form({}))).error).toBe(
      'Only the owner can issue a link.',
    );
    expect((await users.roleAction(PRIOR, form({}))).error).toBe(
      'Only the owner can change a role.',
    );
    expect(admin.createAccount).not.toHaveBeenCalled();
  });

  it('refuses a malformed address and explains a duplicate', async () => {
    signIn('owner');
    expect(
      (await users.inviteAction(PRIOR, form({ email: 'nope', role: 'member' }))).fieldErrors?.email,
    ).toBe('Enter a valid email address.');
    vi.mocked(admin.createAccount).mockRejectedValueOnce(new authErrors.DuplicateEmailError());
    expect(
      (
        await users.inviteAction(
          PRIOR,
          form({ email: 'a@example.test', role: 'member', allShops: 'on' }),
        )
      ).error,
    ).toMatch(/it may be suspended/);
  });

  it('issues a fresh link for an existing account', async () => {
    signIn('owner');
    vi.mocked(service.issueSetupToken).mockResolvedValueOnce({ token: 'xyz' } as never);
    expect(
      await users.resetLinkAction(PRIOR, form({ userId: USER_ID, email: 'a@example.test' })),
    ).toEqual({ link: expect.stringContaining('xyz'), linkFor: 'a@example.test' });
    expect((await users.resetLinkAction(PRIOR, form({ userId: 'x' }))).fieldErrors).toBeDefined();
    vi.mocked(service.issueSetupToken).mockRejectedValueOnce(new authErrors.AccountNotFoundError());
    expect((await users.resetLinkAction(PRIOR, form({ userId: USER_ID }))).error).toMatch(
      /Reload the page\.$/,
    );
  });

  it('changes a role, and passes on the last-owner refusal', async () => {
    const owner = signIn('owner');
    expect(await users.roleAction(PRIOR, form({ userId: USER_ID, role: 'admin' }))).toEqual({
      notice: 'Role changed.',
    });
    expect(admin.setUserRole).toHaveBeenCalledWith(owner, USER_ID, 'admin');
    vi.mocked(admin.setUserRole).mockRejectedValueOnce(new authErrors.LastOwnerError());
    expect((await users.roleAction(PRIOR, form({ userId: USER_ID, role: 'member' }))).error).toBe(
      new authErrors.LastOwnerError().message,
    );
    expect(
      (await users.roleAction(PRIOR, form({ userId: USER_ID, role: 'god' }))).fieldErrors,
    ).toBeDefined();
  });

  it('lets an administrator suspend and restore, but not themselves', async () => {
    const me = signIn('admin');
    vi.mocked(admin.setUserStatus).mockResolvedValueOnce(2).mockResolvedValueOnce(0);
    expect(await users.statusAction(PRIOR, form({ userId: USER_ID, status: 'inactive' }))).toEqual({
      notice: 'Access suspended, and 2 sessions ended.',
    });
    expect(await users.statusAction(PRIOR, form({ userId: USER_ID, status: 'active' }))).toEqual({
      notice: 'Access restored.',
    });
    expect(await users.statusAction(PRIOR, form({ userId: me.id, status: 'inactive' }))).toEqual({
      error: 'You cannot suspend your own account.',
    });
    expect(
      (await users.statusAction(PRIOR, form({ userId: USER_ID, status: 'gone' }))).fieldErrors,
    ).toBeDefined();
  });

  it('passes on the database’s own wording when an administrator reaches too far', async () => {
    signIn('admin');
    vi.mocked(admin.setUserStatus).mockRejectedValueOnce(
      new authErrors.NotPermittedError('An administrator may not suspend an owner.'),
    );
    expect(await users.statusAction(PRIOR, form({ userId: USER_ID, status: 'inactive' }))).toEqual({
      error: 'An administrator may not suspend an owner.',
    });
    vi.mocked(admin.setUserStatus).mockRejectedValueOnce(new Error('boom'));
    await expect(
      users.statusAction(PRIOR, form({ userId: USER_ID, status: 'inactive' })),
    ).rejects.toThrow('boom');
  });

  it('ends one session, or says it had already ended', async () => {
    signIn('admin');
    vi.mocked(admin.revokeSession).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const valid = () => form({ userId: USER_ID, sessionId: '12' });
    expect(await users.revokeSessionAction(PRIOR, valid())).toEqual({ notice: 'Session ended.' });
    expect(await users.revokeSessionAction(PRIOR, valid())).toEqual({
      notice: 'That session had already ended.',
    });
    expect(
      (await users.revokeSessionAction(PRIOR, form({ userId: USER_ID, sessionId: '0' })))
        .fieldErrors,
    ).toBeDefined();
    vi.mocked(admin.revokeSession).mockRejectedValueOnce(new authErrors.AccountNotFoundError());
    expect((await users.revokeSessionAction(PRIOR, valid())).error).toMatch(/Reload the page/);
  });

  it('refuses suspending and ending sessions to a member', async () => {
    signIn('member');
    expect((await users.statusAction(PRIOR, form({}))).error).toBe(
      'Only an administrator or the owner can suspend or restore an account, so nothing was saved.',
    );
    expect((await users.revokeSessionAction(PRIOR, form({}))).error).toBe(
      'Only an administrator or the owner can sign someone out, so nothing was saved.',
    );
  });
});
