import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// These admin pages used hand-written tables, bypassing labelled phone cards.
for (const path of ['app/periods/period-forms.tsx']) {
  it(`${path} uses the responsive table shared with the financial pages`, () => {
    const source = readFileSync(path, 'utf8');
    expect(source).toContain('<DataTable');
    expect(source).not.toMatch(/<table(?:\s|>)/);
  });
}
