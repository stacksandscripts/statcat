/**
 * Starts the development server, never where production is.
 *
 *   npm run dev
 *
 * Runs `next dev` on PORT from `.env`, or 3300, after refusing production's
 * port and the production checkout (see lib/ports.ts). Extra arguments are
 * passed through to `next dev`.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import process from 'node:process';
import { assertDevelopment, DEV_PORT } from '../lib/ports.ts';

if (existsSync('.env')) process.loadEnvFile('.env');

const port = Number(process.env.PORT ?? DEV_PORT);
try {
  assertDevelopment('the development server', { port, cwd: process.cwd() });
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const child = spawn('npx', ['next', 'dev', '-p', String(port), ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, PORT: String(port) },
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code) => process.exit(code ?? 0));
