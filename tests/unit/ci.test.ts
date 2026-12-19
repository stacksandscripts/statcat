import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/**
 * The dependency audit gate.
 *
 * Since 2026-10-05 CI fails on high and critical advisories in production
 * dependencies only. A lint-tooling advisory with no published fix would
 * otherwise have blocked every release. The narrowing is deliberate and
 * bounded, and these tests keep it that way: the gate still covers everything
 * that ships, and the full audit is still printed on every run.
 */

interface Step {
  name?: string;
  run?: string;
  if?: string;
}

const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
  jobs: Record<string, { steps?: Step[] }>;
};
const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
const audits = steps.filter((step) => /\bnpm audit\b/.test(step.run ?? ''));

describe('the dependency audit', () => {
  it('fails the build on high or critical advisories in what ships', () => {
    const gate = audits.find((step) => !/\|\|\s*true/.test(step.run ?? ''));
    expect(gate?.run).toMatch(/--omit=dev/);
    expect(gate?.run).toMatch(/--audit-level=high\b/);
  });

  it('is the only audit allowed to pass on failure, and it covers everything', () => {
    // The report leaves nothing out, development tools included, and runs even
    // when the gate has already failed.
    const report = audits.filter((step) => /\|\|\s*true/.test(step.run ?? ''));
    expect(report).toHaveLength(1);
    expect(report[0]!.run).not.toMatch(/--omit/);
    expect(report[0]!.if).toBe('always()');
  });
});

/**
 * CI writes no database password.
 *
 * The workflow used to set the test database's role passwords as literals,
 * which the project's rule forbids even for tests. Each run now generates
 * them, masks them in the log and passes them on through the environment.
 */
