import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/**
 * The commands an owner types to back up and restore an install.
 *
 * The pilot walk-through of docs/RUNBOOK.md and ops/BACKUP.md found restore
 * commands that could not have worked, because nothing had ever run them:
 *
 * - `docker compose run -u postgres db pgbackrest …` stops in the image's
 *   entrypoint (`mkdir: can't create directory '/etc/pgbackrest/conf.d'`),
 *   which must run as root to stage credentials.conf;
 * - the same-machine restore had no `--delta`, and pgBackRest refuses to
 *   restore into a data directory that is not empty;
 * - the new-machine restore pointed pgBackRest at a data directory that does
 *   not exist on a new volume;
 * - the drive restore ran `createdb`, `pg_restore` and `npm` on the host, which
 *   has neither PostgreSQL nor Node;
 * - the quarterly drill restored onto other hardware with archiving on, which
 *   would push the copy's WAL into the install's own repository;
 * - `pgbackrest stanza-create` and `check` were given without the container to
 *   run them in;
 * - the clone used an HTTPS URL for a private repository.
 *
 * CI's "Backup and restore drill" job runs the restore commands for real
 * (tests/drill/backup-restore.sh). These keep the documents in step with it.
 */

const runbook = readFileSync('docs/RUNBOOK.md', 'utf8');
const backup = readFileSync('ops/BACKUP.md', 'utf8');
const drill = readFileSync('tests/drill/backup-restore.sh', 'utf8');

/** Every command in a document's ```sh blocks, continuation lines joined. */
function commands(markdown: string): string[] {
  const out: string[] = [];
  for (const [, body] of markdown.matchAll(/```sh\n([\s\S]*?)```/g)) {
    let pending = '';
    for (const raw of body!.split('\n')) {
      const line = raw.replace(/\s+#.*$/, '').trim();
      if (line.endsWith('\\')) {
        pending += `${line.slice(0, -1).trim()} `;
        continue;
      }
      const full = (pending + line).trim();
      pending = '';
      if (full) out.push(full);
    }
  }
  return out;
}

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(heading);
  expect(start, heading).toBeGreaterThan(-1);
  const next = markdown.indexOf('\n## ', start + heading.length);
  return markdown.slice(start, next === -1 ? undefined : next);
}

const documented = [...commands(runbook), ...commands(backup)];

