/**
 * How the business is named, in one place.
 *
 * Every title, heading, export and PDF names the business through these, from
 * the settings the owner saves (lib/settings/business.ts). No page carries a
 * business name of its own. Until the owner names the business, the settings
 * read as the product's name.
 *
 * No imports beyond types, so server and client components can both use it.
 */
import type { BusinessSettings } from '@/lib/settings/options';

export { PRODUCT_NAME } from '@/lib/settings/options';

type Named = Pick<BusinessSettings, 'name' | 'shortName'>;

/** The business's full name: the rail, sign-in, exports and PDFs. */
export function businessName(settings: Named): string {
  return settings.name;
}

/**
 * The short name, for tight places: the browser tab, the phone header and a
 * home-screen icon. The full name when none is set.
 */
export function shortNameOf(settings: Named): string {
  return settings.shortName ?? settings.name;
}

/** The business's name as it starts a download's file name. */
export function businessFileName(settings: Named): string {
  const slug = settings.name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'statcat';
}

/**
 * The product's own artwork, in public/brand/. It names Statcat, the software,
 * never the business: the business's own logo, from its settings, comes first
 * wherever one is set.
 */
export const PRODUCT_LOGO = '/brand/statcat-logo.png';
export const PRODUCT_MARK = {
  /** The browser tab. */
  tab: '/brand/statcat-mark-32.png',
  /** A phone's home screen: on white, because iOS fills transparency black. */
  touch: '/brand/statcat-mark-180.png',
  /** The web app manifest. */
  small: '/brand/statcat-mark-192.png',
  large: '/brand/statcat-mark-512.png',
} as const;

type Logo = Pick<BusinessSettings, 'logoId'>;

/** The address of the business's own logo, or null when none is set. */
export function businessLogoUrl(settings: Logo): string | null {
  return settings.logoId === null ? null : `/api/logo?v=${settings.logoId}`;
}

/**
 * The browser tab's and home screen's icon: the business's logo when it has
 * one, Statcat's cat when it has not.
 */
export function appIcons(settings: Logo): { icon: string; apple: string } {
  const logo = businessLogoUrl(settings);
  return logo ? { icon: logo, apple: logo } : { icon: PRODUCT_MARK.tab, apple: PRODUCT_MARK.touch };
}

/** The web app manifest's icons, on the same rule. */
export function manifestIcons(settings: Logo): { src: string; sizes: string; type?: string }[] {
  const logo = businessLogoUrl(settings);
  if (logo) return [{ src: logo, sizes: 'any' }];
  return [
    { src: PRODUCT_MARK.small, sizes: '192x192', type: 'image/png' },
    { src: PRODUCT_MARK.large, sizes: '512x512', type: 'image/png' },
  ];
}
