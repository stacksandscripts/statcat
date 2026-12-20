import { describe, expect, it } from 'vitest';
import { moneyAxis } from '../../lib/reporting/axis.ts';

const USD = { currency: 'USD', locale: 'en-US' };
const EUR = { currency: 'EUR', locale: 'de-DE' };

describe('moneyAxis', () => {
  it('covers the peak', () => {
    for (const peak of [1, 99, 640_000, 1_127_800, 8_675_309]) {
      expect(moneyAxis(peak, USD).top).toBeGreaterThanOrEqual(peak);
    }
  });

  it('starts at zero, so bar heights stay proportional', () => {
    expect(moneyAxis(640_000, USD).ticks[0]).toBe(0);
  });

  it('ends exactly on the top', () => {
    const axis = moneyAxis(1_127_800, USD);
    expect(axis.ticks[axis.ticks.length - 1]).toBe(axis.top);
  });

  it('spaces ticks evenly', () => {
    const { ticks } = moneyAxis(640_000, USD);
    const gaps = ticks.slice(1).map((tick, i) => tick - (ticks[i] ?? 0));
    expect(new Set(gaps).size).toBe(1);
  });

  it('uses a step a reader can do arithmetic with', () => {
    // The bug this replaced produced an axis labelled $3,750 and $11,250 by
    // rounding the ceiling and dividing it into four.
    const { ticks } = moneyAxis(1_127_800, USD);
    expect(ticks.map((cents) => cents / 100)).toEqual([0, 3000, 6000, 9000, 12000]);
  });

  it('keeps headroom tight', () => {
    // A $6,400 peak must not stretch the axis to $10,000 and leave the bars
    // filling two-thirds of the plot.
    expect(moneyAxis(640_000, USD).top).toBe(800_000);
  });

  it('never leaves more than half the plot empty', () => {
    for (let peak = 1; peak < 2_000_000; peak += 997) {
      expect(moneyAxis(peak, USD).top / peak).toBeLessThanOrEqual(1.5);
    }
  });

  it('survives degenerate input rather than producing an unusable axis', () => {
    expect(moneyAxis(0, USD).ticks).toHaveLength(5);
    expect(moneyAxis(-5, USD).top).toBeGreaterThan(0);
    expect(moneyAxis(Number.NaN, USD).top).toBeGreaterThan(0);
  });

  it('honours a different tick count', () => {
    expect(moneyAxis(640_000, USD, 2).ticks).toHaveLength(3);
  });
});

describe('axis labels', () => {
  it('reads in whole dollars on a small axis', () => {
    const { ticks, format } = moneyAxis(640_000, USD);
    expect(ticks.map(format)).toEqual(['$0', '$2,000', '$4,000', '$6,000', '$8,000']);
  });

  it('abbreviates the whole axis rather than individual labels', () => {
    // The bug this guards: one axis reading "$8,000" then "$12k", which makes
    // two labels on the same scale look like two different units.
    const { ticks, format } = moneyAxis(9_000_000, USD);
    const labels = ticks.map(format);
    expect(labels.every((label) => label === '$0' || label.endsWith('k'))).toBe(true);
    expect(labels).toEqual(['$0', '$25k', '$50k', '$75k', '$100k']);
  });

  it("writes the business's own currency, not always dollars", () => {
    // The bug this guards: the axis read "$" for a shop trading in euros,
    // beside a tooltip that read "€".
    // German writes a no-break space before the sign; compared as a plain one.
    const read = (axis: ReturnType<typeof moneyAxis>) =>
      axis.ticks.map((tick) => axis.format(tick).replace(/\u00a0/g, ' '));
    expect(read(moneyAxis(640_000, EUR))).toEqual([
      '0 €',
      '2.000 €',
      '4.000 €',
      '6.000 €',
      '8.000 €',
    ]);
    expect(read(moneyAxis(9_000_000, EUR))).toEqual(['0 €', '25k €', '50k €', '75k €', '100k €']);
  });
});
