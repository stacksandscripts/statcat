import { describe, expect, it } from 'vitest';
import { readCountSalesDraft } from '@/lib/count-sales-draft';

describe('a sales-from-a-count draft read back from the browser', () => {
  it('is the fields that were typed', () => {
    expect(
      readCountSalesDraft(
        '{"12":{"left":"0","price":"400"},"12:3":{"left":"2","given":"1","damaged":"1"}}',
      ),
    ).toEqual({
      '12': { left: '0', price: '400' },
      '12:3': { left: '2', given: '1', damaged: '1' },
    });
  });

  it('is nothing when nothing was kept', () => {
    expect(readCountSalesDraft(null)).toBeNull();
    expect(readCountSalesDraft('')).toBeNull();
  });

  it.each(['null', '[1,2]', '"text"', '42', '{not json', '{}'])('is nothing for %s', (stored) => {
    expect(readCountSalesDraft(stored)).toBeNull();
  });

  it('leaves out keys that are not a product, and fields that are not typed text', () => {
    expect(
      readCountSalesDraft(
        '{"abc":{"left":"1"},"7":[1],"8":{"left":3},"9":{"left":"4","price":5,"other":"x"}}',
      ),
    ).toEqual({ '9': { left: '4' } });
  });

  it('leaves out a row with only a price, since a price alone counts nothing', () => {
    expect(readCountSalesDraft('{"12":{"price":"400"},"13":{"left":" "}}')).toBeNull();
  });

  it('leaves out text too long to be a figure', () => {
    expect(readCountSalesDraft(JSON.stringify({ '12': { left: '1'.repeat(41) } }))).toBeNull();
  });
});
