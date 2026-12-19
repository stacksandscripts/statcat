import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DataTable, type Column } from '@/components/data-table';

/**
 * The accessibility review before launch (WCAG 2.1 AA), as rules over the
 * stylesheet and the source. The browser-side half (focus, Escape, landmarks,
 * titles, tap sizes) is in tests/e2e/accessibility.spec.ts.
 */

const css = readFileSync('app/globals.css', 'utf8');

/** The value a custom property is given in the light scheme (first) or the dark one (second). */
function token(name: string, scheme: 'light' | 'dark'): string {
  const all = [...css.matchAll(new RegExp(`--${name}:\\s*([^;]+);`, 'g'))].map((m) => m[1]!.trim());
  expect(all.length, `--${name} is defined`).toBeGreaterThan(0);
  return scheme === 'light' ? all[0]! : (all[1] ?? all[0]!);
}

type Rgb = [number, number, number];

function rgb(value: string): { color: Rgb; alpha: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return { color: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const fn = /^rgb\((\d+) (\d+) (\d+)(?: \/ (\d+(?:\.\d+)?)%)?\)$/.exec(value);
  if (!fn) throw new Error(`not a colour: ${value}`);
  return {
    color: [Number(fn[1]), Number(fn[2]), Number(fn[3])],
    alpha: fn[4] === undefined ? 1 : Number(fn[4]) / 100,
  };
}

function over(top: string, under: Rgb): Rgb {
  const { color, alpha } = rgb(top);
  return color.map((c, i) => Math.round(c * alpha + under[i]! * (1 - alpha))) as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const surface = (name: string, scheme: 'light' | 'dark') => rgb(token(name, scheme)).color;

describe('contrast of the theme', () => {
  it.each(['light', 'dark'] as const)(
    'gives a field an edge of 3:1 against the card and raised surfaces (%s)',
    (scheme) => {
      for (const under of ['card', 'raised']) {
        const base = surface(under, scheme);
        const edge = over(token('field-line', scheme), base);
        expect(contrast(edge, base), `${scheme} field edge on ${under}`).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it('draws text fields, selects and text areas with that edge', () => {
    const rule = /input:not\(\[type='checkbox'\][^{]*\{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toMatch(/border:\s*1px solid var\(--field-line\)/);
  });

  it('keeps warning text at 4.5:1 on the page, sunken panels and its own wash (light)', () => {
    const warn = surface('warn', 'light');
    for (const under of ['page', 'sunken', 'card']) {
      expect(contrast(warn, surface(under, 'light')), `warn on ${under}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
    const wash = over(token('warn-wash', 'light'), surface('card', 'light'));
    expect(contrast(warn, wash), 'warn on its wash').toBeGreaterThanOrEqual(4.5);
  });
});

describe('dialogs written inside a page head', () => {
  it('are not reached by the page-head paragraph rules', () => {
    // The head's subtitle rule coloured every paragraph of an entry dialog
    // grey, its errors included, so a refusal looked like a hint.
    const selectors = [...css.matchAll(/(^|\n)([^{}\n]*\.page-head p\b[^{,\n]*)[,{]/g)].map((m) =>
      m[2]!.trim(),
    );
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toContain(':not(dialog *)');
  });
});

describe('field errors', () => {
  const files = execFileSync('git', ['ls-files', 'app/**/*.tsx', 'components/**/*.tsx'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);

  it('are tied to their field: no bare error paragraph is left', () => {
    // A form-level refusal is an alert; anything else under a field goes
    // through FieldError, which marks the field invalid and described by it.
    // The few that set their own id are linked by hand.
    const bare: string[] = [];
    for (const file of files) {
      if (file === 'components/field-error.tsx') continue;
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/<p className="error"([^>]*)>/g)) {
        if (!/role="alert"|\bid=/.test(match[1]!)) bare.push(`${file}: ${match[0]}`);
      }
    }
    expect(bare).toEqual([]);
  });
});

describe('tables', () => {
  const COLUMNS: Column[] = [
    { key: 'name', header: 'Name', lead: true },
    { key: 'amount', header: 'Amount', numeric: true },
    { key: 'share', header: '', className: 'bar-cell' },
    { key: 'manage', header: '' },
  ];
  const markup = renderToStaticMarkup(
    createElement(DataTable, {
      caption: 'Invented rows',
      columns: COLUMNS,
      rows: [{ key: '1', cells: { name: 'North', amount: '$1.00', share: '', manage: 'Edit' } }],
    }),
  );

  it('give a heading to every column, if only for a screen reader', () => {
    const headers = [...markup.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => m[1]!);
    expect(headers).toHaveLength(4);
    for (const header of headers) expect(header.replace(/<[^>]+>/g, '').trim()).not.toBe('');
    expect(markup).toContain('<span class="visually-hidden">Share of the total</span>');
    expect(markup).toContain('<span class="visually-hidden">Actions</span>');
  });

  it('name each cell for the phone, where the header row is hidden', () => {
    expect(markup).toContain('<span class="cell-name">Amount: </span>');
    expect(markup).toContain('<span class="cell-name">Name: </span>');
    // A column with no heading has nothing to say.
    expect(markup).not.toContain('<span class="cell-name">: </span>');
  });

  it('show the stacked labels without reading them twice', () => {
    const shown = css.match(/content: attr\(data-label\);/g) ?? [];
    const silent = css.match(/content: attr\(data-label\) \/ '';/g) ?? [];
    expect(shown.length).toBeGreaterThan(0);
    expect(silent.length).toBe(shown.length);
  });
});
