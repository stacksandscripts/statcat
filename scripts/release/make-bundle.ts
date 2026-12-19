/**
 * Writes a release bundle. Run by the release workflow, not by hand:
 *
 *   node scripts/release/make-bundle.ts --out <dir> --version v1.2.3 \
 *     --commit <sha> --app <ref@sha256:..> --tool <ref@sha256:..> --postgres <ref@sha256:..>
 *
 * --dry-run allows a version that is not a release tag, for pull request runs.
 * See scripts/release/bundle.ts for what goes in.
 */
import process from 'node:process';
import { parseArgs } from 'node:util';
import { writeBundle } from './bundle.ts';

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    version: { type: 'string' },
    commit: { type: 'string' },
    app: { type: 'string' },
    tool: { type: 'string' },
    postgres: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
  strict: true,
});

const required = ['out', 'version', 'commit', 'app', 'tool', 'postgres'] as const;
const missing = required.filter((key) => !values[key]);
if (missing.length > 0) {
  console.error(`make-bundle: missing ${missing.map((key) => `--${key}`).join(', ')}`);
  process.exit(64);
}

try {
  const files = writeBundle(process.cwd(), values.out!, {
    version: values.version!,
    commit: values.commit!,
    images: { app: values.app!, tool: values.tool!, postgres: values.postgres! },
    dryRun: values['dry-run'],
  });
  console.log(`make-bundle: wrote ${files.length} files to ${values.out}`);
} catch (error) {
  console.error(`make-bundle: ${(error as Error).message}`);
  process.exit(1);
}
