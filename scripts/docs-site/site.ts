/**
 * The documentation site (GitHub Pages).
 *
 * Two kinds of page. Guides written for the site live in docs/site/pages/.
 * The install pages are cut from docs/RUNBOOK.md, ops/BACKUP.md and
 * ops/SECURITY.md as they stand, so the runbook stays the single source for
 * installing, deploying and restoring: the site only presents it, one section
 * a page, each under a short introduction in plain words.
 *
 * Everything is a flat set of .html files with relative links, so the site
 * works under any address, a project page's sub-path included.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { Marked, type Tokens } from 'marked';

export const REPOSITORY_URL = 'https://github.com/stacksandscripts/statcat';
const SOURCE_URL = `${REPOSITORY_URL}/blob/main/`;

const SITE = 'docs/site';
const RUNBOOK = 'docs/RUNBOOK.md';

/** Where a page's words come from. */
type Source =
  /** A guide in docs/site/pages/. */
  | { readonly kind: 'guide' }
  /** One `## heading` section of a repository document, under the guide's introduction. */
  | { readonly kind: 'section'; readonly file: string; readonly heading: string }
  /** A whole repository document, under the guide's introduction. */
  | { readonly kind: 'document'; readonly file: string };

export interface Page {
  readonly slug: string;
  readonly title: string;
  /** One line for the home page and the page's own lead. */
  readonly summary: string;
  readonly source: Source;
}

export interface Group {
  readonly title: string;
  readonly pages: readonly Page[];
}

const guide = (slug: string, title: string, summary: string): Page => ({
  slug,
  title,
  summary,
  source: { kind: 'guide' },
});

const runbook = (slug: string, heading: string, summary: string, title = heading): Page => ({
  slug,
  title,
  summary,
  source: { kind: 'section', file: RUNBOOK, heading },
});

