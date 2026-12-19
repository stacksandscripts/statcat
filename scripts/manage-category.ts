/**
 * Adds and lists expense categories, from the command line.
 *
 * A fresh install has only the system "Bad debt" category, which is never
 * offered for an expense entered by hand. Until categories can be managed in
 * the app, the owner or the installer adds them here:
 *
 *   npm run category -- list
 *   npm run category -- add <name>
 *   npm run category -- add <name> --pays-staff
 *
 * A category that pays staff asks for the person paid on every expense filed
 * under it, and only the owner sees who that was.
 */
import process from 'node:process';
import { Pool } from 'pg';
import { addCategory, BusinessAdminError, listCategories } from '../lib/setup/business-admin.ts';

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

const USAGE = 'Usage: npm run category -- list | add <name> [--pays-staff]';
const pool = new Pool({ connectionString: url, max: 2 });

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case 'list': {
      for (const category of await listCategories(pool)) {
        const notes = [
          category.paysStaff ? 'pays staff' : null,
          category.isActive ? null : 'not offered',
        ].filter(Boolean);
        console.log(notes.length ? `${category.name} (${notes.join(', ')})` : category.name);
      }
      break;
    }
    case 'add': {
      const paysStaff = rest.includes('--pays-staff');
      const name = rest.find((arg) => arg !== '--pays-staff');
      await addCategory(pool, name, { paysStaff });
      console.log(`Added the category ${name!.trim()}${paysStaff ? ', which pays staff' : ''}.`);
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
  if (!(error instanceof BusinessAdminError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
