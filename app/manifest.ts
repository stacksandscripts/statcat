import type { MetadataRoute } from 'next';
import { connection } from 'next/server';
import { businessName, manifestIcons, shortNameOf } from '@/lib/branding';
import { getBusinessSettings } from '@/lib/settings/business';

/**
 * What a phone calls the app when it is added to the home screen: the short
 * name under the icon, the full name elsewhere, and the business's logo, or
 * Statcat's cat until it has one. Read per request, so a renamed business is
 * renamed here too.
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  await connection();
  const business = await getBusinessSettings();
  return {
    name: businessName(business),
    short_name: shortNameOf(business),
    start_url: '/',
    display: 'standalone',
    icons: manifestIcons(business),
  };
}
