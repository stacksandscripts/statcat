import { types } from 'pg';

/**
 * PostgreSQL type parsing.
 *
 * node-postgres returns `bigint` as a string by default, because a 64-bit
 * integer can exceed what a JavaScript number represents exactly. That default
 * is a trap here: every money column is `BIGINT`, so totals computed in
 * JavaScript would concatenate strings instead of adding numbers, and quietly
 * produce nonsense rather than failing.
 *
 * Money is held in cents, and Number.MAX_SAFE_INTEGER is about 9.0e15 cents —
 * roughly ninety trillion dollars. Every value this system will ever hold is
 * far inside that, and lib/money.ts asserts safe-integer range on every total,
 * so parsing to a number is both safe and what the rest of the code expects.
 *
 * Aggregates need care: `sum(bigint)` returns `numeric`, not `bigint`, so
 * reporting queries cast their sums back to `::bigint` to land on this parser
 * rather than arriving as strings.
 */

const INT8 = 20;

types.setTypeParser(INT8, (value: string) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    // Better to fail loudly than to hand back a silently rounded figure.
    throw new RangeError(`bigint ${value} is outside the safe integer range`);
  }
  return parsed;
});

export {};
