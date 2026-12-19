/**
 * Administrative user management.
 *
 * Authentication is local, so accounts are created here rather than in a
 * third-party dashboard. Run on the install machine:
 *
 *   node scripts/manage-user.ts list
 *   node scripts/manage-user.ts create <email> <role> [display name] [--keep] [--shop <name>]...
 *   node scripts/manage-user.ts set-role <email> <member|admin|owner>
 *   node scripts/manage-user.ts set-shops <email> all
 *   node scripts/manage-user.ts set-shops <email> --shop <name> [--shop <name>]...
 *   node scripts/manage-user.ts reset-link <email>
 *   node scripts/manage-user.ts set-password <email> [--keep]
 *   node scripts/manage-user.ts deactivate <email>
 *   node scripts/manage-user.ts activate <email>
 *   node scripts/manage-user.ts unlock <email>
 *   node scripts/manage-user.ts reset-two-step <email>
 *
 * Passwords are read from stdin, never from an argument, so they do not appear
 * in shell history or in the process list.
 *
 * Shops (migration 0018): an account made here works in every shop unless
 * given shops with --shop, once per shop, by name. set-shops changes them
 * later. The owner always works in every shop.
 */
import { createInterface } from 'node:readline/promises';
import process from 'node:process';
import { Pool } from 'pg';
import { hashPassword, validatePasswordStrength } from '../lib/auth/password.ts';
import {
  createSetupToken,
  hashSetupToken,
  RESET_TTL_MS,
  setupPath,
  setupTokenExpiry,
} from '../lib/auth/setup-token.ts';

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

const pool = new Pool({ connectionString: url, max: 2 });

// Kept as a plain array so the types stay erasable: Node runs this file by
// stripping types, and an enum would emit code.
const ROLES = ['member', 'admin', 'owner'] as const;
type RoleName = (typeof ROLES)[number];

function isRole(value: string): value is RoleName {
  return (ROLES as readonly string[]).includes(value);
}

async function readPassword(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const value = await rl.question(prompt);
    return value.trim();
  } finally {
    rl.close();
  }
}

/**
 * Takes every `--shop <name>` out of the arguments, leaving the rest. A name
 * may hold spaces and commas, so each shop is its own flag.
 */
function takeShopNames(args: string[]): { shops: string[]; rest: string[] } {
  const shops: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--shop') {
      const name = args[i + 1];
      if (!name) throw new Error('--shop needs the name of a shop after it.');
      shops.push(name);
      i += 1;
    } else {
      rest.push(args[i]!);
    }
  }
  return { shops, rest };
}

/**
 * Sets the shops an account works in, through the same database function the
 * Accounts page uses, acting as the owner from the install machine. Every
 * shop when no names are given.
 */
async function setShopsFor(userId: string, names: readonly string[]): Promise<string> {
  const ids: number[] = [];
  for (const name of names) {
    const { rows } = await pool.query<{ id: number }>(
      'SELECT id::int FROM shops WHERE lower(name) = lower($1)',
      [name.trim()],
    );
    if (!rows[0]) throw new Error(`There is no shop called ${name}. See npm run shop -- list.`);
    ids.push(rows[0].id);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.actor_role', 'owner', true)`);
    await client.query('SELECT admin_set_user_shops($1, $2, $3::bigint[])', [
      userId,
      ids.length === 0,
      ids,
    ]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return ids.length === 0 ? 'every shop' : names.join(', ');
}

async function requireUserId(email: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM app_users WHERE lower(email) = lower($1)',
    [email],
  );
  const row = rows[0];
  if (!row) {
    console.error(`No user with email ${email}`);
    process.exit(1);
  }
  return row.id;
}

/**
 * Sets a password typed here, on the install machine.
 *
 * Whoever typed it knows it, and that is usually not the account's holder, so
 * the account must choose its own at its next sign-in before anything else
 * opens. `--keep` is for setting your own.
 */
async function setPasswordFor(email: string, keep = false): Promise<void> {
  const id = await requireUserId(email);
  const password = await readPassword(`New password for ${email}: `);
  const problem = validatePasswordStrength(password);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  const hash = await hashPassword(password);
  await pool.query(
    `UPDATE app_users
     SET password_hash = $2, password_updated_at = now(), must_change_password = $3,
         failed_login_count = 0, locked_until = NULL
     WHERE id = $1`,
    [id, hash, !keep],
  );
  const revoked = await pool.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = 'password changed'
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [id],
  );
  await pool.query(
    `INSERT INTO auth_events (user_id, event, detail) VALUES ($1, 'password_set', $2)`,
    [id, `set via manage-user; revoked ${revoked.rowCount ?? 0} session(s)`],
  );
  console.log(
    keep
      ? `Password updated for ${email}. Existing sessions revoked.`
      : `Password updated for ${email}. Existing sessions revoked. They will be asked to choose their own when they next sign in.`,
  );
}