export const GROUPS: readonly Group[] = [
  {
    title: 'Start here',
    pages: [
      guide(
        'what-is-statcat',
        'What Statcat is',
        'What it keeps, how an install is laid out, and the words the rest of these pages use.',
      ),
    ],
  },
  {
    title: 'Install',
    pages: [
      guide(
        'install',
        'Before you begin',
        'The whole install on one page: what you need, how long it takes, and the order of the steps.',
      ),
      runbook(
        'install-machine',
        'Choose the machine',
        'How much memory and disk an install needs, and which hardware suits it.',
        '1. Choose the machine',
      ),
      runbook(
        'install-prepare',
        'Prepare the machine',
        'Linux, Docker, Tailscale and the accounts to have ready, with every command.',
        '2. Prepare the machine',
      ),
      runbook(
        'install-statcat',
        'New install',
        'Download a signed release, run the install script, then backups, Tailscale and first sign-in.',
        '3. Install Statcat',
      ),
      guide(
        'first-run',
        '4. Open the books',
        'The setup page the owner fills in once: the business, their account, shops and categories.',
      ),
    ],
  },
  {
    title: 'Keep it running',
    pages: [
      runbook(
        'update',
        'Deploy a release',
        'The owner updates from Settings with one button. What it does, and what to do when an update fails.',
        'Update to a new release',
      ),
      runbook(
        'release-notes',
        'Release notes for migrations',
        'Extra steps for particular releases. Read the entry for a release before updating to it.',
        'Notes for each release',
      ),
      {
        slug: 'backups',
        title: 'Backups and restoring',
        summary:
          'What is backed up and where, the weekly routine, and how to restore after a mistake or a lost machine.',
        source: { kind: 'document', file: 'ops/BACKUP.md' },
      },
      runbook(
        'move',
        'New machine for an existing install',
        'Moving an install to new hardware without losing a day of the books.',
        'Move to a new machine',
      ),
      runbook(
        'ai-access',
        'AI access (optional)',
        'Switching on the service that lets an AI assistant on a computer in the tailnet read the books, and allowing that computer.',
        'AI access',
      ),
      {
        slug: 'security',
        title: 'Security',
        summary:
          'What protects an install, the Tailscale access rules, and the risks that are accepted on purpose.',
        source: { kind: 'document', file: 'ops/SECURITY.md' },
      },
    ],
  },
  {
    title: 'Use the app',
    pages: [
      guide(
        'signing-in',
        'Signing in',
        'Passwords, choosing a shop, two-step sign-in and what to do when someone is locked out.',
      ),
      guide(
        'roles',
        'Who can do what',
        'Members record, administrators correct, and the owner runs the business.',
      ),
      guide(
        'shops',
        'Shops and counter lines',
        'One install holds every shop the business has, each with its own books and colour.',
      ),
      guide(
        'daily',
        'Recording a day',
        'Counter revenue, product sales, returns and expenses, one day at a time.',
      ),
      guide(
        'stock',
        'Products and stock',
        'Product types, sizes and variants, receiving, moving and counting stock, and delivery checks.',
      ),
      guide(
        'credit-and-loans',
        'Credit and loans',
        'Goods handed over to be paid for later, and cash lent from the business.',
      ),
      guide(
        'invoices',
        'Invoices',
        'Drafts, numbered invoices, sales tax, payments and customer statements.',
      ),
      guide(
        'bills',
        'Expenses and bills',
        'Money going out: expenses, what suppliers are owed, and bills that repeat.',
      ),
      guide(
        'pay',
        'Staff pay',
        'Who is paid what and when, advances, and a pay summary for each person.',
      ),
      guide(
        'reports',
        'Reports and search',
        'Figures by day to year, profit and loss, CSV and PDF exports, and search.',
      ),
      guide(
        'corrections',
        'Corrections and closed periods',
        'How a recorded entry is changed or voided, and how a period is closed.',
      ),
      guide(
        'settings',
        'Settings and administration',
        'Business settings, features, lists, accounts, CSV import, the Backups page and bank balances.',
      ),
      guide(
        'ai-assistants',
        'AI assistants',
        'Letting Claude Code, Codex, Claude Desktop or another MCP app read the books, with a key for each computer.',
      ),
    ],
  },
  {
    title: 'Releases',
    pages: [
      runbook(
        'first-release',
        'Before the first install',
        'For someone publishing their own releases: what has to exist before any install.',
        'Before the first release',
      ),
      runbook(
        'publish',
        'Publish a release',
        'How a tag on main becomes signed images and a signed bundle.',
      ),
    ],
  },
];

export const PAGES: readonly Page[] = GROUPS.flatMap((group) => group.pages);

/** A heading's anchor, as GitHub writes it. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z]+;/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The lines of one `## heading` section, without the heading itself. */
export function section(markdown: string, heading: string): string {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line === `## ${heading}`);
  if (start === -1) throw new Error(`No section "## ${heading}"`);
  let end = lines.length;
  let fenced = false;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^\s*```/.test(lines[index]!)) fenced = !fenced;
    if (!fenced && /^## /.test(lines[index]!)) {
      end = index;
      break;
    }
  }
  return lines
    .slice(start + 1, end)
    .join('\n')
    .trim();
}

/** Everything after a document's `# title` line. */
function body(markdown: string): string {
  const lines = markdown.split('\n');
  const title = lines.findIndex((line) => /^# /.test(line));
  return lines
    .slice(title + 1)
    .join('\n')
    .trim();
}

/** Outside code fences, apply `change` to each line. */
function outsideFences(markdown: string, change: (line: string) => string): string {
  let fenced = false;
  return markdown
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) {
        fenced = !fenced;
        return line;
      }
      return fenced ? line : change(line);
    })
    .join('\n');
}

