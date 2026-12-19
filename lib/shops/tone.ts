/**
 * The colours a shop can wear: `--shop-1` to `--shop-8` in app/globals.css,
 * each with a light and a dark value.
 *
 * A shop keeps its colour on its row, so retiring or adding
 * a shop never repaints the others. A new shop gets the first colour no
 * trading shop wears; the owner can change it on the Shops page. The database
 * checks the same range (shops_tone).
 */
export const SHOP_TONES = 8;

/** What each colour is called on the Shops page, in order from 1. */
export const SHOP_TONE_NAMES: readonly string[] = [
  'Harbour',
  'Clay',
  'Moss',
  'Plum',
  'Ochre',
  'Lagoon',
  'Rosehip',
  'Graphite',
];

export function isShopTone(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= SHOP_TONES;
}
