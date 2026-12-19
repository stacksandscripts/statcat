import { describe, expect, it } from 'vitest';
import { DRAFT_CAPABILITY, draftPath } from '@/lib/claude/drafts';
import { DEFAULT_CLAUDE_SCOPES } from '@/lib/claude/keys';
import { SCOPE_CHOICES } from '@/lib/claude/scope-choices';
import { aKind, draftLink, entryRef, parseEntryRef, ToolRefusal } from '@/lib/claude/tools';

/**
 * The pure parts of drafts: how an assistant names an entry, the link it
 * hands a person, who may confirm each kind, and that drafting is never on
 * by default. The drafts themselves are in tests/integration/claude-service.test.ts.
 */

describe('entry references', () => {
  it('read back as they are written', () => {
    expect(parseEntryRef(entryRef('expense', 123))).toEqual({ kind: 'expense', id: 123 });
    expect(parseEntryRef(' credit-payment/7 ')).toEqual({ kind: 'credit-payment', id: 7 });
  });

  it('refuse anything that is not one entry of a kind that can be corrected', () => {
    for (const wrong of ['expense', 'expense/0', 'invoice/4', 'expense/1/2', '../expense/1', '']) {
      expect(() => parseEntryRef(wrong), wrong).toThrow(ToolRefusal);
    }
  });
});

describe('the link a person opens', () => {
  it('is on the dashboard’s own address when it is known, the path otherwise', () => {
    expect(draftLink(42, 'https://shop.example.ts.net')).toBe(
      'https://shop.example.ts.net/drafts/42',
    );
    expect(draftLink(42, undefined)).toBe(draftPath(42));
    expect(draftLink(42, 'not an address')).toBe('/drafts/42');
  });
});

describe('who may confirm', () => {
  it('is whoever may do the thing proposed', () => {
    expect(DRAFT_CAPABILITY).toEqual({
      expense: 'revenue:write',
      correct: 'revenue:correct',
      void: 'revenue:void',
    });
  });
});

describe('the drafts scope', () => {
  it('is never on by default, on the page or from the command line', () => {
    expect(DEFAULT_CLAUDE_SCOPES).not.toContain('drafts');
    expect(SCOPE_CHOICES.find((choice) => choice.scope === 'drafts')).toMatchObject({ on: false });
  });
});

describe('naming a kind of entry to the assistant', () => {
  it('takes the article its first sound needs', () => {
    expect(aKind('expense')).toBe('An expense');
    expect(aKind('credit-sale')).toBe('A credit sale');
    expect(aKind('stock')).toBe('A stock entry');
  });
});
