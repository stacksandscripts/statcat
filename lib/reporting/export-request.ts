import { NextResponse } from 'next/server';
import { sessionShops } from '@/lib/shops/current';
import type { Shop } from '@/lib/shops/shops';
import { isValidDate, resolveRange } from './range';

/**
 * What a file download was asked for, checked before anything is read (the
 * review of the accountant's files, 2026-12-18).
 *
 * A page that is given a bad range repairs it and says so in a notice. A
 * file has nowhere to say so, and a file for other dates than the ones asked
 * for looks exactly like the right one. So a download refuses instead: with
 * a status and a sentence, never a file.
 */
export type Asked<T> = { ok: true; value: T } | { ok: false; response: NextResponse };

const refuse = (status: number, error: string): { ok: false; response: NextResponse } => ({
  ok: false,
  response: NextResponse.json({ error }, { status }),
});

/**
 * The range a download names. Missing dates take the usual default (the last
 * 30 days); a date that is not one, dates the wrong way round, or a range
 * longer than a report may cover, are refused.
 */
export function askedRange(
  params: URLSearchParams,
  today: string,
  firstRecorded: string | null,
): Asked<{ from: string; to: string }> {
  const from = params.get('from') ?? undefined;
  const to = params.get('to') ?? undefined;
  for (const date of [from, to]) {
    if (date !== undefined && !isValidDate(date)) {
      return refuse(400, 'from and to must be dates written as YYYY-MM-DD.');
    }
  }
  if (from !== undefined && to !== undefined && from > to) {
    return refuse(400, 'from is after to.');
  }
  const range = resolveRange({ from, to }, today, firstRecorded);
  if (range.notice) return refuse(400, range.notice);
  return { ok: true, value: { from: range.from, to: range.to } };
}

/**
 * The shop the session works in. A session that has not chosen one is
 * refused, where a page would be sent to choose: a download that followed
 * that redirect would save the shop chooser as the file.
 */
export async function askedShop(): Promise<Asked<Shop>> {
  const { shop } = await sessionShops();
  if (!shop) return refuse(409, 'Choose the shop you are at, then download again.');
  return { ok: true, value: shop };
}
