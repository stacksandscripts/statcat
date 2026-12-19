import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * A page that shows a span of days sets it with `RangePicker` and nothing
 * else. There were four different controls for this across five pages; a new
 * page that resolves a range and lays out its own dates or chips would be a
 * fifth.
 */
const pages = execFileSync('git', ['ls-files', 'app/**/page.tsx'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
  .filter((file) => /\bresolveRange\(/.test(readFileSync(file, 'utf8')));

describe('pages that show a range', () => {
  it('are the seven known ones, or this list needs the new page', () => {
    expect(pages.sort()).toEqual([
      'app/deliveries/page.tsx',
      'app/expenses/page.tsx',
      // Money in that is not revenue, over the range chosen.
      'app/money-in/page.tsx',
      'app/pay/[id]/page.tsx',
      'app/pay/page.tsx',
      // Profit and loss, over the range the owner chooses.
      'app/profit/page.tsx',
      'app/reports/page.tsx',
    ]);
  });

  it.each(pages)('%s sets its range with the range picker alone', (file) => {
    const source = readFileSync(file, 'utf8');
    expect(source).toMatch(/<RangePicker\b/);
    expect(source.match(/<RangePicker\b/g)).toHaveLength(1);
    // No dates or chips of its own beside it.
    expect(source).not.toMatch(/type="date"/);
    expect(source).not.toMatch(/Quick ranges/);
    expect(source).not.toMatch(/presets\.map/);
  });
});
