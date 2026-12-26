import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/**
 * The production database must be the database the backups were designed for.
 *
 * compose.prod.yaml once ran a stock postgres image while every piece of the
 * backup design — pgBackRest in the image, WAL archiving, the repository and
 * credential mounts — lived only in the development compose.yaml. Deployed as
 * the README said, production would have had no WAL archive and a weekly backup
 * that failed on "pgbackrest: not found". Nothing caught it, because nothing
 * compared the two files. This does.
 */

interface Service {
  init?: boolean;
  build?: { context?: string } | string;
  image?: string;
  command?: string[];
  ports?: unknown[];
  volumes?: string[];
  networks?: string[];
}

function db(file: string): Service {
  const doc = parse(readFileSync(file, 'utf8')) as { services: Record<string, Service> };
  return doc.services.db!;
}

const dev = db('compose.yaml');
const prod = db('compose.prod.yaml');

const buildContext = (service: Service) =>
  typeof service.build === 'string' ? service.build : service.build?.context;

/** The container side of each mount, which is what the design depends on. */
const targets = (service: Service) =>
  (service.volumes ?? []).map((volume) => {
    const parts = volume.split(':');
    return parts.at(-1) === 'ro' ? parts.at(-2)! : parts.at(-1)!;
  });

describe('the production database', () => {
  it('is built with pgBackRest, like development', () => {
    expect(buildContext(prod)).toBe('./ops/postgres');
    expect(prod.image).toBe(dev.image);
  });

  it('archives WAL exactly as development does', () => {
    // Identical, not merely similar: a flag that exists in one file and not the
    // other is exactly the drift this test exists to stop.
    expect(prod.command).toEqual(dev.command);
    expect(prod.command).toContain('archive_mode=on');
    expect(prod.command).toContain('archive_command=pgbackrest --stanza=statcat archive-push %p');
    expect(prod.command).toContain('archive_timeout=900');
  });

  it('mounts the pgBackRest configuration and credentials', () => {
    for (const target of ['/etc/pgbackrest/pgbackrest.conf', '/run/pgbackrest-secrets']) {
      expect(targets(prod), target).toContain(target);
    }
  });

  it('never mounts the backup drive', () => {
    // The drive is meant to be unplugged. Inside the container it would be a
    // pgBackRest repository, and pgBackRest archives to every repository it
    // knows — so every day the drive was away, archiving would fail. It is
    // written from the host by snapshot.sh instead.
    expect(targets(prod)).not.toContain('/var/lib/pgbackrest');
    expect(readFileSync('compose.prod.yaml', 'utf8')).not.toMatch(/BACKUP_REPO_PATH/);
  });

  it('runs under an init process, in both files', () => {
    // pgBackRest's asynchronous archiver is orphaned to PID 1. With PostgreSQL
    // 18 as PID 1, a failed archive push exits non-zero, is taken for a crashed
    // backend, and every connection is reset. Archiving fails whenever
    // Backblaze is unreachable, so an internet outage became a database outage:
    // the launch rehearsal saw a restart every 5-10 seconds, and none with this.
    expect(prod.init).toBe(true);
    expect(dev.init).toBe(true);
  });

  it('publishes no port', () => {
    // Development publishes 5432 on loopback for local tooling. Production must
    // not: PostgreSQL is reachable only on the internal network.
    expect(prod.ports ?? []).toEqual([]);
  });
});

describe('the production networks', () => {
  const doc = parse(readFileSync('compose.prod.yaml', 'utf8')) as {
    services: Record<string, Service>;
    networks: Record<string, { internal?: boolean } | null>;
  };
  const internal = (name: string) => doc.networks[name]?.internal === true;

  it('let the database reach Backblaze', () => {
    // The database was on the internal network alone, so every archive push
    // and backup failed with "unable to get address" for the Backblaze
    // endpoint. Found at the production launch on 2026-10-29.
    const outbound = (prod.networks ?? []).filter((name) => !internal(name));
    expect(outbound.length).toBeGreaterThan(0);
  });

  it('keep the database and the app talking on a network with no way out', () => {
    expect(internal('backend')).toBe(true);
    expect(prod.networks).toContain('backend');
    expect(doc.services.app!.networks).toContain('backend');
  });

  it('give the database’s way out to nothing else', () => {
    const outbound = (prod.networks ?? []).filter((name) => !internal(name));
    for (const [name, service] of Object.entries(doc.services)) {
      if (name === 'db') continue;
      for (const network of outbound) expect(service.networks ?? [], name).not.toContain(network);
    }
  });
});

describe('the mail credentials', () => {
  it('are never inside the directory the database container mounts', () => {
    // alert.sh once defaulted to ops/secrets/msmtp.conf, the directory mounted
    // into the database container and staged into pgBackRest's configuration.
    // All mail now goes through notify.sh.
    const notify = readFileSync('ops/backup/notify.sh', 'utf8');
    expect(notify).not.toMatch(/ops\/secrets\/msmtp\.conf/);
    expect(notify).toMatch(/ops\/mail\/msmtp\.conf/);
    expect(readFileSync('ops/backup/alert.sh', 'utf8')).toMatch(/notify\.sh/);
  });

  it('are not staged by the database entrypoint', () => {
    const entrypoint = readFileSync('ops/postgres/entrypoint.sh', 'utf8');
    // Staged by name, never by wildcard.
    expect(entrypoint).not.toMatch(/\/\*\.conf/);
    expect(entrypoint).toMatch(/credentials\.conf/);
  });
});

