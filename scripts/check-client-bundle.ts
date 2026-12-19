/**
 * Fails if anything server-only reached the browser bundle.
 *
 * Next decides what ships to the client by module graph, which is easy to break
 * by accident: one import of a server module from a client component and a
 * connection string is in JavaScript anyone signed in can read. This checks the
 * built output rather than trusting the convention.
 *
 * Run after `npm run build`:
 *   node scripts/check-client-bundle.ts
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

try {
  process.loadEnvFile('.env');
} catch {
  // No .env present; the name checks below still apply.
}

const BUNDLE_DIR = '.next/static';

/** Names that only ever belong on the server. */
const FORBIDDEN_NAMES = [
  'DATABASE_URL',
  'MIGRATION_DATABASE_URL',
  'POSTGRES_PASSWORD',
  'APP_DB_PASSWORD',
  'BANK_LINK_KEY',
  // Column names that would only appear if a row carrying them was serialised
  // into a client payload.
  'password_hash',
  'setup_token_hash',
  'token_hash',
  'access_sealed',
];

/** Actual secret values, when the environment has them. */
const FORBIDDEN_VALUES = [
  process.env.POSTGRES_PASSWORD,
  process.env.APP_DB_PASSWORD,
  process.env.DATABASE_URL,
  process.env.MIGRATION_DATABASE_URL,
  process.env.BANK_LINK_KEY,
].filter((value): value is string => typeof value === 'string' && value.length >= 6);

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else if (/\.(js|mjs|css|json|map)$/.test(entry.name)) files.push(full);
  }
  return files;
}

// Next copies .env verbatim into the standalone server output, where it holds
// the schema-owner credential. That file is meant to exist — what must not is
// anyone but its owner being able to read it.
async function checkBuildSecretModes(): Promise<string[]> {
  const problems: string[] = [];
  for (const candidate of ['.next/standalone/.env', '.next/standalone/.env.local']) {
    try {
      const mode = (await stat(candidate)).mode & 0o077;
      if (mode !== 0) {
        problems.push(
          `${candidate} is readable beyond its owner (mode ${(mode | 0o600).toString(8)}); ` +
            'it carries the database credentials copied from .env.',
        );
      }
    } catch {
      // Absent is fine: it only exists after a standalone build.
    }
  }
  return problems;
}

// The standalone server needs its bundle, node_modules and package.json — not
// the project. A filesystem call the build cannot resolve makes it trace
// everything: a host build copied ops/ (secrets included), the docs and
// the tests in beside the server. Nothing warned except one build-log line.
const PROJECT_ONLY = ['ops', 'docs', 'tests', 'scripts', 'drizzle', 'lib', 'app', 'components'];

async function checkStandaloneScope(): Promise<string[]> {
  const problems: string[] = [];
  for (const name of PROJECT_ONLY) {
    const candidate = path.join('.next/standalone', name);
    const present = await stat(candidate).then(
      () => true,
      () => false,
    );
    if (present) {
      problems.push(
        `${candidate} was traced into the server output; a filesystem call the build ` +
          'cannot resolve is pulling in the whole project. Look for the ' +
          '"Dynamic filesystem access" warning in the build log.',
      );
    }
  }
  return problems;
}

const modeProblems = [...(await checkBuildSecretModes()), ...(await checkStandaloneScope())];
if (modeProblems.length > 0) {
  for (const problem of modeProblems) console.error(`Insecure build artifact: ${problem}`);
  process.exit(1);
}

const files = await walk(BUNDLE_DIR);
if (files.length === 0) {
  console.error(`No client bundle found at ${BUNDLE_DIR}. Run "npm run build" first.`);
  process.exit(1);
}

const findings: string[] = [];

for (const file of files) {
  const contents = await readFile(file, 'utf8');
  for (const name of FORBIDDEN_NAMES) {
    if (contents.includes(name)) findings.push(`${file}: contains "${name}"`);
  }
  for (const value of FORBIDDEN_VALUES) {
    // Report the name, never the value itself: this output lands in CI logs.
    if (contents.includes(value)) findings.push(`${file}: contains a live secret value`);
  }
}

if (findings.length > 0) {
  console.error(`Server-only material found in the client bundle (${files.length} files scanned):`);
  for (const finding of findings) console.error(`  ${finding}`);
  process.exit(1);
}

console.log(`Client bundle is clean: ${files.length} files scanned, nothing server-only found.`);
