import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  build,
  GROUPS,
  PAGES,
  pageMarkdown,
  relink,
  render,
  section,
  slugify,
} from '../../scripts/docs-site/site.ts';

/**
 * The documentation site (scripts/docs-site/site.ts, docs/site/).
 *
 * The install pages are cut from the runbook as it stands, so the runbook
 * stays the single source. These tests build the whole site and hold it to
 * that: every runbook section has a page, every link and picture resolves,
 * and no page points back into the repository's folders.
 */

let out: string;
const html = new Map<string, string>();

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), 'statcat-docs-'));
  build(out);
  for (const file of readdirSync(out)) {
    if (file.endsWith('.html')) html.set(file, readFileSync(join(out, file), 'utf8'));
  }
});

afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

const runbook = readFileSync('docs/RUNBOOK.md', 'utf8');

describe('the pages', () => {
  it('have one address each', () => {
    const slugs = PAGES.map((page) => page.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs).not.toContain('index');
  });

  it('are each built, with the home page and a not-found page', () => {
    for (const page of PAGES) expect(html.has(`${page.slug}.html`), page.slug).toBe(true);
    expect(html.has('index.html')).toBe(true);
    expect(html.has('404.html')).toBe(true);
    // Without this file GitHub Pages runs Jekyll over the site.
    expect(existsSync(join(out, '.nojekyll'))).toBe(true);
  });

  it('are all listed on the home page and in the contents of every page', () => {
    for (const [file, text] of html) {
      for (const page of PAGES) {
        expect(text.includes(`href="${page.slug}.html"`), `${file} lists ${page.slug}`).toBe(true);
      }
    }
  });

  it('every file in docs/site/pages belongs to a page', () => {
    const slugs = new Set(PAGES.map((page) => page.slug));
    for (const file of readdirSync('docs/site/pages')) {
      expect(slugs.has(file.replace(/\.md$/, '')), file).toBe(true);
    }
  });

  it('cover installing and using the app', () => {
    const titles = GROUPS.map((group) => group.title);
    expect(titles).toEqual(expect.arrayContaining(['Install', 'Keep it running', 'Use the app']));
  });
});

