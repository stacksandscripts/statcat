/**
 * The shape behind a headline figure.
 *
 * Rendered as plain SVG on the server rather than through the chart library:
 * it ships no JavaScript, and a sparkline has no axes, ticks or tooltip to
 * justify the weight. It is texture for the number above it, so it carries no
 * labels of its own — the figures are in the table on the same page.
 */

export function Sparkline({
  values,
  tone = 'accent',
  label,
}: {
  values: number[];
  tone?: 'accent' | 'series-2' | 'series-3' | undefined;
  label: string;
}) {
  // Two points is the minimum that can describe a direction.
  if (values.length < 2) return null;

  // There is deliberately no marker on the final point: preserveAspectRatio is
  // "none", so the viewBox stretches to the card's width and turns a circle
  // into a clipped ellipse against the card edge.

  const WIDTH = 100;
  const HEIGHT = 32;
  // Keeps the stroke off the top and bottom edges, where it would be clipped.
  const PAD = 3;

  const max = Math.max(...values);
  const min = Math.min(...values);
  // A flat series would divide by zero; drawing it down the middle is honest.
  const span = max - min || 1;
  const step = WIDTH / (values.length - 1);

  const points = values.map((value, index) => {
    const x = index * step;
    const y = HEIGHT - PAD - ((value - min) / span) * (HEIGHT - PAD * 2);
    return [x, y] as const;
  });

  const line = points
    .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`)
    .join(' ');
  const area = `${line} L${WIDTH} ${HEIGHT} L0 ${HEIGHT} Z`;

  const stroke = tone === 'accent' ? 'var(--series-1)' : `var(--${tone})`;
  // Unique per instance so two sparklines on one page cannot share a gradient.
  const gradientId = `spark-${tone}-${values.length}-${Math.round(max)}`;

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      focusable="false"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradientId})`} />
      {/* preserveAspectRatio="none" stretches the viewBox, which would also
          stretch the stroke; non-scaling-stroke keeps it an even 2px. */}
      <path
        d={line}
        fill="none"
        stroke={stroke}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
