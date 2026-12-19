import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NAV_ICONS } from '@/components/nav-link';

/**
 * Every link in the navigation is drawn with an icon beside its name. The
 * Loans link went out without one and sat unaligned among the others, so the
 * set of links and the set of icons are now held to each other.
 */
describe('the navigation', () => {
  const shell = readFileSync('components/app-shell.tsx', 'utf8');
  // Links written out in the shell, and the admin pages it lists (ADMIN_PAGES),
  // which are drawn from that list inside the folded Admin section.
  const hrefs = [
    ...[...shell.matchAll(/<NavLink href="([^"]+)"/g)].map((match) => match[1]!),
    ...[...shell.matchAll(/^  \['(\/[a-z]+)', '[a-z]+:[a-z]+'\],$/gm)].map((match) => match[1]!),
  ];

  it('finds the links it is checking', () => {
    expect(hrefs).toContain('/');
    expect(hrefs).toContain('/loans');
    expect(hrefs).toContain('/settings');
    expect(hrefs).toContain('/periods');
  });

  it.each(hrefs)('draws an icon for %s', (href) => {
    expect(NAV_ICONS[href], href).toMatch(/^[Mm]/);
  });
});
