import {
  type Delta as DeltaValue,
  formatPercent,
  shownDirection,
  toneOf,
} from '@/lib/reporting/compare';

/**
 * How a figure moved against the previous equivalent period.
 *
 * The arrow carries the direction as well as the colour, so the chip still
 * reads for someone who cannot separate the red from the green, and still
 * reads in print.
 */
export function Delta({
  delta,
  upIsGood = true,
  label,
}: {
  delta: DeltaValue;
  upIsGood?: boolean | undefined;
  label: string;
}) {
  const tone = toneOf(delta, upIsGood);
  const className = tone === 'good' ? 'delta is-up' : tone === 'bad' ? 'delta is-down' : 'delta';

  const direction = shownDirection(delta);
  const arrow = direction === 'up' ? '▲' : direction === 'down' ? '▼' : '–';
  const text =
    delta.percent === null
      ? delta.direction === 'flat'
        ? 'No change'
        : 'No baseline'
      : formatPercent(delta.percent);

  const spoken =
    delta.percent === null || direction === 'flat'
      ? `${text} against ${label}`
      : `${text} ${direction} against ${label}`;

  return (
    <span className={className} title={`vs ${label}`}>
      <span className="delta-arrow" aria-hidden="true">
        {arrow}
      </span>
      <span aria-hidden="true">{text}</span>
      <span className="visually-hidden">{spoken}</span>
    </span>
  );
}