/** A section's `###` becomes the page's `##`, and so on down. */
const promote = (markdown: string): string =>
  outsideFences(markdown, (line) => line.replace(/^#(#{2,5} )/, '$1'));

/** Runbook sections by heading, and whole documents by path: where each lives on the site. */
function sitePlaces(): { sections: Map<string, Page>; documents: Map<string, Page> } {
  const sections = new Map<string, Page>();
  const documents = new Map<string, Page>();
  for (const page of PAGES) {
    if (page.source.kind === 'section') sections.set(page.source.heading, page);
    if (page.source.kind === 'document') documents.set(page.source.file, page);
  }
  return { sections, documents };
}

/**
 * Point a repository document's links at the site.
 *
 * A link to a document or runbook section the site has goes to its page; any
 * other file goes to the repository. The runbook also names its sections in
 * quotes ("New install"), which become links, since each is now another page.
 */
export function relink(markdown: string, file: string, self: Page): string {
  const { sections, documents } = sitePlaces();
  const anchors = new Map([...sections].map(([heading, page]) => [slugify(heading), page]));

  const target = (href: string): string => {
    if (/^[a-z]+:/.test(href) || href.startsWith('#')) return href;
    const [path = '', anchor = ''] = href.split('#');
    const repoPath = posix.normalize(posix.join(posix.dirname(file), path));
    const document = documents.get(repoPath);
    if (document) return `${document.slug}.html${anchor ? `#${anchor}` : ''}`;
    if (repoPath === RUNBOOK) {
      const page = anchors.get(anchor);
      return page ? `${page.slug}.html` : `${SOURCE_URL}${RUNBOOK}`;
    }
    return `${SOURCE_URL}${repoPath}${anchor ? `#${anchor}` : ''}`;
  };

  return outsideFences(markdown, (line) => {
    let changed = line.replace(/\]\(([^)\s]+)\)/g, (_, href: string) => `](${target(href)})`);
    if (file === RUNBOOK) {
      for (const [heading, page] of sections) {
        if (page.slug === self.slug) continue;
        changed = changed.replaceAll(`"${heading}"`, `[${page.title}](${page.slug}.html)`);
      }
    }
    return changed;
  });
}

interface Heading {
  readonly id: string;
  readonly text: string;
  readonly depth: number;
}

/** Markdown to HTML, with anchored headings, scrollable tables and copyable code. */
export function render(markdown: string): { html: string; headings: Heading[] } {
  const headings: Heading[] = [];
  const used = new Map<string, number>();
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      heading(this: { parser: { parseInline(tokens: Tokens.Generic[]): string } }, token) {
        const inner = this.parser.parseInline(token.tokens);
        const base = slugify(token.text) || 'section';
        const seen = used.get(base) ?? 0;
        used.set(base, seen + 1);
        const id = seen === 0 ? base : `${base}-${seen}`;
        if (token.depth === 2 || token.depth === 3) {
          headings.push({ id, text: inner.replace(/<[^>]+>/g, ''), depth: token.depth });
        }
        return `<h${token.depth} id="${id}"><a class="anchor" href="#${id}">${inner}</a></h${token.depth}>\n`;
      },
      table(this: { parser: { parseInline(tokens: Tokens.Generic[]): string } }, token) {
        const cell = (each: Tokens.TableCell, tag: 'th' | 'td'): string =>
          `<${tag}>${this.parser.parseInline(each.tokens)}</${tag}>`;
        const head = token.header.map((each) => cell(each, 'th')).join('');
        const rows = token.rows
          .map((row) => `<tr>${row.map((each) => cell(each, 'td')).join('')}</tr>`)
          .join('\n');
        return `<div class="table-scroll" tabindex="0"><table><thead><tr>${head}</tr></thead><tbody>\n${rows}\n</tbody></table></div>\n`;
      },
      code(token) {
        const language = (token.lang ?? '').split(/\s/)[0] ?? '';
        const label = language === 'sh' || language === 'bash' ? 'Terminal' : language;
        const caption = label ? `<span class="code-label">${escapeHtml(label)}</span>` : '';
        return `<div class="code">${caption}<pre><code>${escapeHtml(token.text)}</code></pre></div>\n`;
      },
      image(token) {
        const caption = token.title ? `<figcaption>${escapeHtml(token.title)}</figcaption>` : '';
        return `<figure class="shot"><img src="${escapeHtml(token.href)}" alt="${escapeHtml(token.text)}" loading="lazy">${caption}</figure>`;
      },
    },
  });
  const html = marked.parse(markdown, { async: false });
  // A figure cannot sit inside the paragraph markdown wraps an image in.
  return { html: html.replace(/<p>(<figure[\s\S]*?<\/figure>)<\/p>/g, '$1'), headings };
}