describe('pgBackRest in the runbooks', () => {
  const pgbackrest = documented.filter((command) => /\bpgbackrest\b/.test(command));

  it('is documented at all', () => {
    expect(pgbackrest.length).toBeGreaterThanOrEqual(8);
  });

  it('always runs inside the database container, as postgres', () => {
    for (const command of pgbackrest) {
      expect(command).toMatch(
        /^docker compose (exec -T -u postgres db pgbackrest|run --rm db gosu postgres )/,
      );
    }
  });

  it('never starts a container as postgres, which stops in the entrypoint', () => {
    for (const command of documented.filter((c) => c.startsWith('docker compose run'))) {
      expect(command).not.toMatch(/\s-u\s+postgres\b|--user[= ]postgres\b/);
    }
  });

  it('restores with --delta, and onto a new volume makes the data directory first', () => {
    const restores = pgbackrest.filter((command) => /\brestore'?$/.test(command));
    expect(restores.length).toBeGreaterThanOrEqual(3);
    for (const command of restores) expect(command).toMatch(/--delta\b/);
    const machineGone = commands(section(backup, '## 9. Restore: this machine is gone'));
    expect(machineGone.join('\n')).toMatch(/mkdir -p -m 700 "\$PGDATA" && pgbackrest/);
  });
});

describe('the restores in ops/BACKUP.md', () => {
  it('run nothing on the host that only exists in a container', () => {
    for (const command of documented) {
      expect(command).not.toMatch(/^(createdb|pg_restore|psql|npm|npx|pgbackrest)\b/);
      expect(command).not.toMatch(/\|\s*(pg_restore|psql)\b/);
    }
  });

  it('are the ones the drill runs', () => {
    // The drill holds its target in a variable; everything else is the same.
    expect(drill).toContain(
      'docker compose run --rm db gosu postgres pgbackrest --stanza=statcat --delta \\\n' +
        '  --type=time --target="$TARGET" --target-action=promote restore',
    );
    expect(drill).toContain(
      'docker compose run --rm db gosu postgres sh -c \\\n' +
        `  'mkdir -p -m 700 "$PGDATA" && pgbackrest --stanza=statcat --delta restore'`,
    );
    expect(drill).toContain(
      'docker compose exec -T db pg_restore -U statcat_owner -d statcat --exit-on-error',
    );
    expect(backup).toContain(
      '| docker compose exec -T db pg_restore -U statcat_owner -d statcat --exit-on-error',
    );
  });
});

describe('the quarterly drill', () => {
  const quarterly = section(backup, '## 10. Quarterly drill');
  const steps = commands(quarterly);

  it("restores under its own project name, never the install's", () => {
    expect(steps).toContain(
      'export COMPOSE_FILE=compose.prod.yaml COMPOSE_PROJECT_NAME=statcat-drill',
    );
    expect(steps.some((command) => /^docker compose up\b/.test(command))).toBe(false);
  });

  it('never archives into the install repository', () => {
    const restore = steps.find((command) => /pgbackrest .*restore'$/.test(command));
    expect(restore).toMatch(/--archive-mode=off/);
    const start = steps.find((command) => /docker compose run -d\b/.test(command));
    expect(start).toMatch(/postgres -c archive_mode=off$/);
  });
});

describe('docs/RUNBOOK.md, new install', () => {
  const install = section(runbook, '## New install');

  it('unpacks a verified release with no registry login, never the source', () => {
    // Releases are public: a new install needs no login, licence or enrolment.
    expect(install).not.toMatch(/docker login|enrol|licen[cs]e/i);
    // While the packages are still private, the one login is read-only and
    // typed at Docker's prompt, never on a command line.
    const before = section(runbook, '## Before the first install');
    expect(before).toContain('docker login ghcr.io -u <pull account>');
    expect(before).not.toMatch(/docker login[^\n]*(--password[ =]|\s-p\s)/);
    expect(install).toContain(
      './verify-release ghcr.io/stacksandscripts/statcat-bundle:<release tag> /opt/statcat',
    );
    expect(install).not.toMatch(/git clone|deploy key/i);
  });

  it('creates and checks the stanza, and tests the alert email, before the first backup', () => {
    const steps = commands(install);
    const at = (pattern: RegExp) => steps.findIndex((command) => pattern.test(command));
    const stanza = at(/pgbackrest --stanza=statcat stanza-create$/);
    const check = at(/pgbackrest --stanza=statcat check$/);
    const mail = at(/notify\.sh "Test alert"/);
    const firstBackup = at(/systemctl start statcat-backup\.service/);
    const restoreTest = at(/systemctl start statcat-restore-test\.service/);
    expect(stanza).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(stanza);
    expect(mail).toBeGreaterThan(-1);
    expect(firstBackup).toBeGreaterThan(check);
    expect(restoreTest).toBeGreaterThan(firstBackup);
  });
});

describe('CI', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
    jobs: Record<string, { name?: string; steps?: { run?: string; env?: object }[] }>;
  };

  it('runs the backup and restore drill on every pull request', () => {
    const job = workflow.jobs.drill;
    expect(job?.name).toBe('Backup and restore drill');
    expect(job?.steps?.some((step) => step.run === 'tests/drill/backup-restore.sh')).toBe(true);
  });
});

/**
 * The weekly restore test waits for the archive to reach the position it
 * restores to. Read exactly on a WAL segment boundary (right after a backup,
 * or on an install idle since the last switch), PostgreSQL 18's
 * pg_walfile_name() names the next, empty segment, which is never archived,
 * so the wait ran out. CI's drill failed on it: "the archive did not catch up
 * within 120s". A flushed WAL record before the read keeps the position off a
 * boundary.
 */
describe('ops/backup/restore-test.sh', () => {
  const script = readFileSync('ops/backup/restore-test.sh', 'utf8');

  it('writes a flushed WAL record before reading the position it restores to', () => {
    const emit = script.indexOf("pg_logical_emit_message(false, 'statcat-restore-test'");
    const read = script.indexOf('SELECT pg_current_wal_lsn()');
    expect(emit).toBeGreaterThan(-1);
    expect(script.slice(emit, script.indexOf('\n', emit))).toMatch(/, true\)/);
    expect(read).toBeGreaterThan(emit);
  });
});
