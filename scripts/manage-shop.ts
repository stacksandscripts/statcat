/**
 * Adds and lists shops and their counter lines, from the command line.
 *
 * A fresh install has no shops. Until the Shops page exists, the owner or the
 * installer adds them here. Run on the install machine, as `npm run user` is:
 *
 *   npm run shop -- list
 *   npm run shop -- add <name>
 *   npm run shop -- add-line <shop> <line>
 *   npm run shop -- retire <name>
 *   npm run shop -- reactivate <name>
 *
 * A name with spaces goes in quotes. Lines are optional: a shop with lines
 * records its counter revenue line by line, and the day's figure is their sum.
 * A retired shop keeps its history and takes no new entries. The Shops page
 * does all of this too, for the owner.
 */
import process from 'node:process';
import { Pool } from 'pg';
import {
  addLine,
  addShop,
  BusinessAdminError,
  listShops,
  setShopRetired,
} from '../lib/setup/business-admin.ts';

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

const USAGE =
  'Usage: npm run shop -- list | add <name> | add-line <shop> <line> | retire <name> | reactivate <name>';
const pool = new Pool({ connectionString: url, max: 2 });

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case 'list': {
      const shops = await listShops(pool);
      if (shops.length === 0) console.log('No shops yet. Add one with: npm run shop -- add <name>');
      for (const shop of shops) {
        const lines = shop.lines.length ? ` (lines: ${shop.lines.join(', ')})` : '';
        console.log(`${shop.name}${shop.retired ? ' [retired]' : ''}${lines}`);
      }
      break;
    }
    case 'add': {
      await addShop(pool, args[0]);
      console.log(`Added the shop ${args[0]!.trim()}.`);
      break;
    }
    case 'add-line': {
      await addLine(pool, args[0], args[1]);
      console.log(`Added the line ${args[1]!.trim()} to ${args[0]!.trim()}.`);
      break;
    }
    case 'retire':
    case 'reactivate': {
      await setShopRetired(pool, args[0], command === 'retire');
      console.log(
        command === 'retire'
          ? `Retired ${args[0]!.trim()}. Its history stays; nothing new can be recorded there.`
          : `${args[0]!.trim()} is trading again.`,
      );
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
