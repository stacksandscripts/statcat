import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * A step that takes something away asks first, through ConfirmAction. So no
 * form's own submit button may carry one of these words: the button on the
 * page only opens the question, and the question's button does the work.
 */
const FILES = [
  'app/users/user-forms.tsx',
  'app/reference/reference-forms.tsx',
  'app/shops/shop-forms.tsx',
  'app/stock/stock-forms.tsx',
  'app/stock/type-forms.tsx',
  'app/settings/settings-forms.tsx',
];
const TAKES_AWAY = /\b(Retire|Merge|Suspend|End session|Remove logo)\b/;

describe('steps that take something away', () => {
  it.each(FILES)('%s has no one-click submit button for them', (file) => {
    const source = readFileSync(file, 'utf8');
    const submits = source.match(/<button\b[^>]*type="submit"[\s\S]*?<\/button>/g) ?? [];
    expect(submits.length).toBeGreaterThan(0);
    expect(submits.filter((button) => TAKES_AWAY.test(button))).toEqual([]);
  });
});
