/**
 * A shop's name as it goes into a file name: lower-cased, with every run of
 * other characters made one hyphen, so a name an owner typed cannot break a
 * download's file name.
 */
export function shopFileName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'shop';
}