/** The markdown a page is made from, links already pointing at the site. */
export function pageMarkdown(page: Page, root = '.'): string {
  const read = (path: string): string => readFileSync(join(root, path), 'utf8');
  const introPath = `${SITE}/pages/${page.slug}.md`;
  const intro = existsSync(join(root, introPath)) ? read(introPath).trim() : '';
  if (page.source.kind === 'guide') {
    if (!intro) throw new Error(`${introPath} is missing`);
    return intro;
  }
  const file = page.source.file;
  const taken =
    page.source.kind === 'section'
      ? promote(section(read(file), page.source.heading))
      : body(read(file));
  return [intro, relink(taken, file, page)].filter(Boolean).join('\n\n');
}

function navigation(current: Page | null): string {
  return GROUPS.map((group) => {
    const links = group.pages
      .map((page) => {
        const here = page.slug === current?.slug ? ' aria-current="page"' : '';
        return `<li><a href="${page.slug}.html"${here}>${escapeHtml(page.title)}</a></li>`;
      })
      .join('');
    return `<div class="nav-group"><p class="nav-title">${escapeHtml(group.title)}</p><ul>${links}</ul></div>`;
  }).join('\n');
}

function frame(options: {
  title: string;
  description: string;
  current: Page | null;
  main: string;
  aside?: string;
  home?: boolean;
}): string {
  const { title, description, current, main, aside = '', home = false } = options;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="icon" href="assets/statcat-mark-32.png" sizes="32x32" type="image/png">
<link rel="preload" href="assets/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="assets/site.css">
</head>
<body${home ? ' class="home"' : ''}>
<a class="skip" href="#content">Skip to content</a>
<div class="shell">
<header class="rail">
  <a class="brand" href="index.html">
    <img src="assets/statcat-mark-192.png" alt="" width="40" height="40">
    <span><b>Statcat</b><i>Documentation</i></span>
  </a>
  <details class="menu" open>
    <summary>Contents</summary>
    <nav aria-label="Documentation">
${navigation(current)}
    </nav>
  </details>
  <p class="rail-foot"><a href="${REPOSITORY_URL}">Source on GitHub</a><br>Free software, AGPL-3.0</p>
</header>
<main id="content" tabindex="-1">
${main}
</main>
${aside}
</div>
<script src="assets/site.js" defer></script>
</body>
</html>
`;
}

function pageHtml(page: Page, root: string): string {
  const index = PAGES.indexOf(page);
  const group = GROUPS.find((each) => each.pages.includes(page))!;
  const { html, headings } = render(pageMarkdown(page, root));
  const previous = PAGES[index - 1];
  const next = PAGES[index + 1];
  const origin = page.source.kind === 'guide' ? `${SITE}/pages/${page.slug}.md` : page.source.file;
  const turn = (to: Page | undefined, label: string, rel: string): string =>
    to
      ? `<a class="turn turn-${rel}" rel="${rel}" href="${to.slug}.html"><span>${label}</span>${escapeHtml(to.title)}</a>`
      : '<span></span>';
  const toc = headings.filter((heading) => heading.depth === 2);
  const aside =
    toc.length > 1
      ? `<aside class="toc" aria-label="On this page"><p>On this page</p><ol>${toc
          .map((heading) => `<li><a href="#${heading.id}">${heading.text}</a></li>`)
          .join('')}</ol></aside>`
      : '';
  const main = `<article>
<p class="folio"><span>${String(index + 1).padStart(2, '0')}</span>${escapeHtml(group.title)}</p>
<h1>${escapeHtml(page.title)}</h1>
<p class="lead">${escapeHtml(page.summary)}</p>
${html}
<footer>
<nav class="turns" aria-label="Pages">${turn(previous, 'Previous', 'prev')}${turn(next, 'Next', 'next')}</nav>
<p class="origin">This page is built from <a href="${SOURCE_URL}${origin}"><code>${origin}</code></a>.</p>
</footer>
</article>`;
  return frame({
    title: `${page.title} · Statcat`,
    description: page.summary,
    current: page,
    main,
    aside,
  });
}

function homeHtml(): string {
  let number = 0;
  const groups = GROUPS.map((group) => {
    const rows = group.pages
      .map((page) => {
        number += 1;
        return `<li><a href="${page.slug}.html"><span class="no">${String(number).padStart(2, '0')}</span><span class="what"><b>${escapeHtml(page.title)}</b>${escapeHtml(page.summary)}</span></a></li>`;
      })
      .join('\n');
    return `<section class="ledger"><h2>${escapeHtml(group.title)}</h2><ol>\n${rows}\n</ol></section>`;
  }).join('\n');
  const main = `<div class="hero">
<img src="assets/statcat-logo.png" alt="Statcat" width="320" height="320">
<div>
<p class="folio"><span>00</span>Documentation</p>
<h1>The books of a small shop, on a machine it owns.</h1>
<p class="lead">Statcat records what came in, what went out, what is on the shelf and who owes what. It is free, open source, and runs on one small Linux machine per business. These pages cover installing it and using it.</p>
<p class="actions"><a class="button" href="install.html">Install Statcat</a><a class="button quiet" href="what-is-statcat.html">What it is</a></p>
</div>
</div>
${groups}`;
  return frame({
    title: 'Statcat documentation',
    description:
      'How to install Statcat, the open-source books for small shops, and how to use it.',
    current: null,
    main,
    home: true,
  });
}

const ASSETS: readonly (readonly [from: string, to: string])[] = [
  [`${SITE}/site.css`, 'assets/site.css'],
  [`${SITE}/site.js`, 'assets/site.js'],
  ['public/brand/statcat-logo.png', 'assets/statcat-logo.png'],
  ['public/brand/statcat-mark-32.png', 'assets/statcat-mark-32.png'],
  ['public/brand/statcat-mark-192.png', 'assets/statcat-mark-192.png'],
  ['public/fonts/geist-latin.woff2', 'assets/fonts/geist-latin.woff2'],
  ['public/fonts/gloock-latin.woff2', 'assets/fonts/gloock-latin.woff2'],
  ['public/fonts/Geist-LICENSE.txt', 'assets/fonts/Geist-LICENSE.txt'],
  ['public/fonts/Gloock-LICENSE.txt', 'assets/fonts/Gloock-LICENSE.txt'],
];

/** Build the whole site into `out`, replacing what was there. Returns the files written. */
export function build(out: string, root = '.'): string[] {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const written: string[] = [];
  const write = (name: string, content: string): void => {
    mkdirSync(dirname(join(out, name)), { recursive: true });
    writeFileSync(join(out, name), content);
    written.push(name);
  };

  write('index.html', homeHtml());
  for (const page of PAGES) write(`${page.slug}.html`, pageHtml(page, root));
  write(
    '404.html',
    frame({
      title: 'Page not found · Statcat',
      description: 'This page does not exist.',
      current: null,
      main: '<article><p class="folio"><span>404</span>Not found</p><h1>No such page</h1><p class="lead">The page may have moved. The <a href="index.html">contents</a> list every page.</p></article>',
    }),
  );
  // GitHub Pages runs Jekyll over a site unless told not to.
  write('.nojekyll', '');

  for (const [from, to] of ASSETS) {
    mkdirSync(dirname(join(out, to)), { recursive: true });
    cpSync(join(root, from), join(out, to));
    written.push(to);
  }
  if (existsSync(join(root, SITE, 'shots'))) {
    cpSync(join(root, SITE, 'shots'), join(out, 'shots'), { recursive: true });
  }
  return written;
}
