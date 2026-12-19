import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openingTag } from './jsx-scan';

/**
 * A select that starts at a stored value sits in a form that is built afresh
 * when that value changes.
 *
 * React gives a select its `defaultValue` once, when it is first drawn. A
 * form that is cleared after a save puts every field back to its default, so
 * a select left in place went back to the value it was first drawn with: the
 * pay profile showed "Not set" again after "Weekly" was saved, and the next
 * save stored "Not set". A list filter kept showing the old filter after
 * Clear. Inputs and checkboxes follow a new default; selects do not.
 *
 * So the form carries a `key` made from what it shows (the record's version,
 * or the query), or the select is controlled with `value`. A fixed default,
 * such as `defaultValue="g"`, never changes and needs neither.
 */
const files = execFileSync('git', ['ls-files', 'app', 'components'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter((file) => file.endsWith('.tsx'));

/**
 * Selects that are safe for a reason this test cannot see. Each says why.
 */
const ELSEWHERE: Record<string, string> = {
  // First-run setup: made once from fixed defaults, never drawn again with others.
  'app/welcome/welcome-form.tsx': 'creates, with fixed defaults',
  // The fields are shared by two forms: a new repeating bill starts at a
  // fixed "monthly", and the form that changes one is keyed by its version.
  'app/bills/schedule-forms.tsx': 'shared fields; the form that edits is keyed',
  // The payee select is inside a block keyed by the category chosen, and the
  // one form that gives it a stored payee (a repeating bill's) is keyed.
  'components/expense-category-fields.tsx': 'keyed by its category, in a keyed form',
};

/** Each select in a file that starts at a value worked out when it is drawn. */
function storedSelects(source: string): { line: number; keyed: boolean; inForm: boolean }[] {
  const found = [];
  for (const match of source.matchAll(/<select\b/g)) {
    const tag = openingTag(source, match.index);
    if (!/\bdefaultValue=\{/.test(tag)) continue;
    const before = source.slice(0, match.index);
    const formAt = before.lastIndexOf('<form');
    const inForm = formAt !== -1 && before.lastIndexOf('</form>') < formAt;
    found.push({
      line: before.split('\n').length,
      inForm,
      keyed: inForm && /\bkey=\{/.test(openingTag(source, formAt)),
    });
  }
  return found;
}

describe('a select that starts at a stored value', () => {
  const unkeyed = files.flatMap((file) =>
    file in ELSEWHERE
      ? []
      : storedSelects(readFileSync(file, 'utf8'))
          .filter((select) => !select.keyed)
          .map((select) => `${file}:${select.line}`),
  );

  it('is in a form keyed by what it shows, or is controlled', () => {
    expect(unkeyed).toEqual([]);
  });

  it('is still found where this test excuses a file', () => {
    for (const file of Object.keys(ELSEWHERE)) {
      expect(storedSelects(readFileSync(file, 'utf8')).length, file).toBeGreaterThan(0);
    }
  });

  it('reads a tag whose attributes hold braces, arrows and comments', () => {
    const source = `<form
      // a note > here
      key={a > b ? 1 : 2}
      onSubmit={() => go()}
    >
      <select defaultValue={stored} onChange={(event) => set(event.target.value)}>
    </form>
    <form><select defaultValue="g"></select></form>
    <form><select defaultValue={other}></select></form>`;
    expect(storedSelects(source)).toEqual([
      { line: 6, inForm: true, keyed: true },
      { line: 9, inForm: true, keyed: false },
    ]);
  });
});
