import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { form, request, reset, signIn } from '../../unit/actions/harness';
import { scene, withoutTriggers } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/shops/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/features', () => import('../../unit/actions/harness'));

const actions = await import('@/app/settings/actions');
const route = await import('@/app/api/update/route');

/**
 * Updating from Settings, against the real database (migration 0055): the
 * owner's button adds a request, only for the release the machine found
 * (SC095, SC096), and ops/updater picks it up and writes how it went.
 *
 * ops/updater runs here for real, over an invented install in a temporary
 * folder: ops/update, systemctl and the mail are stand-ins that write down
 * what they were asked, because the real ones need Docker and /opt/statcat.
 */

const here = scene('Update');
const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const SHIMS = resolve('tests/fixtures/ops-shims');
const PRIOR = {};

let owner: Principal;
let admin: Principal;
let previousVersion: string | undefined;

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });

async function found(latest: string, canUpdate = true): Promise<void> {
  await here.owner.query(
    `INSERT INTO release_checks (current_version, latest_version, status, can_update)
     VALUES ('v1.0.0', $1, 'ok', $2)`,
    [latest, canUpdate],
  );
}

async function sweep(): Promise<void> {
  await withoutTriggers(here.owner, 'update_requests', () =>
    here.owner.query('DELETE FROM update_requests'),
  );
  await here.owner.query('DELETE FROM release_checks');
}

async function last() {
  const { rows } = await here.owner.query<{
    status: string;
    stage: string | null;
    outcome: string | null;
    target_version: string;
    requested_by: string;
  }>(
    'SELECT status, stage, outcome, target_version, requested_by FROM update_requests ORDER BY id DESC LIMIT 1',
  );
  return rows[0] ?? null;
}

const press = (target = 'v1.1.0') => actions.requestUpdateAction(PRIOR, form({ target }));

async function code(work: Promise<unknown>): Promise<string | undefined> {
  return work.then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );
}

beforeAll(async () => {
  previousVersion = process.env.STATCAT_VERSION;
  process.env.STATCAT_VERSION = 'v1.0.0';
  owner = await here.account('owner');
  admin = await here.account('admin');
  here.later(sweep);
  here.later(() =>
    withoutTriggers(here.owner, 'revenue_audit', () =>
      here.owner.query(`DELETE FROM revenue_audit WHERE table_name = 'update_requests'`),
    ),
  );
});

afterAll(async () => {
  await here.teardown();
  await closeDatabase();
  if (previousVersion === undefined) delete process.env.STATCAT_VERSION;
  else process.env.STATCAT_VERSION = previousVersion;
});

beforeEach(async () => {
  reset();
  await sweep();
});

