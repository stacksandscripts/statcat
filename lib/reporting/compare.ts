/**
 * Period-over-period comparison.
 *
 * A figure on its own says what happened; a figure next to the equivalent
 * previous period says whether that is good. The dashboard shows both, so the
 * arithmetic lives here where it can be tested rather than inside a component.
 */

export type Direction = 'up' | 'down' | 'flat';

export interface Delta {
  direction: Direction;
  /**
   * Absolute percentage change, or null when there is no baseline to divide
   * by. A jump from nothing to something is not "infinity percent up", it is a
   * different kind of statement, and the UI says so in words instead.
   */
  percent: number | null;
  currentCents: number;
  previousCents: number;
}

export function compare(currentCents: number, previousCents: number): Delta {
  const direction: Direction =
    currentCents > previousCents ? 'up' : currentCents < previousCents ? 'down' : 'flat';

  // Dividing by a zero baseline is undefined, and dividing by a negative one
  // (a period that lost money) produces a sign nobody can reason about. Both
  // are reported as "no baseline" rather than as a misleading number.
  const percent =
    previousCents > 0 ? (Math.abs(currentCents - previousCents) / previousCents) * 100 : null;

  return { direction, percent, currentCents, previousCents };
}

/**
 * How the change should read.
 *
 * Rising revenue is good and rising spend is not, so the caller says which way
 * is which rather than the chip assuming that up is always positive.
 */
export function toneOf(delta: Delta, upIsGood: boolean): 'good' | 'bad' | 'neutral' {
  const direction = shownDirection(delta);
  if (direction === 'flat') return 'neutral';
  const good = direction === 'up' ? upIsGood : !upIsGood;
  return good ? 'good' : 'bad';
}

/**
 * The direction the chip shows. A change too small to survive rounding reads
 * "0.0%", and an arrow or a colour beside it would claim a movement the
 * figure itself does not show, so it is shown as flat.
 */
export function shownDirection(delta: Delta): Direction {
  if (delta.percent !== null && formatPercent(delta.percent) === '0.0%') return 'flat';
  return delta.direction;
}

export function formatPercent(percent: number): string {
  // Under 10% a whole number hides real movement; above it the decimal is
  // noise on a figure this small a shop reads at a glance.
  return percent < 10 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`;
}
