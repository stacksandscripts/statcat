/**
 * Runs the standalone production server the way the container does.
 *
 * `next start` does not support `output: standalone`. The standalone bundle
 * expects static assets beside it, which the Dockerfile copies during the image
 * build; this script does the same locally so end-to-end tests exercise the
 * artifact that actually ships rather than a different dev server.
 *
 * It runs beside production on the install machine, so it listens on PORT or 3400, and
 * refuses production's port and checkout (see lib/ports.ts). The container
 * does not use this script; it runs server.js itself.
 */
import { cpSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { assertDevelopment, E2E_PORT } from '../lib/ports.ts';

const port = Number(process.env.PORT ?? E2E_PORT);
try {
  assertDevelopment('the standalone server', { port, cwd: process.cwd() });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, '..');
const standalone = path.join(root, '.next', 'standalone');

if (!existsSync(standalone)) {
  console.error('No standalone build found. Run `npm run build` first.');
  process.exit(1);
}

cpSync(path.join(root, '.next', 'static'), path.join(standalone, '.next', 'static'), {
  recursive: true,
});
// The AI access bridge downloads (npm run build writes them; lib/claude/bridge-files.ts).
if (existsSync(path.join(root, '.bridge'))) {
  cpSync(path.join(root, '.bridge'), path.join(standalone, '.bridge'), { recursive: true });
}
if (existsSync(path.join(root, 'public'))) {
  cpSync(path.join(root, 'public'), path.join(standalone, 'public'), { recursive: true });
}

const child = spawn(process.execPath, [path.join(standalone, 'server.js')], {
  stdio: 'inherit',
  env: { ...process.env, PORT: String(port), HOSTNAME: process.env.HOSTNAME ?? '127.0.0.1' },
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code) => process.exit(code ?? 0));