describe('the ops units', () => {
  it.each([
    'ops/systemd/statcat-backup.service',
    'ops/systemd/statcat-restore-test.service',
    'ops/systemd/statcat-alert@.service',
    'ops/systemd/statcat-snapshot.service',
    'ops/systemd/statcat-drive-reminder.service',
    'ops/systemd/statcat-storage.service',
    'ops/systemd/statcat-updater.service',
  ])('%s targets the production stack', (unit) => {
    // Without it, `docker compose` in /opt/statcat reads the development file.
    expect(readFileSync(unit, 'utf8')).toMatch(/^Environment=COMPOSE_FILE=compose\.prod\.yaml$/m);
  });
});

describe('the backup drive snapshot', () => {
  const script = readFileSync('ops/backup/snapshot.sh', 'utf8');

  it('is encrypted before it reaches the disk', () => {
    expect(script).toMatch(/pg_dump[^\n]*-Fc[\s\S]*\|\s*openssl enc -aes-256-cbc -pbkdf2/);
    // And never written directly as a plaintext file.
    expect(script).not.toMatch(/pg_dump[^\n|]*-f /);
  });

  it('refuses rather than falling back to plaintext when there is no passphrase', () => {
    expect(script).toMatch(/refusing to write an unencrypted snapshot/);
  });

  it('is private to its owner', () => {
    expect(script).toMatch(/chmod 700 "\$DIR"/);
    expect(script).toMatch(/chmod 600 "\$PARTIAL"/);
  });

  it('is proved by the same figures as the weekly restore test', () => {
    // One definition, so the two checks cannot drift into proving different
    // things.
    expect(script).toMatch(/figures\.sh/);
    expect(readFileSync('ops/backup/restore-test.sh', 'utf8')).toMatch(/figures\.sh/);
    expect(readFileSync('ops/backup/restore-test.sh', 'utf8')).not.toMatch(/FIGURES="/);
  });
});

describe('pgBackRest', () => {
  const config = readFileSync('ops/pgbackrest/pgbackrest.conf', 'utf8');
  const example = readFileSync('ops/pgbackrest/credentials.conf.example', 'utf8');

  it('has exactly one repository, and it is Backblaze', () => {
    expect(config).not.toMatch(/^repo2-/m);
    expect(example).not.toMatch(/^repo2-/m);
    expect(example).toMatch(/^repo1-type=s3$/m);
  });

  it('declares nothing twice across the two files', () => {
    // pgBackRest refuses an option set in both the committed config and the
    // secrets file, which would break archiving until pg_wal filled the disk.
    const keys = (text: string) =>
      text
        .split('\n')
        .filter((line) => /^[a-z0-9-]+=/.test(line))
        .map((line) => line.slice(0, line.indexOf('=')));
    const shared = keys(config).filter((key) => keys(example).includes(key));
    expect(shared).toEqual([]);
  });

  it('is backed up weekly by one run, not one per repository', () => {
    const unit = readFileSync('ops/systemd/statcat-backup.service', 'utf8');
    expect(unit.match(/^ExecStart=/gm)).toHaveLength(1);
    expect(unit).toMatch(/^ExecStart=\/opt\/statcat\/ops\/backup\/backup\.sh full$/m);
  });

  it('refuses to record a local backup as a Backblaze one', () => {
    expect(readFileSync('ops/backup/backup.sh', 'utf8')).toMatch(/repo1-type=s3/);
  });
});

describe('plugging in the backup drive', () => {
  const mount = readFileSync('ops/systemd/mnt-statcat.mount', 'utf8');
  const snapshot = readFileSync('ops/systemd/statcat-snapshot.service', 'utf8');

  it('mounts the drive by its label, whichever port it is in', () => {
    expect(mount).toMatch(/^What=\/dev\/disk\/by-label\/STATCAT_BACKUP$/m);
    expect(mount).toMatch(/^Where=\/mnt\/statcat$/m);
    expect(mount).toMatch(/^WantedBy=dev-disk-by\\x2dlabel-STATCAT_BACKUP\.device$/m);
  });

  it('starts the snapshot when the drive is mounted', () => {
    expect(snapshot).toMatch(/^WantedBy=mnt-statcat\.mount$/m);
    expect(snapshot).toMatch(
      /^ExecStart=\/opt\/statcat\/ops\/backup\/snapshot\.sh \/mnt\/statcat$/m,
    );
    // Requires= would let the script's own unmount stop the unit mid-run.
    expect(snapshot).not.toMatch(/^Requires=.*mnt-statcat\.mount/m);
  });

  it('emails when a snapshot fails', () => {
    expect(snapshot).toMatch(/^OnFailure=statcat-alert@%n\.service$/m);
  });
});
