import { NextResponse, type NextRequest } from 'next/server';
import { authorize } from '@/lib/auth/current';
import { currentShop } from '@/lib/shops/current';
import { listRevenueLines } from '@/lib/revenue/lines';
import { IMPORT_KINDS, templateHeaders } from '@/lib/import/check';
import { toCsvRow } from '@/lib/reporting/csv';
import { shopFileName } from '@/lib/shops/names';
import { downloadRefused, downloadNotFound } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';

/**
 * An import template: the heading row only, for the shop being worked in, so
 * a shop that counts in lines gets a column per line. Nothing else, so no
 * example row can be imported by mistake.
 */
export async function GET(request: NextRequest) {
  const auth = await authorize('entries:import');
  if (!auth.ok) return downloadRefused(request, auth.status);

  const kind = IMPORT_KINDS.find((k) => k === request.nextUrl.searchParams.get('kind'));
  if (!kind) return downloadNotFound('template');

  const shop = await currentShop();
  const headers = templateHeaders(kind, await listRevenueLines(shop.id));
  // The byte-order mark makes Excel read a line's name in UTF-8.
  const csv = `﻿${toCsvRow(headers)}\r\n`;
  const name = `${shopFileName(shop.name)}-${kind === 'revenue' ? 'daily-revenue' : 'expenses'}-template.csv`;
  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    },
  });
}
