/**
 * Makes, lists and revokes the keys Claude reads the books with, from the
 * command line. The owner does the same on Admin → AI access. Run on
 * the install machine, as `npm run user` is:
 *
 *   npm run claude-key -- list
 *   npm run claude-key -- create "<name>" --owner <email> [--shop "<shop>" ... | --all-shops]
 *                         [--scope books --scope stock ...] [--days 90]
 *   npm run claude-key -- revoke <id> --reason "<why>"
 *
 * A new key reads books, stock and owed unless --scope says otherwise; pay,
 * bank and drafts (proposing entries a person confirms in Statcat) are only
 * ever added by name. With more than one shop, name its shops or
 * say --all-shops: there is no default shop. The key is printed once, on this
 * terminal only, and only its hash is stored. Hand it over in person or paste
 * it straight into the computer's Claude settings; never send it in chat or
 * email.
 */
import process from 'node:process';
import { Pool } from 'pg';
import {
  ClaudeKeyError,
  DEFAULT_CLAUDE_SCOPES,
  listClaudeKeys,
  makeClaudeKey,
  revokeClaudeKey,
} from '../lib/claude/keys.ts';
import { normalizeKey } from '../lib/normalize.ts';

try {
  process.loadEnvFile('.env');
} catch {
  // Fall through to the ambient environment.
}

const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('Set MIGRATION_DATABASE_URL or DATABASE_URL. See .env.example.');
  process.exit(1);
}

const USAGE = [
  'Usage: npm run claude-key -- list',
  '       npm run claude-key -- create "<name>" --owner <email> [--shop "<shop>" ... | --all-shops] [--scope <scope> ...] [--days <n>]',
  '       npm run claude-key -- revoke <id> --reason "<why>"',
].join('\n');

const pool = new Pool({ connectionString: url, max: 2 });

interface Parsed {
  positional: string[];
  options: Map<string, string[]>;
  flags: Set<string>;
}

const VALUED = new Set(['--owner', '--shop', '--scope', '--days', '--reason']);

function parse(args: string[]): Parsed {
  const parsed: Parsed = { positional: [], options: new Map(), flags: new Set() };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (VALUED.has(arg)) {
      const value = args[i + 1];
      if (value === undefined) throw new ClaudeKeyError(`${arg} needs a value.`);
      parsed.options.set(arg, [...(parsed.options.get(arg) ?? []), value]);
      i += 1;
    } else if (arg.startsWith('--')) {
      parsed.flags.add(arg);
    } else {
      parsed.positional.push(arg);
    }
  }
  return parsed;
}

function one(parsed: Parsed, name: string): string | undefined {
  const values = parsed.options.get(name) ?? [];
  if (values.length > 1) throw new ClaudeKeyError(`Give ${name} once.`);
  return values[0];
}

async function ownerId(email: string | undefined): Promise<string> {
  if (!email) throw new ClaudeKeyError('Name the owner the key reads as: --owner <email>.');
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM app_users WHERE lower(email) = lower($1) AND role = 'owner' AND status = 'active'`,
    [email.trim()],
  );
  if (!rows[0]) throw new ClaudeKeyError(`No active owner has the address ${email.trim()}.`);
  return rows[0].id;
}

async function shopsFor(parsed: Parsed): Promise<'all' | number[]> {
  const named = parsed.options.get('--shop') ?? [];
  const all = parsed.flags.has('--all-shops');
  if (all && named.length > 0) throw new ClaudeKeyError('Give --shop or --all-shops, not both.');
  if (all) return 'all';
  const { rows } = await pool.query<{ id: string; name: string }>(
    `SELECT id, name FROM shops ORDER BY id`,
  );
  if (named.length === 0) {
    if (rows.length === 1) return [Number(rows[0]!.id)];
    throw new ClaudeKeyError(
      rows.length === 0
        ? 'There are no shops yet.'
        : 'There is more than one shop. Name the key\u2019s shops with --shop, or give --all-shops.',
    );
  }
  return named.map((name) => {
    const shop = rows.find((row) => normalizeKey(row.name) === normalizeKey(name));
    if (!shop) throw new ClaudeKeyError(`No shop is called ${name.trim()}.`);
    return Number(shop.id);
  });
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const parsed = parse(rest);
  switch (command) {
    case 'list': {
      const keys = await listClaudeKeys(pool);
      if (keys.length === 0) console.log('No Claude keys yet.');
      for (const key of keys) {
        const shops = key.allShops ? 'every shop' : key.shopNames.join(', ');
        const state =
          key.status === 'active'
            ? `expires ${day(key.expiresAt)}`
            : key.status === 'expired'
              ? 'expired'
              : 'revoked';
        console.log(
          `${key.id}  ${key.label}  …${key.hint}  ${key.scopes.join(',')}  ${shops}  (${state})`,
        );
      }
      break;
    }
    case 'create': {
      if (parsed.positional.length !== 1) throw new ClaudeKeyError(USAGE);
      const scopes = parsed.options.get('--scope') ?? [...DEFAULT_CLAUDE_SCOPES];
      const made = await makeClaudeKey(pool, {
        madeBy: await ownerId(one(parsed, '--owner')),
        label: parsed.positional[0],
        scopes,
        shops: await shopsFor(parsed),
        days: one(parsed, '--days'),
      });
      console.log(`Made Claude key ${made.id}. It lasts until ${day(made.expiresAt)}.`);
      console.log('This is the only time it is shown. Put it into Claude now; it is not stored:');
      console.log('');
      console.log(`  ${made.token}`);
      console.log('');
      break;
    }
    case 'revoke': {
      const id = parsed.positional[0];
      if (parsed.positional.length !== 1 || !/^\d+$/.test(id ?? ''))
        throw new ClaudeKeyError(USAGE);
      await revokeClaudeKey(pool, {
        id: Number(id),
        revokedBy: null,
        reason: one(parsed, '--reason'),
      });
      console.log(`Revoked Claude key ${id}. It stops working on its next call.`);
      break;
    }
    default:
      console.error(USAGE);
      process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  if (!(error instanceof ClaudeKeyError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