async function main(): Promise<void> {
  const [command, ...given] = process.argv.slice(2);
  // --keep: the password typed is the account holder's own, so they are not
  // asked to change it at their next sign-in.
  const keep = given.includes('--keep');
  const { shops, rest: args } = takeShopNames(given.filter((arg) => arg !== '--keep'));

  switch (command) {
    case 'list': {
      const { rows } = await pool.query(
        `SELECT email, role, status, display_name,
                (password_hash IS NOT NULL) AS has_password,
                CASE WHEN role = 'owner' OR all_shops THEN 'every shop'
                     ELSE coalesce((SELECT string_agg(s.name, ', ' ORDER BY s.id)
                                      FROM user_shops us JOIN shops s ON s.id = us.shop_id
                                     WHERE us.user_id = u.id AND us.ended_at IS NULL), 'none')
                END AS shops,
                locked_until, last_login_at
         FROM app_users u ORDER BY email`,
      );
      console.table(rows);
      break;
    }

    case 'create': {
      const [email, role = 'member', ...nameParts] = args;
      if (!email) {
        throw new Error(
          'Usage: create <email> <member|admin|owner> [display name] [--shop <name>]...',
        );
      }
      if (!isRole(role)) throw new Error('Role must be member, admin or owner');
      if (role === 'owner' && shops.length > 0) {
        throw new Error('An owner works in every shop; leave out --shop.');
      }
      const displayName = nameParts.join(' ') || null;
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO app_users (email, role, display_name) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING RETURNING id`,
        [email, role, displayName],
      );
      if (!rows[0]) {
        console.error(`A user with email ${email} already exists.`);
        process.exit(1);
      }
      console.log(`Created ${email} as ${role}.`);
      if (shops.length > 0) {
        console.log(`Works at ${await setShopsFor(rows[0].id, shops)}.`);
      } else if (role !== 'owner') {
        console.log('Works at every shop. Use set-shops to keep them to some.');
      }
      await setPasswordFor(email, keep);
      break;
    }

    case 'set-role': {
      const [email, role] = args;
      if (!email || !role) throw new Error('Usage: set-role <email> <member|admin|owner>');
      if (!isRole(role)) throw new Error('Role must be member, admin or owner');
      const id = await requireUserId(email);
      // Demoting the last active owner is refused by the database, not here, so
      // the rule holds for anyone editing the table by any route. The error it
      // raises names the remedy: promote a replacement first.
      // An owner made something else keeps every shop they worked in, as on
      // the Accounts page (migration 0018).
      await pool.query(
        `UPDATE app_users SET role = $2, all_shops = all_shops OR (role = 'owner' AND $2 <> 'owner')
          WHERE id = $1`,
        [id, role],
      );
      console.log(`${email} is now ${role}.`);
      break;
    }

    case 'set-shops': {
      const [email, every] = args;
      if (!email || (shops.length === 0) === (every !== 'all')) {
        throw new Error('Usage: set-shops <email> all | set-shops <email> --shop <name>...');
      }
      const id = await requireUserId(email);
      console.log(`${email} now works at ${await setShopsFor(id, shops)}.`);
      break;
    }

    case 'reset-link': {
      const [email] = args;
      if (!email) throw new Error('Usage: reset-link <email>');
      const id = await requireUserId(email);
      const token = createSetupToken();
      const expiresAt = setupTokenExpiry(RESET_TTL_MS);
      // Issuing replaces any previous token, so an account has at most one live
      // link and re-issuing invalidates whatever was handed out before.
      const { rowCount } = await pool.query(
        `UPDATE app_users
         SET setup_token_hash = $2, setup_token_expires_at = $3
         WHERE id = $1 AND status = 'active'`,
        [id, hashSetupToken(token), expiresAt],
      );
      if (!rowCount) {
        console.error(`${email} is not an active account.`);
        process.exit(1);
      }
      await pool.query(
        `INSERT INTO auth_events (user_id, event, detail)
         VALUES ($1, 'password_reset_issued', $2)`,
        [id, `link issued via manage-user; expires ${expiresAt.toISOString()}`],
      );
      // Printed once and never stored: only the hash is in the database, so
      // this cannot be recovered if it is lost. Hand it over directly — nothing
      // emails it.
      const base = process.env.APP_BASE_URL ?? '';
      console.log(`One-time link for ${email}, expires ${expiresAt.toISOString()}:`);
      console.log(`  ${base}${setupPath(token)}`);
      if (!base) {
        console.log('  (prefix with your dashboard URL, or set APP_BASE_URL)');
      }
      break;
    }

    case 'set-password': {
      const [email] = args;
      if (!email) throw new Error('Usage: set-password <email> [--keep]');
      await setPasswordFor(email, keep);
      break;
    }

    case 'deactivate':
    case 'activate': {
      const [email] = args;
      if (!email) throw new Error(`Usage: ${command} <email>`);
      const id = await requireUserId(email);
      const status = command === 'activate' ? 'active' : 'inactive';
      await pool.query('UPDATE app_users SET status = $2 WHERE id = $1', [id, status]);
      if (status === 'inactive') {
        // Deactivation must end current access, not only block future sign-ins.
        const revoked = await pool.query(
          `UPDATE sessions SET revoked_at = now(), revoked_reason = 'account deactivated'
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [id],
        );
        console.log(`Deactivated ${email}; revoked ${revoked.rowCount ?? 0} session(s).`);
      } else {
        console.log(`Activated ${email}.`);
      }
      break;
    }

    case 'unlock': {
      const [email] = args;
      if (!email) throw new Error('Usage: unlock <email>');
      const id = await requireUserId(email);
      // The sign-in limits count from an account's last 'lock_cleared'
      // (migration 0019), so this ends its lock at every address. An address
      // locked across every account is not lifted: that lock is on whoever
      // was guessing, and it passes in fifteen minutes.
      await pool.query(
        'UPDATE app_users SET failed_login_count = 0, locked_until = NULL WHERE id = $1',
        [id],
      );
      await pool.query(
        `INSERT INTO auth_events (user_id, event, detail) VALUES ($1, 'lock_cleared', $2)`,
        [id, 'unlocked via manage-user'],
      );
      console.log(`Unlocked ${email}.`);
      break;
    }

    case 'reset-two-step': {
      // For someone who has lost both their phone and their recovery codes.
      // Ends the authenticator and every session; the next sign-in takes the
      // password alone, and a role that must have two steps sets up a new
      // app straight after. Proving who is asking is the operator's job.
      const [email] = args;
      if (!email) throw new Error('Usage: reset-two-step <email>');
      const id = await requireUserId(email);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const ended = await client.query(
          `UPDATE two_step_secrets SET ended_at = now(), ended_reason = 'reset via manage-user'
            WHERE user_id = $1 AND ended_at IS NULL`,
          [id],
        );
        const revoked = await client.query(
          `UPDATE sessions SET revoked_at = now(), revoked_reason = 'two-step sign-in reset'
            WHERE user_id = $1 AND revoked_at IS NULL`,
          [id],
        );
        await client.query(
          `INSERT INTO auth_events (user_id, event, detail) VALUES ($1, 'two_step_disabled', $2)`,
          [id, `reset via manage-user; revoked ${revoked.rowCount ?? 0} session(s)`],
        );
        await client.query('COMMIT');
        console.log(
          ended.rowCount
            ? `Two-step sign-in reset for ${email}; ${revoked.rowCount ?? 0} session(s) ended.`
            : `${email} had no two-step sign-in set up; ${revoked.rowCount ?? 0} session(s) ended.`,
        );
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      break;
    }

    default:
      console.error(
        'Commands: list | create <email> <role> [name] [--shop <name>]... | ' +
          'set-role <email> <role> | set-shops <email> all|--shop <name>... | ' +
          'reset-link <email> | set-password <email> | activate <email> | ' +
          'deactivate <email> | unlock <email> | reset-two-step <email>',
      );
      process.exit(1);
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
