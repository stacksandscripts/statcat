import { describe, expect, it } from 'vitest';
import { readDraft } from '@/lib/stocktake-draft';

describe('a stock count draft read back from the browser', () => {
  it('is the counts that were typed', () => {
    expect(readDraft('{"12":"420","12:3":"7.5"}')).toEqual({ '12': '420', '12:3': '7.5' });
  });

  it('is nothing when nothing was kept', () => {
    expect(readDraft(null)).toBeNull();
    expect(readDraft('')).toBeNull();
  });

  // Each of these once reached the form as its counts, and the page failed
  // when it looked a product up in them.
  it.each(['null', '[1,2]', '"text"', '42', '{not json'])('is nothing for %s', (stored) => {
    expect(readDraft(stored)).toBeNull();
  });

  it('leaves out anything that is not a typed count', () => {
    expect(readDraft('{"12":"420","13":7,"14":null,"15":"  ","16":{"a":1}}')).toEqual({
      '12': '420',
    });
  });
});
