import { describe, expect, it } from 'vitest';
import { alreadyListed } from '@/lib/revenue/reference-messages';

/**
 * Second review, M3. A merged name answers to the row that absorbed it, and
 * "already on the list" would send someone looking for a name the list no
 * longer shows.
 */
describe('alreadyListed', () => {
  it('names the survivor when the name was merged away', () => {
    expect(alreadyListed('Jon', 'John')).toBe('Jon was merged into John. Choose John instead.');
  });

  it('says only that it is there when it simply is', () => {
    expect(alreadyListed('John')).toBe('John is already on the list.');
  });
});
