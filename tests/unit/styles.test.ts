import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Stylesheet rules no browser in CI can check.
 *
 * Safari on iPhone draws a date field as a native control with its own minimum
 * width and ignores width: 100%, so the report range's To field ran past its
 * panel on a phone. Chromium and Linux WebKit draw date fields differently and
 * never showed it, so the layout spec in tests/e2e/mobile.spec.ts cannot catch
 * a regression; this pins the rule that fixed it.
 */

const css = readFileSync('app/globals.css', 'utf8');

/** The declarations of the first rule whose selector list is exactly this. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `no rule for ${selector}`).not.toBeNull();
  return match![1]!;
}

describe('date fields', () => {
  it('drop the native appearance, so they take the width of their column', () => {
    const declarations = rule("input[type='date']");
    expect(declarations).toMatch(/-webkit-appearance:\s*none/);
    expect(declarations).toMatch(/(^|[^-])appearance:\s*none/);
  });

  it('let the value shrink and sit at the start, like every other field', () => {
    const declarations = rule("input[type='date']::-webkit-date-and-time-value");
    expect(declarations).toMatch(/min-width:\s*0/);
    expect(declarations).toMatch(/text-align:\s*left/);
  });
});

describe('sideways-scrolling tables', () => {
  it('contain what is positioned inside them', () => {
    // The hidden "Actions" label of the closed-periods table is absolutely
    // positioned. Unless the scrolling box is positioned too, it escapes the
    // scroll and widens the whole page on a phone.
    const declarations = rule('.table-scroll');
    expect(declarations).toMatch(/position:\s*relative/);
    expect(declarations).toMatch(/overflow-x:\s*auto/);
  });
});

describe('table cells', () => {
  it('keep words whole, so a full table scrolls rather than squeezing its columns', () => {
    expect(rule('.cell-value')).toMatch(/overflow-wrap:\s*break-word/);
  });
});

describe('the sign-in page', () => {
  it('sets the business name in a display face served by the app itself', () => {
    // The CSP allows fonts from this origin only; a CDN font would silently
    // fall back to Georgia on every install.
    const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]!);
    const display = faces.filter((face) => /font-family:\s*'Gloock'/.test(face));
    expect(display.length).toBeGreaterThan(0);
    for (const face of display) expect(face).toMatch(/src:\s*url\('\/fonts\/[^']+\.woff2'\)/);
    expect(rule('.signin-name')).toMatch(/font-family:\s*var\(--font-display\)/);
  });

  it('stops its opening animation for anyone who asks for reduced motion', () => {
    const blocks = [
      ...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g),
    ].map((m) => m[1]!);
    const signin = blocks.find((block) => block.includes('.signin *'));
    expect(signin, 'no reduced-motion rule for the sign-in page').toBeDefined();
    expect(signin).toMatch(/animation:\s*none\s*!important/);
  });
});

describe('the house style', () => {
  /** Every rule whose selector list is exactly this, last one last. */
  function rules(selector: string): string[] {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Indented too, so a rule inside a media query counts.
    return [...css.matchAll(new RegExp(`(?:^|\\n)[ \\t]*${escaped}\\s*\\{([^}]*)\\}`, 'g'))].map(
      (m) => m[1]!,
    );
  }

  it('sets page titles in the sign-in page’s display face, and small text in the interface face', () => {
    expect(rules('h1').join('\n')).toMatch(/font-family:\s*var\(--font-display\)/);
    // The display face is drawn for large sizes and blurs below them, so the
    // rail's name, section headings and figures keep the interface face.
    for (const selector of [
      '.brand',
      '.panel-head h2,\n.table-wrap > .panel-head h2',
      '.stat-value,\n.stat-lead .stat-value',
    ]) {
      expect(rules(selector).join('\n'), selector).not.toMatch(/--font-display/);
    }
    expect(rules('.stat-value,\n.stat-lead .stat-value').at(-1)).toMatch(/tabular-nums/);
  });

  it('keeps a headline figure on one line, sized to its column', () => {
    const figure = rules('.stats .stat-value').at(-1);
    expect(figure).toMatch(/white-space:\s*nowrap/);
    expect(figure).toMatch(/cqi/);
    expect(rules('.stats > .stat').join('\n')).toMatch(/container-type:\s*inline-size/);
  });

  it('stops the page entrance for anyone who asks for reduced motion', () => {
    const blocks = [
      ...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g),
    ].map((m) => m[1]!);
    expect(blocks.some((block) => /\.page > \*\s*\{\s*animation:\s*none/.test(block))).toBe(true);
  });
});

