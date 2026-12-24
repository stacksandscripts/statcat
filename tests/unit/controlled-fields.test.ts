import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openingTag } from './jsx-scan';

/**
 * A list or tick box whose choice React holds is drawn with ControlledSelect
 * or ControlledCheckbox (components/controlled.tsx).
 *
 * A form reset moves a bare one without telling React: the page then shows,
 * and sends, a choice nobody made. Import went back to "Daily revenue" after
 * each check, and a refused merge was left pointing at the first name in the
 * list. Both passed for safe because their value was controlled.
 */
const OWN = 'components/controlled.tsx';
const files = execFileSync('git', ['ls-files', 'app', 'components'], { encoding: 'utf8' })
  .split('\n')
  .filter((file) => file.endsWith('.tsx') && file !== OWN);

/** The line of each bare list, tick box or radio button given a value by React. */
function bareControlled(source: string): number[] {
  const lines = [];
  for (const match of source.matchAll(/<(select|input)\b/g)) {
    const tag = openingTag(source, match.index);
    const spread = /\{\.\.\.(\w+)\}/.exec(tag)?.[1];
    const held =
      match[1] === 'select'
        ? /\bvalue=\{/.test(tag) ||
          (spread !== undefined &&
            new RegExp(`const ${spread} = \\{[^}]*\\bvalue\\b`).test(source.slice(0, match.index)))
        : /\btype="(checkbox|radio)"/.test(tag) && /\bchecked=\{/.test(tag);
    if (held) lines.push(source.slice(0, match.index).split('\n').length);
  }
  return lines;
}

describe('a list or tick box React controls', () => {
  it('is one a form reset cannot change', () => {
    const bare = files.flatMap((file) =>
      bareControlled(readFileSync(file, 'utf8')).map((line) => `${file}:${line}`),
    );
    expect(bare).toEqual([]);
  });

  it('is told from one the page keeps, and from a text box', () => {
    const source = `
      <select value={kind} onChange={(e) => set(e.target.value)}><option value={1} /></select>
      <select defaultValue="g"><option value="g" /></select>
      <input type="checkbox" checked={on} onChange={toggle} />
      <input type="checkbox" value={shop.id} defaultChecked={on} />
      <input value={name} onChange={rename} />
      <ControlledSelect value={kind} />
      const common = { id, value }; <select {...common} />`;
    expect(bareControlled(source)).toEqual([2, 4, 8]);
  });
});