describe('the database jobs', () => {
  const text = readFileSync('.github/workflows/ci.yml', 'utf8');
  const jobs = parse(text) as { jobs: Record<string, { steps?: Step[]; services?: unknown }> };

  it('contain no password literal', () => {
    expect(text).not.toMatch(/POSTGRES_PASSWORD:\s*\S/);
    // A connection string's password is always a shell variable.
    for (const url of text.match(/postgres:\/\/[^\s"']+/g) ?? []) {
      expect(url).toMatch(/^postgres:\/\/[a-z_]+:\$[a-z_]+@/i);
    }
    expect(text).not.toMatch(/PASSWORD\s+'[^']*'/);
    expect(text).not.toMatch(/PGPASSWORD=[^"$\s]/);
  });

  it.each(['database', 'e2e', 'upgrade'])(
    '%s generates and masks the passwords it uses',
    (name) => {
      const job = jobs.jobs[name]!;
      expect(job.services).toBeUndefined();
      const start = job.steps!.find((step) => /openssl rand/.test(step.run ?? ''));
      expect(start?.run).toMatch(/::add-mask::\$owner/);
      expect(start?.run).toMatch(/::add-mask::\$app/);
      expect(start?.run).toMatch(/GITHUB_ENV/);
    },
  );
});

/**
 * A release must upgrade a database full of books without moving a figure.
 * Every other job starts from an empty database.
 */
describe('the upgrade job', () => {
  const job = (workflow.jobs as Record<string, { name?: string; steps?: Step[] }>).upgrade;

  it('exists, as a required-check candidate with a stable name', () => {
    expect(job?.name).toBe('Upgrade from the latest release');
  });

  it('runs the upgrade check against its own database', () => {
    const runs = job!.steps!.map((step) => step.run ?? '').join('\n');
    expect(runs).toMatch(/tests\/upgrade\/upgrade\.ts/);
    expect(runs).toMatch(/statcat_test/);
  });
});

/**
 * Phase 5: the install script is proved before every release.
 *
 * Nothing else runs ops/install before an owner does, on a customer's new
 * machine. This job does it on a clean CI machine, with the real production
 * compose file and an empty database, and runs it a second time to show a
 * re-run keeps the .env and still ends healthy.
 */
describe('the install job', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
    on: { pull_request?: unknown };
    jobs: Record<string, { name?: string; steps?: (Step & { 'working-directory'?: string })[] }>;
  };
  const job = workflow.jobs.install;
  const runs = (job?.steps ?? []).filter((step) => /ops\/install\b/.test(step.run ?? ''));

  it('runs on pull requests (into main; see "which jobs run where")', () => {
    expect(workflow.on.pull_request).toBeDefined();
    expect(job).toBeDefined();
  });

  it('installs from /opt/statcat, unattended, with no password in the workflow', () => {
    expect(runs.length).toBeGreaterThanOrEqual(1);
    for (const step of runs) expect(step['working-directory']).toBe('/opt/statcat');
    expect(runs[0]!.run).toMatch(/--timezone \S+/);
    expect(JSON.stringify(job)).not.toMatch(/PASSWORD=/);
  });

  it('runs the script again and checks the .env was kept', () => {
    expect(runs.length).toBeGreaterThanOrEqual(2);
    expect(runs.some((step) => /sha256sum \.env/.test(step.run ?? ''))).toBe(true);
  });

  it('first shows it refuses a database volume it has no .env for', () => {
    const refusal = runs.findIndex((step) =>
      /docker volume create statcat_db_data/.test(step.run ?? ''),
    );
    const install = runs.findIndex((step) => step.name === 'Install, unattended');
    expect(refusal).toBeGreaterThan(-1);
    expect(refusal).toBeLessThan(install);
    expect(runs[refusal]!.run).toMatch(/\[ ! -e \.env \]/);
  });

  it('checks the health endpoint from outside the script', () => {
    const steps = job?.steps ?? [];
    expect(
      steps.some((step) =>
        /curl -fsS http:\/\/127\.0\.0\.1:3000\/api\/health/.test(step.run ?? ''),
      ),
    ).toBe(true);
  });
});

/**
 * Every shell script is checked by shellcheck, including ones without a .sh
 * name, which a `*.sh` glob alone would miss.
 */
describe('the shellcheck step', () => {
  const steps = (
    parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
      jobs: Record<string, { steps?: Step[] }>;
    }
  ).jobs.verify!.steps!;
  const step = steps.find((candidate) => /\bshellcheck\b/.test(candidate.run ?? ''));

  it('runs in the verify job', () => {
    expect(step).toBeDefined();
  });

  it('covers every tracked file with a shell shebang', () => {
    const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
    const shellScripts = tracked.filter((file) => {
      if (file.endsWith('.sh')) return true;
      try {
        const first = readFileSync(file, 'utf8').split('\n', 1)[0] ?? '';
        return /^#!.*\b(ba)?sh\b/.test(first);
      } catch {
        return false;
      }
    });
    expect(shellScripts).toContain('ops/install');
    for (const file of shellScripts) {
      if (file.endsWith('.sh')) continue;
      expect(step?.run).toContain(file);
    }
    expect(step?.run).toContain("'*.sh'");
  });
});

/**
 * Which jobs run where.
 *
 * A private repository on GitHub Free has 2,000 Actions minutes a month, and a
 * full run costs about 50. So a pull request into development runs only the
 * light checks, and the heavy ones run on the way to main: on a pull request
 * into main, on a release tag (release.yml calls ci.yml,
 * whose jobs then see a push) and when run by hand. Nothing is dropped from
 * main. Every job must be in one tier or the other, so a new job is a choice.
 */
describe('which jobs run where', () => {
  type Job = { name?: string; if?: string };
  type Workflow = { on: Record<string, { branches?: string[] } | null>; jobs: Record<string, Job> };
  const read = (file: string) =>
    parse(readFileSync(`.github/workflows/${file}`, 'utf8')) as Workflow;
  const ci = read('ci.yml');

  const light = ['verify', 'security', 'database', 'upgrade'];
  const heavy = ['e2e', 'docker', 'install', 'update', 'drill'];
  const onTheWayToMain = "github.event_name != 'pull_request' || github.base_ref == 'main'";

  // The expression above, as GitHub evaluates it for each event.
  const runs = (job: Job, event: string, base?: string) =>
    job.if === undefined || event !== 'pull_request' || base === 'main';

  it('puts every job in a tier', () => {
    expect(Object.keys(ci.jobs).sort()).toEqual([...light, ...heavy].sort());
  });

  it.each(light)('%s runs on every pull request', (id) => {
    expect(ci.jobs[id]!.if).toBeUndefined();
    expect(runs(ci.jobs[id]!, 'pull_request', 'development')).toBe(true);
  });

  it.each(heavy)('%s runs only on the way to main', (id) => {
    const job = ci.jobs[id]!;
    expect(job.if).toBe(onTheWayToMain);
    expect(runs(job, 'pull_request', 'development')).toBe(false);
    expect(runs(job, 'pull_request', 'main')).toBe(true);
    expect(runs(job, 'push')).toBe(true);
    expect(runs(job, 'workflow_dispatch')).toBe(true);
  });

  it('is triggered by pull requests into both branches, a release and by hand', () => {
    expect(ci.on.pull_request?.branches).toEqual(['main', 'development']);
    // main changes only through a pull request, which already ran everything,
    // and a release tag runs it all again. Merging must not run it a third time.
    expect(ci.on).not.toHaveProperty('push');
    expect(ci.on).toHaveProperty('workflow_call');
    expect(ci.on).toHaveProperty('workflow_dispatch');
    const release = read('release.yml') as unknown as {
      on: { push?: { tags?: string[] } };
      jobs: Record<string, { uses?: string }>;
    };
    expect(release.on.push?.tags).toEqual(['v*']);
    expect(release.jobs.ci?.uses).toBe('./.github/workflows/ci.yml');
  });

  it('runs the release dry run only on pull requests into main', () => {
    const dryRun = read('release-dry-run.yml');
    expect(Object.keys(dryRun.on)).toEqual(['pull_request']);
    expect(dryRun.on.pull_request?.branches).toEqual(['main']);
  });

  it('cancels a superseded run, except a release', () => {
    const concurrency = (file: string) =>
      (
        parse(readFileSync(`.github/workflows/${file}`, 'utf8')) as {
          concurrency: { 'cancel-in-progress': boolean };
        }
      ).concurrency['cancel-in-progress'];
    expect(concurrency('ci.yml')).toBe(true);
    expect(concurrency('release-dry-run.yml')).toBe(true);
    expect(concurrency('release.yml')).toBe(false);
  });
});