describe('the runbook on the site', () => {
  it('gives every section of the runbook a page, so none is left out', () => {
    const headings = [...runbook.matchAll(/^## (.+)$/gm)].map((match) => match[1]!);
    const onSite = new Set(
      PAGES.flatMap((page) =>
        page.source.kind === 'section' && page.source.file === 'docs/RUNBOOK.md'
          ? [page.source.heading]
          : [],
      ),
    );
    // The walkthrough is the site's own "Before you begin"; Backups points at ops/BACKUP.md,
    // which has its own page.
    const elsewhere = new Set(['A client install, start to finish', 'Backups']);
    for (const heading of headings) {
      expect(onSite.has(heading) || elsewhere.has(heading), heading).toBe(true);
    }
  });

  it('is shown as it stands: a command in the runbook is on its page', () => {
    expect(html.get('install-statcat.html')).toContain('ops/install');
    expect(html.get('install-statcat.html')).toContain('sudo tailscale serve --bg 3000');
    expect(html.get('update.html')).toContain('ops/update &lt;release tag&gt;');
    expect(html.get('install-prepare.html')).toContain('docker compose version');
    expect(html.get('backups.html')).toContain('pgbackrest');
  });

  it('cuts one section and stops at the next, ignoring headings inside commands', () => {
    const text = '# T\n\n## One\n\nfirst\n\n```sh\n## not a heading\n```\n\n## Two\n\nsecond\n';
    expect(section(text, 'One')).toBe('first\n\n```sh\n## not a heading\n```');
    expect(section(text, 'Two')).toBe('second');
    expect(() => section(text, 'Three')).toThrow(/No section/);
  });

  it('points a link at the page that holds it, or at the repository', () => {
    const page = PAGES.find((each) => each.slug === 'install-statcat')!;
    const linked = relink(
      'See [backups](../ops/BACKUP.md), [the script](../ops/install), ' +
        '[publishing](RUNBOOK.md#publish-a-release) and "Deploy a release".',
      'docs/RUNBOOK.md',
      page,
    );
    expect(linked).toContain('[backups](backups.html)');
    expect(linked).toContain(
      '[the script](https://github.com/stacksandscripts/statcat/blob/main/ops/install)',
    );
    expect(linked).toContain('[publishing](publish.html)');
    expect(linked).toContain('[Update to a new release](update.html)');
  });

  it('leaves commands alone when it rewrites links', () => {
    const page = PAGES.find((each) => each.slug === 'install-statcat')!;
    const fenced = '```sh\necho "New install" [x](../ops/install)\n```';
    expect(relink(fenced, 'docs/RUNBOOK.md', page)).toBe(fenced);
  });
});

describe('links and pictures', () => {
  const targets = (text: string, attribute: 'href' | 'src'): string[] =>
    [...text.matchAll(new RegExp(`${attribute}="([^"]+)"`, 'g'))].map((match) => match[1]!);

  it('every link inside the site leads to a page, and every anchor to a heading', () => {
    for (const [file, text] of html) {
      for (const href of targets(text, 'href')) {
        if (/^[a-z]+:/.test(href)) continue;
        const [path, anchor] = href.split('#');
        const target = path === '' ? file : path!;
        expect(existsSync(join(out, target)), `${file} links to ${href}`).toBe(true);
        if (anchor && target.endsWith('.html')) {
          expect(html.get(target)!.includes(`id="${anchor}"`), `${file} links to ${href}`).toBe(
            true,
          );
        }
      }
    }
  });

  it('no link points back into the repository by a relative path', () => {
    for (const [file, text] of html) {
      for (const href of targets(text, 'href')) {
        if (/^[a-z]+:/.test(href)) continue;
        expect(/^\.\.\/|\.md(#|$)/.test(href), `${file} links to ${href}`).toBe(false);
      }
    }
  });

  it('every picture and asset is in the built site', () => {
    for (const [file, text] of html) {
      for (const src of targets(text, 'src')) {
        expect(existsSync(join(out, src)), `${file} shows ${src}`).toBe(true);
      }
    }
  });

  it('every screenshot is used, and every one has words for a screen reader', () => {
    const used = new Set<string>();
    for (const text of html.values()) {
      for (const match of text.matchAll(/<img src="(shots\/[^"]+)" alt="([^"]*)"/g)) {
        used.add(match[1]!);
        expect(match[2]!.length, match[1]).toBeGreaterThan(10);
      }
    }
    for (const file of readdirSync('docs/site/shots')) {
      expect(used.has(`shots/${file}`), file).toBe(true);
    }
    expect(used.size).toBeGreaterThan(15);
  });

  // Which picture shows each page of the app. A page added to the app fails here
  // until the docs show it; redrawing a page still means retaking its picture.
  it('every page of the app has a screenshot', () => {
    const shown: Record<string, string> = {
      '/': 'days',
      '/account/password': 'password',
      '/account/security': 'security',
      '/ai': 'ai-access',
      '/backups': 'backups',
      '/bank': 'bank',
      '/bills': 'bills',
      '/bills/[id]': 'bill',
      '/corrections': 'corrections',
      '/corrections/[kind]/[id]': 'correction',
      '/days/[date]': 'day',
      '/deferred': 'credit',
      '/deliveries': 'deliveries',
      '/drafts/[id]': 'ai-draft',
      '/expenses': 'expenses',
      '/import': 'import',
      '/invoices': 'invoices',
      '/invoices/[id]': 'invoice',
      '/loans': 'loans',
      '/login': 'sign-in',
      '/login/forgot': 'forgot',
      '/login/shop': 'choose-shop',
      '/login/two-step': 'two-step',
      '/money-in': 'money-in',
      '/pay': 'pay',
      '/pay/[id]': 'pay-person',
      '/periods': 'periods',
      '/profit': 'profit',
      '/reference': 'lists',
      '/reports': 'reports',
      '/search': 'search',
      '/settings': 'settings',
      '/setup/[token]': 'setup-link',
      '/shop': 'change-shop',
      '/shops': 'shops',
      '/stock': 'stock',
      '/stock/count': 'stock-count',
      '/stock/count/[id]': 'stock-count-saved',
      '/stock/count/sales': 'stock-count-sales',
      '/users': 'accounts',
      '/welcome': 'welcome',
    };
    const routes = readdirSync('app', { recursive: true, encoding: 'utf8' })
      .filter((file) => /(^|\/)page\.tsx$/.test(file))
      .map((file) => `/${file.replace(/\/?page\.tsx$/, '')}`);
    expect(Object.keys(shown).sort()).toEqual(routes.sort());
    for (const [route, shot] of Object.entries(shown)) {
      expect(existsSync(`docs/site/shots/${shot}.png`), `${route}: ${shot}.png`).toBe(true);
    }
  });

  it('opens on the Statcat logo', () => {
    expect(html.get('index.html')).toContain('<img src="assets/statcat-logo.png" alt="Statcat"');
  });
});

describe('writing', () => {
  it('gives headings the anchors GitHub gives them', () => {
    expect(slugify('3. Run the install script')).toBe('3-run-the-install-script');
    expect(slugify('Products & stock')).toBe('products--stock');
  });

  it('numbers a repeated heading, so each has its own anchor', () => {
    const { html: rendered } = render('## Same\n\n## Same\n');
    expect(rendered).toContain('id="same"');
    expect(rendered).toContain('id="same-1"');
  });

  it('escapes what a command block holds', () => {
    expect(render('```sh\nops/update <release tag>\n```').html).toContain(
      'ops/update &lt;release tag&gt;',
    );
  });

  it('the install guide gives its commands in blocks, with what to expect', () => {
    const install = pageMarkdown(PAGES.find((page) => page.slug === 'install-statcat')!);
    expect(install.match(/^```sh$/gm)!.length).toBeGreaterThan(8);
    expect(pageMarkdown(PAGES.find((page) => page.slug === 'install')!)).toContain(
      '## How to read the commands',
    );
  });

  it('names no secret: the pages speak of key names and files only', () => {
    for (const [file, text] of html) {
      expect(/password\s*[:=]\s*["'][^"'<]+["']/i.test(text), file).toBe(false);
    }
  });
});

describe('the Pages workflow', () => {
  const workflow = parse(readFileSync('.github/workflows/docs.yml', 'utf8')) as {
    on: { push: { branches: string[] } };
    permissions: Record<string, string>;
    jobs: Record<
      string,
      {
        if?: string;
        permissions?: Record<string, string>;
        steps: { run?: string; uses?: string; with?: { path?: string } }[];
      }
    >;
  };

  it('publishes from main only', () => {
    expect(workflow.on.push.branches).toEqual(['main']);
  });

  it('builds with the same command as a local build, and uploads what it wrote', () => {
    const steps = workflow.jobs.build!.steps;
    expect(steps.some((step) => step.run === 'npm run docs:build')).toBe(true);
    expect(
      steps.find((step) => step.uses?.startsWith('actions/upload-pages-artifact@'))?.with?.path,
    ).toBe('out/docs-site');
    const scripts = (
      JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    ).scripts;
    expect(scripts['docs:build']).toContain('scripts/docs-site/build.ts');
  });

  it('never publishes while the repository is private, and only the deploy job may write', () => {
    expect(workflow.jobs.deploy!.if).toContain('!github.event.repository.private');
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.jobs.deploy!.permissions).toEqual({ pages: 'write', 'id-token': 'write' });
  });
});