describe('the Update button', () => {
  it('asks for the release the machine found, once, in the owner’s name', async () => {
    await found('v1.1.0');
    as(owner);
    expect(await press()).toEqual({});
    expect(await last()).toMatchObject({
      status: 'requested',
      target_version: 'v1.1.0',
      requested_by: owner.id,
    });
    expect(request.revalidated).toContain('/settings');
    expect(await press()).toEqual({ error: 'An update is already under way.' });

    const { rows } = await here.owner.query<{ actor_id: string }>(
      `SELECT actor_id FROM revenue_audit WHERE table_name = 'update_requests' AND operation = 'INSERT' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0]!.actor_id).toBe(owner.id);
  });

  it('is the owner’s alone, and so is asking how it is going', async () => {
    await found('v1.1.0');
    as(admin);
    expect(await press()).toEqual({ error: 'Only the owner can update Statcat.' });
    expect((await route.GET()).status).toBe(403);
    expect(await last()).toBeNull();
    as(owner);
    await press();
    expect(await (await route.GET()).json()).toEqual({ status: 'requested', stage: null });
  });

  it('refuses another release, or a machine that would not pick it up', async () => {
    await found('v1.1.0');
    as(owner);
    expect((await press('v9.0.0')).error).toMatch(/out of date/);
    await found('v1.1.0', false);
    expect((await press()).error).toMatch(/out of date/);
    expect(await last()).toBeNull();
  });
});

describe('the database', () => {
  const ask = (who: Principal, target: string, from = 'v1.0.0', by = who.id) =>
    withActor(who, (client) =>
      client.query(
        'INSERT INTO update_requests (requested_by, from_version, target_version) VALUES ($1, $2, $3)',
        [by, from, target],
      ),
    );

  it('takes a request only from the owner, in their own name (SC095)', async () => {
    await found('v1.1.0');
    expect(await code(ask(admin, 'v1.1.0'))).toBe('SC095');
    expect(await code(ask(owner, 'v1.1.0', 'v1.0.0', admin.id))).toBe('SC095');
  });

  it('takes only the newest release found, newer than the one running (SC096)', async () => {
    expect(await code(ask(owner, 'v1.1.0'))).toBe('SC096');
    await found('v1.10.0');
    expect(await code(ask(owner, 'v1.11.0'))).toBe('SC096');
    expect(await code(ask(owner, 'v1.10.0', 'v1.10.0'))).toBe('SC096');
    // By number, not by text.
    expect(await code(ask(owner, 'v1.10.0', 'v1.9.0'))).toBeUndefined();
    expect(await code(ask(owner, 'v1.10.0'))).toBe('23505');
  });

  it('never lets the app say how an update went, and never reopens one', async () => {
    await found('v1.1.0');
    const claimed = withActor(owner, (client) =>
      client.query(
        `INSERT INTO update_requests (requested_by, from_version, target_version, status, stage, started_at, finished_at)
         VALUES ($1, 'v1.0.0', 'v1.1.0', 'done', 'installing', now(), now())`,
        [owner.id],
      ),
    );
    await claimed;
    expect(await last()).toMatchObject({ status: 'requested', stage: null });
    expect(
      await code(
        withActor(owner, (client) => client.query(`UPDATE update_requests SET status = 'expired'`)),
      ),
    ).toBe('42501');
    const byMachine = (sql: string) => code(here.owner.query(sql));
    expect(await byMachine(`UPDATE update_requests SET target_version = 'v2.0.0'`)).toBe('SC096');
    expect(
      await byMachine(`UPDATE update_requests SET status = 'expired', finished_at = now()`),
    ).toBeUndefined();
    expect(
      await byMachine(`UPDATE update_requests SET status = 'requested', finished_at = null`),
    ).toBe('SC096');
    expect(await byMachine('DELETE FROM update_requests')).toBe('23001');
  });
});

/** Runs ops/updater once over an invented install. Exit codes say how each step goes. */
function updater(
  options: { download?: number; backup?: number; install?: number; manualSteps?: string } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'statcat-updater-'));
  const log = join(dir, 'log.txt');
  const mail = join(dir, 'mail.txt');
  const put = (rel: string, content: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
    chmodSync(join(dir, rel), 0o755);
  };
  put('release.env', 'STATCAT_VERSION=v1.0.0\n');
  put('releases/v1.1.0/ops/manual-steps', options.manualSteps ?? '# none\n');
  put(
    'ops/update',
    `#!/bin/sh\necho "update $*" >> '${log}'\ncase "$*" in *--download-only*) exit ${options.download ?? 0};; *) exit ${options.install ?? 0};; esac\n`,
  );
  put('bin/systemctl', `#!/bin/sh\necho "systemctl $*" >> '${log}'\nexit ${options.backup ?? 0}\n`);
  mkdirSync(join(dir, 'ops/backup'));
  for (const file of ['ops/updater', 'ops/backup/notify.sh']) {
    copyFileSync(file, join(dir, file));
    chmodSync(join(dir, file), 0o755);
  }
  writeFileSync(join(dir, 'msmtp.conf'), '# stand-in\n');
  writeFileSync(join(dir, 'alert-email'), 'owner@example.test\n');
  const result = spawnSync(join(dir, 'ops/updater'), ['--once'], {
    encoding: 'utf8',
    env: {
      PATH: `${join(dir, 'bin')}:${SHIMS}:/usr/bin:/bin`,
      STATCAT_UPDATER_DIR: dir,
      SHIM_DATABASE_URL: OWNER_URL,
      SHIM_MAIL_OUT: mail,
      MSMTP_CONFIG: join(dir, 'msmtp.conf'),
    } as unknown as NodeJS.ProcessEnv,
  });
  const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  return { ...result, did: read(log).split('\n').filter(Boolean), mail: read(mail) };
}

describe('ops/updater', () => {
  const DOWNLOAD = 'update v1.1.0 --download-only';
  const BACKUP = 'systemctl start statcat-backup.service';
  const INSTALL = 'update v1.1.0 --from-dir releases/v1.1.0 --yes --no-backup';

  beforeEach(async () => {
    await found('v1.1.0');
    as(owner);
  });

  it('does nothing until someone asks', async () => {
    const run = updater();
    expect(run).toMatchObject({ status: 0, stderr: '', did: [] });
  });

  it('downloads, backs up, then installs, and says it is done', async () => {
    await press();
    const run = updater();
    expect(run.stderr).toBe('');
    expect(run.did).toEqual([DOWNLOAD, BACKUP, INSTALL]);
    expect(await last()).toMatchObject({ status: 'done', stage: 'installing', outcome: null });
    // ops/update sends the email that says it went through.
    expect(run.mail).toBe('');
    // And it is not run a second time.
    expect(updater().did).toEqual([]);
  });

  it.each([
    ['download', { download: 1 }, [DOWNLOAD], 'downloading'],
    ['backup', { backup: 1 }, [DOWNLOAD, BACKUP], 'backing_up'],
    ['unchanged', { install: 1 }, [DOWNLOAD, BACKUP, INSTALL], 'installing'],
  ])('stops at the step that failed and emails the owner: %s', async (outcome, how, did, stage) => {
    await press();
    const run = updater(how);
    expect(run.did).toEqual(did);
    expect(await last()).toMatchObject({ status: 'failed', outcome, stage });
    expect(run.mail).toMatch(
      /^Subject: \[Statcat\] Statcat update to v1\.1\.0 did not go through/m,
    );
  });

  it.each([
    ['rolled_back', 10],
    ['needs_attention', 11],
    ['needs_attention', 137],
  ])(
    'tells %s from ops/update’s exit %i, whose email ops/update sends',
    async (outcome, install) => {
      await press();
      const run = updater({ install });
      expect(await last()).toMatchObject({ status: 'failed', outcome });
      expect(run.mail).toBe('');
    },
  );

  it('changes nothing when a release on the way needs a person at the machine', async () => {
    await press();
    const run = updater({ manualSteps: '# tags\nv1.0.5 copy the systemd units\n' });
    expect(run.did).toEqual([DOWNLOAD]);
    expect(await last()).toMatchObject({ status: 'failed', outcome: 'manual_step' });
    expect(run.mail).toMatch(/v1\.0\.5 needs a step/);
  });

  it('passes over steps already done, and those of later releases', async () => {
    await press();
    updater({ manualSteps: 'v0.9.0\nv1.0.0 this one\nv1.2.0 later\n' });
    expect(await last()).toMatchObject({ status: 'done' });
  });

  it('never starts a request that waited more than ten minutes', async () => {
    await press();
    await withoutTriggers(here.owner, 'update_requests', () =>
      here.owner.query(`UPDATE update_requests SET requested_at = now() - interval '11 minutes'`),
    );
    expect(updater().did).toEqual([]);
    expect(await last()).toMatchObject({ status: 'expired' });
  });

  it.each([
    ['backing_up', 'unchanged'],
    ['installing', 'interrupted'],
  ])('closes an update cut off while %s', async (stage, outcome) => {
    await press();
    await here.owner.query(
      `UPDATE update_requests SET status = 'running', stage = $1, started_at = now()`,
      [stage],
    );
    const run = updater();
    expect(run.did).toEqual([]);
    expect(await last()).toMatchObject({ status: 'failed', outcome });
    expect(run.mail).toMatch(/cut off/);
  });
});
