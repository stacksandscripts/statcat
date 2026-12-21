/**
 * Which page of a list a URL asks for, from its `page` parameter: a whole
 * number from 1, and 1 for anything else. Never past `pageCount` where the
 * list knows how many pages it has, and never so far that the offset
 * (page × pageSize) stops being a safe whole number. Four list pages each
 * read the parameter for themselves.
 */
export function pageFrom(value: unknown, pageSize: number, pageCount?: number): number {
  const asked = typeof value === 'string' ? Number(value) : 1;
  if (!Number.isSafeInteger(asked) || asked < 1) return 1;
  if (pageCount !== undefined) return Math.min(asked, Math.max(1, pageCount));
  return asked <= Math.floor(Number.MAX_SAFE_INTEGER / pageSize) ? asked : 1;
}
