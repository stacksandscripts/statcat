import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('app/globals.css', 'utf8');
function luminance(hex: string) {
  const rgb = [1, 3, 5]
    .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
}
function contrast(a: string, b: string) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

describe('readable theme text', () => {
  const darkAt = css.indexOf('@media (prefers-color-scheme: dark)');
  for (const [scheme, source] of [
    ['light', css.slice(0, darkAt)],
    ['dark', css.slice(darkAt, css.indexOf('/* --- Reset'))],
  ]) {
    const token = (name: string) =>
      new RegExp(`--${name}:\\s*(#[\\da-f]{6})`, 'i').exec(source!)![1]!;
    for (const surface of ['page', 'card', 'sunken']) {
      it(`keeps ${scheme} muted text legible on ${surface}`, () => {
        expect(contrast(token('ink-muted'), token(surface))).toBeGreaterThanOrEqual(4.5);
      });
    }
    it(`keeps ${scheme} warning text legible on cards`, () => {
      expect(contrast(token('warn'), token('card'))).toBeGreaterThanOrEqual(4.5);
    });
  }
});

it('keeps coarse-pointer inputs at 16px outside portrait-phone breakpoints', () => {
  const block = css.slice(css.indexOf('@media (pointer: coarse)'));
  expect(block).toMatch(/^@media \(pointer: coarse\)/);
  expect(block).toMatch(/input[^{}]*,[^{}]*select[^{}]*,[^{}]*textarea\s*\{\s*font-size:\s*1rem/);
});
