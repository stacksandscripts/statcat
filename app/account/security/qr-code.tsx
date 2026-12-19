import { encode } from 'uqr';

/**
 * A QR code as an SVG drawn on the server, for an authenticator app to scan.
 * Dark squares on a light ground in both themes, because not every app reads an
 * inverted code; the colours are the rail's tokens, which do not change with
 * the theme (app/globals.css, .qr-code).
 */
export function QrCode({ value, label }: { value: string; label: string }) {
  const { data, size } = encode(value, { ecc: 'M', border: 2 });
  const squares: string[] = [];
  data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) squares.push(`M${x} ${y}h1v1h-1z`);
    }),
  );
  return (
    <svg
      className="qr-code"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} className="qr-code-ground" />
      <path d={squares.join('')} className="qr-code-ink" />
    </svg>
  );
}
