import type { ClaudeScope } from './keys';

/**
 * What a key can read, as the owner's page names and explains it, in the
 * order the form offers it. Books, stock and what is owed are ticked to begin
 * with; pay, bank and drafts only by choice (lib/claude/keys.ts DEFAULT_CLAUDE_SCOPES).
 * Kept apart from the form so the page, a server component, can read it too.
 */
export const SCOPE_CHOICES: readonly {
  readonly scope: ClaudeScope;
  readonly name: string;
  readonly help: string;
  readonly on: boolean;
}[] = [
  {
    scope: 'books',
    name: 'Books',
    help: 'Takings, expenses, profit and loss, the corrections log and search.',
    on: true,
  },
  { scope: 'stock', name: 'Stock', help: 'Stock levels and movements.', on: true },
  { scope: 'owed', name: 'Money owed', help: 'Credit, invoices, loans and bills.', on: true },
  {
    scope: 'pay',
    name: 'Pay',
    help: 'Who was paid what. Off unless the assistant needs it.',
    on: false,
  },
  {
    scope: 'bank',
    name: 'Bank balances',
    help: 'The balances last read from the bank. Off unless the assistant needs it.',
    on: false,
  },
  {
    scope: 'drafts',
    name: 'Drafts',
    help: 'Propose expenses, corrections and voids for a person to confirm. Nothing is saved until they do.',
    on: false,
  },
];