describe('file fields', () => {
  it("dress the browser's own button in the theme's tokens", () => {
    const declarations = rule("input[type='file']::file-selector-button");
    expect(declarations).toMatch(/border:\s*1px solid var\(--line-strong\)/);
    expect(declarations).toMatch(/background:\s*var\(--card\)/);
    expect(declarations).toMatch(/font:\s*inherit/);
  });
});

describe('the page entrance', () => {
  it('fades and never moves, so a box measured while it runs is where it will stay', () => {
    const keyframes = /@keyframes page-rise\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(keyframes, 'no page-rise keyframes').not.toBeNull();
    expect(keyframes![1]).toMatch(/opacity:\s*0/);
    expect(keyframes![1]).not.toMatch(/transform/);
  });
});

describe('slips', () => {
  // The phone layout of every table is written twice: once for phones, and
  // once for tables that keep it up to tablet width. Nothing in a browser
  // test would notice the two drifting apart at one width only.
  const block = (open: string): string => {
    const start = css.indexOf(open, css.indexOf('/* --- Slips ---'));
    expect(start, `no block ${open}`).toBeGreaterThan(-1);
    let depth = 0;
    for (let i = css.indexOf('{', start); i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}' && (depth -= 1) === 0) return css.slice(css.indexOf('{', start), i + 1);
    }
    throw new Error(`unclosed block ${open}`);
  };

  it('lay out a tablet-width table exactly as they lay out a phone', () => {
    const phone = block('@media (max-width: 39.99rem)');
    const tablet = block('@media (min-width: 40rem) and (max-width: 60rem)');
    expect(phone).toContain("table.slips td[data-slip='figure']");
    // Prettier breaks the longer selectors over lines, so compare the words.
    const words = (text: string) => text.replace(/\s+/g, ' ');
    expect(words(tablet).replaceAll('table.slips.stack-on-tablet ', 'table.slips ')).toBe(
      words(phone),
    );
  });
});

describe('the inner edge of a card', () => {
  it('is one token, shared by headings, rows, tiles and empty states', () => {
    expect(css).toMatch(/--inset:\s*1\.5rem/);
    expect(css).toMatch(/--inset:\s*1\.125rem/);
    const start = css.indexOf('/* --- One inner edge ---');
    expect(start).toBeGreaterThan(-1);
    const section = css.slice(start);
    for (const selector of ['.panel-head', '.panel-body', '.empty', '.toolbar', '.stats > .stat']) {
      expect(section, selector).toContain(selector);
    }
    expect(section).toMatch(/padding-inline:\s*var\(--inset\)/);
  });
});

describe('a draft’s buttons', () => {
  it('give a refusal a line of its own, above both', () => {
    // The save form's children join the row; a refusal inside it once widened
    // the form and pushed Discard up beside the message.
    expect(rule('.draft-actions > form')).toMatch(/display:\s*contents/);
    expect(rule('.draft-actions > form > .error')).toMatch(/flex:\s*1 1 100%/);
  });

  it('make the save full width on a phone, as the void’s is', () => {
    const phone = css.split('@media (max-width: 39.99rem)').slice(1);
    expect(
      phone.some((block) =>
        /\.draft-actions > form > \.form-actions\s*\{\s*flex:\s*1 1 100%/.test(block),
      ),
    ).toBe(true);
  });
});

describe('the choices on the AI access key form', () => {
  it('share the card’s whole width instead of leaving empty columns', () => {
    expect(rule('.claude-make .account-shops .feature-choices')).toMatch(/repeat\(auto-fit,/);
    expect(rule('.claude-scopes .feature-choices')).toMatch(/repeat\(auto-fit,/);
    expect(css).not.toMatch(/\.claude-[^{]*\{[^}]*repeat\(auto-fill/);
  });
});
