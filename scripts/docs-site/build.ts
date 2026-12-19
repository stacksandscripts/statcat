/**
 * Build the documentation site into out/docs-site (or the directory given).
 * The Pages workflow publishes that directory; open its index.html to read
 * the site locally.
 */

import { build } from './site.ts';

const out = process.argv[2] ?? 'out/docs-site';
const written = build(out);
console.log(`Wrote ${written.length} files to ${out}`);
