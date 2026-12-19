import { defineConfig } from 'drizzle-kit';
import process from 'node:process';

// drizzle-kit runs outside Next.js, so it does not inherit Next's env loading.
// A local .env is optional; CI and the install machine supply the value directly.
try {
  process.loadEnvFile('.env');
} catch {
  // No .env file present. Fall through to the ambient environment.
}

// Migrations run as the schema owner, not as the restricted runtime role.
// Falling back to DATABASE_URL keeps a single-role setup working, but the
// documented configuration separates the two.
const databaseUrl = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error(
    'MIGRATION_DATABASE_URL (or DATABASE_URL) must be set to run drizzle-kit. See .env.example.',
  );
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './lib/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url: databaseUrl },
  strict: true,
  verbose: true,
});
