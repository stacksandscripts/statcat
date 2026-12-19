import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import process from 'node:process';
import { listSessions, listUsers } from '@/lib/auth/directory';
import { closeDatabase } from '@/lib/db/client';
import { deleteOrphanTestAudit } from './cleanup';

/**
 * The administration screen's read model.
 *
 * The assertions that matter most here are negative. This model exists partly
 * to keep credential material out of anything the screen renders, and a claim
 * like that is only worth what a test says about it — a stray column added
 * later would otherwise reach a page prop unnoticed.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
const created: string[] = [];

async function seed(options: {
  role?: 'member' | 'admin' | 'owner';
  status?: 'active' | 'inactive';
  password?: boolean;
  invite?: 'live' | 'expired' | 'none';
}): Promise<{ id: string; email: string }> {
  const { role = 'member', status = 'active', password = false, invite = 'none' } = options;
  const email = `dir-${randomUUID()}@authtest.local`;
  const tokenHash =
    invite === 'none' ? null : createHash('sha256').update(randomBytes(32)).digest('base64url');
  const expiry =
    invite === 'live'
      ? "now() + interval '1 hour'"
      : invite === 'expired'
        ? "now() - interval '1 hour'"
        : 'NULL';

  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, setup_token_hash, setup_token_expires_at)
     VALUES ($1, $2, $3, $4, $5, ${expiry})
     RETURNING id`,
    [email, role, status, password ? 'scrypt$1$1$1$c2FsdA$aGFzaA' : null, tokenHash],
  );
  const id = rows[0]!.id;
  created.push(id);
  return { id, email };
}

async function addSession(userId: string, options: { revoked?: boolean; expired?: boolean } = {}) {
  const { revoked = false, expired = false } = options;
  await owner.query(
    `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at,
                           absolute_expires_at, revoked_at, user_agent, ip_address)
     VALUES ($1, $2, now(), now(),
             ${expired ? "now() - interval '1 hour'" : "now() + interval '1 hour'"},
             now() + interval '7 days',
             ${revoked ? 'now()' : 'NULL'}, 'Test Browser', '100.64.0.1')`,
    [`hash-${randomUUID()}`, userId],
  );
}

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
});

afterEach(async () => {
  if (created.length === 0) return;
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [created]);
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

describe('listUsers', () => {
  it('never returns credential material', async () => {
    // The point of the read model. A column added to the query later would have
    // to get past this.
    const { id } = await seed({ password: true, invite: 'live' });
    const row = (await listUsers()).find((u) => u.id === id)!;

    expect(row).toBeDefined();
    expect(Object.keys(row)).not.toContain('password_hash');
    expect(Object.keys(row)).not.toContain('passwordHash');
    expect(Object.keys(row)).not.toContain('setup_token_hash');
    expect(Object.keys(row)).not.toContain('setupTokenHash');
    expect(JSON.stringify(row)).not.toContain('scrypt$');
  });

  it('reports whether an account has a password without exposing it', async () => {
    const withPassword = await seed({ password: true });
    const without = await seed({ password: false });
    const rows = await listUsers();

    expect(rows.find((u) => u.id === withPassword.id)!.hasPassword).toBe(true);
    expect(rows.find((u) => u.id === without.id)!.hasPassword).toBe(false);
  });

  it('shows an invitation as pending only while its link is still usable', async () => {
    const live = await seed({ invite: 'live' });
    const expired = await seed({ invite: 'expired' });
    const none = await seed({ invite: 'none' });
    const rows = await listUsers();

    expect(rows.find((u) => u.id === live.id)!.invitePending).toBe(true);
    // An expired link is not pending; it is nothing, and someone waiting on it
    // needs a new one.
    expect(rows.find((u) => u.id === expired.id)!.invitePending).toBe(false);
    expect(rows.find((u) => u.id === none.id)!.invitePending).toBe(false);
  });

  it('counts only sessions that are live', async () => {
    const { id } = await seed({ password: true });
    await addSession(id);
    await addSession(id, { revoked: true });
    await addSession(id, { expired: true });

    const row = (await listUsers()).find((u) => u.id === id)!;
    expect(row.activeSessions).toBe(1);
  });

  it('puts the people who can change things at the top', async () => {
    const ownerRow = await seed({ role: 'owner' });
    const adminRow = await seed({ role: 'admin' });
    const memberRow = await seed({ role: 'member' });

    const rows = await listUsers();
    const position = (id: string) => rows.findIndex((u) => u.id === id);

    expect(position(ownerRow.id)).toBeLessThan(position(adminRow.id));
    expect(position(adminRow.id)).toBeLessThan(position(memberRow.id));
  });

  it('includes suspended accounts, because they are what an administrator looks for', async () => {
    const { id } = await seed({ status: 'inactive' });
    const row = (await listUsers()).find((u) => u.id === id);
    expect(row?.status).toBe('inactive');
  });
});

describe('listSessions', () => {
  it('never returns the token hash', async () => {
    const { id } = await seed({ password: true });
    await addSession(id);

    const [session] = await listSessions(id);
    expect(session).toBeDefined();
    expect(Object.keys(session!)).not.toContain('token_hash');
    expect(Object.keys(session!)).not.toContain('tokenHash');
  });

  it('includes revoked sessions, since that is the history being asked about', async () => {
    // "This device signed in on Tuesday and was cut off on Thursday" is the
    // question someone asks after losing a phone.
    const { id } = await seed({ password: true });
    await addSession(id, { revoked: true });

    const sessions = await listSessions(id);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.revokedAt).toBeInstanceOf(Date);
  });

  it('carries the details that identify a device', async () => {
    const { id } = await seed({ password: true });
    await addSession(id);

    const [session] = await listSessions(id);
    expect(session!.userAgent).toBe('Test Browser');
    expect(session!.ipAddress).toBe('100.64.0.1');
  });

  it('returns nothing for an account that has never signed in', async () => {
    const { id } = await seed({});
    expect(await listSessions(id)).toEqual([]);
  });
});
