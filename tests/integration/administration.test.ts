import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import {
  createAccount,
  revokeSession,
  setUserRole,
  setUserStatus,
} from '@/lib/auth/administration';
import { DuplicateEmailError, NotPermittedError } from '@/lib/auth/errors';
import { resolveSetupToken } from '@/lib/auth/service';
import { INVITE_TTL_MS } from '@/lib/auth/setup-token';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import type { ShopAccess } from '@/lib/shops/access';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/** Every account here works in every shop (migration 0018). */
const EVERY_SHOP: ShopAccess = { allShops: true, shopIds: [] };

/**
 * The write half of account administration, through the service layer.
 *
 * These go through withActor, so they prove the whole path the screen uses:
 * the acting role reaching app.actor_role, the SECURITY DEFINER function
 * reading it, and the refusal coming back as a domain error rather than a
 * SQLSTATE. The database's own guards are covered separately in
 * account-administration.test.ts; what is under test here is the wiring.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
const created: string[] = [];

function actor(role: 'owner' | 'admin' | 'member'): Principal {
  return {
    id: randomUUID(),
    email: `${role}@authtest.local`,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

function newEmail(): string {
  return `made-${randomUUID()}@authtest.local`;
}

async function seedUser(role: 'member' | 'admin' | 'owner'): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [`seed-${randomUUID()}@authtest.local`, role],
  );
  const id = rows[0]!.id;
  created.push(id);
  return id;
}

async function addSession(userId: string): Promise<number> {
  const { rows } = await owner.query<{ id: number }>(
    `INSERT INTO sessions (token_hash, user_id, expires_at, absolute_expires_at)
     VALUES ($1, $2, now() + interval '1 hour', now() + interval '7 days')
     RETURNING id`,
    [`hash-${randomUUID()}`, userId],
  );
  return rows[0]!.id;
}

async function liveSessions(userId: string): Promise<number> {
  const { rows } = await owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
  return rows[0]!.n;
}

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
});

afterEach(async () => {
  if (created.length === 0) return;
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [created]);
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [created]);
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [created]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
    created.length = 0;
  }
});

afterAll(async () => {
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('createAccount', () => {
  it('creates the account and a link that actually opens it', async () => {
    // The two halves are one transaction on purpose: an account with no live
    // link is one nobody can sign into and nobody can see is broken.
    const result = await createAccount(
      actor('owner'),
      { email: newEmail(), role: 'member', displayName: 'A New Person', shops: EVERY_SHOP },
      INVITE_TTL_MS,
    );
    created.push(result.userId);

    const resolved = await resolveSetupToken(result.token);
    expect(resolved?.userId).toBe(result.userId);
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('leaves the account without a password, so nobody else chooses it', async () => {
    const result = await createAccount(
      actor('owner'),
      { email: newEmail(), role: 'admin', displayName: null, shops: EVERY_SHOP },
      INVITE_TTL_MS,
    );
    created.push(result.userId);

    const { rows } = await owner.query<{ password_hash: string | null; role: string }>(
      'SELECT password_hash, role FROM app_users WHERE id = $1',
      [result.userId],
    );
    expect(rows[0]!.password_hash).toBeNull();
    expect(rows[0]!.role).toBe('admin');
  });

  it('refuses an administrator, as a domain error rather than a SQLSTATE', async () => {
    await expect(
      createAccount(
        actor('admin'),
        { email: newEmail(), role: 'member', displayName: null, shops: EVERY_SHOP },
        INVITE_TTL_MS,
      ),
    ).rejects.toBeInstanceOf(NotPermittedError);
  });

  it('refuses a duplicate address', async () => {
    const email = newEmail();
    const first = await createAccount(
      actor('owner'),
      { email, role: 'member', displayName: null, shops: EVERY_SHOP },
      INVITE_TTL_MS,
    );
    created.push(first.userId);

    await expect(
      createAccount(
        actor('owner'),
        { email: email.toUpperCase(), role: 'member', displayName: null, shops: EVERY_SHOP },
        INVITE_TTL_MS,
      ),
    ).rejects.toBeInstanceOf(DuplicateEmailError);
  });

  it('writes nothing at all when it refuses', async () => {
    const email = newEmail();
    await expect(
      createAccount(
        actor('member'),
        { email, role: 'member', displayName: null, shops: EVERY_SHOP },
        INVITE_TTL_MS,
      ),
    ).rejects.toBeInstanceOf(NotPermittedError);

    const { rows } = await owner.query('SELECT 1 FROM app_users WHERE lower(email) = lower($1)', [
      email,
    ]);
    expect(rows).toHaveLength(0);
  });
});

describe('setUserRole', () => {
  it('lets an owner promote', async () => {
    const id = await seedUser('member');
    await setUserRole(actor('owner'), id, 'admin');

    const { rows } = await owner.query<{ role: string }>(
      'SELECT role FROM app_users WHERE id = $1',
      [id],
    );
    expect(rows[0]!.role).toBe('admin');
  });

  it('refuses an administrator', async () => {
    const id = await seedUser('member');
    await expect(setUserRole(actor('admin'), id, 'owner')).rejects.toBeInstanceOf(
      NotPermittedError,
    );
  });
});

describe('setUserStatus', () => {
  it('ends existing access when it suspends, not just future sign-ins', async () => {
    const id = await seedUser('member');
    await addSession(id);
    await addSession(id);

    const revoked = await setUserStatus(actor('admin'), id, 'inactive');

    expect(revoked).toBe(2);
    expect(await liveSessions(id)).toBe(0);
  });

  it('lets an administrator suspend a member but not an owner', async () => {
    const member = await seedUser('member');
    const ownerAccount = await seedUser('owner');

    await expect(setUserStatus(actor('admin'), member, 'inactive')).resolves.toBeDefined();
    await expect(setUserStatus(actor('admin'), ownerAccount, 'inactive')).rejects.toBeInstanceOf(
      NotPermittedError,
    );
  });

  it('restores an account without touching sessions', async () => {
    const id = await seedUser('member');
    await setUserStatus(actor('admin'), id, 'inactive');
    const revoked = await setUserStatus(actor('owner'), id, 'active');

    expect(revoked).toBe(0);
    const { rows } = await owner.query<{ status: string }>(
      'SELECT status FROM app_users WHERE id = $1',
      [id],
    );
    expect(rows[0]!.status).toBe('active');
  });

  it('does not let an administrator restore access the owner removed', async () => {
    // Second review. The owner suspends a departing administrator; a colluding
    // administrator used to be able to set the account back to active minutes
    // later, and the departed one signed in with the password they already had.
    const departing = await seedUser('admin');
    await setUserStatus(actor('owner'), departing, 'inactive');

    await expect(setUserStatus(actor('admin'), departing, 'active')).rejects.toBeInstanceOf(
      NotPermittedError,
    );
    const { rows } = await owner.query<{ status: string }>(
      'SELECT status FROM app_users WHERE id = $1',
      [departing],
    );
    expect(rows[0]!.status).toBe('inactive');
  });

  it('refuses in the database too, not only in the application', async () => {
    // The function itself decides; an administrator calling it directly is
    // refused with the same reason.
    const member = await seedUser('member');
    await setUserStatus(actor('owner'), member, 'inactive');
    await expect(setUserStatus(actor('admin'), member, 'active')).rejects.toThrow(
      /Only the owner may restore access/,
    );
  });

  it('still lets an administrator cut off another administrator', async () => {
    // Suspending is unchanged: a compromised administrator must be stoppable by
    // whoever notices first, not only by the owner.
    const other = await seedUser('admin');
    await expect(setUserStatus(actor('admin'), other, 'inactive')).resolves.toBeDefined();
  });
});

describe('revokeSession', () => {
  it('ends one session and leaves the rest alone', async () => {
    const id = await seedUser('member');
    const doomed = await addSession(id);
    await addSession(id);

    expect(await revokeSession(actor('admin'), id, doomed)).toBe(true);
    expect(await liveSessions(id)).toBe(1);
  });

  it('will not revoke a session belonging to someone else', async () => {
    // The id comes from a rendered page, so it is caller input. Scoping by user
    // means a stale or altered one cannot reach another account's session.
    const mine = await seedUser('member');
    const theirs = await seedUser('member');
    const theirSession = await addSession(theirs);

    expect(await revokeSession(actor('admin'), mine, theirSession)).toBe(false);
    expect(await liveSessions(theirs)).toBe(1);
  });

  it('reports an already-revoked session as nothing to do', async () => {
    const id = await seedUser('member');
    const session = await addSession(id);

    expect(await revokeSession(actor('admin'), id, session)).toBe(true);
    // Re-stamping would overwrite the original reason and time.
    expect(await revokeSession(actor('admin'), id, session)).toBe(false);
  });

  it("does not let an administrator end an owner's sessions", async () => {
    // Second review. An administrator refused permission to suspend the owner
    // could still end every one of the owner's sessions, as often as they liked.
    const ownerAccount = await seedUser('owner');
    const session = await addSession(ownerAccount);

    await expect(revokeSession(actor('admin'), ownerAccount, session)).rejects.toBeInstanceOf(
      NotPermittedError,
    );
    expect(await liveSessions(ownerAccount)).toBe(1);
  });

  it("lets the owner end an owner's session", async () => {
    const ownerAccount = await seedUser('owner');
    const session = await addSession(ownerAccount);
    expect(await revokeSession(actor('owner'), ownerAccount, session)).toBe(true);
  });
});
