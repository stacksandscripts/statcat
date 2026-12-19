import { describe, expect, it } from 'vitest';
import { compare, formatPercent, shownDirection, toneOf } from '../../lib/reporting/compare.ts';

describe('compare', () => {
  it('reports the direction and size of a rise', () => {
    const delta = compare(150, 100);
    expect(delta.direction).toBe('up');
    expect(delta.percent).toBeCloseTo(50);
  });

  it('reports a fall as a positive percentage pointing down', () => {
    const delta = compare(75, 100);
    expect(delta.direction).toBe('down');
    expect(delta.percent).toBeCloseTo(25);
  });

  it('calls an unchanged figure flat', () => {
    expect(compare(100, 100).direction).toBe('flat');
  });

  it('refuses to divide by a zero baseline', () => {
    // A first trading fortnight is not "infinity percent up".
    const delta = compare(5000, 0);
    expect(delta.direction).toBe('up');
    expect(delta.percent).toBeNull();
  });

  it('refuses to divide by a negative baseline', () => {
    // A previous period that lost money gives a percentage whose sign nobody
    // can reason about, so no percentage is offered.
    expect(compare(500, -200).percent).toBeNull();
  });
});

describe('toneOf', () => {
  it('reads rising revenue as good', () => {
    expect(toneOf(compare(150, 100), true)).toBe('good');
  });

  it('reads rising spend as bad', () => {
    expect(toneOf(compare(150, 100), false)).toBe('bad');
  });

  it('reads falling spend as good', () => {
    expect(toneOf(compare(50, 100), false)).toBe('good');
  });

  it('has no opinion about an unchanged figure', () => {
    expect(toneOf(compare(100, 100), true)).toBe('neutral');
  });
});

describe('formatPercent', () => {
  it('keeps a decimal on small movements that a whole number would hide', () => {
    expect(formatPercent(7.68)).toBe('7.7%');
  });

  it('drops the decimal once the figure is large enough not to need it', () => {
    expect(formatPercent(48.6)).toBe('49%');
  });
});

describe('a change too small to show', () => {
  it('reads as flat and neutral when it rounds to 0.0%', () => {
    const tiny = compare(999_990, 1_000_000);
    expect(formatPercent(tiny.percent!)).toBe('0.0%');
    expect(shownDirection(tiny)).toBe('flat');
    expect(toneOf(tiny, true)).toBe('neutral');
  });

  it('keeps its direction once it shows as 0.1%', () => {
    const small = compare(999_000, 1_000_000);
    expect(shownDirection(small)).toBe('down');
    expect(toneOf(small, true)).toBe('bad');
  });
});
