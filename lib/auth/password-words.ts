import { getPool } from '@/lib/db/client';

/**
 * The names a password must not be: the business's name and short name, and
 * every shop's, retired ones included. Anyone who has walked past a shop
 * knows them. Read when a password is set, so a shop added today counts.
 */
export async function localPasswordWords(): Promise<string[]> {
  const { rows } = await getPool().query<{ word: string }>(
    `SELECT name AS word FROM business_settings
     UNION ALL SELECT short_name FROM business_settings WHERE short_name IS NOT NULL
     UNION ALL SELECT name FROM shops`,
  );
  return rows.map((row) => row.word);
}
