import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  appIcons,
  businessLogoUrl,
  manifestIcons,
  PRODUCT_LOGO,
  PRODUCT_MARK,
} from '@/lib/branding';

/**
 * Statcat's own logo is the product's, not the business's. It fills in where a
 * business has nothing of its own (the browser tab, the home-screen icon) and
 * heads the first-run page, but a logo the owner uploads always comes first.
 */
describe("the app's icons", () => {
  it("are Statcat's cat until the business has a logo", () => {
    expect(appIcons({ logoId: null })).toEqual({
      icon: PRODUCT_MARK.tab,
      apple: PRODUCT_MARK.touch,
    });
    expect(manifestIcons({ logoId: null }).map((icon) => icon.src)).toEqual([
      PRODUCT_MARK.small,
      PRODUCT_MARK.large,
    ]);
  });

  it("are the business's logo once it has one", () => {
    const logo = businessLogoUrl({ logoId: 7 });
    expect(logo).toBe('/api/logo?v=7');
    expect(appIcons({ logoId: 7 })).toEqual({ icon: logo, apple: logo });
    expect(manifestIcons({ logoId: 7 })).toEqual([{ src: logo, sizes: 'any' }]);
  });
});

/** Width and height from a PNG's header, refusing anything that is not one. */
function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(`public${path}`);
  expect(bytes.subarray(0, 8).toString('hex'), path).toBe('89504e470d0a1a0a');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("Statcat's artwork", () => {
  it.each(Object.values(PRODUCT_MARK))('%s is a square PNG of the size its name gives', (path) => {
    const size = Number(/-(\d+)\.png$/.exec(path)?.[1]);
    expect(pngSize(path)).toEqual({ width: size, height: size });
  });

  it('the full logo is a square PNG, small enough for the first-run page', () => {
    const { width, height } = pngSize(PRODUCT_LOGO);
    expect(width).toBe(height);
    expect(readFileSync(`public${PRODUCT_LOGO}`).length).toBeLessThan(64 * 1024);
  });

  it('the manifest names each mark at its real size', () => {
    for (const icon of manifestIcons({ logoId: null })) {
      const { width, height } = pngSize(icon.src);
      expect(icon.sizes).toBe(`${width}x${height}`);
    }
  });
});
