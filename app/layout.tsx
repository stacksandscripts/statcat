import type { Metadata } from 'next';
import { connection } from 'next/server';
import './globals.css';
import { appIcons, shortNameOf } from '@/lib/branding';
import { getBusinessSettings } from '@/lib/settings/business';

/**
 * Every tab reads "<Page> — <short name>", from the business settings. Pages
 * give only their own name; the template adds the business's.
 */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const business = await getBusinessSettings();
  const short = shortNameOf(business);
  return {
    title: { default: short, template: `%s — ${short}` },
    applicationName: short,
    description: 'Internal revenue dashboard.',
    // The business's logo on the tab once it has one; Statcat's cat until then.
    icons: appIcons(business),
    robots: { index: false, follow: false },
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Settings are read per request: there is nothing to prerender, and the
  // owner's change shows on the next page anyone opens.
  await connection();
  const business = await getBusinessSettings();
  return (
    // The accent the owner chose; app/globals.css holds its light and dark tokens.
    <html lang="en" data-accent={business.accent}>
      <body>{children}</body>
    </html>
  );
}
