/**
 * A number with its noun, in the singular for exactly one and the plural
 * otherwise: "1 sale", "3 sales". Pages used to write "sale(s)", which reads
 * as a form letter on a figure that is always known.
 */
export function countOf(n: number, singular: string, plural = `${singular}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? singular : plural}`;
}
