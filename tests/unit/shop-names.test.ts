import { describe, expect, it } from 'vitest';
import { shopFileName } from '@/lib/shops/names';

describe('shopFileName', () => {
  it('keeps a shop number as it is, and lower-cases a name', () => {
    expect(shopFileName('12')).toBe('12');
    expect(shopFileName('North')).toBe('north');
  });

  it('cannot be made to break a file name', () => {
    expect(shopFileName('Elm St. / West')).toBe('elm-st-west');
    expect(shopFileName('"; rm -rf')).toBe('rm-rf');
    expect(shopFileName('***')).toBe('shop');
  });
});
