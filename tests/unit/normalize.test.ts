import { describe, expect, it } from 'vitest';
import { normalizeKey } from '@/lib/normalize';

/**
 * The rule that decides whether two names are the same thing.
 *
 * This function keys buyers, brands and strains across the credit ledger,
 * product sales and pack receipts alike. Someone tuning it for one quirk is
 * also deciding who counts as the same debtor.
 */

describe('normalizeKey', () => {
  it('collapses case and internal whitespace', () => {
    expect(normalizeKey('  Dark   Roast ')).toBe('dark roast');
    expect(normalizeKey('DARK ROAST')).toBe('dark roast');
  });

  it('treats the spellings a person actually types as one key', () => {
    const forms = ['Marcus M', 'marcus m', '  MARCUS   M  ', 'Marcus\tM'];
    expect(new Set(forms.map(normalizeKey)).size).toBe(1);
  });

  it('deliberately does not fold punctuation', () => {
    // The limit of what normalization can fix. "Marcus-M" and "Marcus M" stay
    // two buyers, and the remedy is merging them deliberately rather than this
    // function guessing they are one person.
    expect(normalizeKey('Marcus-M')).not.toBe(normalizeKey('Marcus M'));
  });

  it('deliberately does not fold accents', () => {
    expect(normalizeKey('José')).not.toBe(normalizeKey('Jose'));
  });

  it('is idempotent, because the result is what gets stored', () => {
    for (const input of ['  Dark   Roast ', 'José', 'Marcus-M', 'a']) {
      expect(normalizeKey(normalizeKey(input))).toBe(normalizeKey(input));
    }
  });

  it('reduces a blank name to an empty key rather than whitespace', () => {
    expect(normalizeKey('   ')).toBe('');
  });
});
